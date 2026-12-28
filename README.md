# Low Horizon

A relaxing, low-altitude 3D scenic flying game built with **Vite**, **TypeScript (strict)**, **Three.js**, and the **Web Audio API**. 100% offline and procedural — all aircraft silhouettes, landscapes, sky gradients, and engine/ambient audio are synthesized in code with zero external assets.

Choose an aircraft to match your mood, pick one of three seeded Point A → Point B scenic corridors, and glide low over stylized landscapes toward the horizon beacon.

---

## Features

### Two Contrasting Aircraft
- **MiG-29 "Fulcrum"** — Fast, sweeping late-Cold-War jet with twin canted fins, LERX, afterburner plumes, wingtip condensation ribbons, translucent green 1980s Soviet vector HUD, and synthesized turbine/airflow/afterburner audio.
- **Antonov An-2 "Kukuruznik"** — Slow, forgiving Soviet radial biplane with stacked wings, spinning propeller blur disc, warm cream/amber bakelite analog dial cluster, and rhythmic piston/prop audio.

### Three Seeded Scenic Corridors (Point A → Point B)
1. **European Cityscape (*Golden Hour*)** — Winding river with arched stone bridges, instanced terracotta/slate town blocks, cathedral spires, and a hilltop citadel beacon.
2. **Russian Tundra — Lake Baikal & Siberia (*Sub-Arctic Sunrise*)** — Frozen lake expanse with procedural ice fractures, pressure ridges, snow-capped mountains, snowy taiga pines, lakeside timber settlements with chimney smoke, and a lighthouse outpost beacon.
3. **Northern Levant & East Mediterranean (*Coastal-to-Desert Gradient*)** — Continuous transition from turquoise Mediterranean coastline and whitewashed villages over cedar-forested limestone mountains to an arid ochre desert plateau and hilltop fortress beacon.

---

## Quick Start

```bash
npm install
npm run dev
```

Open the local Vite URL (default `http://localhost:5173`) in a modern browser.

### npm Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start local Vite development server |
| `npm run build` | Type-check (`tsc --noEmit`) and build production bundle to `dist/` |
| `npm run typecheck` | Run strict TypeScript checking (`tsc --noEmit`) |
| `npm run test` | Run Vitest unit & integration test suite |
| `npm run preview` | Preview the production build locally |

---

## Controls

| Key | Action |
|---|---|
| `W` / `↑` | Pitch nose up *(flips to nose down when **Invert Pitch** is enabled in Pause menu)* |
| `S` / `↓` | Pitch nose down *(flips when **Invert Pitch** is enabled)* |
| `A` / `←` | Bank left & coordinated turn |
| `D` / `→` | Bank right & coordinated turn |
| `Shift` / `Q` | Increase throttle *(>85% engages MiG-29 afterburner)* |
| `Ctrl` / `E` | Decrease throttle |
| `C` | Toggle Third-Person Chase / Cockpit camera |
| `M` | Mute / unmute audio |
| `P` / `Esc` | Pause menu (Power Mode, Invert Pitch, Controls, Restart, Hangar) |
| `R` | Quick restart current leg |
| `Space` | Rewind ~5 seconds on crash |

---

## Laptop Battery & iGPU-First Design

Low Horizon is engineered to run cool and smoothly on integrated GPUs (e.g., AMD Radeon Vega iGPU) without waking a discrete GPU or draining laptop battery:

- **Low-Power WebGL Context:** Requests `powerPreference: 'low-power'` with no shadow maps or heavy multi-pass post-processing, keeping draw calls well below `120` per frame via `THREE.InstancedMesh` batching.
- **Balanced Mode (Default):** 60 FPS target, DPR capped at `<= 1.25`, full scenic density.
- **Battery Saver / Eco Mode:** Toggleable in the Pause menu; enforces a 30 FPS frame cap, DPR `<= 1.0`, and uniformly thins decorative instanced props to `60%` density without altering terrain or landmark colliders.
- **Zero Background Drain:** Automatically pauses flight, suspends `AudioContext`, and halts `requestAnimationFrame` work whenever the browser tab is hidden (`visibilitychange`) or the game is paused.

---

## Architecture Overview

```text
src/
├── contracts/   # Shared TypeScript interfaces (sole cross-module seam)
├── core/        # Fixed-step GameApp loop, PowerManager, RendererHost, CameraController, InputManager, RewindBuffer, StateMachine
├── entities/    # WorldEntity registry & v2-ready proximity seam (ambient scenery now; extensible for v2 threats)
├── aircraft/    # Deterministic ArcadeFlightModel, MiG-29 & An-2 configs and procedural 3D meshes
├── world/       # Seeded PRNG/noise, chunked heightfields, collision queries, instancing helpers, 3 biome builders, sky/beacon/skim FX
├── audio/       # Procedural offline Web Audio engine (jet, radial prop, skim wind, chime, thud)
├── ui/          # DOM/SVG Hangar, Landscape selector, MiG-29 vector HUD, An-2 analog dials, Pause/Crash/Arrival overlays
└── main.ts      # Composition root wiring all modules together
```
