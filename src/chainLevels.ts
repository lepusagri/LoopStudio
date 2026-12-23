/**
 * The numbers behind the meters and the output fader of the effect chain (`ChainLevels.tsx`):
 * decibels, where a level sits on the fader, and how a meter rises, falls and holds its peak.
 */
export const LEVEL_MIN = -60;
export const LEVEL_MAX = 24;
/** Lowest level a meter shows. */
export const METER_FLOOR = -60;
const SILENCE = -90;
/** From here on a signal counts as clipping. */
const CLIP_DB = -0.1;
/** How fast the bar and the held peak fall, in dB per second, and how long the peak holds. */
const FALL = 36;
const HOLD_FALL = 24;
const HOLD_MS = 1200;
/** Playing that stays between these levels for this long is too quiet for a good amp sound. */
const QUIET_FROM = -48;
const QUIET_BELOW = -30;
export const QUIET_AFTER_MS = 15_000;

/** A peak (1 = full scale) in dBFS. */
export function toDb(peak: number): number {
  return peak > 0 ? Math.max(SILENCE, 20 * Math.log10(peak)) : SILENCE;
}
export function meterShare(db: number): number {
  return Math.min(1, Math.max(0, 1 - db / METER_FLOOR));
}

/** Like a mixing desk: 0 dB at three quarters of the way, finest around it. */
const CURVE: [share: number, db: number][] = [
  [0, LEVEL_MIN],
  [0.25, -30],
  [0.5, -12],
  [0.75, 0],
  [1, LEVEL_MAX],
];
function along(value: number, from: 0 | 1, to: 0 | 1): number {
  const x = Math.min(CURVE[CURVE.length - 1][from], Math.max(CURVE[0][from], value));
  const i = Math.max(
    1,
    CURVE.findIndex((point) => x <= point[from]),
  );
  const [a, b] = [CURVE[i - 1], CURVE[i]];
  return a[to] + ((x - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
}
export const faderToDb = (share: number) => along(share, 0, 1);
export const dbToFader = (db: number) => along(db, 1, 0);

/** A level as the fader sets it: in half decibels, within the range. */
export function roundLevel(db: number): number {
  return Math.min(LEVEL_MAX, Math.max(LEVEL_MIN, Math.round(db * 2) / 2)) || 0;
}
export function formatDb(db: number, digits = 1): string {
  const text = Math.abs(db).toFixed(digits);
  const sign = Number(text) === 0 ? '' : db > 0 ? '+' : '−';
  return `${sign}${text} dB`;
}

export type Meter = {
  /** The bar and the held peak, in dBFS. */
  value: number;
  hold: number;
  heldSince: number;
  at: number | null;
  /** Too loud once; stays until reset. */
  clip: boolean;
  /** Played, but too quietly for a while. */
  quiet: boolean;
  /** Loudest level of the current stretch of time and when it began. */
  loudest: number;
  since: number | null;
};
export function createMeter(): Meter {
  return {
    value: SILENCE,
    hold: SILENCE,
    heldSince: 0,
    at: null,
    clip: false,
    quiet: false,
    loudest: SILENCE,
    since: null,
  };
}

/** Moves `meter` on to `now` (ms) with the loudest level since the last step. */
export function stepMeter(meter: Meter, db: number, now: number): void {
  const seconds = Math.max(0, now - (meter.at ?? now)) / 1000;
  meter.at = now;
  meter.value = Math.max(db, meter.value - FALL * seconds, SILENCE);
  if (db >= meter.hold) {
    meter.hold = db;
    meter.heldSince = now;
  } else if (now - meter.heldSince > HOLD_MS) {
    meter.hold = Math.max(meter.value, meter.hold - HOLD_FALL * seconds);
  }
  if (db >= CLIP_DB) meter.clip = true;
  meter.since ??= now;
  meter.loudest = Math.max(meter.loudest, db);
  if (db >= QUIET_BELOW) meter.quiet = false;
  if (now - meter.since >= QUIET_AFTER_MS) {
    meter.quiet = meter.loudest >= QUIET_FROM && meter.loudest < QUIET_BELOW;
    meter.loudest = SILENCE;
    meter.since = now;
  }
}
