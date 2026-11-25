import { useEffect, useRef, useState } from 'react';
import { loopTarget, validLoop } from './music';
import { createPlaybackClock } from './playbackClock';

type Options = {
  /** Changes whenever a different recording is loaded; re-applies rate and volume. */
  source: unknown;
  speed: number;
  volume: number;
  a: number | null;
  b: number | null;
  looping: boolean;
  onPlaybackError: () => void;
  /** Called each time the loop returns from B to A during playback (one completed pass). */
  onLoopWrap?: () => void;
};

/**
 * Playback of the recording in the studio: the <video> element, position clock,
 * A/B loop return, tempo and volume. A/B and loop state stay with the caller because
 * they are part of the saved project.
 */
export function useMediaPlayer({
  source,
  speed,
  volume,
  a,
  b,
  looping,
  onPlaybackError,
  onLoopWrap,
}: Options) {
  const ref = useRef<HTMLVideoElement>(null);
  const [clock] = useState(() => createPlaybackClock());
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const pendingSeek = useRef<number | null>(null);
  const loopValid = validLoop(a, b, duration);
  const loopWrap = useRef(onLoopWrap);
  useEffect(() => {
    loopWrap.current = onLoopWrap;
  });

  useEffect(() => {
    if (ref.current) {
      ref.current.playbackRate = speed;
      ref.current.preservesPitch = true;
    }
  }, [speed, source]);
  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume, source]);
  useEffect(() => {
    let frame = 0,
      last = 0;
    const tick = (stamp: number) => {
      const video = ref.current;
      if (video && !video.paused) {
        if (looping && loopValid) {
          const passed = video.currentTime >= b!;
          const target = loopTarget(video.currentTime, a!, b!, true);
          if (target !== null) {
            video.currentTime = target;
            if (passed) loopWrap.current?.();
          }
        }
        if (stamp - last > 30) {
          clock.set(video.currentTime);
          last = stamp;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [clock, looping, loopValid, a, b]);

  function seek(value: number) {
    if (ref.current && duration) {
      const next = Math.max(0, Math.min(duration, value));
      ref.current.currentTime = next;
      clock.set(next);
    }
  }
  function pause() {
    ref.current?.pause();
    setPlaying(false);
  }
  /** Stop playback and forget the previous recording's position and length. */
  function reset() {
    pause();
    setDuration(0);
    clock.set(0);
  }
  /** Seek as soon as the next recording has loaded its metadata. */
  function seekWhenReady(time: number) {
    pendingSeek.current = time;
  }
  function syncMetadata() {
    const video = ref.current;
    if (!video) return;
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    setDuration(d);
    video.playbackRate = speed;
    video.volume = volume;
    video.preservesPitch = true;
    if (pendingSeek.current !== null && video.readyState >= 1) {
      video.currentTime = Math.min(pendingSeek.current, d);
      clock.set(video.currentTime);
      pendingSeek.current = null;
    }
  }
  async function togglePlay() {
    const video = ref.current;
    if (!video || !source) return;
    if (video.paused) {
      if (video.ended) seek(looping && a !== null ? a : 0);
      try {
        await video.play();
      } catch {
        onPlaybackError();
      }
    } else video.pause();
  }

  /** Event handlers for the <video> element (spread onto it together with `ref`). */
  const mediaProps = {
    ref,
    onLoadedMetadata: syncMetadata,
    onDurationChange: syncMetadata,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onTimeUpdate: () => {
      if (ref.current?.paused) clock.set(ref.current.currentTime);
    },
    onEnded: () => {
      if (looping && loopValid) {
        seek(a!);
        loopWrap.current?.();
        void ref.current?.play();
      } else setPlaying(false);
    },
  };

  return {
    ref,
    clock,
    duration,
    playing,
    loopValid,
    seek,
    pause,
    reset,
    seekWhenReady,
    syncMetadata,
    togglePlay,
    mediaProps,
  };
}
