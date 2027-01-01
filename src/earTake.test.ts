import { expect, it } from 'vitest';
import {
  labelOfStroke,
  nearOctave,
  newTake,
  pitchAt,
  pitchRange,
  wantedLevels,
  wantedPitch,
} from './earTake';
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
it('says how far off a stroke was, or which note it was', () => {
  const take = newTake([note(1)], 1, 0.5);
  const stroke = { time: 1.05, midi: 60, kind: 'hit' as const, note: 0 };
  expect(labelOfStroke(take, stroke)).toBe('+100');
  expect(labelOfStroke(take, { ...stroke, time: 0.98 })).toBe('−40');
  expect(labelOfStroke(take, { ...stroke, kind: 'wrong', midi: 62 })).toBe('D');
});
it('has a range and a place for every pitch, also with nothing to go by', () => {
  expect(pitchRange(newTake([]))).toEqual({ low: 53.5, high: 68.5 });
  const take = newTake([
    note(0, {
      glide: [
        [0, 0],
        [1, 2],
      ],
    }),
  ]);
  expect(pitchRange(take)).toEqual({ low: 58.5, high: 63.5 });
  expect([pitchAt(take, 0, 48), pitchAt(take, 0.5, null), pitchAt(newTake([]), 0, null)]).toEqual([
    60, 62, 60,
  ]);
});
