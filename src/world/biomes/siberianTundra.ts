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
import { clamp, fbm2D01, lerpHexColor, ridge2D, SeededRNG, smoothstep } from '../prng';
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
  createBaikalIceTexture,
  createBuildingAtlasTexture,
  createRoadAtlasTexture,
  createTerrainDetailTexture,
  createVegetationAtlasTexture,
  ROAD_STRIP_SIB,
} from '../proceduralTextures';
import { buildRoadNetworkMesh, PlazaSpec, RoadPoint, RoadSpec, smoothPath } from '../roads';
import { buildConiferTreeGeometry } from '../vegetation';
import { createBeaconVisual, createSkyDome } from '../skyAndBeacon';
import { createSkimFx } from '../skimFx';
import {
  ChimneyEmitter,
  createChimneySmokeEntity,
  createCloudLayerEntity,
} from '../ambientEntities';

const CORRIDOR_LENGTH = 8000;
const SEED = 224737;

export const SIBERIAN_TUNDRA_META: BiomeMeta = {
  id: 'siberian-tundra',
  title: 'Russian Tundra',
  subtitle: 'Frozen Lake Baikal, Siberian peaks & dawn taiga',
  lightingMood: 'Sub-Arctic Sunrise',
  corridorLengthM: CORRIDOR_LENGTH,
  paletteHex: ['#5c86b5', '#f0c6b4', '#a4cbe0', '#354f52'],
  terrainProfile: 'Frozen Lake & Alpine Pass',
  seed: SEED,
};

// v1.2 crisp sub-arctic dawn visibility revealing distant Baikal peaks & horizon
const ATMOSPHERE: AtmosphereConfig = {
  skyZenithHex: 0x5580b2,
  skyHorizonHex: 0xf2c8b4,
  sunGlowHex: 0xffe5ba,
  fogColorHex: 0xcddae8,
  fogNear: 1400,
  fogFar: 6600,
  sunDirection: { x: 0.64, y: 0.21, z: -0.74 },
  sunColorHex: 0xffe4ba,
  sunIntensity: 1.5,
  hemiSkyHex: 0xcaddf4,
  hemiGroundHex: 0x6b7c92,
  hemiIntensity: 0.82,
};

const OUTPOST_X = -110;
const OUTPOST_Z = -CORRIDOR_LENGTH;
const OUTPOST_PAD_Y = 24;

function eastShoreX(z: number): number {
  const passPinch = 210 * Math.exp(-Math.pow((z + 4850) / 1150, 2));
  return 280 + 165 * Math.sin(z * 0.00072) + 85 * Math.cos(z * 0.00165) - passPinch;
}

function westShoreX(z: number): number {
  const passPinch = 240 * Math.exp(-Math.pow((z + 4850) / 1150, 2));
  return -760 + 175 * Math.sin(z * 0.00062 + 1.1) + passPinch;
}

interface CoveVillageSite {
  readonly name: string;
  readonly z: number;
  readonly shoreX: number;
  readonly centerX: number;
  readonly lanes: number;
  readonly cabinsPerLane: number;
}

const COVE_VILLAGES: readonly CoveVillageSite[] = [
  {
    name: 'Listvyanka Cove',
    z: -20,
    shoreX: 165,
    centerX: 255,
    lanes: 4,
    cabinsPerLane: 12,
  },
  {
    name: 'Turka Taiga Cove',
    z: -1650,
    shoreX: eastShoreX(-1650),
    centerX: eastShoreX(-1650) + 108,
    lanes: 4,
    cabinsPerLane: 11,
  },
  {
    name: 'Olkhon Shelter Cove',
    z: -3150,
    shoreX: eastShoreX(-3150),
    centerX: eastShoreX(-3150) + 108,
    lanes: 4,
    cabinsPerLane: 12,
  },
  {
    name: 'Severobaikalsk Bay',
    z: -6300,
    shoreX: eastShoreX(-6300),
    centerX: eastShoreX(-6300) + 108,
    lanes: 4,
    cabinsPerLane: 12,
  },
];

/** Analytical terrain heightfield for frozen Lake Baikal & Siberian alpine peaks. */
function sampleTerrainHeight(x: number, z: number): number {
  const eShore = eastShoreX(z);
  const wShore = westShoreX(z);

  let h = -3.5; // beneath frozen lake surface

  if (x > eShore - 65) {
    const dEast = x - eShore;
    const landMask = smoothstep(-55, 65, dEast);
    const drift = (1 - smoothstep(10, 95, Math.abs(dEast))) * fbm2D01(x * 0.008, z * 0.008, SEED + 7, 2) * 3.2;
    const foothill = smoothstep(40, 420, dEast) * 32;
    const mtnMask = smoothstep(230, 1260, dEast);
    const alpineRidge = ridge2D(x * 0.00085, z * 0.00085, SEED + 17, 4);
    const alpineNoise = fbm2D01(x * 0.0014, z * 0.0014, SEED + 31, 4);
    const mtnH = mtnMask * (102 + alpineRidge * 165 + alpineNoise * 46);
    const shoreSlope = landMask * (6 + drift + foothill + mtnH);
    h = -3.5 * (1 - landMask) + shoreSlope;
  }

  if (x < wShore + 65) {
    const dWest = wShore - x;
    const landMask = smoothstep(-55, 65, dWest);
    const drift = (1 - smoothstep(10, 95, Math.abs(dWest))) * fbm2D01(x * 0.008, z * 0.008, SEED + 9, 2) * 3.0;
    const mtnMask = smoothstep(135, 1160, dWest);
    const alpineRidge = ridge2D(x * 0.0009, z * 0.0009, SEED + 43, 4);
    const alpineNoise = fbm2D01(x * 0.0015, z * 0.0015, SEED + 61, 4);
    const shoreSlope = landMask * (10 + drift + mtnMask * (112 + alpineRidge * 158 + alpineNoise * 42));
    h = Math.max(h, -3.5 * (1 - landMask) + shoreSlope);
  }

  // Gently terraced sheltered cove shelves for all 4 lakeside timber villages (y in [4, 20 m])
  for (let i = 0; i < COVE_VILLAGES.length; i++) {
    const cv = COVE_VILLAGES[i]!;
    const dist = Math.hypot((x - cv.centerX) * 0.65, (z - cv.z) * 0.48);
    if (dist < 260) {
      const shelf = 1 - smoothstep(125, 260, dist);
      const inlandFrac = clamp((x - cv.shoreX) / 185, 0, 1);
      const target = x > cv.shoreX + 8 ? 5.0 + inlandFrac * 13.5 : -2.6;
      h = h * (1 - shelf * 0.78) + target * (shelf * 0.78);
    }
  }

  // Rocky promontory for Point B Lighthouse & Research Outpost at (-110, -8000) -> 24 m flat pad
  const outpostDist = Math.hypot(x - OUTPOST_X, z - OUTPOST_Z);
  if (outpostDist < 340) {
    const rise = 1 - smoothstep(65, 320, outpostDist);
    const padFlat = 1 - smoothstep(48, 95, outpostDist);
    const raised = Math.max(h, -3 + rise * (OUTPOST_PAD_Y + 3));
    h = raised * (1 - padFlat) + OUTPOST_PAD_Y * padFlat;
  }

  return h;
}

function sampleColorHex(x: number, z: number, height: number, slope: number): number {
  if (height <= 0.3) {
    return 0x5c809a; // lakebed under ice
  }

  if (slope > 0.52) {
    return lerpHexColor(0x465260, 0x768594, smoothstep(0.52, 0.88, slope));
  }

  const snowPatch = fbm2D01(x * 0.0022, z * 0.0022, SEED + 89, 3);
  const forestMask = sampleForestDensity(x, z, SEED + 701);

  if (height < 28) {
    let col = lerpHexColor(0xd0e0ed, 0xedf3fa, smoothstep(0.22, 0.72, snowPatch));
    col = lerpHexColor(col, 0x95adb6, forestMask * 0.28);
    return col;
  }
  if (height > 125) {
    return lerpHexColor(0xe6eff8, 0xfaeee6, smoothstep(125, 225, height));
  }
  let col = lerpHexColor(0xd5e2ee, 0x62707e, smoothstep(0.28, 0.52, slope));
  col = lerpHexColor(col, 0xf0f6fc, snowPatch * 0.35);
  return col;
}

function buildPressureRidgeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 0.36, 0.26),
      color: 0xdcf0fc,
      matrix: composePartMatrix(0, 0.14, 0, 0.35, 0.1, 0.18),
    },
    {
      geometry: new THREE.BoxGeometry(0.74, 0.44, 0.22),
      color: 0xb0d9f0,
      matrix: composePartMatrix(0.32, 0.18, 0.12, -0.32, 0.4, -0.22),
    },
    {
      geometry: new THREE.BoxGeometry(0.62, 0.32, 0.2),
      color: 0xedf7ff,
      matrix: composePartMatrix(-0.35, 0.12, -0.1, 0.25, -0.3, 0.15),
    },
  ]);
}

/**
 * v1.2 Realistic Siberian Log Cabin (Izba):
 * Stone foundation plinth, horizontal log walls with projecting cross-notched corner ends,
 * wide overhanging snow-laden gabled roof with carved timber bargeboards, covered front porch
 * with support posts & pitched porch overhang, entry steps, and rustic stone chimney.
 */
function buildTimberCabinGeometry(): THREE.BufferGeometry {
  const roofPrism = new THREE.CylinderGeometry(6.3, 6.3, 12.6, 3);
  return mergeColoredGeometries([
    // Fieldstone foundation plinth (anchors cleanly on snowy slopes)
    {
      geometry: new THREE.BoxGeometry(11.0, 1.4, 8.8),
      color: 0x777d84,
      matrix: composePartMatrix(0, 0.2, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Main timber log walls
    {
      geometry: new THREE.BoxGeometry(10.5, 5.1, 8.2),
      color: 0xffffff,
      matrix: composePartMatrix(0, 3.2, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Cross-notched projecting corner log ends (distinctive Siberian izba silhouette)
    {
      geometry: new THREE.BoxGeometry(11.5, 4.9, 0.8),
      color: 0x6f4b32,
      matrix: composePartMatrix(0, 3.2, 3.9),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(11.5, 4.9, 0.8),
      color: 0x6f4b32,
      matrix: composePartMatrix(0, 3.2, -3.9),
      uvRect: ATLAS_WALL_UV,
    },
    // Wide overhanging snow-blanketed pitched gable roof
    {
      geometry: roofPrism,
      color: 0xffffff,
      matrix: composePartMatrix(0, 7.25, 0, Math.PI / 6, 0, Math.PI / 2, 0.72, 1.0, 1.08),
      uvRect: ATLAS_ROOF_UV,
    },
    // Timber ridge beam + gable eaves trim
    {
      geometry: new THREE.BoxGeometry(12.9, 0.45, 0.55),
      color: 0x5c3c26,
      matrix: composePartMatrix(0, 9.7, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Covered timber front porch deck + steps
    {
      geometry: new THREE.BoxGeometry(5.6, 0.8, 3.2),
      color: 0x7b5438,
      matrix: composePartMatrix(0, 0.9, 5.5),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(3.4, 0.45, 1.1),
      color: 0x8b6244,
      matrix: composePartMatrix(0, 0.45, 7.3),
      uvRect: ATLAS_WALL_UV,
    },
    // Twin porch support posts + pitched snow-dusted porch overhang roof
    {
      geometry: new THREE.BoxGeometry(0.45, 3.4, 0.45),
      color: 0x63412a,
      matrix: composePartMatrix(-2.3, 2.8, 6.7),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.45, 3.4, 0.45),
      color: 0x63412a,
      matrix: composePartMatrix(2.3, 2.8, 6.7),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(6.4, 0.55, 3.8),
      color: 0xf0f6fc,
      matrix: composePartMatrix(0, 4.7, 5.6, 0.24, 0, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Rustic stone chimney with snow cap
    {
      geometry: new THREE.BoxGeometry(1.6, 4.8, 1.6),
      color: 0x707880,
      matrix: composePartMatrix(2.8, 8.4, -1.6),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.9, 0.35, 1.9),
      color: 0xe6eff8,
      matrix: composePartMatrix(2.8, 10.9, -1.6),
      uvRect: ATLAS_ROOF_UV,
    },
  ]);
}

/**
 * v1.2 Siberian Timber Barn & Stacked-Firewood Shed:
 * Heavy-timber barn with steep snow-laden overhanging roof, double barn doors, and side lean-to
 * woodshed housing stacked split firewood.
 */
function buildTimberBarnGeometry(): THREE.BufferGeometry {
  const roofPrism = new THREE.CylinderGeometry(5.2, 5.2, 10.8, 3);
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(9.6, 1.0, 7.6),
      color: 0x6e757c,
      matrix: composePartMatrix(0, 0.1, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(9.2, 4.6, 7.2),
      color: 0xdecfc2,
      matrix: composePartMatrix(0, 2.7, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Wide snow-laden barn gable roof
    {
      geometry: roofPrism,
      color: 0xffffff,
      matrix: composePartMatrix(0, 6.2, 0, Math.PI / 6, 0, Math.PI / 2, 0.72, 1.0, 1.04),
      uvRect: ATLAS_ROOF_UV,
    },
    // Side lean-to woodshed shelter + firewood stack
    {
      geometry: new THREE.BoxGeometry(3.4, 2.2, 5.6),
      color: 0x8d6342,
      matrix: composePartMatrix(5.9, 1.4, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(4.2, 0.5, 6.4),
      color: 0xedf4fa,
      matrix: composePartMatrix(6.1, 3.0, 0, 0, 0, -0.28),
      uvRect: ATLAS_ROOF_UV,
    },
    // Double barn door trim
    {
      geometry: new THREE.BoxGeometry(3.4, 3.4, 0.35),
      color: 0x5c3c26,
      matrix: composePartMatrix(0, 2.1, 3.65),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

export function createSiberianTundraWorld(): BiomeWorld {
  const rng = new SeededRNG(SEED);
  const root = new THREE.Group();
  root.name = 'biome-siberian-tundra';

  const densityHandles: DensityHandle[] = [];
  const cylinders: ObstacleCylinder[] = [];
  const boxes: ObstacleBox[] = [];

  // 1. Sub-Arctic Sunrise Sky Dome (8600 m radius, 1 draw call)
  const sky = createSkyDome(ATMOSPHERE);
  root.add(sky.mesh);

  // 2. Smooth High-Res Chunked Terrain (1024x1024 snow grain detail + bump, receives shadows)
  const terrainTex = createTerrainDetailTexture('tundra', SEED + 101);
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'sib',
    {
      map: terrainTex.map,
      bumpMap: terrainTex.bumpMap,
      bumpScale: 0.52,
      roughness: 0.88,
      metalness: 0.03,
    },
  );
  root.add(terrain.group);

  // 3. Crystalline Frozen Lake Baikal Surface spanning full extended horizon (1 draw call)
  const iceTex = createBaikalIceTexture(SEED + 555);
  if (iceTex.map) iceTex.map.repeat.set(28, 46);
  if (iceTex.bumpMap) iceTex.bumpMap.repeat.set(28, 46);
  const iceGeom = new THREE.PlaneGeometry(5400, 12600, 1, 1);
  iceGeom.rotateX(-Math.PI / 2);
  const iceMat = new THREE.MeshStandardMaterial({
    color: iceTex.map ? 0xf2f9ff : 0x9bc4dc,
    map: iceTex.map,
    bumpMap: iceTex.bumpMap,
    bumpScale: 0.52,
    roughness: 0.26,
    metalness: 0.08,
    emissive: 0x1d3448,
    emissiveIntensity: 0.18,
  });
  const iceMesh = new THREE.Mesh(iceGeom, iceMat);
  iceMesh.name = 'sib-baikal-ice';
  iceMesh.position.set(-220, 0, -4600);
  iceMesh.receiveShadow = true;
  iceMesh.frustumCulled = false;
  root.add(iceMesh);

  // 4. Six Sculpted Rocky Baikal Islands merged into 1 draw call + colliders
  const islandSpecs: Array<{ x: number; z: number; r: number; h: number }> = [
    { x: -190, z: -1250, r: 42, h: 32 },
    { x: 40, z: -2500, r: 36, h: 28 },
    { x: -240, z: -3700, r: 48, h: 42 },
    { x: -95, z: -5050, r: 32, h: 26 },
    { x: -280, z: -6150, r: 46, h: 38 },
    { x: 85, z: -7150, r: 38, h: 34 },
  ];
  const islandParts: ColoredGeometryPart[] = [];
  for (const isl of islandSpecs) {
    islandParts.push(
      {
        geometry: new THREE.ConeGeometry(isl.r, isl.h, 9),
        color: 0x566270,
        matrix: composePartMatrix(isl.x, isl.h * 0.44, isl.z, 0, rng.range(0, 3), 0),
      },
      {
        geometry: new THREE.ConeGeometry(isl.r * 0.56, isl.h * 0.42, 9),
        color: 0xe8f1fa,
        matrix: composePartMatrix(isl.x, isl.h * 0.78, isl.z, 0, 0.4, 0),
      },
      {
        geometry: new THREE.DodecahedronGeometry(isl.r * 0.55, 1),
        color: 0x657282,
        matrix: composePartMatrix(isl.x + isl.r * 0.35, isl.h * 0.16, isl.z - isl.r * 0.2),
      },
    );
    cylinders.push({
      x: isl.x,
      z: isl.z,
      minY: -2,
      maxY: isl.h * 0.95,
      radius: isl.r * 0.75,
      surface: 'ground',
    });
  }
  const islandsMesh = new THREE.Mesh(
    mergeColoredGeometries(islandParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.04 }),
  );
  islandsMesh.name = 'sib-rocky-islands';
  islandsMesh.castShadow = true;
  islandsMesh.receiveShadow = true;
  islandsMesh.frustumCulled = false;
  root.add(islandsMesh);

  // 5. ~260 Instanced Ice Pressure Ridges across frozen Baikal (1 draw call)
  const ridgePlacements: InstancePlacement[] = [];
  let ridgeAttempts = 0;
  while (ridgePlacements.length < 260 && ridgeAttempts < 1800) {
    ridgeAttempts++;
    const z = rng.range(450, -8200);
    const eS = eastShoreX(z);
    const wS = westShoreX(z);
    const x = rng.range(wS + 75, eS - 75);
    if (sampleTerrainHeight(x, z) > -0.4) continue;
    if (Math.hypot(x - OUTPOST_X, z - OUTPOST_Z) < 220) continue;

    let nearIsland = false;
    for (const isl of islandSpecs) {
      if (Math.hypot(x - isl.x, z - isl.z) < isl.r + 35) {
        nearIsland = true;
        break;
      }
    }
    if (nearIsland) continue;

    ridgePlacements.push({
      x,
      y: 0.05,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: rng.range(14, 38),
      sy: rng.range(2.2, 6.5),
      sz: rng.range(8, 18),
      colorHex: rng.pick([0xffffff, 0xe8f5ff, 0xd8ecfa]),
    });
  }
  const ridgeHandle = createShuffledInstancedMesh(
    buildPressureRidgeGeometry(),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.08 }),
    ridgePlacements,
    rng,
    'sib-ice-ridges',
    { castShadow: true, receiveShadow: true },
  );
  densityHandles.push(ridgeHandle);
  root.add(ridgeHandle.mesh);

  // 6. Snow-Rutted & Packed Dirt Village Roads, Boardwalks & Taiga Forest Paths (1 draw call)
  const roads: RoadSpec[] = [];
  const plazas: PlazaSpec[] = [];

  // 6a. Long winding snow-rutted coastal dirt road linking all 4 east-shore cove villages
  const coastalRoadPts: RoadPoint[] = [];
  for (let z = 140; z >= -6540; z -= 140) {
    coastalRoadPts.push({
      x: eastShoreX(z) + 34 + Math.sin(z * 0.0032) * 10,
      z,
    });
  }
  roads.push({
    points: smoothPath(coastalRoadPts, 5),
    width: 7.8,
    strip: ROAD_STRIP_SIB.snowRut,
    tileLengthM: 18,
  });

  // 6b. Per-village timber dock boardwalk, snow-rutted lanes, turning square & forest logging path
  for (const cv of COVE_VILLAGES) {
    const halfSpan = ((cv.cabinsPerLane - 1) * 21) * 0.5;
    // Timber plank boardwalk leading from the lakeside dock up to the village turning square
    roads.push({
      points: [
        { x: cv.shoreX + 10, z: cv.z },
        { x: cv.shoreX + 54, z: cv.z },
      ],
      width: 5.5,
      strip: ROAD_STRIP_SIB.planks,
      tileLengthM: 10,
    });
    // Central cross road penetrating all terraced cabin lanes
    roads.push({
      points: [
        { x: cv.shoreX + 34, z: cv.z },
        { x: cv.shoreX + 52 + cv.lanes * 30, z: cv.z },
      ],
      width: 7.5,
      strip: ROAD_STRIP_SIB.snowRut,
      tileLengthM: 16,
    });
    // Packed dirt & snow-rutted terraced village lanes between rows of timber cabins
    for (let lane = 0; lane < cv.lanes; lane++) {
      const roadX = cv.shoreX + 36 + lane * 30;
      roads.push({
        points: [
          { x: roadX, z: cv.z - halfSpan - 18 },
          { x: roadX, z: cv.z + halfSpan + 18 },
        ],
        width: lane === 0 ? 7.2 : 6.0,
        strip: lane % 2 === 0 ? ROAD_STRIP_SIB.snowRut : ROAD_STRIP_SIB.dirt,
        tileLengthM: 15,
      });
    }
    // Snowy forest logging / trapper trail climbing from the back of the village into the taiga
    const backX = cv.shoreX + 46 + cv.lanes * 30;
    roads.push({
      points: smoothPath(
        [
          { x: backX - 14, z: cv.z },
          { x: backX + 70, z: cv.z - 55 },
          { x: backX + 160, z: cv.z - 120 },
          { x: backX + 250, z: cv.z - 70 },
          { x: backX + 340, z: cv.z - 160 },
        ],
        6,
      ),
      width: 5.2,
      strip: ROAD_STRIP_SIB.snowPath,
      tileLengthM: 14,
    });
    plazas.push({ x: cv.shoreX + 48, z: cv.z, radius: 15, strip: ROAD_STRIP_SIB.dirt, tileM: 12 });
  }

  // Point B Outpost winter access track & courtyard
  plazas.push({ x: OUTPOST_X, z: OUTPOST_Z, radius: 40, strip: ROAD_STRIP_SIB.snowRut, tileM: 14 });
  roads.push({
    points: smoothPath(
      [
        { x: OUTPOST_X, z: OUTPOST_Z + 38 },
        { x: OUTPOST_X + 24, z: OUTPOST_Z + 105 },
        { x: OUTPOST_X + 42, z: OUTPOST_Z + 165 },
      ],
      6,
    ),
    width: 6.5,
    strip: ROAD_STRIP_SIB.snowRut,
    tileLengthM: 15,
  });

  const sibRoadTex = createRoadAtlasTexture('tundra', SEED + 777);
  const roadNetworkMesh = buildRoadNetworkMesh(roads, plazas, sampleTerrainHeight, {
    name: 'sib-road-network',
    map: sibRoadTex.map,
    bumpMap: sibRoadTex.bumpMap,
    bumpScale: 0.6,
    roughness: 0.9,
    fallbackHex: 0x9c8e80,
    skip: (x, z) => sampleTerrainHeight(x, z) < 0.8,
    stepM: 8,
  });
  root.add(roadNetworkMesh);

  // 7. Four Fuller Sheltered Cove Timber Villages (~145-175 cabins, barns, sheds, docks & smoke)
  const cabinPlacements: InstancePlacement[] = [];
  const barnPlacements: InstancePlacement[] = [];
  const chimneys: ChimneyEmitter[] = [];
  const villageInfraParts: ColoredGeometryPart[] = [];

  for (const cv of COVE_VILLAGES) {
    // 7a. Wooden lakeside dock / jetty extending onto Lake Baikal ice + boathouse + woodpile
    const dockX = cv.shoreX - 10;
    villageInfraParts.push(
      {
        geometry: new THREE.BoxGeometry(52, 1.4, 7.5),
        color: 0x6e4b32,
        matrix: composePartMatrix(dockX, 1.2, cv.z),
      },
      {
        geometry: new THREE.BoxGeometry(10, 1.4, 24),
        color: 0x7a5439,
        matrix: composePartMatrix(dockX - 24, 1.2, cv.z),
      },
      {
        geometry: new THREE.BoxGeometry(12, 5.2, 10),
        color: 0x734d33,
        matrix: composePartMatrix(cv.shoreX + 20, 4.2, cv.z + 18),
      },
      {
        geometry: new THREE.ConeGeometry(8.5, 3.2, 4),
        color: 0xeaf2f8,
        matrix: composePartMatrix(cv.shoreX + 20, 8.2, cv.z + 18, 0, Math.PI / 4, 0),
      },
    );
    for (let px = -24; px <= 16; px += 10) {
      villageInfraParts.push(
        {
          geometry: new THREE.CylinderGeometry(0.45, 0.5, 3.2, 6),
          color: 0x4b3222,
          matrix: composePartMatrix(dockX + px, 0.6, cv.z - 3.2),
        },
        {
          geometry: new THREE.CylinderGeometry(0.45, 0.5, 3.2, 6),
          color: 0x4b3222,
          matrix: composePartMatrix(dockX + px, 0.6, cv.z + 3.2),
        },
      );
    }

    // 7b. Structured lakeside lanes of log cabins + barns & woodsheds flanking the village dirt roads
    for (let lane = 0; lane < cv.lanes; lane++) {
      // Houses sit 14 m east of each lane's dirt road (road at shoreX + 36 + lane * 30)
      const laneX = cv.shoreX + 50 + lane * 30;
      const halfSpan = ((cv.cabinsPerLane - 1) * 21) * 0.5;

      // Wooden post-and-rail fence lines bordering each cabin row
      villageInfraParts.push({
        geometry: new THREE.BoxGeometry(0.6, 1.5, halfSpan * 1.92),
        color: 0x694a33,
        matrix: composePartMatrix(laneX - 9.5, Math.max(4, sampleTerrainHeight(laneX - 9.5, cv.z)) + 0.6, cv.z),
      });

      for (let slot = 0; slot < cv.cabinsPerLane; slot++) {
        const lz = cv.z - halfSpan + slot * 21;
        // Leave central dock-approach road & village square completely clear
        if (Math.abs(lz - cv.z) < 11) continue;

        const cx = laneX + rng.range(-2.2, 2.2);
        const cz = lz + rng.range(-1.8, 1.8);
        const cy = sampleTerrainHeight(cx, cz);
        if (cy < 2.2 || cy > 44) continue;

        const s = rng.range(0.92, 1.16);
        const ry = -Math.PI / 2 + rng.range(-0.14, 0.14);

        // Mix of cozy Siberian log cabins (~74%) and timber barns/woodsheds (~26%, mostly on outer lanes)
        const isBarn = (lane >= cv.lanes - 1 && slot % 2 === 1) || (lane > 0 && slot % 4 === 3);
        if (isBarn) {
          barnPlacements.push({
            x: cx,
            y: cy - 0.55,
            z: cz,
            ry,
            sx: s,
            sy: s,
            sz: s,
            colorHex: rng.pick([0xffffff, 0xf2e7dc, 0xe8ded2]),
          });
        } else {
          cabinPlacements.push({
            x: cx,
            y: cy - 0.55,
            z: cz,
            ry,
            sx: s,
            sy: s,
            sz: s,
            colorHex: rng.pick([0xffffff, 0xf7efe6, 0xeee5dc]),
          });

          if ((slot + lane) % 2 === 0 || cv.z === -20) {
            chimneys.push({ x: cx, y: cy + 10.6 * s, z: cz });
          }
        }
      }
    }
  }

  const villageInfraMesh = new THREE.Mesh(
    mergeColoredGeometries(villageInfraParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.03 }),
  );
  villageInfraMesh.name = 'sib-cove-docks';
  villageInfraMesh.castShadow = true;
  villageInfraMesh.receiveShadow = true;
  villageInfraMesh.frustumCulled = false;
  root.add(villageInfraMesh);

  const timberAtlas = createBuildingAtlasTexture('timber', 'snow-timber', SEED + 401);
  const timberMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: timberAtlas,
    roughness: 0.84,
    metalness: 0.03,
  });
  const cabinHandle = createShuffledInstancedMesh(
    buildTimberCabinGeometry(),
    timberMat,
    cabinPlacements,
    rng,
    'sib-timber-cabins',
    { castShadow: true, receiveShadow: true },
  );
  const barnHandle = createShuffledInstancedMesh(
    buildTimberBarnGeometry(),
    timberMat,
    barnPlacements,
    rng,
    'sib-timber-barns',
    { castShadow: true, receiveShadow: true },
  );
  densityHandles.push(cabinHandle, barnHandle);
  root.add(cabinHandle.mesh, barnHandle.mesh);

  // 8. Doubled Tree Density: Continuous Multi-Octave Siberian Taiga Forest (~14,200 trees, 3 draw calls)
  const sprucePlacements: InstancePlacement[] = [];
  const snowPinePlacements: InstancePlacement[] = [];
  const larchPlacements: InstancePlacement[] = [];
  const pineTints = [0xffffff, 0xf2f7fc, 0xe8f1f8, 0xf7f2ec, 0xeef4fa];

  let pineAttempts = 0;
  const targetTaigaTrees = 14200;
  while (
    sprucePlacements.length + snowPinePlacements.length + larchPlacements.length < targetTaigaTrees &&
    pineAttempts < 96000
  ) {
    pineAttempts++;
    const z = rng.range(1050, -9100);
    const onEast = rng.chance(0.66);
    const u = rng.next();
    const offset = 24 + Math.pow(u, 1.2) * (onEast ? 1950 : 1750);
    const x = onEast ? eastShoreX(z) + offset : westShoreX(z) - offset;

    if (Math.hypot(x - OUTPOST_X, z - OUTPOST_Z) < 128) continue;

    // Keep coastal snow-rutted village road clear
    if (onEast && z < 160 && z > -6560 && Math.abs(x - (eastShoreX(z) + 34 + Math.sin(z * 0.0032) * 10)) < 11) {
      continue;
    }

    // Keep all 4 sheltered cove villages clear of forest overgrowth
    let inVillage = false;
    for (let i = 0; i < COVE_VILLAGES.length; i++) {
      const cv = COVE_VILLAGES[i]!;
      if (Math.hypot((x - cv.centerX) * 0.78, (z - cv.z) * 0.58) < 138) {
        inVillage = true;
        break;
      }
    }
    if (inVillage) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 2.5 || y > 152) continue;

    const treelineFade = 1 - smoothstep(116, 152, y);
    if (rng.next() > treelineFade) continue;

    // Smooth multi-octave forest mask creates lush continuous boreal woodlands + frozen clearings
    const forestMask = sampleForestDensity(x, z, SEED + 701);
    if (forestMask < 0.08 || rng.next() > 0.18 + forestMask * 0.82) continue;

    const s = rng.range(3.6, 8.2) * (0.85 + forestMask * 0.26);
    const p: InstancePlacement = {
      x,
      y: y - 0.55,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.86, 1.32),
      sz: s,
      colorHex: rng.pick(pineTints),
    };

    const pick = rng.next();
    if (pick < 0.44) sprucePlacements.push(p);
    else if (pick < 0.78) snowPinePlacements.push(p);
    else larchPlacements.push(p);
  }

  const vegAtlas = createVegetationAtlasTexture('taiga', SEED + 805);
  const taigaMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: vegAtlas,
    roughness: 0.89,
    metalness: 0.0,
  });

  const spruceGeom = buildConiferTreeGeometry({
    seed: SEED + 51,
    barkHex: 0x4f3829,
    foliageHex: [0x223e3b, 0x2b4c47, 0x365b55],
    whorls: 7,
    height: 4.9,
    baseRadius: 1.15,
    bareTrunk: 0.14,
    snowHex: 0xe2edf8,
    radial: 5,
  });
  const snowPineGeom = buildConiferTreeGeometry({
    seed: SEED + 52,
    barkHex: 0x523b2c,
    foliageHex: [0x2b4844, 0x375954, 0x426660],
    whorls: 6,
    height: 4.2,
    baseRadius: 1.08,
    bareTrunk: 0.18,
    snowHex: 0xe8f2fc,
    radial: 5,
  });
  const larchGeom = buildConiferTreeGeometry({
    seed: SEED + 53,
    barkHex: 0x594232,
    foliageHex: [0x53665b, 0x7c8a7e, 0x99a395],
    whorls: 6,
    height: 4.4,
    baseRadius: 0.96,
    bareTrunk: 0.16,
    snowHex: 0xedf3f9,
    radial: 5,
  });

  const spruceHandles = createSpatialChunkedInstancedMesh(spruceGeom, taigaMat, sprucePlacements, rng, 'sib-taiga-spruce', {
    castShadow: true,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 4,
  });
  const snowPineHandles = createSpatialChunkedInstancedMesh(snowPineGeom, taigaMat, snowPinePlacements, rng, 'sib-taiga-pine', {
    castShadow: true,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 4,
  });
  const larchHandles = createSpatialChunkedInstancedMesh(larchGeom, taigaMat, larchPlacements, rng, 'sib-taiga-larch', {
    castShadow: false,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 3,
  });
  for (const h of [...spruceHandles, ...snowPineHandles, ...larchHandles]) {
    densityHandles.push(h);
    root.add(h.mesh);
  }

  // 9. Point B Lakeside Lighthouse & Research Outpost (2 draw calls: structure + glowing lantern)
  const oy = OUTPOST_PAD_Y;
  const outpostParts: ColoredGeometryPart[] = [
    {
      geometry: new THREE.CylinderGeometry(38, 46, 6, 12),
      color: 0x8e99a4,
      matrix: composePartMatrix(OUTPOST_X, oy + 1, OUTPOST_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(4.4, 5.8, 7, 14),
      color: 0xf2f4f7,
      matrix: composePartMatrix(OUTPOST_X, oy + 7.5, OUTPOST_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(3.8, 4.4, 7, 14),
      color: 0xc94238,
      matrix: composePartMatrix(OUTPOST_X, oy + 14.5, OUTPOST_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(3.3, 3.8, 6, 14),
      color: 0xf2f4f7,
      matrix: composePartMatrix(OUTPOST_X, oy + 21, OUTPOST_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(4.4, 4.4, 1.2, 14),
      color: 0x3b454f,
      matrix: composePartMatrix(OUTPOST_X, oy + 24.4, OUTPOST_Z),
    },
    {
      geometry: new THREE.ConeGeometry(3.8, 3.6, 14),
      color: 0xc94238,
      matrix: composePartMatrix(OUTPOST_X, oy + 29.8, OUTPOST_Z),
    },
    {
      geometry: new THREE.BoxGeometry(16, 6.5, 11),
      color: 0xd9e3ec,
      matrix: composePartMatrix(OUTPOST_X + 20, oy + 6.5, OUTPOST_Z + 12, 0, 0.35, 0),
    },
    {
      geometry: new THREE.BoxGeometry(17, 1.4, 12),
      color: 0x3f6b8c,
      matrix: composePartMatrix(OUTPOST_X + 20, oy + 10.2, OUTPOST_Z + 12, 0, 0.35, 0),
    },
    {
      geometry: new THREE.BoxGeometry(13, 6, 9),
      color: 0xe6a64c,
      matrix: composePartMatrix(OUTPOST_X - 18, oy + 6.2, OUTPOST_Z + 14, 0, -0.4, 0),
    },
  ];
  const outpostMesh = new THREE.Mesh(
    mergeColoredGeometries(outpostParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.08 }),
  );
  outpostMesh.name = 'sib-point-b-outpost';
  outpostMesh.castShadow = true;
  outpostMesh.receiveShadow = true;
  root.add(outpostMesh);

  const lanternMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(3.1, 3.1, 3.4, 14),
    new THREE.MeshBasicMaterial({ color: 0xffe49c }),
  );
  lanternMesh.name = 'sib-lighthouse-lantern';
  lanternMesh.position.set(OUTPOST_X, oy + 26.6, OUTPOST_Z);
  root.add(lanternMesh);

  cylinders.push({
    x: OUTPOST_X,
    z: OUTPOST_Z,
    minY: oy - 2,
    maxY: oy + 31,
    radius: 7.5,
    surface: 'structure',
  });
  boxes.push({
    minX: OUTPOST_X - 30,
    maxX: OUTPOST_X + 32,
    minY: oy - 2,
    maxY: oy + 12,
    minZ: OUTPOST_Z - 26,
    maxZ: OUTPOST_Z + 28,
    surface: 'structure',
  });

  // 10. Spawn & Point B Beacon (3 draw calls)
  const spawn: SpawnPoint = { position: { x: 160, y: 74, z: 0 }, yaw: 0 };
  const beacon: BeaconDef = {
    position: { x: OUTPOST_X, y: OUTPOST_PAD_Y + 44, z: OUTPOST_Z },
    radius: 95,
    minY: OUTPOST_PAD_Y + 6,
    maxY: OUTPOST_PAD_Y + 260,
    label: 'Baikal Research Outpost',
  };
  const beaconVisual = createBeaconVisual(beacon, 0xffc870, 0xfff6dc);
  root.add(beaconVisual.group);

  // 11. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 12. WorldQuery
  const getWaterLevel = (_x: number, _z: number): number => 0;
  const getSurfaceType = (x: number, z: number): SurfaceType => {
    return sampleTerrainHeight(x, z) <= 0.15 ? 'ice' : 'ground';
  };
  const getZoneInfo = (x: number, z: number): ZoneInfo => {
    const progress = clamp(-z / CORRIDOR_LENGTH, 0, 1);
    const h = sampleTerrainHeight(x, z);
    const colorHex = sampleColorHex(x, z, h, 0.15);
    if (progress < 0.35) {
      return { zoneIndex: 0, zoneName: 'Frozen Baikal Shore', progress, terrainColorHex: colorHex };
    }
    if (progress < 0.72) {
      return { zoneIndex: 1, zoneName: 'Siberian Alpine Pass', progress, terrainColorHex: colorHex };
    }
    return { zoneIndex: 2, zoneName: 'Northern Taiga Outpost', progress, terrainColorHex: colorHex };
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
    meta: SIBERIAN_TUNDRA_META,
    root,
    spawn,
    beacon,
    atmosphere: ATMOSPHERE,
    corridorHalfWidth: CORRIDOR_HALF_WIDTH,
    query,
    setDensityScale(scale: number): void {
      applyDensityScale(densityHandles, scale);
    },
    update(dt: number, flightState: Readonly<FlightState>, _fog: THREE.Fog | null): void {
      sky.followPosition(flightState.position);
      beaconVisual.update(dt, flightState.position);
      skimFx.update(dt, flightState, query);
    },
    createAmbientEntities(): WorldEntity[] {
      const entRng = new SeededRNG(SEED + 9001);
      return [
        createCloudLayerEntity(
          {
            id: 'sib-clouds',
            count: 58,
            minY: 295,
            maxY: 455,
            zMin: -9800,
            zMax: 1000,
            halfX: 3200,
            colorHex: 0xffe4d9,
            opacity: 0.72,
            driftX: 2.8,
            driftZ: 1.5,
          },
          entRng,
        ),
        createChimneySmokeEntity('sib-chimney-smoke', chimneys, entRng),
      ];
    },
    dispose(): void {
      skimFx.dispose();
      disposeObject3D(root);
    },
  };
}
