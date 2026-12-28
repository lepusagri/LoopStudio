/**
 * Search in LRCLIB (lrclib.net), a free community database of synced lyrics. The API allows
 * calls straight from the web view (CORS), so this works the same on the desktop and Android.
 */
const API = 'https://lrclib.net/api/search';
/** Identifies the app, as LRCLIB asks for; browsers may not set User-Agent themselves. */
const CLIENT = 'LoopStudio 0.9.10';
/** LRCLIB only hands out lyrics for a recording whose length differs by at most this much. */
export const LENGTH_TOLERANCE = 2;

export type LrclibRecord = {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string | null;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
};

export type LrclibHit = LrclibRecord & {
  /** Seconds the version is longer (+) or shorter (−) than the recording; null if unknown. */
  difference: number | null;
  fits: boolean;
  kind: 'synced' | 'plain' | 'instrumental' | 'empty';
};

/** Title and artist guessed from a file name such as “Artist - Title (Live).mp3”. */
export function guessSong(fileName: string): { track: string; artist: string } {
  const base = fileName
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/^\s*\d{1,3}[\s.-]+/, '')
    .trim();
  const parts = base.split(/\s+[-–]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), track: parts.slice(1).join(' - ').trim() };
  return { track: base, artist: '' };
}

/** Rates the hits for a recording: fitting synced versions first, then by length difference. */
export function rateHits(records: LrclibRecord[], recordingLength: number): LrclibHit[] {
  const rank = { synced: 0, plain: 1, instrumental: 2, empty: 3 } as const;
  return records
    .map((record): LrclibHit => {
      const difference =
        recordingLength > 0 && Number.isFinite(record.duration) ? record.duration - recordingLength : null;
      const kind = record.instrumental
        ? 'instrumental'
        : record.syncedLyrics?.trim()
          ? 'synced'
          : record.plainLyrics?.trim()
            ? 'plain'
            : 'empty';
      return {
        ...record,
        difference,
        fits: difference === null || Math.abs(difference) <= LENGTH_TOLERANCE,
        kind,
      };
    })
    .sort(
      (x, y) =>
        Number(y.fits) - Number(x.fits) ||
        rank[x.kind] - rank[y.kind] ||
        Math.abs(x.difference ?? 0) - Math.abs(y.difference ?? 0),
    );
}

/** The text to take over: the synced lyrics if any, otherwise the plain text. */
export function lyricsOf(hit: LrclibRecord): string {
  return (hit.syncedLyrics?.trim() ? hit.syncedLyrics : hit.plainLyrics)?.trim() ?? '';
}

export async function searchLrclib(
  track: string,
  artist: string,
  signal?: AbortSignal,
): Promise<LrclibRecord[]> {
  const query = new URLSearchParams({ track_name: track.trim() });
  if (artist.trim()) query.set('artist_name', artist.trim());
  const response = await fetch(`${API}?${query}`, { signal, headers: { 'Lrclib-Client': CLIENT } });
  if (response.status === 429) throw new Error('busy');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as unknown;
  return Array.isArray(data) ? (data as LrclibRecord[]) : [];
}
