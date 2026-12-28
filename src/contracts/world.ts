import type * as THREE from 'three';
import type { BiomeId, SurfaceType, Vec3 } from './types';
import type { FlightState } from './aircraft';
import type { WorldEntity } from './entities';

export interface SpawnPoint { position: Vec3; yaw: number; }

export interface BeaconDef {
  position: Vec3;
  radius: number; // horizontal capture radius (m)
  minY: number;
  maxY: number;
  label: string;
}

export interface AtmosphereConfig {
  skyZenithHex: number;
  skyHorizonHex: number;
  sunGlowHex: number;
  fogColorHex: number;
  fogNear: number;
  fogFar: number;
  sunDirection: Vec3;
  sunColorHex: number;
  sunIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
}

export interface CollisionResult {
  hit: boolean;
  surface: SurfaceType;
  penetrationM: number;
}

export interface ZoneInfo {
  zoneIndex: 0 | 1 | 2;
  zoneName: string;
  progress: number;        // normalized corridor progress [0, 1]
  terrainColorHex: number; // representative terrain vertex tint at (x, z)
}

export interface WorldQuery {
  getTerrainHeight(x: number, z: number): number;
  /** Water/ice datum (0 where present, -Infinity in dry inland zones). */
  getWaterLevel(x: number, z: number): number;
  /** Math.max(getTerrainHeight(x, z), getWaterLevel(x, z)) */
  getSurfaceHeight(x: number, z: number): number;
  getSurfaceType(x: number, z: number): SurfaceType;
  queryCollision(pos: Readonly<Vec3>, radius: number): CollisionResult;
  getDistanceToBeacon(pos: Readonly<Vec3>): number;
  isInsideBeacon(pos: Readonly<Vec3>): boolean;
  /** Compass bearing [0, 360) deg from pos to beacon (0 = -Z North, 90 = +X East). */
  getBearingToBeaconDeg(pos: Readonly<Vec3>): number;
  getZoneInfo(x: number, z: number): ZoneInfo;
}

export interface BiomeMeta {
  readonly id: BiomeId;
  readonly title: string;
  readonly subtitle: string;
  readonly lightingMood: string;
  readonly corridorLengthM: number;
  readonly paletteHex: readonly [string, string, string, string];
  readonly terrainProfile: string;
  readonly seed: number;
}

export interface BiomeWorld {
  readonly meta: BiomeMeta;
  readonly root: THREE.Group;
  readonly spawn: SpawnPoint;
  readonly beacon: BeaconDef;
  readonly atmosphere: AtmosphereConfig;
  readonly corridorHalfWidth: number;
  readonly query: WorldQuery;
  /** Scales decorative InstancedMesh counts (1.0 Balanced, 0.6 Eco). Never alters colliders. */
  setDensityScale(scale: number): void;
  update(dt: number, flightState: Readonly<FlightState>, fog: THREE.Fog | null): void;
  createAmbientEntities(): WorldEntity[];
  dispose(): void;
}

export interface WorldFactory {
  readonly list: readonly BiomeMeta[];
  getMeta(id: BiomeId): BiomeMeta;
  createWorld(id: BiomeId): BiomeWorld;
}
