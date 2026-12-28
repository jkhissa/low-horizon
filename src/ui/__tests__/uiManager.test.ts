// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AircraftConfig,
  BiomeMeta,
  FlightSummary,
  HUDState,
  UICallbacks,
  UserSettings,
} from '../../contracts';
import { createUIController } from '../index';

const MOCK_AIRCRAFT: readonly AircraftConfig[] = [
  {
    id: 'mig29',
    name: 'MiG-29',
    nickname: 'Fulcrum',
    eraTag: '1983 Soviet Jet',
    moodSummary: 'Fast, sweeping Cold-War jet with afterburner surge.',
    hudStyle: 'vector-soviet',
    audioProfile: 'jet',
    minSpeed: 48,
    cruiseSpeed: 80,
    maxSpeed: 102,
    afterburnerSpeed: 122,
    hasAfterburner: true,
    defaultThrottle: 0.5,
    thrustAccel: 1.35,
    dragDecel: 0.95,
    climbSpeedFactor: 0.45,
    maxPitchRad: 0.65,
    pitchRate: 1.65,
    pitchReturnRate: 0.75,
    maxRollRad: 1.18,
    rollRate: 3.1,
    rollReturnRate: 0.85,
    turnFactor: 1.15,
    maxTanBank: 2.0,
    stallNoseDropRate: 0.55,
    collisionRadius: 2.8,
    chaseOffset: { x: 0, y: 4.2, z: 14.5 },
    chaseLookAhead: 18,
    baseFov: 60,
    boostFov: 70,
    cockpitFov: 66,
  },
  {
    id: 'an2',
    name: 'Antonov An-2',
    nickname: 'Kukuruznik',
    eraTag: '1947 Biplane',
    moodSummary: 'Ultra-slow, forgiving Soviet radial bush-plane.',
    hudStyle: 'analog-dials',
    audioProfile: 'prop',
    minSpeed: 18,
    cruiseSpeed: 32,
    maxSpeed: 42,
    afterburnerSpeed: 42,
    hasAfterburner: false,
    defaultThrottle: 0.58,
    thrustAccel: 1.1,
    dragDecel: 1.25,
    climbSpeedFactor: 0.35,
    maxPitchRad: 0.5,
    pitchRate: 1.3,
    pitchReturnRate: 1.35,
    maxRollRad: 0.82,
    rollRate: 2.05,
    rollReturnRate: 1.75,
    turnFactor: 1.45,
    maxTanBank: 1.2,
    stallNoseDropRate: 0.35,
    collisionRadius: 3.2,
    chaseOffset: { x: 0, y: 3.8, z: 13.0 },
    chaseLookAhead: 14,
    baseFov: 56,
    boostFov: 60,
    cockpitFov: 64,
  },
];

const MOCK_BIOMES: readonly BiomeMeta[] = [
  {
    id: 'european-city',
    title: 'European Cityscape',
    subtitle: 'Winding river, terracotta roofs, cathedral spires & hilltop citadel.',
    lightingMood: 'Golden Hour',
    corridorLengthM: 7400,
    paletteHex: ['#4a628a', '#f4a882', '#c57b57', '#5a4a42'],
    terrainProfile: 'River Valley & Terraces',
    seed: 104729,
  },
  {
    id: 'siberian-tundra',
    title: 'Russian Tundra — Lake Baikal',
    subtitle: 'Frozen lake fractures, snow-laden taiga pines & Siberian peaks.',
    lightingMood: 'Sub-Arctic Sunrise',
    corridorLengthM: 8000,
    paletteHex: ['#5c86b5', '#f0c6b4', '#b8d0e3', '#395266'],
    terrainProfile: 'Frozen Lake & Alpine Pass',
    seed: 224737,
  },
  {
    id: 'northern-levant',
    title: 'Northern Levant & East Med',
    subtitle: 'Turquoise coast to cedar mountains and sun-baked inland plateau.',
    lightingMood: 'Coastal → Desert Gradient',
    corridorLengthM: 8400,
    paletteHex: ['#4d9bd6', '#ebd09e', '#3c6e47', '#c79253'],
    terrainProfile: 'Coast · Ridge · Arid Plateau',
    seed: 350377,
  },
];

const INITIAL_SETTINGS: UserSettings = {
  powerMode: 'balanced',
  invertPitch: false,
  muted: false,
  cameraMode: 'chase',
};

function makeCallbacks(): UICallbacks {
  return {
    onSelectAircraft: vi.fn(),
    onConfirmAircraft: vi.fn(),
    onSelectBiome: vi.fn(),
    onLaunchFlight: vi.fn(),
    onBackToHangar: vi.fn(),
    onResume: vi.fn(),
    onRestartLeg: vi.fn(),
    onRewind: vi.fn(),
    onChangePowerMode: vi.fn(),
    onToggleInvertPitch: vi.fn(),
    onToggleMute: vi.fn(),
    onToggleCamera: vi.fn(),
    onOpenPause: vi.fn(),
    onChangeLandscape: vi.fn(),
  };
}

function makeHud(overrides: Partial<HUDState> = {}): HUDState {
  return {
    aircraftId: 'mig29',
    biomeId: 'european-city',
    airspeedKmh: 288,
    altitudeM: 72,
    headingDeg: 15,
    beaconBearingDeg: 355,
    beaconDistanceM: 5800,
    pitchRad: 0.08,
    rollRad: -0.25,
    throttle: 0.6,
    afterburner: false,
    lowAltWarning: false,
    skimming: false,
    corridorWarning: false,
    cameraMode: 'chase',
    powerMode: 'balanced',
    muted: false,
    fps: 60,
    ...overrides,
  };
}

describe('UIManager', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    document.body.innerHTML = '<div id="ui-root"></div>';
    container = document.getElementById('ui-root') as HTMLDivElement;
  });

  it('mounts all DESIGN §6 required data-testid hooks', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    const requiredTestIds = [
      'screen-hangar',
      'aircraft-card-mig29',
      'aircraft-card-an2',
      'btn-confirm-aircraft',
      'screen-landscape',
      'biome-card-european-city',
      'biome-card-siberian-tundra',
      'biome-card-northern-levant',
      'btn-launch-flight',
      'hud-mig29',
      'hud-an2',
      'hud-power-badge',
      'modal-pause',
      'toggle-power-eco',
      'toggle-invert-pitch',
      'btn-resume',
      'overlay-crash',
      'btn-rewind',
      'btn-restart',
      'overlay-arrival',
      'btn-fly-again',
      'btn-change-plane',
      'btn-change-landscape',
    ];

    for (const id of requiredTestIds) {
      expect(container.querySelector(`[data-testid="${id}"]`), `missing data-testid="${id}"`).not.toBeNull();
    }

    ui.dispose();
    expect(container.children.length).toBe(0);
  });

  it('drives Hangar and Landscape selection callbacks and active screen classes', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    const hangar = container.querySelector('[data-testid="screen-hangar"]')!;
    const landscape = container.querySelector('[data-testid="screen-landscape"]')!;
    expect(hangar.classList.contains('is-active')).toBe(true);
    expect(landscape.classList.contains('is-active')).toBe(false);

    (container.querySelector('[data-testid="aircraft-card-an2"]') as HTMLButtonElement).click();
    expect(callbacks.onSelectAircraft).toHaveBeenCalledWith('an2');

    (container.querySelector('[data-testid="btn-confirm-aircraft"]') as HTMLButtonElement).click();
    expect(callbacks.onConfirmAircraft).toHaveBeenCalledTimes(1);

    ui.setState('LANDSCAPE_SELECT', { aircraftId: 'an2', biomeId: 'european-city' });
    expect(hangar.classList.contains('is-active')).toBe(false);
    expect(landscape.classList.contains('is-active')).toBe(true);

    (container.querySelector('[data-testid="biome-card-northern-levant"]') as HTMLButtonElement).click();
    expect(callbacks.onSelectBiome).toHaveBeenCalledWith('northern-levant');

    (container.querySelector('[data-testid="btn-launch-flight"]') as HTMLButtonElement).click();
    expect(callbacks.onLaunchFlight).toHaveBeenCalledTimes(1);
  });

  it('switches between MiG-29 vector HUD and An-2 analog dials and updates live readouts', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    // Flying MiG-29
    ui.setState('FLYING', { aircraftId: 'mig29', biomeId: 'european-city' });
    const migHud = container.querySelector('[data-testid="hud-mig29"]')!;
    const an2Hud = container.querySelector('[data-testid="hud-an2"]')!;
    expect(migHud.classList.contains('lh-hidden')).toBe(false);
    expect(an2Hud.classList.contains('lh-hidden')).toBe(true);

    // Low altitude warning triggers pulse class (< 25 m)
    ui.updateHUD(
      makeHud({
        aircraftId: 'mig29',
        airspeedKmh: 382,
        altitudeM: 14,
        lowAltWarning: true,
        afterburner: true,
        throttle: 0.94,
        beaconDistanceM: 4200,
      }),
    );
    expect(migHud.textContent).toContain('382');
    expect(migHud.textContent).toContain('14');
    expect(migHud.textContent).toContain('4.2 km');
    expect(migHud.textContent).toContain('FORSAZH');
    expect(migHud.querySelector('.is-low-alt')).not.toBeNull();

    // Switch to An-2
    ui.setState('FLYING', { aircraftId: 'an2', biomeId: 'siberian-tundra' });
    expect(migHud.classList.contains('lh-hidden')).toBe(true);
    expect(an2Hud.classList.contains('lh-hidden')).toBe(false);

    ui.updateHUD(
      makeHud({
        aircraftId: 'an2',
        biomeId: 'siberian-tundra',
        airspeedKmh: 118,
        altitudeM: 20,
        skimming: true,
        beaconDistanceM: 3100,
        headingDeg: 90,
        beaconBearingDeg: 45,
      }),
    );
    expect(an2Hud.textContent).toContain('118');
    expect(an2Hud.textContent).toContain('3.1 km');
    expect(an2Hud.querySelectorAll('svg').length).toBe(3);
  });

  it('wires Pause settings toggles, Crash recovery buttons, and Arrival summary actions', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    // Pause modal
    ui.setState('PAUSED', { aircraftId: 'mig29', biomeId: 'european-city' });
    expect(container.querySelector('[data-testid="modal-pause"]')?.classList.contains('is-active')).toBe(true);

    (container.querySelector('[data-testid="toggle-power-eco"]') as HTMLButtonElement).click();
    expect(callbacks.onChangePowerMode).toHaveBeenCalledWith('eco');

    ui.updateSettings({ ...INITIAL_SETTINGS, powerMode: 'eco', invertPitch: true });
    expect(container.dataset.powerMode).toBe('eco');
    expect(container.querySelector('[data-testid="hud-power-badge"]')?.textContent).toContain('ECO');

    (container.querySelector('[data-testid="toggle-invert-pitch"]') as HTMLButtonElement).click();
    expect(callbacks.onToggleInvertPitch).toHaveBeenCalledWith(false);

    (container.querySelector('[data-testid="btn-resume"]') as HTMLButtonElement).click();
    expect(callbacks.onResume).toHaveBeenCalledTimes(1);

    // Crash overlay
    ui.setState('CRASHED', { aircraftId: 'mig29', biomeId: 'european-city' }, { crashReason: 'water' });
    const crashEl = container.querySelector('[data-testid="overlay-crash"]')!;
    expect(crashEl.classList.contains('is-active')).toBe(true);
    expect(crashEl.textContent).toContain('water surface');

    (container.querySelector('[data-testid="btn-rewind"]') as HTMLButtonElement).click();
    expect(callbacks.onRewind).toHaveBeenCalledTimes(1);

    (container.querySelector('[data-testid="btn-restart"]') as HTMLButtonElement).click();
    expect(callbacks.onRestartLeg).toHaveBeenCalledTimes(1);

    // Arrival overlay
    const summary: FlightSummary = {
      aircraftId: 'an2',
      biomeId: 'northern-levant',
      durationSec: 254,
      lowestCleanSkimM: 9.4,
      distanceFlownM: 8420,
      rewindsUsed: 0,
    };
    ui.setState('ARRIVED', { aircraftId: 'an2', biomeId: 'northern-levant' }, { summary });
    const arrivalEl = container.querySelector('[data-testid="overlay-arrival"]')!;
    expect(arrivalEl.classList.contains('is-active')).toBe(true);
    expect(arrivalEl.textContent).toContain('Antonov An-2');
    expect(arrivalEl.textContent).toContain('Northern Levant');
    expect(arrivalEl.textContent).toContain('4:14');
    expect(arrivalEl.textContent).toContain('9 m AGL');

    (container.querySelector('[data-testid="btn-fly-again"]') as HTMLButtonElement).click();
    expect(callbacks.onRestartLeg).toHaveBeenCalledTimes(2);

    (container.querySelector('[data-testid="btn-change-plane"]') as HTMLButtonElement).click();
    expect(callbacks.onBackToHangar).toHaveBeenCalledTimes(1);

    (container.querySelector('[data-testid="btn-change-landscape"]') as HTMLButtonElement).click();
    expect(callbacks.onChangeLandscape).toHaveBeenCalledTimes(1);
  });
});
