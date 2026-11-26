import { describe, expect, it } from 'vitest';
import { emptyScoreBars, emptyScoreDocument } from './emptyScore';

describe('emptyScoreBars', () => {
  it('uses the loop bar count, else the loop length, else four bars', () => {
    expect(emptyScoreBars(10, { bpm: 90, beatsPerBar: 3, beatUnit: 4, bars: 6 })).toBe(6);
    // 4/4 at 120 BPM: two seconds per bar.
    expect(emptyScoreBars(8.2, null)).toBe(4);
    expect(emptyScoreBars(16, { bpm: 120, beatsPerBar: 4, beatUnit: 4, bars: null })).toBe(8);
    expect(emptyScoreBars(null, null)).toBe(4);
    expect(emptyScoreBars(0.2, null)).toBe(1);
  });
});

describe('emptyScoreDocument', () => {
  it('creates an editable GP7 guitar score without notes on the loop grid', async () => {
    const doc = await emptyScoreDocument({
      name: 'Riff',
      trackName: 'Guitar',
      seconds: 6,
      rhythm: { bpm: 90, beatsPerBar: 3, beatUnit: 4, bars: null },
    });
    expect(doc.gpFormat).toBe('gp7');
    expect(doc.gp?.byteLength).toBeGreaterThan(0);
    expect(doc.notes).toHaveLength(0);
    expect(doc.tracks.map((t) => t.name)).toEqual(['Guitar']);
    expect(doc.bpm).toBe(90);
    expect(doc.meter).toEqual({ numerator: 3, denominator: 4 });
    // 6 s at 90 BPM in 3/4 = 3 bars of 2 s.
    expect(doc.barCount).toBe(3);
    expect(doc.duration).toBeCloseTo(6, 1);
  });
});
