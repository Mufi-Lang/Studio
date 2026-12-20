import { readStdlib, runLanguageServer } from "./lsp-session.mjs";
import { runMufi, startRepl } from "./runtime.mjs";

let evaluate;
self.onmessage = async ({ data }) => {
  try {
    if (data.stdlib) {
      self.postMessage({ entries: await readStdlib(await WebAssembly.compile(data.wasm)) });
    } else if (data.lsp) {
      self.postMessage(await runLanguageServer(await WebAssembly.compile(data.wasm), data.lsp));
    } else if (data.repl) {
      evaluate ??= await startRepl(await WebAssembly.compile(data.wasm));
      self.postMessage(evaluate(data));
    } else {
      self.postMessage(await runMufi(await WebAssembly.compile(data.wasm), data));
    }
  } catch (error) {
    self.postMessage({ code: null, error: error.message });
  }
};
