import { expect, it } from 'vitest';
import type { BuiltinInfo, LibraryCategory, LibraryItem, LibraryKind, LinkSpec } from './sound';
import {
  byCategory,
  cabinetSwitch,
  commonCategory,
  doubleCabinet,
  placeInChain,
  soundingCategory,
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
