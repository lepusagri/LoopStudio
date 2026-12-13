/**
 * Setlists: the order of songs for a rehearsal or for practising alone. A setlist lists projects
 * by path; one of them can be running, and "next" / "previous" open its songs in turn. Kept in
 * the web view's storage of this device. In a band session the master shares the running setlist
 * so every device loads its songs ahead.
 */
import { useSyncExternalStore } from 'react';

export type SetlistSong = { path: string; name: string };
export type Setlist = { id: string; name: string; songs: SetlistSong[] };
/** The running setlist and the position in it. */
export type RunningSetlist = { id: string; index: number };
export type SetlistState = { setlists: Setlist[]; running: RunningSetlist | null };

const KEY = 'loopstudio.setlists';
const RUNNING_KEY = 'loopstudio.setlist.running';
export const MAX_SONGS = 200;

function load(): SetlistState {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]') as Setlist[];
    const setlists = Array.isArray(raw)
      ? raw
          .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.songs))
          .map((s) => ({
            id: s.id,
            name: String(s.name ?? ''),
            songs: s.songs
              .filter((song) => song && typeof song.path === 'string')
              .map((song) => ({ path: song.path, name: String(song.name ?? '') })),
          }))
      : [];
    const running = JSON.parse(localStorage.getItem(RUNNING_KEY) || 'null') as RunningSetlist | null;
    return { setlists, running: validRunning(setlists, running) };
  } catch {
    return { setlists: [], running: null };
  }
}

function validRunning(setlists: Setlist[], running: RunningSetlist | null): RunningSetlist | null {
  const setlist = running && setlists.find((s) => s.id === running.id);
  if (!setlist || !setlist.songs.length) return null;
  return { id: setlist.id, index: Math.max(0, Math.min(setlist.songs.length - 1, running!.index | 0)) };
}

let state: SetlistState | null = null;
const listeners = new Set<() => void>();

function current(): SetlistState {
  return (state ??= load());
}

function set(next: SetlistState) {
  state = { setlists: next.setlists, running: validRunning(next.setlists, next.running) };
  try {
    localStorage.setItem(KEY, JSON.stringify(state.setlists));
    localStorage.setItem(RUNNING_KEY, JSON.stringify(state.running));
  } catch {
    // Storage full or blocked: the setlists still work until the app closes.
  }
  for (const listener of [...listeners]) listener();
}

export function useSetlists(): SetlistState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current,
    current,
  );
}

/** Moves one item of a list to another position. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** The running setlist with its songs, or null. */
export function runningSetlist(value: SetlistState = current()) {
  const running = value.running;
  const setlist = running && value.setlists.find((s) => s.id === running.id);
  return setlist && running ? { setlist, index: running.index } : null;
}

function change(id: string, update: (setlist: Setlist) => Setlist) {
  const value = current();
  set({ ...value, setlists: value.setlists.map((s) => (s.id === id ? update(s) : s)) });
}

export function createSetlist(name: string): string {
  const id = crypto.randomUUID();
  const value = current();
  set({ ...value, setlists: [...value.setlists, { id, name: name.trim().slice(0, 80), songs: [] }] });
  return id;
}
export function renameSetlist(id: string, name: string) {
  change(id, (s) => ({ ...s, name: name.slice(0, 80) }));
}
export function deleteSetlist(id: string) {
  const value = current();
  set({ setlists: value.setlists.filter((s) => s.id !== id), running: value.running });
}
export function addSong(id: string, song: SetlistSong) {
  change(id, (s) => (s.songs.length >= MAX_SONGS ? s : { ...s, songs: [...s.songs, song] }));
}
export function removeSong(id: string, index: number) {
  const value = current();
  const running =
    value.running?.id === id && value.running.index > index
      ? { id, index: value.running.index - 1 }
      : value.running;
  set({
    setlists: value.setlists.map((s) =>
      s.id === id ? { ...s, songs: s.songs.filter((_, i) => i !== index) } : s,
    ),
    running,
  });
}
export function moveSong(id: string, from: number, to: number) {
  const value = current();
  const setlist = value.setlists.find((s) => s.id === id);
  if (!setlist) return;
  const songs = moveItem(setlist.songs, from, to);
  if (songs === setlist.songs) return;
  // The running song stays the running song wherever it moves.
  let running = value.running;
  if (running?.id === id) {
    const playing = setlist.songs[running.index];
    running = { id, index: songs.indexOf(playing) };
  }
  set({ setlists: value.setlists.map((s) => (s.id === id ? { ...s, songs } : s)), running });
}

/**
 * A setlist from an export file: a setlist of the same name is updated (its songs replaced), else
 * a new one is created. Returns its id.
 */
export function importSetlist(name: string, songs: SetlistSong[]): string {
  const value = current();
  const trimmed = name.trim().slice(0, 80);
  const songsLimited = songs.slice(0, MAX_SONGS);
  const existing = value.setlists.find((s) => s.name === trimmed);
  if (existing) {
    const running = value.running?.id === existing.id ? null : value.running;
    set({
      setlists: value.setlists.map((s) => (s.id === existing.id ? { ...s, songs: songsLimited } : s)),
      running,
    });
    return existing.id;
  }
  const id = crypto.randomUUID();
  set({ ...value, setlists: [...value.setlists, { id, name: trimmed, songs: songsLimited }] });
  return id;
}

/** Runs a setlist from a song; returns the path to open. */
export function startSetlist(id: string, index = 0): string | null {
  const value = current();
  const setlist = value.setlists.find((s) => s.id === id);
  if (!setlist?.songs.length) return null;
  const at = Math.max(0, Math.min(setlist.songs.length - 1, index));
  set({ ...value, running: { id, index: at } });
  return setlist.songs[at].path;
}
export function stopSetlist() {
  set({ ...current(), running: null });
}

/** Moves to the next or previous song; returns its path, or null at either end. */
export function stepSetlist(direction: 1 | -1): string | null {
  const running = runningSetlist();
  if (!running) return null;
  const index = running.index + direction;
  if (index < 0 || index >= running.setlist.songs.length) return null;
  set({ ...current(), running: { id: running.setlist.id, index } });
  return running.setlist.songs[index].path;
}

/**
 * When a song of the running setlist is opened by hand, the setlist follows. A project that is not
 * in it ends the setlist: its bar (previous / next song) only belongs to a setlist being played.
 */
export function followOpened(path: string) {
  const running = runningSetlist();
  if (!running) return;
  const same = (a: string, b: string) =>
    a.replaceAll('\\', '/').toLowerCase() === b.replaceAll('\\', '/').toLowerCase();
  if (same(running.setlist.songs[running.index]?.path ?? '', path)) return;
  const index = running.setlist.songs.findIndex((song) => same(song.path, path));
  set({ ...current(), running: index >= 0 ? { id: running.setlist.id, index } : null });
}

/** For tests: forget the loaded state so the next access reads the storage again. */
export function resetSetlistsForTest() {
  state = null;
}
