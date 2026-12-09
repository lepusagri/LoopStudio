/**
 * Whole-song sync between a score and the recording. Times in the score are seconds at the
 * file's own tempo; the sync maps them onto the recording without changing the score.
 *
 * - Fewer than two anchors: the notes run at `rate` times the file tempo, starting at the
 *   single anchor (or at 0:00 in the recording for score time 0).
 * - Two or more anchors: piecewise linear between them; before the first and after the last
 *   anchor the neighbouring section's tempo continues.
 */
export type SyncAnchor = { score: number; media: number };
/** Why the automatic sync marks a bar as worth a look. */
export type CheckReason = 'noBeat' | 'tempoJump' | 'weakMatch';
/** A place where the recording and the score do not match, in song and score time. */
export type SyncGap = {
  kind: 'extraInRecording' | 'missingInRecording';
  scoreStart: number;
  scoreEnd: number;
  mediaStart: number;
  mediaEnd: number;
};
/** What the automatic sync found; kept with the sync for the bar strip and later runs. */
export type AutoSyncInfo = {
  /** Anchors set by hand: every new calculation goes through them. */
  fixed: SyncAnchor[];
  /** Bars worth a look (score time of the bar start). */
  check: { score: number; reason: CheckReason }[];
  gaps: SyncGap[];
  /** Semitones and cents the recording sounds above the score. */
  transpose: number;
  tuningCents: number;
  /** The bars lie on the beats found in the recording. */
  onBeats: boolean;
  /** Which tracks were compared, e.g. ['guitar', 'bass', 'drums']; empty = the recording. */
  stems: string[];
};
export type ScoreSync = { rate: number; anchors: SyncAnchor[]; auto?: AutoSyncInfo };
export type ScoreBar = { time: number; bar: number };

export const MIN_RATE = 0.5,
  MAX_RATE = 2;

export function validRate(rate: number) {
  return Number.isFinite(rate) && rate >= MIN_RATE && rate <= MAX_RATE;
}

/** Sorted, finite anchors; anchors closer than 50 ms in either time collapse to the later one. */
export function cleanAnchors(anchors: SyncAnchor[]): SyncAnchor[] {
  const sorted = anchors
    .filter((a) => Number.isFinite(a.score) && Number.isFinite(a.media) && a.score >= 0 && a.media >= 0)
    .sort((a, b) => a.score - b.score);
  const result: SyncAnchor[] = [];
  for (const anchor of sorted) {
    const last = result[result.length - 1];
    if (last && (anchor.score - last.score < 0.05 || anchor.media - last.media < 0.05)) {
      // Anchors must rise in both times; a later anchor replaces a conflicting earlier one.
      if (anchor.score - last.score < 0.05) result[result.length - 1] = anchor;
      else continue;
    } else result.push(anchor);
  }
  return result;
}

function segments(sync: ScoreSync): SyncAnchor[] {
  const anchors = cleanAnchors(sync.anchors);
  if (anchors.length >= 2) return anchors;
  const rate = validRate(sync.rate) ? sync.rate : 1;
  const base = anchors[0] ?? { score: 0, media: 0 };
  // One section with the chosen rate: score advances `rate` seconds per recording second.
  return [base, { score: base.score + rate * 60, media: base.media + 60 }];
}

function interpolate(points: SyncAnchor[], value: number, from: 'score' | 'media', to: 'score' | 'media') {
  let i = 0;
  while (i < points.length - 2 && value >= points[i + 1][from]) i++;
  const p = points[i],
    q = points[i + 1];
  return p[to] + ((value - p[from]) * (q[to] - p[to])) / (q[from] - p[from]);
}

/** Score time for a recording time. */
export function scoreTimeAt(sync: ScoreSync, mediaTime: number) {
  return interpolate(segments(sync), mediaTime, 'media', 'score');
}
/** Recording time for a score time. */
export function mediaTimeAt(sync: ScoreSync, scoreTime: number) {
  return interpolate(segments(sync), scoreTime, 'score', 'media');
}
/** Average rate between the outermost anchors (or the chosen rate). */
export function overallRate(sync: ScoreSync) {
  const points = segments(sync),
    first = points[0],
    last = points[points.length - 1];
  return (last.score - first.score) / (last.media - first.media);
}
/** Recording time where score time 0 (the first bar) lands. */
export function syncStart(sync: ScoreSync) {
  return mediaTimeAt(sync, 0);
}

/** Moves the whole mapping so that score time 0 lands at `media`; keeps every tempo. */
export function withStart(sync: ScoreSync, media: number): ScoreSync {
  const shift = media - syncStart(sync);
  const anchors = cleanAnchors(sync.anchors);
  if (!anchors.length) return { rate: sync.rate, anchors: [{ score: 0, media: Math.max(0, media) }] };
  return { rate: sync.rate, anchors: anchors.map((a) => ({ ...a, media: Math.max(0, a.media + shift) })) };
}

/** Sets the tempo rate; only possible while fewer than two anchors exist. */
export function withRate(sync: ScoreSync, rate: number): ScoreSync {
  if (!validRate(rate)) return sync;
  const anchors = cleanAnchors(sync.anchors);
  if (anchors.length >= 2) return sync;
  return { rate, anchors };
}

/** Adds an anchor (replacing one at nearly the same score time). */
export function withAnchor(sync: ScoreSync, anchor: SyncAnchor): ScoreSync {
  const others = cleanAnchors(sync.anchors).filter((a) => Math.abs(a.score - anchor.score) >= 0.05);
  // The chosen rate stays, so removing anchors later falls back to it.
  return { rate: sync.rate, anchors: cleanAnchors([...others, anchor]) };
}

export function withoutAnchor(sync: ScoreSync, index: number): ScoreSync {
  const anchors = cleanAnchors(sync.anchors);
  const removed = anchors[index];
  if (!removed) return sync;
  const rest = anchors.filter((_, i) => i !== index);
  // With two anchors gone to one, keep the tempo that was in effect.
  return { rate: anchors.length === 2 ? overallRate(sync) : sync.rate, anchors: rest };
}

/** Rate that makes the notes, starting at `start`, end where the recording ends. */
export function rateForLength(scoreDuration: number, mediaDuration: number, start: number) {
  const span = mediaDuration - start;
  if (!(scoreDuration > 0) || !(span > 1)) return null;
  const rate = scoreDuration / span;
  return validRate(rate) ? rate : null;
}

/** Rate from the song tempo; picks half or double time if that is closer to the file tempo. */
export function rateForTempo(fileBpm: number, songBpm: number | null | undefined) {
  if (!(fileBpm > 0) || !songBpm || !(songBpm > 0)) return null;
  const options = [songBpm / 2, songBpm, songBpm * 2].map((bpm) => bpm / fileBpm);
  const rate = options.reduce((best, r) => (Math.abs(Math.log(r)) < Math.abs(Math.log(best)) ? r : best));
  return validRate(rate) ? rate : null;
}

/** The played bar (repeats unfolded) at a score time. */
export function barAt(bars: ScoreBar[] | undefined, scoreTime: number): ScoreBar | null {
  if (!bars?.length) return null;
  let lo = 0,
    hi = bars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bars[mid].time <= scoreTime + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  return bars[lo].time <= scoreTime + 1e-6 ? bars[lo] : null;
}

/** Start of the bar nearest to a score time, so anchors land on bar lines. */
export function nearestBar(bars: ScoreBar[] | undefined, scoreTime: number): ScoreBar | null {
  if (!bars?.length) return null;
  return bars.reduce((best, bar) =>
    Math.abs(bar.time - scoreTime) < Math.abs(best.time - scoreTime) ? bar : best,
  );
}

export function validSync(value: unknown): value is ScoreSync {
  const v = value as ScoreSync | null;
  return (
    !!v &&
    typeof v === 'object' &&
    validRate(v.rate) &&
    Array.isArray(v.anchors) &&
    v.anchors.every((a) => a && Number.isFinite(a.score) && Number.isFinite(a.media))
  );
}
