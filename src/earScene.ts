import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  DoubleSide,
  Fog,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type MeshBasicMaterialParameters,
} from 'three';
import type { EarGameState } from './earGameState';
import { bendAt, stringColors } from './laneData';
import { struckNames, voicesOf, type Voice } from './soloEar';
import type { Spot } from './soloPosition';

/**
 * The solo by ear in 3D, in the look of the note lane (laneScene.ts): notes still searched come as
 * grey gates over the whole part of the neck, which show when but not where; found ones as
 * blocks. The strings lie further apart, because the notes to choose from are tapped there.
 */
export type EarLook = { lowOnTop: boolean; leftHanded: boolean; still: boolean };

const LENGTH = 37;
/** Way of a block per eighth note. */
const UNIT = 4.5;
const GAP = 0.78;
const BASE = 0.62;
const AMBER = '#f5a524';
const FONT = "'Space Grotesk', 'Inter Variable', system-ui, sans-serif";

/** `held`: a found note, which stays at the strings while it sounds. */
/** One string of a note on the lane. */
type Held = Voice & { length: number };
type Item = { mesh: Mesh; at: number; end: number; held?: Held };
export const spotKey = (spot: Spot) => `${spot.string}-${spot.fret}`;

const material = (options: MeshBasicMaterialParameters) =>
  new MeshBasicMaterial({ transparent: true, ...options });
const plane = (
  w: number,
  h: number,
  x: number,
  y: number,
  z: number,
  options: MeshBasicMaterialParameters,
) => {
  const mesh = new Mesh(new PlaneGeometry(w, h), material(options));
  mesh.position.set(x, y, z);
  return mesh;
};
function empty(group: Group) {
  for (const mesh of [...group.children] as Mesh[]) {
    group.remove(mesh);
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
}

export function createEarScene(canvas: HTMLCanvasElement, game: EarGameState, look: EarLook) {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true });
  } catch {
    renderer = new WebGLRenderer({ canvas });
  }
  renderer.localClippingEnabled = true;
  renderer.setClearColor('#0b1417');
  const scene = new Scene();
  scene.fog = new Fog('#12262a', 22, LENGTH + 26);
  const camera = new PerspectiveCamera(60, 1, 0.1, 160);
  const clippingPlanes = [new Plane(new Vector3(0, 0, -1), 0.001)];
  const strings = game.solo.strings.length;
  const colors = stringColors(strings);
  const highest = game.solo.notes.reduce((max, note) => Math.max(max, note.fret), 0);
  const frets = Math.max(15, highest + 3);
  const mirror = look.leftHanded ? -1 : 1;
  const wire = (fret: number) => mirror * fret;
  const xOf = (fret: number) => mirror * (fret - 0.5);
  const yOf = (string: number) => BASE + (look.lowOnTop ? string : strings - 1 - string) * GAP;
  const top = BASE + (strings - 1) * GAP,
    middle = (BASE + top) / 2,
    height = top - BASE + 0.7;
  const zoneOf = (place: { from: number; to: number }) => ({
    w: place.to - place.from + 1,
    x: (wire(place.from - 1) + wire(place.to)) / 2,
  });
  const flat = (
    w: number,
    d: number,
    x: number,
    y: number,
    z: number,
    options: MeshBasicMaterialParameters,
  ) => {
    const mesh = plane(w, d, x, y, z, { depthWrite: false, clippingPlanes, ...options });
    mesh.rotation.x = -Math.PI / 2;
    return mesh;
  };

  const textures = new Map<string, CanvasTexture>();
  function texture(
    key: string,
    w: number,
    h: number,
    paint: (g: CanvasRenderingContext2D, w: number, h: number) => void,
  ): CanvasTexture {
    let found = textures.get(key);
    if (!found) {
      const sheet = document.createElement('canvas');
      sheet.width = w;
      sheet.height = h;
      paint(sheet.getContext('2d')!, w, h);
      found = new CanvasTexture(sheet);
      found.colorSpace = SRGBColorSpace;
      found.anisotropy = 4;
      textures.set(key, found);
    }
    return found;
  }
  const write = (g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) => {
    g.font = `700 84px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.fillText(text, x, y + 5);
  };
  const word = (text: string, color = '#ffffff') =>
    texture(`word|${text}|${color}`, 256, 96, (g, w, h) => write(g, text, w / 2, h / 2, color));
  const plate = (fill: string, line: string, text: string, ink: string, root = false) =>
    texture(['plate', fill, line, text, root].join('|'), 240, 140, (g, w, h) => {
      g.beginPath();
      g.roundRect(7, 7, w - 14, h - 14, 30);
      g.fillStyle = fill;
      g.fill();
      g.lineWidth = 9;
      g.strokeStyle = line;
      g.stroke();
      if (root) {
        g.beginPath();
        g.arc(w / 2, h / 2, 15, 0, 7);
        g.fillStyle = AMBER;
        g.fill();
      }
      write(g, text, w / 2, h / 2, ink);
    });
  const glow = texture('glow', 128, 128, (g, w) => {
    const light = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    light.addColorStop(0, 'rgba(255,255,255,.95)');
    light.addColorStop(0.35, 'rgba(255,255,255,.35)');
    light.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = light;
    g.fillRect(0, 0, w, w);
  });

  const board = new Group(),
    world = new Group(),
    pads = new Group();
  scene.add(world, board, pads);
  const wires: Mesh[] = [],
    lanes: Mesh[] = [],
    numbers: Mesh[] = [];
  for (let fret = 0; fret <= frets; fret++) {
    const lane = flat(0.025, LENGTH, wire(fret), 0.015, -LENGTH / 2, { color: '#7fb0b0', opacity: 0.2 });
    const bar = new Mesh(
      new BoxGeometry(0.055, top - BASE + 0.56, 0.05),
      material({ color: '#c9b98f', fog: false }),
    );
    bar.position.set(wire(fret), middle, 0);
    lanes.push(lane);
    wires.push(bar);
    board.add(lane, bar);
    if (fret) {
      const number = plane(1.28, 0.48, xOf(fret), 0.12, 0.12, {
        fog: false,
        depthWrite: false,
        map: word(String(fret)),
      });
      numbers.push(number);
      board.add(number);
    }
  }
  const wide = frets + 60;
  colors.forEach((color, string) => {
    const x = (mirror * frets) / 2,
      y = yOf(string);
    board.add(
      plane(wide, 0.03 + string * 0.0075, x, y, 0.02, { color, fog: false }),
      plane(wide, 0.26, x, y, 0.015, {
        color,
        fog: false,
        depthWrite: false,
        opacity: 0.12,
        blending: AdditiveBlending,
      }),
    );
  });
  const sky = plane(320, 60, 0, 0, 0, {
    fog: false,
    depthWrite: false,
    transparent: false,
    map: texture('sky', 512, 256, (g, w, h) => {
      const light = g.createLinearGradient(0, 0, 0, h);
      light.addColorStop(0, '#0b1417');
      light.addColorStop(0.5, '#14343a');
      light.addColorStop(0.505, '#0f1d20');
      light.addColorStop(1, '#0b1417');
      g.fillStyle = light;
      g.fillRect(0, 0, w, h);
    }),
  });
  sky.renderOrder = -10;
  scene.add(sky);
  const halo = plane(1, 1, 0, 0, 0.05, {
    fog: false,
    depthWrite: false,
    depthTest: false,
    map: glow,
    blending: AdditiveBlending,
  });
  const gate = plane(1, height, 0, middle, 0.03, {
    color: '#ffffff',
    fog: false,
    depthWrite: false,
    opacity: 0,
  });
  board.add(gate, halo);
  const paint = (mesh: Mesh) => mesh.material as MeshBasicMaterial;

  let items: Item[] = [];
  let drawn = '';
  let zone = { from: 1, to: 4 };
  let cameraX: number | null = null;
  /** Position on the lane, in eighth notes. */
  let position = game.notes[0].at;
  let last = 0;
  let width = 0,
    tall = 0;

  function place() {
    if (cameraX === null || !width) return;
    const half = Math.tan(Math.PI / 6);
    const seen = Math.max(camera.aspect < 1 ? 5 : 8, zone.to - zone.from + 2);
    const distance = Math.max(5.1, seen / 2 / (half * camera.aspect));
    // Flatter than the note lane: that keeps the notes in front large enough to tap.
    camera.position.set(cameraX, 5.3, distance);
    camera.rotation.set(-Math.atan(2.2 / distance), 0, 0, 'YXZ');
    camera.updateMatrixWorld();
    sky.position.set(cameraX, camera.position.y, -LENGTH - 14);
  }

  /** Draws gates, blocks and the notes to choose from anew when the game has changed. */
  function update() {
    const { notes, found, phase, playing, missed, shown, shownString, solo } = game;
    const now = game.placeOf(game.piece);
    const key = [
      game.step.from,
      game.step.to,
      game.half,
      game.cuts.join('.'),
      found,
      phase,
      game.options.level,
      game.namedAt(found),
      game.options.help,
      missed && spotKey(missed),
      shown,
      shownString,
      game.piece,
      playing,
    ].join('|');
    if (key === drawn) return;
    drawn = key;
    empty(world);
    empty(pads);
    items = [];
    const add = (mesh: Mesh, at: number, end = at, held?: Held) => {
      world.add(mesh);
      items.push({ mesh, at, end, held });
    };
    const last = notes[notes.length - 1],
      end = last.at + last.length;
    for (let piece = game.step.from; piece < game.step.to; piece++) {
      const own = game.notesOf(piece),
        { w, x } = zoneOf(game.placeOf(piece)),
        from = own[0].at,
        to = own[own.length - 1].at + own[own.length - 1].length;
      world.add(
        flat(w, (to - from) * UNIT, x, 0, (-(from + to) / 2) * UNIT, { color: '#2b6470', opacity: 0.5 }),
      );
    }
    const { bar, beat } = solo.grid;
    for (let n = Math.ceil(notes[0].at / beat); n * beat <= end; n++) {
      const strong = (n * beat) % bar < 0.01;
      world.add(
        flat(frets, strong ? 0.07 : 0.03, (mirror * frets) / 2, 0.012, -n * beat * UNIT, {
          color: '#d9ece8',
          opacity: strong ? 0.55 : 0.2,
        }),
      );
    }
    notes.forEach((note, i) => {
      const z = -note.at * UNIT,
        long = note.length * UNIT;
      // A dead note shows its place from the start: that cannot be found by ear.
      if (i < found || note.dead) {
        for (const voice of voicesOf(note)) {
          const x = xOf(voice.fret),
            y = yOf(voice.string),
            color = colors[voice.string];
          add(
            plane(0.84, 0.49, x, y, z, {
              map: plate(
                color,
                '#ffffff',
                note.dead ? 'x' : `${voice.fret}${voice.bend ? ' ↑' : ''}`,
                '#0c1214',
              ),
            }),
            note.at,
            note.at + note.length * 0.95,
            { ...voice, length: note.length },
          );
          add(plane(0.035, y - 0.25, x, (y - 0.25) / 2, z - 0.05, { color, opacity: 0.6 }), note.at);
          if (note.length > 1)
            add(
              flat(0.34, long * 0.9, x, y, z - long * 0.45, { color, opacity: 0.7, side: DoubleSide }),
              note.at,
              note.at + note.length,
            );
        }
        return;
      }
      const { w, x } = zoneOf(game.placeOf(game.pieceOf(i))),
        next = i === found && !playing,
        line = { color: next ? AMBER : '#eaf6f2', opacity: 0.9 };
      add(
        plane(w, height, x, middle, z - 0.02, {
          color: next ? AMBER : '#cfe3e0',
          opacity: 0.1,
          depthWrite: false,
        }),
        note.at,
      );
      for (const side of [-1, 1]) {
        add(plane(w, 0.06, x, middle + (side * height) / 2, z, line), note.at);
        add(plane(0.06, height, x + (side * w) / 2, middle, z, line), note.at);
      }
      add(
        plane(1.6, 0.6, x, top + 0.72, z, {
          map: word(
            game.namedAt(i) ? struckNames(note) : `?${note.along.length ? ' ?' : ''}${note.bend ? ' ↑' : ''}`,
            next ? AMBER : '#ffffff',
          ),
          depthWrite: false,
          fog: false,
        }),
        note.at,
      );
      add(
        flat(w - 0.3, long * 0.92, x, 0.02, z - long * 0.46, { color: '#cfe3e0', opacity: 0.22 }),
        note.at,
        note.at + note.length,
      );
    });
    const first = game.edge(game.piece) - game.edge(game.step.from);
    const got = new Set(
      game
        .notesOf(game.piece)
        .slice(0, Math.max(0, found - first))
        .flatMap(voicesOf)
        .map(spotKey),
    );
    const wanted = new Set(shown ? voicesOf(notes[found]).map(spotKey) : []);
    const strings = shownString === null ? [] : voicesOf(notes[found]).map((voice) => voice.string);
    for (const string of strings) {
      const { w, x } = zoneOf(now);
      pads.add(
        plane(w, 0.5, x, yOf(string), 0.055, {
          color: colors[string],
          opacity: 0.45,
          fog: false,
          depthTest: false,
          depthWrite: false,
        }),
      );
    }
    for (const spot of now.choices) {
      const id = spotKey(spot),
        fret = String(spot.fret),
        color = colors[spot.string];
      const map =
        missed && spotKey(missed) === id
          ? plate('#ff6b6b', '#ffffff', fret, '#1b0a0a')
          : got.has(id) || wanted.has(id) || game.isHalf(spot)
            ? plate(color, wanted.has(id) ? AMBER : '#ffffff', fret, '#0c1214')
            : plate('rgba(12,20,23,.88)', '#dbe6ea', '', '#ffffff', game.isRoot(spot));
      pads.add(
        plane(0.8, 0.47, xOf(spot.fret), yOf(spot.string), 0.06, {
          fog: false,
          depthTest: false,
          depthWrite: false,
          map,
          // The other strings step back.
          opacity: !strings.length || strings.includes(spot.string) ? 1 : 0.35,
        }),
      );
    }
    zone = now;
    cameraX ??= zoneOf(zone).x;
    place();
  }

  /** Draws the picture at `now`; whether anything still moves, and whether the camera did. */
  function render(now: number): { moving: boolean; turned: boolean } {
    const passed = Math.min(0.1, (now - last) / 1000);
    last = now;
    let moving: boolean,
      turned = false;
    const time = game.timeAt(now),
      { notes, found, flash } = game;
    if (time !== null && !game.measuring) {
      position = game.solo.grid.toUnits(time);
      moving = true;
    } else {
      // The lane waits at the next note.
      const rest = game.phase === 'find' ? notes[Math.min(found, notes.length - 1)].at : notes[0].at - 1;
      const way = rest - position;
      position = look.still || Math.abs(way) < 0.004 ? rest : position + way * (1 - Math.exp(-passed * 7));
      moving = position !== rest;
    }
    const { w, x } = zoneOf(zone);
    if (cameraX !== null && Math.abs(x - cameraX) > 0.004) {
      cameraX = look.still ? x : cameraX + (x - cameraX) * (1 - Math.exp(-passed * 4));
      place();
      moving = turned = true;
    }
    world.position.z = position * UNIT;
    for (const { mesh, at, end, held } of items) {
      mesh.visible = end >= position - 0.02 && at < position + LENGTH / UNIT;
      if (!held) continue;
      mesh.position.z = -Math.max(position, at) * UNIT;
      if (!held.glide) continue;
      // The block goes along: across the strings with a bend, along them with a slide.
      const moved = bendAt(held.glide, Math.max(0, Math.min(1, (position - at) / held.length)));
      const y = yOf(held.string);
      if (held.bend) mesh.position.y = y + (y > middle ? -1 : 1) * 0.21 * moved;
      else mesh.position.x = xOf(held.fret + moved);
    }
    for (let fret = 0; fret <= frets; fret++) {
      const on = fret >= zone.from - 1 && fret <= zone.to;
      paint(wires[fret]).opacity = on ? 0.95 : 0.3;
      paint(lanes[fret]).opacity = on ? 0.5 : 0.12;
      if (!fret) continue;
      const inside = fret >= zone.from && fret <= zone.to;
      paint(numbers[fret - 1]).opacity = inside ? 1 : 0.35;
      paint(numbers[fret - 1]).color.set(inside ? '#ffd9a8' : '#b9cfcb');
    }
    halo.visible = false;
    paint(gate).opacity = 0;
    const shine = (spot: Spot, strength: number) => {
      halo.visible = true;
      halo.position.set(xOf(spot.fret), yOf(spot.string), 0.08);
      halo.scale.set(1.6 + strength * 1.8, 1.2 + strength * 1.6, 1);
      paint(halo).color.set(colors[spot.string]);
      paint(halo).opacity = 0.3 + strength * 0.7;
    };
    if (time !== null) {
      const i = notes.findIndex((note) => position >= note.at && position < note.at + note.length);
      if (i >= 0) {
        const strength = Math.exp(-(position - notes[i].at) * 2.6);
        if (i >= found) {
          gate.scale.x = w;
          gate.position.x = x;
          paint(gate).opacity = 0.32 * strength;
        } else if (!game.pass || game.pass.hits.has(i)) shine(notes[i], strength);
      }
    } else if (flash && now - flash.at < 450) {
      shine(flash.spot, 1 - (now - flash.at) / 450);
      moving = true;
    }
    renderer.render(scene, camera);
    return { moving, turned };
  }

  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    width = w;
    tall = h;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    place();
  }

  /** Where a spot of the neck lies on the canvas, for the button over it. */
  function boxOf(spot: Spot) {
    const project = (x: number, y: number) => {
      const point = new Vector3(x, y, 0.06).project(camera);
      return { x: ((point.x + 1) / 2) * width, y: ((1 - point.y) / 2) * tall };
    };
    const x = xOf(spot.fret),
      y = yOf(spot.string);
    const at = project(x, y);
    return {
      left: at.x,
      top: at.y,
      width: Math.abs(project(x + 1, y).x - at.x),
      height: Math.abs(project(x, y + GAP).y - at.y),
    };
  }

  resize();
  return {
    update,
    render,
    resize,
    boxOf,
    dispose() {
      scene.traverse((item) => {
        if (!(item instanceof Mesh)) return;
        item.geometry.dispose();
        (item.material as MeshBasicMaterial).dispose();
      });
      for (const item of textures.values()) item.dispose();
      renderer.dispose();
    },
  };
}
export type EarScene = ReturnType<typeof createEarScene>;
