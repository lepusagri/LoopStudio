/** Sparks that fly on the graphics card; here is only written where and when one begins. */
import {
  AdditiveBlending,
  Color,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  type Blending,
  type Object3D,
} from 'three';

const MOST = 6000;
export type Spark = {
  vx?: number;
  vy?: number;
  vz?: number;
  fall?: number;
  /** Seconds. */
  life?: number;
  size?: number;
  /** How much the air holds it back. */
  drag?: number;
  /** Begins so many seconds later. */
  late?: number;
};

/** Squares that are drawn many times over, each with numbers of its own. */
export function swarm() {
  const quad = new PlaneGeometry(1, 1),
    made = new InstancedBufferGeometry();
  made.index = quad.index;
  made.setAttribute('position', quad.getAttribute('position'));
  return {
    geometry: made,
    field(name: string, size: number, count: number) {
      const field = new InstancedBufferAttribute(new Float32Array(count * size), size);
      made.setAttribute(name, field);
      return field;
    },
  };
}

/** `clock`: the time (s) that is drawn now. */
export function createSparks(into: Object3D, clock: () => number, blending: Blending = AdditiveBlending) {
  const { geometry, field } = swarm();
  const from = field('from', 4, MOST),
    fly = field('fly', 4, MOST),
    look = field('look', 4, MOST),
    life = field('life', 2, MOST);
  for (let i = 0; i < MOST; i++) from.setW(i, -99);
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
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
  const cloud = new Mesh(geometry, material);
  cloud.frustumCulled = false;
  into.add(cloud);
  let newest = 0;
  const shade = new Color();
  const any = () => (Math.random() - 0.5) * 2.6;
  return {
    add(x: number, y: number, z: number, color: string, more: Spark = {}) {
      const i = newest++ % MOST;
      shade.set(color);
      from.setXYZW(i, x, y, z, clock() + (more.late ?? 0));
      fly.setXYZW(i, more.vx ?? any(), more.vy ?? Math.random() * 2, more.vz ?? any(), more.fall ?? 5);
      look.setXYZW(i, shade.r, shade.g, shade.b, (more.size ?? 0.16) * 0.34);
      life.setXY(i, more.life ?? 0.5, more.drag ?? 0);
      for (const one of [from, fly, look, life]) one.needsUpdate = true;
    },
    update() {
      material.uniforms.now.value = clock();
    },
  };
}
