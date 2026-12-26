// LSP positions count UTF-16 code units, as JavaScript strings do.
export function positionForOffset(source, offset) {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines.at(-1).length };
}

export function offsetForPosition(source, position) {
  if (!Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position.character) ||
      position.line < 0 || position.character < 0) return null;
  let start = 0;
  for (let line = 0; line < position.line; line++) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) return null;
    start = newline + 1;
  }
  const newline = source.indexOf("\n", start);
  const limit = newline < 0 ? source.length : newline;
  return Math.min(start + position.character, limit);
}

export function createLanguageServer(createWorker, getWasm) {
  function request(message) {
    const wasm = getWasm();
    if (!wasm) return Promise.reject(new Error("The compiler is loading."));
    return new Promise((resolve, reject) => {
      const task = createWorker();
      const timer = setTimeout(() => {
        task.terminate();
        reject(new Error("Live compiler analysis timed out."));
      }, 5000);
      function finish(callback, value) {
        clearTimeout(timer);
        task.terminate();
        callback(value);
      }
      task.onmessage = ({ data }) => {
        if (data.error) finish(reject, new Error(data.error));
        else finish(resolve, data);
      };
      task.onerror = ({ message }) => finish(reject, new Error(message || "The language server worker failed."));
      try {
        task.postMessage({ wasm, ...message });
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  function analyze(files, active, position, feature) {
    return request({ lsp: { files: Object.fromEntries(files), active, position, feature } });
  }

  async function projectRequest(files, path, position, feature) {
    const sources = [...files].filter(([name]) => name.toLowerCase().endsWith(".mufi"));
    try {
      return (await analyze(sources, path, position, feature))[feature];
    } catch {
      return undefined;
    }
  }

  return {
    async stdlib() {
      return (await request({ stdlib: true })).entries;
    },
    async diagnostics(path, source) {
      try {
        return await analyze([[path, source]], path, null);
      } catch (error) {
        return { error: error.message };
      }
    },
    // References, rename and hover: report the server's reason when it refuses.
    async symbol(files, active, position, feature, extra) {
      const sources = Object.fromEntries(
        [...files].filter(([name]) => name.toLowerCase().endsWith(".mufi")));
      try {
        const reply = await request({ lsp: { files: sources, active, position, feature, extra } });
        return { result: reply[feature], error: reply.error };
      } catch (error) {
        return { error: error.message };
      }
    },
    async format(path, source, options) {
      try {
        return (await request({ lsp: {
          files: { [path]: source }, active: path, position: null, feature: "formatting", options,
        } })).formatting;
      } catch {
        return undefined;
      }
    },
    definition: (files, path, position) => projectRequest(files, path, position, "definition"),
    completion: (files, path, position) => projectRequest(files, path, position, "completion"),
    signatureHelp: (files, path, position) => projectRequest(files, path, position, "signatureHelp"),
  };
}
