import { describe, expect, it } from 'vitest';
import {
  clearSync,
  formatLrcTime,
  lyricsAt,
  markLineEnd,
  markSync,
  parseLyrics,
  previousCursor,
  serializeLyrics,
  summarizeLyrics,
  syncStart,
  timeLyrics,
  wordProgress,
} from './lyrics';

describe('LRC text', () => {
  it('reads plain text as unsynced lines', () => {
    const lines = parseLyrics('Erste Zeile hier\n\n  Zweite Zeile  \n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      time: null,
      words: [
        { text: 'Erste', time: null },
        { text: 'Zeile', time: null },
        { text: 'hier', time: null },
      ],
    });
    expect(serializeLyrics(lines)).toBe('Erste Zeile hier\nZweite Zeile');
  });

  it('reads line times, metadata, offset and repeated lines', () => {
    const lines = parseLyrics('[ar:Someone]\n[offset:500]\n[00:10.00][00:30.50]Chorus line\n[00:20,25]Verse');
    expect(lines.map((l) => l.time)).toEqual([9.5, 19.75, 30]);
    expect(lines[2].words.map((w) => w.text)).toEqual(['Chorus', 'line']);
    expect(lines[0].words[0].time).toBeNull();
  });

  it('keeps word markers through a roundtrip', () => {
    const text = '[00:01.00]<00:01.00>Hel <00:01.40>lo <00:02.10>world\n[01:02.50]Plain line';
    const lines = parseLyrics(text);
    expect(lines[0].words.map((w) => w.time)).toEqual([1, 1.4, 2.1]);
    expect(serializeLyrics(lines)).toBe(text);
  });

  it('formats times with two decimals', () => {
    expect(formatLrcTime(0)).toBe('00:00.00');
    expect(formatLrcTime(75.256)).toBe('01:15.26');
    expect(formatLrcTime(-3)).toBe('00:00.00');
  });

  it('counts synced lines and words', () => {
    const lines = parseLyrics('[00:01.00]a b\nc d');
    expect(summarizeLyrics(lines)).toEqual({ lines: 2, synced: 1, words: 4, wordsSynced: 0 });
  });
});

describe('display timing', () => {
  it('spreads a line by word length and stops at a natural pace', () => {
    const [line] = timeLyrics(parseLyrics('[00:10.00]aa bbbb\n[00:40.00]next'));
    expect(line.words[0].start).toBe(10);
    expect(line.words[1].start).toBeGreaterThan(10);
    expect(line.end).toBeLessThan(13);
    const progress = wordProgress(line, line.words[1].start);
    expect(progress[0]).toBe(1);
    expect(progress[1]).toBe(0);
  });

  it('uses word markers when present', () => {
    const [line] = timeLyrics(parseLyrics('[00:01.00]<00:01.00>a <00:03.00>b c\n[00:05.00]x'));
    expect(line.words.map((w) => w.start)).toEqual([1, 3, expect.any(Number)]);
    expect(line.words[0].end).toBe(3);
    expect(line.words[2].start).toBeGreaterThan(3);
    expect(line.end).toBeLessThanOrEqual(5);
  });

  it('shows the current line, then lingers, then previews the next one', () => {
    const timed = timeLyrics(parseLyrics('[00:10.00]one\n[00:30.00]two\n[01:30.00]three'));
    expect(lyricsAt(timed, 5)).toMatchObject({ line: { text: 'one' }, upcoming: true });
    expect(lyricsAt(timed, 2).line).toBeNull();
    expect(lyricsAt(timed, 11)).toMatchObject({ line: { text: 'one' }, upcoming: false });
    expect(lyricsAt(timed, 20).line).toBeNull();
    expect(lyricsAt(timed, 26)).toMatchObject({ line: { text: 'two' }, upcoming: true });
    expect(lyricsAt(timed, 31).following?.text).toBe('three');
  });
});

describe('tap sync', () => {
  it('marks lines one after another and stops after the last', () => {
    let lines = parseLyrics('first line\nsecond line');
    let cursor = syncStart(lines, 'line', 0);
    expect(cursor).toEqual({ line: 0, word: 0 });
    ({ lines, next: cursor } = markSync(lines, cursor!, 'line', 2));
    expect(cursor).toEqual({ line: 1, word: 0 });
    ({ lines, next: cursor } = markSync(lines, cursor!, 'line', 5));
    expect(cursor).toBeNull();
    expect(serializeLyrics(lines)).toBe('[00:02.00]first line\n[00:05.00]second line');
  });

  it('marks words in word mode', () => {
    let lines = parseLyrics('[00:01.00]a b\nc');
    let cursor = syncStart(lines, 'word', 0);
    expect(cursor).toEqual({ line: 0, word: 0 });
    ({ lines, next: cursor } = markSync(lines, cursor!, 'word', 1.2));
    expect(cursor).toEqual({ line: 0, word: 1 });
    ({ lines, next: cursor } = markSync(lines, cursor!, 'word', 1.8));
    expect(cursor).toEqual({ line: 1, word: 0 });
    expect(lines[0].time).toBe(1.2);
    expect(serializeLyrics(lines).split('\n')[0]).toBe('[00:01.20]<00:01.20>a <00:01.80>b');
    expect(syncStart(lines, 'word', 0)).toEqual({ line: 1, word: 0 });
  });

  it('removes later markers that would come before a new one', () => {
    const lines = parseLyrics('[00:01.00]a\n[00:04.00]b\n[00:09.00]c');
    const { lines: next } = markSync(lines, { line: 0, word: 0 }, 'line', 5);
    expect(next.map((l) => l.time)).toEqual([5, null, 9]);
  });

  it('starts again at the playing line when everything is synced', () => {
    const lines = parseLyrics('[00:01.00]a\n[00:04.00]b\n[00:09.00]c');
    expect(syncStart(lines, 'line', 5)).toEqual({ line: 1, word: 0 });
    expect(syncStart(lines, 'line', 0)).toEqual({ line: 0, word: 0 });
  });

  it('steps back to correct the last marker', () => {
    const lines = parseLyrics('a b\nc d');
    expect(previousCursor(lines, { line: 1, word: 0 }, 'line')).toEqual({ line: 0, word: 0 });
    expect(previousCursor(lines, { line: 1, word: 0 }, 'word')).toEqual({ line: 0, word: 1 });
    expect(previousCursor(lines, null, 'word')).toEqual({ line: 1, word: 1 });
    expect(previousCursor(lines, { line: 0, word: 0 }, 'line')).toBeNull();
  });

  it('clears all markers', () => {
    expect(serializeLyrics(clearSync(parseLyrics('[00:01.00]<00:01.00>a <00:02.00>b')))).toBe('a b');
  });
});

describe('where singing stops', () => {
  it('reads and writes end markers and pause lines', () => {
    const text = '[00:01.00]<00:01.00>Hello <00:01.50>world <00:02.40>\n[00:05.00]Plain line\n[00:07.20]';
    const lines = parseLyrics(text);
    expect(lines[0].end).toBe(2.4);
    expect(lines[0].words.map((w) => w.time)).toEqual([1, 1.5]);
    expect(lines[2]).toEqual({ time: 7.2, words: [] });
    expect(serializeLyrics(lines)).toBe(text);
  });

  it('keeps a line with only an end marker a line marker', () => {
    const [line] = parseLyrics('[00:10.00]Hello world <00:13.40>');
    expect(line.words.map((w) => w.time)).toEqual([null, null]);
    expect(line.end).toBe(13.4);
    expect(serializeLyrics([line])).toBe('[00:10.00]Hello world <00:13.40>');
  });

  it('ends lines at their marker or at a pause line and lets them go soon after', () => {
    const timed = timeLyrics(
      parseLyrics('[00:10.00]one two <00:14.00>\n[00:20.00]three\n[00:23.00]\n[00:40.00]four'),
    );
    expect(timed.map((l) => l.text)).toEqual(['one two', 'three', 'four']);
    expect(timed[0]).toMatchObject({ end: 14, ended: true });
    expect(timed[1]).toMatchObject({ end: 23, ended: true });
    expect(timed[2].ended).toBe(false);
    expect(lyricsAt(timed, 14.3).line?.text).toBe('one two');
    expect(lyricsAt(timed, 14.6).line).toBeNull();
    expect(lyricsAt(timed, 22.9).line?.text).toBe('three');
  });

  it('places a pause line after the line being sung', () => {
    const lines = parseLyrics('[00:10.00]one\n[00:20.00]two');
    const ended = markLineEnd(lines, 13);
    expect(serializeLyrics(ended)).toBe('[00:10.00]one\n[00:13.00]\n[00:20.00]two');
    expect(serializeLyrics(markLineEnd(ended, 14))).toBe('[00:10.00]one\n[00:14.00]\n[00:20.00]two');
    expect(markLineEnd(lines, 5)).toBe(lines);
  });

  it('drops pause lines that a new marker makes meaningless', () => {
    const lines = parseLyrics('[00:10.00]one\n[00:13.00]\n[00:20.00]two');
    const { lines: marked } = markSync(lines, { line: 0, word: 0 }, 'line', 15);
    expect(serializeLyrics(marked)).toBe('[00:15.00]one\n[00:20.00]two');
  });
});
