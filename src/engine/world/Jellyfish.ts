import * as THREE from 'three';
import { GLSL_FOG, GLSL_PULSE, GLSL_SAFE, jellyPulse, pickShared, type Disposer } from '../core/shared';
import type { Noise } from '../core/noise';
import { JELLY_SPECIES, type JellySpecies } from '../../data/species';

export interface JellyfishSystem {
  group: THREE.Group;
  maxCount: number;
  getCount: () => number;
  setCount: (n: number) => void;
  speciesOf: (i: number) => JellySpecies;
  getCenter: (i: number, out: THREE.Vector3) => THREE.Vector3;
  getRadius: (i: number) => number;
  /** Returns the index of the jellyfish hit by the ray, or -1. */
  pick: (ray: THREE.Ray, slack?: number) => number;
  setFocus: (i: number) => void;
  update: (dt: number, t: number) => void;
}

interface Garden {
  c: [number, number, number];
  r: number;
  n: number;
  species: number[];
}

const GARDENS: Garden[] = [
  { c: [14, 25, 58], r: 11, n: 6, species: [0, 1, 3, 0] },
  { c: [-34, 21, 34], r: 15, n: 10, species: [0, 0, 1, 3] },
  { c: [31, 31, 22], r: 13, n: 9, species: [0, 3, 0, 1] },
  { c: [12, 42, -40], r: 17, n: 9, species: [2, 2, 0, 2] },
  { c: [-22, 36, -18], r: 12, n: 8, species: [3, 3, 0, 1] },
];

const ROWS = 6;

export function createJellyfish(
  disposer: Disposer,
  noise: Noise,
  heightAt: (x: number, z: number) => number,
): JellyfishSystem {
  const group = new THREE.Group();
  group.name = 'jellyfish';

  // Interleave gardens so any prefix of the list is a balanced population.
  const order: { garden: Garden; species: number }[] = [];
  const maxN = Math.max(...GARDENS.map((g) => g.n));
  for (let k = 0; k < maxN; k++) {
    for (const g of GARDENS) {
      if (k < g.n) order.push({ garden: g, species: g.species[k % g.species.length] });
    }
  }
  const MAX = order.length;

  const pos = new Float32Array(MAX * 3);
  const up = new Float32Array(MAX * 3);
  const right = new Float32Array(MAX * 3);
  const vel = new Float32Array(MAX * 3);
  const home = new Float32Array(MAX * 3);
  const seed = new Float32Array(MAX);
  const phase = new Float32Array(MAX);
  const speciesIdx = new Uint8Array(MAX);

  for (let i = 0; i < MAX; i++) {
    const { garden, species } = order[i];
    speciesIdx[i] = species;
    // Random point in the garden sphere, kept above the seabed.
    let x = 0;
    let y = 0;
    let z = 0;
    for (let tries = 0; tries < 10; tries++) {
      const u = noise.rand() * 2 - 1;
      const a = noise.rand() * Math.PI * 2;
      const rr = Math.cbrt(noise.rand()) * garden.r;
      const s = Math.sqrt(1 - u * u);
      x = garden.c[0] + s * Math.cos(a) * rr;
      y = garden.c[1] + u * rr * 0.7;
      z = garden.c[2] + s * Math.sin(a) * rr;
      if (y > heightAt(x, z) + 7) break;
    }
    pos.set([x, y, z], i * 3);
    home.set([x, y, z], i * 3);
    const a = noise.rand() * Math.PI * 2;
    up.set([Math.cos(a) * 0.35, 0.93, Math.sin(a) * 0.35], i * 3);
    right.set([1, 0, 0], i * 3);
    seed[i] = noise.rand() * 100;
    phase[i] = noise.rand() * Math.PI * 2;
  }

  const data = new Float32Array(MAX * ROWS * 4);
  const tex = new THREE.DataTexture(data, MAX, ROWS, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  disposer.track(tex);

  const writeStatic = (i: number) => {
    const sp = JELLY_SPECIES[speciesIdx[i]];
    const base = (i + 2 * MAX) * 4; // row 2: vel + speed
    data[base + 3] = sp.pulseSpeed;
    const r3 = (i + 3 * MAX) * 4;
    data[r3] = sp.color[0];
    data[r3 + 1] = sp.color[1];
    data[r3 + 2] = sp.color[2];
    data[r3 + 3] = sp.glow;
    const r4 = (i + 4 * MAX) * 4;
    data[r4] = sp.height;
    data[r4 + 1] = sp.flare;
    data[r4 + 2] = sp.stripes;
    data[r4 + 3] = sp.tentacleLen;
  };
  for (let i = 0; i < MAX; i++) writeStatic(i);

  const uniforms = {
    ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uGlow'),
    uJelly: { value: tex },
  };

  const commonVertex = /* glsl */ `
    uniform sampler2D uJelly;
    uniform float uTime;
    attribute float aIndex;
    ${GLSL_PULSE}
    vec4 jrow(int row){ return texelFetch(uJelly, ivec2(int(aIndex + 0.5), row), 0); }
  `;

  // ------------------------------------------------------------------ bells
  const bellProfile: THREE.Vector2[] = [];
  const STEPS = 16;
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    bellProfile.push(new THREE.Vector2(Math.sin(t * 1.72), 0.6 * Math.cos(t * 1.72)));
  }
  const bellBase = new THREE.LatheGeometry(bellProfile, 32);
  const bellGeo = new THREE.InstancedBufferGeometry();
  bellGeo.index = bellBase.index;
  bellGeo.setAttribute('position', bellBase.attributes.position);
  bellGeo.setAttribute('normal', bellBase.attributes.normal);
  const bellIndex = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
  for (let i = 0; i < MAX; i++) bellIndex.setX(i, i);
  bellGeo.setAttribute('aIndex', bellIndex);
  bellGeo.instanceCount = MAX;
  bellGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

  const bellMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
        ${GLSL_SAFE}
      ${commonVertex}
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vColor;
      varying float vT;
      varying float vAng;
      varying float vPulse;
      varying float vDist;
      varying float vGlow;
      varying float vStripes;
      void main(){
        vec4 r0 = jrow(0);
        vec4 r1 = jrow(1);
        vec4 r2 = jrow(2);
        vec4 r3 = jrow(3);
        vec4 r4 = jrow(4);
        vec3 right = jrow(5).xyz;
        float ph = uTime * r2.w + r1.w;
        float t = clamp((0.6 - position.y) / 0.689, 0.0, 1.0);
        float pulse = jellyPulse(ph - t * 1.4);
        vec3 p = position;
        float squeeze = 1.0 - 0.3 * pulse * t * t;
        p.xz *= squeeze * (1.0 + r4.y * t * t);
        p.y = p.y * r4.x - 0.17 * pulse * t * t * r4.x;
        float ang = (abs(position.x) + abs(position.z) > 1e-5) ? atan(position.z, position.x) : 0.0;
        p.xz *= 1.0 + sin(ph * 0.5 + ang * 3.0) * 0.035 * t;
        p *= r0.w;
        vec3 up = snorm(r1.xyz);
        vec3 fwd = cross(up, right);
        vec3 world = r0.xyz + right * p.x + up * p.y + fwd * p.z;
        vec3 n = normal;
        n.xz /= squeeze;
        vN = snorm(right * n.x + up * n.y + fwd * n.z);
        vV = snorm(cameraPosition - world);
        vColor = r3.rgb;
        vGlow = r3.a;
        vT = t;
        vAng = ang;
        vPulse = pulse;
        vStripes = r4.z;
        vec4 mv = viewMatrix * vec4(world, 1.0);
        vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
      ${GLSL_FOG}
      uniform float uGlow;
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vColor;
      varying float vT;
      varying float vAng;
      varying float vPulse;
      varying float vDist;
      varying float vGlow;
      varying float vStripes;
      void main(){
        float ndv = clamp(abs(dot(snorm(vN), snorm(vV))), 0.0, 1.0);
        float fres = spow(1.0 - ndv, 2.2);
        float canals = spow(abs(cos(vAng * vStripes * 0.5)), 10.0) * smoothstep(0.12, 0.9, vT);
        float rim = smoothstep(0.8, 1.0, vT);
        float clover = spow(abs(cos(vAng * 2.0)), 3.0) * (1.0 - smoothstep(0.14, 0.46, vT)) * smoothstep(0.02, 0.1, vT);
        float body = 0.08 + 0.85 * fres + 0.5 * canals + 0.85 * rim + 1.25 * clover;
        vec3 col = vColor * body * (0.85 + 0.4 * vPulse) * vGlow * (0.34 + 0.2 * uGlow);
        col *= 1.0 - fogFactor(vDist);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const bells = new THREE.Mesh(bellGeo, bellMat);
  bells.name = 'jelly-bells';
  bells.frustumCulled = false;
  bells.renderOrder = 5;
  group.add(bells);

  // -------------------------------------------------------------- tentacles
  const tentBase = new THREE.CylinderGeometry(1, 1, 1, 5, 14, true);
  tentBase.translate(0, -0.5, 0);
  const tentGeo = new THREE.InstancedBufferGeometry();
  tentGeo.index = tentBase.index;
  tentGeo.setAttribute('position', tentBase.attributes.position);

  const tentIndex: number[] = [];
  const tentAttr: number[] = [];
  const kindAttr: number[] = [];
  const prefix = new Uint32Array(MAX + 1);
  for (let i = 0; i < MAX; i++) {
    prefix[i] = tentIndex.length;
    const sp = JELLY_SPECIES[speciesIdx[i]];
    for (let k = 0; k < sp.tentacles; k++) {
      const jitter = (noise.rand() - 0.5) * 0.5;
      tentIndex.push(i);
      tentAttr.push(((k + jitter * 0.3) / sp.tentacles) * Math.PI * 2, 1.0, 0.8 + noise.rand() * 0.45, noise.rand() * 6.28);
      kindAttr.push(0.022, 0);
    }
    for (let k = 0; k < sp.arms; k++) {
      tentIndex.push(i);
      tentAttr.push(((k + 0.5) / sp.arms) * Math.PI * 2, 0.28, 0.55 + noise.rand() * 0.2, noise.rand() * 6.28);
      kindAttr.push(0.085, 1);
    }
  }
  prefix[MAX] = tentIndex.length;
  const TENTS = tentIndex.length;
  tentGeo.setAttribute('aIndex', new THREE.InstancedBufferAttribute(new Float32Array(tentIndex), 1));
  tentGeo.setAttribute('aTent', new THREE.InstancedBufferAttribute(new Float32Array(tentAttr), 4));
  tentGeo.setAttribute('aKind', new THREE.InstancedBufferAttribute(new Float32Array(kindAttr), 2));
  tentGeo.instanceCount = TENTS;
  tentGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

  const tentMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
        ${GLSL_SAFE}
      ${commonVertex}
      attribute vec4 aTent; // angle, rim fraction, length multiplier, phase offset
      attribute vec2 aKind; // thickness, arm flag
      varying vec3 vColor;
      varying float vS;
      varying float vPh;
      varying float vDist;
      varying float vGlow;
      varying float vArm;
      void main(){
        vec4 r0 = jrow(0);
        vec4 r1 = jrow(1);
        vec4 r2 = jrow(2);
        vec4 r3 = jrow(3);
        vec4 r4 = jrow(4);
        vec3 right = jrow(5).xyz;
        vec3 up = snorm(r1.xyz);
        vec3 fwd = cross(up, right);
        float ph = uTime * r2.w + r1.w;
        float s = -position.y;
        float rimPulse = jellyPulse(ph - 1.4);
        float rimR = r0.w * (1.0 + r4.y) * (1.0 - 0.3 * rimPulse) * aTent.y;
        vec3 radialDir = right * cos(aTent.x) + fwd * sin(aTent.x);
        vec3 base = r0.xyz + radialDir * rimR + up * ((-0.089 - 0.17 * rimPulse) * r4.x);
        float len = aTent.z * r4.w * r0.w;
        vec3 lag = -r2.xyz * (s * s) * 0.55;
        float amp = mix(0.2, 0.3, aKind.y);
        float w1 = sin(ph * 0.6 - s * 5.2 + aTent.w) * amp * s;
        float w2 = cos(ph * 0.47 - s * 3.9 + aTent.w * 1.7) * amp * 0.85 * s;
        vec3 offset = (right * w1 + fwd * w2) * len;
        float thick = aKind.x * r0.w * mix(1.0, 0.2, s);
        vec3 world = base - up * (s * len) + offset + lag
          + radialDir * position.x * thick + cross(up, radialDir) * position.z * thick;
        vColor = r3.rgb;
        vGlow = r3.a;
        vS = s;
        vPh = ph;
        vArm = aKind.y;
        vec4 mv = viewMatrix * vec4(world, 1.0);
        vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
      ${GLSL_FOG}
      uniform float uGlow;
      varying vec3 vColor;
      varying float vS;
      varying float vPh;
      varying float vDist;
      varying float vGlow;
      varying float vArm;
      void main(){
        float beads = spow(0.5 + 0.5 * sin(vS * mix(46.0, 20.0, vArm) - vPh * 3.0), 8.0);
        float core = 1.0 - vS * 0.65;
        float body = mix(0.2 + 0.45 * core + 1.5 * beads, 0.42 + 0.5 * core + 0.7 * beads, vArm);
        vec3 col = vColor * body * vGlow * (0.34 + 0.2 * uGlow) * (1.0 - vS * 0.35);
        col *= 1.0 - fogFactor(vDist);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const tentacles = new THREE.Mesh(tentGeo, tentMat);
  tentacles.name = 'jelly-tentacles';
  tentacles.frustumCulled = false;
  tentacles.renderOrder = 5;
  group.add(tentacles);

  // ------------------------------------------------------------------ halos
  const haloBase = new THREE.PlaneGeometry(1, 1);
  const haloGeo = new THREE.InstancedBufferGeometry();
  haloGeo.index = haloBase.index;
  haloGeo.setAttribute('position', haloBase.attributes.position);
  haloGeo.setAttribute('uv', haloBase.attributes.uv);
  haloGeo.setAttribute('aIndex', bellIndex);
  haloGeo.instanceCount = MAX;
  haloGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  const haloMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
        ${GLSL_SAFE}
      ${commonVertex}
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vI;
      varying float vDist;
      void main(){
        vec4 r0 = jrow(0);
        vec4 r1 = jrow(1);
        vec4 r2 = jrow(2);
        vec4 r3 = jrow(3);
        float ph = uTime * r2.w + r1.w;
        vec3 center = r0.xyz + snorm(r1.xyz) * (0.25 * r0.w);
        vec4 mv = viewMatrix * vec4(center, 1.0);
        float dist = length(mv.xyz);
        mv.xy += position.xy * r0.w * 5.2;
        vUv = uv;
        vColor = r3.rgb;
        vI = r3.a * (0.75 + 0.25 * jellyPulse(ph));
        vDist = dist;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
      ${GLSL_FOG}
      uniform float uGlow;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vI;
      varying float vDist;
      void main(){
        float d = length(vUv - 0.5) * 2.0;
        float a = exp(-d * d * 5.0) * (1.0 - smoothstep(0.7, 1.0, d));
        vec3 col = vColor * a * 0.07 * vI * (0.5 + 0.35 * uGlow);
        col *= 1.0 - fogFactor(vDist);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const halos = new THREE.Mesh(haloGeo, haloMat);
  halos.name = 'jelly-halos';
  halos.frustumCulled = false;
  halos.renderOrder = 4;
  group.add(halos);

  disposer.trackObject(group);

  // ------------------------------------------------------------------- state
  let count = MAX;
  let focus = -1;
  const domeC = new THREE.Vector3(0, 14.9, 0);
  const v = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  const writeDynamic = (i: number) => {
    const i3 = i * 3;
    const r0 = i * 4;
    data[r0] = pos[i3];
    data[r0 + 1] = pos[i3 + 1];
    data[r0 + 2] = pos[i3 + 2];
    data[r0 + 3] = JELLY_SPECIES[speciesIdx[i]].scale;
    const r1 = (i + MAX) * 4;
    data[r1] = up[i3];
    data[r1 + 1] = up[i3 + 1];
    data[r1 + 2] = up[i3 + 2];
    data[r1 + 3] = phase[i];
    const r2 = (i + 2 * MAX) * 4;
    data[r2] = vel[i3];
    data[r2 + 1] = vel[i3 + 1];
    data[r2 + 2] = vel[i3 + 2];
    const r3 = (i + 3 * MAX) * 4;
    const sp = JELLY_SPECIES[speciesIdx[i]];
    data[r3 + 3] = sp.glow * (i === focus ? 1.9 : focus >= 0 ? 0.7 : 1);
    const r5 = (i + 5 * MAX) * 4;
    data[r5] = right[i3];
    data[r5 + 1] = right[i3 + 1];
    data[r5 + 2] = right[i3 + 2];
  };
  for (let i = 0; i < MAX; i++) writeDynamic(i);
  tex.needsUpdate = true;

  const system: JellyfishSystem = {
    group,
    maxCount: MAX,
    getCount: () => count,
    setCount: (n: number) => {
      count = Math.max(1, Math.min(MAX, Math.round(n)));
      bellGeo.instanceCount = count;
      haloGeo.instanceCount = count;
      tentGeo.instanceCount = prefix[count];
      if (focus >= count) focus = -1;
    },
    speciesOf: (i: number) => JELLY_SPECIES[speciesIdx[i]],
    getCenter: (i: number, out: THREE.Vector3) => {
      const i3 = i * 3;
      return out.set(pos[i3], pos[i3 + 1], pos[i3 + 2]);
    },
    getRadius: (i: number) => JELLY_SPECIES[speciesIdx[i]].scale,
    pick: (ray: THREE.Ray, slack = 1) => {
      let best = -1;
      let bestT = Infinity;
      for (let i = 0; i < count; i++) {
        const sp = JELLY_SPECIES[speciesIdx[i]];
        const i3 = i * 3;
        v.set(
          pos[i3] + up[i3] * 0.3 * sp.scale,
          pos[i3 + 1] + up[i3 + 1] * 0.3 * sp.scale,
          pos[i3 + 2] + up[i3 + 2] * 0.3 * sp.scale,
        );
        const r = sp.scale * 1.2 * slack;
        const d2 = ray.direction.distanceToSquared(v);
        const tca = tmp.copy(v).sub(ray.origin).dot(ray.direction);
        if (d2 > r * r) continue;
        const thc = Math.sqrt(r * r - d2);
        const t0 = tca - thc;
        const t = t0 > 0 ? t0 : tca + thc;
        if (t > 0 && t < bestT) {
          bestT = t;
          best = i;
        }
      }
      return best;
    },
    setFocus: (i: number) => {
      focus = i;
    },
    update: (dt: number, t: number) => {
      const k = Math.min(1, dt * 0.9);
      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        const sp = JELLY_SPECIES[speciesIdx[i]];
        const s = seed[i];
        // Slow wandering direction from 3D noise, biased upward and toward home.
        let dx = noise.n3(s, t * 0.06, 0.3);
        let dy = noise.n3(s + 7.1, t * 0.06, 3.1) * 0.55 + 0.22;
        let dz = noise.n3(s + 13.7, t * 0.06, 9.7);
        const hx = home[i3] - pos[i3];
        const hy = home[i3 + 1] - pos[i3 + 1];
        const hz = home[i3 + 2] - pos[i3 + 2];
        const hd = Math.hypot(hx, hy, hz);
        const roam = 6 + sp.scale * 2.5;
        if (hd > roam) {
          const pull = (hd - roam) * 0.22;
          dx += (hx / hd) * pull;
          dy += (hy / hd) * pull;
          dz += (hz / hd) * pull;
        }
        // Stay clear of the dome and the seabed.
        const cx = pos[i3] - domeC.x;
        const cy = pos[i3 + 1] - domeC.y;
        const cz = pos[i3 + 2] - domeC.z;
        const cd = Math.hypot(cx, cy, cz);
        if (cd < 29) {
          const push = (29 - cd) * 0.3;
          dx += (cx / cd) * push;
          dy += (cy / cd) * push;
          dz += (cz / cd) * push;
        }
        const floor = heightAt(pos[i3], pos[i3 + 2]) + 7;
        if (pos[i3 + 1] < floor) dy += (floor - pos[i3 + 1]) * 0.25;

        const dl = Math.hypot(dx, dy, dz) || 1;
        let ux = up[i3] + (dx / dl - up[i3]) * k;
        let uy = up[i3 + 1] + (dy / dl - up[i3 + 1]) * k;
        let uz = up[i3 + 2] + (dz / dl - up[i3 + 2]) * k;
        const ul = Math.hypot(ux, uy, uz) || 1;
        ux /= ul; uy /= ul; uz /= ul;
        up[i3] = ux; up[i3 + 1] = uy; up[i3 + 2] = uz;

        // Parallel-transport the frame so the tentacles never snap.
        let rx = right[i3] - ux * (right[i3] * ux + right[i3 + 1] * uy + right[i3 + 2] * uz);
        let ry = right[i3 + 1] - uy * (right[i3] * ux + right[i3 + 1] * uy + right[i3 + 2] * uz);
        let rz = right[i3 + 2] - uz * (right[i3] * ux + right[i3 + 1] * uy + right[i3 + 2] * uz);
        const rl = Math.hypot(rx, ry, rz) || 1;
        rx /= rl; ry /= rl; rz /= rl;
        right[i3] = rx; right[i3 + 1] = ry; right[i3 + 2] = rz;

        const ph = t * sp.pulseSpeed + phase[i];
        const speed = (0.35 + 1.7 * jellyPulse(ph - 0.7)) * (0.75 + 0.35 * sp.scale);
        const vx = ux * speed;
        const vy = uy * speed;
        const vz = uz * speed;
        vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
        pos[i3] += vx * dt;
        pos[i3 + 1] += vy * dt;
        pos[i3 + 2] += vz * dt;
        writeDynamic(i);
      }
      tex.needsUpdate = true;
    },
  };
  return system;
}
