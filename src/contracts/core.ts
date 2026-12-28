import type { FlightInput, FlightState } from './aircraft';
import type {
  AircraftId, BiomeId, CameraMode, GameEvent, GameState, PowerMode, PowerStats, Quat, UserSettings, Vec3,
} from './types';

export type DiscreteAction = 'toggleCamera' | 'toggleMute' | 'togglePause' | 'restart' | 'rewind';

export interface InputManager {
  attach(target?: Window): void;
  detach(): void;
  sampleFlightInput(invertPitch: boolean, out: FlightInput): FlightInput;
  onAction(listener: (action: DiscreteAction) => void): () => void;
  resetKeys(): void;
}

export interface PowerProfile {
  readonly mode: PowerMode;
  readonly maxDpr: number;
  readonly targetFps: number;
  readonly minFrameIntervalMs: number;
  readonly densityScale: number;
  /** True in quality mode, false in balanced/eco. */
  readonly shadowsEnabled: boolean;
  /** 2048 in quality mode, 0 in balanced/eco. */
  readonly shadowMapSize: number;
}

export interface PowerManager {
  getMode(): PowerMode;
  getProfile(): PowerProfile;
  setMode(mode: PowerMode): void;
  isHidden(): boolean;
  shouldRenderFrame(nowMs: number): boolean;
  recordFrame(nowMs: number, drawCalls: number, triangles: number): void;
  onVisibilityChange(cb: (hidden: boolean) => void): () => void;
  onModeChange(cb: (profile: PowerProfile) => void): () => void;
  getStats(dpr: number, rafTicks: number, suspended: boolean, powerPref: string): PowerStats;
  dispose(): void;
}

export interface RewindSnapshot {
  position: Vec3;
  velocity: Vec3;
  quaternion: Quat;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  throttle: number;
  afterburner: boolean;
  agl: number;
  elapsedSec: number;
  lowestCleanSkimM: number;
  distanceFlownM: number;
}

export interface RewindBuffer {
  readonly capacity: number;
  push(
    state: Readonly<FlightState>,
    elapsedSec: number,
    lowestCleanSkimM: number,
    distanceFlownM: number,
  ): void;
  peekOldest(): Readonly<RewindSnapshot> | null;
  /** Restores `outState` from oldest snapshot (~5 s ago), clears buffer, returns cloned snapshot. */
  rewind(outState: FlightState): RewindSnapshot | null;
  size(): number;
  clear(): void;
}

export interface StateMachine {
  readonly state: GameState;
  dispatch(event: GameEvent): GameState;
  onTransition(cb: (from: GameState, to: GameState, event: GameEvent) => void): () => void;
}

export interface LowHorizonDebugAPI {
  getState(): GameState;
  getSelection(): { aircraftId: AircraftId; biomeId: BiomeId };
  getFlightState(): Readonly<FlightState> | null;
  getPowerStats(): PowerStats;
  getSettings(): Readonly<UserSettings>;
  teleportToBeacon(): void;
  teleportToCrash(): void;
  setPowerMode(mode: PowerMode): void;
  setCameraMode(mode: CameraMode): void;
  getCameraUp?(): Vec3;
}

declare global {
  interface Window {
    __lowHorizon?: LowHorizonDebugAPI;
  }
}
