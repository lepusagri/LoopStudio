import { expect, it } from 'vitest';
import {
  actionFor,
  bind,
  createMidiDecoder,
  describeTrigger,
  normalizeMidiPrefs,
  unbind,
  type MidiTrigger,
} from './midiControl';

it('reads note-on, controller presses and program changes', () => {
  const decode = createMidiDecoder();
  expect(decode([0x90, 60, 100])).toEqual({ kind: 'note', channel: 1, number: 60 });
  expect(decode([0x90, 60, 0])).toBeNull();
  expect(decode([0x80, 60, 0])).toBeNull();
  expect(decode([0xc9, 2])).toEqual({ kind: 'program', channel: 10, number: 2 });
  // A foot switch: press, held value, release, press again.
  expect(decode([0xb0, 64, 127])).toEqual({ kind: 'cc', channel: 1, number: 64 });
  expect(decode([0xb0, 64, 120])).toBeNull();
  expect(decode([0xb0, 64, 0])).toBeNull();
  expect(decode([0xb0, 64, 127])).toEqual({ kind: 'cc', channel: 1, number: 64 });
  expect(decode([0xf8])).toBeNull();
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
  ).toEqual({ enabled: true, bindings: { playPause: { kind: 'cc', channel: 1, number: 64 } } });
  expect(normalizeMidiPrefs(null)).toEqual({ enabled: false, bindings: {} });
});
