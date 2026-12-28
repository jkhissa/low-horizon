import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createAircraftFactory } from '../../aircraft';
import type {
  AircraftId,
  AudioEngine,
  BiomeId,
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

        // Toggle Eco mode and cockpit camera cleanly
        app.setPowerMode('eco');
        expect(app.getPowerStats().dpr).toBeLessThanOrEqual(1.0);
        app.setCameraMode('cockpit');
        expect(app.getSettings().cameraMode).toBe('cockpit');
        app.stepFrame(1 / 60, 4000);

        // Crash and rewind cleanly
        app.teleportToCrash();
        expect(app.getState()).toBe('CRASHED');
        app.rewindFlight();
        expect(app.getState()).toBe('FLYING');
        expect(app.getFlightState()!.agl).toBeGreaterThanOrEqual(24.9);

        // Arrive at Point B beacon
        app.teleportToBeacon();
        expect(app.getState()).toBe('ARRIVED');

        app.dispose();
      });
    }
  }
});
