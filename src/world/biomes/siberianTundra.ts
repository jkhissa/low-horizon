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
} from '../terrain';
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
  skyZenithHex: 0x5c86b5,
  skyHorizonHex: 0xf0c6b4,
  sunGlowHex: 0xffe3b8,
  fogColorHex: 0xcddae8,
  fogNear: 1100,
  fogFar: 3800,
  sunDirection: { x: 0.64, y: 0.21, z: -0.74 },
  sunColorHex: 0xffe3b8,
  sunIntensity: 1.4,
  hemiSkyHex: 0xc8ddf2,
  hemiGroundHex: 0x6b7c92,
  hemiIntensity: 0.78,
};

const OUTPOST_X = -110;
const OUTPOST_Z = -CORRIDOR_LENGTH;
const OUTPOST_PAD_Y = 24;

function eastShoreX(z: number): number {
  // Dramatic glacial narrows around z ~ -4800
  const passPinch = 210 * Math.exp(-Math.pow((z + 4850) / 1150, 2));
  return 280 + 165 * Math.sin(z * 0.00072) + 85 * Math.cos(z * 0.00165) - passPinch;
}

function westShoreX(z: number): number {
  const passPinch = 240 * Math.exp(-Math.pow((z + 4850) / 1150, 2));
  return -760 + 175 * Math.sin(z * 0.00062 + 1.1) + passPinch;
}

/** Analytical terrain heightfield for frozen Lake Baikal & Siberian mountains. */
function sampleTerrainHeight(x: number, z: number): number {
  const eShore = eastShoreX(z);
  const wShore = westShoreX(z);

  let h = -3.5; // beneath frozen lake surface

  if (x > eShore - 60) {
    const dEast = x - eShore;
    const landMask = smoothstep(-55, 65, dEast);
    const foothill = smoothstep(40, 420, dEast) * 32;
    const mtnMask = smoothstep(240, 1280, dEast);
    const alpineRidge = ridge2D(x * 0.00085, z * 0.00085, SEED + 17, 3);
    const alpineNoise = fbm2D01(x * 0.0014, z * 0.0014, SEED + 31, 4);
    const mtnH = mtnMask * (95 + alpineRidge * 150 + alpineNoise * 45);
    const shoreSlope = landMask * (6 + foothill + mtnH);
    h = -3.5 * (1 - landMask) + shoreSlope;
  }

  if (x < wShore + 60) {
    const dWest = wShore - x;
    const landMask = smoothstep(-55, 65, dWest);
    const mtnMask = smoothstep(140, 1180, dWest);
    const alpineRidge = ridge2D(x * 0.0009, z * 0.0009, SEED + 43, 3);
    const alpineNoise = fbm2D01(x * 0.0015, z * 0.0015, SEED + 61, 4);
    const shoreSlope = landMask * (10 + mtnMask * (105 + alpineRidge * 145 + alpineNoise * 40));
    h = Math.max(h, -3.5 * (1 - landMask) + shoreSlope);
  }

  // Smooth lakeside shelf for Point A timber village near (210, 0)
  const villageDist = Math.hypot((x - 210) * 0.8, z * 0.65);
  if (villageDist < 220) {
    const shelf = 1 - smoothstep(85, 210, villageDist);
    const target = x > 140 ? 7.5 : -2.5;
    h = h * (1 - shelf * 0.75) + target * (shelf * 0.75);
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
    return 0x62859e; // lakebed under ice
  }

  // Steep dark Siberian granite cliffs
  if (slope > 0.56) {
    return lerpHexColor(0x4c5866, 0x7a8896, smoothstep(0.56, 0.9, slope));
  }

  // Sub-arctic sunlit snow & frosted taiga ground
  const snowPatch = fbm2D01(x * 0.0022, z * 0.0022, SEED + 89, 3);
  if (height < 28) {
    // Lakeside snow-dusted tundra with peeks of mossy slate
    return lerpHexColor(0xcbdbe8, 0xe8eff7, smoothstep(0.25, 0.75, snowPatch));
  }
  if (height > 120) {
    // High alpine dawn-tinted snow
    return lerpHexColor(0xe6eff8, 0xf7eee8, smoothstep(120, 220, height));
  }
  // Mid-elevation rocky slopes dusted with snow
  let col = lerpHexColor(0xd5e2ee, 0x677582, smoothstep(0.28, 0.56, slope));
  col = lerpHexColor(col, 0xeef4fa, snowPatch * 0.35);
  return col;
}

/**
 * Generates a procedural 512x512 frozen Baikal fracture-line texture when DOM Canvas is available;
 * gracefully returns null in headless Node Vitest environment.
 */
function createBaikalIceTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const texRng = new SeededRNG(SEED + 555);

  // Crystalline turquoise-ice base gradient
  const grad = ctx.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, '#8db9d4');
  grad.addColorStop(0.5, '#a3cbe2');
  grad.addColorStop(1, '#87b2cf');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Soft wind-blown snow drifts
  for (let i = 0; i < 42; i++) {
    const cx = texRng.range(0, 512);
    const cy = texRng.range(0, 512);
    const rx = texRng.range(24, 95);
    const ry = texRng.range(10, 32);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(texRng.range(-0.3, 0.3));
    ctx.fillStyle = 'rgba(235, 244, 252, 0.22)';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Crisp branching ice fracture lines (wrapped across tile edges)
  for (let i = 0; i < 36; i++) {
    let x = texRng.range(0, 512);
    let y = texRng.range(0, 512);
    let angle = texRng.range(0, Math.PI * 2);
    const steps = texRng.int(6, 14);
    ctx.strokeStyle = texRng.chance(0.55)
      ? 'rgba(232, 247, 255, 0.65)'
      : 'rgba(65, 114, 148, 0.45)';
    ctx.lineWidth = texRng.range(0.8, 2.2);
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let s = 0; s < steps; s++) {
      angle += texRng.range(-0.45, 0.45);
      x += Math.cos(angle) * texRng.range(14, 34);
      y += Math.sin(angle) * texRng.range(14, 34);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 36);
  tex.needsUpdate = true;
  return tex;
}

function buildTaigaPineGeometry(tall: boolean): THREE.BufferGeometry {
  const hMul = tall ? 1.25 : 0.92;
  return mergeColoredGeometries([
    {
      geometry: new THREE.CylinderGeometry(0.16, 0.26, 1.4, 5),
      color: 0x523b2c,
      matrix: composePartMatrix(0, 0.7, 0),
    },
    {
      geometry: new THREE.ConeGeometry(1.15, 2.0 * hMul, 6),
      color: 0x2c4844,
      matrix: composePartMatrix(0, 1.9 * hMul, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.92, 1.8 * hMul, 6),
      color: 0x355752,
      matrix: composePartMatrix(0, 3.0 * hMul, 0),
    },
    {
      // Snow-laden crown
      geometry: new THREE.ConeGeometry(0.66, 1.45 * hMul, 6),
      color: 0xdce8f4,
      matrix: composePartMatrix(0, 4.05 * hMul, 0),
    },
  ]);
}

function buildPressureRidgeGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(1.0, 0.35, 0.25),
      color: 0xdcf0fc,
      matrix: composePartMatrix(0, 0.14, 0, 0.35, 0.1, 0.18),
    },
    {
      geometry: new THREE.BoxGeometry(0.72, 0.42, 0.22),
      color: 0xb6dcf0,
      matrix: composePartMatrix(0.32, 0.18, 0.12, -0.32, 0.4, -0.22),
    },
    {
      geometry: new THREE.BoxGeometry(0.6, 0.3, 0.2),
      color: 0xeaf6ff,
      matrix: composePartMatrix(-0.35, 0.12, -0.1, 0.25, -0.3, 0.15),
    },
  ]);
}

function buildTimberCabinGeometry(): THREE.BufferGeometry {
  return mergeColoredGeometries([
    // Log walls
    {
      geometry: new THREE.BoxGeometry(10, 5.2, 8),
      color: 0x7b5438,
      matrix: composePartMatrix(0, 2.6, 0),
    },
    // Snow-blanketed pitched roof
    {
      geometry: new THREE.ConeGeometry(7.8, 3.8, 4),
      color: 0xeaf2f8,
      matrix: composePartMatrix(0, 7.1, 0, 0, Math.PI / 4, 0, 1.05, 1, 0.9),
    },
    // Warm lit cabin windows
    {
      geometry: new THREE.BoxGeometry(10.3, 1.5, 2.4),
      color: 0xffc168,
      matrix: composePartMatrix(0, 2.9, 0),
    },
    // Stone chimney
    {
      geometry: new THREE.BoxGeometry(1.6, 4.2, 1.6),
      color: 0x6f757c,
      matrix: composePartMatrix(2.6, 7.4, -1.6),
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

  // 2. Chunked Terrain (8 chunks, <=5 visible)
  const terrain = buildChunkedTerrain(
    sampleTerrainHeight,
    (x, z, h, slope, out) => out.setHex(sampleColorHex(x, z, h, slope)),
    'sib',
  );
  root.add(terrain.group);

  // 3. Frozen Lake Baikal Surface w/ Procedural 512x512 Fracture Texture (1 draw call)
  const iceGeom = new THREE.PlaneGeometry(3200, 10200, 1, 1);
  iceGeom.rotateX(-Math.PI / 2);
  const iceTex = createBaikalIceTexture();
  const iceMat = new THREE.MeshLambertMaterial({
    color: iceTex ? 0xffffff : 0x9bc4dc,
    map: iceTex,
    emissive: 0x263f54,
    emissiveIntensity: 0.22,
  });
  const iceMesh = new THREE.Mesh(iceGeom, iceMat);
  iceMesh.name = 'sib-baikal-ice';
  iceMesh.position.set(-220, 0, -4300);
  iceMesh.frustumCulled = false;
  root.add(iceMesh);

  // 4. Six Rocky Baikal Islands merged into 1 draw call + colliders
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
        geometry: new THREE.ConeGeometry(isl.r, isl.h, 7),
        color: 0x5c6875,
        matrix: composePartMatrix(isl.x, isl.h * 0.44, isl.z, 0, rng.range(0, 3), 0),
      },
      {
        geometry: new THREE.ConeGeometry(isl.r * 0.56, isl.h * 0.42, 7),
        color: 0xe6eff8,
        matrix: composePartMatrix(isl.x, isl.h * 0.78, isl.z, 0, 0.4, 0),
      },
      {
        geometry: new THREE.DodecahedronGeometry(isl.r * 0.55, 0),
        color: 0x697685,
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
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  islandsMesh.name = 'sib-rocky-islands';
  islandsMesh.frustumCulled = false;
  root.add(islandsMesh);

  // 5. ~220 Instanced Ice Pressure Ridges across frozen Baikal (1 draw call)
  const ridgePlacements: InstancePlacement[] = [];
  let ridgeAttempts = 0;
  while (ridgePlacements.length < 220 && ridgeAttempts < 1400) {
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
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    ridgePlacements,
    rng,
    'sib-ice-ridges',
  );
  densityHandles.push(ridgeHandle);
  root.add(ridgeHandle.mesh);

  // 6. ~1,100 Snow-Laden Taiga Pines (2 draw calls)
  const tallPines: InstancePlacement[] = [];
  const compactPines: InstancePlacement[] = [];
  const pineTints = [0xffffff, 0xf2f7fc, 0xe8f1f8, 0xf7f2ec];

  let pineAttempts = 0;
  while (tallPines.length + compactPines.length < 1100 && pineAttempts < 6000) {
    pineAttempts++;
    const z = rng.range(400, -8300);
    const onEast = rng.chance(0.72);
    const x = onEast
      ? eastShoreX(z) + rng.range(35, 980)
      : westShoreX(z) - rng.range(35, 760);

    if (Math.hypot(x - OUTPOST_X, z - OUTPOST_Z) < 120) continue;
    if (Math.hypot(x - 210, z) < 110) continue; // keep Point A village clear

    const y = sampleTerrainHeight(x, z);
    if (y < 2.2 || y > 138) continue;

    const s = rng.range(3.6, 7.8);
    const p: InstancePlacement = {
      x,
      y: y - 0.5,
      z,
      ry: rng.range(0, Math.PI * 2),
      sx: s,
      sy: s * rng.range(0.85, 1.3),
      sz: s,
      colorHex: rng.pick(pineTints),
    };
    if (rng.chance(0.55)) tallPines.push(p);
    else compactPines.push(p);
  }

  const pineMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const tallPineHandle = createShuffledInstancedMesh(
    buildTaigaPineGeometry(true),
    pineMat,
    tallPines,
    rng,
    'sib-taiga-tall',
  );
  const compactPineHandle = createShuffledInstancedMesh(
    buildTaigaPineGeometry(false),
    pineMat,
    compactPines,
    rng,
    'sib-taiga-compact',
  );
  densityHandles.push(tallPineHandle, compactPineHandle);
  root.add(tallPineHandle.mesh, compactPineHandle.mesh);

  // 7. Three Lakeside Wooden Cabin Settlements + Chimney Smoke Emitters (1 draw call)
  const settlementCenters = [
    { x: 225, z: -20, count: 10 }, // Point A timber village right under spawn!
    { x: eastShoreX(-3150) + 95, z: -3150, count: 8 },
    { x: eastShoreX(-6300) + 85, z: -6300, count: 7 },
  ];
  const cabinPlacements: InstancePlacement[] = [];
  const chimneys: ChimneyEmitter[] = [];

  for (const sc of settlementCenters) {
    for (let i = 0; i < sc.count; i++) {
      const cx = sc.x + rng.range(-65, 85);
      const cz = sc.z + rng.range(-125, 125);
      const cy = sampleTerrainHeight(cx, cz);
      if (cy < 1.5 || cy > 45) continue;

      const s = rng.range(0.88, 1.22);
      const ry = rng.range(0, Math.PI * 2);
      cabinPlacements.push({
        x: cx,
        y: cy - 0.6,
        z: cz,
        ry,
        sx: s,
        sy: s,
        sz: s,
        colorHex: rng.pick([0xffffff, 0xf6eee6, 0xeee5dc]),
      });

      if (i % 2 === 0 || sc.z === -20) {
        chimneys.push({ x: cx, y: cy + 9.2 * s, z: cz });
      }
    }
  }

  const cabinHandle = createShuffledInstancedMesh(
    buildTimberCabinGeometry(),
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    cabinPlacements,
    rng,
    'sib-timber-cabins',
  );
  densityHandles.push(cabinHandle);
  root.add(cabinHandle.mesh);

  // 8. Point B Lakeside Lighthouse & Research Outpost (2 draw calls: structure + glowing lantern)
  const oy = OUTPOST_PAD_Y;
  const outpostParts: Array<{ geometry: THREE.BufferGeometry; color: number; matrix: THREE.Matrix4 }> = [
    // Concrete/stone seawall pad
    {
      geometry: new THREE.CylinderGeometry(38, 46, 6, 8),
      color: 0x8e99a4,
      matrix: composePartMatrix(OUTPOST_X, oy + 1, OUTPOST_Z),
    },
    // Red-and-white striped lighthouse tower (top at oy + 28 = 52 m)
    {
      geometry: new THREE.CylinderGeometry(4.4, 5.8, 7, 10),
      color: 0xf2f4f7,
      matrix: composePartMatrix(OUTPOST_X, oy + 7.5, OUTPOST_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(3.8, 4.4, 7, 10),
      color: 0xc94238,
      matrix: composePartMatrix(OUTPOST_X, oy + 14.5, OUTPOST_Z),
    },
    {
      geometry: new THREE.CylinderGeometry(3.3, 3.8, 6, 10),
      color: 0xf2f4f7,
      matrix: composePartMatrix(OUTPOST_X, oy + 21, OUTPOST_Z),
    },
    // Lantern gallery + dome cap
    {
      geometry: new THREE.CylinderGeometry(4.4, 4.4, 1.2, 10),
      color: 0x3b454f,
      matrix: composePartMatrix(OUTPOST_X, oy + 24.4, OUTPOST_Z),
    },
    {
      geometry: new THREE.ConeGeometry(3.8, 3.6, 10),
      color: 0xc94238,
      matrix: composePartMatrix(OUTPOST_X, oy + 29.8, OUTPOST_Z),
    },
    // Two polar research station cabins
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
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  outpostMesh.name = 'sib-point-b-outpost';
  root.add(outpostMesh);

  // Glowing warm lighthouse lantern glass (1 draw call)
  const lanternMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(3.1, 3.1, 3.4, 10),
    new THREE.MeshBasicMaterial({ color: 0xffe49c }),
  );
  lanternMesh.name = 'sib-lighthouse-lantern';
  lanternMesh.position.set(OUTPOST_X, oy + 26.6, OUTPOST_Z);
  root.add(lanternMesh);

  // Outpost collider maxY = oy + 31 = 55 m (13 m safely below beacon.position.y = 68 m)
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
            count: 46,
            minY: 280,
            maxY: 430,
            zMin: -9200,
            zMax: 600,
            halfX: 1950,
            colorHex: 0xf7e5dc,
            opacity: 0.7,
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
