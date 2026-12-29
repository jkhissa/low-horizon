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
    pitchRate: 1.95,
    pitchReturnRate: 0.75,
    maxRollRad: 1.18,
    rollRate: 3.6,
    rollReturnRate: 0.85,
    yawRate: 0.85,
    uprightAssistMaxRollRad: 0.4363,
    uprightAssistMaxPitchRad: 0.349,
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
    pitchRate: 1.45,
    pitchReturnRate: 1.35,
    maxRollRad: 0.82,
    rollRate: 2.25,
    rollReturnRate: 1.75,
    yawRate: 1.05,
    uprightAssistMaxRollRad: 0.4363,
    uprightAssistMaxPitchRad: 0.349,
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
  powerMode: 'quality',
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
    powerMode: 'quality',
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

  it('mounts all DESIGN_V2 required data-testid hooks including 3-tier power and 360° HUD elements', () => {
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
      'hud-mig-inv',
      'hud-an2',
      'an2-attitude-dial',
      'an2-attitude-card',
      'hud-power-badge',
      'modal-pause',
      'toggle-power-quality',
      'toggle-power-balanced',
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

  it('drives Hangar and Landscape selection callbacks and displays GTA San Andreas controls hint', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    const hangar = container.querySelector('[data-testid="screen-hangar"]')!;
    const landscape = container.querySelector('[data-testid="screen-landscape"]')!;
    expect(hangar.classList.contains('is-active')).toBe(true);
    expect(landscape.classList.contains('is-active')).toBe(false);
    expect(hangar.textContent).toContain('W/S Throttle');
    expect(hangar.textContent).toContain('Q/E Yaw');
    expect(hangar.textContent).toContain('Mouse Drag / Wheel');
    expect(hangar.textContent).toContain('V / Double-Click');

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

  it('renders 360° MiG-29 vector HUD (-80..+80 ladder + INV badge) and 4-dial An-2 attitude HUD', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    // Flying MiG-29
    ui.setState('FLYING', { aircraftId: 'mig29', biomeId: 'european-city' });
    const migHud = container.querySelector('[data-testid="hud-mig29"]')!;
    const an2Hud = container.querySelector('[data-testid="hud-an2"]')!;
    const invBadge = container.querySelector('[data-testid="hud-mig-inv"]')!;
    expect(migHud.classList.contains('lh-hidden')).toBe(false);
    expect(an2Hud.classList.contains('lh-hidden')).toBe(true);

    // Pitch ladder spans -80..+80 degrees
    const ladderTexts = Array.from(migHud.querySelectorAll('.lh-mig-center-svg text')).map(
      (el) => el.textContent,
    );
    expect(ladderTexts).toContain('80');
    expect(ladderTexts).toContain('60');
    expect(ladderTexts).toContain('10');

    // Upright flight: INV hidden, low altitude warning active below 25 m
    ui.updateHUD(
      makeHud({
        aircraftId: 'mig29',
        airspeedKmh: 382,
        altitudeM: 14,
        rollRad: 0.4,
        pitchRad: 0.25,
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
    expect(invBadge.classList.contains('lh-hidden')).toBe(true);

    // Inverted flight (|roll| > 115 deg): INV visible and full 180 deg rotation applied
    ui.updateHUD(
      makeHud({
        aircraftId: 'mig29',
        rollRad: Math.PI,
        pitchRad: -0.7,
      }),
    );
    expect(invBadge.classList.contains('lh-hidden')).toBe(false);
    expect(invBadge.textContent).toBe('INV');
    const ladderGroup = migHud.querySelector('.lh-mig-center-svg g g');
    expect(ladderGroup?.getAttribute('transform')).toContain('rotate(-180.00)');

    // Knife-edge 90 deg roll: INV hidden again
    ui.updateHUD(makeHud({ aircraftId: 'mig29', rollRad: Math.PI / 2 }));
    expect(invBadge.classList.contains('lh-hidden')).toBe(true);

    // Switch to An-2 (4-dial analog cluster including Attitude/Horizon dial)
    ui.setState('FLYING', { aircraftId: 'an2', biomeId: 'siberian-tundra' });
    expect(migHud.classList.contains('lh-hidden')).toBe(true);
    expect(an2Hud.classList.contains('lh-hidden')).toBe(false);
    expect(an2Hud.querySelectorAll('svg').length).toBe(4);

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
        rollRad: -Math.PI,
        pitchRad: 0.35,
      }),
    );
    expect(an2Hud.textContent).toContain('118');
    expect(an2Hud.textContent).toContain('3.1 km');
    const attCard = an2Hud.querySelector('[data-testid="an2-attitude-card"]');
    expect(attCard?.getAttribute('transform')).toContain('rotate(180.0 60 60)');
    expect(attCard?.getAttribute('transform')).toContain('translate(0,');
  });

  it('wires 3-tier Power Mode controls, HUD badge cycling, GTA controls legend, Crash & Arrival flows', () => {
    const ui = createUIController();
    const callbacks = makeCallbacks();
    ui.mount(container, MOCK_AIRCRAFT, MOCK_BIOMES, INITIAL_SETTINGS, callbacks);

    const powerBadge = container.querySelector('[data-testid="hud-power-badge"]') as HTMLButtonElement;
    expect(container.dataset.powerMode).toBe('quality');
    expect(powerBadge.textContent).toBe('QUAL 60');

    // Top-right badge cycles quality -> balanced -> eco -> quality
    powerBadge.click();
    expect(callbacks.onChangePowerMode).toHaveBeenLastCalledWith('balanced');

    ui.updateSettings({ ...INITIAL_SETTINGS, powerMode: 'balanced' });
    expect(powerBadge.textContent).toBe('BAL 60');
    powerBadge.click();
    expect(callbacks.onChangePowerMode).toHaveBeenLastCalledWith('eco');

    ui.updateSettings({ ...INITIAL_SETTINGS, powerMode: 'eco' });
    expect(powerBadge.textContent).toBe('ECO 30');
    powerBadge.click();
    expect(callbacks.onChangePowerMode).toHaveBeenLastCalledWith('quality');

    // Pause modal: 3-tier segmented power buttons + GTA San Andreas controls legend
    ui.setState('PAUSED', { aircraftId: 'mig29', biomeId: 'european-city' });
    const pauseEl = container.querySelector('[data-testid="modal-pause"]')!;
    expect(pauseEl.classList.contains('is-active')).toBe(true);

    const controlsText = pauseEl.querySelector('[data-testid="pause-controls-grid"]')?.textContent ?? '';
    expect(controlsText).toContain('W / S');
    expect(controlsText).toContain('Shift / Ctrl');
    expect(controlsText).toContain('A / D');
    expect(controlsText).toContain('Q / E');
    expect(controlsText).toContain('P / Esc');
    expect(controlsText).toContain('Orbit & Zoom Camera (360° mid-flight)');
    expect(controlsText).toContain('Mouse Drag / Wheel');
    expect(controlsText).toContain('Reset Camera Behind Plane');
    expect(controlsText).toContain('V / Double-Click');

    const qualBtn = container.querySelector('[data-testid="toggle-power-quality"]') as HTMLButtonElement;
    const balBtn = container.querySelector('[data-testid="toggle-power-balanced"]') as HTMLButtonElement;
    const ecoBtn = container.querySelector('[data-testid="toggle-power-eco"]') as HTMLButtonElement;

    qualBtn.click();
    expect(callbacks.onChangePowerMode).toHaveBeenLastCalledWith('quality');
    balBtn.click();
    expect(callbacks.onChangePowerMode).toHaveBeenLastCalledWith('balanced');
    ecoBtn.click();
    expect(callbacks.onChangePowerMode).toHaveBeenLastCalledWith('eco');

    ui.updateSettings({ ...INITIAL_SETTINGS, powerMode: 'eco', invertPitch: true });
    expect(container.dataset.powerMode).toBe('eco');
    expect(ecoBtn.getAttribute('aria-pressed')).toBe('true');
    expect(qualBtn.getAttribute('aria-pressed')).toBe('false');
    expect(balBtn.getAttribute('aria-pressed')).toBe('false');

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
