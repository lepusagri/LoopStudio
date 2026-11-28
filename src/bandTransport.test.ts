import { describe, expect, it } from 'vitest';
import {
  anchorFrom,
  anchorNeeded,
  correctionFor,
  deviation,
  expectedPosition,
  foldLoop,
  parseAnchor,
  type Anchor,
} from './bandTransport';

const playing: Anchor = { key: 'k', T: 10_000, P: 5, rate: 1, playing: true, loop: null };

describe('expected position', () => {
  it('runs on from the anchor at the anchor rate', () => {
    expect(expectedPosition(playing, 12_000)).toBe(7);
    expect(expectedPosition({ ...playing, rate: 0.5 }, 12_000)).toBe(6);
  });
  it('waits at P before a start in the future and stays at P while paused', () => {
    expect(expectedPosition(playing, 9_000)).toBe(5);
    expect(expectedPosition({ ...playing, playing: false }, 99_000)).toBe(5);
  });
  it('continues from A after B', () => {
    const loop = { a: 4, b: 6 };
    expect(foldLoop(6.5, loop)).toBeCloseTo(4.5);
    expect(expectedPosition({ ...playing, loop }, 13_000)).toBeCloseTo(4); // 5 + 3 = 8 → 4
  });
});

describe('slave correction', () => {
  it('leaves small deviations alone, evens out medium ones, jumps for large ones', () => {
    expect(correctionFor(0.01, false)).toEqual({ rate: 1, jump: false });
    expect(correctionFor(0.03, false)).toEqual({ rate: 1.02, jump: false });
    expect(correctionFor(-0.03, false)).toEqual({ rate: 0.98, jump: false });
    expect(correctionFor(0.2, false)).toEqual({ rate: 1.03, jump: false });
    expect(correctionFor(0.3, false).jump).toBe(true);
  });
  it('keeps evening out until it is close', () => {
    expect(correctionFor(0.012, true).rate).not.toBe(1);
    expect(correctionFor(0.005, true).rate).toBe(1);
  });
  it('takes the short way round a loop', () => {
    const loop = { a: 10, b: 20 };
    expect(deviation(10.02, 19.99, loop)).toBeCloseTo(0.03);
    expect(deviation(19.99, 10.01, loop)).toBeCloseTo(-0.02);
    expect(deviation(15, 12, null)).toBe(3);
  });
});

describe('master anchors', () => {
  const state = { key: 'k', playing: true, position: 5, rate: 1, loop: null };
  it('sends one when playback changes', () => {
    const last = anchorFrom(state, 10_000);
    expect(anchorNeeded(null, state, 10_000)).toBe(true);
    expect(anchorNeeded(last, { ...state, position: 5.5 }, 10_500)).toBe(false);
    expect(anchorNeeded(last, { ...state, playing: false, position: 5.5 }, 10_500)).toBe(true);
    expect(anchorNeeded(last, { ...state, rate: 0.8, position: 5.5 }, 10_500)).toBe(true);
    expect(anchorNeeded(last, { ...state, position: 30 }, 10_500)).toBe(true);
    expect(anchorNeeded(last, { ...state, loop: { a: 1, b: 9 }, position: 5.5 }, 10_500)).toBe(true);
    expect(anchorNeeded(last, { ...state, key: 'other', position: 5.5 }, 10_500)).toBe(true);
  });
  it('refreshes every two seconds while playing, not while paused', () => {
    const last = anchorFrom(state, 10_000);
    expect(anchorNeeded(last, { ...state, position: 7.1 }, 12_100)).toBe(true);
    const paused = anchorFrom({ ...state, playing: false }, 10_000);
    expect(anchorNeeded(paused, { ...state, playing: false }, 60_000)).toBe(false);
  });
});

describe('anchor from the hub', () => {
  it('accepts a valid anchor and rejects broken ones', () => {
    expect(parseAnchor({ type: 'anchor', ...playing, loop: { a: 1, b: 2 }, seq: 4 })).toEqual({
      ...playing,
      loop: { a: 1, b: 2 },
      seq: 4,
    });
    expect(parseAnchor({ ...playing, loop: { a: 3, b: 2 } })!.loop).toBeNull();
    expect(parseAnchor({ ...playing, rate: 0 })).toBeNull();
    expect(parseAnchor({ ...playing, T: 'x' })).toBeNull();
  });
});
