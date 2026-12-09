//! Recording takes: the chosen inputs of the device, laid at the song time the musician heard
//! while playing them.
//!
//! The output callback leaves an anchor per block (when its sound reaches the speakers, and the
//! song time there); the input callback says when its samples were captured. A sample captured
//! at instant t belongs to the song time heard at t. Each pass of the loop becomes its own take;
//! without a loop a take runs from start to stop. The device's reported latencies do most of the
//! work; what they miss, the user's offset in the audio settings corrects.
//!
//! The same input stream feeds monitoring: the monitored inputs go straight from the input
//! callback into a ring the output callback reads (`MonitorTap`). Without a project it only
//! monitors and records nothing.

use super::devices::{self, AudioSettings, Mode};
use super::takes::{self, NewTake};
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use serde::Serialize;
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::Emitter;

/// Seconds on one clock for the output and the input. The streams' own timestamps may come from
/// different clocks (with ASIO the driver's), so each callback measures its delay on its own
/// stream and adds it to the time it runs at.
pub fn clock() -> f64 {
    static EPOCH: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_secs_f64()
}

/// What the output heard at one instant.
#[derive(Clone, Copy, Debug)]
pub struct Anchor {
    /// Seconds on the stream clock.
    pub t: f64,
    /// Song time heard at `t`.
    pub pos: f64,
    pub rate: f64,
    pub playing: bool,
    pub loop_range: Option<(f64, f64)>,
    pub semitones: f64,
}

/// Anchors of the last moments, written by the output callback.
#[derive(Default)]
pub struct Timeline(Mutex<VecDeque<Anchor>>);

impl Timeline {
    pub fn push(&self, anchor: Anchor) {
        if let Ok(mut anchors) = self.0.try_lock() {
            if anchors.len() >= 512 {
                anchors.pop_front();
            }
            anchors.push_back(anchor);
        }
    }

    /// The last anchor at or before `t` (or the first one, if `t` is earlier).
    fn at(&self, t: f64) -> Option<Anchor> {
        let anchors = self.0.lock().ok()?;
        anchors
            .iter()
            .rev()
            .find(|a| a.t <= t)
            .or(anchors.front())
            .copied()
    }
}

/// The song time heard at `t` according to `anchor`; none while paused or far away.
pub fn song_time(anchor: &Anchor, t: f64) -> Option<f64> {
    if !anchor.playing || (t - anchor.t).abs() > 1.0 {
        return None;
    }
    let mut s = anchor.pos + (t - anchor.t) * anchor.rate;
    if let Some((a, b)) = anchor.loop_range {
        if s >= b {
            s = a + (s - a).rem_euclid(b - a);
        } else if s < a && anchor.pos >= a {
            s = b - (a - s);
        }
    }
    Some(s)
}

struct Building {
    start: f64,
    last: f64,
    loop_range: Option<(f64, f64)>,
    tempo: f64,
    semitones: f64,
    data: Vec<Vec<f32>>,
}

/// Turns captured blocks into takes.
pub struct Assembler {
    channels: usize,
    sample_rate: u32,
    building: Option<Building>,
    pub done: Vec<NewTake>,
    names: Vec<(u16, String)>,
    /// For a report when no take comes out: frames without a song time, takes begun, takes too
    /// short to keep.
    pub unmapped: usize,
    pub frames: usize,
    pub begun: usize,
    pub short: usize,
}

/// Shortest take kept (song seconds).
const MIN_TAKE: f64 = 1.0;
/// A step in song time larger than this ends the take (a seek); smaller ones are clock jitter.
const JUMP: f64 = 0.2;

impl Assembler {
    pub fn new(names: Vec<(u16, String)>, sample_rate: u32) -> Self {
        Self {
            channels: names.len(),
            sample_rate,
            building: None,
            done: Vec::new(),
            names,
            unmapped: 0,
            frames: 0,
            begun: 0,
            short: 0,
        }
    }

    /// `data`: interleaved, one channel per chosen input; `t0`: capture time of its first frame.
    pub fn push(&mut self, anchor: Option<Anchor>, t0: f64, data: &[f32]) {
        let frames = data.len() / self.channels.max(1);
        let rate = self.sample_rate as f64;
        for i in 0..frames {
            let t = t0 + i as f64 / rate;
            self.frames += 1;
            let Some((anchor, s)) = anchor.and_then(|a| song_time(&a, t).map(|s| (a, s))) else {
                self.unmapped += 1;
                self.finish();
                continue;
            };
            let step = anchor.rate / rate;
            let wrapped = |b: &Building| match b.loop_range {
                Some((a, end)) => s < b.last - (end - a) / 2.0,
                None => false,
            };
            let continues = self
                .building
                .as_ref()
                .is_some_and(|b| !wrapped(b) && (s - (b.last + step)).abs() <= JUMP);
            if !continues {
                self.finish();
                self.begun += 1;
                self.building = Some(Building {
                    start: s,
                    last: s - step,
                    loop_range: anchor.loop_range,
                    tempo: anchor.rate,
                    semitones: anchor.semitones,
                    data: vec![Vec::with_capacity(frames * 64); self.channels],
                });
            }
            let building = self.building.as_mut().expect("just set");
            building.last += step;
            for (c, channel) in building.data.iter_mut().enumerate() {
                channel.push(data[i * self.channels + c]);
            }
        }
    }

    /// Ends the take being built (kept if long enough).
    pub fn finish(&mut self) {
        let Some(building) = self.building.take() else {
            return;
        };
        let frames = building.data.first().map_or(0, Vec::len);
        if (frames as f64 / self.sample_rate as f64) * building.tempo < MIN_TAKE {
            self.short += 1;
            return;
        }
        self.done.push(NewTake {
            start: building.start,
            loop_range: building.loop_range,
            tempo: building.tempo,
            semitones: building.semitones,
            sample_rate: self.sample_rate,
            channels: self
                .names
                .iter()
                .cloned()
                .zip(building.data)
                .map(|((input, name), data)| (input, name, data))
                .collect(),
        });
    }
}

pub struct Recorder {
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordInput {
    input: u16,
    name: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    inputs: Vec<RecordInput>,
    sample_rate: u32,
    device: String,
}

fn input_error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "The audio input could not be opened: {}",
        "Der Audio-Eingang konnte nicht geöffnet werden: {}",
        e
    )
}

/// The name of input `channel` from the settings, or "Input n".
pub fn input_name(settings: &AudioSettings, channel: u16) -> String {
    settings
        .input_names
        .get(channel as usize)
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| format!("{} {}", crate::tr!("Input", "Eingang"), channel + 1))
}

type Block = (f64, Vec<f32>);

/// The monitored inputs and where their samples go (see `monitor::MonitorFeed`).
pub struct MonitorTap {
    pub inputs: Vec<u16>,
    pub producer: rtrb::Producer<f32>,
}

/// The recorded inputs of a callback that plays and captures at once (iOS), and where their
/// blocks go; `latency` is how long before the callback the first frame was captured.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub struct RecordTap {
    chosen: Vec<usize>,
    blocks: mpsc::SyncSender<Block>,
    latency: f64,
}

/// What a duplex callback hands on from its input: the monitored inputs to the output, the
/// recorded ones to the recorder. Either may be absent.
#[derive(Default)]
pub struct InputTap {
    pub monitor: Option<MonitorTap>,
    pub record: Option<RecordTap>,
}

/// The input tap shared by the duplex callback and the engine.
pub type TapSlot = Arc<Mutex<InputTap>>;

/// In the duplex callback: hands `input` (interleaved, `channels` wide) to the tap's monitor
/// ring and recorder. Skips the block when the engine is changing the tap at that moment.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub fn feed_tap(slot: &TapSlot, input: &[f32], channels: usize) {
    if channels == 0 {
        return;
    }
    let Ok(mut tap) = slot.try_lock() else {
        return;
    };
    let frames = input.len() / channels;
    if let Some(monitor) = tap.monitor.as_mut() {
        let width = monitor.inputs.len().max(1);
        let room = frames.min(monitor.producer.slots() / width);
        if room > 0 {
            if let Ok(chunk) = monitor.producer.write_chunk_uninit(room * width) {
                let inputs = &monitor.inputs;
                chunk.fill_from_iter(input.chunks(channels).take(room).flat_map(|frame| {
                    inputs
                        .iter()
                        .map(move |&c| frame.get(c as usize).copied().unwrap_or(0.0))
                }));
            }
        }
    }
    if let Some(record) = tap.record.as_ref() {
        let t0 = clock() - record.latency;
        let mut out = Vec::with_capacity(frames * record.chosen.len());
        for frame in input.chunks(channels) {
            for &c in &record.chosen {
                out.push(frame.get(c).copied().unwrap_or(0.0));
            }
        }
        let _ = record.blocks.try_send((t0, out));
    }
}

/// The input of a duplex callback, as `start_tapped` records it.
pub struct TapInput {
    pub slot: TapSlot,
    pub channels: usize,
    pub latency: f64,
    pub device: String,
}

/// Takes the recorder's input out of the tap again when the recording ends.
struct TapGuard(TapSlot);

impl Drop for TapGuard {
    fn drop(&mut self) {
        if let Ok(mut tap) = self.0.lock() {
            tap.record = None;
        }
    }
}

/// Where the recording thread gets its input: a stream of its own, or a duplex callback.
enum Source {
    Device(Option<cpal::Device>),
    Tap(TapInput),
}

fn build<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    chosen: Vec<usize>,
    blocks: mpsc::SyncSender<Block>,
    monitor: Option<(Vec<usize>, rtrb::Producer<f32>)>,
    failed: Arc<Mutex<Option<String>>>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = config.channels as usize;
    let mut monitor = monitor;
    device
        .build_input_stream::<T, _, _>(
            *config,
            move |data: &[T], info: &cpal::InputCallbackInfo| {
                if let Some((monitored, producer)) = monitor.as_mut() {
                    // Whole frames only; when the output does not read (a full ring), drop.
                    let width = monitored.len();
                    let frames = (data.len() / channels).min(producer.slots() / width.max(1));
                    if frames > 0 {
                        if let Ok(chunk) = producer.write_chunk_uninit(frames * width) {
                            chunk.fill_from_iter(data.chunks(channels).take(frames).flat_map(
                                |frame| monitored.iter().map(move |&c| frame[c].to_sample::<f32>()),
                            ));
                        }
                    }
                }
                if chosen.is_empty() {
                    return;
                }
                let timestamp = info.timestamp();
                let t0 = clock()
                    - timestamp
                        .callback
                        .saturating_duration_since(timestamp.capture)
                        .as_secs_f64();
                let frames = data.len() / channels;
                let mut out = Vec::with_capacity(frames * chosen.len());
                for frame in data.chunks(channels) {
                    for &c in &chosen {
                        out.push(frame[c].to_sample::<f32>());
                    }
                }
                let _ = blocks.try_send((t0, out));
            },
            move |error| {
                if super::stream_still_running(&error) {
                    return;
                }
                if let Ok(mut failed) = failed.lock() {
                    failed.get_or_insert_with(|| input_error(error));
                }
            },
            None,
        )
        .map_err(input_error)
}

/// Opens the input on the device from `settings` (with ASIO the output's driver) at `rate` if it
/// can, records into the project at `root` (none: records nothing) and feeds `monitor`, until
/// dropped.
pub fn start(
    app: tauri::AppHandle,
    settings: AudioSettings,
    output_device: Option<cpal::Device>,
    rate: u32,
    root: Option<PathBuf>,
    timeline: Arc<Timeline>,
    monitor: Option<MonitorTap>,
) -> Result<(Recorder, Recording), String> {
    spawn(
        app,
        settings,
        Source::Device(output_device),
        rate,
        root,
        timeline,
        monitor,
    )
}

/// Records into the project at `root` from the input of a duplex callback (iOS), and hands the
/// callback the ring for `monitor`, until dropped.
pub fn start_tapped(
    app: tauri::AppHandle,
    settings: AudioSettings,
    input: TapInput,
    rate: u32,
    root: PathBuf,
    timeline: Arc<Timeline>,
    monitor: Option<MonitorTap>,
) -> Result<(Recorder, Recording), String> {
    spawn(
        app,
        settings,
        Source::Tap(input),
        rate,
        Some(root),
        timeline,
        monitor,
    )
}

fn spawn(
    app: tauri::AppHandle,
    settings: AudioSettings,
    source: Source,
    rate: u32,
    root: Option<PathBuf>,
    timeline: Arc<Timeline>,
    monitor: Option<MonitorTap>,
) -> Result<(Recorder, Recording), String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (opened_tx, opened_rx) = mpsc::channel();
    let thread_stop = stop.clone();
    let thread = thread::Builder::new()
        .name("loopstudio-record".into())
        .spawn(move || {
            run(
                app,
                settings,
                source,
                rate,
                root,
                timeline,
                monitor,
                thread_stop,
                opened_tx,
            )
        })
        .map_err(|e| e.to_string())?;
    match opened_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(recording)) => Ok((
            Recorder {
                stop,
                thread: Some(thread),
            },
            recording,
        )),
        Ok(Err(error)) => {
            let _ = thread.join();
            Err(error)
        }
        Err(_) => {
            stop.store(true, Ordering::Relaxed);
            Err(input_error("timeout"))
        }
    }
}

/// The open input (kept until the recording ends), what it records, and the inputs' names.
type OpenedInput = (Box<dyn std::any::Any>, Recording, Vec<(u16, String)>);

/// The recorded inputs `settings` chooses among `channels`, with their names.
fn chosen_inputs(settings: &AudioSettings, channels: u16) -> Result<Vec<u16>, String> {
    let chosen: Vec<u16> = settings
        .inputs
        .iter()
        .copied()
        .filter(|&c| c < channels)
        .collect();
    if chosen.is_empty() {
        return Err(crate::tr!(
            "No input chosen for recording (audio settings).",
            "Kein Eingang für die Aufnahme gewählt (Audio-Einstellungen)."
        )
        .into());
    }
    Ok(chosen)
}

/// Hands the duplex callback the recorder's blocks and the monitor ring.
fn open_tap(
    settings: &AudioSettings,
    input: TapInput,
    rate: u32,
    blocks: mpsc::SyncSender<Block>,
    monitor: Option<MonitorTap>,
) -> Result<OpenedInput, String> {
    let chosen = chosen_inputs(settings, input.channels as u16)?;
    if let Some(missing) = monitor
        .as_ref()
        .and_then(|tap| tap.inputs.iter().find(|&&c| c as usize >= input.channels))
    {
        return Err(crate::trf!(
            "Input {} is not on this device.",
            "Eingang {} gibt es an diesem Gerät nicht.",
            missing + 1
        ));
    }
    {
        let mut tap = input.slot.lock().map_err(|e| e.to_string())?;
        tap.monitor = monitor;
        tap.record = Some(RecordTap {
            chosen: chosen.iter().map(|&c| c as usize).collect(),
            blocks,
            latency: input.latency,
        });
    }
    let names: Vec<(u16, String)> = chosen
        .iter()
        .map(|&c| (c, input_name(settings, c)))
        .collect();
    let recording = Recording {
        inputs: names
            .iter()
            .map(|(input, name)| RecordInput {
                input: *input,
                name: name.clone(),
            })
            .collect(),
        sample_rate: rate,
        device: input.device,
    };
    Ok((Box::new(TapGuard(input.slot)), recording, names))
}

fn open_input(
    settings: &AudioSettings,
    output_device: Option<cpal::Device>,
    rate: u32,
    record: bool,
    blocks: mpsc::SyncSender<Block>,
    monitor: Option<MonitorTap>,
    failed: Arc<Mutex<Option<String>>>,
) -> Result<OpenedInput, String> {
    let host = devices::host_for(settings.mode)?;
    let device = if settings.mode == Mode::Asio {
        match output_device {
            Some(device) => device,
            None => devices::output_device(&host, settings.device.as_deref())?,
        }
    } else {
        devices::input_device(&host, settings.input_device.as_deref())?
    };
    let name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_default();
    let default = device.default_input_config().map_err(input_error)?;
    let channels = default.channels();
    let chosen: Vec<u16> = if record {
        chosen_inputs(settings, channels)?
    } else {
        Vec::new()
    };
    let supports = |r: u32| {
        device
            .supported_input_configs()
            .map(|mut configs| {
                configs.any(|c| c.min_sample_rate() <= r && r <= c.max_sample_rate())
            })
            .unwrap_or(false)
    };
    let sample_rate = if supports(rate) {
        rate
    } else {
        default.sample_rate()
    };
    let monitor = match monitor {
        Some(tap) => {
            if let Some(missing) = tap.inputs.iter().find(|&&c| c >= channels) {
                return Err(crate::trf!(
                    "Input {} is not on this device.",
                    "Eingang {} gibt es an diesem Gerät nicht.",
                    missing + 1
                ));
            }
            // The output reads the ring at its own rate: both must match.
            if sample_rate != rate {
                return Err(crate::trf!(
                    "The input runs at {} Hz, the output at {} Hz. Monitoring needs the same rate on both.",
                    "Der Eingang läuft mit {} Hz, die Ausgabe mit {} Hz. Zum Mithören brauchen beide dieselbe Rate.",
                    sample_rate,
                    rate
                ));
            }
            Some((
                tap.inputs.iter().map(|&c| c as usize).collect(),
                tap.producer,
            ))
        }
        None => None,
    };
    let config = cpal::StreamConfig {
        channels,
        sample_rate,
        buffer_size: if settings.mode == Mode::Asio
            || cfg!(any(target_os = "android", target_os = "ios"))
        {
            settings
                .buffer_size
                // cpal's streams on iOS take 256 frames at the least (the duplex unit less).
                .map(|frames| {
                    cpal::BufferSize::Fixed(if cfg!(target_os = "ios") {
                        frames.max(256)
                    } else {
                        frames
                    })
                })
                .unwrap_or(cpal::BufferSize::Default)
        } else {
            cpal::BufferSize::Default
        },
    };
    let indices: Vec<usize> = chosen.iter().map(|&c| c as usize).collect();
    let stream = match default.sample_format() {
        cpal::SampleFormat::F32 => build::<f32>(&device, &config, indices, blocks, monitor, failed),
        cpal::SampleFormat::I16 => build::<i16>(&device, &config, indices, blocks, monitor, failed),
        cpal::SampleFormat::I32 => build::<i32>(&device, &config, indices, blocks, monitor, failed),
        cpal::SampleFormat::U16 => build::<u16>(&device, &config, indices, blocks, monitor, failed),
        other => Err(input_error(format!("sample format {other}"))),
    }?;
    stream.play().map_err(input_error)?;
    let names: Vec<(u16, String)> = chosen
        .iter()
        .map(|&c| (c, input_name(settings, c)))
        .collect();
    let recording = Recording {
        inputs: names
            .iter()
            .map(|(input, name)| RecordInput {
                input: *input,
                name: name.clone(),
            })
            .collect(),
        sample_rate,
        device: name,
    };
    Ok((Box::new(stream), recording, names))
}

#[allow(clippy::too_many_arguments)]
fn run(
    app: tauri::AppHandle,
    settings: AudioSettings,
    source: Source,
    rate: u32,
    root: Option<PathBuf>,
    timeline: Arc<Timeline>,
    monitor: Option<MonitorTap>,
    stop: Arc<AtomicBool>,
    opened: mpsc::Sender<Result<Recording, String>>,
) {
    let (blocks_tx, blocks) = mpsc::sync_channel::<Block>(1024);
    let failed = Arc::new(Mutex::new(None));
    let opened_input = match source {
        Source::Device(output_device) => open_input(
            &settings,
            output_device,
            rate,
            root.is_some(),
            blocks_tx,
            monitor,
            failed.clone(),
        ),
        Source::Tap(input) => open_tap(&settings, input, rate, blocks_tx, monitor),
    };
    let (stream, recording, names) = match opened_input {
        Ok(opened) => opened,
        Err(error) => {
            let _ = opened.send(Err(error));
            return;
        }
    };
    let sample_rate = recording.sample_rate;
    let _ = opened.send(Ok(recording));
    let Some(root) = root else {
        // Monitoring only: keep the stream until stopped, report a lost device.
        while !stop.load(Ordering::Relaxed) {
            if let Some(error) = failed.lock().ok().and_then(|mut f| f.take()) {
                let _ = app.emit(
                    "native-monitor-error",
                    serde_json::json!({ "message": error }),
                );
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        drop(stream);
        return;
    };
    let offset = settings.record_offset_ms / 1000.0;
    let mut assembler = Assembler::new(names.clone(), sample_rate);
    let mut peaks = vec![0f32; names.len()];
    let mut reported = Instant::now();
    let mut saved = 0usize;
    let mut save = |assembler: &mut Assembler| {
        for take in assembler.done.drain(..) {
            match takes::add(&root, take) {
                Ok(info) => {
                    saved += 1;
                    let _ = app.emit("native-take", &info);
                }
                Err(message) => {
                    let _ = app.emit(
                        "native-record-error",
                        serde_json::json!({ "message": message }),
                    );
                }
            }
        }
    };
    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        match blocks.recv_timeout(Duration::from_millis(30)) {
            Ok((t0, data)) => {
                let t0 = t0 - offset;
                for (i, value) in data.iter().enumerate() {
                    let peak = &mut peaks[i % names.len()];
                    *peak = peak.max(value.abs());
                }
                assembler.push(timeline.at(t0), t0, &data);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if reported.elapsed() >= Duration::from_millis(66) {
            reported = Instant::now();
            let _ = app.emit(
                "native-record-level",
                serde_json::json!({ "levels": peaks }),
            );
            peaks.iter_mut().for_each(|p| *p = 0.0);
        }
        if let Some(error) = failed.lock().ok().and_then(|mut f| f.take()) {
            let _ = app.emit(
                "native-record-error",
                serde_json::json!({ "message": error }),
            );
            break;
        }
        if !assembler.done.is_empty() {
            save(&mut assembler);
        }
    }
    drop(stream);
    while let Ok((t0, data)) = blocks.try_recv() {
        let t0 = t0 - offset;
        assembler.push(timeline.at(t0), t0, &data);
    }
    assembler.finish();
    save(&mut assembler);
    if saved == 0 && assembler.frames > sample_rate as usize {
        let _ = app.emit(
            "native-record-error",
            serde_json::json!({ "message": crate::trf!(
                "No take came out of this recording ({} of {} samples without song time, {} takes begun, {} too short).",
                "Aus dieser Aufnahme ist kein Take entstanden ({} von {} Samples ohne Songzeit, {} Takes begonnen, {} zu kurz).",
                assembler.unmapped,
                assembler.frames,
                assembler.begun,
                assembler.short
            ) }),
        );
    }
    let _ = app.emit("native-record-stopped", serde_json::json!({}));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn anchor(t: f64, pos: f64, loop_range: Option<(f64, f64)>) -> Anchor {
        Anchor {
            t,
            pos,
            rate: 0.5,
            playing: true,
            loop_range,
            semitones: -2.0,
        }
    }

    #[test]
    fn maps_capture_times_to_the_song_across_the_loop_end() {
        let a = anchor(10.0, 2.1, Some((2.0, 4.0)));
        assert!((song_time(&a, 10.0).unwrap() - 2.1).abs() < 1e-9);
        // Shortly before the anchor the song was still before B.
        assert!((song_time(&a, 9.6).unwrap() - 3.9).abs() < 1e-9);
        assert!((song_time(&a, 10.9).unwrap() - 2.55).abs() < 1e-9);
        let late = anchor(10.0, 3.9, Some((2.0, 4.0)));
        assert!((song_time(&late, 10.4).unwrap() - 2.1).abs() < 1e-9);
        assert!(song_time(
            &Anchor {
                playing: false,
                ..a
            },
            10.0
        )
        .is_none());
    }

    #[test]
    fn each_loop_pass_becomes_a_take() {
        let rate = 1000;
        let mut assembler = Assembler::new(vec![(0, "Gitarre".into()), (1, "Gesang".into())], rate);
        // Loop 2..4 s at half tempo: a pass lasts 4 s of real time.
        let timeline = Timeline::default();
        for k in 0..=120 {
            let t = k as f64 * 0.1;
            let pos = 2.0 + (t * 0.5) % 2.0;
            timeline.push(anchor(t, pos, Some((2.0, 4.0))));
        }
        for block in 0..115 {
            let t0 = block as f64 * 0.1 + 0.0004;
            let data: Vec<f32> = (0..100).flat_map(|i| [i as f32, -(i as f32)]).collect();
            assembler.push(timeline.at(t0), t0, &data);
        }
        assembler.finish();
        let takes = &assembler.done;
        // Two full passes, then the third (3.5 s of 4) also kept.
        assert_eq!(takes.len(), 3);
        for take in &takes[..2] {
            assert!((take.start - 2.0).abs() < 0.002, "{}", take.start);
            let frames = take.channels[0].2.len();
            assert!((frames as i64 - 4000).abs() <= 2, "{frames}");
            assert_eq!(take.channels[1].1, "Gesang");
            assert_eq!(take.tempo, 0.5);
            assert_eq!(take.semitones, -2.0);
        }
        assert_eq!(takes[0].channels[1].2[1], -1.0);
    }

    #[test]
    fn a_pause_ends_the_take_and_short_ones_are_dropped() {
        let mut assembler = Assembler::new(vec![(0, "In".into())], 1000);
        for k in 0..6 {
            let t = k as f64 * 0.5;
            assembler.push(Some(anchor(t, 10.0 + t * 0.5, None)), t, &vec![0.1; 500]);
        }
        let paused = Anchor {
            playing: false,
            ..anchor(3.0, 11.5, None)
        };
        assembler.push(Some(paused), 3.0, &vec![0.1; 500]);
        assembler.push(Some(anchor(3.5, 20.0, None)), 3.5, &vec![0.1; 1000]);
        assembler.finish();
        assert_eq!(assembler.done.len(), 1);
        assert!((assembler.done[0].start - 10.0).abs() < 1e-9);
    }
}
