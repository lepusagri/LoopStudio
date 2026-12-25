//! Measures how fast Demucs separates stems on this computer: on the processor as in earlier
//! versions, with more cores, and with CoreML on the graphics unit and the Neural Engine.
//! Every way runs in its own process, so a crash or hang in one leaves the others alone.
//! The input is a generated piece of music; no file of the user is read.
use crate::{
    inference::{Config, CoreMl, DEFAULT_THREADS, Device, Precision, cpu_threads, sysctl},
    separation::{self, SEGMENT},
};
use anyhow::{Context, Result, bail, ensure};
use clap::Parser;
use ort::ep::coreml::{ComputeUnits, ModelFormat};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fmt::Write as _,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const RATE: usize = 44_100;
const SONG_SECONDS: usize = 240;

#[derive(Parser)]
#[command(name = "loopstudio-analysis bench")]
pub struct Args {
    /// Analysis runtime with models/ and runtime/; by default the folder of this program.
    #[arg(long)]
    home: Option<PathBuf>,
    /// Text file for the report.
    #[arg(long)]
    report: Option<PathBuf>,
    /// Timed runs per variant, after one untimed run.
    #[arg(long, default_value_t = 3, value_parser = clap::value_parser!(u32).range(1..=20))]
    runs: u32,
    /// Longest time for one variant, in seconds.
    #[arg(long, default_value_t = 900)]
    timeout: u64,
    /// Internal: measure only this variant and write its result into --work.
    #[arg(long, requires = "work")]
    variant: Option<String>,
    #[arg(long, hide = true)]
    work: Option<PathBuf>,
}

struct Variant {
    id: &'static str,
    name: String,
    threads: usize,
    coreml: Option<CoreMl>,
}

/// The first variant is what the app did so far; the others are compared with it.
fn variants() -> Vec<Variant> {
    let mut list = Vec::new();
    let mut processor = |id, threads: usize, note: &str| {
        if list.iter().all(|v: &Variant| v.threads != threads) {
            list.push(Variant {
                id,
                name: format!(
                    "{} ({threads} Threads{note})",
                    crate::tr!("Processor", "Prozessor")
                ),
                threads,
                coreml: None,
            });
        }
    };
    processor(
        "cpu",
        DEFAULT_THREADS,
        crate::tr!(", as before", ", wie bisher"),
    );
    processor("cpu-performance", cpu_threads(), "");
    let all = std::thread::available_parallelism().map_or(DEFAULT_THREADS, usize::from);
    processor("cpu-all", all, "");
    for (id, name, format, units) in [
        (
            "coreml-all",
            "CoreML",
            ModelFormat::MLProgram,
            ComputeUnits::All,
        ),
        (
            "coreml-gpu",
            crate::tr!("CoreML, graphics only", "CoreML, nur Grafik"),
            ModelFormat::MLProgram,
            ComputeUnits::CPUAndGPU,
        ),
        (
            "coreml-ane",
            crate::tr!("CoreML, Neural Engine only", "CoreML, nur Neural Engine"),
            ModelFormat::MLProgram,
            ComputeUnits::CPUAndNeuralEngine,
        ),
        (
            "coreml-old",
            crate::tr!("CoreML, older format", "CoreML, älteres Format"),
            ModelFormat::NeuralNetwork,
            ComputeUnits::All,
        ),
    ] {
        list.push(Variant {
            id,
            name: name.into(),
            threads: cpu_threads(),
            coreml: Some(CoreMl { format, units }),
        });
    }
    list
}

pub fn run(args: Args) -> Result<()> {
    let home = match &args.home {
        Some(home) => home.clone(),
        None => std::env::current_exe()?
            .parent()
            .context("Program folder missing")?
            .to_path_buf(),
    };
    if let (Some(id), Some(work)) = (&args.variant, &args.work) {
        return measure(id, &home, work, args.runs);
    }
    let model = home.join("models/htdemucs_6s.onnx");
    ensure!(
        model.is_file(),
        "{}",
        crate::trf!(
            "Demucs model missing: {}",
            "Demucs-Modell fehlt: {}",
            model.display()
        )
    );
    let work = tempfile::tempdir()?;
    write_samples(&work.path().join("input.f32"), &music())?;
    let mut report = computer();
    println!("{report}");
    let mut baseline: Option<(f64, Vec<f32>)> = None;
    let list = variants();
    for (index, variant) in list.iter().enumerate() {
        println!("[{}/{}] {} …", index + 1, list.len(), variant.name);
        let line = match measure_in_process(&args, &home, work.path(), variant) {
            Ok(result) => {
                let output = work.path().join(format!("{}.f32", variant.id));
                let stems = read_samples(&output)?;
                let _ = fs::remove_file(output);
                let line = describe(
                    &result,
                    baseline.as_ref().map(|(t, s)| (*t, s.as_slice())),
                    &stems,
                );
                if index == 0 {
                    baseline = Some((result["seconds"].as_f64().unwrap_or(f64::NAN), stems));
                }
                line
            }
            Err(error) => crate::trf!("  failed: {error:#}\n", "  gescheitert: {error:#}\n"),
        };
        println!("{line}");
        let _ = write!(report, "\n{}\n{line}", variant.name);
        // Written after every variant: an interrupted measurement still leaves its results.
        if let Some(path) = &args.report {
            fs::write(path, &report).with_context(|| format!("Cannot write {}", path.display()))?;
        }
    }
    if let Some(path) = &args.report {
        println!(
            "{}",
            crate::trf!("Done. Report: {}", "Fertig. Bericht: {}", path.display())
        );
    }
    Ok(())
}

fn computer() -> String {
    let memory = sysctl("hw.memsize")
        .and_then(|v| v.parse::<u64>().ok())
        .map_or("?".into(), |bytes| (bytes >> 30).to_string());
    let system = Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map_or(std::env::consts::OS.into(), |v| {
            format!("macOS {}", v.trim())
        });
    let cores = |level| sysctl(&format!("hw.perflevel{level}.physicalcpu")).unwrap_or("?".into());
    format!(
        "LoopStudio {} · {}\n{} · {} + {} {} · {memory} GB · {system}\n",
        crate::tr!("stem separation benchmark", "Messung Spurentrennen"),
        env!("CARGO_PKG_VERSION"),
        sysctl("machdep.cpu.brand_string").unwrap_or(std::env::consts::ARCH.into()),
        cores(0),
        cores(1),
        crate::tr!("cores", "Kerne"),
    )
}

fn measure_in_process(args: &Args, home: &Path, work: &Path, variant: &Variant) -> Result<Value> {
    let log = work.join("variant.log");
    let output = fs::File::create(&log)?;
    let mut child = Command::new(std::env::current_exe()?)
        .arg("bench")
        .arg("--home")
        .arg(home)
        .args(["--variant", variant.id, "--runs", &args.runs.to_string()])
        .arg("--work")
        .arg(work)
        .stdin(Stdio::null())
        .stdout(output.try_clone()?)
        .stderr(output)
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(args.timeout);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!(
                "{}",
                crate::trf!(
                    "not finished after {} s",
                    "nach {} s nicht fertig",
                    args.timeout
                )
            );
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    if !status.success() {
        let log = String::from_utf8_lossy(&fs::read(&log)?).into_owned();
        let lines = log.lines().collect::<Vec<_>>();
        bail!(
            "{status}\n{}",
            lines[lines.len().saturating_sub(8)..].join("\n")
        );
    }
    let result = work.join(format!("{}.json", variant.id));
    Ok(serde_json::from_slice(&fs::read(result)?)?)
}

/// Runs one variant; writes `<id>.json` and the separated stems `<id>.f32`.
fn measure(id: &str, home: &Path, work: &Path, runs: u32) -> Result<()> {
    let variant = variants()
        .into_iter()
        .find(|v| v.id == id)
        .with_context(|| format!("Unknown variant {id}"))?;
    let input = read_samples(&work.join("input.f32"))?;
    let profiles = work.join(format!("{id}-profile"));
    let config = Config {
        device: Device::Cpu,
        gpu_id: 0,
        precision: Precision::Fp32,
        threads: variant.threads,
        cache: work.join("cache"),
        // Shows which share CoreML really takes over.
        profiles: variant.coreml.is_some().then(|| profiles.clone()),
        openvino_library: PathBuf::new(),
    };
    let environment = ort::init_from(Device::Cpu.runtime(home))?
        .with_name("loopstudio-bench")
        .with_telemetry(false)
        .build()?;
    let model = home.join("models/htdemucs_6s.onnx");
    let load = || -> Result<ort::session::Session> {
        let mut builder = match variant.coreml {
            Some(coreml) => config.coreml_builder(
                &environment,
                "demucs",
                coreml,
                &work.join(format!("{id}-cache")),
            )?,
            None => config.builder(&environment, "demucs")?,
        };
        Ok(builder.commit_from_file(&model)?)
    };
    let started = Instant::now();
    let mut session = load()?;
    let first_load = started.elapsed().as_secs_f64();
    let mut reload = None;
    if variant.coreml.is_some() {
        // The second start uses the compiled model, as every later separation in the app does.
        drop(session);
        let started = Instant::now();
        session = load()?;
        reload = Some(started.elapsed().as_secs_f64());
    }
    let started = Instant::now();
    let mut stems = separation::infer(&mut session, &input)?;
    let first_run = started.elapsed().as_secs_f64();
    let mut times = Vec::new();
    for _ in 0..runs {
        let started = Instant::now();
        stems = separation::infer(&mut session, &input)?;
        times.push(started.elapsed().as_secs_f64());
    }
    let profile = if config.profiles.is_some() {
        let file = session.end_profiling()?;
        shares(&serde_json::from_slice(&fs::read(file)?)?)
    } else {
        Value::Null
    };
    times.sort_by(f64::total_cmp);
    write_samples(&work.join(format!("{id}.f32")), &stems)?;
    let result = json!({
        "load": first_load, "reload": reload, "first": first_run,
        "seconds": times[times.len() / 2], "profile": profile,
    });
    fs::write(
        work.join(format!("{id}.json")),
        serde_json::to_vec(&result)?,
    )?;
    Ok(())
}

/// From an ONNX Runtime profile: how many parts run on CoreML and on the processor, the share
/// of the time spent in CoreML, and the kinds of operations that stay on the processor.
fn shares(profile: &Value) -> Value {
    let mut coreml = BTreeSet::new();
    let mut processor = BTreeSet::new();
    let mut kinds = std::collections::BTreeMap::<&str, u64>::new();
    let (mut coreml_time, mut total) = (0, 0);
    for event in profile.as_array().into_iter().flatten() {
        let name = event["name"].as_str().unwrap_or_default();
        let provider = event["args"]["provider"].as_str().unwrap_or_default();
        if event["cat"] != "Node" || provider.is_empty() || !name.ends_with("_kernel_time") {
            continue;
        }
        let duration = event["dur"].as_u64().unwrap_or(0);
        total += duration;
        if provider.starts_with("CoreML") {
            coreml.insert(name);
            coreml_time += duration;
        } else {
            processor.insert(name);
            *kinds
                .entry(event["args"]["op_name"].as_str().unwrap_or("?"))
                .or_default() += duration;
        }
    }
    let mut kinds = kinds.into_iter().collect::<Vec<_>>();
    kinds.sort_by_key(|(_, time)| std::cmp::Reverse(*time));
    let slowest = kinds
        .iter()
        .take(5)
        .map(|(kind, time)| format!("{kind} {} %", time * 100 / total.max(1)))
        .collect::<Vec<_>>();
    json!({
        "coreml_parts": coreml.len(), "processor_parts": processor.len(),
        "coreml_percent": coreml_time * 100 / total.max(1), "processor_kinds": slowest,
    })
}

fn describe(result: &Value, baseline: Option<(f64, &[f32])>, stems: &[f32]) -> String {
    let value = |name: &str| result[name].as_f64().unwrap_or(f64::NAN);
    let seconds = value("seconds");
    let start = result["reload"].as_f64().unwrap_or(value("load"));
    let song = start + seconds * separation::chunks(SONG_SECONDS * RATE) as f64;
    let mut text = crate::trf!(
        "  {:.2} s per 7.8 s of audio, 4-minute song about {:.0} s\n  start {:.1} s, first run {:.2} s\n",
        "  {:.2} s je 7,8 s Ton, 4-Minuten-Song etwa {:.0} s\n  Start {:.1} s, erster Durchlauf {:.2} s\n",
        seconds,
        song,
        start,
        value("first")
    );
    if result["reload"].is_number() {
        text += &crate::trf!(
            "  very first start {:.1} s (compiling the model)\n",
            "  allererster Start {:.1} s (Modell übersetzen)\n",
            value("load")
        );
    }
    let profile = &result["profile"];
    if profile.is_object() {
        text += &crate::trf!(
            "  {} parts on CoreML ({} % of the time), {} on the processor: {}\n",
            "  {} Teile auf CoreML ({} % der Zeit), {} auf dem Prozessor: {}\n",
            profile["coreml_parts"],
            profile["coreml_percent"],
            profile["processor_parts"],
            profile["processor_kinds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
    if let Some((before, reference)) = baseline {
        text += &crate::trf!(
            "  {:.2} times as fast as before, weakest track matches with {:.0} dB\n",
            "  {:.2}-mal so schnell wie bisher, schwächste Spur stimmt auf {:.0} dB überein\n",
            before / seconds,
            agreement(reference, stems)
        );
    }
    text
}

/// Lowest signal-to-difference ratio of the six stems in dB. Above about 40 dB the difference is
/// inaudible. Stems that are nearly silent in the reference are measured against the loudest one.
fn agreement(reference: &[f32], stems: &[f32]) -> f64 {
    let power = |samples: &[f32]| samples.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>();
    let size = 2 * SEGMENT;
    let loudest = reference.chunks(size).map(power).fold(0., f64::max);
    reference
        .chunks(size)
        .zip(stems.chunks(size))
        .map(|(a, b)| {
            let difference = a
                .iter()
                .zip(b)
                .map(|(&a, &b)| (f64::from(a) - f64::from(b)).powi(2))
                .sum::<f64>();
            let signal = power(a).max(loudest * 1e-3);
            10. * (signal / difference.max(signal * 1e-12)).log10()
        })
        .fold(f64::INFINITY, f64::min)
}

/// One segment of generated music, left channel then right: drums, a bass line, strummed chords.
fn music() -> Vec<f32> {
    let mut mono = vec![0_f32; SEGMENT];
    let beat = RATE / 2;
    let mut noise = 1_u32;
    let mut random = || {
        noise ^= noise << 13;
        noise ^= noise >> 17;
        noise ^= noise << 5;
        noise as f32 / u32::MAX as f32 * 2. - 1.
    };
    let roots = [82.41_f32, 98., 110., 73.42];
    for (index, start) in (0..SEGMENT).step_by(beat).enumerate() {
        let root = roots[index / 4 % roots.len()];
        let end = SEGMENT.min(start + beat);
        for (i, sample) in mono[start..end].iter_mut().enumerate() {
            let t = i as f32 / RATE as f32;
            let tone = |frequency: f32| (std::f32::consts::TAU * frequency * t).sin();
            let drum = if index % 2 == 0 {
                0.5 * tone(55.) * (-t * 14.).exp()
            } else {
                0.3 * random() * (-t * 22.).exp()
            };
            let bass = 0.2 * (tone(root / 2.) + 0.4 * tone(root)) * (-t * 3.).exp();
            let chord = [2., 3., 4., 5.]
                .iter()
                .map(|n| tone(root * n) + 0.5 * tone(root * n * 2.))
                .sum::<f32>()
                * 0.05
                * (-t * 5.).exp();
            *sample = drum + bass + chord;
        }
    }
    let mut stereo = mono.clone();
    stereo.extend(mono.iter().map(|v| v * 0.8));
    stereo
}

fn write_samples(path: &Path, samples: &[f32]) -> Result<()> {
    let bytes = samples
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .collect::<Vec<_>>();
    fs::write(path, bytes).with_context(|| format!("Cannot write {}", path.display()))
}

fn read_samples(path: &Path) -> Result<Vec<f32>> {
    let bytes = fs::read(path).with_context(|| format!("Cannot read {}", path.display()))?;
    Ok(bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|v| f32::from_le_bytes(*v))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_variant_is_the_earlier_behaviour_and_none_is_measured_twice() {
        let list = variants();
        assert_eq!((list[0].id, list[0].threads), ("cpu", 4));
        assert!(list[0].coreml.is_none());
        let mut threads = list
            .iter()
            .filter(|v| v.coreml.is_none())
            .map(|v| v.threads)
            .collect::<Vec<_>>();
        let count = threads.len();
        threads.sort();
        threads.dedup();
        assert_eq!(threads.len(), count);
        assert_eq!(list.iter().filter(|v| v.coreml.is_some()).count(), 4);
    }

    #[test]
    fn generated_music_fills_a_segment_without_clipping() {
        let samples = music();
        assert_eq!(samples.len(), 2 * SEGMENT);
        let peak = samples.iter().fold(0_f32, |peak, v| peak.max(v.abs()));
        assert!((0.2..=1.).contains(&peak), "{peak}");
    }

    #[test]
    fn agreement_drops_with_the_difference() {
        let reference = vec![0.5; 12 * SEGMENT];
        assert!(agreement(&reference, &reference) > 100.);
        let mut other = reference.clone();
        // One percent off in the last stem only.
        other[10 * SEGMENT..].fill(0.505);
        assert!((agreement(&reference, &other) - 40.).abs() < 0.1);
    }

    #[test]
    fn profile_shares_count_every_part_once() {
        let node = |name: &str, provider: &str, op: &str, dur: u64| json!({"cat":"Node","name":name,"dur":dur,"args":{"provider":provider,"op_name":op}});
        let result = shares(&json!([
            node("a_kernel_time", "CoreMLExecutionProvider", "CoreML_1", 30),
            node("a_kernel_time", "CoreMLExecutionProvider", "CoreML_1", 30),
            node("b_kernel_time", "CPUExecutionProvider", "Einsum", 40),
            {"cat":"Session","name":"model_run","dur":500,"args":{}}
        ]));
        assert_eq!(result["coreml_parts"], 1);
        assert_eq!(result["processor_parts"], 1);
        assert_eq!(result["coreml_percent"], 60);
        assert_eq!(result["processor_kinds"], json!(["Einsum 40 %"]));
    }
}
