import { describe, expect, it } from 'vitest';
import { createToonMaterial, getToonGradient } from '../materials';

describe('toon material readability', () => {
  it('lifts the darkest lighting band while retaining a stepped ramp', () => {
    const gradient = getToonGradient(3);
    const data = gradient.image.data as Uint8Array;

    expect(data[0]).toBeGreaterThanOrEqual(120);
    expect(data[0]).toBeLessThan(data[1]);
    expect(data[1]).toBeLessThan(data[2]);
  });

  it('preserves the flat-shading option for the r188 renderer', () => {
    const material = createToonMaterial(0xb54a36, { flatShading: true });
    expect((material as typeof material & { flatShading: boolean }).flatShading).toBe(true);
    material.dispose();
  });
});
