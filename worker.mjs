import { runMufi, startRepl } from "./runtime.mjs";

let evaluate;
self.onmessage = async ({ data }) => {
  try {
    if (data.repl) {
      evaluate ??= await startRepl(data.module, data.fullStdlib);
      self.postMessage(evaluate(data));
    } else {
      self.postMessage(await runMufi(data.module, data));
    }
  } catch (error) {
    self.postMessage({ code: null, error: error.message });
  }
};
