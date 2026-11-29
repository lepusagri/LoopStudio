import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { guessSong, lyricsOf, rateHits, searchLrclib, type LrclibHit } from './lrclib';
import { t } from './i18n';

type Props = {
  /** File name of the recording, used to suggest title and artist. */
  recordingName: string;
  /** Length of the recording in seconds, to check which versions fit. */
  recordingLength: number;
  onTake: (lyrics: string, hit: LrclibHit) => void;
  onClose: () => void;
};

function length(seconds: number) {
  const value = Math.max(0, Math.round(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

/** Search form and hit list for synced lyrics from LRCLIB. */
export function LrclibSearch({ recordingName, recordingLength, onTake, onClose }: Props) {
  const [song, setSong] = useState(() => guessSong(recordingName));
  const [hits, setHits] = useState<LrclibHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  async function search() {
    if (!song.track.trim()) {
      setError(t('Enter a title.'));
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const records = await searchLrclib(song.track, song.artist, controller.signal);
      if (controller.signal.aborted) return;
      setHits(rateHits(records, recordingLength));
    } catch (e) {
      if (controller.signal.aborted) return;
      setHits(null);
      setError(
        String(e).includes('busy')
          ? t('LRCLIB is busy right now. Try again in a minute.')
          : t('LRCLIB could not be reached. Check the internet connection.'),
      );
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }

  useEffect(() => {
    const start = setTimeout(() => {
      if (song.track.trim()) void search();
    });
    return () => {
      clearTimeout(start);
      request.current?.abort();
    };
    // Search once with the guessed title when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="lrclib-search">
      <div className="lrclib-head">
        <strong>{t('Search LRCLIB')}</strong>
        <button className="button subtle small" aria-label={t('Close')} onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <form
        className="lrclib-form"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          value={song.track}
          placeholder={t('Title')}
          aria-label={t('Title')}
          onChange={(e) => {
            setSong({ ...song, track: e.target.value });
            setError('');
          }}
        />
        <input
          value={song.artist}
          placeholder={t('Artist')}
          aria-label={t('Artist')}
          onChange={(e) => setSong({ ...song, artist: e.target.value })}
        />
        <button className="button light small" type="submit" disabled={busy}>
          <Search size={14} /> {busy ? t('Searching …') : t('Search')}
        </button>
      </form>
      {error && <p className="lrclib-error">{error}</p>}
      {hits && (
        <small>
          {t('Recording {length} · {count} hits', { length: length(recordingLength), count: hits.length })}
        </small>
      )}
      {hits?.length === 0 && <p className="lrclib-empty">{t('No lyrics found. Try a shorter title.')}</p>}
      {hits && hits.length > 0 && (
        <ul className="lrclib-hits">
          {hits.map((hit) => (
            <li key={hit.id}>
              <div className="lrclib-hit">
                <span className="lrclib-title">{hit.trackName}</span>
                <span className="lrclib-meta">
                  {[hit.artistName, hit.albumName, length(hit.duration)].filter(Boolean).join(' · ')}
                </span>
                <span className="lrclib-badges">
                  {hit.difference !== null &&
                    (hit.fits ? (
                      <span className="lrclib-badge fits">{t('Length fits')}</span>
                    ) : (
                      <span className="lrclib-badge off">
                        {hit.difference > 0
                          ? t('{seconds} s longer', { seconds: Math.round(hit.difference) })
                          : t('{seconds} s shorter', { seconds: Math.round(-hit.difference) })}
                      </span>
                    ))}
                  <span className="lrclib-badge">
                    {hit.kind === 'synced'
                      ? t('Synced')
                      : hit.kind === 'plain'
                        ? t('Text only')
                        : hit.kind === 'instrumental'
                          ? t('Instrumental')
                          : t('No text')}
                  </span>
                </span>
              </div>
              <button
                className="button subtle small"
                disabled={hit.kind === 'instrumental' || hit.kind === 'empty'}
                title={
                  hit.fits
                    ? undefined
                    : t('The markers were set for a recording of a different length and will be off.')
                }
                onClick={() => onTake(lyricsOf(hit), hit)}
              >
                {t('Take over')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <small>{t('Needs the internet. Lyrics and markers come from the LRCLIB community.')}</small>
    </div>
  );
}
