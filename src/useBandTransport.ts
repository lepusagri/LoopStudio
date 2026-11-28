import { useEffect, useRef } from 'react';
import { bandClock, currentAnchor, sendAnchor, useBandSession } from './bandSession';
import {
  anchorFrom,
  anchorNeeded,
  correctionFor,
  deviation,
  expectedPosition,
  type Anchor,
  type BandLoop,
} from './bandTransport';

/** The parts of the media player the band session steers or reads. */
type Player = {
  duration: number;
  position(): number;
  isPlaying(): boolean;
  play(): Promise<void>;
  pause(): void;
  seek(time: number): void;
};

type Options = {
  player: Player;
  speed: number;
  a: number | null;
  b: number | null;
  looping: boolean;
  loopValid: boolean;
  setSpeed(speed: number): void;
  setA(a: number | null): void;
  setB(b: number | null): void;
  setLooping(looping: boolean): void;
  /** Tempo factor while evening out a deviation (1 = none); passed on to the media player. */
  setNudge(rate: number): void;
};

const TICK_MS = 50;
/** A media element needs a moment to start; begin this far ahead, in s. */
const START_LEAD = 0.06;
/** After a jump, give the player this long to settle before measuring again, in ms. */
const SETTLE_MS = 400;

/**
 * Band session playback. Master: watches its own playback and sends an anchor whenever it changes
 * (start, pause, jump, tempo, loop) and every 2 s while playing. Slave: follows the master's
 * anchors — tempo and A/B loop are taken over, the position is evened out or jumped to.
 */
export function useBandTransport(options: Options): void {
  const band = useBandSession();
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const masterKey = band.role === 'master' ? (band.host?.projectKey ?? null) : null;
  useEffect(() => {
    if (!masterKey) return;
    let last: Anchor | null = null;
    const timer = setInterval(() => {
      const now = bandClock();
      const o = latest.current;
      if (now == null || !o.player.duration) return;
      const loop: BandLoop =
        o.looping && o.loopValid && o.a !== null && o.b !== null ? { a: o.a, b: o.b } : null;
      const playback = {
        key: masterKey,
        playing: o.player.isPlaying(),
        position: o.player.position(),
        rate: o.speed,
        loop,
      };
      if (anchorNeeded(last, playback, now)) {
        last = anchorFrom(playback, now);
        sendAnchor(last);
      }
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [masterKey]);

  const followKey = band.role === 'slave' && band.follow?.state === 'ready' ? band.follow.key : null;
  useEffect(() => {
    if (!followKey) return;
    let evening = false,
      nudge = 1,
      settleUntil = 0;
    const setNudge = (rate: number) => {
      if (rate !== nudge) latest.current.setNudge(rate);
      nudge = rate;
      evening = rate !== 1;
    };
    const timer = setInterval(() => {
      const anchor = currentAnchor();
      const now = bandClock();
      const o = latest.current;
      if (!anchor || anchor.key !== followKey || now == null || !o.player.duration) return;

      // Tempo and loop follow the master (also saved with the slave's copy of the project).
      if (Math.abs(o.speed - anchor.rate) > 1e-4) o.setSpeed(anchor.rate);
      if (anchor.loop) {
        if (o.a !== anchor.loop.a) o.setA(anchor.loop.a);
        if (o.b !== anchor.loop.b) o.setB(anchor.loop.b);
        if (!o.looping) o.setLooping(true);
      } else if (o.looping) o.setLooping(false);

      const clock = performance.now();
      if (clock < settleUntil) return;
      const local = o.player.position();
      if (!anchor.playing) {
        setNudge(1);
        if (o.player.isPlaying()) o.player.pause();
        if (Math.abs(local - anchor.P) > 0.03) {
          o.player.seek(anchor.P);
          settleUntil = clock + SETTLE_MS;
        }
        return;
      }
      if (!o.player.isPlaying()) {
        setNudge(1);
        // A start announced for later: wait at the starting point.
        if (now < anchor.T - TICK_MS) {
          if (Math.abs(local - anchor.P) > 0.03) o.player.seek(anchor.P);
          return;
        }
        o.player.seek(expectedPosition(anchor, now) + START_LEAD * anchor.rate);
        void o.player.play();
        settleUntil = clock + SETTLE_MS;
        return;
      }
      const diff = deviation(expectedPosition(anchor, now), local, anchor.loop);
      const correction = correctionFor(diff, evening);
      if (correction.jump) {
        setNudge(1);
        o.player.seek(expectedPosition(anchor, now) + START_LEAD * anchor.rate);
        settleUntil = clock + SETTLE_MS;
      } else setNudge(correction.rate);
    }, TICK_MS);
    return () => {
      clearInterval(timer);
      latest.current.setNudge(1);
    };
  }, [followKey]);
}
