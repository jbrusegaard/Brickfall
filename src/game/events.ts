/**
 * Typed event bus shared by every subsystem.
 * Lead-owned. Add events here only via the lead.
 */
import type {
  CollisionEvent,
  ExplosionEvent,
  StructuralKind,
  Vec3,
  WeaponId,
} from './types';

export interface GameEventMap {
  /* Weapons + combat */
  'weapon:fire': { weaponId: WeaponId; origin: Vec3; direction: Vec3; muzzle: Vec3 };
  'weapon:reloadStart': { weaponId: WeaponId; duration: number };
  'weapon:reloadEnd': { weaponId: WeaponId };
  'weapon:switch': { weaponId: WeaponId };
  'weapon:empty': { weaponId: WeaponId };
  'weapon:hit': {
    point: Vec3;
    normal?: Vec3;
    surface: 'structure' | 'glass' | 'vehicle' | 'npc' | 'ground' | 'prop';
    damage: number;
    killed?: boolean;
    vehicleId?: number;
    npcId?: number;
  };
  'explosion': ExplosionEvent;

  /* Structural destruction */
  'chunk:hit': {
    chunkId: number;
    buildingId: number;
    point: Vec3;
    normal?: Vec3;
    damage: number;
    hp: number;
    maxHp: number;
    material: string;
    kind: StructuralKind;
  };
  'chunk:destroyed': {
    chunkId: number;
    buildingId: number;
    point: Vec3;
    kind: StructuralKind;
    material: string;
    color: number;
    size: [number, number, number];
  };
  'chunk:detached': {
    chunkId: number;
    buildingId: number;
    kind: StructuralKind;
  };
  'building:collapseStart': {
    buildingId: number;
    name: string;
    chunkCount: number;
    chaosValue: number;
  };
  'building:collapsed': {
    buildingId: number;
    name: string;
    chunkCount: number;
    chaosValue: number;
    leveled: boolean;
  };
  'glass:shatter': { paneId: number; buildingId: number; point: Vec3; direction?: Vec3 };

  /* Vehicles */
  'vehicle:enter': { vehicleId: number; name: string };
  'vehicle:exit': { vehicleId: number; name: string };
  'vehicle:collision': CollisionEvent;
  'vehicle:explode': ExplosionEvent & { vehicleId: number };
  'vehicle:destroyed': { vehicleId: number; position: Vec3; name: string };
  'vehicle:engine': {
    active: boolean;
    rpm: number;
    load: number;
    speed: number;
    skid: number;
    kind: string;
  };
  /* Player */
  'player:damaged': { amount: number; hp: number; source: string };
  'player:died': { source: string };
  'player:respawn': { position: Vec3 };
  'player:jump': Record<string, never>;
  'player:land': { impact: number };
  'player:footstep': { running: boolean; surface: string };
  'player:heal': { amount: number; hp: number };
  'player:resupply': { position: Vec3 };
  'camera:shake': { strength: number; duration: number };
  'pointer:lock': Record<string, never>;
  'pointer:unlock': Record<string, never>;

  /* NPCs */
  'npc:down': { npcId: number; position: Vec3; kind: 'pedestrian' | 'driver' };
  'npc:panic': { position: Vec3; radius: number };

  /* Meta / UI */
  'game:start': Record<string, never>;
  'game:pause': Record<string, never>;
  'game:resume': Record<string, never>;
  'game:restart': Record<string, never>;
  'score:changed': { chaos: number; delta: number; combo: number };
  'objective:updated': { id: string; completed?: boolean };
  'notification': {
    title: string;
    detail?: string;
    tone?: 'info' | 'danger' | 'success' | 'chaos';
  };
  'audio:enabled': { enabled: boolean };
  'audio:music': { enabled: boolean };
  'debug:explosion': { position: Vec3; radius: number; damage: number; impulse: number };
}

export type GameEventName = keyof GameEventMap;

type Listener<K extends GameEventName> = (payload: GameEventMap[K]) => void;

export class EventBus {
  private listeners = new Map<GameEventName, Set<(payload: any) => void>>();

  on<K extends GameEventName>(event: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (payload: any) => void);
    return () => {
      set?.delete(listener as (payload: any) => void);
    };
  }

  once<K extends GameEventName>(event: K, listener: Listener<K>): () => void {
    const off = this.on(event, (payload) => {
      off();
      listener(payload);
    });
    return off;
  }

  emit<K extends GameEventName>(event: K, payload: GameEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch (error) {
        console.error(`[EventBus] listener failed for "${event}"`, error);
      }
    }
  }

  off<K extends GameEventName>(event: K, listener: Listener<K>): void {
    this.listeners.get(event)?.delete(listener as (payload: any) => void);
  }

  clear(): void {
    this.listeners.clear();
  }

  listenerCount(event: GameEventName): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}
