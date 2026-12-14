import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { useChordFit } from './chordFit';
import { barIndexAt, type ChartBar } from './barChart';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { t } from './i18n';

type Props = {
  chart: ChartBar[];
  clock: PlaybackClock;
  /** Recording time → score time (the chart is in score time). */
  toScore: (time: number) => number;
  /** Jumps to a score time. */
  onSeek: (scoreTime: number) => void;
  perRow: number;
  /** Shows the sung words small above each bar. */
  words: boolean;
  beatsPerBar: number;
  /**
   * Blocks that stand in place of the bars from `from` to `to` (score time), e.g. a taken-over
   * solo as notes. While one has `focus`, the chart does not scroll: the block keeps itself in view.
   */
  inserts?: ChartInsert[];
  className?: string;
};
export type PerRow = 2 | 4 | 8;
export const PER_ROW: PerRow[] = [2, 4, 8];
/** On a phone four bars to a row no longer fit their chords; two do. */
export function defaultPerRow(): PerRow {
  return typeof window !== 'undefined' && Math.min(window.innerWidth, window.innerHeight) <= 520 ? 2 : 4;
}
export const nextPerRow = (perRow: PerRow) => PER_ROW[(PER_ROW.indexOf(perRow) + 1) % PER_ROW.length];
export type ChartInsert = { key: string; from: number; to: number; focus: boolean; node: ReactNode };

/**
 * The chords bar by bar, `perRow` bars to a row, the words small above. The current bar is
 * marked with its beat; a tap on a bar jumps there. Size from `--lyrics-size`.
 */
export function BarChartView({
  chart,
  clock,
  toScore,
  onSeek,
  perRow,
  words,
  beatsPerBar,
  inserts = [],
  className = '',
}: Props) {
  const time = toScore(usePlaybackTime(clock));
  const current = barIndexAt(chart, time);
  // Rows of `perRow` bars; a block takes the place of its bars, and the rows begin anew after it.
  type Row = { bars: { bar: ChartBar; index: number }[]; insert?: ChartInsert };
  const rows: Row[] = [];
  let open: Row | null = null;
  chart.forEach((bar, index) => {
    const mid = (bar.start + bar.end) / 2;
    const insert = inserts.find((item) => mid >= item.from && mid < item.to);
    if (insert) {
      if (rows[rows.length - 1]?.insert !== insert) rows.push({ bars: [], insert });
      open = null;
      return;
    }
    if (!open || open.bars.length >= perRow) {
      open = { bars: [] };
      rows.push(open);
    }
    open.bars.push({ bar, index });
  });
  const currentRow = Math.max(
    0,
    rows.findIndex((row) => row.bars.some((item) => item.index === current)),
  );
  const focused = inserts.find((item) => item.focus)?.key ?? '';
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    if (focused) return;
    refs.current[currentRow]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [currentRow, focused]);
  const area = useRef<HTMLElement>(null);
  useChordFit(area, [chart, perRow, words, inserts.length]);
  const showWords = words && chart.some((bar) => bar.words);
  const beats = Math.max(1, Math.min(12, beatsPerBar));

  return (
    <main
      ref={area}
      className={`bar-chart${showWords ? ' with-words' : ''} ${className}`}
      style={{ ['--bar-columns' as string]: perRow }}
    >
      {rows.map((row, r) =>
        row.insert ? (
          <Fragment key={row.insert.key}>{row.insert.node}</Fragment>
        ) : (
          <div
            key={r}
            className="bar-chart-row"
            ref={(element) => {
              refs.current[r] = element;
            }}
          >
            <span className="bar-chart-number">{row.bars[0].bar.bar}</span>
            <div className="bar-chart-bars">
              {row.bars.map(({ bar, index }) => {
                const state = index === current ? 'current' : index < current ? 'past' : 'next';
                const share =
                  state === 'current' ? Math.min(1, (time - bar.start) / (bar.end - bar.start)) : 0;
                const beat = Math.floor(share * beats);
                return (
                  <button
                    key={index}
                    className={`bar-chart-bar ${state}`}
                    aria-current={state === 'current' ? 'true' : undefined}
                    title={t('Play from bar {bar}', { bar: bar.bar })}
                    onClick={() => onSeek(bar.start)}
                  >
                    {showWords && <span className="bar-chart-words">{bar.words || '\u00a0'}</span>}
                    <span className="bar-chart-chords" data-chord-row="">
                      {bar.repeat ? (
                        <span className="repeat" aria-label={bar.chords[0].name}>
                          %
                        </span>
                      ) : (
                        bar.chords.map((chord, k) => (
                          <span key={k} data-at={chord.at} style={{ left: `${chord.at * 100}%` }}>
                            {chord.name}
                          </span>
                        ))
                      )}
                    </span>
                    <span className="bar-chart-beats" aria-hidden="true">
                      {Array.from({ length: beats }, (_, k) => (
                        <i key={k} className={state === 'current' && k <= beat ? 'on' : ''} />
                      ))}
                    </span>
                    {state === 'current' && (
                      <span className="bar-chart-progress" style={{ width: `${share * 100}%` }} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ),
      )}
    </main>
  );
}
