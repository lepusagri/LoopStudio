import { describe, expect, it } from 'vitest';
import { chordIndexAt, chordName, chordsOfScore, identifyChord, parseChordName } from './chords';
import type { Note } from './music';

const weights = (pitches: number[], extra: Record<number, number> = {}) => {
  const out = new Array<number>(12).fill(0);
  for (const pitch of pitches) out[pitch] += 1;
  for (const [pitch, weight] of Object.entries(extra)) out[Number(pitch)] += weight;
  return out;
};
const name = (pitches: number[], bass: number | null = null, extra?: Record<number, number>) => {
  const chord = identifyChord(weights(pitches, extra), bass);
  return chord && chordName(chord);
};

describe('chord names', () => {
  it('names triads, sevenths and suspended chords', () => {
    expect(name([0, 4, 7], 0)).toBe('C');
    expect(name([9, 0, 4], 9)).toBe('Am');
    expect(name([7, 11, 2, 5], 7)).toBe('G7');
    expect(name([2, 5, 9, 0], 2)).toBe('Dm7');
    expect(name([0, 4, 7, 11], 0)).toBe('Cmaj7');
    expect(name([2, 7, 9], 2)).toBe('Dsus4');
    expect(name([4, 11], 4)).toBe('E5');
  });

  it('takes the bass as root when shapes compete, and writes other bass notes as slash chords', () => {
    // C6 and Am7 have the same tones.
    expect(name([0, 4, 7, 9], 0)).toBe('C6');
    expect(name([0, 4, 7, 9], 9)).toBe('Am7');
    expect(name([0, 4, 7], 4)).toBe('C/E');
  });

  it('is not thrown off by a short melody note', () => {
    expect(name([9, 0, 4], 9, { 2: 0.3 })).toBe('Am');
  });

  it('gives up on a single note', () => {
    expect(name([4], 4)).toBeNull();
  });

  it('transposes, also the bass', () => {
    expect(chordName({ root: 9, suffix: 'm' }, -2)).toBe('Gm');
    expect(chordName({ root: 0, suffix: '', bass: 4 }, 3)).toBe('E♭/G');
    expect(chordName({ root: 4, suffix: '7', bass: 8 })).toBe('E7/G♯');
    expect(chordName({ root: 5, suffix: '', bass: 10 })).toBe('F/B♭');
  });

  it('reads chord names written in a score', () => {
    expect(parseChordName('F#m7')).toEqual({ root: 6, suffix: 'm7' });
    expect(parseChordName('Bb/D')).toEqual({ root: 10, suffix: '', bass: 2 });
    expect(parseChordName('N.C.')).toBeNull();
  });
});

describe('chords of a score', () => {
  const chord = (time: number, pitches: number[], length = 2): Note[] =>
    pitches.map((midi) => ({ midi, time, duration: length, velocity: 0.8, track: 0 }));
  const score = (notes: Note[]) => ({
    notes,
    tracks: [
      { id: 0, name: 'Guitar', count: notes.length },
      { id: 9, name: 'Drums', count: 0, percussion: true },
    ],
    duration: 8,
    bpm: 120,
    meter: { numerator: 4, denominator: 4 },
    bars: [
      { time: 0, bar: 1 },
      { time: 2, bar: 2 },
      { time: 4, bar: 3 },
      { time: 6, bar: 4 },
    ],
  });

  it('works them out beat by beat and merges repeats', () => {
    const notes = [
      ...chord(0, [45, 57, 60, 64]),
      ...chord(2, [41, 53, 57, 60]),
      ...chord(4, [48, 55, 60, 64]),
      ...chord(6, [43, 55, 59, 62]),
      // Drums never count.
      { midi: 37, time: 1, duration: 0.1, velocity: 1, track: 9 },
    ];
    const chords = chordsOfScore(score(notes));
    expect(chords.map((c) => [c.time, chordName(c)])).toEqual([
      [0, 'Am'],
      [2, 'F'],
      [4, 'C'],
      [6, 'G'],
    ]);
    expect(chordIndexAt(chords, 3.9)).toBe(1);
    expect(chordIndexAt(chords, -1)).toBe(-1);
  });

  it('drops a passing chord of one beat', () => {
    const notes = [
      ...chord(0, [48, 52, 55], 1.5),
      ...chord(1.5, [50, 53, 57], 0.5),
      ...chord(2, [48, 52, 55]),
    ];
    expect(chordsOfScore(score(notes)).map((c) => chordName(c))).toEqual(['C']);
  });

  it('prefers the chord names written in the score', () => {
    const chords = chordsOfScore({ ...score(chord(0, [48, 52, 55])), chords: [{ time: 0, name: 'Cadd9' }] });
    expect(chords.map((c) => chordName(c))).toEqual(['Cadd9']);
  });
});
