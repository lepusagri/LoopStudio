/**
 * How the rocker moves, without a picture: where the platforms stand and how he jumps, floats, walks
 * and tumbles between them. rockerScene.ts draws it flat, rockerScene3d.ts in depth.
 */
import type { Move, RockerGame } from './rockerState';

/** In steps of a pixel of the flat picture, y counts downwards. */
export type Point = { x: number; y: number };
export type Platform = Point & { w: number; note: number };
export type Thing = Point & { note: number };
/**
 * A bend as an arrow, as in tablature: it leaves at the height of the fretted note, `long` steps
 * before the next platform, and ends `high` steps further up at the height of the bent one.
 */
export type Bend = Point & { note: number; long: number; high: number };
/** Its size in whole steps, as written in tablature. */
export const bendMark = (semitones: number) => {
  const whole = Math.floor(semitones / 2);
  return `${whole || ''}${semitones % 2 ? '½' : ''}`;
};
/** A point of the arrow; `part` counts in pitch, so that the height is true. */
export const onBend = ({ x, y, long, high }: Bend, part: number): Point => ({
  x: x + long * Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, part)) ** 2)),
  y: y - high * part,
});

/** Steps per semitone. */
const RISE = 24;
export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export const mix = (a: number, b: number, part: number) => a + (b - a) * part;
/** Always the same number between 0 and 1 for the same seed. */
export const chance = (seed: number) => {
  const value = Math.sin(seed * 127.1) * 43758.5;
  return value - Math.floor(value);
};

/** Height on the way from one point to another over a highest one (y counts downwards). */
export function arc(from: number, to: number, top: number, part: number): number {
  const up = Math.sqrt(Math.max(1, from - top)),
    down = Math.sqrt(Math.max(1, to - top)),
    peak = up / (up + down);
  return part < peak
    ? top + (from - top) * ((peak - part) / peak) ** 2
    : top + (to - top) * ((part - peak) / (1 - peak)) ** 2;
}

/** Where everything stands: later notes further right, higher ones further up. */
export function layWorld(game: RockerGame): {
  platforms: Platform[];
  monsters: Thing[];
  rings: Thing[];
  bends: Bend[];
} {
  const sorted = game.notes.map((note) => note.midi).sort((a, b) => a - b),
    middle = sorted[sorted.length >> 1] ?? 60;
  const platforms: Platform[] = [{ x: -190, w: 190, y: 0, note: -1 }];
  const monsters: Thing[] = [],
    rings: Thing[] = [],
    bends: Bend[] = [];
  let x = 45;
  game.notes.forEach((note, i) => {
    const gap = game.gapBefore(i),
      before = platforms[i];
    if (gap === 'monster') x += 112;
    if (gap === 'ring') x += 40;
    if (i && game.cuts.includes(i)) x += 26;
    const w = 54 + clamp(note.length, 1, 3) * 27,
      y = -(note.midi + (note.bend ?? 0) - middle) * RISE;
    platforms.push({ x, w, y, note: i });
    if (gap === 'monster') {
      const high = note.bend! * RISE;
      bends.push({ x: x - 116, y: y + high, long: 98, high, note: i });
      // Right below the arrow.
      monsters.push({ x: x - 56, y: y + high + 50, note: i });
    }
    if (gap === 'ring') {
      // On the way of the jump, a little before its end.
      const a = standing(before),
        b = { x: x + w * 0.42, y };
      const at = x - 43,
        part = clamp((at - a.x) / (b.x - a.x), 0.1, 0.9);
      rings.push({ x: at, y: arc(a.y, b.y, Math.min(a.y, b.y) - 62, part) - 30, note: i });
    }
    x += w + 46;
  });
  return { platforms, monsters, rings, bends };
}
export const standing = ({ x, y, w }: Platform): Point => ({ x: x + w * 0.42, y });

/** How high the jump to a note goes. */
const highOver = (game: RockerGame, note: number) => {
  const gap = game.gapBefore(note);
  return gap === 'monster' ? 84 : gap ? 62 : 46;
};

/** What the picture may add to the moves. */
export type Effects = {
  land(at: Point, hard: boolean): void;
  through(ring: Thing): void;
  burst(at: Point): void;
};

export function createActor(game: RockerGame, effects: Effects, { still }: { still: boolean }) {
  const { platforms, monsters, rings, bends } = layWorld(game);
  const end = platforms[platforms.length - 1];
  const stageX = end.x + end.w + 24;
  const hero = {
    ...standing(platforms[game.at]),
    /** Turned while tumbling (radians). */
    turn: 0,
    squash: 0,
    runs: false,
    teeters: false,
    flies: false,
    /** Over a monster, waiting for the bend. */
    floats: false,
  };
  let motion: ((time: number) => void) | null = null;
  let hover: (Point & { at: number; height: number }) | null = null;
  let last = 0;
  const actor = {
    hero,
    platforms,
    monsters,
    rings,
    bends,
    stageX,
    end,
    /** 1 right after a fall, then less. */
    shake: 0,
    /** When the party on stage began; 0 before. */
    party: 0,
    /** When a monster last snapped. */
    bites: new Map<number, number>(),
    move,
    update,
    firefly,
    /** Something quick is going on. */
    get busy() {
      return !!motion || !!hover || game.playing || actor.shake > 0 || actor.party > 0;
    },
  };

  const home = () => {
    Object.assign(hero, standing(platforms[game.at]), { turn: 0, runs: false, teeters: false });
    motion = null;
    hover = null;
    actor.party = 0;
  };
  const jump = (to: Point, seconds: number, high: number, ring?: Thing) => {
    const from = { x: hero.x, y: hero.y },
      begin = last,
      top = Math.min(from.y, to.y) - high;
    let through = false;
    hover = null;
    hero.runs = hero.teeters = false;
    hero.turn = 0;
    motion = (time) => {
      const part = clamp((time - begin) / seconds, 0, 1);
      hero.x = mix(from.x, to.x, part);
      hero.y = arc(from.y, to.y, top, part);
      if (ring && !through && hero.x > ring.x) {
        through = true;
        effects.through(ring);
      }
      if (part < 1) return;
      motion = null;
      hero.squash = 1;
      effects.land(to, true);
    };
  };
  const tumble = ({ path, first, step }: Extract<Move, { kind: 'fall' }>) => {
    const next = platforms[path[0] + 1] ?? platforms[path[0]];
    const wall = { x: next.x - 10, y: Math.max(next.y, platforms[path[0]].y) + 16 };
    let from: Point = { x: hero.x, y: hero.y },
      leg = -1,
      begin = last;
    hover = null;
    hero.runs = hero.teeters = false;
    motion = (time) => {
      // Into the gap first, then backwards over the platforms.
      const to = leg < 0 ? wall : standing(platforms[path[leg]]),
        seconds = leg < 0 ? first : step;
      const part = clamp((time - begin) / seconds, 0, 1);
      hero.x = mix(from.x, to.x, part);
      hero.y = arc(from.y, to.y, Math.min(from.y, to.y) - (leg < 0 ? 22 : 30), part);
      hero.turn = still ? 0 : leg < 0 ? -part * 0.8 : -0.8 - part * 6.28 + 0.8 * part;
      if (part < 1) return;
      from = to;
      begin += seconds;
      effects.land(to, false);
      if (++leg < path.length) return;
      motion = null;
      hero.turn = 0;
      hero.squash = 1;
    };
  };

  /** In time the rocker walks to the edge and is there when the note is due. */
  function walk(time: number, passed: number) {
    const due = game.due(time * 1000),
      here = platforms[game.at];
    hero.runs = hero.teeters = false;
    if (due === null || motion || hover || game.phase !== 'turn') return;
    const edge = here.x + here.w - 12;
    if (due > 0 && due < 1.2) {
      hero.runs = hero.x < edge - 1;
      hero.x += (edge - hero.x) * Math.min(1, passed / Math.max(due, passed));
    }
    hero.teeters = due <= 0;
  }
  function float(time: number, passed: number) {
    const note = game.notes[game.at],
      bend = bends.find((one) => one.note === game.at);
    if (game.phase !== 'hover' || !bend || !note?.bend) {
      hover = null;
      return;
    }
    if (!hover) {
      motion = null;
      hover = { x: hero.x, y: hero.y, at: time, height: 0 };
    }
    // He rides up the arrow as far as the string is bent.
    const part = clamp((time - hover.at) / 0.2, 0, 1);
    hover.height += (clamp(game.bent / note.bend, 0, 1.15) - hover.height) * Math.min(1, passed * 18);
    const goal = onBend(bend, hover.height);
    hero.x = mix(hover.x, goal.x, part);
    hero.y = mix(hover.y, goal.y, part) + Math.sin(time * 9) * 1.2;
  }

  /** The light that jumps ahead while listening. */
  function firefly(time: number): Point | null {
    const { ahead } = game;
    if (!ahead.length) return null;
    const next = ahead.findIndex((stop) => stop.at / 1000 > time),
      past = ahead[(next < 0 ? ahead.length : next) - 1],
      to = next < 0 ? undefined : ahead[next];
    const bend = past && bends.find((one) => one.note === past.note),
      glide = past && game.notes[past.note].glide;
    if (bend && glide) {
      // Up the arrow as the bend sounds, then over to the platform.
      const { duration, bend: most = 1 } = game.notes[past.note],
        part = (time - past.at / 1000) / (duration / game.speed),
        after = glide.findIndex(([at]) => at > part),
        [a, low] = glide[after < 0 ? glide.length - 1 : Math.max(0, after - 1)],
        [b, high] = glide[after < 0 ? glide.length - 1 : after];
      const up = onBend(bend, clamp(mix(low, high, b > a ? (part - a) / (b - a) : 1) / most, 0, 1));
      const over = clamp((part - glide[glide.length - 1][0]) / 0.25, 0, 1),
        end = standing(platforms[past.note + 1]);
      if (over < 1 && (!to || to.at / 1000 - time > 0.2))
        return { x: mix(up.x, end.x, over), y: mix(up.y, end.y, over) };
    }
    if (!to) return standing(platforms[past.note + 1]);
    const upwards = bends.find((one) => one.note === to.note);
    const b = upwards ? onBend(upwards, 0) : standing(platforms[to.note + 1]),
      a = standing(platforms[to.note]),
      before = past ? past.at / 1000 : to.at / 1000 - 0.35;
    const flight = Math.min(0.3, to.at / 1000 - before),
      part = clamp((time - (to.at / 1000 - flight)) / flight, 0, 1);
    return {
      x: mix(a.x, b.x, part),
      y: arc(a.y, b.y, Math.min(a.y, b.y) - (upwards ? 36 : highOver(game, to.note)), part),
    };
  }
  function move(move: Move) {
    last = performance.now() / 1000;
    if (move.kind === 'jump') {
      const note = move.to - 1;
      const way = game.gapBefore(note) === 'ring' ? rings.find((one) => one.note === note) : undefined;
      // From the top of a bend it is only a small hop.
      jump(standing(platforms[move.to]), move.seconds, hover ? 24 : highOver(game, note), way);
    } else if (move.kind === 'fall') {
      if (move.monster !== null) actor.bites.set(move.monster, last);
      actor.shake = 1;
      tumble(move);
    } else if (move.kind === 'home') home();
    else {
      effects.burst(hero);
      if (move.kind === 'clear') return;
      actor.party = last;
      jump({ x: stageX + 124, y: end.y + 6 }, 0.7, 95);
    }
  }
  /** Everything as it is at `time` (s); returns the seconds since the last time. */
  function update(time: number): number {
    const passed = clamp(time - last, 0, 0.05);
    last = time;
    motion?.(time);
    float(time, passed);
    walk(time, passed);
    hero.squash = Math.max(0, hero.squash - passed * 6);
    hero.flies = !!motion || !!hover;
    hero.floats = !!hover;
    actor.shake = Math.max(0, actor.shake - passed * 3);
    return passed;
  }
  return actor;
}
export type Actor = ReturnType<typeof createActor>;
