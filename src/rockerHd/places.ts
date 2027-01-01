/** The three worlds of the jump game for computers with a graphics card. */
import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  type Object3D,
  type PerspectiveCamera,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { chance } from '../rockerActor';
import { makeWorld, type World, type WorldName } from '../rockerWorlds';
import { GROUND, makeFestival, surroundings } from './festival';
import { NOISE } from './surfaces';
import { towerMaker } from './things';

export type Place = Omit<World, 'pillar' | 'update'> & {
  /** Everything out of focus; what flies through the picture stays sharp. */
  group: Group;
  /** Wet ground with a mirror in it. */
  ground: Mesh | null;
  /** The haze gets thicker towards this height. */
  floor: number;
  /** What shiny things mirror. */
  around: Scene;
  /** The light that follows him and two from behind: color, strength, and how much the haze shows of it. */
  spots: [string, number, number][];
  /** Color of the streaks beside bright lights. */
  flare: [number, number, number];
  /** Color of the smoke where he lands. */
  smoke: string;
  /** Screens that show him; what is behind him there. */
  screens: string | null;
  pillar(w: number, seed: number): Object3D;
  /** `high`: how many pixels a unit takes at the distance of one unit. */
  update(time: number, passed: number, camera: PerspectiveCamera, beat: number, high: number): void;
  /** Fire for `strong` of 0 to 1. */
  jet(strong: number): void;
  /** From 0 to 1: how much of the crowd comes. */
  gather(part: number): void;
  /** Fireworks. */
  salute(time: number): void;
};

/** A sky from above over the horizon to below, with lights in it: color, strength, size, place. */
function sphere(
  colors: [string, string, string],
  lights: [string, number, [number, number], [number, number, number]][],
) {
  const scene = new Scene();
  scene.add(
    new Mesh(
      new SphereGeometry(60, 24, 16),
      new ShaderMaterial({
        side: BackSide,
        vertexShader:
          'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: `varying vec3 d;void main(){float h=normalize(d).y;vec3 c=mix(${colors[1]},${colors[0]},smoothstep(0.,.65,h));
          gl_FragColor=vec4(mix(c,${colors[2]},smoothstep(.02,-.25,h)),1.);}`,
      }),
    ),
  );
  for (const [color, power, [w, h], at] of lights) {
    const made = new Mesh(new BoxGeometry(w, h, 0.2), new MeshBasicMaterial({ color }));
    made.material.color.multiplyScalar(power);
    made.position.set(...at);
    made.lookAt(0, 0, 0);
    scene.add(made);
  }
  return scene;
}

/**
 * Stone that is worked out in the shader: its color, height and glow at a place `p` of the world, or of
 * the thing itself (`own`).
 */
export function stony(
  options: ConstructorParameters<typeof MeshStandardMaterial>[0],
  name: string,
  {
    color,
    high,
    deep,
    glow = 'vec3(0.)',
    own = false,
  }: { color: string; high: string; deep: number; glow?: string; own?: boolean },
) {
  const material = new MeshStandardMaterial(options);
  const beat = { value: 0 };
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.beat = beat;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 stoneAt;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\nstoneAt=${own ? 'position' : '(modelMatrix*vec4(position,1.)).xyz'};`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 stoneAt;uniform float beat;${NOISE}
        float stoneHigh(vec3 p){return ${high};}
        vec3 stoneColor(vec3 p){${color}}`,
      )
      .replace(
        '#include <color_fragment>',
        'float stoneNow=stoneHigh(stoneAt);diffuseColor.rgb=stoneColor(stoneAt)*(.62+.5*stoneNow);',
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {const float e=.012;vec3 g=vec3(stoneHigh(stoneAt+vec3(e,0,0)),stoneHigh(stoneAt+vec3(0,e,0)),stoneHigh(stoneAt+vec3(0,0,e)))-stoneNow;
        g=(viewMatrix*vec4(g/e,0.)).xyz;g-=normal*dot(g,normal);normal=normalize(normal-g*${deep.toFixed(4)});}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {vec3 p=stoneAt;totalEmissiveRadiance+=${glow};}`,
      );
  };
  material.customProgramCacheKey = () => `stone|${name}`;
  return { material, beat };
}

/** Smooth noise of one number. */
const soft = (x: number, seed: number) => {
  const i = Math.floor(x),
    f = x - i,
    k = f * f * (3 - 2 * f);
  return chance(i * 1.7 + seed) * (1 - k) + chance((i + 1) * 1.7 + seed) * k;
};

/** A needle of sandstone: hard layers stand out, soft ones are worn away. */
function needle(w: number, seed: number) {
  const HIGH = 13,
    ROUND = 56,
    ROWS = 150,
    r = w / 2;
  const made = new CylinderGeometry(1, 1, HIGH, ROUND, ROWS),
    at = made.getAttribute('position') as BufferAttribute;
  // The layers, from the top down: where one ends and how far it stands out.
  const layers: [number, number][] = [];
  for (let y = 0.34, i = 0; y < HIGH + 1; i++) {
    layers.push([y, i === 0 ? 0.05 : (chance(i * 2.3 + seed) - 0.5) * 0.17]);
    y += 0.3 + chance(i + seed * 1.3) * 0.75;
  }
  for (let i = 0; i < at.count; i++) {
    const down = HIGH / 2 - at.getY(i),
      flat = Math.hypot(at.getX(i), at.getZ(i)),
      turn = Math.atan2(at.getZ(i), at.getX(i));
    if (flat < 0.01) {
      at.setY(i, -down);
      continue;
    }
    // Once around it ends where it began.
    const a = ((turn + Math.PI) / (Math.PI * 2)) * 8;
    const wave = (many: number, more: number) => {
      const x = (a / 8) * many,
        last = x > many - 1 ? x - (many - 1) : 0,
        k = last * last * (3 - 2 * last);
      return soft(x, more) * (1 - k) + chance(more) * k;
    };
    const wavy = down + (wave(7, seed) - 0.5) * 0.16;
    const k = Math.max(
        0,
        layers.findIndex(([end]) => wavy < end),
      ),
      [end, out] = layers[k],
      begin = k ? layers[k - 1][0] : 0,
      gap = Math.min(1, Math.min(wavy - begin + (k ? 0 : 1), end - wavy) / 0.07);
    const waist =
      down < 0.35 ? 1 : 0.8 - 0.2 * Math.min(1, (down - 0.35) / 1.2) + Math.max(0, down - 2) * 0.045;
    const crack = Math.max(0, 0.16 - Math.abs(wave(11, seed + 4) - 0.5)) * 1.1;
    const far =
      r * (waist + 0.02) +
      (down < 0.35 ? 0 : out + (wave(6, seed + k * 3.1) - 0.5) * 0.2 - crack * 0.5) +
      (wave(23, seed + 9 + Math.floor(down * 3)) - 0.5) * 0.035 -
      (1 - gap) * (k ? 0.06 : 0.03);
    at.setXYZ(i, Math.cos(turn) * far, -down, Math.sin(turn) * far * Math.min(1, 0.85 / r));
  }
  made.computeVertexNormals();
  return made;
}

/** Columns of basalt close together, with six sides and worn edges. */
function basalt(w: number, seed: number) {
  const R = 0.33,
    across = Math.max(2, Math.round(w / (R * 1.72))),
    parts = [];
  for (const [row, z] of [0.42, -0.12, -0.6].entries())
    for (let i = 0; i < across; i++) {
      const x =
          -w / 2 + R + (i * (w - 2 * R)) / (across - 1) + (row === 1 ? R * 0.45 : 0) - (row === 0 ? 0.03 : 0),
        top = row === 1 ? 0 : -chance(i * 3.1 + row + seed) * (row ? 0.9 : 0.55),
        r = R * (0.94 + chance(i + row * 7 + seed) * 0.12);
      // The edge at the top is broken off a little, and there are joints across.
      const one = new CylinderGeometry(r, r, 12, 6, 42),
        at = one.getAttribute('position') as BufferAttribute;
      for (let k = 0; k < at.count; k++) {
        const down = 6 - at.getY(k),
          joint = Math.abs(((down * (0.9 + chance(i + seed) * 0.5) + chance(i * 5 + row)) % 1) - 0.5) < 0.09;
        const narrow = down < 0.01 ? 0.9 : joint ? 0.965 : 1;
        at.setX(k, at.getX(k) * narrow);
        at.setZ(k, at.getZ(k) * narrow);
      }
      parts.push(one.translate(x, top - 6, z));
    }
  const made = mergeGeometries(parts)!;
  made.computeVertexNormals();
  return made;
}

const nothing = { jet() {}, gather() {}, salute() {}, screens: null, ground: null };

/** Something that flies through the picture as points: their size depends on the size of the picture. */
function sized(group: Group) {
  const found: ShaderMaterial[] = [];
  group.traverse((one) => {
    if (one instanceof Points && one.material instanceof ShaderMaterial && one.material.uniforms.size)
      found.push(one.material);
  });
  return (high: number) => {
    for (const { uniforms } of found) uniforms.size.value = high;
  };
}

function canyon(): Place {
  const world = makeWorld('canyon'),
    size = sized(world.group);
  const { material } = stony({ roughness: 0.92 }, 'sand', {
    // The same layers as in the rocks far away.
    color: `float l=p.y*1.5+noise3(p*vec3(.3,.5,.3))*1.5;float k=floor(l),f=fract(l);
      float a=hash1(vec3(k,3.,1.)),b=hash1(vec3(k+1.,3.,1.));float band=mix(a,b,smoothstep(.82,1.,f));
      vec3 c=mix(vec3(.2,.032,.018),vec3(.78,.24,.07),band);c=mix(c,vec3(.95,.5,.2),step(.86,band)*.7);
      float thin=noise3(p*vec3(.8,16.,.8));return c*(.78+.34*thin)*(.85+.3*noise3(p*3.));`,
    high: 'noise3(p*vec3(3.,22.,3.))*.45+fbm3(p*9.)*.75',
    deep: 0.045,
  });
  return {
    ...nothing,
    ...world,
    floor: -9,
    bloom: [0.26, 0.5, 1],
    around: sphere(
      ['vec3(.05,.09,.25)', 'vec3(1.1,.42,.16)', 'vec3(.3,.1,.05)'],
      [
        ['#ffd9a0', 26, [7, 5], [-16, 12, 17]],
        ['#ffb060', 18, [26, 2.4], [0, 3, -28]],
        ['#8fb4ff', 2.5, [14, 5], [12, 22, 6]],
      ],
    ),
    spots: [
      ['#ffe2bd', 1500, 0.1],
      ['#ff8a3c', 620, 0.7],
      ['#ffb766', 520, 0.55],
    ],
    exposure: 0.92,
    flare: [0.12, 0.05, 0.015],
    smoke: '#e0a070',
    pillar(w, seed) {
      const made = new Mesh(needle(w, seed * 1.37 + 2), material);
      made.castShadow = made.receiveShadow = true;
      return made;
    },
    update(time, _passed, camera, beat, high) {
      size(high);
      world.update(time, camera, beat);
    },
  };
}

function lava(): Place {
  const world = makeWorld('lava'),
    size = sized(world.group);
  const { material, beat: pulse } = stony({ roughness: 0.55 }, 'basalt', {
    color: `float n=fbm3(p*2.3);vec3 c=mix(vec3(.022,.02,.026),vec3(.075,.062,.07),n);
      return mix(c,vec3(.14,.03,.012),smoothstep(-3.4,-6.5,p.y)*n);`,
    high: 'fbm3(p*7.)*.7+noise3(p*31.)*.3',
    deep: 0.04,
    glow: `vec3(1.,.13,.012)*(smoothstep(.03,.0,abs(fbm3(p*vec3(1.5,.75,1.5)+4.)-.47))*(1.3+noise3(p*5.)*2.4)*(.75+beat*1.2)
      *smoothstep(.45,.62,noise3(p*.7+2.)+.12))`,
  });
  return {
    ...nothing,
    ...world,
    floor: -6.2,
    sun: ['#ffe0c8', 2.9, [-5, 9, 10]],
    rim: ['#ff5418', 2.6, [5, -3, -7]],
    sky: ['#7a5a6e', '#ff4d14', 0.75],
    bloom: [0.4, 0.55, 1],
    around: sphere(
      ['vec3(.02,.01,.025)', 'vec3(.5,.07,.02)', 'vec3(1.5,.2,.02)'],
      [
        ['#ffd2b0', 15, [7, 4], [-12, 15, 17]],
        ['#ff6a1e', 16, [30, 2.5], [0, -3, -26]],
        ['#ff4a12', 9, [2, 13], [25, 2, 4]],
      ],
    ),
    spots: [
      ['#ffe0c8', 2700, 0.35],
      ['#ff4a14', 620, 2.3],
      ['#ff8a2e', 480, 1.9],
    ],
    flare: [0.26, 0.09, 0.03],
    smoke: '#8a5a50',
    pillar(w, seed) {
      const made = new Mesh(basalt(w, seed), material);
      made.castShadow = made.receiveShadow = true;
      return made;
    },
    update(time, _passed, camera, beat, high) {
      size(high);
      pulse.value = beat;
      world.update(time, camera, beat);
    },
  };
}

function night(live: Texture): Place {
  const festival = makeFestival(live),
    tower = towerMaker();
  return {
    ...festival,
    floor: GROUND,
    sun: ['#efe6ff', 1.9, [-5, 9, 9]],
    rim: ['#5a7dff', 2.2, [5, 5, -7]],
    sky: ['#6f74d8', '#8a1f6a', 0.5],
    shine: 0.62,
    exposure: 1.04,
    bloom: [0.42, 0.62, 0.95],
    monster: '#7f3df2',
    dust: '#ffb45c',
    around: surroundings(),
    spots: [
      ['#ffe9d2', 3600, 0.6],
      ['#ff2a9a', 430, 2.9],
      ['#22a6ff', 480, 2.9],
    ],
    flare: [0.084, 0.126, 0.285],
    smoke: '#8d7bd0',
    screens: '#1a0a33',
    pillar: tower.pillar,
    update(time, passed, camera, beat, high) {
      tower.update(beat);
      festival.update(time, passed, camera, beat, high);
    },
  };
}

/** `live`: the picture for the screens beside the stage. */
export const makePlace = (name: WorldName, live: Texture): Place =>
  name === 'night' ? night(live) : name === 'lava' ? lava() : canyon();
