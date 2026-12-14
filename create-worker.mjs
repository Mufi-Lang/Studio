export function createWorker() {
  return new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
}
