//! Room reverb after Freeverb (Jezar at Dreampoint, public domain): eight combs and four
//! allpasses per side, the right side slightly longer for width.

use super::super::plugin::{ParamInfo, Plugin};

pub const KIND: &str = "reverb";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "mix",
        name: "Mix",
        min: 0.0,
        max: 100.0,
        default: 20.0,
        unit: "%",
    },
    ParamInfo {
        id: "size",
        name: "Room size",
        min: 0.0,
        max: 100.0,
        default: 50.0,
        unit: "%",
    },
    ParamInfo {
        id: "damping",
        name: "Damping",
        min: 0.0,
        max: 100.0,
        default: 50.0,
        unit: "%",
    },
];

/// Delay lengths at 44.1 kHz.
const COMBS: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES: [usize; 4] = [556, 441, 341, 225];
const SPREAD: usize = 23;
const INPUT_GAIN: f32 = 0.015;
const WET_SCALE: f32 = 3.0;

#[derive(Default)]
struct Comb {
    buffer: Vec<f32>,
    at: usize,
    store: f32,
}

impl Comb {
    #[inline]
    fn tick(&mut self, x: f32, feedback: f32, damp: f32) -> f32 {
        let y = self.buffer[self.at];
        self.store = y * (1.0 - damp) + self.store * damp;
        self.buffer[self.at] = x + self.store * feedback;
        self.at = (self.at + 1) % self.buffer.len();
        y
    }
}

#[derive(Default)]
struct Allpass {
    buffer: Vec<f32>,
    at: usize,
}

impl Allpass {
    #[inline]
    fn tick(&mut self, x: f32) -> f32 {
        let delayed = self.buffer[self.at];
        self.buffer[self.at] = x + delayed * 0.5;
        self.at = (self.at + 1) % self.buffer.len();
        delayed - x
    }
}

#[derive(Default)]
struct Side {
    combs: Vec<Comb>,
    allpasses: Vec<Allpass>,
}

impl Side {
    fn new(rate: u32, extra: usize) -> Self {
        let scale = |n: usize| (((n + extra) as f64 * rate as f64 / 44_100.0) as usize).max(1);
        Self {
            combs: COMBS
                .iter()
                .map(|&n| Comb {
                    buffer: vec![0.0; scale(n)],
                    ..Default::default()
                })
                .collect(),
            allpasses: ALLPASSES
                .iter()
                .map(|&n| Allpass {
                    buffer: vec![0.0; scale(n)],
                    at: 0,
                })
                .collect(),
        }
    }

    fn reset(&mut self) {
        for comb in &mut self.combs {
            comb.buffer.fill(0.0);
            comb.store = 0.0;
        }
        for allpass in &mut self.allpasses {
            allpass.buffer.fill(0.0);
        }
    }

    #[inline]
    fn tick(&mut self, x: f32, feedback: f32, damp: f32) -> f32 {
        let mut y = 0.0;
        for comb in &mut self.combs {
            y += comb.tick(x, feedback, damp);
        }
        for allpass in &mut self.allpasses {
            y = allpass.tick(y);
        }
        y
    }
}

pub struct Reverb {
    mix: f64,
    size: f64,
    damping: f64,
    sides: [Side; 2],
}

impl Default for Reverb {
    fn default() -> Self {
        Self {
            mix: PARAMS[0].default,
            size: PARAMS[1].default,
            damping: PARAMS[2].default,
            sides: [Side::default(), Side::default()],
        }
    }
}

impl Plugin for Reverb {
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
            "mix" => self.mix = value,
            "size" => self.size = value,
            "damping" => self.damping = value,
            _ => {}
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        match id {
            "mix" => Some(self.mix),
            "size" => Some(self.size),
            "damping" => Some(self.damping),
            _ => None,
        }
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.sides = [Side::new(rate, 0), Side::new(rate, SPREAD)];
        Ok(())
    }
    fn reset(&mut self) {
        for side in &mut self.sides {
            side.reset();
        }
    }
    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.sides[0].combs.is_empty() {
            return;
        }
        let wet = (self.mix / 100.0) as f32;
        let dry = 1.0 - wet;
        let feedback = (self.size / 100.0 * 0.28 + 0.7) as f32;
        let damp = (self.damping / 100.0 * 0.4) as f32;
        let [l_side, r_side] = &mut self.sides;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let input = (*l + *r) * INPUT_GAIN;
            let out_l = l_side.tick(input, feedback, damp);
            let out_r = r_side.tick(input, feedback, damp);
            *l = *l * dry + out_l * wet * WET_SCALE;
            *r = *r * dry + out_r * wet * WET_SCALE;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_leaves_a_tail_that_dies_away() {
        let mut reverb = Reverb::default();
        reverb.set_param("mix", 100.0);
        reverb.activate(48_000).unwrap();
        let n = 48_000 * 4;
        let mut left = vec![0f32; n];
        let mut right = vec![0f32; n];
        left[0] = 1.0;
        right[0] = 1.0;
        reverb.process(&mut left, &mut right);
        let energy = |s: &[f32]| s.iter().map(|v| v * v).sum::<f32>();
        let early = energy(&left[4_800..24_000]);
        let late = energy(&left[n - 24_000..]);
        assert!(early > 1e-4, "{early}");
        assert!(late < early / 100.0, "{late} vs {early}");
    }

    #[test]
    fn no_mix_is_dry() {
        let mut reverb = Reverb::default();
        reverb.set_param("mix", 0.0);
        reverb.activate(48_000).unwrap();
        let mut left = vec![0.5f32; 100];
        let mut right = vec![0.5f32; 100];
        reverb.process(&mut left, &mut right);
        assert!(left.iter().all(|v| *v == 0.5));
    }
}
