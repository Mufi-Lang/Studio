import { initFileTree } from "./project-actions.mjs";
import { quickFixes, nextError, hoverInfo, applyText } from "./language.mjs";
import { initEditorTools } from "./editor-tools.mjs";
import { createEditor } from "./editor.mjs";
import {
  canOpenDirectory,
  directoryChanges,
  openDirectory,
  validateDirectoryPath,
} from "./directory-workspace.mjs";
import {
  cleanDiagnosticText,
  diagnosticPath,
  diagnosticRange,
  liveDiagnosticReport,
  parseDiagnostics,
} from "./diagnostics.mjs";
import { activeCall, createProjectIndex } from "./project-symbols.mjs";
import { completionRange, keywords, matchCompletions } from "./completions.mjs";
import { createWorker } from "./create-worker.mjs";
import {
  createLanguageServer,
  offsetForPosition,
  positionForOffset,
} from "./language-server.mjs";
import {
  normalizePreferences,
  preferenceDefaults,
  studioThemes,
} from "./preferences.mjs";
import { isGeneratedTrace, normalizePath, traceFile } from "./runtime.mjs";

const $ = (selector) => document.querySelector(selector);
const completionPopup = $("#completions");
const signatureHelp = $("#signature-help");
const projectSymbols = createProjectIndex();
const languageServer = createLanguageServer(createWorker, () => wasm);
const livePanel = $("#live-diagnostics");
const liveMarks = $("#live-error-marks");
let shownLiveDiagnostic;
let liveHoverTargets = [];
let liveDiagnosticHovered = false;
const liveErrorCount = $("#live-error-count");
let liveDiagnostics;
let liveKey;
let liveTimer;
let livePending = false;
const completionList = $("#completion-list");
const completionDescription = $("#completion-description");
let coreCompletions = new Map();
let completion;
let completionRequest = 0;
let insertingCompletion = false;
const runtimeStatus = $("#runtime-status");
const settingsDialog = $("#settings-dialog");
const preferenceKey = "mufi-studio-preferences-v1";
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const themeSearch = $("#theme-search");
const themeGrid = $("#theme-grid");
const themeOption = $("#theme-option");
const themePreview = $("#theme-preview");
const themeCards = new Map();
for (const theme of studioThemes) {
  const card = themeOption.content.firstElementChild.cloneNode(true);
  const input = card.querySelector("input");
  input.value = theme.id;
  input.setAttribute("aria-label", theme.label);
  const label = card.querySelector(".theme-label");
  label.textContent = theme.label;
  const previews = card.querySelector(".theme-previews");
  const isSystem = theme.id === "system";
  if (isSystem) {
    const detail = document.createElement("span");
    detail.className = "theme-detail";
    detail.textContent = "Follows device";
    label.append(detail);
    previews.classList.add("theme-previews-split");
  }
  for (const palette of isSystem
    ? studioThemes.filter(({ id }) => id === "light" || id === "dark")
    : [theme]) {
    const preview = document.createElement("span");
    preview.className = "theme-preview";
    preview.dataset.theme = palette.id;
    preview.dataset.themeBase = palette.scheme;
    preview.append(themePreview.content.cloneNode(true));
    previews.append(preview);
  }
  themeCards.set(theme.label.toLowerCase(), card);
  themeGrid.append(card);
}
const preferenceFields = [
  ...settingsDialog.querySelectorAll("[data-preference]"),
];
themeSearch.addEventListener("input", () => {
  const query = themeSearch.value.trim().toLowerCase();
  let found = false;
  for (const [label, card] of themeCards) {
    card.hidden = !label.includes(query);
    found ||= !card.hidden;
  }
  $("#theme-no-results").hidden = found;
  themeGrid.scrollTop = 0;
});
const tokenPattern = new RegExp(
  String.raw`\/\/[^\n]*|"(?:\\[^]|[^"\\])*"?|\b(?:${[...keywords].join("|")})\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w]*(?=\s*\()`,
  "g",
);
const zonTokenPattern =
  /(?<comment>\/\/[^\r\n]*)|(?<string>\\\\[^\r\n]*|"(?:\\[^]|[^"\\\r\n])*"?|'(?:\\[^]|[^'\\\r\n])*')|(?<field>\.(?:[A-Za-z_][\w]*|@"(?:\\[^]|[^"\\])*")(?=\s*=))|(?<tag>\.(?:[A-Za-z_][\w]*|@"(?:\\[^]|[^"\\])*"))|(?<keyword>\b(?:true|false|null|inf|nan)\b)|(?<number>-?\b(?:0[xX][\da-fA-F_]+(?:\.[\da-fA-F_]+)?(?:[pP][+-]?[\d_]+)?|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)\b)/g;
// Declared early: preferences configure the editor as soon as they load.
const editorTokens = (zon) => zon
  ? { pattern: zonTokenPattern,
      className: (m) => `token-${Object.keys(m.groups).find((k) => m.groups[k] !== undefined)}` }
  : { pattern: tokenPattern,
      className: ([t]) => t.startsWith("//") ? "token-comment" : t.startsWith('"') ? "token-string"
        : /^\d/.test(t) ? "token-number" : keywords.has(t) ? "token-keyword" : "token-call" };
const editor = createEditor(document.querySelector("#editor"), editorTokens);
const sideEditor = createEditor(document.querySelector("#split-editor"), editorTokens);
let preferences = preferenceDefaults;
let sidePath, sideShown;
try {
  preferences = normalizePreferences(
    JSON.parse(localStorage.getItem(preferenceKey)),
  );
} catch {
  // Defaults still work when persistence is unavailable.
}

const commandDialog = $("#command-dialog");
const argumentField = $("#arguments");
const docsPanel = $("#docs-panel");
const buildDocsButton = $("#build-docs");
const formatProjectButton = $("#format-project");
const viewDocsButton = $("#view-docs");
const docsPage = $("#docs-page");
const docsFrame = $("#docs-frame");
const docsStatus = $("#docs-status");
const quickDocsButton = $("#quick-docs");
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
  scheduleLiveDiagnostics();
  if (directoryProjects.has(projectId)) return;
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        projectId,
        projects: [...projects].filter(([id]) => !directoryProjects.has(id)),
      }),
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
  closeDocs();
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
  if (directory)
    directoryProjects.set(id, {
      directory,
      saved: new Map(paths),
      saving: false,
    });
  chooseProject(id);
}

function isDirectoryDirty(project, id) {
  const current = id === projectId ? files : new Map(projects.get(id).files);
  return directoryChanges(project.saved, current).length > 0;
}

function updateDirectoryActions() {
  const project = directoryProjects.get(projectId);
  saveDirectoryButton.hidden = !project;
  saveDirectoryButton.disabled =
    !project ||
    Boolean(worker) ||
    project.saving ||
    !isDirectoryDirty(project, projectId);
}

let openingDirectory = false;
openDirectoryButton.onclick = async () => {
  if (openingDirectory || worker) return;
  openingDirectory = true;
  try {
    const directory = await openDirectory();
    if (!directory || worker) return;
    for (const [id, project] of directoryProjects) {
      if (!(await directory.isSame(project.directory))) continue;
      if (project.saving || worker) return;
      if (
        isDirectoryDirty(project, id) &&
        !confirm("Reload this folder and discard its unsaved changes?")
      ) {
        chooseProject(id);
        return;
      }
      project.directory = directory;
      project.saved = new Map(directory.files);
      projects.get(id).files = directory.files;
      chooseProject(id);
      return;
    }
    if (!worker)
      addProject(
        directory.name.trim().slice(0, 80) || "Folder",
        directory.files,
        {},
        directory,
      );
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
  if (preferences.formatOnSave) await formatActive();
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
  if (
    [...directoryProjects].some(
      ([id, project]) => project.saving || isDirectoryDirty(project, id),
    )
  ) {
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
  format: "fmt",
  analyze: "--analyze-bytecode",
  trace: "--trace-sequences",
};

function firstOperand(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--") return { index: index + 1, literal: true };
    if (arg === "--output-file") index++;
    else if (!arg.startsWith("-")) return { index, literal: false };
  }
  return { index: args.length, literal: false };
}

function command(action) {
  if (action === "custom") {
    const args = splitArguments(argumentField.value);
    const { index, literal } = firstOperand(args);
    const operand = args[index];
    const nonRunOptions = [
      "-h",
      "--help",
      "-v",
      "--version",
      "--analyze-bytecode",
      "--trace-sequences",
    ];
    const hasOption = (option) => {
      const end = args.indexOf("--");
      return (end < 0 ? args : args.slice(0, end)).includes(option);
    };
    if (
      operand &&
      (literal || !["fmt", "repl", "pm", "lsp"].includes(operand)) &&
      !nonRunOptions.some(hasOption)
    ) {
      // Keep injected options ahead of any explicit end-of-options marker.
      if (!hasOption("--output-file")) args.unshift("--output-file", "log.txt");
      if (!hasOption("--diagnostics=json")) args.unshift("--diagnostics=json");
    }
    return args;
  }
  if (action === "format-project") return ["fmt", "."];
  const args =
    action === "run"
      ? [entry, "--diagnostics=json"]
      : action === "repl"
        ? ["repl"]
        : [fileActions[action], active];
  if (action === "run" || action === "repl")
    args.push("--output-file", "log.txt");
  return args;
}

function hasProjectSources() {
  return [...files.keys()].some((path) => path.endsWith(".mufi"));
}

function updateEntry() {
  formatProjectButton.disabled =
    !wasm || Boolean(worker) || !hasProjectSources();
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

function updateHighlight() {
  editor.setLanguage(active?.toLowerCase().endsWith(".zon") ?? false);
}

function updatePosition() {
  const before = editor.value.slice(0, editor.selectionStart).split("\n");
  $("#position").textContent = active
    ? `Ln ${before.length}, Col ${before.at(-1).length + 1}`
    : "";
  updateGutter();
  updateHighlight();
  positionLiveDiagnostics();
}

function updateGutter() {
  const lines = new Map();
  for (const { primarySpan, severity } of liveDiagnostics?.diagnostics ?? []) {
    if (lines.get(primarySpan.line) !== "error")
      lines.set(primarySpan.line, severity);
  }
  editor.setDiagnosticLines(lines);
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
      label.dataset.path = path;
      label.draggable = true;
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
      button.dataset.path = path;
      button.draggable = true;
      button.dataset.type = path.split(".").at(-1);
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
      title.dataset.type = name.split(".").at(-1);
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
  viewSplit();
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

liveErrorCount.onclick = () => {
  const diagnostic = liveDiagnostics?.diagnostics[0];
  if (!diagnostic || !liveKey) return;
  const range = diagnosticRange(liveKey.source, diagnostic.primarySpan);
  if (range) revealEditorRange(liveKey.path, ...range);
  openLiveDiagnostic(diagnostic);
};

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
    error.hidden =
      !outputs.report.error &&
      !outputs.report.diagnostics.length &&
      !outputs.report.truncated;
    if (!error.hidden)
      showStructuredDiagnostics(error, outputs.report, outputs.sourceFiles);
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
  line.append(
    text.slice(lineStart, start),
    highlight,
    text.slice(Math.min(end, lineEnd), lineEnd),
  );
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
      $("#result").textContent =
        "Source changed. Run the script again to refresh diagnostics.";
      return;
    }
    revealEditorRange(path, ...range);
  };

  for (const diagnostic of report.diagnostics) {
    const span = diagnostic.primarySpan;
    const path = diagnosticPath(span);
    const replSpan =
      diagnostic.phase === "compile" && /^<repl:\d+>$/.test(span?.path ?? "");
    const source = path
      ? sourceFiles.get(path)
      : replSpan
        ? outputs.replInput
        : undefined;
    const range = source !== undefined ? diagnosticRange(source, span) : null;
    const row = document.createElement(range && path ? "button" : "div");
    row.className = "diagnostic-row";
    if (range && path) {
      row.type = "button";
      row.onclick = () => reveal(path, source, range);
    }
    if (span?.path) {
      const location = document.createElement("span");
      location.className = "diagnostic-location";
      location.textContent = [span.path, span.line, span.column]
        .filter(Boolean)
        .join(":");
      row.append(location);
    }
    const message = document.createElement("span");
    if (diagnostic.severity === "warning") {
      const label = document.createElement("span");
      label.className = "diagnostic-warning-label";
      label.textContent = "Warning: ";
      message.append(label);
    }
    message.append(diagnostic.message);
    row.append(message);
    if (range) row.append(diagnosticExcerpt(source, range));
    for (const suggestion of diagnostic.suggestions ?? []) {
      if (typeof suggestion?.message !== "string") continue;
      const help = document.createElement("span");
      help.className = "diagnostic-suggestion";
      help.textContent = suggestion.message;
      const edit =
        suggestion.edit &&
        source !== undefined &&
        typeof suggestion.fix === "string"
          ? diagnosticRange(source, {
              startByte: suggestion.edit.start,
              endByte: suggestion.edit.end,
            })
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
      const importRange =
        importSource === undefined ? null : diagnosticRange(importSource, site);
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
  if (!report.diagnostics.length)
    appendMessage(report.error || "No diagnostics.");
  if (report.truncated) appendMessage("Some diagnostics were omitted.");
}

function scheduleLiveDiagnostics() {
  if (!wasm) return;
  const capture =
    preferences.liveDiagnostics && active?.toLowerCase().endsWith(".mufi")
      ? { project: projectId, path: active, source: files.get(active) }
      : null;
  if (
    capture?.project === liveKey?.project &&
    capture?.path === liveKey?.path &&
    capture?.source === liveKey?.source
  )
    return;
  liveKey = capture;
  liveDiagnostics = undefined;
  renderLiveDiagnostics();
  clearTimeout(liveTimer);
  if (capture && !livePending)
    liveTimer = setTimeout(refreshLiveDiagnostics, 350);
}

async function refreshLiveDiagnostics() {
  const captured = liveKey;
  if (!captured || livePending) return;
  livePending = true;
  const outcome = await languageServer.diagnostics(
    captured.path,
    captured.source,
  );
  livePending = false;
  if (captured !== liveKey) {
    if (liveKey) liveTimer = setTimeout(refreshLiveDiagnostics, 350);
    return;
  }
  liveDiagnostics = liveDiagnosticReport(
    outcome,
    captured.path,
    captured.source,
  );
  renderLiveDiagnostics();
}

function renderLiveDiagnostics() {
  const diagnostics = liveDiagnostics?.diagnostics ?? [];
  const warnings = diagnostics.filter(({ severity }) => severity === "warning").length;
  const errors = diagnostics.length - warnings;
  liveErrorCount.hidden = diagnostics.length === 0;
  liveErrorCount.classList.toggle("warnings-only", warnings > 0 && errors === 0);
  liveErrorCount.textContent = [
    errors && `${errors} ${errors === 1 ? "error" : "errors"}`,
    warnings && `${warnings} ${warnings === 1 ? "warning" : "warnings"}`,
  ].filter(Boolean).join(", ");
  closeLiveDiagnostic();
  updateGutter();
  positionLiveDiagnostics();
}

function liveRange(diagnostic) {
  if (!liveKey || liveKey.project !== projectId || liveKey.path !== active)
    return null;
  const offsets = diagnosticRange(liveKey.source, diagnostic.primarySpan);
  return offsets ? editorTextRange(...offsets) : null;
}

function positionLiveDiagnostics() {
  const bounds = liveMarks.getBoundingClientRect();
  const markers = [];
  liveHoverTargets = [];
  for (const diagnostic of liveDiagnostics?.diagnostics ?? []) {
    const range = liveRange(diagnostic);
    if (!range) continue;
    for (const rect of range.getClientRects()) {
      if (
        rect.bottom < bounds.top ||
        rect.top >= bounds.bottom ||
        rect.right < bounds.left ||
        rect.left >= bounds.right
      )
        continue;
      const left = Math.max(bounds.left, rect.left);
      const width = Math.min(
        bounds.right - left,
        Math.max(14, rect.right - left),
      );
      liveHoverTargets.push({
        diagnostic,
        left: Math.max(bounds.left, left - 5),
        right: Math.min(bounds.right, left + width + 6),
        top: Math.max(bounds.top, rect.top - 2),
        bottom: Math.min(bounds.bottom, rect.bottom + 6),
      });
      const mark = document.createElement("span");
      mark.className = "diagnostic-squiggle";
      mark.classList.toggle("diagnostic-warning-squiggle", diagnostic.severity === "warning");
      mark.style.left = `${left - bounds.left}px`;
      mark.style.top = `${rect.bottom - bounds.top - 3}px`;
      mark.style.width = `${width}px`;
      markers.push(mark);
    }
  }
  liveMarks.replaceChildren(...markers);
  if (shownLiveDiagnostic) positionLivePanel();
}

editor.addEventListener("pointermove", ({ clientX, clientY, pointerType }) => {
  if (pointerType === "touch") return;
  const target = liveHoverTargets.find(
    ({ left, right, top, bottom }) =>
      clientX >= left &&
      clientX <= right &&
      clientY >= top &&
      clientY <= bottom,
  );
  if (target && shownLiveDiagnostic !== target.diagnostic)
    openLiveDiagnostic(target.diagnostic, true);
  else if (!target && liveDiagnosticHovered) closeLiveDiagnostic();
});
editor.addEventListener("pointerleave", ({ relatedTarget }) => {
  if (
    liveDiagnosticHovered &&
    !(relatedTarget instanceof Node && livePanel.contains(relatedTarget))
  )
    closeLiveDiagnostic();
});

function closeLiveDiagnostic() {
  shownLiveDiagnostic = undefined;
  liveDiagnosticHovered = false;
  livePanel.hidden = true;
}

function openLiveDiagnostic(diagnostic, hovered = false) {
  if (!liveKey) return;
  const { path, source } = liveKey;
  shownLiveDiagnostic = diagnostic;
  liveDiagnosticHovered = hovered;
  showStructuredDiagnostics(
    livePanel,
    { diagnostics: [diagnostic] },
    new Map([[path, source]]),
  );
  for (const fix of quickFixes(source, diagnostic)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quick-fix";
    button.textContent = `Fix: ${fix.title}`;
    button.onclick = () => applyFix(source, fix);
    livePanel.append(button);
  }
  livePanel.hidden = false;
  positionLivePanel();
}

function applyFix(source, fix) {
  // Offsets belong to the text that was analysed.
  if (editor.value !== source || editor.readOnly) return;
  editor.setRangeText(fix.text, fix.from, fix.to, "end");
  editor.dispatchEvent(new Event("input"));
  closeLiveDiagnostic();
  editor.focus();
}

async function formatActive() {
  const path = active, source = editor.value;
  if (!wasm || worker || !path?.toLowerCase().endsWith(".mufi")) return;
  const edits = await languageServer.format(path, source, {
    tabSize: preferences.indentWidth,
    insertSpaces: preferences.indentStyle !== "tabs",
  });
  // The server returns the whole document, or nothing when it cannot parse it.
  if (edits?.length === 1 && active === path && editor.value === source)
    applyText(editor, edits[0].newText);
}

function positionLivePanel() {
  const rect = liveRange(shownLiveDiagnostic)?.getClientRects()[0];
  const bounds = liveMarks.getBoundingClientRect();
  if (!rect || rect.bottom < bounds.top || rect.top > bounds.bottom) {
    closeLiveDiagnostic();
    return;
  }
  livePanel.style.left = `${Math.max(
    0,
    Math.min(rect.left - bounds.left, bounds.width - livePanel.offsetWidth),
  )}px`;
  livePanel.style.top = `${Math.max(
    0,
    rect.bottom + livePanel.offsetHeight <= bounds.bottom
      ? rect.bottom - bounds.top
      : rect.top - bounds.top - livePanel.offsetHeight,
  )}px`;
}

function selectTab(tab) {
  activeTab = tab;
  for (const button of document.querySelectorAll("[data-tab]"))
    button.setAttribute("aria-selected", String(button.dataset.tab === tab));
  $("#repl-pane").hidden = tab !== "repl";
  const panel = $("#structured-diagnostics");
  const structured = tab === "stderr" && outputs.report;
  panel.hidden = !structured;
  $("#console").hidden = tab === "repl" || tab === "input" || Boolean(structured);
  stdinField.hidden = tab !== "input";
  $("#clear").hidden = tab === "input";
  if (structured)
    showStructuredDiagnostics(panel, outputs.report, outputs.sourceFiles);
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
  $("#save-output").disabled = tab === "input" || !text;
}

const lockedControls = [
  "#new-file",
  "#format-project",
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
  const formatProject = action === "format-project";
  if ((action === "run" && !entry) || (formatProject && !hasProjectSources())) {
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
  const { index: operandIndex, literal } = firstOperand(args);
  if (!repl && !literal && args[operandIndex] === "repl") {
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
  if (!formatProject) {
    setDock(true);
    selectTab(repl ? "repl" : "output");
  }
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
  $("#result").textContent = formatProject
    ? "Formatting project…"
    : repl
      ? "Evaluating…"
      : "Running…";
  if (repl) $("#repl-status").textContent = "Evaluating…";
  timeout = setTimeout(() => stop("Stopped after 12 seconds"), 12000);
  worker.onerror = (event) => {
    if (formatProject) setDock(true);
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
    const report =
      (repl || args.includes("--diagnostics=json")) && !data.error
        ? parseDiagnostics(data.stderr || "")
        : null;
    const preserveOutput = formatProject && data.code === 0;
    if (!preserveOutput)
      outputs = {
        stdout: data.stdout || "",
        stderr: report
          ? data.stderr
          : cleanDiagnosticText(
              [data.stderr, data.error].filter(Boolean).join("\n"),
            ),
        report,
        repl,
        replInput: repl ? source : undefined,
        sourceFiles: report ? sourceFiles : null,
      };
    if (data.files && directoryProjects.has(projectId)) {
      if (writesLog && Object.hasOwn(data.files, "log.txt"))
        files.set("log.txt", data.files["log.txt"]);
      if (!repl && !literal && args[operandIndex] === "fmt") {
        // A directory format can update some files before reporting an error.
        for (const path of files.keys()) {
          if (Object.hasOwn(data.files, path))
            files.set(path, data.files[path]);
        }
      }
    } else if (data.files) {
      files = new Map(Object.entries(data.files));
    }
    selectFile(active);
    if (preserveOutput) {
      let formatted = 0;
      for (const [path, text] of sourceFiles)
        if (path.endsWith(".mufi") && files.get(path) !== text) formatted++;
      $("#result").textContent =
        formatted === 0
          ? "Project already formatted"
          : `Formatted ${formatted} ${formatted === 1 ? "file" : "files"}`;
      return;
    }
    if (formatProject) setDock(true);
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
  completionRequest++;
  completion = undefined;
  completionPopup.hidden = true;
  signatureHelp.hidden = true;
  editor.removeAttribute("aria-activedescendant");
}

function editorTextRange(start, end = start) {
  return editor.range(start, end);
}

function positionCompletions(popup = completionPopup) {
  const bounds = editor.scroller.getBoundingClientRect();
  const range = editorTextRange(editor.selectionStart);
  if (!range) return closeCompletions();
  const caret = range.getBoundingClientRect();
  if (
    caret.bottom < bounds.top ||
    caret.top > bounds.bottom ||
    caret.left < bounds.left ||
    caret.left > bounds.right
  )
    return closeCompletions();

  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  popup.style.left = `${Math.max(
    0,
    Math.min(caret.left - bounds.left, bounds.width - width),
  )}px`;
  popup.style.top = `${Math.max(
    0,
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

function editorRequest() {
  const request = completionRequest;
  const path = active;
  const source = editor.value;
  const cursor = editor.selectionStart;
  const project = projectId;
  return {
    path,
    source,
    cursor,
    position: positionForOffset(source, cursor),
    current: () =>
      completionRequest === request &&
      active === path &&
      projectId === project &&
      editor.value === source &&
      editor.selectionStart === cursor &&
      editor.selectionEnd === cursor,
  };
}

async function showSignatureHelp() {
  signatureHelp.hidden = true;
  if (
    !preferences.signatureHelp ||
    !active?.toLowerCase().endsWith(".mufi") ||
    editor.readOnly ||
    editor.selectionStart !== editor.selectionEnd
  )
    return;
  const request = editorRequest();
  const call = activeCall(request.source, request.cursor);
  if (!call) return;
  const help = await languageServer.signatureHelp(
    files,
    request.path,
    request.position,
  );
  if (!request.current() || completion) return;
  if (help !== undefined) {
    const signature = help?.signatures[help.activeSignature ?? 0];
    if (signature)
      renderSignature(
        signature.label,
        signature.parameters.map(({ label }) => label),
        help.activeParameter,
      );
    return;
  }
  const project = projectSymbols(files, active, request.cursor, call.qualifier);
  const entry =
    project.get(call.name) ||
    (!call.qualifier ? stdlibCompletions().get(call.name) : undefined);
  if (!entry?.signature) return;
  const args = entry.signature
    .slice(entry.signature.indexOf("(") + 1, entry.signature.lastIndexOf(")"))
    .split(", ");
  renderSignature(entry.signature, args, call.argument);
}

function renderSignature(label, args, argument) {
  signatureHelp.textContent = label;
  const parameter = args[argument];
  if (parameter) {
    const start =
      label.indexOf("(") +
      1 +
      args
        .slice(0, argument)
        .reduce((length, arg) => length + arg.length + 2, 0);
    const strong = document.createElement("strong");
    strong.textContent = parameter;
    signatureHelp.replaceChildren(
      label.slice(0, start),
      strong,
      label.slice(start + parameter.length),
    );
  }
  signatureHelp.hidden = false;
  positionCompletions(signatureHelp);
}

async function goToDefinition() {
  if (!active?.toLowerCase().endsWith(".mufi") || worker) return;
  const source = editor.value;
  const cursor = editor.selectionStart;
  if (wasm) {
    const requestedProject = projectId;
    const path = active;
    const snapshot = new Map(files);
    const location = await languageServer.definition(
      snapshot,
      path,
      positionForOffset(source, cursor),
    );
    if (
      projectId !== requestedProject ||
      active !== path ||
      editor.value !== source ||
      editor.selectionStart !== cursor ||
      worker
    )
      return;
    const target = snapshot.get(location?.path);
    if (target !== undefined && target === files.get(location.path)) {
      const start = offsetForPosition(target, location.range?.start);
      const end = offsetForPosition(target, location.range?.end);
      if (start != null && end != null) {
        revealEditorRange(location.path, start, end);
        return;
      }
    }
  }
  const range = completionRange(source, cursor, true);
  if (!range) return;
  const entry = projectSymbols(files, active, range.from, range.qualifier).get(
    source.slice(range.from, range.to),
  );
  if (!entry) {
    $("#result").textContent = "No project definition found";
    return;
  }
  const end =
    entry.kind === "module" ? entry.offset : entry.offset + entry.name.length;
  revealEditorRange(entry.path, entry.offset, end);
}

function revealEditorRange(path, start, end) {
  closeCompletions();
  selectFile(path);
  editor.focus();
  editor.setSelectionRange(start, end);
  const line = editor.value.slice(0, start).split("\n").length - 1;
  const lineHeight = Number.parseFloat(getComputedStyle(editor.element).lineHeight);
  editor.scrollTop = Math.max(0, line * lineHeight - editor.clientHeight / 3);
  updatePosition();
}

async function showCompletions(explicit = false) {
  closeCompletions();
  if (
    !active?.toLowerCase().endsWith(".mufi") ||
    editor.readOnly ||
    editor.selectionStart !== editor.selectionEnd
  )
    return closeCompletions();

  if (!explicit && !preferences.autocomplete) return showSignatureHelp();

  const request = editorRequest();
  const range = completionRange(request.source, request.cursor, explicit);
  if (!range) return showSignatureHelp();
  if (!explicit) await new Promise((resolve) => setTimeout(resolve, 90));
  if (!request.current()) return;
  const items = await languageServer.completion(
    files,
    request.path,
    request.position,
  );
  if (!request.current()) return;
  let matches;
  if (items === undefined) {
    const project = projectSymbols(files, active, range.from, range.qualifier);
    const exact = project.get(range.prefix);
    if (exact?.path === active && exact.offset === range.from)
      project.delete(range.prefix);
    matches = matchCompletions(
      range.prefix,
      stdlibCompletions(),
      project,
      Boolean(range.qualifier),
    );
  } else {
    matches = items
      .slice()
      .sort((a, b) => a.sortText.localeCompare(b.sortText))
      .slice(0, 8)
      .map((item) => ({
        name: item.textEdit.newText,
        kind: {
          3: "function",
          6: "variable",
          7: "class",
          9: "module",
          14: "keyword",
          21: "constant",
        }[item.kind],
        signature:
          item.kind === 3 && item.detail.startsWith(`${item.label}(`)
            ? item.detail
            : undefined,
        description:
          item.documentation || (item.detail !== "keyword" ? item.detail : ""),
        range: {
          from: offsetForPosition(request.source, item.textEdit.range.start),
          to: offsetForPosition(request.source, item.textEdit.range.end),
        },
      }));
  }
  if (
    !matches.length ||
    (!explicit &&
      matches.length === 1 &&
      !matches[0].signature &&
      matches[0].name === range.prefix)
  ) {
    closeCompletions();
    showSignatureHelp();
    return;
  }

  signatureHelp.hidden = true;
  completion = { range, matches, index: 0 };
  completionList.replaceChildren(
    ...matches.map((entry, index) => {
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
    }),
  );
  completionPopup.hidden = false;
  selectCompletion(0);
}

function acceptCompletion(index) {
  if (!completion || editor.readOnly) return;
  const { matches } = completion;
  const entry = matches[index];
  const range = entry.range || completion.range;
  const addParens =
    entry.signature && !/^\s*\(/.test(editor.value.slice(range.to));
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
  if (sidePath === active) viewSplit();
  save();
  updatePosition();
  if (insertingCompletion) return;
  if (event.isComposing) closeCompletions();
  else showCompletions();
});
editor.addEventListener("compositionend", () => showCompletions());
for (const event of ["click", "blur"])
  editor.addEventListener(event, closeCompletions);
for (const event of ["click", "keyup", "select", "scroll"])
  editor.addEventListener(event, updatePosition);
editor.addEventListener("scroll", () => {
  if (completion) positionCompletions();
  else if (!signatureHelp.hidden) positionCompletions(signatureHelp);
});
window.addEventListener("resize", () => {
  closeCompletions();
  positionLiveDiagnostics();
});
document.addEventListener("pointerdown", (event) => {
  if (
    !livePanel.contains(event.target) &&
    !liveMarks.contains(event.target) &&
    event.target !== liveErrorCount
  )
    closeLiveDiagnostic();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeLiveDiagnostic();
});
editor.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (
    (event.ctrlKey || event.metaKey) &&
    event.altKey &&
    event.code === "KeyG" &&
    !document.documentElement.hasAttribute("data-native-menus")
  ) {
    event.preventDefault();
    goToDefinition();
    return;
  }
  if (event.key === "Escape" && !completion) {
    if (!signatureHelp.hidden) event.preventDefault();
    closeCompletions();
    return;
  }
  if (event.ctrlKey && event.code === "Space") {
    event.preventDefault();
    showCompletions(true);
    return;
  }
  if (
    completion &&
    !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
  ) {
    const { index, matches } = completion;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      selectCompletion(
        (index + matches.length + (event.key === "ArrowDown" ? 1 : -1)) %
          matches.length,
      );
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
});
function applyTheme() {
  const theme =
    preferences.theme === "system"
      ? systemTheme.matches
        ? "dark"
        : "light"
      : preferences.theme;
  const scheme = studioThemes.find(({ id }) => id === theme).scheme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeBase = scheme;
  $("#studio-brand-logo").src =
    scheme === "light"
      ? "./assets/branding/logo-light.svg"
      : "./assets/branding/logo-dark.svg";
}

function applyPreferences() {
  applyTheme();
  const style = document.documentElement.style;
  style.setProperty("--editor-font-size", `${preferences.fontSize}px`);
  style.setProperty("--editor-tab-size", preferences.indentWidth);
  const editorOptions = {
    numbers: preferences.lineNumbers,
    wrap: preferences.wordWrap,
    activeLine: preferences.activeLine,
    brackets: preferences.closeBrackets,
    folding: preferences.codeFolding,
    matches: preferences.highlightMatches,
    tabSize: preferences.indentWidth,
    unit: preferences.indentStyle === "tabs" ? "\t" : " ".repeat(preferences.indentWidth),
  };
  editor.configure(editorOptions);
  sideEditor.configure(editorOptions);
  for (const field of preferenceFields) {
    const value = preferences[field.dataset.preference];
    if (field.type === "radio") field.checked = field.value === value;
    else if (field.type === "checkbox") field.checked = value;
    else field.value = String(value);
  }
  if (requestedCompiler && preferences.compilerVersion !== requestedCompiler)
    void loadCompiler();
  closeCompletions();
  scheduleLiveDiagnostics();
  updatePosition();
}

let requestedCompiler;
let compilerGeneration = 0;

async function loadCompiler() {
  requestedCompiler = preferences.compilerVersion;
  const generation = ++compilerGeneration;

  // Drop everything that came from the previous compiler.
  wasm = replWasm = undefined;
  resetRepl();
  projectDocs.clear();
  closeDocs();
  closeCompletions();
  coreCompletions = new Map();
  liveKey = null;
  runButton.disabled = buildDocsButton.disabled = true;
  viewDocsButton.disabled = quickDocsButton.disabled = true;
  runtimeStatus.classList.remove("ready", "failed");
  runtimeStatus.lastElementChild.textContent = "Loading WebAssembly";
  $("#compiler-version").textContent = "Loading MufiZ version…";

  try {
    const response = await fetch("./compilers/versions.json");
    if (!response.ok) throw new Error("Could not load the compiler list.");
    const versions = await response.json();
    if (generation !== compilerGeneration) return;
    const version = versions.includes(requestedCompiler) ? requestedCompiler : versions[0];
    preferences = { ...preferences, compilerVersion: version };
    requestedCompiler = version;
    const select = $("#pref-compiler");
    select.replaceChildren(...versions.map((v) => new Option(`v${v}`, v)));
    select.value = version;

    const [compiler, repl] = await Promise.all([
      loadWasm(`./compilers/${version}/mufiz.wasm`),
      loadWasm(`./compilers/${version}/repl.wasm`).catch(() => undefined),
    ]);
    if (generation !== compilerGeneration) return;
    wasm = compiler;
    replWasm = repl;
  } catch (error) {
    if (generation !== compilerGeneration) return;
    $("#compiler-version").textContent = "Compiler unavailable";
    runtimeStatus.classList.add("failed");
    runtimeStatus.lastElementChild.textContent = "WASM unavailable";
    outputs.stderr = error.message;
    selectTab("stderr");
    return;
  }

  updateEntry();
  scheduleLiveDiagnostics();
  quickDocsButton.disabled = buildDocsButton.disabled = false;
  runButton.disabled = false;
  runtimeStatus.classList.add("ready");
  runtimeStatus.lastElementChild.textContent = "WASM ready";
  void compilerTask(["--version"]).then(
    ({ text }) => {
      if (generation === compilerGeneration)
        $("#compiler-version").textContent = text || "Version unavailable";
    },
    () => {
      if (generation === compilerGeneration)
        $("#compiler-version").textContent = "Version unavailable";
    },
  );
  void languageServer.stdlib().then(
    (entries) => {
      if (generation !== compilerGeneration) return;
      const globals = new Set(["core", "io", "types", "math", "utils"]);
      coreCompletions = new Map(
        entries
          .filter(({ module }) => globals.has(module))
          .map((entry) => [entry.name, entry]),
      );
      if (completion) showCompletions();
    },
    () => {},
  );
}

function savePreferences(values) {
  preferences = normalizePreferences(values);
  try {
    localStorage.setItem(preferenceKey, JSON.stringify(preferences));
  } catch {
    $("#result").textContent = "Preferences are available for this session.";
  }
  applyPreferences();
}

for (const field of preferenceFields) {
  field.addEventListener("change", () => {
    if (field.type === "radio" && !field.checked) return;
    const key = field.dataset.preference;
    const value =
      field.type === "checkbox"
        ? field.checked
        : typeof preferenceDefaults[key] === "number"
          ? Number(field.value)
          : field.value;
    savePreferences({ ...preferences, [key]: value });
  });
}
const settingsTabs = [...settingsDialog.querySelectorAll('[role="tab"]')];
for (const tab of settingsTabs)
  tab.onclick = () => {
    for (const other of settingsTabs) {
      other.setAttribute("aria-selected", String(other === tab));
      document.getElementById(other.getAttribute("aria-controls")).hidden = other !== tab;
    }
  };
$("#reset-preferences").onclick = () => savePreferences(preferenceDefaults);
systemTheme.addEventListener("change", () => {
  if (preferences.theme === "system") applyTheme();
});
applyPreferences();

function openSettings() {
  if (worker || document.querySelector("dialog[open]")) return;
  themeSearch.value = "";
  themeSearch.dispatchEvent(new Event("input"));
  settingsDialog.showModal();
  const card = themeGrid
    .querySelector("input:checked")
    ?.closest(".theme-option");
  if (
    card &&
    card.getBoundingClientRect().bottom >
      themeGrid.getBoundingClientRect().bottom
  )
    themeGrid.scrollTop =
      card.getBoundingClientRect().top - themeGrid.getBoundingClientRect().top;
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
    case "format-project":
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
    isOutput
      ? "log.txt"
      : outputs.report
        ? "diagnostics.json"
        : "diagnostics.txt",
    !isOutput && outputs.report
      ? "application/json"
      : "text/plain;charset=utf-8",
  );
};
formatProjectButton.onclick = () => run("format-project");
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
    if (
      [...files.keys()].some(
        (existing) =>
          existing.startsWith(path + "/") || path.startsWith(existing + "/"),
      )
    )
      throw new Error(
        "That file conflicts with a folder or file in this project.",
      );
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
      else
        reject(
          new Error(data.error || text || "The compiler returned no output."),
        );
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
  docsPanel.hidden = false;
  $(".studio").classList.add("docs-open");
  quickDocsButton.setAttribute("aria-pressed", "true");
}

function closeDocs() {
  docsPanel.hidden = true;
  $(".studio").classList.remove("docs-open");
  quickDocsButton.setAttribute("aria-pressed", "false");
}

function docsMessage(text) {
  docsStatus.textContent = text;
  docsStatus.hidden = false;
  docsFrame.hidden = true;
}

function showDocsPage(path, hash = "") {
  const pages = projectDocs.get(projectId);
  const page = new DOMParser().parseFromString(pages.get(path), "text/html");
  // Project comments can contain HTML, so remove anything active.
  page.querySelectorAll("script, meta, base, link, iframe, object, embed, #search")
    .forEach((node) => node.remove());
  for (const node of page.querySelectorAll("*"))
    for (const { name } of [...node.attributes])
      if (name.startsWith("on")) node.removeAttribute(name);
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
  const style = page.createElement("style");
  style.textContent = pages.get("docs/style.css") || "";
  page.head.prepend(policy);
  page.head.append(style);

  docsFrame.onload = () => {
    const view = docsFrame.contentDocument;
    view.addEventListener("click", (event) => {
      const link = event.target.closest("a[href]");
      if (!link) return;
      event.preventDefault();
      const [file, anchor = ""] = link.getAttribute("href").split("#");
      const target = file ? `docs/${file}` : path;
      if (file && pages.has(target)) {
        docsPage.value = target;
        showDocsPage(target, anchor);
      } else if (!file) {
        view.getElementById(anchor)?.scrollIntoView();
      }
    });
    if (hash) view.getElementById(hash)?.scrollIntoView();
  };
  docsStatus.hidden = true;
  docsFrame.hidden = false;
  docsFrame.srcdoc = `<!DOCTYPE html>${page.documentElement.outerHTML}`;
}

function viewProjectDocs() {
  const pages = projectDocs.get(projectId);
  if (!pages) return;
  docsPage.replaceChildren(
    ...Array.from(
      [...pages.keys()].filter((path) => path.endsWith(".html")),
      (path) =>
        new Option(
          path === "docs/index.html" ? "Overview" : path.slice(5, -5),
          path,
        ),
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
  buildDocsButton.disabled = $("#docs-refresh").disabled = true;
  const id = projectId;
  const generation = compilerGeneration;
  $("#docs-page-label").hidden = true;
  docsMessage("Building project documentation…");
  openDocs();
  const sources = Object.fromEntries(
    [...files].filter(
      ([path]) => path === "mufi.zon" || path.startsWith("src/"),
    ),
  );
  try {
    const result = await compilerTask(["pm", "docs"], sources);
    const pages = new Map(
      Object.entries(result.files || {}).filter(
        ([path]) => path.startsWith("docs/") && (path.endsWith(".html") || path === "docs/style.css"),
      ),
    );
    if (!pages.has("docs/index.html"))
      throw new Error("The compiler did not generate docs/index.html.");
    if (generation !== compilerGeneration) return;
    projectDocs.set(id, pages);
    if (projectId === id && !docsPanel.hidden) viewProjectDocs();
  } catch (error) {
    if (projectId === id) docsMessage(error.message);
  } finally {
    buildingDocs = false;
    buildDocsButton.disabled = $("#docs-refresh").disabled = false;
    viewDocsButton.disabled = !projectDocs.has(projectId);
  }
}

buildDocsButton.onclick = buildDocs;
viewDocsButton.onclick = viewProjectDocs;
docsPage.onchange = () => showDocsPage(docsPage.value);
$("#docs-close").onclick = closeDocs;
$("#docs-refresh").onclick = async () => {
  const page = docsPage.value;
  await buildDocs();
  // Return to the page being read, if the rebuild still has it.
  const pages = projectDocs.get(projectId);
  if (!docsPanel.hidden && !docsFrame.hidden && pages?.has(page)) {
    docsPage.value = page;
    showDocsPage(page);
  }
};
quickDocsButton.onclick = () => {
  if (!docsPanel.hidden) closeDocs();
  else if (buildingDocs) openDocs();
  else buildDocs();
};

// Moves a file, or every file in a folder when `from` ends in "/".
function renameFile(from, to) {
  const folder = from.endsWith("/");
  const path = normalizePath(folder ? to.replace(/\/$/, "") : to) + (folder ? "/" : "");
  if (path === from) return;
  if (worker) throw new Error("Stop the running script first.");
  if (folder && path.startsWith(from)) throw new Error("A folder cannot move into itself.");
  const moved = new Map([...files.keys()]
    .filter((name) => (folder ? name.startsWith(from) : name === from))
    .map((name) => [name, folder ? path + name.slice(from.length) : path]));
  const kept = [...files.keys()].filter((name) => !moved.has(name));
  for (const next of moved.values()) {
    if (next === "log.txt") throw new Error("The Output panel manages log.txt.");
    if (directoryProjects.has(projectId)) validateDirectoryPath(next);
    if (kept.some((other) =>
      other === next || other.startsWith(next + "/") || next.startsWith(other + "/")))
      throw new Error("That path is already in use.");
  }
  const renamed = (name) => moved.get(name) ?? name;
  files = new Map([...files].map(([name, text]) => [renamed(name), text]));
  openFiles = openFiles.map(renamed);
  if (entry) entry = renamed(entry);
  selectFile(renamed(active));
}

let replaced;

function replaceInProject(query, replacement) {
  if (worker) throw new Error("Stop the running script first.");
  replaced = [];
  for (const [name, text] of files) {
    if (name === "log.txt" || !text.includes(query)) continue;
    const next = text.split(query).join(replacement);
    files.set(name, next);
    replaced.push({ projectId, name, text, next });
  }
  selectFile(active);
  $("#result").textContent = `Replaced in ${replaced.length} file(s)`;
}

// Restores only files that have not been edited since the replacement.
function undoReplace() {
  let count = 0;
  for (const change of replaced ?? []) {
    if (change.projectId !== projectId || files.get(change.name) !== change.next) continue;
    files.set(change.name, change.text);
    count++;
  }
  replaced = undefined;
  selectFile(active);
  $("#result").textContent = `Restored ${count} file(s)`;
}

function deletePath(path) {
  if (worker) return;
  if (!path.endsWith("/")) {
    pendingDelete = path;
    $("#delete-path").textContent = path;
    deleteDialog.showModal();
    return;
  }
  const inside = [...files.keys()].filter((name) => name.startsWith(path));
  if (!confirm(`Delete ${path} and its ${inside.length} file(s)? This cannot be undone.`)) return;
  for (const name of inside) files.delete(name);
  openFiles = openFiles.filter((name) => files.has(name));
  selectFile(files.has(active) ? active : openFiles.at(-1));
}

const picker = initEditorTools({
  editor,
  files: () => files,
  names: workspaceFiles,
  active: () => active,
  open: selectFile,
  rename: renameFile,
  replaceAll: replaceInProject,
  undoReplace,
});

initFileTree({
  tree: $(".sidebar"),
  newFile(folder) {
    $("#new-file").click();
    $("#new-path").value = folder;
  },
  rename: (from) => picker.show("New path, then Enter", () => [],
    (to) => renameFile(from, to), from.replace(/\/$/, "")),
  remove: deletePath,
  move: renameFile,
  openSide: openSplit,
  report: fail,
});

// An error's own popup takes priority over the symbol hover.
editor.setHover((position) => {
  const onError = liveDiagnostics?.diagnostics.some(({ primarySpan }) => {
    const range = liveKey && diagnosticRange(liveKey.source, primarySpan);
    return range && position >= range[0] && position <= range[1];
  });
  if (!active || onError) return null;
  // The compiler knows the scope; the text search covers compilers without hover.
  return serverHover(position).then((info) =>
    info ?? hoverInfo(files, active, coreCompletions, position));
});

// Ask about the symbol at an offset; returns null if the editor moved on meanwhile.
async function askSymbol(offset, feature, extra) {
  const path = active, source = editor.value;
  if (!wasm || !path?.toLowerCase().endsWith(".mufi")) return null;
  const reply = await languageServer.symbol(
    files, path, positionForOffset(source, offset), feature, extra);
  if (active !== path || editor.value !== source) return null;
  if (reply.error === "Method not found")
    reply.error = "This compiler cannot do that yet. Select v0.13.0 in Settings.";
  return { ...reply, path, source };
}

async function serverHover(offset) {
  const reply = await askSymbol(offset, "hover");
  const info = reply?.result;
  if (!info) return null;
  const [title, ...doc] = info.contents.value.split("\n\n");
  const from = offsetForPosition(reply.source, info.range.start);
  const to = offsetForPosition(reply.source, info.range.end);
  return { from, to, title, doc: doc.join("\n\n") };
}

async function findReferences() {
  const reply = await askSymbol(editor.selectionStart, "references",
    { context: { includeDeclaration: true } });
  if (!reply) return;
  if (!reply.result?.length) return fail(reply.error ?? "No references for this symbol.");
  const lines = reply.source.split("\n");
  picker.show("Filter references", (query) => reply.result
    .map(({ range }) => [`${reply.path}:${range.start.line + 1}  ${lines[range.start.line].trim()}`, () =>
      editor.setSelectionRange(
        offsetForPosition(reply.source, range.start),
        offsetForPosition(reply.source, range.end))])
    .filter(([label]) => label.toLowerCase().includes(query.toLowerCase())));
}

function renameSymbol() {
  const cursor = editor.selectionStart, source = editor.value;
  const word = (source.slice(0, cursor).match(/\w*$/)[0]) + source.slice(cursor).match(/^\w*/)[0];
  if (!word || editor.readOnly) return;
  picker.show("New name, then Enter", () => [], async (newName) => {
    const reply = await askSymbol(cursor, "rename", { newName });
    if (!reply) return;
    if (reply.error || !reply.result) return fail(reply.error ?? "Could not rename.");
    const [{ edits }] = reply.result.documentChanges;
    let next = reply.source;
    // Apply from the end so earlier offsets stay valid; one edit means one undo.
    for (const { range, newText } of [...edits].reverse())
      next = next.slice(0, offsetForPosition(reply.source, range.start)) + newText +
        next.slice(offsetForPosition(reply.source, range.end));
    applyText(editor, next);
    editor.focus();
  }, word);
}

editor.addEventListener("keydown", (event) => {
  const action = event.key === "F2" ? renameSymbol
    : event.key === "F12" && event.shiftKey ? findReferences : null;
  if (!action) return;
  event.preventDefault();
  event.stopPropagation(); // F2 outside the editor still renames the file.
  void action();
});

editor.addEventListener("keydown", (event) => {
  if (!liveKey || liveKey.path !== active || liveKey.source !== editor.value) return;
  const diagnostics = liveDiagnostics?.diagnostics ?? [];
  if (event.key === "F8") {
    event.preventDefault();
    const at = nextError(liveKey.source, diagnostics, editor.selectionStart, event.shiftKey ? -1 : 1);
    if (at !== undefined) editor.setSelectionRange(at, at);
  } else if (event.key === "." && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    const lineOf = (n) => liveKey.source.slice(0, n).split("\n").length;
    const line = lineOf(editor.selectionStart);
    for (const diagnostic of diagnostics) {
      const [fix] = quickFixes(liveKey.source, diagnostic);
      // A missing ";" is reported on the next line but fixed on the previous one.
      if (fix && (lineOf(fix.from) === line || diagnostic.primarySpan.line === line))
        return applyFix(liveKey.source, fix);
    }
  }
});

// The second pane: highlighting and editing only; language tools follow the main pane.
function viewSplit() {
  if (!sidePath) return;
  const names = workspaceFiles().filter((name) => name !== "log.txt");
  if (!names.includes(sidePath)) sidePath = names.includes(active) ? active : names[0];
  if (!sidePath) return closeSplit();
  $("#split-file").replaceChildren(...names.map((name) => new Option(name, name)));
  $("#split-file").value = sidePath;
  sideEditor.setLanguage(sidePath.toLowerCase().endsWith(".zon"));
  const text = files.get(sidePath);
  if (sideShown !== sidePath) sideEditor.value = text; // a new file gets its own undo history
  else applyText(sideEditor, text);
  sideShown = sidePath;
}

function openSplit(path = active) {
  if (!path) return;
  sidePath = path;
  $("#split-pane").hidden = false;
  $("#toggle-split").setAttribute("aria-pressed", "true");
  viewSplit();
  sideEditor.focus();
}

function closeSplit() {
  sidePath = sideShown = undefined;
  $("#split-pane").hidden = true;
  $("#toggle-split").setAttribute("aria-pressed", "false");
}

sideEditor.addEventListener("input", () => {
  if (!sidePath || sideEditor.value === files.get(sidePath)) return;
  files.set(sidePath, sideEditor.value);
  // The main pane's input handler saves and refreshes diagnostics.
  if (sidePath === active) applyText(editor, sideEditor.value);
  else save();
});
$("#split-file").onchange = (event) => openSplit(event.target.value);
$("#split-close").onclick = closeSplit;
$("#toggle-split").onclick = () => (sidePath ? closeSplit() : openSplit());
// Swap the panes' files, so the side file gets completions and diagnostics.
$("#split-swap").onclick = () => {
  const [main, side] = [active, sidePath];
  sidePath = main;
  selectFile(side);
};
document.addEventListener("keydown", (event) => {
  if (event.key !== "\\" || !(event.ctrlKey || event.metaKey) || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  $("#toggle-split").click();
});

await loadCompiler();

void fetch(document.documentElement.hasAttribute("data-native-menus")
  ? "./studio-version.json" : "./src-tauri/tauri.conf.json")
  .then((response) => {
    if (!response.ok) throw new Error(response.statusText);
    return response.json();
  })
  .then(({ version }) => { $("#studio-version").textContent = `Mufi Studio ${version}`; })
  .catch(() => { $("#studio-version").textContent = "Studio version unavailable"; });
