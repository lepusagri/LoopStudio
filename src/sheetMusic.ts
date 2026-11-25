import type { ScoreDocument } from './ScoreStudio';
import { exportGp7 } from './gp7Export';
import { ensureGp7 } from './gp7Document';
import { parseGuitarPro } from './guitarPro';
import { t } from './i18n';

export type SheetInstrument = 'piano' | 'guitar';
export const SHEET_INSTRUMENTS: Record<SheetInstrument, { label: string; track: string; program: number }> = {
  piano: { label: 'Piano', track: 'Piano', program: 0 },
  guitar: { label: 'Guitar', track: 'Guitar', program: 27 },
};

export type SheetMusicResult = { document: ScoreDocument; warnings: string[] };

const MAX_XML = 20 * 1024 * 1024;

function baseName(title: string | null | undefined, fallback: string) {
  const name = (title ?? '').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  return (name || fallback.replace(/\.[^.]+$/, '') || t('Recognised notes')).slice(0, 80);
}

/**
 * Turns recognised MusicXML into a score.
 * Piano: the notation is kept as recognised (both staves, accidentals, rhythm) and becomes GP7 directly.
 * Guitar: guitar notation sounds an octave lower than written, so the notes are lowered by 12
 * semitones and then set as tablature with fingerings like any other note sequence.
 */
export async function sheetMusicDocument(
  musicxml: string,
  options: { instrument: SheetInstrument; bpm: number; title?: string | null; fileName?: string },
): Promise<SheetMusicResult> {
  const bytes = new TextEncoder().encode(musicxml);
  if (!bytes.length || bytes.length > MAX_XML)
    throw new Error(t('The recognition result is empty or too large.'));
  const bpm = Math.round(Math.min(400, Math.max(20, options.bpm || 120)));
  const instrument = SHEET_INSTRUMENTS[options.instrument];
  const name = baseName(options.title, options.fileName ?? '');
  const at = await import('@coderline/alphatab');
  const settings = new at.Settings();
  let score;
  try {
    score = at.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  } catch {
    throw new Error(t('The recognition result could not be read as MusicXML.'));
  }
  if (!score.masterBars.length) throw new Error(t('No bars were recognised in the image.'));
  score.title = name;
  const first = score.masterBars[0];
  first.tempoAutomations = [at.model.Automation.buildTempoAutomation(false, 0, bpm, 2)];
  for (const bar of score.masterBars.slice(1)) bar.tempoAutomations = [];
  score.tracks.forEach((track, index) => {
    const trackName = t(instrument.track);
    track.name = score.tracks.length > 1 ? `${trackName} ${index + 1}` : trackName;
    track.shortName = track.name.slice(0, 10);
    track.playbackInfo.program = instrument.program;
    const channel = index % 15;
    track.playbackInfo.primaryChannel = channel >= 9 ? channel + 1 : channel;
    track.playbackInfo.secondaryChannel = track.playbackInfo.primaryChannel;
  });
  const gp = exportGp7(score, settings).slice().buffer;
  const parsed = await parseGuitarPro(gp, { allowEmpty: true });
  if (!parsed.notes.length) throw new Error(t('No playable notes were recognised in the image.'));
  const piano: ScoreDocument = {
    ...parsed,
    id: crypto.randomUUID(),
    name: `${name}.gp`,
    gp,
    gpFormat: 'gp7',
    conversionNote: t('Recognised from a sheet music image (homr). Please compare with the original.'),
  };
  if (options.instrument === 'piano') return { document: piano, warnings: [] };

  const warnings: string[] = [];
  const lowest = Math.min(...parsed.notes.map((n) => n.midi)) - 12;
  if (lowest < 40)
    warnings.push(
      t('Some notes are below the low E of the guitar; they are kept as notes without a fingering.'),
    );
  const guitar = await ensureGp7({
    ...parsed,
    id: crypto.randomUUID(),
    name: `${name}.gp`,
    gp: undefined,
    gpFormat: undefined,
    notes: parsed.notes.map((n) => ({ ...n, midi: n.midi - 12, position: undefined })),
    conversionNote: piano.conversionNote,
  });
  const fingered = guitar.notes.filter((n) => n.position).length;
  if (fingered < guitar.notes.length)
    warnings.push(
      fingered
        ? t('{missing} of {total} notes without a fingering position.', {
            missing: guitar.notes.length - fingered,
            total: guitar.notes.length,
          })
        : t('Fingerings could not be calculated; the notes were taken over without tablature.'),
    );
  return { document: guitar, warnings };
}
