import {
  ampModels,
  ampSlot,
  isLibraryFile,
  newLink,
  type BuiltinInfo,
  type FileFacts,
  type LibraryCategory,
  type LibraryItem,
  type LibraryKind,
  type LinkSpec,
} from './sound';
import { t } from './i18n';
import type { Tone } from './tones';

/** The library's categories in the order of a signal path. */
export const CATEGORIES: LibraryCategory[] = ['pedal', 'head', 'rig', 'cab'];

/** Which categories a file can go into: a capture is no cabinet, an impulse response no amp. */
export const categoriesOf = (kind: LibraryKind): LibraryCategory[] =>
  kind === 'model' ? ['pedal', 'head', 'rig'] : ['cab', 'pedal'];

export function categoryName(category: LibraryCategory, many = false): string {
  switch (category) {
    case 'pedal':
      return many ? t('Pedals') : t('Pedal');
    case 'head':
      return many ? t('Amp heads') : t('Amp head');
    case 'rig':
      return t('Amp + cab');
    case 'cab':
      return many ? t('Cabinets') : t('Speaker cabinet');
  }
}

/** Where a file belongs; impulse responses nobody sorted are cabinets, captures unsorted. */
export const categoryOf = (item: Pick<LibraryItem, 'kind' | 'category'>): LibraryCategory | null =>
  item.category ?? (item.kind === 'ir' ? 'cab' : null);

/** Whether a file has a tone: amp models do; pedals say little about the sound they end up in. */
export const hasTone = (item: Pick<LibraryItem, 'kind' | 'category'>) =>
  item.kind === 'model' && item.category !== 'pedal';

/** How an amp model sounds: as the user says, else as measured; null: not known. */
export const toneOf = (item: LibraryItem): Tone | null =>
  hasTone(item) ? (item.tone ?? item.heard ?? null) : null;

/**
 * The files of a category and tone (null: any) whose name, gear or maker holds every word of
 * `query`.
 */
export function findInLibrary(
  items: LibraryItem[],
  { category, tone, query }: { category: LibraryCategory | null; tone: Tone | null; query: string },
  facts: Record<string, FileFacts> = {},
): LibraryItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (category && categoryOf(item) !== category) return false;
    if (tone && toneOf(item) !== tone) return false;
    const said = facts[item.id];
    const text = [item.name, said?.name, said?.gear, said?.modeledBy].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * A NAM block without amp model `n`. Where that one sounded, the first one left does: the
 * preset must not point to an empty slot.
 */
export function withoutAmpModel(link: LinkSpec, n: number): LinkSpec {
  const files = Object.fromEntries(Object.entries(link.files ?? {}).filter(([slot]) => slot !== ampSlot(n)));
  const params = { ...link.params };
  const left = ampModels({ files });
  if (Math.round(params.model ?? 1) === n) {
    if (left.length && left[0] !== 1) params.model = left[0];
    else delete params.model;
  }
  return { ...link, files, params };
}

/** The category most of the files suggest; the first of the kind when none does. */
export function commonCategory(
  files: { kind: LibraryKind; category: LibraryCategory | null }[],
  kind: LibraryKind,
): LibraryCategory {
  const count = (category: LibraryCategory) =>
    files.filter((file) => file.kind === kind && file.category === category).length;
  const fallback: LibraryCategory = kind === 'model' ? 'head' : 'cab';
  return categoriesOf(kind).reduce((best, c) => (count(c) > count(best) ? c : best), fallback);
}

/** Library files under their categories, unsorted ones last; empty groups are left out. */
export function byCategory(items: LibraryItem[]) {
  return [...CATEGORIES, null]
    .map((category) => ({ category, items: items.filter((item) => categoryOf(item) === category) }))
    .filter((group) => group.items.length > 0);
}

/** The library file that sounds in a block. */
function soundingFile(link: LinkSpec | undefined, library: LibraryItem[]) {
  if (!link || (link.kind !== 'nam' && link.kind !== 'cabinet')) return undefined;
  const slot = link.kind === 'nam' ? ampSlot(Math.round(link.params?.model ?? 1)) : 'ir';
  return library.find((i) => isLibraryFile(i, link.files?.[slot]));
}

/** The category of the file that sounds in a block; undefined without a library file. */
export function soundingCategory(link: LinkSpec | undefined, library: LibraryItem[]) {
  const item = soundingFile(link, library);
  return item && categoryOf(item);
}

/** The tone a chain has from its amp model: the last one that is on and no pedal. */
export function chainTone(links: LinkSpec[], library: LibraryItem[]): Tone | null {
  const amps = links
    .filter((link) => link.kind === 'nam' && !link.bypass)
    .map((link) => soundingFile(link, library))
    .filter((item) => item && hasTone(item));
  const amp = amps[amps.length - 1];
  return amp ? toneOf(amp) : null;
}

/** The cabinet block behind block `index`, passing over pedals that are impulse responses. */
const cabinetAfter = (links: LinkSpec[], index: number, library: LibraryItem[]) =>
  links.findIndex(
    (link, i) => i > index && link.kind === 'cabinet' && soundingCategory(link, library) !== 'pedal',
  );

/**
 * What a change of the amp in block `index` means for the cabinet behind it: off when the new
 * capture has a cabinet of its own, on again when the one before had and the new one is a head.
 */
export function cabinetSwitch(
  before: LinkSpec[],
  after: LinkSpec[],
  index: number,
  library: LibraryItem[],
): { index: number; bypass: boolean } | null {
  const now = soundingCategory(after[index], library);
  const was = soundingCategory(before[index], library);
  if (after[index]?.kind !== 'nam' || now === was) return null;
  const cabinet = cabinetAfter(after, index, library);
  if (cabinet < 0) return null;
  const off = !!after[cabinet].bypass;
  if (now === 'rig' && !off) return { index: cabinet, bypass: true };
  if (now === 'head' && was === 'rig' && off) return { index: cabinet, bypass: false };
  return null;
}

/** The chain with `item` in `slot` of block `index`, and the cabinet behind it switched to match. */
export function withFile(
  links: LinkSpec[],
  index: number,
  slot: string,
  item: LibraryItem,
  library: LibraryItem[],
): LinkSpec[] {
  const next = links.map((l, i) => (i === index ? { ...l, files: { ...l.files, [slot]: item.file } } : l));
  const cabinet = cabinetSwitch(links, next, index, library);
  if (cabinet) next[cabinet.index] = { ...next[cabinet.index], bypass: cabinet.bypass };
  return next;
}

/** Whether block `index` brings its own cabinet, and what the cabinet block behind it does. */
export function doubleCabinet(links: LinkSpec[], index: number, library: LibraryItem[]) {
  if (links[index]?.kind !== 'nam' || soundingCategory(links[index], library) !== 'rig') return null;
  const cabinet = cabinetAfter(links, index, library);
  if (cabinet < 0) return null;
  return links[cabinet].bypass ? ('off' as const) : ('on' as const);
}

/**
 * What a real guitar cabinet on the output means for a chain: the cabinet blocks the engine passes
 * over (not impulse responses sorted as pedals), and the amp that has a cabinet of its own in its
 * file, which nothing can take out (-1: none).
 */
export function realCabinet(links: LinkSpec[], library: LibraryItem[]) {
  const on = (link: LinkSpec, kind: string) => link.kind === kind && !link.bypass;
  return {
    skipped: links.flatMap((link, i) =>
      on(link, 'cabinet') && soundingCategory(link, library) !== 'pedal' ? [i] : [],
    ),
    rig: links.findIndex((link) => on(link, 'nam') && soundingCategory(link, library) === 'rig'),
  };
}

/**
 * Puts a library file into the chain. The file's kind decides the block; its category the place:
 * a pedal gets a block of its own before the amp, an amp or cabinet takes the place of the one
 * there or gets a new block. `inserted` says whether the blocks from `at` on moved.
 */
export function placeInChain(
  links: LinkSpec[],
  infos: BuiltinInfo[],
  item: LibraryItem,
  library: LibraryItem[],
): { links: LinkSpec[]; at: number; inserted: boolean } | null {
  const kind = item.kind === 'model' ? 'nam' : 'cabinet';
  const info = infos.find((i) => i.kind === kind);
  if (!info) return null;
  const pedal = categoryOf(item) === 'pedal';
  const main = (of: string) =>
    links.findIndex((link) => link.kind === of && soundingCategory(link, library) !== 'pedal');
  const there = pedal ? -1 : main(kind);
  if (there >= 0) {
    const link = links[there];
    const slot = kind === 'nam' ? ampSlot(Math.round(link.params?.model ?? 1)) : 'ir';
    const next = links.map((l, i) =>
      i === there ? { ...l, bypass: false, files: { ...l.files, [slot]: item.file } } : l,
    );
    const cabinet = cabinetSwitch(links, next, there, library);
    if (cabinet) next[cabinet.index] = { ...next[cabinet.index], bypass: cabinet.bypass };
    return { links: next, at: there, inserted: false };
  }
  const amp = main('nam');
  const cab = main('cabinet');
  let at = links.length;
  if (pedal && amp >= 0) at = amp;
  else if (kind === 'cabinet' && !pedal && amp >= 0) at = amp + 1;
  else if (cab >= 0) at = cab;
  const link: LinkSpec = {
    ...newLink(info),
    files: { [kind === 'nam' ? ampSlot(1) : 'ir']: item.file },
  };
  const next = [...links];
  next.splice(at, 0, link);
  if (!pedal && categoryOf(item) === 'rig') {
    const cabinet = cabinetAfter(next, at, library);
    if (cabinet >= 0) next[cabinet] = { ...next[cabinet], bypass: true };
  }
  return { links: next, at, inserted: true };
}
