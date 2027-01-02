/**
 * How the rocker moves, without a picture: where the platforms stand and how he runs, jumps,
 * floats and tumbles between them. In time he is the hand of the clock: where he is, the solo is. rockerScene.ts draws it flat, rockerScene3d.ts in depth.
 */
import type { Move, RockerGame } from './rockerState';
import {
  arc,
  clamp,
  heightsOf,
  layWorld,
  mix,
  onBend,
  standing,
  type Platform,
  type Point,
  type Spot,
  type Thing,
} from './rockerTrack';

export * from './rockerTrack';

/** So long he takes to get to where the solo is (s). */
const CATCH_UP = 0.24;
/** Over the highest and under the lowest platform in the picture (steps): he and a name, the amplifier. */
const HEAD = 128;
const FOOT = 68;
/** A stomp box reaches so much deeper. */
const DEEPER = 75;
/** Shorter chords are over before he is on his knees (s as heard). */
const SLIDE = 0.3;

/** In time the camera keeps so much of the music in front of him in the picture (s as heard). */
const SIGHT = 1.5;
/** Nearer than that the world would not fit, further away he could hardly be seen. */
const NEAREST = 0.72;
const FURTHEST = 2;
/** Heights count this long before and after him (s), so that the picture does not breathe with each leap. */
const PAST = 0.2;
const SOON = 1;

/** What the picture may add to the moves. */
export type Effects = {
  land(at: Point, hard: boolean): void;
  through(ring: Thing): void;
  burst(at: Point): void;
};

export function createActor(game: RockerGame, effects: Effects, { still }: { still: boolean }) {
  const track = layWorld(game);
  const { platforms, rests, monsters, rings, bends, beats, step } = track;
  const end = platforms[platforms.length - 1];
  const stageX = end.x + end.w + 24;
  /** Where he waits for the next note: at the edge before it, or in time where the count-in begins. */
  function waiting(): Point {
    const { at } = game;
    if (game.options.mode === 'beat' && game.notes[at]) return track.ground(track.xAt(game.runUp));
    return track.ground(edgeOf(at));
  }
  /** The end of the way that belongs to a platform: what follows is the next note. */
  function edgeOf(at: number) {
    const next = game.notes[at];
    return next ? track.xAt(next.time) - 1 : end.x + end.w;
  }
  const hero = {
    ...waiting(),
    /** Turned while tumbling (radians). */
    turn: 0,
    squash: 0,
    runs: false,
    teeters: false,
    flies: false,
    /** Over a monster, waiting for the bend, or on a slide. */
    floats: false,
    /** On his knees over a chord. */
    slides: false,
  };
  let motion: ((time: number) => void) | null = null;
  let hover: (Point & { at: number; height: number }) | null = null;
  let last = 0;
  /** In time: what he is doing, and how far he still is from the place where he belongs. */
  let course: { key: string; dx: number; dy: number; since: number; kind: Spot['kind'] } | null = null;
  /** Moments of the clock he ran off with, and where the light is while listening. */
  let first = 0,
    light: Point | null = null;
  const actor = {
    hero,
    platforms,
    rests,
    beats,
    step,
    monsters,
    rings,
    bends,
    stageX,
    end,
    track,
    /** 1 right after a fall, then less. */
    shake: 0,
    /** When the party on stage began; 0 before. */
    party: 0,
    /** When a monster last snapped. */
    bites: new Map<number, number>(),
    move,
    update,
    /** The light that runs ahead while listening. */
    get firefly() {
      return light;
    },
    /** What the camera follows. */
    get seen(): Point {
      return light ?? hero;
    },
    /** How far that went evenly with the clock since the last picture: the camera goes along. */
    rolled: 0,
    /** Where the solo is right now; null while nothing runs. */
    head: null as number | null,
    look,
    /** Something quick is going on. */
    get busy() {
      return !!motion || !!hover || game.playing || actor.shake > 0 || actor.party > 0;
    },
  };

  const home = () => {
    Object.assign(hero, waiting(), { turn: 0, runs: false, teeters: false });
    motion = null;
    hover = null;
    course = null;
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

  const slidesAt = (x: number) =>
    platforms.some(
      (one) =>
        one.chord &&
        x >= one.x &&
        x <= one.x + one.w &&
        (!game.running || game.notes[one.note].duration / game.speed >= SLIDE),
    );
  /** In time he is always where the solo is: over the gap with the beat, and down when the note is due. */
  function roll(passed: number, x: number) {
    const { at, phase } = game,
      note = game.notes[at];
    course ??= ((first = at), { key: '', dx: 0, dy: 0, since: 0, kind: 'ground' });
    const bend = bends.find((one) => x >= one.x && x < one.x + one.long + 1),
      open = bends.find((one) => one.note === at);
    let key = 'way',
      spot: Spot = track.at(x);
    if (open && note?.bend && (phase === 'hover' || phase === 'turn') && x >= open.x) {
      // Not bent up yet: he only rises with the string, and not any further.
      key = 'low';
      height += (clamp(game.bent / note.bend, 0, 1.1) - height) * Math.min(1, passed * 18);
      spot = { x: Math.min(x, open.x + open.long), y: open.y - open.high * height, kind: 'bend' };
    } else {
      height = 0;
      if (bend && bend.note >= first && bend.note < at) {
        key = 'high';
        spot = { x, y: bend.y - bend.high, kind: 'bend' };
      }
    }
    if (key !== course.key)
      Object.assign(course, { key, since: 0, dx: hero.x + actor.rolled - spot.x, dy: hero.y - spot.y });
    course.since += passed;
    const less = clamp(1 - course.since / CATCH_UP, 0, 1) ** 2;
    hero.x = spot.x + course.dx * less;
    hero.y = spot.y + course.dy * less;
    if (spot.kind === 'ground' && course.kind !== 'ground') {
      hero.squash = 1;
      effects.land(hero, false);
    }
    if (spot.kind === 'air')
      for (const ring of rings) if (ring.x > before && ring.x <= x) effects.through(ring);
    course.kind = spot.kind;
    hero.runs = spot.kind === 'ground';
    hero.teeters = false;
    hero.flies = spot.kind !== 'ground';
    hero.floats = spot.kind === 'bend' || spot.kind === 'slide';
  }
  /** 1 right after a mistake, then less: he sways. */
  let trip = 0;
  let height = 0,
    before = 0;
  /** At one's own pace he runs as long as the note lasts, and waits at the edge. */
  function stroll(passed: number) {
    hero.runs = hero.teeters = false;
    hero.flies = !!motion || !!hover;
    hero.floats = !!hover;
    const own = game.notes[game.at - 1];
    if (motion || hover || (game.phase !== 'turn' && game.phase !== 'clear') || game.options.mode === 'beat')
      return;
    const goal = track.ground(edgeOf(game.at));
    if (hero.x >= goal.x - 0.5 || !own) return;
    const pace = (track.xAt(own.time + 0.1) - track.xAt(own.time)) * 10;
    const spot = track.at(Math.min(goal.x, hero.x + pace * passed));
    Object.assign(hero, {
      x: spot.x,
      y: spot.y,
      runs: spot.kind === 'ground',
      flies: spot.kind !== 'ground',
      floats: spot.kind === 'slide',
    });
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

  function move(move: Move) {
    last = performance.now() / 1000;
    if (move.kind === 'jump') {
      // In time he lands by himself; the note he was waiting for only lights it up.
      if (game.running) return effects.land(hero, true);
      const note = move.to - 1;
      const way = game.gapBefore(note) === 'ring' ? rings.find((one) => one.note === note) : undefined;
      // From the top of a bend it is only a small hop.
      jump(standing(platforms[move.to]), move.seconds, hover ? 24 : way ? 62 : 46, way);
    } else if (move.kind === 'fall') {
      if (move.monster !== null) actor.bites.set(move.monster, last);
      actor.shake = 1;
      tumble(move);
    } else if (move.kind === 'stumble') {
      if (move.monster !== null) actor.bites.set(move.monster, last);
      actor.shake = 0.35;
      trip = 1;
      // From over the monster back to where he waited.
      if (hover) jump(waiting(), 0.3, 20);
    } else if (move.kind === 'home') home();
    else {
      effects.burst(hero);
      if (move.kind === 'clear') return;
      actor.party = last;
      jump({ x: stageX + 124, y: end.y + 6 }, 0.7, 95);
    }
  }
  /** The platforms that come next, as far as the eye should see ahead. */
  function coming(x: number | null): Platform[] {
    const { x: here } = actor.seen;
    let next = game.at + 1;
    if (x !== null) {
      next = 1;
      while (next < platforms.length - 1 && platforms[next].x <= here) next++;
    }
    // At least three, and in fast runs what comes within a good second.
    const far = x === null ? 0 : paceAt(game.playhead(last * 1000) ?? 0) * 1.4;
    let end = next + 3;
    while (end < platforms.length && end < next + 12 && platforms[end].x < here + far) end++;
    return platforms.slice(next, end);
  }
  /**
   * Where the camera looks (`y`, steps) and how much further away than usual it is (`zoom`), so that
   * he and the next platforms are in the picture before he jumps. `high`: what the picture shows, and
   * `front`: of that in front of him, `over`: of that kept free at the top for the board.
   */
  const aim = { y: hero.y, zoom: 1 };
  let aimed = false;
  function look(passed: number, high: number, front: number, over = 0) {
    const { seen, head } = actor,
      party = actor.party > 0;
    const next = party ? [] : coming(head);
    let low = seen.y,
      top = seen.y;
    for (const one of next) {
      low = Math.max(low, ...heightsOf(one).map((y) => y + (one.chord ? DEEPER : 0)));
      top = Math.min(top, ...heightsOf(one));
    }
    // The next one has to fit in whole, those after it as far as that does not make all too small.
    const way = next.reduce((far, { x }, i) => (!i || x - seen.x < step * 4 ? x - seen.x : far), 0) + 60;
    const pace = head === null ? 0 : paceAt(game.playhead(last * 1000) ?? 0);
    const even = game.options.follow && !party ? paceOn(head) : 0;
    // Near there is no room to spare; with the board no name stands over his head.
    const above = even && over ? HEAD - 24 : HEAD,
      below = even ? FOOT - 12 : FOOT;
    const tall = (range: number) => (range + above + below) / (high - over);
    const zoom = even
      ? Math.max(
          Math.min(FURTHEST, Math.max(NEAREST, (even * SIGHT) / front)),
          tall(low - top),
          tall(rangeAt(seen.x - even * PAST, seen.x + even * SOON)),
        )
      : Math.max(1, tall(low - top), party ? 0 : Math.min(1.7, Math.max(way, pace * 1.1) / front));
    const y = (low + below + top - above - over * zoom) / 2;
    if (!aimed) Object.assign(aim, { y, zoom });
    aimed = true;
    // Out in time, and in again slowly: to and fro would only disturb.
    aim.zoom +=
      (zoom - aim.zoom) * Math.min(1, passed * (zoom > aim.zoom ? (even ? 2.5 : 4) : even ? 0.4 : 0.7));
    aim.y += (y - aim.y) * Math.min(1, passed * 3.5);
    return aim;
  }
  /** Steps a second in the set tempo, evenly over the next seconds; 0 at one's own pace. */
  function paceOn(head: number | null) {
    if (game.options.mode !== 'beat') return 0;
    const from = (head === null ? null : game.playhead(last * 1000)) ?? game.notes[game.at]?.time ?? 0;
    return ((track.xAt(from + 2) - track.xAt(from)) / 2) * game.speed;
  }
  /** From the lowest to the highest platform on a stretch of the way. */
  function rangeAt(from: number, to: number) {
    let low = -Infinity,
      top = Infinity;
    for (const one of platforms) {
      if (one.note < 0 || one.x + one.w < from || one.x > to) continue;
      low = Math.max(low, ...heightsOf(one).map((y) => y + (one.chord ? DEEPER : 0)));
      top = Math.min(top, ...heightsOf(one));
    }
    return Math.max(0, low - top);
  }
  const paceAt = (time: number) => (track.xAt(time + 0.1) - track.xAt(time)) * 10 * game.speed;
  /** Everything as it is at `time` (s); returns the seconds since the last time. */
  function update(time: number): number {
    const passed = clamp(time - last, 0, 0.05);
    last = time;
    const sung = game.playhead(time * 1000),
      x = sung === null ? null : track.xAt(sung);
    light = null;
    actor.rolled = 0;
    if (x !== null && actor.head !== null && Math.abs(x - actor.head) < 400) actor.rolled = x - actor.head;
    before = actor.head ?? x ?? 0;
    actor.head = x;
    hero.squash = Math.max(0, hero.squash - passed * 6);
    if (game.running && x !== null) {
      motion = hover = null;
      roll(passed, x);
    } else {
      course = null;
      motion?.(time);
      float(time, passed);
      stroll(passed);
      if (x !== null) light = track.at(x);
      else actor.rolled = 0;
    }
    hero.slides = !hero.flies && game.phase !== 'fall' && !actor.party && slidesAt(hero.x);
    if (hero.slides) hero.runs = false;
    trip = Math.max(0, trip - passed * 1.9);
    if (!motion) hero.turn = still ? 0 : Math.sin((1 - trip) * 15) * 0.42 * trip;
    actor.shake = Math.max(0, actor.shake - passed * 3);
    return passed;
  }
  return actor;
}
export type Actor = ReturnType<typeof createActor>;
