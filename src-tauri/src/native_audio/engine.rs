//! The native engine as the app uses it: one output stream on the chosen device, commands from
//! the interface, and the song position back to it about 30 times a second (event
//! `native-audio-time`), which the video follows. A lost device ends with `native-audio-error`;
//! the interface then goes back to the browser engine.

use super::devices::{self, AudioSettings};
use super::feed::Feed;
use super::player::{Command, Original, Player, StemSource};
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{Emitter, Manager};

struct Control {
    commands: Mutex<Vec<Command>>,
    position: AtomicU64,
    playing: AtomicBool,
    /// Seconds of output latency of the device (from its timestamps).
    device_latency: AtomicU64,
    failed: Mutex<Option<String>>,
    stems_failed: AtomicBool,
}

impl Control {
    fn send(&self, command: Command) {
        if let Ok(mut queue) = self.commands.lock() {
            queue.push(command);
        }
    }
}

pub struct Engine {
    id: u64,
    control: Arc<Control>,
    stop: mpsc::Sender<()>,
    feed: Option<Arc<Feed>>,
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(feed) = self.feed.take() {
            feed.close();
        }
    }
}

#[derive(Default)]
pub struct NativeEngineState(Mutex<Option<Engine>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// Closes only this engine, not a newer one (see `native_engine_close`).
    id: u64,
    duration: f64,
    sample_rate: u32,
    buffer_size: Option<u32>,
    device: String,
}

fn stream_error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "The audio device could not be opened: {}",
        "Das Audiogerät konnte nicht geöffnet werden: {}",
        e
    )
}

/// Runs `player` on the device in `settings`, on a thread that owns the stream until `stop`.
fn run_stream(
    settings: AudioSettings,
    original: Original,
    control: Arc<Control>,
    stop: mpsc::Receiver<()>,
    opened: mpsc::Sender<Result<Opened, String>>,
) {
    let result = (|| -> Result<(cpal::Stream, Opened), String> {
        let host = devices::host_for(settings.mode)?;
        let device = devices::output_device(&host, settings.device.as_deref())?;
        let name = device
            .description()
            .map(|d| d.name().to_string())
            .unwrap_or_default();
        let default = device.default_output_config().map_err(stream_error)?;
        let rate = settings
            .sample_rate
            .filter(|rate| {
                device
                    .supported_output_configs()
                    .map(|mut configs| {
                        configs
                            .any(|c| c.min_sample_rate() <= *rate && *rate <= c.max_sample_rate())
                    })
                    .unwrap_or(false)
            })
            .unwrap_or(default.sample_rate());
        let channels = default.channels().max(2);
        let config = cpal::StreamConfig {
            channels,
            sample_rate: rate,
            buffer_size: settings
                .buffer_size
                .map(cpal::BufferSize::Fixed)
                .unwrap_or(cpal::BufferSize::Default),
        };
        let player = Player::new(original, rate);
        let duration = player.duration();
        let output = (settings.output as usize).min(channels as usize - 2);
        let stream = match default.sample_format() {
            cpal::SampleFormat::F32 => {
                build::<f32>(&device, &config, player, control.clone(), output)
            }
            cpal::SampleFormat::I16 => {
                build::<i16>(&device, &config, player, control.clone(), output)
            }
            cpal::SampleFormat::I32 => {
                build::<i32>(&device, &config, player, control.clone(), output)
            }
            cpal::SampleFormat::U16 => {
                build::<u16>(&device, &config, player, control.clone(), output)
            }
            other => Err(stream_error(format!("sample format {other}"))),
        }?;
        stream.play().map_err(stream_error)?;
        Ok((
            stream,
            Opened {
                id: 0,
                duration,
                sample_rate: rate,
                buffer_size: settings.buffer_size,
                device: name,
            },
        ))
    })();
    match result {
        Ok((stream, info)) => {
            let _ = opened.send(Ok(info));
            let _ = stop.recv();
            drop(stream);
        }
        Err(error) => {
            let _ = opened.send(Err(error));
        }
    }
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut player: Player,
    control: Arc<Control>,
    output: usize,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    let rate = config.sample_rate as f64;
    let mut stereo = vec![0f32; 2 * 4096];
    let errors = control.clone();
    device
        .build_output_stream::<T, _, _>(
            *config,
            move |data: &mut [T], info: &cpal::OutputCallbackInfo| {
                if let Ok(mut queue) = control.commands.try_lock() {
                    for command in queue.drain(..) {
                        player.apply(command);
                    }
                }
                let frames = data.len() / channels;
                if stereo.len() < 2 * frames {
                    stereo.resize(2 * frames, 0.0);
                }
                player.render(&mut stereo[..2 * frames]);
                for (i, frame) in data.chunks_mut(channels).enumerate() {
                    for (c, sample) in frame.iter_mut().enumerate() {
                        let value = if c == output {
                            stereo[2 * i]
                        } else if c == output + 1 {
                            stereo[2 * i + 1]
                        } else {
                            0.0
                        };
                        *sample = T::from_sample(value.clamp(-1.0, 1.0));
                    }
                }
                let timestamp = info.timestamp();
                let latency = timestamp
                    .playback
                    .duration_since(timestamp.callback)
                    .as_secs_f64()
                    + frames as f64 / rate;
                control
                    .device_latency
                    .store(latency.to_bits(), Ordering::Relaxed);
                control
                    .position
                    .store(player.position().to_bits(), Ordering::Relaxed);
                control.playing.store(player.playing(), Ordering::Relaxed);
                if player.stems_failed().is_some() {
                    control.stems_failed.store(true, Ordering::Relaxed);
                }
            },
            move |error| {
                if let Ok(mut failed) = errors.failed.lock() {
                    failed.get_or_insert_with(|| stream_error(error));
                }
            },
            None,
        )
        .map_err(stream_error)
}

/// Opens the recording at `path` on the device from the audio settings.
#[tauri::command]
pub async fn native_engine_open(app: tauri::AppHandle, path: String) -> Result<Opened, String> {
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err(stream_error("not allowed"));
    }
    let settings = devices::load(&app);
    let decoded = tauri::async_runtime::spawn_blocking(move || {
        super::decode::decode_file(&PathBuf::from(path))
    })
    .await
    .map_err(|e| e.to_string())??;
    let original = Original {
        rate: decoded.rate,
        data: Arc::new(decoded.data),
    };
    let control = Arc::new(Control {
        commands: Mutex::new(Vec::new()),
        position: AtomicU64::new(0f64.to_bits()),
        playing: AtomicBool::new(false),
        device_latency: AtomicU64::new(0f64.to_bits()),
        failed: Mutex::new(None),
        stems_failed: AtomicBool::new(false),
    });
    let (stop_tx, stop_rx) = mpsc::channel();
    let (opened_tx, opened_rx) = mpsc::channel();
    let stream_control = control.clone();
    thread::Builder::new()
        .name("loopstudio-audio".into())
        .spawn(move || run_stream(settings, original, stream_control, stop_rx, opened_tx))
        .map_err(|e| e.to_string())?;
    let mut info = tauri::async_runtime::spawn_blocking(move || {
        opened_rx
            .recv_timeout(Duration::from_secs(10))
            .unwrap_or_else(|_| Err(stream_error("timeout")))
    })
    .await
    .map_err(|e| e.to_string())??;
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    info.id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let state = app.state::<NativeEngineState>();
    *state.0.lock().map_err(|e| e.to_string())? = Some(Engine {
        id: info.id,
        control: control.clone(),
        stop: stop_tx,
        feed: None,
    });
    // The position for the interface, until the engine is closed.
    let weak = Arc::downgrade(&control);
    let events = app.clone();
    thread::spawn(move || {
        let mut reported_stems = false;
        while let Some(control) = weak.upgrade() {
            let position = f64::from_bits(control.position.load(Ordering::Relaxed));
            let latency = f64::from_bits(control.device_latency.load(Ordering::Relaxed));
            let playing = control.playing.load(Ordering::Relaxed);
            let _ = events.emit(
                "native-audio-time",
                serde_json::json!({"time": position, "playing": playing, "latency": latency}),
            );
            if let Some(error) = control.failed.lock().ok().and_then(|f| f.clone()) {
                let _ = events.emit("native-audio-error", serde_json::json!({"message": error}));
                break;
            }
            if !reported_stems && control.stems_failed.load(Ordering::Relaxed) {
                reported_stems = true;
                let _ = events.emit("native-audio-stems-error", serde_json::json!({}));
            }
            drop(control);
            thread::sleep(Duration::from_millis(33));
        }
    });
    Ok(info)
}

/// Closes the engine `id` (none: whichever is open). An older engine's late close leaves a newer
/// one running.
#[tauri::command]
pub fn native_engine_close(state: tauri::State<'_, NativeEngineState>, id: Option<u64>) {
    if let Ok(mut engine) = state.0.lock() {
        if id.is_none() || engine.as_ref().map(|e| e.id) == id {
            engine.take();
        }
    }
}

/// Commands from the interface, as the browser engine's methods.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineCommand {
    Play {
        from: f64,
    },
    Pause,
    Seek {
        time: f64,
    },
    Rate {
        rate: f64,
    },
    Semitones {
        semitones: f64,
    },
    Loop {
        start: Option<f64>,
        end: Option<f64>,
    },
    Volume {
        volume: f32,
    },
    StemGains {
        gains: Vec<f32>,
    },
}

#[tauri::command]
pub fn native_engine_command(
    state: tauri::State<'_, NativeEngineState>,
    command: EngineCommand,
) -> Result<(), String> {
    let engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_ref().ok_or("no engine")?;
    engine.control.send(match command {
        EngineCommand::Play { from } => Command::Play(from),
        EngineCommand::Pause => Command::Pause,
        EngineCommand::Seek { time } => Command::Seek(time),
        EngineCommand::Rate { rate } => Command::Rate(rate),
        EngineCommand::Semitones { semitones } => Command::Semitones(semitones),
        EngineCommand::Loop { start, end } => Command::Loop(start.zip(end)),
        EngineCommand::Volume { volume } => Command::Volume(volume),
        EngineCommand::StemGains { gains } => Command::StemGains(gains),
    });
    Ok(())
}

/// Plays the separated tracks alongside (none: stops them). `origin`: song time of their first
/// frame.
#[tauri::command]
pub fn native_engine_stems(
    app: tauri::AppHandle,
    state: tauri::State<'_, NativeEngineState>,
    paths: Option<Vec<String>>,
    origin: f64,
) -> Result<(), String> {
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    if let Some(old) = engine.feed.take() {
        old.close();
    }
    let Some(paths) = paths.filter(|p| !p.is_empty() && p.len() <= 8) else {
        engine.control.send(Command::Stems(None));
        return Ok(());
    };
    let scope = app.asset_protocol_scope();
    let paths: Vec<PathBuf> = paths
        .into_iter()
        .map(|path| {
            if scope.is_allowed(&path) {
                Ok(PathBuf::from(path))
            } else {
                Err(stream_error("not allowed"))
            }
        })
        .collect::<Result<_, _>>()?;
    let feed = Feed::start(paths);
    let source: Arc<dyn StemSource> = feed.clone();
    engine.control.send(Command::Stems(Some((source, origin))));
    engine.feed = Some(feed);
    Ok(())
}
