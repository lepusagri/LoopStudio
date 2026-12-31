import { language } from './i18n';
import type { Note, NoteTrack } from './music';

/** A chord from `time` on (score seconds) until the next one. */
export type ChordEvent = {
  time: number;
  /** Pitch class of the root, 0 = C. */
  root: number;
  /** Quality as written after the root: '', 'm', '7', 'maj7', 'm7', 'sus4', … */
  suffix: string;
  /** Pitch class of a bass note other than the root (slash chord). */
  bass?: number;
  /** Only the root is known: nothing but a bass plays there. */
  rootOnly?: boolean;
};

export type ChordOptions = {
  /** Leaves this track out, so that a solo doesn't change the chords it is played over. */
  without?: number;
  /** Bars with nothing but a bass line take its first note as the root. */
  bassRoots?: boolean;
};

type ScoreLike = {
  notes: Note[];
  tracks: NoteTrack[];
  duration: number;
  bpm: number;
  meter?: { numerator: number; denominator: number };
  bars?: { time: number; bar: number }[];
  /** Chord names written in the score (Guitar Pro), in score seconds. */
  chords?: { time: number; name: string }[];
};

/** Chord shapes, simplest first: on equal fit the simpler one wins. */
const QUALITIES: { suffix: string; intervals: number[] }[] = [
  { suffix: '', intervals: [0, 4, 7] },
  { suffix: 'm', intervals: [0, 3, 7] },
  { suffix: '5', intervals: [0, 7] },
  { suffix: '7', intervals: [0, 4, 7, 10] },
  { suffix: 'm7', intervals: [0, 3, 7, 10] },
  { suffix: 'maj7', intervals: [0, 4, 7, 11] },
  { suffix: 'sus4', intervals: [0, 5, 7] },
  { suffix: 'sus2', intervals: [0, 2, 7] },
  { suffix: '6', intervals: [0, 4, 7, 9] },
  { suffix: 'm6', intervals: [0, 3, 7, 9] },
  { suffix: 'dim', intervals: [0, 3, 6] },
  { suffix: 'm7♭5', intervals: [0, 3, 6, 10] },
  { suffix: 'dim7', intervals: [0, 3, 6, 9] },
  { suffix: 'aug', intervals: [0, 4, 8] },
  { suffix: 'add9', intervals: [0, 2, 4, 7] },
];

/**
 * Names the chord of a set of pitch classes weighted by how long they sound. A chord needs its
 * root and all of its tones; tones outside the chord count against it, so melody notes over a
 * chord do not turn it into a different one.
 */
export function identifyChord(weights: number[], bassPitch: number | null): Omit<ChordEvent, 'time'> | null {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return null;
  const present = weights.map((weight) => weight >= total * 0.06);
  if (present.filter(Boolean).length < 2) return null;
  let best: { root: number; suffix: string; score: number } | null = null;
  QUALITIES.forEach((quality, rank) => {
    for (let root = 0; root < 12; root++) {
      const tones = quality.intervals.map((interval) => (root + interval) % 12);
      if (!tones.every((tone) => present[tone])) continue;
      const inside = tones.reduce((sum, tone) => sum + weights[tone], 0);
      let score = (2 * inside - total) / total - rank * 0.01;
      // Power chords only when nothing else sounds.
      if (quality.suffix === '5' && inside < total * 0.95) continue;
      if (bassPitch === root) score += 0.15;
      if (!best || score > best.score) best = { root, suffix: quality.suffix, score };
    }
  });
  if (!best) return null;
  const { root, suffix } = best;
  return bassPitch !== null && bassPitch !== root && present[bassPitch]
    ? { root, suffix, bass: bassPitch }
    : { root, suffix };
}

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 };
function pitchOf(text: string): number | null {
  const base = LETTERS[text[0]?.toUpperCase() ?? ''];
  if (base === undefined) return null;
  const accidental = text.slice(1);
  const shift = /^(#|♯)$/.test(accidental) ? 1 : /^(b|♭)$/.test(accidental) ? -1 : 0;
  return (base + shift + 12) % 12;
}

/** Reads a written chord name such as "F#m7", "Bb/D" or "Csus4"; null for anything else. */
export function parseChordName(name: string): Omit<ChordEvent, 'time'> | null {
  const match = /^\s*([A-Ha-h])([#♯b♭]?)([^/\s]*)(?:\s*\/\s*([A-Ha-h][#♯b♭]?))?\s*$/.exec(name);
  if (!match) return null;
  const root = pitchOf(match[1] + match[2]);
  if (root === null) return null;
  const bass = match[4] ? pitchOf(match[4]) : null;
  return bass !== null && bass !== root ? { root, suffix: match[3], bass } : { root, suffix: match[3] };
}

/** Semitones over the root of a chord's tones, from the way its quality is written. */
export function chordTones(chord: Pick<ChordEvent, 'suffix' | 'rootOnly'>): number[] {
  if (chord.rootOnly) return [0];
  const suffix = chord.suffix
    .replace(/b/g, '♭')
    .replace(/#/g, '♯')
    .replace(/[()\s]/g, '');
  const known = QUALITIES.find((quality) => quality.suffix === suffix);
  if (known) return known.intervals;
  // Written names go further than the shapes above: m9, 13, maj9, 7♯9, 7sus4, ø …
  const major7 = /maj|Maj|M7|M9|Δ|j7/.test(suffix);
  const half = /ø|♭5/.test(suffix);
  const dim = /dim|°|^o/.test(suffix);
  const minor = dim || /ø/.test(suffix) || /^(m(?!aj)|min|-)/.test(suffix);
  const third = /sus2/.test(suffix) ? 2 : /sus/.test(suffix) ? 5 : minor ? 3 : 4;
  const fifth = half || dim ? 6 : /aug|\+|♯5/.test(suffix) ? 8 : 7;
  const tones = [0, third, fifth];
  if (dim && /7/.test(suffix)) tones.push(9);
  else if (major7) tones.push(11);
  else if (/6/.test(suffix)) tones.push(9);
  else if (/ø|7|9|11|13/.test(suffix.replace(/(♭|♯|add)(5|9|11|13)/g, ''))) tones.push(10);
  return tones;
}

/** The beats of the score as windows in score seconds. */
function beats(score: ScoreLike): { start: number; end: number; bar: number }[] {
  const out: { start: number; end: number; bar: number }[] = [];
  const perBar = Math.max(1, Math.min(12, score.meter?.numerator ?? 4));
  const bars = score.bars ?? [];
  if (bars.length) {
    bars.forEach((bar, index) => {
      const end = bars[index + 1]?.time ?? score.duration;
      const length = (end - bar.time) / perBar;
      if (length <= 0) return;
      for (let beat = 0; beat < perBar; beat++)
        out.push({ start: bar.time + beat * length, end: bar.time + (beat + 1) * length, bar: index });
    });
    return out;
  }
  const length = 60 / (score.bpm > 0 ? score.bpm : 120);
  for (let start = 0; start < score.duration && out.length < 20000; start += length)
    out.push({ start, end: start + length, bar: Math.floor(out.length / perBar) });
  return out;
}

const same = (a: Omit<ChordEvent, 'time'> | null, b: Omit<ChordEvent, 'time'> | null) =>
  !!a &&
  !!b &&
  a.root === b.root &&
  a.suffix === b.suffix &&
  a.bass === b.bass &&
  !a.rootOnly === !b.rootOnly;

/**
 * The chords of a score: the names written in it (Guitar Pro) when it has some, otherwise worked
 * out beat by beat from all pitched tracks. Single beats between two equal chords (passing notes)
 * are dropped, and a beat without a clear chord keeps the one before.
 */
export function chordsOfScore(score: ScoreLike, options: ChordOptions = {}): ChordEvent[] {
  const written = (score.chords ?? [])
    .map((chord) => {
      const parsed = parseChordName(chord.name);
      return parsed && { time: chord.time, ...parsed };
    })
    .filter((chord): chord is ChordEvent => !!chord)
    .sort((a, b) => a.time - b.time);
  if (written.length) return merge(written);

  const drums = new Set(score.tracks.filter((track) => track.percussion).map((track) => track.id));
  const notes = score.notes
    .filter((note) => !drums.has(note.track) && note.track !== options.without)
    .sort((a, b) => a.time - b.time);
  const found: (ChordEvent | null)[] = [];
  const windows = beats(score);
  const lows: (number | null)[] = [];
  let first = 0;
  for (const beat of windows) {
    while (first < notes.length && notes[first].time + notes[first].duration <= beat.start - 30) first++;
    const weights = new Array<number>(12).fill(0);
    let lowest: number | null = null;
    for (let i = first; i < notes.length && notes[i].time < beat.end; i++) {
      const note = notes[i];
      const overlap = Math.min(beat.end, note.time + note.duration) - Math.max(beat.start, note.time);
      if (overlap <= 0) continue;
      weights[((note.midi % 12) + 12) % 12] += overlap;
      if (lowest === null || note.midi < lowest) lowest = note.midi;
    }
    const chord = identifyChord(weights, lowest === null ? null : lowest % 12);
    found.push(chord && { time: beat.start, ...chord });
    lows.push(lowest);
  }
  // A beat between two equal chords is a passing chord.
  for (let i = 1; i + 1 < found.length; i++)
    if (found[i] && same(found[i - 1], found[i + 1]) && !same(found[i], found[i - 1])) found[i] = null;
  if (options.bassRoots) bassRoots(windows, found, lows);
  return merge(found.filter((chord): chord is ChordEvent => !!chord));
}

/**
 * Fills bars without any chord with the first bass note as the root, unless the chord before has
 * that root anyway. By the bar, not by the beat, so that a walking bass is not a row of chords.
 */
function bassRoots(
  windows: { start: number; bar: number }[],
  found: (ChordEvent | null)[],
  lows: (number | null)[],
) {
  let before: ChordEvent | null = null;
  for (let i = 0; i < windows.length;) {
    let next = i;
    while (next < windows.length && windows[next].bar === windows[i].bar) next++;
    const beatsOfBar = found.slice(i, next);
    if (!beatsOfBar.some(Boolean)) {
      const first = lows.slice(i, next).find((low) => low !== null);
      if (first !== undefined && first !== null && before?.root !== mod12(first))
        found[i] = { time: windows[i].start, root: mod12(first), suffix: '', rootOnly: true };
    }
    before = beatsOfBar.reduce<ChordEvent | null>((last, chord) => chord ?? last, found[i] ?? before);
    i = next;
  }
}

function merge(chords: ChordEvent[]): ChordEvent[] {
  const out: ChordEvent[] = [];
  for (const chord of chords) if (!same(out[out.length - 1] ?? null, chord)) out.push(chord);
  return out;
}

/** The chord sounding at score time `time`, as an index into `chords` (−1 before the first). */
export function chordIndexAt(chords: ChordEvent[], time: number): number {
  let lo = 0,
    hi = chords.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chords[mid].time <= time + 1e-6) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
/** Roots whose keys are written with sharps: D, E, F♯, G, A, B. */
const SHARP_ROOTS = new Set([2, 4, 6, 7, 9, 11]);
const mod12 = (value: number) => ((value % 12) + 12) % 12;
/** German writes B as H and B♭ as B. */
function german(name: string): string {
  if (language() !== 'de') return name;
  return name === 'B' ? 'H' : name === 'B♭' ? 'B' : name;
}

/**
 * A chord's name, transposed by `semitones` (e.g. the pitch setting minus a capo). A bass note
 * is written the way the root's key writes it (E7/G♯, not E7/A♭).
 */
export function chordName(chord: Omit<ChordEvent, 'time'>, semitones = 0): string {
  const root = mod12(chord.root + semitones);
  const name = german(NAMES[root]) + chord.suffix;
  if (chord.bass === undefined) return name;
  const bass = mod12(chord.bass + semitones);
  return `${name}/${german((SHARP_ROOTS.has(root) ? SHARPS : FLATS)[bass])}`;
}
