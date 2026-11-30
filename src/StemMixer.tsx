import { RotateCcw } from 'lucide-react';
import { formatTime } from './music';
import { hasDetectedNotes, type AnalysisResult, type StemLevel } from './analysis';
import { DEFAULT_LEVEL } from './useStemMix';
import { t } from './i18n';

type Props = {
  result: AnalysisResult;
  selected: number | null;
  mixing: boolean;
  levels: Record<number, StemLevel>;
  onMix: (mixing: boolean) => void;
  onSelect: (id: number) => void;
  onChange: (id: number, patch: Partial<StemLevel>) => void;
  onReset: () => void;
  /** The separated passage differs from the current A/B loop. */
  selectionChanged: boolean;
};

/** One compact row per separated track: name (shows its notes), volume, mute and solo. */
export function StemMixer({
  result,
  selected,
  mixing,
  levels,
  onMix,
  onSelect,
  onChange,
  onReset,
  selectionChanged,
}: Props) {
  const audioOnly = !hasDetectedNotes(result);
  const anySolo = result.stems.some((stem) => levels[stem.id]?.solo);
  return (
    <section className="stem-mixer" aria-label={t('Track mixer')}>
      <div className="side-section-heading">
        <strong>{t('Track mixer')}</strong>
        <small>
          {formatTime(result.start)}–{formatTime(result.end)}
          {selectionChanged ? ` · ${t('different passage than A/B')}` : ''}
        </small>
      </div>
      <div className="mix-source" role="group" aria-label={t('Playback source')}>
        <button aria-pressed={!mixing} onClick={() => onMix(false)}>
          {t('Original')}
        </button>
        <button aria-pressed={mixing} onClick={() => onMix(true)}>
          {t('Hear tracks')}
        </button>
      </div>
      <div className="stem-list">
        {result.stems.map((stem) => {
          const level = levels[stem.id] ?? DEFAULT_LEVEL;
          const silent = level.muted || (anySolo && !level.solo);
          return (
            <div
              key={stem.id}
              className={`stem-row ${selected === stem.id ? 'chosen' : ''} ${silent ? 'silent' : ''}`}
            >
              <button
                className="stem-name"
                title={
                  audioOnly
                    ? t('{name} · audio track', { name: stem.name })
                    : (stem.warning ?? t('{name} · show notes', { name: stem.name }))
                }
                aria-pressed={selected === stem.id}
                onClick={() => onSelect(stem.id)}
              >
                <span className={`stem-dot ${stem.source}`} aria-hidden="true" />
                <span className="stem-label">{stem.name}</span>
              </button>
              <input
                className="stem-fader"
                type="range"
                aria-label={t('Volume {name}', { name: stem.name })}
                title={`${Math.round(level.volume * 100)} %`}
                min="0"
                max="1"
                step=".01"
                value={level.volume}
                onChange={(e) => onChange(stem.id, { volume: +e.target.value })}
              />
              <button
                className={`mix-button mute ${level.muted ? 'on' : ''}`}
                aria-label={t('Mute {name}', { name: stem.name })}
                aria-pressed={level.muted}
                onClick={() => onChange(stem.id, { muted: !level.muted })}
              >
                M
              </button>
              <button
                className={`mix-button solo ${level.solo ? 'on' : ''}`}
                aria-label={t('Solo {name}', { name: stem.name })}
                aria-pressed={level.solo}
                onClick={() => onChange(stem.id, { solo: !level.solo })}
              >
                S
              </button>
            </div>
          );
        })}
      </div>
      <div className="stem-mixer-footer">
        <button className="button subtle small" onClick={onReset}>
          <RotateCcw size={13} /> {t('Reset mix')}
        </button>
      </div>
      {result.stems.find((s) => s.id === selected)?.warning && (
        <p className="analysis-hint">{result.stems.find((s) => s.id === selected)?.warning}</p>
      )}
    </section>
  );
}
