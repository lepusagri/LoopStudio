//! MIDI input through the operating system (WinMM on Windows, ALSA on Linux, CoreMIDI on macOS).
//!
//! The web view's own Web MIDI needs a permission prompt that the embedded web view may not show,
//! so the desktop app listens here and forwards every message to the interface as a
//! `midi-message` event. Devices plugged in later are connected within a moment; the current
//! list of inputs is sent as `midi-devices`.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

#[derive(Default)]
pub struct MidiState {
    running: Mutex<Option<Arc<AtomicBool>>>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
    use super::*;
    use midir::{Ignore, MidiInput, MidiInputConnection};
    use std::{thread, time::Duration};
    use tauri::{AppHandle, Emitter};

    const CLIENT: &str = "LoopStudio";
    const RESCAN: Duration = Duration::from_millis(1500);

    pub fn start(app: AppHandle, state: &MidiState) -> Result<(), String> {
        let mut running = state.running.lock().map_err(|e| e.to_string())?;
        if running.is_some() {
            return Ok(());
        }
        MidiInput::new(CLIENT).map_err(|e| {
            crate::trf!(
                "MIDI is not available: {}",
                "MIDI ist nicht verfügbar: {}",
                e
            )
        })?;
        let flag = Arc::new(AtomicBool::new(true));
        *running = Some(flag.clone());
        thread::spawn(move || watch(app, flag));
        Ok(())
    }

    fn port_names(input: &MidiInput) -> Vec<String> {
        input
            .ports()
            .iter()
            .filter_map(|port| input.port_name(port).ok())
            .collect()
    }

    /// Opens one input by name; each connection needs its own client.
    fn connect(app: &AppHandle, name: &str) -> Option<MidiInputConnection<()>> {
        let mut input = MidiInput::new(CLIENT).ok()?;
        input.ignore(Ignore::All);
        let port = input
            .ports()
            .into_iter()
            .find(|port| input.port_name(port).is_ok_and(|n| n == name))?;
        let events = app.clone();
        input
            .connect(
                &port,
                "loopstudio-input",
                move |_, data, _| {
                    let _ = events.emit("midi-message", data.to_vec());
                },
                (),
            )
            .ok()
    }

    fn watch(app: AppHandle, flag: Arc<AtomicBool>) {
        let mut connections: Vec<(String, MidiInputConnection<()>)> = Vec::new();
        let mut reported: Option<Vec<String>> = None;
        while flag.load(Ordering::SeqCst) {
            if let Ok(probe) = MidiInput::new(CLIENT) {
                let names = port_names(&probe);
                drop(probe);
                connections.retain(|(name, _)| names.contains(name));
                for name in &names {
                    if connections.iter().any(|(open, _)| open == name) {
                        continue;
                    }
                    // A port that another program holds open is tried again on the next scan.
                    if let Some(connection) = connect(&app, name) {
                        connections.push((name.clone(), connection));
                    }
                }
                let open: Vec<String> = connections.iter().map(|(n, _)| n.clone()).collect();
                if reported.as_ref() != Some(&open) {
                    let _ = app.emit("midi-devices", &open);
                    reported = Some(open);
                }
            }
            thread::sleep(RESCAN);
        }
        // Dropping the connections closes the ports.
    }
}

#[tauri::command]
pub fn midi_start(app: tauri::AppHandle, state: tauri::State<MidiState>) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        desktop::start(app, &state)
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, state);
        Err("unsupported".into())
    }
}

#[tauri::command]
pub fn midi_stop(state: tauri::State<MidiState>) -> Result<(), String> {
    if let Some(flag) = state.running.lock().map_err(|e| e.to_string())?.take() {
        flag.store(false, Ordering::SeqCst);
    }
    Ok(())
}
