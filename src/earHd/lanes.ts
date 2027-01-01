/** Tunnels and gates in full detail: light that is deep inside, and machined rings around it. */
import {
  AdditiveBlending,
  BoxGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NormalBlending,
  OctahedronGeometry,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  type BufferGeometry,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { World } from '../earWorlds';
import { grained, NOISE } from '../rockerHd/surfaces';

type Pipe = World['pipe'];
type Gate = ReturnType<World['gate']>;
const merged = (parts: BufferGeometry[]) =>
  mergeGeometries(parts.map((part) => (part.index ? part.toNonIndexed() : part)))!;

/** A pipe whose shader knows its way along (T) and around (B): `uv.x` runs along, `uv.y` around. */
function pipe(fragment: string, { covers = false, flare = '0.' } = {}): Pipe {
  return (path, radius, sides, count) => {
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: covers ? NormalBlending : AdditiveBlending,
      uniforms: {
        color: { value: new Color() },
        time: { value: 0 },
        strength: { value: 0.3 },
        count: { value: count },
        size: { value: radius },
      },
      vertexShader: `uniform float size;varying vec2 w;varying vec3 P,N;void main(){w=uv;float k=abs(uv.x*2.-1.);
        vec4 p=modelViewMatrix*vec4(position+normal*(${flare})*size,1.);P=p.xyz;N=normalize(normalMatrix*normal);gl_Position=projectionMatrix*p;}`,
      fragmentShader: `uniform vec3 color;uniform float time,strength,count,size;varying vec2 w;varying vec3 P,N;${NOISE}
        void main(){vec3 n=normalize(N),v=normalize(P);
        vec3 x1=dFdx(P),x2=dFdy(P);vec2 u1=dFdx(w),u2=dFdy(w);vec3 c1=cross(n,x1),c2=cross(x2,n);
        vec3 T=normalize(c2*u1.x+c1*u2.x+1e-6),B=normalize(c2*u1.y+c1*u2.y+1e-6);
        float reach=count*.38,l=w.x*reach,a=w.y*6.2831853,e=1.-abs(dot(n,v));
        float ends=smoothstep(0.,.06/max(reach,.2),w.x)*smoothstep(1.,1.-.06/max(reach,.2),w.x);
        ${fragment}}`,
    });
    const around = Math.max(sides, 40);
    return {
      mesh: new Mesh(
        new TubeGeometry(path, Math.round(Math.max(24, Math.min(90, count * 12))), radius, around),
        material,
      ),
      material,
    };
  };
}

/** A whirl of light one looks into: threads at several depths that turn past each other. */
export const wormholeHd = pipe(
  `vec3 sum=vec3(0.);bool front=gl_FrontFacing;float R=size;
  vec3 hot=mix(color,vec3(1.),.42),cool=mix(color,color.zxy,.3);
  float vN=dot(v,n),vB=dot(v,B),vT=dot(v,T);
  float through=front?-2.*R*vN:0.;int steps=front?7:1;
  for(int i=0;i<steps;i++){float s=through*(float(i)+.35)/7.;
    float px=R+vN*s,py=vB*s,r=length(vec2(px,py))/R,at=a+atan(py,px),far=l+vT*s;
    float turn=at+far*1.7/(.5+r)-time*(1.1+.9*(1.-r));
    vec3 q=vec3(cos(turn)*1.25,sin(turn)*1.25,far*2.1-time*1.5+r*1.7);
    float m=fbm3(q*.8),t=noise3(q*1.5+m*1.6);
    float arm=pow(.5+.5*sin(turn*3.+m*5.),2.);
    float thread=pow(max(0.,1.-abs(t-.5)*6.),3.);
    float near=exp(-s/R*.55);
    sum+=(mix(cool,color,arm)*(arm*.3+.03)+hot*thread*(.25+arm)*.62)*near*(front?.5:.42);}
  float spark=smoothstep(.83,.92,noise3(vec3(cos(a)*6.,sin(a)*6.,l*9.-time*7.)));
  sum+=hot*spark*.6+color*pow(e,2.6)*1.5+hot*pow(e,9.)*.7;
  gl_FragColor=vec4(sum*(.25+strength*1.15)*ends,1.);`,
  { flare: 'pow(k,7.)*.3-.05' },
);

/** A tube of glass with a net of light in it, through which arrows run. */
export const neonHd = pipe(
  `float side=a*6./6.2831853;vec2 g=vec2(l*5.2,w.y*18.);g.x+=.5*mod(floor(g.y),2.);vec2 h=abs(fract(g)-.5);
  float net=smoothstep(.43,.5,max(h.x,h.y*.9));float px=fwidth(l*5.2)+.001;net*=clamp(.5/px,0.,1.);
  float arrow=fract(l*.9-time*.9+abs(fract(w.y*6.)-.5)*.5);arrow=smoothstep(0.,.05,arrow)*smoothstep(.3,.12,arrow);
  float rib=pow(abs(cos(side*3.14159)),40.);
  float pulse=.55+.45*sin(l*6.-time*6.);
  vec3 hot=mix(color,vec3(1.),.6);
  vec3 c=color*(pow(e,2.4)*1.1+net*.34*pulse+arrow*.34+.035)+hot*(rib*.75+pow(e,8.)*1.1+net*arrow*.9);
  gl_FragColor=vec4(c*(gl_FrontFacing?1.:.45)*(.3+strength*1.15)*ends,1.);`,
);

/** By day: coloured glass that covers what is behind it, with the light of the sky on it. */
export const glassHd = pipe(
  `vec3 m=gl_FrontFacing?n:-n;vec3 r=reflect(v,m);
  float sky=smoothstep(-.1,.9,r.y),sun=pow(max(0.,dot(r,normalize(vec3(-.35,.75,.55)))),90.);
  float arrow=fract(l*.9-time*.8+abs(fract(w.y*4.)-.5)*.6);arrow=smoothstep(0.,.06,arrow)*smoothstep(.34,.14,arrow);
  float swirl=pow(max(0.,1.-abs(fbm3(vec3(cos(a+l*2.)*1.4,sin(a+l*2.)*1.4,l*2.2-time*1.2))-.48)*8.),2.);
  float rim=pow(e,2.2);
  vec3 c=color*(.5+.35*sky)+vec3(1.)*(arrow*.22+swirl*.16)+vec3(1.,.97,.9)*(sun*5.+rim*sky*.4);
  float q=.46+rim*.54+arrow*.26+swirl*.22+sun;
  gl_FragColor=vec4(c*(.62+strength*.6),clamp(q*(gl_FrontFacing?1.:.5)*(.85+strength*.5),0.,.96)*ends);`,
  { covers: true },
);

/** A ring around the way (x), turned from [radius, along]. */
const ring = (points: [number, number][], sides = 96) =>
  new LatheGeometry(
    points.map(([r, x]) => new Vector2(r, x)),
    sides,
  ).rotateZ(Math.PI / 2);
/** Something at the top of the ring, `many` times around it. */
const around = (many: number, make: () => BufferGeometry, from = 0) =>
  Array.from({ length: many }, (_, i) => make().rotateX(((i + from) / many) * Math.PI * 2));

const HOT = 2.1;
function build(
  still: [BufferGeometry, Material][],
  spin: [BufferGeometry, Material][],
  paint: (color: Color, loud: number) => void,
  speed: number,
): Gate {
  const group = new Group(),
    turning = new Group();
  for (const [into, parts] of [
    [group, still],
    [turning, spin],
  ] as const)
    for (const [geometry, material] of parts) {
      const made = new Mesh(geometry, material);
      made.castShadow = made.receiveShadow = !(material instanceof MeshBasicMaterial);
      into.add(made);
    }
  group.add(turning);
  return {
    group,
    paint(color, loud, time, k) {
      paint(color, loud);
      turning.rotation.x = time * speed * (k % 2 ? -1 : 1);
    },
  };
}
const shining = (light: MeshBasicMaterial) => (color: Color, loud: number) => {
  light.color
    .copy(color)
    .lerp(new Color(1, 1, 1), 0.12)
    .multiplyScalar(0.5 + loud * HOT);
};

/** Space: a station's docking ring of brushed metal, with clamps and lamps that go around it. */
export function stationGate(): World['gate'] {
  const steel = grained(
      new MeshStandardMaterial({ color: '#a7b0c0', metalness: 1, roughness: 0.3 }),
      'brushed',
      0.0012,
    ),
    dark = grained(
      new MeshStandardMaterial({ color: '#2b2f3a', metalness: 0.9, roughness: 0.5 }),
      'tolex',
      0.002,
    );
  const hoop = ring([
    [0.97, -0.11],
    [1.05, -0.11],
    [1.09, -0.07],
    [1.09, -0.035],
    [1.065, -0.025],
    [1.065, 0.025],
    [1.09, 0.035],
    [1.09, 0.07],
    [1.05, 0.11],
    [0.97, 0.11],
    [0.94, 0.08],
    [0.94, 0.03],
    [0.965, 0.02],
    [0.965, -0.02],
    [0.94, -0.03],
    [0.94, -0.08],
    [0.97, -0.11],
  ]);
  const bolts = merged(
    around(24, () => new CylinderGeometry(0.014, 0.014, 0.24, 8).rotateZ(Math.PI / 2).translate(0, 1.02, 0)),
  );
  const lamps = merged([
    new TorusGeometry(0.955, 0.016, 8, 96).rotateY(Math.PI / 2),
    ...around(8, () => new BoxGeometry(0.19, 0.022, 0.11).translate(0, 1.17, 0)),
  ]);
  const clamps = merged(
    around(8, () => new RoundedBoxGeometry(0.26, 0.11, 0.2, 2, 0.02).translate(0, 1.11, 0)),
  );
  const pipes = merged([
    new TorusGeometry(1.13, 0.014, 8, 96).rotateY(Math.PI / 2).translate(0.05, 0, 0),
    new TorusGeometry(1.13, 0.014, 8, 96).rotateY(Math.PI / 2).translate(-0.05, 0, 0),
    ...around(16, () => new BoxGeometry(0.14, 0.04, 0.03).translate(0, 1.11, 0), 0.5),
  ]);
  return () => {
    const light = new MeshBasicMaterial();
    return build(
      [
        [hoop, steel],
        [bolts, steel],
      ],
      [
        [clamps, dark],
        [pipes, steel],
        [lamps, light],
      ],
      shining(light),
      0.25,
    );
  };
}

/** The city: a frame with six corners and tubes of neon in front and behind. */
export function neonGate(): World['gate'] {
  const frame = grained(
    new MeshPhysicalMaterial({ color: '#241f36', metalness: 0.85, roughness: 0.32, clearcoat: 0.6 }),
    'brushed',
    0.001,
  );
  const steel = new MeshStandardMaterial({ color: '#c9cede', metalness: 1, roughness: 0.22 });
  const side = 1.16;
  const body = merged([
    ...around(6, () => new RoundedBoxGeometry(0.17, 0.1, side * 1.06, 3, 0.03).translate(0, 1.02, 0)),
    ...around(6, () => new RoundedBoxGeometry(0.24, 0.17, 0.15, 3, 0.03).translate(0, 1.17, 0), 0.5),
  ]);
  const holders = merged([
    ...around(
      12,
      () => new CylinderGeometry(0.012, 0.012, 0.3, 8).rotateZ(Math.PI / 2).translate(0, 1.06, 0),
      0.5,
    ),
    ...around(6, () => new SphereGeometry(0.035, 12, 10).translate(0.12, 1.17, 0), 0.5),
  ]);
  const tubes = merged([
    ...[-0.12, 0.12].flatMap((x) =>
      around(6, () =>
        new CapsuleGeometry(0.02, side * 0.9, 6, 10).rotateX(Math.PI / 2).translate(x, 1.03, 0),
      ),
    ),
    ...around(6, () =>
      new CapsuleGeometry(0.012, side * 0.84, 6, 8).rotateX(Math.PI / 2).translate(0, 0.94, 0),
    ),
  ]);
  return () => {
    const light = new MeshBasicMaterial();
    return build(
      [
        [body, frame],
        [holders, steel],
        [tubes, light],
      ],
      [],
      shining(light),
      0,
    );
  };
}

/** The islands: gold around enamel in the colour of the string, with cut stones on the first one. */
export function goldGate(): World['gate'] {
  const gold = new MeshPhysicalMaterial({
    color: '#ffc14a',
    metalness: 1,
    roughness: 0.2,
    clearcoat: 0.5,
  });
  const body = merged([
    new TorusGeometry(1.0, 0.075, 20, 96).rotateY(Math.PI / 2).translate(-0.07, 0, 0),
    new TorusGeometry(1.0, 0.075, 20, 96).rotateY(Math.PI / 2).translate(0.07, 0, 0),
    ...around(36, () => new SphereGeometry(0.024, 10, 8).translate(0.13, 1.03, 0)),
    ...around(36, () => new SphereGeometry(0.024, 10, 8).translate(-0.13, 1.03, 0)),
  ]);
  const band = ring([
    [0.93, -0.05],
    [1.1, -0.045],
    [1.125, 0],
    [1.1, 0.045],
    [0.93, 0.05],
  ]);
  const stones = merged(
    around(8, () => new OctahedronGeometry(0.12, 0).scale(0.8, 1.25, 0.8).translate(0, 1.27, 0)),
  );
  return (first) => {
    const enamel = new MeshPhysicalMaterial({ roughness: 0.12, clearcoat: 1, metalness: 0.1 });
    return build(
      [
        [body, gold],
        [band, enamel],
      ],
      first ? [[stones, enamel]] : [],
      (color, loud) => {
        enamel.color.copy(color);
        enamel.emissive.copy(color);
        enamel.emissiveIntensity = 0.1 + loud * 0.4;
      },
      0.6,
    );
  };
}
