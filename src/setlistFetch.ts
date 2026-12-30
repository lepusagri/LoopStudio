/**
 * Songs of a setlist that are only on the PC: fetched one after the other, on request. A song that
 * is to be played opens as soon as it is here, unless the setlist has moved on by then.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { listen } from '@tauri-apps/api/event';
import { t } from './i18n';
import { runHomeSync, type SyncProgress } from './homeSync';
import { allSetlists, missingSongs, reloadSetlists, runningSetlist, type SetlistSong } from './setlist';

export type SetlistFetch = {
  /** Project IDs: the first is being fetched, the others wait. */
  queue: string[];
  percent: number;
  /** The song that opens once it is here. */
  opening: string | null;
  error: string;
};

type Studio = {
  /** The project open in the practice room: the sync leaves it alone. */
  openPath?: string;
  open: (path: string) => void;
  /** After a project arrived. */
  onArrived: () => void;
};

let state: SetlistFetch = { queue: [], percent: 0, opening: null, error: '' };
let studio: Studio = { open: () => {}, onArrived: () => {} };
let working = false;
const listeners = new Set<() => void>();
function set(patch: Partial<SetlistFetch>) {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}

export function useSetlistFetch(): SetlistFetch {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

/** Connects the fetches with the studio, which opens the songs. */
export function useSetlistStudio(value: Studio) {
  useEffect(() => {
    studio = value;
  });
}

/** Opens a song of the running setlist; one that is only on the PC is fetched first. */
export function openSetlistSong(song: SetlistSong) {
  if (song.path) {
    set({ opening: null, error: '' });
    studio.open(song.path);
  } else if (song.id) {
    set({ opening: song.id });
    fetchSongs([song.id], true);
  } else set({ opening: null, error: t('“{name}” is not on this device.', { name: song.name }) });
}

/** Fetches songs from the PC; `first` puts them ahead of those that wait. */
export function fetchSongs(ids: string[], first = false) {
  const [active, ...waiting] = state.queue;
  const add = ids.filter((id) => id !== active);
  const rest = waiting.filter((id) => !first || !add.includes(id));
  const more = add.filter((id) => first || !rest.includes(id));
  const queue = first ? [...more, ...rest] : [...rest, ...more];
  set({ queue: active === undefined ? queue : [active, ...queue], error: '' });
  void work();
}

/** The song with this project ID as the running setlist has it now, if it is its turn. */
function due(id: string): SetlistSong | null {
  const running = runningSetlist();
  const song = running?.setlist.songs[running.index];
  return state.opening === id && song?.id === id ? song : null;
}

/** A song of any setlist with this project ID that is still not on this device. */
function songWithout(id: string) {
  return allSetlists()
    .flatMap(missingSongs)
    .find((song) => song.id === id);
}

async function work() {
  if (working) return;
  working = true;
  const stop = await listen<SyncProgress>('home-sync-progress', ({ payload }) => {
    if (payload.percent !== null) set({ percent: payload.percent });
  }).catch(() => () => {});
  try {
    while (state.queue.length) {
      const id = state.queue[0];
      set({ percent: 0 });
      let error = '';
      try {
        const report = await runHomeSync({ skip: studio.openPath, only: id });
        await reloadSetlists();
        const away = songWithout(id);
        if (away) error = report.errors[0] ?? t('“{name}” is no longer on the PC.', { name: away.name });
        studio.onArrived();
      } catch (e) {
        error = String(e);
      }
      const song = due(id);
      if (error) {
        // Without the PC the others would fail as well.
        set({ queue: [], opening: null, error });
        break;
      }
      set({
        queue: state.queue.filter((other) => other !== id),
        ...(state.opening === id ? { opening: null } : {}),
      });
      if (song?.path) studio.open(song.path);
    }
  } finally {
    stop();
    working = false;
  }
}
