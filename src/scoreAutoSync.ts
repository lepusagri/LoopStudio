/**
 * Automatic whole-song sync (prototype): the native part (`score_align`) compares what the score
 * should sound like with the recording and returns one anchor per bar. The result is a normal
 * `ScoreSync`, so playback, the cursor and the band session use it unchanged.
 *
 * Until there is an interface for it, development builds offer it in the console of the web view
 * as `autoSync` (see `installAutoSyncConsole`).
 */
import { invoke } from '@tauri-apps/api/core';
import type { AnalysisResult, Stem } from './analysis';
import { stemKind, trackKind, type StemKind } from './analysisTrack';
import { decodeMono } from './lyricsAlign';
import { formatTime } from './music';
import { scoreBars } from './ScoreSongSync';
import type { ScoreDocument } from './ScoreStudio';
import { cleanAnchors, mediaTimeAt, MAX_RATE, MIN_RATE, type ScoreSync } from './scoreSync';

export const AUTOSYNC_RATE = 22_050;

export type AutoSyncAnchor = { score: number; media: number; similarity: number; snapped: boolean };
export type AutoSyncGap = {
  kind: 'extraInRecording' | 'missingInRecording';
  scoreStart: number;
  scoreEnd: number;
  mediaStart: number;
  mediaEnd: number;
};
export type AutoSyncResult = {
  anchors: AutoSyncAnchor[];
  /** Semitones the recording sounds above the score (−1: tuned down a half step). */
  transpose: number;
  /** The recording's tuning against A = 440 Hz in cents, on top of `transpose`. */
  tuningCents: number;
  similarity: number;
  /** The bars were moved onto the beats found in the recording. */
  onBeats: boolean;
  gaps: AutoSyncGap[];
  mediaStart: number;
  mediaEnd: number;
  frameSeconds: number;
};

/** What the comparison listens to. Times found in it are song times minus `offset`. */
export type AutoSyncSource = {
  /** Pitched instruments: separated tracks (summed) or the whole recording. */
  tonal: string[];
  /** Separated drums (for the beats); empty = attacks from the tonal signal. */
  rhythm: string[];
  offset: number;
  /** Short description for the report, e.g. "stems: guitar, bass + drums". */
  label: string;
};

const PITCHED: readonly StemKind[] = ['guitar', 'bass', 'piano', 'other'];
/** The singing counts only if the score has a vocal part. */
const WITH_VOCALS: readonly StemKind[] = [...PITCHED, 'vocals'];

const percussionTracks = (doc: ScoreDocument) =>
  new Set(doc.tracks.filter((t) => t.percussion || trackKind(t) === 'drums').map((t) => t.id));

/**
 * Separated tracks when they cover the whole song: the pitched kinds the score has (guitar,
 * bass, vocals, …) and the drums, whose beats steady the bars. Otherwise the recording itself.
 */
export function autoSyncSource(
  doc: ScoreDocument,
  recordingUrl: string,
  song: AnalysisResult | null,
  duration: number,
  fileUrl: (path: string) => string,
): AutoSyncSource {
  const whole = (song?.stems ?? []).filter((stem) => !!stem.path);
  const covers = !!song && song.start <= 0.5 && duration > 0 && song.end >= duration - 0.5;
  if (!covers || !whole.length) return { tonal: [recordingUrl], rhythm: [], offset: 0, label: 'recording' };
  const offsetOf = (stem: Stem) => song.start - (stem.audioOffset ?? 0);
  const used = doc.tracks.filter((t) => t.count > 0 || doc.notes.some((n) => n.track === t.id));
  const kinds = new Set(used.map((t) => trackKind(t) ?? 'other'));
  const wanted = WITH_VOCALS.filter((kind) => kinds.has(kind));
  const pick = (list: readonly StemKind[]) =>
    whole.filter((stem) => list.includes(stemKind(stem) ?? 'other'));
  let tonal = pick(wanted.length ? wanted : PITCHED);
  if (!tonal.length) tonal = pick(PITCHED);
  if (!tonal.length) return { tonal: [recordingUrl], rhythm: [], offset: 0, label: 'recording' };
  // Summed tracks must start at the same song time.
  const offset = offsetOf(tonal[0]);
  tonal = tonal.filter((stem) => Math.abs(offsetOf(stem) - offset) < 0.01);
  const drums = whole.find((stem) => stemKind(stem) === 'drums' && Math.abs(offsetOf(stem) - offset) < 0.01);
  const names = tonal.map((stem) => stemKind(stem) ?? stem.name).join(', ');
  return {
    tonal: tonal.map((stem) => fileUrl(stem.path)),
    rhythm: drums ? [fileUrl(drums.path)] : [],
    offset,
    label: `stems: ${names}${drums ? ' + drums' : ''}`,
  };
}

/** The score as the native part reads it: notes, bar starts and length in score seconds. */
export function autoSyncScore(doc: ScoreDocument, rhythmIsDrums: boolean) {
  const drums = percussionTracks(doc);
  return {
    notes: doc.notes.map((n) => ({
      midi: n.midi,
      time: n.time,
      duration: n.duration,
      velocity: Number.isFinite(n.velocity) && n.velocity > 0 ? Math.min(1, n.velocity) : 1,
      percussion: drums.has(n.track),
    })),
    bars: scoreBars(doc).map((bar) => bar.time),
    duration: doc.duration,
    rhythmIsDrums,
    beatsPerBar: doc.meter?.numerator ?? 4,
  };
}

/** Request body: u32 length of the JSON header, the header, tonal and rhythm samples (f32). */
export function autoSyncBody(
  score: ReturnType<typeof autoSyncScore>,
  tonal: Float32Array,
  rhythm: Float32Array,
) {
  const json = new TextEncoder().encode(
    JSON.stringify({ score, tonal: tonal.length, rhythm: rhythm.length }),
  );
  const body = new ArrayBuffer(4 + json.length + (tonal.length + rhythm.length) * 4);
  const view = new DataView(body);
  view.setUint32(0, json.length, true);
  new Uint8Array(body, 4, json.length).set(json);
  let at = 4 + json.length;
  for (const samples of [tonal, rhythm])
    for (let i = 0; i < samples.length; i++, at += 4) view.setFloat32(at, samples[i], true);
  return body;
}

/** Several files decoded and summed into one signal. */
async function decodeSum(urls: string[]): Promise<Float32Array> {
  const parts = await Promise.all(urls.map((url) => decodeMono(url, AUTOSYNC_RATE)));
  const sum = new Float32Array(Math.max(0, ...parts.map((p) => p.length)));
  for (const part of parts) for (let i = 0; i < part.length; i++) sum[i] += part[i];
  return sum;
}

export async function runAutoSync(doc: ScoreDocument, source: AutoSyncSource): Promise<AutoSyncResult> {
  const [tonal, rhythm] = await Promise.all([decodeSum(source.tonal), decodeSum(source.rhythm)]);
  const score = autoSyncScore(doc, rhythm.length > 0);
  return invoke('score_align', autoSyncBody(score, tonal, rhythm));
}

/** The found anchors as a whole-song sync (song times). */
export function syncFromResult(result: AutoSyncResult, offset: number): ScoreSync {
  const anchors = cleanAnchors(
    result.anchors.map((a) => ({ score: a.score, media: Math.max(0, a.media + offset) })),
  );
  const first = anchors[0],
    last = anchors[anchors.length - 1];
  const rate = anchors.length >= 2 ? (last.score - first.score) / (last.media - first.media) : 1;
  return { rate: Math.min(MAX_RATE, Math.max(MIN_RATE, Number.isFinite(rate) ? rate : 1)), anchors };
}

export type BarComparison = {
  bar: number;
  score: number;
  manual: number;
  auto: number;
  differenceMs: number;
};
export type ComparisonSummary = {
  bars: number;
  medianMs: number;
  meanMs: number;
  p90Ms: number;
  maxMs: number;
  within50: number;
  within100: number;
};

/**
 * Bar by bar: where the sync made by hand and the automatic one put the bar line. Only bars
 * between the outermost anchors set by hand count (outside them the hand-made sync only
 * guesses).
 */
export function compareSyncs(
  doc: ScoreDocument,
  manual: ScoreSync,
  auto: ScoreSync,
): { rows: BarComparison[]; summary: ComparisonSummary | null } {
  const hand = cleanAnchors(manual.anchors);
  const from = hand.length >= 2 ? hand[0].score - 1e-6 : -Infinity,
    to = hand.length >= 2 ? hand[hand.length - 1].score + 1e-6 : Infinity;
  const rows = scoreBars(doc)
    .filter((bar) => bar.time >= from && bar.time <= to)
    .map((bar) => {
      const a = mediaTimeAt(manual, bar.time),
        b = mediaTimeAt(auto, bar.time);
      return { bar: bar.bar, score: bar.time, manual: a, auto: b, differenceMs: Math.round((b - a) * 1000) };
    });
  if (!rows.length) return { rows, summary: null };
  const sizes = rows.map((r) => Math.abs(r.differenceMs)).sort((x, y) => x - y);
  const at = (q: number) => sizes[Math.min(sizes.length - 1, Math.floor(q * sizes.length))];
  return {
    rows,
    summary: {
      bars: rows.length,
      medianMs: at(0.5),
      meanMs: Math.round(sizes.reduce((x, y) => x + y, 0) / sizes.length),
      p90Ms: at(0.9),
      maxMs: sizes[sizes.length - 1],
      within50: sizes.filter((s) => s <= 50).length / sizes.length,
      within100: sizes.filter((s) => s <= 100).length / sizes.length,
    },
  };
}

export type AutoSyncContext = {
  doc: ScoreDocument;
  /** Name of the song, used for the report file. */
  name: string;
  recordingUrl: string;
  song: AnalysisResult | null;
  duration: number;
  fileUrl: (path: string) => string;
  apply: (sync: ScoreSync | undefined) => Promise<void> | void;
};

/**
 * Console helper for measuring (development builds): `await autoSync.run()` computes the
 * automatic sync for the open song, compares it with the one made by hand and writes a report
 * to `.autosync-reports/`. `autoSync.apply()` uses the result, `autoSync.undo()` brings the
 * previous sync back. `autoSync.run({ mix: true })` ignores separated tracks.
 */
export function installAutoSyncConsole(context: () => AutoSyncContext | null) {
  let last: { docId: string; sync: ScoreSync; result: AutoSyncResult } | null = null;
  let before: { docId: string; sync: ScoreSync | undefined } | null = null;
  const api = {
    async run(options: { mix?: boolean } = {}) {
      const ctx = context();
      if (!ctx) return console.warn('autoSync: Kein Song mit Noten geöffnet.');
      const source = options.mix
        ? { tonal: [ctx.recordingUrl], rhythm: [], offset: 0, label: 'recording' }
        : autoSyncSource(ctx.doc, ctx.recordingUrl, ctx.song, ctx.duration, ctx.fileUrl);
      const started = performance.now();
      const result = await runAutoSync(ctx.doc, source);
      const seconds = (performance.now() - started) / 1000;
      const sync = syncFromResult(result, source.offset);
      last = { docId: ctx.doc.id, sync, result };
      const manual = ctx.doc.recordingSync;
      const comparison = manual ? compareSyncs(ctx.doc, manual, sync) : null;
      console.log(
        `autoSync: ${sync.anchors.length} Anker in ${seconds.toFixed(1)} s (${source.label}), ` +
          `Ähnlichkeit ${result.similarity.toFixed(2)}, Transponierung ${result.transpose}, ` +
          `Stimmung ${result.tuningCents > 0 ? '+' : ''}${result.tuningCents} Cent, ` +
          `${result.onBeats ? 'Takte auf den Schlägen' : 'ohne Schlag-Raster'}, ` +
          `Noten ab ${formatTime(result.mediaStart + source.offset)} bis ${formatTime(result.mediaEnd + source.offset)}`,
      );
      for (const gap of result.gaps)
        console.log(
          gap.kind === 'extraInRecording'
            ? `  Lücke: Aufnahme hat ${formatTime(gap.mediaStart + source.offset)}–${formatTime(gap.mediaEnd + source.offset)} zusätzlich (Noten warten bei ${formatTime(gap.scoreStart)})`
            : `  Lücke: Noten ${formatTime(gap.scoreStart)}–${formatTime(gap.scoreEnd)} fehlen in der Aufnahme (bei ${formatTime(gap.mediaStart + source.offset)})`,
        );
      if (comparison?.summary) {
        const s = comparison.summary;
        console.log(
          `  Vergleich mit Hand-Sync (${s.bars} Takte): Median ${s.medianMs} ms, Mittel ${s.meanMs} ms, ` +
            `90 % ≤ ${s.p90Ms} ms, max ${s.maxMs} ms, ≤ 50 ms: ${Math.round(s.within50 * 100)} %, ` +
            `≤ 100 ms: ${Math.round(s.within100 * 100)} %`,
        );
        console.table(comparison.rows.filter((r) => Math.abs(r.differenceMs) > 100));
      } else console.log('  Kein Hand-Sync mit mindestens zwei Ankern zum Vergleichen.');
      const report = {
        song: ctx.name,
        source: source.label,
        offset: source.offset,
        seconds,
        result,
        manual: manual ?? null,
        comparison,
      };
      try {
        const path = await invoke<string>('score_align_report', { name: ctx.name, report });
        console.log(`  Bericht: ${path}`);
      } catch {
        // Release builds keep no reports.
      }
      return comparison?.summary ?? result;
    },
    async apply() {
      const ctx = context();
      if (!ctx || !last || last.docId !== ctx.doc.id)
        return console.warn('autoSync: Erst autoSync.run() für diesen Song.');
      before = { docId: ctx.doc.id, sync: ctx.doc.recordingSync };
      await ctx.apply(last.sync);
      console.log('autoSync: Automatischer Sync übernommen. Zurück mit autoSync.undo().');
    },
    async undo() {
      const ctx = context();
      if (!ctx || !before || before.docId !== ctx.doc.id)
        return console.warn('autoSync: Nichts zurückzunehmen.');
      await ctx.apply(before.sync);
      before = null;
      console.log('autoSync: Vorheriger Sync wiederhergestellt.');
    },
  };
  const target = window as unknown as { autoSync?: typeof api };
  target.autoSync = api;
  return () => {
    if (target.autoSync === api) delete target.autoSync;
  };
}
