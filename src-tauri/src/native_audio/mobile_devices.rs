//! Audio settings and devices on Android until the native engine gets there: browser mode, no
//! devices.

fn unavailable() -> String {
    crate::tr!(
        "The native audio engine is not available on this device yet.",
        "Die native Audio-Engine gibt es auf diesem Gerät noch nicht."
    )
    .into()
}

#[tauri::command]
pub fn native_audio_settings() -> serde_json::Value {
    serde_json::json!({"mode": "browser", "device": null, "sampleRate": null, "bufferSize": null, "output": 0})
}
#[tauri::command]
pub fn set_native_audio_settings(settings: serde_json::Value) -> Result<(), String> {
    let _ = settings;
    Err(unavailable())
}
#[tauri::command]
pub fn native_audio_devices() -> Vec<serde_json::Value> {
    vec![]
}
