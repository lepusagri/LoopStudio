import { expect, it } from 'vitest';
import { clearScene, copyScene, describeScene, normalizeScenes, usedScenes } from './presetBank';
import type { LibraryItem, Preset } from './sound';
import {
  matches,
  noFilter,
  normalizeTags,
  sceneEntries,
  suggestTones,
  tagsInUse,
  takeSuggestions,
  toneFromName,
  type Tone,
  type ToneFilter,
} from './tones';

const preset = (id: string, number: number, scenes: Preset['scenes']): Preset => ({
  id,
  number,
  name: id,
  role: 'guitar',
  chain: { links: [{ kind: 'nam', params: { input: number } }], levelDb: 0 },
  scenes,
});
const presets = [
  preset('b', 2, [{ tones: ['clean'] }, { name: 'Riff', tones: ['highgain'], tags: ['Song'] }]),
  preset('a', 1, [{ tones: ['crunch'], fav: true }, { name: 'Solo' }, { levelDb: 3 }]),
  { ...preset('v', 3, undefined), role: 'vocals' as const, number: undefined },
];
const found = (filter: Partial<ToneFilter>) =>
  sceneEntries(presets)
    .filter((entry) => matches(entry, { ...noFilter, ...filter }))
    .map((entry) => `${entry.preset.id}${entry.n}`);

it('stored tones, tags and stars are checked and kept', () => {
  const scenes = normalizeScenes([
    { tones: ['lead', 'clean', 'nonsense'], tags: [' Song ', 'song', '', 7], fav: true },
    { tones: [], tags: [], fav: 'yes' },
  ]);
  expect(scenes).toEqual([{ tones: ['clean', 'lead'], tags: ['Song'], fav: true }]);
  expect(normalizeTags('x')).toBeUndefined();
});

it('a described scene exists, and is gone again without its description', () => {
  const scenes = describeScene(undefined, 3, { tones: ['lead'] });
  expect(usedScenes(preset('x', 1, scenes))).toEqual([1, 3]);
  expect(describeScene(scenes, 3, { tones: [] })).toBeUndefined();
});

it('a scene that changes the same as another has its tones; back at scene 1 it has none', () => {
  const scenes = normalizeScenes([{}, { levelDb: 2, tones: ['lead'], tags: ['A'] }, { tags: ['B'] }]);
  expect(copyScene(scenes, 2, 3)?.[2]).toEqual({ levelDb: 2, tones: ['lead'], tags: ['B'] });
  expect(clearScene(scenes, 2)?.[1]).toEqual({ tags: ['A'] });
});

it('finds scenes by any of the tones, narrowed by tags and stars', () => {
  expect(found({})).toEqual(['a1', 'a2', 'a3', 'b1', 'b2']);
  expect(found({ tones: ['clean', 'crunch'] })).toEqual(['a1', 'b1']);
  expect(found({ tones: ['clean', 'crunch'], fav: true })).toEqual(['a1']);
  expect(found({ untold: true })).toEqual(['a2', 'a3']);
  expect(found({ untold: true, tones: ['clean'] })).toEqual(['a2', 'a3', 'b1']);
  expect(found({ tags: ['song'] })).toEqual(['b2']);
  expect(tagsInUse(sceneEntries(presets))).toEqual(['Song']);
});

it('finds scenes by the tone of their amp model and by the effects that are on', () => {
  const file = (id: string, more: Partial<LibraryItem>): LibraryItem => ({
    id,
    name: id,
    kind: 'model',
    detail: '',
    category: 'head',
    file: `/library/${id}.nam`,
    ...more,
  });
  const library = [
    file('boost', { category: 'pedal', heard: 'highgain' }),
    file('amp', { heard: 'crunch', measured: true }),
    file('hot', { heard: 'crunch', tone: 'highgain' }),
  ];
  const nam = (id: string, bypass = false) => ({
    kind: 'nam',
    bypass,
    files: { model: `/elsewhere/${id}.nam` },
  });
  const rig: Preset = {
    ...preset('r', 1, [
      {},
      { links: [null, { bypass: true }, { bypass: false }, { bypass: false }] },
      { name: 'Own', tones: ['lead'], links: [null, null, null, null, { params: { mix: 0 } }] },
    ]),
    chain: {
      links: [
        nam('amp'),
        nam('hot'),
        nam('boost', true),
        { kind: 'delay', bypass: true },
        { kind: 'reverb' },
      ],
    },
  };
  const entries = sceneEntries([rig], library);
  expect(entries.map(({ amp, effects }) => [amp, effects])).toEqual([
    ['highgain', ['reverb']],
    ['crunch', ['delay', 'reverb']],
    ['highgain', []],
  ]);
  const by = (filter: Partial<ToneFilter>) =>
    entries.filter((entry) => matches(entry, { ...noFilter, ...filter })).map((entry) => entry.n);
  expect(by({ tones: ['highgain'] })).toEqual([1]);
  expect(by({ tones: ['lead'] })).toEqual([3]);
  expect(by({ effects: ['delay', 'reverb'] })).toEqual([2]);
  expect(by({ untold: true })).toEqual([]);
});

it('reads tones from whole words in names only', () => {
  expect(toneFromName('Clean-Part')).toBe('clean');
  expect(toneFromName('Solo Refrain')).toBe('lead');
  expect(toneFromName('High-Gain')).toBe('highgain');
  expect(toneFromName('Bassman')).toBeUndefined();
  expect(toneFromName(undefined)).toBeUndefined();
});

it('suggests by name first, measures the rest as the scene plays, and leaves out the unknown', async () => {
  const asked: unknown[] = [];
  const measure = (answer: Tone | null) => (chains: Preset['chain'][]) => {
    asked.push(...chains);
    return Promise.resolve(chains.map(() => answer));
  };
  const list = await suggestTones(presets, measure('edge'));
  expect(list.map(({ preset: p, n, tone, measured }) => [p.id, n, tone, measured])).toEqual([
    ['a', 2, 'lead', false],
    ['a', 3, 'edge', true],
  ]);
  expect(asked).toEqual([{ links: presets[1].chain.links, levelDb: 3 }]);
  expect(await suggestTones(presets, measure(null))).toHaveLength(1);

  const [saved, ...others] = takeSuggestions(list);
  expect(others).toEqual([]);
  expect(saved.scenes).toEqual([
    { tones: ['crunch'], fav: true },
    { name: 'Solo', tones: ['lead'] },
    { levelDb: 3, tones: ['edge'] },
  ]);
});
