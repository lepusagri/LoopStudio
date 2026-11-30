//! The plugins built into LoopStudio. They run the same on every device.

mod compressor;
mod eq;
mod gate;
mod reverb;

use super::plugin::{ParamInfo, Plugin};
use serde::Serialize;

/// A built-in plugin as the interface lists it.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinInfo {
    pub kind: &'static str,
    pub name: &'static str,
    pub stereo: bool,
    pub params: &'static [ParamInfo],
}

/// A new, not yet activated plugin of `kind`.
pub fn create(kind: &str) -> Option<Box<dyn Plugin>> {
    Some(match kind {
        gate::KIND => Box::new(gate::Gate::default()),
        eq::KIND => Box::new(eq::Eq::default()),
        compressor::KIND => Box::new(compressor::Compressor::default()),
        reverb::KIND => Box::new(reverb::Reverb::default()),
        _ => return None,
    })
}

/// All built-in plugins, in the order a guitar usually runs through them.
pub fn list() -> Vec<BuiltinInfo> {
    vec![
        BuiltinInfo {
            kind: gate::KIND,
            name: "Noise gate",
            stereo: false,
            params: gate::PARAMS,
        },
        BuiltinInfo {
            kind: eq::KIND,
            name: "EQ",
            stereo: false,
            params: eq::PARAMS,
        },
        BuiltinInfo {
            kind: compressor::KIND,
            name: "Compressor",
            stereo: false,
            params: compressor::PARAMS,
        },
        BuiltinInfo {
            kind: reverb::KIND,
            name: "Reverb",
            stereo: true,
            params: reverb::PARAMS,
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
            for param in info.params {
                assert!(param.min <= param.default && param.default <= param.max);
                plugin.set_param(param.id, param.max);
                assert_eq!(plugin.param(param.id), Some(param.max), "{}", param.id);
            }
            plugin.activate(48_000);
            let mut left = vec![0.3f32; 256];
            let mut right = vec![0.3f32; 256];
            plugin.process(&mut left, &mut right);
            plugin.reset();
            assert!(left.iter().all(|v| v.is_finite()));
        }
    }
}
