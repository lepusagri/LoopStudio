/**
 * The guitar's signal as a flight in 3D: every wanted note is a glowing rail with a ring at its
 * start, the played pitch a comet that should pass the rings in time, and the level piles up to a
 * landscape behind them. While searching, tunnels of rings tell how high the next notes lie.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  DoubleSide,
  Fog,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  TubeGeometry,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import type { EarGameState } from './earGameState';
import {
  courseAt,
  courseLengths,
  IN_RING,
  labelOfStroke,
  levelScale,
  offBy,
  pitchAt,
  pitchRange,
  searchRange,
  soundingPitch,
  wantedPitch,
  type SignalFrame,
} from './earTake';
import { stringColors } from './laneData';
import { noteName } from './music';

const FONT = "'Space Grotesk', 'Inter Variable', system-ui, sans-serif";
/** The rails lie between these heights. */
const LOW = 1.5;
const COMET = '#7df3ff',
  GOOD = '#63f5a4',
  BAD = '#ff5470';
/** The landscape: columns of this many seconds, and rows going back. */
const STEP = 0.05;
const COLUMNS = 300;
const ROWS = 11;
const MOST_POINTS = 1500;
const SPARKS = 22;
/** While searching: how far ahead of the comet the next tunnel begins, and how long the longest is. */
const AHEAD = 0.8,
  TUNNEL = 2.6,
  BETWEEN = 0.7;
const NEAR = '#ffc24a';
/** The comet while it shows how the piece goes. */
const GUIDE = '#ffd68a';
/** How long a burst is seen (ms). */
const BURST = 800;

type Burst = { at: number; x: number; y: number; ring: Mesh; sparks: Points; ways: Vector3[] };

const noise = (a: number, b: number) => {
  const value = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

export function createSignalScene(canvas: HTMLCanvasElement, game: EarGameState, still: boolean) {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true });
  } catch {
    renderer = new WebGLRenderer({ canvas });
  }
  renderer.setClearColor('#0a0820');
  const scene = new Scene();
  scene.fog = new Fog('#150e38', 14, 42);
  const camera = new PerspectiveCamera(50, 1, 0.1, 200);
  const colors = stringColors(game.solo.strings.length);

  const textures = new Map<string, CanvasTexture>();
  function texture(key: string, w: number, h: number, paint: (g: CanvasRenderingContext2D) => void) {
    let found = textures.get(key);
    if (!found) {
      const sheet = document.createElement('canvas');
      sheet.width = w;
      sheet.height = h;
      paint(sheet.getContext('2d')!);
      found = new CanvasTexture(sheet);
      found.colorSpace = SRGBColorSpace;
      textures.set(key, found);
    }
    return found;
  }
  const glow = texture('glow', 128, 128, (g) => {
    const light = g.createRadialGradient(64, 64, 2, 64, 64, 64);
    light.addColorStop(0, 'rgba(255,255,255,1)');
    light.addColorStop(0.25, 'rgba(255,255,255,.45)');
    light.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = light;
    g.fillRect(0, 0, 128, 128);
  });
  const beam = texture('beam', 8, 128, (g) => {
    const light = g.createLinearGradient(0, 0, 0, 128);
    light.addColorStop(0, 'rgba(255,255,255,0)');
    light.addColorStop(1, 'rgba(255,255,255,1)');
    g.fillStyle = light;
    g.fillRect(0, 0, 8, 128);
  });
  const word = (text: string, color: string) =>
    texture(`word|${text}|${color}`, 256, 96, (g) => {
      g.font = `700 64px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.shadowColor = color;
      g.shadowBlur = 16;
      g.fillStyle = color;
      g.fillText(text, 128, 52);
    });
  const sign = (text: string, color: string, size: number) => {
    const sprite = new Sprite(
      new SpriteMaterial({ map: word(text, color), transparent: true, depthWrite: false, fog: false }),
    );
    sprite.scale.set(size * 2.67, size, 1);
    sprite.userData.size = size;
    return sprite;
  };
  const light = (color: string, size: number, opacity = 1) => {
    const sprite = new Sprite(
      new SpriteMaterial({
        map: glow,
        color,
        opacity,
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: AdditiveBlending,
      }),
    );
    sprite.scale.set(size, size, 1);
    return sprite;
  };
  const free = (object: Object3D) =>
    object.traverse((item) => {
      if (!(
        item instanceof Mesh ||
        item instanceof Points ||
        item instanceof LineSegments ||
        item instanceof Sprite
      ))
        return;
      if (!(item instanceof Sprite)) item.geometry.dispose();
      (item.material as MeshBasicMaterial).dispose();
    });
  const empty = (group: Group) => {
    for (const child of [...group.children]) {
      group.remove(child);
      free(child);
    }
  };

  // The sky goes with the camera: stars and a low sun.
  const sky = new Mesh(
    new PlaneGeometry(170, 85),
    new MeshBasicMaterial({
      fog: false,
      depthWrite: false,
      map: texture('sky', 1024, 512, (g) => {
        const light = g.createLinearGradient(0, 0, 0, 512);
        light.addColorStop(0, '#070518');
        light.addColorStop(0.3, '#150d3c');
        light.addColorStop(0.47, '#4a1a72');
        light.addColorStop(0.545, '#c23a8c');
        light.addColorStop(0.55, '#0e0a28');
        light.addColorStop(1, '#0a0820');
        g.fillStyle = light;
        g.fillRect(0, 0, 1024, 512);
      }),
    }),
  );
  sky.renderOrder = -10;
  const sun = new Mesh(
    new PlaneGeometry(30, 30),
    new MeshBasicMaterial({
      fog: false,
      depthWrite: false,
      transparent: true,
      map: texture('sun', 512, 512, (g) => {
        const halo = g.createRadialGradient(256, 256, 120, 256, 256, 256);
        halo.addColorStop(0, 'rgba(255,90,160,.55)');
        halo.addColorStop(1, 'rgba(255,90,160,0)');
        g.fillStyle = halo;
        g.fillRect(0, 0, 512, 512);
        const light = g.createLinearGradient(0, 110, 0, 400);
        light.addColorStop(0, '#ffe27a');
        light.addColorStop(0.5, '#ff7a6b');
        light.addColorStop(1, '#e0378f');
        g.fillStyle = light;
        g.beginPath();
        g.arc(256, 256, 146, 0, 7);
        g.fill();
        // The stripes of every sunset in an arcade.
        g.globalCompositeOperation = 'destination-out';
        for (let i = 0; i < 7; i++) g.fillRect(0, 236 + i * 24, 512, 3 + i * 2.2);
        // Below the horizon there is none.
        g.clearRect(0, 330, 512, 182);
      }),
    }),
  );
  sun.renderOrder = -9;
  const stars = new Points(
    new BufferGeometry(),
    new PointsMaterial({
      color: '#ffffff',
      size: 1.7,
      sizeAttenuation: false,
      fog: false,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
    }),
  );
  stars.geometry.setAttribute(
    'position',
    new BufferAttribute(
      new Float32Array(
        Array.from({ length: 420 }, (_, i) => [
          (noise(i, 1) - 0.5) * 420,
          6 + noise(i, 2) ** 1.4 * 60,
          0,
        ]).flat(),
      ),
      3,
    ),
  );
  stars.frustumCulled = false;
  stars.renderOrder = -9.5;
  scene.add(sky, stars, sun);

  const world = new Group(),
    track = new Group(),
    strokes = new Group(),
    bursts = new Group(),
    course = new Group();
  scene.add(world);
  world.add(track, strokes, bursts, course);

  // Landscape: dark slopes with glowing ridges, always drawn around the camera.
  const count = (COLUMNS + 1) * ROWS;
  const land = new Float32Array(count * 3),
    tint = new Float32Array(count * 3);
  const slopes: number[] = [],
    ridges: number[] = [];
  for (let row = 0; row < ROWS; row++)
    for (let column = 0; column < COLUMNS; column++) {
      const a = row * (COLUMNS + 1) + column;
      ridges.push(a, a + 1);
      if (row) slopes.push(a, a + 1, a - COLUMNS - 1, a + 1, a - COLUMNS, a - COLUMNS - 1);
    }
  const landAt = new BufferAttribute(land, 3),
    landTint = new BufferAttribute(tint, 3);
  const landscape = (index: number[]) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', landAt);
    geometry.setAttribute('color', landTint);
    geometry.setIndex(index);
    return geometry;
  };
  const slope = new Mesh(
    landscape(slopes),
    new MeshBasicMaterial({
      color: '#171040',
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
    }),
  );
  const ridge = new LineSegments(
    landscape(ridges),
    new LineBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending }),
  );
  slope.frustumCulled = ridge.frustumCulled = false;
  world.add(slope, ridge);

  // The comet's trail: a thin bright ribbon in a wide faint one.
  const ribbon = (opacity: number) => {
    const at = new BufferAttribute(new Float32Array(MOST_POINTS * 6), 3);
    const index: number[] = [];
    for (let i = 0; i < MOST_POINTS - 1; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', at);
    geometry.setIndex(index);
    const mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({
        color: COMET,
        opacity,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        fog: false,
        blending: AdditiveBlending,
      }),
    );
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    return { mesh, at };
  };
  const trail = [
    { ...ribbon(1), half: 0.03 },
    { ...ribbon(0.28), half: 0.08 },
    { ...ribbon(0.1), half: 0.17 },
  ];
  world.add(...trail.map((item) => item.mesh));
  const comet = new Group();
  const core = new Mesh(
      new SphereGeometry(0.13, 20, 14),
      new MeshBasicMaterial({ color: '#ffffff', fog: false }),
    ),
    halo = light(COMET, 2.2, 0.9);
  comet.add(core, halo);
  world.add(comet);

  const floor = new LineSegments(
    new BufferGeometry(),
    new LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  floor.frustumCulled = false;
  world.add(floor);

  let width = 0,
    tall = 0;
  /** Way per second as heard: more in a wide window. */
  let unit = 2.7;
  let drawn: unknown = null,
    drawnKey = '';
  let marked = 0;
  let rails: { tube: MeshBasicMaterial; shine: MeshBasicMaterial; ring: Mesh; color: string }[] = [];
  let live: Burst[] = [];
  let tunnels: { start: number; long: number; rings: Mesh[]; shell: MeshBasicMaterial }[] = [];
  let coursed: unknown = null,
    coursedKey = '',
    passedNotes = 0;
  /** Where the comet flew while the piece was played to one: [along the tunnels, height]. */
  let flown: [number, number][] = [],
    guided = -1;
  let scale = { top: -16, range: 45 };
  let heightNow = LOW + 1;
  let last = 0;
  /** Camera: where it looks along the way, and how far it stands. */
  let eye = { x: 0, distance: 7, side: 1 };
  let fresh = true;
  /** Dragged along the way when looking back at a pass. */
  let pan = 0;

  /** Rails, rings, names and beats of a step. */
  function build({ take, from, to }: SignalFrame, yOf: (midi: number) => number) {
    empty(track);
    rails = [];
    const x = (time: number) => ((time - from) / take.speed) * unit;
    take.notes.forEach((note) => {
      const color = colors[note.string];
      const points: Vector3[] = [];
      for (let i = 0; i <= 16; i++)
        points.push(
          new Vector3(x(note.time + (i / 16) * note.duration * 0.96), yOf(wantedPitch(note, i / 16)), 0),
        );
      const path = new CatmullRomCurve3(points, false, 'chordal');
      const tube = new MeshBasicMaterial({ color, transparent: true, fog: false });
      const shine = new MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        fog: false,
        blending: AdditiveBlending,
      });
      const ring = new Mesh(
        new TorusGeometry(0.5, 0.05, 12, 44),
        new MeshBasicMaterial({ color, transparent: true, fog: false }),
      );
      ring.position.copy(points[0]);
      ring.rotation.y = Math.PI / 2;
      const name = sign(noteName(note.midi), '#ffffff', 0.5);
      name.position.set(points[0].x, points[0].y + 0.85, 0);
      track.add(
        new Mesh(new TubeGeometry(path, 24, 0.07, 8), tube),
        new Mesh(new TubeGeometry(path, 24, 0.2, 10), shine),
        ring,
        name,
      );
      rails.push({ tube, shine, ring, color });
    });
    lines(from, to, (time) => x(time));
  }
  /** The way ahead while searching: a tunnel for every note, as high as the note, without its name. */
  function buildCourse(yOf: (midi: number) => number) {
    empty(course);
    let start = 0;
    const lengths = courseLengths(game.notes);
    tunnels = game.notes.map((note, i) => {
      const long = lengths[i] * TUNNEL;
      const points = Array.from(
        { length: 17 },
        (_, k) => new Vector3(start + (k / 16) * long, yOf(wantedPitch(note, k / 16)), 0),
      );
      const path = new CatmullRomCurve3(points, false, 'chordal');
      const shell = new MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        fog: false,
        blending: AdditiveBlending,
      });
      course.add(new Mesh(new TubeGeometry(path, 32, 0.4, 20), shell));
      const many = Math.max(3, Math.round(long / 0.42));
      const rings = Array.from({ length: many }, (_, k) => {
        const ring = new Mesh(
          new TorusGeometry(0.42, k ? 0.018 : 0.035, 8, 40),
          new MeshBasicMaterial({
            transparent: true,
            depthWrite: false,
            fog: false,
            blending: AdditiveBlending,
          }),
        );
        const part = k / (many - 1);
        ring.position.copy(path.getPointAt(part));
        // A ring faces along the way.
        ring.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), path.getTangentAt(part));
        course.add(ring);
        return ring;
      });
      const tunnel = { start, long, rings, shell };
      start += long + BETWEEN;
      return tunnel;
    });
  }
  /** Where the piece is at `time` while it is played: how far along the tunnels, and how high. */
  function placeAt(time: number, yOf: (midi: number) => number) {
    const { notes } = game,
      before = (time - notes[0].time) / game.clockSpeed;
    if (before < 0) return { note: 0, along: before * unit, y: yOf(wantedPitch(notes[0], 0)) };
    const { note, way } = courseAt(notes, time),
      { start, long } = tunnels[note],
      next = tunnels[note + 1];
    const along = start + way * ((next?.start ?? start + long) - start),
      inside = (along - start) / long;
    const end = yOf(wantedPitch(notes[note], Math.min(1, inside)));
    if (inside <= 1 || !next) return { note, along, y: end };
    // Over to the next tunnel, softly.
    const part = (along - start - long) / BETWEEN;
    const soft = part * part * (3 - 2 * part);
    return { note, along, y: end + (yOf(wantedPitch(notes[note + 1], 0)) - end) * soft };
  }
  /** Moves the tunnels up to the comet and lights the wanted one, warmer the nearer one plays. */
  function fly(heard: number | null, passed: number, now: number, listening: number | null) {
    const place = -(listening ?? (tunnels[game.found]?.start ?? 0) - AHEAD);
    // While the piece plays the tunnels keep exactly to its time.
    course.position.x =
      still || fresh || listening !== null
        ? place
        : course.position.x + (place - course.position.x) * (1 - Math.exp(-passed * 4));
    const wanted = game.notes[game.found];
    const inside = heard !== null && !!wanted && Math.abs(offBy(wanted, heard)) < IN_RING;
    tunnels.forEach(({ rings, shell }, i) => {
      const next = i === game.found,
        sounds = game.playing && game.sounding === i;
      const color =
        i < game.found
          ? GOOD
          : next
            ? inside
              ? GOOD
              : game.shownString === null
                ? NEAR
                : colors[game.notes[i].string]
            : '#9a7bff';
      shell.color.set(color);
      shell.opacity = sounds ? 0.3 : next ? (inside ? 0.28 : 0.13) : 0.05;
      rings.forEach((ring, k) => {
        const material = ring.material as MeshBasicMaterial;
        material.color.set(color);
        // Lights run through the tunnel the way one should fly.
        const wave = still ? 0.5 : Math.max(0, Math.sin(now / 230 - k * 1.1)) ** 3;
        material.opacity = sounds ? 1 : next ? 0.6 + 0.4 * wave : i < game.found ? 0.3 : 0.28;
        ring.scale.setScalar(next && !still ? 1 + 0.06 * wave : 1);
      });
    });
  }
  /** The floor: a line for every beat, brighter on the one, and the lanes going along. */
  function lines(from: number, to: number, x: (time: number) => number) {
    const at: number[] = [],
      tone: number[] = [];
    const add = (a: [number, number], b: [number, number], color: Color, far = 1) => {
      at.push(a[0], 0, a[1], b[0], 0, b[1]);
      tone.push(color.r, color.g, color.b, color.r * far, color.g * far, color.b * far);
    };
    const { grid } = game.solo;
    const beat = new Color('#8a3ffc').multiplyScalar(0.75),
      bar = new Color('#ff4fd8'),
      along = new Color('#3d2a8f');
    const first = Math.floor(grid.toUnits(from) / grid.beat) - 8,
      end = Math.ceil(grid.toUnits(to) / grid.beat) + 12;
    for (let i = first; i <= end; i++) {
      const units = i * grid.beat,
        place = x(grid.toTime(units));
      const one = Math.abs(units / grid.bar - Math.round(units / grid.bar)) < 0.01;
      add([place, 5], [place, -9], one ? bar : beat, 0.4);
    }
    for (let z = -9; z <= 5; z++) add([x(from) - 30, z], [x(to) + 40, z], along);
    floor.geometry.dispose();
    floor.geometry = new BufferGeometry();
    floor.geometry.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
    floor.geometry.setAttribute('color', new BufferAttribute(new Float32Array(tone), 3));
  }

  function burst(x: number, y: number, color: string, now: number) {
    const ring = new Mesh(
      new TorusGeometry(0.5, 0.014, 8, 44),
      new MeshBasicMaterial({
        color,
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: AdditiveBlending,
      }),
    );
    ring.position.set(x, y, 0);
    ring.rotation.y = Math.PI / 2;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(SPARKS * 3), 3));
    const sparks = new Points(
      geometry,
      new PointsMaterial({
        map: glow,
        color,
        size: 0.34,
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: AdditiveBlending,
      }),
    );
    sparks.frustumCulled = false;
    const ways = Array.from({ length: SPARKS }, (_, i) => {
      const turn = (i / SPARKS) * Math.PI * 2 + Math.random();
      const speed = 1.4 + Math.random() * 2.4;
      return new Vector3(Math.random() * 2.2 - 0.4, Math.sin(turn) * speed, Math.cos(turn) * speed);
    });
    bursts.add(ring, sparks);
    live.push({ at: now, x, y, ring, sparks, ways });
  }
  function moveBursts(now: number) {
    live = live.filter((item) => {
      const age = (now - item.at) / BURST;
      if (age >= 1) {
        for (const part of [item.ring, item.sparks]) {
          bursts.remove(part);
          free(part);
        }
        return false;
      }
      const out = 1 - (1 - age) ** 3;
      item.ring.scale.setScalar(1 + out * 2.2);
      (item.ring.material as MeshBasicMaterial).opacity = 1 - age;
      const at = item.sparks.geometry.getAttribute('position') as BufferAttribute;
      item.ways.forEach((way, i) =>
        at.setXYZ(i, item.x + way.x * out, item.y + way.y * out - age * age * 0.9, way.z * out),
      );
      at.needsUpdate = true;
      (item.sparks.material as PointsMaterial).opacity = (1 - age) ** 1.5;
      return true;
    });
  }

  function render(frame: SignalFrame, now: number) {
    if (!width) return;
    const passed = Math.min(0.1, (now - last) / 1000);
    last = now;
    const { take, from, to, now: playing } = frame;
    const finding = !take.notes.length;
    const speed = take.speed;
    // While searching the world flows past; else the step stands still and the camera flies.
    const origin = finding ? to : from;
    const x = (time: number) => ((time - origin) / speed) * unit;
    const range = finding ? searchRange(game.notes) : pitchRange(take);
    const rise = Math.min(3, Math.max(1.3, (range.high - range.low) * 0.26));
    const yOf = (midi: number) =>
      LOW + (Math.max(-0.1, Math.min(1.1, (midi - range.low) / (range.high - range.low))) * rise || 0);

    const key = `${finding}|${take.number}|${from}|${speed}|${unit}`;
    if (!finding && (drawn !== take.notes || key !== drawnKey)) {
      build(frame, yOf);
      empty(strokes);
      marked = 0;
      pan = 0;
      drawn = take.notes;
      drawnKey = key;
    } else if (finding && drawn !== 'finding') {
      empty(track);
      rails = [];
      drawn = 'finding';
      drawnKey = '';
      coursed = null;
      fresh = true;
    }
    course.visible = finding;
    let guide: ReturnType<typeof placeAt> | null = null;
    if (finding) {
      const shape = `${unit}|${rise}`;
      if (coursed !== game.notes || coursedKey !== shape) {
        buildCourse(yOf);
        coursed = game.notes;
        coursedKey = shape;
        passedNotes = game.found;
        course.position.x = AHEAD - (tunnels[game.found]?.start ?? 0);
      }
      const time = game.playing ? game.timeAt(now) : null;
      guide = time === null ? null : placeAt(time, yOf);
      fly(soundingPitch(take, to), passed, now, guide && guide.along);
      if (!guide) {
        flown = [];
        guided = -1;
      } else {
        flown.push([guide.along, guide.y]);
        if (flown.length > 600) flown.shift();
        if (guide.note !== guided && guide.along >= 0 && !still) burst(0, guide.y, GUIDE, now);
        if (guide.along >= 0) guided = guide.note;
      }
      if (game.found > passedNotes && !still) burst(0, heightNow, GOOD, now);
      passedNotes = game.found;
      // Half seconds instead of beats.
      const at: number[] = [],
        tone: number[] = [];
      const a = new Color('#8a3ffc').multiplyScalar(0.6);
      for (let t = Math.floor((to - 9) * 2) / 2; t < to + 6; t += 0.5) at.push(x(t), 0, 5, x(t), 0, -9);
      for (let z = -9; z <= 5; z++) at.push(-30, 0, z, 30, 0, z);
      for (let i = 0; i < at.length / 3; i++) tone.push(a.r, a.g, a.b);
      floor.geometry.dispose();
      floor.geometry = new BufferGeometry();
      floor.geometry.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
      floor.geometry.setAttribute('color', new BufferAttribute(new Float32Array(tone), 3));
      empty(strokes);
      marked = 0;
    }

    // Strokes: a beam from the floor, its label in front, a burst while it is fresh.
    for (; marked < take.strokes.length; marked++) {
      const stroke = take.strokes[marked];
      const good = stroke.kind === 'hit',
        color = good ? GOOD : stroke.kind === 'heard' ? COMET : BAD;
      const at = x(stroke.time),
        height = stroke.midi === null ? LOW + rise / 2 : yOf(pitchAt(take, stroke.time, stroke.midi));
      const post = new Mesh(
        new PlaneGeometry(0.07, height),
        new MeshBasicMaterial({
          map: beam,
          color,
          transparent: true,
          depthWrite: false,
          fog: false,
          blending: AdditiveBlending,
        }),
      );
      post.position.set(at, height / 2, 0.02);
      const spot = light(color, 1.1, 0.8);
      spot.position.set(at, 0.05, 0);
      const label = sign(labelOfStroke(take, stroke), color, 0.46);
      // Neighbours take turns, so that they can be read.
      label.position.set(at, marked % 2 ? 0.78 : 0.36, 0.9);
      strokes.add(post, spot, label);
      if (playing !== null && !still) burst(at, height, good ? GOOD : BAD, now);
    }
    moveBursts(now);

    take.notes.forEach((note, i) => {
      const rail = rails[i];
      if (!rail) return;
      const mine = take.strokes.filter((stroke) => stroke.note === i);
      const hit = mine.some((stroke) => stroke.kind === 'hit');
      const gone = playing === null || playing > note.time + note.duration + 0.25 * speed;
      const sounds = playing !== null && playing >= note.time && playing < note.time + note.duration;
      const missed = !hit && (gone || mine.length > 0);
      rail.tube.color.set(missed ? '#6b5470' : rail.color);
      if (hit) rail.tube.color.lerp(new Color('#ffffff'), sounds ? 0.65 : 0.3);
      rail.tube.opacity = hit ? 1 : missed ? 0.55 : 0.8;
      rail.shine.color.set(missed ? '#7a2a48' : rail.color);
      rail.shine.opacity = hit ? (sounds ? 0.55 : 0.3) : sounds ? 0.3 : 0.13;
      const ring = rail.ring.material as MeshBasicMaterial;
      ring.color.set(hit ? GOOD : missed ? BAD : '#ffffff');
      // Rings on the way breathe, the next one most.
      const ahead = playing === null ? 9 : (note.time - playing) / speed;
      const near = ahead > 0 && ahead < 1.2 ? 1 - ahead / 1.2 : 0;
      ring.opacity = hit || missed ? 0.9 : 0.55 + near * 0.45;
      rail.ring.scale.setScalar(still ? 1 : 1 + near * 0.35);
    });

    // The camera: beside the comet while it flies, before the whole step after it.
    const head = playing === null ? (finding ? x(to) : x(to) / 2) : x(playing);
    const aspect = camera.aspect;
    const flying = playing !== null || finding;
    let goal: typeof eye;
    if (flying)
      // Closer while searching: there the next tunnels matter, not the whole step.
      goal = finding
        ? { x: head + (aspect < 1 ? 0.8 : 1.5), distance: aspect < 1 ? 7.4 : 5.4, side: 1 }
        : { x: head + 1, distance: aspect < 1 ? 9 : aspect < 2 ? 7.4 : 6, side: 1 };
    else {
      const length = x(to);
      const fit = (length / 2 + 0.8) / (Math.tan((camera.fov * Math.PI) / 360) * aspect);
      const distance = Math.max(aspect < 2 ? 7 : 5.8, Math.min(12, fit));
      const room = Math.max(0, length / 2 - distance * Math.tan((camera.fov * Math.PI) / 360) * aspect + 1);
      pan = Math.max(-room, Math.min(room, pan));
      goal = { x: head + (room ? -room + (pan + room) : 0), distance, side: 0.25 };
    }
    const ease = still || fresh ? 1 : 1 - Math.exp(-passed * (flying ? 9 : 3.5));
    fresh = false;
    eye = {
      x: eye.x + (goal.x - eye.x) * ease,
      distance: eye.distance + (goal.distance - eye.distance) * (still ? 1 : ease * 0.5),
      side: eye.side + (goal.side - eye.side) * (still ? 1 : ease * 0.5),
    };
    // Names and numbers stay legible from further away.
    const size = Math.max(1, eye.distance / 6.5);
    for (const group of [track, strokes])
      for (const item of group.children)
        if (item instanceof Sprite && item.userData.size)
          item.scale.set(item.userData.size * size * 2.67, item.userData.size * size, 1);
    const sway = still ? 0 : Math.sin(now / 2600) * 0.25;
    camera.position.set(
      eye.x - eye.side * eye.distance * 0.52 + sway,
      2.4 + eye.distance * 0.14,
      eye.distance,
    );
    camera.lookAt(eye.x + eye.side * 0.8, LOW * 0.75 + rise * 0.35, -0.6);
    // Upright before the camera, its horizon as high as the eye.
    const ahead = camera.getWorldDirection(new Vector3()).setY(0).normalize();
    const turn = Math.atan2(-ahead.x, -ahead.z);
    sky.scale.x = Math.max(1, camera.aspect * 0.8);
    sky.position.copy(camera.position).addScaledVector(ahead, 90);
    sky.position.y += 85 * 0.0475;
    sky.rotation.y = turn;
    stars.position.copy(camera.position).addScaledVector(ahead, 88);
    stars.rotation.y = turn;
    sun.position.copy(camera.position).addScaledVector(ahead, 85);
    sun.position.x += 5 + Math.min(2.5, camera.aspect) * 5;
    sun.position.y += 30 * (330 / 512 - 0.5);
    sun.rotation.y = turn;

    // The landscape of the level, as far as it is seen.
    const aim = levelScale(take);
    scale = {
      range: aim.range,
      top: scale.top + (aim.top - scale.top) * (still ? 1 : Math.min(1, passed * 4)),
    };
    const { levels } = take;
    const begin = Math.floor((origin + ((eye.x - 20) / unit) * speed) / (STEP * speed));
    const row = new Float32Array(COLUMNS + 1);
    const start = begin * STEP * speed;
    let low = 0,
      high = levels.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (levels[mid][0] < start) low = mid + 1;
      else high = mid;
    }
    for (; low < levels.length; low++) {
      const column = Math.floor(levels[low][0] / (STEP * speed)) - begin;
      if (column > COLUMNS) break;
      row[column] = Math.max(row[column], (levels[low][1] - scale.top + scale.range) / scale.range);
    }
    const quiet = new Color('#2a1d80'),
      mid = new Color('#22d3ee'),
      peak = new Color('#ff5ed2'),
      mix = new Color();
    for (let back = 0; back < ROWS; back++)
      for (let column = 0; column <= COLUMNS; column++) {
        const i = back * (COLUMNS + 1) + column;
        const place = begin + column;
        // Each row echoes the level a little softer and rougher.
        const level = Math.min(1, row[Math.max(0, Math.min(COLUMNS, column - (back % 3) + 1))]);
        const shape = Math.sin(((back + 0.6) / ROWS) * Math.PI) ** 0.8;
        const height =
          level ** 1.5 * 2.5 * shape * (0.5 + 0.5 * noise(Math.floor(place / 2), back)) +
          0.05 * noise(place, back + 20);
        land[i * 3] = x(place * STEP * speed);
        land[i * 3 + 1] = height;
        land[i * 3 + 2] = -1.5 - back * 0.55;
        const warm = Math.min(1, height / 1.7);
        if (warm < 0.5) mix.copy(quiet).lerp(mid, warm * 2);
        else mix.copy(mid).lerp(peak, warm * 2 - 1);
        tint[i * 3] = mix.r;
        tint[i * 3 + 1] = mix.g;
        tint[i * 3 + 2] = mix.b;
      }
    landAt.needsUpdate = landTint.needsUpdate = true;

    // The trail, broken where no pitch was heard.
    const { pitch } = take;
    // While listening: the way the comet showed.
    const way: [number, number][] = guide ? flown : pitch;
    for (const { mesh } of trail) mesh.material.color.set(guide ? GUIDE : COMET);
    halo.material.color.set(guide ? GUIDE : COMET);
    let first = Math.max(0, way.length - MOST_POINTS);
    const place = (at: number) => (guide ? at - guide.along : x(at));
    while (first < way.length && place(way[first][0]) < eye.x - 24) first++;
    let points = 0,
      before: { x: number; y: number } | null = null;
    for (let i = first; i < way.length && points < MOST_POINTS - 4; i++) {
      const [time, value] = way[i];
      const here = { x: place(time), y: guide ? value : yOf(pitchAt(take, time, value)) };
      const put = (px: number, py: number, open: number) => {
        for (const { at, half } of trail) {
          at.setXYZ(points * 2, px, py + half * open, 0.03);
          at.setXYZ(points * 2 + 1, px, py - half * open, 0.03);
        }
        points++;
      };
      if (before && !guide && here.x - before.x > 0.07 * unit) {
        // Closed and opened again: no area in between.
        put(before.x, before.y, 0);
        put(here.x, here.y, 0);
      }
      put(here.x, here.y, 1);
      before = here;
    }
    for (const { mesh, at } of trail) {
      at.needsUpdate = true;
      mesh.geometry.setDrawRange(0, Math.max(0, points - 1) * 6);
    }

    comet.visible = flying;
    if (flying) {
      const clock = playing ?? to;
      const heard = pitch.length ? pitch[pitch.length - 1] : null;
      const sounds = !!guide || (heard !== null && clock - heard[0] < 0.12 * speed);
      const height = guide
        ? guide.y
        : sounds && heard
          ? yOf(pitchAt(take, heard[0], heard[1]))
          : finding
            ? heightNow
            : yOf(pitchAt(take, clock, null));
      heightNow += (height - heightNow) * (still || guide ? 1 : 1 - Math.exp(-passed * (sounds ? 26 : 6)));
      comet.position.set(x(clock), heightNow, 0.05);
      const loud = guide
        ? 0.2
        : Math.max(0, Math.min(1, row[Math.floor(clock / (STEP * speed)) - begin] || 0));
      const flicker = still ? 1 : 0.94 + Math.random() * 0.12;
      halo.scale.setScalar((sounds ? 1.9 + loud * 1.9 : 1.1) * flicker);
      (halo.material as SpriteMaterial).opacity = sounds ? 0.95 : 0.4;
      core.scale.setScalar(sounds ? 1 : 0.7);
    }
    // The floor beats along.
    const beat = playing === null || still ? 1 : (game.solo.grid.toUnits(playing) / game.solo.grid.beat) % 1;
    (floor.material as LineBasicMaterial).opacity = 0.5 + 0.5 * Math.exp(-Math.max(0, beat) * 5);
    renderer.render(scene, camera);
  }

  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    width = w;
    tall = h;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(width, tall, false);
    camera.aspect = w / h;
    unit = Math.min(5.5, 2.7 * Math.max(1, camera.aspect) ** 0.5);
    camera.updateProjectionMatrix();
    fresh = true;
  }
  resize();
  return {
    render,
    resize,
    /** Moves along the way by so many pixels. */
    drag(pixels: number) {
      if (width) pan -= (pixels / width) * eye.distance * camera.aspect;
    },
    dispose() {
      free(scene);
      for (const item of textures.values()) item.dispose();
      renderer.dispose();
    },
  };
}
