import type { NpcRayHit, Vec3 } from '../game/types';

export interface NpcQuery {
  raycast(origin: Vec3, direction: Vec3, maxDistance: number): NpcRayHit | null;
  damage(npcId: number, amount: number, point?: Vec3, direction?: Vec3): void;
}
