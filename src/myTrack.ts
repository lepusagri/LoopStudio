/**
 * The score track a musician wants to see on this device in a band session, e.g. the bass track
 * on the bassist's tablet. Kept per device; applied whenever a song from the master opens.
 */
import { trackKind, type StemKind } from './analysisTrack';
import type { NoteTrack } from './music';

export type MyTrack = { kind: StemKind | ''; name: string };
const KEY = 'loopstudio.band.myTrack';
export const NO_TRACK_PREFERENCE: MyTrack = { kind: '', name: '' };

export function loadMyTrack(): MyTrack {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<MyTrack> | null;
    return { kind: value?.kind ?? '', name: typeof value?.name === 'string' ? value.name : '' };
  } catch {
    return NO_TRACK_PREFERENCE;
  }
}
export function saveMyTrack(value: MyTrack): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // Storage may be unavailable; the choice then lasts for this session only.
  }
}

/**
 * The track to show: the first whose name contains the given text and which belongs to the
 * chosen instrument group; with only one of the two set, that one decides. Null when nothing
 * fits or nothing is chosen (the song's own track stays).
 */
export function preferredTrack(tracks: NoteTrack[], wanted: MyTrack): number | null {
  const name = wanted.name.trim().toLocaleLowerCase();
  if (!wanted.kind && !name) return null;
  const fits = (track: NoteTrack) =>
    (!wanted.kind || trackKind(track) === wanted.kind) &&
    (!name || track.name.toLocaleLowerCase().includes(name));
  return tracks.find(fits)?.id ?? null;
}
