import { describe, expect, it } from 'vitest';
import { chordTones, chordsOfScore, chordName, type ChordEvent } from './chords';
import { tuning, type Note } from './music';
import {
  cagedShape,
  cagedShapes,
  chordUnder,
  estimateKey,
  fretWindow,
  guitarFrame,
  intervalName,
  isMelody,
  kingBox,
  pentatonicBox,
  pentatonicBoxes,
  pentatonicRoot,
  type Spot,
} from './soloPosition';

const A = 9,
  C = 0,
  D = 2,
  E = 4,
  F = 5,
  G = 7;
/** "string-fret" pairs, strings counted from the highest (0). */
const spots = (text: string): Spot[] =>
  text.split(' ').map((item) => {
    const [string, fret] = item.split('-').map(Number);
    return { string, fret };
  });
const note = (midi: number, time: number, duration = 0.3, track = 0): Note => ({
  midi,
  time,
  duration,
  velocity: 0.8,
  track,
});
const played = (list: Spot[]) => list.map((spot, i) => note(tuning[spot.string] + spot.fret, i * 0.3));
const shapeOf = (root: number, text: string) => cagedShape(spots(text), cagedShapes(root, tuning))?.name;

describe('intervals over a chord', () => {
  it('names them, the sharp ninth only where the chord is written with it', () => {
    const am = { root: A, suffix: 'm' };
    expect([57, 60, 62, 64, 67].map((midi) => intervalName(midi, am))).toEqual(['1', '♭3', '4', '5', '♭7']);
    expect(intervalName(67, { root: E, suffix: '7' })).toBe('♭3');
    expect(intervalName(67, { root: E, suffix: '7#9' })).toBe('♯9');
    expect(intervalName(56, { root: E, suffix: '7' })).toBe('3');
    // Over a power chord or a bare bass the third is open: it stays a minor third.
    expect(intervalName(60, { root: A, suffix: '5' })).toBe('♭3');
    expect(intervalName(60, { root: A, suffix: '', rootOnly: true })).toBe('♭3');
  });

  it('reads the tones of written chord names', () => {
    const tones = (suffix: string) => chordTones({ suffix });
    expect(tones('m9')).toEqual([0, 3, 7, 10]);
    expect(tones('7#9')).toEqual([0, 4, 7, 10]);
    expect(tones('maj9')).toEqual([0, 4, 7, 11]);
    expect(tones('7sus4')).toEqual([0, 5, 7, 10]);
    expect(tones('m7b5')).toEqual([0, 3, 6, 10]);
    expect(tones('add9')).toEqual([0, 2, 4, 7]);
    expect(tones('madd9')).toEqual([0, 3, 7]);
    expect(tones('6/9')).toEqual([0, 4, 7, 9]);
  });

  it('gives a note right at a change the new chord', () => {
    const chords: ChordEvent[] = [
      { time: 0, root: A, suffix: 'm' },
      { time: 2, root: F, suffix: '' },
    ];
    expect(chordUnder(chords, 1.99)?.root).toBe(F);
    expect(chordUnder(chords, 1.8)?.root).toBe(A);
    expect(chordUnder([], 1)).toBeNull();
  });
});

describe('chords under a solo', () => {
  const bars = [0, 1, 2, 3].map((i) => ({ time: i * 2, bar: i + 1 }));
  const score = (notes: Note[]) => ({
    notes,
    tracks: [0, 1].map((id) => ({ id, name: '', count: 1 })),
    duration: 8,
    bpm: 120,
    bars,
  });
  const names = (list: ChordEvent[]) => list.map((chord) => chordName(chord));

  it('tells a solo from a track that plays the chords', () => {
    const line = [60, 62, 64, 67].map((midi, i) => note(midi, i));
    expect(isMelody(line)).toBe(true);
    expect(isMelody([...line, note(69, 3)])).toBe(true);
    expect(isMelody([0, 1, 2].flatMap((time) => [45, 52, 57].map((midi) => note(midi, time))))).toBe(false);
  });

  it('leaves the solo itself out', () => {
    const backing = [
      [57, 60, 64],
      [53, 57, 60],
      [48, 52, 55],
      [55, 59, 62],
    ].flatMap((chord, bar) => chord.map((midi) => note(midi, bar * 2, 2, 1)));
    const solo = Array.from({ length: 16 }, (_, i) => note([67, 69, 72, 74][i % 4], i * 0.5, 0.5));
    const all = score([...backing, ...solo]);
    expect(names(chordsOfScore(all, { without: 0 }))).toEqual(['Am', 'F', 'C', 'G']);
    expect(names(chordsOfScore(all))).not.toEqual(['Am', 'F', 'C', 'G']);
  });

  it('takes the first bass note of a bar as the root where only a bass plays', () => {
    const walking = [33, 36, 38, 40, 29, 33, 36, 38, 36, 40, 43, 45, 31, 35, 38, 40].map((midi, i) =>
      note(midi, i * 0.5, 0.5, 1),
    );
    const found = chordsOfScore(score(walking), { without: 0, bassRoots: true });
    expect(found.map((chord) => chord.root)).toEqual([A, F, C, G]);
    expect(found.every((chord) => chord.rootOnly)).toBe(true);
    expect(chordsOfScore(score(walking), { without: 0 })).toEqual([]);
  });

  it('keeps the chord before when the bass stays on its root', () => {
    const notes = [57, 60, 64].map((midi) => note(midi, 0, 2, 1));
    notes.push(note(33, 2, 2, 1), note(38, 4, 2, 1));
    const found = chordsOfScore(score(notes), { bassRoots: true });
    expect(found.map((chord) => [chord.root, chord.suffix, !!chord.rootOnly])).toEqual([
      [A, 'm', false],
      [D, '', true],
    ]);
  });
});

describe('key', () => {
  const chord = (root: number, steps: number[], time: number) =>
    steps.map((step) => note(48 + root + step, time, 2));
  const song = (list: [number, number[], string][]) => {
    const notes = list.flatMap(([root, steps], i) => chord(root, steps, i * 2));
    const chords = list.map(([root, , suffix], i) => ({ time: i * 2, root, suffix }));
    return estimateKey(notes, chords, list.length * 2);
  };
  const major = [0, 4, 7],
    minor = [0, 3, 7],
    seventh = [0, 4, 7, 10];
  it('tells relative keys apart by the chords', () => {
    expect(
      song([
        [A, minor, 'm'],
        [F, major, ''],
        [G, major, ''],
        [A, minor, 'm'],
      ]),
    ).toEqual({ root: A, minor: true });
    expect(
      song([
        [C, major, ''],
        [F, major, ''],
        [G, major, ''],
        [C, major, ''],
      ]),
    ).toEqual({ root: C, minor: false });
  });
  it('hears a blues in A in A', () => {
    expect(
      song(
        [A, A, A, A, D, D, A, A, E, D, A, A].map((root): [number, number[], string] => [root, seventh, '7']),
      )?.root,
    ).toBe(A);
  });
  it('says nothing without notes', () => {
    expect(estimateKey([], [], 0)).toBeNull();
  });
  it('uses the relative minor pentatonic for a solo in major', () => {
    const key = { root: C, minor: false };
    expect(pentatonicRoot(key, played(spots('0-5 1-5 2-5 2-7 3-7')))).toBe(A);
    expect(pentatonicRoot(key, played(spots('0-8 0-11 1-8 1-11 2-8')))).toBe(C);
    expect(pentatonicRoot({ root: A, minor: true }, [])).toBe(A);
  });
});

describe('CAGED shapes', () => {
  it('puts the five shapes of a chord in their order', () => {
    expect(cagedShapes(C, tuning).map((shape) => `${shape.name}${shape.from}-${shape.to}`)).toEqual([
      'C0-3',
      'A3-6',
      'G5-8',
      'E8-11',
      'D10-13',
      'C12-15',
      'A15-18',
      'G17-20',
    ]);
  });
  it('follows the chord while the hand stays', () => {
    expect(shapeOf(A, '3-7 2-5 2-7 1-5 1-8 0-5')).toBe('E');
    expect(shapeOf(F, '2-5 1-6 0-5 0-8 1-8')).toBe('C');
    expect(shapeOf(C, '1-8 0-8 0-7 0-5 1-5 2-7')).toBe('G');
    expect(shapeOf(G, '1-8 2-7 2-4 1-6')).toBe('D');
    expect(shapeOf(E, '1-5 2-4 3-6 2-7')).toBe('C');
    expect(shapeOf(A, '2-14 2-13 3-14 1-14')).toBe('A');
  });
});

describe('pentatonic boxes', () => {
  const boxes = pentatonicBoxes(A, tuning);
  it('lays the five boxes along the neck', () => {
    const first = boxes.find((box) => box.box === 1)!;
    expect([first.from, first.to]).toEqual([5, 8]);
    expect(first.spots).toEqual(spots('0-5 0-8 1-5 1-8 2-5 2-7 3-5 3-7 4-5 4-7 5-5 5-8'));
    const third = boxes.find((box) => box.box === 3)!;
    expect(third.spots).toEqual(spots('0-10 0-12 1-10 1-13 2-9 2-12 3-10 3-12 4-10 4-12 5-10 5-12'));
    for (const box of boxes)
      for (const spot of box.spots)
        expect([0, 3, 5, 7, 10]).toContain((tuning[spot.string] + spot.fret - 45 + 120) % 12);
  });
  it('names a box only when most notes lie in it', () => {
    expect(pentatonicBox(spots('3-7 2-5 2-7 1-5 1-8 0-5'), boxes)?.box).toBe(1);
    expect(pentatonicBox(spots('1-8 2-7 2-4 1-6 1-5 2-4 3-6 2-7'), boxes)).toBeNull();
  });
  it('knows the boxes of B.B. and Albert King', () => {
    expect(kingBox(spots('2-11 1-10 1-12 1-13 0-10'), A, tuning)?.king).toBe('B.B. King');
    expect(kingBox(spots('2-9 1-8 1-10 0-8 0-10'), A, tuning)?.king).toBe('Albert King');
    expect(kingBox(spots('3-7 2-5 2-7 1-5'), A, tuning)).toBeNull();
    expect(kingBox(spots('1-10 1-12 1-10 1-12'), A, tuning)).toBeNull();
  });
});

describe('tunings and the part of the neck', () => {
  it('takes lowered and dropped tunings, but no open tuning or bass', () => {
    const lowered = tuning.map((midi) => midi - 1);
    expect(cagedShapes(8, lowered)).toEqual(cagedShapes(A, tuning));
    const dropped = [...tuning.slice(0, 5), 38];
    expect(guitarFrame(dropped)?.shift).toEqual([0, 0, 0, 0, 0, 2]);
    const low = pentatonicBoxes(A, dropped)
      .find((box) => box.box === 1)!
      .spots.filter((spot) => spot.string === 5);
    expect(low.map((spot) => spot.fret)).toEqual([7, 10]);
    expect(guitarFrame([62, 59, 55, 50, 43, 38])).toBeNull();
    expect(guitarFrame([43, 38, 33, 28])).toBeNull();
    // A seventh string below does not disturb the six above it.
    expect(cagedShapes(A, [...tuning, 35])).toEqual(cagedShapes(A, tuning));
  });
  it('shows at least seven frets around the notes', () => {
    expect(fretWindow(spots('0-5 0-8'))).toEqual({ from: 3, to: 9 });
    expect(fretWindow(spots('0-0 0-3'))).toEqual({ from: 0, to: 6 });
    expect(fretWindow(spots('0-2 0-14'))).toEqual({ from: 2, to: 14 });
    expect(fretWindow([])).toEqual({ from: 1, to: 7 });
  });
});
