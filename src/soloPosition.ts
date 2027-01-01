/**
 * Where a solo is played on the neck: the interval of each note to the chord under it, the key,
 * the CAGED shape and the pentatonic box. Pure calculation; SoloFretboard.tsx draws it.
 */
import { chordIndexAt, chordTones, type ChordEvent } from './chords';
import type { Note } from './music';

export type SongKey = { root: number; minor: boolean };
/** Open strings from the highest to the lowest, capo included. */
export type Strings = number[];
/** A place on the neck: string (0 = highest) and fret. */
export type Spot = { string: number; fret: number };
export type Zone = { from: number; to: number };
export type Shape = Zone & { name: 'C' | 'A' | 'G' | 'E' | 'D' };
/** `root` is the root of the minor pentatonic the box belongs to. */
export type Box = Zone & { box: 1 | 2 | 3 | 4 | 5; root: number; spots: Spot[] };
export type KingBox = Zone & { king: 'B.B. King' | 'Albert King'; spots: Spot[] };

const mod12 = (value: number) => ((value % 12) + 12) % 12;
/** The last fret looked at for shapes and boxes. */
export const LAST_FRET = 22;

const INTERVALS = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'];

/** The interval of a pitch over a chord, as players name it; a ♯9 only where the chord says so. */
export function intervalName(midi: number, chord: Pick<ChordEvent, 'root' | 'suffix' | 'rootOnly'>): string {
  const interval = mod12(midi - chord.root);
  const tones = chordTones(chord);
  if (interval === 3 && /[#♯]9/.test(chord.suffix)) return '♯9';
  if (interval === 8 && tones.includes(8)) return '♯5';
  if (interval === 9 && tones.includes(6) && tones.includes(9)) return '𝄫7';
  return INTERVALS[interval];
}

/** The chord under a note; a note just ahead of the change belongs to the chord it leads into. */
export function chordUnder(chords: ChordEvent[], time: number, early = 0.03): ChordEvent | null {
  return chords[chordIndexAt(chords, time + early)] ?? null;
}

/** Mostly one note at a time, as in a solo; double stops now and then don't change that. */
export function isMelody(notes: Note[]): boolean {
  const strokes = new Map<number, number>();
  for (const note of notes) {
    const at = Math.round(note.time * 50);
    strokes.set(at, (strokes.get(at) ?? 0) + 1);
  }
  const chords = [...strokes.values()].filter((count) => count > 2).length;
  return chords < strokes.size * 0.3;
}

// Krumhansl-Kessler key profiles: how much each step belongs to a major and a minor key.
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlation(a: number[], b: number[]): number {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const ma = mean(a),
    mb = mean(b);
  let ab = 0,
    aa = 0,
    bb = 0;
  a.forEach((value, i) => {
    ab += (value - ma) * (b[i] - mb);
    aa += (value - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  });
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/** What may sound in a key: major with its ♭7, minor with its major sixth or its leading tone. */
const MAJOR_SCALES = [
    [0, 2, 4, 5, 7, 9, 11],
    [0, 2, 4, 5, 7, 9, 10],
  ],
  MINOR_SCALES = [
    [0, 2, 3, 5, 7, 8, 10],
    [0, 2, 3, 5, 7, 9, 10],
    [0, 2, 3, 5, 7, 8, 11],
  ];

/** Without chords only the notes speak: compared with how much each step belongs to a key. */
function keysOfNotes(weights: number[]): (SongKey & { fit: number })[] {
  return Array.from({ length: 12 }, (_, root) =>
    [false, true].map((minor) => {
      const own = weights.map((_weight, step) => weights[(root + step) % 12]);
      return { root, minor, fit: correlation(own, minor ? MINOR : MAJOR) };
    }),
  )
    .flat()
    .sort((a, b) => b.fit - a.fit);
}

/**
 * The possible keys, the best first. Only the root of a chord that is played can be the tonic.
 * What counts: how much of the chords and notes belongs to the key, whether the chords start and
 * end on it, how long its chord sounds, and a seventh chord that leads to it. That tells relative
 * keys (A minor, C major) apart, which share all their notes.
 */
export function rankKeys(notes: Note[], chords: ChordEvent[], end: number): (SongKey & { fit: number })[] {
  const played = new Array<number>(12).fill(0);
  for (const note of notes) played[mod12(note.midi)] += Math.max(0, note.duration);
  const sounding = played.reduce((sum, weight) => sum + weight, 0);
  const lengths = chords.map((chord, i) => Math.max(0, (chords[i + 1]?.time ?? end) - chord.time));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total <= 0) return sounding > 0 ? keysOfNotes(played) : [];
  // The chords count twice as much as the notes.
  const weights = played.map((weight) => (sounding > 0 ? (weight / sounding) * 0.5 : 0));
  chords.forEach((chord, i) => {
    const tones = chordTones(chord);
    for (const tone of tones) weights[mod12(chord.root + tone)] += lengths[i] / total / tones.length;
  });
  const all = weights.reduce((sum, weight) => sum + weight, 0);
  const found = new Map<string, SongKey & { fit: number }>();
  for (const chord of chords) {
    const tones = chordTones(chord);
    // A power chord or a lone bass note may stand for either.
    const modes = tones.includes(3) ? [true] : tones.includes(4) ? [false] : [false, true];
    for (const minor of modes) {
      const { root } = chord;
      const id = `${root}-${minor}`;
      if (found.has(id)) continue;
      const inside = Math.max(
        ...(minor ? MINOR_SCALES : MAJOR_SCALES).map(
          (scale, i) =>
            scale.reduce((sum, step) => sum + weights[mod12(root + step)], 0) / all - (i ? 0.03 : 0),
        ),
      );
      const own = chords.reduce((sum, item, i) => sum + (item.root === root ? lengths[i] : 0), 0) / total;
      const leading = chords.some(
        (item) =>
          mod12(item.root - root) === 7 && chordTones(item).includes(4) && chordTones(item).includes(10),
      );
      const fit =
        inside +
        own * 0.25 +
        (chords[0].root === root ? 0.16 : 0) +
        (chords[chords.length - 1].root === root ? 0.1 : 0) +
        (leading ? 0.1 : 0);
      found.set(id, { root, minor, fit });
    }
  }
  return [...found.values()].sort((a, b) => b.fit - a.fit);
}

/** The most likely key. An estimate: the user can set the key himself. */
export function estimateKey(notes: Note[], chords: ChordEvent[], end: number): SongKey | null {
  const [best] = rankKeys(notes, chords, end);
  return best ? { root: best.root, minor: best.minor } : null;
}

/** The six guitar strings in standard intervals; how many frets each lies off them. */
type Frame = { open: number[]; shift: number[] };
const STEPS = [24, 19, 15, 10, 5, 0];

/**
 * Shapes and boxes need the usual distances between the strings. Any whole tuning up or down is
 * fine, so is a dropped low string; null for open tunings and for basses.
 */
export function guitarFrame(strings: Strings): Frame | null {
  if (strings.length < 6) return null;
  const low = strings[4] - 5;
  const open = STEPS.map((step) => low + step);
  if (open.slice(0, 5).some((midi, i) => midi !== strings[i])) return null;
  const shift = open.map((midi, i) => midi - strings[i]);
  return shift[5] === 0 || shift[5] === 2 ? { open, shift } : null;
}

/** A shape: the string with its root, and its frets around that root. */
const SHAPES: { name: Shape['name']; string: number; from: number; to: number }[] = [
  { name: 'C', string: 4, from: -3, to: 0 },
  { name: 'A', string: 4, from: 0, to: 3 },
  { name: 'G', string: 5, from: -3, to: 0 },
  { name: 'E', string: 5, from: 0, to: 3 },
  { name: 'D', string: 3, from: 0, to: 3 },
];

/** Every CAGED shape of a chord along the neck, from the nut upwards. */
export function cagedShapes(root: number, strings: Strings): Shape[] {
  const frame = guitarFrame(strings);
  if (!frame) return [];
  return SHAPES.flatMap(({ name, string, from, to }) =>
    [0, 12].map((octave) => {
      const fret = mod12(root - frame.open[string]) + octave;
      return { name, from: fret + from, to: fret + to };
    }),
  )
    .filter((shape) => shape.from >= 0 && shape.to <= LAST_FRET)
    .sort((a, b) => a.from - b.from);
}

/** The shape whose frets hold most of the notes; on a tie the one nearest to them. Open strings count anywhere. */
export function cagedShape(spots: Spot[], shapes: Shape[]): Shape | null {
  const fretted = spots.filter((spot) => spot.fret > 0);
  if (!fretted.length) return spots.length ? (shapes[0] ?? null) : null;
  const middle = fretted.reduce((sum, spot) => sum + spot.fret, 0) / fretted.length;
  let best: { shape: Shape; fit: number } | null = null;
  for (const shape of shapes) {
    const inside = fretted.filter((spot) => spot.fret >= shape.from && spot.fret <= shape.to).length;
    const fit = inside / fretted.length - Math.abs((shape.from + shape.to) / 2 - middle) * 0.02;
    if (!best || fit > best.fit) best = { shape, fit };
  }
  return best?.shape ?? null;
}

const PENTATONIC = [0, 3, 5, 7, 10];

/** The five boxes of a minor pentatonic along the neck: two notes to a string. */
export function pentatonicBoxes(root: number, strings: Strings): Box[] {
  const frame = guitarFrame(strings);
  if (!frame) return [];
  const boxes: Box[] = [];
  const first = mod12(root - frame.open[5]);
  for (const octave of [-12, 0, 12])
    PENTATONIC.forEach((step, index) => {
      const spots: Spot[] = [];
      const frets: number[] = [];
      frame.open.forEach((open, string) => {
        // Boxes 2 to 5 reach one fret below their note on the low string.
        let fret = first + octave + step - (index ? 1 : 0);
        for (let found = 0; found < 2; fret++) {
          if (!PENTATONIC.includes(mod12(open + fret - root))) continue;
          spots.push({ string, fret: fret + frame.shift[string] });
          frets.push(fret);
          found++;
        }
      });
      const from = Math.min(...frets),
        to = Math.max(...frets);
      if (from >= 0 && to <= LAST_FRET)
        boxes.push({ box: (index + 1) as Box['box'], root: mod12(root), spots, from, to });
    });
  return boxes.sort((a, b) => a.from - b.from);
}

const has = (spots: Spot[], spot: Spot) =>
  spots.some((item) => item.string === spot.string && item.fret === spot.fret);

/** The share of a bar's notes that must lie in a box before it is named. */
export const BOX_SHARE = 0.7;

/** The box that holds the notes, or null when no box holds enough of them. */
export function pentatonicBox(spots: Spot[], boxes: Box[]): Box | null {
  if (!spots.length) return null;
  let best: { box: Box; share: number } | null = null;
  for (const box of boxes) {
    const share = spots.filter((spot) => has(box.spots, spot)).length / spots.length;
    if (!best || share > best.share) best = { box, share };
  }
  return best && best.share >= BOX_SHARE ? best.box : null;
}

/**
 * The boxes named after B.B. and Albert King, both around the root on the second string. Only
 * when every note lies in one of them and a note typical of it is played.
 */
export function kingBox(spots: Spot[], root: number, strings: Strings): KingBox | null {
  const frame = guitarFrame(strings);
  // Two or three notes fit almost any box.
  const places = new Set(spots.map((spot) => `${spot.string}-${spot.fret}`));
  if (!frame || places.size < 3) return null;
  for (const octave of [0, 12]) {
    const fret = mod12(root - frame.open[1]) + octave;
    const make = (king: KingBox['king'], places: [number, number][]): KingBox => {
      const spots = places.map(([string, step]) => ({ string, fret: fret + step }));
      const frets = spots.map((spot) => spot.fret);
      return { king, spots, from: Math.min(...frets), to: Math.max(...frets) };
    };
    const albert = make('Albert King', [
      [2, -1],
      [1, -2],
      [1, 0],
      [0, -2],
      [0, 0],
    ]);
    const bb = make('B.B. King', [
      [2, -1],
      [2, 1],
      [1, 0],
      [1, 2],
      [1, 3],
      [0, 0],
      [0, 2],
    ]);
    const all = (box: KingBox) => box.from >= 0 && spots.every((spot) => has(box.spots, spot));
    if (all(albert) && spots.some((spot) => spot.fret === fret - 2)) return albert;
    if (
      all(bb) &&
      spots.some(
        (spot) =>
          (spot.string === 1 && spot.fret === fret + 2) || (spot.string === 2 && spot.fret === fret + 1),
      )
    )
      return bb;
  }
  return null;
}

/**
 * The minor pentatonic a solo uses: that of the key's root in minor keys and blues, or that of the
 * relative minor (the same notes as the major pentatonic) where the solo's notes fit it better.
 */
export function pentatonicRoot(key: SongKey, solo: Note[]): number {
  if (key.minor) return key.root;
  const share = (root: number) =>
    solo.reduce(
      (sum, note) => sum + (PENTATONIC.includes(mod12(note.midi - root)) ? Math.max(0, note.duration) : 0),
      0,
    );
  const relative = mod12(key.root - 3);
  return share(key.root) >= share(relative) ? key.root : relative;
}

/**
 * The part of the neck to show for notes: at least `width` frets, so the picture stays still
 * within a solo. Starts at the nut (0) when an open string is played.
 */
export function fretWindow(spots: Spot[], width = 7): Zone {
  if (!spots.length) return { from: 1, to: width };
  const frets = spots.map((spot) => spot.fret);
  let from = Math.min(...frets),
    to = Math.max(...frets);
  while (to - from + 1 < width) {
    if (from > 1) from--;
    if (to - from + 1 < width) to++;
  }
  return { from, to };
}
