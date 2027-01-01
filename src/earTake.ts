/** What was heard in one pass, to be shown over what was wanted. Times are score seconds. */
import type { EarNote } from './soloEar';

export type StrokeKind = 'hit' | 'off' | 'wrong' | 'extra' | 'heard';
export type Take = {
  /** Nothing is wanted while searching: there the last seconds are kept, in seconds of the clock. */
  notes: EarNote[];
  number: number;
  /** Score seconds per second as heard. */
  speed: number;
  /** How far off a stroke may be (s as heard). */
  window: number;
  /** And how much of the way to the next note. */
  share?: number;
  /** Level every few milliseconds: [time, dBFS]. */
  levels: [number, number][];
  /** [time, MIDI pitch]. */
  pitch: [number, number][];
  strokes: { time: number; midi: number | null; kind: StrokeKind; note: number }[];
};

export const newTake = (notes: EarNote[], number = 0, speed = 1, window = 0, share?: number): Take => ({
  notes,
  number,
  speed,
  window,
  share,
  levels: [],
  pitch: [],
  strokes: [],
});

/** Seconds between two levels of the engine. */
const STEP = 0.003;
/** The pitch belongs to the middle of the frame it was found in (s). */
const BEHIND = 0.025;
/** Adds what the engine heard up to score time `time`. */
export function addReading(take: Take, time: number, midi: number | null, levels: number[]) {
  levels.forEach((level, i) => take.levels.push([time - (levels.length - 1 - i) * STEP * take.speed, level]));
  if (midi !== null) take.pitch.push([time - BEHIND * take.speed, midi]);
}
/** Forgets what was before `time`. */
export function forget(take: Take, time: number) {
  take.levels = take.levels.filter((item) => item[0] >= time);
  take.pitch = take.pitch.filter((item) => item[0] >= time);
  take.strokes = take.strokes.filter((item) => item.time >= time);
}

/** Whether there is something to look at: also a pass in which no stroke was found. */
export const isHeard = ({ notes, strokes, levels }: Take) =>
  strokes.length > 0 || (levels.length > 0 && levels[levels.length - 1][0] > notes[0].time);

/** Pitch of a note at `part` (0…1) of its length, with its bend or slide. */
export function wantedPitch({ midi, glide }: EarNote, part: number): number {
  if (!glide?.length) return midi;
  const next = glide.findIndex((point) => point[0] >= part);
  if (next < 0) return midi + glide[glide.length - 1][1];
  if (next === 0) return midi + glide[0][1];
  const [from, low] = glide[next - 1],
    [to, high] = glide[next];
  return midi + low + ((high - low) * (part - from)) / (to - from || 1);
}
/** A plucked string fades by about this much a second (dB). */
const FADE = 14;
/** The level a string struck right on time would have: from `peak` at the start, fading. */
export function wantedLevels(take: Take, peak: number): [number, number][] {
  return take.notes.flatMap((note, i): [number, number][] => {
    const next = take.notes[i + 1]?.time ?? Infinity;
    const end = Math.min(next, note.time + note.duration);
    const last = peak - ((end - note.time) / take.speed) * FADE;
    return [
      [note.time, -Infinity],
      [note.time, peak],
      [end, last],
      [end, -Infinity],
    ];
  });
}
/** The octave does not matter in time: `midi` as near to `wanted` as octaves allow. */
export const nearOctave = (midi: number, wanted: number) => midi - 12 * Math.round((midi - wanted) / 12);
