/** What was heard in one pass, to be shown over what was wanted. Times are score seconds. */
import { noteName } from './music';
import { voicesOf, type EarNote, type Voice } from './soloEar';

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
export function wantedPitch({ midi, glide }: Pick<Voice, 'midi' | 'glide'>, part: number): number {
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

/** What is drawn: a pass between two score times, and the time it is at while it runs. */
export type SignalFrame = {
  take: Take;
  from: number;
  to: number;
  now: number | null;
  /** The notes are played to the learner: nothing can be hit or missed. */
  listening?: boolean;
};

/** Pitches shown while searching: those of the piece, and some room for wrong tries. */
export function searchRange(notes: EarNote[]): { low: number; high: number } {
  const { low, high } = pitchRange(newTake(notes));
  return { low: low - 1, high: high + 1 };
}
/** How long each note is drawn while searching: by its length, but never tiny or endless (0.5…1). */
export function courseLengths(notes: EarNote[]): number[] {
  const longest = Math.max(...notes.map((note) => note.duration));
  return notes.map((note) => 0.5 + 0.5 * (note.duration / longest || 0));
}
/** Listening to the piece: which note it is at, and how far (0…1) on the way to the next one. */
export function courseAt(notes: EarNote[], time: number): { note: number; way: number } {
  let note = 0;
  while (note + 1 < notes.length && notes[note + 1].time <= time) note++;
  const { time: start, duration } = notes[note];
  const end = notes[note + 1]?.time ?? start + duration;
  return { note, way: Math.max(0, Math.min(1, (time - start) / (end - start || 1))) };
}
/** How far a pitch is from a note, anywhere along its bend (semitones, + is too high). */
export function offBy(note: EarNote, midi: number): number {
  const ways = [0, ...(note.glide ?? []).map((point) => point[1])];
  const low = note.midi + Math.min(...ways),
    high = note.midi + Math.max(...ways);
  return midi < low ? midi - low : midi > high ? midi - high : 0;
}
/** The pitch sounding right now while searching. */
export function soundingPitch({ pitch, speed }: Take, clock: number): number | null {
  const last = pitch[pitch.length - 1];
  return last && clock - last[0] < 0.12 * speed ? last[1] : null;
}
/** As near as this, the ring takes the played pitch for its own (semitones). */
export const IN_RING = 0.6;

/** Lowest and highest pitch shown: that of the notes with their bends, else what was heard. */
export function pitchRange({ notes, pitch }: Take): { low: number; high: number } {
  const all = notes.length
    ? notes
        .flatMap(voicesOf)
        .flatMap((note) => [note.midi, ...(note.glide ?? []).map((point) => note.midi + point[1])])
    : pitch.map((item) => item[1]);
  const low = all.reduce((least, midi) => Math.min(least, midi), all.length ? Infinity : 55),
    high = all.reduce((most, midi) => Math.max(most, midi), all.length ? -Infinity : 67);
  return { low: low - 1.5, high: high + 1.5 };
}
/** Where a pitch heard at `time` is drawn: in the octave of the note wanted there. Null: that note. */
export function pitchAt({ notes }: Take, time: number, midi: number | null): number {
  // The last one that has begun; they are in order, and a whole song has many.
  let low = 0,
    high = notes.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (notes[mid].time <= time + 0.05) low = mid + 1;
    else high = mid;
  }
  const near = notes[Math.max(0, low - 1)];
  if (!near) return midi ?? 60;
  const wanted = wantedPitch(near, Math.min(1, Math.max(0, (time - near.time) / near.duration)));
  return midi === null ? wanted : nearOctave(midi, wanted);
}
export const loudestOf = (take: Take) =>
  take.levels.reduce((most, item) => Math.max(most, item[1]), -Infinity);
/** The level shown reaches from a little over the loudest moment 45 dB down. */
export function levelScale(take: Take): { top: number; range: number } {
  const loudest = loudestOf(take);
  return { top: Math.max(-56, Math.min(-8, (loudest > -65 ? loudest : -20) + 4)), range: 45 };
}
/** How far off a stroke was (ms, + is late), or which other note it was. */
export function labelOfStroke(take: Take, { time, midi, kind, note }: Take['strokes'][number]): string {
  if (kind === 'hit' || kind === 'off') {
    const late = Math.round(((time - take.notes[note].time) / take.speed) * 100) * 10;
    return `${late > 0 ? '+' : late < 0 ? '−' : ''}${Math.abs(late)}`;
  }
  return midi === null ? '×' : noteName(midi);
}
/** The note to play next at `time`: the first one not played yet, and with the music even if one was missed. */
export function nextNote({ notes, strokes }: Pick<Take, 'notes' | 'strokes'>, time: number): number {
  return notes.findIndex((note, i) => {
    const after = notes[i + 1]?.time ?? note.time + note.duration;
    return (
      time < note.time + (after - note.time) * 0.5 &&
      !strokes.some((stroke) => stroke.note === i && stroke.kind === 'hit')
    );
  });
}
