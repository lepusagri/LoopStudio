import { describe, expect, it } from 'vitest';
import { automaticStemForScoreTrack, scoreTrackForStem, stemForScoreTrack, trackKind } from './analysisTrack';
import type { ScoreDocument } from './ScoreStudio';
import type { AnalysisResult } from './analysis';
const result: AnalysisResult = {
  version: 2,
  start: 1,
  end: 5,
  stems: [
    { id: 4, source: 'guitar', name: 'Gitarre', path: 'guitar.wav', notes: [], rms: 0.1, warning: null },
  ],
};
const doc: ScoreDocument = {
  id: 'score',
  name: 'Loop',
  duration: 4,
  bpm: 120,
  notes: [],
  tracks: [
    { id: 0, name: 'Bass', count: 8 },
    { id: 1, name: 'Gitarre', count: 23 },
  ],
  origin: { kind: 'analysis', start: 1, end: 5, trackIds: [1, 4] },
};
it('maps Demucs guitar ID 4 to GP track 1 instead of treating the stem ID as a score index', () => {
  expect(scoreTrackForStem(doc, result, 4)).toBe(1);
  expect(stemForScoreTrack(doc, result, 1)).toBe(4);
  expect(
    scoreTrackForStem(
      { ...doc, tracks: [doc.tracks[0]], origin: { ...doc.origin!, trackIds: [1] } },
      result,
      4,
    ),
  ).toBeNull();
  expect(scoreTrackForStem(doc, { ...result, end: 6 }, 4)).toBeNull();
});
it('does not replace an imported score view with unrelated raw stem IDs', () => {
  expect(scoreTrackForStem({ ...doc, origin: { kind: 'import' } }, result, 4)).toBe(1);
  expect(stemForScoreTrack({ ...doc, origin: { kind: 'import' } }, result, 1)).toBe(4);
  expect(
    scoreTrackForStem(
      {
        ...doc,
        name: 'Tabs · erkannte Tabs.gp',
        tracks: [{ id: 0, name: 'Tab', count: 8 }],
        origin: { kind: 'import' },
      },
      result,
      4,
    ),
  ).toBe(0);
});
it('highlights the guitar mixer channel for an additional guitar voice in the score', () => {
  expect(
    stemForScoreTrack(
      {
        ...doc,
        tracks: [...doc.tracks, { id: 2, name: 'Gitarre · Stimme 2', count: 3 }],
        origin: { ...doc.origin!, trackIds: [1, 4, 4] },
      },
      result,
      2,
    ),
  ).toBe(4);
});

describe('imported Guitar Pro tracks', () => {
  const six: AnalysisResult = {
    version: 2,
    start: 0,
    end: 200,
    stems: (['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const).map((source, id) => ({
      id,
      source,
      name: source,
      path: `${source}.wav`,
      notes: [],
      rms: 0.1,
      warning: null,
    })),
  };
  const song = (tracks: ScoreDocument['tracks']): ScoreDocument => ({
    ...doc,
    tracks,
    origin: { kind: 'import' },
  });

  it('lets rhythm and lead guitar share the guitar stem', () => {
    const score = song([
      { id: 0, name: 'Rhythm Guitar', count: 10 },
      { id: 1, name: 'Lead Guitar', count: 10 },
    ]);
    expect(stemForScoreTrack(score, six, 0)).toBe(4);
    expect(stemForScoreTrack(score, six, 1)).toBe(4);
    expect(scoreTrackForStem(score, six, 4)).toBe(0);
  });

  it('understands German names and does not take a voice number for singing', () => {
    const score = song([
      { id: 0, name: 'Schlagzeug', count: 10 },
      { id: 1, name: 'Bassgitarre', count: 10 },
      { id: 2, name: 'Gitarre · Stimme 2', count: 10 },
      { id: 3, name: 'Gesang', count: 10 },
      { id: 4, name: 'Klavier', count: 10 },
    ]);
    expect([0, 1, 2, 3, 4].map((t) => stemForScoreTrack(score, six, t))).toEqual([0, 1, 4, 3, 5]);
  });

  it('falls back to the drum staff and the instrument of unnamed tracks', () => {
    const score = song([
      { id: 0, name: 'Track 1', count: 10, percussion: true },
      { id: 1, name: 'Track 2', count: 10, program: 33 },
      { id: 2, name: 'Track 3', count: 10, program: 29 },
      { id: 3, name: 'Track 4', count: 10, program: 48 },
      { id: 4, name: 'Track 5', count: 10 },
    ]);
    expect([0, 1, 2, 3, 4].map((t) => stemForScoreTrack(score, six, t))).toEqual([0, 1, 4, 2, null]);
  });

  it('classifies tracks', () => {
    expect(trackKind({ id: 0, name: 'Lead Vocals', count: 1 })).toBe('vocals');
    expect(trackKind({ id: 0, name: 'Bass Drum', count: 1 })).toBe('drums');
    expect(trackKind({ id: 0, name: 'Flute', count: 1, program: 73 })).toBe('other');
  });
});

describe('stems chosen by hand', () => {
  const stems: AnalysisResult = {
    version: 2,
    start: 0,
    end: 200,
    stems: (['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const).map((source, id) => ({
      id,
      source,
      name: source,
      path: `${source}.wav`,
      notes: [],
      rms: 0.1,
      warning: null,
    })),
  };
  const score: ScoreDocument = {
    ...doc,
    origin: { kind: 'import' },
    tracks: [
      { id: 0, name: 'Gitarre', count: 1 },
      { id: 1, name: 'Synth Lead', count: 1 },
      { id: 2, name: 'Flöte', count: 1 },
    ],
    stemMap: { 1: 4, 2: null },
  };
  it('take precedence over the automatic choice, also with no stem at all', () => {
    expect(stemForScoreTrack(score, stems, 1)).toBe(4);
    expect(stemForScoreTrack(score, stems, 2)).toBeNull();
    expect(automaticStemForScoreTrack(score, stems, 1)).toBeNull();
  });
  it('make a hand-assigned track stand for its stem, ahead of automatic ones', () => {
    expect(scoreTrackForStem(score, stems, 4)).toBe(1);
    expect(scoreTrackForStem({ ...score, stemMap: { 0: 5 } }, stems, 4)).toBeNull();
  });
});
