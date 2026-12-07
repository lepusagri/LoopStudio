import { setJamMuted, setJamOptions, useJamSession } from './jam';
import { t } from './i18n';

/** The other side of a jam session as a mixer row: level, mute and whether the song goes along. */
export function JamMixer() {
  const jam = useJamSession();
  if (jam.session == null) return null;
  const { options, muted } = jam;
  const name = t('Other side');
  return (
    <section className="stem-mixer jam-mixer" aria-label={name}>
      <div className="side-section-heading">
        <strong>{name}</strong>
        <small>{jam.status?.connected ? t('connected') : t('not connected')}</small>
      </div>
      <div className="stem-list">
        <div className={`stem-row ${muted ? 'silent' : ''}`}>
          <span className="stem-name">
            <span className="stem-dot jam" aria-hidden="true" />
            <span className="stem-label">{name}</span>
          </span>
          <input
            className="stem-fader"
            type="range"
            aria-label={t('Volume {name}', { name })}
            title={`${Math.round(options.gain * 100)} %`}
            min="0"
            max="2"
            step=".01"
            value={options.gain}
            onChange={(e) => void setJamOptions({ gain: +e.target.value })}
          />
          <button
            className={`mix-button mute ${muted ? 'on' : ''}`}
            aria-label={t('Mute {name}', { name })}
            aria-pressed={muted}
            onClick={() => void setJamMuted(!muted)}
          >
            M
          </button>
        </div>
      </div>
      <button
        className={`button subtle small jam-send-song ${options.sendSong ? 'selected' : ''}`}
        aria-pressed={options.sendSong}
        title={t('Send the song along with your playing (for lessons)')}
        onClick={() => void setJamOptions({ sendSong: !options.sendSong })}
      >
        {t('Send song along')}
      </button>
    </section>
  );
}
