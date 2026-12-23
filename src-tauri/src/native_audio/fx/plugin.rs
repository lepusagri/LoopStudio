//! One link of an effect chain.

use serde::Serialize;

/// A parameter as the interface shows it. Values are plain numbers in `unit`.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub min: f64,
    pub max: f64,
    pub default: f64,
    /// "dB", "ms", "Hz", "%" or empty.
    pub unit: &'static str,
}

impl ParamInfo {
    pub fn clamp(&self, value: f64) -> f64 {
        if value.is_finite() {
            value.clamp(self.min, self.max)
        } else {
            self.default
        }
    }
}

/// A file a plugin reads (an amp model, an impulse response).
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSlot {
    pub id: &'static str,
    pub name: &'static str,
    /// File name extensions without the dot ("nam", "wav").
    pub extensions: &'static [&'static str],
}

/// What every link of a chain can do, built in or loaded from outside.
///
/// The chain starts mono (one guitar) and becomes stereo at the first plugin that says so.
/// A mono plugin works on `left` alone and leaves `right` untouched; a stereo plugin gets both.
/// Behind a stereo plugin a mono one runs through [`Plugin::process_sides`].
pub trait Plugin: Send {
    /// The plugin's kind as stored in presets ("gate", "eq", …).
    fn kind(&self) -> &'static str;
    fn stereo(&self) -> bool {
        false
    }
    fn params(&self) -> &'static [ParamInfo];
    /// Sets parameter `id` (already clamped by the chain). Unknown ids are ignored.
    fn set_param(&mut self, id: &str, value: f64);
    /// Sets parameter `id` of a plugin from outside (VST3: its `ParamID`) to `value`, normalized
    /// from 0 to 1: what a scene changes in such a plugin. No allocation: fit for the callback.
    fn set_external(&mut self, id: u32, value: f64) {
        let _ = (id, value);
    }
    /// Reads a parameter back, as CLAP hosts do (tests and external plugins use it).
    #[allow(dead_code)]
    fn param(&self, id: &str) -> Option<f64>;
    fn files(&self) -> &'static [FileSlot] {
        &[]
    }
    /// Reads the file for slot `id`. Called before `activate`, outside the callback.
    fn load_file(&mut self, id: &str, path: &std::path::Path) -> Result<(), String> {
        let _ = path;
        Err(format!("no file slot \"{id}\""))
    }
    /// Prepares for `rate`; may allocate. Called before the first block, outside the callback.
    /// Fails when the plugin cannot run at that rate.
    fn activate(&mut self, rate: u32) -> Result<(), String>;
    /// Forgets the sound so far (tails, envelopes), without allocating.
    fn reset(&mut self);
    /// Processes one block in place. `left` and `right` have the same length.
    fn process(&mut self, left: &mut [f32], right: &mut [f32]);
    /// A mono plugin's block once the chain is stereo. As with a mono pedal or amp behind a
    /// stereo one, both sides go in mixed and come out the same, unless the plugin knows how to
    /// keep them apart.
    fn process_sides(&mut self, left: &mut [f32], right: &mut [f32]) {
        for (l, r) in left.iter_mut().zip(right.iter()) {
            *l = (*l + *r) * 0.5;
        }
        self.process(left, right);
        right.copy_from_slice(left);
    }
    /// Whether both sides are heard mixed into one (a single speaker): effects that throw the
    /// sound from side to side stay in the middle then. Called in the callback, every block.
    fn set_mono(&mut self, mono: bool) {
        let _ = mono;
    }
    /// Its chain was put into a slot of the callback (it is heard, not only kept ready).
    /// Called in the callback: no locks, no allocation.
    fn placed(&self) {}
}

/// Decibels to a factor.
pub fn db_to_gain(db: f64) -> f64 {
    10f64.powf(db / 20.0)
}

/// Gentle saturation like a tape or bucket-brigade stage: about linear for small signals,
/// rounding off towards ±1 (a rational fit of tanh, without allocation or table).
#[inline]
pub fn soft_clip(x: f32) -> f32 {
    let x = x.clamp(-3.0, 3.0);
    x * (27.0 + x * x) / (27.0 + 9.0 * x * x)
}
