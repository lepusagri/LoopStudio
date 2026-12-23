import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { Plus, Trash2, Upload } from 'lucide-react';
import {
  addToLibrary,
  removeFromLibrary,
  scanForLibrary,
  sortInLibrary,
  type LibraryCandidate,
  type LibraryCategory,
  type LibraryItem,
  type LibraryKind,
} from './sound';
import { byCategory, categoriesOf, categoryName, categoryOf, commonCategory } from './libraryChain';
import { DropZone } from './DropZone';
import { pickAndStageMany, stageMedia } from './stageMedia';
import { mobileApp } from './platform';
import { t } from './i18n';

const ENDINGS = ['nam', 'wav', 'zip'];
const KINDS: LibraryKind[] = ['model', 'ir'];

type Chosen = { path: string; name?: string };
/** What to do with one file of an import: its own category, the one for all, or leave it out. */
type Choice = LibraryCategory | 'all' | 'skip';
type Review = {
  files: LibraryCandidate[];
  common: Record<LibraryKind, LibraryCategory>;
  choices: Choice[];
};

function review(files: LibraryCandidate[]): Review {
  const common = { model: commonCategory(files, 'model'), ir: commonCategory(files, 'ir') };
  return {
    files,
    common,
    choices: files.map((file) => {
      if (file.long && !file.known) return 'skip';
      return file.category === null || file.category === common[file.kind] ? 'all' : file.category;
    }),
  };
}

function CategoryOptions({ kind }: { kind: LibraryKind }) {
  return categoriesOf(kind).map((category) => (
    <option key={category} value={category}>
      {categoryName(category)}
    </option>
  ));
}

/**
 * The library of captures and impulse responses, sorted into pedals, amp heads, amps with a
 * cabinet and cabinets. Files and whole ZIP files are looked into first, so that their category
 * is chosen once for all before they come in.
 */
export function SoundLibrary({
  library,
  busy,
  run,
  onUse,
}: {
  library: LibraryItem[];
  busy: boolean;
  /** Runs work with the page locked and shows its error. */
  run: (work: () => Promise<void>) => Promise<boolean>;
  /** Puts a file into the chain. */
  onUse: (item: LibraryItem) => void;
}) {
  const [shown, setShown] = useState<LibraryCategory | 'all' | null>('all');
  const [asked, setAsked] = useState<Review | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const groups = byCategory(library);
  const visible = shown === 'all' ? library : (groups.find((group) => group.category === shown)?.items ?? []);

  /** Looks into the files `get` answers; the choosing itself does not lock the page. */
  const look = async (get: () => Promise<Chosen[]>) => {
    let chosen: Chosen[] = [];
    const picked = await get().then(
      (files) => {
        chosen = files;
        return true;
      },
      (e: unknown) => run(() => Promise.reject(e instanceof Error ? e : new Error(String(e)))),
    );
    if (!picked || !chosen.length) return;
    await run(async () => {
      setNotice('');
      const scan = await scanForLibrary(chosen);
      setFailed(scan.failed);
      setAsked(scan.files.length ? review(scan.files) : null);
    });
  };
  const pick = () =>
    look(async () => {
      if (mobileApp) return pickAndStageMany('');
      const picked = await open({
        multiple: true,
        filters: [{ name: t('Amp models, impulse responses, ZIP'), extensions: ENDINGS }],
      });
      return (picked ?? []).map((path) => ({ path }));
    });
  const dropped = (files: File[]) =>
    look(async () => {
      const staged: Chosen[] = [];
      for (const file of files)
        staged.push({ path: await stageMedia(file), name: file.name.replace(/\.[^.]+$/, '') });
      return staged;
    });

  const kept = asked ? asked.files.filter((_, i) => asked.choices[i] !== 'skip').length : 0;
  const take = (ask: Review) =>
    run(async () => {
      const files = ask.files.flatMap((file, i) => {
        const choice = ask.choices[i];
        if (choice === 'skip') return [];
        return [{ ...file, category: choice === 'all' ? ask.common[file.kind] : choice }];
      });
      const unusable = await addToLibrary(files);
      setFailed(unusable);
      setAsked(null);
      setShown('all');
      setNotice(t('{n} files taken into the library.', { n: files.length - unusable.length }));
    });

  return (
    <section className="instrument-card sound-library" aria-label={t('Library')}>
      <DropZone accept={ENDINGS} disabled={busy} onFiles={(files) => void dropped(files)}>
        <button className="button light" disabled={busy} onClick={() => void pick()}>
          <Upload size={15} /> {t('Import files or ZIP…')}
        </button>
      </DropZone>

      {asked && (
        <div className="library-review" role="group" aria-label={t('Import')}>
          <strong>{t('{n} files found', { n: asked.files.length })}</strong>
          {KINDS.filter((kind) => asked.files.some((file) => file.kind === kind)).map((kind) => (
            <label key={kind} className="library-review-all">
              <span>
                {kind === 'model' ? t('Category for all captures') : t('Category for all impulse responses')}
              </span>
              <select
                value={asked.common[kind]}
                onChange={(event) =>
                  setAsked({
                    ...asked,
                    common: { ...asked.common, [kind]: event.target.value as LibraryCategory },
                  })
                }
              >
                <CategoryOptions kind={kind} />
              </select>
            </label>
          ))}
          <ul>
            {asked.files.map((file, i) => (
              <li key={`${file.path}-${file.entry}`} className={asked.choices[i] === 'skip' ? 'skipped' : ''}>
                <span className="library-name">
                  <strong>{file.name}</strong>
                  <small>
                    {file.kind === 'model' ? '.nam' : '.wav'}
                    {file.known && ` · ${t('already in the library')}`}
                    {file.long && ` · ${t('long, probably a demo recording')}`}
                  </small>
                </span>
                <select
                  className={asked.choices[i] === 'all' ? '' : 'own'}
                  aria-label={t('Category of {name}', { name: file.name })}
                  value={asked.choices[i]}
                  onChange={(event) =>
                    setAsked({
                      ...asked,
                      choices: asked.choices.map((c, n) => (n === i ? (event.target.value as Choice) : c)),
                    })
                  }
                >
                  <option value="all">{t('As for all')}</option>
                  <CategoryOptions kind={file.kind} />
                  <option value="skip">{t('Leave out')}</option>
                </select>
              </li>
            ))}
          </ul>
          <div className="library-review-actions">
            <button className="button light small" disabled={busy || !kept} onClick={() => void take(asked)}>
              {t('Take {n} files', { n: kept })}
            </button>
            <button className="button subtle small" disabled={busy} onClick={() => setAsked(null)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}
      {failed.length > 0 && (
        <div className="sound-error" role="alert">
          {t('Could not be used:')}
          <ul className="library-failed">
            {failed.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="library-notice" role="status">
        {notice}
      </p>

      {library.length === 0 ? (
        <small className="muted">{t('No files yet.')}</small>
      ) : (
        <>
          <div className="library-filter" role="group" aria-label={t('Category')}>
            {[{ category: 'all' as const, items: library }, ...groups].map(({ category, items }) => (
              <button
                key={category ?? 'none'}
                aria-pressed={shown === category}
                onClick={() => setShown(category)}
              >
                {category === 'all'
                  ? t('All')
                  : category === null
                    ? t('Unsorted')
                    : categoryName(category, true)}{' '}
                <small>{items.length}</small>
              </button>
            ))}
          </div>
          <ul>
            {visible.map((item) => (
              <li key={item.id}>
                <span className="library-name">
                  <strong>{item.name}</strong>
                  <small>
                    {item.kind === 'model' ? '.nam' : '.wav'} · {item.detail}
                  </small>
                </span>
                <select
                  className={categoryOf(item) ? '' : 'unsorted'}
                  disabled={busy}
                  aria-label={t('Category of {name}', { name: item.name })}
                  value={categoryOf(item) ?? ''}
                  onChange={(event) => {
                    const category = event.target.value as LibraryCategory;
                    // The last file of a category leaves its list empty.
                    if (visible.length === 1) setShown('all');
                    void run(() => sortInLibrary(item.id, category));
                  }}
                >
                  {!categoryOf(item) && <option value="">{t('Choose category')}</option>}
                  <CategoryOptions kind={item.kind} />
                </select>
                <button
                  className="icon-button"
                  disabled={busy}
                  aria-label={t('Put “{name}” into the chain', { name: item.name })}
                  title={t('Put “{name}” into the chain', { name: item.name })}
                  onClick={() => onUse(item)}
                >
                  <Plus size={16} />
                </button>
                <button
                  className="icon-button"
                  disabled={busy}
                  aria-label={t('Remove “{name}” from the library', { name: item.name })}
                  title={t('Remove “{name}” from the library', { name: item.name })}
                  onClick={() => void run(() => removeFromLibrary(item.id))}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** The library's files as options of a choice, under their categories. */
export function LibraryOptions({ items }: { items: LibraryItem[] }) {
  const options = (list: LibraryItem[]) =>
    list.map((item) => (
      <option key={item.id} value={item.file}>
        {item.name}
      </option>
    ));
  const groups = byCategory(items);
  if (groups.length < 2) return options(items);
  return groups.map(({ category, items: list }) => (
    <optgroup key={category ?? 'none'} label={category ? categoryName(category, true) : t('Unsorted')}>
      {options(list)}
    </optgroup>
  ));
}
