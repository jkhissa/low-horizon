import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BiomeId, FlightState } from '../../contracts';
import { worldFactory } from '../index';

const ALL_BIOMES: readonly BiomeId[] = [
  'european-city',
  'siberian-tundra',
  'northern-levant',
];

function makeFlightState(x: number, y: number, z: number, agl = 12): FlightState {
  return {
    position: { x, y, z },
    velocity: { x: 0, y: 0, z: -60 },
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

function countRenderableDrawCalls(root: THREE.Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.visible) {
      count++;
    }
  });
  return count;
}

describe('world biomes & draw-call / Eco budgets', () => {
  it('exposes all three biomes with metadata via worldFactory', () => {
    expect(worldFactory.list.map((b) => b.id)).toEqual(ALL_BIOMES);
    for (const id of ALL_BIOMES) {
      const meta = worldFactory.getMeta(id);
      expect(meta.id).toBe(id);
      expect(meta.corridorLengthM).toBeGreaterThanOrEqual(6000);
      expect(meta.paletteHex.length).toBe(4);
    }
  });

  it.each(ALL_BIOMES)('%s is deterministic across repeated builds', (biomeId) => {
    const w1 = worldFactory.createWorld(biomeId);
    const w2 = worldFactory.createWorld(biomeId);

    try {
      expect(w1.spawn).toEqual(w2.spawn);
      expect(w1.beacon).toEqual(w2.beacon);

      // Compare deterministic heightfield samples across the corridor
      for (let z = 0; z >= -8000; z -= 800) {
        for (const x of [-900, -300, 0, 300, 900]) {
          expect(w1.query.getTerrainHeight(x, z)).toBe(w2.query.getTerrainHeight(x, z));
        }
      }

      // Compare deterministic instanced mesh matrices
      const meshes1: THREE.InstancedMesh[] = [];
      const meshes2: THREE.InstancedMesh[] = [];
      w1.root.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) meshes1.push(o as THREE.InstancedMesh);
      });
      w2.root.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) meshes2.push(o as THREE.InstancedMesh);
      });

      expect(meshes1.length).toBe(meshes2.length);
      expect(meshes1.length).toBeGreaterThan(2);

      const m1 = new THREE.Matrix4();
      const m2 = new THREE.Matrix4();
      for (let i = 0; i < meshes1.length; i++) {
        expect(meshes1[i]!.count).toBe(meshes2[i]!.count);
        const sampleCount = Math.min(10, meshes1[i]!.count);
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

        // Safe airborne spawn clearance
        const spawnSurf = query.getSurfaceHeight(spawn.position.x, spawn.position.z);
        const spawnClearance = spawn.position.y - spawnSurf;
        expect(spawnClearance).toBeGreaterThanOrEqual(40);
        expect(query.queryCollision(spawn.position, 4).hit).toBe(false);

        // Reachable Point B beacon well above terrain and clear of landmark colliders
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
    '%s stays well inside <= 120 draw-call ceiling and supports 60% Eco density scaling',
    (biomeId) => {
      const world = worldFactory.createWorld(biomeId);
      const entities = world.createAmbientEntities();

      try {
        const worldDrawCalls = countRenderableDrawCalls(world.root);
        let entityDrawCalls = 0;
        for (const e of entities) {
          entityDrawCalls += countRenderableDrawCalls(e.object3D);
        }
        const totalDrawCalls = worldDrawCalls + entityDrawCalls;
        // Budget in DESIGN §4 reserves ~14 draw calls for aircraft; total scene must be <= 120
        expect(totalDrawCalls).toBeLessThanOrEqual(40);
        expect(totalDrawCalls + 14).toBeLessThanOrEqual(120);

        // Record full decorative InstancedMesh counts (exclude skim FX pool)
        const decorativeMeshes: THREE.InstancedMesh[] = [];
        world.root.traverse((o) => {
          const im = o as THREE.InstancedMesh;
          if (im.isInstancedMesh && im.name !== 'surface-skim-fx') {
            decorativeMeshes.push(im);
          }
        });
        expect(decorativeMeshes.length).toBeGreaterThanOrEqual(3);
        const fullCounts = decorativeMeshes.map((m) => m.count);

        world.setDensityScale(0.6);
        for (let i = 0; i < decorativeMeshes.length; i++) {
          const expected = Math.max(1, Math.floor(fullCounts[i]! * 0.6));
          expect(decorativeMeshes[i]!.count).toBe(expected);
        }

        world.setDensityScale(1.0);
        for (let i = 0; i < decorativeMeshes.length; i++) {
          expect(decorativeMeshes[i]!.count).toBe(fullCounts[i]!);
        }

        // Verify world.update & ambient entities update cleanly without errors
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
          e.setDensityScale?.(0.6);
          e.update({
            dt: 1 / 60,
            elapsedSec: 1.0,
            flightState: state,
            worldQuery: world.query,
            densityScale: 0.6,
          });
        }
      } finally {
        for (const e of entities) e.dispose();
        world.dispose();
      }
    },
  );

  it('Northern Levant has measurable 3-zone elevation, color, and dynamic fog progression', () => {
    const world = worldFactory.createWorld('northern-levant');
    try {
      const { query } = world;

      // Zone 0: Mediterranean Coast (sea at z = -300, headland at z = -1650)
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

      // Zone 1: Coastal Cedar Mountain Ridge (pass at z = -3780, flanks at x = ±750)
      const z1Ridge = query.getZoneInfo(0, -3780);
      const hRidgePass = query.getTerrainHeight(0, -3780);
      const hRidgeFlank = query.getTerrainHeight(750, -3780);
      expect(z1Ridge.zoneIndex).toBe(1);
      expect(query.getWaterLevel(0, -3780)).toBe(-Infinity);
      expect(hRidgePass).toBeGreaterThan(hCoastHeadland + 45);
      expect(hRidgeFlank).toBeGreaterThan(150);

      // Zone 2: Inland Arid Plateau (z = -7000)
      const z2Desert = query.getZoneInfo(0, -7000);
      const hPlateau = query.getTerrainHeight(0, -7000);
      expect(z2Desert.zoneIndex).toBe(2);
      expect(query.getWaterLevel(0, -7000)).toBe(-Infinity);
      expect(hPlateau).toBeGreaterThan(35);
      expect(hPlateau).toBeLessThan(hRidgeFlank - 35);
      expect(query.getSurfaceType(0, -7000)).toBe('sand');

      // Distinct zone names and measurable RGB shift from cool/green coast-ridge to warm ochre desert
      expect(new Set([z0Sea.zoneName, z1Ridge.zoneName, z2Desert.zoneName]).size).toBe(3);

      const cSea = new THREE.Color(z0Sea.terrainColorHex);
      const cRidge = new THREE.Color(z1Ridge.terrainColorHex);
      const cDesert = new THREE.Color(z2Desert.terrainColorHex);

      // Sea is blue/cyan dominant; cedar ridge is green/cool; desert ochre is red/warm dominant
      expect(cSea.b).toBeGreaterThan(cSea.r);
      expect(cDesert.r).toBeGreaterThan(cDesert.b + 0.2);
      expect(cDesert.r).toBeGreaterThan(cRidge.r + 0.15);

      // Dynamic fog color shifts smoothly from coastal blue (z=0) to warm desert haze (z=-8400)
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
      // Clouds use unlit MeshBasicMaterial so undersides never render dark
      const cloudEntity = entities.find((e) => e.kind === 'cloud');
      expect(cloudEntity).toBeDefined();
      const cloudMesh = cloudEntity!.object3D as THREE.InstancedMesh;
      expect((cloudMesh.material as THREE.MeshBasicMaterial).isMeshBasicMaterial).toBe(true);

      // Find beacon pillars (outer & inner cylinders inside destination-beacon)
      const beaconGroup = world.root.getObjectByName('destination-beacon');
      expect(beaconGroup).toBeDefined();
      const outerPillar = beaconGroup!.children[0] as THREE.Mesh;
      const innerPillar = beaconGroup!.children[1] as THREE.Mesh;

      // Far approach (> 400m): pillars clearly visible
      world.update(1 / 60, makeFlightState(0, 80, world.beacon.position.z + 600, 60), null);
      expect(outerPillar.visible).toBe(true);
      expect(innerPillar.visible).toBe(true);
      expect((outerPillar.material as THREE.MeshBasicMaterial).opacity).toBeGreaterThan(0.12);

      // Inside Arrival orbit (at beacon center): vertical pillars fade out cleanly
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
