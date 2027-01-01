import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioEngine, type PlaybackEngine } from './audioEngine';
import { NativeEngine } from './nativeEngine';
import { loopTarget, validLoop } from './music';
import { SeekTracker } from './seekTracker';
import { debugLog, mediaState, watchMediaElement } from './debugLog';
import { iosApp, iosDevice } from './platform';
import { createPlaybackClock } from './playbackClock';

type Options = {
  /** Changes whenever a different recording is loaded; re-applies rate and volume. */
  source: unknown;
  /** Data of the recording for the audio engine (file or URL), if available. */
  audio: Blob | string | null;
  /** Play the sound through the audio engine (gapless loop, transposition). */
  engineEnabled: boolean;
  /**
   * The recording's file for the native engine (system audio or ASIO): when set, that engine
   * plays instead of the browser one.
   */
  nativePath?: string | null;
  /** Changes when the audio settings change, so the native engine opens the device again. */
  nativeSettings?: string;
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
  /**
   * Band session, browser without its own sound: the position to show, straight from the
   * master's clock (null: use the player's own). The media element is still steered, but a
   * browser follows those corrections unevenly; score and lyrics should not.
   */
  followClock?: () => number | null;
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
  nativePath = null,
  nativeSettings = '',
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
  followClock,
}: Options) {
  // <video> for videos, <audio> for audio files: iOS pauses a muted video that is not visible.
  const ref = useRef<HTMLMediaElement>(null);
  /** Callback ref, so the same props fit both elements. */
  const unwatch = useRef<(() => void) | null>(null);
  /**
   * iOS only: WebKit ends a muted video at once, so while an engine makes the sound the element
   * plays unmuted into a silent Web Audio node instead. Its sound cannot be routed back; when
   * the engine stops, the element is replaced (`elementKey`).
   */
  const silencer = useRef<{ element: HTMLMediaElement; ctx: AudioContext } | null>(null);
  const [elementKey, setElementKey] = useState(0);
  const attach = useCallback((element: HTMLMediaElement | null) => {
    unwatch.current?.();
    unwatch.current = element ? watchMediaElement(element) : null;
    ref.current = element;
    if (silencer.current && silencer.current.element !== element) {
      void silencer.current.ctx.close().catch(() => undefined);
      silencer.current = null;
    }
  }, []);
  /** Routes the element's sound into silence (iOS); false where that is not possible. */
  function silence(video: HTMLMediaElement): boolean {
    if (silencer.current?.element === video) return true;
    try {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      ctx.createMediaElementSource(video).connect(gain).connect(ctx.destination);
      silencer.current = { element: video, ctx };
      debugLog('silencer on', { state: ctx.state });
      return true;
    } catch (error) {
      debugLog('silencer failed', { error: String(error) });
      return false;
    }
  }
  const [clock] = useState(() => createPlaybackClock());
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const pendingSeek = useRef<number | null>(null);
  const loopValid = validLoop(a, b, duration);
  const loopWrap = useRef(onLoopWrap);
  const follow = useRef(followClock);
  useEffect(() => {
    loopWrap.current = onLoopWrap;
    follow.current = followClock;
  });

  // --- audio engine -------------------------------------------------------------------
  const engine = useRef<PlaybackEngine | null>(null);
  /** What the engine plays: the native engine's file, or the browser engine's data. */
  const engineSource = nativePath ? `native:${nativeSettings}:${nativePath}` : audio;
  /** Counts the attempts to open the engine; see `restartEngine`. */
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    audio: Blob | string;
    status: EngineStatus;
    engine?: PlaybackEngine;
  } | null>(null);
  const engineStatus: EngineStatus = !engineEnabled
    ? { state: 'off' }
    : loaded && loaded.audio === engineSource
      ? loaded.status
      : { state: engineSource ? 'loading' : 'off' };
  const engineActive = engineStatus.state === 'ready';
  /**
   * iOS, native engine: the engine is the transport. WebKit must play nothing there: it ends a
   * muted video at once, and an audible one takes the app's audio session away from the
   * engine ("Audio route changed"). The element only shows the picture, moved along.
   */
  const driven = iosApp && engineActive && !!nativePath;
  const drivenPlaying = useRef(false);
  useEffect(() => {
    debugLog('engine status', {
      ...engineStatus,
      native: !!nativePath,
      enabled: engineEnabled,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineStatus.state]);
  /** Set by the stem mixer while it plays the separated tracks instead of the original. */
  const originalMuted = useRef(false);
  /** The player's own seeks (picture kept with the engine) apart from those the engine follows. */
  const seeks = useRef(new SeekTracker());

  function applyOutput() {
    const video = ref.current,
      active = engineActive ? engine.current : null;
    if (video) {
      video.volume = volume;
      const quiet = muted || !!active || originalMuted.current;
      // The silent route is for the browser engine; with the native engine the element never plays.
      // iPhone and iPad (app or browser) end a muted element that cannot be seen.
      video.muted = quiet && !(iosDevice && active && !nativePath && silence(video));
    }
    active?.setVolume(originalMuted.current ? 0 : volume);
  }

  useEffect(() => {
    if (!engineEnabled || !engineSource) return;
    const controller = new AbortController();
    let created: PlaybackEngine | null = null;
    const fail = (message: string) => setLoaded({ audio: engineSource, status: { state: 'error', message } });
    (nativePath
      ? NativeEngine.create(nativePath, controller.signal)
      : AudioEngine.create(audio ?? engineSource, controller.signal)
    )
      .then((next) => {
        if (controller.signal.aborted) return next.dispose();
        created = next;
        engine.current = next;
        // A lost device: back to the player's own sound, with the reason.
        next.setFailureHandler((message) => {
          if (controller.signal.aborted) return;
          fail(message);
          // Closed for good: left open, it would go on beside the player and hold the device.
          if (engine.current === next) engine.current = null;
          next.dispose();
        });
        setLoaded({ audio: engineSource, status: { state: 'ready' }, engine: next });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        fail(error instanceof Error ? error.message : String(error));
      });
    return () => {
      controller.abort();
      if (engine.current === created) engine.current = null;
      created?.dispose();
    };
    // `audio` belongs to the same recording as `engineSource`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineEnabled, engineSource, attempt]);

  // iOS: an element routed into silence stays silent. Without an engine a fresh element plays
  // its own sound again, from the same place.
  useEffect(() => {
    const routed = silencer.current;
    if (engineActive || !routed || routed.element !== ref.current) return;
    const at = routed.element.currentTime;
    debugLog('silencer off, new element', { at });
    pause();
    pendingSeek.current = at;
    setElementKey((key) => key + 1);
    // pause() only reads refs and the engine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineActive]);

  // Engine as transport (iOS): it stopped (e.g. a lost device), the element takes the place over.
  useEffect(() => {
    if (driven || !drivenPlaying.current) return;
    drivenPlaying.current = false;
    setPlaying(false);
    const video = ref.current;
    if (video) video.currentTime = clock.get();
    debugLog('engine transport ended', { at: clock.get() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driven]);

  // Hand over between element sound and engine sound when the engine (de)activates.
  useEffect(() => {
    const video = ref.current,
      active = engineActive ? engine.current : null;
    applyOutput();
    if (active && video && !video.paused && driven) {
      const at = video.currentTime;
      video.pause();
      drivenStart(at);
    } else if (active && video && !video.paused) void active.play(video.currentTime);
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
      logged = 0,
      picture = 0,
      previous = -1;
    const tick = (stamp: number) => {
      const followed = follow.current?.() ?? null;
      if (followed !== null) {
        if (stamp - logged > 1000) {
          debugLog('following', { position: followed });
          logged = stamp;
        }
        if (stamp - last > 30) {
          clock.set(followed);
          last = stamp;
        }
        frame = requestAnimationFrame(tick);
        return;
      }
      const video = ref.current,
        active = engineActive ? engine.current : null;
      if (driven && active) {
        if (drivenPlaying.current) {
          const time = active.time;
          if (looping && loopValid && previous >= b! - 0.25 && time < previous - 0.05) loopWrap.current?.();
          previous = time;
          if (!(looping && loopValid) && time >= active.duration - 0.02) {
            debugLog('engine transport at end', { time });
            drivenStop();
          }
          if (stamp - last > 30) {
            clock.set(time);
            last = stamp;
          }
          // The picture follows in steps (a paused element; nothing for audio files).
          if (
            video instanceof HTMLVideoElement &&
            video.videoWidth > 0 &&
            !video.seeking &&
            stamp - picture > 200 &&
            Math.abs(video.currentTime - time) > 0.1
          ) {
            picture = stamp;
            seeks.current.startSync(stamp);
            video.currentTime = time;
          }
          if (stamp - logged > 1000) {
            debugLog('engine transport', {
              time,
              running: active instanceof NativeEngine && active.isRunning,
            });
            logged = stamp;
          }
        } else previous = -1;
        frame = requestAnimationFrame(tick);
        return;
      }
      if (video && !video.paused) {
        let time = video.currentTime;
        if (active) {
          time = active.time;
          // The engine loops by itself; a jump back from the loop end is one completed pass.
          if (looping && loopValid && previous >= b! - 0.25 && time < previous - 0.05) loopWrap.current?.();
          if (!(looping && loopValid) && time >= active.duration - 0.02) video.pause();
          if (!(looping && loopValid) && time >= active.duration - 0.02)
            debugLog('pause: engine at end', { engine: time, engineDur: active.duration });
          if (Math.abs(video.currentTime - time) > 0.15 && seeks.current.canSync(video.seeking, stamp)) {
            debugLog('sync seek', { video: video.currentTime, engine: time });
            seeks.current.startSync(stamp);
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
        if (stamp - logged > 1000) {
          debugLog('playing', { ...mediaState(video), engine: active?.time, looping, loopValid });
          logged = stamp;
        }
      } else previous = -1;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [clock, looping, loopValid, a, b, engineActive, driven]);

  function seek(value: number) {
    debugLog('seek', { to: value, duration, element: !!ref.current });
    if (ref.current && duration) {
      const next = Math.max(0, Math.min(duration, value));
      if (driven) {
        engine.current?.seek(next);
        seeks.current.startSync(performance.now());
      } else seeks.current.startUser();
      ref.current.currentTime = next;
      clock.set(next);
    }
  }
  function pause() {
    if (driven || drivenPlaying.current) drivenStop();
    ref.current?.pause();
    setPlaying(false);
  }
  /** Engine as transport: start at `from`, unless a count-in already started the engine. */
  function drivenStart(from: number) {
    const active = engine.current;
    if (!active) return;
    drivenPlaying.current = true;
    setPlaying(true);
    const running = active instanceof NativeEngine && active.isRunning;
    debugLog('engine transport play', { from, running });
    if (!running) void active.play(from);
  }
  function drivenStop() {
    engine.current?.pause();
    drivenPlaying.current = false;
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
      seeks.current.startUser();
      video.currentTime = Math.min(pendingSeek.current, d);
      clock.set(video.currentTime);
      pendingSeek.current = null;
    }
  }
  async function togglePlay() {
    const video = ref.current;
    debugLog('togglePlay', { ...mediaState(video), source: !!source, engine: engineStatus.state });
    if (!video || !source) return;
    if (driven && engine.current) {
      if (drivenPlaying.current) return drivenStop();
      const active = engine.current;
      let from = active.time;
      if (from >= active.duration - 0.05) {
        from = looping && a !== null ? a : 0;
        seek(from);
      }
      return drivenStart(from);
    }
    if (video.paused) {
      if (video.ended) seek(looping && a !== null ? a : 0);
      // Inside the tap, so iOS lets the silent route's context run.
      void silencer.current?.ctx.resume();
      try {
        await video.play();
        debugLog('play() resolved', mediaState(video));
      } catch (error) {
        debugLog('play() rejected', { error: String(error), ...mediaState(video) });
        onPlaybackError();
      }
    } else video.pause();
  }
  /** Start playback (no-op while playing); used by the band session. */
  async function play() {
    const video = ref.current;
    if (driven && engine.current) {
      if (!drivenPlaying.current) drivenStart(engine.current.time);
      return;
    }
    if (!video || !source || !video.paused) return;
    void silencer.current?.ctx.resume();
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
    if (driven && active) return active.time;
    if (active && video && !video.paused) return active.time;
    return video?.currentTime ?? 0;
  }
  function isPlaying(): boolean {
    if (driven) return drivenPlaying.current;
    return !!ref.current && !ref.current.paused;
  }
  /** Opens the engine once more, e.g. after the device was busy. */
  function restartEngine() {
    setLoaded(null);
    setAttempt((count) => count + 1);
  }
  /** Takes the engine back from a game that played it: everything as it was, and at its place. */
  function reclaim() {
    const active = engineActive ? engine.current : null;
    if (!active) return;
    active.pause();
    active.setRate(rate);
    active.setSemitones(semitones);
    active.setLoop(looping && loopValid ? { start: a!, end: b! } : null);
    applyOutput();
    active.seek(driven ? clock.get() : (ref.current?.currentTime ?? 0));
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
    ref: attach,
    onLoadedMetadata: syncMetadata,
    onDurationChange: syncMetadata,
    onPlay: () => {
      const video = ref.current;
      if (driven) {
        // Nothing may play the element here; whatever did, the engine takes over.
        if (video) {
          const at = video.currentTime;
          video.pause();
          drivenStart(at);
        }
        return;
      }
      setPlaying(true);
      debugLog('engine play', { from: video?.currentTime, engine: !!active() });
      if (video) void active()?.play(video.currentTime);
    },
    onPause: () => {
      if (driven) return;
      setPlaying(false);
      debugLog('engine pause', { engine: !!active() });
      active()?.pause();
    },
    onSeeked: () => {
      const follow = seeks.current.finished() && !driven;
      debugLog('seeked', { follow, t: ref.current?.currentTime, engine: !!active() });
      if (follow && ref.current) active()?.seek(ref.current.currentTime);
    },
    onTimeUpdate: () => {
      if (ref.current?.paused && !driven) clock.set(ref.current.currentTime);
    },
    onEnded: () => {
      if (driven) return;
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
    reclaim,
    restartEngine,
    /** Part of the element's key: changes when the element has to be replaced (iOS). */
    elementKey,
    /** The audio engine while it plays the sound, for the separated tracks. */
    engine: (engineActive && loaded?.engine) || null,
    mediaProps,
  };
}
