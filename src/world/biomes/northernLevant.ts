import * as THREE from 'three';
import type {
  AtmosphereConfig,
  BeaconDef,
  BiomeMeta,
  BiomeWorld,
  FlightState,
  SpawnPoint,
  SurfaceType,
  WorldEntity,
  ZoneInfo,
} from '../../contracts';
import { clamp, fbm2D, fbm2D01, lerpHexColor, ridge2D, SeededRNG, smoothstep } from '../prng';
import {
  applyDensityScale,
  composePartMatrix,
  createShuffledInstancedMesh,
  DensityHandle,
  disposeObject3D,
  InstancePlacement,
  mergeColoredGeometries,
} from '../instancing';
import {
  buildChunkedTerrain,
  CORRIDOR_HALF_WIDTH,
  createWorldQuery,
  ObstacleBox,
  ObstacleCylinder,
  sampleForestDensity,
} from '../terrain';
import {
  ATLAS_ROOF_UV,
  ATLAS_WALL_UV,
  createBuildingAtlasTexture,
  createTerrainDetailTexture,
  createWaterRippleTexture,
} from '../proceduralTextures';
import { createBeaconVisual, createSkyDome } from '../skyAndBeacon';
import { createSkimFx } from '../skimFx';
import {
  BirdFlockCenter,
  createCloudLayerEntity,
  createSoaringBirdsEntity,
} from '../ambientEntities';

const CORRIDOR_LENGTH = 8400;
const SEED = 350377;

export const NORTHERN_LEVANT_META: BiomeMeta = {
  id: 'northern-levant',
  title: 'Northern Levant',
  subtitle: 'Turquoise coast, cedar ridge & sunlit arid plateau',
  lightingMood: 'Coastal-to-Desert',
  corridorLengthM: CORRIDOR_LENGTH,
  paletteHex: ['#2c9cb3', '#3e6344', '#c99b5d', '#e8c488'],
  terrainProfile: 'Coast → Cedar Ridge → Desert',
  seed: SEED,
};

const ATMOSPHERE_COAST: AtmosphereConfig = {
  skyZenithHex: 0x3582ca,
  skyHorizonHex: 0xb0ddf4,
  sunGlowHex: 0xfff2cc,
  fogColorHex: 0xc8e4f5,
  fogNear: 1350,
  fogFar: 4300,
  sunDirection: { x: 0.42, y: 0.52, z: -0.74 },
  sunColorHex: 0xfff2d2,
  sunIntensity: 1.55,
  hemiSkyHex: 0x9ed4f2,
  hemiGroundHex: 0x8c7b5c,
  hemiIntensity: 0.8,
};

const ATMOSPHERE_DESERT: AtmosphereConfig = {
  skyZenithHex: 0x5d8ab5,
  skyHorizonHex: 0xe8c084,
  sunGlowHex: 0xffd794,
  fogColorHex: 0xebd09e,
  fogNear: 1150,
  fogFar: 3900,
  sunDirection: { x: 0.56, y: 0.36, z: -0.74 },
  sunColorHex: 0xffdda0,
  sunIntensity: 1.6,
  hemiSkyHex: 0xe8ca9c,
  hemiGroundHex: 0xa67c4c,
  hemiIntensity: 0.74,
};

const FORTRESS_X = 0;
const FORTRESS_Z = -CORRIDOR_LENGTH;
const FORTRESS_PAD_Y = 72;

/** Four curated elevated Mediterranean headland & hillside terrace towns (strictly y >= 10 m). */
interface CoastalTownSite {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly harborX: number;
  readonly harborZ: number;
  readonly harborYaw: number;
  readonly padY: number;
  readonly radiusX: number;
  readonly radiusZ: number;
}

const COASTAL_TOWNS: readonly CoastalTownSite[] = [
  {
    name: 'Byblos Headland',
    x: 265,
    z: -1460,
    harborX: 225,
    harborZ: -1240,
    harborYaw: -0.22,
    padY: 19,
    radiusX: 115,
    radiusZ: 95,
  },
  {
    name: 'Tyre Promontory',
    x: -360,
    z: -1640,
    harborX: -320,
    harborZ: -1420,
    harborYaw: 0.25,
    padY: 22,
    radiusX: 110,
    radiusZ: 92,
  },
  {
    name: 'Batroun Terrace',
    x: 520,
    z: -1960,
    harborX: 460,
    harborZ: -1720,
    harborYaw: -0.32,
    padY: 28,
    radiusX: 120,
    radiusZ: 96,
  },
  {
    name: 'Latakia Overlook',
    x: -145,
    z: -2140,
    harborX: -120,
    harborZ: -1880,
    harborYaw: 0.12,
    padY: 32,
    radiusX: 115,
    radiusZ: 92,
  },
];

/** Two clustered desert oasis stone villages perched above the inland canyon wadi. */
const WADI_VILLAGES: readonly { x: number; z: number; oasisX: number; oasisZ: number }[] = [
  { x: 245, z: -6320, oasisX: 155, oasisZ: -6320 },
  { x: -265, z: -7360, oasisX: -175, oasisZ: -7360 },
];

/** Normalized corridor progress t in [0, 1] along -Z. */
function corridorProgress(z: number): number {
  return clamp(-z / CORRIDOR_LENGTH, 0, 1);
}

/** Wadi canyon centerline in Zone 2. */
function wadiCenterX(z: number): number {
  return 220 * Math.sin(z * 0.0012 + 0.8);
}

/**
 * Analytical 3-zone terrain heightfield:
 * Zone 0 (t 0.00..0.28): Turquoise sea -> pristine beaches -> elevated rocky coastal headlands
 * Zone 1 (t 0.28..0.62): Steep terraced limestone cedar ridge (155..235 m flanks, flyable pass ~115 m)
 * Zone 2 (t 0.62..1.00): Sun-baked arid plateau (55..108 m) & sculpted stratified sandstone wadi canyons
 */
function sampleTerrainHeight(x: number, z: number): number {
  const t = corridorProgress(z);

  // Coastline contour near t ~ 0.14..0.22 (z ~ -1180..-1850)
  const coastWave = 0.032 * Math.sin(x * 0.0022) + 0.018 * Math.cos(x * 0.0055);
  const landStart = 0.11 + coastWave;

  // Zone 0: Sea bed -> coastal headlands (0..45 m)
  const headlandMask = smoothstep(landStart - 0.02, landStart + 0.12, t);
  const coastNoise = fbm2D01(x * 0.0022, z * 0.0022, SEED + 13, 3);
  const coastH = -6 * (1 - headlandMask) + headlandMask * (6 + coastNoise * 36);

  // Zone 1: Coastal mountain range (peaks around t = 0.45)
  const ridgeBand = smoothstep(0.24, 0.43, t) * (1 - smoothstep(0.49, 0.67, t));
  const passCenter = 160 * Math.sin(z * 0.0009);
  const distPass = Math.abs(x - passCenter);
  const flankFactor = smoothstep(95, 580, distPass);
  const ridgeDetail = ridge2D(x * 0.00095, z * 0.00095, SEED + 29, 3);
  const rawRidge = 92 + flankFactor * (68 + ridgeDetail * 70) + ridgeDetail * 24;
  // Subtle limestone terracing
  const terracedRidge = rawRidge - (rawRidge % 14) * 0.18;

  // Zone 2: Inland arid plateau (55..108 m) with stratified sandstone canyon wadi
  const plateauMask = smoothstep(0.54, 0.7, t);
  const desertHills = fbm2D01(x * 0.0011, z * 0.0011, SEED + 59, 4);
  const mesaDetail = fbm2D(x * 0.0032, z * 0.0032, SEED + 73, 3) * 12;
  const wadiDist = Math.abs(x - wadiCenterX(z));
  const wadiCarve = (1 - smoothstep(38, 165, wadiDist)) * 26;
  const rawPlateau = 64 + desertHills * 44 + mesaDetail - wadiCarve;
  // Subtle sandstone canyon bench stratification
  const stratifiedPlateau = rawPlateau - (Math.max(0, rawPlateau) % 12) * 0.14;
  const plateauH = plateauMask * stratifiedPlateau;

  // Blend the three continuous zones cleanly
  let h = coastH * (1 - plateauMask) + plateauH;
  h = Math.max(h, coastH * (1 - ridgeBand) + terracedRidge * ridgeBand);
  h = h * (1 - ridgeBand * 0.85) + terracedRidge * (ridgeBand * 0.85);

  // Sculpt elevated rocky promontories under the 4 curated coastal towns (strictly y >= 14 m on town terrace)
  for (let i = 0; i < COASTAL_TOWNS.length; i++) {
    const town = COASTAL_TOWNS[i]!;
    const d = Math.hypot((x - town.x) / (town.radiusX * 1.45), (z - town.z) / (town.radiusZ * 1.45));
    if (d < 1.35) {
      const lift = 1 - smoothstep(0.55, 1.35, d);
      // Gentle stepped hillside terrace rising inland (-Z)
      const terraceSlope = clamp((town.z - z) * 0.08, -4, 14);
      const targetH = town.padY + terraceSlope;
      h = Math.max(h, h * (1 - lift) + targetH * lift);
    }
  }

  // Ensure open sea cleanly under Point A spawn (z > -650)
  const spawnSeaMask = 1 - smoothstep(420, 920, -z);
  if (spawnSeaMask > 0) {
    h = h * (1 - spawnSeaMask) + -6 * spawnSeaMask;
  }

  // Point B Ancient Hilltop Stone Fortress plateau at (0, -8400) -> 72 m flat top
  const fortDist = Math.hypot(x - FORTRESS_X, z - FORTRESS_Z);
  if (fortDist < 420) {
    const rise = 1 - smoothstep(75, 400, fortDist);
    const padFlat = 1 - smoothstep(58, 115, fortDist);
    const target = Math.max(h, 48 + rise * (FORTRESS_PAD_Y - 48));
    h = target * (1 - padFlat) + FORTRESS_PAD_Y * padFlat;
  }

  return h;
}

function sampleColorHex(x: number, z: number, height: number, slope: number): number {
  const t = corridorProgress(z);
  const n = fbm2D01(x * 0.0024, z * 0.0024, SEED + 101, 3);
  const forestMask = sampleForestDensity(x, z, SEED + 613);

  // Zone 0: Golden sandy beaches (y < 7.5 m), terraced limestone headlands & olive-green hillsides
  const coastRock = lerpHexColor(0xd8ceb2, 0xc7bc9d, n);
  const coastGreen = lerpHexColor(0x5e824d, 0x829b60, n);
  const beachCol = lerpHexColor(0xe6d7ae, 0xd9c598, n);
  let colCoast = lerpHexColor(
    beachCol,
    lerpHexColor(coastGreen, coastRock, smoothstep(0.28, 0.56, slope)),
    smoothstep(5.0, 9.5, height),
  );

  // Zone 1: Deep cedar-pine dark green forest floor & dramatic pale limestone cliffs
  const cedarForest = lerpHexColor(0x2e4e34, 0x486b46, n);
  const limestone = lerpHexColor(0xbfb8a8, 0xdad2c2, n);
  let colRidge = lerpHexColor(cedarForest, limestone, smoothstep(0.32, 0.62, slope));
  colRidge = lerpHexColor(colRidge, 0x28452d, forestMask * 0.35 * (1 - smoothstep(0.3, 0.55, slope)));
  if (height > 188) {
    colRidge = lerpHexColor(colRidge, 0xded7c8, smoothstep(188, 228, height));
  }

  // Zone 2: Warm sun-baked ochre plateau, golden dunes & stratified terracotta sandstone canyon walls
  const ochreBase = lerpHexColor(0xd5a76b, 0xe2bc7f, n);
  const sandstone = lerpHexColor(0xb57644, 0xc98a55, n);
  let colDesert = lerpHexColor(ochreBase, sandstone, smoothstep(0.24, 0.55, slope));
  // Lush green halo around the 2 wadi oasis springs
  for (let i = 0; i < WADI_VILLAGES.length; i++) {
    const wv = WADI_VILLAGES[i]!;
    const od = Math.hypot(x - wv.oasisX, z - wv.oasisZ);
    if (od < 70) {
      colDesert = lerpHexColor(colDesert, 0x628a46, 1 - smoothstep(24, 68, od));
    }
  }

  // Smooth continuous color transition along corridor progress t
  const toRidge = smoothstep(0.22, 0.36, t);
  const toDesert = smoothstep(0.56, 0.72, t);
  const col01 = lerpHexColor(colCoast, colRidge, toRidge);
  return lerpHexColor(col01, colDesert, toDesert);
}

/** Sun-warmed Mediterranean terracotta-roofed coastal villa (facade + terracotta atlas). */
function buildLevantTerracottaVillaGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 0.9, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.45, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.ConeGeometry(0.78, 0.38, 4),
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.09, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
  ]);
}

/** Whitewashed Mediterranean flat-roof courtyard house with parapet & subtle cobalt/terracotta dome. */
function buildLevantStuccoHouseGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 0.88, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.44, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.06, 0.14, 1.06),
      color: 0xe6dac4,
      matrix: composePartMatrix(0, 0.94, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.SphereGeometry(0.3, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2),
      color: 0x3e7fa8,
      matrix: composePartMatrix(0.12, 1.0, -0.08),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

/** Desert oasis sandstone/mudbrick courtyard house. */
function buildWadiStoneHouseGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 0.78, 1.0),
      color: 0xe6cfa8,
      matrix: composePartMatrix(0, 0.39, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.06, 0.12, 1.06),
      color: 0xd4b689,
      matrix: composePartMatrix(0, 0.83, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.SphereGeometry(0.28, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2),
      color: 0xd9be92,
      matrix: composePartMatrix(0, 0.89, 0),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

function buildLebanonCedarGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.18, 0.3, 1.9, 5, 1, true),
      color: 0x5c4330,
      matrix: composePartMatrix(0, 0.95, 0),
    },
    {
      geometry: new THREE.CylinderGeometry(1.52, 1.72, 0.56, 6),
      color: 0x264830,
      matrix: composePartMatrix(0, 2.05, 0),
    },
    {
      geometry: new THREE.CylinderGeometry(1.22, 1.42, 0.5, 6),
      color: 0x31593a,
      matrix: composePartMatrix(0.12, 2.8, -0.06),
    },
    {
      geometry: new THREE.CylinderGeometry(0.8, 1.05, 0.44, 6),
      color: 0x3d6a45,
      matrix: composePartMatrix(-0.06, 3.45, 0.05),
    },
  ]);
}

function buildMedPineGeometry(): THREE.BufferGeometry {
  // Mediterranean umbrella stone pine with tall trunk + broad rounded umbrella canopy
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.14, 0.24, 2.1, 5, 1, true),
      color: 0x674b36,
      matrix: composePartMatrix(0, 1.05, 0),
    },
    {
      geometry: new THREE.IcosahedronGeometry(1.18, 0),
      color: 0x2e5336,
      matrix: composePartMatrix(0, 2.55, 0, 0, 0.3, 0, 1.25, 0.58, 1.2),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.84, 0),
      color: 0x3d6641,
      matrix: composePartMatrix(0.32, 2.95, -0.18, 0, 0.1, 0, 1.1, 0.52, 1.05),
    },
  ]);
}

function buildOliveTreeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.14, 0.22, 1.0, 5, 1, true),
      color: 0x6b5844,
      matrix: composePartMatrix(0, 0.5, 0),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.92, 0),
      color: 0x6d8252,
      matrix: composePartMatrix(0, 1.45, 0, 0, 0.2, 0, 1.1, 0.78, 1.05),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.68, 0),
      color: 0x859867,
      matrix: composePartMatrix(0.35, 1.72, 0.2),
    },
  ]);
}

function buildSandstoneOutcropGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.IcosahedronGeometry(1.0, 0),
      color: 0xc28955,
      matrix: composePartMatrix(0, 0.5, 0, 0.1, 0.4, 0, 1.25, 0.72, 0.95),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.68, 0),
      color: 0xd19c64,
      matrix: composePartMatrix(0.75, 0.35, 0.25, 0.2, -0.3, 0.1, 1.0, 0.6, 0.85),
    },
  ]);
}

function buildDesertScrubGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.DodecahedronGeometry(0.7, 0),
      color: 0x8c8754,
      matrix: composePartMatrix(0, 0.42, 0, 0, 0, 0, 1.15, 0.65, 1.1),
    },
    {
      geometry: new THREE.DodecahedronGeometry(0.5, 0),
      color: 0x9e925b,
      matrix: composePartMatrix(0.45, 0.3, 0.2),
    },
  ]);
}

export function createNorthernLevantWorld(): BiomeWorld {
  const rng = new SeededRNG(SEED);
  const root = new THREE.Group();
  root.name = 'biome-northern-levant';

  const densityHandles: DensityHandle[] = [];
  const cylinders: ObstacleCylinder[] = [];
  const boxes: ObstacleBox[] = [];

  // 1. Dynamic Coastal-to-Desert Sky Dome (1 draw call)
  const sky = createSkyDome(ATMOSPHERE_COAST);
  root.add(sky.mesh);

  // 2. Smooth High-Res Chunked Terrain (144x48/chunk, detail + bump texture, receives shadows)
  const terrainTex = createTerrainDetailTexture('levant', SEED + 101);
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'lev',
    {
      map: terrainTex.map,
      bumpMap: terrainTex.bumpMap,
      bumpScale: 0.7,
      roughness: 0.93,
      metalness: 0.02,
    },
  );
  root.add(terrain.group);

  // 3. Living Turquoise Mediterranean Sea covering Zone 0 (1 draw call, animated ripples)
  const seaTex = createWaterRippleTexture('sea', SEED + 202, 32, 24);
  const seaGeom = new THREE.PlaneGeometry(4400, 3400, 1, 1);
  seaGeom.rotateX(-Math.PI / 2);
  const seaMat = new THREE.MeshStandardMaterial({
    color: seaTex.map ? 0xe0f6fa : 0x269bb2,
    map: seaTex.map,
    bumpMap: seaTex.bumpMap,
    bumpScale: 0.4,
    roughness: 0.22,
    metalness: 0.14,
    emissive: 0x0b3947,
    emissiveIntensity: 0.22,
  });
  const seaMesh = new THREE.Mesh(seaGeom, seaMat);
  seaMesh.name = 'lev-mediterranean-sea';
  seaMesh.position.set(0, 0, -900);
  seaMesh.receiveShadow = true;
  seaMesh.frustumCulled = false;
  root.add(seaMesh);

  // 4. Four Curated Coastal Harbor / Headland & Hillside Terrace Towns
  // HARD INVARIANT: ZERO buildings on the beach (strictly y >= 8 m; we require y >= 10 m!).
  const harborParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];
  const coastalTerracotta: InstancePlacement[] = [];
  const coastalStucco: InstancePlacement[] = [];
  const olivePlacements: InstancePlacement[] = [];
  const warmStuccoTints = [0xffffff, 0xfaf3e6, 0xf2e8d8, 0xfceee0, 0xeee4d2];

  for (let tIdx = 0; tIdx < COASTAL_TOWNS.length; tIdx++) {
    const town = COASTAL_TOWNS[tIdx]!;

    // 4a. Stone Harbor Quay, Breakwater Pier & Harbor Tower at the headland foot
    const cosH = Math.cos(town.harborYaw);
    const sinH = Math.sin(town.harborYaw);
    const hMat = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number): THREE.Matrix4 => {
      const wx = town.harborX + lx * cosH + lz * sinH;
      const wz = town.harborZ - lx * sinH + lz * cosH;
      return composePartMatrix(wx, ly, wz, 0, town.harborYaw, 0, sx, sy, sz);
    };

    // Main stone quay apron along headland foot
    harborParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xcab99b,
      matrix: hMat(0, 1.4, 0, 74, 4.2, 16),
    });
    // Extending stone breakwater arm forming a sheltered harbor basin
    harborParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xbfa987,
      matrix: hMat(-32, 1.2, 34, 11, 3.6, 68),
    });
    harborParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xc8b596,
      matrix: hMat(-10, 1.2, 66, 48, 3.6, 10),
    });
    // Small stone jetty pier inside the harbor
    harborParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xd4c3a6,
      matrix: hMat(16, 1.1, 22, 8, 3.2, 36),
    });
    // Harbor beacon turret at the breakwater tip
    const tipX = town.harborX + 12 * cosH + 66 * sinH;
    const tipZ = town.harborZ - 12 * sinH + 66 * cosH;
    harborParts.push(
      {
        geometry: new THREE.CylinderGeometry(3.2, 4.0, 11, 10),
        color: 0xf2ebe0,
        matrix: composePartMatrix(tipX, 6.8, tipZ),
      },
      {
        geometry: new THREE.ConeGeometry(3.8, 3.6, 10),
        color: 0x3b7ca8,
        matrix: composePartMatrix(tipX, 13.8, tipZ),
      },
    );

    // 4b. Tightly clustered contour-aligned hillside terrace town strictly at y >= 10 m
    const stepX = 15.5;
    const stepZ = 15.5;
    for (let gx = -town.radiusX; gx <= town.radiusX; gx += stepX) {
      for (let gz = -town.radiusZ; gz <= town.radiusZ; gz += stepZ) {
        const normDist = Math.hypot(gx / town.radiusX, gz / town.radiusZ);
        if (normDist > 1.0) continue;

        // Leave narrow Mediterranean stepped lanes between clusters
        const laneGap = Math.abs(gx) < 9 || Math.abs(gz) < 8;
        if (laneGap && rng.chance(0.75)) continue;
        // Organic edge tapering around the perimeter of the hilltop town
        if (normDist > 0.72 && rng.chance(0.42)) continue;

        const wx = town.x + gx + rng.range(-2.2, 2.2);
        const wz = town.z + gz + rng.range(-2.2, 2.2);
        const wy = sampleTerrainHeight(wx, wz);

        // HARD INVARIANT: strictly elevated headland/hillside terrain (never beach y < 8 m!)
        if (wy < 10.0 || wy > 56) continue;
        if (Math.hypot(wx - 240, wz + 1260) < 28) continue; // keep Point A headland tower clear

        const sx = rng.range(10.5, 14.8);
        const sy = rng.range(8.5, 15.5);
        const sz = rng.range(10.5, 14.5);
        const p: InstancePlacement = {
          x: wx,
          y: wy - 1.4,
          z: wz,
          ry: town.harborYaw + (rng.chance(0.5) ? 0 : Math.PI / 2) + rng.range(-0.1, 0.1),
          sx,
          sy,
          sz,
          colorHex: rng.pick(warmStuccoTints),
        };

        if (rng.chance(0.56)) {
          coastalTerracotta.push(p);
        } else {
          coastalStucco.push(p);
        }
      }
    }

    // 4c. Neat terraced olive groves ringing the elevated hillsides around each coastal town
    for (let ring = 0; ring < 170; ring++) {
      const ang = rng.range(0, Math.PI * 2);
      const distR = rng.range(1.08, 2.35);
      const ox = town.x + Math.cos(ang) * town.radiusX * distR;
      const oz = town.z + Math.sin(ang) * town.radiusZ * distR;
      const oy = sampleTerrainHeight(ox, oz);
      if (oy < 9.0 || oy > 72) continue;

      const s = rng.range(3.2, 5.4);
      olivePlacements.push({
        x: ox,
        y: oy - 0.35,
        z: oz,
        ry: rng.range(0, Math.PI * 2),
        sx: s,
        sy: s * rng.range(0.85, 1.15),
        sz: s,
        colorHex: rng.pick([0xffffff, 0xf2f4e2, 0xe8edd8]),
      });
    }
  }

  const harborsMesh = new THREE.Mesh(
    mergeColoredGeometries(harborParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04 }),
  );
  harborsMesh.name = 'lev-harbor-quays';
  harborsMesh.castShadow = true;
  harborsMesh.receiveShadow = true;
  harborsMesh.frustumCulled = false;
  root.add(harborsMesh);

  const levantTerracottaAtlas = createBuildingAtlasTexture('levant', 'terracotta', SEED + 311);
  const levantStuccoAtlas = createBuildingAtlasTexture('levant', 'terracotta', SEED + 312);

  const coastalTerracottaHandle = createShuffledInstancedMesh(
    buildLevantTerracottaVillaGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: levantTerracottaAtlas,
      roughness: 0.85,
      metalness: 0.03,
    }),
    coastalTerracotta,
    rng,
    'lev-coastal-terracotta',
    { castShadow: true, receiveShadow: true },
  );
  const coastalStuccoHandle = createShuffledInstancedMesh(
    buildLevantStuccoHouseGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: levantStuccoAtlas,
      roughness: 0.86,
      metalness: 0.03,
    }),
    coastalStucco,
    rng,
    'lev-coastal-stucco',
    { castShadow: true, receiveShadow: true },
  );
  densityHandles.push(coastalTerracottaHandle, coastalStuccoHandle);
  root.add(coastalTerracottaHandle.mesh, coastalStuccoHandle.mesh);

  // 5. Zone 1 — Dense Noise-Masked Lebanon Cedar & Mediterranean Pine Mountain Forest (~6,000 trees + ~650 olives)
  const cedarPlacements: InstancePlacement[] = [];
  const pinePlacements: InstancePlacement[] = [];
  const cedarTints = [0xffffff, 0xedf5e8, 0xe4eedf, 0xf2f0dc, 0xe6f0e4];

  let treeAttempts = 0;
  const targetMountainTrees = 6050;
  while (cedarPlacements.length + pinePlacements.length < targetMountainTrees && treeAttempts < 32000) {
    treeAttempts++;
    const z = rng.range(-2020, -5450);
    const x = rng.range(-1620, 1620);

    // Keep immediate town terraces clear of tall mountain pines
    let insideTown = false;
    for (let i = 0; i < COASTAL_TOWNS.length; i++) {
      const town = COASTAL_TOWNS[i]!;
      if (Math.hypot(x - town.x, z - town.z) < 130) {
        insideTown = true;
        break;
      }
    }
    if (insideTown) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 24 || y > 212) continue;

    // Avoid sheer vertical limestone cliff faces so pale rock strata show dramatically
    const dhx = (sampleTerrainHeight(x + 10, z) - sampleTerrainHeight(x - 10, z)) / 20;
    const dhz = (sampleTerrainHeight(x, z + 10) - sampleTerrainHeight(x, z - 10)) / 20;
    const slope = Math.hypot(dhx, dhz);
    if (slope > 0.72) continue;

    // Noise-masked forest patches form lush continuous mountain woodlands + alpine clearings
    const forestMask = sampleForestDensity(x, z, SEED + 613);
    if (forestMask < 0.12 || rng.next() > 0.16 + forestMask * 0.84) continue;

    const s = rng.range(4.2, 8.8) * (0.85 + forestMask * 0.28);
    const p: InstancePlacement = {
      x,
      y: y - 0.85,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.86, 1.24),
      sz: s,
      colorHex: rng.pick(cedarTints),
    };

    if ((y > 125 && rng.chance(0.72)) || rng.chance(0.45)) cedarPlacements.push(p);
    else pinePlacements.push(p);
  }

  const forestMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
  });
  const cedarHandle = createShuffledInstancedMesh(
    buildLebanonCedarGeometry(),
    forestMat,
    cedarPlacements,
    rng,
    'lev-cedars',
    { castShadow: true, receiveShadow: false },
  );
  const pineHandle = createShuffledInstancedMesh(
    buildMedPineGeometry(),
    forestMat,
    pinePlacements,
    rng,
    'lev-pines',
    { castShadow: true, receiveShadow: false },
  );
  const oliveHandle = createShuffledInstancedMesh(
    buildOliveTreeGeometry(),
    forestMat,
    olivePlacements,
    rng,
    'lev-olive-groves',
    { castShadow: false, receiveShadow: false },
  );
  densityHandles.push(cedarHandle, pineHandle, oliveHandle);
  root.add(cedarHandle.mesh, pineHandle.mesh, oliveHandle.mesh);

  // 6. Zone 2 — Two Clustered Wadi Oasis Stone Villages + Spring Pools & Palms (2 draw calls)
  const wadiVillagePlacements: InstancePlacement[] = [];
  const oasisParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];

  for (const wv of WADI_VILLAGES) {
    const oY = sampleTerrainHeight(wv.oasisX, wv.oasisZ);
    // Turquoise oasis spring pool & green rim
    oasisParts.push(
      {
        geometry: new THREE.CylinderGeometry(20, 22, 1.4, 14),
        color: 0x2ca4a2,
        matrix: composePartMatrix(wv.oasisX, oY + 0.3, wv.oasisZ),
      },
      {
        geometry: new THREE.CylinderGeometry(28, 32, 1.0, 14),
        color: 0x628b48,
        matrix: composePartMatrix(wv.oasisX, oY - 0.1, wv.oasisZ),
      },
    );
    // Ring of oasis date palms
    for (let p = 0; p < 10; p++) {
      const a = (p / 10) * Math.PI * 2 + 0.2;
      const px = wv.oasisX + Math.cos(a) * 24;
      const pz = wv.oasisZ + Math.sin(a) * 24;
      const py = sampleTerrainHeight(px, pz);
      oasisParts.push(
        {
          geometry: new THREE.CylinderGeometry(0.55, 0.9, 10.5, 5),
          color: 0x7a5738,
          matrix: composePartMatrix(px, py + 5.2, pz, 0.08, a, 0.06),
        },
        {
          geometry: new THREE.ConeGeometry(4.8, 3.0, 6),
          color: 0x4b7d3b,
          matrix: composePartMatrix(px, py + 10.8, pz, Math.PI, a, 0),
        },
      );
    }

    // Tightly clustered mudbrick/stone village on the terrace overlooking the oasis spring
    for (let gx = -56; gx <= 56; gx += 16) {
      for (let gz = -64; gz <= 64; gz += 16) {
        if (Math.hypot(gx / 62, gz / 70) > 1.0) continue;
        if (Math.abs(gx) < 8 && Math.abs(gz) < 12) continue; // central village square
        if (rng.chance(0.22)) continue;

        const wx = wv.x + gx + rng.range(-1.8, 1.8);
        const wz = wv.z + gz + rng.range(-1.8, 1.8);
        const wy = sampleTerrainHeight(wx, wz);
        if (wy < 15) continue;

        wadiVillagePlacements.push({
          x: wx,
          y: wy - 1.2,
          z: wz,
          ry: (rng.chance(0.5) ? 0 : Math.PI / 2) + rng.range(-0.12, 0.12),
          sx: rng.range(10, 14),
          sy: rng.range(7.5, 12.5),
          sz: rng.range(10, 14),
          colorHex: rng.pick([0xffffff, 0xf2dfc0, 0xe8d0ad, 0xf7e6cb]),
        });
      }
    }
  }

  const wadiSpringsMesh = new THREE.Mesh(
    mergeColoredGeometries(oasisParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.04 }),
  );
  wadiSpringsMesh.name = 'lev-wadi-oases';
  wadiSpringsMesh.castShadow = true;
  wadiSpringsMesh.receiveShadow = true;
  wadiSpringsMesh.frustumCulled = false;
  root.add(wadiSpringsMesh);

  const wadiVillageHandle = createShuffledInstancedMesh(
    buildWadiStoneHouseGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: levantStuccoAtlas,
      roughness: 0.88,
      metalness: 0.02,
    }),
    wadiVillagePlacements,
    rng,
    'lev-wadi-villages',
    { castShadow: true, receiveShadow: true },
  );
  densityHandles.push(wadiVillageHandle);
  root.add(wadiVillageHandle.mesh);

  // 7. Zone 2 — ~340 Desert Scrub & Sandstone Outcrops (2 draw calls)
  const rockPlacements: InstancePlacement[] = [];
  const scrubPlacements: InstancePlacement[] = [];
  const desertTints = [0xffffff, 0xf5e5cc, 0xebd7b8, 0xf2dec0];

  let desertAttempts = 0;
  while (rockPlacements.length + scrubPlacements.length < 340 && desertAttempts < 2600) {
    desertAttempts++;
    const z = rng.range(-5200, -8650);
    const x = rng.range(-1400, 1400);
    if (Math.hypot(x - FORTRESS_X, z - FORTRESS_Z) < 165) continue;
    if (WADI_VILLAGES.some((wv) => Math.hypot(x - wv.x, z - wv.z) < 120)) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 20) continue;

    if (rng.chance(0.45)) {
      const s = rng.range(8, 22);
      rockPlacements.push({
        x,
        y: y - 1.5,
        z,
        ry: rng.range(0, Math.PI * 2),
        sx: s,
        sy: s * rng.range(0.7, 1.3),
        sz: s,
        colorHex: rng.pick(desertTints),
      });
    } else {
      const s = rng.range(3.2, 6.2);
      scrubPlacements.push({
        x,
        y: y - 0.3,
        z,
        ry: rng.range(0, Math.PI * 2),
        sx: s,
        sy: s,
        sz: s,
        colorHex: rng.pick(desertTints),
      });
    }
  }

  const desertMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.02,
  });
  const rockHandle = createShuffledInstancedMesh(
    buildSandstoneOutcropGeometry(),
    desertMat,
    rockPlacements,
    rng,
    'lev-sandstone-outcrops',
    { castShadow: true, receiveShadow: true },
  );
  const scrubHandle = createShuffledInstancedMesh(
    buildDesertScrubGeometry(),
    desertMat,
    scrubPlacements,
    rng,
    'lev-desert-scrub',
  );
  densityHandles.push(rockHandle, scrubHandle);
  root.add(rockHandle.mesh, scrubHandle.mesh);

  // 8. Point A Coastal Headland Marker / Harbor Watchtower (1 draw call)
  const headX = 240;
  const headZ = -1260;
  const headY = Math.max(8, sampleTerrainHeight(headX, headZ));
  const headlandMarker = new THREE.Mesh(
    mergeColoredGeometries([
      {
        geometry: new THREE.CylinderGeometry(5, 6.5, 18, 12),
        color: 0xf4efe6,
        matrix: composePartMatrix(headX, headY + 9, headZ),
      },
      {
        geometry: new THREE.ConeGeometry(6, 5, 12),
        color: 0x3b7ca8,
        matrix: composePartMatrix(headX, headY + 20.5, headZ),
      },
    ]),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.05 }),
  );
  headlandMarker.name = 'lev-headland-tower';
  headlandMarker.castShadow = true;
  headlandMarker.receiveShadow = true;
  root.add(headlandMarker);
  cylinders.push({
    x: headX,
    z: headZ,
    minY: headY - 2,
    maxY: headY + 23,
    radius: 7,
    surface: 'structure',
  });

  // 9. Point B Ancient Hilltop Stone Fortress & Desert Oasis (1 merged draw call + colliders)
  const fy = FORTRESS_PAD_Y;
  const fortParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [
    {
      geometry: new THREE.BoxGeometry(88, 10, 88),
      color: 0xb88b58,
      matrix: composePartMatrix(FORTRESS_X, fy + 3, FORTRESS_Z),
    },
    {
      geometry: new THREE.BoxGeometry(58, 16, 58),
      color: 0xd4a972,
      matrix: composePartMatrix(FORTRESS_X, fy + 13, FORTRESS_Z),
    },
    {
      geometry: new THREE.BoxGeometry(26, 12, 26),
      color: 0xdeb782,
      matrix: composePartMatrix(FORTRESS_X, fy + 21, FORTRESS_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(26, 26, 1.4, 16),
      color: 0x2ca6a4,
      matrix: composePartMatrix(FORTRESS_X + 68, fy + 0.4, FORTRESS_Z + 38),
    },
    {
      geometry: new THREE.CylinderGeometry(34, 38, 1.0, 16),
      color: 0x678f4a,
      matrix: composePartMatrix(FORTRESS_X + 68, fy - 0.1, FORTRESS_Z + 38),
    },
  ];
  for (const [ox, oz] of [
    [-29, -29],
    [29, -29],
    [-29, 29],
    [29, 29],
  ] as const) {
    fortParts.push({
      geometry: new THREE.BoxGeometry(12, 24, 12),
      color: 0xc99c66,
      matrix: composePartMatrix(FORTRESS_X + ox, fy + 14, FORTRESS_Z + oz),
    });
  }
  for (let p = 0; p < 8; p++) {
    const a = (p / 8) * Math.PI * 2 + 0.3;
    const px = FORTRESS_X + 68 + Math.cos(a) * 30;
    const pz = FORTRESS_Z + 38 + Math.sin(a) * 30;
    fortParts.push(
      {
        geometry: new THREE.CylinderGeometry(0.6, 1.0, 11, 6),
        color: 0x7a5738,
        matrix: composePartMatrix(px, fy + 5.5, pz, 0.08, a, 0.08),
      },
      {
        geometry: new THREE.ConeGeometry(5.2, 3.2, 7),
        color: 0x4b7d3b,
        matrix: composePartMatrix(px, fy + 11.4, pz, Math.PI, a, 0),
      },
    );
  }

  const fortressMesh = new THREE.Mesh(
    mergeColoredGeometries(fortParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04 }),
  );
  fortressMesh.name = 'lev-point-b-fortress';
  fortressMesh.castShadow = true;
  fortressMesh.receiveShadow = true;
  root.add(fortressMesh);

  boxes.push({
    minX: FORTRESS_X - 38,
    maxX: FORTRESS_X + 38,
    minY: fy - 2,
    maxY: fy + 27,
    minZ: FORTRESS_Z - 38,
    maxZ: FORTRESS_Z + 38,
    surface: 'structure',
  });

  // 10. Spawn & Point B Beacon (3 draw calls)
  const spawn: SpawnPoint = { position: { x: 0, y: 78, z: 0 }, yaw: 0 };
  const beacon: BeaconDef = {
    position: { x: FORTRESS_X, y: FORTRESS_PAD_Y + 46, z: FORTRESS_Z },
    radius: 95,
    minY: FORTRESS_PAD_Y + 6,
    maxY: FORTRESS_PAD_Y + 260,
    label: 'Desert Citadel & Oasis',
  };
  const beaconVisual = createBeaconVisual(beacon, 0xffd078, 0xfff8e2);
  root.add(beaconVisual.group);

  // 11. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 12. WorldQuery
  const getWaterLevel = (_x: number, z: number): number => {
    return z > -2550 ? 0 : -Infinity;
  };
  const getSurfaceType = (x: number, z: number): SurfaceType => {
    const t = corridorProgress(z);
    if (z > -2550 && sampleTerrainHeight(x, z) <= 0.15) return 'water';
    if (t >= 0.62) return 'sand';
    return 'ground';
  };
  const getZoneInfo = (x: number, z: number): ZoneInfo => {
    const progress = corridorProgress(z);
    const h = sampleTerrainHeight(x, z);
    const colorHex = z > -2550 && h <= 0.15 ? 0x269bb2 : sampleColorHex(x, z, h, 0.14);
    if (progress < 0.28) {
      return {
        zoneIndex: 0,
        zoneName: 'Mediterranean Coast',
        progress,
        terrainColorHex: colorHex,
      };
    }
    if (progress < 0.62) {
      return {
        zoneIndex: 1,
        zoneName: 'Cedar Mountain Ridge',
        progress,
        terrainColorHex: colorHex,
      };
    }
    return {
      zoneIndex: 2,
      zoneName: 'Inland Arid Plateau',
      progress,
      terrainColorHex: colorHex,
    };
  };

  const query = createWorldQuery({
    beacon,
    getTerrainHeight: sampleTerrainHeight,
    getWaterLevel,
    getSurfaceType,
    getZoneInfo,
    cylinders,
    boxes,
  });

  return {
    meta: NORTHERN_LEVANT_META,
    root,
    spawn,
    beacon,
    atmosphere: ATMOSPHERE_COAST,
    corridorHalfWidth: CORRIDOR_HALF_WIDTH,
    query,
    setDensityScale(scale: number): void {
      applyDensityScale(densityHandles, scale);
    },
    update(dt: number, flightState: Readonly<FlightState>, fog: THREE.Fog | null): void {
      sky.followPosition(flightState.position);
      const t = corridorProgress(flightState.position.z);
      sky.setLerpAtmosphere(ATMOSPHERE_COAST, ATMOSPHERE_DESERT, t, fog);
      beaconVisual.update(dt, flightState.position);
      skimFx.update(dt, flightState, query);
      // Gentle Mediterranean swell animation
      if (seaTex.map) {
        seaTex.map.offset.x = (seaTex.map.offset.x + dt * 0.022) % 1;
        seaTex.map.offset.y = (seaTex.map.offset.y + dt * 0.015) % 1;
      }
      if (seaTex.bumpMap) {
        seaTex.bumpMap.offset.x = (seaTex.bumpMap.offset.x + dt * 0.022) % 1;
        seaTex.bumpMap.offset.y = (seaTex.bumpMap.offset.y + dt * 0.015) % 1;
      }
    },
    createAmbientEntities(): WorldEntity[] {
      const entRng = new SeededRNG(SEED + 9001);
      const flocks: BirdFlockCenter[] = [
        { x: -120, y: 120, z: -1300, radius: 110 },
        { x: 180, y: 145, z: -2100, radius: 130 },
        { x: 40, y: 185, z: -3800, radius: 150 },
        { x: -140, y: 170, z: -5100, radius: 140 },
        { x: 90, y: 135, z: -7200, radius: 120 },
      ];
      return [
        createCloudLayerEntity(
          {
            id: 'lev-clouds',
            count: 50,
            minY: 295,
            maxY: 455,
            zMin: -9300,
            zMax: 600,
            halfX: 1950,
            colorHex: 0xfff6e6,
            opacity: 0.7,
            driftX: 4.0,
            driftZ: 0.8,
          },
          entRng,
        ),
        createSoaringBirdsEntity('lev-birds', flocks, entRng, 0xf7f2e6),
      ];
    },
    dispose(): void {
      skimFx.dispose();
      disposeObject3D(root);
    },
  };
}
