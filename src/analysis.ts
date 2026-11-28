import type { Note } from './music';
export type InstrumentSelection = 'all' | 'guitar' | 'piano';
/** What happened to the detected notes: they only reach the score after an explicit review. */
export type NotesReview = 'pending' | 'taken' | 'discarded';
/** Display names; shown through t(). */
export const instrumentSelections: Record<InstrumentSelection, string> = {
  all: 'All instruments',
  guitar: 'Guitar only',
  piano: 'Piano only',
};
export type Stem = {
  id: number;
  source: string;
  name: string;
  path: string;
  audioOffset?: number;
  notes: Note[];
  rms: number;
  warning: string | null;
};
export type AnalysisResult = {
  version: number;
  edited?: boolean;
  engine?: string;
  transcriber?: string;
  device?: string;
  /** 'none' when only the tracks were separated. */
  instruments?: InstrumentSelection | 'none';
  notesReview?: NotesReview;
  start: number;
  end: number;
  stems: Stem[];
};
/** Separating tracks works on whole songs (up to 10 minutes); detecting notes on passages up to 3 minutes. */
export const SEPARATE_MAX_SECONDS = 600;
export const DETECT_MAX_SECONDS = 180;
export type StemLevel = { muted: boolean; solo: boolean; volume: number };
export function stemVolume(level: StemLevel, anySolo: boolean, master: number) {
  return level.muted || (anySolo && !level.solo) ? 0 : Math.max(0, Math.min(1, level.volume * master));
}
export function passagePosition(time: number, start: number, end: number) {
  return time >= start && time < end ? time - start : null;
}

/** Whether any separated track carries detected notes. */
export function hasDetectedNotes(result: AnalysisResult | null | undefined): boolean {
  return !!result?.stems.some((stem) => stem.notes.length);
}
/** Detected notes still waiting for a decision. Older saves without a decision count as taken over when a score exists. */
export function notesPending(result: AnalysisResult | null | undefined, hasScore: boolean): boolean {
  if (!hasDetectedNotes(result)) return false;
  return (result!.notesReview ?? (hasScore ? 'taken' : 'pending')) === 'pending';
}
/** Stem files ordered by track id and where the passage starts inside them. */
export type ReusableStems = { paths: string[]; offset: number };
/**
 * Stem files ordered by track id (drums, bass, other, vocals, guitar, piano), for detecting notes
 * without separating again. Stems of a longer separation (for example the whole song) are reused
 * for every passage inside it; `offset` says where the passage starts in the files.
 */
export function reusableStems(
  result: AnalysisResult | null | undefined,
  start: number,
  end: number,
): ReusableStems | null {
  if (!result || end <= start || start < result.start - 0.01 || end > result.end + 0.06) return null;
  const stems = [...result.stems].sort((a, b) => a.id - b.id);
  if (stems.length !== 6 || stems.some((stem, index) => stem.id !== index || !stem.path)) return null;
  const offsets = stems.map((stem) => stem.audioOffset ?? 0);
  if (offsets.some((offset) => Math.abs(offset - offsets[0]) > 0.001)) return null;
  return {
    paths: stems.map((stem) => stem.path),
    offset: Math.max(0, offsets[0] + start - result.start),
  };
}
/**
 * Whether a result holds the separated tracks of the whole song, uncropped. Every loop can then
 * take its tracks from it instead of separating again.
 */
export function isSongStems(result: AnalysisResult | null | undefined, duration: number): boolean {
  if (!result || !(duration > 0) || result.start > 0.5 || result.end < duration - 0.5) return false;
  const stems = [...result.stems].sort((a, b) => a.id - b.id);
  return (
    stems.length === 6 &&
    stems.every((stem, index) => stem.id === index && !!stem.path && !(stem.audioOffset ?? 0))
  );
}
