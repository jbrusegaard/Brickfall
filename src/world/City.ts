import * as THREE from 'three';
import type { EventBus } from '../game/events';
import type { CityData } from '../game/types';
import { createCityData } from './city/data';
import { DisposalRegistry } from './city/batches';
import { createEnvironment } from './city/environment';
import { createSky } from './city/sky';

export interface CityInstance {
  group: THREE.Group;
  data: CityData;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}

/** Build the complete procedural harbor environment and its CityData contract. */
export function createCity(scene: THREE.Scene, _events: EventBus): CityInstance {
  const group = new THREE.Group();
  group.name = 'BRICKFALL-environment';
  scene.add(group);

  const data = createCityData();
  const disposables = new DisposalRegistry();
  const environment = createEnvironment(group, data, disposables);
  const sky = createSky(scene, group, disposables);
  let disposed = false;

  return {
    group,
    data,
    update: (dt, elapsed) => {
      if (disposed) return;
      const safeDt = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.1) : 0;
      const safeElapsed = Number.isFinite(elapsed) ? elapsed : 0;
      environment.update(safeDt, safeElapsed);
      sky.update(safeDt, safeElapsed);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      sky.dispose();
      scene.remove(group);
      disposables.dispose();
    },
  };
}
