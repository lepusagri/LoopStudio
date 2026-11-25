import { AudioLines } from 'lucide-react';
import type { EngineStatus } from './useMediaPlayer';
import { t } from './i18n';

type Props = {
  enabled: boolean;
  status: EngineStatus;
  semitones: number;
  onEnabled: (enabled: boolean) => void;
  onSemitones: (semitones: number) => void;
};

const SEMITONES = Array.from({ length: 25 }, (_, i) => i - 12);
const label = (value: number) =>
  value === 0 ? t('Original') : `${value > 0 ? '+' : '−'}${Math.abs(value)} ${t('st')}`;

/** Switches the audio engine (gapless loop, transposition) and sets the pitch shift. */
export function PlaybackEngineControls({ enabled, status, semitones, onEnabled, onSemitones }: Props) {
  const ready = status.state === 'ready';
  return (
    <div className="speed-trainer">
      <label
        className="trainer-toggle"
        title={t('Sound through the audio engine: gapless loop, adjustable pitch')}
      >
        <input type="checkbox" checked={enabled} onChange={(event) => onEnabled(event.target.checked)} />
        <AudioLines size={15} /> {t('Audio engine (beta)')}
      </label>
      <label className="trainer-field" title={t('Pitch in semitones, e.g. −1 for songs in E♭ tuning')}>
        <span>{t('Pitch')}</span>
        <select
          value={semitones}
          disabled={!ready}
          onChange={(event) => onSemitones(Number(event.target.value))}
        >
          {SEMITONES.map((value) => (
            <option key={value} value={value}>
              {label(value)}
            </option>
          ))}
        </select>
      </label>
      <span className={status.state === 'error' ? 'engine-error' : 'muted'} role="status">
        {status.state === 'off' &&
          (enabled ? t('No recording loaded.') : t('Off: loop through the player, fixed pitch.'))}
        {status.state === 'loading' && t('Preparing the recording for the audio engine …')}
        {status.state === 'ready' && t('On: gapless loop, adjustable pitch.')}
        {status.state === 'error' &&
          t('Not available: {reason} Playback runs through the player.', { reason: status.message })}
      </span>
    </div>
  );
}
