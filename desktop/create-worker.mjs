import workerSource from "./worker-source.mjs";

const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));

export function createWorker() {
  return new Worker(workerUrl);
}
