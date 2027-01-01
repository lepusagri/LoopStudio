import { afterEach, describe, expect, it } from 'vitest';
import { parseChordName, type ChordEvent } from './chords';
import { setLanguage } from './i18n';
import type { Note } from './music';
import { estimateKey, type SongKey } from './soloPosition';
import {
  degreeName,
  foreignChord,
  keyName,
  keyRuns,
  manualKey,
  progressions,
  soloScales,
  songSections,
  spell,
  stepShares,
  targetNotes,
  withKey,
  writtenSections,
} from './songTheory';

afterEach(() => setLanguage('en'));

const A = 9;
/** One chord a bar, a bar lasts 2 s. */
const song = (names: string) =>
  names.split(' ').map((name, i): ChordEvent => ({ time: i * 2, ...parseChordName(name)! }));
const barsOf = (count: number) => Array.from({ length: count }, (_, i) => ({ time: i * 2, bar: i + 1 }));
/** Eighth notes as steps over A3, a text per bar; "-" is a rest. */
const melody = (bars: string[]): Note[] =>
  bars.flatMap((bar, b) =>
    bar
      .split(' ')
      .flatMap((step, i) =>
        step === '-'
          ? []
          : [{ midi: 57 + +step, time: b * 2 + i * 0.25, duration: 0.25, track: 1, velocity: 1 }],
      ),
  );

describe('key of a progression', () => {
  const key = (names: string) => keyName(estimateKey([], song(names), names.split(' ').length * 2)!);
  it.each([
    ['A G D A', 'A major'],
    ['A D G D A', 'A major'],
    ['C G Am F', 'C major'],
    ['Am F C G', 'A minor'],
    ['Em C G D', 'E minor'],
    ['Am G F E7', 'A minor'],
    ['Bm G D A Bm G F#7 Bm', 'B minor'],
    ['A7 A7 A7 A7 D7 D7 A7 A7 E7 D7 A7 E7', 'A major'],
    ['Dm7 G7 Cmaj7 Cmaj7', 'C major'],
    ['Am7 D7 Am7 D7', 'A minor'],
    ['F G A A', 'A major'],
    ['Gm Eb Bb F', 'G minor'],
    ['C A7 D7 G7', 'C major'],
    ['F#m D A E', 'F♯ minor'],
    ['G D C C', 'G major'],
  ])('%s is in %s', (names, expected) => {
    expect(key(names)).toBe(expected);
  });
  it('takes the third from the notes where the chords are power chords', () => {
    const chords = song('A5 G5 D5 A5');
    expect(estimateKey(melody(['0 3 0 3', '3 0', '5 3', '0 3']), chords, 8)).toEqual({
      root: A,
      minor: true,
    });
    expect(estimateKey(melody(['0 4 0 4', '2 4', '5 4', '0 4']), chords, 8)).toEqual({
      root: A,
      minor: false,
    });
  });
});

describe('names', () => {
  it('writes tones the way the key does', () => {
    expect([0, 2, 4, 5, 7, 9, 10].map((step) => spell(A + step, { root: A, minor: false }))).toEqual([
      'A',
      'B',
      'C♯',
      'D',
      'E',
      'F♯',
      'G',
    ]);
    expect(spell(10, { root: 7, minor: true })).toBe('B♭');
    setLanguage('de');
    expect(spell(10, { root: 7, minor: true })).toBe('B');
    expect(spell(11, { root: 7, minor: false })).toBe('H');
    expect(keyName({ root: 11, minor: true })).toBe('H-Moll');
  });
});

describe('chords in a key', () => {
  const major: SongKey = { root: A, minor: false },
    minor: SongKey = { root: A, minor: true };
  it('names the degrees, minor chords in small letters', () => {
    expect(song('A G D F#m7 Bm E7 C#m').map((chord) => degreeName(chord, major))).toEqual([
      'I',
      '♭VII',
      'IV',
      'vi7',
      'ii',
      'V7',
      'iii',
    ]);
    expect(song('Am F C G5 E7').map((chord) => degreeName(chord, minor))).toEqual([
      'i',
      '♭VI',
      '♭III',
      '♭VII',
      'V7',
    ]);
  });
  it('explains chords from outside the key', () => {
    const why = (name: string, key: SongKey) => foreignChord(song(name)[0], key);
    expect(why('D', major)).toBeNull();
    expect(why('G', major)).toEqual({ tones: ['G'], why: '♭VII, typical of Mixolydian and rock' });
    expect(why('F', major)).toEqual({ tones: ['F', 'C'], why: 'borrowed from A minor' });
    expect(why('B7', major)).toEqual({ tones: ['D♯'], why: 'secondary dominant to E' });
    expect(why('D7', major)?.why).toBe('blues seventh');
    expect(why('E7', minor)).toEqual({
      tones: ['G♯'],
      why: 'dominant with leading tone, from harmonic minor',
    });
    expect(why('D', minor)?.why).toBe('major IV, typical of Dorian');
  });
  it('finds known progressions', () => {
    expect(progressions(['I', '♭VII', 'IV', 'I', 'I', '♭VII', 'IV', 'I'])).toMatchObject([
      { degrees: 'I–♭VII–IV', count: 2 },
    ]);
    expect(progressions(['i7', 'IV7', 'i7', 'IV7'])).toMatchObject([{ degrees: 'i–IV', count: 2 }]);
    expect(progressions(['I', 'IV', 'I'])).toEqual([]);
  });
});

describe('sections', () => {
  it('follows the names in the score through repeats', () => {
    const played = [1, 2, 3, 2, 3, 4].map((bar, i) => ({ time: i * 2, bar }));
    const names = new Map([
      [2, 'Verse'],
      [4, 'Solo'],
    ]);
    expect(writtenSections(played, names)).toEqual([
      { from: 1, to: 1, name: 'Start' },
      { from: 2, to: 3, name: 'Verse' },
      { from: 4, to: 5, name: 'Verse' },
      { from: 6, to: 6, name: 'Solo' },
    ]);
    expect(writtenSections(played, new Map())).toEqual([]);
  });
  it('splits a song without names where its key changes, not at a borrowed chord', () => {
    const runs = (names: string) => {
      const count = names.split(' ').length;
      return keyRuns(song(names), barsOf(count), count * 2);
    };
    expect(runs('A G D A F G A A A G D A F G A A')).toEqual([{ from: 1, to: 16 }]);
    expect(runs('Am F C G Am F C G C G Am F C G Am F')).toEqual([{ from: 1, to: 16 }]);
    expect(runs('Am F C G Am F C G Bm G D A Bm G D A Bm G F#7 Bm')).toEqual([
      { from: 1, to: 8 },
      { from: 9, to: 20 },
    ]);
  });
  it('puts solos among the sections without naming them twice', () => {
    const solo = { from: 9, to: 16, name: 'Solo 1' };
    expect(
      songSections(
        [
          { from: 1, to: 8, name: 'Verse' },
          { from: 9, to: 16, name: 'Guitar' },
        ],
        [],
        [solo],
      ),
    ).toEqual([
      { from: 1, to: 8, name: 'Verse' },
      { ...solo, solo: true },
    ]);
    expect(songSections([], [{ from: 1, to: 16 }], [solo]).map((item) => item.name)).toEqual([
      'Whole song',
      'Solo 1',
    ]);
  });
  it('keeps a key set by hand for its bars', () => {
    const run = { from: 9, to: 16 };
    const keys = withKey(undefined, run, { root: 2, minor: false });
    expect(manualKey(keys, run)).toMatchObject({ root: 2, minor: false });
    expect(manualKey(keys, { from: 10, to: 16 })).toBeTruthy();
    expect(manualKey(keys, { from: 1, to: 16 })).toBeUndefined();
    expect(withKey(keys, run, null)).toBeUndefined();
  });
});

describe('scales of a solo', () => {
  const scales = (bars: string[], names: string, minor: boolean) =>
    soloScales(
      melody(bars),
      song(names),
      barsOf(bars.length),
      { from: 1, to: bars.length },
      { root: A, minor },
      bars.length * 2,
    );
  it('hears Mixolydian and a turn to the minor pentatonic with a blue note', () => {
    const found = scales(
      [
        '4 5 7 9 12 10 9 7',
        '10 9 7 5 2 0 2 4',
        '9 7 5 12 9 5 4 2',
        '4 5 2 4 7 12 12 9',
        '15 12 10 7 6 5 3 0',
        '5 3 0 3 5 6 5 3',
        '9 10 12 14 12 10 9 7',
        '4 5 7 4 0 0 2 0',
      ],
      'A G D A A G D A',
      false,
    );
    expect(found.map((item) => [item.scale.id, item.from, item.to])).toEqual([
      ['mixolydian', 1, 4],
      ['blues', 5, 6],
      ['mixolydian', 7, 8],
    ]);
  });
  it('hears the leading tone over the dominant', () => {
    const found = scales(
      ['0 2 3 5 7 8 10 7', '10 8 7 5 3 2 0 -2', '7 8 11 12 11 8 7 11', '12 11 8 7 0 0 0 0'],
      'Am F E7 Am',
      true,
    );
    expect(found.map((item) => item.scale.id)).toEqual(['aeolian', 'harmonicMinor']);
  });
  it('says so when several scales fit, and lets the chords decide', () => {
    const bars = ['0 3 5 7 10 7 5 3', '5 3 0 0 3 5 7 5'];
    const [over] = scales(bars, 'Am7 D7', true);
    expect(over.scale.id).toBe('minorPentatonic');
    expect(over.fits.map((scale) => scale.id)).toEqual(['dorian', 'aeolian', 'phrygian']);
    expect(over.decided).toBe(true);
    expect(scales(bars, 'Am Am', true)[0].decided).toBe(false);
  });
  it('is silent without notes', () => {
    expect(scales(['- -', '-'], 'A A', false)).toEqual([]);
  });
  it('counts a bend for the pitch it reaches', () => {
    const [note] = melody(['5']);
    const shares = stepShares(
      [
        {
          ...note,
          technique: {
            kind: 'bend',
            curve: [
              [0, 0],
              [0.25, 2],
              [1, 2],
            ],
          },
        },
      ],
      A,
    );
    expect(shares[7]).toBeGreaterThan(0.7);
    expect(shares[5]).toBeLessThan(0.2);
  });
  it('counts new chords met on a chord tone', () => {
    const notes = melody(['4 5', '10 9', '- - - - 0', '2 0']);
    expect(targetNotes(notes, song('A G D A'), barsOf(4), { from: 1, to: 4 }, 8)).toEqual({
      changes: 3,
      tones: 2,
      thirds: 1,
    });
  });
});
