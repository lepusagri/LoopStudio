import { describe, expect, it } from 'vitest';
import { isSongStems, passagePosition, reusableStems, stemVolume } from './analysis';
describe('stem transport', () => {
  it('uses original time outside the analyzed region and resets to zero at A', () => {
    expect(passagePosition(9.9, 10, 20)).toBeNull();
    expect(passagePosition(10, 10, 20)).toBe(0);
    expect(passagePosition(15.4, 10, 20)).toBeCloseTo(5.4);
    expect(passagePosition(20, 10, 20)).toBeNull();
  });
  it('mutes excluded stems, permits multiple solos, and preserves master gain', () => {
    expect(stemVolume({ muted: false, solo: true, volume: 0.8 }, true, 0.5)).toBeCloseTo(0.4);
    expect(stemVolume({ muted: false, solo: false, volume: 1 }, true, 1)).toBe(0);
    expect(stemVolume({ muted: true, solo: true, volume: 1 }, true, 1)).toBe(0);
    expect(stemVolume({ muted: false, solo: false, volume: 1 }, false, 0.7)).toBe(0.7);
  });
});
describe('reusing separated tracks', () => {
  const stems = (offset?: number) =>
    ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].map((source, id) => ({
      id,
      source,
      name: source,
      path: `/stems/${source}.wav`,
      audioOffset: offset,
      notes: [],
      rms: 0.1,
      warning: null,
    }));
  const song = { version: 1, instruments: 'none' as const, start: 0, end: 240, stems: stems() };
  it('reuses the stems of the same passage from the start of the files', () => {
    expect(reusableStems({ ...song, start: 10, end: 20 }, 10, 20)).toEqual({
      paths: song.stems.map((s) => s.path),
      offset: 0,
    });
  });
  it('reuses whole-song stems for a loop inside the song', () => {
    expect(reusableStems(song, 61.5, 75)?.offset).toBeCloseTo(61.5);
    // A loop cropped from the song keeps its position in the files.
    expect(
      reusableStems({ ...song, start: 61.5, end: 75, stems: stems(61.5) }, 61.5, 75)?.offset,
    ).toBeCloseTo(61.5);
  });
  it('rejects passages outside the separation and incomplete stems', () => {
    expect(reusableStems(song, 230, 250)).toBeNull();
    expect(reusableStems({ ...song, start: 10 }, 5, 20)).toBeNull();
    expect(reusableStems({ ...song, stems: song.stems.slice(0, 5) }, 0, 10)).toBeNull();
    expect(
      reusableStems({ ...song, stems: song.stems.map((s, i) => ({ ...s, audioOffset: i ? 0 : 3 })) }, 0, 10),
    ).toBeNull();
  });
  it('recognizes the separation of the whole song', () => {
    expect(isSongStems(song, 240.2)).toBe(true);
    expect(isSongStems({ ...song, start: 30 }, 240)).toBe(false);
    expect(isSongStems({ ...song, stems: stems(12) }, 240)).toBe(false);
    expect(isSongStems(song, 0)).toBe(false);
  });
});
