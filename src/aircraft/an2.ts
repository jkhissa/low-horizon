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

// Vintage Soviet utility livery (warm cream / olive with bold red accent)
const COL_CREAM = 0xe8dec3;
const COL_CREAM_SHADE = 0xd6cab0;
const COL_OLIVE = 0x5d6c49;
const COL_OLIVE_DARK = 0x455137;
const COL_RED_ACCENT = 0xc43b2c;
const COL_STRUT = 0x3b4235;
const COL_ENGINE_DARK = 0x22262b;
const COL_TIRE = 0x25272b;
const COL_METAL = 0xb5bec4;
const COL_BLADE = 0x2e3237;
const COL_YELLOW_TIP = 0xebb834;

function buildAirframeGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  // 1. Rounded Radial Nose Cowling (iconic chunky An-2 snout, tapering gently forward)
  const cowlGeo = new THREE.CylinderGeometry(0.92, 0.84, 1.55, 12);
  cowlGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, cowlGeo, COL_OLIVE, {
    position: [0, 0.04, -4.18],
  });

  // Front rounded cowling lip ring (red utility trim)
  const cowlLipGeo = new THREE.CylinderGeometry(0.85, 0.74, 0.34, 12);
  cowlLipGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, cowlLipGeo, COL_RED_ACCENT, {
    position: [0, 0.04, -5.02],
  });

  // Recessed dark radial engine cylinder face
  const engineFaceGeo = new THREE.CylinderGeometry(0.66, 0.66, 0.14, 12);
  engineFaceGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, engineFaceGeo, COL_ENGINE_DARK, {
    position: [0, 0.04, -5.12],
  });

  // Stylized radial cooling cylinders inside cowl mouth
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    addColoredPart(parts, new THREE.BoxGeometry(0.14, 0.36, 0.18), COL_METAL, {
      position: [Math.cos(a) * 0.42, 0.04 + Math.sin(a) * 0.42, -5.1],
      rotation: [0, 0, a - Math.PI / 2],
    });
  }

  // 2. Stepped Greenhouse Cabin & Boxy Utility Fuselage
  // Upper cream cabin hull
  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.78, 1.38, -3.15],
        [0.78, 1.38, -3.15],
        [0.88, 0.18, -3.35],
        [-0.88, 0.18, -3.35],
      ],
      [
        [-0.76, 1.36, 0.85],
        [0.76, 1.36, 0.85],
        [0.84, 0.16, 0.85],
        [-0.84, 0.16, 0.85],
      ],
    ),
    COL_CREAM,
  );

  // Lower olive belly under cabin
  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.88, 0.18, -3.45],
        [0.88, 0.18, -3.45],
        [0.72, -0.78, -3.35],
        [-0.72, -0.78, -3.35],
      ],
      [
        [-0.84, 0.16, 0.85],
        [0.84, 0.16, 0.85],
        [0.66, -0.74, 0.85],
        [-0.66, -0.74, 0.85],
      ],
    ),
    COL_OLIVE,
  );

  // Tapered aft fuselage (cream upper + olive lower)
  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.76, 1.36, 0.85],
        [0.76, 1.36, 0.85],
        [0.84, 0.16, 0.85],
        [-0.84, 0.16, 0.85],
      ],
      [
        [-0.24, 0.78, 4.75],
        [0.24, 0.78, 4.75],
        [0.28, 0.12, 4.75],
        [-0.28, 0.12, 4.75],
      ],
    ),
    COL_CREAM,
  );

  addColoredPart(
    parts,
    createLoftPrism(
      [
        [-0.84, 0.16, 0.85],
        [0.84, 0.16, 0.85],
        [0.66, -0.74, 0.85],
        [-0.66, -0.74, 0.85],
      ],
      [
        [-0.28, 0.12, 4.75],
        [0.28, 0.12, 4.75],
        [0.18, -0.32, 4.75],
        [-0.18, -0.32, 4.75],
      ],
    ),
    COL_OLIVE,
  );

  // Bold red utility cheatline stripe along both fuselage flanks
  for (const side of [-1, 1] as const) {
    addColoredPart(
      parts,
      createLoftPrism(
        [
          [side * 0.89, 0.34, -3.35],
          [side * 0.89, 0.08, -3.35],
          [side * 0.82, 0.08, -3.35],
          [side * 0.82, 0.34, -3.35],
        ],
        [
          [side * 0.86, 0.32, 0.85],
          [side * 0.86, 0.08, 0.85],
          [side * 0.78, 0.08, 0.85],
          [side * 0.78, 0.32, 0.85],
        ],
      ),
      COL_RED_ACCENT,
    );
    addColoredPart(
      parts,
      createLoftPrism(
        [
          [side * 0.86, 0.32, 0.85],
          [side * 0.86, 0.08, 0.85],
          [side * 0.78, 0.08, 0.85],
          [side * 0.78, 0.32, 0.85],
        ],
        [
          [side * 0.3, 0.3, 4.65],
          [side * 0.3, 0.1, 4.65],
          [side * 0.22, 0.1, 4.65],
          [side * 0.22, 0.3, 4.65],
        ],
      ),
      COL_RED_ACCENT,
    );
  }

  // 3. Stacked Double Wings (Iconic Biplane Silhouette!)
  // Upper center wing section above cabin
  addColoredPart(parts, new THREE.BoxGeometry(2.1, 0.24, 1.92), COL_CREAM, {
    position: [0, 1.72, -1.42],
  });

  for (const side of [-1, 1] as const) {
    // Upper main wing panel (longer span: +/- 6.55 m, subtle positive dihedral)
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 0.95,
        tipX: side * 5.85,
        rootY: 1.72,
        tipY: 1.96,
        rootLeadZ: -2.38,
        rootTrailZ: -0.46,
        tipLeadZ: -2.28,
        tipTrailZ: -0.56,
        rootThickness: 0.24,
        tipThickness: 0.18,
      }),
      COL_CREAM,
    );

    // Upper wing rounded red wingtip cap
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 5.85,
        tipX: side * 6.55,
        rootY: 1.96,
        tipY: 1.99,
        rootLeadZ: -2.28,
        rootTrailZ: -0.56,
        tipLeadZ: -2.02,
        tipTrailZ: -0.82,
        rootThickness: 0.18,
        tipThickness: 0.09,
      }),
      COL_RED_ACCENT,
    );

    // Subtle olive top-rib trim stripe on upper wing
    addColoredPart(parts, new THREE.BoxGeometry(4.4, 0.03, 0.28), COL_OLIVE, {
      position: [side * 3.35, 1.95, -0.78],
      rotation: [0, 0, side * 0.048],
    });

    // Lower wing panel (shorter span: +/- 5.05 m, classic staggered lower wing)
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 0.76,
        tipX: side * 4.5,
        rootY: -0.44,
        tipY: -0.22,
        rootLeadZ: -1.88,
        rootTrailZ: -0.34,
        tipLeadZ: -1.8,
        tipTrailZ: -0.42,
        rootThickness: 0.21,
        tipThickness: 0.16,
      }),
      COL_CREAM_SHADE,
    );

    // Lower wing olive/red tip cap
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 4.5,
        tipX: side * 5.05,
        rootY: -0.22,
        tipY: -0.19,
        rootLeadZ: -1.8,
        rootTrailZ: -0.42,
        tipLeadZ: -1.58,
        tipTrailZ: -0.64,
        rootThickness: 0.16,
        tipThickness: 0.08,
      }),
      COL_OLIVE,
    );

    // 4. Interplane I-Struts (prominent, unmistakable biplane rigging)
    addColoredPart(parts, new THREE.BoxGeometry(0.11, 2.18, 0.34), COL_STRUT, {
      position: [side * 3.35, 0.78, -1.26],
      rotation: [0.1, 0, side * -0.04],
    });

    // Diagonal rigging brace wire / cross-strut between lower root and upper strut
    addColoredPart(parts, new THREE.BoxGeometry(0.06, 3.15, 0.06), COL_STRUT, {
      position: [side * 2.1, 0.72, -1.28],
      rotation: [0, 0, side * -0.82],
    });

    // Central cabane struts joining upper wing to forward cabin roof
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.56, 0.1), COL_STRUT, {
      position: [side * 0.74, 1.5, -1.95],
      rotation: [0.22, 0, side * -0.15],
    });
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.54, 0.1), COL_STRUT, {
      position: [side * 0.74, 1.5, -0.9],
      rotation: [-0.18, 0, side * -0.15],
    });

    // 5. Fixed Main Landing Gear (V-struts + chunky bush tires)
    // Main oleo leg
    addColoredPart(parts, new THREE.BoxGeometry(0.12, 1.38, 0.16), COL_STRUT, {
      position: [side * 1.18, -1.04, -2.32],
      rotation: [0.12, 0, side * 0.44],
    });
    // Rear drag brace
    addColoredPart(parts, new THREE.BoxGeometry(0.09, 1.32, 0.1), COL_STRUT, {
      position: [side * 1.12, -1.06, -1.95],
      rotation: [-0.38, 0, side * 0.4],
    });
    // Fat bush tire
    const tireGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.32, 12);
    tireGeo.rotateZ(Math.PI / 2);
    addColoredPart(parts, tireGeo, COL_TIRE, {
      position: [side * 1.52, -1.58, -2.35],
    });
    // Wheel hubcap
    const hubGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.35, 8);
    hubGeo.rotateZ(Math.PI / 2);
    addColoredPart(parts, hubGeo, COL_CREAM, {
      position: [side * 1.52, -1.58, -2.35],
    });

    // 6. Horizontal Tail Stabilizer + Under-Tail Support Strut
    addColoredPart(
      parts,
      createSweptWingPanel({
        rootX: side * 0.22,
        tipX: side * 2.58,
        rootY: 0.56,
        tipY: 0.56,
        rootLeadZ: 3.72,
        rootTrailZ: 4.92,
        tipLeadZ: 4.02,
        tipTrailZ: 4.86,
        rootThickness: 0.14,
        tipThickness: 0.08,
      }),
      COL_CREAM,
    );
    addColoredPart(parts, new THREE.BoxGeometry(0.06, 1.25, 0.07), COL_STRUT, {
      position: [side * 0.85, 0.24, 4.25],
      rotation: [0, 0, side * -1.05],
    });
  }

  // 7. Single Tall Rounded Vertical Tail Fin & Rudder
  addColoredPart(
    parts,
    createTailFin({
      baseX: 0,
      topX: 0,
      baseY: 0.65,
      topY: 2.82,
      baseLeadZ: 3.18,
      baseTrailZ: 5.05,
      topLeadZ: 4.08,
      topTrailZ: 5.1,
      baseThickness: 0.2,
      topThickness: 0.1,
    }),
    COL_CREAM,
  );
  // Bold red rudder accent panel
  addColoredPart(
    parts,
    createTailFin({
      baseX: 0,
      topX: 0,
      baseY: 0.82,
      topY: 2.66,
      baseLeadZ: 4.35,
      baseTrailZ: 5.14,
      topLeadZ: 4.5,
      topTrailZ: 5.16,
      baseThickness: 0.18,
      topThickness: 0.11,
    }),
    COL_RED_ACCENT,
  );

  // 8. Fixed Tailwheel Strut + Tire
  addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.55, 0.1), COL_STRUT, {
    position: [0, -0.45, 4.35],
    rotation: [-0.25, 0, 0],
  });
  const tailWheelGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.14, 10);
  tailWheelGeo.rotateZ(Math.PI / 2);
  addColoredPart(parts, tailWheelGeo, COL_TIRE, {
    position: [0, -0.74, 4.44],
  });

  // Olive wing-root fairing detail
  addColoredPart(parts, new THREE.BoxGeometry(1.78, 0.12, 1.15), COL_OLIVE_DARK, {
    position: [0, 1.4, -2.55],
  });

  return mergeColoredParts(parts);
}

function buildWindshieldGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  // Forward greenhouse windshield (sits cleanly over stepped nose-to-cabin transition)
  addColoredPart(parts, new THREE.BoxGeometry(1.44, 0.62, 0.12), 0xffffff, {
    position: [0, 1.02, -3.22],
    rotation: [-0.32, 0, 0],
  });

  // Left & right cockpit side windows + cabin porthole strip
  for (const side of [-1, 1] as const) {
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.48, 1.1), 0xffffff, {
      position: [side * 0.81, 0.96, -2.55],
    });
    // Row of 3 circular-ish cabin side windows
    for (let i = 0; i < 3; i++) {
      addColoredPart(parts, new THREE.BoxGeometry(0.08, 0.34, 0.44), 0xffffff, {
        position: [side * 0.82, 0.82, -1.15 + i * 0.82],
      });
    }
  }

  return mergeColoredParts(parts);
}

function buildPropellerBladesGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  // Brushed aluminum spinner cone pointing along -Z
  const spinnerGeo = new THREE.ConeGeometry(0.24, 0.52, 8);
  spinnerGeo.rotateX(-Math.PI / 2);
  addColoredPart(parts, spinnerGeo, COL_METAL, {
    position: [0, 0, -0.22],
  });

  // 4 broad Soviet radial propeller blades with yellow warning tips
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    addColoredPart(parts, new THREE.BoxGeometry(0.22, 1.28, 0.05), COL_BLADE, {
      position: [cosA * 0.78, sinA * 0.78, -0.02],
      rotation: [0, 0.22, angle - Math.PI / 2],
    });

    addColoredPart(parts, new THREE.BoxGeometry(0.2, 0.22, 0.052), COL_YELLOW_TIP, {
      position: [cosA * 1.48, sinA * 1.48, -0.02],
      rotation: [0, 0.22, angle - Math.PI / 2],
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
  segments = 32,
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

    // 4-blade strobe-like motion blur pattern baked into vertex colors
    const wedge = i % 8;
    const bladeShade = wedge === 0 || wedge === 1 ? colDark : colLight;

    // Inner swept disc ring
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

    // Yellow tip blur band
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

  // Rounded olive radial nose cowling top visible ahead of the windshield
  // (theta centered at PI maps to +Y top arch after rotateX(+PI/2))
  const cowlTopGeo = new THREE.CylinderGeometry(0.74, 0.68, 1.85, 10, 1, false, Math.PI * 0.55, Math.PI * 0.9);
  cowlTopGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, cowlTopGeo, COL_OLIVE, {
    position: [0, -1.04, -2.05],
  });

  // Red nose band on foreground cowling
  const cowlBandGeo = new THREE.CylinderGeometry(0.7, 0.64, 0.25, 10, 1, false, Math.PI * 0.55, Math.PI * 0.9);
  cowlBandGeo.rotateX(Math.PI / 2);
  addColoredPart(parts, cowlBandGeo, COL_RED_ACCENT, {
    position: [0, -1.04, -2.88],
  });

  // Top greenhouse windshield header bar (cream interior trim)
  addColoredPart(parts, new THREE.BoxGeometry(2.1, 0.1, 0.12), COL_CREAM_SHADE, {
    position: [0, 0.68, -1.12],
  });

  // Lower dashboard coaming
  addColoredPart(parts, new THREE.BoxGeometry(1.9, 0.22, 0.35), COL_STRUT, {
    position: [0, -0.62, -1.08],
  });

  // Center thin windshield mullion post
  addColoredPart(parts, new THREE.BoxGeometry(0.035, 1.3, 0.06), COL_STRUT, {
    position: [0, 0.04, -1.16],
    rotation: [-0.22, 0, 0],
  });

  // Left & right angled windshield side posts + outer biplane wing/strut edge hints
  for (const side of [-1, 1] as const) {
    addColoredPart(parts, new THREE.BoxGeometry(0.08, 1.38, 0.1), COL_STRUT, {
      position: [side * 0.95, 0.02, -1.08],
      rotation: [-0.18, 0, side * 0.14],
    });
    // Hint of upper biplane wing overhang at far top corners
    addColoredPart(parts, new THREE.BoxGeometry(0.95, 0.14, 0.6), COL_CREAM, {
      position: [side * 1.48, 0.76, -1.55],
    });
    // Outer interplane strut silhouette visible at far peripheral edge
    addColoredPart(parts, new THREE.BoxGeometry(0.09, 1.6, 0.14), COL_STRUT, {
      position: [side * 2.15, -0.05, -1.85],
    });
  }

  const frameGeo = mergeColoredParts(parts);
  const frameMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const frameMesh = new THREE.Mesh(frameGeo, frameMat);
  group.add(frameMesh);

  // Spinning translucent propeller rim visible ahead of the nose cowling
  const propRimGeo = buildPropBlurDiscGeometry(1.32, 0.72, 28);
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

  // 1. Opaque biplane airframe (1 draw call)
  const airframeGeo = buildAirframeGeometry();
  const airframeMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const airframeMesh = new THREE.Mesh(airframeGeo, airframeMat);
  root.add(airframeMesh);
  geometries.push(airframeGeo);
  materials.push(airframeMat);

  // 2. Greenhouse cockpit & cabin windows (1 draw call)
  const glassGeo = buildWindshieldGeometry();
  const glassMat = new THREE.MeshPhongMaterial({
    color: 0x22353d,
    emissive: 0x070d10,
    specular: 0xbfd4dc,
    shininess: 80,
    transparent: true,
    opacity: 0.72,
  });
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  root.add(glassMesh);
  geometries.push(glassGeo);
  materials.push(glassMat);

  // 3. Spinning 4-blade radial propeller + translucent blur disc (2 draw calls)
  const propPivot = new THREE.Group();
  propPivot.position.set(0, 0.04, -5.24);
  root.add(propPivot);

  const bladesGeo = buildPropellerBladesGeometry();
  const bladesMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const bladesMesh = new THREE.Mesh(bladesGeo, bladesMat);
  propPivot.add(bladesMesh);

  const blurGeo = buildPropBlurDiscGeometry(1.62, 0.24, 32);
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

  // 4. Cockpit anchor & cockpit foreground frame
  const cockpitAnchor = new THREE.Object3D();
  cockpitAnchor.name = 'an2-cockpit-anchor';
  cockpitAnchor.position.set(0, 1.02, -2.55);
  root.add(cockpitAnchor);

  const cockpitBuilt = buildCockpitFrameGroup();
  const cockpitFrame = cockpitBuilt.group;
  cockpitAnchor.add(cockpitFrame);
  geometries.push(...cockpitBuilt.geometries);
  materials.push(...cockpitBuilt.materials);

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
      glassMesh.visible = !isCockpit;
      propPivot.visible = !isCockpit;

      if (isCockpit) {
        cockpitBuilt.propRimMesh.rotation.z = propAngle * 1.15;
        cockpitBuilt.propRimMat.opacity = 0.16 + state.throttle * 0.16;
      } else {
        bladesMesh.rotation.z = propAngle;
        blurMesh.rotation.z = propAngle * 1.37;
        blurMat.opacity = 0.2 + state.throttle * 0.22;
      }
    },

    updateHangar(dt: number): void {
      propAngle = (propAngle + 9.5 * dt) % (Math.PI * 2);

      cockpitFrame.visible = false;
      airframeMesh.visible = true;
      glassMesh.visible = true;
      propPivot.visible = true;

      bladesMesh.rotation.z = propAngle;
      blurMesh.rotation.z = propAngle * 1.25;
      blurMat.opacity = 0.14;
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
