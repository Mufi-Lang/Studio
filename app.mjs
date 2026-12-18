import { canOpenDirectory, directoryChanges, openDirectory, validateDirectoryPath } from "./directory-workspace.mjs";
import { cleanDiagnosticText, diagnosticPath, diagnosticRange, parseDiagnostics } from "./diagnostics.mjs";
import { activeCall, createProjectIndex } from "./project-symbols.mjs";
import {
  completionRange,
  keywords,
  matchCompletions,
  readStdlibCompletions,
} from "./completions.mjs";
import { createWorker } from "./create-worker.mjs";
import { isGeneratedTrace, normalizePath, traceFile } from "./runtime.mjs";

const $ = (selector) => document.querySelector(selector);
const editor = $("#editor");
const completionPopup = $("#completions");
const signatureHelp = $("#signature-help");
const projectSymbols = createProjectIndex();
const completionList = $("#completion-list");
const completionDescription = $("#completion-description");
let coreCompletions = new Map();
let completion;
let insertingCompletion = false;
const runtimeStatus = $("#runtime-status");
const settingsDialog = $("#settings-dialog");
const commandDialog = $("#command-dialog");
const argumentField = $("#arguments");
const docsDialog = $("#docs-dialog");
const buildDocsButton = $("#build-docs");
const viewDocsButton = $("#view-docs");
const docsPage = $("#docs-page");
const docsContent = $("#docs-content");
const projectDocs = new Map();
let buildingDocs = false;
const stdinField = $("#stdin");
const runButton = $("#run");
const stopButton = $("#stop");
const projectPicker = $("#projects");
const entryPicker = $("#entry");
const replSource = $("#repl-source");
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
const directoryProjects = new Map();
const openDirectoryButton = $("#open-directory");
const saveDirectoryButton = $("#save-directory");
openDirectoryButton.hidden = !canOpenDirectory();
let projectId;
let files = new Map();
let active = "main.mufi";
let entry = "main.mufi";
let projectStdin = "";
let pendingDelete;
let deletedFile;
let wasm, replWasm, worker, replWorker, timeout, started;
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
  updateDirectoryActions();
  if (directoryProjects.has(projectId)) return;
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ projectId, projects: [...projects].filter(([id]) => !directoryProjects.has(id)) }),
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
  viewDocsButton.disabled = !projectDocs.has(id);
  files = new Map(project.files);
  if (isGeneratedTrace(files.get(traceFile))) files.delete(traceFile);
  const available = workspaceFiles();
  openFiles = (project.tabs || []).filter((name) => available.includes(name));
  collapsedFolders = new Set();
  entry = project.entry;
  projectStdin = project.stdin || "";
  stdinField.value = projectStdin;
  replSource.value = "";
  argumentField.value = "";
  outputs = { stdout: "", stderr: "" };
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

function addProject(name, imported, config = {}, directory = null) {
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
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  projects.set(id, {
    name,
    files: [...paths],
    entry: config.entry || manifestEntry(paths),
    active: config.active || config.entry || manifestEntry(paths),
    stdin: typeof config.stdin === "string" ? config.stdin : "",
  });
  if (directory) directoryProjects.set(id, { directory, saved: new Map(paths), saving: false });
  chooseProject(id);
}

function isDirectoryDirty(project, id) {
  const current = id === projectId ? files : new Map(projects.get(id).files);
  return directoryChanges(project.saved, current).length > 0;
}

function updateDirectoryActions() {
  const project = directoryProjects.get(projectId);
  saveDirectoryButton.hidden = !project;
  saveDirectoryButton.disabled = !project || Boolean(worker) || project.saving || !isDirectoryDirty(project, projectId);
}

let openingDirectory = false;
openDirectoryButton.onclick = async () => {
  if (openingDirectory || worker) return;
  openingDirectory = true;
  try {
    const directory = await openDirectory();
    if (!directory || worker) return;
    for (const [id, project] of directoryProjects) {
      if (!await directory.isSame(project.directory)) continue;
      if (project.saving || worker) return;
      if (isDirectoryDirty(project, id) && !confirm("Reload this folder and discard its unsaved changes?")) {
        chooseProject(id);
        return;
      }
      project.directory = directory;
      project.saved = new Map(directory.files);
      projects.get(id).files = directory.files;
      chooseProject(id);
      return;
    }
    if (!worker) addProject(directory.name.trim().slice(0, 80) || "Folder", directory.files, {}, directory);
  } catch (error) {
    if (error.name !== "AbortError") fail(String(error.message ?? error));
  } finally {
    openingDirectory = false;
  }
};

saveDirectoryButton.onclick = async () => {
  const id = projectId;
  const project = directoryProjects.get(id);
  if (!project || worker || project.saving) return;
  const changes = directoryChanges(project.saved, files);
  if (!changes.length) return;
  project.saving = true;
  updateDirectoryActions();
  try {
    for (const change of changes) {
      await project.directory.write(change);
      if (change.after === null) project.saved.delete(change.path);
      else project.saved.set(change.path, change.after);
    }
    if (id === projectId) $("#result").textContent = "Folder changes saved";
  } catch (error) {
    fail(String(error.message ?? error));
    $("#result").textContent = "Folder save incomplete";
  } finally {
    project.saving = false;
    updateDirectoryActions();
  }
};

window.addEventListener("beforeunload", (event) => {
  if ([...directoryProjects].some(([id, project]) => project.saving || isDirectoryDirty(project, id))) {
    event.preventDefault();
    event.returnValue = "";
  }
});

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
    if (args.includes("-r") || args.includes("--run")) {
      if (!args.includes("--output-file")) args.push("--output-file", "log.txt");
      if (!args.some((arg) => ["-h", "--help", "-v", "--version", "--repl", "--diagnostics=json"].includes(arg))) {
        args.push("--diagnostics=json");
      }
    }
    return args;
  }
  const args =
    action === "repl"
      ? ["--repl"]
      : [fileActions[action], action === "run" ? entry : active];
  if (action === "run") args.push("--diagnostics=json");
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

const tokenPattern = new RegExp(
  String.raw`\/\/[^\n]*|"(?:\\[^]|[^"\\])*"?|\b(?:${[...keywords].join("|")})\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w]*(?=\s*\()`,
  "g",
);
const zonTokenPattern =
  /(?<comment>\/\/[^\r\n]*)|(?<string>\\\\[^\r\n]*|"(?:\\[^]|[^"\\\r\n])*"?|'(?:\\[^]|[^'\\\r\n])*')|(?<field>\.(?:[A-Za-z_][\w]*|@"(?:\\[^]|[^"\\])*")(?=\s*=))|(?<tag>\.(?:[A-Za-z_][\w]*|@"(?:\\[^]|[^"\\])*"))|(?<keyword>\b(?:true|false|null|inf|nan)\b)|(?<number>-?\b(?:0[xX][\da-fA-F_]+(?:\.[\da-fA-F_]+)?(?:[pP][+-]?[\d_]+)?|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)\b)/g;
let highlightedZon = false;
let highlighted = null;
function updateHighlight() {
  const layer = $("#highlight");
  const source = editor.value;
  const zon = active?.toLowerCase().endsWith(".zon") ?? false;
  if (source !== highlighted || zon !== highlightedZon) {
    highlighted = source;
    highlightedZon = zon;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of source.matchAll(zon ? zonTokenPattern : tokenPattern)) {
      const token = match[0];
      fragment.append(source.slice(offset, match.index));
      const span = document.createElement("span");
      if (zon) span.className = `token-${Object.keys(match.groups).find(
        (name) => match.groups[name] !== undefined,
      )}`;
      else if (token.startsWith("//")) span.className = "token-comment";
      else if (token.startsWith('"')) span.className = "token-string";
      else if (/^\d/.test(token)) span.className = "token-number";
      else if (keywords.has(token)) span.className = "token-keyword";
      else span.className = "token-call";
      span.textContent = token;
      fragment.append(span);
      offset = match.index + token.length;
    }
    // Keep an invisible glyph so WebKit and Chromium can measure the final caret.
    fragment.append(source.slice(offset) + "\u200b");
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
  if (changed) {
    closeCompletions();
    editor.value = contents;
  }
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
  if (outputs.repl && outputs.report) {
    error.hidden = !outputs.report.error && !outputs.report.diagnostics.length && !outputs.report.truncated;
    if (!error.hidden) showStructuredDiagnostics(error, outputs.report, outputs.sourceFiles);
  } else {
    error.textContent = outputs.repl ? outputs.stderr : "";
    error.hidden = !error.textContent;
  }
}

function currentOutput() {
  return (outputFromLog ? files.get("log.txt") : outputs.stdout) || "";
}

function diagnosticExcerpt(source, [start, end], replacement) {
  const text = source.replace(/\r\n?/g, "\n");
  const lineStart = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
  const newline = text.indexOf("\n", start);
  const lineEnd = newline < 0 ? text.length : newline;
  const excerpt = document.createElement("code");
  excerpt.className = "diagnostic-excerpt";
  const lineNumber = document.createElement("span");
  lineNumber.className = "diagnostic-line-number";
  lineNumber.textContent = String(text.slice(0, lineStart).split("\n").length);
  const line = document.createElement("span");
  const highlight = document.createElement("mark");
  if (replacement === undefined) {
    highlight.textContent = text.slice(start, Math.min(end, lineEnd)) || " ";
  } else {
    highlight.className = "diagnostic-insertion";
    highlight.textContent = replacement;
  }
  line.append(text.slice(lineStart, start), highlight, text.slice(Math.min(end, lineEnd), lineEnd));
  excerpt.append(lineNumber, line);
  return excerpt;
}

function showStructuredDiagnostics(panel, report, sourceFiles) {
  panel.replaceChildren();
  const appendMessage = (text) => {
    const note = document.createElement("p");
    note.textContent = text;
    panel.append(note);
  };

  const reveal = (path, source, range) => {
    if (worker) return;
    if (files.get(path) !== source) {
      $("#result").textContent = "Source changed. Run the script again to refresh diagnostics.";
      return;
    }
    revealEditorRange(path, ...range);
  };

  for (const diagnostic of report.diagnostics) {
    const span = diagnostic.primarySpan;
    const path = diagnosticPath(span);
    const replSpan = diagnostic.phase === "compile" && /^<repl:\d+>$/.test(span?.path ?? "");
    const source = path ? sourceFiles.get(path) : replSpan ? outputs.replInput : undefined;
    const range = source !== undefined
      ? diagnosticRange(source, span) : null;
    const row = document.createElement(range && path ? "button" : "div");
    row.className = "diagnostic-row";
    if (range && path) {
      row.type = "button";
      row.onclick = () => reveal(path, source, range);
    }
    const location = document.createElement("span");
    location.className = "diagnostic-location";
    location.textContent = [
      diagnostic.code,
      span?.path && [span.path, span.line, span.column].filter(Boolean).join(":"),
    ].filter(Boolean).join(" · ");
    const message = document.createElement("span");
    message.textContent = diagnostic.message;
    row.append(location, message);
    if (range) row.append(diagnosticExcerpt(source, range));
    for (const suggestion of diagnostic.suggestions ?? []) {
      if (typeof suggestion?.message !== "string") continue;
      const help = document.createElement("span");
      help.className = "diagnostic-suggestion";
      help.textContent = suggestion.message;
      const edit = suggestion.edit && source !== undefined && typeof suggestion.fix === "string"
        ? diagnosticRange(source, { startByte: suggestion.edit.start, endByte: suggestion.edit.end })
        : null;
      for (const text of [edit ? null : suggestion.fix, suggestion.example]) {
        if (typeof text !== "string" || !text) continue;
        const code = document.createElement("code");
        code.textContent = text;
        help.append(" ", code);
      }
      row.append(help);
      if (edit) row.append(diagnosticExcerpt(source, edit, suggestion.fix));
    }
    panel.append(row);
    for (const site of diagnostic.importSites ?? []) {
      if (typeof site?.path !== "string") continue;
      const importPath = diagnosticPath(site);
      const importSource = importPath ? sourceFiles.get(importPath) : undefined;
      const importRange = importSource === undefined ? null : diagnosticRange(importSource, site);
      const note = document.createElement(importRange ? "button" : "div");
      note.className = "diagnostic-row diagnostic-suggestion";
      note.textContent = `Imported here · ${site.path}${site.line ? `:${site.line}` : ""}`;
      if (importRange) {
        note.type = "button";
        note.onclick = () => reveal(importPath, importSource, importRange);
      }
      panel.append(note);
    }
  }
  if (!report.diagnostics.length) appendMessage(report.error || "No diagnostics.");
  if (report.truncated) appendMessage("Some diagnostics were omitted.");
}

function selectTab(tab) {
  activeTab = tab;
  for (const button of document.querySelectorAll("[data-tab]"))
    button.setAttribute("aria-selected", String(button.dataset.tab === tab));
  $("#repl-pane").hidden = tab !== "repl";
  const panel = $("#structured-diagnostics");
  const structured = tab === "stderr" && outputs.report;
  panel.hidden = !structured;
  $("#console").hidden = tab === "repl" || Boolean(structured);
  if (structured) showStructuredDiagnostics(panel, outputs.report, outputs.sourceFiles);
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
  "#open-directory",
  "#projects",
  "#entry",
  "#clear",
  "#reset-repl",
  "#send-repl",
  "#settings",
];

function endRun(keepRepl = false) {
  clearTimeout(timeout);
  if (worker && (!keepRepl || worker !== replWorker)) {
    worker.terminate();
    if (worker === replWorker) replWorker = null;
  }
  worker = null;
  runButton.disabled = !wasm;
  stopButton.disabled = true;
  editor.readOnly = false;
  replSource.readOnly = false;
  for (const selector of lockedControls) $(selector).disabled = false;
  updateEntry();
  updateUndo();
  updateDirectoryActions();
}

function stop(text) {
  endRun();
  viewFiles();
  $("#result").textContent = text;
  if (activeTab === "repl") $("#repl-status").textContent = text;
}

function fail(message) {
  setDock(true);
  outputs = { stdout: outputs.stdout, stderr: message };
  selectTab("stderr");

  $("#result").textContent = "Command unavailable";
}

function run(action = "run") {
  if (!wasm || worker) return;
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
  if (args.length === 2 && args[0] === "pm" && args[1] === "docs") {
    void buildDocs();
    return;
  }
  if (args[0] === "pm") {
    fail("Studio supports pm docs.");
    return;
  }
  const repl = action === "repl";
  if (!repl && args.includes("--repl")) {
    openRepl();
    return;
  }
  if (repl && !replWasm) {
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

  const sourceFiles = new Map(files);
  setDock(true);
  selectTab(repl ? "repl" : "output");
  started = performance.now();
  if (repl) replWorker ??= createWorker();
  worker = repl ? replWorker : createWorker();
  runButton.disabled = true;
  stopButton.disabled = false;
  closeCompletions();
  editor.readOnly = true;
  replSource.readOnly = true;
  for (const selector of lockedControls) $(selector).disabled = true;
  updateDirectoryActions();
  updateUndo();
  viewFiles();
  $("#result").textContent = repl ? "Evaluating…" : "Running…";
  if (repl) $("#repl-status").textContent = "Evaluating…";
  timeout = setTimeout(() => stop("Stopped after 12 seconds"), 12000);
  worker.onerror = (event) => {
    outputs = {
      stdout: "",
      stderr: event.message || "The WebAssembly worker failed.",
      repl,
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
    const report = (repl || args.includes("--diagnostics=json")) && !data.error
      ? parseDiagnostics(data.stderr || "") : null;
    outputs = {
      stdout: data.stdout || "",
      stderr: report ? data.stderr : cleanDiagnosticText([data.stderr, data.error].filter(Boolean).join("\n")),
      report,
      repl,
      replInput: repl ? source : undefined,
      sourceFiles: report ? sourceFiles : null,
    };
    if (data.files && directoryProjects.has(projectId)) {
      if (writesLog && Object.hasOwn(data.files, "log.txt")) files.set("log.txt", data.files["log.txt"]);
      const formatIndex = repl ? -1 : args.indexOf("--fmt");
      const formattedPath = formatIndex < 0 ? null : args[formatIndex + 1];
      if (data.code === 0 && files.has(formattedPath) && Object.hasOwn(data.files, formattedPath))
        files.set(formattedPath, data.files[formattedPath]);
    } else if (data.files) {
      files = new Map(Object.entries(data.files));
    }
    selectFile(active);
    outputFromLog = writesLog;
    if (repl) {
      if (data.code === 0) replSource.value = "";
      selectTab("repl");
      if (!$(".studio").classList.contains("dock-hidden")) replSource.focus();
    } else if (
      data.code !== 0 ||
      (!writesLog && !outputs.stdout && outputs.stderr && !report)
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
    wasm: repl ? replWasm : wasm,
    repl,
    args,
    source,
    files: Object.fromEntries(sourceFiles),
    stdin: projectStdin,
  });
}

function closeCompletions() {
  completion = undefined;
  completionPopup.hidden = true;
  signatureHelp.hidden = true;
  editor.removeAttribute("aria-activedescendant");
}

function positionCompletions(popup = completionPopup) {
  const layer = $("#highlight");
  const bounds = layer.getBoundingClientRect();
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let offset = editor.selectionStart;
  let node = walker.nextNode();
  // At a token boundary, prefer the preceding text unless it ends on a new line.
  while (node && (offset > node.length ||
      (offset === node.length && (!node.length || node.data.endsWith("\n"))))) {
    offset -= node.length;
    node = walker.nextNode();
  }
  if (!node) return closeCompletions();
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const caret = range.getBoundingClientRect();
  if (caret.bottom < bounds.top || caret.top > bounds.bottom ||
      caret.left < bounds.left || caret.left > bounds.right)
    return closeCompletions();

  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  popup.style.left = `${Math.max(0, Math.min(
    caret.left - bounds.left, bounds.width - width,
  ))}px`;
  popup.style.top = `${Math.max(0,
    caret.bottom + height <= bounds.bottom
      ? caret.bottom - bounds.top
      : caret.top - bounds.top - height,
  )}px`;
}

function selectCompletion(index) {
  completion.index = index;
  for (const [i, option] of Array.from(completionList.children).entries())
    option.setAttribute("aria-selected", String(i === index));
  editor.setAttribute("aria-activedescendant", `completion-${index}`);
  const { description, path } = completion.matches[index];
  completionDescription.textContent = description || path || "";
  completionDescription.hidden = !completionDescription.textContent;
  positionCompletions();
}

function stdlibCompletions() {
  return coreCompletions;
}

function showSignatureHelp() {
  signatureHelp.hidden = true;
  if (!active?.toLowerCase().endsWith(".mufi") || editor.readOnly ||
      editor.selectionStart !== editor.selectionEnd) return;
  const call = activeCall(editor.value, editor.selectionStart);
  if (!call) return;
  const project = projectSymbols(files, active, editor.selectionStart, call.qualifier);
  const entry = project.get(call.name) ||
    (!call.qualifier ? stdlibCompletions().get(call.name) : undefined);
  if (!entry?.signature) return;
  const open = entry.signature.indexOf("(");
  const close = entry.signature.lastIndexOf(")");
  const args = entry.signature.slice(open + 1, close).split(", ");
  const parameter = args[call.argument];
  signatureHelp.textContent = entry.signature;
  if (parameter) {
    const start = open + 1 + args.slice(0, call.argument)
      .reduce((length, arg) => length + arg.length + 2, 0);
    const strong = document.createElement("strong");
    strong.textContent = parameter;
    signatureHelp.replaceChildren(entry.signature.slice(0, start), strong,
      entry.signature.slice(start + parameter.length));
  }
  signatureHelp.hidden = false;
  positionCompletions(signatureHelp);
}

function goToDefinition() {
  if (!active?.toLowerCase().endsWith(".mufi") || worker) return;
  const source = editor.value;
  const range = completionRange(source, editor.selectionStart, true);
  if (!range) return;
  const entry = projectSymbols(files, active, range.from, range.qualifier)
    .get(source.slice(range.from, range.to));
  if (!entry) {
    $("#result").textContent = "No project definition found";
    return;
  }
  const end = entry.kind === "module" ? entry.offset : entry.offset + entry.name.length;
  revealEditorRange(entry.path, entry.offset, end);
}

function revealEditorRange(path, start, end) {
  closeCompletions();
  selectFile(path);
  editor.focus();
  editor.setSelectionRange(start, end);
  const line = editor.value.slice(0, start).split("\n").length - 1;
  const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight);
  editor.scrollTop = Math.max(0, line * lineHeight - editor.clientHeight / 3);
  updatePosition();
}

function showCompletions(explicit = false) {
  if (!active?.toLowerCase().endsWith(".mufi") || editor.readOnly ||
      editor.selectionStart !== editor.selectionEnd)
    return closeCompletions();

  const range = completionRange(editor.value, editor.selectionStart, explicit);
  const project = range && projectSymbols(files, active, range.from, range.qualifier);
  if (range && project.get(range.prefix)?.path === active &&
      project.get(range.prefix).offset === range.from)
    project.delete(range.prefix);
  const matches = range ? matchCompletions(
    range.prefix, stdlibCompletions(), project, Boolean(range.qualifier),
  ) : [];
  if (!matches.length || (!explicit && matches.length === 1 &&
      !matches[0].signature && matches[0].name === range.prefix)) {
    closeCompletions();
    showSignatureHelp();
    return;
  }

  signatureHelp.hidden = true;
  completion = { range, matches, index: 0 };
  completionList.replaceChildren(...matches.map((entry, index) => {
    const option = document.createElement("div");
    option.id = `completion-${index}`;
    option.setAttribute("role", "option");
    const label = document.createElement("span");
    label.className = "completion-signature";
    label.textContent = entry.signature || entry.name;
    const kind = document.createElement("span");
    kind.className = "completion-kind";
    kind.textContent = entry.kind || entry.module || "keyword";
    option.append(label, kind);
    option.onpointerdown = (event) => event.preventDefault();
    option.onclick = () => acceptCompletion(index);
    return option;
  }));
  completionPopup.hidden = false;
  selectCompletion(0);
}

function acceptCompletion(index) {
  if (!completion || editor.readOnly) return;
  const { matches, range } = completion;
  const entry = matches[index];
  const addParens = entry.signature && !/^\s*\(/.test(editor.value.slice(range.to));
  const text = addParens ? `${entry.name}()` : entry.name;
  closeCompletions();
  insertingCompletion = true;
  editor.setSelectionRange(range.from, range.to);
  // Use the native edit command when available so autocomplete participates in Undo.
  if (!document.execCommand("insertText", false, text)) {
    editor.setRangeText(text, range.from, range.to, "end");
    editor.dispatchEvent(new Event("input"));
  }
  if (addParens && !entry.signature.startsWith(`${entry.name}()`)) {
    const inside = range.from + entry.name.length + 1;
    editor.setSelectionRange(inside, inside);
  }
  insertingCompletion = false;
  updatePosition();
  showSignatureHelp();
}

editor.addEventListener("input", (event) => {
  if (!active) return;
  files.set(active, editor.value);
  save();
  updatePosition();
  if (insertingCompletion) return;
  if (event.isComposing) closeCompletions();
  else showCompletions();
});
editor.addEventListener("compositionend", () => showCompletions());
for (const event of ["click", "blur"]) editor.addEventListener(event, closeCompletions);
for (const event of ["click", "keyup", "select", "scroll"])
  editor.addEventListener(event, updatePosition);
editor.addEventListener("scroll", () => {
  if (completion) positionCompletions();
  else if (!signatureHelp.hidden) positionCompletions(signatureHelp);
});
window.addEventListener("resize", closeCompletions);
editor.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && event.altKey &&
      event.code === "KeyG" && !document.documentElement.hasAttribute("data-native-menus")) {
    event.preventDefault();
    goToDefinition();
    return;
  }
  if (event.key === "Escape" && !signatureHelp.hidden) {
    event.preventDefault();
    closeCompletions();
    return;
  }
  if (event.ctrlKey && event.code === "Space") {
    event.preventDefault();
    showCompletions(true);
    return;
  }
  if (completion && !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)) {
    const { index, matches } = completion;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      selectCompletion((index + matches.length + (event.key === "ArrowDown" ? 1 : -1)) % matches.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      acceptCompletion(index);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeCompletions();
      return;
    }
  }
  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
    closeCompletions();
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
function openSettings() {
  if (!worker && !document.querySelector("dialog[open]"))
    settingsDialog.showModal();
}

$("#settings").onclick = openSettings;

window.addEventListener("studio-menu", ({ detail }) => {
  if (detail === "settings") {
    openSettings();
    return;
  }
  if (document.querySelector("dialog[open]")) return;
  switch (detail) {
    case "go-to-definition":
      goToDefinition();
      break;
    case "build-docs":
      void buildDocs();
      break;
    case "view-docs":
      viewProjectDocs();
      break;
    case "command":
      openCommand();
      break;
    case "new-project":
      $("#new-project").click();
      break;
    case "open-directory":
      openDirectoryButton.click();
      break;
    case "save-directory":
      saveDirectoryButton.click();
      break;
    case "new-file":
      $("#new-file").click();
      break;
    case "run":
      run();
      break;
    case "stop":
      stopButton.click();
      break;
    case "format":
    case "trace":
    case "analyze":
      run(detail);
      break;
    case "repl":
      openRepl();
      break;
    case "toggle-output":
      toggleDock();
      break;
  }
});

document.addEventListener("keydown", (event) => {
  if (
    document.documentElement.hasAttribute("data-native-menus") ||
    !(event.ctrlKey || event.metaKey) ||
    event.isComposing ||
    document.querySelector("dialog[open]")
  )
    return;
  const key = event.key.toLowerCase();
  if (key === "s" && directoryProjects.has(projectId)) {
    event.preventDefault();
    saveDirectoryButton.click();
  } else if (key === "o" && canOpenDirectory()) {
    event.preventDefault();
    openDirectoryButton.click();
  } else if (key === ",") {
    event.preventDefault();
    openSettings();
  } else if (key === "`") {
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
    openCommand();
  }
});

stdinField.oninput = () => {
  projectStdin = stdinField.value;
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
  if (outputs.repl) outputs = { stdout: outputs.stdout, stderr: "" };
  refreshRepl();
  $("#repl-status").textContent = "Session reset";
  replSource.focus();
};
function openCommand() {
  if (wasm && !worker && !document.querySelector("dialog[open]"))
    commandDialog.showModal();
}

$("#cancel-command").onclick = () => commandDialog.close();
$("#cli-form").onsubmit = (event) => {
  event.preventDefault();
  commandDialog.close();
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
    isOutput ? "log.txt" : outputs.report ? "diagnostics.json" : "diagnostics.txt",
    !isOutput && outputs.report ? "application/json" : "text/plain;charset=utf-8",
  );
};
$("#clear").onclick = () => {
  if (activeTab === "repl" || (activeTab === "output" && outputFromLog)) {
    if (files.has("log.txt")) files.set("log.txt", "");
    save();
  } else if (activeTab === "output") outputs.stdout = "";
  else outputs = { stdout: outputs.stdout, stderr: "" };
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
    if (directoryProjects.has(projectId)) validateDirectoryPath(path);
    if (files.has(path)) throw new Error("That file already exists.");
    if ([...files.keys()].some((existing) => existing.startsWith(path + "/") || path.startsWith(existing + "/")))
      throw new Error("That file conflicts with a folder or file in this project.");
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
  const id = projectId;
  const pending = [];
  try {
    for (const file of input.files) {
      const path = normalizePath(file.name);
      if (directoryProjects.has(projectId)) validateDirectoryPath(path);
      if (files.has(path) && !confirm(`Replace ${path}?`)) continue;
      pending.push([path, await file.text()]);
      if (id !== projectId || worker) return;
    }
    for (const [path, source] of pending) files.set(path, source);
    if (pending.length) selectFile(pending.at(-1)[0]);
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
async function loadWasm(filename) {
  const response = await fetch(filename);
  if (!response.ok)
    throw new Error(`Could not load ${filename} (HTTP ${response.status}).`);
  const bytes = await response.arrayBuffer();
  if (!WebAssembly.validate(bytes))
    throw new Error(`Invalid WebAssembly in ${filename}.`);
  return bytes;
}
function compilerTask(args, inputFiles = {}) {
  return new Promise((resolve, reject) => {
    const task = createWorker();
    const timer = setTimeout(() => {
      task.terminate();
      reject(new Error("The compiler took too long to respond."));
    }, 12000);
    task.onmessage = ({ data }) => {
      clearTimeout(timer);
      task.terminate();
      const text = [data.stdout, data.stderr].filter(Boolean).join("\n").trim();
      if (data.code === 0) resolve({ text, files: data.files });
      else reject(new Error(data.error || text || "The compiler returned no output."));
    };
    task.onerror = (event) => {
      clearTimeout(timer);
      task.terminate();
      reject(new Error(event.message || "The compiler worker failed."));
    };
    task.postMessage({ wasm, args, files: inputFiles });
  });
}

function openDocs() {
  if (!docsDialog.open) docsDialog.showModal();
}

const docsTags = new Set([
  "A", "ARTICLE", "B", "BR", "CODE", "DD", "DIV", "DL", "DT", "EM",
  "H1", "H2", "H3", "H4", "HR", "I", "LI", "OL", "P", "PRE", "SECTION",
  "SPAN", "STRONG", "TABLE", "TBODY", "TD", "TH", "THEAD", "TR", "UL",
]);

function showDocsPage(path) {
  const pages = projectDocs.get(projectId);
  const template = document.createElement("template");
  template.innerHTML = pages.get(path);
  const main = template.content.querySelector("main");
  if (!main) {
    docsContent.textContent = "The generated page has no documentation content.";
    return;
  }
  // Project comments can contain HTML. Copy only passive documentation markup.
  function copyNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.data);
    if (!docsTags.has(node.tagName)) return document.createDocumentFragment();
    const copy = document.createElement(node.tagName.toLowerCase());
    if (node.id) copy.id = `doc-${node.id}`;
    if (node.tagName === "A") {
      const href = node.getAttribute("href") || "";
      const page = `docs/${href}`;
      if (pages.has(page) || href.startsWith("#")) {
        copy.href = "#";
        copy.onclick = (event) => {
          event.preventDefault();
          if (href.startsWith("#")) {
            document.getElementById(`doc-${href.slice(1)}`)?.scrollIntoView();
          } else {
            docsPage.value = page;
            showDocsPage(page);
          }
        };
      }
    }
    copy.append(...Array.from(node.childNodes, copyNode));
    return copy;
  }
  docsContent.replaceChildren(...Array.from(main.childNodes, copyNode));
  docsContent.scrollTop = 0;
}

function viewProjectDocs() {
  const pages = projectDocs.get(projectId);
  if (!pages) return;
  docsPage.replaceChildren(
    ...Array.from(pages.keys(), (path) =>
      new Option(path === "docs/index.html" ? "Overview" : path.slice(5, -5), path),
    ),
  );
  docsPage.value = "docs/index.html";
  $("#docs-page-label").hidden = false;
  showDocsPage(docsPage.value);
  openDocs();
}

async function buildDocs() {
  if (!wasm || buildingDocs) return;
  buildingDocs = true;
  buildDocsButton.disabled = true;
  const id = projectId;
  $("#docs-page-label").hidden = true;
  docsContent.textContent = "Building project documentation…";
  openDocs();
  const sources = Object.fromEntries(
    [...files].filter(([path]) => path === "mufi.zon" || path.startsWith("src/")),
  );
  try {
    const result = await compilerTask(["pm", "docs"], sources);
    const pages = new Map(
      Object.entries(result.files || {}).filter(([path]) =>
        path.startsWith("docs/") && path.endsWith(".html"),
      ),
    );
    if (!pages.has("docs/index.html"))
      throw new Error("The compiler did not generate docs/index.html.");
    projectDocs.set(id, pages);
    if (projectId === id && docsDialog.open) viewProjectDocs();
  } catch (error) {
    if (projectId === id) docsContent.textContent = error.message;
  } finally {
    buildingDocs = false;
    buildDocsButton.disabled = false;
    viewDocsButton.disabled = !projectDocs.has(projectId);
  }
}

buildDocsButton.onclick = buildDocs;
viewDocsButton.onclick = viewProjectDocs;
docsPage.onchange = () => showDocsPage(docsPage.value);

const replLoading = loadWasm("./repl.wasm")
  .then((value) => {
    replWasm = value;
  })
  .catch(() => {});
try {
  wasm = await loadWasm("./mufiz.wasm");
  buildDocsButton.disabled = false;
  void compilerTask(["--version"]).then(
    ({ text }) => { $("#compiler-version").textContent = text || "Version unavailable"; },
    () => { $("#compiler-version").textContent = "Version unavailable"; },
  );
  void compilerTask(["--docs"]).then(
    ({ text }) => {
      coreCompletions = readStdlibCompletions(text, new Set(["core", "io", "types", "math", "utils"]));
      if (completion) showCompletions();
    },
    () => {},
  );
  runtimeStatus.classList.add("ready");
  runtimeStatus.lastElementChild.textContent = "WASM ready";
  await replLoading;
  runButton.disabled = false;
} catch (error) {
  $("#compiler-version").textContent = "Compiler unavailable";
  runtimeStatus.classList.add("failed");
  runtimeStatus.lastElementChild.textContent = "WASM unavailable";
  outputs.stderr = error.message;
  selectTab("stderr");
}
