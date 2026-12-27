import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { pictureFrom, videoStill } from './projectPicture';

/** What a project looks like on the projects page; see `project_look.rs`. */
export type ProjectLook = {
  /** Address of its picture, if it has one. */
  picture?: string;
  /** The picture is one the user has chosen. */
  own: boolean;
  /** Outline of the recording: heights up to 1 over the whole length, and its length in seconds. */
  bars?: number[];
  duration?: number;
  /** Tempo last practised with (1 = original) and the passage. */
  speed: number;
  passage?: { name: string; start: number; end: number };
};

type RawLook = {
  picture: {
    path: string;
    version: number;
    from: 'own' | 'file' | 'jellyfin' | 'video';
    original: boolean;
  } | null;
  video: string | null;
  outline: { bars: number[]; duration: number } | null;
  speed: number;
  passage: { name: string; start: number; end: number } | null;
};

/** Kept while the app runs, so the page is complete at once when it opens again. */
let looks: ReadonlyMap<string, ProjectLook> = new Map();
const listeners = new Set<() => void>();
/** Videos this device cannot take a still from; not tried again until the next start. */
const noStill = new Set<string>();

function put(path: string, raw: RawLook) {
  looks = new Map(looks).set(path, {
    picture: raw.picture ? `${convertFileSrc(raw.picture.path)}?v=${raw.picture.version}` : undefined,
    own: raw.picture?.from === 'own',
    bars: raw.outline?.bars,
    duration: raw.outline?.duration,
    speed: raw.speed,
    passage: raw.passage ?? undefined,
  });
  listeners.forEach((listener) => listener());
}

const read = (path: string, full = false) => invoke<RawLook>('project_look', { path, full });

/** Makes what is missing of one project: the small cover, the still or the outline. */
async function complete(path: string, raw: RawLook, first: boolean, signal: AbortSignal) {
  let now = raw;
  if (now.picture?.original) {
    const data = await pictureFrom(convertFileSrc(now.picture.path)).catch(() => null);
    if (data) {
      await invoke('save_project_picture', { path, from: 'file', data });
      put(path, (now = await read(path)));
    }
  } else if (now.video && !noStill.has(now.video)) {
    const video = now.video;
    const data = await videoStill(convertFileSrc(video), signal).catch(() => null);
    if (signal.aborted) return;
    if (data) {
      await invoke('save_project_picture', { path, from: 'video', data });
      put(path, (now = await read(path)));
    } else noStill.add(video);
  }
  // The outline stands in for a picture; the first project shows it in any case.
  if (!signal.aborted && !now.outline && (first || !now.picture)) put(path, await read(path, true));
}

/** One project after the other, so the page stays smooth: first what is there, then the rest. */
async function load(paths: string[], signal: AbortSignal) {
  const raws = new Map<string, RawLook>();
  for (const path of paths) {
    if (signal.aborted) return;
    try {
      const raw = await read(path);
      raws.set(path, raw);
      put(path, raw);
    } catch {
      // Damaged or just deleted: it keeps the plain tile.
    }
  }
  for (const [path, raw] of raws) {
    if (signal.aborted) return;
    try {
      await complete(path, raw, path === paths[0], signal);
    } catch {
      // The next opening of the page tries again.
    }
  }
}

/** The looks of these projects by path, the most important first. They arrive one by one. */
export function useProjectLooks(paths: string[], revision: unknown): ReadonlyMap<string, ProjectLook> {
  const key = paths.join('\n');
  const wanted = useMemo(() => (key ? key.split('\n') : []), [key]);
  useEffect(() => {
    if (!isTauri() || !wanted.length) return;
    const controller = new AbortController();
    void load(wanted, controller.signal);
    return () => controller.abort();
  }, [wanted, revision]);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => looks,
  );
}

/**
 * Sets the picture the user has chosen for a project, a file or a `data:` address; without one it
 * goes back to the picture before.
 */
export async function setProjectCover(path: string, chosen: File | string | null): Promise<void> {
  let data: string | null = null;
  if (typeof chosen === 'string') data = await pictureFrom(chosen);
  else if (chosen) {
    const url = URL.createObjectURL(chosen);
    try {
      data = await pictureFrom(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  await invoke('set_project_cover', { path, data });
  const raw = await read(path);
  put(path, raw);
  if (!chosen) await complete(path, raw, false, new AbortController().signal);
}

/** Gives a project just made from a Jellyfin song the picture it has there, if any. */
export async function fetchJellyfinCover(path: string, key: string): Promise<void> {
  try {
    if (await invoke<boolean>('project_jellyfin_cover', { path, key })) put(path, await read(path));
  } catch {
    // The server is away: the projects page takes another picture.
  }
}

/** `count` bars out of an outline, each the highest of its piece. */
export function fewerBars(bars: number[], count: number): number[] {
  if (count >= bars.length) return bars;
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * bars.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * bars.length) / count));
    return bars.slice(from, to).reduce((high, value) => Math.max(high, value), 0);
  });
}

/**
 * A few bars for a small tile: the mean of each piece, spread over the full height. The highest
 * values would be the same everywhere in a loud song, and every tile would look alike.
 */
export function tileBars(bars: number[], count: number): number[] {
  const means = Array.from({ length: count }, (_, i) => {
    const part = bars.slice(
      Math.floor((i * bars.length) / count),
      Math.max(1, Math.floor(((i + 1) * bars.length) / count)),
    );
    return part.reduce((sum, value) => sum + value, 0) / Math.max(1, part.length);
  });
  const low = Math.min(...means),
    range = Math.max(...means) - low;
  return means.map((value) => (range > 0.01 ? 0.15 + (0.85 * (value - low)) / range : 0.5));
}
