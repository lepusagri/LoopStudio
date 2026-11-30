import { defaultCountIn, type CountInSettings } from './countIn';
import {
  defaultSpeedTrainer,
  MAX_SPEED,
  MIN_SPEED,
  normalizeSpeedTrainer,
  type SpeedTrainer,
} from './speedTrainer';
import { t } from './i18n';

/** Practice settings stored with a loop: restored when the loop is chosen again. */
export type LoopPractice = {
  /** Playback tempo as rate (1 = original). With the trainer on, its start tempo is used instead. */
  speed: number;
  /** Pitch shift in semitones (audio engine). */
  semitones: number;
  trainer: SpeedTrainer;
  countIn: CountInSettings;
};

export type PracticeState = {
  speed: number;
  semitones: number;
  trainer: SpeedTrainer;
  countIn: CountInSettings;
};

const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const round = (value: number) => Math.round(value * 100) / 100;

/** Fine tuning of a recording: whole cents from −50 to 50. */
export function clampCents(value: number): number {
  return Number.isFinite(value) ? Math.round(Math.min(50, Math.max(-50, value))) : 0;
}

/** Validates stored or imported settings; returns undefined when nothing usable is there. */
export function normalizeLoopPractice(value: unknown): LoopPractice | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Partial<Record<keyof LoopPractice, unknown>>;
  const trainer = (v.trainer && typeof v.trainer === 'object' ? v.trainer : {}) as Partial<SpeedTrainer>,
    countIn = (v.countIn && typeof v.countIn === 'object' ? v.countIn : {}) as Partial<CountInSettings>;
  return {
    speed: round(Math.min(MAX_SPEED, Math.max(MIN_SPEED, finite(v.speed, 1)))),
    semitones: Math.round(Math.min(12, Math.max(-12, finite(v.semitones, 0)))),
    trainer: normalizeSpeedTrainer({
      enabled: trainer.enabled === true,
      start: finite(trainer.start, defaultSpeedTrainer.start),
      target: finite(trainer.target, defaultSpeedTrainer.target),
      step: finite(trainer.step, defaultSpeedTrainer.step),
      every: finite(trainer.every, defaultSpeedTrainer.every),
    }),
    countIn: {
      enabled: countIn.enabled === true,
      bars: Math.round(Math.min(2, Math.max(1, finite(countIn.bars, defaultCountIn.bars)))),
    },
  };
}

/**
 * Settings to store for the current state. While the trainer runs, the tempo keeps rising;
 * the loop keeps its previous fixed tempo and the trainer restarts at its start tempo instead.
 */
export function practiceFromState(state: PracticeState, previous?: LoopPractice): LoopPractice {
  return normalizeLoopPractice({
    speed: state.trainer.enabled ? (previous?.speed ?? 1) : state.speed,
    semitones: state.semitones,
    trainer: state.trainer,
    countIn: state.countIn,
  })!;
}

/** The player state a chosen loop starts with. */
export function stateFromPractice(practice: LoopPractice): PracticeState {
  return {
    speed: practice.trainer.enabled ? practice.trainer.start : practice.speed,
    semitones: practice.semitones,
    trainer: practice.trainer,
    countIn: practice.countIn,
  };
}

export function samePractice(a: LoopPractice | undefined, b: LoopPractice | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.speed === b.speed &&
    a.semitones === b.semitones &&
    a.countIn.enabled === b.countIn.enabled &&
    a.countIn.bars === b.countIn.bars &&
    (Object.keys(a.trainer) as (keyof SpeedTrainer)[]).every((key) => a.trainer[key] === b.trainer[key])
  );
}

/** Short summary for the loop list, e.g. "70 → 100 % · −2 st · Count-in"; empty for defaults. */
export function practiceSummary(practice: LoopPractice | undefined): string {
  if (!practice) return '';
  const percent = (rate: number) => Math.round(rate * 100);
  const parts: string[] = [];
  if (practice.trainer.enabled)
    parts.push(`${percent(practice.trainer.start)} → ${percent(practice.trainer.target)} %`);
  else if (practice.speed !== 1) parts.push(`${percent(practice.speed)} %`);
  if (practice.semitones)
    parts.push(`${practice.semitones > 0 ? '+' : '−'}${Math.abs(practice.semitones)} ${t('st')}`);
  if (practice.countIn.enabled) parts.push(t('Count-in'));
  return parts.join(' · ');
}
