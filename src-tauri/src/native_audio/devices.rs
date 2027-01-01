//! Audio devices and the engine's settings (stored per device, not in the project).

use cpal::traits::{DeviceTrait, HostTrait};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, str::FromStr};
use tauri::Manager;

/// Where the sound goes: the browser engine (default), the system's audio API, ASIO, or (on
/// Android) the app's own USB audio driver (`crate::usb_audio`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Browser,
    Native,
    Asio,
    Usb,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioSettings {
    pub mode: Mode,
    /// cpal device id ("wasapi:…", "asio:…"); none = the system default.
    pub device: Option<String>,
    pub sample_rate: Option<u32>,
    /// Frames per callback; none = the driver's choice.
    pub buffer_size: Option<u32>,
    /// First channel of the output pair (0 = outputs 1/2).
    pub output: u16,
    /// Both sides go out mixed into one, for a single speaker.
    pub mono: bool,
    /// A real guitar cabinet hangs on the output: the chains' cabinets are passed over.
    pub real_cab: bool,
    /// Recording: the input device (Native; with ASIO the output's driver records); none = the
    /// system default.
    pub input_device: Option<String>,
    /// Input channels recorded (0 = input 1).
    pub inputs: Vec<u16>,
    /// Names of the inputs by channel ("Gitarre", "Gesang"); empty = "Input n".
    pub input_names: Vec<String>,
    /// Takes are laid this much earlier than the device's latencies say.
    pub record_offset_ms: f64,
    /// USB direct: the buffer preset ("small", "fine", "medium", "large").
    pub usb_buffer: String,
}

/// USB direct: isochronous packets per transfer (8 = 1 ms at high speed) and transfers in
/// flight for a buffer preset.
pub fn usb_buffer(preset: &str) -> (u32, u32) {
    match preset {
        "small" => (4, 2),
        "fine" => (4, 6),
        "large" => (16, 4),
        _ => (8, 3),
    }
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            mode: Mode::Browser,
            device: None,
            sample_rate: None,
            buffer_size: None,
            output: 0,
            mono: false,
            real_cab: false,
            input_device: None,
            inputs: vec![0],
            input_names: Vec::new(),
            record_offset_ms: 0.0,
            usb_buffer: "medium".into(),
        }
    }
}

impl AudioSettings {
    /// Whether the engine mixes both sides into one. Not with the browser's playback: the song
    /// does not go through the engine there, and the switch is not offered.
    pub fn mixes_to_mono(&self) -> bool {
        self.mono && self.mode != Mode::Browser
    }

    /// Whether the engine passes over the chains' cabinets. Like [`Self::mixes_to_mono`] not with
    /// the browser's playback.
    pub fn skips_cabinets(&self) -> bool {
        self.real_cab && self.mode != Mode::Browser
    }
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("audio-settings.json"))
}

pub fn load(app: &tauri::AppHandle) -> AudioSettings {
    settings_path(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub fn native_audio_settings(app: tauri::AppHandle) -> AudioSettings {
    let mut settings = load(&app);
    if settings.mode == Mode::Asio && !asio_built() {
        settings.mode = Mode::Native;
    }
    settings
}

#[tauri::command]
pub fn set_native_audio_settings(
    app: tauri::AppHandle,
    settings: AudioSettings,
) -> Result<(), String> {
    let path = settings_path(&app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(
        path,
        serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    super::engine::apply_mono(&app);
    super::engine::apply_real_cab(&app);
    Ok(())
}

/// Whether this build can talk to ASIO drivers.
pub fn asio_built() -> bool {
    cfg!(all(windows, feature = "asio"))
}

pub fn host_for(mode: Mode) -> Result<cpal::Host, String> {
    match mode {
        #[cfg(all(windows, feature = "asio"))]
        Mode::Asio => cpal::host_from_id(cpal::HostId::Asio).map_err(|e| {
            crate::trf!(
                "ASIO is not available: {}",
                "ASIO ist nicht verfügbar: {}",
                e
            )
        }),
        #[cfg(not(all(windows, feature = "asio")))]
        Mode::Asio => Err(crate::tr!(
            "This build of LoopStudio has no ASIO support.",
            "Diese LoopStudio-Version kann kein ASIO."
        )
        .into()),
        _ => {
            // iOS starts apps in a play-only session: switch to record-and-play first, or the
            // device shows no inputs and the interface is not routed.
            #[cfg(target_os = "ios")]
            super::ios_session::prepare()?;
            Ok(cpal::default_host())
        }
    }
}

/// The settings' device, or the host's default output device.
pub fn output_device(host: &cpal::Host, id: Option<&str>) -> Result<cpal::Device, String> {
    if let Some(id) = id {
        if let Some(device) = cpal::DeviceId::from_str(id)
            .ok()
            .and_then(|id| host.device_by_id(&id))
        {
            return Ok(device);
        }
    }
    host.default_output_device().ok_or_else(|| {
        crate::tr!(
            "No audio output device found.",
            "Kein Audio-Ausgabegerät gefunden."
        )
        .into()
    })
}

/// The settings' input device, or the host's default input device.
pub fn input_device(host: &cpal::Host, id: Option<&str>) -> Result<cpal::Device, String> {
    if let Some(id) = id {
        if let Some(device) = cpal::DeviceId::from_str(id)
            .ok()
            .and_then(|id| host.device_by_id(&id))
        {
            return Ok(device);
        }
    }
    host.default_input_device().ok_or_else(|| {
        crate::tr!(
            "No audio input device found.",
            "Kein Audio-Eingabegerät gefunden."
        )
        .into()
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputInfo {
    id: String,
    name: String,
    channels: u16,
    is_default: bool,
}

fn describe_input(device: &cpal::Device, default_id: Option<&str>) -> Option<InputInfo> {
    let id = device.id().ok()?.to_string();
    let channels = device
        .supported_input_configs()
        .ok()?
        .map(|c| c.channels())
        .max()?;
    Some(InputInfo {
        name: device
            .description()
            .map(|d| d.name().to_string())
            .unwrap_or_else(|_| id.clone()),
        is_default: default_id == Some(id.as_str()),
        id,
        channels,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    id: String,
    name: String,
    output_channels: u16,
    input_channels: u16,
    sample_rates: Vec<u32>,
    default_rate: Option<u32>,
    /// Smallest and largest buffer the driver allows, if it says.
    buffer: Option<(u32, u32)>,
    is_default: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    mode: Mode,
    name: String,
    devices: Vec<DeviceInfo>,
    /// Input devices for recording (Native; with ASIO the driver's own inputs count).
    inputs: Vec<InputInfo>,
    error: Option<String>,
}

const RATES: [u32; 6] = [44_100, 48_000, 88_200, 96_000, 176_400, 192_000];

fn describe(device: &cpal::Device, default_id: Option<&str>) -> Option<DeviceInfo> {
    let id = device.id().ok()?.to_string();
    let name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| id.clone());
    let outputs: Vec<_> = device.supported_output_configs().ok()?.collect();
    if outputs.is_empty() {
        return None;
    }
    let output_channels = outputs.iter().map(|c| c.channels()).max().unwrap_or(0);
    let input_channels = device
        .supported_input_configs()
        .map(|configs| configs.map(|c| c.channels()).max().unwrap_or(0))
        .unwrap_or(0);
    let sample_rates = RATES
        .into_iter()
        .filter(|rate| {
            outputs
                .iter()
                .any(|c| c.min_sample_rate() <= *rate && *rate <= c.max_sample_rate())
        })
        .collect();
    let default = device.default_output_config().ok();
    let buffer = default
        .as_ref()
        .and_then(|config| match config.buffer_size() {
            cpal::SupportedBufferSize::Range { min, max } => Some((*min, *max)),
            cpal::SupportedBufferSize::Unknown => None,
        });
    // The iPhone's own unit (`ios_duplex`) goes below cpal's 256 frames: iOS gives 64 and 128.
    #[cfg(target_os = "ios")]
    let buffer = buffer.map(|(_, max)| (64, max));
    Some(DeviceInfo {
        is_default: default_id == Some(id.as_str()),
        id,
        name,
        output_channels,
        input_channels,
        sample_rates,
        default_rate: default.map(|c| c.sample_rate()),
        buffer,
    })
}

/// Output devices per mode the app can use here (Native always, ASIO when built with it).
#[tauri::command]
pub async fn native_audio_devices(app: tauri::AppHandle) -> Vec<HostInfo> {
    // While ASIO plays, only its driver is loaded and cpal stops listing at the first other one:
    // the open device is added so it stays choosable.
    let open = super::engine::open_device(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut modes = vec![Mode::Native];
        if asio_built() {
            modes.push(Mode::Asio);
        }
        modes
            .into_iter()
            .map(|mode| match host_for(mode) {
                Ok(host) => {
                    let default_id = host
                        .default_output_device()
                        .and_then(|d| d.id().ok())
                        .map(|id| id.to_string());
                    let devices = host
                        .output_devices()
                        .map(|devices| {
                            devices
                                .filter_map(|d| describe(&d, default_id.as_deref()))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    let mut devices = devices;
                    if let Some((open_mode, device)) = &open {
                        if *open_mode == mode {
                            if let Some(info) = describe(device, default_id.as_deref()) {
                                if !devices.iter().any(|d| d.id == info.id) {
                                    devices.insert(0, info);
                                }
                            }
                        }
                    }
                    let inputs = if mode == Mode::Native {
                        let default_input = host
                            .default_input_device()
                            .and_then(|d| d.id().ok())
                            .map(|id| id.to_string());
                        host.input_devices()
                            .map(|devices| {
                                devices
                                    .filter_map(|d| describe_input(&d, default_input.as_deref()))
                                    .collect()
                            })
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    };
                    HostInfo {
                        mode,
                        name: host.id().name().to_string(),
                        devices,
                        inputs,
                        error: None,
                    }
                }
                Err(error) => HostInfo {
                    mode,
                    name: String::new(),
                    devices: vec![],
                    inputs: vec![],
                    error: Some(error),
                },
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}
