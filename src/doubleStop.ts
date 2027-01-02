/**
 * Two strings struck together have no one pitch, but the game knows which ones it waits for: it
 * looks whether each of them shows by partials of its own in the spectrum (`partials.rs`).
 */
import { frequencyOf } from './tuner';

/** One string that is waited for: its pitch, and how far it is to be bent. */
export type Wanted = { midi: number; bend?: number };
export type Chord = Wanted[];
export type ChordHeard = {
  /** Which strings are heard. */
  heard: boolean[];
  /** How far the bend has got: 0 unbent, 1 all the way. */
  bent: number;
  /** How clearly the faintest string is heard. */
  clear: number;
};

/** A string is there when its own partials reach this share of the loudest. */
const ENOUGH = 0.08;
/** A partial lies no further off than this (cents, and Hz for the high ones). */
const CENTS = 50;
const HZ = 22;
/** Partials of two strings closer than this cannot be told apart. */
const APART = 20;

/** How clearly a string is heard; null when it has no partial of its own (octaves, unisons). */
function clarity(peaks: [number, number][], hz: number, others: number[]): number | null {
  const own: number[] = [];
  for (let k = 1; k <= 8 && hz * k < 2600 && own.length < 4; k++) {
    const at = hz * k;
    const shared = others.some(
      (other) => Math.abs(at - Math.max(1, Math.round(at / other)) * other) < Math.max(APART, at * 0.022),
    );
    if (shared) continue;
    let best = 0;
    for (const [peak, share] of peaks) {
      const cents = Math.abs(1200 * Math.log2(peak / at));
      // The nearer, the better: that is how a bend is followed.
      if (cents < CENTS && Math.abs(peak - at) < HZ) best = Math.max(best, share * (1.2 - cents / CENTS));
    }
    own.push(Math.min(1, best));
  }
  if (!own.length) return null;
  const [most, next = 0] = own.sort((a, b) => b - a);
  return most + next;
}

/** Whether the neighbouring frets explain the sound better: then something else was played. */
export function otherFrets(peaks: [number, number][], chord: Chord, bent: number, reference = 440) {
  const sum = (moves: number[]) => {
    const hz = chord.map(({ midi, bend = 0 }, i) => frequencyOf(midi + bend * bent + moves[i], reference));
    return hz.reduce((all, own, i) => {
      const value = clarity(
        peaks,
        own,
        hz.filter((_, k) => k !== i),
      );
      return all + Math.sqrt(value ?? 0);
    }, 0);
  };
  const here = sum(chord.map(() => 0));
  return [-1, 1].some(
    (by) =>
      sum(chord.map(() => by)) > here * 1.25 ||
      chord.some((_, i) => sum(chord.map((_, k) => (k === i ? by : 0))) > here * 1.25),
  );
}

/** How well a mixture of notes (from C to B) fits some of them: 1 when it has just these, alike. */
function likeness(mixture: number[], names: number[]) {
  const all = Math.hypot(...mixture) || 1;
  return names.reduce((sum, name) => sum + mixture[name], 0) / all / Math.sqrt(names.length);
}
/**
 * How well a mixture fits a whole chord, 0 when it is another one. It is not told whether every
 * string was struck, nor in which octave.
 */
export function soundsLike(mixture: number[], chord: Chord): number {
  const names = [...new Set(chord.map(({ midi }) => ((midi % 12) + 12) % 12))];
  // A note alone, in octaves: that is for the pitch to tell.
  if (names.length < 2) return 0;
  const here = likeness(mixture, names);
  if (here < 0.66) return 0;
  const weakest = Math.min(...names.map((name) => mixture[name]));
  if (weakest < (chord.length > 2 ? 0.2 : 0.25)) return 0;
  // Overtones of two strings may be loud; of more, each string weighs less.
  const most = chord.length > 2 ? 0.5 : 0.75;
  if (mixture.some((share, name) => share > most && !names.includes(name))) return 0;
  for (let by = 1; by < 12; by++)
    if (
      here <
      likeness(
        mixture,
        names.map((name) => (name + by) % 12),
      ) +
        0.02
    )
      return 0;
  return here;
}

/** Looks for the strings of `chord`, wherever its bend has got to. */
export function hearChord(peaks: [number, number][], chord: Chord, reference = 440): ChordHeard {
  const most = Math.max(...chord.map(({ bend = 0 }) => bend));
  let best: ChordHeard = { heard: chord.map(() => false), bent: 0, clear: 0 };
  let sum = -1;
  const look = (bent: number) => {
    const hz = chord.map(({ midi, bend = 0 }) => frequencyOf(midi + bend * bent, reference));
    const found = hz.map((own, i) =>
      clarity(
        peaks,
        own,
        hz.filter((_, k) => k !== i),
      ),
    );
    // A string that cannot be told apart is believed, but never preferred.
    const total = found.reduce<number>((all, value) => all + Math.sqrt(value ?? 0), 0);
    if (total <= sum + 1e-6) return;
    sum = total;
    best = {
      heard: found.map((value) => (value === null ? total >= ENOUGH : value >= ENOUGH)),
      bent,
      clear: Math.min(...found.map((value) => value ?? ENOUGH)),
    };
  };
  look(0);
  if (most > 0) for (let steps = -3; steps <= most * 10 + 6; steps++) if (steps) look(steps / (most * 10));
  return best;
}
