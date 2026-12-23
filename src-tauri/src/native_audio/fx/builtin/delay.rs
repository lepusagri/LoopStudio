//! Stereo delay in the manner of an analog or tape echo: each repeat darker and a little
//! saturated, its time swaying slightly (wow), one line per side or with ping-pong one input that
//! bounces from side to side. A new time glides in, so turning the knob or tapping does not click.

use super::super::plugin::{soft_clip, ParamInfo, Plugin};
use std::f64::consts::TAU;

pub const KIND: &str = "delay";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "time",
        name: "Time",
        min: 20.0,
        max: 2000.0,
        default: 400.0,
        unit: "ms",
    },
    ParamInfo {
        id: "feedback",
        name: "Feedback",
        min: 0.0,
        max: 95.0,
        default: 35.0,
        unit: "%",
    },
    ParamInfo {
        id: "mix",
        name: "Mix",
        min: 0.0,
        max: 100.0,
        default: 25.0,
        unit: "%",
    },
    ParamInfo {
        id: "tone",
        name: "Tone",
        min: 0.0,
        max: 100.0,
        default: 60.0,
        unit: "%",
    },
    ParamInfo {
        id: "modulation",
        name: "Modulation",
        min: 0.0,
        max: 100.0,
        default: 20.0,
        unit: "%",
    },
    ParamInfo {
        id: "pingpong",
        name: "Ping-pong",
        min: 0.0,
        max: 1.0,
        default: 0.0,
        unit: "",
    },
];

/// How fast the heard time follows a new one: a time constant in seconds.
const GLIDE: f64 = 0.06;
/// How long switching ping-pong on or off fades, in seconds.
const BOUNCE_GLIDE: f64 = 0.01;
/// The repeats' high cut at tone 0 % and 100 %, in Hz (spaced evenly in pitch).
const DARK_HZ: f64 = 1_200.0;
const BRIGHT_HZ: f64 = 16_000.0;
/// The wow at full modulation: how far the time sways, in seconds, and how fast, in Hz (the
/// right side a little slower, so the sides drift apart).
const WOW: f64 = 0.0015;
const WOW_HZ: [f64; 2] = [0.55, 0.47];

#[derive(Default)]
struct Line {
    buffer: Vec<f32>,
    at: usize,
    /// The high cut's memory.
    low: f32,
}

impl Line {
    /// The signal `delay` samples ago (fractional, linear in between).
    #[inline]
    fn read(&self, delay: f64) -> f32 {
        let len = self.buffer.len();
        let back = delay.clamp(1.0, (len - 2) as f64);
        let whole = back.floor() as usize;
        let frac = (back - whole as f64) as f32;
        let a = self.buffer[(self.at + len - whole) % len];
        let b = self.buffer[(self.at + len - whole - 1) % len];
        a + (b - a) * frac
    }

    #[inline]
    fn write(&mut self, x: f32) {
        self.buffer[self.at] = x;
        self.at = (self.at + 1) % self.buffer.len();
    }

    /// The repeat darkened by a one-pole high cut with coefficient `cut`.
    #[inline]
    fn darken(&mut self, x: f32, cut: f32) -> f32 {
        self.low += (x - self.low) * cut;
        self.low
    }
}

pub struct Delay {
    time: f64,
    feedback: f64,
    mix: f64,
    tone: f64,
    modulation: f64,
    pingpong: f64,
    /// Heard on a single speaker: ping-pong would lose half of every repeat there.
    mono: bool,
    /// How far the repeats bounce now (0: each side its own, 1: ping-pong), gliding to the
    /// switch so that turning it does not click.
    bounce: f32,
    sample_rate: f64,
    /// The wow's position per side, in turns (0 to 1).
    wow: [f64; 2],
    /// The time heard now, in samples, gliding towards `time`.
    heard: f64,
    lines: [Line; 2],
}

impl Default for Delay {
    fn default() -> Self {
        Self {
            time: PARAMS[0].default,
            feedback: PARAMS[1].default,
            mix: PARAMS[2].default,
            tone: PARAMS[3].default,
            modulation: PARAMS[4].default,
            pingpong: PARAMS[5].default,
            mono: false,
            bounce: 0.0,
            sample_rate: 0.0,
            wow: [0.0, 0.25],
            heard: 0.0,
            lines: [Line::default(), Line::default()],
        }
    }
}

impl Delay {
    fn wanted(&self) -> f64 {
        self.time / 1000.0 * self.sample_rate
    }

    /// Where `bounce` glides to.
    fn wanted_bounce(&self) -> f32 {
        if self.pingpong >= 0.5 && !self.mono {
            1.0
        } else {
            0.0
        }
    }
}

impl Plugin for Delay {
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
            "time" => self.time = value,
            "feedback" => self.feedback = value,
            "mix" => self.mix = value,
            "tone" => self.tone = value,
            "modulation" => self.modulation = value,
            "pingpong" => self.pingpong = value,
            _ => {}
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        match id {
            "time" => Some(self.time),
            "feedback" => Some(self.feedback),
            "mix" => Some(self.mix),
            "tone" => Some(self.tone),
            "modulation" => Some(self.modulation),
            "pingpong" => Some(self.pingpong),
            _ => None,
        }
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.sample_rate = rate as f64;
        let len = ((PARAMS[0].max / 1000.0 + WOW) * self.sample_rate) as usize + 4;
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
        self.heard = self.wanted();
        self.bounce = self.wanted_bounce();
        Ok(())
    }
    fn reset(&mut self) {
        for line in &mut self.lines {
            line.buffer.fill(0.0);
            line.low = 0.0;
        }
        self.heard = self.wanted();
        self.bounce = self.wanted_bounce();
    }
    fn set_mono(&mut self, mono: bool) {
        self.mono = mono;
    }
    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.lines[0].buffer.is_empty() {
            return;
        }
        let m = self.mix / 100.0;
        // Both at full strength in the middle: the dry signal stays as loud up to 50 %.
        let dry = (2.0 * (1.0 - m)).min(1.0) as f32;
        let wet = (2.0 * m).min(1.0) as f32;
        let feedback = (self.feedback / 100.0) as f32;
        let hz = DARK_HZ * (BRIGHT_HZ / DARK_HZ).powf(self.tone / 100.0);
        let cut = (1.0 - (-TAU * hz / self.sample_rate).exp()) as f32;
        let glide = 1.0 - (-1.0 / (GLIDE * self.sample_rate)).exp();
        let target = self.wanted();
        let bounce_to = self.wanted_bounce();
        let bounce_step = (1.0 / (BOUNCE_GLIDE * self.sample_rate)) as f32;
        let sway = WOW * self.sample_rate * self.modulation / 100.0;
        let steps = WOW_HZ.map(|hz| hz / self.sample_rate);
        let [l_line, r_line] = &mut self.lines;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            self.heard += (target - self.heard) * glide;
            let mut at = [0.0; 2];
            for side in 0..2 {
                at[side] = self.heard + sway * (TAU * self.wow[side]).sin();
                self.wow[side] += steps[side];
                if self.wow[side] >= 1.0 {
                    self.wow[side] -= 1.0;
                }
            }
            let out_l = soft_clip(l_line.darken(l_line.read(at[0]), cut));
            let out_r = soft_clip(r_line.darken(r_line.read(at[1]), cut));
            if self.bounce != bounce_to {
                let left_to_go = bounce_to - self.bounce;
                self.bounce += left_to_go.clamp(-bounce_step, bounce_step);
            }
            // Ping-pong: one input enters on the left; each side's repeat feeds the other side.
            // Otherwise each side keeps to itself.
            let (b, own) = (self.bounce, 1.0 - self.bounce);
            l_line.write(((*l + *r) * 0.5 + out_r * feedback) * b + (*l + out_l * feedback) * own);
            r_line.write(out_l * feedback * b + (*r + out_r * feedback) * own);
            *l = *l * dry + out_l * wet;
            *r = *r * dry + out_r * wet;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn click(delay: &mut Delay, frames: usize) -> (Vec<f32>, Vec<f32>) {
        delay.activate(48_000).unwrap();
        let mut left = vec![0f32; frames];
        let mut right = vec![0f32; frames];
        left[0] = 1.0;
        right[0] = 1.0;
        delay.process(&mut left, &mut right);
        (left, right)
    }

    fn loudest(s: &[f32], from: usize) -> usize {
        from + s[from..]
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.abs().total_cmp(&b.1.abs()))
            .unwrap()
            .0
    }

    #[test]
    fn a_click_comes_back_after_the_time_and_fades() {
        let mut delay = Delay::default();
        delay.set_param("time", 250.0);
        delay.set_param("modulation", 0.0);
        delay.set_param("feedback", 50.0);
        delay.set_param("mix", 100.0);
        delay.set_param("tone", 100.0);
        let (left, _) = click(&mut delay, 48_000);
        assert_eq!(left[0], 0.0, "no dry signal at full mix");
        let first = loudest(&left[..18_000], 1);
        assert!((first as i64 - 12_000).abs() <= 2, "{first}");
        let second = loudest(&left, 18_000);
        assert!((second as i64 - 24_000).abs() <= 4, "{second}");
        assert!(left[second].abs() < left[first].abs());
    }

    #[test]
    fn ping_pong_starts_left_and_answers_right() {
        let mut delay = Delay::default();
        delay.set_param("time", 100.0);
        delay.set_param("feedback", 60.0);
        delay.set_param("mix", 100.0);
        delay.set_param("pingpong", 1.0);
        let (left, right) = click(&mut delay, 12_000);
        let energy = |s: &[f32]| s.iter().map(|v| v * v).sum::<f32>();
        // First repeat (around 4800) on the left only, the second (around 9600) on the right.
        assert!(energy(&left[4_000..6_000]) > 1e-3);
        assert!(energy(&right[4_000..6_000]) < 1e-9);
        assert!(energy(&right[8_800..10_800]) > 1e-4);
        assert!(energy(&left[8_800..10_800]) < 1e-9);
    }

    #[test]
    fn full_feedback_still_dies_away() {
        let mut delay = Delay::default();
        delay.set_param("time", 20.0);
        delay.set_param("feedback", 95.0);
        delay.set_param("mix", 100.0);
        delay.set_param("tone", 100.0);
        let (left, _) = click(&mut delay, 48_000 * 4);
        assert!(left.iter().all(|v| v.is_finite() && v.abs() <= 1.0));
        let late = left[left.len() - 4_800..]
            .iter()
            .fold(0f32, |m, v| m.max(v.abs()));
        assert!(late < 1e-3, "{late}");
    }

    #[test]
    fn a_new_time_glides_in() {
        let mut delay = Delay::default();
        delay.set_param("mix", 100.0);
        delay.activate(48_000).unwrap();
        let mut left = vec![0f32; 64];
        let mut right = vec![0f32; 64];
        delay.process(&mut left, &mut right);
        let before = delay.heard;
        delay.set_param("time", 800.0);
        delay.process(&mut left, &mut right);
        assert!(delay.heard > before && delay.heard < before + 0.1 * before);
    }

    /// Peaks on both sides around the `n`th repeat of a click that entered both sides alike.
    fn repeat(left: &[f32], right: &[f32], n: usize) -> (f32, f32) {
        let around = n * 4_800 - 200..n * 4_800 + 400;
        let peak = |s: &[f32]| s.iter().fold(0f32, |m, v| m.max(v.abs()));
        (peak(&left[around.clone()]), peak(&right[around]))
    }

    #[test]
    fn on_one_speaker_ping_pong_repeats_on_both_sides_at_full_strength() {
        let run = |pingpong: f64, mono: bool| {
            let mut delay = Delay::default();
            for (id, value) in [("time", 100.0), ("modulation", 0.0), ("pingpong", pingpong)] {
                delay.set_param(id, value);
            }
            delay.activate(48_000).unwrap();
            delay.set_mono(mono);
            // The bounce has settled before anything sounds.
            let mut quiet = [vec![0f32; 960], vec![0f32; 960]];
            let [l, r] = &mut quiet;
            delay.process(l, r);
            let mut left = vec![0f32; 24_000];
            left[0] = 1.0;
            let mut right = left.clone();
            delay.process(&mut left, &mut right);
            (left, right)
        };
        let (l, r) = run(1.0, false);
        assert!(repeat(&l, &r, 1).1 < 1e-6 && repeat(&l, &r, 2).0 < 1e-6);
        let (mono_l, mono_r) = run(1.0, true);
        let (plain_l, plain_r) = run(0.0, false);
        assert!(mono_l == plain_l && mono_r == plain_r && mono_l == mono_r);
        assert!((repeat(&mono_l, &mono_r, 1).0 - repeat(&l, &r, 1).0).abs() < 1e-6);
    }
}
