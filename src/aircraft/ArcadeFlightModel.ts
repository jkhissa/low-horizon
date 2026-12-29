import * as THREE from 'three';
import type {
  AircraftConfig,
  FlightInput,
  FlightModel,
  FlightState,
  Quat,
  Vec3,
} from '../contracts';
import {
  AIRCRAFT_RESPONSE_TUNING,
  MIG29_RESPONSE_TUNING,
  type AircraftResponseTuning,
} from './configs';

const GRAVITY = 9.81;
const THROTTLE_RATE = 0.65;
const AFTERBURNER_THRESHOLD = 0.85;
const CORRIDOR_MARGIN_M = 150;
const SOFT_CEILING_START_M = 560;
const HARD_CEILING_M = 650;
const TWO_PI = Math.PI * 2;
/** Proportional settle gain (s^-1) tuned below 1/(4*assistTau) for overdamped zero-overshoot leveling. */
const ASSIST_SETTLE_GAIN = 2.9;

// Constant unit axes (never mutated)
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const LOCAL_X = new THREE.Vector3(1, 0, 0);
const LOCAL_Y = new THREE.Vector3(0, 1, 0);
const LOCAL_Z = new THREE.Vector3(0, 0, 1);
const LOCAL_FWD = new THREE.Vector3(0, 0, -1);

// Pre-allocated scratch math objects (zero per-step allocations)
const _q = new THREE.Quaternion();
const _dqRoll = new THREE.Quaternion();
const _dqPitch = new THREE.Quaternion();
const _dqYaw = new THREE.Quaternion();
const _dqTurn = new THREE.Quaternion();
const _dqAssist = new THREE.Quaternion();
const _dqAux = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _forward = new THREE.Vector3();
const _up = new THREE.Vector3();
const _horizRight = new THREE.Vector3();
const _horizUp = new THREE.Vector3();

interface AngularFilterState {
  currentPitchRate: number;
  currentRollRate: number;
  currentYawRate: number;
  currentTurnYawRate: number;
  currentRollAssistRate: number;
  currentPitchAssistRate: number;
  hasTurnRate: boolean;
  lastQx: number;
  lastQy: number;
  lastQz: number;
  lastQw: number;
  lastPx: number;
  lastPy: number;
  lastPz: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function expAlpha(dt: number, tau: number): number {
  return tau <= 1e-6 ? 1 : 1 - Math.exp(-dt / tau);
}

function getResponseTuning(config: AircraftConfig): AircraftResponseTuning {
  return AIRCRAFT_RESPONSE_TUNING[config.id] ?? MIG29_RESPONSE_TUNING;
}

/** Wraps an angle in radians into (-PI, PI]. */
export function wrapAngle(rad: number): number {
  let a = (rad + Math.PI) % TWO_PI;
  if (a <= 0) {
    a += TWO_PI;
  }
  return a - Math.PI;
}

/**
 * Builds a plain Quat matching our aircraft attitude convention:
 * YXZ order with yaw around +Y (0 = -Z North), pitch around +X (+ = nose up),
 * and roll around -Z (+ = right wing down).
 */
export function attitudeToQuat(yaw: number, pitch: number, roll: number): Quat {
  _euler.set(pitch, yaw, -roll, 'YXZ');
  _q.setFromEuler(_euler).normalize();
  return { x: _q.x, y: _q.y, z: _q.z, w: _q.w };
}

/**
 * Extracts world-horizon bank angle in (-PI, PI] from unit forward and up vectors.
 * Returns null if the aircraft is pointed nearly straight up or down (|forward.y| >= 0.995).
 */
function computeBankAngle(
  forward: THREE.Vector3,
  up: THREE.Vector3,
  outHorizRight: THREE.Vector3,
  outHorizUp: THREE.Vector3,
): number | null {
  if (Math.abs(forward.y) >= 0.995) {
    return null;
  }
  outHorizRight.crossVectors(forward, WORLD_UP).normalize();
  outHorizUp.crossVectors(outHorizRight, forward);
  return Math.atan2(up.dot(outHorizRight), up.dot(outHorizUp));
}

function createAngularFilterState(
  state: Readonly<FlightState>,
  hasTurnRate: boolean,
): AngularFilterState {
  return {
    currentPitchRate: 0,
    currentRollRate: 0,
    currentYawRate: 0,
    currentTurnYawRate: 0,
    currentRollAssistRate: 0,
    currentPitchAssistRate: 0,
    hasTurnRate,
    lastQx: state.quaternion.x,
    lastQy: state.quaternion.y,
    lastQz: state.quaternion.z,
    lastQw: state.quaternion.w,
    lastPx: state.position.x,
    lastPy: state.position.y,
    lastPz: state.position.z,
  };
}

function resetAngularFilter(
  filter: AngularFilterState,
  state: Readonly<FlightState>,
  hasTurnRate: boolean,
): void {
  filter.currentPitchRate = 0;
  filter.currentRollRate = 0;
  filter.currentYawRate = 0;
  filter.currentTurnYawRate = 0;
  filter.currentRollAssistRate = 0;
  filter.currentPitchAssistRate = 0;
  filter.hasTurnRate = hasTurnRate;
  filter.lastQx = state.quaternion.x;
  filter.lastQy = state.quaternion.y;
  filter.lastQz = state.quaternion.z;
  filter.lastQw = state.quaternion.w;
  filter.lastPx = state.position.x;
  filter.lastPy = state.position.y;
  filter.lastPz = state.position.z;
}

function hasExternalStateJump(
  filter: Readonly<AngularFilterState>,
  state: Readonly<FlightState>,
): boolean {
  return (
    Math.abs(state.quaternion.x - filter.lastQx) > 1e-5 ||
    Math.abs(state.quaternion.y - filter.lastQy) > 1e-5 ||
    Math.abs(state.quaternion.z - filter.lastQz) > 1e-5 ||
    Math.abs(state.quaternion.w - filter.lastQw) > 1e-5 ||
    Math.abs(state.position.x - filter.lastPx) > 1e-3 ||
    Math.abs(state.position.y - filter.lastPy) > 1e-3 ||
    Math.abs(state.position.z - filter.lastPz) > 1e-3
  );
}

export class ArcadeFlightModel implements FlightModel {
  /** Per-FlightState smoothed angular-rate inertia (allocated once per createInitialState; zero per-step GC). */
  private readonly filterStates = new WeakMap<FlightState, AngularFilterState>();

  createInitialState(
    spawnPos: Vec3,
    spawnYaw: number,
    config: AircraftConfig,
  ): FlightState {
    const yaw = wrapAngle(spawnYaw);
    const speed = config.cruiseSpeed;
    const throttle = clamp(config.defaultThrottle, 0, 1);
    const afterburner = config.hasAfterburner && throttle > AFTERBURNER_THRESHOLD;

    _q.setFromAxisAngle(WORLD_UP, yaw).normalize();

    const state: FlightState = {
      position: { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
      velocity: {
        x: -Math.sin(yaw) * speed,
        y: 0,
        z: -Math.cos(yaw) * speed,
      },
      quaternion: { x: _q.x, y: _q.y, z: _q.z, w: _q.w },
      yaw,
      pitch: 0,
      roll: 0,
      speed,
      throttle,
      afterburner,
      agl: Math.max(0, spawnPos.y),
      skimming: spawnPos.y <= 25,
    };

    this.filterStates.set(state, createAngularFilterState(state, true));
    return state;
  }

  /**
   * Explicitly clears smoothed angular-rate inertia for a FlightState (also auto-detected on rewind/reset).
   */
  resetFilter(state: FlightState): void {
    const existing = this.filterStates.get(state);
    if (existing) {
      resetAngularFilter(existing, state, false);
    } else {
      this.filterStates.set(state, createAngularFilterState(state, false));
    }
  }

  /**
   * Pure, deterministic, zero-allocation quaternion fixed-step integration.
   * Mutates `state` in place per DESIGN_V2.md §3.2.
   * Supports singularity-free 360° barrel rolls, loops, inverted flight, Q/E yaw,
   * exponential angular-rate inertia, and C1-smooth upright assist & bank-to-turn coupling.
   */
  step(
    state: FlightState,
    input: Readonly<FlightInput>,
    config: AircraftConfig,
    dt: number,
    corridorHalfWidth?: number,
  ): void {
    if (dt <= 0) {
      return;
    }

    let filter = this.filterStates.get(state);
    if (!filter) {
      filter = createAngularFilterState(state, false);
      this.filterStates.set(state, filter);
    } else if (hasExternalStateJump(filter, state)) {
      // State was externally reset, rewound, or teleported: clear inertia cleanly
      resetAngularFilter(filter, state, false);
    }

    const tuning = getResponseTuning(config);
    const pitchIn = clamp(input.pitch, -1, 1);
    const rollIn = clamp(input.roll, -1, 1);
    const yawIn = clamp(input.yaw, -1, 1);
    const throttleDelta = clamp(input.throttleDelta, -1, 1);

    // Load authoritative orientation quaternion
    _q.set(
      state.quaternion.x,
      state.quaternion.y,
      state.quaternion.z,
      state.quaternion.w,
    );
    if (_q.lengthSq() < 1e-8) {
      _q.identity();
    } else {
      _q.normalize();
    }

    // 1. Smoothed Pilot Local Rotations (Exponential Angular-Rate Inertia, Singularity-Free 360° Aerobatics)
    // +rollIn = right wing down (-Z rotation), +pitchIn = nose up (+X), +yawIn = nose right (-Y)
    const targetRollRate = rollIn * config.rollRate;
    const targetPitchRate = pitchIn * config.pitchRate;
    const targetYawRate = yawIn * config.yawRate;

    filter.currentRollRate +=
      (targetRollRate - filter.currentRollRate) * expAlpha(dt, tuning.rollTau);
    filter.currentPitchRate +=
      (targetPitchRate - filter.currentPitchRate) * expAlpha(dt, tuning.pitchTau);
    filter.currentYawRate +=
      (targetYawRate - filter.currentYawRate) * expAlpha(dt, tuning.yawTau);

    if (Math.abs(rollIn) < 1e-4 && Math.abs(filter.currentRollRate) < 1e-6) {
      filter.currentRollRate = 0;
    }
    if (Math.abs(pitchIn) < 1e-4 && Math.abs(filter.currentPitchRate) < 1e-6) {
      filter.currentPitchRate = 0;
    }
    if (Math.abs(yawIn) < 1e-4 && Math.abs(filter.currentYawRate) < 1e-6) {
      filter.currentYawRate = 0;
    }

    _dqYaw.setFromAxisAngle(LOCAL_Y, -filter.currentYawRate * dt);
    _dqPitch.setFromAxisAngle(LOCAL_X, filter.currentPitchRate * dt);
    _dqRoll.setFromAxisAngle(LOCAL_Z, -filter.currentRollRate * dt);
    _q.multiply(_dqYaw).multiply(_dqPitch).multiply(_dqRoll).normalize();

    // Extract current world forward & up basis
    _forward.copy(LOCAL_FWD).applyQuaternion(_q);
    _up.copy(LOCAL_Y).applyQuaternion(_q);

    // 2. Throttle & Speed (gravity coupled to current climb sine = forward.y)
    state.throttle = clamp(state.throttle + throttleDelta * THROTTLE_RATE * dt, 0, 1);
    state.afterburner =
      config.hasAfterburner && state.throttle > AFTERBURNER_THRESHOLD;

    let targetSpeed: number;
    if (!state.afterburner) {
      const normalRange = config.hasAfterburner ? AFTERBURNER_THRESHOLD : 1;
      const t = clamp(state.throttle / normalRange, 0, 1);
      targetSpeed = lerp(config.minSpeed, config.maxSpeed, t);
    } else {
      const t = clamp(
        (state.throttle - AFTERBURNER_THRESHOLD) / (1 - AFTERBURNER_THRESHOLD),
        0,
        1,
      );
      targetSpeed = lerp(config.maxSpeed, config.afterburnerSpeed, t);
    }

    const gravityDelta = -GRAVITY * _forward.y * config.climbSpeedFactor;
    const accelRate =
      targetSpeed > state.speed ? config.thrustAccel : config.dragDecel;
    state.speed = clamp(
      state.speed + ((targetSpeed - state.speed) * accelRate + gravityDelta) * dt,
      config.minSpeed * 0.9,
      config.afterburnerSpeed,
    );

    // 3. Smoothed Coordinated Bank-to-Turn Coupling (Pre-multiplied World +Y, tapers cleanly to 0 when inverted or vertical)
    const bank = computeBankAngle(_forward, _up, _horizRight, _horizUp);
    let targetTurnYawRate = 0;
    if (bank !== null) {
      const cosBank = Math.cos(bank);
      const uprightW = smoothstep(-0.2, 0.25, cosBank);
      const levelW = 1 - smoothstep(0.88, 0.995, Math.abs(_forward.y));
      const tanBank =
        clamp(
          Math.sin(bank) / Math.max(0.35, cosBank),
          -config.maxTanBank,
          config.maxTanBank,
        ) *
        uprightW *
        levelW;
      targetTurnYawRate =
        -(GRAVITY * config.turnFactor * tanBank) /
        Math.max(state.speed, config.minSpeed);
    }

    if (!filter.hasTurnRate) {
      filter.currentTurnYawRate = targetTurnYawRate;
      filter.hasTurnRate = true;
    } else {
      filter.currentTurnYawRate +=
        (targetTurnYawRate - filter.currentTurnYawRate) * expAlpha(dt, tuning.turnTau);
      if (Math.abs(targetTurnYawRate) < 1e-8 && Math.abs(filter.currentTurnYawRate) < 1e-8) {
        filter.currentTurnYawRate = 0;
      }
    }

    if (Math.abs(filter.currentTurnYawRate) > 1e-8) {
      _dqTurn.setFromAxisAngle(WORLD_UP, filter.currentTurnYawRate * dt);
      _q.premultiply(_dqTurn);
    }

    // 4. Smooth Hands-Off Upright Assist (C1 smoothstep fade out by 25° bank / 20° pitch, overdamped silky settle)
    let targetRollAssistRate = 0;
    let targetPitchAssistRate = 0;
    if (bank !== null) {
      const absBank = Math.abs(bank);
      const rollZoneW =
        1 -
        smoothstep(
          config.uprightAssistMaxRollRad * 0.65,
          config.uprightAssistMaxRollRad,
          absBank,
        );
      const vertW = 1 - smoothstep(0.7, 0.88, Math.abs(_forward.y));
      const rollCalmW = 1 - smoothstep(0.01, 0.15, Math.abs(rollIn));
      const rollAssistW = rollZoneW * vertW * rollCalmW;

      if (rollAssistW > 1e-6 && config.rollReturnRate > 0) {
        targetRollAssistRate =
          -config.rollReturnRate *
          Math.tanh((ASSIST_SETTLE_GAIN * bank) / config.rollReturnRate) *
          rollAssistW;
      }

      const currentPitch = Math.asin(clamp(_forward.y, -1, 1));
      const absPitch = Math.abs(currentPitch);
      const pitchZoneW =
        (1 -
          smoothstep(
            config.uprightAssistMaxPitchRad * 0.65,
            config.uprightAssistMaxPitchRad,
            absPitch,
          )) *
        rollZoneW;
      const pitchCalmW = 1 - smoothstep(0.01, 0.15, Math.abs(pitchIn));
      const pitchAssistW = pitchZoneW * pitchCalmW;
      const maxPitchAssist = config.pitchReturnRate * 0.45;

      if (pitchAssistW > 1e-6 && maxPitchAssist > 0) {
        targetPitchAssistRate =
          -maxPitchAssist *
          Math.tanh((ASSIST_SETTLE_GAIN * currentPitch) / maxPitchAssist) *
          pitchAssistW;
      }
    }

    const assistAlpha = expAlpha(dt, tuning.assistTau);
    filter.currentRollAssistRate +=
      (targetRollAssistRate - filter.currentRollAssistRate) * assistAlpha;
    filter.currentPitchAssistRate +=
      (targetPitchAssistRate - filter.currentPitchAssistRate) * assistAlpha;

    if (
      Math.abs(targetRollAssistRate) < 1e-8 &&
      Math.abs(filter.currentRollAssistRate) < 1e-7
    ) {
      filter.currentRollAssistRate = 0;
    }
    if (
      Math.abs(targetPitchAssistRate) < 1e-8 &&
      Math.abs(filter.currentPitchAssistRate) < 1e-7
    ) {
      filter.currentPitchAssistRate = 0;
    }

    if (Math.abs(filter.currentRollAssistRate) > 1e-8) {
      _dqAssist.setFromAxisAngle(LOCAL_Z, -filter.currentRollAssistRate * dt);
      _q.multiply(_dqAssist);
    }

    if (Math.abs(filter.currentPitchAssistRate) > 1e-8) {
      // Recompute horizontal right after world-Y turn so pitch nudge stays purely vertical
      _forward.copy(LOCAL_FWD).applyQuaternion(_q);
      if (Math.abs(_forward.y) < 0.99) {
        _horizRight.crossVectors(_forward, WORLD_UP).normalize();
        _dqAssist.setFromAxisAngle(_horizRight, filter.currentPitchAssistRate * dt);
        _q.premultiply(_dqAssist);
      }
    }

    // Recompute forward after turn & assist
    _forward.copy(LOCAL_FWD).applyQuaternion(_q);

    // 5. Soft Stall Prevention (smoothly weighted gentle nose drop around horizontal right axis)
    if (
      state.speed < config.minSpeed * 1.12 &&
      _forward.y > 0.08 &&
      Math.abs(_forward.y) < 0.995
    ) {
      const speedW =
        1 - smoothstep(config.minSpeed * 0.95, config.minSpeed * 1.12, state.speed);
      const pitchW = smoothstep(0.08, 0.25, _forward.y);
      const stallDrop = config.stallNoseDropRate * speedW * pitchW * dt;
      if (stallDrop > 1e-8) {
        _horizRight.crossVectors(_forward, WORLD_UP).normalize();
        _dqAux.setFromAxisAngle(_horizRight, -stallDrop);
        _q.premultiply(_dqAux);
        _forward.copy(LOCAL_FWD).applyQuaternion(_q);
      }
    }

    // 6. Soft Altitude Ceiling (560 m -> 650 m): smoothly lower nose toward horizon
    if (state.position.y > SOFT_CEILING_START_M && _forward.y > 0) {
      const ceilingT = clamp(
        (state.position.y - SOFT_CEILING_START_M) /
          (HARD_CEILING_M - SOFT_CEILING_START_M),
        0,
        1,
      );
      const curPitch = Math.asin(clamp(_forward.y, -1, 1));
      const maxAllowedPitch = Math.PI * 0.45 * (1 - ceilingT);
      if (curPitch > maxAllowedPitch) {
        const drop = curPitch - maxAllowedPitch;
        if (Math.abs(_forward.y) < 0.995) {
          _horizRight.crossVectors(_forward, WORLD_UP).normalize();
        } else {
          // Fallback axis when pointed straight up
          _horizRight.copy(LOCAL_X).applyQuaternion(_q);
          _horizRight.y = 0;
          if (_horizRight.lengthSq() < 1e-6) {
            _horizRight.set(1, 0, 0);
          } else {
            _horizRight.normalize();
          }
        }
        _dqAux.setFromAxisAngle(_horizRight, -drop);
        _q.premultiply(_dqAux);
        _forward.copy(LOCAL_FWD).applyQuaternion(_q);
      }
    }

    // 7. Corridor Lateral Return Cushion (C1 smooth entry, safe even when inverted)
    if (corridorHalfWidth !== undefined && corridorHalfWidth > CORRIDOR_MARGIN_M) {
      const absX = Math.abs(state.position.x);
      const cushionStart = corridorHalfWidth - CORRIDOR_MARGIN_M;
      if (absX > cushionStart) {
        const excess = smoothstep(0, 1, (absX - cushionStart) / CORRIDOR_MARGIN_M);
        const horizLen = Math.hypot(_forward.x, _forward.z);
        if (horizLen > 0.05) {
          // Desired inward heading in XZ: back toward x = 0 with gentle North (-Z) bias
          const inX = state.position.x > 0 ? -0.94 : 0.94;
          const inZ = -0.341174; // -sqrt(1 - 0.94^2)
          const fx = _forward.x / horizLen;
          const fz = _forward.z / horizLen;
          const fwdDot = inX * fx + inZ * fz;

          if (fwdDot < 0.7) {
            // Horizontal right = forward x WORLD_UP = (-fz, 0, fx)
            const rightDot = inX * -fz + inZ * fx;
            // Positive yaw around WORLD_UP steers left (-rightDot); negative steers right (+rightDot)
            const steerYawDir =
              Math.abs(rightDot) > 0.05
                ? -Math.sign(rightDot)
                : state.position.x > 0
                  ? 1
                  : -1;
            const strength = clamp(excess * (1 - fwdDot * 0.5), 0, 1);
            _dqAux.setFromAxisAngle(WORLD_UP, steerYawDir * strength * 0.95 * dt);
            _q.premultiply(_dqAux);
          }
        }
      }
    }

    // 8. Normalize & Sync Authoritative Quaternion + Derived Angles + Velocity + Position
    _q.normalize();
    state.quaternion.x = _q.x;
    state.quaternion.y = _q.y;
    state.quaternion.z = _q.z;
    state.quaternion.w = _q.w;

    _forward.copy(LOCAL_FWD).applyQuaternion(_q);
    _up.copy(LOCAL_Y).applyQuaternion(_q);

    state.velocity.x = _forward.x * state.speed;
    state.velocity.y = _forward.y * state.speed;
    state.velocity.z = _forward.z * state.speed;

    state.position.x += state.velocity.x * dt;
    state.position.y = Math.min(
      HARD_CEILING_M,
      state.position.y + state.velocity.y * dt,
    );
    state.position.z += state.velocity.z * dt;

    // Derived telemetry angles for HUD, audio, and camera
    state.pitch = Math.asin(clamp(_forward.y, -1, 1));
    if (Math.hypot(_forward.x, _forward.z) > 1e-4) {
      state.yaw = Math.atan2(-_forward.x, -_forward.z);
    }
    const finalBank = computeBankAngle(_forward, _up, _horizRight, _horizUp);
    if (finalBank !== null) {
      state.roll = finalBank;
    }

    // Record last integrated pose for external reset/rewind detection
    filter.lastQx = state.quaternion.x;
    filter.lastQy = state.quaternion.y;
    filter.lastQz = state.quaternion.z;
    filter.lastQw = state.quaternion.w;
    filter.lastPx = state.position.x;
    filter.lastPy = state.position.y;
    filter.lastPz = state.position.z;
  }
}
