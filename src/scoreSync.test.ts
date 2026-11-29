import { describe, expect, it } from 'vitest';
import {
  barAt,
  mediaTimeAt,
  nearestBar,
  overallRate,
  rateForLength,
  rateForTempo,
  scoreTimeAt,
  syncStart,
  withAnchor,
  withRate,
  withStart,
  withoutAnchor,
  type ScoreSync,
} from './scoreSync';

describe('score sync', () => {
  it('maps with start and rate while fewer than two anchors exist', () => {
    const sync = withRate(withStart({ rate: 1, anchors: [] }, 4), 1.03);
    expect(syncStart(sync)).toBeCloseTo(4);
    expect(scoreTimeAt(sync, 4)).toBeCloseTo(0);
    expect(scoreTimeAt(sync, 104)).toBeCloseTo(103);
    expect(mediaTimeAt(sync, 103)).toBeCloseTo(104);
    // Before the start the notes are at negative score time (not yet playing).
    expect(scoreTimeAt(sync, 0)).toBeCloseTo(-4.12);
  });
  it('is piecewise linear between anchors and continues the outer tempo', () => {
    const sync: ScoreSync = {
      rate: 1,
      anchors: [
        { score: 0, media: 2 },
        { score: 10, media: 12 },
        { score: 20, media: 20 },
      ],
    };
    expect(scoreTimeAt(sync, 7)).toBeCloseTo(5);
    expect(scoreTimeAt(sync, 16)).toBeCloseTo(15);
    expect(scoreTimeAt(sync, 24)).toBeCloseTo(25);
    expect(scoreTimeAt(sync, 0)).toBeCloseTo(-2);
    expect(mediaTimeAt(sync, 15)).toBeCloseTo(16);
    expect(overallRate(sync)).toBeCloseTo(20 / 18);
    expect(withRate(sync, 1.5)).toBe(sync);
  });
  it('moves all anchors when the start changes', () => {
    const sync: ScoreSync = {
      rate: 1,
      anchors: [
        { score: 0, media: 2 },
        { score: 10, media: 12 },
      ],
    };
    const moved = withStart(sync, 5);
    expect(moved.anchors).toEqual([
      { score: 0, media: 5 },
      { score: 10, media: 15 },
    ]);
  });
  it('replaces anchors at the same score time and keeps the tempo when one is removed', () => {
    let sync: ScoreSync = { rate: 1, anchors: [] };
    sync = withAnchor(sync, { score: 0, media: 3 });
    sync = withAnchor(sync, { score: 100, media: 100 });
    sync = withAnchor(sync, { score: 100.01, media: 99 });
    expect(sync.anchors).toHaveLength(2);
    expect(overallRate(sync)).toBeCloseTo(100 / 96);
    const reduced = withoutAnchor(sync, 1);
    expect(reduced.anchors).toEqual([{ score: 0, media: 3 }]);
    expect(reduced.rate).toBeCloseTo(100 / 96);
  });
  it('ignores anchors that would run backwards in the recording', () => {
    const sync = withAnchor({ rate: 1, anchors: [{ score: 0, media: 10 }] }, { score: 5, media: 8 });
    expect(sync.anchors).toEqual([{ score: 0, media: 10 }]);
  });
  it('suggests rates from length and tempo', () => {
    expect(rateForLength(252, 249.3, 4.2)).toBeCloseTo(252 / 245.1);
    expect(rateForLength(10, 3, 4)).toBeNull();
    expect(rateForTempo(120, 123.4)).toBeCloseTo(123.4 / 120);
    // Detected in half time: use double.
    expect(rateForTempo(120, 61.7)).toBeCloseTo(123.4 / 120);
    expect(rateForTempo(120, null)).toBeNull();
  });
  it('finds the played bar for a score time', () => {
    const bars = [
      { time: 0, bar: 1 },
      { time: 2, bar: 2 },
      { time: 4, bar: 1 },
      { time: 6, bar: 2 },
    ];
    expect(barAt(bars, 4.5)).toEqual({ time: 4, bar: 1 });
    expect(barAt(bars, -1)).toBeNull();
    expect(nearestBar(bars, 5.2)).toEqual({ time: 6, bar: 2 });
  });
});
