import * as THREE from 'three';
import type {
  EntityFaction,
  EntityKind,
  EntityManager as IEntityManager,
  EntityUpdateContext,
  Vec3,
  WorldEntity,
} from '../contracts';

export class EntityManager implements IEntityManager {
  public readonly root: THREE.Group = new THREE.Group();
  private readonly entities = new Map<string, WorldEntity>();
  private readonly byKind = new Map<EntityKind, WorldEntity[]>();
  private densityScale = 1.0;
  private readonly scratchPos: Vec3 = { x: 0, y: 0, z: 0 };

  constructor() {
    this.root.name = 'EntityManagerRoot';
  }

  public add(entity: WorldEntity): void {
    if (this.entities.has(entity.id)) {
      this.remove(entity.id);
    }
    this.entities.set(entity.id, entity);
    let list = this.byKind.get(entity.kind);
    if (!list) {
      list = [];
      this.byKind.set(entity.kind, list);
    }
    list.push(entity);
    this.root.add(entity.object3D);
    if (entity.setDensityScale) {
      entity.setDensityScale(this.densityScale);
    }
  }

  public remove(id: string): void {
    const entity = this.entities.get(id);
    if (!entity) return;
    this.entities.delete(id);
    const list = this.byKind.get(entity.kind);
    if (list) {
      const idx = list.indexOf(entity);
      if (idx !== -1) {
        list.splice(idx, 1);
      }
      if (list.length === 0) {
        this.byKind.delete(entity.kind);
      }
    }
    this.root.remove(entity.object3D);
    entity.dispose();
  }

  public getByKind(kind: EntityKind): readonly WorldEntity[] {
    return this.byKind.get(kind) ?? [];
  }

  public queryRadius(
    center: Readonly<Vec3>,
    radius: number,
    faction?: EntityFaction,
  ): WorldEntity[] {
    const results: WorldEntity[] = [];
    const rSq = radius * radius;
    for (const entity of this.entities.values()) {
      if (faction !== undefined && entity.faction !== faction) continue;
      entity.getPosition(this.scratchPos);
      const dx = this.scratchPos.x - center.x;
      const dy = this.scratchPos.y - center.y;
      const dz = this.scratchPos.z - center.z;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        results.push(entity);
      }
    }
    return results;
  }

  public setDensityScale(scale: number): void {
    this.densityScale = scale;
    for (const entity of this.entities.values()) {
      if (entity.setDensityScale) {
        entity.setDensityScale(scale);
      }
    }
  }

  public update(ctx: EntityUpdateContext): void {
    const playerPos = ctx.flightState.position;
    for (const entity of this.entities.values()) {
      entity.update(ctx);
      if (entity.boundingRadius !== undefined && entity.onPlayerProximity) {
        entity.getPosition(this.scratchPos);
        const dx = this.scratchPos.x - playerPos.x;
        const dy = this.scratchPos.y - playerPos.y;
        const dz = this.scratchPos.z - playerPos.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq <= entity.boundingRadius * entity.boundingRadius) {
          entity.onPlayerProximity(Math.sqrt(distSq), ctx.flightState);
        }
      }
    }
  }

  public clear(): void {
    for (const entity of this.entities.values()) {
      this.root.remove(entity.object3D);
      entity.dispose();
    }
    this.entities.clear();
    this.byKind.clear();
  }

  public count(): number {
    return this.entities.size;
  }
}
