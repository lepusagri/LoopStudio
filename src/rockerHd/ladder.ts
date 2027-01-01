/** How finely a computer can draw the high graphics: where it is too slow, the picture gets coarser. */
import type { Fineness } from './pipeline';

/** From fine to coarse. */
const LADDER: Fineness[] = [
  { scale: 1, steps: 30, samples: 4, crowd: 1 },
  { scale: 0.85, steps: 22, samples: 4, crowd: 0.8 },
  { scale: 0.7, steps: 16, samples: 2, crowd: 0.6 },
  { scale: 0.52, steps: 12, samples: 0, crowd: 0.4 },
];
/** More pixels than this bring nothing but work. */
const PIXELS = 2560 * 1440;
/** Pictures a second below which it gets coarser. */
const SLOW = 1 / 38;
/** And below which even the coarsest picture is no fun. */
const HOPELESS = 1 / 24;

export type LadderOptions = {
  /** Where on the ladder from fine to coarse it starts, and where it goes to. */
  step?: number;
  onStep?: (to: number) => void;
  /** This computer is too slow even for the coarsest picture. */
  onSlow?: () => void;
};

/** `resize`: the picture has to be set up for another rung. */
export function createLadder({ step: begin = 0, onStep, onSlow }: LadderOptions, resize: () => void) {
  let step = Math.min(begin, LADDER.length - 1),
    last = 0,
    pace = { seen: -20, time: 0, stuck: 0 };
  return {
    get rung() {
      return LADDER[step];
    },
    /** Pixels of a picture that is shown so large. */
    pixels(wide: number, high: number): [number, number] {
      const sharp =
        Math.min(window.devicePixelRatio || 1, Math.sqrt(PIXELS / (wide * high))) * LADDER[step].scale;
      return [Math.round(wide * sharp), Math.round(high * sharp)];
    },
    /** The next pictures take longer and say nothing. */
    rest(pictures: number) {
      pace = { seen: -pictures, time: 0, stuck: 0 };
    },
    /** Called for every picture (s). Too few for a while, and they become coarser. */
    watch(time: number) {
      const gap = time - last;
      last = time;
      if (document.hidden) return;
      // One long pause may be anything, one after the other is this picture.
      pace.stuck = gap > 1 ? pace.stuck + 1 : 0;
      if (gap > 1 ? pace.stuck < 4 : ++pace.seen < 1) return;
      pace.time += gap;
      if (pace.time < 1.6) return;
      const mean = pace.stuck ? gap : pace.time / pace.seen;
      pace = { seen: 0, time: 0, stuck: 0 };
      if (mean <= SLOW) return;
      if (step === LADDER.length - 1) {
        if (mean > HOPELESS) onSlow?.();
        return;
      }
      onStep?.(++step);
      resize();
      pace.seen = -25;
    },
  };
}
