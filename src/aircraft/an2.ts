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

// Vintage Soviet utility livery (warm cream / olive with bold red utility trim)
const COL_CREAM = 0xebe1c8;
const COL_CREAM_SHADE = 0xd8ccb2;
const COL_OLIVE = 0x5d6d49;
const COL_OLIVE_DARK = 0x455237;
const COL_RED_ACCENT = 0xc63c2d;
const COL_STRUT = 0x3b4235;
const COL_ENGINE_DARK = 0x1e2227;
const COL_TIRE = 0x25272b;
const COL_METAL = 0xbec7ce;
const COL_EXHAUST = 0x6c5446;
const COL_BLADE = 0x2e3237;
const COL_YELLOW_TIP = 0xebb834;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Builds the iconic smooth curved radial nose cowling of the An-2 (24 radial segs). */
function createRadialCowling(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.66, 0.0),
    new THREE.Vector2(0.79, 0.06),
    new THREE.Vector2(0.87, 0.22),
    new THREE.Vector2(0.92, 0.52),
    new THREE.Vector2(0.95, 1.08),
    new THREE.Vector2(0.96, 1.62),
    new THREE.Vector2(0.92, 1.72),
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  // Rotate so y=0 is forward (-Z) and y=1.72 is aft (+Z)
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth red-painted forward cowling lip ring. */
function createCowlingLip(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.65, 0.02),
    new THREE.Vector2(0.78, 0.0),
    new THREE.Vector2(0.87, 0.10),
    new THREE.Vector2(0.90, 0.28),
    new THREE.Vector2(0.86, 0.30),
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Generates a 10-point rounded utility fuselage ring at station z. */
function an2FuselageRing(
  z: number,
  halfW: number,
  topY: number,
  midY: number,
  bellyY: number,
): Pt3[] {
  const wRoof = halfW * 0.72;
  const wBelly = halfW * 0.70;
  const shoulderY = midY + (topY - midY) * 0.76;
  const lowerY = midY + (bellyY - midY) * 0.72;
  return [
    [0, topY, z],
    [wRoof, shoulderY, z],
    [halfW, midY + 0.18, z],
    [halfW * 0.96, lowerY, z],
    [wBelly, bellyY, z],
    [0, bellyY - 0.04, z],
    [-wBelly, bellyY, z],
    [-halfW * 0.96, lowerY, z],
    [-halfW, midY + 0.18, z],
    [-wRoof, shoulderY, z],
  ];
}

function buildAirframeAndHardware(): {
  airframeGeo: THREE.BufferGeometry;
  metalGeo: THREE.BufferGeometry;
} {
  const painted: ColoredPart[] = [];
  const metal: ColoredPart[] = [];

  // 1. Smooth 24-segment Sculpted Radial Nose Cowling (z = -5.12 -> -3.40)
  addColoredPart(painted, createRadialCowling(), COL_OLIVE, {
    position: [0, 0.04, -5.04],
    smooth: true,
  });
  addColoredPart(painted, createCowlingLip(), COL_RED_ACCENT, {
    position: [0, 0.04, -5.16],
    smooth: true,
  });

  // Cowl cooling gill ring at aft edge of cowling
  const gillGeo = new THREE.CylinderGeometry(0.97, 0.94, 0.22, 24);
  gillGeo.rotateX(Math.PI / 2);
  addColoredPart(metal, gillGeo, COL_STRUT, {
    position: [0, 0.04, -3.44],
    smooth: true,
  });

  // Recessed dark engine bay face
  const engineFaceGeo = new THREE.CylinderGeometry(0.68, 0.68, 0.14, 20);
  engineFaceGeo.rotateX(Math.PI / 2);
  addColoredPart(painted, engineFaceGeo, COL_ENGINE_DARK, {
    position: [0, 0.04, -5.06],
    smooth: true,
  });

  // Central crankcase hub + 9 finned Shvetsov ASh-62 radial cylinders + pushrods
  const hubGeo = new THREE.CylinderGeometry(0.24, 0.26, 0.28, 16);
  hubGeo.rotateX(Math.PI / 2);
  addColoredPart(metal, hubGeo, COL_METAL, {
    position: [0, 0.04, -5.08],
    smooth: true,
  });
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const cylGeo = new THREE.CylinderGeometry(0.085, 0.075, 0.40, 10);
    addColoredPart(metal, cylGeo, COL_METAL, {
      position: [Math.cos(a) * 0.42, 0.04 + Math.sin(a) * 0.42, -5.04],
      rotation: [0, 0, a - Math.PI / 2],
      smooth: true,
    });
  }

  // Iconic starboard collector exhaust pipe sweeping under lower right cowl
  const exhaustGeo = new THREE.CylinderGeometry(0.075, 0.09, 1.35, 12);
  exhaustGeo.rotateX(Math.PI / 2);
  addColoredPart(metal, exhaustGeo, COL_EXHAUST, {
    position: [0.64, -0.66, -3.72],
    rotation: [-0.14, 0.12, 0],
    smooth: true,
  });

  // 2. Smooth Multi-Station Rounded Utility Fuselage (upper cream + lower olive hull)
  const upperHullStations: Pt3[][] = [
    an2FuselageRing(-3.36, 0.84, 1.32, 0.18, 0.12),
    an2FuselageRing(-2.45, 0.90, 1.44, 0.20, 0.14),
    an2FuselageRing(0.85, 0.86, 1.40, 0.18, 0.14),
    an2FuselageRing(2.85, 0.58, 1.12, 0.16, 0.12),
    an2FuselageRing(4.78, 0.26, 0.80, 0.14, 0.10),
  ];
  addColoredPart(painted, createMultiStationLoft(upperHullStations, true), COL_CREAM, {
    smooth: true,
  });

  // Lower olive belly hull
  const lowerHullStations: Pt3[][] = [
    an2FuselageRing(-3.46, 0.88, 0.20, -0.25, -0.80),
    an2FuselageRing(-2.15, 0.90, 0.22, -0.26, -0.82),
    an2FuselageRing(0.85, 0.86, 0.20, -0.24, -0.76),
    an2FuselageRing(2.85, 0.58, 0.16, -0.18, -0.54),
    an2FuselageRing(4.78, 0.26, 0.14, -0.08, -0.32),
  ];
  addColoredPart(painted, createMultiStationLoft(lowerHullStations, true), COL_OLIVE, {
    smooth: true,
  });

  // Bold red utility cheatline stripe along both fuselage flanks
  for (const side of [-1, 1] as const) {
    addColoredPart(
      painted,
      createLoftPrism(
        [
          [side * 0.91, 0.34, -3.35],
          [side * 0.91, 0.08, -3.35],
          [side * 0.83, 0.08, -3.35],
          [side * 0.83, 0.34, -3.35],
        ],
        [
          [side * 0.88, 0.32, 0.85],
          [side * 0.88, 0.08, 0.85],
          [side * 0.80, 0.08, 0.85],
          [side * 0.80, 0.32, 0.85],
        ],
      ),
      COL_RED_ACCENT,
      { smooth: false },
    );
    addColoredPart(
      painted,
      createLoftPrism(
        [
          [side * 0.88, 0.32, 0.85],
          [side * 0.88, 0.08, 0.85],
          [side * 0.80, 0.08, 0.85],
          [side * 0.80, 0.32, 0.85],
        ],
        [
          [side * 0.30, 0.28, 4.68],
          [side * 0.30, 0.10, 4.68],
          [side * 0.22, 0.10, 4.68],
          [side * 0.22, 0.28, 4.68],
        ],
      ),
      COL_RED_ACCENT,
      { smooth: false },
    );
  }

  // Olive wing-root fairing & dorsal radio antenna mast
  addColoredPart(painted, new THREE.BoxGeometry(1.78, 0.14, 1.15), COL_OLIVE_DARK, {
    position: [0, 1.44, -2.55],
    smooth: false,
  });
  addColoredPart(metal, new THREE.CylinderGeometry(0.025, 0.04, 0.72, 8), COL_STRUT, {
    position: [0, 1.72, 0.35],
    rotation: [-0.22, 0, 0],
    smooth: true,
  });

  // 3. Stacked Double Cambered Biplane Wings with Rounded Elliptical Tips
  // Upper center wing section above cabin (smooth airfoil)
  addColoredPart(
    painted,
    createSweptWingPanel({
      rootX: -1.04,
      tipX: 1.04,
      rootY: 1.74,
      tipY: 1.74,
      rootLeadZ: -2.40,
      rootTrailZ: -0.44,
      tipLeadZ: -2.40,
      tipTrailZ: -0.44,
      rootThickness: 0.26,
      tipThickness: 0.26,
      camber: 0.16,
    }),
    COL_CREAM,
    { smooth: true },
  );

  for (const side of [-1, 1] as const) {
    // Upper main wing panel (longer span +/- 5.85 m, generous camber + positive dihedral)
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 0.96,
        tipX: side * 5.85,
        rootY: 1.74,
        tipY: 1.98,
        rootLeadZ: -2.40,
        rootTrailZ: -0.50,
        tipLeadZ: -2.30,
        tipTrailZ: -0.58,
        rootThickness: 0.26,
        tipThickness: 0.19,
        camber: 0.16,
      }),
      COL_CREAM,
      { smooth: true },
    );

    // Rounded elliptical red upper wingtip (2-step smooth taper)
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 5.85,
        tipX: side * 6.38,
        rootY: 1.98,
        tipY: 2.00,
        rootLeadZ: -2.30,
        rootTrailZ: -0.58,
        tipLeadZ: -2.14,
        tipTrailZ: -0.74,
        rootThickness: 0.19,
        tipThickness: 0.12,
        camber: 0.14,
      }),
      COL_RED_ACCENT,
      { smooth: true },
    );
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 6.38,
        tipX: side * 6.68,
        rootY: 2.00,
        tipY: 2.01,
        rootLeadZ: -2.14,
        rootTrailZ: -0.74,
        tipLeadZ: -1.86,
        tipTrailZ: -1.04,
        rootThickness: 0.12,
        tipThickness: 0.05,
        camber: 0.10,
      }),
      COL_RED_ACCENT,
      { smooth: true },
    );

    // Subtle olive top-rib trim stripe on upper wing
    addColoredPart(painted, new THREE.BoxGeometry(4.45, 0.03, 0.28), COL_OLIVE, {
      position: [side * 3.35, 1.99, -0.82],
      rotation: [0, 0, side * 0.048],
      smooth: false,
    });

    // Lower staggered wing panel (span +/- 4.50 m, warm shaded cream)
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 0.78,
        tipX: side * 4.50,
        rootY: -0.44,
        tipY: -0.22,
        rootLeadZ: -1.88,
        rootTrailZ: -0.34,
        tipLeadZ: -1.80,
        tipTrailZ: -0.42,
        rootThickness: 0.22,
        tipThickness: 0.16,
        camber: 0.15,
      }),
      COL_CREAM_SHADE,
      { smooth: true },
    );

    // Rounded elliptical olive lower wingtip
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 4.50,
        tipX: side * 4.92,
        rootY: -0.22,
        tipY: -0.20,
        rootLeadZ: -1.80,
        rootTrailZ: -0.42,
        tipLeadZ: -1.66,
        tipTrailZ: -0.56,
        rootThickness: 0.16,
        tipThickness: 0.10,
        camber: 0.12,
      }),
      COL_OLIVE,
      { smooth: true },
    );
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 4.92,
        tipX: side * 5.14,
        rootY: -0.20,
        tipY: -0.19,
        rootLeadZ: -1.66,
        rootTrailZ: -0.56,
        tipLeadZ: -1.42,
        tipTrailZ: -0.82,
        rootThickness: 0.10,
        tipThickness: 0.04,
        camber: 0.08,
      }),
      COL_OLIVE,
      { smooth: true },
    );

    // 4. Streamlined Biplane Interplane I-Struts & Crossed Steel Rigging Wires
    addColoredPart(
      painted,
      createTailFin({
        baseX: side * 3.32,
        topX: side * 3.40,
        baseY: -0.28,
        topY: 1.88,
        baseLeadZ: -1.32,
        baseTrailZ: -0.96,
        topLeadZ: -1.52,
        topTrailZ: -1.14,
        baseThickness: 0.12,
        topThickness: 0.12,
      }),
      COL_STRUT,
      { smooth: true },
    );

    // Crossed stainless steel flying & landing bracing wires
    addColoredPart(metal, new THREE.CylinderGeometry(0.022, 0.022, 3.22, 6), COL_METAL, {
      position: [side * 2.10, 0.74, -1.24],
      rotation: [0, 0, side * -0.82],
      smooth: true,
    });
    addColoredPart(metal, new THREE.CylinderGeometry(0.022, 0.022, 3.22, 6), COL_METAL, {
      position: [side * 2.10, 0.74, -1.36],
      rotation: [0, 0, side * 0.82],
      smooth: true,
    });

    // Cabane struts joining upper center wing to cabin shoulder
    addColoredPart(metal, new THREE.CylinderGeometry(0.036, 0.036, 0.58, 8), COL_STRUT, {
      position: [side * 0.76, 1.52, -1.96],
      rotation: [0.22, 0, side * -0.15],
      smooth: true,
    });
    addColoredPart(metal, new THREE.CylinderGeometry(0.036, 0.036, 0.56, 8), COL_STRUT, {
      position: [side * 0.76, 1.52, -0.90],
      rotation: [-0.18, 0, side * -0.15],
      smooth: true,
    });

    // 5. Fixed Main Bush Landing Gear (Oleo struts + plump rounded bush tires + hubcaps)
    addColoredPart(metal, new THREE.CylinderGeometry(0.055, 0.065, 1.40, 10), COL_STRUT, {
      position: [side * 1.18, -1.04, -2.32],
      rotation: [0.12, 0, side * 0.44],
      smooth: true,
    });
    addColoredPart(metal, new THREE.CylinderGeometry(0.04, 0.045, 1.34, 8), COL_STRUT, {
      position: [side * 1.12, -1.06, -1.95],
      rotation: [-0.38, 0, side * 0.40],
      smooth: true,
    });

    // Rounded plump bush tire (Torus + solid inner rim)
    const tireTorus = new THREE.TorusGeometry(0.28, 0.16, 14, 22);
    tireTorus.rotateY(Math.PI / 2);
    addColoredPart(painted, tireTorus, COL_TIRE, {
      position: [side * 1.54, -1.58, -2.35],
      smooth: true,
    });
    const wheelDisc = new THREE.CylinderGeometry(0.24, 0.24, 0.24, 16);
    wheelDisc.rotateZ(Math.PI / 2);
    addColoredPart(metal, wheelDisc, COL_CREAM, {
      position: [side * 1.54, -1.58, -2.35],
      smooth: true,
    });

    // 6. Horizontal Tail Stabilizer (fixed forward section; animated elevator trails behind)
    addColoredPart(
      painted,
      createSweptWingPanel({
        rootX: side * 0.22,
        tipX: side * 2.58,
        rootY: 0.56,
        tipY: 0.56,
        rootLeadZ: 3.68,
        rootTrailZ: 4.52,
        tipLeadZ: 3.98,
        tipTrailZ: 4.52,
        rootThickness: 0.14,
        tipThickness: 0.09,
        camber: 0.04,
      }),
      COL_CREAM,
      { smooth: true },
    );
    addColoredPart(metal, new THREE.CylinderGeometry(0.028, 0.032, 1.28, 8), COL_STRUT, {
      position: [side * 0.85, 0.24, 4.18],
      rotation: [0, 0, side * -1.05],
      smooth: true,
    });
  }

  // 7. Single Tall Rounded Vertical Tail Fin (fixed forward section; animated rudder trails behind)
  addColoredPart(
    painted,
    createTailFin({
      baseX: 0,
      topX: 0,
      baseY: 0.65,
      topY: 2.86,
      baseLeadZ: 3.14,
      baseTrailZ: 4.44,
      topLeadZ: 4.04,
      topTrailZ: 4.48,
      baseThickness: 0.20,
      topThickness: 0.11,
    }),
    COL_CREAM,
    { smooth: true },
  );

  // 8. Fixed Tailwheel Strut + Rounded Tire
  addColoredPart(metal, new THREE.CylinderGeometry(0.035, 0.045, 0.56, 8), COL_STRUT, {
    position: [0, -0.45, 4.35],
    rotation: [-0.25, 0, 0],
    smooth: true,
  });
  const tailTire = new THREE.TorusGeometry(0.12, 0.07, 10, 16);
  tailTire.rotateY(Math.PI / 2);
  addColoredPart(painted, tailTire, COL_TIRE, {
    position: [0, -0.74, 4.44],
    smooth: true,
  });

  return {
    airframeGeo: mergeColoredParts(painted),
    metalGeo: mergeColoredParts(metal),
  };
}

/** Builds an animated upper-wing aileron for the An-2 centered on its hinge axis. */
function buildAn2AileronGeometry(side: -1 | 1): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  addColoredPart(
    parts,
    createSweptWingPanel({
      rootX: side * -1.15,
      tipX: side * 1.15,
      rootY: 0,
      tipY: 0.06,
      rootLeadZ: 0.0,
      rootTrailZ: 0.36,
      tipLeadZ: 0.0,
      tipTrailZ: 0.32,
      rootThickness: 0.12,
      tipThickness: 0.09,
      camber: 0.06,
    }),
    COL_OLIVE,
    { smooth: true },
  );
  return mergeColoredParts(parts);
}

/** Builds the animated horizontal elevator bar centered on its hinge axis at z = 4.52. */
function buildAn2ElevatorGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  for (const side of [-1, 1] as const) {
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 0.26,
        tipX: side * 2.52,
        rootY: 0,
        tipY: 0,
        rootLeadZ: 0.0,
        rootTrailZ: 0.44,
        tipLeadZ: 0.0,
        tipTrailZ: 0.36,
        rootThickness: 0.10,
        tipThickness: 0.07,
        camber: 0.02,
      }),
      COL_CREAM_SHADE,
      { smooth: true },
    );
  }
  return mergeColoredParts(parts);
}

/** Builds the animated red rudder panel centered on its hinge axis at z = 4.46. */
function buildAn2RudderGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  addColoredPart(
    parts,
    createTailFin({
      baseX: 0,
      topX: 0,
      baseY: 0.72,
      topY: 2.80,
      baseLeadZ: 0.0,
      baseTrailZ: 0.74,
      topLeadZ: 0.02,
      topTrailZ: 0.70,
      baseThickness: 0.16,
      topThickness: 0.09,
    }),
    COL_RED_ACCENT,
    { smooth: true },
  );
  return mergeColoredParts(parts);
}

function buildWindshieldGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  // Forward stepped greenhouse windshield
  addColoredPart(parts, new THREE.BoxGeometry(1.48, 0.62, 0.12), 0xffffff, {
    position: [0, 1.04, -3.22],
    rotation: [-0.30, 0, 0],
    smooth: false,
  });

  // Left & right cockpit side windows + 4 iconic An-2 circular cabin portholes
  for (const side of [-1, 1] as const) {
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.48, 1.12), 0xffffff, {
      position: [side * 0.85, 0.96, -2.55],
      smooth: false,
    });
    for (let i = 0; i < 4; i++) {
      const porthole = new THREE.CylinderGeometry(0.20, 0.20, 0.10, 16);
      porthole.rotateZ(Math.PI / 2);
      addColoredPart(parts, porthole, 0xffffff, {
        position: [side * 0.86, 0.82, -1.25 + i * 0.68],
        smooth: true,
      });
    }
  }

  return mergeColoredParts(parts);
}

function buildPropellerBladesGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  // Smooth curved brushed-aluminum spinner cone (LatheGeometry, 20 segs, bottom -> top for outward normals)
  const spinnerPts: THREE.Vector2[] = [
    new THREE.Vector2(0.25, 0.0),
    new THREE.Vector2(0.20, 0.24),
    new THREE.Vector2(0.11, 0.44),
    new THREE.Vector2(0.01, 0.56),
  ];
  const spinnerGeo = new THREE.LatheGeometry(spinnerPts, 20);
  spinnerGeo.rotateX(-Math.PI / 2);
  addColoredPart(parts, spinnerGeo, COL_METAL, {
    position: [0, 0, 0.02],
    smooth: true,
  });

  // 4 sculpted broad Soviet radial propeller blades with yellow safety tips
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    addColoredPart(parts, new THREE.BoxGeometry(0.23, 1.28, 0.048), COL_BLADE, {
      position: [cosA * 0.78, sinA * 0.78, -0.02],
      rotation: [0, 0.24, angle - Math.PI / 2],
      smooth: false,
    });

    addColoredPart(parts, new THREE.BoxGeometry(0.20, 0.24, 0.05), COL_YELLOW_TIP, {
      position: [cosA * 1.48, sinA * 1.48, -0.02],
      rotation: [0, 0.24, angle - Math.PI / 2],
      smooth: false,
    });
  }

  return mergeColoredParts(parts);
}

/**
 * Builds a procedural, texture-free translucent propeller blur disc using
 * radial vertex-colored wedges and a subtle yellow outer tip band.
 */
function buildPropBlurDiscGeometry(
  outerRadius: number,
  innerRadius: number,
  segments = 40,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];

  const innerRingR = outerRadius * 0.88;
  const colDark = new THREE.Color(0x2a2d32);
  const colLight = new THREE.Color(0xd8dfe6);
  const colTip = new THREE.Color(0xf2c54b);

  const pushTri = (
    x0: number,
    y0: number,
    c0: THREE.Color,
    x1: number,
    y1: number,
    c1: THREE.Color,
    x2: number,
    y2: number,
    c2: THREE.Color,
  ): void => {
    positions.push(x0, y0, 0, x1, y1, 0, x2, y2, 0);
    colors.push(c0.r, c0.g, c0.b, c1.r, c1.g, c1.b, c2.r, c2.g, c2.b);
  };

  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const wedge = i % 10;
    const bladeShade = wedge === 0 || wedge === 1 ? colDark : colLight;

    pushTri(
      c0 * innerRadius,
      s0 * innerRadius,
      bladeShade,
      c0 * innerRingR,
      s0 * innerRingR,
      bladeShade,
      c1 * innerRingR,
      s1 * innerRingR,
      bladeShade,
    );
    pushTri(
      c0 * innerRadius,
      s0 * innerRadius,
      bladeShade,
      c1 * innerRingR,
      s1 * innerRingR,
      bladeShade,
      c1 * innerRadius,
      s1 * innerRadius,
      bladeShade,
    );

    pushTri(
      c0 * innerRingR,
      s0 * innerRingR,
      colTip,
      c0 * outerRadius,
      s0 * outerRadius,
      colTip,
      c1 * outerRadius,
      s1 * outerRadius,
      colTip,
    );
    pushTri(
      c0 * innerRingR,
      s0 * innerRingR,
      colTip,
      c1 * outerRadius,
      s1 * outerRadius,
      colTip,
      c1 * innerRingR,
      s1 * innerRingR,
      colTip,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function buildCockpitFrameGroup(): {
  group: THREE.Group;
  propRimMesh: THREE.Mesh;
  propRimMat: THREE.MeshBasicMaterial;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
} {
  const group = new THREE.Group();
  const parts: ColoredPart[] = [];

  // Smooth rounded olive radial nose cowling top visible ahead of windshield
  const cowlTopGeo = new THREE.CylinderGeometry(
    0.74,
    0.68,
    1.85,
    20,
    1,
    false,
    Math.PI * 0.55,
    Math.PI * 0.9,
  );
  cowlTopGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, cowlTopGeo, COL_OLIVE, {
    position: [0, -1.04, -2.05],
    smooth: true,
  });

  // Red nose band on foreground cowling
  const cowlBandGeo = new THREE.CylinderGeometry(
    0.70,
    0.64,
    0.26,
    20,
    1,
    false,
    Math.PI * 0.55,
    Math.PI * 0.9,
  );
  cowlBandGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, cowlBandGeo, COL_RED_ACCENT, {
    position: [0, -1.04, -2.88],
    smooth: true,
  });

  // Top greenhouse windshield header bar (cream interior trim)
  addColoredPart(parts, new THREE.BoxGeometry(2.1, 0.1, 0.12), COL_CREAM_SHADE, {
    position: [0, 0.68, -1.12],
    smooth: false,
  });

  // Lower dashboard coaming
  addColoredPart(parts, new THREE.BoxGeometry(1.9, 0.22, 0.35), COL_STRUT, {
    position: [0, -0.62, -1.08],
    smooth: false,
  });

  // Center thin windshield mullion post
  addColoredPart(parts, new THREE.BoxGeometry(0.035, 1.3, 0.06), COL_STRUT, {
    position: [0, 0.04, -1.16],
    rotation: [-0.22, 0, 0],
    smooth: false,
  });

  // Left & right angled windshield side posts + outer biplane wing/strut hints
  for (const side of [-1, 1] as const) {
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 1.38, 0.1), COL_STRUT, {
      position: [side * 0.95, 0.02, -1.08],
      rotation: [-0.18, 0, side * 0.14],
      smooth: false,
    });
    addColoredPart(parts, new THREE.BoxGeometry(0.95, 0.14, 0.6), COL_CREAM, {
      position: [side * 1.48, 0.76, -1.55],
      smooth: false,
    });
    addColoredPart(parts, new THREE.BoxGeometry(0.09, 1.6, 0.14), COL_STRUT, {
      position: [side * 2.15, -0.05, -1.85],
      smooth: false,
    });
  }

  const frameGeo = mergeColoredParts(parts);
  const frameMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.65,
    metalness: 0.12,
  });
  const frameMesh = new THREE.Mesh(frameGeo, frameMat);
  group.add(frameMesh);

  // Spinning translucent propeller rim visible ahead of the nose cowling
  const propRimGeo = buildPropBlurDiscGeometry(1.32, 0.72, 32);
  const propRimMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const propRimMesh = new THREE.Mesh(propRimGeo, propRimMat);
  propRimMesh.position.set(0, -0.64, -3.08);
  group.add(propRimMesh);

  group.visible = false;
  return {
    group,
    propRimMesh,
    propRimMat,
    geometries: [frameGeo, propRimGeo],
    materials: [frameMat, propRimMat],
  };
}

export function createAn2Visual(): AircraftVisual {
  const root = new THREE.Group();
  root.name = 'aircraft-an2';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // Procedural doped-fabric rib & vintage panel textures (graceful null in Node)
  const panelTex = createAircraftPanelTextures('fabric');

  // 1. Smooth PBR vintage biplane airframe (1 draw call)
  const { airframeGeo, metalGeo } = buildAirframeAndHardware();
  const airframeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: panelTex.map,
    bumpMap: panelTex.bumpMap,
    bumpScale: 0.022,
    roughness: 0.56,
    metalness: 0.12,
  });
  const airframeMesh = new THREE.Mesh(airframeGeo, airframeMat);
  airframeMesh.castShadow = true;
  airframeMesh.receiveShadow = true;
  root.add(airframeMesh);
  geometries.push(airframeGeo);
  materials.push(airframeMat);

  // 2. Metallic radial engine cylinders, exhaust, bracing wires & gear (1 draw call)
  const metalMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.32,
    metalness: 0.74,
  });
  const metalMesh = new THREE.Mesh(metalGeo, metalMat);
  metalMesh.castShadow = true;
  metalMesh.receiveShadow = true;
  root.add(metalMesh);
  geometries.push(metalGeo);
  materials.push(metalMat);

  // 3. Animated Control Surfaces (4 lightweight meshes sharing airframeMat)
  const leftAileronGeo = buildAn2AileronGeometry(-1);
  const leftAileronMesh = new THREE.Mesh(leftAileronGeo, airframeMat);
  leftAileronMesh.position.set(-4.55, 1.92, -0.58);
  leftAileronMesh.castShadow = true;
  leftAileronMesh.receiveShadow = true;
  root.add(leftAileronMesh);

  const rightAileronGeo = buildAn2AileronGeometry(1);
  const rightAileronMesh = new THREE.Mesh(rightAileronGeo, airframeMat);
  rightAileronMesh.position.set(4.55, 1.92, -0.58);
  rightAileronMesh.castShadow = true;
  rightAileronMesh.receiveShadow = true;
  root.add(rightAileronMesh);

  const elevatorGeo = buildAn2ElevatorGeometry();
  const elevatorMesh = new THREE.Mesh(elevatorGeo, airframeMat);
  elevatorMesh.position.set(0, 0.56, 4.52);
  elevatorMesh.castShadow = true;
  elevatorMesh.receiveShadow = true;
  root.add(elevatorMesh);

  const rudderGeo = buildAn2RudderGeometry();
  const rudderMesh = new THREE.Mesh(rudderGeo, airframeMat);
  rudderMesh.position.set(0, 0, 4.46);
  rudderMesh.castShadow = true;
  rudderMesh.receiveShadow = true;
  root.add(rudderMesh);

  geometries.push(leftAileronGeo, rightAileronGeo, elevatorGeo, rudderGeo);

  // 4. Glossy greenhouse cockpit & cabin windows (1 draw call)
  const glassGeo = buildWindshieldGeometry();
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x1e333c,
    emissive: 0x060c10,
    roughness: 0.10,
    metalness: 0.18,
    transparent: true,
    opacity: 0.72,
  });
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.castShadow = true;
  root.add(glassMesh);
  geometries.push(glassGeo);
  materials.push(glassMat);

  // 5. Spinning 4-blade radial propeller + translucent blur disc (2 draw calls)
  const propPivot = new THREE.Group();
  propPivot.position.set(0, 0.04, -5.24);
  root.add(propPivot);

  const bladesGeo = buildPropellerBladesGeometry();
  const bladesMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.38,
    metalness: 0.42,
  });
  const bladesMesh = new THREE.Mesh(bladesGeo, bladesMat);
  bladesMesh.castShadow = true;
  propPivot.add(bladesMesh);

  const blurGeo = buildPropBlurDiscGeometry(1.62, 0.24, 40);
  const blurMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const blurMesh = new THREE.Mesh(blurGeo, blurMat);
  blurMesh.position.set(0, 0, -0.04);
  propPivot.add(blurMesh);

  geometries.push(bladesGeo, blurGeo);
  materials.push(bladesMat, blurMat);

  // 6. Cockpit anchor & cockpit foreground frame
  const cockpitAnchor = new THREE.Object3D();
  cockpitAnchor.name = 'an2-cockpit-anchor';
  cockpitAnchor.position.set(0, 1.02, -2.55);
  root.add(cockpitAnchor);

  const cockpitBuilt = buildCockpitFrameGroup();
  const cockpitFrame = cockpitBuilt.group;
  cockpitAnchor.add(cockpitFrame);
  geometries.push(...cockpitBuilt.geometries);
  materials.push(...cockpitBuilt.materials);

  // Pre-allocated angular velocity trackers for animated control surfaces
  const prevQuat = new THREE.Quaternion();
  const currQuat = new THREE.Quaternion();
  const deltaQuat = new THREE.Quaternion();
  let hasPrevQuat = false;
  let smoothRollRate = 0;
  let smoothPitchRate = 0;
  let smoothYawRate = 0;
  let propAngle = 0;

  return {
    id: 'an2',
    root,
    cockpitAnchor,
    cockpitFrame,

    update(dt: number, state: Readonly<FlightState>, isCockpit: boolean): void {
      const omega = 18 + state.throttle * 28;
      propAngle = (propAngle + omega * dt) % (Math.PI * 2);

      cockpitFrame.visible = isCockpit;
      airframeMesh.visible = !isCockpit;
      metalMesh.visible = !isCockpit;
      leftAileronMesh.visible = !isCockpit;
      rightAileronMesh.visible = !isCockpit;
      elevatorMesh.visible = !isCockpit;
      rudderMesh.visible = !isCockpit;
      glassMesh.visible = !isCockpit;
      propPivot.visible = !isCockpit;

      // Derive singularity-free local angular rates for ailerons, elevator & rudder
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
        const instYawRate = -(2 * sign * deltaQuat.y) / dt;
        const instRollRate = -(2 * sign * deltaQuat.z) / dt;
        const alpha = 1 - Math.exp(-10 * dt);
        smoothPitchRate += (clamp(instPitchRate, -2.5, 2.5) - smoothPitchRate) * alpha;
        smoothYawRate += (clamp(instYawRate, -2.0, 2.0) - smoothYawRate) * alpha;
        smoothRollRate += (clamp(instRollRate, -3.0, 3.0) - smoothRollRate) * alpha;
      } else {
        hasPrevQuat = true;
      }
      prevQuat.copy(currQuat);

      if (isCockpit) {
        cockpitBuilt.propRimMesh.rotation.z = propAngle * 1.15;
        cockpitBuilt.propRimMat.opacity = 0.16 + state.throttle * 0.16;
      } else {
        bladesMesh.rotation.z = propAngle;
        blurMesh.rotation.z = propAngle * 1.37;
        blurMat.opacity = 0.2 + state.throttle * 0.22;

        // Animate control surfaces smoothly
        const aileronAngle = clamp(smoothRollRate * 0.18, -0.36, 0.36);
        leftAileronMesh.rotation.x = aileronAngle;
        rightAileronMesh.rotation.x = -aileronAngle;

        elevatorMesh.rotation.x = clamp(-smoothPitchRate * 0.22, -0.36, 0.36);
        rudderMesh.rotation.y = clamp(-smoothYawRate * 0.28, -0.38, 0.38);
      }
    },

    updateHangar(dt: number): void {
      propAngle = (propAngle + 9.5 * dt) % (Math.PI * 2);
      hasPrevQuat = false;

      cockpitFrame.visible = false;
      airframeMesh.visible = true;
      metalMesh.visible = true;
      leftAileronMesh.visible = true;
      rightAileronMesh.visible = true;
      elevatorMesh.visible = true;
      rudderMesh.visible = true;
      glassMesh.visible = true;
      propPivot.visible = true;

      leftAileronMesh.rotation.x = 0;
      rightAileronMesh.rotation.x = 0;
      elevatorMesh.rotation.x = 0;
      rudderMesh.rotation.y = 0;

      bladesMesh.rotation.z = propAngle;
      blurMesh.rotation.z = propAngle * 1.25;
      blurMat.opacity = 0.14;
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
