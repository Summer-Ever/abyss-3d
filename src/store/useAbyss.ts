import { create } from 'zustand';
import type { AbyssEngine } from '../engine/AbyssEngine';

export type PageId = 'hero' | 'station' | 'codex' | 'missions';
export type ExploreMode = 'free' | 'cruise';
export type LightingPreset = 'day' | 'night';
export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';

export interface HoverInfo {
  kind: 'jelly' | 'station' | 'module' | 'sub' | 'fish';
  id: string | number;
  label: string;
}

export interface Stats {
  fps: number;
  calls: number;
  tris: number;
  scale: number;
}

interface AbyssState {
  ready: boolean;
  progress: number;
  stage: string;
  error: string | null;
  page: PageId;
  mode: ExploreMode;
  lighting: LightingPreset;
  quality: QualityTier;
  particleScale: number;
  jelly: number;
  fish: number;
  module: string | null;
  hover: HoverInfo | null;
  explore: boolean;
  settingsOpen: boolean;
  activeMission: string | null;
  missionProgress: number;
  missionStatus: string;
  missionsDone: Record<string, boolean>;
  stats: Stats;
  toast: string | null;
}

let engine: AbyssEngine | null = null;
export const setEngine = (e: AbyssEngine | null) => {
  engine = e;
};
export const getEngine = () => engine;

const DONE_KEY = 'abyss.missions.done';
function loadDone(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(DONE_KEY) || '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

export const useAbyss = create<AbyssState>(() => ({
  ready: false,
  progress: 0,
  stage: '初始化',
  error: null,
  page: 'hero',
  mode: 'free',
  lighting: 'day',
  quality: 'high',
  particleScale: 1,
  jelly: -1,
  fish: -1,
  module: null,
  hover: null,
  explore: false,
  settingsOpen: false,
  activeMission: null,
  missionProgress: 0,
  missionStatus: '',
  missionsDone: loadDone(),
  stats: { fps: 60, calls: 0, tris: 0, scale: 1 },
  toast: null,
}));

// Imperative actions: mutate the store and command the engine in one place, so
// React components never need effects to talk to the 3D scene.
export const actions = {
  setProgress: (progress: number, stage: string) => useAbyss.setState({ progress, stage }),
  setReady: () => useAbyss.setState({ ready: true, progress: 1 }),
  setError: (error: string | null) => useAbyss.setState({ error }),
  setHover: (hover: HoverInfo | null) => {
    const cur = useAbyss.getState().hover;
    if (cur?.kind === hover?.kind && cur?.id === hover?.id) return;
    useAbyss.setState({ hover });
  },
  setStats: (stats: Stats) => useAbyss.setState({ stats }),
  setQuality: (quality: QualityTier) => {
    useAbyss.setState({ quality });
    engine?.setQuality(quality);
  },
  setParticleScale: (particleScale: number) => {
    useAbyss.setState({ particleScale });
    engine?.setParticleScale(particleScale);
  },
  setLighting: (lighting: LightingPreset) => {
    useAbyss.setState({ lighting });
    engine?.setLighting(lighting);
  },
  setMode: (mode: ExploreMode) => {
    useAbyss.setState({ mode, explore: mode === 'free' ? useAbyss.getState().explore : false });
    engine?.setMode(mode);
  },
  goToPage: (page: PageId) => {
    const s = useAbyss.getState();
    if (s.activeMission && page !== s.page) {
      actions.abortMission();
    }
    useAbyss.setState({ page, mode: 'free', explore: false, jelly: page === 'codex' ? s.jelly : -1, fish: page === 'codex' ? s.fish : -1 });
    engine?.goToPage(page);
  },
  setExplore: (explore: boolean) => {
    useAbyss.setState({ explore, mode: 'free', settingsOpen: false });
    engine?.setMode('free');
  },
  toggleSettings: () => useAbyss.setState((s) => ({ settingsOpen: !s.settingsOpen })),
  selectJelly: (index: number) => {
    useAbyss.setState({ jelly: index, fish: -1 });
    engine?.selectJelly(index);
  },
  nextJelly: () => engine?.nextJelly(),
  selectFish: (school: number) => {
    useAbyss.setState({ fish: school, jelly: -1 });
    engine?.selectFish(school);
  },
  focusModule: (id: string | null) => {
    useAbyss.setState({ module: id });
    engine?.focusModule(id);
  },
  resetView: () => {
    const s = useAbyss.getState();
    if (s.activeMission) actions.abortMission();
    useAbyss.setState({ page: 'hero', mode: 'free', explore: false, jelly: -1, fish: -1, module: null, settingsOpen: false });
    engine?.resetView();
  },
  startMission: (id: string) => {
    const page: PageId = id === 'census' ? 'codex' : id === 'survey' ? 'station' : 'missions';
    useAbyss.setState({ page, mode: 'free', explore: false, activeMission: id, missionProgress: 0, missionStatus: '准备中', jelly: -1, fish: -1 });
    engine?.startMission(id);
  },
  abortMission: () => {
    useAbyss.setState({ activeMission: null, missionProgress: 0, missionStatus: '' });
    engine?.abortMission();
  },
  setMission: (activeMission: string | null, missionProgress: number, missionStatus: string) =>
    useAbyss.setState({ activeMission, missionProgress, missionStatus }),
  completeMission: (id: string) => {
    const done = { ...useAbyss.getState().missionsDone, [id]: true };
    useAbyss.setState({ missionsDone: done, activeMission: null, missionProgress: 1, missionStatus: '已完成' });
    try {
      localStorage.setItem(DONE_KEY, JSON.stringify(done));
    } catch {
      /* storage unavailable */
    }
  },
  toast: (toast: string | null) => useAbyss.setState({ toast }),
};
