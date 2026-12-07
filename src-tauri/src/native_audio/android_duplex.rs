//! Android: output and input on AAudio's low-latency path, driven by one callback.
//!
//! cpal opens two independent streams in AAudio's shared mode; the input then hands its samples
//! to the output through a ring, and the two callbacks drift against each other. That needed
//! about 1024 frames of buffer to play without glitches. Here, as Oboe's `FullDuplexStream`
//! does it, only the output has a callback: it reads the input stream without waiting, at the
//! start of each block, so monitored samples are heard in the same block.
//!
//! Both streams ask for `LowLatency` and `Exclusive` (MMAP, straight into the DSP's buffer);
//! AAudio falls back to shared mode where the device cannot. The output's callback runs at the
//! device's burst size; its buffer starts at two bursts (or the chosen buffer size) and grows by
//! one burst after each underrun. What the streams got is in [`diagnostics`].

use ndk::audio::{
    AudioCallbackResult, AudioDirection, AudioError, AudioFormat, AudioPerformanceMode,
    AudioSharingMode, AudioStream, AudioStreamBuilder, Clockid,
};
use std::sync::{
    atomic::{AtomicI32, AtomicI64, AtomicU8, Ordering},
    Mutex,
};

/// Seconds on `CLOCK_MONOTONIC`, the clock of AAudio's timestamps.
fn monotonic() -> f64 {
    let mut ts = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `ts` is a valid timespec to write to.
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec as f64 + ts.tv_nsec as f64 * 1e-9
}

/// What the streams got from AAudio, for the interface.
struct Diagnostics {
    /// 0 unknown, 1 none, 2 power saving, 3 low latency.
    output_mode: AtomicU8,
    /// 0 unknown, 1 shared, 2 exclusive (MMAP).
    output_sharing: AtomicU8,
    input_mode: AtomicU8,
    input_sharing: AtomicU8,
    burst: AtomicI32,
    buffer: AtomicI32,
    capacity: AtomicI32,
    rate: AtomicI32,
    output_xruns: AtomicI32,
    input_xruns: AtomicI32,
    /// Frames the input could not deliver in time.
    input_short: AtomicI64,
    /// Frames of input dropped to keep its delay down.
    input_dropped: AtomicI64,
}

static DIAGNOSTICS: Diagnostics = Diagnostics {
    output_mode: AtomicU8::new(0),
    output_sharing: AtomicU8::new(0),
    input_mode: AtomicU8::new(0),
    input_sharing: AtomicU8::new(0),
    burst: AtomicI32::new(0),
    buffer: AtomicI32::new(0),
    capacity: AtomicI32::new(0),
    rate: AtomicI32::new(0),
    output_xruns: AtomicI32::new(0),
    input_xruns: AtomicI32::new(0),
    input_short: AtomicI64::new(0),
    input_dropped: AtomicI64::new(0),
};

fn mode_code(mode: AudioPerformanceMode) -> u8 {
    match mode {
        AudioPerformanceMode::None => 1,
        AudioPerformanceMode::PowerSaving => 2,
        AudioPerformanceMode::LowLatency => 3,
        _ => 0,
    }
}

fn sharing_code(mode: AudioSharingMode) -> u8 {
    match mode {
        AudioSharingMode::Shared => 1,
        AudioSharingMode::Exclusive => 2,
        _ => 0,
    }
}

fn mode_name(code: u8) -> &'static str {
    match code {
        1 => "none",
        2 => "powerSaving",
        3 => "lowLatency",
        _ => "",
    }
}

fn sharing_name(code: u8) -> &'static str {
    match code {
        1 => "shared",
        2 => "exclusive",
        _ => "",
    }
}

/// The streams' modes, sizes and glitch counts (field `aaudio` of `native-audio-time`).
pub fn diagnostics() -> serde_json::Value {
    let d = &DIAGNOSTICS;
    let input = d.input_mode.load(Ordering::Relaxed);
    serde_json::json!({
        "outputMode": mode_name(d.output_mode.load(Ordering::Relaxed)),
        "outputSharing": sharing_name(d.output_sharing.load(Ordering::Relaxed)),
        "inputMode": mode_name(input),
        "inputSharing": sharing_name(d.input_sharing.load(Ordering::Relaxed)),
        "burst": d.burst.load(Ordering::Relaxed),
        "buffer": d.buffer.load(Ordering::Relaxed),
        "capacity": d.capacity.load(Ordering::Relaxed),
        "rate": d.rate.load(Ordering::Relaxed),
        "outputXruns": d.output_xruns.load(Ordering::Relaxed),
        "inputXruns": d.input_xruns.load(Ordering::Relaxed),
        "inputShort": d.input_short.load(Ordering::Relaxed),
        "inputDropped": d.input_dropped.load(Ordering::Relaxed),
    })
}

/// An AAudio stream moved between threads. AAudio's stream functions are thread-safe; the
/// callback and the owner never use the stream at the same time for anything but queries.
struct SendStream(AudioStream);

// SAFETY: see above; the pointer stays valid until the owner drops it.
unsafe impl Send for SendStream {}

/// Receives the input's samples: interleaved f32 at the stream's channel count, and the capture
/// time of the first frame in `recorder::clock` seconds.
pub type InputSink = Box<dyn FnMut(&[f32], usize, f64) + Send>;

struct DuplexInput {
    stream: SendStream,
    channels: usize,
    rate: f64,
    buffer: Vec<f32>,
    sink: InputSink,
    /// Whether the first block (with its cushion) arrived and the backlog before it was dropped.
    started: bool,
}

/// The attached input, read by the output callback. The callback only tries the lock: when
/// the input is being attached or detached it skips that one block's input.
static INPUT: Mutex<Option<DuplexInput>> = Mutex::new(None);

impl DuplexInput {
    /// Reads `frames` frames that are ready, without waiting, and hands them on. One burst stays
    /// in the input's buffer as a cushion: the two streams' bursts do not arrive in lockstep.
    fn pump(&mut self, frames: usize, burst: usize) {
        let stream = &self.stream.0;
        let channels = self.channels.max(1);
        let backlog = (stream.frames_written() - stream.frames_read()).max(0) as usize;
        let target = frames + burst;
        if !self.started {
            // Wait for the block and the cushion, then drop whatever came before.
            if backlog < target {
                return;
            }
            self.started = true;
            self.drop_frames(backlog - target);
        } else if backlog > target + burst {
            // The input ran ahead (the output skipped a block): back to one block and the cushion.
            self.drop_frames(backlog - target);
        }
        let stream = &self.stream.0;
        let first = stream.frames_read();
        let t0 = match stream.timestamp(Clockid::Monotonic) {
            Ok(ts) => {
                let captured = ts.time_nanoseconds as f64 * 1e-9
                    + (first - ts.frame_position) as f64 / self.rate;
                super::recorder::clock() - (monotonic() - captured)
            }
            Err(_) => {
                let waiting = (stream.frames_written() - first).max(0) as f64;
                super::recorder::clock() - waiting / self.rate
            }
        };
        let frames = frames.min(self.buffer.len() / channels);
        // SAFETY: the buffer holds at least `frames` frames of `channels` samples.
        let read = unsafe { stream.read(self.buffer.as_mut_ptr().cast(), frames as i32, 0) }
            .unwrap_or(0) as usize;
        if read < frames {
            DIAGNOSTICS
                .input_short
                .fetch_add((frames - read) as i64, Ordering::Relaxed);
        }
        DIAGNOSTICS
            .input_xruns
            .store(stream.x_run_count(), Ordering::Relaxed);
        if read > 0 {
            (self.sink)(&self.buffer[..read * channels], channels, t0);
        }
    }
    /// Reads and discards `count` frames.
    fn drop_frames(&mut self, count: usize) {
        let channels = self.channels.max(1);
        DIAGNOSTICS
            .input_dropped
            .fetch_add(count as i64, Ordering::Relaxed);
        let mut left = count;
        while left > 0 {
            let n = left.min(self.buffer.len() / channels);
            // SAFETY: the buffer holds at least `n` frames of `channels` samples.
            let read = unsafe {
                self.stream
                    .0
                    .read(self.buffer.as_mut_ptr().cast(), n as i32, 0)
            }
            .unwrap_or(0) as usize;
            if read == 0 {
                break;
            }
            left -= read.min(left);
        }
    }
}

/// Keeps the input attached to the output callback until dropped.
pub struct InputHandle(());

impl Drop for InputHandle {
    fn drop(&mut self) {
        // Taken out under the lock, closed outside it (closing may wait for the device).
        let input = INPUT.lock().ok().and_then(|mut slot| slot.take());
        if let Some(input) = input {
            let _ = input.stream.0.request_stop();
            drop(input);
        }
        DIAGNOSTICS.input_mode.store(0, Ordering::Relaxed);
        DIAGNOSTICS.input_sharing.store(0, Ordering::Relaxed);
    }
}

fn audio_error(e: AudioError) -> String {
    e.to_string()
}

/// Opens the input on `device_id` (none: default) at `rate` with `channels`, started, and lets
/// the output callback read it into `sink`. `on_error` hears about a lost device.
pub fn attach_input(
    device_id: Option<i32>,
    rate: u32,
    channels: u16,
    sink: InputSink,
    on_error: Box<dyn FnMut(String) + Send>,
) -> Result<InputHandle, String> {
    let mut on_error = on_error;
    let mut builder = AudioStreamBuilder::new()
        .map_err(audio_error)?
        .direction(AudioDirection::Input)
        .performance_mode(AudioPerformanceMode::LowLatency)
        .sharing_mode(AudioSharingMode::Exclusive)
        .format(AudioFormat::PCM_Float)
        .sample_rate(rate as i32)
        .channel_count(channels as i32)
        .error_callback(Box::new(move |_stream, error| {
            on_error(error.to_string());
        }));
    if let Some(id) = device_id {
        builder = builder.device_id(id);
    }
    let stream = builder.open_stream().map_err(audio_error)?;
    if stream.sample_rate() != rate as i32 {
        return Err(crate::trf!(
            "The input runs at {} Hz, the output at {} Hz. Monitoring needs the same rate on both.",
            "Der Eingang läuft mit {} Hz, die Ausgabe mit {} Hz. Zum Mithören brauchen beide dieselbe Rate.",
            stream.sample_rate(),
            rate
        ));
    }
    let channels = stream.channel_count().max(1) as usize;
    DIAGNOSTICS
        .input_mode
        .store(mode_code(stream.performance_mode()), Ordering::Relaxed);
    DIAGNOSTICS
        .input_sharing
        .store(sharing_code(stream.sharing_mode()), Ordering::Relaxed);
    DIAGNOSTICS.input_short.store(0, Ordering::Relaxed);
    DIAGNOSTICS.input_dropped.store(0, Ordering::Relaxed);
    stream.request_start().map_err(audio_error)?;
    let input = DuplexInput {
        stream: SendStream(stream),
        channels,
        rate: rate as f64,
        // Room for 8192 frames: more than any burst or block AAudio uses.
        buffer: vec![0.0; 8192 * channels],
        sink,
        started: false,
    };
    let previous = INPUT.lock().map_err(|e| e.to_string())?.replace(input);
    drop(previous);
    Ok(InputHandle(()))
}

/// Fills one output block: `out` interleaved f32 at the stream's channel count, `frames`
/// frames, `latency` seconds until its first frame is heard.
pub type Render = Box<dyn FnMut(&mut [f32], usize, f64) + Send>;

/// The running output stream; stops and closes when dropped.
pub struct Output {
    stream: AudioStream,
}

impl Drop for Output {
    fn drop(&mut self) {
        let _ = self.stream.request_stop();
    }
}

/// What the output stream got.
pub struct OutputInfo {
    pub rate: u32,
}

/// Opens the output on `device_id` (none: default) and starts it. `buffer_frames`: the chosen
/// buffer size (none: two bursts); `render` fills each block after the input was read.
pub fn open_output(
    device_id: Option<i32>,
    rate: u32,
    channels: u16,
    buffer_frames: Option<u32>,
    mut render: Render,
    on_error: Box<dyn FnMut(String) + Send>,
) -> Result<(Output, OutputInfo), String> {
    let mut on_error = on_error;
    let mut xruns = 0;
    let mut builder = AudioStreamBuilder::new()
        .map_err(audio_error)?
        .direction(AudioDirection::Output)
        .performance_mode(AudioPerformanceMode::LowLatency)
        .sharing_mode(AudioSharingMode::Exclusive)
        .format(AudioFormat::PCM_Float)
        .sample_rate(rate as i32)
        .channel_count(channels as i32)
        .data_callback(Box::new(move |stream, data, num_frames| {
            let frames = num_frames.max(0) as usize;
            let channels = stream.channel_count().max(1) as usize;
            let rate = stream.sample_rate().max(1) as f64;
            let burst = stream.frames_per_burst().max(16) as usize;
            if let Ok(mut slot) = INPUT.try_lock() {
                if let Some(input) = slot.as_mut() {
                    input.pump(frames, burst);
                }
            }
            // When the first frame of this block is heard.
            let written = stream.frames_written();
            let latency = match stream.timestamp(Clockid::Monotonic) {
                Ok(ts) => {
                    let heard = ts.time_nanoseconds as f64 * 1e-9
                        + (written - ts.frame_position) as f64 / rate;
                    (heard - monotonic()).max(0.0)
                }
                Err(_) => (written - stream.frames_read()).max(0) as f64 / rate,
            };
            // SAFETY: AAudio hands a buffer of `num_frames` frames of the stream's format
            // (float, as requested and checked when opening).
            let out =
                unsafe { std::slice::from_raw_parts_mut(data.cast::<f32>(), frames * channels) };
            render(out, frames, latency);
            // An underrun: one burst more of buffer, up to the capacity.
            let now = stream.x_run_count();
            if now > xruns {
                xruns = now;
                DIAGNOSTICS.output_xruns.store(now, Ordering::Relaxed);
                let size = stream.buffer_size_in_frames() + burst as i32;
                if size <= stream.buffer_capacity_in_frames() {
                    if let Ok(size) = stream.set_buffer_size_in_frames(size) {
                        DIAGNOSTICS.buffer.store(size, Ordering::Relaxed);
                    }
                }
            }
            AudioCallbackResult::Continue
        }))
        .error_callback(Box::new(move |_stream, error| {
            on_error(error.to_string());
        }));
    if let Some(id) = device_id {
        builder = builder.device_id(id);
    }
    let stream = builder.open_stream().map_err(audio_error)?;
    if stream.format() != AudioFormat::PCM_Float {
        return Err(format!("AAudio format {:?}", stream.format()));
    }
    let burst = stream.frames_per_burst().max(16);
    let wanted = match buffer_frames {
        Some(frames) => ((frames as i32 + burst - 1) / burst).max(1) * burst,
        None => 2 * burst,
    };
    let size = stream
        .set_buffer_size_in_frames(wanted.min(stream.buffer_capacity_in_frames()))
        .unwrap_or_else(|_| stream.buffer_size_in_frames());
    let d = &DIAGNOSTICS;
    d.output_mode
        .store(mode_code(stream.performance_mode()), Ordering::Relaxed);
    d.output_sharing
        .store(sharing_code(stream.sharing_mode()), Ordering::Relaxed);
    d.burst.store(burst, Ordering::Relaxed);
    d.buffer.store(size, Ordering::Relaxed);
    d.capacity
        .store(stream.buffer_capacity_in_frames(), Ordering::Relaxed);
    d.rate.store(stream.sample_rate(), Ordering::Relaxed);
    d.output_xruns.store(0, Ordering::Relaxed);
    d.input_xruns.store(0, Ordering::Relaxed);
    let info = OutputInfo {
        rate: stream.sample_rate().max(1) as u32,
    };
    stream.request_start().map_err(audio_error)?;
    Ok((Output { stream }, info))
}
