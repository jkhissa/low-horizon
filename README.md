# Low Horizon

A relaxing, low-altitude 3D scenic flying game built with **Vite**, **TypeScript (strict)**, **Three.js**, and the **Web Audio API**. 100% offline and procedural — all aircraft geometry, panel/terrain/facade/water textures, planned settlements, dense forests, sky gradients, and engine/ambient audio are synthesized in code with zero external assets.

Choose an aircraft to match your mood, pick one of three seeded Point A → Point B scenic corridors, and glide low — or carve smooth 360° barrel rolls and loops — toward the horizon beacon.

---

## Features

### Two Contrasting PBR Aircraft & Full 360° Quaternion Aerobatics
- **MiG-29 "Fulcrum"** — Fast, sweeping late-Cold-War jet with smooth-shaded PBR (`MeshStandardMaterial`) airframe, procedural panel/rivet textures, twin canted fins, LERX, animated control surfaces, afterburner plumes, wingtip condensation ribbons, 360°-capable translucent green 1980s Soviet vector HUD (`-80°..+80°` pitch ladder & `INV` badge), and a warm broadband pink/brown-noise jet roar & sub-thrust audio profile.
- **Antonov An-2 "Kukuruznik"** — Slow, forgiving Soviet radial biplane with doped-fabric procedural textures, 9-cylinder radial cowling, spinning propeller blur disc, generous rudder authority, warm cream/amber bakelite analog dial cluster (including a 360° artificial horizon attitude dial), and rhythmic piston/prop audio.
- **Singularity-Free Aerobatics & Roll-Safe Chase Camera:** Authoritative 3D quaternion flight dynamics allow full unclamped 360° barrel rolls, vertical loops, and inverted flight, with gentle hands-off auto-leveling strictly below `25°` bank / `20°` pitch and a $C^\infty$ roll-safe chase camera that never snaps or flips the horizon.

### Three Seeded Scenic Corridors (Point A → Point B)
1. **European Cityscape (*Golden Hour*)** — Smooth high-res river valley (`144×48` terrain chunks) with stone river embankments/quays, 5 arched stone bridges, organized street-grid perimeter courtyard blocks (~1,500 textured buildings), leafy plazas, ~5,100 noise-masked broadleaf trees, cathedral spires, and a hilltop citadel beacon.
2. **Russian Tundra — Lake Baikal & Siberia (*Sub-Arctic Sunrise*)** — Crystalline fractured Baikal ice sheet with pressure ridges, sculpted alpine ridges, 3 sheltered cove timber villages with lakeside docks, textured log cabins & chimney smoke, ~6,800 noise-masked Siberian taiga pines/spruces, and a lighthouse outpost beacon.
3. **Northern Levant & East Mediterranean (*Coastal-to-Desert Gradient*)** — Turquoise Mediterranean sea with 4 elevated headland/terrace harbor towns (zero beach scatter) and olive groves rising over ~6,600 Lebanon cedars & Mediterranean pines into stratified sandstone wadi canyons, 2 oasis stone villages, and an ancient hilltop fortress beacon.

### Relaxing Procedural Web Audio
- **Warm Broadband MiG-29 Jet DSP:** Multi-layer deterministic pink & brown noise broadband jet roar (`160–820 Hz`), deep low-end thrust rumble (`68–140 Hz` + sub-sine), gentle canopy wind, ultra-subtle sine-only turbine hum, warm afterburner swell, and soft pink-noise surface-skim whoosh — zero shrill sawtooth hiss.
- **An-2 Radial Piston:** Rhythmic amplitude-modulated radial chug paired with silky pink-noise airflow.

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

## Controls (GTA San Andreas Layout)

| Key | Action |
|---|---|
| `W` | Increase throttle *(>85% engages MiG-29 afterburner)* |
| `S` | Decrease throttle |
| `Shift` / `↑` | Pitch nose up *(flips to nose down when **Invert Pitch** is enabled in Pause menu)* |
| `Ctrl` / `↓` | Pitch nose down *(flips when **Invert Pitch** is enabled)* |
| `A` / `←` | Roll left (full 360° barrel rolls) & coordinated turn |
| `D` / `→` | Roll right (full 360° barrel rolls) & coordinated turn |
| `Q` / `E` | Rudder yaw left / right |
| `C` | Toggle Third-Person Chase / 360° Cockpit camera |
| `M` | Mute / unmute audio |
| `P` / `Esc` | Pause menu (Power Mode, Invert Pitch, Controls, Restart, Hangar) |
| `R` | Quick restart current leg |
| `Space` | Rewind ~5 seconds on crash (recovers to upright safe climb) |

---

## 3-Tier Performance & Power Modes

Low Horizon defaults to **Quality Mode** tuned for desktop GPUs (e.g., RTX 3080) while preserving lean **Balanced** and **Eco** modes for integrated GPUs and laptops (switchable anytime via the top-right badge or Pause menu):

| Mode | DPR Cap | Target FPS | Shadows | Foliage / Prop Density | Draw-Call Ceiling |
|---|---|---|---|---|---|
| **Quality *(Default)*** | `<= 1.5` | `60` | Dynamic follow-sun `PCFSoftShadowMap` (`2048×2048`, texel-snapped) | `100%` | `<= 220` |
| **Balanced** | `<= 1.25` | `60` | Off (zero scene rebuild) | `55%` | `<= 120` |
| **Eco (Battery Saver)** | `<= 1.0` | `30` | Off | `30%` | `<= 120` |

- **Zero Background Drain:** Automatically pauses flight, suspends `AudioContext`, and halts `requestAnimationFrame` ticks whenever the browser tab is hidden (`visibilitychange`) or the game is paused.

---

## Architecture Overview

```text
src/
├── contracts/   # Shared TypeScript interfaces (sole cross-module seam)
├── core/        # Fixed-step GameApp loop, 3-tier PowerManager, RendererHost (shadow anchor), roll-safe CameraController, GTA InputManager, RewindBuffer, StateMachine
├── entities/    # WorldEntity registry & v2-ready proximity seam (ambient scenery now; extensible for v2 threats)
├── aircraft/    # Quaternion ArcadeFlightModel, MiG-29 & An-2 configs, procedural panel textures & PBR 3D meshes
├── world/       # Procedural canvas textures, seeded PRNG/noise, 144×48 smooth chunked terrain, forest-patch density masks, collision queries, instancing helpers, 3 biome builders, sky/beacon/skim FX
├── audio/       # Procedural offline Web Audio engine (pink/brown broadband MiG-29 jet, An-2 radial prop, skim whoosh, chime, thud)
├── ui/          # DOM/SVG Hangar, Landscape selector, 360° MiG-29 vector HUD, 4-dial An-2 analog HUD, Pause/Crash/Arrival overlays
└── main.ts      # Composition root wiring all modules together
```
