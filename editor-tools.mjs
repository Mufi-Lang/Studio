// Editing basics and project navigation for the textarea editor.
const pairs = { "(": ")", "[": "]", "{": "}", '"': '"' };

export function initEditorTools({ editor, files, names, active, open, rename, unit }) {
  // execCommand keeps native undo and fires "input", so the app saves the edit.
  const replace = (from, to, text) => {
    editor.focus();
    editor.setSelectionRange(from, to);
    if (!document.execCommand(text ? "insertText" : "delete", false, text)) {
      editor.setRangeText(text, from, to, "end");
      editor.dispatchEvent(new Event("input"));
    }
  };

  const editLines = (change) => {
    const { value, selectionStart: a, selectionEnd: b } = editor;
    const from = a ? value.lastIndexOf("\n", a - 1) + 1 : 0;
    let to = value.indexOf("\n", b > a && value[b - 1] === "\n" ? b - 1 : b);
    if (to < 0) to = value.length;
    const text = change(value.slice(from, to).split("\n")).join("\n");
    replace(from, to, text);
    editor.setSelectionRange(from, from + text.length);
  };

  editor.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || editor.readOnly) return;
    const { key } = event;
    const { value, selectionStart: a, selectionEnd: b } = editor;
    const mod = event.ctrlKey || event.metaKey;
    const next = value[b] ?? "";
    if (mod && key === "/") {
      event.preventDefault();
      editLines((lines) => {
        const off = lines.every((l) => !l.trim() || /^\s*\/\/(?!\/)/.test(l));
        return lines.map((l) =>
          !l.trim() ? l : off ? l.replace(/\/\/ ?/, "") : l.replace(/^\s*/, "$&// "));
      });
    } else if (key === "Tab" && (event.shiftKey || value.slice(a, b).includes("\n"))) {
      event.preventDefault();
      const outdent = new RegExp(`^(\\t| {1,${unit().length}})`);
      editLines((lines) =>
        lines.map((l) => (event.shiftKey ? l.replace(outdent, "") : l && unit() + l)));
    } else if (key === "Enter" && !mod && !event.shiftKey) {
      event.preventDefault();
      const indent = value.slice(value.lastIndexOf("\n", a - 1) + 1, a).match(/^[ \t]*/)[0];
      const before = value[a - 1];
      const deeper = "([{".includes(before || " ") ? unit() : "";
      const split = deeper && pairs[before] === next;
      replace(a, b, `\n${indent}${deeper}${split ? `\n${indent}` : ""}`);
      const caret = a + 1 + indent.length + deeper.length;
      editor.setSelectionRange(caret, caret);
    } else if (!mod && a === b && next === key && ')]}"'.includes(key)) {
      event.preventDefault();
      editor.setSelectionRange(a + 1, a + 1);
    } else if (!mod && pairs[key] && (a !== b || /^[\s)\]},;]?$/.test(next))) {
      event.preventDefault();
      replace(a, b, key + value.slice(a, b) + pairs[key]);
      editor.setSelectionRange(a + 1, b + 1);
    }
  });

  const reveal = (from, to = from) => {
    editor.focus();
    editor.setSelectionRange(from, to);
    const line = editor.value.slice(0, from).split("\n").length - 1;
    editor.scrollTop = line * parseFloat(getComputedStyle(editor).lineHeight) - editor.clientHeight / 2;
  };

  // Find and replace in the current file.
  const bar = document.createElement("form");
  bar.id = "find-bar";
  bar.hidden = true;
  bar.innerHTML = `<input aria-label="Find" placeholder="Find">
    <input aria-label="Replace with" placeholder="Replace">
    <button>Next</button><button type="button">Replace</button>
    <button type="button">All</button><button type="button" aria-label="Close">×</button>`;
  document.body.append(bar);
  const [query, replacement] = bar.querySelectorAll("input");
  const [, one, all, close] = bar.querySelectorAll("button");
  const findNext = () => {
    if (!query.value) return;
    let at = editor.value.indexOf(query.value, editor.selectionEnd);
    if (at < 0) at = editor.value.indexOf(query.value);
    if (at >= 0) reveal(at, at + query.value.length);
  };
  bar.onsubmit = (event) => { event.preventDefault(); findNext(); };
  one.onclick = () => {
    const { value, selectionStart: a, selectionEnd: b } = editor;
    if (!editor.readOnly && query.value && value.slice(a, b) === query.value)
      replace(a, b, replacement.value);
    findNext();
  };
  all.onclick = () => {
    if (!editor.readOnly && query.value)
      replace(0, editor.value.length, editor.value.split(query.value).join(replacement.value));
  };
  close.onclick = () => { bar.hidden = true; editor.focus(); };

  // One picker serves quick open, commands, search, symbols and rename.
  const picker = document.createElement("dialog");
  picker.id = "picker";
  picker.innerHTML = `<form><input aria-label="Picker"><p role="status"></p><ul></ul></form>`;
  document.body.append(picker);
  const [form, input, status, list] = picker.querySelectorAll("form, input, p, ul");
  const show = (placeholder, search, submit, initial = "") => {
    if (document.querySelector("dialog[open]")) return;
    input.placeholder = placeholder;
    input.value = initial;
    const update = () => {
      status.textContent = "";
      list.replaceChildren(...search(input.value).slice(0, 50).map(([label, run]) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.onclick = () => { picker.close(); run(); };
        item.append(button);
        return item;
      }));
    };
    input.oninput = update;
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!submit) return list.querySelector("button")?.click();
      try {
        submit(input.value);
        picker.close();
      } catch (error) {
        status.textContent = error.message;
      }
    };
    update();
    picker.showModal();
    input.select();
  };
  const has = (text, q) => text.toLowerCase().includes(q.toLowerCase());

  const quickOpen = () => show("Open file", (q) =>
    names().filter((n) => has(n, q)).map((n) => [n, () => open(n)]));
  const commands = () => show("Run a command", (q) => [
    ["Run", "#run"], ["Stop", "#stop"], ["Build docs", "#build-docs"],
    ["Format project", "#format-project"], ["New file", "#new-file"],
    ["New project", "#new-project"], ["Toggle output", "#toggle-dock"],
    ["Settings", "#settings"],
  ].filter(([n]) => has(n, q))
    .map(([n, id]) => [n, () => document.querySelector(id).click()])
    .concat([["Rename or move file", renameFile], ["Search in project", searchAll],
      ["Go to symbol", symbols]].filter(([n]) => has(n, q))));
  const searchAll = () => show("Search in project", (q) => !q ? [] :
    names().flatMap((name) => {
      let offset = 0;
      return files().get(name).split("\n").flatMap((line, i) => {
        const start = offset;
        offset += line.length + 1;
        const column = line.toLowerCase().indexOf(q.toLowerCase());
        return column < 0 ? [] : [[`${name}:${i + 1}  ${line.trim()}`, () => {
          open(name);
          reveal(start + column, start + column + q.length);
        }]];
      });
    }));
  const symbols = () => show("Go to symbol", (q) =>
    [...editor.value.matchAll(/^[ \t]*(?:pub\s+)?(?:fun|class)\s+(\w+)/gm)]
      .filter((m) => has(m[1], q))
      .map((m) => [m[1], () => reveal(m.index + m[0].length - m[1].length, m.index + m[0].length)]));
  const renameFile = () => {
    const from = active();
    if (from) setTimeout(() => show("New path, then Enter", () => [], (to) => rename(from, to), from));
  };

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !bar.hidden) bar.hidden = true;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const action = event.key === "F2" ? renameFile
      : !mod || event.altKey ? null
      : event.shiftKey ? { p: commands, h: searchAll, o: symbols }[key]
      : { p: quickOpen, g: findNext, f: () => {
          const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
          if (selected && !selected.includes("\n")) query.value = selected;
          bar.hidden = false;
          query.select();
        } }[key];
    if (!action || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    action();
  });
}
