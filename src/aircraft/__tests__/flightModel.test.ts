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
} from '../index';

const FIXED_DT = 1 / 60;
const NEUTRAL_INPUT: FlightInput = { pitch: 0, roll: 0, throttleDelta: 0 };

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

describe('AircraftConfig & AircraftFactory', () => {
  it('exposes both MiG-29 and An-2 with An-2 cruise speed in 35-45% of MiG-29', () => {
    expect(AIRCRAFT_LIST).toHaveLength(2);
    expect(AIRCRAFT_CONFIGS.mig29.id).toBe('mig29');
    expect(AIRCRAFT_CONFIGS.an2.id).toBe('an2');

    const ratio = AN2_CONFIG.cruiseSpeed / MIG29_CONFIG.cruiseSpeed;
    expect(ratio).toBeGreaterThanOrEqual(0.35);
    expect(ratio).toBeLessThanOrEqual(0.45);
    expect(MIG29_CONFIG.hasAfterburner).toBe(true);
    expect(AN2_CONFIG.hasAfterburner).toBe(false);
  });
});

describe('ArcadeFlightModel — speed & turn envelopes', () => {
  const model = new ArcadeFlightModel();

  it('maintains distinct MiG-29 vs An-2 steady cruise speeds and afterburner surge', () => {
    const mig = model.createInitialState({ x: 0, y: 120, z: 0 }, 0, MIG29_CONFIG);
    const an2 = model.createInitialState({ x: 0, y: 120, z: 0 }, 0, AN2_CONFIG);

    // Level cruise for 5 seconds
    stepN(model, mig, NEUTRAL_INPUT, MIG29_CONFIG, 300);
    stepN(model, an2, NEUTRAL_INPUT, AN2_CONFIG, 300);

    const cruiseRatio = an2.speed / mig.speed;
    expect(cruiseRatio).toBeGreaterThanOrEqual(0.35);
    expect(cruiseRatio).toBeLessThanOrEqual(0.45);
    expect(mig.afterburner).toBe(false);
    expect(an2.afterburner).toBe(false);

    // Full throttle surge for 8 seconds
    const fullThrottle: FlightInput = { pitch: 0, roll: 0, throttleDelta: 1 };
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

  it('gives An-2 a much tighter turning radius than MiG-29 at identical bank angle', () => {
    const bankRad = (35 * Math.PI) / 180; // 35 deg right bank

    const mig = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
    const an2 = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, AN2_CONFIG);

    // Hold exact 35 deg bank by measuring single-step coordinated turn rate at cruise
    mig.roll = bankRad;
    an2.roll = bankRad;

    const prevMigYaw = mig.yaw;
    const prevAn2Yaw = an2.yaw;
    model.step(mig, { pitch: 0, roll: 0.0001, throttleDelta: 0 }, MIG29_CONFIG, FIXED_DT);
    model.step(an2, { pitch: 0, roll: 0.0001, throttleDelta: 0 }, AN2_CONFIG, FIXED_DT);

    const migYawRate = Math.abs(mig.yaw - prevMigYaw) / FIXED_DT;
    const an2YawRate = Math.abs(an2.yaw - prevAn2Yaw) / FIXED_DT;

    // Positive right bank turns right (negative yawRate -> heading toward +X)
    expect(mig.yaw).toBeLessThan(0);
    expect(an2.yaw).toBeLessThan(0);

    const migRadius = mig.speed / migYawRate;
    const an2Radius = an2.speed / an2YawRate;

    // DESIGN.md §3 targets: MiG ~790-810 m vs An-2 ~103 m
    expect(migRadius).toBeGreaterThan(650);
    expect(migRadius).toBeLessThan(950);
    expect(an2Radius).toBeGreaterThan(75);
    expect(an2Radius).toBeLessThan(140);
    expect(an2Radius).toBeLessThan(migRadius * 0.25);
  });
});

describe('ArcadeFlightModel — stability limits, cushions & determinism', () => {
  const model = new ArcadeFlightModel();

  it('enforces stable pitch and roll limits under sustained extreme inputs', () => {
    for (const cfg of AIRCRAFT_LIST) {
      const sUpRight = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, cfg);
      stepN(model, sUpRight, { pitch: 1, roll: 1, throttleDelta: 1 }, cfg, 300);

      expect(sUpRight.pitch).toBeLessThanOrEqual(cfg.maxPitchRad + 1e-6);
      expect(sUpRight.pitch).toBeGreaterThanOrEqual(-cfg.maxPitchRad - 1e-6);
      expect(sUpRight.roll).toBeLessThanOrEqual(cfg.maxRollRad + 1e-6);
      expect(sUpRight.roll).toBeGreaterThanOrEqual(-cfg.maxRollRad - 1e-6);

      const sDownLeft = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, cfg);
      stepN(model, sDownLeft, { pitch: -1, roll: -1, throttleDelta: -1 }, cfg, 300);

      expect(sDownLeft.pitch).toBeGreaterThanOrEqual(-cfg.maxPitchRad - 1e-6);
      expect(sDownLeft.roll).toBeGreaterThanOrEqual(-cfg.maxRollRad - 1e-6);
      expect(sDownLeft.speed).toBeGreaterThanOrEqual(cfg.minSpeed * 0.9 - 1e-6);
    }
  });

  it('auto-levels pitch and roll when inputs return to neutral (An-2 faster than MiG-29)', () => {
    const mig = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, MIG29_CONFIG);
    const an2 = model.createInitialState({ x: 0, y: 150, z: 0 }, 0, AN2_CONFIG);
    mig.pitch = 0.4;
    mig.roll = 0.7;
    an2.pitch = 0.4;
    an2.roll = 0.7;

    stepN(model, mig, NEUTRAL_INPUT, MIG29_CONFIG, 30); // 0.5 s
    stepN(model, an2, NEUTRAL_INPUT, AN2_CONFIG, 30);

    expect(Math.abs(an2.roll)).toBeLessThan(Math.abs(mig.roll));
    expect(Math.abs(an2.pitch)).toBeLessThan(Math.abs(mig.pitch));

    // After 2.5 more seconds, both are fully level
    stepN(model, mig, NEUTRAL_INPUT, MIG29_CONFIG, 150);
    stepN(model, an2, NEUTRAL_INPUT, AN2_CONFIG, 150);
    expect(mig.pitch).toBeCloseTo(0, 5);
    expect(mig.roll).toBeCloseTo(0, 5);
    expect(an2.pitch).toBeCloseTo(0, 5);
    expect(an2.roll).toBeCloseTo(0, 5);
  });

  it('applies soft altitude ceiling at 560-650 m and soft stall nose-drop at low speed', () => {
    // Ceiling check
    const climbing = model.createInitialState({ x: 0, y: 550, z: 0 }, 0, MIG29_CONFIG);
    stepN(model, climbing, { pitch: 1, roll: 0, throttleDelta: 1 }, MIG29_CONFIG, 600);
    expect(climbing.position.y).toBeLessThanOrEqual(650);
    expect(climbing.pitch).toBeLessThanOrEqual(0.02);

    // Soft stall check (low speed, nose pitched up, neutral pitch input)
    const slow = model.createInitialState({ x: 0, y: 200, z: 0 }, 0, AN2_CONFIG);
    slow.speed = AN2_CONFIG.minSpeed * 1.02;
    slow.pitch = 0.35;
    const beforePitch = slow.pitch;
    model.step(slow, { pitch: 0, roll: 0, throttleDelta: -1 }, AN2_CONFIG, FIXED_DT);
    expect(slow.pitch).toBeLessThan(beforePitch);
    expect(Number.isFinite(slow.speed)).toBe(true);
  });

  it('gently banks aircraft inward when approaching the lateral corridor boundary', () => {
    const corridorHalfWidth = 1450;
    const edgeState = model.createInitialState(
      { x: 1410, y: 120, z: -500 },
      0, // Heading straight North along +X edge
      MIG29_CONFIG,
    );

    stepN(model, edgeState, NEUTRAL_INPUT, MIG29_CONFIG, 90, corridorHalfWidth);

    // At +X boundary heading North, inward bank must be negative (left wing down -> turns toward -X)
    expect(edgeState.roll).toBeLessThan(0);
    expect(edgeState.yaw).toBeGreaterThan(0);
  });

  it('is 100% deterministic across repeated fixed-step runs', () => {
    const runSequence = (cfg: typeof MIG29_CONFIG): FlightState => {
      const state = model.createInitialState({ x: 12, y: 110, z: -40 }, 0.15, cfg);
      const phases: Array<{ steps: number; input: FlightInput }> = [
        { steps: 120, input: { pitch: 0.4, roll: 0.65, throttleDelta: 1 } },
        { steps: 150, input: { pitch: -0.25, roll: -0.8, throttleDelta: 0 } },
        { steps: 180, input: { pitch: 0.1, roll: 0.2, throttleDelta: -0.5 } },
        { steps: 150, input: { pitch: 0, roll: 0, throttleDelta: 0.5 } },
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

describe('Procedural Aircraft Visuals (MiG-29 & An-2)', () => {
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

  it('constructs valid visuals within the <= 14 draw-call budget and toggles cockpit mode cleanly', () => {
    const model = new ArcadeFlightModel();

    for (const cfg of AIRCRAFT_LIST) {
      const visual = aircraftFactory.createVisual(cfg.id);
      expect(visual.id).toBe(cfg.id);
      expect(visual.root).toBeInstanceOf(THREE.Group);
      expect(visual.cockpitAnchor.parent).toBe(visual.root);
      expect(visual.cockpitFrame.visible).toBe(false);

      // Hangar update
      visual.updateHangar(FIXED_DT);
      expect(visual.cockpitFrame.visible).toBe(false);
      expect(countVisibleMeshes(visual.root)).toBeGreaterThanOrEqual(2);
      expect(countVisibleMeshes(visual.root)).toBeLessThanOrEqual(14);

      // Chase banking + full throttle update
      const state = model.createInitialState({ x: 0, y: 120, z: 0 }, 0, cfg);
      state.roll = 0.75;
      state.throttle = 1.0;
      state.afterburner = cfg.hasAfterburner;
      for (let i = 0; i < 10; i++) {
        visual.update(FIXED_DT, state, false);
      }
      expect(visual.cockpitFrame.visible).toBe(false);
      expect(countVisibleMeshes(visual.root)).toBeGreaterThanOrEqual(3);
      expect(countVisibleMeshes(visual.root)).toBeLessThanOrEqual(14);

      // Cockpit mode update
      visual.update(FIXED_DT, state, true);
      expect(visual.cockpitFrame.visible).toBe(true);
      expect(countVisibleMeshes(visual.root)).toBeGreaterThanOrEqual(1);
      expect(countVisibleMeshes(visual.root)).toBeLessThanOrEqual(14);

      // Verify all mesh geometries contain finite vertex data (no NaNs)
      visual.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const pos = obj.geometry.getAttribute('position');
          expect(pos.count).toBeGreaterThan(0);
          for (let i = 0; i < pos.array.length; i++) {
            expect(Number.isFinite(pos.array[i])).toBe(true);
          }
        }
      });

      // Verify clean disposal does not throw
      expect(() => visual.dispose()).not.toThrow();
    }
  });
});
