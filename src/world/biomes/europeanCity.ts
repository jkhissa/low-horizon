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
import { clamp, fbm2D, fbm2D01, lerpHexColor, SeededRNG, smoothstep } from '../prng';
import {
  applyDensityScale,
  ColoredGeometryPart,
  composePartMatrix,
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
  ROAD_STRIP_EU,
} from '../proceduralTextures';
import { buildRoadNetworkMesh, PlazaSpec, RoadPoint, RoadSpec, smoothPath } from '../roads';
import { buildBroadleafTreeGeometry } from '../vegetation';
import { createBeaconVisual, createSkyDome } from '../skyAndBeacon';
import { createSkimFx } from '../skimFx';
import { createCloudLayerEntity, createRiverBoatsEntity } from '../ambientEntities';

const CORRIDOR_LENGTH = 7400;
const SEED = 104729;

export const EUROPEAN_CITY_META: BiomeMeta = {
  id: 'european-city',
  title: 'European Cityscape',
  subtitle: 'Winding river valley, terracotta roofs & hilltop citadel',
  lightingMood: 'Golden Hour',
  corridorLengthM: CORRIDOR_LENGTH,
  paletteHex: ['#4a628a', '#f4a882', '#c86843', '#4f7a87'],
  terrainProfile: 'River Valley & Rolling Hills',
  seed: SEED,
};

// v1.2 extended sweeping golden-hour aerial perspective (matches 9.5 km camera far plane)
const ATMOSPHERE: AtmosphereConfig = {
  skyZenithHex: 0x455e88,
  skyHorizonHex: 0xf4a87e,
  sunGlowHex: 0xffd596,
  fogColorHex: 0xe8b58e,
  fogNear: 1550,
  fogFar: 6800,
  sunDirection: { x: -0.68, y: 0.24, z: -0.69 },
  sunColorHex: 0xffd498,
  sunIntensity: 1.55,
  hemiSkyHex: 0xf6c69e,
  hemiGroundHex: 0x5c4c40,
  hemiIntensity: 0.78,
};

const CITADEL_X = 0;
const CITADEL_Z = -CORRIDOR_LENGTH;
const CITADEL_PAD_Y = 52;

/** Winding river centerline xr(z). */
export function europeanRiverCenterX(z: number): number {
  return 240 * Math.sin(z * 0.00085) + 110 * Math.sin(z * 0.0021);
}

/** River tangent dx/dz for aligning quays, bridges, and urban street grids. */
function riverSlopeX(z: number): number {
  return (europeanRiverCenterX(z - 15) - europeanRiverCenterX(z + 15)) / -30;
}

/** Analytical terrain heightfield for European Cityscape. */
function sampleTerrainHeight(x: number, z: number): number {
  const xr = europeanRiverCenterX(z);
  const distRiver = Math.abs(x - xr);

  const citadelDist = Math.hypot(x - CITADEL_X, z - CITADEL_Z);
  const riverFade = 1 - smoothstep(6600, 7150, -z);

  // Gently leveled riverside urban terrace (8.8..14.4 m) so city blocks & avenues sit cleanly
  const terraceNoise = fbm2D01(x * 0.0014, z * 0.0014, SEED + 11, 3);
  const urbanH = 8.8 + terraceNoise * 5.6;

  // Rolling hills rising beyond |x - xr| > 410 m up to 50..168 m
  const hillMask = smoothstep(410, 1340, distRiver);
  const hillPrimary = fbm2D01(x * 0.00075, z * 0.00075, SEED + 29, 4);
  const hillDetail = fbm2D(x * 0.0024, z * 0.0024, SEED + 53, 3) * 14;
  const hillH = hillMask * (52 + hillPrimary * 102 + hillDetail);

  // Crisp stone-embanked river channel (-4.5 m center, rising cleanly between 54..72 m)
  const bankT = smoothstep(54, 72, distRiver);
  const carvedUrban = -4.5 * (1 - bankT) + urbanH * bankT;
  let h = urbanH * (1 - riverFade) + carvedUrban * riverFade + hillH;

  // Gentle grass strip meadow on the east bank at Point A
  const stripDist = Math.hypot((x - 125) * 0.9, (z + 20) * 0.45);
  const stripFlat = 1 - smoothstep(45, 130, stripDist);
  if (stripFlat > 0) {
    h = h * (1 - stripFlat) + 10.5 * stripFlat;
  }

  // Prominent Hilltop Citadel plateau at Point B (0, -7400) -> 52 m flat top
  if (citadelDist < 480) {
    const hillRise = 1 - smoothstep(90, 460, citadelDist);
    const padFlat = 1 - smoothstep(65, 125, citadelDist);
    const raised = Math.max(h, 14 + hillRise * (CITADEL_PAD_Y - 14));
    h = raised * (1 - padFlat) + CITADEL_PAD_Y * padFlat;
  }

  return h;
}

function sampleColorHex(x: number, z: number, height: number, slope: number): number {
  if (height <= 0.4) {
    return 0x626b58; // river gravel bed beneath water
  }

  const xr = europeanRiverCenterX(z);
  const distRiver = Math.abs(x - xr);
  const citadelDist = Math.hypot(x - CITADEL_X, z - CITADEL_Z);

  if (citadelDist < 125) {
    return lerpHexColor(0xcab693, 0xa89270, smoothstep(0.15, 0.45, slope));
  }

  if (distRiver >= 52 && distRiver < 84 && -z > 200 && -z < 6700) {
    return 0xbca98b;
  }

  // Historic urban street & garden courtyard footprint
  if (distRiver < 420 && height < 26 && -z > 250 && -z < 6750) {
    const patch = fbm2D01(x * 0.0042, z * 0.0042, SEED + 71, 2);
    return lerpHexColor(0x9d9476, 0x768954, smoothstep(0.42, 0.76, patch));
  }

  // Rolling countryside vineyards, lush meadows & golden-hour wooded slopes
  const grassVar = fbm2D01(x * 0.0017, z * 0.0017, SEED + 97, 3);
  const forestMask = sampleForestDensity(x, z, SEED + 401);
  let col = lerpHexColor(0x6c844a, 0x9ba05a, grassVar);
  col = lerpHexColor(col, 0x476135, forestMask * 0.48);
  if (height > 88) {
    col = lerpHexColor(col, 0x8b7e64, smoothstep(88, 152, height));
  }
  if (slope > 0.36) {
    col = lerpHexColor(col, 0x9c8b75, smoothstep(0.36, 0.68, slope));
  }
  return col;
}

/**
 * v1.2 Realistic European Gabled Townhouse:
 * Rusticated stone plinth, molded eaves cornice, projecting front balcony, overhanging pitched
 * terracotta gable roof, twin pitched dormers, and capped brick chimney.
 */
function buildTerracottaTownhouseGeometry(): THREE.BufferGeometry {
  const roofPrism = new THREE.CylinderGeometry(0.62, 0.62, 1.12, 3);
  return mergeColoredGeometries([
    // Ground-floor stone plinth (extends slightly below 0 so buildings anchor cleanly on slopes)
    {
      geometry: new THREE.BoxGeometry(1.04, 0.28, 1.0),
      color: 0xd9cbb4,
      matrix: composePartMatrix(0, 0.1, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Main facade body
    {
      geometry: new THREE.BoxGeometry(1.0, 0.82, 0.96),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.62, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Projecting stone cornice / eaves fascia
    {
      geometry: new THREE.BoxGeometry(1.08, 0.06, 1.08),
      color: 0xe6d8c0,
      matrix: composePartMatrix(0, 1.03, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Front projecting balcony slab + wrought-iron style rail
    {
      geometry: new THREE.BoxGeometry(0.46, 0.05, 0.16),
      color: 0xdccbb0,
      matrix: composePartMatrix(0, 0.56, 0.54),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.44, 0.11, 0.03),
      color: 0x454a4f,
      matrix: composePartMatrix(0, 0.64, 0.61),
      uvRect: ATLAS_ROOF_UV,
    },
    // Overhanging pitched terracotta gable roof
    {
      geometry: roofPrism,
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.24, 0, Math.PI / 6, 0, Math.PI / 2, 0.86, 1.0, 1.14),
      uvRect: ATLAS_ROOF_UV,
    },
    // Twin gabled front dormers
    {
      geometry: new THREE.BoxGeometry(0.2, 0.2, 0.24),
      color: 0xf4e8d4,
      matrix: composePartMatrix(-0.24, 1.22, 0.34),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.ConeGeometry(0.16, 0.12, 4),
      color: 0xb95a3a,
      matrix: composePartMatrix(-0.24, 1.38, 0.34, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.2, 0.2, 0.24),
      color: 0xf4e8d4,
      matrix: composePartMatrix(0.24, 1.22, 0.34),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.ConeGeometry(0.16, 0.12, 4),
      color: 0xb95a3a,
      matrix: composePartMatrix(0.24, 1.38, 0.34, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Brick chimney with flared stone cap
    {
      geometry: new THREE.BoxGeometry(0.14, 0.38, 0.14),
      color: 0xb8684b,
      matrix: composePartMatrix(0.3, 1.5, -0.2),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.18, 0.05, 0.18),
      color: 0xdccab2,
      matrix: composePartMatrix(0.3, 1.71, -0.2),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

/**
 * v1.2 Parisian / Central-European Slate Mansard Block:
 * Stone arcade plinth, projecting central facade bay, bold classical cornice, overhanging steep
 * mansard roof with dormer bays, zinc crest trim, and twin stone chimneys.
 */
function buildSlateMansardGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.04, 0.28, 1.04),
      color: 0xd5c5ac,
      matrix: composePartMatrix(0, 0.1, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.0, 0.8, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.62, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Projecting central facade bay (avant-corps)
    {
      geometry: new THREE.BoxGeometry(0.42, 0.82, 0.1),
      color: 0xfaf0e2,
      matrix: composePartMatrix(0, 0.61, 0.52),
      uvRect: ATLAS_WALL_UV,
    },
    // Molded overhanging stone cornice band
    {
      geometry: new THREE.BoxGeometry(1.1, 0.09, 1.1),
      color: 0xe6d7be,
      matrix: composePartMatrix(0, 1.04, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Steep overhanging slate mansard roof
    {
      geometry: new THREE.CylinderGeometry(0.56, 0.78, 0.38, 4),
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.27, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Zinc rooftop terrace ridge cap
    {
      geometry: new THREE.BoxGeometry(0.76, 0.05, 0.76),
      color: 0x6f7c8a,
      matrix: composePartMatrix(0, 1.47, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Front mansard dormer windows
    {
      geometry: new THREE.BoxGeometry(0.18, 0.2, 0.18),
      color: 0xf2e6d4,
      matrix: composePartMatrix(-0.22, 1.24, 0.44),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.18, 0.2, 0.18),
      color: 0xf2e6d4,
      matrix: composePartMatrix(0.22, 1.24, 0.44),
      uvRect: ATLAS_WALL_UV,
    },
    // Twin stone chimneys
    {
      geometry: new THREE.BoxGeometry(0.13, 0.3, 0.13),
      color: 0xd6c6ae,
      matrix: composePartMatrix(-0.25, 1.56, -0.05),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.13, 0.3, 0.13),
      color: 0xd6c6ae,
      matrix: composePartMatrix(0.25, 1.56, -0.05),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

/**
 * v1.2 Hipped Corner Palazzo / Courtyard Anchor Building:
 * Rusticated plinth, dual wrap-around balconies, wide overhanging eaves, steep hipped terracotta
 * roof, rooftop lantern cupola, and brick chimney.
 */
function buildHippedCornerBuildingGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.05, 0.28, 1.05),
      color: 0xd8c8ae,
      matrix: composePartMatrix(0, 0.1, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(1.0, 0.82, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.62, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Wrap-around stone balconies on two corner street faces
    {
      geometry: new THREE.BoxGeometry(0.68, 0.06, 0.14),
      color: 0xe3d4bc,
      matrix: composePartMatrix(0, 0.58, 0.55),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.14, 0.06, 0.68),
      color: 0xe3d4bc,
      matrix: composePartMatrix(0.55, 0.58, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Wide overhanging eaves soffit
    {
      geometry: new THREE.BoxGeometry(1.14, 0.06, 1.14),
      color: 0xe4d4ba,
      matrix: composePartMatrix(0, 1.05, 0),
      uvRect: ATLAS_WALL_UV,
    },
    // Overhanging hipped terracotta roof
    {
      geometry: new THREE.ConeGeometry(0.84, 0.48, 4),
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.31, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    // Rooftop attic lantern / dormer turret
    {
      geometry: new THREE.BoxGeometry(0.24, 0.18, 0.24),
      color: 0xf4e8d4,
      matrix: composePartMatrix(0, 1.48, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.ConeGeometry(0.2, 0.16, 4),
      color: 0x5c766d,
      matrix: composePartMatrix(0, 1.64, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.13, 0.28, 0.13),
      color: 0xc27756,
      matrix: composePartMatrix(0.26, 1.44, 0.26),
      uvRect: ATLAS_ROOF_UV,
    },
  ]);
}

export function createEuropeanCityWorld(): BiomeWorld {
  const rng = new SeededRNG(SEED);
  const root = new THREE.Group();
  root.name = 'biome-european-city';

  const densityHandles: DensityHandle[] = [];
  const cylinders: ObstacleCylinder[] = [];
  const boxes: ObstacleBox[] = [];

  // 1. Atmospheric Sky Dome (8600 m radius, 1 draw call)
  const sky = createSkyDome(ATMOSPHERE);
  root.add(sky.mesh);

  // 2. High-Res Smooth Chunked Terrain (1024x1024 detail + bump, receives shadows)
  const terrainTex = createTerrainDetailTexture('european', SEED + 101);
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'eu',
    {
      map: terrainTex.map,
      bumpMap: terrainTex.bumpMap,
      bumpScale: 0.58,
      roughness: 0.92,
      metalness: 0.02,
    },
  );
  root.add(terrain.group);

  // 3. Living Golden-Hour River Surface extending across the full valley vista (1 draw call)
  const waterTex = createWaterRippleTexture('river', SEED + 202, 28, 92);
  const waterGeom = new THREE.PlaneGeometry(4800, 12400, 1, 1);
  waterGeom.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: waterTex.map ? 0xdce8ee : 0x527d8f,
    map: waterTex.map,
    bumpMap: waterTex.bumpMap,
    bumpScale: 0.36,
    roughness: 0.24,
    metalness: 0.14,
    emissive: 0x3b2c1f,
    emissiveIntensity: 0.18,
  });
  const waterMesh = new THREE.Mesh(waterGeom, waterMat);
  waterMesh.name = 'eu-river-water';
  waterMesh.position.set(0, 0, -4600);
  waterMesh.receiveShadow = true;
  waterMesh.frustumCulled = false;
  root.add(waterMesh);

  // 4. Five Stone Arched Bridges aligned to cross-town avenue axes (1 draw call + colliders)
  const bridgeZs = [-1100, -2300, -3550, -4850, -6100];
  const bridgeParts: ColoredGeometryPart[] = [];
  const deckY = 15.5;

  for (const bz of bridgeZs) {
    const cx = europeanRiverCenterX(bz);
    const dx = europeanRiverCenterX(bz - 20) - europeanRiverCenterX(bz + 20);
    const rotY = Math.atan2(-dx, 40);

    const spanLen = 176;
    const deckW = 16.5;

    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    const toWorld = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number): THREE.Matrix4 => {
      const wx = cx + lx * cosY + lz * sinY;
      const wz = bz - lx * sinY + lz * cosY;
      return composePartMatrix(wx, ly, wz, 0, rotY, 0, sx, sy, sz);
    };

    bridgeParts.push(
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xcab699,
        matrix: toWorld(0, deckY, 0, spanLen, 3.2, deckW),
      },
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xdccbb0,
        matrix: toWorld(0, deckY + 2.3, deckW * 0.45, spanLen, 1.5, 1.4),
      },
      {
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xdccbb0,
        matrix: toWorld(0, deckY + 2.3, -deckW * 0.45, spanLen, 1.5, 1.4),
      },
    );
    for (const pierX of [-64, -30, 30, 64]) {
      bridgeParts.push({
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xa69076,
        matrix: toWorld(pierX, deckY * 0.48, 0, 9.2, deckY + 2, deckW + 3.4),
      });
    }

    // Colliders: upper deck box (flyable underneath central arch!) + two abutment pier boxes
    boxes.push(
      {
        minX: cx - 86,
        maxX: cx + 86,
        minY: deckY - 1.8,
        maxY: deckY + 3.2,
        minZ: bz - 11,
        maxZ: bz + 11,
        surface: 'structure',
      },
      {
        minX: cx - 70,
        maxX: cx - 25,
        minY: -2,
        maxY: deckY,
        minZ: bz - 10,
        maxZ: bz + 10,
        surface: 'structure',
      },
      {
        minX: cx + 25,
        maxX: cx + 70,
        minY: -2,
        maxY: deckY,
        minZ: bz - 10,
        maxZ: bz + 10,
        surface: 'structure',
      },
    );
  }

  const bridgesMesh = new THREE.Mesh(
    mergeColoredGeometries(bridgeParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04 }),
  );
  bridgesMesh.name = 'eu-bridges';
  bridgesMesh.castShadow = true;
  bridgesMesh.receiveShadow = true;
  bridgesMesh.frustumCulled = false;
  root.add(bridgesMesh);

  // 5. Continuous Stone River Embankments / Quays flanking both banks (1 merged draw call)
  const quayParts: ColoredGeometryPart[] = [];
  const quayStep = 80;
  for (let z = -240; z >= -6600; z -= quayStep) {
    const zMid = z - quayStep * 0.5;
    const xr = europeanRiverCenterX(zMid);
    const dx = europeanRiverCenterX(z - quayStep) - europeanRiverCenterX(z);
    const segLen = Math.hypot(dx, quayStep) + 6;
    const yaw = Math.atan2(dx, -quayStep);
    const nx = Math.cos(yaw);
    const nz = -Math.sin(yaw);

    for (const side of [-1, 1] as const) {
      const qx = xr + side * nx * 62;
      const qz = zMid + side * nz * 62;
      const bankY = Math.max(7.2, sampleTerrainHeight(xr + side * 78, zMid));
      const wallH = bankY + 2.2;
      quayParts.push(
        {
          geometry: new THREE.BoxGeometry(14, wallH, segLen),
          color: 0xbda88a,
          matrix: composePartMatrix(qx, wallH * 0.5 - 2.2, qz, 0, yaw, 0),
        },
        {
          geometry: new THREE.BoxGeometry(1.8, 1.3, segLen),
          color: 0xd6c5a9,
          matrix: composePartMatrix(xr + side * nx * 56, bankY + 0.55, zMid + side * nz * 56, 0, yaw, 0),
        },
      );
    }
  }
  const quaysMesh = new THREE.Mesh(
    mergeColoredGeometries(quayParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.03 }),
  );
  quaysMesh.name = 'eu-river-quays';
  quaysMesh.castShadow = true;
  quaysMesh.receiveShadow = true;
  quaysMesh.frustumCulled = false;
  root.add(quaysMesh);

  // 6. Five Prominent Cathedrals / Basilicas / Clock Towers on Public Plazas (1 draw call + colliders)
  const landmarkSpots: Array<{ z: number; side: number; style: 'spire' | 'dome' | 'clock' }> = [
    { z: -1450, side: 1, style: 'spire' },
    { z: -2750, side: -1, style: 'dome' },
    { z: -3950, side: 1, style: 'clock' },
    { z: -5250, side: -1, style: 'spire' },
    { z: -6450, side: 1, style: 'dome' },
  ];
  const landmarkCenters: Array<{ x: number; z: number }> = [];
  const landmarkParts: ColoredGeometryPart[] = [];

  for (const spot of landmarkSpots) {
    const lx = europeanRiverCenterX(spot.z) + spot.side * 155;
    const ly = sampleTerrainHeight(lx, spot.z);
    landmarkCenters.push({ x: lx, z: spot.z });

    landmarkParts.push({
      geometry: new THREE.CylinderGeometry(42, 44, 1.2, 16),
      color: 0xd2c0a2,
      matrix: composePartMatrix(lx, ly + 0.2, spot.z),
    });

    if (spot.style === 'spire') {
      landmarkParts.push(
        {
          geometry: new THREE.BoxGeometry(28, 22, 42),
          color: 0xdecbb2,
          matrix: composePartMatrix(lx, ly + 11, spot.z),
        },
        {
          geometry: new THREE.BoxGeometry(9, 36, 9),
          color: 0xd4be9f,
          matrix: composePartMatrix(lx - 9, ly + 18, spot.z + 15),
        },
        {
          geometry: new THREE.BoxGeometry(9, 36, 9),
          color: 0xd4be9f,
          matrix: composePartMatrix(lx + 9, ly + 18, spot.z + 15),
        },
        {
          geometry: new THREE.ConeGeometry(5.6, 26, 4),
          color: 0x547269,
          matrix: composePartMatrix(lx - 9, ly + 49, spot.z + 15, 0, Math.PI / 4, 0),
        },
        {
          geometry: new THREE.ConeGeometry(5.6, 26, 4),
          color: 0x547269,
          matrix: composePartMatrix(lx + 9, ly + 49, spot.z + 15, 0, Math.PI / 4, 0),
        },
      );
      cylinders.push({ x: lx, z: spot.z + 8, minY: ly, maxY: ly + 62, radius: 17, surface: 'structure' });
    } else if (spot.style === 'dome') {
      landmarkParts.push(
        {
          geometry: new THREE.BoxGeometry(36, 20, 36),
          color: 0xe8d7bd,
          matrix: composePartMatrix(lx, ly + 10, spot.z),
        },
        {
          geometry: new THREE.CylinderGeometry(13, 14, 14, 14),
          color: 0xdcc7a9,
          matrix: composePartMatrix(lx, ly + 26, spot.z),
        },
        {
          geometry: new THREE.SphereGeometry(13, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
          color: 0x548a7c,
          matrix: composePartMatrix(lx, ly + 33, spot.z),
        },
        {
          geometry: new THREE.ConeGeometry(2.6, 11, 8),
          color: 0xe6be6a,
          matrix: composePartMatrix(lx, ly + 49, spot.z),
        },
      );
      cylinders.push({ x: lx, z: spot.z, minY: ly, maxY: ly + 54, radius: 18, surface: 'structure' });
    } else {
      landmarkParts.push(
        {
          geometry: new THREE.BoxGeometry(16, 42, 16),
          color: 0xd2ba99,
          matrix: composePartMatrix(lx, ly + 21, spot.z),
        },
        {
          geometry: new THREE.ConeGeometry(11.5, 18, 4),
          color: 0xb8583c,
          matrix: composePartMatrix(lx, ly + 50, spot.z, 0, Math.PI / 4, 0),
        },
      );
      cylinders.push({ x: lx, z: spot.z, minY: ly, maxY: ly + 58, radius: 10, surface: 'structure' });
    }
  }

  const landmarksMesh = new THREE.Mesh(
    mergeColoredGeometries(landmarkParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.06 }),
  );
  landmarksMesh.name = 'eu-cathedrals-and-towers';
  landmarksMesh.castShadow = true;
  landmarksMesh.receiveShadow = true;
  landmarksMesh.frustumCulled = false;
  root.add(landmarksMesh);

  // 7. Full Paved European Street Grid, Riverfront Promenades, Bridge Avenues & Plazas (1 draw call)
  // Coordinates match the urban block grid cleanly so streets frame every historic block!
  const blockStepZ = 82;
  const blockRowCount = 76; // z = -340 .. -6490
  const tierCenters = [128, 204, 280, 354]; // 4 planned historic urban tiers from quay outward
  const roads: RoadSpec[] = [];
  const plazas: PlazaSpec[] = [];

  // 7a. Longitudinal riverfront promenades & curved avenues following both banks
  const avenueDefs: ReadonlyArray<{ offset: number; width: number; strip: number; zEnd: number; tint?: number }> = [
    { offset: 76, width: 10.5, strip: ROAD_STRIP_EU.sidewalk, zEnd: -6620, tint: 0xf4ecde }, // riverside promenade
    { offset: 89, width: 13.0, strip: ROAD_STRIP_EU.asphalt, zEnd: -6600 }, // 1st riverfront boulevard
    { offset: 166, width: 12.5, strip: ROAD_STRIP_EU.asphalt, zEnd: -6560 }, // 2nd avenue
    { offset: 242, width: 11.5, strip: ROAD_STRIP_EU.cobble, zEnd: -6500 }, // 3rd historic cobblestone street
    { offset: 318, width: 10.0, strip: ROAD_STRIP_EU.cobble, zEnd: -6380 }, // 4th outer hillside ring road
  ];

  for (const side of [-1, 1] as const) {
    for (const av of avenueDefs) {
      const pts: RoadPoint[] = [];
      for (let z = -260; z >= av.zEnd; z -= 40) {
        const slope = riverSlopeX(z);
        const yaw = Math.atan2(slope, 1);
        const nx = Math.cos(yaw);
        const nz = -Math.sin(yaw);
        const xr = europeanRiverCenterX(z);
        pts.push({ x: xr + side * nx * av.offset, z: z + side * nz * av.offset });
      }
      roads.push({
        points: pts,
        width: av.width,
        strip: av.strip,
        tileLengthM: av.width * 2.2,
        tintHex: av.tint,
      });
    }
  }

  // 7b. Cobblestone cross-streets separating every city block row from quay to hillside ring
  for (let row = 0; row <= blockRowCount; row++) {
    const sz = -340 - row * blockStepZ + blockStepZ * 0.5;
    if (sz < -6580) break;
    // Skip if too close to a major bridge avenue
    if (bridgeZs.some((bz) => Math.abs(sz - bz) < 28)) continue;

    const xr = europeanRiverCenterX(sz);
    const slope = riverSlopeX(sz);
    const yaw = Math.atan2(slope, 1);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const reach = row % 2 === 0 ? 330 : 252;

    for (const side of [-1, 1] as const) {
      const p0: RoadPoint = { x: xr + side * cosY * 78, z: sz - side * sinY * 78 };
      const p1: RoadPoint = { x: xr + side * cosY * reach, z: sz - side * sinY * reach };
      roads.push({
        points: [p0, p1],
        width: 11.0,
        strip: ROAD_STRIP_EU.cobble,
        tileLengthM: 22,
      });
    }
  }

  // 7c. Five wide asphalt bridge approach avenues spanning both riverbanks
  for (const bz of bridgeZs) {
    const cx = europeanRiverCenterX(bz);
    const dx = europeanRiverCenterX(bz - 20) - europeanRiverCenterX(bz + 20);
    const rotY = Math.atan2(-dx, 40);
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    for (const side of [-1, 1] as const) {
      roads.push({
        points: [
          { x: cx + side * 78 * cosY, z: bz - side * 78 * sinY },
          { x: cx + side * 435 * cosY, z: bz - side * 435 * sinY },
        ],
        width: 15.5,
        strip: ROAD_STRIP_EU.asphalt,
        tileLengthM: 32,
      });
    }
  }

  // 7d. Winding cobblestone citadel ascent road + Point A airstrip access lane
  const endXR = europeanRiverCenterX(-6540);
  roads.push({
    points: smoothPath(
      [
        { x: endXR + 89, z: -6560 },
        { x: endXR + 145, z: -6780 },
        { x: 185, z: -7020 },
        { x: 125, z: -7240 },
        { x: 45, z: -7340 },
        { x: CITADEL_X, z: CITADEL_Z + 62 },
      ],
      8,
    ),
    width: 11.5,
    strip: ROAD_STRIP_EU.cobble,
    tileLengthM: 22,
  });
  roads.push({
    points: smoothPath(
      [
        { x: europeanRiverCenterX(-260) + 89, z: -260 },
        { x: 150, z: -155 },
        { x: 145, z: -65 },
        { x: 140, z: -20 },
      ],
      6,
    ),
    width: 8.5,
    strip: ROAD_STRIP_EU.cobble,
    tileLengthM: 18,
  });

  // 7e. Public plazas under Cathedrals, Clock Towers, Citadel forecourt & neighborhood squares
  for (const lc of landmarkCenters) {
    plazas.push({ x: lc.x, z: lc.z, radius: 46, strip: ROAD_STRIP_EU.plaza, tileM: 14 });
  }
  plazas.push({ x: CITADEL_X, z: CITADEL_Z, radius: 74, strip: ROAD_STRIP_EU.plaza, tileM: 16 });

  const euRoadTex = createRoadAtlasTexture('european', SEED + 777);
  const roadNetworkMesh = buildRoadNetworkMesh(roads, plazas, sampleTerrainHeight, {
    name: 'eu-road-network',
    map: euRoadTex.map,
    bumpMap: euRoadTex.bumpMap,
    bumpScale: 0.55,
    roughness: 0.88,
    fallbackHex: 0x7d766c,
    skip: (x, z) => Math.abs(x - europeanRiverCenterX(z)) < 68 || sampleTerrainHeight(x, z) < 3.5,
    stepM: 12,
  });
  root.add(roadNetworkMesh);

  // 8. Dense Historic Courtyard City Blocks (~2,550-2,850 buildings, 3 draw calls)
  const terracottaPlacements: InstancePlacement[] = [];
  const slatePlacements: InstancePlacement[] = [];
  const cornerPlacements: InstancePlacement[] = [];
  const plazaTreeSpots: Array<{ x: number; z: number }> = [];

  const warmWallTints = [0xffffff, 0xfaf0e4, 0xf4e6d6, 0xefe0ce, 0xfdf3e6, 0xeae0d2];

  const isReservedCorridorSpace = (x: number, z: number): boolean => {
    for (const bz of bridgeZs) {
      if (Math.abs(z - bz) < 24 && Math.abs(x - europeanRiverCenterX(bz)) < 430) return true;
    }
    for (const lc of landmarkCenters) {
      if (Math.hypot(x - lc.x, z - lc.z) < 56) return true;
    }
    if (Math.hypot(x - CITADEL_X, z - CITADEL_Z) < 185) return true;
    if (Math.hypot(x - 125, z + 20) < 120) return true;
    return false;
  };

  for (let row = 0; row < blockRowCount; row++) {
    const bz = -340 - row * blockStepZ;
    if (bz < -6540) break;

    const xr = europeanRiverCenterX(bz);
    const slope = riverSlopeX(bz);
    const roadYaw = Math.atan2(slope, 1);
    const cosY = Math.cos(roadYaw);
    const sinY = Math.sin(roadYaw);

    for (const side of [-1, 1] as const) {
      for (let tierIdx = 0; tierIdx < tierCenters.length; tierIdx++) {
        const latCenter = tierCenters[tierIdx]!;
        const blockCX = xr + side * latCenter;
        const blockCZ = bz;

        // Outer hillside tier tapers naturally into villas & wooded hills
        if (tierIdx === 3 && (bz > -950 || bz < -5850 || rng.chance(0.62))) continue;
        if (tierIdx === 2 && (bz > -620 || bz < -6220) && rng.chance(0.42)) continue;

        const centerY = sampleTerrainHeight(blockCX, blockCZ);
        if (centerY < 6.0 || centerY > 44) continue;

        // Periodic neighborhood park squares with leafy trees
        const nearLandmark = landmarkCenters.some(
          (lc) => Math.hypot(blockCX - lc.x, blockCZ - lc.z) < 88,
        );
        if (nearLandmark || (tierIdx === 1 && row % 8 === 4)) {
          for (let px = -16; px <= 16; px += 16) {
            for (let pz = -20; pz <= 20; pz += 20) {
              if (px === 0 && pz === 0) continue;
              plazaTreeSpots.push({
                x: blockCX + px * cosY + pz * sinY,
                z: blockCZ - px * sinY + pz * cosY,
              });
            }
          }
          continue;
        }

        const blockStyleRoll = rng.next();
        const blockHBase =
          tierIdx === 0
            ? rng.range(16.5, 23.5)
            : tierIdx === 1
              ? rng.range(14, 20.5)
              : tierIdx === 2
                ? rng.range(11.5, 16.5)
                : rng.range(9.5, 13.5);

        // Tight historic perimeter courtyard block (stays strictly inside the avenue & street borders):
        // Balanced mix of hipped corner palazzos, gabled terracotta townhouses & slate mansard wings
        const halfW = 18.5;
        const halfL = 22.0;
        const slots: Array<{ lx: number; lz: number; w: number; d: number; yawOff: number; corner: boolean }> = [
          // 2 anchor hipped corners + 2 gabled/mansard corner wings + 4 mid-block street wings
          { lx: -halfW, lz: -halfL, w: 15.5, d: 15.5, yawOff: 0, corner: true },
          { lx: halfW, lz: halfL, w: 15.5, d: 15.5, yawOff: Math.PI, corner: true },
          { lx: halfW, lz: -halfL, w: 15.5, d: 15.5, yawOff: -Math.PI / 2, corner: false },
          { lx: -halfW, lz: halfL, w: 15.5, d: 15.5, yawOff: Math.PI / 2, corner: false },
          { lx: -halfW, lz: 0, w: 14.5, d: 24.0, yawOff: Math.PI / 2, corner: false },
          { lx: halfW, lz: 0, w: 14.5, d: 24.0, yawOff: -Math.PI / 2, corner: false },
          { lx: 0, lz: -halfL, w: 19.5, d: 14.5, yawOff: 0, corner: false },
          { lx: 0, lz: halfL, w: 19.5, d: 14.5, yawOff: Math.PI, corner: false },
        ];

        if (rng.chance(0.8)) {
          plazaTreeSpots.push({ x: blockCX, z: blockCZ });
        }

        for (const s of slots) {
          if (tierIdx === 3 && !s.corner && rng.chance(0.62)) continue;
          if (tierIdx === 2 && !s.corner && rng.chance(0.32)) continue;
          if (tierIdx <= 1 && !s.corner && rng.chance(0.14)) continue;

          const wx = blockCX + s.lx * cosY + s.lz * sinY;
          const wz = blockCZ - s.lx * sinY + s.lz * cosY;

          // Keep riverfront promenade + 1st avenue completely unobstructed
          if (Math.abs(wx - europeanRiverCenterX(wz)) < 98) continue;
          if (isReservedCorridorSpace(wx, wz)) continue;

          const wy = sampleTerrainHeight(wx, wz);
          if (wy < 6.0 || wy > 46) continue;

          const sy = blockHBase * rng.range(0.85, 1.2);
          const p: InstancePlacement = {
            x: wx,
            y: wy - 1.2,
            z: wz,
            ry: roadYaw + s.yawOff,
            sx: s.w * rng.range(0.94, 1.05),
            sy,
            sz: s.d * rng.range(0.94, 1.05),
            colorHex: rng.pick(warmWallTints),
          };

          if (s.corner) {
            cornerPlacements.push(p);
          } else if (blockStyleRoll < 0.54) {
            terracottaPlacements.push(p);
          } else if (blockStyleRoll < 0.88) {
            slatePlacements.push(p);
          } else {
            cornerPlacements.push(p);
          }
        }
      }
    }
  }

  const terracottaAtlas = createBuildingAtlasTexture('european', 'terracotta', SEED + 301);
  const slateAtlas = createBuildingAtlasTexture('european', 'slate', SEED + 302);
  const cornerAtlas = createBuildingAtlasTexture('european', 'terracotta', SEED + 303);

  const terracottaHandles = createSpatialChunkedInstancedMesh(
    buildTerracottaTownhouseGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: terracottaAtlas,
      roughness: 0.84,
      metalness: 0.04,
    }),
    terracottaPlacements,
    rng,
    'eu-houses-terracotta',
    { castShadow: true, receiveShadow: true, chunksX: 1, chunksZ: 4 },
  );
  const slateHandles = createSpatialChunkedInstancedMesh(
    buildSlateMansardGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: slateAtlas,
      roughness: 0.8,
      metalness: 0.06,
    }),
    slatePlacements,
    rng,
    'eu-houses-slate',
    { castShadow: true, receiveShadow: true, chunksX: 1, chunksZ: 4 },
  );
  const cornerHandles = createSpatialChunkedInstancedMesh(
    buildHippedCornerBuildingGeometry(),
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: cornerAtlas,
      roughness: 0.84,
      metalness: 0.04,
    }),
    cornerPlacements,
    rng,
    'eu-houses-corner',
    { castShadow: true, receiveShadow: true, chunksX: 1, chunksZ: 4 },
  );
  for (const h of [...terracottaHandles, ...slateHandles, ...cornerHandles]) {
    densityHandles.push(h);
    root.add(h.mesh);
  }

  // 9. Doubled Tree Density: Organic Multi-Part Woodlands + Boulevard & Courtyard Trees (~11,000 trees)
  const oakPlacements: InstancePlacement[] = [];
  const maplePlacements: InstancePlacement[] = [];
  const poplarPlacements: InstancePlacement[] = [];
  const foliageTints = [0xffffff, 0xf3f2d6, 0xeae5c8, 0xdde7cd, 0xf8e7c6, 0xe5ebd0];

  // 9a. Evenly spaced boulevard trees (24 m rhythm) lining both stone river embankments
  for (let z = -260; z >= -6580; z -= 24) {
    const xr = europeanRiverCenterX(z);
    for (const side of [-1, 1] as const) {
      const tx = xr + side * 72;
      if (isReservedCorridorSpace(tx, z)) continue;
      const ty = sampleTerrainHeight(tx, z);
      if (ty < 5.5) continue;
      const s = rng.range(3.8, 5.2);
      poplarPlacements.push({
        x: tx,
        y: ty - 0.35,
        z,
        ry: rng.range(0, Math.PI * 2),
        sx: s,
        sy: s * rng.range(0.95, 1.18),
        sz: s,
        colorHex: rng.pick(foliageTints),
      });
    }
  }

  // 9b. Leafy urban plaza & courtyard park trees
  for (const pt of plazaTreeSpots) {
    if (isReservedCorridorSpace(pt.x, pt.z)) continue;
    const ty = sampleTerrainHeight(pt.x, pt.z);
    if (ty < 5.5) continue;
    const s = rng.range(3.8, 5.6);
    oakPlacements.push({
      x: pt.x,
      y: ty - 0.45,
      z: pt.z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.9, 1.14),
      sz: s,
      colorHex: rng.pick(foliageTints),
    });
  }

  // 9c. Doubled multi-octave noise-masked rolling-hill woodlands (>= 10,000 trees total in Quality!)
  let treeAttempts = 0;
  const targetTotalTrees = 11200;
  while (
    oakPlacements.length + maplePlacements.length + poplarPlacements.length < targetTotalTrees &&
    treeAttempts < 85000
  ) {
    treeAttempts++;
    const z = rng.range(850, -8700);
    const xr = europeanRiverCenterX(z);
    const side = rng.chance(0.5) ? 1 : -1;
    // Denser near the valley hills, stretching gracefully out to 2.6 km flanks for sweeping vistas
    const u = rng.next();
    const dist = 395 + Math.pow(u, 1.25) * 2250;
    const x = xr + side * dist;

    if (Math.hypot(x - CITADEL_X, z - CITADEL_Z) < 150) continue;
    if (Math.hypot(x - 125, z + 20) < 105) continue;

    // Multi-octave forest mask forms lush continuous woodlands with scenic sunlit meadows
    const forestMask = sampleForestDensity(x, z, SEED + 401);
    if (forestMask < 0.08 || rng.next() > 0.14 + forestMask * 0.86) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 6.0 || y > 170) continue;

    const s = rng.range(4.2, 8.6) * (0.85 + forestMask * 0.28);
    const p: InstancePlacement = {
      x,
      y: y - 0.65,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.86, 1.24),
      sz: s,
      colorHex: rng.pick(foliageTints),
    };

    const pick = rng.next();
    if (pick < 0.52) oakPlacements.push(p);
    else if (pick < 0.82) maplePlacements.push(p);
    else poplarPlacements.push(p);
  }

  const vegAtlas = createVegetationAtlasTexture('temperate', SEED + 505);
  const treeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: vegAtlas,
    roughness: 0.88,
    metalness: 0.0,
  });

  const oakGeom = buildBroadleafTreeGeometry({
    seed: SEED + 10,
    barkHex: 0x624835,
    foliageHex: [0x50723a, 0x628344, 0x73924c, 0x496834],
    lobes: 7,
    trunkHeight: 1.4,
    crownRadius: 1.26,
    branches: 4,
    gnarl: 0.08,
  });
  const mapleGeom = buildBroadleafTreeGeometry({
    seed: SEED + 20,
    barkHex: 0x5c4230,
    foliageHex: [0x828c40, 0xa89244, 0xc48442, 0x968e42],
    lobes: 7,
    trunkHeight: 1.38,
    crownRadius: 1.18,
    branches: 3,
    gnarl: 0.06,
  });
  const poplarGeom = buildBroadleafTreeGeometry({
    seed: SEED + 30,
    barkHex: 0x5e4533,
    foliageHex: [0x4c6e3b, 0x5e8246, 0x6e9250],
    lobes: 6,
    trunkHeight: 1.15,
    crownRadius: 0.78,
    crownStretch: 1.85,
    branches: 3,
    gnarl: 0.03,
  });

  const oakHandles = createSpatialChunkedInstancedMesh(oakGeom, treeMat, oakPlacements, rng, 'eu-trees-oak', {
    castShadow: true,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 4,
  });
  const mapleHandles = createSpatialChunkedInstancedMesh(mapleGeom, treeMat, maplePlacements, rng, 'eu-trees-maple', {
    castShadow: true,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 3,
  });
  const poplarHandles = createSpatialChunkedInstancedMesh(poplarGeom, treeMat, poplarPlacements, rng, 'eu-trees-poplar', {
    castShadow: false,
    receiveShadow: false,
    chunksX: 2,
    chunksZ: 3,
  });
  for (const h of [...oakHandles, ...mapleHandles, ...poplarHandles]) {
    densityHandles.push(h);
    root.add(h.mesh);
  }

  // 10. Point A Riverside Meadow Airstrip Marker (1 draw call)
  const stripY = sampleTerrainHeight(125, -20);
  const pointAGeom = mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(22, 9, 18),
      color: 0xe8dbc5,
      matrix: composePartMatrix(156, stripY + 4.5, -18),
    },
    {
      geometry: new THREE.CylinderGeometry(9.2, 9.2, 22, 12, 1, false, 0, Math.PI),
      color: 0xb85e3e,
      matrix: composePartMatrix(156, stripY + 9, -18, 0, 0, Math.PI / 2),
    },
    {
      geometry: new THREE.CylinderGeometry(0.3, 0.4, 12, 6),
      color: 0xebe6dd,
      matrix: composePartMatrix(138, stripY + 6, -42),
    },
    {
      geometry: new THREE.ConeGeometry(1.4, 5.5, 8),
      color: 0xe66537,
      matrix: composePartMatrix(140.5, stripY + 11.2, -42, 0, 0, -Math.PI / 2),
    },
    {
      geometry: new THREE.BoxGeometry(24, 0.5, 3),
      color: 0xf4f0e4,
      matrix: composePartMatrix(122, stripY + 0.3, 30),
    },
    {
      geometry: new THREE.BoxGeometry(24, 0.5, 3),
      color: 0xf4f0e4,
      matrix: composePartMatrix(122, stripY + 0.3, -95),
    },
  ]);
  const pointAMesh = new THREE.Mesh(
    pointAGeom,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04 }),
  );
  pointAMesh.name = 'eu-point-a-strip';
  pointAMesh.castShadow = true;
  pointAMesh.receiveShadow = true;
  root.add(pointAMesh);

  // 11. Point B Hilltop Citadel (1 merged draw call + colliders safely below beacon.position.y)
  const cy = CITADEL_PAD_Y;
  const citadelParts: ColoredGeometryPart[] = [
    {
      geometry: new THREE.CylinderGeometry(58, 66, 12, 12),
      color: 0xc2aa88,
      matrix: composePartMatrix(CITADEL_X, cy + 4, CITADEL_Z),
    },
    {
      geometry: new THREE.BoxGeometry(68, 12, 68),
      color: 0xd8c3a2,
      matrix: composePartMatrix(CITADEL_X, cy + 12, CITADEL_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(18, 20, 14, 16),
      color: 0xebdbc0,
      matrix: composePartMatrix(CITADEL_X, cy + 19, CITADEL_Z),
    },
    {
      geometry: new THREE.SphereGeometry(16, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      color: 0xd9a84e,
      matrix: composePartMatrix(CITADEL_X, cy + 24, CITADEL_Z, 0, 0, 0, 1, 0.72, 1),
    },
  ];
  for (const [ox, oz] of [
    [-32, -32],
    [32, -32],
    [-32, 32],
    [32, 32],
  ] as const) {
    citadelParts.push(
      {
        geometry: new THREE.CylinderGeometry(7.5, 8.5, 22, 12),
        color: 0xdecbb0,
        matrix: composePartMatrix(CITADEL_X + ox, cy + 15, CITADEL_Z + oz),
      },
      {
        geometry: new THREE.ConeGeometry(9.2, 11, 12),
        color: 0xb8583c,
        matrix: composePartMatrix(CITADEL_X + ox, cy + 31, CITADEL_Z + oz),
      },
    );
  }
  const citadelMesh = new THREE.Mesh(
    mergeColoredGeometries(citadelParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.08 }),
  );
  citadelMesh.name = 'eu-point-b-citadel';
  citadelMesh.castShadow = true;
  citadelMesh.receiveShadow = true;
  root.add(citadelMesh);

  cylinders.push({
    x: CITADEL_X,
    z: CITADEL_Z,
    minY: cy - 2,
    maxY: cy + 28,
    radius: 44,
    surface: 'structure',
  });

  // 12. Spawn & Point B Beacon (3 draw calls)
  const spawn: SpawnPoint = { position: { x: 0, y: 78, z: 0 }, yaw: 0 };
  const beacon: BeaconDef = {
    position: { x: CITADEL_X, y: CITADEL_PAD_Y + 46, z: CITADEL_Z },
    radius: 95,
    minY: CITADEL_PAD_Y + 6,
    maxY: CITADEL_PAD_Y + 260,
    label: 'Hilltop Citadel',
  };
  const beaconVisual = createBeaconVisual(beacon, 0xffcc70, 0xfff7dc);
  root.add(beaconVisual.group);

  // 13. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 14. WorldQuery
  const getWaterLevel = (_x: number, _z: number): number => 0;
  const getSurfaceType = (x: number, z: number): SurfaceType => {
    return sampleTerrainHeight(x, z) <= 0.15 ? 'water' : 'ground';
  };
  const getZoneInfo = (x: number, z: number): ZoneInfo => {
    const progress = clamp(-z / CORRIDOR_LENGTH, 0, 1);
    const h = sampleTerrainHeight(x, z);
    const colorHex = sampleColorHex(x, z, h, 0.1);
    if (progress < 0.25) {
      return { zoneIndex: 0, zoneName: 'Riverside Meadow', progress, terrainColorHex: colorHex };
    }
    if (progress < 0.78) {
      return { zoneIndex: 1, zoneName: 'Old Town & Bridges', progress, terrainColorHex: colorHex };
    }
    return { zoneIndex: 2, zoneName: 'Citadel Heights', progress, terrainColorHex: colorHex };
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
    meta: EUROPEAN_CITY_META,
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
      if (waterTex.map) {
        waterTex.map.offset.y = (waterTex.map.offset.y + dt * 0.045) % 1;
        waterTex.map.offset.x = (waterTex.map.offset.x + dt * 0.012) % 1;
      }
      if (waterTex.bumpMap) {
        waterTex.bumpMap.offset.y = (waterTex.bumpMap.offset.y + dt * 0.045) % 1;
        waterTex.bumpMap.offset.x = (waterTex.bumpMap.offset.x + dt * 0.012) % 1;
      }
    },
    createAmbientEntities(): WorldEntity[] {
      const entRng = new SeededRNG(SEED + 9001);
      return [
        createCloudLayerEntity(
          {
            id: 'eu-clouds',
            count: 64,
            minY: 280,
            maxY: 440,
            zMin: -9800,
            zMax: 1000,
            halfX: 3200,
            colorHex: 0xffe4c9,
            opacity: 0.76,
            driftX: 3.5,
            driftZ: 1.2,
          },
          entRng,
        ),
        createRiverBoatsEntity({
          id: 'eu-river-boats',
          count: 14,
          zMin: -6600,
          zMax: -200,
          riverCenterX: europeanRiverCenterX,
          waterY: 0.2,
          rng: entRng,
        }),
      ];
    },
    dispose(): void {
      skimFx.dispose();
      disposeObject3D(root);
    },
  };
}
