#![deny(unsafe_op_in_unsafe_fn)]
#![allow(dead_code)] // Shared, tested AutoTab backend also exposes MIDI-export helpers.
mod audio;
mod bench;
mod coreml_model;
mod inference;
mod instruments;
mod intel_gpu;
mod lang;
mod muscriptor;
#[path = "../../shared/platform_paths.rs"]
mod platform_paths;
mod rhythm;
mod separation;
mod tools;

use anyhow::{Context, Result, ensure};
use basic_pitch::{BasicPitch, NoteEvent, TrimMode};
use clap::Parser;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
};

#[derive(Parser)]
struct Args {
    #[arg(long)]
    source: PathBuf,
    #[arg(long)]
    start: f64,
    #[arg(long)]
    end: f64,
    #[arg(long)]
    output: PathBuf,
    #[arg(long)]
    home: PathBuf,
    #[arg(long, value_enum, default_value = "basic-pitch")]
    transcriber: muscriptor::Transcriber,
    #[arg(long, value_enum, default_value = "auto")]
    device: inference::Device,
    #[arg(long)]
    muscriptor_model: Option<PathBuf>,
    #[arg(long, value_enum, default_value = "all")]
    instruments: InstrumentSelection,
    /// Six already separated stem files (drums, bass, other, vocals, guitar, piano) to detect
    /// notes in, instead of running Demucs again.
    #[arg(long, num_args = 6)]
    reuse_stems: Option<Vec<PathBuf>>,
    /// Where the passage starts inside the reused stems, in seconds. Stems of a whole song are
    /// reused for every loop in it.
    #[arg(long, default_value_t = 0.)]
    stems_offset: f64,
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum InstrumentSelection {
    All,
    Guitar,
    Piano,
    /// Separate the tracks only, without note detection.
    None,
}
impl InstrumentSelection {
    fn transcribes(self, source: &str) -> bool {
        match self {
            Self::All => true,
            Self::Guitar => source == "guitar",
            Self::Piano => source == "piano",
            Self::None => false,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Guitar => "guitar",
            Self::Piano => "piano",
            Self::None => "none",
        }
    }
}

pub fn progress(message: &str, percent: u32) {
    println!("{}", json!({"message":message,"percent":percent}));
}

fn main() {
    // `loopstudio-analysis bench`: measures the ways to separate stems on this computer.
    if std::env::args_os().nth(1).is_some_and(|a| a == "bench") {
        if let Err(e) = bench::run(bench::Args::parse_from(std::env::args_os().skip(1))) {
            eprintln!("{e:#}");
            std::process::exit(1);
        }
        return;
    }
    if let Err(e) = run(Args::parse()) {
        // Never include HF_TOKEN in command lines or diagnostics.
        let mut message = format!("{e:#}");
        if let Ok(token) = std::env::var("HF_TOKEN") {
            if !token.is_empty() {
                message = message.replace(&token, "[Token]");
            }
        }
        eprintln!("{message}");
        std::process::exit(1);
    }
}

fn crop(args: &Args, ffmpeg: &Path) -> Result<Vec<f32>> {
    let mut command = Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let status = command
        .args(["-nostdin", "-v", "error", "-y", "-ss"])
        .arg(args.start.to_string())
        .arg("-i")
        .arg(&args.source)
        .arg("-t")
        .arg((args.end - args.start).to_string())
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "pcm_f32le",
        ])
        .arg(args.output.join("passage.wav"))
        .stdin(Stdio::null())
        .output()
        .context(crate::tr!(
            "FFmpeg could not be started",
            "FFmpeg konnte nicht gestartet werden"
        ))?;
    ensure!(
        status.status.success(),
        "FFmpeg: {}",
        String::from_utf8_lossy(&status.stderr)
    );
    let passage = args.output.join("passage.wav");
    let mix = audio::decode(ffmpeg, &passage, 44100, 2);
    // The cropped passage is only an intermediate step; as float WAV it is as large as all stems.
    let _ = fs::remove_file(&passage);
    mix
}

/// Reads `frames` frames from frame `first` of a stem: Ogg Vorbis through FFmpeg, or a float WAV
/// written by earlier versions. A stem shorter than the passage is padded with silence.
fn read_stem(ffmpeg: &Path, path: &Path, first: u32, frames: usize) -> Result<Vec<f32>> {
    let shorter = || {
        crate::trf!(
            "The separated track {} is shorter than the passage",
            "Die getrennte Spur {} ist kürzer als die Passage",
            path.display()
        )
    };
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("wav"))
    {
        ensure!(
            path.is_file(),
            "{}",
            crate::trf!(
                "Separated track missing: {}",
                "Getrennte Spur fehlt: {}",
                path.display()
            )
        );
        let mut samples = audio::decode_range(
            ffmpeg,
            path,
            44100,
            2,
            first as f64 / 44_100.,
            frames as f64 / 44_100. + 0.05,
        )?;
        samples.truncate(frames * 2);
        ensure!(samples.len() + 4410 >= frames * 2, "{}", shorter());
        samples.resize(frames * 2, 0.);
        return Ok(samples);
    }
    let mut reader = hound::WavReader::open(path).with_context(|| {
        crate::trf!(
            "Separated track missing: {}",
            "Getrennte Spur fehlt: {}",
            path.display()
        )
    })?;
    let spec = reader.spec();
    ensure!(
        spec.channels == 2
            && spec.sample_rate == 44_100
            && spec.sample_format == hound::SampleFormat::Float
            && spec.bits_per_sample == 32,
        "{}",
        crate::trf!(
            "Unexpected format of the separated track {}",
            "Unerwartetes Format der getrennten Spur {}",
            path.display()
        )
    );
    ensure!(
        first <= reader.duration(),
        "{}",
        crate::trf!(
            "The separated track {} is shorter than the passage",
            "Die getrennte Spur {} ist kürzer als die Passage",
            path.display()
        )
    );
    reader.seek(first)?;
    let mut samples = reader
        .samples::<f32>()
        .take(frames * 2)
        .collect::<Result<Vec<_>, _>>()?;
    // Rounding of the passage boundaries may leave a few missing frames at the end.
    ensure!(
        samples.len() + 4410 >= frames * 2,
        "{}",
        crate::trf!(
            "The separated track {} is shorter than the passage",
            "Die getrennte Spur {} ist kürzer als die Passage",
            path.display()
        )
    );
    samples.resize(frames * 2, 0.);
    Ok(samples)
}

fn note_json(n: &NoteEvent, duration: f64, track: usize) -> Option<Value> {
    let begin = n.start_s.max(0.);
    let end = n.end_s.min(duration);
    (begin.is_finite() && end.is_finite() && end > begin && n.pitch <= 127 && n.amplitude.is_finite()).then(|| json!({
        "midi":n.pitch,"time":begin,"duration":end-begin,"velocity":n.amplitude.clamp(0.,1.),"track":track
    }))
}

/// Separating the tracks works on whole songs (Demucs runs in chunks; only the six output tracks
/// grow with the length, about 1.3 GB for 10 minutes). Note detection stays limited to passages.
const SEPARATE_MAX_SECONDS: f64 = 600.;
const DETECT_MAX_SECONDS: f64 = 180.;

fn max_seconds(instruments: &InstrumentSelection) -> f64 {
    if matches!(instruments, InstrumentSelection::None) {
        SEPARATE_MAX_SECONDS
    } else {
        DETECT_MAX_SECONDS
    }
}

fn run(args: Args) -> Result<()> {
    let limit = max_seconds(&args.instruments);
    ensure!(
        args.start.is_finite()
            && args.end.is_finite()
            && args.start >= 0.
            && args.end - args.start >= 0.1
            && args.end - args.start <= limit,
        "{}",
        crate::trf!(
            "The passage must be between 0.1 seconds and {} minutes",
            "Passage muss zwischen 0,1 Sekunden und {} Minuten liegen",
            limit / 60.
        )
    );
    ensure!(
        args.source.is_file(),
        "{}",
        crate::trf!("Media file missing", "Mediendatei fehlt")
    );
    let model = args.home.join("models/htdemucs_6s.onnx");
    ensure!(
        model.is_file(),
        "{}",
        crate::trf!(
            "Demucs ONNX model missing. Run setup-analysis.ps1.",
            "Demucs-ONNX-Modell fehlt. setup-analysis.ps1 ausführen."
        )
    );
    fs::create_dir_all(&args.output)?;
    let ffmpeg = tools::find_ffmpeg(&args.home)?;
    let openvino_library = args
        .home
        .join("runtime/openvino-2026.4.1")
        .join(crate::platform_paths::library("openvino_c"));
    let mut device = args.device.resolve(&openvino_library);
    let config = inference::Config {
        device,
        gpu_id: 0,
        precision: inference::Precision::Fp32,
        threads: inference::cpu_threads(),
        cache: args.home.join(".cache/openvino"),
        profiles: None,
        openvino_library,
    };
    let detects = !matches!(args.instruments, InstrumentSelection::None);
    if detects && args.transcriber.variant().is_some() {
        ensure!(
            config.openvino_library.is_file(),
            "{}",
            crate::trf!(
                "MuScriptor needs OpenVINO. Run setup-analysis.ps1 without -CpuOnly.",
                "MuScriptor benötigt OpenVINO. setup-analysis.ps1 ohne -CpuOnly ausführen."
            )
        );
    }
    progress(
        crate::tr!(
            "Reading the chosen passage …",
            "Gewählte Passage wird gelesen …"
        ),
        3,
    );
    let mix = crop(&args, &ffmpeg)?;
    let duration = mix.len() as f64 / 88200.;
    ensure!(
        duration >= 0.05 && duration <= limit + 0.1,
        "{}",
        crate::trf!("Invalid audio duration", "Ungültige Audiodauer")
    );
    let environment = ort::init_from(device.runtime(&args.home))?
        .with_name("loopstudio-native")
        .with_telemetry(false)
        .build()?;
    let separated = match &args.reuse_stems {
        Some(paths) => {
            progress(
                crate::tr!(
                    "Reading the separated tracks …",
                    "Getrennte Spuren werden gelesen …"
                ),
                10,
            );
            ensure!(
                args.stems_offset.is_finite() && args.stems_offset >= 0.,
                "{}",
                crate::tr!("Invalid track offset", "Ungültiger Spurversatz")
            );
            let first = (args.stems_offset * 44_100.).round() as u32;
            let frames = mix.len() / 2;
            paths
                .iter()
                .map(|path| read_stem(&ffmpeg, path, first, frames))
                .collect::<Result<Vec<_>>>()?
        }
        None => {
            progress(
                crate::tr!(
                    "Demucs is separating six instrument tracks …",
                    "Demucs trennt sechs Instrumentenspuren …"
                ),
                10,
            );
            let (stems, used) = separation::stems(&environment, &model, &mix, &config)?;
            device = used;
            stems
        }
    };
    let names = [
        ("drums", crate::tr!("Drums", "Schlagzeug")),
        ("bass", "Bass"),
        (
            "other",
            crate::tr!("Other instruments", "Weitere Instrumente"),
        ),
        ("vocals", crate::tr!("Vocals", "Gesang")),
        ("guitar", crate::tr!("Guitar", "Gitarre")),
        ("piano", "Piano"),
    ];
    let mut stems = Vec::new();
    // Load a model once for all five pitched stems.
    let basic = if detects && args.transcriber.variant().is_none() {
        Some(Arc::new(inference::PitchBackend::new(
            &environment,
            &config,
        )?))
    } else {
        None
    };
    for (id, samples) in separated.iter().enumerate() {
        let (source, name) = names[id];
        let path = args.output.join(format!("{source}.ogg"));
        audio::write_vorbis(&path, samples)?;
        let rms = (samples.iter().map(|&s| (s as f64).powi(2)).sum::<f64>() / samples.len() as f64)
            .sqrt();
        let mut notes = Vec::new();
        let mut warning = None::<String>;
        progress(
            &crate::trf!("Preparing track: {name} …", "Spur vorbereiten: {name} …"),
            52 + id as u32 * 7,
        );
        if !detects {
            // Separation only: notes are detected in a separate, explicit step.
        } else if id == 0 {
            warning = Some(
                crate::tr!(
                    "Drums contain no pitches for fretboard or piano.",
                    "Schlagzeug enthält keine Tonhöhen für Griffbrett oder Klavier."
                )
                .into(),
            );
        } else if !args.instruments.transcribes(source) {
            warning = Some(
                crate::tr!(
                    "No note detection was chosen for this track.",
                    "Für diese Spur wurde keine Notenerkennung ausgewählt."
                )
                .into(),
            );
        } else if rms < 0.00005 {
            warning = Some(
                crate::tr!(
                    "This track is almost silent; no notes detected.",
                    "Diese Spur ist nahezu still; keine Noten erkannt."
                )
                .into(),
            );
        } else if let Some(variant) = args.transcriber.variant() {
            let mono = audio::decode(&ffmpeg, &path, 16000, 1)?;
            let selection = match source {
                "guitar" => "4,5,6",
                "piano" => "0",
                "bass" => "7,8",
                _ => "auto",
            }
            .parse::<instruments::Instruments>()
            .map_err(anyhow::Error::msg)?;
            // Errors stay visible; a selected model is never silently replaced.
            let recognized = muscriptor::transcribe(
                variant,
                &mono,
                &args.home,
                args.muscriptor_model.as_deref(),
                &config,
                &selection,
            )?;
            notes = recognized
                .notes
                .iter()
                .filter_map(|n| note_json(&n.note, duration, id))
                .collect();
        } else if let Some(backend) = &basic {
            let mono = audio::decode(&ffmpeg, &path, 22050, 1)?;
            let recognized = BasicPitch::with_backend(backend.clone())
                .with_trim_mode(TrimMode::V0_4_0)
                .transcribe(&mono)?;
            notes = recognized
                .notes
                .iter()
                .filter_map(|n| note_json(n, duration, id))
                .collect();
        }
        notes.sort_by(|a, b| {
            a["time"]
                .as_f64()
                .unwrap()
                .total_cmp(&b["time"].as_f64().unwrap())
        });
        if detects && notes.is_empty() && warning.is_none() {
            warning = Some(
                crate::tr!(
                    "No reliable notes detected. The audio track can still be played.",
                    "Keine sicheren Noten erkannt. Die Audiospur ist trotzdem abspielbar."
                )
                .into(),
            );
        }
        stems.push(json!({"id":id,"source":source,"name":name,"path":fs::canonicalize(&path)?.to_string_lossy(),"rms":rms,"notes":notes,"warning":warning}));
    }
    let result = json!({"version":2,"engine":"rust","instruments":args.instruments.name(),"transcriber":format!("{:?}",args.transcriber),"device":format!("{:?}",device),"start":args.start,"end":args.start+duration,"stems":stems});
    let temporary = args.output.join("result.tmp");
    fs::write(&temporary, serde_json::to_vec(&result)?)?;
    fs::rename(temporary, args.output.join("result.json"))?;
    progress(
        if detects {
            crate::tr!(
                "Tracks and notes are ready.",
                "Spuren und Noten sind bereit."
            )
        } else {
            crate::tr!("The tracks are separated.", "Die Spuren sind getrennt.")
        },
        100,
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn instrument_selection_only_transcribes_the_requested_source() {
        for source in ["drums", "bass", "other", "vocals", "guitar", "piano"] {
            assert!(InstrumentSelection::All.transcribes(source));
            assert_eq!(
                InstrumentSelection::Guitar.transcribes(source),
                source == "guitar"
            );
            assert_eq!(
                InstrumentSelection::Piano.transcribes(source),
                source == "piano"
            );
        }
        assert!(
            Args::try_parse_from([
                "analysis",
                "--source",
                "a.wav",
                "--start",
                "0",
                "--end",
                "1",
                "--output",
                "out",
                "--home",
                "home",
                "--instruments",
                "violin"
            ])
            .is_err()
        );
    }
    #[test]
    fn separation_only_and_reused_stems_are_accepted() {
        assert!(!InstrumentSelection::None.transcribes("guitar"));
        let base = [
            "analysis", "--source", "a.wav", "--start", "0", "--end", "1", "--output", "out",
            "--home", "home",
        ];
        let args = Args::try_parse_from(base.iter().chain(&["--instruments", "none"])).unwrap();
        assert!(matches!(args.instruments, InstrumentSelection::None));
        assert!(args.reuse_stems.is_none());
        let six = [
            "--reuse-stems",
            "d.wav",
            "b.wav",
            "o.wav",
            "v.wav",
            "g.wav",
            "p.wav",
        ];
        let args = Args::try_parse_from(base.iter().chain(&six)).unwrap();
        assert_eq!(args.reuse_stems.unwrap().len(), 6);
        assert_eq!(args.stems_offset, 0.);
        let args = Args::try_parse_from(base.iter().chain(&six).chain(&["--stems-offset", "42.5"]))
            .unwrap();
        assert_eq!(args.stems_offset, 42.5);
        assert!(Args::try_parse_from(base.iter().chain(&six[..4])).is_err());
    }
    #[test]
    fn stems_round_trip_through_the_wav_files() {
        let dir = tempfile_dir();
        let path = dir.join("guitar.wav");
        let samples = vec![0.25f32, -0.5, 0.125, 0.0];
        audio::write_stereo(&path, &samples).unwrap();
        assert_eq!(
            read_stem(Path::new("ffmpeg"), &path, 0, 2).unwrap(),
            samples
        );
        // A loop inside a whole-song stem starts later in the file.
        assert_eq!(
            read_stem(Path::new("ffmpeg"), &path, 1, 1).unwrap(),
            vec![0.125, 0.0]
        );
        // A few frames missing at the end are filled with silence.
        assert_eq!(
            read_stem(Path::new("ffmpeg"), &path, 1, 2).unwrap(),
            vec![0.125, 0.0, 0.0, 0.0]
        );
        assert!(read_stem(Path::new("ffmpeg"), &path, 3, 1).is_err());
        let _ = fs::remove_dir_all(dir);
    }
    #[test]
    fn stems_are_written_as_small_ogg_vorbis_and_read_back_through_ffmpeg() {
        // Its own folder: the other stem test removes the shared one when it is done.
        let dir = std::env::temp_dir().join(format!("loopstudio-vorbis-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("guitar.ogg");
        // Two seconds of a 440 Hz tone, left louder than right.
        let samples: Vec<f32> = (0..88_200)
            .flat_map(|i| {
                let v = (i as f32 * 440. * std::f32::consts::TAU / 44_100.).sin();
                [0.5 * v, 0.25 * v]
            })
            .collect();
        audio::write_vorbis(&path, &samples).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[..4], b"OggS");
        assert!(
            bytes.len() < samples.len() * 4 / 8,
            "much smaller than float WAV"
        );
        let Some(ffmpeg) = ["ffmpeg", "ffmpeg.exe"]
            .into_iter()
            .find(|name| Command::new(name).arg("-version").output().is_ok())
        else {
            return;
        };
        // The second half, read as a loop that starts one second in.
        let read = read_stem(Path::new(ffmpeg), &path, 44_100, 44_100).unwrap();
        assert_eq!(read.len(), 88_200);
        let level = |channel: usize| {
            (read
                .iter()
                .skip(channel)
                .step_by(2)
                .map(|s| s * s)
                .sum::<f32>()
                / 44_100.)
                .sqrt()
        };
        assert!((level(0) - 0.354).abs() < 0.03, "left {}", level(0));
        assert!((level(1) - 0.177).abs() < 0.03, "right {}", level(1));
        let _ = fs::remove_dir_all(dir);
    }
    fn tempfile_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("loopstudio-stem-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    #[test]
    fn output_notes_are_clipped_to_passage_without_changing_pitch() {
        let note = NoteEvent {
            pitch: 64,
            start_s: 0.2,
            end_s: 4.,
            amplitude: 0.8,
            start_frame: 0,
            end_frame: 0,
            pitch_bends: None,
        };
        let value = note_json(&note, 1., 4).unwrap();
        assert_eq!(value["midi"], 64);
        assert_eq!(value["track"], 4);
        assert_eq!(value["duration"], 0.8);
        assert!(note_json(&note, 0.1, 4).is_none());
    }
}
