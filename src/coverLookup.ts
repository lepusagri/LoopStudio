import { invoke } from '@tauri-apps/api/core';
import { guessSong } from './lrclib';

/** An album or single from MusicBrainz; see `covers.rs`. */
export type CoverHit = { id: string; title: string; artist: string; year: string | null };

/** Title and artist to search with, from the recording's file name or else the project's name. */
export function songToSearch(name: string, mediaName: string): { title: string; artist: string } {
  // “(Official Video)” and the like stand in no album's track list.
  const plain = (text: string) => text.replace(/\s*[([{][^)\]}]*[)\]}]/g, '').trim() || text.trim();
  const byFile = guessSong(mediaName);
  const { track, artist } = byFile.artist ? byFile : guessSong(name);
  return { title: plain(track), artist: plain(artist) };
}

export const searchCovers = (title: string, artist: string) =>
  invoke<CoverHit[]>('search_covers', { title, artist });

/** Address of a hit's cover, or null when the archive has none. */
export async function coverPicture(id: string, large: boolean): Promise<string | null> {
  const data = await invoke<string | null>('cover_picture', { id, large });
  if (!data) return null;
  // The start of the data tells the format; web views want the right one for a `data:` address.
  const type = data.startsWith('iVBOR') ? 'png' : data.startsWith('UklGR') ? 'webp' : 'jpeg';
  return `data:image/${type};base64,${data}`;
}
