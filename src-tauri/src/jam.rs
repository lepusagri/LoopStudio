//! Jam sessions: playing together over the network, compatible with JackTrip.
//!
//! The network side is a plugin, the program `loopstudio-jam` (`native-jam/`). It runs only
//! while a session runs, so without one nothing of it takes memory. Audio goes between it and
//! the native engine through two rings in a shared file (`shared/jam_ring.rs`); the engine
//! sends what it plays (the monitored inputs, or the whole mix) and mixes in what comes back.
//!
//! The program writes its state as JSON lines; they reach the interface as `jam-status`
//! events, with the engine's side of the buffer added.

use crate::jam_ring::{Direction, Region};
use crate::native_audio::{engine, JamLink, JamStats, PlayerCommand};
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{atomic::Ordering, mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

/// One second of audio per direction.
const RING_SECONDS: u32 = 1;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JamOptions {
    /// Wait for the other side (`server`) or call it (`client`).
    pub role: Role,
    /// The other side, for `client`: a name or address, optionally with `:port`.
    #[serde(default)]
    pub host: Option<String>,
    /// The other side's port (client) or ours (server). JackTrip's default: 4464.
    #[serde(default)]
    pub port: Option<u16>,
    /// Frames per packet; both sides must agree. JackTrip's default: 128.
    #[serde(default)]
    pub frames: Option<u16>,
    /// 16 (JackTrip's default) or 32 bits per sample.
    #[serde(default)]
    pub bits: Option<u8>,
    /// Milliseconds of network audio to keep waiting (the jitter buffer).
    #[serde(default)]
    pub buffer_ms: Option<f64>,
    /// Send the song with the playing (a lesson) or only the playing (a rehearsal).
    #[serde(default)]
    pub send_song: bool,
    /// Level of the others, 1 = as they come.
    #[serde(default)]
    pub gain: Option<f32>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Server,
    Client,
}

struct Session {
    id: u64,
    child: Child,
    stdin: Option<ChildStdin>,
    region: Arc<Region>,
    path: PathBuf,
    stats: Arc<JamStats>,
    options: JamOptions,
}

#[derive(Default)]
pub struct JamState(Mutex<Option<Session>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JamStarted {
    id: u64,
    rate: u32,
    local_port: u16,
}

fn program() -> Option<PathBuf> {
    let name = crate::platform_paths::binary("loopstudio-jam");
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    std::env::var_os("LOOPSTUDIO_JAM")
        .map(PathBuf::from)
        .into_iter()
        .chain(
            beside
                .iter()
                .flat_map(|dir| [dir.join("LoopStudio-jam").join(&name), dir.join(&name)]),
        )
        .chain(crate::platform_paths::installed("LoopStudio-jam").map(|dir| dir.join(&name)))
        .chain(
            crate::dev_paths::build_outputs("LoopStudio-jam")
                .into_iter()
                .map(|dir| dir.join(&name)),
        )
        .chain(["release", "debug"].iter().flat_map(|profile| {
            [
                manifest.join("target").join(profile).join(&name),
                manifest
                    .join("../native-jam/target")
                    .join(profile)
                    .join(&name),
            ]
        }))
        .find(|path| path.is_file())
}

/// Whether the plugin is installed, and whether a session runs.
#[tauri::command]
pub fn jam_available(state: tauri::State<'_, JamState>) -> serde_json::Value {
    let running = state.0.lock().ok().and_then(|s| s.as_ref().map(|s| s.id));
    serde_json::json!({ "installed": program().is_some(), "session": running })
}

/// Milliseconds of network audio to keep, as frames at `rate`.
fn buffer_frames(options: &JamOptions, rate: u32) -> usize {
    let ms = options.buffer_ms.unwrap_or(8.0).clamp(1.0, 200.0);
    (ms / 1000.0 * rate as f64).round() as usize
}

/// The player's settings for `options`.
fn settings(options: &JamOptions, rate: u32) -> [PlayerCommand; 3] {
    [
        PlayerCommand::JamSendSong(options.send_song),
        PlayerCommand::JamGain(options.gain.unwrap_or(1.0)),
        PlayerCommand::JamBuffer(buffer_frames(options, rate)),
    ]
}

fn link(region: &Arc<Region>, stats: &Arc<JamStats>) -> JamLink {
    JamLink {
        send: region.ring(Direction::ToNet),
        receive: region.ring(Direction::FromNet),
        stats: stats.clone(),
    }
}

/// What the program's first line says: ready (with the port it listens on) or why not.
fn first_line(line: &str) -> Result<u16, String> {
    let value: serde_json::Value =
        serde_json::from_str(line).map_err(|_| format!("loopstudio-jam: {line}"))?;
    match value["type"].as_str() {
        Some("ready") => Ok(value["localPort"].as_u64().unwrap_or(0) as u16),
        Some("error") => Err(message(value["message"].as_str().unwrap_or(""))),
        _ => Err(format!("loopstudio-jam: {line}")),
    }
}

/// The program's short problem codes as sentences.
fn message(code: &str) -> String {
    let (kind, rest) = code.split_once(':').unwrap_or((code, ""));
    match kind {
        "port" => crate::trf!(
            "The network port is in use or not allowed ({}).",
            "Der Netzwerk-Port ist belegt oder nicht erlaubt ({}).",
            rest
        ),
        "host" => crate::trf!(
            "The other computer was not found: {}",
            "Der andere Rechner wurde nicht gefunden: {}",
            rest
        ),
        "rate" => {
            let (theirs, ours) = rest.split_once(':').unwrap_or((rest, ""));
            if ours.is_empty() {
                crate::trf!(
                    "The audio device runs at {}, which JackTrip does not support. Choose 44100 or 48000 Hz.",
                    "Das Audiogerät läuft mit {}, das unterstützt JackTrip nicht. Bitte 44100 oder 48000 Hz wählen.",
                    theirs
                )
            } else {
                crate::trf!(
                    "The other side sends at {} but this device runs at {}. Both must use the same sample rate.",
                    "Die Gegenseite sendet mit {}, dieses Gerät läuft mit {}. Beide müssen dieselbe Abtastrate nutzen.",
                    theirs,
                    ours
                )
            }
        }
        "bits" => crate::trf!(
            "The other side sends {} bits per sample; please use 16 or 32.",
            "Die Gegenseite sendet {} Bit pro Sample; bitte 16 oder 32 einstellen.",
            rest
        ),
        _ => code.to_string(),
    }
}

/// Starts a session on the open native engine.
#[tauri::command]
pub async fn jam_start(app: tauri::AppHandle, options: JamOptions) -> Result<JamStarted, String> {
    let program = program().ok_or(crate::tr!(
        "The jam plugin (loopstudio-jam) is not installed.",
        "Das Jam-Plugin (loopstudio-jam) ist nicht installiert."
    ))?;
    let rate = engine::sample_rate(&app).ok_or(crate::tr!(
        "Jam sessions need the native audio engine: choose Native or ASIO in the audio settings and open a song.",
        "Jam-Sessions brauchen die native Audio-Engine: in den Audio-Einstellungen Nativ oder ASIO wählen und einen Song öffnen."
    ))?;
    if options.role == Role::Client && options.host.as_deref().is_none_or(|h| h.trim().is_empty()) {
        return Err(crate::tr!(
            "Enter the other computer's address.",
            "Bitte die Adresse des anderen Rechners eingeben."
        )
        .into());
    }
    jam_stop(app.clone()).await?;
    static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir();
    remove_leftovers(&dir);
    let path = dir.join(format!("loopstudio-jam-{}-{id}.shm", std::process::id()));
    let region = Region::create(&path, rate, 2, 2, RING_SECONDS * rate)
        .map_err(|e| format!("loopstudio-jam: {e}"))?;

    let mut command = Command::new(&program);
    command.arg("--shm").arg(&path);
    match options.role {
        Role::Server => command.arg("--server"),
        Role::Client => command
            .arg("--client")
            .arg(options.host.as_deref().unwrap_or("").trim()),
    };
    if let Some(port) = options.port {
        command.arg("--port").arg(port.to_string());
    }
    command
        .arg("--frames")
        .arg(options.frames.unwrap_or(128).to_string())
        .arg("--bits")
        .arg(options.bits.unwrap_or(16).to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .spawn()
        .map_err(|e| format!("loopstudio-jam: {e}"))?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().ok_or("loopstudio-jam: no output")?;

    // The first line says whether it runs; the rest are status lines for the interface.
    let stats = Arc::new(JamStats::default());
    let (first_tx, first_rx) = mpsc::channel();
    {
        let app = app.clone();
        let stats = stats.clone();
        thread::Builder::new()
            .name("jam-status".into())
            .spawn(move || read_status(app, id, rate, stdout, stats, first_tx))
            .map_err(|e| e.to_string())?;
    }
    let first = tauri::async_runtime::spawn_blocking(move || {
        first_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap_or_else(|_| Err("loopstudio-jam: no answer".into()))
    })
    .await
    .map_err(|e| e.to_string())?;
    let local_port = match first {
        Ok(port) => port,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            drop(region);
            let _ = std::fs::remove_file(&path);
            return Err(error);
        }
    };

    if let Err(error) = engine::attach_jam(&app, Some((link(&region, &stats), region.clone()))) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    for setting in settings(&options, rate) {
        engine::jam_command(&app, setting);
    }
    let state = app.state::<JamState>();
    *state.0.lock().map_err(|e| e.to_string())? = Some(Session {
        id,
        child,
        stdin,
        region,
        path,
        stats,
        options,
    });
    Ok(JamStarted {
        id,
        rate,
        local_port,
    })
}

/// Forwards the program's lines as `jam-status` events until it ends.
fn read_status(
    app: tauri::AppHandle,
    id: u64,
    rate: u32,
    stdout: std::process::ChildStdout,
    stats: Arc<JamStats>,
    first: mpsc::Sender<Result<u16, String>>,
) {
    let mut first = Some(first);
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        if let Some(first) = first.take() {
            let _ = first.send(first_line(&line));
            continue;
        }
        let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if let Some(problem) = value["problem"].as_str().map(message) {
            value["problem"] = problem.into();
        }
        value["id"] = id.into();
        value["bufferedMs"] =
            (stats.buffered.load(Ordering::Relaxed) as f64 * 1000.0 / rate as f64).into();
        value["underruns"] = stats.underruns.load(Ordering::Relaxed).into();
        value["skips"] = stats.skips.load(Ordering::Relaxed).into();
        let _ = app.emit("jam-status", value);
    }
    if let Some(first) = first {
        let _ = first.send(Err("loopstudio-jam: ended".into()));
    }
    let _ = app.emit(
        "jam-status",
        serde_json::json!({ "type": "ended", "id": id }),
    );
    // Ended on its own (not through jam_stop): clean up.
    let state = app.state::<JamState>();
    let ended = {
        let Ok(mut session) = state.0.lock() else {
            return;
        };
        if session.as_ref().map(|s| s.id) != Some(id) {
            return;
        }
        session.take()
    };
    if let Some(session) = ended {
        finish(&app, session);
    }
}

/// Files of sessions that did not end cleanly (still mapped elsewhere on Windows at the time).
fn remove_leftovers(dir: &Path) {
    let own = format!("loopstudio-jam-{}-", std::process::id());
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("loopstudio-jam-") && name.ends_with(".shm") && !name.starts_with(&own)
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Detaches the engine, ends the program and removes the shared file.
fn finish(app: &tauri::AppHandle, mut session: Session) {
    let _ = engine::attach_jam(app, None);
    if let Some(mut stdin) = session.stdin.take() {
        let _ = writeln!(stdin, "stop");
    }
    let deadline = Instant::now() + Duration::from_millis(1500);
    loop {
        match session.child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = session.child.kill();
                let _ = session.child.wait();
                break;
            }
        }
    }
    drop(session.region);
    // On Windows the engine may still map it until its next link or song; then
    // `remove_leftovers` takes it at the next start.
    let _ = std::fs::remove_file(&session.path);
}

/// Ends the session, if one runs.
#[tauri::command]
pub async fn jam_stop(app: tauri::AppHandle) -> Result<(), String> {
    let session = {
        let state = app.state::<JamState>();
        let mut session = state.0.lock().map_err(|e| e.to_string())?;
        session.take()
    };
    if let Some(session) = session {
        let events = app.clone();
        tauri::async_runtime::spawn_blocking(move || finish(&events, session))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Changes what is sent, the others' level or the buffer while the session runs.
#[tauri::command]
pub fn jam_settings(
    app: tauri::AppHandle,
    send_song: Option<bool>,
    gain: Option<f32>,
    buffer_ms: Option<f64>,
) -> Result<(), String> {
    let state = app.state::<JamState>();
    let mut session = state.0.lock().map_err(|e| e.to_string())?;
    let session = session.as_mut().ok_or("no jam session")?;
    if let Some(send_song) = send_song {
        session.options.send_song = send_song;
    }
    if let Some(gain) = gain {
        session.options.gain = Some(gain);
    }
    if let Some(buffer_ms) = buffer_ms {
        session.options.buffer_ms = Some(buffer_ms);
    }
    for setting in settings(&session.options, session.region.rate) {
        engine::jam_command(&app, setting);
    }
    Ok(())
}

/// A new song opened a new engine: the session goes on there, if the rate is the same.
pub fn engine_opened(app: &tauri::AppHandle) {
    let state = app.state::<JamState>();
    let Ok(mut guard) = state.0.lock() else {
        return;
    };
    let Some(session) = guard.as_ref() else {
        return;
    };
    let rate = session.region.rate;
    if engine::sample_rate(app) == Some(rate) {
        let _ = engine::attach_jam(
            app,
            Some((
                link(&session.region, &session.stats),
                session.region.clone(),
            )),
        );
        for setting in settings(&session.options, rate) {
            engine::jam_command(app, setting);
        }
        return;
    }
    // Another rate: the other side would hear it at the wrong pitch.
    let Some(session) = guard.take() else {
        return;
    };
    drop(guard);
    let _ = app.emit(
        "jam-status",
        serde_json::json!({
            "type": "error",
            "id": session.id,
            "message": crate::tr!(
                "The jam ended: the new song opened the audio device at another sample rate.",
                "Die Jam-Session wurde beendet: Der neue Song hat das Audiogerät mit einer anderen Abtastrate geöffnet."
            ),
        }),
    );
    let events = app.clone();
    thread::spawn(move || finish(&events, session));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_programs_answers_and_problems() {
        assert_eq!(
            first_line(r#"{"type":"ready","localPort":4464,"rate":48000}"#),
            Ok(4464)
        );
        assert!(
            first_line(r#"{"type":"error","message":"port:4464: in use"}"#)
                .unwrap_err()
                .contains("4464")
        );
        assert!(first_line("garbage").is_err());
        let rate = message("rate:44100 Hz:48000 Hz");
        assert!(
            rate.contains("44100 Hz") && rate.contains("48000 Hz"),
            "{rate}"
        );
        assert_eq!(message("something else"), "something else");
    }

    #[test]
    fn buffer_in_frames() {
        let mut options: JamOptions =
            serde_json::from_str(r#"{"role":"client","host":"10.0.0.2"}"#).unwrap();
        assert_eq!(buffer_frames(&options, 48000), 384);
        options.buffer_ms = Some(1000.0);
        assert_eq!(buffer_frames(&options, 48000), 9600);
    }
}
