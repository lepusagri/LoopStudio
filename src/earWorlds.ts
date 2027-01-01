/** The levels of the signal view: three worlds to fly through, each with its own gates and tunnels. */
import * as T from 'three';
import type { ShipLook } from './earShip';

export type WorldName = 'space' | 'city' | 'sky';
/** Colours of a tunnel: wanted now, later and so on. Passing one never changes its colour. */
type State = 'later' | 'next' | 'sounds' | 'missed';
type Gate = { group: T.Group; paint(color: T.Color, loud: number, time: number, k: number): void };
type Pipe = { mesh: T.Mesh; material: T.ShaderMaterial };
type Frame = { time: number; dt: number; x: number; power: number; camera: T.Camera };
export type World = {
  /** Daylight: light does not add up there, so lines need covering colours. */
  bright: boolean;
  colors: Record<State, string>;
  /** The played pitch, the guide, and how strokes are marked. */
  ink: { heard: string; guide: string; good: string; bad: string; text: string; beat: string; bar: string };
  /** Slopes of the level: quiet, middle and loud. */
  slopes: [string, string, string];
  bloom: [number, number, number];
  exposure: number;
  /** How much of the world is veiled behind the tunnels. */
  haze: number;
  /** How far what lies on the layer BLURRED is blurred, as a part of the height. */
  blur?: number;
  ship: ShipLook;
  radius: number;
  sides: number;
  every: number;
  pipe(path: T.Curve<T.Vector3>, radius: number, sides: number, count: number): Pipe;
  gate(first: boolean): Gate;
  update(frame: Frame): void;
};
/** Size of the gates here; they are built with a radius of about one. */
export const GATE = 0.38;
/** The layer of the background that is out of focus. */
export const BLURRED = 1;
/** Shaders paint in screen colours; this hands them on as the renderer wants them. */
const OUT = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';

const rand = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const NOISE = `
float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float noise(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float star(vec3 d,float n,float rare){vec3 c=floor(d*n),f=fract(d*n)-.5;return step(rare,hash(c))*smoothstep(.45,.0,length(f));}
float fbm(vec3 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+7.1;a*=.5;}return v;}`;
/** Out of focus: drawn on its own layer, which the lights have to reach as well. */
function farOff(scene: T.Scene, ...items: T.Object3D[]) {
  for (const item of items) item.traverse((part) => part.layers.set(BLURRED));
  scene.traverse((part) => part instanceof T.Light && part.layers.enable(BLURRED));
}
/** Far away: `right` of where the camera looks and `up` from the horizon. */
function placeFar(place: T.Vector3, camera: T.Camera, far: number, right: number, up: number) {
  const ahead = camera.getWorldDirection(new T.Vector3()).setY(0).normalize();
  place.copy(camera.position).addScaledVector(ahead, far);
  place.x -= ahead.z * right;
  place.z += ahead.x * right;
  place.y = up;
}
function dome(scene: T.Scene, fragment: string) {
  const m = new T.Mesh(
    new T.SphereGeometry(700, 48, 32),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader:
        'varying vec3 d;void main(){d=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `varying vec3 d;${NOISE}${fragment.replace(/}\s*$/, `${OUT}}`)}`,
    }),
  );
  m.renderOrder = -10;
  scene.add(m);
  return m;
}
const glowSprite = (() => {
  let map: T.Texture | undefined;
  return (color: string, size: number, opacity = 1) => {
    if (!map) {
      const s = document.createElement('canvas');
      s.width = s.height = 128;
      const g = s.getContext('2d')!,
        l = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      l.addColorStop(0, '#fff');
      l.addColorStop(0.2, 'rgba(255,255,255,.5)');
      l.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = l;
      g.fillRect(0, 0, 128, 128);
      map = new T.CanvasTexture(s);
    }
    const o = new T.Sprite(
      new T.SpriteMaterial({
        map,
        color,
        opacity,
        transparent: true,
        depthWrite: false,
        blending: T.AdditiveBlending,
        fog: false,
      }),
    );
    o.scale.setScalar(size);
    return o;
  };
})();
const pieces = (count: number) => Math.round(Math.max(8, Math.min(56, count * 8)));
/** A pipe in which arrows run the way one should fly. */
function tube(path: T.Curve<T.Vector3>, radius: number, sides: number, count: number): Pipe {
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    uniforms: {
      color: { value: new T.Color() },
      time: { value: 0 },
      strength: { value: 0.3 },
      count: { value: count * 1.3 },
    },
    vertexShader:
      'varying vec2 u;varying float e;void main(){u=uv;vec4 p=modelViewMatrix*vec4(position,1.);e=1.-abs(dot(normalize(normalMatrix*normal),normalize(-p.xyz)));gl_Position=projectionMatrix*p;}',
    fragmentShader: `uniform vec3 color;uniform float time,strength,count;varying vec2 u;varying float e;
      void main(){float a=abs(fract(u.y*6.)-.5);float p=fract(u.x*count-time*1.6+a*.7);
      float s=smoothstep(.0,.08,p)*smoothstep(.34,.2,p);
      float ends=smoothstep(0.,.06,u.x)*smoothstep(1.,.9,u.x);
      gl_FragColor=vec4(color*(1.+s*1.2),(pow(e,3.)*.5+s*.16+.015)*strength*ends);${OUT}}`,
  });
  return { mesh: new T.Mesh(new T.TubeGeometry(path, pieces(count), radius, sides), material), material };
}
/** A wormhole: a whirl of light, open like a funnel at both ends. */
function wormhole(path: T.Curve<T.Vector3>, radius: number, sides: number, count: number): Pipe {
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    uniforms: {
      color: { value: new T.Color() },
      time: { value: 0 },
      strength: { value: 0.3 },
      count: { value: count },
      size: { value: radius },
    },
    vertexShader:
      'uniform float size;varying vec2 u;varying float e;void main(){u=uv;float k=abs(uv.x*2.-1.);vec4 p=modelViewMatrix*vec4(position+normal*(pow(k,5.)*.34-.06)*size,1.);e=1.-abs(dot(normalize(normalMatrix*normal),normalize(-p.xyz)));gl_Position=projectionMatrix*p;}',
    fragmentShader: `uniform vec3 color;uniform float time,strength,count;varying vec2 u;varying float e;${NOISE}
      void main(){float l=u.x*count;float a=u.y*6.28318+l*1.15-time*1.5;
      vec3 q=vec3(cos(a)*1.5,sin(a)*1.5,l*.75-time*2.2);float n=fbm(q+fbm(q*1.6)*1.1);
      float arm=pow(.5+.5*sin(a*3.+n*5.),3.);float thread=pow(max(0.,1.-abs(n-.5)*7.),2.);
      float spark=smoothstep(.80,.9,noise(vec3(cos(a)*7.,sin(a)*7.,l*5.-time*9.)));
      float ends=smoothstep(0.,.05,u.x)*smoothstep(1.,.93,u.x);
      vec3 c=mix(color,color.zxy*.7+vec3(.2,.1,.5),n*.55)+vec3(1.)*(thread*.35+spark*.8)*arm;
      gl_FragColor=vec4(c*1.25,(arm*.55+thread*.5+spark*.6+pow(e,2.5)*.5)*(.25+strength*.75)*ends);${OUT}}`,
  });
  return { mesh: new T.Mesh(new T.TubeGeometry(path, pieces(count), radius, sides), material), material };
}
export type Lane = {
  /** `loud`: how bright, 0…1.3. */
  paint(color: string, loud: number, time: number, soften: number): void;
  /** 1 is there, 0 dissolved: what was passed makes room for what comes. */
  fade(rest: number, soften: number): void;
  /** How far the first gate opens (1 is its size). */
  open(size: number): void;
  pipe: T.Mesh;
};
/** A note's tunnel in the manner of a world: a pipe along `points` with gates on the way. */
export function buildLane(world: World, into: T.Group, points: T.Vector3[], many?: number): Lane {
  const path = new T.CatmullRomCurve3(points, false, 'chordal');
  const long = path.getLength();
  const pipe = world.pipe(path, GATE * world.radius, world.sides, long / GATE);
  into.add(pipe.mesh);
  const count = many ?? Math.max(2, Math.round(long / (GATE * world.every)) + 1);
  const gates = Array.from({ length: count }, (_, k) => {
    const part = count > 1 ? k / (count - 1) : 0,
      gate = world.gate(k === 0);
    gate.group.position.copy(path.getPointAt(part));
    const along = path.getTangentAt(part);
    gate.group.rotation.z = Math.atan2(along.y, along.x);
    gate.group.scale.setScalar(GATE * (k ? 0.86 : 1));
    into.add(gate.group);
    return gate;
  });
  const shown = new T.Color(),
    aim = new T.Color();
  let fresh = true,
    there = 1,
    wide = 1;
  const size = () =>
    gates.forEach((gate, k) => {
      gate.group.scale.setScalar(Math.max(0.001, GATE * there * (k ? 0.86 : wide)));
      gate.group.visible = there > 0.02;
    });
  return {
    pipe: pipe.mesh,
    paint(color, loud, time, soften) {
      shown.lerp(aim.set(color), fresh ? 1 : soften);
      fresh = false;
      const { uniforms } = pipe.material;
      uniforms.color.value.copy(shown);
      uniforms.time.value = time;
      uniforms.strength.value = loud * there;
      gates.forEach((gate, k) => {
        // Lights run through the tunnel the way one should fly.
        const run = Math.max(0, Math.sin(time * 5 - k * 1.1)) ** 3;
        gate.paint(shown, loud * (0.75 + run * 0.7), time, k);
      });
    },
    fade(rest, soften) {
      there += (rest - there) * soften;
      size();
    },
    open(to) {
      wide = to;
      size();
    },
  };
}

// ---- Space
function space(scene: T.Scene): World {
  const r = rand(7);
  const sky = dome(
    scene,
    `void main(){vec3 p=d*2.6;float a=fbm(p+vec3(3.,0.,1.)),b=fbm(p*1.7+a*2.5),c=fbm(p*3.+b*2.);
    vec3 col=vec3(.008,.012,.035);col+=vec3(.06,.16,.42)*pow(b,2.2)*1.6;col+=vec3(.62,.12,.38)*pow(max(0.,a*b*2.1-.22),1.6)*1.9;col+=vec3(.12,.55,.62)*pow(max(0.,c*a*1.9-.3),2.)*2.;
    col+=vec3(.9,.95,1.)*star(d,230.,.9975)*1.2+vec3(1.,.85,.7)*star(d,95.,.9985)*1.7;
    gl_FragColor=vec4(pow(max(col*.72,vec3(0.)),vec3(2.2)),1.);}`,
  );
  scene.environmentIntensity = 0.7;
  const sun = new T.DirectionalLight('#ffe2bd', 4);
  sun.position.set(-4, 7, 6);
  const rim = new T.DirectionalLight('#4aa8ff', 2.2);
  rim.position.set(6, -2, -8);
  scene.add(sun, rim, new T.AmbientLight('#26345c', 1.2));
  // A planet with its air and its ring.
  const planet = new T.Group();
  const ball = new T.Mesh(
    new T.SphereGeometry(70, 64, 48),
    new T.ShaderMaterial({
      fog: false,
      vertexShader:
        'varying vec3 n;varying vec3 o;varying vec3 v;void main(){n=normalize(normalMatrix*normal);o=position/70.;vec4 p=modelViewMatrix*vec4(position,1.);v=normalize(-p.xyz);gl_Position=projectionMatrix*p;}',
      fragmentShader: `varying vec3 n;varying vec3 o;varying vec3 v;${NOISE}void main(){float w=fbm(o*3.+fbm(o*2.)*1.5);float band=fbm(vec3(o.y*9.+w*2.2,w,1.));
      vec3 c=mix(vec3(.85,.36,.16),vec3(1.,.78,.48),band);c=mix(c,vec3(.45,.13,.16),smoothstep(.55,.75,w));
      float light=smoothstep(-.25,.9,dot(n,normalize(vec3(-.75,.5,.45))));float edge=pow(1.-max(0.,dot(n,v)),3.);
      gl_FragColor=vec4(pow(c,vec3(2.2))*light*.42+vec3(.95,.4,.2)*edge*light*.45,1.);${OUT}}`,
    }),
  );
  const ring = new T.Mesh(
    new T.RingGeometry(92, 150, 160, 1),
    new T.ShaderMaterial({
      fog: false,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      vertexShader:
        'varying vec2 p;void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `varying vec2 p;${NOISE}void main(){float r=length(p);float b=noise(vec3(r*.55,1.,2.))*.6+noise(vec3(r*1.9,4.,2.))*.4;float a=smoothstep(92.,97.,r)*smoothstep(150.,140.,r)*smoothstep(.25,.6,b);gl_FragColor=vec4(pow(mix(vec3(.95,.66,.42),vec3(.7,.75,.95),b)*.62,vec3(2.2)),a*.8);${OUT}}`,
    }),
  );
  // Seen from a little above: its near half passes before the planet, the far one behind it.
  ring.rotation.set(-1.28, 0.22, 0);
  planet.add(ball, ring);
  const moon = new T.Mesh(
    new T.SphereGeometry(8, 32, 24),
    new T.ShaderMaterial({
      fog: false,
      vertexShader:
        'varying vec3 n;varying vec3 o;void main(){n=normalize(normalMatrix*normal);o=position/8.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `varying vec3 n;varying vec3 o;${NOISE}void main(){float seas=smoothstep(.4,.6,fbm(o*2.2+3.));
      float light=smoothstep(-.1,1.,dot(n,normalize(vec3(-.75,.5,.45))));
      gl_FragColor=vec4(pow(mix(vec3(.5,.56,.68),vec3(.26,.3,.4),seas),vec3(2.2))*light,1.);${OUT}}`,
    }),
  );
  scene.add(planet, moon);
  // A few rocks, far away: nothing that could be taken for an obstacle.
  const rock = new T.IcosahedronGeometry(1, 3),
    at = rock.getAttribute('position'),
    v = new T.Vector3();
  for (let i = 0; i < at.count; i++) {
    v.fromBufferAttribute(at, i);
    const f =
      0.85 +
      0.2 * Math.sin(v.x * 2.6 + v.y * 1.7) * Math.cos(v.z * 2.3 + v.y) +
      0.05 * Math.sin(v.x * 7 + v.z * 6);
    v.multiplyScalar(f);
    at.setXYZ(i, v.x, v.y, v.z);
  }
  rock.computeVertexNormals();
  const COUNT = 46,
    rocks = new T.InstancedMesh(
      rock,
      new T.MeshStandardMaterial({ color: '#37323f', roughness: 0.95, metalness: 0.1, flatShading: true }),
      COUNT,
    );
  const SPAN = 260,
    stones = Array.from({ length: COUNT }, () => {
      const far = 55 + r() * 60;
      return {
        x: r() * SPAN,
        y: -26 + r() * 62,
        z: -far,
        s: 0.4 + r() ** 3 * 2.2,
        a: r() * 6,
        b: (r() - 0.5) * 0.9,
      };
    });
  rocks.frustumCulled = false;
  scene.add(rocks);
  // Stardust, drawn out by the speed.
  const DUST = 110,
    lines = new Float32Array(DUST * 6),
    dust = Array.from({ length: DUST }, (): [number, number, number] => [
      r() * 60,
      -6 + r() * 16,
      -18 + r() * 24,
    ]);
  const streaks = new T.LineSegments(
    new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(lines, 3)),
    new T.LineBasicMaterial({
      color: '#a9d4ff',
      transparent: true,
      opacity: 0.22,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  );
  streaks.frustumCulled = false;
  scene.add(streaks);
  farOff(scene, sky, planet, moon, rocks);
  // Gates: a metal ring with lamps.
  const metal = new T.MeshStandardMaterial({ color: '#7d879a', metalness: 1, roughness: 0.34 });
  const hoop = new T.TorusGeometry(0.98, 0.075, 16, 64),
    inner = new T.TorusGeometry(0.88, 0.028, 10, 64),
    block = new T.BoxGeometry(0.2, 0.15, 0.22),
    lamp = new T.BoxGeometry(0.1, 0.05, 0.24);
  const colors = {
    later: '#3f7dff',
    next: '#ffb02e',
    sounds: '#ffd35c',
    missed: '#ff4560',
  };
  const gate = (_first: boolean): Gate => {
    const group = new T.Group(),
      light = new T.MeshBasicMaterial();
    const a = new T.Mesh(hoop, metal),
      b = new T.Mesh(inner, light);
    a.rotation.y = b.rotation.y = Math.PI / 2;
    group.add(a, b);
    const spin = new T.Group();
    for (let i = 0; i < 8; i++) {
      const t = (i / 8) * Math.PI * 2,
        arm = new T.Group();
      const box = new T.Mesh(block, metal),
        l = new T.Mesh(lamp, light);
      box.position.y = 1.02;
      l.position.y = 0.93;
      arm.add(box, l);
      arm.rotation.x = t;
      spin.add(arm);
    }
    group.add(spin);
    return {
      group,
      paint(color, loud, time, k) {
        light.color.copy(color).multiplyScalar(0.4 + loud * 0.9);
        spin.rotation.x = time * 0.25 * (k % 2 ? -1 : 1);
      },
    };
  };
  const m = new T.Matrix4(),
    q = new T.Quaternion(),
    e = new T.Euler(),
    p = new T.Vector3(),
    s = new T.Vector3();
  return {
    bright: false,
    colors,
    gate,
    pipe: wormhole,
    radius: 0.98,
    sides: 32,
    every: 99,
    slopes: ['#2a1d80', '#22d3ee', '#ff5ed2'],
    ink: {
      heard: '#7df3ff',
      guide: '#ffd68a',
      good: '#63f5a4',
      bad: '#ff5470',
      text: '#ffffff',
      beat: '#3c5fb0',
      bar: '#8fc4ff',
    },
    bloom: [0.4, 0.45, 0.9],
    exposure: 1.1,
    haze: 0.38,
    blur: 0.008,
    ship: { paint: ['#ffd66b', '#e84a1c', '#4a0710'], light: '#5fe3ff', flame: '#3aa8ff' },
    update(f) {
      const { camera, x, time } = f;
      sky.position.copy(camera.position);
      placeFar(planet.position, camera, 420, 150, 96);
      planet.lookAt(camera.position);
      ball.rotation.y = time * 0.01;
      placeFar(moon.position, camera, 300, -120, 74);
      const base = x - SPAN / 2;
      stones.forEach((o, i) => {
        const px = base + ((((o.x - base) % SPAN) + SPAN) % SPAN);
        e.set(o.a + time * o.b, o.a * 2 + time * o.b * 0.7, 0);
        m.compose(p.set(px, o.y, o.z), q.setFromEuler(e), s.setScalar(o.s));
        rocks.setMatrixAt(i, m);
      });
      rocks.instanceMatrix.needsUpdate = true;
      const flow = x + time * 9;
      dust.forEach(([dx, y, z], i) => {
        const px = x - 25 + ((((dx - flow) % 60) + 60) % 60);
        lines.set([px, y, z, px + 0.7, y, z], i * 6);
      });
      streaks.geometry.attributes.position.needsUpdate = true;
    },
  };
}

// ---- A city at night
function city(scene: T.Scene): World {
  const r = rand(21);
  scene.fog = new T.Fog('#3a1550', 14, 105);
  const sky = dome(
    scene,
    `void main(){float h=d.y;vec3 c=mix(vec3(.95,.25,.42),vec3(.32,.08,.42),smoothstep(-.02,.2,h));c=mix(c,vec3(.03,.02,.12),smoothstep(.14,.6,h));
    float cl=fbm(vec3(d.x*3.,d.y*16.,d.z*3.));c=mix(c,vec3(1.,.45,.42),smoothstep(.5,.72,cl)*smoothstep(.34,.04,h)*.55);
    c+=star(d,200.,.998)*smoothstep(.2,.5,h);gl_FragColor=vec4(pow(max(c*.9,vec3(0.)),vec3(2.2)),1.);}`,
  );
  scene.environmentIntensity = 0.5;
  const key = new T.DirectionalLight('#ff9ad0', 1.3);
  key.position.set(-5, 8, 5);
  const back = new T.DirectionalLight('#36c8ff', 1.3);
  back.position.set(4, 3, -8);
  scene.add(key, back, new T.AmbientLight('#4a2a7a', 1.2));
  // A large sun behind the roofs.
  const sun = new T.Mesh(
    new T.CircleGeometry(66, 72),
    new T.ShaderMaterial({
      fog: false,
      transparent: true,
      depthWrite: false,
      vertexShader:
        'varying vec2 p;void main(){p=position.xy/66.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:
        'varying vec2 p;void main(){vec3 c=mix(vec3(1.,.2,.5),vec3(1.,.85,.4),smoothstep(-.6,.8,p.y));float w=mix(.42,.0,smoothstep(-.9,.25,p.y));float a=step(w,fract(p.y*7.5));gl_FragColor=vec4(pow(max(c*1.05,vec3(0.)),vec3(2.2)),a*smoothstep(1.,.985,length(p)));' +
        OUT +
        '}',
    }),
  );
  scene.add(sun);
  const halo = glowSprite('#ff4f8b', 330, 0.5);
  scene.add(halo);
  // Houses with windows; they rise and glow with the level.
  const SPAN = 280,
    rows: { x: number; z: number; w: number; d: number; h: number; tint: number; beat: number }[] = [],
    N = 52;
  for (const [z, deep, most] of [
    [-34, 9, 11],
    [-50, 11, 22],
    [-72, 14, 38],
  ])
    for (let i = 0; i < N; i++)
      rows.push({
        x: (i / N) * SPAN,
        z: z + (r() - 0.5) * 2,
        w: 3.8 + r() * 1.8,
        d: deep * 0.8,
        h: most * (0.3 + 0.7 * r()),
        tint: r(),
        beat: r(),
      });
  const box = new T.BoxGeometry(1, 1, 1);
  box.translate(0, 0.5, 0);
  const house = new T.ShaderMaterial({
    fog: true,
    uniforms: T.UniformsUtils.merge([T.UniformsLib.fog, { power: { value: 0 } }]),
    vertexShader: `attribute vec4 seed;varying vec3 w;varying vec3 n;flat varying vec4 sd;varying float up;varying vec3 size;
      #include <fog_pars_vertex>
      void main(){sd=seed;n=normal;up=position.y;size=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));w=position*size;
      vec4 mvPosition=modelViewMatrix*instanceMatrix*vec4(position,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `uniform float power;varying vec3 w;varying vec3 n;flat varying vec4 sd;varying float up;varying vec3 size;
      #include <fog_pars_fragment>
      float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      void main(){vec2 q=abs(n.x)>.5?w.zy:w.xy;vec2 g=q*vec2(1.3,1.05);vec2 c=floor(g),f=fract(g);
      float lit=step(.56,h2(c+sd.xy*91.));float win=lit*step(.22,f.x)*step(f.x,.8)*step(.25,f.y)*step(f.y,.78)*(1.-abs(n.y));
      vec3 a=mix(vec3(1.,.72,.35),vec3(.3,.85,1.),step(.55,sd.x));a=mix(a,vec3(1.,.3,.75),step(.82,sd.x));
      vec3 col=mix(vec3(.045,.03,.1),vec3(.09,.05,.17),up)+a*win*(.35+.65*h2(c+3.))*.68;
      float edge=smoothstep(.22,.0,size.y-w.y)*(1.-abs(n.y));col+=mix(vec3(1.,.2,.65),vec3(.1,.8,1.),step(.5,sd.y))*edge*(.45+power*.8);
      gl_FragColor=vec4(pow(max(col,vec3(0.)),vec3(2.2)),1.);
      #include <fog_fragment>
      ${OUT}}`,
  });
  const seeds = new Float32Array(rows.flatMap((o) => [o.tint, o.beat, r(), 0]));
  box.setAttribute('seed', new T.InstancedBufferAttribute(seeds, 4));
  const houses = new T.InstancedMesh(box, house, rows.length);
  houses.frustumCulled = false;
  scene.add(houses);
  // A wet road that mirrors the lights.
  const road = new T.Mesh(
    new T.PlaneGeometry(300, 180, 1, 1),
    new T.ShaderMaterial({
      fog: true,
      uniforms: T.UniformsUtils.merge([
        T.UniformsLib.fog,
        { shift: { value: 0 }, power: { value: 0 }, near: { value: 1 } },
      ]),
      vertexShader: `varying vec2 p;
      #include <fog_pars_vertex>
      void main(){p=vec2(position.x,-position.y);vec4 mvPosition=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
      fragmentShader: `uniform float shift,power,near;varying vec2 p;${NOISE}
      #include <fog_pars_fragment>
      float ln(float v,float w){float f=fwidth(v);return smoothstep(w+f,w,abs(v));}
      void main(){vec2 q=vec2(p.x+shift,p.y);float wet=fbm(vec3(q*vec2(.35,.9),1.));
      vec3 c=vec3(.035,.02,.08);
      float m=smoothstep(.35,.75,wet);
      vec3 neon=mix(vec3(.95,.15,.55),vec3(.1,.55,.95),noise(vec3(q.x*.16,1.,3.)));
      c+=neon*m*(.1+.3*smoothstep(7.,2.,abs(p.y)))*(.7+power*.5);
      vec2 g=abs(fract(q/vec2(4.,2.))-.5)*vec2(4.,2.);float gr=max(ln(2.-g.x,.02),ln(1.-g.y,.015));c+=vec3(.55,.2,1.)*gr*.45;
      float side=ln(abs(p.y)-5.6,.07);c+=vec3(.15,.9,1.)*side*1.8;
      float dash=ln(p.y,.06)*step(.45,fract(q.x*.25));c+=vec3(1.,.35,.75)*dash*1.5;
      gl_FragColor=vec4(pow(max(c,vec3(0.)),vec3(2.2)),mix(1.,smoothstep(-24.,-10.,p.y),near));
      #include <fog_fragment>
      ${OUT}}`,
    }),
  );
  road.material.transparent = true;
  road.material.depthWrite = false;
  road.renderOrder = -10;
  // The same road once more, blurred under the houses.
  const street = new T.Mesh(road.geometry, road.material.clone());
  street.material.transparent = false;
  street.material.uniforms.near.value = 0;
  const roads = [road, street];
  for (const item of roads) item.rotation.x = -Math.PI / 2;
  scene.add(...roads);
  // Traffic in the air.
  const cars = Array.from({ length: 26 }, () => {
    const way = r() < 0.5 ? 1 : -1,
      s = new T.Mesh(
        new T.CapsuleGeometry(0.11, 2.6 + r() * 2, 4, 8),
        new T.MeshBasicMaterial({ color: new T.Color(way > 0 ? '#ff3d5e' : '#aef1ff').multiplyScalar(1.6) }),
      );
    s.rotation.z = Math.PI / 2;
    scene.add(s);
    return { s, way, x: r() * SPAN, y: 7 + r() * 16, z: -24 - r() * 20, v: 8 + r() * 12 };
  });
  for (const item of [sky, sun, halo, houses, street, ...cars.map((car) => car.s)]) item.layers.set(BLURRED);
  const frameM = new T.MeshStandardMaterial({ color: '#2b2440', metalness: 0.9, roughness: 0.35 });
  const hex = new T.TorusGeometry(1.1, 0.07, 4, 6),
    neon = new T.TorusGeometry(1.0, 0.032, 8, 6),
    out = new T.TorusGeometry(1.2, 0.018, 6, 6);
  const colors = {
    later: '#b57bff',
    next: '#ffcf3d',
    sounds: '#ff4fc3',
    missed: '#ff4560',
  };
  const gate = (_first: boolean): Gate => {
    const group = new T.Group(),
      light = new T.MeshBasicMaterial();
    for (const [g, mat] of [
      [hex, frameM],
      [neon, light],
      [out, light],
    ] as [T.BufferGeometry, T.Material][]) {
      const o = new T.Mesh(g, mat);
      o.rotation.y = Math.PI / 2;
      o.rotation.order = 'YXZ';
      o.rotation.z = Math.PI / 6;
      group.add(o);
    }
    return {
      group,
      paint(color, loud) {
        light.color.copy(color).multiplyScalar(0.4 + loud * 0.9);
      },
    };
  };
  const m = new T.Matrix4();
  let level = 0;
  return {
    bright: false,
    colors,
    gate,
    pipe: tube,
    radius: 0.92,
    sides: 6,
    every: 1.7,
    slopes: ['#35106e', '#22d3ee', '#ff5ed2'],
    ink: {
      heard: '#7df3ff',
      guide: '#ffd68a',
      good: '#63f5a4',
      bad: '#ff5470',
      text: '#ffffff',
      beat: '#7a35d8',
      bar: '#ff4fd8',
    },
    bloom: [0.5, 0.5, 0.85],
    exposure: 1.15,
    haze: 0.4,
    blur: 0.01,
    ship: { paint: ['#ff8be0', '#b31aff', '#1b0750'], light: '#46f0ff', flame: '#ff4fd0' },
    update(f) {
      const { camera, x, time, power, dt } = f;
      level += (power - level) * Math.min(1, dt * 12);
      sky.position.copy(camera.position);
      placeFar(sun.position, camera, 330, 34, 40);
      sun.lookAt(camera.position);
      halo.position.copy(sun.position);
      for (const item of roads) {
        item.position.set(x, -1.6, 0);
        item.material.uniforms.shift.value = x;
        item.material.uniforms.power.value = level;
      }
      house.uniforms.power.value = level;
      const base = x - SPAN / 2;
      rows.forEach((o, i) => {
        const px = base + ((((o.x - base) % SPAN) + SPAN) % SPAN);
        const h = o.h * (0.86 + 0.34 * level * Math.abs(Math.sin(time * 6 * (0.5 + o.beat) + o.tint * 9)));
        m.makeScale(o.w, h, o.d).setPosition(px, -1.6, o.z);
        houses.setMatrixAt(i, m);
      });
      houses.instanceMatrix.needsUpdate = true;
      for (const c of cars) {
        const px = c.x + c.way * time * c.v - base;
        c.s.position.set(base + (((px % SPAN) + SPAN) % SPAN), c.y, c.z);
      }
    },
  };
}

// ---- Islands in the sky
function islands(scene: T.Scene): World {
  const r = rand(5);
  scene.fog = new T.Fog('#8fd0ff', 60, 260);
  const sky = dome(
    scene,
    `void main(){float h=d.y;vec3 c=mix(vec3(.62,.86,1.),vec3(.16,.52,.98),smoothstep(-.02,.38,h));c=mix(c,vec3(.06,.28,.80),smoothstep(.3,.9,h));
    vec3 s=normalize(vec3(.52,.24,-.82));float k=max(0.,dot(d,s));c+=vec3(1.,.86,.55)*(pow(k,300.)*.5+pow(k,40.)*.25);
    float cl=fbm(vec3(d.xz/(abs(h)+.18)*1.1,2.));c=mix(c,vec3(1.),smoothstep(.52,.8,cl)*smoothstep(.02,.25,h)*.65);gl_FragColor=vec4(pow(max(c,vec3(0.)),vec3(2.2)),1.);}`,
  );
  scene.environmentIntensity = 0.55;
  const sun = new T.DirectionalLight('#fff2d2', 3.1);
  sun.position.set(-3, 9, 7);
  const fill = new T.HemisphereLight('#bfe2ff', '#5aa0c8', 1.7);
  scene.add(sun, fill);
  const sea = new T.Mesh(
    new T.PlaneGeometry(900, 600),
    new T.ShaderMaterial({
      fog: true,
      uniforms: T.UniformsUtils.merge([T.UniformsLib.fog, { time: { value: 0 }, shift: { value: 0 } }]),
      vertexShader: `varying vec2 p;
      #include <fog_pars_vertex>
      void main(){p=vec2(position.x,-position.y);vec4 mvPosition=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
      fragmentShader: `uniform float time,shift;varying vec2 p;${NOISE}
      #include <fog_pars_fragment>
      void main(){vec2 q=vec2(p.x+shift,p.y)*.16;float a=noise(vec3(q*1.6,time*.35)),b=noise(vec3(q*3.3+4.,time*.5));float f=smoothstep(.045,.0,abs(a-b*.55-.22));
      vec3 c=mix(vec3(.02,.30,.58),vec3(.06,.52,.70),fbm(vec3(q*.5,1.)));c+=vec3(.55,.8,.85)*f*.45;gl_FragColor=vec4(pow(max(c,vec3(0.)),vec3(2.2)),1.);
      #include <fog_fragment>
      ${OUT}}`,
    }),
  );
  sea.rotation.x = -Math.PI / 2;
  scene.add(sea);
  // Islands: grass on top, rock below, trees.
  const grass = new T.MeshStandardMaterial({ color: '#62c93d', roughness: 0.9, flatShading: true }),
    stone = new T.MeshStandardMaterial({ color: '#b5805a', roughness: 1, flatShading: true }),
    leaf = [
      new T.MeshStandardMaterial({ color: '#2f9e44', flatShading: true }),
      new T.MeshStandardMaterial({ color: '#ff8fb8', flatShading: true }),
      new T.MeshStandardMaterial({ color: '#f7a934', flatShading: true }),
    ],
    wood = new T.MeshStandardMaterial({ color: '#7a4a2b' });
  const wobble = (g: T.BufferGeometry, by: number) => {
    const a = g.getAttribute('position');
    for (let i = 0; i < a.count; i++) {
      const x = a.getX(i),
        y = a.getY(i),
        z = a.getZ(i),
        k = 1 + by * Math.sin(x * 3.1 + y * 5.3) * Math.cos(z * 3.7 + y * 2.1);
      a.setXYZ(i, x * k, y * (1 + by * 0.3 * Math.sin(x * 7 + z * 5)), z * k);
    }
    g.computeVertexNormals();
    return g;
  };
  const top = wobble(new T.CylinderGeometry(1, 0.94, 0.28, 18, 2), 0.14),
    rock = wobble(new T.ConeGeometry(0.95, 1.7, 14, 5), 0.3);
  rock.rotateX(Math.PI);
  rock.translate(0, -0.95, 0);
  const SPAN = 150,
    land = Array.from({ length: 26 }, (_, i) => {
      const g = new T.Group(),
        far = 20 + r() * 50,
        s = 1.6 + r() * 2.2 + far * 0.07;
      g.add(new T.Mesh(top, grass), new T.Mesh(rock, stone));
      for (let t = 0; t < 2 + r() * 4; t++) {
        const a = r() * 6.3,
          d = r() * 0.65,
          size = 0.16 + r() * 0.16,
          tree = new T.Group();
        const trunk = new T.Mesh(new T.CylinderGeometry(0.03, 0.045, 0.3, 7), wood);
        trunk.position.y = 0.26;
        const crown = new T.Mesh(
          r() < 0.5 ? new T.ConeGeometry(size, size * 2.6, 8) : new T.IcosahedronGeometry(size * 1.15, 1),
          leaf[r() < 0.6 ? 0 : r() < 0.6 ? 1 : 2],
        );
        crown.position.y = 0.4 + size;
        tree.add(trunk, crown);
        tree.position.set(Math.cos(a) * d, 0, Math.sin(a) * d);
        g.add(tree);
      }
      g.scale.setScalar(s);
      scene.add(g);
      return { g, x: (i / 26) * SPAN + r() * 5, y: -5.5 + r() * 7 + far * 0.03, z: -far, p: r() * 6 };
    });
  // Soft clouds of balls.
  const puff = new T.IcosahedronGeometry(1, 3),
    white = new T.MeshStandardMaterial({
      color: '#ffffff',
      emissive: '#bcd9f2',
      emissiveIntensity: 0.42,
      roughness: 1,
    });
  const clouds = Array.from({ length: 20 }, () => {
    const g = new T.Group(),
      many = 5 + Math.floor(r() * 4);
    for (let i = 0; i < many; i++) {
      const b = new T.Mesh(puff, white),
        k = 0.7 + 0.8 * Math.sin(((i + 0.5) / many) * Math.PI);
      b.position.set((i - many / 2) * 0.95, k * 0.35 + r() * 0.3, (r() - 0.5) * 0.9);
      b.scale.set(k * 1.15, k * 0.85, k);
      g.add(b);
    }
    g.scale.setScalar(0.8 + r() * 1.6);
    scene.add(g);
    return { g, x: r() * SPAN, y: -4 + r() * 17, z: -22 - r() * 50, v: 0.3 + r() * 0.5 };
  });
  farOff(scene, sky, sea, ...land.map((item) => item.g), ...clouds.map((item) => item.g));
  const hoop = new T.TorusGeometry(0.98, 0.12, 20, 64),
    bead = new T.OctahedronGeometry(0.17, 0);
  const colors = {
    later: '#2b6fe8',
    next: '#ffb300',
    sounds: '#ff7a1a',
    missed: '#ff4560',
  };
  const gate = (first: boolean): Gate => {
    const group = new T.Group();
    const gold = new T.MeshPhysicalMaterial({
      metalness: 0.55,
      roughness: 0.2,
      clearcoat: 1,
      transparent: true,
    });
    const a = new T.Mesh(hoop, gold);
    a.rotation.y = Math.PI / 2;
    group.add(a);
    const spin = new T.Group();
    if (first)
      for (let i = 0; i < 4; i++) {
        const b = new T.Mesh(bead, gold),
          t = (i / 4) * 6.283;
        b.position.set(0, Math.cos(t) * 1.3, Math.sin(t) * 1.3);
        spin.add(b);
      }
    group.add(spin);
    return {
      group,
      paint(color, loud, time) {
        gold.color.copy(color);
        gold.emissive.copy(color);
        gold.emissiveIntensity = 0.12 + loud * 0.28;
        gold.opacity = Math.min(1, 0.5 + loud * 0.6);
        spin.rotation.x = time * 0.8;
      },
    };
  };
  return {
    bright: true,
    colors,
    gate,
    pipe: tube,
    radius: 0.83,
    sides: 28,
    every: 1.6,
    slopes: ['#1d78c8', '#39c5f2', '#ffffff'],
    ink: {
      heard: '#0057d9',
      guide: '#ff6a00',
      good: '#0a8f3e',
      bad: '#d81e3c',
      text: '#12304f',
      beat: '#dff4ff',
      bar: '#ffffff',
    },
    bloom: [0.16, 0.4, 0.95],
    exposure: 0.92,
    haze: 0.22,
    blur: 0.007,
    ship: { paint: ['#ffe27a', '#ff3b30', '#7a0c12'], light: '#ffffff', flame: '#ffb13a' },
    update(f) {
      const { camera, x, time } = f,
        base = x - SPAN / 2;
      sky.position.copy(camera.position);
      sea.position.set(x, -15, 0);
      sea.material.uniforms.time.value = time;
      sea.material.uniforms.shift.value = x;
      for (const o of land)
        o.g.position.set(
          base + ((((o.x - base) % SPAN) + SPAN) % SPAN),
          o.y + Math.sin(time * 0.5 + o.p) * 0.25,
          o.z,
        );
      for (const c of clouds)
        c.g.position.set(base + ((((c.x - time * c.v - base) % SPAN) + SPAN) % SPAN), c.y, c.z);
    },
  };
}
/** A black hole, facing the camera: nothing in the middle, a ring of bent light, a whirl around. */
export function blackHole() {
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: { time: { value: 0 }, open: { value: 0 } },
    vertexShader:
      'varying vec2 p;void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `uniform float time,open;varying vec2 p;${NOISE}
      void main(){float r=length(p)/max(.02,open);float a=atan(p.y,p.x);
      float turn=a+2.4/(r+.12)+time*3.;
      float n=fbm(vec3(cos(turn)*2.2,sin(turn)*2.2,r*5.-time*1.5));
      float arms=pow(.5+.5*sin(turn*2.+n*5.),2.);
      float core=smoothstep(.36,.32,r);
      float ring=exp(-pow((r-.37)*34.,2.))+.5*exp(-pow((r-.43)*16.,2.));
      float disc=smoothstep(.33,.42,r)*smoothstep(1.,.45,r)*(arms*.75+n*.5);
      vec3 hot=mix(vec3(1.,.42,.1),vec3(.45,.16,.95),smoothstep(.4,.9,r));
      vec3 c=hot*disc*1.9+vec3(1.,.86,.62)*ring*2.2;
      float shade=smoothstep(1.,.3,r)*.75;
      gl_FragColor=vec4(c*(1.-core),clamp(max(core,max(shade*.8,disc+ring)),0.,1.)*step(r,1.));${OUT}}`,
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material);
  mesh.renderOrder = 8;
  return { mesh, material };
}
const WORLDS: Record<WorldName, (scene: T.Scene) => World> = { space, city, sky: islands };
export const createWorld = (name: WorldName, scene: T.Scene) => WORLDS[name](scene);
