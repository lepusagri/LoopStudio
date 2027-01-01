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
/** So many pictures are judged together, by the one in the middle: single hitches do not count. */
const PICTURES = 45;
/** So many judgements in a row it takes to get coarser, and to give up. */
const SURE = 2,
  CERTAIN = 4;

export type LadderOptions = {
  /** Where on the ladder from fine to coarse it starts, and where it goes to. */
  step?: number;
  onStep?: (to: number) => void;
  /** This computer is too slow even for the coarsest picture: so many a second. */
  onSlow?: (pictures: number) => void;
};

/** `resize`: the picture has to be set up for another rung. */
export function createLadder({ step: begin = 0, onStep, onSlow }: LadderOptions, resize: () => void) {
  const first = Math.min(begin, LADDER.length - 1);
  let step = first,
    last = 0,
    rests = 20,
    gaps: number[] = [],
    slow = 0;
  /** How long a picture took on the first rung. */
  let atFirst: number | null = null,
    settled = false;
  function to(next: number) {
    step = next;
    onStep?.(step);
    resize();
    rests = 25;
  }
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
      rests = pictures;
      gaps = [];
    },
    /** Called for every picture (s). Too few for a while, and they become coarser. */
    watch(time: number) {
      const gap = time - last;
      last = time;
      // Behind another window or with the screen off the system lets only few pictures through.
      if (document.hidden || !document.hasFocus()) {
        rests = Math.max(rests, 10);
        gaps = [];
        slow = 0;
        return;
      }
      if (rests-- > 0) return;
      gaps.push(gap);
      // Where a picture takes long, fewer have to do.
      if (gaps.length < PICTURES && (gaps.length < 8 || gaps.reduce((sum, one) => sum + one, 0) < 4)) return;
      const middle = gaps.sort((a, b) => a - b)[gaps.length >> 1];
      gaps = [];
      rests = 0;
      const coarsest = step === LADDER.length - 1;
      if (!coarsest && !settled) {
        slow = middle > SLOW ? slow + 1 : 0;
        if (slow < SURE) return;
        atFirst ??= middle;
        slow = 0;
        to(step + 1);
      } else if (middle > HOPELESS) {
        if (++slow >= CERTAIN) onSlow?.(Math.round(1 / middle));
      } else {
        slow = 0;
        if (settled || atFirst === null || middle < atFirst * 0.9) return;
        // Something else sets the pace, such as a screen with 30 pictures a second: then rather fine.
        settled = true;
        to(first);
      }
    },
  };
}
