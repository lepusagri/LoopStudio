//! Pitch detection for single notes (the tuner, and later the pitch block's single-note mode):
//! the McLeod pitch method. The normalised square difference function (NSDF) of a frame is
//! worked out through its autocorrelation by FFT; the first peak close to the highest one gives
//! the period, refined between samples by a parabola. Not for chords: they have no one period.

use realfft::num_complex::Complex;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};
use std::sync::Arc;

/// The lowest pitch looked for: below a five-string bass's low B (30.9 Hz).
pub const MIN_HZ: f32 = 28.0;
/// The highest pitch looked for: above the 24th fret of a guitar's high E (1319 Hz).
pub const MAX_HZ: f32 = 1500.0;
/// Quieter frames (RMS) are taken as silence.
const SILENCE: f32 = 0.002;
/// A peak counts once it reaches this share of the highest one (MPM's constant k).
const PEAK_SHARE: f32 = 0.9;
/// Below this clarity the frame holds no clear pitch (noise, a chord, the attack).
const MIN_CLARITY: f32 = 0.6;

/// A pitch found in one frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pitch {
    pub hz: f32,
    /// How periodic the frame is, 0 to 1 (the NSDF's value at the chosen peak).
    pub clarity: f32,
}

/// The frame length for `rate`: at least about 85 ms, so that the lowest pitch fits more than
/// twice (4096 at 44.1 and 48 kHz).
pub fn frame_size(rate: u32) -> usize {
    ((rate as f32 * 0.085) as usize)
        .next_power_of_two()
        .max(1024)
}

pub struct Detector {
    rate: f32,
    size: usize,
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
    padded: Vec<f32>,
    spectrum: Vec<Complex<f32>>,
    correlation: Vec<f32>,
    centered: Vec<f32>,
    nsdf: Vec<f32>,
    /// Work space of the FFTs, so that `detect` never allocates (the pitch block calls it on
    /// the audio thread).
    scratch: Vec<Complex<f32>>,
}

impl Detector {
    /// A detector for frames of `size` samples at `rate`.
    pub fn new(rate: u32, size: usize) -> Self {
        let mut planner = RealFftPlanner::<f32>::new();
        let forward = planner.plan_fft_forward(2 * size);
        let inverse = planner.plan_fft_inverse(2 * size);
        let scratch =
            vec![Complex::default(); forward.get_scratch_len().max(inverse.get_scratch_len())];
        Self {
            scratch,
            rate: rate as f32,
            size,
            padded: forward.make_input_vec(),
            spectrum: forward.make_output_vec(),
            correlation: inverse.make_output_vec(),
            forward,
            inverse,
            centered: vec![0.0; size],
            nsdf: vec![0.0; size],
        }
    }

    pub fn size(&self) -> usize {
        self.size
    }

    /// The pitch of `frame` (`size` samples), or none for silence or no clear pitch.
    pub fn detect(&mut self, frame: &[f32]) -> Option<Pitch> {
        let n = self.size;
        if frame.len() < n {
            return None;
        }
        let frame = &frame[frame.len() - n..];
        let mean = frame.iter().sum::<f32>() / n as f32;
        let mut energy = 0.0f32;
        for (c, &x) in self.centered.iter_mut().zip(frame) {
            *c = x - mean;
            energy += *c * *c;
        }
        if (energy / n as f32).sqrt() < SILENCE {
            return None;
        }

        // Autocorrelation r(tau) by FFT of the zero-padded frame.
        self.padded[..n].copy_from_slice(&self.centered);
        self.padded[n..].fill(0.0);
        self.forward
            .process_with_scratch(&mut self.padded, &mut self.spectrum, &mut self.scratch)
            .ok()?;
        for bin in self.spectrum.iter_mut() {
            *bin = Complex::new(bin.norm_sqr(), 0.0);
        }
        self.inverse
            .process_with_scratch(&mut self.spectrum, &mut self.correlation, &mut self.scratch)
            .ok()?;

        // NSDF: n(tau) = 2 r(tau) / m(tau), m(tau) the energy of both overlapping parts.
        let min_tau = ((self.rate / MAX_HZ) as usize).max(2);
        // Past half the frame the overlap gets too short to be trusted.
        let max_tau = ((self.rate / MIN_HZ) as usize).min(n / 2);
        let mut m = 2.0 * energy;
        let scale = 1.0 / (2 * n) as f32;
        for tau in 0..=max_tau {
            if tau > 0 {
                let a = self.centered[tau - 1];
                let b = self.centered[n - tau];
                m -= a * a + b * b;
            }
            let r = self.correlation[tau] * scale;
            self.nsdf[tau] = if m > 1e-9 { 2.0 * r / m } else { 0.0 };
        }

        // Key maxima: the highest point between each upward and the next downward zero crossing.
        let mut peaks: [(usize, f32); 32] = [(0, 0.0); 32];
        let mut count = 0;
        let mut tau = 1;
        while tau <= max_tau && self.nsdf[tau] > 0.0 {
            tau += 1;
        }
        while tau <= max_tau && count < peaks.len() {
            while tau <= max_tau && self.nsdf[tau] <= 0.0 {
                tau += 1;
            }
            let mut best = (0usize, f32::MIN);
            while tau <= max_tau && self.nsdf[tau] > 0.0 {
                if self.nsdf[tau] > best.1 {
                    best = (tau, self.nsdf[tau]);
                }
                tau += 1;
            }
            if best.0 >= min_tau && best.0 < max_tau {
                peaks[count] = best;
                count += 1;
            }
        }
        let peaks = &peaks[..count];
        let highest = peaks.iter().map(|p| p.1).fold(0.0f32, f32::max);
        if highest < MIN_CLARITY {
            return None;
        }
        let &(tau, value) = peaks.iter().find(|p| p.1 >= PEAK_SHARE * highest)?;

        // Between samples: the vertex of the parabola through the peak and its neighbours.
        let (left, right) = (self.nsdf[tau - 1], self.nsdf[tau + 1]);
        let bend = left - 2.0 * value + right;
        let shift = if bend.abs() > 1e-9 {
            (0.5 * (left - right) / bend).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        let period = tau as f32 + shift;
        let clarity = (value - 0.25 * (left - right) * shift).min(1.0);
        Some(Pitch {
            hz: self.rate / period,
            clarity,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    /// A plucked-string-like tone: a fundamental and decaying overtones.
    fn tone(hz: f32, rate: u32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|i| {
                let t = i as f32 / rate as f32;
                (1..=6)
                    .map(|k| (TAU * hz * k as f32 * t).sin() * 0.3 / k as f32)
                    .sum()
            })
            .collect()
    }

    fn cents(found: f32, expected: f32) -> f32 {
        1200.0 * (found / expected).log2()
    }

    #[test]
    fn finds_guitar_and_bass_strings_within_a_cent() {
        let rate = 48_000;
        let size = frame_size(rate);
        assert_eq!(size, 4096);
        let mut detector = Detector::new(rate, size);
        for hz in [
            41.2, 55.0, 61.74, 82.41, 110.0, 146.83, 196.0, 246.94, 329.63, 880.0,
        ] {
            let pitch = detector.detect(&tone(hz, rate, size)).expect("a pitch");
            assert!(
                cents(pitch.hz, hz).abs() < 1.0,
                "{hz} Hz found as {}",
                pitch.hz
            );
            assert!(pitch.clarity > 0.9);
        }
    }

    #[test]
    fn a_detuned_string_shows_its_cents() {
        let rate = 44_100;
        let size = frame_size(rate);
        let mut detector = Detector::new(rate, size);
        let hz = 110.0 * 2f32.powf(-18.0 / 1200.0);
        let pitch = detector.detect(&tone(hz, rate, size)).unwrap();
        assert!((cents(pitch.hz, 110.0) + 18.0).abs() < 1.0);
    }

    #[test]
    fn silence_and_noise_have_no_pitch() {
        let rate = 48_000;
        let size = frame_size(rate);
        let mut detector = Detector::new(rate, size);
        assert_eq!(detector.detect(&vec![0.0; size]), None);
        let mut seed = 1u32;
        let noise: Vec<f32> = (0..size)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5
            })
            .collect();
        assert_eq!(detector.detect(&noise), None);
    }
}
