//! Plugins from outside: VST3 effects installed on the PC (Windows, Linux, macOS), Audio Units on
//! the Mac and Audio Unit extensions (AUv3) on the iPhone and iPad.
//!
//! A link with `external` set loads that plugin instead of a built-in one. Its settings travel as
//! the plugin's own state (`LinkSpec::state`, Base64), changed in the plugin's own window, not by
//! our sliders. Where a plugin cannot run (phones and tablets, a PC without it) the link becomes
//! [`Missing`]: it lets the sound through, and the rest of the chain plays as usual.
//!
//! Finding plugins loads foreign code, which may crash. So each file is looked at by a process
//! of its own (the app started with `--vst3-scan <path>`), and what was found is kept in
//! `fx-plugins.json` in the app data. Audio Units are listed by the system without loading them.

use super::plugin::{ParamInfo, Plugin};
use serde::{Deserialize, Serialize};

#[cfg(target_vendor = "apple")]
pub mod au;
#[cfg(target_os = "ios")]
mod ios_window;
#[cfg(target_vendor = "apple")]
mod mac_cf;
#[cfg(target_vendor = "apple")]
pub mod mac_window;
#[cfg(not(target_os = "android"))]
mod thread;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod vst3;

/// Which plugin a link loads.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginRef {
    /// "vst3" or "au".
    pub format: String,
    /// The `.vst3` bundle (or file); "Audio Units" for those.
    pub path: String,
    /// The class in the file, 32 hex digits; for Audio Units type, subtype and maker (24).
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
pub const SUPPORTED: bool = cfg!(any(
    windows,
    target_os = "linux",
    target_os = "macos",
    target_os = "ios"
));

/// A running plugin, for its window and its state (VST3 or Audio Unit).
#[cfg(not(target_os = "android"))]
pub trait Live: Send + Sync {
    /// Its window is open.
    fn editing(&self) -> bool;
    /// When it last processed sound ([`now_ms`]).
    fn last_process(&self) -> u64;
    /// Its chain runs in a slot of the callback (not only kept ready).
    fn in_slot(&self) -> bool;
    /// Its state, for a preset. Waits for the host thread.
    fn state(self: std::sync::Arc<Self>) -> Result<Vec<u8>, String>;
    /// Something was changed in its window (since the last call).
    fn take_dirty(&self) -> bool;
    /// The parameters turned in its window since the last call (plugin's number, 0 to 1), with
    /// their last values. None where the format does not tell.
    fn take_touched(&self) -> Vec<(u32, f64)> {
        Vec::new()
    }
    /// Every parameter's value as its window has it. Waits for the host thread.
    fn values(self: std::sync::Arc<Self>) -> std::collections::HashMap<u32, f64> {
        std::collections::HashMap::new()
    }
    /// Shows these parameter values in its window (a scene's). Waits for the host thread.
    fn show_values(self: std::sync::Arc<Self>, params: Vec<(u32, f64)>) {
        let _ = params;
    }
    /// Opens its window in front of `owner` (the app's HWND or NSWindow, 0: none); `closed`
    /// runs when it closes. False: it has no window, or one is open already (comes to the front).
    fn open_window(
        self: std::sync::Arc<Self>,
        owner: usize,
        closed: Box<dyn FnOnce() + Send>,
    ) -> Result<bool, String>;
}

/// Milliseconds since an arbitrary start (never 0).
#[cfg(not(target_os = "android"))]
pub fn now_ms() -> u64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START
        .get_or_init(std::time::Instant::now)
        .elapsed()
        .as_millis() as u64
        + 1
}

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
/// `id` names the link, so that the interface can open the plugin's window; `params` (the
/// plugin's number, 0 to 1) are set over `state`, e.g. a scene's.
pub fn create(plugin: &PluginRef, state: &str, id: &str, params: &[(u32, f64)]) -> Box<dyn Plugin> {
    match load(plugin, state, id, params) {
        Ok(p) => p,
        Err(error) => {
            eprintln!("[fx] plugin {} skipped: {error}", plugin.name);
            Box::new(Missing)
        }
    }
}

#[cfg(not(target_os = "android"))]
fn load(
    plugin: &PluginRef,
    state: &str,
    id: &str,
    params: &[(u32, f64)],
) -> Result<Box<dyn Plugin>, String> {
    let (p, live) = make(plugin, &decode(state)?, params)?;
    if !id.is_empty() {
        live::register(id, &live);
    }
    Ok(p)
}

/// The bytes of a state in a link (Base64; empty: none).
#[cfg(not(target_os = "android"))]
pub fn decode(state: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    if state.is_empty() {
        return Ok(Vec::new());
    }
    base64::engine::general_purpose::STANDARD
        .decode(state)
        .map_err(|e| e.to_string())
}

/// A new plugin for the chain and its handle for window and state.
#[cfg(not(target_os = "android"))]
pub type Made = (Box<dyn Plugin>, std::sync::Arc<dyn Live>);

/// Creates `plugin` with `state` (empty: its defaults) and `params` over it, not yet activated.
#[cfg(not(target_os = "android"))]
pub fn make(plugin: &PluginRef, state: &[u8], params: &[(u32, f64)]) -> Result<Made, String> {
    if !SUPPORTED {
        return Err("not supported here".into());
    }
    // Audio Units keep their values in their state alone.
    #[cfg(target_os = "ios")]
    let _ = params;
    match plugin.format.as_str() {
        #[cfg(not(target_os = "ios"))]
        "vst3" => {
            let p = vst3::Vst3Plugin::create(plugin, state, params)?;
            let live: std::sync::Arc<dyn Live> = p.instance().clone();
            Ok((Box::new(p), live))
        }
        #[cfg(target_vendor = "apple")]
        "au" => {
            let p = au::AuPlugin::create(plugin, state)?;
            let live: std::sync::Arc<dyn Live> = p.instance().clone();
            Ok((Box::new(p), live))
        }
        _ => Err("not supported here".into()),
    }
}

/// Whether the running instances of link `id` hold `state` already (see [`live::holds`]).
#[cfg(not(target_os = "android"))]
pub fn state_held(id: &str, state: &str) -> bool {
    !id.is_empty() && live::holds(id, state)
}

#[cfg(target_os = "android")]
pub fn state_held(_id: &str, _state: &str) -> bool {
    false
}

#[cfg(target_os = "android")]
fn load(
    _plugin: &PluginRef,
    _state: &str,
    _id: &str,
    _params: &[(u32, f64)],
) -> Result<Box<dyn Plugin>, String> {
    Err("not supported here".into())
}

/// The running plugin instances by link id, for their windows and states.
#[cfg(not(target_os = "android"))]
pub mod live {
    use super::Live;
    use std::sync::{Arc, Mutex, Weak};

    static LIVE: Mutex<Vec<(String, Weak<dyn Live>)>> = Mutex::new(Vec::new());

    /// The state last read from an instance (Base64), by the instance's address.
    static NOTED: Mutex<Vec<(usize, Weak<dyn Live>, String)>> = Mutex::new(Vec::new());

    fn address(instance: &Arc<dyn Live>) -> usize {
        Arc::as_ptr(instance) as *const () as usize
    }

    pub fn register(id: &str, instance: &Arc<dyn Live>) {
        if let Ok(mut live) = LIVE.lock() {
            live.retain(|(_, w)| w.strong_count() > 0);
            live.push((id.to_string(), Arc::downgrade(instance)));
        }
    }

    /// Notes that `state` was just read from `instance` (for a preset or a changed window).
    pub fn note(instance: &Arc<dyn Live>, state: &str) {
        let at = address(instance);
        if let Ok(mut noted) = NOTED.lock() {
            noted.retain(|(a, w, _)| w.strong_count() > 0 && *a != at);
            noted.push((at, Arc::downgrade(instance), state.to_string()));
        }
    }

    /// Whether every instance of link `id` that runs in a slot holds `state`, because that is
    /// what was last read from it. Then a chain asking for `state` can keep those instances
    /// instead of making new ones (saving a preset after changing the plugin). Instances only
    /// kept ready do not count; none in a slot: false.
    pub fn holds(id: &str, state: &str) -> bool {
        let heard: Vec<Arc<dyn Live>> = {
            let Ok(live) = LIVE.lock() else {
                return false;
            };
            live.iter()
                .filter(|(i, _)| i == id)
                .filter_map(|(_, w)| w.upgrade())
                .filter(|i| i.in_slot())
                .collect()
        };
        let all = match NOTED.lock() {
            Ok(noted) => {
                !heard.is_empty()
                    && heard.iter().all(|i| {
                        let at = address(i);
                        noted
                            .iter()
                            .any(|(a, w, s)| *a == at && w.strong_count() > 0 && s == state)
                    })
            }
            Err(_) => false,
        };
        // Let go of outside the locks: freeing a plugin goes through the host thread.
        drop(heard);
        all
    }

    /// The instance of link `id` that is heard: of several (a chain kept ready, one fading
    /// out), the one that processed last; an open window wins.
    pub fn find(id: &str) -> Option<Arc<dyn Live>> {
        // Upgraded under the lock, chosen and let go of outside it: freeing a plugin goes
        // through the host thread.
        let all: Vec<Arc<dyn Live>> = {
            let live = LIVE.lock().ok()?;
            live.iter()
                .filter(|(i, _)| i == id)
                .filter_map(|(_, w)| w.upgrade())
                .collect()
        };
        all.into_iter()
            .max_by_key(|i| (i.editing(), i.last_process()))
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

#[cfg(not(target_os = "android"))]
pub mod scan;

pub mod commands;
