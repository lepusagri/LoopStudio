import { expect, it } from 'vitest';
import type { ScoreDocument } from './ScoreStudio';
import {
  barRuns,
  bridgeRuns,
  cleanSections,
  detectSolos,
  guessSoloTrack,
  sectionTimes,
  soloAt,
  soloSetup,
  takenSections,
  writtenRange,
  SOLO_DEFAULTS,
} from './soloSections';

/** 4/4 at 120 BPM: every bar lasts 2 s. Track 1 plays bars 5–20, track 2 the given bars. */
function score(soloBars: number[], barCount = 30): ScoreDocument {
  const bars = Array.from({ length: barCount }, (_, i) => ({ time: i * 2, bar: i + 1 }));
  const note = (track: number, bar: number) => ({
    midi: 64,
    time: (bar - 1) * 2 + 0.5,
    duration: 0.5,
    velocity: 0.8,
    track,
  });
  return {
    id: 'x',
    name: 'Test',
    tracks: [
      { id: 1, name: 'Rhythm Guitar', count: 16 },
      { id: 2, name: 'Lead Guitar', count: soloBars.length },
    ],
    notes: [...Array.from({ length: 16 }, (_, i) => note(1, i + 5)), ...soloBars.map((bar) => note(2, bar))],
    duration: barCount * 2,
    bpm: 120,
    bars,
  };
}

it('finds runs of bars and bridges short rests', () => {
  expect(barRuns([false, true, true, false, true])).toEqual([
    { from: 2, to: 3 },
    { from: 5, to: 5 },
  ]);
  expect(
    bridgeRuns(
      [
        { from: 2, to: 3 },
        { from: 6, to: 8 },
      ],
      2,
    ),
  ).toEqual([{ from: 2, to: 8 }]);
  expect(
    bridgeRuns(
      [
        { from: 2, to: 3 },
        { from: 7, to: 8 },
      ],
      2,
    ),
  ).toHaveLength(2);
});

it('detects solo passages and leaves out single licks', () => {
  const doc = score([9, 10, 11, 13, 14, 20, 25, 26, 27]);
  const { sections, short } = detectSolos(doc, 2, SOLO_DEFAULTS);
  expect(sections).toEqual([
    { from: 9, to: 14 },
    { from: 25, to: 27 },
  ]);
  expect(short).toEqual([{ from: 20, to: 20 }]);
});

it('counts a held note in every bar it sounds', () => {
  const doc = score([]);
  doc.notes.push({ midi: 70, time: 20.5, duration: 5, velocity: 1, track: 2 });
  expect(detectSolos(doc, 2, { bridge: 0, minBars: 1 }).sections).toEqual([{ from: 11, to: 13 }]);
});

it('guesses the solo track by its name', () => {
  expect(guessSoloTrack(score([]))).toBe(2);
});

it('keeps ids and names when detecting again', () => {
  const doc = score([9, 10, 11, 12]);
  const first = soloSetup(doc, 2, SOLO_DEFAULTS);
  first.sections[0].name = 'Big solo';
  const again = soloSetup(score([8, 9, 10, 11, 12]), 2, SOLO_DEFAULTS, first);
  expect(again.sections[0]).toMatchObject({ id: first.sections[0].id, name: 'Big solo', from: 8, to: 12 });
});

it('sorts sections and removes overlaps', () => {
  expect(
    cleanSections(
      [
        { id: 'b', from: 12, to: 20 },
        { id: 'a', from: 5, to: 14 },
        { id: 'c', from: 40, to: 38 },
      ],
      30,
    ),
  ).toEqual([
    { id: 'a', from: 5, to: 14 },
    { id: 'b', from: 15, to: 20 },
    { id: 'c', from: 30, to: 30 },
  ]);
});

it('gives the times and written bars of a section', () => {
  const doc = score([]);
  expect(sectionTimes(doc, { from: 9, to: 14 })).toEqual({ start: 16, end: 28 });
  expect(sectionTimes(doc, { from: 9, to: 14 }, 1).start).toBe(14);
  expect(writtenRange(doc, { from: 9, to: 14 }, 1)).toEqual({ start: 8, count: 7 });
});

it('tells the phase before and within a solo', () => {
  const doc = score([]);
  const sections = [{ id: 's', from: 9, to: 14 }];
  const options = { lead: 1, warn: 2 };
  expect(soloAt(doc, options, sections, 11)).toBeNull(); // bar 6: three bars before
  expect(soloAt(doc, options, sections, 13)).toMatchObject({ phase: 'warn', until: 2 }); // bar 7
  expect(soloAt(doc, options, sections, 15)).toMatchObject({ phase: 'lead', until: 1 }); // bar 8
  expect(soloAt(doc, options, sections, 19)).toMatchObject({ phase: 'solo', bar: 2, length: 6 });
  expect(soloAt(doc, options, sections, 28.5)).toBeNull();
});

it('takes over only the chosen sections, and none on the solo track itself', () => {
  const setup = soloSetup(score([9, 10, 11, 25, 26, 27]), 2, SOLO_DEFAULTS);
  const prefs = { on: true, view: 'switch' as const, skipped: [setup.sections[1].id] };
  expect(takenSections(setup, prefs, 1).map((item) => item.from)).toEqual([9]);
  expect(takenSections(setup, prefs, 2)).toEqual([]);
  expect(takenSections(setup, { ...prefs, on: false }, 1)).toEqual([]);
});
