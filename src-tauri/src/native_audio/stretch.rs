//! Signalsmith Stretch (MIT, vendored in `vendor/signalsmith`) for the native audio engine:
//! tempo without pitch change and pitch shift, the same algorithm the browser engine runs as
//! WebAssembly. Built by `build.rs` with the C++ wrapper of the `signalsmith-stretch` crate,
//! declared here by hand so no `bindgen`/LLVM is needed (also for Android).

use std::os::raw::{c_float, c_int};

#[repr(C)]
struct Handle {
    _private: [u8; 0],
}

extern "C" {
    fn signalsmith_stretch_create_preset_default(
        channels: c_int,
        sample_rate: c_float,
    ) -> *mut Handle;
    fn signalsmith_stretch_destroy(handle: *mut Handle);
    fn signalsmith_stretch_reset(handle: *mut Handle);
    fn signalsmith_stretch_input_latency(handle: *mut Handle) -> usize;
    fn signalsmith_stretch_output_latency(handle: *mut Handle) -> usize;
    fn signalsmith_stretch_set_transpose_factor(
        handle: *mut Handle,
        multiplier: c_float,
        tonality_limit: c_float,
    );
    fn signalsmith_stretch_seek(handle: *mut Handle, input: *mut c_float, frames: usize, rate: f64);
    fn signalsmith_stretch_process(
        handle: *mut Handle,
        input: *mut c_float,
        input_frames: usize,
        output: *mut c_float,
        output_frames: usize,
    );
}

/// One stretcher for `channels` interleaved channels.
pub struct Stretch {
    handle: *mut Handle,
    channels: usize,
}

// The handle is used by one thread at a time (the audio callback owns it).
unsafe impl Send for Stretch {}

impl Stretch {
    pub fn new(channels: usize, sample_rate: u32) -> Self {
        assert!(channels > 0);
        let handle = unsafe {
            signalsmith_stretch_create_preset_default(channels as c_int, sample_rate as c_float)
        };
        assert!(!handle.is_null());
        Self { handle, channels }
    }
    pub fn reset(&mut self) {
        unsafe { signalsmith_stretch_reset(self.handle) }
    }
    /// Input frames between the input position and the output it produces.
    pub fn input_latency(&self) -> usize {
        unsafe { signalsmith_stretch_input_latency(self.handle) }
    }
    /// Output frames the result trails behind.
    pub fn output_latency(&self) -> usize {
        unsafe { signalsmith_stretch_output_latency(self.handle) }
    }
    /// Frequency multiplier (1 = unchanged); the tonality limit is the library's default.
    pub fn set_transpose(&mut self, multiplier: f32) {
        unsafe { signalsmith_stretch_set_transpose_factor(self.handle, multiplier, 0.0) }
    }
    /// Pre-roll: the input leading up to the position playback starts from.
    pub fn seek(&mut self, input: &mut [f32], rate: f64) {
        let frames = input.len() / self.channels;
        unsafe { signalsmith_stretch_seek(self.handle, input.as_mut_ptr(), frames, rate) }
    }
    /// Stretches `input` (interleaved) into `output` (interleaved); the frame counts set the ratio.
    pub fn process(&mut self, input: &mut [f32], output: &mut [f32]) {
        let input_frames = input.len() / self.channels;
        let output_frames = output.len() / self.channels;
        unsafe {
            signalsmith_stretch_process(
                self.handle,
                input.as_mut_ptr(),
                input_frames,
                output.as_mut_ptr(),
                output_frames,
            )
        }
    }
}

impl Drop for Stretch {
    fn drop(&mut self) {
        unsafe { signalsmith_stretch_destroy(self.handle) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stretches_a_tone_to_twice_the_length_at_the_same_pitch() {
        let rate = 44_100;
        let mut stretch = Stretch::new(1, rate);
        let tone = |i: usize| (i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin() * 0.5;
        let mut input: Vec<f32> = (0..rate as usize).map(tone).collect();
        let mut output = vec![0f32; 2 * rate as usize];
        stretch.process(&mut input, &mut output);
        // Count zero crossings in the second half: same pitch means the same crossings per second.
        let half = &output[rate as usize / 2..rate as usize * 3 / 2];
        let crossings = half
            .windows(2)
            .filter(|w| (w[0] < 0.0) != (w[1] < 0.0))
            .count();
        assert!(
            (860..=900).contains(&crossings),
            "{crossings} crossings in 1 s"
        );
    }
}
