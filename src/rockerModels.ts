/**
 * The figures and things of the jump game in 3D: the rocker with his guitar, amplifiers, monsters,
 * rings, flags and the stage. Lengths are in units of 50 steps of rockerActor.ts, y counts upwards.
 */
import {
  BoxGeometry,
  CanvasTexture,
  CapsuleGeometry,
  CatmullRomCurve3,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { chance, clamp } from './rockerActor';

/** Height and depth of an amplifier. */
export const AMP_HIGH = 1.16,
  AMP_DEEP = 1.5;
const UP = new Vector3(0, 1, 0);
const GOLD = '#ffc53d';

const mesh = (geometry: BufferGeometry, material: Material, into: Object3D, at = [0, 0, 0]) => {
  const made = new Mesh(geometry, material);
  made.position.set(at[0], at[1], at[2]);
  made.castShadow = made.receiveShadow = true;
  into.add(made);
  return made;
};
const moved = (geometry: BufferGeometry, x: number, y: number, z: number) => geometry.translate(x, y, z);
/** Merges parts of one material; some geometries have an index, others not. */
const merged = (parts: BufferGeometry[]) =>
  mergeGeometries(parts.map((part) => (part.index ? part.toNonIndexed() : part)))!;

function painted(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void) {
  const sheet = document.createElement('canvas');
  sheet.width = w;
  sheet.height = h;
  paint(sheet.getContext('2d')!);
  const texture = new CanvasTexture(sheet);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

// ---- The rocker

/** A bone of a fixed length between two points. */
function bone(radius: number, long: number, material: Material, into: Object3D, end = radius) {
  const made = mesh(new CapsuleGeometry(1, 1, 5, 12), material, into);
  // Tapered: the capsule is drawn out by hand, its ends stay round.
  const at = made.geometry.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    const y = at.getY(i),
      low = y < 0,
      r = low ? radius : end;
    at.setXYZ(i, at.getX(i) * r, (low ? -long / 2 : long / 2) + (y + (low ? 0.5 : -0.5)) * r, at.getZ(i) * r);
  }
  made.geometry.computeVertexNormals();
  const way = new Vector3();
  return (from: Vector3, to: Vector3) => {
    made.position.addVectors(from, to).multiplyScalar(0.5);
    made.quaternion.setFromUnitVectors(UP, way.subVectors(to, from).normalize());
  };
}
/** Elbow or knee: bends towards `pole`; `to` is moved in when it is out of reach. */
function joint(from: Vector3, to: Vector3, first: number, second: number, pole: Vector3, out: Vector3) {
  const way = new Vector3().subVectors(to, from),
    far = Math.min(way.length(), (first + second) * 0.995);
  way.normalize();
  to.copy(from).addScaledVector(way, far);
  const along = (first * first - second * second + far * far) / (2 * far),
    off = Math.sqrt(Math.max(0, first * first - along * along));
  const side = pole.clone().addScaledVector(way, -pole.dot(way)).normalize();
  return out.copy(from).addScaledVector(way, along).addScaledVector(side, off);
}

/** An electric guitar with two horns: the neck along x, the strings towards z. */
function makeGuitar() {
  const guitar = new Group();
  const red = new MeshPhysicalMaterial({
    color: '#d9121f',
    roughness: 0.22,
    metalness: 0.15,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
  });
  const black = new MeshStandardMaterial({ color: '#121014', roughness: 0.4 });
  const wood = new MeshStandardMaterial({ color: '#4a2615', roughness: 0.55 });
  const steel = new MeshStandardMaterial({ color: '#e6ebf2', metalness: 1, roughness: 0.2 });
  const outline = (points: number[][]) =>
    new Shape(
      new CatmullRomCurve3(
        points.map(([x, y]) => new Vector3(x, y, 0)),
        true,
        'catmullrom',
        0.5,
      )
        .getPoints(80)
        .map(({ x, y }) => new Vector2(x, y)),
    );
  const plate = (points: number[][], depth: number, bevel: number) =>
    new ExtrudeGeometry(outline(points), {
      depth,
      bevelEnabled: true,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 3,
      curveSegments: 10,
    });
  const body = [
    [-0.27, 0],
    [-0.25, 0.16],
    [-0.12, 0.2],
    [0.01, 0.13],
    [0.12, 0.17],
    [0.25, 0.25],
    [0.21, 0.11],
    [0.13, 0.05],
    [0.13, -0.05],
    [0.2, -0.12],
    [0.22, -0.22],
    [0.1, -0.16],
    [0.0, -0.14],
    [-0.13, -0.22],
    [-0.26, -0.16],
  ];
  mesh(plate(body, 0.05, 0.018), red, guitar, [0, 0, -0.03]);
  const guard = body.slice(4, 13).map(([x, y]) => [x * 0.72 - 0.01, y * 0.66]);
  mesh(plate(guard, 0.004, 0.004), black, guitar, [0, 0, 0.042]);
  mesh(new BoxGeometry(0.66, 0.055, 0.035), wood, guitar, [0.42, 0, 0.045]);
  const metal = [moved(new BoxGeometry(0.03, 0.1, 0.03), -0.15, 0, 0.06)];
  for (const x of [-0.06, 0.04]) metal.push(moved(new BoxGeometry(0.045, 0.1, 0.025), x, 0, 0.056));
  for (let i = 0; i < 11; i++)
    metal.push(moved(new BoxGeometry(0.006, 0.055, 0.006), 0.16 + 0.58 * (1 - 0.9 ** i) * 1.5, 0, 0.064));
  for (let i = 0; i < 3; i++)
    for (const side of [-1, 1])
      metal.push(moved(new SphereGeometry(0.016, 8, 6), 0.8 + i * 0.05, side * (0.07 - i * 0.008), 0.04));
  for (const [x, y] of [
    [-0.14, -0.12],
    [-0.19, -0.08],
  ])
    metal.push(moved(new CylinderGeometry(0.017, 0.02, 0.03, 10).rotateX(Math.PI / 2), x, y, 0.058));
  mesh(merged(metal), steel, guitar);
  mesh(
    plate(
      [
        [0.73, 0.03],
        [0.77, 0.065],
        [0.91, 0.06],
        [0.97, 0.0],
        [0.9, -0.05],
        [0.77, -0.06],
        [0.73, -0.03],
      ],
      0.02,
      0.008,
    ),
    black,
    guitar,
    [0, 0, 0.018],
  );
  const strings = new MeshBasicMaterial({ color: '#fff3dc' });
  const wires = [];
  for (let i = 0; i < 6; i++)
    wires.push(moved(new BoxGeometry(0.93, 0.003, 0.003), 0.31, -0.02 + i * 0.008, 0.076));
  const wire = mesh(merged(wires), strings, guitar);
  wire.castShadow = false;
  return { guitar, strings };
}

export type Pose = {
  time: number;
  runs: boolean;
  flies: boolean;
  floats: boolean;
  teeters: boolean;
  falls: boolean;
  rocks: boolean;
  /** How fast he moves to the side and upwards (units per second): hair and bandana follow. */
  vx: number;
  vy: number;
};

/** Long hair, sunglasses, open leather jacket, tight jeans, boots, and a red guitar with two horns. */
export function makeRocker() {
  const figure = new Group(),
    body = new Group(),
    torso = new Group(),
    head = new Group();
  figure.add(body);
  body.add(torso);
  torso.add(head);
  const skin = new MeshStandardMaterial({ color: '#f2b083', roughness: 0.6 });
  const leather = new MeshPhysicalMaterial({
    color: '#17151b',
    roughness: 0.42,
    clearcoat: 0.6,
    clearcoatRoughness: 0.35,
  });
  const jeans = new MeshStandardMaterial({ color: '#35558f', roughness: 0.85 });
  const boots = new MeshStandardMaterial({ color: '#1b1210', roughness: 0.45 });
  const shirt = new MeshStandardMaterial({ color: '#f4efe6', roughness: 0.9 });
  const hair = new MeshStandardMaterial({ color: '#7c2f12', roughness: 0.5 });
  const red = new MeshStandardMaterial({ color: '#d8242f', roughness: 0.7 });
  const steel = new MeshStandardMaterial({ color: '#e8ecf2', metalness: 1, roughness: 0.25 });
  const glass = new MeshPhysicalMaterial({ color: '#08080b', roughness: 0.08, clearcoat: 1 });
  const dark = new MeshStandardMaterial({ color: '#4a0d10', roughness: 0.8 });

  // Torso: the jacket is open in front and shows the shirt with a flash.
  const jacket = mesh(
    new LatheGeometry(
      [
        [0.13, -0.02],
        [0.165, 0],
        [0.17, 0.12],
        [0.195, 0.3],
        [0.2, 0.42],
        [0.15, 0.51],
        [0.07, 0.55],
      ].map(([r, y]) => new Vector2(r, y)),
      30,
      // Open towards +x.
      Math.PI / 2 + 0.52,
      Math.PI * 2 - 1.04,
    ),
    leather,
    torso,
    [0, 0.4, 0],
  );
  leather.side = DoubleSide;
  jacket.scale.set(0.86, 1, 1.12);
  const chest = mesh(new CapsuleGeometry(0.155, 0.24, 8, 20), shirt, torso, [0.0, 0.66, 0]);
  chest.scale.set(0.82, 1, 1);
  const flash = new Shape(
    [
      [0.02, 0.1],
      [-0.05, -0.01],
      [0, -0.01],
      [-0.03, -0.11],
      [0.055, 0.025],
      [0.005, 0.025],
      [0.05, 0.1],
    ].map(([x, y]) => new Vector2(x, y)),
  );
  const bolt = mesh(
    new ShapeGeometry(flash),
    new MeshStandardMaterial({ color: '#f5a524' }),
    torso,
    [0.135, 0.79, 0],
  );
  bolt.rotation.y = Math.PI / 2;
  for (const side of [-1, 1]) {
    const collar = mesh(new BoxGeometry(0.03, 0.15, 0.09), leather, torso, [0.09, 0.89, side * 0.1]);
    collar.rotation.set(side * 0.5, side * -0.5, -0.35);
  }
  const studs = [];
  for (const side of [-1, 1])
    for (let i = 0; i < 4; i++)
      studs.push(
        moved(
          new SphereGeometry(0.014, 8, 6),
          -0.05 + i * 0.035,
          0.905 - Math.abs(i - 1.5) * 0.008,
          side * 0.19,
        ),
      );
  studs.push(moved(new BoxGeometry(0.03, 0.06, 0.08), 0.145, 0.42, 0));
  mesh(merged(studs), steel, torso);
  const belt = mesh(new CylinderGeometry(0.165, 0.165, 0.055, 24), boots, torso, [0, 0.42, 0]);
  belt.scale.set(0.86, 1, 1.05);
  mesh(new CapsuleGeometry(0.15, 0.06, 6, 16), jeans, body, [0, 0.38, 0]).scale.set(0.85, 0.8, 1.02);

  // Head: a little large, as in cartoons.
  head.position.set(0.02, 0.97, 0);
  mesh(new CylinderGeometry(0.06, 0.07, 0.12, 12), skin, head, [0, -0.02, 0]);
  const face = mesh(new SphereGeometry(0.2, 28, 22), skin, head, [0.01, 0.19, 0]);
  face.scale.set(0.95, 1.08, 0.95);
  mesh(new SphereGeometry(0.1, 16, 12), skin, head, [0.08, 0.075, 0]).scale.set(1, 0.8, 1.1);
  mesh(new SphereGeometry(0.034, 12, 10), skin, head, [0.21, 0.17, 0]);
  const frames = [moved(new BoxGeometry(0.02, 0.018, 0.3), 0.193, 0.245, 0)];
  for (const side of [-1, 1]) {
    const lens = mesh(new RoundedBoxGeometry(0.03, 0.085, 0.125, 3, 0.014), glass, head, [
      0.188,
      0.215,
      side * 0.08,
    ]);
    lens.rotation.y = side * -0.28;
    frames.push(moved(new BoxGeometry(0.2, 0.014, 0.012), 0.08, 0.235, side * 0.185));
  }
  mesh(merged(frames), glass, head);
  const smile = mesh(new TorusGeometry(0.05, 0.009, 6, 14, Math.PI * 0.8), dark, head, [0.178, 0.1, 0]);
  smile.rotation.set(0, Math.PI / 2, 0);
  smile.rotateZ(Math.PI * 1.1);
  const open = mesh(new SphereGeometry(0.042, 14, 10), dark, head, [0.172, 0.085, 0]);
  open.scale.set(0.35, 1, 1);
  const goatee = mesh(new ConeGeometry(0.035, 0.09, 8), hair, head, [0.145, 0.0, 0]);
  goatee.rotation.z = Math.PI;
  // Hair: a cap with strands that swing behind.
  const cap = mesh(
    new SphereGeometry(0.235, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hair,
    head,
    [-0.03, 0.22, 0],
  );
  cap.rotation.z = 0.36;
  const band = mesh(new TorusGeometry(0.212, 0.026, 8, 30), red, head, [-0.005, 0.285, 0]);
  band.rotation.set(Math.PI / 2, -0.12, 0);
  band.scale.set(1, 1, 1.5);
  const strands = new Group();
  strands.position.set(-0.06, 0.28, 0);
  head.add(strands);
  const locks: { lock: Group; tip: Group; seed: number; out: number }[] = [];
  for (let i = 0; i < 13; i++) {
    // From one ear round the back to the other.
    const turn = Math.PI * 0.5 + (i / 12) * Math.PI,
      r = 0.19;
    const lock = new Group(),
      tip = new Group();
    lock.position.set(Math.cos(turn) * r * 0.8 + 0.03, chance(i) * 0.06, Math.sin(turn) * r);
    const long = 0.27 + chance(i + 4) * 0.08;
    mesh(moved(new CapsuleGeometry(0.062, long, 4, 8), 0, -long / 2, 0), hair, lock);
    tip.position.y = -long;
    mesh(moved(new ConeGeometry(0.06, 0.3, 8).rotateX(Math.PI), 0, -0.13, 0), hair, tip);
    lock.add(tip);
    strands.add(lock);
    locks.push({ lock, tip, seed: i, out: Math.sin(turn) });
  }
  // Tousled on top, above the band.
  const tufts = [];
  for (let i = 0; i < 16; i++) {
    const a = i * 2.4,
      r = 0.03 + (i / 16) * 0.16;
    tufts.push(
      moved(
        new SphereGeometry(0.066, 9, 7).scale(1.5, 0.8, 1).rotateY(-a).rotateZ(0.3),
        -0.035 + Math.cos(a) * r,
        0.44 - r * r * 2.6,
        Math.sin(a) * r,
      ),
    );
  }
  mesh(merged(tufts), hair, head);
  const ribbons = [0, 1].map((i) => {
    const ribbon = new Group();
    ribbon.position.set(-0.2, 0.28, 0.04 - i * 0.05);
    mesh(moved(new BoxGeometry(0.28, 0.045, 0.012), -0.14, 0, 0), red, ribbon);
    head.add(ribbon);
    return ribbon;
  });

  const { guitar, strings } = makeGuitar();
  const held = new Group();
  // The strings to the front, the neck to his left.
  guitar.rotation.y = Math.PI / 2;
  held.add(guitar);
  torso.add(held);
  const strap = new TubeGeometry(
    new CatmullRomCurve3([
      new Vector3(0.16, 0.5, 0.2),
      new Vector3(0.13, 0.72, 0.12),
      new Vector3(0.06, 0.93, -0.1),
      new Vector3(-0.12, 0.9, -0.16),
    ]),
    16,
    0.018,
    6,
  );
  mesh(strap, red, torso);

  const ARM = 0.235,
    HAND = 0.215,
    THIGH = 0.2,
    SHIN = 0.19;
  const arms = [1, -1].map((side) => ({
    side,
    upper: bone(0.062, ARM, leather, torso, 0.055),
    lower: bone(0.055, HAND, leather, torso, 0.042),
    hand: mesh(new SphereGeometry(0.056, 12, 10), skin, torso),
  }));
  const fingers = new Group();
  for (const z of [-0.035, 0.035]) mesh(new CapsuleGeometry(0.014, 0.08, 3, 8), skin, fingers, [0, 0.08, z]);
  torso.add(fingers);
  const legs = [1, -1].map((side) => {
    const boot = new Group();
    mesh(new CapsuleGeometry(0.068, 0.07, 5, 12), boots, boot, [0, 0.11, 0]);
    mesh(new RoundedBoxGeometry(0.21, 0.085, 0.12, 3, 0.035), boots, boot, [0.045, 0.045, 0]);
    body.add(boot);
    return {
      side,
      upper: bone(0.08, THIGH, jeans, body, 0.066),
      lower: bone(0.066, SHIN, jeans, body, 0.055),
      boot,
    };
  });

  const from = new Vector3(),
    to = new Vector3(),
    bend = new Vector3(),
    pole = new Vector3(),
    place = new Matrix4();
  let blow = 0,
    lift = 0,
    yaw = -0.8;
  function pose(now: Pose, passed: number) {
    const { time, runs, flies, floats, falls, rocks } = now;
    const pace = time * 15,
      ease = Math.min(1, passed * 9);
    blow += (clamp(now.vx / 7, -1, 1) - blow) * ease;
    lift += (clamp(now.vy / 7, -1, 1) - lift) * ease;
    yaw += ((runs ? -0.5 : rocks ? -1.25 : flies ? -0.72 : -0.92) - yaw) * ease;
    body.rotation.y = yaw;
    const bob = runs
      ? Math.abs(Math.sin(pace)) * 0.05
      : rocks
        ? Math.abs(Math.sin(time * 7)) * 0.16
        : Math.sin(time * 3) * 0.012;
    body.position.y = bob;
    torso.rotation.z = runs ? -0.16 : rocks ? Math.sin(time * 7) * 0.1 : floats ? 0.18 : flies ? -0.06 : 0;
    torso.rotation.y = runs ? Math.sin(pace) * 0.1 : 0;
    // The head nods along; on stage it bangs.
    head.rotation.z = rocks
      ? -0.15 + Math.sin(time * 14) * 0.38
      : floats
        ? 0.25
        : Math.sin(time * 6) * 0.05 - lift * 0.15;
    head.rotation.y = runs || flies ? 0.35 : 0.12;
    smile.visible = !(falls || rocks || floats);
    open.visible = !smile.visible;
    for (const { lock, tip, seed, out } of locks) {
      const swing =
        Math.sin(time * (rocks ? 14 : runs ? 15 : 3) + seed) * (rocks ? 0.35 : runs ? 0.12 : 0.05);
      lock.rotation.z = -0.1 - blow * 1.1 + swing - Math.max(0, -lift) * 0.9 - head.rotation.z * 0.6;
      lock.rotation.x = -out * (0.1 + Math.max(0, -lift) * 0.7);
      tip.rotation.z = -blow * 0.5 + swing * 1.4 - Math.max(0, -lift) * 0.5 + 0.12;
    }
    ribbons.forEach((ribbon, i) => {
      ribbon.rotation.z = 0.9 - blow * 0.8 - Math.max(0, -lift) * 1.3 + Math.sin(time * 11 + i * 2) * 0.16;
      ribbon.rotation.y = Math.sin(time * 9 + i) * 0.2;
    });

    held.position.set(0.215, 0.5, 0.05);
    held.rotation.set(floats || rocks ? 0.95 : 0.42, runs ? 0.12 : 0, 0);
    held.updateMatrix();
    guitar.updateMatrix();
    place.multiplyMatrices(held.matrix, guitar.matrix);
    strings.color.setScalar(runs || floats || rocks ? 1.6 : 1);
    const strum = runs || floats || rocks ? Math.sin(time * 26) * 0.05 : Math.sin(time * 3) * 0.008;
    fingers.visible = rocks;
    for (const { side, upper, lower, hand } of arms) {
      from.set(0, 0.87, side * 0.2);
      if (side > 0) to.set(-0.03, strum, 0.085).applyMatrix4(place);
      else if (rocks) to.set(0.08, 1.28 + Math.sin(time * 14) * 0.05, -0.3);
      else to.set(0.5 + Math.sin(time * 5) * 0.02, -0.01, 0.05).applyMatrix4(place);
      pole.set(-0.5, rocks && side < 0 ? 0 : -0.8, side * 0.8);
      joint(from, to, ARM, HAND, pole, bend);
      upper(from, bend);
      lower(bend, to);
      hand.position.copy(to);
      if (side < 0) fingers.position.copy(to);
    }
    for (const { side, upper, lower, boot } of legs) {
      const phase = pace + (side > 0 ? 0 : Math.PI);
      from.set(0, 0.38, side * 0.085);
      if (runs) to.set(Math.sin(phase) * 0.2, 0.09 + Math.max(0, Math.cos(phase)) * 0.15, side * 0.08);
      else if (falls) to.set(0.1 + Math.sin(time * 24 + side) * 0.14, 0.16, side * 0.17);
      else if (flies) to.set(side > 0 ? -0.13 : 0.19, side > 0 ? 0.16 : 0.24, side * 0.1);
      else to.set(side * -0.05 + 0.02, 0.09 - bob, side * 0.15);
      joint(from, to, THIGH, SHIN, pole.set(1, 0.2, side * 0.25), bend);
      upper(from, bend);
      lower(bend, to);
      boot.position.copy(to).y -= 0.09;
      boot.rotation.z = flies || falls ? -0.5 : runs ? Math.max(0, Math.cos(phase)) * -0.5 : 0;
      boot.rotation.y = runs || flies ? 0 : side * -0.35;
    }
    figure.rotation.x = now.teeters ? Math.sin(time * 19) * 0.07 : 0;
  }
  return { figure, pose };
}

// ---- Amplifiers

/** The front cloth: woven, with the speakers showing through. */
const cloth = (w: number) =>
  painted(Math.round(Math.min(2048, 128 * speakersIn(w))), 160, (g) => {
    const { width } = g.canvas,
      many = speakersIn(w);
    g.fillStyle = '#b8b8b8';
    g.fillRect(0, 0, width, 160);
    for (let i = 0; i < many; i++) {
      const x = (width * (i + 0.5)) / many;
      for (const [r, tone] of [
        [74, '#8d8d8d'],
        [64, '#c9c9c9'],
        [26, '#7d7d7d'],
        [18, '#e2e2e2'],
      ] as const) {
        g.fillStyle = tone;
        g.beginPath();
        g.ellipse(x, 80, (r * many * 1.5) / w, r, 0, 0, 7);
        g.fill();
      }
    }
    g.globalAlpha = 0.28;
    for (let y = 0; y < 160; y += 4) {
      g.fillStyle = '#000';
      for (let x = (y / 4) % 2 ? 0 : 4; x < 256; x += 8) g.fillRect(x, y, 4, 4);
    }
  });

/** Makes amplifiers; equal widths share their shapes. */
export function ampMaker() {
  const tolex = new MeshStandardMaterial({ color: '#1b191d', roughness: 0.82 });
  const metal = new MeshStandardMaterial({ color: '#d8c08a', metalness: 1, roughness: 0.3 });
  const panel = new MeshStandardMaterial({ color: '#c79a45', metalness: 0.85, roughness: 0.38 });
  const halo = new MeshBasicMaterial({ color: '#fff', transparent: true, opacity: 0.9, side: DoubleSide });
  type Shapes = {
    box: BufferGeometry;
    metal: BufferGeometry;
    panel: BufferGeometry;
    front: BufferGeometry;
    rim: BufferGeometry;
    cloth: CanvasTexture;
  };
  const known = new Map<string, Shapes>();
  const shapes = (w: number): Shapes => {
    const key = w.toFixed(2);
    let found = known.get(key);
    if (found) return found;
    const middle = -AMP_HIGH / 2,
      z = AMP_DEEP / 2;
    const bits: BufferGeometry[] = [];
    for (const x of [-1, 1])
      for (const y of [-1, 1])
        bits.push(
          moved(
            new RoundedBoxGeometry(0.17, 0.17, 0.17, 2, 0.05),
            x * (w / 2 - 0.065),
            middle + y * (AMP_HIGH / 2 - 0.065),
            z - 0.065,
          ),
        );
    for (let x = -w / 2 + 0.26; x < w / 2 - 0.4 && x < -w / 2 + 1.3; x += 0.17)
      bits.push(moved(new CylinderGeometry(0.045, 0.055, 0.07, 12).rotateX(Math.PI / 2), x, -0.24, z + 0.03));
    const rim = new Shape();
    const a = w / 2 + 0.05,
      b = AMP_HIGH / 2 + 0.05;
    rim.moveTo(-a, -b).lineTo(a, -b).lineTo(a, b).lineTo(-a, b).lineTo(-a, -b);
    const hole = new Shape();
    hole
      .moveTo(-a + 0.07, -b + 0.07)
      .lineTo(-a + 0.07, b - 0.07)
      .lineTo(a - 0.07, b - 0.07)
      .lineTo(a - 0.07, -b + 0.07);
    rim.holes.push(hole);
    found = {
      box: moved(new RoundedBoxGeometry(w, AMP_HIGH, AMP_DEEP, 3, 0.07), 0, middle, 0),
      metal: merged(bits),
      panel: moved(new BoxGeometry(w - 0.3, 0.2, 0.03), 0, -0.24, z),
      front: moved(new PlaneGeometry(w - 0.24, AMP_HIGH - 0.54), 0, middle - 0.14, z + 0.006),
      rim: moved(new ShapeGeometry(rim), 0, middle, z + 0.02),
      cloth: cloth(w),
    };
    known.set(key, found);
    return found;
  };
  const words = new Map<string, MeshBasicMaterial>();
  const word = (text: string) => {
    let found = words.get(text);
    if (!found) {
      const map = painted(192, 128, (g) => {
        g.font = "700 92px 'Space Grotesk', sans-serif";
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.lineJoin = 'round';
        g.lineWidth = 18;
        g.strokeStyle = '#141116';
        g.strokeText(text, 96, 68);
        g.fillStyle = '#fff';
        g.fillText(text, 96, 68);
      });
      words.set(
        text,
        (found = new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false })),
      );
    }
    return found;
  };
  const label = new PlaneGeometry(0.93, 0.62);
  const light = new SphereGeometry(0.045, 12, 8);
  return (wide: number) => {
    const w = Math.max(LEAST_AMP, wide),
      amp = new Group(),
      own = shapes(w);
    amp.scale.x = wide / w;
    const front = new MeshStandardMaterial({
      map: own.cloth,
      emissiveMap: own.cloth,
      color: '#3b3438',
      emissive: '#000',
      roughness: 0.9,
    });
    mesh(own.box, tolex, amp);
    mesh(own.metal, metal, amp);
    mesh(own.panel, panel, amp);
    mesh(own.front, front, amp);
    const jewel = new MeshBasicMaterial({ color: '#5a1a1a' });
    mesh(light, jewel, amp, [w / 2 - 0.3, -0.24, AMP_DEEP / 2 + 0.04]).castShadow = false;
    const rim = mesh(own.rim, halo, amp);
    const text = mesh(label, word('?'), amp, [0, -AMP_HIGH / 2 - 0.14, AMP_DEEP / 2 + 0.03]);
    rim.castShadow = text.castShadow = false;
    // The name stands where the note begins.
    text.position.x = Math.min(0, 0.62 - w / 2);
    text.scale.setScalar(Math.min(1, w / 0.95));
    const goal = new Color();
    return {
      group: amp,
      halo,
      /** `color` null: off; `loud` lets it shine. */
      show(name: string | null, color: string | null, loud: number, next: boolean, ease: number) {
        text.visible = name !== null;
        if (name !== null) text.material = word(name);
        rim.visible = next;
        front.emissive.lerp(color ? goal.set(color).multiplyScalar(0.55 + loud) : goal.set('#000'), ease);
        jewel.color.set(color ? '#ff3b2f' : '#4a1717').multiplyScalar(color ? 2.5 : 1);
      },
    };
  };
}

/** Narrower ones are only squeezed. */
export const LEAST_AMP = 0.7;
/** How many speakers stand side by side. */
export const speakersIn = (w: number) => Math.max(1, Math.round(w / 1.5));
/** What carries an amplifier: under a long one several pillars. */
export function severalPillars(
  w: number,
  seed: number,
  make: (w: number, seed: number) => Object3D,
): Object3D {
  const wide = Math.max(LEAST_AMP, w),
    many = Math.ceil(wide / 3.6);
  if (many === 1) return make(wide, seed);
  const group = new Group(),
    each = wide / many;
  for (let i = 0; i < many; i++) {
    const one = make(Math.min(2.4, each * 0.8), seed + i * 7.3);
    one.position.x = (i + 0.5) * each - wide / 2;
    group.add(one);
  }
  return group;
}

// ---- Monsters

/** A shaggy ball with horns, big eyes and teeth that stands between two amplifiers. */
export function makeMonster(color: string, seed: number) {
  const group = new Group(),
    body = new Group();
  group.add(body);
  const fur = new MeshStandardMaterial({ color, roughness: 0.85 });
  const plain = new Color(color),
    pale = new Color(color).lerp(new Color('#8a9490'), 0.65);
  const horn = new MeshStandardMaterial({ color: '#f3e3c0', roughness: 0.5 });
  const white = new MeshPhysicalMaterial({ color: '#fff', roughness: 0.12, clearcoat: 1 });
  const black = new MeshPhysicalMaterial({ color: '#0d0a0c', roughness: 0.1, clearcoat: 1 });
  const throat = new MeshStandardMaterial({ color: '#5a0c18', roughness: 0.7 });
  const R = 0.46;
  mesh(new SphereGeometry(R * 0.92, 24, 18), fur, body);
  // Tufts all over but for the face.
  const tufts: Matrix4[] = [],
    way = new Vector3(),
    turn = new Quaternion();
  for (let i = 0; i < 260; i++) {
    const y = 1 - (2 * (i + 0.5)) / 260,
      angle = i * 2.39996,
      r = Math.sqrt(1 - y * y);
    way.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
    if (way.z > 0.62 && way.y > -0.5 && way.y < 0.62) continue;
    way.y -= 0.35;
    turn.setFromUnitVectors(UP, way.normalize());
    way.y += 0.3;
    const long = 0.8 + chance(i + seed) * 0.7;
    tufts.push(
      new Matrix4().compose(way.normalize().multiplyScalar(R * 0.95), turn, new Vector3(1, long, 1)),
    );
  }
  const coat = new InstancedMesh(new ConeGeometry(0.065, 0.2, 5), fur, tufts.length);
  tufts.forEach((tuft, i) => coat.setMatrixAt(i, tuft));
  coat.castShadow = true;
  body.add(coat);
  for (const side of [-1, 1]) {
    const curve = new CatmullRomCurve3(
      [
        [0.2, 0.32],
        [0.33, 0.5],
        [0.36, 0.68],
        [0.28, 0.82],
      ].map(([x, y]) => new Vector3(x * side, y, 0)),
    );
    const tube = new TubeGeometry(curve, 14, 0.075, 10),
      at = tube.getAttribute('position');
    // Pointed towards the end.
    for (let ring = 0; ring <= 14; ring++) {
      const center = curve.getPointAt(ring / 14);
      for (let k = 0; k <= 10; k++) {
        const i = ring * 11 + k,
          thin = 1 - (ring / 14) * 0.95;
        at.setXYZ(
          i,
          center.x + (at.getX(i) - center.x) * thin,
          center.y + (at.getY(i) - center.y) * thin,
          center.z + (at.getZ(i) - center.z) * thin,
        );
      }
    }
    mesh(tube, horn, body);
  }
  const eyes = [-1, 1].map((side) => {
    const eye = new Group();
    eye.position.set(side * 0.165, 0.13, 0.36);
    mesh(new SphereGeometry(0.15, 20, 16), white, eye);
    const look = new Group();
    mesh(new SphereGeometry(0.072, 14, 12), black, look, [0, 0, 0.098]);
    eye.add(look);
    const lid = mesh(new SphereGeometry(0.16, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), fur, eye);
    body.add(eye);
    return { look, lid, side };
  });
  const mouth = new Group();
  mouth.position.set(0, -0.15, 0.36);
  const gap = mesh(new SphereGeometry(0.16, 18, 12), throat, mouth);
  gap.scale.set(1.15, 0.6, 0.5);
  const teeth = [];
  for (const [x, long] of [
    [-0.12, 0.11],
    [-0.045, 0.075],
    [0.045, 0.075],
    [0.12, 0.11],
  ])
    teeth.push(
      moved(
        new ConeGeometry(0.035, long, 6).rotateX(Math.PI),
        x,
        0.05 - long / 2 + 0.02,
        0.085 - Math.abs(x) * 0.2,
      ),
    );
  mesh(merged(teeth), white, mouth);
  body.add(mouth);
  for (const side of [-1, 1])
    mesh(new SphereGeometry(0.11, 14, 10), fur, group, [side * 0.18, 0.07, 0.08]).scale.set(1, 0.65, 1.35);
  return {
    group,
    /** `dx`, `dy`: where the rocker is, seen from here. */
    update(time: number, near: boolean, beaten: boolean, leap: number, dx: number, dy: number) {
      const bob = Math.abs(Math.sin(near ? time * 5 : time * 2 + seed)),
        high = bob * (near ? 0.16 : 0.05);
      group.position.y = leap;
      body.position.y = 0.5 + high;
      body.scale.set(1.06 - bob * 0.06, 0.94 + bob * 0.08, 1.06 - bob * 0.06);
      body.rotation.y = clamp(dx / 7, -0.55, 0.55);
      fur.color.copy(beaten ? pale : plain);
      for (const { look, lid, side } of eyes) {
        look.rotation.set(clamp(-dy / 3, -0.6, 0.5), clamp(dx / 4, -0.6, 0.6), 0);
        const blink = (time * 0.6 + seed) % 2 < 0.06;
        lid.rotation.set(
          beaten ? 1.5 : blink ? 1.7 : near ? 0.5 : 0.25,
          0,
          side * (near && !beaten ? -0.35 : 0.1),
        );
      }
      mouth.scale.set(1, beaten ? 0.35 : near ? 1.1 + Math.sin(time * 9) * 0.25 : 0.75, 1);
      mouth.rotation.z = beaten ? Math.PI : 0;
    },
  };
}

// ---- Rings, flags, lights

/** A golden ring to jump through, seen at a slant. */
export function makeRing() {
  const group = new Group();
  const gold = new MeshPhysicalMaterial({
    color: GOLD,
    metalness: 1,
    roughness: 0.16,
    clearcoat: 1,
    emissive: '#ff9a1f',
    emissiveIntensity: 0.25,
  });
  const shine = new MeshBasicMaterial({ color: '#ffe9a3', transparent: true, opacity: 0.8 });
  const hoop = new Group();
  mesh(new TorusGeometry(0.86, 0.085, 16, 56), gold, hoop);
  mesh(new TorusGeometry(0.76, 0.014, 8, 56), shine, hoop).castShadow = false;
  const gems = [];
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    gems.push(moved(new SphereGeometry(0.1, 8, 6), Math.cos(angle) * 0.86, Math.sin(angle) * 0.86, 0));
  }
  mesh(merged(gems), gold, hoop);
  group.add(hoop);
  return {
    group,
    /** `aside`: from where it is seen, so that the opening always shows. */
    update(time: number, near: boolean, done: boolean, since: number, aside: number) {
      group.rotation.y = aside - 0.85;
      const flash = Math.max(0, 1 - since * 1.6);
      hoop.rotation.z = time * (near ? 0.9 : 0.35) + flash * 3;
      group.scale.setScalar((near ? 1 + Math.sin(time * 6) * 0.04 : 1) + flash * 0.35);
      gold.emissiveIntensity = (near ? 0.55 + Math.sin(time * 6) * 0.2 : done ? 0.5 : 0.2) + flash * 2.5;
      shine.color.set('#ffe9a3').multiplyScalar(near || done ? 1.8 : 0.9);
    },
  };
}

/** Where a piece ends: raised once the rocker got there. */
export function makeFlag() {
  const group = new Group();
  const pole = new MeshStandardMaterial({ color: '#efe3cc', roughness: 0.4, metalness: 0.5 });
  const cloth = new MeshStandardMaterial({ color: '#8d7d70', side: DoubleSide, roughness: 0.8 });
  mesh(new CylinderGeometry(0.03, 0.035, 1.35, 10), pole, group, [0, 0.67, 0]);
  mesh(new SphereGeometry(0.06, 12, 10), pole, group, [0, 1.38, 0]);
  const sheet = new PlaneGeometry(0.72, 0.42, 12, 1).translate(0.36, 0, 0),
    at = sheet.getAttribute('position'),
    flat = Float32Array.from(at.array);
  const flag = mesh(sheet, cloth, group, [0.02, 0.5, 0]);
  return {
    group,
    update(time: number, up: boolean, ease: number) {
      flag.position.y += ((up ? 1.12 : 0.55) - flag.position.y) * ease;
      cloth.color.set(up ? '#ffab1f' : '#8d7d70');
      for (let i = 0; i < at.count; i++) {
        const x = flat[i * 3];
        at.setXYZ(
          i,
          x,
          flat[i * 3 + 1] * (1 - x * 0.5) - (up ? 0 : x * 0.35),
          Math.sin(time * 6 - x * 6) * 0.12 * x,
        );
      }
      at.needsUpdate = true;
      sheet.computeVertexNormals();
    },
  };
}

/**
 * The arrow of a bend along these points, with a notch for every half step and its size at the tip.
 * It fills as far as the string is bent.
 */
export function makeBendArrow(points: number[][], size: string, semitones: number) {
  const group = new Group();
  const path = new CatmullRomCurve3(points.map(([x, y]) => new Vector3(x, y, 0)));
  const many = points.length - 1,
    SIDES = 8;
  const tube = (radius: number) => {
    // Rings at the points themselves, so that they count in pitch and not in length.
    const made = new TubeGeometry(path, many, radius, SIDES),
      at = made.getAttribute('position'),
      way = new Vector3(),
      side = new Vector3(),
      front = new Vector3(0, 0, 1);
    for (let i = 0; i <= many; i++) {
      way
        .subVectors(
          new Vector3(...points[Math.min(many, i + 1)], 0),
          new Vector3(...points[Math.max(0, i - 1)], 0),
        )
        .normalize();
      side.crossVectors(front, way);
      for (let k = 0; k <= SIDES; k++) {
        const a = (k / SIDES) * Math.PI * 2;
        at.setXYZ(
          i * (SIDES + 1) + k,
          points[i][0] + side.x * Math.cos(a) * radius,
          points[i][1] + side.y * Math.cos(a) * radius,
          -Math.sin(a) * radius,
        );
      }
    }
    made.computeVertexNormals();
    return made;
  };
  const rail = new MeshStandardMaterial({
    color: '#f4ecdd',
    roughness: 0.4,
    emissive: '#fff',
    emissiveIntensity: 0.1,
  });
  const full = new MeshBasicMaterial({ color: '#ffab1f' });
  const tipAt = points[many];
  mesh(tube(0.06), rail, group);
  const tip = mesh(new ConeGeometry(0.2, 0.38, 16), rail, group, [tipAt[0], tipAt[1] + 0.05, 0]);
  const filling = mesh(tube(0.11), full, group);
  filling.castShadow = false;
  const notches = [];
  for (let step = 1; step < semitones; step++) {
    const [x, y] = points[Math.round((step / semitones) * many)];
    notches.push(moved(new BoxGeometry(0.26, 0.05, 0.05), x, y, 0));
  }
  if (notches.length) mesh(merged(notches), rail, group);
  const map = painted(384, 128, (g) => {
    g.font = "700 76px 'Space Grotesk', sans-serif";
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 20;
    g.strokeStyle = '#141116';
    g.strokeText(size, 192, 66);
    g.fillStyle = '#fff';
    g.fillText(size, 192, 66);
  });
  const text = new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
  mesh(new PlaneGeometry(2.4, 0.8), text, group, [tipAt[0] + 0.85, tipAt[1] + 0.45, 0.1]).castShadow = false;
  group.position.z = 0.35;
  const count = filling.geometry.index!.count / many;
  return {
    group,
    update(time: number, near: boolean, part: number, ease: number) {
      filling.geometry.setDrawRange(0, Math.round(clamp(part, 0, 1) * many) * count);
      const pulse = near ? 0.55 + Math.sin(time * 6) * 0.35 : 0.1;
      rail.emissiveIntensity += (pulse - rail.emissiveIntensity) * ease;
      full.color.set(part >= 0.95 ? '#2fe070' : '#ff7a00');
      tip.scale.setScalar(near ? 1.15 + Math.sin(time * 6) * 0.15 : 1);
    },
  };
}

/** A cone of light from above that fades out downwards. */
export function makeBeam(color: string, long: number, wide: number) {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: 2,
    uniforms: { color: { value: new Color(color) }, power: { value: 1 } },
    vertexShader: `varying float v;varying float e;
      void main(){v=uv.y;vec4 p=modelViewMatrix*vec4(position,1.);
      e=abs(dot(normalize(normalMatrix*normal),normalize(-p.xyz)));gl_Position=projectionMatrix*p;}`,
    fragmentShader: `uniform vec3 color;uniform float power;varying float v;varying float e;
      void main(){gl_FragColor=vec4(color*power,pow(v,1.3)*pow(e,1.4)*.8);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const beam = new Mesh(
    new CylinderGeometry(0.1, wide, long, 28, 1, true).translate(0, -long / 2, 0),
    material,
  );
  return { beam, material };
}

/** The stage after the last note: a truss with lights, walls of speakers, a microphone. */
export function makeStage(colors: string[]) {
  const group = new Group();
  const floor = new MeshStandardMaterial({ color: '#4b2a22', roughness: 0.55 });
  const dark = new MeshStandardMaterial({ color: '#151218', roughness: 0.6 });
  const steel = new MeshStandardMaterial({ color: '#9aa3b2', metalness: 1, roughness: 0.35 });
  const strip = new MeshBasicMaterial({ color: '#ffb02e' });
  const WIDE = 5.8;
  mesh(new BoxGeometry(WIDE, 0.5, 3.4), floor, group, [WIDE / 2, -0.25, -0.4]);
  mesh(new BoxGeometry(WIDE + 0.06, 0.07, 0.05), strip, group, [WIDE / 2, -0.12, 1.33]).castShadow = false;
  mesh(new BoxGeometry(WIDE - 0.5, 12, 2.8), dark, group, [WIDE / 2, -6.5, -0.4]);
  const bars: BufferGeometry[] = [];
  const truss = (from: Vector3, to: Vector3) => {
    const way = new Vector3().subVectors(to, from),
      long = way.length(),
      turn = new Quaternion().setFromUnitVectors(UP, way.clone().normalize());
    const rod = (a: Vector3, b: Vector3, r: number) => {
      const d = new Vector3().subVectors(b, a);
      const m = a.clone().add(b).multiplyScalar(0.5).applyQuaternion(turn).add(from);
      const placed = new CylinderGeometry(r, r, d.length(), 6);
      placed.applyQuaternion(
        turn.clone().multiply(new Quaternion().setFromUnitVectors(UP, d.clone().normalize())),
      );
      bars.push(moved(placed, m.x, m.y, m.z));
    };
    const s = 0.13;
    for (const [x, z] of [
      [-s, -s],
      [s, -s],
      [s, s],
      [-s, s],
    ])
      rod(new Vector3(x, 0, z), new Vector3(x, long, z), 0.025);
    for (let y = 0; y + 0.35 <= long; y += 0.35) {
      const flip = Math.round(y / 0.35) % 2 ? 1 : -1;
      rod(new Vector3(-s * flip, y, s), new Vector3(s * flip, y + 0.35, s), 0.014);
      rod(new Vector3(s, y, -s * flip), new Vector3(s, y + 0.35, s * flip), 0.014);
    }
  };
  for (const x of [0.25, WIDE - 0.25]) truss(new Vector3(x, 0, -1.6), new Vector3(x, 3.9, -1.6));
  truss(new Vector3(0.1, 3.9, -1.6), new Vector3(WIDE - 0.1, 3.9, -1.6));
  mesh(merged(bars), steel, group);
  const cone = new MeshStandardMaterial({ color: '#3b363f', roughness: 0.5 });
  for (const x of [0.95, WIDE - 0.95])
    for (const y of [0.62, 1.86]) {
      mesh(new RoundedBoxGeometry(1.05, 1.2, 0.8, 2, 0.06), dark, group, [x, y, -1.1]);
      for (const up of [-0.28, 0.3]) {
        mesh(new CylinderGeometry(0.24, 0.24, 0.04, 24).rotateX(Math.PI / 2), cone, group, [
          x,
          y + up,
          -0.69,
        ]);
        mesh(new SphereGeometry(0.09, 14, 10), steel, group, [x, y + up, -0.68]);
      }
    }
  mesh(new CylinderGeometry(0.018, 0.018, 1.15, 8), steel, group, [3.3, 0.57, 0.5]);
  mesh(new CylinderGeometry(0.18, 0.2, 0.03, 20), dark, group, [3.3, 0.015, 0.5]);
  mesh(new CapsuleGeometry(0.045, 0.08, 4, 10), dark, group, [3.25, 1.2, 0.5]).rotation.z = 0.9;
  const lamps = Array.from({ length: 6 }, (_, i) => {
    const color = colors[i % colors.length],
      { beam, material } = makeBeam(color, 4.6, 0.95);
    beam.position.set(0.7 + i * ((WIDE - 1.4) / 5), 3.7, -1.35);
    group.add(beam);
    const bulb = new MeshBasicMaterial({ color });
    bulb.color.multiplyScalar(2);
    mesh(new CircleGeometry(0.12, 16), bulb, group, [beam.position.x, 3.7, -1.2]).castShadow = false;
    return { beam, material };
  });
  return {
    group,
    update(time: number, party: boolean, still: boolean) {
      lamps.forEach(({ beam, material }, i) => {
        const swing = still ? 0 : Math.sin(time * (party ? 2.6 : 0.6) + i * 1.1);
        beam.rotation.set(-0.3 + swing * 0.12, 0, swing * (party ? 0.5 : 0.18));
        material.uniforms.power.value = party ? (still ? 1.5 : 1.2 + Math.sin(time * 7 + i * 2) * 0.6) : 0.7;
      });
      strip.color.set('#ffb02e').multiplyScalar(party && !still ? 1.6 + Math.sin(time * 9) * 0.8 : 1);
    },
  };
}
