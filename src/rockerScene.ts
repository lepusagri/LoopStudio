/**
 * The picture of the jump game: a canyon at sunset, amplifiers as platforms, and a rocker with an
 * electric guitar. It acts out the moves of RockerGame and reads from it what is lit and named.
 */
import { stringColors } from './laneData';
import { noteName } from './music';
import type { Move, RockerGame } from './rockerState';

type Spot = { x: number; y: number };
type Platform = Spot & { w: number; note: number };
type Thing = Spot & { note: number; from: number };
type Spark = Spot & { vx: number; vy: number; at: number; life: number; color: string; r: number };

const AMBER = '#f5a524';
/** Pixels per semitone. */
const RISE = 10;
/** The height of an amplifier. */
const HIGH = 58;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const mix = (a: number, b: number, part: number) => a + (b - a) * part;
/** Always the same number between 0 and 1 for the same seed. */
const chance = (seed: number) => {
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
export function layWorld(game: RockerGame): { platforms: Platform[]; monsters: Thing[]; rings: Thing[] } {
  const sorted = game.notes.map((note) => note.midi).sort((a, b) => a - b),
    middle = sorted[sorted.length >> 1] ?? 60;
  const platforms: Platform[] = [{ x: -190, w: 190, y: 0, note: -1 }];
  const monsters: Thing[] = [],
    rings: Thing[] = [];
  let x = 45;
  game.notes.forEach((note, i) => {
    const gap = game.gapBefore(i),
      before = platforms[i];
    if (gap === 'monster') x += 72;
    if (gap === 'ring') x += 40;
    if (i && game.cuts.includes(i)) x += 26;
    const w = 54 + clamp(note.length, 1, 3) * 27,
      y = -(note.midi + (note.bend ?? 0) * 0.5 - middle) * RISE;
    platforms.push({ x, w, y, note: i });
    if (gap === 'monster') monsters.push({ x: x - 60, y: Math.max(before.y, y) + 12, note: i, from: i });
    if (gap === 'ring') {
      // On the way of the jump, a little before its end.
      const a = standing(before),
        b = { x: x + w * 0.42, y };
      const at = x - 43,
        part = clamp((at - a.x) / (b.x - a.x), 0.1, 0.9);
      rings.push({ x: at, y: arc(a.y, b.y, Math.min(a.y, b.y) - 62, part) - 30, note: i, from: i });
    }
    x += w + 46;
  });
  return { platforms, monsters, rings };
}
const standing = ({ x, y, w }: Platform): Spot => ({ x: x + w * 0.42, y });

export type RockerScene = {
  move(move: Move): void;
  resize(): void;
  /** Draws; `busy`: something quick is going on. */
  render(now: number): { busy: boolean };
};

export function createRockerScene(
  canvas: HTMLCanvasElement,
  game: RockerGame,
  { still }: { still: boolean },
): RockerScene {
  const g = canvas.getContext('2d')!;
  const colors = stringColors(game.solo.strings.length);
  const { platforms, monsters, rings } = layWorld(game);
  const end = platforms[platforms.length - 1];
  const stageX = end.x + end.w + 24;
  let W = 800,
    H = 400,
    S = 1,
    sharp = 1;

  const hero = {
    ...standing(platforms[game.at]),
    turn: 0,
    squash: 0,
    face: 1,
    runs: false,
    teeters: false,
  };
  const camera = { x: hero.x + 90, y: hero.y };
  let motion: ((time: number) => void) | null = null;
  let hover: (Spot & { at: number; height: number }) | null = null;
  let sparks: Spark[] = [];
  let shake = 0,
    party = 0,
    last = 0;
  const bites = new Map<number, number>();

  const dust = (x: number, y: number, count: number, color = '#ffe2b0') => {
    for (let i = 0; i < count; i++)
      sparks.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 130,
        vy: -Math.random() * 90,
        at: last,
        life: 0.45,
        color,
        r: 2 + Math.random() * 3,
      });
  };
  const burst = () => {
    for (let i = 0; i < 26; i++)
      sparks.push({
        x: hero.x,
        y: hero.y - 30,
        vx: (Math.random() - 0.5) * 330,
        vy: -80 - Math.random() * 220,
        at: last,
        life: 1.1,
        color: colors[i % colors.length],
        r: 3,
      });
  };
  const home = () => {
    Object.assign(hero, standing(platforms[game.at]), { turn: 0, face: 1, runs: false, teeters: false });
    motion = null;
    hover = null;
    party = 0;
  };
  const jump = (to: Spot, seconds: number, high: number, ring?: Thing) => {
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
        for (let i = 0; i < 14; i++) dust(ring.x, ring.y + (chance(i) - 0.5) * 70, 1, '#ffd75e');
      }
      if (part < 1) return;
      motion = null;
      hero.squash = 1;
      dust(to.x, to.y, 7);
    };
  };
  const tumble = ({ path, first, step }: Extract<Move, { kind: 'fall' }>) => {
    const next = platforms[path[0] + 1] ?? platforms[path[0]];
    const wall = { x: next.x - 10, y: Math.max(next.y, platforms[path[0]].y) + 16 };
    let from: Spot = { x: hero.x, y: hero.y },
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
      dust(to.x, to.y, 4);
      if (++leg < path.length) return;
      motion = null;
      hero.turn = 0;
      hero.squash = 1;
    };
  };

  const box = (x: number, y: number, w: number, h: number, r: number, color: string) => {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fillStyle = color;
    g.fill();
  };
  const disc = (x: number, y: number, r: number, color: string) => {
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fillStyle = color;
    g.fill();
  };
  const oval = (x: number, y: number, rx: number, ry: number, color: string, turn = 0) => {
    g.beginPath();
    g.ellipse(x, y, rx, ry, turn, 0, 7);
    g.fillStyle = color;
    g.fill();
  };
  const line = (color: string, width: number, ...points: [number, number][]) => {
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.strokeStyle = color;
    g.lineWidth = width;
    g.lineCap = g.lineJoin = 'round';
    g.stroke();
  };
  const shape = (color: string, ...points: [number, number][]) => {
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.fillStyle = color;
    g.fill();
  };
  const path = (color: string, data: string) => {
    let drawn = paths.get(data);
    if (!drawn) paths.set(data, (drawn = new Path2D(data)));
    g.fillStyle = color;
    g.fill(drawn);
  };
  const paths = new Map<string, Path2D>();

  function mesas(depth: number, base: number, high: number, color: string, lit: string, apart: number) {
    const off = camera.x * depth * S,
      from = Math.floor((off - 300) / apart),
      to = Math.ceil((off + W + 300) / apart);
    g.fillStyle = color;
    g.fillRect(0, base, W, H - base);
    for (let i = from; i <= to; i++) {
      const x = i * apart - off + chance(i + apart) * apart * 0.4,
        w = apart * (0.35 + chance(i * 3 + apart) * 0.45),
        h = high * (0.45 + chance(i * 7 + apart) * 0.55),
        s = w * 0.16;
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(x - s * 1.6, base + 1);
      g.quadraticCurveTo(x - s * 0.2, base - h * 0.35, x, base - h);
      g.lineTo(x + w * 0.7, base - h * 1.04);
      g.lineTo(x + w * 0.74, base - h * 0.86);
      g.lineTo(x + w, base - h * 0.84);
      g.quadraticCurveTo(x + w + s * 0.3, base - h * 0.3, x + w + s * 2, base + 1);
      g.fill();
      g.fillStyle = lit;
      g.beginPath();
      g.moveTo(x - s * 1.6, base + 1);
      g.quadraticCurveTo(x - s * 0.2, base - h * 0.35, x, base - h);
      g.lineTo(x + w * 0.13, base - h * 1.006);
      g.quadraticCurveTo(x + w * 0.1, base - h * 0.4, x + w * 0.02, base + 1);
      g.fill();
    }
  }
  function sky(time: number) {
    const light = g.createLinearGradient(0, 0, 0, H * 0.8);
    light.addColorStop(0, '#123c48');
    light.addColorStop(0.42, '#b8573c');
    light.addColorStop(0.75, '#f19a4a');
    light.addColorStop(1, '#ffd08a');
    g.fillStyle = light;
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 22; i++) {
      g.globalAlpha = 0.35 + 0.3 * Math.sin(time * 1.5 + i);
      disc(chance(i) * W, chance(i + 50) * H * 0.24, 0.7 + chance(i + 9), '#fff0d2');
    }
    g.globalAlpha = 1;
    const r = H * 0.17;
    disc(W * 0.24, H * 0.58, r * 1.5, '#ffdf9e33');
    disc(W * 0.24, H * 0.58, r * 1.22, '#ffdf9e44');
    disc(W * 0.24, H * 0.58, r, '#ffe9b8');
    for (let i = 0; i < 4; i++) {
      const round = W + 300,
        x = ((((i * 330 - camera.x * 0.05 * S + time * 3) % round) + round) % round) - 150,
        y = H * (0.2 + chance(i + 3) * 0.22);
      oval(x, y, 90, 5, '#ffe2b055');
      oval(x + 34, y - 7, 48, 4, '#ffe2b055');
    }
    mesas(0.12, H * 0.72, H * 0.24, '#c4603f', '#e78a52', 260);
    mesas(0.28, H * 0.82, H * 0.24, '#8c3a31', '#b8523a', 330);
    mesas(0.5, H * 0.95, H * 0.2, '#4f2228', '#7a342f', 290);
  }

  function label(text: string, x: number, y: number, size: number, color: string) {
    g.font = `700 ${size}px 'Space Grotesk', sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = '#1d1a1c';
    g.strokeText(text, x, y);
    g.fillStyle = color;
    g.fillText(text, x, y);
  }
  function amplifier(platform: Platform, index: number, time: number) {
    const { note, w } = platform,
      own = game.notes[note];
    const sounds = note >= 0 && game.sounding === note,
      lit = (note >= 0 && index <= game.at && game.phase !== 'demo') || sounds,
      known = game.known.has(note),
      next = index === game.at + 1 && !!game.wanted;
    g.save();
    g.translate(platform.x, platform.y);
    // A rock carries the amplifier the rocker stands on.
    shape('#35171d', [5, 54], [w - 5, 54], [w * 0.74, 118], [w * 0.6, 640], [w * 0.36, 640], [w * 0.24, 110]);
    shape(
      '#6b2d2c',
      [5, 54],
      [w * 0.4, 54],
      [w * 0.36, 118],
      [w * 0.42, 640],
      [w * 0.36, 640],
      [w * 0.24, 110],
    );
    box(0, 0, w, HIGH, 7, '#1d1a1c');
    box(0, 0, w, 5, 4, '#57494a');
    box(5, 20, w - 10, HIGH - 26, 4, sounds ? '#fff0c8' : lit ? colors[own?.string ?? 0] : '#3b3234');
    if (lit) box(5, 20, w - 10, HIGH - 26, 4, '#00000047');
    g.beginPath();
    for (let x = 10; x < w - 6; x += 5) {
      g.moveTo(x, 20);
      g.lineTo(x, HIGH - 6);
    }
    g.strokeStyle = '#0000002e';
    g.lineWidth = 1;
    g.stroke();
    for (let x = 12; x < w - 16 && x < 52; x += 9) disc(x, 12.5, 2.6, '#d9c7a8');
    disc(w - 10, 12.5, 3, lit ? '#ff5347' : '#5c2b2b');
    if (own) {
      label(
        known ? noteName(own.midi + (own.bend ?? 0)) : '?',
        w / 2,
        38,
        24,
        known || lit ? '#fff' : '#cdbfae',
      );
      if (next) {
        g.globalAlpha = 0.55 + 0.4 * Math.sin(time * 6);
        g.beginPath();
        g.roundRect(-3, -3, w + 6, HIGH + 6, 9);
        g.strokeStyle = '#fff';
        g.lineWidth = 3;
        g.stroke();
        g.globalAlpha = 1;
      }
    }
    // A flag where a piece ends.
    if (index > 0 && index < game.notes.length && game.cuts.includes(index)) {
      const up = game.at >= index,
        x = w - 15,
        y = up ? -53 : -24,
        wave = Math.sin(time * 5) * 3;
      line('#e9dcc4', 3, [x, 0], [x, -54]);
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + 14, y - 3 + wave, x + 28, y + 9 + wave);
      g.quadraticCurveTo(x + 12, y + 10, x, y + 20);
      g.fillStyle = up ? AMBER : '#8d7d70';
      g.fill();
    }
    g.restore();
  }
  function stage(time: number) {
    g.save();
    g.translate(stageX, end.y + 6);
    box(0, 0, 290, 26, 4, '#35171d');
    box(0, 0, 290, 6, 3, '#a5633f');
    box(14, 26, 262, 620, 0, '#241116');
    line('#2a1a1e', 8, [16, 0], [16, -170], [274, -170], [274, 0]);
    for (let i = 0; i < 5; i++) {
      const x = 40 + i * 52,
        swing = party && !still ? Math.sin(time * 3 + i) * 40 : 0;
      box(x - 9, -172, 18, 18, 5, '#171214');
      if (party || i % 2 === 0)
        shape(
          colors[i % colors.length] + (party ? '55' : '2c'),
          [x - 6, -154],
          [x + 6, -154],
          [x + 36 + swing, 0],
          [x - 36 + swing, 0],
        );
    }
    for (const x of [44, 204]) {
      box(x, -74, 50, 74, 5, '#171214');
      for (const y of [-52, -20]) {
        disc(x + 25, y, 15, '#3b3234');
        disc(x + 25, y, 5, '#6a5b5c');
      }
    }
    line('#cfc3b4', 3, [150, 0], [150, -56], [138, -64]);
    disc(137, -66, 6, '#171214');
    g.restore();
  }
  function monster({ x, y, note }: Thing, time: number) {
    const bite = time - (bites.get(note) ?? -9),
      beaten = game.at > note && game.phase !== 'demo',
      near = game.at === note;
    const bob = Math.abs(Math.sin(near ? time * 5 : time * 2 + note)) * (near ? 9 : 3),
      leap = bite < 0.5 ? Math.sin(bite * 6.3) * 34 : 0;
    g.save();
    g.translate(x, y);
    shape('#35171d', [-27, 26], [27, 26], [9, 640], [-7, 640]);
    box(-29, 20, 58, 10, 4, '#6b2d2c');
    g.translate(0, 20 - bob - leap);
    line('#1f6f63', 5, [-9, -4], [-11, bob + leap]);
    line('#1f6f63', 5, [9, -4], [11, bob + leap]);
    g.beginPath();
    for (let i = 0; i <= 28; i++) {
      const angle = (i / 28) * 6.283,
        r = (i % 2 ? 21 : 25) + Math.sin(time * 8 + i) * 0.6;
      g.lineTo(Math.cos(angle) * r, -24 + Math.sin(angle) * r * 0.92);
    }
    g.fillStyle = beaten ? '#5f7f78' : '#39b39a';
    g.fill();
    oval(3, -13, 18, 10, '#00000026');
    line('#f3e3c0', 5, [-13, -43], [-20, -54]);
    line('#f3e3c0', 5, [13, -43], [20, -54]);
    const dx = clamp((hero.x - x) / 40, -3, 3),
      dy = clamp((hero.y - y) / 40, -3, 2);
    for (const eye of [-8, 9]) {
      disc(eye, -30, 7.5, '#fff');
      if (beaten) line('#1b1203', 2.5, [eye - 4, -30], [eye + 4, -30]);
      else disc(eye + dx, -30 + dy, 3.4, '#1b1203');
    }
    if (beaten) line('#1b1203', 3, [-7, -11], [0, -15], [7, -11]);
    else {
      box(-12, -19, 24, near ? 13 : 8, 5, '#3c0f16');
      for (const tooth of [-8, 0, 6]) shape('#fff', [tooth - 3, -19], [tooth + 3, -19], [tooth, -12]);
    }
    g.restore();
  }
  /** One half of a ring, so that the rocker passes between both. */
  function ring({ x, y, note }: Thing, time: number, front: boolean) {
    const done = game.at > note && game.phase !== 'demo',
      near = game.at === note && !!game.wanted;
    const pulse = near ? 1 + Math.sin(time * 6) * 0.05 : 1;
    const half = (color: string, width: number) => {
      g.beginPath();
      g.ellipse(
        x,
        y,
        15 * pulse,
        43 * pulse,
        0,
        front ? -Math.PI / 2 : Math.PI / 2,
        front ? Math.PI / 2 : Math.PI * 1.5,
      );
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineCap = 'butt';
      g.stroke();
    };
    if (done || near) half('#ffd75e40', 17);
    half('#8a4b12', 9);
    half(done ? '#fff3bf' : '#ffc53d', 6);
    half(done ? '#ffffff' : '#ffe9a3', 2);
    if (!front) return;
    for (let i = 0; i < 3; i++) {
      const twinkle = Math.max(0, Math.sin(time * 3 + i * 2.1 + note)),
        angle = i * 2.2 + 0.4,
        sx = x + Math.cos(angle) * 16,
        sy = y + Math.sin(angle) * 43,
        r = 5 * twinkle;
      line('#ffffff', 1.5, [sx - r, sy], [sx + r, sy]);
      line('#ffffff', 1.5, [sx, sy - r], [sx, sy + r]);
    }
  }

  /** Long hair, sunglasses, open leather jacket, tight jeans, boots, and a red guitar with two horns. */
  function rocker(time: number) {
    const { phase } = game,
      flies = !!motion || !!hover,
      runs = hero.runs && !flies,
      rocks = party > 0 && !flies;
    const pace = time * 17,
      bob = runs
        ? Math.abs(Math.sin(pace)) * 3
        : rocks
          ? Math.abs(Math.sin(time * 7)) * 12
          : Math.sin(time * 3) * 1.2;
    g.save();
    g.translate(hero.x, hero.y);
    if (hero.teeters) g.rotate(Math.sin(time * 22) * 0.13);
    if (hero.turn) {
      g.translate(0, -26);
      g.rotate(hero.turn);
      g.translate(0, 26);
    }
    g.scale(hero.face * (1 + hero.squash * 0.2) * 1.12, (1 - hero.squash * 0.22) * 1.12);
    const stride = runs ? Math.sin(pace) * 9 : flies ? 8 : 5,
      foot = flies ? -7 : 0,
      left = -stride - (flies ? 6 : 0),
      right = stride + (flies ? 3 : 0);
    line('#26324a', 6, [-3, -20 - bob], [-stride, -9], [left, foot - 4]);
    line('#3b4d70', 6, [3, -20 - bob], [stride, -10], [right, foot - 4]);
    for (const x of [left, right]) {
      box(x - 4, foot - 10, 8, 9, 2, '#120f12');
      box(x - 4, foot - 5, 13, 5, 2.5, '#120f12');
    }
    g.translate(0, -bob);
    const swing = runs ? Math.sin(pace) * 3 : rocks ? Math.sin(time * 14) * 6 : Math.sin(time * 3),
      wind = flies ? 8 : 0;
    g.beginPath();
    g.moveTo(8, -60);
    g.bezierCurveTo(-4, -68, -19, -60, -17, -46);
    g.quadraticCurveTo(-18 - wind, -36 - wind * 0.5, -21 - swing - wind * 1.4, -25 - wind);
    g.lineTo(-14 - swing * 0.6 - wind, -28 - wind * 0.6);
    g.lineTo(-11 - swing - wind, -20 - wind * 0.4);
    g.lineTo(-3, -32);
    g.fillStyle = '#8a3f1d';
    g.fill();
    box(-5, -39, 12, 19, 3, '#f0ece4');
    shape('#1a171b', [-9, -39], [1, -39], [-1, -18], [-10, -18]);
    shape('#1a171b', [5, -39], [9, -38], [10, -18], [6, -18]);
    line('#55505a', 1.4, [1, -39], [-3, -32], [0, -30]);
    for (const y of [-36, -32, -28]) disc(-7, y, 1.1, '#e8e4da');
    box(-9, -20, 18, 3, 1, '#6a4324');
    box(1, -21, 5, 5, 1, '#e8e4da');
    disc(2, -47, 9.5, '#f0b68c');
    g.beginPath();
    g.moveTo(11, -51);
    g.bezierCurveTo(8, -64, -10, -65, -13, -50);
    g.quadraticCurveTo(-15, -40, -12 - wind * 0.5, -31);
    g.quadraticCurveTo(-5, -36, -5, -47);
    g.quadraticCurveTo(2, -53, 11, -51);
    g.fillStyle = '#b0562a';
    g.fill();
    line('#d8343a', 3.4, [-12, -52], [-2, -54], [10, -53]);
    line('#d8343a', 2.6, [-12, -52], [-20 - wind, -49 + swing - wind * 0.5]);
    box(2, -50, 9, 5.5, 2, '#121014');
    line('#121014', 1.6, [2, -49], [-4, -50]);
    line('#ffffffaa', 1.2, [5, -49], [7, -49]);
    if (phase === 'fall' || rocks || hover) oval(7, -40.5, 3, 3.2, '#6b1717');
    else line('#7d3a26', 1.5, [4, -41], [7, -41], [9, -42.5]);

    g.save();
    g.translate(2, -25);
    g.rotate(hover || rocks ? -0.8 : -0.3);
    line('#1d1012', 3, [-6, 1], [-13, -12]);
    line('#5a3520', 4, [6, 0], [33, 0]);
    line('#c9b08a', 1.6, [9, -0.6], [32, -0.6]);
    shape('#1a1215', [31, -3], [42, -7], [40, 3], [31, 3]);
    path('#e02b35', 'M-13 0C-15-10-5-10 0-7Q5-7 11-12 10-5 7-2L7 3Q9 6 10 10 4 7 0 8C-6 11-14 9-13 0Z');
    box(-7, -3.5, 3, 7, 1, '#f4efe6');
    box(0, -3.5, 3, 7, 1, '#f4efe6');
    line('#fff9', 1, [-10, 0], [32, 0]);
    g.restore();

    const strum = runs || hover || rocks ? Math.sin(time * 26) * 3 : 0;
    line('#1a171b', 5.5, [-6, -35], [-11, -27], [-5, -24]);
    line('#f0b68c', 4, [-5, -24], [0, -22 + strum]);
    if (rocks) {
      line('#1a171b', 5.5, [7, -35], [15, -44], [17, -54]);
      line('#f0b68c', 4, [17, -54], [17, -58]);
      line('#f0b68c', 1.8, [15.5, -58], [14, -65]);
      line('#f0b68c', 1.8, [18.5, -58], [21, -65]);
    } else {
      line('#1a171b', 5.5, [7, -35], [15, -30]);
      line('#f0b68c', 4, [15, -30], [19, -31]);
    }
    g.restore();
    const note = game.notes[game.at];
    if (!hover || !note?.bend) return;
    // How far the bend has got, and how far it has to go.
    const x = hero.x - 40,
      y = hero.y + 8,
      high = (semitones: number) => clamp(semitones / note.bend!, 0, 1) * 70,
      goal = y - 3 - high(game.reachOf(note));
    box(x - 6, y - 76, 12, 76, 6, '#1d1a1cdd');
    box(x - 3, y - 3 - high(game.bent), 6, high(game.bent), 3, AMBER);
    line('#fff', 3, [x - 10, goal], [x + 10, goal]);
  }
  function firefly(time: number): Spot {
    const { ahead } = game;
    const at = ahead.findIndex((stop) => stop.at / 1000 > time);
    let place = standing(platforms[ahead[ahead.length - 1].note + 1]);
    if (at >= 0) {
      const to = ahead[at],
        b = standing(platforms[to.note + 1]),
        a = standing(platforms[to.note]),
        before = at ? ahead[at - 1].at / 1000 : to.at / 1000 - 0.35;
      const flight = Math.min(0.3, to.at / 1000 - before),
        part = clamp((time - (to.at / 1000 - flight)) / flight, 0, 1);
      const high = game.gapBefore(to.note) === 'monster' ? 84 : game.gapBefore(to.note) ? 62 : 40;
      place = { x: mix(a.x, b.x, part), y: arc(a.y, b.y, Math.min(a.y, b.y) - high, part) };
    }
    const y = place.y - 16;
    disc(place.x, y, 24, '#fff3b02e');
    disc(place.x, y, 13, '#fff3b066');
    disc(place.x, y, 6.5, '#fffbe0');
    const flap = Math.sin(time * 50) * 4;
    oval(place.x - 5, y - 8, 3, 7 + flap, '#ffffff99', -0.5);
    oval(place.x + 5, y - 8, 3, 7 + flap, '#ffffff99', 0.5);
    return place;
  }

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
      below = monsters.find((one) => one.note === game.at);
    if (game.phase !== 'hover' || !below || !note?.bend) {
      hover = null;
      return;
    }
    if (!hover) {
      motion = null;
      hover = { x: hero.x, y: hero.y, at: time, height: 0 };
    }
    const part = clamp((time - hover.at) / 0.25, 0, 1);
    hover.height += (clamp(game.bent / note.bend, 0, 1) - hover.height) * Math.min(1, passed * 18);
    hero.x = mix(hover.x, below.x - 20, part);
    hero.y = mix(hover.y, Math.min(hover.y, below.y) - 20 - hover.height * 58, part) + Math.sin(time * 9) * 2;
  }

  return {
    move(move) {
      last = performance.now() / 1000;
      if (move.kind === 'jump') {
        const gap = game.gapBefore(move.to - 1);
        const way = gap === 'ring' ? rings.find((one) => one.note === move.to - 1) : undefined;
        jump(standing(platforms[move.to]), move.seconds, gap === 'monster' ? 84 : gap ? 62 : 46, way);
      } else if (move.kind === 'fall') {
        if (move.monster !== null) bites.set(move.monster, last);
        shake = 1;
        tumble(move);
      } else if (move.kind === 'home') home();
      else if (move.kind === 'clear') burst();
      else {
        burst();
        party = last;
        jump({ x: stageX + 124, y: end.y + 6 }, 0.7, 95);
      }
    },
    resize() {
      const { clientWidth, clientHeight } = canvas;
      if (!clientWidth || !clientHeight) return;
      W = clientWidth;
      H = clientHeight;
      sharp = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * sharp);
      canvas.height = Math.round(H * sharp);
      S = Math.min(H / 370, W / 440);
    },
    render(now) {
      const time = now / 1000,
        passed = clamp(time - last, 0, 0.05);
      last = time;
      motion?.(time);
      float(time, passed);
      walk(time, passed);
      hero.squash = Math.max(0, hero.squash - passed * 6);
      shake = Math.max(0, shake - passed * 3);
      const { ahead } = game;
      const seen = ahead.length
        ? standing(
            platforms[(ahead.filter((stop) => stop.at / 1000 <= time + 0.2).pop() ?? ahead[0]).note + 1],
          )
        : hero;
      const lead = (W / S) * (W < 600 ? 0.13 : 0.18);
      camera.x += (seen.x + (party ? 20 : lead) - camera.x) * Math.min(1, passed * 4.5);
      camera.y += (seen.y - camera.y) * Math.min(1, passed * 3);

      g.setTransform(sharp, 0, 0, sharp, 0, 0);
      sky(time);
      g.translate(W / 2 + (still ? 0 : Math.sin(time * 70) * shake * 5), H * 0.62);
      g.scale(S, S);
      g.translate(-camera.x, -camera.y);
      const from = camera.x - W / S / 2 - 320,
        to = camera.x + W / S / 2 + 60;
      const near = (thing: Spot) => thing.x > from && thing.x < to;
      if (to > stageX) stage(time);
      for (const one of monsters) if (near(one)) monster(one, time);
      platforms.forEach((platform, i) => near(platform) && amplifier(platform, i, time));
      const open = rings.filter(near);
      for (const one of open) ring(one, time, false);
      rocker(time);
      if (ahead.length) firefly(time);
      for (const one of open) ring(one, time, true);
      sparks = sparks.filter((spark) => time - spark.at < spark.life);
      for (const { x, y, vx, vy, at, life, r, color } of sparks) {
        const age = Math.max(0, time - at);
        g.globalAlpha = 1 - age / life;
        disc(x + vx * age, y + vy * age + 260 * age * age, r, color);
      }
      g.globalAlpha = 1;
      return { busy: !!motion || !!hover || game.playing || sparks.length > 0 || shake > 0 || party > 0 };
    },
  };
}
