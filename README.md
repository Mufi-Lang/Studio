# Mufi Studio

Mufi Studio runs MufiZ locally in your browser or as a desktop app. The bundle includes the
MufiZ v0.12.0 WASI CLI (default) and a v0.13.0 development build, each with a persistent REPL module built from the same
compiler and VM, using Zig 0.17.1. The CLI includes MufiZ project documentation support.

## Desktop app

Get the [desktop downloads](https://studio.mufi-lang.org/#downloads).
On macOS, download [the source installer](https://studio.mufi-lang.org/install-macos.sh)
and run `bash install-macos.sh` after installing Node.js 24, Rust with Cargo,
and the Xcode Command Line Tools. The script builds the current `main`
branch locally using the bundled WebAssembly modules and installs the app
in `~/Applications`.

The Tauri desktop app uses the system webview and bundles the same WASM CLI
and REPL. Running scripts and evaluating REPL input work offline.

Install Node.js, Rust, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.
From this directory, run:

```sh
npm ci
npm run desktop:dev
npm run desktop:build
```

Packages are generated under `src-tauri/target/release/bundle`. Pushes to
`next` publish a `next-experimental-<run number>` prerelease after every
platform builds successfully. Pushes to `main` and manual branch runs build
packages for validation. For a stable release, set the version in
`src-tauri/tauri.conf.json` and push the matching tag from a commit on
`main`. The first stable tag is `v0.1.0`.

Stable releases include the Windows installer and Linux `.deb`, `.rpm`,
and `.AppImage` packages. macOS users can build from source using the website’s
installer. The stable release also includes a macOS ZIP when signing and
notarization are configured.

For macOS distribution, configure the `APPLE_CERTIFICATE`,
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_PASSWORD`, and `APPLE_TEAM_ID` repository secrets. Use a Developer ID
Application certificate and an app-specific password. The workflow verifies
the stapled notarization ticket before archiving. Without credentials, it
produces a local test build. See [Tauri's macOS signing guide](https://v2.tauri.app/distribute/sign/macos/).

Desktop projects created in Studio are stored in the app's local storage. To move a project
between the web and desktop apps, use **Export project** and **Open project**
with the same `.mufiproject` file.

### Live compiler diagnostics

Studio runs `mufiz lsp` in a worker using the bundled WASI compiler.
Studio underlines errors while you edit. The bundled Hawk development compiler
(v0.13.0) also shows lint warnings for unused local bindings, unused imports,
and unreachable code. Hover an underline or click the status-bar diagnostic
count to see a source excerpt and compiler suggestions. Go to Definition can
follow imports into unsaved project files. Studio's
project index provides autocomplete. The web and desktop editions share
the same language server and compiler.

## Open the web app locally

From the directory containing this README, run:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Open the [homepage](http://127.0.0.1:8765/) or go directly to the
[playground](http://127.0.0.1:8765/playground.html).

## Projects and output

The IDE comes with one starter project, using Mufi PM’s `mufi.zon` and
`src/main.mufi` layout. Use the project menu to create another project with
the same layout or import an existing folder of Mufi scripts and text data.
Choose a **Run file** independently from the file open in the editor. Each
project keeps its own file tree, entry point, standard input, and `log.txt`.
For projects created or imported in Studio, files, edits, and `log.txt` are
saved in local storage under
`mufi-studio-projects-v2`. Storage is scoped to the site origin, including its
port. Importing a file or folder creates an IDE copy. Edits in the IDE do not
change the imported files on disk.

### Edit a folder on disk

In the desktop app, choose **File → Open Folder…** or press **Ctrl/Command+O**.
On the web, **Open Folder…** appears in the project menu when the browser
supports writable directory access. **Import folder** remains available
for working on a copy in any supported browser.

Edit, add, or delete files in the explorer, then choose **Save Folder Changes**
or press **Ctrl/Command+S** to write the changes to the original folder.
Studio opens supported UTF-8 text files in nested folders and skips hidden
entries. The WASM compiler runs against the current edits, including edits you
haven't saved yet. Run and REPL logs stay in Studio.

Open the same folder again to reload files changed by another app. Studio
checks for external edits before saving each file. Folder access lasts for
the current Studio session, so reopen the folder after restarting the app
or reloading the web page.

Use **Download current file** to save one file or **Export project** to save a
`.mufiproject` backup to your browser’s download location. Use **Open project**
to restore the backup on another browser or site. Use the
**×** beside a file to delete it. **Undo** in the status bar restores the
most recently deleted file in the current project before switching projects
or reloading.

**Run script** passes `--output-file log.txt` to MufiZ. The Output panel reads
that file, and each script run replaces its contents. The Explorer hides
this generated file. Use Download output in the dock to save a copy.
**Diagnostics** shows stderr, and CLI commands such as bytecode analysis
show their stdout in Output. The toolbar Run button always runs the project entry file.

| Action | Shortcut |
| --- | --- |
| Run script | Ctrl/Command+Enter |
| Format the active file | Ctrl/Command+Shift+F |
| Trace the active file | Ctrl/Command+Alt+T |
| Analyze the active file | Ctrl/Command+Alt+B |
| Open REPL | Ctrl/Command+Alt+E |
| Toggle the bottom dock | Ctrl/Command+backtick |
| Open Settings | Ctrl/Command+, |
| Open compiler command | Ctrl/Command+Shift+P |

Trace reports appear in **Output**. The browser discards the generated trace CSV.

Open **Settings** to search and preview themes, including Studio’s defaults, GitHub,
One Dark, Dracula, Nord, Tokyo Night, Catppuccin, Gruvbox, Solarized, and Monokai.
Set the editor
font size, indentation style and width, and toggle line numbers, automatic
completions, signature hints, and live diagnostics. Studio remembers these
preferences across projects on the current browser or desktop installation.
The current project keeps its own standard input. Settings also shows the
bundled MufiZ version and codename.

The editor palettes adapt colors from [GitHub Theme](https://github.com/primer/github-vscode-theme),
[One Dark](https://github.com/atom/one-dark-syntax), [Dracula](https://draculatheme.com/contribute),
[Nord](https://www.nordtheme.com/docs/colors-and-palettes/), [Tokyo Night](https://github.com/tokyo-night/tokyo-night-vscode-theme),
[Catppuccin](https://catppuccin.com/palette/), [Gruvbox](https://github.com/morhetz/gruvbox),
[Solarized](https://ethanschoonover.com/solarized/), and [Monokai](https://github.com/microsoft/vscode/tree/main/extensions/theme-monokai).

**Build Docs** in the project menu runs `mufiz pm docs` with the open project's `mufi.zon` and
`src/` files, then opens the generated overview and module pages.
Use **View Docs** to reopen the last build for the current project. The desktop
menus also offer **Run → Build Docs** and **View → View Project Docs**. Built pages are kept for the current
Studio session. The editor highlights ZON manifests such as
`mufi.zon`.

Open **Compiler Command** with Ctrl/Command+Shift+P to run other CLI arguments.
The toolbar Run button runs the selected entry file. Choose **Format Project** in the project menu or **Edit → Format Project** on
desktop to format all Mufi files in the current project. For folders opened on
disk, use **Save Folder Changes** to write the formatted edits.

The desktop app lists shortcuts in the **File**, **Edit**, **View**, and
**Run** menus. On macOS, **Settings** is in the **Mufi Studio** menu.

## Autocomplete

While editing a `.mufi` file, type a keyword or standard-library function
prefix, or press **Ctrl+Space** to ask for suggestions. Use **↑/↓** to select,
**Enter** or **Tab** to insert, and **Esc** to dismiss. Function suggestions
show signatures and descriptions from the bundled compiler and follow the
built-in functions available at startup.

Completions also include functions, variables, classes, and parameters in
scope, plus symbols from project imports. Type a module alias followed by
`.` to browse its public declarations. While entering a call, Studio shows
the signature and highlights the current argument. Press
**Ctrl/Command+Alt+G** on a project symbol to open its declaration. On desktop,
the same action is in **Edit → Go to Definition**.

## Clickable diagnostics

Script runs request schema v1 JSON diagnostics from the bundled MufiZ WASM
CLI. Open **Diagnostics** and select an entry with a source location to open
its file and select the relevant text. Run again after editing the source to
refresh its locations. Saving structured diagnostics downloads the original
JSON report. Commands that emit plain text still display their original output.

## REPL

Choose **REPL** in the bottom dock beside **Output** and **Diagnostics**,
use the REPL shortcut, or enter `repl` in CLI arguments. Press Enter to
evaluate and Shift+Enter to add a line. For example, evaluate `var x = 40;`
and then `print(x + 2);`. The REPL displays structured errors and suggestions
below the console. Its reports also appear in **Diagnostics**, where errors
in workspace imports can open the reported file. Labels such as
`<repl:2>` identify the evaluation that defined the failing code.

Each evaluation uses the same native MufiZ VM and appends program output to the
project’s `log.txt`. Switching dock tabs keeps the session available. Use the
reset control or enter `exit` to clear the live VM. Switching projects or
reloading the page also resets live variables. Project files and log output
persist.

The browser provides virtual files and preloaded standard input. The bundled
CLI supports `pm docs` in the virtual workspace. Host OS networking and direct
access to files on the computer are outside the browser runtime.

## Compiler versions

Each version lives in `compilers/<version>/`, and `compilers/versions.json`
lists the choices shown in Settings. To add a MufiZ release, run
`bash compiler/add-version.sh <version>` and add it to that list. The tests
use the 0.13.0 development build. For an unreleased compiler, copy its
`mufiz.wasm` into the version folder and run
`bash compiler/build-repl.sh /path/to/MufiZ <version>`.

The WASI
host is [browser_wasi_shim 0.4.2](https://github.com/bjorn3/browser_wasi_shim),
vendored with its licenses.

## Branding

The header logo, favicon, and desktop app icon use the original Mufi-lang branding from the
[Mufi-lang Branding repository](https://github.com/Mufi-Lang/Branding).
Mufi-lang project artwork is distributed under
[CC BY-SA 4.0](./assets/branding/LICENSE).
