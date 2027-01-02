/**
 * Chords in the jump game: which strokes are chords, what they are called, how they are fingered,
 * and the color by which one is known again from afar. Pure calculation; rockerPedal.ts shows them.
 */
import { chordName, identifyChord } from './chords';
import { slidesOf, struckNames, voicesOf, type EarNote } from './soloEar';

export type Chord = {
  name: string;
  color: string;
  /** Fret of each string, the highest string first; null: not played. */
  frets: (number | null)[];
};

const mod12 = (value: number) => ((value % 12) + 12) % 12;
/** One for each root, neighbours far apart, all dark enough for the light sign on them. */
const COLORS = [
  '#0f8f9c',
  '#c2410c',
  '#3f8f29',
  '#a21caf',
  '#c98a00',
  '#2563eb',
  '#be185d',
  '#0f9f6e',
  '#7c3aed',
  '#d92b1a',
  '#0e7fc0',
  '#8a8f12',
];

/** A fifth on its two lowest strings is a power chord, every other pair of strings a double stop. */
const isPower = (low: number, high: number, string: number) => high - low === 7 && string >= 3;

/** What a stroke is as a chord; null for single notes, double stops, bends and dead strokes. */
export function chordOf(note: EarNote, strings: number): Chord | null {
  const voices = voicesOf(note).sort((a, b) => a.midi - b.midi);
  if (note.dead || voices.length < 2 || voices.some((voice) => voice.bend)) return null;
  if (voices.length === 2 && !isPower(voices[0].midi, voices[1].midi, voices[0].string)) return null;
  const weights = Array<number>(12).fill(0);
  for (const { midi, harmonic = 0 } of voices) weights[mod12(midi + harmonic)] += 1;
  const found = identifyChord(weights, mod12(voices[0].midi + (voices[0].harmonic ?? 0)));
  const frets = Array<number | null>(strings).fill(null);
  for (const { string, fret } of voices) frets[string] = fret;
  return {
    name: found ? chordName(found) : struckNames(note),
    color: COLORS[found?.root ?? mod12(voices[0].midi)],
    frets,
  };
}

/** Its name, and those of the chords it slides to, as D5→E5. */
export function chordNames(note: EarNote, strings: number): string | undefined {
  const first = chordOf(note, strings);
  if (!first) return undefined;
  const names = [first.name];
  slidesOf(note).forEach((_, i) => {
    const [top, ...along] = voicesOf(note).map((voice) => {
      const by = slidesOf(voice)[i]?.by ?? 0;
      return { ...voice, midi: voice.midi + by, fret: voice.fret + by };
    });
    const there = chordOf({ ...note, ...top, along }, strings);
    if (there) names.push(there.name);
  });
  return names.join('→');
}

/** The part of the neck a chord box shows: its first fret, and how many. */
export function boxOf(frets: Chord['frets']): { from: number; rows: number } {
  const pressed = frets.filter((fret): fret is number => !!fret);
  if (!pressed.length) return { from: 1, rows: 3 };
  const low = Math.min(...pressed),
    high = Math.max(...pressed);
  const from = high <= 3 ? 1 : low;
  return { from, rows: Math.max(3, high - from + 1) };
}
