//! The interface's commands for effects: built-in plugins, presets and the library of amp models
//! and impulse responses (see `store.rs`).

use super::builtin::{self, BuiltinInfo};
use super::store::{self, FileKind, Imported, LibraryItem, Preset};
use std::path::{Path, PathBuf};
use tauri::Manager;

pub(crate) fn presets_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("fx-presets"))
}

pub(crate) fn library_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("fx-library"))
}

/// The built-in plugins with their parameters and files, for the interface.
#[tauri::command]
pub fn native_fx_builtins() -> Vec<BuiltinInfo> {
    builtin::list()
}

#[tauri::command]
pub fn fx_presets(app: tauri::AppHandle) -> Result<Vec<Preset>, String> {
    Ok(store::list_presets(&presets_dir(&app)?))
}

/// Saves a preset (a new one when its id is empty) and returns it as saved.
#[tauri::command]
pub fn fx_preset_save(app: tauri::AppHandle, preset: Preset) -> Result<Preset, String> {
    store::save_preset(&presets_dir(&app)?, preset)
}

#[tauri::command]
pub fn fx_preset_delete(app: tauri::AppHandle, id: String) -> Result<(), String> {
    store::delete_preset(&presets_dir(&app)?, &id)
}

#[tauri::command]
pub fn fx_library(app: tauri::AppHandle) -> Result<Vec<LibraryItem>, String> {
    Ok(store::list_library(&library_dir(&app)?))
}

/// Checks the file at `path` and copies it into the library.
#[tauri::command]
pub async fn fx_library_import(
    app: tauri::AppHandle,
    path: String,
    kind: FileKind,
    name: Option<String>,
) -> Result<LibraryItem, String> {
    let dir = library_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store::import(&dir, Path::new(&path), kind, name.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Like `fx_library_import`, but the file may be a ZIP file with several library files in it.
#[tauri::command]
pub async fn fx_library_import_pack(
    app: tauri::AppHandle,
    path: String,
    kind: FileKind,
    name: Option<String>,
) -> Result<Imported, String> {
    let dir = library_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store::import_file_or_zip(&dir, Path::new(&path), kind, name.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn fx_library_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    store::remove(&library_dir(&app)?, &id)
}
