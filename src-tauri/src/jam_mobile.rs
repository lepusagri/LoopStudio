//! Jam sessions on Android and iOS: not yet (they need the native audio engine there first).

#[derive(Default)]
pub struct JamState;

/// A new song opened the engine: nothing to carry over without sessions.
#[allow(dead_code)]
pub fn engine_opened(app: &tauri::AppHandle) {
    let _ = app;
}

fn unavailable() -> String {
    crate::tr!(
        "Jam sessions are not available on this device yet.",
        "Jam-Sessions gibt es auf diesem Gerät noch nicht."
    )
    .into()
}

#[tauri::command]
pub fn jam_available() -> serde_json::Value {
    serde_json::json!({ "installed": false, "session": null })
}
#[tauri::command]
pub fn jam_start(options: serde_json::Value) -> Result<(), String> {
    let _ = options;
    Err(unavailable())
}
#[tauri::command]
pub fn jam_stop() {}
#[tauri::command]
pub fn jam_settings(
    send_song: Option<bool>,
    gain: Option<f32>,
    buffer_ms: Option<f64>,
) -> Result<(), String> {
    let _ = (send_song, gain, buffer_ms);
    Err(unavailable())
}
