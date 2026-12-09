import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

type Vec3 = [number, number, number];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/**
 * Collects transformed geometries per material and merges each group into a single
 * mesh, so a complex procedural structure costs one draw call per material.
 */
export class Batch {
  private groups = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: Vec3 = [0, 0, 0],
    rot: Vec3 = [0, 0, 0],
    scale: Vec3 | number = 1,
    flat = false,
  ): this {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    }
    _e.set(rot[0], rot[1], rot[2]);
    _q.setFromEuler(_e);
    _p.set(pos[0], pos[1], pos[2]);
    if (typeof scale === 'number') _s.setScalar(scale);
    else _s.set(scale[0], scale[1], scale[2]);
    _m.compose(_p, _q, _s);
    g.applyMatrix4(_m);
    if (flat) g.computeVertexNormals();
    let list = this.groups.get(mat);
    if (!list) {
      list = [];
      this.groups.set(mat, list);
    }
    list.push(g);
    return this;
  }

  /** Stretches a unit box (1 x 1 x 1, centred) between two points. */
  beam(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, width: number, thickness = width): this {
    _a.copy(a);
    _b.copy(b);
    const len = _a.distanceTo(_b);
    const dir = _b.clone().sub(_a).normalize();
    _q.setFromUnitVectors(_up, dir);
    // Roll so the wide side stays horizontal.
    const box = new THREE.BoxGeometry(thickness, len, width);
    _p.copy(_a).add(_b).multiplyScalar(0.5);
    _s.set(1, 1, 1);
    _m.compose(_p, _q, _s);
    const g = box.toNonIndexed();
    g.deleteAttribute('uv');
    g.applyMatrix4(_m);
    box.dispose();
    let list = this.groups.get(mat);
    if (!list) {
      list = [];
      this.groups.set(mat, list);
    }
    list.push(g);
    return this;
  }

  /** Round strut between two points. */
  strut(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, radius: number, radial = 8): this {
    _a.copy(a);
    _b.copy(b);
    const len = _a.distanceTo(_b);
    const dir = _b.clone().sub(_a).normalize();
    _q.setFromUnitVectors(_up, dir);
    const cyl = new THREE.CylinderGeometry(radius, radius, len, radial, 1, false);
    _p.copy(_a).add(_b).multiplyScalar(0.5);
    _s.set(1, 1, 1);
    _m.compose(_p, _q, _s);
    const g = cyl.toNonIndexed();
    g.deleteAttribute('uv');
    g.applyMatrix4(_m);
    cyl.dispose();
    let list = this.groups.get(mat);
    if (!list) {
      list = [];
      this.groups.set(mat, list);
    }
    list.push(g);
    return this;
  }

  build(parent: THREE.Object3D): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = [];
    for (const [mat, list] of this.groups) {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      parent.add(mesh);
      meshes.push(mesh);
    }
    this.groups.clear();
    return meshes;
  }
}

/** Lathe helper: profile is a list of [radius, height] pairs. */
export function lathe(profile: [number, number][], segments = 48, flat = false): THREE.BufferGeometry {
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(pts, segments);
  if (flat) {
    const ni = g.toNonIndexed();
    ni.computeVertexNormals();
    g.dispose();
    return ni;
  }
  return g;
}

/** Builds an orientation matrix whose +Y axis points along `dir`, placed at `pos`. */
export function alignY(pos: THREE.Vector3, dir: THREE.Vector3, sx: number, sy: number, sz: number, out = new THREE.Matrix4()): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromUnitVectors(_up, _b.copy(dir).normalize());
  return out.compose(pos, q, _s.set(sx, sy, sz));
}
