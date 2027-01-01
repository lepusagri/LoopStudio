/** The guitar's signal over what was wanted: pitch above, level below, with every stroke heard. */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EarGameState } from './earGameState';
import { isHeard, nearOctave, wantedLevels, wantedPitch, type Take } from './earTake';
import { t } from './i18n';
import { noteName } from './music';
import { windowOf } from './soloEar';

const WANTED = '#f5a524',
  GUITAR = '#4cc9f0',
  GOOD = '#5fd38a',
  BAD = '#ff6b6b';
/** The level shown reaches from the loudest moment this far down (dB). */
const RANGE = 45;
/** A guitar whose strokes stay below this is hard to hear (dBFS). */
const QUIET = -50;
const loudestOf = (take: Take) => take.levels.reduce((most, item) => Math.max(most, item[1]), -Infinity);
/** Seconds of the last sound shown while searching. */
const RECENT = 5;

type Frame = { take: Take; from: number; to: number; now: number | null };

export function EarSignal({ game, guitar }: { game: EarGameState; guitar: boolean }) {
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
  useEffect(() => {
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
      paint(sheet, wide, height, picture);
      if (now !== null && wide > width) holder.scrollLeft = ((now - from) / (to - from)) * wide - width * 0.6;
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [game]);
  return (
    <div className="ear-signal">
      <div className="ear-signal-box" ref={box}>
        <canvas ref={canvas} role="img" aria-label={t('Your signal over the wanted notes')} />
      </div>
      <div className="ear-signal-foot">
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
            t('What the guitar input hears. The line on top is the pitch, every stroke gets a mark.')
          ) : (
            <>
              <b style={{ color: WANTED }}>{t('Wanted')}</b> ·{' '}
              <b style={{ color: GUITAR }}>{t('Your guitar')}</b>
              {' · '}
              {t('Only the start of a note counts, within the bright strip.')}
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

function pictureOf(game: EarGameState, take: Take | null): Frame {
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

function paint(sheet: HTMLCanvasElement, width: number, height: number, { take, from, to, now }: Frame) {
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
  g.clearRect(0, 0, width, height);
  const { notes, speed } = take;
  const x = (time: number) => ((time - from) / (to - from)) * width;
  const middle = Math.round(height * 0.52);
  const font = (size: number) => `600 ${size}px Inter, system-ui, sans-serif`;

  // The time in which a stroke counts.
  notes.forEach((note, i) => {
    if (!take.window) return;
    const spare = windowOf(notes, i, speed, take.window, take.share) * speed;
    g.fillStyle = '#342d20';
    g.fillRect(x(note.time - spare), 0, x(note.time + spare) - x(note.time - spare), height);
  });
  g.fillStyle = '#29313d';
  g.fillRect(0, middle, width, 1);

  // Pitch: what was wanted, then what was heard.
  const heard = take.pitch.map((item) => item[1]);
  const all = notes.length
    ? notes.flatMap((note) => [note.midi, ...(note.glide ?? []).map((point) => note.midi + point[1])])
    : heard.length
      ? heard
      : [55, 67];
  const low = Math.min(...all) - 1.5,
    high = Math.max(...all) + 1.5;
  const y = (midi: number) => middle - 8 - ((midi - low) / (high - low)) * (middle - 26);
  const thick = Math.max(6, Math.min(26, y(0) - y(0.8)));
  notes.forEach((note, i) => {
    const mine = take.strokes.filter((stroke) => stroke.note === i);
    const hit = mine.some((stroke) => stroke.kind === 'hit');
    g.strokeStyle = hit ? GOOD : mine.length ? BAD : WANTED;
    g.globalAlpha = 0.45;
    g.lineWidth = thick;
    g.lineJoin = 'round';
    g.beginPath();
    for (let step = 0; step <= 24; step++) {
      const part = step / 24;
      g.lineTo(x(note.time + part * note.duration), y(wantedPitch(note, part)));
    }
    g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = '#eef1f6';
    g.font = font(13);
    g.textAlign = 'left';
    g.fillText(
      noteName(note.midi),
      x(note.time) + 4,
      y(note.midi + Math.max(0, wantedPitch(note, 0.3) - note.midi)) - thick / 2 - 5,
    );
  });
  const wantedAt = (time: number) => {
    let near = notes[0];
    for (const note of notes) if (note.time <= time + 0.05) near = note;
    return near && wantedPitch(near, Math.min(1, Math.max(0, (time - near.time) / near.duration)));
  };
  g.strokeStyle = GUITAR;
  g.lineWidth = 2.5;
  g.beginPath();
  let before: [number, number] | null = null;
  for (const [time, midi] of take.pitch) {
    const near = wantedAt(time);
    const shown = near === undefined ? midi : nearOctave(midi, near);
    const point: [number, number] = [time, shown];
    if (before && time - before[0] < 0.06 * speed && Math.abs(shown - before[1]) < 1.6)
      g.lineTo(x(time), Math.max(4, Math.min(middle - 4, y(shown))));
    else g.moveTo(x(time), Math.max(4, Math.min(middle - 4, y(shown))));
    before = point;
  }
  g.stroke();

  // Level: the guitar as a filled shape, the wanted one as a line over it.
  const bottom = height - 4;
  const loudest = loudestOf(take);
  const top = Math.max(-56, Math.min(-8, (loudest > -65 ? loudest : -20) + 4)),
    floor = top - RANGE;
  const down = (level: number) =>
    bottom - Math.max(0, Math.min(1, (level - floor) / RANGE)) * (bottom - middle - 36);
  if (take.levels.length) {
    g.fillStyle = '#4cc9f066';
    g.beginPath();
    g.moveTo(x(take.levels[0][0]), bottom);
    for (const [time, level] of take.levels) g.lineTo(x(time), down(level));
    g.lineTo(x(take.levels[take.levels.length - 1][0]), bottom);
    g.fill();
  }
  if (notes.length) {
    g.strokeStyle = WANTED;
    g.lineWidth = 2;
    g.beginPath();
    wantedLevels(take, loudest > -65 ? loudest : -20).forEach(([time, level], i) =>
      i ? g.lineTo(x(time), down(level)) : g.moveTo(x(time), down(level)),
    );
    g.stroke();
  }
  // Every stroke, with how far off it was or what it was.
  g.font = font(12);
  g.textAlign = 'center';
  let taken = -Infinity;
  for (const { time, midi, kind, note } of take.strokes) {
    // Labels close together take turns in two rows.
    const lower = x(time) - taken < 36;
    taken = lower ? -Infinity : x(time);
    const color = kind === 'hit' ? GOOD : kind === 'heard' ? '#eef1f6' : BAD;
    g.strokeStyle = g.fillStyle = color;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x(time), middle + (lower ? 33 : 20));
    g.lineTo(x(time), bottom);
    g.stroke();
    const late = note >= 0 ? Math.round(((time - notes[note].time) / speed) * 100) * 10 : 0;
    const label =
      kind === 'hit' || kind === 'off'
        ? `${late > 0 ? '+' : late < 0 ? '−' : ''}${Math.abs(late)}`
        : midi === null
          ? '×'
          : noteName(midi);
    g.fillText(label, Math.max(14, Math.min(width - 14, x(time))), middle + (lower ? 28 : 15));
  }
  if (now !== null) {
    g.fillStyle = '#eef1f6';
    g.fillRect(x(now) - 1, 0, 2, height);
  }
}
