import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, FolderX, Plus, Play, Repeat2, MoreHorizontal, PackageOpen } from 'lucide-react';
import type { Session } from './music';
import { projectSize, type RecentProject } from './projects';
import { iosApp, mobileApp } from './platform';
import { locale, t } from './i18n';
import type { JellyfinFetched } from './JellyfinDialog';
import { SetlistPanel } from './SetlistPanel';
import type { WizardOpen } from './ProjectWizard';
import { MasterButton } from './MasterButton';
import { DropZone } from './DropZone';
import { canDropFiles, fitsEnding, type DroppedFile } from './fileDrag';
import { PACK_EXTENSION } from './projectExchange';
import { MEDIA_EXTENSIONS } from './mediaTypes';
import { ExportPanel, ImportPanel, choosePack, discardPack, type ChosenPack } from './ExchangePanels';
import { HomeSyncBar } from './HomeSyncBar';

/**
 * A recording opened in the studio: every recording becomes a project, so it opens the
 * new-project wizard filled in with it.
 */
export type CreateFrom = {
  path?: string;
  /** Set when `path` is a staged copy: the original file name, used as the media name. */
  fileName?: string;
  jellyfin?: JellyfinFetched;
  /** Practice-session key the recording had before projects, to take its loops over. */
  sessionKey?: string;
};

type Props = {
  projects: RecentProject[];
  legacy: Session[];
  busy: string;
  error: string;
  current?: { path: string; name: string };
  onOpen: (path: string) => void;
  /** Opens the new-project wizard. */
  onNewProject: (start: Omit<WizardOpen, 'id'>) => void;
  onDemo: () => void;
  onRefresh: () => void;
  /** The project open in the studio; it cannot be deleted from here. */
  openPath?: string;
  /** Removes projects from the list only. */
  onForget: (paths: string[]) => void;
  /** Deletes a project's files (recycle bin) and removes it from the list. */
  onDelete: (path: string) => void;
};

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}
export function ProjectHome({
  projects,
  legacy,
  busy,
  error,
  current,
  onOpen,
  onNewProject,
  onDemo,
  onRefresh,
  openPath,
  onForget,
  onDelete,
}: Props) {
  /** The project whose menu is open, and the one waiting for confirmation of its deletion. */
  const [menu, setMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ project: RecentProject; size: number | null } | null>(null);
  const missing = projects.filter((item) => item.missing);
  /** The project being exported, and the export file being imported. */
  const [exporting, setExporting] = useState<string | null>(null);
  const [importing, setImporting] = useState<ChosenPack | null>(null);
  /** A phone copies the chosen export file into the app before it can be read. */
  const [copying, setCopying] = useState(false);
  const [localError, setLocalError] = useState('');
  /** Default folder for imported projects. */
  const [parent, setParent] = useState('');
  /** Projects that are synced with the paired PC (tablets and phones). */
  const [linked, setLinked] = useState<string[]>([]);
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
  function askDelete(project: RecentProject) {
    setMenu(null);
    setConfirm({ project, size: null });
    projectSize(project.path)
      .then((size) => setConfirm((open) => (open?.project.path === project.path ? { project, size } : open)))
      .catch(() => {});
  }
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
  /** A dropped file: an export is imported, a project opened, a recording becomes a project. */
  function dropped({ path, name }: DroppedFile) {
    setLocalError('');
    if (fitsEnding(name, [PACK_EXTENSION])) {
      if (importing) discardPack(importing);
      setImporting({ path, name, staged: false });
    } else if (fitsEnding(name, ['loopstudio'])) onOpen(path);
    else onNewProject({ from: { path } });
  }
  async function chooseImport() {
    try {
      const pack = await choosePack(setCopying);
      if (!pack) return;
      if (importing) discardPack(importing);
      setImporting(pack);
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
          <button className="button light" disabled={!!busy || !isTauri()} onClick={() => onNewProject({})}>
            <Plus size={17} /> {t('New project')}
          </button>
          {!mobileApp && (
            <button
              className="button subtle"
              disabled={!!busy || !isTauri()}
              onClick={() => void chooseProject()}
            >
              <FolderOpen size={17} /> {t('Open project')}
            </button>
          )}
          <button
            className="button subtle"
            disabled={!!busy || copying || !isTauri()}
            title={t('Import projects or a setlist that someone exported')}
            onClick={() => void chooseImport()}
          >
            <PackageOpen size={17} /> {t('Import …')}
          </button>
          <MasterButton onError={setLocalError} />
          {current && (
            <button className="button subtle" disabled={!!busy} onClick={() => onNewProject({ current })}>
              {t('Save current session as project')}
            </button>
          )}
          <button className="button subtle" disabled={!!busy} onClick={onDemo}>
            <Play size={15} /> {t('Try the demo')}
          </button>
        </div>
        {canDropFiles && (
          <DropZone
            accept={[...MEDIA_EXTENSIONS, PACK_EXTENSION, 'loopstudio']}
            hint={t('Recording: new project · .lspack: import · .loopstudio: open project')}
            multiple={false}
            disabled={!!busy || copying}
            onPaths={([file]) => dropped(file)}
          />
        )}
        {!isTauri() && (
          <p className="analysis-hint">
            {t('Project folders are saved in the desktop app. You can try the demo here.')}
          </p>
        )}
        {copying && (
          <div className="notice" role="status">
            {t('Copying the file into the app …')}
          </div>
        )}
        {importing && (
          <ImportPanel
            key={importing.path}
            pack={importing}
            parent={parent}
            onDone={onRefresh}
            onClose={() => setImporting(null)}
          />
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
        {mobileApp && (
          <HomeSyncBar busy={!!busy} openPath={openPath} onChanged={onRefresh} onLinked={setLinked} />
        )}
        <SetlistPanel projects={projects} busy={!!busy} onOpen={onOpen} />
        <div className="project-list-heading">
          <h2>{t('Recently used')}</h2>
          <button className="button subtle" disabled={!!busy} onClick={onRefresh}>
            {t('Refresh')}
          </button>
        </div>
        {!!missing.length && (
          <div className="project-missing-bar">
            <span>
              {missing.length === 1
                ? t('1 project whose folder is missing')
                : t('{count} projects whose folder is missing', { count: missing.length })}
            </span>
            <button
              className="button subtle"
              disabled={!!busy}
              onClick={() => onForget(missing.map((item) => item.path))}
            >
              {t('Remove all from the list')}
            </button>
          </div>
        )}
        <div className="project-list">
          {projects.map((item) => (
            <div key={item.path} className={item.missing ? 'project-row missing' : 'project-row'}>
              <div className="project-row-main">
                <button
                  className="project-card"
                  disabled={!!busy || item.missing}
                  onClick={() => onOpen(item.path)}
                  // One line per project; recording, loops and folder show on hover.
                  title={`${item.mediaName} · ${item.loopCount} ${
                    item.loopCount === 1 ? t('loop') : t('loops')
                  }\n${item.path}`}
                >
                  {item.missing ? <FolderX size={22} /> : <FolderOpen size={22} />}
                  <span>
                    <strong>
                      {item.name}
                      {item.missing && <span className="project-tag">{t('Folder missing')}</span>}
                      {!item.missing && linked.includes(item.path) && (
                        <span className="project-tag synced" title={t('Synced with the PC')}>
                          {t('PC')}
                        </span>
                      )}
                    </strong>
                  </span>
                  <time>{new Date(item.updatedAt * 1000).toLocaleDateString(locale())}</time>
                </button>
                {item.missing ? (
                  <button className="button subtle" disabled={!!busy} onClick={() => onForget([item.path])}>
                    {t('Remove')}
                  </button>
                ) : (
                  <button
                    className="button subtle project-more"
                    aria-label={t('More actions')}
                    aria-expanded={menu === item.path}
                    disabled={!!busy}
                    onClick={() => setMenu(menu === item.path ? null : item.path)}
                  >
                    <MoreHorizontal size={18} />
                  </button>
                )}
              </div>
              {menu === item.path && (
                <div className="project-menu">
                  <button
                    className="button subtle"
                    onClick={() => {
                      setMenu(null);
                      onForget([item.path]);
                    }}
                  >
                    {t('Remove from the list')}
                  </button>
                  {(!mobileApp || iosApp) && (
                    <button
                      className="button subtle"
                      onClick={() => {
                        setMenu(null);
                        setExporting(item.path);
                      }}
                    >
                      {t('Export …')}
                    </button>
                  )}
                  {item.path === openPath ? (
                    <small>{t('Open in the studio: to delete it, open another project first.')}</small>
                  ) : (
                    <button className="button subtle danger" onClick={() => askDelete(item)}>
                      {t('Delete project …')}
                    </button>
                  )}
                </div>
              )}
              {exporting === item.path && (
                <ExportPanel
                  paths={[item.path]}
                  setlistName={null}
                  name={item.name}
                  onClose={() => setExporting(null)}
                />
              )}
              {confirm?.project.path === item.path && (
                <div className="project-confirm" role="alertdialog" aria-label={t('Delete project')}>
                  <strong>{t('Delete “{name}”?', { name: item.name })}</strong>
                  <p>
                    {mobileApp
                      ? t(
                          'The recording, tracks and notes of the project ({size}) are deleted for good. Other files in its folder stay.',
                          { size: confirm.size === null ? '…' : formatSize(confirm.size) },
                        )
                      : t(
                          'The recording, tracks and notes of the project ({size}) go to the recycle bin. Other files in its folder stay.',
                          { size: confirm.size === null ? '…' : formatSize(confirm.size) },
                        )}
                  </p>
                  <div>
                    <button className="button subtle" onClick={() => setConfirm(null)}>
                      {t('Cancel')}
                    </button>
                    <button
                      className="button subtle danger"
                      disabled={!!busy}
                      onClick={() => {
                        setConfirm(null);
                        onDelete(item.path);
                      }}
                    >
                      {t('Delete')}
                    </button>
                  </div>
                </div>
              )}
            </div>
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
                onClick={() => onNewProject({ from: { path: session.key } })}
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
    </main>
  );
}
