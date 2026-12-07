//! Android: a USB Audio Class 2 driver in the app (prototype), past Android's audio stack.
//!
//! The interface (`src/usbAudio.ts`) gets the device's file descriptor from MainActivity, which
//! opened it through UsbManager and claimed its audio interfaces from the kernel driver. The
//! driver itself is `vendor/usb_audio/usb_audio.c` on libusb (`vendor/libusb`, LGPL-2.1): it
//! streams with isochronous transfers, follows the device's clock through its feedback
//! endpoint and passes one input to the outputs: straight, or through an effect chain (NAM and
//! the other built-in plugins, `native_audio::fx`) run in the driver's own callback. These
//! commands start and stop it and report its counters. Elsewhere than on Android they answer
//! that it is not there.

#[cfg(target_os = "android")]
mod ffi {
    use std::ffi::{c_char, c_int, c_void};

    pub type ProcessFn =
        Option<extern "C" fn(*mut c_void, *const f32, c_int, *mut f32, c_int, c_int)>;

    extern "C" {
        #[allow(clippy::too_many_arguments)]
        pub fn ua_start(
            fd: c_int,
            rate: c_int,
            packets: c_int,
            transfers: c_int,
            target: c_int,
            process: ProcessFn,
            user: *mut c_void,
            monitor_input: c_int,
            gain: f32,
            info: *mut c_char,
            info_len: c_int,
        ) -> c_int;
        pub fn ua_stop();
        pub fn ua_status(values: *mut i64, count: c_int);
        pub fn ua_error_text(code: c_int) -> *const c_char;
    }
}

/// How to stream: all optional, with the defaults of the prototype.
#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub struct UsbAudioOptions {
    /// Sample rate (48000).
    rate: Option<u32>,
    /// Isochronous packets per transfer: 8 are 1 ms at high speed (8).
    packets: Option<u32>,
    /// Transfers in flight per direction (3).
    transfers: Option<u32>,
    /// Frames kept in the input ring (one transfer's worth).
    target: Option<u32>,
    /// Input heard on all outputs, 0 = input 1; none: all inputs summed.
    input: Option<u32>,
    /// Gain of the pass-through (1.0); with a chain, applied after it.
    gain: Option<f32>,
    /// The effect chain the input runs through (none: dry).
    chain: Option<crate::native_audio::fx::ChainSpec>,
}

/// The chain in the driver's callback, with its own room to work in.
#[cfg(target_os = "android")]
mod fx_path {
    use crate::native_audio::fx::Chain;
    use std::ffi::{c_int, c_void};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    /// Frames processed at a time; longer calls are taken in pieces.
    const BLOCK: usize = 1024;

    pub struct Processor {
        chain: Chain,
        input: usize,
        gain: f32,
        left: Vec<f32>,
        right: Vec<f32>,
        rate: f64,
        /// Each link's time in this call, in seconds.
        spent: Vec<f64>,
        links: Arc<Vec<LinkLoad>>,
    }

    /// One link's load since the status was last read: summed time in microseconds and its
    /// busiest call (time over the call's audio, in thousandths).
    #[derive(Default)]
    pub struct LinkLoad {
        pub busy_us: AtomicU64,
        pub peak: AtomicU64,
    }

    /// The kinds of the running chain's links and their loads, for the status.
    pub static LINKS: Mutex<Option<(Vec<&'static str>, Arc<Vec<LinkLoad>>)>> = Mutex::new(None);

    /// The callback's busiest moment since the status was last read: time spent over the
    /// audio's own duration, in thousandths.
    pub static PEAK_LOAD: AtomicU64 = AtomicU64::new(0);
    /// The mean of that load over the same span: sums of both durations in microseconds.
    pub static BUSY_US: AtomicU64 = AtomicU64::new(0);
    pub static AUDIO_US: AtomicU64 = AtomicU64::new(0);

    impl Processor {
        pub fn new(chain: Chain, input: usize, gain: f32, rate: u32) -> Self {
            let kinds = chain.kinds();
            let links: Arc<Vec<LinkLoad>> =
                Arc::new(kinds.iter().map(|_| LinkLoad::default()).collect());
            if let Ok(mut slot) = LINKS.lock() {
                *slot = Some((kinds.clone(), links.clone()));
            }
            Self {
                chain,
                input,
                gain,
                left: vec![0.0; BLOCK],
                right: vec![0.0; BLOCK],
                rate: rate as f64,
                spent: vec![0.0; kinds.len()],
                links,
            }
        }

        fn run(&mut self, input: &[f32], in_channels: usize, out: &mut [f32], out_channels: usize) {
            let frames = out.len() / out_channels.max(1);
            self.spent.fill(0.0);
            let mut done = 0;
            while done < frames {
                let n = (frames - done).min(BLOCK);
                let left = &mut self.left[..n];
                let right = &mut self.right[..n];
                for (i, sample) in left.iter_mut().enumerate() {
                    *sample = if self.input < in_channels {
                        input[(done + i) * in_channels + self.input]
                    } else {
                        0.0
                    };
                }
                self.chain.process_measured(left, right, &mut self.spent);
                for i in 0..n {
                    let frame = &mut out[(done + i) * out_channels..(done + i + 1) * out_channels];
                    for (c, sample) in frame.iter_mut().enumerate() {
                        let v = if c % 2 == 0 { left[i] } else { right[i] };
                        *sample = (v * self.gain).clamp(-1.0, 1.0);
                    }
                }
                done += n;
            }
            let audio = frames as f64 / self.rate;
            for (spent, load) in self.spent.iter().zip(self.links.iter()) {
                load.busy_us
                    .fetch_add((spent * 1e6) as u64, Ordering::Relaxed);
                load.peak
                    .fetch_max((spent / audio * 1000.0) as u64, Ordering::Relaxed);
            }
        }
    }

    /// The driver's process callback: `user` is a `Processor` that outlives the stream.
    pub extern "C" fn process(
        user: *mut c_void,
        input: *const f32,
        in_channels: c_int,
        out: *mut f32,
        out_channels: c_int,
        frames: c_int,
    ) {
        if user.is_null() || out.is_null() || frames <= 0 || out_channels <= 0 {
            return;
        }
        let started = Instant::now();
        let frames = frames as usize;
        let in_channels = in_channels.max(0) as usize;
        let out_channels = out_channels as usize;
        // SAFETY: the driver hands buffers of `frames` frames with these channel counts and
        // calls this from one thread at a time while the processor lives.
        let (processor, input, out) = unsafe {
            let input = if in_channels == 0 || input.is_null() {
                &[][..]
            } else {
                std::slice::from_raw_parts(input, frames * in_channels)
            };
            (
                &mut *(user as *mut Processor),
                input,
                std::slice::from_raw_parts_mut(out, frames * out_channels),
            )
        };
        processor.run(input, in_channels, out, out_channels);
        let busy = started.elapsed().as_secs_f64() * 1e6;
        let audio = frames as f64 * 1e6 / processor.rate;
        BUSY_US.fetch_add(busy as u64, Ordering::Relaxed);
        AUDIO_US.fetch_add(audio as u64, Ordering::Relaxed);
        PEAK_LOAD.fetch_max((busy / audio * 1000.0) as u64, Ordering::Relaxed);
    }
}

/// The processor of the running stream, freed only after the driver has stopped.
#[cfg(target_os = "android")]
static PROCESSOR: std::sync::Mutex<Option<Box<fx_path::Processor>>> = std::sync::Mutex::new(None);

#[cfg(target_os = "android")]
fn error_text(code: i32) -> String {
    // SAFETY: a static, NUL-terminated string for every code.
    let text = unsafe { std::ffi::CStr::from_ptr(ffi::ua_error_text(code)) };
    format!("{} ({code})", text.to_string_lossy())
}

/// Starts the driver on the USB device behind `fd`; returns what it found (speed, rate,
/// channels, bits, interfaces).
#[tauri::command]
pub fn usb_audio_start(fd: i32, options: Option<UsbAudioOptions>) -> Result<String, String> {
    let options = options.unwrap_or_default();
    #[cfg(target_os = "android")]
    {
        let rate = options.rate.unwrap_or(48_000).clamp(8_000, 384_000);
        let packets = options.packets.unwrap_or(8).clamp(1, 64);
        let transfers = options.transfers.unwrap_or(3).clamp(2, 16);
        // One transfer's worth of input by default: frames per packet at high speed times packets.
        let target = options.target.unwrap_or(rate / 8000 * packets).min(8192);
        let input = options.input.map_or(-1, |i| i.min(63) as i32);
        let gain = options.gain.unwrap_or(1.0).clamp(0.0, 4.0);
        // Built here, outside the audio thread (it loads the amp model).
        let mut processor = match &options.chain {
            Some(spec) => {
                let chain = crate::native_audio::fx::Chain::build(spec, rate)?;
                Some(Box::new(fx_path::Processor::new(
                    chain,
                    input.max(0) as usize,
                    gain,
                    rate,
                )))
            }
            None => None,
        };
        let (process, user): (ffi::ProcessFn, *mut std::ffi::c_void) = match processor.as_mut() {
            Some(p) => (
                Some(fx_path::process),
                (&mut **p as *mut fx_path::Processor).cast(),
            ),
            None => (None, std::ptr::null_mut()),
        };
        let mut slot = PROCESSOR.lock().map_err(|e| e.to_string())?;
        if slot.is_some() {
            return Err(
                crate::tr!("USB audio is already running.", "USB-Audio läuft bereits.").into(),
            );
        }
        reset_load();
        let mut info = vec![0u8; 256];
        // SAFETY: `info` has room for 256 bytes; the processor (if any) is kept in PROCESSOR
        // until `usb_audio_stop` has stopped the driver.
        let result = unsafe {
            ffi::ua_start(
                fd,
                rate as i32,
                packets as i32,
                transfers as i32,
                target as i32,
                process,
                user,
                input,
                gain,
                info.as_mut_ptr().cast(),
                info.len() as i32,
            )
        };
        if result == 0 {
            *slot = processor;
        }
        if result != 0 {
            return Err(crate::trf!(
                "USB audio could not start: {}",
                "USB-Audio konnte nicht starten: {}",
                error_text(result)
            ));
        }
        let end = info.iter().position(|&b| b == 0).unwrap_or(info.len());
        Ok(String::from_utf8_lossy(&info[..end]).into_owned())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (fd, options);
        Err(crate::tr!(
            "The USB audio driver exists on Android only.",
            "Den USB-Audio-Treiber gibt es nur unter Android."
        )
        .into())
    }
}

#[cfg(target_os = "android")]
fn reset_load() {
    use std::sync::atomic::Ordering;
    fx_path::PEAK_LOAD.store(0, Ordering::Relaxed);
    fx_path::BUSY_US.store(0, Ordering::Relaxed);
    fx_path::AUDIO_US.store(0, Ordering::Relaxed);
}

/// Stops the driver (nothing if it does not run).
#[tauri::command]
pub fn usb_audio_stop() {
    #[cfg(target_os = "android")]
    {
        let mut slot = PROCESSOR.lock().unwrap_or_else(|e| e.into_inner());
        // SAFETY: safe to call at any time; it returns after the driver's thread has ended.
        unsafe { ffi::ua_stop() };
        // No more callbacks: the chain can go.
        slot.take();
        if let Ok(mut links) = fx_path::LINKS.lock() {
            links.take();
        }
    }
}

/// The driver's counters into `v`, and the effects: whether they run, their load (peak and
/// mean, in percent) and each link's.
#[cfg(target_os = "android")]
fn effects_status(v: &mut [i64; 28]) -> (bool, f64, f64, Vec<serde_json::Value>) {
    use std::sync::atomic::Ordering;
    // SAFETY: room for the 28 counters asked for.
    unsafe { ffi::ua_status(v.as_mut_ptr(), v.len() as i32) };
    let fx = PROCESSOR.lock().map(|p| p.is_some()).unwrap_or(false);
    let peak = fx_path::PEAK_LOAD.swap(0, Ordering::Relaxed) as f64 / 10.0;
    let busy = fx_path::BUSY_US.swap(0, Ordering::Relaxed) as f64;
    let audio = fx_path::AUDIO_US.swap(0, Ordering::Relaxed) as f64;
    let percent = |busy: f64| {
        if audio > 0.0 {
            busy / audio * 100.0
        } else {
            0.0
        }
    };
    let mut links = Vec::new();
    if fx {
        if let Ok(slot) = fx_path::LINKS.lock() {
            if let Some((kinds, loads)) = slot.as_ref() {
                for (kind, load) in kinds.iter().zip(loads.iter()) {
                    let busy = load.busy_us.swap(0, Ordering::Relaxed) as f64;
                    links.push(serde_json::json!({
                        "kind": kind,
                        "loadMean": percent(busy),
                        "loadPeak": load.peak.swap(0, Ordering::Relaxed) as f64 / 10.0,
                    }));
                }
            }
        }
    }
    (fx, peak, percent(busy), links)
}

/// The driver's counters (all zero while it does not run).
#[tauri::command]
pub fn usb_audio_status() -> serde_json::Value {
    #[allow(unused_mut)]
    let mut v = [0i64; 28];
    #[cfg(target_os = "android")]
    let (fx, peak, mean, links) = effects_status(&mut v);
    #[cfg(not(target_os = "android"))]
    let (fx, peak, mean, links) = (false, 0.0, 0.0, Vec::<serde_json::Value>::new());
    serde_json::json!({
        "running": v[0] != 0,
        "rate": v[1],
        "inputChannels": v[2],
        "outputChannels": v[3],
        "inputBits": v[4],
        "outputBits": v[5],
        "highSpeed": v[6] >= 3,
        "packetsPerTransfer": v[7],
        "transfers": v[8],
        "inputPackets": v[9],
        "outputPackets": v[10],
        "underrunFrames": v[11],
        "droppedFrames": v[12],
        "feedback": v[13] as f64 / 65536.0,
        "ringFill": v[14],
        "packetErrors": v[15],
        "latencyMs": v[16] as f64 / 1000.0,
        "feedbackPackets": v[17],
        "cpuMask": v[18],
        "cpu": v[19],
        "hint": v[20] != 0,
        "implicitFeedback": v[21] as f64 / 65536.0,
        "late": v[22],
        "realtime": v[23] != 0,
        "realtimeReason": v[24],
        "realtimePerformance": v[25],
        "realtimeSharing": v[26],
        "realtimePolicy": v[27],
        "effects": fx,
        "loadPeak": peak,
        "loadMean": mean,
        "links": links,
    })
}
