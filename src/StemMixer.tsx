import { formatTime } from './music';
import type { AnalysisResult, StemLevel } from './analysis';
export function StemMixer({
  result,
  selected,
  mixing,
  levels,
  onMix,
  onSelect,
  onChange,
  selectionChanged,
}: {
  result: AnalysisResult;
  selected: number | null;
  mixing: boolean;
  levels: Record<number, StemLevel>;
  onMix: (mixing: boolean) => void;
  onSelect: (id: number) => void;
  onChange: (id: number, patch: Partial<StemLevel>) => void;
  selectionChanged: boolean;
}) {
  return (
    <section className="instrument-card stem-mixer" aria-label="Spurmixer">
      <div className="mix-heading">
        <div>
          <strong>Spurmixer</strong>
          <small className="mixer-description">
            {formatTime(result.start)}–{formatTime(result.end)}
            {selectionChanged ? ' · andere Passage als A/B' : ''}
          </small>
        </div>
        <div className="tabs">
          <button className={!mixing ? 'active' : ''} onClick={() => onMix(false)}>
            Original
          </button>
          <button className={mixing ? 'active' : ''} onClick={() => onMix(true)}>
            Spuren hören
          </button>
        </div>
      </div>
      <div className="stem-grid">
        {result.stems.map((stem) => {
          const level = levels[stem.id] ?? { muted: false, solo: false, volume: 1 };
          return (
            <div key={stem.id} className={`stem-row ${selected === stem.id ? 'chosen' : ''}`}>
              <button
                className="stem-name"
                title={stem.warning ?? `${stem.name} · Noten auswählen`}
                aria-pressed={selected === stem.id}
                onClick={() => onSelect(stem.id)}
              >
                <span className={`stem-dot ${stem.source}`} />
                <span>
                  <strong>{stem.name}</strong>
                  <small className="stem-note-count">{stem.notes.length} Noten · Analyse</small>
                </span>
              </button>
              <button
                className={`mix-button ${level.muted ? 'on' : ''}`}
                aria-label={`${stem.name} stummschalten`}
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
                aria-label={`${stem.name} solo hören`}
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
                aria-label={`Lautstärke ${stem.name}`}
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
