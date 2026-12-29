import type { AircraftConfig, AircraftId } from '../contracts';

export const MIG29_CONFIG: AircraftConfig = {
  id: 'mig29',
  name: 'MiG-29',
  nickname: 'Fulcrum',
  eraTag: 'Late Cold War · 1983',
  moodSummary:
    'Fast, sweeping jet energy with twin afterburners, crisp 360° aerobatic roll authority, and a 1980s Soviet green vector HUD.',
  hudStyle: 'vector-soviet',
  audioProfile: 'jet',
  // Speeds in m/s (1:1 world scale; HUD displays speed * 3.6 km/h)
  minSpeed: 48,
  cruiseSpeed: 80,
  maxSpeed: 102,
  afterburnerSpeed: 122,
  hasAfterburner: true,
  defaultThrottle: 0.50,
  // Aerodynamics & 3D aerobatic attitude coupling
  thrustAccel: 1.35,
  dragDecel: 0.95,
  climbSpeedFactor: 0.45,
  maxPitchRad: 0.65,
  pitchRate: 1.95,
  pitchReturnRate: 0.75,
  maxRollRad: 1.18,
  rollRate: 3.60, // ~1.75 s full 360 deg barrel roll
  rollReturnRate: 0.85,
  yawRate: 0.85,
  uprightAssistMaxRollRad: 0.4363, // 25 deg
  uprightAssistMaxPitchRad: 0.349, // 20 deg
  turnFactor: 1.15,
  maxTanBank: 2.0,
  stallNoseDropRate: 0.55,
  // Collision & camera tuning
  collisionRadius: 2.8,
  chaseOffset: { x: 0, y: 4.2, z: 14.5 },
  chaseLookAhead: 18,
  baseFov: 60,
  boostFov: 70,
  cockpitFov: 66,
};

export const AN2_CONFIG: AircraftConfig = {
  id: 'an2',
  name: 'Antonov An-2',
  nickname: 'Kukuruznik',
  eraTag: 'Soviet Utility · 1947',
  moodSummary:
    'Ultra-slow, forgiving radial biplane with a tight turning radius, generous rudder authority, and warm bakelite analog dials.',
  hudStyle: 'analog-dials',
  audioProfile: 'prop',
  // Speeds in m/s (An-2 cruise = 40.0% of MiG-29 cruise)
  minSpeed: 18,
  cruiseSpeed: 32,
  maxSpeed: 42,
  afterburnerSpeed: 42,
  hasAfterburner: false,
  defaultThrottle: 0.58,
  // Aerodynamics & 3D aerobatic attitude coupling
  thrustAccel: 1.10,
  dragDecel: 1.25,
  climbSpeedFactor: 0.35,
  maxPitchRad: 0.50,
  pitchRate: 1.45,
  pitchReturnRate: 1.35,
  maxRollRad: 0.82,
  rollRate: 2.25, // ~2.8 s stately barrel roll
  rollReturnRate: 1.75,
  yawRate: 1.05, // generous rudder authority
  uprightAssistMaxRollRad: 0.4363, // 25 deg
  uprightAssistMaxPitchRad: 0.349, // 20 deg
  turnFactor: 1.45,
  maxTanBank: 1.2,
  stallNoseDropRate: 0.35,
  // Collision & camera tuning
  collisionRadius: 3.2,
  chaseOffset: { x: 0, y: 3.8, z: 13.0 },
  chaseLookAhead: 14,
  baseFov: 56,
  boostFov: 60,
  cockpitFov: 64,
};

export interface AircraftResponseTuning {
  /** Exponential response time constant (s) for roll angular-rate inertia. */
  readonly rollTau: number;
  /** Exponential response time constant (s) for pitch angular-rate inertia. */
  readonly pitchTau: number;
  /** Exponential response time constant (s) for rudder yaw angular-rate inertia. */
  readonly yawTau: number;
  /** Exponential response time constant (s) for coordinated bank-to-turn yaw smoothing. */
  readonly turnTau: number;
  /** Exponential response time constant (s) for hands-off upright assist smoothing. */
  readonly assistTau: number;
}

export const MIG29_RESPONSE_TUNING: AircraftResponseTuning = {
  rollTau: 0.14,
  pitchTau: 0.18,
  yawTau: 0.22,
  turnTau: 0.18,
  assistTau: 0.08,
};

export const AN2_RESPONSE_TUNING: AircraftResponseTuning = {
  rollTau: 0.20,
  pitchTau: 0.24,
  yawTau: 0.28,
  turnTau: 0.24,
  assistTau: 0.085,
};

export const AIRCRAFT_RESPONSE_TUNING: Readonly<
  Record<AircraftId, AircraftResponseTuning>
> = {
  mig29: MIG29_RESPONSE_TUNING,
  an2: AN2_RESPONSE_TUNING,
};

export const AIRCRAFT_CONFIGS: Readonly<Record<AircraftId, AircraftConfig>> = {
  mig29: MIG29_CONFIG,
  an2: AN2_CONFIG,
};

export const AIRCRAFT_LIST: readonly AircraftConfig[] = [
  MIG29_CONFIG,
  AN2_CONFIG,
];
