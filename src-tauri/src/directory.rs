use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct Directories(Mutex<Vec<PathBuf>>);
type Folder = (usize, String, Vec<(String, String)>);

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name.trim() == name
        && !name.contains(['/', '\\', ':', '\0'])
}

fn read_tree(root: &Path, prefix: &str, files: &mut Vec<(String, String)>) -> std::io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| valid_name(name)) else {
            continue;
        };
        let relative = format!("{prefix}{name}");
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() && path.canonicalize()? == path {
            read_tree(&path, &format!("{relative}/"), files)?;
        } else if kind.is_file() && relative != "log.txt" {
            let extension = path
                .extension()
                .and_then(|ext| ext.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if !matches!(
                extension.as_str(),
                "mufi" | "zon" | "json" | "txt" | "toml" | "yaml" | "yml" | "csv" | "md"
            ) {
                continue;
            }
            let source = match fs::read_to_string(&path) {
                Ok(source) => source,
                Err(error) if error.kind() == ErrorKind::InvalidData => continue,
                Err(error) => return Err(error),
            };
            if relative == "vm_trace.csv" && source.starts_with("# MufiZ VM Instruction Trace\n") {
                continue;
            }
            files.push((relative, source));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn open_directory(
    app: AppHandle,
    state: State<'_, Directories>,
) -> Result<Option<Folder>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Open Folder")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let root = picked
        .into_path()
        .map_err(|error| error.to_string())?
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let mut files = Vec::new();
    read_tree(&root, "", &mut files).map_err(|error| error.to_string())?;
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let name = root
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.display().to_string());
    let mut roots = state.0.lock().map_err(|error| error.to_string())?;
    let id = roots
        .iter()
        .position(|path| *path == root)
        .unwrap_or_else(|| {
            roots.push(root);
            roots.len() - 1
        });
    Ok(Some((id, name, files)))
}

fn write_file(
    root: &Path,
    relative: &str,
    before: Option<&str>,
    after: Option<&str>,
) -> Result<(), String> {
    let mut parts: Vec<_> = relative.split('/').collect();
    if !parts.iter().all(|part| valid_name(part)) || relative == "log.txt" {
        return Err("Use a file path inside the open folder.".into());
    }
    let name = parts.pop().ok_or("Enter a file name.")?;
    let io_error = |error: std::io::Error| format!("{relative}: {error}");
    let conflict = || format!("{relative} changed on disk. Reopen the folder to reload it.");
    let mut parent = root.to_path_buf();
    if root.canonicalize().map_err(io_error)? != root {
        return Err(conflict());
    }
    for part in parts {
        parent.push(part);
        match fs::symlink_metadata(&parent) {
            Ok(metadata)
                if metadata.is_dir() && parent.canonicalize().map_err(io_error)? == parent => {}
            Err(error)
                if error.kind() == ErrorKind::NotFound && before.is_none() && after.is_some() =>
            {
                fs::create_dir(&parent).map_err(io_error)?;
            }
            _ => return Err(conflict()),
        }
    }
    let path = parent.join(name);
    let existing = match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && path.canonicalize().map_err(io_error)? == path => {
            Some(fs::read_to_string(&path).map_err(io_error)?)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        _ => return Err(conflict()),
    };
    if existing.as_deref() != before {
        return Err(conflict());
    }
    if let Some(source) = after {
        let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(io_error)?;
        temporary.write_all(source.as_bytes()).map_err(io_error)?;
        if existing.is_some() {
            let permissions = fs::metadata(&path).map_err(io_error)?.permissions();
            temporary
                .as_file()
                .set_permissions(permissions)
                .map_err(io_error)?;
            temporary
                .persist(&path)
                .map_err(|error| io_error(error.error))?;
        } else {
            temporary
                .persist_noclobber(&path)
                .map_err(|error| io_error(error.error))?;
        }
    } else if existing.is_some() {
        fs::remove_file(path).map_err(io_error)?;
    }
    Ok(())
}

#[tauri::command]
pub fn write_directory_file(
    state: State<'_, Directories>,
    id: usize,
    path: String,
    before: Option<String>,
    after: Option<String>,
) -> Result<(), String> {
    let roots = state.0.lock().map_err(|error| error.to_string())?;
    let root = roots.get(id).ok_or("Open the folder before saving.")?;
    write_file(root, &path, before.as_deref(), after.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_nested_files_and_checks_for_external_changes() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let file = "src/main.mufi";
        write_file(&root, file, None, Some("first")).unwrap();
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), "first");
        write_file(&root, file, Some("first"), Some("second")).unwrap();
        assert!(write_file(&root, file, Some("first"), None).is_err());
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), "second");
        write_file(&root, file, Some("second"), None).unwrap();
        assert!(!root.join(file).exists());
        assert!(write_file(&root, "../outside.mufi", None, Some("outside")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn skips_and_rejects_symlinks_to_another_folder() {
        let directory = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        fs::write(outside.path().join("main.mufi"), "outside").unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("outside")).unwrap();
        fs::write(root.join("main.mufi"), "inside").unwrap();
        fs::write(root.join("log.txt"), "local log").unwrap();
        let mut files = Vec::new();
        read_tree(&root, "", &mut files).unwrap();
        assert_eq!(files, vec![("main.mufi".into(), "inside".into())]);
        assert!(write_file(&root, "outside/main.mufi", Some("outside"), Some("new")).is_err());
        assert_eq!(
            fs::read_to_string(outside.path().join("main.mufi")).unwrap(),
            "outside"
        );
    }
}
