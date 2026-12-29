import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { AircraftConfig, AircraftVisual, FlightState } from '../../contracts';
import {
  CAMERA_NEAR_COCKPIT,
  CAMERA_NEAR_EXTERNAL,
  CameraController,
  ORBIT_PITCH_MAX_RAD,
  ORBIT_PITCH_MIN_RAD,
  ORBIT_ZOOM_MAX,
  ORBIT_ZOOM_MIN,
} from '../CameraController';
import { FIXED_DT, GameApp } from '../GameApp';
import { PowerManager } from '../PowerManager';
import type { RendererBackend } from '../RendererHost';
import type {
  AircraftFactory,
  AircraftId,
  AudioEngine,
  BiomeMeta,
  BiomeWorld,
  FlightInput,
  UIController,
  WorldFactory,
} from '../../contracts';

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

  it('supports unclamped 360-degree mid-flight free-orbit pan (including frontal nose view), pitch/zoom clamps, and shortest-path smooth reset', () => {
    const ctrl = new CameraController();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, CAMERA_NEAR_EXTERNAL, 9500);
    const config = makeConfig();
    const visual = makeVisual();
    const planePos = { x: 0, y: 200, z: -500 };
    const state = makeStateFromQuat(new THREE.Quaternion(), planePos);

    ctrl.snapToChase(camera, state, config, 0);
    // Initially behind tail (+Z since plane faces -Z)
    expect(camera.position.z).toBeGreaterThan(planePos.z + 10);

    // Drag 180° around to frontal nose view & attempt extreme pitch/zoom beyond bounds
    ctrl.addFreeOrbitDelta(Math.PI, Math.PI); // pitch should clamp to +65°
    ctrl.addFreeOrbitZoomWheel(50000); // zoom should clamp to 1.8x
    const orbitTarget = ctrl.getFreeOrbit();
    expect(orbitTarget.targetYaw).toBeCloseTo(Math.PI, 5);
    expect(orbitTarget.targetPitch).toBeCloseTo(ORBIT_PITCH_MAX_RAD, 5);
    expect(orbitTarget.targetZoom).toBeCloseTo(ORBIT_ZOOM_MAX, 5);

    // Negative pitch and zoom-in clamps
    ctrl.addFreeOrbitDelta(0, -Math.PI * 2);
    ctrl.addFreeOrbitZoomWheel(-50000);
    expect(ctrl.getFreeOrbit().targetPitch).toBeCloseTo(ORBIT_PITCH_MIN_RAD, 5);
    expect(ctrl.getFreeOrbit().targetZoom).toBeCloseTo(ORBIT_ZOOM_MIN, 5);

    // Set exact frontal view (yaw = π, pitch = 0, zoom = 1.0) and verify silky exponential convergence
    ctrl.setFreeOrbit(Math.PI, 0, 1.0, false);
    const beforeYaw = ctrl.getFreeOrbit().yaw;
    ctrl.updateFlight(camera, 'chase', state, config, visual, 0, 1 / 60);
    const afterOneFrameYaw = ctrl.getFreeOrbit().yaw;
    // Exponentially eases partway on first frame (smooth, not an abrupt jump)
    expect(afterOneFrameYaw).toBeGreaterThan(beforeYaw);
    expect(afterOneFrameYaw).toBeLessThan(Math.PI);

    for (let i = 0; i < 60; i++) {
      ctrl.updateFlight(camera, 'chase', state, config, visual, 0, 1 / 60);
    }
    // Camera is now smoothly positioned IN FRONT of the nose (-Z side of planePos) looking back at the plane
    expect(camera.position.z).toBeLessThan(planePos.z - 10);
    const camToPlane = new THREE.Vector3(planePos.x, planePos.y, planePos.z)
      .sub(camera.position)
      .normalize();
    const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    expect(camForward.dot(camToPlane)).toBeGreaterThan(0.95);

    // Orbit multiple full turns (> 360°) then smoothly recenter via resetFreeOrbit(false)
    ctrl.setFreeOrbit(Math.PI * 4 + 0.4, 0.35, 1.5, true);
    ctrl.resetFreeOrbit(false);
    // Wrapped current yaw should take shortest path (+0.4 rad -> 0), not spin 2 full turns
    expect(Math.abs(ctrl.getFreeOrbit().yaw)).toBeLessThanOrEqual(Math.PI);
    expect(ctrl.getFreeOrbit().yaw).toBeCloseTo(0.4, 4);

    for (let i = 0; i < 60; i++) {
      ctrl.updateFlight(camera, 'chase', state, config, visual, 0, 1 / 60);
    }
    const settled = ctrl.getFreeOrbit();
    expect(Math.abs(settled.yaw)).toBeLessThan(0.01);
    expect(Math.abs(settled.pitch)).toBeLessThan(0.01);
    expect(settled.zoom).toBeCloseTo(1.0, 2);
    // Back behind tail
    expect(camera.position.z).toBeGreaterThan(planePos.z + 10);
  });

  it('keeps aircraft-to-camera offset jitter-free under variable high-refresh frame times via fixed-timestep interpolation', () => {
    const config = makeConfig();
    const visualRoot = new THREE.Group();
    const cockpitAnchor = new THREE.Object3D();
    const cockpitFrame = new THREE.Group();
    visualRoot.add(cockpitAnchor, cockpitFrame);

    const aircraftFactory: AircraftFactory = {
      configs: { mig29: config, an2: { ...config, id: 'an2' } },
      list: [config],
      flightModel: {
        createInitialState(spawnPos, spawnYaw, cfg): FlightState {
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spawnYaw);
          return {
            position: { ...spawnPos },
            velocity: { x: 0, y: 0, z: -cfg.cruiseSpeed },
            quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
            yaw: spawnYaw,
            pitch: 0,
            roll: 0,
            speed: cfg.cruiseSpeed,
            throttle: 0.5,
            afterburner: false,
            agl: spawnPos.y,
            skimming: false,
          };
        },
        step(state: FlightState, _input: Readonly<FlightInput>, _cfg: AircraftConfig, dt: number) {
          state.position.z -= state.speed * dt;
        },
      },
      createVisual(id: AircraftId): AircraftVisual {
        return {
          id,
          root: visualRoot,
          cockpitAnchor,
          cockpitFrame,
          update: vi.fn(),
          updateHangar: vi.fn(),
          dispose: vi.fn(),
        };
      },
    };

    const meta: BiomeMeta = {
      id: 'european-city',
      title: 'Test',
      subtitle: 'Test',
      lightingMood: 'Test',
      corridorLengthM: 8000,
      paletteHex: ['#fff', '#fff', '#fff', '#fff'],
      terrainProfile: 'Flat',
      seed: 1,
    };

    const worldFactory: WorldFactory = {
      list: [meta],
      getMeta: () => meta,
      createWorld(): BiomeWorld {
        return {
          meta,
          root: new THREE.Group(),
          spawn: { position: { x: 0, y: 150, z: 0 }, yaw: 0 },
          beacon: { position: { x: 0, y: 150, z: -9000 }, radius: 95, minY: 10, maxY: 300, label: 'B' },
          atmosphere: {
            skyZenithHex: 0x4a628a,
            skyHorizonHex: 0xf4a882,
            sunGlowHex: 0xffd296,
            fogColorHex: 0xe8b38c,
            fogNear: 1500,
            fogFar: 7000,
            sunDirection: { x: 0.4, y: 0.5, z: -0.7 },
            sunColorHex: 0xffd296,
            sunIntensity: 1.4,
            hemiSkyHex: 0x99bbdd,
            hemiGroundHex: 0x554433,
            hemiIntensity: 0.7,
          },
          corridorHalfWidth: 1500,
          query: {
            getTerrainHeight: () => 0,
            getWaterLevel: () => 0,
            getSurfaceHeight: () => 0,
            getSurfaceType: () => 'ground',
            queryCollision: () => ({ hit: false, surface: 'ground', penetrationM: 0 }),
            getDistanceToBeacon: () => 5000,
            isInsideBeacon: () => false,
            getBearingToBeaconDeg: () => 0,
            getZoneInfo: () => ({ zoneIndex: 0, zoneName: 'Z', progress: 0, terrainColorHex: 0 }),
          },
          setDensityScale: vi.fn(),
          update: vi.fn(),
          createAmbientEntities: () => [],
          dispose: vi.fn(),
        };
      },
    };

    const camera = new THREE.PerspectiveCamera(60, 16 / 9, CAMERA_NEAR_EXTERNAL, 9500);
    const renderer: RendererBackend = {
      scene: new THREE.Scene(),
      camera,
      webglPowerPreference: 'high-performance',
      getDpr: () => 1,
      applyPowerProfile: vi.fn(),
      applyAtmosphere: vi.fn(),
      updateShadowAnchor: vi.fn(),
      setHangarMode: vi.fn(),
      resize: vi.fn(),
      render: vi.fn(() => ({ drawCalls: 10, triangles: 1000 })),
      dispose: vi.fn(),
    };

    const audio: AudioEngine = {
      unlock: vi.fn(),
      setAircraftProfile: vi.fn(),
      updateFlight: vi.fn(),
      playArrivalChime: vi.fn(),
      playCrashThud: vi.fn(),
      setMuted: vi.fn(),
      isMuted: () => false,
      setPaused: vi.fn(),
      dispose: vi.fn(),
    };

    const ui: UIController = {
      mount: vi.fn(),
      setState: vi.fn(),
      updateHUD: vi.fn(),
      updateSettings: vi.fn(),
      dispose: vi.fn(),
    };

    const app = new GameApp({
      canvas: {} as HTMLCanvasElement,
      uiContainer: {} as HTMLElement,
      aircraftFactory,
      worldFactory,
      audioEngine: audio,
      uiController: ui,
      rendererHost: renderer,
      powerManager: new PowerManager('quality', null),
      enableWindowDebugHook: false,
    });

    app.confirmAircraft();
    app.launchFlight();

    // Prime 1 full physics tick so prevPose != currPose
    let nowMs = 0;
    app.stepFrame(FIXED_DT, (nowMs += FIXED_DT * 1000));

    // Simulate variable high-refresh frame intervals (144 Hz, 120 Hz, uneven jitter: 7ms, 9ms, 13ms, 6ms, 21ms)
    const dts = [0.007, 0.009, 0.013, 0.006, 0.021, 0.008, 0.011, 0.007, 0.015, 0.009];
    let prevVisualZ = visualRoot.position.z;
    const expectedOffsetZ = config.chaseOffset.z;
    const expectedOffsetY = config.chaseOffset.y;

    for (let i = 0; i < 40; i++) {
      const dt = dts[i % dts.length]!;
      nowMs += dt * 1000;
      app.stepFrame(dt, nowMs);

      const visualZ = visualRoot.position.z;
      const stepDeltaZ = prevVisualZ - visualZ;
      // Every single render frame — even 0-physics-step frames — advances smoothly at cruiseSpeed * dt
      expect(stepDeltaZ).toBeCloseTo(config.cruiseSpeed * dt, 3);
      prevVisualZ = visualZ;

      // Camera maintains exact rock-solid offset relative to the rendered aircraft (zero jitter)
      const relZ = camera.position.z - visualRoot.position.z;
      const relY = camera.position.y - visualRoot.position.y;
      expect(relZ).toBeCloseTo(expectedOffsetZ, 4);
      expect(relY).toBeCloseTo(expectedOffsetY, 4);
    }

    // Switching to cockpit resets orbit cleanly
    app.setCameraOrbit(1.2, 0.3, 1.4, true);
    expect(app.getCameraOrbit().yaw).toBeCloseTo(1.2, 5);
    app.setCameraMode('cockpit');
    expect(app.getCameraOrbit().yaw).toBe(0);
    expect(app.getCameraOrbit().pitch).toBe(0);
    expect(app.getCameraOrbit().zoom).toBe(1.0);

    app.dispose();
  });
});
