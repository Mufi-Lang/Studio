import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const dist = new URL("desktop-dist/", root);
await rm(dist, { recursive: true, force: true });
await mkdir(dist);
await Promise.all(
  ["style.css", "assets", "compilers", "LICENSE-MufiZ",
   "vendor/LICENSE-APACHE", "vendor/LICENSE-MIT"].map((path) =>
    cp(new URL(path, root), new URL(path, dist), { recursive: true }),
  ),
);

// Tauri rejects a src-tauri folder in frontendDist, so stage only the version.
const { version } = JSON.parse(await readFile(new URL("src-tauri/tauri.conf.json", root), "utf8"));
await writeFile(new URL("studio-version.json", dist), JSON.stringify({ version }));

const html = await readFile(new URL("playground.html", root), "utf8");
await writeFile(new URL("index.html", dist), html.replace("<html ", "<html data-native-menus "));

// A classic blob worker also works in webviews that restrict worker URLs
// served by custom protocols.
const { outputFiles: [worker] } = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["worker.mjs"],
  bundle: true,
  write: false,
  format: "iife",
});
await writeFile(new URL("worker-source.mjs", dist), `export default ${JSON.stringify(worker.text)};\n`);
await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["app.mjs"],
  outfile: fileURLToPath(new URL("app.mjs", dist)),
  bundle: true,
  format: "esm",
  plugins: [{
    name: "desktop-worker",
    setup(builder) {
      builder.onResolve({ filter: /^\.\/create-worker\.mjs$/ }, () => ({
        path: fileURLToPath(new URL("desktop/create-worker.mjs", root)),
      }));
      builder.onResolve({ filter: /^\.\/worker-source\.mjs$/ }, () => ({
        path: fileURLToPath(new URL("worker-source.mjs", dist)),
      }));
    },
  }],
});
await rm(new URL("worker-source.mjs", dist));
