import { describe, expect, it } from 'vitest';
import { hearChord, otherFrets, type Chord } from './doubleStop';
import { NoteListener, type HeardNote } from './noteListener';
import { frequencyOf } from './tuner';

/** The partials of strings sounding together, each fading towards the top. */
const ring = (...strings: number[]): [number, number][] =>
  strings
    .flatMap((midi, i) =>
      [1, 0.6, 0.35, 0.2, 0.1].map((share, k): [number, number] => [
        frequencyOf(midi) * (k + 1),
        share * (1 - i * 0.2),
      ]),
    )
    .sort((a, b) => b[1] - a[1]);
const third: Chord = [{ midi: 66 }, { midi: 62 }];
/** As in Highway to Hell: both strings are bent a half step. */
const bent: Chord = [
  { midi: 66, bend: 1 },
  { midi: 62, bend: 1 },
];

describe('two strings together', () => {
  it.each([3, 4, 5, 7, 8, 9])('hears both strings %i half steps apart', (apart) => {
    const chord = [{ midi: 60 + apart }, { midi: 60 }];
    expect(hearChord(ring(60, 60 + apart), chord).heard).toEqual([true, true]);
    expect(hearChord(ring(60), chord).heard).toEqual([false, true]);
    expect(hearChord(ring(60 + apart), chord).heard).toEqual([true, false]);
  });
  it('follows a bend of both, and of one alone', () => {
    for (const up of [0, 0.5, 1]) expect(hearChord(ring(62 + up, 66 + up), bent).bent).toBeCloseTo(up, 0.5);
    const one = [{ midi: 62, bend: 2 }, { midi: 67 }];
    expect(hearChord(ring(64, 67), one).bent).toBeCloseTo(1, 1);
  });
  it('is not taken in by the frets beside', () => {
    expect(otherFrets(ring(62, 66), third, 0)).toBe(false);
    expect(otherFrets(ring(63, 67), third, 0)).toBe(true);
    expect(otherFrets(ring(63, 66), third, 0)).toBe(true);
  });
});

/** What the listener makes of it: the strings sounding after a stroke, every 16 ms. */
function listen(wanted: Chord[], strings: (ms: number) => number[]) {
  const listener = new NoteListener(),
    notes: HeardNote[] = [],
    pitches: (number | null)[] = [];
  for (let ms = 16; ms < 900; ms += 16) {
    const sound = strings(ms);
    const note = listener.feed(
      {
        // One string has a pitch, two have none.
        hz: sound.length === 1 ? frequencyOf(sound[0]) : null,
        clarity: 0.9,
        levelDb: -20,
        strokeMs: ms === 16 ? 10 : null,
        peaks: ring(...sound),
      },
      ms,
      wanted,
    );
    if (note) notes.push(note);
    pitches.push(listener.pitch);
  }
  return { notes, pitches };
}
describe('hearing double stops from the guitar', () => {
  it('gives one note for both strings, at the time of the stroke', () => {
    const { notes } = listen([third], () => [62, 66]);
    expect(notes).toEqual([{ midi: 66, time: 6, legato: false, chord: true }]);
  });
  it('follows both strings up and down again', () => {
    const { notes, pitches } = listen([bent], (ms) => {
      const up = ms < 300 ? 0 : ms < 600 ? 1 : 0;
      return [62 + up, 66 + up];
    });
    expect(notes.map((note) => note.midi)).toEqual([66, 67, 66]);
    expect(Math.max(...pitches.map((pitch) => pitch ?? 0))).toBeCloseTo(67, 0);
  });
  it('believes a single string when only one was struck', () => {
    const { notes } = listen([third], () => [66]);
    expect(notes.map(({ midi, chord }) => [midi, chord])).toEqual([[66, undefined]]);
  });
});
