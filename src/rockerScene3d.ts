/**
 * The jump game in 3D, still played from the side: figures from rockerModels.ts in one of the worlds
 * of rockerWorlds.ts. Where a device is too slow for it, the picture makes itself simpler.
 */
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  PointLight,
  Points,
  Scene,
  ShaderMaterial,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  HalfFloatType,
  type Object3D,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { stringColors } from './laneData';
import { bendMark, chance, createActor, onBend, type Point } from './rockerActor';
import {
  AMP_DEEP,
  AMP_HIGH,
  ampMaker,
  makeBendArrow,
  makeFlag,
  makeMonster,
  makeRing,
  makeRocker,
  makeStage,
  severalPillars,
} from './rockerModels';
import { makeBeats } from './rockerBeats';
import { createNames, createNameSheet } from './rockerNames';
import type { RockerScene } from './rockerScene';
import type { RockerGame } from './rockerState';
import { makeWorld, WORLDS, type World, type WorldName } from './rockerWorlds';

/** Steps of rockerActor.ts in a unit. */
const STEPS = 50;
const SIZE = 1.28;
const MOST = 320;
const FADE = 0.28;
/** How far the world behind is out of focus (part of the height). */
const BLUR = 0.011;
/** Seconds between the pictures a device should manage, and how long it is watched. */
const SLOW = 1 / 27;
const WATCHED = 70;

type Spark = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fall: number;
  at: number;
  life: number;
  size: number;
  color: Color;
};

/** 3: glow, shadows, sharp; 2: no glow; 1: no shadows either, and coarser. */
export type Quality = 1 | 2 | 3;

export function createRockerScene3d(
  canvas: HTMLCanvasElement,
  game: RockerGame,
  {
    still,
    quality: begin = 3,
    onQuality,
  }: { still: boolean; quality?: Quality; onQuality?: (to: Quality) => void },
): RockerScene & { dispose(): void } {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const scene = new Scene();
  const camera = new PerspectiveCamera(32, 1, 0.5, 420);
  const pmrem = new PMREMGenerator(renderer);
  const room = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = room.texture;
  const sun = new DirectionalLight(),
    rim = new DirectionalLight(),
    sky = new HemisphereLight(),
    glow = new PointLight('#fff', 0, 5, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 7, bottom: -7, near: 1, far: 40 });
  scene.add(sun, sun.target, rim, rim.target, sky, glow);

  // The world behind is drawn on its own, small and out of focus: the eye stays on the way, and the
  // device has less to do.
  const BEHIND = 1;
  for (const light of [sun, rim, sky, glow]) light.layers.enable(BEHIND);
  const sheets = [0, 1].map(() => new WebGLRenderTarget(4, 4, { type: HalfFloatType }));
  const blur = new FullScreenQuad(
    new ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: { map: { value: sheets[0].texture }, step: { value: new Vector2() } },
      vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: `uniform sampler2D map;uniform vec2 step;varying vec2 u;void main(){vec3 c=vec3(0.);float n=0.;
        for(int i=0;i<24;i++){float k=(float(i)+.5)/24.;float a=float(i)*2.39996;
        vec3 p=min(texture2D(map,u+vec2(cos(a),sin(a))*sqrt(k)*step).rgb,vec3(4.));float w=1.+dot(p,vec3(.3));c+=p*w;n+=w;}
        gl_FragColor=vec4(c/n,1.);}`,
    }),
  );
  function drawBehind() {
    scene.background = null;
    renderer.shadowMap.autoUpdate = false;
    camera.layers.set(BEHIND);
    renderer.setRenderTarget(sheets[0]);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(sheets[1]);
    blur.render(renderer);
    renderer.setRenderTarget(null);
    camera.layers.set(0);
    renderer.shadowMap.autoUpdate = true;
    scene.background = sheets[1].texture;
  }

  let quality = begin;
  const composer = new EffectComposer(renderer);
  const bloom = new UnrealBloomPass(new Vector2(256, 256), 0.4, 0.5, 0.9);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const colors = stringColors(game.solo.strings.length);
  let sparks: Spark[] = [];
  let now = 0,
    beat = 0;
  const passedRings = new Map<number, number>();
  const spark = (at: Point, z: number, color: string, more: Partial<Spark> = {}) => {
    if (sparks.length >= MOST) return;
    sparks.push({
      x: at.x / STEPS,
      y: -at.y / STEPS,
      z,
      vx: (Math.random() - 0.5) * 2.6,
      vy: Math.random() * 2,
      vz: (Math.random() - 0.5) * 2.6,
      fall: 5,
      at: now,
      life: 0.5,
      size: 0.16,
      color: new Color(color),
      ...more,
    });
  };
  const actor = createActor(
    game,
    {
      land(at, hard) {
        const { dust } = world.made;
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
        for (let i = 0; i < 34; i++) {
          const a = (i / 34) * 6.28;
          spark({ x: ring.x, y: ring.y + Math.sin(a) * 43 }, Math.cos(a) * 0.86, '#ffcf52', {
            vx: 1 + Math.random() * 2,
            vy: Math.sin(a) * -2.4,
            vz: Math.cos(a) * 2.4,
            life: 0.8,
            fall: 3,
          });
        }
      },
      burst(at) {
        for (let i = 0; i < 70; i++)
          spark({ x: at.x, y: at.y - 40 }, 0, colors[i % colors.length], {
            vx: (Math.random() - 0.5) * 7,
            vy: 1.5 + Math.random() * 6,
            vz: (Math.random() - 0.5) * 5,
            life: 1.3,
            fall: 8,
            size: 0.2,
          });
      },
    },
    { still },
  );
  const { hero, platforms, rests, monsters, rings, bends, stageX, end } = actor;
  const X = (x: number) => x / STEPS,
    Y = (y: number) => -y / STEPS;

  // ---- What stands along the way

  const makeAmp = ampMaker();
  const amps = [...platforms, ...rests.filter((rest) => rest.w > 0)].map((platform, i) => {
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
    return {
      one,
      holder,
      looks: {} as Partial<Record<WorldName, ReturnType<typeof makeMonster> & { pillar: Group }>>,
    };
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
  const beats = makeBeats(actor.track, STEPS, AMP_DEEP);
  scene.add(beats.group);
  const names = createNames(game, actor),
    sheet = createNameSheet(),
    place = new Vector3();
  const spotOf = ({ x, y }: Point): Point => {
    place.set(X(x), Y(y), 0.3).project(camera);
    return { x: ((place.x + 1) / 2) * W, y: ((1 - place.y) / 2) * H };
  };
  const rocker = makeRocker();
  rocker.figure.scale.setScalar(SIZE);
  const turned = new Group();
  // He turns over around his middle, not around his feet.
  turned.add(rocker.figure);
  rocker.figure.position.y = -0.7;
  scene.add(turned);

  // ---- The firefly, the gauge for a bend and the sparks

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
    sprite.material.color.multiplyScalar(1.6);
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

  const dots = new BufferGeometry(),
    spots = new Float32Array(MOST * 3),
    tints = new Float32Array(MOST * 4),
    sizes = new Float32Array(MOST);
  dots.setAttribute('position', new BufferAttribute(spots, 3));
  dots.setAttribute('tint', new BufferAttribute(tints, 4));
  dots.setAttribute('size', new BufferAttribute(sizes, 1));
  const cloud = new Points(
    dots,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { scale: { value: 1 } },
      vertexShader: `attribute vec4 tint;attribute float size;uniform float scale;varying vec4 c;void main(){c=tint;
        vec4 v=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*v;gl_PointSize=size*scale/-v.z;}`,
      fragmentShader: `varying vec4 c;void main(){float r=length(gl_PointCoord-.5);
        gl_FragColor=vec4(c.rgb*(1.+smoothstep(.22,.0,r)*1.5),c.a*smoothstep(.5,.12,r));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`,
    }),
  );
  cloud.frustumCulled = false;
  scene.add(cloud);

  // ---- The worlds: every piece lies in the next one

  const made = new Map<WorldName, World>();
  const wantedWorld = (): WorldName => {
    const { land } = game.options;
    return land === 'change' ? WORLDS[game.piece % WORLDS.length] : land;
  };
  const open = (name: WorldName) => {
    let found = made.get(name);
    if (!found) {
      made.set(name, (found = makeWorld(name)));
      found.group.traverse((one) => one.layers.set(BEHIND));
      scene.add(found.group);
    }
    return { name, made: found };
  };
  function enter(name: WorldName) {
    for (const other of made.values()) other.group.visible = false;
    const next = open(name),
      { made: look } = next;
    look.group.visible = true;
    scene.fog = look.fog;
    renderer.setClearColor(look.fog.color);
    sun.color.set(look.sun[0]);
    sun.intensity = look.sun[1];
    rim.color.set(look.rim[0]);
    rim.intensity = look.rim[1];
    sky.color.set(look.sky[0]);
    sky.groundColor.set(look.sky[1]);
    sky.intensity = look.sky[2];
    scene.environmentIntensity = look.shine;
    [bloom.strength, bloom.radius, bloom.threshold] = look.bloom;
    for (const amp of amps)
      for (const [key, pillar] of Object.entries(amp.pillars)) pillar.visible = key === name;
    for (const beast of beasts)
      for (const [key, one] of Object.entries(beast.looks))
        one.group.visible = one.pillar.visible = key === name;
    return next;
  }
  let world = enter(wantedWorld());
  let dark = 0;

  function simpler() {
    if (quality === 1) return;
    quality = (quality - 1) as Quality;
    onQuality?.(quality);
    resize();
  }
  let quick = false,
    lastFrame = 0;
  /** What was measured since the last judgement: pictures, late ones, seconds. */
  let pace = { seen: 0, late: 0, time: 0 };
  /** Too many late pictures, and the picture becomes simpler. */
  function watchPace(time: number) {
    const gap = time - lastFrame;
    lastFrame = time;
    // Standing around draws fewer pictures on purpose, and the first ones of a world take longer.
    if (!quick || gap > 1.5 || document.hidden || ++pace.seen < 0) return;
    pace.time += gap;
    if (gap > SLOW) pace.late++;
    if (pace.seen < WATCHED && pace.time < 2.5) return;
    if (pace.late > pace.seen * 0.45) simpler();
    pace = { seen: -5, late: 0, time: 0 };
  }

  let W = 0,
    H = 0,
    far = 13,
    zoom = 1;
  const cover = { top: 0, bottom: 0 };
  /** How high the whole picture is, so that enough shows where the controls leave it free. */
  const highest = () =>
    Math.max((5.9 * H) / Math.max(200, H - cover.top - cover.bottom), 7.8 / camera.aspect);
  function resize() {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth || !clientHeight) return;
    W = clientWidth;
    H = clientHeight;
    const sharp = Math.min(quality === 3 ? 1.75 : quality === 2 ? 1.4 : 1, window.devicePixelRatio || 1);
    renderer.setPixelRatio(sharp);
    renderer.setSize(W, H, false);
    composer.setPixelRatio(sharp);
    composer.setSize(W, H);
    // Half as sharp is enough for a glow.
    bloom.setSize((W * sharp) / 2, (H * sharp) / 2);
    const small = Math.min(1, 460 / H) * (quality > 1 ? 1 : 0.7);
    sheets[0].setSize(W * small, H * small);
    sheets[1].setSize(W * small, H * small);
    (blur.material as ShaderMaterial).uniforms.step.value.set((BLUR * H) / W, BLUR);
    const shadows = quality > 1;
    if (renderer.shadowMap.enabled !== shadows) {
      renderer.shadowMap.enabled = shadows;
      sun.castShadow = shadows;
      scene.traverse((one) => {
        if (one instanceof Mesh) for (const m of [one.material].flat()) m.needsUpdate = true;
      });
    }
    camera.aspect = W / H;
    // As much as the flat picture shows: so high, or at least so wide.
    const high = highest();
    far = high / 2 / Math.tan(((camera.fov / 2) * Math.PI) / 180);
    // The middle of what stays free is the middle of the picture.
    camera.setViewOffset(W, H, 0, (cover.bottom - cover.top) / 2, W, H);
    camera.updateProjectionMatrix();
    cloud.material.uniforms.scale.value = (H * sharp) / 2 / Math.tan(((camera.fov / 2) * Math.PI) / 180);
  }

  const view = { x: X(hero.x) + 1.8, y: Y(hero.y) };
  const before = { x: hero.x, y: hero.y };

  function showAmps(time: number, ease: number, from: number, to: number) {
    amps.forEach((amp, i) => {
      const { platform, w, group, flag, pillars } = amp,
        middle = group.position.x;
      group.visible = middle + w / 2 > from && middle - w / 2 < to;
      if (!group.visible) return;
      if (!pillars[world.name]) {
        const pillar = severalPillars(w, i, (wide, seed) => world.made.pillar(wide, seed));
        pillar.position.y = -AMP_HIGH + 0.02;
        group.add(pillar);
        pillars[world.name] = pillar;
      }
      const note = i < platforms.length ? platform.note : -1,
        own = game.notes[note];
      const sounds = note >= 0 && game.sounding === note,
        lit = (note >= 0 && i <= game.at && game.phase !== 'demo') || sounds,
        next = i === game.at + 1 && !!game.wanted;
      const here = i === game.at && !hero.flies;
      amp.show(
        game.missed.has(note) && !sounds
          ? '#ff1f2e'
          : lit || own?.dead
            ? sounds
              ? '#ffe9ad'
              : colors[own.string]
            : null,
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
      let look = looks[world.name];
      if (!look) {
        const pillar = world.made.pillar(1.15, one.note + 50);
        look = looks[world.name] = { ...makeMonster(world.made.monster, one.note), pillar };
        holder.add(look.group, pillar);
      }
      const bite = time - (actor.bites.get(one.note) ?? -9);
      look.update(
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
  function showSparks(time: number) {
    sparks = sparks.filter((one) => time - one.at < one.life);
    sparks.forEach((one, i) => {
      const age = Math.max(0, time - one.at),
        left = 1 - age / one.life;
      spots[i * 3] = one.x + one.vx * age;
      spots[i * 3 + 1] = one.y + one.vy * age - (one.fall * age * age) / 2;
      spots[i * 3 + 2] = one.z + one.vz * age;
      one.color.toArray(tints, i * 4);
      tints[i * 4 + 3] = left * 0.9;
      sizes[i] = one.size * (0.5 + left * 0.5);
    });
    dots.setDrawRange(0, sparks.length);
    for (const name of ['position', 'tint', 'size']) dots.getAttribute(name).needsUpdate = true;
  }

  return {
    move(move) {
      now = performance.now() / 1000;
      actor.move(move);
    },
    resize,
    cover,
    render(at) {
      const time = at / 1000,
        passed = actor.update(time),
        ease = Math.min(1, passed * 10);
      now = time;
      if (!W) return { busy: false };
      watchPace(time);
      beat = Math.max(0, beat - passed * 2.6);

      // From one world to the next through the dark.
      const wanted = wantedWorld();
      if (wanted !== world.name) {
        dark = still ? 1 : Math.min(1, dark + passed / FADE);
        if (dark === 1) {
          world = enter(wanted);
          pace = { seen: -8, late: 0, time: 0 };
        }
      } else dark = Math.max(0, dark - passed / FADE);
      renderer.toneMappingExposure = world.made.exposure * (1 - dark);

      const { seen } = actor;
      const high = highest();
      const party = actor.party > 0;
      const front = W < 600 ? 0.28 : 0.34;
      const aim = actor.look(
        passed,
        ((high * Math.max(200, H - cover.top - cover.bottom)) / H) * STEPS,
        ((high * camera.aspect * (1 + front)) / 2) * STEPS,
      );
      zoom = aim.zoom;
      const away = far * zoom,
        wide = (high * zoom * camera.aspect) / 2;
      // Along with the clock, so that the picture runs evenly.
      view.x += actor.rolled / STEPS;
      view.x += (X(seen.x) + (party ? 0.3 : wide * front) - view.x) * Math.min(1, passed * 4.5);
      view.y = Y(aim.y) - 0.55;
      const shake = still ? 0 : Math.sin(time * 70) * actor.shake * 0.1;
      // A little from behind and above: deep, and yet the heights of the notes stay clear to see.
      camera.position.set(view.x - away * 0.16 + shake, view.y + 0.55 + away * 0.1, away * 0.98);
      camera.lookAt(view.x + shake, view.y + 0.55, 0);
      camera.updateMatrixWorld();
      const from = view.x - wide - 2.5,
        to = view.x + wide + 2.5;

      const { sun: main, rim: back } = world.made;
      sun.target.position.set(view.x, view.y, 0);
      sun.position.set(...main[2]).add(sun.target.position);
      rim.target.position.copy(sun.target.position);
      rim.position.set(...back[2]).add(rim.target.position);

      showAmps(time, ease, from, to);
      showThings(time, from, to);
      beats.update(view.y + 0.55, actor.head, zoom);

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
      if (hero.flies && !falls && !still && passed && chance(time * 60) < 0.8)
        spark({ x: hero.x - 6, y: hero.y - 26 }, 0.1, colors[game.notes[Math.max(0, game.at - 1)].string], {
          vx: -vx * 0.1,
          vy: 0,
          vz: 0,
          fall: 1.5,
          life: 0.55,
          size: 0.24,
        });
      if (party && !still && chance(time * 91) < 0.25)
        spark(
          { x: stageX + 30 + Math.random() * 230, y: end.y - 190 },
          -1 + Math.random() * 2,
          colors[Math.floor(Math.random() * colors.length)],
          { vy: 0, vx: (Math.random() - 0.5) * 0.8, vz: 0, fall: 1.1, life: 2.4, size: 0.2 },
        );

      const light = actor.firefly;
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
      showSparks(time);
      world.made.update(time, camera, still ? 0 : beat);
      drawBehind();
      if (quality === 3) composer.render(passed);
      else renderer.render(scene, camera);
      sheet.render(renderer, names(spotOf, W, H, passed), W, H, 1 - dark);
      quick = actor.busy || sparks.length > 0 || dark > 0 || wanted !== world.name;
      return { busy: quick };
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
      for (const sheet of sheets) sheet.dispose();
      blur.material.dispose();
      blur.dispose();
      sheet.dispose();
      composer.dispose();
      bloom.dispose();
      room.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}
