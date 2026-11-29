import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, Plus, Play, Repeat2, FileAudio, Server } from 'lucide-react';
import type { Session } from './music';
import type { NewProject, RecentProject } from './projects';
import { androidPreview } from './platform';
import { locale, t } from './i18n';
import { JellyfinDialog, type JellyfinFetched } from './JellyfinDialog';
import { mediaFileName } from './projects';
import { SetlistPanel } from './SetlistPanel';

type Props = {
  projects: RecentProject[];
  legacy: Session[];
  busy: string;
  error: string;
  current?: { path: string; name: string };
  createCurrent: number;
  onOpen: (path: string) => void;
  onCreate: (input: NewProject) => void;
  onDemo: () => void;
  onRefresh: () => void;
};
export function ProjectHome({
  projects,
  legacy,
  busy,
  error,
  current,
  createCurrent,
  onOpen,
  onCreate,
  onDemo,
  onRefresh,
}: Props) {
  const [form, setForm] = useState(false),
    [name, setName] = useState('');
  const [source, setSource] = useState(''),
    [parent, setParent] = useState('');
  const [inheritCurrent, setInheritCurrent] = useState(false),
    [localError, setLocalError] = useState('');
  /** Recording picked from Jellyfin: already fetched to the local cache, copied into the project on create. */
  const [jellyfin, setJellyfin] = useState<JellyfinFetched | null>(null),
    [jellyfinOpen, setJellyfinOpen] = useState(false);
  const jellyfinAvailable = isTauri();
  /** Android: a recording chosen in the system picker, copied into app storage (file name for the project). */
  const [localFile, setLocalFile] = useState<string | null>(null),
    [staging, setStaging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  async function stageAndroidFile(file: File) {
    setLocalError('');
    if (file.size > 512 * 1024 * 1024) {
      setLocalError(t('On Android, recordings up to 512 MB can be used for projects.'));
      return;
    }
    setStaging(true);
    try {
      const path = await invoke<string>('stage_media', await file.arrayBuffer());
      const fileName = file.name.replace(/\.[^.]+$/, '');
      setSource(path);
      setLocalFile(mediaFileName(file.name, file.name));
      setJellyfin(null);
      setInheritCurrent(false);
      setName((old) => (!old || old === autoName ? fileName : old));
      setAutoName(fileName);
    } catch (e) {
      setLocalError(String(e));
    } finally {
      setStaging(false);
    }
  }
  function pickJellyfin(media: JellyfinFetched) {
    setJellyfinOpen(false);
    setJellyfin(media);
    setLocalFile(null);
    setSource(media.path);
    setInheritCurrent(false);
    setLocalError('');
    // A new pick replaces a name taken from the previous recording, never one typed by hand.
    setName((old) => (!old || old === autoName ? media.name : old));
    setAutoName(media.name);
  }
  const [autoName, setAutoName] = useState('');
  useEffect(() => {
    let active = true;
    if (isTauri())
      void invoke<string>('default_project_dir')
        .then((path) => {
          if (active) setParent(path);
        })
        .catch((e) => {
          if (active) setLocalError(String(e));
        });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (createCurrent && current) {
      setForm(true);
      setInheritCurrent(true);
      setJellyfin(null);
      setLocalFile(null);
      setSource(current.path);
      setName(current.name.replace(/\.[^.]+$/, ''));
    }
  }, [createCurrent]);
  async function chooseProject() {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: t('LoopStudio project'), extensions: ['loopstudio'] }],
      });
      if (typeof path === 'string') onOpen(path);
    } catch (e) {
      setLocalError(String(e));
    }
  }
  async function chooseSource() {
    if (androidPreview) {
      fileInput.current?.click();
      return;
    }
    try {
      const path = await open({
        multiple: false,
        filters: [
          {
            name: 'Audio / Video',
            extensions: [
              'mp3',
              'wav',
              'flac',
              'ogg',
              'm4a',
              'aac',
              'opus',
              'mp4',
              'mkv',
              'webm',
              'mov',
              'm4v',
            ],
          },
        ],
      });
      if (typeof path === 'string') {
        const fileName = path
          .split(/[\\/]/)
          .pop()!
          .replace(/\.[^.]+$/, '');
        setSource(path);
        setJellyfin(null);
        setLocalFile(null);
        setInheritCurrent(false);
        if (!name || name === autoName) setName(fileName);
        setAutoName(fileName);
      }
    } catch (e) {
      setLocalError(String(e));
    }
  }
  async function chooseParent() {
    try {
      const path = await open({ multiple: false, directory: true, defaultPath: parent || undefined });
      if (typeof path === 'string') setParent(path);
    } catch (e) {
      setLocalError(String(e));
    }
  }
  const old = legacy.filter((s) => /^[a-z]:[\\/]/i.test(s.key) && s.loops.length > 0);
  return (
    <main className="project-home">
      <header className="topbar">
        <div className="breadcrumb">
          {t('Workspace')} <span>/</span>
          <strong>{t('Projects')}</strong>
        </div>
        <span className="privacy">{t('YOUR MUSIC · YOUR PRACTICE SESSIONS')}</span>
      </header>
      <div className="workspace">
        <section className="heading">
          <div>
            <div className="eyebrow">{t('PICK UP WHERE YOU LEFT OFF')}</div>
            <h1>{t('Your practice projects.')}</h1>
            <p>{t('One recording, all loops and your notes – together in one place.')}</p>
          </div>
        </section>
        <div className="project-actions">
          <button
            className="button light"
            disabled={!!busy || !isTauri()}
            onClick={() => {
              setForm(true);
              setInheritCurrent(false);
              setJellyfin(null);
              setLocalFile(null);
              setSource('');
              setName('');
              setAutoName('');
              setLocalError('');
            }}
          >
            <Plus size={17} /> {t('New project')}
          </button>
          {!androidPreview && (
            <button
              className="button subtle"
              disabled={!!busy || !isTauri()}
              onClick={() => void chooseProject()}
            >
              <FolderOpen size={17} /> {t('Open project')}
            </button>
          )}
          {current && (
            <button
              className="button subtle"
              disabled={!!busy}
              onClick={() => {
                setForm(true);
                setJellyfin(null);
                setLocalFile(null);
                setSource(current.path);
                setName(current.name.replace(/\.[^.]+$/, ''));
                setInheritCurrent(true);
              }}
            >
              {t('Save current session as project')}
            </button>
          )}
          <button className="button subtle" disabled={!!busy} onClick={onDemo}>
            <Play size={15} /> {t('Try the demo')}
          </button>
        </div>
        {!isTauri() && (
          <p className="analysis-hint">
            {t('Project folders are saved in the desktop app. You can try the demo here.')}
          </p>
        )}
        {form && (
          <section className="instrument-card project-create" aria-label={t('Create project')}>
            <h2>
              {inheritCurrent ? t('Take over the current practice session') : t('New practice project')}
            </h2>
            <p className="analysis-hint">
              {t(
                'A project folder is created in the target folder and the recording is copied into it. Existing loops of this recording are taken over.',
              )}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onCreate(
                  jellyfin && !inheritCurrent
                    ? {
                        name,
                        source: jellyfin.path,
                        parent,
                        inheritCurrent: false,
                        mediaName: mediaFileName(jellyfin.name, jellyfin.path),
                        sessionKey: jellyfin.key,
                      }
                    : localFile && !inheritCurrent
                      ? { name, source, parent, inheritCurrent: false, mediaName: localFile }
                      : { name, source, parent, inheritCurrent },
                );
              }}
            >
              <label>
                {t('Project name')}
                <input
                  required
                  maxLength={80}
                  value={name}
                  disabled={!!busy}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label>
                {t('Audio / video file')}
                <div className="project-path-control">
                  {jellyfin && !inheritCurrent ? (
                    <span className="project-source-jellyfin" title={jellyfin.name}>
                      <Server size={15} />
                      <span>
                        <strong>{jellyfin.name}</strong>
                        <small>{t('From Jellyfin · copied into the project')}</small>
                      </span>
                    </span>
                  ) : localFile && !inheritCurrent ? (
                    <span className="project-source-jellyfin" title={localFile}>
                      <FileAudio size={15} />
                      <span>
                        <strong>{localFile}</strong>
                        <small>{t('Copied into the project')}</small>
                      </span>
                    </span>
                  ) : androidPreview && !inheritCurrent ? (
                    <span className="analysis-hint">{t('No recording chosen yet')}</span>
                  ) : (
                    <input
                      required
                      value={source}
                      disabled={!!busy || inheritCurrent}
                      onChange={(e) => setSource(e.target.value)}
                    />
                  )}
                  <button
                    type="button"
                    className="button subtle"
                    disabled={!!busy || inheritCurrent || staging || !isTauri()}
                    onClick={() => void chooseSource()}
                  >
                    {staging ? t('Preparing the recording …') : t('Choose recording')}
                  </button>
                  {jellyfinAvailable && (
                    <button
                      type="button"
                      className="button subtle"
                      disabled={!!busy || inheritCurrent}
                      title={t('Choose a video or song from your Jellyfin server')}
                      onClick={() => setJellyfinOpen(true)}
                    >
                      <Server size={15} /> {t('From Jellyfin')}
                    </button>
                  )}
                </div>
              </label>
              {androidPreview ? (
                <p className="analysis-hint">{t('Projects are kept in the app storage on this device.')}</p>
              ) : (
                <label>
                  {t('Parent folder')}
                  <div className="project-path-control">
                    <input
                      required
                      value={parent}
                      disabled={!!busy}
                      onChange={(e) => setParent(e.target.value)}
                    />
                    <button
                      type="button"
                      className="button subtle"
                      disabled={!!busy || !isTauri()}
                      onClick={() => void chooseParent()}
                    >
                      {t('Choose folder')}
                    </button>
                  </div>
                </label>
              )}
              <div className="project-actions">
                <button
                  className="button light"
                  disabled={!!busy || !name.trim() || !source || !parent || !isTauri()}
                >
                  {t('Create project')}
                </button>
                <button
                  type="button"
                  className="button subtle"
                  disabled={!!busy}
                  onClick={() => setForm(false)}
                >
                  {t('Cancel')}
                </button>
              </div>
            </form>
          </section>
        )}
        {busy && (
          <div className="notice" role="status">
            {busy}
          </div>
        )}
        {(error || localError) && (
          <p className="analysis-error" role="alert">
            {error || localError}
          </p>
        )}
        <SetlistPanel projects={projects} busy={!!busy} onOpen={onOpen} />
        <div className="project-list-heading">
          <h2>{t('Recently used')}</h2>
          <button className="button subtle" disabled={!!busy} onClick={onRefresh}>
            {t('Refresh')}
          </button>
        </div>
        <div className="project-list">
          {projects.map((item) => (
            <button
              key={item.path}
              className="project-card"
              disabled={!!busy}
              onClick={() => onOpen(item.path)}
            >
              <FolderOpen size={24} />
              <span>
                <strong>{item.name}</strong>
                <small>
                  <FileAudio size={13} /> {item.mediaName} · {item.loopCount}{' '}
                  {item.loopCount === 1 ? t('loop') : t('loops')}
                </small>
                <small className="project-path">{item.path}</small>
              </span>
              <time>{new Date(item.updatedAt * 1000).toLocaleDateString(locale())}</time>
            </button>
          ))}
          {!projects.length && (
            <div className="project-empty">
              <FolderOpen size={32} />
              <h3>{t('Room for your next practice.')}</h3>
              <p>
                {t(
                  'Create a project from a recording on this computer or from Jellyfin, or open an existing project file.',
                )}
              </p>
            </div>
          )}
        </div>
        {!!old.length && (
          <section className="project-legacy">
            <h2>{t('Take over earlier practice sessions')}</h2>
            <p className="analysis-hint">
              {t('Your earlier loops are kept. Choose a recording to create a complete project from it.')}
            </p>
            {old.map((session) => (
              <button
                key={session.key}
                className="project-card"
                disabled={!!busy}
                onClick={() => {
                  setForm(true);
                  setInheritCurrent(false);
                  setJellyfin(null);
                  setLocalFile(null);
                  setSource(session.key);
                  setName(
                    session.key
                      .split(/[\\/]/)
                      .pop()!
                      .replace(/\.[^.]+$/, ''),
                  );
                }}
              >
                <Repeat2 size={20} />
                <span>
                  <strong>{session.key.split(/[\\/]/).pop()}</strong>
                  <small>
                    {session.loops.length} {t('loops')} · {session.key}
                  </small>
                </span>
                <span>{t('Turn into project')}</span>
              </button>
            ))}
          </section>
        )}
        <p className="analysis-hint project-footnote">
          {t(
            'A project contains a .loopstudio file and its media and notes folders. To move or back it up, take the whole project folder. Changes in the practice room are saved automatically.',
          )}
        </p>
      </div>
      {androidPreview && (
        <input
          ref={fileInput}
          type="file"
          accept="audio/*,video/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void stageAndroidFile(file);
            event.target.value = '';
          }}
        />
      )}
      {jellyfinOpen && (
        <JellyfinDialog
          title={t('Recording from Jellyfin')}
          onOpen={pickJellyfin}
          onClose={() => setJellyfinOpen(false)}
        />
      )}
    </main>
  );
}
