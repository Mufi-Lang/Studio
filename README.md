# Mufi Studio

Mufi Studio runs MufiZ locally in your browser. The bundle includes the
MufiZ v0.11.0 WASI CLI and a persistent REPL module built from the same
compiler and VM, using MufiZ commit `ce019cc` and Zig 0.17.1.

## Open locally

From the directory containing this README, run:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Open [Mufi Studio](http://127.0.0.1:8765/). The HTTP server serves static files.

## Projects and output

The IDE comes with one starter project, using Mufi PM’s `mufi.zon` and
`src/main.mufi` layout. Use the project menu to create another project with
the same layout or import an existing folder of Mufi scripts and text data.
Choose a **Run file** independently from the file open in the editor. Each
project keeps its own file tree, entry point, standard input, and `log.txt`.
Files, edits, and `log.txt` are saved in this browser’s local storage under
`mufi-studio-projects-v2`. Storage is scoped to the site origin, including its
port. Importing a file or folder creates an IDE copy. Edits in the IDE do not
change the imported files on disk.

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
| Focus CLI arguments | Ctrl/Command+Shift+P |

Trace reports appear in **Output**. The browser discards the generated trace CSV.

In **Run settings**, type arguments such as `--docs`, `--version`, or
`--test-gen` into **CLI arguments** and press Enter.

## REPL

Choose **REPL** in the bottom dock beside **Output** and **Diagnostics**,
use the REPL shortcut, or enter `--repl` in CLI arguments. Press Enter to
evaluate and Shift+Enter to add a line. For example, evaluate `var x = 40;`
and then `print(x + 2);`.

Each evaluation uses the same native MufiZ VM and appends program output to the
project’s `log.txt`. Switching dock tabs keeps the session available. Use the
reset control or enter `exit` to clear the live VM. Switching projects or
reloading the page also resets live variables. Project files and log output
persist.

The browser provides virtual files and preloaded standard input. The bundled
CLI does not dispatch package-manager commands. Host OS networking and direct
access to files on the computer are outside the browser runtime.

## Rebuild the WebAssembly modules

In MufiZ, run `zig build wasm -Doptimize=ReleaseSafe` and copy
`zig-out/wasm/mufiz.wasm` into this directory. From the IDE bundle, run
`bash compiler/build-repl.sh /path/to/MufiZ` to build the REPL bridge. The WASI
host is [browser_wasi_shim 0.4.2](https://github.com/bjorn3/browser_wasi_shim),
vendored with its licenses.

## Branding

The header logo and favicon are the original dark-background assets from the
[Mufi-lang Branding repository](https://github.com/Mufi-Lang/Branding).
Mufi-lang project artwork is distributed under
[CC BY-SA 4.0](./assets/branding/LICENSE).
