//! The partials in a frame: the peaks of its spectrum. Two strings struck together have no one
//! period for the pitch detection (`pitch`), but each shows by partials of its own.

use realfft::num_complex::Complex;
use realfft::{RealFftPlanner, RealToComplex};
use std::sync::Arc;

const LOWEST_HZ: f32 = 70.0;
const HIGHEST_HZ: f32 = 3000.0;
/// Peaks below this share of the loudest one do not count.
const SHARE: f32 = 0.01;
/// As many are reported.
const MOST: usize = 20;
/// Quieter frames (RMS) are taken as silence.
const SILENCE: f32 = 0.001;

pub struct Partials {
    rate: f32,
    size: usize,
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    padded: Vec<f32>,
    spectrum: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
}

impl Partials {
    pub fn new(rate: u32, size: usize) -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(2 * size);
        let turn = std::f32::consts::TAU / (size - 1) as f32;
        Self {
            rate: rate as f32,
            size,
            window: (0..size)
                .map(|i| 0.5 - 0.5 * (turn * i as f32).cos())
                .collect(),
            padded: fft.make_input_vec(),
            spectrum: fft.make_output_vec(),
            scratch: fft.make_scratch_vec(),
            fft,
        }
    }

    pub fn size(&self) -> usize {
        self.size
    }

    /// The peaks of the newest `size` samples, the loudest first: frequency and share of the
    /// loudest.
    pub fn find(&mut self, samples: &[f32]) -> Vec<(f32, f32)> {
        let frame = &samples[samples.len() - self.size..];
        let energy = frame.iter().map(|x| x * x).sum::<f32>() / self.size as f32;
        if energy.sqrt() < SILENCE {
            return Vec::new();
        }
        for ((to, x), w) in self.padded.iter_mut().zip(frame).zip(&self.window) {
            *to = x * w;
        }
        self.padded[self.size..].fill(0.0);
        if self
            .fft
            .process_with_scratch(&mut self.padded, &mut self.spectrum, &mut self.scratch)
            .is_err()
        {
            return Vec::new();
        }
        let step = self.rate / (2 * self.size) as f32;
        let (from, to) = (
            ((LOWEST_HZ / step) as usize).max(1),
            ((HIGHEST_HZ / step) as usize).min(self.spectrum.len() - 2),
        );
        let level = |i: usize| self.spectrum[i].norm();
        let loudest = (from..=to).map(level).fold(0.0, f32::max).max(1e-9);
        let mut peaks: Vec<(f32, f32)> = (from..=to)
            .filter_map(|i| {
                let here = level(i);
                if here < loudest * SHARE || here <= level(i - 1) || here < level(i + 1) {
                    return None;
                }
                // Between the bins, by a parabola through the logarithms.
                let [a, b, c] = [level(i - 1), here, level(i + 1)].map(|x| x.max(1e-9).ln());
                let bend = a - 2.0 * b + c;
                let off = if bend < 0.0 {
                    0.5 * (a - c) / bend
                } else {
                    0.0
                };
                Some(((i as f32 + off) * step, here / loudest))
            })
            .collect();
        peaks.sort_by(|a, b| b.1.total_cmp(&a.1));
        peaks.truncate(MOST);
        peaks
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_partials_of_two_strings() {
        for rate in [44_100, 48_000] {
            // A third: D4 and F sharp 4, with an overtone each.
            let wanted = [293.66, 369.99, 587.33, 739.99];
            let sound: Vec<f32> = (0..4096)
                .map(|i| {
                    let t = i as f32 / rate as f32;
                    wanted
                        .iter()
                        .enumerate()
                        .map(|(k, hz)| {
                            (std::f32::consts::TAU * hz * t).sin() * 0.1 / (1 + k) as f32
                        })
                        .sum()
                })
                .collect();
            let found = Partials::new(rate, 4096).find(&sound);
            for (hz, peak) in wanted.iter().zip(&found) {
                assert!((peak.0 - hz).abs() < 1.5, "{found:?}");
            }
            assert!((found[0].1 - 1.0).abs() < 0.01);
        }
    }

    #[test]
    fn hears_nothing_in_silence() {
        assert!(Partials::new(48_000, 4096).find(&[0.0; 4096]).is_empty());
    }
}
