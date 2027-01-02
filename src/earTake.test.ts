import { expect, it } from 'vitest';
import {
  addReading,
  courseAt,
  courseLengths,
  labelOfStroke,
  nearOctave,
  newTake,
  nextNote,
  offBy,
  pitchAt,
  pitchRange,
  searchRange,
  soundingPitch,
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

it('shows the way to the notes wanted while searching', () => {
  const bent = note(0, {
    glide: [
      [0, 0],
      [1, 2],
    ],
  });
  expect([57, 60, 61, 62, 64].map((midi) => offBy(bent, midi))).toEqual([-3, 0, 0, 0, 2]);
  const { low, high } = searchRange([note(0), note(1, { midi: 67 })]);
  expect(low).toBeLessThan(58);
  expect(high).toBeGreaterThan(69);
  expect(courseLengths([note(0), note(1, { duration: 2 })])).toEqual([0.625, 1]);
  const pair = [note(0), note(1)];
  expect([-1, 0.25, 1, 1.25, 9].map((time) => courseAt(pair, time))).toEqual([
    { note: 0, way: 0 },
    { note: 0, way: 0.25 },
    { note: 1, way: 0 },
    { note: 1, way: 0.5 },
    { note: 1, way: 1 },
  ]);
  const take = newTake([]);
  expect(soundingPitch(take, 5)).toBeNull();
  addReading(take, 5, 60, []);
  expect(soundingPitch(take, 5)).toBe(60);
  expect(soundingPitch(take, 6)).toBeNull();
});

it('tells the note to play next: after a hit, and with the music after a miss', () => {
  const notes = [0, 0.25, 0.5].map((time) => ({ time, duration: 0.24 })) as EarNote[];
  const hit = (note: number) => ({ time: 0, midi: 60, kind: 'hit' as const, note });
  expect(nextNote({ notes, strokes: [] }, -1)).toBe(0);
  expect(nextNote({ notes, strokes: [hit(0)] }, 0.01)).toBe(1);
  expect(nextNote({ notes, strokes: [] }, 0.1)).toBe(0);
  expect(nextNote({ notes, strokes: [] }, 0.15)).toBe(1);
  expect(nextNote({ notes, strokes: [] }, 2)).toBe(-1);
});
