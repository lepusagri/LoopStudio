import { beforeEach, describe, expect, it } from 'vitest';
import {
  addSong,
  createSetlist,
  followOpened,
  mergeSetlists,
  moveItem,
  moveSong,
  removeSong,
  resetSetlistsForTest,
  runningSetlist,
  startSetlist,
  stepSetlist,
  stopSetlist,
} from './setlist';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  } as Storage;
  resetSetlistsForTest();
});

function rehearsal() {
  const id = createSetlist('Probe');
  for (const name of ['Eins', 'Zwei', 'Drei'])
    addSong(id, { path: `C:\\Songs\\${name}\\project.loopstudio`, name });
  return id;
}

describe('setlists', () => {
  it('moves items', () => {
    expect(moveItem([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(moveItem([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    const list = [1, 2];
    expect(moveItem(list, 0, 5)).toBe(list);
  });

  it('steps through the songs and stops at both ends', () => {
    const id = rehearsal();
    expect(startSetlist(id)?.path).toContain('Eins');
    expect(stepSetlist(-1)).toBeNull();
    expect(stepSetlist(1)?.path).toContain('Zwei');
    expect(stepSetlist(1)?.path).toContain('Drei');
    expect(stepSetlist(1)).toBeNull();
    expect(runningSetlist()?.index).toBe(2);
    stopSetlist();
    expect(runningSetlist()).toBeNull();
  });

  it('keeps the running song when songs move or are removed, and survives a restart', () => {
    const id = rehearsal();
    startSetlist(id, 1);
    moveSong(id, 1, 0);
    expect(runningSetlist()).toMatchObject({ index: 0 });
    removeSong(id, 2);
    expect(runningSetlist()?.setlist.songs.map((s) => s.name)).toEqual(['Zwei', 'Eins']);
    resetSetlistsForTest();
    expect(runningSetlist()).toMatchObject({ index: 0, setlist: { name: 'Probe' } });
  });

  it('follows a song of the setlist opened by hand', () => {
    const id = rehearsal();
    startSetlist(id);
    followOpened('c:/songs/drei/project.loopstudio');
    expect(runningSetlist()?.index).toBe(2);
  });

  it('ends the setlist when a project outside it is opened', () => {
    const id = rehearsal();
    startSetlist(id);
    followOpened('C:/Other/project.loopstudio');
    expect(runningSetlist()).toBeNull();
  });

  it('takes over the setlists of the app but keeps changes it does not know yet', () => {
    const song = (id: string, path = '') => ({ id, path, name: id });
    const here = {
      setlists: [
        { id: 'a', name: 'A', songs: [song('1', '/1'), song('2', '/2')] },
        { id: 'b', name: 'edited here', songs: [] },
        { id: 'new', name: 'new here', songs: [] },
        { id: 'gone', name: 'deleted by the sync', songs: [] },
      ],
      running: { id: 'a', index: 1 },
    };
    const merged = mergeSetlists(
      here,
      [
        { id: 'a', name: 'A', songs: [song('2', '/2'), song('3'), song('1', '/1')] },
        { id: 'b', name: 'old', songs: [] },
        { id: 'deleted', name: 'deleted here', songs: [] },
      ],
      new Set(['b', 'new', 'deleted']),
    );
    expect(merged.setlists.map((s) => s.name)).toEqual(['A', 'edited here', 'new here']);
    // The song being played is the running one wherever it moved.
    expect(merged.running).toEqual({ id: 'a', index: 0 });
  });

  it('goes on with the running setlist when it takes over the ID of the PC', () => {
    const songs = [{ path: '/1', name: '1' }];
    const here = { setlists: [{ id: 'own', name: 'A', songs }], running: { id: 'own', index: 0 } };
    expect(mergeSetlists(here, [{ id: 'pc', name: 'A', songs }], new Set()).running).toEqual({
      id: 'pc',
      index: 0,
    });
    expect(mergeSetlists(here, [], new Set()).running).toBeNull();
  });
});
