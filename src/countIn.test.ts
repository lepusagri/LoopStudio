import { describe, expect, it } from 'vitest';
import { countInPlan } from './countIn';

const rhythm = { bpm: 120, beatsPerBar: 4, beatUnit: 4, bars: null };

describe('countInPlan', () => {
  it('clicks one bar at the loop tempo and starts on the next beat', () => {
    const plan = countInPlan(rhythm, 1, 1)!;
    expect(plan.clicks.map((c) => c.time)).toEqual([0, 0.5, 1, 1.5]);
    expect(plan.clicks.map((c) => c.accent)).toEqual([true, false, false, false]);
    expect(plan.playAt).toBe(2);
  });

  it('slows down with the playback speed and accents each bar', () => {
    const plan = countInPlan(rhythm, 2, 0.5)!;
    expect(plan.clicks).toHaveLength(8);
    expect(plan.clicks[1].time).toBe(1);
    expect(plan.clicks.filter((c) => c.accent).map((c) => c.time)).toEqual([0, 4]);
    expect(plan.playAt).toBe(8);
  });

  it('starts the recording early so its first beat lands after the last click', () => {
    const plan = countInPlan({ ...rhythm, firstBeat: 0.3 }, 1, 1)!;
    expect(plan.playAt).toBeCloseTo(1.7);
    const late = countInPlan({ ...rhythm, firstBeat: 3 }, 1, 1)!;
    expect(late.clicks[0].time).toBeCloseTo(1);
    expect(late.playAt).toBeCloseTo(0);
  });

  it('uses the beat of the meter in 6/8 and needs a tempo', () => {
    const plan = countInPlan({ bpm: 120, beatsPerBar: 6, beatUnit: 8, bars: null }, 1, 1)!;
    expect(plan.clicks[1].time).toBe(0.25);
    expect(countInPlan({ ...rhythm, bpm: null }, 1, 1)).toBeNull();
    expect(countInPlan(undefined, 1, 1)).toBeNull();
  });
});
