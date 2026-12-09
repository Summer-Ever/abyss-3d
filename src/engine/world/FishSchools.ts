import * as THREE from 'three';
import { GLSL_FOG, GLSL_SAFE, pickShared, type Disposer } from '../core/shared';
import type { Noise } from '../core/noise';
import { FISH_SPECIES } from '../../data/species';

export interface FishSystem {
  group: THREE.Group;
  schoolCount: number;
  setDensity: (k: number) => void;
  leaderPos: (school: number, out: THREE.Vector3) => THREE.Vector3;
  pick: (ray: THREE.Ray) => number;
  /** Radius of the bait ball around the leader, for framing. */
  radiusOf: (school: number) => number;
  update: (dt: number, t: number, camPos: THREE.Vector3) => void;
}

function buildFishGeometry(): THREE.BufferGeometry {
  const N = 11;
  const R = 8;
  const positions: number[] = [];
  const indices: number[] = [];
  const zAt = (k: number) => 1 - (k / N) * 1.72;
  const profile = (u: number) => {
    const h = 0.32 * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.55)), 0.9) + 0.032;
    return [h, h * 0.44];
  };
  for (let k = 0; k <= N; k++) {
    const u = k / N;
    const [h, w] = profile(u);
    const z = zAt(k);
    for (let j = 0; j < R; j++) {
      const a = (j / R) * Math.PI * 2;
      positions.push(Math.cos(a) * w, Math.sin(a) * h, z);
    }
  }
  for (let k = 0; k < N; k++) {
    for (let j = 0; j < R; j++) {
      const a = k * R + j;
      const b = k * R + ((j + 1) % R);
      const c = (k + 1) * R + j;
      const d = (k + 1) * R + ((j + 1) % R);
      indices.push(a, c, b, b, c, d);
    }
  }
  // Tail fin, dorsal fin, pectoral fins as flat triangles.
  const tri = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) => {
    const base = positions.length / 3;
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    indices.push(base, base + 1, base + 2);
  };
  tri(0, 0.05, -0.7, 0, 0.4, -1.14, 0, -0.4, -1.14);
  tri(0, 0.3, 0.28, 0, 0.56, -0.12, 0, 0.27, -0.36);
  tri(0.1, -0.02, 0.42, 0.34, -0.12, 0.1, 0.1, -0.06, 0.16);
  tri(-0.1, -0.02, 0.42, -0.34, -0.12, 0.1, -0.1, -0.06, 0.16);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const SCHOOL_PATHS: [number, number, number][][] = [
  [[38, 16, 10], [26, 20, 34], [-8, 17, 44], [-40, 19, 26], [-46, 22, -8], [-22, 18, -40], [16, 15, -44], [42, 14, -18]],
  [[20, 33, 18], [-12, 37, 26], [-34, 29, 22], [-30, 25, -6], [0, 35, -22], [26, 31, -10]],
  [[70, 26, 30], [30, 34, 70], [-40, 30, 60], [-80, 24, 0], [-50, 28, -60], [10, 36, -75], [70, 30, -40]],
];
const SCHOOL_SPEED = [3.3, 2.6, 4.0];

export function createFishSchools(
  disposer: Disposer,
  noise: Noise,
  heightAt: (x: number, z: number) => number,
): FishSystem {
  const group = new THREE.Group();
  group.name = 'fish';
  const geo = disposer.track(buildFishGeometry());
  const domeC = new THREE.Vector3(0, 14.9, 0);

  const schools = FISH_SPECIES.map((sp, si) => {
    const n = sp.count;
    const pos = new Float32Array(n * 3);
    const vel = new Float32Array(n * 3);
    const phase = new Float32Array(n);
    const speedAttr = new Float32Array(n);
    const curve = new THREE.CatmullRomCurve3(
      SCHOOL_PATHS[si].map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      true,
      'catmullrom',
      0.5,
    );
    const len = curve.getLength();
    for (let i = 0; i < n; i++) {
      const p = curve.getPointAt(noise.rand());
      pos.set([p.x + (noise.rand() - 0.5) * 9, p.y + (noise.rand() - 0.5) * 6, p.z + (noise.rand() - 0.5) * 9], i * 3);
      const a = noise.rand() * Math.PI * 2;
      vel.set([Math.cos(a) * 2, 0, Math.sin(a) * 2], i * 3);
      phase[i] = noise.rand() * 6.28;
      speedAttr[i] = (6.5 + noise.rand() * 3.5) * (0.7 + sp.size * 0.6);
    }

    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    geo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(speedAttr, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uDay', 'uGlow', 'uSunDir', 'uSunColor', 'uAmbient'),
        uBack: { value: new THREE.Color(...sp.back) },
        uBelly: { value: new THREE.Color(...sp.belly) },
        uGlowCol: { value: new THREE.Color(...sp.glow) },
      },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        attribute float aPhase;
        attribute float aSpeed;
        uniform float uTime;
        varying vec3 vN;
        varying vec3 vW;
        varying vec3 vL;
        varying float vDist;
        void main(){
          vec3 p = position;
          float tail = 1.0 - smoothstep(-1.1, 0.45, p.z);
          p.x += sin(uTime * aSpeed + aPhase + p.z * 2.4) * 0.17 * tail;
          vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0);
          vN = snorm(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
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
        uniform vec3 uBack;
        uniform vec3 uBelly;
        uniform vec3 uGlowCol;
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
          vec3 V = snorm(cameraPosition - vW);
          float ndl = max(dot(N, uSunDir), 0.0);
          vec3 albedo = mix(uBelly, uBack, smoothstep(-0.25, 0.3, vL.y));
          vec3 toS = vec3(0.0, 16.0, 0.0) - vW;
          float ds = max(length(toS), 1e-3);
          float station = max(dot(N, toS / ds), 0.0) * 160.0 / (ds * ds + 80.0);
          vec3 light = uAmbient + uSunColor * ndl * uDay + vec3(0.2, 0.85, 1.0) * station;
          float rim = spow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
          vec3 col = albedo * light + vec3(0.2, 0.55, 0.75) * rim * 0.3;
          float line = (1.0 - smoothstep(0.0, 0.06, abs(vL.y + 0.03))) * smoothstep(-0.75, -0.2, vL.z) * (1.0 - smoothstep(0.6, 1.0, vL.z));
          float dots = 0.5 + 0.5 * sin(vL.z * 26.0);
          col += uGlowCol * line * dots * (0.45 + 1.3 * uGlow);
          col = mix(col, uFogColor, fogFactor(vDist));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    mesh.name = `fish-${sp.id}`;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    group.add(mesh);
    disposer.track(mat);

    return { n, pos, vel, curve, len, mesh, leader: new THREE.Vector3(), active: n, size: sp.size };
  });

  disposer.trackObject(group);

  const m = new THREE.Matrix4();
  const leader = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  const system: FishSystem = {
    group,
    schoolCount: schools.length,
    setDensity: (k: number) => {
      schools.forEach((s) => {
        s.active = Math.max(8, Math.round(s.n * Math.min(1, k)));
        s.mesh.count = s.active;
      });
    },
    leaderPos: (school: number, out: THREE.Vector3) => out.copy(schools[school].leader),
    radiusOf: (school: number) => 6 + schools[school].size * 3,
    pick: (ray: THREE.Ray) => {
      let best = -1;
      let bestT = Infinity;
      schools.forEach((s, i) => {
        const r = 7.5;
        const d2 = ray.direction.distanceToSquared(s.leader);
        if (d2 > r * r) return;
        const tca = tmp.copy(s.leader).sub(ray.origin).dot(ray.direction);
        if (tca > 0 && tca < bestT) {
          bestT = tca;
          best = i;
        }
      });
      return best;
    },
    update: (dt: number, t: number, camPos: THREE.Vector3) => {
      const step = Math.min(dt, 0.033);
      schools.forEach((s, si) => {
        const { pos, vel, active, size } = s;
        const maxSpeed = SCHOOL_SPEED[si] * 1.5;
        const minSpeed = SCHOOL_SPEED[si] * 0.55;
        const perc = 3.2 + size * 2.2;
        const perc2 = perc * perc;
        const sepR = 0.75 + size * 0.75;
        const sepR2 = sepR * sepR;

        s.curve.getPointAt(((t * SCHOOL_SPEED[si]) / s.len) % 1, leader);
        leader.x += noise.n2(t * 0.11, si * 7.7) * 5;
        leader.y += noise.n2(t * 0.13, si * 3.1 + 20) * 3;
        leader.z += noise.n2(t * 0.1, si * 5.3 + 40) * 5;
        s.leader.copy(leader);

        for (let i = 0; i < active; i++) {
          const i3 = i * 3;
          const px = pos[i3];
          const py = pos[i3 + 1];
          const pz = pos[i3 + 2];
          let sx = 0, sy = 0, sz = 0;
          let ax = 0, ay = 0, az = 0;
          let cx = 0, cy = 0, cz = 0;
          let cnt = 0;
          for (let j = 0; j < active; j++) {
            if (j === i) continue;
            const j3 = j * 3;
            const dx = pos[j3] - px;
            const dy = pos[j3 + 1] - py;
            const dz = pos[j3 + 2] - pz;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > perc2 || d2 < 1e-6) continue;
            cnt++;
            ax += vel[j3]; ay += vel[j3 + 1]; az += vel[j3 + 2];
            cx += dx; cy += dy; cz += dz;
            if (d2 < sepR2) {
              const inv = 1 / d2;
              sx -= dx * inv; sy -= dy * inv; sz -= dz * inv;
            }
          }
          let fx = sx * 2.4;
          let fy = sy * 2.4;
          let fz = sz * 2.4;
          if (cnt > 0) {
            const inv = 1 / cnt;
            fx += (ax * inv - vel[i3]) * 1.3 + cx * inv * 0.45;
            fy += (ay * inv - vel[i3 + 1]) * 1.3 + cy * inv * 0.45;
            fz += (az * inv - vel[i3 + 2]) * 1.3 + cz * inv * 0.45;
          }
          const lx = leader.x - px;
          const ly = leader.y - py;
          const lz = leader.z - pz;
          const ld = Math.hypot(lx, ly, lz) || 1;
          const pull = Math.min(1.6, 0.18 + ld * 0.045);
          fx += (lx / ld) * pull * 2.2;
          fy += (ly / ld) * pull * 2.2;
          fz += (lz / ld) * pull * 2.2;

          // Obstacles: the dome, the seabed and the camera.
          const ox = px - domeC.x;
          const oy = py - domeC.y;
          const oz = pz - domeC.z;
          const od = Math.hypot(ox, oy, oz);
          if (od < 27) {
            const k = ((27 - od) / 27) * 26;
            fx += (ox / od) * k; fy += (oy / od) * k; fz += (oz / od) * k;
          }
          const floor = heightAt(px, pz) + 2.6;
          if (py < floor) fy += (floor - py) * 6;
          const kx = px - camPos.x;
          const ky = py - camPos.y;
          const kz = pz - camPos.z;
          const kd2 = kx * kx + ky * ky + kz * kz;
          if (kd2 < 121) {
            const kd = Math.sqrt(kd2) || 1;
            const k = ((11 - kd) / 11) * 22;
            fx += (kx / kd) * k; fy += (ky / kd) * k; fz += (kz / kd) * k;
          }

          let vx = vel[i3] + fx * step;
          let vy = vel[i3 + 1] + fy * step;
          let vz = vel[i3 + 2] + fz * step;
          const sp = Math.hypot(vx, vy, vz) || 1;
          const target = Math.min(maxSpeed, Math.max(minSpeed, sp));
          vx = (vx / sp) * target; vy = (vy / sp) * target; vz = (vz / sp) * target;
          // Keep the school from climbing or diving too steeply.
          vy *= 0.985;
          vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
          pos[i3] = px + vx * step;
          pos[i3 + 1] = py + vy * step;
          pos[i3 + 2] = pz + vz * step;

          // Basis from velocity: +Z nose, +Y up.
          const hl = Math.hypot(vx, vz) || 1e-4;
          const rx = vz / hl;
          const rz = -vx / hl;
          const ux = (vy * rz) / target;
          const uy = (vz * rx - vx * rz) / target;
          const uz = (-vy * rx) / target;
          const k = size * 1.1;
          m.set(
            rx * k, ux * k, (vx / target) * k, pos[i3],
            0, uy * k, (vy / target) * k, pos[i3 + 1],
            rz * k, uz * k, (vz / target) * k, pos[i3 + 2],
            0, 0, 0, 1,
          );
          s.mesh.setMatrixAt(i, m);
        }
        s.mesh.instanceMatrix.needsUpdate = true;
      });
    },
  };
  return system;
}
