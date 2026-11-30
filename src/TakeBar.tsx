import { Star, Trash2, Headphones } from 'lucide-react';
import type { Takes } from './takes';
import { t } from './i18n';

type Props = {
  takes: Takes;
  /** Whether the chosen take can be heard now (played at this tempo and pitch). */
  audible: boolean;
  looped: boolean;
  /** Clicks left in a running count-in. */
  countIn: number;
};

/** The takes of the current loop under the loop bar: choose, mark good, delete, hear alone. */
export function TakeBar({ takes, audible, looped, countIn }: Props) {
  const { take, recording } = takes;
  return (
    <div className={`take-bar ${recording ? 'recording' : ''}`}>
      <span className="take-label">{looped ? t('Takes in this loop') : t('Takes without loop')}</span>
      {recording ? (
        <span className="take-status" role="status">
          <span className="take-dot" aria-hidden="true" />
          {countIn > 0
            ? t('Count-in … {beats}', { beats: countIn })
            : t('Recording · take {number}', { number: takes.takes.length + 1 })}
          {recording.inputs.map((input, i) => (
            <span key={input.input} className="take-meter" title={input.name}>
              <small>{input.name}</small>
              <span className="take-meter-bar">
                <span style={{ width: `${Math.min(100, Math.sqrt(takes.levels[i] ?? 0) * 100)}%` }} />
              </span>
            </span>
          ))}
        </span>
      ) : null}
      <span className="take-list" role="listbox" aria-label={t('Takes')}>
        {takes.takes.map((item, index) => (
          <button
            key={item.id}
            role="option"
            aria-selected={take?.id === item.id}
            className={`take-chip ${take?.id === item.id ? 'selected' : ''}`}
            title={t('Take {number} · {tempo} %', {
              number: index + 1,
              tempo: Math.round(item.tempo * 100),
            })}
            onClick={() => takes.choose(take?.id === item.id ? null : item.id)}
          >
            {index + 1}
            {item.good && <Star size={11} fill="currentColor" aria-label={t('good')} />}
          </button>
        ))}
        {!takes.takes.length && !recording && (
          <small className="muted">{t('No takes yet. ● records, after a count-in.')}</small>
        )}
      </span>
      {take && !recording && (
        <span className="take-actions">
          <button
            className={`button subtle small ${take.good ? 'selected' : ''}`}
            aria-pressed={take.good}
            title={t('Good takes always stay; of the others the last ten per loop.')}
            onClick={() => void takes.markGood(take.id, !take.good)}
          >
            <Star size={13} /> {t('Good')}
          </button>
          <button className="button subtle small" onClick={() => void takes.remove(take.id)}>
            <Trash2 size={13} /> {t('Delete')}
          </button>
          <button
            className={`button subtle small ${takes.alone ? 'selected' : ''}`}
            aria-pressed={takes.alone}
            onClick={() => takes.setAlone(!takes.alone)}
          >
            <Headphones size={13} /> {t('Take alone')}
          </button>
          {!audible && (
            <small className="muted">
              {t('Played at {tempo} %{pitch}: set that to hear it.', {
                tempo: Math.round(take.tempo * 100),
                pitch:
                  Math.abs(take.semitones) > 0.005
                    ? ` / ${take.semitones > 0 ? '+' : ''}${take.semitones.toFixed(2).replace(/\.?0+$/, '')} ${t('st')}`
                    : '',
              })}
            </small>
          )}
        </span>
      )}
    </div>
  );
}
