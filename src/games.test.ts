import { expect, test } from 'vitest';
import { currentPassage, firstPassage, gamePassages, stripRows, wholeSong } from './games';
import type { Loop, Note } from './music';
import type { ScoreDocument } from './ScoreStudio';

const note = (track: number, time: number, midi = 60): Note => ({
  midi,
  time,
  duration: 0.4,
  velocity: 0.8,
  track,
});
/** 20 bars of 2 s: the own track plays chords up to bar 10, the solo track from there. */
const doc = {
  id: 'd',
  name: 'Song',
  bpm: 120,
  meter: { numerator: 4, denominator: 4 },
  duration: 40,
  tracks: [
    { id: 0, name: 'Rhythm', count: 1 },
    { id: 1, name: 'Lead', count: 1 },
  ],
  notes: [
    ...Array.from({ length: 20 }, (_, i) => [note(0, i, 40), note(0, i, 47)]).flat(),
    ...Array.from({ length: 20 }, (_, i) => note(1, 20 + i, 70 + (i % 5))),
  ],
  solo: { track: 1, lead: 1, sections: [{ id: 's1', from: 11, to: 14 }] },
} as unknown as ScoreDocument;
const loop = (id: string, start: number, end: number) => ({ id, name: id, start, end }) as Loop;
const given = {
  doc,
  track: 0,
  loops: [loop('late', 23, 27), loop('riff', 5, 9)],
  a: null as number | null,
  b: null as number | null,
  valid: false,
  synced: true,
  // The recording starts one second before the score.
  toScore: (time: number) => time - 1,
  toMedia: (time: number) => time + 1,
};

test('loops and solos become passages of the recording and of the score', () => {
  const found = gamePassages(given);
  expect(found.map((item) => [item.id, item.kind, item.track])).toEqual([
    ['loop-riff', 'loop', 0],
    // The own track rests there, so the solo is played.
    ['loop-late', 'loop', 1],
    ['s1', 'solo', 1],
  ]);
  expect(found[0]).toMatchObject({ start: 5, end: 9, from: 4, to: 8 });
  expect(found[2]).toMatchObject({ start: 21, end: 29, from: 20, to: 28 });
});

test('A and B without a saved loop are a passage of their own', () => {
  const set = { a: 2, b: 4, valid: true };
  const found = gamePassages({ ...given, ...set });
  expect(found[0]).toMatchObject({ id: 'range', start: 2, from: 1, track: 0 });
  expect(currentPassage(found, { ...set, selectedId: null })?.id).toBe('range');
  const same = gamePassages({ ...given, a: 5, b: 9, valid: true });
  expect(same.some((item) => item.kind === 'range')).toBe(false);
  expect(currentPassage(same, { a: 5, b: 9, selectedId: 'riff' })?.id).toBe('loop-riff');
});

test('the games start with the loop being practised, else with the first solo', () => {
  const found = gamePassages(given);
  const [riff, , solo] = found;
  expect(firstPassage(found, riff, true, false)).toBe(riff);
  expect(firstPassage(found, riff, false, false)).toBe(solo);
  expect(firstPassage(found, null, false, true)).toBe(solo);
  const loops = found.slice(0, 2);
  // Without either it is the whole song, in every game.
  expect(firstPassage(loops, loops[1], false, false)).toBeNull();
  expect(firstPassage(loops, null, false, true)).toBeNull();
  expect(wholeSong(doc, 0, 41)).toMatchObject({ kind: 'song', end: 41, from: 0, track: 0 });
});

test('a loop whose notes are not known only works in the note lane', () => {
  const found = gamePassages({ ...given, synced: false });
  expect(found.map((item) => !!item.unsynced)).toEqual([true, true, false]);
  expect(firstPassage(found, found[0], true, false)?.id).toBe('s1');
  expect(firstPassage(found, found[0], true, true)?.id).toBe('loop-riff');
});

test('overlapping loops get rows of their own', () => {
  const found = gamePassages({ ...given, loops: [loop('a', 0, 5), loop('b', 4, 8), loop('c', 8, 9)] });
  expect(stripRows(found.slice(0, 3), 2).map((row) => row.map((item) => item.name))).toEqual([
    ['a', 'c'],
    ['b'],
  ]);
  expect(stripRows(found.slice(0, 3), 1)).toHaveLength(1);
});
