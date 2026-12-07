import { invoke } from '@tauri-apps/api/core';
import { t } from './i18n';
import type { ChainSpec } from './sound';

/**
 * Android: the USB audio driver in the app (prototype, see src-tauri/src/usb_audio.rs). The
 * device is opened by MainActivity (scripts/android/MainActivity.kt), which takes its audio
 * interfaces from Android; the driver then streams past Android's audio stack.
 */
type UsbBridge = {
  usbAudioDevices?(): string;
  requestUsbAudio?(): void;
  openUsbAudio?(): number;
  closeUsbAudio?(): void;
};

export type UsbAudioDevice = { name: string; vendor: number; product: number };

export type UsbAudioOptions = {
  packets?: number;
  transfers?: number;
  target?: number;
  input?: number;
  gain?: number;
  /** The effect chain the input runs through (none: dry). */
  chain?: ChainSpec;
};

export type UsbAudioStatus = {
  running: boolean;
  rate: number;
  inputChannels: number;
  outputChannels: number;
  inputBits: number;
  outputBits: number;
  highSpeed: boolean;
  packetsPerTransfer: number;
  transfers: number;
  inputPackets: number;
  outputPackets: number;
  underrunFrames: number;
  droppedFrames: number;
  feedback: number;
  ringFill: number;
  packetErrors: number;
  latencyMs: number;
  feedbackPackets: number;
  /** The cores the driver's thread is held to, as a bit mask; 0: all of them. */
  cpuMask: number;
  /** The core it ran on last. */
  cpu: number;
  /** Frames per playback packet taken from the input (no feedback from the device); 0: not used. */
  implicitFeedback: number;
  /** How often the playback queue ran empty (handled too late; heard as a click). */
  late: number;
  /** Whether the driver's thread has real-time priority (borrowed from AAudio). */
  realtime: boolean;
  /**
   * How the real-time thread went: 0 not tried, 1 no AAudio, 2 no stream opened, 3 no callback,
   * 4 callbacks without real time, 5 running on it.
   */
  realtimeReason: number;
  /** The last AAudio stream's performance mode (12: low latency), sharing mode (0 exclusive,
   *  1 shared) and the scheduling policy of its callback thread (0 normal, 1 FIFO, 2 RR); -1 none. */
  realtimePerformance: number;
  realtimeSharing: number;
  realtimePolicy: number;
  /** Whether Android gets performance hints for the thread. */
  hint: boolean;
  /** Whether audio work runs in the driver's callback (the engine, or the test box's chain). */
  effects: boolean;
  /** Time in the chain over the audio's duration since the last status, in percent. */
  loadPeak: number;
  loadMean: number;
  /** Each effect's load, in the chain's order (bypassed ones at 0). */
  links: { kind: string; loadMean: number; loadPeak: number }[];
};

function bridge(): UsbBridge | undefined {
  return (globalThis as { LoopStudioAndroid?: UsbBridge }).LoopStudioAndroid;
}

/** Whether this build can drive USB audio itself (Android with a current APK). */
export function usbAudioAvailable(): boolean {
  const b = bridge();
  return !!(b?.usbAudioDevices && b.openUsbAudio);
}

/** The attached USB audio devices. */
export function usbAudioDevices(): UsbAudioDevice[] {
  try {
    return JSON.parse(bridge()?.usbAudioDevices?.() ?? '[]') as UsbAudioDevice[];
  } catch {
    return [];
  }
}

/**
 * Asks Android for the device (its own dialog, up to a minute), opens it and starts the driver.
 * Returns what the driver found.
 */
export async function startUsbAudio(options: UsbAudioOptions = {}): Promise<string> {
  const b = bridge();
  if (!b?.openUsbAudio || !b.requestUsbAudio) throw new Error(t('USB audio needs the Android app.'));
  let fd = b.openUsbAudio();
  if (fd < 0) {
    if (usbAudioDevices().length === 0) throw new Error(t('No USB audio interface is connected.'));
    b.requestUsbAudio();
    for (let waited = 0; fd < 0 && waited < 60_000; waited += 250) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      fd = b.openUsbAudio();
    }
    if (fd < 0) throw new Error(t('LoopStudio was not allowed to use the USB interface.'));
  }
  try {
    return await invoke<string>('usb_audio_start', { fd, options });
  } catch (error) {
    b.closeUsbAudio?.();
    throw error;
  }
}

/**
 * USB direct: opens the USB interface (asking Android for it the first time, up to a minute) and
 * hands it to the native engine, which then plays through the app's own driver.
 */
export async function attachUsbAudio(): Promise<void> {
  const b = bridge();
  if (!b?.openUsbAudio || !b.requestUsbAudio) throw new Error(t('USB audio needs the Android app.'));
  let fd = b.openUsbAudio();
  if (fd < 0) {
    if (usbAudioDevices().length === 0) throw new Error(t('No USB audio interface is connected.'));
    b.requestUsbAudio();
    for (let waited = 0; fd < 0 && waited < 60_000; waited += 250) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      fd = b.openUsbAudio();
    }
    if (fd < 0) throw new Error(t('LoopStudio was not allowed to use the USB interface.'));
  }
  await invoke('usb_audio_attach', { fd });
}

/**
 * USB direct: gives the interface back to Android once the engine has let go of it (after the
 * mode changed, the engine is opened again in the new mode; at most three seconds).
 */
export async function detachUsbAudio(): Promise<void> {
  await invoke('usb_audio_attach', { fd: -1 });
  for (let waited = 0; waited < 3000; waited += 100) {
    if (!(await usbAudioStatus()).running) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!(await usbAudioStatus()).running) bridge()?.closeUsbAudio?.();
}

/** Stops the driver and gives the device back to Android. */
export async function stopUsbAudio(): Promise<void> {
  await invoke('usb_audio_stop');
  bridge()?.closeUsbAudio?.();
}

export function usbAudioStatus(): Promise<UsbAudioStatus> {
  return invoke<UsbAudioStatus>('usb_audio_status');
}
