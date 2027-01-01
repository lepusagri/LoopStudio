/** Amplifiers, scaffolds and monsters in full detail; they answer to the same calls as in rockerModels.ts. */
import {
  BoxGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { chance } from '../rockerActor';
import { AMP_DEEP, AMP_HIGH, LEAST_AMP, makeMonster, speakersIn } from '../rockerModels';
import { grained, NOISE } from './surfaces';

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
function painted(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void, color = true) {
  const sheet = document.createElement('canvas');
  sheet.width = w;
  sheet.height = h;
  paint(sheet.getContext('2d')!);
  const texture = new CanvasTexture(sheet);
  if (color) texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 16;
  return texture;
}

// ---- Amplifiers

/** What shines through the cloth: the cones of the speakers with their frames. */
const speakerWidth = (w: number) => Math.min(4096, 512 * speakersIn(w));
const speakers = (w: number) =>
  painted(speakerWidth(w), Math.round((speakerWidth(w) * (AMP_HIGH - 0.54)) / (w - 0.24)), (g) => {
    const { width, height } = g.canvas,
      many = speakersIn(w),
      r = Math.min(height * 0.46, (width / many) * 0.46);
    g.fillStyle = '#8c8c8c';
    g.fillRect(0, 0, width, height);
    for (let i = 0; i < many; i++) {
      const x = (width * (i + 0.5)) / many,
        y = height / 2;
      const cone = g.createRadialGradient(x, y, 0, x, y, r);
      for (const [at, tone] of [
        [0, '#fff'],
        [0.24, '#e8e8e8'],
        [0.27, '#6a6a6a'],
        [0.3, '#9a9a9a'],
        [0.8, '#dedede'],
        [0.84, '#707070'],
        [0.92, '#a8a8a8'],
        [1, '#4c4c4c'],
      ] as const)
        cone.addColorStop(at, tone);
      g.fillStyle = cone;
      g.beginPath();
      g.arc(x, y, r, 0, 7);
      g.fill();
    }
  });
/** The weave of the cloth as a height map, repeated. */
const weave = () => {
  const made = painted(
    64,
    64,
    (g) => {
      for (let y = 0; y < 4; y++)
        for (let x = 0; x < 4; x++) {
          const flat = (x + y) % 2 === 0,
            shade = flat
              ? g.createLinearGradient(0, y * 16, 0, y * 16 + 16)
              : g.createLinearGradient(x * 16, 0, x * 16 + 16, 0);
          shade.addColorStop(0, '#000');
          shade.addColorStop(0.5, '#fff');
          shade.addColorStop(1, '#000');
          g.fillStyle = shade;
          g.fillRect(x * 16, y * 16, 16, 16);
        }
    },
    false,
  );
  made.wrapS = made.wrapT = RepeatWrapping;
  return made;
};

export function ampMakerHd() {
  const tolex = grained(
    new MeshPhysicalMaterial({ color: '#17151a', roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.3 }),
    'tolex',
    0.006,
    1,
  );
  const gold = new MeshStandardMaterial({ color: '#f0c877', metalness: 1, roughness: 0.2 });
  const panel = grained(
    new MeshStandardMaterial({ color: '#d8a548', metalness: 1, roughness: 0.3 }),
    'brushed',
    0.0008,
  );
  const black = new MeshPhysicalMaterial({ color: '#0b0a0c', roughness: 0.28, clearcoat: 0.8 });
  const white = new MeshStandardMaterial({ color: '#f5ead2', roughness: 0.5 });
  const halo = new MeshBasicMaterial({ color: '#fff', transparent: true, opacity: 0.95, side: DoubleSide });
  const cloth = weave();
  const MID = -AMP_HIGH / 2,
    Z = AMP_DEEP / 2;
  const build = (w: number) => {
    const shiny: BufferGeometry[] = [],
      dark: BufferGeometry[] = [],
      pale: BufferGeometry[] = [];
    for (const x of [-1, 1])
      for (const y of [-1, 1])
        for (const z of [-1, 1]) {
          const at = [x * (w / 2 - 0.062), MID + y * (AMP_HIGH / 2 - 0.062), z * (Z - 0.062)] as const;
          shiny.push(moved(new RoundedBoxGeometry(0.155, 0.155, 0.155, 4, 0.06), ...at));
          if (z > 0)
            for (const [a, b] of [
              [0.035, -0.035],
              [-0.035, 0.035],
            ])
              dark.push(
                moved(
                  new CylinderGeometry(0.011, 0.011, 0.01, 10).rotateX(Math.PI / 2),
                  at[0] + a,
                  at[1] + b,
                  Z + 0.016,
                ),
              );
        }
    // A golden line around the cloth, and one around the whole front.
    const line = (a: number, b: number, c: number, d: number, r: number, z: number) => {
      for (const y of [c, d])
        shiny.push(moved(new CylinderGeometry(r, r, b - a, 10).rotateZ(Math.PI / 2), (a + b) / 2, y, z));
      for (const x of [a, b]) shiny.push(moved(new CylinderGeometry(r, r, d - c, 10), x, (c + d) / 2, z));
      for (const x of [a, b])
        for (const y of [c, d]) shiny.push(moved(new SphereGeometry(r, 10, 8), x, y, z));
    };
    line(
      -w / 2 + 0.11,
      w / 2 - 0.11,
      MID - 0.14 - (AMP_HIGH - 0.52) / 2,
      MID - 0.14 + (AMP_HIGH - 0.52) / 2,
      0.014,
      Z + 0.006,
    );
    const knobs = Math.min(7, Math.floor((w - 0.75) / 0.155));
    for (let i = 0; i < knobs; i++) {
      const x = -w / 2 + 0.3 + i * 0.155,
        turn = -2.2 + chance(i * 3.3 + w) * 4.4;
      dark.push(
        moved(new CylinderGeometry(0.036, 0.046, 0.05, 24).rotateX(Math.PI / 2), x, -0.245, Z + 0.04),
      );
      shiny.push(
        moved(new CylinderGeometry(0.029, 0.029, 0.006, 24).rotateX(Math.PI / 2), x, -0.245, Z + 0.067),
      );
      pale.push(
        moved(new BoxGeometry(0.007, 0.03, 0.004).translate(0, 0.016, 0).rotateZ(turn), x, -0.245, Z + 0.071),
      );
      for (let k = 0; k < 9; k++) {
        const a = -2.4 + (k / 8) * 4.8;
        dark.push(
          moved(
            new BoxGeometry(0.004, 0.011, 0.002).translate(0, 0.061, 0).rotateZ(a),
            x,
            -0.245,
            Z + 0.0165,
          ),
        );
      }
    }
    shiny.push(
      moved(
        new CylinderGeometry(0.006, 0.01, 0.05, 8).rotateX(Math.PI / 2 - 0.4),
        w / 2 - 0.2,
        -0.245,
        Z + 0.035,
      ),
    );
    shiny.push(
      moved(
        new CylinderGeometry(0.052, 0.052, 0.02, 20).rotateX(Math.PI / 2),
        w / 2 - 0.31,
        -0.245,
        Z + 0.018,
      ),
    );
    // The handle lies on the back edge of the top, feet below.
    const half = Math.min(0.36, w * 0.28),
      grip = new CatmullRomCurve3(
        [
          [-half, 0.005],
          [-half * 0.8, 0.05],
          [0, 0.07],
          [half * 0.8, 0.05],
          [half, 0.005],
        ].map(([x, y]) => new Vector3(x, y, -Z + 0.3)),
      );
    dark.push(new TubeGeometry(grip, 24, 0.024, 10));
    for (const side of [-1, 1]) {
      shiny.push(moved(new RoundedBoxGeometry(0.1, 0.03, 0.075, 2, 0.01), side * half, 0.012, -Z + 0.3));
      for (const z of [-1, 1])
        dark.push(
          moved(
            new CylinderGeometry(0.05, 0.06, 0.05, 16),
            side * (w / 2 - 0.2),
            -AMP_HIGH - 0.02,
            z * (Z - 0.2),
          ),
        );
    }
    const rim = new Shape();
    const a = w / 2 + 0.05,
      b = AMP_HIGH / 2 + 0.05;
    rim.moveTo(-a, -b).lineTo(a, -b).lineTo(a, b).lineTo(-a, b).lineTo(-a, -b);
    const hole = new Shape();
    hole
      .moveTo(-a + 0.06, -b + 0.06)
      .lineTo(-a + 0.06, b - 0.06)
      .lineTo(a - 0.06, b - 0.06)
      .lineTo(a - 0.06, -b + 0.06);
    rim.holes.push(hole);
    return {
      box: moved(new RoundedBoxGeometry(w, AMP_HIGH, AMP_DEEP, 6, 0.06), 0, MID, 0),
      shiny: merged(shiny),
      dark: merged(dark),
      pale: merged(pale),
      panel: moved(new RoundedBoxGeometry(w - 0.24, 0.19, 0.03, 2, 0.01), 0, -0.245, Z),
      front: moved(new PlaneGeometry(w - 0.22, AMP_HIGH - 0.52), 0, MID - 0.14, Z + 0.004),
      rim: moved(new ShapeGeometry(rim), 0, MID, Z + 0.03),
      speakers: speakers(w),
    };
  };
  const known = new Map<string, ReturnType<typeof build>>();
  const words = new Map<string, MeshBasicMaterial>();
  const word = (text: string) => {
    let found = words.get(text);
    if (!found) {
      const map = painted(384, 256, (g) => {
        g.font = "700 188px 'Space Grotesk', sans-serif";
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.lineJoin = 'round';
        g.lineWidth = 34;
        g.strokeStyle = '#0c0a0e';
        g.strokeText(text, 192, 136);
        g.fillStyle = '#fff';
        g.fillText(text, 192, 136);
      });
      words.set(text, (found = new MeshBasicMaterial({ map, transparent: true, depthWrite: false })));
      found.color.setScalar(1.25);
    }
    return found;
  };
  const label = new PlaneGeometry(0.93, 0.62),
    light = new SphereGeometry(0.04, 18, 12);
  return (wide: number) => {
    const w = Math.max(LEAST_AMP, wide),
      amp = new Group(),
      key = w.toFixed(2);
    let own = known.get(key);
    if (!own) known.set(key, (own = build(w)));
    amp.scale.x = wide / w;
    const bump = cloth.clone();
    bump.repeat.set(w * 20, 13);
    const front = new MeshStandardMaterial({
      map: own.speakers,
      emissiveMap: own.speakers,
      bumpMap: bump,
      bumpScale: 1.4,
      color: '#4b4248',
      emissive: '#000',
      roughness: 0.75,
    });
    mesh(own.box, tolex, amp);
    mesh(own.shiny, gold, amp);
    mesh(own.dark, black, amp);
    mesh(own.pale, white, amp);
    mesh(own.panel, panel, amp);
    mesh(own.front, front, amp);
    const jewel = new MeshBasicMaterial({ color: '#5a1a1a' });
    mesh(light, jewel, amp, [w / 2 - 0.31, -0.245, Z + 0.035]).castShadow = false;
    const rim = mesh(own.rim, halo, amp);
    const text = mesh(label, word('?'), amp, [0, -AMP_HIGH / 2 - 0.14, Z + 0.04]);
    rim.castShadow = text.castShadow = false;
    // The name stands where the note begins.
    text.position.x = Math.min(0, 0.62 - w / 2);
    text.scale.setScalar(Math.min(1, w / 0.95));
    const goal = new Color();
    return {
      group: amp,
      halo,
      show(name: string | null, color: string | null, loud: number, next: boolean, ease: number) {
        text.visible = name !== null;
        if (name !== null) text.material = word(name);
        rim.visible = next;
        front.emissive.lerp(
          color ? goal.set(color).multiplyScalar(0.95 + loud * 1.3) : goal.set('#000'),
          ease,
        );
        jewel.color.set(color ? '#ff3b2f' : '#4a1717').multiplyScalar(color ? 5 : 1);
      },
    };
  };
}

// ---- Scaffolds

/** A tower of trusses with clamps, cables, lamps and two tubes of light. */
export function towerMaker() {
  const steel = grained(
    new MeshStandardMaterial({ color: '#aab0c2', metalness: 1, roughness: 0.3 }),
    'brushed',
    0.001,
  );
  const dark = new MeshStandardMaterial({ color: '#1a181f', roughness: 0.5, metalness: 0.6 });
  const plate = grained(
    new MeshPhysicalMaterial({ color: '#2a2731', roughness: 0.55, metalness: 0.3 }),
    'tolex',
    0.004,
    1,
  );
  const neon = [new MeshBasicMaterial(), new MeshBasicMaterial()];
  const lamp = new MeshBasicMaterial();
  const UP = new Vector3(0, 1, 0);
  const build = (w: number) => {
    const pipes: BufferGeometry[] = [],
      clamps: BufferGeometry[] = [],
      lamps: BufferGeometry[] = [];
    const r = Math.min(0.62, w / 2 - 0.12),
      across = w / 2 - 0.14;
    const rod = (a: number[], b: number[], thick: number, sides = 10) => {
      const from = new Vector3(...a),
        way = new Vector3(...b).sub(from);
      const one = new CylinderGeometry(thick, thick, way.length(), sides, 1, true);
      one.applyQuaternion(new Quaternion().setFromUnitVectors(UP, way.clone().normalize()));
      from.addScaledVector(way, 0.5);
      pipes.push(one.translate(from.x, from.y, from.z));
    };
    for (const x of [-across, across]) for (const z of [-r, r]) rod([x, 0, z], [x, -11, z], 0.05, 14);
    for (let y = -0.1, i = 0; y > -10.5; y -= 1.1, i++) {
      for (const z of [-r, r]) {
        rod([-across, y, z], [across, y, z], 0.03);
        rod([i % 2 ? across : -across, y, z], [i % 2 ? -across : across, y - 1.1, z], 0.022);
      }
      for (const x of [-across, across]) {
        rod([x, y, -r], [x, y, r], 0.03);
        rod([x, y, i % 2 ? r : -r], [x, y - 1.1, i % 2 ? -r : r], 0.022);
        for (const z of [-r, r]) clamps.push(moved(new CylinderGeometry(0.072, 0.072, 0.1, 12), x, y, z));
      }
      // A flood light on every other level.
      if (i % 2 === 1) {
        const x = i % 4 === 1 ? -across * 0.35 : across * 0.35;
        clamps.push(
          moved(
            new CylinderGeometry(0.11, 0.075, 0.2, 16).rotateX(Math.PI / 2 - 0.12),
            x,
            y - 0.16,
            r + 0.06,
          ),
        );
        lamps.push(
          moved(
            new CylinderGeometry(0.094, 0.094, 0.012, 16).rotateX(Math.PI / 2 - 0.12),
            x,
            y - 0.174,
            r + 0.162,
          ),
        );
      }
    }
    for (const [z, sag] of [
      [r + 0.03, 0.5],
      [r + 0.05, 0.85],
    ])
      clamps.push(
        new TubeGeometry(
          new CatmullRomCurve3([
            new Vector3(-across, -0.2, z),
            new Vector3(-across * 0.3, -0.2 - sag, z + 0.03),
            new Vector3(across * 0.6, -0.2 - sag * 0.7, z + 0.02),
            new Vector3(across, -0.35, z),
            new Vector3(across + 0.05, -3, z),
            new Vector3(across + 0.02, -10, z),
          ]),
          50,
          0.014,
          6,
        ),
      );
    const tube = new CylinderGeometry(0.024, 0.024, 9, 10);
    return {
      pipes: merged(pipes),
      clamps: merged(clamps),
      lamps: merged(lamps),
      base: new RoundedBoxGeometry(w * 0.98, 0.12, 1.5, 2, 0.02).translate(0, -0.06, 0),
      tubes: merged([
        moved(tube.clone(), -across, -4.9, r + 0.09),
        moved(tube.clone(), across, -4.9, r + 0.09),
      ]),
    };
  };
  const known = new Map<string, ReturnType<typeof build>>();
  return {
    pillar(w: number, seed: number) {
      const key = w.toFixed(2);
      let own = known.get(key);
      if (!own) known.set(key, (own = build(w)));
      const made = new Group();
      mesh(own.pipes, steel, made);
      mesh(own.clamps, dark, made);
      mesh(own.base, plate, made);
      for (const [shape, material] of [
        [own.tubes, neon[seed % 2]],
        [own.lamps, lamp],
      ] as const)
        mesh(shape, material, made).castShadow = false;
      return made;
    },
    update(beat: number) {
      neon[0].color.set('#ff2fa0').multiplyScalar(2.2 + beat * 3);
      neon[1].color.set('#31c8ff').multiplyScalar(2 + beat * 3);
      lamp.color.set('#ffd9a8').multiplyScalar(2.2 + beat * 4);
    },
  };
}

// ---- Monsters with fur

const SHELLS = 30;
function furMaterial(color: Color) {
  const time = { value: 0 };
  const fur = new MeshStandardMaterial({ roughness: 0.75 });
  fur.color = color;
  fur.onBeforeCompile = (shader) => {
    shader.uniforms.time = time;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float shell;uniform float time;varying float layer;varying vec3 root;varying float bald;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        layer=shell;root=normalize(position);
        bald=smoothstep(.52,.74,root.z)*smoothstep(-.62,-.4,root.y)*smoothstep(.72,.5,root.y);
        float far=layer*mix(.27,.03,bald);
        transformed+=root*far;
        transformed+=vec3(sin(time*2.3+root.y*3.)*.02,-.13,cos(time*1.9+root.x*3.)*.015)*layer*layer*(1.-bald);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying float layer;varying vec3 root;varying float bald;${NOISE}`,
      )
      .replace(
        '#include <color_fragment>',
        `vec3 p=normalize(root);
        vec3 bent=p+(vec3(noise3(p*7.),noise3(p*7.+9.),noise3(p*7.+21.))-.5)*.16*layer;
        vec3 cell=bent*30.;vec3 id=floor(cell);float tall=.45+.55*hash1(id)*(.6+.8*noise3(p*5.));
        float thin=length(fract(cell)-.5);
        if(layer>0.02&&(layer>tall||thin>.62*(1.-layer/tall*.85)))discard;
        float tone=noise3(p*4.+2.);
        diffuseColor.rgb*=mix(.12,1.35,pow(layer,.8))*(.75+.5*hash1(id+5.));
        diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.55,.8,1.9)+vec3(.0,.02,.07)*layer,smoothstep(.45,.65,tone)*.7);
        // Stripes on the back.
        diffuseColor.rgb*=1.-.55*smoothstep(.35,.6,sin(p.y*17.+noise3(p*6.)*4.))*(1.-bald);`,
      );
  };
  return { fur, time };
}
export function makeMonsterHd(color: string, seed: number) {
  const made = makeMonster(color, seed);
  const body = made.group.children[0],
    [skin, coat] = body.children as Mesh[];
  coat.visible = false;
  const { fur, time } = furMaterial((skin.material as MeshStandardMaterial).color);
  const ball = new SphereGeometry(0.4, 56, 40);
  const shells = new InstancedMesh(ball, fur, SHELLS);
  const layers = new Float32Array(SHELLS);
  for (let i = 0; i < SHELLS; i++) {
    layers[i] = i / (SHELLS - 1);
    shells.setMatrixAt(i, new Matrix4());
  }
  ball.setAttribute('shell', new InstancedBufferAttribute(layers, 1));
  shells.receiveShadow = true;
  shells.frustumCulled = false;
  body.add(shells);
  return {
    group: made.group,
    update(...now: Parameters<typeof made.update>) {
      time.value = now[0];
      made.update(...now);
    },
  };
}
