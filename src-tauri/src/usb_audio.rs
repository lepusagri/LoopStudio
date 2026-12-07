//! Android: a USB Audio Class 2 driver in the app (prototype), past Android's audio stack.
//!
//! The interface (`src/usbAudio.ts`) gets the device's file descriptor from MainActivity, which
//! opened it through UsbManager and claimed its audio interfaces from the kernel driver. The
//! driver itself is `vendor/usb_audio/usb_audio.c` on libusb (`vendor/libusb`, LGPL-2.1): it
//! streams with isochronous transfers, follows the device's clock through its feedback
//! endpoint and, for now, passes one input straight to the outputs. These commands start and
//! stop it and report its counters. Elsewhere than on Android they answer that it is not there.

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
    /// Gain of the pass-through (1.0).
    gain: Option<f32>,
}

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
        let mut info = vec![0u8; 256];
        // SAFETY: `info` has room for 256 bytes; no process callback (pass-through).
        let result = unsafe {
            ffi::ua_start(
                fd,
                rate as i32,
                packets as i32,
                transfers as i32,
                target as i32,
                None,
                std::ptr::null_mut(),
                input,
                gain,
                info.as_mut_ptr().cast(),
                info.len() as i32,
            )
        };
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

/// Stops the driver (nothing if it does not run).
#[tauri::command]
pub fn usb_audio_stop() {
    #[cfg(target_os = "android")]
    // SAFETY: safe to call at any time.
    unsafe {
        ffi::ua_stop()
    };
}

/// The driver's counters (all zero while it does not run).
#[tauri::command]
pub fn usb_audio_status() -> serde_json::Value {
    #[allow(unused_mut)]
    let mut v = [0i64; 18];
    #[cfg(target_os = "android")]
    // SAFETY: room for the 18 counters asked for.
    unsafe {
        ffi::ua_status(v.as_mut_ptr(), v.len() as i32)
    };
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
    })
}
