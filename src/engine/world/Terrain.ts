import * as THREE from 'three';
import { GLSL_NOISE, GLSL_SAFE, shared, type Disposer } from '../core/shared';
import { smoothstep, type Noise } from '../core/noise';

export const TERRAIN_SIZE = 640;
const SEGMENTS = 300;

/** Seabed elevation in world units. The station sits on a flattened plateau at y = 0. */
export function createHeightField(noise: Noise) {
  return (x: number, z: number): number => {
    const d = Math.hypot(x, z);
    const plateau = smoothstep(26, 62, d);
    if (plateau <= 0) return noise.n2(x * 0.09, z * 0.09) * 0.12;

    const hills = noise.fbm2(x * 0.0105 + 3.1, z * 0.0105 - 8.4, 4) * 15;
    const ridge = noise.ridged2(x * 0.0052 - 21, z * 0.0052 + 13, 4);
    const mountains = ridge * 150 * smoothstep(70, 190, d);
    const detail = noise.fbm2(x * 0.055, z * 0.055, 3) * 1.9;
    // A shallow basin ring so the base reads as sitting in a valley.
    const basin = -3.2 * smoothstep(30, 50, d) * (1 - smoothstep(60, 110, d));
    return (hills + mountains + detail + basin) * plateau;
  };
}

export interface TerrainSystem {
  group: THREE.Group;
  heightAt: (x: number, z: number) => number;
  setRockDensity: (k: number) => void;
}

function buildTerrainMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.04,
    envMapIntensity: 0.35,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uDay = shared.uDay;
    shader.uniforms.uGlow = shared.uGlow;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWorldPos;
uniform float uTime;
uniform float uDay;
uniform float uGlow;
${GLSL_NOISE}
${GLSL_SAFE}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  vec2 wp = vWorldPos.xz;
  // Bioluminescent mineral veins: thin ridged lines that only show in patches.
  float ridge = 1.0 - abs(vnoise2(wp * 0.11 + 7.3) - 0.5) * 2.0;
  float fine = 1.0 - abs(vnoise2(wp * 0.37 + 2.1) - 0.5) * 2.0;
  float vein = spow(ridge, 16.0) * 0.9 + spow(fine, 22.0) * 0.35;
  float patchMask = smoothstep(0.5, 0.72, fbm2(wp * 0.021 + 40.0));
  float dist = length(vWorldPos - cameraPosition);
  float nearFade = 1.0 - smoothstep(40.0, 150.0, dist);
  float breath = 0.65 + 0.35 * sin(uTime * 0.6 + vnoise2(wp * 0.05) * 12.0);
  vec3 veinCol = mix(vec3(0.04, 0.75, 1.0), vec3(0.25, 1.0, 0.55), step(0.62, vnoise2(wp * 0.02 + 9.0)));
  totalEmissiveRadiance += veinCol * vein * patchMask * nearFade * breath * (0.05 + 0.3 * uGlow);

  // Faint drifting light pattern (surface light is gone at this depth, it is an
  // artistic nod to the "day" preset).
  float ca = vnoise2(wp * 0.22 + vec2(uTime * 0.06, -uTime * 0.04));
  float cb = vnoise2(wp * 0.31 - vec2(uTime * 0.05, uTime * 0.07));
  float caustic = spow(ca * cb, 2.0) * 2.2;
  totalEmissiveRadiance += vec3(0.02, 0.1, 0.16) * caustic * uDay * nearFade * 0.12;
}`,
      );
  };
  mat.customProgramCacheKey = () => 'abyss-terrain';
  return mat;
}

function buildRockGeometry(noise: Noise, seed: number, detail = 2): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = noise.n3(v.x * 1.25 + seed, v.y * 1.25 - seed * 0.7, v.z * 1.25 + seed * 1.3);
    const n2 = noise.n3(v.x * 3.1 - seed, v.y * 3.1 + seed, v.z * 3.1);
    v.multiplyScalar(1 + n * 0.34 + n2 * 0.1);
    if (v.y < -0.35) v.y = -0.35 + (v.y + 0.35) * 0.25;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  geo.deleteAttribute('uv');
  return geo;
}

function buildSpireGeometry(noise: Noise): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.34, 1.0, 1, 9, 9, false);
  geo.translate(0, 0.5, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = noise.n3(v.x * 2.2 + 5, v.y * 5.0, v.z * 2.2 - 3);
    const k = 1 + n * 0.42;
    v.x *= k;
    v.z *= k;
    v.x += noise.n2(v.y * 6 + 2, 1.7) * 0.1;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  flat.deleteAttribute('uv');
  return flat;
}

export function createTerrain(noise: Noise, disposer: Disposer, heightAt: (x: number, z: number) => number): TerrainSystem {
  const group = new THREE.Group();
  group.name = 'terrain';

  // --- Seabed -------------------------------------------------------------
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, SEGMENTS, SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, heightAt(x, z));
  }
  geo.computeVertexNormals();

  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const sediment = new THREE.Color(0x1b2c3a);
  const rock = new THREE.Color(0x0d1822);
  const crest = new THREE.Color(0x2b4253);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const slope = 1 - nrm.getY(i);
    const grain = noise.n2(x * 0.21, z * 0.21) * 0.5 + 0.5;
    const patch = noise.fbm2(x * 0.03 + 9, z * 0.03 - 4, 3) * 0.5 + 0.5;
    c.copy(sediment).lerp(rock, smoothstep(0.05, 0.42, slope));
    c.lerp(crest, smoothstep(18, 85, y) * 0.75);
    tmp.setRGB(0.6, 0.85, 1.0).multiplyScalar(0.78 + grain * 0.34 + patch * 0.2);
    c.multiply(tmp);
    // Darken around the station footprint (ambient occlusion from the deck above).
    const d = Math.hypot(x, z);
    c.multiplyScalar(0.55 + 0.45 * smoothstep(10, 34, d));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  disposer.track(geo);

  const mat = disposer.track(buildTerrainMaterial());
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'seabed';
  mesh.matrixAutoUpdate = false;
  group.add(mesh);

  // --- Boulders -----------------------------------------------------------
  const rockMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.06, flatShading: true, envMapIntensity: 0.3 }),
  );
  const rockGeos = [disposer.track(buildRockGeometry(noise, 1.7)), disposer.track(buildRockGeometry(noise, 8.3))];
  const ROCKS_PER_VARIANT = 130;
  const rocks: THREE.InstancedMesh[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const tint = new THREE.Color();

  rockGeos.forEach((rg, vi) => {
    const im = new THREE.InstancedMesh(rg, rockMat, ROCKS_PER_VARIANT);
    im.name = `rocks-${vi}`;
    for (let i = 0; i < ROCKS_PER_VARIANT; i++) {
      // Rejection-sample away from the station plateau.
      let x = 0;
      let z = 0;
      for (let tries = 0; tries < 12; tries++) {
        const ang = noise.rand() * Math.PI * 2;
        const rad = 30 + Math.pow(noise.rand(), 0.72) * 190;
        x = Math.cos(ang) * rad;
        z = Math.sin(ang) * rad;
        if (Math.hypot(x, z) > 31) break;
      }
      const big = noise.rand() < 0.14;
      const base = big ? 2.6 + noise.rand() * 4.2 : 0.5 + noise.rand() * 1.7;
      s.set(base * (0.8 + noise.rand() * 0.7), base * (0.55 + noise.rand() * 0.7), base * (0.8 + noise.rand() * 0.7));
      e.set(noise.rand() * 0.5, noise.rand() * Math.PI * 2, noise.rand() * 0.5);
      q.setFromEuler(e);
      p.set(x, heightAt(x, z) + s.y * 0.12, z);
      m.compose(p, q, s);
      im.setMatrixAt(i, m);
      const l = 0.55 + noise.rand() * 0.5;
      tint.setRGB(0.1 * l, 0.16 * l, 0.21 * l);
      im.setColorAt(i, tint);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    im.matrixAutoUpdate = false;
    group.add(im);
    rocks.push(im);
  });

  // --- Sea stacks: tall rock pillars that give the mid-distance a silhouette ---
  const spireGeo = disposer.track(buildSpireGeometry(noise));
  const SPIRES = 18;
  const spires = new THREE.InstancedMesh(spireGeo, rockMat, SPIRES);
  spires.name = 'spires';
  for (let i = 0; i < SPIRES; i++) {
    const ang = (i / SPIRES) * Math.PI * 2 + noise.rand() * 0.5;
    const rad = 74 + noise.rand() * 120;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    const h = 22 + noise.rand() * 58;
    const w = 5 + noise.rand() * 8;
    s.set(w, h, w * (0.8 + noise.rand() * 0.5));
    e.set((noise.rand() - 0.5) * 0.16, noise.rand() * Math.PI * 2, (noise.rand() - 0.5) * 0.16);
    q.setFromEuler(e);
    p.set(x, heightAt(x, z) - 2, z);
    m.compose(p, q, s);
    spires.setMatrixAt(i, m);
    const l = 0.5 + noise.rand() * 0.4;
    tint.setRGB(0.09 * l, 0.15 * l, 0.2 * l);
    spires.setColorAt(i, tint);
  }
  spires.instanceMatrix.needsUpdate = true;
  if (spires.instanceColor) spires.instanceColor.needsUpdate = true;
  spires.computeBoundingSphere();
  spires.matrixAutoUpdate = false;
  group.add(spires);

  return {
    group,
    heightAt,
    setRockDensity: (k: number) => {
      const n = Math.max(1, Math.round(ROCKS_PER_VARIANT * Math.min(1, k)));
      rocks.forEach((r) => { r.count = n; });
      spires.count = Math.max(6, Math.round(SPIRES * Math.min(1, k)));
    },
  };
}
