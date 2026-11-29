import { describe, expect, it } from 'vitest';
import { guessSong, lyricsOf, rateHits, type LrclibRecord } from './lrclib';

const record = (change: Partial<LrclibRecord>): LrclibRecord => ({
  id: 1,
  trackName: 'Song',
  artistName: 'Band',
  albumName: null,
  duration: 231,
  instrumental: false,
  plainLyrics: 'a\nb',
  syncedLyrics: '[00:01.00]a\n[00:02.00]b',
  ...change,
});

describe('LRCLIB search', () => {
  it('guesses title and artist from the file name', () => {
    expect(guessSong('Unsere Band - Beispielsong.mp3')).toEqual({
      artist: 'Unsere Band',
      track: 'Beispielsong',
    });
    expect(guessSong('03 - Beispielsong.flac')).toEqual({ artist: '', track: 'Beispielsong' });
    expect(guessSong('Beispielsong')).toEqual({ artist: '', track: 'Beispielsong' });
  });

  it('puts fitting synced versions first and marks the length difference', () => {
    const hits = rateHits(
      [
        record({ id: 1, duration: 267 }),
        record({ id: 2, syncedLyrics: null }),
        record({ id: 3, duration: 232 }),
        record({ id: 4, instrumental: true, plainLyrics: null, syncedLyrics: null }),
      ],
      231,
    );
    expect(hits.map((h) => h.id)).toEqual([3, 2, 4, 1]);
    expect(hits[0]).toMatchObject({ fits: true, difference: 1, kind: 'synced' });
    expect(hits[1].kind).toBe('plain');
    expect(hits[3]).toMatchObject({ fits: false, difference: 36 });
  });

  it('takes the synced text, else the plain text', () => {
    expect(lyricsOf(record({}))).toBe('[00:01.00]a\n[00:02.00]b');
    expect(lyricsOf(record({ syncedLyrics: '  ' }))).toBe('a\nb');
  });
});
