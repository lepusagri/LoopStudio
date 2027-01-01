/** The three levels of the guitar flight for computers with a graphics card. */
import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { World, WorldName } from '../earWorlds';
import { stony } from '../rockerHd/places';
import { NOISE } from '../rockerHd/surfaces';
import { glassHd, goldGate, neonGate, neonHd, stationGate, wormholeHd } from './lanes';

export type WorldHd = World & {
  /** The main light, which throws shadows, and where it stands from what is looked at. */
  sun: T.DirectionalLight;
  from: [number, number, number];
  /** One light that follows the ship and two from behind: colour, strength, how much the haze shows of it. */
  spots: [string, number, number][];
  /** The ground that mirrors, and the height at which the haze gets thicker. */
  ground: T.Mesh | null;
  floor: number;
  /** Colour of the streaks beside bright lights. */
  flare: [number, number, number];
  dispose(): void;
};
const BEHIND = 1;
const LIN = 'vec3 lin(vec3 c){return pow(max(c,vec3(0.)),vec3(2.2));}';
const DEEP = `float fbm6(vec3 p){float v=0.,a=.5;for(int i=0;i<6;i++){v+=a*noise3(p);p=p*2.03+7.1;a*=.5;}return v;}
vec2 star(vec3 d,float n,float rare){vec3 c=floor(d*n),f=fract(d*n)-.5;float h=hash1(c);return vec2(step(rare,h)*smoothstep(.42,.0,length(f))*(.3+hash1(c+9.)*1.4),hash1(c+3.));}`;

const rand = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
/** Comes round again: `x` within `span` around `middle`. */
const round = (x: number, middle: number, span: number) => {
  const base = middle - span / 2;
  return base + ((((x - base) % span) + span) % span);
};
/** Far away: `right` of where the camera looks and `up` from the horizon. */
function placeFar(place: T.Vector3, camera: T.Camera, far: number, right: number, up: number) {
  const ahead = camera.getWorldDirection(new T.Vector3()).setY(0).normalize();
  place.copy(camera.position).addScaledVector(ahead, far);
  place.x -= ahead.z * right;
  place.z += ahead.x * right;
  place.y = up;
}

/** A sky too costly for every picture: painted once (`c` from the direction `d`), also as what metal mirrors. */
function paintedSky(renderer: T.WebGLRenderer, scene: T.Scene, paint: string, lamps: T.Object3D[] = []) {
  const room = new T.Scene();
  const ball = new T.SphereGeometry(500, 64, 40);
  const painter = new T.ShaderMaterial({
    side: T.BackSide,
    depthWrite: false,
    vertexShader:
      'varying vec3 o;void main(){o=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec3 o;${NOISE}${DEEP}${LIN}void main(){vec3 d=normalize(o),c;${paint}gl_FragColor=vec4(c,1.);}`,
  });
  room.add(new T.Mesh(ball, painter));
  const sheet = new T.WebGLCubeRenderTarget(1024, {
    type: T.HalfFloatType,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  });
  new T.CubeCamera(1, 900, sheet).update(renderer, room);
  // Lamps only what is near can see.
  room.add(...lamps);
  const pmrem = new T.PMREMGenerator(renderer),
    mirrored = pmrem.fromScene(room, 0.008, 1, 900);
  pmrem.dispose();
  scene.environment = mirrored.texture;
  painter.dispose();
  const sky = new T.Mesh(
    ball,
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: { map: { value: sheet.texture } },
      vertexShader:
        'varying vec3 o;void main(){o=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:
        'uniform samplerCube map;varying vec3 o;void main(){gl_FragColor=vec4(textureCube(map,o).rgb,1.);}',
    }),
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  return {
    sky,
    dispose() {
      sheet.dispose();
      mirrored.dispose();
      for (const lamp of lamps)
        if (lamp instanceof T.Mesh) {
          lamp.geometry.dispose();
          lamp.material.dispose();
        }
    },
  };
}
/** A soft box for the mirrored surroundings. */
function lamp(color: string, power: number, wide: number, high: number, at: [number, number, number]) {
  const made = new T.Mesh(
    new T.PlaneGeometry(wide, high),
    new T.MeshBasicMaterial({ color, side: T.DoubleSide }),
  );
  made.material.color.multiplyScalar(power);
  made.position.set(...at);
  made.lookAt(0, 0, 0);
  return made;
}
/** Everything out of focus goes behind, and the lights reach it. */
function behind(scene: T.Scene, ...items: T.Object3D[]) {
  for (const item of items) {
    item.traverse((part) => part.layers.set(BEHIND));
    scene.add(item);
  }
}
function lights(
  scene: T.Scene,
  key: [string, number],
  rim: [string, number, [number, number, number]],
  sky: [string, string, number],
) {
  const sun = new T.DirectionalLight(...key),
    back = new T.DirectionalLight(rim[0], rim[1]),
    air = new T.HemisphereLight(...sky);
  back.position.set(...rim[2]);
  for (const one of [sun, back, air]) one.layers.enable(BEHIND);
  scene.add(sun, sun.target, back, air);
  return sun;
}

// ---- Space

function space(scene: T.Scene, renderer: T.WebGLRenderer): WorldHd {
  const r = rand(7);
  // Clouds of gas lit from a star to the left, lanes of dust before them, and calm darkness in between.
  const painted = paintedSky(
    renderer,
    scene,
    `vec3 q=d*1.9+vec3(3.,0.,1.);vec3 w=vec3(fbm6(q),fbm6(q+5.2),fbm6(q+9.7))-.5;
    float a=fbm6(q*1.25+w*2.6),b=fbm6(q*2.6+w*3.4+4.);
    vec3 s=normalize(vec3(-.8,.35,-.5));float a2=fbm6((d+s*.05)*1.9*1.25+vec3(3.75,0.,1.25)+w*2.6);
    float lit=clamp(.5+(a-a2)*5.,0.,1.);
    float big=smoothstep(.46,.78,a+b*.16),thin=pow(smoothstep(.4,.75,b),2.);
    float lane=smoothstep(.1,.0,abs(fbm6(q*1.7+w*2.)-.5))*smoothstep(.4,.6,b);
    float where=smoothstep(.1,.9,noise3(d*1.3+2.)+.25);
    c=vec3(.0022,.0035,.011);
    c+=mix(vec3(.02,.045,.17),vec3(.19,.035,.15),smoothstep(.35,.65,noise3(d*1.7+7.)))*big*(.25+lit*1.5)*where;
    c+=vec3(.02,.13,.17)*thin*lit*where*.8;c+=vec3(.5,.2,.16)*pow(big*lit,4.)*.28;
    c*=1.-lane*.72;
    vec2 k=star(d,260.,.9972),m=star(d,120.,.9982),g=star(d,46.,.9988);
    c+=mix(vec3(.6,.75,1.),vec3(1.,.8,.6),k.y)*k.x*.9*(1.-big*.6)+mix(vec3(.55,.75,1.),vec3(1.,.75,.5),m.y)*m.x*2.2+vec3(.8,.9,1.)*g.x*5.;`,
    [
      lamp('#ffe6c8', 6, 260, 130, [-250, 330, 260]),
      lamp('#6fb2ff', 9, 50, 420, [380, 30, -160]),
      lamp('#d76bff', 5, 300, 40, [-60, -260, 180]),
    ],
  );
  const sun = lights(scene, ['#ffe6c6', 2.5], ['#4aa2ff', 2.6, [6, -1, -8]], ['#31406f', '#1a1030', 1]);
  const SUN = 'normalize(vec3(-.82,.42,.28))';
  // A planet with storms and air, its ring, and the shadow each throws on the other.
  const planet = new T.Group(),
    RING = 'vec3 up=normalize(vec3(.2,.94,.28));';
  const ball = new T.Mesh(
    new T.SphereGeometry(70, 96, 64),
    new T.ShaderMaterial({
      uniforms: { time: { value: 0 } },
      vertexShader:
        'varying vec3 n,o,v;void main(){n=normalize(mat3(modelMatrix)*normal);o=position/70.;vec4 w=modelMatrix*vec4(position,1.);v=normalize(w.xyz-cameraPosition);gl_Position=projectionMatrix*viewMatrix*w;}',
      fragmentShader: `uniform float time;varying vec3 n,o,v;${NOISE}${DEEP}
      void main(){vec3 N=normalize(n);${RING}float lat=dot(N,up);vec3 q=vec3(N.x*1.2,lat*5.,N.z*1.2);
      float w1=fbm6(q*1.6+vec3(time*.01,0.,0.)),w2=fbm6(vec3(N.x*3.,lat*16.+w1*3.4,N.z*3.));
      float band=.5+.5*sin(lat*23.+w1*6.+w2*2.);
      vec3 c=mix(vec3(.36,.1,.035),vec3(.82,.46,.19),band);c=mix(c,vec3(.95,.76,.5),smoothstep(.55,.85,w2)*.7);
      c=mix(c,vec3(.2,.035,.03),smoothstep(.62,.8,w1)*.8);
      vec3 L=${SUN};float light=smoothstep(-.12,.95,dot(N,L));
      // The shadow of the ring.
      float t=-lat/max(.02,dot(L,up));vec3 h=N+L*t;float far=length(h)*70.;
      light*=1.-.62*step(0.,t)*smoothstep(92.,98.,far)*smoothstep(150.,140.,far)*(.5+.5*noise3(vec3(far*.55,1.,2.)));
      float e=1.-max(0.,dot(N,-v));
      gl_FragColor=vec4(c*light*.95+vec3(.95,.36,.16)*pow(e,3.)*light*.9,1.);}`,
    }),
  );
  const air = new T.Mesh(
    new T.SphereGeometry(74.5, 64, 48),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: T.BackSide,
      blending: T.AdditiveBlending,
      vertexShader:
        'varying vec3 n,v;void main(){n=normalize(mat3(modelMatrix)*normal);vec4 w=modelMatrix*vec4(position,1.);v=normalize(w.xyz-cameraPosition);gl_Position=projectionMatrix*viewMatrix*w;}',
      fragmentShader: `varying vec3 n,v;void main(){float e=max(0.,dot(normalize(n),v));gl_FragColor=vec4(vec3(1.,.42,.2)*pow(e*2.6,3.)*smoothstep(-.3,.8,dot(normalize(n),${SUN}))*.9,1.);}`,
    }),
  );
  const ring = new T.Mesh(
    new T.RingGeometry(92, 152, 220, 1),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      uniforms: { middle: { value: planet.position } },
      vertexShader:
        'varying vec2 p;varying vec3 w;void main(){p=position.xy;w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}',
      fragmentShader: `uniform vec3 middle;varying vec2 p;varying vec3 w;${NOISE}void main(){float r=length(p);
      float b=noise3(vec3(r*.55,1.,2.))*.5+noise3(vec3(r*1.9,4.,2.))*.3+noise3(vec3(r*7.,2.,5.))*.2;
      float a=smoothstep(92.,97.,r)*smoothstep(152.,142.,r)*smoothstep(.22,.6,b)*(1.-.9*smoothstep(1.6,.6,abs(r-127.)));
      vec3 L=${SUN},q=w-middle;float back=dot(q,L),off=length(q-L*back);float lit=1.-.94*step(back,0.)*smoothstep(72.,67.,off);
      gl_FragColor=vec4(mix(vec3(.62,.34,.17),vec3(.5,.52,.66),b)*lit*.9,a*.85);}`,
    }),
  );
  ring.rotation.set(-1.28, 0.22, 0);
  planet.add(ball, air, ring);
  const { material: dust } = stony({ roughness: 1 }, 'moon', {
    color:
      'float n=fbm3(p*.45+3.);return mix(vec3(.11,.12,.15),vec3(.34,.35,.4),smoothstep(.35,.65,n))*(.8+.4*noise3(p*3.));',
    high: 'smoothstep(.5,.2,cells(p*.42))*-.9+fbm3(p*1.1)*.8+smoothstep(.4,.1,cells(p*1.3))*-.3',
    deep: 0.9,
    own: true,
  });
  const moon = new T.Mesh(new T.SphereGeometry(8, 64, 48), dust);
  // Rocks with craters, far away: nothing that could be taken for an obstacle.
  const rock = new T.IcosahedronGeometry(1, 14),
    at = rock.getAttribute('position'),
    v = new T.Vector3();
  const dents = Array.from({ length: 9 }, () => ({
    at: new T.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(),
    wide: 0.25 + r() * 0.4,
  }));
  for (let i = 0; i < at.count; i++) {
    v.fromBufferAttribute(at, i).normalize();
    let f =
      0.86 +
      0.2 * Math.sin(v.x * 2.6 + v.y * 1.7) * Math.cos(v.z * 2.3 + v.y) +
      0.05 * Math.sin(v.x * 7 + v.z * 6);
    for (const dent of dents) {
      const d = v.distanceTo(dent.at) / dent.wide;
      if (d < 1.25) f += d < 1 ? (d * d - 1) * 0.16 * dent.wide + 0.02 : (1.25 - d) * 0.08;
    }
    at.setXYZ(i, v.x * f * 1.15, v.y * f * 0.85, v.z * f);
  }
  rock.computeVertexNormals();
  const { material: stone } = stony({ roughness: 0.95 }, 'rock', {
    color: 'float n=fbm3(p*3.);return mix(vec3(.035,.03,.04),vec3(.17,.14,.14),n)*(.7+.6*noise3(p*19.));',
    high: 'fbm3(p*5.)*.9+smoothstep(.45,.15,cells(p*3.2))*-.5',
    deep: 0.14,
    own: true,
  });
  const COUNT = 46,
    SPAN = 260,
    rocks = new T.InstancedMesh(rock, stone, COUNT);
  rocks.frustumCulled = false;
  const stones = Array.from({ length: COUNT }, () => ({
    x: r() * SPAN,
    y: -26 + r() * 62,
    z: -55 - r() * 60,
    s: 0.4 + r() ** 3 * 2.4,
    a: r() * 6,
    b: (r() - 0.5) * 0.5,
  }));
  behind(scene, painted.sky, planet, moon, rocks);
  const specks = streaks(scene, 90, '#a9d4ff', 0.3, 0.55);
  const m = new T.Matrix4(),
    q = new T.Quaternion(),
    e = new T.Euler(),
    p = new T.Vector3(),
    s = new T.Vector3();
  scene.environmentIntensity = 0.85;
  return {
    bright: false,
    colors: { later: '#3f7dff', next: '#ffb02e', sounds: '#ffd35c', missed: '#ff4560' },
    gate: stationGate(),
    pipe: wormholeHd,
    radius: 0.93,
    sides: 48,
    every: 99,
    slopes: ['#1b1260', '#1fa9c4', '#e04fb8'],
    ink: {
      heard: '#7df3ff',
      guide: '#ffd68a',
      good: '#63f5a4',
      bad: '#ff5470',
      text: '#ffffff',
      beat: '#34539c',
      bar: '#7fb2f0',
    },
    bloom: [0.34, 0.6, 1],
    exposure: 1.05,
    haze: 0.16,
    blur: 0.0065,
    ship: { paint: ['#f58a08', '#b81a05', '#240204'], light: '#5fe3ff', flame: '#2f8dff' },
    sun,
    from: [-5, 8, 8],
    spots: [
      ['#fff0dc', 230, 0],
      ['#6f7dff', 300, 0.35],
      ['#35b6ff', 300, 0.3],
    ],
    ground: null,
    floor: -60,
    flare: [0.07, 0.12, 0.3],
    update({ camera, x, time }) {
      painted.sky.position.copy(camera.position);
      ball.material.uniforms.time.value = time;
      placeFar(planet.position, camera, 420, 236, 122);
      placeFar(moon.position, camera, 300, -120, 78);
      moon.rotation.y = time * 0.01;
      stones.forEach((o, i) => {
        e.set(o.a + time * o.b, o.a * 2 + time * o.b * 0.7, 0);
        m.compose(p.set(round(o.x, x, SPAN), o.y, o.z), q.setFromEuler(e), s.setScalar(o.s));
        rocks.setMatrixAt(i, m);
      });
      rocks.instanceMatrix.needsUpdate = true;
      specks(x, time);
    },
    dispose: painted.dispose,
  };
}

/** Dust drawn out by the speed, or rain: thin lines that come round again. */
function streaks(scene: T.Scene, many: number, color: string, opacity: number, long: number, rain = false) {
  const places = new Float32Array(many * 2 * 4),
    at = new Float32Array(many * 2 * 3),
    r = rand(11);
  for (let i = 0; i < many; i++) {
    const own = [r(), r(), r()];
    for (const end of [0, 1]) places.set([...own, end], (i * 2 + end) * 4);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(at, 3));
  geometry.setAttribute('own', new T.BufferAttribute(places, 4));
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    uniforms: { x: { value: 0 }, time: { value: 0 }, color: { value: new T.Color(color) } },
    vertexShader: `attribute vec4 own;uniform float x,time;varying float a;void main(){
      vec3 p=vec3(own.x*44.,own.y*16.-5.,-16.+own.z*21.);a=.35+.65*(1.-own.w);
      ${
        rain
          ? `p.y=mod(p.y-time*(15.+own.z*5.),16.)-4.;p.x-=time*1.5;p.y+=own.w*${long.toFixed(2)};`
          : `p.x-=time*(6.+own.z*5.);`
      }
      p.x=mod(p.x-x+22.,44.)-22.+x${rain ? `-.1*own.w*${long.toFixed(2)}` : `+own.w*${long.toFixed(2)}`};
      gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
    fragmentShader: `uniform vec3 color;varying float a;void main(){gl_FragColor=vec4(color*a,${opacity.toFixed(2)});}`,
  });
  const lines = new T.LineSegments(geometry, material);
  lines.frustumCulled = false;
  scene.add(lines);
  return (x: number, time: number) => {
    material.uniforms.x.value = x;
    material.uniforms.time.value = time;
  };
}

/** Ground that mirrors: `paint` turns `c` (what it mirrors) into what one sees at `w`. */
function mirrorGround(
  floor: number,
  uniforms: Record<string, { value: unknown }>,
  paint: string,
  ripple: string,
) {
  const made = new T.Mesh(
    new T.PlaneGeometry(900, 620).rotateX(-Math.PI / 2),
    new T.ShaderMaterial({
      uniforms: { mirror: { value: null }, screen: { value: [1, 1] }, time: { value: 0 }, ...uniforms },
      vertexShader:
        'varying vec3 w;void main(){w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}',
      fragmentShader: `uniform sampler2D mirror;uniform vec2 screen;uniform float time;${Object.keys(uniforms)
        .map((name) => `uniform ${name === 'fogColor' ? 'vec3' : 'float'} ${name};`)
        .join('')}varying vec3 w;${NOISE}${LIN}
        float ln(float v,float k){float f=fwidth(v);return smoothstep(k+f,k,abs(v));}
        void main(){vec3 view=w-cameraPosition;float far=length(view);view/=far;
        vec2 off=vec2(0.);float drag=.02,pool=1.;${ripple}
        vec2 at=gl_FragCoord.xy/screen;at.x=1.-at.x;vec3 c=vec3(0.);
        for(int i=0;i<7;i++){float k=float(i)/6.-.5;c+=texture2D(mirror,clamp(at+off+vec2(0.,k*drag),.001,.999)).rgb*(1.-abs(k));}c/=5.;
        ${paint}gl_FragColor=vec4(c,1.);}`,
    }),
  );
  made.position.y = floor;
  made.frustumCulled = false;
  return made;
}

// ---- A city at night

function city(scene: T.Scene, renderer: T.WebGLRenderer): WorldHd {
  const r = rand(21),
    FLOOR = -1.6;
  scene.fog = new T.Fog('#2a0d3c', 26, 150);
  const painted = paintedSky(
    renderer,
    scene,
    `float h=d.y;c=mix(vec3(.62,.085,.13),vec3(.1,.012,.13),smoothstep(-.02,.22,h));c=mix(c,vec3(.004,.004,.02),smoothstep(.12,.55,h));
    vec3 q=vec3(d.x*3.,d.y*13.,d.z*3.);float m=fbm6(q+fbm6(q*1.3)*1.2);
    c=mix(c,mix(vec3(.95,.2,.16),vec3(.14,.02,.15),smoothstep(.02,.3,h)),smoothstep(.48,.72,m)*smoothstep(.42,.05,h)*.7);
    vec2 k=star(d,210.,.9975);c+=vec3(.7,.8,1.)*k.x*smoothstep(.2,.5,h)*.9;`,
    [
      lamp('#ffd9ee', 15, 240, 110, [-260, 320, 250]),
      lamp('#ff2f9e', 16, 60, 380, [-400, 60, -60]),
      lamp('#22c4ff', 16, 60, 380, [400, 60, -60]),
      lamp('#ff4fb0', 6, 420, 20, [0, -180, 260]),
    ],
  );
  const sun = lights(scene, ['#ffc4e6', 1.9], ['#36c8ff', 2, [4, 3, -8]], ['#57358f', '#7a1c5c', 0.9]);
  // A large sun behind the roofs.
  const disc = new T.Mesh(
    new T.CircleGeometry(66, 96),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader:
        'varying vec2 p;void main(){p=position.xy/66.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:
        'varying vec2 p;void main(){vec3 c=mix(vec3(1.5,.05,.25),vec3(2.1,1.05,.25),smoothstep(-.6,.8,p.y));float w=mix(.42,.0,smoothstep(-.9,.25,p.y));float f=fwidth(p.y*7.5);float a=smoothstep(w-f,w+f,fract(p.y*7.5));gl_FragColor=vec4(c,a*smoothstep(1.,.985,length(p)));}',
    }),
  );
  const halo = new T.Mesh(
    new T.PlaneGeometry(420, 420),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      vertexShader:
        'varying vec2 p;void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:
        'varying vec2 p;void main(){float r=length(p);gl_FragColor=vec4(vec3(1.,.09,.2)*pow(max(0.,1.-r),2.6)*.9,1.);}',
    }),
  );
  // Towers that step back towards the top, masts with a red lamp, and signs down their sides.
  const SPAN = 280,
    N = 52;
  const boxes: { x: number; z: number; w: number; d: number; from: number; to: number; seed: number[] }[] =
    [];
  for (const [z, deep, most] of [
    [-36, 7, 10],
    [-54, 9, 21],
    [-78, 12, 40],
  ])
    for (let i = 0; i < N; i++) {
      const x = (i / N) * SPAN,
        own = z + (r() - 0.5) * 4,
        high = most * (0.3 + 0.7 * r()),
        seed = [r(), r(), r()];
      let w = 3.6 + r() * 1.9,
        from = 0;
      const steps = high > 7 ? 1 + Math.floor(r() * 3) : 1;
      for (let k = 0; k < steps; k++) {
        const to = k === steps - 1 ? high : from + (high - from) * (0.45 + r() * 0.25);
        boxes.push({ x, z: own, w, d: deep * (w / 5), from, to, seed: [...seed, k === steps - 1 ? 1 : 0] });
        from = to;
        w *= 0.62 + r() * 0.18;
      }
      if (high > 11 && seed[0] > 0.35)
        boxes.push({ x, z: own, w: 0.16, d: 0.16, from: high, to: high + 2 + r() * 4, seed: [...seed, 2] });
    }
  const box = new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  box.setAttribute('seed', new T.InstancedBufferAttribute(new Float32Array(boxes.flatMap((o) => o.seed)), 4));
  const facade = new T.ShaderMaterial({
    fog: true,
    uniforms: T.UniformsUtils.merge([T.UniformsLib.fog, { power: { value: 0 }, time: { value: 0 } }]),
    vertexShader: `attribute vec4 seed;varying vec3 w,n,eye;flat varying vec4 sd;varying vec3 size;varying float high;
      #include <fog_pars_vertex>
      void main(){sd=seed;n=normal;size=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));w=position*size;
      vec4 at=modelMatrix*instanceMatrix*vec4(position,1.);high=at.y;eye=at.xyz-cameraPosition;vec4 mvPosition=viewMatrix*at;gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `uniform float power,time;varying vec3 w,n,eye;flat varying vec4 sd;varying vec3 size;varying float high;
      #include <fog_pars_fragment>
      float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      void main(){vec3 col;vec3 neon=sd.y<.4?vec3(1.,.045,.4):sd.y<.75?vec3(.03,.55,1.):vec3(1.,.35,.04);
      if(sd.w>1.5)col=vec3(.01)+vec3(4.,.1,.08)*smoothstep(size.y-.35,size.y-.3,w.y)*(.3+.7*step(.5,fract(time*.6+sd.x)));
      else{bool flank=abs(n.x)>.5;vec2 q=flank?w.zy:w.xy;float wide=flank?size.z:size.x;
      vec2 g=q*vec2(2.1,1.5),c=floor(g),f=fract(g);float up=1.-abs(n.y);
      // Rooms behind the panes: a wall, a lamp, and whoever is still awake.
      vec2 look=(flank?eye.zy:eye.xy)/max(1.,abs(flank?eye.x:eye.z));vec2 in_=f-.5+look*.35;
      float h=h2(c+sd.xy*91.),lit=step(.6,h),pane=step(.14,f.x)*step(f.x,.86)*step(.2,f.y)*step(f.y,.84);
      vec3 warm=mix(vec3(1.,.48,.16),vec3(.35,.65,1.),step(.62,sd.x));warm=mix(warm,vec3(1.,.14,.5),step(.95,h));
      float room=.35+.65*smoothstep(.55,.05,length(in_-vec2(.1,.28)));float ledge=step(f.y,.1);
      col=mix(vec3(.006,.004,.016),vec3(.016,.009,.032),ledge)+neon*.012*smoothstep(8.,0.,high);
      col+=warm*room*lit*pane*up*(.35+1.1*h2(c+3.));col+=vec3(.02,.03,.06)*pane*(1.-lit)*up;
      // A sign: blocks of light one below the other.
      float mid=(.2+sd.z*.6)*wide-wide*.5,s=abs(q.x-mid);
      if(sd.z>.5&&!flank){float cell=floor(q.y*1.7);float on=step(.25,h2(vec2(cell,sd.x*77.)))*step(size.y*.25,w.y)*step(w.y,size.y*.85);
        float glyph=step(.3,h2(floor(vec2(q.x-mid,q.y)*7.)+sd.xy*31.));
        col=mix(col,vec3(.01),step(s,.42)*step(size.y*.22,w.y)*step(w.y,size.y*.88));
        col+=neon*(step(s,.3)*glyph*on*step(.12,fract(q.y*1.7))*2.6+step(abs(s-.38),.03)*step(size.y*.22,w.y)*step(w.y,size.y*.88)*1.8);}
      float edge=step(size.y-w.y,.13)*up*step(.5,sd.w);col+=neon*edge*(1.3+power*1.6);
      float corner=step(wide*.5-abs(q.x),.05)*up*step(.72,sd.x);col+=neon*corner*.9;}
      gl_FragColor=vec4(col*.5,1.);
      #include <fog_fragment>
      }`,
  });
  const houses = new T.InstancedMesh(box, facade, boxes.length);
  houses.frustumCulled = false;
  const road = mirrorGround(
    FLOOR,
    { power: { value: 0 }, fogColor: { value: new T.Color('#2a0d3c') } },
    `vec3 wet=c;float face=.25+.75*pow(1.-max(0.,-view.y),3.);
    float grain=noise3(vec3(w.xz*9.,2.));vec3 tar=vec3(.006,.005,.012)*(.6+grain);
    c=tar+wet*mix(.16,.85,pool)*face;
    vec2 g=abs(fract(w.xz/vec2(4.,2.))-.5)*vec2(4.,2.);float gr=max(ln(2.-g.x,.018),ln(1.-g.y,.014))*smoothstep(-26.,-8.,w.z);
    c+=vec3(.26,.03,.9)*gr*(.35+power*.4);
    float side=ln(abs(w.z)-5.6,.05);c+=vec3(.03,.7,1.)*side*2.2;
    float dash=ln(w.z,.05)*step(.45,fract(w.x*.25));c+=vec3(1.,.08,.45)*dash*1.8;
    c=mix(c,fogColor,smoothstep(40.,170.,far));`,
    `float n=fbm3(vec3(w.xz*.42,1.));pool=smoothstep(.38,.56,n);
    off=vec2(noise3(vec3(w.xz*1.6,time*1.3))-.5,noise3(vec3(w.xz*1.6+40.,time*1.3))-.5)*.006+(vec2(noise3(vec3(w.xz*8.,1.)),noise3(vec3(w.xz*8.,9.)))-.5)*mix(.045,.002,pool);
    drag=mix(.14,.03,pool);`,
  );
  // Traffic in the air: a light in front or two behind.
  const cars = Array.from({ length: 26 }, () => {
    const way = r() < 0.5 ? 1 : -1,
      made = new T.Mesh(
        new T.CapsuleGeometry(0.1, 2.2 + r() * 2, 4, 8).rotateZ(Math.PI / 2),
        new T.MeshBasicMaterial({
          color: new T.Color(way > 0 ? '#ff2038' : '#bfeaff').multiplyScalar(1.5),
          fog: false,
        }),
      );
    return { made, way, x: r() * SPAN, y: 7 + r() * 16, z: -26 - r() * 22, v: 6 + r() * 9 };
  });
  behind(scene, painted.sky, halo, disc, houses, road, ...cars.map((car) => car.made));
  const rain = streaks(scene, 420, '#9fc4ff', 0.1, 0.5, true);
  const m = new T.Matrix4();
  let level = 0;
  scene.environmentIntensity = 0.75;
  return {
    bright: false,
    colors: { later: '#b57bff', next: '#ffcf3d', sounds: '#ff4fc3', missed: '#ff4560' },
    gate: neonGate(),
    pipe: neonHd,
    radius: 0.9,
    sides: 48,
    every: 1.7,
    slopes: ['#240a52', '#1fa9c4', '#e04fb8'],
    ink: {
      heard: '#7df3ff',
      guide: '#ffd68a',
      good: '#63f5a4',
      bad: '#ff5470',
      text: '#ffffff',
      beat: '#6a2cc0',
      bar: '#e645c0',
    },
    bloom: [0.4, 0.62, 1],
    exposure: 1.1,
    haze: 0.16,
    blur: 0.0145,
    ship: { paint: ['#ff7ae0', '#a513f2', '#16053f'], light: '#46f0ff', flame: '#ff3fc4' },
    sun,
    from: [-5, 9, 8],
    spots: [
      ['#ffe4f4', 420, 0.1],
      ['#ff2a9a', 430, 1.5],
      ['#22a6ff', 470, 1.5],
    ],
    ground: road,
    floor: FLOOR,
    flare: [0.1, 0.1, 0.28],
    update({ camera, x, time, power, dt }) {
      level += (power - level) * Math.min(1, dt * 9);
      painted.sky.position.copy(camera.position);
      placeFar(disc.position, camera, 330, 34, 40);
      disc.lookAt(camera.position);
      halo.position.copy(disc.position);
      halo.quaternion.copy(disc.quaternion);
      road.position.x = x;
      road.material.uniforms.time.value = facade.uniforms.time.value = time;
      road.material.uniforms.power.value = facade.uniforms.power.value = level;
      boxes.forEach((o, i) => {
        m.makeScale(o.w, o.to - o.from, o.d).setPosition(round(o.x, x, SPAN), FLOOR + o.from, o.z);
        houses.setMatrixAt(i, m);
      });
      houses.instanceMatrix.needsUpdate = true;
      for (const car of cars)
        car.made.position.set(round(car.x + car.way * time * car.v, x, SPAN), car.y, car.z);
      rain(x, time);
    },
    dispose: painted.dispose,
  };
}

// ---- Islands in the sky

/** Clouds worked out once as a volume with light in it: pictures for what drifts by. */
function paintClouds(renderer: T.WebGLRenderer, many: number) {
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    scene = new T.Scene();
  const painter = new T.ShaderMaterial({
    uniforms: { seed: { value: 0 } },
    vertexShader: 'varying vec2 p;void main(){p=position.xy;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `uniform float seed;varying vec2 p;${NOISE}${DEEP}
      float thick(vec3 q){float d=-1.;for(int i=0;i<7;i++){float k=float(i),h=hash1(vec3(k,seed,1.));
        vec3 m=vec3((k-3.)*.27,-.28+h*.2+.24*(1.-abs(k-3.)/3.5),(hash1(vec3(k,seed,2.))-.5)*.4);
        d=max(d,(.2+.17*(1.-abs(k-3.)/4.)+h*.05)-length((q-m)*vec3(1.,1.12,1.)));}
        d=min(d,(q.y+.46)*.9);return smoothstep(-.06,.15,d*1.15+(fbm6(q*3.4+seed*7.)-.5)*.5);}
      void main(){vec3 L=normalize(vec3(-.45,.78,.5)),sum=vec3(0.);float clear=1.;
      for(int i=0;i<44;i++){vec3 q=vec3(p*vec2(1.25,.8),.75-float(i)/44.*1.5);float t=thick(q);if(t<.01)continue;
        float shade=0.;for(int k=1;k<6;k++)shade+=thick(q+L*float(k)*.085);
        float sun=exp(-shade*.95)*(1.-.55*exp(-t*3.));vec3 c=vec3(1.,.9,.74)*sun*1.5+mix(vec3(.24,.4,.62),vec3(.5,.68,.9),q.y+.55);
        float a=1.-exp(-t*.5);sum+=c*a*clear;clear*=1.-a;if(clear<.01)break;}
      gl_FragColor=vec4(sum,1.-clear);}`,
  });
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), painter);
  quad.frustumCulled = false;
  scene.add(quad);
  const sheets = Array.from({ length: many }, (_, i) => {
    const sheet = new T.WebGLRenderTarget(512, 328, {
      type: T.HalfFloatType,
      generateMipmaps: true,
      minFilter: T.LinearMipmapLinearFilter,
    });
    painter.uniforms.seed.value = i * 3.7 + 1;
    renderer.setRenderTarget(sheet);
    renderer.render(scene, camera);
    return sheet;
  });
  renderer.setRenderTarget(null);
  quad.geometry.dispose();
  painter.dispose();
  return sheets;
}
/** An island of the size 1: meadow with bumps above, a root of rock below. */
function islandShape(seed: number) {
  const ROUND = 64,
    ROWS = 46,
    at: number[] = [],
    index: number[] = [];
  const wave = (a: number, b: number) =>
    Math.sin(a * 2 + seed) * 0.5 +
    Math.sin(a * 3 + seed * 2.3 + b * 3) * 0.3 +
    Math.sin(a * 7 + seed * 1.7 + b * 9) * 0.16;
  for (let row = 0; row <= ROWS; row++)
    for (let k = 0; k <= ROUND; k++) {
      const a = (k / ROUND) * Math.PI * 2,
        top = row / 16;
      let far, y;
      if (row <= 16) {
        far = top * (1 + wave(a, 0) * 0.16);
        y = 0.1 * (1 - top ** 4) + 0.05 * Math.sin(far * 5 + a * 2 + seed) * (1 - top) - 0.05 * top ** 6;
      } else {
        const down = (row - 16) / (ROWS - 16);
        const ledge = Math.abs(((down * 7 + Math.sin(a * 2 + seed) * 0.4) % 1) - 0.5);
        far =
          (1 + wave(a, 0) * 0.16) *
          (1 - down) ** 0.62 *
          (0.94 - ledge * 0.1 + wave(a * 2, down) * 0.15 * down);
        y = -0.05 - down * (1.5 + wave(a * 2, 1) * 0.35 * down);
      }
      at.push(Math.cos(a) * far, y, Math.sin(a) * far);
      if (row < ROWS && k < ROUND) {
        const i = row * (ROUND + 1) + k;
        index.push(i, i + 1, i + ROUND + 1, i + 1, i + ROUND + 2, i + ROUND + 1);
      }
    }
  const made = new T.BufferGeometry();
  made.setAttribute('position', new T.BufferAttribute(new Float32Array(at), 3));
  made.setIndex(index);
  made.computeVertexNormals();
  return made;
}
function islands(scene: T.Scene, renderer: T.WebGLRenderer): WorldHd {
  const r = rand(5),
    SEA = -15;
  const painted = paintedSky(
    renderer,
    scene,
    `float h=d.y;c=mix(vec3(.34,.62,.93),vec3(.05,.24,.76),smoothstep(-.02,.42,h));c=mix(c,vec3(.018,.1,.5),smoothstep(.3,.95,h));
    vec3 s=normalize(vec3(.52,.3,-.8));float k=max(0.,dot(d,s));
    vec2 g=d.xz/(abs(h)+.16);float veil=fbm6(vec3(g*vec2(.5,1.1)+fbm6(vec3(g*.7,3.))*1.4,2.));
    c=mix(c,vec3(.95,.97,1.),smoothstep(.5,.82,veil)*smoothstep(.06,.3,h)*.55);
    c+=vec3(1.,.72,.38)*(pow(k,900.)*9.+pow(k,90.)*.5+pow(k,9.)*.1);`,
    [lamp('#fff3da', 4, 220, 160, [-240, 380, 300])],
  );
  scene.fog = new T.Fog('#9fd2f4', 70, 290);
  const sun = lights(scene, ['#fff0d0', 2.9], ['#8fd0ff', 1.2, [5, 2, -8]], ['#bfe2ff', '#4f93b8', 1.5]);
  const sea = mirrorGround(
    SEA,
    { fogColor: { value: new T.Color('#9fd2f4') } },
    `float face=.04+.96*pow(1.-clamp(-view.y*1.05,0.,1.),5.);vec3 deep=mix(vec3(.003,.06,.15),vec3(.01,.2,.28),fbm3(vec3(w.xz*.035,1.)));
    vec3 n=normalize(vec3((off.x)*30.,1.,(off.y)*30.));vec3 s=normalize(vec3(.52,.3,-.8));
    float glint=pow(max(0.,dot(reflect(view,n),s)),420.);
    float foam=smoothstep(.62,.72,fbm3(vec3(w.xz*.16,time*.08)))*smoothstep(.5,.7,noise3(vec3(w.xz*.9,time*.3)));
    c=mix(deep,c,face)+vec3(1.,.85,.6)*glint*1.1+vec3(.5,.6,.65)*foam*.35;c=mix(c,fogColor,smoothstep(120.,330.,far));`,
    `vec2 a=w.xz*.22;off=vec2(noise3(vec3(a,time*.5))+.5*noise3(vec3(a*2.7,time*.9))-.75,noise3(vec3(a+31.,time*.5))+.5*noise3(vec3(a*2.7+17.,time*.9))-.75)*.03/(1.+far*.01);drag=.03;`,
  );
  const { material: ground } = stony({ roughness: 0.95 }, 'island', {
    color: `float l=p.y*13.+noise3(p*vec3(3.,1.,3.))*2.;float k=floor(l);vec3 rock=mix(vec3(.2,.11,.065),vec3(.52,.33,.2),hash1(vec3(k,3.,1.)));
      rock*=.7+.5*noise3(p*vec3(9.,22.,9.));float n=fbm3(p*5.);vec3 grass=mix(vec3(.045,.2,.02),vec3(.3,.5,.06),n);grass=mix(grass,vec3(.5,.45,.14),smoothstep(.6,.75,noise3(p*3.7+4.))*.5);
      return mix(rock,grass,smoothstep(-.1,-.03,p.y+noise3(p*17.)*.07-.03));`,
    high: 'fbm3(p*9.)*.8+noise3(p*vec3(7.,26.,7.))*.4',
    deep: 0.05,
    own: true,
  });
  const leaves = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  const crown = (color: string, size: number, high: number, x: number, y: number, z: number) => {
    const made = new T.IcosahedronGeometry(1, 5),
      at = made.getAttribute('position'),
      tint = new Float32Array(at.count * 3),
      c = new T.Color();
    for (let i = 0; i < at.count; i++) {
      const [a, b, d] = [at.getX(i), at.getY(i), at.getZ(i)];
      const k =
        1 +
        0.16 * Math.sin(a * 7 + x * 90) * Math.sin(b * 6 + 1) * Math.sin(d * 8 + z * 70) +
        0.05 * Math.sin(a * 17 + d * 13);
      at.setXYZ(i, x + a * k * size, y + b * k * size * high, z + d * k * size);
      c.set(color)
        .multiplyScalar(0.45 + 0.4 * (b + 1))
        .toArray(tint, i * 3);
    }
    made.setAttribute('color', new T.BufferAttribute(tint, 3));
    made.computeVertexNormals();
    return made.deleteAttribute('uv');
  };
  const trunk = (x: number, y: number, z: number) => {
    const made = new T.CylinderGeometry(0.012, 0.022, 0.24, 7).toNonIndexed().translate(x, y + 0.1, z);
    const tint = new Float32Array(made.getAttribute('position').count * 3);
    for (let i = 0; i < tint.length; i += 3) tint.set([0.12, 0.06, 0.03], i);
    made.setAttribute('color', new T.BufferAttribute(tint, 3));
    return made.deleteAttribute('uv');
  };
  const fall = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: { time: { value: 0 } },
    vertexShader:
      'varying vec2 u;void main(){u=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `uniform float time;varying vec2 u;${NOISE}void main(){float v=1.-u.y;float n=noise3(vec3(u.x*9.,v*7.-time*1.6,1.))*.6+noise3(vec3(u.x*26.,v*15.-time*2.6,4.))*.4;
      float a=smoothstep(.0,.3,u.x)*smoothstep(1.,.7,u.x)*smoothstep(1.,.35,v)*smoothstep(.2,.65,n+.25*(1.-v));gl_FragColor=vec4(vec3(.8,.92,1.)*(.7+.5*n),a*.8);}`,
  });
  const shapes = [1, 2.4, 4.1, 5.7].map(islandShape);
  const SPAN = 170;
  const land = Array.from({ length: 24 }, (_, i) => {
    const group = new T.Group(),
      far = 26 + r() * 62,
      s = 1.8 + r() * 2.2 + far * 0.08;
    group.add(new T.Mesh(shapes[i % 4], ground));
    const parts: T.BufferGeometry[] = [];
    for (let k = 0; k < 7 + r() * 9; k++) {
      const a = r() * 6.3,
        d = Math.sqrt(r()) * 0.72,
        size = 0.07 + r() * 0.09,
        x = Math.cos(a) * d,
        z = Math.sin(a) * d,
        y = 0.1 * (1 - d ** 4);
      const color = r() < 0.72 ? ['#2c7a1e', '#3f9426', '#1f6430'][k % 3] : r() < 0.6 ? '#ff7fb0' : '#f2941d';
      parts.push(trunk(x, y, z), crown(color, size, r() < 0.4 ? 1.7 : 0.95, x, y + 0.16 + size * 0.8, z));
      if (k % 2)
        parts.push(crown(color, size * 0.7, 0.9, x + size * 0.8, y + 0.14 + size * 0.5, z + size * 0.3));
    }
    group.add(new T.Mesh(mergeGeometries(parts)!, leaves));
    if (i % 3 === 0) {
      const water = new T.Mesh(new T.PlaneGeometry(0.2, 1.7, 1, 1).translate(0, -0.86, 0), fall);
      water.position.set((r() - 0.5) * 0.5, -0.01, 0.98);
      group.add(water);
    }
    group.scale.setScalar(s);
    group.rotation.y = r() * 0.8 - 0.4;
    return { group, x: (i / 24) * SPAN + r() * 5, y: -6.5 + r() * 8 + far * 0.03, z: -far, p: r() * 6 };
  });
  const sheets = paintClouds(renderer, 4);
  const looks = sheets.map(
    (sheet) =>
      new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        // The picture is already mixed with how dense it is.
        blending: T.CustomBlending,
        blendSrc: T.OneFactor,
        blendDst: T.OneMinusSrcAlphaFactor,
        uniforms: { map: { value: sheet.texture } },
        vertexShader:
          'varying vec2 u;varying float f;void main(){u=uv;vec4 v=modelViewMatrix*vec4(position,1.);f=smoothstep(50.,290.,-v.z);gl_Position=projectionMatrix*v;}',
        fragmentShader:
          'uniform sampler2D map;varying vec2 u;varying float f;void main(){vec4 c=texture2D(map,u);gl_FragColor=vec4(mix(c.rgb,vec3(.5,.72,.92)*c.a,f),c.a);}',
      }),
  );
  const card = new T.PlaneGeometry(2, 1.28);
  const clouds = Array.from({ length: 30 }, (_, i) => {
    const made = new T.Mesh(card, looks[i % 4]),
      far = 30 + (i / 30) * 120,
      size = 5 + r() * 5 + far * 0.1;
    made.scale.set(size * (r() < 0.5 ? -1 : 1), size, size);
    made.renderOrder = -far / 100;
    return { made, x: r() * 260, y: -9 + r() * 20 + far * 0.05, z: -far, v: 0.2 + r() * 0.5 };
  });
  for (const look of looks) look.side = T.DoubleSide;
  behind(scene, painted.sky, sea, ...land.map((one) => one.group), ...clouds.map((one) => one.made));
  scene.environmentIntensity = 0.7;
  return {
    bright: true,
    colors: { later: '#1250dc', next: '#ffb300', sounds: '#ff7a1a', missed: '#ff4560' },
    gate: goldGate(),
    pipe: glassHd,
    radius: 0.86,
    sides: 48,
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
    bloom: [0.16, 0.5, 1],
    exposure: 0.84,
    haze: 0.13,
    blur: 0.0115,
    ship: { paint: ['#f79a08', '#c01208', '#2c0204'], light: '#9fe8ff', flame: '#ff9a2a' },
    sun,
    from: [-5, 9, 7],
    spots: [
      ['#fff4dc', 200, 0],
      ['#ffe2ae', 160, 0.25],
      ['#fff0cf', 160, 0.25],
    ],
    ground: sea,
    floor: SEA,
    flare: [0.05, 0.045, 0.03],
    update({ camera, x, time }) {
      painted.sky.position.copy(camera.position);
      sea.position.x = x;
      sea.material.uniforms.time.value = fall.uniforms.time.value = time;
      for (const one of land)
        one.group.position.set(round(one.x, x, SPAN), one.y + Math.sin(time * 0.4 + one.p) * 0.25, one.z);
      for (const one of clouds) one.made.position.set(round(one.x - time * one.v, x, 260), one.y, one.z);
    },
    dispose() {
      painted.dispose();
      for (const sheet of sheets) sheet.dispose();
    },
  };
}

const WORLDS = { space, city, sky: islands };
export const createWorldHd = (name: WorldName, scene: T.Scene, renderer: T.WebGLRenderer): WorldHd =>
  WORLDS[name](scene, renderer);
