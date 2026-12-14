//! Binary command bodies on every platform.
//!
//! Desktop and iOS hand an `ArrayBuffer` to a command as raw bytes. Android's web view cannot:
//! Tauri sends every call there through `postMessage` as JSON, so raw bytes never arrive
//! (`InvokeBody::Raw` "is not supported" on Android, see the Tauri docs). There the interface
//! first stages the body into the cache in pieces (`stage_media_chunk`) and calls the command
//! with `{ "staged": path }`; the file is read here and removed again.
use std::borrow::Cow;
use std::fs;
use std::path::Path;
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;

/// The command's binary body, raw or staged. `expected` is the error when there is neither.
pub fn read<'a>(
    app: &tauri::AppHandle,
    request: &'a Request<'_>,
    expected: &str,
) -> Result<Cow<'a, [u8]>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes.as_slice())),
        InvokeBody::Json(value) => {
            let Some(path) = value.get("staged").and_then(|p| p.as_str()) else {
                return Err(expected.to_string());
            };
            let dir = app
                .path()
                .app_cache_dir()
                .map_err(|e| e.to_string())?
                .join("imports");
            let bytes = take_staged(&dir, Path::new(path)).ok_or_else(|| expected.to_string())?;
            Ok(Cow::Owned(bytes))
        }
    }
}

/// Reads and removes a staged copy. Only `.media` files directly in the staging folder count.
fn take_staged(dir: &Path, path: &Path) -> Option<Vec<u8>> {
    let staged =
        path.parent() == Some(dir) && path.extension().is_some_and(|ending| ending == "media");
    if !staged {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let _ = fs::remove_file(path);
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_staged_media_files() {
        let dir = std::env::temp_dir().join(format!("binary-body-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("abc.media");
        fs::write(&file, [1u8, 2, 3]).unwrap();
        let other = dir.join("abc.txt");
        fs::write(&other, [4u8]).unwrap();

        assert_eq!(take_staged(&dir, &other), None);
        assert!(other.exists());
        assert_eq!(take_staged(&dir.join("sub"), &file), None);
        assert_eq!(take_staged(&dir, &file), Some(vec![1, 2, 3]));
        assert!(!file.exists());
        assert_eq!(take_staged(&dir, &file), None);

        fs::remove_dir_all(&dir).unwrap();
    }
}
