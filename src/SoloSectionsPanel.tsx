import { Fragment, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Plus, Repeat2, RotateCcw, Scissors, Trash2 } from 'lucide-react';
import type { ScoreDocument } from './ScoreStudio';
import { scoreBars } from './ScoreSongSync';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { formatTime } from './music';
import {
  barIndexAt,
  barRuns,
  cleanSections,
  detectSolos,
  guessSoloTrack,
  newSectionId,
  playingBars,
  sectionName,
  sectionTimes,
  soloSetup,
  SOLO_DEFAULTS,
  type BarRun,
  type SoloOptions,
  type SoloSection,
  type SoloSetup,
} from './soloSections';
import { SoloCuts } from './SoloCuts';
import { backingChords, estimatedKey } from './scoreKey';
import { keyName } from './songTheory';
import { t } from './i18n';

type Props = {
  doc: ScoreDocument;
  clock: PlaybackClock;
  /** A time in the recording as score time, and back. */
  toScore: (time: number) => number;
  toMedia: (scoreTime: number) => number;
  disabled?: boolean;
  onChange: (next: SoloSetup | undefined) => void;
  /** Saves a section as a loop (times in the recording). */
  onLoop: (start: number, end: number, name: string) => void;
};

type Drag = { id: string; edge: 'from' | 'to'; bar: number };
const percent = (bar: number, count: number) => `${((bar - 1) / count) * 100}%`;
const width = (run: BarRun, count: number) => `${((run.to - run.from + 1) / count) * 100}%`;

/**
 * Preparation: the bars in which the solo track plays, as sections a guitarist can take over.
 * Found automatically, adjustable by dragging the handles or with the arrow keys.
 */
export function SoloSectionsPanel({ doc, clock, toScore, toMedia, disabled, onChange, onLoop }: Props) {
  const setup = doc.solo;
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const count = bars.length;
  const [chosenTrack, setChosenTrack] = useState<number | null>(() => setup?.track ?? guessSoloTrack(doc));
  const track = setup?.track ?? chosenTrack;
  const options: SoloOptions = setup ?? SOLO_DEFAULTS;
  const strips = useMemo(
    () => doc.tracks.map((item) => ({ track: item, runs: barRuns(playingBars(doc, item.id)) })),
    [doc],
  );
  const short = useMemo(
    () =>
      setup
        ? detectSolos(doc, setup.track, setup).short.filter(
            (run) => !setup.sections.some((item) => item.from <= run.to && item.to >= run.from),
          )
        : [],
    [doc, setup],
  );
  const estimated = useMemo(
    () => (track === null ? null : estimatedKey(doc, backingChords(doc, track))),
    // Only the notes count; moving a section must not work it out again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.notes, doc.chords, track],
  );
  const time = toScore(usePlaybackTime(clock));
  const currentBar = barIndexAt(bars, time) + 1;
  const area = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The section whose pieces are shown. */
  const [split, setSplit] = useState<string | null>(null);

  if (!count)
    return (
      <p className="analysis-hint">{t('This score has no bar data, so solo sections cannot be marked.')}</p>
    );

  const save = (next: SoloSetup) => onChange({ ...next, sections: cleanSections(next.sections, count) });
  const detect = (solo: number, change: Partial<SoloOptions> = {}) =>
    save(soloSetup(doc, solo, { ...options, ...change }, setup));
  const setOption = (key: keyof SoloOptions, value: number) => {
    if (!setup || !Number.isFinite(value)) return;
    const next = Math.max(0, Math.min(16, Math.round(value)));
    if (key === 'bridge' || key === 'minBars') detect(setup.track, { [key]: next });
    else save({ ...setup, [key]: next });
  };
  const moveEdge = (section: SoloSection, edge: 'from' | 'to', bar: number) => {
    if (!setup) return;
    const value = Math.max(1, Math.min(count, bar));
    // Other bars: the pieces are split anew.
    const { cuts: _before, ...rest } = section;
    const changed = { ...rest, [edge]: value };
    if (changed.from > changed.to) return;
    save({ ...setup, sections: setup.sections.map((item) => (item.id === section.id ? changed : item)) });
  };
  const addSection = (run: BarRun) => {
    if (track === null) return;
    const base = setup ?? { ...SOLO_DEFAULTS, track, sections: [] };
    save({ ...base, sections: [...base.sections, { id: newSectionId(), ...run }] });
  };
  const barAt = (event: PointerEvent) => {
    const rect = area.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 1;
    return Math.max(1, Math.min(count, Math.floor(((event.clientX - rect.left) / rect.width) * count) + 1));
  };
  const step = Math.max(4, Math.ceil(count / 8 / 4) * 4);
  const ruler = Array.from({ length: Math.ceil(count / step) }, (_, i) => i * step + 1);
  const shown = (section: SoloSection) =>
    drag && drag.id === section.id ? { ...section, [drag.edge]: drag.bar } : section;
  const handle = (section: SoloSection, edge: 'from' | 'to') => (
    <button
      type="button"
      className={`solo-handle ${edge}`}
      disabled={disabled}
      aria-label={
        edge === 'from'
          ? t('Move the start (bar {bar})', { bar: section.from })
          : t('Move the end (bar {bar})', { bar: section.to })
      }
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ id: section.id, edge, bar: section[edge] });
      }}
      onPointerMove={(event) => {
        if (drag?.id !== section.id || drag.edge !== edge) return;
        const bar = barAt(event);
        const other = edge === 'from' ? section.to : section.from;
        setDrag({ ...drag, bar: edge === 'from' ? Math.min(bar, other) : Math.max(bar, other) });
      }}
      onPointerUp={() => {
        if (drag?.id === section.id && drag.edge === edge) moveEdge(section, edge, drag.bar);
        setDrag(null);
      }}
      onPointerCancel={() => setDrag(null)}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        moveEdge(section, edge, section[edge] + (event.key === 'ArrowLeft' ? -1 : 1));
      }}
    />
  );

  return (
    <div className="solo-panel">
      <div className="solo-head">
        <p className="analysis-hint">
          {t(
            'The bars in which the solo track plays. A guitarist who takes over the solo sees this track there in the full-screen notes, without the empty bars before and after. Drag the handles to adjust start and end.',
          )}
        </p>
        <label className="solo-field">
          <span>{t('Solo track')}</span>
          <select
            value={track ?? ''}
            disabled={disabled}
            onChange={(event) => {
              const value = event.target.value === '' ? null : +event.target.value;
              setChosenTrack(value);
              if (value === null) onChange(undefined);
              else if (setup) detect(value);
            }}
          >
            <option value="">{t('None')}</option>
            {doc.tracks.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <button
          className={setup ? 'button subtle' : 'button light'}
          disabled={disabled || track === null}
          onClick={() => track !== null && detect(track)}
        >
          <RotateCcw size={15} /> {setup ? t('Detect again') : t('Find the solos')}
        </button>
        <button
          className="button subtle"
          disabled={disabled || track === null}
          title={t('Marks four bars from the current position; then adjust them with the handles.')}
          onClick={() => {
            const from = Math.max(1, Math.min(count, currentBar || 1));
            addSection({ from, to: Math.min(count, from + 3) });
          }}
        >
          <Plus size={15} /> {t('Mark a section')}
        </button>
      </div>

      <div className="solo-overview">
        <div className="solo-names">
          {strips.map(({ track: item }) => (
            <span key={item.id} className={item.id === track ? 'solo-track' : ''}>
              {item.name}
            </span>
          ))}
        </div>
        <div className="solo-area" ref={area}>
          <div className="solo-ruler" aria-hidden="true">
            {ruler.map((bar) => (
              <span key={bar} style={{ left: percent(bar, count) }}>
                {bar}
              </span>
            ))}
          </div>
          {strips.map(({ track: item, runs }) => (
            <div key={item.id} className={`solo-strip ${item.id === track ? 'solo-track' : ''}`}>
              {runs.map((run) => (
                <span key={run.from} style={{ left: percent(run.from, count), width: width(run, count) }} />
              ))}
            </div>
          ))}
          {short.map((run) => (
            <div
              key={`short-${run.from}`}
              className="solo-region short"
              style={{ left: percent(run.from, count), width: width(run, count) }}
            />
          ))}
          {setup?.sections.map((section) => {
            const view = shown(section);
            return (
              <div
                key={section.id}
                className="solo-region"
                style={{ left: percent(view.from, count), width: width(view, count) }}
              >
                <span className="solo-region-name">{sectionName(setup, section)}</span>
                {handle(section, 'from')}
                {handle(section, 'to')}
              </div>
            );
          })}
          {currentBar > 0 && (
            <div
              className="solo-playhead"
              style={{ left: `${(Math.min(time, doc.duration) / (doc.duration || 1)) * 100}%` }}
            />
          )}
        </div>
      </div>

      {setup && (
        <div className="solo-options">
          {(
            [
              ['bridge', t('Bridge rests of up to'), t('bars')],
              ['minBars', t('Shortest solo'), t('bars')],
              ['lead', t('Show before the solo'), t('bars')],
              ['warn', t('Notice'), t('bars before')],
            ] as const
          ).map(([key, label, unit]) => (
            <label key={key}>
              {label}
              <input
                type="number"
                min={0}
                max={16}
                value={setup[key]}
                disabled={disabled}
                onChange={(event) => setOption(key, +event.target.value)}
              />
              {unit}
            </label>
          ))}
          <label title={t('For the pentatonic boxes on the fretboard in the practice view.')}>
            {t('Key')}
            <select
              value={setup.key ? `${setup.key.root}${setup.key.minor ? 'm' : ''}` : ''}
              disabled={disabled}
              onChange={(event) => {
                const { value } = event.target;
                const { key: _before, ...rest } = setup;
                onChange(
                  value ? { ...rest, key: { root: parseInt(value, 10), minor: value.endsWith('m') } } : rest,
                );
              }}
            >
              <option value="">
                {estimated ? t('Automatic ({key})', { key: keyName(estimated) }) : t('Automatic')}
              </option>
              {[false, true].flatMap((minor) =>
                Array.from({ length: 12 }, (_, root) => (
                  <option key={`${root}${minor}`} value={`${root}${minor ? 'm' : ''}`}>
                    {keyName({ root, minor })}
                  </option>
                )),
              )}
            </select>
          </label>
        </div>
      )}

      {setup && (
        <div className="solo-list">
          {setup.sections.length === 0 && (
            <p className="analysis-hint">{t('No solo found in this track.')}</p>
          )}
          {setup.sections.map((section) => {
            const span = sectionTimes(doc, section);
            const start = toMedia(span.start),
              end = toMedia(span.end);
            return (
              <Fragment key={section.id}>
                <div className="solo-row">
                  <input
                    aria-label={t('Name')}
                    value={section.name ?? ''}
                    placeholder={sectionName(setup, { ...section, name: '' })}
                    disabled={disabled}
                    onChange={(event) =>
                      onChange({
                        ...setup,
                        sections: setup.sections.map((item) =>
                          item.id === section.id ? { ...item, name: event.target.value } : item,
                        ),
                      })
                    }
                  />
                  <span>{t('Bars {from}–{to}', { from: section.from, to: section.to })}</span>
                  <span className="muted">{t('{n} bars', { n: section.to - section.from + 1 })}</span>
                  <span className="muted">
                    {formatTime(start)} – {formatTime(end)}
                  </span>
                  <span className="solo-row-actions">
                    <button
                      className="button subtle small"
                      disabled={disabled || !(end > start)}
                      onClick={() => onLoop(start, end, sectionName(setup, section))}
                    >
                      <Repeat2 size={14} /> {t('Save as loop')}
                    </button>
                    <button
                      className="button subtle small"
                      aria-expanded={split === section.id}
                      title={t('The pieces for learning the solo by ear')}
                      onClick={() => setSplit(split === section.id ? null : section.id)}
                    >
                      <Scissors size={14} /> {t('Pieces')}
                    </button>
                    <button
                      className="button subtle small"
                      aria-label={t('Remove')}
                      title={t('Remove')}
                      disabled={disabled}
                      onClick={() =>
                        onChange({
                          ...setup,
                          sections: setup.sections.filter((item) => item.id !== section.id),
                        })
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </span>
                </div>
                {split === section.id && (
                  <SoloCuts
                    doc={doc}
                    track={setup.track}
                    section={section}
                    disabled={disabled}
                    onChange={(cuts) => {
                      const { cuts: _before, ...rest } = section;
                      onChange({
                        ...setup,
                        sections: setup.sections.map((item) =>
                          item.id === section.id ? (cuts ? { ...rest, cuts } : rest) : item,
                        ),
                      });
                    }}
                  />
                )}
              </Fragment>
            );
          })}
          {short.map((run) => (
            <div key={`short-${run.from}`} className="solo-row short">
              <span>
                {run.from === run.to
                  ? t('Bar {bar}: shorter than the shortest solo, not taken over', { bar: run.from })
                  : t('Bars {from}–{to}: shorter than the shortest solo, not taken over', run)}
              </span>
              <button className="button subtle small" disabled={disabled} onClick={() => addSection(run)}>
                {t('Take over anyway')}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
