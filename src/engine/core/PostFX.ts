import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { GLSL_NOISE, GLSL_SAFE, shared, type Disposer } from './shared';

const FINAL_FRAGMENT = /* glsl */ `
  ${GLSL_NOISE}
  ${GLSL_SAFE}
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform mat4 uProjInv;
  uniform mat4 uViewInv;
  uniform vec3 uCamPos;
  uniform float uTime;
  uniform float uDay;
  uniform float uExposure;
  uniform float uFogDensity;
  uniform vec3 uHazeColor;
  uniform float uHaze;
  uniform float uGrain;
  uniform float uAberration;
  uniform float uVignette;
  uniform float uFade;
  uniform float uFlash;
  uniform vec2 uResolution;
  varying vec2 vUv;

  vec3 aces(vec3 x){
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  vec3 toSRGB(vec3 c){
    return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }

  void main(){
    vec2 uv = vUv;
    // Slow refractive wobble: the water is never perfectly still.
    uv += vec2(sin(uv.y * 16.0 + uTime * 0.8), cos(uv.x * 13.0 + uTime * 0.65)) * 0.0011;
    vec2 c = uv - 0.5;
    float r2 = dot(c, c);
    vec2 off = c * r2 * uAberration;
    vec3 col;
    col.r = texture2D(tDiffuse, uv + off).r;
    col.g = texture2D(tDiffuse, uv).g;
    col.b = texture2D(tDiffuse, uv - off).b;
    col = finite3(col);

    // Second fog layer: height-dependent haze with drifting wisps, reconstructed
    // from the depth buffer so it wraps around geometry without hard edges.
    float depth = texture2D(tDepth, uv).x;
    if (depth < 0.99995) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 vp = uProjInv * ndc;
      vp /= abs(vp.w) > 1e-6 ? vp.w : 1.0;
      vec3 wp = (uViewInv * vp).xyz;
      vec3 ray = wp - uCamPos;
      float L = length(ray);
      float fall = 0.05;
      float t = ray.y * fall;
      float integ = abs(t) > 0.001 ? (1.0 - exp(-t)) / t : 1.0;
      float od = uFogDensity * 2.4 * exp(-uCamPos.y * fall) * L * integ;
      float wisp = vnoise2(wp.xz * 0.03 + vec2(uTime * 0.03, wp.y * 0.06 - uTime * 0.02));
      float f = 1.0 - exp(-od * (0.55 + 0.9 * wisp));
      col = mix(col, uHazeColor, clamp(f * uHaze, 0.0, 1.0));
    }

    // Light bleeding down from above.
    col += vec3(0.006, 0.03, 0.05) * smoothstep(0.3, 1.05, vUv.y) * uDay;

    float vig = 1.0 - smoothstep(0.22, 0.98, length(c * vec2(1.0, 1.18)));
    col *= mix(1.0, vig, uVignette);

    col = aces(finite3(col) * uExposure);
    // Cool the shadows, keep highlights clean.
    col = col * vec3(0.93, 1.0, 1.07) + vec3(0.0, 0.003, 0.01);
    float g = hash12(gl_FragCoord.xy + fract(uTime) * 311.0) - 0.5;
    col += g * uGrain;
    col += vec3(0.25, 0.9, 1.0) * uFlash;
    col = toSRGB(clamp(col, 0.0, 1.0)) * uFade;
    gl_FragColor = vec4(col, 1.0);
  }
`;

class FinalPass extends ShaderPass {
  constructor(private camera: THREE.PerspectiveCamera) {
    super({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        uProjInv: { value: new THREE.Matrix4() },
        uViewInv: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uTime: shared.uTime,
        uDay: shared.uDay,
        uExposure: { value: 1 },
        uFogDensity: shared.uFogDensity,
        uHazeColor: { value: new THREE.Color() },
        uHaze: { value: 0.5 },
        uGrain: { value: 0.016 },
        uAberration: { value: 0.012 },
        uVignette: { value: 0.85 },
        uFade: { value: 1 },
        uFlash: { value: 0 },
        uResolution: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main(){
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: FINAL_FRAGMENT,
    });
    // Renders straight to the screen, so the composer must not swap buffers: the
    // scene's depth stays in readBuffer for the next frame.
    this.needsSwap = false;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ) {
    const u = this.uniforms;
    u.tDepth.value = readBuffer.depthTexture;
    (u.uProjInv.value as THREE.Matrix4).copy(this.camera.projectionMatrixInverse);
    (u.uViewInv.value as THREE.Matrix4).copy(this.camera.matrixWorld);
    (u.uCamPos.value as THREE.Vector3).setFromMatrixPosition(this.camera.matrixWorld);
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

export class PostFX {
  readonly composer: EffectComposer;
  readonly bloom: UnrealBloomPass;
  readonly final: FinalPass;
  private rt: THREE.WebGLRenderTarget;
  private w = 2;
  private h = 2;
  private samples: number;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    samples: number,
    disposer: Disposer,
  ) {
    this.samples = samples;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.w = size.x;
    this.h = size.y;
    this.rt = this.makeTarget();
    this.composer = new EffectComposer(renderer, this.rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.42, 0.62, 0.9);
    // A single NaN/Inf texel would be smeared over the whole frame by the blur chain
    // and turn the screen black, so non-finite input never reaches the mips.
    const highPass = this.bloom.materialHighPassFilter;
    highPass.fragmentShader = /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform vec3 defaultColor;
      uniform float defaultOpacity;
      uniform float luminosityThreshold;
      uniform float smoothWidth;
      varying vec2 vUv;
      void main(){
        vec4 texel = texture2D(tDiffuse, vUv);
        if (any(isnan(texel.rgb)) || any(isinf(texel.rgb))) texel.rgb = vec3(0.0);
        texel.rgb = min(texel.rgb, vec3(48.0));
        float v = luminance(texel.xyz);
        vec4 outputColor = vec4(defaultColor.rgb, defaultOpacity);
        float alpha = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, v);
        gl_FragColor = mix(outputColor, texel, alpha);
      }`;
    highPass.needsUpdate = true;
    this.composer.addPass(this.bloom);
    this.final = new FinalPass(camera);
    this.composer.addPass(this.final);
    disposer.track(this.bloom);
    disposer.track(this.final.material);
  }

  private makeTarget(): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(this.w, this.h);
    const rt = new THREE.WebGLRenderTarget(this.w, this.h, {
      type: THREE.HalfFloatType,
      depthTexture,
      samples: this.samples,
    });
    return rt;
  }

  setSize(deviceW: number, deviceH: number) {
    this.w = Math.max(2, Math.floor(deviceW));
    this.h = Math.max(2, Math.floor(deviceH));
    this.composer.setSize(this.w, this.h);
    (this.final.uniforms.uResolution.value as THREE.Vector2).set(this.w, this.h);
  }

  /** MSAA can only change by rebuilding the render targets. */
  setSamples(samples: number) {
    if (samples === this.samples) return;
    this.samples = samples;
    const old = this.rt;
    this.rt = this.makeTarget();
    this.composer.reset(this.rt);
    old.depthTexture?.dispose();
    old.dispose();
  }

  setBloomEnabled(on: boolean) {
    this.bloom.enabled = on;
  }

  get uniforms() {
    return this.final.uniforms;
  }

  render(dt: number) {
    this.composer.render(dt);
  }

  dispose() {
    this.composer.dispose();
    this.rt.depthTexture?.dispose();
    this.rt.dispose();
  }
}
