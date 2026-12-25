//! The interface's commands for effects: built-in plugins, presets and the library of amp models
//! and impulse responses (see `store.rs`).

use super::builtin::{self, BuiltinInfo};
use super::chain::ChainSpec;
use super::store::{self, Candidate, Category, Chosen, FileKind, LibraryItem, Preset, Scan};
use super::tone::{self, Tone};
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

/// How the given chains sound, measured (see `tone.rs`); none where nothing can be said.
#[tauri::command]
pub async fn fx_tones(chains: Vec<ChainSpec>) -> Result<Vec<Option<Tone>>, String> {
    tauri::async_runtime::spawn_blocking(move || tone::measure(&chains))
        .await
        .map_err(|e| e.to_string())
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

/// Lists what the chosen files (ZIP files too) hold for the library; imports nothing yet.
#[tauri::command]
pub async fn fx_library_scan(app: tauri::AppHandle, files: Vec<Chosen>) -> Result<Scan, String> {
    let dir = library_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || store::scan(&dir, &files))
        .await
        .map_err(|e| e.to_string())
}

/// Imports files of a scan; answers with those that could not be used.
#[tauri::command]
pub async fn fx_library_add(
    app: tauri::AppHandle,
    files: Vec<Candidate>,
) -> Result<Vec<String>, String> {
    let dir = library_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || store::add(&dir, &files))
        .await
        .map_err(|e| e.to_string())?
}

/// Puts a library file into a category (none: unsorted).
#[tauri::command]
pub fn fx_library_sort(
    app: tauri::AppHandle,
    id: String,
    category: Option<Category>,
) -> Result<(), String> {
    store::sort(&library_dir(&app)?, &id, category, store::now())
}

/// Says how an amp model of the library sounds (none: as measured).
#[tauri::command]
pub fn fx_library_tell(
    app: tauri::AppHandle,
    id: String,
    tone: Option<Tone>,
) -> Result<(), String> {
    store::tell(&library_dir(&app)?, &id, tone, store::now())
}

/// Measures how an amp model of the library sounds and keeps it there.
#[tauri::command]
pub async fn fx_library_hear(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let dir = library_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || store::hear(&dir, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn fx_library_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    store::remove(&library_dir(&app)?, &id)
}
