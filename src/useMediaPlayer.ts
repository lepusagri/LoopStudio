import { useEffect, useRef, useState } from 'react';
import { AudioEngine } from './audioEngine';
import { loopTarget, validLoop } from './music';
import { createPlaybackClock } from './playbackClock';

type Options = {
  /** Changes whenever a different recording is loaded; re-applies rate and volume. */
  source: unknown;
  /** Data of the recording for the audio engine (file or URL), if available. */
  audio: Blob | string | null;
  /** Play the sound through the audio engine (gapless loop, transposition). */
  engineEnabled: boolean;
  speed: number;
  /** Pitch shift in semitones; only applied by the audio engine. */
  semitones: number;
  volume: number;
  a: number | null;
  b: number | null;
  looping: boolean;
  onPlaybackError: () => void;
  /** Band session: factor on the tempo while a slave evens out a small deviation (1 = none). */
  rateNudge?: number;
  /** Band session: a slave without local sound plays muted. */
  muted?: boolean;
  /** Called each time the loop returns from B to A during playback (one completed pass). */
  onLoopWrap?: () => void;
};

export type EngineStatus =
  { state: 'off' } | { state: 'loading' } | { state: 'ready' } | { state: 'error'; message: string };

/**
 * Playback of the recording in the studio: the <video> element, position clock,
 * A/B loop return, tempo and volume. A/B and loop state stay with the caller because
 * they are part of the saved project.
 *
 * With the audio engine enabled, the <video> element stays the transport (play, pause and
 * seeks from anywhere keep working) but runs muted; the engine follows it, produces the
 * sound, loops A–B without a gap and is the clock the picture is kept in sync with.
 */
export function useMediaPlayer({
  source,
  audio,
  engineEnabled,
  speed,
  semitones,
  volume,
  a,
  b,
  looping,
  onPlaybackError,
  onLoopWrap,
  rateNudge = 1,
  muted = false,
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

  // --- audio engine -------------------------------------------------------------------
  const engine = useRef<AudioEngine | null>(null);
  const [loaded, setLoaded] = useState<{
    audio: Blob | string;
    status: EngineStatus;
    engine?: AudioEngine;
  } | null>(null);
  const engineStatus: EngineStatus = !engineEnabled
    ? { state: 'off' }
    : loaded && loaded.audio === audio
      ? loaded.status
      : { state: audio ? 'loading' : 'off' };
  const engineActive = engineStatus.state === 'ready';
  /** Set by the stem mixer while it plays the separated tracks instead of the original. */
  const originalMuted = useRef(false);
  /** Seeks the player makes itself to keep the picture in sync; the engine ignores them. */
  const syncSeek = useRef(false);

  function applyOutput() {
    const video = ref.current,
      active = engineActive ? engine.current : null;
    if (video) {
      video.volume = volume;
      video.muted = muted || !!active || originalMuted.current;
    }
    active?.setVolume(originalMuted.current ? 0 : volume);
  }

  useEffect(() => {
    if (!engineEnabled || !audio) return;
    const controller = new AbortController();
    let created: AudioEngine | null = null;
    AudioEngine.create(audio, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return next.dispose();
        created = next;
        engine.current = next;
        setLoaded({ audio, status: { state: 'ready' }, engine: next });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        setLoaded({ audio, status: { state: 'error', message } });
      });
    return () => {
      controller.abort();
      if (engine.current === created) engine.current = null;
      created?.dispose();
    };
  }, [engineEnabled, audio]);

  // Hand over between element sound and engine sound when the engine (de)activates.
  useEffect(() => {
    const video = ref.current,
      active = engineActive ? engine.current : null;
    applyOutput();
    if (active && video && !video.paused) void active.play(video.currentTime);
    // applyOutput reads the current volume; it is re-applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineActive, source]);

  const rate = speed * rateNudge;
  useEffect(() => {
    if (ref.current) {
      ref.current.playbackRate = rate;
      ref.current.preservesPitch = true;
    }
    if (engineActive) engine.current?.setRate(rate);
  }, [rate, source, engineActive]);
  useEffect(() => {
    applyOutput();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volume, muted, source, engineActive]);
  useEffect(() => {
    if (engineActive) engine.current?.setSemitones(semitones);
  }, [semitones, engineActive]);
  useEffect(() => {
    if (engineActive) engine.current?.setLoop(looping && loopValid ? { start: a!, end: b! } : null);
  }, [looping, loopValid, a, b, engineActive]);

  useEffect(() => {
    let frame = 0,
      last = 0,
      previous = -1;
    const tick = (stamp: number) => {
      const video = ref.current,
        active = engineActive ? engine.current : null;
      if (video && !video.paused) {
        let time = video.currentTime;
        if (active) {
          time = active.time;
          // The engine loops by itself; a jump back from the loop end is one completed pass.
          if (looping && loopValid && previous >= b! - 0.25 && time < previous - 0.05) loopWrap.current?.();
          if (!(looping && loopValid) && time >= active.duration - 0.02) video.pause();
          if (Math.abs(video.currentTime - time) > 0.15) {
            syncSeek.current = true;
            video.currentTime = time;
          }
          previous = time;
        } else if (looping && loopValid) {
          const passed = time >= b!;
          const target = loopTarget(time, a!, b!, true);
          if (target !== null) {
            video.currentTime = target;
            if (passed) loopWrap.current?.();
          }
        }
        if (stamp - last > 30) {
          clock.set(time);
          last = stamp;
        }
      } else previous = -1;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [clock, looping, loopValid, a, b, engineActive]);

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
    video.playbackRate = rate;
    video.preservesPitch = true;
    applyOutput();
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
  /** Start playback (no-op while playing); used by the band session. */
  async function play() {
    const video = ref.current;
    if (!video || !source || !video.paused) return;
    try {
      await video.play();
    } catch {
      onPlaybackError();
    }
  }
  /** Precise current position in s (the engine's when it produces the sound). */
  function position(): number {
    const active = engineActive ? engine.current : null;
    const video = ref.current;
    if (active && video && !video.paused) return active.time;
    return video?.currentTime ?? 0;
  }
  function isPlaying(): boolean {
    return !!ref.current && !ref.current.paused;
  }
  /** The stem mixer replaces the original sound inside the analysed passage. */
  function setOriginalMuted(muted: boolean) {
    if (originalMuted.current === muted) return;
    originalMuted.current = muted;
    applyOutput();
  }

  const active = () => (engineActive ? engine.current : null);
  /** Event handlers for the <video> element (spread onto it together with `ref`). */
  const mediaProps = {
    ref,
    onLoadedMetadata: syncMetadata,
    onDurationChange: syncMetadata,
    onPlay: () => {
      setPlaying(true);
      const video = ref.current;
      if (video) void active()?.play(video.currentTime);
    },
    onPause: () => {
      setPlaying(false);
      active()?.pause();
    },
    onSeeked: () => {
      if (syncSeek.current) syncSeek.current = false;
      else if (ref.current) active()?.seek(ref.current.currentTime);
    },
    onTimeUpdate: () => {
      if (ref.current?.paused) clock.set(ref.current.currentTime);
    },
    onEnded: () => {
      active()?.pause();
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
    engineStatus,
    seek,
    pause,
    reset,
    seekWhenReady,
    syncMetadata,
    togglePlay,
    play,
    position,
    isPlaying,
    setOriginalMuted,
    /** The audio engine while it plays the sound, for the separated tracks. */
    engine: (engineActive && loaded?.engine) || null,
    mediaProps,
  };
}
