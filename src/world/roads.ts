import * as THREE from 'three';
import { createTerrainMeshSampler } from './terrain';
import { roadStripU } from './proceduralTextures';

/**
 * v1.2 terrain-conforming road ribbon network.
 *
 * Roads are polylines resampled every ~6 m and extruded into ribbons subdivided across their
 * width (<= ~4 m per cross segment) so they follow both longitudinal grades and cross slopes.
 * Each vertex sits +0.25 m above max(analytic heightfield, exact triangulated terrain mesh surface)
 * and the material uses polygonOffset (-2, -2) -> zero Z-fighting and no burial between terrain
 * grid vertices. All roads, sidewalks and plazas of a biome merge into ONE draw call, textured
 * by a 4-strip road atlas (u = across width inside the strip, v = distance along road / tile).
 */

export interface RoadPoint {
  readonly x: number;
  readonly z: number;
}

export interface RoadSpec {
  readonly points: readonly RoadPoint[];
  /** Full ribbon width (m). */
  readonly width: number;
  /** Road atlas strip index (0..3, see ROAD_STRIP_*). */
  readonly strip: number;
  /** Texture tile length along the road (m). Default = width * 2.2. */
  readonly tileLengthM?: number;
  /** Per-road vertex tint (multiplies texture). Default white. */
  readonly tintHex?: number;
  /** Extra height offset above terrain (m). Default 0.25. */
  readonly heightOffset?: number;
}

export interface PlazaSpec {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly strip: number;
  readonly tintHex?: number;
  /** Texture tile size (m). Default 14. */
  readonly tileM?: number;
}

export interface RoadNetworkOptions {
  readonly name: string;
  readonly map: THREE.Texture | null;
  readonly bumpMap: THREE.Texture | null;
  readonly bumpScale?: number;
  readonly roughness?: number;
  /** Fallback color when textures are unavailable (headless Node). */
  readonly fallbackHex?: number;
  /** Skip ribbon vertices where this returns true (e.g. over river water / bridge decks). */
  readonly skip?: (x: number, z: number) => boolean;
  /** Spacing for longitudinal resampling (m). Default 6. */
  readonly stepM?: number;
}

export const ROAD_HEIGHT_OFFSET_M = 0.25;

/** Resamples a polyline at a uniform step, returning points + cumulative distances. */
export function resamplePolyline(points: readonly RoadPoint[], step: number): { pts: RoadPoint[]; dist: number[] } {
  const pts: RoadPoint[] = [];
  const dist: number[] = [];
  if (points.length < 2) return { pts, dist };
  let acc = 0;
  pts.push(points[0]!);
  dist.push(0);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (segLen < 1e-6) continue;
    const n = Math.max(1, Math.ceil(segLen / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      pts.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      dist.push(acc + segLen * t);
    }
    acc += segLen;
  }
  return { pts, dist };
}

/** Smooth Catmull-Rom style winding path through control points (for dirt roads & lanes). */
export function smoothPath(ctrl: readonly RoadPoint[], samplesPerSpan = 6): RoadPoint[] {
  if (ctrl.length < 3) return ctrl.slice();
  const out: RoadPoint[] = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)]!;
    const p1 = ctrl[i]!;
    const p2 = ctrl[i + 1]!;
    const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)]!;
    for (let s = 0; s < samplesPerSpan; s++) {
      const t = s / samplesPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), z: f(p0.z, p1.z, p2.z, p3.z) });
    }
  }
  out.push(ctrl[ctrl.length - 1]!);
  return out;
}

interface Buffers {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
}

const _c = new THREE.Color();

/**
 * Builds one merged, terrain-conforming road network mesh (1 draw call).
 */
export function buildRoadNetworkMesh(
  roads: readonly RoadSpec[],
  plazas: readonly PlazaSpec[],
  getHeight: (x: number, z: number) => number,
  options: RoadNetworkOptions,
): THREE.Mesh {
  const meshHeight = createTerrainMeshSampler(getHeight);
  const surfaceY = (x: number, z: number, off: number): number => Math.max(getHeight(x, z), meshHeight(x, z)) + off;
  const step = options.stepM ?? 6;
  const buf: Buffers = { positions: [], normals: [], uvs: [], colors: [], indices: [] };

  for (const road of roads) {
    const { pts, dist } = resamplePolyline(road.points, step);
    if (pts.length < 2) continue;
    const halfW = road.width * 0.5;
    const cross = Math.max(1, Math.ceil(road.width / 6));
    const tile = road.tileLengthM ?? road.width * 2.2;
    const off = road.heightOffset ?? ROAD_HEIGHT_OFFSET_M;
    const { u0, u1 } = roadStripU(road.strip);
    _c.setHex(road.tintHex ?? 0xffffff);

    // Track contiguous runs so skipped vertices (water / bridges) break the ribbon cleanly
    let prevRowBase = -1;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      let tx = b.x - a.x;
      let tz = b.z - a.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      // Left-hand normal in XZ
      const nx = -tz;
      const nz = tx;

      if (options.skip && options.skip(p.x, p.z)) {
        prevRowBase = -1;
        continue;
      }

      const rowBase = buf.positions.length / 3;
      for (let k = 0; k <= cross; k++) {
        const s = k / cross;
        const lat = -halfW + s * road.width;
        const vx = p.x + nx * lat;
        const vz = p.z + nz * lat;
        buf.positions.push(vx, surfaceY(vx, vz, off), vz);
        buf.normals.push(0, 1, 0);
        buf.uvs.push(u0 + (u1 - u0) * s, dist[i]! / tile);
        buf.colors.push(_c.r, _c.g, _c.b);
      }
      if (prevRowBase >= 0) {
        for (let k = 0; k < cross; k++) {
          const a0 = prevRowBase + k;
          const a1 = prevRowBase + k + 1;
          const b0 = rowBase + k;
          const b1 = rowBase + k + 1;
          pushQuadUp(buf, a0, a1, b0, b1);
        }
      }
      prevRowBase = rowBase;
    }
  }

  // Plazas: conforming polar grids (rings x spokes) with planar world-space UVs
  for (const plaza of plazas) {
    const rings = Math.max(2, Math.ceil(plaza.radius / 6));
    const spokes = Math.max(12, Math.ceil((plaza.radius * Math.PI * 2) / 7));
    const tileM = plaza.tileM ?? 14;
    const { u0, u1 } = roadStripU(plaza.strip);
    _c.setHex(plaza.tintHex ?? 0xffffff);
    const centerIdx = buf.positions.length / 3;
    const pushV = (x: number, z: number): void => {
      buf.positions.push(x, surfaceY(x, z, ROAD_HEIGHT_OFFSET_M + 0.04), z);
      buf.normals.push(0, 1, 0);
      // u clamps into the strip via fractional world x (mirrored to stay seamless)
      const fx = Math.abs(((x / tileM) % 2) + 2) % 2;
      const mirrored = fx > 1 ? 2 - fx : fx;
      buf.uvs.push(u0 + (u1 - u0) * mirrored, z / tileM);
      buf.colors.push(_c.r, _c.g, _c.b);
    };
    pushV(plaza.x, plaza.z);
    for (let r = 1; r <= rings; r++) {
      const rad = (r / rings) * plaza.radius;
      for (let s = 0; s < spokes; s++) {
        const ang = (s / spokes) * Math.PI * 2;
        pushV(plaza.x + Math.cos(ang) * rad, plaza.z + Math.sin(ang) * rad);
      }
    }
    const ringStart = (r: number): number => centerIdx + 1 + (r - 1) * spokes;
    for (let s = 0; s < spokes; s++) {
      const s1 = (s + 1) % spokes;
      pushTriUp(buf, centerIdx, ringStart(1) + s, ringStart(1) + s1);
    }
    for (let r = 1; r < rings; r++) {
      for (let s = 0; s < spokes; s++) {
        const s1 = (s + 1) % spokes;
        pushTriUp(buf, ringStart(r) + s, ringStart(r + 1) + s, ringStart(r + 1) + s1);
        pushTriUp(buf, ringStart(r) + s, ringStart(r + 1) + s1, ringStart(r) + s1);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(buf.positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(buf.normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(buf.colors, 3));
  geom.setIndex(buf.indices);
  geom.computeVertexNormals();
  geom.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    color: options.map ? 0xffffff : options.fallbackHex ?? 0x8a8278,
    map: options.map,
    bumpMap: options.bumpMap,
    bumpScale: options.bumpScale ?? 0.6,
    roughness: options.roughness ?? 0.9,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = options.name;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}

/** Pushes a quad with an upward-facing winding regardless of road direction. */
function pushQuadUp(buf: Buffers, a0: number, a1: number, b0: number, b1: number): void {
  pushTriUp(buf, a0, b0, a1);
  pushTriUp(buf, a1, b0, b1);
}

function pushTriUp(buf: Buffers, i0: number, i1: number, i2: number): void {
  const p = buf.positions;
  const ax = p[i1 * 3]! - p[i0 * 3]!;
  const az = p[i1 * 3 + 2]! - p[i0 * 3 + 2]!;
  const bx = p[i2 * 3]! - p[i0 * 3]!;
  const bz = p[i2 * 3 + 2]! - p[i0 * 3 + 2]!;
  // Y component of (b - a0) x (c - a0) must be positive for an upward normal (CCW seen from above)
  const ny = az * bx - ax * bz;
  if (ny >= 0) buf.indices.push(i0, i1, i2);
  else buf.indices.push(i0, i2, i1);
}

/** Total ribbon length (m) of a road set, for diagnostics/tests. */
export function totalRoadLength(roads: readonly RoadSpec[]): number {
  let sum = 0;
  for (const r of roads) {
    for (let i = 1; i < r.points.length; i++) {
      sum += Math.hypot(r.points[i]!.x - r.points[i - 1]!.x, r.points[i]!.z - r.points[i - 1]!.z);
    }
  }
  return sum;
}
