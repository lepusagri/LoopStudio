import { expect, it } from 'vitest';
import {
  applyScene,
  clearScene,
  copyScene,
  editScene,
  freePlace,
  insertInScenes,
  guitarBank,
  movePlace,
  moveInScenes,
  normalizeScenes,
  presetLabel,
  removeFromScenes,
  renameScene,
  resetInScene,
  sceneChanges,
  setSceneLevel,
  stepBank,
  stepScene,
  usedScenes,
} from './presetBank';
import type { ChainSpec, Preset } from './sound';

const chain: ChainSpec = {
  links: [
    { kind: 'compressor', params: { threshold: -20 } },
    { kind: 'nam', params: { input: 0 } },
    { kind: 'reverb', bypass: false },
  ],
  levelDb: 0,
};

it('a scene switches links and changes values of the same chain', () => {
  let scenes = editScene(chain, undefined, 2, 2, { bypass: true });
  scenes = editScene(chain, scenes, 2, 1, { params: { input: 6 } });
  scenes = setSceneLevel(chain, scenes, 2, -3);
  const two = applyScene(chain, scenes, 2);
  expect(two.links[2].bypass).toBe(true);
  expect(two.links[1].params).toEqual({ input: 6 });
  expect(two.levelDb).toBe(-3);
  expect(two.links.map((l) => l.kind)).toEqual(chain.links.map((l) => l.kind));
  // Scene 1 is the preset itself; an unknown scene changes nothing.
  expect(applyScene(chain, scenes, 1)).toBe(chain);
  expect(applyScene(chain, scenes, 5)).toEqual(chain);
  expect(sceneChanges(scenes, 2, 1)).toEqual({ bypass: false, params: ['input'] });
  expect(sceneChanges(scenes, 2, 2)).toEqual({ bypass: true, params: [] });
  // Back to the preset's value: no change of the scene any more.
  scenes = editScene(chain, scenes, 2, 2, { bypass: false });
  scenes = resetInScene(scenes, 2, 1, 'input');
  scenes = setSceneLevel(chain, scenes, 2, 0);
  expect(scenes).toBeUndefined();
});

it('a value equal to the default counts as the preset value', () => {
  const scenes = editScene(chain, undefined, 3, 1, { params: { output: 0 } }, { output: 0 });
  expect(scenes).toBeUndefined();
});

it('names, existence and stepping of scenes', () => {
  let scenes = renameScene(undefined, 1, 'Clean');
  scenes = renameScene(scenes, 3, 'Lead');
  scenes = editScene(chain, scenes, 5, 0, { bypass: true });
  const preset: Preset = { id: 'p', name: 'Crunch', role: 'guitar', chain, scenes };
  expect(usedScenes(preset)).toEqual([1, 3, 5]);
  expect(stepScene(preset, 1, 1)).toBe(3);
  expect(stepScene(preset, 5, 1)).toBe(1);
  expect(stepScene(preset, undefined, -1)).toBe(5);
  expect(normalizeScenes(JSON.parse(JSON.stringify(scenes)))).toEqual(scenes);
  expect(normalizeScenes([{ name: 3, links: [{ bypass: 'x', params: { a: 'b' } }] }])).toBeUndefined();
});

it('scenes keep their changes when links move or go', () => {
  const scenes = editScene(chain, undefined, 2, 2, { bypass: true });
  const moved = moveInScenes(scenes, 2, 0);
  expect(
    applyScene({ ...chain, links: [chain.links[2], chain.links[0], chain.links[1]] }, moved, 2).links[0]
      .bypass,
  ).toBe(true);
  expect(removeFromScenes(scenes, 2)).toBeUndefined();
  expect(removeFromScenes(scenes, 0)?.[1].links?.[1]).toEqual({ bypass: true });
});

it('places from 1 to 99: free ones, moving and swapping, stepping round the bank', () => {
  const a: Preset = { id: 'a', name: 'Clean', role: 'guitar', chain, number: 1 };
  const b: Preset = { id: 'b', name: 'Crunch', role: 'guitar', chain, number: 7 };
  const c: Preset = { id: 'c', name: 'Lead', role: 'guitar', chain };
  const v: Preset = { id: 'v', name: 'Plate', role: 'vocals', chain, number: 2 };
  const all = [c, b, a, v];
  expect(guitarBank(all).map((p) => p.id)).toEqual(['a', 'b', 'c']);
  expect(freePlace(all)).toBe(2);
  expect(presetLabel(b)).toBe('07 · Crunch');
  expect(presetLabel(c)).toBe('Lead');
  expect(movePlace(all, c, 9)).toEqual([{ ...c, number: 9 }]);
  expect(movePlace(all, a, 7)).toEqual([
    { ...a, number: 7 },
    { ...b, number: 1 },
  ]);
  expect(movePlace(all, a, 100)).toEqual([]);
  expect(movePlace(all, v, 3)).toEqual([]);
  expect(stepBank(all, 'b', 1)?.id).toBe('c');
  expect(stepBank(all, 'c', 1)?.id).toBe('a');
  expect(stepBank(all, undefined, -1)?.id).toBe('c');
});

it('copies and clears what a scene changes, keeping its name', () => {
  const scenes = [
    {},
    { name: 'Lead', links: [null, { bypass: false, params: { gain: 6 } }], levelDb: 2 },
    { name: 'Solo' },
  ];
  const copied = copyScene(scenes, 2, 3);
  expect(copied?.[2]).toEqual({
    name: 'Solo',
    links: [null, { bypass: false, params: { gain: 6 } }],
    levelDb: 2,
  });
  expect(copied?.[1]?.name).toBe('Lead');
  expect(clearScene(copied, 2)?.[1]).toEqual({ name: 'Lead' });
  expect(copyScene(scenes, 2, 1)).toBe(scenes);
});

it('moves scene changes along when a link goes in before them', () => {
  const scenes = [{}, { links: [{ bypass: true }, null, { params: { mix: 50 } }] }];
  expect(insertInScenes(scenes, 1)?.[1]?.links).toEqual([
    { bypass: true },
    null,
    null,
    { params: { mix: 50 } },
  ]);
  expect(insertInScenes(scenes, 3)).toEqual(scenes);
});
