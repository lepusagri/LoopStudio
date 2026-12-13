import { useEffect, useRef } from 'react';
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
};

/**
 * The chords bar by bar, `perRow` bars to a row, the words small above. The current bar is
 * marked with its beat; a tap on a bar jumps there. Size from `--lyrics-size`.
 */
export function BarChartView({ chart, clock, toScore, onSeek, perRow, words, beatsPerBar }: Props) {
  const time = toScore(usePlaybackTime(clock));
  const current = barIndexAt(chart, time);
  const rows: ChartBar[][] = [];
  for (let i = 0; i < chart.length; i += perRow) rows.push(chart.slice(i, i + perRow));
  const currentRow = current < 0 ? 0 : Math.floor(current / perRow);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    refs.current[currentRow]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [currentRow]);
  const showWords = words && chart.some((bar) => bar.words);
  const beats = Math.max(1, Math.min(12, beatsPerBar));

  return (
    <main
      className={`bar-chart${showWords ? ' with-words' : ''}`}
      style={{ ['--bar-columns' as string]: perRow }}
    >
      {rows.map((row, r) => (
        <div
          key={r}
          className="bar-chart-row"
          ref={(element) => {
            refs.current[r] = element;
          }}
        >
          <span className="bar-chart-number">{row[0].bar}</span>
          <div className="bar-chart-bars">
            {row.map((bar, j) => {
              const index = r * perRow + j;
              const state = index === current ? 'current' : index < current ? 'past' : 'next';
              const share = state === 'current' ? Math.min(1, (time - bar.start) / (bar.end - bar.start)) : 0;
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
                  <span className="bar-chart-chords">
                    {bar.repeat ? (
                      <span className="repeat" aria-label={bar.chords[0].name}>
                        %
                      </span>
                    ) : (
                      bar.chords.map((chord, k) => (
                        <span key={k} style={{ left: `${Math.min(80, chord.at * 100)}%` }}>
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
      ))}
    </main>
  );
}
