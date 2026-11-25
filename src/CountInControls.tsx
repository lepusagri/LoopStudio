import { Timer } from 'lucide-react';
import type { CountInSettings } from './countIn';
import { t } from './i18n';

type Props = {
  settings: CountInSettings;
  /** Loop tempo in BPM, if known. */
  bpm: number | null;
  beatsPerBar: number;
  counting: boolean;
  onChange: (settings: CountInSettings) => void;
};

/** Count-in before the loop starts, using the saved loop's tempo and meter. */
export function CountInControls({ settings, bpm, beatsPerBar, counting, onChange }: Props) {
  return (
    <div className="speed-trainer">
      <label className="trainer-toggle" title={t('Count in at the loop tempo before playback starts')}>
        <input
          type="checkbox"
          checked={settings.enabled}
          disabled={!bpm}
          onChange={(event) => onChange({ ...settings, enabled: event.target.checked })}
        />
        <Timer size={15} /> {t('Count-in')}
      </label>
      <label className="trainer-field">
        <span>{t('Bars')}</span>
        <select
          value={settings.bars}
          disabled={!bpm}
          onChange={(event) => onChange({ ...settings, bars: Number(event.target.value) })}
        >
          <option value={1}>1</option>
          <option value={2}>2</option>
        </select>
      </label>
      {bpm ? (
        <span className="muted">
          {t('{bpm} BPM · {beats} beats per bar', { bpm: Math.round(bpm), beats: beatsPerBar })}
        </span>
      ) : (
        <span className="muted">
          {t('Loop tempo unknown: save the loop and enter or detect it in the rhythm section.')}
        </span>
      )}
      {counting && (
        <span className="trainer-status" role="status">
          {t('Counting in …')}
        </span>
      )}
    </div>
  );
}
