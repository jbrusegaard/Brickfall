import { describe, expect, it } from 'vitest';
import type { GlassPaneDef } from '../../../game/types';
import { raycastGlassPanes, shatterGlassPane } from '../glass';

const pane: GlassPaneDef = {
  id: 500001,
  buildingId: 0,
  hostChunkId: 10,
  center: [0, 1.5, 0],
  width: 2,
  height: 2,
  facing: 'south',
  color: 0x88ccff,
  shattered: false,
};

describe('glass queries', () => {
  it('returns the nearest intact pane with a finite hit point and normal', () => {
    const farther = { ...pane, id: 500002, center: [0, 1.5, -2] as [number, number, number] };
    const hit = raycastGlassPanes([farther, pane], { x: 0, y: 1.5, z: 5 }, { x: 0, y: 0, z: -1 }, 10);
    expect(hit?.paneId).toBe(pane.id);
    expect(hit?.distance).toBeGreaterThan(4);
    expect(hit?.distance).toBeLessThan(5.1);
    expect(hit?.point.z).toBeGreaterThan(0);
    expect(hit?.normal.z).toBe(1);
  });

  it('skips shattered panes and rejects invalid rays', () => {
    expect(raycastGlassPanes([{ ...pane, shattered: true }], { x: 0, y: 1.5, z: 5 }, { x: 0, y: 0, z: -1 }, 10)).toBeNull();
    expect(raycastGlassPanes([pane], { x: 0, y: 1.5, z: 5 }, { x: 0, y: 0, z: 0 }, 10)).toBeNull();
    expect(raycastGlassPanes([pane], { x: 4, y: 1.5, z: 5 }, { x: 0, y: 0, z: -1 }, 10)).toBeNull();
  });

  it('shatters a pane only once', () => {
    const target = { ...pane };
    expect(shatterGlassPane(target)).toBe(true);
    expect(target.shattered).toBe(true);
    expect(shatterGlassPane(target)).toBe(false);
  });
});
