import * as THREE from 'three';
import type { AircraftVisual, FlightState } from '../contracts';
import {
  addColoredPart,
  createLoftPrism,
  createSweptWingPanel,
  createTailFin,
  mergeColoredParts,
  type ColoredPart,
} from './meshUtils';

const RIBBON_SEGMENTS = 18;
const RIBBON_LENGTH = 13.5;
const RIBBON_WIDTH_START = 0.22;
const RIBBON_WIDTH_END = 0.04;

// MiG-29 Late Cold War tactical palette
const COL_UPPER_GREY = 0x748593;
const COL_CAMO_DARK = 0x566673;
const COL_LOWER_GREY = 0x9baab6;
const COL_RADOME = 0x3b444d;
const COL_NOZZLE = 0x383d44;
const COL_NOZZLE_INNER = 0x5c473e;
const COL_INTAKE_DARK = 0x1a1f25;
const COL_RED_ACCENT = 0xc93b31;
const COL_FRAME_DARK = 0x2a3138;
const COL_PITOT = 0xbec7ce;

function buildAirframeGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  // 1. Nose radome cone (pointing along -Z)
  const radomeGeo = new THREE.ConeGeometry(0.56, 2.75, 8);
  radomeGeo.rotateX(-Math.PI / 2);
  addColoredPart(parts, radomeGeo, COL_RADOME, {
    position: [0, 0.06, -5.55],
    scale: [1.0, 0.88, 1.0],
  });

  // Slender nose pitot probe
  const pitotGeo = new THREE.CylinderGeometry(0.02, 0.055, 0.85, 6);
  pitotGeo.rotateX(-Math.PI / 2);
  addColoredPart(parts, pitotGeo, COL_PITOT, {
    position: [0, 0.06, -7.25],
  });

  // 2. Forward fuselage loft (radome base -> cockpit body)
  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.48, 0.48, -4.2],
        [0.48, 0.48, -4.2],
        [0.44, -0.34, -4.2],
        [-0.44, -0.34, -4.2],
      ],
      [
        [-0.74, 0.62, -1.0],
        [0.74, 0.62, -1.0],
        [0.68, -0.38, -1.0],
        [-0.68, -0.38, -1.0],
      ],
    ),
    COL_UPPER_GREY,
  );

  // Mid-to-aft dorsal fuselage spine
  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.72, 0.66, -1.05],
        [0.72, 0.66, -1.05],
        [0.85, 0.08, -1.05],
        [-0.85, 0.08, -1.05],
      ],
      [
        [-0.46, 0.56, 4.9],
        [0.46, 0.56, 4.9],
        [0.62, 0.14, 4.9],
        [-0.62, 0.14, 4.9],
      ],
    ),
    COL_CAMO_DARK,
  );

  // Lower central fuselage belly
  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.66, 0.05, -1.1],
        [0.66, 0.05, -1.1],
        [0.58, -0.38, -1.1],
        [-0.58, -0.38, -1.1],
      ],
      [
        [-0.52, 0.14, 4.5],
        [0.52, 0.14, 4.5],
        [0.42, -0.18, 4.5],
        [-0.42, -0.18, 4.5],
      ],
    ),
    COL_LOWER_GREY,
  );

  // Cockpit interior dark tub & ejection seat headrest (visible beneath tinted canopy)
  addColoredPart(parts, new THREE.BoxGeometry(0.76, 0.22, 2.35), COL_FRAME_DARK, {
    position: [0, 0.56, -2.25],
  });
  addColoredPart(parts, new THREE.BoxGeometry(0.38, 0.44, 0.28), COL_NOZZLE, {
    position: [0, 0.84, -1.75],
    rotation: [0.22, 0, 0],
  });

  // Canopy framing arch ring
  addColoredPart(parts, new THREE.BoxGeometry(0.86, 0.08, 0.16), COL_FRAME_DARK, {
    position: [0, 1.02, -2.55],
  });

  // 3. LERX (Leading-Edge Root Extensions), Main Wings, Twin Intakes, Nacelles, Tail Fins, Stabilators
  for (const side of [-1, 1] as const) {
    // Forward LERX flare
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 0.52,
        tipX: side * 1.18,
        rootY: 0.18,
        tipY: 0.16,
        rootLeadZ: -3.55,
        rootTrailZ: -1.15,
        tipLeadZ: -1.85,
        tipTrailZ: -0.95,
        rootThickness: 0.28,
        tipThickness: 0.16,
      }),
      COL_UPPER_GREY,
    );

    // Aft LERX blending into wing root
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 0.72,
        tipX: side * 1.62,
        rootY: 0.16,
        tipY: 0.1,
        rootLeadZ: -1.35,
        rootTrailZ: 2.8,
        tipLeadZ: -0.35,
        tipTrailZ: 2.95,
        rootThickness: 0.34,
        tipThickness: 0.22,
      }),
      COL_UPPER_GREY,
    );

    // Swept main delta-trapezoid wing
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 1.48,
        tipX: side * 5.32,
        rootY: 0.1,
        tipY: -0.06,
        rootLeadZ: -0.3,
        rootTrailZ: 3.1,
        tipLeadZ: 2.35,
        tipTrailZ: 3.55,
        rootThickness: 0.22,
        tipThickness: 0.09,
      }),
      COL_UPPER_GREY,
    );

    // Subtle darker tactical camo patch on upper wing mid-span
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 2.0,
        tipX: side * 4.25,
        rootY: 0.155,
        tipY: 0.045,
        rootLeadZ: 0.55,
        rootTrailZ: 2.75,
        tipLeadZ: 1.95,
        tipTrailZ: 3.2,
        rootThickness: 0.03,
        tipThickness: 0.02,
      }),
      COL_CAMO_DARK,
    );

    // Red wing insignia flash near outer wingtip
    addColoredPart(parts, new THREE.BoxGeometry(0.55, 0.03, 0.55), COL_RED_ACCENT, {
      position: [side * 4.45, 0.02, 2.9],
      rotation: [0, side * 0.22, 0],
    });

    // Wingtip missile rail / balance pod
    addColoredPart(parts, new THREE.BoxGeometry(0.11, 0.1, 1.65), COL_FRAME_DARK, {
      position: [side * 5.36, -0.06, 2.98],
    });

    // Underslung rectangular air intake duct (iconic MiG-29 twin intakes)
    addColoredPart(
      parts,
      createLoftPrism(
        [
          [side * 0.46, -0.14, -1.65],
          [side * 1.24, -0.14, -1.42],
          [side * 1.18, -0.7, -1.35],
          [side * 0.44, -0.7, -1.55],
        ],
        [
          [side * 0.42, 0.12, 1.8],
          [side * 1.22, 0.12, 1.8],
          [side * 1.16, -0.58, 1.8],
          [side * 0.42, -0.58, 1.8],
        ],
      ),
      COL_LOWER_GREY,
    );

    // Dark recessed intake mouth
    addColoredPart(parts, new THREE.BoxGeometry(0.68, 0.46, 0.16), COL_INTAKE_DARK, {
      position: [side * 0.84, -0.42, -1.52],
      rotation: [0, side * -0.15, 0],
    });

    // Twin widely-spaced rear engine nacelles
    const nacelleGeo = new THREE.CylinderGeometry(0.47, 0.54, 4.35, 10);
    nacelleGeo.rotateX(Math.PI / 2);
    addColoredPart(parts, nacelleGeo, COL_UPPER_GREY, {
      position: [side * 0.8, -0.1, 3.72],
    });

    // Exhaust nozzle outer shroud (gunmetal steel, tapering aft toward exit)
    const nozzleGeo = new THREE.CylinderGeometry(0.37, 0.46, 0.65, 10);
    nozzleGeo.rotateX(Math.PI / 2);
    addColoredPart(parts, nozzleGeo, COL_NOZZLE, {
      position: [side * 0.8, -0.1, 6.18],
    });

    // Nozzle inner titanium throat
    const throatGeo = new THREE.CylinderGeometry(0.32, 0.3, 0.25, 8);
    throatGeo.rotateX(Math.PI / 2);
    addColoredPart(parts, throatGeo, COL_NOZZLE_INNER, {
      position: [side * 0.8, -0.1, 6.4],
    });

    // Twin canted outward vertical tail fins (signature MiG-29 feature!)
    addColoredPart(
      parts,
      createTailFin({
        baseX: side * 1.26,
        topX: side * 1.8,
        baseY: 0.2,
        topY: 2.58,
        baseLeadZ: 2.25,
        baseTrailZ: 5.55,
        topLeadZ: 4.5,
        topTrailZ: 5.75,
        baseThickness: 0.16,
        topThickness: 0.08,
      }),
      COL_UPPER_GREY,
    );

    // Soviet red fin flash band on outer vertical fins
    addColoredPart(
      parts,
      createTailFin({
        baseX: side * 1.56,
        topX: side * 1.72,
        baseY: 1.55,
        topY: 2.25,
        baseLeadZ: 4.05,
        baseTrailZ: 5.55,
        topLeadZ: 4.48,
        topTrailZ: 5.65,
        baseThickness: 0.14,
        topThickness: 0.12,
      }),
      COL_RED_ACCENT,
    );

    // Swept horizontal stabilators (slight anhedral)
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 1.18,
        tipX: side * 3.18,
        rootY: -0.02,
        tipY: -0.2,
        rootLeadZ: 4.25,
        rootTrailZ: 6.1,
        tipLeadZ: 5.55,
        tipTrailZ: 6.38,
        rootThickness: 0.12,
        tipThickness: 0.06,
      }),
      COL_CAMO_DARK,
    );
  }

  return mergeColoredParts(parts);
}

function buildCanopyGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.55, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56);
  geo.scale(0.84, 1.12, 2.85);
  geo.translate(0, 0.54, -2.3);
  geo.computeVertexNormals();
  return geo;
}

function buildTwinAfterburnerCones(
  radius: number,
  length: number,
  radialSegs: number,
): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  for (const side of [-1, 1] as const) {
    // Open cone with base at z = 0 and apex pointing toward +Z
    const cone = new THREE.ConeGeometry(radius, length, radialSegs, 1, true);
    cone.rotateX(Math.PI / 2);
    cone.translate(side * 0.8, 0, length * 0.5);
    addColoredPart(parts, cone, 0xffffff);
  }
  return mergeColoredParts(parts);
}

interface WingtipRibbon {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly positions: Float32Array;
  readonly tipX: number;
  readonly tipY: number;
  readonly tipZ: number;
}

function createWingtipRibbon(
  tipX: number,
  tipY: number,
  tipZ: number,
  material: THREE.Material,
): WingtipRibbon {
  const vertCount = (RIBBON_SEGMENTS + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
    const t = i / RIBBON_SEGMENTS;
    // Smooth fade to black at tail (invisible under AdditiveBlending)
    const fade = (1 - t) * (1 - t);
    const r = 0.78 * fade;
    const g = 0.92 * fade;
    const b = 1.0 * fade;

    const baseV = i * 2;
    for (let k = 0; k < 2; k++) {
      const ci = (baseV + k) * 3;
      colors[ci] = r;
      colors[ci + 1] = g;
      colors[ci + 2] = b;
    }

    if (i < RIBBON_SEGMENTS) {
      const a = baseV;
      const bIdx = baseV + 1;
      const c = baseV + 2;
      const d = baseV + 3;
      indices.push(a, bIdx, c, bIdx, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(indices);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;

  return { mesh, geometry, positions, tipX, tipY, tipZ };
}

function buildCockpitFrameGroup(): {
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
} {
  const group = new THREE.Group();
  const parts: ColoredPart[] = [];

  // Forward instrument glareshield hood
  addColoredPart(parts, new THREE.BoxGeometry(1.55, 0.24, 0.65), COL_FRAME_DARK, {
    position: [0, -0.58, -1.25],
    rotation: [0.16, 0, 0],
  });

  // Curved canopy bow arch (built from 5 low-poly segments around upper peripheral vision)
  const archSegments = 5;
  const archRadiusX = 0.95;
  const archRadiusY = 0.72;
  for (let i = 0; i < archSegments; i++) {
    const a0 = Math.PI * 0.14 + (i / archSegments) * (Math.PI * 0.72);
    const a1 = Math.PI * 0.14 + ((i + 1) / archSegments) * (Math.PI * 0.72);
    const am = (a0 + a1) * 0.5;
    const x0 = Math.cos(a0) * archRadiusX;
    const y0 = Math.sin(a0) * archRadiusY;
    const x1 = Math.cos(a1) * archRadiusX;
    const y1 = Math.sin(a1) * archRadiusY;
    const segLen = Math.hypot(x1 - x0, y1 - y0) + 0.05;
    const angle = Math.atan2(y1 - y0, x1 - x0);
    addColoredPart(parts, new THREE.BoxGeometry(segLen, 0.055, 0.09), COL_FRAME_DARK, {
      position: [Math.cos(am) * archRadiusX, Math.sin(am) * archRadiusY - 0.04, -1.15],
      rotation: [0, 0, angle],
    });
  }

  // Left & right cockpit canopy side sills
  for (const side of [-1, 1] as const) {
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.09, 1.35), COL_FRAME_DARK, {
      position: [side * 0.86, -0.44, -0.95],
    });
    // HUD combiner side bracket
    addColoredPart(parts, new THREE.BoxGeometry(0.03, 0.34, 0.04), COL_NOZZLE, {
      position: [side * 0.28, -0.28, -1.18],
      rotation: [0.35, 0, 0],
    });
  }

  // Forward nose cone tip visible below the glareshield
  const noseCone = new THREE.ConeGeometry(0.32, 1.9, 6);
  noseCone.rotateX(-Math.PI / 2);
  addColoredPart(parts, noseCone, COL_RADOME, {
    position: [0, -0.78, -3.15],
    scale: [1.0, 0.7, 1.0],
  });

  const frameGeo = mergeColoredParts(parts);
  const frameMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const frameMesh = new THREE.Mesh(frameGeo, frameMat);
  group.add(frameMesh);

  // Subtle green-tinted HUD combiner glass
  const glassGeo = new THREE.PlaneGeometry(0.52, 0.34);
  const glassMat = new THREE.MeshBasicMaterial({
    color: 0x4cff88,
    transparent: true,
    opacity: 0.11,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.position.set(0, -0.24, -1.16);
  glassMesh.rotation.x = -0.35;
  group.add(glassMesh);

  group.visible = false;
  return {
    group,
    geometries: [frameGeo, glassGeo],
    materials: [frameMat, glassMat],
  };
}

export function createMig29Visual(): AircraftVisual {
  const root = new THREE.Group();
  root.name = 'aircraft-mig29';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // 1. Opaque airframe (1 draw call)
  const airframeGeo = buildAirframeGeometry();
  const airframeMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const airframeMesh = new THREE.Mesh(airframeGeo, airframeMat);
  root.add(airframeMesh);
  geometries.push(airframeGeo);
  materials.push(airframeMat);

  // 2. Tinted bubble canopy (1 draw call)
  const canopyGeo = buildCanopyGeometry();
  const canopyMat = new THREE.MeshPhongMaterial({
    color: 0x1d4357,
    emissive: 0x07131a,
    specular: 0x99d6f2,
    shininess: 95,
    transparent: true,
    opacity: 0.72,
  });
  const canopyMesh = new THREE.Mesh(canopyGeo, canopyMat);
  root.add(canopyMesh);
  geometries.push(canopyGeo);
  materials.push(canopyMat);

  // 3. Twin afterburner plumes (2 draw calls total: merged outer + merged inner)
  const afterburnerGroup = new THREE.Group();
  afterburnerGroup.position.set(0, -0.1, 6.42);
  root.add(afterburnerGroup);

  const outerBurnerGeo = buildTwinAfterburnerCones(0.36, 1.0, 10);
  const outerBurnerMat = new THREE.MeshBasicMaterial({
    color: 0xff7b24,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const outerBurnerMesh = new THREE.Mesh(outerBurnerGeo, outerBurnerMat);
  afterburnerGroup.add(outerBurnerMesh);

  const innerBurnerGeo = buildTwinAfterburnerCones(0.2, 1.0, 8);
  const innerBurnerMat = new THREE.MeshBasicMaterial({
    color: 0xaee2ff,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const innerBurnerMesh = new THREE.Mesh(innerBurnerGeo, innerBurnerMat);
  afterburnerGroup.add(innerBurnerMesh);

  geometries.push(outerBurnerGeo, innerBurnerGeo);
  materials.push(outerBurnerMat, innerBurnerMat);

  // 4. Wingtip condensation ribbons (0 draw calls when level, 2 when banking)
  const ribbonMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  materials.push(ribbonMat);

  const leftRibbon = createWingtipRibbon(-5.35, -0.06, 3.6, ribbonMat);
  const rightRibbon = createWingtipRibbon(5.35, -0.06, 3.6, ribbonMat);
  root.add(leftRibbon.mesh, rightRibbon.mesh);
  geometries.push(leftRibbon.geometry, rightRibbon.geometry);

  // Pre-allocated curvature history buffers (zero per-frame allocations)
  const rollHistory = new Float32Array(RIBBON_SEGMENTS + 1);
  const pitchHistory = new Float32Array(RIBBON_SEGMENTS + 1);
  let ribbonOpacity = 0;
  let elapsed = 0;

  // 5. Cockpit anchor & cockpit foreground frame
  const cockpitAnchor = new THREE.Object3D();
  cockpitAnchor.name = 'mig29-cockpit-anchor';
  cockpitAnchor.position.set(0, 1.15, -2.25);
  root.add(cockpitAnchor);

  const cockpitBuilt = buildCockpitFrameGroup();
  const cockpitFrame = cockpitBuilt.group;
  cockpitAnchor.add(cockpitFrame);
  geometries.push(...cockpitBuilt.geometries);
  materials.push(...cockpitBuilt.materials);

  function updateRibbonGeometry(ribbon: WingtipRibbon, speedScale: number): void {
    const pos = ribbon.positions;
    const len = RIBBON_LENGTH * speedScale;
    const side = ribbon.tipX < 0 ? -1 : 1;

    let accX = 0;
    let accY = 0;
    const stepZ = len / RIBBON_SEGMENTS;

    for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
      const t = i / RIBBON_SEGMENTS;
      const rHist = rollHistory[i] ?? 0;
      const pHist = pitchHistory[i] ?? 0;

      // Subtle trailing curve opposite aircraft bank & pitch
      accX += -rHist * 0.095 * t;
      accY += -pHist * 0.08 * t + Math.abs(rHist) * 0.03 * t * side * -0.35;

      const cx = ribbon.tipX + accX;
      const cy = ribbon.tipY + accY;
      const cz = ribbon.tipZ + i * stepZ;

      const halfW =
        (RIBBON_WIDTH_START + (RIBBON_WIDTH_END - RIBBON_WIDTH_START) * t) * 0.5;
      const vi = i * 6;
      pos[vi] = cx - halfW;
      pos[vi + 1] = cy;
      pos[vi + 2] = cz;
      pos[vi + 3] = cx + halfW;
      pos[vi + 4] = cy;
      pos[vi + 5] = cz;
    }

    const attr = ribbon.geometry.getAttribute('position');
    attr.needsUpdate = true;
  }

  return {
    id: 'mig29',
    root,
    cockpitAnchor,
    cockpitFrame,

    update(dt: number, state: Readonly<FlightState>, isCockpit: boolean): void {
      elapsed += dt;

      // Toggle exterior vs. cockpit foreground cleanly
      cockpitFrame.visible = isCockpit;
      airframeMesh.visible = !isCockpit;
      canopyMesh.visible = !isCockpit;
      afterburnerGroup.visible = !isCockpit;

      // Update throttle-reactive afterburner cones
      if (!isCockpit) {
        const flicker =
          1 + Math.sin(elapsed * 47.0) * 0.07 + Math.sin(elapsed * 73.0) * 0.05;
        const throttle = state.throttle;

        if (state.afterburner) {
          const abT = Math.min(1, Math.max(0, (throttle - 0.85) / 0.15));
          const outerLen = (2.85 + abT * 1.65) * flicker;
          const innerLen = (1.65 + abT * 1.05) * flicker;
          const xyScale = 1.0 + abT * 0.18;
          outerBurnerMesh.scale.set(xyScale, xyScale, outerLen);
          innerBurnerMesh.scale.set(xyScale, xyScale, innerLen);
          outerBurnerMat.opacity = 0.68 + abT * 0.24;
          innerBurnerMat.opacity = 0.65 + abT * 0.28;
          outerBurnerMesh.visible = true;
          innerBurnerMesh.visible = true;
        } else if (throttle > 0.22) {
          const normT = Math.min(1, (throttle - 0.22) / 0.63);
          const outerLen = (0.45 + normT * 1.15) * (0.96 + 0.04 * flicker);
          const innerLen = 0.25 + normT * 0.5;
          outerBurnerMesh.scale.set(0.82, 0.82, outerLen);
          innerBurnerMesh.scale.set(0.7, 0.7, innerLen);
          outerBurnerMat.opacity = 0.18 + normT * 0.34;
          innerBurnerMat.opacity = normT * 0.22;
          outerBurnerMesh.visible = true;
          innerBurnerMesh.visible = normT > 0.25;
        } else {
          outerBurnerMesh.visible = false;
          innerBurnerMesh.visible = false;
        }
      }

      // Shift wingtip curvature history (in-place, zero allocations)
      for (let i = RIBBON_SEGMENTS; i > 0; i--) {
        rollHistory[i] = rollHistory[i - 1] ?? 0;
        pitchHistory[i] = pitchHistory[i - 1] ?? 0;
      }
      rollHistory[0] = state.roll;
      pitchHistory[0] = state.pitch;

      const absRoll = Math.abs(state.roll);
      const speedNorm = Math.min(1, Math.max(0, (state.speed - 45) / 65));
      const bankFactor = Math.min(1, Math.max(0, (absRoll - 0.16) / 0.65));
      const targetOpacity =
        !isCockpit && (bankFactor > 0 || state.afterburner)
          ? Math.min(0.58, (bankFactor * 0.52 + (state.afterburner ? 0.14 : 0)) * (0.45 + 0.55 * speedNorm))
          : 0;

      const lerpAlpha = 1 - Math.exp(-8 * dt);
      ribbonOpacity += (targetOpacity - ribbonOpacity) * lerpAlpha;

      const showRibbons = !isCockpit && ribbonOpacity > 0.01;
      leftRibbon.mesh.visible = showRibbons;
      rightRibbon.mesh.visible = showRibbons;

      if (showRibbons) {
        ribbonMat.opacity = ribbonOpacity;
        const speedScale = 0.75 + 0.45 * speedNorm;
        updateRibbonGeometry(leftRibbon, speedScale);
        updateRibbonGeometry(rightRibbon, speedScale);
      }
    },

    updateHangar(dt: number): void {
      elapsed += dt;
      cockpitFrame.visible = false;
      airframeMesh.visible = true;
      canopyMesh.visible = true;
      afterburnerGroup.visible = true;
      leftRibbon.mesh.visible = false;
      rightRibbon.mesh.visible = false;

      // Subtle warm idle exhaust glow in Hangar
      const pulse = 0.92 + 0.08 * Math.sin(elapsed * 4.5);
      outerBurnerMesh.visible = true;
      innerBurnerMesh.visible = false;
      outerBurnerMesh.scale.set(0.74, 0.74, 0.62 * pulse);
      outerBurnerMat.opacity = 0.24 * pulse;
    },

    dispose(): void {
      for (const geo of geometries) {
        geo.dispose();
      }
      for (const mat of materials) {
        mat.dispose();
      }
      geometries.length = 0;
      materials.length = 0;
    },
  };
}
