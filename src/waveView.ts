import type { LoopRhythm } from './music';
import { barSeconds, beatSeconds } from './tempo';

/** The visible part of the recording in seconds. */
export type View = { start: number; end: number };

/** Shortest visible span; finer zoom does not show more detail than the peaks have. */
export const MIN_SPAN = 0.5;

export function fullView(duration: number): View {
  return { start: 0, end: Math.max(0, duration) };
}

/** Keeps a view inside the recording and at least MIN_SPAN long (or the whole recording). */
export function clampView(view: View, duration: number): View {
  if (!(duration > 0)) return { start: 0, end: 0 };
  const span = Math.min(duration, Math.max(Math.min(MIN_SPAN, duration), view.end - view.start));
  const start = Math.max(0, Math.min(duration - span, view.start));
  return { start, end: start + span };
}

export const isZoomed = (view: View, duration: number) =>
  duration > 0 && view.end - view.start < duration - 1e-6;

/** Zooms by a factor (> 1 zooms in) around an anchor time that stays at its place on screen. */
export function zoomView(view: View, factor: number, anchor: number, duration: number): View {
  const span = view.end - view.start;
  if (!(span > 0) || !(factor > 0)) return clampView(view, duration);
  const next = span / factor;
  const ratio = Math.min(1, Math.max(0, (anchor - view.start) / span));
  return clampView({ start: anchor - ratio * next, end: anchor - ratio * next + next }, duration);
}

export function panView(view: View, delta: number, duration: number): View {
  return clampView({ start: view.start + delta, end: view.end + delta }, duration);
}

/** Centers the view on a time, keeping its span. */
export function centerView(view: View, time: number, duration: number): View {
  const span = view.end - view.start;
  return clampView({ start: time - span / 2, end: time + span / 2 }, duration);
}

/** Quick zoom on a loop: one bar before A and after B with a known tempo, else 15 % margin. */
export function loopView(
  a: number,
  b: number,
  rhythm: Pick<LoopRhythm, 'bpm' | 'beatsPerBar' | 'beatUnit'> | null,
  duration: number,
): View {
  const bar = rhythm ? barSeconds(rhythm) : null;
  const margin = bar ?? Math.max(0.25, (b - a) * 0.15);
  return clampView({ start: Math.max(0, a - margin), end: Math.min(duration, b + margin) }, duration);
}

/** Keeps the playhead in view by turning the page when it leaves the visible part. */
export function followView(view: View, time: number, duration: number): View {
  if (time >= view.start && time <= view.end) return view;
  const span = view.end - view.start;
  return clampView({ start: time - span * 0.1, end: time - span * 0.1 + span }, duration);
}

/** Highest peak per column for the visible part. */
export function visiblePeaks(peaks: number[], duration: number, view: View, columns: number): number[] {
  if (!peaks.length || !(duration > 0) || columns < 1) return [];
  const perSecond = peaks.length / duration;
  const result = Array<number>(columns).fill(0);
  const span = view.end - view.start;
  for (let c = 0; c < columns; c++) {
    const from = Math.floor((view.start + (c / columns) * span) * perSecond);
    const to = Math.max(from + 1, Math.ceil((view.start + ((c + 1) / columns) * span) * perSecond));
    let peak = 0;
    for (let i = Math.max(0, from); i < Math.min(peaks.length, to); i++) peak = Math.max(peak, peaks[i]);
    result[c] = peak;
  }
  return result;
}

/** `bar` counts bars from A (A starts bar 1; bars before A are 0, -1, …). */
export type GridLine = { time: number; kind: 'bar' | 'beat' | 'sub'; inside: boolean; bar: number };

/**
 * Bar, beat and half-beat lines anchored at A across the visible part. Finer lines only appear
 * when they are at least `minPixels` apart.
 */
export function gridLines(
  a: number,
  b: number,
  rhythm: Pick<LoopRhythm, 'bpm' | 'beatsPerBar' | 'beatUnit'>,
  view: View,
  width: number,
  minPixels = 7,
): GridLine[] {
  const bar = barSeconds(rhythm),
    beat = beatSeconds(rhythm);
  const span = view.end - view.start;
  if (bar === null || beat === null || !(span > 0) || !(width > 0)) return [];
  const pixels = (seconds: number) => (seconds / span) * width;
  const step = pixels(beat / 2) >= minPixels * 2 ? beat / 2 : pixels(beat) >= minPixels ? beat : bar;
  if (pixels(step) < minPixels) return [];
  const perBeat = Math.round(beat / step) || 1;
  const perBar = Math.round(bar / step);
  const first = Math.ceil((view.start - a) / step - 1e-9);
  const lines: GridLine[] = [];
  for (let i = first; a + i * step <= view.end + 1e-9 && lines.length < 2000; i++) {
    const time = a + i * step;
    if (time < 0) continue;
    const kind =
      ((i % perBar) + perBar) % perBar === 0
        ? 'bar'
        : ((i % perBeat) + perBeat) % perBeat === 0
          ? 'beat'
          : 'sub';
    lines.push({
      time,
      kind,
      inside: time > a + 1e-6 && time < b - 1e-6,
      bar: Math.floor((time - a) / bar + 1e-6) + 1,
    });
  }
  return lines;
}
