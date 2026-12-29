import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef, useState } from 'react';
import type { NativeEngine, Recording } from './nativeEngine';
import { t } from './i18n';

/** One input of a take (`src-tauri/src/native_audio/takes.rs`). */
export type TakeTrack = { input: number; name: string; file: string };

/** A recorded take: what was played along, laid at the song time it was heard at. */
export type TakeInfo = {
  id: string;
  created: number;
  start: number;
  length: number;
  loopRange: [number, number] | null;
  tempo: number;
  semitones: number;
  sampleRate: number;
  tracks: TakeTrack[];
  good: boolean;
};

export function listTakes(project: string): Promise<TakeInfo[]> {
  return invoke('list_takes', { project });
}
export function setTakeGood(project: string, id: string, good: boolean): Promise<TakeInfo[]> {
  return invoke('set_take_good', { project, id, good });
}
export function deleteTake(project: string, id: string): Promise<TakeInfo[]> {
  return invoke('delete_take', { project, id });
}

/** Whether a take belongs to the loop `range` (or, without a loop, was played without one). */
export function sameLoop(take: TakeInfo, range: [number, number] | null): boolean {
  const own = take.loopRange;
  if (!own || !range) return !own && !range;
  return Math.abs(own[0] - range[0]) < 0.02 && Math.abs(own[1] - range[1]) < 0.02;
}

export type TakeLevel = { volume: number; muted: boolean };
export const DEFAULT_TAKE_LEVEL: TakeLevel = { volume: 1, muted: false };

/** The engine's gain per track of `take`. */
export function takeGains(take: TakeInfo, levels: Record<number, TakeLevel>): number[] {
  return take.tracks.map((track) => {
    const level = levels[track.input] ?? DEFAULT_TAKE_LEVEL;
    return level.muted ? 0 : level.volume;
  });
}

type Options = {
  engine: NativeEngine | null;
  project: string | null;
  /** The loop played in (null: none). */
  range: [number, number] | null;
  /** Changes when the project opens again: a replaced recording has takes of its own. */
  opened: number;
  onError: (message: string) => void;
};

/**
 * Takes of the open project: recording, the list for the current loop, the chosen take and its
 * mix. Recording needs the native engine; without it the list stays but nothing plays.
 */
export function useTakes({ engine, project, range, opened, onError }: Options) {
  // Kept with the project they belong to, so another project starts empty.
  const [listed, setListed] = useState<{ project: string | null; takes: TakeInfo[] }>({
    project: null,
    takes: [],
  });
  const takes = listed.project === project ? listed.takes : [];
  const setTakes = (next: TakeInfo[] | ((old: TakeInfo[]) => TakeInfo[])) =>
    setListed((old) => ({
      project,
      takes: typeof next === 'function' ? next(old.project === project ? old.takes : []) : next,
    }));
  const [chosen, setChosen] = useState<string | null>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [mix, setMix] = useState<Record<number, TakeLevel>>({});
  const [alone, setAlone] = useState(false);
  const [countIn, setCountIn] = useState(0);
  const [audible, setAudible] = useState(false);
  const errors = useRef(onError);
  useEffect(() => {
    errors.current = onError;
  });

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    listTakes(project)
      .then((found) => !cancelled && setListed({ project, takes: found }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project, opened]);

  useEffect(() => {
    // In a browser there is no app to send these events (and listening would fail).
    if (!isTauri()) return;
    const stops = [
      listen<TakeInfo>('native-take', (event) => {
        setListed((old) => ({
          project,
          takes: [
            ...(old.project === project ? old.takes : []).filter((take) => take.id !== event.payload.id),
            event.payload,
          ],
        }));
        setChosen(event.payload.id);
        // Older takes of the loop may have been dropped (only the last ten stay).
        if (project)
          void listTakes(project).then(
            (found) => setListed({ project, takes: found }),
            () => {},
          );
      }),
      listen<{ countIn?: number; takeAudible?: boolean }>('native-audio-time', (event) => {
        setCountIn(event.payload.countIn ?? 0);
        setAudible(!!event.payload.takeAudible);
      }),
      listen<{ levels: number[] }>('native-record-level', (event) => setLevels(event.payload.levels)),
      listen<{ message: string }>('native-record-error', (event) => errors.current(event.payload.message)),
      listen('native-record-stopped', () => {
        setRecording(null);
        setLevels([]);
      }),
    ];
    return () => stops.forEach((stop) => void stop.then((unlisten) => unlisten()));
  }, [project]);

  const here = takes.filter((take) => sameLoop(take, range));
  const take = here.find((item) => item.id === chosen) ?? null;

  // The chosen take into the engine, with its mix; muted while recording.
  useEffect(() => {
    if (!engine) return;
    void engine
      .setTake(take ? project : null, take?.id ?? null)
      .catch((e: unknown) => errors.current(String(e)));
  }, [engine, project, take]);
  useEffect(() => {
    if (!engine || !take) return;
    engine.setTakeGains(recording ? take.tracks.map(() => 0) : takeGains(take, mix));
  }, [engine, take, mix, recording]);
  useEffect(() => {
    engine?.setSongMuted(alone && !!take && !recording);
  }, [engine, alone, take, recording]);

  async function start(): Promise<boolean> {
    if (!engine || !project) return false;
    try {
      setRecording(await engine.startRecording(project));
      setAlone(false);
      return true;
    } catch (e) {
      errors.current(String(e));
      return false;
    }
  }
  async function stop() {
    if (!engine) return;
    try {
      await engine.stopRecording();
    } catch (e) {
      errors.current(String(e));
    }
    setRecording(null);
    setLevels([]);
  }
  async function update(change: Promise<TakeInfo[]>) {
    try {
      setTakes(await change);
    } catch (e) {
      errors.current(t('The take could not be changed: {reason}', { reason: String(e) }));
    }
  }

  return {
    /** Whether takes can be recorded here: native engine open on a project. */
    recordable: !!engine && !!project,
    countIn,
    audible,
    /** Takes of the current loop, oldest first. */
    takes: here,
    take,
    choose: setChosen,
    recording,
    levels,
    start,
    stop,
    mix,
    setLevel: (input: number, patch: Partial<TakeLevel>) =>
      setMix((old) => ({ ...old, [input]: { ...(old[input] ?? DEFAULT_TAKE_LEVEL), ...patch } })),
    alone,
    setAlone,
    markGood: (id: string, good: boolean) => project && update(setTakeGood(project, id, good)),
    remove: (id: string) => project && update(deleteTake(project, id)),
  };
}

export type Takes = ReturnType<typeof useTakes>;
