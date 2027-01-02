import { expect, it, vi } from 'vitest';
import { progressOf } from './earPrefs';
import { learnedIn, nextPace, startPace } from './earProgress';

it('several pieces go up to the original tempo, and it never gets slower than the start', () => {
  let pace = startPace('0-3');
  expect(nextPace(nextPace(pace, false, false).pace, false, false).pace.tempo).toBe(60);
  for (const tempo of [70, 80, 90, 100]) {
    pace = nextPace(pace, true, false).pace;
    expect(pace.tempo).toBe(tempo);
  }
  expect(nextPace(pace, true, false).change).toBe('reached');
});
it('counts each piece of a longer pass by itself', () => {
  const edge = (piece: number) => piece * 4;
  expect(learnedIn({ from: 0, to: 3 }, edge, (note) => note === 5, 3, 'normal')).toEqual([0, 2]);
  expect(learnedIn({ from: 0, to: 1 }, edge, () => false, 3, 'normal')).toEqual([]);
});
it('keeps what is learned for a solo split the same way', () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  progressOf('a').save([0, 4, 8], [2, 0]);
  expect(progressOf('a').load([0, 4, 8])).toEqual([2, 0]);
  expect([progressOf('a').load([0, 8]), progressOf('b').load([0, 4, 8])]).toEqual([[], []]);
  vi.unstubAllGlobals();
});
