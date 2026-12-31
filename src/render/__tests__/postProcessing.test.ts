import { describe, expect, it } from 'vitest';
import {
  createPostFragmentShader,
  getPostQualitySettings,
  getRenderPixelRatio,
} from '../postProcessing';

describe('render quality and post processing', () => {
  it('caps high quality at two device pixels and low quality at one', () => {
    expect(getRenderPixelRatio('high', 3)).toBe(2);
    expect(getRenderPixelRatio('high', 1)).toBe(1);
    expect(getRenderPixelRatio('low', 3)).toBe(1);
  });

  it('keeps the full ink treatment on high and a cheaper treatment on low', () => {
    const high = getPostQualitySettings('high');
    const low = getPostQualitySettings('low');

    expect(high.shadows).toBe(true);
    expect(high.colorEdges).toBe(true);
    expect(high.halftone).toBe(true);
    expect(high.exposure).toBeGreaterThan(1.15);
    expect(high.edgeStrength).toBeGreaterThanOrEqual(1);
    expect(high.shadowLift).toBeGreaterThan(0);
    expect(low.shadows).toBe(false);
    expect(low.colorEdges).toBe(false);
    expect(low.halftone).toBe(false);
    expect(low.grain).toBeLessThan(high.grain);
  });

  it('compiles distinct high and low shader variants', () => {
    const high = createPostFragmentShader('high');
    const low = createPostFragmentShader('low');

    expect(high).toContain('sampler2D tDepth');
    expect(high).toContain('sobel');
    expect(low).toContain('#define LOW_QUALITY 1');
    expect(low).not.toBe(high);
  });
});
