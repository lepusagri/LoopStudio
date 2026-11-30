//! Convolution without added latency, for cabinet impulse responses: the response is split into
//! blocks whose spectra are kept; each call transforms the part of the current input block that
//! has arrived so far and adds the earlier blocks' contributions, prepared once per block.
//! After HiFi-LoFi's FFTConvolver (MIT).

use realfft::num_complex::Complex;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};
use std::sync::Arc;

pub struct Convolver {
    block: usize,
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
    /// Spectra of the response's blocks.
    response: Vec<Vec<Complex<f32>>>,
    /// Spectra of the last input blocks, a ring indexed by `current`.
    history: Vec<Vec<Complex<f32>>>,
    current: usize,
    /// Earlier blocks times their response, summed once per block.
    earlier: Vec<Complex<f32>>,
    sum: Vec<Complex<f32>>,
    input: Vec<f32>,
    filled: usize,
    time: Vec<f32>,
    overlap: Vec<f32>,
    forward_scratch: Vec<Complex<f32>>,
    inverse_scratch: Vec<Complex<f32>>,
}

impl Convolver {
    /// A convolver for `response` with blocks of `block` frames (rounded up to a power of 2).
    /// Allocates: not in the callback.
    pub fn new(response: &[f32], block: usize) -> Self {
        let block = block.max(16).next_power_of_two();
        let size = 2 * block;
        let mut planner = RealFftPlanner::<f32>::new();
        let forward = planner.plan_fft_forward(size);
        let inverse = planner.plan_fft_inverse(size);
        let bins = size / 2 + 1;
        let mut forward_scratch = forward.make_scratch_vec();
        let mut time = vec![0f32; size];
        let segments: Vec<Vec<Complex<f32>>> = response
            .chunks(block)
            .map(|part| {
                time.fill(0.0);
                time[..part.len()].copy_from_slice(part);
                let mut spectrum = vec![Complex::default(); bins];
                let _ =
                    forward.process_with_scratch(&mut time, &mut spectrum, &mut forward_scratch);
                spectrum
            })
            .collect();
        let count = segments.len().max(1);
        Self {
            block,
            inverse_scratch: inverse.make_scratch_vec(),
            forward,
            inverse,
            response: segments,
            history: vec![vec![Complex::default(); bins]; count],
            current: 0,
            earlier: vec![Complex::default(); bins],
            sum: vec![Complex::default(); bins],
            input: vec![0.0; block],
            filled: 0,
            time,
            overlap: vec![0.0; block],
            forward_scratch,
        }
    }

    pub fn reset(&mut self) {
        for spectrum in &mut self.history {
            spectrum.fill(Complex::default());
        }
        self.earlier.fill(Complex::default());
        self.input.fill(0.0);
        self.overlap.fill(0.0);
        self.filled = 0;
        self.current = 0;
    }

    /// Convolves `io` in place. Any length; no allocation.
    pub fn process(&mut self, io: &mut [f32]) {
        if self.response.is_empty() {
            io.fill(0.0);
            return;
        }
        let count = self.response.len();
        let scale = 1.0 / (2 * self.block) as f32;
        let mut done = 0;
        while done < io.len() {
            let fresh = self.filled == 0;
            let n = (io.len() - done).min(self.block - self.filled);
            self.input[self.filled..self.filled + n].copy_from_slice(&io[done..done + n]);
            // Spectrum of the current block as far as it has arrived.
            self.time[..self.block].copy_from_slice(&self.input);
            self.time[self.block..].fill(0.0);
            let _ = self.forward.process_with_scratch(
                &mut self.time,
                &mut self.history[self.current],
                &mut self.forward_scratch,
            );
            if fresh {
                self.earlier.fill(Complex::default());
                for i in 1..count {
                    let audio = &self.history[(self.current + i) % count];
                    for ((e, r), a) in self.earlier.iter_mut().zip(&self.response[i]).zip(audio) {
                        *e += r * a;
                    }
                }
            }
            for (((s, e), r), a) in self
                .sum
                .iter_mut()
                .zip(&self.earlier)
                .zip(&self.response[0])
                .zip(&self.history[self.current])
            {
                *s = e + r * a;
            }
            // A real signal's spectrum has no imaginary part at 0 Hz and at Nyquist.
            self.sum[0].im = 0.0;
            if let Some(last) = self.sum.last_mut() {
                last.im = 0.0;
            }
            let _ = self.inverse.process_with_scratch(
                &mut self.sum,
                &mut self.time,
                &mut self.inverse_scratch,
            );
            for i in 0..n {
                let at = self.filled + i;
                io[done + i] = (self.time[at] + self.overlap[at]) * scale;
            }
            self.filled += n;
            if self.filled == self.block {
                self.filled = 0;
                for (o, t) in self.overlap.iter_mut().zip(&self.time[self.block..]) {
                    *o = *t;
                }
                self.input.fill(0.0);
                self.current = if self.current > 0 {
                    self.current - 1
                } else {
                    count - 1
                };
            }
            done += n;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn direct(signal: &[f32], response: &[f32]) -> Vec<f32> {
        (0..signal.len())
            .map(|n| {
                (0..response.len().min(n + 1))
                    .map(|k| signal[n - k] * response[k])
                    .sum()
            })
            .collect()
    }

    #[test]
    fn matches_direct_convolution_in_blocks_of_any_size() {
        let response: Vec<f32> = (0..700)
            .map(|i| ((i as f32) * 0.37).sin() * (-(i as f32) / 150.0).exp())
            .collect();
        let signal: Vec<f32> = (0..3000)
            .map(|i| ((i as f32) * 0.11).sin() + ((i * 7 % 13) as f32 - 6.0) * 0.05)
            .collect();
        let want = direct(&signal, &response);
        for &chunk in &[1usize, 37, 64, 128, 500] {
            let mut convolver = Convolver::new(&response, 64);
            let mut got = signal.clone();
            for part in got.chunks_mut(chunk) {
                convolver.process(part);
            }
            for (i, (g, w)) in got.iter().zip(&want).enumerate() {
                assert!((g - w).abs() < 1e-3, "chunk {chunk}, frame {i}: {g} vs {w}");
            }
        }
    }

    #[test]
    fn a_unit_impulse_passes_the_signal_unchanged() {
        let mut convolver = Convolver::new(&[1.0], 128);
        let mut io: Vec<f32> = (0..300).map(|i| (i as f32 * 0.2).sin()).collect();
        let want = io.clone();
        convolver.process(&mut io);
        assert!(io.iter().zip(&want).all(|(a, b)| (a - b).abs() < 1e-5));
    }
}
