/** Raises the playback tempo step by step while a passage loops. */
export type SpeedTrainer = {
  enabled: boolean;
  /** Tempo when the trainer starts, as playback rate (0.7 = 70 %). */
  start: number;
  /** Tempo the trainer stops at. */
  target: number;
  /** Increase per step, as playback rate (0.05 = 5 percentage points). */
  step: number;
  /** Number of completed passes per step. */
  every: number;
};

export const defaultSpeedTrainer: SpeedTrainer = {
  enabled: false,
  start: 0.7,
  target: 1,
  step: 0.05,
  every: 2,
};

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 2;
const BASE_SPEEDS = [0.25, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 2];

const round = (rate: number) => Math.round(rate * 100) / 100;
const clamp = (rate: number) => Math.min(MAX_SPEED, Math.max(MIN_SPEED, rate));

/** Tempo after `passes` completed loop passes, given the tempo before this pass. */
export function speedAfterPass(trainer: SpeedTrainer, speed: number, passes: number): number {
  if (!trainer.enabled || passes <= 0 || passes % Math.max(1, Math.round(trainer.every)) !== 0) return speed;
  const target = clamp(trainer.target);
  if (speed >= target) return speed;
  return Math.min(target, round(speed + Math.max(0.01, trainer.step)));
}

/** Keeps the settings consistent: start ≤ target, values within the player's range. */
export function normalizeSpeedTrainer(trainer: SpeedTrainer): SpeedTrainer {
  const start = round(clamp(trainer.start));
  const target = round(Math.max(start, clamp(trainer.target)));
  return {
    enabled: trainer.enabled,
    start,
    target,
    step: round(Math.min(0.5, Math.max(0.01, trainer.step))),
    every: Math.min(20, Math.max(1, Math.round(trainer.every))),
  };
}

/** Tempo choices for the select, including the current tempo if the trainer set an in-between value. */
export function speedOptions(current: number): number[] {
  return [...new Set([...BASE_SPEEDS, round(current)])].sort((a, b) => a - b);
}
