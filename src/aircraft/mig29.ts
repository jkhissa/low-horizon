import * as THREE from 'three';
import type { AircraftVisual, FlightState } from '../contracts';
import {
  addColoredPart,
  createAircraftPanelTextures,
  createLoftPrism,
  createMultiStationLoft,
  createSweptWingPanel,
  createTailFin,
  mergeColoredParts,
  type ColoredPart,
  type Pt3,
} from './meshUtils';

const RIBBON_SEGMENTS = 18;
const RIBBON_LENGTH = 13.5;
const RIBBON_WIDTH_START = 0.22;
const RIBBON_WIDTH_END = 0.04;

// MiG-29 Late Cold War tactical air-superiority palette
const COL_UPPER_GREY = 0x7a8b99;
const COL_CAMO_DARK = 0x566775;
const COL_LOWER_GREY = 0xa2b1bc;
const COL_RADOME = 0x3b444e;
const COL_DIELECTRIC = 0x4b555f;
const COL_NOZZLE = 0x454b54;
const COL_NOZZLE_INNER = 0x6b5245;
const COL_TITANIUM = 0x7e858e;
const COL_INTAKE_DARK = 0x171c22;
const COL_RED_ACCENT = 0xc93b31;
const COL_FRAME_DARK = 0x262d34;
const COL_PITOT = 0xcfd7de;
const COL_SEAT = 0x353b42;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Builds a smooth ogive fighter radome using LatheGeometry (24 radial segments). */
function createOgiveRadome(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const steps = 14;
  const length = 2.95;
  const baseRadius = 0.58;
  // Ordered bottom (y = 0 base) -> top (y = length tip) for strictly outward normals
  for (let i = 0; i <= steps; i++) {
    const t = i / steps; // 0 = base, 1 = tip
    const u = 1 - t;
    const r = Math.max(0.015, baseRadius * Math.pow(Math.sin(u * Math.PI * 0.5), 0.78));
    const y = t * length;
    pts.push(new THREE.Vector2(r, y));
  }
  const geo = new THREE.LatheGeometry(pts, 24);
  // Rotate so +Y (tip) points along -Z
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a sculpted multi-petal variable exhaust nozzle via LatheGeometry. */
function createNozzleShroud(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.51, 0.0),
    new THREE.Vector2(0.50, 0.14),
    new THREE.Vector2(0.47, 0.28),
    new THREE.Vector2(0.42, 0.52),
    new THREE.Vector2(0.38, 0.74),
    new THREE.Vector2(0.34, 0.76),
    new THREE.Vector2(0.35, 0.45),
  ];
  const geo = new THREE.LatheGeometry(pts, 20);
  // Rotate so +Y (exit) points toward +Z
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Generates a 12-point chined fighter fuselage cross-section ring at station z. */
function fuselageRing(
  z: number,
  halfW: number,
  topY: number,
  chineY: number,
  bellyY: number,
): Pt3[] {
  const wMid = halfW * 0.78;
  const wTop = halfW * 0.48;
  const wBelly = halfW * 0.62;
  const midTopY = chineY + (topY - chineY) * 0.68;
  const midBellyY = chineY + (bellyY - chineY) * 0.72;
  return [
    [0, topY, z],
    [wTop, midTopY, z],
    [wMid, chineY + (topY - chineY) * 0.28, z],
    [halfW, chineY, z],
    [wMid, midBellyY, z],
    [wBelly, bellyY, z],
    [0, bellyY - 0.03, z],
    [-wBelly, bellyY, z],
    [-wMid, midBellyY, z],
    [-halfW, chineY, z],
    [-wMid, chineY + (topY - chineY) * 0.28, z],
    [-wTop, midTopY, z],
  ];
}

function buildAirframeAndHardware(): {
  airframeGeo: THREE.BufferGeometry;
  metalGeo: THREE.BufferGeometry;
} {
  const painted: ColoredPart[] = [];
  const metal: ColoredPart[] = [];

  // 1. Smooth 24-segment ogive nose radome (base at z = -4.08, tip at z = -7.03)
  addColoredPart(painted, createOgiveRadome(), COL_RADOME, {
    position: [0, 0.04, -4.08],
    scale: [1.0, 0.88, 1.0],
    smooth: true,
  });

  // Dielectric collar ring separating radome from forward fuselage
  const collarGeo = new THREE.CylinderGeometry(0.57, 0.59, 0.16, 20);
  collarGeo.rotateX(Math.PI / 2);
  addColoredPart(painted, collarGeo, COL_DIELECTRIC, {
    position: [0, 0.04, -4.02],
    scale: [1.0, 0.88, 1.0],
    smooth: true,
  });

  // Brushed steel nose pitot probe + tiny AoA fins (metallic material)
  const pitotGeo = new THREE.CylinderGeometry(0.016, 0.045, 0.92, 12);
  pitotGeo.rotateX(-Math.PI / 2);
  addColoredPart(metal, pitotGeo, COL_PITOT, {
    position: [0, 0.04, -7.42],
    smooth: true,
  });

  // 2. Smooth Multi-Station Blended Lifting-Body Fuselage Hull
  const fuselageStations: Pt3[][] = [
    fuselageRing(-4.04, 0.58, 0.52, 0.04, -0.44),
    fuselageRing(-3.15, 0.72, 0.62, 0.08, -0.46),
    fuselageRing(-1.65, 0.86, 0.74, 0.10, -0.44),
    fuselageRing(-0.20, 0.96, 0.86, 0.12, -0.40),
    fuselageRing(1.60, 0.92, 0.84, 0.14, -0.34),
    fuselageRing(3.55, 0.74, 0.72, 0.14, -0.24),
    fuselageRing(5.15, 0.42, 0.52, 0.14, -0.06),
    fuselageRing(5.85, 0.18, 0.34, 0.14, 0.04),
  ];
  addColoredPart(painted, createMultiStationLoft(fuselageStations, true), COL_UPPER_GREY, {
    smooth: true,
  });

  // Sculpted dorsal camo spine hump behind canopy
  const spineStations: Pt3[][] = [
    [
      [0, 0.94, -1.05],
      [0.44, 0.76, -1.05],
      [0.54, 0.56, -1.05],
      [-0.54, 0.56, -1.05],
      [-0.44, 0.76, -1.05],
    ],
    [
      [0, 0.98, 0.85],
      [0.54, 0.80, 0.85],
      [0.64, 0.54, 0.85],
      [-0.64, 0.54, 0.85],
      [-0.54, 0.80, 0.85],
    ],
    [
      [0, 0.84, 3.25],
      [0.42, 0.70, 3.25],
      [0.52, 0.48, 3.25],
      [-0.52, 0.48, 3.25],
      [-0.42, 0.70, 3.25],
    ],
    [
      [0, 0.56, 5.10],
      [0.24, 0.48, 5.10],
      [0.32, 0.34, 5.10],
      [-0.32, 0.34, 5.10],
      [-0.24, 0.48, 5.10],
    ],
  ];
  addColoredPart(painted, createMultiStationLoft(spineStations, true), COL_CAMO_DARK, {
    smooth: true,
  });

  // Lower central ventral fuselage fairing
  addColoredPart(
    painted,
    createLoftPrism(
      [
        [-0.62, -0.05, -1.35],
        [0.62, -0.05, -1.35],
        [0.48, -0.46, -1.35],
        [-0.48, -0.46, -1.35],
      ],
      [
        [-0.44, 0.10, 4.65],
        [0.44, 0.10, 4.65],
        [0.34, -0.22, 4.65],
        [-0.34, -0.22, 4.65],
      ],
    ),
    COL_LOWER_GREY,
    { smooth: false },
  );

  // Cockpit interior tub, instrument glareshield, K-36 ejection seat & headrest (visible under canopy)
  addColoredPart(painted, new THREE.BoxGeometry(0.76, 0.24, 2.35), COL_FRAME_DARK, {
    position: [0, 0.58, -2.25],
    smooth: false,
  });
  addColoredPart(painted, new THREE.BoxGeometry(0.42, 0.50, 0.30), COL_SEAT, {
    position: [0, 0.88, -1.78],
    rotation: [0.22, 0, 0],
    smooth: false,
  });
  // Canopy windscreen metallic bow arch
  const bowGeo = new THREE.TorusGeometry(0.46, 0.036, 8, 18, Math.PI);
  addColoredPart(metal, bowGeo, COL_FRAME_DARK, {
    position: [0, 0.62, -2.56],
    scale: [0.96, 1.15, 1.0],
    smooth: true,
  });

  // IRST electro-optical sensor dome ahead of windscreen (iconic MiG-29 detail!)
  const irstGeo = new THREE.SphereGeometry(0.11, 14, 10);
  addColoredPart(metal, irstGeo, COL_FRAME_DARK, {
    position: [0.16, 0.68, -3.55],
    smooth: true,
  });

  // 3. Symmetric Left & Right: LERX, Cambered Wings, Intakes, Nacelles, Nozzles, Tail Booms & Fins
  for (const side of [-1, 1] as const) {
    // Forward curved LERX strake (blending smoothly into cockpit chine)
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 0.58,
        tipX: side * 1.24,
        rootY: 0.18,
        tipY: 0.16,
        rootLeadZ: -3.65,
        rootTrailZ: -1.10,
        tipLeadZ: -1.85,
        tipTrailZ: -0.85,
        rootThickness: 0.28,
        tipThickness: 0.16,
        camber: 0.08,
      }),
      COL_UPPER_GREY,
      { smooth: true },
    );

    // Aft LERX blending into main wing root
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 0.74,
        tipX: side * 1.66,
        rootY: 0.16,
        tipY: 0.10,
        rootLeadZ: -1.35,
        rootTrailZ: 2.85,
        tipLeadZ: -0.32,
        tipTrailZ: 2.98,
        rootThickness: 0.34,
        tipThickness: 0.22,
        camber: 0.08,
      }),
      COL_UPPER_GREY,
      { smooth: true },
    );

    // Dorsal auxiliary FOD intake louver grille on LERX
    addColoredPart(metal, new THREE.BoxGeometry(0.44, 0.04, 0.82), COL_NOZZLE, {
      position: [side * 1.05, 0.33, -0.45],
      rotation: [0.05, side * -0.14, side * -0.06],
      smooth: false,
    });

    // Main cambered swept delta-trapezoid wing (root -> wingtip)
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 1.50,
        tipX: side * 5.38,
        rootY: 0.10,
        tipY: -0.06,
        rootLeadZ: -0.30,
        rootTrailZ: 2.98,
        tipLeadZ: 2.35,
        tipTrailZ: 3.48,
        rootThickness: 0.22,
        tipThickness: 0.09,
        camber: 0.07,
      }),
      COL_UPPER_GREY,
      { smooth: true },
    );

    // Subtle tactical dark camo patch on mid-wing upper surface
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 2.05,
        tipX: side * 4.35,
        rootY: 0.175,
        tipY: 0.048,
        rootLeadZ: 0.55,
        rootTrailZ: 2.68,
        tipLeadZ: 1.95,
        tipTrailZ: 3.16,
        rootThickness: 0.03,
        tipThickness: 0.02,
        camber: 0.05,
      }),
      COL_CAMO_DARK,
      { smooth: true },
    );

    // Red wing insignia flash near outer wingtip
    addColoredPart(painted, new THREE.BoxGeometry(0.54, 0.03, 0.54), COL_RED_ACCENT, {
      position: [side * 4.46, 0.035, 2.86],
      rotation: [0, side * 0.22, side * -0.04],
      smooth: false,
    });

    // Wingtip missile launch rail + aerodynamic tip fairing
    addColoredPart(metal, new THREE.BoxGeometry(0.11, 0.11, 1.72), COL_FRAME_DARK, {
      position: [side * 5.42, -0.06, 2.95],
      smooth: false,
    });
    const railTipGeo = new THREE.ConeGeometry(0.06, 0.34, 10);
    railTipGeo.rotateX(-Math.PI / 2);
    addColoredPart(metal, railTipGeo, COL_TITANIUM, {
      position: [side * 5.42, -0.06, 1.96],
      smooth: true,
    });

    // Underwing weapons pylon stubs (adds crisp fighter silhouette)
    addColoredPart(painted, new THREE.BoxGeometry(0.09, 0.24, 1.15), COL_LOWER_GREY, {
      position: [side * 2.65, -0.14, 1.55],
      smooth: false,
    });

    // Sculpted underslung supersonic air intake duct
    addColoredPart(
      painted,
      createLoftPrism(
        [
          [side * 0.44, -0.12, -1.78],
          [side * 1.28, -0.12, -1.48],
          [side * 1.22, -0.74, -1.36],
          [side * 0.42, -0.74, -1.62],
        ],
        [
          [side * 0.40, 0.14, 1.85],
          [side * 1.26, 0.14, 1.85],
          [side * 1.18, -0.60, 1.85],
          [side * 0.40, -0.60, 1.85],
        ],
      ),
      COL_LOWER_GREY,
      { smooth: false },
    );

    // Intake lip splitter plate & dark recessed compressor mouth
    addColoredPart(painted, new THREE.BoxGeometry(0.74, 0.50, 0.18), COL_INTAKE_DARK, {
      position: [side * 0.85, -0.43, -1.56],
      rotation: [0, side * -0.18, 0],
      smooth: false,
    });

    // Smooth 20-segment rear engine nacelles
    const nacelleGeo = new THREE.CylinderGeometry(0.49, 0.56, 4.45, 20);
    nacelleGeo.rotateX(Math.PI / 2);
    addColoredPart(painted, nacelleGeo, COL_UPPER_GREY, {
      position: [side * 0.82, -0.10, 3.74],
      smooth: true,
    });

    // Brushed metallic titanium aft engine shroud collar
    const aftCollarGeo = new THREE.CylinderGeometry(0.49, 0.51, 0.48, 20);
    aftCollarGeo.rotateX(Math.PI / 2);
    addColoredPart(metal, aftCollarGeo, COL_TITANIUM, {
      position: [side * 0.82, -0.10, 5.76],
      smooth: true,
    });

    // Detailed variable turkey-feather exhaust nozzle (LatheGeometry, 20 segs)
    addColoredPart(metal, createNozzleShroud(), COL_NOZZLE, {
      position: [side * 0.82, -0.10, 5.86],
      smooth: true,
    });

    // Inner glowing bronze/titanium nozzle throat liner
    const throatGeo = new THREE.CylinderGeometry(0.32, 0.34, 0.32, 16);
    throatGeo.rotateX(Math.PI / 2);
    addColoredPart(metal, throatGeo, COL_NOZZLE_INNER, {
      position: [side * 0.82, -0.10, 6.38],
      smooth: true,
    });

    // Iconic MiG-29 dorsal tail booms extending forward from vertical fin roots
    addColoredPart(
      painted,
      createLoftPrism(
        [
          [side * 1.12, 0.42, 0.45],
          [side * 1.38, 0.42, 0.45],
          [side * 1.44, 0.14, 0.45],
          [side * 1.08, 0.14, 0.45],
        ],
        [
          [side * 1.18, 0.46, 5.65],
          [side * 1.42, 0.46, 5.65],
          [side * 1.46, 0.10, 5.65],
          [side * 1.14, 0.10, 5.65],
        ],
      ),
      COL_CAMO_DARK,
      { smooth: false },
    );

    // Twin canted outward airfoil vertical tail fins (signature Fulcrum silhouette!)
    addColoredPart(
      painted,
      createTailFin({
        baseX: side * 1.28,
        topX: side * 1.84,
        baseY: 0.22,
        topY: 2.66,
        baseLeadZ: 2.25,
        baseTrailZ: 5.58,
        topLeadZ: 4.52,
        topTrailZ: 5.78,
        baseThickness: 0.17,
        topThickness: 0.08,
      }),
      COL_UPPER_GREY,
      { smooth: true },
    );

    // Dielectric dark cap at top of each vertical fin
    addColoredPart(
      painted,
      createTailFin({
        baseX: side * 1.76,
        topX: side * 1.86,
        baseY: 2.34,
        topY: 2.69,
        baseLeadZ: 4.26,
        baseTrailZ: 5.75,
        topLeadZ: 4.56,
        topTrailZ: 5.79,
        baseThickness: 0.10,
        topThickness: 0.075,
      }),
      COL_DIELECTRIC,
      { smooth: true },
    );

    // Soviet red fin flash band
    addColoredPart(
      painted,
      createTailFin({
        baseX: side * 1.56,
        topX: side * 1.73,
        baseY: 1.54,
        topY: 2.26,
        baseLeadZ: 4.02,
        baseTrailZ: 5.58,
        topLeadZ: 4.46,
        topTrailZ: 5.69,
        baseThickness: 0.15,
        topThickness: 0.11,
      }),
      COL_RED_ACCENT,
      { smooth: true },
    );
  }

  return {
    airframeGeo: mergeColoredParts(painted),
    metalGeo: mergeColoredParts(metal),
  };
}

/** Builds a single animated wing aileron panel centered on its hinge axis. */
function buildAileronGeometry(side: -1 | 1): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  addColoredPart(
    parts,
    createSweptWingPanel({
      rootX: side * -0.92,
      tipX: side * 0.92,
      rootY: 0,
      tipY: -0.04,
      rootLeadZ: 0.0,
      rootTrailZ: 0.42,
      tipLeadZ: 0.24,
      tipTrailZ: 0.56,
      rootThickness: 0.11,
      tipThickness: 0.07,
      camber: 0.04,
    }),
    COL_CAMO_DARK,
    { smooth: true },
  );
  return mergeColoredParts(parts);
}

/** Builds twin all-moving horizontal stabilators centered on their pitch pivot axis. */
function buildStabilatorsGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  for (const side of [-1, 1] as const) {
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 1.18,
        tipX: side * 3.24,
        rootY: 0.0,
        tipY: -0.20,
        rootLeadZ: -0.88,
        rootTrailZ: 0.96,
        tipLeadZ: 0.42,
        tipTrailZ: 1.24,
        rootThickness: 0.12,
        tipThickness: 0.06,
        camber: 0.02,
      }),
      COL_CAMO_DARK,
      { smooth: true },
    );
  }
  return mergeColoredParts(parts);
}

function buildCanopyGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.56, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.56);
  geo.scale(0.84, 1.12, 2.92);
  geo.translate(0, 0.55, -2.30);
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
    const cone = new THREE.ConeGeometry(radius, length, radialSegs, 1, true);
    cone.rotateX(Math.PI / 2);
    cone.translate(side * 0.82, 0, length * 0.5);
    addColoredPart(parts, cone, 0xffffff, { smooth: true });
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
    smooth: false,
  });

  // Smooth curved canopy bow arch (torus arc)
  const archGeo = new THREE.TorusGeometry(0.92, 0.036, 8, 22, Math.PI * 0.78);
  addColoredPart(parts, archGeo, COL_FRAME_DARK, {
    position: [0, -0.02, -1.14],
    rotation: [0, 0, Math.PI * 0.11],
    scale: [1.04, 0.80, 1.0],
    smooth: true,
  });

  // Left & right cockpit canopy side sills + HUD brackets
  for (const side of [-1, 1] as const) {
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.09, 1.35), COL_FRAME_DARK, {
      position: [side * 0.86, -0.44, -0.95],
      smooth: false,
    });
    addColoredPart(parts, new THREE.BoxGeometry(0.03, 0.34, 0.04), COL_NOZZLE, {
      position: [side * 0.28, -0.28, -1.18],
      rotation: [0.35, 0, 0],
      smooth: false,
    });
  }

  // Forward nose radome visible below the glareshield
  const noseCone = new THREE.ConeGeometry(0.32, 1.95, 16);
  noseCone.rotateX(-Math.PI / 2);
  addColoredPart(parts, noseCone, COL_RADOME, {
    position: [0, -0.78, -3.15],
    scale: [1.0, 0.72, 1.0],
    smooth: true,
  });

  const frameGeo = mergeColoredParts(parts);
  const frameMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.18,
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

  // Procedural panel seams & rivet textures (graceful null in Node)
  const panelTex = createAircraftPanelTextures('jet');

  // 1. Smooth PBR painted airframe (1 draw call)
  const { airframeGeo, metalGeo } = buildAirframeAndHardware();
  const airframeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: panelTex.map,
    bumpMap: panelTex.bumpMap,
    bumpScale: 0.015,
    roughness: 0.46,
    metalness: 0.24,
  });
  const airframeMesh = new THREE.Mesh(airframeGeo, airframeMat);
  airframeMesh.castShadow = true;
  airframeMesh.receiveShadow = true;
  root.add(airframeMesh);
  geometries.push(airframeGeo);
  materials.push(airframeMat);

  // 2. Brushed metallic nozzles, pitot, rails & louvers (1 draw call)
  const metalMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.78,
  });
  const metalMesh = new THREE.Mesh(metalGeo, metalMat);
  metalMesh.castShadow = true;
  metalMesh.receiveShadow = true;
  root.add(metalMesh);
  geometries.push(metalGeo);
  materials.push(metalMat);

  // 3. Animated Control Surfaces (3 lightweight meshes sharing airframeMat)
  const leftAileronGeo = buildAileronGeometry(-1);
  const leftAileronMesh = new THREE.Mesh(leftAileronGeo, airframeMat);
  leftAileronMesh.position.set(-4.15, -0.01, 3.16);
  leftAileronMesh.castShadow = true;
  leftAileronMesh.receiveShadow = true;
  root.add(leftAileronMesh);

  const rightAileronGeo = buildAileronGeometry(1);
  const rightAileronMesh = new THREE.Mesh(rightAileronGeo, airframeMat);
  rightAileronMesh.position.set(4.15, -0.01, 3.16);
  rightAileronMesh.castShadow = true;
  rightAileronMesh.receiveShadow = true;
  root.add(rightAileronMesh);

  const stabilatorGeo = buildStabilatorsGeometry();
  const stabilatorMesh = new THREE.Mesh(stabilatorGeo, airframeMat);
  stabilatorMesh.position.set(0, -0.02, 5.14);
  stabilatorMesh.castShadow = true;
  stabilatorMesh.receiveShadow = true;
  root.add(stabilatorMesh);

  geometries.push(leftAileronGeo, rightAileronGeo, stabilatorGeo);

  // 4. Glossy teardrop bubble canopy (1 draw call)
  const canopyGeo = buildCanopyGeometry();
  const canopyMat = new THREE.MeshStandardMaterial({
    color: 0x1b4256,
    emissive: 0x06131a,
    roughness: 0.08,
    metalness: 0.22,
    transparent: true,
    opacity: 0.68,
  });
  const canopyMesh = new THREE.Mesh(canopyGeo, canopyMat);
  canopyMesh.castShadow = true;
  root.add(canopyMesh);
  geometries.push(canopyGeo);
  materials.push(canopyMat);

  // 5. Twin afterburner plumes (2 draw calls total: outer amber + inner blue-white core)
  const afterburnerGroup = new THREE.Group();
  afterburnerGroup.position.set(0, -0.10, 6.46);
  root.add(afterburnerGroup);

  const outerBurnerGeo = buildTwinAfterburnerCones(0.35, 1.0, 16);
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

  const innerBurnerGeo = buildTwinAfterburnerCones(0.20, 1.0, 14);
  const innerBurnerMat = new THREE.MeshBasicMaterial({
    color: 0xb6e8ff,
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

  // 6. Wingtip condensation ribbons (0 draw calls when level, 2 when banking)
  const ribbonMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  materials.push(ribbonMat);

  const leftRibbon = createWingtipRibbon(-5.40, -0.06, 3.65, ribbonMat);
  const rightRibbon = createWingtipRibbon(5.40, -0.06, 3.65, ribbonMat);
  root.add(leftRibbon.mesh, rightRibbon.mesh);
  geometries.push(leftRibbon.geometry, rightRibbon.geometry);

  // Pre-allocated state trackers for ribbons & control surfaces (zero per-frame GC)
  const rollHistory = new Float32Array(RIBBON_SEGMENTS + 1);
  const pitchHistory = new Float32Array(RIBBON_SEGMENTS + 1);
  const prevQuat = new THREE.Quaternion();
  const currQuat = new THREE.Quaternion();
  const deltaQuat = new THREE.Quaternion();
  let hasPrevQuat = false;
  let smoothRollRate = 0;
  let smoothPitchRate = 0;
  let ribbonOpacity = 0;
  let elapsed = 0;

  // 7. Cockpit anchor & cockpit foreground frame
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

      accX += -rHist * 0.085 * t;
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
      metalMesh.visible = !isCockpit;
      leftAileronMesh.visible = !isCockpit;
      rightAileronMesh.visible = !isCockpit;
      stabilatorMesh.visible = !isCockpit;
      canopyMesh.visible = !isCockpit;
      afterburnerGroup.visible = !isCockpit;

      // Derive singularity-free local roll & pitch angular rates from FlightState.quaternion
      currQuat.set(
        state.quaternion.x,
        state.quaternion.y,
        state.quaternion.z,
        state.quaternion.w,
      );
      if (hasPrevQuat && dt > 1e-4) {
        deltaQuat.copy(prevQuat).invert().multiply(currQuat);
        const sign = deltaQuat.w < 0 ? -1 : 1;
        const instPitchRate = (2 * sign * deltaQuat.x) / dt;
        const instRollRate = -(2 * sign * deltaQuat.z) / dt;
        const alpha = 1 - Math.exp(-12 * dt);
        smoothPitchRate += (clamp(instPitchRate, -3, 3) - smoothPitchRate) * alpha;
        smoothRollRate += (clamp(instRollRate, -4, 4) - smoothRollRate) * alpha;
      } else {
        hasPrevQuat = true;
      }
      prevQuat.copy(currQuat);

      if (!isCockpit) {
        // Animate differential ailerons & all-moving stabilators
        const aileronAngle = clamp(smoothRollRate * 0.14, -0.34, 0.34);
        leftAileronMesh.rotation.x = aileronAngle;
        rightAileronMesh.rotation.x = -aileronAngle;

        const stabAngle = clamp(-smoothPitchRate * 0.16, -0.32, 0.32);
        stabilatorMesh.rotation.x = stabAngle;

        // Update throttle-reactive afterburner cones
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

      // Shift wingtip curvature history (use sin(roll) for wrap-free 360° barrel roll trails)
      for (let i = RIBBON_SEGMENTS; i > 0; i--) {
        rollHistory[i] = rollHistory[i - 1] ?? 0;
        pitchHistory[i] = pitchHistory[i - 1] ?? 0;
      }
      rollHistory[0] = Math.sin(state.roll) + clamp(smoothRollRate * 0.25, -0.8, 0.8);
      pitchHistory[0] = state.pitch;

      const bankActivity = Math.max(Math.abs(Math.sin(state.roll)), Math.abs(smoothRollRate) * 0.32);
      const speedNorm = Math.min(1, Math.max(0, (state.speed - 45) / 65));
      const bankFactor = Math.min(1, Math.max(0, (bankActivity - 0.16) / 0.65));
      const targetOpacity =
        !isCockpit && (bankFactor > 0 || state.afterburner)
          ? Math.min(
              0.58,
              (bankFactor * 0.52 + (state.afterburner ? 0.14 : 0)) *
                (0.45 + 0.55 * speedNorm),
            )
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
      hasPrevQuat = false;
      cockpitFrame.visible = false;
      airframeMesh.visible = true;
      metalMesh.visible = true;
      leftAileronMesh.visible = true;
      rightAileronMesh.visible = true;
      stabilatorMesh.visible = true;
      canopyMesh.visible = true;
      afterburnerGroup.visible = true;
      leftRibbon.mesh.visible = false;
      rightRibbon.mesh.visible = false;

      leftAileronMesh.rotation.x = 0;
      rightAileronMesh.rotation.x = 0;
      stabilatorMesh.rotation.x = 0;

      // Subtle warm idle exhaust glow in Hangar
      const pulse = 0.92 + 0.08 * Math.sin(elapsed * 4.5);
      outerBurnerMesh.visible = true;
      innerBurnerMesh.visible = false;
      outerBurnerMesh.scale.set(0.74, 0.74, 0.62 * pulse);
      outerBurnerMat.opacity = 0.24 * pulse;
    },

    dispose(): void {
      panelTex.dispose();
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
