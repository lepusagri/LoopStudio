//! The native engine as the app uses it: one output stream on the chosen device, commands from
//! the interface, and the song position back to it about 30 times a second (event
//! `native-audio-time`), which the video follows. A lost device ends with `native-audio-error`;
//! the interface then goes back to the browser engine.

use super::devices::{self, AudioSettings};
use super::feed::Feed;
use super::fx::{Chain, ChainSpec};
use super::player::{Command, JamLink, MonitorFeed, Original, Player, StemSource, TakeSound};
use super::recorder::{self, Anchor, MonitorTap, Recorder, Timeline};
#[cfg_attr(target_os = "android", allow(unused_imports))]
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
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
    /// Clicks left in a running count-in.
    count_in: AtomicU32,
    /// Whether the chosen take can be heard (played at the current tempo and pitch).
    take_audible: AtomicBool,
    /// The device refused the low-latency path (Android AAudio), so latency stays high.
    no_low_latency: AtomicBool,
    timeline: Arc<Timeline>,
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
    settings: AudioSettings,
    output_device: Option<cpal::Device>,
    sample_rate: u32,
    recorder: Option<Recorder>,
    /// The input stream while only monitoring; a recording monitors through its own.
    monitor_input: Option<Recorder>,
    /// The inputs heard through their chains (at most two: guitar and vocals).
    monitoring: Vec<u16>,
    /// The inputs of the take's tracks, in order.
    take_inputs: Vec<u16>,
    /// A jam session's shared file, held here so that it is never unmapped on the audio
    /// thread.
    jam_region: Option<Arc<crate::jam_ring::Region>>,
}

/// The effect chain for one input (guitar, vocals), as the interface sends it.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputChain {
    pub input: u16,
    pub chain: ChainSpec,
}

/// The chains by input, for every engine opened from now on.
static FX: Mutex<Vec<InputChain>> = Mutex::new(Vec::new());

impl Engine {
    /// Chains for the take's tracks at the device's rate; none where the input has no chain or
    /// every link is off, so that such a track costs nothing.
    fn take_chains(&self) -> Result<Vec<Option<Chain>>, String> {
        self.chains_for(&self.take_inputs)
    }

    /// Chains for `inputs` (each its own, with its own state), in that order.
    fn chains_for(&self, inputs: &[u16]) -> Result<Vec<Option<Chain>>, String> {
        let fx = FX.lock().map_err(|e| e.to_string())?;
        inputs
            .iter()
            .map(|input| {
                let Some(entry) = fx.iter().find(|c| c.input == *input) else {
                    return Ok(None);
                };
                let chain = Chain::build(&entry.chain, self.sample_rate)?;
                let neutral_level = entry.chain.level_db == 0.0;
                Ok((!chain.is_empty() || !neutral_level).then_some(chain))
            })
            .collect()
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.recorder.take();
        self.monitor_input.take();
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
    /// The device opened. With ASIO the input must use this one: only one driver can be loaded,
    /// and while it is, cpal cannot list or find any other.
    #[serde(skip)]
    output_device: Option<cpal::Device>,
}

/// Android: what AAudio gave the streams (modes, burst, buffer, glitches); elsewhere null.
fn aaudio_diagnostics() -> serde_json::Value {
    #[cfg(target_os = "android")]
    return super::android_duplex::diagnostics();
    #[cfg(not(target_os = "android"))]
    serde_json::Value::Null
}

fn stream_error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "The audio device could not be opened: {}",
        "Das Audiogerät konnte nicht geöffnet werden: {}",
        e
    )
}

/// The open output, held until dropped.
#[allow(dead_code)]
enum OutputStream {
    Cpal(cpal::Stream),
    #[cfg(target_os = "android")]
    Duplex(super::android_duplex::Output),
}

/// Android: the output on AAudio's low-latency path, whose callback also reads the input (see
/// `android_duplex`).
#[cfg(target_os = "android")]
fn open_duplex(
    settings: &AudioSettings,
    original: Original,
    control: &Arc<Control>,
) -> Result<(OutputStream, Opened), String> {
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
                    configs.any(|c| c.min_sample_rate() <= *rate && *rate <= c.max_sample_rate())
                })
                .unwrap_or(false)
        })
        .unwrap_or(default.sample_rate());
    let channels = default.channels().max(2);
    let device_id = device
        .id()
        .ok()
        .and_then(|id| id.id().parse::<i32>().ok())
        .filter(|&id| id >= 0);
    let player = Player::new(original, rate);
    let duration = player.duration();
    let output = (settings.output as usize).min(channels as usize - 2);
    let mut renderer = Renderer::new(player, control.clone(), output);
    let errors = control.clone();
    let (stream, info) = super::android_duplex::open_output(
        device_id,
        rate,
        channels,
        settings.buffer_size,
        Box::new(move |out: &mut [f32], frames: usize, latency: f64| {
            let channels = out.len() / frames.max(1);
            renderer.render(
                frames,
                latency,
                |i, c, value| out[i * channels + c] = value,
                channels,
            );
        }),
        Box::new(move |error: String| {
            if let Ok(mut failed) = errors.failed.lock() {
                failed.get_or_insert_with(|| stream_error(error));
            }
        }),
    )
    .map_err(stream_error)?;
    if info.rate != rate {
        return Err(stream_error(format!(
            "{} Hz instead of {} Hz",
            info.rate, rate
        )));
    }
    Ok((
        OutputStream::Duplex(stream),
        Opened {
            id: 0,
            duration,
            sample_rate: rate,
            buffer_size: settings.buffer_size,
            device: name,
            output_device: None,
        },
    ))
}

/// Runs `player` on the device in `settings`, on a thread that owns the stream until `stop`.
fn run_stream(
    settings: AudioSettings,
    original: Original,
    control: Arc<Control>,
    stop: mpsc::Receiver<()>,
    opened: mpsc::Sender<Result<Opened, String>>,
) {
    #[cfg(target_os = "android")]
    let result = open_duplex(&settings, original, &control);
    #[cfg(not(target_os = "android"))]
    let result = (|| -> Result<(OutputStream, Opened), String> {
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
            OutputStream::Cpal(stream),
            Opened {
                id: 0,
                duration,
                sample_rate: rate,
                buffer_size: settings.buffer_size,
                device: name,
                output_device: Some(device.clone()),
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

/// One output block: the interface's commands, the player's stereo mix on the chosen pair of
/// channels, and the position and timeline for the interface and the recorder.
struct Renderer {
    player: Player,
    control: Arc<Control>,
    output: usize,
    stereo: Vec<f32>,
}

impl Renderer {
    fn new(player: Player, control: Arc<Control>, output: usize) -> Self {
        Self {
            player,
            control,
            output,
            stereo: vec![0f32; 2 * 4096],
        }
    }

    /// Renders `frames` frames of `channels` channels through `write(frame, channel, value)`;
    /// `latency`: seconds until the block's first frame is heard.
    fn render(
        &mut self,
        frames: usize,
        latency: f64,
        mut write: impl FnMut(usize, usize, f32),
        channels: usize,
    ) {
        let player = &mut self.player;
        let control = &self.control;
        if let Ok(mut queue) = control.commands.try_lock() {
            for command in queue.drain(..) {
                player.apply(command);
            }
        }
        if self.stereo.len() < 2 * frames {
            self.stereo.resize(2 * frames, 0.0);
        }
        let stereo = &mut self.stereo[..2 * frames];
        player.render(stereo);
        let output = self.output;
        for i in 0..frames {
            for c in 0..channels {
                let value = if c == output {
                    stereo[2 * i]
                } else if c == output + 1 {
                    stereo[2 * i + 1]
                } else {
                    0.0
                };
                write(i, c, value.clamp(-1.0, 1.0));
            }
        }
        control
            .device_latency
            .store(latency.to_bits(), Ordering::Relaxed);
        control
            .position
            .store(player.position().to_bits(), Ordering::Relaxed);
        control.playing.store(player.playing(), Ordering::Relaxed);
        control
            .count_in
            .store(player.count_in_left(), Ordering::Relaxed);
        control
            .take_audible
            .store(player.take_audible(), Ordering::Relaxed);
        // When the next block's first frame is heard, and the song time there.
        control.timeline.push(Anchor {
            t: recorder::clock() + latency,
            pos: player.position(),
            rate: player.rate(),
            playing: player.playing(),
            loop_range: player.loop_range(),
            semitones: player.semitones(),
        });
        if player.stems_failed().is_some() {
            control.stems_failed.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg_attr(target_os = "android", allow(dead_code))]
fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    player: Player,
    control: Arc<Control>,
    output: usize,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    let rate = config.sample_rate as f64;
    let mut renderer = Renderer::new(player, control.clone(), output);
    let errors = control;
    device
        .build_output_stream::<T, _, _>(
            *config,
            move |data: &mut [T], info: &cpal::OutputCallbackInfo| {
                let frames = data.len() / channels;
                let timestamp = info.timestamp();
                let latency = timestamp
                    .playback
                    .duration_since(timestamp.callback)
                    .as_secs_f64()
                    + frames as f64 / rate;
                renderer.render(
                    frames,
                    latency,
                    |i, c, value| {
                        data[i * channels + c] = T::from_sample(value);
                    },
                    channels,
                );
            },
            move |error: cpal::Error| {
                // Android: no low-latency path for this device. The stream still plays.
                if error.kind() == cpal::ErrorKind::RealtimeDenied {
                    errors.no_low_latency.store(true, Ordering::Relaxed);
                    return;
                }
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
    let stream_settings = settings.clone();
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
        count_in: AtomicU32::new(0),
        take_audible: AtomicBool::new(false),
        no_low_latency: AtomicBool::new(false),
        timeline: Arc::new(Timeline::default()),
    });
    let (stop_tx, stop_rx) = mpsc::channel();
    let (opened_tx, opened_rx) = mpsc::channel();
    let stream_control = control.clone();
    thread::Builder::new()
        .name("loopstudio-audio".into())
        .spawn(move || {
            run_stream(
                stream_settings,
                original,
                stream_control,
                stop_rx,
                opened_tx,
            )
        })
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
        settings,
        output_device: info.output_device.take(),
        sample_rate: info.sample_rate,
        recorder: None,
        monitor_input: None,
        monitoring: Vec::new(),
        take_inputs: Vec::new(),
        jam_region: None,
    });
    // A running jam goes on with the new song.
    crate::jam::engine_opened(&app);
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
                serde_json::json!({
                    "time": position,
                    "playing": playing,
                    "latency": latency,
                    "countIn": control.count_in.load(Ordering::Relaxed),
                    "takeAudible": control.take_audible.load(Ordering::Relaxed),
                    "noLowLatency": control.no_low_latency.load(Ordering::Relaxed),
                    "aaudio": aaudio_diagnostics(),
                }),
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
    /// Clicks (seconds from now, accented), then plays from `from` at `play_at` seconds.
    #[serde(rename_all = "camelCase")]
    CountIn {
        from: f64,
        clicks: Vec<(f64, bool)>,
        play_at: f64,
    },
    TakeGains {
        gains: Vec<f32>,
    },
    SongMuted {
        muted: bool,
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
        EngineCommand::CountIn {
            from,
            clicks,
            play_at,
        } => Command::CountIn {
            from,
            clicks: clicks.into_iter().take(64).collect(),
            play_at: play_at.clamp(0.0, 60.0),
        },
        EngineCommand::TakeGains { gains } => Command::TakeGains(gains),
        EngineCommand::SongMuted { muted } => Command::SongMuted(muted),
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

/// Starts recording the inputs from the audio settings into the project's takes.
#[tauri::command]
pub async fn native_record_start(
    app: tauri::AppHandle,
    project: String,
) -> Result<recorder::Recording, String> {
    let root = super::takes::project_root(&project)?;
    let (settings, rate, timeline, output_device, monitoring) = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let engine = engine.as_mut().ok_or("no engine")?;
        engine.recorder.take();
        // Only one input stream at a time (with ASIO one driver): the recording's own stream
        // takes over monitoring.
        engine.monitor_input.take();
        engine.control.send(Command::Monitor(None));
        (
            input_settings(&app, engine),
            engine.sample_rate,
            engine.control.timeline.clone(),
            engine.output_device.clone(),
            engine.monitoring.clone(),
        )
    };
    let (tap, feed) = monitor_tap(&monitoring, rate).unzip();
    let events = app.clone();
    let started = tauri::async_runtime::spawn_blocking(move || {
        recorder::start(
            events,
            settings,
            output_device,
            rate,
            Some(root),
            timeline,
            tap,
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    let (recorder, recording) = match started {
        Ok(started) => started,
        Err(error) => {
            let _ = restart_monitor(&app).await;
            return Err(error);
        }
    };
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    engine.recorder = Some(recorder);
    if let Some(feed) = feed {
        engine.control.send(Command::Monitor(Some(feed)));
        let chains = engine.chains_for(&monitoring).unwrap_or_default();
        engine.control.send(Command::MonitorFx(chains));
    }
    Ok(recording)
}

/// The audio settings for opening the input: inputs and names as saved now, the device and
/// mode of the open engine.
fn input_settings(app: &tauri::AppHandle, engine: &Engine) -> AudioSettings {
    let mut settings = devices::load(app);
    settings.mode = engine.settings.mode;
    settings.device = engine.settings.device.clone();
    settings
}

/// A ring for the monitored `inputs` (half a second of room) and its two ends.
fn monitor_tap(inputs: &[u16], rate: u32) -> Option<(MonitorTap, MonitorFeed)> {
    if inputs.is_empty() {
        return None;
    }
    let (producer, consumer) = rtrb::RingBuffer::new(inputs.len() * (rate as usize / 2).max(4096));
    Some((
        MonitorTap {
            inputs: inputs.to_vec(),
            producer,
        },
        MonitorFeed {
            consumer,
            channels: inputs.len(),
        },
    ))
}

/// Opens the input for monitoring alone, as the engine's `monitoring` says (nothing while a
/// recording runs: it monitors itself).
async fn restart_monitor(app: &tauri::AppHandle) -> Result<(), String> {
    let (settings, rate, timeline, output_device, inputs) = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let Some(engine) = engine.as_mut() else {
            return Ok(());
        };
        if engine.recorder.is_some() {
            return Ok(());
        }
        engine.monitor_input.take();
        engine.control.send(Command::Monitor(None));
        if engine.monitoring.is_empty() {
            return Ok(());
        }
        (
            input_settings(app, engine),
            engine.sample_rate,
            engine.control.timeline.clone(),
            engine.output_device.clone(),
            engine.monitoring.clone(),
        )
    };
    let Some((tap, feed)) = monitor_tap(&inputs, rate) else {
        return Ok(());
    };
    let events = app.clone();
    let (input, _) = tauri::async_runtime::spawn_blocking(move || {
        recorder::start(
            events,
            settings,
            output_device,
            rate,
            None,
            timeline,
            Some(tap),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let Some(engine) = engine.as_mut() else {
        return Ok(());
    };
    // Changed meanwhile: a recording started, or other inputs were chosen (and opened).
    if engine.recorder.is_some() || engine.monitoring != inputs || engine.monitor_input.is_some() {
        return Ok(());
    }
    let chains = engine.chains_for(&inputs);
    engine.monitor_input = Some(input);
    engine.control.send(Command::Monitor(Some(feed)));
    match chains {
        Ok(chains) => {
            engine.control.send(Command::MonitorFx(chains));
            Ok(())
        }
        // Heard dry; the message says why (e.g. an amp model at another rate).
        Err(error) => {
            engine.control.send(Command::MonitorFx(Vec::new()));
            Err(error)
        }
    }
}

/// Hears `inputs` (device channels, 0 = input 1) live through their chains; empty: stops.
/// While recording, the change applies when the recording stops.
#[tauri::command]
pub async fn native_monitor(app: tauri::AppHandle, inputs: Vec<u16>) -> Result<(), String> {
    {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let engine = engine.as_mut().ok_or("no engine")?;
        let mut chosen: Vec<u16> = Vec::new();
        for input in inputs {
            if !chosen.contains(&input) && chosen.len() < 2 && input < 64 {
                chosen.push(input);
            }
        }
        if chosen == engine.monitoring && (engine.monitor_input.is_some() || chosen.is_empty()) {
            return Ok(());
        }
        engine.monitoring = chosen;
    }
    restart_monitor(&app).await
}

/// Stops recording; the last take is saved before the answer.
#[tauri::command]
pub async fn native_record_stop(app: tauri::AppHandle) -> Result<(), String> {
    let recorder = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        engine.as_mut().and_then(|e| e.recorder.take())
    };
    tauri::async_runtime::spawn_blocking(move || drop(recorder))
        .await
        .map_err(|e| e.to_string())?;
    // Monitoring goes on through an input of its own.
    restart_monitor(&app).await
}

/// Hears take `id` of `project` along (none: no take).
#[tauri::command]
pub async fn native_engine_take(
    app: tauri::AppHandle,
    project: Option<String>,
    id: Option<String>,
) -> Result<(), String> {
    let (sound, inputs) = match project.zip(id) {
        Some((project, id)) => {
            let (sound, inputs) = tauri::async_runtime::spawn_blocking(
                move || -> Result<(TakeSound, Vec<u16>), String> {
                    let (take, files) = super::takes::take_files(&project, &id)?;
                    let mut tracks = Vec::new();
                    let mut rate = take.sample_rate;
                    for file in files {
                        let decoded = super::decode::decode_file(&file)?;
                        rate = decoded.rate;
                        tracks.push(Arc::new(decoded.data.iter().step_by(2).copied().collect()));
                    }
                    let inputs = take.tracks.iter().map(|t| t.input).collect();
                    Ok((
                        TakeSound::new(take.start, take.tempo, take.semitones, rate, tracks),
                        inputs,
                    ))
                },
            )
            .await
            .map_err(|e| e.to_string())??;
            (Some(sound), inputs)
        }
        None => (None, Vec::new()),
    };
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    engine.take_inputs = inputs;
    let chains = engine.take_chains();
    engine.control.send(Command::Take(sound));
    match chains {
        Ok(chains) => {
            engine.control.send(Command::TakeFx(chains));
            Ok(())
        }
        Err(error) => {
            engine.control.send(Command::TakeFx(Vec::new()));
            Err(error)
        }
    }
}

/// Sets the effect chains by input. A take's tracks run through the chain of their input; the
/// chains also hold for the songs opened later. Works without an open engine too.
#[tauri::command]
pub fn native_engine_fx(
    state: tauri::State<'_, NativeEngineState>,
    chains: Vec<InputChain>,
) -> Result<(), String> {
    *FX.lock().map_err(|e| e.to_string())? = chains;
    let engine = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(engine) = engine.as_ref() {
        let built = engine.take_chains()?;
        engine.control.send(Command::TakeFx(built));
        if !engine.monitoring.is_empty() {
            let built = engine.chains_for(&engine.monitoring)?;
            engine.control.send(Command::MonitorFx(built));
        }
    }
    Ok(())
}

/// The open engine's device and mode, if any.
pub fn open_device(app: &tauri::AppHandle) -> Option<(devices::Mode, cpal::Device)> {
    let state = app.state::<NativeEngineState>();
    let engine = state.0.lock().ok()?;
    let engine = engine.as_ref()?;
    Some((engine.settings.mode, engine.output_device.clone()?))
}

/// The open engine's sample rate, if any.
#[cfg_attr(target_os = "android", allow(dead_code))]
pub fn sample_rate(app: &tauri::AppHandle) -> Option<u32> {
    let state = app.state::<NativeEngineState>();
    let engine = state.0.lock().ok()?;
    engine.as_ref().map(|e| e.sample_rate)
}

/// Gives the open engine a jam session's rings (none: ends the jam there).
#[cfg_attr(target_os = "android", allow(dead_code))]
pub fn attach_jam(
    app: &tauri::AppHandle,
    link: Option<(JamLink, Arc<crate::jam_ring::Region>)>,
) -> Result<(), String> {
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    match link {
        Some((link, region)) => {
            engine.control.send(Command::Jam(Some(link)));
            engine.jam_region = Some(region);
        }
        None => engine.control.send(Command::Jam(None)),
    }
    Ok(())
}

/// Sends a jam setting to the open engine (none open: nothing to do).
#[cfg_attr(target_os = "android", allow(dead_code))]
pub fn jam_command(app: &tauri::AppHandle, command: Command) {
    let state = app.state::<NativeEngineState>();
    let Ok(engine) = state.0.lock() else {
        return;
    };
    if let Some(engine) = engine.as_ref() {
        engine.control.send(command);
    }
}
