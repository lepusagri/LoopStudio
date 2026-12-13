import { MAX_LYRICS_LENGTH, serializeLyrics } from './lyrics';
import { decodeSongFile, looksLikeUltraStar, parseUltraStar } from './ultrastar';
import { t } from './i18n';

/**
 * Reads a lyrics file: plain text, LRC or UltraStar (converted to LRC with its melody). `notice`
 * says what was imported when it needs a word to the user.
 */
export async function readLyricsFile(file: Blob): Promise<{ text: string; notice: string }> {
  const text = decodeSongFile(await file.arrayBuffer());
  if (!looksLikeUltraStar(text)) return { text: text.slice(0, MAX_LYRICS_LENGTH), notice: '' };
  let song;
  try {
    song = parseUltraStar(text);
  } catch {
    throw new Error(t('This UltraStar file could not be read.'));
  }
  const summary =
    song.voices === 2
      ? t('UltraStar duet imported: {lines} lines, {notes} notes, two voices.', {
          lines: song.lines.length,
          notes: song.melody.length,
        })
      : t('UltraStar file imported: {lines} lines, {notes} notes.', {
          lines: song.lines.length,
          notes: song.melody.length,
        });
  return {
    text: serializeLyrics(song.lines, song.melody).slice(0, MAX_LYRICS_LENGTH),
    notice:
      summary +
      ' ' +
      t('Its times belong to the audio file it was made for; check that they fit this recording.'),
  };
}
