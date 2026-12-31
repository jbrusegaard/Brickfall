import * as THREE from 'three';
import type { Vec3Tuple } from '../../game/types';

export interface DisposableResource {
  dispose(): void;
}

/** Owns GPU resources created by one city instance. */
export class DisposalRegistry {
  private readonly resources: DisposableResource[] = [];

  add<T extends DisposableResource>(resource: T): T {
    this.resources.push(resource);
    return resource;
  }

  dispose(): void {
    for (const resource of this.resources.splice(0)) {
      resource.dispose();
    }
  }
}

interface InstanceItem {
  position: Vec3Tuple;
  scale: Vec3Tuple;
  color: number;
  rotationY: number;
}

/**
 * Collects transformed instances so repeated city geometry costs one draw call.
 * The geometry is shared by the built mesh and must be registered for disposal.
 */
export class InstanceBatch {
  readonly geometry: THREE.BufferGeometry;
  private readonly items: InstanceItem[] = [];

  constructor(geometry: THREE.BufferGeometry) {
    this.geometry = geometry;
  }

  get count(): number {
    return this.items.length;
  }

  add(position: Vec3Tuple, scale: Vec3Tuple, color: number, rotationY = 0): void {
    this.items.push({ position, scale, color, rotationY });
  }

  build(
    material: THREE.Material,
    castShadow = true,
    receiveShadow = true,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.geometry, material, this.items.length);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();

    this.items.forEach((item, index) => {
      position.set(...item.position);
      scale.set(...item.scale);
      quaternion.setFromAxisAngle(up, item.rotationY);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, color.setHex(item.color));
    });

    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = false;
    return mesh;
  }
}

export function addBox(
  batch: InstanceBatch,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  depth: number,
  color: number,
  rotationY = 0,
): void {
  batch.add([x, y, z], [width, height, depth], color, rotationY);
}

export function addCylinder(
  batch: InstanceBatch,
  x: number,
  y: number,
  z: number,
  radius: number,
  height: number,
  color: number,
  rotationY = 0,
): void {
  batch.add([x, y, z], [radius, height, radius], color, rotationY);
}
