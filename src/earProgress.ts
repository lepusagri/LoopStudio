/** How one gets on in both games: the tempo that follows the player, and the pieces that are learned. */
import { isClean, type Accuracy } from './soloEar';

/** Percent of the original tempo; `auto`: it follows the player. */
export type Tempo = number | 'auto';
/** The automatic tempo starts here and never gets slower. */
export const AUTO_START = 60;
const AUTO_STEP = 10;
/** Failed passes in a row until it gets slower. */
const AUTO_FAILS = 2;
/** From this tempo on a piece that is played right is learned. */
export const LEARNED_AT = 80;

/** The automatic tempo of one step; another step starts anew. */
export type Pace = { step: string; tempo: number; failed: number };
export const startPace = (step: string): Pace => ({ step, tempo: AUTO_START, failed: 0 });
/** The tempo after a pass. `reached`: it was right at the tempo one works towards. */
export function nextPace(
  pace: Pace,
  clean: boolean,
  single: boolean,
): { pace: Pace; change: 'faster' | 'slower' | 'reached' | null } {
  if (clean) {
    // A single piece only has to be learned, several go up to the original tempo.
    if (pace.tempo >= (single ? LEARNED_AT : 100)) return { pace: { ...pace, failed: 0 }, change: 'reached' };
    return { pace: { ...pace, tempo: pace.tempo + AUTO_STEP, failed: 0 }, change: 'faster' };
  }
  if (pace.failed + 1 < AUTO_FAILS) return { pace: { ...pace, failed: pace.failed + 1 }, change: null };
  const tempo = Math.max(AUTO_START, pace.tempo - AUTO_STEP);
  return { pace: { ...pace, tempo, failed: 0 }, change: tempo < pace.tempo ? 'slower' : null };
}

/** Keeps which pieces are learned; the first notes of the pieces tell how the solo is split. */
export type Progress = {
  load: (cuts: number[]) => number[];
  save: (cuts: number[], learned: number[]) => void;
};
/** The pieces `from` up to before `to` that were played right in a pass. */
export function learnedIn(
  { from, to }: { from: number; to: number },
  edge: (piece: number) => number,
  missed: (note: number) => boolean,
  /** Strokes too many; of several pieces nobody knows which one they belong to. */
  extra: number,
  accuracy: Accuracy,
): number[] {
  const right: number[] = [];
  for (let piece = from; piece < to; piece++) {
    const begin = edge(piece),
      count = edge(piece + 1) - begin;
    let gone = 0;
    for (let note = begin; note < begin + count; note++) if (missed(note)) gone++;
    if (isClean(count, gone, to - from > 1 ? 0 : extra, accuracy)) right.push(piece);
  }
  return right;
}
