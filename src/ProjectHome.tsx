import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArrowDownToLine,
  ChevronRight,
  FileAudio,
  FolderOpen,
  FolderX,
  Globe,
  Image,
  ImageOff,
  ListMusic,
  ListX,
  Lock,
  LockOpen,
  Monitor,
  MoreHorizontal,
  Play,
  Plus,
  Repeat2,
  Save,
  Search,
  Server,
  Share,
  Replace,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { Session } from './music';
import { projectSize, type RecentProject } from './projects';
import { mobileApp } from './platform';
import { ReplaceRecording, type NewRecording } from './ReplaceRecording';
import { t } from './i18n';
import type { JellyfinFetched } from './JellyfinDialog';
import { SetlistPanel } from './SetlistPanel';
import type { WizardOpen } from './ProjectWizard';
import { DropZone } from './DropZone';
import { canDropFiles, fitsEnding, type DroppedFile } from './fileDrag';
import { PACK_EXTENSION } from './projectExchange';
import { MEDIA_EXTENSIONS } from './mediaTypes';
import { ExportPanel, ImportPanel, choosePack, discardPack, type ChosenPack } from './ExchangePanels';
import { HomeSyncBar } from './HomeSyncBar';
import { ActionMenu, type Action } from './ActionMenu';
import { CoverSearch } from './CoverSearch';
import { Outline, ProjectCover } from './ProjectCover';
import { setProjectCover, useProjectLooks, type ProjectLook } from './projectLooks';
import { lastUsed, readSort, saveSort, shownProjects, type ProjectSort } from './projectList';
import { createSetlist } from './setlist';
import { useMedia } from './useMedia';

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
  /** Opens the page to pair this device with the PC. */
  onHomeService: () => void;
  onRefresh: () => void;
  /** The project open in the studio; it cannot be deleted from here. */
  openPath?: string;
  /** Removes projects from the list only. */
  onForget: (paths: string[]) => void;
  /** Deletes a project's files (recycle bin) and removes it from the list. */
  onDelete: (path: string) => void;
  /** Gives a project another recording, or brings the replaced one back (`null`). */
  onReplace: (path: string, recording: NewRecording | null) => void;
  /** Locks a project against changes, or unlocks it. */
  onLock: (path: string, locked: boolean) => void;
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
  onHomeService,
  onRefresh,
  openPath,
  onForget,
  onDelete,
  onReplace,
  onLock,
}: Props) {
  /** The project whose menu is open ('+' for the one that adds things), and the one waiting for confirmation of its deletion. */
  const [menu, setMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ project: RecentProject; size: number | null } | null>(null);
  const missing = projects.filter((item) => item.missing);
  const [sort, setSort] = useState<ProjectSort>(readSort);
  /** The search text; null while the search is closed. */
  const [query, setQuery] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const wide = useMedia('(min-width: 760px)');
  const present = useMemo(() => projects.filter((item) => !item.missing), [projects]);
  const looks = useProjectLooks(
    present.map((item) => item.path),
    projects,
  );
  const shown = shownProjects(projects, query ?? '', sort);
  const latest = query === null ? present[0] : undefined;
  /** The project a picture is being chosen for. */
  const pictureFor = useRef<string | null>(null);
  const pictureInput = useRef<HTMLInputElement>(null);
  /** The project a cover is being searched for on the internet. */
  const [coverFor, setCoverFor] = useState<RecentProject | null>(null);
  /** The project that is getting another recording. */
  const [replaceIn, setReplaceIn] = useState<RecentProject | null>(null);
  // Back in the app: projects may have been added to the folder in the meantime.
  const refresh = useRef(onRefresh);
  useEffect(() => {
    refresh.current = onRefresh;
  });
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') refresh.current();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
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
  async function changePicture(path: string, file: File | null) {
    setLocalError('');
    try {
      await setProjectCover(path, file);
    } catch (e) {
      setLocalError(t('The picture could not be changed: {reason}', { reason: String(e) }));
    }
  }
  const blocked = !!busy || !isTauri();
  const fromRecording: Action = {
    icon: <FileAudio />,
    label: mobileApp ? t('Recording from this device') : t('Recording from this computer'),
    hint: t('Audio or video'),
    disabled: blocked,
    onClick: () => onNewProject({}),
  };
  const fromJellyfin: Action = {
    icon: <Server />,
    label: t('From Jellyfin'),
    hint: t('From your media server'),
    disabled: blocked,
    onClick: () => onNewProject({ jellyfin: true }),
  };
  const fromPack: Action = {
    icon: <ArrowDownToLine />,
    label: t('Import'),
    hint: t('A project or setlist someone sent you'),
    disabled: blocked || copying,
    onClick: () => void chooseImport(),
  };
  const fromFolder: Action = {
    icon: <FolderOpen />,
    label: t('Open project'),
    hint: t('From another folder'),
    disabled: blocked,
    onClick: () => void chooseProject(),
  };
  const fromPc: Action = {
    icon: <Monitor />,
    label: t('Fetch from the PC'),
    hint: t('Projects that are already there'),
    onClick: onHomeService,
  };
  const addActions: Action[] = [
    {
      icon: <FileAudio />,
      label: t('New project'),
      hint: t('From a recording or Jellyfin'),
      disabled: blocked,
      onClick: () => onNewProject({}),
    },
    ...(current
      ? [
          {
            icon: <Save />,
            label: t('Save current session as project'),
            hint: current.name,
            disabled: !!busy,
            onClick: () => onNewProject({ current }),
          },
        ]
      : []),
    {
      icon: <ListMusic />,
      label: t('New setlist'),
      hint: t('The order for a rehearsal or a gig'),
      onClick: () => setEditing(createSetlist(t('Rehearsal'))),
    },
    ...(mobileApp ? [] : [fromFolder]),
    fromPack,
  ];
  function projectActions(item: RecentProject): Action[] {
    const own = looks.get(item.path)?.own;
    const locked = !!item.locked;
    const hint = (text: string) => (locked ? t('Locked') : text);
    return [
      locked
        ? {
            icon: <LockOpen />,
            label: t('Unlock'),
            hint: t('Allow preparing again'),
            onClick: () => onLock(item.path, false),
          }
        : {
            icon: <Lock />,
            label: t('Lock'),
            hint: t('Only practise, change nothing'),
            onClick: () => onLock(item.path, true),
          },
      {
        icon: <Replace />,
        label: t('Replace recording'),
        hint: hint(item.mediaName),
        disabled: locked,
        onClick: () => setReplaceIn(item),
      },
      ...(item.previousMedia
        ? [
            {
              icon: <Undo2 />,
              label: t('Bring back the previous recording'),
              hint: hint(item.previousMedia),
              disabled: locked,
              onClick: () => onReplace(item.path, null),
            },
          ]
        : []),
      {
        icon: <Image />,
        label: t('Choose picture'),
        hint: hint(t('A photo or image of your own')),
        disabled: locked,
        onClick: () => {
          pictureFor.current = item.path;
          pictureInput.current?.click();
        },
      },
      {
        icon: <Globe />,
        label: t('Search the internet for a cover'),
        hint: hint(t('Among albums and singles')),
        disabled: locked,
        onClick: () => setCoverFor(item),
      },
      ...(own
        ? [
            {
              icon: <ImageOff />,
              label: t('Remove chosen picture'),
              hint: locked ? t('Locked') : undefined,
              disabled: locked,
              onClick: () => void changePicture(item.path, null),
            },
          ]
        : []),
      {
        icon: <Share />,
        label: t('Export'),
        hint: t('As one file to pass on'),
        onClick: () => setExporting(item.path),
      },
      ...(item.elsewhere
        ? [
            {
              icon: <ListX />,
              label: t('Remove from the list'),
              hint: t('The files stay'),
              onClick: () => onForget([item.path]),
            },
          ]
        : []),
      ...(item.path === openPath
        ? []
        : [
            {
              icon: <Trash2 />,
              label: t('Delete project'),
              hint: hint(t('Recording, tracks and notes')),
              disabled: locked,
              danger: true,
              onClick: () => askDelete(item),
            },
          ]),
    ];
  }
  const old = legacy.filter((s) => /^[a-z]:[\\/]/i.test(s.key) && s.loops.length > 0);
  return (
    <main className={`project-home library ${query !== null ? 'searching' : ''}`}>
      <div className="workspace">
        <header className="library-head">
          <h1>{t('Projects')}</h1>
          {!!projects.length && (
            <>
              <button
                className="icon-round"
                aria-label={t('Search projects')}
                aria-expanded={query !== null}
                onClick={() => setQuery(query === null ? '' : null)}
              >
                <Search size={21} />
              </button>
              <span className="library-menu">
                <button
                  className="icon-round add"
                  aria-label={t('Add')}
                  title={t('Add')}
                  aria-expanded={menu === '+'}
                  onClick={() => setMenu(menu === '+' ? null : '+')}
                >
                  <Plus size={24} />
                </button>
                {menu === '+' && (
                  <ActionMenu title={t('Add')} actions={addActions} onClose={() => setMenu(null)} />
                )}
              </span>
            </>
          )}
        </header>
        {mobileApp && (
          <HomeSyncBar busy={!!busy} openPath={openPath} onChanged={onRefresh} onLinked={setLinked} />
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
        {query !== null && (
          <label className="library-search">
            <Search size={18} aria-hidden="true" />
            <input
              autoFocus
              type="search"
              enterKeyHint="search"
              placeholder={t('Search projects')}
              aria-label={t('Search projects')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery(null);
              }}
            />
            <button className="icon-round" aria-label={t('Close')} onClick={() => setQuery(null)}>
              <X size={18} />
            </button>
          </label>
        )}
        {latest && (
          <Latest
            project={latest}
            look={looks.get(latest.path)}
            bars={wide ? 150 : 62}
            disabled={!!busy}
            onOpen={() => onOpen(latest.path)}
          />
        )}
        {query === null && !!projects.length && (
          <SetlistPanel
            projects={projects}
            looks={looks}
            busy={!!busy}
            editing={editing}
            onEdit={setEditing}
            onOpen={onOpen}
          />
        )}
        {projects.length ? (
          <section className="library-all">
            <div className="library-bar">
              <h2>{t('All projects')}</h2>
              <select
                aria-label={t('Order')}
                value={sort}
                onChange={(event) => {
                  const next = event.target.value as ProjectSort;
                  setSort(next);
                  saveSort(next);
                }}
              >
                <option value="used">{t('Last practised')}</option>
                <option value="name">{t('By name')}</option>
              </select>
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
            <ul className="library-list">
              {shown.map((item) => {
                const look = looks.get(item.path);
                const more = exporting === item.path || confirm?.project.path === item.path;
                return (
                  <li key={item.path} className={`${item.missing ? 'missing' : ''} ${more ? 'more' : ''}`}>
                    <div className="library-row">
                      <button
                        className="library-open"
                        disabled={!!busy || item.missing}
                        // The recording and the folder show on hover.
                        title={`${item.mediaName}\n${item.path}`}
                        onClick={() => onOpen(item.path)}
                      >
                        {item.missing ? (
                          <span className="cover">
                            <FolderX />
                          </span>
                        ) : (
                          <ProjectCover look={look} />
                        )}
                        <span className="library-text">
                          <strong>
                            {item.name}
                            {item.locked && (
                              <Lock className="lock-mark" size={14} role="img" aria-label={t('Locked')} />
                            )}
                          </strong>
                          <small>
                            {item.missing
                              ? t('Folder missing')
                              : `${loopText(item.loopCount)}, ${lastUsed(item.updatedAt)}`}
                            {!item.missing && linked.includes(item.path) && (
                              <Monitor size={13} role="img" aria-label={t('Synced with the PC')} />
                            )}
                          </small>
                        </span>
                      </button>
                      {item.missing ? (
                        <button
                          className="button subtle"
                          disabled={!!busy}
                          onClick={() => onForget([item.path])}
                        >
                          {t('Remove')}
                        </button>
                      ) : (
                        <span className="library-menu">
                          <button
                            className="icon-round"
                            aria-label={t('More about {name}', { name: item.name })}
                            aria-expanded={menu === item.path}
                            disabled={!!busy}
                            onClick={() => setMenu(menu === item.path ? null : item.path)}
                          >
                            <MoreHorizontal size={20} />
                          </button>
                          {menu === item.path && (
                            <ActionMenu
                              title={item.name}
                              actions={projectActions(item)}
                              note={
                                item.path === openPath
                                  ? t('Open in the studio: to delete it, open another project first.')
                                  : undefined
                              }
                              onClose={() => setMenu(null)}
                            />
                          )}
                        </span>
                      )}
                    </div>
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
                  </li>
                );
              })}
            </ul>
            {!shown.length && <p className="library-none">{t('No project matches this search.')}</p>}
          </section>
        ) : (
          !busy && (
            <section className="library-start">
              <h2>{t('Which song do you want to practise?')}</h2>
              <p>{t('Take a recording, and LoopStudio makes a project of it.')}</p>
              <div>
                {[fromRecording, fromJellyfin, mobileApp ? fromPc : fromFolder, fromPack].map(
                  (action, index) => (
                    <button
                      key={action.label}
                      className={index ? undefined : 'first'}
                      disabled={action.disabled}
                      onClick={action.onClick}
                    >
                      {action.icon}
                      <span>
                        <strong>{action.label}</strong>
                        <small>{action.hint}</small>
                      </span>
                      <ChevronRight size={18} aria-hidden="true" />
                    </button>
                  ),
                )}
              </div>
            </section>
          )
        )}
        {canDropFiles && (
          <DropZone
            accept={[...MEDIA_EXTENSIONS, PACK_EXTENSION, 'loopstudio']}
            hint={t('Recording: new project · .lspack: import · .loopstudio: open project')}
            multiple={false}
            disabled={!!busy || copying}
            onPaths={([file]) => dropped(file)}
          />
        )}
        {!isTauri() && <p className="analysis-hint">{t('Project folders are saved in the desktop app.')}</p>}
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
        {replaceIn && (
          <ReplaceRecording
            key={replaceIn.path}
            project={replaceIn}
            onReplace={(recording) => {
              setReplaceIn(null);
              onReplace(replaceIn.path, recording);
            }}
            onClose={() => setReplaceIn(null)}
          />
        )}
        {coverFor && <CoverSearch key={coverFor.path} project={coverFor} onClose={() => setCoverFor(null)} />}
        <input
          ref={pictureInput}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            const path = pictureFor.current;
            if (file && path) void changePicture(path, file);
            event.target.value = '';
          }}
        />
      </div>
    </main>
  );
}

const loopText = (count: number) => `${count} ${count === 1 ? t('loop') : t('loops')}`;

/** The project practised last, large: one tap goes on where it was left. */
function Latest(props: {
  project: RecentProject;
  look?: ProjectLook;
  bars: number;
  disabled: boolean;
  onOpen: () => void;
}) {
  const { project, look } = props;
  const parts = [look?.passage?.name || loopText(project.loopCount)];
  if (look && Math.round(look.speed * 100) !== 100)
    parts.push(t('{percent} % tempo', { percent: Math.round(look.speed * 100) }));
  else parts.push(lastUsed(project.updatedAt));
  return (
    <button
      className="library-latest"
      aria-label={t('Go on practising {name}', { name: project.name })}
      disabled={props.disabled}
      onClick={props.onOpen}
    >
      <ProjectCover look={look} />
      <span className="library-text">
        <strong>
          {project.name}
          {project.locked && <Lock className="lock-mark" size={14} role="img" aria-label={t('Locked')} />}
        </strong>
        <small>{parts.join(', ')}</small>
      </span>
      <span className="library-play" aria-hidden="true">
        <Play size={23} fill="currentColor" />
      </span>
      <span className="library-outline">{look && <Outline look={look} count={props.bars} />}</span>
    </button>
  );
}
