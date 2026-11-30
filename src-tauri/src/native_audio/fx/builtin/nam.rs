//! Amp: a Neural Amp Modeler capture (`.nam`), A1 or A2, through nam-rs (MIT). Without a model
//! it passes the signal through.
//!
//! A2 files with several sizes (SlimmableContainer) get the "size" dial: small for weak devices,
//! full for the best sound. Levels follow the reference plugin: the model's loudness is brought
//! to -18 dBFS when the file records it, and a DC blocker follows the model.

use super::super::plugin::{db_to_gain, FileSlot, ParamInfo, Plugin};
use nam_rs::{Model, NamModel};

pub const KIND: &str = "nam";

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
];

pub const FILES: &[FileSlot] = &[FileSlot {
    id: "model",
    name: "Amp model",
    extensions: &["nam"],
}];

/// Where the reference plugin puts a model's loudness.
const TARGET_LOUDNESS_DB: f32 = -18.0;

pub struct Nam {
    values: [f64; 4],
    model: Option<Model>,
    input: f32,
    output: f32,
    /// DC blocker: last input and output, and its pole.
    dc_x: f32,
    dc_y: f32,
    dc_pole: f32,
}

impl Default for Nam {
    fn default() -> Self {
        let mut values = [0.0; 4];
        for (v, p) in values.iter_mut().zip(PARAMS) {
            *v = p.default;
        }
        Self {
            values,
            model: None,
            input: 1.0,
            output: 1.0,
            dc_x: 0.0,
            dc_y: 0.0,
            dc_pole: 0.995,
        }
    }
}

fn index(id: &str) -> Option<usize> {
    PARAMS.iter().position(|p| p.id == id)
}

impl Nam {
    fn update(&mut self) {
        self.input = db_to_gain(self.values[0]) as f32;
        let normalize = match (&self.model, self.values[3] >= 0.5) {
            (Some(model), true) => model
                .loudness()
                .map(|l| 10f32.powf((TARGET_LOUDNESS_DB - l) / 20.0))
                .unwrap_or(1.0),
            _ => 1.0,
        };
        self.output = db_to_gain(self.values[1]) as f32 * normalize;
        let size = (self.values[2] / 100.0) as f32;
        if let Some(slim) = self.model.as_mut().and_then(Model::as_slimmable_mut) {
            // At 100 % no `max_value` exceeds the size, which picks the full model.
            slim.set_slim_size(size);
        }
    }

    /// Fills the model's history with silence, so that the first block sounds clean.
    fn settle(&mut self) {
        if let Some(model) = &mut self.model {
            model.reset();
            let mut silence = vec![0.0; model.receptive_field()];
            model.process_buffer(&mut silence);
        }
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
            self.update();
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        index(id).map(|i| self.values[i])
    }
    fn files(&self) -> &'static [FileSlot] {
        FILES
    }
    fn load_file(&mut self, id: &str, path: &std::path::Path) -> Result<(), String> {
        if id != "model" {
            return Err(format!("no file slot \"{id}\""));
        }
        let unreadable = |e: nam_rs::Error| {
            crate::trf!(
                "The amp model could not be loaded: {}",
                "Das Amp-Modell konnte nicht geladen werden: {}",
                e
            )
        };
        let file = NamModel::from_file(path).map_err(unreadable)?;
        self.model = Some(Model::from_nam(&file).map_err(unreadable)?);
        self.update();
        Ok(())
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        if let Some(model) = &self.model {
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
        self.update();
        self.settle();
        self.dc_x = 0.0;
        self.dc_y = 0.0;
        Ok(())
    }
    fn reset(&mut self) {
        // No allocation here: only the model's state is cleared, its warm-up comes with play.
        if let Some(model) = &mut self.model {
            model.reset();
        }
        self.dc_x = 0.0;
        self.dc_y = 0.0;
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        let Some(model) = &mut self.model else {
            return;
        };
        if self.input != 1.0 {
            for v in left.iter_mut() {
                *v *= self.input;
            }
        }
        model.process_buffer(left);
        for v in left.iter_mut() {
            let x = *v * self.output;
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
}
