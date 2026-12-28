import type * as THREE from 'three';
import type { AircraftId, Quat, Vec3 } from './types';

export interface AircraftConfig {
  readonly id: AircraftId;
  readonly name: string;
  readonly nickname: string;
  readonly eraTag: string;
  readonly moodSummary: string;
  readonly hudStyle: 'vector-soviet' | 'analog-dials';
  readonly audioProfile: 'jet' | 'prop';
  // Speeds in m/s (1:1 world scale; HUD displays speed * 3.6 km/h)
  readonly minSpeed: number;
  readonly cruiseSpeed: number;
  readonly maxSpeed: number;
  readonly afterburnerSpeed: number;
  readonly hasAfterburner: boolean;
  readonly defaultThrottle: number;
  // Aerodynamics & attitude coupling
  readonly thrustAccel: number;
  readonly dragDecel: number;
  readonly climbSpeedFactor: number;
  readonly maxPitchRad?: number;
  readonly pitchRate: number;
  readonly pitchReturnRate: number;
  readonly maxRollRad?: number;
  readonly rollRate: number;
  readonly rollReturnRate: number;
  /** Rudder yaw rate (rad/s) for Q/E keys. */
  readonly yawRate: number;
  /** Auto-level roll only when |roll| < uprightAssistMaxRollRad (e.g. 25 deg = 0.4363 rad). */
  readonly uprightAssistMaxRollRad: number;
  /** Gentle level assist pitch only when |pitch| < uprightAssistMaxPitchRad (e.g. 20 deg = 0.349 rad). */
  readonly uprightAssistMaxPitchRad: number;
  readonly turnFactor: number;
  readonly maxTanBank: number;
  readonly stallNoseDropRate: number;
  // Collision & camera tuning
  readonly collisionRadius: number;
  readonly chaseOffset: Vec3;
  readonly chaseLookAhead: number;
  readonly baseFov: number;
  readonly boostFov: number;
  readonly cockpitFov: number;
}

export interface FlightInput {
  /** -1 (nose down) to +1 (nose up), after Invert Pitch applied (Shift/Ctrl, ArrowUp/ArrowDown) */
  pitch: number;
  /** -1 (roll left) to +1 (roll right) (A/D, ArrowLeft/ArrowRight) */
  roll: number;
  /** -1 (rudder left, Q) to +1 (rudder right, E) */
  yaw: number;
  /** -1 (decelerate, S), 0 (hold), +1 (accelerate, W) */
  throttleDelta: number;
}

export interface FlightState {
  position: Vec3;
  velocity: Vec3;
  /** Authoritative 3D orientation (local -Z forward, +Y up, +X right). */
  quaternion: Quat;
  /** Derived each step from quaternion for HUD, audio, and telemetry: */
  yaw: number;        // world heading rad in (-PI, PI]; 0 = -Z (North), -PI/2 = +X (East)
  pitch: number;      // world flight-path pitch rad in [-PI/2, +PI/2]; + = nose up
  roll: number;       // full 360 deg bank rad in (-PI, PI]; + = right wing down, +-PI = inverted
  speed: number;      // scalar airspeed (m/s)
  throttle: number;   // [0, 1]; > 0.85 engages afterburner if supported
  afterburner: boolean;
  agl: number;        // altitude above ground/water (m), updated by core
  skimming: boolean;  // true when agl <= 25 m
}

export interface FlightModel {
  createInitialState(spawnPos: Vec3, spawnYaw: number, config: AircraftConfig): FlightState;
  /** Mutates `state` in place for zero-GC fixed-step simulation. */
  step(
    state: FlightState,
    input: Readonly<FlightInput>,
    config: AircraftConfig,
    dt: number,
    corridorHalfWidth?: number,
  ): void;
}

export interface AircraftVisual {
  readonly id: AircraftId;
  readonly root: THREE.Group;
  readonly cockpitAnchor: THREE.Object3D;
  /** Lightweight foreground framing shown ONLY in cockpit camera mode. */
  readonly cockpitFrame: THREE.Group;
  update(dt: number, state: Readonly<FlightState>, isCockpit: boolean): void;
  updateHangar(dt: number): void;
  dispose(): void;
}

export interface AircraftFactory {
  readonly configs: Readonly<Record<AircraftId, AircraftConfig>>;
  readonly list: readonly AircraftConfig[];
  readonly flightModel: FlightModel;
  createVisual(id: AircraftId): AircraftVisual;
}
