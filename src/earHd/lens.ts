/** Lights with shadows, sparks and the lens of a film camera for the guitar flight (rockerHd/pipeline.ts). */
import {
  NormalBlending,
  NoToneMapping,
  PCFSoftShadowMap,
  PointLight,
  SpotLight,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { createLadder, type LadderOptions } from '../rockerHd/ladder';
import { createPipeline } from '../rockerHd/pipeline';
import { createSparks } from '../rockerHd/sparks';
import type { WorldHd } from './worlds';

export type Shot = {
  /** Seconds. */
  time: number;
  /** What the camera looks at, and the ship. */
  x: number;
  ship: [number, number];
  /** 0…1: how loud one plays; the flash of a hit; how much it tumbles. */
  power: number;
  flash: number;
  kick: number;
  still: boolean;
};

export function prepare(renderer: WebGLRenderer) {
  renderer.toneMapping = NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.setPixelRatio(1);
}

export function createLens(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  world: WorldHd,
  options: LadderOptions,
) {
  const { sun } = world;
  const spots = world.spots.map(([color], i) => new SpotLight(color, 1, 44, i ? 0.3 : 0.2, 0.5, 2)),
    glow = new PointLight(world.ship.light, 0, 5, 1.7);
  for (const light of [sun, ...spots]) {
    light.castShadow = true;
    light.shadow.mapSize.set(light === sun ? 2048 : 1024, light === sun ? 2048 : 1024);
    light.shadow.bias = light === sun ? -0.0005 : -0.0002;
    light.shadow.normalBias = 0.012;
  }
  Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 7, bottom: -7, near: 1, far: 40 });
  for (const spot of spots) {
    Object.assign(spot.shadow.camera, { near: 2, far: 34 });
    scene.add(spot, spot.target);
  }
  scene.add(glow);
  const pipeline = createPipeline(renderer, scene, camera, spots);
  pipeline.enter(world.ground, world.floor, world.bloom, world.flare, { blur: world.blur, all: true });
  let now = 0,
    W = 0,
    H = 0;
  const sparks = createSparks(scene, () => now, world.bright ? NormalBlending : undefined);
  const ladder = createLadder(options, () => resize(W, H));
  function resize(wide: number, high: number) {
    W = wide;
    H = high;
    const [w, h] = ladder.pixels(W, H);
    renderer.setSize(w, h, false);
    pipeline.setSize(w, h, ladder.rung);
  }
  return {
    resize,
    /** Sparks around a ring at the gate. */
    burst(x: number, y: number, radius: number, color: string) {
      for (let i = 0; i < 190; i++) {
        const a = (i / 190) * Math.PI * 2,
          out = 0.6 + Math.random() * 2.6;
        sparks.add(x, y + Math.sin(a) * radius, Math.cos(a) * radius, i % 5 ? color : '#ffffff', {
          vx: 0.5 + Math.random() * 3.4,
          vy: Math.sin(a) * out,
          vz: Math.cos(a) * out,
          fall: 0.8,
          life: 0.35 + Math.random() * 0.75,
          size: 0.03 + Math.random() * 0.07,
          drag: 1.8,
        });
      }
    },
    render({ time, x, ship, power, flash, kick, still }: Shot) {
      const passed = Math.min(0.1, time - now);
      now = time;
      ladder.watch(time);
      const [sx, sy] = ship,
        sway = still ? 0 : time;
      sun.target.position.set(x, 2.5, 0);
      sun.position.set(...world.from).add(sun.target.position);
      const [follow, left, right] = spots;
      follow.target.position.set(sx, sy, 0);
      follow.position.set(sx - 3.5, sy + 7, 8);
      left.position.set(x - 7 + Math.sin(sway * 0.23) * 1.2, 11, -9);
      left.target.position.set(x - 1 + Math.sin(sway * 0.5) * 2, 1.5, 1);
      right.position.set(x + 7 + Math.sin(sway * 0.19 + 1) * 1.2, 11.5, -9);
      right.target.position.set(x + 2 + Math.sin(sway * 0.43 + 2) * 2, 1.5, 1);
      const beat = 0.75 + power * 0.5;
      spots.forEach((spot, i) => (spot.intensity = world.spots[i][1] * (i ? beat : 1)));
      glow.position.set(sx - 0.5, sy - 0.1, 0.5);
      glow.intensity = 0.5 + power * 1.6 + flash * 9;
      // Sparks from the engines while it sounds.
      if (!still && power > 0.45 && passed > 0 && Math.random() < passed * 70 * power)
        sparks.add(sx - 0.34, sy + (Math.random() - 0.5) * 0.06, Math.random() * 0.2, world.ship.flame, {
          vx: -1.6 - Math.random() * 1.6,
          vy: (Math.random() - 0.5) * 0.5,
          vz: (Math.random() - 0.5) * 0.5,
          fall: 0,
          life: 0.3 + Math.random() * 0.4,
          size: 0.03,
          drag: 1,
        });
      sparks.update();
      pipeline.render(
        time,
        world.exposure,
        kick,
        world.spots.map(([, , haze], i) => haze * (i ? beat : 1)),
      );
    },
    dispose() {
      pipeline.dispose();
      for (const light of [sun, ...spots]) light.dispose();
      world.dispose();
    },
  };
}
