//! A row of plugins and how it is stored.

use super::builtin;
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
}

/// A chain ready for the audio callback.
pub struct Chain {
    links: Vec<Link>,
    level: f32,
}

fn unknown(kind: &str) -> String {
    crate::trf!("Unknown effect \"{}\"", "Unbekannter Effekt „{}“", kind)
}

impl Chain {
    /// Builds and activates `spec` at `rate`. Allocates: call it outside the callback.
    pub fn build(spec: &ChainSpec, rate: u32) -> Result<Self, String> {
        let mut links = Vec::with_capacity(spec.links.len());
        for link in &spec.links {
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
            });
        }
        let level = if spec.level_db.is_finite() {
            db_to_gain(spec.level_db.clamp(-60.0, 24.0)) as f32
        } else {
            1.0
        };
        Ok(Self { links, level })
    }

    pub fn is_empty(&self) -> bool {
        self.links.iter().all(|link| link.bypass)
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
        for (i, link) in self.links.iter_mut().enumerate() {
            if link.bypass {
                continue;
            }
            if mono && link.plugin.stereo() {
                right.copy_from_slice(left);
                mono = false;
            }
            around(i, &mut || link.plugin.process(left, right));
        }
        if mono {
            right.copy_from_slice(left);
        }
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
        }
    }

    #[test]
    fn measured_processing_sounds_the_same_and_times_each_link() {
        let mut off = link("reverb", &[]);
        off.bypass = true;
        let spec = ChainSpec {
            links: vec![link("gate", &[]), link("eq", &[]), off, link("reverb", &[])],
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
