/** The three worlds of the jump game in 3D: a canyon at sunset, a volcano and a festival at night. */
import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Fog,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Points,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { chance } from './rockerActor';
import { makeBeam } from './rockerModels';

export type WorldName = 'canyon' | 'lava' | 'night';
export const WORLDS: WorldName[] = ['canyon', 'lava', 'night'];

export type World = {
  group: Group;
  fog: Fog;
  /** Main light: color, strength, direction. */
  sun: [string, number, [number, number, number]];
  /** Light from behind. */
  rim: [string, number, [number, number, number]];
  sky: [string, string, number];
  /** Reflections of the surroundings. */
  shine: number;
  exposure: number;
  /** Glow: strength, spread, from which brightness. */
  bloom: [number, number, number];
  monster: string;
  dust: string;
  /** What carries an amplifier of this width; its top is at 0. */
  pillar(w: number, seed: number): Group;
  /** `beat`: 1 right after a note, then less. */
  update(time: number, camera: PerspectiveCamera, beat: number): void;
};

const NOISE = `
float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float noise(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm(vec3 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=p*2.03+7.1;a*=.5;}return v;}
float star(vec3 d,float n,float rare){vec3 c=floor(d*n),f=fract(d*n)-.5;return step(rare,hash(c))*smoothstep(.45,.0,length(f));}
vec3 lin(vec3 c){return pow(max(c,vec3(0.)),vec3(2.2));}`;
/** So that a shader looks the same with and without the glow. */
const END = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>`;

function dome(fragment: string) {
  const material = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { time: { value: 0 } },
    vertexShader:
      'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec3 d;uniform float time;${NOISE}
      void main(){vec3 n=normalize(d);float h=n.y;vec3 c;${fragment}gl_FragColor=vec4(c,1.);${END}}`,
  });
  const made = new Mesh(new SphereGeometry(300, 32, 20), material);
  made.renderOrder = -10;
  made.frustumCulled = false;
  return { dome: made, material };
}
/** A surface with its own colors that still fades into the distance. */
const surface = (uniforms: Record<string, { value: unknown }>, fragment: string, more: object = {}) =>
  new ShaderMaterial({
    fog: true,
    uniforms: UniformsUtils.merge([UniformsLib.fog, uniforms]),
    vertexShader: `varying vec3 w;varying vec2 u;
      #include <fog_pars_vertex>
      void main(){u=uv;w=(modelMatrix*vec4(position,1.)).xyz;vec4 mvPosition=viewMatrix*vec4(w,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `varying vec3 w;varying vec2 u;${NOISE}
      #include <fog_pars_fragment>
      ${Object.keys(uniforms)
        .map((name) => `uniform float ${name};`)
        .join('')}
      void main(){${fragment}
      ${END}
      #include <fog_fragment>
      }`,
    ...more,
  });

/** Things scattered along the way that come round again: as many as are seen at once. */
function scatter(
  geometry: BufferGeometry,
  material: MeshStandardMaterial | MeshBasicMaterial,
  count: number,
  span: number,
  place: (i: number) => { x: number; y: number; z: number; s: [number, number, number]; turn: number },
) {
  const made = new InstancedMesh(geometry, material, count);
  made.frustumCulled = false;
  const places = Array.from({ length: count }, (_, i) => place(i));
  const at = new Matrix4(),
    p = new Vector3(),
    q = new Quaternion(),
    s = new Vector3(),
    up = new Vector3(0, 1, 0);
  let from = NaN;
  return {
    made,
    follow(x: number) {
      const begin = x - span / 2;
      // Only when one of them has to come round.
      if (Math.abs(begin - from) < 1) return;
      from = begin;
      places.forEach((one, i) => {
        p.set(begin + ((((one.x - begin) % span) + span) % span), one.y, one.z);
        at.compose(p, q.setFromAxisAngle(up, one.turn), s.fromArray(one.s));
        made.setMatrixAt(i, at);
      });
      made.instanceMatrix.needsUpdate = true;
    },
  };
}
/** Colors every corner; for shapes with flat faces. */
function colored(source: BufferGeometry, paint: (p: Vector3, out: Color, face: number) => void) {
  const geometry = source.index ? source.toNonIndexed() : source,
    at = geometry.getAttribute('position'),
    colors = new Float32Array(at.count * 3),
    p = new Vector3(),
    a = new Vector3(),
    c = new Color();
  for (let i = 0; i < at.count; i += 3) {
    p.set(0, 0, 0);
    for (let k = 0; k < 3; k++) p.add(a.fromBufferAttribute(at, i + k));
    paint(p.divideScalar(3), c, i / 3);
    for (let k = 0; k < 3; k++) c.toArray(colors, (i + k) * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}
/** A rock: a column with edges, pushed in and out at every level. `radius` from top (0) to bottom (1). */
function rock(
  high: number,
  radius: (part: number) => number,
  sides: number,
  rows: number,
  seed: number,
  rough: number,
) {
  const made = new CylinderGeometry(1, 1, high, sides, rows),
    at = made.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    const y = at.getY(i),
      part = 0.5 - y / high,
      angle = Math.atan2(at.getZ(i), at.getX(i)),
      step = Math.round(((angle + Math.PI) / (Math.PI * 2)) * sides) % sides,
      level = Math.round(part * rows),
      flat = Math.hypot(at.getX(i), at.getZ(i));
    const r =
      flat < 0.01 ? 0 : radius(part) * (1 - rough / 2 + rough * chance(step * 3.7 + level * 11.3 + seed));
    at.setXYZ(i, Math.cos(angle) * r, y - high / 2, Math.sin(angle) * r);
  }
  return made;
}
const solid = (options: ConstructorParameters<typeof MeshStandardMaterial>[0] = {}) =>
  new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, ...options });

// ---- The canyon

function canyon(): World {
  const group = new Group();
  const { dome: sky, material: air } = dome(`
    c=mix(vec3(1.,.83,.5),vec3(.98,.52,.25),smoothstep(-.02,.13,h));c=mix(c,vec3(.72,.27,.27),smoothstep(.1,.3,h));c=mix(c,vec3(.13,.2,.36),smoothstep(.24,.62,h));
    vec3 s=normalize(vec3(.1,.15,-1.));float a=dot(n,s);
    c+=vec3(1.,.55,.2)*pow(max(a,0.),26.)*.5;
    float cl=fbm(vec3(n.x*3.2+time*.006,h*15.,n.z*3.2));float k=smoothstep(.48,.7,cl)*smoothstep(.0,.08,h)*smoothstep(.5,.16,h);
    c=mix(c,mix(vec3(1.,.76,.5),vec3(.86,.34,.36),smoothstep(.1,.34,h)),k*.75);
    c=lin(c);c+=vec3(1.,.9,.65)*star(n,170.,.9975)*smoothstep(.28,.6,h)*.7;
    c=mix(c,vec3(3.2,2.2,1.),smoothstep(.9925,.9938,a));`);
  // Layers of sandstone at the same heights everywhere.
  const stone = new MeshStandardMaterial({ flatShading: true, roughness: 0.95 });
  stone.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 rockAt;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 rockIn=vec4(position,1.);
        #ifdef USE_INSTANCING
        rockIn=instanceMatrix*rockIn;
        #endif
        rockAt=(modelMatrix*rockIn).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 rockAt;${NOISE}`)
      .replace(
        '#include <color_fragment>',
        `float away=smoothstep(-8.,-60.,rockAt.z);
        float l=rockAt.y*mix(1.5,.55,away)+noise(rockAt*vec3(.3,.5,.3))*1.5;float k=floor(l),f=fract(l);
        float a=hash(vec3(k,3.,1.)),b=hash(vec3(k+1.,3.,1.));float band=mix(a,b,smoothstep(.82,1.,f));
        vec3 tone=mix(vec3(.5,.17,.12),vec3(.93,.5,.27),band);tone=mix(tone,vec3(1.,.72,.44),step(.86,band)*.7);
        tone*=.86+.2*noise(rockAt*vec3(1.6,7.,1.6));
        diffuseColor.rgb=lin(tone);`,
      );
  };
  const mesa = (seed: number) =>
    rock(1, (p) => (p < 0.04 ? 0.86 : p < 0.45 ? 0.92 + p * 0.12 : 0.74 + p * 1.2), 13, 9, seed, 0.16);
  const far = scatter(mesa(3), stone, 18, 320, (i) => ({
    x: i * 17.8 + chance(i) * 9,
    y: -9 + 11 + chance(i + 20) * 11,
    z: -105 - chance(i + 5) * 35,
    s: [9 + chance(i + 9) * 12, 21 + chance(i + 20) * 11, 9],
    turn: chance(i + 2) * 6,
  }));
  const middle = scatter(mesa(8), stone, 13, 190, (i) => ({
    x: i * 14.6 + chance(i + 3) * 7,
    y: -9 + 4 + chance(i + 40) * 7.5,
    z: -62 - chance(i + 5) * 24,
    s: [4 + chance(i + 9) * 6, 13 + chance(i + 40) * 7.5, 5.5],
    turn: chance(i + 6) * 6,
  }));
  const floor = colored(new PlaneGeometry(420, 170, 84, 40).rotateX(-Math.PI / 2), () => {});
  const sand = new Mesh(
    floor,
    surface(
      {},
      `float n=fbm(vec3(w.xz*.09,1.)),m=noise(vec3(w.xz*.7,4.));vec3 c=mix(vec3(.78,.36,.2),vec3(.98,.62,.34),n*1.3);c*=.88+m*.2;
      float way=abs(w.z+29.+sin(w.x*.06)*6.+sin(w.x*.021)*5.);float bank=smoothstep(5.,3.4,way);
      c=mix(c,vec3(.42,.2,.14),smoothstep(6.,4.,way)*.6);
      float r=noise(vec3(w.x*.5,w.z*2.,1.));vec3 water=mix(vec3(.95,.55,.3),vec3(.35,.3,.42),smoothstep(0.,1.,r));
      c=mix(c,water,bank);gl_FragColor=vec4(lin(c)*.95,1.);`,
    ),
  );
  sand.position.set(0, -9, -90);
  // Cacti and boulders by the river.
  const green = [new CapsuleGeometry(0.34, 2.6, 4, 9).translate(0, 1.5, 0)];
  for (const [side, y] of [
    [1, 1.3],
    [-1, 1.75],
  ]) {
    green.push(new CapsuleGeometry(0.22, 0.6, 4, 8).rotateZ(Math.PI / 2).translate(side * 0.55, y, 0));
    green.push(new CapsuleGeometry(0.22, 0.85, 4, 8).translate(side * 0.95, y + 0.5, 0));
  }
  const cacti = scatter(
    mergeGeometries(green)!,
    new MeshStandardMaterial({ color: '#4f7a45', roughness: 0.9 }),
    26,
    130,
    (i) => ({
      x: i * 5 + chance(i) * 4,
      y: -9,
      z: -26 - chance(i + 7) * 26,
      s: Array(3).fill(0.75 + chance(i + 1) * 0.7) as [number, number, number],
      turn: chance(i + 2) * 3,
    }),
  );
  const boulders = scatter(
    rock(1, (p) => 0.35 + Math.sin(Math.min(1, p * 1.2) * 2.4) * 0.6, 7, 3, 2, 0.35),
    stone,
    34,
    150,
    (i) => ({
      x: i * 4.4 + chance(i + 1) * 4,
      y: -8.3 + chance(i + 30) * 0.8,
      z: -22 - chance(i + 3) * 34,
      s: [0.7 + chance(i) * 1.6, 1 + chance(i + 30) * 1.6, 0.8 + chance(i + 4)],
      turn: chance(i) * 6,
    }),
  );
  // Vultures circle in the sky.
  const wings = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(
      new Float32Array([0, 0, -0.5, -2.2, 0, 0.1, 0, 0, 0.5, 0, 0, -0.5, 0, 0, 0.5, 2.2, 0, 0.1]),
      3,
    ),
  );
  const bird = new MeshBasicMaterial({ color: '#4a1f24', side: DoubleSide });
  const birds = Array.from({ length: 5 }, () => {
    const made = new Mesh(wings.clone(), bird);
    group.add(made);
    return made;
  });
  group.add(sky, sand, far.made, middle.made, cacti.made, boulders.made);
  return {
    group,
    fog: new Fog('#f3ae7c', 24, 165),
    sun: ['#ffd2a0', 3.6, [-7, 9, 9]],
    rim: ['#ff7a3c', 3, [-5, 4, -9]],
    sky: ['#ffcf9f', '#8a3f34', 1.25],
    shine: 0.55,
    exposure: 1.02,
    bloom: [0.32, 0.5, 0.95],
    monster: '#1fa890',
    dust: '#ffdca6',
    pillar(w, seed) {
      const made = new Group(),
        r = w / 2;
      const body = new Mesh(
        rock(
          13,
          (p) => r * (p < 0.03 ? 1.02 : p < 0.12 ? 0.98 - p * 2.2 : 0.66 + p * 0.5),
          11,
          15,
          seed,
          0.14,
        ).scale(1, 1, Math.min(1, 0.85 / r)),
        stone,
      );
      body.castShadow = body.receiveShadow = true;
      made.add(body);
      return made;
    },
    update(time, camera) {
      const { x } = camera.position;
      sky.position.copy(camera.position);
      air.uniforms.time.value = time;
      sand.position.x = x;
      for (const layer of [far, middle, cacti, boulders]) layer.follow(x);
      birds.forEach((one, i) => {
        const turn = time * 0.22 + i * 1.7,
          flap = Math.sin(time * 5 + i * 2) * Math.max(0, Math.sin(time * 0.7 + i)) * 0.9 + 0.25;
        one.position.set(x + 16 + Math.cos(turn) * 13 + i * 2, 11 + i * 1.2, -46 + Math.sin(turn) * 9);
        one.rotation.y = -turn;
        const at = one.geometry.getAttribute('position');
        at.setY(1, flap);
        at.setY(5, flap);
        at.needsUpdate = true;
      });
    },
  };
}

// ---- The volcano

function lava(): World {
  const group = new Group();
  const { dome: sky, material: air } = dome(`
    float a=fbm(vec3(n.x*2.6+time*.012,h*5.-time*.01,n.z*2.6)),b=fbm(vec3(n.x*6.,h*11.-time*.03,n.z*6.)+a*2.);
    c=mix(vec3(.95,.3,.08),vec3(.3,.06,.09),smoothstep(-.03,.2,h));c=mix(c,vec3(.06,.03,.08),smoothstep(.12,.55,h));
    c=mix(c,vec3(.1,.04,.07),smoothstep(.4,.7,b)*smoothstep(0.,.2,h)*.85);
    c+=vec3(1.,.28,.06)*smoothstep(.5,.8,a)*smoothstep(.5,.02,h)*.5;c=lin(c);`);
  const GLOW = `float crust(vec2 p){float n=fbm(vec3(p,time*.05));return fbm(vec3(p*1.6+n*2.2,time*.07));}`;
  const sea = new Mesh(
    new PlaneGeometry(420, 200, 1, 1).rotateX(-Math.PI / 2),
    surface(
      { time: { value: 0 }, beat: { value: 0 } },
      `float a=crust(w.xz*.16+vec2(time*.05,0.)),b=noise(vec3(w.xz*1.1,time*.25));
      float vein=smoothstep(.055,.0,abs(a-.47)),hot=smoothstep(.36,.24,a);
      vec3 c=mix(vec3(.13,.035,.03),vec3(.3,.06,.03),b*a);
      c=mix(c,vec3(1.,.28,.04),hot);c=mix(c,vec3(1.,.6,.14),max(vein*.8,hot*b*.7));
      gl_FragColor=vec4(lin(c)*(.62+.5*max(vein,hot)+beat*.35),1.);`,
    ),
  );
  (sea.material as ShaderMaterial).fragmentShader = (sea.material as ShaderMaterial).fragmentShader.replace(
    'void main(){',
    `${GLOW}\nvoid main(){`,
  );
  sea.position.set(0, -6.2, -80);
  // Six-sided columns of basalt.
  const black = solid({ roughness: 0.6 });
  const column = colored(new CylinderGeometry(1, 1.04, 1, 6, 5).translate(0, -0.5, 0), (p, c, i) => {
    c.set('#2c2530').multiplyScalar(0.8 + chance(i) * 0.45);
    if (p.y > -0.02) c.set('#4d404a');
    if (p.y < -0.75) c.set('#6e2415');
  });
  const columns = (
    count: number,
    span: number,
    near: number,
    deep: number,
    high: number,
    wide: number,
    seed: number,
  ) =>
    scatter(column, black, count, span, (i) => {
      // In groups, with gaps to look through.
      const g = Math.floor(i / 7),
        top = -6 + high * (0.25 + chance(g + seed) * 0.5 + chance(i + seed) * 0.35);
      return {
        x:
          (g / Math.ceil(count / 7)) * span +
          chance(g + seed * 2) * 5 +
          (chance(i * 3 + seed) - 0.5) * wide * 6,
        y: top,
        z: -near - chance(g * 5 + seed) * deep + (chance(i * 7 + seed) - 0.5) * wide * 4,
        s: [wide * (0.75 + chance(i) * 0.5), top + 8, wide * (0.75 + chance(i) * 0.5)],
        turn: 0.3,
      };
    });
  const near = columns(70, 130, 24, 14, 6, 1.1, 3),
    back = columns(84, 250, 58, 30, 20, 2.3, 11);
  // The volcano with streams of lava.
  const profile: Vector2[] = [];
  for (let i = 0; i <= 24; i++) {
    const p = i / 24;
    profile.push(new Vector2(7 + 62 * (1 - p) ** 2.1, p * 52));
  }
  profile.push(new Vector2(4, 48));
  const mountain = new Mesh(
    new LatheGeometry(profile, 40),
    surface(
      { time: { value: 0 }, beat: { value: 0 } },
      `float a=u.x*6.2831853;float n=fbm(vec3(cos(a)*3.,sin(a)*3.,u.y*4.));float r=fbm(vec3(cos(a)*9.,sin(a)*9.,u.y*3.));
      vec3 c=mix(vec3(.1,.05,.07),vec3(.28,.12,.12),r*.9);
      float s=abs(fract(u.x*9.+(n-.5)*.9+sin(u.y*7.)*.1)-.5);float flow=smoothstep(.055,.0,s-.02*u.y)*smoothstep(.12,.5,u.y+n*.3);
      float run=noise(vec3(u.x*80.,u.y*16.+time*.9,1.));
      c=mix(c,mix(vec3(1.,.24,.03),vec3(1.,.72,.22),run),flow);
      gl_FragColor=vec4(lin(c)*(1.+flow*(1.8+beat)),1.);`,
      { side: DoubleSide },
    ),
  );
  const plume = new Mesh(
    new PlaneGeometry(74, 84).translate(0, 38, 0),
    surface(
      { time: { value: 0 }, beat: { value: 0 } },
      `vec2 p=vec2(u.x-.5,u.y);p.x-=p.y*p.y*.22;float wide=.055+p.y*.34;
      float n=fbm(vec3(p.x*7.,p.y*6.-time*.22,time*.05)),m=fbm(vec3(p.x*16.,p.y*13.-time*.4,n*3.));
      float body=smoothstep(wide,wide*.35,abs(p.x)+(n-.5)*.2)*smoothstep(1.,.55,p.y)*smoothstep(-.01,.03,p.y);
      vec3 c=mix(vec3(.1,.045,.07),vec3(.36,.15,.13),m);c+=vec3(1.,.36,.06)*pow(1.-p.y,7.)*(1.1+beat*.5)*m;
      gl_FragColor=vec4(lin(c)*1.3,body*.95);`,
      { transparent: true, depthWrite: false },
    ),
  );
  // Embers rise everywhere.
  const MANY = 260,
    seeds = new Float32Array(MANY * 3);
  for (let i = 0; i < MANY * 3; i++) seeds[i] = chance(i * 1.37 + 2);
  const embers = new Points(
    new BufferGeometry().setAttribute('position', new BufferAttribute(seeds, 3)),
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { time: { value: 0 }, x: { value: 0 }, size: { value: 1 } },
      vertexShader: `uniform float time,x,size;varying float a;void main(){vec3 s=position;
        float y=fract(s.y+time*(.05+s.z*.07));vec3 p;p.x=x+(fract(s.x-x/36.+sin(time*.4+s.y*9.)*.012)-.5)*36.;p.y=-6.+y*15.;p.z=4.-s.z*24.;
        a=smoothstep(0.,.1,y)*smoothstep(1.,.6,y)*(.6+.4*sin(time*9.+s.x*80.));vec4 v=viewMatrix*vec4(p,1.);gl_Position=projectionMatrix*v;gl_PointSize=size*(.05+s.x*.07)/-v.z;}`,
      fragmentShader: `varying float a;void main(){float r=length(gl_PointCoord-.5);gl_FragColor=vec4(vec3(3.,1.1,.25),a*smoothstep(.5,.1,r));${END}}`,
    }),
  );
  embers.frustumCulled = false;
  group.add(sky, sea, near.made, back.made, mountain, plume, embers);
  const crack = new MeshStandardMaterial({ color: '#ff4a10', emissive: '#ff5212', emissiveIntensity: 2.4 });
  return {
    group,
    fog: new Fog('#5c1712', 26, 190),
    sun: ['#ffc9a0', 2.7, [-5, 9, 10]],
    rim: ['#ff5418', 5, [5, -3, -7]],
    sky: ['#7a4a5e', '#ff4d14', 1.5],
    shine: 0.4,
    exposure: 1.1,
    bloom: [0.55, 0.55, 0.9],
    monster: '#d8361e',
    dust: '#ff9a4a',
    pillar(w, seed) {
      const made = new Group(),
        parts: BufferGeometry[] = [],
        glow: BufferGeometry[] = [];
      const r = 0.36,
        across = Math.max(2, Math.round(w / (r * 1.7)));
      for (let i = 0; i < across; i++)
        for (const [row, z] of [
          [0, 0.34],
          [1, -0.28],
        ]) {
          const x = -w / 2 + r + (i * (w - 2 * r)) / (across - 1) + (row ? 0.12 : -0.04),
            top = row ? 0 : -chance(i + seed) * 0.5;
          const one = new CylinderGeometry(r, r * 1.05, 12, 6, 8).translate(x, top - 6, z);
          parts.push(
            colored(one, (p, c, k) => {
              c.set('#3a3039').multiplyScalar(0.75 + chance(k + i * 9) * 0.5);
              if (p.y < -4.6) c.set('#7c2814');
            }),
          );
          for (let k = 0; k < 3; k++)
            glow.push(
              new BoxGeometry(0.035, 0.5 + chance(k + i + seed) * 1.1, 0.03).translate(
                x + (chance(k * 5 + i + seed) - 0.5) * 0.3,
                top - 1 - k * 1.5 - chance(i * 3 + k) * 0.8,
                z + r * 0.9,
              ),
            );
        }
      const body = new Mesh(mergeGeometries(parts)!, black);
      body.castShadow = body.receiveShadow = true;
      made.add(body, new Mesh(mergeGeometries(glow)!, crack));
      return made;
    },
    update(time, camera, beat) {
      const { x } = camera.position;
      sky.position.copy(camera.position);
      air.uniforms.time.value = time;
      for (const made of [sea, mountain, plume]) {
        const { uniforms } = made.material as ShaderMaterial;
        uniforms.time.value = time;
        uniforms.beat.value = beat;
      }
      sea.position.x = x;
      mountain.position.set(x + 24, -7, -150);
      plume.position.set(x + 24, 43, -152);
      near.follow(x);
      back.follow(x);
      crack.emissiveIntensity = 1.8 + Math.sin(time * 2.2) * 0.5 + beat * 1.6;
      const { uniforms } = embers.material;
      uniforms.time.value = time;
      uniforms.x.value = x;
    },
  };
}

// ---- The festival

function night(): World {
  const group = new Group();
  const { dome: sky, material: air } = dome(`
    c=mix(vec3(.5,.13,.5),vec3(.16,.08,.38),smoothstep(-.03,.2,h));c=mix(c,vec3(.02,.03,.13),smoothstep(.12,.6,h));
    float a=fbm(vec3(n.x*2.4+time*.01,h*1.6,n.z*2.4)),b=fbm(vec3(n.x*9.+a*5.,h*2.,time*.05));
    c+=vec3(.05,.55,.5)*smoothstep(.42,.75,a)*b*smoothstep(.1,.3,h)*smoothstep(.75,.35,h)*1.3;
    c=lin(c);c+=vec3(.85,.92,1.)*(star(n,190.,.997)+star(n,80.,.9985)*1.4)*smoothstep(.04,.25,h);`);
  const meadow = new Mesh(
    new PlaneGeometry(420, 200, 1, 1).rotateX(-Math.PI / 2),
    surface(
      { beat: { value: 0 } },
      `float n=fbm(vec3(w.xz*.4,1.));vec3 c=mix(vec3(.05,.04,.12),vec3(.12,.07,.22),n);
      float s=exp(-pow((w.z+44.)/15.,2.));c+=vec3(.55,.12,.6)*s*(.5+beat*.5)*n*1.5;gl_FragColor=vec4(lin(c),1.);`,
    ),
  );
  meadow.position.set(0, -7.5, -80);
  // The crowd: bodies with raised arms that hop along with the music.
  const person = mergeGeometries(
    [
      new CapsuleGeometry(0.3, 0.75, 3, 7).translate(0, 0.8, 0),
      new SphereGeometry(0.24, 8, 6).translate(0, 1.72, 0),
      new CapsuleGeometry(0.085, 0.75, 2, 5).rotateZ(-0.35).translate(0.46, 1.75, 0),
      new CapsuleGeometry(0.085, 0.75, 2, 5).rotateZ(0.35).translate(-0.46, 1.75, 0),
      new BoxGeometry(0.16, 0.26, 0.05).translate(0.62, 2.3, 0),
    ].map((part, i) => {
      const flat = part.toNonIndexed(),
        light = new Float32Array(flat.getAttribute('position').count).fill(i === 4 ? 1 : 0);
      flat.setAttribute('phone', new BufferAttribute(light, 1));
      return flat;
    }),
  )!;
  const CROWD = 760,
    SPAN = 150;
  const fans = new Float32Array(CROWD * 4);
  for (let i = 0; i < CROWD; i++) {
    const row = Math.floor(chance(i * 1.3) * 13);
    fans.set(
      [chance(i * 2.9 + 1) * SPAN, -17 - row * 2.1 - chance(i) * 1.2, chance(i * 7 + 5), chance(i * 3.3 + 8)],
      i * 4,
    );
  }
  person.setAttribute('fan', new InstancedBufferAttribute(fans, 4));
  const people = new InstancedMesh(
    person,
    new ShaderMaterial({
      fog: true,
      uniforms: UniformsUtils.merge([
        UniformsLib.fog,
        { time: { value: 0 }, x: { value: 0 }, beat: { value: 0 } },
      ]),
      vertexShader: `attribute vec4 fan;attribute float phone;uniform float time,x,beat;varying vec3 c;varying float l;
        #include <fog_pars_vertex>
        void main(){float begin=x-75.;vec3 p=position*(.85+fan.w*.3);float hop=abs(sin(time*5.2+fan.z*2.5))*(.18+fan.w*.35);
        p.x+=sin(time*2.6+fan.z*6.)*.12*p.y;
        vec3 w=p+vec3(begin+mod(fan.x-begin,150.),-7.5+hop,fan.y);
        l=phone*step(.55,fract(fan.z*13.));vec3 n=normal;
        vec3 tint=mix(vec3(.95,.2,.75),vec3(.2,.65,1.),fract(fan.z*7.+time*.05));
        c=vec3(.018,.012,.045)+tint*(pow(max(0.,-n.z*.7+n.y*.55),1.5)*(.25+beat*.3)+.02);if(phone>.5)c=vec3(.03);
        vec4 mvPosition=viewMatrix*vec4(w,1.);gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
        }`,
      fragmentShader: `varying vec3 c;varying float l;
        #include <fog_pars_fragment>
        void main(){gl_FragColor=vec4(mix(c,vec3(1.5,1.8,2.2),l),1.);${END}
        #include <fog_fragment>
        }`,
    }),
    CROWD,
  );
  people.frustumCulled = false;
  for (let i = 0; i < CROWD; i++) people.setMatrixAt(i, new Matrix4());
  // The big stage far behind with a wall of lights.
  const show = new Group();
  const wall = new Mesh(
    new PlaneGeometry(40, 15),
    surface(
      { time: { value: 0 }, beat: { value: 0 } },
      `vec2 g=vec2(u.x*40.,u.y*15.);vec2 c=floor(g*1.6),f=fract(g*1.6)-.5;float dot_=smoothstep(.48,.3,max(abs(f.x),abs(f.y)));
      float k=floor(u.x*26.);float e=.14+.62*noise(vec3(k*.9,time*2.6,1.))*(.55+beat*.7);float bar=step(c.y/24.,e);
      float ring=abs(length((u-vec2(.5,.56))*vec2(2.66,1.))-.18-.16*beat);
      vec3 col=mix(vec3(.1,.8,1.),vec3(1.,.15,.65),u.y*1.5)*bar;col=mix(col,vec3(1.,.75,.25),smoothstep(.05,.01,ring)*.9);
      col+=vec3(.05,.03,.14);gl_FragColor=vec4(lin(col)*dot_*1.7+.004,1.);`,
      { fog: false },
    ),
  );
  wall.position.set(0, 6.3, 0);
  const black = new MeshStandardMaterial({ color: '#16121f', roughness: 0.7, metalness: 0.3 });
  const frame = mergeGeometries([
    new BoxGeometry(46, 1.6, 4).translate(0, 15.4, 0.5),
    new BoxGeometry(2.4, 24, 3).translate(-22, 4, 0.5),
    new BoxGeometry(2.4, 24, 3).translate(22, 4, 0.5),
    new BoxGeometry(50, 4, 8).translate(0, -4, 1),
    new BoxGeometry(4.4, 11, 2).translate(-27, 7, 1),
    new BoxGeometry(4.4, 11, 2).translate(27, 7, 1),
  ])!;
  show.add(wall, new Mesh(frame, black));
  const COLORS = ['#ff2fa0', '#31c8ff', '#8d5bff', '#ffb02e'];
  const beams = Array.from({ length: 9 }, (_, i) => {
    const made = makeBeam(COLORS[i % 4], 46, 4.2);
    made.beam.position.set(-20 + i * 5, 15, 2.5);
    show.add(made.beam);
    return made;
  });
  show.position.set(0, -3, -84);
  // A big wheel turns in the distance.
  const wheel = new Group();
  const steel = new MeshStandardMaterial({ color: '#5b5f80', roughness: 0.6, metalness: 0.4 });
  const spokes: BufferGeometry[] = [new TorusGeometry(12, 0.22, 6, 48), new TorusGeometry(9, 0.14, 6, 40)];
  const bulbs: BufferGeometry[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    spokes.push(new BoxGeometry(12, 0.16, 0.16).translate(6, 0, 0).rotateZ(a));
    for (let k = 0; k < 7; k++)
      bulbs.push(new SphereGeometry(0.24, 6, 5).translate((k + 1) * 1.7, 0, 0.2).rotateZ(a));
    bulbs.push(new BoxGeometry(1.3, 1.1, 1).translate(Math.cos(a) * 12.6, Math.sin(a) * 12.6, 0));
  }
  const bulb = new MeshBasicMaterial({ color: '#ff9a3c', fog: false });
  const turning = new Group();
  turning.add(new Mesh(mergeGeometries(spokes)!, steel), new Mesh(mergeGeometries(bulbs)!, bulb));
  wheel.add(turning);
  for (const side of [-1, 1]) {
    const leg = new Mesh(new CylinderGeometry(0.3, 0.5, 20, 6), steel);
    leg.position.set(side * 4, -8.5, -0.6);
    leg.rotation.z = side * 0.42;
    wheel.add(leg);
  }
  group.add(sky, meadow, people, show, wheel);
  const metal = new MeshStandardMaterial({ color: '#8d93a8', metalness: 1, roughness: 0.32 });
  const neon = [new MeshBasicMaterial(), new MeshBasicMaterial()];
  const spot = new MeshStandardMaterial({ color: '#211d2c', roughness: 0.6 });
  return {
    group,
    fog: new Fog('#2a1146', 30, 170),
    sun: ['#ffe3f2', 2.7, [-5, 9, 9]],
    rim: ['#3aa8ff', 5, [5, 5, -7]],
    sky: ['#8f7dff', '#a0207a', 1.1],
    shine: 0.6,
    exposure: 1.08,
    bloom: [0.5, 0.5, 0.9],
    monster: '#8a4bf0',
    dust: '#c9b6ff',
    pillar(w, seed) {
      // A scaffold of pipes with a neon tube on each side.
      const made = new Group(),
        pipes: BufferGeometry[] = [];
      const r = Math.min(0.62, w / 2 - 0.12),
        across = w / 2 - 0.14;
      const rod = (a: [number, number, number], b: [number, number, number], thick: number) => {
        const from = new Vector3(...a),
          way = new Vector3(...b).sub(from);
        const one = new CylinderGeometry(thick, thick, way.length(), 7);
        one.applyQuaternion(
          new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), way.clone().normalize()),
        );
        from.addScaledVector(way, 0.5);
        pipes.push(one.translate(from.x, from.y, from.z));
      };
      for (const x of [-across, across]) for (const z of [-r, r]) rod([x, 0, z], [x, -11, z], 0.055);
      for (let y = 0, i = 0; y > -10; y -= 1.1, i++) {
        for (const z of [-r, r]) {
          rod([-across, y, z], [across, y, z], 0.035);
          rod([i % 2 ? across : -across, y, z], [i % 2 ? -across : across, y - 1.1, z], 0.028);
        }
        for (const x of [-across, across]) rod([x, y, i % 2 ? r : -r], [x, y - 1.1, i % 2 ? -r : r], 0.028);
      }
      const body = new Mesh(mergeGeometries(pipes)!, metal);
      body.castShadow = true;
      const base = new Mesh(new BoxGeometry(w * 0.96, 0.14, 1.4).translate(0, -0.07, 0), spot);
      const tube = new BoxGeometry(0.05, 9, 0.05);
      const tubes = mergeGeometries([
        tube.clone().translate(-across, -4.9, r + 0.09),
        tube.clone().translate(across, -4.9, r + 0.09),
      ])!;
      made.add(body, base, new Mesh(tubes, neon[seed % 2]));
      return made;
    },
    update(time, camera, beat) {
      const { x } = camera.position;
      sky.position.copy(camera.position);
      air.uniforms.time.value = time;
      meadow.position.x = x;
      meadow.material.uniforms.beat.value = beat;
      const { uniforms } = people.material;
      uniforms.time.value = time;
      uniforms.x.value = x;
      uniforms.beat.value = beat;
      wall.material.uniforms.time.value = time;
      wall.material.uniforms.beat.value = beat;
      show.position.x = x * 0.92 + 4;
      beams.forEach(({ beam, material }, i) => {
        beam.rotation.set(
          0.75 + Math.sin(time * 0.7 + i * 0.9) * 0.28,
          0,
          Math.sin(time * 0.9 + i * 1.3) * 0.55,
        );
        material.uniforms.power.value = 0.55 + 0.35 * Math.sin(time * 2 + i * 2) + beat * 0.5;
      });
      wheel.position.set(x * 0.95 + 54, 9, -118);
      turning.rotation.z = time * 0.1;
      bulb.color.setHSL((time * 0.04) % 1, 0.9, 0.6).multiplyScalar(1.5);
      neon[0].color.set('#ff2fa0').multiplyScalar(1.5 + beat * 1.6);
      neon[1].color.set('#31c8ff').multiplyScalar(1.4 + beat * 1.6);
    },
  };
}

export const makeWorld = (name: WorldName): World => ({ canyon, lava, night })[name]();
