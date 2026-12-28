import type {
  AircraftId, BiomeId, CameraMode, FlightSummary, GameState, PowerMode, SurfaceType, UserSettings,
} from './types';
import type { AircraftConfig } from './aircraft';
import type { BiomeMeta } from './world';

export interface HUDState {
  aircraftId: AircraftId;
  biomeId: BiomeId;
  airspeedKmh: number;
  altitudeM: number;
  headingDeg: number;
  beaconBearingDeg: number;
  beaconDistanceM: number;
  pitchRad: number;
  rollRad: number;
  throttle: number;
  afterburner: boolean;
  lowAltWarning: boolean;
  skimming: boolean;
  corridorWarning: boolean;
  cameraMode: CameraMode;
  powerMode: PowerMode;
  muted: boolean;
  fps: number;
}

export interface UICallbacks {
  onSelectAircraft(id: AircraftId): void;
  onConfirmAircraft(): void;
  onSelectBiome(id: BiomeId): void;
  onLaunchFlight(): void;
  onBackToHangar(): void;
  onResume(): void;
  /** Used for both Crash -> Restart Leg and Arrival -> Fly Again. */
  onRestartLeg(): void;
  onRewind(): void;
  onChangePowerMode(mode: PowerMode): void;
  onToggleInvertPitch(invert: boolean): void;
  onToggleMute(): void;
  onToggleCamera(): void;
  onOpenPause(): void;
  onChangeLandscape(): void;
}

export interface UIController {
  mount(
    container: HTMLElement,
    aircraftList: readonly AircraftConfig[],
    biomeList: readonly BiomeMeta[],
    initialSettings: Readonly<UserSettings>,
    callbacks: UICallbacks,
  ): void;
  setState(
    state: GameState,
    selection: { aircraftId: AircraftId; biomeId: BiomeId },
    extra?: { crashReason?: SurfaceType; summary?: FlightSummary },
  ): void;
  updateHUD(hud: Readonly<HUDState>): void;
  updateSettings(settings: Readonly<UserSettings>): void;
  dispose(): void;
}
