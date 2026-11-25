import { useSyncExternalStore } from 'react';

/**
 * Current playback position of the recording, kept outside React state.
 * The player updates it many times per second; only components that display the
 * position subscribe, so the rest of the app does not re-render during playback.
 */
export type PlaybackClock = {
  get(): number;
  set(time: number): void;
  subscribe(listener: () => void): () => void;
};

export function createPlaybackClock(initial = 0): PlaybackClock {
  let time = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => time,
    set(next) {
      if (Object.is(next, time)) return;
      time = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function usePlaybackTime(clock: PlaybackClock): number {
  return useSyncExternalStore(clock.subscribe, clock.get, clock.get);
}
