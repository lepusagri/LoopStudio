import { describe, expect, it } from 'vitest';
import { normalizeSpeedTrainer, speedAfterPass, speedOptions, type SpeedTrainer } from './speedTrainer';

const trainer: SpeedTrainer = { enabled: true, start: 0.7, target: 0.85, step: 0.05, every: 2 };

describe('speed trainer', () => {
  it('raises the tempo every N passes until the target', () => {
    let speed = trainer.start;
    const tempos: number[] = [];
    for (let pass = 1; pass <= 8; pass++) {
      speed = speedAfterPass(trainer, speed, pass);
      tempos.push(speed);
    }
    expect(tempos).toEqual([0.7, 0.75, 0.75, 0.8, 0.8, 0.85, 0.85, 0.85]);
  });

  it('does nothing while disabled and never overshoots or drifts', () => {
    expect(speedAfterPass({ ...trainer, enabled: false }, 0.7, 2)).toBe(0.7);
    expect(speedAfterPass({ ...trainer, step: 0.1 }, 0.8, 2)).toBe(0.85);
    expect(speedAfterPass({ ...trainer, target: 1, step: 0.1 }, 0.7, 2)).toBe(0.8);
    expect(speedAfterPass(trainer, 0.9, 2)).toBe(0.9);
  });

  it('keeps settings in range and start below target', () => {
    expect(normalizeSpeedTrainer({ enabled: true, start: 1.2, target: 0.9, step: 0, every: 0 })).toEqual({
      enabled: true,
      start: 1.2,
      target: 1.2,
      step: 0.01,
      every: 1,
    });
    expect(normalizeSpeedTrainer({ ...trainer, start: 0.1, target: 3 })).toMatchObject({
      start: 0.25,
      target: 2,
    });
  });

  it('offers the current in-between tempo in the tempo list', () => {
    expect(speedOptions(0.85)).toContain(0.85);
    expect(speedOptions(1)).toEqual(speedOptions(1).filter((v, i, list) => list.indexOf(v) === i));
  });
});
