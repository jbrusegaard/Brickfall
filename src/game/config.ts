/**
 * BRICKFALL — shared tuning constants.
 * Lead-owned. Feature agents should import values instead of hard-coding duplicates.
 */
import type {
  AABB,
  MaterialKind,
  StructuralKind,
  WeaponDef,
  WeaponId,
} from './types';

export const GAME_TITLE = 'BRICKFALL';
export const GAME_TAGLINE = 'OWN THE STREETS. LEVEL THE SKYLINE.';
export const GAME_SUBTITLE = 'A cel-shaded structural demolition sandbox.';

/** Art direction palette (hex numbers for Three.js, strings for CSS/UI). */
export const PALETTE = {
  ink: 0x0d1620,
  inkHex: '#0d1620',
  paper: 0xf4ecd9,
  paperHex: '#f4ecd9',
  paperDim: 0xd8cdb7,
  paperDimHex: '#d8cdb7',
  orange: 0xff5b35,
  orangeHex: '#ff5b35',
  amber: 0xffc24b,
  amberHex: '#ffc24b',
  teal: 0x1c6c72,
  tealHex: '#1c6c72',
  cyan: 0x54d6cc,
  cyanHex: '#54d6cc',
  brick: 0xb54a36,
  brickHex: '#b54a36',
  cream: 0xe7d2a7,
  creamHex: '#e7d2a7',
  ochre: 0xd99a45,
  ochreHex: '#d99a45',
  slate: 0x3c5a66,
  slateHex: '#3c5a66',
  navy: 0x1b2f3d,
  navyHex: '#1b2f3d',
  mint: 0x9dc6b3,
  mintHex: '#9dc6b3',
  danger: 0xd93a2b,
  dangerHex: '#d93a2b',
  skyTop: 0x1d4f63,
  skyMid: 0xe98b5c,
  skyHorizon: 0xf6c986,
  sun: 0xffd9a0,
  fog: 0xe0a477,
  asphalt: 0x27333b,
  asphaltLight: 0x33434c,
  sidewalk: 0xb9ad96,
  curb: 0xd9ceb8,
  grass: 0x6f9464,
  treeDark: 0x2f5a4b,
  treeLight: 0x5a8a62,
} as const;

/** City grid. Blocks are centered at -80, 0, 80; roads at -120, -40, 40, 120. */
export const CITY = {
  gridSize: 3,
  blockCenters: [-80, 0, 80] as const,
  blockSize: 64,
  roadWidth: 16,
  sidewalkWidth: 4,
  roadLines: [-120, -40, 40, 120] as const,
  /** Half-extent of the drivable / playable city. */
  mapHalf: 127,
  /** Visual horizon distance. */
  skylineRadius: 360,
} as const;

export const MAP_BOUNDS: AABB = {
  minX: -127,
  minY: -10,
  minZ: -127,
  maxX: 127,
  maxY: 120,
  maxZ: 127,
};

export const CAMERA = {
  fov: 62,
  near: 0.08,
  far: 1100,
} as const;

export const PLAYER = {
  maxHp: 100,
  walkSpeed: 5.0,
  sprintSpeed: 8.1,
  aimSpeed: 2.8,
  jumpSpeed: 6.6,
  gravity: 22,
  radius: 0.42,
  height: 1.86,
  eyeHeight: 1.62,
  stepHeight: 0.45,
  respawnDelay: 2.6,
  /** Max distance from the player to enter a car. */
  enterVehicleRange: 4.6,
  /** Player can climb stairs/ramps if slope is reasonable. */
  maxWalkableSlope: 0.9,
} as const;

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  sidearm: {
    id: 'sidearm',
    slot: 1,
    name: 'ROOK .45',
    shortName: 'ROOK',
    tagline: 'Reliable sidearm. Double-tap to crack brick.',
    damage: 36,
    structureDamage: 36,
    vehicleDamage: 28,
    fireRate: 4.4,
    auto: false,
    magazine: 12,
    reserveMax: 96,
    reloadTime: 1.15,
    spread: 0.012,
    aimSpread: 0.004,
    range: 150,
    projectile: 'hitscan',
    recoil: 0.028,
    shake: 0.12,
    tracerColor: 0xffd27a,
  },
  rifle: {
    id: 'rifle',
    slot: 2,
    name: 'MARAUDER AR',
    shortName: 'MARAUDER',
    tagline: 'Full-auto firepower for clearing floors and windshields.',
    damage: 27,
    structureDamage: 31,
    vehicleDamage: 25,
    fireRate: 10.5,
    auto: true,
    magazine: 30,
    reserveMax: 210,
    reloadTime: 1.75,
    spread: 0.02,
    aimSpread: 0.006,
    range: 190,
    projectile: 'hitscan',
    recoil: 0.016,
    shake: 0.08,
    tracerColor: 0xffe2a8,
  },
  rocket: {
    id: 'rocket',
    slot: 3,
    name: 'WRECKER RPG',
    shortName: 'WRECKER',
    tagline: 'Load-bearing walls hate this one trick.',
    damage: 220,
    structureDamage: 250,
    vehicleDamage: 220,
    fireRate: 0.8,
    auto: false,
    magazine: 4,
    reserveMax: 20,
    reloadTime: 2.7,
    spread: 0.005,
    aimSpread: 0.002,
    range: 230,
    projectile: 'rocket',
    rocketSpeed: 58,
    rocketGravity: 6.2,
    explosionRadius: 10.5,
    explosionDamage: 560,
    explosionImpulse: 20,
    recoil: 0.05,
    shake: 0.38,
    tracerColor: 0xff8a4c,
  },
};

export const WEAPON_ORDER: WeaponId[] = ['sidearm', 'rifle', 'rocket'];

/** Structural chunk health before material multipliers. */
export const CHUNK_BASE_HP: Record<StructuralKind, number> = {
  column: 200,
  slab: 130,
  wall: 72,
  facade: 62,
  roof: 72,
  trim: 45,
};

export const MATERIAL_HP_MULT: Record<MaterialKind, number> = {
  concrete: 1.0,
  brick: 0.92,
  steel: 1.25,
  glass: 0.35,
  wood: 0.62,
  stone: 1.15,
  plastic: 0.5,
};

export const MATERIAL_MASS_MULT: Record<MaterialKind, number> = {
  concrete: 1.0,
  brick: 0.88,
  steel: 1.35,
  glass: 0.45,
  wood: 0.55,
  stone: 1.2,
  plastic: 0.35,
};

/** Chaos score awards. */
export const SCORE = {
  chunkByKind: {
    column: 350,
    slab: 220,
    wall: 140,
    facade: 120,
    roof: 150,
    trim: 90,
  } as Record<StructuralKind, number>,
  collapseBonus: 2500,
  landmarkBonus: 7500,
  vehicleDestroy: 900,
  npcDown: 180,
  glassShatter: 35,
  rocketDirectHit: 60,
  comboWindow: 5.5,
  comboStep: 0.25,
  maxCombo: 4,
} as const;

/** Heat is a 0..5 district alert derived from recent chaos. */
export const HEAT = {
  thresholds: [0, 3500, 9000, 17000, 28000, 42000],
  decayPerSecond: 160,
} as const;

export const VEHICLE = {
  maxHp: 240,
  /** Impact speed (m/s) above which vehicle-to-structure damage starts. */
  damageSpeedThreshold: 4.5,
  /** How strongly vehicles damage chunks on collision. */
  structureImpactScale: 9,
  explosionRadius: 9.5,
  explosionDamage: 470,
  explosionImpulse: 18,
  playerExitOffset: 2.8,
} as const;

export const DESTRUCTION = {
  /** Debris bodies simulated at once. Older sleeping debris is recycled first. */
  maxDebris: 1500,
  /** Debris below this speed and near the ground can go to sleep. */
  sleepSpeed: 0.35,
  sleepDelay: 1.1,
  /** Seconds a piece of debris remains after sleeping before fading out. */
  debrisLifetime: 55,
  /** Cap on connected components that can be detached in one damage event. */
  maxDetachPerEvent: 900,
  /** A building counts as leveled when this much of it is destroyed or detached. */
  leveledThreshold: 0.62,
  /** Delay per graph hop from the breach during progressive collapse. */
  collapseHopDelay: 0.045,
  maxCollapseDelay: 2.6,
} as const;

export const QUALITY_DEFAULTS = {
  high: {
    pixelRatio: 2,
    shadowMapSize: 2048,
    shadows: true,
    postProcess: true,
    debris: 1500,
  },
  low: {
    pixelRatio: 1,
    shadowMapSize: 1024,
    shadows: false,
    postProcess: true,
    debris: 700,
  },
} as const;

/** World units are meters. One block of this size is one voxel-ish structural bay. */
export const BAY_SIZE = 6.0;

export const OBJECTIVE_DEFS = [
  {
    id: 'enter-city',
    title: 'CLOCK IN',
    description: 'Find your feet. Head north into The Meridian lobby.',
    target: 1,
    reward: 500,
    hint: 'Follow the gold awning on the south face.',
  },
  {
    id: 'first-collapse',
    title: 'BRING IT DOWN',
    description: 'Collapse any building in the district.',
    target: 1,
    reward: 2500,
    hint: 'Aim for the ground-floor columns with the WRECKER.',
  },
  {
    id: 'level-meridian',
    title: 'CHECK OUT',
    description: 'Level The Meridian, the five-story landmark hotel.',
    target: 1,
    reward: 7500,
    hint: 'Hit its base columns, then finish the upper floors.',
  },
] as const;
