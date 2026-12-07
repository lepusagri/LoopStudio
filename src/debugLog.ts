import { invoke } from '@tauri-apps/api/core';
import { iosApp } from './platform';

/**
 * Playback log for finding problems on the iPhone, where there is no console: lines go to
 * Documents/LoopStudio-debug.txt (Files app). Off everywhere else.
 */
export const debugLogEnabled = iosApp;

const pending: string[] = [];
let timer = 0;

function flush() {
  timer = 0;
  const lines = pending.splice(0);
  if (lines.length) void invoke('debug_log', { lines }).catch(() => undefined);
}

function round(value: unknown): unknown {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1000) / 1000 : value;
}

/** One line: wall clock, event and its facts. Written in batches about twice a second. */
export function debugLog(event: string, data?: Record<string, unknown>): void {
  if (!debugLogEnabled) return;
  const facts = data
    ? ' ' +
      Object.entries(data)
        .map(([key, value]) => `${key}=${JSON.stringify(round(value))}`)
        .join(' ')
    : '';
  pending.push(`${new Date().toISOString().slice(11, 23)} ${event}${facts}`);
  if (!timer) timer = window.setTimeout(flush, 500);
}

/** The element's state in a few fields. */
export function mediaState(element: HTMLMediaElement | null): Record<string, unknown> {
  if (!element) return { element: null };
  return {
    t: element.currentTime,
    paused: element.paused,
    seeking: element.seeking,
    ready: element.readyState,
    net: element.networkState,
    dur: element.duration,
    muted: element.muted,
  };
}

const MEDIA_EVENTS = [
  'loadstart',
  'loadedmetadata',
  'durationchange',
  'loadeddata',
  'canplay',
  'canplaythrough',
  'play',
  'playing',
  'pause',
  'waiting',
  'stalled',
  'suspend',
  'seeking',
  'seeked',
  'ended',
  'error',
  'emptied',
  'abort',
  'ratechange',
] as const;

/** Logs the element's events; returns a function that stops. */
export function watchMediaElement(element: HTMLMediaElement): () => void {
  if (!debugLogEnabled) return () => undefined;
  debugLog('element attached', { tag: element.tagName, src: element.currentSrc.slice(-60) });
  const listener = (event: Event) => {
    const extra: Record<string, unknown> =
      event.type === 'error' ? { code: element.error?.code, message: element.error?.message } : {};
    debugLog(`media ${event.type}`, { ...mediaState(element), ...extra });
  };
  for (const type of MEDIA_EVENTS) element.addEventListener(type, listener);
  return () => {
    for (const type of MEDIA_EVENTS) element.removeEventListener(type, listener);
  };
}

if (debugLogEnabled && typeof window !== 'undefined') {
  debugLog('app start', { agent: navigator.userAgent });
  window.addEventListener('error', (event) => debugLog('js error', { message: event.message }));
  window.addEventListener('unhandledrejection', (event) =>
    debugLog('unhandled rejection', { reason: String(event.reason) }),
  );
}
