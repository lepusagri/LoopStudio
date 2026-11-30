//! Cabinet: a speaker and microphone as an impulse response (WAV). Without a file it passes the
//! signal through.

use super::super::convolver::Convolver;
use super::super::plugin::{db_to_gain, FileSlot, ParamInfo, Plugin};
use super::super::wav;

pub const KIND: &str = "cabinet";

pub const PARAMS: &[ParamInfo] = &[ParamInfo {
    id: "level",
    name: "Level",
    min: -24.0,
    max: 12.0,
    default: 0.0,
    unit: "dB",
}];

pub const FILES: &[FileSlot] = &[FileSlot {
    id: "ir",
    name: "Impulse response",
    extensions: &["wav"],
}];

/// Longest response used; cabinets need far less, longer files are rooms.
const MAX_SECONDS: f64 = 0.5;
/// Partition size of the convolution.
const BLOCK: usize = 128;

#[derive(Default)]
pub struct Cabinet {
    level_db: f64,
    level: f32,
    /// The file as read: its rate and samples.
    response: Option<(u32, Vec<f32>)>,
    convolver: Option<Convolver>,
}

impl Plugin for Cabinet {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn params(&self) -> &'static [ParamInfo] {
        PARAMS
    }
    fn set_param(&mut self, id: &str, value: f64) {
        if id == "level" {
            self.level_db = value;
            self.level = db_to_gain(value) as f32;
        }
    }
    fn param(&self, id: &str) -> Option<f64> {
        (id == "level").then_some(self.level_db)
    }
    fn files(&self) -> &'static [FileSlot] {
        FILES
    }
    fn load_file(&mut self, id: &str, path: &std::path::Path) -> Result<(), String> {
        if id != "ir" {
            return Err(format!("no file slot \"{id}\""));
        }
        let bytes = std::fs::read(path).map_err(|e| {
            crate::trf!(
                "The impulse response could not be read: {}",
                "Die Impulsantwort konnte nicht gelesen werden: {}",
                e
            )
        })?;
        let (rate, mut samples) = wav::read_mono(&bytes)?;
        samples.truncate((MAX_SECONDS * rate as f64) as usize);
        self.response = Some((rate, samples));
        Ok(())
    }
    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.level = db_to_gain(self.level_db) as f32;
        self.convolver = self.response.as_ref().map(|(from, samples)| {
            let mut response = wav::resample(samples, *from, rate);
            // Unit energy: about as loud as without the cabinet.
            let energy = response.iter().map(|v| v * v).sum::<f32>().sqrt();
            if energy > 1e-9 {
                for v in &mut response {
                    *v /= energy;
                }
            }
            Convolver::new(&response, BLOCK)
        });
        Ok(())
    }
    fn reset(&mut self) {
        if let Some(convolver) = &mut self.convolver {
            convolver.reset();
        }
    }
    fn process(&mut self, left: &mut [f32], _right: &mut [f32]) {
        if let Some(convolver) = &mut self.convolver {
            convolver.process(left);
        }
        if self.level != 1.0 {
            for v in left.iter_mut() {
                *v *= self.level;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_at_another_rate_still_shapes_the_sound() {
        let dir = std::env::temp_dir().join(format!("loopstudio-cab-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("cab.wav");
        // A short decaying response at 44.1 kHz, stereo.
        let response: Vec<f32> = (0..2_000)
            .flat_map(|i| {
                let v = ((i as f32) * 0.3).sin() * (-(i as f32) / 300.0).exp();
                [v, v]
            })
            .collect();
        std::fs::write(&path, wav::tests::wav(&response, 2, 44_100, true)).unwrap();
        let mut cabinet = Cabinet::default();
        cabinet.load_file("ir", &path).unwrap();
        cabinet.activate(48_000).unwrap();
        let mut left: Vec<f32> = vec![0.0; 4_800];
        left[0] = 1.0;
        let mut right = vec![0.0; 4_800];
        cabinet.process(&mut left, &mut right);
        let energy: f32 = left.iter().map(|v| v * v).sum();
        assert!((energy - 1.0).abs() < 0.05, "{energy}");
        assert!(left[10].abs() > 0.0);
        assert!(cabinet.load_file("ir", &dir.join("missing.wav")).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
