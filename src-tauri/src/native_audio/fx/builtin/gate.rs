//! Noise gate: silences the hum between notes. Opens at the threshold, closes 6 dB below it.

use super::super::plugin::{db_to_gain, ParamInfo, Plugin};

pub const KIND: &str = "gate";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "threshold",
        name: "Threshold",
        min: -90.0,
        max: 0.0,
        default: -60.0,
        unit: "dB",
    },
    ParamInfo {
        id: "release",
        name: "Release",
        min: 5.0,
        max: 500.0,
        default: 80.0,
        unit: "ms",
    },
];

/// Hysteresis between opening and closing.
const HYSTERESIS_DB: f64 = 6.0;
/// How fast the gate opens.
const ATTACK_MS: f64 = 1.0;
/// How long the level must stay low before the gate starts to close.
const HOLD_MS: f64 = 20.0;

pub struct Gate {
    threshold_db: f64,
    release_ms: f64,
    rate: f64,
    open_at: f32,
    close_at: f32,
    attack: f32,
    release: f32,
    peak_fall: f32,
    hold_frames: u32,
    peak: f32,
    gain: f32,
    open: bool,
    held: u32,
}

impl Default for Gate {
    fn default() -> Self {
        let mut gate = Self {
            threshold_db: PARAMS[0].default,
            release_ms: PARAMS[1].default,
            rate: 48_000.0,
            open_at: 0.0,
            close_at: 0.0,
            attack: 0.0,
            release: 0.0,
            peak_fall: 0.0,
            hold_frames: 0,
            peak: 0.0,
            gain: 0.0,
            open: false,
            held: 0,
        };
        gate.update();
        gate
    }
}

/// Per-sample factor that covers about 63 % of the way in `ms`.
fn coefficient(ms: f64, rate: f64) -> f32 {
    (-1.0 / (ms * 0.001 * rate).max(1.0)).exp() as f32
}

impl Gate {
    fn update(&mut self) {
        self.open_at = db_to_gain(self.threshold_db) as f32;
        self.close_at = db_to_gain(self.threshold_db - HYSTERESIS_DB) as f32;
        self.attack = coefficient(ATTACK_MS, self.rate);
        self.release = coefficient(self.release_ms, self.rate);
        self.peak_fall = coefficient(10.0, self.rate);
        self.hold_frames = (HOLD_MS * 0.001 * self.rate) as u32;
    }

    /// The gain for a sample of amount `level`.
    #[inline]
    fn tick(&mut self, level: f32) -> f32 {
        self.peak = if level > self.peak {
            level
        } else {
            level + (self.peak - level) * self.peak_fall
        };
        if self.peak >= self.open_at {
            self.open = true;
            self.held = 0;
        } else if self.open && self.peak < self.close_at {
            self.held += 1;
            if self.held > self.hold_frames {
                self.open = false;
            }
        }
        let (target, speed) = if self.open {
            (1.0, self.attack)
        } else {
            (0.0, self.release)
        };
        self.gain = target + (self.gain - target) * speed;
        self.gain
    }
}

impl Plugin for Gate {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        match id {
            "threshold" => self.threshold_db = value,
            "release" => self.release_ms = value,
            _ => return,
        }
        self.update();
    }
    fn param(&self, id: &str) -> Option<f64> {
        match id {
            "threshold" => Some(self.threshold_db),
            "release" => Some(self.release_ms),
            _ => None,
        }
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.rate = rate as f64;
        self.update();
        self.reset();
        Ok(())
    }
    fn reset(&mut self) {
        self.peak = 0.0;
        self.gain = 0.0;
        self.open = false;
        self.held = 0;
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        for sample in left.iter_mut() {
            *sample *= self.tick(sample.abs());
        }
    }
    /// The louder side opens the gate for both, so the sound does not jump between them.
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

    fn run(gate: &mut Gate, amplitude: f32, frames: usize) -> Vec<f32> {
        let mut left: Vec<f32> = (0..frames)
            .map(|i| (i as f32 * 0.1).sin() * amplitude)
            .collect();
        let mut right = vec![0.0; frames];
        gate.process(&mut left, &mut right);
        left
    }

    #[test]
    fn quiet_hum_is_silenced_and_playing_passes() {
        let mut gate = Gate::default();
        gate.set_param("threshold", -40.0);
        gate.activate(48_000).unwrap();
        let hum = run(&mut gate, 0.001, 48_000);
        assert!(hum[24_000..].iter().all(|v| v.abs() < 1e-5));
        let note = run(&mut gate, 0.5, 4_800);
        let tail = &note[2_400..];
        let peak = tail.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!(peak > 0.45, "{peak}");
    }

    #[test]
    fn it_closes_after_the_note() {
        let mut gate = Gate::default();
        gate.set_param("threshold", -40.0);
        gate.set_param("release", 20.0);
        gate.activate(48_000).unwrap();
        run(&mut gate, 0.5, 4_800);
        let after = run(&mut gate, 0.002, 48_000);
        assert!(after[24_000..].iter().all(|v| v.abs() < 1e-5));
    }
}
