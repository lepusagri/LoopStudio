//! Compressor for vocals (and clean guitar): evens out the level above the threshold.

use super::super::plugin::{db_to_gain, ParamInfo, Plugin};

pub const KIND: &str = "compressor";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "threshold",
        name: "Threshold",
        min: -60.0,
        max: 0.0,
        default: -20.0,
        unit: "dB",
    },
    ParamInfo {
        id: "ratio",
        name: "Ratio",
        min: 1.0,
        max: 20.0,
        default: 3.0,
        unit: ":1",
    },
    ParamInfo {
        id: "attack",
        name: "Attack",
        min: 0.1,
        max: 100.0,
        default: 10.0,
        unit: "ms",
    },
    ParamInfo {
        id: "release",
        name: "Release",
        min: 10.0,
        max: 1000.0,
        default: 120.0,
        unit: "ms",
    },
    ParamInfo {
        id: "makeup",
        name: "Makeup",
        min: 0.0,
        max: 24.0,
        default: 0.0,
        unit: "dB",
    },
];

/// Soft knee width.
const KNEE_DB: f64 = 6.0;

pub struct Compressor {
    values: [f64; 5],
    rate: f64,
    attack: f32,
    release: f32,
    makeup: f32,
    /// Gain reduction so far, in dB (≤ 0).
    reduction: f32,
}

impl Default for Compressor {
    fn default() -> Self {
        let mut compressor = Self {
            values: [0.0; 5],
            rate: 48_000.0,
            attack: 0.0,
            release: 0.0,
            makeup: 1.0,
            reduction: 0.0,
        };
        for (i, p) in PARAMS.iter().enumerate() {
            compressor.values[i] = p.default;
        }
        compressor.update();
        compressor
    }
}

fn coefficient(ms: f64, rate: f64) -> f32 {
    (-1.0 / (ms * 0.001 * rate).max(1.0)).exp() as f32
}

fn index(id: &str) -> Option<usize> {
    PARAMS.iter().position(|p| p.id == id)
}

impl Compressor {
    fn update(&mut self) {
        self.attack = coefficient(self.values[2], self.rate);
        self.release = coefficient(self.values[3], self.rate);
        self.makeup = db_to_gain(self.values[4]) as f32;
    }

    /// The gain for a sample of amount `level`.
    #[inline]
    fn tick(&mut self, level: f32) -> f32 {
        let db = 20.0 * level.max(1e-6).log10();
        let want = self.target(db);
        // Reduction grows with the attack time and falls back with the release time.
        let speed = if want < self.reduction {
            self.attack
        } else {
            self.release
        };
        self.reduction = want + (self.reduction - want) * speed;
        10f32.powf(self.reduction / 20.0) * self.makeup
    }

    /// Gain reduction in dB the static curve wants for a level of `db`.
    fn target(&self, db: f32) -> f32 {
        let threshold = self.values[0] as f32;
        let slope = 1.0 / self.values[1] as f32 - 1.0;
        let over = db - threshold;
        let knee = KNEE_DB as f32;
        if over <= -knee / 2.0 {
            0.0
        } else if over >= knee / 2.0 {
            slope * over
        } else {
            let x = over + knee / 2.0;
            slope * x * x / (2.0 * knee)
        }
    }
}

impl Plugin for Compressor {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        if let Some(i) = index(id) {
            self.values[i] = value;
            self.update();
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        index(id).map(|i| self.values[i])
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.rate = rate as f64;
        self.update();
        self.reset();
        Ok(())
    }
    fn reset(&mut self) {
        self.reduction = 0.0;
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        for sample in left.iter_mut() {
            *sample *= self.tick(sample.abs());
        }
    }
    /// Both sides are turned down alike, by the louder one, so the sound stays in its place.
    fn process_sides(&mut self, left: &mut [f32], right: &mut [f32]) {
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let gain = self.tick(l.abs().max(r.abs()));
            *l *= gain;
            *r *= gain;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level_after(compressor: &mut Compressor, amplitude: f32) -> f32 {
        compressor.reset();
        let n = 48_000;
        let mut left: Vec<f32> = (0..n)
            .map(|i| (i as f32 * 0.05).sin() * amplitude)
            .collect();
        let mut right = vec![0.0; n];
        compressor.process(&mut left, &mut right);
        let peak = left[n / 2..].iter().fold(0f32, |m, v| m.max(v.abs()));
        20.0 * peak.log10()
    }

    #[test]
    fn loud_parts_come_down_by_the_ratio_quiet_ones_stay() {
        let mut compressor = Compressor::default();
        compressor.set_param("threshold", -20.0);
        compressor.set_param("ratio", 4.0);
        compressor.activate(48_000).unwrap();
        // 20 dB over the threshold → about 5 dB over it.
        let loud = level_after(&mut compressor, 1.0);
        assert!((loud + 15.0).abs() < 1.5, "{loud}");
        let quiet = level_after(&mut compressor, 0.01);
        assert!((quiet + 40.0).abs() < 0.3, "{quiet}");
    }
}
