export interface JellySpecies {
  id: string;
  name: string;
  latin: string;
  /** Linear RGB used by the shaders. */
  color: [number, number, number];
  scale: number;
  height: number;
  flare: number;
  stripes: number;
  tentacleLen: number;
  tentacles: number;
  arms: number;
  pulseSpeed: number;
  glow: number;
  sizeText: string;
  depthText: string;
  wavelength: string;
  abundance: string;
  summary: string;
  traits: string[];
}

export const JELLY_SPECIES: JellySpecies[] = [
  {
    id: 'cyanea',
    name: '幽光水母',
    latin: 'Abyssalia cyanea',
    color: [0.1, 0.72, 1.0],
    scale: 1.55,
    height: 0.92,
    flare: 0.12,
    stripes: 16,
    tentacleLen: 2.5,
    tentacles: 12,
    arms: 4,
    pulseSpeed: 1.5,
    glow: 1.0,
    sizeText: '伞径 28 cm',
    depthText: '2 400 – 3 400 m',
    wavelength: '472 nm',
    abundance: '常见',
    summary: '基地周围最常见的中层水母，伞缘排列着 16 条辐管，靠规律收缩推进。',
    traits: ['生物荧光：蓝青色', '伞缘触须 12 条', '收缩频率 0.24 Hz'],
  },
  {
    id: 'viridis',
    name: '翠微水母',
    latin: 'Viridis abyssalis',
    color: [0.18, 1.0, 0.48],
    scale: 0.95,
    height: 1.18,
    flare: 0.04,
    stripes: 8,
    tentacleLen: 2.0,
    tentacles: 8,
    arms: 4,
    pulseSpeed: 2.2,
    glow: 1.3,
    sizeText: '伞径 14 cm',
    depthText: '2 800 – 3 100 m',
    wavelength: '508 nm',
    abundance: '稀有',
    summary: '体内共生的荧光蛋白让它发出少见的绿色冷光，常成群聚集在热液喷口附近。',
    traits: ['生物荧光：荧光绿', '伞体高耸', '收缩频率 0.35 Hz'],
  },
  {
    id: 'atolla',
    name: '冠冕水母',
    latin: 'Atolla regina',
    color: [0.06, 0.36, 1.0],
    scale: 2.45,
    height: 0.55,
    flare: 0.26,
    stripes: 24,
    tentacleLen: 3.3,
    tentacles: 16,
    arms: 2,
    pulseSpeed: 1.05,
    glow: 1.15,
    sizeText: '伞径 52 cm',
    depthText: '2 000 – 4 000 m',
    wavelength: '455 nm',
    abundance: '少见',
    summary: '伞体扁平如冠，带有一圈深沟与长拖曳触须，受惊时会释放旋转的蓝光。',
    traits: ['生物荧光：深蓝', '拖曳触须 16 条', '收缩频率 0.17 Hz'],
  },
  {
    id: 'crystallum',
    name: '霜晶水母',
    latin: 'Crystallum frigidum',
    color: [0.55, 0.92, 1.0],
    scale: 1.2,
    height: 1.32,
    flare: -0.06,
    stripes: 12,
    tentacleLen: 3.8,
    tentacles: 10,
    arms: 6,
    pulseSpeed: 1.8,
    glow: 0.9,
    sizeText: '伞径 20 cm',
    depthText: '2 600 – 3 600 m',
    wavelength: '486 nm',
    abundance: '少见',
    summary: '伞体近乎透明，胶质中悬浮着冰晶般的颗粒，触须长度可达伞径的三倍。',
    traits: ['生物荧光：冰青白', '触须极长', '收缩频率 0.29 Hz'],
  },
];

export interface FishSpecies {
  id: string;
  name: string;
  latin: string;
  back: [number, number, number];
  belly: [number, number, number];
  glow: [number, number, number];
  size: number;
  count: number;
  summary: string;
  traits: string[];
}

export const FISH_SPECIES: FishSpecies[] = [
  {
    id: 'lantern',
    name: '灯笼鱼群',
    latin: 'Myctophum lucidus',
    back: [0.1, 0.2, 0.3],
    belly: [0.5, 0.65, 0.75],
    glow: [0.15, 0.9, 1.0],
    size: 0.62,
    count: 150,
    summary: '体侧排列着发光器的小型鱼群，夜间会形成流动的光带。',
    traits: ['体长 9 cm', '发光器 28 个', '群体规模 100 – 300'],
  },
  {
    id: 'hatchet',
    name: '银斧鱼群',
    latin: 'Argyropelecus speculum',
    back: [0.2, 0.26, 0.32],
    belly: [0.75, 0.85, 0.92],
    glow: [0.35, 1.0, 0.6],
    size: 0.5,
    count: 110,
    summary: '体形侧扁如斧，腹部发光器向下照明，用于抵消自身的影子。',
    traits: ['体长 7 cm', '腹部发光', '群体规模 50 – 150'],
  },
  {
    id: 'eel',
    name: '深海鳗群',
    latin: 'Nemichthys tenuis',
    back: [0.05, 0.1, 0.16],
    belly: [0.25, 0.36, 0.45],
    glow: [0.1, 0.7, 1.0],
    size: 1.15,
    count: 70,
    summary: '修长的身体让它们在转向时像飘带一样散开，再迅速重新聚拢。',
    traits: ['体长 60 cm', '长距离巡游', '群体规模 30 – 80'],
  },
];
