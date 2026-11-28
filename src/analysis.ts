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
/** Stem files ordered by track id (drums, bass, other, vocals, guitar, piano), for detecting notes without separating again. */
export function reusableStems(
  result: AnalysisResult | null | undefined,
  start: number,
  end: number,
): string[] | null {
  if (!result || Math.abs(result.start - start) > 0.01 || Math.abs(result.end - end) > 0.06) return null;
  const stems = [...result.stems].sort((a, b) => a.id - b.id);
  if (stems.length !== 6 || stems.some((stem, index) => stem.id !== index || !stem.path)) return null;
  return stems.map((stem) => stem.path);
}
