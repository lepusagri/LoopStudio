import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { iosApp } from './platform';

// Keeps the screen on while someone practises: hands on the guitar, nobody touches the phone.
// Two ways, as far as the device offers them: the browser's Screen Wake Lock (desktop web views,
// browsers, newer iOS web views) and, in the iOS app, the system's idle timer. The Android web
// view has no wake lock, so there nothing changes yet.

type Sentinel = { released?: boolean; release: () => Promise<void> };
type WakeLockApi = { request: (type: 'screen') => Promise<Sentinel> };

/** How long the screen stays on after the playback stopped: time to try a passage on the guitar. */
export const AWAKE_AFTER_PAUSE_MS = 10 * 60 * 1000;

let holders = 0;
let sentinel: Sentinel | null = null;
let requesting = false;
let listening = false;

function wakeLock(): WakeLockApi | undefined {
  return typeof navigator === 'undefined'
    ? undefined
    : (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
}

function requestLock() {
  const api = wakeLock();
  if (sentinel?.released) sentinel = null;
  if (!api || sentinel || requesting || holders === 0 || document.visibilityState !== 'visible') return;
  requesting = true;
  api
    .request('screen')
    .then((granted) => {
      requesting = false;
      if (holders === 0) void granted.release().catch(() => {});
      else sentinel = granted;
    })
    .catch(() => {
      requesting = false;
    });
}

function releaseLock() {
  const held = sentinel;
  sentinel = null;
  void held?.release().catch(() => {});
}

/** The system lets go of a wake lock when the app is hidden; take it again on return. */
function onVisibility() {
  if (document.visibilityState === 'visible') requestLock();
}

function setIdleTimer(on: boolean) {
  if (iosApp && isTauri()) void invoke('keep_screen_awake', { on }).catch(() => {});
}

/** Keeps the screen on until the returned function is called. Holds from several places add up. */
export function holdScreenAwake(): () => void {
  if (!listening && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
    listening = true;
  }
  holders += 1;
  if (holders === 1) setIdleTimer(true);
  requestLock();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    holders -= 1;
    if (holders > 0) return;
    releaseLock();
    setIdleTimer(false);
  };
}

/** Keeps the screen on while `active` is true. */
export function useKeepAwake(active: boolean) {
  useEffect(() => (active ? holdScreenAwake() : undefined), [active]);
}

/**
 * Keeps the screen on while the song plays and for a while after it stopped, so a passage can be
 * tried on the instrument without the screen locking; then the device may sleep again.
 */
export function useAwakeAroundPlayback(playing: boolean) {
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (playing) {
      setLingering(true);
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), AWAKE_AFTER_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [playing]);
  useKeepAwake(playing || lingering);
}
