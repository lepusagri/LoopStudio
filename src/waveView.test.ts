import { describe, expect, it } from 'vitest';
import {
  centerView,
  clampView,
  followView,
  gridLines,
  isZoomed,
  loopView,
  panView,
  visiblePeaks,
  zoomView,
} from './waveView';

const r = { bpm: 120, beatsPerBar: 4, beatUnit: 4 };

describe('waveform view', () => {
  it('stays inside the recording', () => {
    expect(clampView({ start: -2, end: 3 }, 20)).toEqual({ start: 0, end: 5 });
    expect(clampView({ start: 18, end: 25 }, 20)).toEqual({ start: 13, end: 20 });
    expect(clampView({ start: 5, end: 5.1 }, 20)).toEqual({ start: 5, end: 5.5 });
    expect(isZoomed({ start: 0, end: 20 }, 20)).toBe(false);
    expect(isZoomed({ start: 0, end: 10 }, 20)).toBe(true);
  });
  it('zooms around the anchor and pans', () => {
    expect(zoomView({ start: 0, end: 20 }, 2, 10, 20)).toEqual({ start: 5, end: 15 });
    expect(zoomView({ start: 0, end: 20 }, 2, 0, 20)).toEqual({ start: 0, end: 10 });
    expect(zoomView({ start: 5, end: 15 }, 0.5, 10, 20)).toEqual({ start: 0, end: 20 });
    expect(panView({ start: 5, end: 15 }, 8, 20)).toEqual({ start: 10, end: 20 });
    expect(centerView({ start: 0, end: 4 }, 10, 20)).toEqual({ start: 8, end: 12 });
  });
  it('quick zooms on a loop with one bar around it', () => {
    expect(loopView(4, 8, r, 20)).toEqual({ start: 2, end: 10 });
    expect(loopView(1, 8, r, 20)).toEqual({ start: 0, end: 10 });
    // Without a tempo: 15 % margin.
    const free = loopView(4, 8, null, 20);
    expect(free.start).toBeCloseTo(3.4);
    expect(free.end).toBeCloseTo(8.6);
  });
  it('turns the page when the playhead leaves the view', () => {
    expect(followView({ start: 0, end: 4 }, 3, 20)).toEqual({ start: 0, end: 4 });
    expect(followView({ start: 0, end: 4 }, 6, 20)).toEqual({ start: 5.6, end: 9.6 });
  });
});

describe('visiblePeaks', () => {
  it('takes the highest peak per column', () => {
    const peaks = [0.1, 0.9, 0.2, 0.3, 0.5, 0.4, 0, 1];
    expect(visiblePeaks(peaks, 8, { start: 0, end: 8 }, 4)).toEqual([0.9, 0.3, 0.5, 1]);
    expect(visiblePeaks(peaks, 8, { start: 2, end: 4 }, 2)).toEqual([0.2, 0.3]);
  });
});

describe('gridLines', () => {
  it('shows bars only when zoomed out and beats and half beats when zoomed in', () => {
    // 20 s on 100 px: a bar (2 s) is 10 px, a beat 2.5 px.
    const coarse = gridLines(4, 8, r, { start: 0, end: 20 }, 100);
    expect(coarse.every((l) => l.kind === 'bar')).toBe(true);
    expect(coarse.map((l) => l.time)).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
    expect(coarse.filter((l) => l.inside).map((l) => l.time)).toEqual([6]);
    expect(coarse.find((l) => l.time === 4)?.bar).toBe(1);
    expect(coarse.find((l) => l.time === 6)?.bar).toBe(2);
    expect(coarse.find((l) => l.time === 2)?.bar).toBe(0);
    // 2 s on 400 px: a beat is 100 px, so half beats appear.
    const fine = gridLines(4, 8, r, { start: 3, end: 5 }, 400);
    expect(fine.map((l) => [l.time, l.kind])).toEqual([
      [3, 'beat'],
      [3.25, 'sub'],
      [3.5, 'beat'],
      [3.75, 'sub'],
      [4, 'bar'],
      [4.25, 'sub'],
      [4.5, 'beat'],
      [4.75, 'sub'],
      [5, 'beat'],
    ]);
  });
});
