import type { ScoreDocument } from './ScoreStudio';
import { exportGp7 } from './gp7Export';
import { ensureGp7 } from './gp7Document';
import { parseGuitarPro } from './guitarPro';

export type SheetInstrument = 'piano' | 'guitar';
export const SHEET_INSTRUMENTS: Record<SheetInstrument, { label: string; track: string; program: number }> = {
  piano: { label: 'Klavier', track: 'Klavier', program: 0 },
  guitar: { label: 'Gitarre', track: 'Gitarre', program: 27 },
};

export type SheetMusicResult = { document: ScoreDocument; warnings: string[] };

const MAX_XML = 20 * 1024 * 1024;

function baseName(title: string | null | undefined, fallback: string) {
  const name = (title ?? '').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  return (name || fallback.replace(/\.[^.]+$/, '') || 'Erkannte Noten').slice(0, 80);
}

/**
 * Wandelt erkanntes MusicXML in eine Partitur um.
 * Klavier: Notensatz bleibt erhalten (beide Systeme, Vorzeichen, Rhythmus) und wird direkt GP7.
 * Gitarre: Gitarrennoten klingen eine Oktave tiefer als notiert; die Töne werden deshalb um 12
 * Halbtöne gesenkt und anschließend wie jede andere Notenfolge mit Griffen als Tabulatur gesetzt.
 */
export async function sheetMusicDocument(
  musicxml: string,
  options: { instrument: SheetInstrument; bpm: number; title?: string | null; fileName?: string },
): Promise<SheetMusicResult> {
  const bytes = new TextEncoder().encode(musicxml);
  if (!bytes.length || bytes.length > MAX_XML)
    throw new Error('Das Erkennungsergebnis ist leer oder zu groß.');
  const bpm = Math.round(Math.min(400, Math.max(20, options.bpm || 120)));
  const instrument = SHEET_INSTRUMENTS[options.instrument];
  const name = baseName(options.title, options.fileName ?? '');
  const at = await import('@coderline/alphatab');
  const settings = new at.Settings();
  let score;
  try {
    score = at.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  } catch {
    throw new Error('Das Erkennungsergebnis ließ sich nicht als MusicXML lesen.');
  }
  if (!score.masterBars.length) throw new Error('Im Bild wurden keine Takte erkannt.');
  score.title = name;
  const first = score.masterBars[0];
  first.tempoAutomations = [at.model.Automation.buildTempoAutomation(false, 0, bpm, 2)];
  for (const bar of score.masterBars.slice(1)) bar.tempoAutomations = [];
  score.tracks.forEach((track, index) => {
    track.name = score.tracks.length > 1 ? `${instrument.track} ${index + 1}` : instrument.track;
    track.shortName = track.name.slice(0, 10);
    track.playbackInfo.program = instrument.program;
    const channel = index % 15;
    track.playbackInfo.primaryChannel = channel >= 9 ? channel + 1 : channel;
    track.playbackInfo.secondaryChannel = track.playbackInfo.primaryChannel;
  });
  const gp = exportGp7(score, settings).slice().buffer;
  const parsed = await parseGuitarPro(gp, { allowEmpty: true });
  if (!parsed.notes.length) throw new Error('Im Bild wurden keine spielbaren Noten erkannt.');
  const piano: ScoreDocument = {
    ...parsed,
    id: crypto.randomUUID(),
    name: `${name}.gp`,
    gp,
    gpFormat: 'gp7',
    conversionNote: 'Aus einem Notenbild erkannt (homr). Bitte mit der Vorlage vergleichen.',
  };
  if (options.instrument === 'piano') return { document: piano, warnings: [] };

  const warnings: string[] = [];
  const lowest = Math.min(...parsed.notes.map((n) => n.midi)) - 12;
  if (lowest < 40)
    warnings.push(
      'Einige Töne liegen unter dem tiefen E der Gitarre; sie bleiben als Noten ohne Griff erhalten.',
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
        ? `${guitar.notes.length - fingered} von ${guitar.notes.length} Tönen ohne Griffposition.`
        : 'Griffe konnten nicht berechnet werden; die Noten sind ohne Tabulatur übernommen.',
    );
  return { document: guitar, warnings };
}
