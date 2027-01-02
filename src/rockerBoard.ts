/**
 * The board over the rocker, and over the ship of the flight: the note to play next, and nothing else, since more cannot be taken in
 * at speed. Both stay where they are on the screen while the world rushes by, so it can always be read.
 */
import { stringColors } from './laneData';
import { chordOf } from './rockerChords';
import type { Actor } from './rockerActor';
import type { Name } from './rockerNames';
import type { RockerGame } from './rockerState';
import type { Point } from './rockerTrack';

/** Over his feet, with his hair (steps). */
const HIS = 92;
/** What comes this soon moves the board up already (pixels). */
const AHEAD = 130;
/** A ring over its middle (steps). */
const HOOP = 36;
export const UNKNOWN = '#98a2b3';

/** How wide it is (pixels); `height`: of the picture between the controls. */
export const boardSize = (height: number) => Math.round(Math.max(38, Math.min(92, height * 0.17)));
/** What the board needs over everything else (pixels). */
export const boardRoom = (game: RockerGame, height: number) =>
  game.options.board ? boardSize(height) + 10 : 0;

/** What is written on it, line by line: the higher string of a double stop above, or an x and its string. */
export function linesOf(label: string): string[] {
  const name = label.replace('!', ''),
    dead = /^x\((.*)\)$/.exec(name);
  return dead ? ['x', dead[1]] : name.split(' ').reverse();
}

/** The note to be read now: with the music, even where one was missed. */
export function currentNote(game: RockerGame, now: number): number {
  const { notes } = game;
  if (game.phase === 'demo') return Math.max(game.at, game.sounding);
  let at = game.at;
  const head = game.running ? game.playhead(now) : null;
  if (head === null) return at;
  while (at + 1 < notes.length) {
    const { time, bend } = notes[at];
    if (head < time + (notes[at + 1].time - time) * (bend ? 0.85 : 0.5)) break;
    at++;
  }
  return at;
}

/** Something the board must not cover: its middle, its upper edge and half its width (pixels). */
export type Bar = Point & { side: number };
/** Glides over one who stays in his place on the screen; `him`: his head. */
export function createFloat() {
  let place: Point | null = null;
  return {
    away() {
      place = null;
    },
    over(him: Point, bars: Bar[], size: number, width: number, top: number, passed: number): Point {
      const half = size / 2;
      let low = him.y;
      for (const { x, y, side } of bars)
        if (x + side > him.x - half && x - side < him.x + half + AHEAD) low = Math.min(low, y);
      const goal = {
        x: Math.max(half + 6, Math.min(width - half - 6, him.x)),
        y: Math.max(top + half + 4, low - 8 - half),
      };
      if (!place || Math.abs(place.x - goal.x) > width / 3) place = goal;
      place.x += (goal.x - place.x) * Math.min(1, passed * 8);
      // Up in time, down only once it stays free: it must not hop along with him.
      place.y += (goal.y - place.y) * Math.min(1, passed * (goal.y < place.y ? 9 : 0.9));
      return { ...place };
    },
  };
}

export function createBoard(game: RockerGame, actor: Actor) {
  const colors = stringColors(game.solo.strings.length),
    float = createFloat();
  let at = -1,
    pop = 0,
    alpha = 0;
  return (
    spot: (place: Point) => Point,
    names: Name[],
    width: number,
    height: number,
    /** So much of the picture lies under the controls. */
    cover: { top: number; bottom: number },
    passed: number,
  ): Name[] => {
    const { seen, rings, bends } = actor,
      him = spot({ x: seen.x, y: seen.y - HIS });
    const shown =
      game.options.board &&
      him.x > 0 &&
      him.x < width &&
      game.phase !== 'done' &&
      game.phase !== 'clear' &&
      !actor.party;
    alpha += ((shown ? 1 : 0) - alpha) * Math.min(1, passed * 9);
    if (alpha < 0.02) {
      float.away();
      return [];
    }
    const next = currentNote(game, performance.now());
    // They change places at once: sliding letters could not be read again. A beat tells the same note anew.
    if (next !== at) pop = 1;
    at = next;
    pop *= Math.exp(-passed * 16);
    const note = game.notes[at];
    if (!note) return [];

    const size = boardSize(height - cover.top - cover.bottom),
      text = game.labelOf(at);
    // Over him and over all that is about to pass below.
    const bars: Bar[] = [
      ...names
        .filter((one) => one.alpha > 0.05)
        .map(({ x, y, size, text }) => ({ x, y: y - size * 0.6, side: size * (0.25 + text.length * 0.21) })),
      ...rings.map(({ x, y }) => ({ ...spot({ x, y: y - HOOP }), side: 20 })),
      ...bends.map(({ x, y, long, high }) => {
        const top = spot({ x: x + long, y: y - high });
        return { x: top.x, y: top.y - 12, side: 20 };
      }),
    ];
    const place = float.over(him, bars, size, width, cover.top, passed);
    const color = text === '?' ? UNKNOWN : (chordOf(note, colors.length)?.color ?? colors[note.string]);
    return [
      {
        note: at,
        text,
        mark: game.markOf(at),
        size: size * (1 + pop * 0.1),
        ...place,
        alpha,
        color,
        board: true,
      },
    ];
  };
}

const mixed = (color: string, white: number) => {
  const value = parseInt(color.slice(1), 16);
  const part = (shift: number) => Math.round(((value >> shift) & 255) * (1 - white) + 255 * white);
  return `rgb(${part(16)},${part(8)},${part(0)})`;
};
/** Draws it around the middle of where the canvas stands. */
export function drawBoard(
  g: CanvasRenderingContext2D,
  label: string,
  size: number,
  color: string,
  mark = '',
) {
  const lines = linesOf(label),
    edge = size * 0.075,
    high = lines.length > 1 ? 0.84 / lines.length : 0.62;
  g.beginPath();
  g.arc(0, 0, size / 2, 0, Math.PI * 2);
  g.fillStyle = '#0b0910';
  g.fill();
  g.beginPath();
  g.arc(0, 0, size / 2 - edge, 0, Math.PI * 2);
  g.lineWidth = edge;
  g.strokeStyle = color;
  g.stroke();
  g.fillStyle = label === '?' ? '#ffffff' : mixed(color, 0.3);
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  lines.forEach((text, i) => {
    const middle = (i - (lines.length - 1) / 2) * size * high * 0.84 - (mark ? size * 0.06 : 0);
    if (text.includes('→')) return drawSlide(g, text.split('→'), size, middle, lines.length > 1);
    let font = size * high;
    g.font = `700 ${font}px 'Space Grotesk', sans-serif`;
    const room = size * (lines.length > 1 ? 0.6 : 0.72),
      needs = g.measureText(text).width;
    if (needs > room) g.font = `700 ${(font *= room / needs)}px 'Space Grotesk', sans-serif`;
    g.fillText(text, 0, middle + font * 0.35);
  });
  if (!mark) return;
  g.font = `700 ${size * 0.17}px 'Space Grotesk', sans-serif`;
  g.fillStyle = '#ffffff';
  g.fillText(mark, 0, size * 0.34);
}
/** From one name to the next, with arrows so short that the names are as large as they can be. */
function drawSlide(
  g: CanvasRenderingContext2D,
  names: string[],
  size: number,
  middle: number,
  several: boolean,
) {
  const room = size * (several ? 0.62 : 0.7);
  /** An arrow and the space around it, in parts of the letters. */
  const ARROW = 0.36,
    AIR = 0.07;
  let font = size * 0.46;
  const set = () => (g.font = `700 ${font}px 'Space Grotesk', sans-serif`);
  const wide = () =>
    names.reduce((sum, name) => sum + g.measureText(name).width, 0) +
    (names.length - 1) * (ARROW + 2 * AIR) * font;
  set();
  font *= Math.min(1, room / wide());
  set();
  let x = -wide() / 2;
  const tip = font * 0.13;
  g.lineWidth = font * 0.1;
  g.strokeStyle = g.fillStyle;
  names.forEach((name, i) => {
    if (i) {
      const from = x + AIR * font,
        to = from + ARROW * font;
      g.beginPath();
      g.moveTo(from, middle);
      g.lineTo(to, middle);
      g.moveTo(to - tip, middle - tip);
      g.lineTo(to, middle);
      g.lineTo(to - tip, middle + tip);
      g.stroke();
      x = to + AIR * font;
    }
    const { width } = g.measureText(name);
    g.fillText(name, x + width / 2, middle + font * 0.35);
    x += width;
  });
}
