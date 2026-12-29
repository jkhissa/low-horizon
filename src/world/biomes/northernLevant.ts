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
  ColoredGeometryPart,
  composePartMatrix,
  createShuffledInstancedMesh,
  createSpatialChunkedInstancedMesh,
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
  createRoadAtlasTexture,
  createTerrainDetailTexture,
  createVegetationAtlasTexture,
  createWaterRippleTexture,
  ROAD_STRIP_LEV,
} from '../proceduralTextures';
import { buildRoadNetworkMesh, PlazaSpec, RoadPoint, RoadSpec, smoothPath } from '../roads';
import { buildBroadleafTreeGeometry, buildShrubGeometry, buildUmbrellaTreeGeometry } from '../vegetation';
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

// v1.2 sweeping view distance across turquoise coast, cedar mountain range & arid plateau
const ATMOSPHERE_COAST: AtmosphereConfig = {
  skyZenithHex: 0x3582ca,
  skyHorizonHex: 0xb0ddf4,
  sunGlowHex: 0xfff2cc,
  fogColorHex: 0xc8e4f5,
  fogNear: 1600,
  fogFar: 7400,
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
  fogNear: 1350,
  fogFar: 6200,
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
    radiusX: 136,
    radiusZ: 112,
  },
  {
    name: 'Tyre Promontory',
    x: -360,
    z: -1640,
    harborX: -320,
    harborZ: -1420,
    harborYaw: 0.25,
    padY: 22,
    radiusX: 134,
    radiusZ: 108,
  },
  {
    name: 'Batroun Terrace',
    x: 520,
    z: -1960,
    harborX: 460,
    harborZ: -1720,
    harborYaw: -0.32,
    padY: 28,
    radiusX: 142,
    radiusZ: 114,
  },
  {
    name: 'Latakia Overlook',
    x: -145,
    z: -2140,
    harborX: -120,
    harborZ: -1880,
    harborYaw: 0.12,
    padY: 32,
    radiusX: 138,
    radiusZ: 112,
  },
];

/** Three clustered desert oasis stone villages perched above the inland canyon wadi. */
const WADI_VILLAGES: readonly { x: number; z: number; oasisX: number; oasisZ: number }[] = [
  { x: -195, z: -5720, oasisX: -105, oasisZ: -5720 },
  { x: 245, z: -6320, oasisX: 155, oasisZ: -6320 },
  { x: -265, z: -7360, oasisX: -175, oasisZ: -7360 },
];

/** Normalized corridor progress t in [0, 1] along -Z. */
function corridorProgress(z: number): number {
  return clamp(-z / CORRIDOR_LENGTH, 0, 1);
}

/** Mountain pass centerline in Zone 1. */
function passCenterX(z: number): number {
  return 160 * Math.sin(z * 0.0009);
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

  const coastWave = 0.032 * Math.sin(x * 0.0022) + 0.018 * Math.cos(x * 0.0055);
  const landStart = 0.11 + coastWave;

  // Zone 0: Sea bed -> coastal headlands (0..45 m)
  const headlandMask = smoothstep(landStart - 0.02, landStart + 0.12, t);
  const coastNoise = fbm2D01(x * 0.0022, z * 0.0022, SEED + 13, 3);
  const coastH = -6 * (1 - headlandMask) + headlandMask * (6 + coastNoise * 36);

  // Zone 1: Coastal mountain range (peaks around t = 0.45)
  const ridgeBand = smoothstep(0.24, 0.43, t) * (1 - smoothstep(0.49, 0.67, t));
  const distPass = Math.abs(x - passCenterX(z));
  const flankFactor = smoothstep(95, 580, distPass);
  const ridgeDetail = ridge2D(x * 0.00095, z * 0.00095, SEED + 29, 3);
  const rawRidge = 92 + flankFactor * (68 + ridgeDetail * 70) + ridgeDetail * 24;
  const terracedRidge = rawRidge - (rawRidge % 14) * 0.18;

  // Zone 2: Inland arid plateau (55..108 m) with stratified sandstone canyon wadi
  const plateauMask = smoothstep(0.54, 0.7, t);
  const desertHills = fbm2D01(x * 0.0011, z * 0.0011, SEED + 59, 4);
  const mesaDetail = fbm2D(x * 0.0032, z * 0.0032, SEED + 73, 3) * 12;
  const wadiDist = Math.abs(x - wadiCenterX(z));
  const wadiCarve = (1 - smoothstep(38, 165, wadiDist)) * 26;
  const rawPlateau = 64 + desertHills * 44 + mesaDetail - wadiCarve;
  const stratifiedPlateau = rawPlateau - (Math.max(0, rawPlateau) % 12) * 0.14;
  const plateauH = plateauMask * stratifiedPlateau;

  let h = coastH * (1 - plateauMask) + plateauH;
  h = Math.max(h, coastH * (1 - ridgeBand) + terracedRidge * ridgeBand);
  h = h * (1 - ridgeBand * 0.85) + terracedRidge * (ridgeBand * 0.85);

  // Sculpt elevated rocky promontories under the 4 curated coastal towns (strictly y >= 14 m on town terrace)
  for (let i = 0; i < COASTAL_TOWNS.length; i++) {
    const town = COASTAL_TOWNS[i]!;
    const d = Math.hypot((x - town.x) / (town.radiusX * 1.48), (z - town.z) / (town.radiusZ * 1.48));
    if (d < 1.35) {
      const lift = 1 - smoothstep(0.55, 1.35, d);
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

  const coastRock = lerpHexColor(0xd8ceb2, 0xc7bc9d, n);
  const coastGreen = lerpHexColor(0x5e824d, 0x829b60, n);
  const beachCol = lerpHexColor(0xe6d7ae, 0xd9c598, n);
  const colCoast = lerpHexColor(
    beachCol,
    lerpHexColor(coastGreen, coastRock, smoothstep(0.28, 0.56, slope)),
    smoothstep(5.0, 9.5, height),
  );

  const cedarForest = lerpHexColor(0x2e4e34, 0x486b46, n);
  const limestone = lerpHexColor(0xbfb8a8, 0xdad2c2, n);
  let colRidge = lerpHexColor(cedarForest, limestone, smoothstep(0.32, 0.62, slope));
  colRidge = lerpHexColor(colRidge, 0x25422a, forestMask * 0.4 * (1 - smoothstep(0.3, 0.55, slope)));
  if (height > 188) {
    colRidge = lerpHexColor(colRidge, 0xded7c8, smoothstep(188, 228, height));
  }

  const ochreBase = lerpHexColor(0xd5a76b, 0xe2bc7f, n);
  const sandstone = lerpHexColor(0xb57644, 0xc98a55, n);
  let colDesert = lerpHexColor(ochreBase, sandstone, smoothstep(0.24, 0.55, slope));
  for (let i = 0; i < WADI_VILLAGES.length; i++) {
    const wv = WADI_VILLAGES[i]!;
    const od = Math.hypot(x - wv.oasisX, z - wv.oasisZ);
    if (od < 76) {
      colDesert = lerpHexColor(colDesert, 0x628a46, 1 - smoothstep(26, 74, od));
    }
  }

  const toRidge = smoothstep(0.22, 0.36, t);
  const toDesert = smoothstep(0.56, 0.72, t);
  const col01 = lerpHexColor(colCoast, colRidge, toRidge);
  return lerpHexColor(col01, colDesert, toDesert);
}

/**
 * v1.2 Levantine Terracotta-Roofed Coastal Villa:
 * Stone terrace foundation plinth, main stucco body, arched stone loggia porch, projecting wooden
 * balcony, wide overhanging hipped terracotta roof with eaves trim, and terracotta chimney.
 */
function buildLevantTerracottaVillaGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    // Dressed limestone hillside foundation plinth
    {
      geometry: new THREE.BoxGeometry(1.06, 0.28, 1.06),
      color: 0xd8c8ac,
      matrix: composePartMatrix(0, 0.08, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Main limestone/stucco villa body
    {
      geometry: new THREE.BoxGeometry(1.0, 0.78, 0.96),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.58, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Front arched loggia colonnade terrace + wooden balcony
    {
      geometry: new THREE.BoxGeometry(0.76, 0.08, 0.24),
      color: 0xe6dac4,
      matrix: composePartMatrix(0, 0.44, 0.58),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.1, 0.42, 0.1),
      color: 0xefe3ce,
      matrix: composePartMatrix(-0.3, 0.22, 0.64),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.1, 0.42, 0.1),
      color: 0xefe3ce,
      matrix: composePartMatrix(0.3, 0.22, 0.64),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.72, 0.08, 0.04),
      color: 0x734e35,
      matrix: composePartMatrix(0, 0.52, 0.68),
      uvRect: ATLAS_ROOF_UV,
    },
    // Overhanging wooden eaves band
    {
      geometry: new THREE.BoxGeometry(1.14, 0.06, 1.12),
      color: 0x855c3f,
      matrix: composePartMatrix(0, 0.99, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Overhanging hipped terracotta roof
    {
      geometry: new THREE.ConeGeometry(0.86, 0.42, 4),
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.22, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Terracotta chimney pot
    {
      geometry: new THREE.BoxGeometry(0.14, 0.28, 0.14),
      color: 0xc2704e,
      matrix: composePartMatrix(0.24, 1.32, -0.22),
      uvRect: ATLAS_ROOF_UV,
    },
  ]);
}

/**
 * v1.2 Whitewashed Levantine Courtyard House:
 * Stepped two-tier Mediterranean massing, roof parapet walls, shaded wooden pergola trellis,
 * cobalt-blue dome with finial, and arched side terrace buttress.
 */
function buildLevantStuccoHouseGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    // Stone terrace plinth
    {
      geometry: new THREE.BoxGeometry(1.06, 0.24, 1.06),
      color: 0xd9cbb2,
      matrix: composePartMatrix(0, 0.08, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Lower main courtyard house mass
    {
      geometry: new THREE.BoxGeometry(1.0, 0.72, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.52, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Raised crenellated parapet cornice
    {
      geometry: new THREE.BoxGeometry(1.06, 0.12, 1.06),
      color: 0xefe5d4,
      matrix: composePartMatrix(0, 0.93, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Stepped upper rooftop pavilion
    {
      geometry: new THREE.BoxGeometry(0.56, 0.34, 0.56),
      color: 0xfaf4e8,
      matrix: composePartMatrix(-0.14, 1.12, -0.14),
      uvRect: ATLAS_WALL_UV,
    },
    // Cobalt Mediterranean dome atop the pavilion
    {
      geometry: new THREE.SphereGeometry(0.26, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2),
      color: 0x3b7ea8,
      matrix: composePartMatrix(-0.14, 1.29, -0.14),
      uvRect: ATLAS_WALL_UV,
      softNormals: true,
    },
    // Shaded timber pergola over the open roof terrace
    {
      geometry: new THREE.BoxGeometry(0.42, 0.04, 0.42),
      color: 0x7c5438,
      matrix: composePartMatrix(0.22, 1.22, 0.22),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.05, 0.26, 0.05),
      color: 0x6f4a30,
      matrix: composePartMatrix(0.38, 1.08, 0.38),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.05, 0.26, 0.05),
      color: 0x6f4a30,
      matrix: composePartMatrix(0.38, 1.08, 0.06),
      uvRect: ATLAS_ROOF_UV,
    },
    // Exterior arched stairway / terrace wing
    {
      geometry: new THREE.BoxGeometry(0.22, 0.52, 0.48),
      color: 0xe8dcc6,
      matrix: composePartMatrix(0.58, 0.32, 0.12),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

/**
 * v1.2 Wadi Oasis Sandstone & Mudbrick Courtyard House:
 * Battered sandstone plinth, two-level stepped mudbrick massing, projecting cedar vigas (roof beams),
 * arched entrance portico, earthen dome, and wind-catcher parapet.
 */
function buildWadiStoneHouseGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.06, 0.22, 1.06),
      color: 0xd0b082,
      matrix: composePartMatrix(0, 0.07, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.0, 0.68, 1.0),
      color: 0xe8d0a8,
      matrix: composePartMatrix(0, 0.48, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Roof parapet + projecting wooden roof-beam fascia
    {
      geometry: new THREE.BoxGeometry(1.06, 0.11, 1.06),
      color: 0xd7b88a,
      matrix: composePartMatrix(0, 0.86, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.14, 0.04, 0.1),
      color: 0x6b4b32,
      matrix: composePartMatrix(0, 0.8, 0.3),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.14, 0.04, 0.1),
      color: 0x6b4b32,
      matrix: composePartMatrix(0, 0.8, -0.3),
      uvRect: ATLAS_ROOF_UV,
    },
    // Upper courtyard wind-catcher room + earthen dome
    {
      geometry: new THREE.BoxGeometry(0.52, 0.3, 0.52),
      color: 0xeed8b4,
      matrix: composePartMatrix(0.14, 1.04, -0.14),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.SphereGeometry(0.28, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2),
      color: 0xdec296,
      matrix: composePartMatrix(-0.14, 0.91, 0.14),
      uvRect: ATLAS_WALL_UV,
      softNormals: true,
    },
    // Shaded entrance portico
    {
      geometry: new THREE.BoxGeometry(0.46, 0.42, 0.22),
      color: 0xd8ba8c,
      matrix: composePartMatrix(0, 0.26, 0.58),
      uvRect: ATLAS_WALL_UV,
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

export function createNorthernLevantWorld(): BiomeWorld {
  const rng = new SeededRNG(SEED);
  const root = new THREE.Group();
  root.name = 'biome-northern-levant';

  const densityHandles: DensityHandle[] = [];
  const cylinders: ObstacleCylinder[] = [];
  const boxes: ObstacleBox[] = [];

  // 1. Dynamic Coastal-to-Desert Sky Dome (8600 m radius, 1 draw call)
  const sky = createSkyDome(ATMOSPHERE_COAST);
  root.add(sky.mesh);

  // 2. Smooth High-Res Chunked Terrain (1024x1024 detail + bump, receives shadows)
  const terrainTex = createTerrainDetailTexture('levant', SEED + 101);
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'lev',
    {
      map: terrainTex.map,
      bumpMap: terrainTex.bumpMap,
      bumpScale: 0.72,
      roughness: 0.93,
      metalness: 0.02,
    },
  );
  root.add(terrain.group);

  // 3. Living Turquoise Mediterranean Sea spanning the full 8.8 km coastal vista (1 draw call)
  const seaTex = createWaterRippleTexture('sea', SEED + 202, 64, 34);
  const seaGeom = new THREE.PlaneGeometry(9200, 4800, 1, 1);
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
  seaMesh.position.set(0, 0, -400);
  seaMesh.receiveShadow = true;
  seaMesh.frustumCulled = false;
  root.add(seaMesh);

  // 4. Stone Coastal Town Streets, Harbor Lanes & Winding Inland Dirt Roads (1 draw call)
  const roads: RoadSpec[] = [];
  const plazas: PlazaSpec[] = [];

  for (const town of COASTAL_TOWNS) {
    const cosH = Math.cos(town.harborYaw);
    const sinH = Math.sin(town.harborYaw);
    const toTown = (lx: number, lz: number): RoadPoint => ({
      x: town.x + lx * cosH + lz * sinH,
      z: town.z - lx * sinH + lz * cosH,
    });

    // Main stone-paved coastal town cross-avenues & terraced contour lanes
    roads.push(
      {
        points: [toTown(-town.radiusX * 0.96, 0), toTown(town.radiusX * 0.96, 0)],
        width: 9.5,
        strip: ROAD_STRIP_LEV.stone,
        tileLengthM: 18,
      },
      {
        points: [toTown(0, -town.radiusZ * 0.96), toTown(0, town.radiusZ * 0.96)],
        width: 9.5,
        strip: ROAD_STRIP_LEV.stone,
        tileLengthM: 18,
      },
      // Two parallel hillside contour lanes
      {
        points: [toTown(-town.radiusX * 0.8, -town.radiusZ * 0.48), toTown(town.radiusX * 0.8, -town.radiusZ * 0.48)],
        width: 6.5,
        strip: ROAD_STRIP_LEV.stone,
        tileLengthM: 14,
      },
      {
        points: [toTown(-town.radiusX * 0.8, town.radiusZ * 0.48), toTown(town.radiusX * 0.8, town.radiusZ * 0.48)],
        width: 6.5,
        strip: ROAD_STRIP_LEV.stone,
        tileLengthM: 14,
      },
      // Stepped harbor approach lane descending from hilltop square to stone harbor quay
      {
        points: smoothPath(
          [
            { x: town.x, z: town.z },
            { x: (town.x + town.harborX) * 0.5 + 18, z: (town.z + town.harborZ) * 0.5 },
            { x: town.harborX, z: town.harborZ - 14 },
          ],
          6,
        ),
        width: 8.5,
        strip: ROAD_STRIP_LEV.harbor,
        tileLengthM: 16,
      },
    );

    // Central stone-paved market plaza inside each headland town
    plazas.push({
      x: town.x,
      z: town.z,
      radius: 17,
      strip: ROAD_STRIP_LEV.harbor,
      tileM: 12,
    });

    // Olive grove farm dirt track looping behind the elevated hillside town
    roads.push({
      points: smoothPath(
        [
          toTown(-town.radiusX * 0.95, 0),
          toTown(-town.radiusX * 1.35, -town.radiusZ * 0.9),
          toTown(0, -town.radiusZ * 1.45),
          toTown(town.radiusX * 1.35, -town.radiusZ * 0.9),
          toTown(town.radiusX * 0.95, 0),
        ],
        6,
      ),
      width: 5.5,
      strip: ROAD_STRIP_LEV.gravel,
      tileLengthM: 14,
    });
  }

  // Winding compacted dirt coastal road connecting all 4 coastal headland towns
  roads.push({
    points: smoothPath(
      [
        { x: COASTAL_TOWNS[1]!.x, z: COASTAL_TOWNS[1]!.z }, // Tyre
        { x: -245, z: -1890 },
        { x: COASTAL_TOWNS[3]!.x, z: COASTAL_TOWNS[3]!.z }, // Latakia
        { x: 65, z: -1820 },
        { x: COASTAL_TOWNS[0]!.x, z: COASTAL_TOWNS[0]!.z }, // Byblos
        { x: 400, z: -1710 },
        { x: COASTAL_TOWNS[2]!.x, z: COASTAL_TOWNS[2]!.z }, // Batroun
      ],
      8,
    ),
    width: 8.5,
    strip: ROAD_STRIP_LEV.dirt,
    tileLengthM: 18,
  });

  // Winding compacted dirt mountain-pass road climbing over the Cedar Mountain Ridge into Zone 2
  const passTrackPts: RoadPoint[] = [
    { x: COASTAL_TOWNS[3]!.x, z: COASTAL_TOWNS[3]!.z },
    { x: -45, z: -2450 },
  ];
  for (let z = -2750; z >= -5450; z -= 300) {
    passTrackPts.push({
      x: passCenterX(z) + Math.sin(z * 0.0042) * 52,
      z,
    });
  }
  passTrackPts.push(
    { x: WADI_VILLAGES[0]!.x, z: WADI_VILLAGES[0]!.z },
    { x: 40, z: -6020 },
    { x: WADI_VILLAGES[1]!.x, z: WADI_VILLAGES[1]!.z },
    { x: 10, z: -6840 },
    { x: WADI_VILLAGES[2]!.x, z: WADI_VILLAGES[2]!.z },
    { x: -130, z: -7880 },
    { x: FORTRESS_X, z: FORTRESS_Z + 52 },
  );
  roads.push({
    points: smoothPath(passTrackPts, 7),
    width: 8.0,
    strip: ROAD_STRIP_LEV.dirt,
    tileLengthM: 18,
  });

  // Inland Wadi Oasis village lanes & plazas around each spring pool
  for (const wv of WADI_VILLAGES) {
    roads.push(
      {
        points: [
          { x: wv.x - 78, z: wv.z },
          { x: wv.x + 78, z: wv.z },
        ],
        width: 7.5,
        strip: ROAD_STRIP_LEV.dirt,
        tileLengthM: 16,
      },
      {
        points: [
          { x: wv.x, z: wv.z - 80 },
          { x: wv.x, z: wv.z + 80 },
        ],
        width: 7.5,
        strip: ROAD_STRIP_LEV.dirt,
        tileLengthM: 16,
      },
      {
        points: [
          { x: wv.x, z: wv.z },
          { x: wv.oasisX + (wv.x > wv.oasisX ? 28 : -28), z: wv.oasisZ },
        ],
        width: 7.0,
        strip: ROAD_STRIP_LEV.gravel,
        tileLengthM: 15,
      },
    );
    plazas.push({ x: wv.x, z: wv.z, radius: 15, strip: ROAD_STRIP_LEV.gravel, tileM: 12 });
  }
  plazas.push({ x: FORTRESS_X, z: FORTRESS_Z, radius: 66, strip: ROAD_STRIP_LEV.stone, tileM: 16 });

  const levRoadTex = createRoadAtlasTexture('levant', SEED + 777);
  const roadNetworkMesh = buildRoadNetworkMesh(roads, plazas, sampleTerrainHeight, {
    name: 'lev-road-network',
    map: levRoadTex.map,
    bumpMap: levRoadTex.bumpMap,
    bumpScale: 0.65,
    roughness: 0.92,
    fallbackHex: 0xb6966e,
    skip: (x, z) => sampleTerrainHeight(x, z) < 1.2,
    stepM: 8,
  });
  root.add(roadNetworkMesh);

  // 5. Four Denser Coastal Harbor / Headland & Hillside Terrace Towns
  // HARD INVARIANT: ZERO buildings on the beach (strictly y >= 8 m; we enforce wy >= 10.5 m!).
  const harborParts: ColoredGeometryPart[] = [];
  const coastalTerracotta: InstancePlacement[] = [];
  const coastalStucco: InstancePlacement[] = [];
  const olivePlacements: InstancePlacement[] = [];
  const warmStuccoTints = [0xffffff, 0xfaf3e6, 0xf2e8d8, 0xfceee0, 0xeee4d2];

  for (let tIdx = 0; tIdx < COASTAL_TOWNS.length; tIdx++) {
    const town = COASTAL_TOWNS[tIdx]!;

    // 5a. Stone Harbor Quay, Breakwater Pier & Harbor Tower at the headland foot
    const cosH = Math.cos(town.harborYaw);
    const sinH = Math.sin(town.harborYaw);
    const hMat = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number): THREE.Matrix4 => {
      const wx = town.harborX + lx * cosH + lz * sinH;
      const wz = town.harborZ - lx * sinH + lz * cosH;
      return composePartMatrix(wx, ly, wz, 0, town.harborYaw, 0, sx, sy, sz);
    };

    harborParts.push(
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xcab99b,
        matrix: hMat(0, 1.4, 0, 78, 4.2, 16),
      },
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xbfa987,
        matrix: hMat(-34, 1.2, 34, 11, 3.6, 68),
      },
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xc8b596,
        matrix: hMat(-10, 1.2, 66, 50, 3.6, 10),
      },
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xd4c3a6,
        matrix: hMat(18, 1.1, 22, 8, 3.2, 36),
      },
    );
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

    // 5b. Denser tightly clustered hillside terrace towns aligned to stone town streets (strictly wy >= 10.5 m!)
    const stepX = 12.6;
    const stepZ = 12.6;
    for (let gx = -town.radiusX; gx <= town.radiusX; gx += stepX) {
      for (let gz = -town.radiusZ; gz <= town.radiusZ; gz += stepZ) {
        const normDist = Math.hypot(gx / town.radiusX, gz / town.radiusZ);
        if (normDist > 1.02) continue;

        // Keep central town stone avenues & market plaza visibly clear
        if (Math.hypot(gx, gz) < 18) continue;
        if (Math.abs(gx) < 7.5 || Math.abs(gz) < 7.5) continue;
        // Narrow stepped hillside contour lanes
        if (Math.abs(Math.abs(gz) - town.radiusZ * 0.48) < 5.0) continue;
        if (normDist > 0.78 && rng.chance(0.35)) continue;

        const jx = gx + rng.range(-1.6, 1.6);
        const jz = gz + rng.range(-1.6, 1.6);
        const wx = town.x + jx * cosH + jz * sinH;
        const wz = town.z - jx * sinH + jz * cosH;
        const wy = sampleTerrainHeight(wx, wz);

        // HARD INVARIANT: strictly elevated headland/hillside terrain (ZERO buildings on beach y < 8 m!)
        if (wy < 10.5 || wy > 64) continue;
        if (Math.hypot(wx - 240, wz + 1260) < 28) continue; // keep Point A headland tower clear

        const sx = rng.range(9.6, 13.6);
        const sy = rng.range(8.5, 15.8);
        const sz = rng.range(9.6, 13.4);
        const p: InstancePlacement = {
          x: wx,
          y: wy - 1.2,
          z: wz,
          ry: town.harborYaw + (rng.chance(0.5) ? 0 : Math.PI / 2) + rng.range(-0.08, 0.08),
          sx,
          sy,
          sz,
          colorHex: rng.pick(warmStuccoTints),
        };

        if (rng.chance(0.55)) coastalTerracotta.push(p);
        else coastalStucco.push(p);
      }
    }

    // 5c. Expanded terraced hillside olive groves ringing each coastal town (~1,360 olive trees total)
    for (let ring = 0; ring < 380; ring++) {
      const ang = rng.range(0, Math.PI * 2);
      const distR = rng.range(1.06, 2.55);
      const ox = town.x + Math.cos(ang) * town.radiusX * distR;
      const oz = town.z + Math.sin(ang) * town.radiusZ * distR;
      const oy = sampleTerrainHeight(ox, oz);
      if (oy < 9.5 || oy > 84) continue;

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

  // 6. Zone 1 — Doubled Tree Density: Lebanon Cedar & Mediterranean Umbrella Pine Forest (~13,800 trees total)
  const cedarPlacements: InstancePlacement[] = [];
  const pinePlacements: InstancePlacement[] = [];
  const cedarTints = [0xffffff, 0xedf5e8, 0xe4eedf, 0xf2f0dc, 0xe6f0e4];

  let treeAttempts = 0;
  const targetMountainTrees = 12600;
  while (cedarPlacements.length + pinePlacements.length < targetMountainTrees && treeAttempts < 88000) {
    treeAttempts++;
    const z = rng.range(-1960, -5620);
    const x = rng.range(-2350, 2350);

    // Keep immediate town terraces & pass dirt road clear of tall mountain pines
    let insideTown = false;
    for (let i = 0; i < COASTAL_TOWNS.length; i++) {
      const town = COASTAL_TOWNS[i]!;
      if (Math.hypot(x - town.x, z - town.z) < 152) {
        insideTown = true;
        break;
      }
    }
    if (insideTown) continue;
    const roadX = passCenterX(z) + Math.sin(z * 0.0042) * 52;
    if (z < -2650 && z > -5500 && Math.abs(x - roadX) < 12) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 22 || y > 218) continue;

    const dhx = (sampleTerrainHeight(x + 10, z) - sampleTerrainHeight(x - 10, z)) / 20;
    const dhz = (sampleTerrainHeight(x, z + 10) - sampleTerrainHeight(x, z - 10)) / 20;
    if (Math.hypot(dhx, dhz) > 0.74) continue;

    // Smooth multi-octave forest mask forms lush continuous woodlands with alpine clearings
    const forestMask = sampleForestDensity(x, z, SEED + 613);
    if (forestMask < 0.08 || rng.next() > 0.16 + forestMask * 0.84) continue;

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

    if ((y > 120 && rng.chance(0.72)) || rng.chance(0.46)) cedarPlacements.push(p);
    else pinePlacements.push(p);
  }

  const vegAtlas = createVegetationAtlasTexture('mediterranean', SEED + 605);
  const forestMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: vegAtlas,
    roughness: 0.89,
    metalness: 0.0,
  });

  const cedarGeom = buildUmbrellaTreeGeometry({
    seed: SEED + 41,
    barkHex: 0x5c4330,
    foliageHex: [0x264830, 0x31593a, 0x3d6a45, 0x2a5034],
    tiers: 3,
    height: 3.5,
    spread: 1.7,
  });
  const medPineGeom = buildUmbrellaTreeGeometry({
    seed: SEED + 42,
    barkHex: 0x6b4d37,
    foliageHex: [0x2e5436, 0x3d6742, 0x48744a],
    tiers: 2,
    height: 3.2,
    spread: 1.45,
  });
  const oliveGeom = buildBroadleafTreeGeometry({
    seed: SEED + 43,
    barkHex: 0x6b5844,
    foliageHex: [0x6d8252, 0x849866, 0x5f7447, 0x8ea172],
    lobes: 6,
    trunkHeight: 1.0,
    crownRadius: 0.96,
    branches: 3,
    gnarl: 0.14,
  });

  const cedarHandles = createSpatialChunkedInstancedMesh(cedarGeom, forestMat, cedarPlacements, rng, 'lev-cedars', {
    castShadow: true,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 4,
  });
  const pineHandles = createSpatialChunkedInstancedMesh(medPineGeom, forestMat, pinePlacements, rng, 'lev-pines', {
    castShadow: true,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 4,
  });
  const oliveHandles = createSpatialChunkedInstancedMesh(oliveGeom, forestMat, olivePlacements, rng, 'lev-olive-groves', {
    castShadow: false,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 2,
  });
  for (const h of [...cedarHandles, ...pineHandles, ...oliveHandles]) {
    densityHandles.push(h);
    root.add(h.mesh);
  }

  // 7. Zone 2 — Three Fuller Clustered Wadi Oasis Stone Villages + Spring Pools & Palms (2 draw calls)
  const wadiVillagePlacements: InstancePlacement[] = [];
  const oasisParts: ColoredGeometryPart[] = [];

  for (const wv of WADI_VILLAGES) {
    const oY = sampleTerrainHeight(wv.oasisX, wv.oasisZ);
    oasisParts.push(
      {
        geometry: new THREE.CylinderGeometry(20, 22, 1.4, 14),
        color: 0x2ca4a2,
        matrix: composePartMatrix(wv.oasisX, oY + 0.3, wv.oasisZ),
      },
      {
        geometry: new THREE.CylinderGeometry(29, 34, 1.0, 14),
        color: 0x628b48,
        matrix: composePartMatrix(wv.oasisX, oY - 0.1, wv.oasisZ),
      },
    );
    for (let p = 0; p < 12; p++) {
      const a = (p / 12) * Math.PI * 2 + 0.2;
      const px = wv.oasisX + Math.cos(a) * 25;
      const pz = wv.oasisZ + Math.sin(a) * 25;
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

    // Denser mudbrick/stone village clustered around the central cross-lanes & village square
    for (let gx = -76; gx <= 76; gx += 13.5) {
      for (let gz = -78; gz <= 78; gz += 13.5) {
        if (Math.hypot(gx / 80, gz / 84) > 1.0) continue;
        if (Math.hypot(gx, gz) < 16) continue; // central village plaza
        if (Math.abs(gx) < 6.5 || Math.abs(gz) < 6.5) continue; // village dirt lanes
        if (rng.chance(0.18)) continue;

        const wx = wv.x + gx + rng.range(-1.5, 1.5);
        const wz = wv.z + gz + rng.range(-1.5, 1.5);
        if (Math.hypot(wx - wv.oasisX, wz - wv.oasisZ) < 34) continue;
        const wy = sampleTerrainHeight(wx, wz);
        if (wy < 15) continue;

        wadiVillagePlacements.push({
          x: wx,
          y: wy - 1.1,
          z: wz,
          ry: (rng.chance(0.5) ? 0 : Math.PI / 2) + rng.range(-0.1, 0.1),
          sx: rng.range(9.5, 13.5),
          sy: rng.range(7.5, 13.0),
          sz: rng.range(9.5, 13.5),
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

  // 8. Zone 2 — ~420 Desert Scrub & Sandstone Outcrops (2 draw calls)
  const rockPlacements: InstancePlacement[] = [];
  const scrubPlacements: InstancePlacement[] = [];
  const desertTints = [0xffffff, 0xf5e5cc, 0xebd7b8, 0xf2dec0];

  let desertAttempts = 0;
  while (rockPlacements.length + scrubPlacements.length < 420 && desertAttempts < 3200) {
    desertAttempts++;
    const z = rng.range(-5200, -8850);
    const x = rng.range(-1800, 1800);
    if (Math.hypot(x - FORTRESS_X, z - FORTRESS_Z) < 165) continue;
    if (WADI_VILLAGES.some((wv) => Math.hypot(x - wv.x, z - wv.z) < 130)) continue;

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

  const rockHandle = createShuffledInstancedMesh(
    buildSandstoneOutcropGeometry(),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.02 }),
    rockPlacements,
    rng,
    'lev-sandstone-outcrops',
    { castShadow: true, receiveShadow: true },
  );
  const scrubHandle = createShuffledInstancedMesh(
    buildShrubGeometry(SEED + 44, 0x735b42, [0x8c8754, 0x9e925b, 0x7c7e4c], 5),
    forestMat,
    scrubPlacements,
    rng,
    'lev-desert-scrub',
  );
  densityHandles.push(rockHandle, scrubHandle);
  root.add(rockHandle.mesh, scrubHandle.mesh);

  // 9. Point A Coastal Headland Marker / Harbor Watchtower (1 draw call)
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

  // 10. Point B Ancient Hilltop Stone Fortress & Desert Oasis (1 merged draw call + colliders)
  const fy = FORTRESS_PAD_Y;
  const fortParts: ColoredGeometryPart[] = [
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

  // 11. Spawn & Point B Beacon (3 draw calls)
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

  // 12. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 13. WorldQuery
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
            count: 60,
            minY: 300,
            maxY: 465,
            zMin: -10200,
            zMax: 1000,
            halfX: 3300,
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
