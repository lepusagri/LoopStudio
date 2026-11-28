import { describe, expect, it } from 'vitest';
import { parseLyrics, serializeLyrics } from './lyrics';
import { alignBody, alignWords, applyWordTimes, normalizeWord } from './lyricsAlign';

describe('words for the model', () => {
  it('drops accents, keeps apostrophes, removes what has no letters', () => {
    expect(normalizeWord('Mädchen,')).toBe('madchen');
    expect(normalizeWord('Straße')).toBe('strasse');
    expect(normalizeWord('Don’t')).toBe("don't");
    expect(normalizeWord('café!')).toBe('cafe');
    expect(normalizeWord('2024')).toBe('');
    expect(normalizeWord("'cause")).toBe('cause');
  });
  it('lists the words of all lines in order', () => {
    expect(alignWords(parseLyrics('Hallo Welt\n[00:05.00]Noch eins'))).toEqual([
      'hallo',
      'welt',
      'noch',
      'eins',
    ]);
  });
});

describe('request body', () => {
  it('has the word list length, the JSON and the samples', () => {
    const body = alignBody(['ab'], new Float32Array([0.5, -1]));
    const view = new DataView(body);
    const length = view.getUint32(0, true);
    expect(new TextDecoder().decode(new Uint8Array(body, 4, length))).toBe('["ab"]');
    expect(view.getFloat32(4 + length, true)).toBe(0.5);
    expect(view.getFloat32(8 + length, true)).toBe(-1);
  });
});

describe('markers from word times', () => {
  const lines = parseLyrics('Hello world\n\nSecond line here');
  const times = [
    { start: 1.234, end: 1.6, score: 0.9 },
    { start: 1.7, end: 2.1, score: 0.8 },
    { start: 5.004, end: 5.4, score: 0.1 },
    null,
    { start: 6, end: 6.3, score: 0.2 },
  ];
  it('sets line markers at the first placed word, with the song offset', () => {
    const outcome = applyWordTimes(lines, times, 'line', 10);
    expect(serializeLyrics(outcome.lines)).toBe('[00:11.23]Hello world\n[00:15.00]Second line here');
    expect(outcome.placed).toBe(2);
    expect(outcome.uncertain).toEqual([1]);
  });
  it('also sets word markers in word mode, none for words it could not place', () => {
    const outcome = applyWordTimes(lines, times, 'word');
    expect(serializeLyrics(outcome.lines)).toBe(
      '[00:01.23]<00:01.23>Hello <00:01.70>world\n[00:05.00]<00:05.00>Second line <00:06.00>here',
    );
  });
});
