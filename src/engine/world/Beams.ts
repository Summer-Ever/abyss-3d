import * as THREE from 'three';
import { GLSL_FOG, GLSL_NOISE, GLSL_SAFE, pickShared } from '../core/shared';

export interface BeamSpec {
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  length: number;
  radius: number;
  /** Radius at the source as a fraction of the far radius. */
  taper: number;
  intensity: number;
  phase: number;
  streak: number;
  /** 0 = light shaft from above, 1 = searchlight (fades the other way round). */
  kind: number;
}

const MAX_BEAMS = 24;

/**
 * Volumetric-looking light cones (god rays + searchlights) in one instanced draw call.
 * Soft edges come from an analytic cone normal, so there are no hard silhouettes.
 */
export class BeamSystem {
  private specs: BeamSpec[] = [];
  private geo = new THREE.InstancedBufferGeometry();
  private aOrigin = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 3), 3);
  private aDir = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 3), 3);
  private aShape = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 4), 4);
  private aFx = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 4), 4);
  private uniforms = {
    ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uDay'),
    uColor: { value: new THREE.Color(0x7fe6ff) },
    uNightColor: { value: new THREE.Color(0x6fd8ff) },
  };
  mesh: THREE.Mesh;

  constructor() {
    const base = new THREE.CylinderGeometry(1, 1, 1, 32, 1, true);
    this.geo.index = base.index;
    this.geo.setAttribute('position', base.attributes.position);
    this.geo.setAttribute('uv', base.attributes.uv);
    this.geo.setAttribute('aOrigin', this.aOrigin);
    this.geo.setAttribute('aDir', this.aDir);
    this.geo.setAttribute('aShape', this.aShape);
    this.geo.setAttribute('aFx', this.aFx);
    this.geo.instanceCount = 0;
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        attribute vec3 aOrigin;
        attribute vec3 aDir;
        attribute vec4 aShape; // length, radius, taper, intensity
        attribute vec4 aFx;    // phase, streak, kind, unused
        varying vec3 vN;
        varying vec3 vV;
        varying vec2 vUv;
        varying float vDist;
        varying vec4 vFx;
        varying float vT;
        varying float vI;
        void main(){
          float t = 0.5 - position.y;
          vec3 ax = normalize(aDir);
          vec3 ref = abs(ax.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
          vec3 side = normalize(cross(ref, ax));
          vec3 upv = cross(ax, side);
          float rad = aShape.y * mix(aShape.z, 1.0, t);
          vec3 radial = side * position.x + upv * position.z;
          vec3 world = aOrigin + ax * (t * aShape.x) + radial * rad;
          float slope = (1.0 - aShape.z) * aShape.y / aShape.x;
          vN = snorm(radial - ax * slope);
          vV = snorm(cameraPosition - world);
          vUv = uv;
          vT = t;
          vFx = aFx;
          vI = aShape.w;
          vec4 mv = viewMatrix * vec4(world, 1.0);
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
        uniform vec3 uColor;
        uniform vec3 uNightColor;
        varying vec3 vN;
        varying vec3 vV;
        varying vec2 vUv;
        varying float vDist;
        varying vec4 vFx;
        varying float vT;
        varying float vI;
        void main(){
          float ndv = clamp(abs(dot(snorm(vN), snorm(vV))), 0.0, 1.0);
          float soft = spow(ndv, 2.4);
          float streak = 0.5 + 0.5 * vnoise2(vec2(vUv.x * 26.0 * vFx.y + vFx.x * 13.0, uTime * 0.045 + vFx.x * 5.0));
          float shimmer = 0.78 + 0.22 * sin(uTime * 0.55 + vFx.x * 19.0 + vT * 3.0);
          float fall;
          vec3 col;
          if (vFx.z < 0.5) {
            // Shaft from above: strongest high up, dissolving toward the seabed.
            fall = (1.0 - smoothstep(0.35, 1.0, vT)) * smoothstep(0.0, 0.08, vT);
            col = uColor * (0.25 + 0.75 * uDay);
          } else {
            // Searchlight: hot near the lamp, fading along the throw.
            fall = spow(1.0 - vT, 1.7) * smoothstep(0.0, 0.03, vT);
            col = uNightColor;
          }
          float a = soft * fall * streak * shimmer * vI;
          a *= 1.0 - fogFactor(vDist) * 0.9;
          gl_FragColor = vec4(col * a, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.name = 'beams';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
  }

  add(spec: BeamSpec): number {
    if (this.specs.length >= MAX_BEAMS) return -1;
    this.specs.push(spec);
    this.geo.instanceCount = this.specs.length;
    this.write(this.specs.length - 1);
    return this.specs.length - 1;
  }

  private write(i: number) {
    const s = this.specs[i];
    this.aOrigin.setXYZ(i, s.origin.x, s.origin.y, s.origin.z);
    this.aDir.setXYZ(i, s.dir.x, s.dir.y, s.dir.z);
    this.aShape.setXYZW(i, s.length, s.radius, s.taper, s.intensity);
    this.aFx.setXYZW(i, s.phase, s.streak, s.kind, 0);
  }

  /** Call after mutating a spec's origin / dir / intensity. */
  flush() {
    for (let i = 0; i < this.specs.length; i++) this.write(i);
    this.aOrigin.needsUpdate = true;
    this.aDir.needsUpdate = true;
    this.aShape.needsUpdate = true;
    this.aFx.needsUpdate = true;
  }

  get count() {
    return this.specs.length;
  }
}
