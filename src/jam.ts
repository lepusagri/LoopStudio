import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { t } from './i18n';

/**
 * Jam sessions: playing together over the network with LoopStudio or JackTrip on the other side
 * (Rust: `src-tauri/src/jam.rs`, plugin program `native-jam`). Connecting and setting up happen
 * in the global settings; the practice room only shows the other side's level and the status.
 */

export type JamRole = 'server' | 'client';

export type JamOptions = {
  /** Wait for the other side (`server`) or call it (`client`). */
  role: JamRole;
  host: string;
  port: number;
  /** Frames per packet; both sides must agree (JackTrip's default: 128). */
  frames: number;
  bits: 16 | 32;
  /** Network audio kept waiting, in milliseconds. */
  bufferMs: number;
  /** Send the song along (a lesson) or only the playing (a rehearsal). */
  sendSong: boolean;
  /** Level of the other side, 1 = as it comes. */
  gain: number;
};

export type JamStatus = {
  peer: string | null;
  connected: boolean;
  peerStopped: boolean;
  sent: number;
  received: number;
  lost: number;
  late: number;
  overflow: number;
  problem: string | null;
  bufferedMs: number;
  underruns: number;
  skips: number;
};

export type JamState = {
  /** Whether the plugin program is installed (null: not known yet). */
  installed: boolean | null;
  /** The running session's id, or null. */
  session: number | null;
  starting: boolean;
  localPort: number | null;
  rate: number | null;
  status: JamStatus | null;
  /** Dropouts in the last 10 seconds. */
  recentUnderruns: number;
  muted: boolean;
  error: string;
  options: JamOptions;
};

const KEY = 'loopstudio.jam.options';

export const defaultJamOptions: JamOptions = {
  role: 'client',
  host: '',
  port: 4464,
  frames: 128,
  bits: 16,
  bufferMs: 8,
  sendSong: false,
  gain: 1,
};

function loadOptions(): JamOptions {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored) return { ...defaultJamOptions, ...(JSON.parse(stored) as Partial<JamOptions>) };
  } catch {
    // Without storage the defaults hold.
  }
  return defaultJamOptions;
}

function saveOptions(options: JamOptions): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(options));
  } catch {
    // Storage may be unavailable; the settings then last for this session only.
  }
}

let state: JamState = {
  installed: null,
  session: null,
  starting: false,
  localPort: null,
  rate: null,
  status: null,
  recentUnderruns: 0,
  muted: false,
  error: '',
  options: loadOptions(),
};
const listeners = new Set<() => void>();
/** Dropout counts with their time, for the last 10 seconds. */
let underrunHistory: { at: number; count: number }[] = [];
let listening = false;

function set(patch: Partial<JamState>) {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  startListening();
  return () => listeners.delete(listener);
}

export function useJamSession(): JamState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

/** Dropouts within the last `windowMs` from a history of running totals. */
export function recentCount(
  history: { at: number; count: number }[],
  now: number,
  windowMs = 10_000,
): number {
  const inside = history.filter((entry) => now - entry.at <= windowMs);
  if (inside.length === 0) return 0;
  const before = history.filter((entry) => now - entry.at > windowMs).pop() ?? inside[0];
  return Math.max(0, inside[inside.length - 1].count - before.count);
}

type StatusEvent = Partial<JamStatus> & { type: string; id?: number; message?: string };

function startListening() {
  if (listening || !isTauri()) return;
  listening = true;
  void refreshJam();
  void listen<StatusEvent>('jam-status', (event) => {
    const value = event.payload;
    if (value.id != null && state.session != null && value.id !== state.session) return;
    if (value.type === 'status') {
      const status = value as unknown as JamStatus;
      const now = Date.now();
      underrunHistory = [
        ...underrunHistory.filter((e) => now - e.at <= 20_000),
        { at: now, count: status.underruns },
      ];
      set({ status, recentUnderruns: recentCount(underrunHistory, now) });
    } else if (value.type === 'error') {
      set({ session: null, status: null, error: value.message ?? '' });
    } else if (value.type === 'ended' && value.id === state.session) {
      set({ session: null, status: null });
    }
  });
}

export async function refreshJam(): Promise<void> {
  if (!isTauri()) {
    set({ installed: false });
    return;
  }
  try {
    const answer = await invoke<{ installed: boolean; session: number | null }>('jam_available');
    set({ installed: answer.installed, session: answer.session });
  } catch (e) {
    set({ installed: false, error: String(e) });
  }
}

/** Changes the settings; a running session takes what is sent, the level and the buffer at once. */
export async function setJamOptions(patch: Partial<JamOptions>): Promise<void> {
  const options = { ...state.options, ...patch };
  saveOptions(options);
  set({ options, error: '' });
  if (state.session == null) return;
  try {
    await invoke('jam_settings', {
      sendSong: patch.sendSong,
      gain: patch.gain != null && !state.muted ? patch.gain : undefined,
      bufferMs: patch.bufferMs,
    });
  } catch (e) {
    set({ error: String(e) });
  }
}

export async function setJamMuted(muted: boolean): Promise<void> {
  set({ muted });
  if (state.session == null) return;
  try {
    await invoke('jam_settings', { gain: muted ? 0 : state.options.gain });
  } catch (e) {
    set({ error: String(e) });
  }
}

export async function startJam(): Promise<void> {
  set({ starting: true, error: '' });
  underrunHistory = [];
  try {
    const { options } = state;
    const started = await invoke<{ id: number; rate: number; localPort: number }>('jam_start', {
      options: {
        role: options.role,
        host: options.host.trim(),
        port: options.port,
        frames: options.frames,
        bits: options.bits,
        bufferMs: options.bufferMs,
        sendSong: options.sendSong,
        gain: state.muted ? 0 : options.gain,
      },
    });
    set({
      session: started.id,
      rate: started.rate,
      localPort: started.localPort,
      status: null,
      recentUnderruns: 0,
    });
  } catch (e) {
    set({ error: String(e) });
  } finally {
    set({ starting: false });
  }
}

export async function stopJam(): Promise<void> {
  try {
    await invoke('jam_stop');
  } catch (e) {
    set({ error: String(e) });
  }
  set({ session: null, status: null, recentUnderruns: 0 });
}

export type JamDisplay = { tone: 'idle' | 'ok' | 'warn' | 'error'; text: string };

/** What the status pill says. */
export function jamDisplay(
  jam: Pick<JamState, 'session' | 'status' | 'options' | 'recentUnderruns' | 'localPort'>,
): JamDisplay | null {
  if (jam.session == null) return null;
  const status = jam.status;
  if (status?.problem) return { tone: 'error', text: t('Jam · {problem}', { problem: status.problem }) };
  if (!status || status.received === 0) {
    return jam.options.role === 'server'
      ? {
          tone: 'idle',
          text: t('Jam · waiting for the other side (port {port})', {
            port: jam.localPort ?? jam.options.port,
          }),
        }
      : { tone: 'idle', text: t('Jam · connecting to {host} …', { host: jam.options.host }) };
  }
  if (status.peerStopped) return { tone: 'error', text: t('Jam · the other side ended') };
  if (!status.connected) return { tone: 'error', text: t('Jam · connection interrupted') };
  if (jam.recentUnderruns > 3) return { tone: 'warn', text: t('Jam · many dropouts – a larger buffer?') };
  return {
    tone: 'ok',
    text: t('Jam · connected with {peer} · {ms} ms', {
      peer: (status.peer ?? '').replace(/:\d+$/, ''),
      ms: Math.round(status.bufferedMs),
    }),
  };
}

/** Share of packets lost, in percent. */
export function lostPercent(status: JamStatus | null): number {
  if (!status) return 0;
  const total = status.received + status.lost;
  return total ? (status.lost / total) * 100 : 0;
}

/** The command a JackTrip user on the other side starts with, for these settings. */
export function jacktripCommand(options: JamOptions, rate: number | null): string {
  // They call us (-c, our port as theirs to send to: -P) or wait for us (-s, bound to -B).
  const role = options.role === 'server' ? '-c <IP>' : '-s';
  const port =
    options.port === 4464 ? '' : options.role === 'server' ? ` -P ${options.port}` : ` -B ${options.port}`;
  return `jacktrip ${role} --rtaudio -n 2 -T ${rate ?? 48000} -F ${options.frames}${options.bits !== 16 ? ` -b ${options.bits}` : ''}${port}`;
}
