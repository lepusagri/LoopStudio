import { expect, it } from 'vitest';
import { emptyMidiSong, midiSongUsed, normalizeMidiSong, songFromFile, type MidiSong } from './midiSong';
import { markIndexAt, markTimeline } from './sceneMarks';
import { forgetInScenes } from './presetBank';
import { ampModels, ampSlot, isAmpSlot } from './sound';

const song = (scenes: MidiSong['scenes']): MidiSong => ({ ...emptyMidiSong(120), scenes });

it('keeps valid scene marks sorted, one per tick, and drops the rest', () => {
  const read = normalizeMidiSong({
    ...emptyMidiSong(120),
    scenes: [
      { t: 960, scene: 3, preset: 'p1' },
      { t: 0, scene: 2 },
      { t: 960, scene: 4, preset: 'p2' },
      { t: -1, scene: 2 },
      { t: 480, scene: 9 },
      { t: 480, scene: 2, preset: '' },
    ],
  });
  expect(read?.scenes).toEqual([
    { t: 0, scene: 2 },
    { t: 480, scene: 2 },
    { t: 960, scene: 4, preset: 'p2' },
  ]);
  expect(normalizeMidiSong(emptyMidiSong(120))).not.toHaveProperty('scenes');
});

it('counts a song with scene marks only as used', () => {
  expect(midiSongUsed(emptyMidiSong(120))).toBe(false);
  expect(midiSongUsed(song([{ t: 0, scene: 2 }]))).toBe(true);
  expect(midiSongUsed(null)).toBe(false);
});

it('finds the mark in effect at a time', () => {
  // 120 BPM, 480 ticks a beat: a beat is half a second.
  const list = markTimeline(
    song([
      { t: 1920, scene: 3 },
      { t: 0, scene: 2 },
    ]),
    null,
  );
  expect(list.map((m) => m.time)).toEqual([0, 2]);
  expect(markIndexAt(list, -0.1)).toBe(-1);
  expect(markIndexAt(list, 0)).toBe(0);
  expect(markIndexAt(list, 1.99)).toBe(0);
  expect(markIndexAt(list, 2)).toBe(1);
  expect(markIndexAt([], 5)).toBe(-1);
});

it('keeps scene marks in place when a MIDI file replaces the tracks', () => {
  const base = { ...song([{ t: 960, scene: 2 }]), start: 1 };
  const file = {
    ppq: 96,
    tempos: [{ t: 0, bpm: 60 }],
    meters: [{ t: 0, n: 4, d: 4 }],
    tracks: [],
    duration: 0,
  };
  const next = songFromFile(file, [], base, true);
  // One second at 120 BPM (960 ticks of 480) is one beat at 60 BPM: 96 ticks.
  expect(next.scenes).toEqual([{ t: 96, scene: 2 }]);
  expect(next.start).toBe(1);
});

it('names the amp model slots of a NAM block', () => {
  expect([1, 2, 8].map(ampSlot)).toEqual(['model', 'model2', 'model8']);
  expect(['model', 'model3', 'ir', 'models'].map(isAmpSlot)).toEqual([true, true, false, false]);
  expect(ampModels({ files: { model: 'a.nam', model3: 'c.nam', ir: 'x.wav' } })).toEqual([1, 3]);
  expect(ampModels({})).toEqual([]);
});

it('lets scenes forget an amp model that is taken out', () => {
  const scenes = [{}, { links: [{ params: { model: 2, input: 3 } }] }, { links: [{ params: { model: 3 } }] }];
  const next = forgetInScenes(scenes, 0, 'model', 2);
  expect(next?.[1].links?.[0]?.params).toEqual({ input: 3 });
  expect(next?.[2].links?.[0]?.params).toEqual({ model: 3 });
});
