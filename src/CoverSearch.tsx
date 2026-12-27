import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Sheet } from './ActionMenu';
import { coverPicture, searchCovers, songToSearch, type CoverHit } from './coverLookup';
import type { RecentProject } from './projects';
import { setProjectCover } from './projectLooks';
import { t } from './i18n';

/** Pictures fetched at the same time, to go easy on the archive. */
const AT_ONCE = 4;

type Props = { project: RecentProject; onClose: () => void };

/** Covers from the internet for one project: search, then tap the right one. */
export function CoverSearch({ project, onClose }: Props) {
  const [song, setSong] = useState(() => songToSearch(project.name, project.mediaName));
  const [hits, setHits] = useState<CoverHit[] | null>(null);
  /** Addresses of the covers by hit; null for a hit without one, missing while it loads. */
  const [pictures, setPictures] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [taking, setTaking] = useState('');
  const [error, setError] = useState('');
  /** Counts the searches, so a late answer to an earlier one is dropped. */
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );

  async function search() {
    if (!song.title.trim()) {
      setError(t('Enter a title.'));
      return;
    }
    const mine = ++run.current;
    setBusy(true);
    setError('');
    setHits(null);
    setPictures({});
    try {
      const found = await searchCovers(song.title, song.artist);
      if (run.current !== mine) return;
      setHits(found);
      setBusy(false);
      const waiting = [...found];
      let failed = '';
      let loaded = 0;
      const worker = async () => {
        for (let hit = waiting.shift(); hit && run.current === mine; hit = waiting.shift()) {
          const { id } = hit;
          const picture = await coverPicture(id, false).catch((e) => {
            failed = String(e);
            return null;
          });
          if (run.current !== mine) return;
          if (picture) loaded++;
          setPictures((all) => ({ ...all, [id]: picture }));
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      // Without this a lost connection would look like an album without a cover.
      if (run.current === mine && failed && !loaded) setError(failed);
    } catch (e) {
      if (run.current !== mine) return;
      setBusy(false);
      setError(String(e));
    }
  }

  async function take(hit: CoverHit) {
    setTaking(hit.id);
    setError('');
    try {
      // The small one is better than none when the archive has no larger one.
      const picture = (await coverPicture(hit.id, true)) ?? pictures[hit.id];
      if (picture) await setProjectCover(project.path, picture);
      onClose();
    } catch (e) {
      setTaking('');
      setError(t('The picture could not be changed: {reason}', { reason: String(e) }));
    }
  }

  const shown = hits?.filter((hit) => pictures[hit.id] !== null) ?? [];
  return (
    <Sheet title={t('Cover search')} onClose={onClose}>
      <div className="cover-search">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <input
            value={song.title}
            placeholder={t('Title')}
            aria-label={t('Title')}
            onChange={(event) => setSong({ ...song, title: event.target.value })}
          />
          <input
            value={song.artist}
            placeholder={t('Artist')}
            aria-label={t('Artist')}
            onChange={(event) => setSong({ ...song, artist: event.target.value })}
          />
          <button className="button light" type="submit" disabled={busy || !!taking}>
            <Search size={17} /> {t('Search')}
          </button>
        </form>
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        {busy && <p role="status">{t('Searching …')}</p>}
        {!!shown.length && (
          <>
            <p>{t('Tap the right cover.')}</p>
            <div className="cover-hits">
              {shown.map((hit) => {
                const picture = pictures[hit.id];
                return (
                  <button
                    key={hit.id}
                    className={taking === hit.id ? 'taking' : undefined}
                    disabled={!picture || !!taking}
                    onClick={() => void take(hit)}
                  >
                    {picture ? <img src={picture} alt="" /> : <span className="cover-blank" />}
                    <strong>{hit.title}</strong>
                    <small>{[hit.artist, hit.year].filter(Boolean).join(', ')}</small>
                  </button>
                );
              })}
            </div>
          </>
        )}
        {hits && !shown.length && !error && (
          <p>{t('No cover found. Try a shorter title or check the artist.')}</p>
        )}
        <p className="cover-credit">
          {t('Title and artist are only sent to MusicBrainz when you search. Pictures: Cover Art Archive.')}
        </p>
      </div>
    </Sheet>
  );
}
