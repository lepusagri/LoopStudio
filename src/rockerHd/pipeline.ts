/**
 * From the scene to the picture, as on a film set: the world behind out of focus, the mirror of the
 * wet ground, shafts of light with real shadows in the haze, glow, and the look of a lens and film.
 */
import {
  Data3DTexture,
  DepthTexture,
  FloatType,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  NearestFilter,
  PerspectiveCamera,
  RedFormat,
  RepeatWrapping,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Mesh,
  type Scene,
  type SpotLight,
  type WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export const BEHIND = 1;
const VERTEX = 'out vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}';
const pass = (uniforms: Record<string, unknown>, fragment: string, defines = {}) => {
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    depthTest: false,
    depthWrite: false,
    defines,
    uniforms: Object.fromEntries(Object.entries(uniforms).map(([name, value]) => [name, { value }])),
    vertexShader: VERTEX,
    fragmentShader: `precision highp float;precision highp sampler3D;in vec2 u;out vec4 color;
#define T(map_,at_) textureLod(map_,at_,0.)
${fragment}`,
  });
  return { material, quad: new FullScreenQuad(material), set: material.uniforms };
};
const sheet = (samples = 0, depth = false) => {
  const made = new WebGLRenderTarget(4, 4, { type: HalfFloatType, samples });
  if (depth) {
    made.depthTexture = new DepthTexture(4, 4, FloatType);
    made.depthTexture.minFilter = made.depthTexture.magFilter = NearestFilter;
  }
  return made;
};

/** Smoke: a cube of noise that fits together at its sides. */
function smoke() {
  const N = 48,
    data = new Uint8Array(N ** 3);
  const layer = (cells: number, seed: number) => {
    const grid = Float32Array.from({ length: cells ** 3 }, (_, i) => {
      const v = Math.sin((i + 1) * 12.9898 + seed) * 43758.5453;
      return v - Math.floor(v);
    });
    const at = (x: number, y: number, z: number) =>
      grid[(x % cells) + (y % cells) * cells + (z % cells) * cells * cells];
    return (x: number, y: number, z: number) => {
      const [a, b, c] = [x, y, z].map((v) => (v / N) * cells),
        [i, j, k] = [a, b, c].map(Math.floor),
        [f, g, h] = [a - i, b - j, c - k].map((v) => v * v * (3 - 2 * v));
      let sum = 0;
      for (const [dx, wx] of [
        [0, 1 - f],
        [1, f],
      ])
        for (const [dy, wy] of [
          [0, 1 - g],
          [1, g],
        ])
          for (const [dz, wz] of [
            [0, 1 - h],
            [1, h],
          ])
            sum += at(i + dx, j + dy, k + dz) * wx * wy * wz;
      return sum;
    };
  };
  const a = layer(4, 1),
    b = layer(8, 5),
    c = layer(16, 9);
  for (let z = 0, i = 0; z < N; z++)
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++, i++)
        data[i] = (a(x, y, z) * 0.5 + b(x, y, z) * 0.32 + c(x, y, z) * 0.18) * 255;
  const made = new Data3DTexture(data, N, N, N);
  made.format = RedFormat;
  made.type = UnsignedByteType;
  made.minFilter = made.magFilter = LinearFilter;
  made.wrapS = made.wrapT = made.wrapR = RepeatWrapping;
  made.unpackAlignment = 1;
  made.needsUpdate = true;
  return made;
}

/** `crowd`: how much of the crowd comes. */
export type Fineness = { scale: number; steps: number; samples: number; crowd: number };

export function createPipeline(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  spots: SpotLight[],
) {
  const SPOTS = spots.length;
  let ground: Mesh | null = null;
  const behind = sheet(0, true),
    soft = [sheet(), sheet()],
    mirror = sheet();
  let main = sheet(4, true);
  const haze = [sheet(), sheet()],
    film = sheet(),
    streak = [sheet(), sheet()],
    ready = new WebGLRenderTarget(4, 4);
  const clip = `uniform float near,far;float away(float d){return near*far/(far-d*(far-near));}`;

  // Out of focus: discs, as a fast lens draws them; the distance decides on their size.
  const bokeh = pass(
    {
      map: behind.texture,
      deep: behind.depthTexture,
      size: new Vector2(),
      near: 1,
      far: 1,
      focus: 11,
      ring: 0,
    },
    `uniform sampler2D map,deep;uniform vec2 size;uniform float focus,ring;${clip}
    float blur(vec2 at){return clamp(1.-focus/away(T(deep,at).r),0.,1.);}
    void main(){float own=blur(u);vec3 c=T(map,u).rgb;float n=1.;
    for(int i=0;i<TAPS;i++){float k=(float(i)+.5)/float(TAPS),r=sqrt(k),a=float(i)*2.39996+ring;vec2 at=u+vec2(cos(a),sin(a))*r*size*own;
    vec3 p=min(T(map,at).rgb,vec3(9.));float w=smoothstep(0.,.12,blur(at)-own*r*.55)*(1.+dot(p,vec3(.25))*(.6+r*.5));c+=p*w;n+=w;}
    color=vec4(c/n,1.);}`,
    { TAPS: 44 },
  );
  const fill = pass(
    { map: soft[0].texture, size: new Vector2() },
    `uniform sampler2D map;uniform vec2 size;void main(){vec3 c=T(map,u).rgb;for(int i=0;i<10;i++){float a=float(i)*2.39996,r=sqrt((float(i)+.5)/10.);c+=T(map,u+vec2(cos(a),sin(a))*r*size).rgb;}color=vec4(c/11.,1.);}`,
  );

  const light = (name: string) =>
    Array.from({ length: SPOTS }, (_, i) => `uniform sampler2D ${name}${i};`).join('');
  const march = pass(
    {
      deep: main.depthTexture,
      cloud: smoke(),
      back: new Matrix4(),
      eye: new Vector3(),
      time: 0,
      frame: 0,
      size: new Vector2(),
      near: 1,
      far: 1,
      floorAt: 0,
      at: spots.map(() => new Vector3()),
      way: spots.map(() => new Vector3()),
      tint: spots.map(() => new Vector3()),
      cone: spots.map(() => new Vector2()),
      throws: spots.map(() => new Matrix4()),
      ...Object.fromEntries(spots.map((_, i) => [`shade${i}`, null])),
    },
    `uniform sampler2D deep;uniform sampler3D cloud;uniform mat4 back;uniform vec3 eye;uniform float time,frame,floorAt;uniform vec2 size;
    uniform vec3 at[${SPOTS}],way[${SPOTS}],tint[${SPOTS}];uniform vec2 cone[${SPOTS}];uniform mat4 throws[${SPOTS}];${light('shade')}${clip}
    float unpack(vec4 v){return dot(v,vec4(255./256.,255./(256.*256.),255./(256.*256.*256.),1./(256.*256.*256.)));}
    vec3 place(vec2 p,float d){vec4 w=back*vec4(vec3(p,d)*2.-1.,1.);return w.xyz/w.w;}
    float seen(sampler2D map,mat4 m,vec3 p){vec4 s=m*vec4(p,1.);s.xyz/=s.w;if(s.x<0.||s.x>1.||s.y<0.||s.y>1.)return 1.;return step(s.z-.0008,unpack(T(map,s.xy)));}
    void main(){
      float d=T(deep,u).r;vec3 end=place(u,d),dir=end-eye;float whole=length(dir);dir/=whole;
      float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy+frame*5.588238,vec2(.06711056,.00583715))));
      float from=3.,to=min(whole,30.);vec3 sum=vec3(0.);float step_=(to-from)/float(STEPS);
      for(int i=0;i<STEPS;i++){vec3 p=eye+dir*(from+(float(i)+noise)*step_);
        float thick=T(cloud,p*.085+vec3(-time*.022,-time*.006,time*.009)).r*T(cloud,p*.23+vec3(time*.03,0.,-time*.018)).r;
        thick=.16+smoothstep(.12,.42,thick)*1.5;thick+=smoothstep(3.4,0.,p.y-floorAt)*1.2;
        ${spots
          .map(
            (
              _,
              i,
            ) => `{vec3 l=p-at[${i}];float far_=length(l);l/=far_;float in_=smoothstep(cone[${i}].x,cone[${i}].y,dot(l,way[${i}]));
          if(in_>0.){float g=.62,c=dot(l,-dir);float phase=(1.-g*g)/pow(1.+g*g-2.*g*c,1.5)*.25+.12;
          sum+=tint[${i}]*in_*phase*thick*seen(shade${i},throws[${i}],p)*18./(6.+far_*far_*.35);}}`,
          )
          .join('')}
      }
      sum*=step_*.045;
      // Corners and the places where things stand are darker.
      float shut=0.;
      if(d<1.){vec3 x=place(u+vec2(size.x,0.),T(deep,u+vec2(size.x,0.)).r)-end,y=place(u+vec2(0.,size.y),T(deep,u+vec2(0.,size.y)).r)-end;
        vec3 n=normalize(cross(x,y));float r=.34/whole;
        for(int i=0;i<12;i++){float k=(float(i)+noise)/12.,a=float(i)*2.39996+noise*6.283;vec2 q=u+vec2(cos(a)*size.x/size.y,sin(a))*k*r*1.6;
          vec3 v=place(q,T(deep,q).r)-end;float l=length(v);shut+=max(0.,dot(v/l,n)-.12)*smoothstep(.5,.08,l);}
        shut=clamp(shut/12.*1.9,0.,.8);}
      color=vec4(sum,1.-shut);}`,
    { STEPS: 26 },
  );
  const calm = pass(
    { map: haze[0].texture, deep: main.depthTexture, step_: new Vector2(), near: 1, far: 1 },
    `uniform sampler2D map,deep;uniform vec2 step_;${clip}void main(){float own=away(T(deep,u).r);vec4 c=vec4(0.);float n=0.;
    for(int i=-4;i<=4;i++){vec2 at=u+step_*float(i);float w=exp(-float(i*i)*.11)*(1./(1.+abs(away(T(deep,at).r)-own)*3.)+.001);c+=T(map,at)*w;n+=w;}color=c/n;}`,
  );
  const join = pass(
    { map: main.texture, haze: haze[0].texture, deep: main.depthTexture },
    `uniform sampler2D map,haze,deep;void main(){vec3 c=T(map,u).rgb;vec4 h=T(haze,u);c*=T(deep,u).r<1.?h.a:1.;color=vec4(min(c+h.rgb,vec3(11.)),1.);}`,
  );
  const stretch = pass(
    { map: film.texture, step_: 0, first: 1 },
    `uniform sampler2D map;uniform float step_,first;void main(){vec3 c=vec3(0.);float n=0.;for(int i=-8;i<=8;i++){float w=exp(-float(i*i)*.03);vec3 p=T(map,u+vec2(float(i)*step_,0.)).rgb;
    if(first>.5)p=min(max(p-2.2,0.),vec3(8.));c+=p*w;n+=w;}color=vec4(c/n,1.);}`,
  );
  const grade = pass(
    {
      map: film.texture,
      streak: streak[1].texture,
      exposure: 1,
      time: 0,
      ratio: 1,
      kick: 0,
      flare: new Vector3(),
    },
    `uniform sampler2D map,streak;uniform float exposure,time,ratio,kick;uniform vec3 flare;
    vec3 fit(vec3 v){vec3 a=v*(v+.0245786)-.000090537,b=v*(.983729*v+.4329510)+.238081;return a/b;}
    vec3 film(vec3 c){c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*c;c=fit(c);return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.);}
    float rnd(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+time*7.13)*43758.5453);}
    void main(){vec2 m=u-.5;float r=dot(m*vec2(1.,.8),m);vec2 off=m*r*(.007+kick*.012);
      vec3 c=vec3(T(map,u+off).r,T(map,u).g,T(map,u-off).b);
      c+=T(streak,u).rgb*flare;
      c=film(c*exposure/.6);
      // Cool shadows, warm lights, a little more contrast.
      float l=dot(c,vec3(.2126,.7152,.0722));c=mix(c,c*c*(3.-2.*c),.18);c=mix(vec3(l),c,1.07);
      c+=mix(vec3(-.002,.0,.01),vec3(.012,.004,-.01),smoothstep(0.,.6,l))*.7;
      c*=1.-smoothstep(.08,.5,r)*.5;c=pow(max(c,0.),vec3(1./2.2));
      c+=(rnd(u*vec2(ratio,1.)*900.)-.5)*.022*(1.-l*.6);color=vec4(c,dot(c,vec3(.299,.587,.114)));}`,
  );
  // Smooth edges for what is brighter than the screen can show.
  const edge = pass(
    { map: ready.texture, px: new Vector2() },
    `uniform sampler2D map;uniform vec2 px;void main(){vec4 m=T(map,u);float a=T(map,u+vec2(-1.,-1.)*px).a,b=T(map,u+vec2(1.,-1.)*px).a,c=T(map,u+vec2(-1.,1.)*px).a,d=T(map,u+px).a;
    float lo=min(m.a,min(min(a,b),min(c,d))),hi=max(m.a,max(max(a,b),max(c,d)));if(hi-lo<max(.05,hi*.12)){color=vec4(m.rgb,1.);return;}
    vec2 dir=vec2(-((a+b)-(c+d)),(a+c)-(b+d));dir=clamp(dir/(min(abs(dir.x),abs(dir.y))+max((a+b+c+d)*.03,.008)),-8.,8.)*px;
    vec3 p=.5*(T(map,u+dir*(1./3.-.5)).rgb+T(map,u+dir*(2./3.-.5)).rgb),q=p*.5+.25*(T(map,u-dir*.5).rgb+T(map,u+dir*.5).rgb);
    float l=dot(q,vec3(.299,.587,.114));color=vec4(l<lo||l>hi?p:q,1.);}`,
  );
  const bloom = new UnrealBloomPass(new Vector2(256, 256), 0.42, 0.62, 0.95);

  const glass = new PerspectiveCamera();
  glass.matrixAutoUpdate = glass.matrixWorldAutoUpdate = false;
  glass.layers.set(BEHIND);
  const flip = new Matrix4().makeScale(-1, 1, 1),
    under = new Matrix4();
  const draw = (one: { quad: FullScreenQuad }, into: WebGLRenderTarget | null) => {
    renderer.setRenderTarget(into);
    one.quad.render(renderer);
  };
  let W = 4,
    H = 4,
    frame = 0;
  const point = new Vector3();
  let soften = 0.0125;
  function focus() {
    (bokeh.set.size.value as Vector2).set((soften * H) / W, soften);
    (fill.set.size.value as Vector2).set((soften * 0.21 * H) / W, soften * 0.21);
  }
  function wet() {
    if (!ground) return;
    const { uniforms } = ground.material as ShaderMaterial;
    uniforms.screen.value = [behind.width, behind.height];
    uniforms.mirror.value = mirror.texture;
  }
  return {
    setSize(w: number, h: number, { steps, samples }: Fineness) {
      W = w;
      H = h;
      if (main.samples !== samples) {
        main.dispose();
        main = sheet(samples, true);
        march.set.deep.value = calm.set.deep.value = join.set.deep.value = main.depthTexture;
        join.set.map.value = main.texture;
      }
      main.setSize(w, h);
      film.setSize(w, h);
      ready.setSize(w, h);
      const low = Math.min(1, 1000 / h),
        half = Math.min(0.5, 620 / h);
      behind.setSize(Math.round(w * low), Math.round(h * low));
      for (const one of soft) one.setSize(Math.round(w * low * 0.66), Math.round(h * low * 0.66));
      mirror.setSize(Math.round(w * low * 0.5), Math.round(h * low * 0.5));
      for (const one of haze) one.setSize(Math.round(w * half), Math.round(h * half));
      for (const one of streak) one.setSize(Math.round(w / 6), Math.round(h / 3));
      bloom.setSize(w, h);
      focus();
      (march.set.size.value as Vector2).set(1 / haze[0].width, 1 / haze[0].height);
      (edge.set.px.value as Vector2).set(1 / w, 1 / h);
      if (march.material.defines.STEPS !== steps) {
        march.material.defines.STEPS = steps;
        march.material.needsUpdate = true;
      }
      wet();
    },
    /**
     * Another world: its wet ground at the height `floor`, if it has one, and its glow. `blur`: how far
     * out of focus the distance is, as a part of the height. `all`: the ground mirrors what is in front, too.
     */
    enter(
      to: Mesh | null,
      floor: number,
      glow: [number, number, number],
      flare: [number, number, number],
      { blur = 0.0125, all = false } = {},
    ) {
      ground = to;
      march.set.floorAt.value = floor;
      under.makeScale(1, -1, 1).setPosition(0, 2 * floor, 0);
      [bloom.strength, bloom.radius, bloom.threshold] = glow;
      soften = blur;
      focus();
      glass.layers.set(BEHIND);
      if (all) glass.layers.enable(0);
      (grade.set.flare.value as Vector3).set(...flare);
      wet();
    },
    render(time: number, exposure: number, kick: number, power: number[]) {
      renderer.autoClear = true;
      renderer.shadowMap.autoUpdate = false;
      scene.background = null;
      // What the ground mirrors: seen from below, left and right swapped to keep the faces outside.
      if (ground) {
        glass.projectionMatrix.copy(camera.projectionMatrix);
        glass.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
        glass.matrixWorld.copy(under).multiply(camera.matrixWorld).multiply(flip);
        glass.matrixWorldInverse.copy(glass.matrixWorld).invert();
        ground.visible = false;
        renderer.setRenderTarget(mirror);
        renderer.render(scene, glass);
        ground.visible = true;
      }
      camera.layers.set(BEHIND);
      renderer.setRenderTarget(behind);
      renderer.render(scene, camera);
      for (const { set } of [bokeh, march, calm]) {
        set.near.value = camera.near;
        set.far.value = camera.far;
      }
      bokeh.set.focus.value = camera.position.z;
      draw(bokeh, soft[0]);
      draw(fill, soft[1]);

      camera.layers.set(0);
      renderer.shadowMap.autoUpdate = true;
      scene.background = soft[1].texture;
      renderer.setRenderTarget(main);
      renderer.render(scene, camera);
      scene.background = null;

      const { set } = march;
      (set.back.value as Matrix4).copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
      (set.eye.value as Vector3).copy(camera.position);
      set.time.value = time;
      set.frame.value = frame = (frame + 1) % 64;
      spots.forEach((spot, i) => {
        const at = (set.at.value as Vector3[])[i].setFromMatrixPosition(spot.matrixWorld);
        (set.way.value as Vector3[])[i]
          .copy(point.setFromMatrixPosition(spot.target.matrixWorld))
          .sub(at)
          .normalize();
        (set.tint.value as Vector3[])[i]
          .set(spot.color.r, spot.color.g, spot.color.b)
          .multiplyScalar(power[i]);
        (set.cone.value as Vector2[])[i].set(
          Math.cos(spot.angle),
          Math.cos(spot.angle * (1 - spot.penumbra)),
        );
        (set.throws.value as Matrix4[])[i].copy(spot.shadow.matrix);
        set[`shade${i}`].value = spot.shadow.map?.texture ?? null;
      });
      draw(march, haze[0]);
      const step = calm.set.step_.value as Vector2;
      calm.set.map.value = haze[0].texture;
      step.set(1.2 / haze[0].width, 0);
      draw(calm, haze[1]);
      calm.set.map.value = haze[1].texture;
      step.set(0, 1.2 / haze[0].height);
      draw(calm, haze[0]);
      draw(join, film);

      stretch.set.map.value = film.texture;
      stretch.set.first.value = 1;
      stretch.set.step_.value = 0.0045;
      draw(stretch, streak[0]);
      stretch.set.map.value = streak[0].texture;
      stretch.set.first.value = 0;
      stretch.set.step_.value = 0.017;
      draw(stretch, streak[1]);
      bloom.render(renderer, film, film, 0, false);

      grade.set.exposure.value = exposure;
      grade.set.time.value = time % 61;
      grade.set.kick.value = kick;
      grade.set.ratio.value = W / H;
      draw(grade, ready);
      draw(edge, null);
    },
    dispose() {
      for (const one of [behind, ...soft, mirror, main, ...haze, film, ...streak, ready]) one.dispose();
      for (const one of [bokeh, fill, march, calm, join, stretch, grade, edge]) {
        one.material.dispose();
        one.quad.dispose();
      }
      (march.set.cloud.value as Data3DTexture).dispose();
      bloom.dispose();
    },
  };
}
