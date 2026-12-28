import { expect, it } from 'vitest';
import { formatValue, knobShare, knobValue } from './knobValue';
import { pedalLook, pedalParams } from './pedalLooks';
import type { BuiltinInfo, ParamInfo } from './sound';

const param = (id: string, min: number, max: number, unit = 'dB'): ParamInfo => ({
  id,
  name: id,
  min,
  max,
  default: min,
  unit,
});

it('puts the first parameters on the knobs and leaves switches to the settings', () => {
  const info = {
    kind: 'gate',
    params: [param('on', 0, 1, ''), param('a', -90, 0), param('b', 0, 5), param('c', 0, 5)],
  } as unknown as BuiltinInfo;
  const look = pedalLook({ kind: 'gate' });
  expect(pedalParams(look, info).map(({ id }) => id)).toEqual(['a', 'b']);
  expect(pedalParams(look, undefined)).toEqual([]);
});

it('shows plugins and unknown effects as the pedal with a screen', () => {
  expect(pedalLook({ kind: 'something new' })).toBe(pedalLook({ kind: 'vst3' }));
});

it('keeps a turned knob on its steps and in its range', () => {
  expect(knobValue(param('a', -90, 0), 7)).toBe(0);
  expect(knobValue(param('a', -90, 0), -12.4)).toBe(-12);
  expect(knobShare(param('a', -90, 0), -45)).toBe(0.5);
  expect(formatValue(param('a', -12, 12), 3)).toBe('+3 dB');
});
