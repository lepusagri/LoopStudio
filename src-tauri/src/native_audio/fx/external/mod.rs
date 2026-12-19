//! Plugins from outside: VST3 effects installed on the PC (Windows and Linux; macOS follows).
//!
//! A link with `external` set loads that plugin instead of a built-in one. Its settings travel as
//! the plugin's own state (`LinkSpec::state`, Base64), changed in the plugin's own window, not by
//! our sliders. Where a plugin cannot run (phones and tablets, a PC without it) the link becomes
//! [`Missing`]: it lets the sound through, and the rest of the chain plays as usual.
//!
//! Finding plugins loads foreign code, which may crash. So each file is looked at by a process
//! of its own (the app started with `--vst3-scan <path>`), and what was found is kept in
//! `fx-plugins.json` in the app data.

use super::plugin::{ParamInfo, Plugin};
use serde::{Deserialize, Serialize};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod vst3;

/// Which plugin a link loads.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginRef {
    /// "vst3".
    pub format: String,
    /// The `.vst3` bundle (or file).
    pub path: String,
    /// The class in the file, 32 hex digits.
    pub class_id: String,
    pub name: String,
    pub vendor: String,
}

/// An effect found in a plugin file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundPlugin {
    pub plugin: PluginRef,
    /// The plugin's own categories ("Fx|Distortion").
    pub categories: String,
}

/// Plugins can run on this device.
pub const SUPPORTED: bool = cfg!(any(windows, target_os = "linux"));

/// Stands in for a plugin that cannot run here: lets the sound through unchanged.
pub struct Missing;

impl Plugin for Missing {
    fn kind(&self) -> &'static str {
        "missing"
    }
    fn params(&self) -> &'static [ParamInfo] {
        &[]
    }
    fn set_param(&mut self, _id: &str, _value: f64) {}
    fn param(&self, _id: &str) -> Option<f64> {
        None
    }
    fn activate(&mut self, _rate: u32) -> Result<(), String> {
        Ok(())
    }
    fn reset(&mut self) {}
    fn process(&mut self, _left: &mut [f32], _right: &mut [f32]) {}
}

/// The plugin for a link: the real one, or [`Missing`] (with the reason printed).
/// `id` names the link, so that the interface can open the plugin's window.
pub fn create(plugin: &PluginRef, state: &str, id: &str) -> Box<dyn Plugin> {
    match load(plugin, state, id) {
        Ok(p) => p,
        Err(error) => {
            eprintln!("[fx] plugin {} skipped: {error}", plugin.name);
            Box::new(Missing)
        }
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn load(plugin: &PluginRef, state: &str, id: &str) -> Result<Box<dyn Plugin>, String> {
    use base64::Engine;
    if !SUPPORTED || plugin.format != "vst3" {
        return Err("not supported here".into());
    }
    let state = if state.is_empty() {
        Vec::new()
    } else {
        base64::engine::general_purpose::STANDARD
            .decode(state)
            .map_err(|e| e.to_string())?
    };
    let p = vst3::Vst3Plugin::create(plugin, &state)?;
    if !id.is_empty() {
        live::register(id, p.instance());
    }
    Ok(Box::new(p))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn load(_plugin: &PluginRef, _state: &str, _id: &str) -> Result<Box<dyn Plugin>, String> {
    Err("not supported here".into())
}

/// The running plugin instances by link id, for their windows and states.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod live {
    use super::vst3::Instance;
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, Mutex, Weak};

    static LIVE: Mutex<Vec<(String, Weak<Instance>)>> = Mutex::new(Vec::new());

    pub fn register(id: &str, instance: &Arc<Instance>) {
        if let Ok(mut live) = LIVE.lock() {
            live.retain(|(_, w)| w.strong_count() > 0);
            live.push((id.to_string(), Arc::downgrade(instance)));
        }
    }

    /// The instance of link `id` that is heard: of several (a chain kept ready, one fading
    /// out), the one that processed last; an open window wins.
    pub fn find(id: &str) -> Option<Arc<Instance>> {
        // Upgraded under the lock, chosen and let go of outside it: freeing a plugin waits for
        // the host thread.
        let all: Vec<Arc<Instance>> = {
            let live = LIVE.lock().ok()?;
            live.iter()
                .filter(|(i, _)| i == id)
                .filter_map(|(_, w)| w.upgrade())
                .collect()
        };
        all.into_iter().max_by_key(|i| {
            (
                i.editing.load(Ordering::Relaxed),
                i.last_process.load(Ordering::Relaxed),
            )
        })
    }
}

/// Entry for the scanning process: `--vst3-scan <path>` prints what the file holds as JSON and
/// ends the process. Returns false when the arguments ask for something else.
pub fn scan_main() -> bool {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--vst3-scan") {
        return false;
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let result = match args.get(2) {
            Some(path) => vst3::scan(std::path::Path::new(path)),
            None => Err("no path".to_string()),
        };
        let json = match result {
            Ok(found) => serde_json::json!({ "found": found }),
            Err(error) => serde_json::json!({ "error": error }),
        };
        println!("{SCAN_MARK}{json}");
        use std::io::Write;
        let _ = std::io::stdout().flush();
        // Without unloading anything: some plugins crash on the way out.
        std::process::exit(0);
    }
    #[allow(unreachable_code)]
    true
}

/// Starts the scan result in the output of the scanning process (plugins print, too).
const SCAN_MARK: &str = "@@loopstudio-vst3@@";

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod scan;

pub mod commands;
