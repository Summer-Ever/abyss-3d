import * as THREE from 'three';
import { Batch } from '../core/Batch';
import { GLSL_FOG, GLSL_NOISE, GLSL_SAFE, pickShared, type Disposer } from '../core/shared';
import type { Noise } from '../core/noise';
import type { Emitter } from './Particles';

export interface VentSystem {
  group: THREE.Group;
  field: THREE.Vector3;
  smoke: Emitter[];
  bubbles: Emitter[];
}

/**
 * Hydrothermal vent field: a cluster of chimneys with glowing bacterial mats.
 * The plume particles are created by the engine from the returned emitters.
 */
export function createVents(disposer: Disposer, noise: Noise, heightAt: (x: number, z: number) => number): VentSystem {
  const group = new THREE.Group();
  group.name = 'vents';
  const fx = 76;
  const fz = 24;
  const gy = heightAt(fx, fz);
  const field = new THREE.Vector3(fx, gy, fz);

  const rock = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0x1b242b, roughness: 0.95, metalness: 0.05, flatShading: true, envMapIntensity: 0.2 }),
  );
  const batch = new Batch();
  const smoke: Emitter[] = [];
  const bubbles: Emitter[] = [];

  const CHIMNEYS = 7;
  let tallest = 0;
  for (let i = 0; i < CHIMNEYS; i++) {
    const a = noise.rand() * Math.PI * 2;
    const r = i === 0 ? 0 : 1.6 + noise.rand() * 5.5;
    const x = fx + Math.cos(a) * r;
    const z = fz + Math.sin(a) * r;
    const y = heightAt(x, z);
    const h = i === 0 ? 9.5 : 2.6 + noise.rand() * 5;
    const w = 0.7 + h * 0.14;
    const g = new THREE.CylinderGeometry(w * 0.3, w, h, 9, 7);
    g.translate(0, h / 2, 0);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k);
      const n = noise.n3(v.x * 1.6 + i * 3.1, v.y * 0.9, v.z * 1.6 - i);
      v.x *= 1 + n * 0.3;
      v.z *= 1 + n * 0.3;
      pos.setXYZ(k, v.x, v.y, v.z);
    }
    batch.add(g, rock, [x, y - 0.5, z], [0, noise.rand() * 6.28, 0], 1, true);
    g.dispose();
    const top = new THREE.Vector3(x, y - 0.5 + h, z);
    if (h > tallest) tallest = h;
    if (i < 4) smoke.push({ origin: top.clone().add(new THREE.Vector3(0, -0.4, 0)), height: 30, spread: 2.6, count: 70 });
    if (i < 3) bubbles.push({ origin: top.clone().add(new THREE.Vector3(w * 0.6, -h * 0.4, 0)), height: 16, spread: 0.9, count: 36 });
  }
  const meshes = batch.build(group);
  meshes.forEach((m) => disposer.track(m.geometry));

  // Bacterial mats: additive radial glows hugging the seabed.
  const mats: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 14; i++) {
    const a = noise.rand() * Math.PI * 2;
    const r = 1 + noise.rand() * 10;
    const x = fx + Math.cos(a) * r;
    const z = fz + Math.sin(a) * r;
    const s = 2.2 + noise.rand() * 4.5;
    const p = new THREE.PlaneGeometry(s, s);
    p.rotateX(-Math.PI / 2);
    p.translate(x, heightAt(x, z) + 0.22, z);
    mats.push(p);
  }
  const matGeo = new THREE.BufferGeometry();
  const mergedPos: number[] = [];
  const mergedUv: number[] = [];
  const mergedIdx: number[] = [];
  mats.forEach((g, gi) => {
    const base = mergedPos.length / 3;
    const p = g.attributes.position;
    const uv = g.attributes.uv;
    for (let k = 0; k < p.count; k++) {
      mergedPos.push(p.getX(k), p.getY(k), p.getZ(k));
      mergedUv.push(uv.getX(k), uv.getY(k));
    }
    for (let k = 0; k < g.index!.count; k++) mergedIdx.push(g.index!.getX(k) + base);
    g.dispose();
    void gi;
  });
  matGeo.setAttribute('position', new THREE.Float32BufferAttribute(mergedPos, 3));
  matGeo.setAttribute('uv', new THREE.Float32BufferAttribute(mergedUv, 2));
  matGeo.setIndex(mergedIdx);
  disposer.track(matGeo);
  const matMaterial = disposer.track(
    new THREE.ShaderMaterial({
      uniforms: { ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uGlow') },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        varying vec2 vUv;
        varying float vDist;
        varying vec3 vW;
        void main(){
          vUv = uv;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz;
          vec4 mv = viewMatrix * w;
          vDist = length(mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
        ${GLSL_NOISE}
        ${GLSL_FOG}
        uniform float uTime;
        uniform float uGlow;
        varying vec2 vUv;
        varying float vDist;
        varying vec3 vW;
        void main(){
          float d = length(vUv - 0.5) * 2.0;
          float n = fbm2(vW.xz * 0.9 + 3.0);
          float a = 1.0 - smoothstep(0.15, 1.0, d + (n - 0.5) * 0.7);
          float colony = smoothstep(0.45, 0.75, vnoise2(vW.xz * 2.6 + uTime * 0.03));
          vec3 col = mix(vec3(0.05, 0.8, 0.4), vec3(0.1, 0.9, 0.9), n) * a * (0.25 + 0.75 * colony);
          col *= (0.35 + 0.9 * uGlow) * (1.0 - fogFactor(vDist));
          gl_FragColor = vec4(col * 0.55, 1.0);
        }
      `,
    }),
  );
  const matMesh = new THREE.Mesh(matGeo, matMaterial);
  matMesh.renderOrder = 2;
  group.add(matMesh);

  const glow = new THREE.PointLight(0x3dffa0, 120, 34, 2);
  glow.position.set(fx, gy + 2.4, fz);
  group.add(glow);

  return { group, field, smoke, bubbles };
}
