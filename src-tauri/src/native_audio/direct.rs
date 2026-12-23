//! A song at its own tempo and pitch without the stretcher: only the sample rate is converted
//! (windowed sinc). It plays what the stretcher was given, as far back as the stretcher's
//! latency, so both sound at the same place and one can take over from the other.

use std::ffi::c_int;

extern "C" {
    /// `csrc/weighted_sum.c`
    fn ls_weighted_sum(
        factors: *const f32,
        taps: c_int,
        input: *const f32,
        channels: c_int,
        out: *mut f32,
    );
}

/// Input frames each output frame is made of.
const TAPS: usize = 32;
/// Most positions between two input frames; the common rates need 160 or 147.
const MAX_PHASES: usize = 1024;

/// The last input of one stretcher, and the converter reading from it.
pub struct Direct {
    channels: usize,
    /// Input frames per output frame.
    ratio: f64,
    phases: usize,
    /// `TAPS` factors for every phase; empty at equal rates (frames are copied).
    kernel: Vec<f32>,
    /// Interleaved input, the newest last; the oldest are dropped in bulk.
    history: Vec<f32>,
    /// Frames to keep.
    keep: usize,
}

fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

/// Modified Bessel function of order 0, for the Kaiser window.
fn bessel(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    for k in 1..32 {
        term *= (x / (2.0 * k as f64)).powi(2);
        sum += term;
    }
    sum
}

fn kernel(phases: usize, cutoff: f64) -> Vec<f32> {
    const BETA: f64 = 7.0;
    let half = TAPS as f64 / 2.0;
    let mut all = Vec::with_capacity(phases * TAPS);
    for phase in 0..phases {
        let row: Vec<f64> = (0..TAPS)
            .map(|tap| {
                let x = tap as f64 - (half - 1.0) - phase as f64 / phases as f64;
                let sinc = if x.abs() < 1e-9 {
                    cutoff
                } else {
                    (std::f64::consts::PI * cutoff * x).sin() / (std::f64::consts::PI * x)
                };
                let window = (1.0 - (x / half).powi(2)).max(0.0).sqrt();
                sinc * bessel(BETA * window) / bessel(BETA)
            })
            .collect();
        let sum: f64 = row.iter().sum();
        all.extend(row.iter().map(|v| (v / sum) as f32));
    }
    all
}

impl Direct {
    /// For `channels` at `rate`, heard at `device_rate`; keeps the last `keep` frames.
    pub fn new(channels: usize, rate: u32, device_rate: u32, keep: usize) -> Self {
        let phases = (device_rate / gcd(rate, device_rate).max(1)) as usize;
        let phases = phases.clamp(1, MAX_PHASES);
        let cutoff = 0.96 * (device_rate as f64 / rate as f64).min(1.0);
        Self {
            channels,
            ratio: rate as f64 / device_rate as f64,
            phases,
            kernel: if rate == device_rate {
                Vec::new()
            } else {
                kernel(phases, cutoff)
            },
            history: Vec::new(),
            keep: keep + TAPS,
        }
    }

    pub fn clear(&mut self) {
        self.history.clear();
    }

    /// The next input (interleaved), as the stretcher gets it.
    pub fn push(&mut self, input: &[f32]) {
        let keep = self.keep * self.channels;
        if self.history.len() > 2 * keep {
            let drop = self.history.len() - keep;
            self.history.drain(..drop);
        }
        self.history.extend_from_slice(input);
    }

    /// The last `frames` input frames (silence where there were none).
    pub fn recent(&self, frames: usize) -> Vec<f32> {
        let wanted = frames * self.channels;
        let have = wanted.min(self.history.len());
        let mut out = vec![0.0; wanted - have];
        out.extend_from_slice(&self.history[self.history.len() - have..]);
        out
    }

    /// Fills `out` (interleaved), its first frame `back` input frames before the end of the
    /// input so far.
    pub fn render(&self, back: f64, out: &mut [f32]) {
        let n = self.channels;
        let start = (self.history.len() / n) as f64 - back;
        let row = |at: i64| -> Option<&[f32]> {
            let at = usize::try_from(at).ok()? * n;
            self.history.get(at..at + n)
        };
        for (i, frame) in out.chunks_exact_mut(n).enumerate() {
            let at = ((start + i as f64 * self.ratio) * self.phases as f64).round() as i64;
            let phases = self.phases as i64;
            let (whole, phase) = (at.div_euclid(phases), at.rem_euclid(phases) as usize);
            frame.fill(0.0);
            if self.kernel.is_empty() {
                if let Some(input) = row(whole) {
                    frame.copy_from_slice(input);
                }
                continue;
            }
            let factors = &self.kernel[phase * TAPS..(phase + 1) * TAPS];
            let first = whole - (TAPS as i64 / 2 - 1);
            let from = usize::try_from(first).ok().map(|f| f * n);
            match from.and_then(|from| self.history.get(from..from + TAPS * n)) {
                // SAFETY: `factors` holds TAPS values, `block` TAPS frames of `n` and `frame` n.
                Some(block) => unsafe {
                    ls_weighted_sum(
                        factors.as_ptr(),
                        TAPS as c_int,
                        block.as_ptr(),
                        n as c_int,
                        frame.as_mut_ptr(),
                    )
                },
                None => {
                    for (tap, factor) in factors.iter().enumerate() {
                        if let Some(input) = row(first + tap as i64) {
                            for (sum, value) in frame.iter_mut().zip(input) {
                                *sum += factor * value;
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tone at 44.1 kHz stays the same tone at 48 kHz, also across the pushes.
    #[test]
    fn converts_a_tone_without_changing_it() {
        for (hz, limit) in [(440.0, 1e-3), (5_000.0, 1e-3), (15_000.0, 1e-2)] {
            let tone = |t: f64| ((t * hz * std::f64::consts::TAU).sin() * 0.5) as f32;
            let mut direct = Direct::new(2, 44_100, 48_000, 4000);
            let (mut pushed, mut due, mut played) = (0usize, 0f64, 0usize);
            let back = 3000.0;
            let mut worst = 0f32;
            for _ in 0..100 {
                let before = due;
                due += 512.0 * 44_100.0 / 48_000.0;
                let take = due.floor() as usize;
                due -= take as f64;
                let input: Vec<f32> = (pushed..pushed + take)
                    .flat_map(|f| [tone(f as f64 / 44_100.0), 0.25])
                    .collect();
                direct.push(&input);
                pushed += take;
                let mut out = vec![0f32; 1024];
                direct.render(back + take as f64 - before, &mut out);
                for frame in out.chunks_exact(2) {
                    let t = played as f64 / 48_000.0 - back / 44_100.0;
                    if t > 0.01 {
                        worst = worst.max((frame[0] - tone(t)).abs());
                        worst = worst.max((frame[1] - 0.25).abs());
                    }
                    played += 1;
                }
            }
            assert!(worst < limit, "{hz} Hz: {worst}");
        }
    }

    #[test]
    fn equal_rates_copy() {
        let mut direct = Direct::new(1, 48_000, 48_000, 100);
        let input: Vec<f32> = (0..100).map(|i| i as f32).collect();
        direct.push(&input);
        let mut out = vec![0f32; 10];
        direct.render(50.0, &mut out);
        assert_eq!(out, input[50..60]);
    }
}
