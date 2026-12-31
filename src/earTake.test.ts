import { expect, it } from 'vitest';
import { nearOctave, newTake, wantedLevels, wantedPitch } from './earTake';
import type { EarNote } from './soloEar';

const note = (time: number, more: Partial<EarNote> = {}): EarNote => ({
  midi: 60,
  string: 1,
  fret: 1,
  time,
  duration: 0.5,
  at: 0,
  length: 1,
  tied: false,
  along: [],
  ...more,
});

it('knows the pitch wanted along a bend', () => {
  const bent = note(0, {
    glide: [
      [0, 0],
      [0.5, 2],
    ],
  });
  expect([0, 0.25, 0.5, 1].map((part) => wantedPitch(bent, part))).toEqual([60, 61, 62, 62]);
  expect(wantedPitch(note(0), 0.7)).toBe(60);
});
it('draws a fading level for every note, up to the next one', () => {
  const levels = wantedLevels(newTake([note(0), note(0.4)], 1, 0.5), -10);
  expect(levels.map((item) => item[0])).toEqual([0, 0, 0.4, 0.4, 0.4, 0.4, 0.9, 0.9]);
  expect(levels[1][1]).toBe(-10);
  expect(levels[2][1]).toBeLessThan(-15);
});
it('puts a pitch into the octave wanted', () => {
  expect([nearOctave(48, 61), nearOctave(74, 61), nearOctave(62.5, 61)]).toEqual([60, 62, 62.5]);
});
