import { describe, expect, it } from 'vitest';
import type { AnalysisResult, Stem } from './analysis';
import type { ScoreDocument } from './ScoreStudio';
import {
  autoSyncBody,
  autoSyncScore,
  autoSyncSource,
  compareSyncs,
  checkPlaces,
  syncFromResult,
  type AutoSyncResult,
} from './scoreAutoSync';

const doc = (tracks: ScoreDocument['tracks']): ScoreDocument => ({
  id: 'score',
  name: 'Song',
  notes: [
    { midi: 52, time: 0, duration: 1, velocity: 0.8, track: 0 },
    { midi: 36, time: 0, duration: 0.1, velocity: 1, track: 1 },
  ],
  tracks,
  duration: 8,
  bpm: 120,
  meter: { numerator: 4, denominator: 4 },
});
const guitarAndDrums = doc([
  { id: 0, name: 'Rhythmusgitarre', count: 1 },
  { id: 1, name: 'Drums', count: 1, percussion: true },
]);
const stem = (id: number, source: string, audioOffset = 0): Stem => ({
  id,
  source,
  name: source,
  path: `/stems/${source}.ogg`,
  audioOffset,
  notes: [],
  rms: 0.1,
  warning: null,
});
const song = (start: number, end: number, stems: Stem[]) =>
  ({ start, end, stems }) as unknown as AnalysisResult;
const url = (path: string) => `asset://${path}`;

describe('automatic score sync', () => {
  it('listens to the matching stems and the drums when they cover the whole song', () => {
    const stems = [stem(0, 'drums'), stem(1, 'bass'), stem(3, 'vocals'), stem(4, 'guitar')];
    const source = autoSyncSource(guitarAndDrums, 'rec.mp3', song(0, 200, stems), 200, url);
    expect(source.tonal).toEqual(['asset:///stems/guitar.ogg']);
    expect(source.rhythm).toEqual(['asset:///stems/drums.ogg']);
    expect(source.offset).toBe(0);
    expect(source.stems).toEqual(['guitar', 'drums']);
  });

  it('falls back to the recording when the stems cover only a passage', () => {
    const source = autoSyncSource(guitarAndDrums, 'rec.mp3', song(30, 60, [stem(4, 'guitar')]), 200, url);
    expect(source).toMatchObject({ tonal: ['rec.mp3'], rhythm: [], offset: 0 });
  });

  it('takes the singing only for a score with a vocal part, and the drums always', () => {
    const onlyGuitar = doc([{ id: 0, name: 'Guitar', count: 1 }]);
    const stems = [stem(0, 'drums'), stem(3, 'vocals'), stem(4, 'guitar')];
    const plain = autoSyncSource(onlyGuitar, 'rec.mp3', song(0, 200, stems), 200, url);
    expect(plain.tonal).toEqual(['asset:///stems/guitar.ogg']);
    expect(plain.rhythm).toEqual(['asset:///stems/drums.ogg']);
    const sung = doc([
      { id: 0, name: 'Guitar', count: 1 },
      { id: 1, name: 'Voice', count: 1 },
    ]);
    expect(autoSyncSource(sung, 'rec.mp3', song(0, 200, stems), 200, url).tonal).toEqual([
      'asset:///stems/vocals.ogg',
      'asset:///stems/guitar.ogg',
    ]);
  });

  it('marks drum notes and lists the bars', () => {
    const score = autoSyncScore(guitarAndDrums, true);
    expect(score.notes.map((n) => n.percussion)).toEqual([false, true]);
    expect(score.bars).toEqual([0, 2, 4, 6]);
    expect(score.rhythmIsDrums).toBe(true);
    expect(score.beatsPerBar).toBe(4);
  });

  it('packs header and both signals into one body', () => {
    const body = autoSyncBody(
      autoSyncScore(guitarAndDrums, false),
      new Float32Array([0.5, -0.5]),
      new Float32Array([1]),
    );
    const view = new DataView(body);
    const length = view.getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(body, 4, length)));
    expect(header).toMatchObject({ tonal: 2, rhythm: 1 });
    expect(view.getFloat32(4 + length, true)).toBe(0.5);
    expect(view.getFloat32(4 + length + 8, true)).toBe(1);
  });

  it('turns the found anchors into a sync in song time and compares it with one made by hand', () => {
    const result: AutoSyncResult = {
      anchors: [
        { score: 0, media: 1, similarity: 0.9, snapped: true, placed: 'beat', sure: true },
        { score: 2, media: 3.1, similarity: 0.9, snapped: true, placed: 'beat', sure: true },
        { score: 4, media: 5.2, similarity: 0.9, snapped: false, placed: 'estimate', sure: false },
        { score: 6, media: 7.3, similarity: 0.9, snapped: true, placed: 'hand', sure: true },
      ],
      transpose: 0,
      tuningCents: 0,
      similarity: 0.9,
      onBeats: true,
      gaps: [],
      mediaStart: 1,
      mediaEnd: 9.4,
      frameSeconds: 0.046,
    };
    const hand = [{ score: 6, media: 9.3 }];
    const auto = syncFromResult(result, { offset: 2, stems: ['guitar', 'drums'] }, hand);
    expect(auto.auto).toMatchObject({
      fixed: hand,
      check: [{ score: 4, reason: 'noBeat' }],
      stems: ['guitar', 'drums'],
      onBeats: true,
    });
    expect(
      checkPlaces(
        auto,
        [0, 2, 4, 6].map((time, i) => ({ time, bar: i + 1 })),
      ),
    ).toEqual([{ fromBar: 3, toBar: 3, score: 4, reason: 'noBeat' }]);
    expect(auto.anchors[0]).toEqual({ score: 0, media: 3 });
    expect(auto.rate).toBeCloseTo(6 / 6.3);
    const manual = {
      rate: 1,
      anchors: [
        { score: 0, media: 3 },
        { score: 6, media: 9.25 },
      ],
    };
    const { rows, summary } = compareSyncs(guitarAndDrums, manual, auto);
    expect(rows.map((r) => r.bar)).toEqual([1, 2, 3, 4]);
    expect(rows[3].differenceMs).toBe(50);
    expect(summary?.maxMs).toBe(50);
    expect(summary?.within50).toBe(1);
  });
});

describe('an old A/B link over the whole recording', () => {
  it('gives way to a whole-song sync, a link to a passage does not', async () => {
    const { supersededAlignment } = await import('./scoreTransport');
    const whole = { scoreStart: 0, scoreEnd: 182, mediaStart: 0, mediaEnd: 209.2 };
    expect(supersededAlignment(whole, true, 209.22)).toBe(true);
    expect(supersededAlignment(whole, false, 209.22)).toBe(false);
    expect(supersededAlignment({ ...whole, mediaStart: 30, mediaEnd: 60 }, true, 209.22)).toBe(false);
  });
});
