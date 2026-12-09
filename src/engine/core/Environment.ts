import * as THREE from 'three';
import gsap from 'gsap';
import { shared, type Disposer } from './shared';

export type LightingPreset = 'day' | 'night';

interface Preset {
  fog: THREE.Color;
  density: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiI: number;
  sunI: number;
  day: number;
  glow: number;
  bloom: number;
  exposure: number;
  haze: THREE.Color;
  hazeAmt: number;
  envI: number;
}

const PRESETS: Record<LightingPreset, Preset> = {
  day: {
    fog: new THREE.Color(0x041c36),
    density: 0.0064,
    hemiSky: new THREE.Color(0x4c9bd0),
    hemiGround: new THREE.Color(0x04101c),
    hemiI: 0.85,
    sunI: 1.15,
    day: 1,
    glow: 1,
    bloom: 0.42,
    exposure: 0.96,
    haze: new THREE.Color(0x093558),
    hazeAmt: 0.5,
    envI: 0.55,
  },
  night: {
    fog: new THREE.Color(0x010813),
    density: 0.008,
    hemiSky: new THREE.Color(0x1a4c70),
    hemiGround: new THREE.Color(0x010509),
    hemiI: 0.17,
    sunI: 0.05,
    day: 0,
    glow: 2.0,
    bloom: 0.72,
    exposure: 1.04,
    haze: new THREE.Color(0x031a30),
    hazeAmt: 0.36,
    envI: 0.26,
  },
};

export interface Environment {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  preset: LightingPreset;
  /** Post-processing values driven by the active preset. */
  grade: { bloom: number; exposure: number; hazeAmt: number; haze: THREE.Color };
  apply: (preset: LightingPreset, duration?: number) => void;
  setEnvironmentMap: (renderer: THREE.WebGLRenderer) => void;
}

/** Builds a small procedural "water column" environment for metal reflections. */
function buildEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const envScene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(60, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main(){
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main(){
          float h = vDir.y;
          vec3 top = vec3(0.1, 0.42, 0.6);
          vec3 mid = vec3(0.02, 0.1, 0.16);
          vec3 bot = vec3(0.0, 0.012, 0.025);
          vec3 col = h > 0.0 ? mix(mid, top, pow(max(h, 0.0), 0.7)) : mix(mid, bot, pow(max(-h, 0.0), 0.5));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    }),
  );
  envScene.add(sky);
  // Soft overhead glow and a few strip lights give metals something to reflect.
  const panel = (color: THREE.Color, w: number, h: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    envScene.add(m);
  };
  panel(new THREE.Color(0.5, 1.5, 2.0), 26, 26, 0, 40, 0);
  panel(new THREE.Color(0.1, 0.9, 1.2), 3, 30, 34, 6, 12);
  panel(new THREE.Color(0.1, 0.9, 1.2), 3, 30, -30, 4, -18);
  panel(new THREE.Color(0.15, 1.0, 0.5), 2, 18, -12, 2, 36);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.03);
  pmrem.dispose();
  envScene.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    (m.material as THREE.Material | undefined)?.dispose();
  });
  return rt.texture;
}

export function createEnvironment(scene: THREE.Scene, disposer: Disposer): Environment {
  const p = PRESETS.day;
  const fog = new THREE.FogExp2(p.fog.getHex(), p.density);
  scene.fog = fog;
  scene.background = p.fog.clone();

  const hemi = new THREE.HemisphereLight(p.hemiSky.getHex(), p.hemiGround.getHex(), p.hemiI);
  const sun = new THREE.DirectionalLight(0xa9ddff, p.sunI);
  sun.position.copy(shared.uSunDir.value).multiplyScalar(100);
  scene.add(hemi, sun);

  const grade = { bloom: p.bloom, exposure: p.exposure, hazeAmt: p.hazeAmt, haze: p.haze.clone() };
  // Numeric proxy tweened by GSAP; colors are interpolated from it.
  const state = {
    density: p.density,
    hemiI: p.hemiI,
    sunI: p.sunI,
    day: p.day,
    glow: p.glow,
    bloom: p.bloom,
    exposure: p.exposure,
    hazeAmt: p.hazeAmt,
    envI: p.envI,
    mix: 0, // 0 = day, 1 = night
  };
  let from: Preset = p;
  let to: Preset = p;
  let tween: gsap.core.Tween | null = null;
  let envRef: THREE.Scene | null = null;

  const write = () => {
    const t = state.mix;
    fog.color.copy(from.fog).lerp(to.fog, t);
    fog.density = state.density;
    (scene.background as THREE.Color).copy(fog.color);
    hemi.color.copy(from.hemiSky).lerp(to.hemiSky, t);
    hemi.groundColor.copy(from.hemiGround).lerp(to.hemiGround, t);
    hemi.intensity = state.hemiI;
    sun.intensity = state.sunI;
    shared.uFogColor.value.copy(fog.color);
    shared.uFogDensity.value = state.density;
    shared.uDay.value = state.day;
    shared.uGlow.value = state.glow;
    grade.bloom = state.bloom;
    grade.exposure = state.exposure;
    grade.hazeAmt = state.hazeAmt;
    grade.haze.copy(from.haze).lerp(to.haze, t);
    if (envRef) envRef.environmentIntensity = state.envI;
  };
  write();

  const env: Environment = {
    hemi,
    sun,
    preset: 'day',
    grade,
    apply: (preset: LightingPreset, duration = 2.6) => {
      if (preset === env.preset && !tween) return;
      env.preset = preset;
      from = { ...PRESETS[env.preset === 'day' ? 'night' : 'day'] };
      // Start from the current visual state so interrupted transitions do not pop.
      from.fog = fog.color.clone();
      from.haze = grade.haze.clone();
      from.hemiSky = hemi.color.clone();
      from.hemiGround = hemi.groundColor.clone();
      to = PRESETS[preset];
      tween?.kill();
      tween = gsap.to(state, {
        mix: preset === 'night' ? 1 : 0,
        density: to.density,
        hemiI: to.hemiI,
        sunI: to.sunI,
        day: to.day,
        glow: to.glow,
        bloom: to.bloom,
        exposure: to.exposure,
        hazeAmt: to.hazeAmt,
        envI: to.envI,
        duration,
        ease: 'power2.inOut',
        onUpdate: write,
        onComplete: () => {
          tween = null;
        },
      });
    },
    setEnvironmentMap: (renderer: THREE.WebGLRenderer) => {
      const tex = buildEnvironmentMap(renderer);
      disposer.track(tex);
      scene.environment = tex;
      envRef = scene;
      scene.environmentIntensity = state.envI;
    },
  };
  return env;
}
