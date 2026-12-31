import { useMemo, type KeyboardEvent, type MouseEvent } from 'react';
import { useTechniques } from './EarGame';
import { loadEarPrefs } from './earPrefs';
import type { FretPosition, Note } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { scoreBars } from './ScoreSongSync';
import { breath, cutsAt, earNotes, scoreGrid, splitSolo, type CutReason } from './soloEar';
import { sectionTimes, type SoloSection } from './soloSections';
import { t } from './i18n';

const H = 176;
/** Width of an eighth note; fast solos get more room. */
const UNIT = 17;

const reasonText = (reason: CutReason) =>
  reason === 'rest'
    ? t('Rest')
    : reason === 'long'
      ? t('Long note')
      : reason === 'bar'
        ? t('Bar line')
        : reason === 'beat'
          ? t('Beat')
          : '';

/**
 * Preparation: how a solo is split into pieces for learning it by ear. A tap between two notes
 * sets or removes a border; without borders set by hand the app splits by the rhythm.
 */
export function SoloCuts({
  doc,
  track,
  section,
  disabled,
  onChange,
}: {
  doc: ScoreDocument;
  track: number;
  section: SoloSection;
  disabled?: boolean;
  onChange: (cuts: number[] | undefined) => void;
}) {
  const grid = useMemo(() => scoreGrid(scoreBars(doc), doc.meter, doc.bpm), [doc]);
  const { from, to } = section;
  const written = useMemo(() => doc.notes.filter((note) => note.track === track), [doc.notes, track]);
  const played = useTechniques(doc, track, written);
  const reading = written.length > 0 && !played.length;
  const notes = useMemo(() => {
    const { start, end } = sectionTimes(doc, { from, to });
    // Only the rhythm counts here, not the place on the neck.
    const own = played.map((note) => ({
      ...note,
      position: note.position ?? ({ string: 0, fret: 0 } as FretPosition),
    }));
    return earNotes(own as (Note & { position: FretPosition })[], grid, start, end);
  }, [doc, played, from, to, grid]);
  const length = useMemo(() => loadEarPrefs().length, []);
  const automatic = useMemo(() => splitSolo(notes, length, grid), [notes, length, grid]);
  const cuts = section.cuts?.length ? cutsAt(notes, section.cuts) : automatic;
  if (reading) return null;
  if (notes.length < 2) return <p className="analysis-hint">{t('This solo has too few notes to split.')}</p>;

  const start = Math.floor(notes[0].at / grid.bar + 0.02) * grid.bar,
    last = notes[notes.length - 1],
    end = last.at + last.length;
  const shortest = Math.min(...notes.slice(1).map((note, i) => note.at - notes[i].at));
  const unit = Math.min(48, Math.max(UNIT, 12 / Math.max(0.1, shortest)));
  const W = Math.max(600, (end - start) * unit + 28),
    x = (units: number) => 14 + ((units - start) / (end - start)) * (W - 28);
  const pitches = notes.map((note) => note.midi),
    low = Math.min(...pitches),
    high = Math.max(...pitches);
  const bars = Array.from({ length: Math.ceil((end - start) / grid.bar) }, (_, i) => start + i * grid.bar);
  const flip = (index: number) => {
    if (disabled) return;
    const next = cuts.includes(index) ? cuts.filter((cut) => cut !== index) : [...cuts, index];
    next.sort((a, b) => a - b);
    onChange(next.join() === automatic.join() ? undefined : next.map((cut) => notes[cut].time));
  };
  const gapOf = (event: MouseEvent | KeyboardEvent) =>
    Number((event.target as Element).closest<SVGGElement>('g[data-cut]')?.dataset.cut ?? 0);
  return (
    <div className="solo-cuts">
      <p className="analysis-hint">
        {t(
          'For learning by ear: the solo is split after rests and long notes, else on bar lines and beats. Tap between two notes to set or remove a border.',
        )}
      </p>
      <div className="solo-cuts-roll">
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="group"
          aria-label={t('Pieces of the solo')}
          onClick={(event) => {
            const index = gapOf(event);
            if (index) flip(index);
          }}
          onKeyDown={(event) => {
            const index = gapOf(event);
            if (!index || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            event.stopPropagation();
            flip(index);
          }}
        >
          {cuts.map((cut, k) => {
            const final = notes[(cuts[k + 1] ?? notes.length) - 1];
            const left = x(notes[cut].at) - 3,
              width = x(final.at + final.length) - left - 1;
            const why = k ? reasonText(breath(notes, cut, grid).reason) : '';
            return (
              <g key={cut}>
                <rect
                  className={k % 2 ? 'piece odd' : 'piece'}
                  x={left}
                  y={4}
                  width={width}
                  height={H - 32}
                  rx={8}
                />
                <text className="number" x={left + 8} y={22}>
                  {k + 1}
                </text>
                {why && 34 + why.length * 7 < width && (
                  <text className="why" x={left + (k > 8 ? 32 : 22)} y={22}>
                    {why}
                  </text>
                )}
              </g>
            );
          })}
          {bars.map((bar) => (
            <g key={bar}>
              <path className="bar" d={`M${x(bar)} ${H - 24}v8`} />
              <text className="why" x={x(bar) + 5} y={H - 9}>
                {Math.round(bar / grid.bar) + 1}
              </text>
            </g>
          ))}
          {notes.map((note, i) => (
            <rect
              key={i}
              className="note"
              x={x(note.at)}
              y={36 + ((high - note.midi) / Math.max(1, high - low)) * 92}
              width={Math.max(4, x(note.at + note.length) - x(note.at) - 2)}
              height={9}
              rx={4}
            />
          ))}
          {notes.slice(1).map((note, k) => {
            const i = k + 1,
              here = x(note.at) - 2,
              on = cuts.includes(i);
            const width = Math.min(26, (here - x(notes[k].at)) * 0.5 + 8);
            return (
              <g
                key={i}
                className="gap"
                data-cut={i}
                tabIndex={disabled ? -1 : 0}
                role="button"
                aria-pressed={on}
                aria-disabled={disabled}
                aria-label={t('Border before note {n}', { n: i + 1 })}
              >
                <rect x={here - width / 2} y={4} width={width} height={H - 32} />
                {on && <path d={`M${here} 4V${H - 28}`} />}
              </g>
            );
          })}
        </svg>
      </div>
      <button
        type="button"
        className="button subtle small"
        disabled={disabled || !section.cuts?.length}
        onClick={() => onChange(undefined)}
      >
        {t('Split automatically')}
      </button>
    </div>
  );
}
