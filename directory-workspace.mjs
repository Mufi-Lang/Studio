import { isGeneratedTrace, traceFile } from "./runtime.mjs";

const supportedText = /\.(mufi|zon|json|txt|toml|yaml|yml|csv|md)$/i;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function usableName(name) {
  return name && name.trim() === name && !name.startsWith(".") && !/[\\/:\0]/.test(name);
}

export function validateDirectoryPath(path) {
  if (path === "log.txt" || !path.split("/").every(usableName) || !supportedText.test(path))
    throw new Error("Use a supported text filename inside the open folder.");
}

export function directoryChanges(saved, current) {
  const changes = [];
  for (const path of new Set([...saved.keys(), ...current.keys()])) {
    const before = saved.get(path) ?? null;
    const after = current.get(path) ?? null;
    if (path === "log.txt" || (path === traceFile && isGeneratedTrace(after))) continue;
    if (before !== after) changes.push({ path, before, after });
  }
  return changes;
}

async function browserFiles(directory, prefix = "") {
  const files = [];
  for await (const handle of directory.values()) {
    if (!usableName(handle.name)) continue;
    const path = prefix + handle.name;
    if (handle.kind === "directory") {
      files.push(...await browserFiles(handle, path + "/"));
    } else if (path !== "log.txt" && supportedText.test(path)) {
      const file = await handle.getFile();
      const bytes = await file.arrayBuffer();
      let source;
      try {
        source = decoder.decode(bytes);
      } catch {
        continue;
      }
      if (path !== traceFile || !isGeneratedTrace(source)) files.push([path, source]);
    }
  }
  return files;
}

async function writeBrowserFile(root, { path, before, after }) {
  validateDirectoryPath(path);
  const segments = path.split("/");
  const name = segments.pop();
  let parent = root;
  try {
    for (const part of segments) {
      parent = await parent.getDirectoryHandle(part, { create: before === null && after !== null });
    }
  } catch (error) {
    if (error.name === "NotFoundError") throw new Error(`${path} changed on disk. Reopen the folder to reload it.`);
    throw error;
  }
  let file;
  try {
    file = await parent.getFileHandle(name);
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
  }
  const existing = file ? decoder.decode(await (await file.getFile()).arrayBuffer()) : null;
  if (existing !== before) throw new Error(`${path} changed on disk. Reopen the folder to reload it.`);
  if (after === null) {
    await parent.removeEntry(name);
  } else {
    file ??= await parent.getFileHandle(name, { create: true });
    const writable = await file.createWritable();
    try {
      await writable.write(after);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
  }
}

export function canOpenDirectory() {
  return Boolean(window.__TAURI__?.core || window.showDirectoryPicker);
}

export async function openDirectory() {
  const desktop = window.__TAURI__?.core;
  if (desktop) {
    const selection = await desktop.invoke("open_directory");
    if (!selection) return null;
    const [id, name, files] = selection;
    return {
      name, files,
      isSame: (other) => other.nativeId === id,
      nativeId: id,
      write: ({ path, before, after }) => desktop.invoke("write_directory_file", { id, path, before, after }),
    };
  }
  if (!window.showDirectoryPicker) return null;
  const handle = await window.showDirectoryPicker({ mode: "readwrite" });
  return {
    name: handle.name,
    files: await browserFiles(handle),
    handle,
    isSame: (other) => other.handle ? handle.isSameEntry(other.handle) : false,
    write: (change) => writeBrowserFile(handle, change),
  };
}
