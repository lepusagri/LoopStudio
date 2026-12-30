/**
 * Setlists: the order of songs for a rehearsal or for practising alone. A setlist lists projects
 * by path; one of them can be running, and "next" / "previous" open its songs in turn. In a band
 * session the master shares the running setlist so every device loads its songs ahead.
 *
 * The app keeps the setlists in a file (src-tauri/src/setlists.rs), where the sync with the PC
 * reads and changes them; the web view's storage holds a copy, so they are there at once. Which
 * setlist is running is only known here.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

/**
 * `path` is empty when the project is not on this device (a setlist from the PC); `id` is the
 * project's ID in the sync, if it has one.
 */
export type SetlistSong = { path: string; name: string; id?: string };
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
              .map((song) => ({
                path: song.path,
                name: String(song.name ?? ''),
                ...(typeof song.id === 'string' && song.id ? { id: song.id } : {}),
              })),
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

function set(next: SetlistState, fromApp = false) {
  const before = current().setlists;
  state = { setlists: next.setlists, running: validRunning(next.setlists, next.running) };
  if (!fromApp) noteChanges(before, state.setlists);
  try {
    localStorage.setItem(KEY, JSON.stringify(state.setlists));
    localStorage.setItem(RUNNING_KEY, JSON.stringify(state.running));
  } catch {
    // Storage full or blocked: the setlists still work until the app closes.
  }
  for (const listener of [...listeners]) listener();
}

export function allSetlists(): Setlist[] {
  return current().setlists;
}

/** Setlists changed or deleted here that the app has not saved yet. */
const unsaved = new Set<string>();
/** Whether the app's setlists have been read; before that nothing is saved over them. */
let connected = false;
let saving = false;

function noteChanges(before: Setlist[], after: Setlist[]) {
  for (const setlist of after) if (!before.includes(setlist)) unsaved.add(setlist.id);
  for (const { id } of before) if (!after.some((s) => s.id === id)) unsaved.add(id);
  void save();
}

/** Saves one change after the other, each setlist as it is by then. */
async function save() {
  if (!connected || saving) return;
  saving = true;
  try {
    for (let id; (id = [...unsaved][0]) !== undefined;) {
      const setlist = current().setlists.find((s) => s.id === id) ?? null;
      await invoke('setlist_save', { id, setlist });
      // Changed again meanwhile: once more.
      if ((current().setlists.find((s) => s.id === id) ?? null) === setlist) unsaved.delete(id);
    }
  } catch (e) {
    // Stays in `unsaved` and in the web view's storage; the next change tries again.
    console.error('setlists', e);
  } finally {
    saving = false;
  }
}

const sameSong = (a: SetlistSong, b: SetlistSong) =>
  a.id && b.id ? a.id === b.id : a.path ? a.path === b.path : a.name === b.name;

/** The app's setlists take the place of those here, except for changes it does not know yet. */
export function mergeSetlists(value: SetlistState, fromApp: Setlist[], own: ReadonlySet<string>) {
  const mine = (id: string) => value.setlists.find((s) => s.id === id);
  const setlists = fromApp.flatMap((s) => (own.has(s.id) ? (mine(s.id) ?? []) : s));
  for (const s of value.setlists)
    if (own.has(s.id) && !setlists.some((other) => other.id === s.id)) setlists.push(s);
  // The song being played stays the running one wherever the sync moved it.
  let running = value.running;
  const played = running && mine(running.id);
  if (running && played) {
    const song = played.songs[running.index];
    const now =
      setlists.find((s) => s.id === played.id) ??
      // The first sync gives a setlist that is on the PC too the PC's ID.
      setlists.find((s) => s.name === played.name && s.songs.length === played.songs.length);
    const stays = now?.songs[running.index];
    const index =
      stays && sameSong(stays, song) ? running.index : now?.songs.findIndex((s) => sameSong(s, song));
    running = now ? { id: now.id, index: index === undefined || index < 0 ? running.index : index } : null;
  }
  return { setlists, running };
}

/** Reads the setlists the app keeps; the first time it takes over those of the web view. */
export async function reloadSetlists(): Promise<void> {
  if (!isTauri()) return;
  const fromApp = await invoke<Setlist[]>('setlists_load', { local: current().setlists });
  set(mergeSetlists(current(), fromApp, unsaved), true);
  connected = true;
  void save();
}

/** At start: reads the app's setlists, and again whenever the sync changed them. */
export function connectSetlists(): () => void {
  if (!isTauri()) return () => {};
  const read = () => void reloadSetlists().catch((e) => console.error('setlists', e));
  const stop = listen('setlists-changed', read);
  // Only once it listens, so no change is missed.
  void stop.then(read);
  return () => void stop.then((unlisten) => unlisten());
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

/** Songs whose projects are not on this device. */
export function missingSongs(setlist: Setlist): SetlistSong[] {
  return setlist.songs.filter((song) => !song.path);
}

/** Runs a setlist from a song; returns the song to open. */
export function startSetlist(id: string, index = 0): SetlistSong | null {
  const value = current();
  const setlist = value.setlists.find((s) => s.id === id);
  if (!setlist?.songs.length) return null;
  const at = Math.max(0, Math.min(setlist.songs.length - 1, index));
  set({ ...value, running: { id, index: at } });
  return setlist.songs[at];
}
export function stopSetlist() {
  set({ ...current(), running: null });
}

/** Moves to the next or previous song; returns it, or null at either end. */
export function stepSetlist(direction: 1 | -1): SetlistSong | null {
  const running = runningSetlist();
  if (!running) return null;
  const index = running.index + direction;
  if (index < 0 || index >= running.setlist.songs.length) return null;
  set({ ...current(), running: { id: running.setlist.id, index } });
  return running.setlist.songs[index];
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
  unsaved.clear();
  connected = false;
}
