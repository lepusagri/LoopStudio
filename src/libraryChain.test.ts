import { expect, it } from 'vitest';
import type { BuiltinInfo, LibraryCategory, LibraryItem, LibraryKind, LinkSpec } from './sound';
import {
  byCategory,
  cabinetSwitch,
  commonCategory,
  doubleCabinet,
  findInLibrary,
  placeInChain,
  realCabinet,
  soundingCategory,
  withFile,
  withoutAmpModel,
} from './libraryChain';
import { sortDropped } from './fileDrag';

const item = (id: string, kind: LibraryKind, category: LibraryCategory | null): LibraryItem => ({
  id,
  name: id,
  kind,
  detail: '',
  category,
  file: `/lib/${id}.${kind === 'model' ? 'nam' : 'wav'}`,
});
const drive = item('drive', 'model', 'pedal');
const acoustic = item('acoustic', 'ir', 'pedal');
const head = item('head', 'model', 'head');
const rig = item('rig', 'model', 'rig');
const loose = item('loose', 'model', null);
const cab = item('cab', 'ir', null);
const library = [cab, rig, head, drive, loose, acoustic];
const infos = ['nam', 'cabinet'].map((kind): BuiltinInfo => ({
  kind,
  name: kind,
  stereo: false,
  params: [],
  files: [],
}));
const nam = (i: LibraryItem): LinkSpec => ({ kind: 'nam', files: { model: i.file } });
const box = (i: LibraryItem, bypass = false): LinkSpec => ({
  kind: 'cabinet',
  bypass,
  files: { ir: i.file },
});

it('groups files along the signal path, unsorted captures last', () => {
  expect(byCategory(library).map((g) => [g.category, g.items.map((i) => i.id)])).toEqual([
    ['pedal', ['drive', 'acoustic']],
    ['head', ['head']],
    ['rig', ['rig']],
    ['cab', ['cab']],
    [null, ['loose']],
  ]);
  expect(commonCategory([head, head, rig], 'model')).toBe('head');
  expect(commonCategory([rig, rig, head, cab], 'model')).toBe('rig');
  expect(commonCategory([loose], 'model')).toBe('head');
  expect(commonCategory([], 'ir')).toBe('cab');
});

it('a capture with its own cabinet switches the cabinet block behind it off, a head on again', () => {
  const withHead = [nam(head), box(acoustic), box(cab)];
  const withRig = [nam(rig), box(acoustic), box(cab)];
  expect(cabinetSwitch(withHead, withRig, 0, library)).toEqual({ index: 2, bypass: true });
  const off = [nam(head), box(acoustic), box(cab, true)];
  expect(cabinetSwitch(withRig, off, 0, library)).toEqual({ index: 2, bypass: false });
  // Switched off by hand: it stays off from head to head, and with unsorted captures.
  expect(cabinetSwitch(off, off, 0, library)).toBeNull();
  expect(cabinetSwitch(withHead, [nam(loose), box(cab)], 0, library)).toBeNull();
  expect(doubleCabinet(withRig, 0, library)).toBe('on');
  expect(doubleCabinet([nam(rig), box(cab, true)], 0, library)).toBe('off');
  expect(doubleCabinet(withHead, 0, library)).toBeNull();
});

it('a real cabinet passes over the cabinets that are on, not over pedals', () => {
  expect(realCabinet([box(acoustic), nam(head), box(cab), box(cab, true)], library)).toEqual({
    skipped: [2],
    rig: -1,
  });
  expect(realCabinet([nam(drive), nam(rig), box(cab, true)], library)).toEqual({ skipped: [], rig: 1 });
  expect(realCabinet([{ ...nam(rig), bypass: true }, { kind: 'cabinet' }], library)).toEqual({
    skipped: [1],
    rig: -1,
  });
});

it('the model of the scene counts', () => {
  const link: LinkSpec = {
    kind: 'nam',
    params: { model: 2 },
    files: { model: head.file, model2: rig.file },
  };
  expect(soundingCategory(link, library)).toBe('rig');
});

it('puts pedals before the amp, in the block their file needs', () => {
  const chain: LinkSpec[] = [{ kind: 'gate' }, nam(head), box(cab), { kind: 'reverb' }];
  const kinds = (links: LinkSpec[] | undefined) => links?.map((l) => l.kind);
  const overdrive = placeInChain(chain, infos, drive, library);
  expect(overdrive).toMatchObject({ at: 1, inserted: true });
  expect(kinds(overdrive?.links)).toEqual(['gate', 'nam', 'nam', 'cabinet', 'reverb']);
  const simulator = placeInChain(chain, infos, acoustic, library);
  expect(simulator).toMatchObject({ at: 1, inserted: true });
  expect(kinds(simulator?.links)).toEqual(['gate', 'cabinet', 'nam', 'cabinet', 'reverb']);
});

it('an amp or cabinet takes the place of the one there', () => {
  const chain = [nam(drive), nam(head), box(cab)];
  const swapped = placeInChain(chain, infos, rig, library);
  expect(swapped).toMatchObject({ at: 1, inserted: false });
  expect(swapped?.links[1].files).toEqual({ model: rig.file });
  expect(swapped?.links[2].bypass).toBe(true);
  expect(placeInChain([], infos, cab, library)).toMatchObject({ at: 0, inserted: true });
  expect(placeInChain([{ kind: 'reverb' }, box(cab)], infos, head, library)).toMatchObject({ at: 1 });
  expect(placeInChain([nam(head), { kind: 'reverb' }], infos, cab, library)).toMatchObject({ at: 1 });
});

it('dropped files are told apart by their ending', () => {
  const files = ['Pack.ZIP', 'amp.nam', 'notes.pdf'].map((name) => ({ name }));
  expect(sortDropped(files, ['nam', 'zip'])).toEqual({
    fitting: [files[0], files[1]],
    others: [files[2]],
  });
});

it('finds files by category, tone and words, also in what the files say', () => {
  const files = [{ ...head, heard: 'crunch' as const }, { ...rig, heard: 'clean' as const }, drive];
  const facts = {
    head: {
      name: null,
      gear: 'PEAVEY 6505 PLUS',
      modeledBy: 'someone',
      gearType: null,
      toneType: 'clean',
      date: null,
      trainer: null,
      gain: null,
      loudness: null,
      esr: null,
    },
  };
  const find = (category: LibraryCategory | null, tone: 'clean' | 'crunch' | null, query = '') =>
    findInLibrary(files, { category, tone, query }, facts).map((i) => i.id);
  expect(find(null, null)).toEqual(['head', 'rig', 'drive']);
  expect(find('pedal', null)).toEqual(['drive']);
  // The measured tone counts, not the file's label.
  expect(find(null, 'clean')).toEqual(['rig']);
  expect(find('head', 'clean')).toEqual([]);
  expect(find(null, null, ' 6505  Someone')).toEqual(['head']);
  expect(find(null, null, '6505 rig')).toEqual([]);
});

it('puts a file into a block and switches the cabinet behind it', () => {
  const links = [nam(head), box(cab)];
  const next = withFile(links, 0, 'model', rig, library);
  expect(next[0].files).toEqual({ model: rig.file });
  expect(next[1].bypass).toBe(true);
  // Another model that does not sound changes nothing else.
  expect(withFile(links, 0, 'model2', rig, library)[1]).toBe(links[1]);
});

it('lets the first amp model left sound when the sounding one is taken out', () => {
  const files = { model: head.file, model2: rig.file, model3: loose.file };
  const link = (model?: number): LinkSpec => ({ kind: 'nam', files, params: model ? { model } : {} });
  expect(withoutAmpModel(link(), 1)).toMatchObject({ params: { model: 2 } });
  expect(withoutAmpModel(link(3), 3).params).toEqual({});
  expect(withoutAmpModel(link(3), 2)).toMatchObject({
    files: { model: head.file, model3: loose.file },
    params: { model: 3 },
  });
  expect(withoutAmpModel({ kind: 'nam', files: { model: head.file } }, 1)).toMatchObject({
    files: {},
    params: {},
  });
});
