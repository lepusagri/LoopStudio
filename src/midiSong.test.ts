import { expect, it } from 'vitest';
import {
  barBeatAt,
  createMidiPlayer,
  emptyMidiSong,
  formatBarBeat,
  groupEvents,
  mediaAtTick,
  normalizeMidiSong,
  parseBarBeat,
  readMidiFile,
  secondsAtTick,
  songFromFile,
  tickAtMedia,
  tickAtSeconds,
  timeline,
  writeMidiFile,
  type MidiBytes,
  type MidiSong,
} from './midiSong';

function song(): MidiSong {
  return {
    ...emptyMidiSong(120),
    tempos: [
      { t: 0, bpm: 120 },
      { t: 480 * 8, bpm: 60 },
    ],
    tracks: [
      {
        id: 'fm3',
        name: 'FM3',
        output: 'FM3',
        channel: 1,
        events: [
          { k: 'pc', t: 0, p: 11, l: 'Intro' },
          { k: 'cc', t: 0, n: 34, v: 0 },
          { k: 'cc', t: 480 * 4, n: 34, v: 1, l: 'Chorus' },
          { k: 'pc', t: 480 * 8, p: 12 },
        ],
      },
      {
        id: 'dr',
        name: 'Drums',
        output: 'E-Drum',
        channel: 10,
        events: [{ k: 'note', t: 480, n: 36, v: 100, d: 240 }],
      },
    ],
  };
}

it('converts ticks, seconds and bars through the tempo map', () => {
  const s = song();
  expect(secondsAtTick(s, 480)).toBeCloseTo(0.5);
  expect(secondsAtTick(s, 480 * 8)).toBeCloseTo(4);
  expect(secondsAtTick(s, 480 * 9)).toBeCloseTo(5);
  expect(tickAtSeconds(s, 5)).toBe(480 * 9);
  expect(tickAtSeconds(s, 1)).toBe(960);
  expect(barBeatAt(s, 480 * 5)).toEqual({ bar: 2, beat: 2 });
  expect(formatBarBeat(s, 480 * 4 + 240)).toBe('2.1.50');
  expect(parseBarBeat(s, '3.2')).toBe(480 * 9);
  expect(parseBarBeat(s, 'x')).toBeNull();
});

it('places file time on the recording with start and rate', () => {
  const s = { ...song(), start: 2, rate: 2 };
  expect(mediaAtTick({ song: s }, 480 * 8)).toBeCloseTo(4);
  expect(tickAtMedia({ song: s }, 4)).toBe(480 * 8);
  expect(tickAtMedia({ song: s }, 1)).toBe(0);
  const sync = {
    rate: 1,
    anchors: [
      { score: 0, media: 10 },
      { score: 4, media: 18 },
    ],
  };
  const follow = { ...s, followScore: true };
  expect(mediaAtTick({ song: follow, sync }, 480 * 8)).toBeCloseTo(18);
  expect(mediaAtTick({ song: follow, sync: null }, 480 * 8)).toBeCloseTo(4);
});

it('groups events at one tick and keeps the label', () => {
  const groups = groupEvents(song().tracks[0]);
  expect(groups.map((g) => [g.t, g.label, g.events.length])).toEqual([
    [0, 'Intro', 2],
    [1920, 'Chorus', 1],
    [3840, '', 1],
  ]);
});

it('normalizes stored data and drops broken events', () => {
  const s = normalizeMidiSong({
    ppq: 96,
    tracks: [
      {
        name: 'X',
        channel: 20,
        events: [
          { k: 'cc', t: 5, n: 7, v: 300 },
          { k: 'pc', t: 1, p: 3 },
        ],
      },
    ],
  })!;
  expect(s.tempos).toEqual([{ t: 0, bpm: 120 }]);
  expect(s.tracks[0].channel).toBe(1);
  expect(s.tracks[0].events).toEqual([{ k: 'pc', t: 1, p: 3 }]);
  expect(normalizeMidiSong(null)).toBeNull();
});

it('round-trips through a standard MIDI file', () => {
  const s = song();
  const file = readMidiFile(writeMidiFile(s).slice().buffer);
  expect(file.ppq).toBe(480);
  expect(file.tempos).toEqual(s.tempos);
  expect(file.tracks.map((t) => [t.name, t.channel, t.programs, t.controllers, t.notes])).toEqual([
    ['FM3', 1, 2, 2, 0],
    ['Drums', 10, 0, 0, 1],
  ]);
  expect(file.tracks[0].events).toEqual(s.tracks[0].events);
  expect(file.tracks[1].events).toEqual(s.tracks[1].events);
  const taken = songFromFile(file, [{ index: 0, output: 'FM3' }], null, true);
  expect(taken.tracks).toHaveLength(1);
  expect(taken.tracks[0].events).toHaveLength(4);
});

it('reads running status and note-on with velocity 0 as note-off', () => {
  // Format 0, ppq 96: note on C4, running status note "off" (velocity 0) after 96 ticks.
  const track = [0, 0x90, 60, 100, 96, 60, 0, 0, 0xc1, 5, 0, 0xff, 0x2f, 0];
  const bytes = [
    0x4d,
    0x54,
    0x68,
    0x64,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    0,
    96,
    0x4d,
    0x54,
    0x72,
    0x6b,
    0,
    0,
    0,
    track.length,
    ...track,
  ];
  const file = readMidiFile(Uint8Array.from(bytes).buffer);
  expect(file.tracks.map((t) => t.channel)).toEqual([1, 2]);
  expect(file.tracks[0].events).toEqual([{ k: 'note', t: 0, n: 60, v: 100, d: 96 }]);
  expect(file.tracks[1].events).toEqual([{ k: 'pc', t: 96, p: 5 }]);
  expect(() => readMidiFile(new ArrayBuffer(4))).toThrow();
});

it('plays messages as time passes and catches up after a jump', () => {
  const s = song();
  const sent: [number, MidiBytes[]][] = [];
  const player = createMidiPlayer((track, messages) => sent.push([track, messages]));
  player.load(timeline({ song: s }));
  // Start at 0: the program and scene at 0 go out once.
  player.update(0, true);
  expect(sent).toEqual([
    [
      0,
      [
        [0xc0, 11],
        [0xb0, 34, 0],
      ],
    ],
  ]);
  sent.length = 0;
  player.update(0.6, true);
  expect(sent).toEqual([[1, [[0x99, 36, 100]]]]);
  sent.length = 0;
  // Pausing ends the sounding note.
  player.update(0.6, false);
  expect(sent).toEqual([[1, [[0x89, 36, 0]]]]);
  sent.length = 0;
  // Jump to 4.5 s: program 13 and scene 2 are in effect there; nothing else is new.
  player.update(4.5, true);
  expect(sent).toEqual([
    [
      0,
      [
        [0xc0, 12],
        [0xb0, 34, 1],
      ],
    ],
  ]);
  sent.length = 0;
  // Loop back to 2.5 s: only what differs from the device's state is sent again.
  player.update(5, true);
  player.update(2.5, true);
  expect(sent).toEqual([[0, [[0xc0, 11]]]]);
  sent.length = 0;
  player.update(2.6, true);
  expect(sent).toEqual([]);
});

it('leaves out muted tracks and plays only solo tracks', () => {
  const s = song();
  s.tracks[1].mute = true;
  expect(new Set(timeline({ song: s }).map((m) => m.track))).toEqual(new Set([0]));
  s.tracks[1].mute = false;
  s.tracks[1].solo = true;
  expect(new Set(timeline({ song: s }).map((m) => m.track))).toEqual(new Set([1]));
});
