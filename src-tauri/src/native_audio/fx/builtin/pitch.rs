//! Pitch shift ("virtual capo"): plays the guitar up to an octave higher or lower. Two ways, as
//! on hardware modelers:
//!
//! - Single notes: finds the pitch (`native_audio::pitch`) and plays the input from a delay line
//!   that is read faster or slower. When the read position has drifted too far it jumps by whole
//!   periods of the note and crossfades, so the two pieces fit together without a seam. Very
//!   little latency and a firm attack; with chords there is no single period and it warbles.
//! - Chords: a phase vocoder. Every frequency band of a short spectrum is moved on its own, so
//!   chords work; the spectrum costs about 20 ms of latency and softens the attack a little.

use super::super::super::pitch::Detector;
use super::super::plugin::{ParamInfo, Plugin};
use realfft::num_complex::Complex;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};
use std::f32::consts::PI;
use std::sync::Arc;

pub const KIND: &str = "pitch";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "semitones",
        name: "Shift",
        min: -12.0,
        max: 12.0,
        default: 0.0,
        unit: "st",
    },
    ParamInfo {
        id: "fine",
        name: "Fine tune",
        min: -50.0,
        max: 50.0,
        default: 0.0,
        unit: "ct",
    },
    ParamInfo {
        id: "mix",
        name: "Mix",
        min: 0.0,
        max: 100.0,
        default: 100.0,
        unit: "%",
    },
    // 0 = single notes, 1 = chords.
    ParamInfo {
        id: "mode",
        name: "Chords",
        min: 0.0,
        max: 1.0,
        default: 1.0,
        unit: "",
    },
];

pub struct Pitch {
    semitones: f64,
    fine: f64,
    mix: f64,
    chords: bool,
    rate: u32,
    mono: Option<Box<Splicer>>,
    poly: Option<Box<Vocoder>>,
    /// The dry signal, delayed by the chord mode's latency so that a mix stays in time.
    dry: Vec<f32>,
    dry_at: usize,
    wet: Vec<f32>,
}

impl Default for Pitch {
    fn default() -> Self {
        Self {
            semitones: PARAMS[0].default,
            fine: PARAMS[1].default,
            mix: PARAMS[2].default,
            chords: PARAMS[3].default >= 0.5,
            rate: 48_000,
            mono: None,
            poly: None,
            dry: Vec::new(),
            dry_at: 0,
            wet: Vec::new(),
        }
    }
}

impl Pitch {
    fn ratio(&self) -> f32 {
        2f64.powf((self.semitones.round() + self.fine / 100.0) / 12.0) as f32
    }
}

impl Plugin for Pitch {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        match id {
            "semitones" => self.semitones = value,
            "fine" => self.fine = value,
            "mix" => self.mix = value,
            "mode" => self.chords = value >= 0.5,
            _ => {}
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        Some(match id {
            "semitones" => self.semitones,
            "fine" => self.fine,
            "mix" => self.mix,
            "mode" => {
                if self.chords {
                    1.0
                } else {
                    0.0
                }
            }
            _ => return None,
        })
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.rate = rate;
        // Only the chosen mode is built: the other would cost memory for nothing.
        if self.chords {
            let vocoder = Vocoder::new(rate);
            self.dry = vec![0.0; vocoder.latency];
            self.poly = Some(Box::new(vocoder));
            self.mono = None;
        } else {
            self.mono = Some(Box::new(Splicer::new(rate)));
            self.poly = None;
            self.dry = vec![0.0; 1];
        }
        self.dry_at = 0;
        self.wet = vec![0.0; 8192];
        Ok(())
    }
    fn reset(&mut self) {
        if let Some(mono) = &mut self.mono {
            mono.reset();
        }
        if let Some(poly) = &mut self.poly {
            poly.reset();
        }
        self.dry.fill(0.0);
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        let ratio = self.ratio();
        // No shift: the guitar passes untouched (and without latency).
        if (ratio - 1.0).abs() < 1e-4 && self.mix >= 100.0 || self.mix <= 0.0 {
            return;
        }
        let wet_share = (self.mix / 100.0) as f32;
        for block in left.chunks_mut(self.wet.len().max(1)) {
            let wet = &mut self.wet[..block.len()];
            if let Some(poly) = &mut self.poly {
                poly.process(block, wet, ratio);
            } else if let Some(mono) = &mut self.mono {
                mono.process(block, wet, ratio);
            } else {
                return;
            }
            let len = self.dry.len();
            for (sample, shifted) in block.iter_mut().zip(wet.iter()) {
                // The dry signal comes out as late as the shifted one.
                let dry = std::mem::replace(&mut self.dry[self.dry_at], *sample);
                let dry = if len > 1 { dry } else { *sample };
                self.dry_at = (self.dry_at + 1) % len;
                *sample = dry * (1.0 - wet_share) + shifted * wet_share;
            }
        }
    }
}

/// Single notes: a delay line read at `ratio`, spliced by whole periods of the note.
struct Splicer {
    rate: f32,
    buffer: Vec<f32>,
    mask: usize,
    write: usize,
    /// Delay of the two read heads behind the write head, in samples.
    delay: [f32; 2],
    active: usize,
    /// Samples into a crossfade from `active` to the other head (none: no crossfade).
    fade: Option<usize>,
    fade_len: usize,
    period: f32,
    detector: Detector,
    history: Vec<f32>,
    since_detect: usize,
}

/// The read heads never come closer to the input than this.
const MIN_DELAY: f32 = 32.0;

impl Splicer {
    fn new(rate: u32) -> Self {
        // About 45 ms of input: enough for the low strings, quick to follow a new note.
        let size = ((rate as f32 * 0.045) as usize).next_power_of_two();
        let buffer = 1usize << 16;
        Self {
            rate: rate as f32,
            buffer: vec![0.0; buffer],
            mask: buffer - 1,
            write: 0,
            delay: [MIN_DELAY; 2],
            active: 0,
            fade: None,
            fade_len: 1,
            period: rate as f32 * 0.01,
            detector: Detector::new(rate, size),
            history: vec![0.0; size],
            since_detect: 0,
        }
    }

    fn reset(&mut self) {
        self.buffer.fill(0.0);
        self.history.fill(0.0);
        self.delay = [MIN_DELAY; 2];
        self.fade = None;
        self.period = self.rate * 0.01;
    }

    /// Reads the delay line `delay` samples behind the newest input (linear interpolation).
    fn read(&self, delay: f32) -> f32 {
        let position = self.write as f32 - delay;
        let base = position.floor();
        let frac = position - base;
        let i = base as isize as usize & self.mask;
        let a = self.buffer[i];
        let b = self.buffer[(i + 1) & self.mask];
        a + (b - a) * frac
    }

    fn process(&mut self, input: &[f32], output: &mut [f32], ratio: f32) {
        // The note's period, from the newest input (a block late at most).
        let size = self.history.len();
        let take = input.len().min(size);
        self.history.copy_within(take.., 0);
        self.history[size - take..].copy_from_slice(&input[input.len() - take..]);
        self.since_detect += input.len();
        if self.since_detect >= size / 4 {
            self.since_detect = 0;
            if let Some(found) = self.detector.detect(&self.history) {
                self.period = self.rate / found.hz;
            }
        }
        // A grain of at least one period and at least 10 ms, so that splices stay rare.
        let grain = self.period.max(self.rate * 0.01);
        let fade_len = (self.period as usize).clamp(64, 1024);
        // Reading faster, the fading head comes closer during the crossfade: start early enough.
        let margin = fade_len as f32 * (ratio - 1.0).max(0.0);
        let step = 1.0 - ratio;
        for (x, y) in input.iter().zip(output.iter_mut()) {
            self.buffer[self.write & self.mask] = *x;
            self.write = self.write.wrapping_add(1);
            let a = self.active;
            if self.fade.is_none() {
                let d = self.delay[a];
                let jump = if ratio > 1.0 && d < MIN_DELAY + margin + 1.0 {
                    // Read too close to the input: back by whole periods.
                    let periods = ((grain + MIN_DELAY + margin - d) / self.period)
                        .ceil()
                        .max(1.0);
                    Some(d + periods * self.period)
                } else if ratio < 1.0 && d > MIN_DELAY + grain + self.period {
                    // Fallen too far behind: forward by whole periods.
                    let periods = ((d - MIN_DELAY) / self.period).floor().max(1.0);
                    Some(d - periods * self.period)
                } else {
                    None
                };
                if let Some(target) = jump {
                    self.delay[1 - a] = target.clamp(MIN_DELAY, (self.buffer.len() - 4) as f32);
                    self.fade_len = fade_len;
                    self.fade = Some(0);
                }
            }
            *y = match self.fade {
                Some(n) => {
                    let share = n as f32 / self.fade_len as f32;
                    let out = self.read(self.delay[a]) * (1.0 - share)
                        + self.read(self.delay[1 - a]) * share;
                    self.delay[1 - a] += step;
                    if n + 1 >= self.fade_len {
                        self.fade = None;
                        self.active = 1 - a;
                    } else {
                        self.fade = Some(n + 1);
                    }
                    out
                }
                None => self.read(self.delay[a]),
            };
            self.delay[a] = (self.delay[a] + step).max(1.0);
        }
    }
}

/// Chords: a phase vocoder that moves each frequency band (after S. M. Bernsee).
struct Vocoder {
    size: usize,
    step: usize,
    overlap: usize,
    latency: usize,
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
    scratch: Vec<Complex<f32>>,
    window: Vec<f32>,
    in_fifo: Vec<f32>,
    out_fifo: Vec<f32>,
    accumulator: Vec<f32>,
    frame: Vec<f32>,
    spectrum: Vec<Complex<f32>>,
    last_phase: Vec<f32>,
    sum_phase: Vec<f32>,
    magnitude: Vec<f32>,
    frequency: Vec<f32>,
    out_magnitude: Vec<f32>,
    out_frequency: Vec<f32>,
    rover: usize,
}

impl Vocoder {
    fn new(rate: u32) -> Self {
        // About 21 ms of spectrum: 1024 at 44.1 and 48 kHz.
        let size = ((rate as f32 * 0.021) as usize)
            .next_power_of_two()
            .max(512);
        let overlap = 8;
        let step = size / overlap;
        let latency = size - step;
        let mut planner = RealFftPlanner::<f32>::new();
        let forward = planner.plan_fft_forward(size);
        let inverse = planner.plan_fft_inverse(size);
        let scratch =
            vec![Complex::default(); forward.get_scratch_len().max(inverse.get_scratch_len())];
        let bins = size / 2 + 1;
        let window = (0..size)
            .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / size as f32).cos())
            .collect();
        Self {
            size,
            step,
            overlap,
            latency,
            frame: forward.make_input_vec(),
            spectrum: forward.make_output_vec(),
            forward,
            inverse,
            scratch,
            window,
            in_fifo: vec![0.0; size],
            out_fifo: vec![0.0; size],
            accumulator: vec![0.0; 2 * size],
            last_phase: vec![0.0; bins],
            sum_phase: vec![0.0; bins],
            magnitude: vec![0.0; bins],
            frequency: vec![0.0; bins],
            out_magnitude: vec![0.0; bins],
            out_frequency: vec![0.0; bins],
            rover: latency,
        }
    }

    fn reset(&mut self) {
        self.in_fifo.fill(0.0);
        self.out_fifo.fill(0.0);
        self.accumulator.fill(0.0);
        self.last_phase.fill(0.0);
        self.sum_phase.fill(0.0);
        self.rover = self.latency;
    }

    fn process(&mut self, input: &[f32], output: &mut [f32], ratio: f32) {
        for (x, y) in input.iter().zip(output.iter_mut()) {
            self.in_fifo[self.rover] = *x;
            *y = self.out_fifo[self.rover - self.latency];
            self.rover += 1;
            if self.rover >= self.size {
                self.rover = self.latency;
                self.frame_done(ratio);
            }
        }
    }

    fn frame_done(&mut self, ratio: f32) {
        let size = self.size;
        let bins = size / 2 + 1;
        let expected = 2.0 * PI * self.step as f32 / size as f32;
        let overlap = self.overlap as f32;

        // Analysis: each band's magnitude and true frequency (in bins) from its phase advance.
        for i in 0..size {
            self.frame[i] = self.in_fifo[i] * self.window[i];
        }
        if self
            .forward
            .process_with_scratch(&mut self.frame, &mut self.spectrum, &mut self.scratch)
            .is_err()
        {
            return;
        }
        for k in 0..bins {
            let bin = self.spectrum[k];
            let phase = bin.im.atan2(bin.re);
            let mut delta = phase - self.last_phase[k] - k as f32 * expected;
            self.last_phase[k] = phase;
            delta -= 2.0 * PI * (delta / (2.0 * PI)).round();
            self.magnitude[k] = bin.norm();
            self.frequency[k] = k as f32 + delta * overlap / (2.0 * PI);
        }

        // Every band moves to `ratio` times its frequency.
        self.out_magnitude.fill(0.0);
        self.out_frequency.fill(0.0);
        for k in 0..bins {
            let target = (k as f32 * ratio).round() as usize;
            if target < bins {
                self.out_magnitude[target] += self.magnitude[k];
                self.out_frequency[target] = self.frequency[k] * ratio;
            }
        }

        // Synthesis: phases advanced by each band's new frequency.
        for k in 0..bins {
            self.sum_phase[k] += 2.0 * PI * self.out_frequency[k] / overlap;
            self.sum_phase[k] %= 2.0 * PI;
            let (sin, cos) = self.sum_phase[k].sin_cos();
            self.spectrum[k] =
                Complex::new(self.out_magnitude[k] * cos, self.out_magnitude[k] * sin);
        }
        self.spectrum[0].im = 0.0;
        self.spectrum[bins - 1].im = 0.0;
        if self
            .inverse
            .process_with_scratch(&mut self.spectrum, &mut self.frame, &mut self.scratch)
            .is_err()
        {
            return;
        }
        // Hann twice, overlapping `overlap` times, sums to 3/8 of `overlap`.
        let scale = 1.0 / (size as f32 * overlap * 0.375);
        for i in 0..size {
            self.accumulator[i] += self.window[i] * self.frame[i] * scale;
        }
        let step = self.step;
        self.out_fifo[..step].copy_from_slice(&self.accumulator[..step]);
        self.accumulator.copy_within(step.., 0);
        let len = self.accumulator.len();
        self.accumulator[len - step..].fill(0.0);
        self.in_fifo.copy_within(step.., 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_audio::pitch::Detector;
    use std::f32::consts::TAU;

    fn tone(hz: f32, rate: u32, seconds: f32) -> Vec<f32> {
        (0..(rate as f32 * seconds) as usize)
            .map(|i| {
                let t = i as f32 / rate as f32;
                (1..=4)
                    .map(|k| (TAU * hz * k as f32 * t).sin() * 0.3 / k as f32)
                    .sum()
            })
            .collect()
    }

    fn shifted(mode: f64, semitones: f64, input: &[f32], rate: u32) -> Vec<f32> {
        let mut pitch = Pitch::default();
        pitch.set_param("mode", mode);
        pitch.set_param("semitones", semitones);
        pitch.activate(rate).unwrap();
        let mut left = input.to_vec();
        let mut right = vec![0.0; left.len()];
        for (l, r) in left.chunks_mut(256).zip(right.chunks_mut(256)) {
            pitch.process(l, r);
        }
        left
    }

    fn cents(found: f32, expected: f32) -> f32 {
        1200.0 * (found / expected).log2()
    }

    #[test]
    fn both_modes_move_a_note_by_the_semitones() {
        let rate = 48_000;
        let input = tone(220.0, rate, 1.0);
        let mut detector = Detector::new(rate, 4096);
        for mode in [0.0, 1.0] {
            for semitones in [-5.0, -1.0, 2.0, 7.0] {
                let out = shifted(mode, semitones, &input, rate);
                let tail = &out[out.len() - 4096..];
                let found = detector.detect(tail).expect("a pitch");
                let expected = 220.0 * 2f32.powf(semitones as f32 / 12.0);
                assert!(
                    cents(found.hz, expected).abs() < 10.0,
                    "mode {mode}, {semitones} st: {} Hz, expected {expected}",
                    found.hz
                );
                let rms = (tail.iter().map(|x| x * x).sum::<f32>() / tail.len() as f32).sqrt();
                assert!(
                    rms > 0.1 && rms < 0.4,
                    "mode {mode}, {semitones} st: level {rms}"
                );
            }
        }
    }

    #[test]
    fn no_shift_passes_the_guitar_untouched() {
        let rate = 48_000;
        let input = tone(110.0, rate, 0.2);
        for mode in [0.0, 1.0] {
            assert_eq!(shifted(mode, 0.0, &input, rate), input);
        }
    }

    #[test]
    fn single_notes_splice_without_clicks() {
        let rate = 48_000;
        let input: Vec<f32> = (0..rate as usize)
            .map(|i| (TAU * 196.0 * i as f32 / rate as f32).sin() * 0.5)
            .collect();
        for semitones in [-2.0, 3.0] {
            let out = shifted(0.0, semitones, &input, rate);
            // A pure tone moved by a few semitones changes by little from sample to sample.
            let jump = out[rate as usize / 4..]
                .windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .fold(0.0f32, f32::max);
            let slope = TAU * 196.0 * 2f32.powf(semitones as f32 / 12.0) / rate as f32 * 0.5;
            assert!(
                jump < 3.0 * slope,
                "{semitones} st: jump {jump}, slope {slope}"
            );
        }
    }
}
