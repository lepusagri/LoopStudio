//! Wah-wah: a resonant band pass whose pitch a pedal sweeps from dull (heel) to sharp (toe), or,
//! as an auto-wah, the strength of the pick. Belongs in front of the amp.
//!
//! The pedal moves outside the chain's presets: MIDI writes its place to [`expression`], and
//! every wah that is heard reads it in the callback. So a sweep neither builds nor adjusts a
//! chain. Between the last value set on the screen and the pedal, the later one counts.

use super::super::plugin::{ParamInfo, Plugin};
use std::cell::Cell;
use std::f64::consts::PI;

pub const KIND: &str = "wah";

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "position",
        name: "Position",
        min: 0.0,
        max: 100.0,
        default: 50.0,
        unit: "%",
    },
    ParamInfo {
        id: "resonance",
        name: "Resonance",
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
        default: 100.0,
        unit: "%",
    },
    ParamInfo {
        id: "sensitivity",
        name: "Sensitivity",
        min: 0.0,
        max: 100.0,
        default: 50.0,
        unit: "%",
    },
    ParamInfo {
        id: "auto",
        name: "Auto-wah",
        min: 0.0,
        max: 1.0,
        default: 0.0,
        unit: "",
    },
    ParamInfo {
        id: "heelOff",
        name: "Off at the heel",
        min: 0.0,
        max: 1.0,
        default: 0.0,
        unit: "",
    },
];

/// Where the expression pedal stands, written by MIDI and read in the callback.
pub mod expression {
    use std::sync::atomic::{AtomicU32, Ordering};

    /// The upper 24 bits count the moves, the lower 8 hold the place (0 to 127). 0: never moved.
    static PEDAL: AtomicU32 = AtomicU32::new(0);

    /// The pedal was moved to `value` (0 heel to 127 toe).
    pub fn moved(value: u8) {
        // Two pedals moving in the same instant may count as one move: the later one holds.
        let count = ((PEDAL.load(Ordering::Relaxed) >> 8) + 1) & 0x00ff_ffff;
        // Never back to 0, which means "not moved yet".
        PEDAL.store(
            (count.max(1) << 8) | u32::from(value.min(127)),
            Ordering::Relaxed,
        );
    }

    /// The last move: its number (0: none yet) and the place, 0 to 1.
    pub fn last() -> (u32, f64) {
        let now = PEDAL.load(Ordering::Relaxed);
        (now >> 8, f64::from(now & 0xff) / 127.0)
    }
}

/// The band's middle at the heel and at the toe, in Hz (as on the classic pedals).
const HEEL_HZ: f64 = 400.0;
const TOE_HZ: f64 = 2_200.0;
/// The band's sharpness at no and at full resonance.
const Q_MIN: f64 = 1.5;
const Q_MAX: f64 = 9.0;
/// How much of the signal below the band stays, so that low strings do not vanish.
const BODY: f64 = 0.18;
/// How fast the band follows the pedal, in seconds: hides MIDI's 128 steps.
const GLIDE: f64 = 0.012;
/// Auto-wah: how fast it opens with the pick and falls back, in seconds.
const ATTACK: f64 = 0.008;
const RELEASE: f64 = 0.18;
/// Below this place the pedal counts as back at the heel, above the second as pressed.
const HEEL_IN: f64 = 0.03;
const HEEL_OUT: f64 = 0.06;
/// How long switching at the heel fades, in seconds.
const FADE: f64 = 0.02;
/// Frames between two calculations of the filter.
const STEP: usize = 16;

pub struct Wah {
    position: f64,
    resonance: f64,
    mix: f64,
    sensitivity: f64,
    auto: bool,
    heel_off: bool,
    rate: f64,
    /// Whether the chain is heard: one that is only measured does not follow the pedal.
    heard: Cell<bool>,
    /// The last pedal move taken over, and whether it is newer than `position`.
    seen: u32,
    pedal: Option<f64>,
    /// The band's place now, gliding to where it should be (0 to 1).
    place: f64,
    /// How loud the pick is, for the auto-wah.
    envelope: f64,
    /// 1: the wah sounds, 0: back at the heel and off.
    engaged: f64,
    at_heel: bool,
    /// State-variable filter: coefficients and its two integrators.
    g: f64,
    k: f64,
    low: f64,
    band: f64,
    until_step: usize,
}

impl Default for Wah {
    fn default() -> Self {
        Self {
            position: PARAMS[0].default,
            resonance: PARAMS[1].default,
            mix: PARAMS[2].default,
            sensitivity: PARAMS[3].default,
            auto: false,
            heel_off: false,
            rate: 48_000.0,
            heard: Cell::new(false),
            seen: 0,
            pedal: None,
            place: PARAMS[0].default / 100.0,
            envelope: 0.0,
            engaged: 1.0,
            at_heel: false,
            g: 0.0,
            k: 1.0,
            low: 0.0,
            band: 0.0,
            until_step: 0,
        }
    }
}

/// The share a one-pole smoother moves in `frames` at `rate` with the time constant `seconds`.
fn follow(frames: f64, seconds: f64, rate: f64) -> f64 {
    1.0 - (-frames / (seconds * rate)).exp()
}

impl Wah {
    /// Where the pedal, or the setting on the screen, wants the band.
    fn foot(&self) -> f64 {
        self.pedal.unwrap_or(self.position / 100.0)
    }

    fn wanted(&self) -> f64 {
        if self.auto {
            // The input that opens the band fully: from -4 dB down to -34 dB (sensitive).
            let full = 10f64.powf((-4.0 - 0.3 * self.sensitivity) / 20.0);
            (self.envelope / full).min(1.0)
        } else {
            self.foot()
        }
    }

    /// Moves the band on by [`STEP`] frames.
    fn step(&mut self) {
        self.place += (self.wanted() - self.place) * follow(STEP as f64, GLIDE, self.rate);
        let hz = HEEL_HZ * (TOE_HZ / HEEL_HZ).powf(self.place);
        self.g = (PI * (hz / self.rate).min(0.45)).tan();
        self.k = 1.0 / (Q_MIN * (Q_MAX / Q_MIN).powf(self.resonance / 100.0));
    }

    fn take_pedal(&mut self) {
        if !self.heard.get() {
            return;
        }
        let (count, place) = expression::last();
        if count != self.seen {
            self.seen = count;
            self.pedal = Some(place);
        }
    }
}

impl Plugin for Wah {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        match id {
            "position" => {
                self.position = value;
                self.pedal = None;
            }
            "resonance" => self.resonance = value,
            "mix" => self.mix = value,
            "sensitivity" => self.sensitivity = value,
            "auto" => self.auto = value >= 0.5,
            "heelOff" => self.heel_off = value >= 0.5,
            _ => {}
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        match id {
            "position" => Some(self.position),
            "resonance" => Some(self.resonance),
            "mix" => Some(self.mix),
            "sensitivity" => Some(self.sensitivity),
            "auto" => Some(f64::from(u8::from(self.auto))),
            "heelOff" => Some(f64::from(u8::from(self.heel_off))),
            _ => None,
        }
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.rate = f64::from(rate);
        self.reset();
        Ok(())
    }
    fn reset(&mut self) {
        self.low = 0.0;
        self.band = 0.0;
        self.envelope = 0.0;
        self.place = self.wanted();
        self.at_heel = self.foot() < HEEL_IN;
        self.engaged = f64::from(u8::from(self.auto || !self.heel_off || !self.at_heel));
        self.until_step = 0;
    }
    fn placed(&self) {
        // A preset called up while the pedal is down starts where the pedal stands.
        self.heard.set(true);
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        self.take_pedal();
        let foot = self.foot();
        self.at_heel = foot < if self.at_heel { HEEL_OUT } else { HEEL_IN };
        let on = self.auto || !self.heel_off || !self.at_heel;
        let fade = 1.0 / (FADE * self.rate);
        let attack = follow(1.0, ATTACK, self.rate);
        let release = follow(1.0, RELEASE, self.rate);
        let mix = self.mix / 100.0;
        for sample in left.iter_mut() {
            let x = f64::from(*sample);
            let loud = x.abs();
            let speed = if loud > self.envelope {
                attack
            } else {
                release
            };
            self.envelope += (loud - self.envelope) * speed;
            if self.until_step == 0 {
                self.step();
                self.until_step = STEP;
            }
            self.until_step -= 1;
            // Zero-delay state-variable filter: stays stable however fast the band is swept.
            let high =
                (x - (self.g + self.k) * self.band - self.low) / (1.0 + self.g * (self.g + self.k));
            let band = self.g * high + self.band;
            let low = self.g * band + self.low;
            self.band = self.g * high + band;
            self.low = self.g * band + low;
            // The peak grows with the resonance, but less than the band gets narrower.
            let peak = 1.6 / self.k.sqrt();
            let wah = band * self.k * peak + low * BODY;
            self.engaged = if on {
                (self.engaged + fade).min(1.0)
            } else {
                (self.engaged - fade).max(0.0)
            };
            *sample = (x + (wah - x) * mix * self.engaged) as f32;
        }
        // Silence must not leave denormal numbers behind, which are slow to calculate with.
        for state in [&mut self.low, &mut self.band, &mut self.envelope] {
            if state.abs() < 1e-15 {
                *state = 0.0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// The pedal is one for the whole app: tests that move it take turns.
    static PEDAL: Mutex<()> = Mutex::new(());

    fn wah(params: &[(&str, f64)]) -> Wah {
        let mut wah = Wah::default();
        for (id, value) in params {
            wah.set_param(id, *value);
        }
        wah.activate(48_000).unwrap();
        wah
    }

    fn tone(hz: f64, level: f64, frames: usize) -> Vec<f32> {
        (0..frames)
            .map(|i| ((2.0 * PI * hz * i as f64 / 48_000.0).sin() * level) as f32)
            .collect()
    }

    fn run(wah: &mut Wah, signal: &[f32]) -> Vec<f32> {
        let mut left = signal.to_vec();
        let mut right = vec![0.0; signal.len()];
        for (l, r) in left.chunks_mut(128).zip(right.chunks_mut(128)) {
            wah.process(l, r);
        }
        left
    }

    /// How much louder a tone comes out than it went in, once settled.
    fn gain(wah: &mut Wah, hz: f64) -> f64 {
        let signal = tone(hz, 0.1, 24_000);
        let out = run(wah, &signal);
        let power = |s: &[f32]| s.iter().map(|v| f64::from(v * v)).sum::<f64>();
        (power(&out[12_000..]) / power(&signal[12_000..])).sqrt()
    }

    #[test]
    fn the_heel_lets_low_tones_through_and_the_toe_high_ones() {
        let mut heel = wah(&[("position", 0.0)]);
        assert!(gain(&mut heel, HEEL_HZ) > 4.0 * gain(&mut heel, TOE_HZ));
        let mut toe = wah(&[("position", 100.0)]);
        assert!(gain(&mut toe, TOE_HZ) > 4.0 * gain(&mut toe, HEEL_HZ));
    }

    #[test]
    fn no_mix_is_dry() {
        let signal = tone(440.0, 0.5, 2_000);
        assert_eq!(run(&mut wah(&[("mix", 0.0)]), &signal), signal);
    }

    #[test]
    fn a_heard_wah_follows_the_pedal_until_the_screen_moves_it() {
        let _turn = PEDAL.lock().unwrap();
        let mut heard = wah(&[("position", 0.0)]);
        heard.placed();
        let mut measured = wah(&[("position", 0.0)]);
        expression::moved(127);
        run(&mut heard, &[0.0; 9_600]);
        run(&mut measured, &[0.0; 9_600]);
        assert!(heard.place > 0.99, "{}", heard.place);
        assert!(measured.place < 0.01, "{}", measured.place);
        heard.set_param("position", 20.0);
        run(&mut heard, &[0.0; 9_600]);
        assert!((heard.place - 0.2).abs() < 0.01, "{}", heard.place);
        expression::moved(64);
        run(&mut heard, &[0.0; 9_600]);
        assert!((heard.place - 0.504).abs() < 0.01, "{}", heard.place);
    }

    #[test]
    fn a_fast_sweep_stays_smooth_and_in_bounds() {
        let _turn = PEDAL.lock().unwrap();
        let mut wah = wah(&[("resonance", 100.0)]);
        wah.placed();
        let mut heard = Vec::new();
        let signal = tone(200.0, 0.2, 48_000);
        for (i, block) in signal.chunks(128).enumerate() {
            expression::moved(if i % 20 < 10 { 0 } else { 127 });
            heard.extend(run(&mut wah, block));
        }
        assert!(heard.iter().all(|v| v.is_finite() && v.abs() < 1.5));
        // A 200 Hz tone moves by 0.005 a frame; a click would be a jump far above that.
        let jump = heard
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        assert!(jump < 0.06, "{jump}");
    }

    #[test]
    fn at_the_heel_it_switches_off_and_comes_back() {
        let _turn = PEDAL.lock().unwrap();
        let mut wah = wah(&[("heelOff", 1.0)]);
        wah.placed();
        expression::moved(0);
        let signal = tone(1_500.0, 0.2, 9_600);
        let out = run(&mut wah, &signal);
        assert_eq!(out[4_800..], signal[4_800..]);
        expression::moved(90);
        let out = run(&mut wah, &signal);
        assert_ne!(out[4_800..], signal[4_800..]);
    }

    #[test]
    fn the_auto_wah_opens_with_the_pick() {
        let mut wah = wah(&[("auto", 1.0)]);
        run(&mut wah, &tone(200.0, 0.5, 4_800));
        let loud = wah.place;
        run(&mut wah, &tone(200.0, 0.004, 48_000));
        assert!(loud > 0.9 && wah.place < 0.1, "{loud} {}", wah.place);
    }
}
