import { describe, expect, it } from 'vitest';
import {
  clampCents,
  normalizeLoopPractice,
  practiceFromState,
  practiceSummary,
  samePractice,
  stateFromPractice,
} from './loopPractice';
import { defaultCountIn } from './countIn';
import { defaultSpeedTrainer } from './speedTrainer';

const base = { speed: 1, semitones: 0, trainer: defaultSpeedTrainer, countIn: defaultCountIn };

it('stores the current tempo, pitch and count-in with a loop', () => {
  const practice = practiceFromState({
    ...base,
    speed: 0.75,
    semitones: -2,
    countIn: { enabled: true, bars: 2 },
  });
  expect(practice).toEqual({
    speed: 0.75,
    semitones: -2,
    trainer: defaultSpeedTrainer,
    countIn: { enabled: true, bars: 2 },
  });
  expect(stateFromPractice(practice).speed).toBe(0.75);
  expect(practiceSummary(practice)).toBe('75 % · −2 st · Count-in');
});

it('keeps the fixed tempo while the speed trainer raises the playback speed', () => {
  const trainer = { ...defaultSpeedTrainer, enabled: true, start: 0.6, target: 0.9 };
  const before = practiceFromState({ ...base, speed: 0.8 });
  const running = practiceFromState({ ...base, speed: 0.75, trainer }, before);
  expect(running.speed).toBe(0.8);
  expect(running.trainer.enabled).toBe(true);
  // Choosing the loop again starts the trainer from its start tempo, not from the last pass.
  expect(stateFromPractice(running).speed).toBe(0.6);
  expect(practiceSummary(running)).toBe('60 → 90 %');
  expect(samePractice(running, practiceFromState({ ...base, speed: 0.85, trainer }, running))).toBe(true);
});

it('repairs invalid or foreign values from older or edited files', () => {
  expect(normalizeLoopPractice(null)).toBeUndefined();
  expect(normalizeLoopPractice('fast')).toBeUndefined();
  const repaired = normalizeLoopPractice({
    speed: 9,
    semitones: -40.4,
    trainer: { enabled: 'yes', start: 1.5, target: 0.5, step: 3, every: 0 },
    countIn: { enabled: true, bars: 7 },
  })!;
  expect(repaired.speed).toBe(2);
  expect(repaired.semitones).toBe(-12);
  expect(repaired.trainer).toEqual({ enabled: false, start: 1.5, target: 1.5, step: 0.5, every: 1 });
  expect(repaired.countIn).toEqual({ enabled: true, bars: 2 });
  expect(practiceSummary(normalizeLoopPractice({}))).toBe('');
});

describe('fine tuning', () => {
  it('keeps whole cents within half a semitone', () => {
    expect(clampCents(-18.4)).toBe(-18);
    expect(clampCents(80)).toBe(50);
    expect(clampCents(-80)).toBe(-50);
    expect(clampCents(Number.NaN)).toBe(0);
  });
});
