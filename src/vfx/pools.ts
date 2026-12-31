import * as THREE from 'three';
import type { Vec3 } from '../game/types';
import { createToonMaterial } from '../render/materials';

const _color = new THREE.Color();
const _start = new THREE.Vector3();
const _end = new THREE.Vector3();
const _direction = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _position = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _identityQuaternion = new THREE.Quaternion();
const _matrix = new THREE.Matrix4();
const _zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
const _euler = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const _forward = new THREE.Vector3(0, 0, 1);

export interface ParticleOptions {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  size: number;
  endSize: number;
  color: number;
  alpha?: number;
  gravity?: number;
  drag?: number;
  /** 0 = smoke/dust, 1 = spark, 2 = fire, 3 = glass glint. */
  kind?: number;
  bounce?: boolean;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  endSize: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  gravity: number;
  drag: number;
  kind: number;
  bounce: boolean;
}

const PARTICLE_VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aKind;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;

void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = clamp(aSize * (uScale / max(0.1, -mvPosition.z)), 1.0, 256.0);
  vColor = aColor;
  vAlpha = aAlpha;
  vKind = aKind;
}
`;

const PARTICLE_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vKind;

void main() {
  vec2 point = gl_PointCoord - 0.5;
  float distanceToCenter = length(point) * 2.0;
  if (distanceToCenter > 1.0) discard;
  float soft = 1.0 - smoothstep(0.1, 1.0, distanceToCenter);
  float core = 1.0 - smoothstep(0.0, 0.42, distanceToCenter);
  float alpha = vAlpha;
  vec3 color = vColor;
  if (vKind > 0.5 && vKind < 1.5) {
    alpha *= 1.0 - smoothstep(0.62, 1.0, distanceToCenter);
    color += core * 0.25;
  } else if (vKind > 1.5 && vKind < 2.5) {
    alpha *= soft;
    color += core * 0.08;
  } else {
    alpha *= soft;
  }
  gl_FragColor = vec4(color, alpha);
}
`;

/** Fixed-capacity point pool. Round-robin acquisition bounds both memory and draw calls. */
export class ParticlePool {
  readonly points: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly particles: Particle[];
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly kinds: Float32Array;
  private cursor = 0;

  constructor(capacity: number, blending: THREE.Blending, name: string, parent: THREE.Object3D) {
    this.positions = new Float32Array(capacity * 3);
    this.colors = new Float32Array(capacity * 3);
    this.sizes = new Float32Array(capacity);
    this.alphas = new Float32Array(capacity);
    this.kinds = new Float32Array(capacity);
    this.particles = Array.from({ length: capacity }, () => ({
      active: false,
      x: 0, y: -10000, z: 0,
      vx: 0, vy: 0, vz: 0,
      age: 0, life: 1,
      size: 0, endSize: 0,
      r: 1, g: 1, b: 1,
      alpha: 0, gravity: 0, drag: 0,
      kind: 0, bounce: false,
    }));
    for (let i = 0; i < capacity; i += 1) this.positions[i * 3 + 1] = -10000;

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aKind', new THREE.BufferAttribute(this.kinds, 1).setUsage(THREE.DynamicDrawUsage));

    this.material = new THREE.ShaderMaterial({
      name: `${name}-material`,
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      uniforms: { uScale: { value: 420 } },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending,
      toneMapped: false,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = name;
    this.points.frustumCulled = false;
    this.points.renderOrder = blending === THREE.AdditiveBlending ? 12 : 10;
    parent.add(this.points);
  }

  spawn(options: ParticleOptions): void {
    const particle = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.particles.length;
    particle.active = true;
    particle.x = options.x;
    particle.y = options.y;
    particle.z = options.z;
    particle.vx = options.vx;
    particle.vy = options.vy;
    particle.vz = options.vz;
    particle.age = 0;
    particle.life = Math.max(0.01, options.life);
    particle.size = Math.max(0.001, options.size);
    particle.endSize = Math.max(0.001, options.endSize);
    particle.alpha = options.alpha ?? 1;
    particle.gravity = options.gravity ?? 0;
    particle.drag = options.drag ?? 0;
    particle.kind = options.kind ?? 0;
    particle.bounce = options.bounce ?? false;
    _color.setHex(options.color);
    particle.r = _color.r;
    particle.g = _color.g;
    particle.b = _color.b;
  }

  update(dt: number): void {
    for (let i = 0; i < this.particles.length; i += 1) {
      const particle = this.particles[i];
      const offset = i * 3;
      if (!particle.active) {
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        this.positions[offset + 1] = -10000;
        continue;
      }

      particle.age += dt;
      if (particle.age >= particle.life) {
        particle.active = false;
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        this.positions[offset + 1] = -10000;
        continue;
      }

      const t = particle.age / particle.life;
      const damping = 1 / (1 + particle.drag * dt);
      particle.vx *= damping;
      particle.vz *= damping;
      particle.vy = particle.vy * damping - particle.gravity * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.z += particle.vz * dt;
      if (particle.bounce && particle.y < 0.04 && particle.vy < 0) {
        particle.y = 0.04;
        particle.vy = -particle.vy * 0.18;
        particle.vx *= 0.72;
        particle.vz *= 0.72;
      }

      this.positions[offset] = particle.x;
      this.positions[offset + 1] = particle.y;
      this.positions[offset + 2] = particle.z;
      this.colors[offset] = particle.r;
      this.colors[offset + 1] = particle.g;
      this.colors[offset + 2] = particle.b;
      this.kinds[i] = particle.kind;
      this.sizes[i] = particle.size + (particle.endSize - particle.size) * t;
      const fadeIn = Math.min(1, t * 12);
      const fadeOut = particle.kind > 0.5 ? 1 - t : 1 - t * t;
      this.alphas[i] = particle.alpha * fadeIn * Math.max(0, fadeOut);
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aColor.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
    this.geometry.attributes.aKind.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface Tracer {
  active: boolean;
  sx: number;
  sy: number;
  sz: number;
  ex: number;
  ey: number;
  ez: number;
  age: number;
  life: number;
  width: number;
  color: number;
}

/** One instanced draw call for all short-lived weapon tracers. */
export class TracerPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BoxGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly tracers: Tracer[];
  private cursor = 0;

  constructor(capacity: number, parent: THREE.Object3D) {
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.name = 'vfx-tracers';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tracers = Array.from({ length: capacity }, () => ({
      active: false, sx: 0, sy: 0, sz: 0, ex: 0, ey: 0, ez: 0,
      age: 0, life: 0.1, width: 0.025, color: 0xffffff,
    }));
    for (let i = 0; i < capacity; i += 1) {
      this.mesh.setMatrixAt(i, _zeroMatrix);
      this.mesh.setColorAt(i, _color.setHex(0xffffff));
    }
    parent.add(this.mesh);
  }

  spawn(
    sx: number, sy: number, sz: number,
    ex: number, ey: number, ez: number,
    color: number, life = 0.12, width = 0.025,
  ): number {
    const index = this.cursor;
    this.cursor = (this.cursor + 1) % this.tracers.length;
    const tracer = this.tracers[index];
    tracer.active = true;
    tracer.sx = sx; tracer.sy = sy; tracer.sz = sz;
    tracer.ex = ex; tracer.ey = ey; tracer.ez = ez;
    tracer.age = 0;
    tracer.life = life;
    tracer.width = width;
    tracer.color = color;
    return index;
  }

  setEnd(index: number, point: Vec3): void {
    const tracer = this.tracers[index];
    if (!tracer.active) return;
    tracer.ex = point.x;
    tracer.ey = point.y;
    tracer.ez = point.z;
  }

  isActive(index: number): boolean {
    return this.tracers[index]?.active ?? false;
  }

  update(dt: number): void {
    for (let i = 0; i < this.tracers.length; i += 1) {
      const tracer = this.tracers[i];
      if (!tracer.active) continue;
      tracer.age += dt;
      if (tracer.age >= tracer.life) {
        tracer.active = false;
        this.mesh.setMatrixAt(i, _zeroMatrix);
        continue;
      }
      _start.set(tracer.sx, tracer.sy, tracer.sz);
      _end.set(tracer.ex, tracer.ey, tracer.ez);
      _direction.subVectors(_end, _start);
      const length = _direction.length();
      if (length < 0.001) {
        this.mesh.setMatrixAt(i, _zeroMatrix);
        continue;
      }
      const t = tracer.age / tracer.life;
      _mid.addVectors(_start, _end).multiplyScalar(0.5);
      _direction.normalize();
      _quaternion.setFromUnitVectors(_up, _direction);
      const width = tracer.width * (1 - t * 0.65);
      _scale.set(width, length, width);
      _matrix.compose(_mid, _quaternion, _scale);
      this.mesh.setMatrixAt(i, _matrix);
      this.mesh.setColorAt(i, _color.setHex(tracer.color).multiplyScalar(1 - t * 0.7));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

function createDecalTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = ((x + 0.5) / size) * 2 - 1;
      const dy = ((y + 0.5) / size) * 2 - 1;
      const distance = Math.sqrt(dx * dx + dy * dy);
      let alpha = 0;
      if (distance < 0.28) alpha = 225;
      else if (distance < 0.48) alpha = 150 * (1 - (distance - 0.28) / 0.2);
      else if (distance < 0.64) alpha = 60 * (1 - (distance - 0.48) / 0.16);
      const index = (y * size + x) * 4;
      data[index] = 13;
      data[index + 1] = 22;
      data[index + 2] = 32;
      data[index + 3] = Math.round(alpha);
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

interface Decal {
  active: boolean;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  age: number;
  life: number;
  size: number;
}

/** Instanced, procedural bullet-hole decals with a bounded lifetime. */
export class DecalPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly texture: THREE.DataTexture;
  private readonly decals: Decal[];
  private cursor = 0;

  constructor(capacity: number, parent: THREE.Object3D) {
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.texture = createDecalTexture();
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.name = 'vfx-decals';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.decals = Array.from({ length: capacity }, () => ({
      active: false, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0,
      age: 0, life: 24, size: 0.2,
    }));
    for (let i = 0; i < capacity; i += 1) this.mesh.setMatrixAt(i, _zeroMatrix);
    parent.add(this.mesh);
  }

  spawn(point: Vec3, normal: Vec3 | undefined, size = 0.2): void {
    const decal = this.decals[this.cursor];
    this.cursor = (this.cursor + 1) % this.decals.length;
    decal.active = true;
    decal.x = point.x; decal.y = point.y; decal.z = point.z;
    decal.nx = normal?.x ?? 0;
    decal.ny = normal?.y ?? 1;
    decal.nz = normal?.z ?? 0;
    decal.age = 0;
    decal.life = 24;
    decal.size = size;
  }

  update(dt: number): void {
    for (let i = 0; i < this.decals.length; i += 1) {
      const decal = this.decals[i];
      if (!decal.active) continue;
      decal.age += dt;
      if (decal.age >= decal.life) {
        decal.active = false;
        this.mesh.setMatrixAt(i, _zeroMatrix);
        continue;
      }
      _normal.set(decal.nx, decal.ny, decal.nz);
      if (_normal.lengthSq() < 0.001) _normal.set(0, 1, 0);
      _normal.normalize();
      _position.set(decal.x, decal.y, decal.z).addScaledVector(_normal, 0.018);
      _quaternion.setFromUnitVectors(_forward, _normal);
      _scale.setScalar(decal.size);
      _matrix.compose(_position, _quaternion, _scale);
      this.mesh.setMatrixAt(i, _matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

interface Shockwave {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
  radius: number;
  color: number;
}

/** Expanding horizontal shockwave rings, batched into one instanced mesh. */
export class RingPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.RingGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly rings: Shockwave[];
  private cursor = 0;

  constructor(capacity: number, parent: THREE.Object3D) {
    this.geometry = new THREE.RingGeometry(0.82, 1, 48);
    this.geometry.rotateX(-Math.PI / 2);
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.name = 'vfx-shockwaves';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rings = Array.from({ length: capacity }, () => ({
      active: false, x: 0, y: 0, z: 0, age: 0, life: 0.6, radius: 1, color: 0xffffff,
    }));
    for (let i = 0; i < capacity; i += 1) {
      this.mesh.setMatrixAt(i, _zeroMatrix);
      this.mesh.setColorAt(i, _color.setHex(0xffffff));
    }
    parent.add(this.mesh);
  }

  spawn(position: Vec3, radius: number, color: number): void {
    const ring = this.rings[this.cursor];
    this.cursor = (this.cursor + 1) % this.rings.length;
    ring.active = true;
    ring.x = position.x; ring.y = position.y; ring.z = position.z;
    ring.age = 0;
    ring.life = 0.55 + Math.min(0.35, radius * 0.025);
    ring.radius = radius;
    ring.color = color;
  }

  update(dt: number): void {
    for (let i = 0; i < this.rings.length; i += 1) {
      const ring = this.rings[i];
      if (!ring.active) continue;
      ring.age += dt;
      if (ring.age >= ring.life) {
        ring.active = false;
        this.mesh.setMatrixAt(i, _zeroMatrix);
        continue;
      }
      const t = ring.age / ring.life;
      const radius = ring.radius * (0.25 + 0.75 * t);
      _position.set(ring.x, ring.y + 0.04, ring.z);
      _scale.setScalar(radius);
      _matrix.compose(_position, _identityQuaternion, _scale);
      this.mesh.setMatrixAt(i, _matrix);
      this.mesh.setColorAt(i, _color.setHex(ring.color).multiplyScalar(1 - t));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export interface DebrisOptions {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  sx: number;
  sy: number;
  sz: number;
  color: number;
  life: number;
  rx?: number;
  ry?: number;
  rz?: number;
  wx?: number;
  wy?: number;
  wz?: number;
  bounce?: boolean;
}

interface DebrisChip {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  wx: number;
  wy: number;
  wz: number;
  age: number;
  life: number;
  sx: number;
  sy: number;
  sz: number;
  color: number;
  bounce: boolean;
}

/** Shared rigid-chip pool for structural debris and glass shards. */
export class DebrisPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BoxGeometry;
  private readonly material: THREE.MeshToonMaterial;
  private readonly chips: DebrisChip[];
  private cursor = 0;

  constructor(capacity: number, parent: THREE.Object3D) {
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = createToonMaterial(0xffffff);
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.name = 'vfx-debris';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chips = Array.from({ length: capacity }, () => ({
      active: false,
      x: 0, y: -10000, z: 0, vx: 0, vy: 0, vz: 0,
      rx: 0, ry: 0, rz: 0, wx: 0, wy: 0, wz: 0,
      age: 0, life: 2, sx: 0.1, sy: 0.1, sz: 0.1,
      color: 0xffffff, bounce: true,
    }));
    for (let i = 0; i < capacity; i += 1) {
      this.mesh.setMatrixAt(i, _zeroMatrix);
      this.mesh.setColorAt(i, _color.setHex(0xffffff));
    }
    parent.add(this.mesh);
  }

  spawn(options: DebrisOptions): void {
    const chip = this.chips[this.cursor];
    this.cursor = (this.cursor + 1) % this.chips.length;
    chip.active = true;
    chip.x = options.x; chip.y = options.y; chip.z = options.z;
    chip.vx = options.vx; chip.vy = options.vy; chip.vz = options.vz;
    chip.rx = options.rx ?? 0; chip.ry = options.ry ?? 0; chip.rz = options.rz ?? 0;
    chip.wx = options.wx ?? 0; chip.wy = options.wy ?? 0; chip.wz = options.wz ?? 0;
    chip.age = 0;
    chip.life = Math.max(0.1, options.life);
    chip.sx = Math.max(0.01, options.sx);
    chip.sy = Math.max(0.01, options.sy);
    chip.sz = Math.max(0.01, options.sz);
    chip.color = options.color;
    chip.bounce = options.bounce ?? true;
  }

  update(dt: number): void {
    for (let i = 0; i < this.chips.length; i += 1) {
      const chip = this.chips[i];
      if (!chip.active) continue;
      chip.age += dt;
      if (chip.age >= chip.life) {
        chip.active = false;
        this.mesh.setMatrixAt(i, _zeroMatrix);
        continue;
      }
      chip.vy -= 16 * dt;
      chip.x += chip.vx * dt;
      chip.y += chip.vy * dt;
      chip.z += chip.vz * dt;
      chip.rx += chip.wx * dt;
      chip.ry += chip.wy * dt;
      chip.rz += chip.wz * dt;
      const floor = chip.sy * 0.5;
      if (chip.bounce && chip.y < floor) {
        chip.y = floor;
        if (chip.vy < 0) chip.vy = -chip.vy * 0.18;
        chip.vx *= 0.72;
        chip.vz *= 0.72;
        chip.wx *= 0.72;
        chip.wy *= 0.72;
        chip.wz *= 0.72;
      }
      _position.set(chip.x, chip.y, chip.z);
      _euler.set(chip.rx, chip.ry, chip.rz);
      _quaternion.setFromEuler(_euler);
      _scale.set(chip.sx, chip.sy, chip.sz);
      _matrix.compose(_position, _quaternion, _scale);
      this.mesh.setMatrixAt(i, _matrix);
      this.mesh.setColorAt(i, _color.setHex(chip.color));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
