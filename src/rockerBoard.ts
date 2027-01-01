/**
 * The board over the rocker: the note to play next, and nothing else, since more cannot be taken in
 * at speed. He stays where he is on the screen while the world rushes by, so it can always be read.
 */
import { stringColors } from './laneData';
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
const UNKNOWN = '#98a2b3';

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

export function createBoard(game: RockerGame, actor: Actor) {
  const colors = stringColors(game.solo.strings.length);
  let at = -1,
    pop = 0,
    alpha = 0,
    place: Point | null = null;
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
      place = null;
      return [];
    }
    const next = currentNote(game, performance.now());
    // They change places at once: sliding letters could not be read again. A beat tells the same note anew.
    if (next !== at) pop = 1;
    at = next;
    pop *= Math.exp(-passed * 16);

    const large = boardSize(height - cover.top - cover.bottom),
      note = game.notes[at],
      text = note ? game.labelOf(at) : '',
      half = large / 2;
    if (!note) return [];
    // Over him and over all that is about to pass below.
    let low = him.y;
    const over = (x: number, y: number, side = 0) => {
      if (x + side > him.x - half && x - side < him.x + half + AHEAD) low = Math.min(low, y);
    };
    for (const { x, y, size, alpha, text } of names)
      if (alpha > 0.05) over(x, y - size * 0.6, size * (0.25 + text.length * 0.21));
    for (const ring of rings) {
      const { x, y } = spot({ x: ring.x, y: ring.y - HOOP });
      over(x, y, 20);
    }
    for (const bend of bends) {
      const { x, y } = spot({ x: bend.x + bend.long, y: bend.y - bend.high });
      over(x, y - 12, 20);
    }
    const goal = {
      x: Math.max(half + 6, Math.min(width - half - 6, him.x)),
      y: Math.max(cover.top + large / 2 + 4, low - 8 - large / 2),
    };
    if (!place || Math.abs(place.x - goal.x) > width / 3) place = goal;
    place.x += (goal.x - place.x) * Math.min(1, passed * 8);
    // Up in time, down only once it stays free: it must not hop along with him.
    place.y += (goal.y - place.y) * Math.min(1, passed * (goal.y < place.y ? 9 : 0.9));

    const color = text === '?' ? UNKNOWN : colors[note.string];
    return [{ note: at, text, size: large * (1 + pop * 0.1), ...place, alpha, color, board: true }];
  };
}

const mixed = (color: string, white: number) => {
  const value = parseInt(color.slice(1), 16);
  const part = (shift: number) => Math.round(((value >> shift) & 255) * (1 - white) + 255 * white);
  return `rgb(${part(16)},${part(8)},${part(0)})`;
};
/** Draws it around the middle of where the canvas stands. */
export function drawBoard(g: CanvasRenderingContext2D, label: string, size: number, color: string) {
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
    let font = size * high;
    g.font = `700 ${font}px 'Space Grotesk', sans-serif`;
    const room = size * (lines.length > 1 ? 0.6 : 0.72),
      needs = g.measureText(text).width;
    if (needs > room) g.font = `700 ${(font *= room / needs)}px 'Space Grotesk', sans-serif`;
    g.fillText(text, 0, (i - (lines.length - 1) / 2) * size * high * 0.84 + font * 0.35);
  });
}
