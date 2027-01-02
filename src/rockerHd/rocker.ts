/** The rocker in full detail: sculpted parts (rocker.glb, made by sculpt.py), hair strand by strand. */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, mix } from '../rockerActor';
import type { Pose } from '../rockerModels';
import file from './rocker.glb?url';
import { grained } from './surfaces';

const UP = new Vector3(0, 1, 0);
const mesh = (geometry: BufferGeometry, material: Material, into: Object3D, at = [0, 0, 0]) => {
  const made = new Mesh(geometry, material);
  made.position.set(at[0], at[1], at[2]);
  made.castShadow = made.receiveShadow = true;
  into.add(made);
  return made;
};
const moved = (geometry: BufferGeometry, x: number, y: number, z: number) => geometry.translate(x, y, z);
const merged = (parts: BufferGeometry[]) =>
  mergeGeometries(parts.map((part) => (part.index ? part.toNonIndexed() : part)))!;

export type Parts = Record<string, BufferGeometry>;
export async function loadParts(): Promise<Parts> {
  const { scene } = await new GLTFLoader().loadAsync(file);
  const parts: Parts = {};
  scene.traverse((one) => {
    if (one instanceof Mesh) parts[one.name || one.parent!.name] = one.geometry as BufferGeometry;
  });
  return parts;
}

// ---- The guitar

/** Two horns, a flamed top, pickups with poles, a bridge and six strings: the neck along x. */
function makeGuitar() {
  const guitar = new Group();
  const top = new MeshPhysicalMaterial({
    color: '#e0101c',
    roughness: 0.28,
    metalness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  });
  // The flame of the maple shines through the lacquer.
  top.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 woodAt;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nwoodAt=position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 woodAt;')
      .replace(
        '#include <color_fragment>',
        `float flame=sin(woodAt.x*95.+sin(woodAt.y*21.)*2.2+sin(woodAt.y*57.+woodAt.x*9.)*.7)*.5+.5;
        float edge=smoothstep(.1,.27,length(woodAt.xy*vec2(.9,1.15)));
        diffuseColor.rgb=mix(mix(vec3(.62,.03,.01),vec3(.95,.13,.02),flame),mix(vec3(.3,.003,.008),vec3(.55,.008,.014),flame),edge);`,
      );
  };
  const binding = new MeshPhysicalMaterial({ color: '#f2e3bd', roughness: 0.3, clearcoat: 1 });
  const back = new MeshPhysicalMaterial({ color: '#5b0a0c', roughness: 0.3, clearcoat: 1 });
  const black = new MeshPhysicalMaterial({ color: '#0d0c0f', roughness: 0.25, clearcoat: 0.8 });
  const wood = grained(new MeshStandardMaterial({ color: '#3b1d10', roughness: 0.5 }), 'brushed', 0.002);
  const steel = new MeshStandardMaterial({ color: '#eef1f6', metalness: 1, roughness: 0.14 });
  const pearl = new MeshPhysicalMaterial({ color: '#f4f1ea', roughness: 0.2, iridescence: 1, clearcoat: 1 });
  const plate = (points: number[][], depth: number, bevel: number) =>
    new ExtrudeGeometry(
      new Shape(
        new CatmullRomCurve3(
          points.map(([x, y]) => new Vector3(x, y, 0)),
          true,
          'catmullrom',
          0.5,
        )
          .getPoints(140)
          .map(({ x, y }) => new Vector2(x, y)),
      ),
      { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 5 },
    );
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
  mesh(plate(body, 0.034, 0.014), back, guitar, [0, 0, -0.034]);
  mesh(plate(body, 0.006, 0.0035).scale(1.045, 1.045, 1), binding, guitar, [0, 0, 0.012]);
  mesh(plate(body, 0.006, 0.014).scale(0.985, 0.985, 1), top, guitar, [0, 0, 0.018]);
  const neck = new CylinderGeometry(0.03, 0.03, 0.62, 18, 1, false, 0, Math.PI).rotateZ(Math.PI / 2);
  neck.rotateX(-Math.PI / 2);
  mesh(neck.scale(1, 1, 0.9), wood, guitar, [0.43, 0, 0.038]);
  mesh(new BoxGeometry(0.64, 0.056, 0.012), wood, guitar, [0.42, 0, 0.049]);
  const metal: BufferGeometry[] = [],
    dark: BufferGeometry[] = [],
    dots: BufferGeometry[] = [];
  const fret = (i: number) => 0.74 - 0.62 * (1 - 2 ** (-i / 12)) * 1.34;
  for (let i = 1; i <= 21; i++) {
    metal.push(moved(new CylinderGeometry(0.0022, 0.0022, 0.056, 6).rotateX(0), fret(i), 0, 0.0565));
    if ([3, 5, 7, 9, 12, 15, 17, 19].includes(i))
      dots.push(
        moved(
          new BoxGeometry((fret(i - 1) - fret(i)) * 0.55, 0.026, 0.002),
          (fret(i - 1) + fret(i)) / 2,
          0,
          0.0555,
        ),
      );
  }
  for (const x of [-0.065, 0.05]) {
    dark.push(moved(new RoundedBoxGeometry(0.058, 0.118, 0.02, 2, 0.006), x, 0, 0.044));
    for (const side of [-1, 1])
      for (let i = 0; i < 6; i++)
        metal.push(
          moved(
            new CylinderGeometry(0.0038, 0.0038, 0.006, 8).rotateX(Math.PI / 2),
            x + side * 0.012,
            -0.02 + i * 0.008 * 1.0,
            0.056,
          ),
        );
  }
  metal.push(moved(new RoundedBoxGeometry(0.024, 0.11, 0.022, 2, 0.006), -0.13, 0, 0.048));
  metal.push(moved(new RoundedBoxGeometry(0.022, 0.12, 0.02, 2, 0.008), -0.18, 0, 0.046));
  for (let i = 0; i < 6; i++)
    metal.push(moved(new BoxGeometry(0.02, 0.006, 0.01), -0.13, -0.02 + i * 0.008, 0.062));
  for (const [x, y] of [
    [-0.13, -0.13],
    [-0.19, -0.105],
    [-0.08, -0.155],
    [-0.215, -0.05],
  ]) {
    dark.push(moved(new CylinderGeometry(0.017, 0.02, 0.024, 20).rotateX(Math.PI / 2), x, y, 0.05));
    metal.push(moved(new CylinderGeometry(0.0125, 0.0125, 0.003, 18).rotateX(Math.PI / 2), x, y, 0.063));
  }
  const head = plate(
    [
      [0.73, 0.03],
      [0.77, 0.065],
      [0.91, 0.06],
      [0.97, 0.0],
      [0.9, -0.05],
      [0.77, -0.06],
      [0.73, -0.03],
    ],
    0.018,
    0.006,
  );
  mesh(head, black, guitar, [0, 0, 0.018]);
  dots.push(moved(new BoxGeometry(0.01, 0.05, 0.014), 0.742, 0, 0.055));
  for (let i = 0; i < 3; i++)
    for (const side of [-1, 1]) {
      const x = 0.79 + i * 0.05,
        y = 0.036 - i * 0.004;
      metal.push(
        moved(new CylinderGeometry(0.006, 0.008, 0.02, 10).rotateX(Math.PI / 2), x, side * y, 0.052),
      );
      metal.push(moved(new SphereGeometry(0.014, 12, 8).scale(1, 1, 0.55), x, side * 0.084, 0.03));
      metal.push(moved(new CylinderGeometry(0.004, 0.004, 0.03, 8), x, side * 0.07, 0.03));
    }
  mesh(merged(metal), steel, guitar);
  mesh(merged(dark), black, guitar);
  mesh(merged(dots), pearl, guitar);
  const strings = new MeshBasicMaterial({ color: '#fff3dc' });
  const wires = [];
  for (let i = 0; i < 6; i++)
    wires.push(
      moved(
        new CylinderGeometry(0.0012 + i * 0.0002, 0.0012 + i * 0.0002, 0.92, 5).rotateZ(Math.PI / 2),
        0.31,
        -0.02 + i * 0.008,
        0.067,
      ),
    );
  mesh(merged(wires), strings, guitar).castShadow = false;
  return { guitar, strings };
}

// ---- Hair

const random = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
};
/** A mane of single strands that fall over the back; `t` runs from root to tip, `side` is where. */
function makeHair() {
  const next = random(77);
  const at: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    sway: number[] = [],
    tints: number[] = [],
    index: number[] = [];
  const ROWS = 11,
    ROUND = 4;
  const middle = new Vector3(-0.02, 0.225, 0);
  const p = new Vector3(),
    way = new Vector3(),
    out = new Vector3(),
    across = new Vector3(),
    flat = new Vector3();
  const clumps = Array.from({ length: 96 }, (_, i) => ({
    ...(i % 3
      ? { turn: (next() * 2 - 1) * 2.3, up: Math.acos(1 - next() * 1.14) }
      : { turn: (next() * 2 - 1) * Math.PI, up: 0.15 + next() * 0.75 }),
    long: 0.3 + next() * 0.2,
    wave: next() * 6.3,
    curl: 0.012 + next() * 0.018,
    tone: 0.75 + next() * 0.6,
  }));
  for (let n = 0; n < 2100; n++) {
    const clump = clumps[n % clumps.length];
    const turn = Math.PI + clump.turn + (next() - 0.5) * 0.34,
      up = clump.up + (next() - 0.5) * 0.3;
    out.set(Math.sin(up) * Math.cos(turn), Math.cos(up), Math.sin(up) * Math.sin(turn));
    // The face stays free.
    if (out.x > (out.y < 0.25 ? 0.42 : 0.55) && out.y < 0.66) continue;
    const root = middle.clone().add(new Vector3(out.x * 0.196, out.y * 0.2, out.z * 0.176));
    const long = clump.long * (0.75 + next() * 0.4) * (out.y > 0.8 ? 1.12 : 1);
    const thick = 0.0034 + next() * 0.0042;
    way.copy(out).multiplyScalar(0.75);
    way.x -= 0.35 + Math.max(0, out.x + 0.2) * 1.3;
    way.y -= 0.1;
    way.normalize();
    p.copy(root).addScaledVector(out, -0.012);
    const begin = at.length / 3,
      own = (next() - 0.5) * 0.9,
      tone = clump.tone * (0.85 + next() * 0.3);
    for (let row = 0; row <= ROWS; row++) {
      const t = row / ROWS;
      // Gravity pulls it down, the skull and the shoulders hold it off.
      if (row) {
        way.y -= 0.3 + t * 0.5;
        way.x += (-0.12 - way.x) * 0.1;
        way.normalize();
        p.addScaledVector(way, long / ROWS);
        const off = p.clone().sub(middle),
          d = Math.hypot(off.x / 0.205, off.y / 0.215, off.z / 0.19);
        if (d < 1.03) p.copy(middle).addScaledVector(off, 1.03 / d);
        const hold = p.y < 0.0 ? 0.125 + Math.min(0.06, -p.y * 0.5) : 0;
        if (hold && Math.hypot(p.x, p.z * 0.7) < hold) {
          const k = hold / Math.max(0.02, Math.hypot(p.x, p.z * 0.7));
          p.x *= k;
          p.z *= 1 + (k - 1) * 0.5;
        }
      }
      across.crossVectors(way, out);
      if (across.lengthSq() < 0.01) across.set(0, 0, 1);
      across.normalize();
      flat.crossVectors(across, way).normalize();
      const r = thick * Math.min(1, 0.55 + t * 2.5) * (1 - t ** 3 * 0.92);
      const wave = Math.sin(t * 8.5 + clump.wave) * clump.curl * t * 1.8 + own * 0.016 * t;
      for (let k = 0; k <= ROUND; k++) {
        const a = (k / ROUND) * Math.PI * 2,
          c = Math.cos(a),
          s = Math.sin(a);
        at.push(
          p.x + across.x * (c * r * 1.7 + wave) + flat.x * s * r,
          p.y + across.y * (c * r * 1.7 + wave) + flat.y * s * r,
          p.z + across.z * (c * r * 1.7 + wave) + flat.z * s * r,
        );
        normals.push(
          across.x * c * 0.6 + flat.x * s + out.x * 0.5,
          across.y * c * 0.6 + flat.y * s + out.y * 0.5,
          across.z * c * 0.6 + flat.z * s + out.z * 0.5,
        );
        uvs.push(k / ROUND, t);
        sway.push(t, clump.wave);
        const shade = tone * (0.35 + 0.65 * Math.min(1, t * 2.2 + 0.25));
        tints.push(shade, shade * (0.9 + t * 0.25), shade * (0.85 + t * 0.3));
      }
    }
    for (let row = 0; row < ROWS; row++)
      for (let k = 0; k < ROUND; k++) {
        const a = begin + row * (ROUND + 1) + k,
          b = a + ROUND + 1;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
  }
  const hair = new BufferGeometry();
  hair.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
  hair.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  hair.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  hair.setAttribute('sway', new BufferAttribute(new Float32Array(sway), 2));
  hair.setAttribute('color', new BufferAttribute(new Float32Array(tints), 3));
  hair.setIndex(index);
  const wind = { time: { value: 0 }, push: { value: new Vector3() }, flutter: { value: 0.05 } };
  const material = new MeshPhysicalMaterial({
    color: '#6b2410',
    vertexColors: true,
    roughness: 0.48,
    side: DoubleSide,
    specularIntensity: 0.45,
    envMapIntensity: 0.6,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec2 sway;uniform float time,flutter;uniform vec3 push;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float bow=sway.x*sway.x;
        transformed+=push*bow;
        transformed+=vec3(sin(time*5.+sway.y+sway.x*4.),.3*sin(time*7.+sway.y*2.),sin(time*4.3+sway.y*1.7+sway.x*3.))*flutter*bow;`,
      );
  };
  return { hair, material, wind };
}

// ---- The figure

/** Elbow or knee, as in rockerModels.ts. */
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

export function makeRockerHd(parts: Parts) {
  const figure = new Group(),
    body = new Group(),
    torso = new Group(),
    head = new Group();
  figure.add(body);
  body.add(torso);
  torso.add(head);
  const skin = grained(
    new MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.52,
      sheen: 0.6,
      sheenColor: '#ff6a3c',
      sheenRoughness: 0.5,
    }),
    'skin',
    0.0022,
  );
  const leather = grained(
    new MeshPhysicalMaterial({
      color: '#1d1a21',
      vertexColors: true,
      roughness: 0.36,
      clearcoat: 0.55,
      clearcoatRoughness: 0.22,
      side: DoubleSide,
    }),
    'leather',
    0.0028,
  );
  const jeans = grained(
    new MeshStandardMaterial({ color: '#35588f', vertexColors: true, roughness: 0.85 }),
    'denim',
    0.002,
  );
  const boots = grained(
    new MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.34,
      clearcoat: 0.5,
      clearcoatRoughness: 0.2,
    }),
    'leather',
    0.003,
  );
  const shirt = grained(
    new MeshStandardMaterial({ color: '#efe9dd', vertexColors: true, roughness: 0.92 }),
    'cloth',
    0.004,
  );
  const beard = new MeshStandardMaterial({ color: '#7e3314', vertexColors: true, roughness: 0.55 });
  const red = grained(
    new MeshStandardMaterial({ color: '#d01a28', roughness: 0.72, side: DoubleSide }),
    'cloth',
    0.004,
  );
  const steel = new MeshStandardMaterial({ color: '#f0f2f6', metalness: 1, roughness: 0.18 });
  const glass = new MeshPhysicalMaterial({
    color: '#050508',
    roughness: 0.03,
    clearcoat: 1,
    iridescence: 0.6,
    envMapIntensity: 2.2,
  });
  const dark = new MeshStandardMaterial({ color: '#3a090c', roughness: 0.5 });
  const teeth = new MeshPhysicalMaterial({ color: '#f5f0e4', roughness: 0.2, clearcoat: 1 });

  mesh(parts.shirt, shirt, torso);
  mesh(parts.jacket, leather, torso);
  mesh(parts.hips, jeans, body);
  // A flash on the shirt, studs, a zip and a belt with a large buckle.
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
  const flashes = new ShapeGeometry(flash).rotateY(Math.PI / 2).scale(1, 0.8, 0.8);
  const spots = flashes.getAttribute('position');
  for (let i = 0; i < spots.count; i++) spots.setX(i, -2.2 * spots.getZ(i) ** 2);
  const bolt = mesh(
    flashes,
    new MeshStandardMaterial({
      color: '#ffae22',
      emissive: '#ff8a10',
      emissiveIntensity: 0.35,
      side: DoubleSide,
    }),
    torso,
    [0.1265, 0.74, 0],
  );
  bolt.castShadow = false;
  const studs: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    for (let row = 0; row < 3; row++)
      for (let i = 0; i < 5; i++)
        studs.push(
          moved(
            new SphereGeometry(0.0085, 8, 6),
            -0.055 + i * 0.026,
            0.938 - (i - 2) ** 2 * 0.0022 - row * row * 0.006,
            side * (0.155 + row * 0.024),
          ),
        );
    for (let i = 0; i < 26; i++) {
      const y = 0.43 + i * 0.0125;
      studs.push(
        moved(
          new BoxGeometry(0.007, 0.0075, 0.007),
          0.128 - ((y - 0.62) / 0.3) ** 2 * 0.035,
          y,
          side * (0.064 + 0.05 * clamp((y - 0.55) / 0.35, 0, 1)),
        ),
      );
    }
  }
  mesh(merged(studs), steel, torso);
  const belt = new CylinderGeometry(0.138, 0.136, 0.042, 36, 1, true).scale(0.9, 1, 1.05);
  mesh(belt, leather, body, [0, 0.425, 0]);
  belt.setAttribute(
    'color',
    new BufferAttribute(new Float32Array(belt.getAttribute('position').count * 3).fill(0.8), 3),
  );
  const buckle = [moved(new RoundedBoxGeometry(0.014, 0.056, 0.078, 3, 0.006), 0.128, 0.425, 0)];
  for (let i = 0; i < 14; i++) {
    const a = 0.45 + (i / 13) * (Math.PI * 2 - 0.9);
    buckle.push(moved(new SphereGeometry(0.008, 8, 6), Math.cos(a) * 0.127, 0.425, Math.sin(a) * 0.147));
  }
  mesh(merged(buckle), steel, body);
  // A chain from the belt to the pocket.
  const chain: BufferGeometry[] = [];
  for (let i = 0; i < 15; i++) {
    const t = i / 14,
      link = new TorusGeometry(0.009, 0.0026, 5, 10).scale(1, 1.3, 1);
    if (i % 2) link.rotateY(Math.PI / 2);
    chain.push(
      moved(link, 0.1 - t * 0.14, 0.41 - Math.sin(t * Math.PI) * 0.1, 0.115 + Math.sin(t * Math.PI) * 0.045),
    );
  }
  mesh(merged(chain), steel, body);

  // ---- Head
  head.position.set(0.02, 0.97, 0);
  mesh(parts.head, skin, head);
  mesh(parts.goatee, beard, head);
  const shades: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const lens = new SphereGeometry(0.072, 28, 18).scale(0.2, 0.68, 0.93);
    mesh(lens, glass, head, [0.189, 0.216, side * 0.073]).rotation.y = side * -0.3;
    const rim = new TorusGeometry(0.066, 0.0048, 8, 36).rotateY(Math.PI / 2).scale(1, 0.7, 0.97);
    shades.push(moved(rim.rotateY(side * -0.3), 0.19, 0.216, side * 0.073));
    shades.push(moved(new BoxGeometry(0.19, 0.009, 0.006).rotateY(side * 0.16), 0.09, 0.232, side * 0.162));
  }
  shades.push(moved(new CylinderGeometry(0.005, 0.005, 0.04, 8).rotateX(Math.PI / 2), 0.205, 0.232, 0));
  mesh(merged(shades), steel, head);
  const open = new Group();
  const gap = mesh(new SphereGeometry(0.04, 20, 14), dark, open);
  gap.scale.set(0.45, 0.85, 1.05);
  mesh(new RoundedBoxGeometry(0.012, 0.014, 0.055, 2, 0.004), teeth, open, [0.0135, 0.019, 0]);
  open.position.set(0.172, 0.076, 0);
  head.add(open);
  const ring = mesh(new TorusGeometry(0.018, 0.0032, 8, 20), steel, head, [-0.005, 0.115, 0.192]);
  ring.rotation.y = 0.3;
  const { hair, material, wind } = makeHair();
  mesh(hair, material, head);
  const scalp = new SphereGeometry(1, 30, 18, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.2, 0.203, 0.18);
  mesh(
    scalp,
    new MeshStandardMaterial({ color: '#3a1408', roughness: 0.8 }),
    head,
    [-0.024, 0.228, 0],
  ).rotation.z = 0.5;
  // The bandana: folded cloth with a knot and two ends in the wind.
  const band = new CylinderGeometry(1, 1, 0.062, 72, 6, true),
    bandAt = band.getAttribute('position');
  for (let i = 0; i < bandAt.count; i++) {
    const y = bandAt.getY(i),
      a = Math.atan2(bandAt.getZ(i), bandAt.getX(i));
    const r = 1 + Math.sin(y * 210 + Math.sin(a * 5) * 1.4) * 0.016 + Math.cos(y * 50) * 0.02;
    bandAt.setXYZ(i, Math.cos(a) * r * 0.212, y, Math.sin(a) * r * 0.193);
  }
  band.computeVertexNormals();
  mesh(band, red, head, [-0.016, 0.3, 0]).rotation.z = 0.13;
  mesh(new SphereGeometry(0.03, 14, 10).scale(0.8, 1, 1.1), red, head, [-0.235, 0.272, 0]);
  const ribbons = [0, 1].map((i) => {
    const ribbon = new Group();
    ribbon.position.set(-0.235, 0.27, 0.014 - i * 0.03);
    const cloth = new BoxGeometry(0.32, 0.05, 0.004, 14, 2, 1).translate(-0.16, 0, 0);
    const own = mesh(cloth, red, ribbon);
    head.add(ribbon);
    return {
      ribbon,
      at: own.geometry.getAttribute('position'),
      rest: cloth.getAttribute('position').clone(),
    };
  });

  // ---- The guitar on its strap
  const { guitar, strings } = makeGuitar();
  const held = new Group();
  guitar.rotation.y = Math.PI / 2;
  held.add(guitar);
  torso.add(held);
  const strapWay = new CatmullRomCurve3([
    new Vector3(0.17, 0.5, 0.2),
    new Vector3(0.155, 0.7, 0.13),
    new Vector3(0.1, 0.9, 0.02),
    new Vector3(0.01, 0.975, -0.09),
    new Vector3(-0.12, 0.88, -0.14),
    new Vector3(-0.16, 0.65, -0.02),
  ]);
  const strap = new TubeGeometry(strapWay, 40, 0.024, 10),
    strapAt = strap.getAttribute('position');
  // Flat like a belt.
  for (let ring = 0; ring <= 40; ring++) {
    const c = strapWay.getPointAt(ring / 40),
      n = new Vector3(c.x, 0.16, c.z).normalize();
    for (let k = 0; k <= 10; k++) {
      const i = ring * 11 + k,
        d = new Vector3().fromBufferAttribute(strapAt, i).sub(c);
      d.addScaledVector(n, -d.dot(n) * 0.82);
      strapAt.setXYZ(i, c.x + d.x, c.y + d.y, c.z + d.z);
    }
  }
  strap.computeVertexNormals();
  mesh(strap, red, torso);

  // ---- Arms and legs
  const limb = (geometry: BufferGeometry, material: Material, into: Object3D) => {
    const made = mesh(geometry, material, into),
      way = new Vector3();
    return (from: Vector3, to: Vector3) => {
      made.position.addVectors(from, to).multiplyScalar(0.5);
      made.quaternion.setFromUnitVectors(UP, way.subVectors(to, from).normalize());
    };
  };
  const ARM = 0.235,
    HAND = 0.215,
    THIGH = 0.2,
    SHIN = 0.19;
  const arms = [1, -1].map((side) => {
    const wrist = new Group();
    torso.add(wrist);
    const band = new TorusGeometry(0.041, 0.011, 8, 24).rotateX(Math.PI / 2).scale(1, 1.6, 1);
    if (side > 0) mesh(band, steel, wrist, [0, 0, 0]).visible = false;
    return {
      side,
      upper: limb(parts.armUpper, leather, torso),
      lower: limb(parts.armLower, leather, torso),
      hand: mesh(side > 0 ? parts.strumming : parts.fretting, skin, torso),
    };
  });
  const horns = mesh(parts.horns, skin, torso);
  const legs = [1, -1].map((side) => ({
    side,
    upper: limb(parts.legUpper, jeans, body),
    lower: limb(parts.legLower, jeans, body),
    boot: mesh(parts.boot, boots, body),
  }));
  mesh(new CapsuleGeometry(0.001, 0.001, 1, 3), steel, figure).visible = false;

  const from = new Vector3(),
    to = new Vector3(),
    bend = new Vector3(),
    pole = new Vector3(),
    place = new Matrix4(),
    grip = new Quaternion();
  const kneel = new Vector3();
  /** `down`: how far he is on his knees (0–1). */
  let blow = 0,
    lift = 0,
    down = 0,
    yaw = -0.8;
  function pose(now: Pose, passed: number) {
    const { time, runs, flies, floats, falls, rocks, slides } = now;
    const pace = time * 15,
      ease = Math.min(1, passed * 9);
    blow += (clamp(now.vx / 7, -1, 1) - blow) * ease;
    lift += (clamp(now.vy / 7, -1, 1) - lift) * ease;
    down += ((slides ? 1 : 0) - down) * Math.min(1, passed * 15);
    yaw += ((runs || slides ? -0.5 : rocks ? -1.25 : flies ? -0.72 : -0.92) - yaw) * ease;
    body.rotation.y = yaw;
    const bob = runs
      ? Math.abs(Math.sin(pace)) * 0.05
      : rocks
        ? Math.abs(Math.sin(time * 7)) * 0.16
        : Math.sin(time * 3) * 0.012;
    body.position.y = mix(bob, -0.2, down);
    torso.rotation.z = runs ? -0.16 : rocks ? Math.sin(time * 7) * 0.1 : floats ? 0.18 : flies ? -0.06 : 0;
    // Leaning far back, with the hips where they are.
    torso.rotation.z = mix(torso.rotation.z, 0.44, down);
    torso.position.set(0.18 * down, 0.04 * down, 0);
    torso.rotation.y = runs ? Math.sin(pace) * 0.1 : 0;
    head.rotation.z = rocks
      ? -0.15 + Math.sin(time * 14) * 0.38
      : floats
        ? 0.25
        : Math.sin(time * 6) * 0.05 - lift * 0.15;
    head.rotation.z = mix(head.rotation.z, 0.28 + Math.sin(time * 9) * 0.05, down);
    head.rotation.y = runs || flies ? 0.35 : 0.12;
    open.visible = falls || rocks || floats || slides;
    wind.time.value = time;
    wind.flutter.value = rocks ? 0.055 : runs || flies ? 0.035 : 0.016;
    // The hair lags behind: against the way he moves, and against the nod of his head.
    wind.push.value.set(
      -Math.abs(blow) * 0.24 - head.rotation.z * 0.3 - (rocks ? Math.cos(time * 14) * 0.2 : 0),
      Math.max(0, -lift) * 0.3 + Math.abs(blow) * 0.1 - Math.max(0, lift) * 0.05,
      0,
    );
    ribbons.forEach(({ ribbon, at, rest }, i) => {
      ribbon.rotation.z = 0.9 - blow * 0.8 - Math.max(0, -lift) * 1.3;
      ribbon.rotation.y = (i ? -0.16 : 0.16) + Math.sin(time * 2 + i) * 0.1;
      for (let k = 0; k < at.count; k++) {
        const x = rest.getX(k),
          far = -x / 0.32;
        at.setZ(k, rest.getZ(k) + Math.sin(time * 9 + far * 6 + i * 2) * 0.035 * far);
        at.setY(k, rest.getY(k) * (1 - far * 0.35) + Math.sin(time * 7 + far * 5 + i) * 0.03 * far);
      }
      at.needsUpdate = true;
    });

    held.position.set(0.215, 0.5, 0.05);
    held.rotation.set(floats || rocks ? 0.95 : 0.42, runs ? 0.12 : 0, 0);
    held.updateMatrix();
    guitar.updateMatrix();
    place.multiplyMatrices(held.matrix, guitar.matrix);
    grip.copy(held.quaternion).multiply(guitar.quaternion);
    strings.color.setScalar(runs || floats || rocks || slides ? 2.2 : 1);
    const strum = runs || floats || rocks || slides ? Math.sin(time * 26) * 0.05 : Math.sin(time * 3) * 0.008;
    for (const { side, upper, lower, hand } of arms) {
      from.set(0, 0.87, side * 0.2);
      if (side > 0) to.set(-0.065, strum + 0.13, 0.115).applyMatrix4(place);
      else if (rocks) to.set(0.08, 1.24 + Math.sin(time * 14) * 0.05, -0.3);
      else to.set(0.5 + Math.sin(time * 5) * 0.02 - 0.018, -0.135, 0.005).applyMatrix4(place);
      pole.set(-0.5, rocks && side < 0 ? 0 : -0.8, side * 0.8);
      const wanted = to.clone();
      joint(from, to, ARM, HAND, pole, bend);
      upper(from, bend);
      lower(bend, to);
      if (side < 0) horns.visible = !(hand.visible = !rocks);
      if (side < 0 && rocks) {
        horns.position.copy(to);
        horns.position.y += 0.05;
        horns.rotation.set(0, 0.2, -0.1 + Math.sin(time * 14) * 0.12);
        continue;
      }
      // Out of reach the hand stays at the end of the arm.
      if (side > 0) hand.position.set(-0.02, strum, 0.058).applyMatrix4(place);
      else hand.position.set(0.5 + Math.sin(time * 5) * 0.02, 0.0, 0).applyMatrix4(place);
      hand.position.add(to).sub(wanted);
      hand.quaternion.copy(grip);
    }
    for (const { side, upper, lower, boot } of legs) {
      const phase = pace + (side > 0 ? 0 : Math.PI);
      from.set(0, 0.38, side * 0.085);
      if (runs) to.set(Math.sin(phase) * 0.2, 0.09 + Math.max(0, Math.cos(phase)) * 0.15, side * 0.08);
      else if (falls) to.set(0.1 + Math.sin(time * 24 + side) * 0.14, 0.16, side * 0.17);
      else if (flies) to.set(side > 0 ? -0.13 : 0.19, side > 0 ? 0.16 : 0.24, side * 0.1);
      else to.set(side * -0.05 + 0.02, 0.09 - bob, side * 0.15);
      to.lerp(kneel.set(-0.03, 0.315, side * 0.13), down);
      joint(from, to, THIGH, SHIN, pole.set(1, mix(0.2, -0.95, down), side * 0.25), bend);
      upper(from, bend);
      lower(bend, to);
      boot.position.copy(to).y -= 0.09;
      boot.rotation.z = flies || falls ? -0.5 : runs ? Math.max(0, Math.cos(phase)) * -0.5 : 0;
      boot.rotation.y = (runs || flies ? 0 : side * -0.35) * (1 - down);
      // The toes point back, around the ankle.
      boot.rotation.z = mix(boot.rotation.z, -1.75, down);
      boot.position.x -= 0.088 * down;
      boot.position.y += 0.105 * down;
    }
    figure.rotation.x = now.teeters ? Math.sin(time * 19) * 0.07 : 0;
  }
  return { figure, pose, head };
}
