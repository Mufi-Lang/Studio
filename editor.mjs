// CodeMirror behind the small textarea-like surface that app.mjs already uses.
import {
  EditorView, EditorState, EditorSelection, Compartment, Annotation, Decoration, ViewPlugin,
  MatchDecorator, RangeSet, GutterMarker, gutterLineClass, keymap, lineNumbers,
  highlightActiveLine, hoverTooltip, drawSelection, rectangularSelection, highlightSelectionMatches, history, historyKeymap,
  defaultKeymap, indentWithTab, indentUnit, bracketMatching, foldGutter, foldKeymap,
  foldService, indentService, closeBrackets, closeBracketsKeymap, search, searchKeymap,
} from "./vendor/codemirror.js";

const silent = Annotation.define();

const braceFold = foldService.of((state, from, to) => {
  if (!/[{([]\s*$/.test(state.sliceDoc(from, to))) return null;
  let depth = 0;
  const rest = state.sliceDoc(from);
  for (const match of rest.matchAll(/[{([\])}]/g)) {
    depth += "{([".includes(match[0]) ? 1 : -1;
    if (!depth) return from + match.index > to ? { from: to, to: from + match.index } : null;
  }
  return null;
});

// MufiZ is brace-delimited: indent one level after an open bracket.
const braceIndent = indentService.of((context, pos) => {
  // Read the document: the context hides this text when Enter splits "{}".
  const { doc } = context.state;
  const line = doc.lineAt(pos);
  const text = doc.sliceString(line.from, pos) || (line.number > 1 ? doc.line(line.number - 1).text : "");
  const base = context.countColumn(text, text.search(/\S|$/));
  const open = /[{([]\s*$/.test(text) ? context.unit : 0;
  const close = /^\s*[})\]]/.test(context.textAfterPos(pos)) ? context.unit : 0;
  return Math.max(0, base + open - close);
});

export function createEditor(parent, tokens) {
  const listeners = {};
  const gutter = new Compartment(), indent = new Compartment(),
    access = new Compartment(), extras = new Compartment(), errors = new Compartment();
  let zon = false, numbers = true, unit = "    ", tabSize = 4, disabled = false, readOnly = false;
  let diagnosticKey = "";
  let hover = () => null;
  const hoverCard = hoverTooltip(async (view, pos) => {
    const info = await hover(pos);
    return info && {
      pos: info.from, end: info.to, above: true,
      create() {
        const dom = document.createElement("div");
        dom.className = "hover-card";
        dom.append(Object.assign(document.createElement("code"), { textContent: info.title }));
        if (info.doc) dom.append(Object.assign(document.createElement("p"), { textContent: info.doc }));
        return { dom };
      },
    };
  });
  let wrap = false, activeLine = true, brackets = true, folding = true, matches = true;

  const emit = (type, extra) => {
    const event = { type, target: api, ...extra };
    for (const listener of listeners[type] ?? []) listener(event);
  };
  const highlight = () => {
    const decorator = new MatchDecorator({
      regexp: tokens(zon).pattern,
      decoration: (match) => Decoration.mark({ class: tokens(zon).className(match) }),
    });
    return ViewPlugin.define(
      (view) => ({
        marks: decorator.createDeco(view),
        update(update) { this.marks = decorator.updateDeco(update, this.marks); },
      }),
      { decorations: (plugin) => plugin.marks },
    );
  };
  const gutterConfig = () => [numbers ? lineNumbers() : [], folding ? foldGutter() : []];
  const extrasConfig = () => [
    wrap ? EditorView.lineWrapping : [], activeLine ? highlightActiveLine() : [],
    brackets ? closeBrackets() : [], matches ? highlightSelectionMatches() : [],
  ];
  const indentConfig = () => [indentUnit.of(unit), EditorState.tabSize.of(tabSize)];
  const accessConfig = () => [
    EditorState.readOnly.of(readOnly || disabled), EditorView.editable.of(!disabled),
  ];

  const createState = (doc) => EditorState.create({
    doc,
    extensions: [
      gutter.of(gutterConfig()), indent.of(indentConfig()), access.of(accessConfig()),
      errors.of([]), extras.of(extrasConfig()), hoverCard, history(), drawSelection(), rectangularSelection(), bracketMatching(),
      braceFold, braceIndent, search({ top: true }), highlight(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.languageData.of(() => [{ commentTokens: { line: "//" } }]),
      EditorView.contentAttributes.of({
        "aria-label": "File editor", "aria-autocomplete": "list",
        "aria-controls": "completion-list", spellcheck: "false", autocapitalize: "off",
      }),
      keymap.of([
        ...closeBracketsKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab,
        // Mod-Enter belongs to Studio's Run command.
        ...defaultKeymap.filter(({ key }) => key !== "Mod-Enter"),
      ]),
      EditorView.updateListener.of((update) => {
        if (update.transactions.some((tr) => tr.annotation(silent))) return;
        if (update.docChanged) emit("input", { isComposing: update.view.composing });
        else if (update.selectionSet) emit("select");
      }),
    ],
  });

  const view = new EditorView({ state: createState(""), parent });
  const change = (spec) => view.dispatch({ ...spec, annotations: silent.of(true) });
  const select = (anchor, head = anchor) => view.dispatch({
    selection: EditorSelection.single(anchor, head), scrollIntoView: true,
    annotations: silent.of(true),
  });

  const api = {
    element: view.contentDOM,
    scroller: view.scrollDOM,
    addEventListener(type, listener) {
      if (!listeners[type]) {
        listeners[type] = [];
        if (type !== "input" && type !== "select")
          (type === "blur" ? view.contentDOM : view.scrollDOM)
            .addEventListener(type, (event) => {
              for (const each of listeners[type]) each(event);
            }, type === "keydown");
      }
      listeners[type].push(listener);
    },
    dispatchEvent: (event) => emit(event.type),
    focus: () => view.focus(),
    get value() { return view.state.doc.toString(); },
    // Setting the value opens a document, so it starts a fresh undo history.
    set value(text) { diagnosticKey = ""; view.setState(createState(text)); },
    get selectionStart() { return view.state.selection.main.from; },
    get selectionEnd() { return view.state.selection.main.to; },
    setSelectionRange: select,
    setHover(source) { hover = source; },
    setRangeText(text, from, to, mode) {
      change({ changes: { from, to, insert: text } });
      if (mode === "end") select(from + text.length);
    },
    get disabled() { return disabled; },
    set disabled(value) { disabled = value; change({ effects: access.reconfigure(accessConfig()) }); },
    get readOnly() { return readOnly; },
    set readOnly(value) { readOnly = value; change({ effects: access.reconfigure(accessConfig()) }); },
    setAttribute: (name, value) => view.contentDOM.setAttribute(name, value),
    removeAttribute: (name) => view.contentDOM.removeAttribute(name),
    get scrollTop() { return view.scrollDOM.scrollTop; },
    set scrollTop(value) { view.scrollDOM.scrollTop = value; },
    get scrollLeft() { return view.scrollDOM.scrollLeft; },
    set scrollLeft(value) { view.scrollDOM.scrollLeft = value; },
    get clientHeight() { return view.scrollDOM.clientHeight; },
    // Stands in for a DOM Range: popups and squiggles only need rectangles.
    range(start, end = start) {
      const a = view.coordsAtPos(start, 1), b = view.coordsAtPos(end, -1);
      if (!a || !b) return null;
      const right = b.top === a.top ? Math.max(b.right, a.left) : a.left;
      const rect = new DOMRect(a.left, a.top, right - a.left, a.bottom - a.top);
      return { getBoundingClientRect: () => rect, getClientRects: () => [rect] };
    },
    configure(options) {
      ({ numbers, unit, tabSize, wrap, activeLine, brackets, folding, matches } = options);
      change({ effects: [gutter.reconfigure(gutterConfig()), indent.reconfigure(indentConfig()),
        extras.reconfigure(extrasConfig())] });
    },
    setLanguage(isZon) {
      if (isZon === zon) return;
      zon = isZon;
      const { anchor, head } = view.state.selection.main;
      diagnosticKey = "";
      view.setState(createState(api.value));
      select(anchor, head);
    },
    setDiagnosticLines(lines) {
      const valid = [...lines].filter(([line]) => line >= 1 && line <= view.state.doc.lines)
        .sort(([left], [right]) => left - right);
      const key = valid.join();
      if (key === diagnosticKey) return;
      diagnosticKey = key;
      const markers = {
        error: new (class extends GutterMarker { elementClass = "diagnostic-gutter-line"; })(),
        warning: new (class extends GutterMarker { elementClass = "diagnostic-warning-gutter-line"; })(),
      };
      change({ effects: errors.reconfigure(gutterLineClass.of(
        RangeSet.of(valid.map(([line, severity]) => markers[severity].range(view.state.doc.line(line).from))))) });
    },
  };
  return api;
}
