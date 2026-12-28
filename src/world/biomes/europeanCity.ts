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
} from '../terrain';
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
  skyZenithHex: 0x4a628a,
  skyHorizonHex: 0xf4a882,
  sunGlowHex: 0xffd296,
  fogColorHex: 0xe8b38c,
  fogNear: 1200,
  fogFar: 3900,
  sunDirection: { x: -0.68, y: 0.24, z: -0.69 },
  sunColorHex: 0xffd296,
  sunIntensity: 1.45,
  hemiSkyHex: 0xf6c39c,
  hemiGroundHex: 0x5d4c42,
  hemiIntensity: 0.72,
};

const CITADEL_X = 0;
const CITADEL_Z = -CORRIDOR_LENGTH;
const CITADEL_PAD_Y = 52;

/** Winding river centerline xr(z). */
export function europeanRiverCenterX(z: number): number {
  return 240 * Math.sin(z * 0.00085) + 110 * Math.sin(z * 0.0021);
}

/** Analytical terrain heightfield for European Cityscape. */
function sampleTerrainHeight(x: number, z: number): number {
  const xr = europeanRiverCenterX(z);
  const distRiver = Math.abs(x - xr);

  // Fade the river out gracefully before the hilltop citadel rises at z = -7400
  const citadelDist = Math.hypot(x - CITADEL_X, z - CITADEL_Z);
  const riverFade = 1 - smoothstep(6600, 7150, -z);

  // Base urban terrace height (8..16 m)
  const terraceNoise = fbm2D01(x * 0.0016, z * 0.0016, SEED + 11, 3);
  const urbanH = 8.5 + terraceNoise * 7.5;

  // Rolling hills rising beyond |x - xr| > 420 m up to 45..155 m
  const hillMask = smoothstep(380, 1280, distRiver);
  const hillPrimary = fbm2D01(x * 0.00075, z * 0.00075, SEED + 29, 4);
  const hillDetail = fbm2D(x * 0.0024, z * 0.0024, SEED + 53, 3) * 14;
  const hillH = hillMask * (48 + hillPrimary * 96 + hillDetail);

  // River bed carving (-4.5 m center, rising to bank between 52..82 m)
  const bankT = smoothstep(50, 84, distRiver);
  const carvedUrban = (-4.5) * (1 - bankT) + urbanH * bankT;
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
    return 0x6f745e; // river mud/gravel bed beneath water
  }

  const xr = europeanRiverCenterX(z);
  const distRiver = Math.abs(x - xr);
  const citadelDist = Math.hypot(x - CITADEL_X, z - CITADEL_Z);

  // Cobblestone / sunlit terrace near citadel
  if (citadelDist < 120) {
    return lerpHexColor(0xc9b48f, 0xa89270, smoothstep(0.15, 0.45, slope));
  }

  // Urban riverfront terraces: warm golden park grass & sunlit stone avenues
  if (distRiver < 420 && height < 24) {
    const patch = fbm2D01(x * 0.0045, z * 0.0045, SEED + 71, 2);
    return lerpHexColor(0x7c8f58, 0xb8a378, smoothstep(0.35, 0.72, patch));
  }

  // Rolling countryside vineyards & sunlit slopes
  const grassVar = fbm2D01(x * 0.0018, z * 0.0018, SEED + 97, 3);
  let col = lerpHexColor(0x6d844c, 0x9aa05c, grassVar);
  if (height > 85) {
    col = lerpHexColor(col, 0x8a7d62, smoothstep(85, 145, height));
  }
  if (slope > 0.36) {
    col = lerpHexColor(col, 0x998772, smoothstep(0.36, 0.68, slope));
  }
  return col;
}

function buildHouseGeometry(roofHex: number, wallHex: number): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: wallHex,
      matrix: composePartMatrix(0, 0.5, 0),
    },
    {
      // Pitched 4-sided hip/gable roof
      geometry: new THREE.ConeGeometry(0.76, 0.48, 4),
      color: roofHex,
      matrix: composePartMatrix(0, 1.24, 0, 0, Math.PI / 4, 0),
    },
  ]);
}

function buildBroadleafTreeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.18, 0.28, 1.4, 5),
      color: 0x6b4f3a,
      matrix: composePartMatrix(0, 0.7, 0),
    },
    {
      geometry: new THREE.DodecahedronGeometry(1.15, 0),
      color: 0x6b8749,
      matrix: composePartMatrix(0, 2.1, 0, 0.2, 0.3, 0, 1.0, 0.85, 1.0),
    },
    {
      geometry: new THREE.DodecahedronGeometry(0.82, 0),
      color: 0x899b52,
      matrix: composePartMatrix(0.45, 2.55, 0.2, 0, 0.6, 0),
    },
  ]);
}

function buildPoplarTreeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.12, 0.18, 1.1, 5),
      color: 0x624835,
      matrix: composePartMatrix(0, 0.55, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.65, 3.6, 6),
      color: 0x5c7c46,
      matrix: composePartMatrix(0, 2.7, 0),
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

  // 1. Sky dome (1 draw call)
  const sky = createSkyDome(ATMOSPHERE);
  root.add(sky.mesh);

  // 2. Chunked vertex-colored terrain (8 chunks, <=5 visible)
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'eu',
  );
  root.add(terrain.group);

  // 3. Golden-hour river surface (1 draw call)
  const waterGeom = new THREE.PlaneGeometry(2400, 8400, 1, 1);
  waterGeom.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshLambertMaterial({
    color: 0x527d8f,
    emissive: 0x4a3423,
    emissiveIntensity: 0.26,
  });
  const waterMesh = new THREE.Mesh(waterGeom, waterMat);
  waterMesh.name = 'eu-river-water';
  waterMesh.position.set(0, 0, -3400);
  waterMesh.frustumCulled = false;
  root.add(waterMesh);

  // 4. Five stone arched bridges merged into 1 draw call + collidable deck & piers
  const bridgeZs = [-1100, -2300, -3550, -4850, -6100];
  const bridgeParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [];
  const deckY = 15.5;

  for (const bz of bridgeZs) {
    const cx = europeanRiverCenterX(bz);
    const dx = europeanRiverCenterX(bz - 20) - europeanRiverCenterX(bz + 20);
    // River tangent along -Z is (dx, -40); bridge span (+X) aligns perpendicular to river
    const rotY = Math.atan2(-dx, 40);

    // Bridge spans 172 m across river
    const spanLen = 172;
    const deckW = 16;

    // Transform bridge-local (lx along span, ly up, lz along river) matching Three.js Y-rotation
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
      color: 0xc9b599,
      matrix: toWorld(0, deckY, 0, spanLen, 3.2, deckW),
    });
    // Left & right low parapets
    bridgeParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xd8c6aa,
      matrix: toWorld(0, deckY + 2.3, deckW * 0.45, spanLen, 1.5, 1.4),
    });
    bridgeParts.push({
      geometry: new THREE.BoxGeometry(1, 1, 1),
      color: 0xd8c6aa,
      matrix: toWorld(0, deckY + 2.3, -deckW * 0.45, spanLen, 1.5, 1.4),
    });
    // 4 stone piers framing a wide 56m central skimmable arch
    for (const pierX of [-64, -30, 30, 64]) {
      bridgeParts.push({
        geometry: new THREE.BoxGeometry(1, 1, 1),
        color: 0xa89278,
        matrix: toWorld(pierX, deckY * 0.48, 0, 9, deckY + 2, deckW + 3),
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
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  bridgesMesh.name = 'eu-bridges';
  bridgesMesh.frustumCulled = false;
  root.add(bridgesMesh);

  // 5. Five prominent Cathedral Spires / Domes / Clock Towers (1 merged draw call + colliders)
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

    if (spot.style === 'spire') {
      // Gothic twin-spire cathedral (total height ~62 m)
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
        color: 0x5c756c,
        matrix: composePartMatrix(lx - 9, ly + 49, spot.z + 15, 0, Math.PI / 4, 0),
      });
      landmarkParts.push({
        geometry: new THREE.ConeGeometry(5.6, 26, 4),
        color: 0x5c756c,
        matrix: composePartMatrix(lx + 9, ly + 49, spot.z + 15, 0, Math.PI / 4, 0),
      });
      cylinders.push({ x: lx, z: spot.z + 8, minY: ly, maxY: ly + 62, radius: 17, surface: 'structure' });
    } else if (spot.style === 'dome') {
      // Baroque copper-domed basilica (total height ~54 m)
      landmarkParts.push({
        geometry: new THREE.BoxGeometry(36, 20, 36),
        color: 0xe8d7bd,
        matrix: composePartMatrix(lx, ly + 10, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.CylinderGeometry(13, 14, 14, 10),
        color: 0xdcc7a9,
        matrix: composePartMatrix(lx, ly + 26, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.SphereGeometry(13, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2),
        color: 0x5a8c7e,
        matrix: composePartMatrix(lx, ly + 33, spot.z),
      });
      landmarkParts.push({
        geometry: new THREE.ConeGeometry(2.6, 11, 6),
        color: 0xe6be6a,
        matrix: composePartMatrix(lx, ly + 49, spot.z),
      });
      cylinders.push({ x: lx, z: spot.z, minY: ly, maxY: ly + 54, radius: 18, surface: 'structure' });
    } else {
      // Tall medieval stone clock tower (total height ~58 m)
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
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  landmarksMesh.name = 'eu-cathedrals-and-towers';
  landmarksMesh.frustumCulled = false;
  root.add(landmarksMesh);

  // 6. ~900 Instanced European town blocks (2 draw calls: terracotta + slate pitched roofs)
  const terracottaPlacements: InstancePlacement[] = [];
  const slatePlacements: InstancePlacement[] = [];
  const warmTints = [0xffffff, 0xf8ebe0, 0xf2e1d2, 0xead8c8, 0xfceee2];

  const isNearBridgeOrLandmark = (x: number, z: number): boolean => {
    for (const bz of bridgeZs) {
      if (Math.abs(z - bz) < 42 && Math.abs(x - europeanRiverCenterX(bz)) < 165) return true;
    }
    for (const lc of landmarkCenters) {
      if (Math.hypot(x - lc.x, z - lc.z) < 55) return true;
    }
    if (Math.hypot(x - CITADEL_X, z - CITADEL_Z) < 180) return true;
    if (Math.hypot(x - 125, z + 20) < 110) return true;
    return false;
  };

  let attempts = 0;
  while (terracottaPlacements.length + slatePlacements.length < 900 && attempts < 5500) {
    attempts++;
    const z = rng.range(-320, -6920);
    const side = rng.chance(0.5) ? 1 : -1;
    const offset = rng.range(92, 415);
    const x = europeanRiverCenterX(z) + side * offset;

    if (isNearBridgeOrLandmark(x, z)) continue;
    const y = sampleTerrainHeight(x, z);
    if (y < 4.5 || y > 46) continue;

    // River tangent angle for organic town block alignment
    const dx = europeanRiverCenterX(z - 15) - europeanRiverCenterX(z + 15);
    const baseYaw = Math.atan2(dx, -30);
    const ry = baseYaw + (rng.chance(0.5) ? 0 : Math.PI / 2) + rng.range(-0.14, 0.14);

    const sx = rng.range(12, 24);
    const sy = rng.range(10, 24);
    const sz = rng.range(12, 26);

    const p: InstancePlacement = {
      x,
      y: y - 1.2,
      z,
      ry,
      sx,
      sy,
      sz,
      colorHex: rng.pick(warmTints),
    };

    if (rng.chance(0.58)) {
      terracottaPlacements.push(p);
    } else {
      slatePlacements.push(p);
    }
  }

  const sharedBuildingMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const terracottaHandle = createShuffledInstancedMesh(
    buildHouseGeometry(0xc96844, 0xf2e3cc),
    sharedBuildingMat,
    terracottaPlacements,
    rng,
    'eu-houses-terracotta',
  );
  const slateHandle = createShuffledInstancedMesh(
    buildHouseGeometry(0x586578, 0xe8dac6),
    sharedBuildingMat,
    slatePlacements,
    rng,
    'eu-houses-slate',
  );
  densityHandles.push(terracottaHandle, slateHandle);
  root.add(terracottaHandle.mesh, slateHandle.mesh);

  // 7. ~850 Boulevard & Hillside Trees (2 draw calls)
  const oakPlacements: InstancePlacement[] = [];
  const poplarPlacements: InstancePlacement[] = [];
  const foliageTints = [0xffffff, 0xf2f0d4, 0xe8e4c5, 0xdce6cc, 0xf7e6c4];

  let treeAttempts = 0;
  while (oakPlacements.length + poplarPlacements.length < 850 && treeAttempts < 4200) {
    treeAttempts++;
    const z = rng.range(240, -7650);
    const xr = europeanRiverCenterX(z);
    const isBoulevard = rng.chance(0.32);
    const side = rng.chance(0.5) ? 1 : -1;
    const dist = isBoulevard ? rng.range(72, 102) : rng.range(420, 1420);
    const x = xr + side * dist;

    if (Math.hypot(x - CITADEL_X, z - CITADEL_Z) < 130) continue;
    if (Math.hypot(x - 125, z + 20) < 95) continue;

    const y = sampleTerrainHeight(x, z);
    if (y < 4.5) continue;

    const s = rng.range(4.2, 8.2);
    const p: InstancePlacement = {
      x,
      y: y - 0.6,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.85, 1.25),
      sz: s,
      colorHex: rng.pick(foliageTints),
    };

    if (isBoulevard || rng.chance(0.35)) {
      poplarPlacements.push(p);
    } else {
      oakPlacements.push(p);
    }
  }

  const treeMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const oakHandle = createShuffledInstancedMesh(
    buildBroadleafTreeGeometry(),
    treeMat,
    oakPlacements,
    rng,
    'eu-trees-oak',
  );
  const poplarHandle = createShuffledInstancedMesh(
    buildPoplarTreeGeometry(),
    treeMat,
    poplarPlacements,
    rng,
    'eu-trees-poplar',
  );
  densityHandles.push(oakHandle, poplarHandle);
  root.add(oakHandle.mesh, poplarHandle.mesh);

  // 8. Point A Riverside Meadow Airstrip Marker (1 draw call)
  const stripY = sampleTerrainHeight(125, -20);
  const pointAGeom = mergeColoredGeometries([
    // Small vintage hangar
    {
      geometry: new THREE.BoxGeometry(22, 9, 18),
      color: 0xe8dbc5,
      matrix: composePartMatrix(156, stripY + 4.5, -18),
    },
    {
      geometry: new THREE.CylinderGeometry(9.2, 9.2, 22, 8, 1, false, 0, Math.PI),
      color: 0xb85e3e,
      matrix: composePartMatrix(156, stripY + 9, -18, 0, 0, Math.PI / 2),
    },
    // Windsock mast + bright orange cone
    {
      geometry: new THREE.CylinderGeometry(0.3, 0.4, 12, 5),
      color: 0xebe6dd,
      matrix: composePartMatrix(138, stripY + 6, -42),
    },
    {
      geometry: new THREE.ConeGeometry(1.4, 5.5, 6),
      color: 0xe66537,
      matrix: composePartMatrix(140.5, stripY + 11.2, -42, 0, 0, -Math.PI / 2),
    },
    // Grass strip threshold markers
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
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  pointAMesh.name = 'eu-point-a-strip';
  root.add(pointAMesh);

  // 9. Point B Hilltop Citadel (1 merged draw call + colliders safely below beacon.position.y)
  const cy = CITADEL_PAD_Y;
  const citadelParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [
    // Octagonal bastion platform
    {
      geometry: new THREE.CylinderGeometry(58, 66, 12, 8),
      color: 0xc2aa88,
      matrix: composePartMatrix(CITADEL_X, cy + 4, CITADEL_Z),
    },
    // Curtain walls
    {
      geometry: new THREE.BoxGeometry(68, 12, 68),
      color: 0xd8c3a2,
      matrix: composePartMatrix(CITADEL_X, cy + 12, CITADEL_Z),
    },
    // Central grand palace hall + golden dome (top at cy + 28 = 80 m)
    {
      geometry: new THREE.CylinderGeometry(18, 20, 14, 10),
      color: 0xebdbc0,
      matrix: composePartMatrix(CITADEL_X, cy + 19, CITADEL_Z),
    },
    {
      geometry: new THREE.SphereGeometry(16, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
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
        geometry: new THREE.CylinderGeometry(7.5, 8.5, 22, 8),
        color: 0xdecbb0,
        matrix: composePartMatrix(CITADEL_X + ox, cy + 15, CITADEL_Z + oz),
      },
      {
        geometry: new THREE.ConeGeometry(9.2, 11, 8),
        color: 0xb8583c,
        matrix: composePartMatrix(CITADEL_X + ox, cy + 31, CITADEL_Z + oz),
      },
    );
  }
  const citadelMesh = new THREE.Mesh(
    mergeColoredGeometries(citadelParts),
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  citadelMesh.name = 'eu-point-b-citadel';
  root.add(citadelMesh);

  // Citadel collider sits cleanly at cy..cy+28 (maxY = 80), 18 m below beacon.position.y = 98
  cylinders.push({
    x: CITADEL_X,
    z: CITADEL_Z,
    minY: cy - 2,
    maxY: cy + 28,
    radius: 44,
    surface: 'structure',
  });

  // 10. Spawn & Point B Beacon (3 draw calls)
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

  // 11. Surface skim FX (1 draw call)
  const skimFx = createSkimFx();
  root.add(skimFx.mesh);

  // 12. WorldQuery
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
    },
    createAmbientEntities(): WorldEntity[] {
      const entRng = new SeededRNG(SEED + 9001);
      return [
        createCloudLayerEntity(
          {
            id: 'eu-clouds',
            count: 52,
            minY: 265,
            maxY: 420,
            zMin: -8800,
            zMax: 600,
            halfX: 1950,
            colorHex: 0xffe2c6,
            opacity: 0.74,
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
