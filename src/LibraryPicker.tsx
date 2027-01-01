import { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import {
  hearLibraryFile,
  loadFileFacts,
  type FileFacts,
  type LibraryCategory,
  type LibraryItem,
  type LibraryKind,
} from './sound';
import { CATEGORIES, categoryName, categoryOf, findInLibrary, hasTone, toneOf } from './libraryChain';
import { GAINS, toneName, type Tone } from './tones';
import { Chip, Sheet } from './Sheet';
import { locale, t } from './i18n';

type Facts = Record<string, FileFacts>;

/** What the amp models say about themselves; none until read, again when `files` changes. */
function useFacts(files: string | number): Facts | null {
  const [facts, setFacts] = useState<Facts | null>(null);
  useEffect(() => {
    let alive = true;
    loadFileFacts().then(
      (all) => alive && setFacts(all),
      // The list works without them; the search then only knows names.
      () => alive && setFacts({}),
    );
    return () => {
      alive = false;
    };
  }, [files]);
  return facts;
}

/** While shown, measures the amp models not measured yet, one after the other. */
export function useHearing(library: LibraryItem[]) {
  const [unheard, setUnheard] = useState<string[]>([]);
  const waiting = library.filter((item) => hasTone(item) && !item.measured && !unheard.includes(item.id));
  const next = waiting[0]?.id;
  useEffect(() => {
    if (!next) return;
    let alive = true;
    hearLibraryFile(next).catch(() => alive && setUnheard((old) => [...old, next]));
    return () => {
      alive = false;
    };
  }, [next]);
  return { waiting: waiting.length, unheard };
}

/** "Amp head · Crunch" */
export function libraryLabel(item: LibraryItem): string {
  const category = categoryOf(item);
  const tone = toneOf(item);
  return [category ? categoryName(category) : t('Unsorted'), tone && toneName(tone)]
    .filter(Boolean)
    .join(' · ');
}

/** The "i" beside a library file: opens what is known about it. */
export function LibraryInfoButton({ item }: { item: LibraryItem }) {
  const [open, setOpen] = useState(false);
  const label = t('About “{name}”', { name: item.name });
  return (
    <>
      <button
        type="button"
        className="icon-button library-info"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Info size={16} />
      </button>
      {open && <LibraryInfo item={item} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The words the trainers use, in the interface's language; others stay as they are. */
function gearType(type: string): string {
  switch (type) {
    case 'amp':
      return t('Amp');
    case 'pedal':
      return t('Pedal');
    case 'preamp':
      return t('Preamp');
    case 'pedal_amp':
      return t('Pedal + amp');
    case 'amp_cab':
      return t('Amp + cab');
    case 'amp_pedal_cab':
      return t('Pedal + amp + cab');
    default:
      return type;
  }
}
function toneType(type: string): string {
  switch (type) {
    case 'clean':
      return t('Clean');
    case 'crunch':
      return t('Crunch');
    case 'hi_gain':
      return t('High gain');
    case 'overdrive':
      return t('Overdrive');
    case 'distortion':
      return t('Distortion');
    case 'fuzz':
      return t('Fuzz');
    default:
      return type;
  }
}
const rounded = (value: number, digits: number) =>
  value.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
/** A day without a time: read as local, so that it does not slip to the day before. */
const day = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(locale());

function Rows({ rows }: { rows: [string, string | null | undefined][] }) {
  return (
    <dl>
      {rows
        .filter(([, value]) => value)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function LibraryInfo({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const all = useFacts(item.id);
  const model = item.kind === 'model';
  const facts = all?.[item.id];
  const said: [string, string | null | undefined][] = facts
    ? [
        [t('Original name'), facts.name === item.name ? null : facts.name],
        [t('Gear'), facts.gear],
        [t('Captured by'), facts.modeledBy],
        [t('Captured on'), facts.date && day(facts.date)],
        [t('Trained with'), facts.trainer],
        [t('Kind by the file'), facts.gearType && gearType(facts.gearType)],
        [t('Tone by the file'), facts.toneType && toneType(facts.toneType)],
      ]
    : [];
  const category = categoryOf(item);
  return (
    <Sheet title={item.name} onClose={onClose}>
      <div className="tone-list library-facts">
        {model &&
          (!all ? (
            <p role="status">{t('Reading the file …')}</p>
          ) : said.some(([, value]) => value) ? (
            <Rows rows={said} />
          ) : (
            <p>{t('This file says nothing about its gear or who made it.')}</p>
          ))}
        <h3>{t('In LoopStudio')}</h3>
        <Rows
          rows={[
            [t('Category'), category ? categoryName(category) : t('Unsorted')],
            [t('Tone chosen'), hasTone(item) && item.tone ? toneName(item.tone) : null],
            [
              t('Tone measured'),
              hasTone(item)
                ? item.heard
                  ? toneName(item.heard)
                  : item.measured
                    ? t('Cannot be judged')
                    : t('Not measured yet')
                : null,
            ],
          ]}
        />
        <h3>{t('Technical')}</h3>
        <Rows
          rows={[
            [t('Format'), `${model ? '.nam' : '.wav'} · ${item.detail}`],
            [
              t('Gain value'),
              typeof facts?.gain === 'number'
                ? t('{value} (0 to 1)', { value: rounded(facts.gain, 2) })
                : null,
            ],
            [t('Loudness'), typeof facts?.loudness === 'number' ? `${rounded(facts.loudness, 1)} dB` : null],
            [t('Capture error (ESR)'), typeof facts?.esr === 'number' ? rounded(facts.esr, 4) : null],
          ]}
        />
      </div>
      <footer>
        <button className="button subtle" onClick={onClose}>
          {t('Close')}
        </button>
      </footer>
    </Sheet>
  );
}

type Filter = { category: LibraryCategory | null; tone: Tone | null };
/** The filters stay as they were while the app runs, for each kind of file. */
const lastFilter: Record<LibraryKind, Filter> = {
  model: { category: null, tone: null },
  ir: { category: null, tone: null },
};

/**
 * Chooses a library file for a block, by category, tone and name. A tap puts it in at once and
 * the list stays open, so that files can be compared while playing.
 */
export function LibraryPicker({
  kind,
  category,
  library,
  current,
  onPick,
  onRemove,
  onLibrary,
  onClose,
}: {
  kind: LibraryKind;
  /** The category to open with; none: the filters as they were last. */
  category?: LibraryCategory | null;
  library: LibraryItem[];
  /** The file in the block now. */
  current: LibraryItem | undefined;
  onPick: (item: LibraryItem) => void;
  /** Takes the file out of the block; none: there is nothing to take out. */
  onRemove?: () => void;
  /** Goes to the library, where files are loaded. */
  onLibrary: () => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<Filter>(category ? { category, tone: null } : lastFilter[kind]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    lastFilter[kind] = filter;
  }, [kind, filter]);
  const files = library.filter((item) => item.kind === kind);
  const facts = useFacts(library.length);
  const { waiting } = useHearing(library);
  // What nothing has any more does not filter.
  const active: Filter = {
    category: files.some((item) => categoryOf(item) === filter.category) ? filter.category : null,
    tone: files.some((item) => toneOf(item) === filter.tone) ? filter.tone : null,
  };
  const find = (change: Partial<Filter>) =>
    findInLibrary(files, { ...active, query, ...change }, facts ?? {});
  const shown = find({});
  const categories = CATEGORIES.filter((category) => files.some((item) => categoryOf(item) === category));
  return (
    <Sheet
      className="library-picker"
      title={kind === 'model' ? t('Choose an amp model') : t('Choose a cabinet')}
      onClose={onClose}
    >
      {files.length > 0 && (
        <div className="library-picker-filter">
          <input
            type="search"
            value={query}
            aria-label={t('Search the library')}
            placeholder={kind === 'model' ? t('Name, gear or maker') : t('Name')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {categories.length > 1 && (
            <div className="tone-chips" role="group" aria-label={t('Category')}>
              {categories.map((category) => (
                <Chip
                  key={category}
                  on={active.category === category}
                  count={find({ category }).length}
                  onClick={() =>
                    setFilter({ ...active, category: active.category === category ? null : category })
                  }
                >
                  {categoryName(category, true)}
                </Chip>
              ))}
            </div>
          )}
          {files.some(toneOf) && (
            <div className="tone-chips" role="group" aria-label={t('Filter by sound')}>
              {GAINS.filter((tone) => files.some((item) => toneOf(item) === tone)).map((tone) => (
                <Chip
                  key={tone}
                  on={active.tone === tone}
                  count={find({ tone }).length}
                  onClick={() => setFilter({ ...active, tone: active.tone === tone ? null : tone })}
                >
                  {toneName(tone)}
                </Chip>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="tone-list">
        {kind === 'model' && waiting > 0 && (
          <p role="status">{t('Measuring how the amp models sound, {n} to go …', { n: waiting })}</p>
        )}
        {shown.map((item) => (
          <div key={item.id} className="library-row">
            <button
              className={item.id === current?.id ? 'tone-row on' : 'tone-row'}
              aria-pressed={item.id === current?.id}
              onClick={() => onPick(item)}
            >
              <span className="library-name">
                <strong>{item.name}</strong>
                <small>{libraryLabel(item)}</small>
              </span>
            </button>
            <LibraryInfoButton item={item} />
          </div>
        ))}
        {!shown.length && (
          <p>
            {files.length
              ? t('No file fits. Take a filter out or change the search.')
              : kind === 'model'
                ? t('The library has no amp models yet.')
                : t('The library has no impulse responses yet.')}
          </p>
        )}
        <button className="button subtle tone-suggest" onClick={onLibrary}>
          {t('Load new files in the library')}
        </button>
      </div>
      <footer>
        {onRemove && (
          <button className="button subtle" onClick={onRemove}>
            {t('Take out of the block')}
          </button>
        )}
        <button className="button light" onClick={onClose}>
          {t('Done')}
        </button>
      </footer>
    </Sheet>
  );
}
