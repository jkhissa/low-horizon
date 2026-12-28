import * as THREE from 'three';

export interface ColoredPart {
  geometry: THREE.BufferGeometry;
}

export interface AircraftPanelTextures {
  readonly map: THREE.CanvasTexture | null;
  readonly bumpMap: THREE.CanvasTexture | null;
  dispose(): void;
}

export type Pt3 = readonly [number, number, number];

const _color = new THREE.Color();
const _matrix = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();

/**
 * Generates deterministic planar/box UVs for any BufferGeometry missing UVs,
 * so procedural panel/fabric textures tile cleanly with minimal distortion.
 */
function ensureUVs(geo: THREE.BufferGeometry, uvScale = 0.28): void {
  if (geo.getAttribute('uv')) {
    return;
  }
  const posAttr = geo.getAttribute('position');
  const normAttr = geo.getAttribute('normal');
  const count = posAttr.count;
  const uvs = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const nx = Math.abs(normAttr.getX(i));
    const ny = Math.abs(normAttr.getY(i));
    const nz = Math.abs(normAttr.getZ(i));

    let u: number;
    let v: number;
    if (ny >= nx && ny >= nz) {
      // Top / bottom projection (wings, fuselage spine)
      u = x * uvScale;
      v = z * uvScale;
    } else if (nx >= ny && nx >= nz) {
      // Side projection (fuselage flanks, vertical fins)
      u = z * uvScale;
      v = y * uvScale;
    } else {
      // Front / rear projection
      u = x * uvScale;
      v = y * uvScale;
    }
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * Transforms a geometry, preserves smooth normals when `smooth: true` (or sharp facets
 * when `smooth: false`), ensures UVs, bakes a linear sRGB vertex color, and pushes to `parts`.
 * Always disposes the source geometry.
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
    smooth?: boolean;
    uvScale?: number;
  },
): void {
  const smooth = options?.smooth ?? true;

  // Compute smooth normals BEFORE splitting shared vertices when smooth shading is desired
  if (smooth && !source.getAttribute('normal')) {
    source.computeVertexNormals();
  }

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

  if (!smooth || !geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }

  ensureUVs(geo, options?.uvScale ?? 0.28);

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
 * (positions, normals, colors, UVs) so detailed silhouettes render in 1 draw call.
 * Disposes all intermediate parts.
 */
export function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const part of parts) {
    totalVerts += part.geometry.getAttribute('position').count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const part of parts) {
    const posAttr = part.geometry.getAttribute('position');
    const normAttr = part.geometry.getAttribute('normal');
    const colAttr = part.geometry.getAttribute('color');
    const uvAttr = part.geometry.getAttribute('uv');
    const vertCount = posAttr.count;

    positions.set(posAttr.array as Float32Array, offset * 3);
    normals.set(normAttr.array as Float32Array, offset * 3);
    colors.set(colAttr.array as Float32Array, offset * 3);
    if (uvAttr) {
      uvs.set(uvAttr.array as Float32Array, offset * 2);
    }

    offset += vertCount;
    part.geometry.dispose();
  }
  parts.length = 0;

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

/**
 * Builds a closed convex hexahedron (8 corners: 4 on face A, 4 on face B) with
 * guaranteed outward-facing triangle winding.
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
 * Builds a smooth-shaded multi-station lofted hull (indexed BufferGeometry with
 * smooth normals around each ring and along station transitions).
 * Each station must have the same number of ring vertices ordered consistently
 * counter-clockwise when viewed from station 0 -> station N-1.
 */
export function createMultiStationLoft(
  stations: readonly (readonly Pt3[])[],
  closeEnds = true,
): THREE.BufferGeometry {
  const numStations = stations.length;
  const ringLen = stations[0]!.length;

  // Compute global centroid for reliable outward-winding verification
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let totalPts = 0;
  for (const ring of stations) {
    for (const p of ring) {
      cx += p[0];
      cy += p[1];
      cz += p[2];
      totalPts++;
    }
  }
  cx /= totalPts;
  cy /= totalPts;
  cz /= totalPts;

  // Determine whether default winding points outward across the middle segment
  const midS = Math.floor((numStations - 1) * 0.5);
  let windingScore = 0;
  for (let i = 0; i < ringLen; i++) {
    const next = (i + 1) % ringLen;
    const p0 = stations[midS]![i]!;
    const p1 = stations[midS]![next]!;
    const p2 = stations[midS + 1]![i]!;
    const abx = p1[0] - p0[0];
    const aby = p1[1] - p0[1];
    const abz = p1[2] - p0[2];
    const acx = p2[0] - p0[0];
    const acy = p2[1] - p0[1];
    const acz = p2[2] - p0[2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const fx = (p0[0] + p1[0] + p2[0]) / 3 - cx;
    const fy = (p0[1] + p1[1] + p2[1]) / 3 - cy;
    const fz = (p0[2] + p1[2] + p2[2]) / 3 - cz;
    windingScore += nx * fx + ny * fy + nz * fz;
  }
  const flip = windingScore < 0;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s < numStations; s++) {
    const ring = stations[s]!;
    const vCoord = s / Math.max(1, numStations - 1);
    for (let i = 0; i < ringLen; i++) {
      const pt = ring[i]!;
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(i / ringLen, vCoord);
    }
  }

  for (let s = 0; s < numStations - 1; s++) {
    const rowA = s * ringLen;
    const rowB = (s + 1) * ringLen;
    for (let i = 0; i < ringLen; i++) {
      const next = (i + 1) % ringLen;
      const a = rowA + i;
      const b = rowA + next;
      const c = rowB + next;
      const d = rowB + i;
      if (flip) {
        indices.push(a, d, c, a, c, b);
      } else {
        indices.push(a, b, c, a, c, d);
      }
    }
  }

  if (closeEnds) {
    // Start cap
    const firstRing = stations[0]!;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of firstRing) {
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    const startCenterIdx = positions.length / 3;
    positions.push(sx / ringLen, sy / ringLen, sz / ringLen);
    uvs.push(0.5, 0);
    for (let i = 0; i < ringLen; i++) {
      const next = (i + 1) % ringLen;
      if (flip) {
        indices.push(startCenterIdx, i, next);
      } else {
        indices.push(startCenterIdx, next, i);
      }
    }

    // End cap
    const lastRing = stations[numStations - 1]!;
    const lastRow = (numStations - 1) * ringLen;
    let ex = 0;
    let ey = 0;
    let ez = 0;
    for (const p of lastRing) {
      ex += p[0];
      ey += p[1];
      ez += p[2];
    }
    const endCenterIdx = positions.length / 3;
    positions.push(ex / ringLen, ey / ringLen, ez / ringLen);
    uvs.push(0.5, 1);
    for (let i = 0; i < ringLen; i++) {
      const next = (i + 1) % ringLen;
      if (flip) {
        indices.push(endCenterIdx, lastRow + next, lastRow + i);
      } else {
        indices.push(endCenterIdx, lastRow + i, lastRow + next);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates an 8-point smooth cambered NACA-style airfoil cross-section ring at a given span X.
 */
function buildAirfoilRing(
  x: number,
  y: number,
  leadZ: number,
  trailZ: number,
  thickness: number,
  camber = 0.12,
): Pt3[] {
  const chord = trailZ - leadZ;
  const halfT = thickness * 0.5;
  // Ordered around airfoil perimeter: LE -> upper camber -> TE -> lower camber
  const profile: readonly (readonly [number, number])[] = [
    [0.0, 0.0],
    [0.14, 0.78 + camber],
    [0.36, 1.0 + camber],
    [0.68, 0.64 + camber * 0.6],
    [1.0, 0.02],
    [0.68, -0.46 + camber * 0.2],
    [0.34, -0.74 + camber * 0.15],
    [0.12, -0.58],
  ];
  return profile.map(([u, v]) => [x, y + v * halfT, leadZ + u * chord] as const);
}

/**
 * Helper to create a smooth cambered airfoil swept wing panel (left or right side).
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
  camber?: number;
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
    camber = 0.1,
  } = params;

  const rootRing = buildAirfoilRing(
    rootX,
    rootY,
    rootLeadZ,
    rootTrailZ,
    rootThickness,
    camber,
  );
  const tipRing = buildAirfoilRing(
    tipX,
    tipY,
    tipLeadZ,
    tipTrailZ,
    tipThickness,
    camber,
  );
  return createMultiStationLoft([rootRing, tipRing], true);
}

/**
 * Helper to create a smooth airfoil-section swept, optionally canted vertical tail fin.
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

  const makeFinRing = (
    cx: number,
    y: number,
    leadZ: number,
    trailZ: number,
    thickness: number,
  ): Pt3[] => {
    const chord = trailZ - leadZ;
    const halfT = thickness * 0.5;
    // Symmetric airfoil section in XZ at height y
    const profile: readonly (readonly [number, number])[] = [
      [0.0, 0.0],
      [0.2, 0.82],
      [0.45, 1.0],
      [0.75, 0.58],
      [1.0, 0.0],
      [0.75, -0.58],
      [0.45, -1.0],
      [0.2, -0.82],
    ];
    return profile.map(([u, v]) => [cx + v * halfT, y, leadZ + u * chord] as const);
  };

  return createMultiStationLoft(
    [
      makeFinRing(baseX, baseY, baseLeadZ, baseTrailZ, baseThickness),
      makeFinRing(topX, topY, topLeadZ, topTrailZ, topThickness),
    ],
    true,
  );
}

/** Deterministic small PRNG for offline procedural aircraft panel textures. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates deterministic 512x512 procedural aircraft panel/rivet or doped-fabric textures
 * (albedo variation + bump map). Returns null textures cleanly in Node/headless test runs.
 */
export function createAircraftPanelTextures(
  style: 'jet' | 'fabric',
): AircraftPanelTextures {
  if (typeof document === 'undefined') {
    return {
      map: null,
      bumpMap: null,
      dispose(): void {
        // noop in Node
      },
    };
  }

  let albedoCanvas: HTMLCanvasElement;
  let bumpCanvas: HTMLCanvasElement;
  let albedoCtx: CanvasRenderingContext2D | null = null;
  let bumpCtx: CanvasRenderingContext2D | null = null;

  try {
    albedoCanvas = document.createElement('canvas');
    albedoCanvas.width = 512;
    albedoCanvas.height = 512;
    albedoCtx = albedoCanvas.getContext('2d');

    bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = 512;
    bumpCanvas.height = 512;
    bumpCtx = bumpCanvas.getContext('2d');
  } catch {
    return {
      map: null,
      bumpMap: null,
      dispose(): void {
        // noop if canvas unavailable
      },
    };
  }

  if (!albedoCtx || !bumpCtx) {
    return {
      map: null,
      bumpMap: null,
      dispose(): void {
        // noop
      },
    };
  }

  const rand = mulberry32(style === 'jet' ? 0x29a7f1 : 0x02c4e8);
  const size = 512;

  // Base neutral light grey (multiplies cleanly with vertex colors!)
  albedoCtx.fillStyle = '#f2f3f5';
  albedoCtx.fillRect(0, 0, size, size);

  bumpCtx.fillStyle = '#808080';
  bumpCtx.fillRect(0, 0, size, size);

  if (style === 'jet') {
    // Subtle sheet-metal tonal variation per panel
    const panelStep = 64;
    for (let py = 0; py < size; py += panelStep) {
      for (let px = 0; px < size; px += panelStep) {
        const shade = Math.round(234 + (rand() - 0.5) * 18);
        albedoCtx.fillStyle = `rgb(${shade},${shade},${shade + 2})`;
        albedoCtx.fillRect(px + 1, py + 1, panelStep - 2, panelStep - 2);
      }
    }

    // Crisp recessed panel seam lines
    albedoCtx.strokeStyle = 'rgba(40, 48, 56, 0.24)';
    albedoCtx.lineWidth = 1.5;
    bumpCtx.strokeStyle = '#404040';
    bumpCtx.lineWidth = 2;

    for (let i = 0; i <= size; i += panelStep) {
      albedoCtx.beginPath();
      albedoCtx.moveTo(i, 0);
      albedoCtx.lineTo(i, size);
      albedoCtx.stroke();
      albedoCtx.beginPath();
      albedoCtx.moveTo(0, i);
      albedoCtx.lineTo(size, i);
      albedoCtx.stroke();

      bumpCtx.beginPath();
      bumpCtx.moveTo(i, 0);
      bumpCtx.lineTo(i, size);
      bumpCtx.stroke();
      bumpCtx.beginPath();
      bumpCtx.moveTo(0, i);
      bumpCtx.lineTo(size, i);
      bumpCtx.stroke();
    }

    // Subtle rivet rows along panel borders & inspection hatches
    albedoCtx.fillStyle = 'rgba(35, 42, 48, 0.22)';
    bumpCtx.fillStyle = '#5c5c5c';
    for (let py = 0; py < size; py += panelStep) {
      for (let px = 0; px < size; px += panelStep) {
        for (let r = 8; r < panelStep; r += 12) {
          albedoCtx.fillRect(px + r, py + 4, 1.5, 1.5);
          albedoCtx.fillRect(px + 4, py + r, 1.5, 1.5);
          bumpCtx.fillRect(px + r, py + 4, 2, 2);
          bumpCtx.fillRect(px + 4, py + r, 2, 2);
        }
      }
    }

    // Fine brushed aerodynamic weathering streaks
    albedoCtx.fillStyle = 'rgba(60, 68, 76, 0.04)';
    for (let i = 0; i < 140; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const w = 1 + rand() * 3;
      const h = 18 + rand() * 54;
      albedoCtx.fillRect(x, y, w, h);
    }
  } else {
    // Vintage An-2 doped-fabric wing ribbing + painted aluminum skin panels
    const ribStep = 24;
    for (let x = 0; x < size; x += ribStep) {
      const grad = albedoCtx.createLinearGradient(x, 0, x + ribStep, 0);
      grad.addColorStop(0.0, 'rgba(70, 62, 48, 0.14)');
      grad.addColorStop(0.18, 'rgba(255, 252, 244, 0.12)');
      grad.addColorStop(0.5, 'rgba(240, 236, 226, 0.03)');
      grad.addColorStop(0.85, 'rgba(255, 252, 244, 0.08)');
      grad.addColorStop(1.0, 'rgba(70, 62, 48, 0.14)');
      albedoCtx.fillStyle = grad;
      albedoCtx.fillRect(x, 0, ribStep, size);

      const bGrad = bumpCtx.createLinearGradient(x, 0, x + ribStep, 0);
      bGrad.addColorStop(0.0, '#b8b8b8');
      bGrad.addColorStop(0.25, '#7c7c7c');
      bGrad.addColorStop(0.5, '#686868');
      bGrad.addColorStop(0.75, '#7c7c7c');
      bGrad.addColorStop(1.0, '#b8b8b8');
      bumpCtx.fillStyle = bGrad;
      bumpCtx.fillRect(x, 0, ribStep, size);
    }

    // Subtle transverse spar & inspection seam lines
    albedoCtx.strokeStyle = 'rgba(55, 48, 38, 0.18)';
    albedoCtx.lineWidth = 1.5;
    bumpCtx.strokeStyle = '#4e4e4e';
    bumpCtx.lineWidth = 2;
    for (let y = 0; y <= size; y += 96) {
      albedoCtx.beginPath();
      albedoCtx.moveTo(0, y);
      albedoCtx.lineTo(size, y);
      albedoCtx.stroke();

      bumpCtx.beginPath();
      bumpCtx.moveTo(0, y);
      bumpCtx.lineTo(size, y);
      bumpCtx.stroke();
    }

    // Warm canvas grain micro-speckle
    for (let i = 0; i < 400; i++) {
      const shade = rand() > 0.5 ? 'rgba(255,250,240,0.06)' : 'rgba(60,52,40,0.05)';
      albedoCtx.fillStyle = shade;
      albedoCtx.fillRect(rand() * size, rand() * size, 3, 3);
    }
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = 4;
  bumpMap.needsUpdate = true;

  return {
    map,
    bumpMap,
    dispose(): void {
      map.dispose();
      bumpMap.dispose();
    },
  };
}
