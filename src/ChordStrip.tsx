import { chordIndexAt, chordName, type ChordEvent } from './chords';
import { t } from './i18n';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';

type Props = {
  chords: ChordEvent[];
  clock: PlaybackClock;
  /** Turns a time in the recording into the score's time. */
  toScore: (time: number) => number;
  /** Transposition of the playback (the pitch setting, whole semitones). */
  semitones: number;
  /** Capo fret: the shapes to play are written below the sounding chords. */
  capo: number;
  /** Without it, the capo is shown but cannot be changed (full screen views). */
  onCapo?: (capo: number) => void;
  /** One line only, for the full screen views. */
  compact?: boolean;
};

const AHEAD = 4;

/**
 * The current chord and the next ones, following playback, transposed with the pitch setting.
 * With a capo, the shapes to play are given too.
 */
export function ChordStrip({ chords, clock, toScore, semitones, capo, onCapo, compact }: Props) {
  const time = usePlaybackTime(clock);
  if (!chords.length) return null;
  const index = chordIndexAt(chords, toScore(time));
  const from = Math.max(0, index);
  const shown = chords.slice(from, from + AHEAD + 1);
  const label = (chord: ChordEvent) => chordName(chord, semitones);
  return (
    <div className={compact ? 'chord-strip compact' : 'chord-strip'} aria-label={t('Chords')}>
      <div className="chord-row">
        {shown.map((chord, i) => (
          <span
            key={`${chord.time}-${i}`}
            className={from + i === index ? 'chord current' : 'chord'}
            aria-current={from + i === index ? 'true' : undefined}
          >
            {label(chord)}
            {capo > 0 && <small>{chordName(chord, semitones - capo)}</small>}
          </span>
        ))}
      </div>
      {!compact && (
        <div className="chord-details">
          {semitones !== 0 && (
            <span>
              {t('Transposed {semitones} (original {chords})', {
                semitones: semitones > 0 ? `+${semitones}` : `−${-semitones}`,
                chords: shown
                  .slice(0, 4)
                  .map((chord) => chordName(chord))
                  .join(' · '),
              })}
            </span>
          )}
          {onCapo && (
            <label>
              {t('Capo')}
              <select value={capo} onChange={(event) => onCapo(Number(event.target.value))}>
                <option value={0}>{t('none')}</option>
                {Array.from({ length: 11 }, (_, i) => i + 1).map((fret) => (
                  <option key={fret} value={fret}>
                    {t('{fret}. fret', { fret })}
                  </option>
                ))}
              </select>
            </label>
          )}
          {capo > 0 && <span className="muted">{t('Small: shapes to play with the capo')}</span>}
        </div>
      )}
    </div>
  );
}
