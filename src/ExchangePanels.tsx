import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { Check, Download, PackageOpen, TriangleAlert } from 'lucide-react';
import {
  PACK_EXTENSION,
  defaultChoices,
  exportEstimate,
  exportPack,
  formatBytes,
  importPack,
  importedSongs,
  inspectPack,
  isPackName,
  packFileName,
  useExchangeProgress,
  type Choice,
  type ExportEstimate,
  type ImportChoice,
  type PackPreview,
} from './projectExchange';
import { importSetlist, useSetlists } from './setlist';
import { soundChangedElsewhere } from './sound';
import { iosApp, mobileApp } from './platform';
import { pickAndStage } from './stageMedia';
import { t } from './i18n';

function ProgressBar({ active }: { active: boolean }) {
  const progress = useExchangeProgress(active);
  if (!active) return null;
  const share = progress && progress.total > 0 ? Math.min(1, progress.done / progress.total) : 0;
  return (
    <div className="exchange-progress" role="status">
      <div className="exchange-bar">
        <div style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
      <small>
        {progress
          ? t('{name} · {done} of {total}', {
              name: progress.name,
              done: formatBytes(progress.done),
              total: formatBytes(progress.total),
            })
          : t('Preparing …')}
      </small>
    </div>
  );
}

type ExportProps = {
  /** Project files to export; for a setlist its songs in order. */
  paths: string[];
  /** Name of the setlist, or null for a single project. */
  setlistName: string | null;
  /** Shown in the heading and used for the file name. */
  name: string;
  onClose: () => void;
};

/** Exporting a project or a setlist with its projects into one file. */
export function ExportPanel({ paths, setlistName, name, onClose }: ExportProps) {
  const [withTakes, setWithTakes] = useState(false);
  const [withSound, setWithSound] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ bytes: number; warnings: string[]; destination: string } | null>(null);
  // The estimate belongs to the paths and the takes choice it was made for.
  const key = `${withTakes}\n${paths.join('\n')}`;
  const [measured, setMeasured] = useState<{ key: string; value: ExportEstimate } | null>(null);
  const estimate = measured?.key === key ? measured.value : null;
  useEffect(() => {
    let active = true;
    const [takes, ...list] = key.split('\n');
    exportEstimate(list, takes === 'true')
      .then((value) => active && setMeasured({ key, value }))
      .catch((e) => active && setError(String(e)));
    return () => {
      active = false;
    };
  }, [key]);
  const songs = new Set(paths).size;
  async function run() {
    setError('');
    try {
      // The iPhone has no save dialog: the file goes to the folder of the app in the Files app.
      const destination = iosApp
        ? await invoke<string>('mobile_export_path', { fileName: packFileName(name) })
        : await save({
            defaultPath: packFileName(name),
            filters: [{ name: t('LoopStudio export'), extensions: [PACK_EXTENSION] }],
          });
      if (!destination) return;
      setBusy(true);
      const result = await exportPack(
        paths,
        setlistName,
        withTakes,
        withSound && !!estimate?.sound.presets,
        destination,
      );
      setDone({ bytes: result.bytes, warnings: result.warnings, destination });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="exchange-panel" role="dialog" aria-label={t('Export')}>
      <strong>{t('Export “{name}”', { name })}</strong>
      <p>
        {setlistName === null
          ? t('One file with recording, loops, notes, lyrics and tracks – {size}.', {
              size: estimate ? formatBytes(estimate.bytes) : '…',
            })
          : t('The setlist with all {count} projects in one file – {size}.', {
              count: songs,
              size: estimate ? formatBytes(estimate.bytes) : '…',
            })}
      </p>
      {estimate?.missing.map((path) => (
        <p key={path} className="exchange-warning">
          <TriangleAlert size={14} />{' '}
          {t('Project folder missing, left out: {path}', {
            path: path.split(/[\\/]/).slice(-2, -1)[0] ?? path,
          })}
        </p>
      ))}
      {estimate?.warnings.map((warning) => (
        <p key={warning} className="exchange-warning">
          <TriangleAlert size={14} /> {warning}
        </p>
      ))}
      {!!estimate?.takesBytes && (
        <label className="exchange-check">
          <input
            type="checkbox"
            checked={withTakes}
            disabled={busy}
            onChange={(e) => setWithTakes(e.target.checked)}
          />
          {t('Include your recorded takes – {size}', { size: formatBytes(estimate.takesBytes) })}
        </label>
      )}
      {!!estimate?.sound.presets && (
        <>
          <label className="exchange-check">
            <input
              type="checkbox"
              checked={withSound}
              disabled={busy}
              onChange={(e) => setWithSound(e.target.checked)}
            />
            {t('Include the sound ({presets} presets, {files} files) – {size}', {
              presets: estimate.sound.presets,
              files: estimate.sound.files,
              size: formatBytes(estimate.sound.bytes),
            })}
          </label>
          {withSound && estimate.sound.files > 0 && (
            <p className="exchange-hint">
              {t('Bought amp models and impulse responses often may not be passed on.')}
            </p>
          )}
        </>
      )}
      <ProgressBar active={busy} />
      {done && (
        <p className="exchange-done">
          <Check size={14} /> {t('Exported – {size}.', { size: formatBytes(done.bytes) })}
        </p>
      )}
      {done && iosApp && (
        <p className="exchange-hint">
          {t('In the Files app under On My iPhone › LoopStudio › {folder} – share it from there.', {
            folder: done.destination.split('/').slice(-2, -1)[0] ?? '',
          })}
        </p>
      )}
      {done?.warnings.map((warning) => (
        <p key={warning} className="exchange-warning">
          <TriangleAlert size={14} /> {warning}
        </p>
      ))}
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
      <div className="exchange-actions">
        <button className="button subtle" disabled={busy} onClick={onClose}>
          {done ? t('Close') : t('Cancel')}
        </button>
        {!done && (
          <button
            className="button light"
            disabled={busy || !estimate || estimate.missing.length === songs}
            onClick={() => void run()}
          >
            <Download size={15} /> {iosApp ? t('Export') : t('Save as …')}
          </button>
        )}
      </div>
    </div>
  );
}

/** An export file chosen for importing. */
export type ChosenPack = {
  path: string;
  /** Name of the file itself (its copy in the cache of the app has another one). */
  name: string;
  /** A copy in the cache of the app, to remove once it is no longer needed. */
  staged: boolean;
};

/** Removes the cache copy of a chosen export file, if it is one. */
export function discardPack(pack: ChosenPack) {
  if (pack.staged) void invoke('discard_staged', { path: pack.path }).catch(() => {});
}

/**
 * Asks for an export file to import; null when the user cancels. Phones and tablets answer no
 * file path from the system dialog, so there the chooser of the web view copies the file into the app.
 */
export async function choosePack(onCopying?: (copying: boolean) => void): Promise<ChosenPack | null> {
  if (mobileApp) {
    let name = '';
    try {
      const picked = await pickAndStage(`.${PACK_EXTENSION}`, (file) => {
        name = file.name;
        // Checked before the copy, which takes a while for a whole setlist.
        if (!isPackName(name)) throw new Error(t('Please choose a LoopStudio export (.lspack).'));
        onCopying?.(true);
      });
      return picked && { path: picked.path, name, staged: true };
    } finally {
      onCopying?.(false);
    }
  }
  const path = await open({
    multiple: false,
    filters: [{ name: t('LoopStudio export'), extensions: [PACK_EXTENSION] }],
  });
  return typeof path === 'string' ? { path, name: path.split(/[\\/]/).pop() ?? path, staged: false } : null;
}

type ImportProps = {
  /** The export file. */
  pack: ChosenPack;
  /** Default target folder for new projects. */
  parent: string;
  onDone: () => void;
  onClose: () => void;
};

const CHOICES: { id: Choice; label: string }[] = [
  { id: 'copy', label: 'Import as a copy' },
  { id: 'replace', label: 'Replace the existing one' },
  { id: 'keep', label: 'Keep the existing one' },
  { id: 'skip', label: 'Skip' },
];

/** Shows what an export file holds, what of it is already here, and imports it. */
export function ImportPanel({ pack, parent: initialParent, onDone, onClose }: ImportProps) {
  const path = pack.path;
  function close() {
    discardPack(pack);
    onClose();
  }
  const { setlists } = useSetlists();
  const [parent, setParent] = useState(initialParent);
  const [choices, setChoices] = useState<ImportChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  // The preview belongs to the file and target folder it was made for.
  const key = `${parent}\n${path}`;
  const [inspected, setInspected] = useState<{ key: string; value: PackPreview } | null>(null);
  const preview = inspected?.key === key ? inspected.value : null;
  useEffect(() => {
    let active = true;
    const [folder, file] = key.split('\n');
    inspectPack(file, folder)
      .then((value) => {
        if (!active) return;
        setInspected({ key, value });
        setChoices(defaultChoices(value));
        setError('');
      })
      .catch((e) => active && setError(String(e)));
    return () => {
      active = false;
    };
  }, [key]);
  const setlistExists = !!preview?.setlist && setlists.some((s) => s.name === preview.setlist!.name);
  async function chooseParent() {
    try {
      const folder = await open({ multiple: false, directory: true, defaultPath: parent || undefined });
      if (typeof folder === 'string') setParent(folder);
    } catch (e) {
      setError(String(e));
    }
  }
  async function run() {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      const result = await importPack(path, parent, choices);
      if (preview.sound) soundChangedElsewhere();
      const count = result.projects.filter(Boolean).length;
      if (result.setlist) {
        importSetlist(result.setlist.name, importedSongs(result, preview));
        setDone(
          t('{count} projects and the setlist “{name}” are ready.', { count, name: result.setlist.name }),
        );
      } else {
        setDone(count === 1 ? t('The project is ready.') : t('{count} projects are ready.', { count }));
      }
      discardPack(pack);
      onDone();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const fileName = pack.name;
  return (
    <section className="instrument-card exchange-panel exchange-import" aria-label={t('Import')}>
      <strong>
        <PackageOpen size={17} />{' '}
        {preview?.setlist
          ? t('Import: setlist “{name}”', { name: preview.setlist.name })
          : t('Import: {file}', { file: fileName })}
      </strong>
      {preview && (
        <p>
          {preview.setlist
            ? t('Setlist with {count} projects · {size}', {
                count: preview.projects.length,
                size: formatBytes(preview.bytes),
              })
            : t('{count} projects · {size}', {
                count: preview.projects.length,
                size: formatBytes(preview.bytes),
              })}
          {setlistExists && ` · ${t('a setlist of this name is here and will be updated')}`}
        </p>
      )}
      {preview?.sound && (
        <p className="exchange-hint">
          {preview.sound.presetsNew === 0 && preview.sound.filesNew === 0
            ? t('Sound: {presets} presets, {files} files – all already here', {
                presets: preview.sound.presets,
                files: preview.sound.files,
              })
            : t(
                'Sound: {presets} presets, {files} files – new here: {newPresets} presets, {newFiles} files',
                {
                  presets: preview.sound.presets,
                  files: preview.sound.files,
                  newPresets: preview.sound.presetsNew,
                  newFiles: preview.sound.filesNew,
                },
              )}
        </p>
      )}
      {/* On a phone the projects live in the folder of the app; there is nothing to choose. */}
      {!mobileApp && (
        <div className="project-path-control">
          <input value={parent} disabled={busy || !!done} onChange={(e) => setParent(e.target.value)} />
          <button className="button subtle" disabled={busy || !!done} onClick={() => void chooseParent()}>
            {t('Choose folder')}
          </button>
        </div>
      )}
      {!preview && !error && <p className="analysis-hint">{t('Checking the file …')}</p>}
      {preview && (
        <ul className="exchange-list">
          {preview.projects.map((project, index) => (
            <li key={index}>
              <span>
                {project.name}
                <small>{formatBytes(project.bytes)}</small>
              </span>
              {project.status === 'new' && <span className="exchange-tag">{t('new')}</span>}
              {project.status === 'same' && (
                <span className="exchange-tag">{t('already here, same version')}</span>
              )}
              {project.status === 'different' && (
                <span className="exchange-conflict">
                  <span className="exchange-tag warn">{t('name exists, other version')}</span>
                  <select
                    aria-label={t('What to do with {name}', { name: project.name })}
                    value={choices[index]?.choice ?? 'copy'}
                    disabled={busy || !!done}
                    onChange={(e) =>
                      setChoices((list) =>
                        list.map((c, i) => (i === index ? { ...c, choice: e.target.value as Choice } : c)),
                      )
                    }
                  >
                    {CHOICES.map((choice) => (
                      <option key={choice.id} value={choice.id}>
                        {t(choice.label)}
                      </option>
                    ))}
                  </select>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <ProgressBar active={busy} />
      {done && (
        <p className="exchange-done">
          <Check size={14} /> {done}
        </p>
      )}
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
      <div className="exchange-actions">
        <button className="button subtle" disabled={busy} onClick={close}>
          {done ? t('Close') : t('Cancel')}
        </button>
        {!done && (
          <button className="button light" disabled={busy || !preview} onClick={() => void run()}>
            <Check size={15} /> {t('Import')}
          </button>
        )}
      </div>
    </section>
  );
}
