import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BiomeId, FlightState } from '../../contracts';
import {
  createBaikalIceTexture,
  createBuildingAtlasTexture,
  createFacadeTexture,
  createRoofTexture,
  createTerrainDetailTexture,
  createWaterRippleTexture,
  sampleForestDensity,
  TERRAIN_SEGS_X,
  TERRAIN_SEGS_Z,
  worldFactory,
} from '../index';

const ALL_BIOMES: readonly BiomeId[] = [
  'european-city',
  'siberian-tundra',
  'northern-levant',
];

function makeFlightState(x: number, y: number, z: number, agl = 12): FlightState {
  return {
    position: { x, y, z },
    velocity: { x: 0, y: 0, z: -60 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 60,
    throttle: 0.6,
    afterburner: false,
    agl,
    skimming: agl <= 25,
  };
}

function countRenderableDrawCalls(root: THREE.Object3D): { main: number; shadowCasters: number } {
  let main = 0;
  let shadowCasters = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.visible) {
      main++;
      if (mesh.castShadow) shadowCasters++;
    }
  });
  return { main, shadowCasters };
}

function extractInstancePositions(mesh: THREE.InstancedMesh): Array<{ x: number; y: number; z: number }> {
  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const out: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, mat);
    pos.setFromMatrixPosition(mat);
    out.push({ x: pos.x, y: pos.y, z: pos.z });
  }
  return out;
}

function medianNearestNeighborDistXZ(
  pts: readonly { x: number; z: number }[],
  sampleLimit = pts.length,
): number {
  const nnDists: number[] = [];
  const count = Math.min(pts.length, sampleLimit);
  for (let i = 0; i < count; i++) {
    const a = pts[i]!;
    let bestSq = Infinity;
    for (let j = 0; j < pts.length; j++) {
      if (i === j) continue;
      const b = pts[j]!;
      const dx = a.x - b.x;
      const dz = a.z - b.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq) bestSq = dSq;
    }
    nnDists.push(Math.sqrt(bestSq));
  }
  nnDists.sort((a, b) => a - b);
  return nnDists[Math.floor(nnDists.length / 2)] ?? Infinity;
}

describe('world biomes, procedural textures, settlements, forests & budgets (v1.1)', () => {
  it('exposes all three biomes with metadata via worldFactory', () => {
    expect(worldFactory.list.map((b) => b.id)).toEqual(ALL_BIOMES);
    for (const id of ALL_BIOMES) {
      const meta = worldFactory.getMeta(id);
      expect(meta.id).toBe(id);
      expect(meta.corridorLengthM).toBeGreaterThanOrEqual(6000);
      expect(meta.paletteHex.length).toBe(4);
    }
  });

  it('procedural texture generators run safely in headless Node without throwing', () => {
    expect(createTerrainDetailTexture('european', 1)).toEqual({ map: null, bumpMap: null });
    expect(createTerrainDetailTexture('levant', 2)).toEqual({ map: null, bumpMap: null });
    expect(createTerrainDetailTexture('tundra', 3)).toEqual({ map: null, bumpMap: null });
    expect(createFacadeTexture('european', 4)).toBeNull();
    expect(createFacadeTexture('levant', 5)).toBeNull();
    expect(createFacadeTexture('timber', 6)).toBeNull();
    expect(createRoofTexture('terracotta', 7)).toBeNull();
    expect(createRoofTexture('slate', 8)).toBeNull();
    expect(createRoofTexture('snow-timber', 9)).toBeNull();
    expect(createBuildingAtlasTexture('european', 'terracotta', 10)).toBeNull();
    expect(createWaterRippleTexture('river', 11)).toEqual({ map: null, bumpMap: null });
    expect(createWaterRippleTexture('sea', 12)).toEqual({ map: null, bumpMap: null });
    expect(createBaikalIceTexture(13)).toEqual({ map: null, bumpMap: null });

    // Shared forest density noise mask stays strictly in [0, 1] and is deterministic
    const d1 = sampleForestDensity(540, -2100, 104729);
    const d2 = sampleForestDensity(540, -2100, 104729);
    expect(d1).toBe(d2);
    expect(d1).toBeGreaterThanOrEqual(0);
    expect(d1).toBeLessThanOrEqual(1);
  });

  it.each(ALL_BIOMES)('%s builds 144x48 smooth-shaded shadow-receiving terrain chunks with UVs', (biomeId) => {
    const world = worldFactory.createWorld(biomeId);
    try {
      const terrainChunks: THREE.Mesh[] = [];
      world.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.name.includes('-chunk-')) {
          terrainChunks.push(m);
        }
      });

      expect(terrainChunks.length).toBe(8);
      const expectedVerts = (TERRAIN_SEGS_X + 1) * (TERRAIN_SEGS_Z + 1);
      expect(TERRAIN_SEGS_X).toBe(144);
      expect(TERRAIN_SEGS_Z).toBe(48);

      for (const chunk of terrainChunks) {
        expect(chunk.geometry.getAttribute('position').count).toBe(expectedVerts);
        expect(chunk.geometry.getAttribute('normal').count).toBe(expectedVerts);
        expect(chunk.geometry.getAttribute('uv').count).toBe(expectedVerts);
        expect(chunk.receiveShadow).toBe(true);
        const mat = chunk.material as THREE.MeshStandardMaterial;
        expect(mat.isMeshStandardMaterial).toBe(true);
        expect(mat.flatShading).toBe(false);
      }
    } finally {
      world.dispose();
    }
  });

  it.each(ALL_BIOMES)('%s is deterministic across repeated builds', (biomeId) => {
    const w1 = worldFactory.createWorld(biomeId);
    const w2 = worldFactory.createWorld(biomeId);

    try {
      expect(w1.spawn).toEqual(w2.spawn);
      expect(w1.beacon).toEqual(w2.beacon);

      for (let z = 0; z >= -8000; z -= 800) {
        for (const x of [-900, -300, 0, 300, 900]) {
          expect(w1.query.getTerrainHeight(x, z)).toBe(w2.query.getTerrainHeight(x, z));
        }
      }

      const meshes1: THREE.InstancedMesh[] = [];
      const meshes2: THREE.InstancedMesh[] = [];
      w1.root.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) meshes1.push(o as THREE.InstancedMesh);
      });
      w2.root.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) meshes2.push(o as THREE.InstancedMesh);
      });

      expect(meshes1.length).toBe(meshes2.length);
      expect(meshes1.length).toBeGreaterThan(3);

      const m1 = new THREE.Matrix4();
      const m2 = new THREE.Matrix4();
      for (let i = 0; i < meshes1.length; i++) {
        expect(meshes1[i]!.count).toBe(meshes2[i]!.count);
        const sampleCount = Math.min(12, meshes1[i]!.count);
        for (let k = 0; k < sampleCount; k++) {
          meshes1[i]!.getMatrixAt(k, m1);
          meshes2[i]!.getMatrixAt(k, m2);
          expect(m1.elements).toEqual(m2.elements);
        }
      }
    } finally {
      w1.dispose();
      w2.dispose();
    }
  });

  it.each(ALL_BIOMES)(
    '%s has safe airborne spawn clearance (>= 40m) and reachable Point B beacon above terrain',
    (biomeId) => {
      const world = worldFactory.createWorld(biomeId);
      try {
        const { spawn, beacon, query } = world;

        const spawnSurf = query.getSurfaceHeight(spawn.position.x, spawn.position.z);
        const spawnClearance = spawn.position.y - spawnSurf;
        expect(spawnClearance).toBeGreaterThanOrEqual(40);
        expect(query.queryCollision(spawn.position, 4).hit).toBe(false);

        const beaconSurf = query.getSurfaceHeight(beacon.position.x, beacon.position.z);
        expect(beacon.position.y - beaconSurf).toBeGreaterThanOrEqual(25);
        expect(query.isInsideBeacon(beacon.position)).toBe(true);
        expect(query.queryCollision(beacon.position, 4).hit).toBe(false);
        expect(beacon.minY).toBeGreaterThan(beaconSurf);
        expect(beacon.maxY).toBeGreaterThan(beacon.position.y);
      } finally {
        world.dispose();
      }
    },
  );

  it.each(ALL_BIOMES)(
    '%s has dense forests (>= 4,500 trees in Quality), scales cleanly in Balanced/Eco, and obeys draw-call ceilings',
    (biomeId) => {
      const world = worldFactory.createWorld(biomeId);
      const entities = world.createAmbientEntities();

      try {
        const worldCalls = countRenderableDrawCalls(world.root);
        let entityMain = 0;
        let entityShadow = 0;
        for (const e of entities) {
          const c = countRenderableDrawCalls(e.object3D);
          entityMain += c.main;
          entityShadow += c.shadowCasters;
        }
        const totalMain = worldCalls.main + entityMain;
        const totalWithShadows = totalMain + worldCalls.shadowCasters + entityShadow;

        // Balanced/Eco (no shadows, +16 aircraft reserve) <= 120; Quality (with shadows + 22 aircraft) <= 220
        expect(totalMain + 16).toBeLessThanOrEqual(120);
        expect(totalWithShadows + 22).toBeLessThanOrEqual(220);

        // Count tree instances in Quality mode
        const treeMeshes: THREE.InstancedMesh[] = [];
        const decorativeMeshes: THREE.InstancedMesh[] = [];
        world.root.traverse((o) => {
          const im = o as THREE.InstancedMesh;
          if (im.isInstancedMesh && im.name !== 'surface-skim-fx') {
            decorativeMeshes.push(im);
            if (
              im.name.includes('tree') ||
              im.name.includes('cedar') ||
              im.name.includes('pine') ||
              im.name.includes('olive') ||
              im.name.includes('taiga')
            ) {
              treeMeshes.push(im);
            }
          }
        });

        const totalTreesQuality = treeMeshes.reduce((acc, m) => acc + m.count, 0);
        expect(totalTreesQuality).toBeGreaterThanOrEqual(4500);

        // Verify Balanced (0.55) and Eco (0.30) density scaling
        const fullCounts = decorativeMeshes.map((m) => m.count);

        world.setDensityScale(0.55);
        for (let i = 0; i < decorativeMeshes.length; i++) {
          expect(decorativeMeshes[i]!.count).toBe(Math.max(1, Math.floor(fullCounts[i]! * 0.55)));
        }

        world.setDensityScale(0.3);
        for (let i = 0; i < decorativeMeshes.length; i++) {
          expect(decorativeMeshes[i]!.count).toBe(Math.max(1, Math.floor(fullCounts[i]! * 0.3)));
        }

        world.setDensityScale(1.0);
        for (let i = 0; i < decorativeMeshes.length; i++) {
          expect(decorativeMeshes[i]!.count).toBe(fullCounts[i]!);
        }

        // Verify world.update & ambient entities update cleanly
        const fog = new THREE.Fog(
          world.atmosphere.fogColorHex,
          world.atmosphere.fogNear,
          world.atmosphere.fogFar,
        );
        const state = makeFlightState(
          world.spawn.position.x,
          world.query.getSurfaceHeight(world.spawn.position.x, world.spawn.position.z) + 10,
          world.spawn.position.z - 500,
          10,
        );
        world.update(1 / 60, state, fog);
        for (const e of entities) {
          e.setDensityScale?.(0.55);
          e.update({
            dt: 1 / 60,
            elapsedSec: 1.0,
            flightState: state,
            worldQuery: world.query,
            densityScale: 0.55,
          });
        }
      } finally {
        for (const e of entities) e.dispose();
        world.dispose();
      }
    },
  );

  it('Northern Levant enforces ZERO beach houses (every single building strictly y >= 8 m) and tight coastal town clustering', () => {
    const world = worldFactory.createWorld('northern-levant');
    try {
      const terracotta = world.root.getObjectByName('lev-coastal-terracotta') as THREE.InstancedMesh;
      const stucco = world.root.getObjectByName('lev-coastal-stucco') as THREE.InstancedMesh;
      const wadi = world.root.getObjectByName('lev-wadi-villages') as THREE.InstancedMesh;
      const harbors = world.root.getObjectByName('lev-harbor-quays');

      expect(terracotta).toBeDefined();
      expect(stucco).toBeDefined();
      expect(wadi).toBeDefined();
      expect(harbors).toBeDefined();

      const coastalPts = [
        ...extractInstancePositions(terracotta),
        ...extractInstancePositions(stucco),
      ];
      const wadiPts = extractInstancePositions(wadi);
      const allBuildings = [...coastalPts, ...wadiPts];

      expect(coastalPts.length).toBeGreaterThanOrEqual(250);
      expect(wadiPts.length).toBeGreaterThanOrEqual(40);

      // HARD INVARIANT: zero buildings on the beach or below y = 8 m!
      let minTerrainY = Infinity;
      for (const p of allBuildings) {
        const ty = world.query.getTerrainHeight(p.x, p.z);
        if (ty < minTerrainY) minTerrainY = ty;
        expect(ty).toBeGreaterThanOrEqual(8.0);
      }
      expect(minTerrainY).toBeGreaterThanOrEqual(8.0);

      // Tightly clustered hillside/headland Mediterranean towns (not scattered random houses)
      const medianNN = medianNearestNeighborDistXZ(coastalPts);
      expect(medianNN).toBeLessThanOrEqual(24);
    } finally {
      world.dispose();
    }
  });

  it('European Cityscape & Russian Tundra form tightly planned urban blocks and cove timber villages', () => {
    const eu = worldFactory.createWorld('european-city');
    const sib = worldFactory.createWorld('siberian-tundra');
    try {
      // European planned courtyard blocks + stone river quays
      expect(eu.root.getObjectByName('eu-river-quays')).toBeDefined();
      const euTerr = eu.root.getObjectByName('eu-houses-terracotta') as THREE.InstancedMesh;
      const euSlate = eu.root.getObjectByName('eu-houses-slate') as THREE.InstancedMesh;
      const euCorner = eu.root.getObjectByName('eu-houses-corner') as THREE.InstancedMesh;
      const euPts = [
        ...extractInstancePositions(euTerr),
        ...extractInstancePositions(euSlate),
        ...extractInstancePositions(euCorner),
      ];
      expect(euPts.length).toBeGreaterThanOrEqual(900);
      expect(medianNearestNeighborDistXZ(euPts, 400)).toBeLessThanOrEqual(28);

      // Baikal 3 sheltered cove timber villages + docks
      expect(sib.root.getObjectByName('sib-cove-docks')).toBeDefined();
      const cabins = sib.root.getObjectByName('sib-timber-cabins') as THREE.InstancedMesh;
      const cabinPts = extractInstancePositions(cabins);
      expect(cabinPts.length).toBeGreaterThanOrEqual(30);
      expect(medianNearestNeighborDistXZ(cabinPts)).toBeLessThanOrEqual(32);
    } finally {
      eu.dispose();
      sib.dispose();
    }
  });

  it('Northern Levant has measurable 3-zone elevation, color, and dynamic fog progression', () => {
    const world = worldFactory.createWorld('northern-levant');
    try {
      const { query } = world;

      const z0Sea = query.getZoneInfo(0, -300);
      const z0Headland = query.getZoneInfo(0, -1650);
      const hCoastSea = query.getTerrainHeight(0, -300);
      const hCoastHeadland = query.getTerrainHeight(0, -1650);
      expect(z0Sea.zoneIndex).toBe(0);
      expect(z0Headland.zoneIndex).toBe(0);
      expect(hCoastSea).toBeLessThanOrEqual(0);
      expect(query.getWaterLevel(0, -300)).toBe(0);
      expect(hCoastHeadland).toBeGreaterThan(2);
      expect(hCoastHeadland).toBeLessThan(65);

      const z1Ridge = query.getZoneInfo(0, -3780);
      const hRidgePass = query.getTerrainHeight(0, -3780);
      const hRidgeFlank = query.getTerrainHeight(750, -3780);
      expect(z1Ridge.zoneIndex).toBe(1);
      expect(query.getWaterLevel(0, -3780)).toBe(-Infinity);
      expect(hRidgePass).toBeGreaterThan(hCoastHeadland + 45);
      expect(hRidgeFlank).toBeGreaterThan(150);

      const z2Desert = query.getZoneInfo(0, -7000);
      const hPlateau = query.getTerrainHeight(0, -7000);
      expect(z2Desert.zoneIndex).toBe(2);
      expect(query.getWaterLevel(0, -7000)).toBe(-Infinity);
      expect(hPlateau).toBeGreaterThan(35);
      expect(hPlateau).toBeLessThan(hRidgeFlank - 35);
      expect(query.getSurfaceType(0, -7000)).toBe('sand');

      expect(new Set([z0Sea.zoneName, z1Ridge.zoneName, z2Desert.zoneName]).size).toBe(3);

      const cSea = new THREE.Color(z0Sea.terrainColorHex);
      const cRidge = new THREE.Color(z1Ridge.terrainColorHex);
      const cDesert = new THREE.Color(z2Desert.terrainColorHex);

      expect(cSea.b).toBeGreaterThan(cSea.r);
      expect(cDesert.r).toBeGreaterThan(cDesert.b + 0.2);
      expect(cDesert.r).toBeGreaterThan(cRidge.r + 0.15);

      const fog = new THREE.Fog(
        world.atmosphere.fogColorHex,
        world.atmosphere.fogNear,
        world.atmosphere.fogFar,
      );
      world.update(1 / 60, makeFlightState(0, 80, 0, 80), fog);
      const fogStart = fog.color.clone();
      world.update(1 / 60, makeFlightState(0, 120, -8400, 48), fog);
      const fogEnd = fog.color.clone();

      expect(fogStart.b).toBeGreaterThan(fogStart.r);
      expect(fogEnd.r).toBeGreaterThan(fogEnd.b);
    } finally {
      world.dispose();
    }
  });

  it('uses unlit bright cloud materials and fades beacon vertical pillars during close Arrival orbit', () => {
    const world = worldFactory.createWorld('european-city');
    const entities = world.createAmbientEntities();

    try {
      const cloudEntity = entities.find((e) => e.kind === 'cloud');
      expect(cloudEntity).toBeDefined();
      const cloudMesh = cloudEntity!.object3D as THREE.InstancedMesh;
      expect((cloudMesh.material as THREE.MeshBasicMaterial).isMeshBasicMaterial).toBe(true);

      const beaconGroup = world.root.getObjectByName('destination-beacon');
      expect(beaconGroup).toBeDefined();
      const outerPillar = beaconGroup!.children[0] as THREE.Mesh;
      const innerPillar = beaconGroup!.children[1] as THREE.Mesh;

      world.update(1 / 60, makeFlightState(0, 80, world.beacon.position.z + 600, 60), null);
      expect(outerPillar.visible).toBe(true);
      expect(innerPillar.visible).toBe(true);
      expect((outerPillar.material as THREE.MeshBasicMaterial).opacity).toBeGreaterThan(0.12);

      world.update(
        1 / 60,
        makeFlightState(world.beacon.position.x, world.beacon.position.y, world.beacon.position.z, 46),
        null,
      );
      expect(outerPillar.visible).toBe(false);
      expect(innerPillar.visible).toBe(false);
    } finally {
      for (const e of entities) e.dispose();
      world.dispose();
    }
  });
});
