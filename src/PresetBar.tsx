import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ListFilter, Plus } from 'lucide-react';
import { freePlace, guitarBank, PLACES } from './presetBank';
import type { ChainSpec, LibraryItem, Preset } from './sound';
import { entryTones, sceneEntries, toneName } from './tones';
import { t } from './i18n';

const two = (place: number) => String(place).padStart(2, '0');

/** What stands below each preset's name: how its scenes sound, else how much is in it. */
export function presetNotes(presets: Preset[], library: LibraryItem[]): Map<string, string> {
  const tones = new Map<string, Set<string>>();
  for (const entry of sceneEntries(presets, library)) {
    const own = tones.get(entry.preset.id) ?? new Set();
    entryTones(entry).forEach((tone) => own.add(toneName(tone)));
    tones.set(entry.preset.id, own);
  }
  const size = ({ links }: ChainSpec) =>
    !links.length
      ? t('still empty')
      : links.length === 1
        ? t('1 effect')
        : t('{count} effects', { count: links.length });
  return new Map(presets.map((p) => [p.id, [...(tones.get(p.id) ?? [])].join(', ') || size(p.chain)]));
}

type BarProps = {
  /** The presets of the shown role, in their order. */
  presets: Preset[];
  current: Preset | null;
  notes: Map<string, string>;
  /** Guitar presets have places from 1 to 99; vocal presets have none. */
  places: boolean;
  /** The place a new chain gets, while one is being made. */
  newPlace: number | undefined;
  busy: boolean;
  onPick: (id: string) => void;
  /** A new chain, on this place or the lowest free one. */
  onNew: (place?: number) => void;
};

/** The presets side by side as large cards; the last card starts a new one. */
export function PresetStrip({ presets, current, notes, places, newPlace, busy, onPick, onNew }: BarProps) {
  const strip = useRef<HTMLDivElement | null>(null);
  const chosen = useRef<HTMLButtonElement | null>(null);
  const id = current?.id;
  // The shown card is in sight; only the strip scrolls, never the page.
  useEffect(() => {
    const row = strip.current?.getBoundingClientRect();
    const card = chosen.current?.getBoundingClientRect();
    if (!strip.current || !row || !card) return;
    if (card.left < row.left) strip.current.scrollLeft += card.left - row.left - 40;
    else if (card.right > row.right) strip.current.scrollLeft += card.right - row.right + 40;
  }, [id, presets.length]);
  // A mouse wheel turned over the strip moves it, as long as there is more on that side.
  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const before = element.scrollLeft;
      element.scrollLeft += event.deltaY;
      if (element.scrollLeft !== before) event.preventDefault();
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);
  const free = places ? (newPlace ?? freePlace(presets)) : undefined;
  return (
    <div className="preset-strip" ref={strip} role="group" aria-label={t('Presets')}>
      {presets.map((p) => (
        <button
          key={p.id}
          ref={p.id === id ? chosen : undefined}
          className="preset-card"
          aria-current={p.id === id ? 'true' : undefined}
          disabled={busy}
          title={p.name}
          onClick={() => onPick(p.id)}
        >
          {places && <b>{p.number ? two(p.number) : '–'}</b>}
          <span>{p.name}</span>
          <small>{notes.get(p.id)}</small>
        </button>
      ))}
      <button
        ref={current ? undefined : chosen}
        className="preset-card free"
        aria-current={current ? undefined : 'true'}
        disabled={busy}
        onClick={() => onNew(free)}
      >
        <b>{free === undefined ? <Plus size={20} aria-hidden="true" /> : two(free)}</b>
        <span>{current ? t('free') : t('New chain')}</span>
        <small>{current ? t('New preset') : t('not saved yet')}</small>
      </button>
    </div>
  );
}

/**
 * All presets below each other with a search: beside the chain on a large screen, in a sheet on
 * a phone. Guitar presets stand by place; those without one apart, no MIDI program change calls
 * them.
 */
export function PresetList({
  presets,
  current,
  notes,
  places,
  newPlace,
  busy,
  onPick,
  onNew,
  onPlace,
  onTones,
  head,
}: BarProps & {
  onPlace: (preset: Preset, to: number) => void;
  /** Opens the chooser that filters scenes by how they sound. */
  onTones?: () => void;
  /** Stands above the list: its title and how to close it. */
  head?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const chosen = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const id = current?.id;
  useEffect(() => {
    const frame = list.current?.getBoundingClientRect();
    const row = chosen.current?.getBoundingClientRect();
    if (!list.current || !frame || !row) return;
    if (row.top < frame.top || row.bottom > frame.bottom)
      list.current.scrollTop += row.top - frame.top - frame.height / 2;
  }, [id]);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (p: Preset) => {
    const text = `${p.number ? two(p.number) : ''} ${p.name} ${notes.get(p.id)}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const row = (p: Preset) => (
    <button
      ref={p.id === id ? chosen : undefined}
      className="preset-row"
      aria-current={p.id === id ? 'true' : undefined}
      disabled={busy}
      onClick={() => onPick(p.id)}
    >
      {places && <b>{p.number ? two(p.number) : '–'}</b>}
      <span>
        {p.name}
        <small>{notes.get(p.id)}</small>
      </span>
    </button>
  );
  const freeRow = (n: number | undefined) => (
    <button
      ref={!current && n === newPlace ? chosen : undefined}
      className="preset-row free"
      aria-current={!current && n === newPlace ? 'true' : undefined}
      disabled={busy}
      onClick={() => onNew(n)}
    >
      <b>{n === undefined ? <Plus size={18} aria-hidden="true" /> : two(n)}</b>
      <span>
        {!current && n === newPlace ? t('New chain') : n === undefined ? t('New preset') : t('free')}
        {n !== undefined && <small>{t('New preset here')}</small>}
      </span>
    </button>
  );
  const byPlace = new Map<number, Preset>();
  if (places) for (const p of guitarBank(presets)) if (p.number) byPlace.set(p.number, p);
  const firstFree = freePlace(presets);
  const loose = places ? presets.filter((p) => !p.number && fits(p)) : [];
  /** The rows by place: those in use and one free one, or all 99. */
  const shown = Array.from({ length: PLACES }, (_, i) => i + 1).filter((n) => {
    const p = byPlace.get(n);
    if (p) return fits(p);
    return !words.length && (all || n === firstFree || n === newPlace);
  });
  const found = places ? shown.length + loose.length : presets.filter(fits).length;
  return (
    <div className="preset-list">
      {head}
      <div className="preset-find">
        <input
          type="search"
          aria-label={t('Search presets')}
          placeholder={t('Search presets')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {onTones && (
          <button
            className="icon-button"
            aria-label={t('Filter by sound')}
            title={t('Filter by sound')}
            aria-haspopup="dialog"
            onClick={onTones}
          >
            <ListFilter size={16} />
          </button>
        )}
      </div>
      <div className="preset-rows" ref={list}>
        <ol>
          {places
            ? shown.map((n) => {
                const p = byPlace.get(n);
                return <li key={n}>{p ? row(p) : freeRow(n)}</li>;
              })
            : presets.filter(fits).map((p) => <li key={p.id}>{row(p)}</li>)}
          {!places && !words.length && <li>{freeRow(undefined)}</li>}
        </ol>
        {!found && <p>{t('No preset matches.')}</p>}
        {loose.length > 0 && (
          <>
            <h3>{t('Without MIDI place')}</h3>
            <ol>
              {loose.map((p) => (
                <li key={p.id}>
                  {row(p)}
                  {firstFree !== undefined && (
                    <button
                      className="button subtle small"
                      disabled={busy}
                      title={t('Puts “{name}” on place {number}.', { name: p.name, number: firstFree })}
                      onClick={() => onPlace(p, firstFree)}
                    >
                      {t('Give place')}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
        {places && !words.length && (
          <>
            <button className="button subtle small" aria-pressed={all} onClick={() => setAll(!all)}>
              {all ? t('Only places in use') : t('All 99 places')}
            </button>
            <p>{t('A MIDI program change calls up the preset on its place (Settings › MIDI).')}</p>
          </>
        )}
      </div>
    </div>
  );
}
