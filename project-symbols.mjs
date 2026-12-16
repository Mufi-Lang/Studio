import { keywords } from "./completions.mjs";

const identifier = /^[A-Za-z_]\w*$/;
const declarations = new Map([
  ["var", "variable"], ["let", "variable"], ["const", "constant"],
  ["sym", "symbol"], ["fun", "function"], ["class", "class"],
]);

function tokenize(source) {
  const tokens = [];
  const pattern = /\/\/[^\n]*|\/#|"""|["`]|[A-Za-z_]\w*|\d\w*|[^\s]/g;
  for (let match; (match = pattern.exec(source));) {
    const { 0: text, index: start } = match;
    if (text.startsWith("//")) continue;
    if (text === "/#") {
      let depth = 1;
      const comment = /\/#|#\//g;
      comment.lastIndex = pattern.lastIndex;
      for (let boundary; depth && (boundary = comment.exec(source));)
        depth += boundary[0] === "/#" ? 1 : -1;
      pattern.lastIndex = depth ? source.length : comment.lastIndex;
      continue;
    }
    const quoted = text === '"' || text === '"""' || text === '`';
    if (quoted) {
      let end = pattern.lastIndex;
      while (end < source.length && !source.startsWith(text, end))
        end += text === '"' && source[end] === "\\" ? 2 : 1;
      pattern.lastIndex = Math.min(end + text.length, source.length);
    }
    tokens.push({ text: source.slice(start, pattern.lastIndex), start, end: pattern.lastIndex, quoted });
  }
  return tokens;
}

const isName = (token) =>
  token && identifier.test(token.text) && !keywords.has(token.text);

function readModule(path, source) {
  const tokens = tokenize(source);
  const value = (i) => tokens[i]?.text;
  const root = { start: 0, end: source.length + 1, depth: 0 };
  const scopes = [root];
  const symbols = [];
  const imports = [];
  const parameters = new Map();
  const classes = new Set();
  const loopHeaders = new Map();
  const symbol = (token, kind, scope, extra = {}) => ({
    name: token.text, kind, path, offset: token.start, scope, ...extra,
  });

  function readParameters(open) {
    if (value(open) !== "(") return null;
    const names = [];
    let i = open + 1;
    while (isName(tokens[i])) {
      names.push(tokens[i++]);
      if (value(i) !== ",") break;
      i++;
    }
    return value(i) === ")" ? { names, close: i } : null;
  }

  for (const [i, token] of tokens.entries()) {
    const scope = scopes.at(-1);
    if (token.text === "{") {
      const inner = loopHeaders.get(i) || {
        start: token.end, end: source.length + 1, depth: scope.depth + 1,
      };
      inner.classBody = classes.has(i);
      scopes.push(inner);
      for (const parameter of parameters.get(i) || [])
        symbols.push(symbol(parameter, "parameter", inner));
      continue;
    }
    if (token.text === "}" && scope !== root) {
      scope.end = token.start;
      scopes.pop();
      continue;
    }

    if ((token.text === "for" || token.text === "foreach") && value(i + 1) === "(") {
      let depth = 1;
      let close = i + 2;
      for (; depth && close < tokens.length; close++) {
        if (value(close) === "(") depth++;
        if (value(close) === ")") depth--;
      }
      if (!depth && value(close) === "{") {
        const header = { start: token.end, end: source.length + 1, depth: scope.depth + 1 };
        loopHeaders.set(close, header);
        const binding = token.text === "foreach" ? tokens[i + 2] : tokens[i + 3];
        if (isName(binding) && (token.text === "foreach" || declarations.has(value(i + 2))))
          symbols.push(symbol(binding, "variable", header));
      }
    }
    if (scope.classBody && isName(token) && value(i + 1) === "(") {
      const args = readParameters(i + 1);
      if (args && value(args.close + 1) === "{")
        parameters.set(args.close + 1, args.names);
    }

    const kind = declarations.get(token.text);
    const name = tokens[i + 1];
    if (kind && isName(name) && value(i - 1) !== "." &&
        !(value(i - 1) === "(" && value(i - 2) === "for")) {
      const extra = { exported: scope === root && value(i - 1) === "pub" };
      if (kind === "function") {
        const args = readParameters(i + 2);
        if (args) {
          extra.signature = `${name.text}(${args.names.map((arg) => arg.text).join(", ")})`;
          if (value(args.close + 1) === "{") parameters.set(args.close + 1, args.names);
        }
      }
      if (kind === "class") {
        const body = value(i + 2) === "<" ? i + 4 : i + 2;
        if (value(body) === "{") classes.add(body);
      }
      symbols.push(symbol(name, kind, scope, extra));
    }

    if (token.text === "import" && name?.quoted && name.text.startsWith('"') &&
        name.text.endsWith('"')) {
      const alias = value(i + 2) === "as" && isName(tokens[i + 3]) ? tokens[i + 3] : null;
      imports.push({ specifier: name.text.slice(1, -1), offset: token.start, scope, alias });
    } else if (token.text === "from" && name?.quoted && name.text.startsWith('"') &&
        name.text.endsWith('"') && value(i + 2) === "import") {
      const names = [];
      for (let j = i + 3; isName(tokens[j]); j += 2) {
        names.push(value(j));
        if (value(j + 1) !== ",") break;
      }
      imports.push({ specifier: name.text.slice(1, -1), offset: token.start, scope, names });
    }
  }
  return { root, symbols, imports };
}

function cleanPath(path) {
  if (path.startsWith("/")) return null;
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

export function createProjectIndex() {
  const cache = new Map();
  let currentFiles;

  function read(files, path) {
    const source = files.get(path);
    if (!path?.toLowerCase().endsWith(".mufi") || typeof source !== "string") return null;
    const cached = cache.get(path);
    if (cached?.source === source) return cached.module;
    const module = readModule(path, source);
    cache.set(path, { source, module });
    return module;
  }

  return function projectSymbols(files, path, caret, qualifier) {
    if (currentFiles !== files) {
      currentFiles = files;
      cache.clear();
    }
    const active = read(files, path);
    const visible = new Map();
    if (!active) return visible;
    const inScope = ({ scope }) => scope.start <= caret && caret <= scope.end;
    const directory = path.slice(0, path.lastIndexOf("/") + 1);

    for (const imported of active.imports) {
      if (imported.offset >= caret || !inScope(imported)) continue;
      const relative = imported.specifier.startsWith("/") ? null :
        cleanPath(directory + imported.specifier);
      const absolute = cleanPath(imported.specifier);
      const target = (relative && files.has(relative)) ? relative : absolute;
      const module = read(files, target);
      if (!module) continue;

      if (imported.alias) {
        const name = imported.alias.text;
        visible.set(name, {
          name, kind: "module", path: target, offset: 0,
          members: new Map(module.symbols.filter((entry) => entry.exported)
            .map((entry) => [entry.name, entry])),
        });
        continue;
      }
      for (const entry of module.symbols) {
        if (entry.scope !== module.root) continue;
        if (imported.names && (!entry.exported || !imported.names.includes(entry.name))) continue;
        visible.set(entry.name, entry);
      }
    }
    const local = active.symbols.filter((entry) =>
      inScope(entry) && (entry.scope === active.root || entry.offset < caret),
    );
    // Visit outer scopes first so the closest declaration wins.
    local.sort((a, b) => a.scope.depth - b.scope.depth);
    for (const entry of local) visible.set(entry.name, entry);
    if (qualifier) return visible.get(qualifier)?.members || new Map();
    return visible;
  };
}

export function activeCall(source, caret) {
  const stack = [];
  const tokens = tokenize(source.slice(0, caret));
  const opens = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
  for (const [i, token] of tokens.entries()) {
    if (opens.has(token.text)) {
      const name = tokens[i - 1]?.text;
      const qualifier = tokens[i - 2]?.text === "." ? tokens[i - 3]?.text : undefined;
      stack.push({
        close: opens.get(token.text),
        name: token.text === "(" && name && identifier.test(name) &&
          tokens[i - 2]?.text !== "fun" ? name : undefined,
        qualifier,
        argument: 0,
      });
    } else if (token.text === stack.at(-1)?.close) stack.pop();
    else if (token.text === "," && stack.length) stack.at(-1).argument++;
  }
  return stack.findLast((frame) => frame.name);
}
