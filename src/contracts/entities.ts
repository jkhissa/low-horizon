import type * as THREE from 'three';
import type { Vec3 } from './types';
import type { FlightState } from './aircraft';
import type { WorldQuery } from './world';

/** v1 uses ambient kinds; v2 registers hostile kinds with zero core-loop rewrite. */
export type EntityKind =
  | 'cloud' | 'smoke' | 'boat' | 'bird' | 'ambient'
  | 'radar_zone' | 'patrol' | 'sam_site' | 'projectile';

export type EntityFaction = 'neutral' | 'friendly' | 'hostile';

export interface EntityUpdateContext {
  readonly dt: number;
  readonly elapsedSec: number;
  readonly flightState: Readonly<FlightState>;
  readonly worldQuery: WorldQuery;
  readonly densityScale: number;
}

export interface WorldEntity {
  readonly id: string;
  readonly kind: EntityKind;
  readonly faction: EntityFaction;
  readonly object3D: THREE.Object3D;
  getPosition(out: Vec3): Vec3;
  readonly boundingRadius?: number;
  setDensityScale?(scale: number): void;
  update(ctx: EntityUpdateContext): void;
  /** v2 seam: invoked when player enters boundingRadius (unused in v1). */
  onPlayerProximity?(distanceM: number, flightState: Readonly<FlightState>): void;
  dispose(): void;
}

export interface EntityManager {
  readonly root: THREE.Group;
  add(entity: WorldEntity): void;
  remove(id: string): void;
  getByKind(kind: EntityKind): readonly WorldEntity[];
  queryRadius(center: Readonly<Vec3>, radius: number, faction?: EntityFaction): WorldEntity[];
  setDensityScale(scale: number): void;
  update(ctx: EntityUpdateContext): void;
  clear(): void;
  count(): number;
}
