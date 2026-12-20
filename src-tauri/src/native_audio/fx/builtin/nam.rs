//! Amp: Neural Amp Modeler captures (`.nam`), A1 or A2, through nam-rs (MIT). Without a model
//! it passes the signal through.
//!
//! One link holds up to [`MODELS`] captures ("model", "model2" … "model8"), all loaded when the
//! chain is built. The "model" parameter picks the one that sounds, so a scene can change the amp
//! by a value alone: nothing is loaded then, and the link fades from one capture to the other
//! while the links behind it (cabinet, delay, reverb) keep their tails.
//!
//! A2 files with several sizes (SlimmableContainer) get the "size" dial: small for weak devices,
//! full for the best sound. Levels follow the reference plugin: the model's loudness is brought
//! to -18 dBFS when the file records it, and a DC blocker follows the model.

use super::super::plugin::{db_to_gain, FileSlot, ParamInfo, Plugin};
use nam_rs::{Model, NamModel};

pub const KIND: &str = "nam";

/// Most captures in one link: one for each scene.
pub const MODELS: usize = 8;

pub const PARAMS: &[ParamInfo] = &[
    ParamInfo {
        id: "input",
        name: "Input",
        min: -24.0,
        max: 24.0,
        default: 0.0,
        unit: "dB",
    },
    ParamInfo {
        id: "output",
        name: "Output",
        min: -24.0,
        max: 24.0,
        default: 0.0,
        unit: "dB",
    },
    ParamInfo {
        id: "size",
        name: "Size",
        min: 0.0,
        max: 100.0,
        default: 100.0,
        unit: "%",
    },
    ParamInfo {
        id: "normalize",
        name: "Normalize level",
        min: 0.0,
        max: 1.0,
        default: 1.0,
        unit: "",
    },
    ParamInfo {
        id: "model",
        name: "Amp model",
        min: 1.0,
        max: MODELS as f64,
        default: 1.0,
        unit: "",
    },
];

/// Index of the "model" parameter in [`PARAMS`].
const MODEL_PARAM: usize = 4;

const fn slot(id: &'static str, name: &'static str) -> FileSlot {
    FileSlot {
        id,
        name,
        extensions: &["nam"],
    }
}

pub const FILES: &[FileSlot] = &[
    slot("model", "Amp model"),
    slot("model2", "Amp model 2"),
    slot("model3", "Amp model 3"),
    slot("model4", "Amp model 4"),
    slot("model5", "Amp model 5"),
    slot("model6", "Amp model 6"),
    slot("model7", "Amp model 7"),
    slot("model8", "Amp model 8"),
];

/// Where the reference plugin puts a model's loudness.
const TARGET_LOUDNESS_DB: f32 = -18.0;
/// How long changing the capture fades, in seconds.
const FADE_SECONDS: f64 = 0.03;
/// Longest block that fades; longer blocks change at once.
const FADE_BLOCK: usize = 8192;

/// A change of capture in progress: `from` fades out, the chosen one in.
struct Fade {
    from: usize,
    done: usize,
}

pub struct Nam {
    values: [f64; 5],
    models: [Option<Model>; MODELS],
    /// The capture that sounds (or fades in).
    active: usize,
    fade: Option<Fade>,
    /// Frames a change of capture fades over; 0 until activated (changes then are at once).
    fade_len: usize,
    /// The signal for the capture fading out.
    scratch: Vec<f32>,
    input: f32,
    /// Output gain of each capture, its loudness brought to the target.
    output: [f32; MODELS],
    /// DC blocker: last input and output, and its pole.
    dc_x: f32,
    dc_y: f32,
    dc_pole: f32,
}

impl Default for Nam {
    fn default() -> Self {
        let mut values = [0.0; 5];
        for (v, p) in values.iter_mut().zip(PARAMS) {
            *v = p.default;
        }
        Self {
            values,
            models: Default::default(),
            active: 0,
            fade: None,
            fade_len: 0,
            scratch: Vec::new(),
            input: 1.0,
            output: [1.0; MODELS],
            dc_x: 0.0,
            dc_y: 0.0,
            dc_pole: 0.995,
        }
    }
}

fn index(id: &str) -> Option<usize> {
    PARAMS.iter().position(|p| p.id == id)
}

/// The capture slot of file slot `id` ("model" is the first).
fn model_slot(id: &str) -> Option<usize> {
    FILES.iter().position(|f| f.id == id)
}

/// The smooth half of a cosine: 0 at 0, 1 at 1, flat at both ends.
fn curve(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    0.5 - 0.5 * (x * std::f32::consts::PI).cos()
}

/// Runs `model` on `io` with gain `gain`; without a model the signal passes.
fn run(model: Option<&mut Model>, gain: f32, io: &mut [f32]) {
    if let Some(model) = model {
        model.process_buffer(io);
        for v in io.iter_mut() {
            *v *= gain;
        }
    }
}

impl Nam {
    fn update(&mut self) {
        self.input = db_to_gain(self.values[0]) as f32;
        let gain = db_to_gain(self.values[1]) as f32;
        let normalize = self.values[3] >= 0.5;
        let size = (self.values[2] / 100.0) as f32;
        for (model, output) in self.models.iter_mut().zip(&mut self.output) {
            let level = match (model.as_ref(), normalize) {
                (Some(model), true) => model
                    .loudness()
                    .map(|l| 10f32.powf((TARGET_LOUDNESS_DB - l) / 20.0))
                    .unwrap_or(1.0),
                _ => 1.0,
            };
            *output = gain * level;
            if let Some(slim) = model.as_mut().and_then(Model::as_slimmable_mut) {
                // At 100 % no `max_value` exceeds the size, which picks the full model.
                slim.set_slim_size(size);
            }
        }
    }

    /// Makes capture `to` (0-based) the one that sounds: at once before activation, else fading
    /// from the one heard now. A change during a fade lets the capture fading out go at once.
    fn choose(&mut self, to: usize) {
        if to == self.active {
            return;
        }
        let from = std::mem::replace(&mut self.active, to);
        self.fade = (self.fade_len > 0).then_some(Fade { from, done: 0 });
    }

    /// Fills every model's history with silence, so that the first block sounds clean.
    fn settle(&mut self) {
        for model in self.models.iter_mut().flatten() {
            model.reset();
            let mut silence = vec![0.0; model.receptive_field()];
            model.process_buffer(&mut silence);
        }
    }

    /// How many captures are loaded.
    #[cfg(test)]
    fn loaded(&self) -> usize {
        self.models.iter().flatten().count()
    }
}

impl Plugin for Nam {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        if let Some(i) = index(id) {
            self.values[i] = value;
            if i == MODEL_PARAM {
                let to = (value.round() as usize).clamp(1, MODELS) - 1;
                self.choose(to);
            } else {
                self.update();
            }
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        index(id).map(|i| self.values[i])
    }
    fn files(&self) -> &'static [FileSlot] {
        FILES
    }
    fn load_file(&mut self, id: &str, path: &std::path::Path) -> Result<(), String> {
        let Some(slot) = model_slot(id) else {
            return Err(format!("no file slot \"{id}\""));
        };
        let unreadable = |e: nam_rs::Error| {
            crate::trf!(
                "The amp model could not be loaded: {}",
                "Das Amp-Modell konnte nicht geladen werden: {}",
                e
            )
        };
        let file = NamModel::from_file(path).map_err(unreadable)?;
        self.models[slot] = Some(Model::from_nam(&file).map_err(unreadable)?);
        self.update();
        Ok(())
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        for model in self.models.iter().flatten() {
            let expected = model.expected_sample_rate();
            if (expected - rate as f64).abs() > 0.5 {
                return Err(crate::trf!(
                    "The amp model needs {} Hz, the audio device runs at {} Hz. Set the device to {} Hz in the audio settings.",
                    "Das Amp-Modell braucht {} Hz, das Audiogerät läuft mit {} Hz. Stell das Gerät in den Audio-Einstellungen auf {} Hz.",
                    expected,
                    rate,
                    expected
                ));
            }
        }
        // 20 Hz corner.
        self.dc_pole = (1.0 - 2.0 * std::f64::consts::PI * 20.0 / rate as f64) as f32;
        self.fade_len = ((rate as f64 * FADE_SECONDS) as usize).max(1);
        self.fade = None;
        if self.models.iter().flatten().count() > 1 {
            self.scratch = vec![0.0; FADE_BLOCK];
        }
        self.update();
        self.settle();
        self.dc_x = 0.0;
        self.dc_y = 0.0;
        Ok(())
    }
    fn reset(&mut self) {
        // No allocation here: only the models' state is cleared, their warm-up comes with play.
        for model in self.models.iter_mut().flatten() {
            model.reset();
        }
        self.fade = None;
        self.dc_x = 0.0;
        self.dc_y = 0.0;
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        let frames = left.len();
        // A slot without a file (taken out after a scene chose it) plays the first model.
        let slot = |i: usize| if self.models[i].is_some() { i } else { 0 };
        let fading = self
            .fade
            .as_ref()
            .filter(|_| frames <= self.scratch.len())
            .map(|fade| (slot(fade.from), fade.done));
        let to = slot(self.active);
        if fading.is_none() {
            // A block too long to fade changes at once.
            self.fade = None;
            if self.models[to].is_none() {
                return;
            }
        }
        if self.input != 1.0 {
            for v in left.iter_mut() {
                *v *= self.input;
            }
        }
        match fading {
            Some((from, done)) => {
                let old = &mut self.scratch[..frames];
                old.copy_from_slice(left);
                run(self.models[from].as_mut(), self.output[from], old);
                run(self.models[to].as_mut(), self.output[to], left);
                let len = self.fade_len as f32;
                for (i, (new, old)) in left.iter_mut().zip(old.iter()).enumerate() {
                    let gain = curve((done + i + 1) as f32 / len);
                    *new = *new * gain + *old * (1.0 - gain);
                }
                if done + frames >= self.fade_len {
                    self.fade = None;
                } else if let Some(fade) = &mut self.fade {
                    fade.done = done + frames;
                }
            }
            None => run(self.models[to].as_mut(), self.output[to], left),
        }
        for v in left.iter_mut() {
            let x = *v;
            self.dc_y = x - self.dc_x + self.dc_pole * self.dc_y;
            self.dc_x = x;
            *v = self.dc_y;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn testdata(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/native_audio/fx/testdata")
            .join(name)
    }

    fn played(nam: &mut Nam) -> Vec<f32> {
        let mut left: Vec<f32> = (0..4_800)
            .map(|i| 0.3 * (i as f32 * 0.0574).sin())
            .collect();
        let mut right = vec![0.0; left.len()];
        nam.process(&mut left, &mut right);
        left
    }

    #[test]
    fn an_a1_model_shapes_the_sound_and_settles_clean() {
        let mut nam = Nam::default();
        nam.load_file("model", &testdata("wavenet.nam")).unwrap();
        nam.activate(48_000).unwrap();
        let out = played(&mut nam);
        assert!(out.iter().all(|v| v.is_finite()));
        assert!(out.iter().any(|v| v.abs() > 1e-3));
        // Silence in, (nearly) silence out: the DC blocker removes the model's offset.
        let mut silence = vec![0.0; 48_000];
        let mut right = vec![0.0; 48_000];
        nam.process(&mut silence, &mut right);
        assert!(silence[40_000..].iter().all(|v| v.abs() < 1e-3));
    }

    #[test]
    fn an_a2_model_switches_size() {
        let mut nam = Nam::default();
        nam.load_file("model", &testdata("slimmable_container.nam"))
            .unwrap();
        nam.activate(48_000).unwrap();
        let full = played(&mut nam);
        nam.set_param("size", 0.0);
        nam.reset();
        let small = played(&mut nam);
        assert!(full.iter().zip(&small).any(|(a, b)| (a - b).abs() > 1e-4));
    }

    #[test]
    fn a_model_at_another_rate_is_refused_with_a_hint() {
        let mut nam = Nam::default();
        nam.load_file("model", &testdata("wavenet.nam")).unwrap();
        let error = nam.activate(44_100).unwrap_err();
        assert!(error.contains("48000"), "{error}");
    }

    #[test]
    fn without_a_model_it_passes_through() {
        let mut nam = Nam::default();
        nam.activate(44_100).unwrap();
        let mut left = vec![0.25f32; 16];
        let mut right = vec![0.0; 16];
        nam.process(&mut left, &mut right);
        assert!(left.iter().all(|v| *v == 0.25));
    }

    #[test]
    fn every_slot_loads_and_the_model_value_picks_the_capture() {
        let mut nam = Nam::default();
        nam.load_file("model", &testdata("wavenet.nam")).unwrap();
        nam.load_file("model3", &testdata("wavenet.nam")).unwrap();
        assert_eq!(nam.loaded(), 2);
        assert!(nam.load_file("model9", &testdata("wavenet.nam")).is_err());
        nam.set_param("model", 3.0);
        assert_eq!(nam.active, 2);
        // Out of range and in between: the nearest slot.
        nam.set_param("model", 42.0);
        assert_eq!(nam.active, MODELS - 1);
        nam.set_param("model", 1.4);
        assert_eq!(nam.active, 0);
        // Before activation a change does not fade.
        assert!(nam.fade.is_none());
    }

    #[test]
    fn changing_the_capture_fades_without_a_jump() {
        let mut one = Nam::default();
        one.load_file("model", &testdata("wavenet.nam")).unwrap();
        one.activate(48_000).unwrap();
        let mut two = Nam::default();
        two.load_file("model", &testdata("wavenet.nam")).unwrap();
        two.load_file("model2", &testdata("wavenet.nam")).unwrap();
        two.activate(48_000).unwrap();
        // The same capture in both slots: the change must not be heard at all.
        let block = |nam: &mut Nam, from: usize| -> Vec<f32> {
            let mut left: Vec<f32> = (from..from + 256)
                .map(|i| 0.3 * (i as f32 * 0.0574).sin())
                .collect();
            let mut right = vec![0.0; left.len()];
            nam.process(&mut left, &mut right);
            left
        };
        let mut heard = Vec::new();
        let mut want = Vec::new();
        for b in 0..20 {
            if b == 4 {
                two.set_param("model", 2.0);
                assert!(two.fade.is_some());
            }
            heard.extend(block(&mut two, b * 256));
            want.extend(block(&mut one, b * 256));
        }
        assert!(two.fade.is_none(), "the fade ends after 30 ms");
        assert_eq!(two.active, 1);
        // Slot 2 was not running before, so its history differs; the fade keeps that from
        // jumping: no step between samples larger than the steady signal has.
        let steepest = |s: &[f32]| {
            s.windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .fold(0.0f32, f32::max)
        };
        assert!(heard.iter().all(|v| v.is_finite()));
        assert!(
            steepest(&heard) <= 1.5 * steepest(&want) + 1e-3,
            "{} against {}",
            steepest(&heard),
            steepest(&want)
        );
        // After the fade both sound alike again.
        let tail = heard.len() - 256;
        let late = heard[tail..]
            .iter()
            .zip(&want[tail..])
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(late < 0.05, "largest difference late {late}");
    }

    #[test]
    fn an_empty_slot_plays_the_first_model() {
        let mut first = Nam::default();
        first.load_file("model", &testdata("wavenet.nam")).unwrap();
        first.activate(48_000).unwrap();
        let want = played(&mut first);
        let mut nam = Nam::default();
        nam.load_file("model", &testdata("wavenet.nam")).unwrap();
        nam.set_param("model", 2.0);
        nam.activate(48_000).unwrap();
        assert_eq!(played(&mut nam), want);
    }

    #[test]
    fn every_model_must_fit_the_rate() {
        let mut nam = Nam::default();
        nam.load_file("model2", &testdata("wavenet.nam")).unwrap();
        assert!(nam.activate(44_100).is_err());
    }
}
