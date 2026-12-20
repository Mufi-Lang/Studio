import {
  WASI,
  File,
  OpenFile,
  ConsoleStdout,
  Directory,
  PreopenDirectory,
} from "./vendor/index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const outputLimit = 256 * 1024;

export const traceFile = "vm_trace.csv";

export function isGeneratedTrace(content) {
  return (
    typeof content === "string" &&
    content.startsWith("# MufiZ VM Instruction Trace\n")
  );
}

export function normalizePath(path) {
  const parts = path.trim().replaceAll("\\", "/").split("/");
  if (parts.some((part) => part === ".." || part.includes("\0")))
    throw new Error("Use a path inside the workspace.");
  const result = parts.filter((part) => part && part !== ".").join("/");
  if (!result) throw new Error("Enter a file name.");
  return result;
}

function capture(limit = outputLimit) {
  const decoder = new TextDecoder();
  let size = 0;
  let truncated = false;
  let text = "";
  const device = new ConsoleStdout((bytes) => {
    const available = Math.max(0, limit - size);
    text += decoder.decode(bytes.subarray(0, available), { stream: true });
    size += Math.min(bytes.length, available);
    truncated ||= bytes.length > available;
  });
  return {
    device,
    result() {
      const result =
        text + decoder.decode() + (truncated ? "\n[Output truncated]\n" : "");
      text = "";
      size = 0;
      truncated = false;
      return result;
    },
  };
}

function loadFiles(root, files) {
  root.dir.contents.clear();
  for (const [path, content] of Object.entries(files)) {
    const parts = normalizePath(path).split("/");
    const name = parts.pop();
    let folder = root.dir;
    for (const part of parts) {
      if (!folder.contents.has(part))
        folder.contents.set(part, new Directory([]));
      folder = folder.contents.get(part);
      if (!(folder instanceof Directory))
        throw new Error(`A file blocks directory ${part}.`);
    }
    folder.contents.set(name, new File(encoder.encode(content)));
  }
}
function createHost(args, files, stdin) {
  const root = new PreopenDirectory(".", []);
  loadFiles(root, files);
  const stdout = capture(args[0] === "lsp" ? 4 * 1024 * 1024 : outputLimit);
  const stderr = capture();
  const wasi = new WASI(
    ["mufiz", ...args],
    [],
    [
      new OpenFile(new File(encoder.encode(stdin))),
      stdout.device,
      stderr.device,
      root,
    ],
  );
  function report(code, error = "") {
    const updated = Object.create(null);
    function collect(directory, prefix = "") {
      for (const [name, entry] of directory.contents) {
        if (entry instanceof Directory) collect(entry, prefix + name + "/");
        else if (entry instanceof File)
          updated[prefix + name] = decoder.decode(entry.data);
      }
    }
    collect(root.dir);
    if (
      args.includes("--trace-sequences") &&
      isGeneratedTrace(updated[traceFile])
    ) {
      if (
        Object.hasOwn(files, traceFile) &&
        !isGeneratedTrace(files[traceFile])
      )
        updated[traceFile] = files[traceFile];
      else delete updated[traceFile];
    }
    return {
      code,
      error,
      stdout: stdout.result(),
      stderr: stderr.result(),
      files: updated,
    };
  }
  return { root, wasi, report };
}

export async function runMufi(module, { args, files, stdin = "" }) {
  const host = createHost(args, files, stdin);
  try {
    const instance = await WebAssembly.instantiate(module, {
      wasi_snapshot_preview1: host.wasi.wasiImport,
    });
    return host.report(host.wasi.start(instance));
  } catch (error) {
    return host.report(null, error.message || String(error));
  }
}

export async function startRepl(module) {
  const host = createHost([], {}, "");
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: host.wasi.wasiImport,
  });
  host.wasi.initialize(instance);
  const api = instance.exports;
  if (api.repl_init() !== 0)
    throw new Error("Could not initialize the Mufi REPL.");
  return ({ source, files, stdin }) => {
    try {
      loadFiles(host.root, files);
      host.wasi.fds[0] = new OpenFile(new File(encoder.encode(stdin)));
      const bytes = encoder.encode(source);
      if (bytes.includes(0))
        throw new Error("REPL input contains a null byte.");
      const pointer = api.repl_alloc(bytes.length);
      if (!pointer) throw new Error("Could not allocate REPL input.");
      new Uint8Array(api.memory.buffer, pointer, bytes.length).set(bytes);
      const code = api.repl_eval(pointer, bytes.length);
      return host.report(
        code,
        code === 3 ? "Could not write REPL output to log.txt." : "",
      );
    } catch (error) {
      return host.report(null, error.message || String(error));
    }
  };
}
