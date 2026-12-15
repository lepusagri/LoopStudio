import type { ChainSpec } from './sound';

/** The delay times a tap can set, in ms (as the delay effect allows). */
export const TAP_MIN_MS = 20;
export const TAP_MAX_MS = 2000;
/** A pause longer than this starts a new count. */
const PAUSE_MS = 2200;
/** How many taps the time is averaged over. */
const KEEP = 4;

/**
 * Tap tempo as on a delay pedal: from the second tap on, each tap gives the average time
 * between the last few taps in ms; null while there is only one tap.
 */
export function createTapper(now: () => number = () => performance.now()) {
  let taps: number[] = [];
  return (): number | null => {
    const time = now();
    if (taps.length && time - taps[taps.length - 1] > PAUSE_MS) taps = [];
    taps = [...taps, time].slice(-KEEP);
    if (taps.length < 2) return null;
    const ms = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    return Math.round(Math.min(TAP_MAX_MS, Math.max(TAP_MIN_MS, ms)));
  };
}

/** `chain` with every delay set to `ms` (the same chain when it has no delay). */
export function withDelayTime(chain: ChainSpec, ms: number): ChainSpec {
  if (!chain.links.some((link) => link.kind === 'delay')) return chain;
  return {
    ...chain,
    links: chain.links.map((link) =>
      link.kind === 'delay' ? { ...link, params: { ...link.params, time: ms } } : link,
    ),
  };
}
