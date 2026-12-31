/**
 * BRICKFALL — toon material + procedural texture helpers.
 *
 * Initial lead scaffold; ownership hands off to the render/VFX workstream.
 * Keep these exports and signatures stable: environment + buildings import them.
 */
import * as THREE from 'three';
import { PALETTE } from '../game/config';

export interface ToonMaterialOptions {
  color?: number;
  gradientSteps?: number;
  emissive?: number;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
  side?: THREE.Side;
  vertexColors?: boolean;
  map?: THREE.Texture | null;
  flatShading?: boolean;
  depthWrite?: boolean;
  fog?: boolean;
}

const gradientCache = new Map<number, THREE.DataTexture>();

/** Hard-stepped 3- or 4-band lighting ramp for cel shading. */
export function getToonGradient(steps = 3): THREE.DataTexture {
  const key = Math.max(2, Math.min(5, Math.round(steps)));
  const cached = gradientCache.get(key);
  if (cached) return cached;

  const data = new Uint8Array(key);
  for (let i = 0; i < key; i++) {
    // Lift the darkest band so shadowed faces keep their local color.
    const t = i / (key - 1);
    data[i] = Math.round((0.50 + 0.50 * t) * 255);
  }
  const texture = new THREE.DataTexture(data, key, 1, THREE.RedFormat);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  gradientCache.set(key, texture);
  return texture;
}

export function createToonMaterial(
  color: number,
  opts: ToonMaterialOptions = {},
): THREE.MeshToonMaterial {
  const material = new THREE.MeshToonMaterial({
    color: opts.color ?? color,
    gradientMap: getToonGradient(opts.gradientSteps ?? 3),
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 1,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    side: opts.side ?? THREE.FrontSide,
    vertexColors: opts.vertexColors ?? false,
    map: opts.map ?? null,
    depthWrite: opts.depthWrite ?? true,
    fog: opts.fog ?? true,
  });
  // r188's renderer still supports flat shading, but its toon material types omit it.
  (material as THREE.MeshToonMaterial & { flatShading: boolean }).flatShading = opts.flatShading ?? false;
  material.name = 'brickfall-toon';
  return material;
}

/** Flat, unlit material for emissive windows, neon tubes, and interior light strips. */
export function createGlowMaterial(
  color: number,
  opts: { transparent?: boolean; opacity?: number; side?: THREE.Side; map?: THREE.Texture | null } = {},
): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    color,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    side: opts.side ?? THREE.FrontSide,
    map: opts.map ?? null,
    toneMapped: false,
    fog: true,
  });
  material.name = 'brickfall-glow';
  return material;
}

export interface SignOptions {
  color?: string;
  background?: string;
  accent?: string;
  font?: string;
  subtext?: string;
  width?: number;
  height?: number;
  border?: boolean;
  transparent?: boolean;
  neon?: boolean;
}

const FONT_DISPLAY = '"Bebas Neue", "Arial Narrow", Impact, sans-serif';

/** Procedural sign texture: bold display lettering, thick rule, optional subtext. */
export function createSignTexture(text: string, opts: SignOptions = {}): THREE.CanvasTexture {
  const width = opts.width ?? 512;
  const height = opts.height ?? 192;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable for sign texture');

  const bg = opts.background ?? PALETTE.inkHex;
  const fg = opts.color ?? PALETTE.paperHex;
  const accent = opts.accent ?? PALETTE.orangeHex;

  ctx.clearRect(0, 0, width, height);
  if (!opts.transparent) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
  }

  if (opts.border !== false) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(6, height * 0.045);
    ctx.strokeRect(ctx.lineWidth / 2 + 4, ctx.lineWidth / 2 + 4, width - ctx.lineWidth - 8, height - ctx.lineWidth - 8);
  }

  const sub = opts.subtext;
  const mainSize = sub ? height * 0.52 : height * 0.68;
  ctx.font = `400 ${mainSize}px ${opts.font ?? FONT_DISPLAY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = fg;
  ctx.shadowColor = opts.neon ? accent : 'transparent';
  ctx.shadowBlur = opts.neon ? 18 : 0;
  ctx.fillText(text.toUpperCase(), width / 2, sub ? height * 0.43 : height * 0.52, width * 0.88);
  ctx.shadowBlur = 0;

  if (sub) {
    ctx.font = `600 ${Math.round(height * 0.13)}px "IBM Plex Mono", monospace`;
    ctx.fillStyle = accent;
    ctx.fillText(sub.toUpperCase(), width / 2, height * 0.82, width * 0.84);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** A soft radial blob texture for dust/smoke/glow sprites. */
export function createSoftDotTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)'): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.45, inner);
  grad.addColorStop(1, outer);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
