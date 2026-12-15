// Keep this list in sync with the keywords in MufiZ's scanner.
export const keywords = new Set(
  "and as band bnot bor break bxor case class const continue each else end false for foreach from fun if import in item let nil or print pub return self shl shr super switch sym true var while".split(" "),
);

export function readStdlibCompletions(docs) {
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
    if (signature && module) {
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
  if ((!prefix && !explicit) || /^\d/.test(prefix) || before[from - 1] === ".")
    return null;

  // Skip quoted strings and MufiZ comments, including nested /# ... #/ blocks.
  let inString = false;
  let depth = 0;
  for (let i = 0; i < from; i++) {
    const char = source[i];
    const pair = source.slice(i, i + 2);
    if (depth) {
      if (pair === "/#" || pair === "#/") {
        depth += pair === "/#" ? 1 : -1;
        i++;
      }
    } else if (inString) {
      if (char === "\\") i++;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (pair === "/#") {
      depth = 1;
      i++;
    } else if (pair === "//") {
      const newline = source.indexOf("\n", i + 2);
      if (newline < 0 || newline >= from) return null;
      i = newline;
    }
  }
  if (depth || inString) return null;

  const suffix = source.slice(caret).match(/^\w*/)[0];
  return { from, to: caret + suffix.length, prefix };
}

export function matchCompletions(prefix, functions) {
  const matches = [];
  for (const name of keywords) {
    if (name.startsWith(prefix) && !functions.has(name)) matches.push({ name });
  }
  for (const entry of functions.values()) {
    if (entry.name.startsWith(prefix)) matches.push(entry);
  }
  return matches.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
}
