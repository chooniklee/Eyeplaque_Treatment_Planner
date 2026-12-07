/**
 * Standard Parametric Adult Human Eye Model (OD / OS) & COMS 3D Substructure Dosimetry Engine
 *
 * Global Coordinate System (mm, origin at Globe Center):
 *   +Z : Anterior (toward Cornea apex, z ≈ +13.1 mm)
 *   -Z : Posterior (toward Macula/Fovea, z = -11.0 mm inner retina / -12.0 mm outer sclera)
 *   +Y : Superior (12 o'clock)
 *   -Y : Inferior (6 o'clock)
 *   +X : Observer's Right (3 o'clock) -> Nasal for OD (Right Eye), Temporal for OS (Left Eye)
 *   -X : Observer's Left  (9 o'clock) -> Temporal for OD (Right Eye), Nasal for OS (Left Eye)
 *
 * Plaque Local Frame (matching official COMS / TG-129 / Plaque Simulator coordinates):
 *   origin = n * R_in (Inner Sclera, 11.0 mm from globe center -> z_local = 0)
 *   +zAxis = -n       (points INWARD toward globe center -> z_local = +11 mm at Eye Origin)
 *   +xAxis = rotated tangent axis (Notch cutout sits on +xAxis!)
 *   +yAxis = cross(zAxis, xAxis)
 */

export const EYE_ANATOMY = {
  outerRadiusMm: 12.0,
  scleraThicknessMm: 1.0,
  innerRadiusMm: 11.0,
  limbusThetaDeg: 29.0, // sin(29°) * 12 ≈ 5.82 mm -> 11.64 mm corneal diameter
  corneaApexZMm: 13.1,
  corneaCurvatureRadiusMm: 7.8,
  lensCenterZMm: 7.2,
  lensEquatorialRadiusMm: 4.5,
  lensHalfThicknessMm: 2.0,
  ciliaryZMinMm: 7.8,
  ciliaryZMaxMm: 10.4,
  maculaRadiusMm: 1.5,
  opticDiscRadiusMm: 0.9,
  opticDiscNasalDeg: 22.0,    // Globe-center angle (~4.25 mm retinal arc from Fovea; matches ~15.5 deg visual nodal angle & Plaque Simulator)
  opticDiscSuperiorDeg: 2.5,  // Globe-center angle (~0.48 mm superior to Fovea)
  opticNerveRadiusMm: 1.6,
  opticNerveLengthMm: 7.5
};

const DEG2RAD = Math.PI / 180;

/**
 * Evaluate parametric normalized tumor cross-section profile (rFrac, hFrac) for t in [0, 1]:
 *   t = 0 -> Apex (rFrac = 0, hFrac = 1)
 *   t = 1 -> Base rim on Inner Sclera (rFrac = 1, hFrac = 0)
 *
 * Clinical & Geometric Rationale (Plaque Simulator / B-scan US / OCT alignment):
 *   Tumor height h(r) = apexH * hFrac is measured radially inward from the spherical Inner Sclera
 *   (R_in = 11.0 mm, sagitta s(r) = R_in - sqrt(R_in^2 - r^2)). Because all 4 shapes share a single
 *   monotonic-height parametric curve, 2D meridional/transverse cross-sections, 3D tumor meshes,
 *   and 3D uniform-voxel Tumor DVH statistics remain 100% geometrically consistent:
 *
 *   - 'dome' (default, ~70-75% of choroidal melanomas):
 *       Uses h(r) = H * (1 - r^2)^0.72 rather than a naive flat-plane hemi-ellipsoid (p = 0.50) or
 *       pure paraboloid (p = 1.00). On a curved R_in = 11 mm sclera, p = 0.50 has a vertical rim
 *       tangent (dh/dr -> -inf) that causes lateral shoulders of wide-base / low-apex lesions
 *       (e.g., 16 x 16 x 4.1 mm) to dip deeper than the central apex ("bat-wing" artifact), while
 *       p = 1.00 tapers faster than the scleral curvature and pinches the margin into a concave beak.
 *       Benchmarked against Plaque Simulator coronal/meridional Dome renderings, p = 0.72 maintains
 *       a strictly convex, smoothly tapering vitreous-facing arc across both wide/shallow and
 *       classic medium/tall domes.
 *   - 'peak' (Plaque Simulator 'Peak' / rounded-apex bell cone):
 *       Rational bell profile h(r) = H * (1 - r^2) / (1 + r^2) with smooth parabolic apex (h'(0) = 0),
 *       slim tapered shoulders (h(0.5) = 0.60 vs Dome 0.81), and clean finite landing slope (h'(1) = -1)
 *       so the base rim never forms a pinched concave tail. Supports continuous Dome-Peak blending
 *       via 'dome_peak:<alpha>' (h = (1 - alpha) * h_dome + alpha * h_peak).
 *   - 'plateau' (Plaque Simulator 'Truncated Cone' / diffuse / placoid):
 *       Super-elliptical flat top (exponent 0.45) representing conservative worst-case peripheral
 *       shoulder thickness for diffuse or minimally tapering lesions.
 *   - 'mushroom' (Collar-button / Bruch's membrane rupture, ~15-20% of choroidal melanomas):
 *       Two-segment smooth profile with an overhanging bulbous cap (max r ~0.86 at h ~0.66),
 *       constricted Bruch's-membrane neck (r ~0.39 at h ~0.36), and smooth flare to the choroidal base.
 *
 * Note: All parametric shapes are practical clinical schematic models; exact tumor contour and
 * peripheral margin coverage should always be verified against patient B-scan US / OCT imaging.
 */
export function evaluateTumorProfile(shape, t) {
  const u = Math.max(0, Math.min(1, t));
  if (typeof shape === 'string' && shape.startsWith('dome_peak:')) {
    const alpha = Math.max(0, Math.min(1, parseFloat(shape.slice(10)) || 0));
    const hDome = Math.pow(Math.max(0, 1 - u * u), 0.72);
    const hPeak = (1 - u * u) / (1 + u * u);
    return { rFrac: u, hFrac: (1 - alpha) * hDome + alpha * hPeak };
  }
  if (shape === 'peak') {
    // Clinically realistic rounded-apex bell profile: smooth parabolic apex (h'(0)=0),
    // slim tapered shoulders (h(0.5)=0.60), and clean finite landing slope (h'(1)=-1, no beak)
    return { rFrac: u, hFrac: (1 - u * u) / (1 + u * u) };
  }
  if (shape === 'plateau') {
    const th = u * (Math.PI * 0.5);
    return {
      rFrac: Math.pow(Math.sin(th), 0.45),
      hFrac: Math.pow(Math.cos(th), 0.45)
    };
  }
  if (shape === 'mushroom') {
    // Classic collar-button / Bruch's membrane rupture morphology
    const rNeck = 0.86 * Math.sin(0.85 * Math.PI); // ~0.3904
    const hNeck = 0.66 + 0.34 * Math.cos(0.85 * Math.PI); // ~0.357
    if (u <= 0.5) {
      const a = (u / 0.5) * (0.85 * Math.PI);
      return {
        rFrac: 0.86 * Math.sin(a),
        hFrac: 0.66 + 0.34 * Math.cos(a)
      };
    }
    const v = (u - 0.5) / 0.5;
    return {
      rFrac: rNeck + (1 - rNeck) * (0.5 - 0.5 * Math.cos(v * Math.PI)),
      hFrac: hNeck * (1 - v)
    };
  }
  // Default: 'dome' — strictly convex curved-sclera dome aligned with Plaque Simulator rendering
  return { rFrac: u, hFrac: Math.pow(Math.max(0, 1 - u * u), 0.72) };
}

/**
 * Convert ophthalmologic clock-hour (12 = Superior, 3 = +X, 6 = Inferior, 9 = -X)
 * and arc distance from limbus (mm along outer sclera) into an outward unit normal on the globe.
 */
export function clockAndLimbusToNormal(clockHour, limbusArcMm) {
  const phi = Math.PI / 2 - (clockHour % 12) * (Math.PI / 6);
  const thetaLimbus = EYE_ANATOMY.limbusThetaDeg * DEG2RAD;
  const theta = Math.max(
    0.005,
    Math.min(Math.PI - 0.0005, thetaLimbus + limbusArcMm / EYE_ANATOMY.outerRadiusMm)
  );
  const sinT = Math.sin(theta);
  return {
    x: sinT * Math.cos(phi),
    y: sinT * Math.sin(phi),
    z: Math.cos(theta),
    theta,
    phi
  };
}

/**
 * Inverse mapping: outward unit normal -> { clockHour, limbusArcMm, thetaDeg }.
 */
export function normalToClockAndLimbus(nx, ny, nz) {
  const len = Math.hypot(nx, ny, nz) || 1;
  const ux = nx / len;
  const uy = ny / len;
  const uz = Math.max(-1, Math.min(1, nz / len));
  const theta = Math.acos(uz);
  const phi = Math.atan2(uy, ux);
  let clockHour = ((Math.PI / 2 - phi) / (Math.PI / 6)) % 12;
  if (clockHour <= 0) clockHour += 12;
  const limbusArcMm = (theta - EYE_ANATOMY.limbusThetaDeg * DEG2RAD) * EYE_ANATOMY.outerRadiusMm;
  return { clockHour, limbusArcMm, thetaDeg: theta / DEG2RAD };
}

/**
 * Anatomical direction label for a given clock-hour and eye laterality ('OD' or 'OS').
 */
export function getClockAnatomicalLabel(clockHour, eye = 'OD') {
  const h = ((clockHour % 12) + 12) % 12;
  const isOD = eye === 'OD';
  const r3 = isOD ? 'Nasal' : 'Temporal';
  const r9 = isOD ? 'Temporal' : 'Nasal';
  if (h < 1 || h >= 11) return 'Superior';
  if (h >= 1 && h < 2.25) return `Supero-${r3.toLowerCase()}`;
  if (h >= 2.25 && h < 3.75) return r3;
  if (h >= 3.75 && h < 5) return `Infero-${r3.toLowerCase()}`;
  if (h >= 5 && h < 7) return 'Inferior';
  if (h >= 7 && h < 8.25) return `Infero-${r9.toLowerCase()}`;
  if (h >= 8.25 && h < 9.75) return r9;
  return `Supero-${r9.toLowerCase()}`;
}

/**
 * Compute Optic Disc outward unit normal for OD (nasal = +X) or OS (nasal = -X).
 */
export function getOpticDiscNormal(eye = 'OD') {
  const nasalSign = eye === 'OD' ? 1 : -1;
  const nasalRad = EYE_ANATOMY.opticDiscNasalDeg * DEG2RAD;
  const supRad = EYE_ANATOMY.opticDiscSuperiorDeg * DEG2RAD;
  const x = nasalSign * Math.sin(nasalRad) * Math.cos(supRad);
  const y = Math.sin(supRad);
  const z = -Math.cos(nasalRad) * Math.cos(supRad);
  const len = Math.hypot(x, y, z);
  return { x: x / len, y: y / len, z: z / len };
}

/**
 * Build an orthonormal tangent frame at outward unit normal `n`:
 *   zAxis = -n (inward depth axis toward globe center)
 *   baseYAxis lies in the meridional plane containing +Z (optical axis) & normal
 *   baseXAxis = normalize(cross(ref, zAxis))
 */
export function buildLocalFrameFromNormal(n, originRadiusMm, rotationDeg = 0) {
  const zx = -n.x, zy = -n.y, zz = -n.z;
  // Guard only at the exact optical axis pole (|zz| >= 0.9995, within 1.8 deg of pole)
  // so posterior-pole juxtapapillary plaques never suffer a discontinuous basis flip at ~25.8 mm from Limbus.
  const nearPole = Math.abs(zz) >= 0.9995;
  const refX = nearPole ? 1 : 0;
  const refY = 0;
  const refZ = nearPole ? 0 : 1;

  let xx = refY * zz - refZ * zy;
  let xy = refZ * zx - refX * zz;
  let xz = refX * zy - refY * zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xy /= xLen; xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  // Save unrotated meridional tangent axis (for true meridional 2D slice)
  const meridAxis = { x: yx, y: yy, z: yz };

  // Apply plaque rotation around +zAxis
  const rad = rotationDeg * DEG2RAD;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  const rxX = xx * cosR + yx * sinR;
  const rxY = xy * cosR + yy * sinR;
  const rxZ = xz * cosR + yz * sinR;

  const ryX = -xx * sinR + yx * cosR;
  const ryY = -xy * sinR + yy * cosR;
  const ryZ = -xz * sinR + yz * cosR;

  return {
    origin: { x: n.x * originRadiusMm, y: n.y * originRadiusMm, z: n.z * originRadiusMm },
    normal: { x: n.x, y: n.y, z: n.z },
    xAxis: { x: rxX, y: rxY, z: rxZ },
    yAxis: { x: ryX, y: ryY, z: ryZ },
    zAxis: { x: zx, y: zy, z: zz },
    meridAxis,
    baseXAxis: { x: xx, y: xy, z: xz },
    baseYAxis: { x: yx, y: yy, z: yz },
    rotationDeg
  };
}

/**
 * Build a singularity-free tangent frame for the elliptical Tumor using shortest-arc
 * parallel transport from the Posterior Pole (-Z, Macula):
 *   - At -Z: baseX = +X (3:00), baseY = +Y (12:00 Superior), zAxis = +Z (inward)
 *   - C-infinity smooth across the entire posterior hemisphere, Macula, ON, Equator & Ora
 *     so dragging the tumor near the Macula never causes sudden orientation jumps.
 *   - rotationDeg matches the clockwise Tumor dial (0 deg = 12:00 vertical, +deg = clockwise).
 */
export function buildTumorFrameFromNormal(n, originRadiusMm, rotationDeg = 0) {
  const nx = n.x, ny = n.y, nz = n.z;
  const zx = -nx, zy = -ny, zz = -nz;
  const d = 1 - nz;

  let bxX, bxY, bxZ, byX, byY, byZ;
  if (d > 1e-4) {
    bxX = 1 - (nx * nx) / d;
    bxY = -(nx * ny) / d;
    bxZ = nx;
    byX = -(nx * ny) / d;
    byY = 1 - (ny * ny) / d;
    byZ = ny;
  } else {
    // Anterior cornea apex fallback
    bxX = -1; bxY = 0; bxZ = 0;
    byX = 0;  byY = 1; byZ = 0;
  }

  const rad = rotationDeg * DEG2RAD;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  // Clockwise rotation on Posterior Fundus Map: +deg tilts 12:00 (baseY) toward 3:00 (baseX)
  const rxX = bxX * cosR - byX * sinR;
  const rxY = bxY * cosR - byY * sinR;
  const rxZ = bxZ * cosR - byZ * sinR;

  const ryX = bxX * sinR + byX * cosR;
  const ryY = bxY * sinR + byY * cosR;
  const ryZ = bxZ * sinR + byZ * cosR;

  return {
    origin: { x: nx * originRadiusMm, y: ny * originRadiusMm, z: nz * originRadiusMm },
    normal: { x: nx, y: ny, z: nz },
    xAxis: { x: rxX, y: rxY, z: rxZ },
    yAxis: { x: ryX, y: ryY, z: ryZ },
    zAxis: { x: zx, y: zy, z: zz },
    baseXAxis: { x: bxX, y: bxY, z: bxZ },
    baseYAxis: { x: byX, y: byY, z: byZ },
    rotationDeg
  };
}

/**
 * Build the COMS Plaque frame whose origin sits at Inner Sclera (R_in = 11.0 mm),
 * matching the official TG-129 / Plaque Simulator seed coordinates (z = 0 inner sclera, z = -2.4 central seed).
 */
export function computePlaqueFrame({
  clockHour = 9.0,
  limbusArcMm = 18.0,
  rotationDeg = 0.0
}) {
  const n = clockAndLimbusToNormal(clockHour, limbusArcMm);
  return buildLocalFrameFromNormal(n, EYE_ANATOMY.innerRadiusMm, rotationDeg);
}

/**
 * Compute the plaque rotation angle (-180..+180 deg) so the plaque's +X notch points
 * directly toward the Optic Nerve Head (ONH) — classic Plaque Simulator juxtapapillary workflow.
 */
export function computeAimNotchToOnhDeg(eye, clockHour, limbusArcMm) {
  const n = clockAndLimbusToNormal(clockHour, limbusArcMm);
  const baseFrame = buildLocalFrameFromNormal(n, EYE_ANATOMY.innerRadiusMm, 0);
  const odNorm = getOpticDiscNormal(eye);
  const vx = odNorm.x - n.x;
  const vy = odNorm.y - n.y;
  const vz = odNorm.z - n.z;
  const px = vx * baseFrame.baseXAxis.x + vy * baseFrame.baseXAxis.y + vz * baseFrame.baseXAxis.z;
  const py = vx * baseFrame.baseYAxis.x + vy * baseFrame.baseYAxis.y + vz * baseFrame.baseYAxis.z;
  const deg = (Math.atan2(py, px) * 180) / Math.PI;
  return Math.round(deg);
}

/**
 * Constrain COMS plaque center using a spherical/radial contact approximation on the outer
 * sclera (R_out = 12.0 mm) around the ON sheath (R_sheath = 2.5 mm / 5.0 mm diameter).
 *
 * - Round plaque (or Notched plaque rotated away from ON):
 *     Solid gold lip (r = plaqueSize/2 + 0.5 mm) stops flush outside the 2.5 mm nerve sheath.
 * - Notched plaque aimed toward ON:
 *     The semicircular notch cutout (centered at halfDia + 0.4 mm, R = 3.0 mm) cradles the
 *     2.5 mm nerve sheath. The radial collision approximation allows up to 0.25 mm
 *     of notch contact tolerance, tapering to zero as the notch relief disappears.
 */
export function clampPlaqueOutsideOpticNerveSheath({
  eye = 'OD',
  clockHour,
  limbusArcMm,
  plaqueSize = 16,
  isNotched = false,
  rotationDeg = 0,
  autoAimNotch = false
}) {
  if (!eye || !plaqueSize) return { clockHour, limbusArcMm, clamped: false };
  const R_out = EYE_ANATOMY.outerRadiusMm;
  const sheathR = 2.5; // Episcleral optic nerve dural sheath radius (5.0 mm dia)
  const od = getOpticDiscNormal(eye);
  const pN = clockAndLimbusToNormal(clockHour, limbusArcMm);

  const dotVal = Math.max(-1, Math.min(1, pN.x * od.x + pN.y * od.y + pN.z * od.z));
  const curAng = Math.acos(dotVal);

  const halfDia = plaqueSize * 0.5;
  const notchAllowed = Boolean(isNotched && plaqueSize >= 12);
  let effectiveRimR = halfDia + 0.5; // solid gold outer lip radius
  const notchContactToleranceMm = 0.25; // Small visual placement allowance for the notched contact approximation.
  let notchContactAllowanceMm = 0;

  if (notchAllowed) {
    const effRot = autoAimNotch ? computeAimNotchToOnhDeg(eye, clockHour, limbusArcMm) : rotationDeg;
    const f = computePlaqueFrame({ clockHour, limbusArcMm, rotationDeg: effRot });
    const vx = od.x - pN.x, vy = od.y - pN.y, vz = od.z - pN.z;
    const lx = vx * f.xAxis.x + vy * f.xAxis.y + vz * f.xAxis.z;
    const ly = vx * f.yAxis.x + vy * f.yAxis.y + vz * f.yAxis.z;
    const phi = Math.atan2(ly, lx);
    const c = Math.cos(phi);
    if (c > 0.2) {
      const nx = halfDia + 0.4;
      const nRad = 3.0;
      const disc = nRad * nRad - nx * nx * Math.sin(phi) * Math.sin(phi);
      if (disc > 0) {
        effectiveRimR = Math.max(2.2, Math.min(effectiveRimR, nx * c - Math.sqrt(disc)));
        const notchReliefMm = halfDia + 0.5 - effectiveRimR;
        // Full allowance at the notch center; no allowance at the solid rim.
        notchContactAllowanceMm = notchContactToleranceMm * Math.min(1, notchReliefMm / (nRad + 0.1));
      }
    }
  }

  const alphaRim = Math.asin(Math.min(0.96, effectiveRimR / R_out));
  const alphaSheath = Math.asin(sheathR / R_out);
  const minAng = alphaRim + alphaSheath - notchContactAllowanceMm / R_out;

  if (curAng >= minAng - 1e-4) {
    return { clockHour, limbusArcMm, clamped: false };
  }

  // Push plaque center radially away from Optic Nerve along the great-circle tangent
  let tx = pN.x - dotVal * od.x;
  let ty = pN.y - dotVal * od.y;
  let tz = pN.z - dotVal * od.z;
  let tLen = Math.hypot(tx, ty, tz);
  if (tLen < 1e-5) {
    tx = eye === 'OD' ? -1 : 1;
    ty = 0;
    tz = 0;
    const d0 = tx * od.x + ty * od.y + tz * od.z;
    tx -= d0 * od.x; ty -= d0 * od.y; tz -= d0 * od.z;
    tLen = Math.hypot(tx, ty, tz) || 1;
  }
  tx /= tLen; ty /= tLen; tz /= tLen;

  const sinM = Math.sin(minAng);
  const cosM = Math.cos(minAng);
  const nx = cosM * od.x + sinM * tx;
  const ny = cosM * od.y + sinM * ty;
  const nz = cosM * od.z + sinM * tz;
  const mapped = normalToClockAndLimbus(nx, ny, nz);

  return {
    clockHour: Number(mapped.clockHour.toFixed(3)),
    limbusArcMm: Number(mapped.limbusArcMm.toFixed(2)),
    clamped: true
  };
}

/**
 * Transform a 3D world point P (mm) into plaque-local coordinates (x, y, z) in mm.
 */
export function worldToPlaqueLocal(p, plaqueFrame) {
  const dx = p.x - plaqueFrame.origin.x;
  const dy = p.y - plaqueFrame.origin.y;
  const dz = p.z - plaqueFrame.origin.z;
  return {
    x: dx * plaqueFrame.xAxis.x + dy * plaqueFrame.xAxis.y + dz * plaqueFrame.xAxis.z,
    y: dx * plaqueFrame.yAxis.x + dy * plaqueFrame.yAxis.y + dz * plaqueFrame.yAxis.z,
    z: dx * plaqueFrame.zAxis.x + dy * plaqueFrame.zAxis.y + dz * plaqueFrame.zAxis.z
  };
}

/**
 * Transform a plaque-local point (lx, ly, lz) in mm into 3D world coordinates (mm).
 */
export function plaqueLocalToWorld(lx, ly, lz, plaqueFrame) {
  return {
    x: plaqueFrame.origin.x + plaqueFrame.xAxis.x * lx + plaqueFrame.yAxis.x * ly + plaqueFrame.zAxis.x * lz,
    y: plaqueFrame.origin.y + plaqueFrame.xAxis.y * lx + plaqueFrame.yAxis.y * ly + plaqueFrame.zAxis.y * lz,
    z: plaqueFrame.origin.z + plaqueFrame.xAxis.z * lx + plaqueFrame.yAxis.z * ly + plaqueFrame.zAxis.z * lz
  };
}

/**
 * Generate 3D sampling point clouds for Tumor (GTV) + all standard ocular OARs
 * with COMS / ABS LDR (~100–168 h I-125) clinical reference limits.
 */
export function buildSubstructureSamples({
  eye = 'OD',
  noTumorMode = false,
  tumorShape = 'dome',
  tumorClockHour = 9.0,
  tumorLimbusArcMm = 18.0,
  tumorWidthMm = 10.0,
  tumorLengthMm = 10.0,
  tumorApexMm = 5.0,
  tumorRotationDeg = 0,
  plaqueFrame = null,
  plaqueSizeMm = 16
}) {
  const R_out = EYE_ANATOMY.outerRadiusMm;
  const R_in = EYE_ANATOMY.innerRadiusMm;
  const structures = [];

  // 1. Tumor (GTV): Uniform isotropic 3D voxel grid matching selected morphology (Dome / Peak / Plateau / Mushroom)
  // Adaptive voxel pitch targets ~2,000–2,500 equal-volume voxels for smooth, volumetrically exact DVH & D95/V100.
  if (!noTumorMode && tumorWidthMm > 0 && tumorLengthMm > 0 && tumorApexMm > 0) {
    const tNorm = clockAndLimbusToNormal(tumorClockHour, tumorLimbusArcMm);
    const tFrame = buildTumorFrameFromNormal(tNorm, R_in, tumorRotationDeg);
    const rxBase = Math.max(0.5, tumorWidthMm * 0.5);  // Circumferential (along xAxis)
    const ryBase = Math.max(0.5, tumorLengthMm * 0.5); // Longitudinal/meridional (along yAxis)
    const apexH = Math.max(0.3, tumorApexMm);
    const pts = [];

    // Build fast O(1) lookup table of normalized radial boundary rFrac(hFrac) from monotonic profile
    const lutN = 128;
    const profT = new Float32Array(lutN + 1);
    const profR = new Float32Array(lutN + 1);
    const profH = new Float32Array(lutN + 1);
    for (let k = 0; k <= lutN; k++) {
      const t = k / lutN;
      const p = evaluateTumorProfile(tumorShape, t);
      profT[k] = t;
      profR[k] = p.rFrac;
      profH[k] = p.hFrac; // monotonically decreasing: profH[0]=1 -> profH[lutN]=0
    }
    const rFracAtH = (hFrac) => {
      if (hFrac <= 0) return profR[lutN];
      if (hFrac >= 1) return profR[0];
      // Binary search descending profH
      let lo = 0, hi = lutN;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (profH[mid] >= hFrac) lo = mid;
        else hi = mid;
      }
      const dh = profH[lo] - profH[hi];
      const f = dh > 1e-6 ? (profH[lo] - hFrac) / dh : 0;
      return profR[lo] + f * (profR[hi] - profR[lo]);
    };

    // Higher sampling resolution along depth (z) where the I-125 dose gradient is steepest,
    // while keeping every voxel identical in volume (dx * dy * dz) and capping total voxels ~2,200 (~2-3 ms).
    const boxVol = (2 * rxBase) * (2 * ryBase) * apexH;
    const step = Math.max(0.22, Math.min(1.0, Math.cbrt(boxVol / 4400)));
    const nx = Math.max(6, Math.round((2 * rxBase) / (step * 1.32)));
    const ny = Math.max(6, Math.round((2 * ryBase) / (step * 1.32)));
    const nz = Math.max(16, Math.round(apexH / (step * 0.55)));
    const dx = (2 * rxBase) / nx;
    const dy = (2 * ryBase) / ny;
    const dz = apexH / nz;

    for (let iz = 0; iz < nz; iz++) {
      const h = (iz + 0.5) * dz;
      const rLim = rFracAtH(h / apexH);
      const rLim2 = rLim * rLim;
      if (rLim2 <= 1e-6) continue;
      for (let ix = 0; ix < nx; ix++) {
        const u = -rxBase + (ix + 0.5) * dx;
        const ux2 = (u / rxBase) * (u / rxBase);
        if (ux2 > rLim2) continue;
        for (let iy = 0; iy < ny; iy++) {
          const v = -ryBase + (iy + 0.5) * dy;
          const vy2 = (v / ryBase) * (v / ryBase);
          if (ux2 + vy2 > rLim2) continue;
          const r2 = u * u + v * v;
          const sag = R_in - Math.sqrt(Math.max(1, R_in * R_in - r2));
          const hEff = h + sag;
          pts.push({
            x: tFrame.origin.x + tFrame.xAxis.x * u + tFrame.yAxis.x * v + tFrame.zAxis.x * hEff,
            y: tFrame.origin.y + tFrame.xAxis.y * u + tFrame.yAxis.y * v + tFrame.zAxis.y * hEff,
            z: tFrame.origin.z + tFrame.xAxis.z * u + tFrame.yAxis.z * v + tFrame.zAxis.z * hEff
          });
        }
      }
    }
    // Always include exact apex point so minimum apical dose is represented
    pts.push({
      x: tFrame.origin.x + tFrame.zAxis.x * apexH,
      y: tFrame.origin.y + tFrame.zAxis.y * apexH,
      z: tFrame.origin.z + tFrame.zAxis.z * apexH
    });
    structures.push({
      id: 'tumor',
      name: 'Tumor (GTV)',
      color: '#7e22ce',
      isTarget: true,
      limitGy: null,
      limitNote: 'COMS Rx target (goal D95 >= Rx)',
      points: pts
    });
  }

  // 2. Sclera (Contact Zone beneath plaque — outer & inner sclera)
  if (plaqueFrame) {
    const pts = [];
    const maxR = Math.min(10.5, plaqueSizeMm * 0.52);
    for (const rShell of [R_out, R_in]) {
      for (let ir = 0; ir <= 7; ir++) {
        const rad = (ir / 7) * maxR;
        const nA = ir === 0 ? 1 : 16;
        for (let ia = 0; ia < nA; ia++) {
          const a = (ia / nA) * Math.PI * 2;
          const u = rad * Math.cos(a);
          const v = rad * Math.sin(a);
          const px = plaqueFrame.normal.x * R_out + plaqueFrame.xAxis.x * u + plaqueFrame.yAxis.x * v;
          const py = plaqueFrame.normal.y * R_out + plaqueFrame.xAxis.y * u + plaqueFrame.yAxis.y * v;
          const pz = plaqueFrame.normal.z * R_out + plaqueFrame.xAxis.z * u + plaqueFrame.yAxis.z * v;
          const len = Math.hypot(px, py, pz) || 1;
          pts.push({ x: (px / len) * rShell, y: (py / len) * rShell, z: (pz / len) * rShell });
        }
      }
    }
    structures.push({
      id: 'sclera',
      name: 'Sclera (Plaque Bed)',
      color: '#64748b',
      isTarget: false,
      limitGy: 400,
      limitNote: 'COMS LDR scleral tolerance ref (~350–400 Gy)',
      points: pts
    });
  }

  // 3. Macula / Fovea (3.0 mm disc on inner retina at posterior pole)
  {
    const mFrame = buildLocalFrameFromNormal({ x: 0, y: 0, z: -1 }, R_in, 0);
    const pts = [];
    for (let ir = 0; ir <= 5; ir++) {
      const r = (ir / 5) * EYE_ANATOMY.maculaRadiusMm;
      const nA = ir === 0 ? 1 : 14;
      for (let ia = 0; ia < nA; ia++) {
        const a = (ia / nA) * Math.PI * 2;
        const px = mFrame.origin.x + mFrame.xAxis.x * r * Math.cos(a) + mFrame.yAxis.x * r * Math.sin(a);
        const py = mFrame.origin.y + mFrame.xAxis.y * r * Math.cos(a) + mFrame.yAxis.y * r * Math.sin(a);
        const pz = mFrame.origin.z + mFrame.xAxis.z * r * Math.cos(a) + mFrame.yAxis.z * r * Math.sin(a);
        const len = Math.hypot(px, py, pz) || 1;
        pts.push({ x: (px / len) * R_in, y: (py / len) * R_in, z: (pz / len) * R_in });
      }
    }
    structures.push({
      id: 'macula',
      name: 'Macula / Fovea',
      color: '#f59e0b',
      isTarget: false,
      limitGy: 50,
      limitNote: 'COMS/ABS LDR maculopathy ref (< 50 Gy)',
      points: pts
    });
  }

  // 4. Optic Disc (ONH, 1.8 mm disc on inner retina, nasal to macula)
  {
    const odNorm = getOpticDiscNormal(eye);
    const odFrame = buildLocalFrameFromNormal(odNorm, R_in, 0);
    const pts = [];
    for (let ir = 0; ir <= 4; ir++) {
      const r = (ir / 4) * EYE_ANATOMY.opticDiscRadiusMm;
      const nA = ir === 0 ? 1 : 12;
      for (let ia = 0; ia < nA; ia++) {
        const a = (ia / nA) * Math.PI * 2;
        const px = odFrame.origin.x + odFrame.xAxis.x * r * Math.cos(a) + odFrame.yAxis.x * r * Math.sin(a);
        const py = odFrame.origin.y + odFrame.xAxis.y * r * Math.cos(a) + odFrame.yAxis.y * r * Math.sin(a);
        const pz = odFrame.origin.z + odFrame.xAxis.z * r * Math.cos(a) + odFrame.yAxis.z * r * Math.sin(a);
        const len = Math.hypot(px, py, pz) || 1;
        pts.push({ x: (px / len) * R_in, y: (py / len) * R_in, z: (pz / len) * R_in });
      }
    }
    structures.push({
      id: 'opticDisc',
      name: `Optic Disc (${eye === 'OD' ? 'Nasal +X' : 'Nasal -X'})`,
      color: '#eab308',
      isTarget: false,
      limitGy: 50,
      limitNote: 'COMS/ABS LDR optic neuropathy ref (< 50 Gy)',
      points: pts
    });
  }

  // 5. Lens (biconvex ellipsoid)
  {
    const pts = [];
    const cz = EYE_ANATOMY.lensCenterZMm;
    const rx = EYE_ANATOMY.lensEquatorialRadiusMm;
    const rz = EYE_ANATOMY.lensHalfThicknessMm;
    for (let iz = -3; iz <= 3; iz++) {
      const fz = iz / 3;
      const z = cz + fz * rz;
      const rSlice = rx * Math.sqrt(Math.max(0, 1 - fz * fz));
      if (rSlice < 0.05) {
        pts.push({ x: 0, y: 0, z });
        continue;
      }
      for (let ir = 1; ir <= 3; ir++) {
        const r = (ir / 3) * rSlice;
        for (let ia = 0; ia < 12; ia++) {
          const a = (ia / 12) * Math.PI * 2;
          pts.push({ x: r * Math.cos(a), y: r * Math.sin(a), z });
        }
      }
    }
    structures.push({
      id: 'lens',
      name: 'Lens',
      color: '#38bdf8',
      isTarget: false,
      limitGy: 15,
      limitNote: 'LDR cataractogenesis ref (< 15 Gy)',
      points: pts
    });
  }

  // 6. Cornea (anterior dome)
  {
    const pts = [];
    const limbusR = R_out * Math.sin(EYE_ANATOMY.limbusThetaDeg * DEG2RAD);
    const limbusZ = R_out * Math.cos(EYE_ANATOMY.limbusThetaDeg * DEG2RAD);
    const domeH = EYE_ANATOMY.corneaApexZMm - limbusZ;
    for (let ir = 0; ir <= 4; ir++) {
      const fr = ir / 4;
      const r = fr * limbusR;
      const z = limbusZ + domeH * Math.sqrt(Math.max(0, 1 - fr * fr));
      const nA = ir === 0 ? 1 : 16;
      for (let ia = 0; ia < nA; ia++) {
        const a = (ia / nA) * Math.PI * 2;
        pts.push({ x: r * Math.cos(a), y: r * Math.sin(a), z });
      }
    }
    structures.push({
      id: 'cornea',
      name: 'Cornea',
      color: '#06b6d4',
      isTarget: false,
      limitGy: 50,
      limitNote: 'LDR corneal keratopathy ref (< 50 Gy)',
      points: pts
    });
  }

  // 7. Ciliary Body
  {
    const pts = [];
    const thStart = 31 * DEG2RAD;
    const thEnd = 48 * DEG2RAD;
    for (let it = 0; it <= 3; it++) {
      const th = thStart + (it / 3) * (thEnd - thStart);
      const rad = R_in - 0.35;
      const r = rad * Math.sin(th);
      const z = rad * Math.cos(th);
      for (let ia = 0; ia < 24; ia++) {
        const a = (ia / 24) * Math.PI * 2;
        pts.push({ x: r * Math.cos(a), y: r * Math.sin(a), z });
      }
    }
    structures.push({
      id: 'ciliaryBody',
      name: 'Ciliary Body',
      color: '#8b5cf6',
      isTarget: false,
      limitGy: null,
      limitNote: 'No consensus LDR hard limit',
      points: pts
    });
  }

  // 8. Retina (Whole inner shell)
  {
    const pts = [];
    const nLat = 12;
    const nLon = 20;
    const thetaStart = 48 * DEG2RAD;
    for (let il = 0; il <= nLat; il++) {
      const theta = thetaStart + (il / nLat) * (Math.PI - thetaStart);
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const count = il === nLat ? 1 : nLon;
      for (let io = 0; io < count; io++) {
        const phi = (io / count) * Math.PI * 2;
        pts.push({
          x: R_in * sinT * Math.cos(phi),
          y: R_in * sinT * Math.sin(phi),
          z: R_in * cosT
        });
      }
    }
    structures.push({
      id: 'retina',
      name: 'Retina (Whole)',
      color: '#fb923c',
      isTarget: false,
      limitGy: null,
      limitNote: 'Whole posterior inner retinal shell',
      points: pts
    });
  }

  return structures;
}

/**
 * Evaluate exact 3D multi-seed TG-43 / TG-129 dose statistics and cumulative DVH curves
 * for all ocular substructures.
 */
export function evaluateSubstructureDoses({
  structures,
  plaqueFrame,
  doseField,
  doseScaleGyPerUnitRate,
  rxDoseGy
}) {
  const results = [];
  let globalMaxDose = Math.max(rxDoseGy * 1.8, 100);

  for (const st of structures) {
    const n = st.points.length;
    const doses = new Float32Array(n);
    let sum = 0;
    let dMax = 0;
    let dMin = Infinity;
    let minDist = Infinity;
    let countV100 = 0;
    let countV50 = 0;

    for (let i = 0; i < n; i++) {
      const p = st.points[i];
      const loc = worldToPlaqueLocal(p, plaqueFrame);
      const dist = Math.hypot(loc.x, loc.y, loc.z);
      if (dist < minDist) minDist = dist;

      const rate = doseField.sampleRateGyPerHPerU(loc.x, loc.y, loc.z);
      const dose = rate * doseScaleGyPerUnitRate;
      doses[i] = dose;
      sum += dose;
      if (dose > dMax) dMax = dose;
      if (dose < dMin) dMin = dose;
      if (dose >= rxDoseGy) countV100++;
      if (dose >= rxDoseGy * 0.5) countV50++;
    }

    if (dMax > globalMaxDose && st.id !== 'sclera') {
      globalMaxDose = dMax;
    }

    const sorted = Float32Array.from(doses).sort();
    const quantile = (pctAbove) => {
      const idx = Math.max(0, Math.min(n - 1, Math.floor((1 - pctAbove / 100) * (n - 1))));
      return sorted[idx];
    };

    const status = (st.limitGy && dMax > st.limitGy)
      ? 'warn'
      : (st.limitGy && dMax > st.limitGy * 0.75)
        ? 'caution'
        : 'ok';

    results.push({
      id: st.id,
      name: st.name,
      color: st.color,
      isTarget: st.isTarget,
      limitGy: st.limitGy,
      limitNote: st.limitNote || '',
      status,
      dMax,
      dMean: n > 0 ? sum / n : 0,
      dMin: n > 0 ? dMin : 0,
      d95: quantile(95),
      d90: quantile(90),
      d50: quantile(50),
      d05: quantile(5),
      v100Pct: n > 0 ? (countV100 / n) * 100 : 0,
      v50Pct: n > 0 ? (countV50 / n) * 100 : 0,
      minDistMm: minDist,
      sortedDoses: sorted
    });
  }

  // Build cumulative DVH curves on a shared dose grid [0, dvhMaxGy]
  const dvhMaxGy = Math.min(500, Math.ceil(Math.max(rxDoseGy * 2.2, globalMaxDose * 1.05) / 25) * 25);
  const nBins = 120;
  for (const r of results) {
    const curve = new Float32Array(nBins + 1);
    const s = r.sortedDoses;
    const n = s.length;
    let ptr = 0;
    for (let b = 0; b <= nBins; b++) {
      const thresh = (b / nBins) * dvhMaxGy;
      while (ptr < n && s[ptr] < thresh) ptr++;
      curve[b] = n > 0 ? ((n - ptr) / n) * 100 : 0;
    }
    r.dvhCurve = curve;
  }

  return { results, dvhMaxGy, nBins };
}
