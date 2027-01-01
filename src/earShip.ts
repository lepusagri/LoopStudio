/** The ship that flies through the solo: an electric guitar. Its neck is the nose (+x), its body has wings. */
import * as T from 'three';

type Flat = [number, number][];

function outline(points: Flat, round = 0.5) {
  // A soft line through the points, mirrored at the neck.
  const all: Flat = [
    ...points,
    ...points
      .slice()
      .reverse()
      .map(([x, z]): [number, number] => [x, -z]),
  ];
  const curve = new T.CatmullRomCurve3(
    all.map(([x, z]) => new T.Vector3(x, z, 0)),
    true,
    'catmullrom',
    round,
  );
  return new T.Shape(curve.getPoints(160).map((p) => new T.Vector2(p.x, p.y)));
}
const plate = (shape: T.Shape, depth: number, bevel: number) => {
  const g = new T.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 5,
    curveSegments: 24,
  });
  g.rotateX(-Math.PI / 2);
  return g;
};
/** Sunburst: bright in the middle, dark at the edge. */
function sunburst(a: string, b: string, c: string) {
  const s = document.createElement('canvas');
  s.width = s.height = 512;
  const g = s.getContext('2d')!,
    l = g.createRadialGradient(256, 256, 20, 256, 256, 256);
  l.addColorStop(0, a);
  l.addColorStop(0.5, b);
  l.addColorStop(1, c);
  g.fillStyle = l;
  g.fillRect(0, 0, 512, 512);
  const t = new T.CanvasTexture(s);
  t.colorSpace = T.SRGBColorSpace;
  // The body measures about 2.7 by 2.4.
  t.repeat.set(1 / 2.7, 1 / 2.4);
  t.offset.set(0.62, 0.5);
  return t;
}
export type ShipLook = { paint: [string, string, string]; light: string; flame: string };

export function createShip({ paint, light, flame }: ShipLook) {
  const ship = new T.Group();
  const lacquer = new T.MeshPhysicalMaterial({
    map: sunburst(...paint),
    metalness: 0.35,
    roughness: 0.28,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  });
  const dark = new T.MeshStandardMaterial({ color: '#15171d', metalness: 0.6, roughness: 0.4 });
  const chrome = new T.MeshStandardMaterial({ color: '#dfe6ee', metalness: 1, roughness: 0.18 });
  const glow = new T.MeshBasicMaterial({ color: light });
  const add = (geometry: T.BufferGeometry, material: T.Material, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geometry, material);
    m.position.set(x, y, z);
    ship.add(m);
    return m;
  };
  // The body: two horns in front, swept wings behind.
  const body: Flat = [
    [-0.62, 0.0],
    [-0.72, 0.3],
    [-1.28, 0.86],
    [-1.5, 1.08],
    [-1.22, 1.06],
    [-0.62, 0.74],
    [-0.08, 0.5],
    [0.3, 0.52],
    [0.66, 0.5],
    [0.6, 0.33],
    [0.34, 0.2],
  ];
  add(plate(outline(body), 0.1, 0.06), lacquer, 0, -0.08, 0);
  const guard: Flat = [
    [-0.4, 0.0],
    [-0.42, 0.2],
    [-0.1, 0.34],
    [0.25, 0.33],
    [0.36, 0.16],
  ];
  add(plate(outline(guard), 0.012, 0.012), dark, 0, 0.085, 0);
  // The edges of the wings glow.
  for (const side of [-1, 1]) {
    const edge = new T.CatmullRomCurve3(
      [
        [-0.05, 0.56],
        [-0.62, 0.81],
        [-1.2, 1.12],
        [-1.52, 1.16],
      ].map(([x, z]) => new T.Vector3(x, -0.01, z * side)),
    );
    add(new T.TubeGeometry(edge, 30, 0.018, 8), glow);
    const fin = new T.Shape([
      new T.Vector2(0, 0),
      new T.Vector2(-0.5, 0),
      new T.Vector2(-0.62, 0.42),
      new T.Vector2(-0.42, 0.42),
    ]);
    const f = add(
      new T.ExtrudeGeometry(fin, {
        depth: 0.03,
        bevelEnabled: true,
        bevelSize: 0.012,
        bevelThickness: 0.012,
      }),
      lacquer,
      -0.84,
      0.03,
      0.66 * side,
    );
    f.rotation.x = side * 0.35;
  }
  // Neck, frets and headstock.
  add(
    new T.BoxGeometry(1.75, 0.07, 0.17),
    new T.MeshStandardMaterial({ color: '#3b2114', roughness: 0.6 }),
    1.15,
    0.07,
    0,
  );
  for (let i = 0; i < 12; i++)
    add(new T.BoxGeometry(0.014, 0.02, 0.17), chrome, 0.42 + 1.6 * (1 - 0.9 ** i) * 1.28, 0.108, 0);
  for (const i of [2, 4, 6, 8])
    add(new T.CylinderGeometry(0.022, 0.022, 0.01, 14), glow, 2.0 - i * 0.17, 0.11, 0);
  const head: Flat = [
    [1.98, 0.09],
    [2.12, 0.19],
    [2.36, 0.2],
    [2.72, 0.05],
    [2.78, 0.0],
  ];
  add(plate(outline(head, 0.35), 0.05, 0.03), lacquer, 0, 0.03, 0);
  for (const side of [-1, 1])
    for (let i = 0; i < 3; i++) {
      const peg = add(
        new T.CapsuleGeometry(0.026, 0.07, 4, 10),
        chrome,
        2.14 + i * 0.14,
        0.07,
        side * (0.27 - i * 0.03),
      );
      peg.rotation.x = Math.PI / 2;
    }
  // Pickups, bridge, strings and knobs.
  for (const x of [0.16, -0.16]) {
    add(new T.BoxGeometry(0.11, 0.05, 0.3), chrome, x, 0.125, 0);
    for (let i = 0; i < 6; i++)
      add(new T.CylinderGeometry(0.014, 0.014, 0.02, 10), glow, x, 0.155, -0.1 + i * 0.04);
  }
  add(new T.BoxGeometry(0.07, 0.07, 0.3), chrome, -0.36, 0.13, 0);
  const strings: T.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const s = add(
      new T.CylinderGeometry(0.005 + (5 - i) * 0.0009, 0.005, 2.5, 6),
      new T.MeshBasicMaterial({ color: '#ffffff' }),
      0.88,
      0.16,
      -0.065 + i * 0.026,
    );
    s.rotation.z = Math.PI / 2;
    strings.push(s);
  }
  for (const [x, z] of [
    [-0.3, 0.26],
    [-0.52, 0.36],
  ])
    add(new T.CylinderGeometry(0.05, 0.06, 0.06, 20), chrome, x, 0.13, z);
  // Two engines under the body.
  const flames: T.Mesh[] = [];
  const fire = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    side: T.DoubleSide,
    uniforms: { color: { value: new T.Color(flame) }, time: { value: 0 }, power: { value: 1 } },
    vertexShader:
      'varying float v;varying float e;void main(){v=uv.y;vec3 n=normalize(normalMatrix*normal);e=abs(n.z);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:
      'uniform vec3 color;uniform float time,power;varying float v;varying float e;void main(){float f=pow(1.-v,1.6)*(.75+.25*sin(v*40.+time*30.));gl_FragColor=vec4(mix(color,vec3(1.),pow(1.-v,5.))*1.1,f*e*power);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
  });
  for (const side of [-1, 1]) {
    const pod = add(new T.CapsuleGeometry(0.11, 0.55, 8, 20), chrome, -0.62, -0.13, side * 0.3);
    pod.rotation.z = Math.PI / 2;
    const ring = add(new T.TorusGeometry(0.1, 0.03, 10, 24), dark, -0.98, -0.13, side * 0.3);
    ring.rotation.y = Math.PI / 2;
    add(new T.SphereGeometry(0.085, 16, 12), glow, -0.97, -0.13, side * 0.3);
    const cone = new T.CylinderGeometry(0.02, 0.1, 1.3, 20, 1, true);
    cone.rotateZ(Math.PI / 2);
    cone.translate(-0.65, 0, 0);
    const f = add(cone, fire, -0.98, -0.13, side * 0.3);
    flames.push(f);
  }
  return {
    group: ship,
    /** `power` 0…1: how loud one plays. */
    update(time: number, power: number) {
      fire.uniforms.time.value = time;
      for (const f of flames) f.scale.set(0.35 + power * 0.7, 0.7 + power * 0.2, 0.7 + power * 0.2);
      strings.forEach((s, i) => {
        s.position.y = 0.16 + Math.sin(time * (60 + i * 9)) * 0.008 * power;
      });
    },
  };
}
