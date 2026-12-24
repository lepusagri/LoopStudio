import type { ChainSpec, LinkSpec, Preset } from './sound';
import { normalizeTags, normalizeTones, type Tone } from './tones';

/**
 * Preset places and scenes. Guitar presets have a place from 1 to 99 that MIDI program changes
 * call up. Scene 1 is the preset itself; scenes 2 to 8 switch links on or off and change values
 * of the same chain (never its effects or files), so the engine changes them without loading
 * anything.
 */
export const PLACES = 99;
export const SCENE_COUNT = 8;

/** What a scene changes in one link; missing values are the preset's. */
export type SceneLink = { bypass?: boolean; params?: Record<string, number> };
/** What the user says about how a scene sounds, to find it by (see tones.ts). */
export type SceneInfo = { tones?: Tone[]; tags?: string[]; fav?: boolean };
/** A scene: its name, how it sounds and what it changes, link by link in the chain's order. */
export type Scene = { name?: string; links?: (SceneLink | null)[]; levelDb?: number } & SceneInfo;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Validates stored scenes; undefined when there are none. */
export function normalizeScenes(value: unknown): Scene[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const scenes = value.slice(0, SCENE_COUNT).map((raw): Scene => {
    const v = (raw ?? {}) as Record<string, unknown>;
    const scene: Scene = {};
    if (typeof v.name === 'string' && v.name.trim()) scene.name = v.name.trim().slice(0, 40);
    if (finite(v.levelDb)) scene.levelDb = v.levelDb;
    scene.tones = normalizeTones(v.tones);
    scene.tags = normalizeTags(v.tags);
    if (v.fav === true) scene.fav = true;
    if (Array.isArray(v.links))
      scene.links = v.links.slice(0, 32).map((l) => {
        if (!l || typeof l !== 'object') return null;
        const link = l as Record<string, unknown>;
        const out: SceneLink = {};
        if (typeof link.bypass === 'boolean') out.bypass = link.bypass;
        if (link.params && typeof link.params === 'object') {
          const params = Object.entries(link.params as Record<string, unknown>).filter(([, x]) => finite(x));
          if (params.length) out.params = Object.fromEntries(params) as Record<string, number>;
        }
        return out.bypass === undefined && !out.params ? null : out;
      });
    return scene;
  });
  return tidy(scenes);
}

const described = (scene: Scene) => !!(scene.tones?.length || scene.tags?.length || scene.fav);

/** Without empty scenes at the end and empty link entries; undefined when nothing is left. */
function tidy(scenes: Scene[]): Scene[] | undefined {
  const out = scenes.map((scene) => {
    const links = scene.links?.map((l) => (l && (l.bypass !== undefined || l.params) ? l : null));
    while (links?.length && !links[links.length - 1]) links.pop();
    const next: Scene = { ...scene };
    if (links?.length) next.links = links;
    else delete next.links;
    if (!next.tones?.length) delete next.tones;
    if (!next.tags?.length) delete next.tags;
    if (!next.fav) delete next.fav;
    return next;
  });
  const empty = (s: Scene) => !s.name && !s.links && s.levelDb === undefined && !described(s);
  while (out.length && empty(out[out.length - 1])) out.pop();
  return out.length ? out : undefined;
}

/** The chain scene `n` (1 to 8) makes of `chain`. */
export function applyScene(chain: ChainSpec, scenes: Scene[] | undefined, n: number | undefined): ChainSpec {
  const scene = n && n > 1 ? scenes?.[n - 1] : undefined;
  if (!scene) return chain;
  return {
    ...chain,
    levelDb: scene.levelDb ?? chain.levelDb,
    links: chain.links.map((link, i) => {
      const own = scene.links?.[i];
      if (!own) return link;
      return {
        ...link,
        bypass: own.bypass ?? link.bypass,
        params: own.params ? { ...link.params, ...own.params } : link.params,
      };
    }),
  };
}

export function sceneName(scenes: Scene[] | undefined, n: number): string {
  return scenes?.[n - 1]?.name ?? '';
}

/** Whether scene `n` exists: scene 1 always, the others when named, described or changing something. */
export function sceneUsed(scenes: Scene[] | undefined, n: number): boolean {
  if (n === 1) return true;
  const scene = scenes?.[n - 1];
  return (
    !!scene &&
    (!!scene.name || !!scene.links?.some(Boolean) || scene.levelDb !== undefined || described(scene))
  );
}

/** The scenes of `preset` that exist, by number. */
export function usedScenes(preset: Preset | undefined): number[] {
  const list: number[] = [];
  for (let n = 1; n <= SCENE_COUNT; n++) if (sceneUsed(preset?.scenes, n)) list.push(n);
  return list;
}

/** "Scene 3 · Lead" style label parts. */
export function sceneLabel(scenes: Scene[] | undefined, n: number, word: string): string {
  const name = sceneName(scenes, n);
  return name ? `${word} ${n} · ${name}` : `${word} ${n}`;
}

function withScene(
  scenes: Scene[] | undefined,
  n: number,
  change: (scene: Scene) => Scene,
): Scene[] | undefined {
  const list = [...(scenes ?? [])];
  while (list.length < n) list.push({});
  list[n - 1] = change({ ...list[n - 1] });
  return tidy(list);
}

const sameValue = (link: LinkSpec, id: string, value: number, defaults: Record<string, number>) =>
  (link.params?.[id] ?? defaults[id]) === value;

/**
 * Changes link `index` in scene `n` (2 to 8): its switch and values. A value equal to the preset's
 * is no change of the scene and is dropped. `defaults` are the plugin's default values.
 */
export function editScene(
  chain: ChainSpec,
  scenes: Scene[] | undefined,
  n: number,
  index: number,
  patch: SceneLink,
  defaults: Record<string, number> = {},
): Scene[] | undefined {
  const base = chain.links[index];
  if (!base || n < 2) return scenes;
  return withScene(scenes, n, (scene) => {
    const links = [...(scene.links ?? [])];
    while (links.length <= index) links.push(null);
    const own: SceneLink = { ...links[index] };
    if (patch.bypass !== undefined) {
      if (patch.bypass === !!base.bypass) delete own.bypass;
      else own.bypass = patch.bypass;
    }
    if (patch.params) {
      const params = { ...own.params };
      for (const [id, value] of Object.entries(patch.params)) {
        if (sameValue(base, id, value, defaults)) delete params[id];
        else params[id] = value;
      }
      if (Object.keys(params).length) own.params = params;
      else delete own.params;
    }
    links[index] = own;
    return { ...scene, links };
  });
}

/** Scene `n`'s own level (none: the preset's). */
export function setSceneLevel(
  chain: ChainSpec,
  scenes: Scene[] | undefined,
  n: number,
  levelDb: number,
): Scene[] | undefined {
  if (n < 2) return scenes;
  return withScene(scenes, n, (scene) => {
    const next = { ...scene };
    if (levelDb === (chain.levelDb ?? 0)) delete next.levelDb;
    else next.levelDb = levelDb;
    return next;
  });
}

/** What scene `n` changes in link `index`: whether its switch, and which values. */
export function sceneChanges(scenes: Scene[] | undefined, n: number, index: number) {
  const own = n > 1 ? scenes?.[n - 1]?.links?.[index] : undefined;
  return { bypass: own?.bypass !== undefined, params: Object.keys(own?.params ?? {}) };
}

/** Scene `n` without its own value `id` of link `index` (or its own switch, for "bypass"). */
export function resetInScene(
  scenes: Scene[] | undefined,
  n: number,
  index: number,
  id: string,
): Scene[] | undefined {
  if (n < 2 || !scenes?.[n - 1]) return scenes;
  return withScene(scenes, n, (scene) => {
    const links = [...(scene.links ?? [])];
    const own: SceneLink = { ...links[index] };
    if (id === 'bypass') delete own.bypass;
    else if (own.params) {
      const params = { ...own.params };
      delete params[id];
      own.params = Object.keys(params).length ? params : undefined;
      if (!own.params) delete own.params;
    }
    links[index] = own;
    return { ...scene, links };
  });
}

/**
 * Scenes without their choice of value `value` for parameter `id` of link `index` (e.g. an amp
 * model that is removed): those scenes take the preset's value again.
 */
export function forgetInScenes(
  scenes: Scene[] | undefined,
  index: number,
  id: string,
  value: number,
): Scene[] | undefined {
  let next = scenes;
  for (let n = 2; n <= SCENE_COUNT; n++)
    if (next?.[n - 1]?.links?.[index]?.params?.[id] === value) next = resetInScene(next, n, index, id);
  return next;
}

export function renameScene(scenes: Scene[] | undefined, n: number, name: string): Scene[] | undefined {
  return withScene(scenes, n, (scene) => {
    const next = { ...scene };
    // Kept as typed (spaces between words come one key at a time); trimmed when read back.
    if (name.trim()) next.name = name.slice(0, 40);
    else delete next.name;
    return next;
  });
}

/** Says how scene `n` (1 to 8) sounds: its tones, tags or whether it is a favourite. */
export function describeScene(scenes: Scene[] | undefined, n: number, info: SceneInfo): Scene[] | undefined {
  return withScene(scenes, n, (scene) => ({ ...scene, ...info }));
}

/**
 * Scene `to` changes the same as scene `from` (1 = nothing) and so has its tones; its own name,
 * tags and star stay.
 */
export function copyScene(scenes: Scene[] | undefined, from: number, to: number): Scene[] | undefined {
  if (to < 2 || from === to) return scenes;
  const source = from > 1 ? scenes?.[from - 1] : undefined;
  return withScene(scenes, to, (scene) => {
    const next: Scene = {};
    if (scene.name) next.name = scene.name;
    if (scene.tags) next.tags = scene.tags;
    if (scene.fav) next.fav = true;
    if (source?.tones) next.tones = [...source.tones];
    if (source?.links)
      next.links = source.links.map((l) => (l ? { ...l, params: l.params && { ...l.params } } : null));
    if (source?.levelDb !== undefined) next.levelDb = source.levelDb;
    return next;
  });
}

/** Scene `n` without any change of its own (it sounds like scene 1); its name stays. */
export function clearScene(scenes: Scene[] | undefined, n: number): Scene[] | undefined {
  return copyScene(scenes, 1, n);
}

/** The scenes after a new link went in at `index`: what they change moves along. */
export function insertInScenes(scenes: Scene[] | undefined, index: number): Scene[] | undefined {
  if (!scenes) return scenes;
  return tidy(
    scenes.map((scene) =>
      scene.links && scene.links.length > index
        ? { ...scene, links: [...scene.links.slice(0, index), null, ...scene.links.slice(index)] }
        : scene,
    ),
  );
}

/** The scenes after a link moved from `from` to `to`: each keeps what it changes in that link. */
export function moveInScenes(scenes: Scene[] | undefined, from: number, to: number): Scene[] | undefined {
  if (!scenes) return scenes;
  return tidy(
    scenes.map((scene) => {
      if (!scene.links) return scene;
      const links = [...scene.links];
      while (links.length <= Math.max(from, to)) links.push(null);
      const [moved] = links.splice(from, 1);
      links.splice(to, 0, moved);
      return { ...scene, links };
    }),
  );
}

/** The scenes after link `index` was removed. */
export function removeFromScenes(scenes: Scene[] | undefined, index: number): Scene[] | undefined {
  if (!scenes) return scenes;
  return tidy(
    scenes.map((scene) =>
      scene.links ? { ...scene, links: scene.links.filter((_, i) => i !== index) } : scene,
    ),
  );
}

/** "07 · Crunch" for a numbered preset, else its name. */
export function presetLabel(preset: Preset): string {
  return preset.number ? `${String(preset.number).padStart(2, '0')} · ${preset.name}` : preset.name;
}

/** The guitar presets in the order of their places; those without one after, by name. */
export function guitarBank(presets: Preset[]): Preset[] {
  return presets
    .filter((p) => p.role === 'guitar')
    .sort((x, y) => (x.number ?? 1000) - (y.number ?? 1000) || x.name.localeCompare(y.name));
}

export function presetAt(presets: Preset[], number: number): Preset | undefined {
  return presets.find((p) => p.role === 'guitar' && p.number === number);
}

/** The lowest free place, if any. */
export function freePlace(presets: Preset[]): number | undefined {
  for (let n = 1; n <= PLACES; n++) if (!presetAt(presets, n)) return n;
  return undefined;
}

/**
 * Puts `preset` on place `to`. Returns the presets to save: it, and the one that was there, which
 * gets its old place (or none).
 */
export function movePlace(presets: Preset[], preset: Preset, to: number): Preset[] {
  if (preset.role !== 'guitar' || to < 1 || to > PLACES || preset.number === to) return [];
  const there = presetAt(presets, to);
  const moved: Preset = { ...preset, number: to };
  if (!there || there.id === preset.id) return [moved];
  return [moved, { ...there, number: preset.number }];
}

/** The guitar preset `by` places after (or before) `id`, round the bank. */
export function stepBank(presets: Preset[], id: string | undefined, by: 1 | -1): Preset | undefined {
  const bank = guitarBank(presets);
  if (!bank.length) return undefined;
  const at = bank.findIndex((p) => p.id === id);
  const next = at < 0 ? (by > 0 ? 0 : bank.length - 1) : (at + by + bank.length) % bank.length;
  return bank[next];
}

/** The next (or previous) scene of `preset` that exists, round them. */
export function stepScene(preset: Preset | undefined, scene: number | undefined, by: 1 | -1): number {
  const used = usedScenes(preset);
  const at = used.indexOf(scene ?? 1);
  return used[(Math.max(0, at) + by + used.length) % used.length] ?? 1;
}

/** A value turned in a plugin's own window: the plugin's number for it, 0 to 1, and before. */
export type PluginEdit = { id: number; value: number; before: number };

/**
 * Keeps what a plugin's own window changed where it belongs. In scene 1 the plugin's new state
 * goes into the preset, and values the preset sets itself take the turned ones. In scenes 2 to 8
 * only the turned values go into the scene, and the preset keeps each value from before, so that
 * the other scenes sound as they did. A change without turned values (a preset chosen inside the
 * plugin) belongs to the preset.
 */
export function keepWindowEdits(
  chain: ChainSpec,
  scenes: Scene[] | undefined,
  n: number,
  index: number,
  state: string,
  edits: PluginEdit[],
): { chain: ChainSpec; scenes: Scene[] | undefined } {
  const link = chain.links[index];
  if (!link) return { chain, scenes };
  const put = (next: LinkSpec) => ({ ...chain, links: chain.links.map((l, i) => (i === index ? next : l)) });
  if (n < 2 || !edits.length) {
    let params = link.params;
    for (const edit of edits) {
      const id = String(edit.id);
      if (params && id in params) params = { ...params, [id]: edit.value };
    }
    return { chain: put({ ...link, state, params }), scenes };
  }
  const own = scenes?.[n - 1]?.links?.[index]?.params ?? {};
  const params = { ...link.params };
  for (const edit of edits) {
    const id = String(edit.id);
    if (!(id in params) && !(id in own)) params[id] = edit.before;
  }
  const next = put({ ...link, params });
  const turned = Object.fromEntries(edits.map((edit) => [String(edit.id), edit.value]));
  return { chain: next, scenes: editScene(next, scenes, n, index, { params: turned }) };
}
