//! The interface's commands for outside plugins: the list of found plugins, looking for them,
//! a plugin's own window and its state.

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use super::scan;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::Manager;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn list_file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("fx-plugins.json"))
}

/// The plugins found so far (without looking again).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn fx_plugins(app: tauri::AppHandle) -> Result<scan::PluginList, String> {
    Ok(scan::read_list(&list_file(&app)?))
}

/// Looks for plugins in the usual folders and `folders`; `again` opens unchanged files again.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn fx_plugins_scan(
    app: tauri::AppHandle,
    folders: Option<Vec<String>>,
    again: Option<bool>,
) -> Result<scan::PluginList, String> {
    let file = list_file(&app)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let before = scan::read_list(&file);
        let dirs = scan::folders(&folders.unwrap_or_default());
        let list = scan::scan_all(&exe, &dirs, &before, again.unwrap_or(false));
        scan::write_list(&file, &list)?;
        Ok(list)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn encode(state: Vec<u8>) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(state)
}

/// The current state of link `id`'s plugin (Base64), e.g. to save a preset while its window is
/// open. None: the plugin is not running.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn fx_plugin_state(id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(instance) = super::live::find(&id) else {
            return Ok(None);
        };
        super::vst3::state_of(&instance).map(|s| Some(encode(s)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens the window of link `id`'s plugin and answers when it closes: with the new state when
/// something was changed, else None. None at once when the plugin has no window, is not
/// running, or its window is open already (it comes to the front).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn fx_plugin_window(
    window: tauri::WebviewWindow,
    id: String,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    let owner = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let _ = &window;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(instance) = super::live::find(&id) else {
            return Ok(None);
        };
        #[cfg(windows)]
        {
            let (send, receive) = std::sync::mpsc::channel();
            let opened = super::vst3::editor::open(
                instance.clone(),
                owner,
                Box::new(move || {
                    let _ = send.send(());
                }),
            )?;
            if !opened {
                return Ok(None);
            }
            let _ = receive.recv();
            if !instance.take_dirty() {
                return Ok(None);
            }
            super::vst3::state_of(&instance).map(|s| Some(encode(s)))
        }
        #[cfg(not(windows))]
        {
            let _ = instance;
            Err(crate::tr!(
                "Plugin windows are only available on Windows so far",
                "Plugin-Fenster gibt es bisher nur unter Windows"
            )
            .to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn fx_plugins() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "supported": false, "files": [], "folders": [] }))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn fx_plugins_scan() -> Result<serde_json::Value, String> {
    fx_plugins()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn fx_plugin_state() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn fx_plugin_window() -> Result<Option<String>, String> {
    Ok(None)
}
