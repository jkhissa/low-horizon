import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createAircraftFactory } from '../../aircraft';
import type {
  AircraftId,
  AudioEngine,
  BiomeId,
  FlightInput,
  InputManager as IInputManager,
  PowerProfile,
  UIController,
} from '../../contracts';
import { EntityManager } from '../../entities';
import { createWorldFactory } from '../../world';
import { GameApp } from '../GameApp';
import { PowerManager } from '../PowerManager';
import type { RendererBackend } from '../RendererHost';

function createHeadlessRenderer(): RendererBackend {
  let dpr = 1.5;
  return {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(58, 16 / 9, 0.25, 13000),
    webglPowerPreference: 'high-performance',
    getDpr: () => dpr,
    applyPowerProfile(profile: PowerProfile) {
      dpr = Math.min(2, profile.maxDpr);
    },
    applyAtmosphere: vi.fn(),
    updateShadowAnchor: vi.fn(),
    setHangarMode: vi.fn(),
    resize: vi.fn(),
    render: vi.fn(() => ({ drawCalls: 36, triangles: 24000 })),
    dispose: vi.fn(),
  };
}

function createNoopAudio(): AudioEngine {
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

function createNoopUI(): UIController {
  return {
    mount: vi.fn(),
    setState: vi.fn(),
    updateHUD: vi.fn(),
    updateSettings: vi.fn(),
    dispose: vi.fn(),
  };
}

describe('GameApp full integration across all 6 aircraft x biome combos', () => {
  const aircraftIds: AircraftId[] = ['mig29', 'an2'];
  const biomeIds: BiomeId[] = ['european-city', 'siberian-tundra', 'northern-levant'];

  for (const aircraftId of aircraftIds) {
    for (const biomeId of biomeIds) {
      it(`launches, flies, toggles Eco/Cockpit, recovers crash via rewind, and arrives (${aircraftId} @ ${biomeId})`, () => {
        const app = new GameApp({
          canvas: {} as HTMLCanvasElement,
          uiContainer: {} as HTMLElement,
          aircraftFactory: createAircraftFactory(),
          worldFactory: createWorldFactory(),
          audioEngine: createNoopAudio(),
          uiController: createNoopUI(),
          rendererHost: createHeadlessRenderer(),
          powerManager: new PowerManager('quality', null),
          entityManager: new EntityManager(),
          enableWindowDebugHook: false,
        });

        app.selectAircraft(aircraftId);
        app.confirmAircraft();
        app.selectBiome(biomeId);
        app.launchFlight();

        expect(app.getState()).toBe('FLYING');
        const initial = app.getFlightState()!;
        const initialZ = initial.position.z;
        expect(initial.agl).toBeGreaterThanOrEqual(40);

        // Fly 180 fixed steps (3 seconds)
        for (let i = 0; i < 180; i++) {
          app.stepFrame(1 / 60, i * (1000 / 60));
        }
        expect(app.getState()).toBe('FLYING');
        expect(app.getFlightState()!.position.z).toBeLessThan(initialZ - 50);

        // Default Quality mode
        expect(app.getPowerStats().mode).toBe('quality');
        expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.5);

        // Toggle Balanced -> Eco modes and cockpit camera cleanly
        app.setPowerMode('balanced');
        expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.25);
        app.setPowerMode('eco');
        expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.0);
        app.setCameraMode('cockpit');
        expect(app.getSettings().cameraMode).toBe('cockpit');
        app.stepFrame(1 / 60, 4000);

        // Crash and rewind cleanly to upright safe climb
        app.teleportToCrash();
        expect(app.getState()).toBe('CRASHED');
        app.rewindFlight();
        expect(app.getState()).toBe('FLYING');
        expect(app.getFlightState()!.agl).toBeGreaterThanOrEqual(24.9);
        expect(app.getFlightState()!.roll).toBe(0);
        expect(app.getFlightState()!.pitch).toBeGreaterThanOrEqual(0.06);

        // Arrive at Point B beacon
        app.teleportToBeacon();
        expect(app.getState()).toBe('ARRIVED');

        app.dispose();
      });
    }
  }

  it('executes a full 360-degree barrel roll end-to-end with roll-safe chase camera and GTA input', () => {
    const renderer = createHeadlessRenderer();
    let heldRoll = 1;
    const mockInput: IInputManager = {
      attach: vi.fn(),
      detach: vi.fn(),
      sampleFlightInput(_invertPitch: boolean, out: FlightInput) {
        out.pitch = 0;
        out.roll = heldRoll;
        out.yaw = 0;
        out.throttleDelta = 0;
        return out;
      },
      onAction: () => () => {},
      resetKeys: vi.fn(),
    };

    const app = new GameApp({
      canvas: {} as HTMLCanvasElement,
      uiContainer: {} as HTMLElement,
      aircraftFactory: createAircraftFactory(),
      worldFactory: createWorldFactory(),
      audioEngine: createNoopAudio(),
      uiController: createNoopUI(),
      rendererHost: renderer,
      powerManager: new PowerManager('quality', null),
      inputManager: mockInput,
      entityManager: new EntityManager(),
      enableWindowDebugHook: false,
    });

    app.selectAircraft('mig29');
    app.confirmAircraft();
    app.selectBiome('european-city');
    app.launchFlight();

    let crossedInverted = false;
    let minCameraUpY = 1;
    for (let i = 0; i < 120; i++) {
      app.stepFrame(1 / 60, i * (1000 / 60));
      const fs = app.getFlightState()!;
      if (Math.abs(fs.roll) > Math.PI * 0.75) {
        crossedInverted = true;
      }
      minCameraUpY = Math.min(minCameraUpY, renderer.camera.up.y);
      expect(Number.isFinite(fs.quaternion.w)).toBe(true);
      expect(Number.isFinite(renderer.camera.up.y)).toBe(true);
    }

    heldRoll = 0;
    expect(crossedInverted).toBe(true);
    expect(minCameraUpY).toBeGreaterThan(0.8);
    expect(renderer.updateShadowAnchor).toHaveBeenCalled();

    app.dispose();
  });
});
