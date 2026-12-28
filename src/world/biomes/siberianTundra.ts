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
  createBaikalIceTexture,
  createBuildingAtlasTexture,
  createTerrainDetailTexture,
} from '../proceduralTextures';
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

const ATMOSPHERE: AtmosphereConfig = {
  skyZenithHex: 0x5580b2,
  skyHorizonHex: 0xf2c8b4,
  sunGlowHex: 0xffe5ba,
  fogColorHex: 0xcddae8,
  fogNear: 1150,
  fogFar: 3950,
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
    centerX: 235,
    lanes: 3,
    cabinsPerLane: 6,
  },
  {
    name: 'Olkhon Shelter Cove',
    z: -3150,
    shoreX: eastShoreX(-3150),
    centerX: eastShoreX(-3150) + 92,
    lanes: 2,
    cabinsPerLane: 7,
  },
  {
    name: 'Severobaikalsk Bay',
    z: -6300,
    shoreX: eastShoreX(-6300),
    centerX: eastShoreX(-6300) + 88,
    lanes: 2,
    cabinsPerLane: 7,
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

  // Gently terraced sheltered cove shelves for all 3 lakeside timber villages (y in [4, 18 m])
  for (let i = 0; i < COVE_VILLAGES.length; i++) {
    const cv = COVE_VILLAGES[i]!;
    const dist = Math.hypot((x - cv.centerX) * 0.72, (z - cv.z) * 0.58);
    if (dist < 220) {
      const shelf = 1 - smoothstep(95, 220, dist);
      const inlandFrac = clamp((x - cv.shoreX) / 145, 0, 1);
      const target = x > cv.shoreX + 8 ? 5.2 + inlandFrac * 11.5 : -2.6;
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

  // Exposed dark Siberian granite cliffs
  if (slope > 0.52) {
    return lerpHexColor(0x465260, 0x768594, smoothstep(0.52, 0.88, slope));
  }

  const snowPatch = fbm2D01(x * 0.0022, z * 0.0022, SEED + 89, 3);
  const forestMask = sampleForestDensity(x, z, SEED + 701);

  if (height < 28) {
    // Wind-drifted lakeside snow & subtle mossy pine-needle taiga floor
    let col = lerpHexColor(0xd0e0ed, 0xedf3fa, smoothstep(0.22, 0.72, snowPatch));
    col = lerpHexColor(col, 0x9ab0b8, forestMask * 0.25);
    return col;
  }
  if (height > 125) {
    // High alpine dawn-rose sunlit snowcaps
    return lerpHexColor(0xe6eff8, 0xfaeee6, smoothstep(125, 225, height));
  }
  // Mid-elevation snow-dusted ridges
  let col = lerpHexColor(0xd5e2ee, 0x62707e, smoothstep(0.28, 0.52, slope));
  col = lerpHexColor(col, 0xf0f6fc, snowPatch * 0.35);
  return col;
}

function buildSiberianSpruceGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.15, 0.26, 1.5, 5, 1, true),
      color: 0x4f3829,
      matrix: composePartMatrix(0, 0.75, 0),
    },
    {
      geometry: new THREE.ConeGeometry(1.18, 2.3, 6, 1, true),
      color: 0x24403d,
      matrix: composePartMatrix(0, 2.1, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.96, 2.1, 6, 1, true),
      color: 0x2d4e4a,
      matrix: composePartMatrix(0, 3.35, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.72, 1.75, 6, 1, true),
      color: 0x395e58,
      matrix: composePartMatrix(0, 4.45, 0),
    },
    {
      // Snow-laden upper crown
      geometry: new THREE.ConeGeometry(0.55, 1.35, 6, 1, true),
      color: 0xe2edf8,
      matrix: composePartMatrix(0, 5.15, 0),
    },
  ]);
}

function buildSnowPineGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.14, 0.22, 1.3, 5, 1, true),
      color: 0x523b2c,
      matrix: composePartMatrix(0, 0.65, 0),
    },
    {
      geometry: new THREE.ConeGeometry(1.1, 1.9, 6, 1, true),
      color: 0x2d4a46,
      matrix: composePartMatrix(0, 1.75, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.88, 1.7, 6, 1, true),
      color: 0x3a5b56,
      matrix: composePartMatrix(0, 2.75, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.68, 1.35, 6, 1, true),
      color: 0xe6f0fa,
      matrix: composePartMatrix(0, 3.65, 0),
    },
  ]);
}

function buildFrostLarchGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.12, 0.2, 1.4, 5, 1, true),
      color: 0x594232,
      matrix: composePartMatrix(0, 0.7, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.95, 2.2, 5, 1, true),
      color: 0x53665b,
      matrix: composePartMatrix(0, 2.0, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.72, 1.8, 5, 1, true),
      color: 0x99a395,
      matrix: composePartMatrix(0, 3.25, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.5, 1.25, 5, 1, true),
      color: 0xecf2f8,
      matrix: composePartMatrix(0, 4.15, 0),
    },
  ]);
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

/** Textured Siberian log cabin with carved warm-lit windows, snow-blanketed gabled roof, porch & chimney. */
function buildTimberCabinGeometry(): THREE.BufferGeometry {
  const roofPrism = new THREE.CylinderGeometry(5.6, 5.6, 11.4, 3);
  return mergeColoredGeometries([
    // Log walls using procedural Siberian timber facade atlas
    {
      geometry: new THREE.BoxGeometry(10.5, 5.2, 8.2),
      color: 0xffffff,
      matrix: composePartMatrix(0, 2.6, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Snow-blanketed pitched gable roof
    {
      geometry: roofPrism,
      color: 0xffffff,
      matrix: composePartMatrix(0, 6.45, 0, Math.PI / 6, 0, Math.PI / 2, 0.72, 1.0, 1.04),
      uvRect: ATLAS_ROOF_UV,
    },
    // Timber front porch overhang
    {
      geometry: new THREE.BoxGeometry(4.2, 2.6, 2.4),
      color: 0x865d3f,
      matrix: composePartMatrix(0, 1.3, 5.0),
      uvRect: ATLAS_WALL_UV,
    },
    // Stone chimney
    {
      geometry: new THREE.BoxGeometry(1.5, 4.4, 1.5),
      color: 0x6f767d,
      matrix: composePartMatrix(2.8, 7.6, -1.5),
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

  // 1. Sub-Arctic Sunrise Sky Dome (1 draw call)
  const sky = createSkyDome(ATMOSPHERE);
  root.add(sky.mesh);

  // 2. Smooth High-Res Chunked Terrain (144x48/chunk, snow grain detail + bump, receives shadows)
  const terrainTex = createTerrainDetailTexture('tundra', SEED + 101);
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'sib',
    {
      map: terrainTex.map,
      bumpMap: terrainTex.bumpMap,
      bumpScale: 0.5,
      roughness: 0.88,
      metalness: 0.03,
    },
  );
  root.add(terrain.group);

  // 3. Crystalline Frozen Lake Baikal Surface w/ Multi-Layered Fracture Texture (1 draw call)
  const iceTex = createBaikalIceTexture(SEED + 555);
  const iceGeom = new THREE.PlaneGeometry(3200, 10200, 1, 1);
  iceGeom.rotateX(-Math.PI / 2);
  const iceMat = new THREE.MeshStandardMaterial({
    color: iceTex.map ? 0xf2f9ff : 0x9bc4dc,
    map: iceTex.map,
    bumpMap: iceTex.bumpMap,
    bumpScale: 0.5,
    roughness: 0.26,
    metalness: 0.08,
    emissive: 0x1d3448,
    emissiveIntensity: 0.18,
  });
  const iceMesh = new THREE.Mesh(iceGeom, iceMat);
  iceMesh.name = 'sib-baikal-ice';
  iceMesh.position.set(-220, 0, -4300);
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
  const islandParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];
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

  // 5. ~240 Instanced Ice Pressure Ridges across frozen Baikal (1 draw call)
  const ridgePlacements: InstancePlacement[] = [];
  let ridgeAttempts = 0;
  while (ridgePlacements.length < 240 && ridgeAttempts < 1600) {
    ridgeAttempts++;
    const z = rng.range(250, -7800);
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

  // 6. Three Human-Planned Sheltered Cove Timber Villages (Docks, Lanes, Fences, Cabins & Smoke)
  const cabinPlacements: InstancePlacement[] = [];
  const chimneys: ChimneyEmitter[] = [];
  const villageInfraParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];

  for (const cv of COVE_VILLAGES) {
    // 6a. Wooden lakeside dock / jetty extending onto Lake Baikal ice + boathouse
    const dockX = cv.shoreX - 10;
    villageInfraParts.push(
      // Main timber jetty pier
      {
        geometry: new THREE.BoxGeometry(52, 1.4, 7.5),
        color: 0x6e4b32,
        matrix: composePartMatrix(dockX, 1.2, cv.z),
      },
      // Cross-T dock head
      {
        geometry: new THREE.BoxGeometry(10, 1.4, 24),
        color: 0x7a5439,
        matrix: composePartMatrix(dockX - 24, 1.2, cv.z),
      },
      // Lakeside wooden boathouse shed at dock root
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
    // Wooden dock pilings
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

    // 6b. Structured lakeside lanes of clustered log cabins facing the lake
    for (let lane = 0; lane < cv.lanes; lane++) {
      const laneX = cv.shoreX + 46 + lane * 34;
      const halfSpan = ((cv.cabinsPerLane - 1) * 24) * 0.5;

      // Wooden fence lines running along the village lane
      villageInfraParts.push({
        geometry: new THREE.BoxGeometry(0.6, 1.5, halfSpan * 1.9),
        color: 0x694a33,
        matrix: composePartMatrix(laneX - 11, Math.max(4, sampleTerrainHeight(laneX - 11, cv.z)) + 0.6, cv.z),
      });

      for (let slot = 0; slot < cv.cabinsPerLane; slot++) {
        // Leave central lane path open leading straight to the dock
        const lz = cv.z - halfSpan + slot * 24;
        if (Math.abs(lz - cv.z) < 8 && lane === 0) continue;

        const cx = laneX + rng.range(-3.0, 3.0);
        const cz = lz + rng.range(-2.2, 2.2);
        const cy = sampleTerrainHeight(cx, cz);
        if (cy < 2.2 || cy > 34) continue;

        const s = rng.range(0.92, 1.16);
        // Face west toward the frozen lake (-X) with subtle organic alignment
        const ry = -Math.PI / 2 + rng.range(-0.14, 0.14);
        cabinPlacements.push({
          x: cx,
          y: cy - 0.6,
          z: cz,
          ry,
          sx: s,
          sy: s,
          sz: s,
          colorHex: rng.pick([0xffffff, 0xf7efe6, 0xeee5dc]),
        });

        // Chimney smoke rising from cozy cabins
        if ((slot + lane) % 2 === 0 || cv.z === -20) {
          chimneys.push({ x: cx, y: cy + 9.4 * s, z: cz });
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
  const cabinHandle = createShuffledInstancedMesh(
    buildTimberCabinGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: timberAtlas,
      roughness: 0.84,
      metalness: 0.03,
    }),
    cabinPlacements,
    rng,
    'sib-timber-cabins',
    { castShadow: true, receiveShadow: true },
  );
  densityHandles.push(cabinHandle);
  root.add(cabinHandle.mesh);

  // 7. Dense Continuous Noise-Masked Siberian Taiga Forest (~6,800 trees, 3 draw calls)
  const sprucePlacements: InstancePlacement[] = [];
  const snowPinePlacements: InstancePlacement[] = [];
  const larchPlacements: InstancePlacement[] = [];
  const pineTints = [0xffffff, 0xf2f7fc, 0xe8f1f8, 0xf7f2ec, 0xeef4fa];

  let pineAttempts = 0;
  const targetTaigaTrees = 6800;
  while (
    sprucePlacements.length + snowPinePlacements.length + larchPlacements.length < targetTaigaTrees &&
    pineAttempts < 38000
  ) {
    pineAttempts++;
    const z = rng.range(480, -8500);
    const onEast = rng.chance(0.68);
    const x = onEast
      ? eastShoreX(z) + rng.range(24, 1280)
      : westShoreX(z) - rng.range(24, 1080);

    if (Math.hypot(x - OUTPOST_X, z - OUTPOST_Z) < 125) continue;

    // Keep the 3 sheltered cove villages clear of forest overgrowth
    let inVillage = false;
    for (let i = 0; i < COVE_VILLAGES.length; i++) {
      const cv = COVE_VILLAGES[i]!;
      if (Math.hypot((x - cv.centerX) * 0.9, (z - cv.z) * 0.72) < 115) {
        inVillage = true;
        break;
      }
    }
    if (inVillage) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 2.5 || y > 148) continue;

    // Smooth alpine treeline taper above 115 m
    const treelineFade = 1 - smoothstep(112, 148, y);
    if (rng.next() > treelineFade) continue;

    // Noise-masked taiga density for lush continuous boreal woodland + frozen clearings
    const forestMask = sampleForestDensity(x, z, SEED + 701);
    if (forestMask < 0.1 || rng.next() > 0.2 + forestMask * 0.8) continue;

    const s = rng.range(3.6, 8.2) * (0.85 + forestMask * 0.25);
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
    if (pick < 0.43) sprucePlacements.push(p);
    else if (pick < 0.78) snowPinePlacements.push(p);
    else larchPlacements.push(p);
  }

  const taigaMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
  });
  const spruceHandle = createShuffledInstancedMesh(
    buildSiberianSpruceGeometry(),
    taigaMat,
    sprucePlacements,
    rng,
    'sib-taiga-spruce',
    { castShadow: true, receiveShadow: false },
  );
  const snowPineHandle = createShuffledInstancedMesh(
    buildSnowPineGeometry(),
    taigaMat,
    snowPinePlacements,
    rng,
    'sib-taiga-pine',
    { castShadow: true, receiveShadow: false },
  );
  const larchHandle = createShuffledInstancedMesh(
    buildFrostLarchGeometry(),
    taigaMat,
    larchPlacements,
    rng,
    'sib-taiga-larch',
    { castShadow: false, receiveShadow: false },
  );
  densityHandles.push(spruceHandle, snowPineHandle, larchHandle);
  root.add(spruceHandle.mesh, snowPineHandle.mesh, larchHandle.mesh);

  // 8. Point B Lakeside Lighthouse & Research Outpost (2 draw calls: structure + glowing lantern)
  const oy = OUTPOST_PAD_Y;
  const outpostParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [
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

  // 9. Spawn & Point B Beacon (3 draw calls)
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

  // 10. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 11. WorldQuery
  const getWaterLevel = (_x: number, _z: number): number => 0;
  const getSurfaceType = (x: number, z: number): SurfaceType => {
    return sampleTerrainHeight(x, z) <= 0.15 ? 'ice' : 'snow';
  };
  const getZoneInfo = (x: number, z: number): ZoneInfo => {
    const progress = clamp(-z / CORRIDOR_LENGTH, 0, 1);
    const h = sampleTerrainHeight(x, z);
    const colorHex = sampleColorHex(x, z, h, 0.12);
    if (progress < 0.3) {
      return { zoneIndex: 0, zoneName: 'Lakeside Timber Village', progress, terrainColorHex: colorHex };
    }
    if (progress < 0.75) {
      return { zoneIndex: 1, zoneName: 'Frozen Baikal & Glacial Pass', progress, terrainColorHex: colorHex };
    }
    return { zoneIndex: 2, zoneName: 'Northern Lighthouse Bay', progress, terrainColorHex: colorHex };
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
            count: 48,
            minY: 285,
            maxY: 435,
            zMin: -9200,
            zMax: 600,
            halfX: 1950,
            colorHex: 0xf7e6dd,
            opacity: 0.72,
            driftX: 2.8,
            driftZ: 1.5,
          },
          entRng,
        ),
        createChimneySmokeEntity('sib-chimney-smoke', chimneys, entRng, 0xeef4fa),
      ];
    },
    dispose(): void {
      skimFx.dispose();
      disposeObject3D(root);
    },
  };
}
