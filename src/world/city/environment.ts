import * as THREE from 'three';
import { CITY, PALETTE } from '../../game/config';
import type { BuildingPlan, CityData } from '../../game/types';
import {
  createGlowMaterial,
  createSignTexture,
  createSoftDotTexture,
  createToonMaterial,
} from '../../render/materials';
import { BUILDING_PLANS } from '../plans';
import {
  addBox,
  addCylinder,
  DisposalRegistry,
  InstanceBatch,
} from './batches';

export interface EnvironmentInstance {
  update(dt: number, elapsed: number): void;
}

interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface Placement {
  x: number;
  z: number;
  radius: number;
}

interface SignalLens {
  instanceIndex: number;
  phase: number;
  lens: number;
}

interface FlagAnimation {
  mesh: THREE.Mesh;
  attribute: THREE.BufferAttribute;
  base: Float32Array;
  phase: number;
}

interface BlinkingSign {
  material: THREE.MeshBasicMaterial;
  phase: number;
  baseOpacity: number;
}

interface SignStyle {
  subtext?: string;
  background?: string;
  accent?: string;
  blink?: boolean;
}

function nearestBlockCenter(value: number): number {
  let nearest: number = CITY.blockCenters[0];
  for (const candidate of CITY.blockCenters) {
    if (Math.abs(candidate - value) < Math.abs(nearest - value)) nearest = candidate;
  }
  return nearest;
}

function footprintRect(plan: BuildingPlan, margin = 0): Rect {
  const [x, z] = plan.center;
  return {
    minX: x - plan.footprint.width / 2 - margin,
    maxX: x + plan.footprint.width / 2 + margin,
    minZ: z - plan.footprint.depth / 2 - margin,
    maxZ: z + plan.footprint.depth / 2 + margin,
  };
}

function lotRect(plan: BuildingPlan): Rect {
  const x = nearestBlockCenter(plan.center[0]);
  const z = nearestBlockCenter(plan.center[1]);
  return { minX: x - 28, maxX: x + 28, minZ: z - 28, maxZ: z + 28 };
}

function pointInRect(x: number, z: number, rect: Rect, margin = 0): boolean {
  return (
    x >= rect.minX - margin &&
    x <= rect.maxX + margin &&
    z >= rect.minZ - margin &&
    z <= rect.maxZ + margin
  );
}

function forecourtRect(plan: BuildingPlan, margin = 0): Rect {
  const footprint = footprintRect(plan);
  const lot = lotRect(plan);
  const [x, z] = plan.center;
  switch (plan.entranceSide) {
    case 'south':
      return { minX: footprint.minX - 2, maxX: footprint.maxX + 2, minZ: footprint.maxZ, maxZ: lot.maxZ + margin };
    case 'north':
      return { minX: footprint.minX - 2, maxX: footprint.maxX + 2, minZ: lot.minZ - margin, maxZ: footprint.minZ };
    case 'east':
      return { minX: footprint.maxX, maxX: lot.maxX + margin, minZ: footprint.minZ - 2, maxZ: footprint.maxZ + 2 };
    case 'west':
      return { minX: lot.minX - margin, maxX: footprint.minX, minZ: footprint.minZ - 2, maxZ: footprint.maxZ + 2 };
  }
  // Keep the door approach narrow even though the whole forecourt is a plaza.
  void x;
  void z;
  return footprint;
}

function entranceApproachRect(plan: BuildingPlan): Rect {
  const footprint = footprintRect(plan);
  const lot = lotRect(plan);
  const [x, z] = plan.center;
  switch (plan.entranceSide) {
    case 'south':
      return { minX: x - 3.5, maxX: x + 3.5, minZ: footprint.maxZ, maxZ: lot.maxZ + 4 };
    case 'north':
      return { minX: x - 3.5, maxX: x + 3.5, minZ: lot.minZ - 4, maxZ: footprint.minZ };
    case 'east':
      return { minX: footprint.maxX, maxX: lot.maxX + 4, minZ: z - 3.5, maxZ: z + 3.5 };
    case 'west':
      return { minX: lot.minX - 4, maxX: footprint.minX, minZ: z - 3.5, maxZ: z + 3.5 };
  }
}

/** Procedural streets, plaza, furniture, signals, and distant harbor skyline. */
export function createEnvironment(
  group: THREE.Group,
  data: CityData,
  disposables: DisposalRegistry,
): EnvironmentInstance {
  const solidBoxes = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  const flatBoxes = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  const cylinders = new InstanceBatch(new THREE.CylinderGeometry(1, 1, 1, 8));
  const canopies = new InstanceBatch(new THREE.IcosahedronGeometry(1, 1));
  const glowSpheres = new InstanceBatch(new THREE.SphereGeometry(1, 8, 6));
  const skylineBoxes = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  const skylineWindowBoxes = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));

  const solidMaterial = createToonMaterial(0xffffff);
  const flatMaterial = createToonMaterial(0xffffff);
  const cylinderMaterial = createToonMaterial(0xffffff);
  const canopyMaterial = createToonMaterial(0xffffff, { flatShading: true });
  const glowMaterial = createGlowMaterial(0xffffff);
  // Unlit, fogged colors keep the distant ring cool and atmospheric instead of
  // letting the warm sun turn every tower into the same beige slab.
  const skylineMaterial = createGlowMaterial(0xffffff);
  const skylineWindowMaterial = createGlowMaterial(0xffffff, {
    transparent: true,
    opacity: 0.42,
  });
  // The ring uses pre-hazed colors so distance does not turn every silhouette
  // into the same fog-colored slab. Nearby city geometry keeps scene fog.
  skylineMaterial.fog = false;
  skylineWindowMaterial.fog = false;

  const occupied: Placement[] = [];
  const flags: FlagAnimation[] = [];
  const blinkingSigns: BlinkingSign[] = [];
  const signalLenses: SignalLens[] = [];
  let signCounter = 0;

  const reserve = (x: number, z: number, radius: number): void => {
    occupied.push({ x, z, radius });
  };

  const isBuildingClear = (x: number, z: number, margin: number): boolean =>
    !BUILDING_PLANS.some((plan) => pointInRect(x, z, footprintRect(plan), margin));

  const isApproachClear = (x: number, z: number, margin: number): boolean =>
    !BUILDING_PLANS.some((plan) => pointInRect(x, z, entranceApproachRect(plan), margin));

  const isForecourtClear = (x: number, z: number, margin: number): boolean =>
    !BUILDING_PLANS.some((plan) => pointInRect(x, z, forecourtRect(plan), margin));

  interface FreeOptions {
    checkForecourt?: boolean;
    checkApproach?: boolean;
    checkSpawn?: boolean;
    checkParked?: boolean;
  }

  const isFree = (x: number, z: number, radius: number, options: FreeOptions = {}): boolean => {
    const {
      checkForecourt = false,
      checkApproach = true,
      checkSpawn = true,
      checkParked = true,
    } = options;
    if (!isBuildingClear(x, z, radius + 0.5)) return false;
    if (checkApproach && !isApproachClear(x, z, radius)) return false;
    if (checkForecourt && !isForecourtClear(x, z, radius)) return false;
    if (checkSpawn && Math.hypot(x - 2.5, z - 31) < radius + 2.5) return false;
    if (checkParked) {
      for (const spot of data.parkedCarSpots) {
        const [spotX, , spotZ] = spot.position;
        if (Math.hypot(x - spotX, z - spotZ) < radius + 2.2) return false;
      }
    }
    for (const other of occupied) {
      if (Math.hypot(x - other.x, z - other.z) < radius + other.radius + 0.6) return false;
    }
    return true;
  };

  function buildBatch(
    batch: InstanceBatch,
    material: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean,
  ): void {
    const mesh = batch.build(material, castShadow, receiveShadow);
    group.add(mesh);
    disposables.add(batch.geometry);
    disposables.add(material);
  }

  function addSign(
    text: string,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    rotationY: number,
    style: SignStyle = {},
  ): void {
    if (typeof document === 'undefined') return;
    const phase = signCounter * 1.73;
    signCounter += 1;
    const texture = disposables.add(
      createSignTexture(text, {
        color: PALETTE.paperHex,
        background: style.background ?? PALETTE.inkHex,
        accent: style.accent ?? PALETTE.amberHex,
        subtext: style.subtext,
        neon: true,
      }),
    );
    const material = disposables.add(
      createGlowMaterial(0xffffff, {
        map: texture,
        transparent: true,
        side: THREE.DoubleSide,
      }),
    );
    const geometry = disposables.add(new THREE.PlaneGeometry(width, height));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.rotation.y = rotationY;
    mesh.name = `procedural-sign-${text}`;
    group.add(mesh);
    if (style.blink !== false) {
      blinkingSigns.push({ material, phase, baseOpacity: material.opacity });
    }
  }

  function addTree(x: number, z: number, scale = 1, planter = false): void {
    if (planter) addCylinder(cylinders, x, 0.2, z, 1.15 * scale, 0.4, PALETTE.curb);
    addCylinder(cylinders, x, 1.6 * scale, z, 0.32 * scale, 3.2 * scale, 0x6b4632);
    canopies.add([x, 3.6 * scale, z], [2.3 * scale, 2.7 * scale, 2.3 * scale], PALETTE.treeDark);
    canopies.add(
      [x - 1.1 * scale, 4.1 * scale, z + 0.3 * scale],
      [1.6 * scale, 1.9 * scale, 1.6 * scale],
      PALETTE.treeLight,
    );
    canopies.add(
      [x + 1.0 * scale, 4.0 * scale, z - 0.4 * scale],
      [1.5 * scale, 1.8 * scale, 1.5 * scale],
      PALETTE.grass,
    );
  }

  function addBench(x: number, z: number, alongX = true): void {
    addBox(
      solidBoxes,
      x,
      0.65,
      z,
      alongX ? 3 : 0.8,
      0.18,
      alongX ? 0.8 : 3,
      PALETTE.ochre,
    );
    addBox(
      solidBoxes,
      x + (alongX ? 0 : 0.35),
      1.05,
      z + (alongX ? 0.35 : 0),
      alongX ? 3 : 0.18,
      0.8,
      alongX ? 0.18 : 3,
      PALETTE.ochre,
    );
    for (const offset of [-1.1, 1.1]) {
      addBox(
        solidBoxes,
        x + (alongX ? offset : 0),
        0.32,
        z + (alongX ? 0 : offset),
        alongX ? 0.18 : 0.65,
        0.64,
        alongX ? 0.65 : 0.18,
        PALETTE.ink,
      );
    }
    reserve(x, z, 1.8);
  }

  function addPlanter(x: number, z: number): void {
    addBox(solidBoxes, x, 0.35, z, 3, 0.7, 1.2, PALETTE.brick);
    addBox(flatBoxes, x, 0.72, z, 2.6, 0.08, 0.9, PALETTE.grass);
    canopies.add([x, 1.15, z], [1.1, 0.8, 0.8], PALETTE.treeLight);
    reserve(x, z, 1.5);
  }

  function addKiosk(x: number, z: number, label: string): void {
    addBox(solidBoxes, x, 1.2, z, 3, 2.4, 2.5, PALETTE.teal);
    addBox(solidBoxes, x, 2.55, z, 3.6, 0.25, 3.1, PALETTE.ochre);
    addBox(solidBoxes, x, 1.1, z + 1.35, 2.4, 0.18, 0.55, PALETTE.paperDim);
    addSign(label, x, 2.0, z + 1.31, 2.4, 0.7, 0, {
      subtext: 'OPEN LATE',
      background: PALETTE.tealHex,
      accent: PALETTE.cyanHex,
    });
    reserve(x, z, 2.8);
  }

  function addFlag(x: number, z: number, color: number, phase: number): void {
    addCylinder(cylinders, x, 3.5, z, 0.09, 7, PALETTE.ink);
    glowSpheres.add([x, 7.1, z], [0.18, 0.18, 0.18], PALETTE.amber);
    const geometry = disposables.add(new THREE.PlaneGeometry(3, 1.5, 8, 3));
    const material = disposables.add(createToonMaterial(color, { side: THREE.DoubleSide }));
    const attribute = geometry.getAttribute('position') as THREE.BufferAttribute;
    const base = new Float32Array(attribute.array);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x + 1.5, 6.1, z);
    mesh.name = 'swaying-plaza-flag';
    group.add(mesh);
    flags.push({ mesh, attribute, base, phase });
    reserve(x, z, 0.7);
  }

  function addBollard(x: number, z: number): void {
    addCylinder(cylinders, x, 0.45, z, 0.18, 0.9, PALETTE.ink);
    addCylinder(cylinders, x, 0.78, z, 0.2, 0.12, PALETTE.amber);
    reserve(x, z, 0.35);
  }

  function addHydrant(x: number, z: number): void {
    addCylinder(cylinders, x, 0.42, z, 0.25, 0.84, PALETTE.danger);
    glowSpheres.add([x, 0.88, z], [0.27, 0.22, 0.27], PALETTE.orange);
    addBox(solidBoxes, x, 0.52, z, 0.75, 0.18, 0.18, PALETTE.danger);
    reserve(x, z, 0.5);
  }

  function addBin(x: number, z: number): void {
    addCylinder(cylinders, x, 0.45, z, 0.35, 0.9, PALETTE.slate);
    addCylinder(cylinders, x, 0.94, z, 0.38, 0.1, PALETTE.ink);
    reserve(x, z, 0.5);
  }

  function addLamp(x: number, z: number, withLight: boolean): void {
    addCylinder(cylinders, x, 2.75, z, 0.12, 5.5, PALETTE.ink);
    addBox(solidBoxes, x, 5.45, z, 0.7, 0.12, 0.7, PALETTE.ink);
    glowSpheres.add([x, 5.25, z], [0.34, 0.34, 0.34], PALETTE.amber);
    if (withLight) {
      const light = new THREE.PointLight(PALETTE.amber, 14, 18, 2);
      light.position.set(x, 5.1, z);
      group.add(light);
    }
    reserve(x, z, 0.6);
  }

  function addBillboard(
    x: number,
    z: number,
    rotationY: number,
    text: string,
    subtext: string,
  ): void {
    const normalX = Math.sin(rotationY);
    const normalZ = Math.cos(rotationY);
    const perpendicularX = Math.cos(rotationY);
    const perpendicularZ = -Math.sin(rotationY);
    for (const side of [-1, 1]) {
      addCylinder(
        cylinders,
        x + perpendicularX * 3 * side,
        2.75,
        z + perpendicularZ * 3 * side,
        0.16,
        5.5,
        PALETTE.ink,
      );
    }
    addBox(solidBoxes, x, 5, z, 8.4, 3.4, 0.25, PALETTE.ink, rotationY);
    addSign(text, x + normalX * 0.16, 5, z + normalZ * 0.16, 8, 3, rotationY, {
      subtext,
      background: PALETTE.navyHex,
      accent: PALETTE.orangeHex,
    });
    reserve(x, z, 4.5);
  }

  // Harbor water, city ground, four road lines per axis, and intersections.
  addBox(flatBoxes, 0, -0.35, 0, 900, 0.2, 900, 0x2c6f78);
  addBox(flatBoxes, 0, -0.12, 0, 256, 0.25, 256, PALETTE.asphalt);
  for (const line of CITY.roadLines) {
    addBox(flatBoxes, 0, 0.015, line, 256, 0.03, CITY.roadWidth, PALETTE.asphaltLight);
    addBox(flatBoxes, line, 0.02, 0, CITY.roadWidth, 0.03, 256, PALETTE.asphaltLight);
  }
  for (const x of CITY.roadLines) {
    for (const z of CITY.roadLines) {
      addBox(flatBoxes, x, 0.04, z, CITY.roadWidth, 0.03, CITY.roadWidth, PALETTE.asphalt);
    }
  }

  // Lane dashes stop at intersection boxes so the crossing remains readable.
  for (const line of CITY.roadLines) {
    for (let coordinate = -124; coordinate <= 124; coordinate += 8) {
      const nearIntersection = CITY.roadLines.some((road) => Math.abs(coordinate - road) < 11);
      if (nearIntersection) continue;
      addBox(flatBoxes, coordinate, 0.06, line, 3.2, 0.025, 0.18, PALETTE.paperDim);
      addBox(flatBoxes, line, 0.065, coordinate, 0.18, 0.025, 3.2, PALETTE.paperDim);
    }
  }

  // Zebra crossings on all four approaches to every intersection.
  for (const x of CITY.roadLines) {
    for (const z of CITY.roadLines) {
      for (let stripe = -6; stripe <= 6; stripe += 2.4) {
        addBox(flatBoxes, x + stripe, 0.07, z - 10, 1.2, 0.025, 3.2, PALETTE.paper);
        addBox(flatBoxes, x + stripe, 0.07, z + 10, 1.2, 0.025, 3.2, PALETTE.paper);
        addBox(flatBoxes, x - 10, 0.075, z + stripe, 3.2, 0.025, 1.2, PALETTE.paper);
        addBox(flatBoxes, x + 10, 0.075, z + stripe, 3.2, 0.025, 1.2, PALETTE.paper);
      }
    }
  }

  // Nine block pads, 56m lots, sidewalk rings, and curbs.
  for (const centerZ of CITY.blockCenters) {
    for (const centerX of CITY.blockCenters) {
      addBox(solidBoxes, centerX, 0.02, centerZ, 64, 0.04, 64, PALETTE.sidewalk);
      addBox(solidBoxes, centerX, 0.035, centerZ, 56, 0.05, 56, 0x8f8774);
      for (const side of [-1, 1]) {
        addBox(solidBoxes, centerX + side * 28, 0.07, centerZ, 0.35, 0.1, 56, PALETTE.curb);
        addBox(solidBoxes, centerX, 0.07, centerZ + side * 28, 56, 0.1, 0.35, PALETTE.curb);
        addBox(solidBoxes, centerX + side * 32, 0.06, centerZ, 0.3, 0.08, 64, PALETTE.curb);
        addBox(solidBoxes, centerX, 0.06, centerZ + side * 32, 64, 0.08, 0.3, PALETTE.curb);
      }
    }
  }

  // Forecourts remain open; only the central Meridian plaza receives furniture.
  for (const plan of BUILDING_PLANS) {
    const rect = forecourtRect(plan);
    const width = rect.maxX - rect.minX;
    const depth = rect.maxZ - rect.minZ;
    if (width <= 0 || depth <= 0) continue;
    addBox(
      flatBoxes,
      (rect.minX + rect.maxX) / 2,
      0.075,
      (rect.minZ + rect.maxZ) / 2,
      width,
      0.03,
      depth,
      0xc7b99d,
    );
  }

  // The Meridian plaza is exactly z=9..28, with a clear axial approach at x=2.5.
  addBox(flatBoxes, 0, 0.1, 18.5, 56, 0.04, 19, 0xc9b98f);
  addBox(flatBoxes, 2.5, 0.125, 20.5, 6, 0.025, 23, PALETTE.paperDim);
  for (let x = -24; x <= 24; x += 8) {
    addBox(flatBoxes, x, 0.13, 18.5, 0.12, 0.02, 19, PALETTE.paperDim);
  }
  for (let z = 12; z <= 26; z += 7) {
    addBox(flatBoxes, 0, 0.13, z, 56, 0.02, 0.12, PALETTE.paperDim);
  }

  // Fountain is offset west so the spawn-to-lobby path stays open.
  const fountainX = -10;
  const fountainZ = 18.5;
  addCylinder(cylinders, fountainX, 0.25, fountainZ, 4.2, 0.5, PALETTE.curb);
  addCylinder(cylinders, fountainX, 1.35, fountainZ, 0.55, 2.2, PALETTE.slate);
  addCylinder(cylinders, fountainX, 2.45, fountainZ, 1.8, 0.25, PALETTE.curb);
  reserve(fountainX, fountainZ, 5.2);
  const waterGeometry = disposables.add(new THREE.CylinderGeometry(3.55, 3.55, 0.08, 32));
  const waterMaterial = disposables.add(
    createGlowMaterial(PALETTE.cyan, { transparent: true, opacity: 0.48 }),
  );
  waterMaterial.depthWrite = false;
  const water = new THREE.Mesh(waterGeometry, waterMaterial);
  water.position.set(fountainX, 0.61, fountainZ);
  water.name = 'fountain-water-surface';
  group.add(water);

  const fountainCount = 72;
  const fountainPositions = new Float32Array(fountainCount * 3);
  const fountainGeometry = disposables.add(new THREE.BufferGeometry());
  fountainGeometry.setAttribute('position', new THREE.BufferAttribute(fountainPositions, 3));
  // Canvas textures are unavailable in the Node-based city tests. The browser
  // gets a soft radial dot; tests retain the same lightweight points fallback.
  const fountainTexture =
    typeof document !== 'undefined' ? disposables.add(createSoftDotTexture()) : null;
  const fountainMaterial = disposables.add(
    new THREE.PointsMaterial({
      color: PALETTE.cyan,
      size: 0.18,
      map: fountainTexture,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      alphaTest: 0.01,
      blending: THREE.NormalBlending,
    }),
  );
  const fountainPoints = new THREE.Points(fountainGeometry, fountainMaterial);
  fountainPoints.name = 'animated-fountain-droplets';
  fountainPoints.frustumCulled = false;
  group.add(fountainPoints);
  const fountainSeeds = Array.from({ length: fountainCount }, (_, index) => ({
    angle: index * 2.399963,
    phase: (index % 12) / 12,
    speed: 0.65 + (index % 5) * 0.04,
  }));
  const updateFountain = (elapsed: number): void => {
    fountainSeeds.forEach((seed, index) => {
      const t = (elapsed * seed.speed + seed.phase) % 1;
      const radius = 0.35 + t * 3.3;
      const angle = seed.angle + elapsed * 0.15;
      fountainPositions[index * 3] = fountainX + Math.cos(angle) * radius;
      fountainPositions[index * 3 + 1] = 2.65 + Math.sin(t * Math.PI) * 1.7 - 2 * t;
      fountainPositions[index * 3 + 2] = fountainZ + Math.sin(angle) * radius;
    });
    fountainGeometry.getAttribute('position').needsUpdate = true;
  };
  updateFountain(0);

  // Plaza trees, seating, kiosks, flags, and planters stay off the axial path.
  for (const [x, z] of [
    [-22, 13],
    [22, 13],
    [-22, 26],
    [22, 26],
  ] as const) {
    addTree(x, z, 1.05, true);
    reserve(x, z, 2.5);
  }
  for (const [x, z] of [
    [-17, 12],
    [17, 12],
    [-17, 26],
    [17, 26],
  ] as const) {
    addBench(x, z, true);
  }
  addPlanter(-20, 10.5);
  addPlanter(20, 10.5);
  addKiosk(-24, 20, 'HARBOR KIOSK');
  addKiosk(24, 20, 'SUNSET BITES');
  addFlag(-25, 10, PALETTE.orange, 0.2);
  addFlag(25, 10, PALETTE.cyan, 1.4);
  addFlag(25, 27, PALETTE.amber, 2.6);
  for (const x of [-24, -18, -12, -6, 12, 18, 24]) {
    addBollard(x, 28.5);
  }

  // Bus shelter on the outer sidewalk, clear of the starting muscle car.
  for (const xOffset of [-2.7, 2.7]) {
    for (const zOffset of [-0.9, 0.9]) {
      addCylinder(cylinders, 24 + xOffset, 1.4, 31 + zOffset, 0.1, 2.8, PALETTE.ink);
    }
  }
  addBox(solidBoxes, 24, 2.85, 31, 6, 0.2, 2.4, PALETTE.slate);
  addBox(solidBoxes, 24, 1.55, 30.05, 6, 1.8, 0.15, PALETTE.teal);
  addBench(24, 31, true);
  addSign('HARBOR LINE', 24, 2.1, 32.15, 3.2, 0.8, 0, {
    subtext: 'DISTRICT 09',
    background: PALETTE.navyHex,
    accent: PALETTE.cyanHex,
    blink: false,
  });
  reserve(24, 31, 4);

  // Traffic signal housings and one dynamically colored lens batch.
  const signalGeometry = disposables.add(new THREE.SphereGeometry(1, 8, 6));
  const signalMaterial = disposables.add(createGlowMaterial(0xffffff));
  const signalMesh = new THREE.InstancedMesh(signalGeometry, signalMaterial, 16 * 4 * 3);
  signalMesh.name = 'animated-traffic-signals';
  signalMesh.frustumCulled = false;
  signalMesh.castShadow = false;
  signalMesh.receiveShadow = false;
  group.add(signalMesh);
  const signalMatrix = new THREE.Matrix4();
  const signalPosition = new THREE.Vector3();
  const signalScale = new THREE.Vector3(0.18, 0.18, 0.18);
  const signalQuaternion = new THREE.Quaternion();
  const signalOffColor = new THREE.Color(0x202a30);
  let signalCursor = 0;
  for (const x of CITY.roadLines) {
    for (const z of CITY.roadLines) {
      const corners = [
        [-1, -1],
        [-1, 1],
        [1, -1],
        [1, 1],
      ] as const;
      corners.forEach(([cornerX, cornerZ], cornerIndex) => {
        const sx = x + cornerX * 9;
        const sz = z + cornerZ * 9;
        const dx = x - sx;
        const dz = z - sz;
        const length = Math.hypot(dx, dz) || 1;
        const directionX = dx / length;
        const directionZ = dz / length;
        const rotationY = Math.atan2(directionX, directionZ);
        addCylinder(cylinders, sx, 2.4, sz, 0.12, 4.8, PALETTE.ink);
        addBox(solidBoxes, sx, 4.2, sz, 0.65, 1.5, 0.55, PALETTE.ink, rotationY);
        const phase = (x * 0.83 + z * 0.47 + (cornerIndex % 2) * 6 + 120) % 12;
        for (let lens = 0; lens < 3; lens += 1) {
          signalPosition.set(
            sx + directionX * 0.36,
            4.65 - lens * 0.45,
            sz + directionZ * 0.36,
          );
          signalMatrix.compose(signalPosition, signalQuaternion, signalScale);
          signalMesh.setMatrixAt(signalCursor, signalMatrix);
          signalMesh.setColorAt(signalCursor, signalOffColor);
          signalLenses.push({ instanceIndex: signalCursor, phase, lens });
          signalCursor += 1;
        }
        reserve(sx, sz, 0.8);
      });
    }
  }
  signalMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  if (signalMesh.instanceColor) signalMesh.instanceColor.needsUpdate = true;

  // Street lamps on sidewalk midpoints; entrance approaches and spawn stay clear.
  for (const centerZ of CITY.blockCenters) {
    for (const centerX of CITY.blockCenters) {
      const candidates: ReadonlyArray<readonly [number, number]> = [
        [centerX, centerZ - 31],
        [centerX, centerZ + 31],
        [centerX - 31, centerZ],
        [centerX + 31, centerZ],
      ];
      for (const [x, z] of candidates) {
        if (!isFree(x, z, 0.6)) continue;
        const centralPlazaLamp = centerX === 0 && centerZ === 0 && Math.abs(x) > 20;
        addLamp(x, z, centralPlazaLamp);
      }
    }
  }

  // Billboards and utility poles use the outer sidewalk edges, never the lots.
  addBillboard(-111.5, -30, Math.PI / 2, 'HARBOR 09', 'GOLDEN HOUR');
  addBillboard(111.5, 30, -Math.PI / 2, 'LEVEL THE SKYLINE', 'BRICKFALL');
  addBillboard(-30, 111.5, Math.PI, 'SUNSET MARKET', 'OPEN LATE');
  addBillboard(30, -111.5, 0, 'RADIO 88', 'TUNE IN');

  const wirePositions: number[] = [];
  for (const side of [-111.5, 111.5]) {
    const poleZ = [-80, 0, 80];
    for (const z of poleZ) {
      addCylinder(cylinders, side, 4.25, z, 0.18, 8.5, PALETTE.ink);
      addBox(solidBoxes, side, 7.8, z, 2.4, 0.16, 0.16, PALETTE.ink);
      reserve(side, z, 1);
    }
    for (let span = 0; span < poleZ.length - 1; span += 1) {
      for (const offset of [-0.8, 0.8]) {
        for (let segment = 0; segment < 8; segment += 1) {
          const t0 = segment / 8;
          const t1 = (segment + 1) / 8;
          const z0 = poleZ[span] + (poleZ[span + 1] - poleZ[span]) * t0;
          const z1 = poleZ[span] + (poleZ[span + 1] - poleZ[span]) * t1;
          const y0 = 7.8 - Math.sin(t0 * Math.PI) * 0.6;
          const y1 = 7.8 - Math.sin(t1 * Math.PI) * 0.6;
          wirePositions.push(side + offset, y0, z0, side + offset, y1, z1);
        }
      }
    }
  }
  const wireGeometry = disposables.add(new THREE.BufferGeometry());
  wireGeometry.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3));
  const wireMaterial = disposables.add(
    new THREE.LineBasicMaterial({ color: PALETTE.ink, transparent: true, opacity: 0.65 }),
  );
  const wires = new THREE.LineSegments(wireGeometry, wireMaterial);
  wires.name = 'utility-pole-wires';
  group.add(wires);

  // Pocket greenery uses rejected candidates rather than blocking forecourts.
  for (const centerZ of CITY.blockCenters) {
    for (const centerX of CITY.blockCenters) {
      const candidates: ReadonlyArray<readonly [number, number, number, number]> = [
        [centerX - 20, centerZ - 26, 5, 3],
        [centerX + 20, centerZ - 26, 5, 3],
        [centerX, centerZ - 26, 4, 3],
        [centerX - 20, centerZ + 26, 5, 3],
        [centerX + 20, centerZ + 26, 5, 3],
        [centerX, centerZ + 26, 4, 3],
        [centerX - 26, centerZ, 3, 5],
        [centerX + 26, centerZ, 3, 5],
      ];
      let planted = 0;
      for (const [x, z, width, depth] of candidates) {
        if (planted >= 2) break;
        if (!isFree(x, z, 2.2, { checkForecourt: true })) continue;
        addBox(flatBoxes, x, 0.085, z, width, 0.04, depth, PALETTE.grass);
        addTree(x, z, 0.72, false);
        reserve(x, z, 2.2);
        planted += 1;
      }
    }
  }

  // Small sidewalk props are placed only when the clearance checks pass.
  for (const [x, z] of [
    [31, -30],
    [-31, 30],
    [30, 31],
    [-30, -31],
    [111, -30],
    [-111, 30],
    [30, 111],
    [-30, -111],
  ] as const) {
    if (isFree(x, z, 0.5, { checkForecourt: false })) addHydrant(x, z);
  }
  for (const [x, z] of [
    [-19, 14],
    [19, 14],
    [-19, 24],
    [19, 24],
    [21, 29],
    [-21, 29],
    [-26, 16],
    [26, 16],
  ] as const) {
    if (isFree(x, z, 0.5, { checkForecourt: false })) addBin(x, z);
  }

  // Road patches and manholes add wear without obstructing traffic.
  const patches: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [-80, -40, 3.2, 1.2, 0.3],
    [80, 40, 2.8, 1.1, -0.4],
    [-40, 80, 1.2, 3.4, 0.2],
    [40, -80, 1.1, 3.0, -0.2],
    [0, 120, 3.5, 1.3, 0.1],
    [0, -120, 2.6, 1.2, -0.3],
  ];
  for (const [x, z, width, depth, rotation] of patches) {
    addBox(flatBoxes, x, 0.065, z, width, 0.02, depth, PALETTE.asphalt, rotation);
  }
  for (const [x, z] of [
    [-40, -80],
    [40, 80],
    [-80, 40],
    [80, -40],
    [0, 40],
    [0, -40],
    [-120, 0],
    [120, 0],
  ] as const) {
    addCylinder(cylinders, x, 0.075, z, 0.45, 0.03, PALETTE.ink);
  }

  // Visual-only perimeter guardrails at the exact map bounds.
  for (const side of [-127, 127]) {
    addBox(solidBoxes, 0, 0.75, side, 254, 0.12, 0.12, PALETTE.ochre);
    addBox(solidBoxes, 0, 1.15, side, 254, 0.12, 0.12, PALETTE.ochre);
    addBox(solidBoxes, side, 0.75, 0, 0.12, 0.12, 254, PALETTE.ochre);
    addBox(solidBoxes, side, 1.15, 0, 0.12, 0.12, 254, PALETTE.ochre);
    for (let coordinate = -120; coordinate <= 120; coordinate += 16) {
      addCylinder(cylinders, coordinate, 0.65, side, 0.12, 1.3, PALETTE.ink);
      addCylinder(cylinders, side, 0.65, coordinate, 0.12, 1.3, PALETTE.ink);
    }
  }

  // Thirty-two varied, non-colliding silhouettes form a hazy harbor ring.
  let randomState = 0x9e3779b9;
  const random = (): number => {
    randomState = (randomState * 1664525 + 1013904223) >>> 0;
    return randomState / 4294967296;
  };
  const skylineColors = [0x587080, 0x465f70, 0x668087, 0x82908e, 0x947d70];
  const skylineWindowColors = [0xa7b5ac, 0xc0a08a, 0x91a8aa];
  for (let index = 0; index < 32; index += 1) {
    const angle = (index / 32) * Math.PI * 2 + (random() - 0.5) * 0.08;
    const radius = 250 + random() * 90;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const width = 10 + random() * 14;
    const depth = 10 + random() * 14;
    const height = 28 + random() * 90;
    const color = skylineColors[index % skylineColors.length];
    addBox(skylineBoxes, x, height / 2 - 0.2, z, width, height, depth, color, angle);
    if (index % 3 === 0) {
      addBox(
        skylineBoxes,
        x,
        height + height * 0.09 - 0.2,
        z,
        width * 0.65,
        height * 0.18,
        depth * 0.65,
        color,
        angle,
      );
    }
    if (index % 4 === 0) {
      addBox(skylineBoxes, x, height + 6, z, 0.5, 12, 0.5, PALETTE.ink, angle);
    }
    // Muted horizontal bands and setbacks give the hazy ring a readable
    // architectural rhythm instead of a row of featureless beige slabs.
    if (index % 2 === 0) {
      const windowColor = skylineWindowColors[index % skylineWindowColors.length];
      const bandCount = 3 + (index % 3);
      for (let band = 0; band < bandCount; band += 1) {
        const bandHeight = height * (0.22 + (band / bandCount) * 0.58);
        addBox(
          skylineWindowBoxes,
          x,
          bandHeight,
          z,
          width * 1.025,
          0.8,
          depth * 1.025,
          windowColor,
          angle,
        );
      }
    }
    if (index % 3 === 1) {
      addBox(
        skylineBoxes,
        x,
        height + 2.5,
        z,
        width * 0.42,
        5,
        depth * 0.42,
        color,
        angle,
      );
    }
  }

  buildBatch(solidBoxes, solidMaterial, true, true);
  buildBatch(flatBoxes, flatMaterial, false, true);
  buildBatch(cylinders, cylinderMaterial, true, true);
  buildBatch(canopies, canopyMaterial, true, true);
  buildBatch(glowSpheres, glowMaterial, false, false);
  buildBatch(skylineBoxes, skylineMaterial, false, false);
  buildBatch(skylineWindowBoxes, skylineWindowMaterial, false, false);

  const signalColors = [
    new THREE.Color(0xff3b30),
    new THREE.Color(PALETTE.amber),
    new THREE.Color(PALETTE.cyan),
  ];

  return {
    update: (_dt, elapsed) => {
      updateFountain(elapsed);

      for (const lens of signalLenses) {
        const cycle = ((elapsed + lens.phase) % 12 + 12) % 12;
        const activeLens = cycle < 5 ? 0 : cycle < 10 ? 2 : 1;
        signalMesh.setColorAt(
          lens.instanceIndex,
          lens.lens === activeLens ? signalColors[lens.lens] : signalOffColor,
        );
      }
      if (signalMesh.instanceColor) signalMesh.instanceColor.needsUpdate = true;

      for (const flag of flags) {
        for (let index = 0; index < flag.attribute.count; index += 1) {
          const x = flag.base[index * 3];
          const y = flag.base[index * 3 + 1];
          const weight = (x + 1.5) / 3;
          flag.attribute.setZ(
            index,
            Math.sin(x * 2.4 + elapsed * 4 + flag.phase) * 0.16 * weight,
          );
          flag.attribute.setY(
            index,
            y + Math.sin(elapsed * 3 + flag.phase + x) * 0.035 * weight,
          );
        }
        flag.attribute.needsUpdate = true;
        flag.mesh.geometry.computeVertexNormals();
        flag.mesh.rotation.y = Math.sin(elapsed * 1.8 + flag.phase) * 0.12;
      }

      for (const sign of blinkingSigns) {
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3 + sign.phase);
        sign.material.opacity = sign.baseOpacity * (0.72 + 0.28 * pulse);
      }
    },
  };
}
