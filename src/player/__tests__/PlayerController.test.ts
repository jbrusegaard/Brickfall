import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../game/events';
import type {
  BuildingDef,
  CityData,
  DamageResult,
  VehicleHudState,
  VehiclePose,
} from '../../game/types';
import { PlayerController } from '../PlayerController';
import type { PlayerDeps } from '../PlayerController';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  vi.unstubAllGlobals();
});

function installDocument() {
  const doc = new EventTarget() as EventTarget & {
    pointerLockElement: Element | null;
    exitPointerLock: () => void;
  };
  doc.pointerLockElement = null;
  doc.exitPointerLock = () => {
    doc.pointerLockElement = null;
    doc.dispatchEvent(new Event('pointerlockchange'));
  };
  vi.stubGlobal('document', doc);
  return doc;
}

class FakeCanvas extends EventTarget {
  requestPointerLock = () => {
    const doc = globalThis.document as unknown as {
      pointerLockElement: Element | null;
      dispatchEvent: (event: Event) => boolean;
    } | undefined;
    if (doc) {
      doc.pointerLockElement = this as unknown as Element;
      doc.dispatchEvent(new Event('pointerlockchange'));
    }
  };

  exitPointerLock = () => {
    const doc = globalThis.document as unknown as {
      pointerLockElement: Element | null;
      dispatchEvent: (event: Event) => boolean;
    } | undefined;
    if (doc) {
      doc.pointerLockElement = null;
      doc.dispatchEvent(new Event('pointerlockchange'));
    }
  };
}

function key(target: EventTarget, code: string) {
  const down = new Event('keydown');
  Object.defineProperty(down, 'code', { value: code });
  target.dispatchEvent(down);
  const up = new Event('keyup');
  Object.defineProperty(up, 'code', { value: code });
  target.dispatchEvent(up);
}

function mouse(target: EventTarget, type: string, button: number) {
  const event = new Event(type);
  Object.defineProperty(event, 'button', { value: button });
  target.dispatchEvent(event);
}

function makeCity(): CityData {
  return {
    playerSpawn: { position: [2.5, 0, 31], yaw: 0 },
    parkedCarSpots: [
      { position: [8.2, 0, 34.6], heading: -Math.PI / 2, kind: 'muscle' },
    ],
    trafficRoutes: [],
    sidewalkPaths: [],
    mapBounds: { minX: -127, maxX: 127, minZ: -127, maxZ: 127 },
    landmarkBuildingId: 0,
  };
}

function makeBuildings(): PlayerDeps['buildings'] {
  const meridian: BuildingDef = {
    id: 0,
    name: 'THE MERIDIAN',
    subtitle: 'Grand hotel',
    kind: 'landmark',
    center: [0, 0, -6],
    footprint: { width: 36, depth: 30 },
    floors: 5,
    floorHeight: 3.6,
    groundFloorHeight: 4.6,
    totalChunks: 100,
    landmark: true,
  };
  return {
    group: new THREE.Group(),
    chunkDefs: [],
    buildingDefs: [meridian],
    glassPanes: [],
    walkSurfaces: [],
    raycastGlass: vi.fn(() => null),
    shatterGlass: vi.fn(() => true),
    update: vi.fn(),
    dispose: vi.fn(),
  } as unknown as PlayerDeps['buildings'];
}

function makeStructural(): PlayerDeps['structural'] & {
  applyDamage: ReturnType<typeof vi.fn>;
  applyRadialDamage: ReturnType<typeof vi.fn>;
  raycast: ReturnType<typeof vi.fn>;
} {
  const result: DamageResult = {
    destroyedIds: [],
    detachedIds: [],
    buildingIdsCollapsed: [],
    totalDamage: 0,
  };
  return {
    raycast: vi.fn(() => null),
    queryAABB: vi.fn(() => []),
    getChunkDef: vi.fn(() => undefined),
    getChunkBox: vi.fn(() => null),
    isIntact: vi.fn(() => true),
    applyDamage: vi.fn(() => result),
    applyRadialDamage: vi.fn(() => result),
    update: vi.fn(),
    getDebris: vi.fn(() => []),
    getStats: vi.fn(() => ({
      totalChunks: 0,
      destroyedChunks: 0,
      detachedChunks: 0,
      activeDebris: 0,
      collapses: 0,
      buildingsLeveled: 0,
      buildingDamage: {},
    })),
    getBuildingStatus: vi.fn(() => undefined),
    getAllBuildingStatuses: vi.fn(() => []),
  } as unknown as PlayerDeps['structural'] & {
    applyDamage: ReturnType<typeof vi.fn>;
    applyRadialDamage: ReturnType<typeof vi.fn>;
    raycast: ReturnType<typeof vi.fn>;
  };
}

function makeVehicles() {
  const pose: VehiclePose = {
    position: { x: 8.2, y: 0, z: 34.6 },
    quaternion: [0, 0, 0, 1],
    heading: -Math.PI / 2,
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
    forwardSpeed: 0,
  };
  const hud: VehicleHudState = {
    vehicleId: 1,
    name: 'MUSCLE',
    speedKmh: 0,
    gear: 0,
    rpm: 800,
    hp: 240,
    maxHp: 240,
    skidding: false,
  };
  let playerVehicleId: number | null = null;
  const setPlayerVehicle = vi.fn((id: number | null) => {
    playerVehicleId = id;
  });
  const vehicles = {
    update: vi.fn(),
    setPlayerVehicle,
    getPlayerVehicleId: vi.fn(() => playerVehicleId),
    setInput: vi.fn(),
    getNearestVehicle: vi.fn(() => ({
      id: 1,
      name: 'MUSCLE',
      distance: 2,
      position: { x: 8.2, y: 0, z: 34.6 },
    })),
    getActivePose: vi.fn(() => (playerVehicleId === null ? null : pose)),
    getActiveHud: vi.fn(() => (playerVehicleId === null ? null : hud)),
    getVehicleHud: vi.fn(() => hud),
    getMinimapEntities: vi.fn(() => []),
    raycast: vi.fn(() => null),
    applyBlast: vi.fn(),
    damageVehicle: vi.fn(),
    resolvePlayerCollision: vi.fn((position: { x: number; y: number; z: number }) => ({ ...position })),
    getVehiclePoses: vi.fn(() => []),
    getDebugState: vi.fn(() => ({})),
    dispose: vi.fn(),
  };
  return vehicles as unknown as PlayerDeps['vehicles'] & typeof vehicles;
}

function makeController() {
  installDocument();
  const canvas = new FakeCanvas();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.08, 1100);
  const events = new EventBus();
  const structural = makeStructural();
  const buildings = makeBuildings();
  const vehicles = makeVehicles();
  const deps: PlayerDeps = {
    scene,
    camera,
    events,
    canvas: canvas as unknown as HTMLElement,
    structural,
    buildings,
    vehicles,
    npcs: null,
    city: makeCity(),
  };
  const controller = new PlayerController(deps);
  cleanups.push(() => controller.dispose());
  return { controller, canvas, scene, camera, events, structural, buildings, vehicles, deps };
}

describe('PlayerController contract', () => {
  it('starts at the city spawn with three unlimited-reserve weapons', () => {
    const { controller } = makeController();
    const snapshot = controller.getSnapshot();
    expect(snapshot.position).toEqual({ x: 2.5, y: 0, z: 31 });
    expect(snapshot.hp).toBe(100);
    expect(snapshot.mode).toBe('foot');
    expect(snapshot.weapons).toHaveLength(3);
    expect(snapshot.weapons.every((weapon) => weapon.reserve === 999)).toBe(true);
    expect(snapshot.activeWeapon).toBe('sidearm');
    expect(snapshot.canFire).toBe(true);
  });

  it('teleports into The Meridian and reports its interior identity', () => {
    const { controller } = makeController();
    controller.debugTeleport(0, 0, 0, 0);
    controller.update(1 / 60, 0);
    const snapshot = controller.getSnapshot();
    expect(snapshot.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(snapshot.insideBuildingId).toBe(0);
    expect(snapshot.insideBuildingName).toBe('THE MERIDIAN');
  });

  it('clamps look sensitivity to the settings range', () => {
    const { controller } = makeController();
    controller.setSensitivity(10);
    expect(controller.getDebugState().sensitivity).toBe(3);
    controller.setSensitivity(0.01);
    expect(controller.getDebugState().sensitivity).toBe(0.2);
    controller.setSensitivity(Number.NaN);
    expect(controller.getDebugState().sensitivity).toBe(1);
  });

  it('emits damage, death, and respawn transitions', () => {
    const { controller, events } = makeController();
    const damaged = vi.fn();
    const died = vi.fn();
    const respawn = vi.fn();
    events.on('player:damaged', damaged);
    events.on('player:died', died);
    events.on('player:respawn', respawn);
    controller.damage(30, 'test');
    expect(controller.getSnapshot().hp).toBe(70);
    controller.damage(100, 'test');
    expect(controller.getSnapshot().dead).toBe(true);
    expect(controller.getSnapshot().canFire).toBe(false);
    expect(damaged).toHaveBeenCalledTimes(2);
    expect(died).toHaveBeenCalledTimes(1);
    controller.respawn();
    expect(controller.getSnapshot().hp).toBe(100);
    expect(controller.getSnapshot().dead).toBe(false);
    expect(controller.getSnapshot().position).toEqual({ x: 2.5, y: 0, z: 31 });
    expect(respawn).toHaveBeenCalledTimes(1);
  });

  it('shows enter/exit prompts and exits on the vehicle left side', () => {
    const { controller, canvas, vehicles } = makeController();
    controller.update(1 / 60, 0);
    expect(controller.getSnapshot().prompt?.text).toContain('STEAL MUSCLE');
    key(canvas, 'KeyE');
    expect(controller.getSnapshot().mode).toBe('vehicle');
    expect(controller.getSnapshot().vehicleId).toBe(1);
    expect(controller.getSnapshot().prompt).toEqual({ key: 'E', text: 'EXIT VEHICLE' });
    expect(vehicles.setPlayerVehicle).toHaveBeenLastCalledWith(1);
    key(canvas, 'KeyE');
    const snapshot = controller.getSnapshot();
    expect(snapshot.mode).toBe('foot');
    expect(snapshot.vehicleId).toBeNull();
    expect(snapshot.position.z).toBeGreaterThan(34.6);
    expect(snapshot.position.x).toBeCloseTo(8.2, 1);
    expect(vehicles.setPlayerVehicle).toHaveBeenLastCalledWith(null);
  });

  it('fires a hitscan shot and applies direct structural damage', () => {
    const { controller, canvas, events, structural } = makeController();
    structural.raycast.mockReturnValue({
      chunkId: 42,
      buildingId: 0,
      distance: 5,
      point: { x: 2.5, y: 1.4, z: 26 },
      normal: { x: 0, y: 0, z: 1 },
      kind: 'wall',
      material: 'brick',
      hp: 10,
      maxHp: 72,
    });
    const fired = vi.fn();
    const hit = vi.fn();
    events.on('weapon:fire', fired);
    events.on('weapon:hit', hit);
    controller.requestPointerLock();
    mouse(canvas, 'mousedown', 0);
    expect(structural.applyDamage).toHaveBeenCalledWith(
      42,
      36,
      expect.objectContaining({ x: 2.5, y: 1.4, z: 26 }),
      expect.objectContaining({ type: 'bullet' }),
    );
    expect(fired).toHaveBeenCalledTimes(1);
    expect(hit).toHaveBeenCalledWith(expect.objectContaining({ surface: 'structure', damage: 36 }));
    expect(controller.getSnapshot().weapons[0].ammo).toBe(11);
  });

  it('applies rocket direct damage then emits only the generic explosion', () => {
    const { controller, canvas, events, structural } = makeController();
    structural.raycast.mockReturnValue({
      chunkId: 42,
      buildingId: 0,
      distance: 1,
      point: { x: 2.5, y: 1.4, z: 29 },
      normal: { x: 0, y: 0, z: 1 },
      kind: 'column',
      material: 'concrete',
      hp: 10,
      maxHp: 200,
    });
    const explosion = vi.fn();
    const vehicleExplode = vi.fn();
    events.on('explosion', explosion);
    events.on('vehicle:explode', vehicleExplode);
    controller.requestPointerLock();
    key(canvas, 'Digit3');
    mouse(canvas, 'mousedown', 0);
    controller.update(0.05, 0.05);
    expect(structural.applyDamage).toHaveBeenCalledWith(
      42,
      250,
      expect.anything(),
      expect.objectContaining({ type: 'rocket' }),
    );
    expect(explosion).toHaveBeenCalledWith(expect.objectContaining({ source: 'rocket' }));
    expect(structural.applyRadialDamage).not.toHaveBeenCalled();
    expect(vehicleExplode).not.toHaveBeenCalled();
    expect(controller.getDebugState().rockets).toBe(0);
  });
});
