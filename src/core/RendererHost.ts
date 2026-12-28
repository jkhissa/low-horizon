import * as THREE from 'three';
import type { AtmosphereConfig, PowerProfile } from '../contracts';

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
  setHangarMode(active: boolean): void;
  resize(): void;
  render(): Readonly<RenderMetrics>;
  dispose(): void;
}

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

  private maxDpr = 1.25;
  private currentDpr = 1;
  private readonly hangarGeometries: THREE.BufferGeometry[] = [];
  private readonly hangarMaterials: THREE.Material[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const requestedPowerPref: WebGLPowerPreference = 'low-power';

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: requestedPowerPref,
      alpha: false,
      stencil: false,
      depth: true,
    });
    this.renderer.shadowMap.enabled = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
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
    this.camera = new THREE.PerspectiveCamera(58, Math.max(1, width) / Math.max(1, height), 0.25, 13000);

    this.sunLight = new THREE.DirectionalLight(0xffe4c4, 1.6);
    this.sunLight.position.set(180, 220, 160);
    this.scene.add(this.sunLight);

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
    const baseMat = new THREE.MeshLambertMaterial({ color: 0x242c38 });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.set(0, -1.7, 0);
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

  public getDpr(): number {
    return this.currentDpr;
  }

  public applyPowerProfile(profile: PowerProfile): void {
    this.maxDpr = profile.maxDpr;
    this.resize();
  }

  public applyAtmosphere(atmosphere: AtmosphereConfig): void {
    this.bgColor.setHex(atmosphere.skyHorizonHex);
    this.scene.background = this.bgColor;

    this.flightFog.color.setHex(atmosphere.fogColorHex);
    this.flightFog.near = atmosphere.fogNear;
    this.flightFog.far = atmosphere.fogFar;
    this.scene.fog = this.flightFog;

    this.sunLight.position.set(
      atmosphere.sunDirection.x * 1000,
      atmosphere.sunDirection.y * 1000,
      atmosphere.sunDirection.z * 1000,
    );
    this.sunLight.color.setHex(atmosphere.sunColorHex);
    this.sunLight.intensity = atmosphere.sunIntensity;

    this.hemiLight.color.setHex(atmosphere.hemiSkyHex);
    this.hemiLight.groundColor.setHex(atmosphere.hemiGroundHex);
    this.hemiLight.intensity = atmosphere.hemiIntensity;
  }

  public setHangarMode(active: boolean): void {
    this.hangarGroup.visible = active;
    if (active) {
      this.bgColor.setHex(0x161c26);
      this.scene.background = this.bgColor;
      this.scene.fog = this.hangarFog;
      this.sunLight.position.set(180, 220, 160);
      this.sunLight.color.setHex(0xffe4c4);
      this.sunLight.intensity = 1.65;
      this.hemiLight.color.setHex(0x8cb8e0);
      this.hemiLight.groundColor.setHex(0x28303c);
      this.hemiLight.intensity = 0.95;
    }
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
    this.renderer.dispose();
  }
}
