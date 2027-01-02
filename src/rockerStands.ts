/**
 * What the rocker runs on in 3D: an amplifier of the usual size where a note begins, and behind it a
 * footbridge as long as the note sounds, built as the world around it. The simple and the high
 * graphics share them; each brings its own amplifiers, pillars and surfaces.
 */
import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { stringColors } from './laneData';
import { chance, clamp, type Actor } from './rockerActor';
import { chordOf } from './rockerChords';
import { AMP_HIGH, LEAST_AMP, makeFlag } from './rockerModels';
import { pedalMaker } from './rockerPedal';
import type { RockerGame } from './rockerState';
import { partsOf } from './rockerTrack';
import type { WorldName } from './rockerWorlds';

/** A group far off the picture costs nothing: a whole song has thousands of them. */
export function aside<T extends Object3D>(group: T): T {
  group.visible = false;
  group.updateMatrixWorld = function (force) {
    if (this.visible) Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  return group;
}

type Amp = {
  group: Group;
  halo: MeshBasicMaterial;
  show(color: string | null, loud: number, next: boolean, ease: number): void;
};
export type Surface = 'wood' | 'rock' | 'steel';

/** How deep a footbridge is, and how high its edge with the light. */
export const BRIDGE_DEEP = 0.86;
const EDGE = 0.07;

function tinted(shape: BufferGeometry, color: string, light: number) {
  const { r, g, b } = new Color(color).multiplyScalar(light);
  const count = shape.getAttribute('position').count;
  shape.setAttribute(
    'color',
    new Float32BufferAttribute(Array.from({ length: count }, () => [r, g, b]).flat(), 3),
  );
  return shape;
}
/** From 0 to `long`, its top at the height 0. */
const BRIDGES: Record<WorldName, { surface: Surface; build(long: number, seed: number): BufferGeometry[] }> =
  {
    // Boards on two beams.
    canyon: {
      surface: 'wood',
      build(long, seed) {
        const many = Math.max(1, Math.round(long / 0.27)),
          each = long / many;
        const boards = Array.from({ length: many }, (_, i) =>
          tinted(
            new BoxGeometry(each - 0.025, 0.075, BRIDGE_DEEP - chance(seed + i * 1.7) * 0.09)
              .rotateY((chance(seed * 2 + i) - 0.5) * 0.035)
              .translate((i + 0.5) * each, -0.0375, (chance(seed + i * 3.1) - 0.5) * 0.05),
            '#a8683a',
            0.72 + chance(seed + i * 5.3) * 0.5,
          ),
        );
        for (const z of [-0.27, 0.27])
          boards.push(
            tinted(new BoxGeometry(long, 0.13, 0.11).translate(long / 2, -0.14, z), '#70401f', 0.9),
          );
        return boards;
      },
    },
    // Slabs of basalt, one beside the other.
    lava: {
      surface: 'rock',
      build(long, seed) {
        const many = Math.max(1, Math.round(long / 0.52)),
          each = long / many;
        return Array.from({ length: many }, (_, i) => {
          const high = 0.2 + chance(seed + i * 2.3) * 0.16;
          return tinted(
            new CylinderGeometry(0.5, 0.42, high, 6)
              .rotateY(Math.PI / 6)
              .scale((each - 0.02) / 0.866, 1, BRIDGE_DEEP)
              .translate((i + 0.5) * each, -high / 2, 0),
            '#544653',
            0.7 + chance(seed + i * 4.1) * 0.5,
          );
        });
      },
    },
    // A truss of the stage with a deck on it.
    night: {
      surface: 'steel',
      build(long) {
        const parts = [
          tinted(
            new BoxGeometry(long, 0.035, BRIDGE_DEEP - 0.06).translate(long / 2, -0.0175, 0),
            '#3a3744',
            1,
          ),
        ];
        const rod = (a: [number, number, number], b: [number, number, number], thick: number) => {
          const from = new Vector3(...a),
            way = new Vector3(...b).sub(from);
          const one = new CylinderGeometry(thick, thick, way.length(), 7).applyQuaternion(
            new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), way.clone().normalize()),
          );
          from.addScaledVector(way, 0.5);
          parts.push(tinted(one.translate(from.x, from.y, from.z), '#b4bacb', 1));
        };
        const LOW = -0.36,
          Z = BRIDGE_DEEP / 2 - 0.05;
        for (const z of [-Z, Z]) {
          rod([0, -0.06, z], [long, -0.06, z], 0.035);
          rod([0, LOW, z], [long, LOW, z], 0.03);
          const many = Math.max(1, Math.round(long / 0.4)),
            each = long / many;
          for (let i = 0; i < many; i++)
            rod([i * each, i % 2 ? LOW : -0.06, z], [(i + 1) * each, i % 2 ? -0.06 : LOW, z], 0.02);
        }
        return parts;
      },
    },
  };

/** `steps`: of rockerTrack.ts in a unit; `finish` makes a surface better than plain. */
export function createStands(
  game: RockerGame,
  actor: Actor,
  makeAmp: (w: number) => Amp,
  steps: number,
  finish: (material: MeshStandardMaterial, surface: Surface) => Material = (material) => material,
  fine = false,
) {
  const { platforms, rests, hero } = actor;
  const group = new Group(),
    colors = stringColors(game.solo.strings.length);
  const materials = new Map<Surface, Material>();
  const surfaceOf = (surface: Surface) => {
    let found = materials.get(surface);
    if (!found) {
      found = finish(
        new MeshStandardMaterial({
          vertexColors: true,
          roughness: surface === 'steel' ? 0.35 : 0.85,
          metalness: surface === 'steel' ? 0.8 : 0,
        }),
        surface,
      );
      materials.set(surface, found);
    }
    return found;
  };
  // Also before he comes, its length has to be seen.
  const dull = new MeshBasicMaterial({ color: '#a8a2b4' });
  const makePedal = pedalMaker(fine),
    halo = new MeshBasicMaterial();
  const unit = new BoxGeometry(1, EDGE, 0.05).translate(0.5, 0, 0);

  const stands = [...platforms, ...rests.filter((rest) => rest.w > 0)].map((platform, i) => {
    const { amp: box, rail, shelves = [] } = partsOf(platform),
      { slides = [] } = platform;
    const holder = aside(new Group());
    holder.position.set(platform.x / steps, -platform.y / steps, 0);
    group.add(holder);
    const at = (x: number) => (x - platform.x) / steps;
    const chord =
      'chord' in platform && platform.chord ? chordOf(game.notes[platform.note], colors.length) : null;
    const pedal = box && chord && makePedal(chord, box.w / steps, halo),
      amp = box && !chord && makeAmp(box.w / steps);
    if (pedal) {
      pedal.group.position.x = at(box.x + box.w / 2);
      holder.add(pedal.group);
    }
    if (amp) {
      amp.group.position.x = at(box.x + box.w / 2);
      holder.add(amp.group);
    }
    // The light along the edge runs with him.
    const lights = [
      ...(rail ? [{ ...rail, y: platform.y, drop: 0 }] : []),
      ...slides.map(({ from, to, start, y }) => ({ x: from, w: to - from, y: start, drop: y - start })),
      ...shelves.map((shelf) => ({ ...shelf, drop: 0 })),
    ].map(({ x, w, y, drop }) => {
      const ramp = drop !== 0,
        long = Math.hypot(w, drop) / steps,
        line = new Group();
      line.position.set(at(x), -(y - platform.y) / steps - 0.045, 0);
      line.rotation.z = -Math.atan2(drop, w);
      // A slide has the color of its string before it is played: that is how it is seen in time.
      const own = new MeshBasicMaterial();
      if (ramp) own.color.set(chord?.color ?? colors[game.notes[platform.note].string]).multiplyScalar(1.35);
      const light = new Mesh(unit, new MeshBasicMaterial());
      for (const side of ramp ? [1, -1] : [1]) {
        const edge = new Mesh(unit, ramp ? own : dull);
        edge.position.z = (BRIDGE_DEEP / 2 + 0.005) * side;
        edge.scale.set(long, ramp ? 2 : 1, 1);
        line.add(edge);
      }
      light.position.z = BRIDGE_DEEP / 2 + 0.018;
      light.scale.y = ramp ? 2 : 1;
      light.visible = false;
      line.add(light);
      holder.add(line);
      return { x, w, long, light };
    });
    const last = i > 0 && i < game.notes.length && game.cuts.includes(i);
    const flag = last ? makeFlag() : null;
    if (flag) {
      flag.group.position.set(
        platform.w / steps - 0.22,
        (platform.y - (slides.at(-1)?.y ?? platform.y)) / steps,
        rail || slides.length ? -0.3 : -0.45,
      );
      holder.add(flag.group);
    }
    return {
      platform,
      box,
      rail,
      shelves,
      holder,
      amp,
      pedal,
      chord,
      lights,
      flag,
      at,
      looks: new Map<WorldName, Group>(),
    };
  });

  return {
    group,
    halo: (stands[0].amp as Amp).halo,
    /** Builds what belongs to a world for all that is in the picture, and shows only that. */
    enter(name: WorldName, pillar: (w: number, seed: number) => Object3D) {
      stands.forEach((stand, i) => {
        for (const [key, look] of stand.looks) look.visible = key === name;
        if (!stand.holder.visible) return;
        if (stand.looks.has(name)) return;
        const look = new Group(),
          { box, rail, shelves, platform, at } = stand,
          { slides = [] } = platform,
          { surface, build } = BRIDGES[name];
        const bridge = (long: number, x: number, y: number) => {
          const one = new Mesh(
            mergeGeometries(build(long, i).map((part) => part.toNonIndexed()))!,
            surfaceOf(surface),
          );
          one.castShadow = one.receiveShadow = true;
          one.position.set(at(x), -(y - platform.y) / steps, 0);
          look.add(one);
          return one;
        };
        if (box) {
          const w = box.w / steps,
            one = pillar(Math.max(0.5, w), i);
          one.position.set(
            at(box.x + box.w / 2),
            (stand.pedal ? -stand.pedal.deep : -AMP_HIGH * Math.min(1, w / LEAST_AMP)) + 0.02,
            0,
          );
          look.add(one);
        }
        if (rail) {
          const long = rail.w / steps;
          bridge(long, rail.x, platform.y);
          // Something to carry it now and then, and at its end.
          const many = Math.max(box ? 0 : 1, Math.ceil((long - 1.3) / 3.2));
          for (let k = 0; k < many; k++) {
            const one = pillar(0.66, i * 3.7 + k * 5.1 + 20),
              right = box && box.x > rail.x;
            const place = box ? ((k + 1) * (long - 0.4)) / many : ((k + 0.5) * long) / many;
            one.position.set(at(rail.x) + (right ? long - place : place), -0.2, 0);
            look.add(one);
          }
        }
        for (const { from, to, start, y } of slides)
          bridge(Math.hypot(to - from, y - start) / steps, from, start).rotation.z = -Math.atan2(
            y - start,
            to - from,
          );
        for (const shelf of shelves) {
          const long = shelf.w / steps,
            many = Math.ceil(long / 3.2);
          bridge(long, shelf.x, shelf.y);
          for (let k = 0; k < many; k++) {
            const one = pillar(Math.min(0.66, long), i * 3.7 + k * 5.1 + 40);
            one.position.set(
              at(shelf.x) + ((k + 0.5) * long) / many,
              (platform.y - shelf.y) / steps - 0.2,
              0,
            );
            look.add(one);
          }
        }
        stand.holder.add(look);
        stand.looks.set(name, look);
      });
    },
    /** `from`, `to`: what is in the picture (units); `beat`: 1 right after a note, then less. */
    update(time: number, ease: number, from: number, to: number, beat: number, still: boolean) {
      const light = actor.firefly;
      stands.forEach((stand, i) => {
        const { platform, holder, amp, pedal, chord, lights, flag } = stand,
          x = platform.x / steps;
        holder.visible = x + platform.w / steps > from && x < to;
        if (!holder.visible) return;
        const note = i < platforms.length ? platform.note : -1,
          own = game.notes[note],
          demo = game.phase === 'demo';
        const sounds = note >= 0 && game.sounding === note,
          reached = note >= 0 && i <= game.at && !demo,
          here = i === game.at && !hero.flies && !demo,
          missed = game.missed.has(note) && !sounds;
        const color = missed
          ? '#ff1f2e'
          : reached || sounds || own?.dead
            ? sounds
              ? '#ffe9ad'
              : (chord?.color ?? colors[own.string])
            : null;
        const loud = sounds ? 1.5 : here ? 0.35 + beat * 0.8 : 0.1,
          next = i === game.at + 1 && !!game.wanted;
        pedal?.show({ on: !!color, loud, next, missed, known: game.namedAt(note) }, ease);
        if (amp) amp.show(color, loud, next, ease);
        const him = sounds ? light?.x : i === game.at ? hero.x : undefined,
          lit = missed || reached || sounds;
        for (const one of lights) {
          const part = him === undefined ? 1 : clamp((him - one.x) / one.w, 0, 1);
          one.light.visible = lit && part > 0.001;
          one.light.scale.x = part * one.long;
          if (lit) one.light.material.color.set(color!).multiplyScalar(here || sounds ? 2.2 : 1.1);
        }
        // It gives way a little under the rocker and trembles while it sounds.
        const press = here ? hero.squash * 0.09 : 0,
          hum = sounds && !still ? Math.sin(time * 70) * 0.012 : 0;
        holder.position.y = -platform.y / steps - press + hum;
        flag?.update(time, game.at >= i && !demo, ease);
      });
      const glow = (stands[0].amp as Amp).halo.color.set('#fff2cf');
      halo.color.copy(glow.multiplyScalar(1.3 + Math.sin(time * 6) * 0.7));
    },
  };
}
