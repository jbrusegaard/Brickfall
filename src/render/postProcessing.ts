import { QUALITY_DEFAULTS } from '../game/config';
import type { QualityLevel } from '../game/types';

export interface PostQualitySettings {
  maxPixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  postProcess: boolean;
  colorEdges: boolean;
  halftone: boolean;
  grain: number;
  posterizeSteps: number;
  edgeStrength: number;
  exposure: number;
  shadowLift: number;
  vignette: number;
}

/** Quality-dependent render and print-style post settings. */
export function getPostQualitySettings(quality: QualityLevel): PostQualitySettings {
  const defaults = QUALITY_DEFAULTS[quality];
  const high = quality === 'high';
  return {
    maxPixelRatio: defaults.pixelRatio,
    shadows: defaults.shadows,
    shadowMapSize: defaults.shadowMapSize,
    postProcess: defaults.postProcess,
    colorEdges: high,
    halftone: high,
    grain: high ? 0.035 : 0.018,
    posterizeSteps: high ? 6 : 4,
    edgeStrength: high ? 1.05 : 0.75,
    exposure: high ? 1.22 : 1.14,
    shadowLift: high ? 0.025 : 0.015,
    vignette: high ? 0.18 : 0.12,
  };
}

/** Clamp the actual device ratio to the selected quality's budget. */
export function getRenderPixelRatio(quality: QualityLevel, devicePixelRatio = 1): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(ratio, getPostQualitySettings(quality).maxPixelRatio);
}

export const POST_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Full-screen print/ink pass. The scene target is linear; this shader performs
 * tone mapping and converts to sRGB itself so the final canvas is not double
 * encoded. Low quality uses a five-tap depth edge and omits color Sobel/halftone.
 */
export function createPostFragmentShader(quality: QualityLevel): string {
  const qualityDefine = quality === 'low' ? '#define LOW_QUALITY 1' : '#define HIGH_QUALITY 1';
  return /* glsl */ `
precision highp float;
${qualityDefine}

uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform vec2 uResolution;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uTime;
uniform float uExposure;
uniform float uShadowLift;
uniform float uEdgeStrength;
uniform float uHalftone;
uniform float uGrain;
uniform float uPosterizeSteps;
uniform float uVignette;
uniform float uAttract;
varying vec2 vUv;

float linearDepth(vec2 uv) {
  float depth = texture2D(tDepth, uv).x;
  float viewZ = (uCameraNear * uCameraFar) /
    ((uCameraFar - uCameraNear) * depth - uCameraFar);
  return -viewZ;
}

float luma(vec3 color) {
  return dot(color, vec3(0.299, 0.587, 0.114));
}

vec3 acesToneMap(vec3 color) {
  return clamp((color * (2.51 * color + 0.03)) /
    (color * (2.43 * color + 0.59) + 0.14), 0.0, 1.0);
}

vec3 linearToSRGB(vec3 color) {
  vec3 low = color * 12.92;
  vec3 high = 1.055 * pow(max(color, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), color));
}

float hash(vec2 point) {
  return fract(sin(dot(point, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 texel = 1.0 / uResolution;
  vec3 centerColor = texture2D(tDiffuse, vUv).rgb;
  float centerDepth = linearDepth(vUv);
  float depthEdge;
  float colorEdge;

#ifdef LOW_QUALITY
  float depthLeft = linearDepth(vUv - vec2(texel.x, 0.0));
  float depthRight = linearDepth(vUv + vec2(texel.x, 0.0));
  float depthUp = linearDepth(vUv + vec2(0.0, texel.y));
  float depthDown = linearDepth(vUv - vec2(0.0, texel.y));
  float depthDelta = abs(depthLeft - depthRight) + abs(depthUp - depthDown);
  depthEdge = smoothstep(0.018, 0.16, depthDelta / max(centerDepth, 1.0));
  colorEdge = 0.0;
#else
  // sobel on linearized depth for stable silhouette and crease ink.
  float d00 = linearDepth(vUv + vec2(-texel.x, -texel.y));
  float d10 = linearDepth(vUv + vec2(0.0, -texel.y));
  float d20 = linearDepth(vUv + vec2(texel.x, -texel.y));
  float d01 = linearDepth(vUv + vec2(-texel.x, 0.0));
  float d21 = linearDepth(vUv + vec2(texel.x, 0.0));
  float d02 = linearDepth(vUv + vec2(-texel.x, texel.y));
  float d12 = linearDepth(vUv + vec2(0.0, texel.y));
  float d22 = linearDepth(vUv + vec2(texel.x, texel.y));
  float depthGX = -d00 + d20 - 2.0 * d01 + 2.0 * d21 - d02 + d22;
  float depthGY = -d00 - 2.0 * d10 - d20 + d02 + 2.0 * d12 + d22;
  float depthDelta = length(vec2(depthGX, depthGY));
  depthEdge = smoothstep(0.015, 0.12, depthDelta / max(centerDepth, 1.0));

  // A second Sobel on color/luma catches material and lighting discontinuities.
  float l00 = luma(texture2D(tDiffuse, vUv + vec2(-texel.x, -texel.y)).rgb);
  float l10 = luma(texture2D(tDiffuse, vUv + vec2(0.0, -texel.y)).rgb);
  float l20 = luma(texture2D(tDiffuse, vUv + vec2(texel.x, -texel.y)).rgb);
  float l01 = luma(texture2D(tDiffuse, vUv + vec2(-texel.x, 0.0)).rgb);
  float l21 = luma(texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb);
  float l02 = luma(texture2D(tDiffuse, vUv + vec2(-texel.x, texel.y)).rgb);
  float l12 = luma(texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb);
  float l22 = luma(texture2D(tDiffuse, vUv + vec2(texel.x, texel.y)).rgb);
  float colorGX = -l00 + l20 - 2.0 * l01 + 2.0 * l21 - l02 + l22;
  float colorGY = -l00 - 2.0 * l10 - l20 + l02 + 2.0 * l12 + l22;
  colorEdge = smoothstep(0.045, 0.45, length(vec2(colorGX, colorGY)));
#endif

  float inkAmount = clamp(max(depthEdge * 0.92, colorEdge * 0.44) * uEdgeStrength, 0.0, 0.92);
  vec3 color = linearToSRGB(acesToneMap(centerColor * uExposure));
  float lightness = luma(color);

  // Warm highlights and lifted cool-teal shadows retain readable dark detail.
  vec3 coolShadow = vec3(0.86, 1.02, 1.08);
  vec3 warmHighlight = vec3(1.08, 1.025, 0.90);
  color *= mix(coolShadow, warmHighlight, smoothstep(0.12, 0.85, lightness));
  color = mix(color, vec3(0.96, 0.93, 0.86), 0.025);
  float shadowMask = 1.0 - smoothstep(0.04, 0.55, lightness);
  color += vec3(0.55, 0.75, 1.0) * uShadowLift * shadowMask;

  float steps = max(2.0, uPosterizeSteps);
  vec3 posterized = floor(color * steps + 0.5) / steps;
  color = mix(color, posterized, 0.16);

#ifdef HIGH_QUALITY
  if (uHalftone > 0.5) {
    vec2 screen = vUv * uResolution / 4.0;
    float ca = cos(0.35);
    float sa = sin(0.35);
    screen = mat2(ca, -sa, sa, ca) * screen;
    vec2 cell = fract(screen) - 0.5;
    float dotShape = 1.0 - smoothstep(0.18, 0.48, length(cell));
    float shadow = 1.0 - smoothstep(0.15, 0.75, lightness);
    color *= 1.0 - (1.0 - dotShape) * shadow * 0.075 * uHalftone;
  }
#endif

  float grain = (hash(gl_FragCoord.xy + fract(uTime) * 17.0) - 0.5) * uGrain;
  color += grain;
  float vignette = smoothstep(0.28, 0.82, length(vUv - 0.5));
  color *= 1.0 - vignette * uVignette;
  color = mix(color, color * vec3(1.025, 1.0, 0.96) + vec3(0.008, 0.004, 0.0), uAttract);

  vec3 ink = vec3(0.025, 0.045, 0.070);
  color = mix(color, ink, inkAmount);
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
}
