import { formatTime } from './music';
import { hasDetectedNotes, type AnalysisResult, type StemLevel } from './analysis';
import { t } from './i18n';
export function StemMixer({
  result,
  selected,
  mixing,
  levels,
  onMix,
  onSelect,
  onChange,
  selectionChanged,
  onDetectNotes,
}: {
  result: AnalysisResult;
  selected: number | null;
  mixing: boolean;
  levels: Record<number, StemLevel>;
  onMix: (mixing: boolean) => void;
  onSelect: (id: number) => void;
  onChange: (id: number, patch: Partial<StemLevel>) => void;
  selectionChanged: boolean;
  /** Offered while the tracks were only separated, without note detection. */
  onDetectNotes?: () => void;
}) {
  const audioOnly = !hasDetectedNotes(result);
  return (
    <section className="instrument-card stem-mixer" aria-label={t('Track mixer')}>
      <div className="mix-heading">
        <div>
          <strong>{t('Track mixer')}</strong>
          <small className="mixer-description">
            {formatTime(result.start)}–{formatTime(result.end)}
            {selectionChanged ? ` · ${t('different passage than A/B')}` : ''}
          </small>
        </div>
        <div className="tabs">
          <button className={!mixing ? 'active' : ''} onClick={() => onMix(false)}>
            {t('Original')}
          </button>
          <button className={mixing ? 'active' : ''} onClick={() => onMix(true)}>
            {t('Hear tracks')}
          </button>
        </div>
      </div>
      {audioOnly && (
        <p className="mixer-audio-only">
          {t('Audio tracks only, no notes yet. Notes come from step 2 “Detect notes”.')}
          {onDetectNotes && (
            <button className="button subtle small" onClick={onDetectNotes}>
              {t('Detect notes')}
            </button>
          )}
        </p>
      )}
      <div className="stem-grid">
        {result.stems.map((stem) => {
          const level = levels[stem.id] ?? { muted: false, solo: false, volume: 1 };
          return (
            <div key={stem.id} className={`stem-row ${selected === stem.id ? 'chosen' : ''}`}>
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
                <span className={`stem-dot ${stem.source}`} />
                <span>
                  <strong>{stem.name}</strong>
                  <small className="stem-note-count">
                    {audioOnly
                      ? t('Audio track')
                      : t('{count} notes · analysis', { count: stem.notes.length })}
                  </small>
                </span>
              </button>
              <button
                className={`mix-button ${level.muted ? 'on' : ''}`}
                aria-label={t('Mute {name}', { name: stem.name })}
                aria-pressed={level.muted}
                onClick={() => {
                  onChange(stem.id, { muted: !level.muted });
                  onMix(true);
                }}
              >
                M
              </button>
              <button
                className={`mix-button ${level.solo ? 'on' : ''}`}
                aria-label={t('Solo {name}', { name: stem.name })}
                aria-pressed={level.solo}
                onClick={() => {
                  onChange(stem.id, { solo: !level.solo });
                  onMix(true);
                }}
              >
                S
              </button>
              <input
                className="stem-fader"
                type="range"
                aria-label={t('Volume {name}', { name: stem.name })}
                aria-orientation="horizontal"
                min="0"
                max="1"
                step=".01"
                value={level.volume}
                onChange={(e) => {
                  onChange(stem.id, { volume: +e.target.value });
                  onMix(true);
                }}
              />
              <span className="stem-level">{Math.round(level.volume * 100)} %</span>
            </div>
          );
        })}
      </div>
      {result.stems.find((s) => s.id === selected)?.warning && (
        <p className="analysis-hint mixer-description">
          {result.stems.find((s) => s.id === selected)?.warning}
        </p>
      )}
    </section>
  );
}
