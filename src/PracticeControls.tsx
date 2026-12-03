import { AudioLines, Gauge, Minus, Plus, Timer } from 'lucide-react';
import type { CountInSettings } from './countIn';
import type { EngineStatus } from './useMediaPlayer';
import { MAX_SPEED, MIN_SPEED, normalizeSpeedTrainer, speedOptions, type SpeedTrainer } from './speedTrainer';
import { t } from './i18n';

type Props = {
  speed: number;
  onSpeed: (speed: number) => void;
  trainer: SpeedTrainer;
  passes: number;
  loopValid: boolean;
  onTrainer: (trainer: SpeedTrainer) => void;
  engineEnabled: boolean;
  engine: EngineStatus;
  semitones: number;
  /** Only where there are no settings (browser clients); elsewhere it lives in Settings › Playback. */
  onEngineEnabled?: (enabled: boolean) => void;
  onSemitones: (semitones: number) => void;
  /** Fine tuning of the recording in cents (stored with the song). */
  cents: number;
  onCents: (cents: number) => void;
  countIn: CountInSettings;
  /** Loop tempo in BPM, if known. */
  bpm: number | null;
  beatsPerBar: number;
  counting: boolean;
  onCountIn: (settings: CountInSettings) => void;
};

const percent = (rate: number) => Math.round(rate * 100);
const SEMITONES = Array.from({ length: 25 }, (_, i) => i - 12);

export const semitoneLabel = (value: number) =>
  value === 0 ? t('Original') : `${value > 0 ? '+' : '−'}${Math.abs(value)} ${t('st')}`;

/** Next tempo in 5 % steps, snapping in-between values to the grid. */
export function stepSpeed(speed: number, direction: 1 | -1): number {
  const grid = Math.round(speed * 20) / 20;
  const next =
    Math.abs(grid - speed) > 0.001 && Math.sign(grid - speed) === direction ? grid : grid + direction * 0.05;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(next * 100) / 100));
}

/** Tempo, pitch with fine tuning, speed trainer and count-in; details below. The audio engine itself
 * is switched in Settings › Playback. */
export function PracticeControls(props: Props) {
  const { speed, trainer, engine, semitones, countIn, bpm } = props;
  const engineReady = engine.state === 'ready';
  const updateTrainer = (change: Partial<SpeedTrainer>) =>
    props.onTrainer(normalizeSpeedTrainer({ ...trainer, ...change }));
  const number = (label: string, value: number, min: number, max: number, set: (value: number) => void) => (
    <label className="trainer-field">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        disabled={!props.loopValid}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) set(next);
        }}
      />
    </label>
  );
  const trainerDone = trainer.enabled && speed >= trainer.target;
  const pitchHint = engineReady
    ? t('Pitch in semitones, e.g. −1 for songs in E♭ tuning')
    : props.onEngineEnabled
      ? t('Turn on the audio engine to change the pitch.')
      : t('Turn on the audio engine under Settings › Playback to change the pitch.');
  return (
    <div className="practice-controls">
      <div className="practice-row">
        <div className="stepper" role="group" aria-label={t('Tempo')}>
          <span className="stepper-label">{t('Tempo')}</span>
          <button
            aria-label={t('Slower')}
            disabled={speed <= MIN_SPEED}
            onClick={() => props.onSpeed(stepSpeed(speed, -1))}
          >
            <Minus size={16} />
          </button>
          <select
            aria-label={t('Playback speed')}
            value={speed}
            onChange={(event) => props.onSpeed(+event.target.value)}
          >
            {speedOptions(speed).map((rate) => (
              <option key={rate} value={rate}>
                {percent(rate)} %
              </option>
            ))}
          </select>
          <button
            aria-label={t('Faster')}
            disabled={speed >= MAX_SPEED}
            onClick={() => props.onSpeed(stepSpeed(speed, 1))}
          >
            <Plus size={16} />
          </button>
        </div>
        <div className="stepper" role="group" aria-label={t('Pitch')} title={pitchHint}>
          <span className="stepper-label">{t('Pitch')}</span>
          <button
            aria-label={t('Pitch down')}
            disabled={!engineReady || semitones <= -12}
            onClick={() => props.onSemitones(semitones - 1)}
          >
            <Minus size={16} />
          </button>
          <select
            aria-label={t('Pitch')}
            value={semitones}
            disabled={!engineReady}
            onChange={(event) => props.onSemitones(Number(event.target.value))}
          >
            {SEMITONES.map((value) => (
              <option key={value} value={value}>
                {semitoneLabel(value)}
              </option>
            ))}
          </select>
          <button
            aria-label={t('Pitch up')}
            disabled={!engineReady || semitones >= 12}
            onClick={() => props.onSemitones(semitones + 1)}
          >
            <Plus size={16} />
          </button>
        </div>
        <div
          className="fine-tuning"
          title={
            engineReady
              ? t(
                  'For recordings not tuned to A = 440 Hz. Applies to the original and the tracks; stored with the song.',
                )
              : pitchHint
          }
        >
          <label className="trainer-field">
            <span>{t('Fine tuning')}</span>
            <input
              type="range"
              min={-50}
              max={50}
              step={1}
              value={props.cents}
              disabled={!engineReady}
              onChange={(event) => props.onCents(Number(event.target.value))}
            />
          </label>
          <span className="muted">
            {t('{cents} cents', {
              cents: props.cents > 0 ? `+${props.cents}` : props.cents < 0 ? `−${-props.cents}` : '0',
            })}
          </span>
          {props.cents !== 0 && (
            <button className="button subtle" onClick={() => props.onCents(0)}>
              {t('Reset')}
            </button>
          )}
        </div>
        <button
          className="practice-chip"
          aria-pressed={trainer.enabled}
          disabled={!props.loopValid}
          title={
            props.loopValid ? t('Raise the tempo step by step with each loop pass') : t('Set A and B first.')
          }
          onClick={() => updateTrainer({ enabled: !trainer.enabled })}
        >
          <Gauge size={16} /> {t('Speed trainer')}
          <small>
            {trainer.enabled ? `${percent(trainer.start)} → ${percent(trainer.target)} %` : t('off')}
          </small>
        </button>
        <button
          className="practice-chip"
          aria-pressed={countIn.enabled}
          disabled={!bpm}
          title={
            bpm
              ? t('Count in at the loop tempo before playback starts')
              : t('Loop tempo unknown: save the loop and enter or detect it in the rhythm section.')
          }
          onClick={() => props.onCountIn({ ...countIn, enabled: !countIn.enabled })}
        >
          <Timer size={16} /> {t('Count-in')}
          <small>
            {countIn.enabled
              ? countIn.bars === 1
                ? t('1 bar')
                : t('{count} bars', { count: countIn.bars })
              : t('off')}
          </small>
        </button>
        {props.onEngineEnabled && (
          <button
            className="practice-chip"
            aria-pressed={props.engineEnabled}
            title={t('Sound through the audio engine: gapless loop, adjustable pitch')}
            onClick={() => props.onEngineEnabled?.(!props.engineEnabled)}
          >
            <AudioLines size={16} /> {t('Audio engine (beta)')}
            <small>{props.engineEnabled ? t('on') : t('off')}</small>
          </button>
        )}
        <span className={`practice-status ${engine.state === 'error' ? 'engine-error' : ''}`} role="status">
          {props.counting
            ? t('Counting in …')
            : engine.state === 'loading'
              ? t('Preparing the recording for the audio engine …')
              : engine.state === 'error'
                ? t('Not available: {reason} Playback runs through the player.', {
                    reason: engine.message,
                  })
                : engine.state === 'ready'
                  ? t('On: gapless loop, adjustable pitch.')
                  : props.engineEnabled
                    ? t('No recording loaded.')
                    : t('Off: loop through the player, fixed pitch.')}
        </span>
      </div>
      {trainer.enabled && (
        <div className="practice-detail">
          {number(t('Start %'), percent(trainer.start), 25, 200, (v) => updateTrainer({ start: v / 100 }))}
          {number(t('Target %'), percent(trainer.target), 25, 200, (v) => updateTrainer({ target: v / 100 }))}
          {number('+ %', percent(trainer.step), 1, 50, (v) => updateTrainer({ step: v / 100 }))}
          {number(t('every … passes'), trainer.every, 1, 20, (v) => updateTrainer({ every: v }))}
          <span className="trainer-status" role="status">
            {trainerDone ? t('Target tempo reached') : t('Pass {passes}', { passes: props.passes })} ·{' '}
            {percent(speed)} %
          </span>
        </div>
      )}
      {countIn.enabled && bpm && (
        <div className="practice-detail">
          <label className="trainer-field">
            <span>{t('Bars')}</span>
            <select
              value={countIn.bars}
              onChange={(event) => props.onCountIn({ ...countIn, bars: Number(event.target.value) })}
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
            </select>
          </label>
          <span className="muted">
            {t('{bpm} BPM · {beats} beats per bar', { bpm: Math.round(bpm), beats: props.beatsPerBar })}
          </span>
        </div>
      )}
    </div>
  );
}
