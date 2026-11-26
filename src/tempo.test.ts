import { describe, expect, it } from 'vitest';
import type { Loop } from './music';
import {
  barSeconds,
  barsIn,
  defaultSongTempo,
  effectiveRhythm,
  exactBars,
  moveRange,
  normalizeSongTempo,
  snapRange,
} from './tempo';

const loop = (extra: Partial<Loop> = {}): Loop => ({ id: 'l', name: 'Riff', start: 2, end: 6, ...extra });

describe('song tempo', () => {
  it('normalizes saved values', () => {
    expect(normalizeSongTempo(undefined)).toEqual(defaultSongTempo);
    expect(normalizeSongTempo({ bpm: 99.94, beatsPerBar: 3, beatUnit: 8, snap: false })).toEqual({
      bpm: 99.9,
      beatsPerBar: 3,
      beatUnit: 8,
      snap: false,
    });
    expect(normalizeSongTempo({ bpm: 5, beatsPerBar: 0, beatUnit: 3 })).toEqual(defaultSongTempo);
  });

  it('lets a loop with its own BPM override the song tempo', () => {
    const song = { ...defaultSongTempo, bpm: 120 };
    expect(effectiveRhythm(loop(), song)).toMatchObject({ bpm: 120, beatsPerBar: 4, bars: 2, own: false });
    const own = loop({ rhythm: { bpm: 90, beatsPerBar: 3, beatUnit: 4, bars: null } });
    expect(effectiveRhythm(own, song)).toMatchObject({ bpm: 90, beatsPerBar: 3, own: true });
    // A loop without its own BPM keeps following the song, even with a stored meter.
    const meterOnly = loop({ rhythm: { bpm: null, beatsPerBar: 3, beatUnit: 4, bars: null } });
    expect(effectiveRhythm(meterOnly, song)).toMatchObject({ bpm: 120, beatsPerBar: 4, own: false });
    expect(effectiveRhythm(null, defaultSongTempo)).toMatchObject({ bpm: null, bars: null });
  });
});

describe('bar arithmetic', () => {
  it('counts quarter notes per minute', () => {
    expect(barSeconds({ bpm: 120, beatsPerBar: 4, beatUnit: 4 })).toBe(2);
    // 6/8 at 120 quarter BPM: six eighths of 0.25 s.
    expect(barSeconds({ bpm: 120, beatsPerBar: 6, beatUnit: 8 })).toBe(1.5);
    expect(barSeconds({ bpm: null, beatsPerBar: 4, beatUnit: 4 })).toBeNull();
    expect(barsIn(7.1, { bpm: 120, beatsPerBar: 4, beatUnit: 4 })).toBe(4);
    expect(barsIn(0.3, { bpm: 120, beatsPerBar: 4, beatUnit: 4 })).toBe(1);
    expect(exactBars(7.1, { bpm: 120, beatsPerBar: 4, beatUnit: 4 })).toBe(3.6);
  });
});

describe('loop ranges', () => {
  const r = { bpm: 120, beatsPerBar: 4, beatUnit: 4 };
  it('moves the whole loop and keeps it inside the recording', () => {
    expect(moveRange({ a: 2, b: 6 }, 1.25, 20)).toEqual({ a: 3.25, b: 7.25 });
    expect(moveRange({ a: 2, b: 6 }, -5, 20)).toEqual({ a: 0, b: 4 });
    expect(moveRange({ a: 2, b: 6 }, 30, 20)).toEqual({ a: 16, b: 20 });
    expect(moveRange({ a: null, b: 6 }, 1, 20)).toEqual({ a: null, b: 6 });
  });
  it('snaps the moved marker to whole bars', () => {
    expect(snapRange({ a: 2, b: 7.3 }, 'b', r, 20)).toEqual({ a: 2, b: 8 });
    expect(snapRange({ a: 2.7, b: 8 }, 'a', r, 20)).toEqual({ a: 2, b: 8 });
    expect(snapRange({ a: 2, b: 2.4 }, 'b', r, 20)).toEqual({ a: 2, b: 4 });
  });
  it('drops bars that do not fit and leaves the range alone without a tempo', () => {
    expect(snapRange({ a: 15, b: 19.9 }, 'b', r, 20)).toEqual({ a: 15, b: 19 });
    expect(snapRange({ a: 19, b: 19.5 }, 'b', r, 20)).toEqual({ a: 19, b: 19.5 });
    expect(snapRange({ a: 2, b: 7.3 }, 'b', { ...r, bpm: null }, 20)).toEqual({ a: 2, b: 7.3 });
  });
});
