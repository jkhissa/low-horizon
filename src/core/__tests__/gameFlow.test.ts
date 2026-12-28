import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type {
  AircraftConfig,
  AircraftFactory,
  AircraftId,
  AircraftVisual,
  AudioEngine,
  BiomeId,
  BiomeMeta,
  BiomeWorld,
  FlightInput,
  FlightState,
  FlightSummary,
  GameState,
  HUDState,
  PowerProfile,
  SurfaceType,
  UIController,
  UserSettings,
  Vec3,
  WorldFactory,
} from '../../contracts';
import { GameApp } from '../GameApp';
import { PowerManager } from '../PowerManager';
import type { RendererBackend } from '../RendererHost';

function createMockConfig(id: AircraftId): AircraftConfig {
  return {
    id,
    name: id === 'mig29' ? 'MiG-29' : 'An-2',
    nickname: id === 'mig29' ? 'Fulcrum' : 'Kukuruznik',
    eraTag: '1980s',
    moodSummary: 'Test aircraft',
    hudStyle: id === 'mig29' ? 'vector-soviet' : 'analog-dials',
    audioProfile: id === 'mig29' ? 'jet' : 'prop',
    minSpeed: id === 'mig29' ? 48 : 18,
    cruiseSpeed: id === 'mig29' ? 80 : 32,
    maxSpeed: id === 'mig29' ? 102 : 42,
    afterburnerSpeed: id === 'mig29' ? 122 : 42,
    hasAfterburner: id === 'mig29',
    defaultThrottle: 0.5,
    thrustAccel: 1.2,
    dragDecel: 1.0,
    climbSpeedFactor: 0.4,
    maxPitchRad: 0.6,
    pitchRate: 1.5,
    pitchReturnRate: 0.8,
    maxRollRad: 1.0,
    rollRate: 2.5,
    rollReturnRate: 1.0,
    yawRate: 0.9,
    uprightAssistMaxRollRad: 0.4363,
    uprightAssistMaxPitchRad: 0.349,
    turnFactor: 1.2,
    maxTanBank: 1.5,
    stallNoseDropRate: 0.4,
    collisionRadius: 3.0,
    chaseOffset: { x: 0, y: 4, z: 14 },
    chaseLookAhead: 16,
    baseFov: 60,
    boostFov: 70,
    cockpitFov: 66,
  };
}

function createMockAircraftFactory(): AircraftFactory {
  const configs: Record<AircraftId, AircraftConfig> = {
    mig29: createMockConfig('mig29'),
    an2: createMockConfig('an2'),
  };
  return {
    configs,
    list: [configs.mig29, configs.an2],
    flightModel: {
      createInitialState(spawnPos, spawnYaw, config): FlightState {
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spawnYaw);
        return {
          position: { ...spawnPos },
          velocity: { x: 0, y: 0, z: -config.cruiseSpeed },
          quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
          yaw: spawnYaw,
          pitch: 0,
          roll: 0,
          speed: config.cruiseSpeed,
          throttle: config.defaultThrottle,
          afterburner: false,
          agl: spawnPos.y,
          skimming: spawnPos.y <= 25,
        };
      },
      step(state: FlightState, input: Readonly<FlightInput>, _config: AircraftConfig, dt: number) {
        state.pitch += input.pitch * 0.5 * dt;
        const q = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(state.pitch, state.yaw, -state.roll, 'YXZ'),
        );
        state.quaternion.x = q.x;
        state.quaternion.y = q.y;
        state.quaternion.z = q.z;
        state.quaternion.w = q.w;
        const cosP = Math.cos(state.pitch);
        state.velocity.x = -Math.sin(state.yaw) * cosP * state.speed;
        state.velocity.y = Math.sin(state.pitch) * state.speed;
        state.velocity.z = -Math.cos(state.yaw) * cosP * state.speed;
        state.position.x += state.velocity.x * dt;
        state.position.y += state.velocity.y * dt;
        state.position.z += state.velocity.z * dt;
      },
    },
    createVisual(id: AircraftId): AircraftVisual {
      const root = new THREE.Group();
      const cockpitAnchor = new THREE.Object3D();
      cockpitAnchor.position.set(0, 1.2, -2);
      const cockpitFrame = new THREE.Group();
      cockpitFrame.visible = false;
      root.add(cockpitAnchor, cockpitFrame);
      return {
        id,
        root,
        cockpitAnchor,
        cockpitFrame,
        update: vi.fn(),
        updateHangar: vi.fn(),
        dispose: vi.fn(),
      };
    },
  };
}

function createMockWorldFactory() {
  const setDensityScaleSpy = vi.fn();
  const meta: BiomeMeta = {
    id: 'european-city',
    title: 'European Cityscape',
    subtitle: 'Golden Hour',
    lightingMood: 'Golden Hour',
    corridorLengthM: 7400,
    paletteHex: ['#ffd296', '#f4a882', '#4a628a', '#e8b38c'],
    terrainProfile: 'Valley & River',
    seed: 104729,
  };

  const beaconPos: Vec3 = { x: 0, y: 80, z: -2000 };
  const worldFactory: WorldFactory = {
    list: [meta],
    getMeta: () => meta,
    createWorld(_id: BiomeId): BiomeWorld {
      const root = new THREE.Group();
      return {
        meta,
        root,
        spawn: { position: { x: 0, y: 80, z: 0 }, yaw: 0 },
        beacon: { position: beaconPos, radius: 95, minY: 10, maxY: 200, label: 'Citadel' },
        atmosphere: {
          skyZenithHex: 0x4a628a,
          skyHorizonHex: 0xf4a882,
          sunGlowHex: 0xffd296,
          fogColorHex: 0xe8b38c,
          fogNear: 1200,
          fogFar: 3900,
          sunDirection: { x: 0.4, y: 0.3, z: -0.8 },
          sunColorHex: 0xffd296,
          sunIntensity: 1.4,
          hemiSkyHex: 0x99bbdd,
          hemiGroundHex: 0x554433,
          hemiIntensity: 0.7,
        },
        corridorHalfWidth: 1450,
        query: {
          getTerrainHeight: () => 10,
          getWaterLevel: () => 0,
          getSurfaceHeight: () => 10,
          getSurfaceType: () => 'ground',
          queryCollision(pos, radius) {
            const pen = 10 - (pos.y - radius);
            return { hit: pen >= 0, surface: 'ground', penetrationM: Math.max(0, pen) };
          },
          getDistanceToBeacon(pos) {
            const dx = beaconPos.x - pos.x;
            const dz = beaconPos.z - pos.z;
            return Math.hypot(dx, dz);
          },
          isInsideBeacon(pos) {
            const dx = beaconPos.x - pos.x;
            const dz = beaconPos.z - pos.z;
            return Math.hypot(dx, dz) <= 95 && pos.y >= 10 && pos.y <= 200;
          },
          getBearingToBeaconDeg: () => 0,
          getZoneInfo: () => ({
            zoneIndex: 0,
            zoneName: 'Valley',
            progress: 0,
            terrainColorHex: 0x668844,
          }),
        },
        setDensityScale: setDensityScaleSpy,
        update: vi.fn(),
        createAmbientEntities: () => [],
        dispose: vi.fn(),
      };
    },
  };

  return { worldFactory, setDensityScaleSpy };
}

function createMockRenderer(): RendererBackend {
  let dpr = 1.5;
  return {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 10000),
    webglPowerPreference: 'high-performance',
    getDpr: () => dpr,
    applyPowerProfile(profile: PowerProfile) {
      dpr = Math.min(2, profile.maxDpr);
    },
    applyAtmosphere: vi.fn(),
    updateShadowAnchor: vi.fn(),
    setHangarMode: vi.fn(),
    resize: vi.fn(),
    render: vi.fn(() => ({ drawCalls: 45, triangles: 19000 })),
    dispose: vi.fn(),
  };
}

function createMockAudio(): AudioEngine {
  let muted = false;
  return {
    unlock: vi.fn(),
    setAircraftProfile: vi.fn(),
    updateFlight: vi.fn(),
    playArrivalChime: vi.fn(),
    playCrashThud: vi.fn(),
    setMuted: vi.fn((m: boolean) => {
      muted = m;
    }),
    isMuted: () => muted,
    setPaused: vi.fn(),
    dispose: vi.fn(),
  };
}

function createMockUI() {
  let lastState: GameState = 'HANGAR';
  let lastSummary: FlightSummary | undefined;
  let lastCrashReason: SurfaceType | undefined;
  let lastHud: HUDState | null = null;
  let lastSettings: UserSettings | null = null;

  const ui: UIController = {
    mount: vi.fn(),
    setState(state, _selection, extra) {
      lastState = state;
      if (extra?.summary) lastSummary = extra.summary;
      if (extra?.crashReason) lastCrashReason = extra.crashReason;
    },
    updateHUD(hud) {
      lastHud = { ...hud };
    },
    updateSettings(settings) {
      lastSettings = { ...settings };
    },
    dispose: vi.fn(),
  };

  return {
    ui,
    getLastState: () => lastState,
    getLastSummary: () => lastSummary,
    getLastCrashReason: () => lastCrashReason,
    getLastHud: () => lastHud,
    getLastSettings: () => lastSettings,
  };
}

describe('GameApp core flow (crash, rewind, arrival, eco, visibility)', () => {
  it('runs Hangar -> Landscape -> Flight -> Crash -> Rewind -> Arrival cleanly', () => {
    const { worldFactory, setDensityScaleSpy } = createMockWorldFactory();
    const audio = createMockAudio();
    const mockUI = createMockUI();
    const renderer = createMockRenderer();
    const pm = new PowerManager('quality', null);

    const app = new GameApp({
      canvas: {} as HTMLCanvasElement,
      uiContainer: {} as HTMLElement,
      aircraftFactory: createMockAircraftFactory(),
      worldFactory,
      audioEngine: audio,
      uiController: mockUI.ui,
      rendererHost: renderer,
      powerManager: pm,
      enableWindowDebugHook: false,
    });

    expect(app.getState()).toBe('HANGAR');
    expect(app.getPowerStats().mode).toBe('quality');
    expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.5);
    app.selectAircraft('mig29');
    app.confirmAircraft();
    expect(app.getState()).toBe('LANDSCAPE_SELECT');
    app.selectBiome('european-city');
    app.launchFlight();
    expect(app.getState()).toBe('FLYING');

    // Fly forward for ~6 seconds (360 fixed steps at 60 Hz)
    for (let i = 0; i < 360; i++) {
      app.stepFrame(1 / 60, i * (1000 / 60));
    }
    expect(renderer.updateShadowAnchor).toHaveBeenCalled();
    const posBeforeCrash = { ...app.getFlightState()!.position };
    expect(posBeforeCrash.z).toBeLessThan(-400);

    // Trigger crash into terrain
    app.teleportToCrash();
    expect(app.getState()).toBe('CRASHED');
    expect(mockUI.getLastCrashReason()).toBe('ground');
    expect(audio.playCrashThud).toHaveBeenCalledTimes(1);

    // Rewind ~5 seconds back with guaranteed safe clearance and upright safe climb quaternion
    app.rewindFlight();
    expect(app.getState()).toBe('FLYING');
    const rewound = app.getFlightState()!;
    expect(rewound.position.z).toBeGreaterThan(posBeforeCrash.z + 300);
    expect(rewound.position.y).toBeGreaterThanOrEqual(35); // surfaceY (10) + 25
    expect(rewound.pitch).toBeGreaterThanOrEqual(0.06);
    expect(rewound.roll).toBe(0);
    const rewoundQuatLen = Math.hypot(
      rewound.quaternion.x,
      rewound.quaternion.y,
      rewound.quaternion.z,
      rewound.quaternion.w,
    );
    expect(rewoundQuatLen).toBeCloseTo(1, 5);

    // Switch through Balanced and Eco modes and verify DPR & density propagation
    app.setPowerMode('balanced');
    expect(app.getPowerStats().mode).toBe('balanced');
    expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.25);
    expect(setDensityScaleSpy).toHaveBeenCalledWith(0.55);

    app.setPowerMode('eco');
    expect(app.getPowerStats().mode).toBe('eco');
    expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.0);
    expect(setDensityScaleSpy).toHaveBeenCalledWith(0.3);

    // Toggle camera mode
    app.setCameraMode('cockpit');
    expect(app.getSettings().cameraMode).toBe('cockpit');
    expect(mockUI.getLastHud()?.cameraMode).toBe('cockpit');

    // Reach Point B beacon -> ARRIVED
    app.teleportToBeacon();
    expect(app.getState()).toBe('ARRIVED');
    expect(audio.playArrivalChime).toHaveBeenCalledTimes(1);
    const summary = mockUI.getLastSummary();
    expect(summary).toBeDefined();
    expect(summary!.aircraftId).toBe('mig29');
    expect(summary!.biomeId).toBe('european-city');
    expect(summary!.rewindsUsed).toBe(1);
    expect(summary!.distanceFlownM).toBeGreaterThan(0);

    // Fly Again resets leg cleanly to spawn
    app.restartLeg();
    expect(app.getState()).toBe('FLYING');
    expect(app.getFlightState()!.position.z).toBeCloseTo(0, 3);

    app.dispose();
  });

  it('auto-pauses flight and audio when tab visibility becomes hidden', () => {
    let hidden = false;
    const listeners = new Set<() => void>();
    const fakeDoc = {
      get hidden() {
        return hidden;
      },
      addEventListener: (_t: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_t: string, cb: () => void) => listeners.delete(cb),
    } as unknown as Document;

    const { worldFactory } = createMockWorldFactory();
    const audio = createMockAudio();
    const mockUI = createMockUI();
    const pm = new PowerManager('balanced', fakeDoc);

    const app = new GameApp({
      canvas: {} as HTMLCanvasElement,
      uiContainer: {} as HTMLElement,
      aircraftFactory: createMockAircraftFactory(),
      worldFactory,
      audioEngine: audio,
      uiController: mockUI.ui,
      rendererHost: createMockRenderer(),
      powerManager: pm,
      enableWindowDebugHook: false,
    });

    app.confirmAircraft();
    app.launchFlight();
    expect(app.getState()).toBe('FLYING');

    hidden = true;
    for (const cb of listeners) cb();

    expect(app.getState()).toBe('PAUSED');
    expect(app.getPowerStats().suspended).toBe(true);
    expect(audio.setPaused).toHaveBeenCalledWith(true);

    hidden = false;
    for (const cb of listeners) cb();
    expect(app.getPowerStats().suspended).toBe(false);

    app.dispose();
  });
});
