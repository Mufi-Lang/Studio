// Quick fixes, error jumping, hover and formatting on top of the MufiZ server's output.
import { diagnosticRange } from "./diagnostics.mjs";

const encoder = new TextEncoder(), decoder = new TextDecoder();

export function quickFixes(source, diagnostic) {
  const bytes = encoder.encode(source);
  const at = (offset) => decoder.decode(bytes.subarray(0, offset)).length;
  return (diagnostic.suggestions ?? [])
    .filter((s) => typeof s.fix === "string" && s.edit)
    .map((s) => ({
      title: s.fix ? `${s.message} (${JSON.stringify(s.fix)})` : s.message,
      from: at(s.edit.start), to: at(s.edit.end), text: s.fix,
    }));
}

// The next (step 1) or previous (step -1) error from the cursor, wrapping around.
export function nextError(source, diagnostics, cursor, step) {
  const starts = diagnostics
    .map((d) => diagnosticRange(source, d.primarySpan)?.[0])
    .filter((n) => n !== undefined)
    .sort((a, b) => a - b);
  return step > 0
    ? starts.find((n) => n > cursor) ?? starts[0]
    : starts.findLast((n) => n < cursor) ?? starts.at(-1);
}

// Declarations in the open project win over the standard library.
export function hoverInfo(files, active, stdlib, position) {
  const source = files.get(active) ?? "";
  let from = position, to = position;
  while (from > 0 && /\w/.test(source[from - 1])) from--;
  while (to < source.length && /\w/.test(source[to])) to++;
  const name = source.slice(from, to);
  if (!/^[A-Za-z_]/.test(name)) return null;
  const declaration = new RegExp(
    `((?:^[ \\t]*///.*\\n)*)^[ \\t]*(?:pub\\s+)?((?:fun\\s+${name}\\s*\\([^)\\n]*\\)|class\\s+${name}\\b)[^{\\n]*)`, "m");
  if (source[from - 1] !== ".")
    for (const path of [active, ...[...files.keys()].filter((p) => p !== active)]) {
      const found = path.endsWith(".mufi") && declaration.exec(files.get(path));
      if (found)
        return { from, to, title: found[2].trim(), doc: found[1].replace(/^[ \t]*\/\/\/ ?/gm, "").trim() };
    }
  // A variable of the same name hides the library function.
  const shadowed = new RegExp(`\\b(?:var|const)\\s+${name}\\b`).test(source);
  const entry = !shadowed && source[from - 1] !== "." && stdlib.get(name);
  return entry ? { from, to, title: entry.signature, doc: entry.description } : null;
}

// Replace only what changed, so the cursor and undo history stay sensible.
export function applyText(editor, next) {
  const old = editor.value;
  let start = 0, end = 0;
  while (start < old.length && old[start] === next[start]) start++;
  while (end < old.length - start && end < next.length - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
  if (start === old.length && start === next.length) return;
  editor.setRangeText(next.slice(start, next.length - end), start, old.length - end, "preserve");
  editor.dispatchEvent(new Event("input"));
}
