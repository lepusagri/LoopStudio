/**
 * The jump game for computers with a graphics card: the same game, way and camera as in
 * rockerScene3d.ts, with sculpted figures, real shadows in the haze and the lens of a film camera.
 */
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NoToneMapping,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Points,
  RingGeometry,
  MeshBasicMaterial,
  Scene,
  ShaderMaterial,
  SpotLight,
  Sprite,
  SpriteMaterial,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type Object3D,
} from 'three';
import { stringColors } from '../laneData';
import { noteName } from '../music';
import { bendMark, chance, clamp, createActor, onBend, standing, type Point } from '../rockerActor';
import { AMP_HIGH, makeBendArrow, makeFlag, makeRing, makeStage } from '../rockerModels';
import type { RockerScene } from '../rockerScene';
import type { RockerGame } from '../rockerState';
import { WORLDS, type WorldName } from '../rockerWorlds';
import { BEHIND, createPipeline, type Fineness } from './pipeline';
import { makePlace, type Place } from './places';
import { makeRockerHd, type Parts } from './rocker';
import { NOISE } from './surfaces';
import { ampMakerHd, makeMonsterHd } from './things';

/** Steps of rockerActor.ts in a unit. */
const STEPS = 50;
const SIZE = 1.28;
/** Seconds into the dark between two worlds. */
const FADE = 0.28;
const MOST = 6000;
const PUFFS = 48;
/** From fine to coarse: where a computer is too slow, the next one follows. */
const LADDER: Fineness[] = [
  { scale: 1, steps: 30, samples: 4, crowd: 1 },
  { scale: 0.85, steps: 22, samples: 4, crowd: 0.8 },
  { scale: 0.7, steps: 16, samples: 2, crowd: 0.6 },
  { scale: 0.52, steps: 12, samples: 0, crowd: 0.4 },
];
/** More pixels than this bring nothing but work. */
const PIXELS = 2560 * 1440;
/** Pictures a second below which it gets coarser. */
const SLOW = 1 / 38;
/** And below which even the coarsest picture is no fun. */
const HOPELESS = 1 / 24;

type Spark = {
  vx: number;
  vy: number;
  vz: number;
  fall: number;
  life: number;
  size: number;
};

type Beast = ReturnType<typeof makeMonsterHd> & { pillar: Object3D };
export type HdScene = RockerScene & {
  dispose(): void;
  /** Pixels of the picture that lie under the controls at its top and bottom; then `resize`. */
  cover: { top: number; bottom: number };
};

export function createRockerSceneHd(
  canvas: HTMLCanvasElement,
  game: RockerGame,
  {
    still,
    parts,
    step: begin = 0,
    onStep,
    onSlow,
  }: {
    still: boolean;
    parts: Parts;
    /** Where on the ladder from fine to coarse it starts, and where it goes to. */
    step?: number;
    onStep?: (to: number) => void;
    /** This computer is too slow even for the coarsest picture. */
    onSlow?: () => void;
  },
): HdScene {
  const renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.setPixelRatio(1);
  renderer.setClearColor('#000');
  const scene = new Scene();
  const camera = new PerspectiveCamera(32, 1, 0.5, 420);
  const pmrem = new PMREMGenerator(renderer);

  // A soft light for everything, and three spotlights: one follows him, two come from behind.
  const sun = new DirectionalLight(),
    rim = new DirectionalLight(),
    sky = new HemisphereLight(),
    glow = new PointLight('#fff', 0, 6, 1.6);
  const spots = [
    new SpotLight('#fff', 1, 40, 0.2, 0.55, 2),
    new SpotLight('#fff', 1, 44, 0.3, 0.45, 2),
    new SpotLight('#fff', 1, 44, 0.3, 0.45, 2),
  ];
  for (const light of [sun, ...spots]) {
    light.castShadow = true;
    light.shadow.mapSize.set(light === sun ? 2048 : 1536, light === sun ? 2048 : 1536);
    light.shadow.bias = light === sun ? -0.0005 : -0.0002;
    light.shadow.normalBias = 0.025;
  }
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 7, bottom: -7, near: 1, far: 40 });
  for (const spot of spots) Object.assign(spot.shadow.camera, { near: 2, far: 34 });
  for (const light of [sun, rim, ...spots]) scene.add(light, light.target);
  scene.add(sky, glow);

  // The screens beside the stage show him, as a camera at the edge of the way sees him.
  const live = new WebGLRenderTarget(192, 288, { samples: 2 });
  const reporter = new PerspectiveCamera(26, 192 / 288, 0.5, 30);

  const pipeline = createPipeline(renderer, scene, camera, spots);

  const colors = stringColors(game.solo.strings.length);
  let now = 0,
    beat = 0;
  const passedRings = new Map<number, number>();
  // Sparks fly on the graphics card; here is only written where and when one begins.
  const quad = new PlaneGeometry(1, 1),
    swarm = new InstancedBufferGeometry();
  swarm.index = quad.index;
  swarm.setAttribute('position', quad.getAttribute('position'));
  const field = (name: string, size: number, count: number, into: InstancedBufferGeometry) => {
    const made = new InstancedBufferAttribute(new Float32Array(count * size), size);
    into.setAttribute(name, made);
    return made;
  };
  const from4 = field('from', 4, MOST, swarm),
    fly4 = field('fly', 4, MOST, swarm),
    look4 = field('look', 4, MOST, swarm),
    life2 = field('life', 2, MOST, swarm);
  for (let i = 0; i < MOST; i++) from4.setW(i, -99);
  const sparkLook = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { now: { value: 0 } },
    vertexShader: `attribute vec4 from,fly,look;attribute vec2 life;uniform float now;varying vec4 c;varying vec2 q;
      void main(){float age=now-from.w,part=age/life.x;q=position.xy*2.;
      if(part<0.||part>1.){gl_Position=vec4(9.,9.,9.,1.);return;}
      float drag=life.y,k=drag>0.?(1.-exp(-drag*age))/drag:age;
      vec3 p=from.xyz+fly.xyz*k-vec3(0.,fly.w*age*age*.5,0.);vec3 v=fly.xyz*exp(-drag*age)-vec3(0.,fly.w*age,0.);
      vec4 a=viewMatrix*vec4(p,1.);vec3 s=(viewMatrix*vec4(v,0.)).xyz;float size=look.w*(1.-part*.6);
      float pace=length(s.xy);vec2 dir=pace>.01?s.xy/pace:vec2(0.,1.);
      a.xy+=(dir*position.y*(size+min(pace*.045,.9))+vec2(dir.y,-dir.x)*position.x*size);
      c=vec4(look.rgb*mix(2.6,.8,sqrt(part)),(1.-part)*.95);gl_Position=projectionMatrix*a;}`,
    fragmentShader: `varying vec4 c;varying vec2 q;void main(){float r=length(q*vec2(1.,1.));float a=smoothstep(1.,.0,r);gl_FragColor=vec4(c.rgb*(1.+pow(a,6.)*1.6),c.a*a*a);}`,
  });
  const cloud = new Mesh(swarm, sparkLook);
  cloud.frustumCulled = false;
  scene.add(cloud);
  let newest = 0;
  const shade = new Color();
  const spark = (
    at: Point,
    z: number,
    color: string,
    more: Partial<Spark> & { drag?: number; late?: number } = {},
  ) => {
    const i = newest++ % MOST,
      life = more.life ?? 0.5;
    shade.set(color);
    from4.setXYZW(i, at.x / STEPS, -at.y / STEPS, z, now + (more.late ?? 0));
    fly4.setXYZW(
      i,
      more.vx ?? (Math.random() - 0.5) * 2.6,
      more.vy ?? Math.random() * 2,
      more.vz ?? (Math.random() - 0.5) * 2.6,
      more.fall ?? 5,
    );
    look4.setXYZW(i, shade.r, shade.g, shade.b, (more.size ?? 0.16) * 0.34);
    life2.setXY(i, life, more.drag ?? 0);
    for (const one of [from4, fly4, look4, life2]) one.needsUpdate = true;
  };

  // Puffs of smoke where he lands.
  const puffs = new InstancedBufferGeometry();
  puffs.index = quad.index;
  puffs.setAttribute('position', quad.getAttribute('position'));
  const puffFrom = field('from', 4, PUFFS, puffs),
    puffFly = field('fly', 4, PUFFS, puffs);
  for (let i = 0; i < PUFFS; i++) puffFrom.setW(i, -99);
  const puffLook = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { now: { value: 0 }, tint: { value: new Color() } },
    vertexShader: `attribute vec4 from,fly;uniform float now;varying vec3 q;varying float part;
      void main(){float age=now-from.w;part=age/1.3;if(part<0.||part>1.){gl_Position=vec4(9.,9.,9.,1.);return;}
      vec3 p=from.xyz+fly.xyz*(1.-exp(-age*3.2))/3.2;vec4 a=viewMatrix*vec4(p,1.);a.xy+=position.xy*(.35+fly.w*(1.-exp(-age*2.6)));
      q=vec3(position.xy*2.,fract(from.w*3.7+fly.x)*9.);gl_Position=projectionMatrix*a;}`,
    fragmentShader: `uniform vec3 tint;varying vec3 q;varying float part;${NOISE}
      void main(){float n=fbm3(vec3(q.xy*1.7,q.z+part*1.4));float a=smoothstep(1.,.1,length(q.xy)+n*.35)*smoothstep(.25+part*.35,.75,n+.18);
      gl_FragColor=vec4(tint*(.25+n*.75+max(0.,q.y)*.35),a*(1.-part)*.5);}`,
  });
  const smoke = new Mesh(puffs, puffLook);
  smoke.frustumCulled = false;
  smoke.renderOrder = 2;
  scene.add(smoke);
  let puffed = 0;
  const puff = (x: number, y: number, hard: boolean) => {
    for (let k = 0; k < (hard ? 9 : 4); k++) {
      const i = puffed++ % PUFFS,
        a = (k / (hard ? 9 : 4)) * 6.28 + Math.random();
      puffFrom.setXYZW(i, x + Math.cos(a) * 0.15, y + 0.1, Math.sin(a) * 0.3, now);
      puffFly.setXYZW(i, Math.cos(a) * 2.6, 0.5 + Math.random() * 0.6, Math.sin(a) * 1.6, hard ? 0.9 : 0.55);
    }
    puffFrom.needsUpdate = puffFly.needsUpdate = true;
  };
  // A ring of light runs over the top of the amplifier after a good landing.
  const wave = new Mesh(
    new RingGeometry(0.86, 1, 64).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      side: DoubleSide,
    }),
  );
  wave.visible = false;
  scene.add(wave);
  let waved = -9;

  const actor = createActor(
    game,
    {
      land(at, hard) {
        const dust = colors[game.notes[clamp(game.at - 1, 0, game.notes.length - 1)].string];
        puff(at.x / STEPS, -at.y / STEPS, hard);
        if (hard) {
          waved = now;
          wave.position.set(at.x / STEPS, -at.y / STEPS + 0.03, 0);
          wave.material.color.set(dust);
          place.made.jet(0.35);
          const { dust: ember } = place.made;
          for (let i = 0; i < 90; i++) {
            const a = Math.random() * 6.28,
              v = 1.5 + Math.random() * 4.5;
            spark({ x: at.x, y: at.y - 3 }, 0, i % 4 ? ember : dust, {
              vx: Math.cos(a) * v,
              vz: Math.sin(a) * v * 0.8,
              vy: 1 + Math.random() * 4.6,
              fall: 9,
              life: 0.35 + Math.random() * 0.75,
              size: 0.05 + Math.random() * 0.08,
              drag: 1.1,
            });
          }
        }
        for (let i = 0; i < (hard ? 16 : 7); i++) {
          const a = Math.random() * 6.28;
          spark({ x: at.x, y: at.y - 2 }, 0, dust, {
            vx: Math.cos(a) * 2.4,
            vz: Math.sin(a) * 2.4,
            vy: 0.3 + Math.random() * 0.9,
            fall: 1,
            size: 0.22,
          });
        }
        if (hard) beat = 1;
      },
      through(ring) {
        passedRings.set(ring.note, now);
        for (let i = 0; i < 160; i++) {
          const a = (i / 160) * 6.28;
          spark({ x: ring.x, y: ring.y + Math.sin(a) * 43 }, Math.cos(a) * 0.86, '#ffcf52', {
            vx: 1 + Math.random() * 4,
            vy: Math.sin(a) * (-1.5 - Math.random() * 2.5),
            vz: Math.cos(a) * (1.5 + Math.random() * 2.5),
            life: 0.5 + Math.random() * 0.7,
            fall: 3,
            size: 0.05 + Math.random() * 0.1,
            drag: 1.5,
          });
        }
      },
      burst(at) {
        place.made.salute(now);
        place.made.jet(1);
        for (let i = 0; i < 700; i++)
          spark({ x: at.x, y: at.y - 40 }, 0, colors[i % colors.length], {
            vx: (Math.random() - 0.5) * 13,
            vy: 1.5 + Math.random() * 11,
            vz: (Math.random() - 0.5) * 9,
            life: 0.8 + Math.random() * 1.3,
            fall: 8,
            size: 0.05 + Math.random() * 0.13,
            drag: 1.3,
          });
      },
    },
    { still },
  );
  const { hero, platforms, monsters, rings, bends, stageX, end } = actor;
  const X = (x: number) => x / STEPS,
    Y = (y: number) => -y / STEPS;

  // ---- What stands along the way

  const makeAmp = ampMakerHd();
  const amps = platforms.map((platform, i) => {
    const w = platform.w / STEPS,
      made = makeAmp(w);
    made.group.position.set(X(platform.x) + w / 2, Y(platform.y), 0);
    scene.add(made.group);
    const last = i > 0 && i < game.notes.length && game.cuts.includes(i);
    const flag = last ? makeFlag() : null;
    if (flag) {
      flag.group.position.set(w / 2 - 0.28, 0, -0.45);
      made.group.add(flag.group);
    }
    return { ...made, platform, w, flag, pillars: {} as Partial<Record<WorldName, Object3D>> };
  });
  const beasts = monsters.map((one) => {
    const holder = new Group();
    holder.position.set(X(one.x), Y(one.y + 20), 0);
    scene.add(holder);
    return { one, holder, looks: {} as Partial<Record<WorldName, Beast>> };
  });
  const hoops = rings.map((one) => {
    const made = makeRing();
    made.group.position.set(X(one.x), Y(one.y), 0);
    scene.add(made.group);
    return { one, ...made };
  });
  const stage = makeStage(colors);
  stage.group.position.set(X(stageX), Y(end.y + 6), 0);
  scene.add(stage.group);
  for (const beam of stage.group.children)
    if (beam instanceof Mesh && beam.material instanceof ShaderMaterial) beam.renderOrder = 1;
  const rocker = makeRockerHd(parts);
  rocker.figure.scale.setScalar(SIZE);
  const turned = new Group();
  // He turns over around his middle, not around his feet.
  turned.add(rocker.figure);
  rocker.figure.position.y = -0.7;
  scene.add(turned);

  // ---- The firefly and the arrows for bends

  const soft = document.createElement('canvas');
  soft.width = soft.height = 64;
  const g = soft.getContext('2d')!,
    fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, '#fff');
  fade.addColorStop(0.25, 'rgba(255,255,255,.55)');
  fade.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  const halo = new CanvasTexture(soft);
  const fly = new Group();
  for (const [size, color] of [
    [1.7, '#ffb52e'],
    [0.55, '#fff6d0'],
  ] as const) {
    const sprite = new Sprite(
      new SpriteMaterial({ map: halo, color, blending: AdditiveBlending, depthWrite: false, fog: false }),
    );
    sprite.material.color.multiplyScalar(3);
    sprite.scale.setScalar(size);
    fly.add(sprite);
  }
  scene.add(fly);

  // Every bend is an arrow as in tablature: so far up, and this much of it is done.
  const arrows = bends.map((one) => {
    const arrow = makeBendArrow(
      Array.from({ length: 33 }, (_, i) => {
        const at = onBend(one, i / 32);
        return [X(at.x), Y(at.y)];
      }),
      bendMark(game.notes[one.note].bend!),
      game.notes[one.note].bend!,
    );
    scene.add(arrow.group);
    return { one, ...arrow };
  });

  // Scraps of paper rain down in the end.
  const SCRAPS = 900,
    scraps = new InstancedBufferGeometry();
  scraps.index = quad.index;
  scraps.setAttribute('position', quad.getAttribute('position'));
  const scrap = field('from', 4, SCRAPS, scraps);
  for (let i = 0; i < SCRAPS; i++)
    scrap.setXYZW(i, chance(i) * 15, chance(i + 0.3) * 9, chance(i * 1.9) * 7 - 4.5, chance(i * 3.1));
  const paper = new ShaderMaterial({
    side: DoubleSide,
    transparent: true,
    uniforms: { now: { value: 0 }, x: { value: 0 }, y: { value: 0 } },
    vertexShader: `attribute vec4 from;uniform float now,x,y;varying vec3 c;varying float a;
      void main(){float s=from.w*50.,t=now*(1.+from.w*.5),fall=max(0.,now*1.7-from.w*3.5);
      float high=from.y-fall;a=step(.0,fall)*smoothstep(-7.,-5.5,high);high=mod(high+7.,9.+7.)-7.;
      vec3 r=vec3(sin(s)+t*3.1,s*3.+t*2.3,s*7.+t*1.7);vec3 p=vec3(position.xy*vec2(.085,.05),0.);
      p.yz=mat2(cos(r.x),-sin(r.x),sin(r.x),cos(r.x))*p.yz;p.xz=mat2(cos(r.y),-sin(r.y),sin(r.y),cos(r.y))*p.xz;
      vec3 n=vec3(0.,0.,1.);n.yz=mat2(cos(r.x),-sin(r.x),sin(r.x),cos(r.x))*n.yz;n.xz=mat2(cos(r.y),-sin(r.y),sin(r.y),cos(r.y))*n.xz;
      vec3 tint=from.w<.25?vec3(1.,.07,.35):from.w<.5?vec3(.05,.45,1.):from.w<.75?vec3(1.,.55,.06):vec3(.9);
      c=tint*(.25+1.1*abs(n.z)+3.5*pow(abs(n.y),14.));
      vec3 w=p+vec3(x-5.+from.x+sin(t*1.3+s)*.35,y+4.+high,from.z+cos(t+s)*.25);gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}`,
    fragmentShader: 'varying vec3 c;varying float a;void main(){gl_FragColor=vec4(c,a);}',
  });
  const rain = new Mesh(scraps, paper);
  rain.frustumCulled = false;
  rain.visible = false;
  scene.add(rain);

  // ---- The worlds: every piece lies in the next one

  const places = new Map<WorldName, { made: Place; room: WebGLRenderTarget }>();
  const wantedPlace = (): WorldName => {
    const { land } = game.options;
    return land === 'change' ? WORLDS[game.piece % WORLDS.length] : land;
  };
  function enter(name: WorldName) {
    let found = places.get(name);
    if (!found) {
      const made = makePlace(name, live.texture);
      // Embers and the like fly through the picture and not behind it.
      made.group.traverse((one) => one.layers.set(one instanceof Points && name === 'lava' ? 0 : BEHIND));
      scene.add(made.group);
      places.set(name, (found = { made, room: pmrem.fromScene(made.around, 0.01, 0.1, 100) }));
      for (const amp of amps) {
        const pillar = (amp.pillars[name] = made.pillar(amp.w, amps.indexOf(amp)));
        pillar.position.y = -AMP_HIGH + 0.02;
        amp.group.add(pillar);
      }
      for (const { one, holder, looks } of beasts) {
        const look = (looks[name] = {
          ...makeMonsterHd(made.monster, one.note),
          pillar: made.pillar(1.15, one.note + 50),
        });
        holder.add(look.group, look.pillar);
      }
    }
    const { made, room } = found;
    for (const [key, { made: other }] of places) other.group.visible = key === name;
    for (const { pillars } of amps)
      for (const [key, pillar] of Object.entries(pillars)) pillar.visible = key === name;
    for (const { looks } of beasts)
      for (const [key, one] of Object.entries(looks)) one.group.visible = one.pillar.visible = key === name;
    scene.fog = made.fog;
    scene.environment = room.texture;
    scene.environmentIntensity = made.shine;
    for (const [light, [color, power]] of [
      [sun, made.sun],
      [rim, made.rim],
    ] as const) {
      light.color.set(color);
      light.intensity = power;
    }
    sky.color.set(made.sky[0]);
    sky.groundColor.set(made.sky[1]);
    sky.intensity = made.sky[2];
    spots.forEach((spot, i) => spot.color.set(made.spots[i][0]));
    spots[0].intensity = made.spots[0][1];
    puffLook.uniforms.tint.value.set(made.smoke);
    made.gather(LADDER[step].crowd);
    pipeline.enter(made.ground, made.floor, made.bloom, made.flare);
    return { name, made };
  }
  let step = Math.min(begin, LADDER.length - 1),
    place = enter(wantedPlace()),
    dark = 0,
    warm = false;
  const cover = { top: 0, bottom: 0 };
  let near = 0;
  let lastFrame = 0;
  let pace = { seen: -20, time: 0, stuck: 0 };
  /** Too few pictures for a while, and they become coarser. */
  function watchPace(time: number) {
    const gap = time - lastFrame;
    lastFrame = time;
    if (document.hidden) return;
    // One long pause may be anything, one after the other is this picture.
    pace.stuck = gap > 1 ? pace.stuck + 1 : 0;
    if (gap > 1 ? pace.stuck < 4 : ++pace.seen < 1) return;
    pace.time += gap;
    if (pace.time < 1.6) return;
    const mean = pace.stuck ? gap : pace.time / pace.seen;
    pace = { seen: 0, time: 0, stuck: 0 };
    if (mean <= SLOW) return;
    if (step === LADDER.length - 1) {
      if (mean > HOPELESS) onSlow?.();
      return;
    }
    onStep?.(++step);
    resize();
    pace.seen = -25;
  }

  let W = 0,
    H = 0,
    fine = 0,
    far = 13,
    zoom = 1;
  const highest = () =>
    Math.max((5.6 * H) / Math.max(200, H - cover.top - cover.bottom), 7.8 / camera.aspect);
  function resize() {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth || !clientHeight) return;
    W = clientWidth;
    H = clientHeight;
    const rung = LADDER[step],
      sharp = Math.min(window.devicePixelRatio || 1, Math.sqrt(PIXELS / (W * H))) * rung.scale;
    const wide = Math.round(W * sharp);
    fine = Math.round(H * sharp);
    renderer.setSize(wide, fine, false);
    pipeline.setSize(wide, fine, rung);
    place.made.gather(rung.crowd);
    camera.aspect = W / H;
    // As much as the flat picture shows: so high, or at least so wide.
    const high = highest();
    far = high / 2 / Math.tan(((camera.fov / 2) * Math.PI) / 180);
    // The middle of what stays free is the middle of the picture.
    camera.setViewOffset(W, H, 0, (cover.bottom - cover.top) / 2, W, H);
    camera.updateProjectionMatrix();
  }

  const spot = new Vector3(),
    backdrop = new Color();
  let saluted = -9,
    turnOf = 0;
  const view = { x: X(hero.x) + 1.8, y: Y(hero.y) };
  const before = { x: hero.x, y: hero.y };

  function showAmps(time: number, ease: number, from: number, to: number) {
    amps.forEach((amp, i) => {
      const { platform, w, group, flag } = amp,
        middle = group.position.x;
      group.visible = middle + w / 2 > from && middle - w / 2 < to;
      if (!group.visible) return;
      const { note } = platform,
        own = game.notes[note];
      const sounds = note >= 0 && game.sounding === note,
        lit = (note >= 0 && i <= game.at && game.phase !== 'demo') || sounds,
        known = game.known.has(note),
        next = i === game.at + 1 && !!game.wanted;
      const here = i === game.at && !hero.flies;
      amp.show(
        own ? (known ? noteName(own.midi + (own.bend ?? 0)) : '?') : null,
        lit ? (sounds ? '#ffe9ad' : colors[own.string]) : null,
        sounds ? 1.5 : here ? 0.35 + beat * 0.8 : 0.1,
        next,
        ease,
      );
      // The amplifier gives way a little under the rocker and trembles while it sounds.
      const press = here ? hero.squash * 0.09 : 0,
        hum = sounds && !still ? Math.sin(time * 70) * 0.012 : 0;
      group.position.y = Y(platform.y) - press + hum;
      flag?.update(time, game.at >= i && game.phase !== 'demo', ease);
    });
    amps[0].halo.color.set('#fff2cf').multiplyScalar(1.3 + Math.sin(time * 6) * 0.7);
  }
  function showThings(time: number, from: number, to: number) {
    for (const { one, holder, looks } of beasts) {
      holder.visible = holder.position.x > from - 1 && holder.position.x < to + 1;
      if (!holder.visible) continue;
      const bite = time - (actor.bites.get(one.note) ?? -9);
      looks[place.name]!.update(
        time,
        game.at === one.note && game.phase !== 'demo',
        game.at > one.note && game.phase !== 'demo',
        bite < 0.5 ? Math.sin(bite * 6.3) * 0.75 : 0,
        X(hero.x) - holder.position.x,
        Y(hero.y) + 0.8 - holder.position.y,
      );
    }
    for (const { one, group, update } of hoops) {
      group.visible = group.position.x > from - 1 && group.position.x < to + 1;
      if (group.visible)
        update(
          time,
          game.at === one.note && !!game.wanted,
          game.at > one.note && game.phase !== 'demo',
          time - (passedRings.get(one.note) ?? -9),
          Math.atan2(camera.position.x - group.position.x, camera.position.z),
        );
    }
    stage.group.visible = to > X(stageX);
    if (stage.group.visible) stage.update(time, actor.party > 0, still);
  }
  return {
    cover,
    move(move) {
      now = performance.now() / 1000;
      actor.move(move);
    },
    resize,
    render(at) {
      const time = at / 1000,
        passed = actor.update(time),
        ease = Math.min(1, passed * 10);
      now = time;
      if (!W) return { busy: false };
      watchPace(time);
      beat = Math.max(0, beat - passed * 2.6);

      // From one world to the next through the dark.
      const wanted = wantedPlace();
      if (wanted !== place.name) {
        dark = still ? 1 : Math.min(1, dark + passed / FADE);
        if (dark === 1) {
          place = enter(wanted);
          pace = { seen: -12, time: 0, stuck: 0 };
        }
      } else dark = Math.max(0, dark - passed / FADE);
      const { made } = place;

      const { ahead } = game;
      const seen = ahead.length
        ? standing(
            platforms[(ahead.filter((stop) => stop.at / 1000 <= time + 0.2).pop() ?? ahead[0]).note + 1],
          )
        : hero;
      const high = highest();
      const party = actor.party > 0;
      const goal = platforms[ahead.length ? 0 : game.at + 1];
      // Further away for a leap that would not fit in.
      const needed = goal && !party && !ahead.length ? Math.abs(goal.y - seen.y) / STEPS + 4.2 : 0;
      zoom += (Math.max(1, needed / high) - zoom) * Math.min(1, passed * 3);
      near += ((party ? 0.62 : 0) - near) * Math.min(1, passed * 1.8);
      const away = far * zoom * (1 - near * 0.55),
        wide = (high * zoom * camera.aspect) / 2;
      view.x +=
        (X(seen.x) + (party ? 0.2 : wide * (1 - near) * (W < 600 ? 0.28 : 0.34)) + near * 0.15 - view.x) *
        Math.min(1, passed * 4.5);
      // Between here and the next platform, so that a wide leap is seen as a whole.
      const middle =
        goal && !party && !ahead.length ? seen.y + clamp(goal.y - seen.y, -130, 130) * 0.45 : seen.y;
      view.y += (Y(middle) - view.y) * Math.min(1, passed * 3);
      const shake = still ? 0 : Math.sin(time * 70) * actor.shake * 0.1;
      // A little from behind and above: deep, and yet the heights of the notes stay clear to see.
      // Close up it moves around him a little.
      const orbit = near * (still ? 0 : Math.sin(time * 0.35) * 0.42);
      camera.position.set(
        view.x - away * (0.16 - orbit) + shake,
        view.y + 0.55 + near * 0.35 + away * (0.1 - near * 0.05),
        away * 0.98 * Math.cos(orbit),
      );
      camera.lookAt(view.x + shake, view.y + 0.55 + near * 0.35, 0);
      camera.updateMatrixWorld();
      const from = view.x - wide - 2.5,
        to = view.x + wide + 2.5;

      sun.target.position.set(view.x, view.y, 0);
      sun.position.set(...made.sun[2]).add(sun.target.position);
      rim.target.position.copy(sun.target.position);
      rim.position.set(...made.rim[2]).add(rim.target.position);
      const sway = still ? 0 : time;
      const [follow, left, right] = spots;
      follow.target.position.lerp(
        spot.set(X(hero.x), Y(hero.y) + 0.7, 0),
        still ? 1 : Math.min(1, passed * 7),
      );
      follow.position.set(view.x - 6, view.y + 9.5, 10);
      left.position.set(view.x - 5.5 + Math.sin(sway * 0.23) * 1.5, view.y + 8.5, -10);
      left.target.position.set(view.x + 0.5 + Math.sin(sway * 0.5) * 2.4, view.y - 1, 1.5);
      right.position.set(view.x + 7.5 + Math.sin(sway * 0.19 + 1) * 1.5, view.y + 9, -9.5);
      right.target.position.set(view.x + Math.sin(sway * 0.43 + 2) * 2.4, view.y - 1, 1.5);
      left.intensity = made.spots[1][1] * (1 + beat * 0.9);
      right.intensity = made.spots[2][1] * (1 + beat * 0.9);
      showAmps(time, ease, from, to);
      showThings(time, from, to);

      const vx = (hero.x - before.x) / STEPS / Math.max(passed, 0.001),
        vy = -(hero.y - before.y) / STEPS / Math.max(passed, 0.001);
      before.x = hero.x;
      before.y = hero.y;
      const falls = game.phase === 'fall';
      rocker.pose(
        {
          time,
          runs: hero.runs && !hero.flies,
          flies: hero.flies,
          floats: hero.floats,
          teeters: hero.teeters && !still,
          falls,
          rocks: party && !hero.flies,
          vx: passed ? vx : 0,
          vy: passed ? vy : 0,
        },
        passed,
      );
      turned.position.set(X(hero.x), Y(hero.y) + 0.7, party ? 0.3 : 0.1);
      turned.rotation.z = -hero.turn;
      turned.scale.set(1 + hero.squash * 0.14, 1 - hero.squash * 0.2, 1 + hero.squash * 0.14);
      turned.position.y -= hero.squash * 0.12;
      if (hero.flies && !falls && !still && passed && chance(time * 60) < 1.8)
        spark({ x: hero.x - 6, y: hero.y - 26 }, 0.1, colors[game.notes[Math.max(0, game.at - 1)].string], {
          vx: -vx * 0.1,
          vy: 0,
          vz: 0,
          fall: 1.5,
          life: 0.55,
          size: 0.13,
        });
      if (party && !still && chance(time * 91) < 0.6)
        spark(
          { x: stageX + 30 + Math.random() * 230, y: end.y - 190 },
          -1 + Math.random() * 2,
          colors[Math.floor(Math.random() * colors.length)],
          { vy: 0, vx: (Math.random() - 0.5) * 0.8, vz: 0, fall: 1.1, life: 2.4, size: 0.2 },
        );

      const light = actor.firefly(time);
      fly.visible = !!light;
      if (light) {
        fly.position.set(X(light.x), Y(light.y) + 0.45, 0.15);
        fly.scale.setScalar(1 + Math.sin(time * 18) * 0.08);
        if (passed && !still)
          spark({ x: light.x, y: light.y - 22 }, 0.15, '#ffc24a', {
            vx: 0,
            vy: 0.2,
            vz: 0,
            fall: 1,
            life: 0.45,
            size: 0.3,
          });
      }
      // The light of the firefly, else of the amplifier he stands on.
      const note = game.notes[Math.max(0, game.at - 1)];
      if (light) glow.color.set('#ffc24a');
      else glow.color.set(colors[note.string]);
      glow.intensity = light ? 9 : game.at > 0 ? 2 + beat * 9 : 0;
      glow.position.set(
        light ? fly.position.x : X(hero.x),
        light ? fly.position.y : Y(platforms[game.at].y) - 0.5,
        light ? 0.8 : 1.4,
      );

      for (const { one, group, update } of arrows) {
        const x = X(one.x);
        group.visible = x + one.long / STEPS > from && x < to;
        if (!group.visible) continue;
        const own = game.notes[one.note],
          done = game.at > one.note && game.phase !== 'demo';
        const on = hero.floats && game.at === one.note;
        update(
          time,
          game.at === one.note && !!game.wanted && !on,
          done ? 1 : on ? game.bent / own.bend! : 0,
          ease,
        );
      }
      sparkLook.uniforms.now.value = puffLook.uniforms.now.value = time;
      const since = time - waved;
      wave.visible = since < 0.55;
      if (wave.visible) {
        wave.scale.setScalar(0.3 + 2.2 * (1 - (1 - since / 0.55) ** 2));
        wave.material.opacity = (1 - since / 0.55) * 0.9;
      }
      rain.visible = party && !still;
      if (rain.visible) {
        paper.uniforms.now.value = time - actor.party;
        paper.uniforms.x.value = view.x;
        paper.uniforms.y.value = view.y;
        if (time - saluted > 3.4) {
          saluted = time;
          place.made.salute(time);
          place.made.jet(0.9);
        }
      }
      made.update(time, still ? 0 : passed, camera, still ? 0 : beat, fine / 2 / Math.tan(0.279));
      // The picture for the screens, every third time.
      if (made.screens && turnOf++ % 3 === 0) {
        reporter.position.set(X(hero.x) + 2.3, Y(hero.y) + 0.9, 4);
        reporter.lookAt(X(hero.x), Y(hero.y) + 0.95, 0);
        scene.background = backdrop.set(made.screens);
        renderer.setRenderTarget(live);
        renderer.render(scene, reporter);
      }
      const draw = ({ exposure, spots: [[, , a], [, , b], [, , c]] }: Place) =>
        pipeline.render(time, exposure * (1 - dark), actor.shake, [
          a,
          b * (1 + beat * 0.6),
          c * (1 + beat * 0.6),
        ]);
      if (!warm) {
        // The graphics card gets to know the other worlds now and not in the middle of the game.
        warm = true;
        if (game.options.land === 'change') {
          const { name } = place;
          for (const other of WORLDS) if (other !== name) draw(enter(other).made);
          place = enter(name);
        }
        pace = { seen: -20, time: 0, stuck: 0 };
      }
      draw(made);
      return { busy: true };
    },
    dispose() {
      scene.traverse((one) => {
        if (!(one instanceof Mesh || one instanceof Points || one instanceof Sprite)) return;
        one.geometry.dispose();
        for (const material of [one.material].flat()) {
          for (const value of Object.values(material)) if (value instanceof CanvasTexture) value.dispose();
          material.dispose();
        }
      });
      pipeline.dispose();
      live.dispose();
      for (const { room } of places.values()) room.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}
