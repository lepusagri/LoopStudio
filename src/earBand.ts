/**
 * The real recording as the band of the games that teach a solo: it follows the clock of the game,
 * and the guitar in it is turned down. The player lends its engine and gets it back afterwards.
 */
import type { PlaybackEngine } from './audioEngine';
import type { StemSource } from './stemStream';

export type Band = {
  /**
   * Plays along from score time `from` to `to`. `heard`: the score time to be heard at a moment of
   * `performance.now()`, or null while the game holds on. `shift`: semitones the game sounds above the
   * score. False: the recording cannot be had, and something else has to accompany.
   */
  start(
    heard: (now: number) => number | null,
    from: number,
    to: number,
    speed: number,
    shift: number,
  ): boolean;
  stop(): void;
};

/** The recording of the song, as the app knows it. */
export type Song = {
  engine: PlaybackEngine | null;
  /** Score and recording run together. */
  synced: boolean;
  /** Where a score time lies in the recording; before its start below zero. */
  mediaTime: (score: number) => number;
  /** What makes the recording sound like the score (semitones). */
  semitones: number;
  volume: number;
  /** The separated tracks with the passage they cover; `guitar` is the one that is turned down. */
  stems: { source: StemSource; start: number; end: number; guitar: number } | null;
};

/** What is left of the guitar when it has a track of its own. */
export const GUITAR_LEFT = 0.1;
/** The whole recording, when the guitar cannot be turned down in it. */
const MIXED = 0.55;
const EVERY = 80;
/** This far off, the recording jumps (s); closer, it runs a little faster or slower. */
const JUMP = 0.25;
/** After a start the engines need a moment until they tell where they are (ms). */
const SETTLE = 350;

/** The tempo that brings a recording `off` seconds behind (+) back to its place. */
export function steered(rate: number, off: number): number {
  const pull = Math.abs(off) < 0.006 ? 0 : Math.max(-0.07, Math.min(0.07, off * 1.5));
  return rate * (1 + pull);
}

export function createBand(song: () => Song | null): Band & { dispose(): void } {
  let timer: ReturnType<typeof setInterval> | null = null;
  let playing: PlaybackEngine | null = null;
  /** How long the engine takes to start (s), learned from the last start. */
  let late = 0;
  /** The engine that has the tracks, and which. */
  let tracks: { engine: PlaybackEngine; key: string; failed: boolean } | null = null;

  const prepare = (engine: PlaybackEngine, { stems }: Song) => {
    const key = stems ? stems.source.paths.join('\n') : '';
    if (tracks?.engine === engine && tracks.key === key) return tracks;
    const mine = { engine, key, failed: !stems };
    tracks = mine;
    const failed = (error: unknown) => {
      console.warn('The separated tracks cannot accompany', error);
      mine.failed = true;
    };
    engine.setStemErrorHandler(failed);
    engine.setStems(stems?.source ?? null).catch(failed);
    return mine;
  };
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    playing?.pause();
    playing = null;
  };
  return {
    start(heard, from, to, speed, shift) {
      stop();
      const now = song();
      const engine = now?.engine;
      if (!now || !engine || !now.synced) return false;
      const begin = now.mediaTime(from),
        end = now.mediaTime(to);
      if (!(end > begin) || end <= 0 || begin >= engine.duration) return false;
      const held = prepare(engine, now);
      const { stems } = now;
      engine.setLoop(null);
      engine.setSemitones(now.semitones + shift);
      const delay = engine.outputDelay ?? 0;
      let volume = -1;
      const levels = () => {
        const apart = !!stems && !held.failed && begin >= stems.start - 0.5 && end <= stems.end + 0.5;
        const next = apart ? 0 : now.volume * MIXED;
        if (next !== volume) engine.setVolume((volume = next));
        if (stems && !held.failed)
          engine.setStemGains(
            stems.source.paths.map((_, i) =>
              !apart ? 0 : i === stems.guitar ? now.volume * GUITAR_LEFT : now.volume,
            ),
          );
      };
      levels();
      let started = -Infinity,
        sent = 0,
        off = 0,
        fresh = false;
      const follow = () => {
        const moment = performance.now(),
          score = heard(moment);
        if (score === null) return;
        levels();
        const place = now.mediaTime(score);
        // How fast the recording goes here: no band keeps its tempo exactly.
        const rate = ((now.mediaTime(score + 0.25) - now.mediaTime(score - 0.25)) / 0.5) * speed;
        if (!(rate > 0)) return;
        if (place < 0 || place >= engine.duration - 0.05) return;
        const jump = () => {
          engine.setRate(rate);
          sent = rate;
          off = 0;
          started = moment;
          playing = engine;
          fresh = true;
          void engine.play(Math.max(0, place + (delay + late) * rate));
        };
        if (!playing) return jump();
        if (moment - started < SETTLE) return;
        const apart = place - (engine.time - delay * rate);
        if (fresh) {
          fresh = false;
          late = Math.max(0, Math.min(0.5, late + apart / rate));
        }
        if (Math.abs(apart) > JUMP) return jump();
        // What the engine tells wavers a little.
        off += (apart - off) * 0.4;
        const next = steered(rate, off);
        if (Math.abs(next - sent) < 0.002) return;
        sent = next;
        engine.setRate(next);
      };
      follow();
      timer = setInterval(follow, EVERY);
      return true;
    },
    stop,
    dispose() {
      stop();
      if (!tracks) return;
      tracks.engine.setStemErrorHandler(null);
      void tracks.engine.setStems(null).catch(() => {});
      tracks = null;
    },
  };
}

/** What there is of the recording: with the guitar on a track of its own, as a whole, or nothing. */
export type SongKind = 'apart' | 'mixed' | 'none';
export const songKind = (song: Song | null): SongKind =>
  !song?.engine || !song.synced ? 'none' : song.stems ? 'apart' : 'mixed';
