// Keep this list in sync with the keywords in MufiZ's scanner.
export const keywords = new Set(
  "and as band bnot bor break bxor case class const continue each else end false for foreach from fun if import in item let nil or print pub return self shl shr super switch sym true var while".split(" "),
);

export function readStdlibCompletions(docs, modules) {
  const entries = new Map();
  let module = "";
  let entry;
  for (const line of docs.split(/\r?\n/)) {
    const heading = /^=== (.+) Module ===$/.exec(line);
    if (heading) {
      module = heading[1];
      entry = undefined;
      continue;
    }
    const signature = /^([A-Za-z_]\w*)\(.*\) -> .+$/.exec(line);
    if (signature && module && (!modules || modules.has(module))) {
      entry = { name: signature[1], signature: line, module, description: "" };
      entries.set(entry.name, entry);
    } else if (entry && line.startsWith("  ")) {
      entry.description = line.trim();
      entry = undefined;
    }
  }
  return entries;
}

export function completionRange(source, caret, explicit = false) {
  const before = source.slice(0, caret);
  const prefix = before.match(/[A-Za-z0-9_]+$/)?.[0] || "";
  const from = caret - prefix.length;
  const member = before[from - 1] === ".";
  const qualifier = member
    ? before.slice(0, from - 1).match(/(?:^|[^\w.])([A-Za-z_]\w*)$/)?.[1]
    : undefined;
  if ((!prefix && !explicit && !qualifier) || /^\d/.test(prefix) ||
      (member && !qualifier)) return null;

  // Skip quoted strings and MufiZ comments, including nested /# ... #/ blocks.
  let quote = "";
  let depth = 0;
  for (let i = 0; i < from; i++) {
    const char = source[i];
    const pair = source.slice(i, i + 2);
    if (depth) {
      if (pair === "/#" || pair === "#/") {
        depth += pair === "/#" ? 1 : -1;
        i++;
      }
    } else if (quote) {
      if (quote === '"' && char === "\\") i++;
      else if (source.startsWith(quote, i)) {
        i += quote.length - 1;
        quote = "";
      }
    } else if (char === '"' || char === "`") {
      quote = source.startsWith('"""', i) ? '"""' : char;
      i += quote.length - 1;
    } else if (pair === "/#") {
      depth = 1;
      i++;
    } else if (pair === "//") {
      const newline = source.indexOf("\n", i + 2);
      if (newline < 0 || newline >= from) return null;
      i = newline;
    }
  }
  if (depth || quote) return null;

  const suffix = source.slice(caret).match(/^\w*/)[0];
  return { from, to: caret + suffix.length, prefix, qualifier };
}

export function matchCompletions(prefix, functions, project = new Map(), member = false) {
  const matches = [...project.values()].filter((entry) => entry.name.startsWith(prefix));
  if (member) return matches.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
  const standard = [];
  for (const name of keywords) {
    if (name.startsWith(prefix) && !functions.has(name) && !project.has(name))
      standard.push({ name });
  }
  for (const entry of functions.values()) {
    if (entry.name.startsWith(prefix) && !project.has(entry.name)) standard.push(entry);
  }
  return matches.sort((a, b) => a.name.localeCompare(b.name))
    .concat(standard.sort((a, b) => a.name.localeCompare(b.name))).slice(0, 8);
}
