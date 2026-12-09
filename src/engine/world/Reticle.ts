import * as THREE from 'three';
import { GLSL_SAFE, pickShared, type Disposer } from '../core/shared';

/**
 * Targeting ring drawn in the 3D scene around whatever the pointer is over.
 * Faces the camera for small creatures, lies flat for large structures.
 */
export class Reticle {
  readonly mesh: THREE.Mesh;
  private uniforms: { uTime: THREE.IUniform<number>; uAlpha: THREE.IUniform<number>; uColor: THREE.IUniform<THREE.Color> };
  private target = new THREE.Vector3();
  private radius = 1;
  private goalRadius = 1;
  private alpha = 0;
  private goalAlpha = 0;
  private flat = false;
  private readonly q = new THREE.Quaternion();
  private readonly qFlat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));

  constructor(disposer: Disposer) {
    this.uniforms = {
      uTime: pickShared('uTime').uTime,
      uAlpha: { value: 0 },
      uColor: { value: new THREE.Color(0.3, 1.0, 1.25) },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        varying vec2 vUv;
        void main(){
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
        uniform float uTime;
        uniform float uAlpha;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main(){
          vec2 c = vUv - 0.5;
          float r = length(c) * 2.0;
          float ang = (abs(c.x) + abs(c.y) > 1e-5) ? atan(c.y, c.x) : 0.0;
          float outer = 1.0 - smoothstep(0.0, 0.022, abs(r - 0.93));
          float dashes = step(0.5, fract(ang * 2.546 + uTime * 0.18)) * (1.0 - smoothstep(0.0, 0.03, abs(r - 0.82)));
          float arcs = step(0.86, abs(cos(ang * 2.0 + uTime * 0.25))) * (1.0 - smoothstep(0.0, 0.045, abs(r - 0.66)));
          float sweep = smoothstep(0.55, 1.0, sin(ang * 1.0 - uTime * 1.6) * 0.5 + 0.5) * (1.0 - smoothstep(0.0, 0.2, abs(r - 0.93)));
          float a = (outer + dashes * 0.75 + arcs + sweep * 0.6) * uAlpha;
          gl_FragColor = vec4(uColor * a, 1.0);
        }
      `,
    });
    const geo = new THREE.PlaneGeometry(2, 2);
    disposer.track(geo);
    disposer.track(mat);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'reticle';
    this.mesh.renderOrder = 20;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  show(pos: THREE.Vector3, radius: number, flat: boolean) {
    this.target.copy(pos);
    this.goalRadius = radius;
    this.goalAlpha = 1;
    this.flat = flat;
  }

  /** Immediate placement at an explicit opacity (used for scan pulses). */
  pulse(pos: THREE.Vector3, radius: number, flat: boolean, alpha: number) {
    this.target.copy(pos);
    this.radius = radius;
    this.goalRadius = radius;
    this.alpha = alpha;
    this.goalAlpha = alpha;
    this.flat = flat;
  }

  hide() {
    this.goalAlpha = 0;
  }

  update(dt: number, camera: THREE.Camera) {
    const k = 1 - Math.exp(-dt * 10);
    this.alpha += (this.goalAlpha - this.alpha) * k;
    this.radius += (this.goalRadius - this.radius) * k;
    this.uniforms.uAlpha.value = this.alpha;
    this.mesh.visible = this.alpha > 0.01;
    if (!this.mesh.visible) return;
    this.mesh.position.copy(this.target);
    this.mesh.scale.setScalar(this.radius);
    if (this.flat) this.mesh.quaternion.copy(this.qFlat);
    else this.mesh.quaternion.copy(this.q.copy(camera.quaternion));
  }
}
