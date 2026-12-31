import * as THREE from 'three';
import { CAMERA, PALETTE } from '../game/config';
import type { QualityLevel } from '../game/types';
import {
  createPostFragmentShader,
  getPostQualitySettings,
  getRenderPixelRatio,
  POST_VERTEX_SHADER,
} from './postProcessing';

export interface RenderSystemOptions {
  canvas: HTMLCanvasElement;
  quality?: QualityLevel;
}

/** Owns the Three.js renderer, world camera, and BRICKFALL's ink/print post pass. */
export class RenderSystem {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  /** Draw statistics for the main scene pass (captured before the post quad resets renderer.info). */
  readonly sceneStats = { calls: 0, triangles: 0, points: 0 };

  private quality: QualityLevel;
  private width = 1;
  private height = 1;
  private target: THREE.WebGLRenderTarget;
  private postScene: THREE.Scene;
  private postCamera: THREE.OrthographicCamera;
  private postMaterial: THREE.ShaderMaterial;
  private postGeometry: THREE.PlaneGeometry;
  private postEnabled = true;
  private disposed = false;

  constructor({ canvas, quality = 'high' }: RenderSystemOptions) {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.22;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(PALETTE.fog, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, CAMERA.near, CAMERA.far);
    this.scene.add(this.camera);

    this.target = this.createRenderTarget(1, 1);
    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postGeometry = new THREE.PlaneGeometry(2, 2);
    this.postMaterial = new THREE.ShaderMaterial({
      name: 'brickfall-ink-post',
      vertexShader: POST_VERTEX_SHADER,
      fragmentShader: createPostFragmentShader(quality),
      uniforms: {
        tDiffuse: { value: this.target.texture },
        tDepth: { value: this.target.depthTexture },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uCameraNear: { value: this.camera.near },
        uCameraFar: { value: this.camera.far },
        uTime: { value: 0 },
        uExposure: { value: 1.22 },
        uShadowLift: { value: 0.025 },
        uEdgeStrength: { value: 1.05 },
        uHalftone: { value: 1 },
        uGrain: { value: 0.035 },
        uPosterizeSteps: { value: 6 },
        uVignette: { value: 0.18 },
        uAttract: { value: 0.12 },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const quad = new THREE.Mesh(this.postGeometry, this.postMaterial);
    quad.frustumCulled = false;
    this.postScene.add(quad);

    const settings = getPostQualitySettings(quality);
    this.renderer.setPixelRatio(getRenderPixelRatio(quality, this.devicePixelRatio));
    this.renderer.shadowMap.enabled = settings.shadows;
    this.postEnabled = settings.postProcess;
    this.applyQualityUniforms(settings);

    const initialWidth = Math.max(1, canvas.clientWidth || canvas.width || 1);
    const initialHeight = Math.max(1, canvas.clientHeight || canvas.height || 1);
    this.resize(initialWidth, initialHeight);
  }

  private get devicePixelRatio(): number {
    return typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : 1;
  }

  private createRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;
    depthTexture.generateMipmaps = false;

    const target = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
      samples: 0,
    });
    target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    target.texture.generateMipmaps = false;
    return target;
  }

  private applyQualityUniforms(settings: ReturnType<typeof getPostQualitySettings>): void {
    const uniforms = this.postMaterial.uniforms;
    uniforms.uExposure.value = settings.exposure;
    uniforms.uShadowLift.value = settings.shadowLift;
    uniforms.uEdgeStrength.value = settings.edgeStrength;
    uniforms.uHalftone.value = settings.halftone ? 1 : 0;
    uniforms.uGrain.value = settings.grain;
    uniforms.uPosterizeSteps.value = settings.posterizeSteps;
    uniforms.uVignette.value = settings.vignette;
    this.renderer.toneMappingExposure = settings.exposure;
  }

  private applyShadowQuality(settings: ReturnType<typeof getPostQualitySettings>): void {
    this.renderer.shadowMap.enabled = settings.shadows;
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.DirectionalLight) && !(object instanceof THREE.SpotLight)) return;
      object.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
      if (object.shadow.map) {
        object.shadow.map.dispose();
        object.shadow.map = null;
      }
    });
  }

  setQuality(q: QualityLevel): void {
    if (this.disposed) return;
    this.quality = q;
    const settings = getPostQualitySettings(q);
    this.renderer.setPixelRatio(getRenderPixelRatio(q, this.devicePixelRatio));
    this.postEnabled = settings.postProcess;
    this.postMaterial.fragmentShader = createPostFragmentShader(q);
    this.postMaterial.needsUpdate = true;
    this.applyQualityUniforms(settings);
    this.applyShadowQuality(settings);
    this.resize(this.width, this.height);
  }

  resize(width: number, height: number): void {
    if (this.disposed) return;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    const pixelRatio = this.renderer.getPixelRatio();
    const pixelWidth = Math.max(1, Math.floor(this.width * pixelRatio));
    const pixelHeight = Math.max(1, Math.floor(this.height * pixelRatio));

    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height, false);
    this.target.setSize(pixelWidth, pixelHeight);
    const depth = this.target.depthTexture;
    if (depth) {
      depth.image.width = pixelWidth;
      depth.image.height = pixelHeight;
      depth.needsUpdate = true;
    }
    const resolution = this.postMaterial.uniforms.uResolution.value as THREE.Vector2;
    resolution.set(pixelWidth, pixelHeight);
    this.postMaterial.uniforms.tDiffuse.value = this.target.texture;
    this.postMaterial.uniforms.tDepth.value = this.target.depthTexture;
    this.postMaterial.uniforms.uCameraNear.value = this.camera.near;
    this.postMaterial.uniforms.uCameraFar.value = this.camera.far;
  }

  render(dt: number, elapsed: number): void {
    if (this.disposed) return;
    // dt is intentionally accepted by the game-loop contract; effects own their clocks.
    void dt;
    this.postMaterial.uniforms.uTime.value = elapsed;
    this.postMaterial.uniforms.uAttract.value = 0.1 + 0.035 * Math.sin(elapsed * 0.16);

    if (!this.postEnabled) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      this.captureSceneStats();
      return;
    }

    this.renderer.setRenderTarget(this.target);
    this.renderer.render(this.scene, this.camera);
    this.captureSceneStats();
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);
  }

  private captureSceneStats(): void {
    const info = this.renderer.info.render;
    this.sceneStats.calls = info.calls;
    this.sceneStats.triangles = info.triangles;
    this.sceneStats.points = info.points;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.postScene.clear();
    this.postGeometry.dispose();
    this.postMaterial.dispose();
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.renderer.dispose();
  }
}
