//! A row of plugins and how it is stored.

use super::builtin;
use super::external::{self, PluginRef};
use super::plugin::{db_to_gain, Plugin};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One link as presets store it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LinkSpec {
    pub kind: String,
    pub bypass: bool,
    /// Parameters by id; missing ones keep the plugin's default.
    pub params: BTreeMap<String, f64>,
    /// Files by slot ("model", "ir"): absolute paths.
    pub files: BTreeMap<String, String>,
    /// A plugin from outside (`kind` "vst3"); see `external/`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external: Option<PluginRef>,
    /// The outside plugin's own state, Base64 (empty: its defaults). Its `params` are the
    /// plugin's own parameters by `ParamID` (normalized 0 to 1) that scenes change; they are set
    /// over the state, so scenes switch them without loading.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub state: String,
    /// Names the link while it runs, so that the plugin's window can be opened.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub id: String,
}

/// A chain as presets store it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChainSpec {
    pub links: Vec<LinkSpec>,
    /// Level after the last link.
    pub level_db: f64,
}

struct Link {
    plugin: Box<dyn Plugin>,
    bypass: bool,
    /// A switch on or off in progress.
    ramp: Option<Ramp>,
}

/// A link fading in (`on`) or out, `done` frames into [`Chain::ramp_len`].
struct Ramp {
    on: bool,
    done: usize,
}

/// How long switching a link on or off fades, in seconds.
const RAMP_SECONDS: f64 = 0.01;
/// Longest block a link fades in; longer blocks switch at once.
const RAMP_BLOCK: usize = 8192;

/// A chain ready for the audio callback.
pub struct Chain {
    links: Vec<Link>,
    level: f32,
    /// The level heard now, and the frames left until it is at `level`.
    level_now: f32,
    level_left: usize,
    ramp_len: usize,
    /// The signal before a fading link.
    dry_left: Vec<f32>,
    dry_right: Vec<f32>,
}

/// How one link sounds: on or off, and its parameter values in the plugin's order.
#[derive(Clone, Debug, PartialEq)]
pub struct LinkState {
    pub bypass: bool,
    pub values: Vec<f64>,
    /// An outside plugin's parameters that scenes change: `ParamID` and normalized value.
    pub external: Vec<(u32, f64)>,
}

/// An outside plugin's parameters from a link's `params`: keys that are `ParamID`s, values
/// held to 0 to 1.
pub fn external_params(params: &BTreeMap<String, f64>) -> Vec<(u32, f64)> {
    params
        .iter()
        .filter_map(|(id, &value)| {
            let id = id.parse::<u32>().ok()?;
            value.is_finite().then_some((id, value.clamp(0.0, 1.0)))
        })
        .collect()
}

/// Every link's switch and values, and the level: what a scene changes in a chain.
#[derive(Clone, Debug, PartialEq)]
pub struct ChainState {
    pub links: Vec<LinkState>,
    pub level: f32,
}

fn level_gain(db: f64) -> f32 {
    if db.is_finite() {
        db_to_gain(db.clamp(-60.0, 24.0)) as f32
    } else {
        1.0
    }
}

impl ChainSpec {
    /// Whether `other` has the same links with the same files: then a chain built from one
    /// becomes the other by switches and values alone, without loading anything.
    pub fn same_structure(&self, other: &ChainSpec) -> bool {
        self.same_structure_where(other, |a, b| a.state == b.state)
    }

    /// [`Self::same_structure`], with `same_state` deciding whether outside plugins' states
    /// count as the same.
    pub fn same_structure_where(
        &self,
        other: &ChainSpec,
        same_state: impl Fn(&LinkSpec, &LinkSpec) -> bool,
    ) -> bool {
        self.links.len() == other.links.len()
            && self.links.iter().zip(&other.links).all(|(a, b)| {
                a.kind == b.kind
                    && a.files == b.files
                    && a.external == b.external
                    && a.id == b.id
                    && same_state(a, b)
            })
    }

    /// Switches every cabinet off, for a real one on the output. Impulse responses that
    /// `is_pedal` knows as pedals (by their file) go on sounding.
    pub fn skip_cabinets(&mut self, is_pedal: impl Fn(&str) -> bool) {
        for link in &mut self.links {
            if link.kind == builtin::CABINET
                && !link.bypass
                && !link.files.get("ir").is_some_and(|file| is_pedal(file))
            {
                link.bypass = true;
            }
        }
    }

    /// The switches and values a chain built from this spec has.
    pub fn state(&self) -> Result<ChainState, String> {
        let links = self
            .links
            .iter()
            .map(|link| {
                if link.external.is_some() {
                    // Outside plugins keep their settings in their state.
                    return Ok(LinkState {
                        bypass: link.bypass,
                        values: Vec::new(),
                        external: external_params(&link.params),
                    });
                }
                let params = builtin::params(&link.kind).ok_or_else(|| unknown(&link.kind))?;
                Ok(LinkState {
                    bypass: link.bypass,
                    values: params
                        .iter()
                        .map(|info| {
                            info.clamp(link.params.get(info.id).copied().unwrap_or(info.default))
                        })
                        .collect(),
                    external: Vec::new(),
                })
            })
            .collect::<Result<_, String>>()?;
        Ok(ChainState {
            links,
            level: level_gain(self.level_db),
        })
    }
}

fn unknown(kind: &str) -> String {
    crate::trf!("Unknown effect \"{}\"", "Unbekannter Effekt „{}“", kind)
}

impl Chain {
    /// Builds and activates `spec` at `rate`. Allocates: call it outside the callback.
    pub fn build(spec: &ChainSpec, rate: u32) -> Result<Self, String> {
        let mut links = Vec::with_capacity(spec.links.len());
        for link in &spec.links {
            if let Some(outside) = &link.external {
                let mut plugin = external::create(
                    outside,
                    &link.state,
                    &link.id,
                    &external_params(&link.params),
                );
                if let Err(error) = plugin.activate(rate) {
                    eprintln!("[fx] plugin {} skipped: {error}", outside.name);
                    plugin = Box::new(external::Missing);
                }
                links.push(Link {
                    plugin,
                    bypass: link.bypass,
                    ramp: None,
                });
                continue;
            }
            let mut plugin = builtin::create(&link.kind).ok_or_else(|| unknown(&link.kind))?;
            debug_assert_eq!(plugin.kind(), link.kind);
            for info in plugin.params() {
                let value = link.params.get(info.id).copied().unwrap_or(info.default);
                plugin.set_param(info.id, info.clamp(value));
            }
            for (slot, path) in &link.files {
                if !plugin.files().iter().any(|f| f.id == slot) {
                    return Err(unknown(&format!("{}/{slot}", link.kind)));
                }
                plugin.load_file(slot, &super::store::locate(std::path::Path::new(path)))?;
            }
            plugin.activate(rate)?;
            links.push(Link {
                plugin,
                bypass: link.bypass,
                ramp: None,
            });
        }
        Ok(Self {
            links,
            level: level_gain(spec.level_db),
            level_now: level_gain(spec.level_db),
            level_left: 0,
            ramp_len: ((rate as f64 * RAMP_SECONDS) as usize).max(1),
            dry_left: vec![0.0; RAMP_BLOCK],
            dry_right: vec![0.0; RAMP_BLOCK],
        })
    }

    /// Sets switches, values and level as `state` says (made from a spec of the same structure;
    /// any other is ignored). With `smooth` a link switched on or off and the level fade over 10 ms; one
    /// switched on starts without the tails of before. No allocation: fit for the callback.
    pub fn adjust(&mut self, state: &ChainState, smooth: bool) {
        if state.links.len() != self.links.len() {
            return;
        }
        for (link, want) in self.links.iter_mut().zip(&state.links) {
            for &(id, value) in &want.external {
                link.plugin.set_external(id, value);
            }
            for (info, &value) in link.plugin.params().iter().zip(&want.values) {
                if link.plugin.param(info.id) != Some(value) {
                    link.plugin.set_param(info.id, value);
                }
            }
            if want.bypass != link.bypass {
                if !want.bypass {
                    link.plugin.reset();
                }
                link.bypass = want.bypass;
                link.ramp = smooth.then_some(Ramp {
                    on: !want.bypass,
                    done: 0,
                });
            }
        }
        if self.level != state.level {
            self.level = state.level;
            self.level_left = if smooth { self.ramp_len } else { 0 };
        }
    }

    pub fn is_empty(&self) -> bool {
        self.links.iter().all(|link| link.bypass)
    }

    /// Tells the links that the chain now runs in a slot (see [`Plugin::placed`]).
    pub fn placed(&self) {
        for link in &self.links {
            link.plugin.placed();
        }
    }

    /// Tells the links whether both sides are heard mixed into one (see [`Plugin::set_mono`]).
    pub fn set_mono(&mut self, mono: bool) {
        for link in &mut self.links {
            link.plugin.set_mono(mono);
        }
    }

    /// Forgets tails and envelopes.
    pub fn reset(&mut self) {
        for link in &mut self.links {
            link.plugin.reset();
        }
    }

    /// The kind of every link, in order (bypassed ones too).
    pub fn kinds(&self) -> Vec<&'static str> {
        self.links.iter().map(|link| link.plugin.kind()).collect()
    }

    /// Runs the mono signal in `left` through the chain; `right` gets the second channel.
    /// Both slices must have the same length; `right`'s content on entry does not matter.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.process_with(left, right, |_, run| run());
    }

    /// Like [`Self::process`], adding each link's time in seconds to `spent` (one entry per
    /// link, as [`Self::kinds`] lists them; bypassed links add nothing). No allocation.
    pub fn process_measured(&mut self, left: &mut [f32], right: &mut [f32], spent: &mut [f64]) {
        self.process_with(left, right, |i, run| {
            let started = std::time::Instant::now();
            run();
            if let Some(s) = spent.get_mut(i) {
                *s += started.elapsed().as_secs_f64();
            }
        });
    }

    #[inline(always)]
    fn process_with(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        mut around: impl FnMut(usize, &mut dyn FnMut()),
    ) {
        let mut mono = true;
        let frames = left.len();
        let ramp_len = self.ramp_len;
        for (i, link) in self.links.iter_mut().enumerate() {
            if link.bypass && link.ramp.is_none() {
                continue;
            }
            let stereo = link.plugin.stereo();
            if mono && stereo {
                right.copy_from_slice(left);
                mono = false;
            }
            // A mono plugin behind a stereo one still has both sides to care for.
            let sides = !stereo && !mono;
            let mut process = |left: &mut [f32], right: &mut [f32]| {
                if sides {
                    link.plugin.process_sides(left, right);
                } else {
                    link.plugin.process(left, right);
                }
            };
            let Some(ramp) = link.ramp.as_mut().filter(|_| frames <= RAMP_BLOCK) else {
                // No fade, or a block too long for one: the switch holds at once.
                link.ramp = None;
                if !link.bypass {
                    around(i, &mut || process(left, right));
                }
                continue;
            };
            let (dry_left, dry_right) =
                (&mut self.dry_left[..frames], &mut self.dry_right[..frames]);
            dry_left.copy_from_slice(left);
            dry_right.copy_from_slice(right);
            around(i, &mut || process(left, right));
            for j in 0..frames {
                let x = ((ramp.done + j + 1) as f32 / ramp_len as f32).min(1.0);
                let wet = if ramp.on { x } else { 1.0 - x };
                left[j] = left[j] * wet + dry_left[j] * (1.0 - wet);
                right[j] = right[j] * wet + dry_right[j] * (1.0 - wet);
            }
            ramp.done += frames;
            if ramp.done >= ramp_len {
                link.ramp = None;
            }
        }
        if mono {
            right.copy_from_slice(left);
        }
        // Turning the output while playing must not click: it moves to its new value in steps.
        let gliding = self.level_left.min(frames);
        for j in 0..gliding {
            self.level_now += (self.level - self.level_now) / self.level_left as f32;
            self.level_left -= 1;
            left[j] *= self.level_now;
            right[j] *= self.level_now;
        }
        if self.level_left == 0 {
            self.level_now = self.level;
        }
        let (left, right) = (&mut left[gliding..], &mut right[gliding..]);
        if self.level != 1.0 {
            for sample in left.iter_mut().chain(right.iter_mut()) {
                *sample *= self.level;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(kind: &str, params: &[(&str, f64)]) -> LinkSpec {
        LinkSpec {
            kind: kind.into(),
            bypass: false,
            params: params.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
            files: BTreeMap::new(),
            ..Default::default()
        }
    }

    #[test]
    fn a_real_cabinet_takes_the_place_of_those_in_the_chain() {
        let cabinet = |file: &str| {
            let mut cabinet = link("cabinet", &[("level", -12.0)]);
            cabinet.files.insert("ir".into(), file.into());
            cabinet
        };
        let spec = ChainSpec {
            links: vec![
                cabinet("acoustic.wav"),
                link("eq", &[]),
                cabinet("4x12.wav"),
            ],
            level_db: 0.0,
        };
        let mut heard = spec.clone();
        heard.skip_cabinets(|file| file == "acoustic.wav");
        let off: Vec<bool> = heard.links.iter().map(|l| l.bypass).collect();
        assert_eq!(
            off,
            [false, false, true],
            "only the speaker cabinet is passed over"
        );
        // So switching fades instead of loading the chain anew.
        assert!(spec.same_structure(&heard));

        let plain = ChainSpec {
            links: vec![link("cabinet", &[("level", -12.0)])],
            level_db: 0.0,
        };
        let mut skipped = plain.clone();
        skipped.skip_cabinets(|_| false);
        let mut chain = Chain::build(&plain, 48_000).unwrap();
        chain.adjust(&skipped.state().unwrap(), true);
        let (mut left, mut right) = (vec![0.5f32; 4800], vec![0.0f32; 4800]);
        chain.process(&mut left, &mut right);
        assert!(left[0] < 0.2, "fades from the cabinet: {}", left[0]);
        let jump = left
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        assert!(jump < 0.01, "no click: {jump}");
        assert_eq!(left[4799], 0.5, "then the signal passes as it is");
    }

    #[test]
    fn measured_processing_sounds_the_same_and_times_each_link() {
        let mut off = link("reverb", &[]);
        off.bypass = true;
        let spec = ChainSpec {
            // A flat EQ returns at once and can measure 0 s on Windows: give it work to time.
            links: vec![
                link("gate", &[]),
                link("eq", &[("bass", 6.0)]),
                off,
                link("reverb", &[]),
            ],
            level_db: -3.0,
        };
        let mut plain = Chain::build(&spec, 48_000).unwrap();
        let mut measured = Chain::build(&spec, 48_000).unwrap();
        assert_eq!(measured.kinds(), vec!["gate", "eq", "reverb", "reverb"]);
        let signal: Vec<f32> = (0..4_800).map(|i| (i as f32 * 0.03).sin() * 0.3).collect();
        let (mut l1, mut r1) = (signal.clone(), vec![0.0; 4_800]);
        let (mut l2, mut r2) = (signal, vec![0.0; 4_800]);
        let mut spent = vec![0.0; 4];
        plain.process(&mut l1, &mut r1);
        measured.process_measured(&mut l2, &mut r2, &mut spent);
        assert_eq!((l1, r1), (l2, r2));
        assert!(
            spent[0] > 0.0 && spent[1] > 0.0 && spent[3] > 0.0,
            "{spent:?}"
        );
        assert_eq!(spent[2], 0.0, "a bypassed link takes no time");
    }

    #[test]
    fn an_empty_chain_copies_the_guitar_to_both_sides() {
        let mut chain = Chain::build(&ChainSpec::default(), 48_000).unwrap();
        let mut left = vec![0.5, -0.25, 0.125];
        let mut right = vec![9.0; 3];
        chain.process(&mut left, &mut right);
        assert_eq!(left, right);
        assert_eq!(left, vec![0.5, -0.25, 0.125]);
    }

    #[test]
    fn the_level_applies_after_the_last_link() {
        let spec = ChainSpec {
            links: vec![],
            level_db: -6.0206,
        };
        let mut chain = Chain::build(&spec, 48_000).unwrap();
        let mut left = vec![1.0; 4];
        let mut right = vec![0.0; 4];
        chain.process(&mut left, &mut right);
        assert!((left[0] - 0.5).abs() < 1e-3 && (right[3] - 0.5).abs() < 1e-3);
    }

    #[test]
    fn turning_the_level_glides_over_10_ms() {
        let spec = |level_db| ChainSpec {
            links: vec![],
            level_db,
        };
        let mut chain = Chain::build(&spec(0.0), 48_000).unwrap();
        chain.adjust(&spec(-60.0).state().unwrap(), true);
        let mut heard = Vec::new();
        for _ in 0..10 {
            let (mut left, mut right) = (vec![1.0; 100], vec![0.0; 100]);
            chain.process(&mut left, &mut right);
            assert_eq!(left, right);
            heard.extend(left);
        }
        // 480 frames in even steps from 1 to 0.001, then exactly there.
        assert!((heard[239] - 0.5).abs() < 0.01, "{}", heard[239]);
        assert!(heard.windows(2).all(|w| (w[0] - w[1]).abs() < 0.0022));
        assert!(heard[480..].iter().all(|v| (v - 0.001).abs() < 1e-6));
    }

    #[test]
    fn a_scene_switches_links_and_values_without_a_rebuild_and_fades() {
        let base = ChainSpec {
            links: vec![
                link("eq", &[("bass", 0.0)]),
                link("reverb", &[("mix", 30.0)]),
            ],
            level_db: 0.0,
        };
        let mut scene = base.clone();
        scene.links[1].bypass = true;
        scene.links[0].params.insert("bass".into(), 6.0);
        scene.level_db = -6.0;
        assert!(base.same_structure(&scene));
        let mut other = base.clone();
        other.links[1].kind = "gate".into();
        assert!(!base.same_structure(&other));

        let mut chain = Chain::build(&base, 48_000).unwrap();
        let mut built = Chain::build(&scene, 48_000).unwrap();
        chain.adjust(&scene.state().unwrap(), true);
        assert_eq!(chain.links[0].plugin.param("bass"), Some(6.0));
        assert!(chain.links[1].bypass && chain.links[1].ramp.is_some());
        // The reverb fades out over 10 ms (480 frames), then sounds like the chain built so.
        let signal: Vec<f32> = (0..2_048).map(|i| (i as f32 * 0.07).sin() * 0.3).collect();
        let (mut l1, mut r1) = (signal.clone(), vec![0.0; 2_048]);
        chain.process(&mut l1, &mut r1);
        assert!(chain.links[1].ramp.is_none());
        let (mut l2, mut r2) = (signal.clone(), vec![0.0; 2_048]);
        built.process(&mut l2, &mut r2);
        assert!(l1.iter().all(|v| v.is_finite()));
        for i in 1_500..2_048 {
            assert!((l1[i] - l2[i]).abs() < 1e-4, "{i}: {} {}", l1[i], l2[i]);
        }
        // A state of another structure is ignored.
        chain.adjust(&ChainSpec::default().state().unwrap(), true);
        assert_eq!(chain.links.len(), 2);
    }

    /// A stereo chorus in front, then `kind`: what comes out on both sides for a tone.
    fn behind_a_chorus(kind: &str, params: &[(&str, f64)]) -> (Vec<f32>, Vec<f32>) {
        let spec = ChainSpec {
            links: vec![link("chorus", &[("mix", 100.0)]), link(kind, params)],
            level_db: 0.0,
        };
        let mut chain = Chain::build(&spec, 48_000).unwrap();
        let mut left: Vec<f32> = (0..24_000).map(|i| (i as f32 * 0.05).sin() * 0.4).collect();
        let mut right = vec![0.0; left.len()];
        for (l, r) in left.chunks_mut(256).zip(right.chunks_mut(256)) {
            chain.process(l, r);
        }
        (left.split_off(4_800), right.split_off(4_800))
    }

    fn loudness(samples: &[f32]) -> f32 {
        (samples.iter().map(|v| v * v).sum::<f32>() / samples.len() as f32).sqrt()
    }

    #[test]
    fn a_mono_effect_behind_a_stereo_one_works_on_both_sides() {
        let (dry_l, dry_r) = behind_a_chorus("eq", &[]);
        assert!(dry_l != dry_r);
        // EQ, compressor and gate keep the sides apart and treat them alike.
        for (kind, params) in [
            (
                "eq",
                vec![("bass", -12.0), ("mid", -12.0), ("treble", -12.0)],
            ),
            (
                "compressor",
                vec![("threshold", -40.0), ("ratio", 10.0), ("makeup", 0.0)],
            ),
            ("gate", vec![("threshold", 0.0)]),
        ] {
            let (l, r) = behind_a_chorus(kind, &params);
            let (by_l, by_r) = (
                loudness(&l) / loudness(&dry_l),
                loudness(&r) / loudness(&dry_r),
            );
            assert!(by_l < 0.6, "{kind}: left {by_l}");
            assert!((by_l - by_r).abs() < 0.05, "{kind}: {by_l} {by_r}");
            assert!(kind == "gate" || l != r, "{kind} keeps the width");
        }
        // Cabinet, amp and pitch have one input, like the real thing: nothing passes them dry.
        for (kind, params) in [
            ("cabinet", vec![("level", -12.0)]),
            ("nam", vec![]),
            ("pitch", vec![("semitones", -12.0)]),
        ] {
            let (l, r) = behind_a_chorus(kind, &params);
            assert!(l == r, "{kind}");
            assert!(loudness(&l) > 0.0, "{kind}");
        }
    }

    #[test]
    fn unknown_effects_are_refused() {
        let spec = ChainSpec {
            links: vec![link("fuzz-9000", &[])],
            level_db: 0.0,
        };
        assert!(Chain::build(&spec, 48_000).is_err());
    }

    #[test]
    fn bypassed_links_change_nothing() {
        let mut gate = link("gate", &[("threshold", 0.0)]);
        gate.bypass = true;
        let spec = ChainSpec {
            links: vec![gate],
            level_db: 0.0,
        };
        let mut chain = Chain::build(&spec, 48_000).unwrap();
        assert!(chain.is_empty());
        let mut left = vec![0.01; 64];
        let mut right = vec![0.0; 64];
        chain.process(&mut left, &mut right);
        assert!(left.iter().all(|v| *v == 0.01));
    }

    #[test]
    fn presets_read_back_as_written() {
        let spec = ChainSpec {
            links: vec![link("gate", &[("threshold", -50.0)]), link("reverb", &[])],
            level_db: -3.0,
        };
        let json = serde_json::to_string(&spec).unwrap();
        assert!(json.contains("\"levelDb\""));
        let back: ChainSpec = serde_json::from_str(&json).unwrap();
        assert_eq!(back, spec);
        // Older or hand-written presets may leave fields out.
        let short: ChainSpec = serde_json::from_str(r#"{"links":[{"kind":"eq"}]}"#).unwrap();
        assert_eq!(short.links[0].kind, "eq");
        assert!(!short.links[0].bypass);
    }

    #[test]
    fn a_full_chain_turns_stereo_at_the_reverb() {
        let spec = ChainSpec {
            links: vec![
                link("gate", &[]),
                link("eq", &[("bass", 3.0)]),
                link("reverb", &[("mix", 50.0)]),
            ],
            level_db: 0.0,
        };
        let mut chain = Chain::build(&spec, 44_100).unwrap();
        let mut left = vec![0f32; 4096];
        let mut right = vec![0f32; 4096];
        for (i, v) in left.iter_mut().enumerate().take(400) {
            *v = (i as f32 * 0.05).sin() * 0.5;
        }
        chain.process(&mut left, &mut right);
        assert!(left.iter().chain(&right).all(|v| v.is_finite()));
        // The reverb's two sides are not the same.
        assert!(left.iter().zip(&right).any(|(l, r)| (l - r).abs() > 1e-4));
    }

    #[test]
    fn amp_and_cabinet_load_their_files_and_missing_files_are_reported() {
        let data = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/native_audio/fx/testdata");
        let mut amp = link("nam", &[("size", 0.0)]);
        amp.files.insert(
            "model".into(),
            data.join("slimmable_container.nam").display().to_string(),
        );
        let spec = ChainSpec {
            links: vec![link("gate", &[]), amp.clone(), link("cabinet", &[])],
            level_db: 0.0,
        };
        let mut chain = Chain::build(&spec, 48_000).unwrap();
        let mut left: Vec<f32> = (0..2_048).map(|i| 0.3 * (i as f32 * 0.05).sin()).collect();
        let mut right = vec![0.0; 2_048];
        chain.process(&mut left, &mut right);
        assert!(left.iter().all(|v| v.is_finite()) && left == right);

        amp.files.insert(
            "model".into(),
            data.join("missing.nam").display().to_string(),
        );
        let spec = ChainSpec {
            links: vec![amp],
            level_db: 0.0,
        };
        assert!(Chain::build(&spec, 48_000).is_err());
    }
}
