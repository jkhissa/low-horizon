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
} from '../terrain';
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
  skyZenithHex: 0x3b86cc,
  skyHorizonHex: 0xaddaf2,
  sunGlowHex: 0xfff0c8,
  fogColorHex: 0xc8e4f5,
  fogNear: 1300,
  fogFar: 4200,
  sunDirection: { x: 0.42, y: 0.52, z: -0.74 },
  sunColorHex: 0xfff1cf,
  sunIntensity: 1.5,
  hemiSkyHex: 0x9cd2f0,
  hemiGroundHex: 0x8c7b5c,
  hemiIntensity: 0.78,
};

const ATMOSPHERE_DESERT: AtmosphereConfig = {
  skyZenithHex: 0x628eb8,
  skyHorizonHex: 0xe6be82,
  sunGlowHex: 0xffd592,
  fogColorHex: 0xebd09e,
  fogNear: 1100,
  fogFar: 3800,
  sunDirection: { x: 0.56, y: 0.36, z: -0.74 },
  sunColorHex: 0xffdc9e,
  sunIntensity: 1.55,
  hemiSkyHex: 0xe6c89a,
  hemiGroundHex: 0xa67c4c,
  hemiIntensity: 0.72,
};

const FORTRESS_X = 0;
const FORTRESS_Z = -CORRIDOR_LENGTH;
const FORTRESS_PAD_Y = 72;

/** Normalized corridor progress t in [0, 1] along -Z. */
function corridorProgress(z: number): number {
  return clamp(-z / CORRIDOR_LENGTH, 0, 1);
}

/**
 * Analytical 3-zone terrain heightfield:
 * Zone 0 (t 0.00..0.28): Turquoise sea -> rocky coastal headlands (0..45 m)
 * Zone 1 (t 0.28..0.62): Steep terraced limestone ridge (155..230 m flanks, flyable pass ~115 m)
 * Zone 2 (t 0.62..1.00): Sun-baked arid plateau (55..105 m) & dry canyon wadis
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
  const rawRidge = 92 + flankFactor * (68 + ridgeDetail * 68) + ridgeDetail * 24;
  // Subtle limestone terracing step effect
  const terracedRidge = rawRidge - (rawRidge % 14) * 0.18;

  // Zone 2: Inland arid plateau (55..105 m) with dry canyon wadi
  const plateauMask = smoothstep(0.54, 0.7, t);
  const desertHills = fbm2D01(x * 0.0011, z * 0.0011, SEED + 59, 4);
  const mesaDetail = fbm2D(x * 0.0032, z * 0.0032, SEED + 73, 3) * 12;
  const wadiCenter = 220 * Math.sin(z * 0.0012 + 0.8);
  const wadiDist = Math.abs(x - wadiCenter);
  const wadiCarve = (1 - smoothstep(40, 160, wadiDist)) * 22;
  const plateauH = plateauMask * (62 + desertHills * 42 + mesaDetail - wadiCarve);

  // Blend the three continuous zones cleanly
  let h = coastH * (1 - plateauMask) + plateauH;
  h = Math.max(h, coastH * (1 - ridgeBand) + terracedRidge * ridgeBand);
  // Add smooth ridge lift above baseline
  h = h * (1 - ridgeBand * 0.85) + terracedRidge * (ridgeBand * 0.85);

  // Ensure open sea cleanly under Point A spawn (z > -650)
  const spawnSeaMask = 1 - smoothstep(420, 920, -z);
  if (spawnSeaMask > 0) {
    h = h * (1 - spawnSeaMask) + (-6) * spawnSeaMask;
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
  const n = fbm2D01(x * 0.0025, z * 0.0025, SEED + 101, 3);

  // Zone 0: Coastal limestone & Mediterranean olive-scrub
  const coastRock = lerpHexColor(0xd8ceb2, 0xc7bc9d, n);
  const coastGreen = lerpHexColor(0x638552, 0x839c62, n);
  let colCoast = height < 6 ? 0xe0d2a8 : lerpHexColor(coastGreen, coastRock, smoothstep(0.28, 0.55, slope));

  // Zone 1: Deep cedar-pine dark green & cool pale limestone cliffs
  const cedarForest = lerpHexColor(0x36543a, 0x4b6e49, n);
  const limestone = lerpHexColor(0xb8b2a2, 0xd4ccbc, n);
  let colRidge = lerpHexColor(cedarForest, limestone, smoothstep(0.32, 0.62, slope));
  if (height > 185) {
    colRidge = lerpHexColor(colRidge, 0xd9d2c3, smoothstep(185, 225, height));
  }

  // Zone 2: Warm sun-baked ochre hills, golden sand & terracotta sandstone
  const ochreBase = lerpHexColor(0xd4a66a, 0xe0ba7d, n);
  const sandstone = lerpHexColor(0xb97c4a, 0xc98d58, n);
  const colDesert = lerpHexColor(ochreBase, sandstone, smoothstep(0.26, 0.58, slope));

  // Smooth continuous color transition along corridor progress t
  const toRidge = smoothstep(0.22, 0.36, t);
  const toDesert = smoothstep(0.56, 0.72, t);
  const col01 = lerpHexColor(colCoast, colRidge, toRidge);
  return lerpHexColor(col01, colDesert, toDesert);
}

function buildCoastalHouseGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1, 0.85, 1),
      color: 0xf4efe6,
      matrix: composePartMatrix(0, 0.425, 0),
    },
    {
      geometry: new THREE.BoxGeometry(1.06, 0.14, 1.06),
      color: 0xe2d8c5,
      matrix: composePartMatrix(0, 0.9, 0),
    },
    {
      // Whitewashed / cobalt Mediterranean dome accent
      geometry: new THREE.SphereGeometry(0.32, 7, 5, 0, Math.PI * 2, 0, Math.PI / 2),
      color: 0x4586b5,
      matrix: composePartMatrix(0, 0.96, 0),
    },
  ]);
}

function buildLebanonCedarGeometry(): THREE.BufferGeometry {
  // Iconic flat-crowned layered Lebanon cedar
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.18, 0.28, 1.8, 5),
      color: 0x5c4330,
      matrix: composePartMatrix(0, 0.9, 0),
    },
    {
      geometry: new THREE.CylinderGeometry(1.45, 1.65, 0.55, 7),
      color: 0x2c4d35,
      matrix: composePartMatrix(0, 2.0, 0),
    },
    {
      geometry: new THREE.CylinderGeometry(1.15, 1.35, 0.5, 7),
      color: 0x355c3e,
      matrix: composePartMatrix(0.1, 2.75, -0.05),
    },
    {
      geometry: new THREE.CylinderGeometry(0.75, 1.0, 0.42, 7),
      color: 0x3f6b47,
      matrix: composePartMatrix(0, 3.4, 0),
    },
  ]);
}

function buildMedPineGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.14, 0.22, 1.5, 5),
      color: 0x634834,
      matrix: composePartMatrix(0, 0.75, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.95, 2.8, 6),
      color: 0x315437,
      matrix: composePartMatrix(0, 2.4, 0),
    },
  ]);
}

function buildSandstoneOutcropGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.DodecahedronGeometry(1.0, 0),
      color: 0xc28955,
      matrix: composePartMatrix(0, 0.5, 0, 0.1, 0.4, 0, 1.2, 0.72, 0.95),
    },
    {
      geometry: new THREE.DodecahedronGeometry(0.68, 0),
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

  // 2. Chunked Terrain (8 chunks, <=5 visible)
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'lev',
  );
  root.add(terrain.group);

  // 3. Turquoise Mediterranean Sea covering Zone 0 (1 draw call)
  const seaGeom = new THREE.PlaneGeometry(4400, 3400, 1, 1);
  seaGeom.rotateX(-Math.PI / 2);
  const seaMat = new THREE.MeshLambertMaterial({
    color: 0x269bb2,
    emissive: 0x0d3d4c,
    emissiveIntensity: 0.26,
  });
  const seaMesh = new THREE.Mesh(seaGeom, seaMat);
  seaMesh.name = 'lev-mediterranean-sea';
  seaMesh.position.set(0, 0, -900);
  seaMesh.frustumCulled = false;
  root.add(seaMesh);

  // 4. Zone 0 — ~280 Whitewashed Coastal Village Houses & Domes (1 draw call)
  const coastalHouses: InstancePlacement[] = [];
  let houseAttempts = 0;
  while (coastalHouses.length < 280 && houseAttempts < 2400) {
    houseAttempts++;
    const z = rng.range(-1050, -2450);
    const x = rng.range(-1150, 1150);
    const y = sampleTerrainHeight(x, z);
    if (y < 2.5 || y > 46) continue;

    const sx = rng.range(9, 17);
    const sy = rng.range(7, 14);
    const sz = rng.range(9, 16);
    coastalHouses.push({
      x,
      y: y - 1.0,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx,
      sy,
      sz,
      colorHex: rng.pick([0xffffff, 0xf7f2e8, 0xf0eadc, 0xfaefe2]),
    });
  }
  const coastalHouseHandle = createShuffledInstancedMesh(
    buildCoastalHouseGeometry(),
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    coastalHouses,
    rng,
    'lev-coastal-villages',
  );
  densityHandles.push(coastalHouseHandle);
  root.add(coastalHouseHandle.mesh);

  // 5. Zone 1 — ~1,000 Dark-Green Pines & Flat-Crowned Lebanon Cedars (2 draw calls)
  const cedarPlacements: InstancePlacement[] = [];
  const pinePlacements: InstancePlacement[] = [];
  const cedarTints = [0xffffff, 0xedf5e8, 0xe4eedf, 0xf2f0dc];

  let treeAttempts = 0;
  while (cedarPlacements.length + pinePlacements.length < 1000 && treeAttempts < 5200) {
    treeAttempts++;
    const z = rng.range(-2150, -5450);
    const x = rng.range(-1450, 1450);
    const y = sampleTerrainHeight(x, z);
    if (y < 26 || y > 215) continue;

    const s = rng.range(4.2, 8.8);
    const p: InstancePlacement = {
      x,
      y: y - 0.8,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.85, 1.25),
      sz: s,
      colorHex: rng.pick(cedarTints),
    };
    if (y > 95 || rng.chance(0.45)) cedarPlacements.push(p);
    else pinePlacements.push(p);
  }

  const forestMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const cedarHandle = createShuffledInstancedMesh(
    buildLebanonCedarGeometry(),
    forestMat,
    cedarPlacements,
    rng,
    'lev-cedars',
  );
  const pineHandle = createShuffledInstancedMesh(
    buildMedPineGeometry(),
    forestMat,
    pinePlacements,
    rng,
    'lev-pines',
  );
  densityHandles.push(cedarHandle, pineHandle);
  root.add(cedarHandle.mesh, pineHandle.mesh);

  // 6. Zone 2 — ~320 Desert Scrub & Sandstone Outcrops (2 draw calls)
  const rockPlacements: InstancePlacement[] = [];
  const scrubPlacements: InstancePlacement[] = [];
  const desertTints = [0xffffff, 0xf5e5cc, 0xebd7b8, 0xf2dec0];

  let desertAttempts = 0;
  while (rockPlacements.length + scrubPlacements.length < 320 && desertAttempts < 2400) {
    desertAttempts++;
    const z = rng.range(-5150, -8650);
    const x = rng.range(-1400, 1400);
    if (Math.hypot(x - FORTRESS_X, z - FORTRESS_Z) < 160) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 20) continue;

    if (rng.chance(0.42)) {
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

  const desertMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const rockHandle = createShuffledInstancedMesh(
    buildSandstoneOutcropGeometry(),
    desertMat,
    rockPlacements,
    rng,
    'lev-sandstone-outcrops',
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

  // 7. Point A Coastal Headland Marker / Harbor Beacon (1 draw call)
  const headX = 240;
  const headZ = -1260;
  const headY = Math.max(4, sampleTerrainHeight(headX, headZ));
  const headlandMarker = new THREE.Mesh(
    mergeColoredGeometries([
      {
        geometry: new THREE.CylinderGeometry(5, 6.5, 18, 8),
        color: 0xf4efe6,
        matrix: composePartMatrix(headX, headY + 9, headZ),
      },
      {
        geometry: new THREE.ConeGeometry(6, 5, 8),
        color: 0x3b7ca8,
        matrix: composePartMatrix(headX, headY + 20.5, headZ),
      },
    ]),
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  headlandMarker.name = 'lev-headland-tower';
  root.add(headlandMarker);
  cylinders.push({
    x: headX,
    z: headZ,
    minY: headY - 2,
    maxY: headY + 23,
    radius: 7,
    surface: 'structure',
  });

  // 8. Point B Ancient Hilltop Stone Fortress & Desert Oasis (1 merged draw call + colliders)
  const fy = FORTRESS_PAD_Y;
  const fortParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [
    // Stepped sandstone bastion terrace
    {
      geometry: new THREE.BoxGeometry(88, 10, 88),
      color: 0xb88b58,
      matrix: composePartMatrix(FORTRESS_X, fy + 3, FORTRESS_Z),
    },
    // Inner keep walls (top at fy + 24 = 96 m)
    {
      geometry: new THREE.BoxGeometry(58, 16, 58),
      color: 0xd4a972,
      matrix: composePartMatrix(FORTRESS_X, fy + 13, FORTRESS_Z),
    },
    // Central domed keep
    {
      geometry: new THREE.BoxGeometry(26, 12, 26),
      color: 0xdeb782,
      matrix: composePartMatrix(FORTRESS_X, fy + 21, FORTRESS_Z),
    },
    // Lush turquoise oasis pool beside the fortress gate
    {
      geometry: new THREE.CylinderGeometry(26, 26, 1.4, 14),
      color: 0x2ca6a4,
      matrix: composePartMatrix(FORTRESS_X + 68, fy + 0.4, FORTRESS_Z + 38),
    },
    // Oasis grass rim
    {
      geometry: new THREE.CylinderGeometry(34, 38, 1.0, 14),
      color: 0x678f4a,
      matrix: composePartMatrix(FORTRESS_X + 68, fy - 0.1, FORTRESS_Z + 38),
    },
  ];
  // Four square crenellated fortress watchtowers (top at fy + 26 = 98 m)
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
  // 8 Oasis date palms ringing the spring pool (merged right into the landmark for 0 extra draw calls!)
  for (let p = 0; p < 8; p++) {
    const a = (p / 8) * Math.PI * 2 + 0.3;
    const px = FORTRESS_X + 68 + Math.cos(a) * 30;
    const pz = FORTRESS_Z + 38 + Math.sin(a) * 30;
    fortParts.push(
      {
        geometry: new THREE.CylinderGeometry(0.6, 1.0, 11, 5),
        color: 0x7a5738,
        matrix: composePartMatrix(px, fy + 5.5, pz, 0.08, a, 0.08),
      },
      {
        geometry: new THREE.ConeGeometry(5.2, 3.2, 6),
        color: 0x4b7d3b,
        matrix: composePartMatrix(px, fy + 11.4, pz, Math.PI, a, 0),
      },
    );
  }

  const fortressMesh = new THREE.Mesh(
    mergeColoredGeometries(fortParts),
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  fortressMesh.name = 'lev-point-b-fortress';
  root.add(fortressMesh);

  // Fortress collider maxY = fy + 27 = 99 m (19 m safely below beacon.position.y = 118 m)
  boxes.push({
    minX: FORTRESS_X - 38,
    maxX: FORTRESS_X + 38,
    minY: fy - 2,
    maxY: fy + 27,
    minZ: FORTRESS_Z - 38,
    maxZ: FORTRESS_Z + 38,
    surface: 'structure',
  });

  // 9. Spawn & Point B Beacon (3 draw calls)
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

  // 10. Surface Skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 11. WorldQuery
  const getWaterLevel = (_x: number, z: number): number => {
    // Sea water exists only in the coastal zone (z > -2550, t < ~0.30)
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
    const colorHex =
      z > -2550 && h <= 0.15 ? 0x269bb2 : sampleColorHex(x, z, h, 0.14);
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
            count: 48,
            minY: 290,
            maxY: 450,
            zMin: -9300,
            zMax: 600,
            halfX: 1950,
            colorHex: 0xfff5e4,
            opacity: 0.68,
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
