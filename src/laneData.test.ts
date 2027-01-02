import { exporter, importer, Settings } from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { parseGuitarPro } from './guitarPro';
import { tuning, type Note, type NoteTechnique } from './music';
import { bendAt, buildLane, createSmoothTime, laneBarAt, stringColors } from './laneData';

const note = (time: number, string: number, fret: number, technique?: NoteTechnique): Note => ({
  midi: tuning[string] + fret,
  time,
  duration: 0.5,
  velocity: 1,
  track: 0,
  position: { string, fret, tuning, capo: 0, voice: 1, source: 'guitar-pro' },
  ...(technique ? { technique } : {}),
});
const bars = [0, 2, 4, 6].map((time, i) => ({ time, bar: i + 1 }));

describe('note lane', () => {
  it('sorts notes into bars and keeps the hand still where a bar allows it', () => {
    const lane = buildLane([note(2, 5, 5), note(2.5, 5, 7), note(4, 4, 6), note(6, 0, 12)], bars, 8, 4);
    expect(lane.bars.map((bar) => bar.notes.length)).toEqual([0, 2, 1, 1]);
    // An empty bar already shows where the hand goes; bar 3 stays in that position.
    expect(lane.bars.map((bar) => [bar.low, bar.high])).toEqual([
      [5, 8],
      [5, 8],
      [5, 8],
      [9, 12],
    ]);
    expect(lane.bars[3].end).toBe(8);
  });
  it('names chords and leaves notes without a string out', () => {
    const grip = [
      note(0, 5, 0),
      note(0.004, 4, 2),
      note(0, 3, 2),
      note(0, 2, 0),
      note(0, 1, 0),
      note(0, 0, 0),
    ];
    const lane = buildLane([...grip, { ...note(1, 0, 0), position: undefined }], bars, 8, 4);
    expect(lane.bars[0].chords).toHaveLength(1);
    expect(lane.bars[0].chords[0].name).toBe('Em');
    expect(lane.bars[0].notes.every((item) => item.chord && item.time === 0)).toBe(true);
    expect(lane.missing).toBe(1);
  });
  it('names a repeated chord once per bar', () => {
    const power = (time: number, fret: number) => [note(time, 4, fret), note(time, 3, fret + 2)];
    const lane = buildLane(
      [0, 0.5, 1, 1.5, 2, 2.5].flatMap((time) => power(time, time === 1 ? 5 : 3)),
      bars,
      8,
      4,
    );
    expect(lane.bars.slice(0, 2).map((bar) => bar.chords.map((chord) => chord.name))).toEqual([
      ['C5', '', 'D5', 'C5'],
      ['C5', ''],
    ]);
  });
  it('covers the target of a slide with the hand', () => {
    const lane = buildLane([note(0, 3, 5, { kind: 'slide', to: 12, at: 1 })], bars, 8, 4);
    expect([lane.bars[0].low, lane.bars[0].high]).toEqual([5, 12]);
  });
  it('gives a bass the colours of the low guitar strings', () => {
    expect(stringColors(4)).toEqual(stringColors(6).slice(2));
    expect(stringColors(7).slice(0, 6)).toEqual(stringColors(6));
    expect(stringColors(5).slice(0, 4)).toEqual(stringColors(4));
  });
  it('finds bars and bends', () => {
    const lane = buildLane([note(0, 0, 1)], bars, 8, 4);
    expect([-1, 0, 1.9, 2, 99].map((time) => laneBarAt(lane.bars, time))).toEqual([0, 0, 0, 1, 3]);
    const curve: [number, number][] = [
      [0, 0],
      [0.5, 2],
      [1, 0],
    ];
    expect([0, 0.25, 0.5, 0.75, 1].map((k) => bendAt(curve, k))).toEqual([0, 1, 2, 1, 0]);
  });
});

describe('smooth time', () => {
  it('runs evenly over a clock that moves in steps, and follows seeks and pauses at once', () => {
    const smooth = createSmoothTime();
    const shown: number[] = [];
    for (let now = 0; now <= 3000; now += 16) shown.push(smooth(Math.floor(now / 50) * 0.05, now));
    const steps = shown.slice(80).map((time, i, all) => (i ? time - all[i - 1] : 0.016));
    expect(Math.min(...steps)).toBeGreaterThan(0.008);
    expect(Math.max(...steps)).toBeLessThan(0.024);
    expect(smooth(20, 3016)).toBeCloseTo(20, 1);
    for (let now = 3032; now < 3600; now += 16) smooth(20, now);
    expect(smooth(20, 3600)).toBe(20);
  });
});

describe('techniques from Guitar Pro', () => {
  it('reads them on request only', async () => {
    const settings = new Settings();
    const tex =
      '\\tempo 120 . 5.3{h}.4 7.3.4 7.3{h}.4 5.3.4 | 5.4{sl}.4 9.4.4 7.2{b (0 4)}.4 7.2{v}.4 | 3.6{pm}.4 x.6.4 0.6.2';
    const score = importer.ScoreLoader.loadAlphaTex(tex, settings);
    const bytes = new exporter.Gp7Exporter().export(score, settings);
    const buffer = Uint8Array.from(bytes).buffer;
    const kinds = (await parseGuitarPro(buffer, { techniques: true })).notes.map((item) => item.technique);
    expect(kinds.map((item) => item?.kind)).toEqual([
      undefined,
      'hammer',
      undefined,
      'pull',
      'slide',
      'bend',
      'vibrato',
      'palm',
      'mute',
      undefined,
    ]);
    expect(kinds[4]).toEqual({ kind: 'slide', to: 9, at: 0.5 });
    const bend = kinds[5];
    expect(bend?.kind === 'bend' && Math.max(...bend.curve.map((point) => point[1]))).toBe(2);
    expect((await parseGuitarPro(buffer)).notes.some((item) => 'technique' in item)).toBe(false);
  });

  it('follows a slide on to the next stroke, over tied notes too', async () => {
    const settings = new Settings();
    const techniques = async (tex: string) => {
      const score = importer.ScoreLoader.loadAlphaTex(`\\tempo 120 . ${tex}`, settings);
      const bytes = new exporter.Gp7Exporter().export(score, settings);
      const { notes } = await parseGuitarPro(Uint8Array.from(bytes).buffer, { techniques: true });
      return notes.map((item) => item.technique);
    };
    // Up, down again, and then to a note struck anew.
    expect(await techniques('5.5{sl}.4 7.5{sl}.4 5.5{ss}.4 9.5.4')).toEqual([
      {
        kind: 'slide',
        to: 7,
        at: expect.closeTo(1 / 3),
        on: [
          [5, expect.closeTo(2 / 3)],
          [9, 1],
        ],
      },
      undefined,
    ]);
    expect((await techniques('5.5.4 -.5{sl}.4 7.5.2'))[0]).toEqual({ kind: 'slide', to: 7, at: 0.5 });
  });

  it('follows a bend over tied notes', async () => {
    const settings = new Settings();
    // Bent up in a quarter, held for a half, let down in the last quarter.
    const tex = '\\tempo 120 . 7.2{b (0 0 60 4)}.4 -.2.2 -.2{b (0 4 60 0)}.4 | 5.2.1';
    const score = importer.ScoreLoader.loadAlphaTex(tex, settings);
    const bytes = new exporter.Gp7Exporter().export(score, settings);
    const { notes } = await parseGuitarPro(Uint8Array.from(bytes).buffer, { techniques: true });
    expect(notes).toHaveLength(2);
    const { technique } = notes[0];
    const curve = technique?.kind === 'bend' ? technique.curve : [];
    expect([0, 0.125, 0.25, 0.5, 0.75, 0.875, 1].map((k) => bendAt(curve, k))).toEqual([0, 1, 2, 2, 2, 2, 0]);
  });
});
