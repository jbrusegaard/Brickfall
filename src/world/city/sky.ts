import * as THREE from 'three';
import { PALETTE } from '../../game/config';
import { createGlowMaterial } from '../../render/materials';
import { DisposalRegistry } from './batches';

export interface SkyInstance {
  update(dt: number, elapsed: number): void;
  dispose(): void;
}

// North is -Z and south is +Z. A south-west sun lights the Meridian's
// player-facing facade and sends long shadows away from the spawn view.
const SUN_DIRECTION = new THREE.Vector3(-0.6, 0.42, 0.62).normalize();

const skyVertexShader = /* glsl */ `
  varying vec3 vWorldPosition;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const skyFragmentShader = /* glsl */ `
  uniform vec3 topColor;
  uniform vec3 midColor;
  uniform vec3 horizonColor;
  uniform vec3 sunColor;
  uniform vec3 sunDirection;
  varying vec3 vWorldPosition;

  void main() {
    vec3 direction = normalize(vWorldPosition);
    float height = direction.y;
    vec3 color = mix(horizonColor, midColor, smoothstep(-0.08, 0.22, height));
    color = mix(color, topColor, smoothstep(0.12, 0.72, height));
    float sunAlignment = max(dot(direction, sunDirection), 0.0);
    float sunHalo = pow(sunAlignment, 180.0);
    float broadHalo = pow(sunAlignment, 14.0);
    color += sunColor * (sunHalo * 0.42 + broadHalo * 0.10);
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Golden-hour sky, sun, cloud bands, fog, and the city's three-light rig. */
export function createSky(
  scene: THREE.Scene,
  group: THREE.Group,
  disposables: DisposalRegistry,
): SkyInstance {
  const previousFog = scene.fog;
  const previousBackground = scene.background;
  const fog = new THREE.Fog(0xcf9a82, 140, 650);
  const background = new THREE.Color(0xffc58e);
  scene.fog = fog;
  scene.background = background;

  const skyGeometry = disposables.add(new THREE.SphereGeometry(650, 32, 16));
  const skyMaterial = disposables.add(
    new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color(0x153f55) },
        midColor: { value: new THREE.Color(0xe98562) },
        horizonColor: { value: new THREE.Color(0xffc58e) },
        sunColor: { value: new THREE.Color(PALETTE.sun) },
        sunDirection: { value: SUN_DIRECTION.clone() },
      },
      vertexShader: skyVertexShader,
      fragmentShader: skyFragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    }),
  );
  const sky = new THREE.Mesh(skyGeometry, skyMaterial);
  sky.name = 'golden-hour-sky-dome';
  sky.frustumCulled = false;
  sky.renderOrder = -20;
  group.add(sky);

  const sunGeometry = disposables.add(new THREE.CircleGeometry(17, 40));
  const sunMaterial = disposables.add(
    createGlowMaterial(PALETTE.sun, { side: THREE.DoubleSide }),
  );
  sunMaterial.fog = false;
  sunMaterial.depthWrite = false;
  const sunDisc = new THREE.Mesh(sunGeometry, sunMaterial);
  sunDisc.name = 'golden-hour-sun-disc';
  sunDisc.position.copy(SUN_DIRECTION).multiplyScalar(480);
  sunDisc.lookAt(0, 0, 0);
  sunDisc.renderOrder = -19;
  group.add(sunDisc);

  const cloudGeometry = disposables.add(new THREE.SphereGeometry(1, 8, 6));
  const cloudMaterial = disposables.add(
    createGlowMaterial(0xffd0a0, { transparent: true, opacity: 0.24 }),
  );
  cloudMaterial.fog = false;
  cloudMaterial.depthWrite = false;
  const cloudCount = 36;
  const clouds = new THREE.InstancedMesh(cloudGeometry, cloudMaterial, cloudCount);
  clouds.name = 'stylized-cloud-bands';
  clouds.frustumCulled = false;
  clouds.renderOrder = -10;
  const cloudMatrix = new THREE.Matrix4();
  const cloudPosition = new THREE.Vector3();
  const cloudScale = new THREE.Vector3();
  const cloudQuaternion = new THREE.Quaternion();
  const cloudColor = new THREE.Color();
  for (let index = 0; index < cloudCount; index += 1) {
    const band = index % 3;
    const angle = (index / cloudCount) * Math.PI * 2 + band * 0.37;
    const radius = 210 + band * 55 + (index % 4) * 9;
    cloudPosition.set(
      Math.cos(angle) * radius,
      78 + band * 17 + (index % 3) * 4,
      Math.sin(angle) * radius,
    );
    cloudScale.set(10 + (index % 4) * 3, 1.6 + (index % 2) * 0.8, 4 + (index % 3) * 2);
    cloudMatrix.compose(cloudPosition, cloudQuaternion, cloudScale);
    clouds.setMatrixAt(index, cloudMatrix);
    clouds.setColorAt(index, cloudColor.setHex(index % 3 === 0 ? PALETTE.amber : 0xffd0a0));
  }
  clouds.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  if (clouds.instanceColor) clouds.instanceColor.needsUpdate = true;
  group.add(clouds);

  const sunLight = new THREE.DirectionalLight(PALETTE.sun, 2.0);
  sunLight.name = 'warm-golden-hour-sun';
  sunLight.position.copy(SUN_DIRECTION).multiplyScalar(220);
  sunLight.target.position.set(0, 0, 0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -175;
  sunLight.shadow.camera.right = 175;
  sunLight.shadow.camera.top = 175;
  sunLight.shadow.camera.bottom = -175;
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 600;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.025;
  sunLight.shadow.camera.updateProjectionMatrix();
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemisphere = new THREE.HemisphereLight(0x6f9faf, 0xc58a4a, 1.65);
  hemisphere.name = 'cool-teal-hemisphere-fill';
  scene.add(hemisphere);
  const ambient = new THREE.AmbientLight(0xffc89a, 0.48);
  ambient.name = 'golden-hour-ambient';
  scene.add(ambient);

  // A shadowless, low-intensity bounce keeps south/east walls and interiors
  // colorful without flattening the warm-sun/cool-teal-shadow contrast.
  const bounce = new THREE.DirectionalLight(0xffb27a, 0.32);
  bounce.name = 'warm-south-east-bounce';
  bounce.position.set(90, 55, 140);
  bounce.target.position.set(0, 0, 0);
  scene.add(bounce);
  scene.add(bounce.target);

  return {
    update: (_dt, elapsed) => {
      clouds.position.x = Math.sin(elapsed * 0.025) * 24;
      clouds.position.z = Math.cos(elapsed * 0.018) * 10;
    },
    dispose: () => {
      scene.remove(sunLight);
      scene.remove(sunLight.target);
      scene.remove(bounce);
      scene.remove(bounce.target);
      scene.remove(hemisphere);
      scene.remove(ambient);
      if (scene.fog === fog) scene.fog = previousFog;
      if (scene.background === background) scene.background = previousBackground;
    },
  };
}
