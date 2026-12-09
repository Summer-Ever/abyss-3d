import * as THREE from 'three';
import gsap from 'gsap';

export interface OrbitState {
  tx: number; ty: number; tz: number;
  radius: number;
  theta: number;
  phi: number;
}

export interface RigLimits {
  minRadius: number;
  maxRadius: number;
  minPhi: number;
  maxPhi: number;
}

export const HERO_VIEW: OrbitState = { tx: 0, ty: 15, tz: 0, radius: 94, theta: 0.62, phi: 1.43 };
export const HERO_LIMITS: RigLimits = { minRadius: 34, maxRadius: 210, minPhi: 0.3, maxPhi: 1.62 };

const CRUISE_DURATION = 84;

const CRUISE_POS: [number, number, number][] = [
  [60, 34, 88], [44, 10, 32], [10, 15, 47], [-24, 17, 41], [-46, 21, 53], [-30, 41, 6],
  [20, 35, -53], [46, 41, -10], [92, 46, 44],
];
const CRUISE_TGT: [number, number, number][] = [
  [0, 14, 0], [0, 13, 0], [0, 14, 0], [-10, 12, 20], [-32, 14, 39], [0, 19, 0],
  [30, 10, -20], [10, 28, 30], [0, 14, 0],
];

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: 'orbit' | 'cruise' = 'orbit';
  cur: OrbitState = { ...HERO_VIEW };
  goal: OrbitState = { ...HERO_VIEW };
  limits: RigLimits = { ...HERO_LIMITS };
  follow: (() => THREE.Vector3 | null) | null = null;
  autoDrift = true;
  idle = 0;
  /** Screen-space composition shift in viewport fractions (positive x moves content right). */
  viewShift = { x: 0, y: 0 };
  viewport = { w: 1, h: 1 };

  onClick: ((x: number, y: number) => void) | null = null;
  onHover: ((x: number, y: number) => void) | null = null;
  onUserInput: (() => void) | null = null;

  private el: HTMLElement | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private downAt = { x: 0, y: 0, t: 0 };
  private moved = 0;
  private pinch = 0;
  private lastHover = 0;
  private tween: gsap.core.Tween | null = null;
  private blendTween: gsap.core.Tween | null = null;
  private cruiseBlend = 0;
  private cruiseU = 0;

  private readonly posCurve: THREE.CatmullRomCurve3;
  private readonly tgtCurve: THREE.CatmullRomCurve3;
  private readonly orbitPos = new THREE.Vector3();
  private readonly orbitTarget = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly domeCenter: THREE.Vector3;
  private offsetActive = false;

  constructor(
    aspect: number,
    private heightAt: (x: number, z: number) => number,
    domeCenter: THREE.Vector3,
  ) {
    this.camera = new THREE.PerspectiveCamera(44, aspect, 0.3, 900);
    this.domeCenter = domeCenter;
    this.posCurve = new THREE.CatmullRomCurve3(CRUISE_POS.map((p) => new THREE.Vector3(...p)), true, 'catmullrom', 0.5);
    this.tgtCurve = new THREE.CatmullRomCurve3(CRUISE_TGT.map((p) => new THREE.Vector3(...p)), true, 'catmullrom', 0.5);
    this.applyOrbit();
  }

  // ------------------------------------------------------------------ input
  attach(el: HTMLElement) {
    this.el = el;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.onContext);
  }

  detach() {
    const el = this.el;
    if (!el) return;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointermove', this.onMove);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onUp);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContext);
    this.el = null;
  }

  private ndc(e: PointerEvent): [number, number] {
    const r = this.el!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)];
  }

  private onContext = (e: Event) => e.preventDefault();

  private onDown = (e: PointerEvent) => {
    if (!this.el) return;
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events have no capturable pointer */
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) {
      this.downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.moved = 0;
    } else if (this.pointers.size === 2) {
      this.pinch = this.pinchDistance();
      this.moved = 999;
    }
  };

  private pinchDistance() {
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  }

  private onMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      // Hover feedback (mouse only, throttled).
      if (e.pointerType === 'mouse' && this.onHover) {
        const now = performance.now();
        if (now - this.lastHover > 50) {
          this.lastHover = now;
          const [x, y] = this.ndc(e);
          this.onHover(x, y);
        }
      }
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    this.moved += Math.abs(dx) + Math.abs(dy);
    if (this.pointers.size === 1) {
      if (this.moved > 5) {
        this.interrupt();
        const sens = e.pointerType === 'touch' ? 0.0062 : 0.0046;
        this.goal.theta -= dx * sens;
        this.goal.phi = clamp(this.goal.phi - dy * sens, this.limits.minPhi, this.limits.maxPhi);
        this.idle = 0;
      }
    } else if (this.pointers.size === 2) {
      const d = this.pinchDistance();
      this.interrupt();
      this.goal.radius = clamp((this.goal.radius * this.pinch) / d, this.limits.minRadius, this.limits.maxRadius);
      this.pinch = d;
      this.idle = 0;
    }
  };

  private onUp = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.el) {
      try {
        this.el.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    }
    if (this.pointers.size === 0 && this.moved < 6 && performance.now() - this.downAt.t < 420) {
      const [x, y] = this.ndc(e);
      this.onClick?.(x, y);
    }
    if (this.pointers.size < 2) this.pinch = 0;
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.interrupt();
    const unit = e.deltaMode === 1 ? 32 : 1;
    this.goal.radius = clamp(this.goal.radius * Math.exp(e.deltaY * unit * 0.0011), this.limits.minRadius, this.limits.maxRadius);
    this.idle = 0;
  };

  // ------------------------------------------------------------ transitions
  /** Stops any scripted motion and hands control to the user without a jump. */
  interrupt() {
    this.idle = 0;
    if (this.tween) {
      this.tween.kill();
      this.tween = null;
      this.onUserInput?.();
    }
    if (this.mode === 'cruise') {
      this.leaveCruise();
      this.onUserInput?.();
    }
  }

  flyTo(state: Partial<OrbitState>, limits?: Partial<RigLimits>, duration = 2.4, ease = 'power3.inOut') {
    if (this.mode === 'cruise') this.leaveCruise();
    this.tween?.kill();
    if (limits) this.limits = { ...this.limits, ...limits };
    const target: OrbitState = { ...this.cur, ...state };
    // Shortest way round.
    let dTheta = (target.theta - this.cur.theta) % (Math.PI * 2);
    if (dTheta > Math.PI) dTheta -= Math.PI * 2;
    if (dTheta < -Math.PI) dTheta += Math.PI * 2;
    target.theta = this.cur.theta + dTheta;
    target.radius = clamp(target.radius, this.limits.minRadius, this.limits.maxRadius);
    target.phi = clamp(target.phi, this.limits.minPhi, this.limits.maxPhi);
    this.idle = 0;
    this.tween = gsap.to(this.cur, {
      ...target,
      duration,
      ease,
      onUpdate: () => {
        Object.assign(this.goal, this.cur);
      },
      onComplete: () => {
        this.tween = null;
      },
    });
  }

  snapTo(state: OrbitState, limits?: RigLimits) {
    this.tween?.kill();
    this.tween = null;
    if (this.mode === 'cruise') this.leaveCruise();
    Object.assign(this.cur, state);
    Object.assign(this.goal, state);
    if (limits) this.limits = { ...limits };
  }

  reset(duration = 2.4) {
    this.follow = null;
    this.flyTo(HERO_VIEW, HERO_LIMITS, duration);
  }

  startCruise() {
    if (this.mode === 'cruise') return;
    this.tween?.kill();
    this.tween = null;
    this.follow = null;
    // Enter the path at the point closest to where the camera already is.
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < 96; i++) {
      const u = i / 96;
      const d = this.posCurve.getPointAt(u, this.tmp).distanceToSquared(this.camera.position);
      if (d < bestD) {
        bestD = d;
        best = u;
      }
    }
    this.cruiseU = best;
    this.mode = 'cruise';
    this.blendTween?.kill();
    this.blendTween = gsap.to(this, { cruiseBlend: 1, duration: 3.4, ease: 'power2.inOut' });
  }

  leaveCruise() {
    if (this.mode !== 'cruise') return;
    this.blendTween?.kill();
    this.blendTween = null;
    // Convert the current free pose into orbit coordinates: no visual discontinuity.
    const off = this.tmp.copy(this.camera.position).sub(this.look);
    const radius = Math.max(4, off.length());
    Object.assign(this.cur, {
      tx: this.look.x,
      ty: this.look.y,
      tz: this.look.z,
      radius,
      phi: Math.acos(clamp(off.y / radius, -1, 1)),
      theta: Math.atan2(off.x, off.z),
    });
    Object.assign(this.goal, this.cur);
    this.limits = { ...HERO_LIMITS };
    this.mode = 'orbit';
    this.cruiseBlend = 0;
  }

  get isTransitioning() {
    return this.tween !== null || this.blendTween !== null;
  }

  // ----------------------------------------------------------------- update
  private applyOrbit() {
    const s = this.cur;
    const sp = Math.sin(s.phi);
    this.orbitPos.set(s.tx + s.radius * sp * Math.sin(s.theta), s.ty + s.radius * Math.cos(s.phi), s.tz + s.radius * sp * Math.cos(s.theta));
    this.orbitTarget.set(s.tx, s.ty, s.tz);
  }

  setViewport(w: number, h: number) {
    this.viewport.w = w;
    this.viewport.h = h;
    this.camera.aspect = w / h;
    this.applyViewOffset();
  }

  private applyViewOffset() {
    const { x, y } = this.viewShift;
    if (Math.abs(x) < 1e-4 && Math.abs(y) < 1e-4) {
      if (this.offsetActive) {
        this.camera.clearViewOffset();
        this.offsetActive = false;
      }
      return;
    }
    this.camera.setViewOffset(this.viewport.w, this.viewport.h, -x * this.viewport.w, -y * this.viewport.h, this.viewport.w, this.viewport.h);
    this.offsetActive = true;
  }

  update(dt: number, t: number) {
    this.idle += dt;
    const cam = this.camera;

    if (this.follow) {
      const f = this.follow();
      if (f) {
        const kf = 1 - Math.exp(-dt * 5);
        this.cur.tx += (f.x - this.cur.tx) * kf;
        this.cur.ty += (f.y - this.cur.ty) * kf;
        this.cur.tz += (f.z - this.cur.tz) * kf;
        this.goal.tx = f.x;
        this.goal.ty = f.y;
        this.goal.tz = f.z;
      }
    } else if (this.autoDrift && this.idle > 7 && !this.tween && this.mode === 'orbit') {
      this.goal.theta += dt * 0.022;
    }

    if (!this.tween) {
      const k = 1 - Math.exp(-dt * 6.5);
      this.cur.tx += (this.goal.tx - this.cur.tx) * k;
      this.cur.ty += (this.goal.ty - this.cur.ty) * k;
      this.cur.tz += (this.goal.tz - this.cur.tz) * k;
      this.cur.radius += (this.goal.radius - this.cur.radius) * k;
      this.cur.theta += (this.goal.theta - this.cur.theta) * k;
      this.cur.phi += (this.goal.phi - this.cur.phi) * k;
    }
    this.applyOrbit();

    if (this.mode === 'cruise') {
      this.cruiseU = (this.cruiseU + dt / CRUISE_DURATION) % 1;
      const b = this.cruiseBlend;
      this.posCurve.getPointAt(this.cruiseU, this.tmp);
      cam.position.lerpVectors(this.orbitPos, this.tmp, b);
      this.tgtCurve.getPointAt(this.cruiseU, this.tmp);
      this.look.lerpVectors(this.orbitTarget, this.tmp, b);
    } else {
      cam.position.copy(this.orbitPos);
      this.look.copy(this.orbitTarget);
    }

    // Stay above the seabed and outside the dome.
    const minY = this.heightAt(cam.position.x, cam.position.z) + 2.4;
    if (cam.position.y < minY) cam.position.y = minY;
    const d = this.tmp.copy(cam.position).sub(this.domeCenter);
    const dl = d.length();
    if (dl < 25) cam.position.copy(this.domeCenter).addScaledVector(d.normalize(), 25);

    // Hand-held drift keeps static shots alive.
    cam.position.y += Math.sin(t * 0.37) * 0.06;
    cam.lookAt(this.look);
    cam.rotateZ(Math.sin(t * 0.23) * 0.004);
    cam.rotateX(Math.sin(t * 0.31 + 1.0) * 0.003);
    this.applyViewOffset();
  }

  /** World-space point the camera is looking at. */
  get lookTarget() {
    return this.look;
  }
}
