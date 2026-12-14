import { isGeneratedTrace, normalizePath, traceFile } from "./runtime.mjs";

const $ = (selector) => document.querySelector(selector);
const editor = $("#editor");
const runtimeStatus = $("#runtime-status");
const argumentField = $("#arguments");
const runButton = $("#run");
const stopButton = $("#stop");
const projectPicker = $("#projects");
const entryPicker = $("#entry");
const replSource = $("#repl-source");
const fullStdlib = $("#full-stdlib");
const dialog = $("#file-dialog");
const deleteDialog = $("#delete-dialog");
const undoDelete = $("#undo-delete");
const storageKey = "mufi-studio-projects-v2";
const starterEntry = "src/main.mufi";

function packageManifest(name, entryPoint) {
  const packageName =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "mufi-project";
  return `.{
    .package = .{
        .name = "${packageName}",
        .version = "0.1.0",
        .authors = .{},
        .description = "",
        .license = "",
    },
    .project = .{
        .entry_point = ${JSON.stringify(entryPoint)},
    },
}
`;
}

function starterFiles(name) {
  return [
    ["mufi.zon", packageManifest(name, starterEntry)],
    [starterEntry, 'print("Hello, Mufi!");\n'],
  ];
}

function manifestEntry(files) {
  const field = files
    .get("mufi.zon")
    ?.match(/\.entry_point\s*=\s*("(?:[^"\\]|\\.)*")/);
  if (!field) return;
  try {
    const path = normalizePath(JSON.parse(field[1]));
    if (files.has(path) && path.toLowerCase().endsWith(".mufi")) return path;
  } catch {}
}

let projects = new Map();
let projectId;
let files = new Map();
let active = "main.mufi";
let entry = "main.mufi";
let projectStdin = "";
let pendingDelete;
let deletedFile;
let module, replModule, worker, replWorker, timeout, started;
let activeTab = "output";
let outputFromLog = true;

let openFiles = [];
let collapsedFolders = new Set();
let outputs = { stdout: "", stderr: "" };

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved && Array.isArray(saved.projects)) {
    projects = new Map(saved.projects);
    projectId = projects.has(saved.projectId)
      ? saved.projectId
      : projects.keys().next().value;
  }
} catch {}
if (!projectId) {
  let initial = {
    files: starterFiles("Mufi starter"),
    active: starterEntry,
    entry: starterEntry,
  };
  try {
    const old = JSON.parse(localStorage.getItem("mufi-studio-workspace-v1"));
    if (old && Array.isArray(old.files) && old.files.length)
      initial = { ...old, entry: "main.mufi" };
  } catch {}
  projectId = "starter";
  projects.set(projectId, {
    name: "Mufi starter",
    ...initial,
    stdin: "",
  });
}

const savedStarter = projects.get("starter");
if (savedStarter) {
  const starterPaths = new Map(savedStarter.files);
  const startup =
    savedStarter.entry && starterPaths.has(savedStarter.entry)
      ? savedStarter.entry
      : [...starterPaths.keys()].find((path) =>
          path.toLowerCase().endsWith(".mufi"),
        );
  if (startup && !starterPaths.has("mufi.zon")) {
    starterPaths.set("mufi.zon", packageManifest(savedStarter.name, startup));
    savedStarter.files = [...starterPaths];
  }
}

function save() {
  if (!projectId) return;
  projects.set(projectId, {
    name: projects.get(projectId).name,
    files: [...files],
    active,
    entry,
    stdin: projectStdin,
    tabs: openFiles,
  });
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ projectId, projects: [...projects] }),
    );
  } catch {
    $("#result").textContent =
      "Browser storage is full or unavailable. Export this project to keep your edits.";
  }
}

function resetRepl() {
  replWorker?.terminate();
  replWorker = null;
}

function chooseProject(id) {
  const project = projects.get(id);
  if (!project || worker) return;
  resetRepl();
  deletedFile = null;
  projectId = id;
  files = new Map(project.files);
  if (isGeneratedTrace(files.get(traceFile))) files.delete(traceFile);
  const available = workspaceFiles();
  openFiles = (project.tabs || []).filter((name) => available.includes(name));
  collapsedFolders = new Set();
  entry = project.entry;
  projectStdin = project.stdin || "";
  $("#stdin").value = projectStdin;
  replSource.value = "";
  outputs = { stdout: "", stderr: "" };
  argumentField.value = "";
  projectPicker.replaceChildren(
    ...Array.from(projects, ([key, value]) => new Option(value.name, key)),
  );
  projectPicker.value = id;
  selectFile(
    available.includes(project.active) ? project.active : available[0],
  );
  outputFromLog = true;
  selectTab("output");
  $("#result").textContent = `Project: ${project.name}`;
}

function addProject(name, imported, config = {}) {
  name = name.trim();
  if (!name || name.length > 80)
    throw new Error("Enter a project name of up to 80 characters.");
  const paths = new Map();
  for (const [path, text] of imported ?? starterFiles(name)) {
    if (typeof path !== "string" || typeof text !== "string")
      throw new Error("The project contains an invalid text file.");
    const normalized = normalizePath(path);
    if (paths.has(normalized))
      throw new Error(`Duplicate project file: ${normalized}`);
    paths.set(normalized, text);
  }
  for (const path of paths.keys()) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (paths.has(parts.slice(0, i).join("/")))
        throw new Error(`File conflicts with a folder: ${path}`);
    }
  }
  const id = crypto.randomUUID();
  projects.set(id, {
    name,
    files: [...paths],
    entry: config.entry || manifestEntry(paths),
    active: config.active || config.entry || manifestEntry(paths),
    stdin: typeof config.stdin === "string" ? config.stdin : "",
  });
  chooseProject(id);
}

function splitArguments(text) {
  const pieces = [];
  let token = "",
    quote = "",
    escaped = false,
    pending = false;
  for (const char of text) {
    if (escaped) {
      token += char;
      escaped = false;
    } else if (char === "\\" && quote !== "'") escaped = true;
    else if (quote) {
      if (char === quote) quote = "";
      else token += char;
    } else if (char === "'" || char === '"') quote = char;
    else if (/\s/u.test(char)) {
      if (pending) pieces.push(token);
      token = "";
      pending = false;
      continue;
    } else token += char;
    pending = true;
  }
  if (quote || escaped)
    throw new Error("Finish the quoted argument or escape sequence.");
  if (pending) pieces.push(token);
  if (pieces[0] === "mufiz") pieces.shift();
  if (!pieces.length) throw new Error("Enter CLI arguments.");
  return pieces;
}

const fileActions = {
  run: "-r",
  format: "--fmt",
  analyze: "--analyze-bytecode",
  trace: "--trace-sequences",
};

function command(action) {
  if (action === "custom") {
    const args = splitArguments(argumentField.value);
    if (
      args.some((arg) => ["-r", "--run", "--repl"].includes(arg)) &&
      !args.includes("--output-file")
    )
      args.push("--output-file", "log.txt");
    return args;
  }
  const args =
    action === "repl"
      ? ["--repl"]
      : [fileActions[action], action === "run" ? entry : active];
  if (fullStdlib.checked) args.push("--full-stdlib");
  if (action === "run" || action === "repl")
    args.push("--output-file", "log.txt");
  return args;
}

function updateEntry() {
  const scripts = [...files.keys()].filter((name) =>
    name.toLowerCase().endsWith(".mufi"),
  );
  if (!scripts.includes(entry))
    entry = scripts.includes("main.mufi") ? "main.mufi" : scripts[0];
  entryPicker.replaceChildren(...scripts.map((name) => new Option(name, name)));
  if (entry) entryPicker.value = entry;
  else entryPicker.add(new Option("No Mufi files", ""));
  entryPicker.disabled = Boolean(worker) || !entry;
}

const tokenPattern =
  /\/\/[^\n]*|"(?:\\[^]|[^"\\])*"?|\b(?:fun|var|const|if|else|for|while|return|import|from|as|pub|class|self|super|true|false|nil|sym|break|continue)\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w]*(?=\s*\()/g;
let highlighted = null;
function updateHighlight() {
  const layer = $("#highlight");
  const source = editor.value;
  if (source !== highlighted) {
    highlighted = source;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of source.matchAll(tokenPattern)) {
      const token = match[0];
      fragment.append(source.slice(offset, match.index));
      const span = document.createElement("span");
      span.className = token.startsWith("//")
        ? "token-comment"
        : token.startsWith('"')
          ? "token-string"
          : /^\d/.test(token)
            ? "token-number"
            : /^(fun|var|const|if|else|for|while|return|import|from|as|pub|class|self|super|true|false|nil|sym|break|continue)$/.test(
                  token,
                )
              ? "token-keyword"
              : "token-call";
      span.textContent = token;
      fragment.append(span);
      offset = match.index + token.length;
    }
    fragment.append(source.slice(offset), "\n");
    layer.replaceChildren(fragment);
  }
  layer.scrollTop = editor.scrollTop;
  layer.scrollLeft = editor.scrollLeft;
}

function updatePosition() {
  const before = editor.value.slice(0, editor.selectionStart).split("\n");
  $("#position").textContent = active
    ? `Ln ${before.length}, Col ${before.at(-1).length + 1}`
    : "";
  const lines = active ? editor.value.split("\n").length : 0;
  const gutter = $("#line-numbers");
  if (gutter.dataset.lines !== String(lines)) {
    gutter.textContent =
      Array.from({ length: lines }, (_, index) => index + 1).join("\n") + "\n";
    gutter.dataset.lines = lines;
  }
  gutter.scrollTop = editor.scrollTop;
  updateHighlight();
}

function workspaceFiles() {
  return [...files.keys()].filter((name) => name !== "log.txt");
}

function viewFiles() {
  const tree = { directories: new Map(), paths: [] };
  const paths = workspaceFiles();
  for (const path of paths) {
    const parts = path.split("/");
    parts.pop();
    let branch = tree;
    for (const part of parts) {
      if (!branch.directories.has(part))
        branch.directories.set(part, { directories: new Map(), paths: [] });
      branch = branch.directories.get(part);
    }
    branch.paths.push(path);
  }
  function render(branch, prefix) {
    const children = [];
    for (const [name, folder] of [...branch.directories].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const path = prefix + name + "/";
      const item = document.createElement("li");
      const fold = document.createElement("details");
      const label = document.createElement("summary");
      const nested = document.createElement("ul");
      label.textContent = name;
      nested.className = "folder-files";
      nested.append(...render(folder, path));
      fold.open = !collapsedFolders.has(path);
      fold.ontoggle = () =>
        fold.open ? collapsedFolders.delete(path) : collapsedFolders.add(path);
      fold.append(label, nested);
      item.append(fold);
      children.push(item);
    }
    for (const path of branch.paths.sort((a, b) => a.localeCompare(b))) {
      const row = document.createElement("li");
      row.className = "file-row";
      const button = document.createElement("button");
      button.className = "file";
      button.textContent = path.split("/").at(-1);
      button.title = path;
      button.setAttribute("aria-current", String(path === active));
      button.onclick = () => selectFile(path);
      const remove = document.createElement("button");
      remove.className = "remove";
      remove.textContent = "×";
      remove.title = `Delete ${path}`;
      remove.setAttribute("aria-label", `Delete ${path}`);
      remove.disabled = Boolean(worker);
      remove.onclick = () => {
        pendingDelete = path;
        $("#delete-path").textContent = path;
        deleteDialog.showModal();
      };
      row.append(button, remove);
      children.push(row);
    }
    return children;
  }
  const rows = render(tree, "");
  if (!rows.length) {
    const empty = document.createElement("li");
    empty.className = "explorer-empty";
    empty.textContent = "No files";
    rows.push(empty);
  }
  $("#files").replaceChildren(...rows);
}

function viewTabs() {
  openFiles = openFiles.filter((name) => files.has(name) && name !== "log.txt");
  if (active && !openFiles.includes(active)) openFiles.push(active);
  $("#editor-tabs").replaceChildren(
    ...openFiles.map((name) => {
      const tab = document.createElement("div");
      tab.className = "editor-tab" + (name === active ? " current" : "");
      const title = document.createElement("button");
      title.className = "tab-name";
      title.textContent = name.split("/").at(-1);
      title.title = name;
      title.setAttribute("aria-pressed", String(name === active));
      title.onclick = () => selectFile(name);
      const close = document.createElement("button");
      close.textContent = "×";
      close.setAttribute("aria-label", `Close tab ${name}`);
      close.disabled = openFiles.length === 1;
      close.onclick = () => {
        const index = openFiles.indexOf(name);
        openFiles.splice(index, 1);
        selectFile(
          name === active ? openFiles[Math.max(0, index - 1)] : active,
        );
      };
      tab.append(title, close);
      return tab;
    }),
  );
}

function updateUndo() {
  undoDelete.hidden = !deletedFile || files.has(deletedFile.path);
  undoDelete.disabled = Boolean(worker);
}

function selectFile(name) {
  const names = workspaceFiles();
  if (!names.includes(name)) name = names[0] ?? null;
  const contents = name === null ? "" : files.get(name);
  const changed = name !== active || editor.value !== contents;
  active = name;
  if (changed) editor.value = contents;
  editor.disabled = !active;
  $("#download").disabled = !active;
  $("#filename").textContent = active
    ? active.split("/").join("  ›  ")
    : "No file open";
  viewFiles();
  viewTabs();
  updateEntry();
  updatePosition();
  updateUndo();
  save();
}

function setDock(open) {
  $(".studio").classList.toggle("dock-hidden", !open);
  $("#toggle-dock").setAttribute("aria-expanded", String(open));
}

function openRepl() {
  setDock(true);
  selectTab("repl");
  replSource.focus();
}

function toggleDock() {
  setDock($(".studio").classList.contains("dock-hidden"));
}

function refreshRepl() {
  const log = $("#repl-console");
  log.textContent =
    files.get("log.txt")?.replaceAll("\0", "") || "Enter a Mufi statement.";
  log.scrollTop = log.scrollHeight;
  const error = $("#repl-error");
  error.textContent = outputs.stderr.replace(/\x1b\[[0-9;]*m/g, "");
  error.hidden = !outputs.stderr;
}

function currentOutput() {
  return (outputFromLog ? files.get("log.txt") : outputs.stdout) || "";
}

function selectTab(tab) {
  activeTab = tab;
  for (const button of document.querySelectorAll("[data-tab]"))
    button.setAttribute("aria-selected", String(button.dataset.tab === tab));
  $("#repl-pane").hidden = tab !== "repl";
  $("#console").hidden = tab === "repl";
  if (tab === "repl") refreshRepl();
  const text =
    tab === "stderr"
      ? outputs.stderr
      : tab === "repl"
        ? files.get("log.txt")
        : currentOutput();
  $("#console").textContent =
    text?.replaceAll("\0", "") ||
    (tab === "stderr" ? "No diagnostics." : "Run a script to see its output.");
  $("#save-output").disabled = !text;
}

const lockedControls = [
  "#new-file",
  "#import-file",
  "#new-project",
  "#open-project",
  "#import-folder",
  "#projects",
  "#entry",
  "#clear",
  "#reset-repl",
  "#send-repl",
];

function endRun(keepRepl = false) {
  clearTimeout(timeout);
  if (worker && (!keepRepl || worker !== replWorker)) {
    worker.terminate();
    if (worker === replWorker) replWorker = null;
  }
  worker = null;
  runButton.disabled = !module;
  stopButton.disabled = true;
  editor.readOnly = false;
  replSource.readOnly = false;
  for (const selector of lockedControls) $(selector).disabled = false;
  fullStdlib.disabled = false;
  updateEntry();
  updateUndo();
}

function stop(text) {
  endRun();
  viewFiles();
  $("#result").textContent = text;
  if (activeTab === "repl") $("#repl-status").textContent = text;
}

function fail(message) {
  setDock(true);
  outputs.stderr = message;
  selectTab("stderr");

  $("#result").textContent = "Command unavailable";
}

function run(action = "run") {
  if (!module || worker) return;
  if (action === "run" && !entry) {
    fail("Add a .mufi file to this project first.");
    return;
  }
  if (["format", "trace", "analyze"].includes(action) && !active) {
    fail("Open a file in the editor first.");
    return;
  }
  let args;
  try {
    args = command(action);
  } catch (error) {
    fail(error.message);
    return;
  }
  if (args[0] === "pm") {
    fail(
      "Package manager commands are not dispatched by the current MufiZ CLI.",
    );
    return;
  }
  const repl = args.includes("--repl");
  if (repl && action !== "repl") {
    openRepl();
    return;
  }
  if (repl && !replModule) {
    fail("The REPL WebAssembly module could not be loaded.");
    return;
  }
  const source = replSource.value.trim();
  if (repl && !source) {
    replSource.focus();
    return;
  }
  if (repl && ["exit", "quit"].includes(source)) {
    resetRepl();
    replSource.value = "";
    $("#repl-status").textContent = "Session ended";
    return;
  }
  if (repl && source === "help") {
    $("#repl-status").textContent =
      "Enter a statement to run it. Enter exit to end the session.";
    return;
  }

  setDock(true);
  selectTab(repl ? "repl" : "output");
  started = performance.now();
  if (repl) replWorker ??= new Worker("./worker.mjs", { type: "module" });
  worker = repl ? replWorker : new Worker("./worker.mjs", { type: "module" });
  runButton.disabled = true;
  stopButton.disabled = false;
  editor.readOnly = true;
  replSource.readOnly = true;
  for (const selector of lockedControls) $(selector).disabled = true;
  updateUndo();
  fullStdlib.disabled = true;
  viewFiles();
  $("#result").textContent = repl ? "Evaluating…" : "Running…";
  if (repl) $("#repl-status").textContent = "Evaluating…";
  timeout = setTimeout(() => stop("Stopped after 12 seconds"), 12000);
  worker.onerror = (event) => {
    outputs = {
      stdout: "",
      stderr: event.message || "The WebAssembly worker failed.",
    };
    selectTab("stderr");
    if (repl) selectTab("repl");
    stop("Worker failed");
  };
  worker.onmessage = ({ data }) => {
    endRun(repl && data.code !== null);
    const writesLog =
      repl ||
      args.some(
        (arg, i) => arg === "--output-file" && args[i + 1] === "log.txt",
      );
    outputs = {
      stdout: data.stdout || "",
      stderr: [data.stderr, data.error].filter(Boolean).join("\n"),
    };
    if (data.files) files = new Map(Object.entries(data.files));
    selectFile(active);
    outputFromLog = writesLog;
    if (repl) {
      if (data.code === 0) replSource.value = "";
      selectTab("repl");
      if (!$(".studio").classList.contains("dock-hidden")) replSource.focus();
    } else if (
      data.code !== 0 ||
      (!writesLog && !outputs.stdout && outputs.stderr)
    )
      selectTab("stderr");
    else selectTab("output");
    const elapsed = Math.round(performance.now() - started);
    $("#result").textContent =
      data.code === null
        ? `Execution failed · ${elapsed} ms`
        : `Exit ${data.code} · ${elapsed} ms`;
    if (repl) $("#repl-status").textContent = $("#result").textContent;
  };
  worker.postMessage({
    module: repl ? replModule : module,
    repl,
    args,
    source,
    files: Object.fromEntries(files),
    stdin: projectStdin,
    fullStdlib: fullStdlib.checked,
  });
}

editor.addEventListener("input", () => {
  if (!active) return;
  files.set(active, editor.value);
  save();
  updatePosition();
});
for (const event of ["click", "keyup", "select", "scroll"])
  editor.addEventListener(event, updatePosition);
editor.addEventListener("keydown", (event) => {
  if (event.key === "Tab" && !event.shiftKey && !editor.readOnly) {
    event.preventDefault();
    editor.setRangeText(
      "    ",
      editor.selectionStart,
      editor.selectionEnd,
      "end",
    );
    editor.dispatchEvent(new Event("input"));
  }
});
document.addEventListener("keydown", (event) => {
  if (
    !(event.ctrlKey || event.metaKey) ||
    event.isComposing ||
    document.querySelector("dialog[open]")
  )
    return;
  const key = event.key.toLowerCase();
  if (key === "`") {
    event.preventDefault();
    toggleDock();
  } else if (key === "enter") {
    event.preventDefault();
    run("run");
  } else if (event.shiftKey && (key === "f" || event.code === "KeyF")) {
    event.preventDefault();
    run("format");
  } else if (event.altKey && event.code === "KeyT") {
    event.preventDefault();
    run("trace");
  } else if (event.altKey && event.code === "KeyB") {
    event.preventDefault();
    run("analyze");
  } else if (event.altKey && event.code === "KeyE") {
    event.preventDefault();
    openRepl();
  } else if (event.shiftKey && (key === "p" || event.code === "KeyP")) {
    event.preventDefault();
    setDock(true);
    $("#run-settings").open = true;
    argumentField.focus();
  }
});

fullStdlib.onchange = () => {
  resetRepl();
};
$("#stdin").oninput = () => {
  projectStdin = $("#stdin").value;
  save();
};
$("#repl-form").onsubmit = (event) => {
  event.preventDefault();
  run("repl");
};
replSource.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  run("repl");
});
$("#reset-repl").onclick = () => {
  if (worker) return;
  resetRepl();
  replSource.value = "";
  $("#repl-status").textContent = "Session reset";
  replSource.focus();
};
argumentField.onkeydown = (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  event.stopPropagation();
  run("custom");
};
runButton.onclick = () => run("run");
stopButton.onclick = () => stop("Stopped");
for (const button of document.querySelectorAll("[data-tab]"))
  button.onclick = () =>
    button.dataset.tab === "repl" ? openRepl() : selectTab(button.dataset.tab);
$("#toggle-dock").onclick = toggleDock;
$("#hide-dock").onclick = () => setDock(false);
$("#save-output").onclick = () => {
  const isOutput = activeTab !== "stderr";
  download(
    activeTab === "repl"
      ? files.get("log.txt")
      : isOutput
        ? currentOutput()
        : outputs.stderr,
    isOutput ? "log.txt" : "diagnostics.txt",
    "text/plain;charset=utf-8",
  );
};
$("#clear").onclick = () => {
  if (activeTab === "repl" || (activeTab === "output" && outputFromLog)) {
    if (files.has("log.txt")) files.set("log.txt", "");
    save();
  } else if (activeTab === "output") outputs.stdout = "";
  else outputs.stderr = "";
  selectTab(activeTab);
};
for (const button of document.querySelectorAll(".menu-popover button"))
  button.addEventListener("click", () => {
    $(".project-menu").open = false;
  });
$("#cancel-delete").onclick = () => deleteDialog.close();
deleteDialog.addEventListener("close", () => {
  pendingDelete = null;
});
$("#delete-form").onsubmit = (event) => {
  event.preventDefault();
  const path = pendingDelete;
  if (worker || !files.has(path)) return;
  deletedFile = { path, contents: files.get(path), wasEntry: entry === path };
  files.delete(path);
  openFiles = openFiles.filter((name) => name !== path);
  deleteDialog.close();
  selectFile(path === active ? openFiles.at(-1) : active);
  $("#result").textContent = `Deleted ${path}`;
  undoDelete.focus();
};
undoDelete.onclick = () => {
  if (worker || !deletedFile || files.has(deletedFile.path)) return;
  const { path, contents, wasEntry } = deletedFile;
  deletedFile = null;
  files.set(path, contents);
  if (wasEntry) entry = path;
  selectFile(path);
  $("#result").textContent = `Restored ${path}`;
  editor.focus();
};
$("#new-file").onclick = () => {
  $("#new-path").value = "";
  $("#path-error").textContent = "";
  dialog.showModal();
};
$("#cancel-file").onclick = () => dialog.close();
$("#file-form").onsubmit = (event) => {
  event.preventDefault();
  try {
    const path = normalizePath($("#new-path").value);
    if (path === "log.txt")
      throw new Error("The Output panel manages log.txt.");
    if (files.has(path)) throw new Error("That file already exists.");
    files.set(path, "");
    selectFile(path);
    dialog.close();
    editor.focus();
  } catch (error) {
    $("#path-error").textContent = error.message;
  }
};

$("#import-file").onclick = () => $("#file-input").click();
$("#file-input").onchange = async (event) => {
  const input = event.currentTarget;
  let last;
  try {
    for (const file of input.files) {
      const path = normalizePath(file.name);
      if (files.has(path) && !confirm(`Replace ${path}?`)) continue;
      files.set(path, await file.text());
      last = path;
    }
    if (last) selectFile(last);
  } catch (error) {
    outputs.stderr = error.message;
    selectTab("stderr");
  } finally {
    input.value = "";
  }
};
function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("#download").onclick = () =>
  download(
    files.get(active),
    active.split("/").at(-1),
    "text/plain;charset=utf-8",
  );
projectPicker.onchange = () => chooseProject(projectPicker.value);
entryPicker.onchange = () => {
  entry = entryPicker.value;
  save();
};
const projectDialog = $("#project-dialog");
$("#new-project").onclick = () => {
  $("#project-name").value = "";
  $("#project-error").textContent = "";
  projectDialog.showModal();
};
$("#cancel-project").onclick = () => projectDialog.close();
$("#project-form").onsubmit = (event) => {
  event.preventDefault();
  try {
    addProject($("#project-name").value);
    projectDialog.close();
  } catch (error) {
    $("#project-error").textContent = error.message;
  }
};
$("#export-project").onclick = () => {
  const project = projects.get(projectId);
  download(
    JSON.stringify(
      { format: "mufi-studio-project", version: 1, ...project },
      null,
      2,
    ),
    (project.name.replace(/[^\p{L}\p{N}._-]+/gu, "-") || "mufi-project") +
      ".mufiproject",
    "application/json",
  );
};
$("#open-project").onclick = () => $("#project-input").click();
$("#project-input").onchange = async (event) => {
  const input = event.currentTarget;
  try {
    if (!input.files.length) return;
    const project = JSON.parse(await input.files[0].text());
    if (
      project?.format !== "mufi-studio-project" ||
      project.version !== 1 ||
      !Array.isArray(project.files) ||
      typeof project.name !== "string" ||
      !project.files.every((file) => Array.isArray(file) && file.length === 2)
    )
      throw new Error("Choose a valid .mufiproject backup.");
    addProject(project.name, project.files, project);
  } catch (error) {
    fail(error.message);
  } finally {
    input.value = "";
  }
};
$("#import-folder").onclick = () => $("#folder-input").click();
$("#folder-input").onchange = async (event) => {
  const input = event.currentTarget;
  try {
    if (!input.files.length) return;
    const folder = input.files[0].webkitRelativePath.split("/")[0];
    const selected = [...input.files].filter((file) =>
      /\.(mufi|zon|json|txt|toml|yaml|yml|csv|md)$/i.test(file.name),
    );
    if (!selected.length)
      throw new Error("The folder contains no supported text files.");
    const entries = await Promise.all(
      selected.map(async (file) => [
        file.webkitRelativePath.slice(folder.length + 1),
        await file.text(),
      ]),
    );
    addProject(folder, entries);
  } catch (error) {
    fail(error.message);
  } finally {
    input.value = "";
  }
};
chooseProject(projectId);
async function loadModule(filename) {
  const response = await fetch(filename);
  if (!response.ok)
    throw new Error(`Could not load ${filename} (HTTP ${response.status}).`);
  return WebAssembly.compile(await response.arrayBuffer());
}
const replLoading = loadModule("./repl.wasm")
  .then((value) => {
    replModule = value;
  })
  .catch(() => {});
try {
  module = await loadModule("./mufiz.wasm");
  runtimeStatus.classList.add("ready");
  runtimeStatus.lastElementChild.textContent = "WASM ready";
  await replLoading;
  runButton.disabled = false;
} catch (error) {
  runtimeStatus.classList.add("failed");
  runtimeStatus.lastElementChild.textContent = "WASM unavailable";
  outputs.stderr = error.message;
  selectTab("stderr");
}
