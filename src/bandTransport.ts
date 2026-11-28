/**
 * Synchronous playback in a band session.
 *
 * The master describes its playback as an anchor: at session time T (ms) it was at song position
 * P (s), playing at rate `rate`, looping between A and B or not. From the latest anchor every
 * slave works out where it has to be at any moment, so lost or late messages do no harm.
 * The master sends a new anchor whenever its playback changes and refreshes it every 2 s.
 *
 * A slave follows: small deviations are evened out by playing a little faster or slower for a
 * moment (unnoticeable for picture and notes), large ones by a jump.
 */

export type BandLoop = { a: number; b: number } | null;
export type Anchor = {
  /** Key of the shared project the anchor belongs to. */
  key: string;
  T: number;
  P: number;
  rate: number;
  playing: boolean;
  loop: BandLoop;
  seq?: number;
};
export type MasterPlayback = {
  key: string;
  playing: boolean;
  position: number;
  rate: number;
  loop: BandLoop;
};

/** Deviation below which a slave leaves its playback alone, in s. */
export const DEADBAND = 0.02;
/** Once evening out, a slave carries on until it is this close, in s. */
export const SETTLED = 0.008;
/** Deviation from which a slave jumps instead of evening out, in s. */
export const JUMP = 0.25;
/** Largest tempo change for evening out (±3 %). */
export const MAX_NUDGE = 0.03;
/** A deviation is evened out over about this many seconds. */
export const CATCH_UP = 1.5;
/** A master position further off its last anchor than this means a jump (seek, loop start), in s. */
export const MASTER_JUMP = 0.08;
export const REFRESH_MS = 2000;

export function sameLoop(x: BandLoop, y: BandLoop): boolean {
  return x === y || (!!x && !!y && Math.abs(x.a - y.a) < 1e-3 && Math.abs(x.b - y.b) < 1e-3);
}

/** Positions past B continue from A, as the player loops. */
export function foldLoop(position: number, loop: BandLoop): number {
  if (!loop || loop.b - loop.a <= 0.05 || position < loop.b) return position;
  return loop.a + ((position - loop.a) % (loop.b - loop.a));
}

/** Where the master is at session time `now` (ms), in s. */
export function expectedPosition(anchor: Anchor, now: number): number {
  if (!anchor.playing) return anchor.P;
  return foldLoop(anchor.P + (anchor.rate * Math.max(0, now - anchor.T)) / 1000, anchor.loop);
}

/** expected − local in s; inside a loop the shorter way round counts (just before B ≈ just after A). */
export function deviation(expected: number, local: number, loop: BandLoop): number {
  let diff = expected - local;
  if (loop && loop.b - loop.a > 0.05) {
    const length = loop.b - loop.a;
    if (diff > length / 2) diff -= length;
    else if (diff < -length / 2) diff += length;
  }
  return diff;
}

/** How a playing slave reacts to a deviation (expected − local, s). */
export function correctionFor(diff: number, evening: boolean): { rate: number; jump: boolean } {
  const size = Math.abs(diff);
  if (size >= JUMP) return { rate: 1, jump: true };
  if (size < (evening ? SETTLED : DEADBAND)) return { rate: 1, jump: false };
  const change = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, diff / CATCH_UP));
  return { rate: Math.round((1 + change) * 1000) / 1000, jump: false };
}

/** Master: does its current playback need a new anchor? */
export function anchorNeeded(last: Anchor | null, now: MasterPlayback, sessionNow: number): boolean {
  if (
    !last ||
    last.key !== now.key ||
    last.playing !== now.playing ||
    Math.abs(last.rate - now.rate) > 1e-4 ||
    !sameLoop(last.loop, now.loop)
  )
    return true;
  if (Math.abs(deviation(expectedPosition(last, sessionNow), now.position, now.loop)) > MASTER_JUMP)
    return true;
  return now.playing && sessionNow - last.T > REFRESH_MS;
}

export function anchorFrom(playback: MasterPlayback, sessionNow: number): Anchor {
  return {
    key: playback.key,
    T: sessionNow,
    P: playback.position,
    rate: playback.rate,
    playing: playback.playing,
    loop: playback.loop,
  };
}

/** Checks an anchor received from the hub. */
export function parseAnchor(message: Record<string, unknown>): Anchor | null {
  const { key, T, P, rate, playing, loop, seq } = message;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (
    typeof key !== 'string' ||
    !finite(T) ||
    !finite(P) ||
    !finite(rate) ||
    rate <= 0 ||
    typeof playing !== 'boolean'
  )
    return null;
  let parsed: BandLoop = null;
  if (loop && typeof loop === 'object') {
    const { a, b } = loop as Record<string, unknown>;
    if (finite(a) && finite(b) && b > a) parsed = { a, b };
  }
  return { key, T, P, rate, playing, loop: parsed, seq: finite(seq) ? seq : undefined };
}
