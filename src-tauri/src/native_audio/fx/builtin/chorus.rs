//! Stereo chorus in the manner of a bucket-brigade pedal: a short delay per side whose length a
//! slow sine sways (the right side a quarter turn behind the left), its sound somewhat darker and
//! gently saturated, mixed with the dry signal.

use super::super::plugin::{soft_clip, ParamInfo, Plugin};
use std::f64::consts::TAU;

pub const KIND: &str = "chorus";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "rate",
        name: "Rate",
        min: 0.1,
        max: 5.0,
        default: 0.8,
        unit: "Hz",
    },
    ParamInfo {
        id: "depth",
        name: "Depth",
        min: 0.0,
        max: 100.0,
        default: 50.0,
        unit: "%",
    },
    ParamInfo {
        id: "mix",
        name: "Mix",
        min: 0.0,
        max: 100.0,
        default: 50.0,
        unit: "%",
    },
];

/// The delay the sine sways around, and how far it sways at full depth, in seconds.
const CENTER: f64 = 0.008;
const SWING: f64 = 0.004;
/// The right side's sine is this much of a turn behind the left one.
const SPREAD: f64 = 0.25;
/// The wet signal's high cut, in Hz: bucket-brigade chips lose the top end.
const WET_CUT_HZ: f64 = 7_000.0;

#[derive(Default)]
struct Line {
    buffer: Vec<f32>,
    at: usize,
    /// The high cut's memory.
    low: f32,
}

impl Line {
    /// Writes `x` and reads the signal `delay` samples ago (fractional, linear in between).
    #[inline]
    fn tick(&mut self, x: f32, delay: f64) -> f32 {
        let len = self.buffer.len();
        self.buffer[self.at] = x;
        let back = delay.clamp(1.0, (len - 2) as f64);
        let whole = back.floor() as usize;
        let frac = (back - whole as f64) as f32;
        let a = self.buffer[(self.at + len - whole) % len];
        let b = self.buffer[(self.at + len - whole - 1) % len];
        self.at = (self.at + 1) % len;
        a + (b - a) * frac
    }

    /// `x` through a one-pole high cut with coefficient `cut`.
    #[inline]
    fn darken(&mut self, x: f32, cut: f32) -> f32 {
        self.low += (x - self.low) * cut;
        self.low
    }
}

pub struct Chorus {
    rate: f64,
    depth: f64,
    mix: f64,
    sample_rate: f64,
    /// The sine's position, in turns (0 to 1).
    phase: f64,
    lines: [Line; 2],
}

impl Default for Chorus {
    fn default() -> Self {
        Self {
            rate: PARAMS[0].default,
            depth: PARAMS[1].default,
            mix: PARAMS[2].default,
            sample_rate: 0.0,
            phase: 0.0,
            lines: [Line::default(), Line::default()],
        }
    }
}

impl Plugin for Chorus {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn stereo(&self) -> bool {
        true
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        match id {
            "rate" => self.rate = value,
            "depth" => self.depth = value,
            "mix" => self.mix = value,
            _ => {}
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        match id {
            "rate" => Some(self.rate),
            "depth" => Some(self.depth),
            "mix" => Some(self.mix),
            _ => None,
        }
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.sample_rate = rate as f64;
        let len = ((CENTER + SWING) * self.sample_rate) as usize + 4;
        self.lines = [
            Line {
                buffer: vec![0.0; len],
                ..Default::default()
            },
            Line {
                buffer: vec![0.0; len],
                ..Default::default()
            },
        ];
        self.phase = 0.0;
        Ok(())
    }
    fn reset(&mut self) {
        for line in &mut self.lines {
            line.buffer.fill(0.0);
            line.low = 0.0;
        }
    }
    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.lines[0].buffer.is_empty() {
            return;
        }
        let wet = (self.mix / 100.0) as f32;
        let dry = 1.0 - wet;
        let step = self.rate / self.sample_rate;
        let center = CENTER * self.sample_rate;
        let swing = SWING * self.sample_rate * self.depth / 100.0;
        let cut = (1.0 - (-TAU * WET_CUT_HZ / self.sample_rate).exp()) as f32;
        let [l_line, r_line] = &mut self.lines;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let l_delay = center + swing * (TAU * self.phase).sin();
            let r_delay = center + swing * (TAU * (self.phase - SPREAD)).sin();
            let out_l = l_line.tick(*l, l_delay);
            let out_r = r_line.tick(*r, r_delay);
            let out_l = soft_clip(l_line.darken(out_l, cut));
            let out_r = soft_clip(r_line.darken(out_r, cut));
            *l = *l * dry + out_l * wet;
            *r = *r * dry + out_r * wet;
            self.phase += step;
            if self.phase >= 1.0 {
                self.phase -= 1.0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_mix_is_dry() {
        let mut chorus = Chorus::default();
        chorus.set_param("mix", 0.0);
        chorus.activate(48_000).unwrap();
        let mut left = vec![0.5f32; 100];
        let mut right = vec![0.5f32; 100];
        chorus.process(&mut left, &mut right);
        assert!(left.iter().all(|v| *v == 0.5));
    }

    #[test]
    fn a_tone_comes_out_wider_but_as_loud() {
        let mut chorus = Chorus::default();
        chorus.set_param("mix", 100.0);
        chorus.set_param("depth", 100.0);
        chorus.activate(48_000).unwrap();
        let n = 48_000;
        let tone: Vec<f32> = (0..n)
            .map(|i| (TAU * 440.0 * i as f64 / 48_000.0).sin() as f32 * 0.5)
            .collect();
        let mut left = tone.clone();
        let mut right = tone;
        chorus.process(&mut left, &mut right);
        let rms = |s: &[f32]| (s.iter().map(|v| v * v).sum::<f32>() / s.len() as f32).sqrt();
        let tail = n / 2..;
        let level = rms(&left[tail.clone()]);
        assert!((level - 0.354).abs() < 0.05, "{level}");
        let apart: f32 = left[tail.clone()]
            .iter()
            .zip(&right[tail])
            .map(|(a, b)| (a - b).abs())
            .sum();
        assert!(apart > 100.0, "{apart}");
    }
}
