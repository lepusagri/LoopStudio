/** Surfaces with a grain of their own, worked out in the shader instead of read from pictures. */
import type { Material, WebGLProgramParametersWithUniforms } from 'three';

export const NOISE = `
float hash1(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float noise3(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
return mix(mix(mix(hash1(i),hash1(i+vec3(1,0,0)),f.x),mix(hash1(i+vec3(0,1,0)),hash1(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash1(i+vec3(0,0,1)),hash1(i+vec3(1,0,1)),f.x),mix(hash1(i+vec3(0,1,1)),hash1(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm3(vec3 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise3(p);p=p*2.03+7.1;a*=.5;}return v;}
float cells(vec3 x){vec3 i=floor(x),f=fract(x);float d=1.;for(int a=-1;a<=1;a++)for(int b=-1;b<=1;b++)for(int c=-1;c<=1;c++){
vec3 g=vec3(a,b,c);vec3 o=vec3(hash1(i+g),hash1(i+g+31.7),hash1(i+g+57.3))*.8+.1;vec3 r=g+o-f;d=min(d,dot(r,r));}return sqrt(d);}`;

/** The height of a surface at `p`, and how dense it is (for fading it out far away). */
const GRAINS = {
  leather: ['abs(noise3(p*105.)-.5)*1.1+noise3(p*19.)*1.6', '85.'],
  tolex: ['noise3(p*52.)*.8+abs(noise3(p*27.+9.)-.5)*.9', '45.'],
  denim: ['(sin((p.y*1.3+atan(p.z,p.x)*.11)*330.)*.5+.5)*.28+noise3(p*vec3(60.,18.,60.))*.55', '60.'],
  cloth: ['noise3(p*70.)*.35+noise3(p*13.)*.5', '60.'],
  skin: ['noise3(p*85.)*.22', '70.'],
  wood: [
    '(sin((p.z*1.4+noise3(p*vec3(9.,9.,2.5))*.5)*6.+p.x*150.)*.5+.5)*.35+noise3(p*vec3(70.,40.,5.))*.6',
    '45.',
  ],
  rock: ['fbm3(p*8.)*1.5+noise3(p*46.)*.3', '30.'],
  steel: ['noise3(p*vec3(6.,160.,6.))*.25', '60.'],
  brushed: ['noise3(p*vec3(6.,160.,6.))*.25', '60.'],
} as const;
export type Grain = keyof typeof GRAINS;

/** Adds a grain of this height (in units) to a standard or physical material. */
export function grained<M extends Material>(material: M, kind: Grain, deep: number, wet = 0): M {
  const [height, dense] = GRAINS[kind];
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 grainAt;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ngrainAt=position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 grainAt;${NOISE}
        float grainHigh(vec3 p){return ${height};}
        uniform mat3 normalMatrix;
        vec3 grainBump(vec3 n,float h,float k){if(k<1e-5)return n;const float e=.002;
          vec3 g=vec3(grainHigh(grainAt+vec3(e,0,0))-h,grainHigh(grainAt+vec3(0,e,0))-h,grainHigh(grainAt+vec3(0,0,e))-h)/e;
          g=normalMatrix*g;g-=n*dot(g,n);return normalize(n-g*k);}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float grainFade=1.-smoothstep(.35,1.1,length(fwidth(grainAt))*${dense});
        float grainNow=grainHigh(grainAt);
        ${wet ? `float pools=smoothstep(.36,.7,noise3(grainAt*vec3(2.6,2.,3.4)+3.))*smoothstep(.6,.95,normalize(cross(dFdx(grainAt),dFdy(grainAt))).y*(gl_FrontFacing?1.:-1.));roughnessFactor=mix(roughnessFactor,.06,pools*${wet.toFixed(2)});diffuseColor.rgb*=1.-pools*.45;` : 'float pools=0.;'}
        diffuseColor.rgb*=1.-grainFade*.22*(1.-clamp(grainNow,0.,1.));`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal=grainBump(normal,grainNow,${deep.toFixed(5)}*grainFade*(1.-pools));`,
      );
  };
  material.customProgramCacheKey = () => `${kind}|${deep}|${wet}`;
  return material;
}
