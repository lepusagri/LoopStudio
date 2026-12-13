import { beforeEach, describe, expect, it } from 'vitest';
import { defaultChoices, importedSongs, packFileName, type PackPreview } from './projectExchange';
import { createSetlist, importSetlist, resetSetlistsForTest, startSetlist } from './setlist';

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

const preview: PackPreview = {
  setlist: { name: 'Probe', songs: [0, 1, 0] },
  bytes: 30,
  sound: null,
  projects: [
    { name: 'Eins', bytes: 10, status: 'same', existing: 'C:\\P\\Eins\\project.loopstudio' },
    { name: 'Zwei', bytes: 20, status: 'different', existing: 'C:\\P\\Zwei\\project.loopstudio' },
  ],
};

describe('project exchange', () => {
  it('uses what is already here and copies the rest by default', () => {
    expect(defaultChoices(preview)).toEqual([
      { choice: 'keep', existing: 'C:\\P\\Eins\\project.loopstudio' },
      { choice: 'copy', existing: 'C:\\P\\Zwei\\project.loopstudio' },
    ]);
  });

  it('builds the setlist from the imported projects and drops skipped ones', () => {
    const songs = importedSongs({ setlist: preview.setlist, projects: ['A', null] }, preview);
    expect(songs).toEqual([
      { path: 'A', name: 'Eins' },
      { path: 'A', name: 'Eins' },
    ]);
  });

  it('makes a safe file name', () => {
    expect(packFileName('AC/DC: Live?')).toBe('AC-DC- Live-.lspack');
    expect(packFileName(' . ')).toBe('LoopStudio.lspack');
  });

  it('updates a setlist of the same name instead of adding a second one', () => {
    const id = createSetlist('Probe');
    startSetlist(id);
    expect(importSetlist('Probe', [])).toBe(id);
    const other = importSetlist('Probe 2', [{ path: 'X', name: 'X' }]);
    expect(other).not.toBe(id);
    importSetlist('Probe', [{ path: 'Y', name: 'Y' }]);
    const saved = JSON.parse(store.get('loopstudio.setlists')!) as {
      id: string;
      songs: { path: string }[];
    }[];
    expect(saved).toHaveLength(2);
    expect(saved.find((s) => s.id === id)!.songs.map((s) => s.path)).toEqual(['Y']);
  });
});
