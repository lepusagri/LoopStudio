import { expect, it } from 'vitest';
import {
  createMeter,
  dbToFader,
  faderToDb,
  formatDb,
  meterShare,
  QUIET_AFTER_MS,
  roundLevel,
  stepMeter,
  toDb,
} from './chainLevels';

it('puts 0 dB at three quarters of the fader and finds every value again', () => {
  expect(dbToFader(0)).toBe(0.75);
  expect(dbToFader(-60)).toBe(0);
  expect(dbToFader(24)).toBe(1);
  for (let db = -60; db <= 24; db += 0.5) expect(roundLevel(faderToDb(dbToFader(db)))).toBe(db);
  expect(faderToDb(-1)).toBe(-60);
  expect(faderToDb(2)).toBe(24);
});

it('keeps levels in half decibels within the range, without a negative zero', () => {
  expect(roundLevel(-6.2)).toBe(-6);
  expect(roundLevel(-90)).toBe(-60);
  expect(roundLevel(40)).toBe(24);
  expect(Object.is(roundLevel(-0.1), 0)).toBe(true);
  expect(formatDb(-6)).toBe('−6.0 dB');
  expect(formatDb(3.5)).toBe('+3.5 dB');
  expect(formatDb(0)).toBe('0.0 dB');
});

it('turns peaks into decibels and a share of the meter', () => {
  expect(toDb(1)).toBe(0);
  expect(toDb(0.5)).toBeCloseTo(-6.02, 2);
  expect(toDb(0)).toBe(-90);
  expect(meterShare(-60)).toBe(0);
  expect(meterShare(-30)).toBe(0.5);
  expect(meterShare(6)).toBe(1);
});

it('rises at once, falls slowly, holds the peak and keeps "clip"', () => {
  const meter = createMeter();
  stepMeter(meter, -10, 0);
  expect(meter.value).toBe(-10);
  stepMeter(meter, -90, 500);
  expect(meter.value).toBe(-28);
  expect(meter.hold).toBe(-10);
  stepMeter(meter, -90, 2000);
  expect(meter.hold).toBeLessThan(-10);
  expect(meter.clip).toBe(false);
  stepMeter(meter, 0, 2100);
  stepMeter(meter, -90, 9000);
  expect(meter.clip).toBe(true);
});

it('calls an input quiet only after a while of quiet playing', () => {
  const quiet = createMeter();
  for (let now = 0; now <= QUIET_AFTER_MS; now += 100) stepMeter(quiet, -35, now);
  expect(quiet.quiet).toBe(true);
  stepMeter(quiet, -12, QUIET_AFTER_MS + 100);
  expect(quiet.quiet).toBe(false);
  // Nobody plays: hum alone is no reason to turn up the gain.
  const silent = createMeter();
  for (let now = 0; now <= 2 * QUIET_AFTER_MS; now += 100) stepMeter(silent, -70, now);
  expect(silent.quiet).toBe(false);
});
