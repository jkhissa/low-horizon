import { describe, expect, it } from 'vitest';
import { worldFactory } from '../index';
import { europeanRiverCenterX } from '../biomes/europeanCity';

describe('world collision queries, surface types & beacon containment', () => {
  it('detects terrain, water, ice, and sand surface collisions accurately', () => {
    const eu = worldFactory.createWorld('european-city');
    const sib = worldFactory.createWorld('siberian-tundra');
    const lev = worldFactory.createWorld('northern-levant');

    try {
      // European river water collision at (xr(-500), 1.5, -500) with radius 3
      const rx = europeanRiverCenterX(-500);
      const riverHit = eu.query.queryCollision({ x: rx, y: 1.5, z: -500 }, 3);
      expect(riverHit.hit).toBe(true);
      expect(riverHit.surface).toBe('water');
      expect(riverHit.penetrationM).toBeGreaterThan(1.0);

      // Clear flight above European river
      const riverClear = eu.query.queryCollision({ x: rx, y: 40, z: -500 }, 3);
      expect(riverClear.hit).toBe(false);

      // Siberian Lake Baikal ice collision at (-150, 1.0, -2000)
      const iceHit = sib.query.queryCollision({ x: -150, y: 1.0, z: -2000 }, 3);
      expect(iceHit.hit).toBe(true);
      expect(iceHit.surface).toBe('ice');

      // Northern Levant inland desert sand terrain collision
      const desertH = lev.query.getTerrainHeight(0, -7000);
      const sandHit = lev.query.queryCollision({ x: 0, y: desertH + 1.0, z: -7000 }, 3);
      expect(sandHit.hit).toBe(true);
      expect(sandHit.surface).toBe('sand');
      expect(sandHit.penetrationM).toBeCloseTo(2.0, 2);

      const sandClear = lev.query.queryCollision({ x: 0, y: desertH + 25, z: -7000 }, 3);
      expect(sandClear.hit).toBe(false);
    } finally {
      eu.dispose();
      sib.dispose();
      lev.dispose();
    }
  });

  it('detects landmark structure collisions (bridges, cathedral spires, lighthouse, fortress) and allows under-bridge skimming', () => {
    const eu = worldFactory.createWorld('european-city');
    const sib = worldFactory.createWorld('siberian-tundra');
    const lev = worldFactory.createWorld('northern-levant');

    try {
      // European stone bridge deck at z = -1100 (deckY = 15.5)
      const bx = europeanRiverCenterX(-1100);
      const bridgeDeckHit = eu.query.queryCollision({ x: bx, y: 15.5, z: -1100 }, 2.8);
      expect(bridgeDeckHit.hit).toBe(true);
      expect(bridgeDeckHit.surface).toBe('structure');

      // Flying cleanly under the wide central stone arch at y = 6.5 m succeeds!
      const underBridge = eu.query.queryCollision({ x: bx, y: 6.5, z: -1100 }, 2.8);
      expect(underBridge.hit).toBe(false);

      // Cathedral spire landmark at z = -1450, side = +1 (offset +155)
      const spireX = europeanRiverCenterX(-1450) + 155;
      const spireBaseY = eu.query.getTerrainHeight(spireX, -1450);
      const spireHit = eu.query.queryCollision({ x: spireX, y: spireBaseY + 35, z: -1442 }, 3);
      expect(spireHit.hit).toBe(true);
      expect(spireHit.surface).toBe('structure');

      // Siberian lighthouse tower collider at (-110, padY + 20, -8000)
      const sibPadY = sib.query.getTerrainHeight(-110, -8000);
      const lighthouseHit = sib.query.queryCollision({ x: -110, y: sibPadY + 20, z: -8000 }, 3);
      expect(lighthouseHit.hit).toBe(true);
      expect(lighthouseHit.surface).toBe('structure');

      // Northern Levant hilltop stone fortress collider at (0, padY + 18, -8400)
      const fortPadY = lev.query.getTerrainHeight(0, -8400);
      const fortHit = lev.query.queryCollision({ x: 0, y: fortPadY + 18, z: -8400 }, 3);
      expect(fortHit.hit).toBe(true);
      expect(fortHit.surface).toBe('structure');

      // Eco density scaling never disables landmark colliders
      eu.setDensityScale(0.6);
      expect(eu.query.queryCollision({ x: bx, y: 15.5, z: -1100 }, 2.8).hit).toBe(true);
    } finally {
      eu.dispose();
      sib.dispose();
      lev.dispose();
    }
  });

  it('checks beacon volume containment, distance, and compass bearings accurately', () => {
    const world = worldFactory.createWorld('european-city');
    try {
      const { beacon, query } = world;
      const { x: bx, y: by, z: bz } = beacon.position;

      // Containment checks
      expect(query.isInsideBeacon({ x: bx, y: by, z: bz })).toBe(true);
      expect(query.isInsideBeacon({ x: bx + beacon.radius * 0.9, y: beacon.minY + 1, z: bz })).toBe(true);
      expect(query.isInsideBeacon({ x: bx + beacon.radius + 5, y: by, z: bz })).toBe(false);
      expect(query.isInsideBeacon({ x: bx, y: beacon.minY - 1, z: bz })).toBe(false);
      expect(query.isInsideBeacon({ x: bx, y: beacon.maxY + 1, z: bz })).toBe(false);

      // Distance check
      expect(query.getDistanceToBeacon({ x: bx, y: by, z: bz })).toBeCloseTo(0, 5);
      expect(query.getDistanceToBeacon({ x: bx, y: by, z: bz + 1000 })).toBeCloseTo(1000, 3);

      // Compass bearing checks (0 = -Z North, 90 = +X East, 180 = +Z South, 270 = -X West)
      expect(query.getBearingToBeaconDeg({ x: bx, y: by, z: bz + 500 })).toBeCloseTo(0, 3);
      expect(query.getBearingToBeaconDeg({ x: bx - 500, y: by, z: bz })).toBeCloseTo(90, 3);
      expect(query.getBearingToBeaconDeg({ x: bx, y: by, z: bz - 500 })).toBeCloseTo(180, 3);
      expect(query.getBearingToBeaconDeg({ x: bx + 500, y: by, z: bz })).toBeCloseTo(270, 3);
    } finally {
      world.dispose();
    }
  });
});
