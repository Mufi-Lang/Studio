import { runMufi, startRepl } from "./runtime.mjs";

let evaluate;
self.onmessage = async ({ data }) => {
  try {
    if (data.repl) {
      evaluate ??= await startRepl(await WebAssembly.compile(data.wasm), data.fullStdlib);
      self.postMessage(evaluate(data));
    } else {
      self.postMessage(await runMufi(await WebAssembly.compile(data.wasm), data));
    }
  } catch (error) {
    self.postMessage({ code: null, error: error.message });
  }
};
