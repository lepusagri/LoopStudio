/**
 * The guitar's signal as a flight in 3D: every wanted note is a tunnel as high as its pitch, the
 * played pitch a ship that should be in it in time, and the level piles up to a landscape behind
 * them. The world around is one of the levels in earWorlds.ts.
 */
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  DoubleSide,
  Group,
  HalfFloatType,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Points,
  PointsMaterial,
  Scene,
  ShaderMaterial,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  type Object3D,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FALL, type EarGameState } from './earGameState';
import {
  courseAt,
  courseLengths,
  IN_RING,
  labelOfStroke,
  levelScale,
  nextNote,
  offBy,
  pitchAt,
  pitchRange,
  searchRange,
  soundingPitch,
  wantedPitch,
  type SignalFrame,
  type Take,
} from './earTake';
import { createShip } from './earShip';
import { BLURRED, blackHole, buildLane, createWorld, GATE, type Lane, type WorldName } from './earWorlds';
import { stringColors } from './laneData';
import { boardSize, createFloat, UNKNOWN, type Bar } from './rockerBoard';
import { createNameSheet } from './rockerNames';
import type { LadderOptions } from './rockerHd/ladder';
import { struckNames, voicesOf, type EarNote } from './soloEar';
import { noteName } from './music';

const FONT = "'Space Grotesk', 'Inter Variable', system-ui, sans-serif";
/** The rails lie between these heights. */
const LOW = 1.5;
/** The layer of names: drawn last, over the tunnels and without the glow, which would blur them. */
const NAMES = 2;
/** They are never smaller than this (pixels). */
const LETTERS = 17;
/** The landscape: columns of this many seconds, and rows going back. */
const STEP = 0.05;
const COLUMNS = 300;
const ROWS = 11;
const MOST_POINTS = 1500;
const SPARKS = 22;
/** Notes built in one picture at most: more would be felt. */
const MOST_BUILT = 12;
/** Further than this the camera does not fly, it is there at once. */
const FAR_OFF = 40;
/** While searching: how far ahead of the comet the next tunnel begins, and how long the longest is. */
const AHEAD = 0.65,
  TUNNEL = 2,
  BETWEEN = 0.55;
const SHIP = 0.32;
/** How long a burst is seen (ms). */
const BURST = 800;

/** What is to be seen of a note: its tunnels and its name. */
type NotePart = { holder: Group; lanes: Lane[]; name: Sprite | null };
type Burst = { at: number; x: number; y: number; ring: Mesh; sparks: Points; ways: Vector3[] };

const noise = (a: number, b: number) => {
  const value = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/** The highest pitch of a note up to `part` of its length: a bend climbs into what stands above it. */
const peakOf = (note: EarNote, part: number) =>
  Math.max(...voicesOf(note).flatMap((voice) => [0, 0.5, 1].map((k) => wantedPitch(voice, k * part))));

/** The high graphics (earHd), loaded, and how finely this computer can draw them. */
export type High = { parts: typeof import('./earHd') } & LadderOptions;

export function createSignalScene(
  canvas: HTMLCanvasElement,
  game: EarGameState,
  still: boolean,
  level: WorldName,
  high?: High,
) {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer(
      high ? { canvas, antialias: false, powerPreference: 'high-performance' } : { canvas, antialias: true },
    );
  } catch {
    renderer = new WebGLRenderer({ canvas });
  }
  renderer.toneMapping = ACESFilmicToneMapping;
  // The level before may have left the canvas in another state than a fresh one is in.
  renderer.resetState();
  high?.parts.prepare(renderer);
  const scene = new Scene();
  // Something for metal and lacquer to mirror.
  const mirror = new PMREMGenerator(renderer),
    room = mirror.fromScene(new RoomEnvironment(), 0.04);
  mirror.dispose();
  scene.environment = room.texture;
  const fine = high?.parts.createWorldHd(level, scene, renderer);
  const world = fine ?? createWorld(level, scene);
  const { ink } = world;
  renderer.toneMappingExposure = world.exposure;
  /** Light adds up at night; by day it has to cover. */
  const blending = world.bright ? NormalBlending : AdditiveBlending;
  const camera = new PerspectiveCamera(50, 1, 0.1, 900);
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
      g.shadowColor = world.bright ? '#ffffff' : color;
      g.shadowBlur = 16;
      g.fillStyle = color;
      // By day a pale edge, so that it stands off from sea and sky.
      if (world.bright) for (let i = 0; i < 3; i++) g.fillText(text, 128, 52);
      g.fillText(text, 128, 52);
    });
  const sign = (text: string, color: string, size: number) => {
    const sprite = new Sprite(
      new SpriteMaterial({
        map: word(text, color),
        transparent: true,
        depthWrite: false,
        depthTest: false,
        fog: false,
        toneMapped: false,
      }),
    );
    sprite.layers.set(NAMES);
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
        blending,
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

  const stage = new Group(),
    track = new Group(),
    strokes = new Group(),
    bursts = new Group(),
    course = new Group();
  scene.add(stage);
  stage.add(track, strokes, bursts, course);

  // Landscape: dark slopes with glowing ridges, always drawn around the camera.
  const count = (COLUMNS + 1) * ROWS;
  const land = new Float32Array(count * 3),
    tint = new Float32Array(count * 4);
  const slopes: number[] = [],
    ridges: number[] = [];
  for (let row = 0; row < ROWS; row++)
    for (let column = 0; column < COLUMNS; column++) {
      const a = row * (COLUMNS + 1) + column;
      ridges.push(a, a + 1);
      if (row) slopes.push(a, a + 1, a - COLUMNS - 1, a + 1, a - COLUMNS, a - COLUMNS - 1);
    }
  const landAt = new BufferAttribute(land, 3),
    landTint = new BufferAttribute(tint, 4);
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
      // Darker than its ridges, and fading out where it is quiet.
      color: world.bright ? '#9cc4e0' : '#3a3358',
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
    }),
  );
  const ridge = new LineSegments(
    landscape(ridges),
    new LineBasicMaterial({ vertexColors: true, transparent: true, blending }),
  );
  slope.frustumCulled = ridge.frustumCulled = false;
  stage.add(slope, ridge);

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
        color: ink.heard,
        opacity,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        fog: false,
        blending,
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
  stage.add(...trail.map((item) => item.mesh));
  const ship = (high?.parts.createShipHd ?? createShip)(world.ship),
    halo = light(ink.heard, 2.2, 0.9);
  ship.group.rotation.order = 'YZX';
  halo.renderOrder = -1;
  stage.add(halo, ship.group);
  // A haze between the world and the tunnels, so that they stand out.
  const haze = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({
      color: world.bright ? '#d9f0ff' : '#05040f',
      opacity: world.haze,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    }),
  );
  haze.renderOrder = -5;
  scene.add(haze);
  const backdrop = new Vector2();
  // What is far off is drawn small and blurred once: the eye stays at the tunnels, and it costs less.
  const far = world.blur && !high ? new WebGLRenderTarget(4, 4, { type: HalfFloatType, samples: 4 }) : null;
  if (far) {
    const sheet = new Mesh(
      new PlaneGeometry(2, 2),
      new ShaderMaterial({
        depthTest: false,
        depthWrite: false,
        uniforms: { map: { value: far.texture }, reach: { value: backdrop } },
        vertexShader: 'varying vec2 p;void main(){p=uv;gl_Position=vec4(position.xy,1.,1.);}',
        fragmentShader: `uniform sampler2D map;uniform vec2 reach;varying vec2 p;
          void main(){vec3 c=texture2D(map,p).rgb;float all=1.;
          for(int i=1;i<20;i++){float k=float(i),a=k*2.39996,l=sqrt(k/19.);float w=exp(-l*l*1.5);
          c+=texture2D(map,p+vec2(cos(a),sin(a))*l*reach*2.).rgb*w;all+=w;}
          gl_FragColor=vec4(c/all,1.);}`,
      }),
    );
    sheet.frustumCulled = false;
    sheet.renderOrder = -1000;
    scene.add(sheet);
  }
  const hole = blackHole();
  hole.mesh.scale.setScalar(1.9);
  stage.add(hole.mesh);
  /** When the ship last stumbled over a wrong note, was swallowed, or came out again (ms). */
  let stumbled = -Infinity,
    swallowed = -Infinity,
    emerged = -Infinity;
  let said: unknown = game.message,
    gone = 0;
  let tilt = 0,
    power = 0.3;
  // While searching: the height of the wanted note, drawn back to the ship, and which way to go.
  const DOTS = 16;
  const dots = new Points(
      new BufferGeometry(),
      new PointsMaterial({
        map: glow,
        size: world.bright ? 0.34 : 0.2,
        transparent: true,
        depthWrite: false,
        fog: false,
        blending,
      }),
    ),
    pointer = new Mesh(new ConeGeometry(0.13, 0.3, 4), new MeshBasicMaterial({ fog: false }));
  dots.geometry.setAttribute('position', new BufferAttribute(new Float32Array(DOTS * 3), 3));
  dots.frustumCulled = false;
  stage.add(dots, pointer);

  const floor = new LineSegments(
    new BufferGeometry(),
    new LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending,
      depthWrite: false,
    }),
  );
  floor.frustumCulled = false;
  stage.add(floor);

  let sharp = Math.min(1.75, window.devicePixelRatio || 1);
  let since = 0,
    slow = 16,
    frames = 0;
  // Lights that glow over their edge.
  const lens = fine && high!.parts.createLens(renderer, scene, camera, fine, high!);
  // Without the lens of the high graphics: a glow (both stay unused and tiny with it).
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const shine = new UnrealBloomPass(new Vector2(256, 256), ...world.bloom);
  composer.addPass(shine);
  composer.addPass(new OutputPass());
  let width = 0,
    tall = 0;
  /** What the controls hide of the picture above and below (pixels). */
  const cover = { top: 0, bottom: 0 };
  /** Way per second as heard: more in a wide window. */
  let unit = 2.7;
  let drawn: unknown = null,
    drawnKey = '';
  let marked = 0;
  /** When a note was hit the last time (ms). */
  let lit = -Infinity;
  /** A lane for every string of a note. */
  let rails: (NotePart | undefined)[] = [];
  /** What stands for each stroke. */
  let marks: (Object3D[] | undefined)[] = [];
  let live: Burst[] = [];
  let tunnels: { start: number; long: number; part: NotePart | undefined }[] = [];
  let coursed: unknown = null,
    coursedKey = '',
    passedNotes = 0;
  /** Where the comet flew while the piece was played to one: [along the tunnels, height]. */
  let flown: [number, number][] = [],
    guided = -1;
  let scale = { top: -16, range: 45 };
  /** Of the notes shown, found once. */
  let ranged: { notes: EarNote[]; finding: boolean; range: ReturnType<typeof pitchRange> } | null = null;
  /** The loudest moment of a pass, which only grows. */
  let loudest = { take: null as unknown, count: 0, most: -Infinity };
  function scaleOf(take: Take) {
    if (loudest.take !== take.levels) loudest = { take: take.levels, count: 0, most: -Infinity };
    for (; loudest.count < take.levels.length; loudest.count++)
      loudest.most = Math.max(loudest.most, take.levels[loudest.count][1]);
    return levelScale({ ...take, levels: take.levels.length ? [[0, loudest.most]] : [] });
  }
  let heightNow = LOW + 1;
  let last = 0;
  /** Camera: where it looks along the way, and how far it stands. */
  let eye = { x: 0, distance: 7, side: 1 };
  let fresh = true;
  /** While searching: where the ship is along the tunnels, and how high a pitch lies there. */
  let at = 0,
    heightOf: (midi: number) => number = () => LOW;
  /** Dragged along the way when looking back at a pass. */
  let pan = 0;

  /** The next note on a board over the ship, as in the jump game. */
  const sheet = createNameSheet(),
    float = createFloat(),
    spotted = new Vector3();
  let told = -1,
    pop = 0,
    seen = 0;
  const spot = (x: number, y: number) => {
    spotted.set(x, y, 0).project(camera);
    return { x: ((spotted.x + 1) / 2) * width, y: ((1 - spotted.y) / 2) * tall };
  };
  const largeOf = (shown: number) => Math.max(46, boardSize(shown));
  /** `next`: which note, -1 none; `named`: its name is no secret. */
  function showBoard(next: number, named: boolean, notes: EarNote[], passed: number) {
    const note = notes[next],
      shown = game.options.board && !!note;
    seen += ((shown ? 1 : 0) - seen) * (still ? 1 : Math.min(1, passed * 9));
    if (!shown || seen < 0.02) {
      if (told >= 0)
        for (const group of [track, course]) for (const item of group.children) item.visible = true;
      float.away();
      told = -1;
      return;
    }
    if (next !== told) pop = still ? 0 : 1;
    told = next;
    pop *= Math.exp(-passed * 16);
    const { x, y } = ship.group.position,
      size = largeOf(tall - cover.top - cover.bottom);
    const names = [track, course]
      .filter((group) => group.visible)
      .flatMap((group) => group.children)
      .filter((item) => item instanceof Sprite && item.userData.size && item.material.opacity > 0.1);
    const bars: Bar[] = names.map((item) => {
      const { position: at, scale } = item,
        top = spot(at.x, at.y + scale.y * 0.4);
      return { ...top, side: spot(at.x + scale.x * 0.2, at.y).x - top.x };
    });
    const place = float.over(spot(x, y + 0.75), bars, size, width, cover.top, passed);
    // A name right behind the board could not be read, and would only disturb.
    names.forEach((item, i) => {
      const { x, y, side } = bars[i];
      item.visible = Math.abs(x - place.x) > size / 2 + side || Math.abs(y + 8 - place.y) > size / 2 + 6;
    });
    const text = named || note.dead ? struckNames(note) : '?',
      color = text === '?' ? UNKNOWN : colors[note.string];
    sheet.render(
      renderer,
      [{ note: next, text, size: size * (1 + pop * 0.1), ...place, alpha: seen, color, board: true }],
      width,
      tall,
      1,
    );
  }

  /**
   * A whole song has thousands of notes: only those around the camera are there, and those ahead are
   * built a few at a time. `begin` and `end`: along the way.
   */
  function inView(begin: number, end = begin) {
    const reach = Math.max(18, eye.distance * camera.aspect * 1.1);
    return end > eye.x - reach && begin < eye.x + reach * 1.5;
  }
  function drop(into: Group, parts: (Object3D | null | undefined)[]) {
    for (const part of parts)
      if (part) {
        into.remove(part);
        free(part);
      }
  }
  /** Tunnels of a note, one for every string, with its name over them. */
  function buildNote(
    into: Group,
    note: EarNote,
    way: { start: number; long: number; gates?: number; yOf: (midi: number) => number },
  ): NotePart {
    const holder = new Group();
    const lanes = voicesOf(note).map((voice) =>
      buildLane(
        world,
        holder,
        Array.from(
          { length: 17 },
          (_, k) => new Vector3(way.start + (k / 16) * way.long, way.yOf(wantedPitch(voice, k / 16)), 0),
        ),
        way.gates,
      ),
    );
    into.add(holder);
    return { holder, lanes, name: null };
  }
  function buildRail(note: EarNote, x: (time: number) => number, yOf: (midi: number) => number) {
    const start = x(note.time);
    // One gate for the moment that counts; the tunnel behind it is the length of the note.
    const part = buildNote(track, note, {
      start,
      long: x(note.time + note.duration * 0.92) - start,
      gates: 1,
      yOf,
    });
    // The names of two strings stand together over the upper one.
    const voices = [...voicesOf(note)].sort((a, b) => a.midi - b.midi);
    const name = sign(
      note.dead ? struckNames(note) : voices.map((voice) => noteName(voice.midi)).join(' '),
      note.dead ? colors[note.string] : ink.text,
      0.5,
    );
    name.position.set(start, yOf(peakOf(note, 0.3)) + GATE + 0.34, 0);
    track.add(name);
    part.name = name;
    return part;
  }
  /** Where the next tunnel begins; once all are found, it flies out of the last one. */
  function nextStart() {
    const last = tunnels[tunnels.length - 1];
    return tunnels[game.found]?.start ?? (last ? last.start + last.long + AHEAD * 2 : 0);
  }
  /** The way ahead while searching: a tunnel for every note, as high as the note, without its name. */
  function buildCourse(yOf: (midi: number) => number) {
    empty(course);
    let start = 0;
    const lengths = courseLengths(game.notes);
    heightOf = yOf;
    tunnels = game.notes.map((_, i) => {
      const tunnel = { start, long: lengths[i] * TUNNEL, part: undefined };
      start += tunnel.long + BETWEEN;
      return tunnel;
    });
  }
  /** The name of a note over its tunnel. */
  function nameOf(note: EarNote, x: number, yOf: (midi: number) => number) {
    const name = sign(struckNames(note), note.dead ? colors[note.string] : ink.text, 0.42);
    name.position.set(x, yOf(peakOf(note, 0.7)) + GATE + 0.3, 0);
    course.add(name);
    return name;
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
  /** Lights the tunnels: the wanted one most, and more once the played pitch is right. */
  function glowCourse(heard: number | null, time: number, soften: number) {
    const wanted = game.notes[game.found];
    const inside = heard !== null && !!wanted && Math.abs(offBy(wanted, heard)) < IN_RING;
    let built = 0;
    tunnels.forEach((tunnel, i) => {
      const { start, long } = tunnel,
        note = game.notes[i];
      if (!inView(start, start + long)) {
        if (tunnel.part) drop(course, [tunnel.part.holder, tunnel.part.name]);
        tunnel.part = undefined;
        return;
      }
      if (!tunnel.part) {
        if (++built > MOST_BUILT) return;
        tunnel.part = buildNote(course, note, { start, long, yOf: heightOf });
      }
      // Searched for long enough, a note gets its name as well.
      if (!tunnel.part.name && (note.dead || game.namedAt(i)))
        tunnel.part.name = nameOf(note, start + long * 0.3, heightOf);
      const { lanes, name } = tunnel.part;
      const next = i === game.found,
        past = i < game.found;
      const sounds = game.playing && game.sounding === i;
      const loud = sounds
        ? 0.45
        : next
          ? inside
            ? 1.1
            : 0.6
          : past
            ? 0.35
            : world.bright
              ? 0.6
              : world.blur
                ? 0.5
                : 0.3;
      if (name) {
        const goal = past && !game.playing ? 0 : 1;
        name.material.opacity += (goal - name.material.opacity) * soften;
      }
      lanes.forEach((lane, k) => {
        // Where the string is known, the tunnel has its colour.
        const { string } = voicesOf(game.notes[i])[k];
        const own = game.shownString === null ? world.colors.next : colors[string];
        lane.paint(
          sounds
            ? world.colors.sounds
            : game.notes[i].dead
              ? colors[string]
              : next
                ? own
                : past
                  ? world.colors.next
                  : world.colors.later,
          loud,
          time,
          soften,
        );
        // Found ones make room; while the piece plays, all of it is there.
        lane.fade(past && !game.playing ? 0 : 1, soften * 0.6);
      });
    });
    return inside;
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
    const beat = new Color(ink.beat).multiplyScalar(0.75),
      bar = new Color(ink.bar),
      along = new Color(ink.beat).multiplyScalar(world.bright ? 0.9 : 0.35);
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

  function showHole(x: number, y: number, open: number, now: number) {
    hole.mesh.visible = open > 0.01;
    hole.mesh.position.set(x, y, 0.2);
    hole.mesh.quaternion.copy(camera.quaternion);
    hole.material.uniforms.time.value = still ? 0 : now / 1000;
    hole.material.uniforms.open.value = open;
  }
  function burst(x: number, y: number, color: string, now: number) {
    const ring = new Mesh(
      new TorusGeometry(0.5, 0.014, 8, 44),
      new MeshBasicMaterial({
        color,
        transparent: true,
        depthWrite: false,
        fog: false,
        blending,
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
        blending,
      }),
    );
    sparks.frustumCulled = false;
    const ways = Array.from({ length: SPARKS }, (_, i) => {
      const turn = (i / SPARKS) * Math.PI * 2 + Math.random();
      const speed = 1.4 + Math.random() * 2.4;
      return new Vector3(Math.random() * 2.2 - 0.4, Math.sin(turn) * speed, Math.cos(turn) * speed);
    });
    lens?.burst(x, y, GATE, color);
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
    const { take, from, to } = frame;
    const finding = !take.notes.length;
    // A failed pass: the ship stays at the end, where the black hole opens.
    const fall = game.fell === null || finding ? null : Math.min(1, (now - game.fell) / 1000 / FALL);
    if (fall !== null) swallowed = now;
    else if (frame.now !== null && now - swallowed < 600) {
      emerged = now;
      swallowed = -Infinity;
    }
    const playing = fall === null ? frame.now : to;
    if (said !== game.message) {
      said = game.message;
      if (finding && game.message.tone === 'bad') stumbled = now;
    }
    const speed = take.speed;
    // While searching the ship waits before the next tunnel and its trail flows past; else it flies.
    if (finding && coursed === game.notes) {
      const time = game.playing ? game.timeAt(now) : null;
      const goal = nextStart() - AHEAD;
      at += (goal - at) * (still || fresh || Math.abs(goal - at) > FAR_OFF ? 1 : 1 - Math.exp(-passed * 4));
      if (time !== null) at = placeAt(time, heightOf).along;
    }
    const origin = finding ? to : from;
    const x = (time: number) => (finding ? at : 0) + ((time - origin) / speed) * unit;
    const asked = finding ? game.notes : take.notes;
    if (ranged?.notes !== asked || ranged.finding !== finding)
      ranged = { notes: asked, finding, range: finding ? searchRange(asked) : pitchRange(take) };
    const { range } = ranged;
    // Slim tunnels, tall steps: a whole tone bend climbs by about the width of its tunnel. Where little
    // of the picture can be seen, lower steps let the camera stay closer.
    const shown = Math.max(120, tall - cover.top - cover.bottom);
    const room = Math.max(0, Math.min(1, (shown - 260) / 260));
    const rise = Math.min(2.4 + 1.8 * room, Math.max(1.8, (range.high - range.low) * 0.42));
    const yOf = (midi: number) =>
      LOW + (Math.max(-0.1, Math.min(1.1, (midi - range.low) / (range.high - range.low))) * rise || 0);
    if (finding) heightOf = yOf;

    const key = `${finding}|${take.number}|${from}|${speed}|${unit}`;
    if (!finding && (drawn !== take.notes || key !== drawnKey)) {
      empty(track);
      rails = [];
      lines(from, to, x);
      empty(strokes);
      marks = [];
      marked = 0;
      // Looked at without playing, a long way begins at its start.
      pan = -Infinity;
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
    floor.visible = !finding;
    if (finding) {
      const shape = `${unit}|${rise}|${game.options.help}`;
      if (coursed !== game.notes || coursedKey !== shape) {
        buildCourse(yOf);
        coursed = game.notes;
        coursedKey = shape;
        passedNotes = game.found;
        at = nextStart() - AHEAD;
      }
      const time = game.playing ? game.timeAt(now) : null;
      guide = time === null ? null : placeAt(time, yOf);
      if (!guide) {
        flown = [];
        guided = -1;
      } else {
        flown.push([guide.along, guide.y]);
        if (flown.length > 600) flown.shift();
        if (guide.note !== guided && guide.along >= 0 && !still) burst(guide.along, guide.y, ink.guide, now);
        if (guide.along >= 0) guided = guide.note;
      }
      if (game.found > passedNotes && !still) {
        burst(at, heightNow, ink.guide, now);
        lit = now;
      }
      passedNotes = game.found;
      empty(strokes);
      marks = [];
      marked = 0;
    }

    if (!finding) {
      // While listening it flies through every tunnel, and softly over to the next one.
      const aim = frame.listening && playing !== null ? yOf(pitchAt(take, playing, null)) : null;
      if (aim === null || playing === null) {
        flown = [];
        guided = -1;
      } else {
        const along = x(playing),
          next = take.notes.findIndex((item) => item.time > playing),
          note = (next < 0 ? take.notes.length : next) - 1;
        const y = flown.length
          ? heightNow + (aim - heightNow) * (still ? 1 : 1 - Math.exp(-passed * 20))
          : aim;
        guide = { note: Math.max(0, note), along, y };
        flown.push([along, y]);
        if (flown.length > 600) flown.shift();
        if (note !== guided && note >= 0 && !still) burst(along, y, ink.guide, now);
        guided = note;
      }
    }

    const strokeHeight = ({ time, midi }: Take['strokes'][number]) =>
      midi === null ? LOW + rise / 2 : yOf(pitchAt(take, time, midi));
    // Strokes: a burst while they are fresh.
    for (; marked < take.strokes.length; marked++) {
      const stroke = take.strokes[marked],
        good = stroke.kind === 'hit';
      if (playing !== null && !good) stumbled = now;
      // Only a hit flashes: in the colour of its tunnel, on the ship and its gate.
      if (playing !== null && !still && good) {
        burst(x(stroke.time), strokeHeight(stroke), colors[take.notes[stroke.note].string], now);
        lit = now;
      }
    }
    // A beam from the floor, its label in front.
    take.strokes.forEach((stroke, i) => {
      const where = x(stroke.time);
      if (!inView(where)) {
        if (marks[i]) drop(strokes, marks[i]);
        marks[i] = undefined;
        return;
      }
      if (marks[i]) return;
      const color = stroke.kind === 'hit' ? ink.good : stroke.kind === 'heard' ? ink.heard : ink.bad;
      const height = strokeHeight(stroke);
      const post = new Mesh(
        new PlaneGeometry(0.07, height),
        new MeshBasicMaterial({
          map: beam,
          color,
          transparent: true,
          depthWrite: false,
          fog: false,
          blending,
        }),
      );
      post.position.set(where, height / 2, 0.02);
      const spot = light(color, 1.1, 0.8);
      spot.position.set(where, 0.05, 0);
      const label = sign(labelOfStroke(take, stroke), color, 0.46);
      // Neighbours take turns, so that they can be read.
      label.position.set(where, i % 2 ? 0.78 : 0.36, 0.9);
      strokes.add(post, spot, label);
      marks[i] = [post, spot, label];
    });
    moveBursts(now);

    let lostNotes = 0,
      built = 0;
    const struck = new Set<number>(),
      right = new Set<number>();
    for (const { note, kind } of take.strokes) {
      struck.add(note);
      if (kind === 'hit') right.add(note);
    }
    take.notes.forEach((note, i) => {
      const hit = right.has(i);
      // Before the first pass nothing was missed yet.
      const gone = playing === null ? take.window > 0 : playing > note.time + note.duration + 0.25 * speed;
      const sounds = playing !== null && playing >= note.time && playing < note.time + note.duration;
      const missed = !frame.listening && !hit && (gone || struck.has(i));
      if (missed) lostNotes++;
      const old = rails[i];
      if (!inView(x(note.time), x(note.time + note.duration))) {
        if (old) drop(track, [old.holder, old.name]);
        rails[i] = undefined;
        return;
      }
      if (!old && ++built > MOST_BUILT) return;
      const rail = (rails[i] ??= buildRail(note, x, yOf));
      const ahead = playing === null ? 9 : (note.time - playing) / speed;
      const near = ahead > 0 && ahead < 1.2 ? 1 - ahead / 1.2 : 0;
      // Passed: it dissolves, hit or not, so that the eye goes ahead. Later all of it can be looked at.
      const past = playing !== null && playing > note.time + note.duration;
      const review = playing === null;
      const label = rail.name!.material;
      label.opacity += ((past ? 0 : 1) - label.opacity) * (still ? 1 : Math.min(1, passed * 5));
      voicesOf(note).forEach((voice, k) => {
        rail.lanes[k].paint(
          review && missed ? world.colors.missed : colors[voice.string],
          review ? (missed ? 0.4 : 0.75) : sounds ? (hit || frame.listening ? 1.2 : 0.75) : 0.5 + near * 0.6,
          still ? 0 : now / 1000,
          still ? 1 : Math.min(1, passed * 12),
        );
        rail.lanes[k].fade(past ? 0 : 1, still ? 1 : Math.min(1, passed * 5));
        // The gates on the way breathe, the next one most.
        rail.lanes[k].open(still ? 1 : 1 + near * 0.22);
      });
    });

    // A note that passed without a stroke makes it stumble as well.
    const lost = playing === null || fall !== null ? 0 : lostNotes;
    if (lost > gone) stumbled = now;
    gone = lost;

    // The camera: beside the comet while it flies, before the whole step after it.
    const head = playing === null ? (finding ? at : x(to) / 2) : x(playing);
    const aspect = camera.aspect;
    const flying = playing !== null || finding;
    const view = Math.tan((camera.fov * Math.PI) / 360);
    // Far enough off for the highest tunnel and its name, in the part that can be seen.
    // Above all there is room for the board; in a low picture less, there it may lie over a name.
    const above = flying && game.options.board ? largeOf(shown) * (0.5 + 0.6 * room) : 0;
    const need = ((rise + 1.9 + 0.7 * room) / 2 / view) * (tall / (shown - above));
    let goal: typeof eye;
    if (flying) {
      // Stopped there, it is what one wants to look at.
      if (playing !== null && fall === null) pan = x(playing) - x(to) / 2;
      // The ship flies at the left, so that most of the picture shows what comes.
      const distance = Math.max(aspect < 1 ? 9 : aspect < 2 ? 7.8 : 6.4, need);
      // In a very wide picture the edges are bent too much for what matters.
      const half = distance * view * Math.min(aspect, 3.6);
      goal = { x: head + half * (finding ? 0.5 : 0.42), distance, side: 1 };
    } else {
      const length = x(to);
      const fit = (length / 2 + 0.8) / (Math.tan((camera.fov * Math.PI) / 360) * aspect);
      const distance = Math.max(aspect < 2 ? 7.4 : 7, need, Math.min(12, fit));
      const room = Math.max(0, length / 2 - distance * Math.tan((camera.fov * Math.PI) / 360) * aspect + 1);
      pan = Math.max(-room, Math.min(room, pan));
      goal = { x: head + (room ? -room + (pan + room) : 0), distance, side: 0.25 };
    }
    // Far off, as from the end of a song back to its start, it does not fly all the way.
    const ease =
      still || fresh || Math.abs(goal.x - eye.x) > FAR_OFF ? 1 : 1 - Math.exp(-passed * (flying ? 9 : 3.5));
    fresh = false;
    eye = {
      x: eye.x + (goal.x - eye.x) * ease,
      distance: eye.distance + (goal.distance - eye.distance) * (still ? 1 : ease * 0.5),
      side: eye.side + (goal.side - eye.side) * (still ? 1 : ease * 0.5),
    };
    // Names and numbers stay legible from further away.
    const letters = (0.42 * 0.5 * tall) / (2 * eye.distance * view);
    const size = Math.max(1, Math.min((shown < 260 ? 13 : LETTERS) / letters, eye.distance / 6.5));
    for (const group of [track, course, strokes])
      for (const item of group.children)
        if (item instanceof Sprite && item.userData.size)
          item.scale.set(item.userData.size * size * 2.67, item.userData.size * size, 1);
    const sway = still ? 0 : Math.sin(now / 2600) * 0.25;
    camera.position.set(
      // From the side, so that heights can be compared; a little from behind for the depth.
      eye.x - eye.side * eye.distance * 0.26 + sway,
      2.3 + eye.distance * 0.12,
      eye.distance,
    );
    // Room for the board at the top.
    const lift = (above / tall) * eye.distance * view;
    camera.lookAt(eye.x + eye.side * 0.5, LOW * 0.8 + rise * 0.48 + lift, -0.6);
    camera.updateMatrixWorld();
    haze.position
      .copy(camera.position)
      .addScaledVector(camera.getWorldDirection(new Vector3()), eye.distance + 7.6);
    haze.quaternion.copy(camera.quaternion);
    haze.scale.set(eye.distance * 6 * Math.max(1, aspect), eye.distance * 6, 1);

    // The landscape of the level, as far as it is seen.
    const aim = finding ? levelScale(take) : scaleOf(take);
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
    const [quiet, mid, peak] = world.slopes.map((color) => new Color(color)),
      mix = new Color();
    for (let back = 0; back < ROWS; back++)
      for (let column = 0; column <= COLUMNS; column++) {
        const i = back * (COLUMNS + 1) + column;
        const place = begin + column;
        // Each row echoes the level a little softer and rougher.
        const level = Math.min(1, row[Math.max(0, Math.min(COLUMNS, column - (back % 3) + 1))]);
        const shape = Math.sin(((back + 0.6) / ROWS) * Math.PI) ** 0.8;
        const height =
          level ** 1.5 * 1.5 * shape * (0.5 + 0.5 * noise(Math.floor(place / 2), back)) +
          0.05 * noise(place, back + 20);
        land[i * 3] = x(place * STEP * speed);
        land[i * 3 + 1] = height;
        land[i * 3 + 2] = -1.5 - back * 0.55;
        const warm = Math.min(1, height / 1.05);
        if (warm < 0.5) mix.copy(quiet).lerp(mid, warm * 2);
        else mix.copy(mid).lerp(peak, warm * 2 - 1);
        tint.set([mix.r, mix.g, mix.b, Math.min(1, Math.max(0, height - 0.04) * 4)], i * 4);
      }
    landAt.needsUpdate = landTint.needsUpdate = true;

    // The trail, broken where no pitch was heard.
    const { pitch } = take;
    // While listening: the way the comet showed.
    const way: [number, number][] = guide ? flown : pitch;
    for (const { mesh } of trail) mesh.material.color.set(guide ? ink.guide : ink.heard);
    halo.material.color.set(guide ? ink.guide : ink.heard);
    let first = Math.max(0, way.length - MOST_POINTS);
    const place = (where: number) => (guide ? where : x(where));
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

    ship.group.visible = flying;
    // The lens has a light of its own at the ship.
    halo.visible = flying && !lens;
    dots.visible = pointer.visible = hole.mesh.visible = false;
    let strength = 0.3;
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
      const before = heightNow;
      heightNow += (height - heightNow) * (still || guide ? 1 : 1 - Math.exp(-passed * (sounds ? 26 : 6)));
      const loud = guide
        ? 0.5
        : Math.max(0, Math.min(1, row[Math.floor(clock / (STEP * speed)) - begin] || 0));
      strength = sounds ? 0.45 + loud * 0.55 : 0.2;
      // The nose goes up and down with the pitch; the body leans to the camera and shows its face.
      const climb = Math.atan2(heightNow - before, Math.max(0.01, passed) * unit);
      tilt += (Math.max(-0.5, Math.min(0.5, climb)) - tilt) * (still ? 1 : Math.min(1, passed * 9));
      const place = finding ? at : x(clock);
      ship.group.position.set(place - 0.35, heightNow + (still ? 0 : Math.sin(now / 480) * 0.02), 0.05);
      ship.group.rotation.set(1.02 + (still ? 0 : Math.sin(now / 1100) * 0.08), 0, tilt);
      ship.group.scale.setScalar(SHIP);
      // A wrong note: it tumbles for a moment and flickers.
      const daze = still ? 0 : Math.max(0, 1 - (now - stumbled) / 650);
      if (daze) {
        ship.group.rotation.x += Math.sin(now / 45) * 0.5 * daze;
        ship.group.rotation.y += Math.sin(now / 62) * 0.28 * daze;
        ship.group.position.y += Math.sin(now / 38) * 0.07 * daze;
        ship.group.visible = daze < 0.25 || Math.sin(now / 24) > -0.4;
      }
      // Out of the hole again, at the start.
      const birth = still ? 1 : Math.min(1, (now - emerged) / 700);
      if (birth < 1) {
        ship.group.scale.setScalar(SHIP * birth);
        ship.group.rotation.x += (1 - birth) * 7;
        showHole(place - 0.5, heightNow, Math.sin(birth * Math.PI) * 0.8, now);
      } else hole.mesh.visible = false;
      if (fall !== null) {
        // First it opens, then the ship is drawn in on a spiral and it closes.
        const open = Math.min(1, fall * 4) * Math.min(1, (1 - fall) * 7),
          drawn = Math.max(0, Math.min(1, (fall - 0.18) / 0.62)) ** 2;
        const turn = drawn * 9,
          wide = (1 - drawn) * 1.9;
        const hx = place + 1.6,
          hy = LOW + rise * 0.55;
        showHole(hx, hy, open, now);
        ship.group.position.set(
          hx - Math.cos(turn) * wide,
          hy + Math.sin(turn) * wide * 0.7 + (heightNow - hy) * (1 - drawn) ** 2,
          0.3,
        );
        ship.group.rotation.set(1.02 + turn, 0, -turn * 0.6);
        ship.group.scale.setScalar(Math.max(0.001, SHIP * (1 - drawn)));
        ship.group.visible = drawn < 0.98;
      }
      halo.position.set(place - 0.35, heightNow, -0.3);
      // The flash of a hit.
      const flash = still ? 0 : Math.max(0, 1 - (now - lit) / 260) ** 2;
      halo.scale.setScalar((sounds ? 1.9 + loud * 1.3 : 1.3) + flash * 1.6);
      (halo.material as SpriteMaterial).opacity =
        (guide ? 0.1 : sounds ? 0.3 : 0.15) * (world.bright ? 0.6 : 1) + flash * 0.6;
      if (finding) {
        glowCourse(
          guide ? null : soundingPitch(take, to),
          still ? 0 : now / 1000,
          still ? 1 : Math.min(1, passed * 10),
        );
        const note = game.notes[game.found],
          tunnel = tunnels[game.found];
        if (!guide && note && tunnel) {
          const aim = yOf(wantedPitch(note, 0));
          const spots = dots.geometry.getAttribute('position') as BufferAttribute;
          for (let i = 0; i < DOTS; i++)
            spots.setXYZ(i, tunnel.start - GATE * 0.2 - (i / DOTS) * (AHEAD + 1.5), aim, 0);
          spots.needsUpdate = true;
          const color = world.bright ? ink.guide : world.colors.next;
          (dots.material as PointsMaterial).color.set(color);
          dots.visible = true;
          // Above or below the ship, pointing to where the note lies.
          const gap = aim - heightNow;
          pointer.visible = heard !== null && Math.abs(gap) > GATE * 0.7;
          pointer.rotation.set(gap > 0 ? 0 : Math.PI, now / 700, 0, 'YXZ');
          const hop = still ? 0 : Math.abs(Math.sin(now / 260)) * 0.12;
          pointer.position.set(place - 0.3, heightNow + Math.sign(gap) * (0.52 + hop), 0.3);
          (pointer.material as MeshBasicMaterial).color.set(color);
        }
      }
    }
    power += (strength - power) * (still ? 1 : Math.min(1, passed * 12));
    ship.update(still ? 0 : now / 1000, power);
    world.update({ time: still ? 0 : now / 1000, dt: passed, x: eye.x, power, camera });
    // The floor beats along.
    const beat = playing === null || still ? 1 : (game.solo.grid.toUnits(playing) / game.solo.grid.beat) % 1;
    (floor.material as LineBasicMaterial).opacity = 0.5 + 0.5 * Math.exp(-Math.max(0, beat) * 5);
    if (lens) {
      const { x, y } = ship.group.position;
      lens.render({
        time: now / 1000,
        x: eye.x,
        ship: [x, y],
        power: still ? 0.3 : power,
        flash: still ? 0 : Math.max(0, 1 - (now - lit) / 260) ** 2,
        kick: still ? 0 : Math.max(0, 1 - (now - stumbled) / 650),
        still,
      });
    } else {
      pace(now);
      if (far) {
        camera.layers.set(BLURRED);
        renderer.setRenderTarget(far);
        renderer.clear();
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        camera.layers.set(0);
      }
      composer.render(passed);
    }
    camera.layers.set(NAMES);
    renderer.autoClear = false;
    renderer.render(scene, camera);
    renderer.autoClear = true;
    camera.layers.set(0);
    if (finding) {
      const next = guide ? guide.note : game.found;
      showBoard(next, game.namedAt(next), game.notes, passed);
    } else
      showBoard(playing === null || fall !== null ? -1 : nextNote(take, playing), true, take.notes, passed);
  }
  /** Drops the glow, then sharpness, on devices that cannot keep up. */
  function pace(now: number) {
    if (since && now - since < 250) {
      slow += (now - since - slow) * 0.05;
      frames++;
    }
    since = now;
    if (frames < 60 || slow < 30) return;
    frames = 0;
    slow = 16;
    // Only the glow: the colours are mixed for the passes around it.
    if (shine.enabled) shine.enabled = false;
    else if (sharp > 0.7) sharp = sharp > 1 ? 1 : 0.7;
    else return;
    resize();
  }

  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    width = w;
    tall = h;
    if (!lens) {
      renderer.setPixelRatio(sharp);
      renderer.setSize(width, tall, false);
      composer.setPixelRatio(sharp);
      composer.setSize(width, tall);
      // In a small picture the same glow would only blur.
      shine.strength = world.bloom[0] * Math.min(1, Math.max(0.3, width / 1000));
    }
    camera.aspect = w / h;
    if (far && world.blur) {
      const part = Math.min(1, 200 / tall);
      far.setSize(Math.round(width * part), Math.round(tall * part));
      backdrop.set(world.blur / camera.aspect, world.blur);
    }
    unit = Math.min(5.5, 2.7 * Math.max(1, camera.aspect) ** 0.5);
    // The middle of what can be seen is the middle of the flight.
    camera.setViewOffset(w, h, 0, (cover.bottom - cover.top) / 2, w, h);
    lens?.resize(w, h);
    fresh = true;
  }
  resize();
  return {
    render,
    resize,
    cover,
    /** Moves along the way by so many pixels. */
    drag(pixels: number) {
      if (width) pan -= (pixels / width) * eye.distance * camera.aspect;
    },
    dispose() {
      free(scene);
      for (const item of textures.values()) item.dispose();
      for (const pass of composer.passes) pass.dispose();
      composer.dispose();
      far?.dispose();
      lens?.dispose();
      sheet.dispose();
      room.dispose();
      renderer.dispose();
    },
  };
}
