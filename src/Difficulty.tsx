/** How much the ear games tell about the next note, and whether the fretboard is there. */
import type { EarOptions } from './earGameState';
import { t } from './i18n';

export function Difficulty({
  value,
  onChange,
}: {
  value: EarOptions['help'];
  onChange: (value: EarOptions['help']) => void;
}) {
  return (
    <select
      className="ear-difficulty"
      aria-label={t('Difficulty')}
      title={t('Easy shows the next note on the fretboard, medium its name, hard nothing.')}
      value={value}
      onChange={(event) => onChange(event.target.value as EarOptions['help'])}
    >
      <option value="place">{t('Easy')}</option>
      <option value="names">{t('Medium')}</option>
      <option value="ear">{t('Hard')}</option>
    </select>
  );
}

export function NeckSwitch({
  on,
  needed,
  onChange,
}: {
  on: boolean;
  /** It has to stay for now. */
  needed: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="ear-neck-switch"
      aria-pressed={on || needed}
      disabled={needed}
      title={
        needed
          ? t('Here the fretboard is needed to find or tap the notes.')
          : t('Shows the fretboard under the game.')
      }
      onClick={() => onChange(!on)}
    >
      {t('Fretboard')}
    </button>
  );
}
