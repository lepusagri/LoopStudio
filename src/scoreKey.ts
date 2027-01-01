import { chordsOfScore, type ChordEvent } from './chords';
import type { Note } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { scoreBars } from './ScoreSongSync';
import { estimateKey, isMelody, type SongKey } from './soloPosition';
import type { BarRun } from './soloSections';
import { keysOfBars } from './songTheory';

/**
 * The chords a track is played over: written ones, or worked out from the other tracks. A track
 * that plays the chords itself counts too, a solo or melody does not.
 */
export function backingChords(doc: ScoreDocument, track: number): ChordEvent[] {
  const solo = doc.solo?.track === track || isMelody(doc.notes.filter((note) => note.track === track));
  return chordsOfScore(doc, { without: solo ? track : undefined, bassRoots: true });
}

/** The notes of a score without its drums. */
export function pitchedNotes(doc: ScoreDocument): Note[] {
  const drums = new Set(doc.tracks.filter((item) => item.percussion).map((item) => item.id));
  return doc.notes.filter((note) => !drums.has(note.track));
}

/** The key as estimated from the score, or from some of its bars. */
export function estimatedKey(doc: ScoreDocument, chords: ChordEvent[], run?: BarRun): SongKey | null {
  const notes = pitchedNotes(doc);
  if (!run) return estimateKey(notes, chords, doc.duration);
  return keysOfBars(notes, chords, scoreBars(doc), run, doc.duration)[0] ?? null;
}
