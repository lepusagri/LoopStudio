import { useState } from 'react';
import { ArrowDown, ArrowUp, PackageOpen, Play, Plus, Trash2, X } from 'lucide-react';
import {
  addSong,
  createSetlist,
  deleteSetlist,
  moveSong,
  removeSong,
  renameSetlist,
  startSetlist,
  useSetlists,
  MAX_SONGS,
} from './setlist';
import type { RecentProject } from './projects';
import { t } from './i18n';
import { iosApp, mobileApp } from './platform';
import { ExportPanel } from './ExchangePanels';
import { ProjectCover } from './ProjectCover';
import type { ProjectLook } from './projectLooks';

type Props = {
  projects: RecentProject[];
  looks: ReadonlyMap<string, ProjectLook>;
  busy: boolean;
  /** The setlist being edited. */
  editing: string | null;
  onEdit: (id: string | null) => void;
  /** Opens a project, like choosing it in the list. */
  onOpen: (path: string) => void;
};

/** Setlists on the projects page: create, fill, order and start them. */
export function SetlistPanel({ projects, looks, busy, editing, onEdit: setEditing, onOpen }: Props) {
  const { setlists, running } = useSetlists();
  const [adding, setAdding] = useState('');
  const [exporting, setExporting] = useState<string | null>(null);

  function start(id: string, index = 0) {
    const path = startSetlist(id, index);
    if (path) onOpen(path);
  }

  return (
    <section className="setlists" aria-label={t('Setlists')}>
      <div className="library-bar">
        <h2>{t('Setlists')}</h2>
        <button onClick={() => setEditing(createSetlist(t('Rehearsal')))} aria-label={t('New setlist')}>
          <Plus size={16} /> {t('New')}
        </button>
      </div>
      {!setlists.length && (
        <p className="setlist-hint">
          {t(
            'A setlist is the order of songs for a rehearsal. “Next song” then opens them one after another.',
          )}
        </p>
      )}
      {!!setlists.length && (
        <div className="setlist-strip">
          {setlists.map((setlist) => {
            const isRunning = running?.id === setlist.id;
            const name = setlist.name || t('Unnamed setlist');
            return (
              <div
                key={setlist.id}
                className={`setlist-card ${isRunning ? 'running' : ''} ${editing === setlist.id ? 'open' : ''}`}
              >
                <button
                  className="setlist-edit"
                  aria-expanded={editing === setlist.id}
                  title={t('Edit')}
                  onClick={() => setEditing(editing === setlist.id ? null : setlist.id)}
                >
                  <span className="setlist-covers">
                    {setlist.songs.slice(0, 3).map((song, index) => (
                      <ProjectCover key={index} look={looks.get(song.path)} />
                    ))}
                    {!setlist.songs.length && <ProjectCover />}
                  </span>
                  <strong>{name}</strong>
                  <small>
                    {isRunning
                      ? t('running, song {index}', { index: running!.index + 1 })
                      : setlist.songs.length === 1
                        ? t('1 song')
                        : t('{count} songs', { count: setlist.songs.length })}
                  </small>
                </button>
                <button
                  className="icon-round setlist-play"
                  disabled={busy || !setlist.songs.length}
                  aria-label={isRunning ? t('Continue {name}', { name }) : t('Start {name}', { name })}
                  onClick={() => start(setlist.id, isRunning ? running!.index : 0)}
                >
                  <Play size={19} fill="currentColor" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {setlists
        .filter((setlist) => setlist.id === editing)
        .map((setlist) => {
          const isRunning = running?.id === setlist.id;
          const missing = projects.filter((p) => !setlist.songs.some((song) => song.path === p.path));
          return (
            <div key={setlist.id} className="setlist-editor">
              <button className="icon-round" aria-label={t('Close')} onClick={() => setEditing(null)}>
                <X size={18} />
              </button>
              <label>
                {t('Name')}
                <input value={setlist.name} onChange={(e) => renameSetlist(setlist.id, e.target.value)} />
              </label>
              <ol className="setlist-songs">
                {setlist.songs.map((song, index) => (
                  <li
                    key={`${song.path}:${index}`}
                    className={isRunning && running!.index === index ? 'current' : ''}
                  >
                    <button
                      className="setlist-song"
                      disabled={busy}
                      title={t('Start the setlist here')}
                      onClick={() => start(setlist.id, index)}
                    >
                      {index + 1} · {song.name}
                    </button>
                    <button
                      className="button subtle small"
                      aria-label={t('Move up')}
                      disabled={index === 0}
                      onClick={() => moveSong(setlist.id, index, index - 1)}
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      className="button subtle small"
                      aria-label={t('Move down')}
                      disabled={index === setlist.songs.length - 1}
                      onClick={() => moveSong(setlist.id, index, index + 1)}
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      className="button subtle small"
                      aria-label={t('Remove from the setlist')}
                      onClick={() => removeSong(setlist.id, index)}
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ol>
              <div className="setlist-add">
                <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label={t('Song')}>
                  <option value="">{t('Choose a project …')}</option>
                  {missing.map((p) => (
                    <option key={p.path} value={p.path}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button
                  className="button subtle small"
                  disabled={!adding || setlist.songs.length >= MAX_SONGS}
                  onClick={() => {
                    const project = projects.find((p) => p.path === adding);
                    if (project) addSong(setlist.id, { path: project.path, name: project.name });
                    setAdding('');
                  }}
                >
                  <Plus size={14} /> {t('Add song')}
                </button>
                {(!mobileApp || iosApp) && (
                  <button
                    className="button subtle small"
                    disabled={!setlist.songs.length}
                    title={t('One file with the setlist and all its projects')}
                    onClick={() => setExporting(setlist.id)}
                  >
                    <PackageOpen size={14} /> {t('Export setlist …')}
                  </button>
                )}
                <button
                  className="button subtle small danger"
                  onClick={() => {
                    if (
                      window.confirm(
                        t('Delete the setlist “{name}”? The projects stay.', { name: setlist.name }),
                      )
                    ) {
                      deleteSetlist(setlist.id);
                      setEditing(null);
                    }
                  }}
                >
                  <Trash2 size={14} /> {t('Delete setlist')}
                </button>
              </div>
              {exporting === setlist.id && (
                <ExportPanel
                  paths={setlist.songs.map((song) => song.path)}
                  setlistName={setlist.name || t('Unnamed setlist')}
                  name={setlist.name || t('Unnamed setlist')}
                  onClose={() => setExporting(null)}
                />
              )}
            </div>
          );
        })}
    </section>
  );
}
