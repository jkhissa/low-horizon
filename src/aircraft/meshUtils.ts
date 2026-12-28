import * as THREE from 'three';

export interface ColoredPart {
  geometry: THREE.BufferGeometry;
}

const _color = new THREE.Color();
const _matrix = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();

/**
 * Transforms a geometry, converts it to non-indexed (clean flat-shaded facets),
 * bakes a uniform linear sRGB vertex color, and pushes it to `parts`.
 * Disposes the source geometry if `geometry.index` caused a clone.
 */
export function addColoredPart(
  parts: ColoredPart[],
  source: THREE.BufferGeometry,
  hexColor: number,
  options?: {
    position?: readonly [number, number, number];
    rotation?: readonly [number, number, number];
    scale?: readonly [number, number, number];
    matrix?: THREE.Matrix4;
  },
): void {
  const geo = source.index ? source.toNonIndexed() : source.clone();
  source.dispose();

  if (options?.matrix) {
    geo.applyMatrix4(options.matrix);
  } else if (options) {
    _pos.set(
      options.position?.[0] ?? 0,
      options.position?.[1] ?? 0,
      options.position?.[2] ?? 0,
    );
    _euler.set(
      options.rotation?.[0] ?? 0,
      options.rotation?.[1] ?? 0,
      options.rotation?.[2] ?? 0,
      'YXZ',
    );
    _quat.setFromEuler(_euler);
    _scale.set(
      options.scale?.[0] ?? 1,
      options.scale?.[1] ?? 1,
      options.scale?.[2] ?? 1,
    );
    _matrix.compose(_pos, _quat, _scale);
    geo.applyMatrix4(_matrix);
  }

  geo.computeVertexNormals();

  const posAttr = geo.getAttribute('position');
  const count = posAttr.count;
  const colors = new Float32Array(count * 3);
  _color.setHex(hexColor);
  for (let i = 0; i < count; i++) {
    const idx = i * 3;
    colors[idx] = _color.r;
    colors[idx + 1] = _color.g;
    colors[idx + 2] = _color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  parts.push({ geometry: geo });
}

/**
 * Merges an array of non-indexed vertex-colored geometries into a single BufferGeometry
 * so complex low-poly silhouettes render in 1 draw call. Disposes all intermediate parts.
 */
export function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const part of parts) {
    totalVerts += part.geometry.getAttribute('position').count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const part of parts) {
    const posAttr = part.geometry.getAttribute('position');
    const normAttr = part.geometry.getAttribute('normal');
    const colAttr = part.geometry.getAttribute('color');
    const vertCount = posAttr.count;

    positions.set(posAttr.array as Float32Array, offset * 3);
    normals.set(normAttr.array as Float32Array, offset * 3);
    colors.set(colAttr.array as Float32Array, offset * 3);

    offset += vertCount;
    part.geometry.dispose();
  }
  parts.length = 0;

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

type Pt3 = readonly [number, number, number];

/**
 * Builds a closed convex hexahedron (8 corners: 4 on face A, 4 on face B) with
 * guaranteed outward-facing triangle winding. Ideal for tapered swept wings,
 * LERX strakes, canted tail fins, and fuselage lofts.
 */
export function createLoftPrism(
  faceA: readonly [Pt3, Pt3, Pt3, Pt3],
  faceB: readonly [Pt3, Pt3, Pt3, Pt3],
): THREE.BufferGeometry {
  const pts: readonly Pt3[] = [...faceA, ...faceB];

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  cx /= 8;
  cy /= 8;
  cz /= 8;

  // 6 quads = 12 triangles (36 vertices)
  const quads: readonly (readonly [number, number, number, number])[] = [
    [0, 1, 2, 3], // face A
    [4, 7, 6, 5], // face B
    [0, 4, 5, 1], // side 0
    [1, 5, 6, 2], // side 1
    [2, 6, 7, 3], // side 2
    [3, 7, 4, 0], // side 3
  ];

  const verts: number[] = [];

  const pushOrientedTri = (ia: number, ib: number, ic: number): void => {
    const a = pts[ia]!;
    const b = pts[ib]!;
    const c = pts[ic]!;

    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;

    const fx = (a[0] + b[0] + c[0]) / 3 - cx;
    const fy = (a[1] + b[1] + c[1]) / 3 - cy;
    const fz = (a[2] + b[2] + c[2]) / 3 - cz;

    if (nx * fx + ny * fy + nz * fz < 0) {
      verts.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    } else {
      verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    }
  };

  for (const q of quads) {
    pushOrientedTri(q[0], q[1], q[2]);
    pushOrientedTri(q[0], q[2], q[3]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Helper to create a swept trapezoidal wing panel (left or right side) as a loft prism.
 * Root sits at `rootX`, tip at `tipX`; chords span along Z (leading edge -> trailing edge).
 */
export function createSweptWingPanel(params: {
  rootX: number;
  tipX: number;
  rootY: number;
  tipY: number;
  rootLeadZ: number;
  rootTrailZ: number;
  tipLeadZ: number;
  tipTrailZ: number;
  rootThickness: number;
  tipThickness: number;
}): THREE.BufferGeometry {
  const {
    rootX,
    tipX,
    rootY,
    tipY,
    rootLeadZ,
    rootTrailZ,
    tipLeadZ,
    tipTrailZ,
    rootThickness,
    tipThickness,
  } = params;

  const rHalf = rootThickness * 0.5;
  const tHalf = tipThickness * 0.5;

  return createLoftPrism(
    [
      [rootX, rootY + rHalf * 0.65, rootLeadZ],
      [rootX, rootY + rHalf * 0.45, rootTrailZ],
      [rootX, rootY - rHalf * 0.45, rootTrailZ],
      [rootX, rootY - rHalf * 0.65, rootLeadZ],
    ],
    [
      [tipX, tipY + tHalf * 0.65, tipLeadZ],
      [tipX, tipY + tHalf * 0.45, tipTrailZ],
      [tipX, tipY - tHalf * 0.45, tipTrailZ],
      [tipX, tipY - tHalf * 0.65, tipLeadZ],
    ],
  );
}

/**
 * Helper to create a swept, optionally canted vertical tail fin as a loft prism.
 */
export function createTailFin(params: {
  baseX: number;
  topX: number;
  baseY: number;
  topY: number;
  baseLeadZ: number;
  baseTrailZ: number;
  topLeadZ: number;
  topTrailZ: number;
  baseThickness: number;
  topThickness: number;
}): THREE.BufferGeometry {
  const {
    baseX,
    topX,
    baseY,
    topY,
    baseLeadZ,
    baseTrailZ,
    topLeadZ,
    topTrailZ,
    baseThickness,
    topThickness,
  } = params;

  const bHalf = baseThickness * 0.5;
  const tHalf = topThickness * 0.5;

  return createLoftPrism(
    [
      [baseX - bHalf * 0.55, baseY, baseLeadZ],
      [baseX + bHalf * 0.55, baseY, baseLeadZ],
      [baseX + bHalf * 0.35, baseY, baseTrailZ],
      [baseX - bHalf * 0.35, baseY, baseTrailZ],
    ],
    [
      [topX - tHalf * 0.55, topY, topLeadZ],
      [topX + tHalf * 0.55, topY, topLeadZ],
      [topX + tHalf * 0.35, topY, topTrailZ],
      [topX - tHalf * 0.35, topY, topTrailZ],
    ],
  );
}
