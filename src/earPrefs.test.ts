import { expect, it } from 'vitest';
import { fromStandard, shifted, type EarSolo } from './earGameState';
import { songShift } from './earPrefs';
import { tuning } from './music';

const solo = (by: number) =>
  ({ notes: [{ midi: 64 + by, along: [] }], chords: [], strings: tuning, key: null }) as unknown as EarSolo;

it('sounds like the song while the notes are those of a guitar in E', () => {
  // Written for C sharp, played on a guitar in E behind a pitch pedal.
  const retuned = fromStandard(tuning.map((open) => open - 3));
  const asked = shifted(solo(-3), retuned).notes[0].midi;
  expect(asked).toBe(64);
  expect(asked + songShift(retuned, 'standard', 0)).toBe(61);
});
it('follows the pitch the recording is played at', () => {
  // Written and recorded a semitone down, the recording raised to fit a guitar in E.
  expect(songShift(1, 'standard', 1)).toBe(0);
  expect(songShift(1, 'written', 0)).toBe(0);
  expect(songShift(0, 'standard', -2.3)).toBe(-2);
});
