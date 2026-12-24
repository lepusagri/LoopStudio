import { t } from './i18n';
import { applyScene, describeScene, guitarBank, usedScenes, type Scene } from './presetBank';
import type { Preset } from './sound';

/**
 * How scenes sound, to choose them by: a few fixed tones (a scene may have several), the user's
 * own tags and a star. The names are stored; "clean" to "highgain" are also what the engine
 * measures (Rust: `fx/tone.rs`).
 */
export const TONES = ['clean', 'edge', 'crunch', 'highgain', 'lead', 'acoustic', 'bass'] as const;
export type Tone = (typeof TONES)[number];
export const TAG_LENGTH = 24;
const TAGS = 12;

export function toneName(tone: Tone): string {
  return {
    clean: t('Clean'),
    edge: t('Edge'),
    crunch: t('Crunch'),
    highgain: t('High gain'),
    lead: t('Lead'),
    acoustic: t('Acoustic'),
    bass: t('Bass'),
  }[tone];
}

/** Validates stored tones, in the order of [`TONES`]; undefined when there are none. */
export function normalizeTones(value: unknown): Tone[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tones = TONES.filter((tone) => value.includes(tone));
  return tones.length ? tones : undefined;
}

/** Validates stored tags: trimmed, each once (upper and lower case are the same). */
export function normalizeTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tags: string[] = [];
  for (const raw of value) {
    const tag = typeof raw === 'string' ? raw.trim().slice(0, TAG_LENGTH).trim() : '';
    if (tag && !tags.some((other) => sameTag(other, tag))) tags.push(tag);
  }
  return tags.length ? tags.slice(0, TAGS) : undefined;
}
export const sameTag = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** `list` with `item` added, or without it when it is there. */
export const toggled = <T>(list: readonly T[] | undefined, item: T): T[] =>
  list?.includes(item) ? list.filter((x) => x !== item) : [...(list ?? []), item];

/** One scene of a guitar preset, as the chooser lists it. */
export type SceneEntry = { preset: Preset; n: number; scene: Scene };

/** Every scene there is, in the order of the bank. */
export function sceneEntries(presets: Preset[]): SceneEntry[] {
  return guitarBank(presets).flatMap((preset) =>
    usedScenes(preset).map((n) => ({ preset, n, scene: preset.scenes?.[n - 1] ?? {} })),
  );
}

/** The tags in use, each once, by name. */
export function tagsInUse(entries: SceneEntry[]): string[] {
  const tags = normalizeAll(entries.flatMap((entry) => entry.scene.tags ?? []));
  return tags.sort((a, b) => a.localeCompare(b));
}
const normalizeAll = (all: string[]) => all.filter((tag, i) => all.findIndex((x) => sameTag(x, tag)) === i);

/** What the chooser shows: any of the tones, any of the tags, and only starred ones. */
export type ToneFilter = { tones: Tone[]; untold: boolean; fav: boolean; tags: string[] };
export const noFilter: ToneFilter = { tones: [], untold: false, fav: false, tags: [] };
export const filtering = (f: ToneFilter) => !!(f.tones.length || f.untold || f.fav || f.tags.length);

export function matches({ scene }: SceneEntry, filter: ToneFilter): boolean {
  const { tones = [], tags = [] } = scene;
  const byTone = filter.tones.some((tone) => tones.includes(tone)) || (filter.untold && !tones.length);
  return (
    (byTone || (!filter.tones.length && !filter.untold)) &&
    (!filter.fav || !!scene.fav) &&
    (!filter.tags.length || filter.tags.some((tag) => tags.some((own) => sameTag(own, tag))))
  );
}

/** Words in a scene's name that say how it sounds. The first that fits counts. */
const WORDS: [RegExp, Tone][] = [
  [/\b(lead|solo)\b/, 'lead'],
  [/\b(acoustic|akustik|akustisch)\b/, 'acoustic'],
  [/\b(high[ -]?gain|metal)\b/, 'highgain'],
  [/\bcrunch\b/, 'crunch'],
  [/\b(edge|break[ -]?up)\b/, 'edge'],
  [/\b(clean|cleaner)\b/, 'clean'],
  [/\bbass\b/, 'bass'],
];
export function toneFromName(name: string | undefined): Tone | undefined {
  const text = (name ?? '').toLocaleLowerCase();
  return WORDS.find(([word]) => word.test(text))?.[1];
}

export type Suggestion = SceneEntry & { tone: Tone; measured: boolean };

/**
 * A tone for every scene that has none: from its name, else as `measure` hears its chain. Scenes
 * neither can judge are left out.
 */
export async function suggestTones(
  presets: Preset[],
  measure: (chains: Preset['chain'][]) => Promise<(Tone | null)[]>,
): Promise<Suggestion[]> {
  const open = sceneEntries(presets).filter((entry) => !entry.scene.tones?.length);
  const named = open.map((entry) => toneFromName(entry.scene.name));
  const rest = open.filter((_, i) => !named[i]);
  const heard = await measure(rest.map(({ preset, n }) => applyScene(preset.chain, preset.scenes, n)));
  return open.flatMap((entry, i) => {
    const tone = named[i] ?? heard[rest.indexOf(entry)];
    return tone ? [{ ...entry, tone, measured: !named[i] }] : [];
  });
}

/** The presets to save when the suggestions are taken over. */
export function takeSuggestions(taken: Suggestion[]): Preset[] {
  const changed = new Map<string, Preset>();
  for (const { preset, n, tone } of taken) {
    const now = changed.get(preset.id) ?? preset;
    changed.set(preset.id, { ...now, scenes: describeScene(now.scenes, n, { tones: [tone] }) });
  }
  return [...changed.values()];
}
