import * as THREE from 'three';
import { DESTRUCTION } from '../game/config';
import type { EventBus } from '../game/events';
import type {
  BuildingDef,
  BuildingPlan,
  DebrisBody,
  GlassHit,
  GlassPaneDef,
  StructuralChunkDef,
  Vec3,
  WalkSurface,
} from '../game/types';
import { createToonMaterial } from '../render/materials';
import { createDecorations } from './building/decorations';
import { generateBuildings } from './building/generate';
import { raycastGlassPanes, shatterGlassPane } from './building/glass';

export interface StructuralSystemLike {
  getDebris(): DebrisBody[];
}

export interface BuildingsInstance {
  group: THREE.Group;
  chunkDefs: StructuralChunkDef[];
  buildingDefs: BuildingDef[];
  glassPanes: GlassPaneDef[];
  walkSurfaces: WalkSurface[];
  raycastGlass(origin: Vec3, dir: Vec3, maxDist: number): GlassHit | null;
  shatterGlass(paneId: number, point?: Vec3, direction?: Vec3): boolean;
  update(dt: number, structural: StructuralSystemLike): void;
  dispose(): void;
}

function tupleVec(value: [number, number, number]): Vec3 {
  return { x: value[0], y: value[1], z: value[2] };
}

function finiteVec(value: Vec3): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z);
}

/** Build all structural, visual, glass, and walkability data for the city. */
export function createBuildings(
  scene: THREE.Scene,
  events: EventBus,
  plans: BuildingPlan[],
): BuildingsInstance {
  const generated = generateBuildings(plans);
  const { chunkDefs, buildingDefs, glassPanes, walkSurfaces } = generated;
  const group = new THREE.Group();
  group.name = 'buildings';
  scene.add(group);

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  // InstancedMesh per-instance colors are applied automatically via instanceColor.
  // Do NOT set vertexColors here: unit boxes have no color attribute, which would
  // multiply every instance color by black.
  const structuralMaterial = createToonMaterial(0xffffff);
  const structuralMesh = new THREE.InstancedMesh(unitBox, structuralMaterial, Math.max(1, chunkDefs.length));
  structuralMesh.name = 'structural-chunks';
  structuralMesh.castShadow = true;
  structuralMesh.receiveShadow = true;
  structuralMesh.frustumCulled = false;
  structuralMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(structuralMesh);

  const matrix = new THREE.Matrix4();
  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const color = new THREE.Color();
  const baseColors: THREE.Color[] = [];
  const chunkIndices = new Map<number, number>();
  const intact = new Array<boolean>(chunkDefs.length).fill(true);

  chunkDefs.forEach((chunk, index) => {
    chunkIndices.set(chunk.id, index);
    position.set(chunk.center[0], chunk.center[1], chunk.center[2]);
    scale.set(chunk.size[0], chunk.size[1], chunk.size[2]);
    quaternion.identity();
    matrix.compose(position, quaternion, scale);
    structuralMesh.setMatrixAt(index, matrix);
    const variation = 0.92 + ((chunk.id * 37 + chunk.buildingId * 17) % 19) / 19 * 0.12;
    const base = new THREE.Color(chunk.color).multiplyScalar(variation);
    baseColors.push(base);
    structuralMesh.setColorAt(index, base);
  });
  for (let index = chunkDefs.length; index < structuralMesh.count; index++) structuralMesh.setMatrixAt(index, zeroMatrix);
  structuralMesh.instanceMatrix.needsUpdate = true;
  if (structuralMesh.instanceColor) structuralMesh.instanceColor.needsUpdate = true;

  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.48,
    roughness: 0.12,
    metalness: 0.08,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const glassMesh = new THREE.InstancedMesh(unitBox, glassMaterial, Math.max(1, glassPanes.length));
  glassMesh.name = 'glass-panes';
  glassMesh.frustumCulled = false;
  glassMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(glassMesh);
  const glassIndices = new Map<number, number>();
  const panesByHost = new Map<number, GlassPaneDef[]>();

  const setPaneMatrix = (index: number, pane: GlassPaneDef, visible: boolean) => {
    if (!visible) {
      glassMesh.setMatrixAt(index, zeroMatrix);
      return;
    }
    const vertical = pane.facing === 'north' || pane.facing === 'south';
    position.set(pane.center[0], pane.center[1], pane.center[2]);
    scale.set(vertical ? pane.width : 0.08, pane.height, vertical ? 0.08 : pane.width);
    quaternion.identity();
    matrix.compose(position, quaternion, scale);
    glassMesh.setMatrixAt(index, matrix);
  };

  glassPanes.forEach((pane, index) => {
    glassIndices.set(pane.id, index);
    const hosts = panesByHost.get(pane.hostChunkId) ?? [];
    hosts.push(pane);
    panesByHost.set(pane.hostChunkId, hosts);
    setPaneMatrix(index, pane, !pane.shattered);
    glassMesh.setColorAt(index, new THREE.Color(pane.color));
  });
  for (let index = glassPanes.length; index < glassMesh.count; index++) glassMesh.setMatrixAt(index, zeroMatrix);
  glassMesh.instanceMatrix.needsUpdate = true;
  if (glassMesh.instanceColor) glassMesh.instanceColor.needsUpdate = true;

  const debrisMaterial = createToonMaterial(0xffffff);
  const debrisMesh = new THREE.InstancedMesh(unitBox, debrisMaterial, DESTRUCTION.maxDebris);
  debrisMesh.name = 'structural-debris';
  debrisMesh.castShadow = true;
  debrisMesh.receiveShadow = true;
  debrisMesh.frustumCulled = false;
  debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  for (let index = 0; index < DESTRUCTION.maxDebris; index++) {
    debrisMesh.setMatrixAt(index, zeroMatrix);
    debrisMesh.setColorAt(index, color.setHex(0x000000));
  }
  debrisMesh.instanceMatrix.needsUpdate = true;
  if (debrisMesh.instanceColor) debrisMesh.instanceColor.needsUpdate = true;
  group.add(debrisMesh);

  const decorations = createDecorations(plans, chunkDefs, glassPanes, walkSurfaces);
  group.add(decorations.group);
  const decorationMeshes: THREE.Mesh[] = [];
  const signMeshes: THREE.Mesh[] = [];
  const hiddenDecorations = new Set<THREE.Mesh>();
  decorations.group.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (typeof object.userData.hostChunkId === 'number') decorationMeshes.push(object);
    const material = object.material;
    if (material instanceof THREE.MeshBasicMaterial && material.map) signMeshes.push(object);
  });
  const chunkBuildings = new Map(chunkDefs.map((chunk) => [chunk.id, chunk.buildingId]));
  const flickerUntil = new Map<number, number>();
  let elapsed = 0;
  let disposed = false;

  const hideDecorationHost = (chunkId: number) => {
    for (const mesh of decorationMeshes) {
      if (mesh.userData.hostChunkId === chunkId) {
        mesh.visible = false;
        hiddenDecorations.add(mesh);
      }
    }
  };

  const hidePane = (pane: GlassPaneDef, markShattered: boolean) => {
    if (markShattered) pane.shattered = true;
    const index = glassIndices.get(pane.id);
    if (index !== undefined) {
      glassMesh.setMatrixAt(index, zeroMatrix);
      glassMesh.instanceMatrix.needsUpdate = true;
    }
  };

  const hideChunk = (chunkId: number) => {
    const index = chunkIndices.get(chunkId);
    if (index !== undefined && intact[index]) {
      intact[index] = false;
      structuralMesh.setMatrixAt(index, zeroMatrix);
      structuralMesh.instanceMatrix.needsUpdate = true;
    }
    for (const pane of panesByHost.get(chunkId) ?? []) {
      if (!pane.shattered) hidePane(pane, true);
    }
    hideDecorationHost(chunkId);
  };

  const shatterGlass = (paneId: number, point?: Vec3, direction?: Vec3): boolean => {
    const pane = glassPanes.find((candidate) => candidate.id === paneId);
    if (!pane || !shatterGlassPane(pane)) return false;
    hidePane(pane, false);
    events.emit('glass:shatter', {
      paneId: pane.id,
      buildingId: pane.buildingId,
      point: point ?? tupleVec(pane.center),
      ...(direction ? { direction } : {}),
    });
    return true;
  };

  const disposers: Array<() => void> = [];
  disposers.push(events.on('chunk:hit', (payload) => {
    const index = chunkIndices.get(payload.chunkId);
    if (index === undefined || !intact[index]) return;
    const health = payload.maxHp > 0 ? Math.max(0, Math.min(1, payload.hp / payload.maxHp)) : 0;
    color.copy(baseColors[index]).multiplyScalar(0.55 + health * 0.45);
    structuralMesh.setColorAt(index, color);
    if (structuralMesh.instanceColor) structuralMesh.instanceColor.needsUpdate = true;
  }));
  disposers.push(events.on('chunk:destroyed', (payload) => hideChunk(payload.chunkId)));
  disposers.push(events.on('chunk:detached', (payload) => hideChunk(payload.chunkId)));
  disposers.push(events.on('building:collapseStart', (payload) => {
    flickerUntil.set(payload.buildingId, elapsed + 1.5);
    // Roof signs must not hover after their supporting frame has failed. Host
    // destruction still handles ordinary chunks; this covers the whole collapse.
    for (const mesh of signMeshes) {
      const buildingId = chunkBuildings.get(mesh.userData.hostChunkId as number);
      if (buildingId === payload.buildingId) {
        mesh.visible = false;
        hiddenDecorations.add(mesh);
      }
    }
  }));
  disposers.push(events.on('explosion', (payload) => {
    for (const pane of glassPanes) {
      if (pane.shattered) continue;
      const dx = pane.center[0] - payload.position.x;
      const dy = pane.center[1] - payload.position.y;
      const dz = pane.center[2] - payload.position.z;
      if (dx * dx + dy * dy + dz * dz > payload.radius * payload.radius) continue;
      const length = Math.hypot(dx, dy, dz);
      shatterGlass(
        pane.id,
        tupleVec(pane.center),
        length > 1e-6 ? { x: dx / length, y: dy / length, z: dz / length } : undefined,
      );
    }
  }));

  const update = (dt: number, structural: StructuralSystemLike) => {
    if (disposed) return;
    elapsed += Math.max(0, Math.min(0.25, Number.isFinite(dt) ? dt : 0));
    const bodies = structural.getDebris();
    for (let index = 0; index < DESTRUCTION.maxDebris; index++) {
      const body = bodies[index];
      const valid = body && !body.dead && finiteVec(body.position) && finiteVec(body.velocity)
        && body.quaternion.every(Number.isFinite) && body.halfExtents.every((value) => Number.isFinite(value) && value > 0);
      if (!valid || !body) {
        debrisMesh.setMatrixAt(index, zeroMatrix);
        continue;
      }
      position.set(body.position.x, body.position.y, body.position.z);
      quaternion.set(body.quaternion[0], body.quaternion[1], body.quaternion[2], body.quaternion[3]);
      if (quaternion.lengthSq() < 1e-8) quaternion.identity(); else quaternion.normalize();
      scale.set(body.halfExtents[0] * 2, body.halfExtents[1] * 2, body.halfExtents[2] * 2);
      matrix.compose(position, quaternion, scale);
      debrisMesh.setMatrixAt(index, matrix);
      debrisMesh.setColorAt(index, color.setHex(body.color));
    }
    debrisMesh.instanceMatrix.needsUpdate = true;
    if (debrisMesh.instanceColor) debrisMesh.instanceColor.needsUpdate = true;
    for (const mesh of signMeshes) {
      if (hiddenDecorations.has(mesh)) continue;
      const hostBuilding = chunkBuildings.get(mesh.userData.hostChunkId as number);
      const until = hostBuilding === undefined ? 0 : flickerUntil.get(hostBuilding) ?? 0;
      mesh.visible = until <= elapsed || Math.sin(elapsed * 42) > -0.25;
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const disposeListener of disposers) disposeListener();
    scene.remove(group);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      geometries.add(object.geometry);
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of objectMaterials) {
        materials.add(material);
        if (material.map) textures.add(material.map);
      }
    });
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    for (const geometry of geometries) geometry.dispose();
    group.clear();
  };

  return {
    group,
    chunkDefs,
    buildingDefs,
    glassPanes,
    walkSurfaces,
    raycastGlass: (origin, dir, maxDist) => raycastGlassPanes(glassPanes, origin, dir, maxDist),
    shatterGlass,
    update,
    dispose,
  };
}
