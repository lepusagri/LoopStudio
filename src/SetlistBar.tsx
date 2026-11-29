import { SkipBack, SkipForward, X } from 'lucide-react';
import { runningSetlist, stepSetlist, stopSetlist, useSetlists } from './setlist';
import { useBandSession } from './bandSession';
import { t } from './i18n';

/**
 * The running setlist above the player: position, song after this one and the buttons to move on.
 * A device following a master shows the master's setlist and how much of it is loaded, without
 * buttons. The master also sees how many devices have every song.
 */
export function SetlistBar({ onOpen, busy }: { onOpen: (path: string) => void; busy: boolean }) {
  const setlists = useSetlists();
  const band = useBandSession();

  if (band.role === 'slave') {
    const list = band.setlist;
    if (!list) return null;
    const index = list.songs.findIndex((song) => song.key === band.follow?.key);
    const next = index >= 0 ? list.songs[index + 1] : null;
    const missing = list.songs.length - list.ready.length;
    return (
      <div className="setlist-bar">
        <span className="setlist-bar-label">{list.name || t('Setlist')}</span>
        <span className="setlist-bar-song">
          {index >= 0 ? (
            <>
              <strong>
                {index + 1}/{list.songs.length} · {list.songs[index].name}
              </strong>
              {next && <small> · {t('next: {name}', { name: next.name })}</small>}
            </>
          ) : (
            t('{count} songs', { count: list.songs.length })
          )}
        </span>
        <span className={`setlist-badge${missing ? ' loading' : ''}`}>
          {missing
            ? t('{ready}/{count} loaded', { ready: list.ready.length, count: list.songs.length })
            : t('all loaded')}
        </span>
      </div>
    );
  }

  const running = runningSetlist(setlists);
  if (!running) return null;
  const { setlist, index } = running;
  const next = setlist.songs[index + 1];
  const devices =
    band.role === 'master' ? (band.host?.peers.filter((p) => p.address !== '127.0.0.1') ?? []) : [];
  const complete = devices.filter(
    (p) => p.setlistTotal === setlist.songs.length && p.setlistReady === p.setlistTotal,
  );
  const move = (direction: 1 | -1) => {
    const path = stepSetlist(direction);
    if (path) onOpen(path);
  };
  return (
    <div className="setlist-bar">
      <span className="setlist-bar-label">{setlist.name || t('Setlist')}</span>
      <span className="setlist-bar-song">
        <strong>
          {index + 1}/{setlist.songs.length} · {setlist.songs[index].name}
        </strong>
        {next && <small> · {t('next: {name}', { name: next.name })}</small>}
      </span>
      {devices.length > 0 && (
        <span className={`setlist-badge${complete.length < devices.length ? ' loading' : ''}`}>
          {t('{ready} of {count} devices ready', { ready: complete.length, count: devices.length })}
        </span>
      )}
      <button
        className="button subtle small"
        disabled={busy || index === 0}
        onClick={() => move(-1)}
        aria-label={t('Previous song')}
      >
        <SkipBack size={14} />
      </button>
      <button className="button light small" disabled={busy || !next} onClick={() => move(1)}>
        <SkipForward size={14} /> {t('Next song')}
      </button>
      <button className="button subtle small" onClick={stopSetlist} aria-label={t('End the setlist')}>
        <X size={14} />
      </button>
    </div>
  );
}
