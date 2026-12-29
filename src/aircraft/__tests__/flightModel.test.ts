import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { FlightInput, FlightState } from '../../contracts';
import {
  AIRCRAFT_CONFIGS,
  AIRCRAFT_LIST,
  AN2_CONFIG,
  ArcadeFlightModel,
  MIG29_CONFIG,
  aircraftFactory,
  attitudeToQuat,
} from '../index';

const FIXED_DT = 1 / 60;
const DEG = Math.PI / 180;
const NEUTRAL_INPUT: FlightInput = { pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 };

function stepN(
  model: ArcadeFlightModel,
  state: FlightState,
  input: Readonly<FlightInput>,
  config: typeof MIG29_CONFIG,
  steps: number,
  corridorHalfWidth?: number,
): void {
  for (let i = 0; i < steps; i++) {
    model.step(state, input, config, FIXED_DT, corridorHalfWidth);
  }
}

function setAttitude(state: FlightState, yaw: number, pitch: number, roll: number): void {
  const q = attitudeToQuat(yaw, pitch, roll);
  state.quaternion.x = q.x;
  state.quaternion.y = q.y;
  state.quaternion.z = q.z;
  state.quaternion.w = q.w;
  state.yaw = yaw;
  state.pitch = pitch;
  state.roll = roll;
}

describe('AircraftConfig & AircraftFactory', () => {
  it('exposes both MiG-29 and An-2 with An-2 cruise speed in 35-45% of MiG-29 and v1.1 aerobatic fields', () => {
    expect(AIRCRAFT_LIST).toHaveLength(2);
    expect(AIRCRAFT_CONFIGS.mig29.id).toBe('mig29');
    expect(AIRCRAFT_CONFIGS.an2.id).toBe('an2');

    const ratio = AN2_CONFIG.cruiseSpeed / MIG29_CONFIG.cruiseSpeed;
    expect(ratio).toBeGreaterThanOrEqual(0.35);
    expect(ratio).toBeLessThanOrEqual(0.45);
    expect(MIG29_CONFIG.hasAfterburner).toBe(true);
    expect(AN2_CONFIG.hasAfterburner).toBe(false);

    // Aerobatic v1.1 tuning contracts
    expect(MIG29_CONFIG.rollRate).toBeGreaterThan(AN2_CONFIG.rollRate);
    expect(AN2_CONFIG.yawRate).toBeGreaterThan(MIG29_CONFIG.yawRate);
    expect(MIG29_CONFIG.uprightAssistMaxRollRad).toBeCloseTo(25 * DEG, 3);
    expect(AN2_CONFIG.uprightAssistMaxRollRad).toBeCloseTo(25 * DEG, 3);
    expect(MIG29_CONFIG.uprightAssistMaxPitchRad).toBeCloseTo(20 * DEG, 3);
    expect(AN2_CONFIG.uprightAssistMaxPitchRad).toBeCloseTo(20 * DEG, 3);
  });
});

describe('ArcadeFlightModel — speed & turn envelopes', () => {
  const model = new ArcadeFlightModel();

  it('maintains distinct MiG-29 vs An-2 steady cruise speeds and afterburner surge', () => {
    const mig = model.createInitialState({ x: 0, y: 120, z: 0 }, 0, MIG29_CONFIG);
    const an2 = model.createInitialState({ x: 0, y: 120, z: 0 }, 0, AN2_CONFIG);

    stepN(model, mig, NEUTRAL_INPUT, MIG29_CONFIG, 300);
    stepN(model, an2, NEUTRAL_INPUT, AN2_CONFIG, 300);

    const cruiseRatio = an2.speed / mig.speed;
    expect(cruiseRatio).toBeGreaterThanOrEqual(0.35);
    expect(cruiseRatio).toBeLessThanOrEqual(0.45);
    expect(mig.afterburner).toBe(false);
    expect(an2.afterburner).toBe(false);

    const fullThrottle: FlightInput = { pitch: 0, roll: 0, yaw: 0, throttleDelta: 1 };
    stepN(model, mig, fullThrottle, MIG29_CONFIG, 480);
    stepN(model, an2, fullThrottle, AN2_CONFIG, 480);

    expect(mig.throttle).toBe(1);
    expect(mig.afterburner).toBe(true);
    expect(mig.speed).toBeGreaterThan(MIG29_CONFIG.maxSpeed + 10);
    expect(mig.speed).toBeLessThanOrEqual(MIG29_CONFIG.afterburnerSpeed);

    expect(an2.throttle).toBe(1);
    expect(an2.afterburner).toBe(false);
    expect(an2.speed).toBeCloseTo(AN2_CONFIG.maxSpeed, 0);
    expect(an2.speed).toBeLessThanOrEqual(AN2_CONFIG.maxSpeed);
  });

  it('gives An-2 a much tighter turning radius than MiG-29 at identical 35° bank angle', () => {
    const bankRad = 35 * DEG;

    const mig = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
    const an2 = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, AN2_CONFIG);
    setAttitude(mig, 0, 0, bankRad);
    setAttitude(an2, 0, 0, bankRad);

    const prevMigYaw = mig.yaw;
    const prevAn2Yaw = an2.yaw;
    model.step(mig, NEUTRAL_INPUT, MIG29_CONFIG, FIXED_DT);
    model.step(an2, NEUTRAL_INPUT, AN2_CONFIG, FIXED_DT);

    const migYawRate = Math.abs(mig.yaw - prevMigYaw) / FIXED_DT;
    const an2YawRate = Math.abs(an2.yaw - prevAn2Yaw) / FIXED_DT;

    // Positive right bank turns right (negative yaw -> heading toward +X)
    expect(mig.yaw).toBeLessThan(0);
    expect(an2.yaw).toBeLessThan(0);

    const migRadius = mig.speed / migYawRate;
    const an2Radius = an2.speed / an2YawRate;

    expect(migRadius).toBeGreaterThan(650);
    expect(migRadius).toBeLessThan(950);
    expect(an2Radius).toBeGreaterThan(75);
    expect(an2Radius).toBeLessThan(140);
    expect(an2Radius).toBeLessThan(migRadius * 0.25);
  });
});

describe('ArcadeFlightModel — 360° quaternion aerobatics, inverted flight & Q/E yaw', () => {
  const model = new ArcadeFlightModel();

  it('completes full 360° right and left barrel rolls smoothly without gimbal lock, clamping, or snapping', () => {
    for (const cfg of AIRCRAFT_LIST) {
      for (const rollDir of [1, -1] as const) {
        const state = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, cfg);
        const input: FlightInput = { pitch: 0, roll: rollDir, yaw: 0, throttleDelta: 0 };

        let unwrappedRoll = 0;
        let prevRoll = state.roll;
        let sawInverted = false;
        let maxQuatStepAngle = 0;
        const qPrev = new THREE.Quaternion();
        const qCurr = new THREE.Quaternion();
        const upVec = new THREE.Vector3();

        const stepsForFullRoll = Math.ceil(((Math.PI * 2) / cfg.rollRate) / FIXED_DT) + 12;

        for (let i = 0; i < stepsForFullRoll; i++) {
          qPrev.set(
            state.quaternion.x,
            state.quaternion.y,
            state.quaternion.z,
            state.quaternion.w,
          );
          model.step(state, input, cfg, FIXED_DT);
          qCurr.set(
            state.quaternion.x,
            state.quaternion.y,
            state.quaternion.z,
            state.quaternion.w,
          );

          // Quaternion must stay unit-length and finite
          expect(qCurr.length()).toBeCloseTo(1, 5);
          expect(Number.isFinite(state.roll)).toBe(true);
          expect(Number.isFinite(state.pitch)).toBe(true);
          expect(Number.isFinite(state.yaw)).toBe(true);

          // Step-to-step 3D orientation delta must be smooth (no snapping!)
          const dot = Math.min(1, Math.abs(qPrev.dot(qCurr)));
          const stepAngle = 2 * Math.acos(dot);
          if (stepAngle > maxQuatStepAngle) {
            maxQuatStepAngle = stepAngle;
          }

          // Track unwrapped roll across +-PI boundary
          let delta = state.roll - prevRoll;
          if (delta > Math.PI) delta -= Math.PI * 2;
          if (delta < -Math.PI) delta += Math.PI * 2;
          unwrappedRoll += delta;
          prevRoll = state.roll;

          upVec.set(0, 1, 0).applyQuaternion(qCurr);
          if (upVec.y < -0.95) {
            sawInverted = true;
          }
        }

        expect(sawInverted).toBe(true);
        expect(Math.abs(unwrappedRoll)).toBeGreaterThan(Math.PI * 2);
        expect(Math.sign(unwrappedRoll)).toBe(rollDir);
        // Each step rotates roughly rollRate * dt (~0.06 rad max), never a sudden snap
        expect(maxQuatStepAngle).toBeLessThan(cfg.rollRate * FIXED_DT * 2.0);
      }
    }
  });

  it('completes a vertical 360° inside loop smoothly past zenith without gimbal lock or NaN', () => {
    const state = model.createInitialState({ x: 0, y: 140, z: 0 }, 0, MIG29_CONFIG);
    const loopInput: FlightInput = { pitch: 1, roll: 0, yaw: 0, throttleDelta: 1 };
    const upVec = new THREE.Vector3();
    const fwdVec = new THREE.Vector3();
    const q = new THREE.Quaternion();

    let sawVerticalClimb = false;
    let sawInvertedTop = false;
    let sawDive = false;

    const steps = Math.ceil(((Math.PI * 2) / MIG29_CONFIG.pitchRate) / FIXED_DT) + 15;
    for (let i = 0; i < steps; i++) {
      model.step(state, loopInput, MIG29_CONFIG, FIXED_DT);
      q.set(state.quaternion.x, state.quaternion.y, state.quaternion.z, state.quaternion.w);
      expect(q.length()).toBeCloseTo(1, 5);
      expect(Number.isFinite(state.position.x)).toBe(true);
      expect(Number.isFinite(state.position.y)).toBe(true);
      expect(Number.isFinite(state.position.z)).toBe(true);
      expect(Number.isFinite(state.yaw)).toBe(true);
      expect(Number.isFinite(state.pitch)).toBe(true);
      expect(Number.isFinite(state.roll)).toBe(true);

      fwdVec.set(0, 0, -1).applyQuaternion(q);
      upVec.set(0, 1, 0).applyQuaternion(q);
      if (fwdVec.y > 0.95) sawVerticalClimb = true;
      if (upVec.y < -0.9 && fwdVec.z > 0.5) sawInvertedTop = true;
      if (fwdVec.y < -0.85) sawDive = true;
    }

    expect(sawVerticalClimb).toBe(true);
    expect(sawInvertedTop).toBe(true);
    expect(sawDive).toBe(true);
  });

  it('holds stable inverted flight with zero unwanted yaw drift and zero forced upright flip', () => {
    for (const cfg of AIRCRAFT_LIST) {
      const state = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, cfg);
      setAttitude(state, 0, 0, Math.PI); // 180 deg inverted

      stepN(model, state, NEUTRAL_INPUT, cfg, 180); // 3 full seconds hands-off

      const q = new THREE.Quaternion(
        state.quaternion.x,
        state.quaternion.y,
        state.quaternion.z,
        state.quaternion.w,
      );
      const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(q);

      // Must stay stably inverted (up pointing straight down) with near-zero yaw drift
      expect(upVec.y).toBeLessThan(-0.98);
      expect(Math.abs(state.roll)).toBeGreaterThan(170 * DEG);
      expect(Math.abs(state.yaw)).toBeLessThan(0.02);
    }
  });

  it('applies hands-off upright assist strictly below 25° bank and 20° pitch (never at steep banks)', () => {
    // 1. Inside assist zone (15° bank, 10° pitch): gently levels back to 0, An-2 faster than MiG-29
    const migNear = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
    const an2Near = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, AN2_CONFIG);
    setAttitude(migNear, 0, 10 * DEG, 15 * DEG);
    setAttitude(an2Near, 0, 10 * DEG, 15 * DEG);

    stepN(model, migNear, NEUTRAL_INPUT, MIG29_CONFIG, 12); // 0.2 s
    stepN(model, an2Near, NEUTRAL_INPUT, AN2_CONFIG, 12);

    expect(Math.abs(an2Near.roll)).toBeLessThan(Math.abs(migNear.roll));
    expect(Math.abs(an2Near.pitch)).toBeLessThan(Math.abs(migNear.pitch));

    stepN(model, migNear, NEUTRAL_INPUT, MIG29_CONFIG, 150); // 2.5 s more
    stepN(model, an2Near, NEUTRAL_INPUT, AN2_CONFIG, 150);
    expect(migNear.roll).toBeCloseTo(0, 4);
    expect(migNear.pitch).toBeCloseTo(0, 4);
    expect(an2Near.roll).toBeCloseTo(0, 4);
    expect(an2Near.pitch).toBeCloseTo(0, 4);

    // 2. Outside assist zone (35° and 60° bank): must NOT auto-level roll!
    for (const bankDeg of [35, 60]) {
      const state = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
      setAttitude(state, 0, 0, bankDeg * DEG);
      stepN(model, state, NEUTRAL_INPUT, MIG29_CONFIG, 120); // 2 s hands-off
      expect(state.roll).toBeCloseTo(bankDeg * DEG, 2);
    }
  });

  it('responds cleanly to Q/E rudder yaw inputs (Q = left, E = right, An-2 stronger rudder)', () => {
    const migLeft = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
    const migRight = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
    const an2Right = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, AN2_CONFIG);

    // Hold Q/E for 0.75 s (45 ticks) to allow smooth exponential rudder ramp-in
    stepN(model, migLeft, { pitch: 0, roll: 0, yaw: -1, throttleDelta: 0 }, MIG29_CONFIG, 45);
    stepN(model, migRight, { pitch: 0, roll: 0, yaw: 1, throttleDelta: 0 }, MIG29_CONFIG, 45);
    stepN(model, an2Right, { pitch: 0, roll: 0, yaw: 1, throttleDelta: 0 }, AN2_CONFIG, 45);

    // Q (yaw = -1) steers left (+yaw, velocity.x < 0)
    expect(migLeft.yaw).toBeGreaterThan(0.35);
    expect(migLeft.velocity.x).toBeLessThan(-10);

    // E (yaw = +1) steers right (-yaw, velocity.x > 0)
    expect(migRight.yaw).toBeLessThan(-0.35);
    expect(migRight.velocity.x).toBeGreaterThan(10);

    // Symmetric response & stronger An-2 rudder authority
    expect(Math.abs(migLeft.yaw)).toBeCloseTo(Math.abs(migRight.yaw), 4);
    expect(Math.abs(an2Right.yaw)).toBeGreaterThan(Math.abs(migRight.yaw));
  });
});

describe('ArcadeFlightModel — cushions & determinism', () => {
  const model = new ArcadeFlightModel();

  it('applies soft altitude ceiling at 560-650 m and soft stall nose-drop at low speed', () => {
    const climbing = model.createInitialState({ x: 0, y: 550, z: 0 }, 0, MIG29_CONFIG);
    stepN(model, climbing, { pitch: 1, roll: 0, yaw: 0, throttleDelta: 1 }, MIG29_CONFIG, 600);
    expect(climbing.position.y).toBeLessThanOrEqual(650);
    expect(climbing.pitch).toBeLessThanOrEqual(0.02);

    const slow = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, AN2_CONFIG);
    slow.speed = AN2_CONFIG.minSpeed * 1.02;
    setAttitude(slow, 0, 0.35, 0);
    const beforePitch = slow.pitch;
    model.step(slow, { pitch: 0, roll: 0, yaw: 0, throttleDelta: -1 }, AN2_CONFIG, FIXED_DT);
    expect(slow.pitch).toBeLessThan(beforePitch);
    expect(Number.isFinite(slow.speed)).toBe(true);
  });

  it('steers aircraft safely back inside the lateral corridor whether upright or inverted', () => {
    const corridorHalfWidth = 1450;

    // Upright near +X boundary heading North
    const upright = model.createInitialState({ x: 1410, y: 120, z: -500 }, 0, MIG29_CONFIG);
    stepN(model, upright, NEUTRAL_INPUT, MIG29_CONFIG, 90, corridorHalfWidth);
    expect(upright.yaw).toBeGreaterThan(0.1);
    expect(upright.velocity.x).toBeLessThan(0);

    // Inverted near +X boundary heading North — must still steer inward safely without flipping!
    const inverted = model.createInitialState({ x: 1410, y: 200, z: -500 }, 0, MIG29_CONFIG);
    setAttitude(inverted, 0, 0, Math.PI);
    stepN(model, inverted, NEUTRAL_INPUT, MIG29_CONFIG, 90, corridorHalfWidth);
    expect(inverted.yaw).toBeGreaterThan(0.1);
    expect(inverted.velocity.x).toBeLessThan(0);
    expect(Math.abs(inverted.roll)).toBeGreaterThan(170 * DEG);
  });

  it('is 100% deterministic across repeated multi-phase aerobatic runs', () => {
    const runSequence = (cfg: typeof MIG29_CONFIG): FlightState => {
      const state = model.createInitialState({ x: 12, y: 150, z: -40 }, 0.15, cfg);
      const phases: Array<{ steps: number; input: FlightInput }> = [
        { steps: 120, input: { pitch: 0.4, roll: 1.0, yaw: 0.25, throttleDelta: 1 } },
        { steps: 150, input: { pitch: -0.25, roll: -0.8, yaw: -0.5, throttleDelta: 0 } },
        { steps: 180, input: { pitch: 0.5, roll: 0.15, yaw: 0.3, throttleDelta: -0.5 } },
        { steps: 150, input: { pitch: 0, roll: 0, yaw: 0, throttleDelta: 0.5 } },
      ];
      for (const phase of phases) {
        stepN(model, state, phase.input, cfg, phase.steps, 1450);
      }
      return state;
    };

    for (const cfg of AIRCRAFT_LIST) {
      const runA = runSequence(cfg);
      const runB = runSequence(cfg);
      expect(runA).toEqual(runB);
    }
  });
});

describe('ArcadeFlightModel — v1.2.1 smooth angular inertia, C1 upright assist & rewind reset', () => {
  const model = new ArcadeFlightModel();

  it('ramps angular rates smoothly on key press and decays smoothly on key release (MiG-29 & An-2)', () => {
    const measureAxis = (
      cfg: typeof MIG29_CONFIG,
      axis: 'roll' | 'pitch' | 'yaw',
      maxRate: number,
    ): {
      firstTickRatio: number;
      steadyRatio: number;
      releaseFirstTickRatio: number;
      releaseLaterRatio: number;
    } => {
      const state = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, cfg);
      const pressInput: FlightInput = {
        pitch: axis === 'pitch' ? 1 : 0,
        roll: axis === 'roll' ? 1 : 0,
        yaw: axis === 'yaw' ? 1 : 0,
        throttleDelta: 0,
      };
      const readAngle = (s: FlightState): number =>
        axis === 'roll' ? s.roll : axis === 'pitch' ? s.pitch : -s.yaw;

      // Tick 1 from rest: should be a small smooth fraction of steady-state rate
      const before0 = readAngle(state);
      model.step(state, pressInput, cfg, FIXED_DT);
      const firstTickRate = (readAngle(state) - before0) / FIXED_DT;
      const firstTickRatio = firstTickRate / maxRate;

      // Ramp up for 0.85 s (51 ticks); pitch/roll stay clear of steep bank effects if measured on roll/yaw/pitch
      // Use 24 ticks (0.40 s) for pitch to stay well below vertical, 48 ticks (0.80 s) for roll/yaw
      const rampTicks = axis === 'pitch' ? 24 : 48;
      let prevAngle = readAngle(state);
      let steadyRate = 0;
      for (let i = 0; i < rampTicks; i++) {
        model.step(state, pressInput, cfg, FIXED_DT);
        let delta = readAngle(state) - prevAngle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        steadyRate = delta / FIXED_DT;
        prevAngle = readAngle(state);
      }
      const steadyRatio = steadyRate / maxRate;

      // Release key: tick 1 after release should keep smooth momentum (no brick-wall snap to 0)
      model.step(state, NEUTRAL_INPUT, cfg, FIXED_DT);
      let deltaAfterRelease = readAngle(state) - prevAngle;
      if (deltaAfterRelease > Math.PI) deltaAfterRelease -= Math.PI * 2;
      if (deltaAfterRelease < -Math.PI) deltaAfterRelease += Math.PI * 2;
      const releaseFirstRate = deltaAfterRelease / FIXED_DT;
      const releaseFirstTickRatio = releaseFirstRate / steadyRate;
      prevAngle = readAngle(state);

      // After another 1.0 s (60 ticks), pilot angular momentum has decayed smoothly
      let releaseLaterRate = 0;
      for (let i = 0; i < 60; i++) {
        model.step(state, NEUTRAL_INPUT, cfg, FIXED_DT);
        let delta = readAngle(state) - prevAngle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        releaseLaterRate = delta / FIXED_DT;
        prevAngle = readAngle(state);
      }
      const releaseLaterRatio = Math.abs(releaseLaterRate) / maxRate;

      return {
        firstTickRatio,
        steadyRatio,
        releaseFirstTickRatio,
        releaseLaterRatio,
      };
    };

    for (const axis of ['roll', 'pitch', 'yaw'] as const) {
      const migMax =
        axis === 'roll'
          ? MIG29_CONFIG.rollRate
          : axis === 'pitch'
            ? MIG29_CONFIG.pitchRate
            : MIG29_CONFIG.yawRate;
      const an2Max =
        axis === 'roll'
          ? AN2_CONFIG.rollRate
          : axis === 'pitch'
            ? AN2_CONFIG.pitchRate
            : AN2_CONFIG.yawRate;

      const migM = measureAxis(MIG29_CONFIG, axis, migMax);
      const an2M = measureAxis(AN2_CONFIG, axis, an2Max);

      // Smooth ramp-in on tick 1: strictly positive but a gentle fraction (< 20%) of max rate
      expect(migM.firstTickRatio).toBeGreaterThan(0.03);
      expect(migM.firstTickRatio).toBeLessThan(0.20);
      expect(an2M.firstTickRatio).toBeGreaterThan(0.02);
      expect(an2M.firstTickRatio).toBeLessThan(0.15);

      // An-2 ramps in more gently than MiG-29 on every axis
      expect(an2M.firstTickRatio).toBeLessThan(migM.firstTickRatio);

      // Reaches strong steady-state authority when held
      expect(migM.steadyRatio).toBeGreaterThan(0.80);
      expect(an2M.steadyRatio).toBeGreaterThan(0.75);

      // Smooth ramp-out on release: retains > 70% momentum on first release tick (zero abrupt stop)
      expect(migM.releaseFirstTickRatio).toBeGreaterThan(0.70);
      expect(migM.releaseFirstTickRatio).toBeLessThan(0.98);
      expect(an2M.releaseFirstTickRatio).toBeGreaterThan(0.75);
      expect(an2M.releaseFirstTickRatio).toBeLessThan(0.99);

      // Settles calmly back to near-zero rate after release
      expect(migM.releaseLaterRatio).toBeLessThan(0.15);
      expect(an2M.releaseLaterRatio).toBeLessThan(0.15);
    }
  });

  it('fades upright assist smoothly (C1) across the 25° roll threshold and settles without overshoot', () => {
    const sampleAssistRate = (bankDeg: number): number => {
      const state = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
      setAttitude(state, 0, 0, bankDeg * DEG);
      // Step 10 ticks so assist filter builds cleanly
      stepN(model, state, NEUTRAL_INPUT, MIG29_CONFIG, 10);
      const before = state.roll;
      model.step(state, NEUTRAL_INPUT, MIG29_CONFIG, FIXED_DT);
      return Math.abs(state.roll - before) / FIXED_DT;
    };

    const rateAt15 = sampleAssistRate(15);
    const rateAt22 = sampleAssistRate(22);
    const rateAt24 = sampleAssistRate(24);
    const rateAt25 = sampleAssistRate(25);
    const rateAt26 = sampleAssistRate(26);

    // Smooth monotonic taper toward 0 as bank approaches 25 deg (no hard step discontinuity!)
    expect(rateAt15).toBeGreaterThan(rateAt22);
    expect(rateAt22).toBeGreaterThan(rateAt24);
    expect(rateAt24).toBeGreaterThan(rateAt25);
    expect(rateAt24).toBeLessThan(rateAt15 * 0.25);
    expect(rateAt25).toBeCloseTo(0, 5);
    expect(rateAt26).toBeCloseTo(0, 5);

    // Tap roll briefly inside assist zone and verify silky settle to 0 without overshooting negative
    for (const cfg of AIRCRAFT_LIST) {
      const state = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, cfg);
      stepN(model, state, { pitch: 0, roll: 1, yaw: 0, throttleDelta: 0 }, cfg, 8);
      expect(state.roll).toBeGreaterThan(0.05);

      let minRollAfterRelease = state.roll;
      for (let i = 0; i < 180; i++) {
        model.step(state, NEUTRAL_INPUT, cfg, FIXED_DT);
        if (state.roll < minRollAfterRelease) {
          minRollAfterRelease = state.roll;
        }
      }
      expect(minRollAfterRelease).toBeGreaterThan(-0.005);
      expect(state.roll).toBeCloseTo(0, 3);
    }
  });

  it('smooths coordinated bank-to-turn yaw entry and clears angular inertia on external rewind', () => {
    const state = model.createInitialState({ x: 0, y: 180, z: 0 }, 0, MIG29_CONFIG);

    // Roll from level into a right bank and verify heading yaw accelerates progressively
    let prevYaw = state.yaw;
    const yawRates: number[] = [];
    for (let i = 0; i < 18; i++) {
      model.step(state, { pitch: 0, roll: 1, yaw: 0, throttleDelta: 0 }, MIG29_CONFIG, FIXED_DT);
      yawRates.push(Math.abs(state.yaw - prevYaw) / FIXED_DT);
      prevYaw = state.yaw;
    }
    expect(yawRates[0]!).toBeLessThan(0.01);
    expect(yawRates[17]!).toBeGreaterThan(yawRates[5]!);

    // Simulate external rewind (GameApp mutates FlightState position & quaternion in place)
    state.position.x = 0;
    state.position.y = 160;
    state.position.z = -50;
    setAttitude(state, 0, 0.08, 0);

    const rollBefore = state.roll;
    model.step(state, NEUTRAL_INPUT, MIG29_CONFIG, FIXED_DT);
    // Residual pre-rewind roll inertia must be completely cleared (no unexpected spin)
    expect(Math.abs(state.roll - rollBefore)).toBeLessThan(1e-4);
  });
});

describe('Higher-Fidelity PBR Procedural Aircraft Visuals (MiG-29 & An-2)', () => {
  function countVisibleMeshes(root: THREE.Object3D): number {
    let count = 0;
    const visit = (obj: THREE.Object3D): void => {
      if (!obj.visible) {
        return;
      }
      if (obj instanceof THREE.Mesh) {
        count++;
      }
      for (const child of obj.children) {
        visit(child);
      }
    };
    visit(root);
    return count;
  }

  it('constructs PBR shadow-casting visuals within <= 14 draw calls and handles 360° flight + cockpit cleanly', () => {
    const model = new ArcadeFlightModel();

    for (const cfg of AIRCRAFT_LIST) {
      const visual = aircraftFactory.createVisual(cfg.id);
      expect(visual.id).toBe(cfg.id);
      expect(visual.root).toBeInstanceOf(THREE.Group);
      expect(visual.cockpitAnchor.parent).toBe(visual.root);
      expect(visual.cockpitFrame.visible).toBe(false);

      // Verify PBR MeshStandardMaterial & shadow casting enabled on airframe
      let standardMatCount = 0;
      let shadowCasterCount = 0;
      visual.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.material instanceof THREE.MeshStandardMaterial) {
            standardMatCount++;
          }
          if (obj.castShadow) {
            shadowCasterCount++;
          }
        }
      });
      expect(standardMatCount).toBeGreaterThanOrEqual(3);
      expect(shadowCasterCount).toBeGreaterThanOrEqual(3);

      // Hangar update
      visual.updateHangar(FIXED_DT);
      expect(visual.cockpitFrame.visible).toBe(false);
      expect(countVisibleMeshes(visual.root)).toBeGreaterThanOrEqual(4);
      expect(countVisibleMeshes(visual.root)).toBeLessThanOrEqual(14);

      // Chase barrel-roll + afterburner update
      const state = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, cfg);
      const rollInput: FlightInput = { pitch: 0.25, roll: 1, yaw: 0.4, throttleDelta: 1 };
      for (let i = 0; i < 30; i++) {
        model.step(state, rollInput, cfg, FIXED_DT);
        visual.update(FIXED_DT, state, false);
      }
      expect(visual.cockpitFrame.visible).toBe(false);
      expect(countVisibleMeshes(visual.root)).toBeGreaterThanOrEqual(5);
      expect(countVisibleMeshes(visual.root)).toBeLessThanOrEqual(14);

      // Cockpit mode update
      visual.update(FIXED_DT, state, true);
      expect(visual.cockpitFrame.visible).toBe(true);
      expect(countVisibleMeshes(visual.root)).toBeGreaterThanOrEqual(1);
      expect(countVisibleMeshes(visual.root)).toBeLessThanOrEqual(14);

      // Verify all mesh geometries have finite positions, unit normals & stay within triangle budget
      let totalTris = 0;
      visual.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const pos = obj.geometry.getAttribute('position');
          expect(pos.count).toBeGreaterThan(0);
          totalTris += obj.geometry.index ? obj.geometry.index.count / 3 : pos.count / 3;
          let allFinite = true;
          for (let i = 0; i < pos.array.length; i++) {
            if (!Number.isFinite(pos.array[i])) {
              allFinite = false;
              break;
            }
          }
          expect(allFinite).toBe(true);
          const norm = obj.geometry.getAttribute('normal');
          if (norm) {
            let normsFinite = true;
            for (let i = 0; i < norm.array.length; i++) {
              if (!Number.isFinite(norm.array[i])) {
                normsFinite = false;
                break;
              }
            }
            expect(normsFinite).toBe(true);
          }
        }
      });
      // Higher-detail PBR silhouette while remaining well within the ~14k aircraft triangle budget
      expect(totalTris).toBeGreaterThan(600);
      expect(totalTris).toBeLessThan(15000);

      expect(() => visual.dispose()).not.toThrow();
    }
  });
});
