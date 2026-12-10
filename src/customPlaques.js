/**
 * Custom 3D-Printed Eye Plaque Definitions & Binary STL Parser
 *
 * Includes:
 *   - UM 3D-Printed Conjunctival Conformer ("EyeplaqueConformer09")
 *     Ref: Matrosic, Kronenberg, Lam, Demirci, Hayman, Lee (Univ. of Michigan, AAPM 2023)
 *     Material: Formlabs BioMed Clear Resin (water-equivalent, NO gold alloy backing)
 *     Geometry (extracted directly from EyeplaqueConformer09.stl):
 *       - Outer elliptical footprint : 23.86 x 21.04 mm (X major x Y minor)
 *       - Central corneal opening    : 14.02 mm diameter (rho_min = 7.01 mm)
 *       - Inner concave radius       : R_in  = 14.124 mm
 *       - Outer convex radius        : R_out = 16.000 mm (shell thickness 1.88 mm)
 *       - 12 tangential seed slots   : floor R_floor = 14.94 mm, seed centerline R_seed = 15.34 mm
 *       - Anterior eye seating       : STL shifted -2.52 mm along Z so inner corneal rim
 *                                      (rho = 7.01 mm) contacts outer sclera (R = 12.0 mm) flush
 *                                      with ~0.4 mm natural conjunctival clearance under the ring.
 *
 * Coordinate Conversion (STL mm -> Plaque-Local mm, origin at Inner Sclera R=11.0, +z inward):
 *   z_eye   = z_stl + seatOffsetZMm  (seatOffsetZMm = -2.52)
 *   z_local = 11.0 - z_eye = 13.52 - z_stl
 *   x_local = x_stl,  y_local = y_stl
 */

const ACTIVE_HALF_LEN_MM = 1.5; // IsoAid IAI-125A active length = 3.0 mm (matches PS_DATA)

/**
 * Exact 4-quadrant-symmetric 12 tangential seed slots extracted from EyeplaqueConformer09.stl.
 * Centered at exact clock hours (12:00 = #1 clockwise to 11:00 = #12):
 *   - 12:00 & 6:00 slots are strictly horizontal (u = ±X)
 *   -  3:00 & 9:00 slots are strictly vertical   (u = ±Y)
 * Each entry stores STL-space center (x, y, z) at R_seed = R_floor + 0.40 mm = 15.34 mm
 * and unit tangent direction (ux, uy, uz) along the carved 4.5 mm slot groove.
 */
const CONFORMER09_RAW_SLOTS_STL = [
  { id: 1,  x:   0.00, y:   9.20, z: 12.28, ux:  1.00, uy:  0.00, uz:  0.00 }, // 12:00 (Top, horizontal)
  { id: 2,  x:   5.09, y:   8.15, z: 11.97, ux:  0.91, uy: -0.40, uz: -0.11 }, //  1:00
  { id: 3,  x:   9.02, y:   4.90, z: 11.40, ux:  0.54, uy: -0.84, uz: -0.08 }, //  2:00
  { id: 4,  x:  10.56, y:   0.00, z: 11.13, ux:  0.00, uy: -1.00, uz:  0.00 }, //  3:00 (Right, vertical)
  { id: 5,  x:   9.02, y:  -4.90, z: 11.40, ux: -0.54, uy: -0.84, uz:  0.08 }, //  4:00
  { id: 6,  x:   5.09, y:  -8.15, z: 11.97, ux: -0.91, uy: -0.40, uz:  0.11 }, //  5:00
  { id: 7,  x:   0.00, y:  -9.20, z: 12.28, ux: -1.00, uy:  0.00, uz:  0.00 }, //  6:00 (Bottom, horizontal)
  { id: 8,  x:  -5.09, y:  -8.15, z: 11.97, ux: -0.91, uy:  0.40, uz: -0.11 }, //  7:00
  { id: 9,  x:  -9.02, y:  -4.90, z: 11.40, ux: -0.54, uy:  0.84, uz: -0.08 }, //  8:00
  { id: 10, x: -10.56, y:   0.00, z: 11.13, ux:  0.00, uy:  1.00, uz:  0.00 }, //  9:00 (Left, vertical)
  { id: 11, x:  -9.02, y:   4.90, z: 11.40, ux:  0.54, uy:  0.84, uz:  0.08 }, // 10:00
  { id: 12, x:  -5.09, y:   8.15, z: 11.97, ux:  0.91, uy:  0.40, uz:  0.11 }  // 11:00
];

/**
 * Exact 20 tangential seed slots (2 concentric rows: 10 inner + 10 outer) extracted from
 * "Conformer_2025 - Clinical 2 Row.stl" (27.95 x 25.90 mm, Ø 12.95 mm cornea opening, 2 lateral suture holes).
 *   - Inner Row (#1..#10): 36 deg spacing at rho = 9.00 mm, z_seed = 10.03 mm (3:00 & 9:00 vertical)
 *   - Outer Row (#11..#20): 30 deg spacing (skipping 3:00 & 9:00 suture holes) at rho = 11.02..11.20 mm, z_seed = 7.67..7.78 mm
 */
const CONFORMER2025_RAW_SLOTS_STL = [
  // Inner Row (10 slots, clockwise from ~12:30)
  { id: 1,  row: 'inner', x:   2.78, y:   8.56, z: 10.05, ux:  0.95, uy: -0.31, uz: 0.00 }, //  72 deg
  { id: 2,  row: 'inner', x:   7.28, y:   5.29, z: 10.02, ux:  0.59, uy: -0.81, uz: 0.00 }, //  36 deg
  { id: 3,  row: 'inner', x:   9.05, y:   0.00, z: 10.01, ux:  0.00, uy: -1.00, uz: 0.00 }, //   0 deg (3:00, vertical)
  { id: 4,  row: 'inner', x:   7.28, y:  -5.29, z: 10.02, ux: -0.59, uy: -0.81, uz: 0.00 }, // 324 deg
  { id: 5,  row: 'inner', x:   2.78, y:  -8.56, z: 10.05, ux: -0.95, uy: -0.31, uz: 0.00 }, // 288 deg
  { id: 6,  row: 'inner', x:  -2.78, y:  -8.56, z: 10.05, ux: -0.95, uy:  0.31, uz: 0.00 }, // 252 deg
  { id: 7,  row: 'inner', x:  -7.28, y:  -5.29, z: 10.02, ux: -0.59, uy:  0.81, uz: 0.00 }, // 216 deg
  { id: 8,  row: 'inner', x:  -9.05, y:   0.00, z: 10.01, ux:  0.00, uy:  1.00, uz: 0.00 }, // 180 deg (9:00, vertical)
  { id: 9,  row: 'inner', x:  -7.28, y:   5.29, z: 10.02, ux:  0.59, uy:  0.81, uz: 0.00 }, // 144 deg
  { id: 10, row: 'inner', x:  -2.78, y:   8.56, z: 10.05, ux:  0.95, uy:  0.31, uz: 0.00 }, // 108 deg
  // Outer Row (10 slots, clockwise from 12:00; 3:00 & 9:00 hold the 2 large suture holes)
  { id: 11, row: 'outer', x:   0.00, y:  11.10, z:  7.78, ux:  1.00, uy:  0.00, uz: 0.00 }, //  90 deg (12:00, horizontal)
  { id: 12, row: 'outer', x:   5.64, y:   9.63, z:  7.74, ux:  0.87, uy: -0.50, uz: 0.00 }, //  60 deg
  { id: 13, row: 'outer', x:   9.81, y:   5.57, z:  7.67, ux:  0.50, uy: -0.87, uz: 0.00 }, //  30 deg
  { id: 14, row: 'outer', x:   9.81, y:  -5.57, z:  7.67, ux: -0.50, uy: -0.87, uz: 0.00 }, // 330 deg
  { id: 15, row: 'outer', x:   5.64, y:  -9.63, z:  7.74, ux: -0.87, uy: -0.50, uz: 0.00 }, // 300 deg
  { id: 16, row: 'outer', x:   0.00, y: -11.10, z:  7.78, ux: -1.00, uy:  0.00, uz: 0.00 }, // 270 deg (6:00, horizontal)
  { id: 17, row: 'outer', x:  -5.64, y:  -9.63, z:  7.74, ux: -0.87, uy:  0.50, uz: 0.00 }, // 240 deg
  { id: 18, row: 'outer', x:  -9.81, y:  -5.57, z:  7.67, ux: -0.50, uy:  0.87, uz: 0.00 }, // 210 deg
  { id: 19, row: 'outer', x:  -9.81, y:   5.57, z:  7.67, ux:  0.50, uy:  0.87, uz: 0.00 }, // 150 deg
  { id: 20, row: 'outer', x:  -5.64, y:   9.63, z:  7.74, ux:  0.87, uy:  0.50, uz: 0.00 }  // 120 deg
];

function stlToPlaqueLocalSeeds(rawSlots, seatOffsetZMm) {
  const zOriginLocal = 11.0 - seatOffsetZMm; // 13.52 mm when seatOffsetZMm = -2.52
  return rawSlots.map((s) => {
    const uLen = Math.hypot(s.ux, s.uy, s.uz) || 1;
    const ux = s.ux / uLen;
    const uy = s.uy / uLen;
    // Note: z_local = zOriginLocal - z_stl flips z sign for tangent vector
    const uzLocal = -(s.uz / uLen);
    const zLoc = Number((zOriginLocal - s.z).toFixed(3));
    return {
      id: s.id,
      row: s.row || 'single',
      x: s.x,
      y: s.y,
      z: zLoc,
      // Store original STL-space coords as well for exact radial Rx calculation
      stlX: s.x,
      stlY: s.y,
      stlZ: s.z,
      ends: [
        {
          x: Number((s.x - ux * ACTIVE_HALF_LEN_MM).toFixed(3)),
          y: Number((s.y - uy * ACTIVE_HALF_LEN_MM).toFixed(3)),
          z: Number((zLoc - uzLocal * ACTIVE_HALF_LEN_MM).toFixed(3))
        },
        {
          x: Number((s.x + ux * ACTIVE_HALF_LEN_MM).toFixed(3)),
          y: Number((s.y + uy * ACTIVE_HALF_LEN_MM).toFixed(3)),
          z: Number((zLoc + uzLocal * ACTIVE_HALF_LEN_MM).toFixed(3))
        }
      ]
    };
  });
}

export const CUSTOM_PLAQUES = {
  conformer09: {
    id: 'conformer09',
    name: 'Conformer2022 (12-Seed Ring)',
    shortName: 'Conformer2022',
    description: '3D-Printed BioMed Clear Resin Anterior Conjunctival Applicator (14 mm Corneal Opening)',
    material: 'BioMed Clear Resin (Water-Equivalent, No Gold Backing)',
    hasGoldBacking: false,
    stlUrl: './assets/EyeplaqueConformer09.stl',
    // Physical geometry (mm)
    outerMajorMm: 23.86,
    outerMinorMm: 21.04,
    corneaHoleDiamMm: 14.02,
    innerRadiusStlMm: 14.124,
    outerRadiusStlMm: 16.000,
    slotFloorRadiusStlMm: 14.94,
    seedRadiusStlMm: 15.34,
    thicknessMm: 1.88,
    seatOffsetZMm: -2.52, // Inner corneal rim sits flush on R=12.0 mm anterior sclera
    // Default clinical protocol (2023 AAPM Abstract)
    defaultModel: 'point', // 'point' (TG-43U1 1D Point-Source) | 'line' (2D Line-Source — full 3D seed vectors preserved below)
    defaultRxDoseGy: 50.0,
    defaultRxDepthMm: 2.0,
    defaultDurationHours: 168.0,
    defaultRxTarget: '3:00', // '3:00' | '12:00' | '9:00' | '6:00' | 'ring_avg'
    // 4 bilateral suture holes (two at 3:00 upper/lower, two at 9:00 upper/lower) matching EyeplaqueConformer09.stl
    sutureHolesMm: [
      { x:  8.75, y:  2.35, r: 0.72 },
      { x:  8.75, y: -2.35, r: 0.72 },
      { x: -8.75, y:  2.35, r: 0.72 },
      { x: -8.75, y: -2.35, r: 0.72 }
    ],
    cardinalSlotIds: { '3:00': 4, '9:00': 10, '12:00': 1, '6:00': 7 },
    rxThetaHorizRad: Math.asin(Math.min(0.95, 10.55 / 15.34)),
    rxThetaVertRad: Math.asin(Math.min(0.95, 9.15 / 15.34)),
    seeds: stlToPlaqueLocalSeeds(CONFORMER09_RAW_SLOTS_STL, -2.52)
  },

  conformer2025: {
    id: 'conformer2025',
    name: 'Conformer2025 (20-Seed 2-Row)',
    shortName: 'Conformer2025',
    description: '3D-Printed BioMed Clear Resin 2-Row Anterior Conjunctival Applicator (13.0 mm Corneal Opening)',
    material: 'BioMed Clear Resin (Water-Equivalent, No Gold Backing)',
    hasGoldBacking: false,
    stlUrl: './assets/Conformer2025.stl',
    // Physical geometry (mm, extracted from Conformer_2025 - Clinical 2 Row.stl)
    outerMajorMm: 27.95,
    outerMinorMm: 25.90,
    corneaHoleDiamMm: 12.95,
    innerRadiusStlMm: 12.000, // Inner concave surface directly conforms to R_out = 12.0 mm sclera
    outerRadiusStlMm: 14.900,
    slotFloorRadiusStlMm: 13.05,
    seedRadiusStlMm: 13.45,
    thicknessMm: 2.80,
    seatOffsetZMm: 0.00, // Inner concave surface of Conformer2025 STL already conforms exactly to R_out = 12.00 mm centered at (0,0,0)!
    // Smooth, continuous CAD-accurate outer envelope contours (rho, z_stl) extracted from Conformer_2025 STL
    // (bridging smoothly over seed pockets & suture holes so 2D cross-sections stay clean and unified at any rotation)
    sliceContoursStl: {
      // Minor-axis (Y-Z, 12:00/6:00, outer radius 12.95 mm)
      meridional: [
        [
          [12.00,5.69],[11.77,5.77],[11.08,6.10],[10.45,6.49],[10.18,6.70],[9.68,7.16],[9.31,7.57],[8.95,7.99],
          [8.37,8.59],[7.77,9.14],[7.07,9.69],[6.80,9.90],[6.61,10.14],[6.52,10.34],[6.47,10.64],[6.53,10.98],
          [6.63,11.17],[6.83,11.40],[7.01,11.52],[7.34,11.62],[7.65,11.62],[7.85,11.56],[8.05,11.45],[8.57,11.07],
          [9.07,10.67],[9.55,10.24],[10.01,9.79],[10.45,9.32],[10.86,8.83],[11.35,8.36],[11.80,8.00],[12.26,7.73],
          [12.51,7.63],[12.66,7.47],[12.81,7.26],[12.91,7.01],[12.95,6.75],[12.93,6.50],[12.84,6.26],[12.67,6.03],
          [12.42,5.83],[12.24,5.74]
        ]
      ],
      // Major-axis (X-Z, 3:00/9:00, outer radius 13.98 mm)
      transverse: [
        [
          [13.00,5.41],[12.58,5.52],[12.00,5.65],[11.20,6.04],[10.45,6.49],[9.74,7.10],[9.10,7.84],[8.58,8.39],
          [7.77,9.14],[7.34,9.49],[6.90,9.82],[6.61,10.14],[6.54,10.29],[6.49,10.46],[6.48,10.72],[6.54,10.98],
          [6.61,11.14],[6.83,11.40],[6.98,11.50],[7.13,11.58],[7.48,11.64],[7.65,11.62],[7.98,11.50],[8.05,11.45],
          [8.57,11.07],[9.05,10.66],[9.60,10.16],[10.10,9.68],[10.60,9.16],[11.20,8.60],[11.90,8.06],[12.65,7.62],
          [13.37,7.37],[13.50,7.35],[13.64,7.24],[13.76,7.11],[13.85,6.96],[13.92,6.80],[13.96,6.63],[13.98,6.46],
          [13.96,6.28],[13.92,6.12],[13.85,5.96],[13.75,5.81],[13.63,5.68],[13.49,5.58],[13.34,5.49],[13.17,5.44]
        ]
      ]
    },
    // Default clinical protocol
    defaultModel: 'point',
    defaultRxDoseGy: 50.0,
    defaultRxDepthMm: 2.0,
    defaultDurationHours: 168.0,
    defaultRxTarget: '3:00',
    // 2 large lateral suture holes (Ø 2.70 mm at 3:00 & 9:00 on outer ring)
    sutureHolesMm: [
      { x:  11.90, y: 0.00, r: 1.35 },
      { x: -11.90, y: 0.00, r: 1.35 }
    ],
    cardinalSlotIds: { '3:00': 3, '9:00': 8, '12:00': 11, '6:00': 16 },
    // Mid-row polar angle (~48.5 deg, midway between inner row 42 deg & outer row 55 deg)
    rxThetaHorizRad: 48.5 * Math.PI / 180,
    rxThetaVertRad: 48.5 * Math.PI / 180,
    seeds: stlToPlaqueLocalSeeds(CONFORMER2025_RAW_SLOTS_STL, 0.00)
  }
};

export function getCustomPlaqueDef(customPlaqueId = 'conformer09') {
  return CUSTOM_PLAQUES[customPlaqueId] || CUSTOM_PLAQUES.conformer09;
}

/**
 * Compute plaque-local Rx evaluation point(s) at `rxDepthMm` radially inward from the
 * Conformer's inner concave surface (R_in = 14.124 mm) under the seed ring.
 *
 * Returns:
 *   - points: Array of { x, y, z, label } in plaque-local mm
 *   - primary: Representative single { x, y, z, label } for 2D/3D marker & seed breakdown
 */
export function getCustomRxEvaluationPoints(customPlaqueId, rxDepthMm = 2.0, rxTarget = '3:00', activeSeedIds = null) {
  const def = getCustomPlaqueDef(customPlaqueId);
  const rInner = def.innerRadiusStlMm;
  const rTarget = Math.max(2.0, rInner - rxDepthMm);
  const zOriginLocal = 11.0 - def.seatOffsetZMm; // 13.52 mm

  // Helper: map a direction on the STL sphere (at polar angle theta, azimuth phi) to plaque-local coords
  const makePt = (thetaRad, phiRad, label) => {
    const xStl = rTarget * Math.sin(thetaRad) * Math.cos(phiRad);
    const yStl = rTarget * Math.sin(thetaRad) * Math.sin(phiRad);
    const zStl = rTarget * Math.cos(thetaRad);
    return {
      x: Number(xStl.toFixed(3)),
      y: Number(yStl.toFixed(3)),
      z: Number((zOriginLocal - zStl).toFixed(3)),
      label
    };
  };

  // Horizontal major axis (±X, y = 0) & Vertical minor axis (±Y, x = 0)
  const thetaHoriz = def.rxThetaHorizRad || Math.asin(Math.min(0.95, 10.55 / def.seedRadiusStlMm));
  const thetaVert = def.rxThetaVertRad || Math.asin(Math.min(0.95, 9.15 / def.seedRadiusStlMm));

  const pt3  = makePt(thetaHoriz, 0,             `3:00 (+X), ${rxDepthMm.toFixed(1)} mm`);
  const pt9  = makePt(thetaHoriz, Math.PI,       `9:00 (−X), ${rxDepthMm.toFixed(1)} mm`);
  const pt12 = makePt(thetaVert,  Math.PI * 0.5, `12:00 (+Y), ${rxDepthMm.toFixed(1)} mm`);
  const pt6  = makePt(thetaVert, -Math.PI * 0.5, `6:00 (−Y), ${rxDepthMm.toFixed(1)} mm`);
  const corneaCenterPt = { x: 0, y: 0, z: Number((zOriginLocal - rTarget).toFixed(3)), label: 'Cornea Axis' };

  if (rxTarget === '9:00') {
    return { points: [pt9], primary: pt9, horizPt: pt9, vertPt: pt12, corneaCenterPt };
  }
  if (rxTarget === '12:00' || rxTarget === 'vertical') {
    return { points: [pt12], primary: pt12, horizPt: pt3, vertPt: pt12, corneaCenterPt };
  }
  if (rxTarget === '6:00') {
    return { points: [pt6], primary: pt6, horizPt: pt3, vertPt: pt6, corneaCenterPt };
  }
  if (rxTarget === 'ring_avg') {
    const activeSet = activeSeedIds ? new Set(activeSeedIds) : null;
    const totalN = def.seeds.length;
    const activeSeeds = (activeSet && activeSet.size > 0)
      ? def.seeds.filter((s) => activeSet.has(s.id))
      : def.seeds;

    // For partial loading (< full ring), exclude boundary/edge active slots lacking an active neighbor on either side
    let chosenSeeds = activeSeeds;
    let isInteriorFiltered = false;
    if (activeSet && activeSeeds.length < totalN && activeSeeds.length >= 3) {
      let interior = [];
      if (def.id === 'conformer2025') {
        // 2-row topology: Inner ring (#1..#10 closed loop) + Outer top (#11..#13, #19, #20) & Outer bottom (#14..#18)
        const innerRing = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
        const outerRing = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
        const checkRing = (ringIds) => {
          const n = ringIds.length;
          for (let i = 0; i < n; i++) {
            const id = ringIds[i];
            if (!activeSet.has(id)) continue;
            const prevId = ringIds[(i - 1 + n) % n];
            const nextId = ringIds[(i + 1) % n];
            if (activeSet.has(prevId) && activeSet.has(nextId)) {
              const found = activeSeeds.find((s) => s.id === id);
              if (found) interior.push(found);
            }
          }
        };
        checkRing(innerRing);
        checkRing(outerRing);
      } else {
        interior = activeSeeds.filter((s) => {
          const cwId = (s.id % totalN) + 1;
          const ccwId = ((s.id - 2 + totalN) % totalN) + 1;
          return activeSet.has(cwId) && activeSet.has(ccwId);
        });
      }
      if (interior.length > 0) {
        chosenSeeds = interior;
        isInteriorFiltered = true;
      }
    }

    const ringPts = chosenSeeds.map((s) => {
      const rSeed = Math.hypot(s.stlX, s.stlY, s.stlZ) || def.seedRadiusStlMm;
      const scale = rTarget / rSeed;
      return {
        slotId: s.id,
        x: Number((s.stlX * scale).toFixed(3)),
        y: Number((s.stlY * scale).toFixed(3)),
        z: Number((zOriginLocal - s.stlZ * scale).toFixed(3)),
        label: `Under Slot #${s.id}`
      };
    });
    const avgPrimary = {
      ...(ringPts[0] || pt3),
      label: isInteriorFiltered
        ? `Active Avg (${ringPts.length} interior), ${rxDepthMm.toFixed(1)} mm`
        : `Active Avg (${ringPts.length} slots), ${rxDepthMm.toFixed(1)} mm`
    };
    return { points: ringPts, primary: avgPrimary, horizPt: pt3, vertPt: pt12, corneaCenterPt };
  }

  // Default: '3:00' (+X major-axis ring point, clinical standard)
  return { points: [pt3], primary: pt3, horizPt: pt3, vertPt: pt12, corneaCenterPt };
}

/**
 * Lightweight zero-dependency Binary STL parser -> { positions: Float32Array, normals: Float32Array, triangleCount }.
 */
export function parseBinarySTL(buffer) {
  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);
  const expectedBytes = 84 + triangleCount * 50;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(`Invalid binary STL: expected ${expectedBytes} bytes, got ${buffer.byteLength}`);
  }
  const positions = new Float32Array(triangleCount * 9);
  const normals = new Float32Array(triangleCount * 9);

  let offset = 84;
  for (let i = 0; i < triangleCount; i++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);
    offset += 12;

    const base = i * 9;
    for (let v = 0; v < 3; v++) {
      const vx = view.getFloat32(offset, true);
      const vy = view.getFloat32(offset + 4, true);
      const vz = view.getFloat32(offset + 8, true);
      offset += 12;

      positions[base + v * 3] = vx;
      positions[base + v * 3 + 1] = vy;
      positions[base + v * 3 + 2] = vz;

      normals[base + v * 3] = nx;
      normals[base + v * 3 + 1] = ny;
      normals[base + v * 3 + 2] = nz;
    }
    offset += 2; // attribute byte count
  }

  return { positions, normals, triangleCount };
}
