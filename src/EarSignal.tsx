/** The guitar's signal over what was wanted: pitch above, level below, with every stroke heard. */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EarGameState } from './earGameState';
import {
  courseAt,
  courseLengths,
  IN_RING,
  isHeard,
  labelOfStroke,
  levelScale,
  loudestOf,
  offBy,
  pitchAt,
  pitchRange,
  searchRange,
  soundingPitch,
  wantedLevels,
  wantedPitch,
  type SignalFrame,
  type Take,
} from './earTake';
import type { WorldName } from './earWorlds';
import { t } from './i18n';
import { stringColors } from './laneData';
import { noteName } from './music';
import { painted, type HighGraphics } from './rockerGraphics';
import { deadName, struckNames, voicesOf, windowOf } from './soloEar';

const WANTED = '#f5a524',
  GUITAR = '#7df3ff',
  GOOD = '#63f5a4',
  BAD = '#ff5470';
/** A guitar whose strokes stay below this is hard to hear (dBFS). */
const QUIET = -50;
/** Seconds of the last sound shown while searching. */
const RECENT = 5;
/** Up to there, as a share of the width; the rings of the next notes lie beyond. */
const HEARD_TO = 0.55;
/** How long a fresh stroke sends out a ring (s). */
const WAVE = 0.6;

/** How finely this computer can draw the high graphics (rockerHd/ladder.ts). */
let highStep = 0;

export function EarSignal({
  game,
  guitar,
  deep: deepWanted,
  world,
  graphics,
  onDeep,
}: {
  game: EarGameState;
  guitar: boolean;
  /** As a flight in 3D. */
  deep: boolean;
  /** The level it flies through. */
  world: WorldName;
  graphics: Pick<HighGraphics, 'high' | 'attempt' | 'fail'>;
  onDeep: (deep: boolean) => void;
}) {
  const [failed, setFailed] = useState(false),
    [ready, setReady] = useState(false);
  const { high, attempt, fail } = graphics;
  const box = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  /** The pass looked at; null follows the newest. */
  const [chosen, setChosen] = useState<Take | null>(null);
  const finding = game.phase === 'find';
  const seen = game.takes.filter((take) => isHeard(take) || take === game.pass?.take);
  const take = finding
    ? null
    : ((game.pass ? game.pass.take : chosen && seen.includes(chosen) ? chosen : seen[seen.length - 1]) ??
      null);
  const at = take ? seen.indexOf(take) : -1;
  const shown = useRef(take);
  useEffect(() => {
    shown.current = take;
  });
  const deep = deepWanted && !failed;
  const drag = useRef<{ x: number; move: (pixels: number) => void }>({ x: 0, move: () => {} });
  useEffect(() => {
    if (deep) return;
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const holder = box.current,
        sheet = canvas.current;
      if (!holder || !sheet) return;
      const width = holder.clientWidth,
        height = holder.clientHeight;
      const picture = pictureOf(game, shown.current);
      // Long steps are wider than the window and scroll.
      const { from, to, take, now } = picture;
      const wide = Math.max(width, Math.min(7000, ((to - from) / take.speed) * 70));
      paint(sheet, wide, height, picture, game);
      if (now !== null && wide > width) holder.scrollLeft = ((now - from) / (to - from)) * wide - width * 0.6;
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [game, deep]);
  useEffect(() => {
    if (!deep) return;
    let live = true,
      end = () => {};
    const give = (reason: unknown, pictures: number | null = null) => {
      if (!live) return;
      console.warn('The high graphics of the flight:', reason);
      fail(pictures);
    };
    void (async () => {
      const [{ createSignalScene }, , parts] = await Promise.all([
        import('./earSignalScene'),
        document.fonts?.load("700 64px 'Space Grotesk'").catch(() => []),
        high ? import('./earHd') : null,
      ]);
      if (parts) await painted();
      const sheet = canvas.current;
      if (!live || !sheet) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const scene = createSignalScene(
        sheet,
        game,
        still,
        world,
        parts
          ? {
              parts,
              step: highStep,
              onStep: (to) => (highStep = to),
              onSlow: (pictures) => give('too slow', pictures),
            }
          : undefined,
      );
      const lost = () => give('context lost');
      if (parts) sheet.addEventListener('webglcontextlost', lost);
      let frame = 0;
      const draw = (now: number) => {
        frame = requestAnimationFrame(draw);
        scene.render(pictureOf(game, shown.current), now);
        setReady(true);
      };
      const free = box.current?.parentElement;
      const sized = new ResizeObserver(() => {
        if (free) {
          // In a large window the picture lies under everything: what is free of it is in the middle.
          const whole = sheet.getBoundingClientRect(),
            seen = free.getBoundingClientRect();
          const notes = free.closest('.ear-view')?.querySelector('.ear-strip')?.getBoundingClientRect();
          // In a low window the flight also takes the room beside the line that is read.
          const top = notes && seen.height < 260 ? Math.min(seen.top, notes.bottom) : seen.top;
          scene.cover.top = Math.max(0, top - whole.top);
          scene.cover.bottom = Math.max(0, whole.bottom - seen.bottom);
        }
        scene.resize();
      });
      sized.observe(sheet);
      if (free) sized.observe(free);
      drag.current.move = scene.drag;
      frame = requestAnimationFrame(draw);
      end = () => {
        cancelAnimationFrame(frame);
        sized.disconnect();
        sheet.removeEventListener('webglcontextlost', lost);
        setReady(false);
        drag.current.move = () => {};
        scene.dispose();
      };
    })().catch((reason) => {
      if (high) return give(reason);
      console.error('Signal in 3D:', reason);
      if (live) setFailed(true);
    });
    return () => {
      live = false;
      end();
    };
  }, [game, deep, world, high, attempt, fail]);
  return (
    <div className="ear-signal">
      <div
        className={`ear-signal-box${deep ? ' deep' : ''}`}
        ref={box}
        onPointerDown={(event) => {
          drag.current.x = event.clientX;
        }}
        onPointerMove={(event) => {
          if (!event.buttons || !deep) return;
          drag.current.move(event.clientX - drag.current.x);
          drag.current.x = event.clientX;
        }}
      >
        {/* A canvas keeps its first kind of picture, so each view has its own. */}
        <canvas
          key={deep ? (high ? `high${attempt}` : '3d') : '2d'}
          ref={canvas}
          role="img"
          aria-label={t('Your signal over the wanted notes')}
        />
        {deep && high && !ready && <p className="rocker-wait">{t('Preparing the graphics …')}</p>}
      </div>
      <div className="ear-signal-foot">
        <span className="ear-deep" role="group" aria-label={t('Signal')}>
          {[false, true].map((way) => (
            <button
              key={String(way)}
              type="button"
              aria-pressed={deep === way}
              disabled={way && failed}
              onClick={() => onDeep(way)}
            >
              {way ? '3D' : '2D'}
            </button>
          ))}
        </span>
        {!finding && seen.length > 0 && !game.pass && (
          <span className="ear-takes">
            <button
              type="button"
              className="ear-icon"
              aria-label={t('Earlier pass')}
              disabled={at <= 0}
              onClick={() => setChosen(seen[at - 1])}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            {t('Pass {n}', { n: take?.number ?? 0 })}
            <button
              type="button"
              className="ear-icon"
              aria-label={t('Later pass')}
              disabled={at >= seen.length - 1}
              onClick={() => setChosen(at + 1 === seen.length - 1 ? null : seen[at + 1])}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </span>
        )}
        <small>
          {!guitar ? (
            t('For your signal, set Answer with to Guitar.')
          ) : finding ? (
            deep ? (
              t(
                'The rings show about how high the next note lies. Your pitch is the ship: once it is in, they light up.',
              )
            ) : (
              t(
                'The rings show about how high the next note lies. Your pitch is the line: once it is in, they light up.',
              )
            )
          ) : (
            <>
              <b style={{ color: WANTED }}>{t('Wanted')}</b> ·{' '}
              <b style={{ color: GUITAR }}>{t('Your guitar')}</b>
              {' · '}
              {deep
                ? t('Every gate is the start of a note: your ship should pass it in time.')
                : t('Only the start of a note counts: the closer to its light, the better.')}
              {take && !game.pass && take.levels.length > 0 && loudestOf(take) < QUIET && (
                <> {t('Your signal is very quiet: turn up the input if you can.')}</>
              )}
            </>
          )}
        </small>
      </div>
    </div>
  );
}

function pictureOf(game: EarGameState, take: Take | null): SignalFrame {
  const clock = performance.now();
  if (game.phase === 'find')
    return { take: game.recent, from: clock / 1000 - RECENT, to: clock / 1000, now: null };
  const { notes } = game,
    last = notes[notes.length - 1];
  const speed = take?.speed ?? game.tempo.tempo / 100;
  const from = notes[0].time - 0.5 * speed,
    to = last.time + last.duration + 0.3 * speed;
  const time = take && take === game.pass?.take ? game.timeAt(clock - game.lag) : null;
  return {
    take: take ?? { ...game.recent, notes, speed, window: 0, levels: [], pitch: [], strokes: [] },
    from,
    to,
    now: time,
  };
}

function paint(
  sheet: HTMLCanvasElement,
  width: number,
  height: number,
  { take, from, to, now }: SignalFrame,
  game: EarGameState,
) {
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(width * sharp),
    h = Math.round(height * sharp);
  if (sheet.width !== w || sheet.height !== h) {
    sheet.width = w;
    sheet.height = h;
    sheet.style.width = `${width}px`;
    sheet.style.height = `${height}px`;
  }
  const g = sheet.getContext('2d');
  if (!g) return;
  g.setTransform(sharp, 0, 0, sharp, 0, 0);
  const { notes, speed } = take;
  const finding = game.phase === 'find' && !notes.length;
  const x = (time: number) => ((time - from) / (to - from)) * width * (finding ? HEARD_TO : 1);
  const middle = Math.round(height * 0.54),
    bottom = height - 6;
  const font = (size: number) => `700 ${size}px 'Space Grotesk', 'Inter Variable', system-ui, sans-serif`;
  const colors = stringColors(game.solo.strings.length);
  const fade = (top: number, end: number, stops: [number, string][]) => {
    const light = g.createLinearGradient(0, top, 0, end);
    for (const [at, color] of stops) light.addColorStop(at, color);
    return light;
  };

  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.fillStyle = fade(0, height, [
    [0, '#0a0722'],
    [0.5, '#1d1147'],
    [0.54, '#2c1560'],
    [0.55, '#100a2b'],
    [1, '#08061a'],
  ]);
  g.fillRect(0, 0, width, height);
  g.globalCompositeOperation = 'lighter';

  // Beats, brighter on the one; while searching half seconds that flow past.
  const line = (at: number, color: string) => {
    g.fillStyle = color;
    g.fillRect(Math.round(x(at)), 0, 1, height);
  };
  if (notes.length) {
    const { grid } = game.solo;
    for (let i = Math.ceil(grid.toUnits(from) / grid.beat); ; i++) {
      const units = i * grid.beat,
        time = grid.toTime(units);
      if (!(time < to)) break;
      const one = Math.abs(units / grid.bar - Math.round(units / grid.bar)) < 0.01;
      line(time, one ? '#ff4fd855' : '#8a3ffc44');
    }
  } else for (let time = Math.ceil(from * 2) / 2; time < to; time += 0.5) line(time, '#8a3ffc44');
  g.fillStyle = '#ff4fd888';
  g.fillRect(0, middle, width, 1.5);

  // The time in which a stroke counts: a light round every start, out at the last moment.
  notes.forEach((note, i) => {
    if (!take.window) return;
    const spare = windowOf(notes, i, speed, take.window, take.share) * speed;
    const a = x(note.time - spare),
      b = x(note.time + spare);
    const light = g.createLinearGradient(a, 0, b, 0);
    light.addColorStop(0, '#f5a52400');
    light.addColorStop(0.5, '#f5a5243d');
    light.addColorStop(1, '#f5a52400');
    g.fillStyle = light;
    g.fillRect(a, 0, b - a, height);
  });

  // Pitch: rails in the colours of the strings, over them the light of what was heard.
  const range = finding ? searchRange(game.notes) : pitchRange(take);
  const y = (midi: number) =>
    Math.max(
      6,
      Math.min(middle - 6, middle - 10 - ((midi - range.low) / (range.high - range.low)) * (middle - 30)),
    );
  const thick = Math.max(5, Math.min(13, y(0) - y(0.45) || 8));
  g.lineCap = g.lineJoin = 'round';
  const glowing = (color: string, size: number, strength = 1) => {
    g.strokeStyle = color;
    for (const [wide, alpha] of [
      [3.4, 0.1],
      [2, 0.2],
      [1, 1],
    ]) {
      g.globalAlpha = alpha * strength;
      g.lineWidth = size * wide;
      g.stroke();
    }
    g.globalAlpha = 1;
  };
  notes.forEach((note, i) => {
    const mine = take.strokes.filter((stroke) => stroke.note === i);
    const hit = mine.some((stroke) => stroke.kind === 'hit');
    const missed =
      !hit && (mine.length > 0 || now === null || now > note.time + note.duration + 0.25 * speed);
    const untouched = missed && !take.strokes.length && !take.levels.length;
    // A rail keeps its colour; what has passed steps back. What was missed shows afterwards.
    const lost = now === null && missed && !untouched;
    const past = now === null ? 0 : Math.max(0, Math.min(1, (now - note.time - note.duration) / 0.4 / speed));
    const sounds = now !== null && now >= note.time && !past;
    for (const voice of voicesOf(note)) {
      g.beginPath();
      for (let step = 0; step <= 24; step++)
        g.lineTo(x(note.time + (step / 24) * note.duration * 0.95), y(wantedPitch(voice, step / 24)));
      glowing(
        lost ? '#8a4560' : colors[voice.string],
        thick,
        (lost ? 0.6 : hit && (sounds || now === null) ? 1 : 0.55) * (1 - past * 0.75),
      );
      g.fillStyle = '#ffffff';
      g.globalAlpha = 1 - past * 0.6;
      g.font = font(14);
      g.textAlign = 'left';
      const top = Math.min(y(voice.midi), y(wantedPitch(voice, 0.3)));
      g.fillText(
        note.dead ? deadName([voice]) : noteName(voice.midi),
        x(note.time),
        Math.max(14, top - thick * 1.4 - 4),
      );
      g.globalAlpha = 1;
    }
  });
  if (finding) {
    // The way ahead: tunnels of rings, as high as the next notes, without their names.
    const heard = soundingPitch(take, to),
      wanted = game.notes[game.found];
    const inside = heard !== null && !!wanted && Math.abs(offBy(wanted, heard)) < IN_RING;
    const room = width * (1 - HEARD_TO) - 26,
      gap = 18;
    // No more notes than there is room for.
    const most = Math.max(2, Math.floor(room / 36));
    // While the piece plays it starts from its first note, a page at a time.
    const time = game.playing ? game.timeAt(performance.now()) : null;
    const at = time === null ? null : courseAt(game.notes, time);
    const first = at ? Math.floor(at.note / most) * most : game.found;
    const ahead = courseLengths(game.notes).slice(first, first + most);
    const pixels = Math.min(150, (room - gap * ahead.length) / ahead.reduce((sum, part) => sum + part, 0));
    const tall = Math.max(11, Math.min(24, (y(0) - y(1)) * 1.6));
    let start = width * HEARD_TO + 20;
    let guide: [number, number] | null = null;
    ahead.forEach((part, k) => {
      const i = first + k,
        note = game.notes[i],
        long = part * pixels,
        sounds = game.playing && game.sounding === i,
        next = i === game.found;
      if (at?.note === i) {
        // The light that shows how the piece goes, over to the next tunnel at the end.
        const after = game.notes[i + 1],
          go = at.way * (long + (after ? gap : 0)),
          end = y(wantedPitch(note, Math.min(1, go / long)));
        const over = after ? Math.max(0, (go - long) / gap) : 0;
        guide = [start + go, end + over * ((after ? y(wantedPitch(after, 0)) : end) - end)];
      }
      const many = Math.max(2, Math.round(long / 15));
      for (const voice of voicesOf(note)) {
        const color = note.dead
          ? colors[voice.string]
          : i > game.found
            ? '#9a7bff'
            : next && game.shownString !== null
              ? colors[voice.string]
              : WANTED;
        for (let k = 0; k < many; k++) {
          const along = k / (many - 1);
          g.beginPath();
          g.ellipse(start + along * long, y(wantedPitch(voice, along)), tall * 0.34, tall, 0, 0, 7);
          const wave = Math.max(0, Math.sin(performance.now() / 230 - k * 1.1)) ** 3;
          // Once the pitch is in, the rings light up as a whole.
          const loud = sounds || (next && inside) ? 1 : !next ? 0.35 : 0.5 + 0.3 * wave;
          glowing(color, (k ? 1.5 : 2.5) + (next && inside ? 1 : 0), loud);
        }
      }
      if (game.namedAt(i) || note.dead) {
        g.fillStyle = '#ffffff';
        g.globalAlpha = next || sounds ? 1 : 0.7;
        g.font = font(13);
        g.textAlign = 'left';
        const top = Math.min(...voicesOf(note).map((voice) => y(wantedPitch(voice, 0))));
        g.fillText(struckNames(note), start - 6, Math.max(13, top - tall - 5));
        g.globalAlpha = 1;
      }
      start += long + gap;
    });
    if (guide) {
      const [cx, cy] = guide as [number, number];
      const spot = g.createRadialGradient(cx, cy, 2, cx, cy, 26);
      spot.addColorStop(0, '#ffffff');
      spot.addColorStop(0.25, '#ffd68abb');
      spot.addColorStop(1, '#ffd68a00');
      g.fillStyle = spot;
      g.fillRect(cx - 26, cy - 26, 52, 52);
    }
  }
  g.beginPath();
  let before: [number, number] | null = null;
  for (const [time, midi] of take.pitch) {
    const shown = pitchAt(take, time, midi);
    if (before && time - before[0] < 0.07 * speed && Math.abs(shown - before[1]) < 1.6)
      g.lineTo(x(time), y(shown));
    else g.moveTo(x(time), y(shown));
    before = [time, shown];
  }
  glowing(GUITAR, 3);

  // Level: a glowing range, the wanted one as a line over it.
  const { top, range: span } = levelScale(take);
  const down = (level: number) =>
    bottom - Math.max(0, Math.min(1, (level - top + span) / span)) * (bottom - middle - 42);
  if (take.levels.length) {
    const shape = new Path2D(),
      edge = new Path2D();
    shape.moveTo(x(take.levels[0][0]), bottom);
    // No finer than the picture.
    let column = -Infinity,
      most = -Infinity;
    for (const [time, level] of take.levels) {
      const at = x(time);
      most = Math.max(most, level);
      if (at - column < 2) continue;
      shape.lineTo(at, down(most));
      edge.lineTo(at, down(most));
      column = at;
      most = -Infinity;
    }
    shape.lineTo(column, bottom);
    g.fillStyle = fade(middle + 36, bottom, [
      [0, '#ff5ed2cc'],
      [0.45, '#22d3ee88'],
      [1, '#33249a55'],
    ]);
    g.fill(shape);
    g.strokeStyle = '#7df3ff';
    g.lineWidth = 5;
    g.globalAlpha = 0.18;
    g.stroke(edge);
    g.globalAlpha = 0.9;
    g.lineWidth = 1.5;
    g.stroke(edge);
    g.globalAlpha = 1;
  }
  if (notes.length) {
    g.globalCompositeOperation = 'source-over';
    g.strokeStyle = WANTED;
    g.lineWidth = 1.5;
    g.setLineDash([5, 4]);
    g.beginPath();
    wantedLevels(take, top - 4).forEach(([time, level], i) =>
      i ? g.lineTo(x(time), down(level)) : g.moveTo(x(time), down(level)),
    );
    g.stroke();
    g.setLineDash([]);
    g.globalCompositeOperation = 'lighter';
  }

  // Every stroke: a beam up to its pitch, with how far off it was or what it was.
  g.font = font(13);
  g.textAlign = 'center';
  let taken = -Infinity;
  for (const stroke of take.strokes) {
    const { time, midi, kind } = stroke;
    const color = kind === 'hit' ? GOOD : kind === 'heard' ? GUITAR : BAD;
    const at = x(time),
      up = midi === null ? middle * 0.6 : y(pitchAt(take, time, midi));
    g.fillStyle = fade(up, bottom, [
      [0, `${color}22`],
      [1, color],
    ]);
    g.fillRect(at - 1, up, 2, bottom - up);
    const spot = g.createRadialGradient(at, up, 1, at, up, 16);
    spot.addColorStop(0, '#ffffff');
    spot.addColorStop(0.25, `${color}bb`);
    spot.addColorStop(1, `${color}00`);
    g.fillStyle = spot;
    g.fillRect(at - 16, up - 16, 32, 32);
    const age = now === null ? 1 : (now - time) / speed / WAVE;
    // Only a hit sends out a ring, in the colour of its rail.
    if (age < 1 && kind === 'hit') {
      g.strokeStyle = colors[notes[stroke.note].string];
      g.globalAlpha = Math.max(0, 1 - age);
      g.lineWidth = 3;
      g.beginPath();
      g.arc(at, up, 8 + Math.max(0, age) * 44, 0, 7);
      g.stroke();
      g.globalAlpha = 1;
    }
    // Labels close together take turns in two rows.
    const lower = at - taken < 40;
    taken = lower ? -Infinity : at;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = color;
    g.fillText(
      labelOfStroke(take, stroke),
      Math.max(16, Math.min(width - 16, at)),
      middle + (lower ? 33 : 18),
    );
    g.globalCompositeOperation = 'lighter';
  }
  if (now !== null) {
    g.fillStyle = fade(0, height, [
      [0, '#ffffff00'],
      [0.5, '#ffffffcc'],
      [1, '#ffffff00'],
    ]);
    g.fillRect(x(now) - 1, 0, 2, height);
  }
  g.globalCompositeOperation = 'source-over';
}
