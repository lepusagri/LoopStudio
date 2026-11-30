import { DEFAULT_TAKE_LEVEL, type Takes } from './takes';
import { t } from './i18n';

/** The chosen take's inputs as mixer rows: volume and mute. */
export function TakeMixer({ takes }: { takes: Takes }) {
  const { take } = takes;
  if (!take) return null;
  const number = takes.takes.findIndex((item) => item.id === take.id) + 1;
  return (
    <section className="stem-mixer take-mixer" aria-label={t('Take {number}', { number })}>
      <div className="side-section-heading">
        <strong>{t('Take {number}', { number })}</strong>
        <small>{Math.round(take.tempo * 100)} %</small>
      </div>
      <div className="stem-list">
        {take.tracks.map((track) => {
          const level = takes.mix[track.input] ?? DEFAULT_TAKE_LEVEL;
          return (
            <div key={track.input} className={`stem-row ${level.muted ? 'silent' : ''}`}>
              <span className="stem-name">
                <span className="stem-dot take" aria-hidden="true" />
                <span className="stem-label">{track.name}</span>
              </span>
              <input
                className="stem-fader"
                type="range"
                aria-label={t('Volume {name}', { name: track.name })}
                title={`${Math.round(level.volume * 100)} %`}
                min="0"
                max="1"
                step=".01"
                value={level.volume}
                onChange={(e) => takes.setLevel(track.input, { volume: +e.target.value })}
              />
              <button
                className={`mix-button mute ${level.muted ? 'on' : ''}`}
                aria-label={t('Mute {name}', { name: track.name })}
                aria-pressed={level.muted}
                onClick={() => takes.setLevel(track.input, { muted: !level.muted })}
              >
                M
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
