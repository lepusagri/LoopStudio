//! The native engine's commands on Android until it gets there: an answer that tells the app
//! to keep the browser engine.

#[derive(Default)]
pub struct NativeEngineState;

fn unavailable() -> String {
    crate::tr!(
        "The native audio engine is not available on this device yet.",
        "Die native Audio-Engine gibt es auf diesem Gerät noch nicht."
    )
    .into()
}

#[tauri::command]
pub fn native_engine_open(path: String) -> Result<(), String> {
    let _ = path;
    Err(unavailable())
}
#[tauri::command]
pub fn native_engine_close(id: Option<u64>) {
    let _ = id;
}
#[tauri::command]
pub fn native_engine_command(command: serde_json::Value) -> Result<(), String> {
    let _ = command;
    Err(unavailable())
}
#[tauri::command]
pub fn native_engine_stems(paths: Option<Vec<String>>, origin: f64) -> Result<(), String> {
    let _ = (paths, origin);
    Err(unavailable())
}
#[tauri::command]
pub fn native_record_start(project: String) -> Result<(), String> {
    let _ = project;
    Err(unavailable())
}
#[tauri::command]
pub fn native_record_stop() {}
#[tauri::command]
pub fn native_engine_take(project: Option<String>, id: Option<String>) -> Result<(), String> {
    let _ = (project, id);
    Err(unavailable())
}
#[tauri::command]
pub fn native_engine_fx(chains: serde_json::Value) -> Result<(), String> {
    let _ = chains;
    Err(unavailable())
}
#[tauri::command]
pub fn native_monitor(inputs: Vec<u16>) -> Result<(), String> {
    let _ = inputs;
    Err(unavailable())
}
