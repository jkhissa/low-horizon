import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { AircraftConfig, AircraftVisual, FlightState } from '../../contracts';
import {
  CAMERA_NEAR_COCKPIT,
  CAMERA_NEAR_EXTERNAL,
  CameraController,
} from '../CameraController';

function makeConfig(): AircraftConfig {
  return {
    id: 'mig29',
    name: 'MiG-29',
    nickname: 'Fulcrum',
    eraTag: '1980s',
    moodSummary: 'Test',
    hudStyle: 'vector-soviet',
    audioProfile: 'jet',
    minSpeed: 48,
    cruiseSpeed: 80,
    maxSpeed: 102,
    afterburnerSpeed: 122,
    hasAfterburner: true,
    defaultThrottle: 0.5,
    thrustAccel: 1.2,
    dragDecel: 1.0,
    climbSpeedFactor: 0.4,
    pitchRate: 1.95,
    pitchReturnRate: 0.8,
    rollRate: 3.6,
    rollReturnRate: 1.0,
    yawRate: 0.85,
    uprightAssistMaxRollRad: 0.4363,
    uprightAssistMaxPitchRad: 0.349,
    turnFactor: 1.2,
    maxTanBank: 1.5,
    stallNoseDropRate: 0.4,
    collisionRadius: 3.0,
    chaseOffset: { x: 0, y: 4.0, z: 14.0 },
    chaseLookAhead: 16.0,
    baseFov: 60,
    boostFov: 70,
    cockpitFov: 66,
  };
}

function makeVisual(): AircraftVisual {
  const root = new THREE.Group();
  const cockpitAnchor = new THREE.Object3D();
  cockpitAnchor.position.set(0, 1.1, -2.5);
  const cockpitFrame = new THREE.Group();
  cockpitFrame.visible = false;
  root.add(cockpitAnchor, cockpitFrame);
  return {
    id: 'mig29',
    root,
    cockpitAnchor,
    cockpitFrame,
    update: vi.fn(),
    updateHangar: vi.fn(),
    dispose: vi.fn(),
  };
}

function makeStateFromQuat(q: THREE.Quaternion, pos = { x: 0, y: 120, z: -200 }): FlightState {
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  return {
    position: { ...pos },
    velocity: { x: fwd.x * 80, y: fwd.y * 80, z: fwd.z * 80 },
    quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
    yaw: 0,
    pitch: Math.asin(Math.max(-1, Math.min(1, fwd.y))),
    roll: 0,
    speed: 80,
    throttle: 0.5,
    afterburner: false,
    agl: pos.y,
    skimming: false,
  };
}

describe('CameraController (C^infinity roll-safe chase & quaternion cockpit)', () => {
  it('tracks a full 360-degree barrel roll smoothly with zero horizon flip or discontinuity', () => {
    const ctrl = new CameraController();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 10000);
    const config = makeConfig();
    const visual = makeVisual();

    const q = new THREE.Quaternion();
    const dq = new THREE.Quaternion();
    const localZ = new THREE.Vector3(0, 0, 1);

    const initialState = makeStateFromQuat(q);
    ctrl.snapToChase(camera, initialState, config, 0);

    const prevUp = camera.up.clone();
    let maxStepAngleRad = 0;
    let minUpY = camera.up.y;

    // Complete 1.5 full 360° barrel rolls at 60 Hz (~150 frames)
    const dt = 1 / 60;
    const rollRate = 3.6;
    for (let i = 0; i < 160; i++) {
      dq.setFromAxisAngle(localZ, -rollRate * dt);
      q.multiply(dq).normalize();
      const state = makeStateFromQuat(q, { x: 0, y: 120, z: -200 - i * 1.3 });
      visual.root.position.set(state.position.x, state.position.y, state.position.z);
      visual.root.quaternion.copy(q);

      ctrl.updateFlight(camera, 'chase', state, config, visual, 0, dt);

      expect(Number.isFinite(camera.up.x)).toBe(true);
      expect(Number.isFinite(camera.up.y)).toBe(true);
      expect(Number.isFinite(camera.up.z)).toBe(true);
      expect(camera.up.length()).toBeCloseTo(1, 4);

      const dot = Math.max(-1, Math.min(1, prevUp.dot(camera.up)));
      const stepAngle = Math.acos(dot);
      maxStepAngleRad = Math.max(maxStepAngleRad, stepAngle);
      minUpY = Math.min(minUpY, camera.up.y);
      prevUp.copy(camera.up);
    }

    // Horizon stays upright (never flips inverted) and has zero discontinuous jump
    expect(minUpY).toBeGreaterThan(0.85);
    expect(maxStepAngleRad).toBeLessThan(0.08);
  });

  it('tracks a full 360-degree vertical loop cleanly without NaN or singularity', () => {
    const ctrl = new CameraController();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 10000);
    const config = makeConfig();
    const visual = makeVisual();

    const q = new THREE.Quaternion();
    const dq = new THREE.Quaternion();
    const localX = new THREE.Vector3(1, 0, 0);

    ctrl.snapToChase(camera, makeStateFromQuat(q), config, 0);

    const dt = 1 / 60;
    const pitchRate = 1.95;
    for (let i = 0; i < 220; i++) {
      dq.setFromAxisAngle(localX, pitchRate * dt);
      q.multiply(dq).normalize();
      const state = makeStateFromQuat(q, { x: 0, y: 220, z: -300 });
      ctrl.updateFlight(camera, 'chase', state, config, visual, 0, dt);

      expect(Number.isFinite(camera.position.x)).toBe(true);
      expect(Number.isFinite(camera.position.y)).toBe(true);
      expect(Number.isFinite(camera.position.z)).toBe(true);
      expect(Number.isFinite(camera.up.y)).toBe(true);
      expect(camera.up.length()).toBeCloseTo(1, 4);
      expect(camera.position.y).toBeGreaterThanOrEqual(2.5);
    }
  });

  it('inherits full 360-degree aircraft quaternion in cockpit camera mode', () => {
    const ctrl = new CameraController();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 10000);
    const config = makeConfig();
    const visual = makeVisual();

    // Inverted aircraft (180 deg roll)
    const invertedQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
    const state = makeStateFromQuat(invertedQ, { x: 10, y: 150, z: -400 });
    visual.root.position.set(10, 150, -400);
    visual.root.quaternion.copy(invertedQ);

    ctrl.updateFlight(camera, 'cockpit', state, config, visual, 0, 1 / 60);

    expect(visual.cockpitFrame.visible).toBe(true);
    expect(camera.quaternion.angleTo(invertedQ)).toBeLessThan(1e-4);
    expect(camera.up.y).toBeCloseTo(-1, 4);
    expect(camera.fov).toBeCloseTo(config.cockpitFov, 2);
  });

  it('uses a 1.0 m near plane for external views and a tight near plane in cockpit (9500 m far)', () => {
    const ctrl = new CameraController();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, CAMERA_NEAR_EXTERNAL, 9500);
    const config = makeConfig();
    const visual = makeVisual();
    const state = makeStateFromQuat(new THREE.Quaternion(), { x: 0, y: 200, z: 0 });

    ctrl.updateFlight(camera, 'cockpit', state, config, visual, 0, 1 / 60);
    expect(camera.near).toBeCloseTo(CAMERA_NEAR_COCKPIT, 5);
    expect(camera.near).toBeLessThan(0.3);

    ctrl.updateFlight(camera, 'chase', state, config, visual, 0, 1 / 60);
    expect(camera.near).toBeCloseTo(1.0, 5);
    expect(camera.far).toBe(9500);
    expect(camera.projectionMatrix.elements.every(Number.isFinite)).toBe(true);
  });
});
