import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EarSound } from './earAudio';
import { tuning } from './music';
import { currentNote, linesOf } from './rockerBoard';
import { RockerGame } from './rockerState';
import { scoreGrid, type EarNote } from './soloEar';

const E8 = 0.25;
const grid = scoreGrid(
  [0, 1, 2, 3].map((i) => ({ time: i * 8 * E8, bar: i + 1 })),
  { numerator: 4, denominator: 4 },
  120,
);
/** Sixteenths at 120 beats a minute. */
const notes: EarNote[] = Array.from({ length: 16 }, (_, i) => ({
  midi: tuning[1] + 5 + (i % 4),
  string: 1,
  fret: 5 + (i % 4),
  time: (i * E8) / 2,
  duration: 0.12,
  at: i / 2,
  length: 0.5,
  tied: false,
  along: [],
}));
const silent: EarSound = {
  resume() {},
  setTone() {},
  hold: () => null,
  thud() {},
  loading: () => null,
  now: () => performance.now() / 1000,
  latency: () => 0,
  pluck() {},
  chord() {},
  click() {},
  stop() {},
  close() {},
};
const play = (answer: 'tap' | 'guitar') => {
  const game = new RockerGame(
    { notes, grid, chords: [], strings: tuning, key: null, cuts: [0] },
    {
      help: 'names',
      length: 'medium',
      level: 'medium',
      answer,
      accuracy: 'loose',
      guitar: 'crunch',
      backing: 'clicks',
      autoListen: 0,
      reveal: 0,
      delay: { tap: 0, guitar: 0 },
      mode: 'beat',
      back: 'none',
      tempo: 100,
      listen: 100,
      strings: false,
      land: 'canyon',
      board: true,
      follow: true,
    },
    silent,
    () => {},
  );
  const begin = performance.now() + 250 - game.runUp * 1000;
  game.play();
  const until = (i: number) => vi.advanceTimersByTime(begin + notes[i].time * 1000 - performance.now());
  return { game, until };
};
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

describe('the board over the rocker', () => {
  it('writes the higher string above, a dead note with its string, and no sign of a miss', () => {
    expect(linesOf('G')).toEqual(['G']);
    expect(linesOf('?')).toEqual(['?']);
    expect(linesOf('F#↑!')).toEqual(['F#↑']);
    expect(linesOf('G C')).toEqual(['C', 'G']);
    expect(linesOf('x(D G)')).toEqual(['x', 'D G']);
  });
  it('goes on with the music even if nothing is played', () => {
    const { game, until } = play('guitar');
    until(0);
    expect(currentNote(game, performance.now())).toBe(0);
    until(5);
    expect(game.at).toBeLessThan(5);
    expect(currentNote(game, performance.now())).toBe(5);
  });
});

describe('a fast run', () => {
  it('loses only the notes that were missed, not the ones after them', () => {
    const { game, until } = play('tap');
    for (let i = 0; i < 16; i++) {
      until(i);
      if (i !== 4 && i !== 5) game.press(null, 0, true);
    }
    expect([game.at, [...game.missed]]).toEqual([16, [4, 5]]);
  });
});
