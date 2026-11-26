import type { Loop, LoopRhythm } from './music';
import type { Range } from './timelineRange';

/** Tempo of the whole recording at original speed; loops follow it unless they set their own BPM. */
export type SongTempo = {
  bpm: number | null;
  beatsPerBar: number;
  beatUnit: number;
  /** Snap the loop length to whole bars once the tempo is known. */
  snap: boolean;
};
export const defaultSongTempo: SongTempo = { bpm: null, beatsPerBar: 4, beatUnit: 4, snap: true };

export const MIN_BPM = 20,
  MAX_BPM = 400;
export const validBpm = (bpm: number | null | undefined): bpm is number =>
  typeof bpm === 'number' && Number.isFinite(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM;

export function normalizeSongTempo(value: unknown): SongTempo {
  const v = (value ?? {}) as Partial<SongTempo>;
  const beatsPerBar =
    Number.isInteger(v.beatsPerBar) && v.beatsPerBar! >= 1 && v.beatsPerBar! <= 32 ? v.beatsPerBar! : 4;
  const beatUnit = [1, 2, 4, 8, 16, 32].includes(v.beatUnit as number) ? v.beatUnit! : 4;
  return {
    bpm: validBpm(v.bpm) ? Math.round(v.bpm * 10) / 10 : null,
    beatsPerBar,
    beatUnit,
    snap: v.snap !== false,
  };
}

/** The rhythm that applies to a loop: its own BPM and meter if set, otherwise the song tempo. */
export type EffectiveRhythm = LoopRhythm & { own: boolean };
export function effectiveRhythm(loop: Loop | null, song: SongTempo): EffectiveRhythm {
  if (loop?.rhythm && validBpm(loop.rhythm.bpm)) return { ...loop.rhythm, own: true };
  const rhythm: LoopRhythm = {
    bpm: song.bpm,
    beatsPerBar: song.beatsPerBar,
    beatUnit: song.beatUnit,
    bars: null,
    firstBeat: loop?.rhythm?.firstBeat,
  };
  return { ...rhythm, bars: loop ? barsIn(loop.end - loop.start, rhythm) : null, own: false };
}

/** Seconds per beat of the meter at original speed (BPM counts quarter notes). */
export function beatSeconds(rhythm: Pick<LoopRhythm, 'bpm' | 'beatUnit'>): number | null {
  return validBpm(rhythm.bpm) ? 240 / (rhythm.bpm * rhythm.beatUnit) : null;
}
export function barSeconds(rhythm: Pick<LoopRhythm, 'bpm' | 'beatUnit' | 'beatsPerBar'>): number | null {
  const beat = beatSeconds(rhythm);
  return beat === null ? null : beat * rhythm.beatsPerBar;
}
/** Whole bars closest to a length, at least one; null without a tempo. */
export function barsIn(
  length: number,
  rhythm: Pick<LoopRhythm, 'bpm' | 'beatUnit' | 'beatsPerBar'>,
): number | null {
  const bar = barSeconds(rhythm);
  if (bar === null || !Number.isFinite(length) || length <= 0) return null;
  return Math.max(1, Math.round(length / bar));
}
/** Length in bars with one decimal, for display (e.g. 3.9 when the loop is not on the grid). */
export function exactBars(
  length: number,
  rhythm: Pick<LoopRhythm, 'bpm' | 'beatUnit' | 'beatsPerBar'>,
): number | null {
  const bar = barSeconds(rhythm);
  return bar === null || length <= 0 ? null : Math.round((length / bar) * 10) / 10;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Moves the whole loop, keeping its length, within the recording. */
export function moveRange(range: Range, delta: number, duration: number): Range {
  if (range.a === null || range.b === null || !Number.isFinite(delta)) return range;
  const length = range.b - range.a;
  const a = Math.max(0, Math.min(duration - length, range.a + delta));
  return { a: round(a), b: round(a + length) };
}

/**
 * Snaps the loop length to whole bars after one marker moved; the other marker stays put.
 * Without a tempo, or if no whole bar fits, the range is returned unchanged.
 */
export function snapRange(
  range: Range,
  moved: 'a' | 'b',
  rhythm: Pick<LoopRhythm, 'bpm' | 'beatUnit' | 'beatsPerBar'>,
  duration: number,
): Range {
  const bar = barSeconds(rhythm);
  if (bar === null || range.a === null || range.b === null) return range;
  let bars = Math.max(1, Math.round((range.b - range.a) / bar));
  const room = moved === 'b' ? duration - range.a : range.b;
  while (bars > 1 && bars * bar > room + 1e-6) bars--;
  if (bars * bar > room + 1e-6) return range;
  return moved === 'b'
    ? { a: range.a, b: round(range.a + bars * bar) }
    : { a: round(range.b - bars * bar), b: range.b };
}
