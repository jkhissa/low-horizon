# Low Horizon v1.1 — Polish & Realism Upgrade Architecture (`DESIGN_V2.md`)

**Baseline:** Repo `/home/dzhamik/.gemini/antigravity/scratch/low-horizon` (`main` @ `462190f`), Vite 6 + TS 5 (`strict`) + Three.js + Web Audio + Vitest + Playwright.
**Core Goals:**
1. **RTX 3080 Quality Mode (Default):** Realistic painterly terrain & architecture, procedural canvas detail textures, smooth normals, dynamic follow-sun soft shadows (`PCFSoftShadowMap`), warm horizon haze, higher-poly PBR aircraft (`MeshStandardMaterial`). Balanced & Eco modes remain lean.
2. **Human-Planned Settlements & Dense Forests:** Street-grid European city blocks & river quays; clustered elevated Levant harbor/terrace towns (zero beach scatter) + cedar/pine ridge forests + wadi oases; sheltered Baikal cove timber villages + continuous Siberian taiga (`4,800–6,800` trees/biome in Quality).
3. **Relaxing MiG-29 Jet Audio:** Warm deep broadband pink/brown-noise roar (`120–650 Hz`), sub-thrust rumble (`45–110 Hz`), gentle wind, ultra-subtle sine turbine hum (never shrill/piercing).
4. **GTA San Andreas Controls & Full 360° Aerobatics:** `W/S` throttle, `Shift/Ctrl` + `↑/↓` pitch, `A/D` + `←/→` 360° roll, `Q/E` rudder yaw; quaternion 3D orientation; $C^\infty$ roll-safe chase camera; 360°-ready HUDs.

---

## 1. Disjoint File Ownership & Integration Order

Strict DAG from v1 is preserved: feature modules import **only** `src/contracts` + `three` (never each other or `src/core`).

| Owner | Exclusive Paths | v1.1 Scope |
|---|---|---|
| `engineer-core-2` | `src/contracts/**`, `src/core/**`, `src/entities/**`, `src/main.ts` | Commit v1.1 contract diffs first (Gate M1); 3-tier `PowerManager` (`quality` default / `balanced` / `eco`); `RendererHost` high-perf WebGL, `PCFSoftShadowMap` + texel-snapped follow-sun frustum; GTA `InputManager`; roll-safe quaternion `CameraController`; `RewindBuffer` & `GameApp` quaternion transform + shadow-anchor sync; updated core unit tests. |
| `engineer-aircraft-2` | `src/aircraft/**` | Quaternion `ArcadeFlightModel` (unclamped 360° rolls/loops, `Q/E` yaw, hands-off upright assist `< 25°`, lift-coupled turns); updated `AIRCRAFT_CONFIGS`; smoother higher-poly `MeshStandardMaterial` MiG-29 & An-2 with procedural panel textures, shadow casting, and animated control surfaces; updated flight-model tests. |
| `engineer-world-2` | `src/world/**` | New `proceduralTextures.ts` (terrain grain, facades, roofs, water ripples, Baikal ice); smooth high-res chunked terrain (`144×48`/chunk) with shadow receive; forest-patch noise helper; human-planned European city grid/quays, Levant headland/terrace towns + dense cedar/pine forest + wadi oasis villages, Baikal cove villages + dense taiga; upgraded atmospheric sky shader; updated world tests. |
| `engineer-ux-2` | `src/audio/**`, `src/ui/**` | Redesigned warm broadband MiG-29 pink/brown-noise DSP + soft pink-noise skim layer in `WebAudioEngine.ts`; 3-mode Power selector (`Quality`/`Balanced`/`Eco`) + GTA controls legend in `PauseModal.ts` & `UIManager.ts`; 360° roll-capable `MigVectorHud` (`-80°..+80°` ladder + `INV` badge) & `An2AnalogHud` (4th attitude-horizon dial); updated audio/UI tests. |
| `tester-2` | `tests/e2e/**` (read-only on `src/**`) | E2E verification of GTA controls, full 360° barrel roll, 3 power modes + draw-call budgets, visual screenshot audit of all 3 upgraded biomes & aircraft. |

**Execution Waves:** (1) `engineer-core-2` lands `src/contracts/*.ts` diffs on `main` and passes `typecheck`; (2) all 4 engineers branch/work in parallel on disjoint paths and pass their Vitest suites; (3) merge & wire; (4) `tester-2` runs full E2E + visual sign-off.

---

## 2. Exact Contract Diffs (`src/contracts/*.ts`)

### `src/contracts/types.ts`
```ts
// CHANGED: add 'quality' as default tier
export type PowerMode = 'quality' | 'balanced' | 'eco';

// ADDED: plain zero-GC quaternion struct (matches THREE.Quaternion layout)
export interface Quat { x: number; y: number; z: number; w: number; }
```

### `src/contracts/aircraft.ts`
```ts
import type * as THREE from 'three';
import type { AircraftId, Quat, Vec3 } from './types';

export interface AircraftConfig {
  // ...unchanged metadata, speeds, collision & camera fields...
  readonly yawRate: number;                 // ADDED: rudder yaw rate (rad/s) for Q/E
  readonly uprightAssistMaxRollRad: number; // ADDED: auto-level only when |roll| < 25 deg (0.4363 rad)
  readonly uprightAssistMaxPitchRad: number;// ADDED: gentle level assist only when |pitch| < 20 deg (0.349 rad)
  // NOTE: keep maxPitchRad / maxRollRad optional or deprecated reference only — NOT hard clamps!
}

export interface FlightInput {
  /** -1 (nose down) to +1 (nose up), after Invert Pitch applied (Shift/Ctrl, ArrowUp/ArrowDown) */
  pitch: number;
  /** -1 (roll left) to +1 (roll right) (A/D, ArrowLeft/ArrowRight) */
  roll: number;
  /** ADDED: -1 (rudder left, Q) to +1 (rudder right, E) */
  yaw: number;
  /** -1 (decelerate, S), 0 (hold), +1 (accelerate, W) */
  throttleDelta: number;
}

export interface FlightState {
  position: Vec3;
  velocity: Vec3;
  /** ADDED: authoritative 3D orientation (local -Z forward, +Y up, +X right) */
  quaternion: Quat;
  /** Derived each step from quaternion for HUD, audio, and telemetry: */
  yaw: number;        // world heading rad in (-PI, PI]; 0 = -Z North, -PI/2 = +X East
  pitch: number;      // world flight-path pitch rad in [-PI/2, +PI/2]; + = nose up
  roll: number;       // full 360 deg bank rad in (-PI, PI]; + = right wing down, +-PI = inverted
  speed: number;
  throttle: number;
  afterburner: boolean;
  agl: number;
  skimming: boolean;
}
```

### `src/contracts/core.ts`
```ts
export interface PowerProfile {
  readonly mode: PowerMode;
  readonly maxDpr: number;
  readonly targetFps: number;
  readonly minFrameIntervalMs: number;
  readonly densityScale: number;
  readonly shadowsEnabled: boolean; // ADDED: true in quality, false in balanced/eco
  readonly shadowMapSize: number;   // ADDED: 2048 in quality, 0 in balanced/eco
}

export interface RewindSnapshot {
  position: Vec3;
  velocity: Vec3;
  quaternion: Quat; // ADDED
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
```
*(No breaking changes to `world.ts`, `entities.ts`, `audio.ts`, or `ui.ts`. Optional `HUDState.inverted?: boolean` is derived cleanly from `Math.abs(hud.rollRad) > Math.PI * 0.65` in UI, requiring zero extra HUD fields.)*

---

## 3. GTA San Andreas Controls, Quaternion Flight & Chase Camera Math

### 3.1 Input Mapping (`src/core/InputManager.ts`)
| Action | Keys | `FlightInput` Field | Polarity |
|---|---|---|---|
| Throttle Up / Down | `KeyW` / `KeyS` | `throttleDelta` | `W = +1`, `S = -1` |
| Pitch Up / Down | `ShiftLeft`/`ShiftRight`/`ArrowUp` & `ControlLeft`/`ControlRight`/`ArrowDown` | `pitch` | Default (`invertPitch=false`): Shift/↑ = `+1` (nose up), Ctrl/↓ = `-1` (nose down). Flipped when `invertPitch=true`. |
| Roll Left / Right (360°) | `KeyA`/`ArrowLeft` & `KeyD`/`ArrowRight` | `roll` | `A/← = -1` (CCW), `D/→ = +1` (CW) |
| Yaw / Rudder Left / Right | `KeyQ` / `KeyE` | `yaw` | `Q = -1` (nose left), `E = +1` (nose right) |
| Discrete Actions | `C` Camera · `M` Mute · `P`/`Esc` Pause · `R` Restart · `Space` Rewind | — | Unchanged |

Prevent default on `ArrowUp/Down/Left/Right` and `Space` (non-button). Keep `Shift`/`Ctrl` non-sticky on blur (`resetKeys()`).

### 3.2 Quaternion Flight Model (`src/aircraft/ArcadeFlightModel.ts`)
Scratch module-level `THREE.Quaternion` and `THREE.Vector3` instances guarantee **zero per-step GC**.
Local body axes: `forward = (0, 0, -1)`, `up = (0, 1, 0)`, `right = (1, 0, 0)`.

1. **Initialization:** `q.setFromAxisAngle(WORLD_UP, wrapAngle(spawnYaw))`; store in `state.quaternion`.
2. **Pilot Local Rotations (Post-multiplied — Singularity-Free 360° Aerobatics):**
   - `dqRoll.setFromAxisAngle(LOCAL_Z, -rollIn * config.rollRate * dt)` (`+rollIn` = right wing down)
   - `dqPitch.setFromAxisAngle(LOCAL_X, +pitchIn * config.pitchRate * dt)` (`+pitchIn` = nose up)
   - `dqYaw.setFromAxisAngle(LOCAL_Y, -yawIn * config.yawRate * dt)` (`+yawIn` = nose right)
   - `q.multiply(dqYaw).multiply(dqPitch).multiply(dqRoll).normalize()`
3. **Coordinated Bank-to-Turn Coupling (Pre-multiplied World `+Y`):**
   - Extract current `forward = (0,0,-1).applyQuaternion(q)` and `up = (0,1,0).applyQuaternion(q)`.
   - Compute `horizRight = normalize(forward × WORLD_UP)` (skip if `|forward.y| > 0.99`), `horizUp = horizRight × forward`, and bank angle `roll = atan2(up · horizRight, up · horizUp)`.
   - Smooth upright weight `uprightW = smoothstep(-0.2, 0.25, Math.cos(roll))` (`1.0` for `|roll| <= 75°`, tapers to `0` at inverted so inverted flight & axial barrel rolls have zero unwanted yaw drift!).
   - `tanBank = clamp(Math.sin(roll) / Math.max(0.35, Math.cos(roll)), -config.maxTanBank, config.maxTanBank) * uprightW`
   - `yawRate = -(9.81 * config.turnFactor * tanBank) / Math.max(state.speed, config.minSpeed)`
   - `q.premultiply(dqTurn.setFromAxisAngle(WORLD_UP, yawRate * dt))`
4. **Gentle Hands-Off Upright Assist (Strictly Near-Level Only):**
   - **Roll assist:** ONLY if `|rollIn| < 0.01 && |roll| < config.uprightAssistMaxRollRad` (`0.4363 rad = 25°`) `&& |forward.y| < 0.85`: apply local `+Z` nudge `moveToward(roll, 0, config.rollReturnRate * dt) - roll` (via `dqAssist.setFromAxisAngle(LOCAL_Z, -deltaRoll)`). When `|roll| >= 25°`, **zero auto-leveling** — player holds steep banks, knife-edge, and inverted flight freely!
   - **Pitch assist:** ONLY if `|pitchIn| < 0.01 && |roll| < 0.4363 && |pitch| < config.uprightAssistMaxPitchRad` (`0.349 rad = 20°`): gently return nose toward `0` at `config.pitchReturnRate * 0.45 * dt`.
5. **Throttle, Speed, Soft Stall, Ceiling & Corridor Cushion:**
   - Speed update uses `gravityDelta = -9.81 * forward.y * config.climbSpeedFactor`.
   - Soft stall (`speed < minSpeed * 1.12 && forward.y > 0.08`) and soft ceiling (`position.y > 560 && forward.y > 0`): gently rotate nose downward around world `horizRight` (`premultiply`).
   - Corridor cushion (`|position.x| > corridorHalfWidth - 150`): gently pre-multiply yaw around `WORLD_UP` steering `forward` back toward `x = 0` (safe even when inverted).
6. **Sync Derived Fields & Position:**
   - Recompute unit `forward`, `up` from normalized `q`.
   - `state.velocity = forward * state.speed`; `state.position += state.velocity * dt` (clamp `y <= 650`).
   - `state.pitch = Math.asin(clamp(forward.y, -1, 1))`.
   - If `hypot(forward.x, forward.z) > 1e-4`: `state.yaw = Math.atan2(-forward.x, -forward.z)`.
   - If `|forward.y| < 0.995`: `state.roll = Math.atan2(up · horizRight, up · horizUp)` in `(-π, π]`.
   - `GameApp.syncAircraftTransform` sets `visual.root.quaternion.set(q.x, q.y, q.z, q.w)`.
   - `GameApp.rewindFlight` resets `quaternion` to upright safe climb (`pitch = max(0.06, state.pitch), roll = 0`).

**Tuning Additions (`src/aircraft/configs.ts`):**
- **MiG-29:** `rollRate = 3.60` (~1.75 s full 360° barrel roll), `pitchRate = 1.95`, `yawRate = 0.85`, `uprightAssistMaxRollRad = 0.4363`, `uprightAssistMaxPitchRad = 0.349`.
- **An-2:** `rollRate = 2.25` (~2.8 s stately barrel roll), `pitchRate = 1.45`, `yawRate = 1.05` (generous rudder authority), `uprightAssistMaxRollRad = 0.4363`, `uprightAssistMaxPitchRad = 0.349`.

### 3.3 Roll-Safe Chase Camera (`src/core/CameraController.ts`)
Replaces `camera.rotateZ(-0.35 * state.roll)` (which snaps 126° when `roll` wraps `±π`) with a **$C^\infty$ singularity-free up-vector blender**:
- Maintain persistent smoothed `currentUp` (unit `Vector3`, init `WORLD_UP`).
- From `aircraftQuat`, compute `fwd = (0,0,-1).applyQuaternion(q)` and `acUp = (0,1,0).applyQuaternion(q)`.
- Compute `horizUp`: project `WORLD_UP` perpendicular to `fwd` (`WORLD_UP - fwd * fwd.y`), falling back to `currentUp` when `|fwd.y| > 0.96`.
- **Anti-flip blended up vector:**
  - `rollUp = normalize(horizUp * 0.72 + acUp * 0.28)` — Notice `dot(rollUp, horizUp) >= 0.44 > 0` for **every** roll angle `0°..360°`! Tilts smoothly `±21°` during banks and glides calmly through `0°` when inverted so the aircraft barrel-rolls crisply in front of a serene, flip-free horizon!
  - For vertical loops (`|fwd.y| > 0.82`), blend `desiredUp = normalize(lerp(rollUp, acUp, smoothstep(0.82, 0.96, |fwd.y|)))`.
  - Smooth: `currentUp.lerp(desiredUp, 1 - Math.exp(-6.0 * dt)).normalize()`.
- **Chase Position & LookAt:**
  - `desiredPos = pos - fwd * chaseOffset.z + currentUp * chaseOffset.y` (clamped `y >= surfaceHeight + 2.5`).
  - `desiredLookAt = pos + fwd * chaseLookAhead + currentUp * 1.0`.
  - Lerp `currentPos` (`6.5/s`) and `currentLookAt` (`9.0/s`), then set `camera.position.copy(currentPos); camera.up.copy(currentUp); camera.lookAt(currentLookAt);`.
- **Cockpit Camera (`C`):** Directly inherits full 360° `cockpitAnchor.getWorldQuaternion()` so inside-cockpit barrel rolls & loops spin the world naturally.

---

## 4. RTX 3080 Quality Mode, Procedural Textures, Settlements & Dense Forests

### 4.1 Power Modes & Shadow Architecture (`PowerManager.ts`, `RendererHost.ts`)
| Profile | `maxDpr` | `targetFps` | `densityScale` | `shadowsEnabled` | `shadowMapSize` | Draw-Call Ceiling |
|---|---|---|---|---|---|---|
| **`quality` (Default)** | `1.5` | `60` | `1.0` | `true` (`PCFSoftShadowMap`) | `2048` | **`<= 220`** (incl. shadow pass) |
| **`balanced`** | `1.25` | `60` | `0.55` | `false` | `0` | **`<= 120`** |
| **`eco`** | `1.0` | `30` (`33.33 ms`) | `0.30` | `false` | `0` | **`<= 120`** |

- **WebGL Context:** `powerPreference: initialMode === 'eco' ? 'low-power' : 'high-performance'` (default `'quality'` requests `'high-performance'` for RTX 3080).
- **Follow-Sun Shadow Frustum (`RendererHost.updateShadowAnchor(pos, fwd, sunDir)`):** Called per flight frame only when `shadowsEnabled`. Centers `sunLight.target` at `pos + fwd * 130` (snapped to texel grid `560 / 2048 = 0.273 m` to eliminate shimmer), sets `sunLight.position = target + sunDir * 440`, ortho box `[-280, 280, 280, -280]`, `near = 40`, `far = 1150`, `bias = -0.0005`, `normalBias = 0.08`. Aircraft, buildings, landmarks, and primary trees set `castShadow = true`; terrain & water set `receiveShadow = true`. Disabling shadows in Balanced/Eco costs zero scene rebuild.

### 4.2 Procedural Canvas Textures (`src/world/proceduralTextures.ts`, 100% Offline)
Deterministic `SeededRNG` canvas generators returning `THREE.CanvasTexture | null` (graceful `null` in Node Vitest, `SRGBColorSpace`, `RepeatWrapping`, `anisotropy = 4`):
1. **Terrain Detail (`512×512`):** Subtle biome-matched grain (meadow soil/grass for EU, limestone/sand ripples for Levant, wind-swept snow grain for Baikal) + matching bump/roughness variation, multiplied with smooth vertex colors (`MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.02, flatShading: false })`).
2. **Building Facades (`512×512` × 3 styles):**
   - `european`: Warm plaster/limestone courses, mullioned windows with subtle warm interior glow & dark shutters, cornice stringcourses, ground-floor shop arches.
   - `levant`: Sun-warmed cream stucco & dressed limestone blocks, recessed arched windows, wooden balconies, terracotta accents.
   - `timber`: Horizontal Siberian log courses, chinking, carved window frames with warm amber lantern glow.
3. **Roof Tiles (`256×256` × 3 styles):** Scalloped terracotta clay tiles, overlapping blue-grey slate shingles, snow-blanketed timber roof.
4. **Living Water & Baikal Ice (`512×512`):** Repeating soft wave-ripple normal/albedo map for EU river & Levant turquoise sea (UV-scrolled subtly in `world.update()`); multi-layered cobalt-turquoise Baikal fracture ice with frost drifts (`MeshStandardMaterial({ roughness: 0.26, metalness: 0.08 })`).
5. **Aircraft Panel Texture (`src/aircraft/meshUtils.ts`, `512×512`):** Subtle fuselage panel seams, rivets, and weathered paint variation applied to higher-poly smooth-shaded `MeshStandardMaterial` MiG-29 & An-2 airframes (16–24 radial segments on curved cones/cowlings/intakes, animated aileron/elevator deflection).

### 4.3 Smooth High-Res Terrain & Dense Forest Engine (`src/world/terrain.ts`)
- Upgrade terrain mesh from `96×32` flat-shaded to **`144×48` smooth-shaded** per chunk (`8` frustum-culled Z-chunks, `13,824` tris/chunk, `≤5` chunks visible = `~69k` tris) with UVs tiled every `120 m` for crisp procedural detail textures.
- **Forest-Patch Noise Mask:** Shared `sampleForestDensity(x, z, seed)` using `smoothstep(0.35, 0.62, fbm2D01(x * 0.0014, z * 0.0014, seed, 3))` so trees form **lush, continuous clustered woodland with natural clearings** instead of uniform sparse dots.
- **Dense Instanced Forests (2–3 draw calls/biome, Fisher-Yates shuffled for uniform Balanced/Eco thinning):**
  - **European Cityscape:** **~4,800 trees** (broadleaf oaks, golden maples, riverside poplars) blanketing hills & lining river boulevards/parks.
  - **Northern Levant:** **~6,000 ridge trees** (layered Lebanon cedars + Mediterranean stone pines across `t ∈ [0.24, 0.63]`) + **~650 olive/cypress trees** terraced around coastal towns.
  - **Russian Tundra (Lake Baikal):** **~6,800 taiga trees** (tall Siberian spruces, snow-laden pines, frost larches across `y ∈ [2.5, 148 m]`) with smooth alpine treeline fade.

### 4.4 Human-Planned Settlements (All 3 Biomes)
1. **European Cityscape (`europeanCity.ts`):**
   - Continuous stone **river embankments / quays** flanking both banks (`distRiver ∈ [54, 78]`) lined with evenly spaced boulevard trees (`28 m` rhythm).
   - **Organized street grid** (`68×84 m` rectangular blocks, `16 m` avenues, `10 m` side streets) aligned locally to river tangent and snapped to the 5 bridge axes; selected blocks near cathedrals become leafy public squares/parks.
   - **Perimeter courtyard blocks (~1,400 buildings across 3 instanced archetypes):** Terracotta gabled townhouses (chimneys/dormers), slate mansard apartments, cream hipped corner blocks placed tightly edge-to-edge along street perimeters with textured windowed facades & roofs.
2. **Northern Levant (`northernLevant.ts`):**
   - **Hard Rule:** Zero buildings below `y = 8 m` or on sandy beaches (`y < 8` strictly forbidden).
   - **4 Curated Coastal Harbor / Headland & Hillside Terrace Towns** (`y ∈ [10, 52 m]`): Each built with a stone harbor quay/breakwater pier at the headland foot, tightly stepped contour-aligned stucco/terracotta courtyard clusters (`12–18 m` spacing, ~420 coastal buildings total), and neat surrounding olive groves.
   - **Inland Arid Plateau:** Sculpted stratified sandstone wadi canyons + **2 clustered desert oasis stone villages** (mudbrick/stone courtyard clusters beside palm springs) leading to the Point B Ancient Hilltop Stone Fortress.
3. **Russian Tundra — Lake Baikal (`siberianTundra.ts`):**
   - **3 Sheltered Cove Timber Villages** (including Point A): Gently terraced cove shelf (`y ∈ [3.5, 22 m]`), wooden lakeside dock/jetty extending onto ice, 2–3 structured lanes of 12–16 textured log cabins with warm glowing windows, snow roofs, chimney smoke emitters, wooden fences, and outbuildings.
   - Sharper multi-octave snowy Siberian alpine ridges (`ridge2D`), exposed dark granite cliffs (`slope > 0.55`), shoreline snowdrifts, crystalline Baikal ice sheet + pressure ridges.

### 4.5 Per-Frame Render Budget
| Category | Main Pass Calls | Quality w/ Shadow Pass | Triangles (Visible) |
|---|---|---|---|
| Sky dome (Rayleigh/Mie warm haze) | 1 | 1 | ~1k |
| Terrain (`8` chunks, ≤5 visible, `144×48`) | 5 | 5 | ~69k |
| Water / Sea / Baikal Ice | 1–2 | 1–2 | ~4k |
| Aircraft + FX (smooth PBR) | 16 | ~22 | ~14k |
| Settlements (`3–4` InstancedMeshes, 400–1,400 bldgs) | 4 | 8 | ~55k |
| Dense Forests (`2–3` InstancedMeshes, 4.8k–6.8k trees) | 3 | 6 | ~180k |
| Bridges, Quays, Landmarks, Beacon | 12 | 20 | ~22k |
| Ambient Entities + Skim FX | 5 | 5 | ~8k |
| **Total per Frame** | **~48–52** | **~68–70** (ceiling `<= 220`) | **~350k** (< 1.5 ms on RTX 3080) |

---

## 5. Relaxing MiG-29 Jet Audio DSP (`src/audio/WebAudioEngine.ts`)

Eliminates v1's shrill sawtooth turbine (`120–350 Hz` + resonant `1820 Hz` bandpass) and white-noise hiss.

- **Two Deterministic 3.0 s Noise Buffers:**
  - `pinkNoiseBuffer`: `-3 dB/oct` Paul Kellet 7-pole pink filter — silky broadband jet air/exhaust texture.
  - `brownNoiseBuffer`: `-6 dB/oct` leaky integrator (`y[n] = 0.985*y[n-1] + 0.06*white`) — warm deep chest rumble.
- **MiG-29 Parallel Bus (`jetBusGain` → Master Warmth Shelf `lowpass @ 3800 Hz, Q = 0.5`):**
  1. **Broadband Jet Roar (Primary):** `pinkNoise` → `bandpass(freq = 160 + thr*240 + spd*90 [160–520 Hz], Q = 0.62)` → `lowpass(freq = 560 + thr*260 [560–820 Hz], Q = 0.5)` → `gain(0.14 + thr*0.14)`.
  2. **Deep Low-End Thrust Rumble:** `brownNoise` → `lowpass(freq = 68 + thr*42 + (ab ? 30 : 0) [68–140 Hz], Q = 0.75)` → `gain(0.18 + thr*0.16)` **+** pure `sine` sub-oscillator (`46 + thr*28 + (ab ? 16 : 0) Hz`, `gain 0.04 → 0.10`).
  3. **Gentle Airflow / Canopy Wind:** `pinkNoise` → `bandpass(freq = 380 + spd*320 + bank*120 [380–860 Hz], Q = 0.55)` → `gain(0.02 + spd*0.055)`.
  4. **Subtle Distant Turbine Hum:** Single pure `sine` (`145 + thr*110 + spd*20 [145–290 Hz]`, **never** sawtooth) → `lowpass(360 Hz)` → **very low `gain(0.008 + thr*0.016)`** — audible pitch cue without fatigue.
  5. **Warm Afterburner Swell (`afterburner === true`):** `brownNoise` → `bandpass(freq = 110 Hz, Q = 1.0)` → `lowpass(240 Hz)` → `gain` smoothly swelling `0 → 0.24` (`timeConstant = 0.18 s`).
- **Surface Skim Layer:** Replaced `highpass` white noise with `pinkNoise` → `bandpass(520–1050 Hz, Q = 0.7)` (`max gain 0.11`) for a lush aerodynamic whoosh.
- **An-2 Radial Piston:** Retains rhythmic AM radial chug (`22–48 Hz`), switching its wind branch to `pinkNoise` for added warmth.

---

## 6. UI, HUD & `data-testid` Updates (`src/ui/`)

- **3-Tier Power Selector (`PauseModal.ts` & `UIManager.ts`):** Segmented buttons with `data-testid="toggle-power-quality"`, `data-testid="toggle-power-balanced"`, `data-testid="toggle-power-eco"` (preserves v1 E2E selector!). Top-right `hud-power-badge` cycles `quality → balanced → eco` and displays `QUAL 60` / `BAL 60` / `ECO 30`.
- **Pause Controls Reference:** Updated to GTA San Andreas layout (`W/S` Throttle, `Shift/Ctrl · ↑/↓` Pitch, `A/D · ←/→` Roll 360°, `Q/E` Yaw/Rudder, `C` Camera, `M` Mute, `R` Restart).
- **360° HUDs:**
  - `MigVectorHud.ts`: Pitch ladder expanded to `-80°..+80°`; horizon rotates smoothly across full `(-180°, +180°]`; subtle `INV` indicator appears when `|rollRad| > 115°`.
  - `An2AnalogHud.ts`: Adds 4th vintage bakelite **Attitude / Artificial Horizon dial** (`sky/earth` clipped SVG disc rotating across full 360° roll and shifting with pitch).

---

## 7. Updated Verification Criteria (`tester-2` & Unit Suites)

| Area | Automated / Visual Acceptance Gate | Owner |
|---|---|---|
| **Build & Unit Suites** | `npm run typecheck && npm run build && npm test` — 0 errors, all unit tests green. | All engineers |
| **GTA Controls & Invert Pitch** | Vitest (`inputManager.test.ts`) + Playwright: `W/S` changes `throttle`, `Shift/Ctrl` & `↑/↓` pitch (respecting Invert Pitch), `A/D` & `←/→` roll, `Q/E` yaw left/right. | `engineer-core-2`, `tester-2` |
| **Full 360° Barrel Roll & Upright Assist** | Vitest (`flightModel.test.ts`) + Playwright: holding `D` completes full `> 360°` roll smoothly with zero clamping/NaN; releasing at `60°` bank or `180°` inverted holds attitude (no forced flip); releasing at `15°` gently returns to `0°`; chase camera `up.y` stays smooth with zero horizon snap. | `engineer-aircraft-2`, `engineer-core-2`, `tester-2` |
| **Power Tiers & Draw-Call Budgets** | Vitest (`powerManager.test.ts`) + Playwright: Default mode `'quality'` (`dpr <= 1.5`, `targetFps === 60`, `drawCalls <= 220`); `'balanced'` (`dpr <= 1.25`, `drawCalls <= 120`); `'eco'` (`dpr <= 1.0`, `targetFps === 30`, `drawCalls <= 120`, hidden tab suspends `rafTicks`). | `engineer-core-2`, `tester-2` |
| **MiG-29 Audio DSP** | Vitest (`audioEngine.test.ts`): verifies pink/brown noise buffers, lowpass/bandpass cutoffs `<= 900 Hz` on jet roar, sine-only turbine hum with low gain (`<= 0.03`), smooth mute & pause suspend. | `engineer-ux-2` |
| **Settlements & Forests Visual Audit** | Vitest (`biomes.test.ts`: Levant has 0 buildings with `y < 8 m`; all 3 biomes have `>= 4,500` tree instances in Quality) + Playwright screenshots of **all 3 biomes & both aircraft** visually inspected for: organized European city blocks/quays, elevated Levant headland towns + lush cedar ridge, Baikal cove timber villages + dense taiga, smooth textured terrain, grounded shadows, crisp 360° HUDs. | `engineer-world-2`, `tester-2` |
