//! The plugins built into LoopStudio. They run the same on every device.

mod cabinet;
mod chorus;
mod compressor;
mod delay;
mod eq;
mod gate;
mod nam;
mod pitch;
mod reverb;
pub mod wah;

use super::plugin::{FileSlot, ParamInfo, Plugin};
pub use cabinet::KIND as CABINET;
use serde::Serialize;

/// A built-in plugin as the interface lists it.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinInfo {
    pub kind: &'static str,
    pub name: &'static str,
    pub stereo: bool,
    pub params: &'static [ParamInfo],
    pub files: &'static [FileSlot],
}

/// A new, not yet activated plugin of `kind`.
pub fn create(kind: &str) -> Option<Box<dyn Plugin>> {
    Some(match kind {
        pitch::KIND => Box::new(pitch::Pitch::default()),
        gate::KIND => Box::new(gate::Gate::default()),
        wah::KIND => Box::new(wah::Wah::default()),
        nam::KIND => Box::new(nam::Nam::default()),
        cabinet::KIND => Box::new(cabinet::Cabinet::default()),
        eq::KIND => Box::new(eq::Eq::default()),
        compressor::KIND => Box::new(compressor::Compressor::default()),
        chorus::KIND => Box::new(chorus::Chorus::default()),
        delay::KIND => Box::new(delay::Delay::default()),
        reverb::KIND => Box::new(reverb::Reverb::default()),
        _ => return None,
    })
}

/// The parameters of the built-in plugin `kind`, in its order.
pub fn params(kind: &str) -> Option<&'static [ParamInfo]> {
    list()
        .into_iter()
        .find(|info| info.kind == kind)
        .map(|info| info.params)
}

/// All built-in plugins, in the order a guitar usually runs through them.
pub fn list() -> Vec<BuiltinInfo> {
    vec![
        BuiltinInfo {
            kind: pitch::KIND,
            name: "Pitch (virtual capo)",
            stereo: false,
            params: pitch::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: gate::KIND,
            name: "Noise gate",
            stereo: false,
            params: gate::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: wah::KIND,
            name: "Wah-wah",
            stereo: false,
            params: wah::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: nam::KIND,
            name: "Amp (NAM)",
            stereo: false,
            params: nam::PARAMS,
            files: nam::FILES,
        },
        BuiltinInfo {
            kind: cabinet::KIND,
            name: "Cabinet",
            stereo: false,
            params: cabinet::PARAMS,
            files: cabinet::FILES,
        },
        BuiltinInfo {
            kind: eq::KIND,
            name: "EQ",
            stereo: false,
            params: eq::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: compressor::KIND,
            name: "Compressor",
            stereo: false,
            params: compressor::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: chorus::KIND,
            name: "Chorus",
            stereo: true,
            params: chorus::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: delay::KIND,
            name: "Delay",
            stereo: true,
            params: delay::PARAMS,
            files: &[],
        },
        BuiltinInfo {
            kind: reverb::KIND,
            name: "Reverb",
            stereo: true,
            params: reverb::PARAMS,
            files: &[],
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_listed_plugin_can_be_made_and_knows_its_params() {
        for info in list() {
            let mut plugin = create(info.kind).expect(info.kind);
            assert_eq!(plugin.kind(), info.kind);
            assert_eq!(plugin.stereo(), info.stereo);
            assert_eq!(plugin.files().len(), info.files.len());
            for param in info.params {
                assert!(param.min <= param.default && param.default <= param.max);
                plugin.set_param(param.id, param.max);
                assert_eq!(plugin.param(param.id), Some(param.max), "{}", param.id);
            }
            plugin.activate(48_000).unwrap();
            let mut left = vec![0.3f32; 256];
            let mut right = vec![0.3f32; 256];
            plugin.process(&mut left, &mut right);
            plugin.reset();
            assert!(left.iter().all(|v| v.is_finite()));
        }
    }
}
