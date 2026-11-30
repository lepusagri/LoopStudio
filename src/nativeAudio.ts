import { invoke, isTauri } from '@tauri-apps/api/core';

/** Where the sound goes: the browser engine, the system's audio API, or ASIO (Windows). */
export type AudioMode = 'browser' | 'native' | 'asio';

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
};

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

export type AudioHost = { mode: AudioMode; name: string; devices: AudioDevice[]; error: string | null };

export const defaultAudioSettings: AudioSettings = {
  mode: 'browser',
  device: null,
  sampleRate: null,
  bufferSize: null,
  output: 0,
};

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
