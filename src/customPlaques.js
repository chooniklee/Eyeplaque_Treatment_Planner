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
      { x:  8.75, y:  2.35 },
      { x:  8.75, y: -2.35 },
      { x: -8.75, y:  2.35 },
      { x: -8.75, y: -2.35 }
    ],
    seeds: stlToPlaqueLocalSeeds(CONFORMER09_RAW_SLOTS_STL, -2.52)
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

  // Horizontal major axis (±X, y = 0): ring sits at rho ~10.55 mm on R_seed = 15.34 -> theta ~43.4 deg
  const thetaHoriz = Math.asin(Math.min(0.95, 10.55 / def.seedRadiusStlMm));
  // Vertical minor axis (±Y, x = 0): ring sits at rho ~9.15 mm on R_seed = 15.34 -> theta ~36.6 deg
  const thetaVert = Math.asin(Math.min(0.95, 9.15 / def.seedRadiusStlMm));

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

    // For partial loading (< full ring), exclude the boundary/edge active slots that lack an active neighbor
    // on either side so edge dose drop-off does not artificially inflate seed S_K.
    let chosenSeeds = activeSeeds;
    let isInteriorFiltered = false;
    if (activeSet && activeSeeds.length < totalN && activeSeeds.length >= 3) {
      const interior = activeSeeds.filter((s) => {
        const cwId = (s.id % totalN) + 1;
        const ccwId = ((s.id - 2 + totalN) % totalN) + 1;
        return activeSet.has(cwId) && activeSet.has(ccwId);
      });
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
