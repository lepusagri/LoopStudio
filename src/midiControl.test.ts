import { expect, it } from 'vitest';
import {
  actionFor,
  bind,
  comesFrom,
  createMidiDecoder,
  defaultMidiPrefs,
  defaultSoundPrefs,
  describeTrigger,
  normalizeMidiPrefs,
  programConflicts,
  soundMessage,
  unbind,
  type MidiTrigger,
} from './midiControl';

it('reads note-on, controller presses and program changes', () => {
  let clock = 0;
  const decode = createMidiDecoder(() => clock);
  expect(decode([0x90, 60, 100])).toEqual({ kind: 'note', channel: 1, number: 60 });
  expect(decode([0x90, 60, 0])).toBeNull();
  expect(decode([0x80, 60, 0])).toBeNull();
  expect(decode([0xc9, 2])).toEqual({ kind: 'program', channel: 10, number: 2 });
  // A foot switch: press, held value, release, press again.
  expect(decode([0xb0, 64, 127])).toEqual({ kind: 'cc', channel: 1, number: 64 });
  clock = 50;
  expect(decode([0xb0, 64, 120])).toBeNull();
  expect(decode([0xb0, 64, 0])).toBeNull();
  expect(decode([0xb0, 64, 127])).toEqual({ kind: 'cc', channel: 1, number: 64 });
  expect(decode([0xf8])).toBeNull();
});

it('counts buttons that send small values or never send 0', () => {
  let clock = 0;
  const decode = createMidiDecoder(() => clock);
  // Sends 1 on press and 0 on release.
  expect(decode([0xb0, 0x39, 1])).toEqual({ kind: 'cc', channel: 1, number: 57 });
  expect(decode([0xb0, 0x39, 0])).toBeNull();
  expect(decode([0xb0, 0x39, 1])).toEqual({ kind: 'cc', channel: 1, number: 57 });
  // Sends 1 on every press and nothing on release: a repeat right away is ignored, later it counts.
  clock = 100;
  expect(decode([0xb0, 0x39, 1])).toBeNull();
  clock = 800;
  expect(decode([0xb0, 0x39, 1])).toEqual({ kind: 'cc', channel: 1, number: 57 });
});

it('binds a control to one action only', () => {
  const pedal: MidiTrigger = { kind: 'cc', channel: 1, number: 64 };
  let bindings = bind({}, 'playPause', pedal);
  expect(actionFor(bindings, pedal)).toBe('playPause');
  bindings = bind(bindings, 'lyricsMark', pedal);
  expect(bindings.playPause).toBeUndefined();
  expect(actionFor(bindings, pedal)).toBe('lyricsMark');
  expect(actionFor(unbind(bindings, 'lyricsMark'), pedal)).toBeNull();
});

it('describes controls', () => {
  expect(describeTrigger({ kind: 'cc', channel: 1, number: 64 })).toBe('CC 64 · 1');
  expect(describeTrigger({ kind: 'program', channel: 2, number: 0 })).toBe('PC 1 · 2');
  expect(describeTrigger({ kind: 'note', channel: 10, number: 60 })).toBe('C4 · 10');
});

it('drops broken stored bindings', () => {
  expect(
    normalizeMidiPrefs({
      enabled: true,
      bindings: { playPause: { kind: 'cc', channel: 1, number: 64 }, markA: { kind: 'x' }, nope: 1 },
    }),
  ).toEqual({
    enabled: true,
    bindings: { playPause: { kind: 'cc', channel: 1, number: 64 } },
    sound: defaultSoundPrefs(),
    expression: null,
    listen: null,
  });
  expect(normalizeMidiPrefs(null)).toEqual(defaultMidiPrefs());
  expect(normalizeMidiPrefs({ sound: { presets: true, channel: 17, sceneCc: 20 } }).sound).toEqual({
    ...defaultSoundPrefs(),
    presets: true,
    sceneCc: 20,
  });
});

it('calls up guitar presets by program change and scenes by a controller value', () => {
  const prefs = {
    ...defaultMidiPrefs(),
    sound: { ...defaultSoundPrefs(), presets: true, scenes: true },
  };
  // Program 7 as devices show it is the byte 6.
  expect(soundMessage(prefs, [0xc0, 6])).toEqual({ preset: 7 });
  expect(soundMessage({ ...prefs, sound: { ...prefs.sound, firstIsOne: false } }, [0xc0, 6])).toEqual({
    preset: 6,
  });
  expect(soundMessage(prefs, [0xc1, 6])).toBeNull();
  expect(soundMessage({ ...prefs, sound: { ...prefs.sound, channel: 0 } }, [0xc1, 6])).toEqual({ preset: 7 });
  expect(soundMessage(prefs, [0xc0, 99])).toBeNull();
  expect(soundMessage(prefs, [0xb0, 34, 0])).toEqual({ scene: 1 });
  expect(soundMessage(prefs, [0xb0, 34, 2])).toEqual({ scene: 3 });
  expect(soundMessage(prefs, [0xb0, 34, 8])).toBeNull();
  expect(soundMessage(prefs, [0xb0, 35, 2])).toBeNull();
  expect(soundMessage({ ...prefs, sound: defaultSoundPrefs() }, [0xc0, 6])).toBeNull();
  // A program assigned to an action stays with it.
  const bound = { ...prefs, bindings: { nextSong: { kind: 'program' as const, channel: 1, number: 3 } } };
  expect(soundMessage(bound, [0xc0, 3])).toBeNull();
  expect(programConflicts(bound)).toEqual([{ place: 4, action: 'nextSong' }]);
});

it('knows the control that plays the piece in the ear games', () => {
  const pedal: MidiTrigger = { kind: 'program', channel: 1, number: 3 };
  expect(normalizeMidiPrefs({ listen: pedal }).listen).toEqual(pedal);
  expect(normalizeMidiPrefs({ listen: { kind: 'x' } }).listen).toBeNull();
  expect(comesFrom(pedal, [0xc0, 3])).toBe(true);
  expect(comesFrom(pedal, [0xc0, 4])).toBe(false);
  expect(comesFrom(pedal, [0xc1, 3])).toBe(false);
  expect(comesFrom({ kind: 'cc', channel: 1, number: 3 }, [0xb0, 3, 0])).toBe(true);
  expect(comesFrom(null, [0xc0, 3])).toBe(false);
});
