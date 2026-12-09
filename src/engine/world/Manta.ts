import * as THREE from 'three';
import { GLSL_FOG, GLSL_SAFE, pickShared, type Disposer } from '../core/shared';
import type { Noise } from '../core/noise';

export interface MantaSystem {
  group: THREE.Group;
  position: THREE.Vector3;
  heading: THREE.Vector3;
  update: (dt: number, t: number) => void;
}

function buildMantaGeometry(): THREE.BufferGeometry {
  const NX = 30;
  const NZ = 12;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let layer = 0; layer < 2; layer++) {
    const base = pos.length / 3;
    for (let ix = 0; ix <= NX; ix++) {
      const x = (ix / NX) * 2 - 1;
      const ax = Math.abs(x);
      const lead = 0.46 - 0.62 * Math.pow(ax, 1.25);
      const trail = -0.42 - 0.1 * ax + 0.2 * ax * ax * ax;
      for (let iz = 0; iz <= NZ; iz++) {
        const v = iz / NZ;
        const z = lead + (trail - lead) * v;
        const thick = 0.115 * Math.pow(1 - ax, 1.6) * Math.sin(Math.PI * Math.min(1, v * 1.12));
        pos.push(x, layer === 0 ? thick : -thick * 0.6, z);
      }
    }
    for (let ix = 0; ix < NX; ix++) {
      for (let iz = 0; iz < NZ; iz++) {
        const a = base + ix * (NZ + 1) + iz;
        const b = a + 1;
        const c = a + (NZ + 1);
        const d = c + 1;
        if (layer === 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
  }
  // Whip tail
  const t = pos.length / 3;
  pos.push(0, 0, -0.4, 0.014, 0, -0.95, -0.014, 0, -0.95, 0, 0, -1.8);
  idx.push(t, t + 1, t + 2, t + 1, t + 3, t + 2);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

const PATH: [number, number, number][] = [
  [118, 62, 40], [60, 70, 118], [-60, 58, 110], [-128, 64, 20], [-90, 72, -90], [10, 60, -130], [110, 66, -70],
];

export function createManta(disposer: Disposer, noise: Noise, heightAt: (x: number, z: number) => number): MantaSystem {
  const group = new THREE.Group();
  group.name = 'manta';
  const geo = disposer.track(buildMantaGeometry());
  const mat = disposer.track(
    new THREE.ShaderMaterial({
      uniforms: { ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uDay', 'uGlow', 'uSunDir', 'uSunColor', 'uAmbient') },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        uniform float uTime;
        varying vec3 vN;
        varying vec3 vW;
        varying vec3 vL;
        varying float vDist;
        void main(){
          vec3 p = position;
          float ax = abs(p.x);
          float flap = sin(uTime * 1.25 - ax * 1.5) * 0.3 * pow(ax, 1.35);
          p.y += flap - ax * ax * 0.1;
          p.y += sin(uTime * 0.62 + p.z * 2.0) * 0.03;
          float dflap = cos(uTime * 1.25 - ax * 1.5) * 0.3 * 1.35 * pow(max(ax, 0.001), 0.35) * sign(p.x);
          vec3 n = snorm(vec3(normal.x - dflap * normal.y, normal.y, normal.z));
          vec4 w = modelMatrix * vec4(p, 1.0);
          vN = snorm(mat3(modelMatrix) * n);
          vW = w.xyz;
          vL = position;
          vec4 mv = viewMatrix * w;
          vDist = length(mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
        ${GLSL_FOG}
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uAmbient;
        uniform float uDay;
        uniform float uGlow;
        varying vec3 vN;
        varying vec3 vW;
        varying vec3 vL;
        varying float vDist;
        void main(){
          vec3 N = snorm(vN);
          if (!gl_FrontFacing) N = -N;
          float top = step(0.0, N.y);
          vec3 albedo = mix(vec3(0.42, 0.56, 0.64), vec3(0.03, 0.06, 0.09), top);
          vec3 toS = vec3(0.0, 16.0, 0.0) - vW;
          float ds = max(length(toS), 1e-3);
          float station = max(dot(N, toS / ds), 0.0) * 220.0 / (ds * ds + 120.0);
          vec3 light = uAmbient + uSunColor * max(dot(N, uSunDir), 0.0) * uDay + vec3(0.2, 0.85, 1.0) * station;
          vec3 V = snorm(cameraPosition - vW);
          float rim = spow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
          vec3 col = albedo * light + vec3(0.1, 0.4, 0.55) * rim * 0.25;
          float ax = abs(vL.x);
          float spots = smoothstep(0.55, 0.98, ax) * spow(0.5 + 0.5 * sin(vL.z * 46.0 + ax * 9.0), 6.0);
          float belly = (1.0 - top) * spow(0.5 + 0.5 * sin(vL.x * 30.0) * sin(vL.z * 34.0), 4.0);
          col += vec3(0.15, 0.95, 0.8) * (spots * 0.5 + belly * 0.3) * (0.3 + 0.5 * uGlow);
          col = mix(col, uFogColor, fogFactor(vDist));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    }),
  );
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.scale.setScalar(7);
  group.add(mesh);

  const curve = new THREE.CatmullRomCurve3(PATH.map(([x, y, z]) => new THREE.Vector3(x, y, z)), true, 'catmullrom', 0.5);
  const len = curve.getLength();
  const position = new THREE.Vector3();
  const heading = new THREE.Vector3(1, 0, 0);
  const next = new THREE.Vector3();
  const SPEED = 7.5;
  const offset = noise.rand();

  return {
    group,
    position,
    heading,
    update: (_dt: number, t: number) => {
      const u = ((t * SPEED) / len + offset) % 1;
      curve.getPointAt(u, position);
      curve.getPointAt((u + 0.004) % 1, next);
      heading.copy(next).sub(position).normalize();
      position.y = Math.max(position.y, heightAt(position.x, position.z) + 16);
      group.position.copy(position);
      group.position.y += Math.sin(t * 1.25) * 0.4;
      const yaw = Math.atan2(heading.x, heading.z);
      const pitch = -Math.asin(Math.max(-0.5, Math.min(0.5, heading.y)));
      group.rotation.set(pitch, yaw, -0.2, 'YXZ');
    },
  };
}
