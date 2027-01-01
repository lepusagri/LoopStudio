/** The guitar that flies, in full detail: lacquer over flamed maple, frets, pickups and two engines. */
import {
  AdditiveBlending,
  BoxGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Shape,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { createShip, ShipLook } from '../earShip';
import { grained, NOISE } from '../rockerHd/surfaces';

type Flat = [number, number][];
const merged = (parts: BufferGeometry[]) =>
  mergeGeometries(parts.map((part) => (part.index ? part.toNonIndexed() : part)))!;

/** A plate lying flat: half of its outline, mirrored at the neck. */
function plate(half: Flat, depth: number, bevel: number, grow = 0, round = 0.5) {
  const all = [
    ...half,
    ...half
      .slice()
      .reverse()
      .map(([x, z]): [number, number] => [x, -z]),
  ];
  const line = new CatmullRomCurve3(
    all.map(([x, z]) => new Vector3(x, z, 0)),
    true,
    'catmullrom',
    round,
  ).getPoints(220);
  return new ExtrudeGeometry(new Shape(line.map(({ x, y }) => new Vector2(x, y))), {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel + grow,
    bevelOffset: -bevel,
    bevelSegments: 8,
  }).rotateX(-Math.PI / 2);
}

const BODY: Flat = [
  [-0.62, 0],
  [-0.72, 0.3],
  [-1.28, 0.86],
  [-1.52, 1.12],
  [-1.24, 1.1],
  [-0.62, 0.78],
  [-0.08, 0.53],
  [0.3, 0.55],
  [0.7, 0.53],
  [0.62, 0.34],
  [0.34, 0.2],
];

export function createShipHd({ paint, light, flame }: ShipLook): ReturnType<typeof createShip> {
  const ship = new Group();
  const add = (geometry: BufferGeometry, material: Material, at = [0, 0, 0]) => {
    const made = new Mesh(geometry, material);
    made.position.set(at[0], at[1], at[2]);
    made.castShadow = made.receiveShadow = !(material instanceof MeshBasicMaterial);
    ship.add(made);
    return made;
  };
  const lacquer = (flamed: boolean) => {
    const made = new MeshPhysicalMaterial({
      metalness: 0.15,
      roughness: 0.3,
      clearcoat: 1,
      clearcoatRoughness: 0.025,
    });
    made.onBeforeCompile = (shader) => {
      paint.forEach((color, i) => (shader.uniforms[`paint${i}`] = { value: new Color(color) }));
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 woodAt;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nwoodAt=position;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec3 woodAt;uniform vec3 paint0,paint1,paint2;${NOISE}`,
        )
        .replace(
          '#include <color_fragment>',
          `float from=length((woodAt.xz-vec2(-.25,0.))*vec2(.78,1.));
          vec3 burst=mix(paint0,paint1,smoothstep(.05,.5,from));burst=mix(burst,paint2,smoothstep(.55,1.15,from));
          float wave=sin(woodAt.x*58.+noise3(woodAt*vec3(3.,1.,9.))*7.+sin(woodAt.z*13.)*1.6)*.5+.5;
          diffuseColor.rgb=burst*${flamed ? '(.62+.6*wave*(.55+.45*noise3(woodAt*vec3(60.,1.,8.))))' : '.55'};`,
        );
    };
    made.customProgramCacheKey = () => `wood|${flamed}`;
    return made;
  };
  const top = lacquer(true),
    back = lacquer(false);
  const steel = grained(
    new MeshStandardMaterial({ color: '#dfe5ee', metalness: 1, roughness: 0.2 }),
    'brushed',
    0.0006,
  );
  const gun = grained(
    new MeshStandardMaterial({ color: '#4b515e', metalness: 1, roughness: 0.38 }),
    'brushed',
    0.0008,
  );
  const black = new MeshPhysicalMaterial({ color: '#0c0d11', roughness: 0.22, clearcoat: 1 });
  const rosewood = grained(new MeshStandardMaterial({ color: '#34180d', roughness: 0.5 }), 'brushed', 0.002);
  const ivory = new MeshPhysicalMaterial({ color: '#f4e7c6', roughness: 0.25, clearcoat: 1 });
  const glow = new MeshBasicMaterial({ color: light });
  glow.color.multiplyScalar(3.2);

  // The body in three layers: the back, a pale binding, and the arched top.
  add(plate(BODY, 0.07, 0.05), back, [0, -0.11, 0]);
  add(plate(BODY, 0.012, 0.008, 0.012), ivory, [0, 0.005, 0]);
  add(plate(BODY, 0.01, 0.05, -0.012), top, [0, 0.02, 0]);
  add(
    plate(
      [
        [-0.42, 0],
        [-0.44, 0.2],
        [-0.12, 0.35],
        [0.25, 0.34],
        [0.37, 0.16],
      ],
      0.008,
      0.007,
    ),
    black,
    [0, 0.083, 0],
  );

  const metal: BufferGeometry[] = [],
    dark: BufferGeometry[] = [],
    hull: BufferGeometry[] = [],
    lamps: BufferGeometry[] = [],
    pale: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    // Strips of light in a steel groove along the wings, and a lamp at the tip.
    const edge = new CatmullRomCurve3(
      [
        [0.02, 0.575],
        [-0.62, 0.845],
        [-1.2, 1.15],
        [-1.53, 1.18],
      ].map(([x, z]) => new Vector3(x, -0.02, z * side)),
    );
    hull.push(new TubeGeometry(edge, 40, 0.034, 10));
    lamps.push(new TubeGeometry(edge, 40, 0.016, 8).translate(0, 0.012, 0.024 * side));
    lamps.push(new SphereGeometry(0.03, 14, 10).translate(-1.55, 0, 1.17 * side));
    // Fins, and plates with rivets over the wings.
    const fin = new Shape([
      new Vector2(0, 0),
      new Vector2(-0.54, 0),
      new Vector2(-0.7, 0.46),
      new Vector2(-0.48, 0.46),
    ]);
    const f = add(
      new ExtrudeGeometry(fin, {
        depth: 0.022,
        bevelEnabled: true,
        bevelSize: 0.014,
        bevelThickness: 0.014,
        bevelSegments: 4,
      }),
      top,
      [-0.8, 0.05, 0.64 * side],
    );
    f.rotation.x = side * 0.35;
    hull.push(
      new RoundedBoxGeometry(0.34, 0.02, 0.13, 2, 0.008)
        .rotateY(side * 0.72)
        .translate(-0.98, 0.083, 0.72 * side),
    );
    for (const [x, z] of [
      [-0.87, 0.57],
      [-1.13, 0.79],
      [-0.83, 0.66],
      [-1.07, 0.87],
    ])
      metal.push(new CylinderGeometry(0.011, 0.011, 0.012, 10).translate(x, 0.096, z * side));
    for (let i = 0; i < 4; i++)
      dark.push(
        new BoxGeometry(0.02, 0.01, 0.09)
          .rotateY(side * 0.72)
          .translate(-0.9 - i * 0.05, 0.095, (0.655 + i * 0.044) * side),
      );

    // Engines: a pod with an intake, rings and a bell.
    const bell = (points: Flat) =>
      new LatheGeometry(
        points.map(([r, x]) => new Vector2(r, x)),
        36,
      )
        .rotateZ(Math.PI / 2)
        .translate(0, -0.15, side * 0.3);
    metal.push(
      bell([
        [0.05, 0.3],
        [0.1, 0.24],
        [0.125, 0.3],
        [0.135, 0.38],
        [0.13, 0.6],
        [0.118, 0.72],
      ]),
    );
    hull.push(
      bell([
        [0.118, 0.72],
        [0.1, 0.78],
        [0.1, 0.84],
        [0.13, 0.98],
        [0.137, 1.02],
        [0.125, 1.02],
        [0.085, 0.86],
        [0.02, 0.84],
      ]),
    );
    for (const x of [-0.42, -0.58])
      dark.push(new TorusGeometry(0.133, 0.011, 8, 32).rotateY(Math.PI / 2).translate(x, -0.15, side * 0.3));
    lamps.push(
      new TorusGeometry(0.137, 0.007, 8, 32).rotateY(Math.PI / 2).translate(-0.5, -0.15, side * 0.3),
      new SphereGeometry(0.075, 18, 12).scale(0.35, 1, 1).translate(-0.87, -0.15, side * 0.3),
    );
  }

  // Neck, frets with pearl between them, and the headstock.
  add(
    new CylinderGeometry(0.085, 0.085, 1.75, 24, 1, false, 0, Math.PI)
      .rotateZ(Math.PI / 2)
      .rotateX(Math.PI)
      .scale(1, 0.8, 1),
    back,
    [1.15, 0.085, 0],
  );
  add(new RoundedBoxGeometry(1.76, 0.032, 0.172, 2, 0.01), rosewood, [1.15, 0.1, 0]);
  const fret = (i: number) => 2.02 - 1.66 * (1 - 2 ** (-i / 12)) * 1.39;
  for (let i = 1; i <= 22; i++) {
    metal.push(new CapsuleGeometry(0.0055, 0.16, 3, 8).rotateX(Math.PI / 2).translate(fret(i), 0.116, 0));
    if ([3, 5, 7, 9, 12, 15, 17, 19, 21].includes(i))
      lamps.push(
        new BoxGeometry((fret(i - 1) - fret(i)) * 0.42, 0.004, 0.06).translate(
          (fret(i - 1) + fret(i)) / 2,
          0.1155,
          0,
        ),
      );
  }
  pale.push(new BoxGeometry(0.02, 0.034, 0.165).translate(2.03, 0.113, 0));
  add(
    plate(
      [
        [2.0, 0.085],
        [2.12, 0.19],
        [2.36, 0.2],
        [2.74, 0.05],
        [2.82, 0],
      ],
      0.03,
      0.02,
      0,
      0.35,
    ),
    top,
    [0, 0.055, 0],
  );
  for (const side of [-1, 1])
    for (let i = 0; i < 3; i++) {
      const x = 2.14 + i * 0.15,
        z = side * (0.255 - i * 0.035);
      metal.push(
        new CapsuleGeometry(0.022, 0.05, 6, 14).rotateX(Math.PI / 2).translate(x, 0.07, z),
        new CylinderGeometry(0.008, 0.008, 0.1, 10).rotateX(Math.PI / 2).translate(x, 0.07, z - side * 0.05),
        new CylinderGeometry(0.014, 0.018, 0.045, 14).translate(x, 0.125, z - side * 0.12),
      );
    }

  // Pickups with their poles, the bridge with saddles, and knobs.
  for (const x of [0.17, -0.15]) {
    hull.push(new RoundedBoxGeometry(0.135, 0.035, 0.32, 3, 0.012).translate(x, 0.105, 0));
    dark.push(new RoundedBoxGeometry(0.1, 0.05, 0.28, 3, 0.012).translate(x, 0.112, 0));
    for (let i = 0; i < 6; i++)
      metal.push(
        new CylinderGeometry(0.012, 0.012, 0.01, 12).translate(x + 0.022, 0.14, -0.1 + i * 0.04),
        new CylinderGeometry(0.008, 0.008, 0.01, 10).translate(x - 0.022, 0.14, -0.1 + i * 0.04),
      );
  }
  metal.push(new RoundedBoxGeometry(0.075, 0.045, 0.34, 3, 0.014).translate(-0.37, 0.115, 0));
  for (let i = 0; i < 6; i++)
    metal.push(new RoundedBoxGeometry(0.05, 0.025, 0.02, 2, 0.006).translate(-0.37, 0.145, -0.1 + i * 0.04));
  for (const [x, z] of [
    [-0.28, 0.26],
    [-0.47, 0.33],
  ]) {
    metal.push(new CylinderGeometry(0.042, 0.048, 0.045, 32).translate(x, 0.12, z));
    dark.push(new CylinderGeometry(0.03, 0.03, 0.006, 24).translate(x, 0.145, z));
  }
  add(merged(metal), steel);
  add(merged(dark), black);
  add(merged(hull), gun);
  add(merged(pale), ivory);
  add(merged(lamps), glow);
  const wire = new MeshStandardMaterial({ color: '#fff', metalness: 1, roughness: 0.25 });
  const strings = Array.from({ length: 6 }, (_, i) => {
    const made = add(
      new CylinderGeometry(0.0032 + (5 - i) * 0.0009, 0.0032 + (5 - i) * 0.0009, 2.42, 7).rotateZ(
        Math.PI / 2,
      ),
      wire,
      [0.84, 0.157, -0.1 + i * 0.04],
    );
    made.scale.z = 1;
    return made;
  });

  // The flames: a hard core with shock diamonds in a soft blue one.
  const fire = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: { color: { value: new Color(flame) }, time: { value: 0 }, power: { value: 1 } },
    vertexShader: `varying vec3 p;varying float e;void main(){p=position;vec4 v=modelViewMatrix*vec4(position,1.);
      e=abs(dot(normalize(normalMatrix*normal),normalize(v.xyz)));gl_Position=projectionMatrix*v;}`,
    fragmentShader: `uniform vec3 color;uniform float time,power;varying vec3 p;varying float e;${NOISE}
      void main(){float v=-p.x/1.5,n=noise3(vec3(p.x*6.+time*22.,p.yz*16.));
      float body=pow(max(0.,1.-v),1.7)*(.6+.6*n);float core=pow(max(0.,1.-v*1.5),2.);
      float shock=pow(.5+.5*cos(v*38.),6.)*smoothstep(.62,.05,v);
      vec3 c=color*body*1.5+mix(color,vec3(1.),.75)*(core*1.5+shock*2.4)*pow(e,2.);
      gl_FragColor=vec4(c*pow(e,1.3)*smoothstep(0.,.03,v+.03)*(.5+power),1.);}`,
  });
  const cone = new LatheGeometry(
    Array.from({ length: 24 }, (_, i) => {
      const k = i / 23;
      return new Vector2(0.088 * (1 - k) ** 0.75 * (1 + 0.5 * Math.sin(k * 4)) + 0.002, k * 1.5);
    }),
    28,
  ).rotateZ(Math.PI / 2);
  const flames = [-1, 1].map((side) => {
    const made = add(cone, fire, [-0.98, -0.15, side * 0.3]);
    made.castShadow = made.receiveShadow = false;
    return made;
  });
  return {
    group: ship,
    update(time, power) {
      fire.uniforms.time.value = time;
      fire.uniforms.power.value = 0.35 + power * 0.9;
      for (const one of flames) one.scale.set(0.4 + power * 0.75, 0.85 + power * 0.25, 0.85 + power * 0.25);
      strings.forEach((one, i) => (one.position.y = 0.157 + Math.sin(time * (60 + i * 9)) * 0.007 * power));
    },
  };
}
