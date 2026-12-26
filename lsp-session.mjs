import { runMufi } from "./runtime.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const requestLimit = 16 * 1024 * 1024;

function packet(method, params, id) {
  const body = JSON.stringify({ jsonrpc: "2.0", method, params, id });
  const length = encoder.encode(body).length;
  if (length > requestLimit) throw new Error("Studio LSP request is too large.");
  return `Content-Length: ${length}\r\n\r\n${body}`;
}

function* responses(output) {
  const bytes = encoder.encode(output);
  for (let offset = 0; offset < bytes.length;) {
    let separator = offset;
    while (separator + 3 < bytes.length &&
      !(bytes[separator] === 13 && bytes[separator + 1] === 10 &&
        bytes[separator + 2] === 13 && bytes[separator + 3] === 10)) separator++;
    const header = decoder.decode(bytes.subarray(offset, separator));
    const count = Number(/^Content-Length:\s*(\d+)$/im.exec(header)?.[1]);
    const start = separator + 4;
    if (!Number.isSafeInteger(count) || start + count > bytes.length)
      throw new Error("Invalid response from the MufiZ language server.");
    yield JSON.parse(decoder.decode(bytes.subarray(start, start + count)));
    offset = start + count;
  }
}

function fileUri(path) {
  return "file:///workspace/" + path.split("/").map(encodeURIComponent).join("/");
}

export async function runLanguageServer(module, { files, active, position, feature = "definition", options, extra }) {
  const activeUri = fileUri(active);
  const documents = position ? Object.entries(files) : [[active, files[active]]];
  const messages = [];
  const paths = new Map();
  for (const [path, text] of documents) {
    const uri = fileUri(path);
    paths.set(decodeURIComponent(uri), path);
    messages.push(packet("textDocument/didOpen", {
      textDocument: { uri, languageId: "mufi", version: 1, text },
    }));
  }
  if (position || options)
    messages.push(packet(`textDocument/${feature}`, {
      textDocument: { uri: activeUri }, ...(options ? { options } : { position, ...extra }),
    }, 2));
  const results = await session(module, messages, feature === "definition");
  const response = results.find(({ id }) => id === 2);
  if (feature !== "definition")
    return { [feature]: response?.result, error: response?.error?.message };
  let diagnostics = [];
  let definition = null;
  for (const response of results) {
    if (response.method === "textDocument/publishDiagnostics" && response.params.uri === activeUri)
      diagnostics = response.params.diagnostics;
    if (response.id === 2 && response.result?.uri) {
      const path = paths.get(decodeURIComponent(response.result.uri));
      if (path !== undefined) definition = { path, range: response.result.range };
    }
  }
  return { diagnostics, definition };
}

export async function readStdlib(module) {
  const results = await session(module, [packet("mufiz/stdlib", {}, 2)]);
  const entries = results.find((response) => response.id === 2)?.result;
  if (!Array.isArray(entries)) throw new Error("The compiler returned no standard-library metadata.");
  return entries;
}

async function session(module, messages, publishDiagnostics = false) {
  const stdin = [
    packet("initialize", {
      rootUri: "file:///workspace",
      initializationOptions: { publishDiagnostics },
      capabilities: { general: { positionEncodings: ["utf-16"] } },
    }, 1),
    packet("initialized", {}),
    ...messages,
    packet("shutdown", null, 3),
    packet("exit", null),
  ].join("");
  const result = await runMufi(module, { args: ["lsp"], files: {}, stdin });
  if (result.code !== 0) throw new Error(result.error || result.stderr || "The bundled MufiZ LSP failed.");
  const results = [...responses(result.stdout)];
  if (results.find((response) => response.id === 1)?.result?.capabilities?.definitionProvider !== true)
    throw new Error("The bundled compiler could not start its language server.");
  return results;
}
