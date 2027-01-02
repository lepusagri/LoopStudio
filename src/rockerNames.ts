/**
 * The names of the notes in the jump game: they float over the platforms and are always as large as
 * is good to read, no matter how short a note is or how far away the camera. All pictures share them.
 */
import {
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  type WebGLRenderer,
} from 'three';
import { stringColors } from './laneData';
import { chordOf } from './rockerChords';
import type { Actor } from './rockerActor';
import type { RockerGame } from './rockerState';
import { drawBoard } from './rockerBoard';
import { heightsOf, partsOf, type Point } from './rockerTrack';
import { slidesOf } from './soloEar';

/** In pixels of the page; `x`, `y`: its middle. */
export type Name = Point & {
  note: number;
  text: string;
  size: number;
  alpha: number;
  color: string;
  /** How it is played, in small over the name. */
  mark?: string;
  /** On the board over the rocker (rockerBoard.ts); `size`: how wide that is. */
  board?: boolean;
};

/** The same note again this soon (eighth notes) does not say its name again. */
const AGAIN = 1.1;
/** Over the platform, and so much further up where the rocker is (steps). */
const OVER = 12;
const OVER_HIM = 98;
/** About as wide as it is drawn; the arrow of a slide takes as much as two letters. */
const wideOf = (text: string, size: number) => size * (0.5 + text.replaceAll('→', '--').length * 0.42);

/** Moves names up that would lie on others; the first ones keep their place. Null: no room at all. */
export function spread(names: { x: number; y: number; w: number; h: number }[]): (number | null)[] {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  return names.map(({ x, y, w, h }) => {
    for (let up = 0; up <= 2; up++) {
      const at = y - up * h;
      const free = placed.every(
        (one) => Math.abs(one.x - x) >= (one.w + w) / 2 || Math.abs(one.y - at) >= (one.h + h) / 2,
      );
      if (!free) continue;
      placed.push({ x, y: at, w, h });
      return up * h;
    }
    return null;
  });
}

/** `spot`: where a place of the world is in the picture (pixels). */
export function createNames(game: RockerGame, { platforms, track, hero }: Actor) {
  const colors = stringColors(game.solo.strings.length);
  const chords = game.notes.map((note) => chordOf(note, colors.length));
  /** How far each one has been moved, and how visible and large it is: all of it changes softly. */
  const states = new Map<number, { up: number; over: number; alpha: number; size: number }>();
  /** Said by the one before, which lies close. */
  const quiet = new Set(
    game.notes.flatMap((note, i) => {
      const before = game.notes[i - 1];
      const same =
        before &&
        before.midi === note.midi &&
        before.string === note.string &&
        chords[i - 1]?.name === chords[i]?.name &&
        !before.dead === !note.dead &&
        before.bend === note.bend &&
        !slidesOf(before).length &&
        !slidesOf(note).length &&
        !game.cuts.includes(i) &&
        (track.xAt(note.time) - track.xAt(before.time)) / track.step < AGAIN;
      return same ? [i] : [];
    }),
  );
  return (spot: (place: Point) => Point, width: number, height: number, passed: number): Name[] => {
    const usual = Math.max(19, Math.min(27, 15 + height / 55)),
      ease = Math.min(1, passed * 9);
    const next = game.wanted ? game.at : -1;
    const seen = platforms.flatMap((platform) => {
      const { x, note, slides } = platform;
      if (note < 0) return [];
      const main = note === next || note === game.sounding;
      if (quiet.has(note) && !main && !game.missed.has(note)) return [];
      const { amp } = partsOf(platform),
        y = Math.min(...heightsOf(platform)),
        // What slides has its name over the ramp.
        place = { x: slides ? (slides[0].from + slides.at(-1)!.to) / 2 : amp ? amp.x + amp.w / 2 : x, y },
        at = spot(place);
      if (at.x < -60 || at.x > width + 60) return [];
      const state = states.get(note) ?? { up: 0, over: OVER, alpha: 0, size: usual };
      states.set(note, state);
      // Out of his way while he is there.
      const his = Math.abs(hero.x - place.x) < 46 && Math.abs(hero.y - y) < 90;
      state.over += ((his ? OVER_HIM : OVER) - state.over) * ease;
      state.size += (usual * (main ? 1.5 : 1) * (chords[note] ? 1.3 : 1) - state.size) * ease;
      const text = game.labelOf(note),
        mark = game.markOf(note);
      return [
        {
          note,
          text,
          mark,
          main,
          his,
          state,
          x: at.x,
          y: spot({ x: place.x, y: y - state.over }).y - state.size * 0.62,
          w: wideOf(text, state.size),
          h: state.size * (mark ? 1.55 : 1.05),
        },
      ];
    });
    // The next one first, then from left to right.
    seen.sort((a, b) => Number(b.main) - Number(a.main) || a.note - b.note);
    const ups = spread(seen);
    for (const note of states.keys()) if (!seen.some((one) => one.note === note)) states.delete(note);
    return seen.map(({ note, text, mark, main, his, state, x, y }, i) => {
      const up = ups[i],
        done = game.at > note && game.phase !== 'demo';
      state.up += ((up ?? state.up) - state.up) * ease;
      // On the board he has it over his head already.
      const covered = game.options.board && his;
      state.alpha += ((up === null || covered ? 0 : main ? 1 : done ? 0.6 : 0.85) - state.alpha) * ease;
      const color = main
        ? '#fff3c4'
        : game.missed.has(note)
          ? '#ff8d8d'
          : done
            ? (chords[note]?.color ?? colors[game.notes[note].string])
            : '#ffffff';
      return { note, text, mark, x, y: y - state.up, size: state.size, alpha: state.alpha, color };
    });
  };
}

/** How high its picture is, of its size. */
const tallOf = (mark?: string) => (mark ? 2.6 : 1.5);

/** Draws one around the middle of where the canvas stands. */
export function drawName(g: CanvasRenderingContext2D, text: string, size: number, color: string, mark = '') {
  if (mark) {
    g.save();
    g.translate(0, -size * 0.8);
    drawName(g, mark, size * 0.52, color);
    g.restore();
  }
  g.font = `700 ${size}px 'Space Grotesk', sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.lineWidth = size * 0.24;
  g.strokeStyle = '#120f14';
  g.strokeText(text, 0, 0);
  g.fillStyle = color;
  g.fillText(text, 0, 0);
}

/** Over a finished 3D picture, without its glow and blur. */
export function createNameSheet() {
  const scene = new Scene(),
    camera = new OrthographicCamera(0, 1, 0, -1, -1, 1),
    plane = new PlaneGeometry(1, 1);
  const maps = new Map<string, { map: CanvasTexture; wide: number }>();
  /** One texture for a name in a color, four pixels to one of a usual name. */
  const mapOf = (text: string, color: string, mark = '', onBoard = false) => {
    const key = `${onBoard ? 'board' : ''}${color}${text}/${mark}`;
    let found = maps.get(key);
    if (!found) {
      const size = onBoard ? 224 : 84,
        canvas = document.createElement('canvas');
      canvas.width = onBoard
        ? size
        : Math.ceil(Math.max(wideOf(text, size), mark ? size * 1.5 : 0) + size * 0.5);
      canvas.height = onBoard ? size : Math.ceil(size * tallOf(mark));
      const g = canvas.getContext('2d')!;
      g.translate(canvas.width / 2, canvas.height / 2);
      if (onBoard) drawBoard(g, text, size, color, mark);
      else drawName(g, text, size, color, mark);
      const map = new CanvasTexture(canvas);
      map.colorSpace = SRGBColorSpace;
      maps.set(key, (found = { map, wide: canvas.width / canvas.height }));
    }
    return found;
  };
  const sheets: Mesh<PlaneGeometry, MeshBasicMaterial>[] = [];
  return {
    render(renderer: WebGLRenderer, names: Name[], width: number, height: number, light: number) {
      Object.assign(camera, { left: 0, right: width, top: 0, bottom: -height });
      camera.updateProjectionMatrix();
      // The next one lies on top.
      const shown = names.filter((one) => one.alpha > 0.02).reverse();
      while (sheets.length < shown.length) {
        const material = new MeshBasicMaterial({
          transparent: true,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
          fog: false,
          map: mapOf('?', '#ffffff').map,
        });
        const sheet = new Mesh(plane, material);
        sheet.renderOrder = sheets.length;
        sheets.push(sheet);
        scene.add(sheet);
      }
      sheets.forEach((sheet, i) => {
        const one = shown[i];
        sheet.visible = !!one;
        if (!one) return;
        const { map, wide } = mapOf(one.text, one.color, one.mark, one.board);
        sheet.material.map = map;
        sheet.material.opacity = one.alpha * light;
        sheet.position.set(one.x, -one.y, 0);
        const tall = one.size * (one.board ? 1 : tallOf(one.mark));
        sheet.scale.set(tall * wide, tall, 1);
      });
      const { autoClear } = renderer;
      renderer.autoClear = false;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      renderer.autoClear = autoClear;
    },
    dispose() {
      for (const { map } of maps.values()) map.dispose();
      for (const sheet of sheets) sheet.material.dispose();
      plane.dispose();
    },
  };
}
