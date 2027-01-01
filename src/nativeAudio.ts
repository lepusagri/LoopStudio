import { invoke, isTauri } from '@tauri-apps/api/core';

/**
 * Where the sound goes: the browser engine, the system's audio API, ASIO (Windows), or the app's
 * own USB audio driver (Android, "USB direct").
 */
export type AudioMode = 'browser' | 'native' | 'asio' | 'usb';

/** USB direct: the buffer presets, from the shortest to the safest. */
export type UsbBuffer = 'small' | 'fine' | 'medium' | 'large';

/** Stored per device by the Rust side (`audio-settings.json`), not in the project. */
export type AudioSettings = {
  mode: AudioMode;
  /** Device id; null = the system default. */
  device: string | null;
  sampleRate: number | null;
  /** Frames per callback; null = the driver's choice. */
  bufferSize: number | null;
  /** First channel of the output pair (0 = outputs 1/2). */
  output: number;
  /** Both sides go out mixed into one, for a single speaker (not with the browser's playback). */
  mono: boolean;
  /** A real guitar cabinet hangs on the output: the chains' cabinets are passed over. */
  realCab: boolean;
  /** Recording: input device (Native; with ASIO the output's driver records); null = default. */
  inputDevice: string | null;
  /** Input channels recorded (0 = input 1). */
  inputs: number[];
  /** Names of the inputs by channel; empty = "Input n". */
  inputNames: string[];
  /** Takes are laid this many milliseconds earlier than the device's latencies say. */
  recordOffsetMs: number;
  /** USB direct: the buffer preset. */
  usbBuffer: UsbBuffer;
};

export type AudioInput = { id: string; name: string; channels: number; isDefault: boolean };

export type AudioDevice = {
  id: string;
  name: string;
  outputChannels: number;
  inputChannels: number;
  sampleRates: number[];
  defaultRate: number | null;
  buffer: [number, number] | null;
  isDefault: boolean;
};

export type AudioHost = {
  mode: AudioMode;
  name: string;
  devices: AudioDevice[];
  /** Input devices (Native only; with ASIO the driver's own inputs record). */
  inputs?: AudioInput[];
  error: string | null;
};

export const defaultAudioSettings: AudioSettings = {
  mode: 'browser',
  device: null,
  sampleRate: null,
  bufferSize: null,
  output: 0,
  mono: false,
  realCab: false,
  inputDevice: null,
  inputs: [0],
  inputNames: [],
  recordOffsetMs: 0,
  usbBuffer: 'medium',
};

/** Whether the native engine mixes both sides into one now; the browser's playback stays stereo. */
export function mixesToMono(settings: AudioSettings | null): boolean {
  return !!settings?.mono && settings.mode !== 'browser';
}

/** Whether the native engine passes over the chains' cabinets now. */
export function skipsCabinets(settings: AudioSettings | null): boolean {
  return !!settings?.realCab && settings.mode !== 'browser';
}

/**
 * The settings that need the device opened again when they change (not the recording ones, nor
 * mono and the real cabinet: the engine takes those while it plays).
 */
export function playbackSettingsKey(settings: AudioSettings): string {
  const { mode, device, sampleRate, bufferSize, output, usbBuffer } = settings;
  return JSON.stringify({ mode, device, sampleRate, bufferSize, output, usbBuffer });
}

/** The name of input `channel` (0-based) from the settings, or "Input n". */
export function inputName(settings: AudioSettings, channel: number, fallback: string): string {
  return settings.inputNames[channel]?.trim() || fallback;
}

export async function loadAudioSettings(): Promise<AudioSettings> {
  if (!isTauri()) return defaultAudioSettings;
  return { ...defaultAudioSettings, ...(await invoke<Partial<AudioSettings>>('native_audio_settings')) };
}

export async function saveAudioSettings(settings: AudioSettings): Promise<void> {
  await invoke('set_native_audio_settings', { settings });
}

export async function listAudioDevices(): Promise<AudioHost[]> {
  return isTauri() ? invoke<AudioHost[]>('native_audio_devices') : [];
}

/** Buffer sizes offered, within the driver's range when it gives one. */
export function bufferSizes(device: AudioDevice | undefined): number[] {
  const all = [32, 64, 128, 256, 512, 1024, 2048];
  const range = device?.buffer;
  return range ? all.filter((size) => size >= range[0] && size <= range[1]) : all;
}
