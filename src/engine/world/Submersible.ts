import * as THREE from 'three';
import { Batch, lathe } from '../core/Batch';
import type { Disposer } from '../core/shared';
import type { BeamSpec } from './Beams';

export interface SubSystem {
  group: THREE.Group;
  position: THREE.Vector3;
  heading: THREE.Vector3;
  beams: BeamSpec[];
  /** Position of the thruster wash, for the bubble emitter. */
  wake: THREE.Vector3;
  update: (dt: number, t: number) => void;
  setDestination: (p: THREE.Vector3 | null, onArrive?: () => void) => void;
  /** 0..1 progress while holding position at a destination. */
  work: (seconds: number) => number;
  isWorking: () => boolean;
}

const WAYPOINTS: [number, number, number][] = [
  [36, 15, 24], [20, 14, 44], [-14, 16, 46], [-40, 18, 16], [-36, 16, -24], [-6, 15, -46], [32, 14, -36], [46, 16, -6],
];

export function createSubmersible(disposer: Disposer): SubSystem {
  const group = new THREE.Group();
  group.name = 'submersible';

  const M = {
    hull: new THREE.MeshStandardMaterial({ color: 0x2c4050, metalness: 0.82, roughness: 0.36 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x8ea6b8, metalness: 0.92, roughness: 0.28 }),
    cyan: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.12, 1.55, 2.0) }),
    white: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.7, 2.1, 2.3) }),
    green: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 1.7, 0.7) }),
  };
  Object.values(M).forEach((m) => disposer.track(m));

  const b = new Batch();
  const hull = lathe([[0, -2.6], [0.22, -2.5], [0.58, -2.0], [0.98, -1.2], [1.2, -0.2], [1.25, 0.6], [1.14, 1.5], [0.88, 2.2], [0.48, 2.55], [0, 2.66]], 28);
  hull.rotateX(Math.PI / 2);
  b.add(hull, M.hull);
  b.add(new THREE.TorusGeometry(1.27, 0.045, 6, 40), M.cyan, [0, 0, 0.35]);
  b.add(new THREE.TorusGeometry(1.06, 0.035, 6, 40), M.cyan, [0, 0, -1.35]);
  // cockpit canopy
  b.add(new THREE.SphereGeometry(0.92, 24, 16), M.cyan, [0, 0.32, 1.55], [0, 0, 0], [1, 0.82, 1.15]);
  b.add(new THREE.TorusGeometry(0.95, 0.06, 8, 32), M.trim, [0, 0.32, 1.55], [Math.PI / 2, 0, 0], [1, 1.15, 1]);
  // thruster pods
  for (const sx of [-1, 1]) {
    b.add(new THREE.CapsuleGeometry(0.3, 1.3, 6, 14), M.trim, [sx * 1.5, -0.1, -0.7], [Math.PI / 2, 0, 0]);
    b.add(new THREE.TorusGeometry(0.33, 0.035, 6, 20), M.cyan, [sx * 1.5, -0.1, -1.3]);
    b.add(new THREE.BoxGeometry(0.5, 0.08, 0.5), M.hull, [sx * 1.15, -0.1, -0.7]);
    // skids
    b.add(new THREE.BoxGeometry(0.1, 0.1, 2.9), M.trim, [sx * 0.75, -1.42, 0.1]);
    b.strut(M.trim, new THREE.Vector3(sx * 0.6, -0.95, 0.9), new THREE.Vector3(sx * 0.75, -1.42, 0.9), 0.045, 6);
    b.strut(M.trim, new THREE.Vector3(sx * 0.6, -0.95, -0.7), new THREE.Vector3(sx * 0.75, -1.42, -0.7), 0.045, 6);
    // tail fins
    b.add(new THREE.BoxGeometry(0.9, 0.05, 0.6), M.hull, [sx * 0.75, 0, -2.0]);
    // manipulator arm
    b.strut(M.trim, new THREE.Vector3(sx * 0.35, -0.7, 1.9), new THREE.Vector3(sx * 0.45, -0.95, 2.9), 0.05, 6);
  }
  b.add(new THREE.BoxGeometry(0.05, 0.8, 0.6), M.hull, [0, 0.7, -2.05]);
  // light bar
  b.add(new THREE.BoxGeometry(1.7, 0.1, 0.16), M.trim, [0, 0.98, 1.75]);
  for (let i = 0; i < 4; i++) {
    b.add(new THREE.SphereGeometry(0.085, 10, 8), M.white, [(i - 1.5) * 0.42, 0.98, 1.86]);
  }
  b.add(new THREE.BoxGeometry(0.5, 0.05, 0.05), M.green, [0, -0.55, 2.45]);
  const body = b.build(group);
  body.forEach((m) => disposer.track(m.geometry));

  const prop = new THREE.Group();
  prop.position.set(0, 0, -2.72);
  for (let i = 0; i < 4; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.62, 0.02), M.trim);
    blade.position.y = 0.33;
    const holder = new THREE.Group();
    holder.rotation.z = (i / 4) * Math.PI * 2;
    blade.rotation.y = 0.5;
    holder.add(blade);
    prop.add(holder);
  }
  const propGeo = (prop.children[0].children[0] as THREE.Mesh).geometry;
  disposer.track(propGeo);
  group.add(prop);

  const position = new THREE.Vector3(...WAYPOINTS[0]);
  const heading = new THREE.Vector3(0.6, 0, 0.8).normalize();
  const wake = new THREE.Vector3();
  let speed = 0;
  let roll = 0;
  let wp = 1;
  let dest: THREE.Vector3 | null = null;
  let arriveCb: (() => void) | undefined;
  let arrived = false;
  let workLeft = 0;
  let workTotal = 0;

  const beams: BeamSpec[] = [0, 1].map((i) => ({
    origin: new THREE.Vector3(),
    dir: new THREE.Vector3(0, 0, 1),
    length: 34,
    radius: 6.2,
    taper: 0.045,
    intensity: 0.5,
    phase: 0.3 + i * 0.5,
    streak: 0.55,
    kind: 1,
  }));

  const d = new THREE.Vector3();
  const push = new THREE.Vector3();
  const target = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const left = new THREE.Vector3();
  const upv = new THREE.Vector3();
  const domeC = new THREE.Vector3(0, 14.9, 0);

  const system: SubSystem = {
    group,
    position,
    heading,
    beams,
    wake,
    update: (dt: number, t: number) => {
      if (!dest) target.set(...WAYPOINTS[wp]);
      d.copy(dest ?? target).sub(position);
      const dist = d.length();
      if (!dest && dist < 5.5) wp = (wp + 1) % WAYPOINTS.length;
      if (dist > 1e-3) d.multiplyScalar(1 / dist);

      const turn = dest ? 1.15 : 0.7;
      heading.lerp(d, Math.min(1, dt * turn)).normalize();
      const want = dest ? Math.min(5.4, dist * 0.45) : 3.6;
      speed += (want - speed) * Math.min(1, dt * 1.2);
      position.addScaledVector(heading, speed * dt);

      // Keep outside the dome.
      const cd = position.distanceTo(domeC);
      if (cd < 30) position.addScaledVector(push.copy(position).sub(domeC).normalize(), 30 - cd);

      if (dest && !arrived && dist < 2.4) {
        arrived = true;
        arriveCb?.();
      }
      if (workLeft > 0) workLeft = Math.max(0, workLeft - dt);

      const yaw = Math.atan2(heading.x, heading.z);
      const pitch = -Math.asin(Math.max(-0.6, Math.min(0.6, heading.y)));
      const lateral = d.x * Math.cos(yaw) - d.z * Math.sin(yaw);
      roll += (-lateral * 0.55 - roll) * Math.min(1, dt * 1.6);
      group.rotation.set(pitch, yaw, roll, 'YXZ');
      group.position.copy(position);
      group.position.y += Math.sin(t * 0.8) * 0.14;
      prop.rotation.z += dt * (5 + speed * 5);

      fwd.copy(heading);
      left.set(Math.cos(yaw), 0, -Math.sin(yaw));
      upv.crossVectors(left, fwd).normalize();
      wake.copy(position).addScaledVector(fwd, -2.9);
      beams.forEach((bm, i) => {
        bm.origin.copy(position).addScaledVector(fwd, 1.95).addScaledVector(upv, 0.98).addScaledVector(left, (i === 0 ? -0.6 : 0.6));
        bm.dir.copy(fwd).addScaledVector(upv, -0.2).normalize();
      });
    },
    setDestination: (p: THREE.Vector3 | null, onArrive?: () => void) => {
      dest = p ? p.clone() : null;
      arriveCb = onArrive;
      arrived = false;
      workLeft = 0;
      workTotal = 0;
    },
    work: (seconds: number) => {
      if (workTotal === 0) {
        workTotal = seconds;
        workLeft = seconds;
      }
      return 1 - workLeft / workTotal;
    },
    isWorking: () => workLeft > 0,
  };
  return system;
}
