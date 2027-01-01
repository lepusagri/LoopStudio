/** The festival at night behind the way: stage, crowd, big wheel, fireworks, all mirrored in the wet ground. */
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
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Points,
  Quaternion,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  UniformsLib,
  UniformsUtils,
  Vector3,
  type PerspectiveCamera,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { chance } from '../rockerActor';
import { NOISE } from './surfaces';

export const GROUND = -7.5;
const FAR = -86;
const SPAN = 170;
const COLORS = ['#ff2fa0', '#25b8ff', '#7d4dff', '#ffa63a'];
const LIN = 'vec3 lin(vec3 c){return pow(max(c,vec3(0.)),vec3(2.2));}';

/** What metal and lacquer mirror: a wall of screens behind, lamps above, darkness around. */
export function surroundings() {
  const scene = new Scene();
  const box = (color: string, power: number, size: number[], at: number[]) => {
    const made = new Mesh(new BoxGeometry(size[0], size[1], size[2]), new MeshBasicMaterial({ color }));
    made.material.color.multiplyScalar(power);
    made.position.set(at[0], at[1], at[2]);
    made.lookAt(0, 0, 0);
    scene.add(made);
  };
  scene.add(
    new Mesh(
      new SphereGeometry(60, 24, 16),
      new ShaderMaterial({
        side: BackSide,
        vertexShader:
          'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: `varying vec3 d;void main(){vec3 n=normalize(d);vec3 c=mix(vec3(.16,.035,.2),vec3(.012,.016,.06),smoothstep(-.1,.6,n.y));
          c=mix(c,vec3(.03,.012,.05),smoothstep(0.,-.4,n.y));gl_FragColor=vec4(c,1.);}`,
      }),
    ),
  );
  for (let i = 0; i < 9; i++) box(COLORS[i % 3], 7, [3.4, 5 + chance(i) * 7, 0.2], [-20 + i * 5, 3, -26]);
  box('#ffe6cc', 16, [7, 3, 0.2], [-12, 15, 17]);
  box('#fff2e4', 12, [4, 4, 0.2], [13, 18, 12]);
  box('#9fc4ff', 7, [1.2, 12, 0.2], [24, 6, 8]);
  box('#ff8fd0', 6, [1.2, 12, 0.2], [-25, 6, 4]);
  for (let i = 0; i < 12; i++)
    box(COLORS[i % 4], 22, [0.9, 0.9, 0.2], [-22 + i * 4, 21 + chance(i) * 4, -14]);
  return scene;
}

const surface = (uniforms: Record<string, { value: unknown }>, fragment: string, more: object = {}) =>
  new ShaderMaterial({
    fog: true,
    uniforms: UniformsUtils.merge([UniformsLib.fog, uniforms]),
    vertexShader: `varying vec3 w;varying vec2 u;
      #include <fog_pars_vertex>
      void main(){u=uv;w=(modelMatrix*vec4(position,1.)).xyz;vec4 mvPosition=viewMatrix*vec4(w,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `varying vec3 w;varying vec2 u;${NOISE}${LIN}
      #include <fog_pars_fragment>
      ${Object.entries(uniforms)
        .map(([name, { value }]) => `uniform ${typeof value === 'number' ? 'float' : 'sampler2D'} ${name};`)
        .join('')}
      void main(){${fragment}
      #include <fog_fragment>
      }`,
    ...more,
  });

/** A shaft of light in the haze. */
function makeShaft(color: string, long: number, wide: number) {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: { color: { value: new Color(color) }, power: { value: 1 }, time: { value: 0 } },
    vertexShader: `varying float v,e;varying vec3 w;void main(){v=uv.y;vec4 p=modelViewMatrix*vec4(position,1.);w=(modelMatrix*vec4(position,1.)).xyz;
      e=abs(dot(normalize(normalMatrix*normal),normalize(-p.xyz)));gl_Position=projectionMatrix*p;}`,
    fragmentShader: `uniform vec3 color;uniform float power,time;varying float v,e;varying vec3 w;${NOISE}
      void main(){float haze=.35+1.3*noise3(w*vec3(.16,.22,.16)+vec3(time*.35,-time*.1,0.))*noise3(w*.5+vec3(-time*.3,0.,time*.2));
      gl_FragColor=vec4(color*power*haze*(.25+pow(v,7.)*5.),pow(v,1.5)*pow(e,1.7)*.75);}`,
  });
  return {
    beam: new Mesh(new CylinderGeometry(0.1, wide, long, 32, 1, true).translate(0, -long / 2, 0), material),
    material,
  };
}

export type Festival = ReturnType<typeof makeFestival>;
export function makeFestival(live: Texture) {
  const group = new Group();
  const beating: { uniforms: Record<string, { value: unknown }> }[] = [];

  // ---- Sky, clouds lit from below, mountains
  const air = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { time: { value: 0 }, beat: { value: 0 }, flash: { value: new Color(0, 0, 0) } },
    vertexShader:
      'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec3 d;uniform float time,beat;uniform vec3 flash;${NOISE}${LIN}
      float star(vec3 d,float n,float rare){vec3 c=floor(d*n),f=fract(d*n)-.5;return step(rare,hash1(c))*smoothstep(.4,.0,length(f));}
      void main(){vec3 n=normalize(d);float h=n.y;
      vec3 c=mix(vec3(.26,.07,.3),vec3(.07,.05,.2),smoothstep(-.02,.16,h));c=mix(c,vec3(.012,.018,.07),smoothstep(.1,.5,h));
      vec2 p=n.xz/max(h+.12,.05);
      float a=fbm3(vec3(p*.75+time*.008,2.)),b=fbm3(vec3(p*2.1-time*.012,a*2.2));
      float cloud=smoothstep(.42,.74,a*.6+b*.5)*smoothstep(-.02,.1,h);
      float centre=exp(-n.x*n.x*2.56)*step(n.z,0.);
      c=lin(c);c+=vec3(.8,.9,1.1)*(star(n,210.,.996)+star(n,90.,.9985)*1.6)*smoothstep(.03,.2,h)*(1.-cloud);
      vec3 lit=mix(vec3(.02,.015,.05),mix(vec3(.34,.04,.3),vec3(.05,.16,.42),smoothstep(.35,.65,noise3(vec3(p*.6,time*.05)))),centre*exp(-h*2.6)*(.55+beat*.35));
      c=mix(c,lit*(.35+b*1.2),cloud*.85);c+=flash*(.12+cloud*.7*b)*exp(-h*1.2);
      // The moon.
      float m=dot(n,normalize(vec3(-.42,.36,-.84)));c+=vec3(.75,.85,1.)*(smoothstep(.99925,.9994,m)*1.6+pow(max(m,0.),500.)*.18)*(1.-cloud*.75);
      float ridge=.05+.05*fbm3(vec3(n.x*5.,1.,n.z*5.))+.018*noise3(vec3(n.x*40.,3.,n.z*40.));
      c=mix(c,vec3(.012,.008,.03)+flash*.02,smoothstep(ridge,ridge-.006,h));
      gl_FragColor=vec4(c,1.);}`,
  });
  beating.push(air);
  const sky = new Mesh(new SphereGeometry(300, 48, 30), air);
  sky.renderOrder = -10;
  sky.frustumCulled = false;

  // ---- The ground after the rain
  const mud = new ShaderMaterial({
    uniforms: {
      mirror: { value: null as Texture | null },
      screen: { value: [1, 1] },
      time: { value: 0 },
      beat: { value: 0 },
      fogColor: { value: new Color('#1d0c33') },
    },
    vertexShader:
      'varying vec3 w;void main(){w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}',
    fragmentShader: `uniform sampler2D mirror;uniform vec2 screen;uniform float time,beat;uniform vec3 fogColor;varying vec3 w;${NOISE}
      void main(){vec3 view=w-cameraPosition;float far=length(view);view/=far;
      float n=fbm3(vec3(w.xz*.33,1.)),fine=noise3(vec3(w.xz*2.3,5.));
      float pool=smoothstep(.4,.53,n+fine*.05);
      vec2 rip=vec2(noise3(vec3(w.xz*1.1,time*.7))-.5,noise3(vec3(w.xz*1.1+40.,time*.7))-.5)*.006;
      vec2 rough=(vec2(noise3(vec3(w.xz*7.,1.)),noise3(vec3(w.xz*7.,9.)))-.5)*mix(.05,.0,pool);
      vec2 at=gl_FragCoord.xy/screen;at.x=1.-at.x;vec2 off=rip+rough;vec3 c=vec3(0.);
      // A rough mirror draws lights out towards us.
      float drag=mix(.085,.018,pool);
      for(int i=0;i<7;i++){float k=float(i)/6.-.5;c+=texture2D(mirror,clamp(at+off+vec2(0.,k*drag),.001,.999)).rgb*(1.-abs(k));}c/=5.;
      float f=.03+.97*pow(1.-clamp(-view.y,0.,1.),5.);
      vec3 earth=mix(vec3(.012,.009,.02),vec3(.03,.02,.04),fine)*(.6+n);
      float s=exp(-(w.z+52.)*(w.z+52.)/676.);earth+=vec3(.1,.018,.11)*s*(.4+beat*.5)*n;
      c=earth*(1.-pool*.7)+c*mix(f*.55,min(1.,f*1.25+.14),pool);
      c=mix(c,fogColor,smoothstep(60.,170.,far)*.8);
      gl_FragColor=vec4(c,1.);}`,
  });
  beating.push(mud);
  const ground = new Mesh(new PlaneGeometry(460, 240).rotateX(-Math.PI / 2), mud);
  ground.position.set(0, GROUND, -100);

  // ---- The crowd
  const limb = (bend: number, side: number) =>
    new CapsuleGeometry(0.08, 0.72, 3, 7)
      .rotateZ(-bend * side)
      .translate(side * (0.3 + bend * 0.42), 1.72, 0);
  const person = mergeGeometries(
    [
      new CapsuleGeometry(0.27, 0.5, 4, 10).scale(1.1, 1, 0.75).translate(0, 1.08, 0),
      new CapsuleGeometry(0.2, 0.7, 3, 8).scale(1.1, 1, 0.8).translate(0, 0.45, 0),
      new SphereGeometry(0.19, 12, 9).scale(0.95, 1.12, 1).translate(0, 1.72, 0),
      limb(0.3, 1),
      limb(0.42, -1),
      new SphereGeometry(0.085, 7, 6).translate(0.55, 2.13, 0),
      new SphereGeometry(0.085, 7, 6).translate(-0.64, 2.08, 0),
      new BoxGeometry(0.15, 0.25, 0.04).translate(0.57, 2.3, 0),
      new CylinderGeometry(0.1, 0.1, 0.07, 8).rotateZ(0.42).translate(-0.58, 1.95, 0),
    ].map((part, i) => {
      const flat = part.index ? part.toNonIndexed() : part,
        kind = new Float32Array(flat.getAttribute('position').count).fill(i === 7 ? 1 : i === 8 ? 2 : 0);
      flat.setAttribute('kind', new BufferAttribute(kind, 1));
      return flat;
    }),
  )!;
  const CROWD = 3000;
  const fans = new Float32Array(CROWD * 4);
  for (let i = 0; i < CROWD; i++) {
    const back = chance(i * 1.3) ** 0.8;
    fans.set([chance(i * 2.9 + 1) * SPAN, -17 - back * 47, chance(i * 7 + 5), chance(i * 3.3 + 8)], i * 4);
  }
  person.setAttribute('fan', new InstancedBufferAttribute(fans, 4));
  const crowd = new ShaderMaterial({
    fog: true,
    uniforms: UniformsUtils.merge([
      UniformsLib.fog,
      { time: { value: 0 }, x: { value: 0 }, beat: { value: 0 }, flash: { value: new Color(0, 0, 0) } },
    ]),
    vertexShader: `attribute vec4 fan;attribute float kind;uniform float time,x,beat;uniform vec3 flash;varying vec3 c;
      #include <fog_pars_vertex>
      void main(){float begin=x-${SPAN / 2}.;float a=fan.z*6.28;vec3 p=position*(.88+fan.w*.28);
      // Not everyone holds up both arms.
      float up=smoothstep(1.35,2.,position.y)*step(.24,abs(position.x));p.y-=up*step(fract(fan.w*17.),.45)*step(position.x,0.)*.75;
      float turn=(fan.w-.5)*1.1;p.xz=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*p.xz;
      float hop=abs(sin(time*5.2+fan.z*1.6))*(.1+fan.w*.3);p.x+=sin(time*2.6+a)*.09*p.y;p.z+=sin(time*5.2+a)*.04*p.y;
      vec3 w=p+vec3(begin+mod(fan.x-begin,${SPAN}.),${GROUND.toFixed(1)}+hop,fan.y);
      vec3 n=normalize(normal);n.xz=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*n.xz;
      float swirl=sin(w.x*.08+time*.9)*.5+.5;
      vec3 tint=mix(vec3(1.,.07,.42),vec3(.06,.35,1.),swirl);
      float edge=pow(clamp(1.-n.z,0.,1.),2.2)*(.35+.65*smoothstep(-.3,.8,n.y));
      c=vec3(.006,.005,.014)+(tint*(.34+beat*.45)+flash*.5)*edge*smoothstep(.3,1.6,position.y)*(1.-fan.w*.35);
      if(kind>.5&&kind<1.5)c=vec3(.9,1.05,1.35)*step(.9,fract(fan.z*13.))*.6;
      // Bands of light on the wrists: waves run through the crowd with the music.
      if(kind>1.5){float wave=pow(.5+.5*sin(length(vec2(w.x-x-6.,w.z+80.))*.24-time*4.),6.);c=mix(vec3(1.,.05,.5),vec3(.05,.55,1.),step(.5,fract(w.x*.021+time*.06)))*(.12+wave*2.4+beat*.8);}
      vec4 mvPosition=viewMatrix*vec4(w,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `varying vec3 c;
      #include <fog_pars_fragment>
      void main(){gl_FragColor=vec4(c,1.);
      #include <fog_fragment>
      }`,
  });
  beating.push(crowd);
  const people = new InstancedMesh(person, crowd, CROWD);
  people.frustumCulled = false;
  for (let i = 0; i < CROWD; i++) people.setMatrixAt(i, new Matrix4());

  // ---- The stage
  const show = new Group();
  show.position.set(0, GROUND + 3.4, FAR);
  const pixels = `vec2 g=vec2(u.x*WIDE,u.y*HIGH)*PER;vec2 c=floor(g),f=fract(g)-.5;float led=smoothstep(.5,.28,max(abs(f.x),abs(f.y)));vec2 q=(c+.5)/PER/vec2(WIDE,HIGH);`;
  const wall = new Mesh(
    new PlaneGeometry(44, 17),
    surface(
      { time: { value: 0 }, beat: { value: 0 }, flow: { value: 0 } },
      `${pixels.replaceAll('WIDE', '44.').replaceAll('HIGH', '17.').replaceAll('PER', '2.6')}
      vec2 p=(q-vec2(.5,.52))*vec2(2.59,1.);float r=length(p),a=atan(p.y,p.x);
      // A tunnel of light with a skull-like sun of bars around it.
      float tunnel=pow(.5+.5*sin(log(r+.02)*9.-flow*2.4+sin(a*3.+time*.4)*.7),5.);
      float spikes=noise3(vec3(cos(a)*3.5,sin(a)*3.5,time*1.7))*(.55+beat*.65);
      float bars=step(r,.17+.34*spikes)*step(.16,r)*step(.25,fract(a*14.))*step(.2,fract(r*26.));
      vec3 col=mix(vec3(.01,.05,.3),vec3(.5,.0,.32),q.x+.3*sin(time*.3))*tunnel*.8;
      col=mix(col,mix(vec3(.02,.5,1.),vec3(1.,.04,.4),smoothstep(.15,.5,r)),bars);
      float core=smoothstep(.15,.13,r);col=mix(col,vec3(1.,.5,.1)*(.4+.6*smoothstep(-.14,.14,p.y))*step(.3,fract(p.y*34.-time*.6)+step(0.,p.y)),core);
      col*=1.5+beat*1.1;gl_FragColor=vec4(col*led*1.15+.002,1.);`,
      { fog: false },
    ),
  );
  wall.position.set(0, 9.2, 0);
  const side = surface(
    { live: { value: live }, time: { value: 0 }, beat: { value: 0 } },
    `${pixels.replaceAll('WIDE', '12.').replaceAll('HIGH', '18.').replaceAll('PER', '5.')}
    float grey=dot(texture2D(live,q).rgb,vec3(.35,.5,.15));vec3 col=mix(vec3(.02,.01,.09),mix(vec3(.32,.05,.5),vec3(.25,.75,1.1),smoothstep(.25,.9,grey)),smoothstep(0.,.3,grey))*(.9+beat*.5);gl_FragColor=vec4(col*led*1.3,1.);`,
    { fog: false },
  );
  (side.uniforms.live as { value: unknown }).value = live;
  for (const x of [-31.5, 31.5]) {
    const screen = new Mesh(new PlaneGeometry(12, 18), side);
    screen.position.set(x, 9, 2.4);
    screen.rotation.y = x > 0 ? -0.16 : 0.16;
    show.add(screen);
  }
  const black = new MeshStandardMaterial({ color: '#15121c', roughness: 0.55, metalness: 0.4 });
  const steel = new MeshStandardMaterial({ color: '#6c7190', roughness: 0.4, metalness: 0.8 });
  const bars: BufferGeometry[] = [];
  const UP = new Vector3(0, 1, 0);
  const rod = (a: number[], b: number[], r: number) => {
    const from = new Vector3(...a),
      way = new Vector3(...b).sub(from);
    const one = new CylinderGeometry(r, r, way.length(), 6, 1, true);
    one.applyQuaternion(new Quaternion().setFromUnitVectors(UP, way.clone().normalize()));
    from.addScaledVector(way, 0.5);
    bars.push(one.translate(from.x, from.y, from.z));
  };
  const truss = (a: number[], b: number[], s: number) => {
    const way = new Vector3(...b).sub(new Vector3(...a)),
      long = way.length(),
      upright = Math.abs(way.y) > long * 0.7;
    const at = (t: number, i: number, k: number) => [
      a[0] + way.x * t + (upright ? i * s : 0),
      a[1] + way.y * t + (upright ? 0 : i * s),
      a[2] + way.z * t + k * s,
    ];
    for (const i of [-1, 1]) for (const k of [-1, 1]) rod(at(0, i, k), at(1, i, k), 0.09);
    const many = Math.round(long / (s * 2));
    for (let n = 0; n < many; n++)
      for (const k of [-1, 1])
        rod(at(n / many, n % 2 ? 1 : -1, k), at((n + 1) / many, n % 2 ? -1 : 1, k), 0.05);
  };
  for (const x of [-24.5, 24.5, -38.5, 38.5]) truss([x, -3.4, 3], [x, 21, 3], 0.55);
  truss([-39, 20.5, 3], [39, 20.5, 3], 0.7);
  truss([-25, 18.8, 8], [25, 18.8, 8], 0.5);
  for (const x of [-20, 0, 20]) truss([x, 20.4, 3], [x, 18.8, 8], 0.4);
  const boxes: BufferGeometry[] = [
    new BoxGeometry(54, 3.4, 12).translate(0, -1.7, 3),
    new BoxGeometry(12.8, 18.8, 0.6).translate(-31.5, 9, 1.6),
    new BoxGeometry(12.8, 18.8, 0.6).translate(31.5, 9, 1.6),
  ];
  // Rows of loudspeakers hang in a bow.
  for (const x of [-26.5, 26.5])
    for (let i = 0; i < 11; i++) {
      const bow = (i / 10) ** 2;
      boxes.push(
        new BoxGeometry(2.7, 1.02, 1.5)
          .rotateX(0.1 + bow * 0.5)
          .translate(x, 18.6 - i * 1.07, 7.5 - bow * 1.4),
      );
    }
  for (let i = 0; i < 14; i++) boxes.push(new BoxGeometry(1.7, 1.6, 1.4).translate(-24 + i * 3.7, -2.5, 10));
  // The band: drums on a riser, amplifiers, people with guitars.
  boxes.push(new BoxGeometry(8, 1.4, 4).translate(0, 0.7, 2.4));
  for (const x of [-12, -9.6, 9.6, 12])
    for (const y of [0.9, 2.6]) boxes.push(new BoxGeometry(2.2, 1.6, 1).translate(x, y, 1.4));
  const band: BufferGeometry[] = [];
  for (const [x, y, z] of [
    [-7.5, 0, 6.4],
    [1.5, 0, 7.4],
    [8.4, 0, 6.2],
    [0, 1.9, 2.3],
  ]) {
    band.push(new CapsuleGeometry(0.36, 0.9, 4, 10).translate(x, y + 1.9, z));
    band.push(new SphereGeometry(0.28, 12, 9).translate(x, y + 3, z));
    for (const s of [-1, 1])
      band.push(new CapsuleGeometry(0.16, 1, 3, 8).rotateZ(s * 0.13).translate(x + s * 0.25, y + 0.7, z));
    band.push(new BoxGeometry(2, 0.13, 0.1).rotateZ(0.35).translate(x + 0.5, y + 1.8, z + 0.42));
  }
  for (const [x, y, r] of [
    [0, 2.1, 0.75],
    [-1.3, 2.7, 0.45],
    [1.3, 2.7, 0.45],
    [-2.1, 2.1, 0.5],
    [2.1, 2.1, 0.5],
  ])
    band.push(new CylinderGeometry(r, r, 0.7, 16).rotateX(x ? 0.4 : Math.PI / 2).translate(x, y, 3.2));
  show.add(
    wall,
    new Mesh(mergeGeometries(boxes)!, black),
    new Mesh(mergeGeometries(bars)!, steel),
    new Mesh(mergeGeometries(band)!, new MeshStandardMaterial({ color: '#0c0a12', roughness: 0.6 })),
  );
  const shafts = Array.from({ length: 22 }, (_, i) => {
    const front = i < 12,
      made = makeShaft(COLORS[(i * 3) % 4], front ? 40 : 54, front ? 2.6 : 2.2);
    made.beam.position.set(
      front ? -22 + i * 4 : i - 12 < 5 ? -38 + (i - 12) * 3.2 : 25.5 + (i - 17) * 3.2,
      front ? 18.2 : 20,
      front ? 8.4 : 3.6,
    );
    show.add(made.beam);
    return { ...made, front, i };
  });
  // Lenses of the moving lights and a line of lamps along the edge of the stage.
  const lenses = new InstancedMesh(
    new SphereGeometry(0.34, 10, 8),
    new MeshBasicMaterial({ fog: false }),
    22 + 34,
  );
  lenses.frustumCulled = false;
  const tint = new Color();
  shafts.forEach(({ beam, i }) => {
    lenses.setMatrixAt(i, new Matrix4().setPosition(beam.position));
    lenses.setColorAt(
      i,
      tint
        .set(COLORS[(i * 3) % 4])
        .lerp(new Color('#fff'), 0.35)
        .multiplyScalar(6),
    );
  });
  for (let i = 0; i < 34; i++) {
    lenses.setMatrixAt(22 + i, new Matrix4().makeScale(0.5, 0.5, 0.5).setPosition(-26 + i * 1.58, 0.05, 9.1));
    lenses.setColorAt(22 + i, tint.set(i % 2 ? '#ffa63a' : '#ff5a2a').multiplyScalar(3));
  }
  show.add(lenses);

  // Jets of fire in front of the stage.
  const fire = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: { time: { value: 0 }, power: { value: 0 } },
    vertexShader:
      'varying vec2 u;varying float s;void main(){u=uv;s=position.x;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec2 u;varying float s;uniform float time,power;${NOISE}
      void main(){float seed=floor(s/9.);vec2 p=vec2(u.x-.5,u.y/max(power,.02));
      float n=fbm3(vec3(p.x*5.+seed*7.,p.y*2.6-time*3.4,time*.9)),m=fbm3(vec3(p.x*13.,p.y*6.-time*6.,seed));
      float wide=.07+.3*p.y*(1.1-p.y);float b=smoothstep(wide,wide*.2,abs(p.x+(n-.5)*.35*p.y))*smoothstep(1.,.35,p.y+(m-.5)*.6);
      vec3 c=mix(vec3(1.,.09,.01),vec3(1.,.62,.16),smoothstep(.15,.85,b*(1.2-p.y*.6)));gl_FragColor=vec4(c*b*7.*step(.02,power),b);}`,
  });
  const flames = new Mesh(
    mergeGeometries(
      [-22, -13.2, -4.4, 4.4, 13.2, 22].map((x) => new PlaneGeometry(7.5, 15).translate(x, 7.4, 11)),
    )!,
    fire,
  );
  show.add(flames);

  // ---- Big wheel, garlands of lamps, tents
  const wheel = new Group(),
    turning = new Group();
  const spokes: BufferGeometry[] = [],
    lamps: BufferGeometry[] = [];
  for (const z of [-0.8, 0.8]) {
    spokes.push(
      new TorusGeometry(12, 0.16, 6, 72).translate(0, 0, z),
      new TorusGeometry(9, 0.1, 6, 60).translate(0, 0, z),
    );
    for (let i = 0; i < 24; i++)
      spokes.push(
        new BoxGeometry(12, 0.1, 0.1)
          .translate(6, 0, 0)
          .rotateZ((i / 24) * Math.PI * 2)
          .translate(0, 0, z),
      );
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    for (let k = 0; k < 9; k++)
      lamps.push(new SphereGeometry(0.15, 6, 5).translate((k + 1) * 1.33, 0, 1).rotateZ(a));
    lamps.push(new SphereGeometry(0.2, 6, 5).translate(Math.cos(a + 0.13) * 12, Math.sin(a + 0.13) * 12, 1));
  }
  const rays = mergeGeometries(lamps)!;
  const glow = new ShaderMaterial({
    uniforms: { time: { value: 0 }, beat: { value: 0 } },
    vertexShader:
      'varying vec2 p;void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec2 p;uniform float time,beat;void main(){float r=length(p),a=atan(p.y,p.x);
      float wave=pow(.5+.5*sin(r*.7-time*3.+a*3.),3.);vec3 c=mix(vec3(1.,.3,.05),vec3(.1,.5,1.),.5+.5*sin(a*2.+time*.5));
      gl_FragColor=vec4(c*(.25+wave*2.6+beat*.6),1.);}`,
  });
  beating.push(glow);
  turning.add(new Mesh(mergeGeometries(spokes)!, steel), new Mesh(rays, glow));
  wheel.add(turning);
  for (const s of [-1, 1]) {
    const leg = new Mesh(new CylinderGeometry(0.25, 0.4, 21, 8), steel);
    leg.position.set(s * 4.4, -9, 0);
    leg.rotation.z = s * 0.42;
    wheel.add(leg);
  }
  const CHAINS = 7,
    EACH = 26;
  const garlands = new InstancedMesh(
    new SphereGeometry(0.11, 8, 6),
    new MeshBasicMaterial({ fog: false }),
    CHAINS * EACH,
  );
  garlands.frustumCulled = false;
  (garlands.material as MeshBasicMaterial).color.set('#ffb765').multiplyScalar(0.9);

  // ---- Fireworks
  const SHELLS = 7,
    STARS = 260,
    start = new Float32Array(SHELLS * STARS * 3),
    seed = new Float32Array(SHELLS * STARS * 2);
  for (let i = 0; i < SHELLS * STARS; i++) {
    const y = 1 - 2 * chance(i * 1.7 + 3),
      a = chance(i * 2.3 + 1) * 6.283,
      r = Math.sqrt(1 - y * y),
      v = 0.75 + chance(i * 5.1) * 0.25;
    start.set([Math.cos(a) * r * v, y * v, Math.sin(a) * r * v], i * 3);
    seed.set([Math.floor(i / STARS), chance(i * 9.7)], i * 2);
  }
  const shells = new BufferGeometry();
  shells.setAttribute('position', new BufferAttribute(start, 3));
  shells.setAttribute('seed', new BufferAttribute(seed, 2));
  const burst = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { since: { value: 99 }, size: { value: 1 } },
    vertexShader: `attribute vec2 seed;uniform float since,size;varying vec3 c;varying float a;
      float h(float n){return fract(sin(n*91.7)*437.5);}
      void main(){float s=seed.x,t=since-s*.42-h(s)*.3;vec3 at=vec3((h(s+3.)-.5)*74.,9.+h(s+7.)*13.,-h(s+2.)*20.);
      float k=max(t,0.);vec3 p=at+position*(9.+h(s+1.)*4.)*(1.-exp(-k*1.9))-vec3(0.,k*k*.9,0.);
      a=step(0.,t)*smoothstep(2.6,.7,k)*(.55+.45*step(.35,fract(seed.y*9.+k*6.)));
      c=mix(vec3(1.,.55,.2),h(s+5.)>.5?vec3(1.,.12,.5):vec3(.2,.6,1.),smoothstep(.0,.5,k))*6.;c+=exp(-k*9.)*9.;
      vec4 v=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*v;gl_PointSize=size*.34/-v.z;}`,
    fragmentShader:
      'varying vec3 c;varying float a;void main(){float r=length(gl_PointCoord-.5);gl_FragColor=vec4(c,a*smoothstep(.5,.05,r));}',
  });
  const fireworks = new Points(shells, burst);
  fireworks.frustumCulled = false;

  group.add(sky, ground, people, show, wheel, garlands, fireworks);
  let heat = 0,
    flow = 0,
    lit = -99,
    chained = NaN;
  const flash = new Color();
  return {
    group,
    ground,
    fog: new Fog('#1d0c33', 34, 190),
    /** Fire for `strong` of 0 to 1. */
    jet(strong: number) {
      heat = Math.max(heat, strong);
    },
    /** From 0 to 1: how many come. */
    gather(part: number) {
      people.count = Math.round(CROWD * part);
    },
    salute(time: number) {
      lit = time;
    },
    /** `high`: how many pixels a unit takes at the distance of one unit. */
    update(time: number, passed: number, camera: PerspectiveCamera, beat: number, high: number) {
      const { x } = camera.position;
      flow += passed * (0.8 + beat * 2.4);
      for (const { uniforms } of beating) {
        uniforms.time.value = time;
        uniforms.beat.value = beat;
      }
      for (const one of [wall.material, side]) {
        one.uniforms.time.value = time;
        one.uniforms.beat.value = beat;
      }
      wall.material.uniforms.flow.value = flow;
      crowd.uniforms.x.value = x;
      sky.position.copy(camera.position);
      ground.position.x = x;
      show.position.x = x * 0.92 + 4;
      shafts.forEach(({ beam, material, front, i }) => {
        const t = time * 0.55 + i * (front ? 0.52 : 0.35);
        if (front) beam.rotation.set(0.5 + Math.sin(t * 1.3) * 0.3, 0, Math.sin(t) * 0.6);
        // From the corners up into the sky.
        else
          beam.rotation.set(
            Math.PI * 0.86 + Math.sin(t) * 0.1,
            0,
            (i < 17 ? 1 : -1) * (0.25 + Math.sin(t * 0.8) * 0.32),
          );
        material.uniforms.power.value =
          (front ? 0.9 : 0.6) * (0.7 + 0.3 * Math.sin(time * 2 + i * 2) + beat * 0.8);
        material.uniforms.time.value = time;
      });
      heat = Math.max(0, heat - passed * 0.9);
      fire.uniforms.time.value = time;
      fire.uniforms.power.value = Math.min(1, heat * 1.5) * (heat > 0 ? 1 : 0);
      flames.visible = heat > 0;
      const since = time - lit;
      fireworks.visible = since < 7;
      burst.uniforms.since.value = since;
      burst.uniforms.size.value = high;
      fireworks.position.set(x + 4, 0, -112);
      flash.setRGB(0, 0, 0);
      if (since < 5) {
        const pulse = Math.max(0, 1 - ((since * 2.1) % 1) * 1.3) * Math.max(0, 1 - since / 4.4);
        flash.setRGB(1.1, 0.45, 0.6).multiplyScalar(pulse);
      }
      flash.r += heat * 1.2;
      flash.g += heat * 0.4;
      flash.b += heat * 0.08;
      (air.uniforms.flash.value as Color).copy(flash).multiplyScalar(0.4);
      (crowd.uniforms.flash.value as Color).copy(flash);
      wheel.position.set(x * 0.95 + 56, GROUND + 19, -122);
      turning.rotation.z = time * 0.08;
      // The garlands come round again with the way.
      const from = Math.floor((x - 66) / 20);
      if (from !== chained) {
        chained = from;
        const place = new Matrix4();
        for (let n = 0; n < CHAINS; n++)
          for (let i = 0; i < EACH; i++) {
            const t = i / EACH,
              own = from + n;
            place.setPosition(
              (own + t) * 20,
              -0.6 - Math.sin(t * Math.PI) * 1.9 + chance(own) * 0.7,
              -39 - chance(own + 4) * 6,
            );
            garlands.setMatrixAt(n * EACH + i, place);
          }
        garlands.instanceMatrix.needsUpdate = true;
      }
    },
  };
}
