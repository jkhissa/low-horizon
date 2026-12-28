import * as THREE from 'three';
import type { BeaconDef, CollisionResult, SurfaceType, Vec3, WorldQuery, ZoneInfo } from '../contracts';
import { clamp, fbm2D01, smoothstep } from './prng';

export const TERRAIN_Z_MAX = 800;
export const TERRAIN_Z_MIN = -9400;
export const TERRAIN_HALF_X = 2200;
export const CORRIDOR_HALF_WIDTH = 1450;
export const TERRAIN_CHUNK_COUNT = 8;
export const TERRAIN_SEGS_X = 144;
export const TERRAIN_SEGS_Z = 48;
export const TERRAIN_UV_TILE_M = 120;

export interface ObstacleCylinder {
  readonly x: number;
  readonly z: number;
  readonly minY: number;
  readonly maxY: number;
  readonly radius: number;
  readonly surface?: SurfaceType;
}

export interface ObstacleBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly surface?: SurfaceType;
}

export interface TerrainColorSampler {
  (x: number, z: number, height: number, slope: number, out: THREE.Color): void;
}

export interface TerrainMaterialOptions {
  readonly map?: THREE.CanvasTexture | null;
  readonly bumpMap?: THREE.CanvasTexture | null;
  readonly bumpScale?: number;
  readonly roughness?: number;
  readonly metalness?: number;
}

/**
 * Non-uniform X coordinate mapping: ~14 m high resolution along the central flight corridor,
 * widening smoothly to ~62 m on distant mountain flanks.
 */
export function mapTerrainX(u: number): number {
  return TERRAIN_HALF_X * (0.45 * u + 0.55 * u * u * u);
}

/**
 * Shared smooth forest-patch noise mask returning [0, 1].
 * Forms lush continuous woodlands with natural clearings instead of uniform scatter.
 */
export function sampleForestDensity(x: number, z: number, seed: number): number {
  return smoothstep(0.35, 0.62, fbm2D01(x * 0.0014, z * 0.0014, seed, 3));
}

/**
 * Builds 8 frustum-culled Z-chunks (144x48 smooth-shaded per chunk) with shared edge
 * coordinates, analytical cross-seam normals (zero chunk seam shading artifacts),
 * world-tiled UVs (120 m tile), detail textures, and soft shadow receiving.
 */
export function buildChunkedTerrain(
  getHeight: (x: number, z: number) => number,
  sampleColor: TerrainColorSampler,
  namePrefix: string,
  matOptions: TerrainMaterialOptions = {},
): { group: THREE.Group; chunks: THREE.Mesh[]; material: THREE.MeshStandardMaterial } {
  const group = new THREE.Group();
  group.name = `${namePrefix}-terrain`;

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: matOptions.map ?? null,
    bumpMap: matOptions.bumpMap ?? null,
    bumpScale: matOptions.bumpScale ?? 0.65,
    roughness: matOptions.roughness ?? 0.92,
    metalness: matOptions.metalness ?? 0.02,
    flatShading: false,
  });

  const chunks: THREE.Mesh[] = [];
  const totalLen = TERRAIN_Z_MAX - TERRAIN_Z_MIN;
  const chunkLen = totalLen / TERRAIN_CHUNK_COUNT;

  const vertsX = TERRAIN_SEGS_X + 1;
  const vertsZ = TERRAIN_SEGS_Z + 1;

  // Precompute shared X positions along the row
  const xs = new Float32Array(vertsX);
  for (let ix = 0; ix < vertsX; ix++) {
    const u = (ix / TERRAIN_SEGS_X) * 2 - 1;
    xs[ix] = mapTerrainX(u);
  }

  // Precompute shared triangle indices (145 * 49 = 7,105 verts < 65,535 -> fits Uint16Array)
  const indexCount = TERRAIN_SEGS_X * TERRAIN_SEGS_Z * 6;
  const sharedIndices = new Uint16Array(indexCount);
  let ptr = 0;
  for (let iz = 0; iz < TERRAIN_SEGS_Z; iz++) {
    for (let ix = 0; ix < TERRAIN_SEGS_X; ix++) {
      const a = iz * vertsX + ix;
      const b = a + 1;
      const c = a + vertsX;
      const d = c + 1;
      // Front-facing (+Y normal) when z decreases with iz (z0 > z1)
      sharedIndices[ptr++] = a;
      sharedIndices[ptr++] = b;
      sharedIndices[ptr++] = d;
      sharedIndices[ptr++] = a;
      sharedIndices[ptr++] = d;
      sharedIndices[ptr++] = c;
    }
  }

  const scratchColor = new THREE.Color();
  const slopeStep = 8;

  for (let c = 0; c < TERRAIN_CHUNK_COUNT; c++) {
    const zStart = TERRAIN_Z_MAX - c * chunkLen;
    const zEnd = TERRAIN_Z_MAX - (c + 1) * chunkLen;

    const vertCount = vertsX * vertsZ;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    for (let iz = 0; iz < vertsZ; iz++) {
      const tz = iz / TERRAIN_SEGS_Z;
      const z = zStart + (zEnd - zStart) * tz;

      for (let ix = 0; ix < vertsX; ix++) {
        const x = xs[ix]!;
        const y = getHeight(x, z);

        // Central finite-difference gradient for analytical smooth normals across seams
        const dhdx = (getHeight(x + slopeStep, z) - getHeight(x - slopeStep, z)) / (2 * slopeStep);
        const dhdz = (getHeight(x, z + slopeStep) - getHeight(x, z - slopeStep)) / (2 * slopeStep);
        const slope = Math.hypot(dhdx, dhdz);

        const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
        const nx = -dhdx * invLen;
        const ny = invLen;
        const nz = -dhdz * invLen;

        sampleColor(x, z, y, slope, scratchColor);

        const vIdx = iz * vertsX + ix;
        const vi = vIdx * 3;
        positions[vi] = x;
        positions[vi + 1] = y;
        positions[vi + 2] = z;

        normals[vi] = nx;
        normals[vi + 1] = ny;
        normals[vi + 2] = nz;

        colors[vi] = scratchColor.r;
        colors[vi + 1] = scratchColor.g;
        colors[vi + 2] = scratchColor.b;

        const ui = vIdx * 2;
        uvs[ui] = x / TERRAIN_UV_TILE_M;
        uvs[ui + 1] = z / TERRAIN_UV_TILE_M;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(sharedIndices, 1));
    geom.computeBoundingBox();
    geom.computeBoundingSphere();

    const mesh = new THREE.Mesh(geom, material);
    mesh.name = `${namePrefix}-chunk-${c}`;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;

    chunks.push(mesh);
    group.add(mesh);
  }

  return { group, chunks, material };
}

export interface WorldQuerySpec {
  readonly beacon: BeaconDef;
  readonly getTerrainHeight: (x: number, z: number) => number;
  readonly getWaterLevel: (x: number, z: number) => number;
  readonly getSurfaceType: (x: number, z: number) => SurfaceType;
  readonly getZoneInfo: (x: number, z: number) => ZoneInfo;
  readonly cylinders: readonly ObstacleCylinder[];
  readonly boxes: readonly ObstacleBox[];
}

/**
 * Shared WorldQuery factory handling continuous heightfield queries, water/ice surface checks,
 * lightweight obstacle cylinder/box collision, beacon containment, and compass bearing.
 */
export function createWorldQuery(spec: WorldQuerySpec): WorldQuery {
  const { beacon, getTerrainHeight, getWaterLevel, getSurfaceType, getZoneInfo, cylinders, boxes } = spec;

  const getSurfaceHeight = (x: number, z: number): number => {
    return Math.max(getTerrainHeight(x, z), getWaterLevel(x, z));
  };

  const queryCollision = (pos: Readonly<Vec3>, radius: number): CollisionResult => {
    let hit = false;
    let surface: SurfaceType = 'ground';
    let maxPenetration = 0;

    // 1. Continuous terrain / water / ice surface check
    const surfaceY = getSurfaceHeight(pos.x, pos.z);
    const groundPen = surfaceY - (pos.y - radius);
    if (groundPen >= 0) {
      hit = true;
      surface = getSurfaceType(pos.x, pos.z);
      maxPenetration = groundPen;
    }

    // 2. Landmark cylinders (spires, towers, lighthouses, rocky islands)
    for (let i = 0; i < cylinders.length; i++) {
      const c = cylinders[i]!;
      const clampedY = clamp(pos.y, c.minY, c.maxY);
      const dy = pos.y - clampedY;
      if (Math.abs(dy) > radius) continue;

      const dx = pos.x - c.x;
      const dz = pos.z - c.z;
      const horizDist = Math.hypot(dx, dz);
      const excessHoriz = Math.max(0, horizDist - c.radius);
      const dist = Math.hypot(excessHoriz, dy);
      if (dist <= radius) {
        const pen = radius - dist;
        if (!hit || pen > maxPenetration) {
          hit = true;
          surface = c.surface ?? 'structure';
          maxPenetration = pen;
        }
      }
    }

    // 3. Landmark boxes (bridge decks/piers, citadel walls, fortress keeps)
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      const cx = clamp(pos.x, b.minX, b.maxX);
      const cy = clamp(pos.y, b.minY, b.maxY);
      const cz = clamp(pos.z, b.minZ, b.maxZ);
      const dx = pos.x - cx;
      const dy = pos.y - cy;
      const dz = pos.z - cz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq <= radius * radius) {
        const pen = radius - Math.sqrt(distSq);
        if (!hit || pen > maxPenetration) {
          hit = true;
          surface = b.surface ?? 'structure';
          maxPenetration = pen;
        }
      }
    }

    return { hit, surface, penetrationM: maxPenetration };
  };

  const getDistanceToBeacon = (pos: Readonly<Vec3>): number => {
    return Math.hypot(
      beacon.position.x - pos.x,
      beacon.position.y - pos.y,
      beacon.position.z - pos.z,
    );
  };

  const isInsideBeacon = (pos: Readonly<Vec3>): boolean => {
    const dx = pos.x - beacon.position.x;
    const dz = pos.z - beacon.position.z;
    return (
      dx * dx + dz * dz <= beacon.radius * beacon.radius &&
      pos.y >= beacon.minY &&
      pos.y <= beacon.maxY
    );
  };

  const getBearingToBeaconDeg = (pos: Readonly<Vec3>): number => {
    const dx = beacon.position.x - pos.x;
    const dz = beacon.position.z - pos.z;
    const deg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
    return deg >= 360 ? 0 : deg;
  };

  return {
    getTerrainHeight,
    getWaterLevel,
    getSurfaceHeight,
    getSurfaceType,
    queryCollision,
    getDistanceToBeacon,
    isInsideBeacon,
    getBearingToBeaconDeg,
    getZoneInfo,
  };
}
