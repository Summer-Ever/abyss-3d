import * as THREE from 'three';
import { Batch, lathe } from '../core/Batch';
import { GLSL_FOG, GLSL_NOISE, GLSL_SAFE, pickShared, type Disposer } from '../core/shared';
import { BLINK_BREATH, BLINK_CHASE, BLINK_SHARP, BlinkLights } from './BlinkLights';
import type { BeamSpec } from './Beams';

export const DECK_Y = 6.9;
export const DOME_R = 19;

export interface PickSphere {
  id: string;
  kind: 'station' | 'module' | 'sub';
  label: string;
  center: THREE.Vector3;
  radius: number;
}

export interface StationSystem {
  group: THREE.Group;
  domeCenter: THREE.Vector3;
  anchors: Record<string, THREE.Vector3>;
  pickables: PickSphere[];
  /** Searchlight beams; the engine animates their direction. */
  searchlights: BeamSpec[];
  update: (dt: number, t: number) => void;
  setInteriorBoost: (k: number) => void;
}

function glassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uDay'),
      uTint: { value: new THREE.Color(0x2ad4ff) },
      uOpacity: { value: 1 },
      uBoost: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
        ${GLSL_SAFE}
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vLocal;
      varying float vDist;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vN = snorm(mat3(modelMatrix) * normal);
        vV = snorm(cameraPosition - w.xyz);
        vLocal = position;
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
      uniform float uDay;
      uniform float uOpacity;
      uniform float uBoost;
      uniform vec3 uTint;
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vLocal;
      varying float vDist;
      void main(){
        vec3 N = snorm(vN);
        if (!gl_FrontFacing) N = -N;
        vec3 V = snorm(vV);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fres = spow(1.0 - ndv, 3.0);
        vec3 R = reflect(-V, N);
        float sky = smoothstep(-0.3, 0.9, R.y);
        vec3 env = mix(vec3(0.0, 0.015, 0.04), vec3(0.05, 0.3, 0.44), sky) * (0.3 + 0.7 * uDay);
        float sheen = fbm2(vLocal.xz * 0.3 + vec2(uTime * 0.04, vLocal.y * 0.25 - uTime * 0.03));
        sheen = smoothstep(0.52, 0.9, sheen);
        float scan = smoothstep(0.992, 1.0, sin(vLocal.y * 0.75 - uTime * 0.7) * 0.5 + 0.5);
        vec3 col = uTint * (0.025 + fres * 0.42) + env * (0.06 + fres * 0.95);
        col += vec3(0.3, 0.9, 1.0) * (sheen * 0.22 * fres + scan * (0.25 + 0.5 * uBoost));
        float alpha = clamp(0.03 + fres * 0.6 + sheen * 0.1 * fres + scan * 0.2, 0.0, 1.0) * uOpacity;
        col *= 1.0 - fogFactor(vDist);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function buildGeodesicFrame(R: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const ico = new THREE.IcosahedronGeometry(1, 3);
  const pos = ico.attributes.position;
  const verts: THREE.Vector3[] = [];
  const map = new Map<string, number>();
  const tri: number[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`;
    let idx = map.get(k);
    if (idx === undefined) {
      idx = verts.length;
      verts.push(v.clone());
      map.set(k, idx);
    }
    tri.push(idx);
  }
  ico.dispose();

  const edges = new Map<string, [number, number]>();
  for (let i = 0; i < tri.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tri[i + e];
      const b = tri[i + ((e + 1) % 3)];
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      if (!edges.has(k)) edges.set(k, [a, b]);
    }
  }
  // Vertices below the equator are snapped onto the base circle so the frame closes cleanly.
  const P = verts.map((p) => {
    if (p.y < 0) {
      const l = Math.hypot(p.x, p.z) || 1;
      return new THREE.Vector3(p.x / l, 0, p.z / l);
    }
    return p.clone();
  });
  const kept: [THREE.Vector3, THREE.Vector3][] = [];
  for (const [a, b] of edges.values()) {
    if (verts[a].y < -1e-4 && verts[b].y < -1e-4) continue;
    kept.push([P[a], P[b]]);
  }

  const cyl = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
  const struts = new THREE.InstancedMesh(cyl, mat, kept.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const mid = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const s = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  kept.forEach(([a, b], i) => {
    dir.copy(b).sub(a);
    const len = dir.length() * R;
    dir.normalize();
    q.setFromUnitVectors(up, dir);
    mid.copy(a).add(b).multiplyScalar(0.5 * R);
    m.compose(mid, q, s.set(0.085, len, 0.085));
    struts.setMatrixAt(i, m);
  });
  struts.instanceMatrix.needsUpdate = true;
  struts.computeBoundingSphere();
  struts.name = 'dome-frame';
  g.add(struts);

  const nodeGeo = new THREE.SphereGeometry(1, 8, 6);
  const nodes = verts.filter((p) => p.y >= -1e-4);
  const nodeMesh = new THREE.InstancedMesh(nodeGeo, mat, nodes.length);
  nodes.forEach((p, i) => {
    m.makeScale(0.17, 0.17, 0.17).setPosition(p.x * R, p.y * R, p.z * R);
    nodeMesh.setMatrixAt(i, m);
  });
  nodeMesh.instanceMatrix.needsUpdate = true;
  nodeMesh.computeBoundingSphere();
  nodeMesh.name = 'dome-nodes';
  g.add(nodeMesh);
  return g;
}

export function createStation(
  disposer: Disposer,
  heightAt: (x: number, z: number) => number,
  lights: BlinkLights,
): StationSystem {
  const group = new THREE.Group();
  group.name = 'station';

  const M = {
    hull: new THREE.MeshStandardMaterial({ color: 0x1a2732, metalness: 0.86, roughness: 0.44 }),
    hullLight: new THREE.MeshStandardMaterial({ color: 0x6f8798, metalness: 0.92, roughness: 0.3 }),
    panel: new THREE.MeshStandardMaterial({ color: 0x0e1820, metalness: 0.62, roughness: 0.6 }),
    floor: new THREE.MeshStandardMaterial({ color: 0x16222d, metalness: 0.75, roughness: 0.5 }),
    dish: new THREE.MeshStandardMaterial({ color: 0x7f97a8, metalness: 0.9, roughness: 0.34, side: THREE.DoubleSide }),
    cyan: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 1.15, 1.5) }),
    cyanSoft: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.62, 0.8) }),
    white: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.62, 0.95, 1.1) }),
    green: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 1.2, 0.5) }),
    greenSoft: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.08, 0.7, 0.3) }),
    core: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.5, 1.9) }),
    glass: glassMaterial(),
  };
  Object.values(M).forEach((m) => disposer.track(m));

  const batch = new Batch();
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const polar = (a: number, r: number, y: number) => V(Math.cos(a) * r, y, Math.sin(a) * r);

  // ------------------------------------------------------------ foundation
  batch.add(
    lathe([[0, 4.9], [17.5, 4.9], [20.6, 5.5], [21.4, 6.1], [21.4, 6.5], [20.7, DECK_Y], [0, DECK_Y]], 80),
    M.hull,
  );
  batch.add(lathe([[0, 0.7], [3.0, 0.7], [4.6, 1.7], [5.3, 3.4], [6.2, 4.95], [0, 4.95]], 40), M.panel);
  batch.add(new THREE.TorusGeometry(4.75, 0.09, 8, 64), M.cyan, [0, 1.75, 0], [Math.PI / 2, 0, 0]);
  batch.add(new THREE.CylinderGeometry(2.5, 2.5, 0.06, 40), M.cyan, [0, 0.68, 0]);
  batch.add(new THREE.TorusGeometry(21.45, 0.07, 6, 128), M.cyan, [0, 6.32, 0], [Math.PI / 2, 0, 0]);

  const PYLONS = 6;
  for (let i = 0; i < PYLONS; i++) {
    const a = (i / PYLONS) * Math.PI * 2 + Math.PI / 6;
    const top = polar(a, 17.2, 5.3);
    const bottom = polar(a, 20.8, -1.6);
    batch.strut(M.hull, top, bottom, 0.78, 12);
    batch.add(new THREE.CylinderGeometry(2.3, 2.7, 0.8, 20), M.hull, [bottom.x, bottom.y + 0.4, bottom.z]);
    batch.add(new THREE.TorusGeometry(0.95, 0.06, 6, 24), M.cyanSoft, [top.x * 0.99 + bottom.x * 0.01, 3.4, top.z * 0.99 + bottom.z * 0.01], [Math.PI / 2, 0, 0]);
    const next = (i + 1) / PYLONS * Math.PI * 2 + Math.PI / 6;
    batch.strut(M.hullLight, polar(a, 19.1, 1.6), polar(next, 19.1, 1.6), 0.16, 6);
    batch.strut(M.hullLight, polar(a, 18.2, 3.6), polar(next, 19.1, 1.6), 0.1, 6);
  }

  // dome base ring + floor light strips
  batch.add(new THREE.TorusGeometry(DOME_R + 0.2, 0.44, 10, 96), M.hull, [0, DECK_Y + 0.12, 0], [Math.PI / 2, 0, 0]);
  batch.add(new THREE.TorusGeometry(DOME_R + 0.72, 0.06, 6, 128), M.cyan, [0, DECK_Y + 0.4, 0], [Math.PI / 2, 0, 0]);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    batch.add(new THREE.BoxGeometry(0.09, 0.04, 6.6), M.cyanSoft, [Math.cos(a) * 8.4, DECK_Y + 0.03, Math.sin(a) * 8.4], [0, Math.PI / 2 - a, 0]);
  }

  // --------------------------------------------------------------- core tower
  const TOWER_H = 14.6;
  batch.add(
    lathe([[0, DECK_Y], [2.5, DECK_Y], [2.5, DECK_Y + 0.5], [1.95, DECK_Y + 1.2], [1.5, DECK_Y + 3], [1.3, DECK_Y + 13.4], [1.75, DECK_Y + 14.1], [1.75, DECK_Y + TOWER_H], [0, DECK_Y + TOWER_H]], 36),
    M.panel,
  );
  [2.6, 6.0, 9.4, 12.6].forEach((h) => {
    batch.add(new THREE.TorusGeometry(1.42, 0.055, 6, 48), M.cyan, [0, DECK_Y + h, 0], [Math.PI / 2, 0, 0]);
  });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    batch.add(new THREE.BoxGeometry(0.07, 9.6, 0.07), M.cyanSoft, [Math.cos(a) * 1.38, DECK_Y + 7.6, Math.sin(a) * 1.38]);
  }
  const coreY = DECK_Y + TOWER_H + 1.75;
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(1.25, 4), M.core);
  core.position.set(0, coreY, 0);
  group.add(core);

  const cage = new THREE.Group();
  cage.position.copy(core.position);
  const cageMat = M.hullLight;
  [0, 1, 2].forEach((i) => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.05, 0.07, 8, 64), cageMat);
    ring.rotation.set(i === 0 ? Math.PI / 2 : 0.5 * i, i * 1.1, 0);
    cage.add(ring);
  });
  group.add(cage);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    batch.strut(M.hullLight, polar(a, 1.4, DECK_Y + TOWER_H - 0.1), polar(a, 0.25, coreY - 1.9), 0.07, 6);
  }

  // ------------------------------------------------------------- ring decks
  const L1 = DECK_Y + 4.5;
  const L2 = DECK_Y + 8.7;
  const deckRing = (inner: number, outer: number, y: number) => {
    batch.add(lathe([[inner, y], [outer, y], [outer, y + 0.28], [inner, y + 0.28], [inner, y]], 72, true), M.floor);
    batch.add(new THREE.TorusGeometry(outer + 0.03, 0.05, 6, 120), M.cyan, [0, y + 0.3, 0], [Math.PI / 2, 0, 0]);
    batch.add(new THREE.TorusGeometry(outer - 0.12, 0.035, 6, 120), M.hullLight, [0, y + 1.25, 0], [Math.PI / 2, 0, 0]);
    const posts = Math.round(outer * 2.2);
    for (let i = 0; i < posts; i++) {
      const a = (i / posts) * Math.PI * 2;
      batch.strut(M.hullLight, polar(a, outer - 0.12, y + 0.28), polar(a, outer - 0.12, y + 1.25), 0.03, 5);
    }
  };
  deckRing(4.2, 13.2, L1);
  deckRing(3.2, 9.4, L2);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    batch.strut(M.hull, polar(a, 1.5, L1 - 0.2), polar(a, 13.2, L1 - 0.2), 0.15, 6);
    batch.strut(M.hull, polar(a + 0.52, 1.5, L2 - 0.2), polar(a + 0.52, 9.4, L2 - 0.2), 0.13, 6);
    batch.strut(M.hullLight, polar(a + 0.26, 12.9, DECK_Y), polar(a + 0.26, 12.9, L1), 0.2, 8);
    batch.strut(M.hullLight, polar(a + 0.26, 9.1, L1 + 0.28), polar(a + 0.26, 9.1, L2), 0.17, 8);
  }

  // ------------------------------------------------------------ lab modules
  const addModule = (a: number, r: number, floorY: number, w: number, h: number, d: number, win: THREE.Material) => {
    const yaw = Math.PI / 2 - a;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    batch.add(new THREE.BoxGeometry(w, h, d), M.panel, [cx, floorY + h / 2, cz], [0, yaw, 0]);
    batch.add(new THREE.BoxGeometry(w + 0.34, 0.13, d + 0.34), M.hullLight, [cx, floorY + h + 0.06, cz], [0, yaw, 0]);
    batch.add(new THREE.BoxGeometry(w + 0.2, 0.16, d + 0.2), M.hull, [cx, floorY + 0.08, cz], [0, yaw, 0]);
    const ox = Math.cos(a) * (d / 2 + 0.015);
    const oz = Math.sin(a) * (d / 2 + 0.015);
    batch.add(new THREE.PlaneGeometry(w * 0.78, h * 0.4), win, [cx + ox, floorY + h * 0.56, cz + oz], [0, yaw, 0]);
    // Side slits
    const tx = -Math.sin(a);
    const tz = Math.cos(a);
    for (const side of [-1, 1]) {
      const sx = cx + tx * side * (w / 2 + 0.015);
      const sz = cz + tz * side * (w / 2 + 0.015);
      batch.add(new THREE.PlaneGeometry(d * 0.6, h * 0.16), win, [sx, floorY + h * 0.62, sz], [0, yaw - side * Math.PI / 2, 0]);
    }
  };
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.52;
    addModule(a, 12.2, DECK_Y, 4.4, 2.7, 3.1, i % 3 === 0 ? M.white : M.cyan);
  }
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.2;
    addModule(a, 9.0, L1 + 0.28, 3.3, 2.3, 2.6, i % 2 === 0 ? M.cyan : M.white);
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.9;
    addModule(a, 6.1, L2 + 0.28, 2.7, 2.0, 2.2, M.white);
  }

  // ------------------------------------------------------------- hydroponics
  const hydroA = 0.0;
  const hydro = polar(hydroA, 13.4, DECK_Y);
  batch.add(new THREE.BoxGeometry(6.2, 0.25, 3.6), M.hull, [hydro.x, DECK_Y + 0.12, hydro.z], [0, Math.PI / 2 - hydroA, 0]);
  for (let i = 0; i < 3; i++) {
    batch.add(new THREE.BoxGeometry(5.2, 0.16, 2.6), M.greenSoft, [hydro.x, DECK_Y + 0.7 + i * 0.85, hydro.z], [0, Math.PI / 2 - hydroA, 0]);
  }
  for (let i = 0; i < 5; i++) {
    const off = (i - 2) * 1.05;
    const tx = -Math.sin(hydroA);
    const tz = Math.cos(hydroA);
    batch.add(new THREE.CylinderGeometry(0.12, 0.2, 1.9, 6), M.green, [hydro.x + tx * off, DECK_Y + 1.5, hydro.z + tz * off]);
  }
  const hydroGeo = new THREE.CylinderGeometry(2.25, 2.25, 6.0, 20, 1, true, 0, Math.PI);
  hydroGeo.rotateZ(Math.PI / 2);
  hydroGeo.rotateX(Math.PI / 2);
  const hydroGlass = new THREE.Mesh(hydroGeo, M.glass);
  hydroGlass.position.set(hydro.x, DECK_Y + 0.25, hydro.z);
  hydroGlass.rotation.y = -hydroA;
  hydroGlass.renderOrder = 3;
  group.add(hydroGlass);
  lights.add([hydro.x, DECK_Y + 3.0, hydro.z], 0x4dff9a, 0.16, 0.35, 0, BLINK_BREATH, 2.0);

  // ------------------------------------------------------------------ ramps
  batch.beam(M.floor, polar(0.8, 15.6, DECK_Y + 0.05), polar(0.8, 9.6, L1 + 0.3), 1.4, 0.14);
  batch.beam(M.floor, polar(0.8 + Math.PI, 15.6, DECK_Y + 0.05), polar(0.8 + Math.PI, 9.6, L1 + 0.3), 1.4, 0.14);
  batch.beam(M.floor, polar(2.4, 11.6, L1 + 0.3), polar(2.4, 6.9, L2 + 0.3), 1.2, 0.14);
  batch.beam(M.floor, polar(2.4 + Math.PI, 11.6, L1 + 0.3), polar(2.4 + Math.PI, 6.9, L2 + 0.3), 1.2, 0.14);

  // ------------------------------------------------------------ docking port
  const dockA = 0.22;
  const dockY = DECK_Y + 1.35;
  batch.add(new THREE.CylinderGeometry(1.7, 1.7, 7.4, 24), M.hull, [Math.cos(dockA) * 24.2, dockY, Math.sin(dockA) * 24.2], [0, -dockA, Math.PI / 2]);
  batch.add(new THREE.TorusGeometry(1.82, 0.09, 8, 40), M.cyan, [Math.cos(dockA) * 27.9, dockY, Math.sin(dockA) * 27.9], [0, Math.PI / 2 - dockA, 0]);
  batch.add(new THREE.TorusGeometry(1.82, 0.06, 8, 40), M.cyanSoft, [Math.cos(dockA) * 24.2, dockY, Math.sin(dockA) * 24.2], [0, Math.PI / 2 - dockA, 0]);
  batch.add(new THREE.CylinderGeometry(1.35, 1.35, 0.05, 24), M.cyanSoft, [Math.cos(dockA) * 27.92, dockY, Math.sin(dockA) * 27.92], [0, -dockA, Math.PI / 2]);
  const dockEnd = polar(dockA, 28.2, dockY);

  // ------------------------------------------------------------ dome + frame
  const dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_R, 72, 36, 0, Math.PI * 2, 0, Math.PI / 2), M.glass);
  dome.position.set(0, DECK_Y, 0);
  dome.renderOrder = 3;
  dome.name = 'dome-glass';
  group.add(dome);

  const frame = buildGeodesicFrame(DOME_R + 0.06, M.hullLight);
  frame.position.set(0, DECK_Y, 0);
  group.add(frame);
  disposer.trackObject(frame);

  // crown ring + mast
  const crownY = DECK_Y + Math.sqrt(DOME_R * DOME_R - 3 * 3);
  batch.add(new THREE.TorusGeometry(3.0, 0.2, 8, 48), M.hull, [0, crownY, 0], [Math.PI / 2, 0, 0]);
  batch.add(new THREE.CylinderGeometry(1.1, 1.5, 0.7, 20), M.hull, [0, crownY + 0.25, 0]);
  const mastTop = DECK_Y + DOME_R + 8.5;
  batch.strut(M.hullLight, V(0, crownY + 0.5, 0), V(0, mastTop, 0), 0.1, 8);
  batch.add(new THREE.BoxGeometry(2.6, 0.06, 0.06), M.hullLight, [0, crownY + 4.4, 0]);
  batch.add(new THREE.BoxGeometry(0.06, 0.06, 1.8), M.hullLight, [0, crownY + 6.2, 0]);
  lights.add([0, mastTop + 0.15, 0], 0x4dff9a, 0.2, 0.55, 0, BLINK_SHARP, 3.2);
  lights.add([0, crownY + 0.75, 0], 0x38e8ff, 0.14, 0.3, 0.4, BLINK_BREATH, 2.4);

  const dish = new THREE.Group();
  dish.position.set(0, crownY + 3.0, 0);
  const dishMesh = new THREE.Mesh(lathe([[0, 0], [0.45, 0.05], [0.9, 0.2], [1.3, 0.45], [1.65, 0.78]], 28), M.dish);
  dishMesh.rotation.x = Math.PI / 2 - 0.35;
  dishMesh.position.set(0, 0, 0.35);
  dish.add(dishMesh);
  const feed = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.1, 6), M.hullLight);
  feed.rotation.x = Math.PI / 2 - 0.35;
  feed.position.set(0, 0.2, 0.85);
  dish.add(feed);
  group.add(dish);

  // rim chase lights
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    lights.add(polar(a, 21.1, 6.55), 0x38e8ff, 0.09, 0.22, i / 36, BLINK_CHASE, 2.2);
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    lights.add(polar(a, 6.4, 4.8), 0x38e8ff, 0.1, 0.4, i / 12, BLINK_CHASE, 1.8);
  }

  // ---------------------------------------------------------------- modules
  const ribGeo = new THREE.TorusGeometry(1.3, 0.1, 6, 20);
  const ribMatrices: THREE.Matrix4[] = [];
  const corridor = (angle: number, end: THREE.Vector3, phase: number) => {
    const start = polar(angle, 20.2, DECK_Y + 1.45);
    const mid1 = start.clone().lerp(end, 0.34);
    const mid2 = start.clone().lerp(end, 0.68);
    mid1.y = Math.max(DECK_Y + 0.9, heightAt(mid1.x, mid1.z) + 3.4);
    mid2.y = Math.max(DECK_Y - 0.4, heightAt(mid2.x, mid2.z) + 3.4);
    const curve = new THREE.CatmullRomCurve3([start, mid1, mid2, end], false, 'catmullrom', 0.5);
    batch.add(new THREE.TubeGeometry(curve, 44, 1.12, 12, false), M.hull);
    // airlock where the corridor meets the dome
    batch.add(new THREE.BoxGeometry(3.6, 3.5, 4.6), M.panel, [Math.cos(angle) * 19.7, DECK_Y + 1.75, Math.sin(angle) * 19.7], [0, Math.PI / 2 - angle, 0]);
    batch.add(new THREE.BoxGeometry(3.7, 0.14, 4.7), M.hullLight, [Math.cos(angle) * 19.7, DECK_Y + 3.55, Math.sin(angle) * 19.7], [0, Math.PI / 2 - angle, 0]);
    const len = curve.getLength();
    const n = Math.floor(len / 3.1);
    const q = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (let i = 1; i < n; i++) {
      const u = i / n;
      const p = curve.getPointAt(u);
      const tan = curve.getTangentAt(u);
      q.setFromUnitVectors(zAxis, tan);
      ribMatrices.push(new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)));
      lights.add([p.x, p.y + 1.3, p.z], 0x38e8ff, 0.07, 0.3, phase + u, BLINK_CHASE, 1.9);
    }
    return curve;
  };

  // Module A — observation pod
  const aA = 2.25;
  const podGround = heightAt(Math.cos(aA) * 50, Math.sin(aA) * 50);
  const podPos = V(Math.cos(aA) * 50, podGround + 7.2, Math.sin(aA) * 50);
  const podYaw = Math.atan2(-Math.cos(aA), -Math.sin(aA));
  batch.add(new THREE.CapsuleGeometry(3.0, 8.5, 8, 22), M.hull, [podPos.x, podPos.y, podPos.z], [0, podYaw, Math.PI / 2]);
  batch.add(new THREE.TorusGeometry(3.05, 0.09, 8, 48), M.cyan, [podPos.x, podPos.y, podPos.z], [0, Math.PI / 2 + podYaw, 0]);
  batch.add(new THREE.TorusGeometry(3.05, 0.09, 8, 48), M.cyan, [podPos.x, podPos.y, podPos.z], [Math.PI / 2, podYaw, 0]);
  const podDome = new THREE.Mesh(new THREE.SphereGeometry(2.3, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), M.glass);
  podDome.position.set(podPos.x, podPos.y + 2.55, podPos.z);
  podDome.renderOrder = 3;
  group.add(podDome);
  batch.add(new THREE.TorusGeometry(2.35, 0.16, 8, 40), M.hullLight, [podPos.x, podPos.y + 2.55, podPos.z], [Math.PI / 2, 0, 0]);
  batch.add(new THREE.CylinderGeometry(1.5, 1.5, 0.05, 24), M.white, [podPos.x, podPos.y + 2.62, podPos.z]);
  for (let i = 0; i < 4; i++) {
    const a = podYaw + Math.PI / 4 + (i * Math.PI) / 2;
    const foot = V(podPos.x + Math.cos(a) * 5.6, heightAt(podPos.x + Math.cos(a) * 5.6, podPos.z + Math.sin(a) * 5.6) - 0.6, podPos.z + Math.sin(a) * 5.6);
    const hip = V(podPos.x + Math.cos(a) * 2.4, podPos.y - 1.9, podPos.z + Math.sin(a) * 2.4);
    batch.strut(M.hull, hip, foot, 0.26, 8);
    batch.add(new THREE.CylinderGeometry(0.9, 1.1, 0.4, 12), M.hull, [foot.x, foot.y + 0.2, foot.z]);
  }
  lights.add([podPos.x, podPos.y + 3.3, podPos.z], 0x4dff9a, 0.16, 0.6, 0.2, BLINK_SHARP, 2.6);
  const podEntry = podPos.clone().add(V(-Math.cos(aA) * 3.4, 0.4, -Math.sin(aA) * 3.4));
  corridor(aA, podEntry, 0);

  // Module B — drill rig
  const aB = -0.55;
  const rigPos = V(Math.cos(aB) * 60, heightAt(Math.cos(aB) * 60, Math.sin(aB) * 60) + 5.2, Math.sin(aB) * 60);
  batch.add(new THREE.CylinderGeometry(5.6, 5.2, 0.8, 28), M.hull, [rigPos.x, rigPos.y, rigPos.z]);
  batch.add(new THREE.TorusGeometry(5.65, 0.07, 6, 64), M.cyan, [rigPos.x, rigPos.y + 0.35, rigPos.z], [Math.PI / 2, 0, 0]);
  for (let i = 0; i < 4; i++) {
    const a = aB + Math.PI / 4 + (i * Math.PI) / 2;
    const fx = rigPos.x + Math.cos(a) * 6.6;
    const fz = rigPos.z + Math.sin(a) * 6.6;
    batch.strut(M.hull, V(rigPos.x + Math.cos(a) * 4.6, rigPos.y - 0.3, rigPos.z + Math.sin(a) * 4.6), V(fx, heightAt(fx, fz) - 0.6, fz), 0.36, 8);
  }
  const derrickH = 17;
  const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
  const lvl = (k: number) => {
    const w = 3.4 - (3.4 - 0.75) * k;
    return corners.map(([sx, sz]) => V(rigPos.x + sx * w, rigPos.y + 0.4 + derrickH * k, rigPos.z + sz * w));
  };
  const levels = 5;
  for (let l = 0; l < levels; l++) {
    const a = lvl(l / levels);
    const b = lvl((l + 1) / levels);
    for (let c = 0; c < 4; c++) {
      const n = (c + 1) % 4;
      batch.strut(M.hullLight, a[c], b[c], 0.16, 6);
      batch.strut(M.hullLight, b[c], b[n], 0.09, 5);
      batch.strut(M.hullLight, a[c], b[n], 0.06, 5);
    }
  }
  const drillTop = V(rigPos.x, rigPos.y + 0.4 + derrickH, rigPos.z);
  const drillBottom = V(rigPos.x, heightAt(rigPos.x, rigPos.z) - 0.5, rigPos.z);
  batch.strut(M.hullLight, drillTop, drillBottom, 0.22, 10);
  batch.add(new THREE.CylinderGeometry(1.0, 1.3, 1.2, 16), M.panel, [rigPos.x, rigPos.y + derrickH + 0.9, rigPos.z]);
  batch.add(new THREE.CylinderGeometry(0.9, 0.45, 0.9, 16), M.green, [drillBottom.x, drillBottom.y + 0.9, drillBottom.z]);
  // control cabin
  const cabA = aB + Math.PI;
  const cab = V(rigPos.x + Math.cos(cabA) * 3.6, rigPos.y + 0.4, rigPos.z + Math.sin(cabA) * 3.6);
  batch.add(new THREE.BoxGeometry(3.0, 2.3, 2.4), M.panel, [cab.x, cab.y + 1.15, cab.z], [0, Math.PI / 2 - cabA, 0]);
  batch.add(new THREE.PlaneGeometry(2.3, 0.8), M.white, [cab.x + Math.cos(cabA) * 1.215, cab.y + 1.35, cab.z + Math.sin(cabA) * 1.215], [0, Math.PI / 2 - cabA, 0]);
  lights.add([drillTop.x, drillTop.y + 1.8, drillTop.z], 0x4dff9a, 0.18, 0.5, 0.5, BLINK_SHARP, 3.0);
  lights.add([drillBottom.x, drillBottom.y + 2.0, drillBottom.z], 0x4dff9a, 0.3, 0.8, 0, BLINK_BREATH, 1.6);
  const rigEntry = rigPos.clone().add(V(-Math.cos(aB) * 5.0, 1.5, -Math.sin(aB) * 5.0));
  corridor(aB, rigEntry, 0.33);

  // Module C — comms array
  const aC = 3.5;
  const comPos = V(Math.cos(aC) * 66, heightAt(Math.cos(aC) * 66, Math.sin(aC) * 66), Math.sin(aC) * 66);
  batch.add(new THREE.CylinderGeometry(4.2, 4.8, 1.4, 24), M.hull, [comPos.x, comPos.y + 0.4, comPos.z]);
  batch.add(new THREE.TorusGeometry(4.25, 0.07, 6, 64), M.cyan, [comPos.x, comPos.y + 1.1, comPos.z], [Math.PI / 2, 0, 0]);
  const comTop = comPos.y + 24;
  batch.strut(M.hullLight, V(comPos.x, comPos.y + 1, comPos.z), V(comPos.x, comTop, comPos.z), 0.3, 10);
  const dishProfile: [number, number][] = [[0, 0], [0.5, 0.05], [1.0, 0.2], [1.5, 0.45], [2.0, 0.8]];
  const tiltedDish = lathe(dishProfile, 24);
  tiltedDish.rotateX(Math.PI / 2 - 0.25);
  [[9, 0.4, 1.0], [14.5, 2.4, 0.8], [19.5, 4.4, 0.62]].forEach(([h, yaw, sc]) => {
    batch.add(tiltedDish, M.dish, [comPos.x + Math.sin(yaw) * 0.5, comPos.y + h, comPos.z + Math.cos(yaw) * 0.5], [0, yaw, 0], sc);
    batch.strut(M.hullLight, V(comPos.x, comPos.y + h, comPos.z), V(comPos.x + Math.sin(yaw) * 0.5, comPos.y + h, comPos.z + Math.cos(yaw) * 0.5), 0.12, 6);
    lights.add([comPos.x + Math.sin(yaw) * 1.6, comPos.y + h + 0.2, comPos.z + Math.cos(yaw) * 1.6], 0x38e8ff, 0.1, 0.45, h * 0.07, BLINK_BREATH, 2.2);
  });
  batch.add(new THREE.TorusGeometry(2.3, 0.07, 6, 40), M.hullLight, [comPos.x, comTop - 1.6, comPos.z], [Math.PI / 2, 0, 0]);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + aC;
    batch.strut(M.hullLight, V(comPos.x, comPos.y + 15, comPos.z), V(comPos.x + Math.cos(a) * 11, heightAt(comPos.x + Math.cos(a) * 11, comPos.z + Math.sin(a) * 11), comPos.z + Math.sin(a) * 11), 0.035, 5);
    batch.strut(M.hullLight, V(comPos.x, comTop - 1.6, comPos.z), V(comPos.x + Math.cos(a) * 2.3, comTop - 1.6, comPos.z + Math.sin(a) * 2.3), 0.05, 5);
  }
  lights.add([comPos.x, comTop + 0.2, comPos.z], 0x4dff9a, 0.2, 0.45, 0.1, BLINK_SHARP, 3.2);
  const comEntry = comPos.clone().add(V(-Math.cos(aC) * 4.4, 1.9, -Math.sin(aC) * 4.4));
  corridor(aC, comEntry, 0.66);

  // ------------------------------------------------------------------ build
  const merged = batch.build(group);
  merged.forEach((m) => { disposer.track(m.geometry); });

  const ribs = new THREE.InstancedMesh(ribGeo, M.hullLight, ribMatrices.length);
  ribMatrices.forEach((m, i) => ribs.setMatrixAt(i, m));
  ribs.instanceMatrix.needsUpdate = true;
  ribs.computeBoundingSphere();
  ribs.name = 'corridor-ribs';
  group.add(ribs);
  disposer.track(ribGeo);

  // ----------------------------------------------------------------- lights
  const coreLight = new THREE.PointLight(0x55e6ff, 620, 85, 2);
  coreLight.position.set(0, coreY - 0.4, 0);
  group.add(coreLight);
  const underLight = new THREE.PointLight(0x3fd9ff, 420, 60, 2);
  underLight.position.set(0, 2.2, 0);
  group.add(underLight);
  const dockLight = new THREE.PointLight(0x6fe8ff, 160, 42, 2);
  dockLight.position.copy(dockEnd).add(V(Math.cos(dockA) * 3, 1.5, Math.sin(dockA) * 3));
  group.add(dockLight);

  // ------------------------------------------------------------ searchlights
  const searchlights: BeamSpec[] = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    searchlights.push({
      origin: polar(a, 3.0, crownY + 0.1),
      dir: V(Math.cos(a), -0.32, Math.sin(a)).normalize(),
      length: 78,
      radius: 9.5,
      taper: 0.05,
      intensity: 0.42,
      phase: i * 0.37,
      streak: 1.0,
      kind: 1,
    });
    lights.add(polar(a, 3.0, crownY + 0.35), 0xbff6ff, 0.12, 0.3, i * 0.25, BLINK_BREATH, 3.0);
  }
  for (let i = 0; i < 2; i++) {
    const a = i * Math.PI + 1.2;
    searchlights.push({
      origin: polar(a, 20.2, 5.4),
      dir: V(Math.cos(a), -0.5, Math.sin(a)).normalize(),
      length: 46,
      radius: 8.5,
      taper: 0.06,
      intensity: 0.3,
      phase: 0.6 + i * 0.5,
      streak: 0.8,
      kind: 1,
    });
  }

  const anchors: Record<string, THREE.Vector3> = {
    dome: V(0, DECK_Y + DOME_R + 1.2, 0),
    core: V(0, coreY, 0),
    hydro: V(hydro.x, DECK_Y + 3.2, hydro.z),
    dock: dockEnd.clone().add(V(0, 2.2, 0)),
    mast: V(0, mastTop + 0.4, 0),
    pod: podPos.clone().add(V(0, 4.2, 0)),
    drill: V(rigPos.x, rigPos.y + derrickH + 2.4, rigPos.z),
    comms: V(comPos.x, comTop + 0.8, comPos.z),
  };

  const pickables: PickSphere[] = [
    { id: 'dome', kind: 'station', label: '主穹顶 · 科研核心', center: V(0, DECK_Y + 7, 0), radius: 21 },
    { id: 'pod', kind: 'module', label: '观测舱 A', center: podPos.clone(), radius: 7.5 },
    { id: 'drill', kind: 'module', label: '钻探平台 B', center: V(rigPos.x, rigPos.y + 8, rigPos.z), radius: 10 },
    { id: 'comms', kind: 'module', label: '通讯阵列 C', center: V(comPos.x, comPos.y + 11, comPos.z), radius: 11 },
  ];

  const coreColor = M.core.color;
  const baseCore = new THREE.Color(0.3, 1.5, 1.9);

  return {
    group,
    domeCenter: V(0, DECK_Y + 8, 0),
    anchors,
    pickables,
    searchlights,
    update: (_dt: number, t: number) => {
      const k = 0.82 + 0.18 * Math.sin(t * 1.3) + 0.05 * Math.sin(t * 7.1);
      coreColor.copy(baseCore).multiplyScalar(k);
      coreLight.intensity = 620 * (0.9 + 0.1 * Math.sin(t * 1.3));
      cage.rotation.y = t * 0.25;
      cage.rotation.x = Math.sin(t * 0.17) * 0.4;
      dish.rotation.y = t * 0.35;
    },
    setInteriorBoost: (k: number) => {
      (M.glass.uniforms.uBoost as THREE.IUniform<number>).value = k;
    },
  };
}
