import { expect, test } from 'vitest';
import { createPedalLearner, pedalPlace, pedalValue, type PedalProgress } from './expressionPedal';
import { normalizeMidiPrefs } from './midiControl';

const sweep = (from: number, to: number) =>
  Array.from({ length: 21 }, (_, i) => Math.round(from + ((to - from) * i) / 20));
function learn(values: number[], status = 0xb0, controller = 7): PedalProgress {
  const learner = createPedalLearner();
  let result: PedalProgress = { toe: false, pedal: null };
  for (const value of values) result = learner([status, controller, value]);
  return result;
}

test('a pedal is found from one movement forward and back', () => {
  expect(learn(sweep(0, 127))).toEqual({ toe: true, pedal: null });
  expect(learn([...sweep(0, 127), ...sweep(127, 0)], 0xb1).pedal).toEqual({
    channel: 2,
    controller: 7,
    heel: 3,
    toe: 124,
  });
});

test('a pedal that counts backwards or not to the end is learned as it is', () => {
  const pedal = learn([...sweep(110, 20), ...sweep(20, 110)]).pedal!;
  expect(pedal).toEqual({ channel: 1, controller: 7, heel: 108, toe: 22 });
  expect(pedalPlace(pedal, 127)).toBe(0);
  expect(pedalPlace(pedal, 65)).toBeCloseTo(0.5);
  expect(pedalPlace(pedal, 0)).toBe(1);
});

test('foot switches and small movements are no pedal', () => {
  expect(learn([127, 0, 127, 0, 127, 0]).pedal).toBeNull();
  expect(learn([...sweep(60, 80), ...sweep(80, 60)]).pedal).toBeNull();
  expect(learn([...sweep(0, 127), ...sweep(127, 0)], 0x90).pedal).toBeNull();
});

test('only the pedal’s own controller moves it', () => {
  const pedal = { channel: 2, controller: 7, heel: 0, toe: 127 };
  expect(pedalValue(pedal, [0xb1, 7, 64])).toBe(64);
  expect(pedalValue(pedal, [0xb0, 7, 64])).toBeNull();
  expect(pedalValue(pedal, [0xb1, 8, 64])).toBeNull();
  expect(pedalValue(null, [0xb1, 7, 64])).toBeNull();
});

test('the learned pedal is kept, a broken one is not', () => {
  const pedal = { channel: 1, controller: 7, heel: 3, toe: 124 };
  expect(normalizeMidiPrefs({ expression: pedal }).expression).toEqual(pedal);
  expect(normalizeMidiPrefs({}).expression).toBeNull();
  expect(normalizeMidiPrefs({ expression: { ...pedal, toe: 3 } }).expression).toBeNull();
  expect(normalizeMidiPrefs({ expression: { ...pedal, channel: 0 } }).expression).toBeNull();
});
