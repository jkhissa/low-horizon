import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type {
  EntityFaction,
  EntityKind,
  EntityUpdateContext,
  FlightState,
  Vec3,
  WorldEntity,
  WorldQuery,
} from '../../contracts';
import { EntityManager } from '../EntityManager';

function makeMockEntity(opts: {
  id: string;
  kind: EntityKind;
  faction?: EntityFaction;
  pos: Vec3;
  boundingRadius?: number;
}) {
  const obj = new THREE.Object3D();
  obj.position.set(opts.pos.x, opts.pos.y, opts.pos.z);

  const onUpdate = vi.fn();
  const onProximity = vi.fn();
  const onDensity = vi.fn();
  const onDispose = vi.fn();

  const entity: WorldEntity = {
    id: opts.id,
    kind: opts.kind,
    faction: opts.faction ?? 'neutral',
    object3D: obj,
    boundingRadius: opts.boundingRadius,
    getPosition(out: Vec3) {
      out.x = obj.position.x;
      out.y = obj.position.y;
      out.z = obj.position.z;
      return out;
    },
    setDensityScale: onDensity,
    update: onUpdate,
    onPlayerProximity: opts.boundingRadius !== undefined ? onProximity : undefined,
    dispose: onDispose,
  };

  return { entity, onUpdate, onProximity, onDensity, onDispose };
}

function makeFlightState(pos: Vec3): FlightState {
  return {
    position: { ...pos },
    velocity: { x: 0, y: 0, z: -80 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 80,
    throttle: 0.5,
    afterburner: false,
    agl: 60,
    skimming: false,
  };
}

describe('EntityManager', () => {
  it('adds, queries by kind & radius/faction, scales density, and disposes cleanly', () => {
    const mgr = new EntityManager();
    const cloud = makeMockEntity({ id: 'cloud-1', kind: 'cloud', pos: { x: 0, y: 200, z: -100 } });
    const sam = makeMockEntity({
      id: 'sam-1',
      kind: 'sam_site',
      faction: 'hostile',
      pos: { x: 20, y: 10, z: -50 },
      boundingRadius: 100,
    });

    mgr.setDensityScale(0.6);
    mgr.add(cloud.entity);
    mgr.add(sam.entity);

    expect(mgr.count()).toBe(2);
    expect(mgr.root.children).toHaveLength(2);
    expect(cloud.onDensity).toHaveBeenCalledWith(0.6);
    expect(sam.onDensity).toHaveBeenCalledWith(0.6);
    expect(mgr.getByKind('cloud')).toHaveLength(1);
    expect(mgr.getByKind('sam_site')).toHaveLength(1);

    const nearbyHostiles = mgr.queryRadius({ x: 0, y: 10, z: -50 }, 40, 'hostile');
    expect(nearbyHostiles).toHaveLength(1);
    expect(nearbyHostiles[0]?.id).toBe('sam-1');

    const nearbyNeutral = mgr.queryRadius({ x: 0, y: 10, z: -50 }, 40, 'neutral');
    expect(nearbyNeutral).toHaveLength(0);

    mgr.remove('cloud-1');
    expect(cloud.onDispose).toHaveBeenCalledTimes(1);
    expect(mgr.count()).toBe(1);

    mgr.clear();
    expect(sam.onDispose).toHaveBeenCalledTimes(1);
    expect(mgr.count()).toBe(0);
    expect(mgr.root.children).toHaveLength(0);
  });

  it('triggers v2 onPlayerProximity seam only when player enters boundingRadius', () => {
    const mgr = new EntityManager();
    const radar = makeMockEntity({
      id: 'radar-1',
      kind: 'radar_zone',
      faction: 'hostile',
      pos: { x: 0, y: 50, z: -500 },
      boundingRadius: 150,
    });
    mgr.add(radar.entity);

    const mockQuery = {} as WorldQuery;

    // Far away (500m away > 150m)
    const farCtx: EntityUpdateContext = {
      dt: 1 / 60,
      elapsedSec: 1,
      flightState: makeFlightState({ x: 0, y: 50, z: 0 }),
      worldQuery: mockQuery,
      densityScale: 1,
    };
    mgr.update(farCtx);
    expect(radar.onUpdate).toHaveBeenCalledTimes(1);
    expect(radar.onProximity).not.toHaveBeenCalled();

    // Inside radius (50m away <= 150m)
    const nearCtx: EntityUpdateContext = {
      dt: 1 / 60,
      elapsedSec: 2,
      flightState: makeFlightState({ x: 30, y: 50, z: -460 }),
      worldQuery: mockQuery,
      densityScale: 1,
    };
    mgr.update(nearCtx);
    expect(radar.onUpdate).toHaveBeenCalledTimes(2);
    expect(radar.onProximity).toHaveBeenCalledTimes(1);
    expect(radar.onProximity.mock.calls[0]?.[0]).toBeCloseTo(50, 4);
  });
});
