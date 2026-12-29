import * as THREE from 'three';
import { SeededRNG } from './prng';
import { ColoredGeometryPart, composePartMatrix, mergeColoredGeometries } from './instancing';
import { VEG_BARK_UV, VEG_LEAF_UV, VEG_NEEDLE_UV } from './proceduralTextures';

/**
 * v1.2 organic multi-part procedural tree archetypes (unit scale ~3-3.6 tall, instanced at 4-9x).
 * Every tree = tapered bark trunk + visible branches + 5-8 offset irregular foliage clusters,
 * UV-mapped into the shared vegetation atlas (VEG_BARK_UV / VEG_LEAF_UV / VEG_NEEDLE_UV) so a
 * whole species renders in a single instanced draw call. Foliage lobes use radial soft normals
 * for rounded, painterly canopy shading. Deterministic via per-archetype seeds.
 */

export interface BroadleafTreeOptions {
  readonly seed: number;
  readonly barkHex: number;
  readonly foliageHex: readonly number[];
  /** Number of foliage lobes (5-8). */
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
  radial = 5,
): void {
  parts.push({
    geometry: new THREE.CylinderGeometry(r1, r0, 1, radial, 1, true),
    color,
    matrix: limbMatrix(a[0], a[1], a[2], b[0], b[1], b[2]),
    uvRect: VEG_BARK_UV,
  });
}

/** Broadleaf crown: oak / maple / beech / poplar / olive depending on options. */
export function buildBroadleafTreeGeometry(opts: BroadleafTreeOptions): THREE.BufferGeometry {
  const rng = new SeededRNG(opts.seed);
  const lobes = opts.lobes ?? 7;
  const trunkH = opts.trunkHeight ?? 1.45;
  const crownR = opts.crownRadius ?? 1.25;
  const stretch = opts.crownStretch ?? 1.0;
  const branchCount = opts.branches ?? 3;
  const gnarl = opts.gnarl ?? 0.06;
  const parts: ColoredGeometryPart[] = [];

  // Tapered trunk in two slightly kinked segments with a root flare
  const midX = rng.range(-gnarl, gnarl);
  const midZ = rng.range(-gnarl, gnarl);
  const topX = midX + rng.range(-gnarl, gnarl);
  const topZ = midZ + rng.range(-gnarl, gnarl);
  limb(parts, 0.3, 0.2, [0, -0.25, 0], [midX, trunkH * 0.55, midZ], opts.barkHex, 6);
  limb(parts, 0.2, 0.13, [midX, trunkH * 0.55, midZ], [topX, trunkH, topZ], opts.barkHex, 6);
  parts.push({
    geometry: new THREE.ConeGeometry(0.42, 0.42, 6, 1, true),
    color: opts.barkHex,
    matrix: composePartMatrix(0, 0.0, 0),
    uvRect: VEG_BARK_UV,
  });

  const crownCY = trunkH + crownR * 0.72 * stretch;

  // Visible spreading branches reaching into the crown
  for (let i = 0; i < branchCount; i++) {
    const ang = (i / branchCount) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const reach = crownR * rng.range(0.55, 0.8);
    const startY = trunkH * rng.range(0.7, 0.95);
    limb(
      parts,
      0.09,
      0.04,
      [topX * 0.8, startY, topZ * 0.8],
      [Math.cos(ang) * reach, crownCY - crownR * 0.15 * stretch + rng.range(-0.15, 0.2), Math.sin(ang) * reach],
      opts.barkHex,
      4,
    );
  }

  // Central mass + 5-8 offset irregular lobes around a squashed sphere shell
  const palette = opts.foliageHex;
  parts.push({
    geometry: new THREE.IcosahedronGeometry(crownR * 0.82, 1),
    color: palette[0]!,
    matrix: composePartMatrix(topX, crownCY, topZ, rng.range(0, 1), rng.range(0, 3), 0, 1.05, 0.86 * stretch, 1.0),
    uvRect: VEG_LEAF_UV,
    softNormals: true,
  });
  for (let i = 0; i < lobes; i++) {
    const ang = (i / lobes) * Math.PI * 2 + rng.range(-0.35, 0.35);
    const upper = i % 3 === 0;
    const rad = crownR * (upper ? rng.range(0.2, 0.45) : rng.range(0.55, 0.8));
    const ly = crownCY + (upper ? crownR * rng.range(0.4, 0.62) : rng.range(-0.32, 0.3) * crownR) * stretch;
    const s = crownR * rng.range(0.42, 0.62);
    parts.push({
      geometry: new THREE.IcosahedronGeometry(1, 0),
      color: palette[(i + 1) % palette.length]!,
      matrix: composePartMatrix(
        topX + Math.cos(ang) * rad,
        ly,
        topZ + Math.sin(ang) * rad,
        rng.range(0, 3),
        rng.range(0, 3),
        rng.range(0, 3),
        s * rng.range(0.9, 1.2),
        s * rng.range(0.72, 0.95) * Math.sqrt(stretch),
        s * rng.range(0.9, 1.15),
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
  /** Number of staggered bough whorls (5-8). */
  readonly whorls?: number;
  readonly height?: number;
  readonly baseRadius?: number;
  /** Fraction of trunk left bare below the lowest whorl. */
  readonly bareTrunk?: number;
  /** Optional snow-load cap color laid on the upper side of each whorl. */
  readonly snowHex?: number;
  /** Radial segments per whorl (7 = spruce, 9 = fuller fir). */
  readonly radial?: number;
}

/** Tall layered spruce / fir / larch with staggered drooping bough whorls. */
export function buildConiferTreeGeometry(opts: ConiferTreeOptions): THREE.BufferGeometry {
  const rng = new SeededRNG(opts.seed);
  const whorls = opts.whorls ?? 6;
  const height = opts.height ?? 3.6;
  const baseR = opts.baseRadius ?? 0.95;
  const bare = opts.bareTrunk ?? 0.12;
  const radial = opts.radial ?? 7;
  const parts: ColoredGeometryPart[] = [];

  limb(parts, 0.17, 0.05, [0, -0.25, 0], [0, height * 0.92, 0], opts.barkHex, 6);

  const crownBase = height * bare;
  const crownSpan = height - crownBase;
  for (let i = 0; i < whorls; i++) {
    const t = i / whorls;
    const r = baseR * (1 - t * 0.82) * rng.range(0.9, 1.08);
    const tierH = (crownSpan / whorls) * 1.75;
    const y = crownBase + crownSpan * t + tierH * 0.5;
    const color = opts.foliageHex[i % opts.foliageHex.length]!;
    // Drooping bough skirt (open cone) rotated per whorl so boughs stagger
    parts.push({
      geometry: new THREE.ConeGeometry(r, tierH, radial, 1, false),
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
    if (opts.snowHex !== undefined && i % 2 === 0) {
      parts.push({
        geometry: new THREE.ConeGeometry(r * 0.72, tierH * 0.5, radial, 1, true),
        color: opts.snowHex,
        matrix: composePartMatrix(0, y + tierH * 0.2, 0, 0, rng.range(0, Math.PI * 2), 0),
        uvRect: VEG_NEEDLE_UV,
      });
    }
  }
  // Leader tip
  parts.push({
    geometry: new THREE.ConeGeometry(baseR * 0.16, height * 0.16, 5),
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
  /** Number of flat spreading foliage tiers (cedar 3-4, stone pine 1-2). */
  readonly tiers?: number;
  readonly height?: number;
  readonly spread?: number;
  readonly snowHex?: number;
}

/**
 * Spreading flat-topped Lebanon cedar / Mediterranean stone pine / Scots pine crown:
 * gnarled trunk + horizontal limbs carrying flat layered pads of needles.
 */
export function buildUmbrellaTreeGeometry(opts: UmbrellaTreeOptions): THREE.BufferGeometry {
  const rng = new SeededRNG(opts.seed);
  const tiers = opts.tiers ?? 3;
  const height = opts.height ?? 3.2;
  const spread = opts.spread ?? 1.5;
  const parts: ColoredGeometryPart[] = [];

  const lean = rng.range(-0.12, 0.12);
  limb(parts, 0.26, 0.16, [0, -0.25, 0], [lean, height * 0.55, lean * 0.5], opts.barkHex, 6);
  limb(parts, 0.16, 0.08, [lean, height * 0.55, lean * 0.5], [lean * 0.6, height * 0.95, -lean * 0.3], opts.barkHex, 5);

  for (let tIdx = 0; tIdx < tiers; tIdx++) {
    const tt = tiers === 1 ? 1 : tIdx / (tiers - 1);
    const y = height * (0.55 + tt * 0.42);
    const tierSpread = spread * (1 - tt * 0.5);
    const pads = tIdx === tiers - 1 ? 2 : 3;
    for (let p = 0; p < pads; p++) {
      const ang = (p / pads) * Math.PI * 2 + tIdx * 1.1 + rng.range(-0.3, 0.3);
      const reach = tierSpread * rng.range(0.45, 0.7);
      const px = Math.cos(ang) * reach;
      const pz = Math.sin(ang) * reach;
      // Gnarled horizontal limb
      limb(parts, 0.07, 0.035, [lean * 0.7, y - 0.25, 0], [px, y - 0.06, pz], opts.barkHex, 4);
      // Flat layered needle pad
      parts.push({
        geometry: new THREE.IcosahedronGeometry(1, 0),
        color: opts.foliageHex[(tIdx + p) % opts.foliageHex.length]!,
        matrix: composePartMatrix(
          px,
          y,
          pz,
          0,
          rng.range(0, Math.PI),
          0,
          tierSpread * rng.range(0.5, 0.66),
          rng.range(0.2, 0.3),
          tierSpread * rng.range(0.42, 0.56),
        ),
        uvRect: VEG_NEEDLE_UV,
        softNormals: true,
      });
      if (opts.snowHex !== undefined) {
        parts.push({
          geometry: new THREE.IcosahedronGeometry(1, 0),
          color: opts.snowHex,
          matrix: composePartMatrix(px, y + 0.14, pz, 0, rng.range(0, Math.PI), 0, tierSpread * 0.42, 0.1, tierSpread * 0.36),
          uvRect: VEG_NEEDLE_UV,
          softNormals: true,
        });
      }
    }
  }
  // Central crown cap
  parts.push({
    geometry: new THREE.IcosahedronGeometry(1, 0),
    color: opts.foliageHex[0]!,
    matrix: composePartMatrix(lean * 0.6, height * 0.98, 0, 0, 0.4, 0, spread * 0.4, 0.26, spread * 0.36),
    uvRect: VEG_NEEDLE_UV,
    softNormals: true,
  });
  return mergeColoredGeometries(parts);
}

/** Small multi-lobed shrub / scrub bush (desert scrub, garden hedges, juniper). */
export function buildShrubGeometry(seed: number, barkHex: number, foliageHex: readonly number[], lobes = 5): THREE.BufferGeometry {
  const rng = new SeededRNG(seed);
  const parts: ColoredGeometryPart[] = [];
  limb(parts, 0.08, 0.04, [0, -0.1, 0], [0, 0.35, 0], barkHex, 4);
  for (let i = 0; i < lobes; i++) {
    const ang = (i / lobes) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const r = rng.range(0.15, 0.4);
    const s = rng.range(0.28, 0.42);
    parts.push({
      geometry: new THREE.IcosahedronGeometry(1, 0),
      color: foliageHex[i % foliageHex.length]!,
      matrix: composePartMatrix(Math.cos(ang) * r, 0.35 + rng.range(0, 0.25), Math.sin(ang) * r, rng.range(0, 3), rng.range(0, 3), 0, s, s * 0.8, s),
      uvRect: VEG_LEAF_UV,
      softNormals: true,
    });
  }
  return mergeColoredGeometries(parts);
}
