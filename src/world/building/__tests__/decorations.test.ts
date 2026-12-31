import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BUILDING_PLANS } from '../../plans';
import { generateBuildings } from '../generate';
import { createDecorations } from '../decorations';

describe('building decorations', () => {
  it('stays below the mesh budget and ties every mesh to a structural host', () => {
    const generated = generateBuildings(BUILDING_PLANS);
    const result = createDecorations(generated.buildingDefs.length ? BUILDING_PLANS : [], generated.chunkDefs, generated.glassPanes, generated.walkSurfaces);
    const chunkIds = new Set(generated.chunkDefs.map((chunk) => chunk.id));
    let meshes = 0;
    result.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      meshes++;
      expect(chunkIds.has(object.userData.hostChunkId as number)).toBe(true);
    });
    expect(meshes).toBeGreaterThan(100);
    expect(meshes).toBeLessThan(1200);
    expect(result.meshCount).toBe(meshes);
  });
});
