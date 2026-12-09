//! The iOS engine as one RemoteIO unit for both directions: each render callback first pulls the
//! input of the same instant (`AudioUnitRender` on the input bus) and then fills the output, so
//! hearing oneself needs no ring between two streams with clocks of their own, and no buffer
//! more than the device's own. Below cpal's smallest buffer (256 frames) iOS also gives 64 or
//! 128 frames here.
//!
//! The work runs in CoreAudio's real-time thread.

use super::ios_session;
use coreaudio::audio_unit::render_callback::{self, data};
use coreaudio::audio_unit::{AudioUnit, Element, IOType, Scope};
use objc2_audio_toolbox::{
    kAudioOutputUnitProperty_EnableIO, kAudioUnitProperty_StreamFormat, AudioUnitRender,
    AudioUnitRenderActionFlags,
};
use objc2_avf_audio::AVAudioSession;
use objc2_core_audio_types::{
    kAudioFormatFlagIsFloat, kAudioFormatFlagIsPacked, kAudioFormatLinearPCM, AudioBuffer,
    AudioBufferList, AudioStreamBasicDescription,
};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};

/// Work in the callback: interleaved input frames (with their channel count) to interleaved
/// output frames (with theirs). The same shape as the Android USB driver's.
pub type HostFn = Box<dyn FnMut(&[f32], usize, &mut [f32], usize) + Send>;

/// The largest callback the input buffer is made for.
const MAX_FRAMES: usize = 4096;

/// Callbacks whose input could not be pulled (they play with silence as input).
pub static DROPOUTS: AtomicU64 = AtomicU64::new(0);

/// The running unit; dropping it stops both directions.
pub struct Duplex {
    _unit: AudioUnit,
}

/// What opened: the rate, the channels both ways, and the device's latencies in seconds.
pub struct Opened {
    pub rate: u32,
    pub frames: u32,
    pub input_channels: usize,
    pub output_channels: usize,
    pub output_latency: f64,
    pub input_latency: f64,
}

/// The raw unit, for pulling the input inside its own callback.
struct Raw(objc2_audio_toolbox::AudioUnit);
// SAFETY: the pointer is only used in the unit's own render callback, while the unit lives.
unsafe impl Send for Raw {}

fn format(rate: u32, channels: usize) -> AudioStreamBasicDescription {
    let bytes = 4 * channels as u32;
    AudioStreamBasicDescription {
        mSampleRate: rate as f64,
        mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        mBytesPerPacket: bytes,
        mFramesPerPacket: 1,
        mBytesPerFrame: bytes,
        mChannelsPerFrame: channels as u32,
        mBitsPerChannel: 32,
        mReserved: 0,
    }
}

fn failed(step: &str, error: impl std::fmt::Debug) -> String {
    crate::trf!(
        "The iOS audio unit could not be started ({}): {:?}",
        "Die iOS-Audioeinheit ließ sich nicht starten ({}): {:?}",
        step,
        error
    )
}

/// Sets the session up (record and play, `rate` and `frames` per callback if given) and says
/// what the device gave: the rate may differ, and the player must be made for the real one.
pub fn configure(rate: Option<u32>, frames: Option<u32>) -> Result<Opened, String> {
    ios_session::prepare()?;
    // SAFETY: the shared session is a process-wide singleton; plain setters and reads.
    unsafe {
        let session = AVAudioSession::sharedInstance();
        let wanted = rate.unwrap_or(48_000) as f64;
        let _ = session.setPreferredSampleRate_error(wanted);
        if let Some(frames) = frames {
            let _ = session.setPreferredIOBufferDuration_error(frames as f64 / wanted);
        }
        let rate = session.sampleRate().round() as u32;
        let buffer = session.IOBufferDuration();
        Ok(Opened {
            rate,
            frames: (buffer * rate as f64).round() as u32,
            input_channels: session.inputNumberOfChannels().max(0) as usize,
            output_channels: session.outputNumberOfChannels().max(1) as usize,
            output_latency: session.outputLatency() + buffer,
            input_latency: session.inputLatency() + buffer,
        })
    }
}

/// Runs `work` for every callback of one RemoteIO unit, input and output together, as
/// `configure` set them up, until the returned unit is dropped.
pub fn start(opened: &Opened, mut work: HostFn) -> Result<Duplex, String> {
    let (rate, input_channels, output_channels) =
        (opened.rate, opened.input_channels, opened.output_channels);
    let mut unit = AudioUnit::new_uninitialized(IOType::RemoteIO).map_err(|e| failed("unit", e))?;
    if input_channels > 0 {
        let on = 1u32;
        unit.set_property(
            kAudioOutputUnitProperty_EnableIO,
            Scope::Input,
            Element::Input,
            Some(&on),
        )
        .map_err(|e| failed("input", e))?;
        unit.set_property(
            kAudioUnitProperty_StreamFormat,
            Scope::Output,
            Element::Input,
            Some(&format(rate, input_channels)),
        )
        .map_err(|e| failed("input format", e))?;
    }
    unit.set_property(
        kAudioUnitProperty_StreamFormat,
        Scope::Input,
        Element::Output,
        Some(&format(rate, output_channels)),
    )
    .map_err(|e| failed("output format", e))?;

    let raw = Raw(*unit.as_ref());
    let mut input = vec![0f32; MAX_FRAMES * input_channels.max(1)];
    let in_ch = input_channels;
    let out_ch = output_channels;
    unit.set_render_callback(move |args: render_callback::Args<data::Raw>| {
        let raw = &raw;
        let frames = args.num_frames.min(MAX_FRAMES);
        let pulled = &mut input[..frames * in_ch];
        if in_ch > 0 {
            let mut list = AudioBufferList {
                mNumberBuffers: 1,
                mBuffers: [AudioBuffer {
                    mNumberChannels: in_ch as u32,
                    mDataByteSize: (pulled.len() * 4) as u32,
                    mData: pulled.as_mut_ptr().cast(),
                }],
            };
            let mut flags = AudioUnitRenderActionFlags(0);
            let mut stamp = args.time_stamp;
            // SAFETY: the unit is alive (this is its callback); the list points at `pulled`,
            // which holds exactly `frames` frames of `in_ch` floats.
            let status = unsafe {
                AudioUnitRender(
                    raw.0,
                    &mut flags,
                    NonNull::from(&mut stamp),
                    1,
                    frames as u32,
                    NonNull::from(&mut list),
                )
            };
            if status != 0 {
                pulled.fill(0.0);
                DROPOUTS.fetch_add(1, Ordering::Relaxed);
            }
        }
        // SAFETY: CoreAudio hands the output buffers for this callback; with the interleaved
        // format set above there is one, of `frames` frames of `out_ch` floats.
        let output = unsafe {
            let list = args.data.data;
            let buffer = &(*list).mBuffers[0];
            if buffer.mData.is_null() {
                return Ok(());
            }
            let len = (buffer.mDataByteSize as usize / 4).min(frames * out_ch);
            std::slice::from_raw_parts_mut(buffer.mData.cast::<f32>(), len)
        };
        work(pulled, in_ch, output, out_ch);
        Ok(())
    })
    .map_err(|e| failed("callback", e))?;
    unit.initialize().map_err(|e| failed("initialize", e))?;
    unit.start().map_err(|e| failed("start", e))?;
    Ok(Duplex { _unit: unit })
}
