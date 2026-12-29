import * as THREE from 'three';
import { SeededRNG } from './prng';
import { ColoredGeometryPart, composePartMatrix, mergeColoredGeometries } from './instancing';
import { VEG_BARK_UV, VEG_LEAF_UV, VEG_NEEDLE_UV } from './proceduralTextures';

/**
 * v1.2 organic multi-part procedural tree archetypes (unit scale ~3-4.9 tall, instanced at 3.6-8.8x).
 * Every tree = tapered bark trunk + visible branches + 5-7 offset irregular foliage clusters,
 * UV-mapped into the shared 1024px vegetation atlas (VEG_BARK_UV / VEG_LEAF_UV / VEG_NEEDLE_UV).
 * Foliage lobes use soft radial normals (`softNormals: true`) with ultra-lean polycounts (~58-82 tris/tree)
 * so 10,000-14,200 instanced trees look lush and painterly while staying silky-smooth at high FPS.
 */

export interface BroadleafTreeOptions {
  readonly seed: number;
  readonly barkHex: number;
  readonly foliageHex: readonly number[];
  /** Number of irregular offset outer foliage lobes around the central crown (default 5 -> 6 clusters total). */
  readonly lobes?: number;
  readonly trunkHeight?: number;
  readonly crownRadius?: number;
  /** Vertical crown stretch (1 = round oak, >1.6 = columnar poplar). */
  readonly crownStretch?: number;
  readonly branches?: number;
  /** Gnarled lean of the trunk (olive / old oak). */
  readonly gnarl?: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

/** Matrix for a unit-height cylinder (centered) placed from point a to point b. */
function limbMatrix(ax: number, ay: number, az: number, bx: number, by: number, bz: number): THREE.Matrix4 {
  const dir = new THREE.Vector3(bx - ax, by - ay, bz - az);
  const len = dir.length();
  dir.normalize();
  _q.setFromUnitVectors(UP, dir);
  _e.setFromQuaternion(_q);
  return composePartMatrix((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, _e.x, _e.y, _e.z, 1, len, 1);
}

function limb(
  parts: ColoredGeometryPart[],
  r0: number,
  r1: number,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  color: number,
  radial = 4,
): void {
  parts.push({
    geometry: new THREE.CylinderGeometry(r1, r0, 1, radial, 1, true),
    color,
    matrix: limbMatrix(a[0], a[1], a[2], b[0], b[1], b[2]),
    uvRect: VEG_BARK_UV,
  });
}

/** Broadleaf crown (~68-74 tris): oak / maple / poplar / olive with tapered trunk, branches & 6 soft-shaded lobes. */
export function buildBroadleafTreeGeometry(opts: BroadleafTreeOptions): THREE.BufferGeometry {
  const rng = new SeededRNG(opts.seed);
  const lobes = Math.min(opts.lobes ?? 5, 5);
  const trunkH = opts.trunkHeight ?? 1.45;
  const crownR = opts.crownRadius ?? 1.25;
  const stretch = opts.crownStretch ?? 1.0;
  const branchCount = Math.min(opts.branches ?? 3, 3);
  const gnarl = opts.gnarl ?? 0.06;
  const parts: ColoredGeometryPart[] = [];

  // Single tapered 4-sided trunk with subtle lean (8 tris)
  const topX = rng.range(-gnarl, gnarl);
  const topZ = rng.range(-gnarl, gnarl);
  limb(parts, 0.34, 0.14, [0, -0.25, 0], [topX, trunkH, topZ], opts.barkHex, 4);

  const crownCY = trunkH + crownR * 0.72 * stretch;

  // Visible spreading branches reaching into the canopy (6 tris each)
  for (let i = 0; i < branchCount; i++) {
    const ang = (i / branchCount) * Math.PI * 2 + rng.range(-0.35, 0.35);
    const reach = crownR * rng.range(0.55, 0.78);
    const startY = trunkH * rng.range(0.68, 0.92);
    limb(
      parts,
      0.09,
      0.04,
      [topX * 0.75, startY, topZ * 0.75],
      [Math.cos(ang) * reach, crownCY - crownR * 0.12 * stretch + rng.range(-0.12, 0.18), Math.sin(ang) * reach],
      opts.barkHex,
      3,
    );
  }

  // Central crown mass + 5 offset irregular soft-shaded lobes (6 clusters total, 8 tris each)
  const palette = opts.foliageHex;
  parts.push({
    geometry: new THREE.OctahedronGeometry(crownR * 0.98, 0),
    color: palette[0]!,
    matrix: composePartMatrix(topX, crownCY, topZ, rng.range(0, 1), rng.range(0, 3), 0, 1.08, 0.9 * stretch, 1.04),
    uvRect: VEG_LEAF_UV,
    softNormals: true,
  });
  for (let i = 0; i < lobes; i++) {
    const ang = (i / lobes) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const upper = i % 2 === 0;
    const rad = crownR * (upper ? rng.range(0.24, 0.48) : rng.range(0.56, 0.8));
    const ly = crownCY + (upper ? crownR * rng.range(0.36, 0.58) : rng.range(-0.28, 0.24) * crownR) * stretch;
    const s = crownR * rng.range(0.58, 0.78);
    parts.push({
      geometry: new THREE.OctahedronGeometry(1, 0),
      color: palette[(i + 1) % palette.length]!,
      matrix: composePartMatrix(
        topX + Math.cos(ang) * rad,
        ly,
        topZ + Math.sin(ang) * rad,
        rng.range(0, 3),
        rng.range(0, 3),
        rng.range(0, 3),
        s * rng.range(0.95, 1.24),
        s * rng.range(0.76, 1.0) * Math.sqrt(stretch),
        s * rng.range(0.95, 1.2),
      ),
      uvRect: VEG_LEAF_UV,
      softNormals: true,
    });
  }
  return mergeColoredGeometries(parts);
}

export interface ConiferTreeOptions {
  readonly seed: number;
  readonly barkHex: number;
  readonly foliageHex: readonly number[];
  /** Number of staggered bough whorls (5-7). */
  readonly whorls?: number;
  readonly height?: number;
  readonly baseRadius?: number;
  /** Fraction of trunk left bare below the lowest whorl. */
  readonly bareTrunk?: number;
  /** Optional snow-load cap color laid on the upper side of alternating whorls. */
  readonly snowHex?: number;
  /** Radial segments per open-ended whorl (default 5 -> crisp starry bough silhouette, 5 tris/whorl). */
  readonly radial?: number;
}

/** Tall layered spruce / pine / larch (~57-62 tris) with staggered open-ended bough whorls. */
export function buildConiferTreeGeometry(opts: ConiferTreeOptions): THREE.BufferGeometry {
  const rng = new SeededRNG(opts.seed);
  const whorls = opts.whorls ?? 6;
  const height = opts.height ?? 3.6;
  const baseR = opts.baseRadius ?? 0.95;
  const bare = opts.bareTrunk ?? 0.12;
  const radial = Math.min(opts.radial ?? 5, 5);
  const parts: ColoredGeometryPart[] = [];

  limb(parts, 0.17, 0.05, [0, -0.25, 0], [0, height * 0.92, 0], opts.barkHex, 4);

  const crownBase = height * bare;
  const crownSpan = height - crownBase;
  for (let i = 0; i < whorls; i++) {
    const t = i / whorls;
    const r = baseR * (1 - t * 0.82) * rng.range(0.9, 1.08);
    const tierH = (crownSpan / whorls) * 1.78;
    const y = crownBase + crownSpan * t + tierH * 0.5;
    const color = opts.foliageHex[i % opts.foliageHex.length]!;
    parts.push({
      geometry: new THREE.ConeGeometry(r, tierH, radial, 1, true),
      color,
      matrix: composePartMatrix(
        rng.range(-0.04, 0.04),
        y,
        rng.range(-0.04, 0.04),
        rng.range(-0.05, 0.05),
        rng.range(0, Math.PI * 2),
        rng.range(-0.05, 0.05),
        rng.range(0.92, 1.08),
        1,
        rng.range(0.92, 1.08),
      ),
      uvRect: VEG_NEEDLE_UV,
    });
    if (opts.snowHex !== undefined && i % 2 === 1) {
      parts.push({
        geometry: new THREE.ConeGeometry(r * 0.74, tierH * 0.52, radial, 1, true),
        color: opts.snowHex,
        matrix: composePartMatrix(0, y + tierH * 0.2, 0, 0, rng.range(0, Math.PI * 2), 0),
        uvRect: VEG_NEEDLE_UV,
      });
    }
  }
  parts.push({
    geometry: new THREE.ConeGeometry(baseR * 0.16, height * 0.16, 4, 1, true),
    color: opts.foliageHex[0]!,
    matrix: composePartMatrix(0, height + height * 0.04, 0),
    uvRect: VEG_NEEDLE_UV,
  });
  return mergeColoredGeometries(parts);
}

export interface UmbrellaTreeOptions {
  readonly seed: number;
  readonly barkHex: number;
  readonly foliageHex: readonly number[];
  /** Number of flat spreading foliage tiers (cedar 3, stone pine 2). */
  readonly tiers?: number;
  readonly height?: number;
  readonly spread?: number;
  readonly snowHex?: number;
}

/**
 * Spreading flat-topped Lebanon cedar (~82 tris) / Mediterranean stone pine (~60 tris):
 * gnarled trunk + primary horizontal limbs carrying broad flat layered needle pads.
 */
export function buildUmbrellaTreeGeometry(opts: UmbrellaTreeOptions): THREE.BufferGeometry {
  const rng = new SeededRNG(opts.seed);
  const tiers = opts.tiers ?? 3;
  const height = opts.height ?? 3.2;
  const spread = opts.spread ?? 1.5;
  const parts: ColoredGeometryPart[] = [];

  // Single tapered trunk with slight gnarled lean (8 tris)
  const lean = rng.range(-0.12, 0.12);
  limb(parts, 0.28, 0.1, [0, -0.25, 0], [lean, height * 0.94, lean * 0.4], opts.barkHex, 4);

  for (let tIdx = 0; tIdx < tiers; tIdx++) {
    const tt = tiers === 1 ? 1 : tIdx / (tiers - 1);
    const y = height * (0.56 + tt * 0.4);
    const tierSpread = spread * (1 - tt * 0.46);
    // 2 generous staggered pads per tier (6 pads + cap = 7 layered clusters for a cedar!)
    const pads = 2;
    for (let p = 0; p < pads; p++) {
      const ang = (p / pads) * Math.PI * 2 + tIdx * 1.05 + rng.range(-0.25, 0.25);
      const reach = tierSpread * rng.range(0.42, 0.64);
      const px = Math.cos(ang) * reach;
      const pz = Math.sin(ang) * reach;
      // Visible gnarled horizontal limb on the lower two tiers
      if (tIdx < 2) {
        limb(parts, 0.075, 0.035, [lean * 0.7, y - 0.24, 0], [px, y - 0.06, pz], opts.barkHex, 3);
      }
      // Broad flat layered needle pad
      parts.push({
        geometry: new THREE.OctahedronGeometry(1, 0),
        color: opts.foliageHex[(tIdx + p) % opts.foliageHex.length]!,
        matrix: composePartMatrix(
          px,
          y,
          pz,
          0,
          rng.range(0, Math.PI),
          0,
          tierSpread * rng.range(0.68, 0.84),
          rng.range(0.26, 0.36),
          tierSpread * rng.range(0.58, 0.74),
        ),
        uvRect: VEG_NEEDLE_UV,
        softNormals: true,
      });
      if (opts.snowHex !== undefined) {
        parts.push({
          geometry: new THREE.OctahedronGeometry(1, 0),
          color: opts.snowHex,
          matrix: composePartMatrix(px, y + 0.14, pz, 0, rng.range(0, Math.PI), 0, tierSpread * 0.52, 0.12, tierSpread * 0.44),
          uvRect: VEG_NEEDLE_UV,
          softNormals: true,
        });
      }
    }
  }
  // Central flat-topped crown cap
  parts.push({
    geometry: new THREE.OctahedronGeometry(1, 0),
    color: opts.foliageHex[0]!,
    matrix: composePartMatrix(lean * 0.7, height * 0.98, 0, 0, 0.4, 0, spread * 0.58, 0.3, spread * 0.52),
    uvRect: VEG_NEEDLE_UV,
    softNormals: true,
  });
  return mergeColoredGeometries(parts);
}

/** Small multi-lobed shrub / scrub bush (~38 tris). */
export function buildShrubGeometry(seed: number, barkHex: number, foliageHex: readonly number[], lobes = 4): THREE.BufferGeometry {
  const rng = new SeededRNG(seed);
  const parts: ColoredGeometryPart[] = [];
  limb(parts, 0.08, 0.04, [0, -0.1, 0], [0, 0.35, 0], barkHex, 3);
  for (let i = 0; i < lobes; i++) {
    const ang = (i / lobes) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const r = rng.range(0.15, 0.4);
    const s = rng.range(0.32, 0.46);
    parts.push({
      geometry: new THREE.OctahedronGeometry(1, 0),
      color: foliageHex[i % foliageHex.length]!,
      matrix: composePartMatrix(Math.cos(ang) * r, 0.35 + rng.range(0, 0.25), Math.sin(ang) * r, rng.range(0, 3), rng.range(0, 3), 0, s, s * 0.82, s),
      uvRect: VEG_LEAF_UV,
      softNormals: true,
    });
  }
  return mergeColoredGeometries(parts);
}
