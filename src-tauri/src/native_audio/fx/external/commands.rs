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
        let state = encode(instance.clone().state()?);
        super::live::note(&instance, &state);
        Ok(Some(state))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens the window of link `id`'s plugin and answers when it closes: with the new state when
/// something was changed, else None. When the link is not running (nothing is heard), a plugin
/// of its own is made from `plugin` and `state` for the window. None at once when the plugin has
/// no window or its window is open already (it comes to the front).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn fx_plugin_window(
    window: tauri::WebviewWindow,
    id: String,
    plugin: super::PluginRef,
    state: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    let owner = window.hwnd().map(|h| h.0 as usize).unwrap_or(0);
    #[cfg(target_os = "macos")]
    let owner = window.ns_window().map(|w| w as usize).unwrap_or(0);
    #[cfg(not(any(windows, target_os = "macos")))]
    let owner = {
        let _ = &window;
        0usize
    };
    tauri::async_runtime::spawn_blocking(move || {
        use crate::native_audio::fx::plugin::Plugin;
        // The running one, or one of its own that is fed silence to take the changes.
        let mut own: Option<Box<dyn Plugin>> = None;
        let live = match super::live::find(&id) {
            Some(live) => live,
            None => {
                let bytes = super::decode(state.as_deref().unwrap_or(""))?;
                let (mut p, live) = super::make(&plugin, &bytes)?;
                p.activate(48_000)?;
                own = Some(p);
                live
            }
        };
        let (send, receive) = std::sync::mpsc::channel();
        let opened = live.clone().open_window(
            owner,
            Box::new(move || {
                let _ = send.send(());
            }),
        )?;
        if !opened {
            return Ok(None);
        }
        let _ = receive.recv();
        if let Some(p) = own.as_mut() {
            let mut left = vec![0.0f32; 64];
            let mut right = vec![0.0f32; 64];
            p.process(&mut left, &mut right);
        }
        if !live.take_dirty() {
            return Ok(None);
        }
        let result = live.clone().state().map(encode);
        if let Ok(state) = &result {
            super::live::note(&live, state);
        }
        drop(live);
        drop(own);
        result.map(Some)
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
