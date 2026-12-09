import * as THREE from 'three';

// Uniforms shared by every custom shader. The objects are shared by reference so a
// single write per frame updates the whole scene.
export const shared = {
  uTime: { value: 0 },
  uFogColor: { value: new THREE.Color(0x04182a) },
  uFogDensity: { value: 0.0078 },
  uDay: { value: 1 },
  uGlow: { value: 1 },
  uSunDir: { value: new THREE.Vector3(0.25, 1, 0.15).normalize() },
  uSunColor: { value: new THREE.Color(0x9fd8ff) },
  uAmbient: { value: new THREE.Color(0x1b4a66) },
  uCamPos: { value: new THREE.Vector3() },
  uProjScale: { value: 600 },
  uPixelRatio: { value: 1 },
};

export const GLSL_NOISE = /* glsl */ `
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p3){
  p3 = fract(p3 * .1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise2(vec2 p){
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float vnoise3(vec3 p){
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  vec4 nx = mix(vec4(n000, n010, n001, n011), vec4(n100, n110, n101, n111), f.x);
  vec2 ny = mix(nx.xz, nx.yw, f.y);
  return mix(ny.x, ny.y, f.z);
}
float fbm2(vec2 p){
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise2(p);
    p = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return s;
}
`;

// Fog model identical to THREE.FogExp2 so custom shaders and built-in materials match.
export const GLSL_FOG = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogDensity;
float fogFactor(float dist){
  float d = uFogDensity * dist;
  return 1.0 - exp(-d * d);
}
`;

// Guards for the cases GLSL leaves undefined but real GPUs turn into NaN: a negative
// pow() base, a zero-length vector, or a non-finite colour that the bloom blur chain
// would smear across the whole frame.
export const GLSL_SAFE = /* glsl */ `
float spow(float base, float e){
  return pow(max(base, 0.0), e);
}
vec3 snorm(vec3 v){
  float l = length(v);
  return l > 1e-5 ? v / l : vec3(0.0, 1.0, 0.0);
}
vec3 finite3(vec3 c){
  return (any(isnan(c)) || any(isinf(c))) ? vec3(0.0) : c;
}
`;

export const GLSL_PULSE = /* glsl */ `
// Jellyfish contraction: fast squeeze, slow relaxation. Returns 0..1.
float jellyPulse(float x){
  float s = fract(x / 6.28318530718);
  return s < 0.24 ? smoothstep(0.0, 0.24, s) : 1.0 - smoothstep(0.24, 1.0, s);
}
`;

export function jellyPulse(x: number): number {
  let s = (x / (Math.PI * 2)) % 1;
  if (s < 0) s += 1;
  const ss = (a: number, b: number, v: number) => {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  return s < 0.24 ? ss(0, 0.24, s) : 1 - ss(0.24, 1, s);
}

/** Picks the subset of shared uniforms a material needs. */
export function pickShared(...names: (keyof typeof shared)[]) {
  const out: Record<string, THREE.IUniform> = {};
  for (const n of names) out[n] = shared[n];
  return out;
}

/** Tracks disposable GPU resources so the engine can release everything on teardown. */
export class Disposer {
  private items = new Set<{ dispose: () => void }>();

  track<T extends { dispose: () => void }>(item: T): T {
    this.items.add(item);
    return item;
  }

  trackObject(root: THREE.Object3D) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) this.track(m.geometry);
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => this.track(x));
      else if (mat) this.track(mat);
    });
  }

  dispose() {
    for (const item of this.items) item.dispose();
    this.items.clear();
  }
}
