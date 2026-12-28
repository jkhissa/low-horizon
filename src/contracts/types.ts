export type AircraftId = 'mig29' | 'an2';
export type BiomeId = 'european-city' | 'siberian-tundra' | 'northern-levant';
export type PowerMode = 'quality' | 'balanced' | 'eco';
export type CameraMode = 'chase' | 'cockpit';
export type SurfaceType = 'ground' | 'water' | 'ice' | 'sand' | 'snow' | 'structure';

export type GameState =
  | 'HANGAR'
  | 'LANDSCAPE_SELECT'
  | 'FLYING'
  | 'PAUSED'
  | 'CRASHED'
  | 'ARRIVED';

export type GameEvent =
  | { type: 'SELECT_AIRCRAFT'; aircraftId: AircraftId }
  | { type: 'CONFIRM_AIRCRAFT' }
  | { type: 'SELECT_BIOME'; biomeId: BiomeId }
  | { type: 'LAUNCH_FLIGHT' }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'CRASH'; reason: SurfaceType }
  | { type: 'REWIND' }
  | { type: 'RESTART_LEG' }
  | { type: 'ARRIVE' }
  | { type: 'GOTO_HANGAR' }
  | { type: 'GOTO_LANDSCAPE' };

export interface Vec3 { x: number; y: number; z: number; }

/** Plain zero-GC quaternion struct (matches THREE.Quaternion layout). */
export interface Quat { x: number; y: number; z: number; w: number; }

export interface UserSettings {
  powerMode: PowerMode;
  invertPitch: boolean;
  muted: boolean;
  cameraMode: CameraMode;
}

export interface FlightSummary {
  aircraftId: AircraftId;
  biomeId: BiomeId;
  durationSec: number;
  lowestCleanSkimM: number;
  distanceFlownM: number;
  rewindsUsed: number;
}

export interface PowerStats {
  mode: PowerMode;
  dpr: number;
  targetFps: number;
  measuredFps: number;
  drawCalls: number;
  triangles: number;
  rafTicks: number;
  suspended: boolean;
  webglPowerPreference: string;
}
