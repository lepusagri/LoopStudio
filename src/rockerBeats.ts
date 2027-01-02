/**
 * The rhythm in the picture of the jump game: lines where the beats and bars begin, and the signs of
 * the rests. The simple and the high graphics share them.
 */
import {
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  ShaderMaterial,
  SRGBColorSpace,
} from 'three';
import { partsOf, type Rest, type Track } from './rockerTrack';

/** Draws the sign of a rest around the middle, `size` high: whole, half, quarter or eighth. */
export function drawRest(g: CanvasRenderingContext2D, long: number, size: number, color: string) {
  g.save();
  g.scale(size / 100, size / 100);
  g.fillStyle = g.strokeStyle = color;
  g.lineCap = g.lineJoin = 'round';
  g.beginPath();
  if (long >= 3.5) {
    // A whole one hangs from its line, a half one lies on it.
    g.fillRect(-46, -3, 92, 6);
    g.fillRect(-26, long >= 7 ? 3 : -25, 52, 22);
  } else if (long >= 1.6) {
    g.moveTo(-12, -48);
    g.lineTo(14, -18);
    g.quadraticCurveTo(-12, 0, 16, 24);
    g.lineWidth = 11;
    g.stroke();
    g.beginPath();
    g.moveTo(16, 24);
    g.bezierCurveTo(-22, 8, -24, 34, 2, 48);
    g.lineWidth = 8;
    g.stroke();
  } else {
    g.arc(-14, -24, 11, 0, 7);
    g.fill();
    g.beginPath();
    g.moveTo(-14, -14);
    g.quadraticCurveTo(10, -10, 22, -30);
    g.lineTo(-2, 44);
    g.lineWidth = 8;
    g.stroke();
  }
  g.restore();
}

/** How deep the footbridges are. */
const BRIDGE = 0.86;
const inside = ({ x, w }: { x: number; w: number }, at: number) => at > x - 1 && at < x + w - 1;

/** Lines stand so far up and down around the eye. */
const TALL = 4.6;

/** `steps`: of rockerTrack.ts in a unit; `bright`: for a picture with more light in it. */
export function makeBeats({ beats, platforms, rests }: Track, steps: number, deep: number, bright = 1) {
  const group = new Group();
  const points: number[] = [],
    looks: number[] = [],
    order: number[] = [];
  const quad = (corners: [number, number, number][], x: number, strong: number, flat: number) => {
    const first = points.length / 3;
    for (const corner of corners) {
      points.push(...corner);
      looks.push(x, strong, flat);
    }
    order.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
  };
  const grounds = [...platforms, ...rests.filter((rest) => rest.w > 0)];
  for (const { x: at, bar } of beats) {
    const x = at / steps,
      w = bar ? 0.045 : 0.026,
      // In the air they are only a hint: the notes matter.
      thin = bar ? 0.026 : 0.015;
    quad(
      [
        [x - thin, -1, 0],
        [x + thin, -1, 0],
        [x - thin, 1, 0],
        [x + thin, 1, 0],
      ],
      x,
      bar ? 1 : 0.55,
      0,
    );
    // Across the top of what lies there: how many beats a long note has.
    const under = grounds.find((one) => at > one.x - 1 && at < one.x + one.w - 4);
    if (!under) continue;
    const { slides = [] } = under;
    if (slides.some(({ from, to }) => at > from && at < to)) continue;
    const { amp } = partsOf(under);
    const y = -(slides.filter(({ to }) => at >= to).at(-1)?.y ?? under.y) / steps + 0.012,
      z = amp && inside(amp, at) ? deep / 2 - 0.05 : BRIDGE / 2,
      left = Math.max(x - w * 1.6, under.x / steps + 0.03);
    quad(
      [
        [left, y, z],
        [left + w * 3.2, y, z],
        [left, y, -z],
        [left + w * 3.2, y, -z],
      ],
      x,
      bar ? 1 : 0.6,
      1,
    );
  }
  const shape = new BufferGeometry();
  shape.setAttribute('position', new Float32BufferAttribute(points, 3));
  shape.setAttribute('look', new Float32BufferAttribute(looks, 3));
  shape.setIndex(order);
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: { eye: { value: 0 }, tall: { value: TALL }, head: { value: -1e6 }, bright: { value: bright } },
    vertexShader: `attribute vec3 look;uniform float eye,tall;varying vec3 k;varying float up;
      void main(){k=look;vec3 p=position;up=p.y;if(look.z<.5)p.y=eye+p.y*tall;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
    // A line lights up the moment the solo passes it, and fades again.
    fragmentShader: `uniform float head,bright;varying vec3 k;varying float up;void main(){
      float gone=head-k.x,hit=gone<0.?0.:exp(-gone*2.2);
      float a=k.y*(k.z>.5?.5:.34*smoothstep(1.,.45,abs(up)))+hit*(k.z>.5?.6:.25*smoothstep(1.,.2,abs(up)));
      vec3 c=mix(vec3(.82,.9,1.),vec3(1.,.76,.3),min(1.,hit*1.6));
      gl_FragColor=vec4(c*bright,a);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const lines = new Mesh(shape, material);
  lines.frustumCulled = false;
  lines.renderOrder = 1;
  group.add(lines);

  const signs = new Map<string, MeshBasicMaterial>();
  const sign = ({ long }: Rest) => {
    const key = long >= 7 ? 'whole' : long >= 3.5 ? 'half' : long >= 1.6 ? 'quarter' : 'eighth';
    let found = signs.get(key);
    if (!found) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 192;
      const g = canvas.getContext('2d')!;
      g.translate(96, 96);
      g.shadowColor = '#000';
      g.shadowBlur = 14;
      drawRest(g, long, 140, '#e9eef7');
      const map = new CanvasTexture(canvas);
      map.colorSpace = SRGBColorSpace;
      found = new MeshBasicMaterial({ map, transparent: true, depthWrite: false, fog: false });
      signs.set(key, found);
    }
    return found;
  };
  const plate = new PlaneGeometry(0.95, 0.95);
  for (const rest of rests) {
    const one = new Mesh(plate, sign(rest));
    one.position.set(
      (rest.x + rest.w / 2) / steps,
      -rest.y / steps - (rest.w ? 0.62 : 0),
      rest.w ? BRIDGE / 2 + 0.12 : 0,
    );
    one.renderOrder = 1;
    group.add(one);
  }
  return {
    group,
    /** `eye`: how high the camera looks, `zoom`: how far away it is; `head`: where the solo is (steps), null while nothing runs. */
    update(eye: number, head: number | null, zoom: number) {
      material.uniforms.tall.value = TALL * zoom;
      material.uniforms.eye.value = eye;
      material.uniforms.head.value = head === null ? -1e6 : head / steps;
    },
  };
}
