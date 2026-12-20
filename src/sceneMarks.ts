import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { mediaAtTick, type MidiSong, type SceneMark } from './midiSong';
import type { ScoreSync } from './scoreSync';

/**
 * Scene marks while the recording plays: the mark in effect at the playback position (a little
 * ahead, by the lead time) calls up its preset and scene. A mark holds until the next one, a jump
 * before it or a loop change.
 */

/** How often the position is looked at. */
const TICK_MS = 10;

/** Default lead time: the sound changes this much before the mark (the switch takes a moment). */
export const DEFAULT_SCENE_LEAD_MS = 30;

export type TimedMark = { time: number; mark: SceneMark };

/** The song's scene marks on the recording's time line, in order. */
export function markTimeline(
  song: MidiSong | null | undefined,
  sync: ScoreSync | null | undefined,
): TimedMark[] {
  if (!song?.scenes?.length) return [];
  return song.scenes
    .map((mark) => ({ time: mediaAtTick({ song, sync }, mark.t), mark }))
    .sort((a, b) => a.time - b.time);
}

/** Index of the mark in effect at `time` (the last one at or before it); -1 before the first. */
export function markIndexAt(list: TimedMark[], time: number): number {
  let lo = 0,
    hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Calls `onMark` whenever another mark comes into effect: on playback, after a jump, when the
 * marks change or another song opens; null before the first mark.
 */
export function useSceneMarks(options: {
  song: MidiSong | null;
  sync: ScoreSync | null | undefined;
  /** Milliseconds the sound changes early. */
  leadMs: number;
  /** Practice speed (recording seconds per second). */
  speed: number;
  position: () => number;
  onMark: (mark: SceneMark | null) => void;
}): void {
  const { song, sync, leadMs, speed } = options;
  const live = useRef(options);
  useLayoutEffect(() => {
    live.current = options;
  });
  const list = useMemo(() => markTimeline(song, sync), [song, sync]);
  const lead = (Math.max(0, leadMs) / 1000) * speed;
  useEffect(() => {
    if (!list.length) return;
    let last: number | null = null;
    const check = () => {
      const index = markIndexAt(list, live.current.position() + lead);
      if (index === last) return;
      last = index;
      live.current.onMark(index >= 0 ? list[index].mark : null);
    };
    check();
    const id = setInterval(check, TICK_MS);
    return () => {
      clearInterval(id);
      // Without marks (removed, another song) the sound goes back to what the loop says.
      live.current.onMark(null);
    };
  }, [list, lead]);
}
