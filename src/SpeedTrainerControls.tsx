import { Gauge } from 'lucide-react';
import { normalizeSpeedTrainer, type SpeedTrainer } from './speedTrainer';
import { t } from './i18n';

type Props = {
  trainer: SpeedTrainer;
  speed: number;
  passes: number;
  disabled: boolean;
  onChange: (trainer: SpeedTrainer) => void;
};

const percent = (rate: number) => Math.round(rate * 100);

/** Settings and progress of the speed trainer below the loop bar. */
export function SpeedTrainerControls({ trainer, speed, passes, disabled, onChange }: Props) {
  const update = (change: Partial<SpeedTrainer>) =>
    onChange(normalizeSpeedTrainer({ ...trainer, ...change }));
  const number = (label: string, value: number, min: number, max: number, set: (value: number) => void) => (
    <label className="trainer-field">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) set(next);
        }}
      />
    </label>
  );
  const done = trainer.enabled && speed >= trainer.target;
  return (
    <div className="speed-trainer">
      <label className="trainer-toggle" title={t('Raise the tempo step by step with each loop pass')}>
        <input
          type="checkbox"
          checked={trainer.enabled}
          disabled={disabled}
          onChange={(event) => update({ enabled: event.target.checked })}
        />
        <Gauge size={15} /> {t('Speed trainer')}
      </label>
      {number(t('Start %'), percent(trainer.start), 25, 200, (v) => update({ start: v / 100 }))}
      {number(t('Target %'), percent(trainer.target), 25, 200, (v) => update({ target: v / 100 }))}
      {number('+ %', percent(trainer.step), 1, 50, (v) => update({ step: v / 100 }))}
      {number(t('every … passes'), trainer.every, 1, 20, (v) => update({ every: v }))}
      {trainer.enabled && (
        <span className="trainer-status" role="status">
          {done ? t('Target tempo reached') : t('Pass {passes}', { passes })} · {percent(speed)} %
        </span>
      )}
      {disabled && <span className="muted">{t('Set A and B first.')}</span>}
    </div>
  );
}
