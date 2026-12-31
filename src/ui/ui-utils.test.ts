import { describe, expect, it } from 'vitest';
import {
  clamp,
  formatChaos,
  formatReserve,
  getHeatLevel,
  getMinimapPoint,
  normalizeProgress,
} from './ui-utils';

describe('BRICKFALL UI formatting', () => {
  it('formats chaos with readable thousands separators', () => {
    expect(formatChaos(12500.4)).toBe('12,500');
    expect(formatChaos(0)).toBe('0');
  });

  it('uses an infinity symbol for unlimited reserve ammunition', () => {
    expect(formatReserve(999)).toBe('∞');
    expect(formatReserve(900)).toBe('∞');
    expect(formatReserve(24)).toBe('24');
  });

  it('clamps values and normalizes objective progress', () => {
    expect(clamp(12, 0, 10)).toBe(10);
    expect(normalizeProgress(3, 4)).toBe(0.75);
    expect(normalizeProgress(4, 0)).toBe(1);
  });
});

describe('BRICKFALL HUD helpers', () => {
  it('rounds heat to five district alert stars', () => {
    expect(getHeatLevel(0)).toBe(0);
    expect(getHeatLevel(3.2)).toBe(3);
    expect(getHeatLevel(99)).toBe(5);
  });

  it('projects world coordinates with north at the top of the minimap', () => {
    const bounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
    expect(getMinimapPoint(0, 0, bounds, 200)).toEqual({ x: 100, y: 100 });
    expect(getMinimapPoint(-100, -100, bounds, 200)).toEqual({ x: 0, y: 0 });
    expect(getMinimapPoint(100, 100, bounds, 200)).toEqual({ x: 200, y: 200 });
  });
});
