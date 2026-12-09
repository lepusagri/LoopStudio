import { expect, it } from 'vitest';
import {
  chainSummary,
  chainsToPrepare,
  engineChains,
  monitorInputs,
  newLink,
  normalizeLoopSound,
  roleInputs,
  soundFor,
  withRole,
  type BuiltinInfo,
  type Preset,
} from './sound';

const gate: BuiltinInfo = {
  kind: 'gate',
  name: 'Noise gate',
  stereo: false,
  params: [{ id: 'threshold', name: 'Threshold', min: -90, max: 0, default: -60, unit: 'dB' }],
  files: [],
};
const crunch: Preset = { id: 'a', name: 'Crunch', role: 'guitar', chain: { links: [newLink(gate)] } };
const plate: Preset = { id: 'b', name: 'Plate', role: 'vocals', chain: { links: [{ kind: 'reverb' }] } };

it('a loop takes its own presets and falls back to the project per role', () => {
  expect(soundFor({ guitar: 'x' }, { guitar: 'a', vocals: 'b' })).toEqual({ guitar: 'x', vocals: 'b' });
  expect(soundFor(undefined, undefined)).toEqual({});
  expect(withRole({ guitar: 'a' }, 'guitar', null)).toBeUndefined();
  expect(withRole({ guitar: 'a' }, 'vocals', 'b')).toEqual({ guitar: 'a', vocals: 'b' });
  expect(normalizeLoopSound({ guitar: 3, vocals: 'b' })).toEqual({ vocals: 'b' });
});

it('sends one chain per role with an input, leaving out bypassed and empty ones', () => {
  const inputs = { guitar: 0, vocals: 1 };
  const chosen = { guitar: 'a', vocals: 'b' };
  expect(engineChains([crunch, plate], chosen, inputs, {}, {})).toEqual([
    { input: 0, chain: crunch.chain },
    { input: 1, chain: plate.chain },
  ]);
  expect(engineChains([crunch, plate], chosen, inputs, { guitar: true }, {})).toEqual([
    { input: 1, chain: plate.chain },
  ]);
  // A preset of the other role is not used; a chain with every link off is left out.
  expect(engineChains([crunch, plate], { guitar: 'b' }, inputs, {}, {})).toEqual([]);
  const off = { links: [{ kind: 'gate', bypass: true }] };
  expect(engineChains([crunch], chosen, inputs, {}, { guitar: off })).toEqual([]);
  // The Sound page's draft is heard instead of the preset; two roles never share an input.
  const draft = { links: [{ kind: 'eq' }] };
  expect(engineChains([crunch, plate], chosen, { guitar: 0, vocals: 0 }, {}, { guitar: draft })).toEqual([
    { input: 0, chain: draft },
  ]);
});

it('monitors the inputs of the roles switched on, each once', () => {
  expect(monitorInputs({ guitar: true }, { guitar: 0, vocals: 1 })).toEqual([0]);
  expect(monitorInputs({ guitar: true, vocals: true }, { guitar: 2, vocals: 2 })).toEqual([2]);
  expect(monitorInputs({ vocals: true }, { guitar: 0, vocals: null })).toEqual([]);
});

it('takes the first two recorded inputs unless chosen', () => {
  expect(roleInputs({ inputs: [2, 3] }, null)).toEqual({ guitar: 2, vocals: 3 });
  expect(roleInputs({ inputs: [0] }, null)).toEqual({ guitar: 0, vocals: null });
  expect(roleInputs({ inputs: [0, 1] }, { guitar: 1, vocals: null })).toEqual({ guitar: 1, vocals: null });
  expect(roleInputs({ inputs: [0] }, { guitar: -1 })).toEqual({ guitar: 0, vocals: null });
});

it('summarises the links that are on', () => {
  expect(
    chainSummary({ links: [{ kind: 'gate' }, { kind: 'eq', bypass: true }, { kind: 'x' }] }, [gate]),
  ).toBe('Noise gate › x');
});

it('keeps the chains of all loops ready once each, the current ones first', () => {
  const lead: Preset = { id: 'c', name: 'Lead', role: 'guitar', chain: { links: [{ kind: 'eq' }] } };
  const inputs = { guitar: 0, vocals: 1 };
  const ready = chainsToPrepare(
    [crunch, plate, lead],
    [{ guitar: 'c' }, { guitar: 'a', vocals: 'b' }, { guitar: 'c' }, {}],
    inputs,
  );
  expect(ready).toEqual([lead.chain, crunch.chain, plate.chain]);
  // A role without an input needs no chain.
  expect(
    chainsToPrepare([crunch, plate], [{ guitar: 'a', vocals: 'b' }], { guitar: 0, vocals: null }),
  ).toEqual([crunch.chain]);
});
