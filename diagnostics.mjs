import { offsetForPosition } from "./language-server.mjs";
import { normalizePath } from "./runtime.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function cleanDiagnosticText(text) {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/^\[(?:31|33|36)m(?=Error|Suggestion:|Example:)/gm, "")
    .replaceAll("\0", "");
}

export function parseDiagnostics(text) {
  try {
    const value = JSON.parse(text);
    if (value?.schemaVersion !== 1 ||
        (value.error !== null && typeof value.error !== "string") ||
        !Array.isArray(value.diagnostics) ||
        !value.diagnostics.every((item) =>
          typeof item?.code === "string" && typeof item.message === "string" &&
          (item.suggestions === undefined || Array.isArray(item.suggestions)) &&
          (item.importSites === undefined || Array.isArray(item.importSites)))) return null;
    return value;
  } catch {
    return null;
  }
}

export function diagnosticPath(span) {
  if (typeof span?.path !== "string" || /^[\\/]|^[A-Za-z]:|^<repl:\d+>$/.test(span.path)) return null;
  try {
    return normalizePath(span.path);
  } catch {
    return null;
  }
}

function byteRange(source, start, end) {
  const bytes = encoder.encode(source);
  if (start < 0 || end < start || end > bytes.length) return null;
  try {
    return [decoder.decode(bytes.subarray(0, start)).length,
      decoder.decode(bytes.subarray(0, end)).length];
  } catch {
    return null;
  }
}

export function diagnosticRange(source, span) {
  if (!span) return null;
  let range;
  if (Number.isSafeInteger(span.startByte) && Number.isSafeInteger(span.endByte))
    range = byteRange(source, span.startByte, span.endByte);

  if (!range && Number.isSafeInteger(span.line) && span.line > 0) {
    let start = 0;
    for (let current = 1; current < span.line; current++) {
      const next = source.indexOf("\n", start);
      if (next < 0) return null;
      start = next + 1;
    }
    const newline = source.indexOf("\n", start);
    let end = newline < 0 ? source.length : newline;
    if (end > start && source[end - 1] === "\r") end--;
    if (Number.isSafeInteger(span.column) && span.column > 0) {
      const column = span.column - 1;
      const line = source.slice(start, end);
      const width = Number.isSafeInteger(span.length) && span.length >= 0 ? span.length : 0;
      const columns = byteRange(line, column, Math.min(column + width, encoder.encode(line).length));
      if (columns) range = columns.map((offset) => offset + start);
    }
    range ??= [start, end];
  }

  // Textareas normalize CRLF when files are opened in the editor.
  return range?.map((offset) => source.slice(0, offset).replace(/\r\n?/g, "\n").length) ?? null;
}


// LSP locations use UTF-16 positions. Prefer the original compiler byte
// spans and suggestions when the server provides its structured record.
export function liveDiagnosticReport(outcome, path, source) {
  return {
    error: outcome.error,
    diagnostics: (outcome.diagnostics ?? []).map(({ code, message, range, data, severity }) => {
      const start = offsetForPosition(source, range?.start);
      const end = offsetForPosition(source, range?.end);
      const bytesAt = (offset) => encoder.encode(source.slice(0, offset)).length;
      return {
        code: data?.code ?? code,
        message: data?.message ?? message,
        severity: severity === 2 || data?.severity === "warning" ? "warning" : "error",
        phase: data?.phase ?? "compile",
        primarySpan: {
          path,
          line: data?.line ?? (range?.start ? range.start.line + 1 : null),
          column: data?.column ?? (range?.start ? range.start.character + 1 : null),
          startByte: data?.byte_span?.start ?? (start === null ? null : bytesAt(start)),
          endByte: data?.byte_span?.end ?? (end === null ? null : bytesAt(end)),
          length: data?.length,
        },
        suggestions: data?.suggestions ?? [],
      };
    }),
  };
}
