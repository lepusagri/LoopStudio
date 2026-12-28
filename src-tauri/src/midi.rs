//! MIDI input and output through the operating system (WinMM on Windows, ALSA on Linux, CoreMIDI
//! on macOS and iOS).
//!
//! The web view's own Web MIDI needs a permission prompt that the embedded web view may not show,
//! so the desktop app listens here and forwards every message to the interface as a
//! `midi-message` event. Devices plugged in later are connected within a moment; the current
//! list of inputs is sent as `midi-devices`.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};

#[derive(Default)]
pub struct MidiState {
    running: Mutex<Option<Arc<AtomicBool>>>,
    /// The thread that owns the open outputs (see `output`); started on the first send.
    output: Mutex<Option<mpsc::Sender<output::Job>>>,
}

#[cfg(not(target_os = "android"))]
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
                    // Straight to the wah: a detour through the interface would make it lag.
                    expression::message(data);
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

/// The expression pedal: which controller it is, and its way to the effects.
pub mod expression {
    use crate::native_audio::fx::builtin::wah;
    use serde::Deserialize;
    use std::sync::Mutex;

    /// The controller a pedal sends, and the values at its ends (either way round: pedals differ,
    /// and many do not reach 0 or 127).
    #[derive(Clone, Copy, Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Source {
        /// 1 to 16; 0: any channel.
        pub channel: u8,
        pub controller: u8,
        pub heel: u8,
        pub toe: u8,
    }

    static SOURCE: Mutex<Option<Source>> = Mutex::new(None);

    pub fn set(source: Option<Source>) {
        *SOURCE.lock().unwrap_or_else(|e| e.into_inner()) = source;
    }

    impl Source {
        /// The place (0 heel to 127 toe) `data` moves the pedal to; none for other messages.
        fn place(&self, data: &[u8]) -> Option<u8> {
            let &[status, controller, value] = data else {
                return None;
            };
            let ours = status & 0xf0 == 0xb0
                && controller == self.controller
                && (self.channel == 0 || (status & 0x0f) + 1 == self.channel);
            let (heel, toe) = (f64::from(self.heel), f64::from(self.toe));
            if !ours || heel == toe {
                return None;
            }
            let share = (f64::from(value) - heel) / (toe - heel);
            Some((share.clamp(0.0, 1.0) * 127.0).round() as u8)
        }
    }

    /// Moves the pedal when `data` comes from it.
    pub fn message(data: &[u8]) {
        let source = *SOURCE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(place) = source.and_then(|s| s.place(data)) {
            wah::expression::moved(place);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_the_pedals_own_controller_counts() {
            let source = Source {
                channel: 2,
                controller: 7,
                heel: 0,
                toe: 127,
            };
            assert_eq!(source.place(&[0xb1, 7, 64]), Some(64));
            assert_eq!(source.place(&[0xb0, 7, 64]), None);
            assert_eq!(source.place(&[0xb1, 8, 64]), None);
            assert_eq!(source.place(&[0x91, 7, 64]), None);
            assert_eq!(source.place(&[0xc1, 7]), None);
            let any = Source {
                channel: 0,
                ..source
            };
            assert_eq!(any.place(&[0xbf, 7, 1]), Some(1));
        }

        #[test]
        fn a_reversed_or_short_pedal_still_sweeps_from_end_to_end() {
            let source = Source {
                channel: 1,
                controller: 7,
                heel: 110,
                toe: 10,
            };
            assert_eq!(source.place(&[0xb0, 7, 127]), Some(0));
            assert_eq!(source.place(&[0xb0, 7, 110]), Some(0));
            assert_eq!(source.place(&[0xb0, 7, 60]), Some(64));
            assert_eq!(source.place(&[0xb0, 7, 10]), Some(127));
        }
    }
}

/// Which controller the expression pedal is (none: no pedal).
#[tauri::command]
pub fn midi_expression_source(source: Option<expression::Source>) {
    expression::set(source);
}

/// A message that came in through the web view's Web MIDI (Android).
#[tauri::command]
pub fn midi_expression_message(data: Vec<u8>) {
    expression::message(&data);
}

#[tauri::command]
pub fn midi_start(app: tauri::AppHandle, state: tauri::State<MidiState>) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        desktop::start(app, &state)
    }
    #[cfg(target_os = "android")]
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

/// MIDI output for the MIDI tracks of a song (src/midiOutput.ts). One thread owns every open
/// output, so a connection never has to move between threads; a port stays open until it fails
/// or disappears, then the next message opens it again.
mod output {
    use std::sync::mpsc;

    pub struct Job {
        pub port: String,
        pub messages: Vec<Vec<u8>>,
        pub reply: mpsc::Sender<Result<(), String>>,
    }

    #[cfg(not(target_os = "android"))]
    mod system {
        use super::Job;
        use midir::{MidiOutput, MidiOutputConnection};
        use std::{collections::HashMap, sync::mpsc};

        const CLIENT: &str = "LoopStudio";

        pub fn names() -> Result<Vec<String>, String> {
            let output = MidiOutput::new(CLIENT).map_err(|e| {
                crate::trf!(
                    "MIDI is not available: {}",
                    "MIDI ist nicht verfügbar: {}",
                    e
                )
            })?;
            Ok(output
                .ports()
                .iter()
                .filter_map(|port| output.port_name(port).ok())
                .collect())
        }

        fn open(name: &str) -> Result<MidiOutputConnection, String> {
            let output = MidiOutput::new(CLIENT).map_err(|e| e.to_string())?;
            let port = output
                .ports()
                .into_iter()
                .find(|port| output.port_name(port).is_ok_and(|n| n == name))
                .ok_or_else(|| {
                    crate::trf!(
                        "MIDI output not found: {}",
                        "MIDI-Ausgang nicht gefunden: {}",
                        name
                    )
                })?;
            output.connect(&port, "loopstudio-output").map_err(|e| {
                crate::trf!(
                    "MIDI output {} cannot be opened: {}",
                    "MIDI-Ausgang {} lässt sich nicht öffnen: {}",
                    name,
                    e
                )
            })
        }

        fn send_all(connection: &mut MidiOutputConnection, messages: &[Vec<u8>]) -> bool {
            messages
                .iter()
                .filter(|m| !m.is_empty())
                .all(|m| connection.send(m).is_ok())
        }

        pub fn run(jobs: mpsc::Receiver<Job>) {
            let mut open_ports: HashMap<String, MidiOutputConnection> = HashMap::new();
            for job in jobs {
                let mut result = Ok(());
                let sent = open_ports
                    .get_mut(&job.port)
                    .is_some_and(|connection| send_all(connection, &job.messages));
                if !sent {
                    // Not open yet, or the device was unplugged: open it once more.
                    open_ports.remove(&job.port);
                    match open(&job.port) {
                        Ok(mut connection) => {
                            if !send_all(&mut connection, &job.messages) {
                                result = Err(crate::trf!(
                                    "Sending to {} failed",
                                    "Senden an {} fehlgeschlagen",
                                    job.port
                                ));
                            }
                            open_ports.insert(job.port.clone(), connection);
                        }
                        Err(error) => result = Err(error),
                    }
                }
                let _ = job.reply.send(result);
            }
        }
    }

    pub fn names() -> Result<Vec<String>, String> {
        #[cfg(not(target_os = "android"))]
        {
            system::names()
        }
        #[cfg(target_os = "android")]
        {
            Err("unsupported".into())
        }
    }

    pub fn spawn() -> Result<mpsc::Sender<Job>, String> {
        #[cfg(not(target_os = "android"))]
        {
            let (tx, rx) = mpsc::channel();
            std::thread::Builder::new()
                .name("midi-output".into())
                .spawn(move || system::run(rx))
                .map_err(|e| e.to_string())?;
            Ok(tx)
        }
        #[cfg(target_os = "android")]
        {
            Err("unsupported".into())
        }
    }
}

/// Names of the MIDI outputs of this device.
#[tauri::command]
pub fn midi_outputs() -> Result<Vec<String>, String> {
    output::names()
}

/// Sends raw MIDI messages (each one complete, e.g. `[0xC0, 11]`) to one output, in order.
#[tauri::command]
pub async fn midi_send(
    state: tauri::State<'_, MidiState>,
    port: String,
    messages: Vec<Vec<u8>>,
) -> Result<(), String> {
    if port.len() > 512 || messages.len() > 4096 || messages.iter().any(|m| m.len() > 3) {
        return Err(crate::tr!("Invalid MIDI message", "Ungültige MIDI-Nachricht").into());
    }
    let (reply, answer) = mpsc::channel();
    let job = output::Job {
        port,
        messages,
        reply,
    };
    {
        let mut sender = state.output.lock().map_err(|e| e.to_string())?;
        if sender.is_none() {
            *sender = Some(output::spawn()?);
        }
        if let Err(mpsc::SendError(job)) = sender.as_ref().unwrap().send(job) {
            // The thread ended (it never should); start a new one for this message.
            let fresh = output::spawn()?;
            fresh.send(job).map_err(|e| e.to_string())?;
            *sender = Some(fresh);
        }
    }
    tauri::async_runtime::spawn_blocking(move || answer.recv().map_err(|e| e.to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

/// Writes an exported MIDI file to the place chosen in the save dialog.
#[tauri::command]
pub async fn midi_export_file(path: String, data: Vec<u8>) -> Result<(), String> {
    let lower = path.to_lowercase();
    if !(lower.ends_with(".mid") || lower.ends_with(".midi")) || data.len() > 16 * 1024 * 1024 {
        return Err(crate::tr!("Not a MIDI file", "Keine MIDI-Datei").into());
    }
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&path, data))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
