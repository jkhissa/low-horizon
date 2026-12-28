# Low Horizon — Software Architecture & Design (`DESIGN.md`)

**Stack:** Vite 6 + TypeScript 5 (`strict: true`, `noUncheckedIndexedAccess: true`) + Three.js (`0.172+`) + Web Audio API + Vitest + Playwright.
**Hard Targets:** 100% offline/procedural, smooth 60 FPS on AMD Radeon Vega iGPU (`powerPreference: 'low-power'`), `<= 120` draw calls/frame, DPR `<= 1.25` (Balanced) / `<= 1.0` & 30 FPS (Eco), zero background drain on hidden tab.

---

## 1. Module Map, Ownership & Dependency Direction

### Coordinate System Convention (Mandatory Across All Modules)
Three.js right-handed **Y-up**, **1 unit = 1 meter**:
- `+Y` = Up (altitude; `y = 0` is sea/lake/river datum), `-Z` = North / Forward (corridors run `z = 0 → -7400..-8400`), `+X` = East / Right.
- **`FlightState` angles:** `yaw` = rad around `+Y` (`0` = `-Z` North, `-π/2` = `+X` East; compass `deg = ((-yaw * 180 / Math.PI) % 360 + 360) % 360`), `pitch` = rad (`+` nose UP), `roll` = aviation bank rad (`+` right wing DOWN).
- **Three.js Euler mapping:** `object.rotation.set(state.pitch, state.yaw, -state.roll, 'YXZ')`.
- **Unit forward vector:** `(-Math.sin(yaw)*Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw)*Math.cos(pitch))`.

### Disjoint File Ownership

| Owner | Exclusive Paths | Responsibility |
|---|---|---|
| `engineer-core` | `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`, `src/main.ts`, `src/contracts/**`, `src/core/**`, `src/entities/**` | Repo/build/Vitest config (Vitest `include: ['src/**/*.test.ts']`, excluding `tests/e2e`), all shared interfaces (`src/contracts`), fixed-step loop, WebGL/power manager, camera, input, state machine, rewind buffer, `EntityManager`, composition root (`src/main.ts`), `window.__lowHorizon` hook, core/entity tests. |
| `engineer-aircraft` | `src/aircraft/**` | Shared arcade flight physics (`ArcadeFlightModel`), `AIRCRAFT_CONFIGS` (`mig29`, `an2`), procedural 3D meshes (`mig29.ts`, `an2.ts`), trails, afterburner, prop blur, cockpit anchors/frames, aircraft unit tests. |
| `engineer-world` | `src/world/**` | Seeded PRNG & fBm noise, heightfield & collision queries, interleaved `InstancedMesh` helpers, 3 biome builders (`europeanCity.ts`, `siberianTundra.ts`, `northernLevant.ts`), sky shader, beacons, skim FX, ambient `WorldEntity` spawners, world unit tests. |
| `engineer-ux` | `src/ui/**`, `src/audio/**` | Procedural Web Audio (`WebAudioEngine.ts`), DOM/SVG UI (`Hangar`, `LandscapeSelect`, `MigVectorHud`, `An2AnalogHud`, `PauseModal`, `CrashOverlay`, `ArrivalOverlay`, `styles.css`, `UIManager.ts`), UI/audio unit tests. |
| `tester` | `playwright.config.ts`, `tests/e2e/**` | Playwright E2E suite (6 aircraft×biome combos, screenshots, draw-call/DPR/Eco-FPS/tab-suspend checks). Read-only on `src/**`. |

### Concrete File Tree
```text
low-horizon/
├── index.html                        # <canvas id="game-canvas"> + <div id="ui-root"> (core)
├── package.json / tsconfig.json / vite.config.ts / vitest.config.ts / playwright.config.ts
├── src/
│   ├── main.ts                       # Composition root wiring factories into GameApp (core)
│   ├── contracts/                    # Sole shared seam; imports ONLY 'three' types (core)
│   │   └── {index,types,aircraft,world,entities,audio,ui,core}.ts
│   ├── core/                         # Imports ONLY contracts + entities + three (core)
│   │   ├── {PowerManager,RendererHost,CameraController,InputManager,RewindBuffer,StateMachine,GameApp}.ts
│   │   └── __tests__/{rewind,stateMachine,powerManager,gameFlow}.test.ts
│   ├── entities/                     # Imports ONLY contracts + three (core)
│   │   ├── EntityManager.ts
│   │   └── __tests__/entityManager.test.ts
│   ├── aircraft/                     # Imports ONLY contracts + three (aircraft)
│   │   ├── {index,configs,ArcadeFlightModel,mig29,an2}.ts
│   │   └── __tests__/flightModel.test.ts
│   ├── world/                        # Imports ONLY contracts + three (world)
│   │   ├── {index,prng,instancing,skyAndBeacon,skimFx,ambientEntities}.ts
│   │   ├── biomes/{europeanCity,siberianTundra,northernLevant}.ts
│   │   └── __tests__/{prng,biomes,collision}.test.ts
│   ├── audio/                        # Imports ONLY contracts (ux)
│   │   ├── {index,WebAudioEngine}.ts
│   │   └── __tests__/audioEngine.test.ts
│   └── ui/                           # Imports ONLY contracts (ux)
│       ├── {index,UIManager}.ts & styles.css
│       ├── screens/{HangarScreen,LandscapeScreen,PauseModal,CrashOverlay,ArrivalOverlay}.ts
│       ├── huds/{MigVectorHud,An2AnalogHud}.ts
│       └── __tests__/uiManager.test.ts
└── tests/e2e/{flows,performance}.spec.ts
```

### Dependency Direction (Strict DAG — Zero Cycles)
```text
          src/main.ts (composition root only)
        /     |      |       |      \
   src/core  aircraft world  ui    audio
        \     |      |       |      /
    src/entities     |       |     /
          \          |       |    /
           ---> src/contracts <---   (depends ONLY on 'three' types)
```
- Feature modules (`aircraft`, `world`, `ui`, `audio`, `entities`) **never import each other or `src/core`**.
- `src/core` consumes feature modules purely through contract interfaces injected by `src/main.ts`.
- Any contract amendment during M3 is requested on the board and applied exclusively by `engineer-core`.

---

## 2. Shared TypeScript Contracts (`src/contracts/*.ts`)

`engineer-core` commits these files verbatim in M2 before M3 branches fork.

### `src/contracts/types.ts`
```ts
export type AircraftId = 'mig29' | 'an2';
export type BiomeId = 'european-city' | 'siberian-tundra' | 'northern-levant';
export type PowerMode = 'balanced' | 'eco';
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
```

### `src/contracts/aircraft.ts`
```ts
import type * as THREE from 'three';
import type { AircraftId, Vec3 } from './types';

export interface AircraftConfig {
  readonly id: AircraftId;
  readonly name: string;
  readonly nickname: string;
  readonly eraTag: string;
  readonly moodSummary: string;
  readonly hudStyle: 'vector-soviet' | 'analog-dials';
  readonly audioProfile: 'jet' | 'prop';
  // Speeds in m/s (1:1 world scale; HUD displays speed * 3.6 km/h)
  readonly minSpeed: number;
  readonly cruiseSpeed: number;
  readonly maxSpeed: number;
  readonly afterburnerSpeed: number;
  readonly hasAfterburner: boolean;
  readonly defaultThrottle: number;
  // Aerodynamics & attitude coupling
  readonly thrustAccel: number;
  readonly dragDecel: number;
  readonly climbSpeedFactor: number;
  readonly maxPitchRad: number;
  readonly pitchRate: number;
  readonly pitchReturnRate: number;
  readonly maxRollRad: number;
  readonly rollRate: number;
  readonly rollReturnRate: number;
  readonly turnFactor: number;
  readonly maxTanBank: number;
  readonly stallNoseDropRate: number;
  // Collision & camera tuning
  readonly collisionRadius: number;
  readonly chaseOffset: Vec3;
  readonly chaseLookAhead: number;
  readonly baseFov: number;
  readonly boostFov: number;
  readonly cockpitFov: number;
}

export interface FlightInput {
  /** -1 (nose down) to +1 (nose up), after Invert Pitch applied */
  pitch: number;
  /** -1 (bank left) to +1 (bank right) */
  roll: number;
  /** -1 (decrease), 0 (hold), +1 (increase) */
  throttleDelta: number;
}

export interface FlightState {
  position: Vec3;
  velocity: Vec3;
  yaw: number;        // rad around +Y; 0 = -Z (North)
  pitch: number;      // rad; + = nose up
  roll: number;       // aviation bank rad; + = right wing down
  speed: number;      // scalar airspeed (m/s)
  throttle: number;   // [0, 1]; > 0.85 engages afterburner if supported
  afterburner: boolean;
  agl: number;        // altitude above ground/water (m), updated by core
  skimming: boolean;  // true when agl <= 25 m
}

export interface FlightModel {
  createInitialState(spawnPos: Vec3, spawnYaw: number, config: AircraftConfig): FlightState;
  /** Mutates `state` in place for zero-GC fixed-step simulation. */
  step(
    state: FlightState,
    input: Readonly<FlightInput>,
    config: AircraftConfig,
    dt: number,
    corridorHalfWidth?: number,
  ): void;
}

export interface AircraftVisual {
  readonly id: AircraftId;
  readonly root: THREE.Group;
  readonly cockpitAnchor: THREE.Object3D;
  /** Lightweight foreground framing shown ONLY in cockpit camera mode. */
  readonly cockpitFrame: THREE.Group;
  update(dt: number, state: Readonly<FlightState>, isCockpit: boolean): void;
  updateHangar(dt: number): void;
  dispose(): void;
}

export interface AircraftFactory {
  readonly configs: Readonly<Record<AircraftId, AircraftConfig>>;
  readonly list: readonly AircraftConfig[];
  readonly flightModel: FlightModel;
  createVisual(id: AircraftId): AircraftVisual;
}
```

### `src/contracts/world.ts`
```ts
import type * as THREE from 'three';
import type { BiomeId, SurfaceType, Vec3 } from './types';
import type { FlightState } from './aircraft';
import type { WorldEntity } from './entities';

export interface SpawnPoint { position: Vec3; yaw: number; }

export interface BeaconDef {
  position: Vec3;
  radius: number; // horizontal capture radius (m)
  minY: number;
  maxY: number;
  label: string;
}

export interface AtmosphereConfig {
  skyZenithHex: number;
  skyHorizonHex: number;
  sunGlowHex: number;
  fogColorHex: number;
  fogNear: number;
  fogFar: number;
  sunDirection: Vec3;
  sunColorHex: number;
  sunIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
}

export interface CollisionResult {
  hit: boolean;
  surface: SurfaceType;
  penetrationM: number;
}

export interface ZoneInfo {
  zoneIndex: 0 | 1 | 2;
  zoneName: string;
  progress: number;        // normalized corridor progress [0, 1]
  terrainColorHex: number; // representative terrain vertex tint at (x, z)
}

export interface WorldQuery {
  getTerrainHeight(x: number, z: number): number;
  /** Water/ice datum (0 where present, -Infinity in dry inland zones). */
  getWaterLevel(x: number, z: number): number;
  /** Math.max(getTerrainHeight(x, z), getWaterLevel(x, z)) */
  getSurfaceHeight(x: number, z: number): number;
  getSurfaceType(x: number, z: number): SurfaceType;
  queryCollision(pos: Readonly<Vec3>, radius: number): CollisionResult;
  getDistanceToBeacon(pos: Readonly<Vec3>): number;
  isInsideBeacon(pos: Readonly<Vec3>): boolean;
  /** Compass bearing [0, 360) deg from pos to beacon (0 = -Z North, 90 = +X East). */
  getBearingToBeaconDeg(pos: Readonly<Vec3>): number;
  getZoneInfo(x: number, z: number): ZoneInfo;
}

export interface BiomeMeta {
  readonly id: BiomeId;
  readonly title: string;
  readonly subtitle: string;
  readonly lightingMood: string;
  readonly corridorLengthM: number;
  readonly paletteHex: readonly [string, string, string, string];
  readonly terrainProfile: string;
  readonly seed: number;
}

export interface BiomeWorld {
  readonly meta: BiomeMeta;
  readonly root: THREE.Group;
  readonly spawn: SpawnPoint;
  readonly beacon: BeaconDef;
  readonly atmosphere: AtmosphereConfig;
  readonly corridorHalfWidth: number;
  readonly query: WorldQuery;
  /** Scales decorative InstancedMesh counts (1.0 Balanced, 0.6 Eco). Never alters colliders. */
  setDensityScale(scale: number): void;
  update(dt: number, flightState: Readonly<FlightState>, fog: THREE.Fog | null): void;
  createAmbientEntities(): WorldEntity[];
  dispose(): void;
}

export interface WorldFactory {
  readonly list: readonly BiomeMeta[];
  getMeta(id: BiomeId): BiomeMeta;
  createWorld(id: BiomeId): BiomeWorld;
}
```

### `src/contracts/entities.ts`
```ts
import type * as THREE from 'three';
import type { Vec3 } from './types';
import type { FlightState } from './aircraft';
import type { WorldQuery } from './world';

/** v1 uses ambient kinds; v2 registers hostile kinds with zero core-loop rewrite. */
export type EntityKind =
  | 'cloud' | 'smoke' | 'boat' | 'bird' | 'ambient'
  | 'radar_zone' | 'patrol' | 'sam_site' | 'projectile';

export type EntityFaction = 'neutral' | 'friendly' | 'hostile';

export interface EntityUpdateContext {
  readonly dt: number;
  readonly elapsedSec: number;
  readonly flightState: Readonly<FlightState>;
  readonly worldQuery: WorldQuery;
  readonly densityScale: number;
}

export interface WorldEntity {
  readonly id: string;
  readonly kind: EntityKind;
  readonly faction: EntityFaction;
  readonly object3D: THREE.Object3D;
  getPosition(out: Vec3): Vec3;
  readonly boundingRadius?: number;
  setDensityScale?(scale: number): void;
  update(ctx: EntityUpdateContext): void;
  /** v2 seam: invoked when player enters boundingRadius (unused in v1). */
  onPlayerProximity?(distanceM: number, flightState: Readonly<FlightState>): void;
  dispose(): void;
}

export interface EntityManager {
  readonly root: THREE.Group;
  add(entity: WorldEntity): void;
  remove(id: string): void;
  getByKind(kind: EntityKind): readonly WorldEntity[];
  queryRadius(center: Readonly<Vec3>, radius: number, faction?: EntityFaction): WorldEntity[];
  setDensityScale(scale: number): void;
  update(ctx: EntityUpdateContext): void;
  clear(): void;
  count(): number;
}
```

### `src/contracts/audio.ts`
```ts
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
```

### `src/contracts/ui.ts`
```ts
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
```

### `src/contracts/core.ts`
```ts
import type { FlightInput, FlightState } from './aircraft';
import type {
  AircraftId, BiomeId, CameraMode, GameEvent, GameState, PowerMode, PowerStats, UserSettings,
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
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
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
}

declare global {
  interface Window {
    __lowHorizon?: LowHorizonDebugAPI;
  }
}
```

### `src/contracts/index.ts`
```ts
export * from './types';
export * from './aircraft';
export * from './world';
export * from './entities';
export * from './audio';
export * from './ui';
export * from './core';
```

---

## 3. Arcade Flight-Model Math & Aircraft Tuning

### Fixed-Timestep Loop & Integration
- **Step:** `FIXED_DT = 1 / 60` s (`16.6667 ms`); frame delta clamped to `MAX_FRAME_DT = 0.05` s (≤3 substeps/frame; executes cleanly at 2 substeps/frame in 30 FPS Eco mode).
- **Pure & Deterministic:** `ArcadeFlightModel.step(state, input, config, dt, corridorHalfWidth)` uses zero randomness and mutates `state` in place.

### Equations (Per `FIXED_DT`)
1. **Throttle & Speed:**
   - `state.throttle = clamp(state.throttle + input.throttleDelta * 0.65 * dt, 0, 1)`
   - `state.afterburner = config.hasAfterburner && state.throttle > 0.85`
   - `targetSpeed`: if `!afterburner`, `lerp(minSpeed, maxSpeed, throttle / (hasAfterburner ? 0.85 : 1))`; else `lerp(maxSpeed, afterburnerSpeed, (throttle - 0.85) / 0.15)`.
   - `gravityDelta = -9.81 * Math.sin(state.pitch) * config.climbSpeedFactor`
   - `rate = targetSpeed > state.speed ? config.thrustAccel : config.dragDecel`
   - `state.speed = clamp(state.speed + ((targetSpeed - state.speed) * rate + gravityDelta) * dt, config.minSpeed * 0.9, config.afterburnerSpeed)`
2. **Roll (Bank) & Corridor Return Cushion:**
   - Active input (`|input.roll| > 0.01`): `state.roll += input.roll * config.rollRate * dt`; neutral: `state.roll = moveToward(state.roll, 0, config.rollReturnRate * dt)`.
   - If `corridorHalfWidth && Math.abs(state.position.x) > corridorHalfWidth - 150`, apply gentle inward bank bias toward `x = 0` so the player stays inside the terrain.
   - `state.roll = clamp(state.roll, -config.maxRollRad, config.maxRollRad)`
3. **Pitch, Soft Stall & Ceiling Cushion:**
   - Active input (`|input.pitch| > 0.01`): `state.pitch += input.pitch * config.pitchRate * dt`; neutral: `state.pitch = moveToward(state.pitch, 0, config.pitchReturnRate * dt)`.
   - Soft stall prevention (no abrupt spin): if `state.speed < config.minSpeed * 1.12 && state.pitch > 0.05`, `state.pitch -= config.stallNoseDropRate * dt`.
   - Soft altitude ceiling: above `y = 560 m`, damp positive pitch linearly to `0` by `650 m`.
   - `state.pitch = clamp(state.pitch, -config.maxPitchRad, config.maxPitchRad)`
4. **Coordinated Bank-to-Turn Coupling:**
   - `tanBank = clamp(Math.tan(state.roll), -config.maxTanBank, config.maxTanBank)`
   - `yawRate = -(9.81 * config.turnFactor * tanBank) / Math.max(state.speed, config.minSpeed)`
   - `state.yaw = wrapAngle(state.yaw + yawRate * dt)` *(positive right bank → negative `yawRate` → turns right toward `+X`)*
5. **Velocity & Position:**
   - `cosP = Math.cos(state.pitch)`
   - `velocity = (-Math.sin(yaw)*cosP*speed, Math.sin(pitch)*speed, -Math.cos(yaw)*cosP*speed)`
   - `position += velocity * dt` (with `position.y = Math.min(650, position.y)`).

### Concrete Aircraft Constants (`src/aircraft/configs.ts`)

| Parameter | MiG-29 "Fulcrum" (`mig29`) | Antonov An-2 "Kukuruznik" (`an2`) | Ratio / Feel |
|---|---|---|---|
| `minSpeed` / `cruiseSpeed` / `maxSpeed` | `48` / `80` / `102 m/s` (173 / 288 / 367 km/h) | `18` / `32` / `42 m/s` (65 / 115 / 151 km/h) | **An-2 cruise = 40.0% of MiG** (brief: 35–45%) |
| `afterburnerSpeed` / `hasAfterburner` | `122 m/s` (439 km/h) / `true` | `42 m/s` / `false` | Jet surge + FOV widen |
| `defaultThrottle` | `0.50` (~80 m/s cruise) | `0.58` (~32 m/s cruise) | Safe cruise on spawn |
| `thrustAccel` / `dragDecel` / `climbSpeedFactor` | `1.35` / `0.95` / `0.45` | `1.10` / `1.25` / `0.35` | Responsive jet vs steady biplane |
| `maxPitchRad` / `pitchRate` / `pitchReturnRate` | `0.65` (~37°) / `1.65` / `0.75` | `0.50` (~29°) / `1.30` / `1.35` | An-2 auto-levels strongly |
| `maxRollRad` / `rollRate` / `rollReturnRate` | `1.18` (~68°) / `3.10` / `0.85` | `0.82` (~47°) / `2.05` / `1.75` | Crisp jet roll; cozy biplane |
| `turnFactor` / `maxTanBank` / `stallNoseDropRate` | `1.15` / `2.0` / `0.55` | `1.45` / `1.2` / `0.35` | 35° bank radius: **MiG ~790 m** vs **An-2 ~103 m** |
| `collisionRadius` / `chaseOffset` / `chaseLookAhead` | `2.8 m` / `(0,4.2,14.5)` / `18 m` | `3.2 m` / `(0,3.8,13.0)` / `14 m` | — |
| `baseFov` / `boostFov` / `cockpitFov` | `60°` / `70°` / `66°` | `56°` / `60°` / `64°` | — |
| **8 km Corridor Duration** | **~1.7–2.2 min** | **~4.2–4.8 min** | Matches brief §5 |

---

## 4. Terrain, Biome Generation & Draw-Call Budget

### Seeded PRNG & Chunked Heightfield
- **`src/world/prng.ts`:** `mulberry32(seed)` + deterministic 2D noise (`fbm2D`). **Zero `Math.random()` in `src/world/`.**
- **Dimensions:** `z ∈ [+800, -9400]` (10.2 km), `x ∈ [-2200, +2200]`, `corridorHalfWidth = 1450 m`.
- **Terrain Mesh:** **8 frustum-culled Z-chunks** (`1275 m × 4400 m`, `96 × 32` segs = 6,144 tris/chunk, ~49k tris total, ≤4–5 chunks in camera frustum). Non-uniform X spacing `x(u) = 2200 * (0.45*u + 0.55*u^3)` gives **~21 m** resolution along the flight corridor and ~65 m on distant flanks. Shared chunk-edge coordinates ensure zero cracks. Vertex-colored `MeshLambertMaterial({ vertexColors: true, flatShading: true })` (no shadow maps, no heavy terrain fragment shader).
- **Eco-Mode Uniform Thinning (`src/world/instancing.ts`):** Every decorative `InstancedMesh` runs a deterministic Fisher-Yates shuffle on its placement array before uploading matrices. `setDensityScale(0.6)` simply sets `mesh.count = Math.floor(fullCount * 0.6)` — zero rebuild, uniform density along the whole corridor, colliders unaffected.
- **Collision:** Continuous `pos.y - radius <= getSurfaceHeight(x, z)` + lightweight arrays of `ObstacleCylinder` / `ObstacleBox` (15–30 major landmarks per biome; `< 0.01 ms`/check).

### Three Biomes

1. **European Cityscape (`european-city`, seed `104729`, Golden Hour, 7.4 km):**
   - Winding river `xr(z) = 240*sin(z*0.00085) + 110*sin(z*0.0021)`, width ~110 m, `waterLevel = 0`; flat urban terraces (`8..16 m`) flanking river; rolling hills (`45..155 m`) beyond `|x - xr| > 420 m`.
   - Point A `(0, 78, 0)` over riverside meadow/grass strip; 5 stone arched bridges (collidable piers/decks), ~900 instanced terracotta/slate town blocks (`instanceColor`), 5 tall cathedral spires/domes/clock towers (collidable), ~850 boulevard/hillside trees; Point B `(0, terrainY + 46, -7400)` Hilltop Citadel (`terrainY ≈ 52 m`) + golden beacon (`radius = 95 m`).
   - Palette: amber sun `#ffd296`, rose-gold horizon `#f4a882`, warm zenith `#4a628a`, fog `#e8b38c` (`1200–3900 m`).

2. **Russian Tundra — Lake Baikal & Siberia (`siberian-tundra`, seed `224737`, Sub-Arctic Sunrise, 8.0 km):**
   - Vast frozen Lake Baikal (`waterLevel = 0`, `surfaceType = 'ice'`, procedural `512×512` fracture-line canvas texture) across west/central basin; steep snow-capped Siberian mountains (`95..270 m`) framing shore & wide glacial pass.
   - Point A `(160, 74, 0)` over lakeside timber village + chimney smoke `WorldEntity`s; ~220 instanced ice pressure ridges, 6 rocky islands, ~1,100 snow-laden taiga pines, 3 lakeside cabin settlements; Point B `(-110, terrainY + 44, -8000)` lakeside Lighthouse & Research Outpost (`terrainY ≈ 24 m`) + amber beacon.
   - Palette: pale dawn gold `#ffe3b8`, soft rose horizon `#f0c6b4`, crisp ice-blue zenith `#5c86b5`, cold lake mist `#cddae8` (`1100–3800 m`).

3. **Northern Levant & East Mediterranean (`northern-levant`, seed `350377`, Coastal-to-Desert Gradient, 8.4 km):**
   - Continuous 3-zone progression along `t = clamp(-z / 8400, 0, 1)` exposed via `query.getZoneInfo(x, z)`:
     - **Zone 0 — Coastline (`0.00–0.28`):** Turquoise sea (`waterLevel = 0`), rocky headlands (`0..45 m`), ~280 whitewashed coastal village houses/domes.
     - **Zone 1 — Coastal Mountain Range (`0.28–0.62`):** Terraced limestone ridge (`155..230 m` flanks, flyable central pass `~115 m`, `waterLevel = -Infinity` inland), ~1,000 dark-green pines & flat-crowned cedars.
     - **Zone 2 — Inland Arid Plateau (`0.62–1.00`):** Sun-baked ochre hills (`55..105 m`), dry canyon wadis, ~320 desert scrub/sandstone outcrops.
   - Dynamic atmosphere: `world.update()` smoothly interpolates sky shader uniforms & `scene.fog.color` from Mediterranean coastal blue (`#79b8e6` / `#c8e4f5`) at `t = 0` to warm desert haze (`#d6a96c` / `#ebd09e`) at `t = 1`.
   - Point A `(0, 78, 0)` over turquoise sea approaching headland; Point B `(0, terrainY + 46, -8400)` ancient hilltop stone fortress & oasis (`terrainY ≈ 72 m`).

### Draw-Call Budget (Ceiling: `<= 120` Draw Calls / Frame)

| Category | Strategy | Max Draw Calls | Eco (60%) |
|---|---|---|---|
| Sky dome | 1 inverted sphere + lightweight gradient `ShaderMaterial` | 1 | 1 |
| Terrain chunks | 8 Z-chunks (≤5 visible in frustum) | 5 (8 total) | 5 |
| Water / Ice / Sea | 1–2 stylized meshes | 2 | 2 |
| Aircraft + FX | Grouped low-poly meshes + afterburner/prop/trails | 14 | 14 |
| Point A & B Landmarks + Beacon | Merged static parts + light-pillar + rings | 10 | 10 |
| Decorative Scenery (`InstancedMesh`) | Buildings (3), Trees (3), Bridges/Ridges/Rocks (4), Villages (2) | 12 | 12 (`count * 0.6`) |
| Ambient Entities (`EntityManager`) | Drifting clouds (`InstancedMesh`), smoke/boats/birds | 4 | 4 (`count * 0.6`) |
| Surface Skim FX | 1 pooled `InstancedMesh` (40 particles) | 1 | 1 |
| **Total per frame** | **Worst-case visible across any biome** | **49–52** | **49–52** |

---

## 5. Rendering, Power Modes & Battery Hygiene Spec

1. **Single Low-Power Renderer (`src/core/RendererHost.ts`):**
   - `new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power', alpha: false, stencil: false, depth: true })`
   - `renderer.shadowMap.enabled = false`, `renderer.toneMapping = THREE.ACESFilmicToneMapping`, no multi-pass post-processing (no bloom/DOF/SSAO).
   - Both Hangar turntable and In-Flight share this single renderer/context.
2. **Power Profiles (`src/core/PowerManager.ts`):**
   - **Balanced (Default):** `maxDpr = 1.25`, `targetFps = 60`, `minFrameIntervalMs = 0`, `densityScale = 1.0`.
   - **Eco (Battery Saver):** `maxDpr = 1.0`, `targetFps = 30`, `minFrameIntervalMs = 33.33`, `densityScale = 0.6`.
   - DPR capped via `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxDpr))` on init, mode toggle, and resize.
   - **30 FPS Gate:** `shouldRenderFrame(nowMs)` returns `false` when `minFrameIntervalMs > 0 && nowMs - lastRenderMs < minFrameIntervalMs - 2.0` (locks cleanly to every 2nd VSync on 60 Hz panels = steady 30 FPS).
3. **Zero Background Drain (`visibilitychange` & Pause):**
   - On `document.hidden === true`: immediately `cancelAnimationFrame(rafId); rafId = null; suspended = true;`, call `audio.setPaused(true)`, and if `FLYING` dispatch `{ type: 'PAUSE' }`. Zero `rafTicks` occur while hidden.
   - On `document.hidden === false`: restart loop cleanly with reset `lastFrameMs` (no `dt` jump).
   - While `PAUSED` (or `CRASHED` after 0.35 s shake finishes), render once on entry/resize and skip redundant GPU renders while idle.
4. **Zero Per-Frame Allocations:**
   - Module/class-level scratch `Vector3`, `Euler`, `Quaternion`, `Matrix4`, `Color`.
   - `RewindBuffer` pre-allocates 300 `RewindSnapshot` slots and mutates them in place; `HUDState`, `FlightInput`, and `AudioFlightParams` are single reused structs.
   - Capture `drawCalls = renderer.info.render.calls` and `triangles = renderer.info.render.triangles` immediately after `renderer.render(...)`.

---

## 6. Game Flow, Cameras, Rewind, Audio & UI Contract

### State Machine (`src/core/StateMachine.ts`)
```text
HANGAR ──CONFIRM_AIRCRAFT──▶ LANDSCAPE_SELECT ──LAUNCH_FLIGHT──▶ FLYING
  ▲                               │                               │  ▲  │
  └────────GOTO_HANGAR────────────┘         PAUSE / tab hide ─────┘  │  ├──CRASH──▶ CRASHED
  ▲                                               │                  │  │             │  │
  │                                               ▼                  │  │       REWIND│  │RESTART_LEG
  ├───────────GOTO_HANGAR───────────────────── PAUSED ───RESUME──────┘  │             ▼  ▼
  │                                               │                     │            FLYING
  └───────────GOTO_HANGAR───────────────────── ARRIVED ◀────ARRIVE──────┘
                   ▲                              │
                   └───GOTO_LANDSCAPE─────────────┴──RESTART_LEG──▶ FLYING
```

### Cameras (`src/core/CameraController.ts`)
- **`chase` (Default):** Spring-damped follow (`1 - exp(-6.5*dt)` pos, `1 - exp(-4.5*dt)` gentle bank lag at `-0.35*state.roll`), dynamic FOV (`baseFov → boostFov` on throttle/afterburner), 0.35 s damped crash shake.
- **`cockpit` (`C`):** Anchored to `aircraftVisual.cockpitAnchor`, `fov = config.cockpitFov`, toggles `aircraftVisual.cockpitFrame.visible = true` (MiG-29 canopy arch; An-2 cowling + strut edge + prop rim).
- **`orbit` (`ARRIVED`):** Smooth 360° orbit (`radius = 30 m`, height `+10 m`, `0.28 rad/s`).
- **`hangar` (`HANGAR`):** Turntable camera (`radius = 15 m`, `0.22 rad/s`) on stylized backdrop.

### Crash, 5 s Rewind & Arrival
- **Rewind Ring Buffer:** Capacity `300` (5.0 s @ 60 Hz); pushed every physics step while `FLYING && agl > 2.0`.
- **Crash:** `world.query.queryCollision(pos, config.collisionRadius).hit` → `audio.playCrashThud()`, shake, enter `CRASHED`.
- **Rewind (`Space`):** Restores oldest snapshot (~5 s prior, or spawn if flight < 5 s), enforces safe clearance `y = Math.max(y, surfaceY + 25)` & `pitch = Math.max(pitch, 0.04)`, restores `lowestCleanSkimM` & `distanceFlownM`, increments `rewindsUsed`, resumes `FLYING`.
- **Restart (`R`):** Resets aircraft to `world.spawn`, clears buffer & telemetry, resumes `FLYING`.
- **Arrival:** `world.query.isInsideBeacon(pos)` (`radius = 95 m`, `y ∈ [minY, maxY]`) → `audio.playArrivalChime()`, `orbit` camera, `ARRIVED` screen with **Fly Again**, **Change Plane**, **Change Landscape**.

### Audio (`src/audio/WebAudioEngine.ts`)
- Lazy `AudioContext` unlock on first user gesture (never throws if autoplay-blocked).
- **MiG-29:** Filtered turbine oscillator (`120–340 Hz`) + bandpass wind hiss + afterburner sub-rumble (`55–110 Hz`).
- **An-2:** Low-frequency AM-modulated radial piston chug (`22–48 Hz` pulse + warm `110 Hz` harmonic) + gentle wind.
- **Skim Layer:** High-pass wind-rush gain ramping smoothly from `agl = 25 m → 2 m`.
- **SFX & Hygiene:** Calm harmonic triad chime (Arrival), soft low-passed thud (Crash), `setMuted` ramps master gain to `0`, `setPaused(true)` calls `ctx.suspend()`.

### Controls & Required `data-testid` Hooks (`src/ui/` ↔ `tests/e2e/`)
- **Keys:** `W/S` or `↑/↓` Pitch (Invert Pitch in Pause), `A/D` or `←/→` Bank/Turn, `Shift/Q` & `Ctrl/E` Throttle, `C` Camera, `M` Mute, `P`/`Esc` Pause, `R` Restart, `Space` Rewind on Crash.
- **HUDs:** MiG-29 translucent green (`#58ff8a`) SVG vector horizon/pitch ladder, top heading tape + beacon caret, airspeed `km/h`, radar alt `m` (pulse `< 25 m`), distance `km`; An-2 bottom-corner warm cream/amber bakelite SVG round dials (Airspeed, Altitude, Compass + beacon needle) + distance `km`.
- **Shared `data-testid` contract:** `screen-hangar`, `aircraft-card-mig29`, `aircraft-card-an2`, `btn-confirm-aircraft`, `screen-landscape`, `biome-card-european-city`, `biome-card-siberian-tundra`, `biome-card-northern-levant`, `btn-launch-flight`, `hud-mig29`, `hud-an2`, `hud-power-badge`, `modal-pause`, `toggle-power-eco`, `toggle-invert-pitch`, `btn-resume`, `overlay-crash`, `btn-rewind`, `btn-restart`, `overlay-arrival`, `btn-fly-again`, `btn-change-plane`, `btn-change-landscape`.

---

## 7. Verification Matrix (Mapping Brief §8 Acceptance Criteria)

| Brief §8 Criterion | Test File / Check | Owner |
|---|---|---|
| **8.1 Build & Types** (`typecheck` & `build` 0 errors) | `npm run typecheck && npm run build` | `engineer-core` (`tester` verifies) |
| **8.2a Flight Physics** (MiG vs An-2 35–45% speed, turn radii, pitch/roll bounds, determinism) | Vitest: `src/aircraft/__tests__/flightModel.test.ts` | `engineer-aircraft` |
| **8.2b Terrain & Biomes** (deterministic seed, spawn clearance ≥40 m, Point B reachable above terrain, Levant 3-zone elevation & color progression) | Vitest: `src/world/__tests__/prng.test.ts`, `src/world/__tests__/biomes.test.ts` | `engineer-world` |
| **8.2c Collision & Rewind** (terrain/landmark crash, ~5 s rewind restoration, leg restart) | Vitest: `src/world/__tests__/collision.test.ts`, `src/core/__tests__/rewind.test.ts`, `src/core/__tests__/gameFlow.test.ts` | `engineer-world`, `engineer-core` |
| **8.2d Mission Completion** (Point B beacon triggers `ARRIVED`) | Vitest: `src/core/__tests__/gameFlow.test.ts` | `engineer-core` |
| **8.2e v2 Entity Seam** (register/update/radius query/density scale) | Vitest: `src/entities/__tests__/entityManager.test.ts` | `engineer-core` |
| **8.3a Zero Console/Page Errors** across all 6 combos | Playwright: `tests/e2e/flows.spec.ts` | `tester` |
| **8.3b Visual Inspection** (MiG/An-2 silhouettes in Hangar & Flight, 3 biomes + beacons, Chase & Cockpit views, crisp non-overlapping HUDs) | Playwright screenshots in `tests/e2e/flows.spec.ts` visually inspected | `tester` |
| **8.3c UI Flows** (Pause Eco/Invert Pitch, Crash→Rewind/Restart, Arrival→Fly Again/Change Plane/Landscape) | Playwright: `tests/e2e/flows.spec.ts` (real inputs + `__lowHorizon` teleport helpers) | `tester` |
| **8.4a Low-Power WebGL & DPR Caps** (`low-power`, `<= 1.25` Balanced / `<= 1.0` Eco) | Vitest (`powerManager.test.ts`) + Playwright (`tests/e2e/performance.spec.ts`) | `engineer-core`, `tester` |
| **8.4b Draw Calls `<= 120`** across all 3 landscapes | Playwright: `tests/e2e/performance.spec.ts` | `tester` |
| **8.4c Eco 30 FPS & Hidden Tab Suspend** | Vitest (`powerManager.test.ts`) + Playwright (`tests/e2e/performance.spec.ts`) | `engineer-core`, `tester` |

---

## 8. Key Risks, Mitigations & Integration Order

### Risks & Mitigations
1. **Headless Chromium Software WebGL (SwiftShader):** May run slower than 30 FPS on software rasterizers. *Mitigation:* Assert exact 30 FPS gating deterministically in Vitest (`PowerManager.shouldRenderFrame` with synthetic clocks) AND assert in Playwright that Eco enforces `targetFps === 30`, `dpr <= 1.0`, `measuredFps <= 34`, and non-blank rendered frames.
2. **Eco-Mode Corridor Clipping:** Setting `mesh.count *= 0.6` on Z-sorted placements hides the far 40% of the map. *Mitigation:* Mandatory deterministic Fisher-Yates shuffle in `src/world/instancing.ts` prior to matrix upload.
3. **Terrain Mesh vs. Continuous Height Mismatch:** Coarse triangles bridging steep valleys. *Mitigation:* Non-uniform X grid keeps ~21 m resolution in the central corridor; spawn clearance `>= 60 m`; landmark pads smoothly flattened.
4. **Contract Drift Across Parallel Branches:** *Mitigation:* `src/contracts/**` is frozen in M2 and owned solely by `engineer-core`; changes require a board request.
5. **Autoplay Audio Blocking:** *Mitigation:* `WebAudioEngine.unlock()` attaches lazily on first user gesture and fails silently with zero console errors if blocked.

### Integration Order
1. **M2 (`engineer-core` on `main`):** Scaffold Vite/TS/Three/Vitest, commit verbatim `src/contracts/*.ts` + stub `src/main.ts`, verify `typecheck`, `build`, `test`.
2. **M3 (4 engineers in parallel `share` workspaces branched from M2):** `engineer-core` (`core`, `entities`), `engineer-aircraft` (`aircraft`), `engineer-world` (`world`), `engineer-ux` (`ui`, `audio`) build and pass their unit tests independently.
3. **M4 (Merge & Wire):** Coordinator merges the 4 disjoint branches; `engineer-core` wires concrete factories in `src/main.ts` and verifies all 6 combos + full Vitest suite.
4. **M5 (`tester`):** Runs build, Vitest, Playwright E2E + visual screenshot review + performance/battery checks; bounces defects to owning engineer.
5. **M6 (`coordinator`):** Adds `README.md`, runs final verification, commits and pushes to public GitHub repo `low-horizon`.
