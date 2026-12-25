use anyhow::{Context, Result, ensure};
use basic_pitch::{Posteriorgram, Posteriorgrams, constants::*, model::Backend};
use clap::ValueEnum;
use ort::{
    environment::Environment,
    ep::{self, coreml::ComputeUnits, coreml::ModelFormat},
    session::{
        Session,
        builder::{AutoDevicePolicy, SessionBuilder},
    },
    value::TensorRef,
};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Device {
    Auto,
    Cpu,
    Openvino,
    /// Apple graphics and Neural Engine; the processor takes over when that fails.
    Coreml,
}

/// How CoreML gets the model and which parts of the Apple chip it may use.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoreMl {
    pub format: ModelFormat,
    pub units: ComputeUnits,
}

impl Default for CoreMl {
    fn default() -> Self {
        Self {
            format: ModelFormat::MLProgram,
            units: ComputeUnits::All,
        }
    }
}

/// Threads for ONNX Runtime on the processor: all performance cores of an Apple chip (the
/// efficiency cores would slow the others down), four everywhere else.
pub fn cpu_threads() -> usize {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    if let Some(cores) = sysctl("hw.perflevel0.physicalcpu").and_then(|v| v.parse().ok()) {
        return DEFAULT_THREADS.max(cores);
    }
    DEFAULT_THREADS
}

pub const DEFAULT_THREADS: usize = 4;

/// A value of the macOS system information, `None` on other systems.
pub fn sysctl(name: &str) -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let output = std::process::Command::new("/usr/sbin/sysctl")
        .args(["-n", name])
        .output()
        .ok()?;
    let value = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (output.status.success() && !value.is_empty()).then_some(value)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Precision {
    Fp32,
    Fp16,
}

pub struct Config {
    pub device: Device,
    pub gpu_id: u16,
    pub precision: Precision,
    pub threads: usize,
    pub cache: PathBuf,
    pub profiles: Option<PathBuf>,
    pub openvino_library: PathBuf,
}

impl Device {
    /// The device to compute on; `openvino` is the bundled OpenVINO library.
    pub fn resolve(self, openvino: &Path) -> Self {
        if self != Self::Auto {
            return self;
        }
        // Linux installations must work on machines without an Intel render device.
        #[cfg(not(windows))]
        {
            let _ = openvino;
            Self::Cpu
        }
        #[cfg(windows)]
        Self::choose(openvino, crate::intel_gpu::available)
    }

    /// The Intel GPU when OpenVINO is there and can use one, else the processor.
    #[cfg(any(windows, test))]
    fn choose(openvino: &Path, gpu: impl FnOnce(&Path) -> Result<()>) -> Self {
        if !openvino.is_file() {
            return Self::Cpu;
        }
        match gpu(openvino) {
            Ok(()) => Self::Openvino,
            Err(error) => {
                eprintln!("  No usable Intel GPU, computing on the processor: {error:#}");
                Self::Cpu
            }
        }
    }

    pub fn runtime(self, home: &Path) -> PathBuf {
        home.join("runtime")
            .join(crate::platform_paths::library("onnxruntime"))
    }
}

impl Config {
    pub fn builder(&self, environment: &Environment, model: &str) -> Result<SessionBuilder> {
        let builder = self
            .base(environment)?
            .with_auto_device(AutoDevicePolicy::PreferCPU)
            .map_err(builder_error)?;
        self.profiled(builder, model)
    }

    /// Like `builder`, with CoreML for every part of the model it supports. Compiled models are
    /// kept in `cache`: compiling takes far longer than loading.
    pub fn coreml_builder(
        &self,
        environment: &Environment,
        model: &str,
        coreml: CoreMl,
        cache: &Path,
    ) -> Result<SessionBuilder> {
        fs::create_dir_all(cache)?;
        let provider = ep::CoreML::default()
            .with_model_format(coreml.format)
            .with_compute_units(coreml.units)
            .with_static_input_shapes(true)
            .with_model_cache_dir(cache.display())
            .build()
            .error_on_failure();
        let builder = self
            .base(environment)?
            .with_execution_providers([provider])
            .map_err(builder_error)?;
        self.profiled(builder, model)
    }

    fn base(&self, environment: &Environment) -> Result<SessionBuilder> {
        Session::builder(environment)?
            .with_intra_threads(self.threads)
            .map_err(builder_error)
    }

    fn profiled(&self, mut builder: SessionBuilder, model: &str) -> Result<SessionBuilder> {
        if let Some(directory) = &self.profiles {
            fs::create_dir_all(directory)?;
            builder = builder
                .with_profiling(directory.join(model))
                .map_err(builder_error)?;
        }
        Ok(builder)
    }

    pub fn finish_profile(&self, session: &mut Session) -> Result<()> {
        if self.profiles.is_some() {
            println!("  ONNX profile: {}", session.end_profiling()?);
        }
        Ok(())
    }
}

fn builder_error(error: ort::Error<SessionBuilder>) -> anyhow::Error {
    anyhow::anyhow!(error.to_string())
}

pub struct PitchBackend {
    session: Mutex<Session>,
}

impl PitchBackend {
    pub fn new(environment: &Environment, config: &Config) -> Result<Self> {
        let session = config
            .builder(environment, "basic-pitch")?
            .commit_from_memory(basic_pitch::model::MODEL_ONNX)
            .context("Cannot load Basic Pitch model")?;
        Ok(Self {
            session: Mutex::new(session),
        })
    }

    pub fn finish_profile(&self, config: &Config) -> Result<()> {
        let mut session = self
            .session
            .lock()
            .map_err(|_| anyhow::anyhow!("Basic Pitch session lock poisoned"))?;
        config.finish_profile(&mut session)
    }
}

impl Backend for PitchBackend {
    fn predict_window(&self, window: &[f32]) -> basic_pitch::Result<Posteriorgrams> {
        let result = (|| -> Result<Posteriorgrams> {
            ensure!(
                window.len() == AUDIO_N_SAMPLES,
                "Invalid Basic Pitch window length"
            );
            let input = TensorRef::from_array_view(([1, AUDIO_N_SAMPLES, 1], window))?;
            let mut session = self
                .session
                .lock()
                .map_err(|_| anyhow::anyhow!("Basic Pitch session lock poisoned"))?;
            let outputs = session.run(ort::inputs![MODEL_INPUT_NAME => input])?;
            let extract = |name: &str, bins: usize| -> Result<Posteriorgram> {
                let value = outputs
                    .get(name)
                    .with_context(|| format!("Missing Basic Pitch output {name}"))?;
                let (shape, data) = value.try_extract_tensor::<f32>()?;
                ensure!(
                    shape.as_ref() == [1, ANNOT_N_FRAMES as i64, bins as i64],
                    "Unexpected Basic Pitch output shape {shape:?}"
                );
                Ok(Posteriorgram::from_vec(data.to_vec(), bins)?)
            };
            Ok(Posteriorgrams::new(
                extract(MODEL_OUTPUT_NOTE, 88)?,
                extract(MODEL_OUTPUT_ONSET, 88)?,
                extract(MODEL_OUTPUT_CONTOUR, 264)?,
            )?)
        })();
        result.map_err(|error| basic_pitch::Error::backend("autotab-onnx", error.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Any file that exists stands in for the OpenVINO library.
    fn library() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")
    }

    #[test]
    fn auto_falls_back_to_the_processor_without_an_intel_gpu() {
        let none = |_: &Path| Err(anyhow::anyhow!("no supported devices found"));
        assert_eq!(Device::choose(&library(), none), Device::Cpu);
        assert_eq!(Device::choose(&library(), |_| Ok(())), Device::Openvino);
    }

    #[test]
    fn auto_does_not_look_for_a_gpu_without_openvino() {
        let gpu = |_: &Path| -> Result<()> { panic!("must not be asked") };
        assert_eq!(Device::choose(Path::new("missing"), gpu), Device::Cpu);
    }

    #[test]
    fn a_chosen_device_is_kept() {
        for device in [Device::Cpu, Device::Openvino, Device::Coreml] {
            assert_eq!(device.resolve(&library()), device);
        }
    }

    #[test]
    #[ignore = "Requires the native OpenVINO runtime and a machine without an Intel GPU"]
    fn real_openvino_without_a_gpu_falls_back() {
        let library = PathBuf::from(std::env::var("LOOPSTUDIO_TEST_RUNTIME").unwrap())
            .join("runtime/openvino-2026.4.1")
            .join(crate::platform_paths::library("openvino_c"));
        assert!(library.is_file());
        assert_eq!(
            Device::choose(&library, crate::intel_gpu::available),
            Device::Cpu
        );
    }
}
