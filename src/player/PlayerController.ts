import * as THREE from 'three';
import { CAMERA, PLAYER, VEHICLE } from '../game/config';
import type { EventBus } from '../game/events';
import type {
  AABB,
  BuildingDef,
  CityData,
  PlayerPrompt,
  PlayerSnapshot,
  StructuralChunkDef,
  Vec3,
  VehicleInput,
  WeaponId,
} from '../game/types';
import type { StructuralSystem } from '../physics/Structure';
import type { VehicleSystem } from '../vehicles/VehicleSystem';
import type { BuildingsInstance } from '../world/Buildings';
import { WeaponSystem } from '../weapons/WeaponSystem';
import { CharacterModel } from './CharacterModel';
import type { NpcQuery } from './contracts';
import { buildingAtPosition, walkSurfaceHeight } from './movement';

export type { NpcQuery } from './contracts';

export interface PlayerDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  events: EventBus;
  canvas: HTMLElement;
  structural: StructuralSystem;
  buildings: BuildingsInstance;
  vehicles: VehicleSystem;
  npcs?: NpcQuery | null;
  city: CityData;
}

interface NearestVehicle {
  id: number;
  name: string;
  distance: number;
  position: Vec3;
}

const MAX_PITCH = 1.25;
const NEUTRAL_VEHICLE_INPUT: VehicleInput = { throttle: 0, steer: 0, handbrake: false };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function chunkBox(chunk: StructuralChunkDef): AABB {
  return {
    minX: chunk.center[0] - chunk.size[0] / 2,
    minY: chunk.center[1] - chunk.size[1] / 2,
    minZ: chunk.center[2] - chunk.size[2] / 2,
    maxX: chunk.center[0] + chunk.size[0] / 2,
    maxY: chunk.center[1] + chunk.size[1] / 2,
    maxZ: chunk.center[2] + chunk.size[2] / 2,
  };
}

function circleOverlapsBox(x: number, z: number, radius: number, box: AABB): boolean {
  const closestX = clamp(x, box.minX, box.maxX);
  const closestZ = clamp(z, box.minZ, box.maxZ);
  const dx = x - closestX;
  const dz = z - closestZ;
  return dx * dx + dz * dz < radius * radius;
}

/** Third-person player, weapons, vehicles, camera, and health integration. */
export class PlayerController {
  private readonly deps: PlayerDeps;
  private readonly character = new CharacterModel();
  private readonly weapons: WeaponSystem;
  private readonly position = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly keys = new Set<string>();
  private readonly eventUnsubscribers: Array<() => void> = [];
  private readonly keyboardTarget: EventTarget;
  private readonly mouseMoveTarget: EventTarget;
  private readonly mouseUpTarget: EventTarget;
  private readonly pointerLockTarget: EventTarget;
  private readonly lastVehiclePosition = new THREE.Vector3();

  private enabled = true;
  private dead = false;
  private disposed = false;
  private hp: number = PLAYER.maxHp;
  private mode: 'foot' | 'vehicle' = 'foot';
  private vehicleId: number | null = null;
  private vehicleName = '';
  private vehicleHeading = 0;
  private yaw = 0;
  private pitch = 0;
  private sensitivity = 1;
  private pointerLocked = false;
  private aiming = false;
  private sprinting = false;
  private onGround = false;
  private insideBuilding: BuildingDef | null = null;
  private prompt: PlayerPrompt | null = null;
  private footstepTimer = 0;
  private shakeStrength = 0;
  private shakeTime = 0;
  private shakeDuration = 0;
  private vehicleOrbit = 0;

  constructor(deps: PlayerDeps) {
    this.deps = deps;
    const spawn = deps.city.playerSpawn.position;
    this.position.set(spawn[0], spawn[1], spawn[2]);
    this.yaw = deps.city.playerSpawn.yaw;
    this.lastVehiclePosition.copy(this.position);
    this.deps.scene.add(this.character.root);

    this.weapons = new WeaponSystem({
      scene: deps.scene,
      events: deps.events,
      structural: deps.structural,
      buildings: deps.buildings,
      vehicles: deps.vehicles,
      npcs: deps.npcs,
      city: deps.city,
      getAimRay: () => this.computeAimRay(),
      getMuzzle: () => this.character.getMuzzleWorldPosition(),
      isAiming: () => this.aiming,
      getMovement: () => ({
        speed: Math.hypot(this.velocity.x, this.velocity.z),
        sprinting: this.sprinting,
      }),
      applyRecoil: (weapon) => {
        this.pitch = clamp(this.pitch + weapon.recoil, -MAX_PITCH, MAX_PITCH);
        this.yaw += (Math.random() - 0.5) * weapon.recoil * 0.35;
      },
    });
    this.character.setWeapon(this.weapons.getActiveWeapon());

    this.keyboardTarget = typeof window !== 'undefined' ? window : deps.canvas;
    this.mouseMoveTarget = typeof document !== 'undefined' ? document : deps.canvas;
    this.mouseUpTarget = typeof window !== 'undefined' ? window : deps.canvas;
    this.pointerLockTarget = typeof document !== 'undefined' ? document : deps.canvas;
    this.addListeners();
    this.updateInsideBuilding();
    this.updatePrompt();
    this.updateCamera(0, 0, true);
    this.updateCharacter(0, 0);
  }

  private addListeners(): void {
    const canvas = this.deps.canvas;
    canvas.addEventListener('click', this.handleCanvasClick);
    canvas.addEventListener('mousedown', this.handleMouseDown);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.handleContextMenu);
    this.keyboardTarget.addEventListener('keydown', this.handleKeyDown);
    this.keyboardTarget.addEventListener('keyup', this.handleKeyUp);
    this.mouseMoveTarget.addEventListener('mousemove', this.handleMouseMove);
    this.mouseUpTarget.addEventListener('mouseup', this.handleMouseUp);
    this.pointerLockTarget.addEventListener('pointerlockchange', this.handlePointerLockChange);
    this.eventUnsubscribers.push(
      this.deps.events.on('camera:shake', (payload) => {
        this.shakeStrength = Math.max(this.shakeStrength, payload.strength);
        this.shakeDuration = Math.max(0.01, payload.duration);
        this.shakeTime = this.shakeDuration;
      }),
      this.deps.events.on('vehicle:destroyed', (payload) => this.handleVehicleDestroyed(payload.vehicleId)),
    );
  }

  private handleCanvasClick = (): void => {
    if (this.enabled && !this.dead && !this.pointerLocked) this.requestPointerLock();
  };

  private handleContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private handleKeyDown = (event: Event): void => {
    if (!this.enabled || this.dead) return;
    const keyboard = event as KeyboardEvent;
    const code = keyboard.code;
    if (
      code === 'Space' || code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD' ||
      code === 'KeyE' || code === 'KeyQ' || code === 'KeyR' || code.startsWith('Digit')
    ) {
      event.preventDefault();
    }
    this.keys.add(code);
    if (keyboard.repeat) return;
    if (code === 'Digit1') this.switchWeapon('sidearm');
    else if (code === 'Digit2') this.switchWeapon('rifle');
    else if (code === 'Digit3') this.switchWeapon('rocket');
    else if (code === 'KeyQ') this.weapons.cycle(keyboard.shiftKey ? -1 : 1);
    else if (code === 'KeyR' && this.mode === 'foot') this.weapons.reload();
    else if (code === 'KeyE') {
      if (this.mode === 'vehicle') this.exitVehicle();
      else this.enterNearestVehicle();
    } else if (code === 'Space' && this.mode === 'foot' && this.onGround) this.jump();
  };

  private handleKeyUp = (event: Event): void => {
    this.keys.delete((event as KeyboardEvent).code);
  };

  private handleMouseDown = (event: Event): void => {
    if (!this.enabled || this.dead) return;
    const mouse = event as MouseEvent;
    if (mouse.button === 2) {
      event.preventDefault();
      if (this.mode === 'foot') this.aiming = true;
      return;
    }
    if (mouse.button !== 0 || this.mode !== 'foot') return;
    if (!this.pointerLocked) {
      this.requestPointerLock();
      return;
    }
    this.weapons.triggerDown(this.canControl());
  };

  private handleMouseUp = (event: Event): void => {
    const mouse = event as MouseEvent;
    if (mouse.button === 0) this.weapons.triggerUp();
    if (mouse.button === 2) this.aiming = false;
  };

  private handleMouseMove = (event: Event): void => {
    if (!this.pointerLocked || !this.enabled || this.dead) return;
    const mouse = event as MouseEvent;
    const scale = 0.0022 * this.sensitivity;
    if (this.mode === 'vehicle') {
      this.vehicleOrbit = clamp(this.vehicleOrbit - mouse.movementX * scale, -0.9, 0.9);
      return;
    }
    this.yaw -= mouse.movementX * scale;
    this.pitch = clamp(this.pitch - mouse.movementY * scale, -MAX_PITCH, MAX_PITCH);
  };

  private handleWheel = (event: Event): void => {
    if (!this.enabled || this.dead || this.mode !== 'foot') return;
    event.preventDefault();
    this.weapons.cycle((event as WheelEvent).deltaY > 0 ? 1 : -1);
  };

  private handlePointerLockChange = (): void => {
    const doc = typeof document !== 'undefined' ? document : null;
    const locked = doc ? doc.pointerLockElement === this.deps.canvas : this.pointerLocked;
    if (locked === this.pointerLocked) return;
    this.pointerLocked = locked;
    if (locked) {
      this.deps.events.emit('pointer:lock', {});
    } else {
      this.aiming = false;
      this.weapons.triggerUp();
      this.deps.events.emit('pointer:unlock', {});
    }
  };

  private canControl(): boolean {
    return this.enabled && !this.dead && this.mode === 'foot';
  }

  private switchWeapon(id: WeaponId): void {
    if (!this.canControl()) return;
    this.weapons.switchTo(id);
    this.character.setWeapon(id);
  }

  private jump(): void {
    if (!this.canControl() || !this.onGround) return;
    this.velocity.y = PLAYER.jumpSpeed;
    this.onGround = false;
    this.deps.events.emit('player:jump', {});
  }

  update(dt: number, elapsed: number): void {
    if (this.disposed) return;
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    if (this.enabled && !this.dead) {
      if (this.mode === 'foot') this.updateFoot(step);
      else this.updateVehicle(step);
    } else if (this.mode === 'vehicle') {
      this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
    }
    this.updateInsideBuilding();
    this.updatePrompt();
    this.updateCamera(step, elapsed);
    this.weapons.update(step, this.canControl());
    this.updateCharacter(step, elapsed);
    if (
      !Number.isFinite(this.position.x) || !Number.isFinite(this.position.y) || !Number.isFinite(this.position.z) ||
      this.position.y < -8
    ) {
      this.respawn();
    }
  }

  private updateFoot(dt: number): void {
    const forwardInput = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const rightInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const moving = forwardInput !== 0 || rightInput !== 0;
    this.sprinting = moving && !this.aiming && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    const speed = this.aiming ? PLAYER.aimSpeed : this.sprinting ? PLAYER.sprintSpeed : PLAYER.walkSpeed;
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const desired = forward.multiplyScalar(forwardInput).addScaledVector(right, rightInput);
    if (desired.lengthSq() > 1) desired.normalize();
    desired.multiplyScalar(speed);
    const acceleration = this.onGround ? 18 : 4;
    const blend = 1 - Math.exp(-acceleration * dt);
    this.velocity.x += (desired.x - this.velocity.x) * blend;
    this.velocity.z += (desired.z - this.velocity.z) * blend;
    if (!moving && this.onGround) {
      const friction = Math.exp(-12 * dt);
      this.velocity.x *= friction;
      this.velocity.z *= friction;
    }

    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const substep = dt / steps;
    for (let index = 0; index < steps; index += 1) this.stepFoot(substep);

    const horizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.onGround && horizontalSpeed > 0.6) {
      this.footstepTimer -= dt;
      if (this.footstepTimer <= 0) {
        this.deps.events.emit('player:footstep', {
          running: this.sprinting,
          surface: this.insideBuilding ? 'interior' : 'street',
        });
        this.footstepTimer = this.sprinting ? 0.28 : 0.42;
      }
    } else {
      this.footstepTimer = 0;
    }
  }

  private stepFoot(dt: number): void {
    this.moveHorizontal(this.velocity.x * dt, 0);
    this.moveHorizontal(0, this.velocity.z * dt);
    const resolved = this.deps.vehicles.resolvePlayerCollision(this.position, PLAYER.radius);
    this.position.x = resolved.x;
    this.position.z = resolved.z;
    this.clampToBounds();

    const oldY = this.position.y;
    const wasOnGround = this.onGround;
    const impactVelocity = this.velocity.y;
    this.velocity.y -= PLAYER.gravity * dt;
    let nextY = oldY + this.velocity.y * dt;
    const chunks = this.queryChunks(oldY, nextY);

    if (this.velocity.y > 0) {
      for (const chunk of chunks) {
        const box = chunkBox(chunk);
        if (!circleOverlapsBox(this.position.x, this.position.z, PLAYER.radius * 0.8, box)) continue;
        if (oldY + PLAYER.height <= box.minY + 0.08 && nextY + PLAYER.height >= box.minY) {
          nextY = box.minY - PLAYER.height - 0.001;
          this.velocity.y = 0;
          this.onGround = false;
          break;
        }
      }
    }

    const support = this.findLandingSupport(this.position.x, this.position.z, oldY, nextY, chunks);
    if (support !== null && nextY <= support + 0.02 && oldY >= support - PLAYER.stepHeight - 0.05) {
      this.position.y = support;
      this.velocity.y = 0;
      this.onGround = true;
      if (!wasOnGround && impactVelocity < -2) {
        this.deps.events.emit('player:land', { impact: Math.abs(impactVelocity) });
      }
    } else {
      this.position.y = nextY;
      this.onGround = false;
    }
  }

  private moveHorizontal(dx: number, dz: number): void {
    if (dx !== 0) {
      this.position.x += dx;
      for (const chunk of this.queryChunks(this.position.y, this.position.y)) {
        const box = chunkBox(chunk);
        if (!this.blocksHorizontal(box) || !circleOverlapsBox(this.position.x, this.position.z, PLAYER.radius, box)) continue;
        if (dx > 0) this.position.x = Math.min(this.position.x, box.minX - PLAYER.radius - 0.001);
        else this.position.x = Math.max(this.position.x, box.maxX + PLAYER.radius + 0.001);
        this.velocity.x = 0;
      }
    }
    if (dz !== 0) {
      this.position.z += dz;
      for (const chunk of this.queryChunks(this.position.y, this.position.y)) {
        const box = chunkBox(chunk);
        if (!this.blocksHorizontal(box) || !circleOverlapsBox(this.position.x, this.position.z, PLAYER.radius, box)) continue;
        if (dz > 0) this.position.z = Math.min(this.position.z, box.minZ - PLAYER.radius - 0.001);
        else this.position.z = Math.max(this.position.z, box.maxZ + PLAYER.radius + 0.001);
        this.velocity.z = 0;
      }
    }
  }

  private blocksHorizontal(box: AABB): boolean {
    return box.maxY > this.position.y + PLAYER.stepHeight && box.minY < this.position.y + PLAYER.height;
  }

  private queryChunks(oldY: number, newY: number): StructuralChunkDef[] {
    return this.deps.structural.queryAABB(
      this.position.x - PLAYER.radius - 0.75,
      Math.min(oldY, newY) - 1,
      this.position.z - PLAYER.radius - 0.75,
      this.position.x + PLAYER.radius + 0.75,
      Math.max(oldY, newY) + PLAYER.height + 1,
      this.position.z + PLAYER.radius + 0.75,
    );
  }

  private supportHeights(x: number, z: number, chunks: StructuralChunkDef[]): number[] {
    const heights = [0];
    for (const chunk of chunks) {
      const box = chunkBox(chunk);
      if (
        x >= box.minX - PLAYER.radius * 0.25 && x <= box.maxX + PLAYER.radius * 0.25 &&
        z >= box.minZ - PLAYER.radius * 0.25 && z <= box.maxZ + PLAYER.radius * 0.25
      ) {
        heights.push(box.maxY);
      }
    }
    for (const surface of this.deps.buildings.walkSurfaces) {
      const height = walkSurfaceHeight(surface, x, z);
      if (height !== null) heights.push(height);
    }
    return heights;
  }

  private findLandingSupport(
    x: number,
    z: number,
    oldY: number,
    nextY: number,
    chunks: StructuralChunkDef[],
  ): number | null {
    let best: number | null = null;
    for (const height of this.supportHeights(x, z, chunks)) {
      if (height > oldY + PLAYER.stepHeight + 0.02) continue;
      if (nextY > height + 0.02) continue;
      if (oldY < height - PLAYER.stepHeight - 0.05) continue;
      if (best === null || height > best) best = height;
    }
    return best;
  }

  private highestSupportAt(x: number, z: number, maxHeight: number): number | null {
    const chunks = this.deps.structural.queryAABB(
      x - PLAYER.radius - 0.5,
      maxHeight - 1,
      z - PLAYER.radius - 0.5,
      x + PLAYER.radius + 0.5,
      maxHeight + PLAYER.height + 1,
      z + PLAYER.radius + 0.5,
    );
    let best: number | null = null;
    for (const height of this.supportHeights(x, z, chunks)) {
      if (height <= maxHeight && (best === null || height > best)) best = height;
    }
    return best;
  }

  private clampToBounds(): void {
    const bounds = this.deps.city.mapBounds;
    this.position.x = clamp(this.position.x, bounds.minX + PLAYER.radius, bounds.maxX - PLAYER.radius);
    this.position.z = clamp(this.position.z, bounds.minZ + PLAYER.radius, bounds.maxZ - PLAYER.radius);
  }

  private updateInsideBuilding(): void {
    this.insideBuilding = buildingAtPosition(this.position, this.deps.buildings.buildingDefs);
  }

  private updatePrompt(): void {
    if (this.mode === 'vehicle') {
      this.prompt = { key: 'E', text: 'EXIT VEHICLE' };
      return;
    }
    if (!this.enabled || this.dead) {
      this.prompt = null;
      return;
    }
    const nearest = this.deps.vehicles.getNearestVehicle(this.position, PLAYER.enterVehicleRange);
    this.prompt = nearest ? { key: 'E', text: `STEAL ${nearest.name}` } : null;
  }

  private enterNearestVehicle(): void {
    if (!this.canControl()) return;
    const nearest = this.deps.vehicles.getNearestVehicle(this.position, PLAYER.enterVehicleRange);
    if (!nearest) return;
    this.deps.vehicles.setPlayerVehicle(nearest.id);
    this.vehicleId = nearest.id;
    this.vehicleName = nearest.name;
    this.mode = 'vehicle';
    this.velocity.set(0, 0, 0);
    this.aiming = false;
    this.sprinting = false;
    this.weapons.triggerUp();
    this.character.root.visible = false;
    this.prompt = { key: 'E', text: 'EXIT VEHICLE' };
    this.deps.events.emit('vehicle:enter', { vehicleId: nearest.id, name: nearest.name });
  }

  private exitVehicle(): void {
    if (this.mode !== 'vehicle' || this.vehicleId === null) return;
    const id = this.vehicleId;
    const name = this.vehicleName;
    const pose = this.deps.vehicles.getActivePose();
    const exitPosition = this.findSafeExitPosition(
      pose?.position ?? this.lastVehiclePosition,
      pose?.heading ?? this.vehicleHeading,
    );
    this.deps.vehicles.setPlayerVehicle(null);
    this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
    this.mode = 'foot';
    this.vehicleId = null;
    this.vehicleName = '';
    this.character.root.visible = true;
    this.position.copy(exitPosition);
    this.velocity.set(0, 0, 0);
    this.onGround = true;
    this.aiming = false;
    this.prompt = null;
    this.deps.events.emit('vehicle:exit', { vehicleId: id, name });
  }

  private handleVehicleDestroyed(id: number): void {
    if (this.mode !== 'vehicle' || this.vehicleId !== id) return;
    const exitPosition = this.findSafeExitPosition(this.lastVehiclePosition, this.vehicleHeading);
    this.deps.vehicles.setPlayerVehicle(null);
    this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
    this.mode = 'foot';
    this.vehicleId = null;
    this.character.root.visible = true;
    this.position.copy(exitPosition);
    this.velocity.set(0, 0, 0);
    this.onGround = true;
    this.deps.events.emit('vehicle:exit', { vehicleId: id, name: this.vehicleName });
    this.vehicleName = '';
    if (exitPosition.distanceTo(this.lastVehiclePosition) < 8) this.damage(20, 'vehicle');
  }

  private findSafeExitPosition(carPosition: Vec3, heading: number): THREE.Vector3 {
    const left = new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading));
    const right = left.clone().negate();
    const forward = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading));
    const candidates = [
      left.clone().multiplyScalar(VEHICLE.playerExitOffset),
      left.clone().multiplyScalar(2.2),
      right.clone().multiplyScalar(VEHICLE.playerExitOffset),
      forward.clone().multiplyScalar(-3.4),
      forward.clone().multiplyScalar(3.4),
    ];
    for (const offset of candidates) {
      const candidate = new THREE.Vector3(carPosition.x, carPosition.y, carPosition.z).add(offset);
      const safe = this.prepareSafePosition(candidate);
      if (safe) return safe;
    }
    const spawn = this.deps.city.playerSpawn.position;
    return new THREE.Vector3(spawn[0], spawn[1], spawn[2]);
  }

  private prepareSafePosition(candidate: THREE.Vector3): THREE.Vector3 | null {
    this.clampPosition(candidate);
    const resolved = this.deps.vehicles.resolvePlayerCollision(candidate, PLAYER.radius);
    candidate.x = resolved.x;
    candidate.z = resolved.z;
    this.resolveStructuralOverlap(candidate);
    const support = this.highestSupportAt(candidate.x, candidate.z, candidate.y + PLAYER.stepHeight);
    if (support !== null) candidate.y = support;
    else candidate.y = Math.max(0, candidate.y);
    for (const chunk of this.deps.structural.queryAABB(
      candidate.x - PLAYER.radius - 0.5,
      candidate.y - 0.5,
      candidate.z - PLAYER.radius - 0.5,
      candidate.x + PLAYER.radius + 0.5,
      candidate.y + PLAYER.height + 0.5,
      candidate.z + PLAYER.radius + 0.5,
    )) {
      const box = chunkBox(chunk);
      if (
        box.maxY > candidate.y + PLAYER.stepHeight && box.minY < candidate.y + PLAYER.height &&
        circleOverlapsBox(candidate.x, candidate.z, PLAYER.radius, box)
      ) {
        return null;
      }
    }
    return candidate;
  }

  private clampPosition(position: THREE.Vector3): void {
    const bounds = this.deps.city.mapBounds;
    position.x = clamp(position.x, bounds.minX + PLAYER.radius, bounds.maxX - PLAYER.radius);
    position.z = clamp(position.z, bounds.minZ + PLAYER.radius, bounds.maxZ - PLAYER.radius);
  }

  private resolveStructuralOverlap(position: THREE.Vector3): void {
    for (let iteration = 0; iteration < 4; iteration += 1) {
      let pushed = false;
      for (const chunk of this.deps.structural.queryAABB(
        position.x - PLAYER.radius - 0.5,
        position.y - 0.5,
        position.z - PLAYER.radius - 0.5,
        position.x + PLAYER.radius + 0.5,
        position.y + PLAYER.height + 0.5,
        position.z + PLAYER.radius + 0.5,
      )) {
        const box = chunkBox(chunk);
        if (
          box.maxY <= position.y + PLAYER.stepHeight || box.minY >= position.y + PLAYER.height ||
          !circleOverlapsBox(position.x, position.z, PLAYER.radius, box)
        ) continue;
        const choices: Array<{ axis: 'x' | 'z'; value: number; distance: number }> = [
          { axis: 'x', value: box.minX - PLAYER.radius - 0.002, distance: Math.abs(position.x - (box.minX - PLAYER.radius)) },
          { axis: 'x', value: box.maxX + PLAYER.radius + 0.002, distance: Math.abs(position.x - (box.maxX + PLAYER.radius)) },
          { axis: 'z', value: box.minZ - PLAYER.radius - 0.002, distance: Math.abs(position.z - (box.minZ - PLAYER.radius)) },
          { axis: 'z', value: box.maxZ + PLAYER.radius + 0.002, distance: Math.abs(position.z - (box.maxZ + PLAYER.radius)) },
        ];
        choices.sort((a, b) => a.distance - b.distance);
        position[choices[0].axis] = choices[0].value;
        pushed = true;
      }
      if (!pushed) break;
    }
  }

  private updateVehicle(dt: number): void {
    const pose = this.deps.vehicles.getActivePose();
    const hud = this.deps.vehicles.getActiveHud();
    if (!pose || !hud || this.deps.vehicles.getPlayerVehicleId() !== this.vehicleId) {
      if (this.vehicleId !== null) this.handleVehicleDestroyed(this.vehicleId);
      return;
    }
    this.lastVehiclePosition.set(pose.position.x, pose.position.y, pose.position.z);
    this.vehicleHeading = pose.heading;
    const throttle = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const steer = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    this.deps.vehicles.setInput({ throttle, steer, handbrake: this.keys.has('Space') });
    this.prompt = { key: 'E', text: 'EXIT VEHICLE' };
    void dt;
  }

  private computeAimRay(): { origin: THREE.Vector3; direction: THREE.Vector3 } {
    const forward = this.getLookDirection();
    const origin = this.position.clone().add(new THREE.Vector3(0, PLAYER.eyeHeight - 0.25, 0));
    const target = this.deps.camera.position.clone().addScaledVector(forward, 250);
    const direction = target.sub(origin);
    if (direction.lengthSq() < 0.000001) direction.copy(forward);
    return { origin, direction: direction.normalize() };
  }

  private getLookDirection(): THREE.Vector3 {
    const cosPitch = Math.cos(this.pitch);
    return new THREE.Vector3(-Math.sin(this.yaw) * cosPitch, Math.sin(this.pitch), -Math.cos(this.yaw) * cosPitch);
  }

  private updateCamera(dt: number, elapsed: number, instant = false): void {
    if (this.mode === 'vehicle') this.updateVehicleCamera(dt, instant);
    else this.updateFootCamera(dt, instant);
    this.applyCameraShake(dt, elapsed);
  }

  private updateFootCamera(dt: number, instant: boolean): void {
    const forward = this.getLookDirection();
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const focus = this.position.clone().add(new THREE.Vector3(0, PLAYER.eyeHeight, 0)).addScaledVector(right, 0.25);
    const distance = this.aiming ? 2.1 : 4.4;
    const shoulder = this.aiming ? 0.55 : 0.7;
    const desired = focus.clone().addScaledVector(forward, -distance).addScaledVector(right, shoulder);
    const boom = desired.clone().sub(focus);
    const boomLength = boom.length();
    if (boomLength > 0.001) {
      boom.normalize();
      const hit = this.deps.structural.raycast(focus, boom, boomLength);
      if (hit && hit.distance < boomLength) {
        desired.copy(focus).addScaledVector(boom, Math.max(0.25, hit.distance - 0.12));
      }
    }
    if (instant) this.deps.camera.position.copy(desired);
    else this.deps.camera.position.lerp(desired, 1 - Math.exp(-18 * dt));
    this.deps.camera.rotation.order = 'YXZ';
    this.deps.camera.rotation.set(this.pitch, this.yaw, 0);
    const targetFov = this.aiming ? 46 : CAMERA.fov;
    this.deps.camera.fov = instant ? targetFov : THREE.MathUtils.lerp(this.deps.camera.fov, targetFov, 1 - Math.exp(-12 * dt));
    this.deps.camera.updateProjectionMatrix();
  }

  private updateVehicleCamera(dt: number, instant: boolean): void {
    const pose = this.deps.vehicles.getActivePose();
    if (!pose) return;
    const heading = pose.heading + this.vehicleOrbit;
    const forward = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading));
    const target = new THREE.Vector3(pose.position.x, pose.position.y + 1.2, pose.position.z);
    const desired = target.clone().addScaledVector(forward, -6.5).add(new THREE.Vector3(0, 2.4, 0));
    if (instant) this.deps.camera.position.copy(desired);
    else this.deps.camera.position.lerp(desired, 1 - Math.exp(-7 * dt));
    this.deps.camera.lookAt(target);
    const targetFov = CAMERA.fov + Math.min(14, pose.speed * 0.22);
    this.deps.camera.fov = instant ? targetFov : THREE.MathUtils.lerp(this.deps.camera.fov, targetFov, 1 - Math.exp(-5 * dt));
    this.deps.camera.updateProjectionMatrix();
  }

  private applyCameraShake(dt: number, _elapsed: number): void {
    if (this.shakeTime <= 0) return;
    this.shakeTime = Math.max(0, this.shakeTime - dt);
    const strength = this.shakeStrength * (this.shakeDuration > 0 ? this.shakeTime / this.shakeDuration : 0);
    this.deps.camera.position.x += (Math.random() - 0.5) * strength * 0.18;
    this.deps.camera.position.y += (Math.random() - 0.5) * strength * 0.14;
    this.deps.camera.position.z += (Math.random() - 0.5) * strength * 0.18;
    this.deps.camera.rotation.z += (Math.random() - 0.5) * strength * 0.025;
    if (this.shakeTime <= 0) this.shakeStrength = 0;
  }

  private updateCharacter(dt: number, elapsed: number): void {
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    let facingYaw = this.yaw;
    if (this.mode === 'foot' && !this.aiming && speed > 0.4) {
      facingYaw = Math.atan2(-this.velocity.x, -this.velocity.z);
    }
    this.character.root.visible = this.mode === 'foot';
    this.character.update(dt, elapsed, {
      position: this.position,
      facingYaw,
      pitch: this.pitch,
      speed,
      sprinting: this.sprinting,
      aiming: this.aiming,
      onGround: this.onGround,
      verticalVelocity: this.velocity.y,
    });
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.keys.clear();
      this.aiming = false;
      this.sprinting = false;
      this.weapons.triggerUp();
      if (this.mode === 'vehicle') this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
      this.exitPointerLock();
    }
  }

  requestPointerLock(): void {
    if (!this.enabled || this.dead || this.pointerLocked) return;
    const canvas = this.deps.canvas as HTMLElement & { requestPointerLock?: () => unknown };
    if (typeof canvas.requestPointerLock !== 'function') return;
    try {
      const result = canvas.requestPointerLock();
      if (result instanceof Promise) void result.catch(() => undefined);
    } catch {
      // Keyboard controls remain available when pointer lock is denied.
    }
  }

  exitPointerLock(): void {
    const doc = typeof document !== 'undefined' ? document : null;
    try {
      if (doc?.pointerLockElement) doc.exitPointerLock();
      else {
        const canvas = this.deps.canvas as HTMLElement & { exitPointerLock?: () => void };
        canvas.exitPointerLock?.();
      }
    } catch {
      // Pointer lock is optional; input state is still cleared.
    }
  }

  setSensitivity(value: number): void {
    this.sensitivity = clamp(Number.isFinite(value) ? value : 1, 0.2, 3);
  }

  debugTeleport(x: number, y: number, z: number, yaw?: number): void {
    if (this.mode === 'vehicle') {
      this.deps.vehicles.setPlayerVehicle(null);
      this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
      this.mode = 'foot';
      this.vehicleId = null;
      this.vehicleName = '';
      this.character.root.visible = true;
    }
    this.position.set(x, y, z);
    this.clampPosition(this.position);
    const resolved = this.deps.vehicles.resolvePlayerCollision(this.position, PLAYER.radius);
    this.position.x = resolved.x;
    this.position.z = resolved.z;
    this.resolveStructuralOverlap(this.position);
    const support = this.highestSupportAt(this.position.x, this.position.z, this.position.y + PLAYER.stepHeight);
    if (support !== null && Math.abs(support - this.position.y) <= PLAYER.stepHeight + 0.1) {
      this.position.y = support;
      this.onGround = true;
    } else {
      this.position.y = Math.max(0, this.position.y);
      this.onGround = false;
    }
    this.velocity.set(0, 0, 0);
    if (yaw !== undefined && Number.isFinite(yaw)) this.yaw = yaw;
    this.pitch = 0;
    this.aiming = false;
    this.updateInsideBuilding();
    this.updatePrompt();
    this.updateCamera(0, 0, true);
    this.updateCharacter(0, 0);
  }

  getSnapshot(): PlayerSnapshot {
    const states = this.weapons.getWeaponStates();
    const active = states.find((state) => state.id === this.weapons.getActiveWeapon()) ?? states[0];
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    return {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      yaw: this.yaw,
      pitch: this.pitch,
      hp: this.hp,
      maxHp: PLAYER.maxHp,
      dead: this.dead,
      mode: this.mode,
      vehicleId: this.vehicleId,
      weapons: states,
      activeWeapon: this.weapons.getActiveWeapon(),
      reloading: active.reloading,
      reloadProgress: active.reloadProgress,
      aiming: this.aiming,
      spread: this.weapons.getSpread(this.aiming, speed, this.sprinting),
      insideBuildingId: this.insideBuilding?.id ?? null,
      insideBuildingName: this.insideBuilding?.name ?? null,
      prompt: this.prompt ? { ...this.prompt } : null,
      pointerLocked: this.pointerLocked,
      sprinting: this.sprinting,
      canFire: this.weapons.canFire(this.canControl()),
    };
  }

  damage(amount: number, source = 'unknown'): void {
    if (this.dead || !Number.isFinite(amount) || amount <= 0) return;
    this.hp = Math.max(0, this.hp - amount);
    const died = this.hp <= 0;
    if (died) {
      this.dead = true;
      this.keys.clear();
      this.aiming = false;
      this.weapons.triggerUp();
      if (this.mode === 'vehicle') {
        this.deps.vehicles.setPlayerVehicle(null);
        this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
        this.mode = 'foot';
        this.vehicleId = null;
        this.vehicleName = '';
        this.character.root.visible = true;
      }
      this.exitPointerLock();
    }
    this.deps.events.emit('player:damaged', { amount, hp: this.hp, source });
    if (died) this.deps.events.emit('player:died', { source });
  }

  heal(amount: number): void {
    if (this.dead || !Number.isFinite(amount) || amount <= 0) return;
    this.hp = Math.min(PLAYER.maxHp, this.hp + amount);
    this.deps.events.emit('player:heal', { amount, hp: this.hp });
  }

  refillAmmo(): void {
    this.weapons.refill();
    this.deps.events.emit('player:resupply', { position: this.position });
  }

  respawn(): void {
    if (this.mode === 'vehicle') {
      this.deps.vehicles.setPlayerVehicle(null);
      this.deps.vehicles.setInput(NEUTRAL_VEHICLE_INPUT);
    }
    this.mode = 'foot';
    this.vehicleId = null;
    this.vehicleName = '';
    this.dead = false;
    this.enabled = true;
    this.hp = PLAYER.maxHp;
    const spawn = this.deps.city.playerSpawn.position;
    this.position.set(spawn[0], spawn[1], spawn[2]);
    this.velocity.set(0, 0, 0);
    this.yaw = this.deps.city.playerSpawn.yaw;
    this.pitch = 0;
    this.aiming = false;
    this.sprinting = false;
    this.onGround = true;
    this.character.root.visible = true;
    this.weapons.refill();
    this.weapons.clearRockets();
    this.updateInsideBuilding();
    this.updatePrompt();
    this.updateCamera(0, 0, true);
    this.updateCharacter(0, 0);
    this.deps.events.emit('player:respawn', { position: this.position });
  }

  getDebugState(): Record<string, unknown> {
    const states = this.weapons.getWeaponStates();
    const active = states.find((state) => state.id === this.weapons.getActiveWeapon()) ?? states[0];
    return {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      yaw: this.yaw,
      hp: this.hp,
      mode: this.mode,
      weapon: this.weapons.getActiveWeapon(),
      ammo: active.ammo,
      insideBuildingId: this.insideBuilding?.id ?? null,
      onGround: this.onGround,
      vehicleId: this.vehicleId,
      pointerLocked: this.pointerLocked,
      dead: this.dead,
      enabled: this.enabled,
      sensitivity: this.sensitivity,
      ...this.weapons.getDebugState(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.setEnabled(false);
    const canvas = this.deps.canvas;
    canvas.removeEventListener('click', this.handleCanvasClick);
    canvas.removeEventListener('mousedown', this.handleMouseDown);
    canvas.removeEventListener('wheel', this.handleWheel);
    canvas.removeEventListener('contextmenu', this.handleContextMenu);
    this.keyboardTarget.removeEventListener('keydown', this.handleKeyDown);
    this.keyboardTarget.removeEventListener('keyup', this.handleKeyUp);
    this.mouseMoveTarget.removeEventListener('mousemove', this.handleMouseMove);
    this.mouseUpTarget.removeEventListener('mouseup', this.handleMouseUp);
    this.pointerLockTarget.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    for (const unsubscribe of this.eventUnsubscribers) unsubscribe();
    this.eventUnsubscribers.length = 0;
    this.weapons.dispose();
    this.character.dispose();
  }
}
