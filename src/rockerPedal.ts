/**
 * What carries a chord in the jump game: a stomp box that reaches far to the front, with the chord
 * box large on its slope. The simple and the high graphics share it.
 */
import {
  BoxGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  LineCurve3,
  CurvePath,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Shape,
  SRGBColorSpace,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { stringColors } from './laneData';
import { boxOf, type Chord } from './rockerChords';

/** Its size in units, before it is made to fit. Where it is flat on top he lands, then it slopes down to the front. */
const WIDE = 2.05,
  BACK = -0.62,
  FLAT = 0.34,
  TILT = (50 * Math.PI) / 180,
  LONG = 2.02,
  FRONT = FLAT + LONG * Math.cos(TILT),
  LOW = -LONG * Math.sin(TILT),
  EDGE = 0.06;
/** From its top down to what carries it. */
const HIGH = 1.84;
const PLATE = { w: 1.9, h: 1.967 };

/** The usual chord box, drawn wide: low string left, dots in the colors of the strings. */
export function drawGrip(g: CanvasRenderingContext2D, frets: Chord['frets'] | null) {
  const W = 1024,
    H = 1060;
  g.fillStyle = '#0c0a10';
  g.beginPath();
  g.roundRect(24, 14, W - 48, H - 28, 50);
  g.fill();
  g.lineWidth = 9;
  g.strokeStyle = '#d9d3c4';
  g.stroke();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  if (!frets) {
    g.fillStyle = '#98a2b3';
    g.font = "700 700px 'Space Grotesk', sans-serif";
    g.fillText('?', W / 2, H * 0.54);
    return;
  }
  const own = stringColors(frets.length),
    { from, rows } = boxOf(frets),
    last = frets.length - 1;
  const left = 222,
    right = 912,
    top = 186,
    high = 804 / rows,
    apart = (right - left) / Math.max(1, last);
  const x = (string: number) => left + (last - string) * apart;
  for (let row = 0; row <= rows; row++) {
    const nut = !row && from === 1;
    g.lineWidth = nut ? 24 : 7;
    g.strokeStyle = nut ? '#f4ead4' : '#8f8a98';
    g.beginPath();
    g.moveTo(left - 4, top + row * high);
    g.lineTo(right + 4, top + row * high);
    g.stroke();
  }
  frets.forEach((fret, string) => {
    g.lineWidth = 6 + string;
    g.strokeStyle = fret === null ? '#5d5966' : '#cfc9d6';
    g.beginPath();
    g.moveTo(x(string), top);
    g.lineTo(x(string), top + rows * high);
    g.stroke();
  });
  const size = Math.min(76, high * 0.44, apart * 0.56);
  frets.forEach((fret, string) => {
    g.beginPath();
    if (fret === null) {
      const arm = Math.min(30, apart * 0.25);
      g.lineWidth = 12;
      g.strokeStyle = '#a9a3b2';
      for (const s of [-1, 1]) {
        g.moveTo(x(string) - arm, 98 - arm * s);
        g.lineTo(x(string) + arm, 98 + arm * s);
      }
      g.stroke();
    } else if (!fret) {
      g.lineWidth = 14;
      g.strokeStyle = own[string];
      g.arc(x(string), 96, Math.min(33, apart * 0.3), 0, 7);
      g.stroke();
    } else {
      g.fillStyle = own[string];
      g.strokeStyle = '#0c0a10';
      g.lineWidth = 10;
      g.arc(x(string), top + (fret - from + 0.5) * high, size, 0, 7);
      g.fill();
      g.stroke();
    }
  });
  if (from > 1) {
    g.fillStyle = '#f4ead4';
    g.font = `700 ${from > 9 ? 130 : 190}px 'Space Grotesk', sans-serif`;
    g.fillText(String(from), 94, top + high / 2 + 6);
  }
}

/** All of a game: what is alike is made once. `fine`: for the high graphics. */
export function pedalMaker(fine: boolean) {
  const side = new Shape();
  side
    .moveTo(BACK, 0)
    .lineTo(FLAT, 0)
    .lineTo(FRONT, LOW)
    .lineTo(FRONT, LOW - 0.16);
  side.lineTo(BACK, LOW - 0.16).closePath();
  const body = new ExtrudeGeometry(side, {
    depth: WIDE - 2 * EDGE,
    bevelEnabled: true,
    bevelSize: EDGE,
    bevelThickness: EDGE,
    bevelSegments: fine ? 6 : 2,
  })
    .translate(0, -EDGE, -(WIDE - 2 * EDGE) / 2)
    .rotateY(-Math.PI / 2);
  const dark = new MeshStandardMaterial({ color: '#0d0d10', roughness: 0.75 }),
    steel = new MeshStandardMaterial({ color: '#b4bacb', metalness: 1, roughness: 0.28 });
  // The sole, plugs and cables that hang down on both sides.
  const sole: BufferGeometry[] = [
    new BoxGeometry(WIDE + 0.06, 0.1, FRONT - BACK + 0.08).translate(0, LOW - 0.26, (FRONT + BACK) / 2),
  ];
  for (const s of [-1, 1]) {
    sole.push(
      new CylinderGeometry(0.075, 0.085, 0.3, 14)
        .rotateZ(Math.PI / 2)
        .translate(s * (WIDE / 2 + 0.2), -0.72, 0.1),
    );
    const way = [
      [1.3, -0.72, 0.1],
      [1.5, -0.85, 0.12],
      [1.52, -1.5, 0.1],
      [1.32, -2.6, 0.05],
      [1.4, -4.5, 0],
      [1.38, -8, 0],
    ].map(([x, y, z]) => new Vector3(s * x, y, z));
    sole.push(new TubeGeometry(new CatmullRomCurve3(way), fine ? 50 : 20, 0.042, fine ? 10 : 6));
  }
  const base = mergeGeometries(sole.map((one) => one.toNonIndexed()))!;
  const metal = mergeGeometries([
    new BoxGeometry(WIDE - 0.06, 0.03, 0.52),
    ...[-1, 1].map((s) =>
      new CylinderGeometry(0.11, 0.11, 0.07, 6)
        .rotateZ(Math.PI / 2)
        .translate(s * (WIDE / 2 + 0.03), -0.72, 0.1),
    ),
  ])!;
  const plate = new PlaneGeometry(PLATE.w, PLATE.h);
  const around = new CurvePath<Vector3>();
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([x, y]) => new Vector3(x, (y * LONG) / 2, 0));
  corners.forEach((corner, i) => around.add(new LineCurve3(corner, corners[(i + 1) % 4])));
  const frame = new TubeGeometry(around as never, 96, 0.03, 6);

  const paints = new Map<string, Material>(),
    maps = new Map<string, CanvasTexture>();
  const paintOf = (color: string) => {
    let found = paints.get(color);
    if (!found) {
      const deep = new Color(color).multiplyScalar(fine ? 0.5 : 0.55);
      found = fine
        ? new MeshPhysicalMaterial({ color: deep, roughness: 0.5, clearcoat: 0.5, clearcoatRoughness: 0.3 })
        : new MeshStandardMaterial({ color: deep, roughness: 0.55 });
      paints.set(color, found);
    }
    return found;
  };
  const mapOf = (frets: Chord['frets'] | null) => {
    const key = frets ? frets.join() : '?';
    let found = maps.get(key);
    if (!found) {
      const canvas = document.createElement('canvas'),
        part = fine ? 1 : 0.5;
      canvas.width = 1024 * part;
      canvas.height = 1060 * part;
      const g = canvas.getContext('2d')!;
      g.scale(part, part);
      drawGrip(g, frets);
      found = new CanvasTexture(canvas);
      found.colorSpace = SRGBColorSpace;
      found.anisotropy = fine ? 16 : 4;
      maps.set(key, found);
    }
    return found;
  };

  /** `w`: how much room there is for it (units). */
  return ({ color, frets }: Chord, w: number, halo: MeshBasicMaterial) => {
    const group = new Group(),
      size = w / WIDE;
    group.scale.setScalar(size);
    for (const [shape, material] of [
      [body, paintOf(color)],
      [base, dark],
      [metal, steel],
    ] as const) {
      const one = new Mesh(shape, material);
      one.castShadow = one.receiveShadow = true;
      group.add(one);
    }
    const face = new Group();
    face.position.set(
      0,
      LOW / 2 - EDGE + 0.066 * Math.cos(TILT),
      (FLAT + FRONT) / 2 + 0.066 * Math.sin(TILT),
    );
    face.rotation.x = TILT - Math.PI / 2;
    const sign = new MeshBasicMaterial({ transparent: true, fog: false, toneMapped: false }),
      wrong = new MeshBasicMaterial({ color: '#ff1f2e' });
    face.add(new Mesh(plate, sign));
    const rim = new Mesh(frame, halo);
    rim.position.z = 0.03;
    face.add(rim);
    group.add(face);
    let lit = 0;
    return {
      group,
      /** So far below its top stands what carries it. */
      deep: HIGH * size,
      /** `known`: the grip may be seen. */
      show(
        state: { on: boolean; loud: number; next: boolean; missed: boolean; known: boolean },
        ease: number,
      ) {
        const map = mapOf(state.known ? frets : null);
        if (sign.map !== map) {
          if (!sign.map) sign.needsUpdate = true;
          sign.map = map;
        }
        lit += ((state.on ? 0.1 + Math.min(1, state.loud) * 0.35 : 0) - lit) * ease;
        sign.color.setScalar(0.72 + lit);
        rim.visible = state.next || state.missed;
        rim.material = state.missed ? wrong : halo;
      },
    };
  };
}
