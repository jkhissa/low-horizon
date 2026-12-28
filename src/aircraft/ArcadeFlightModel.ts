import type {
  AircraftConfig,
  FlightInput,
  FlightModel,
  FlightState,
  Vec3,
} from '../contracts';

const GRAVITY = 9.81;
const THROTTLE_RATE = 0.65;
const AFTERBURNER_THRESHOLD = 0.85;
const CORRIDOR_MARGIN_M = 150;
const SOFT_CEILING_START_M = 560;
const HARD_CEILING_M = 650;
const TWO_PI = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) {
    return target;
  }
  return current + Math.sign(diff) * maxDelta;
}

/** Wraps an angle in radians into (-PI, PI]. */
export function wrapAngle(rad: number): number {
  let a = (rad + Math.PI) % TWO_PI;
  if (a <= 0) {
    a += TWO_PI;
  }
  return a - Math.PI;
}

export class ArcadeFlightModel implements FlightModel {
  createInitialState(
    spawnPos: Vec3,
    spawnYaw: number,
    config: AircraftConfig,
  ): FlightState {
    const yaw = wrapAngle(spawnYaw);
    const speed = config.cruiseSpeed;
    const throttle = clamp(config.defaultThrottle, 0, 1);
    const afterburner = config.hasAfterburner && throttle > AFTERBURNER_THRESHOLD;

    return {
      position: { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
      velocity: {
        x: -Math.sin(yaw) * speed,
        y: 0,
        z: -Math.cos(yaw) * speed,
      },
      yaw,
      pitch: 0,
      roll: 0,
      speed,
      throttle,
      afterburner,
      agl: Math.max(0, spawnPos.y),
      skimming: spawnPos.y <= 25,
    };
  }

  /**
   * Pure, deterministic, zero-allocation fixed-step integration.
   * Mutates `state` in place per DESIGN.md §3.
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

    const pitchIn = clamp(input.pitch, -1, 1);
    const rollIn = clamp(input.roll, -1, 1);
    const throttleDelta = clamp(input.throttleDelta, -1, 1);

    // 1. Throttle & Speed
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

    const gravityDelta = -GRAVITY * Math.sin(state.pitch) * config.climbSpeedFactor;
    const accelRate =
      targetSpeed > state.speed ? config.thrustAccel : config.dragDecel;
    state.speed = clamp(
      state.speed + ((targetSpeed - state.speed) * accelRate + gravityDelta) * dt,
      config.minSpeed * 0.9,
      config.afterburnerSpeed,
    );

    // 2. Roll (Bank) & Corridor Return Cushion
    if (Math.abs(rollIn) > 0.01) {
      state.roll += rollIn * config.rollRate * dt;
    } else {
      state.roll = moveToward(state.roll, 0, config.rollReturnRate * dt);
    }

    if (corridorHalfWidth !== undefined && corridorHalfWidth > CORRIDOR_MARGIN_M) {
      const absX = Math.abs(state.position.x);
      const cushionStart = corridorHalfWidth - CORRIDOR_MARGIN_M;
      if (absX > cushionStart) {
        const excess = clamp((absX - cushionStart) / CORRIDOR_MARGIN_M, 0, 1);
        // Desired inward heading in XZ: back toward x = 0 with gentle forward (-Z) bias
        const inX = state.position.x > 0 ? -0.94 : 0.94;
        const inZ = -0.341174; // sqrt(1 - 0.94^2)
        const sinY = Math.sin(state.yaw);
        const cosY = Math.cos(state.yaw);
        const fwdX = -sinY;
        const fwdZ = -cosY;
        const rightX = cosY;
        const rightZ = -sinY;

        const fwdDot = inX * fwdX + inZ * fwdZ;
        if (fwdDot < 0.7) {
          const rightDot = inX * rightX + inZ * rightZ;
          const bankDir =
            Math.abs(rightDot) > 0.05
              ? Math.sign(rightDot)
              : state.position.x > 0
                ? -1
                : 1;
          const strength = clamp(excess * (1 - fwdDot * 0.5), 0, 1);
          state.roll += bankDir * strength * config.rollRate * 0.85 * dt;
        }
      }
    }

    state.roll = clamp(state.roll, -config.maxRollRad, config.maxRollRad);

    // 3. Pitch, Soft Stall & Ceiling Cushion
    if (Math.abs(pitchIn) > 0.01) {
      state.pitch += pitchIn * config.pitchRate * dt;
    } else {
      state.pitch = moveToward(state.pitch, 0, config.pitchReturnRate * dt);
    }

    // Soft stall prevention (gentle nose drop, never abrupt spin)
    if (state.speed < config.minSpeed * 1.12 && state.pitch > 0.05) {
      state.pitch -= config.stallNoseDropRate * dt;
    }

    // Soft altitude ceiling: above 560 m, damp positive pitch linearly to 0 by 650 m
    if (state.position.y > SOFT_CEILING_START_M && state.pitch > 0) {
      const ceilingT = clamp(
        (state.position.y - SOFT_CEILING_START_M) /
          (HARD_CEILING_M - SOFT_CEILING_START_M),
        0,
        1,
      );
      const maxAllowedPitch = config.maxPitchRad * (1 - ceilingT);
      if (state.pitch > maxAllowedPitch) {
        state.pitch = maxAllowedPitch;
      }
    }

    state.pitch = clamp(state.pitch, -config.maxPitchRad, config.maxPitchRad);

    // 4. Coordinated Bank-to-Turn Coupling
    const tanBank = clamp(Math.tan(state.roll), -config.maxTanBank, config.maxTanBank);
    const yawRate =
      -(GRAVITY * config.turnFactor * tanBank) /
      Math.max(state.speed, config.minSpeed);
    state.yaw = wrapAngle(state.yaw + yawRate * dt);

    // 5. Velocity & Position
    const cosP = Math.cos(state.pitch);
    const sinP = Math.sin(state.pitch);
    const sinY = Math.sin(state.yaw);
    const cosY = Math.cos(state.yaw);

    state.velocity.x = -sinY * cosP * state.speed;
    state.velocity.y = sinP * state.speed;
    state.velocity.z = -cosY * cosP * state.speed;

    state.position.x += state.velocity.x * dt;
    state.position.y = Math.min(HARD_CEILING_M, state.position.y + state.velocity.y * dt);
    state.position.z += state.velocity.z * dt;
  }
}
