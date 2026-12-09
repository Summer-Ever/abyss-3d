import * as THREE from 'three';
import gsap from 'gsap';
import { Disposer, shared } from './core/shared';
import { createNoise } from './core/noise';
import { createEnvironment, type Environment, type LightingPreset } from './core/Environment';
import { PostFX } from './core/PostFX';
import { CameraRig, HERO_LIMITS, HERO_VIEW, type OrbitState, type RigLimits } from './core/CameraRig';
import { createTerrain, createHeightField } from './world/Terrain';
import { createStation, type StationSystem } from './world/Station';
import { createJellyfish, type JellyfishSystem } from './world/Jellyfish';
import { createFishSchools, type FishSystem } from './world/FishSchools';
import { BubbleField, ParticleField } from './world/Particles';
import { BeamSystem, type BeamSpec } from './world/Beams';
import { BlinkLights } from './world/BlinkLights';
import { createSubmersible, type SubSystem } from './world/Submersible';
import { createManta, type MantaSystem } from './world/Manta';
import { createVents, type VentSystem } from './world/Vents';
import { Reticle } from './world/Reticle';
import { actions, useAbyss, type ExploreMode, type PageId, type QualityTier } from '../store/useAbyss';
import { FISH_SPECIES, JELLY_SPECIES } from '../data/species';

export interface FrameInfo {
  fps: number;
  calls: number;
  tris: number;
  depth: number;
  heading: number;
  pitch: number;
  yawN: number;
  pitchN: number;
  x: number;
  y: number;
  z: number;
  time: number;
}

interface Tier {
  dpr: number;
  msaa: number;
  bloom: boolean;
  snow: number;
  plankton: number;
  fish: number;
  jellies: number;
  rocks: number;
  rays: number;
}

const TIERS: Record<QualityTier, Tier> = {
  low: { dpr: 1, msaa: 0, bloom: false, snow: 5000, plankton: 2500, fish: 0.5, jellies: 16, rocks: 0.5, rays: 4 },
  medium: { dpr: 1.25, msaa: 0, bloom: true, snow: 12000, plankton: 5000, fish: 0.75, jellies: 26, rocks: 0.8, rays: 6 },
  high: { dpr: 1.75, msaa: 4, bloom: true, snow: 22000, plankton: 9000, fish: 1, jellies: 36, rocks: 1, rays: 8 },
  ultra: { dpr: 2, msaa: 4, bloom: true, snow: 34000, plankton: 14000, fish: 1, jellies: 42, rocks: 1, rays: 9 },
};

const STATION_VIEW: OrbitState = { tx: 0, ty: 14.9, tz: 0, radius: 46, theta: 0.5, phi: 1.3 };
const STATION_LIMITS: RigLimits = { minRadius: 27, maxRadius: 95, minPhi: 0.3, maxPhi: 1.62 };
const CODEX_VIEW: OrbitState = { tx: -20, ty: 20, tz: 28, radius: 52, theta: -0.65, phi: 1.42 };
const CODEX_LIMITS: RigLimits = { minRadius: 7, maxRadius: 130, minPhi: 0.3, maxPhi: 1.62 };
const CLOSE_LIMITS: RigLimits = { minRadius: 5, maxRadius: 90, minPhi: 0.3, maxPhi: 1.62 };
const INTRO_VIEW: OrbitState = { tx: 0, ty: 30, tz: 0, radius: 215, theta: 0.2, phi: 0.95 };

const nextTick = () => new Promise<void>((r) => setTimeout(r, 0));

function raySphere(ray: THREE.Ray, c: THREE.Vector3, r: number): number {
  const d2 = ray.direction.distanceToSquared(c);
  if (d2 > r * r) return -1;
  const tca = c.clone().sub(ray.origin).dot(ray.direction);
  const thc = Math.sqrt(r * r - d2);
  const t = tca - thc;
  return t > 0 ? t : tca + thc;
}

interface Hit {
  kind: 'jelly' | 'station' | 'module' | 'sub' | 'fish';
  id: string | number;
  t: number;
  pos: THREE.Vector3;
  radius: number;
  label: string;
}

interface Mission {
  id: string;
  step: number;
  t: number;
  progress: number;
  status: string;
  found: Set<number>;
}

export class AbyssEngine {
  private canvas!: HTMLCanvasElement;
  private container!: HTMLElement;
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private disposer = new Disposer();
  private env!: Environment;
  private post!: PostFX;
  private rig!: CameraRig;
  private station!: StationSystem;
  private jellies!: JellyfishSystem;
  private fish!: FishSystem;
  private snow!: ParticleField;
  private plankton!: ParticleField;
  private beams!: BeamSystem;
  private sub!: SubSystem;
  private manta!: MantaSystem;
  private vents!: VentSystem;
  private reticle!: Reticle;
  private pulse!: Reticle;
  private wake!: BubbleField;
  private scanBeam!: BeamSpec;
  private godRays: BeamSpec[] = [];
  private heightAt!: (x: number, z: number) => number;
  private terrainRocks: ((k: number) => void) | null = null;

  private raf = 0;
  private running = false;
  private last = 0;
  private time = 0;
  private tier: QualityTier = 'high';
  private particleScale = 1;
  private dynScale = 1;
  private size = { w: 1, h: 1 };
  private page: PageId = 'hero';
  private frameCbs = new Set<(f: FrameInfo) => void>();
  private anchors = new Map<string, HTMLElement>();
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private mission: Mission | null = null;
  private missionPush = 0;
  private observer: ResizeObserver | null = null;
  private fpsEma = 60;
  private slowFor = 0;
  private fastFor = 0;
  private statTimer = 0;
  private selectedJelly = -1;
  private selectedFish = -1;
  private shiftTween: gsap.core.Tween | null = null;
  private adaptive = true;
  private maxDt = 0.05;

  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly followPos = new THREE.Vector3();
  private readonly info: FrameInfo = {
    fps: 60, calls: 0, tris: 0, depth: 3000, heading: 0, pitch: 0, yawN: 0, pitchN: 0, x: 0, y: 0, z: 0, time: 0,
  };

  static async create(container: HTMLElement): Promise<AbyssEngine> {
    const engine = new AbyssEngine();
    await engine.init(container);
    return engine;
  }

  // ------------------------------------------------------------------- init
  private async init(container: HTMLElement) {
    this.container = container;
    const canvas = document.createElement('canvas');
    canvas.className = 'abyss-canvas';
    container.appendChild(canvas);
    this.canvas = canvas;

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
    } catch {
      throw new Error('WEBGL_UNAVAILABLE');
    }
    const r = this.renderer;
    r.setClearColor(0x000000, 1);
    r.toneMapping = THREE.NoToneMapping;
    r.info.autoReset = false;
    r.debug.checkShaderErrors = true;

    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const small = Math.min(window.screen.width, window.screen.height) < 700;
    const mobile = coarse || small;
    const cores = navigator.hardwareConcurrency || 4;
    this.tier = mobile ? (cores <= 4 ? 'low' : 'medium') : cores <= 4 ? 'medium' : 'high';
    // Debug overrides: ?q=low|medium|high|ultra and ?noadapt (disable adaptive resolution).
    const params = new URLSearchParams(window.location.search);
    const forced = params.get('q') as QualityTier | null;
    if (forced && forced in TIERS) this.tier = forced;
    this.adaptive = !params.has('noadapt');
    this.maxDt = Math.max(0.05, Math.min(0.5, Number(params.get('dt')) || 0.05));
    const skipIntro = params.has('skipintro');
    actions.setQuality(this.tier);

    const noise = createNoise(20261209);
    this.heightAt = createHeightField(noise);
    this.env = createEnvironment(this.scene, this.disposer);
    this.env.setEnvironmentMap(r);

    actions.setProgress(0.12, '生成海底地形');
    await nextTick();
    const terrain = createTerrain(noise, this.disposer, this.heightAt);
    this.terrainRocks = terrain.setRockDensity;
    this.scene.add(terrain.group);

    actions.setProgress(0.34, '构建科研基地');
    await nextTick();
    const lights = new BlinkLights();
    this.station = createStation(this.disposer, this.heightAt, lights);
    this.scene.add(this.station.group);
    const lightMesh = lights.build();
    this.disposer.trackObject(lightMesh);
    this.scene.add(lightMesh);
    this.vents = createVents(this.disposer, noise, this.heightAt);
    this.scene.add(this.vents.group);

    actions.setProgress(0.56, '放流生物群落');
    await nextTick();
    this.jellies = createJellyfish(this.disposer, noise, this.heightAt);
    this.scene.add(this.jellies.group);
    this.fish = createFishSchools(this.disposer, noise, this.heightAt);
    this.scene.add(this.fish.group);
    this.manta = createManta(this.disposer, noise, this.heightAt);
    this.scene.add(this.manta.group);

    actions.setProgress(0.74, '注入海水与粒子');
    await nextTick();
    this.snow = new ParticleField(
      { maxCount: 36000, box: 42, size: [0.03, 0.14], drift: [0.34, -0.1, 0.2], twinkle: 0.15, bokeh: 1, colorA: 0x9fc4d6, colorB: 0xd8eef6, opacity: 0.5, glowResponse: 0.15 },
      11,
    );
    this.plankton = new ParticleField(
      { maxCount: 15000, box: 58, size: [0.05, 0.2], drift: [0.1, 0.05, -0.08], twinkle: 1, bokeh: 0.6, colorA: 0x25d9ff, colorB: 0x52ffa0, opacity: 0.75, glowResponse: 1.1 },
      23,
    );
    this.scene.add(this.snow.points, this.plankton.points);

    const smoke = new BubbleField(this.vents.smoke, 5, true);
    const ventBubbles = new BubbleField(this.vents.bubbles, 9, false);
    this.wake = new BubbleField([{ origin: new THREE.Vector3(), height: 9, spread: 0.7, count: 70 }], 13, false);
    this.scene.add(smoke.points, ventBubbles.points, this.wake.points);
    this.disposer.trackObject(smoke.points);
    this.disposer.trackObject(ventBubbles.points);
    this.disposer.trackObject(this.wake.points);

    this.sub = createSubmersible(this.disposer);
    this.scene.add(this.sub.group);

    this.beams = new BeamSystem();
    this.scene.add(this.beams.mesh);
    this.disposer.trackObject(this.beams.mesh);
    // Light shafts from above.
    const raySpots: [number, number][] = [[-30, 22], [26, -36], [62, 42], [-72, -30], [2, 64], [-58, 72], [84, -62], [12, -84], [-10, -20]];
    raySpots.slice(0, TIERS.ultra.rays).forEach(([x, z]) => {
      this.godRays.push({
        origin: new THREE.Vector3(x, 152, z),
        dir: new THREE.Vector3(0, -1, 0),
        length: 178,
        radius: 20 + noise.rand() * 16,
        taper: 0.1,
        intensity: 0.07 + noise.rand() * 0.05,
        phase: noise.rand(),
        streak: 1.2,
        kind: 0,
      });
    });
    this.godRays.forEach((b) => this.beams.add(b));
    this.station.searchlights.forEach((b) => this.beams.add(b));
    this.sub.beams.forEach((b) => this.beams.add(b));
    this.scanBeam = { origin: new THREE.Vector3(), dir: new THREE.Vector3(0, -1, 0), length: 10, radius: 2.4, taper: 0.12, intensity: 0, phase: 0.8, streak: 2, kind: 1 };
    this.beams.add(this.scanBeam);
    this.beams.flush();

    this.reticle = new Reticle(this.disposer);
    this.pulse = new Reticle(this.disposer);
    this.scene.add(this.reticle.mesh, this.pulse.mesh);

    actions.setProgress(0.86, '校准光学系统');
    await nextTick();
    const w = container.clientWidth || window.innerWidth || 1280;
    const h = container.clientHeight || window.innerHeight || 720;
    this.rig = new CameraRig(w / h, this.heightAt, this.station.domeCenter);
    this.rig.attach(canvas);
    this.rig.onClick = (x, y) => this.handleClick(x, y);
    this.rig.onHover = (x, y) => this.handleHover(x, y);
    this.rig.onUserInput = () => {
      if (useAbyss.getState().mode === 'cruise') actions.setMode('free');
    };
    this.post = new PostFX(r, this.scene, this.rig.camera, TIERS[this.tier].msaa, this.disposer);
    this.applyQuality();
    this.resize();

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    document.addEventListener('visibilitychange', this.onVisibility);

    actions.setProgress(0.96, '下潜完成');
    await nextTick();

    // Cinematic descent: start far above in the dark, then settle into the hero shot.
    this.rig.snapTo(skipIntro ? HERO_VIEW : INTRO_VIEW, HERO_LIMITS);
    const fade = this.post.uniforms.uFade as THREE.IUniform<number>;
    fade.value = skipIntro ? 1 : 0;
    // Render one hidden frame through the real pipeline so every shader is compiled
    // before the curtain lifts.
    this.tick(performance.now());
    this.running = false;
    cancelAnimationFrame(this.raf);
    gsap.to(fade, { value: 1, duration: 3.2, ease: 'power2.out' });
    if (!skipIntro) this.rig.flyTo(HERO_VIEW, HERO_LIMITS, 7.5, 'power3.out');
    this.applyViewShift(true);

    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
    actions.setReady();
  }

  // ------------------------------------------------------------- public API
  onFrame(cb: (f: FrameInfo) => void) {
    this.frameCbs.add(cb);
    return () => {
      this.frameCbs.delete(cb);
    };
  }

  registerAnchor(name: string, el: HTMLElement) {
    this.anchors.set(name, el);
    return () => {
      if (this.anchors.get(name) === el) this.anchors.delete(name);
    };
  }

  goToPage(page: PageId) {
    this.page = page;
    this.rig.follow = null;
    this.selectedJelly = -1;
    this.selectedFish = -1;
    this.jellies.setFocus(-1);
    this.station.setInteriorBoost(page === 'station' ? 1 : 0);
    this.applyViewShift(false);
    if (page === 'hero') this.rig.flyTo(HERO_VIEW, HERO_LIMITS, 2.6);
    else if (page === 'station') this.rig.flyTo(STATION_VIEW, STATION_LIMITS, 2.6);
    else if (page === 'codex') this.rig.flyTo(CODEX_VIEW, CODEX_LIMITS, 2.6);
    else {
      this.rig.follow = () => this.sub.position;
      this.rig.flyTo({ radius: 30, phi: 1.32 }, CLOSE_LIMITS, 2.6);
    }
  }

  resetView() {
    this.abortMission();
    this.goToPage('hero');
  }

  setMode(mode: ExploreMode) {
    if (mode === 'cruise') {
      this.selectedJelly = -1;
      this.selectedFish = -1;
      this.jellies.setFocus(-1);
      this.rig.startCruise();
    } else if (this.rig.mode === 'cruise') {
      this.rig.leaveCruise();
    }
  }

  setLighting(preset: LightingPreset) {
    this.env.apply(preset);
  }

  setQuality(tier: QualityTier) {
    if (tier === this.tier) return;
    this.tier = tier;
    this.dynScale = 1;
    this.applyQuality();
    this.resize();
  }

  setParticleScale(k: number) {
    this.particleScale = k;
    this.applyParticles();
  }

  private ensureFree() {
    if (useAbyss.getState().mode === 'cruise') useAbyss.setState({ mode: 'free' });
  }

  selectJelly(index: number) {
    this.ensureFree();
    this.selectedJelly = index;
    this.selectedFish = -1;
    this.jellies.setFocus(index);
    if (index < 0) {
      this.rig.follow = null;
      return;
    }
    const sp = this.jellies.speciesOf(index);
    const follow = () => this.jellies.getCenter(index, this.followPos).addScaledVector(this.v1.set(0, 1, 0), 0.2 * sp.scale);
    this.rig.follow = follow;
    this.rig.flyTo({ radius: 5.5 + sp.scale * 4.2, phi: 1.34 }, CLOSE_LIMITS, 2.0);
    if (this.mission?.id === 'census' && this.mission.step === 0) {
      this.mission.found.add(JELLY_SPECIES.indexOf(sp));
      this.mission.progress = Math.min(1, this.mission.found.size / 3);
      this.mission.status = `已记录 ${this.mission.found.size} / 3 个物种`;
      if (this.mission.found.size >= 3) this.finishMission();
    }
  }

  nextJelly() {
    const n = this.jellies.getCount();
    if (n === 0) return;
    const cur = this.selectedJelly;
    const curSp = cur >= 0 ? this.jellies.speciesOf(cur).id : '';
    for (let k = 1; k <= n; k++) {
      const i = (Math.max(0, cur) + k) % n;
      if (this.jellies.speciesOf(i).id !== curSp) {
        actions.selectJelly(i);
        return;
      }
    }
  }

  selectFish(school: number) {
    this.ensureFree();
    this.selectedFish = school;
    this.selectedJelly = -1;
    this.jellies.setFocus(-1);
    if (school < 0) {
      this.rig.follow = null;
      return;
    }
    this.rig.follow = () => this.fish.leaderPos(school, this.followPos);
    this.rig.flyTo({ radius: 15 + this.fish.radiusOf(school), phi: 1.36 }, CLOSE_LIMITS, 2.2);
  }

  focusModule(id: string | null) {
    const a = this.station.anchors;
    if (!id || id === 'dome') {
      this.rig.follow = null;
      this.rig.flyTo(STATION_VIEW, STATION_LIMITS, 2.2);
      return;
    }
    const target = a[id];
    if (!target) return;
    const radius = id === 'pod' ? 24 : id === 'drill' ? 30 : 30;
    this.rig.follow = null;
    this.rig.flyTo({ tx: target.x, ty: target.y - 3, tz: target.z, radius, phi: 1.32 }, CLOSE_LIMITS, 2.4);
  }

  // ---------------------------------------------------------------- missions
  startMission(id: string) {
    this.abortMission();
    const m: Mission = { id, step: 0, t: 0, progress: 0, status: '准备中', found: new Set() };
    this.mission = m;
    if (id === 'vent') {
      this.page = 'missions';
      this.applyViewShift(false);
      this.rig.follow = () => this.sub.position;
      this.rig.flyTo({ radius: 26, phi: 1.28 }, CLOSE_LIMITS, 2.4);
      const dest = this.vents.field.clone().add(new THREE.Vector3(-6, 9.5, 7));
      this.sub.setDestination(dest, () => {
        m.step = 1;
        m.t = 0;
        m.status = '机械臂采样中';
      });
      m.status = '深潜器前往热液喷口';
    } else if (id === 'census') {
      this.page = 'codex';
      this.applyViewShift(false);
      this.rig.flyTo(CODEX_VIEW, CODEX_LIMITS, 2.6);
      m.status = '点击 3 只不同种类的水母';
    } else if (id === 'survey') {
      this.page = 'station';
      this.applyViewShift(false);
      this.station.setInteriorBoost(1);
      m.status = '巡检：聚变核心';
      this.rig.follow = null;
      this.flyToSurveyPoint(0);
    }
  }

  private flyToSurveyPoint(step: number) {
    const a = this.station.anchors[step === 0 ? 'core' : step === 1 ? 'hydro' : 'dock'];
    this.rig.flyTo({ tx: a.x, ty: a.y - 1.5, tz: a.z, radius: 27, phi: 1.3, theta: 0.5 + step * 1.7 }, CLOSE_LIMITS, 2.6);
  }

  abortMission() {
    if (!this.mission) return;
    this.mission = null;
    this.sub.setDestination(null);
    this.scanBeam.intensity = 0;
    this.pulse.hide();
  }

  private finishMission() {
    const id = this.mission?.id;
    if (!id) return;
    this.mission = null;
    this.sub.setDestination(null);
    this.scanBeam.intensity = 0;
    this.pulse.hide();
    actions.completeMission(id);
    actions.toast('任务完成 · 数据已回传');
    window.setTimeout(() => actions.toast(null), 3200);
  }

  private updateMission(dt: number) {
    const m = this.mission;
    if (!m) return;
    m.t += dt;
    if (m.id === 'vent') {
      if (m.step === 1) {
        m.progress = this.sub.work(9);
        this.v1.copy(this.vents.field).add(this.v2.set(0, 8, 0)).sub(this.sub.position);
        const len = this.v1.length();
        this.scanBeam.origin.copy(this.sub.position);
        this.scanBeam.dir.copy(this.v1).normalize();
        this.scanBeam.length = len;
        this.scanBeam.intensity = 0.55 + 0.3 * Math.sin(this.time * 7);
        if (m.progress >= 1) this.finishMission();
      } else {
        const d = this.sub.position.distanceTo(this.vents.field);
        m.progress = Math.max(0, Math.min(0.45, (1 - (d - 12) / 70) * 0.45));
      }
    } else if (m.id === 'census') {
      const ph = (this.time % 2.8) / 2.8;
      this.pulse.pulse(this.v1.set(-26, 22, 34), 6 + ph * 30, true, (1 - ph) * 0.55);
    } else if (m.id === 'survey') {
      const stepLen = 6.4;
      m.progress = Math.min(1, m.t / (stepLen * 3));
      if (m.t > stepLen * (m.step + 1)) {
        m.step++;
        if (m.step >= 3) {
          this.finishMission();
          return;
        }
        m.status = m.step === 1 ? '巡检：水培舱' : '巡检：停泊舱';
        this.flyToSurveyPoint(m.step);
      }
    }
    this.missionPush -= dt;
    if (this.missionPush <= 0) {
      this.missionPush = 0.12;
      actions.setMission(m.id, m.progress, m.status);
    }
  }

  // ------------------------------------------------------------- interaction
  private pick(x: number, y: number, slack: number): Hit | null {
    this.raycaster.setFromCamera(this.ndc.set(x, y), this.rig.camera);
    const ray = this.raycaster.ray;
    const out: { hit: Hit | null; t: number } = { hit: null, t: Infinity };
    const consider = (hit: Hit) => {
      if (hit.t > 0 && hit.t < out.t) {
        out.t = hit.t;
        out.hit = hit;
      }
    };
    const j = this.jellies.pick(ray, slack);
    if (j >= 0) {
      const sp = this.jellies.speciesOf(j);
      const c = this.jellies.getCenter(j, new THREE.Vector3());
      consider({ kind: 'jelly', id: j, t: Math.max(0.01, c.clone().sub(ray.origin).dot(ray.direction)), pos: c, radius: sp.scale * 1.75, label: sp.name });
    }
    for (const p of this.station.pickables) {
      const t = raySphere(ray, p.center, p.radius);
      if (t > 0) consider({ kind: p.kind, id: p.id, t, pos: p.center.clone(), radius: p.radius * 1.12, label: p.label });
    }
    const ts = raySphere(ray, this.sub.position, 3.6 * slack);
    if (ts > 0) consider({ kind: 'sub', id: 'sub', t: ts, pos: this.sub.position.clone(), radius: 4.2, label: '深潜器 · 探索者号' });
    const f = this.fish.pick(ray);
    if (f >= 0) {
      const c = this.fish.leaderPos(f, new THREE.Vector3());
      consider({ kind: 'fish', id: f, t: Math.max(0.01, c.clone().sub(ray.origin).dot(ray.direction)), pos: c, radius: 7.5, label: FISH_SPECIES[f].name });
    }
    return out.hit;
  }

  private handleClick(x: number, y: number) {
    const hit = this.pick(x, y, 1.35);
    if (!hit) {
      if (this.selectedJelly >= 0) actions.selectJelly(-1);
      return;
    }
    if (hit.kind === 'jelly') actions.selectJelly(hit.id as number);
    else if (hit.kind === 'fish') actions.selectFish(hit.id as number);
    else if (hit.kind === 'sub') actions.goToPage('missions');
    else {
      actions.goToPage('station');
      actions.focusModule(hit.id as string);
    }
  }

  private handleHover(x: number, y: number) {
    const hit = this.pick(x, y, 1.1);
    if (!hit) {
      actions.setHover(null);
      this.reticle.hide();
      this.canvas.style.cursor = '';
      return;
    }
    actions.setHover({ kind: hit.kind, id: hit.id, label: hit.label });
    this.canvas.style.cursor = 'pointer';
    const flat = hit.kind === 'station' || hit.kind === 'module';
    if (flat) this.reticle.show(hit.pos, hit.radius, true);
    else this.reticle.show(hit.pos, hit.radius, false);
  }

  // ------------------------------------------------------------------ frame
  private tick = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const rawDt = (now - this.last) / 1000;
    this.last = now;
    const dt = Math.min(this.maxDt, Math.max(0, rawDt));
    this.time += dt;
    shared.uTime.value = this.time;
    const t = this.time;

    this.jellies.update(dt, t);
    this.fish.update(dt, t, this.rig.camera.position);
    this.sub.update(dt, t);
    this.manta.update(dt, t);
    this.station.update(dt, t);
    this.wake.moveEmitter(0, this.sub.wake);
    this.updateMission(dt);

    // Animate the light shafts and searchlights.
    for (let i = 0; i < this.godRays.length; i++) {
      const b = this.godRays[i];
      b.dir.set(Math.sin(t * 0.05 + i * 1.3) * 0.16, -1, Math.cos(t * 0.04 + i * 2.1) * 0.14).normalize();
    }
    this.station.searchlights.forEach((b, i) => {
      const a0 = i * 1.5708 + 0.4;
      const sway = Math.sin(t * 0.12 + i * 1.7) * 0.6;
      const tilt = i < 4 ? -0.3 + Math.sin(t * 0.08 + i) * 0.16 : -0.52;
      b.dir.set(Math.cos(a0 + sway), tilt, Math.sin(a0 + sway)).normalize();
    });
    this.beams.flush();

    this.rig.update(dt, t);
    this.reticle.update(dt, this.rig.camera);
    this.pulse.update(dt, this.rig.camera);

    const g = this.env.grade;
    this.post.bloom.strength = g.bloom;
    const u = this.post.uniforms;
    (u.uExposure as THREE.IUniform<number>).value = g.exposure;
    (u.uHaze as THREE.IUniform<number>).value = g.hazeAmt;
    (u.uHazeColor as THREE.IUniform<THREE.Color>).value.copy(g.haze);

    this.renderer.info.reset();
    this.post.render(dt);

    this.updateAnchors();
    this.updateInfo(rawDt);
    for (const cb of this.frameCbs) cb(this.info);
  };

  private updateAnchors() {
    if (this.anchors.size === 0) return;
    const cam = this.rig.camera;
    const { w, h } = this.size;
    for (const [name, el] of this.anchors) {
      const p = this.anchorPoint(name, this.v1);
      p.applyMatrix4(cam.matrixWorldInverse);
      const behind = p.z > -0.6;
      p.applyMatrix4(cam.projectionMatrix);
      const x = (p.x * 0.5 + 0.5) * w;
      const y = (-p.y * 0.5 + 0.5) * h;
      const visible = !behind && p.z < 1 && x > -120 && x < w + 120 && y > -120 && y < h + 120;
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      el.style.visibility = visible ? 'visible' : 'hidden';
    }
  }

  private anchorPoint(name: string, out: THREE.Vector3): THREE.Vector3 {
    const a = this.station.anchors;
    if (name === 'sub') return out.copy(this.sub.position).add(this.v2.set(0, 2.2, 0));
    if (name === 'vent') return out.copy(this.vents.field).add(this.v2.set(0, 13, 0));
    if (name === 'jelly') {
      const i = this.selectedJelly >= 0 ? this.selectedJelly : 0;
      return this.jellies.getCenter(i, out).add(this.v2.set(0, this.jellies.getRadius(i) * 1.1, 0));
    }
    if (name === 'fish') {
      const i = this.selectedFish >= 0 ? this.selectedFish : 0;
      return this.fish.leaderPos(i, out);
    }
    return out.copy(a[name] ?? a.dome);
  }

  private updateInfo(rawDt: number) {
    const cam = this.rig.camera;
    const info = this.info;
    cam.getWorldDirection(this.v1);
    let heading = THREE.MathUtils.radToDeg(Math.atan2(this.v1.x, -this.v1.z));
    if (heading < 0) heading += 360;
    info.heading = heading;
    info.pitch = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(this.v1.y, -1, 1)));
    info.yawN = ((heading + 180) % 360) / 180 - 1;
    info.pitchN = info.pitch / 90;
    info.x = cam.position.x;
    info.y = cam.position.y;
    info.z = cam.position.z;
    info.depth = 3000 - cam.position.y * 4;
    info.time = this.time;
    shared.uCamPos.value.copy(cam.position);

    if (rawDt > 0 && rawDt < 1) {
      this.fpsEma += (1 / rawDt - this.fpsEma) * 0.06;
    }
    info.fps = this.fpsEma;
    info.calls = this.renderer.info.render.calls;
    info.tris = this.renderer.info.render.triangles;

    this.statTimer -= rawDt;
    if (this.statTimer <= 0) {
      this.statTimer = 0.5;
      actions.setStats({ fps: Math.round(this.fpsEma), calls: info.calls, tris: info.tris, scale: this.dynScale });
    }

    // Adaptive quality: trade pixels for frame rate, never the other way round.
    if (!this.adaptive) return;
    if (this.fpsEma < 31) {
      this.slowFor += rawDt;
      this.fastFor = 0;
    } else if (this.fpsEma > 54) {
      this.fastFor += rawDt;
      this.slowFor = 0;
    } else {
      this.slowFor = 0;
      this.fastFor = 0;
    }
    if (this.slowFor > 2.5 && this.dynScale > 0.56) {
      this.slowFor = 0;
      this.dynScale = Math.max(0.55, this.dynScale * 0.84);
      this.resize();
      actions.toast('已自动降低渲染分辨率以保持流畅');
      window.setTimeout(() => actions.toast(null), 2600);
    } else if (this.slowFor > 4 && this.dynScale <= 0.56 && this.tier !== 'low') {
      // Resolution scaling is exhausted: shed geometry and effects too.
      this.slowFor = 0;
      this.tier = this.tier === 'ultra' ? 'high' : this.tier === 'high' ? 'medium' : 'low';
      this.dynScale = 0.8;
      useAbyss.setState({ quality: this.tier });
      this.applyQuality();
      this.resize();
      actions.toast('已自动切换到更低的渲染质量');
      window.setTimeout(() => actions.toast(null), 2600);
    } else if (this.fastFor > 8 && this.dynScale < 1) {
      this.fastFor = 0;
      this.dynScale = Math.min(1, this.dynScale * 1.1);
      this.resize();
    }
  }

  // ----------------------------------------------------------------- config
  private applyQuality() {
    const tier = TIERS[this.tier];
    this.jellies.setCount(tier.jellies);
    this.fish.setDensity(tier.fish);
    this.terrainRocks?.(tier.rocks);
    this.post.setSamples(tier.msaa);
    this.post.setBloomEnabled(tier.bloom);
    this.applyParticles();
  }

  private applyParticles() {
    const tier = TIERS[this.tier];
    this.snow.setCount(tier.snow * this.particleScale);
    this.plankton.setCount(tier.plankton * this.particleScale);
  }

  private shiftFor(page: PageId) {
    const portrait = this.size.h > this.size.w * 1.05;
    if (page === 'hero') return portrait ? { x: 0, y: -0.1 } : { x: 0.13, y: 0.02 };
    return portrait ? { x: 0, y: -0.13 } : { x: -0.13, y: 0 };
  }

  private applyViewShift(immediate: boolean) {
    const s = this.shiftFor(this.page);
    this.shiftTween?.kill();
    if (immediate) {
      this.rig.viewShift.x = s.x;
      this.rig.viewShift.y = s.y;
    } else {
      this.shiftTween = gsap.to(this.rig.viewShift, { x: s.x, y: s.y, duration: 2.4, ease: 'power3.inOut' });
    }
  }

  private resize = () => {
    const w = this.container.clientWidth || 1280;
    const h = this.container.clientHeight || 720;
    const portraitBefore = this.size.h > this.size.w * 1.05;
    this.size = { w, h };
    const pr = Math.min(window.devicePixelRatio || 1, TIERS[this.tier].dpr) * this.dynScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.post.setSize(Math.round(w * pr), Math.round(h * pr));
    this.rig.setViewport(w, h);
    const fov = THREE.MathUtils.degToRad(this.rig.camera.fov);
    shared.uProjScale.value = (h * pr) / (2 * Math.tan(fov / 2));
    shared.uPixelRatio.value = pr;
    const portrait = h > w * 1.05;
    if (portrait !== portraitBefore) this.applyViewShift(true);
  };

  private onVisibility = () => {
    this.last = performance.now();
  };

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.running = false;
    cancelAnimationFrame(this.raf);
    actions.setError('图形上下文丢失，正在尝试恢复…');
  };

  private onContextRestored = () => {
    actions.setError(null);
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  };

  // ---------------------------------------------------------------- teardown
  dispose() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.observer?.disconnect();
    this.rig?.detach();
    this.canvas?.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas?.removeEventListener('webglcontextrestored', this.onContextRestored);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.shiftTween?.kill();
    gsap.killTweensOf(this.rig?.cur);
    gsap.killTweensOf(this.rig?.viewShift);
    this.frameCbs.clear();
    this.anchors.clear();
    this.disposer.dispose();
    this.post?.dispose();
    this.renderer?.dispose();
    this.canvas?.remove();
  }
}
