import { describe, expect, it } from 'vitest';
import { barIndexAt, chartBars } from './barChart';
import type { ChordEvent } from './chords';
import type { TimedLine } from './lyrics';

const bars = [0, 2, 4, 6].map((time, i) => ({ time, bar: i + 1 }));
const G: Omit<ChordEvent, 'time'> = { root: 7, suffix: '' };
const C: Omit<ChordEvent, 'time'> = { root: 0, suffix: '' };
const D: Omit<ChordEvent, 'time'> = { root: 2, suffix: '' };
const line = (words: [string, number][]): TimedLine => ({
  start: words[0][1],
  end: words[words.length - 1][1] + 0.5,
  words: words.map(([text, start], i) => ({ text, start, end: words[i + 1]?.[1] ?? start + 0.5 })),
  text: words.map(([text]) => text).join(' '),
  ended: false,
});

describe('chartBars', () => {
  it('carries a chord into the following bars and marks repeats', () => {
    const chart = chartBars(bars, 8, [{ time: 0, ...G }], [], (t) => t);
    expect(chart.map((bar) => bar.chords.map((chord) => chord.name))).toEqual([['G'], ['G'], ['G'], ['G']]);
    expect(chart.map((bar) => bar.repeat)).toEqual([false, true, true, true]);
  });

  it('places a change inside a bar by its share of the bar', () => {
    const chart = chartBars(
      bars,
      8,
      [
        { time: 0, ...G },
        { time: 3, ...C },
        { time: 4, ...D },
      ],
      [],
      (t) => t,
    );
    expect(chart[1].chords).toEqual([
      { name: 'G', at: 0 },
      { name: 'C', at: 0.5 },
    ]);
    expect(chart[1].repeat).toBe(false);
    expect(chart[2].chords).toEqual([{ name: 'D', at: 0 }]);
  });

  it('counts a change just before the downbeat as on it', () => {
    const chart = chartBars(
      bars,
      8,
      [
        { time: 0, ...G },
        { time: 3.97, ...C },
      ],
      [],
      (t) => t,
    );
    expect(chart[1].chords.map((chord) => chord.name)).toEqual(['G']);
    expect(chart[2].chords.map((chord) => chord.name)).toEqual(['C']);
  });

  it('transposes the chord names', () => {
    const chart = chartBars(bars, 8, [{ time: 0, ...G }], [], (t) => t, 2);
    expect(chart[0].chords[0].name).toBe('A');
  });

  it('puts the words into the bar they start in, in score time', () => {
    const lines = [
      line([
        ['Driving', 1],
        ['down', 2.5],
        ['the', 3],
      ]),
      line([['road', 5.98]]),
    ];
    // The recording runs one second ahead of the score.
    const chart = chartBars(bars, 8, [], lines, (t) => t - 1);
    expect(chart.map((bar) => bar.words)).toEqual(['Driving down', 'the', 'road', '']);
    expect(chart.every((bar) => bar.chords.length === 0)).toBe(true);
  });
});

describe('barIndexAt', () => {
  it('finds the bar that holds a time', () => {
    const chart = chartBars(bars, 8, [], [], (t) => t);
    expect(barIndexAt(chart, -1)).toBe(-1);
    expect(barIndexAt(chart, 0)).toBe(0);
    expect(barIndexAt(chart, 5.9)).toBe(2);
    expect(barIndexAt(chart, 9)).toBe(3);
  });
});
