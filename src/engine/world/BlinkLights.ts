import * as THREE from 'three';
import { GLSL_FOG, GLSL_SAFE, pickShared } from '../core/shared';

interface LightSpec {
  x: number; y: number; z: number;
  r: number; g: number; b: number;
  size: number; rate: number; phase: number; mode: number; intensity: number;
}

export const BLINK_BREATH = 0;
export const BLINK_SHARP = 1;
export const BLINK_CHASE = 2;

const _c = new THREE.Color();

/**
 * Every small indicator light in the world in a single instanced draw call.
 * Lights grow slightly with distance so they stay readable through the fog.
 */
export class BlinkLights {
  private specs: LightSpec[] = [];
  private geo = new THREE.InstancedBufferGeometry();

  add(pos: THREE.Vector3 | [number, number, number], color: THREE.ColorRepresentation, size = 0.14, rate = 0.5, phase = 0, mode = BLINK_BREATH, intensity = 2.4) {
    const p = Array.isArray(pos) ? pos : ([pos.x, pos.y, pos.z] as [number, number, number]);
    _c.set(color);
    this.specs.push({ x: p[0], y: p[1], z: p[2], r: _c.r, g: _c.g, b: _c.b, size, rate, phase, mode, intensity });
    return this;
  }

  build(): THREE.Mesh {
    const n = this.specs.length;
    const base = new THREE.SphereGeometry(1, 10, 8);
    this.geo.index = base.index;
    this.geo.setAttribute('position', base.attributes.position);
    const aPos = new Float32Array(n * 4);
    const aCol = new Float32Array(n * 4);
    const aBlink = new Float32Array(n * 3);
    this.specs.forEach((s, i) => {
      aPos.set([s.x, s.y, s.z, s.size], i * 4);
      aCol.set([s.r, s.g, s.b, s.intensity], i * 4);
      aBlink.set([s.rate, s.phase, s.mode], i * 3);
    });
    this.geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(aPos, 4));
    this.geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(aCol, 4));
    this.geo.setAttribute('aBlink', new THREE.InstancedBufferAttribute(aBlink, 3));
    this.geo.instanceCount = n;
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const mat = new THREE.ShaderMaterial({
      uniforms: { ...pickShared('uTime', 'uFogColor', 'uFogDensity') },
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        attribute vec4 aPos;
        attribute vec4 aCol;
        attribute vec3 aBlink;
        uniform float uTime;
        varying vec3 vColor;
        varying float vDist;
        void main(){
          float t = uTime * aBlink.x + aBlink.y;
          float b;
          if (aBlink.z < 0.5) b = 0.72 + 0.28 * sin(t * 6.2831853);
          else if (aBlink.z < 1.5) b = smoothstep(0.72, 0.96, sin(t * 6.2831853));
          else b = spow(0.5 + 0.5 * sin(t * 6.2831853), 5.0);
          vec4 center = viewMatrix * vec4(aPos.xyz, 1.0);
          float d = length(center.xyz);
          float grow = 1.0 + d * 0.014;
          vec3 mv = center.xyz + position * aPos.w * grow;
          vDist = d;
          vColor = aCol.rgb * aCol.a * (0.1 + b);
          gl_Position = projectionMatrix * vec4(mv, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
        ${GLSL_FOG}
        varying vec3 vColor;
        varying float vDist;
        void main(){
          gl_FragColor = vec4(vColor * (1.0 - fogFactor(vDist) * 0.85), 1.0);
        }
      `,
    });

    const mesh = new THREE.Mesh(this.geo, mat);
    mesh.name = 'blink-lights';
    mesh.frustumCulled = false;
    return mesh;
  }
}
