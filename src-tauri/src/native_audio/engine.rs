//! The native engine as the app uses it: one output stream on the chosen device, commands from
//! the interface, and the song position back to it about 30 times a second (event
//! `native-audio-time`), which the video follows. A lost device ends with `native-audio-error`;
//! the interface then goes back to the browser engine.

use super::devices::{self, AudioSettings};
use super::feed::Feed;
use super::fx::switch::{self, prepared, FxSlot, Switch};
use super::fx::{Chain, ChainSpec};
use super::monitor::MonitorFeed;
use super::player::{Command, JamLink, Meters, Original, Player, StemSource, TakeSound};
use super::recorder::{self, Anchor, MonitorTap, Recorder, TapSlot, Timeline};
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{Emitter, Manager};

struct Control {
    commands: Mutex<Vec<Command>>,
    position: AtomicU64,
    playing: AtomicBool,
    /// Seconds of output latency of the device (from its timestamps).
    device_latency: AtomicU64,
    failed: Mutex<Option<String>>,
    stems_failed: AtomicBool,
    /// Clicks left in a running count-in.
    count_in: AtomicU32,
    /// Whether the chosen take can be heard (played at the current tempo and pitch).
    take_audible: AtomicBool,
    timeline: Arc<Timeline>,
    /// Frames of the last callback: the buffer the device really runs at.
    frames: AtomicU32,
    /// The load since the status was last read: summed time in the callback and summed audio
    /// (microseconds), and the busiest callback (time over its audio, in thousandths).
    busy_us: AtomicU64,
    audio_us: AtomicU64,
    peak: AtomicU64,
    /// Chains the callback is done with; freed here, never on the audio thread.
    trash: Mutex<Vec<Chain>>,
    /// The monitored inputs' levels before and after their chains.
    meters: Arc<Meters>,
}

impl Control {
    /// Notes one callback: `frames` of audio at `rate` that took `started.elapsed()`.
    fn measure(&self, started: std::time::Instant, frames: usize, rate: f64) {
        let busy = started.elapsed().as_secs_f64();
        let audio = frames as f64 / rate;
        self.frames.store(frames as u32, Ordering::Relaxed);
        self.busy_us
            .fetch_add((busy * 1e6) as u64, Ordering::Relaxed);
        self.audio_us
            .fetch_add((audio * 1e6) as u64, Ordering::Relaxed);
        if audio > 0.0 {
            self.peak
                .fetch_max((busy / audio * 1000.0) as u64, Ordering::Relaxed);
        }
    }

    fn send(&self, command: Command) {
        if let Ok(mut queue) = self.commands.lock() {
            queue.push(command);
        }
        self.empty_trash();
    }

    /// Frees the chains the callback handed back, leaving it room for the next ones.
    fn empty_trash(&self) {
        let done = match self.trash.lock() {
            Ok(mut bin) if !bin.is_empty() => std::mem::replace(&mut *bin, Vec::with_capacity(16)),
            _ => return,
        };
        drop(done);
    }
}

/// In the callback, after rendering: hands the player's finished chains to `control`.
fn hand_trash(player: &mut Player, control: &Control) {
    if player.has_trash() {
        if let Ok(mut bin) = control.trash.try_lock() {
            player.hand_trash(&mut bin);
        }
    }
}

pub struct Engine {
    id: u64,
    control: Arc<Control>,
    stop: mpsc::Sender<()>,
    feed: Option<Arc<Feed>>,
    settings: AudioSettings,
    output_device: Option<cpal::Device>,
    sample_rate: u32,
    recorder: Option<Recorder>,
    /// The input stream while only monitoring; a recording monitors through its own.
    monitor_input: Option<Recorder>,
    /// The inputs heard through their chains (at most two: guitar and vocals).
    monitoring: Vec<u16>,
    /// The inputs of the take's tracks, in order.
    take_inputs: Vec<u16>,
    /// A jam session's shared file, held here so that it is never unmapped on the audio
    /// thread.
    jam_region: Option<Arc<crate::jam_ring::Region>>,
    /// "USB direct" (Android) and the iPhone's duplex unit: where monitoring and recording
    /// hand the callback their rings. The input then comes from the same callback that plays,
    /// not from a stream of its own.
    usb_tap: Option<UsbTap>,
    /// The duplex callback's input, for recording from it (iOS).
    tap_input: Option<TapInfo>,
    /// The tuner, while it is open: the input it listens to and whether it mutes the output.
    tuner: Option<TunerSetting>,
    tuner_running: Option<super::tuner::Tuner>,
    /// The inputs of the monitor feed the player has now, in its channel order.
    fed: Vec<u16>,
    /// What each monitor slot and each take track runs through now (none: dry), so that a change
    /// rebuilds only what changed.
    monitor_specs: Vec<Option<ChainSpec>>,
    take_specs: Vec<Option<ChainSpec>>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct TunerSetting {
    input: u16,
    mute: bool,
    listen: super::tuner::Listen,
}

/// The monitored and recorded inputs' rings for a duplex callback.
type UsbTap = TapSlot;

/// A duplex callback's input: channels, capture latency in seconds, device name.
#[derive(Clone)]
struct TapInfo {
    channels: usize,
    latency: f64,
    device: String,
}

/// The effect chain for one input (guitar, vocals), as the interface sends it.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputChain {
    pub input: u16,
    pub chain: ChainSpec,
}

/// The chains by input, for every engine opened from now on.
static FX: Mutex<Vec<InputChain>> = Mutex::new(Vec::new());

/// Whether a real guitar cabinet hangs on the output, as the audio settings say: then the chains
/// run without their cabinets. `FX` keeps them as the presets have them.
static REAL_CAB: AtomicBool = AtomicBool::new(false);

impl Engine {
    /// What the take's tracks should run through, as `FX` says now.
    fn take_wanted(&self) -> Result<Vec<Option<ChainSpec>>, String> {
        let fx = FX.lock().map_err(|e| e.to_string())?;
        Ok(wanted_for(&fx, &self.take_inputs))
    }

    /// The inputs the monitor feed carries: the monitored ones, then the tuner's if it is not
    /// among them.
    fn monitored(&self) -> Vec<u16> {
        let mut inputs = self.monitoring.clone();
        if let Some(tuner) = self.tuner {
            if !inputs.contains(&tuner.input) {
                inputs.push(tuner.input);
            }
        }
        inputs
    }

    /// What the monitor feed's inputs should run through; the tuner's own input gets nothing
    /// (it is not heard).
    fn monitor_wanted(&self) -> Result<Vec<Option<ChainSpec>>, String> {
        let fx = FX.lock().map_err(|e| e.to_string())?;
        let mut wanted = wanted_for(&fx, &self.monitoring);
        wanted.resize(self.monitored().len(), None);
        Ok(wanted)
    }

    /// Hands the player the take's chains at once, as `FX` says now (dry on an error).
    fn send_take_fx(&mut self) -> Result<(), String> {
        let built = self
            .take_wanted()
            .and_then(|specs| Ok((build_all(&specs, self.sample_rate)?, specs)));
        match built {
            Ok((chains, specs)) => {
                self.control.send(Command::TakeFx(switch::slots(chains)));
                self.take_specs = specs;
                Ok(())
            }
            Err(error) => {
                self.control.send(Command::TakeFx(Vec::new()));
                self.take_specs = Vec::new();
                Err(error)
            }
        }
    }

    /// Hands the player the monitored inputs' chains at once, as `FX` says now (dry on an
    /// error). For a new feed; [`native_engine_fx`] fades instead.
    fn send_monitor_fx(&mut self) -> Result<(), String> {
        let built = self
            .monitor_wanted()
            .and_then(|specs| Ok((build_all(&specs, self.sample_rate)?, specs)));
        match built {
            Ok((chains, specs)) => {
                self.control.send(Command::MonitorFx(switch::slots(chains)));
                self.monitor_specs = specs;
                Ok(())
            }
            Err(error) => {
                self.control.send(Command::MonitorFx(Vec::new()));
                self.monitor_specs = Vec::new();
                Err(error)
            }
        }
    }

    /// Hands the player a monitor feed for `inputs` (none: no monitoring).
    fn feed_monitor(&mut self, feed: Option<MonitorFeed>, inputs: &[u16]) {
        self.fed = if feed.is_some() {
            inputs.to_vec()
        } else {
            Vec::new()
        };
        self.control.send(Command::Monitor(feed));
    }

    /// (Re)starts the tuner on the current feed, or stops it.
    fn send_tuner(&mut self, app: &tauri::AppHandle) {
        self.tuner_running = None;
        let tap = self.tuner.and_then(|setting| {
            let slot = self.fed.iter().position(|i| *i == setting.input)?;
            let events = app.clone();
            let (running, tap) = super::tuner::start(
                self.sample_rate,
                slot,
                self.monitoring.contains(&setting.input),
                setting.mute,
                setting.listen,
                move |reading| {
                    let _ = events.emit("native-tuner", reading);
                },
            );
            self.tuner_running = Some(running);
            Some(tap)
        });
        self.control.send(Command::Tuner(tap));
    }

    /// What changes if the chains become what `FX` says now: read here, built elsewhere.
    fn switching(&self) -> Result<Switching, String> {
        let part = |wanted: Vec<Option<ChainSpec>>, now: &[Option<ChainSpec>]| {
            let all = now.len() != wanted.len();
            let build = wanted
                .iter()
                .enumerate()
                // Only switches or values changed: adjusted, not built.
                .map(|(i, spec)| all || (now[i] != *spec && !adjustable(&now[i], spec)))
                .collect();
            Part {
                wanted,
                build,
                chains: Vec::new(),
            }
        };
        Ok(Switching {
            engine: self.id,
            rate: self.sample_rate,
            fed: self.fed.clone(),
            take_inputs: self.take_inputs.clone(),
            monitor: if self.fed.is_empty() {
                None
            } else {
                Some(part(self.monitor_wanted()?, &self.monitor_specs))
            },
            take: part(self.take_wanted()?, &self.take_specs),
        })
    }

    /// Hands the player what `switching` built: fading where the slots are the same as when it
    /// was planned, at once where they are new. Slots changed meanwhile by a newer call stay.
    fn switch(&mut self, switching: Switching) -> Result<(), String> {
        let rate = self.sample_rate;
        if switching.take_inputs == self.take_inputs {
            match handover(&mut self.take_specs, switching.take, rate)? {
                Handover::All(slots) => self.control.send(Command::TakeFx(slots)),
                Handover::Fade(switches) => self.control.send(Command::SwitchTakeFx(switches)),
                Handover::Nothing => {}
            }
        }
        if let Some(monitor) = switching.monitor.filter(|_| switching.fed == self.fed) {
            match handover(&mut self.monitor_specs, monitor, rate)? {
                Handover::All(slots) => self.control.send(Command::MonitorFx(slots)),
                Handover::Fade(switches) => self.control.send(Command::SwitchMonitorFx(switches)),
                Handover::Nothing => {}
            }
        }
        Ok(())
    }
}

/// What `inputs` should run through, from `fx`: none where an input has no chain, or every link
/// is off and the level neutral (such an input costs nothing).
fn wanted_for(fx: &[InputChain], inputs: &[u16]) -> Vec<Option<ChainSpec>> {
    inputs
        .iter()
        .map(|input| {
            let mut spec = fx.iter().find(|c| c.input == *input)?.chain.clone();
            if REAL_CAB.load(Ordering::SeqCst) {
                spec.skip_cabinets(super::fx::store::is_pedal);
            }
            let silent = spec.links.iter().all(|link| link.bypass) && spec.level_db == 0.0;
            (!silent).then_some(spec)
        })
        .collect()
}

/// Chains for `specs` at `rate` (ready ones where there are). Slow: loads files.
fn build_all(specs: &[Option<ChainSpec>], rate: u32) -> Result<Vec<Option<Chain>>, String> {
    specs
        .iter()
        .map(|spec| spec.as_ref().map(|s| prepared::obtain(s, rate)).transpose())
        .collect()
}

/// The monitored inputs' or the take tracks' part of a switch.
struct Part {
    wanted: Vec<Option<ChainSpec>>,
    /// Which slots get a new chain (the others keep theirs).
    build: Vec<bool>,
    /// Built, slot by slot: none where nothing was built.
    chains: Vec<Option<Option<Chain>>>,
}

/// A change of chains on its way: planned under the engine's lock, built outside it.
struct Switching {
    engine: u64,
    rate: u32,
    fed: Vec<u16>,
    take_inputs: Vec<u16>,
    monitor: Option<Part>,
    take: Part,
}

impl Switching {
    /// Builds the new chains. Slow (loads files): not under the engine's lock.
    fn build(mut self) -> Result<Self, String> {
        let rate = self.rate;
        let build = |part: &mut Part| -> Result<(), String> {
            part.chains = part
                .wanted
                .iter()
                .zip(&part.build)
                .map(|(spec, &build)| {
                    if !build {
                        return Ok(None);
                    }
                    let chain = spec
                        .as_ref()
                        .map(|s| prepared::obtain(s, rate))
                        .transpose()?;
                    Ok(Some(chain))
                })
                .collect::<Result<_, String>>()?;
            Ok(())
        };
        if let Some(monitor) = &mut self.monitor {
            build(monitor)?;
        }
        build(&mut self.take)?;
        Ok(self)
    }
}

enum Handover {
    /// Slots for every input, at once: the player had none that fit.
    All(Vec<FxSlot>),
    Fade(Vec<Switch>),
    Nothing,
}

/// How the player gets `part`, with `now` (what runs) brought up to date. A slot already running
/// what is wanted keeps its chain; one a newer call changed meanwhile is built now.
fn handover(now: &mut Vec<Option<ChainSpec>>, part: Part, rate: u32) -> Result<Handover, String> {
    let all = now.len() != part.wanted.len();
    let mut changes = Vec::with_capacity(part.wanted.len());
    let mut changed = false;
    let built = part
        .chains
        .into_iter()
        .chain(std::iter::repeat_with(|| None));
    for (i, (spec, built)) in part.wanted.iter().zip(built).enumerate() {
        if !all && now[i] == *spec {
            changes.push(Switch::Keep);
            continue;
        }
        changed = true;
        if let (false, Some(wanted)) = (all, spec) {
            if adjustable(&now[i], spec) {
                changes.push(Switch::Adjust(wanted.state()?));
                continue;
            }
        }
        let chain = match built {
            Some(chain) => chain,
            None => spec
                .as_ref()
                .map(|s| prepared::obtain(s, rate))
                .transpose()?,
        };
        changes.push(Switch::To(chain));
    }
    *now = part.wanted;
    Ok(if all {
        let chains = changes.into_iter().map(|change| match change {
            Switch::To(chain) => chain,
            Switch::Keep | Switch::Adjust(_) => None,
        });
        Handover::All(switch::slots(chains.collect()))
    } else if changed {
        Handover::Fade(changes)
    } else {
        Handover::Nothing
    })
}

/// Whether a slot running `now` gets to `wanted` by switches and values alone. An outside
/// plugin whose new state was read from the running instance itself (saving a preset after
/// changing the plugin) keeps that instance: making a new one and freeing the old crashed
/// plugins on the Mac (issue #19) and is slow.
fn adjustable(now: &Option<ChainSpec>, wanted: &Option<ChainSpec>) -> bool {
    let (Some(now), Some(wanted)) = (now, wanted) else {
        return false;
    };
    now.same_structure_where(wanted, |a, b| {
        a.state == b.state
            || (a.external.is_some() && super::fx::external::state_held(&b.id, &b.state))
    })
}

/// Builds what is to be kept ready at `rate`, in the background.
fn refill_soon(rate: u32) {
    tauri::async_runtime::spawn_blocking(move || {
        let _ = prepared::refill(rate);
    });
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.recorder.take();
        self.monitor_input.take();
        let _ = self.stop.send(());
        if let Some(feed) = self.feed.take() {
            feed.close();
        }
    }
}

#[derive(Default)]
pub struct NativeEngineState(Mutex<Option<Engine>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// Closes only this engine, not a newer one (see `native_engine_close`).
    id: u64,
    duration: f64,
    sample_rate: u32,
    buffer_size: Option<u32>,
    device: String,
    /// The device opened. With ASIO the input must use this one: only one driver can be loaded,
    /// and while it is, cpal cannot list or find any other.
    #[serde(skip)]
    output_device: Option<cpal::Device>,
    #[serde(skip)]
    usb_tap: Option<UsbTap>,
    #[serde(skip)]
    tap_input: Option<TapInfo>,
}

fn stream_error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "The audio device could not be opened: {}",
        "Das Audiogerät konnte nicht geöffnet werden: {}",
        e
    )
}

/// The player for this system: the song is computed ahead, so that small buffers do with the
/// stretchers' bursts and the callback has its time for the guitar's effects. Not on the iPhone
/// yet (not tried there).
fn song_player(original: Original, rate: u32) -> Player {
    #[cfg(not(target_os = "ios"))]
    return Player::ahead(original, rate);
    #[cfg(target_os = "ios")]
    Player::new(original, rate)
}

/// Runs `player` on the device in `settings`, on a thread that owns the stream until `stop`.
fn run_stream(
    settings: AudioSettings,
    original: Original,
    control: Arc<Control>,
    stop: mpsc::Receiver<()>,
    opened: mpsc::Sender<Result<Opened, String>>,
) {
    if settings.mode == devices::Mode::Usb {
        #[cfg(target_os = "android")]
        run_usb(settings, original, control, stop, opened);
        #[cfg(not(target_os = "android"))]
        {
            let _ = (original, control, stop);
            let _ = opened.send(Err(crate::tr!(
                "USB direct exists on Android only.",
                "USB direkt gibt es nur unter Android."
            )
            .into()));
        }
        return;
    }
    // The iPhone: one unit for input and output (see `ios_duplex`); cpal's two streams only if
    // that unit cannot start.
    #[cfg(target_os = "ios")]
    let (original, control, stop, opened) =
        match run_ios(&settings, original, control, stop, opened) {
            Ok(()) => return,
            Err(back) => back,
        };
    // cpal's streams on iOS take 256 frames at the least.
    #[cfg(target_os = "ios")]
    let settings = AudioSettings {
        buffer_size: settings.buffer_size.map(|frames| frames.max(256)),
        ..settings
    };
    let result = (|| -> Result<(cpal::Stream, Opened), String> {
        let host = devices::host_for(settings.mode)?;
        let device = devices::output_device(&host, settings.device.as_deref())?;
        let name = device
            .description()
            .map(|d| d.name().to_string())
            .unwrap_or_default();
        let default = device.default_output_config().map_err(stream_error)?;
        let rate = settings
            .sample_rate
            .filter(|rate| {
                device
                    .supported_output_configs()
                    .map(|mut configs| {
                        configs
                            .any(|c| c.min_sample_rate() <= *rate && *rate <= c.max_sample_rate())
                    })
                    .unwrap_or(false)
            })
            .unwrap_or(default.sample_rate());
        let channels = default.channels().max(2);
        let config = cpal::StreamConfig {
            channels,
            sample_rate: rate,
            buffer_size: settings
                .buffer_size
                .map(cpal::BufferSize::Fixed)
                .unwrap_or(cpal::BufferSize::Default),
        };
        let player = song_player(original, rate);
        let duration = player.duration();
        let output = (settings.output as usize).min(channels as usize - 2);
        let stream = match default.sample_format() {
            cpal::SampleFormat::F32 => {
                build::<f32>(&device, &config, player, control.clone(), output)
            }
            cpal::SampleFormat::I16 => {
                build::<i16>(&device, &config, player, control.clone(), output)
            }
            cpal::SampleFormat::I32 => {
                build::<i32>(&device, &config, player, control.clone(), output)
            }
            cpal::SampleFormat::U16 => {
                build::<u16>(&device, &config, player, control.clone(), output)
            }
            other => Err(stream_error(format!("sample format {other}"))),
        }?;
        stream.play().map_err(stream_error)?;
        Ok((
            stream,
            Opened {
                id: 0,
                duration,
                sample_rate: rate,
                buffer_size: settings.buffer_size,
                device: name,
                output_device: Some(device.clone()),
                usb_tap: None,
                tap_input: None,
            },
        ))
    })();
    match result {
        Ok((stream, info)) => {
            let _ = opened.send(Ok(info));
            let _ = stop.recv();
            drop(stream);
        }
        Err(error) => {
            let _ = opened.send(Err(error));
        }
    }
}

/// What `run_ios` hands back when its unit does not start, for the cpal streams to try.
#[cfg(target_os = "ios")]
type Back = (
    Original,
    Arc<Control>,
    mpsc::Receiver<()>,
    mpsc::Sender<Result<Opened, String>>,
);

/// The iPhone: the player and the inputs in one RemoteIO callback (`ios_duplex`), until `stop`.
/// Hands everything back when the unit does not start.
#[cfg(target_os = "ios")]
fn run_ios(
    settings: &AudioSettings,
    original: Original,
    control: Arc<Control>,
    stop: mpsc::Receiver<()>,
    opened: mpsc::Sender<Result<Opened, String>>,
) -> Result<(), Back> {
    use super::ios_duplex;
    let device = match ios_duplex::configure(settings.sample_rate, settings.buffer_size) {
        Ok(device) => device,
        Err(error) => {
            eprintln!("iOS duplex: {error}; two streams instead");
            return Err((original, control, stop, opened));
        }
    };
    let rate = device.rate;
    let kept = Original {
        rate: original.rate,
        data: original.data.clone(),
    };
    let player = Player::new(original, rate);
    let duration = player.duration();
    let tap = UsbTap::default();
    let output = (settings.output as usize).min(device.output_channels.saturating_sub(2));
    let work = duplex_work(
        player,
        control.clone(),
        tap.clone(),
        output,
        rate,
        device.output_latency,
    );
    let unit = match ios_duplex::start(&device, work) {
        Ok(unit) => unit,
        Err(error) => {
            eprintln!("iOS duplex: {error}; two streams instead");
            return Err((kept, control, stop, opened));
        }
    };
    let _ = opened.send(Ok(Opened {
        id: 0,
        duration,
        sample_rate: rate,
        buffer_size: Some(device.frames),
        device: crate::tr!("iPhone audio", "iPhone-Audio").into(),
        output_device: None,
        usb_tap: Some(tap),
        tap_input: (device.input_channels > 0).then(|| TapInfo {
            channels: device.input_channels,
            latency: device.input_latency,
            device: crate::tr!("iPhone audio", "iPhone-Audio").into(),
        }),
    }));
    let _ = stop.recv();
    drop(unit);
    Ok(())
}

/// "USB direct": the player runs in the app's own USB driver's real-time callback
/// (`crate::usb_audio`), and the monitored inputs come from the same callback, so hearing
/// oneself adds no stream and no latency of its own. Until `stop`, or until the device is gone.
#[cfg(target_os = "android")]
fn run_usb(
    settings: AudioSettings,
    original: Original,
    control: Arc<Control>,
    stop: mpsc::Receiver<()>,
    opened: mpsc::Sender<Result<Opened, String>>,
) {
    let rate = settings.sample_rate.unwrap_or(48_000);
    let (packets, transfers) = devices::usb_buffer(&settings.usb_buffer);
    let player = song_player(original, rate);
    let duration = player.duration();
    let tap: UsbTap = UsbTap::default();
    // What is queued for the device: the transfers in flight (no device timestamps here).
    let latency = (transfers * packets) as f64 / 8000.0;
    let output = settings.output as usize;
    let work = duplex_work(player, control.clone(), tap.clone(), output, rate, latency);
    let device = match crate::usb_audio::start_host(rate, packets, transfers, work) {
        Ok(info) => info,
        Err(error) => {
            let _ = opened.send(Err(error));
            return;
        }
    };
    let _ = opened.send(Ok(Opened {
        id: 0,
        duration,
        sample_rate: rate,
        buffer_size: Some(packets * rate / 8000),
        device: format!("USB · {device}"),
        output_device: None,
        usb_tap: Some(tap),
        tap_input: None,
    }));
    loop {
        match stop.recv_timeout(Duration::from_millis(500)) {
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !crate::usb_audio::running() {
                    if let Ok(mut failed) = control.failed.lock() {
                        failed.get_or_insert_with(|| {
                            crate::tr!(
                                "The USB audio interface was lost.",
                                "Das USB-Audio-Interface ist weg."
                            )
                            .into()
                        });
                    }
                    break;
                }
            }
            _ => break,
        }
    }
    crate::usb_audio::usb_audio_stop();
}

/// The work of a callback that captures and plays at once ("USB direct" on Android, the
/// RemoteIO unit on the iPhone): the input first goes to the monitor ring and the recorder (so
/// it is heard in this very block), then the player renders into the output pair `output`.
/// `latency` is how long after the callback its first frame is heard.
#[cfg(any(target_os = "android", target_os = "ios"))]
fn duplex_work(
    mut player: Player,
    control: Arc<Control>,
    tap: UsbTap,
    output: usize,
    rate: u32,
    latency: f64,
) -> Box<dyn FnMut(&[f32], usize, &mut [f32], usize) + Send> {
    player.measure_into(control.meters.clone());
    let mut stereo = vec![0f32; 2 * 8192];
    Box::new(
        move |input: &[f32], in_channels: usize, out: &mut [f32], out_channels: usize| {
            let started = std::time::Instant::now();
            if let Ok(mut queue) = control.commands.try_lock() {
                for command in queue.drain(..) {
                    player.apply(command);
                }
            }
            let frames = out.len() / out_channels.max(1);
            recorder::feed_tap(&tap, input, in_channels);
            let frames = frames.min(stereo.len() / 2);
            player.render(&mut stereo[..2 * frames]);
            hand_trash(&mut player, &control);
            for (i, frame) in out.chunks_mut(out_channels).take(frames).enumerate() {
                for (c, sample) in frame.iter_mut().enumerate() {
                    let value = if c == output {
                        stereo[2 * i]
                    } else if c == output + 1 {
                        stereo[2 * i + 1]
                    } else {
                        0.0
                    };
                    *sample = value.clamp(-1.0, 1.0);
                }
            }
            let latency = latency + frames as f64 / rate as f64;
            control
                .device_latency
                .store(latency.to_bits(), Ordering::Relaxed);
            control
                .position
                .store(player.position().to_bits(), Ordering::Relaxed);
            control.playing.store(player.playing(), Ordering::Relaxed);
            control
                .count_in
                .store(player.count_in_left(), Ordering::Relaxed);
            control
                .take_audible
                .store(player.take_audible(), Ordering::Relaxed);
            control.timeline.push(Anchor {
                t: recorder::clock() + latency,
                pos: player.position(),
                rate: player.rate(),
                playing: player.playing(),
                loop_range: player.loop_range(),
                semitones: player.semitones(),
            });
            if player.stems_failed().is_some() {
                control.stems_failed.store(true, Ordering::Relaxed);
            }
            control.measure(started, frames, rate as f64);
        },
    )
}

/// The most output latency a device may report; more is a broken time stamp (seconds).
const MAX_LATENCY: f64 = 0.5;

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut player: Player,
    control: Arc<Control>,
    output: usize,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    let rate = config.sample_rate as f64;
    player.measure_into(control.meters.clone());
    let mut stereo = vec![0f32; 2 * 4096];
    let errors = control.clone();
    device
        .build_output_stream::<T, _, _>(
            *config,
            move |data: &mut [T], info: &cpal::OutputCallbackInfo| {
                let started = std::time::Instant::now();
                if let Ok(mut queue) = control.commands.try_lock() {
                    for command in queue.drain(..) {
                        player.apply(command);
                    }
                }
                let frames = data.len() / channels;
                if stereo.len() < 2 * frames {
                    stereo.resize(2 * frames, 0.0);
                }
                player.render(&mut stereo[..2 * frames]);
                hand_trash(&mut player, &control);
                for (i, frame) in data.chunks_mut(channels).enumerate() {
                    for (c, sample) in frame.iter_mut().enumerate() {
                        let value = if c == output {
                            stereo[2 * i]
                        } else if c == output + 1 {
                            stereo[2 * i + 1]
                        } else {
                            0.0
                        };
                        *sample = T::from_sample(value.clamp(-1.0, 1.0));
                    }
                }
                let timestamp = info.timestamp();
                // cpal's ASIO host computes these instants with a wrapping addition (see
                // Cargo.toml); a difference that makes no sense would hold the reported song
                // position in place, so then only the block itself counts.
                let measured = timestamp
                    .playback
                    .duration_since(timestamp.callback)
                    .as_secs_f64();
                let latency = if measured.is_finite() && (0.0..MAX_LATENCY).contains(&measured) {
                    measured
                } else {
                    0.0
                } + frames as f64 / rate;
                control
                    .device_latency
                    .store(latency.to_bits(), Ordering::Relaxed);
                control
                    .position
                    .store(player.position().to_bits(), Ordering::Relaxed);
                control.playing.store(player.playing(), Ordering::Relaxed);
                control
                    .count_in
                    .store(player.count_in_left(), Ordering::Relaxed);
                control
                    .take_audible
                    .store(player.take_audible(), Ordering::Relaxed);
                // When the next block's first frame is heard, and the song time there.
                control.timeline.push(Anchor {
                    t: recorder::clock() + latency,
                    pos: player.position(),
                    rate: player.rate(),
                    playing: player.playing(),
                    loop_range: player.loop_range(),
                    semitones: player.semitones(),
                });
                if player.stems_failed().is_some() {
                    control.stems_failed.store(true, Ordering::Relaxed);
                }
                control.measure(started, frames, rate);
            },
            move |error| {
                if super::stream_still_running(&error) {
                    return;
                }
                if let Ok(mut failed) = errors.failed.lock() {
                    failed.get_or_insert_with(|| stream_error(error));
                }
            },
            None,
        )
        .map_err(stream_error)
}

/// Tells the open engine, if there is one, whether the saved settings want both sides mixed into
/// one. Takes effect while it plays, without opening the device again.
pub fn apply_mono(app: &tauri::AppHandle) {
    let mono = devices::load(app).mixes_to_mono();
    if let Ok(engine) = app.state::<NativeEngineState>().0.lock() {
        if let Some(engine) = engine.as_ref() {
            engine.control.send(Command::Mono(mono));
        }
    }
}

/// Passes over the chains' cabinets, or lets them sound again, as the saved settings say. Fades
/// while it plays.
pub fn apply_real_cab(app: &tauri::AppHandle) {
    let skip = devices::load(app).skips_cabinets();
    if REAL_CAB.swap(skip, Ordering::SeqCst) != skip {
        renew_soon(app);
    }
}

/// Looks at the chains again after a library file was sorted elsewhere: an impulse response that
/// is a pedal sounds also with a real cabinet.
pub fn refresh_fx(app: &tauri::AppHandle) {
    if REAL_CAB.load(Ordering::SeqCst) {
        renew_soon(app);
    }
}

fn renew_soon(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let generation = FX_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = renew_fx(&app, generation).await;
    });
}

/// The rate of the silence an engine without a song plays (one second, stereo).
const SILENCE_RATE: u32 = 48_000;

/// Opens the recording at `path` on the device from the audio settings. Without a path the
/// engine plays a second of silence: the Sound page hears the inputs through their chains
/// before any song is open.
#[tauri::command]
pub async fn native_engine_open(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<Opened, String> {
    if let Some(path) = &path {
        if !app.asset_protocol_scope().is_allowed(path) {
            return Err(stream_error("not allowed"));
        }
    }
    let settings = devices::load(&app);
    REAL_CAB.store(settings.skips_cabinets(), Ordering::SeqCst);
    let stream_settings = settings.clone();
    // One driver for one device (USB, ASIO, exclusive mode): the previous engine lets go of it
    // first. A page that was loaded anew never closed its engine.
    let old = app
        .state::<NativeEngineState>()
        .0
        .lock()
        .ok()
        .and_then(|mut engine| engine.take());
    drop(old);
    let original = match path {
        Some(path) => {
            let decoded = tauri::async_runtime::spawn_blocking(move || {
                super::decode::decode_file(&PathBuf::from(path))
            })
            .await
            .map_err(|e| e.to_string())??;
            Original {
                rate: decoded.rate,
                data: Arc::new(decoded.data),
            }
        }
        None => Original {
            rate: SILENCE_RATE,
            data: Arc::new(vec![0.0; SILENCE_RATE as usize * 2]),
        },
    };
    let control = Arc::new(Control {
        commands: Mutex::new(Vec::new()),
        position: AtomicU64::new(0f64.to_bits()),
        playing: AtomicBool::new(false),
        device_latency: AtomicU64::new(0f64.to_bits()),
        failed: Mutex::new(None),
        stems_failed: AtomicBool::new(false),
        count_in: AtomicU32::new(0),
        take_audible: AtomicBool::new(false),
        timeline: Arc::new(Timeline::default()),
        frames: AtomicU32::new(0),
        busy_us: AtomicU64::new(0),
        audio_us: AtomicU64::new(0),
        peak: AtomicU64::new(0),
        trash: Mutex::new(Vec::with_capacity(16)),
        meters: Arc::default(),
    });
    let (stop_tx, stop_rx) = mpsc::channel();
    let (opened_tx, opened_rx) = mpsc::channel();
    let stream_control = control.clone();
    thread::Builder::new()
        .name("loopstudio-audio".into())
        .spawn(move || {
            run_stream(
                stream_settings,
                original,
                stream_control,
                stop_rx,
                opened_tx,
            )
        })
        .map_err(|e| e.to_string())?;
    let mut info = tauri::async_runtime::spawn_blocking(move || {
        opened_rx
            .recv_timeout(Duration::from_secs(10))
            .unwrap_or_else(|_| Err(stream_error("timeout")))
    })
    .await
    .map_err(|e| e.to_string())??;
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    info.id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let state = app.state::<NativeEngineState>();
    *state.0.lock().map_err(|e| e.to_string())? = Some(Engine {
        id: info.id,
        control: control.clone(),
        stop: stop_tx,
        feed: None,
        settings,
        output_device: info.output_device.take(),
        sample_rate: info.sample_rate,
        recorder: None,
        monitor_input: None,
        monitoring: Vec::new(),
        take_inputs: Vec::new(),
        jam_region: None,
        usb_tap: info.usb_tap.take(),
        tap_input: info.tap_input.take(),
        tuner: None,
        tuner_running: None,
        fed: Vec::new(),
        monitor_specs: Vec::new(),
        take_specs: Vec::new(),
    });
    apply_mono(&app);
    // A running jam goes on with the new song.
    crate::jam::engine_opened(&app);
    // The position for the interface, until the engine is closed.
    let weak = Arc::downgrade(&control);
    let events = app.clone();
    thread::spawn(move || {
        let mut reported_stems = false;
        while let Some(control) = weak.upgrade() {
            let position = f64::from_bits(control.position.load(Ordering::Relaxed));
            let latency = f64::from_bits(control.device_latency.load(Ordering::Relaxed));
            let playing = control.playing.load(Ordering::Relaxed);
            let _ = events.emit(
                "native-audio-time",
                serde_json::json!({
                    "time": position,
                    "playing": playing,
                    "latency": latency,
                    "countIn": control.count_in.load(Ordering::Relaxed),
                    "takeAudible": control.take_audible.load(Ordering::Relaxed),
                }),
            );
            if let Some(error) = control.failed.lock().ok().and_then(|f| f.clone()) {
                let _ = events.emit("native-audio-error", serde_json::json!({"message": error}));
                break;
            }
            if !reported_stems && control.stems_failed.load(Ordering::Relaxed) {
                reported_stems = true;
                let _ = events.emit("native-audio-stems-error", serde_json::json!({}));
            }
            control.empty_trash();
            drop(control);
            thread::sleep(Duration::from_millis(33));
        }
    });
    Ok(info)
}

/// Closes the engine `id` (none: whichever is open). An older engine's late close leaves a newer
/// one running.
#[tauri::command]
pub fn native_engine_close(state: tauri::State<'_, NativeEngineState>, id: Option<u64>) {
    if let Ok(mut engine) = state.0.lock() {
        if id.is_none() || engine.as_ref().map(|e| e.id) == id {
            engine.take();
        }
    }
}

/// Commands from the interface, as the browser engine's methods.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineCommand {
    Play {
        from: f64,
    },
    Pause,
    Seek {
        time: f64,
    },
    Rate {
        rate: f64,
    },
    Semitones {
        semitones: f64,
    },
    Loop {
        start: Option<f64>,
        end: Option<f64>,
    },
    Volume {
        volume: f32,
    },
    StemGains {
        gains: Vec<f32>,
    },
    /// Clicks (seconds from now, accented), then plays from `from` at `play_at` seconds.
    #[serde(rename_all = "camelCase")]
    CountIn {
        from: f64,
        clicks: Vec<(f64, bool)>,
        play_at: f64,
    },
    TakeGains {
        gains: Vec<f32>,
    },
    SongMuted {
        muted: bool,
    },
}

#[tauri::command]
pub fn native_engine_command(
    state: tauri::State<'_, NativeEngineState>,
    command: EngineCommand,
) -> Result<(), String> {
    let engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_ref().ok_or("no engine")?;
    engine.control.send(match command {
        EngineCommand::Play { from } => Command::Play(from),
        EngineCommand::Pause => Command::Pause,
        EngineCommand::Seek { time } => Command::Seek(time),
        EngineCommand::Rate { rate } => Command::Rate(rate),
        EngineCommand::Semitones { semitones } => Command::Semitones(semitones),
        EngineCommand::Loop { start, end } => Command::Loop(start.zip(end)),
        EngineCommand::Volume { volume } => Command::Volume(volume),
        EngineCommand::StemGains { gains } => Command::StemGains(gains),
        EngineCommand::CountIn {
            from,
            clicks,
            play_at,
        } => Command::CountIn {
            from,
            clicks: clicks.into_iter().take(64).collect(),
            play_at: play_at.clamp(0.0, 60.0),
        },
        EngineCommand::TakeGains { gains } => Command::TakeGains(gains),
        EngineCommand::SongMuted { muted } => Command::SongMuted(muted),
    });
    Ok(())
}

/// Plays the separated tracks alongside (none: stops them). `origin`: song time of their first
/// frame.
#[tauri::command]
pub fn native_engine_stems(
    app: tauri::AppHandle,
    state: tauri::State<'_, NativeEngineState>,
    paths: Option<Vec<String>>,
    origin: f64,
) -> Result<(), String> {
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    if let Some(old) = engine.feed.take() {
        old.close();
    }
    let Some(paths) = paths.filter(|p| !p.is_empty() && p.len() <= 8) else {
        engine.control.send(Command::Stems(None));
        return Ok(());
    };
    let scope = app.asset_protocol_scope();
    let paths: Vec<PathBuf> = paths
        .into_iter()
        .map(|path| {
            if scope.is_allowed(&path) {
                Ok(PathBuf::from(path))
            } else {
                Err(stream_error("not allowed"))
            }
        })
        .collect::<Result<_, _>>()?;
    let feed = Feed::start(paths);
    let source: Arc<dyn StemSource> = feed.clone();
    engine.control.send(Command::Stems(Some((source, origin))));
    engine.feed = Some(feed);
    Ok(())
}

/// Starts recording the inputs from the audio settings into the project's takes.
#[tauri::command]
pub async fn native_record_start(
    app: tauri::AppHandle,
    project: String,
) -> Result<recorder::Recording, String> {
    let root = super::takes::project_root(&project)?;
    let (settings, rate, timeline, output_device, monitoring, duplex) = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let engine = engine.as_mut().ok_or("no engine")?;
        if engine.usb_tap.is_some() && engine.tap_input.is_none() {
            return Err(crate::tr!(
                "Takes cannot be recorded with USB direct yet.",
                "Mit USB direkt lassen sich noch keine Takes aufnehmen."
            )
            .into());
        }
        engine.recorder.take();
        // Only one input stream at a time (with ASIO one driver): the recording's own stream
        // takes over monitoring.
        engine.monitor_input.take();
        engine.feed_monitor(None, &[]);
        (
            input_settings(&app, engine),
            engine.sample_rate,
            engine.control.timeline.clone(),
            engine.output_device.clone(),
            engine.monitored(),
            engine.usb_tap.clone().zip(engine.tap_input.clone()),
        )
    };
    let (tap, feed) = monitor_tap(&monitoring, rate).unzip();
    let events = app.clone();
    let started = tauri::async_runtime::spawn_blocking(move || match duplex {
        // The iPhone: from the callback that also plays.
        Some((slot, info)) => recorder::start_tapped(
            events,
            settings,
            recorder::TapInput {
                slot,
                channels: info.channels,
                latency: info.latency,
                device: info.device,
            },
            rate,
            root,
            timeline,
            tap,
        ),
        None => recorder::start(
            events,
            settings,
            output_device,
            rate,
            Some(root),
            timeline,
            tap,
        ),
    })
    .await
    .map_err(|e| e.to_string())?;
    let (recorder, recording) = match started {
        Ok(started) => started,
        Err(error) => {
            let _ = restart_monitor(&app).await;
            return Err(error);
        }
    };
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    engine.recorder = Some(recorder);
    if let Some(feed) = feed {
        engine.feed_monitor(Some(feed), &monitoring);
        let _ = engine.send_monitor_fx();
    }
    engine.send_tuner(&app);
    Ok(recording)
}

/// The audio settings for opening the input: inputs and names as saved now, the device and
/// mode of the open engine.
fn input_settings(app: &tauri::AppHandle, engine: &Engine) -> AudioSettings {
    let mut settings = devices::load(app);
    settings.mode = engine.settings.mode;
    settings.device = engine.settings.device.clone();
    settings
}

/// A ring for the monitored `inputs` (half a second of room) and its two ends.
fn monitor_tap(inputs: &[u16], rate: u32) -> Option<(MonitorTap, MonitorFeed)> {
    if inputs.is_empty() {
        return None;
    }
    let (producer, consumer) = rtrb::RingBuffer::new(inputs.len() * (rate as usize / 2).max(4096));
    Some((
        MonitorTap {
            inputs: inputs.to_vec(),
            producer,
        },
        MonitorFeed::new(consumer, inputs.len()),
    ))
}

/// "USB direct": hands the driver's callback a ring for the monitored inputs and the player
/// its other end, with the inputs' chains.
fn monitor_usb(app: &tauri::AppHandle, engine: &mut Engine, slot: &UsbTap) -> Result<(), String> {
    let inputs = engine.monitored();
    let tap_and_feed = monitor_tap(&inputs, engine.sample_rate);
    let (tap, feed) = tap_and_feed.unzip();
    if let Ok(mut slot) = slot.lock() {
        slot.monitor = tap;
    }
    let Some(feed) = feed else {
        engine.send_tuner(app);
        return Ok(());
    };
    engine.feed_monitor(Some(feed), &inputs);
    engine.send_tuner(app);
    engine.send_monitor_fx()
}

/// Opens the input for monitoring alone, as the engine's `monitoring` says (nothing while a
/// recording runs: it monitors itself).
async fn restart_monitor(app: &tauri::AppHandle) -> Result<(), String> {
    let (settings, rate, timeline, output_device, inputs) = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let Some(engine) = engine.as_mut() else {
            return Ok(());
        };
        if engine.recorder.is_some() {
            return Ok(());
        }
        engine.monitor_input.take();
        engine.feed_monitor(None, &[]);
        if let Some(slot) = engine.usb_tap.clone() {
            return monitor_usb(app, engine, &slot);
        }
        let inputs = engine.monitored();
        if inputs.is_empty() {
            engine.send_tuner(app);
            return Ok(());
        }
        (
            input_settings(app, engine),
            engine.sample_rate,
            engine.control.timeline.clone(),
            engine.output_device.clone(),
            inputs,
        )
    };
    let Some((tap, feed)) = monitor_tap(&inputs, rate) else {
        return Ok(());
    };
    let events = app.clone();
    let (input, _) = tauri::async_runtime::spawn_blocking(move || {
        recorder::start(
            events,
            settings,
            output_device,
            rate,
            None,
            timeline,
            Some(tap),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let Some(engine) = engine.as_mut() else {
        return Ok(());
    };
    // Changed meanwhile: a recording started, or other inputs were chosen (and opened).
    if engine.recorder.is_some() || engine.monitored() != inputs || engine.monitor_input.is_some() {
        return Ok(());
    }
    engine.monitor_input = Some(input);
    engine.feed_monitor(Some(feed), &inputs);
    engine.send_tuner(app);
    // On an error heard dry; the message says why (e.g. an amp model at another rate).
    engine.send_monitor_fx()
}

/// Hears `inputs` (device channels, 0 = input 1) live through their chains; empty: stops.
/// While recording, the change applies when the recording stops.
#[tauri::command]
pub async fn native_monitor(app: tauri::AppHandle, inputs: Vec<u16>) -> Result<(), String> {
    {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let engine = engine.as_mut().ok_or("no engine")?;
        let mut chosen: Vec<u16> = Vec::new();
        for input in inputs {
            if !chosen.contains(&input) && chosen.len() < 2 && input < 64 {
                chosen.push(input);
            }
        }
        if chosen == engine.monitoring && (engine.monitor_input.is_some() || chosen.is_empty()) {
            return Ok(());
        }
        engine.monitoring = chosen;
    }
    restart_monitor(&app).await
}

/// Opens the tuner on `input` (device channel, 0 = input 1), muting the output or not; none:
/// closes it. The input is heard only if it is monitored anyway. `notes`: listens for played notes
/// and their strokes instead of the exact pitch.
#[tauri::command]
pub async fn native_tuner(
    app: tauri::AppHandle,
    input: Option<u16>,
    mute: bool,
    notes: Option<bool>,
) -> Result<(), String> {
    let restart = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let engine = engine.as_mut().ok_or("no engine")?;
        let setting = input.filter(|input| *input < 64).map(|input| TunerSetting {
            input,
            mute,
            listen: if notes == Some(true) {
                super::tuner::Listen::Notes
            } else {
                super::tuner::Listen::Tuning
            },
        });
        if let Some(setting) = setting {
            if engine.recorder.is_some() && !engine.fed.contains(&setting.input) {
                return Err(crate::tr!(
                    "While recording, the tuner hears only monitored inputs.",
                    "Während einer Aufnahme hört der Tuner nur mitgehörte Eingänge."
                )
                .into());
            }
        }
        let before = engine.monitored();
        engine.tuner = setting;
        let restart = engine.recorder.is_none() && engine.monitored() != before;
        if !restart {
            engine.send_tuner(&app);
        }
        restart
    };
    if restart {
        restart_monitor(&app).await?;
    }
    Ok(())
}

/// Stops recording; the last take is saved before the answer.
#[tauri::command]
pub async fn native_record_stop(app: tauri::AppHandle) -> Result<(), String> {
    let recorder = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        engine.as_mut().and_then(|e| e.recorder.take())
    };
    tauri::async_runtime::spawn_blocking(move || drop(recorder))
        .await
        .map_err(|e| e.to_string())?;
    // Monitoring goes on through an input of its own.
    restart_monitor(&app).await
}

/// Hears take `id` of `project` along (none: no take).
#[tauri::command]
pub async fn native_engine_take(
    app: tauri::AppHandle,
    project: Option<String>,
    id: Option<String>,
) -> Result<(), String> {
    let (sound, inputs) = match project.zip(id) {
        Some((project, id)) => {
            let (sound, inputs) = tauri::async_runtime::spawn_blocking(
                move || -> Result<(TakeSound, Vec<u16>), String> {
                    let (take, files) = super::takes::take_files(&project, &id)?;
                    let mut tracks = Vec::new();
                    let mut rate = take.sample_rate;
                    for file in files {
                        let decoded = super::decode::decode_file(&file)?;
                        rate = decoded.rate;
                        tracks.push(Arc::new(decoded.data.iter().step_by(2).copied().collect()));
                    }
                    let inputs = take.tracks.iter().map(|t| t.input).collect();
                    Ok((
                        TakeSound::new(take.start, take.tempo, take.semitones, rate, tracks),
                        inputs,
                    ))
                },
            )
            .await
            .map_err(|e| e.to_string())??;
            (Some(sound), inputs)
        }
        None => (None, Vec::new()),
    };
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    engine.take_inputs = inputs;
    engine.control.send(Command::Take(sound));
    engine.send_take_fx()
}

/// Counts the calls of [`native_engine_fx`]: an older call that finishes late changes nothing.
static FX_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Sets the effect chains by input. A take's tracks run through the chain of their input; the
/// chains also hold for the songs opened later. Works without an open engine too.
///
/// Only inputs whose chain changed get a new one, built in the background (or taken ready, see
/// [`native_fx_prepare`]) while the old one goes on sounding; then the player fades over. So a
/// preset change neither drops out nor clicks, and the other input keeps its tails.
#[tauri::command]
pub async fn native_engine_fx(
    app: tauri::AppHandle,
    chains: Vec<InputChain>,
) -> Result<(), String> {
    let generation = {
        let mut fx = FX.lock().map_err(|e| e.to_string())?;
        *fx = chains;
        FX_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
    };
    renew_fx(&app, generation).await
}

/// Brings the open engine's chains to what `FX` says now, unless a newer call than `generation`
/// does it.
async fn renew_fx(app: &tauri::AppHandle, generation: u64) -> Result<(), String> {
    let switching = {
        let state = app.state::<NativeEngineState>();
        let engine = state.0.lock().map_err(|e| e.to_string())?;
        match engine.as_ref() {
            Some(engine) => engine.switching()?,
            None => return Ok(()),
        }
    };
    let built = tauri::async_runtime::spawn_blocking(move || switching.build())
        .await
        .map_err(|e| e.to_string())??;
    let rate = {
        let state = app.state::<NativeEngineState>();
        let mut engine = state.0.lock().map_err(|e| e.to_string())?;
        let Some(engine) = engine.as_mut() else {
            return Ok(());
        };
        // A newer call or another engine: what was built here is freed unused.
        if FX_GENERATION.load(Ordering::SeqCst) != generation || engine.id != built.engine {
            return Ok(());
        }
        engine.switch(built)?;
        engine.sample_rate
    };
    // A ready chain may have been used up: have the next one ready.
    refill_soon(rate);
    Ok(())
}

/// Keeps chains for `chains` ready (at most [`prepared::MAX`]; the presets of the song's loops),
/// so that switching to one of them loads nothing. Built in the background at the open engine's
/// rate; without an engine they are built when the chains are set next.
#[tauri::command]
pub async fn native_fx_prepare(
    app: tauri::AppHandle,
    chains: Vec<ChainSpec>,
) -> Result<(), String> {
    prepared::want(chains);
    let rate = {
        let state = app.state::<NativeEngineState>();
        let engine = state.0.lock().map_err(|e| e.to_string())?;
        match engine.as_ref() {
            Some(engine) => engine.sample_rate,
            None => return Ok(()),
        }
    };
    tauri::async_runtime::spawn_blocking(move || prepared::refill(rate))
        .await
        .map_err(|e| e.to_string())?
}

/// The open engine's device and mode, if any.
pub fn open_device(app: &tauri::AppHandle) -> Option<(devices::Mode, cpal::Device)> {
    let state = app.state::<NativeEngineState>();
    let engine = state.0.lock().ok()?;
    let engine = engine.as_ref()?;
    Some((engine.settings.mode, engine.output_device.clone()?))
}

/// The open engine's sample rate, if any.
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub fn sample_rate(app: &tauri::AppHandle) -> Option<u32> {
    let state = app.state::<NativeEngineState>();
    let engine = state.0.lock().ok()?;
    engine.as_ref().map(|e| e.sample_rate)
}

/// Gives the open engine a jam session's rings (none: ends the jam there).
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub fn attach_jam(
    app: &tauri::AppHandle,
    link: Option<(JamLink, Arc<crate::jam_ring::Region>)>,
) -> Result<(), String> {
    let state = app.state::<NativeEngineState>();
    let mut engine = state.0.lock().map_err(|e| e.to_string())?;
    let engine = engine.as_mut().ok_or("no engine")?;
    match link {
        Some((link, region)) => {
            engine.control.send(Command::Jam(Some(link)));
            engine.jam_region = Some(region);
        }
        None => engine.control.send(Command::Jam(None)),
    }
    Ok(())
}

/// Sends a jam setting to the open engine (none open: nothing to do).
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub fn jam_command(app: &tauri::AppHandle, command: Command) {
    let state = app.state::<NativeEngineState>();
    let Ok(engine) = state.0.lock() else {
        return;
    };
    if let Some(engine) = engine.as_ref() {
        engine.control.send(command);
    }
}

/// What the open engine really runs at, and its load since the last call: frames per
/// callback, rate, the mean and the busiest callback in percent of the audio's time, whether
/// input and output share one callback, dropouts (iPhone: callbacks without input; Android:
/// times the song computed ahead was not ready) and (iPhone) whether NAM uses Accelerate. Null without an engine.
#[tauri::command]
pub fn native_engine_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let state = app.state::<NativeEngineState>();
    let engine = state.0.lock().map_err(|e| e.to_string())?;
    let Some(engine) = engine.as_ref() else {
        return Ok(serde_json::Value::Null);
    };
    let control = &engine.control;
    let busy = control.busy_us.swap(0, Ordering::Relaxed) as f64;
    let audio = control.audio_us.swap(0, Ordering::Relaxed) as f64;
    let peak = control.peak.swap(0, Ordering::Relaxed) as f64 / 10.0;
    #[cfg(target_os = "ios")]
    let (dropouts, accelerate) = (
        Some(super::ios_duplex::DROPOUTS.load(Ordering::Relaxed)),
        Some(nam_rs::blas::enabled()),
    );
    #[cfg(target_os = "android")]
    let (dropouts, accelerate): (Option<u64>, Option<bool>) =
        (Some(super::ahead::GAPS.load(Ordering::Relaxed)), None);
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let (dropouts, accelerate): (Option<u64>, Option<bool>) = (None, None);
    Ok(serde_json::json!({
        "sampleRate": engine.sample_rate,
        "frames": control.frames.load(Ordering::Relaxed),
        "loadMean": if audio > 0.0 { busy / audio * 100.0 } else { 0.0 },
        "loadPeak": peak,
        "duplex": engine.usb_tap.is_some(),
        "dropouts": dropouts,
        "accelerate": accelerate,
    }))
}

/// The live inputs' levels since the last call, for the meters: `input` (0 = input 1) with the
/// loudest sample before its chain and after it (1 = full scale). Empty without monitoring.
#[tauri::command]
pub fn native_monitor_levels(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let state = app.state::<NativeEngineState>();
    let engine = state.0.lock().map_err(|e| e.to_string())?;
    let Some(engine) = engine.as_ref() else {
        return Ok(serde_json::json!([]));
    };
    let levels: Vec<_> = engine
        .fed
        .iter()
        .enumerate()
        .filter_map(|(slot, input)| {
            let (before, after) = engine.control.meters.take(slot)?;
            Some(serde_json::json!({ "input": input, "before": before, "after": after }))
        })
        .collect();
    Ok(serde_json::Value::Array(levels))
}

/// Android: what the song computed ahead costs since the last call. Null elsewhere.
#[tauri::command]
pub fn native_ahead_load() -> Option<super::ahead::Load> {
    cfg!(target_os = "android").then(super::ahead::load)
}

/// Android: whether a song at its own tempo and pitch goes around the stretcher (true) or
/// through it as at any other tempo; at once.
#[tauri::command]
pub fn native_ahead_direct(on: bool) {
    super::ahead::DIRECT.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// iPhone: NAM's convolutions through Apple's Accelerate (true) or the app's own kernel, at
/// once and for every chain; elsewhere nothing to switch.
#[tauri::command]
pub fn native_nam_accelerate(on: bool) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    nam_rs::blas::set_enabled(on);
    #[cfg(not(target_os = "ios"))]
    let _ = on;
    Ok(())
}
