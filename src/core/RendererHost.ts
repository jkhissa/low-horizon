import * as THREE from 'three';
import type { AtmosphereConfig, PowerMode, PowerProfile, Vec3 } from '../contracts';

export interface RenderMetrics {
  drawCalls: number;
  triangles: number;
}

export interface RendererBackend {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly webglPowerPreference: string;
  getDpr(): number;
  applyPowerProfile(profile: PowerProfile): void;
  applyAtmosphere(atmosphere: AtmosphereConfig): void;
  updateShadowAnchor(
    pos: Readonly<Vec3>,
    fwd: Readonly<Vec3>,
    sunDir: Readonly<Vec3>,
  ): void;
  setHangarMode(active: boolean): void;
  /**
   * Optional: upgrade sampler anisotropy on every texture under `root` to the
   * GPU / power-mode limit (crisp 1024² ground textures at grazing angles).
   */
  refineTextures?(root: THREE.Object3D): void;
  resize(): void;
  render(): Readonly<RenderMetrics>;
  dispose(): void;
}

/** v1.2 view distance: far plane 9500 m, near 1.0 m (set by CameraController per view). */
export const CAMERA_FAR = 9500;
export const CAMERA_NEAR = 1.0;
/** Fog must fully saturate just before the far plane so nothing pops at the clip edge. */
const FOG_FAR_MAX = CAMERA_FAR * 0.985;

const FLIGHT_SHADOW_EXTENT = 370;
const FLIGHT_SHADOW_NEAR = 40;
const FLIGHT_SHADOW_FAR = 1500;
const FLIGHT_SHADOW_FORWARD_LEAD = 190;
const FLIGHT_SHADOW_SUN_DIST = 600;
const FLIGHT_SHADOW_BIAS = -0.0004;
const FLIGHT_SHADOW_NORMAL_BIAS = 0.09;

const TONE_MAPPING_EXPOSURE = 1.0;

/** Texture slots on MeshStandard/Phong/Lambert materials that benefit from anisotropic filtering. */
const ANISO_TEXTURE_SLOTS = [
  'map',
  'bumpMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
] as const;

const HANGAR_SHADOW_EXTENT = 14;
const HANGAR_SHADOW_NEAR = 2;
const HANGAR_SHADOW_FAR = 65;

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const FALLBACK_UP = new THREE.Vector3(1, 0, 0);

export class RendererHost implements RendererBackend {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly webglPowerPreference: string;

  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly hangarGroup: THREE.Group;
  private readonly bgColor = new THREE.Color(0x161c26);
  private readonly flightFog = new THREE.Fog(0xd8c8b8, 1200, 3900);
  private readonly hangarFog = new THREE.Fog(0x161c26, 26, 72);
  private readonly metrics: RenderMetrics = { drawCalls: 0, triangles: 0 };

  // Zero-GC scratch vectors for texel-snapped follow-sun shadow camera
  private readonly scratchSunDir = new THREE.Vector3(0.4, 0.5, 0.7).normalize();
  private readonly scratchLightX = new THREE.Vector3();
  private readonly scratchLightY = new THREE.Vector3();
  private readonly scratchCenter = new THREE.Vector3();
  private readonly scratchSnappedTarget = new THREE.Vector3();

  private maxDpr = 1.5;
  private currentDpr = 1;
  private shadowsEnabled = false;
  private shadowMapSize = 2048;
  private powerMode: PowerMode = 'quality';
  private inHangarMode = true;
  private readonly refinedRoots = new Set<THREE.Object3D>();
  private readonly hangarGeometries: THREE.BufferGeometry[] = [];
  private readonly hangarMaterials: THREE.Material[] = [];

  constructor(canvas: HTMLCanvasElement, initialMode: PowerMode = 'quality') {
    this.canvas = canvas;
    const requestedPowerPref: WebGLPowerPreference =
      initialMode === 'eco' ? 'low-power' : 'high-performance';

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: requestedPowerPref,
      alpha: false,
      stencil: false,
      depth: true,
    });
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = TONE_MAPPING_EXPOSURE;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    const attrs = this.renderer.getContext().getContextAttributes();
    const reportedPref =
      attrs && 'powerPreference' in attrs
        ? (attrs as WebGLContextAttributes & { powerPreference?: string }).powerPreference
        : undefined;
    this.webglPowerPreference = reportedPref || requestedPowerPref;

    this.scene = new THREE.Scene();
    this.scene.background = this.bgColor;

    const width = canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
    const height = canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720);
    this.camera = new THREE.PerspectiveCamera(
      58,
      Math.max(1, width) / Math.max(1, height),
      CAMERA_NEAR,
      CAMERA_FAR,
    );
    this.powerMode = initialMode;

    this.sunLight = new THREE.DirectionalLight(0xffe4c4, 1.6);
    this.sunLight.position.set(18, 24, 16);
    this.sunLight.castShadow = false;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.bias = FLIGHT_SHADOW_BIAS;
    this.sunLight.shadow.normalBias = FLIGHT_SHADOW_NORMAL_BIAS;
    this.configureShadowFrustum(FLIGHT_SHADOW_EXTENT, FLIGHT_SHADOW_NEAR, FLIGHT_SHADOW_FAR);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x8ab4dc, 0x2b313d, 0.9);
    this.scene.add(this.hemiLight);

    this.hangarGroup = this.buildHangarStage();
    this.scene.add(this.hangarGroup);
    this.setHangarMode(true);
    this.resize();
  }

  private buildHangarStage(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'HangarStage';

    const baseGeo = new THREE.CylinderGeometry(8.6, 9.4, 0.55, 48);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x242c38,
      roughness: 0.78,
      metalness: 0.18,
    });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.set(0, -1.7, 0);
    baseMesh.receiveShadow = true;
    group.add(baseMesh);

    const ringGeo = new THREE.RingGeometry(8.15, 8.55, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xd9a45b });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.set(0, -1.41, 0);
    group.add(ringMesh);

    this.hangarGeometries.push(baseGeo, ringGeo);
    this.hangarMaterials.push(baseMat, ringMat);
    return group;
  }

  private configureShadowFrustum(extent: number, near: number, far: number): void {
    const shadowCam = this.sunLight.shadow.camera;
    if (
      shadowCam.left !== -extent ||
      shadowCam.right !== extent ||
      shadowCam.top !== extent ||
      shadowCam.bottom !== -extent ||
      shadowCam.near !== near ||
      shadowCam.far !== far
    ) {
      shadowCam.left = -extent;
      shadowCam.right = extent;
      shadowCam.top = extent;
      shadowCam.bottom = -extent;
      shadowCam.near = near;
      shadowCam.far = far;
      shadowCam.updateProjectionMatrix();
    }
  }

  public getDpr(): number {
    return this.currentDpr;
  }

  public applyPowerProfile(profile: PowerProfile): void {
    this.maxDpr = profile.maxDpr;
    this.shadowsEnabled = profile.shadowsEnabled;
    if (this.powerMode !== profile.mode) {
      this.powerMode = profile.mode;
      for (const root of this.refinedRoots) {
        this.applyAnisotropy(root);
      }
    }

    if (profile.shadowsEnabled && profile.shadowMapSize > 0) {
      if (this.shadowMapSize !== profile.shadowMapSize) {
        this.shadowMapSize = profile.shadowMapSize;
        this.sunLight.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
        if (this.sunLight.shadow.map) {
          this.sunLight.shadow.map.dispose();
          this.sunLight.shadow.map = null;
        }
      }
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.sunLight.castShadow = true;
      this.renderer.shadowMap.needsUpdate = true;
    } else {
      this.renderer.shadowMap.enabled = false;
      this.sunLight.castShadow = false;
    }

    if (this.inHangarMode) {
      this.configureShadowFrustum(HANGAR_SHADOW_EXTENT, HANGAR_SHADOW_NEAR, HANGAR_SHADOW_FAR);
    } else {
      this.configureShadowFrustum(FLIGHT_SHADOW_EXTENT, FLIGHT_SHADOW_NEAR, FLIGHT_SHADOW_FAR);
    }

    this.resize();
  }

  public applyAtmosphere(atmosphere: AtmosphereConfig): void {
    this.bgColor.setHex(atmosphere.skyHorizonHex);
    this.scene.background = this.bgColor;

    this.flightFog.color.setHex(atmosphere.fogColorHex);
    // Honour the biome's extended fog; only guard against fogFar exceeding the far plane.
    const fogFar = Math.min(Math.max(1, atmosphere.fogFar), FOG_FAR_MAX);
    this.flightFog.near = Math.min(Math.max(0, atmosphere.fogNear), fogFar * 0.95);
    this.flightFog.far = fogFar;
    this.scene.fog = this.flightFog;

    this.scratchSunDir
      .set(atmosphere.sunDirection.x, atmosphere.sunDirection.y, atmosphere.sunDirection.z);
    if (this.scratchSunDir.lengthSq() > 1e-8) {
      this.scratchSunDir.normalize();
    } else {
      this.scratchSunDir.set(0.4, 0.5, 0.7).normalize();
    }

    this.sunLight.target.position.set(0, 0, 0);
    this.sunLight.position.copy(this.scratchSunDir).multiplyScalar(FLIGHT_SHADOW_SUN_DIST);
    this.sunLight.target.updateMatrixWorld();

    this.sunLight.color.setHex(atmosphere.sunColorHex);
    this.sunLight.intensity = atmosphere.sunIntensity;

    this.hemiLight.color.setHex(atmosphere.hemiSkyHex);
    this.hemiLight.groundColor.setHex(atmosphere.hemiGroundHex);
    this.hemiLight.intensity = atmosphere.hemiIntensity;
  }

  /**
   * Centers the directional shadow frustum ahead of the aircraft and snaps the
   * target to the light-space texel grid (740 / 2048 = 0.361 m) to eliminate shimmer.
   * Zero per-frame heap allocations.
   */
  public updateShadowAnchor(
    pos: Readonly<Vec3>,
    fwd: Readonly<Vec3>,
    sunDir: Readonly<Vec3>,
  ): void {
    if (!this.shadowsEnabled || this.inHangarMode) return;

    this.scratchSunDir.set(sunDir.x, sunDir.y, sunDir.z);
    if (this.scratchSunDir.lengthSq() < 1e-8) {
      this.scratchSunDir.set(0.4, 0.5, 0.7);
    }
    this.scratchSunDir.normalize();

    this.scratchCenter.set(
      pos.x + fwd.x * FLIGHT_SHADOW_FORWARD_LEAD,
      pos.y + fwd.y * FLIGHT_SHADOW_FORWARD_LEAD,
      pos.z + fwd.z * FLIGHT_SHADOW_FORWARD_LEAD,
    );

    const upRef = Math.abs(this.scratchSunDir.y) > 0.98 ? FALLBACK_UP : WORLD_UP;
    this.scratchLightX.crossVectors(upRef, this.scratchSunDir).normalize();
    this.scratchLightY.crossVectors(this.scratchSunDir, this.scratchLightX);

    const texelWorldSize = (FLIGHT_SHADOW_EXTENT * 2) / Math.max(1, this.shadowMapSize);
    const snappedX =
      Math.round(this.scratchCenter.dot(this.scratchLightX) / texelWorldSize) * texelWorldSize;
    const snappedY =
      Math.round(this.scratchCenter.dot(this.scratchLightY) / texelWorldSize) * texelWorldSize;
    const depthZ = this.scratchCenter.dot(this.scratchSunDir);

    this.scratchSnappedTarget
      .set(0, 0, 0)
      .addScaledVector(this.scratchLightX, snappedX)
      .addScaledVector(this.scratchLightY, snappedY)
      .addScaledVector(this.scratchSunDir, depthZ);

    this.sunLight.target.position.copy(this.scratchSnappedTarget);
    this.sunLight.position
      .copy(this.scratchSnappedTarget)
      .addScaledVector(this.scratchSunDir, FLIGHT_SHADOW_SUN_DIST);
    this.sunLight.target.updateMatrixWorld();
  }

  public setHangarMode(active: boolean): void {
    this.inHangarMode = active;
    this.hangarGroup.visible = active;
    if (active) {
      this.bgColor.setHex(0x161c26);
      this.scene.background = this.bgColor;
      this.scene.fog = this.hangarFog;
      this.configureShadowFrustum(HANGAR_SHADOW_EXTENT, HANGAR_SHADOW_NEAR, HANGAR_SHADOW_FAR);
      this.sunLight.target.position.set(0, 0, 0);
      this.sunLight.position.set(18, 24, 16);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.color.setHex(0xffe4c4);
      this.sunLight.intensity = 1.65;
      this.hemiLight.color.setHex(0x8cb8e0);
      this.hemiLight.groundColor.setHex(0x28303c);
      this.hemiLight.intensity = 0.95;
    } else {
      this.configureShadowFrustum(FLIGHT_SHADOW_EXTENT, FLIGHT_SHADOW_NEAR, FLIGHT_SHADOW_FAR);
    }
  }

  /** GPU-reported max sampler anisotropy (1 when unsupported). */
  public getMaxAnisotropy(): number {
    return Math.max(1, this.renderer.capabilities.getMaxAnisotropy());
  }

  private targetAnisotropy(): number {
    const cap = this.powerMode === 'quality' ? 16 : this.powerMode === 'balanced' ? 8 : 4;
    return Math.min(cap, this.getMaxAnisotropy());
  }

  public refineTextures(root: THREE.Object3D): void {
    // Drop roots that were removed from the scene so they can be GC'd.
    for (const r of this.refinedRoots) {
      if (!r.parent) this.refinedRoots.delete(r);
    }
    this.refinedRoots.add(root);
    this.applyAnisotropy(root);
  }

  private applyAnisotropy(root: THREE.Object3D): void {
    const aniso = this.targetAnisotropy();
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        const slots = mat as unknown as Record<string, THREE.Texture | null | undefined>;
        for (const slot of ANISO_TEXTURE_SLOTS) {
          const tex = slots[slot];
          if (tex && tex.isTexture && tex.anisotropy !== aniso) {
            tex.anisotropy = aniso;
            tex.needsUpdate = true;
          }
        }
      }
    });
  }

  public resize(): void {
    const rawDpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    this.currentDpr = Math.min(rawDpr, this.maxDpr);
    this.renderer.setPixelRatio(this.currentDpr);

    const width = Math.max(
      1,
      this.canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280),
    );
    const height = Math.max(
      1,
      this.canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720),
    );
    this.renderer.setSize(width, height, false);

    const aspect = width / height;
    if (Math.abs(this.camera.aspect - aspect) > 1e-4) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  public render(): Readonly<RenderMetrics> {
    this.renderer.render(this.scene, this.camera);
    this.metrics.drawCalls = this.renderer.info.render.calls;
    this.metrics.triangles = this.renderer.info.render.triangles;
    return this.metrics;
  }

  public dispose(): void {
    for (const geo of this.hangarGeometries) {
      geo.dispose();
    }
    for (const mat of this.hangarMaterials) {
      mat.dispose();
    }
    this.hangarGeometries.length = 0;
    this.hangarMaterials.length = 0;
    this.refinedRoots.clear();
    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    this.renderer.dispose();
  }
}
