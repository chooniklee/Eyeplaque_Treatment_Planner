/**
 * COMS Eye Plaque 3D Web TPS — Main Application Controller
 * Radionuclide: IsoAid Advantage IAI-125A
 */

import { solveComsPlan, getPlaqueSeeds, COMS_REF_POINTS, COMS_RX_POINT_COLOR, PLAQUE_SIZES } from './physics.js';
import { getCustomPlaqueDef } from './customPlaques.js';
import {
  EYE_ANATOMY,
  computePlaqueFrame,
  computeAimNotchToOnhDeg,
  clampPlaqueOutsideOpticNerveSheath,
  getClockAnatomicalLabel,
  buildSubstructureSamples,
  evaluateSubstructureDoses
} from './eyeModel.js';
import { EyeViewport3D } from './viewport3d.js';
import {
  PlaqueLoaderCanvas,
  FundusMapCanvas,
  MeridionalSliceCanvas,
  DvhChartCanvas,
  PddChartCanvas
} from './charts.js';
import { generateComsPdfReport } from './pdfReport.js';
import { parseOrderFormPdf } from './orderParser.js';

const $ = (id) => document.getElementById(id);

function formatClockHour(h) {
  const hrs = Math.floor(h) || 12;
  const mins = Math.round((h - Math.floor(h)) * 60);
  return `${hrs}:${String(mins).padStart(2, '0')}`;
}

function formatToLocalDateTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Default / Reset implant date: Monday >= 2 weeks from today at 08:30 AM (Removal = +101 h -> Friday 13:30)
const defaultImplantDate = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 14);
  const daysToMon = (8 - d.getDay()) % 7;
  d.setDate(d.getDate() + daysToMon);
  d.setHours(8, 30, 0, 0);
  return formatToLocalDateTime(d);
})();

const defaultRemovalDate = (() => {
  const start = new Date(defaultImplantDate);
  const end = new Date(start.getTime() + 101.0 * 3600000);
  return formatToLocalDateTime(end);
})();

const defaultPlaqueIdPrefix = `EP${defaultImplantDate.slice(0, 4)}-`;
const PLAQUE_ID_RE = /^EP\d{4}-\d{2,3}$/i;

const state = {
  patientName: '',
  patientMrn: '',
  plaqueId: defaultPlaqueIdPrefix, // Prefilled EPYYYY- (e.g. EP2026-98)
  eye: null,          // null (stand-by) | 'OD' | 'OS'
  plaqueMode: 'coms', // 'coms' | 'custom'
  customPlaqueId: 'conformer09',
  customRxTarget: '3:00', // '3:00' | '12:00' | '9:00' | '6:00' | 'ring_avg'
  plaqueSize: null,   // null (stand-by) | 10..22
  isNotched: null,    // null (stand-by) | false | true
  autoAimNotch: false, // Auto-track ONH when Notched plaque is selected; turns off on manual plaque rotation
  plaqueRotationDeg: 0,
  dataset: 'ps',      // 'ps' | 'tg129'
  model: 'line',      // 'line' | 'point'
  medium: 'tg43',     // 'tg43' | 'tg129_het'
  disabledSeedIds: new Set(),

  solveMode: 'activity', // 'activity' | 'duration' | 'dose'
  rxDoseGy: null,        // null (stand-by) | Gy
  tumorApexMm: null,     // null (stand-by) | mm
  rxToApex: true,        // ABS default: lock Rx Depth = Apex of Tumor
  comsMin5mm: false,     // Optional legacy COMS 5.0 mm minimum rule
  rxDepthMm: null,       // null (stand-by) | mm
  seedActivityU: 4.20,
  durationHours: 101.0,
  implantDate: defaultImplantDate,
  removalDate: defaultRemovalDate,

  tumorClockHour: 9.0,
  tumorLimbusArcMm: 18.0,
  tumorRotationDeg: 0,      // Independent elliptical tumor orientation (-180..+180 deg)
  tumorPosConfirmed: false, // Stand-by until user positions tumor on Fundus Map (or Load Example)
  noTumorMode: false,       // Post-excision mode: no discrete tumor mass, Rx Depth defined directly
  tumorShape: 'dome_peak:0.40', // 'dome' | 'dome_peak:<0..1>' | 'peak' | 'plateau' | 'mushroom'
  tumorWidthMm: null,    // null (stand-by) | mm
  tumorLengthMm: null,   // null (stand-by) | mm
  lockPlaqueToTumor: true,
  plaqueClockHour: 9.0,
  plaqueLimbusArcMm: 18.0,

  fundusView: 'posterior',
  showFundusIsodose: true,
  sliceIsoUnit: 'gy',
  showSliceIsodose: true,
  showComsPoints: true,
  showEyelid: true,
  activeRightTab: 'secondcheck',
  activeChartTab: 'dvh',
  tpsCompareValues: { ext_sclera: '', sclera: '', coms_5mm: '', eye_origin: '', opp_retina: '', rx: '' }
};

let viewport3D = null;
let plaqueLoader = null;
let fundusMap = null;
let sliceCanvas = null;
let sliceTransverseCanvas = null;
let dvhChart = null;
let pddChart = null;

let lastPlan = null;
let lastGrid3D = null;
let lastPlaqueFrame = null;
let lastSubstructures = null;
let redrawRaf = null;

// =========================================================================
// Required-Field Stand-By State & Yellow Highlighting
// =========================================================================
function getMissingRequiredFields() {
  const missing = [];
  if (!state.eye) missing.push('Treatment Site (OD/OS)');
  if (!state.noTumorMode) {
    if (!(state.tumorWidthMm > 0)) missing.push('Tumor W');
    if (!(state.tumorLengthMm > 0)) missing.push('Tumor L');
    if (!(state.tumorApexMm > 0)) missing.push('Tumor Height');
  }
  if (state.plaqueMode !== 'custom') {
    if (!state.plaqueSize) missing.push('Plaque Diameter');
    if (state.isNotched === null) missing.push('Plaque Shape');
  }
  if (state.solveMode !== 'dose' && !(state.rxDoseGy > 0)) missing.push('Rx Dose');
  const needsManualDepth = state.noTumorMode ? !state.comsMin5mm : (!state.rxToApex && !state.comsMin5mm);
  if (needsManualDepth && !(state.rxDepthMm > 0)) missing.push('Rx Depth');
  return missing;
}

function isPlanReady() {
  return getMissingRequiredFields().length === 0;
}

function updateRequiredFieldHighlights() {
  const toggle = (id, pending) => {
    const el = $(id);
    if (el) el.classList.toggle('field-required-pending', Boolean(pending));
  };
  toggle('patientName', !state.patientName.trim());
  toggle('patientMrn', !state.patientMrn.trim());
  toggle('plaqueId', !PLAQUE_ID_RE.test(state.plaqueId.trim()));
  toggle('eyeToggle', !state.eye);
  toggle('faceLateralityCard', !state.eye);
  toggle('tumorWidth', !state.noTumorMode && !(state.tumorWidthMm > 0));
  toggle('tumorLength', !state.noTumorMode && !(state.tumorLengthMm > 0));
  toggle('tumorApex', !state.noTumorMode && !(state.tumorApexMm > 0));
  const isCustom = state.plaqueMode === 'custom';
  toggle('plaqueSize', !isCustom && !state.plaqueSize);
  toggle('plaqueShapeToggle', !isCustom && state.isNotched === null);
  if ($('comsPlaqueControls')) $('comsPlaqueControls').classList.toggle('hidden', isCustom);
  if ($('customPlaqueControls')) $('customPlaqueControls').classList.toggle('hidden', !isCustom);
  if ($('datasetToggle')) {
    $('datasetToggle').style.opacity = isCustom ? '0.45' : '';
    $('datasetToggle').style.pointerEvents = isCustom ? 'none' : '';
  }
  toggle('rxDose', state.solveMode !== 'dose' && !(state.rxDoseGy > 0));
  const needsManualDepth = state.noTumorMode ? !state.comsMin5mm : (!state.rxToApex && !state.comsMin5mm);
  toggle('rxDepth', needsManualDepth && !(state.rxDepthMm > 0));
  const fundusPending = isPlanReady() && !state.tumorPosConfirmed;
  toggle('cardFundus', fundusPending);
  toggle('tumorPosReadout', fundusPending);
  if ($('fundusStandbyPill')) {
    $('fundusStandbyPill').textContent = state.noTumorMode
      ? '⚠ Confirm plaque location — drag plaque on Fundus Map or click Center on Cornea'
      : '⚠ Confirm tumor location — drag tumor on Fundus Map';
    $('fundusStandbyPill').classList.toggle('hidden', !fundusPending);
  }
  const tumorRotOverlay = document.querySelector('.fundus-tumor-rot-overlay');
  if (tumorRotOverlay) tumorRotOverlay.classList.toggle('hidden', state.noTumorMode);
  if ($('btnCenterCornea')) {
    $('btnCenterCornea').classList.toggle('active', state.plaqueLimbusArcMm <= -5.5);
  }
  if ($('btnAimNotch')) {
    $('btnAimNotch').classList.toggle('active', Boolean(state.autoAimNotch && state.isNotched));
  }
}

function drawStandbyCanvas(canvas, title, subtitle) {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 260;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#64748b';
  ctx.font = '600 13px Inter, Segoe UI, system-ui, sans-serif';
  ctx.fillText(title, w * 0.5, h * 0.5 - 9);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 11.5px Inter, Segoe UI, system-ui, sans-serif';
  ctx.fillText(subtitle, w * 0.5, h * 0.5 + 11);
}

function renderStandbyState() {
  lastPlan = null;
  lastGrid3D = null;
  lastPlaqueFrame = null;
  lastSubstructures = null;

  // Schedule day badges & T_eff (always active since schedule defaults to Next Mon -> +101 h)
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayBadgeFor = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `(${DAYS[d.getDay()]})`;
  };
  $('implantDayBadge').textContent = dayBadgeFor(state.implantDate);
  $('removalDayBadge').textContent = dayBadgeFor(state.removalDate);
  if ($('teffReadout')) {
    const lam = Math.LN2 / (59.43 * 24);
    const teff = (1 - Math.exp(-lam * state.durationHours)) / lam;
    $('teffReadout').textContent = `Decay-corrected T_eff: ${teff.toFixed(2)} hr (T½ = 59.43 d)`;
  }

  // Top physics badge & formalism label
  const isCustomMode = state.plaqueMode === 'custom';
  const effModel = state.model;
  const badge = $('physicsBadge');
  if (badge) {
    badge.textContent = `TG-43U1 ${effModel === 'line' ? 'Line' : 'Point'} · ${isCustomMode ? 'STL Exact' : state.dataset.toUpperCase()} Coords`;
    badge.classList.remove('het-active');
  }
  if ($('physicsFormalismLabel')) {
    $('physicsFormalismLabel').textContent = effModel === 'point'
      ? 'AAPM TG-43U1 1D Point-Source'
      : 'AAPM TG-43U1 2D Line-Source';
  }
  if (isCustomMode && $('customPlaqueBadge')) {
    const cDef = getCustomPlaqueDef(state.customPlaqueId);
    $('customPlaqueBadge').innerHTML =
      `<strong>BioMed Clear Resin</strong> · ${cDef.outerMajorMm.toFixed(1)} × ${cDef.outerMinorMm.toFixed(1)} mm · Ø ${cDef.corneaHoleDiamMm.toFixed(1)} mm Cornea Opening · No Gold Backing (TG-43U1)`;
  }

  // Sync Plaque Legend labels & swatch color (COMS gold vs Custom BioMed Clear Resin sky-blue)
  const customShort = isCustomMode ? getCustomPlaqueDef(state.customPlaqueId).shortName : 'COMS Plaque';
  if ($('layerPlaqueLabel')) $('layerPlaqueLabel').textContent = customShort;
  if ($('legendPlaqueLabel')) $('legendPlaqueLabel').textContent = isCustomMode ? customShort : 'Plaque';
  for (const dotId of ['layerPlaqueDot', 'legendPlaqueDot']) {
    const dot = $(dotId);
    if (!dot) continue;
    dot.style.background = isCustomMode ? '#7dd3fc' : '#eab308';
    dot.style.boxShadow = isCustomMode ? 'inset 0 0 0 1px #0284c7' : '';
  }
  if ($('toggleComsPtsBtn')) $('toggleComsPtsBtn').textContent = isCustomMode ? 'Ref Pts' : 'COMS Pts';
  if ($('toggleSliceIsoBtn')) $('toggleSliceIsoBtn').classList.toggle('active', Boolean(state.showSliceIsodose));

  if ($('toggleEyelidBtn')) {
    $('toggleEyelidBtn').classList.toggle('hidden', !isCustomMode);
    $('toggleEyelidBtn').classList.toggle('active', Boolean(state.showEyelid));
  }
  if ($('tabSecondCheckBtn')) $('tabSecondCheckBtn').textContent = isCustomMode ? 'Reference Dose Points' : 'COMS Central Axis Points';
  if ($('secondCheckPointColHdr')) $('secondCheckPointColHdr').textContent = isCustomMode ? 'Reference Point' : 'COMS Point';

  // Neutral / partial laterality face
  const isOD = state.eye === 'OD';
  const isOS = state.eye === 'OS';
  if ($('faceEyeOD')) $('faceEyeOD').classList.toggle('active', isOD);
  if ($('faceEyeOS')) $('faceEyeOS').classList.toggle('active', isOS);
  if ($('faceTagOD')) $('faceTagOD').classList.toggle('active', isOD);
  if ($('faceTagOS')) $('faceTagOS').classList.toggle('active', isOS);
  $('fundusEyePill').textContent = state.eye || '—';

  // Rotation dials (Plaque & Tumor)
  const rotDeg = Math.round(state.plaqueRotationDeg);
  $('plaqueRotationVal').textContent = rotDeg > 0 ? `+${rotDeg}°` : `${rotDeg}°`;
  if ($('plaqueRotHand')) $('plaqueRotHand').setAttribute('transform', `rotate(${rotDeg} 38 38)`);
  const tRotDeg = Math.round(state.tumorRotationDeg);
  if ($('tumorRotationVal')) $('tumorRotationVal').textContent = tRotDeg > 0 ? `+${tRotDeg}°` : `${tRotDeg}°`;
  if ($('tumorRotHand')) $('tumorRotHand').setAttribute('transform', `rotate(${tRotDeg} 38 38)`);

  // Recommended plaque banner (active as soon as W & L are entered, or post-excision note)
  const recBanner = $('plaqueRecBanner');
  const recBtn = $('btnApplyRecPlaque');
  if (state.noTumorMode) {
    recBanner.classList.remove('warn');
    $('plaqueRecText').textContent = 'Post-excision mode — select plaque diameter manually';
    recBtn.classList.add('hidden');
  } else if (state.tumorWidthMm > 0 && state.tumorLengthMm > 0) {
    const reqDia = Math.max(state.tumorWidthMm, state.tumorLengthMm) + 4.0;
    const recSize = PLAQUE_SIZES.find((s) => s >= reqDia) || 22;
    if (reqDia > 22) {
      recBanner.classList.add('warn');
      $('plaqueRecText').textContent = 'Exceeds 22 mm max COMS';
    } else if (!state.plaqueSize || state.plaqueSize < recSize) {
      recBanner.classList.add('warn');
      $('plaqueRecText').textContent = `Recommended: ≥ ${recSize} mm`;
    } else {
      recBanner.classList.remove('warn');
      $('plaqueRecText').textContent = `✓ Recommended: ≥ ${recSize} mm`;
    }
    recBtn.classList.toggle('hidden', state.plaqueSize === recSize);
    recBtn.textContent = `Use ${recSize} mm`;
    recBtn.dataset.recSize = String(recSize);
  } else {
    recBanner.classList.remove('warn');
    $('plaqueRecText').textContent = 'Enter Tumor W & L for COMS size recommendation';
    recBtn.classList.add('hidden');
  }

  // Tumor / Plaque position readout (fixed 2-line layout; hide coordinates until user confirms on Fundus Map)
  if (state.eye) {
    const posLabel = state.noTumorMode ? 'Plaque Position' : 'Position';
    if (state.tumorPosConfirmed) {
      const isCornea = state.plaqueLimbusArcMm <= -5.5;
      const tAnat = getClockAnatomicalLabel(state.tumorClockHour, state.eye);
      const locStr = isCornea
        ? 'Cornea Apex (Anterior Pole)'
        : `${formatClockHour(state.tumorClockHour)} ${tAnat} · ${state.tumorLimbusArcMm.toFixed(1)} mm from Limbus`;
      $('tumorPosReadout').innerHTML = `${posLabel}: ${locStr}<br><span class="hint">(Drag on Fundus Map)</span>`;
    } else {
      $('tumorPosReadout').innerHTML = `⚠ ${posLabel}: <span class="hint">Pending</span><br><span class="hint">Stand-By — <strong>drag ${state.noTumorMode ? 'plaque' : 'tumor'} on Fundus Map</strong></span>`;
    }
  } else {
    $('tumorPosReadout').innerHTML = `Position: <span class="hint">Pending</span><br><span class="hint">Select OD / OS to activate anatomical position</span>`;
  }

  // Stand-by seed strength & status
  if (state.solveMode === 'activity') $('seedActivity').value = '';
  $('seedActivity').placeholder = '—';
  if ($('totalActHint')) $('totalActHint').textContent = '—';
  $('hetCompareNote').textContent = 'Stand-by: complete highlighted required fields (or drop Order Form PDF / Load Example).';

  const standbyRow = (cols) => `<tr><td colspan="${cols}" style="text-align:center;color:#64748b;padding:18px 8px;">Stand-by — complete highlighted required inputs to compute dosimetry.</td></tr>`;
  $('secondCheckBody').innerHTML = standbyRow(4);
  $('substructureBody').innerHTML = standbyRow(5);
  $('seedPhysicsBody').innerHTML = standbyRow(6);


  drawStandbyCanvas($('fundusCanvas'), 'Retinal / Fundus Map — Stand-By', 'Complete highlighted required fields or drop Order Form PDF');
  if (state.plaqueSize && state.isNotched !== null && plaqueLoader) {
    const previewField = getPlaqueSeeds({
      size: state.plaqueSize,
      isNotched: state.isNotched,
      dataset: state.dataset,
      disabledIds: state.disabledSeedIds
    });
    const activeCnt = previewField.activeSeeds.length;
    const totalCap = previewField.totalCapacity;
    $('seedCountLabel').textContent = `Active Seeds: ${activeCnt}/${totalCap}`;
    if ($('skActiveSeedsVal')) $('skActiveSeedsVal').textContent = `${activeCnt}/${totalCap}`;
    if ($('btnLoadAllSeeds')) $('btnLoadAllSeeds').classList.toggle('active', totalCap > 0 && activeCnt === totalCap);
    plaqueLoader.render({
      plaqueSize: state.plaqueSize,
      isNotched: state.isNotched,
      doseField: previewField,
      dataset: state.dataset,
      rotationDeg: state.plaqueRotationDeg
    });
  } else {
    $('seedCountLabel').textContent = 'Active Seeds: —';
    if ($('skActiveSeedsVal')) $('skActiveSeedsVal').textContent = '—';
    if ($('btnLoadAllSeeds')) $('btnLoadAllSeeds').classList.remove('active');
    drawStandbyCanvas($('plaqueLoaderCanvas'), 'Plaque Seed Distribution — Stand-By', 'Select Plaque Diameter & Shape to view seed slots');
  }
  drawStandbyCanvas($('sliceCanvas'), '2D Meridional Dose Cross-Section — Stand-By', 'Awaiting required clinical inputs');
  drawStandbyCanvas($('sliceTransverseCanvas'), '2D Transverse Dose Cross-Section — Stand-By', 'Awaiting required clinical inputs');
  drawStandbyCanvas($('dvhCanvas'), 'Cumulative DVH — Stand-By', 'Awaiting plan calculation');
  drawStandbyCanvas($('pddCanvas'), 'Central-Axis PDD — Stand-By', 'Awaiting plan calculation');
  if (sliceCanvas) sliceCanvas.resetStandby();
  if (sliceTransverseCanvas) sliceTransverseCanvas.resetStandby();
  if ($('sharedComsLegend')) $('sharedComsLegend').classList.add('hidden');
  if ($('sliceTumorWarnBanner')) $('sliceTumorWarnBanner').classList.add('hidden');
  if ($('sliceZoomHint')) $('sliceZoomHint').textContent = 'Zoom 1.0x · Wheel zoom · Left-drag pan · Dbl-click reset (Synced)';
  if (viewport3D) viewport3D.setInteractive(false);
  if ($('viewport3dStandbyOverlay')) {
    if ($('viewport3dStandbyTitle')) $('viewport3dStandbyTitle').textContent = '3D Eye & COMS Plaque — Stand-By';
    if ($('viewport3dStandbySub')) $('viewport3dStandbySub').textContent = 'Awaiting required clinical inputs';
    $('viewport3dStandbyOverlay').classList.remove('hidden');
  }
}

// =========================================================================
// Core Recompute & Render Pipeline
// =========================================================================
function syncTumorShapeUI() {
  const s = state.tumorShape || 'dome';
  const isDomePeak = s === 'dome' || s === 'peak' || s.startsWith('dome_peak:');
  let pct = 0;
  if (s === 'peak') pct = 100;
  else if (s.startsWith('dome_peak:')) pct = Math.round((parseFloat(s.slice(10)) || 0) * 100);

  const wrap = $('domePeakSliderWrap');
  const slider = $('tumorShapeSlider');
  const bDome = $('btnShapeDome');
  const bPeak = $('btnShapePeak');
  if (wrap) wrap.classList.toggle('active', isDomePeak);
  if (slider) {
    if (isDomePeak) slider.value = String(pct);
    slider.disabled = state.noTumorMode;
  }
  if (bDome) {
    bDome.classList.toggle('active', isDomePeak && pct === 0);
    bDome.disabled = state.noTumorMode;
  }
  if (bPeak) {
    bPeak.classList.toggle('active', isDomePeak && pct === 100);
    bPeak.disabled = state.noTumorMode;
  }
  if ($('tumorShapeToggle')) {
    setSegmentedActive('tumorShapeToggle', 'data-tshape', isDomePeak ? '' : s);
    $('tumorShapeToggle').querySelectorAll('button').forEach((b) => { b.disabled = state.noTumorMode; });
  }
  if ($('tumorShapeRow')) $('tumorShapeRow').style.opacity = state.noTumorMode ? '0.45' : '';
}

function recomputeAll(skip3DGrid = false) {
  // Sync Post-Excision (No Discrete Tumor) input locks
  $('tumorWidth').disabled = state.noTumorMode;
  $('tumorLength').disabled = state.noTumorMode;
  $('tumorApex').disabled = state.noTumorMode;
  $('rxToApex').disabled = state.noTumorMode;
  syncTumorShapeUI();
  if ($('lockPlaqueWrap')) {
    $('lockPlaqueWrap').style.opacity = state.noTumorMode ? '0.45' : '';
    $('lockPlaqueToTumor').disabled = state.noTumorMode;
  }

  // Rx Depth mode: 1) Post-excision (COMS 5 mm or custom depth), 2) Legacy COMS 5.0 mm min rule, 3) ABS Apex of Tumor lock, 4) Manual custom depth
  if (state.noTumorMode) {
    state.rxToApex = false;
    $('rxToApex').checked = false;
    if (state.comsMin5mm) {
      state.rxDepthMm = 5.0;
      $('rxDepth').value = '5.0';
      $('rxDepth').disabled = true;
    } else {
      $('rxDepth').disabled = false;
    }
  } else if (state.comsMin5mm) {
    state.rxDepthMm = state.tumorApexMm > 0 ? Math.max(5.0, state.tumorApexMm) : null;
    $('rxDepth').value = state.rxDepthMm !== null ? state.rxDepthMm.toFixed(1) : '';
    $('rxDepth').disabled = true;
  } else if (state.rxToApex) {
    state.rxDepthMm = state.tumorApexMm > 0 ? state.tumorApexMm : null;
    $('rxDepth').value = state.rxDepthMm !== null ? state.rxDepthMm.toFixed(1) : '';
    $('rxDepth').disabled = true;
  } else {
    $('rxDepth').disabled = false;
  }

  // Dynamic Rx Depth basis label (updates immediately even during Stand-By!)
  const rxBasisLive = state.noTumorMode
    ? (state.comsMin5mm ? '(COMS 5 mm)' : '(Custom)')
    : (state.comsMin5mm && (!(state.tumorApexMm > 0) || state.tumorApexMm < 5.0))
      ? '(COMS 5 mm)'
      : state.rxToApex
        ? '(Apex of Tumor)'
        : '(Custom)';
  if ($('rxDepthBasisLabel')) $('rxDepthBasisLabel').textContent = rxBasisLive;

  // Enforce Plaque-to-Tumor lock (always synced in post-excision mode so Fundus drag moves plaque)
  if (state.lockPlaqueToTumor || state.noTumorMode) {
    state.plaqueClockHour = state.tumorClockHour;
    state.plaqueLimbusArcMm = state.tumorLimbusArcMm;
  }

  // Enforce 10 mm Round-only & ON sheath check (COMS plaques only)
  state.plaqueSheathLimited = false;
  if (state.plaqueMode !== 'custom') {
    if (state.plaqueSize === 10 && state.isNotched !== false) {
      state.isNotched = false;
      state.autoAimNotch = false;
      setSegmentedActive('plaqueShapeToggle', 'data-shape', 'round');
    }
    $('btnShapeNotched').disabled = state.plaqueSize === 10;

    // Check ON sheath collision (always allow placement to follow tumor or manual right-drag; warn on overlap)
    if (state.eye && state.plaqueSize && state.isNotched !== null) {
      const clamped = clampPlaqueOutsideOpticNerveSheath({
        eye: state.eye,
        clockHour: state.plaqueClockHour,
        limbusArcMm: state.plaqueLimbusArcMm,
        plaqueSize: state.plaqueSize,
        isNotched: state.isNotched,
        rotationDeg: state.plaqueRotationDeg,
        autoAimNotch: state.autoAimNotch
      });
      if (clamped.clamped) {
        state.plaqueSheathLimited = true;
      }
    }

    // Auto-aim Notch -> ON whenever active on a Notched plaque
    if (state.autoAimNotch && state.isNotched && state.eye) {
      state.plaqueRotationDeg = computeAimNotchToOnhDeg(state.eye, state.plaqueClockHour, state.plaqueLimbusArcMm);
    }
  }

  updateRequiredFieldHighlights();
  if (!isPlanReady()) {
    renderStandbyState();
    return;
  }

  // Solve COMS or Custom Plaque physics (respects user's TG-43 Line / Point source toggle)
  const plan = solveComsPlan({
    plaqueMode: state.plaqueMode,
    customPlaqueId: state.customPlaqueId,
    customRxTarget: state.customRxTarget,
    plaqueSize: state.plaqueSize || 24,
    isNotched: state.plaqueMode === 'custom' ? false : state.isNotched,
    dataset: state.dataset,
    model: state.model,
    medium: state.plaqueMode === 'custom' ? 'tg43' : state.medium,
    disabledIds: state.disabledSeedIds,
    solveMode: state.solveMode,
    rxDoseGy: state.rxDoseGy,
    rxDepthMm: state.rxDepthMm,
    seedActivityU: state.seedActivityU,
    durationHours: state.durationHours
  });
  lastPlan = plan;

  // Sync solved output back into disabled input box
  if (state.solveMode === 'activity') {
    state.seedActivityU = plan.seedActivityU;
    $('seedActivity').value = plan.seedActivityU.toFixed(3);
  } else if (state.solveMode === 'duration') {
    state.durationHours = plan.durationHours;
    $('durationHours').value = plan.durationFeasible ? plan.durationHours.toFixed(1) : 'N/A';
    syncRemovalFromDuration();
  } else if (state.solveMode === 'dose') {
    state.rxDoseGy = plan.rxDoseGy;
    $('rxDose').value = plan.rxDoseGy.toFixed(1);
  }

  // Build 3D grid & Plaque Frame
  if (!skip3DGrid || !lastGrid3D) {
    lastGrid3D = plan.doseField.buildFastGrid3D();
  }
  lastPlaqueFrame = computePlaqueFrame({
    clockHour: state.plaqueClockHour,
    limbusArcMm: state.plaqueLimbusArcMm,
    rotationDeg: state.plaqueRotationDeg
  });

  // Evaluate 3D ocular substructures (exact multi-seed TG-43 / TG-129)
  const structures = buildSubstructureSamples({
    eye: state.eye,
    noTumorMode: state.noTumorMode,
    tumorShape: state.tumorShape,
    tumorClockHour: state.tumorClockHour,
    tumorLimbusArcMm: state.tumorLimbusArcMm,
    tumorWidthMm: state.tumorWidthMm,
    tumorLengthMm: state.tumorLengthMm,
    tumorApexMm: state.tumorApexMm,
    tumorRotationDeg: state.tumorRotationDeg,
    plaqueFrame: lastPlaqueFrame,
    plaqueSizeMm: state.plaqueSize
  });

  lastSubstructures = evaluateSubstructureDoses({
    structures,
    plaqueFrame: lastPlaqueFrame,
    doseField: plan.doseField,
    doseScaleGyPerUnitRate: plan.doseScaleGyPerUnitRate,
    rxDoseGy: plan.rxDoseGy
  });

  updateReadouts(plan, lastSubstructures);
  renderAllVisuals();
}

function updateReadouts(plan, subs) {
  // Top physics badge & formalism label
  const isCustomMode = state.plaqueMode === 'custom';
  const effModel = state.model;
  const badge = $('physicsBadge');
  if (badge) {
    badge.textContent = `TG-43U1 ${effModel === 'line' ? 'Line' : 'Point'} · ${isCustomMode ? 'STL Exact' : state.dataset.toUpperCase()} Coords`;
    badge.classList.remove('het-active');
  }
  if ($('physicsFormalismLabel')) {
    $('physicsFormalismLabel').textContent = effModel === 'point'
      ? 'AAPM TG-43U1 1D Point-Source'
      : 'AAPM TG-43U1 2D Line-Source';
  }
  if (isCustomMode && $('customPlaqueBadge')) {
    const cDef = getCustomPlaqueDef(state.customPlaqueId);
    $('customPlaqueBadge').innerHTML =
      `<strong>BioMed Clear Resin</strong> · ${cDef.outerMajorMm.toFixed(1)} × ${cDef.outerMinorMm.toFixed(1)} mm · Ø ${cDef.corneaHoleDiamMm.toFixed(1)} mm Cornea Opening · No Gold Backing (TG-43U1)`;
  }

  // Sync Plaque Legend labels & swatch color (COMS gold vs Custom BioMed Clear Resin sky-blue)
  const customShort = isCustomMode ? getCustomPlaqueDef(state.customPlaqueId).shortName : 'COMS Plaque';
  if ($('layerPlaqueLabel')) $('layerPlaqueLabel').textContent = customShort;
  if ($('legendPlaqueLabel')) $('legendPlaqueLabel').textContent = isCustomMode ? customShort : 'Plaque';
  for (const dotId of ['layerPlaqueDot', 'legendPlaqueDot']) {
    const dot = $(dotId);
    if (!dot) continue;
    dot.style.background = isCustomMode ? '#7dd3fc' : '#eab308';
    dot.style.boxShadow = isCustomMode ? 'inset 0 0 0 1px #0284c7' : '';
  }
  if ($('toggleComsPtsBtn')) $('toggleComsPtsBtn').textContent = isCustomMode ? 'Ref Pts' : 'COMS Pts';
  if ($('toggleSliceIsoBtn')) $('toggleSliceIsoBtn').classList.toggle('active', Boolean(state.showSliceIsodose));

  if ($('toggleEyelidBtn')) {
    $('toggleEyelidBtn').classList.toggle('hidden', !isCustomMode);
    $('toggleEyelidBtn').classList.toggle('active', Boolean(state.showEyelid));
  }
  if ($('tabSecondCheckBtn')) $('tabSecondCheckBtn').textContent = isCustomMode ? 'Reference Dose Points' : 'COMS Central Axis Points';
  if ($('secondCheckPointColHdr')) $('secondCheckPointColHdr').textContent = isCustomMode ? 'Reference Point' : 'COMS Point';

  // Slider & hint labels + Rotary Clock-Hand Dial
  $('seedCountLabel').textContent = `Active Seeds: ${plan.activeCount}/${plan.totalCapacity}`;
  if ($('skActiveSeedsVal')) $('skActiveSeedsVal').textContent = `${plan.activeCount}/${plan.totalCapacity}`;
  const allLoaded = plan.totalCapacity > 0 && plan.activeCount === plan.totalCapacity;
  if ($('btnLoadAllSeeds')) $('btnLoadAllSeeds').classList.toggle('active', allLoaded);
  const rotDeg = Math.round(state.plaqueRotationDeg);
  $('plaqueRotationVal').textContent = rotDeg > 0 ? `+${rotDeg}°` : `${rotDeg}°`;
  const rotHand = $('plaqueRotHand');
  if (rotHand) rotHand.setAttribute('transform', `rotate(${rotDeg} 38 38)`);
  const rotDial = $('plaqueRotDial');
  if (rotDial) rotDial.setAttribute('aria-valuenow', String(rotDeg));
  const tRotDeg = Math.round(state.tumorRotationDeg);
  if ($('tumorRotationVal')) $('tumorRotationVal').textContent = tRotDeg > 0 ? `+${tRotDeg}°` : `${tRotDeg}°`;
  if ($('tumorRotHand')) $('tumorRotHand').setAttribute('transform', `rotate(${tRotDeg} 38 38)`);
  if ($('tumorRotDial')) $('tumorRotDial').setAttribute('aria-valuenow', String(tRotDeg));
  if ($('totalActHint')) {
    $('totalActHint').textContent = `${plan.totalActivityU.toFixed(2)} U`;
  }
  if ($('teffReadout')) {
    $('teffReadout').textContent = `Decay-corrected T_eff: ${plan.tEffHours.toFixed(2)} hr (T½ = 59.43 d)`;
  }

  // Update live day-of-week badges (e.g., "(Mon)", "(Fri)") next to Implant & Removal labels
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayBadgeFor = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `(${DAYS[d.getDay()]})`;
  };
  $('implantDayBadge').textContent = dayBadgeFor(state.implantDate);
  $('removalDayBadge').textContent = dayBadgeFor(state.removalDate);

  // Dynamic Rx Depth basis label
  const isCustomPlan = state.plaqueMode === 'custom';
  const rxBasisText = isCustomPlan
    ? (state.customRxTarget === 'ring_avg'
        ? '(Active-Slot Avg)'
        : `(Under Ring · ${state.customRxTarget})`)
    : state.noTumorMode
      ? (state.comsMin5mm ? '(COMS 5 mm)' : '(Custom)')
      : (state.comsMin5mm && state.tumorApexMm < 5.0)
        ? '(COMS 5 mm)'
        : (state.rxToApex || Math.abs(plan.rxDepthMm - state.tumorApexMm) < 0.05)
          ? '(Apex of Tumor)'
          : '(Custom)';
  $('rxDepthBasisLabel').textContent = rxBasisText;

  // COMS Recommended Plaque Size: smallest standard COMS >= max(W, L) + 4 mm
  const recBanner = $('plaqueRecBanner');
  const recBtn = $('btnApplyRecPlaque');
  if (state.noTumorMode) {
    recBanner.classList.remove('warn');
    $('plaqueRecText').textContent = 'Post-excision mode — select plaque diameter manually';
    recBtn.classList.add('hidden');
  } else {
    const maxBase = Math.max(state.tumorWidthMm, state.tumorLengthMm);
    const reqDia = maxBase + 4.0;
    const recSize = PLAQUE_SIZES.find((s) => s >= reqDia) || 22;
    if (reqDia > 22) {
      recBanner.classList.add('warn');
      $('plaqueRecText').textContent = 'Exceeds 22 mm max COMS';
      recBtn.classList.toggle('hidden', state.plaqueSize === 22);
      recBtn.textContent = 'Use 22 mm';
      recBtn.dataset.recSize = '22';
    } else if (state.plaqueSize < recSize) {
      recBanner.classList.add('warn');
      $('plaqueRecText').textContent = `Recommended: ≥ ${recSize} mm`;
      recBtn.classList.remove('hidden');
      recBtn.textContent = `Use ${recSize} mm`;
      recBtn.dataset.recSize = String(recSize);
    } else {
      recBanner.classList.remove('warn');
      $('plaqueRecText').textContent = `✓ Recommended: ≥ ${recSize} mm`;
      recBtn.classList.toggle('hidden', state.plaqueSize === recSize);
      recBtn.textContent = `Use ${recSize} mm`;
      recBtn.dataset.recSize = String(recSize);
    }
  }

  const isCornea = state.plaqueLimbusArcMm <= -5.5;
  const tAnat = getClockAnatomicalLabel(state.tumorClockHour, state.eye);
  const posPrefix = state.noTumorMode ? 'Plaque Position' : 'Position';
  const locText = isCornea
    ? 'Cornea Apex (Anterior Pole)'
    : `${formatClockHour(state.tumorClockHour)} ${tAnat} · ${state.tumorLimbusArcMm.toFixed(1)} mm from Limbus`;
  const sheathTag = state.plaqueSheathLimited
    ? ' · <strong style="color:#dc2626;">⚠ ON sheath collision</strong>'
    : '';
  const dragHint = (!state.lockPlaqueToTumor && !state.noTumorMode)
    ? '(Left-drag: Tumor · Right-drag: Plaque)'
    : '(Drag on Fundus Map)';
  $('tumorPosReadout').innerHTML = state.tumorPosConfirmed
    ? `${posPrefix}: ${locText}<br><span class="hint">${dragHint}</span>${sheathTag}`
    : `⚠ ${posPrefix}: <span class="hint">Not yet confirmed</span><br><span class="hint">Stand-By — <strong>drag ${state.noTumorMode ? 'plaque' : 'tumor'} on Fundus Map</strong></span>`;

  if ($('plaqueClockVal')) {
    const pAnat = getClockAnatomicalLabel(state.plaqueClockHour, state.eye);
    $('plaqueClockVal').textContent = `${formatClockHour(state.plaqueClockHour)} · ${pAnat}`;
  }
  if ($('plaqueLimbusVal')) $('plaqueLimbusVal').textContent = `${state.plaqueLimbusArcMm.toFixed(1)} mm`;
  $('fundusEyePill').textContent = state.eye;

  // Sync 3D Anatomical Laterality Face (OD = Patient Right / Viewer Left, OS = Patient Left / Viewer Right)
  const isOD = state.eye === 'OD';
  if ($('faceEyeOD')) $('faceEyeOD').classList.toggle('active', isOD);
  if ($('faceEyeOS')) $('faceEyeOS').classList.toggle('active', !isOD);
  if ($('faceTagOD')) $('faceTagOD').classList.toggle('active', isOD);
  if ($('faceTagOS')) $('faceTagOS').classList.toggle('active', !isOD);

  const note = $('hetCompareNote');
  if (isCustomPlan) {
    const corneaStr = Number.isFinite(plan.customCorneaCenterGy)
      ? ` · Cornea Axis (${plan.rxDepthMm.toFixed(1)} mm): ${plan.customCorneaCenterGy.toFixed(1)} Gy`
      : '';
    note.textContent = `BioMed Clear Resin (No Gold Backing) — Water-Equivalent TG-43U1 (TG-129 HCF N/A)${corneaStr}`;
    if ($('pddChartTitle')) {
      $('pddChartTitle').textContent = 'Depth-Dose Through Rx Point & Eye Center (TG-43U1)';
    }
  } else {
    note.textContent = `IAI-125A EGSnrc Heterogeneity-corrected dose (Lee/Kim 2024, ${state.plaqueSize} mm) @ Rx depth is ${plan.comsPointsHet.rx.toFixed(1)} Gy (${plan.hetVsTg43Pct.toFixed(1)}% vs TG-43U1)`;
    if ($('pddChartTitle')) {
      $('pddChartTitle').textContent = 'Central-Axis Depth-Dose (TG-43U1 vs TG-129)';
    }
  }

  // Tab 1: 3D Substructures Table (remains Stand-By until Fundus location is confirmed)
  if (!state.tumorPosConfirmed) {
    $('substructureBody').innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:18px 8px;">Stand-by — confirm ${state.noTumorMode ? 'plaque' : 'tumor'} location on the Retinal / Fundus Map to compute 3D OAR doses.</td></tr>`;
  } else {
    $('substructureBody').innerHTML = subs.results.map((r) => {
      const col4 = r.isTarget
        ? `<strong>${r.d95.toFixed(1)} Gy</strong> <span class="hint">(${r.v100Pct.toFixed(0)}%)</span>`
        : r.limitGy
          ? `<span class="status-${r.status}">&lt; ${r.limitGy} Gy</span>`
          : '<span class="hint">Ref</span>';
      return `<tr data-tip-title="${r.name}" data-tip-sub="${r.limitNote} · D90: ${r.d90.toFixed(1)} Gy · D50: ${r.d50.toFixed(1)} Gy">
        <td><span class="st-name"><i class="ldot" style="background:${r.color}"></i>${r.name}</span></td>
        <td><strong>${r.dMax.toFixed(1)}</strong></td>
        <td>${r.dMean.toFixed(1)}</td>
        <td>${col4}</td>
        <td>${r.minDistMm.toFixed(1)}</td>
      </tr>`;
    }).join('');
  }

  // Tab 2: COMS Central-Axis Reference Points (or Custom Conformer Ring Rx + Cornea Axis)
  const pts = isCustomPlan
    ? [
        { id: 'rx', name: `Ring Rx (${plan.rxPointLocal?.label || state.customRxTarget + ', ' + plan.rxDepthMm.toFixed(1) + ' mm'})`, color: COMS_RX_POINT_COLOR, doseOverride: plan.comsPoints.rx },
        { id: 'cornea_axis', name: `Cornea Center (${plan.rxDepthMm.toFixed(1)} mm depth)`, color: '#0284c7', doseOverride: plan.customCorneaCenterGy ?? 0 },
        ...COMS_REF_POINTS
      ]
    : [
        ...COMS_REF_POINTS,
        { id: 'rx', name: `Rx Point (${plan.rxDepthMm.toFixed(1)} mm)`, color: COMS_RX_POINT_COLOR }
      ];
  $('secondCheckBody').innerHTML = pts.map((pt) => {
    const doseGy = pt.doseOverride !== undefined ? pt.doseOverride : plan.comsPoints[pt.id];
    const rateCGyHr = plan.tEffHours > 0 ? (doseGy / plan.tEffHours) * 100.0 : 0;
    const pctRx = plan.rxDoseGy > 0 ? (doseGy / plan.rxDoseGy) * 100.0 : 0;
    const rowStyle = pt.id === 'rx' ? ' style="background:#f0f9ff;font-weight:700;"' : '';
    return `<tr${rowStyle}>
      <td><span class="st-name"><i class="ldot" style="background:${pt.color}"></i>${pt.name}</span></td>
      <td><strong>${doseGy.toFixed(2)}</strong></td>
      <td>${rateCGyHr.toFixed(1)}</td>
      <td>${pctRx.toFixed(1)}%</td>
    </tr>`;
  }).join('');

  // Tab 3: Seed-by-Seed TG-43 Physics Check
  $('seedPhysicsBody').innerHTML = plan.seedBreakdownRx.rows.map((s) => `
    <tr>
      <td><strong>${s.displayId}</strong></td>
      <td>${s.rMm.toFixed(2)}</td>
      <td>${s.thetaDeg.toFixed(1)}</td>
      <td>${s.g.toFixed(4)}</td>
      <td>${s.F.toFixed(4)}</td>
      <td><strong>${s.doseGy.toFixed(3)}</strong></td>
    </tr>
  `).join('') + `
    <tr style="background:#f0f9ff;font-weight:700;">
      <td colspan="5" style="text-align:right;">Total @ Rx (${plan.rxDepthMm.toFixed(1)} mm):</td>
      <td>${plan.seedBreakdownRx.totalGy.toFixed(3)}</td>
    </tr>
  `;
}

function renderAllVisuals() {
  if (!lastPlan || !lastPlaqueFrame || !lastGrid3D) return;

  if (!state.tumorPosConfirmed) {
    // Keep 3D Eye Viewport in Stand-By until user confirms tumor/plaque location on the Fundus Map
    if (viewport3D) viewport3D.setInteractive(false);
    if ($('viewport3dStandbyOverlay')) {
      if ($('viewport3dStandbyTitle')) $('viewport3dStandbyTitle').textContent = '3D Eye & COMS Plaque — Stand-By';
      if ($('viewport3dStandbySub')) {
        $('viewport3dStandbySub').textContent = `Confirm ${state.noTumorMode ? 'plaque' : 'tumor'} location on the Retinal / Fundus Map`;
      }
      $('viewport3dStandbyOverlay').classList.remove('hidden');
    }
    render2DCanvases();
    return;
  }

  if ($('viewport3dStandbyOverlay')) $('viewport3dStandbyOverlay').classList.add('hidden');
  if (viewport3D) viewport3D.setInteractive(true);

  viewport3D.updateScene({
    eye: state.eye,
    noTumorMode: state.noTumorMode,
    tumorShape: state.tumorShape,
    plaqueSize: state.plaqueSize,
    isNotched: state.isNotched,
    tumorClockHour: state.tumorClockHour,
    tumorLimbusArcMm: state.tumorLimbusArcMm,
    tumorWidthMm: state.tumorWidthMm,
    tumorLengthMm: state.tumorLengthMm,
    tumorApexMm: state.tumorApexMm,
    tumorRotationDeg: state.tumorRotationDeg,
    plaqueFrame: lastPlaqueFrame,
    doseField: lastPlan.doseField,
    grid3D: lastGrid3D,
    doseScaleGyPerUnitRate: lastPlan.doseScaleGyPerUnitRate,
    rxDoseGy: lastPlan.rxDoseGy
  });

  render2DCanvases();
}

function render2DCanvases() {
  if (!lastPlan || !lastPlaqueFrame || !lastGrid3D) return;

  plaqueLoader.render({
    plaqueSize: state.plaqueSize,
    isNotched: state.isNotched,
    doseField: lastPlan.doseField,
    dataset: state.dataset,
    rotationDeg: state.plaqueRotationDeg,
    customRxPoints: lastPlan.customRxInfo?.points || null
  });

  fundusMap.render({
    eye: state.eye,
    noTumorMode: state.noTumorMode,
    viewMode: state.fundusView,
    showIsodose: state.showFundusIsodose,
    tumorRotationDeg: state.tumorRotationDeg,
    tumorClockHour: state.tumorClockHour,
    tumorLimbusArcMm: state.tumorLimbusArcMm,
    tumorWidthMm: state.tumorWidthMm,
    tumorLengthMm: state.tumorLengthMm,
    plaqueFrame: lastPlaqueFrame,
    plaqueSize: state.plaqueSize,
    isNotched: state.isNotched,
    doseField: lastPlan.doseField,
    grid3D: lastGrid3D,
    doseScaleGyPerUnitRate: lastPlan.doseScaleGyPerUnitRate,
    rxDoseGy: lastPlan.rxDoseGy
  });

  // Always render Central-Axis / Ring Radial PDD (independent of Fundus tumor location)
  pddChart.render({
    pddCurve: lastPlan.pddCurve,
    rxDepthMm: lastPlan.rxDepthMm,
    rxDoseGy: lastPlan.rxDoseGy,
    medium: state.medium,
    isCustom: state.plaqueMode === 'custom'
  });

  // Keep 2D Orthogonal Slices & DVH in Stand-By until Fundus location is confirmed
  if (!state.tumorPosConfirmed) {
    const locMsg = `Confirm ${state.noTumorMode ? 'plaque' : 'tumor'} location on the Retinal / Fundus Map`;
    if ($('sharedComsLegend')) $('sharedComsLegend').classList.add('hidden');
    if ($('sliceTumorWarnBanner')) $('sliceTumorWarnBanner').classList.add('hidden');
    if (sliceCanvas) sliceCanvas.resetStandby();
    if (sliceTransverseCanvas) sliceTransverseCanvas.resetStandby();
    drawStandbyCanvas($('sliceCanvas'), '2D Meridional Dose Cross-Section — Stand-By', locMsg);
    drawStandbyCanvas($('sliceTransverseCanvas'), '2D Transverse Dose Cross-Section — Stand-By', locMsg);
    drawStandbyCanvas($('dvhCanvas'), 'Cumulative DVH — Stand-By', locMsg);
    return;
  }

  // Update shared COMS legend BEFORE rendering 2D canvases so flex widths are finalized (prevents aspect-ratio stretch!)
  const sharedLeg = $('sharedComsLegend');
  if (sharedLeg) {
    if (state.showComsPoints) {
      const legPts = [
        ...COMS_REF_POINTS,
        { id: 'rx', shortName: `Rx Point (${lastPlan.rxDepthMm.toFixed(1)} mm)`, color: COMS_RX_POINT_COLOR }
      ];
      const legTitle = state.plaqueMode === 'custom' ? 'Ref Points' : 'COMS Axis';
      const conjLegHtml = (state.plaqueMode === 'custom' && state.showEyelid)
        ? `<div class="leg-title" style="margin-top:8px;padding-top:6px;border-top:1px solid #e2e8f0;">Conjunctiva</div>
           <div class="leg-row"><i class="leg-dot" style="background:#eab308"></i><span>Bulbar Conj.</span></div>
           <div class="leg-row"><i class="leg-dot" style="background:#e11d48"></i><span>Fornix</span></div>
           <div class="leg-row"><i class="leg-dot" style="background:#10b981"></i><span>Palpebral Conj.</span></div>`
        : '';
      sharedLeg.innerHTML = `<div class="leg-title">${legTitle}</div>` + legPts.map((pt) =>
        `<div class="leg-row${pt.id === 'rx' ? ' is-rx' : ''}"><i class="leg-dot" style="background:${pt.color}"></i><span>${pt.shortName}</span></div>`
      ).join('') + conjLegHtml;
      sharedLeg.classList.remove('hidden');
    } else {
      sharedLeg.classList.add('hidden');
    }
  }

  const commonSliceParams = {
    eye: state.eye,
    noTumorMode: state.noTumorMode,
    customRxTarget: state.customRxTarget,
    customRxPoints: lastPlan.customRxInfo?.points || null,
    tumorShape: state.tumorShape,
    plaqueSize: state.plaqueSize,
    plaqueFrame: lastPlaqueFrame,
    tumorClockHour: state.tumorClockHour,
    tumorLimbusArcMm: state.tumorLimbusArcMm,
    tumorWidthMm: state.tumorWidthMm,
    tumorLengthMm: state.tumorLengthMm,
    tumorApexMm: state.tumorApexMm,
    tumorRotationDeg: state.tumorRotationDeg,
    doseField: lastPlan.doseField,
    grid3D: lastGrid3D,
    doseScaleGyPerUnitRate: lastPlan.doseScaleGyPerUnitRate,
    rxDoseGy: lastPlan.rxDoseGy,
    rxDepthMm: lastPlan.rxDepthMm,
    isodoseUnit: state.sliceIsoUnit,
    showIsodose: state.showSliceIsodose,
    showComsPoints: state.showComsPoints,
    showEyelid: state.plaqueMode === 'custom' && state.showEyelid,
    showLegendBox: false,
    layers: viewport3D.layerVisibility
  };
  sliceCanvas.render({ ...commonSliceParams, planeMode: 'meridional' });
  if (sliceTransverseCanvas) {
    sliceTransverseCanvas.render({ ...commonSliceParams, planeMode: 'transverse' });
  }

  if (lastSubstructures) {
    dvhChart.render({
      results: lastSubstructures.results,
      dvhMaxGy: lastSubstructures.dvhMaxGy,
      nBins: lastSubstructures.nBins,
      rxDoseGy: lastPlan.rxDoseGy
    });
  }
  const tumorWarnEl = $('sliceTumorWarnBanner');
  if (tumorWarnEl) {
    const tumorRes = lastSubstructures?.results?.find((r) => r.isTarget);
    const maxBase = Math.max(state.tumorWidthMm || 0, state.tumorLengthMm || 0);
    const isWideLow = !state.noTumorMode && maxBase >= 10.0 && (state.tumorApexMm || 0) <= 4.2;
    const isPartialV100 = !state.noTumorMode && tumorRes && tumorRes.v100Pct < 98.0;
    if (isPartialV100 || isWideLow) {
      const v100Str = tumorRes ? ` (Schematic V100 = ${tumorRes.v100Pct.toFixed(1)}%)` : '';
      tumorWarnEl.innerHTML =
        `<strong>⚠ Schematic Tumor Shape Caution${v100Str}:</strong> ` +
        `The drawn tumor contour is a simplified geometric depiction. For wide-base / low-apex tumors, ` +
        `peripheral 100% Rx coverage depends on actual tumor shape — verify lesion shape &amp; margins on <strong>B-scan US / OCT</strong>.`;
      tumorWarnEl.classList.remove('hidden');
    } else {
      tumorWarnEl.classList.add('hidden');
    }
  }
}

function schedule2DRedraw() {
  if (redrawRaf) return;
  redrawRaf = requestAnimationFrame(() => {
    redrawRaf = null;
    render2DCanvases();
  });
}

// =========================================================================
// Timing Helpers (Split Date + Custom Time Picker + UM Paired Rules)
// =========================================================================
const UM_PAIRED_REMOVAL_TIMES = {
  '08:30': { h: 13, m: 30 }, // +4 days -> 101.0 h
  '10:30': { h: 14, m: 0 },  // +4 days -> 99.5 h
  '12:30': { h: 14, m: 30 }, // +4 days -> 98.0 h
  '14:30': { h: 15, m: 0 }   // +4 days -> 96.5 h
};

function parseFlexibleTime24(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  // Match "8:30", "08:30", "1:30 pm", "13:30", or 4-digit "0830" / "1330"
  let m = s.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (!m) {
    const compact = s.match(/^(\d{2})(\d{2})\s*(am|pm)?$/i);
    if (compact) m = compact;
  }
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const ampm = m[3] ? m[3].toLowerCase() : null;
  if (ampm === 'pm' && h < 12) h += 12;
  if (ampm === 'am' && h === 12) h = 0;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function splitIsoDateTime(iso) {
  if (!iso || !iso.includes('T')) return { date: '', time: '' };
  const [d, t] = iso.split('T');
  return { date: d, time: (t || '').slice(0, 5) };
}

function formatDisplayDate(isoDate) {
  if (!isoDate) return '--/--/----';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[1]}/${parts[2]}/${parts[0]}`;
}

function syncScheduleInputsFromState() {
  const imp = splitIsoDateTime(state.implantDate);
  const rem = splitIsoDateTime(state.removalDate);
  if ($('implantDateText')) $('implantDateText').textContent = formatDisplayDate(imp.date);
  if ($('implantTimeInput')) {
    $('implantTimeInput').value = imp.time;
    $('implantTimeInput').classList.remove('input-invalid');
  }
  if ($('removalDateText')) $('removalDateText').textContent = formatDisplayDate(rem.date);
  if ($('removalTimeInput')) {
    $('removalTimeInput').value = rem.time;
    $('removalTimeInput').classList.remove('input-invalid');
  }
  if ($('implantTimeMenu')) {
    $('implantTimeMenu').querySelectorAll('.time-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.time === imp.time);
    });
  }
  if ($('removalTimeMenu')) {
    $('removalTimeMenu').querySelectorAll('.time-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.time === rem.time);
    });
  }
  validateScheduleBanner();
}

function validateScheduleBanner() {
  const banner = $('scheduleWarnBanner');
  if (!banner) return;
  const warnings = [];
  let hasError = false;
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const start = state.implantDate ? new Date(state.implantDate) : null;
  const end = state.removalDate ? new Date(state.removalDate) : null;
  const validStart = start && !Number.isNaN(start.getTime());
  const validEnd = end && !Number.isNaN(end.getTime());

  if (validStart && validEnd) {
    const diffH = (end - start) / 3600000;
    if (diffH <= 0) {
      hasError = true;
      warnings.push(`Removal Date/Time (${formatDisplayDate(splitIsoDateTime(state.removalDate).date)}) is earlier than or equal to Implant Date/Time (${formatDisplayDate(splitIsoDateTime(state.implantDate).date)}) — verify year/date typo!`);
    } else if (diffH < 24 || diffH > 240) {
      warnings.push(`Unusual implant duration (${diffH.toFixed(1)} hr) — please verify Implant & Removal dates.`);
    }
  }
  if (validStart && (start.getDay() === 0 || start.getDay() === 6)) {
    warnings.push(`Implant Date (${formatDisplayDate(splitIsoDateTime(state.implantDate).date)}, ${DAY_NAMES[start.getDay()]}) falls on a weekend — verify OR schedule.`);
  }
  if (validEnd && (end.getDay() === 0 || end.getDay() === 6)) {
    warnings.push(`Removal Date (${formatDisplayDate(splitIsoDateTime(state.removalDate).date)}, ${DAY_NAMES[end.getDay()]}) falls on a weekend — verify OR schedule.`);
  }

  if ($('removalDateBtn')) $('removalDateBtn').classList.toggle('input-invalid', hasError);
  if (warnings.length > 0) {
    banner.innerHTML = warnings.map((w) => `⚠ ${w}`).join('<br>');
    banner.classList.toggle('is-error', hasError);
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
    banner.classList.remove('is-error');
  }
}

let toastTimer = null;
function showClinicalNotice(msg) {
  let el = $('clinicalToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'clinicalToast';
    el.className = 'clinical-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('visible'), 4500);
}

function syncPlaqueIdYearFromImplant(notifyUser = true) {
  if (!state.implantDate) return;
  const impYear = state.implantDate.slice(0, 4);
  if (!/^\d{4}$/.test(impYear)) return;
  const cur = (state.plaqueId || '').trim();
  const m = cur.match(/^EP(\d{4})(-.*)?$/i);
  if (m && m[1] !== impYear) {
    const prev = cur.toUpperCase();
    const updated = `EP${impYear}${m[2] ?? '-'}`;
    state.plaqueId = updated;
    if ($('plaqueId')) $('plaqueId').value = updated;
    if (notifyUser) {
      showClinicalNotice(`Plaque ID year updated to match Implant Date (${impYear}): ${prev} → ${updated}`);
    }
  }
}

function syncRemovalFromImplantWithUmRule() {
  if (!state.implantDate) return;
  const start = new Date(state.implantDate);
  if (Number.isNaN(start.getTime())) return;
  const hhmm = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
  const paired = UM_PAIRED_REMOVAL_TIMES[hhmm];
  if (paired) {
    const end = new Date(start.getTime());
    end.setDate(end.getDate() + 4);
    end.setHours(paired.h, paired.m, 0, 0);
    state.removalDate = formatToLocalDateTime(end);
    const diffH = (end - start) / 3600000;
    if (Number.isFinite(diffH) && diffH > 0) {
      state.durationHours = diffH;
      $('durationHours').value = diffH.toFixed(1);
    }
    syncScheduleInputsFromState();
  } else {
    // Non-standard / exception insertion time: preserve current duration
    syncRemovalFromDuration();
  }
}

function syncRemovalFromDuration() {
  if (!state.implantDate || !Number.isFinite(state.durationHours) || state.durationHours <= 0) return;
  const start = new Date(state.implantDate);
  if (Number.isNaN(start.getTime())) return;
  const end = new Date(start.getTime() + state.durationHours * 3600000);
  state.removalDate = formatToLocalDateTime(end);
  syncScheduleInputsFromState();
}

function syncDurationFromDates() {
  if (!state.implantDate || !state.removalDate) return;
  const start = new Date(state.implantDate);
  const end = new Date(state.removalDate);
  const diffH = (end - start) / 3600000;
  if (Number.isFinite(diffH) && diffH > 0) {
    state.durationHours = diffH;
    $('durationHours').value = diffH.toFixed(1);
  }
}

function updateSolverInputLocks() {
  const lockDur = state.solveMode === 'duration';
  $('rxDose').disabled = state.solveMode === 'dose';
  $('seedActivity').disabled = state.solveMode === 'activity';
  $('durationHours').disabled = lockDur;
  if ($('removalDateBtn')) $('removalDateBtn').disabled = lockDur;
  if ($('removalTimeInput')) $('removalTimeInput').disabled = lockDur;
  if ($('removalTimeBtn')) $('removalTimeBtn').disabled = lockDur;
  if ($('removalTimePicker')) $('removalTimePicker').classList.toggle('is-disabled', lockDur);
}

// =========================================================================
// Sticky Top Pinning for Patient Information Card
// =========================================================================
function initStickyPins() {
  const cardPatient = $('cardPatientIntake');
  const btnPatient = $('pinPatientBtn');
  if (!cardPatient) return;

  let pinPatient = true;

  const updateOffsets = () => {
    if (pinPatient) {
      cardPatient.classList.add('is-pinned');
      cardPatient.style.top = '6px';
    } else {
      cardPatient.classList.remove('is-pinned');
      cardPatient.style.top = '';
    }
  };

  if (btnPatient) {
    btnPatient.addEventListener('click', () => {
      pinPatient = !pinPatient;
      btnPatient.classList.toggle('active', pinPatient);
      btnPatient.setAttribute('aria-pressed', String(pinPatient));
      updateOffsets();
    });
  }

  requestAnimationFrame(updateOffsets);
}

// =========================================================================
// Panel Resizers (4 draggable dividers with localStorage persistence)
// =========================================================================
function initResizers() {
  const ws = $('workspace');
  const cp = $('centerPanel');
  const b2 = $('bottom2dGrid');
  if (!ws || !cp || !b2 || !$('resizerLeft')) return; // Single-column 1000px layout has no drag resizers

  const STORAGE_KEY = 'coms_tps_layout_v2';
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; }
  })();

  const applySaved = () => {
    if (saved.colLeft) ws.style.setProperty('--col-left', `${saved.colLeft}px`);
    if (saved.colRight) ws.style.setProperty('--col-right', `${saved.colRight}px`);
    if (saved.rowTopFr) {
      cp.style.setProperty('--row-top-fr', `${saved.rowTopFr}fr`);
      cp.style.setProperty('--row-bottom-fr', `${(2 - saved.rowTopFr).toFixed(3)}fr`);
    }
    if (saved.colFundusFr) {
      b2.style.setProperty('--col-fundus-fr', `${saved.colFundusFr}fr`);
      b2.style.setProperty('--col-slice-fr', `${(2 - saved.colFundusFr).toFixed(3)}fr`);
    }
  };
  applySaved();

  const saveLayout = () => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch {}
  };

  const bindDrag = (el, isVert, onDrag, onReset) => {
    el.addEventListener('dblclick', () => {
      onReset();
      saveLayout();
      schedule2DRedraw();
    });
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.classList.add('dragging');
      document.body.classList.add(isVert ? 'resizing-col' : 'resizing-row');
      el.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        onDrag(ev);
        schedule2DRedraw();
      };
      const onUp = () => {
        el.classList.remove('dragging');
        document.body.classList.remove('resizing-col', 'resizing-row');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        saveLayout();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  };

  bindDrag($('resizerLeft'), true, (e) => {
    const rect = ws.getBoundingClientRect();
    const w = Math.max(220, Math.min(480, e.clientX - rect.left - 10));
    saved.colLeft = Math.round(w);
    ws.style.setProperty('--col-left', `${saved.colLeft}px`);
  }, () => { delete saved.colLeft; ws.style.removeProperty('--col-left'); });

  bindDrag($('resizerRight'), true, (e) => {
    const rect = ws.getBoundingClientRect();
    const w = Math.max(320, Math.min(560, rect.right - e.clientX - 10));
    saved.colRight = Math.round(w);
    ws.style.setProperty('--col-right', `${saved.colRight}px`);
  }, () => { delete saved.colRight; ws.style.removeProperty('--col-right'); });

  bindDrag($('resizerCenterH'), false, (e) => {
    const rect = cp.getBoundingClientRect();
    const frac = Math.max(0.35, Math.min(1.65, ((e.clientY - rect.top) / rect.height) * 2));
    saved.rowTopFr = Number(frac.toFixed(3));
    cp.style.setProperty('--row-top-fr', `${saved.rowTopFr}fr`);
    cp.style.setProperty('--row-bottom-fr', `${(2 - saved.rowTopFr).toFixed(3)}fr`);
  }, () => { delete saved.rowTopFr; cp.style.removeProperty('--row-top-fr'); cp.style.removeProperty('--row-bottom-fr'); });

  bindDrag($('resizerBottomV'), true, (e) => {
    const rect = b2.getBoundingClientRect();
    const frac = Math.max(0.45, Math.min(1.55, ((e.clientX - rect.left) / rect.width) * 2));
    saved.colFundusFr = Number(frac.toFixed(3));
    b2.style.setProperty('--col-fundus-fr', `${saved.colFundusFr}fr`);
    b2.style.setProperty('--col-slice-fr', `${(2 - saved.colFundusFr).toFixed(3)}fr`);
  }, () => { delete saved.colFundusFr; b2.style.removeProperty('--col-fundus-fr'); b2.style.removeProperty('--col-slice-fr'); });
}

// =========================================================================
// Frosted-Glass Floating Tooltip & Mouse-Wheel Range Sliders
// =========================================================================
function buildTumorDimTooltipSvg(kind) {
  if (kind === 'retinal_diagram') {
    return `<div class="tt-svg-wrap"><svg viewBox="0 0 314 264" width="314" height="264" aria-hidden="true">
      <rect x="0" y="0" width="314" height="264" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1"/>
      <!-- TOP: Larger Transverse Eye centered at cx=132, cy=58, R=42 -->
      <text x="10" y="15" font-size="8.5" font-weight="700" fill="#475569">TRANSVERSE (OD)</text>
      <!-- Optic nerve stub -->
      <path d="M 92 41 L 76 37 M 92 50 L 76 46" stroke="#94a3b8" stroke-width="1.6" stroke-linecap="round"/>
      <text x="72" y="42" font-size="7.8" font-weight="600" fill="#64748b" text-anchor="end">Optic Nerve</text>
      <!-- White globe interior + Cornea bulge -->
      <circle cx="132" cy="58" r="42" fill="#ffffff" stroke="none"/>
      <path d="M 169 37.6 Q 190 58 169 78.4" fill="#e0f2fe" stroke="#0284c7" stroke-width="1.6"/>
      <!-- Color-coded outer surface arcs matching the 3 coronal zones -->
      <!-- 1) Yellow: Posterior hemisphere (Macula <-> Equator) -->
      <path d="M 132 16 A 42 42 0 1 0 132 100" fill="none" stroke="#f59e0b" stroke-width="4.0" stroke-linecap="round"/>
      <!-- 2) Red: Equator <-> Ora Serrata -->
      <path d="M 132 16 A 42 42 0 0 1 158 24.9" fill="none" stroke="#ef4444" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M 132 100 A 42 42 0 0 0 158 91.1" fill="none" stroke="#ef4444" stroke-width="4.0" stroke-linecap="round"/>
      <!-- 3) Cyan: Ora Serrata <-> Limbus -->
      <path d="M 158 24.9 A 42 42 0 0 1 169 37.6" fill="none" stroke="#06b6d4" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M 158 91.1 A 42 42 0 0 0 169 78.4" fill="none" stroke="#06b6d4" stroke-width="4.0" stroke-linecap="round"/>
      <!-- Optic axis & Camera on anterior right -->
      <line x1="82" y1="58" x2="238" y2="58" stroke="#94a3b8" stroke-width="0.95" stroke-dasharray="3 2"/>
      <rect x="244" y="50" width="20" height="16" rx="2.5" fill="#334155"/>
      <polygon points="244,54 238,50.5 238,65.5 244,62" fill="#475569"/>
      <circle cx="254" cy="58" r="3.8" fill="#bae6fd"/>
      <path d="M 232 58 L 217 58 M 221.5 54.5 L 216.5 58 L 221.5 61.5" fill="none" stroke="#0284c7" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="254" y="76" font-size="8.2" font-weight="700" fill="#334155" text-anchor="middle">Camera</text>
      <text x="254" y="85" font-size="7.2" fill="#64748b" text-anchor="middle">(Anterior)</text>
      <!-- Macula & Optic Disc -->
      <circle cx="90" cy="58" r="2.8" fill="#f59e0b" stroke="#92400e" stroke-width="1.0"/>
      <circle cx="92.5" cy="46.5" r="2.8" fill="#92400e"/>
      <text x="82" y="67" font-size="8" font-weight="700" fill="#b45309" text-anchor="end">Macula</text>
      <!-- Sample lesions A (posterior/yellow) & B (anterior/red) -->
      <ellipse cx="107" cy="84" rx="8" ry="3.6" transform="rotate(28 107 84)" fill="rgba(147,51,234,0.38)" stroke="#7e22ce" stroke-width="1.2"/>
      <text x="95" y="96" font-size="8.5" font-weight="800" fill="#7e22ce">A</text>
      <ellipse cx="145" cy="24" rx="6.5" ry="3" transform="rotate(16 145 24)" fill="rgba(147,51,234,0.38)" stroke="#7e22ce" stroke-width="1.2"/>
      <text x="145" y="13" font-size="8.5" font-weight="800" fill="#7e22ce" text-anchor="middle">B</text>
      <!-- Vertical Equator (132), Ora (158), Limbus (169) planes & aligned drop lines -->
      <line x1="132" y1="16" x2="132" y2="155" stroke="#b45309" stroke-width="1.05" stroke-dasharray="2.5 2"/>
      <path d="M 129.5 151.5 L 132 156 L 134.5 151.5" fill="none" stroke="#b45309" stroke-width="1.1" stroke-linecap="round"/>
      <line x1="158" y1="24.9" x2="158" y2="153" stroke="#dc2626" stroke-width="1.05" stroke-dasharray="2.5 2"/>
      <path d="M 155.5 149.5 L 158 154 L 160.5 149.5" fill="none" stroke="#dc2626" stroke-width="1.1" stroke-linecap="round"/>
      <line x1="169" y1="37.6" x2="169" y2="150" stroke="#0891b2" stroke-width="1.1" stroke-dasharray="2.5 2"/>
      <path d="M 166.5 146.5 L 169 151 L 171.5 146.5" fill="none" stroke="#0891b2" stroke-width="1.1" stroke-linecap="round"/>
      <!-- Clean inline plane tags between top and bottom -->
      <rect x="108" y="112" width="38" height="13" rx="3" fill="#fffbeb" stroke="#f59e0b" stroke-width="0.9"/>
      <text x="127" y="121.2" font-size="7.5" font-weight="700" fill="#b45309" text-anchor="middle">Equator</text>
      <rect x="148" y="112" width="24" height="13" rx="3" fill="#fef2f2" stroke="#ef4444" stroke-width="0.9"/>
      <text x="160" y="121.2" font-size="7.5" font-weight="700" fill="#dc2626" text-anchor="middle">Ora</text>
      <rect x="174" y="112" width="36" height="13" rx="3" fill="#ecfeff" stroke="#06b6d4" stroke-width="0.9"/>
      <text x="192" y="121.2" font-size="7.5" font-weight="700" fill="#0e7490" text-anchor="middle">Limbus</text>
      <!-- BOTTOM: Coronal Retinal Diagram sharing exact center cx=132, cy=182 -->
      <text x="10" y="144" font-size="8.5" font-weight="700" fill="#475569">CORONAL</text>
      <text x="10" y="154" font-size="7.8" font-weight="600" fill="#64748b">Retinal Diagram</text>
      <!-- 3 Color-Coded Concentric Zones -->
      <circle cx="132" cy="182" r="48" fill="rgba(6,182,212,0.22)" stroke="#0891b2" stroke-width="1.5"/>
      <circle cx="132" cy="182" r="38" fill="rgba(255,255,255,0.85)" stroke="none"/>
      <circle cx="132" cy="182" r="38" fill="rgba(239,68,68,0.20)" stroke="#dc2626" stroke-width="1.1" stroke-dasharray="3 2"/>
      <circle cx="132" cy="182" r="26" fill="rgba(255,255,255,0.90)" stroke="none"/>
      <circle cx="132" cy="182" r="26" fill="rgba(245,158,11,0.24)" stroke="#d97706" stroke-width="1.1" stroke-dasharray="3 2"/>
      <line x1="84" y1="182" x2="180" y2="182" stroke="rgba(100,116,139,0.35)" stroke-width="0.9"/>
      <line x1="132" y1="134" x2="132" y2="230" stroke="rgba(100,116,139,0.35)" stroke-width="0.9"/>
      <!-- Macula (center) & ON (right/nasal for OD) -->
      <circle cx="132" cy="182" r="3.4" fill="rgba(245,158,11,0.45)" stroke="#b45309" stroke-width="1.1"/>
      <circle cx="141" cy="180.5" r="2.6" fill="#92400e"/>
      <!-- Projected lesions A (inside yellow Equator) & B (inside red Equator-Ora) -->
      <ellipse cx="118" cy="186" rx="6" ry="3.4" fill="rgba(147,51,234,0.38)" stroke="#7e22ce" stroke-width="1.1"/>
      <text x="118" y="179" font-size="8" font-weight="800" fill="#7e22ce" text-anchor="middle">A</text>
      <ellipse cx="163" cy="182" rx="4.5" ry="3" fill="rgba(147,51,234,0.38)" stroke="#7e22ce" stroke-width="1.1"/>
      <text x="163" y="175" font-size="8" font-weight="800" fill="#7e22ce" text-anchor="middle">B</text>
      <!-- Right-side color-coded zone legend -->
      <g transform="translate(192, 154)">
        <rect x="0" y="0" width="9" height="9" rx="2" fill="rgba(245,158,11,0.45)" stroke="#d97706" stroke-width="1"/>
        <text x="13" y="7.5" font-size="7.8" font-weight="700" fill="#92400e">Macula → Equator</text>
        <rect x="0" y="16" width="9" height="9" rx="2" fill="rgba(239,68,68,0.38)" stroke="#dc2626" stroke-width="1"/>
        <text x="13" y="23.5" font-size="7.8" font-weight="700" fill="#b91c1c">Equator → Ora</text>
        <rect x="0" y="32" width="9" height="9" rx="2" fill="rgba(6,182,212,0.38)" stroke="#0891b2" stroke-width="1"/>
        <text x="13" y="39.5" font-size="7.8" font-weight="700" fill="#0e7490">Ora → Limbus</text>
        <circle cx="4.5" cy="52" r="3" fill="#92400e"/>
        <text x="13" y="54.8" font-size="7.5" font-weight="600" fill="#475569">Macula / ON</text>
      </g>
      <text x="132" y="241" font-size="7.8" font-weight="700" fill="#475569" text-anchor="middle">Inferior</text>
      <text x="304" y="256" font-size="7" font-style="italic" fill="#94a3b8" text-anchor="end">Ref: Astrahan et al., Med. Phys. 1993</text>
    </svg></div>`;
  }
  if (kind === 'cornea_diagram') {
    return `<div class="tt-svg-wrap"><svg viewBox="0 0 314 264" width="314" height="264" aria-hidden="true">
      <rect x="0" y="0" width="314" height="264" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1"/>
      <!-- TOP: Same Transverse Eye centered at cx=132, cy=58, R=42 -->
      <text x="10" y="15" font-size="8.5" font-weight="700" fill="#475569">TRANSVERSE (OD)</text>
      <path d="M 92 41 L 76 37 M 92 50 L 76 46" stroke="#94a3b8" stroke-width="1.6" stroke-linecap="round"/>
      <text x="72" y="42" font-size="7.8" font-weight="600" fill="#64748b" text-anchor="end">Optic Nerve</text>
      <circle cx="132" cy="58" r="42" fill="#ffffff" stroke="none"/>
      <!-- Highlighted Cornea bulge on anterior right -->
      <path d="M 169 37.6 Q 190 58 169 78.4" fill="rgba(56,189,248,0.34)" stroke="#0284c7" stroke-width="2.4"/>
      <path d="M 132 16 A 42 42 0 1 0 132 100" fill="none" stroke="#f59e0b" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M 132 16 A 42 42 0 0 1 158 24.9" fill="none" stroke="#ef4444" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M 132 100 A 42 42 0 0 0 158 91.1" fill="none" stroke="#ef4444" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M 158 24.9 A 42 42 0 0 1 169 37.6" fill="none" stroke="#06b6d4" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M 158 91.1 A 42 42 0 0 0 169 78.4" fill="none" stroke="#06b6d4" stroke-width="4.0" stroke-linecap="round"/>
      <!-- Optic axis & Camera on anterior right -->
      <line x1="82" y1="58" x2="238" y2="58" stroke="#94a3b8" stroke-width="0.95" stroke-dasharray="3 2"/>
      <rect x="244" y="50" width="20" height="16" rx="2.5" fill="#334155"/>
      <polygon points="244,54 238,50.5 238,65.5 244,62" fill="#475569"/>
      <circle cx="254" cy="58" r="3.8" fill="#bae6fd"/>
      <path d="M 232 58 L 217 58 M 221.5 54.5 L 216.5 58 L 221.5 61.5" fill="none" stroke="#0284c7" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="254" y="76" font-size="8.2" font-weight="700" fill="#334155" text-anchor="middle">Camera</text>
      <text x="254" y="85" font-size="7.2" fill="#64748b" text-anchor="middle">(Anterior)</text>
      <!-- Corneal / Limbal lesion C at anterior pole -->
      <ellipse cx="177" cy="49" rx="4.2" ry="6.2" transform="rotate(-18 177 49)" fill="rgba(147,51,234,0.40)" stroke="#7e22ce" stroke-width="1.2"/>
      <text x="187" y="42" font-size="8.5" font-weight="800" fill="#7e22ce">C</text>
      <circle cx="90" cy="58" r="2.6" fill="#f59e0b" stroke="#92400e" stroke-width="0.9"/>
      <text x="82" y="67" font-size="8" font-weight="700" fill="#b45309" text-anchor="end">Macula</text>
      <!-- Vertical Equator (132), Ora (158), Limbus (169) reference lines -->
      <line x1="132" y1="16" x2="132" y2="100" stroke="#b45309" stroke-width="1.0" stroke-dasharray="2.5 2"/>
      <line x1="158" y1="24.9" x2="158" y2="91.1" stroke="#dc2626" stroke-width="1.0" stroke-dasharray="2.5 2"/>
      <line x1="169" y1="37.6" x2="169" y2="78.4" stroke="#0891b2" stroke-width="1.1" stroke-dasharray="2.5 2"/>
      <!-- Downward unfolding indicator from Cornea center -->
      <path d="M 176 74 Q 176 112 132 128" fill="none" stroke="#0284c7" stroke-width="1.3" stroke-dasharray="3 2"/>
      <path d="M 136 123.5 L 131.5 128.5 L 137.5 129.5" fill="none" stroke="#0284c7" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="148" y="109" width="76" height="14" rx="3" fill="#e0f2fe" stroke="#0284c7" stroke-width="0.9"/>
      <text x="186" y="118.5" font-size="7.4" font-weight="700" fill="#0369a1" text-anchor="middle">Cornea at Center</text>
      <!-- BOTTOM: Cornea-Centered Anterior Pole Diagram (cx=132, cy=182) -->
      <text x="10" y="144" font-size="8.5" font-weight="700" fill="#475569">ANTERIOR POLE</text>
      <text x="10" y="154" font-size="7.8" font-weight="600" fill="#64748b">Cornea-Centered</text>
      <!-- Inverted concentric color zones: Yellow outer -> Red -> Cyan -> Blue Cornea center -->
      <circle cx="132" cy="182" r="48" fill="rgba(245,158,11,0.22)" stroke="#d97706" stroke-width="1.3"/>
      <circle cx="132" cy="182" r="34" fill="rgba(255,255,255,0.88)" stroke="none"/>
      <circle cx="132" cy="182" r="34" fill="rgba(239,68,68,0.20)" stroke="#dc2626" stroke-width="1.1" stroke-dasharray="3 2"/>
      <circle cx="132" cy="182" r="22" fill="rgba(255,255,255,0.88)" stroke="none"/>
      <circle cx="132" cy="182" r="22" fill="rgba(6,182,212,0.24)" stroke="#0891b2" stroke-width="1.1" stroke-dasharray="3 2"/>
      <circle cx="132" cy="182" r="13" fill="rgba(56,189,248,0.34)" stroke="#0284c7" stroke-width="1.4"/>
      <line x1="84" y1="182" x2="180" y2="182" stroke="rgba(100,116,139,0.35)" stroke-width="0.9"/>
      <line x1="132" y1="134" x2="132" y2="230" stroke="rgba(100,116,139,0.35)" stroke-width="0.9"/>
      <!-- Cornea center dot & corneal/limbal lesion C -->
      <circle cx="132" cy="182" r="2.4" fill="#0284c7"/>
      <ellipse cx="136" cy="176" rx="5.2" ry="4" fill="rgba(147,51,234,0.40)" stroke="#7e22ce" stroke-width="1.1"/>
      <text x="145" y="172" font-size="8" font-weight="800" fill="#7e22ce">C</text>
      <!-- Right-side color-coded zone legend -->
      <g transform="translate(192, 148)">
        <rect x="0" y="0" width="9" height="9" rx="2" fill="rgba(56,189,248,0.42)" stroke="#0284c7" stroke-width="1"/>
        <text x="13" y="7.5" font-size="7.8" font-weight="700" fill="#0369a1">Cornea (center)</text>
        <rect x="0" y="16" width="9" height="9" rx="2" fill="rgba(6,182,212,0.38)" stroke="#0891b2" stroke-width="1"/>
        <text x="13" y="23.5" font-size="7.8" font-weight="700" fill="#0e7490">Limbus → Ora</text>
        <rect x="0" y="32" width="9" height="9" rx="2" fill="rgba(239,68,68,0.38)" stroke="#dc2626" stroke-width="1"/>
        <text x="13" y="39.5" font-size="7.8" font-weight="700" fill="#b91c1c">Ora → Equator</text>
        <rect x="0" y="48" width="9" height="9" rx="2" fill="rgba(245,158,11,0.42)" stroke="#d97706" stroke-width="1"/>
        <text x="13" y="55.5" font-size="7.8" font-weight="700" fill="#92400e">Equator → Macula</text>
      </g>
      <text x="132" y="241" font-size="7.8" font-weight="700" fill="#475569" text-anchor="middle">Inferior</text>
      <text x="304" y="256" font-size="7" font-style="italic" fill="#94a3b8" text-anchor="end">Anterior segment / corneal plaque view</text>
    </svg></div>`;
  }
  if (kind === 'height') {
    return `<div class="tt-svg-wrap"><svg viewBox="0 0 232 106" width="232" height="106" aria-hidden="true">
      <rect x="0" y="0" width="232" height="106" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1"/>
      <!-- Concentric Sclera wall (center 116,178; R_ext=152, R_in=140) -->
      <path d="M 26 55.5 A 152 152 0 0 1 206 55.5 L 200 66 A 140 140 0 0 0 32 66 Z" fill="rgba(203,213,225,0.42)"/>
      <path d="M 26 55.5 A 152 152 0 0 1 206 55.5" fill="none" stroke="#64748b" stroke-width="1.6"/>
      <path d="M 32 66 A 140 140 0 0 1 200 66" fill="none" stroke="#7c3aed" stroke-width="1.5" stroke-dasharray="4 3"/>
      <!-- Tumor flush on exact R_in=140 Internal Sclera arc -->
      <path d="M 74 44.4 A 140 140 0 0 1 158 44.4 Q 116 112 74 44.4 Z" fill="rgba(147,51,234,0.22)" stroke="#7e22ce" stroke-width="1.6" stroke-linejoin="round"/>
      <!-- Height double-headed arrow (Internal Sclera y=38 -> Apex y=78) -->
      <line x1="116" y1="41" x2="116" y2="75" stroke="#dc2626" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M 112.5 45.5 L 116 40.5 L 119.5 45.5" fill="none" stroke="#dc2626" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M 112.5 70.5 L 116 75.5 L 119.5 70.5" fill="none" stroke="#dc2626" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="116" cy="38" r="2.6" fill="#7c3aed" stroke="#ffffff" stroke-width="1"/>
      <circle cx="116" cy="78" r="2.8" fill="#dc2626" stroke="#ffffff" stroke-width="1"/>
      <!-- Clean non-overlapping labels -->
      <text x="14" y="18" font-size="8.5" font-weight="600" fill="#64748b">Ext. Sclera</text>
      <line x1="56" y1="20" x2="66" y2="33" stroke="#94a3b8" stroke-width="0.9"/>
      <text x="122" y="61" font-size="9.5" font-weight="800" fill="#dc2626" stroke="#ffffff" stroke-width="2.6" paint-order="stroke">Height</text>
      <text x="116" y="96" font-size="8.5" font-weight="600" fill="#475569" text-anchor="middle">Apex</text>
      <line x1="178" y1="53" x2="184" y2="73" stroke="#7c3aed" stroke-width="0.9"/>
      <text x="224" y="84" font-size="8.5" font-weight="700" fill="#7c3aed" text-anchor="end">Internal Sclera</text>
      <text x="224" y="95" font-size="8" font-weight="600" fill="#7c3aed" text-anchor="end">(0 mm)</text>
    </svg></div>`;
  }
  const isCirc = kind === 'circ';
  const cCol = isCirc ? '#ea580c' : '#94a3b8';
  const mCol = isCirc ? '#94a3b8' : '#0284c7';
  const cW = isCirc ? '2.3' : '1.3';
  const mW = isCirc ? '1.3' : '2.3';
  const cOp = isCirc ? '1' : '0.55';
  const mOp = isCirc ? '0.55' : '1';
  return `<div class="tt-svg-wrap"><svg viewBox="0 0 232 112" width="232" height="112" aria-hidden="true">
    <rect x="0" y="0" width="232" height="112" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1"/>
    <!-- Eye / Fundus schematic -->
    <circle cx="58" cy="58" r="44" fill="#ffffff" stroke="#0284c7" stroke-width="1.4"/>
    <circle cx="58" cy="58" r="25" fill="none" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3 2"/>
    <line x1="58" y1="14" x2="58" y2="102" stroke="#e2e8f0" stroke-width="1"/>
    <line x1="14" y1="58" x2="102" y2="58" stroke="#e2e8f0" stroke-width="1"/>
    <circle cx="58" cy="58" r="3" fill="rgba(245,158,11,0.35)" stroke="#d97706" stroke-width="1.1"/>
    <text x="58" y="70" font-size="7.5" font-weight="600" fill="#b45309" text-anchor="middle">Macula</text>
    <text x="58" y="109" font-size="7.5" font-weight="600" fill="#64748b" text-anchor="middle">Limbus</text>
    <!-- Tumor at 12 o'clock -->
    <ellipse cx="58" cy="31" rx="20" ry="11.5" fill="rgba(147,51,234,0.22)" stroke="#7e22ce" stroke-width="1.5"/>
    <!-- Meridional (radial vertical) double-arrow -->
    <g opacity="${mOp}">
      <line x1="58" y1="21" x2="58" y2="41" stroke="${mCol}" stroke-width="${mW}" stroke-linecap="round"/>
      <path d="M 55 24.5 L 58 20.5 L 61 24.5" fill="none" stroke="${mCol}" stroke-width="${mW}" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M 55 37.5 L 58 41.5 L 61 37.5" fill="none" stroke="${mCol}" stroke-width="${mW}" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
    <!-- Circumferential (curved concentric arc parallel to limbus) double-arrow -->
    <g opacity="${cOp}">
      <path d="M 41.2 35.5 A 28 28 0 0 1 74.8 35.5" fill="none" stroke="${cCol}" stroke-width="${cW}" stroke-linecap="round"/>
      <path d="M 45.6 34.9 L 40.7 35.8 L 43.0 31.3" fill="none" stroke="${cCol}" stroke-width="${cW}" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M 70.4 34.9 L 75.3 35.8 L 73.0 31.3" fill="none" stroke="${cCol}" stroke-width="${cW}" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
    <!-- Right-side legend -->
    <g transform="translate(112, 24)">
      <path d="M 0 9 Q 8 2 16 9" fill="none" stroke="${cCol}" stroke-width="${isCirc ? 2.4 : 1.5}" stroke-linecap="round"/>
      <text x="21" y="9" font-size="9.5" font-weight="${isCirc ? 800 : 600}" fill="${isCirc ? '#c2410c' : '#64748b'}">Circ. (Transverse)</text>
      <text x="21" y="20" font-size="8" fill="#64748b">Parallel to limbus</text>
      <line x1="8" y1="35" x2="8" y2="51" stroke="${mCol}" stroke-width="${!isCirc ? 2.4 : 1.5}" stroke-linecap="round"/>
      <text x="21" y="46" font-size="9.5" font-weight="${!isCirc ? 800 : 600}" fill="${!isCirc ? '#0369a1' : '#64748b'}">Merid. (Longitudinal)</text>
      <text x="21" y="57" font-size="8" fill="#64748b">Radial (Ant ↔ Post)</text>
    </g>
  </svg></div>`;
}

function initTooltipsAndSliders() {
  const tip = $('uiTooltip');
  const positionTip = (e) => {
    const pad = 12;
    const gap = 14;
    // Measure natural width away from the right edge so fixed positioning never shrink-wraps it
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = e.clientX + gap;
    if (x + tw > window.innerWidth - pad) {
      // Flip cleanly to the LEFT of the cursor when near the right viewport edge
      x = Math.max(pad, e.clientX - tw - gap);
    }
    let y = e.clientY + gap;
    if (y + th > window.innerHeight - pad) {
      y = Math.max(pad, e.clientY - th - gap);
    }
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  };
  document.addEventListener('pointerover', (e) => {
    const target = e.target.closest('[data-tip-title], [data-tip-sub]');
    if (!target) return;
    const t = target.getAttribute('data-tip-title');
    const s = target.getAttribute('data-tip-sub');
    const svgKind = target.getAttribute('data-tip-svg');
    tip.classList.toggle('tt-wide', svgKind === 'retinal_diagram' || svgKind === 'cornea_diagram');
    tip.style.left = '0px';
    tip.style.top = '0px';
    tip.innerHTML = (t ? `<div class="tt-title">${t}</div>` : '')
      + (s ? `<div class="tt-sub">${s}</div>` : '')
      + (svgKind ? buildTumorDimTooltipSvg(svgKind) : '');
    tip.classList.add('visible');
    positionTip(e);
  });
  document.addEventListener('pointermove', (e) => {
    if (!tip.classList.contains('visible')) return;
    positionTip(e);
  });
  document.addEventListener('pointerout', (e) => {
    if (e.target.closest('[data-tip-title], [data-tip-sub]')) {
      tip.classList.remove('visible');
    }
  });

  // Mouse-wheel stepping on all horizontal range sliders
  document.querySelectorAll('input[type="range"]').forEach((slider) => {
    slider.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = parseFloat(slider.step) || 1;
      const min = parseFloat(slider.min);
      const max = parseFloat(slider.max);
      const cur = parseFloat(slider.value);
      const next = Math.max(min, Math.min(max, cur + (e.deltaY < 0 ? step : -step)));
      if (next !== cur) {
        slider.value = String(Number(next.toFixed(4)));
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, { passive: false });
  });
}

// =========================================================================
// UM Eye Plaque Order Form PDF Drag & Drop Auto-Start Handler
// =========================================================================
function setActiveDosimetryTab(tabKey) {
  state.activeRightTab = tabKey;
  if ($('rightPanelTabs')) {
    $('rightPanelTabs').querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.rtab === tabKey);
    });
  }
  ['substructures', 'secondcheck', 'seedtable'].forEach((t) => {
    if ($(`rtab-${t}`)) $(`rtab-${t}`).classList.toggle('hidden', t !== tabKey);
  });
}

function applyParsedOrderForm(parsed, fileName = '') {
  const summaryParts = [];

  // Reset previous patient's session state so dropping a new Order Form starts completely fresh
  state.noTumorMode = false;
  if ($('noTumorMode')) $('noTumorMode').checked = false;
  state.tumorShape = 'dome_peak:0.40';
  syncTumorShapeUI();
  state.disabledSeedIds.clear();
  state.tumorRotationDeg = 0;
  state.plaqueRotationDeg = 0;
  state.lockPlaqueToTumor = true;
  if ($('lockPlaqueToTumor')) $('lockPlaqueToTumor').checked = true;
  if ($('manualPlaqueControls')) $('manualPlaqueControls').classList.add('hidden');
  state.fundusView = 'posterior';
  setSegmentedActive('fundusViewToggle', 'data-fview', 'posterior');
  if (fundusMap) fundusMap.resetView();
  if (sliceCanvas) sliceCanvas.syncView({ zoom: 1.0, panU: 0, panV: 0 });
  if (sliceTransverseCanvas) sliceTransverseCanvas.syncView({ zoom: 1.0, panU: 0, panV: 0 });
  if ($('sliceZoomHint')) $('sliceZoomHint').textContent = 'Zoom 1.0x · Wheel zoom · Left-drag pan · Dbl-click reset (Synced)';
  // Reset Plaque ID to clean EPYYYY- prefix for the new patient (never carry over previous patient's Plaque ID!)
  const impYear = parsed.implantDate ? parsed.implantDate.slice(0, 4) : defaultImplantDate.slice(0, 4);
  state.plaqueId = `EP${/^\d{4}$/.test(impYear) ? impYear : defaultImplantDate.slice(0, 4)}-`;
  if ($('plaqueId')) {
    $('plaqueId').value = state.plaqueId;
    $('plaqueId').classList.remove('input-invalid');
  }
  // Always switch dosimetry table tab back to COMS Central Axis Points
  setActiveDosimetryTab('secondcheck');

  // Clear previous patient's clinical fields so any field omitted on the new PDF stays blank & highlighted yellow
  state.patientName = '';
  state.patientMrn = '';
  state.eye = null;
  state.tumorWidthMm = null;
  state.tumorLengthMm = null;
  state.tumorApexMm = null;
  state.plaqueSize = null;
  state.isNotched = null;
  state.autoAimNotch = false;
  state.rxDoseGy = null;
  state.rxDepthMm = null;
  $('patientName').value = '';
  $('patientMrn').value = '';
  setSegmentedActive('eyeToggle', 'data-eye', '');
  $('tumorWidth').value = '';
  $('tumorLength').value = '';
  $('tumorApex').value = '';
  $('tumorWidth').classList.remove('input-invalid');
  $('tumorLength').classList.remove('input-invalid');
  $('tumorApex').classList.remove('input-invalid');
  $('tumorSizeError').classList.add('hidden');
  $('plaqueSize').value = '';
  setSegmentedActive('plaqueShapeToggle', 'data-shape', '');
  $('rxDose').value = '';
  $('rxDepth').value = '';

  if (parsed.patientName) {
    state.patientName = parsed.patientName;
    $('patientName').value = parsed.patientName;
    summaryParts.push(parsed.patientName);
  }
  if (parsed.patientMrn) {
    state.patientMrn = parsed.patientMrn;
    $('patientMrn').value = parsed.patientMrn;
    summaryParts.push(`MRN ${parsed.patientMrn}`);
  }
  if (parsed.eye) {
    state.eye = parsed.eye;
    setSegmentedActive('eyeToggle', 'data-eye', state.eye);
    summaryParts.push(state.eye);
  }
  if (parsed.tumorWidthMm) {
    state.tumorWidthMm = parsed.tumorWidthMm;
    $('tumorWidth').value = parsed.tumorWidthMm.toFixed(1);
    $('tumorWidth').classList.remove('input-invalid');
  }
  if (parsed.tumorLengthMm) {
    state.tumorLengthMm = parsed.tumorLengthMm;
    $('tumorLength').value = parsed.tumorLengthMm.toFixed(1);
    $('tumorLength').classList.remove('input-invalid');
  }
  if (parsed.tumorApexMm) {
    state.tumorApexMm = parsed.tumorApexMm;
    $('tumorApex').value = parsed.tumorApexMm.toFixed(1);
    $('tumorApex').classList.remove('input-invalid');
    // ABS default: auto-lock Rx depth to Tumor Apex
    state.rxToApex = true;
    state.comsMin5mm = false;
    $('rxToApex').checked = true;
    $('comsMin5mm').checked = false;
  }
  if (parsed.tumorWidthMm || parsed.tumorLengthMm || parsed.tumorApexMm) {
    $('tumorSizeError').classList.add('hidden');
    const fmt = (v) => (v !== null ? v.toFixed(1) : '?');
    summaryParts.push(`${fmt(state.tumorWidthMm)}×${fmt(state.tumorLengthMm)}×${fmt(state.tumorApexMm)} mm`);
  }

  if (parsed.plaqueSize) {
    state.plaqueSize = parsed.plaqueSize;
    $('plaqueSize').value = String(state.plaqueSize);
    state.disabledSeedIds.clear();
  }
  if (parsed.isNotched !== null) {
    state.isNotched = parsed.isNotched && (!state.plaqueSize || state.plaqueSize >= 12);
    setSegmentedActive('plaqueShapeToggle', 'data-shape', state.isNotched ? 'notched' : 'round');
  }
  if (parsed.plaqueSize || parsed.isNotched !== null) {
    summaryParts.push(`${state.plaqueSize || '?'} mm ${state.isNotched === null ? '?' : state.isNotched ? 'Notched' : 'Round'}`);
  }

  // If notched, auto-activate Aim Notch -> ONH (otherwise deactivate)
  state.autoAimNotch = Boolean(state.isNotched);
  if (state.isNotched && state.eye) {
    state.plaqueRotationDeg = computeAimNotchToOnhDeg(state.eye, state.plaqueClockHour, state.plaqueLimbusArcMm);
  }

  // Schedule: Implant & Removal Date/Time + Duration
  if (parsed.implantDate) {
    state.implantDate = parsed.implantDate;
    syncPlaqueIdYearFromImplant(true);
  }
  if (parsed.removalDate) {
    state.removalDate = parsed.removalDate;
  } else if (parsed.implantDate && parsed.removalTime24) {
    // Removal time was parsed even if removal date was blank: default +4 days at parsed removal time
    const [rh, rm] = parsed.removalTime24.split(':').map(Number);
    const end = new Date(state.implantDate);
    if (!Number.isNaN(end.getTime())) {
      end.setDate(end.getDate() + 4);
      end.setHours(rh, rm, 0, 0);
      state.removalDate = formatToLocalDateTime(end);
    }
  }
  syncScheduleInputsFromState();
  if (parsed.durationHours && parsed.durationHours > 0) {
    state.durationHours = parsed.durationHours;
    $('durationHours').value = state.durationHours.toFixed(1);
    summaryParts.push(`${state.durationHours.toFixed(1)} hr`);
  } else if (state.implantDate && state.removalDate) {
    syncDurationFromDates();
  } else if (parsed.implantDate && !parsed.removalDate) {
    syncRemovalFromDuration();
  }

  // Rx Dose (e.g. 85 Gy from Rad Onc notes)
  if (parsed.rxDoseGy) {
    state.rxDoseGy = parsed.rxDoseGy;
    $('rxDose').value = state.rxDoseGy.toFixed(1);
    summaryParts.push(`${state.rxDoseGy.toFixed(0)} Gy`);
  }

  // Fundus tumor location is not on the Order Form PDF — put Fundus in Stand-By until user drags tumor
  state.tumorPosConfirmed = false;

  // Switch solver mode to Solve U/seed so TPS immediately computes required IAI-125A air-kerma strength
  state.solveMode = 'activity';
  setSegmentedActive('solveModeToggle', 'data-solve', 'activity');
  updateSolverInputLocks();

  // Keep top Drop Zone clean & static (no persistent green banner)
  if ($('orderDropZone')) $('orderDropZone').classList.remove('hidden');
  if ($('orderMiniDrop')) $('orderMiniDrop').classList.add('hidden');
  if ($('orderStatusBanner')) $('orderStatusBanner').classList.add('hidden');

  recomputeAll(false);
  viewport3D.setCameraPreset('plaque');

  // Show one-time Review Pop-up Modal (disappears completely once acknowledged)
  const missing = parsed.missingFields || [];
  const schedWarns = parsed.scheduleWarnings || [];
  const modal = $('orderReviewModal');
  if (modal) {
    const isOk = missing.length === 0 && schedWarns.length === 0;
    $('orderModalTitle').textContent = isOk
      ? 'Order Form Parsed Successfully'
      : 'Order Form Parsed — Verify Flagged Fields';
    $('orderModalFile').textContent = fileName || 'UM Eye Plaque Order Form PDF';
    const badge = $('orderModalBadge');
    badge.textContent = isOk ? 'Complete' : 'Action Required';
    badge.className = `modal-status-pill ${isOk ? 'ok' : 'warn'}`;

    const rows = [
      ['Patient Name', parsed.patientName || null],
      ['MRN', parsed.patientMrn || null],
      ['Treatment Site', parsed.eye ? (parsed.eye === 'OD' ? 'OD (Right Eye)' : 'OS (Left Eye)') : null],
      ['Tumor Dimensions', (parsed.tumorWidthMm || parsed.tumorLengthMm || parsed.tumorApexMm)
        ? `${parsed.tumorWidthMm?.toFixed(1) ?? '?'} × ${parsed.tumorLengthMm?.toFixed(1) ?? '?'} × ${parsed.tumorApexMm?.toFixed(1) ?? '?'} mm`
        : null],
      ['COMS Plaque', (parsed.plaqueSize || parsed.isNotched !== null)
        ? `COMS ${parsed.plaqueSize ?? '?'} mm ${parsed.isNotched === null ? '?' : parsed.isNotched ? 'Notched' : 'Round'}`
        : null],
      ['Rx Dose', parsed.rxDoseGy ? `${parsed.rxDoseGy.toFixed(1)} Gy` : null],
      ['Implant Date/Time', parsed.implantDate ? parsed.implantDate.replace('T', ' ') : null],
      ['Removal Date/Time', parsed.removalDate
        ? `${parsed.removalDate.replace('T', ' ')}${parsed.durationHours ? ` (${parsed.durationHours.toFixed(1)} hr)` : ''}`
        : null]
    ];

    $('orderModalBody').innerHTML = rows.map(([lbl, val]) => `
      <div class="modal-kv">
        <div class="modal-kv-label">${lbl}</div>
        <div class="modal-kv-val${val ? '' : ' missing'}">${val || 'Not found — enter manually'}</div>
      </div>
    `).join('');

    const warnBox = $('orderModalWarn');
    const warnLines = [];
    if (schedWarns.length > 0) {
      warnLines.push(`<strong>Schedule Alert:</strong><br>${schedWarns.map((w) => `• ${w}`).join('<br>')}`);
    }
    if (missing.length > 0) {
      warnLines.push(`<strong>Missing Fields:</strong> Could not auto-parse <strong>${missing.join(', ')}</strong>. Please verify highlighted yellow fields.`);
    }
    warnLines.push('<strong>Fundus Map Update Required (Stand-By):</strong> Tumor clock-hour &amp; limbus distance are not on the Order Form PDF. Please drag the tumor to its clinical location on the <strong>Retinal / Fundus Map</strong>.');
    warnBox.innerHTML = warnLines.join('<br><br>');
    warnBox.classList.remove('hidden');

    modal.classList.remove('hidden');
    $('orderModalAckBtn')?.focus();
  }
}

function initOrderFormDropZone() {
  const dropZone = $('orderDropZone');
  const miniDrop = $('orderMiniDrop');
  const browseBtn = $('orderBrowseBtn');
  const fileInput = $('orderFileInput');
  const overlay = $('globalDropOverlay');
  const modal = $('orderReviewModal');
  const ackBtn = $('orderModalAckBtn');

  const closeModal = () => { if (modal) modal.classList.add('hidden'); };
  if (ackBtn) ackBtn.addEventListener('click', closeModal);
  if (modal) {
    modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
    document.addEventListener('keydown', (e) => {
      if (!modal.classList.contains('hidden') && (e.key === 'Escape' || e.key === 'Enter')) {
        e.preventDefault();
        closeModal();
      }
    });
  }

  const handleFile = async (file) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      showClinicalNotice('Please drop a valid UM Eye Plaque Order Form PDF file (.pdf).');
      return;
    }

    const pModal = $('pdfParsingModal');
    const pFill = $('pdfParseBarFill');
    const pStage = $('pdfParseStage');
    const pPct = $('pdfParsePct');
    const setParseProgress = (pct, msg) => {
      if (pFill) pFill.style.width = `${pct}%`;
      if (pPct) pPct.textContent = `${pct}%`;
      if (pStage) pStage.textContent = msg;
    };

    if ($('pdfParseFileName')) $('pdfParseFileName').textContent = file.name;
    setParseProgress(18, 'Loading local PDF engine (no PHI uploaded)...');
    if (pModal) pModal.classList.remove('hidden');

    // Smooth staged progress ticks while PDF.js worker initializes & parses
    const t1 = setTimeout(() => setParseProgress(48, 'Extracting AcroForm fields & clinical annotations...'), 260);
    const t2 = setTimeout(() => setParseProgress(76, 'Analyzing tumor, plaque & schedule parameters...'), 750);

    try {
      const parsed = await parseOrderFormPdf(file);
      clearTimeout(t1);
      clearTimeout(t2);
      setParseProgress(100, 'Populating 3D treatment plan...');
      await new Promise((r) => setTimeout(r, 180));
      if (pModal) pModal.classList.add('hidden');
      applyParsedOrderForm(parsed, file.name);
    } catch (err) {
      clearTimeout(t1);
      clearTimeout(t2);
      if (pModal) pModal.classList.add('hidden');
      alert(`Could not parse PDF: ${err.message}`);
    }
  };

  const openPicker = () => { fileInput.value = ''; fileInput.click(); };
  browseBtn.addEventListener('click', (e) => { e.stopPropagation(); openPicker(); });
  dropZone.addEventListener('click', openPicker);
  miniDrop.addEventListener('click', openPicker);
  fileInput.addEventListener('change', (e) => handleFile(e.target.files?.[0]));

  // Local drop zones
  for (const dz of [dropZone, miniDrop]) {
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove('drag-over');
      overlay.classList.add('hidden');
      handleFile(e.dataTransfer?.files?.[0]);
    });
  }

  // Full-window drag & drop overlay so dropping anywhere on the TPS works effortlessly (zero-lag)
  let dragDepth = 0;
  for (const dz of [dropZone, miniDrop]) {
    dz.addEventListener('drop', () => { dragDepth = 0; });
  }
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth++;
      if (dragDepth === 1) overlay.classList.remove('hidden');
    }
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.add('hidden');
    handleFile(e.dataTransfer?.files?.[0]);
  });
}

// =========================================================================
// Event Wiring & Initialization
// =========================================================================
function setSegmentedActive(containerId, attr, val) {
  const container = $(containerId);
  if (!container) return;
  container.querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute(attr) === String(val));
  });
}

function init() {
  viewport3D = new EyeViewport3D($('viewport3d'));
  plaqueLoader = new PlaqueLoaderCanvas($('plaqueLoaderCanvas'), (seedId) => {
    if (state.disabledSeedIds.has(seedId)) {
      state.disabledSeedIds.delete(seedId);
    } else {
      // Enforce minimum 3 active seeds for Custom Conformer partial loading
      if (state.plaqueMode === 'custom') {
        const totalCap = getCustomPlaqueDef(state.customPlaqueId).seeds.length;
        const remainingActive = totalCap - state.disabledSeedIds.size - 1;
        if (remainingActive < 3) return;
      }
      state.disabledSeedIds.add(seedId);
    }

    recomputeAll(false);
  });
  fundusMap = new FundusMapCanvas($('fundusCanvas'), ({ clockHour, limbusArcMm, button }) => {
    if (!state.eye) return;
    if (button === 2) {
      // Right-click drag moves Plaque independently when Center Plaque over Tumor is unchecked
      if (state.lockPlaqueToTumor && !state.noTumorMode) return;
      state.plaqueClockHour = clockHour;
      state.plaqueLimbusArcMm = limbusArcMm;
      state.tumorPosConfirmed = true;
      recomputeAll(true);
      return;
    }
    // Left-click drag moves Tumor (and Plaque if locked or in noTumorMode)
    state.tumorClockHour = clockHour;
    state.tumorLimbusArcMm = limbusArcMm;
    state.tumorPosConfirmed = true;
    recomputeAll(true);
  });

  const updateSliceZoomHint = (zoom) => {
    if ($('sliceZoomHint')) {
      $('sliceZoomHint').textContent = `Zoom ${zoom.toFixed(1)}x · Wheel zoom · Left-drag pan · Dbl-click reset (Synced)`;
    }
  };
  sliceCanvas = new MeridionalSliceCanvas($('sliceCanvas'), (view) => {
    if (sliceTransverseCanvas) sliceTransverseCanvas.syncView(view);
    updateSliceZoomHint(view.zoom);
  });
  if ($('sliceTransverseCanvas')) {
    sliceTransverseCanvas = new MeridionalSliceCanvas($('sliceTransverseCanvas'), (view) => {
      if (sliceCanvas) sliceCanvas.syncView(view);
      updateSliceZoomHint(view.zoom);
    });
  }
  dvhChart = new DvhChartCanvas($('dvhCanvas'));
  pddChart = new PddChartCanvas($('pddCanvas'));

  // Init split dates & custom time pickers
  syncScheduleInputsFromState();
  updateSolverInputLocks();

  // Patient info + Plaque ID (EPYYYY-NN format)
  $('patientName').addEventListener('input', (e) => {
    state.patientName = e.target.value;
    updateRequiredFieldHighlights();
  });
  $('patientMrn').addEventListener('input', (e) => {
    state.patientMrn = e.target.value;
    updateRequiredFieldHighlights();
  });
  if ($('plaqueId')) {
    $('plaqueId').value = state.plaqueId;
    const validatePlaqueId = (formatOnBlur) => {
      const inp = $('plaqueId');
      const raw = inp.value.trim();
      state.plaqueId = formatOnBlur ? raw.toUpperCase() : raw;
      if (formatOnBlur && raw) inp.value = state.plaqueId;
      const isPrefixOnly = /^EP\d{4}-?$/i.test(raw);
      const isBad = raw !== '' && !isPrefixOnly && !PLAQUE_ID_RE.test(raw);
      inp.classList.toggle('input-invalid', isBad);
      updateRequiredFieldHighlights();
    };
    $('plaqueId').addEventListener('input', () => validatePlaqueId(false));
    $('plaqueId').addEventListener('blur', () => validatePlaqueId(true));
  }

  // Plaque size & shape
  $('plaqueSize').addEventListener('change', (e) => {
    state.plaqueSize = parseInt(e.target.value, 10) || null;
    state.disabledSeedIds.clear();
    if (state.plaqueSize === 10) {
      state.isNotched = false;
      setSegmentedActive('plaqueShapeToggle', 'data-shape', 'round');
    }
    recomputeAll(false);
  });

  $('plaqueShapeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    state.isNotched = btn.dataset.shape === 'notched';
    state.autoAimNotch = state.isNotched;
    setSegmentedActive('plaqueShapeToggle', 'data-shape', btn.dataset.shape);
    recomputeAll(false);
  });

  $('btnLoadAllSeeds').addEventListener('click', () => {
    state.disabledSeedIds.clear();
    recomputeAll(false);
  });

  let preCorneaSnap = null;
  if ($('btnCenterCornea')) {
    $('btnCenterCornea').addEventListener('click', () => {
      const isCurrentlyCornea = state.plaqueLimbusArcMm <= -5.5;
      if (isCurrentlyCornea) {
        // Toggle OFF: restore previous position & Fundus view (or default posterior position)
        const prev = preCorneaSnap || {
          fundusView: 'posterior',
          plaqueClockHour: 9.0,
          plaqueLimbusArcMm: 18.0,
          tumorClockHour: 9.0,
          tumorLimbusArcMm: 18.0
        };
        state.fundusView = prev.fundusView;
        setSegmentedActive('fundusViewToggle', 'data-fview', state.fundusView);
        state.plaqueClockHour = prev.plaqueClockHour;
        state.plaqueLimbusArcMm = prev.plaqueLimbusArcMm;
        if (state.lockPlaqueToTumor || state.noTumorMode) {
          state.tumorClockHour = prev.tumorClockHour;
          state.tumorLimbusArcMm = prev.tumorLimbusArcMm;
        }
        preCorneaSnap = null;
        if ($('plaqueClock')) $('plaqueClock').value = String(state.plaqueClockHour);
        if ($('plaqueLimbus')) $('plaqueLimbus').value = String(state.plaqueLimbusArcMm);
        recomputeAll(true);
        if (viewport3D && isPlanReady()) viewport3D.setCameraPreset('plaque');
        return;
      }

      // Toggle ON: save current position & snap Plaque (and Tumor if locked) to exact Cornea Apex
      preCorneaSnap = {
        fundusView: state.fundusView,
        plaqueClockHour: state.plaqueClockHour,
        plaqueLimbusArcMm: state.plaqueLimbusArcMm,
        tumorClockHour: state.tumorClockHour,
        tumorLimbusArcMm: state.tumorLimbusArcMm
      };
      const corneaArcMm = Number((-EYE_ANATOMY.limbusThetaDeg * (Math.PI / 180) * EYE_ANATOMY.outerRadiusMm).toFixed(2));
      state.fundusView = 'anterior';
      setSegmentedActive('fundusViewToggle', 'data-fview', 'anterior');
      state.plaqueClockHour = 12.0;
      state.plaqueLimbusArcMm = corneaArcMm;
      if (state.lockPlaqueToTumor || state.noTumorMode) {
        state.tumorClockHour = 12.0;
        state.tumorLimbusArcMm = corneaArcMm;
      }
      state.tumorPosConfirmed = true;
      if ($('plaqueClock')) $('plaqueClock').value = '12';
      if ($('plaqueLimbus')) $('plaqueLimbus').value = String(corneaArcMm);
      recomputeAll(true);
      if (viewport3D && isPlanReady()) viewport3D.setCameraPreset('anterior');
    });
  }

  $('btnAimNotch').addEventListener('click', () => {
    if (!state.eye) return;
    if (state.isNotched) {
      state.autoAimNotch = !state.autoAimNotch;
      if (state.autoAimNotch) {
        state.plaqueRotationDeg = computeAimNotchToOnhDeg(state.eye, state.plaqueClockHour, state.plaqueLimbusArcMm);
      }
    } else {
      state.plaqueRotationDeg = computeAimNotchToOnhDeg(state.eye, state.plaqueClockHour, state.plaqueLimbusArcMm);
    }
    recomputeAll(true);
  });

  if ($('btnShapeDome')) {
    $('btnShapeDome').addEventListener('click', () => {
      if (state.noTumorMode) return;
      state.tumorShape = 'dome';
      syncTumorShapeUI();
      recomputeAll(true);
    });
  }
  if ($('btnShapePeak')) {
    $('btnShapePeak').addEventListener('click', () => {
      if (state.noTumorMode) return;
      state.tumorShape = 'peak';
      syncTumorShapeUI();
      recomputeAll(true);
    });
  }
  if ($('tumorShapeSlider')) {
    $('tumorShapeSlider').addEventListener('input', (e) => {
      if (state.noTumorMode) return;
      const pct = Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0));
      state.tumorShape = pct === 0 ? 'dome' : pct === 100 ? 'peak' : `dome_peak:${(pct / 100).toFixed(2)}`;
      syncTumorShapeUI();
      recomputeAll(true);
    });
  }
  if ($('tumorShapeToggle')) {
    $('tumorShapeToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      state.tumorShape = btn.dataset.tshape;
      syncTumorShapeUI();
      recomputeAll(true);
    });
  }

  if ($('noTumorMode')) {
    $('noTumorMode').addEventListener('change', (e) => {
      state.noTumorMode = e.target.checked;
      if (state.noTumorMode) {
        state.tumorWidthMm = null;
        state.tumorLengthMm = null;
        state.tumorApexMm = null;
        $('tumorWidth').value = '';
        $('tumorLength').value = '';
        $('tumorApex').value = '';
        state.rxToApex = false;
        $('rxToApex').checked = false;
        if (!state.comsMin5mm && !(state.rxDepthMm > 0)) {
          $('rxDepth').value = '';
        }
        recomputeAll(true);
        if (!state.comsMin5mm && !(state.rxDepthMm > 0)) {
          $('rxDepth').focus();
        }
      } else {
        if (!state.comsMin5mm) {
          state.rxToApex = true;
          $('rxToApex').checked = true;
        }
        recomputeAll(true);
      }
    });
  }

  // Reusable Square Clock-Hand Rotary Dial binder (-180°..+180°) for both Plaque & Tumor Rotation
  const bindRotaryDial = (dialId, stateKey, onManualRotate = null) => {
    const dial = $(dialId);
    if (!dial) return;
    const wrapSignedDeg = (d) => {
      let a = ((d + 180) % 360 + 360) % 360 - 180;
      if (a === -180 && d > 0) a = 180;
      return a;
    };
    const updateFromPointer = (e) => {
      const rect = dial.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width * 0.5);
      const dy = e.clientY - (rect.top + rect.height * 0.5);
      if (Math.hypot(dx, dy) < 4) return;
      const rawDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      const step = e.shiftKey ? 1 : 5;
      const snapped = wrapSignedDeg(Math.round(rawDeg / step) * step);
      if (snapped !== state[stateKey]) {
        if (onManualRotate) onManualRotate();
        state[stateKey] = snapped;
        recomputeAll(true);
      }
    };
    let dialDragging = false;
    dial.addEventListener('pointerdown', (e) => {
      dialDragging = true;
      dial.classList.add('dragging');
      dial.setPointerCapture(e.pointerId);
      updateFromPointer(e);
    });
    dial.addEventListener('pointermove', (e) => {
      if (!dialDragging) return;
      updateFromPointer(e);
    });
    const endDrag = () => {
      dialDragging = false;
      dial.classList.remove('dragging');
    };
    dial.addEventListener('pointerup', endDrag);
    dial.addEventListener('pointercancel', endDrag);
    dial.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (onManualRotate) onManualRotate();
      state[stateKey] = wrapSignedDeg(state[stateKey] + (e.deltaY < 0 ? 5 : -5));
      recomputeAll(true);
    }, { passive: false });
    dial.addEventListener('dblclick', () => {
      if (onManualRotate) onManualRotate();
      state[stateKey] = 0;
      recomputeAll(true);
    });
    dial.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (onManualRotate) onManualRotate();
        state[stateKey] = wrapSignedDeg(state[stateKey] + 5);
        recomputeAll(true);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (onManualRotate) onManualRotate();
        state[stateKey] = wrapSignedDeg(state[stateKey] - 5);
        recomputeAll(true);
      } else if (e.key === '0' || e.key === 'Home') {
        e.preventDefault();
        if (onManualRotate) onManualRotate();
        state[stateKey] = 0;
        recomputeAll(true);
      }
    });
  };
  bindRotaryDial('plaqueRotDial', 'plaqueRotationDeg', () => { state.autoAimNotch = false; });
  bindRotaryDial('tumorRotDial', 'tumorRotationDeg');

  // Model / Dataset / Medium toggles (TG-43U1 2D Line-Source enforced clinically per ABS/TG-43U1)
  if ($('modelToggle')) {
    $('modelToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.model = btn.dataset.model;
      setSegmentedActive('modelToggle', 'data-model', state.model);
      recomputeAll(false);
    });
  }
  $('datasetToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    state.dataset = btn.dataset.dataset;
    setSegmentedActive('datasetToggle', 'data-dataset', state.dataset);
    recomputeAll(false);
  });
  if ($('mediumToggle')) {
    $('mediumToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.medium = btn.dataset.medium;
      setSegmentedActive('mediumToggle', 'data-medium', state.medium);
      recomputeAll(false);
    });
  }

  // Solver Mode & Prescription
  $('solveModeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    state.solveMode = btn.dataset.solve;
    setSegmentedActive('solveModeToggle', 'data-solve', state.solveMode);
    updateSolverInputLocks();
    recomputeAll(true);
  });

  $('rxDose').addEventListener('input', (e) => {
    const raw = e.target.value.trim();
    const val = parseFloat(raw);
    state.rxDoseGy = raw !== '' && Number.isFinite(val) && val > 0 ? val : null;
    recomputeAll(true);
  });
  $('seedActivity').addEventListener('input', (e) => {
    state.seedActivityU = Math.max(0.05, parseFloat(e.target.value) || 1);
    recomputeAll(true);
  });
  $('rxToApex').addEventListener('change', (e) => {
    state.rxToApex = e.target.checked;
    if (state.rxToApex) {
      state.comsMin5mm = false;
      $('comsMin5mm').checked = false;
    }
    recomputeAll(true);
  });
  $('comsMin5mm').addEventListener('change', (e) => {
    state.comsMin5mm = e.target.checked;
    if (state.comsMin5mm) {
      state.rxToApex = false;
      $('rxToApex').checked = false;
    }
    recomputeAll(true);
  });
  $('rxDepth').addEventListener('input', (e) => {
    const raw = e.target.value.trim();
    const val = parseFloat(raw);
    if (raw === '') {
      state.rxDepthMm = null;
      recomputeAll(true);
    } else if (Number.isFinite(val) && val >= 0.5 && val <= 15.0) {
      state.rxDepthMm = val;
      recomputeAll(true);
    }
  });
  $('durationHours').addEventListener('input', (e) => {
    state.durationHours = Math.max(1, parseFloat(e.target.value) || 101);
    syncRemovalFromDuration();
    recomputeAll(true);
  });
  // Expedia-Style Dual-Month Range Calendar + Custom Time Pickers
  const closeAllTimeMenus = () => {
    if ($('implantTimeMenu')) $('implantTimeMenu').classList.add('hidden');
    if ($('removalTimeMenu')) $('removalTimeMenu').classList.add('hidden');
  };

  const applyImplantDateStr = (dVal, autoPairUm = true) => {
    const tVal = parseFlexibleTime24($('implantTimeInput').value) || splitIsoDateTime(state.implantDate).time || '08:30';
    if (!dVal) return;
    state.implantDate = `${dVal}T${tVal}`;
    syncPlaqueIdYearFromImplant(true);
    if (state.solveMode === 'duration') syncRemovalFromDuration();
    else if (autoPairUm) syncRemovalFromImplantWithUmRule();
    else syncDurationFromDates();
    syncScheduleInputsFromState();
    recomputeAll(true);
  };

  const applyRemovalDateStr = (dVal) => {
    const tVal = parseFlexibleTime24($('removalTimeInput').value) || splitIsoDateTime(state.removalDate).time || '13:30';
    if (!dVal) return;
    state.removalDate = `${dVal}T${tVal}`;
    syncDurationFromDates();
    syncScheduleInputsFromState();
    recomputeAll(true);
  };

  const applyImplantTimeChange = () => {
    const dVal = splitIsoDateTime(state.implantDate).date;
    applyImplantDateStr(dVal, true);
  };
  const applyRemovalTimeChange = () => {
    const dVal = splitIsoDateTime(state.removalDate).date;
    applyRemovalDateStr(dVal);
  };

  // Dual-month Range Calendar Controller
  {
    const pop = $('dateRangePopover');
    const monthsEl = $('rangeCalMonths');
    const statusEl = $('rangeCalStatus');
    const summaryEl = $('rangeCalSummary');
    const impBtn = $('implantDateBtn');
    const remBtn = $('removalDateBtn');

    let viewYear = 2026;
    let viewMonth = 0; // 0-indexed
    let pickStep = 'start'; // 'start' | 'end'
    let draftStart = null;  // 'YYYY-MM-DD'
    let hoverIso = null;

    const toIso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const todayIso = (() => {
      const n = new Date();
      return toIso(n.getFullYear(), n.getMonth(), n.getDate());
    })();
    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];

    const closeCal = () => {
      pop.classList.add('hidden');
      impBtn.classList.remove('open');
      remBtn.classList.remove('open');
      hoverIso = null;
    };

    const renderRangeCal = () => {
      const impIso = draftStart || splitIsoDateTime(state.implantDate).date;
      const remIso = pickStep === 'end'
        ? (hoverIso && hoverIso > impIso ? hoverIso : splitIsoDateTime(state.removalDate).date)
        : splitIsoDateTime(state.removalDate).date;

      statusEl.textContent = pickStep === 'start'
        ? 'Step 1: Click Implant Date'
        : `Step 2: Click Removal Date (Implant: ${formatDisplayDate(impIso)})`;

      if (impIso && remIso && remIso > impIso) {
        const dDays = Math.round((new Date(`${remIso}T12:00`) - new Date(`${impIso}T12:00`)) / 86400000);
        summaryEl.textContent = `${formatDisplayDate(impIso)} → ${formatDisplayDate(remIso)} (${dDays} days · ${state.durationHours.toFixed(1)} hr)`;
      } else {
        summaryEl.textContent = impIso ? `Implant: ${formatDisplayDate(impIso)}` : '';
      }

      const buildMonthHtml = (y, m) => {
        const firstDow = new Date(y, m, 1).getDay();
        const daysInMo = new Date(y, m + 1, 0).getDate();
        let cells = '';
        for (let i = 0; i < firstDow; i++) cells += '<span class="cal-day is-empty"></span>';
        for (let d = 1; d <= daysInMo; d++) {
          const iso = toIso(y, m, d);
          const cls = ['cal-day'];
          if (iso === todayIso) cls.push('is-today');
          if (iso === impIso) cls.push('is-start');
          if (iso === remIso && remIso >= impIso) cls.push('is-end');
          if (impIso && remIso && iso > impIso && iso < remIso) cls.push('in-range');
          cells += `<button type="button" class="${cls.join(' ')}" data-iso="${iso}">${d}</button>`;
        }
        return `
          <div class="cal-month">
            <div class="cal-month-title">${MONTH_NAMES[m]} ${y}</div>
            <div class="cal-weekdays"><span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span></div>
            <div class="cal-days-grid">${cells}</div>
          </div>`;
      };

      const m2 = (viewMonth + 1) % 12;
      const y2 = viewMonth === 11 ? viewYear + 1 : viewYear;
      monthsEl.innerHTML = buildMonthHtml(viewYear, viewMonth) + buildMonthHtml(y2, m2);
    };

    const openCal = (mode) => {
      closeAllTimeMenus();
      const baseIso = splitIsoDateTime(state.implantDate).date || todayIso;
      const [y, m] = baseIso.split('-').map(Number);
      viewYear = y;
      viewMonth = m - 1;
      pickStep = mode; // 'start' when Implant clicked, 'end' when Removal clicked
      draftStart = mode === 'end' ? splitIsoDateTime(state.implantDate).date : null;
      hoverIso = null;
      impBtn.classList.toggle('open', mode === 'start');
      remBtn.classList.toggle('open', mode === 'end');
      pop.classList.remove('hidden');
      renderRangeCal();
    };

    impBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!pop.classList.contains('hidden') && pickStep === 'start') closeCal();
      else openCal('start');
    });
    remBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (remBtn.disabled) return;
      if (!pop.classList.contains('hidden') && pickStep === 'end') closeCal();
      else openCal('end');
    });

    $('calPrevBtn').addEventListener('click', () => {
      viewMonth--;
      if (viewMonth < 0) { viewMonth = 11; viewYear--; }
      renderRangeCal();
    });
    $('calNextBtn').addEventListener('click', () => {
      viewMonth++;
      if (viewMonth > 11) { viewMonth = 0; viewYear++; }
      renderRangeCal();
    });

    monthsEl.addEventListener('mouseover', (e) => {
      if (pickStep !== 'end') return;
      const btn = e.target.closest('.cal-day[data-iso]');
      const iso = btn ? btn.dataset.iso : null;
      if (iso !== hoverIso) {
        hoverIso = iso;
        renderRangeCal();
      }
    });

    monthsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.cal-day[data-iso]');
      if (!btn) return;
      const clickedIso = btn.dataset.iso;
      if (pickStep === 'start' || (draftStart && clickedIso <= draftStart)) {
        draftStart = clickedIso;
        applyImplantDateStr(clickedIso, true);
        pickStep = 'end';
        impBtn.classList.remove('open');
        remBtn.classList.add('open');
        renderRangeCal();
      } else {
        applyRemovalDateStr(clickedIso);
        draftStart = null;
        closeCal();
      }
    });

    $('calPreset4d').addEventListener('click', () => {
      const impIso = draftStart || splitIsoDateTime(state.implantDate).date;
      if (!impIso) return;
      applyImplantDateStr(impIso, true);
      closeCal();
    });
    $('calPreset7d').addEventListener('click', () => {
      const impIso = draftStart || splitIsoDateTime(state.implantDate).date;
      if (!impIso) return;
      state.durationHours = 168.0;
      $('durationHours').value = '168.0';
      const tVal = parseFlexibleTime24($('implantTimeInput').value) || '08:30';
      state.implantDate = `${impIso}T${tVal}`;
      syncPlaqueIdYearFromImplant(true);
      syncRemovalFromDuration();
      recomputeAll(true);
      closeCal();
    });
    $('calDoneBtn').addEventListener('click', closeCal);

    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.custom-time-picker')) closeAllTimeMenus();
      if (!pop.classList.contains('hidden') && !e.target.closest('#dateRangePopover') && !e.target.closest('.date-trigger-btn')) {
        closeCal();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !pop.classList.contains('hidden')) closeCal();
    });
  }

  const wireCustomTimePicker = (inputId, btnId, menuId, onValidApply) => {
    const inp = $(inputId);
    const btn = $(btnId);
    const menu = $(menuId);
    if (!inp || !btn || !menu) return;

    const openMenu = () => {
      if (inp.disabled) return;
      closeAllTimeMenus();
      if ($('dateRangePopover')) $('dateRangePopover').classList.add('hidden');
      menu.classList.remove('hidden');
    };
    inp.addEventListener('focus', openMenu);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menu.classList.contains('hidden')) openMenu();
      else menu.classList.add('hidden');
    });
    menu.addEventListener('click', (e) => {
      const opt = e.target.closest('.time-opt');
      if (!opt) return;
      inp.value = opt.dataset.time;
      inp.classList.remove('input-invalid');
      menu.classList.add('hidden');
      onValidApply();
    });
    inp.addEventListener('input', () => {
      const parsed = parseFlexibleTime24(inp.value);
      inp.classList.toggle('input-invalid', inp.value.trim() !== '' && !parsed);
      if (parsed) onValidApply();
    });
    inp.addEventListener('blur', () => {
      const parsed = parseFlexibleTime24(inp.value);
      if (parsed) {
        inp.value = parsed;
        inp.classList.remove('input-invalid');
        onValidApply();
      } else {
        inp.classList.add('input-invalid');
      }
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.blur();
        menu.classList.add('hidden');
      } else if (e.key === 'Escape') {
        menu.classList.add('hidden');
      }
    });
  };

  wireCustomTimePicker('implantTimeInput', 'implantTimeBtn', 'implantTimeMenu', applyImplantTimeChange);
  wireCustomTimePicker('removalTimeInput', 'removalTimeBtn', 'removalTimeMenu', applyRemovalTimeChange);

  // Eye laterality & placement
  $('eyeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    state.eye = btn.dataset.eye;
    setSegmentedActive('eyeToggle', 'data-eye', state.eye);
    recomputeAll(true);
  });

  // Clickable eyes on the 3D Anatomical Laterality Face
  if ($('faceLateralitySvg')) {
    $('faceLateralitySvg').addEventListener('click', (e) => {
      const grp = e.target.closest('[data-eye-pick]');
      if (!grp) return;
      const picked = grp.getAttribute('data-eye-pick');
      if (picked && picked !== state.eye) {
        state.eye = picked;
        setSegmentedActive('eyeToggle', 'data-eye', state.eye);
        recomputeAll(true);
      }
    });
  }

  // Numeric format validation for Tumor W, L, and Height text inputs
  const DECIMAL_RE = /^\d+(\.\d+)?$/;
  const bindTumorDimInput = (id, stateKey, minVal, maxVal, label, onValidExtra = null) => {
    const inp = $(id);
    const errEl = $('tumorSizeError');
    const validate = (commitFormat) => {
      const raw = inp.value.trim();
      if (raw === '') {
        inp.classList.remove('input-invalid');
        const anyInvalid = ['tumorWidth', 'tumorLength', 'tumorApex'].some((k) => $(k).classList.contains('input-invalid'));
        if (!anyInvalid) errEl.classList.add('hidden');
        state[stateKey] = null;
        recomputeAll(true);
        return;
      }
      const num = parseFloat(raw);
      const ok = DECIMAL_RE.test(raw) && Number.isFinite(num) && num >= minVal && num <= maxVal;
      inp.classList.toggle('input-invalid', !ok);
      if (!ok) {
        errEl.textContent = `${label} must be a valid number between ${minVal.toFixed(1)} and ${maxVal.toFixed(1)} mm.`;
        errEl.classList.remove('hidden');
        return;
      }
      // Clear error only if all three tumor inputs are valid
      const anyInvalid = ['tumorWidth', 'tumorLength', 'tumorApex'].some((k) => $(k).classList.contains('input-invalid'));
      if (!anyInvalid) errEl.classList.add('hidden');
      state[stateKey] = num;
      if (commitFormat) inp.value = num.toFixed(1);
      if (onValidExtra) onValidExtra(num);
      recomputeAll(true);
    };
    inp.addEventListener('input', () => validate(false));
    inp.addEventListener('blur', () => validate(true));
  };

  bindTumorDimInput('tumorWidth', 'tumorWidthMm', 1.0, 22.0, 'Tumor W');
  bindTumorDimInput('tumorLength', 'tumorLengthMm', 1.0, 22.0, 'Tumor L');
  bindTumorDimInput('tumorApex', 'tumorApexMm', 0.5, 15.0, 'Tumor Height');

  // Apply Recommended COMS Plaque Size (+4 mm margin)
  $('btnApplyRecPlaque').addEventListener('click', (e) => {
    const rec = parseInt(e.target.dataset.recSize, 10);
    if (!rec) return;
    state.plaqueSize = rec;
    $('plaqueSize').value = String(rec);
    state.disabledSeedIds.clear();
    if (state.plaqueSize === 10) {
      state.isNotched = false;
      setSegmentedActive('plaqueShapeToggle', 'data-shape', 'round');
    }
    recomputeAll(false);
  });

  // Quick Duration Preset buttons (101 h / 168 h)
  document.querySelectorAll('[data-dur-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.solveMode === 'duration') return;
      state.durationHours = parseFloat(btn.dataset.durPreset);
      $('durationHours').value = state.durationHours.toFixed(1);
      syncRemovalFromDuration();
      recomputeAll(true);
    });
  });

  $('lockPlaqueToTumor').addEventListener('change', (e) => {
    state.lockPlaqueToTumor = e.target.checked;
    recomputeAll(true);
  });

  // 3D Viewport layers & camera presets
  document.querySelectorAll('.layer-toggles input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', () => {
      viewport3D.setLayerVisibility(cb.dataset.layer, cb.checked);
      schedule2DRedraw();
    });
  });

  document.querySelectorAll('.cam-presets button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cam-presets button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      viewport3D.setCameraPreset(btn.dataset.cam);
    });
  });

  if ($('orbitModeToggle')) {
    $('orbitModeToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-orbit-mode]');
      if (!btn) return;
      $('orbitModeToggle').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      viewport3D.setOrbitMode(btn.dataset.orbitMode);
    });
  }

  // Maximize / Restore view toggles with outward (expand) vs inward (restore) arrow icons
  const ICON_EXPAND = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2h4v4M14 2l-4.5 4.5M6 14H2v-4M2 14l4.5-4.5"/></svg>';
  const ICON_RESTORE = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 6h4M10 6V2M14 2l-4 4M6 10H2M6 10v4M2 14l4-4"/></svg>';

  document.querySelectorAll('.view-max-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cp = $('centerPanel');
      const target = btn.dataset.maxView;
      const nextLayout = cp.dataset.layout === target ? 'three' : target;
      cp.dataset.layout = nextLayout;

      document.querySelectorAll('.view-max-btn').forEach((b) => {
        const isMax = nextLayout === b.dataset.maxView;
        b.classList.toggle('active', isMax);
        const hasLabel = b.dataset.hasLabel === '1';
        b.innerHTML = (isMax ? ICON_RESTORE : ICON_EXPAND) + (hasLabel ? `<span>${isMax ? 'Restore' : 'Maximize'}</span>` : '');
      });
      schedule2DRedraw();
    });
  });

  // Fundus Post/Ant, Isodose toggle & Slice %/Gy toggles
  if ($('toggleFundusIsoBtn')) {
    $('toggleFundusIsoBtn').addEventListener('click', () => {
      state.showFundusIsodose = !state.showFundusIsodose;
      $('toggleFundusIsoBtn').classList.toggle('active', state.showFundusIsodose);
      schedule2DRedraw();
    });
  }
  if ($('fundusViewToggle')) {
    $('fundusViewToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.fundusView = btn.dataset.fview;
      setSegmentedActive('fundusViewToggle', 'data-fview', state.fundusView);
      schedule2DRedraw();
    });
  }
  if ($('toggleSliceIsoBtn')) {
    $('toggleSliceIsoBtn').addEventListener('click', () => {
      state.showSliceIsodose = !state.showSliceIsodose;
      $('toggleSliceIsoBtn').classList.toggle('active', state.showSliceIsodose);
      render2DCanvases();
    });
  }

  if ($('toggleEyelidBtn')) {
    $('toggleEyelidBtn').addEventListener('click', () => {
      state.showEyelid = !state.showEyelid;
      $('toggleEyelidBtn').classList.toggle('active', state.showEyelid);
      render2DCanvases();
    });
  }

  $('toggleComsPtsBtn').addEventListener('click', () => {
    state.showComsPoints = !state.showComsPoints;
    $('toggleComsPtsBtn').classList.toggle('active', state.showComsPoints);
    schedule2DRedraw();
  });
  $('sliceIsoUnitToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    state.sliceIsoUnit = btn.dataset.unit;
    setSegmentedActive('sliceIsoUnitToggle', 'data-unit', state.sliceIsoUnit);
    schedule2DRedraw();
  });

  // Right Panel Tabs
  $('rightPanelTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    setActiveDosimetryTab(btn.dataset.rtab);
  });

  if ($('chartTabs')) {
    $('chartTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.activeChartTab = btn.dataset.ctab;
      $('chartTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      $('ctab-dvh').classList.toggle('hidden', state.activeChartTab !== 'dvh');
      $('ctab-pdd').classList.toggle('hidden', state.activeChartTab !== 'pdd');
      schedule2DRedraw();
    });
  }

  // Custom vs COMS Plaque Mode Toggle
  if ($('plaqueModeToggle')) {
    $('plaqueModeToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || !btn.dataset.pmode) return;
      const newMode = btn.dataset.pmode;
      if (newMode === state.plaqueMode) return;
      state.plaqueMode = newMode;
      setSegmentedActive('plaqueModeToggle', 'data-pmode', newMode);
      state.disabledSeedIds.clear();

      if (newMode === 'custom') {
        const def = getCustomPlaqueDef(state.customPlaqueId);
        // Apply clinical defaults for selected Custom Plaque (default 1D Point-Source, toggleable)
        state.model = def.defaultModel || 'point';
        setSegmentedActive('modelToggle', 'data-model', state.model);
        if (!state.eye) {
          state.eye = 'OD';
          setSegmentedActive('eyeToggle', 'data-eye', 'OD');
        }
        state.noTumorMode = true;
        if ($('noTumorMode')) $('noTumorMode').checked = true;
        state.tumorWidthMm = null;
        state.tumorLengthMm = null;
        state.tumorApexMm = null;
        $('tumorWidth').value = '';
        $('tumorLength').value = '';
        $('tumorApex').value = '';
        state.rxToApex = false;
        state.comsMin5mm = false;
        $('rxToApex').checked = false;
        $('comsMin5mm').checked = false;
        state.rxDoseGy = def.defaultRxDoseGy;
        state.rxDepthMm = def.defaultRxDepthMm;
        state.durationHours = def.defaultDurationHours;
        $('rxDose').value = def.defaultRxDoseGy.toFixed(1);
        $('rxDepth').value = def.defaultRxDepthMm.toFixed(1);
        $('durationHours').value = def.defaultDurationHours.toFixed(1);
        syncRemovalFromDuration();

        // Seat on Anterior Cornea (+Z pole) & switch Fundus Map to Cornea View
        const corneaArcMm = Number((-EYE_ANATOMY.limbusThetaDeg * (Math.PI / 180) * EYE_ANATOMY.outerRadiusMm).toFixed(2));
        state.fundusView = 'anterior';
        setSegmentedActive('fundusViewToggle', 'data-fview', 'anterior');
        state.plaqueClockHour = 12.0;
        state.plaqueLimbusArcMm = corneaArcMm;
        state.tumorClockHour = 12.0;
        state.tumorLimbusArcMm = corneaArcMm;
        state.plaqueRotationDeg = 0;
        state.tumorPosConfirmed = true;
        updateSolverInputLocks();
        recomputeAll(false);
        if (viewport3D && isPlanReady()) viewport3D.setCameraPreset('anterior');
      } else {
        // Return cleanly to COMS Plaque mode (restore 2D Line-Source default, toggleable)
        state.model = 'line';
        setSegmentedActive('modelToggle', 'data-model', 'line');
        state.fundusView = 'posterior';
        setSegmentedActive('fundusViewToggle', 'data-fview', 'posterior');
        updateSolverInputLocks();
        recomputeAll(false);
        if (viewport3D && isPlanReady()) viewport3D.setCameraPreset('plaque');
      }
    });
  }

  if ($('customPlaqueSelect')) {
    $('customPlaqueSelect').addEventListener('change', (e) => {
      state.customPlaqueId = e.target.value || 'conformer09';
      state.disabledSeedIds.clear();
      recomputeAll(false);
    });
  }

  if ($('customRxTargetToggle')) {
    $('customRxTargetToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || !btn.dataset.rxtarget) return;
      state.customRxTarget = btn.dataset.rxtarget;
      setSegmentedActive('customRxTargetToggle', 'data-rxtarget', state.customRxTarget);
      recomputeAll(false);
    });
  }

  // Load Example button (Clinical OD Juxtapapillary Melanoma, 16 mm Notched)
  $('loadExampleBtn').addEventListener('click', () => {
    state.plaqueMode = 'coms';
    setSegmentedActive('plaqueModeToggle', 'data-pmode', 'coms');
    state.fundusView = 'posterior';
    setSegmentedActive('fundusViewToggle', 'data-fview', 'posterior');
    state.patientName = 'Doe, John (Example)';
    state.patientMrn = '100200300';
    state.plaqueId = 'EP2026-01';
    state.eye = 'OD';
    state.noTumorMode = false;
    if ($('noTumorMode')) $('noTumorMode').checked = false;
    state.tumorShape = 'dome_peak:0.40';
    syncTumorShapeUI();
    state.plaqueSize = 16;
    state.isNotched = true;
    state.autoAimNotch = true;
    state.disabledSeedIds.clear();
    state.tumorApexMm = 3.4;
    state.tumorWidthMm = 12.0;
    state.tumorLengthMm = 9.0;
    state.tumorClockHour = 3.517;
    state.tumorLimbusArcMm = 20.0;
    state.tumorPosConfirmed = true;
    state.lockPlaqueToTumor = true;
    state.plaqueClockHour = 3.517;
    state.plaqueLimbusArcMm = 20.0;
    state.plaqueRotationDeg = computeAimNotchToOnhDeg('OD', 3.517, 20.0);
    state.rxDoseGy = 85.0;
    state.durationHours = 101.0;
    state.solveMode = 'activity';

    $('patientName').value = state.patientName;
    $('patientMrn').value = state.patientMrn;
    if ($('plaqueId')) {
      $('plaqueId').value = state.plaqueId;
      $('plaqueId').classList.remove('input-invalid');
    }
    $('plaqueSize').value = '16';
    $('tumorApex').value = '3.4';
    $('tumorWidth').value = '12.0';
    $('tumorLength').value = '9.0';
    state.rxToApex = true;
    state.comsMin5mm = false;
    $('rxToApex').checked = true;
    $('comsMin5mm').checked = false;
    $('rxDose').value = '85.0';
    $('durationHours').value = '101.0';
    $('lockPlaqueToTumor').checked = true;
    setSegmentedActive('eyeToggle', 'data-eye', 'OD');
    setSegmentedActive('plaqueShapeToggle', 'data-shape', 'notched');
    setSegmentedActive('solveModeToggle', 'data-solve', 'activity');
    updateSolverInputLocks();
    syncRemovalFromDuration();
    recomputeAll(false);
    viewport3D.setCameraPreset('plaque');
  });

  $('resetPlanBtn').addEventListener('click', () => location.reload());

  // PDF Report Export (with Pre-Report Clinical Completeness Audit)
  $('exportReportBtn').addEventListener('click', async () => {
    const missing = getMissingRequiredFields();
    if (missing.length > 0 || !lastPlan) {
      alert(`Please complete the highlighted required clinical fields before generating the PDF report:\n\n• ${missing.join('\n• ')}`);
      return;
    }

    const reportWarnings = [];
    let firstFocusId = null;
    if (!state.patientName.trim()) {
      reportWarnings.push('Patient Name');
      firstFocusId = firstFocusId || 'patientName';
    }
    if (!state.patientMrn.trim()) {
      reportWarnings.push('MRN');
      firstFocusId = firstFocusId || 'patientMrn';
    }
    if (!PLAQUE_ID_RE.test((state.plaqueId || '').trim())) {
      reportWarnings.push('Plaque ID (expected format: EPYYYY-NN, e.g. EP2026-98)');
      firstFocusId = firstFocusId || 'plaqueId';
    }
    if (!state.tumorPosConfirmed) {
      reportWarnings.push('Fundus Map Tumor Location (not yet confirmed on Fundus diagram)');
    }

    if (reportWarnings.length > 0) {
      const proceed = confirm(
        `⚠️ Missing / Unconfirmed Report Information:\n\n` +
        `• ${reportWarnings.join('\n• ')}\n\n` +
        `Click "Cancel" to complete these fields first, or "OK" to generate the PDF report anyway.`
      );
      if (!proceed) {
        if (firstFocusId && $(firstFocusId)) {
          $(firstFocusId).scrollIntoView({ behavior: 'smooth', block: 'center' });
          $(firstFocusId).focus();
        }
        return;
      }
    }

    const btn = $('exportReportBtn');
    const prevText = btn.textContent;
    btn.textContent = 'Generating...';
    btn.disabled = true;
    try {
      // Render crisp 2x HiDPI offscreen snapshots at logical ~320-360 px so fonts & seed badges are large and legible!
      const renderOffscreen = (logicalW, logicalH, drawFn) => {
        const dpr = 2;
        const c = document.createElement('canvas');
        c.width = logicalW * dpr;
        c.height = logicalH * dpr;
        c.dataset.pdfDpr = String(dpr);
        drawFn(c);
        return { dataUrl: c.toDataURL('image/png'), w: c.width, h: c.height };
      };

      const imgPlaque = renderOffscreen(280, 280, (c) => {
        const tmp = new PlaqueLoaderCanvas(c, null);
        tmp.render({
          plaqueSize: state.plaqueSize,
          isNotched: state.isNotched,
          doseField: lastPlan.doseField,
          dataset: state.dataset,
          rotationDeg: state.plaqueRotationDeg,
          customRxPoints: lastPlan.customRxInfo?.points || null,
          forPdf: true
        });
      });

      const imgFundus = renderOffscreen(420, 420, (c) => {
        const tmp = new FundusMapCanvas(c, null);
        tmp.render({
          eye: state.eye,
          noTumorMode: state.noTumorMode,
          viewMode: state.fundusView,
          showIsodose: state.showFundusIsodose,
          tumorRotationDeg: state.tumorRotationDeg,
          tumorClockHour: state.tumorClockHour,
          tumorLimbusArcMm: state.tumorLimbusArcMm,
          tumorWidthMm: state.tumorWidthMm,
          tumorLengthMm: state.tumorLengthMm,
          plaqueFrame: lastPlaqueFrame,
          plaqueSize: state.plaqueSize,
          isNotched: state.isNotched,
          doseField: lastPlan.doseField,
          grid3D: lastGrid3D,
          doseScaleGyPerUnitRate: lastPlan.doseScaleGyPerUnitRate,
          rxDoseGy: lastPlan.rxDoseGy
        });
        if (!state.tumorPosConfirmed) {
          // Blur the unconfirmed Fundus diagram & overlay a crisp clinical warning badge
          const snap = document.createElement('canvas');
          snap.width = c.width;
          snap.height = c.height;
          snap.getContext('2d').drawImage(c, 0, 0);

          const ctx = c.getContext('2d');
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = '#fefce8';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.filter = 'blur(9px)';
          ctx.globalAlpha = 0.62;
          ctx.drawImage(snap, 0, 0);
          ctx.filter = 'none';
          ctx.globalAlpha = 1.0;

          // Centered high-contrast clinical warning card (in 2x pixel coords: 840 x 840)
          const bw = 640, bh = 112;
          const bx = (c.width - bw) * 0.5;
          const by = (c.height - bh) * 0.5;
          ctx.fillStyle = 'rgba(254, 252, 232, 0.96)';
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, 18);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#92400e';
          ctx.font = 'bold 25px Inter, Segoe UI, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            state.noTumorMode ? '⚠ PLAQUE LOCATION NOT CONFIRMED' : '⚠ TUMOR LOCATION NOT CONFIRMED',
            c.width * 0.5,
            by + 40
          );
          ctx.fillStyle = '#78350f';
          ctx.font = '600 19px Inter, Segoe UI, system-ui, sans-serif';
          ctx.fillText(
            'Fundus Map was not defined — OAR doses are unverified',
            c.width * 0.5,
            by + 78
          );
          ctx.restore();
        }
      });

      const imgSlice = renderOffscreen(580, 340, (c) => {
        const tmp = new MeridionalSliceCanvas(c);
        tmp.zoom = sliceCanvas.zoom;
        tmp.panU = sliceCanvas.panU;
        tmp.panV = sliceCanvas.panV;
        tmp.render({
          eye: state.eye,
          noTumorMode: state.noTumorMode,
          customRxTarget: state.customRxTarget,
          customRxPoints: lastPlan.customRxInfo?.points || null,
          tumorShape: state.tumorShape,
          planeMode: 'meridional',
          plaqueSize: state.plaqueSize,
          plaqueFrame: lastPlaqueFrame,
          tumorClockHour: state.tumorClockHour,
          tumorLimbusArcMm: state.tumorLimbusArcMm,
          tumorWidthMm: state.tumorWidthMm,
          tumorLengthMm: state.tumorLengthMm,
          tumorApexMm: state.tumorApexMm,
          tumorRotationDeg: state.tumorRotationDeg,
          doseField: lastPlan.doseField,
          grid3D: lastGrid3D,
          doseScaleGyPerUnitRate: lastPlan.doseScaleGyPerUnitRate,
          rxDoseGy: lastPlan.rxDoseGy,
          rxDepthMm: lastPlan.rxDepthMm,
          isodoseUnit: state.sliceIsoUnit,
          showIsodose: state.showSliceIsodose,
          showComsPoints: state.showComsPoints,
          showEyelid: state.plaqueMode === 'custom' && state.showEyelid,
          layers: viewport3D.layerVisibility,
          forPdf: true
        });
      });

      const imgTransverse = renderOffscreen(580, 340, (c) => {
        const tmp = new MeridionalSliceCanvas(c);
        tmp.zoom = sliceTransverseCanvas.zoom;
        tmp.panU = sliceTransverseCanvas.panU;
        tmp.panV = sliceTransverseCanvas.panV;
        tmp.render({
          eye: state.eye,
          noTumorMode: state.noTumorMode,
          customRxTarget: state.customRxTarget,
          customRxPoints: lastPlan.customRxInfo?.points || null,
          tumorShape: state.tumorShape,
          planeMode: 'transverse',
          plaqueSize: state.plaqueSize,
          plaqueFrame: lastPlaqueFrame,
          tumorClockHour: state.tumorClockHour,
          tumorLimbusArcMm: state.tumorLimbusArcMm,
          tumorWidthMm: state.tumorWidthMm,
          tumorLengthMm: state.tumorLengthMm,
          tumorApexMm: state.tumorApexMm,
          tumorRotationDeg: state.tumorRotationDeg,
          doseField: lastPlan.doseField,
          grid3D: lastGrid3D,
          doseScaleGyPerUnitRate: lastPlan.doseScaleGyPerUnitRate,
          rxDoseGy: lastPlan.rxDoseGy,
          rxDepthMm: lastPlan.rxDepthMm,
          isodoseUnit: state.sliceIsoUnit,
          showIsodose: state.showSliceIsodose,
          showComsPoints: state.showComsPoints,
          showEyelid: state.plaqueMode === 'custom' && state.showEyelid,
          layers: viewport3D.layerVisibility,
          forPdf: true
        });
      });

      const imgDvh = renderOffscreen(360, 290, (c) => {
        const tmp = new DvhChartCanvas(c);
        tmp.render({
          results: lastSubstructures.results,
          dvhMaxGy: lastSubstructures.dvhMaxGy,
          nBins: lastSubstructures.nBins,
          rxDoseGy: lastPlan.rxDoseGy
        });
      });

      const imgPdd = renderOffscreen(360, 290, (c) => {
        const tmp = new PddChartCanvas(c);
        tmp.render({
          pddCurve: lastPlan.pddCurve,
          rxDepthMm: lastPlan.rxDepthMm,
          rxDoseGy: lastPlan.rxDoseGy,
          medium: state.medium,
          isCustom: state.plaqueMode === 'custom'
        });
      });

      const snapshots = {
        img3d: viewport3D.captureSnapshot(880, 740),
        imgPlaque,
        imgFundus,
        imgSlice,
        imgTransverse,
        imgDvh,
        imgPdd
      };

      await generateComsPdfReport({
        state,
        plan: lastPlan,
        substructures: lastSubstructures,
        tumorClockLabel: getClockAnatomicalLabel(state.tumorClockHour, state.eye),
        plaqueClockLabel: getClockAnatomicalLabel(state.plaqueClockHour, state.eye),
        snapshots
      });
    } catch (err) {
      alert(`PDF generation failed: ${err.message}`);
    } finally {
      btn.textContent = prevText;
      btn.disabled = false;
    }
  });

  initOrderFormDropZone();
  initStickyPins();
  initResizers();
  initTooltipsAndSliders();
  window.addEventListener('resize', schedule2DRedraw);

  // Initial computation & camera placement
  recomputeAll(false);
  viewport3D.setCameraPreset('plaque');
}

window.addEventListener('DOMContentLoaded', init);
