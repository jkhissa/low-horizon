import type { AircraftId, SurfaceType } from './types';

export interface AudioFlightParams {
  speedNorm: number;      // [0, 1.5]
  throttle: number;       // [0, 1]
  afterburner: boolean;
  agl: number;            // meters above ground/water
  surface: SurfaceType;
  bankAbsRad: number;
}

export interface AudioEngine {
  /** Safe to call repeatedly; lazily initializes/resumes AudioContext on user gesture. */
  unlock(): void;
  setAircraftProfile(id: AircraftId): void;
  updateFlight(params: Readonly<AudioFlightParams>): void;
  playArrivalChime(): void;
  playCrashThud(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  /** Suspends AudioContext immediately on pause or hidden tab. */
  setPaused(paused: boolean): void;
  dispose(): void;
}
