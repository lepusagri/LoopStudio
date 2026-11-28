/**
 * The band session of this device, shared by the whole app: whether it is the master or follows
 * one, the clock connection, and the project a slave mirrors from the master.
 *
 * The master's interface joins its own hub like every other device. When it opens a project, the
 * app calls `shareProject`; the hub tells every slave, and each slave fetches what it lacks into
 * its band cache and opens the project through the opener the app registered.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';
import { BAND_PORT, BandClient, hubUrl, type BandMessage, type BandStats } from './bandSync';
import { parseAnchor, type Anchor } from './bandTransport';
import { t } from './i18n';

export type BandPeer = {
  id: number;
  name: string;
  address: string;
  rtt: number | null;
  spread: number | null;
  samples: number;
  seenMsAgo: number;
  projectKey: string | null;
  follow: 'loading' | 'ready' | 'error' | null;
  progress: number | null;
};
export type HostInfo = { port: number; addresses: string[]; peers: BandPeer[]; projectKey: string | null };

export type FollowState = {
  key: string;
  name: string;
  state: 'loading' | 'opening' | 'ready' | 'error';
  done: number;
  total: number;
  error: string;
};

export type BandSessionState = {
  role: 'off' | 'master' | 'slave';
  host: HostInfo | null;
  stats: BandStats | null;
  /** Slave only: the project the master shares and how far this device is with it. */
  follow: FollowState | null;
  /** Slave only: play the sound on this device too (off: muted, picture and notes only). */
  localAudio: boolean;
  error: string;
};

type ProjectOpen = {
  key: string;
  name: string;
  projectFile: string;
  files: { path: string; size: number; sha256: string }[];
};

const OFF: BandSessionState = {
  role: 'off',
  host: null,
  stats: null,
  follow: null,
  localAudio: false,
  error: '',
};
let state: BandSessionState = OFF;
const listeners = new Set<() => void>();
let client: BandClient | null = null;
let hostTimer: ReturnType<typeof setInterval> | null = null;
let opener: ((path: string) => Promise<void>) | null = null;
let followToken = 0;
/** The session this device wants to be in; kept while the connection is lost, for reconnecting. */
let wanted: { url: string; name: string; role: 'master' | 'slave' } | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
/** The master's last `project.open`, for `reload`. */
let lastProject: ProjectOpen | null = null;
/** The master's latest playback anchor (slave). Kept out of React state: it changes every 2 s. */
let anchor: Anchor | null = null;

function set(patch: Partial<BandSessionState>) {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function useBandSession(): BandSessionState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}
export function bandState(): BandSessionState {
  return state;
}
/** Current session time in ms, or null before the clock is known. */
export function bandClock(): number | null {
  return client?.sessionNow() ?? null;
}

/** Slave: the master's latest playback anchor. */
export function currentAnchor(): Anchor | null {
  return anchor;
}
/** Master: tell every slave how the song is playing. */
export function sendAnchor(next: Anchor): void {
  if (state.role === 'master') client?.send({ type: 'anchor', v: 1, ...next });
}
export function setLocalAudio(on: boolean): void {
  set({ localAudio: on });
}

/** The app opens followed projects through this, like a project chosen by hand. */
export function setProjectOpener(open: ((path: string) => Promise<void>) | null): void {
  opener = open;
}

function stopRetrying() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retries = 0;
}

/** After a lost connection: try again after 1, 2, 4, 8, then every 10 seconds. */
function scheduleReconnect() {
  if (retryTimer || !wanted) return;
  const delay = Math.min(10_000, 1000 * 2 ** retries);
  retries++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (wanted) connect(wanted.url, wanted.name, wanted.role, true);
  }, delay);
}

/** `resume`: reconnecting after a loss; the followed song and the sound setting stay. */
function connect(url: string, name: string, role: 'master' | 'slave', resume = false) {
  client?.close();
  wanted = { url, name, role };
  const next = new BandClient(url, name.trim() || t('unnamed'), (stats) => {
    if (client !== next) return;
    if (stats.state === 'connected') retries = 0;
    set({ stats });
  });
  next.onClosed = () => {
    if (client === next && wanted) scheduleReconnect();
  };
  next.onMessage = (message) => {
    if (client !== next || state.role !== 'slave') return;
    if (message.type === 'project.open') {
      anchor = null;
      lastProject = message as BandMessage & ProjectOpen;
      void follow(next, lastProject);
    } else if (message.type === 'reload') {
      if (lastProject) void follow(next, lastProject, true);
    } else if (message.type === 'kicked') {
      leaveSession();
      set({ error: t('The master has removed this device from the band session.') });
    } else if (message.type === 'anchor') {
      const parsed = parseAnchor(message);
      if (parsed && (anchor?.seq === undefined || parsed.seq === undefined || parsed.seq > anchor.seq))
        anchor = parsed;
    }
  };
  anchor = null;
  client = next;
  set(
    resume
      ? { role, stats: null, error: '' }
      : { role, stats: null, follow: null, localAudio: false, error: '' },
  );
  next.connect();
}

function pollHost(on: boolean) {
  if (hostTimer) clearInterval(hostTimer);
  hostTimer = null;
  if (!on) return;
  hostTimer = setInterval(() => {
    invoke<HostInfo | null>('band_host_status')
      .then((host) => host && state.role === 'master' && set({ host }))
      .catch(() => {});
  }, 1000);
}

/** Android: the bridge the app's main activity adds to the web view (absent elsewhere). */
type AndroidBridge = { hasLocalNetwork(): boolean; requestLocalNetwork(): void };
function androidBridge(): AndroidBridge | undefined {
  return (globalThis as { LoopStudioAndroid?: AndroidBridge }).LoopStudioAndroid;
}

/**
 * Android 17 blocks connections into the local network until the app may use it ("Nearby
 * devices"). Asks for the permission if needed and waits up to 30 s for the answer.
 */
export async function ensureLocalNetwork(): Promise<boolean> {
  const bridge = androidBridge();
  if (!bridge || bridge.hasLocalNetwork()) return true;
  bridge.requestLocalNetwork();
  for (let waited = 0; waited < 30_000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (bridge.hasLocalNetwork()) return true;
  }
  set({
    error: t(
      'The band session needs access to the local network. Please allow "Nearby devices" for LoopStudio in the Android settings (Apps → LoopStudio → Permissions).',
    ),
  });
  return false;
}

export async function startMaster(name: string): Promise<void> {
  if (!(await ensureLocalNetwork())) return;
  try {
    const host = await invoke<HostInfo>('band_host_start', { port: BAND_PORT });
    connect(`ws://127.0.0.1:${host.port}/session`, name, 'master');
    set({ host });
    pollHost(true);
  } catch (e) {
    set({ error: String(e) });
  }
}

export async function stopMaster(): Promise<void> {
  wanted = null;
  stopRetrying();
  pollHost(false);
  client?.close();
  client = null;
  try {
    await invoke('band_host_stop');
  } catch (e) {
    set({ ...OFF, error: String(e) });
    return;
  }
  set(OFF);
}

/** Joins a master by address; returns false when the address is not usable. */
export async function joinMaster(address: string, name: string): Promise<boolean> {
  const url = hubUrl(address);
  if (!url) {
    set({ error: t('Enter a valid address.') });
    return false;
  }
  if (!(await ensureLocalNetwork())) return false;
  connect(url, name, 'slave');
  return true;
}

export function leaveSession(): void {
  wanted = null;
  lastProject = null;
  stopRetrying();
  followToken++;
  client?.close();
  client = null;
  set(OFF);
}

/** After the app (re)starts or the settings reopen: show a hub that is still running. */
export async function resumeMaster(name: string): Promise<void> {
  if (!isTauri() || state.role !== 'off') return;
  try {
    const host = await invoke<HostInfo | null>('band_host_status');
    if (!host || state.role !== 'off') return;
    connect(`ws://127.0.0.1:${host.port}/session`, name, 'master');
    set({ host });
    pollHost(true);
  } catch {
    // No hub: nothing to resume.
  }
}

/** Master: share the project that has just been opened with every device in the session. */
export async function shareProject(path: string): Promise<void> {
  if (state.role !== 'master') return;
  try {
    await invoke('band_share_project', { path });
    set({ error: '' });
  } catch (e) {
    set({ error: t('The project could not be shared: {reason}', { reason: String(e) }) });
  }
}

function report(current: BandClient, follow: FollowState) {
  current.setReport({
    projectKey: follow.key,
    follow: follow.state === 'opening' ? 'loading' : follow.state,
    progress: follow.total ? follow.done / follow.total : null,
  });
}

/** Master: ask one device to check and reopen the song, or remove it from the session. */
export async function commandPeer(id: number, action: 'reload' | 'kick'): Promise<void> {
  try {
    await invoke('band_peer_command', { id, action });
  } catch (e) {
    set({ error: String(e) });
  }
}

/** `force` (the master's reload): check every file again and reopen even the song already open. */
async function follow(current: BandClient, message: ProjectOpen, force = false) {
  // After reconnecting, the master sends its song again; one that is open stays as it is.
  if (!force && state.follow?.key === message.key && state.follow.state === 'ready') {
    report(current, state.follow);
    return;
  }
  const token = ++followToken;
  const update = (patch: Partial<FollowState>) => {
    if (token !== followToken || client !== current) return;
    const next = { ...(state.follow as FollowState), ...patch };
    set({ follow: next });
    report(current, next);
  };
  set({ follow: null });
  update({ key: message.key, name: message.name, state: 'loading', done: 0, total: 0, error: '' });
  const unlisten = await listen<{ key: string; done: number; total: number }>(
    'band-fetch-progress',
    (event) => {
      if (event.payload.key === message.key) update({ done: event.payload.done, total: event.payload.total });
    },
  );
  try {
    const path = await invoke<string>('band_fetch_project', {
      base: current.httpBase(),
      key: message.key,
      projectFile: message.projectFile,
      files: message.files,
      force,
    });
    if (token !== followToken) return;
    update({ state: 'opening' });
    if (opener) await opener(path);
    update({ state: 'ready' });
  } catch (e) {
    update({ state: 'error', error: String(e) });
  } finally {
    unlisten();
  }
}
