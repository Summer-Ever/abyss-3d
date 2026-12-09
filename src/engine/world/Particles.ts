import * as THREE from 'three';
import { GLSL_FOG, GLSL_SAFE, pickShared } from '../core/shared';

export interface ParticleFieldOptions {
  maxCount: number;
  /** Half-size of the cube that wraps around the camera. */
  box: number;
  /** World-space sprite size range. */
  size: [number, number];
  /** Mean current velocity. */
  drift: [number, number, number];
  twinkle: number;
  /** Near-field defocus strength (0 disables). */
  bokeh: number;
  colorA: THREE.ColorRepresentation;
  colorB: THREE.ColorRepresentation;
  opacity: number;
  /** Scales with the shared bioluminescence uniform (night preset). */
  glowResponse: number;
}

/**
 * Camera-wrapped particle volume: positions are computed entirely on the GPU, so
 * tens of thousands of particles cost one draw call and no per-frame CPU work.
 */
export class ParticleField {
  readonly points: THREE.Points;
  private geo = new THREE.BufferGeometry();
  private max: number;

  constructor(opts: ParticleFieldOptions, seed = 1) {
    const n = opts.maxCount;
    this.max = n;
    let s = seed >>> 0 || 1;
    const rand = () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
    const pos = new Float32Array(n * 3);
    const seeds = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (rand() * 2 - 1) * opts.box;
      pos[i * 3 + 1] = (rand() * 2 - 1) * opts.box;
      pos[i * 3 + 2] = (rand() * 2 - 1) * opts.box;
      seeds[i * 4] = rand();
      seeds[i * 4 + 1] = rand();
      seeds[i * 4 + 2] = rand();
      seeds[i * 4 + 3] = rand();
    }
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...pickShared('uTime', 'uFogColor', 'uFogDensity', 'uGlow', 'uCamPos', 'uProjScale', 'uPixelRatio'),
        uBox: { value: opts.box },
        uSize: { value: new THREE.Vector2(opts.size[0], opts.size[1]) },
        uDrift: { value: new THREE.Vector3(...opts.drift) },
        uTwinkle: { value: opts.twinkle },
        uBokeh: { value: opts.bokeh },
        uColorA: { value: new THREE.Color(opts.colorA) },
        uColorB: { value: new THREE.Color(opts.colorB) },
        uOpacity: { value: opts.opacity },
        uGlowResponse: { value: opts.glowResponse },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        ${GLSL_FOG}
        attribute vec4 aSeed;
        uniform float uTime;
        uniform vec3 uCamPos;
        uniform float uBox;
        uniform vec2 uSize;
        uniform vec3 uDrift;
        uniform float uProjScale;
        uniform float uPixelRatio;
        uniform float uTwinkle;
        uniform float uBokeh;
        uniform float uOpacity;
        uniform float uGlow;
        uniform float uGlowResponse;
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vBokeh;
        void main(){
          float t = uTime;
          vec3 p = position + uDrift * t * (0.6 + 0.8 * aSeed.x);
          p.x += sin(t * 0.21 + aSeed.y * 6.2831) * 0.9;
          p.y += sin(t * 0.17 + aSeed.z * 6.2831) * 0.6;
          p.z += cos(t * 0.19 + aSeed.w * 6.2831) * 0.9;
          vec3 rel = mod(p - uCamPos + uBox, 2.0 * uBox) - uBox;
          vec4 mv = viewMatrix * vec4(uCamPos + rel, 1.0);
          float dist = length(mv.xyz);
          float size = mix(uSize.x, uSize.y, aSeed.x * aSeed.x);
          float px = size * uProjScale / max(dist, 0.05);
          float nearK = (1.0 - smoothstep(1.5, 7.5, dist)) * step(0.001, uBokeh);
          float drawn = px + nearK * uBokeh * 10.0 * uPixelRatio;
          float fadeNear = smoothstep(0.5, 2.2, dist);
          float edge = 1.0 - smoothstep(uBox * 0.7, uBox, length(rel));
          float tw = mix(1.0, 0.2 + 0.8 * spow(0.5 + 0.5 * sin(t * (0.8 + aSeed.y * 2.4) + aSeed.z * 40.0), 3.0), uTwinkle);
          float sub = min(px, 1.0);
          vAlpha = uOpacity * fadeNear * edge * tw * sub * mix(1.0, 0.3, nearK) * (1.0 + uGlowResponse * (uGlow - 1.0));
          vBokeh = nearK;
          vColor = mix(uColorA, uColorB, aSeed.w);
          gl_PointSize = clamp(drawn, 1.0, 90.0 * uPixelRatio);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
        varying float vAlpha;
        varying vec3 vColor;
        varying float vBokeh;
        void main(){
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float soft = mix(exp(-d * d * 4.2), (1.0 - smoothstep(0.72, 1.0, d)) * 0.75, vBokeh);
          gl_FragColor = vec4(vColor * soft * vAlpha, 1.0);
        }
      `,
    });

    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }

  setCount(n: number) {
    this.geo.setDrawRange(0, Math.max(0, Math.min(this.max, Math.round(n))));
  }

  get maxCount() {
    return this.max;
  }
}

export interface Emitter {
  origin: THREE.Vector3;
  height: number;
  spread: number;
  count: number;
}

/**
 * Rising streams anchored to fixed emitters: bubbles from thrusters, or mineral
 * smoke from hydrothermal vents (`smoke` mode).
 */
export class BubbleField {
  readonly points: THREE.Points;
  private geo = new THREE.BufferGeometry();
  private originAttr: THREE.BufferAttribute;
  private params: THREE.BufferAttribute;

  constructor(private emitters: Emitter[], seed = 7, smoke = false) {
    let s = seed >>> 0;
    const rand = () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
    const total = emitters.reduce((a, e) => a + e.count, 0);
    const origin = new Float32Array(total * 3);
    const params = new Float32Array(total * 4);
    let i = 0;
    for (const e of emitters) {
      for (let k = 0; k < e.count; k++, i++) {
        origin.set([e.origin.x, e.origin.y, e.origin.z], i * 3);
        params.set([rand(), rand(), e.height * (0.75 + rand() * 0.5), e.spread], i * 4);
      }
    }
    this.originAttr = new THREE.BufferAttribute(origin, 3);
    this.params = new THREE.BufferAttribute(params, 4);
    this.geo.setAttribute('position', this.originAttr);
    this.geo.setAttribute('aParam', this.params);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...pickShared('uTime', 'uFogDensity', 'uProjScale', 'uPixelRatio'),
        uColor: { value: smoke ? new THREE.Color(0.3, 0.52, 0.58) : new THREE.Color(0.5, 0.9, 1.0) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${GLSL_SAFE}
        attribute vec4 aParam;
        uniform float uTime;
        uniform float uFogDensity;
        uniform float uProjScale;
        uniform float uPixelRatio;
        varying float vAlpha;
        void main(){
          float life = fract(uTime * (0.045 + aParam.x * 0.05) + aParam.y);
          float sway = 0.25 + life * aParam.w;
          vec3 p = position + vec3(
            sin(life * 9.0 + aParam.x * 40.0) * sway,
            life * aParam.z,
            cos(life * 7.0 + aParam.y * 40.0) * sway);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float dist = length(mv.xyz);
          ${smoke
    ? `float px = (0.7 + life * 3.4) * uProjScale / max(dist, 0.05);
          float fog = exp(-uFogDensity * uFogDensity * dist * dist);
          vAlpha = smoothstep(0.0, 0.08, life) * spow(1.0 - life, 1.6) * fog * 0.085;
          gl_PointSize = clamp(px, 2.0, 260.0 * uPixelRatio);`
    : `float px = (0.05 + aParam.x * 0.11) * uProjScale / max(dist, 0.05);
          float fog = exp(-uFogDensity * uFogDensity * dist * dist);
          vAlpha = smoothstep(0.0, 0.04, life) * (1.0 - smoothstep(0.65, 1.0, life)) * fog * min(px, 1.0);
          gl_PointSize = clamp(px, 1.5, 40.0 * uPixelRatio);`}
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        ${GLSL_SAFE}
        uniform vec3 uColor;
        varying float vAlpha;
        void main(){
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c) * 2.0;
          ${smoke
    ? `float soft = exp(-d * d * 3.2) * (1.0 - smoothstep(0.75, 1.0, d));
          gl_FragColor = vec4(uColor * soft * vAlpha, 1.0);`
    : `// Hollow ring with a specular highlight: reads as a bubble, not a dot.
          float ring = smoothstep(0.55, 0.9, d) * (1.0 - smoothstep(0.88, 1.0, d));
          float spec = exp(-dot(c - vec2(-0.16, -0.16), c - vec2(-0.16, -0.16)) * 60.0);
          gl_FragColor = vec4(uColor * (ring * 0.8 + spec * 1.2 + 0.06) * vAlpha, 1.0);`}
        }
      `,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }

  /** Moves an emitter (used by the submersible's thrusters). */
  moveEmitter(index: number, origin: THREE.Vector3) {
    const e = this.emitters[index];
    if (!e) return;
    e.origin.copy(origin);
    const start = this.emitters.slice(0, index).reduce((a, x) => a + x.count, 0);
    for (let i = start; i < start + e.count; i++) this.originAttr.setXYZ(i, origin.x, origin.y, origin.z);
    this.originAttr.needsUpdate = true;
  }
}
