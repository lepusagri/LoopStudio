import { beforeEach, expect, it, vi } from 'vitest';

type Song = { id: string; path: string; name: string };
const app = vi.hoisted(() => ({
  songs: [] as Song[],
  errors: [] as string[],
  fetched: [] as string[],
  release: [] as (() => void)[],
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { only?: string }) => {
    if (command === 'setlists_load') return [{ id: 'gig', name: 'Gig', songs: app.songs }];
    if (command !== 'home_sync') return null;
    app.fetched.push(args.only!);
    await new Promise<void>((resolve) => app.release.push(resolve));
    if (!app.errors.length)
      app.songs = app.songs.map((s) => (s.id === args.only ? { ...s, path: `/${s.id}` } : s));
    return { changes: [], remoteOnly: [], linked: [], errors: app.errors };
  },
}));
import { fetchSongs, openSetlistSong, useSetlistStudio } from './setlistFetch';
import { reloadSetlists, startSetlist, stepSetlist } from './setlist';
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (effect: () => void) => effect(),
}));

const opened: string[] = [];
const arrive = async () => {
  await vi.waitFor(() => expect(app.release.length).toBe(1));
  app.release.shift()!();
  await new Promise((resolve) => setTimeout(resolve));
};
beforeEach(async () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} } as unknown as Storage;
  Object.assign(app, { errors: [], fetched: [], release: [] });
  app.songs = ['a', 'b', 'c'].map((id) => ({ id, path: '', name: id }));
  opened.length = 0;
  useSetlistStudio({ open: (path) => void opened.push(path), onArrived: () => {} });
  await reloadSetlists();
});

it('fetches songs in turn and opens only the one to play, which goes first', async () => {
  fetchSongs(['a', 'b', 'c']);
  openSetlistSong(startSetlist('gig', 2)!);
  await arrive();
  expect(opened).toEqual([]);
  await arrive();
  expect(opened).toEqual(['/c']);
  await arrive();
  expect(app.fetched).toEqual(['a', 'c', 'b']);
  expect(opened).toEqual(['/c']);
});

it('does not open a song the setlist has left meanwhile', async () => {
  openSetlistSong(startSetlist('gig')!);
  openSetlistSong(stepSetlist(1)!);
  await arrive();
  expect(opened).toEqual([]);
  await arrive();
  expect(opened).toEqual(['/b']);
});

it('stops at an error and opens nothing', async () => {
  app.errors = ['PC away'];
  openSetlistSong(startSetlist('gig')!);
  fetchSongs(['b']);
  await arrive();
  expect(app.fetched).toEqual(['a']);
  expect(opened).toEqual([]);
});
