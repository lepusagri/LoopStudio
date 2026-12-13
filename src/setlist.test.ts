import { beforeEach, describe, expect, it } from 'vitest';
import {
  addSong,
  createSetlist,
  followOpened,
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
    expect(startSetlist(id)).toContain('Eins');
    expect(stepSetlist(-1)).toBeNull();
    expect(stepSetlist(1)).toContain('Zwei');
    expect(stepSetlist(1)).toContain('Drei');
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
});
