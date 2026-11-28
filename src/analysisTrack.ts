import type { AnalysisResult, Stem } from './analysis';
import type { NoteTrack } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { samePassage } from './loopMaterials';
/** The instrument groups the track separation produces (Demucs, six stems). */
export type StemKind = 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano';
const STEM_KINDS: readonly StemKind[] = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];
/** Track names, German and English; checked in this order ("Bassgitarre" is bass, "Gitarre · Stimme 2" guitar). */
const NAMED_KINDS: readonly [StemKind, RegExp][] = [
  ['drums', /drum|schlagzeug|percussion|perkussion|\bperc\b|\bkit\b|snare|becken/],
  ['bass', /bass(?!oon)|baß|\bbs\b/],
  ['guitar', /guitar|gitarre|\bgtr\b|\bgit\b|e-git/],
  ['piano', /piano|klavier|keys|keyboard|flügel|fluegel|rhodes|orgel|organ/],
  ['vocals', /vocal|voice|\bvox\b|gesang|singer|sänger|saenger|sängerin|\bchor\b|choir/],
];

/** Which separated track an imported score track belongs to: by name, else by drum staff and instrument. */
export function trackKind(track: NoteTrack): StemKind | null {
  const name = track.name.toLocaleLowerCase();
  for (const [kind, pattern] of NAMED_KINDS) if (pattern.test(name)) return kind;
  if (track.percussion) return 'drums';
  const program = track.program;
  if (program === undefined || program < 0 || program > 127) return null;
  if (program <= 7 || (program >= 16 && program <= 23)) return 'piano';
  if (program >= 24 && program <= 31) return 'guitar';
  if (program >= 32 && program <= 39) return 'bass';
  if (program >= 52 && program <= 54) return 'vocals';
  return 'other';
}

export function stemKind(stem: Stem): StemKind | null {
  const source = stem.source?.toLocaleLowerCase() as StemKind | undefined;
  if (source && STEM_KINDS.includes(source)) return source;
  return trackKind({ id: stem.id, name: stem.name, count: 0 });
}

/** Stem IDs belong to Demucs; GP track IDs can be renumbered or split into voices. */
export function scoreTrackForStem(doc: ScoreDocument, result: AnalysisResult, id: number): number | null {
  const stem = result.stems.find((s) => s.id === id);
  if (!stem) return null;
  const chosen = doc.tracks.find((t) => doc.stemMap?.[t.id] === id);
  if (chosen) return chosen.id;
  // Tracks assigned by hand elsewhere do not stand for this stem automatically.
  doc = { ...doc, tracks: doc.tracks.filter((t) => doc.stemMap?.[t.id] === undefined) };
  if (doc.origin?.kind === 'analysis') {
    if (!samePassage(result.start, result.end, doc.origin.start ?? -1, doc.origin.end ?? -1)) return null;
    const mapped = doc.origin.trackIds?.indexOf(id);
    if (mapped !== undefined) return mapped >= 0 && doc.tracks.some((t) => t.id === mapped) ? mapped : null;
    return doc.tracks.find((t) => t.id === id)?.id ?? null;
  }
  // Several tracks (rhythm and lead guitar) can share one stem; the first of them stands for it.
  const kind = stemKind(stem);
  const sameKind = kind ? doc.tracks.find((t) => trackKind(t) === kind) : undefined;
  if (sameKind) return sameKind.id;
  const named = doc.tracks.find((t) => t.name.toLocaleLowerCase().includes(stem.name.toLocaleLowerCase()));
  if (named) return named.id;
  if (stem.source === 'guitar' && doc.tracks.length === 1 && /erkannte Tabs|detected tabs/i.test(doc.name))
    return doc.tracks[0].id;
  return null;
}
export function stemForScoreTrack(doc: ScoreDocument, result: AnalysisResult, track: number): number | null {
  if (track < 0 || !doc.tracks.some((t) => t.id === track)) return null;
  const chosen = doc.stemMap?.[track];
  if (chosen !== undefined)
    return chosen !== null && result.stems.some((s) => s.id === chosen) ? chosen : null;
  if (doc.origin?.kind === 'analysis' && doc.origin.trackIds) {
    if (!samePassage(result.start, result.end, doc.origin.start ?? -1, doc.origin.end ?? -1)) return null;
    const id = doc.origin.trackIds[track];
    return result.stems.some((stem) => stem.id === id) ? id : null;
  }
  const kind = trackKind(doc.tracks.find((t) => t.id === track)!);
  const sameKind = kind ? result.stems.find((stem) => stemKind(stem) === kind) : undefined;
  if (sameKind) return sameKind.id;
  return result.stems.find((stem) => scoreTrackForStem(doc, result, stem.id) === track)?.id ?? null;
}

/** The stem a track would get without a choice by hand (shown as "automatic"). */
export function automaticStemForScoreTrack(
  doc: ScoreDocument,
  result: AnalysisResult,
  track: number,
): number | null {
  return stemForScoreTrack({ ...doc, stemMap: undefined }, result, track);
}
