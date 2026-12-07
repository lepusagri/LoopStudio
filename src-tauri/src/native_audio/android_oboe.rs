//! Android: output and input through Oboe (vendor/oboe, Apache-2.0), driven by one callback.
//!
//! The same engine as `android_duplex.rs` (same functions, used by `engine.rs` and
//! `recorder.rs` under that module name), but the streams come from Oboe instead of AAudio
//! directly: Oboe applies its fixes for particular devices, converts format, channels and rate
//! where the device needs it, and its performance hint (ADPF) tells Android how long each
//! callback takes, so the CPU is not clocked down while the amp models run. The C++ side is
//! `vendor/oboe_shim/oboe_shim.cpp`: the output's callback reads the input without waiting at
//! the start of each block (one burst stays as a cushion) and then calls the renderer here.

use std::{
    ffi::{c_char, c_void, CStr},
    sync::Mutex,
};

type RenderFn = extern "C" fn(*mut c_void, *mut f32, i32, i32, f64);
type InputFn = extern "C" fn(*mut c_void, *const f32, i32, i32, f64);
type ErrorFn = extern "C" fn(*mut c_void, i32);

extern "C" {
    #[allow(clippy::too_many_arguments)]
    fn ls_oboe_open_output(
        device_id: i32,
        rate: i32,
        channels: i32,
        buffer_frames: i32,
        render: RenderFn,
        render_user: *mut c_void,
        error: ErrorFn,
        error_user: *mut c_void,
        result: *mut i32,
    ) -> *mut c_void;
    fn ls_oboe_output_rate(engine: *mut c_void) -> i32;
    fn ls_oboe_close_output(engine: *mut c_void);
    #[allow(clippy::too_many_arguments)]
    fn ls_oboe_attach_input(
        engine: *mut c_void,
        device_id: i32,
        rate: i32,
        channels: i32,
        input: InputFn,
        user: *mut c_void,
        error: ErrorFn,
        error_user: *mut c_void,
    ) -> i32;
    fn ls_oboe_detach_input(engine: *mut c_void);
    fn ls_oboe_diagnostics(values: *mut i64, count: i32);
    fn ls_oboe_result_text(result: i32) -> *const c_char;
}

fn result_text(result: i32) -> String {
    // SAFETY: Oboe returns a static string for every result.
    let text = unsafe { ls_oboe_result_text(result) };
    if text.is_null() {
        return format!("Oboe {result}");
    }
    // SAFETY: a valid, NUL-terminated static string.
    unsafe { CStr::from_ptr(text) }
        .to_string_lossy()
        .into_owned()
}

/// Seconds on `CLOCK_MONOTONIC`, the clock of the streams' timestamps.
fn monotonic() -> f64 {
    let mut ts = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `ts` is a valid timespec to write to.
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec as f64 + ts.tv_nsec as f64 * 1e-9
}

fn mode_name(code: i64) -> &'static str {
    match code {
        1 => "none",
        2 => "powerSaving",
        3 => "lowLatency",
        _ => "",
    }
}

fn sharing_name(code: i64) -> &'static str {
    match code {
        1 => "shared",
        2 => "exclusive",
        _ => "",
    }
}

/// The streams' modes, sizes and glitch counts (field `aaudio` of `native-audio-time`).
pub fn diagnostics() -> serde_json::Value {
    let mut v = [0i64; 14];
    // SAFETY: room for the 14 values asked for.
    unsafe { ls_oboe_diagnostics(v.as_mut_ptr(), v.len() as i32) };
    serde_json::json!({
        "backend": "oboe",
        "outputMode": mode_name(v[0]),
        "outputSharing": sharing_name(v[1]),
        "inputMode": mode_name(v[2]),
        "inputSharing": sharing_name(v[3]),
        "burst": v[4],
        "buffer": v[5],
        "capacity": v[6],
        "rate": v[7],
        "outputXruns": v[8],
        "inputXruns": v[9],
        "outputMmap": v[10] != 0,
        "inputMmap": v[11] != 0,
        "inputShort": v[12],
        "inputDropped": v[13],
    })
}

/// The running Oboe engine, for attaching the input; cleared before the output closes.
struct Current(*mut c_void);

// SAFETY: the pointer is only used under the `CURRENT` lock, and the engine is thread-safe for
// attaching and detaching its input.
unsafe impl Send for Current {}

static CURRENT: Mutex<Option<Current>> = Mutex::new(None);

type ErrorBox = Box<dyn FnMut(String) + Send>;

extern "C" fn error_trampoline(user: *mut c_void, result: i32) {
    // SAFETY: `user` is the `ErrorBox` its owner keeps alive while the stream is open.
    let on_error = unsafe { &mut *(user as *mut ErrorBox) };
    on_error(result_text(result));
}

/// Receives the input's samples: interleaved f32 at the stream's channel count, and the capture
/// time of the first frame in `recorder::clock` seconds.
pub type InputSink = Box<dyn FnMut(&[f32], usize, f64) + Send>;

extern "C" fn input_trampoline(
    user: *mut c_void,
    data: *const f32,
    frames: i32,
    channels: i32,
    captured: f64,
) {
    // SAFETY: `user` is the `InputSink` its `InputHandle` keeps alive while attached; `data`
    // holds `frames` frames of `channels` samples.
    let sink = unsafe { &mut *(user as *mut InputSink) };
    let channels = channels.max(1) as usize;
    let data = unsafe { std::slice::from_raw_parts(data, frames.max(0) as usize * channels) };
    let t0 = super::recorder::clock() - (monotonic() - captured);
    sink(data, channels, t0);
}

/// Keeps the input attached to the output callback until dropped.
pub struct InputHandle {
    engine: *mut c_void,
    _sink: Box<InputSink>,
    _on_error: Box<ErrorBox>,
}

// SAFETY: the engine pointer is only used under the `CURRENT` lock.
unsafe impl Send for InputHandle {}

impl Drop for InputHandle {
    fn drop(&mut self) {
        // Detach only from the engine it was attached to, if that one still runs; a closed
        // output already closed its input.
        if let Ok(current) = CURRENT.lock() {
            if current.as_ref().is_some_and(|c| c.0 == self.engine) {
                // SAFETY: the engine is alive while it is current.
                unsafe { ls_oboe_detach_input(self.engine) };
            }
        }
    }
}

/// Opens the input on `device_id` (none: default) at `rate` with `channels`, started, and lets
/// the output callback read it into `sink`. `on_error` hears about a lost device.
pub fn attach_input(
    device_id: Option<i32>,
    rate: u32,
    channels: u16,
    sink: InputSink,
    on_error: ErrorBox,
) -> Result<InputHandle, String> {
    let current = CURRENT.lock().map_err(|e| e.to_string())?;
    let Some(engine) = current.as_ref().map(|c| c.0) else {
        return Err("no output".into());
    };
    let mut sink = Box::new(sink);
    let mut on_error = Box::new(on_error);
    // SAFETY: the engine is alive while it is current (the lock is held); the boxes outlive the
    // input, which is detached before they are dropped.
    let result = unsafe {
        ls_oboe_attach_input(
            engine,
            device_id.unwrap_or(-1),
            rate as i32,
            channels as i32,
            input_trampoline,
            &mut *sink as *mut InputSink as *mut c_void,
            error_trampoline,
            &mut *on_error as *mut ErrorBox as *mut c_void,
        )
    };
    if result == -1000 {
        return Err(crate::trf!(
            "The input does not run at {} Hz like the output. Monitoring needs the same rate on both.",
            "Der Eingang läuft nicht wie die Ausgabe mit {} Hz. Zum Mithören brauchen beide dieselbe Rate.",
            rate
        ));
    }
    if result != 0 {
        return Err(result_text(result));
    }
    Ok(InputHandle {
        engine,
        _sink: sink,
        _on_error: on_error,
    })
}

/// Fills one output block: `out` interleaved f32 at the stream's channel count, `frames`
/// frames, `latency` seconds until its first frame is heard.
pub type Render = Box<dyn FnMut(&mut [f32], usize, f64) + Send>;

extern "C" fn render_trampoline(
    user: *mut c_void,
    out: *mut f32,
    frames: i32,
    channels: i32,
    latency: f64,
) {
    // SAFETY: `user` is the `Render` its `Output` keeps alive while the stream is open; `out`
    // holds `frames` frames of `channels` samples.
    let render = unsafe { &mut *(user as *mut Render) };
    let frames = frames.max(0) as usize;
    let out = unsafe { std::slice::from_raw_parts_mut(out, frames * channels.max(1) as usize) };
    render(out, frames, latency);
}

/// The running output stream; stops and closes (with an attached input) when dropped.
pub struct Output {
    engine: *mut c_void,
    _render: Box<Render>,
    _on_error: Box<ErrorBox>,
}

impl Drop for Output {
    fn drop(&mut self) {
        if let Ok(mut current) = CURRENT.lock() {
            if current.as_ref().is_some_and(|c| c.0 == self.engine) {
                *current = None;
            }
        }
        // SAFETY: no longer current, so nothing else uses it; closed once, here.
        unsafe { ls_oboe_close_output(self.engine) };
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
    render: Render,
    on_error: ErrorBox,
) -> Result<(Output, OutputInfo), String> {
    let mut render = Box::new(render);
    let mut on_error = Box::new(on_error);
    let mut result = 0;
    // SAFETY: the boxes live in the returned `Output`, which closes the stream before dropping
    // them.
    let engine = unsafe {
        ls_oboe_open_output(
            device_id.unwrap_or(-1),
            rate as i32,
            channels as i32,
            buffer_frames.map_or(0, |f| f.min(i32::MAX as u32) as i32),
            render_trampoline,
            &mut *render as *mut Render as *mut c_void,
            error_trampoline,
            &mut *on_error as *mut ErrorBox as *mut c_void,
            &mut result,
        )
    };
    if engine.is_null() {
        return Err(result_text(result));
    }
    // SAFETY: a running engine.
    let rate = unsafe { ls_oboe_output_rate(engine) }.max(1) as u32;
    let output = Output {
        engine,
        _render: render,
        _on_error: on_error,
    };
    if let Ok(mut current) = CURRENT.lock() {
        *current = Some(Current(engine));
    }
    Ok((output, OutputInfo { rate }))
}
