//! How a chain sounds, measured: clean, edge of breakup, crunch or high gain. Test tones go
//! through the distorting part of the chain, faster than real time and unheard; the softer a tone
//! may be and still come back with overtones, the more gain the chain has.
//!
//! Only a suggestion for the user: the borders depend on how loud the guitar comes in, and lead,
//! acoustic and bass sounds do not show in the distortion at all.

use super::chain::{Chain, ChainSpec};
use serde::{Deserialize, Serialize};

/// The names are the interface's (`src/tones.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Clean,
    Edge,
    Crunch,
    HighGain,
}

/// Goes up when the measurement or its borders change: the library then measures its files again.
pub const VERSION: u32 = 1;

/// The rate amp models are made for.
const RATE: u32 = 48_000;
const BLOCK: usize = 480;
/// Blocks before the measurement (models and filters settle), and blocks measured.
const SETTLE: usize = 20;
const MEASURE: usize = 10;
/// Test tones in Hz: whole periods in the measured time.
const TONES: [f64; 3] = [110.0, 220.0, 440.0];
/// Share of overtones from which a tone counts as distorted.
const DISTORTED: f64 = 0.1;
/// Peaks in dBFS at which a chain that stays undistorted is clean, edge or crunch. Set by
/// the names in a public collection of 259 captures: amps called clean distort from about -18 dB
/// up, crunch channels of classic amps from -28 to -48 dB, high-gain channels below -50 dB.
const CLEAN_DB: f64 = -18.0;
const EDGE_DB: f64 = -27.0;
const CRUNCH_DB: f64 = -50.0;

/// The tone of every chain; none where nothing can be said: no amp model that is switched on, a
/// plugin from outside, or a file that cannot be loaded. Chains that differ in switches and values
/// alone (the scenes of a preset) load their files once when they follow each other.
pub fn measure(specs: &[ChainSpec]) -> Vec<Option<Tone>> {
    let mut last: Option<(ChainSpec, Option<Chain>)> = None;
    specs
        .iter()
        .map(|spec| {
            let spec = distorting(spec)?;
            let state = spec.state().ok()?;
            if !last.as_ref().is_some_and(|(s, _)| s.same_structure(&spec)) {
                last = Some((spec.clone(), Chain::build(&spec, RATE).ok()));
            }
            let chain = last.as_mut()?.1.as_mut()?;
            chain.adjust(&state, false);
            Some(judge(|db| overtones(chain, db)))
        })
        .collect()
}

/// The tone of one amp model by itself, as a new block plays it.
pub fn measure_model(file: &std::path::Path) -> Option<Tone> {
    let link = super::chain::LinkSpec {
        kind: "nam".into(),
        files: [("model".to_string(), file.display().to_string())].into(),
        ..Default::default()
    };
    measure(&[ChainSpec {
        links: vec![link],
        level_db: 0.0,
    }])[0]
}

/// `spec` with only the effects that make or drive distortion: gates would swallow the soft
/// tones, and cabinets, echoes and modulation change the tones without distorting them.
fn distorting(spec: &ChainSpec) -> Option<ChainSpec> {
    let on = |kind: &str| spec.links.iter().any(|l| l.kind == kind && !l.bypass);
    let amp = |l: &super::chain::LinkSpec| l.kind == "nam" && !l.bypass && !l.files.is_empty();
    if spec.links.iter().any(|l| l.external.is_some() && !l.bypass) || !on("nam") {
        return None;
    }
    spec.links.iter().any(amp).then(|| ChainSpec {
        links: spec
            .links
            .iter()
            .filter(|l| matches!(l.kind.as_str(), "nam" | "eq" | "compressor"))
            .cloned()
            .collect(),
        level_db: 0.0,
    })
}

fn judge(mut overtones: impl FnMut(f64) -> f64) -> Tone {
    let mut distorts = |db| overtones(db) >= DISTORTED;
    if distorts(EDGE_DB) {
        if distorts(CRUNCH_DB) {
            Tone::HighGain
        } else {
            Tone::Crunch
        }
    } else if distorts(CLEAN_DB) {
        Tone::Edge
    } else {
        Tone::Clean
    }
}

/// Mean share of overtones, 0 to 1, over the test tones at `db`.
fn overtones(chain: &mut Chain, db: f64) -> f64 {
    let peak = 10f64.powf(db / 20.0);
    TONES.iter().map(|&hz| share(chain, hz, peak)).sum::<f64>() / TONES.len() as f64
}

/// Share of the output that is not the test tone (nor a constant offset).
fn share(chain: &mut Chain, hz: f64, peak: f64) -> f64 {
    chain.reset();
    let step = std::f64::consts::TAU * hz / f64::from(RATE);
    let (mut left, mut right) = (vec![0.0f32; BLOCK], vec![0.0f32; BLOCK]);
    let (mut sin, mut cos, mut sum, mut power) = (0.0, 0.0, 0.0, 0.0);
    for block in 0..SETTLE + MEASURE {
        let phase = |i: usize| step * (block * BLOCK + i) as f64;
        for (i, v) in left.iter_mut().enumerate() {
            *v = (phase(i).sin() * peak) as f32;
        }
        chain.process(&mut left, &mut right);
        if block < SETTLE {
            continue;
        }
        for (i, &v) in left.iter().enumerate() {
            let (v, (s, c)) = (f64::from(v), phase(i).sin_cos());
            sin += v * s;
            cos += v * c;
            sum += v;
            power += v * v;
        }
    }
    let n = (MEASURE * BLOCK) as f64;
    let power = power / n - (sum / n).powi(2);
    let tone = 2.0 * (sin * sin + cos * cos) / (n * n);
    if power <= 1e-14 {
        return 0.0;
    }
    ((power - tone).max(0.0) / power).sqrt()
}

#[cfg(test)]
mod tests {
    use super::super::chain::LinkSpec;
    use super::*;

    fn link(kind: &str) -> LinkSpec {
        LinkSpec {
            kind: kind.into(),
            ..Default::default()
        }
    }
    fn amp() -> LinkSpec {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/native_audio/fx/testdata/wavenet.nam"
        );
        let mut amp = link("nam");
        amp.files.insert("model".into(), file.into());
        amp
    }
    fn chain(links: Vec<LinkSpec>) -> ChainSpec {
        ChainSpec {
            links,
            level_db: 0.0,
        }
    }

    #[test]
    fn the_softest_distorted_tone_decides() {
        // A chain that distorts from `onset` dB up.
        let tone = |onset: f64| judge(|db| if db >= onset { 0.3 } else { 0.01 });
        assert_eq!(tone(-5.0), Tone::Clean);
        assert_eq!(tone(-22.0), Tone::Edge);
        assert_eq!(tone(-40.0), Tone::Crunch);
        assert_eq!(tone(-60.0), Tone::HighGain);
    }

    #[test]
    fn undistorted_effects_have_no_overtones() {
        let mut eq = Chain::build(&chain(vec![link("eq")]), RATE).unwrap();
        assert!(overtones(&mut eq, -18.0) < 0.001);
    }

    #[test]
    fn only_a_chain_with_an_amp_that_is_on_is_judged() {
        let mut off = amp();
        off.bypass = true;
        let mut outside = link("vst3");
        outside.external = Some(Default::default());
        let mut missing = link("nam");
        missing.files.insert("model".into(), "/gone.nam".into());
        let tones = measure(&[
            chain(vec![]),
            chain(vec![link("reverb"), link("nam")]),
            chain(vec![off]),
            chain(vec![amp(), outside]),
            chain(vec![missing]),
        ]);
        assert_eq!(tones, vec![None; 5]);
    }

    #[test]
    fn scenes_are_judged_each_by_its_own_values() {
        let with_input = |db: f64| {
            let mut amp = amp();
            amp.params.insert("input".into(), db);
            chain(vec![link("gate"), amp, link("delay"), link("reverb")])
        };
        let all = measure(&[with_input(-24.0), with_input(24.0), with_input(-24.0)]);
        assert_eq!(all[0], all[2], "a scene does not depend on the one before");
        assert_eq!(all[1], measure(&[with_input(24.0)])[0]);
        assert!(all.iter().all(Option::is_some));
        assert_ne!(all[0], all[1], "more input is more gain: {all:?}");
    }
}
