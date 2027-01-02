import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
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
  type Object3D,
} from 'three';
import { bendAt, laneBarAt, stringColors, type Lane, type LaneBar, type LaneNote } from './laneData';
import { slideStops } from './music';

/** Drawing of the note lane. Knows neither React nor the player: it draws a lane at a score time. */
export type LaneLook = {
  /** Low string on top, as when looking down at the guitar. */
  lowOnTop: boolean;
  leftHanded: boolean;
  /** Way of a block per second, one of SPACINGS: more means more room and less to see ahead. */
  speed: number;
  /** No camera moves and no vibrating strings (reduced motion). */
  still: boolean;
};

/** Length of the lane from the strings to where blocks appear. */
const LENGTH = 37;
/** How long before a note its frame closes in on the strings. */
const CLOSING = 0.5;
/** Distance of the strings and height of the lowest one drawn. */
const GAP = 0.46;
const BASE = 0.62;
const BLOCK_W = 0.84;
const BLOCK_H = 0.43;
const OPEN_H = 0.3;
const FONT = "'Space Grotesk', 'Inter Variable', system-ui, sans-serif";
const SIGNS = { bend: '↑', slide: '/', hammer: 'H', pull: 'P', mute: '×', palm: 'PM', vibrato: '~' } as const;
const DOTS = [3, 5, 7, 9, 12, 15, 17, 19, 21, 24];

type Drawn = { note: LaneNote; x: number; y: number; w: number; h: number };
type Item = { mesh: Mesh; until: number; from: number };
type Chunk = { group: Group; items: Item[]; notes: Drawn[]; end: number };

const material = (options: MeshBasicMaterialParameters) =>
  new MeshBasicMaterial({ transparent: true, ...options });

function dispose(object: Object3D) {
  object.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    item.geometry.dispose();
    (item.material as MeshBasicMaterial).dispose();
  });
}

export function createLaneScene(canvas: HTMLCanvasElement, lane: Lane, look: LaneLook) {
  const UNITS = look.speed;
  /** How many seconds of the song lie on the lane. */
  const AHEAD = LENGTH / UNITS;
  // Some graphics drivers refuse a smoothed picture or the strong card: then a plain one will do.
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch {
    renderer = new WebGLRenderer({ canvas });
  }
  renderer.localClippingEnabled = true;
  renderer.setClearColor('#0b1417');
  const scene = new Scene();
  scene.fog = new Fog('#12262a', 22, LENGTH + 26);
  const camera = new PerspectiveCamera(60, 1, 0.1, 160);
  // Nothing is drawn past the strings: held notes shorten there.
  const clippingPlanes = [new Plane(new Vector3(0, 0, -1), 0.001)];
  const textures = new Map<string, CanvasTexture>();
  const colors = stringColors(lane.strings);
  const frets = Math.max(lane.frets + 1, 15);
  const mirror = look.leftHanded ? -1 : 1;
  const wire = (fret: number) => mirror * fret;
  const xOf = (fret: number) => mirror * (fret - 0.5);
  const yOf = (string: number) => BASE + (look.lowOnTop ? string : lane.strings - 1 - string) * GAP;
  const top = BASE + (lane.strings - 1) * GAP;
  const span = (bar: LaneBar) => ({
    w: bar.high - bar.low + 1,
    x: (wire(bar.low - 1) + wire(bar.high)) / 2,
  });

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

  const label = (text: string, size: number) =>
    texture(`label|${text}|${size}`, 256, 96, (g, w, h) => {
      g.font = `700 ${size}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffffff';
      g.fillText(text, w / 2, h / 2 + 4, w - 8);
    });

  /** Front of a block: the string's colour, the fret and how the note is played. */
  function face({ string, fret, technique }: LaneNote, ratio: number) {
    const sign = technique ? SIGNS[technique.kind] : '';
    const dead = technique?.kind === 'mute';
    return texture(
      `face|${string}|${fret}|${sign}|${ratio.toFixed(1)}`,
      Math.round(122 * ratio),
      122,
      (g, w, h) => {
        g.fillStyle = dead ? '#1a2426' : colors[string];
        g.strokeStyle = dead ? colors[string] : '#ffffff';
        g.lineWidth = 9;
        g.beginPath();
        g.roundRect(6, 6, w - 12, h - 12, 26);
        g.fill();
        g.stroke();
        g.fillStyle = dead ? colors[string] : '#0c1214';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `700 78px ${FONT}`;
        g.fillText(String(fret), sign ? w / 2 - 38 : w / 2, h / 2 + 5);
        if (sign) {
          g.font = `700 ${sign.length > 1 ? 44 : 64}px ${FONT}`;
          g.fillText(sign, w / 2 + 52, h / 2 + 5);
        }
      },
    );
  }

  /** Where a held note is at a part `k` of its length: slides go sideways, bends pull the string. */
  function pathAt(note: LaneNote, k: number): [number, number] {
    const part = Math.max(0, Math.min(1, k));
    let x = xOf(note.fret);
    let y = yOf(note.string);
    const how = note.technique;
    if (how?.kind === 'slide') {
      let from = 0;
      for (const [to, at] of slideStops(how)) {
        const e = Math.max(0, Math.min(1, ((part - from) / Math.max(1e-3, at - from) - 0.3) / 0.7));
        x += (xOf(Math.max(1, to)) - x) * e * e * (3 - 2 * e);
        from = at;
      }
    } else if (how?.kind === 'bend')
      // Towards the middle of the neck, so that it never leaves the strings.
      y += (y > (BASE + top) / 2 ? -1 : 1) * 0.21 * bendAt(how.curve, part);
    else if (how?.kind === 'vibrato') y += 0.07 * Math.sin(note.duration * part * 24);
    return [x, y];
  }

  function trail(note: LaneNote) {
    const steps = note.technique && !['palm', 'mute'].includes(note.technique.kind) ? 72 : 1;
    const points: number[] = [];
    const faces: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const [x, y] = pathAt(note, i / steps);
      const z = (-note.duration * i * UNITS) / steps;
      points.push(x - 0.17, y, z, x + 0.17, y, z);
      if (i < steps) {
        const a = i * 2;
        faces.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
    geometry.setIndex(faces);
    return new Mesh(
      geometry,
      material({
        color: colors[note.string],
        opacity: 0.72,
        side: DoubleSide,
        clippingPlanes,
        depthWrite: false,
      }),
    );
  }

  /** The bars near the playback, as they travel towards the player. */
  const world = new Group();
  /** What stands at the front: strings, frets, numbers. */
  const board = new Group();
  scene.add(world, board);
  const chunks = new Map<number, Chunk>();

  function buildChunk(index: number): Chunk {
    const bar = lane.bars[index];
    const group = new Group();
    // Positions count from the bar, so that they stay exact in long songs.
    group.position.z = -bar.start * UNITS;
    const items: Item[] = [];
    const zOf = (time: number) => -(time - bar.start) * UNITS;
    const add = (mesh: Mesh, from: number, until: number) => {
      group.add(mesh);
      items.push({ mesh, from: from - AHEAD, until });
      return mesh;
    };
    const flat = (
      w: number,
      d: number,
      x: number,
      y: number,
      z: number,
      look: MeshBasicMaterialParameters,
    ) => {
      const mesh = new Mesh(
        new PlaneGeometry(w, d),
        material({ clippingPlanes, depthWrite: false, ...look }),
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x, y, z);
      return mesh;
    };
    const { w: handW, x: handX } = span(bar);
    const depth = bar.end - bar.start;
    add(
      flat(handW, depth * UNITS, handX, 0, (-depth * UNITS) / 2, { color: '#2b6470', opacity: 0.5 }),
      bar.start,
      bar.end,
    );
    for (let beat = 0; beat < lane.beats; beat++) {
      const time = bar.start + (depth * beat) / lane.beats;
      const line = beat ? { color: '#a9c9c6', opacity: 0.22 } : { color: '#d9ece8', opacity: 0.6 };
      add(flat(frets, beat ? 0.03 : 0.07, wire(frets / 2), 0.012, zOf(time), line), time, time);
    }

    for (const chord of bar.chords) {
      const ys = chord.strings.map(yOf);
      const low = Math.min(...ys) - 0.3;
      const high = Math.max(...ys) + 0.3;
      const z = zOf(chord.time) - 0.02;
      const plane = (w: number, h: number, x: number, y: number, look: MeshBasicMaterialParameters) => {
        const mesh = new Mesh(new PlaneGeometry(w, h), material(look));
        mesh.position.set(x, y, z);
        return mesh;
      };
      const frame = { color: '#eaf6f2', opacity: 0.85 };
      add(plane(handW, 0.045, handX, low, frame), chord.time, chord.time);
      add(plane(handW, 0.045, handX, high, frame), chord.time, chord.time);
      for (const side of [-1, 1])
        add(
          plane(0.045, high - low, handX + (side * handW) / 2, (low + high) / 2, frame),
          chord.time,
          chord.time,
        );
      add(
        plane(handW, high - low, handX, (low + high) / 2, {
          color: '#8fd0cf',
          opacity: 0.1,
          depthWrite: false,
        }),
        chord.time,
        chord.time,
      );
      if (chord.name)
        add(
          plane(1.9, 0.71, handX - handW / 2 + 0.5, high + 0.36, {
            map: label(chord.name, 72),
            depthWrite: false,
            fog: false,
          }),
          chord.time,
          chord.time,
        );
    }

    let end = bar.end;
    const beat = depth / lane.beats;
    const notes = bar.notes.map((note): Drawn => {
      const open = note.fret === 0;
      const w = open ? handW - 0.12 : BLOCK_W;
      const h = open ? OPEN_H : BLOCK_H;
      const x = open ? handX : xOf(note.fret);
      const y = yOf(note.string);
      const z = zOf(note.time);
      const color = colors[note.string];
      const body = new Mesh(
        new BoxGeometry(w * 0.95, h * 0.88, 0.3),
        material({ color: new Color(color).multiplyScalar(0.5), transparent: false }),
      );
      body.position.set(x, y, z - 0.17);
      add(body, note.time, note.time);
      const front = new Mesh(new PlaneGeometry(w, h), material({ map: face(note, w / h), alphaTest: 0.1 }));
      front.position.set(x, y, z);
      add(front, note.time, note.time);
      if (!open && !note.chord) {
        const height = y - h / 2;
        const stem = new Mesh(new PlaneGeometry(0.035, height), material({ color, opacity: 0.6 }));
        stem.position.set(x, height / 2, z - 0.05);
        add(stem, note.time, note.time);
        add(flat(0.7, 0.13, x, 0.02, z, { color, opacity: 0.85 }), note.time, note.time);
      }
      const shaped = note.technique?.kind === 'slide' || note.technique?.kind === 'bend';
      if (!open && note.technique?.kind !== 'mute' && (shaped || note.duration > beat * 0.8)) {
        const held = trail(note);
        held.position.z = z;
        add(held, note.time, note.time + note.duration);
      }
      end = Math.max(end, note.time + Math.max(0.2, note.duration));
      return { note, x, y, w, h };
    });
    world.add(group);
    return { group, items, notes, end };
  }

  /** Long notes reach into later bars: how many bars back one may still sound. */
  const reach = lane.bars.reduce((most, bar, index) => {
    const last = bar.notes.reduce((time, note) => Math.max(time, note.time + note.duration), 0);
    return Math.max(most, Math.min(16, laneBarAt(lane.bars, last - 1e-3) - index));
  }, 0);

  function follow(time: number) {
    const from = Math.max(0, laneBarAt(lane.bars, time) - reach - 1);
    const to = laneBarAt(lane.bars, time + AHEAD);
    for (const [index, chunk] of chunks)
      if (index < from || index > to || chunk.end < time - 0.1) {
        world.remove(chunk.group);
        dispose(chunk.group);
        chunks.delete(index);
      }
    for (let index = from; index <= to; index++) {
      if (chunks.has(index)) continue;
      const bar = lane.bars[index];
      const end = bar.notes.reduce(
        (last, note) => Math.max(last, note.time + Math.max(0.2, note.duration)),
        bar.end,
      );
      if (end >= time - 0.1) chunks.set(index, buildChunk(index));
    }
  }

  const lanes = Array.from({ length: frets + 1 }, (_, fret) => {
    const line = new Mesh(
      new PlaneGeometry(0.025, LENGTH),
      material({ color: '#7fb0b0', opacity: 0.2, depthWrite: false }),
    );
    line.rotation.x = -Math.PI / 2;
    line.position.set(wire(fret), 0.015, -LENGTH / 2);
    board.add(line);
    return line;
  });

  const front = { fog: false, depthWrite: false } as const;
  const strings = colors.map((color, string) => {
    const geometry = new PlaneGeometry(frets + 44, 0.03 + (string * 0.045) / lane.strings, 320, 1);
    const line = new Mesh(geometry, material({ color, fog: false }));
    line.position.set(wire(frets / 2), yOf(string), 0.02);
    const glow = new Mesh(
      new PlaneGeometry(frets + 44, 0.26),
      material({ ...front, color, opacity: 0.1, blending: AdditiveBlending }),
    );
    glow.position.set(wire(frets / 2), yOf(string), 0.015);
    board.add(line, glow);
    return { line, glow, rest: Float32Array.from(geometry.attributes.position.array), moving: false };
  });

  const wires = Array.from({ length: frets + 1 }, (_, fret) => {
    const bar = new Mesh(
      new BoxGeometry(fret ? 0.055 : 0.13, top - BASE + 0.56, 0.05),
      material({ color: fret ? '#c9b98f' : '#efe6cf', fog: false }),
    );
    bar.position.set(wire(fret), (BASE + top) / 2, 0);
    board.add(bar);
    return bar;
  });
  const numbers = Array.from({ length: frets }, (_, i) => {
    const number = new Mesh(
      new PlaneGeometry(1.28, 0.48),
      material({ ...front, map: label(String(i + 1), 84) }),
    );
    number.position.set(xOf(i + 1), 0.12, 0.12);
    board.add(number);
    return number;
  });
  for (const fret of DOTS.filter((dot) => dot <= frets))
    for (const dy of fret % 12 ? [0] : [-0.55, 0.55]) {
      const dot = new Mesh(
        new CircleGeometry(0.1, 20),
        material({ ...front, color: '#d8e6e2', opacity: 0.28 }),
      );
      dot.position.set(xOf(fret), (BASE + top) / 2 + dy, -0.03);
      board.add(dot);
    }

  const pool = (count: number, look: () => MeshBasicMaterialParameters) =>
    Array.from({ length: count }, () => {
      const mesh = new Mesh(new PlaneGeometry(1, 1), material({ ...front, depthTest: false, ...look() }));
      mesh.visible = false;
      board.add(mesh);
      return mesh;
    });
  /** Frames that close in on the spot of the next note. */
  const targets = pool(16, () => ({
    map: texture('frame', 256, 122, (g, w, h) => {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 12;
      g.beginPath();
      g.roundRect(9, 9, w - 18, h - 18, 28);
      g.stroke();
    }),
  }));
  const halos = pool(14, () => ({
    blending: AdditiveBlending,
    map: texture('halo', 128, 128, (g, w) => {
      const glow = g.createRadialGradient(w / 2, w / 2, 4, w / 2, w / 2, w / 2);
      glow.addColorStop(0, 'rgba(255,255,255,.95)');
      glow.addColorStop(0.35, 'rgba(255,255,255,.35)');
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, w, w);
    }),
  }));
  /** The blocks of the notes that sound now, held at the strings. */
  const heads = pool(14, () => ({ map: label('', 10) }));

  const sky = new Mesh(
    new PlaneGeometry(320, 60),
    new MeshBasicMaterial({
      ...front,
      map: texture('sky', 512, 256, (g, w, h) => {
        const air = g.createLinearGradient(0, 0, 0, h);
        air.addColorStop(0, '#0b1417');
        air.addColorStop(0.5, '#14343a');
        air.addColorStop(0.505, '#0f1d20');
        air.addColorStop(1, '#0b1417');
        g.fillStyle = air;
        g.fillRect(0, 0, w, h);
        const glow = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, 48);
        glow.addColorStop(0, 'rgba(255,176,120,.75)');
        glow.addColorStop(0.4, 'rgba(214,110,92,.28)');
        glow.addColorStop(1, 'rgba(214,110,92,0)');
        g.fillStyle = glow;
        g.fillRect(0, 0, w, h / 2);
      }),
    }),
  );
  sky.renderOrder = -10;
  scene.add(sky);

  let height = 1;
  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    height = h;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  /**
   * The camera follows from the picture's size: the fret numbers lie just above the lower edge,
   * the horizon near the upper one. That gives its height and its tilt for any screen.
   */
  function place(x: number) {
    const portrait = camera.aspect < 1;
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const width = portrait ? 6.8 : 9;
    const distance = Math.max(5.5 + Math.max(0, lane.strings - 6) * 0.5, width / 2 / (half * camera.aspect));
    const below = Math.atan((1 - 80 / height) * half);
    const above = Math.atan((portrait ? 0.5 : 0.8) * half);
    const side = -mirror * (portrait ? 0.5 : 0.9);
    camera.position.set(x + side, 0.1 + distance * Math.tan(below + above), distance);
    camera.rotation.set(-above, Math.atan(side / (distance + 9)), 0, 'YXZ');
    sky.position.set(x, camera.position.y, -LENGTH - 14);
  }

  let cameraX: number | null = null;
  let last = 0;
  /** Draws the lane at a score time; true while something still moves by itself. */
  function render(time: number, now: number): boolean {
    const step = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    follow(time);
    world.position.z = time * UNITS;
    const hand = lane.bars[laneBarAt(lane.bars, time + 0.35)];
    const focus = span(hand).x;
    cameraX =
      cameraX === null || look.still ? focus : cameraX + (focus - cameraX) * (1 - Math.exp(-step * 3.2));
    place(cameraX);
    for (let fret = 0; fret <= frets; fret++) {
      const inside = fret >= hand.low - 1 && fret <= hand.high;
      wires[fret].material.opacity = inside ? 0.95 : 0.3;
      lanes[fret].material.opacity = inside ? 0.5 : 0.12;
      if (!fret) continue;
      const on = fret >= hand.low && fret <= hand.high;
      numbers[fret - 1].material.opacity = on ? 1 : 0.35;
      numbers[fret - 1].material.color.set(on ? '#ffd9a8' : '#b9cfcb');
    }

    const energy = colors.map(() => 0);
    let target = 0;
    let head = 0;
    for (const chunk of chunks.values()) {
      for (const item of chunk.items) item.mesh.visible = item.from < time && item.until >= time - 0.005;
      for (const { note, x, y, w, h } of chunk.notes) {
        const until = note.time - time;
        if (until > 0 && until < CLOSING && target < targets.length) {
          const mesh = targets[target++];
          const grow = 1 + (until / CLOSING) * 0.6;
          mesh.visible = true;
          mesh.position.set(x, y, 0.04);
          mesh.scale.set(w * (note.fret ? grow : 1), h * grow, 1);
          mesh.material.color.set(colors[note.string]);
          mesh.material.opacity = 1 - until / CLOSING;
        }
        const since = -until;
        if (since < 0 || since >= Math.max(0.14, note.duration) || head >= heads.length) continue;
        const [hx, hy] = note.fret ? pathAt(note, since / note.duration) : [x, y];
        const pop = Math.exp(-since * 9);
        const block = heads[head];
        block.visible = true;
        block.material.map = face(note, w / h);
        block.position.set(hx, hy, 0.06);
        block.scale.set(w * (1 + pop * 0.16), h * (1 + pop * 0.16), 1);
        const halo = halos[head++];
        halo.visible = true;
        halo.position.set(hx, hy, 0.05);
        halo.scale.set(w * 1.6 + pop * 1.6, 1 + pop * 1.5, 1);
        halo.material.color.set(colors[note.string]);
        halo.material.opacity = 0.3 + pop * 0.7;
        const ring = note.technique?.kind === 'mute' ? pop : 0.25 + 0.75 * Math.exp(-since * 2.4);
        energy[note.string] = Math.max(energy[note.string], ring);
      }
    }
    for (; target < targets.length; target++) targets[target].visible = false;
    for (; head < heads.length; head++) heads[head].visible = halos[head].visible = false;

    strings.forEach((string, index) => {
      const e = energy[index];
      string.glow.material.opacity = 0.1 + e * 0.5;
      if (look.still || (!e && !string.moving)) return;
      const points = string.line.geometry.attributes.position;
      const swing = Math.sin(now * (0.11 - index * 0.008)) * 0.06 * e;
      for (let i = 0; i < points.count; i++)
        points.setY(i, string.rest[i * 3 + 1] + swing * Math.sin(string.rest[i * 3] * 1.05 + index));
      points.needsUpdate = true;
      string.moving = e > 0;
    });
    renderer.render(scene, camera);
    return Math.abs(focus - cameraX) > 0.005;
  }

  resize();
  return {
    render,
    resize,
    dispose() {
      dispose(scene);
      for (const item of textures.values()) item.dispose();
      renderer.dispose();
    },
  };
}
