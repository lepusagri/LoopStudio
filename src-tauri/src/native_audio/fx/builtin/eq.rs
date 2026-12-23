//! Three-band EQ like on an amp: bass and treble as shelves, mid as a broad bell.

use super::super::plugin::{ParamInfo, Plugin};
use std::f64::consts::PI;

pub const KIND: &str = "eq";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "bass",
        name: "Bass",
        min: -12.0,
        max: 12.0,
        default: 0.0,
        unit: "dB",
    },
    ParamInfo {
        id: "mid",
        name: "Mid",
        min: -12.0,
        max: 12.0,
        default: 0.0,
        unit: "dB",
    },
    ParamInfo {
        id: "treble",
        name: "Treble",
        min: -12.0,
        max: 12.0,
        default: 0.0,
        unit: "dB",
    },
];

const BASS_HZ: f64 = 120.0;
const MID_HZ: f64 = 800.0;
const MID_Q: f64 = 0.7;
const TREBLE_HZ: f64 = 3_200.0;

/// Biquad in transposed direct form II (RBJ cookbook coefficients).
#[derive(Clone, Copy, Default)]
pub struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

pub enum Shape {
    LowShelf,
    Peak(f64),
    HighShelf,
}

impl Biquad {
    pub fn set(&mut self, shape: Shape, hz: f64, gain_db: f64, rate: f64) {
        let a = 10f64.powf(gain_db / 40.0);
        let w = 2.0 * PI * (hz / rate).min(0.49);
        let (sin, cos) = w.sin_cos();
        let (b0, b1, b2, a0, a1, a2) = match shape {
            Shape::Peak(q) => {
                let alpha = sin / (2.0 * q);
                (
                    1.0 + alpha * a,
                    -2.0 * cos,
                    1.0 - alpha * a,
                    1.0 + alpha / a,
                    -2.0 * cos,
                    1.0 - alpha / a,
                )
            }
            Shape::LowShelf | Shape::HighShelf => {
                // Shelf slope 1.
                let alpha = sin / 2.0 * 2f64.sqrt();
                let root = 2.0 * a.sqrt() * alpha;
                if matches!(shape, Shape::LowShelf) {
                    (
                        a * ((a + 1.0) - (a - 1.0) * cos + root),
                        2.0 * a * ((a - 1.0) - (a + 1.0) * cos),
                        a * ((a + 1.0) - (a - 1.0) * cos - root),
                        (a + 1.0) + (a - 1.0) * cos + root,
                        -2.0 * ((a - 1.0) + (a + 1.0) * cos),
                        (a + 1.0) + (a - 1.0) * cos - root,
                    )
                } else {
                    (
                        a * ((a + 1.0) + (a - 1.0) * cos + root),
                        -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                        a * ((a + 1.0) + (a - 1.0) * cos - root),
                        (a + 1.0) - (a - 1.0) * cos + root,
                        2.0 * ((a - 1.0) - (a + 1.0) * cos),
                        (a + 1.0) - (a - 1.0) * cos - root,
                    )
                }
            }
        };
        self.b0 = (b0 / a0) as f32;
        self.b1 = (b1 / a0) as f32;
        self.b2 = (b2 / a0) as f32;
        self.a1 = (a1 / a0) as f32;
        self.a2 = (a2 / a0) as f32;
    }

    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    #[inline]
    pub fn tick(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

pub struct Eq {
    gains: [f64; 3],
    rate: f64,
    bands: [Biquad; 3],
    /// The same bands for the right side, behind a stereo plugin.
    right: [Biquad; 3],
}

impl Default for Eq {
    fn default() -> Self {
        let mut eq = Self {
            gains: [0.0; 3],
            rate: 48_000.0,
            bands: [Biquad::default(); 3],
            right: [Biquad::default(); 3],
        };
        eq.update();
        eq
    }
}

impl Eq {
    fn update(&mut self) {
        let rate = self.rate;
        for bands in [&mut self.bands, &mut self.right] {
            bands[0].set(Shape::LowShelf, BASS_HZ, self.gains[0], rate);
            bands[1].set(Shape::Peak(MID_Q), MID_HZ, self.gains[1], rate);
            bands[2].set(Shape::HighShelf, TREBLE_HZ, self.gains[2], rate);
        }
    }
}

fn band(id: &str) -> Option<usize> {
    PARAMS.iter().position(|p| p.id == id)
}

impl Plugin for Eq {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        if let Some(b) = band(id) {
            self.gains[b] = value;
            self.update();
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        band(id).map(|b| self.gains[b])
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.rate = rate as f64;
        self.update();
        self.reset();
        Ok(())
    }
    fn reset(&mut self) {
        for band in self.bands.iter_mut().chain(&mut self.right) {
            band.reset();
        }
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        if self.gains.iter().all(|g| *g == 0.0) {
            return;
        }
        run(&mut self.bands, left);
        // Both sides were the same so far: the right one goes on from here.
        self.right = self.bands;
    }
    fn process_sides(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.gains.iter().all(|g| *g == 0.0) {
            return;
        }
        run(&mut self.bands, left);
        run(&mut self.right, right);
    }
}

fn run(bands: &mut [Biquad; 3], samples: &mut [f32]) {
    for sample in samples {
        let mut x = *sample;
        for band in bands.iter_mut() {
            x = band.tick(x);
        }
        *sample = x;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Level of a sine at `hz` after the EQ, in dB.
    fn response(eq: &mut Eq, hz: f64) -> f64 {
        eq.reset();
        let rate = 48_000.0;
        let n = 48_000;
        let mut left: Vec<f32> = (0..n)
            .map(|i| (2.0 * PI * hz * i as f64 / rate).sin() as f32)
            .collect();
        let mut right = vec![0.0; n];
        eq.process(&mut left, &mut right);
        let peak = left[n / 2..].iter().fold(0f32, |m, v| m.max(v.abs()));
        20.0 * (peak as f64).log10()
    }

    #[test]
    fn flat_is_untouched() {
        let mut eq = Eq::default();
        eq.activate(48_000).unwrap();
        let mut left = vec![0.25f32, -0.5, 0.75];
        let mut right = vec![0.0; 3];
        eq.process(&mut left, &mut right);
        assert_eq!(left, vec![0.25, -0.5, 0.75]);
    }

    #[test]
    fn each_band_moves_its_own_range() {
        let mut eq = Eq::default();
        eq.activate(48_000).unwrap();
        eq.set_param("bass", 9.0);
        assert!((response(&mut eq, 40.0) - 9.0).abs() < 1.0);
        assert!(response(&mut eq, 5_000.0).abs() < 0.5);
        eq.set_param("bass", 0.0);
        eq.set_param("mid", -6.0);
        assert!((response(&mut eq, MID_HZ) + 6.0).abs() < 0.3);
        eq.set_param("mid", 0.0);
        eq.set_param("treble", 6.0);
        assert!((response(&mut eq, 12_000.0) - 6.0).abs() < 1.0);
        assert!(response(&mut eq, 60.0).abs() < 0.5);
    }
}
