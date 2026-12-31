import * as THREE from 'three';
import { createGlowMaterial, createSignTexture, createToonMaterial } from '../../render/materials';
import type { BuildingPlan, GlassPaneDef, StructuralChunkDef, Vec3, WalkSurface } from '../../game/types';

export interface DecorationResult {
  group: THREE.Group;
  meshCount: number;
}

const MAX_DECORATION_MESHES = 1150;

function floorBase(plan: BuildingPlan, floor: number): number {
  return floor === 0 ? 0 : plan.groundFloorHeight + (floor - 1) * plan.floorHeight;
}

function roofBase(plan: BuildingPlan): number {
  return floorBase(plan, plan.floors - 1) + (plan.floors === 1 ? plan.groundFloorHeight : plan.floorHeight);
}

function cssColor(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

function rotationForSide(side: GlassPaneDef['facing']): number {
  if (side === 'north') return Math.PI;
  if (side === 'east') return Math.PI / 2;
  if (side === 'west') return -Math.PI / 2;
  return 0;
}

/** Shared-geometry decoration factory. All meshes carry a structural host id. */
class DecorationFactory {
  readonly group = new THREE.Group();
  meshCount = 0;
  private readonly unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 8);
  private readonly unitSphere = new THREE.SphereGeometry(1, 8, 6);
  private readonly unitPlane = new THREE.PlaneGeometry(1, 1);
  private readonly frameGeometry: THREE.ShapeGeometry;
  private readonly materials = new Map<string, THREE.Material>();
  private readonly chunks = new Map<number, StructuralChunkDef[]>();
  private readonly panes = new Map<number, GlassPaneDef[]>();
  private readonly walks = new Map<number, WalkSurface[]>();

  constructor(
    private readonly plans: BuildingPlan[],
    chunks: StructuralChunkDef[],
    panes: GlassPaneDef[],
    walks: WalkSurface[],
  ) {
    this.group.name = 'building-decorations';
    for (const chunk of chunks) {
      const list = this.chunks.get(chunk.buildingId) ?? [];
      list.push(chunk);
      this.chunks.set(chunk.buildingId, list);
    }
    for (const pane of panes) {
      const list = this.panes.get(pane.buildingId) ?? [];
      list.push(pane);
      this.panes.set(pane.buildingId, list);
    }
    for (const walk of walks) {
      const list = this.walks.get(walk.buildingId) ?? [];
      list.push(walk);
      this.walks.set(walk.buildingId, list);
    }
    const shape = new THREE.Shape();
    shape.moveTo(-0.5, -0.5);
    shape.lineTo(0.5, -0.5);
    shape.lineTo(0.5, 0.5);
    shape.lineTo(-0.5, 0.5);
    shape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-0.42, -0.42);
    hole.lineTo(-0.42, 0.42);
    hole.lineTo(0.42, 0.42);
    hole.lineTo(0.42, -0.42);
    hole.closePath();
    shape.holes.push(hole);
    this.frameGeometry = new THREE.ShapeGeometry(shape);
  }

  private material(color: number, glow = false, doubleSided = false): THREE.Material {
    const key = `${color}:${glow}:${doubleSided}`;
    const cached = this.materials.get(key);
    if (cached) return cached;
    const material = glow
      ? createGlowMaterial(color, { side: doubleSided ? THREE.DoubleSide : THREE.FrontSide })
      : createToonMaterial(color, { side: doubleSided ? THREE.DoubleSide : THREE.FrontSide });
    this.materials.set(key, material);
    return material;
  }

  private host(buildingId: number, point: Vec3, kinds?: string[]): StructuralChunkDef | undefined {
    const all = this.chunks.get(buildingId) ?? [];
    const preferred = kinds ? all.filter((chunk) => kinds.includes(chunk.kind)) : all;
    const candidates = preferred.length ? preferred : all;
    let best: StructuralChunkDef | undefined;
    let bestDistance = Infinity;
    for (const chunk of candidates) {
      const dx = chunk.center[0] - point.x;
      const dy = chunk.center[1] - point.y;
      const dz = chunk.center[2] - point.z;
      const distance = dx * dx + dy * dy + dz * dz;
      if (distance < bestDistance) {
        best = chunk;
        bestDistance = distance;
      }
    }
    return best;
  }

  private addMesh(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    position: Vec3,
    scale: [number, number, number],
    host: StructuralChunkDef | undefined,
    rotationY = 0,
  ): THREE.Mesh | null {
    if (!host || this.meshCount >= MAX_DECORATION_MESHES) return null;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(position.x, position.y, position.z);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    mesh.rotation.y = rotationY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.hostChunkId = host.id;
    this.group.add(mesh);
    this.meshCount++;
    return mesh;
  }

  private box(size: [number, number, number], position: Vec3, color: number, host: StructuralChunkDef | undefined, glow = false, rotationY = 0): THREE.Mesh | null {
    return this.addMesh(this.unitBox, this.material(color, glow), position, size, host, rotationY);
  }

  private cylinder(radius: number, height: number, position: Vec3, color: number, host: StructuralChunkDef | undefined, glow = false): THREE.Mesh | null {
    return this.addMesh(this.unitCylinder, this.material(color, glow), position, [radius, height, radius], host);
  }

  private sphere(radius: number, position: Vec3, color: number, host: StructuralChunkDef | undefined, glow = false): THREE.Mesh | null {
    return this.addMesh(this.unitSphere, this.material(color, glow), position, [radius, radius, radius], host);
  }

  private pose(plan: BuildingPlan, side: GlassPaneDef['facing'], along: number, outward: number, y: number): Vec3 & { ry: number } {
    const [cx, cz] = plan.center;
    const { width, depth } = plan.footprint;
    switch (side) {
      case 'north': return { x: cx + along, y, z: cz - depth / 2 - outward, ry: Math.PI };
      case 'east': return { x: cx + width / 2 + outward, y, z: cz + along, ry: Math.PI / 2 };
      case 'west': return { x: cx - width / 2 - outward, y, z: cz + along, ry: -Math.PI / 2 };
      default: return { x: cx + along, y, z: cz + depth / 2 + outward, ry: 0 };
    }
  }

  private sign(text: string, width: number, height: number, pose: Vec3 & { ry: number }, host: StructuralChunkDef | undefined, plan: BuildingPlan): THREE.Mesh | null {
    if (!host || this.meshCount >= MAX_DECORATION_MESHES || typeof document === 'undefined') return null;
    const texture = createSignTexture(text, {
      color: cssColor(plan.palette.neon),
      accent: cssColor(plan.palette.neon),
      background: '#0d1620',
      neon: true,
      subtext: plan.subtitle,
    });
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, toneMapped: false });
    return this.addMesh(this.unitPlane, material, pose, [width, height, 1], host, pose.ry);
  }

  addExterior(plan: BuildingPlan): void {
    const [cx, cz] = plan.center;
    const { width, depth } = plan.footprint;
    const roofY = roofBase(plan);
    const roofPoint = { x: cx, y: roofY, z: cz };
    const roofHost = this.host(plan.id, roofPoint, ['roof', 'trim', 'column']);
    const signWidth = plan.landmark ? Math.min(14, width * 0.42) : Math.min(10, width * 0.4);
    const signHeight = plan.landmark ? 2.8 : 2.0;
    const signPose = this.pose(plan, plan.entranceSide, 0, 0.7, roofY + signHeight / 2 + 1.1);
    const backingPose = { ...signPose, x: signPose.x - Math.sin(signPose.ry) * 0.12, z: signPose.z - Math.cos(signPose.ry) * 0.12 };
    const backingSize: [number, number, number] = plan.entranceSide === 'east' || plan.entranceSide === 'west'
      ? [0.16, signHeight + 0.3, signWidth + 0.3]
      : [signWidth + 0.3, signHeight + 0.3, 0.16];
    this.box(backingSize, backingPose, plan.palette.base, roofHost);
    this.sign(plan.roofSign ?? plan.name, signWidth, signHeight, signPose, roofHost, plan);
    this.box([0.18, 1.2, 0.18], { x: signPose.x, y: roofY + 0.6, z: signPose.z }, plan.palette.accent, roofHost);

    const entranceHost = this.host(plan.id, this.pose(plan, plan.entranceSide, 0, 0.4, 2), ['facade', 'column', 'trim']);
    const canopyPose = this.pose(plan, plan.entranceSide, 0, 0.65, 3.05);
    const canopySize: [number, number, number] = plan.entranceSide === 'east' || plan.entranceSide === 'west'
      ? [1.25, 0.18, 4.0]
      : [4.0, 0.18, 1.25];
    this.box(canopySize, canopyPose, plan.palette.awning, entranceHost);
    const hangingPose = this.pose(plan, plan.entranceSide, 0, 0.82, 3.85);
    this.sign(plan.roofSign ?? plan.name, 3.4, 0.9, hangingPose, entranceHost, plan);

    const acHost = this.host(plan.id, { x: cx + width * 0.2, y: roofY, z: cz - depth * 0.2 }, ['roof', 'trim']);
    this.box([1.2, 0.9, 1.0], { x: cx + width * 0.2, y: roofY + 0.45, z: cz - depth * 0.2 }, plan.palette.trim, acHost);
    if (plan.floors >= 3) {
      const tankHost = this.host(plan.id, { x: cx - width * 0.2, y: roofY, z: cz + depth * 0.15 }, ['roof', 'trim']);
      this.cylinder(0.8, 1.8, { x: cx - width * 0.2, y: roofY + 0.9, z: cz + depth * 0.15 }, plan.palette.accent, tankHost);
    }
    if (plan.style === 'radio' || plan.style === 'tower') {
      const antennaHost = this.host(plan.id, roofPoint, ['roof', 'trim']);
      this.cylinder(0.08, 6, { x: cx, y: roofY + 3, z: cz }, plan.palette.trim, antennaHost);
      this.box([2.2, 0.08, 0.08], { x: cx, y: roofY + 4.2, z: cz }, plan.palette.neon, antennaHost, true);
      this.box([0.08, 0.08, 2.2], { x: cx, y: roofY + 5.1, z: cz }, plan.palette.neon, antennaHost, true);
    }
    if (plan.floors > 1) {
      const balconyY = floorBase(plan, 1);
      const balconyPose = this.pose(plan, 'south', width * 0.18, 0.55, balconyY);
      const balconyHost = this.host(plan.id, balconyPose, ['facade', 'column', 'trim']);
      this.box([2.8, 0.16, 1.1], balconyPose, plan.palette.trim, balconyHost);
      this.box([2.8, 0.7, 0.08], { ...balconyPose, z: balconyPose.z + 0.5, y: balconyY + 0.45 }, plan.palette.accent, balconyHost);
      this.box([0.08, 0.7, 1.1], { ...balconyPose, x: balconyPose.x + 1.36, y: balconyY + 0.45 }, plan.palette.accent, balconyHost);
    }
  }

  addInterior(plan: BuildingPlan): void {
    const [cx, cz] = plan.center;
    const { width, depth } = plan.footprint;
    const walks = this.walks.get(plan.id) ?? [];
    const door = this.pose(plan, plan.entranceSide, 0, 0, 0);
    const candidates = [
      { x: cx - width * 0.25, z: cz - depth * 0.25 },
      { x: cx + width * 0.25, z: cz - depth * 0.25 },
      { x: cx - width * 0.25, z: cz + depth * 0.25 },
      { x: cx + width * 0.25, z: cz + depth * 0.25 },
      { x: cx, z: cz },
    ].filter((point) => {
      if (walks.some((walk) => point.x > walk.minX - 0.5 && point.x < walk.maxX + 0.5 && point.z > walk.minZ - 0.5 && point.z < walk.maxZ + 0.5)) return false;
      return Math.hypot(point.x - door.x, point.z - door.z) > 3.5;
    });
    for (let floor = 0; floor < plan.floors; floor++) {
      const base = floorBase(plan, floor);
      const ceiling = base + (floor === 0 ? plan.groundFloorHeight : plan.floorHeight) - 0.45;
      const points = candidates.length ? candidates : [{ x: cx, z: cz }];
      const at = (index: number) => points[index % points.length];
      const p0 = at(0);
      const p1 = at(1);
      const p2 = at(2);
      const p3 = at(3);
      const lightHost = this.host(plan.id, { x: cx, y: ceiling, z: cz }, ['slab', 'roof', 'column']);
      this.box([Math.min(3, width * 0.18), 0.08, 0.18], { x: cx, y: ceiling, z: cz }, 0xffc24b, lightHost, true);
      const rugHost = this.host(plan.id, { x: p0.x, y: base, z: p0.z }, ['slab', 'wall', 'column']);
      this.box([2.8, 0.04, 2.0], { x: p0.x, y: base + 0.025, z: p0.z }, plan.palette.awning, rugHost);
      const sofaHost = this.host(plan.id, { x: p1.x, y: base + 0.5, z: p1.z }, ['wall', 'slab', 'column']);
      this.box([1.8, 0.45, 0.75], { x: p1.x, y: base + 0.35, z: p1.z }, plan.palette.accent, sofaHost);
      this.box([1.8, 0.65, 0.18], { x: p1.x, y: base + 0.75, z: p1.z + 0.3 }, plan.palette.accent, sofaHost);
      const deskHost = this.host(plan.id, { x: p2.x, y: base + 0.8, z: p2.z }, ['wall', 'slab', 'column']);
      this.box([1.6, 0.12, 0.8], { x: p2.x, y: base + 0.78, z: p2.z }, plan.palette.trim, deskHost);
      this.box([0.12, 0.75, 0.12], { x: p2.x, y: base + 0.38, z: p2.z }, plan.palette.base, deskHost);
      const plantHost = this.host(plan.id, { x: p3.x, y: base + 0.5, z: p3.z }, ['wall', 'slab', 'column']);
      this.cylinder(0.25, 0.45, { x: p3.x, y: base + 0.22, z: p3.z }, plan.palette.base, plantHost);
      this.sphere(0.45, { x: p3.x, y: base + 0.85, z: p3.z }, 0x4f8a62, plantHost);
      const lampHost = this.host(plan.id, { x: p0.x + 0.8, y: base + 1, z: p0.z }, ['wall', 'slab', 'column']);
      this.cylinder(0.04, 1.2, { x: p0.x + 0.8, y: base + 0.6, z: p0.z }, plan.palette.trim, lampHost);
      this.sphere(0.18, { x: p0.x + 0.8, y: base + 1.25, z: p0.z }, 0xffd27a, lampHost, true);
      const artHost = this.host(plan.id, { x: p1.x, y: base + 1.8, z: p1.z }, ['wall', 'facade']);
      this.box([1.2, 0.8, 0.08], { x: p1.x, y: base + 1.8, z: p1.z }, plan.palette.neon, artHost);
      if (floor === 0) {
        const shelfHost = this.host(plan.id, { x: p2.x, y: base + 1, z: p2.z }, ['wall', 'facade']);
        this.box([1.4, 1.5, 0.25], { x: p2.x, y: base + 0.75, z: p2.z - 0.5 }, plan.palette.base, shelfHost);
      }
    }
  }

  addFacadeDetails(plan: BuildingPlan): void {
    const panes = this.panes.get(plan.id) ?? [];
    panes.forEach((pane, index) => {
      const point = { x: pane.center[0], y: pane.center[1], z: pane.center[2] };
      const host = this.host(plan.id, point, ['facade', 'trim', 'column']);
      const ry = rotationForSide(pane.facing);
      if (index % 3 === 0) {
        this.addMesh(this.frameGeometry, this.material(plan.palette.trim, false, true), point, [pane.width, pane.height, 1], host, ry);
      }
      if (index % 2 === 0) {
        const vertical = pane.facing === 'north' || pane.facing === 'south';
        const outward = pane.facing === 'north' || pane.facing === 'west' ? -0.12 : 0.12;
        const sillPosition = vertical
          ? { x: point.x, y: point.y - pane.height / 2 - 0.08, z: point.z + outward }
          : { x: point.x + outward, y: point.y - pane.height / 2 - 0.08, z: point.z };
        this.box(vertical ? [pane.width + 0.3, 0.12, 0.35] : [0.35, 0.12, pane.width + 0.3], sillPosition, plan.palette.trim, host);
      }
    });
  }

  populate(): DecorationResult {
    for (const plan of this.plans) {
      this.addExterior(plan);
      this.addInterior(plan);
      this.addFacadeDetails(plan);
    }
    return { group: this.group, meshCount: this.meshCount };
  }
}

export function createDecorations(
  plans: BuildingPlan[],
  chunks: StructuralChunkDef[],
  panes: GlassPaneDef[],
  walks: WalkSurface[],
): DecorationResult {
  return new DecorationFactory(plans, chunks, panes, walks).populate();
}
