import type { Loop } from './music';
import type { ScoreDocument } from './ScoreStudio';
import type { serializeScore } from './loopMaterials';
import { ensureGp7, updatedGp7 } from './gp7Document';
import { exportGp7 } from './gp7Export';
import { t } from './i18n';
export type TabDraft = {
  clips: { id: string; time: number; image: string }[];
  pdf?: string;
  warnings?: string[];
  candidate?: ReturnType<typeof serializeScore>;
  previousScore?: ReturnType<typeof serializeScore>;
};
export function loopScoreFit(doc: ScoreDocument, loop: Loop) {
  const r = loop.rhythm;
  const problems: string[] = [];
  if (!r?.bars) problems.push(t('Confirm the number of bars in the loop.'));
  if (!doc.barCount) problems.push(t('The number of bars in the score is unknown.'));
  if (r?.bars && doc.barCount && r.bars !== doc.barCount)
    problems.push(
      t('Loop: {loop} bars · score: {score} bars. Check for missing or extra bars.', {
        loop: r.bars,
        score: doc.barCount,
      }),
    );
  if (!doc.meter || (r && (r.beatsPerBar !== doc.meter.numerator || r.beatUnit !== doc.meter.denominator)))
    problems.push(t('The time signatures of loop and score do not match yet.'));
  if (doc.variableTiming)
    problems.push(t('The score has tempo or time signature changes; check the alignment manually.'));
  if (r?.firstBeat === undefined) problems.push(t('Confirm the first downbeat in the loop.'));
  if ((r?.firstBeat ?? 0) > 0.05)
    problems.push(t('The loop has a lead-in or pickup; align the matching passage manually.'));
  if (!r?.bpm) problems.push(t('Confirm the loop tempo.'));
  return {
    canAlign: problems.length === 0,
    problems,
    durationDifference: doc.duration - (loop.end - loop.start),
  };
}
export async function replaceScoreTrack(
  document: ScoreDocument,
  candidate: ScoreDocument,
  target: number,
): Promise<ScoreDocument> {
  const at = await import('@coderline/alphatab');
  const existing = await ensureGp7(document),
    incoming = await ensureGp7(candidate),
    settings = new at.Settings();
  if (
    existing.barCount !== incoming.barCount ||
    existing.variableTiming ||
    incoming.variableTiming ||
    Math.abs(existing.duration - incoming.duration) > 0.15 ||
    existing.meter?.numerator !== incoming.meter?.numerator ||
    existing.meter?.denominator !== incoming.meter?.denominator
  )
    throw new Error(t('To replace a track, bar count, time signature and timing of both scores must match.'));
  const score = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(existing.gp!), settings),
    source = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(incoming.gp!), settings);
  const old = score.tracks[target],
    replacement = source.tracks[0];
  if (!old || !replacement || source.tracks.length !== 1)
    throw new Error(t('Please use a single detected track and a valid target track.'));
  replacement.name = old.name;
  replacement.playbackInfo.primaryChannel = old.playbackInfo.primaryChannel;
  replacement.playbackInfo.secondaryChannel = old.playbackInfo.secondaryChannel;
  const tracks = score.tracks.map((track, i) => (i === target ? replacement : track));
  score.tracks = [];
  for (const track of tracks) score.addTrack(track);
  let barId = 0,
    voiceId = 0,
    beatId = 0,
    noteId = 0;
  for (const track of score.tracks)
    for (const staff of track.staves)
      for (const bar of staff.bars) {
        bar.id = barId++;
        for (const voice of bar.voices) {
          voice.id = voiceId++;
          for (const beat of voice.beats) {
            beat.id = beatId++;
            for (const note of beat.notes) note.id = noteId++;
          }
        }
      }
  score.finish(settings);
  return updatedGp7(existing, exportGp7(score, settings).slice().buffer);
}

type AlphaTab = typeof import('@coderline/alphatab');
type AtScore = InstanceType<AlphaTab['model']['Score']>;
type AtBar = InstanceType<AlphaTab['model']['Bar']>;

/** Compact description of a bar's first voice, used to spot bars that were recognised twice. */
function barSignature(bar: AtBar): string | null {
  const voice = bar.voices[0];
  if (!voice || voice.isEmpty || voice.beats.every((b) => b.isRest || b.isEmpty)) return null;
  return voice.beats
    .map(
      (beat) =>
        `${beat.duration}.${beat.dots}.${beat.tupletNumerator}/${beat.tupletDenominator}:` +
        (beat.isRest
          ? 'r'
          : beat.notes
              .map((n) => (n.isStringed ? `${n.string}-${n.fret}` : `p${n.realValue}`))
              .sort()
              .join(',')),
    )
    .join(' ');
}

function renumber(score: AtScore) {
  let barId = 0,
    voiceId = 0,
    beatId = 0,
    noteId = 0;
  for (const track of score.tracks)
    for (const staff of track.staves)
      for (const bar of staff.bars) {
        bar.id = barId++;
        for (const voice of bar.voices) {
          voice.id = voiceId++;
          for (const beat of voice.beats) {
            beat.id = beatId++;
            for (const note of beat.notes) note.id = noteId++;
          }
        }
      }
}

export type AppendResult = { document: ScoreDocument; added: number; skipped: number };

/**
 * Appends the bars of a recognised single-track score to one track of the existing score.
 * Other tracks get empty bars so that all instruments stay aligned. Bars at the seam that
 * repeat the end of the existing score (overlapping video frames) are left out.
 */
export async function appendScoreBars(
  document: ScoreDocument,
  candidate: ScoreDocument,
  target: number,
): Promise<AppendResult> {
  const at = await import('@coderline/alphatab');
  const existing = await ensureGp7(document),
    incoming = await ensureGp7(candidate),
    settings = new at.Settings();
  const score = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(existing.gp!), settings),
    source = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(incoming.gp!), settings);
  const track = score.tracks[target],
    from = source.tracks[0];
  if (!track || !from || source.tracks.length !== 1)
    throw new Error(t('Please use a single detected track and a valid target track.'));
  const staff = track.staves[0],
    fromStaff = from.staves[0];
  if (!staff || !fromStaff || !fromStaff.bars.length) throw new Error(t('The recognised score has no bars.'));
  if (
    staff.stringTuning.tunings.length &&
    fromStaff.stringTuning.tunings.length &&
    staff.stringTuning.tunings.length !== fromStaff.stringTuning.tunings.length
  )
    throw new Error(
      t('{track} has {own} strings, the recognised tabs have {other}. Please choose the matching track.', {
        track: track.name,
        own: staff.stringTuning.tunings.length,
        other: fromStaff.stringTuning.tunings.length,
      }),
    );
  // Overlap at the seam: the longest run (up to 4 bars) that ends the score and starts the new part.
  let skipped = 0;
  const tail = staff.bars.map(barSignature),
    head = fromStaff.bars.map(barSignature);
  for (let k = Math.min(4, tail.length, head.length - 1); k > 0; k--) {
    const a = tail.slice(-k),
      b = head.slice(0, k);
    if (a.every((sig, i) => sig !== null && sig === b[i])) {
      skipped = k;
      break;
    }
  }
  if (skipped >= fromStaff.bars.length)
    throw new Error(t('All recognised bars are already at the end of the score.'));
  for (let i = skipped; i < source.masterBars.length; i++) {
    const masterBar = source.masterBars[i];
    masterBar.isAnacrusis = false;
    masterBar.nextMasterBar = null;
    masterBar.previousMasterBar = null;
    score.addMasterBar(masterBar);
    for (const other of score.tracks)
      for (const otherStaff of other.staves) {
        const previous = otherStaff.bars[otherStaff.bars.length - 1];
        let bar: AtBar;
        if (otherStaff === staff) {
          bar = fromStaff.bars[i];
          bar.nextBar = null;
          bar.previousBar = null;
        } else {
          bar = new at.model.Bar();
          if (previous) bar.clef = previous.clef;
          const count = Math.max(1, previous?.voices.length ?? 1);
          for (let v = 0; v < count; v++) {
            const voice = new at.model.Voice(),
              beat = new at.model.Beat();
            beat.isEmpty = true;
            voice.addBeat(beat);
            bar.addVoice(voice);
          }
        }
        otherStaff.addBar(bar);
      }
  }
  renumber(score);
  score.finish(settings);
  return {
    document: await updatedGp7(existing, exportGp7(score, settings).slice().buffer),
    added: source.masterBars.length - skipped,
    skipped,
  };
}
