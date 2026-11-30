/**
 * Automated Physics & Dosimetry Verification Suite
 * Verifies IsoAid IAI-125A TG-43U1, COMS 10-22 mm Round/Notched,
 * Tri-Mode Solver consistency, TG-129 Hetero ratios, and 3D Eye Model.
 */
import assert from 'node:assert/strict';
import { solveComsPlan, PLAQUE_SIZES, computeEffectiveHours } from './src/physics.js';
import { computePlaqueFrame, computeAimNotchToOnhDeg, buildSubstructureSamples, evaluateSubstructureDoses } from './src/eyeModel.js';

console.log('=== COMS Eye Plaque 3D Web TPS — Physics Verification ===');

// 1. Verify T_eff for 101.0 h (I-125 T1/2 = 59.43 d)
const tEff101 = computeEffectiveHours(101.0);
assert(Math.abs(tEff101 - 98.587) < 0.02, `Expected T_eff(101h) ~ 98.587 h, got ${tEff101}`);
console.log(`[PASS] T_eff(101.0 h) = ${tEff101.toFixed(4)} h`);

// 2. Verify all 7 COMS plaque sizes (10..22 mm) in both PS and TG-129 datasets
for (const size of PLAQUE_SIZES) {
  for (const dataset of ['ps', 'tg129']) {
    const plan = solveComsPlan({
      plaqueSize: size,
      isNotched: size >= 12,
      dataset,
      model: 'line',
      medium: 'tg43',
      solveMode: 'activity',
      rxDoseGy: 85.0,
      rxDepthMm: 5.0,
      durationHours: 101.0
    });
    assert(Math.abs(plan.comsPoints.rx - 85.0) < 1e-6, `Rx mismatch for ${size}mm ${dataset}`);
    assert(plan.seedActivityU > 0.5 && plan.seedActivityU < 15.0, `Unexpected U/seed: ${plan.seedActivityU}`);
  }
}
console.log('[PASS] All COMS 10–22 mm Round/Notched (PS & TG-129) solved cleanly to 85.00 Gy @ 5.0 mm');

// 3. Verify Tri-Mode Solver Round-Trip Consistency (16 mm Round, PS, Line, 85 Gy @ 5 mm, 101 h)
const pAct = solveComsPlan({ plaqueSize: 16, isNotched: false, dataset: 'ps', model: 'line', medium: 'tg43', solveMode: 'activity', rxDoseGy: 85.0, rxDepthMm: 5.0, durationHours: 101.0 });
const pDur = solveComsPlan({ plaqueSize: 16, isNotched: false, dataset: 'ps', model: 'line', medium: 'tg43', solveMode: 'duration', rxDoseGy: 85.0, rxDepthMm: 5.0, seedActivityU: pAct.seedActivityU });
const pDos = solveComsPlan({ plaqueSize: 16, isNotched: false, dataset: 'ps', model: 'line', medium: 'tg43', solveMode: 'dose', rxDepthMm: 5.0, seedActivityU: pAct.seedActivityU, durationHours: pDur.durationHours });

assert(Math.abs(pDur.durationHours - 101.0) < 1e-4, `Duration round-trip failed: ${pDur.durationHours}`);
assert(Math.abs(pDos.rxDoseGy - 85.0) < 1e-4, `Dose round-trip failed: ${pDos.rxDoseGy}`);
console.log(`[PASS] 16mm Round PS Line (85 Gy @ 5mm, 101h): S_K = ${pAct.seedActivityU.toFixed(4)} U/seed (${pAct.seedActivityMci.toFixed(2)} mCi), Inner Sclera = ${pAct.comsPoints.sclera.toFixed(2)} Gy, Ext Sclera = ${pAct.comsPoints.ext_sclera.toFixed(2)} Gy, Eye Origin = ${pAct.comsPoints.eye_origin.toFixed(2)} Gy, Opp Retina = ${pAct.comsPoints.opp_retina.toFixed(2)} Gy`);

// 4. Verify TG-129 Heterogeneous vs TG-43 Water ratio (~ -10.5% at 5 mm)
assert(pAct.hetVsTg43Pct < -8.0 && pAct.hetVsTg43Pct > -14.0, `Unexpected TG-129 hetero ratio: ${pAct.hetVsTg43Pct}%`);
console.log(`[PASS] TG-129 Hetero vs TG-43 Water @ 5 mm: ${pAct.hetVsTg43Pct.toFixed(2)}%`);

// 5. Verify 3D Eye Model & Substructure Dosimetry + Aim Notch to ONH
const aimDeg = computeAimNotchToOnhDeg('OD', 2.5, 23.0);
assert(aimDeg >= 0 && aimDeg <= 360, `Invalid notch aim angle: ${aimDeg}`);
const frame = computePlaqueFrame({ clockHour: 2.5, limbusArcMm: 23.0, rotationDeg: aimDeg });
const structs = buildSubstructureSamples({ eye: 'OD', tumorClockHour: 2.5, tumorLimbusArcMm: 23.0, tumorWidthMm: 10.0, tumorLengthMm: 10.0, tumorApexMm: 5.0, plaqueFrame: frame, plaqueSizeMm: 16 });
const subs = evaluateSubstructureDoses({ structures: structs, plaqueFrame: frame, doseField: pAct.doseField, doseScaleGyPerUnitRate: pAct.doseScaleGyPerUnitRate, rxDoseGy: 85.0 });
const tumor = subs.results.find((r) => r.id === 'tumor');
assert(tumor && tumor.d95 > 70 && tumor.dMax > 150, `Unexpected tumor DVH: D95=${tumor?.d95}, Dmax=${tumor?.dMax}`);
console.log(`[PASS] 3D Eye Model & Substructures: Aim Notch->ONH = ${aimDeg}°, Tumor GTV D95 = ${tumor.d95.toFixed(1)} Gy, V100 = ${tumor.v100Pct.toFixed(1)}%`);

console.log('ALL PHYSICS & 3D EYE MODEL TESTS PASSED!');
