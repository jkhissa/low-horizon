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

const ATMOSPHERE: AtmosphereConfig = {
  skyZenithHex: 0x455e88,
  skyHorizonHex: 0xf4a87e,
  sunGlowHex: 0xffd596,
  fogColorHex: 0xe8b58e,
  fogNear: 1250,
  fogFar: 4100,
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

  // Gently leveled riverside urban terrace (8.5..14.5 m) so city blocks sit naturally on streets
  const terraceNoise = fbm2D01(x * 0.0014, z * 0.0014, SEED + 11, 3);
  const urbanH = 8.8 + terraceNoise * 5.6;

  // Rolling hills rising beyond |x - xr| > 420 m up to 48..162 m
  const hillMask = smoothstep(395, 1280, distRiver);
  const hillPrimary = fbm2D01(x * 0.00075, z * 0.00075, SEED + 29, 4);
  const hillDetail = fbm2D(x * 0.0024, z * 0.0024, SEED + 53, 3) * 14;
  const hillH = hillMask * (50 + hillPrimary * 98 + hillDetail);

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

  // Cobblestone / sunlit terrace near citadel
  if (citadelDist < 125) {
    return lerpHexColor(0xcab693, 0xa89270, smoothstep(0.15, 0.45, slope));
  }

  // Stone river quay promenade apron
  if (distRiver >= 52 && distRiver < 84 && -z > 200 && -z < 6700) {
    return 0xbca98b;
  }

  // Organized urban street & courtyard paving inside the historic town footprint
  if (distRiver < 405 && height < 24 && -z > 260 && -z < 6750) {
    const patch = fbm2D01(x * 0.0042, z * 0.0042, SEED + 71, 2);
    // Warm cobblestone avenues blending with leafy garden courtyards
    return lerpHexColor(0x9d9476, 0x7b8c58, smoothstep(0.45, 0.78, patch));
  }

  // Rolling countryside vineyards, lush meadows & golden-hour slopes
  const grassVar = fbm2D01(x * 0.0017, z * 0.0017, SEED + 97, 3);
  const forestMask = sampleForestDensity(x, z, SEED + 401);
  let col = lerpHexColor(0x6e854c, 0x9ba05a, grassVar);
  // Deepen woodland floor slightly beneath forest patches for grounded realism
  col = lerpHexColor(col, 0x4f683c, forestMask * 0.42);
  if (height > 88) {
    col = lerpHexColor(col, 0x8b7e64, smoothstep(88, 150, height));
  }
  if (slope > 0.36) {
    col = lerpHexColor(col, 0x9c8b75, smoothstep(0.36, 0.68, slope));
  }
  return col;
}

/** Gabled European townhouse with facade atlas, terracotta roof, dormer, and chimney. */
function buildTerracottaTownhouseGeometry(): THREE.BufferGeometry {
  // Pitched prism roof built from a 3-sided cylinder rotated horizontally along X
  const roofPrism = new THREE.CylinderGeometry(0.56, 0.56, 1.04, 3);
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 1.0, 0.96),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.5, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      // Pitched gable roof
      geometry: roofPrism,
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.18, 0, Math.PI / 6, 0, Math.PI / 2, 0.84, 1.0, 1.06),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      // Brick chimney
      geometry: new THREE.BoxGeometry(0.14, 0.32, 0.14),
      color: 0xb8684b,
      matrix: composePartMatrix(0.28, 1.42, -0.18),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      // Front dormer window accent
      geometry: new THREE.BoxGeometry(0.22, 0.18, 0.22),
      color: 0xf0e4cf,
      matrix: composePartMatrix(-0.14, 1.18, 0.3),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

/** Parisian / Central-European slate mansard apartment block. */
function buildSlateMansardGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 1.0, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.5, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      // Stone cornice band
      geometry: new THREE.BoxGeometry(1.05, 0.08, 1.05),
      color: 0xe4d5bc,
      matrix: composePartMatrix(0, 1.02, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      // Steep truncated mansard roof (4-sided frustum)
      geometry: new THREE.CylinderGeometry(0.54, 0.74, 0.36, 4),
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.24, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      // Twin mansard chimneys
      geometry: new THREE.BoxGeometry(0.12, 0.26, 0.12),
      color: 0xd6c6ae,
      matrix: composePartMatrix(-0.24, 1.46, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.12, 0.26, 0.12),
      color: 0xd6c6ae,
      matrix: composePartMatrix(0.24, 1.46, 0),
      uvRect: ATLAS_WALL_UV,
    },
  ]);
}

/** Grand hipped-roof corner / courtyard building with attic trim. */
function buildHippedCornerBuildingGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 1.0, 1.0),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.5, 0),
      uvRect: ATLAS_WALL_UV,
    },
    {
      geometry: new THREE.ConeGeometry(0.76, 0.44, 4),
      color: 0xffffff,
      matrix: composePartMatrix(0, 1.22, 0, 0, Math.PI / 4, 0),
      uvRect: ATLAS_ROOF_UV,
    },
    {
      geometry: new THREE.BoxGeometry(0.14, 0.28, 0.14),
      color: 0xc27756,
      matrix: composePartMatrix(0.22, 1.38, 0.22),
      uvRect: ATLAS_ROOF_UV,
    },
  ]);
}

function buildOakTreeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.16, 0.28, 1.45, 5, 1, true),
      color: 0x624835,
      matrix: composePartMatrix(0, 0.72, 0),
    },
    {
      geometry: new THREE.IcosahedronGeometry(1.22, 0),
      color: 0x56773f,
      matrix: composePartMatrix(0, 2.05, 0, 0.1, 0.3, 0, 1.08, 0.82, 1.05),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.88, 0),
      color: 0x6f8d49,
      matrix: composePartMatrix(0.48, 2.55, 0.22, 0, 0.6, 0, 1.0, 0.85, 0.96),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.76, 0),
      color: 0x7e9950,
      matrix: composePartMatrix(-0.42, 2.48, -0.25, 0.2, 0.1, 0),
    },
  ]);
}

function buildGoldenMapleGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.14, 0.24, 1.4, 5, 1, true),
      color: 0x5c4230,
      matrix: composePartMatrix(0, 0.7, 0),
    },
    {
      geometry: new THREE.IcosahedronGeometry(1.12, 0),
      color: 0x7e8a42,
      matrix: composePartMatrix(0, 2.0, 0, 0, 0.4, 0, 1.05, 0.9, 1.0),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.84, 0),
      color: 0xa89246,
      matrix: composePartMatrix(-0.35, 2.55, 0.25),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.68, 0),
      color: 0xc28644,
      matrix: composePartMatrix(0.38, 2.68, -0.18),
    },
  ]);
}

function buildPoplarTreeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.11, 0.18, 1.1, 5, 1, true),
      color: 0x5e4533,
      matrix: composePartMatrix(0, 0.55, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.66, 2.4, 6, 1, true),
      color: 0x4f713e,
      matrix: composePartMatrix(0, 2.0, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.52, 2.2, 6, 1, true),
      color: 0x628548,
      matrix: composePartMatrix(0, 3.3, 0),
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

  // 1. Atmospheric Sky Dome (1 draw call)
  const sky = createSkyDome(ATMOSPHERE);
  root.add(sky.mesh);

  // 2. High-Res Smooth Chunked Terrain (144x48/chunk, detail + bump texture, receives shadows)
  const terrainTex = createTerrainDetailTexture('european', SEED + 101);
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'eu',
    {
      map: terrainTex.map,
      bumpMap: terrainTex.bumpMap,
      bumpScale: 0.55,
      roughness: 0.92,
      metalness: 0.02,
    },
  );
  root.add(terrain.group);

  // 3. Living Golden-Hour River Surface with Animated Water Ripples (1 draw call)
  const waterTex = createWaterRippleTexture('river', SEED + 202, 18, 62);
  const waterGeom = new THREE.PlaneGeometry(2400, 8400, 1, 1);
  waterGeom.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: waterTex.map ? 0xdce8ee : 0x527d8f,
    map: waterTex.map,
    bumpMap: waterTex.bumpMap,
    bumpScale: 0.35,
    roughness: 0.24,
    metalness: 0.14,
    emissive: 0x3b2c1f,
    emissiveIntensity: 0.18,
  });
  const waterMesh = new THREE.Mesh(waterGeom, waterMat);
  waterMesh.name = 'eu-river-water';
  waterMesh.position.set(0, 0, -3400);
  waterMesh.receiveShadow = true;
  waterMesh.frustumCulled = false;
  root.add(waterMesh);

  // 4. Five Stone Arched Bridges aligned to road axes (1 draw call + colliders)
  const bridgeZs = [-1100, -2300, -3550, -4850, -6100];
  const bridgeParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];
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

    // Main stone roadway deck
    bridgeParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xcab699,
      matrix: toWorld(0, deckY, 0, spanLen, 3.2, deckW),
    });
    // Parapets + stone lamp pillars
    bridgeParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xdccbb0,
      matrix: toWorld(0, deckY + 2.3, deckW * 0.45, spanLen, 1.5, 1.4),
    });
    bridgeParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xdccbb0,
      matrix: toWorld(0, deckY + 2.3, -deckW * 0.45, spanLen, 1.5, 1.4),
    });
    // 4 stone piers framing a wide 56m central skimmable arch
    for (const pierX of [-64, -30, 30, 64]) {
      bridgeParts.push({
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xa69076,
        matrix: toWorld(pierX, deckY * 0.48, 0, 9.2, deckY + 2, deckW + 3.4),
      });
    }

    // Colliders: upper deck box (flyable underneath central arch!) + two abutment pier boxes
    boxes.push({
      minX: cx - 86,
      maxX: cx + 86,
      minY: deckY - 1.8,
      maxY: deckY + 3.2,
      minZ: bz - 11,
      maxZ: bz + 11,
      surface: 'structure',
    });
    boxes.push({
      minX: cx - 70,
      maxX: cx - 25,
      minY: -2,
      maxY: deckY,
      minZ: bz - 10,
      maxZ: bz + 10,
      surface: 'structure',
    });
    boxes.push({
      minX: cx + 25,
      maxX: cx + 70,
      minY: -2,
      maxY: deckY,
      minZ: bz - 10,
      maxZ: bz + 10,
      surface: 'structure',
    });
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
  const quayParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];
  const quayStep = 80;
  for (let z = -260; z >= -6580; z -= quayStep) {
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
      // Dressed stone quay retaining wall + riverside promenade terrace
      quayParts.push({
        geometry: new THREE.BoxGeometry(14, wallH, segLen),
        color: 0xbda88a,
        matrix: composePartMatrix(qx, wallH * 0.5 - 2.2, qz, 0, yaw, 0),
      });
      // Low stone parapet coping right at the water's edge
      const px = xr + side * nx * 56;
      const pz = zMid + side * nz * 56;
      quayParts.push({
        geometry: new THREE.BoxGeometry(1.8, 1.3, segLen),
        color: 0xd6c5a9,
        matrix: composePartMatrix(px, bankY + 0.55, pz, 0, yaw, 0),
      });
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
  const landmarkParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];

  for (const spot of landmarkSpots) {
    const lx = europeanRiverCenterX(spot.z) + spot.side * 155;
    const ly = sampleTerrainHeight(lx, spot.z);
    landmarkCenters.push({ x: lx, z: spot.z });

    // Paved public plaza apron beneath each landmark
    landmarkParts.push({
      geometry: new THREE.CylinderGeometry(42, 44, 1.2, 16),
      color: 0xd2c0a2,
      matrix: composePartMatrix(lx, ly + 0.2, spot.z),
    });

    if (spot.style === 'spire') {
      landmarkParts.push({
        geometry: new THREE.BoxGeometry(28, 22, 42),
        color: 0xdecbb2,
        matrix: composePartMatrix(lx, ly + 11, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.BoxGeometry(9, 36, 9),
        color: 0xd4be9f,
        matrix: composePartMatrix(lx - 9, ly + 18, spot.z + 15),
      });
      landmarkParts.push({
        geometry: new THREE.BoxGeometry(9, 36, 9),
        color: 0xd4be9f,
        matrix: composePartMatrix(lx + 9, ly + 18, spot.z + 15),
      });
      landmarkParts.push({
        geometry: new THREE.ConeGeometry(5.6, 26, 4),
        color: 0x547269,
        matrix: composePartMatrix(lx - 9, ly + 49, spot.z + 15, 0, Math.PI / 4, 0),
      });
      landmarkParts.push({
        geometry: new THREE.ConeGeometry(5.6, 26, 4),
        color: 0x547269,
        matrix: composePartMatrix(lx + 9, ly + 49, spot.z + 15, 0, Math.PI / 4, 0),
      });
      cylinders.push({ x: lx, z: spot.z + 8, minY: ly, maxY: ly + 62, radius: 17, surface: 'structure' });
    } else if (spot.style === 'dome') {
      landmarkParts.push({
        geometry: new THREE.BoxGeometry(36, 20, 36),
        color: 0xe8d7bd,
        matrix: composePartMatrix(lx, ly + 10, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.CylinderGeometry(13, 14, 14, 14),
        color: 0xdcc7a9,
        matrix: composePartMatrix(lx, ly + 26, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.SphereGeometry(13, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
        color: 0x548a7c,
        matrix: composePartMatrix(lx, ly + 33, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.ConeGeometry(2.6, 11, 8),
        color: 0xe6be6a,
        matrix: composePartMatrix(lx, ly + 49, spot.z),
      });
      cylinders.push({ x: lx, z: spot.z, minY: ly, maxY: ly + 54, radius: 18, surface: 'structure' });
    } else {
      landmarkParts.push({
        geometry: new THREE.BoxGeometry(16, 42, 16),
        color: 0xd2ba99,
        matrix: composePartMatrix(lx, ly + 21, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.ConeGeometry(11.5, 18, 4),
        color: 0xb8583c,
        matrix: composePartMatrix(lx, ly + 50, spot.z, 0, Math.PI / 4, 0),
      });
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

  // 7. Human-Planned Street Grid & Contiguous Courtyard City Blocks (~1,350 buildings, 3 draw calls)
  const terracottaPlacements: InstancePlacement[] = [];
  const slatePlacements: InstancePlacement[] = [];
  const cornerPlacements: InstancePlacement[] = [];
  const plazaTreeSpots: Array<{ x: number; z: number }> = [];

  const warmWallTints = [0xffffff, 0xfaf0e4, 0xf4e6d6, 0xefe0ce, 0xfdf3e6, 0xeae0d2];

  const isReservedCorridorSpace = (x: number, z: number): boolean => {
    // Keep cross-town bridge approach avenues wide & unobstructed
    for (const bz of bridgeZs) {
      if (Math.abs(z - bz) < 26 && Math.abs(x - europeanRiverCenterX(bz)) < 380) return true;
    }
    for (const lc of landmarkCenters) {
      if (Math.hypot(x - lc.x, z - lc.z) < 62) return true;
    }
    if (Math.hypot(x - CITADEL_X, z - CITADEL_Z) < 195) return true;
    if (Math.hypot(x - 125, z + 20) < 120) return true;
    return false;
  };

  // Rectangular European block grid following the winding river corridor:
  // Block dimensions: 68 m lateral x 86 m longitudinal, separated by 18 m avenues & 16 m side streets
  const blockStepZ = 104;
  const tierCenters = [118, 202, 286]; // 3 planned historic urban tiers from quay outward

  for (let row = 0; row < 60; row++) {
    const bz = -380 - row * blockStepZ;
    if (bz < -6620) break;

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

        // Outer tier tapers organically into hillside parks & villas
        if (tierIdx === 2 && rng.chance(0.38)) continue;
        if (tierIdx === 1 && (bz > -620 || bz < -6280) && rng.chance(0.45)) continue;

        const centerY = sampleTerrainHeight(blockCX, blockCZ);
        if (centerY < 6.0 || centerY > 36) continue;

        // Reserve blocks adjacent to landmarks or periodic neighborhood squares as leafy parks
        const nearLandmark = landmarkCenters.some(
          (lc) => Math.hypot(blockCX - lc.x, blockCZ - lc.z) < 105,
        );
        if (nearLandmark || (tierIdx === 1 && row % 8 === 4)) {
          for (let px = -22; px <= 22; px += 22) {
            for (let pz = -26; pz <= 26; pz += 26) {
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
        const blockHBase = tierIdx === 0 ? rng.range(16, 23) : tierIdx === 1 ? rng.range(13, 20) : rng.range(10, 15);

        // Contiguous perimeter courtyard block: 6 joined wings forming an unmistakable European courtyard block
        const halfW = 24;
        const halfL = 29;
        const slots: Array<{ lx: number; lz: number; w: number; d: number; yawOff: number; corner: boolean }> = [
          // 2 anchor corners + 2 long riverside/avenue wings + 2 cross-street wings
          { lx: -halfW, lz: -halfL, w: 20, d: 20, yawOff: 0, corner: true },
          { lx: halfW, lz: halfL, w: 20, d: 20, yawOff: Math.PI, corner: true },
          { lx: -halfW, lz: 8, w: 18, d: 34, yawOff: Math.PI / 2, corner: false },
          { lx: halfW, lz: -8, w: 18, d: 34, yawOff: -Math.PI / 2, corner: false },
          { lx: 8, lz: -halfL, w: 34, d: 18, yawOff: 0, corner: false },
          { lx: -8, lz: halfL, w: 34, d: 18, yawOff: Math.PI, corner: false },
        ];

        if (rng.chance(0.75)) {
          plazaTreeSpots.push({ x: blockCX, z: blockCZ });
        }

        for (const s of slots) {
          if (tierIdx === 2 && !s.corner && rng.chance(0.35)) continue;

          const wx = blockCX + s.lx * cosY + s.lz * sinY;
          const wz = blockCZ - s.lx * sinY + s.lz * cosY;

          if (Math.abs(wx - europeanRiverCenterX(wz)) < 82) continue;
          if (isReservedCorridorSpace(wx, wz)) continue;

          const wy = sampleTerrainHeight(wx, wz);
          if (wy < 6.0 || wy > 42) continue;

          const sy = blockHBase * rng.range(0.86, 1.18);
          const p: InstancePlacement = {
            x: wx,
            y: wy - 1.5,
            z: wz,
            ry: roadYaw + s.yawOff,
            sx: s.w * rng.range(0.95, 1.04),
            sy,
            sz: s.d * rng.range(0.95, 1.04),
            colorHex: rng.pick(warmWallTints),
          };

          if (s.corner) {
            cornerPlacements.push(p);
          } else if (blockStyleRoll < 0.56) {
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

  const terracottaMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: terracottaAtlas,
    roughness: 0.84,
    metalness: 0.04,
  });
  const slateMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: slateAtlas,
    roughness: 0.8,
    metalness: 0.06,
  });
  const cornerMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: cornerAtlas,
    roughness: 0.84,
    metalness: 0.04,
  });

  const terracottaHandle = createShuffledInstancedMesh(
    buildTerracottaTownhouseGeometry(),
    terracottaMat,
    terracottaPlacements,
    rng,
    'eu-houses-terracotta',
    { castShadow: true, receiveShadow: true },
  );
  const slateHandle = createShuffledInstancedMesh(
    buildSlateMansardGeometry(),
    slateMat,
    slatePlacements,
    rng,
    'eu-houses-slate',
    { castShadow: true, receiveShadow: true },
  );
  const cornerHandle = createShuffledInstancedMesh(
    buildHippedCornerBuildingGeometry(),
    cornerMat,
    cornerPlacements,
    rng,
    'eu-houses-corner',
    { castShadow: true, receiveShadow: true },
  );
  densityHandles.push(terracottaHandle, slateHandle, cornerHandle);
  root.add(terracottaHandle.mesh, slateHandle.mesh, cornerHandle.mesh);

  // 8. Dense Realistic Noise-Masked Forests + Ordered Boulevard & Plaza Trees (~5,050 trees, 3 draw calls)
  const oakPlacements: InstancePlacement[] = [];
  const maplePlacements: InstancePlacement[] = [];
  const poplarPlacements: InstancePlacement[] = [];
  const foliageTints = [0xffffff, 0xf3f2d6, 0xeae5c8, 0xdde7cd, 0xf8e7c6, 0xe5ebd0];

  // 8a. Evenly spaced boulevard trees (28 m rhythm) lining both stone river embankments
  for (let z = -280; z >= -6580; z -= 28) {
    const xr = europeanRiverCenterX(z);
    for (const side of [-1, 1] as const) {
      const tx = xr + side * 74;
      if (isReservedCorridorSpace(tx, z)) continue;
      const ty = sampleTerrainHeight(tx, z);
      if (ty < 5.5) continue;
      const s = rng.range(4.2, 5.6);
      poplarPlacements.push({
        x: tx,
        y: ty - 0.4,
        z,
        ry: rng.range(0, Math.PI * 2),
        sx: s,
        sy: s * rng.range(0.95, 1.15),
        sz: s,
        colorHex: rng.pick(foliageTints),
      });
    }
  }

  // 8b. Leafy urban plaza & courtyard park trees
  for (const pt of plazaTreeSpots) {
    if (isReservedCorridorSpace(pt.x, pt.z)) continue;
    const ty = sampleTerrainHeight(pt.x, pt.z);
    if (ty < 5.5) continue;
    const s = rng.range(4.4, 6.4);
    oakPlacements.push({
      x: pt.x,
      y: ty - 0.5,
      z: pt.z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.9, 1.15),
      sz: s,
      colorHex: rng.pick(foliageTints),
    });
  }

  // 8c. Dense noise-masked rolling-hill woodlands (continuous groves with scenic clearings)
  let treeAttempts = 0;
  const targetTotalTrees = 5100;
  while (
    oakPlacements.length + maplePlacements.length + poplarPlacements.length < targetTotalTrees &&
    treeAttempts < 28000
  ) {
    treeAttempts++;
    const z = rng.range(420, -7850);
    const xr = europeanRiverCenterX(z);
    const side = rng.chance(0.5) ? 1 : -1;
    const dist = rng.range(405, 1650);
    const x = xr + side * dist;

    if (Math.hypot(x - CITADEL_X, z - CITADEL_Z) < 145) continue;
    if (Math.hypot(x - 125, z + 20) < 105) continue;

    // Noise-masked forest patches create lush continuous woodlands + sunlit meadows
    const forestMask = sampleForestDensity(x, z, SEED + 401);
    if (forestMask < 0.14 || rng.next() > 0.12 + forestMask * 0.88) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 6.0 || y > 160) continue;

    const s = rng.range(4.4, 8.8) * (0.85 + forestMask * 0.3);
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
    if (pick < 0.52) {
      oakPlacements.push(p);
    } else if (pick < 0.82) {
      maplePlacements.push(p);
    } else {
      poplarPlacements.push(p);
    }
  }

  const treeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
  });
  const oakHandle = createShuffledInstancedMesh(
    buildOakTreeGeometry(),
    treeMat,
    oakPlacements,
    rng,
    'eu-trees-oak',
    { castShadow: true, receiveShadow: false },
  );
  const mapleHandle = createShuffledInstancedMesh(
    buildGoldenMapleGeometry(),
    treeMat,
    maplePlacements,
    rng,
    'eu-trees-maple',
    { castShadow: true, receiveShadow: false },
  );
  const poplarHandle = createShuffledInstancedMesh(
    buildPoplarTreeGeometry(),
    treeMat,
    poplarPlacements,
    rng,
    'eu-trees-poplar',
    { castShadow: false, receiveShadow: false },
  );
  densityHandles.push(oakHandle, mapleHandle, poplarHandle);
  root.add(oakHandle.mesh, mapleHandle.mesh, poplarHandle.mesh);

  // 9. Point A Riverside Meadow Airstrip Marker (1 draw call)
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

  // 10. Point B Hilltop Citadel (1 merged draw call + colliders safely below beacon.position.y)
  const cy = CITADEL_PAD_Y;
  const citadelParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [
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

  // 11. Spawn & Point B Beacon (3 draw calls)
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

  // 12. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 13. WorldQuery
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
      // Gentle living water ripple drift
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
            count: 54,
            minY: 270,
            maxY: 425,
            zMin: -8800,
            zMax: 600,
            halfX: 1950,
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
