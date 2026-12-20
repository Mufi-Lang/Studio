#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod directory;

use tauri::{
    menu::{Menu, MenuBuilder, MenuItem, SubmenuBuilder},
    AppHandle, Manager, Wry,
};

fn studio_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let action = |id, title, shortcut| {
        MenuItem::with_id(app, format!("studio:{id}"), title, true, Some(shortcut))
    };

    let settings = action("settings", "Settings…", "CmdOrCtrl+Comma")?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&action("new-file", "New File…", "CmdOrCtrl+N")?)
        .item(&action("new-project", "New Project…", "CmdOrCtrl+Shift+N")?)
        .item(&action("open-directory", "Open Folder…", "CmdOrCtrl+O")?)
        .item(&action(
            "save-directory",
            "Save Folder Changes",
            "CmdOrCtrl+S",
        )?);
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&settings);
    let file = file.build()?;

    let edit = SubmenuBuilder::new(app, "Edit");
    #[cfg(target_os = "macos")]
    let edit = edit.undo().redo().separator();
    let edit = edit
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&action("format", "Format File", "CmdOrCtrl+Shift+F")?)
        .text("studio:format-project", "Format Project")
        .item(&action(
            "go-to-definition",
            "Go to Definition",
            "CmdOrCtrl+Alt+G",
        )?)
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&action(
            "toggle-output",
            "Toggle Output",
            "CmdOrCtrl+Backquote",
        )?)
        .item(&action("repl", "Open REPL", "CmdOrCtrl+Alt+E")?)
        .text("studio:view-docs", "View Project Docs")
        .build()?;

    let run = SubmenuBuilder::new(app, "Run")
        .item(&action("run", "Run Script", "CmdOrCtrl+Enter")?)
        .text("studio:stop", "Stop")
        .text("studio:build-docs", "Build Docs")
        .separator()
        .item(&action("trace", "Trace File", "CmdOrCtrl+Alt+T")?)
        .item(&action("analyze", "Analyze Bytecode", "CmdOrCtrl+Alt+B")?)
        .item(&action(
            "command",
            "Compiler Command…",
            "CmdOrCtrl+Shift+P",
        )?)
        .build()?;

    let menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let menu = {
        let application = SubmenuBuilder::new(app, "Mufi Studio")
            .about(None)
            .separator()
            .item(&settings)
            .separator()
            .hide()
            .hide_others()
            .separator()
            .quit()
            .build()?;
        menu.item(&application)
    };
    menu.items(&[&file, &edit, &view, &run]).build()
}

#[cfg(target_os = "macos")]
fn set_macos_app_icon() {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let Some(main_thread) = MainThreadMarker::new() else {
        eprintln!("The application icon must be set on the main thread");
        return;
    };
    let data = NSData::with_bytes(include_bytes!("../icons/icon.png"));
    let Some(icon) = NSImage::initWithData(NSImage::alloc(), &data) else {
        eprintln!("Could not load the Mufi Studio application icon");
        return;
    };
    let app = NSApplication::sharedApplication(main_thread);
    // AppKit's application icon is updated on the main thread.
    unsafe { app.setApplicationIconImage(Some(&icon)) };
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(directory::Directories::default())
        .invoke_handler(tauri::generate_handler![directory::open_directory, directory::write_directory_file])
        .menu(studio_menu)
        .on_menu_event(|app, event| {
            if let Some(action) = event.id().as_ref().strip_prefix("studio:") {
                if let Some(window) = app.get_webview_window("main") {
                    let script = format!(
                        "window.dispatchEvent(new CustomEvent('studio-menu', {{ detail: '{action}' }}));"
                    );
                    if let Err(error) = window.eval(script) {
                        eprintln!("Could not invoke the Studio menu action: {error}");
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("Mufi Studio could not start")
        .run(|_, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::RunEvent::Ready) {
                set_macos_app_icon();
            }
        });
}
