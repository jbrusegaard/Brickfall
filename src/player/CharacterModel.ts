import * as THREE from 'three';
import { PALETTE } from '../game/config';
import type { Vec3, WeaponId } from '../game/types';
import { createToonMaterial } from '../render/materials';

export interface CharacterPoseState {
  position: Vec3;
  facingYaw: number;
  pitch: number;
  speed: number;
  sprinting: boolean;
  aiming: boolean;
  onGround: boolean;
  verticalVelocity: number;
}

function shadowed(mesh: THREE.Mesh): THREE.Mesh {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function box(
  parent: THREE.Object3D,
  material: THREE.Material,
  size: [number, number, number],
  position: [number, number, number],
): THREE.Mesh {
  const mesh = shadowed(new THREE.Mesh(new THREE.BoxGeometry(...size), material));
  mesh.position.set(...position);
  parent.add(mesh);
  return mesh;
}

function cylinder(
  parent: THREE.Object3D,
  material: THREE.Material,
  radiusTop: number,
  radiusBottom: number,
  height: number,
  position: [number, number, number],
  segments = 8,
): THREE.Mesh {
  const mesh = shadowed(
    new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments), material),
  );
  mesh.position.set(...position);
  parent.add(mesh);
  return mesh;
}

/** Procedural low-poly protagonist; all geometry is owned and disposed here. */
export class CharacterModel {
  readonly root = new THREE.Group();
  private readonly torso: THREE.Group;
  private readonly head: THREE.Group;
  private readonly leftLeg: THREE.Group;
  private readonly rightLeg: THREE.Group;
  private readonly leftArm: THREE.Group;
  private readonly rightArm: THREE.Group;
  private readonly weaponMount = new THREE.Group();
  private readonly weaponGroups = new Map<WeaponId, THREE.Group>();
  private readonly muzzles = new Map<WeaponId, THREE.Object3D>();
  private currentWeapon: WeaponId = 'sidearm';
  private phase = 0;

  constructor() {
    this.root.name = 'player-protagonist';
    const jacket = createToonMaterial(PALETTE.orange);
    const ink = createToonMaterial(PALETTE.ink);
    const cream = createToonMaterial(PALETTE.cream);
    const skin = createToonMaterial(0xc98d68);
    const hair = createToonMaterial(0x17202a);
    const gunmetal = createToonMaterial(0x26343d);

    this.torso = new THREE.Group();
    this.root.add(this.torso);
    box(this.torso, ink, [0.42, 0.22, 0.26], [0, 0.92, 0]);
    box(this.torso, jacket, [0.58, 0.62, 0.32], [0, 1.28, 0]);
    box(this.torso, cream, [0.2, 0.42, 0.025], [0, 1.3, -0.173]);
    box(this.torso, jacket, [0.12, 0.5, 0.035], [-0.18, 1.3, -0.18]).rotation.z = -0.18;
    box(this.torso, jacket, [0.12, 0.5, 0.035], [0.18, 1.3, -0.18]).rotation.z = 0.18;
    box(this.torso, cream, [0.62, 0.07, 0.34], [0, 1.02, 0]);

    this.head = new THREE.Group();
    this.head.position.set(0, 1.72, 0);
    this.root.add(this.head);
    const face = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.19, 8, 6), skin));
    face.scale.set(0.9, 1.08, 0.92);
    this.head.add(face);
    const hairCap = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.58), hair));
    hairCap.position.y = 0.055;
    this.head.add(hairCap);
    box(this.head, hair, [0.34, 0.12, 0.12], [0, 0.11, 0.08]);
    box(this.head, skin, [0.055, 0.055, 0.07], [0, -0.01, -0.19]);

    this.leftLeg = this.makeLeg(-0.15, ink, cream);
    this.rightLeg = this.makeLeg(0.15, ink, cream);
    this.leftArm = this.makeArm(-0.36, jacket, skin);
    this.rightArm = this.makeArm(0.36, jacket, skin);

    this.weaponMount.position.set(0.34, 1.12, -0.28);
    this.root.add(this.weaponMount);
    this.makeSidearm(gunmetal, ink);
    this.makeRifle(gunmetal, ink);
    this.makeRocket(gunmetal, jacket);
    this.setWeapon('sidearm');
  }

  private makeLeg(x: number, trousers: THREE.Material, boots: THREE.Material): THREE.Group {
    const leg = new THREE.Group();
    leg.position.set(x, 0.9, 0);
    this.root.add(leg);
    box(leg, trousers, [0.18, 0.55, 0.2], [0, -0.28, 0]);
    box(leg, trousers, [0.16, 0.34, 0.18], [0, -0.59, 0]);
    box(leg, boots, [0.2, 0.16, 0.32], [0, -0.82, -0.06]);
    return leg;
  }

  private makeArm(x: number, sleeve: THREE.Material, skin: THREE.Material): THREE.Group {
    const arm = new THREE.Group();
    arm.position.set(x, 1.48, 0);
    this.root.add(arm);
    box(arm, sleeve, [0.16, 0.5, 0.18], [0, -0.23, 0]);
    const hand = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.085, 7, 5), skin));
    hand.position.set(0, -0.52, 0);
    arm.add(hand);
    return arm;
  }

  private makeSidearm(metal: THREE.Material, grip: THREE.Material): void {
    const group = new THREE.Group();
    box(group, metal, [0.1, 0.12, 0.32], [0, 0, -0.12]);
    box(group, grip, [0.08, 0.18, 0.1], [0, -0.12, 0.02]).rotation.x = -0.18;
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, -0.31);
    group.add(muzzle);
    this.registerWeapon('sidearm', group, muzzle);
  }

  private makeRifle(metal: THREE.Material, grip: THREE.Material): void {
    const group = new THREE.Group();
    box(group, metal, [0.12, 0.14, 0.65], [0, 0, -0.25]);
    box(group, grip, [0.1, 0.2, 0.12], [0, -0.14, -0.04]).rotation.x = -0.2;
    box(group, metal, [0.1, 0.12, 0.28], [0, 0, 0.18]);
    const barrel = cylinder(group, metal, 0.025, 0.025, 0.42, [0, 0.02, -0.76]);
    barrel.rotation.x = Math.PI / 2;
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.02, -0.99);
    group.add(muzzle);
    this.registerWeapon('rifle', group, muzzle);
  }

  private makeRocket(metal: THREE.Material, accent: THREE.Material): void {
    const group = new THREE.Group();
    const tube = cylinder(group, metal, 0.085, 0.085, 0.9, [0, 0, -0.25]);
    tube.rotation.x = Math.PI / 2;
    const nose = shadowed(new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.24, 8), accent));
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, 0, -0.82);
    group.add(nose);
    box(group, accent, [0.04, 0.22, 0.18], [0, 0.12, 0.08]);
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, -0.98);
    group.add(muzzle);
    this.registerWeapon('rocket', group, muzzle);
  }

  private registerWeapon(id: WeaponId, group: THREE.Group, muzzle: THREE.Object3D): void {
    group.visible = false;
    this.weaponMount.add(group);
    this.weaponGroups.set(id, group);
    this.muzzles.set(id, muzzle);
  }

  setWeapon(id: WeaponId): void {
    this.currentWeapon = id;
    for (const [weaponId, group] of this.weaponGroups) group.visible = weaponId === id;
  }

  getMuzzleWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    const muzzle = this.muzzles.get(this.currentWeapon) ?? this.muzzles.get('sidearm');
    if (!muzzle) return target.set(0, 1.2, 0);
    return muzzle.getWorldPosition(target);
  }

  update(dt: number, elapsed: number, state: CharacterPoseState): void {
    this.root.position.set(state.position.x, state.position.y, state.position.z);
    let delta = state.facingYaw - this.root.rotation.y;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.root.rotation.y += delta * (1 - Math.exp(-14 * dt));

    const speedRatio = Math.max(0, Math.min(1, state.speed / 8.1));
    this.phase += dt * (3 + state.speed * 1.55);
    const swing = Math.sin(this.phase) * speedRatio * (state.sprinting ? 0.82 : 0.5);
    const idle = Math.sin(elapsed * 2.1) * 0.012;

    if (!state.onGround) {
      const jump = Math.max(-1, Math.min(1, state.verticalVelocity / 6.6));
      this.leftLeg.rotation.x = -0.35 - jump * 0.18;
      this.rightLeg.rotation.x = 0.5 + jump * 0.15;
      this.leftArm.rotation.x = -0.45;
      this.rightArm.rotation.x = state.aiming ? 1.15 : -0.2;
      this.torso.rotation.x = -0.08;
    } else if (state.aiming) {
      this.leftLeg.rotation.x = swing * 0.35;
      this.rightLeg.rotation.x = -swing * 0.35;
      this.leftArm.rotation.x = 1.02;
      this.leftArm.rotation.z = -0.32;
      this.rightArm.rotation.x = 1.15;
      this.rightArm.rotation.z = 0.08;
      this.torso.rotation.x = 0.04;
    } else {
      this.leftLeg.rotation.x = swing;
      this.rightLeg.rotation.x = -swing;
      this.leftArm.rotation.x = -swing * 0.72;
      this.leftArm.rotation.z = 0;
      this.rightArm.rotation.x = swing * 0.45 + 0.12;
      this.rightArm.rotation.z = 0;
      this.torso.rotation.x = state.sprinting ? -0.14 * speedRatio : 0;
    }

    this.torso.position.y = state.onGround && speedRatio < 0.05 ? idle : 0;
    this.head.rotation.y = speedRatio < 0.05 && !state.aiming ? Math.sin(elapsed * 0.7) * 0.06 : 0;
    this.weaponMount.position.set(
      state.aiming ? 0.24 : 0.34,
      state.aiming ? 1.36 : 1.12,
      state.aiming ? -0.48 : -0.28,
    );
    this.weaponMount.rotation.x = state.aiming ? state.pitch : 0;
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.root.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        geometries.add(object.geometry);
        const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of objectMaterials) materials.add(material);
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    this.root.removeFromParent();
  }
}
