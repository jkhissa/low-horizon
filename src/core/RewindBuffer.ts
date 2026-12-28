import type {
  FlightState,
  RewindBuffer as IRewindBuffer,
  RewindSnapshot,
} from '../contracts';

function createEmptySnapshot(): RewindSnapshot {
  return {
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    throttle: 0,
    afterburner: false,
    agl: 0,
    elapsedSec: 0,
    lowestCleanSkimM: Infinity,
    distanceFlownM: 0,
  };
}

export class RewindBuffer implements IRewindBuffer {
  public readonly capacity: number;
  private readonly slots: RewindSnapshot[];
  private head = 0;
  private count = 0;

  constructor(capacity = 300) {
    if (capacity < 1) {
      throw new RangeError('RewindBuffer capacity must be >= 1');
    }
    this.capacity = capacity;
    this.slots = new Array<RewindSnapshot>(capacity);
    for (let i = 0; i < capacity; i++) {
      this.slots[i] = createEmptySnapshot();
    }
  }

  public push(
    state: Readonly<FlightState>,
    elapsedSec: number,
    lowestCleanSkimM: number,
    distanceFlownM: number,
  ): void {
    const slot = this.slots[this.head]!;
    slot.position.x = state.position.x;
    slot.position.y = state.position.y;
    slot.position.z = state.position.z;
    slot.velocity.x = state.velocity.x;
    slot.velocity.y = state.velocity.y;
    slot.velocity.z = state.velocity.z;
    slot.quaternion.x = state.quaternion.x;
    slot.quaternion.y = state.quaternion.y;
    slot.quaternion.z = state.quaternion.z;
    slot.quaternion.w = state.quaternion.w;
    slot.yaw = state.yaw;
    slot.pitch = state.pitch;
    slot.roll = state.roll;
    slot.speed = state.speed;
    slot.throttle = state.throttle;
    slot.afterburner = state.afterburner;
    slot.agl = state.agl;
    slot.elapsedSec = elapsedSec;
    slot.lowestCleanSkimM = lowestCleanSkimM;
    slot.distanceFlownM = distanceFlownM;

    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  public peekOldest(): Readonly<RewindSnapshot> | null {
    if (this.count === 0) return null;
    const oldestIdx = (this.head - this.count + this.capacity) % this.capacity;
    return this.slots[oldestIdx] ?? null;
  }

  public rewind(outState: FlightState): RewindSnapshot | null {
    const oldest = this.peekOldest();
    if (!oldest) return null;

    outState.position.x = oldest.position.x;
    outState.position.y = oldest.position.y;
    outState.position.z = oldest.position.z;
    outState.velocity.x = oldest.velocity.x;
    outState.velocity.y = oldest.velocity.y;
    outState.velocity.z = oldest.velocity.z;
    outState.quaternion.x = oldest.quaternion.x;
    outState.quaternion.y = oldest.quaternion.y;
    outState.quaternion.z = oldest.quaternion.z;
    outState.quaternion.w = oldest.quaternion.w;
    outState.yaw = oldest.yaw;
    outState.pitch = oldest.pitch;
    outState.roll = oldest.roll;
    outState.speed = oldest.speed;
    outState.throttle = oldest.throttle;
    outState.afterburner = oldest.afterburner;
    outState.agl = oldest.agl;
    outState.skimming = oldest.agl <= 25;

    const cloned: RewindSnapshot = {
      position: { x: oldest.position.x, y: oldest.position.y, z: oldest.position.z },
      velocity: { x: oldest.velocity.x, y: oldest.velocity.y, z: oldest.velocity.z },
      quaternion: {
        x: oldest.quaternion.x,
        y: oldest.quaternion.y,
        z: oldest.quaternion.z,
        w: oldest.quaternion.w,
      },
      yaw: oldest.yaw,
      pitch: oldest.pitch,
      roll: oldest.roll,
      speed: oldest.speed,
      throttle: oldest.throttle,
      afterburner: oldest.afterburner,
      agl: oldest.agl,
      elapsedSec: oldest.elapsedSec,
      lowestCleanSkimM: oldest.lowestCleanSkimM,
      distanceFlownM: oldest.distanceFlownM,
    };

    this.clear();
    return cloned;
  }

  public size(): number {
    return this.count;
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
  }
}
