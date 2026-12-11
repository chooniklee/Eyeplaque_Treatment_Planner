/**
 * 3-Page Letter Clinical Pre-Treatment Planning PDF Report Generator
 * COMS Eye Plaque 3D Web TPS — IsoAid Advantage IAI-125A
 *
 * Loads jsPDF UMD from jsDelivr CDN (window.jspdf.jsPDF) and opens PDF in a new browser tab.
 *   Page 1: Patient & Site, Prescription & Timing, Plaque & Seed Inventory Summary, QA Sign-Off
 *   Page 2: 3D Eye & COMS Plaque Render, Plaque Face Loading Map, Retinal/Fundus Map, 2D Meridional Slice
 *   Page 3: 3D Ocular Substructure Dosimetry, COMS Central-Axis Reference Points, Cumulative DVH & PDD
 */

import { COMS_REF_POINTS, ISOTOPE_CONSTANTS } from './physics.js';
import { getCustomPlaqueDef } from './customPlaques.js';

const JSPDF_UMD_CDN = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';

let jspdfPromise = null;
function getJsPDF() {
  if (window.jspdf?.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
  if (!jspdfPromise) {
    jspdfPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = JSPDF_UMD_CDN;
      script.async = true;
      script.onload = () => {
        if (window.jspdf?.jsPDF) resolve(window.jspdf.jsPDF);
        else reject(new Error('jsPDF loaded but window.jspdf.jsPDF was not found.'));
      };
      script.onerror = () => reject(new Error('Failed to load jsPDF bundle from CDN.'));
      document.head.appendChild(script);
    });
  }
  return jspdfPromise;
}

function fitImageDims(imgW, imgH, maxW, maxH) {
  if (!imgW || !imgH) return { w: maxW, h: maxH };
  const ratio = Math.min(maxW / imgW, maxH / imgH);
  return { w: imgW * ratio, h: imgH * ratio };
}

function formatClockHour(h) {
  const hrs = Math.floor(h) || 12;
  const mins = Math.round((h - Math.floor(h)) * 60);
  return `${hrs}:${String(mins).padStart(2, '0')}`;
}

function formatDateTimeWithDay(isoStr) {
  if (!isoStr) return '--';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr.replace('T', ' ');
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pad = (n) => String(n).padStart(2, '0');
  const datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timePart = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${datePart} (${days[d.getDay()]}) ${timePart}`;
}

export async function generateComsPdfReport({
  state,
  plan,
  substructures,
  tumorClockLabel,
  plaqueClockLabel,
  snapshots // { img3d, imgPlaque, imgFundus, imgSlice, imgDvh, imgPdd }
}) {
  const jsPDF = await getJsPDF();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentW = pageW - margin * 2;

  const pName = (state.patientName || '').trim() || 'Unspecified';
  const pMrn = (state.patientMrn || '').trim() || 'Unspecified';
  const pPlaqueId = /^EP\d{4}-\d{2,3}$/i.test((state.plaqueId || '').trim())
    ? state.plaqueId.trim().toUpperCase()
    : '______________';
  const isCustom = state.plaqueMode === 'custom';
  const customDef = isCustom ? getCustomPlaqueDef(state.customPlaqueId) : null;
  const eyeLabel = state.eye === 'OD' ? 'OD (Right Eye)' : 'OS (Left Eye)';
  const plaqueLabel = isCustom
    ? customDef.shortName
    : `${state.plaqueSize} mm COMS ${state.isNotched && state.plaqueSize >= 12 ? 'Notched' : 'Round'}`;
  const modelLabel = `${state.model === 'line' ? 'TG-43U1 2D Line' : 'TG-43U1 1D Point'} · ${isCustom ? 'STL Coords' : `${state.dataset.toUpperCase()} Coords`}`;
  const genTime = new Date().toLocaleString('en-US', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  });

  const C = {
    navy: [15, 23, 42],
    accent: [2, 132, 199],
    accentDark: [3, 105, 161],
    muted: [71, 85, 105],
    border: [203, 213, 225],
    bgSoft: [248, 250, 252],
    bgTint: [240, 249, 255],
    ok: [22, 163, 74],
    warn: [217, 119, 6],
    danger: [220, 38, 38]
  };

  const drawHeaderFooter = (pageNum) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.0);
    doc.setTextColor(...C.muted);
    doc.text(`Eyeplaque Treatment Plan Report  |  Patient: ${pName} (MRN: ${pMrn})  |  ${state.eye === 'OD' ? 'OD (Right)' : 'OS (Left)'}`, margin, 11.5);
    doc.text(`Generated: ${genTime}`, pageW - margin, 11.5, { align: 'right' });
    doc.setDrawColor(...C.border);
    doc.setLineWidth(0.28);
    doc.line(margin, 14.0, pageW - margin, 14.0);

    doc.line(margin, pageH - 12.5, pageW - margin, pageH - 12.5);
    doc.setFontSize(7.5);
    doc.text('FOR EDUCATIONAL / PRE-PLANNING VERIFICATION  —  VERIFY AGAINST CLINICAL TPS', margin, pageH - 8.2);
    doc.text(`Page ${pageNum} of 4`, pageW - margin, pageH - 8.2, { align: 'right' });
  };

  const drawSectionTitle = (title, y) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...C.accentDark);
    doc.text(title.toUpperCase(), margin, y);
    doc.setDrawColor(...C.accent);
    doc.setLineWidth(0.45);
    doc.line(margin, y + 1.5, margin + contentW, y + 1.5);
    return y + 5.8;
  };

  const drawLabelWithSubscript = (text, x, y, baseSize = 8.3) => {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...C.muted);
    const parts = String(text).split(/(S_K|T_eff)/g);
    let curX = x;
    for (const part of parts) {
      if (!part) continue;
      if (part === 'S_K' || part === 'T_eff') {
        const [main, sub] = part.split('_');
        doc.setFontSize(baseSize);
        doc.text(main, curX, y);
        curX += doc.getTextWidth(main);
        doc.setFontSize(baseSize * 0.72);
        doc.text(sub, curX, y + 0.85);
        curX += doc.getTextWidth(sub);
      } else {
        doc.setFontSize(baseSize);
        doc.text(part, curX, y);
        curX += doc.getTextWidth(part);
      }
    }
  };

  const drawKVBox = (x, y, w, h, label, value) => {
    doc.setFillColor(...C.bgSoft);
    doc.setDrawColor(...C.border);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, y, w, h, 1.6, 1.6, 'FD');
    drawLabelWithSubscript(label, x + 2.6, y + 3.9, 8.3);
    doc.setFont('helvetica', 'bold');
    const valStr = String(value);
    const maxTextW = w - 5.2;
    let fs = 10.0;
    doc.setFontSize(fs);
    while (fs > 7.2 && doc.getTextWidth(valStr) > maxTextW) {
      fs -= 0.4;
      doc.setFontSize(fs);
    }
    doc.setTextColor(...C.navy);
    doc.text(valStr, x + 2.6, y + h - 2.1);
  };

  // =========================================================================
  // PAGE 1: Patient Overview, Prescription & Source Inventory, Placement, Sign-Off
  // =========================================================================
  drawHeaderFooter(1);
  let y = 21.5;

  doc.setFillColor(...C.bgTint);
  doc.setDrawColor(...C.accent);
  doc.setLineWidth(0.5);
  doc.roundedRect(margin, y, contentW, 11.5, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...C.navy);
  doc.text(
    isCustom ? 'CUSTOM EYE PLAQUE PRE-TREATMENT PLAN REPORT' : 'COMS EYE PLAQUE PRE-TREATMENT PLAN REPORT',
    margin + 4,
    y + 7.5
  );
  y += 18.0;

  const w2 = (contentW - 3) / 2;
  const w3 = (contentW - 6) / 3;
  const w4 = (contentW - 9) / 4;
  const boxH = 11.0;

  // 1. Patient & Tumor Characteristics (Who & What we are treating)
  y = drawSectionTitle(
    isCustom ? '1. Patient & Treatment Site' : '1. Patient & Tumor Characteristics',
    y
  );
  drawKVBox(margin, y, w4 * 1.35, boxH, 'Patient Name', pName);
  drawKVBox(margin + w4 * 1.35 + 3, y, w4 * 0.85, boxH, 'MRN', pMrn);
  drawKVBox(margin + w4 * 2.20 + 6, y, w4 * 0.85, boxH, 'Plaque ID', pPlaqueId);
  drawKVBox(margin + w4 * 3.05 + 9, y, w4 * 0.95, boxH, 'Treatment Site', eyeLabel);
  y += 13.2;

  const shapeLabelMap = { dome: 'Dome', peak: 'Peak', plateau: 'Plateau', mushroom: 'Mushroom' };
  const shapeLabel = (typeof state.tumorShape === 'string' && state.tumorShape.startsWith('dome_peak:'))
    ? `Dome-Peak ${Math.round((parseFloat(state.tumorShape.slice(10)) || 0) * 100)}%`
    : (shapeLabelMap[state.tumorShape] || 'Dome');
  const tumorBaseText = state.noTumorMode
    ? 'N/A'
    : `${state.tumorWidthMm.toFixed(1)} x ${state.tumorLengthMm.toFixed(1)} mm`;
  const tumorHeightText = state.noTumorMode
    ? 'N/A'
    : `${state.tumorApexMm.toFixed(1)} mm (${shapeLabel})`;
  drawKVBox(margin, y, w3, boxH, 'Tumor Base (Circ x Rad)', tumorBaseText);
  drawKVBox(margin + w3 + 3, y, w3, boxH, 'Tumor Height (from Inner Sclera)', tumorHeightText);
  if (isCustom) {
    drawKVBox(margin + (w3 + 3) * 2, y, w3, boxH, 'Target Anatomy', 'Anterior Conjunctiva');
  }
  y += 20.0;

  // 2. Prescription & Implant Schedule (Written Directive: Dose, Depth & Timing)
  y = drawSectionTitle('2. Prescription & Implant Schedule', y);
  const customRxLabel = state.customRxTarget === 'ring_avg'
    ? 'Active Avg'
    : (state.customRxTarget || '3:00');
  const rxDepthBasis = isCustom
    ? `Ring Rx · ${customRxLabel}`
    : state.noTumorMode
      ? (state.comsMin5mm ? 'COMS 5 mm' : 'Custom')
      : (state.comsMin5mm && state.tumorApexMm < 5.0)
        ? 'COMS 5 mm'
        : (state.rxToApex || Math.abs(plan.rxDepthMm - state.tumorApexMm) < 0.05)
          ? 'Apex of Tumor'
          : 'Custom';
  drawKVBox(margin, y, w3, boxH, 'Prescription Dose', `${plan.rxDoseGy.toFixed(1)} Gy`);
  drawKVBox(margin + w3 + 3, y, w3, boxH, `Rx Depth (${rxDepthBasis})`, `${plan.rxDepthMm.toFixed(1)} mm`);
  y += 13.2;

  drawKVBox(margin, y, w3, boxH, 'Planned Implant Date/Time', formatDateTimeWithDay(state.implantDate));
  drawKVBox(margin + w3 + 3, y, w3, boxH, 'Planned Removal Date/Time', formatDateTimeWithDay(state.removalDate));
  drawKVBox(margin + (w3 + 3) * 2, y, w3, boxH, 'Planned Implant Duration', `${plan.durationHours.toFixed(1)} hr (${(plan.durationHours / 24).toFixed(2)} d)`);
  y += 20.0;

  // 3. Plaque, Source Inventory & Calculation Model (Physics Plan & Seed Ordering)
  y = drawSectionTitle('3. Plaque, Source Inventory & Calculation Model', y);
  const unusedCount = plan.totalCapacity - plan.activeCount;
  const activeSeedsText = unusedCount > 0
    ? `${plan.activeCount} / ${plan.totalCapacity} (${unusedCount} not used)`
    : `${plan.activeCount} of ${plan.totalCapacity} slots (Full)`;
  // Row 1: Plaque, Source & Physics Model (3 balanced columns)
  drawKVBox(margin, y, w3, boxH, 'Plaque', plaqueLabel);
  drawKVBox(margin + w3 + 3, y, w3, boxH, 'Source Model', `${ISOTOPE_CONSTANTS.shortName} (T½ = ${ISOTOPE_CONSTANTS.HalfLifeDays.toFixed(2)} d)`);
  drawKVBox(margin + (w3 + 3) * 2, y, w3, boxH, 'Calculation Model', modelLabel);
  y += 13.2;

  // Row 2: Source Inventory & Air-Kerma Strength (N seeds × S_K/seed = Total S_K)
  drawKVBox(margin, y, w3, boxH, 'Active Seeds Loaded', activeSeedsText);
  drawKVBox(margin + w3 + 3, y, w3, boxH, 'Seed S_K (@ Implant)', `${plan.seedActivityU.toFixed(3)} U/seed`);
  drawKVBox(margin + (w3 + 3) * 2, y, w3, boxH, 'Total Air-Kerma Strength (@ Implant)', `${plan.totalActivityU.toFixed(2)} U`);
  y += 20.0;

  // 4. Reference Point Doses Table
  y = drawSectionTitle(
    isCustom ? '4. Reference Point Doses' : '4. COMS Central-Axis Reference Point Doses',
    y
  );
  const colX = [margin, margin + 62, margin + 102, margin + 142];
  doc.setFillColor(...C.bgSoft);
  doc.rect(margin, y, contentW, 7.2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(...C.muted);
  doc.text('Reference Point (0 mm = Inner Sclera)', colX[0] + 2, y + 5.0);
  doc.text('TG-43U1 Dose (Gy)', colX[1] + 2, y + 5.0);
  doc.text('Dose Rate (cGy/hr)', colX[2] + 2, y + 5.0);
  doc.text(isCustom ? 'TG-129 Hetero*' : 'TG-129 Hetero (Gy)*', colX[3] + 2, y + 5.0);
  y += 7.2;

  const refRows = [
    ...COMS_REF_POINTS,
    { id: 'rx', name: isCustom ? `Rx Point (${plan.rxDepthMm.toFixed(1)} mm · ${customRxLabel})` : `Rx Point (${plan.rxDepthMm.toFixed(1)} mm)` }
  ];
  const rowH = 7.0;
  doc.setFontSize(9.6);
  for (const r of refRows) {
    const isRx = r.id === 'rx';
    if (isRx) {
      doc.setFillColor(...C.bgTint);
      doc.rect(margin, y, contentW, rowH, 'F');
      doc.setFont('helvetica', 'bold');
    } else {
      doc.setFont('helvetica', 'normal');
    }
    const tg43Dose = plan.comsPointsTg43[r.id];
    const rateCGyHr = plan.tEffHours > 0 ? (tg43Dose / plan.tEffHours) * 100.0 : 0;
    doc.setTextColor(...C.navy);
    doc.text(r.name, colX[0] + 2, y + 4.9);
    doc.text(tg43Dose.toFixed(2), colX[1] + 2, y + 4.9);
    doc.text(rateCGyHr.toFixed(1), colX[2] + 2, y + 4.9);
    doc.text(isCustom ? 'N/A' : plan.comsPointsHet[r.id].toFixed(2), colX[3] + 2, y + 4.9);
    doc.setDrawColor(...C.border);
    doc.setLineWidth(0.18);
    doc.line(margin, y + rowH, margin + contentW, y + rowH);
    y += rowH;
  }

  // TG-129 Heterogeneity note directly below Section 4 table
  y += 5.0;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(51, 65, 85);
  const notchHcfNote = (!isCustom && state.isNotched && state.plaqueSize >= 12) ? '; Round-plaque approx. for Notched' : '';
  const sec4Note = isCustom
    ? '*BioMed Clear Resin has no gold backing — water-equivalent TG-43U1 applies (TG-129 gold/Silastic HCF N/A).'
    : (state.medium === 'tg129_het'
      ? `*EGSnrc Heterogeneity-Corrected Dose (IAI-125A, ${state.plaqueSize} mm COMS; Lee/Kim 2024: Modulay + Silastic + Interseed${notchHcfNote})`
      : `*IAI-125A EGSnrc Hetero dose (Lee/Kim 2024, ${state.plaqueSize} mm${notchHcfNote}) @ Rx (${plan.rxDepthMm.toFixed(1)} mm): ${plan.comsPointsHet.rx.toFixed(1)} Gy (${plan.hetVsTg43Pct.toFixed(1)}% vs TG-43U1)`);
  doc.text(sec4Note, margin + 1, y);

  // 5. Clinical QA Sign-Off Boxes
  y += 9.5;
  y = drawSectionTitle('5. Pre-Treatment Physics & Clinical Sign-Off', y);
  const sigW = (contentW - 6) / 3;
  const roles = ['Dosimetrist', 'Physicist', 'Attending Physician'];
  roles.forEach((role, i) => {
    const sx = margin + i * (sigW + 3);
    doc.setDrawColor(...C.border);
    doc.setLineWidth(0.3);
    doc.roundedRect(sx, y, sigW, 20, 1.5, 1.5, 'S');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.muted);
    doc.text(role, sx + 2.5, y + 4.5);
    doc.setDrawColor(...C.border);
    doc.line(sx + 2.5, y + 14.5, sx + sigW - 2.5, y + 14.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text('Signature / Date', sx + 2.5, y + 18.2);
  });

  // Helper to draw a framed figure box with centered image and strictly margin-wrapped caption
  const drawFigureBox = (x, y, boxW, boxH, imgObj, caption) => {
    doc.setDrawColor(...C.border);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, boxW, boxH, 1.5, 1.5, 'S');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.muted);
    const wrapped = doc.splitTextToSize(caption, boxW - 5);
    const captionH = wrapped.length * 3.3 + 2.5;
    const imgAreaH = boxH - captionH - 3;
    const imgAreaW = boxW - 4;

    if (imgObj && imgObj.dataUrl) {
      const fitted = fitImageDims(imgObj.w, imgObj.h, imgAreaW, imgAreaH);
      const ix = x + (boxW - fitted.w) / 2;
      const iy = y + 2 + (imgAreaH - fitted.h) / 2;
      doc.addImage(imgObj.dataUrl, 'PNG', ix, iy, fitted.w, fitted.h);
    }

    const capY = y + boxH - captionH + 3.2;
    doc.text(wrapped, x + boxW / 2, capY, { align: 'center' });
  };

  // =========================================================================
  // PAGE 2: Retinal/Fundus Map (Hero), Plaque Seed Loading & 3D Eye Geometry
  // =========================================================================
  doc.addPage();
  drawHeaderFooter(2);
  y = 23.0;
  const halfW = (contentW - 4) / 2;

  y = drawSectionTitle('6. Retinal / Fundus Polar Diagram', y);
  const fundusHeroH = 134;
  const fundusCaption = state.tumorPosConfirmed
    ? `Fundus Polar Diagram (${state.eye}, ${state.fundusView === 'anterior' ? 'Cornea-Centered View' : 'Macula-Centered Retinal Diagram'})`
    : `WARNING: Fundus Map location NOT confirmed (${state.eye}) — verify tumor/plaque position before clinical use`;
  drawFigureBox(
    margin, y, contentW, fundusHeroH,
    snapshots.imgFundus,
    fundusCaption
  );
  y += fundusHeroH + 7.5;

  y = drawSectionTitle('7. Plaque Seed Distribution & 3D Eye Geometry', y);
  const row2H = 86;
  drawFigureBox(
    margin, y, halfW, row2H,
    snapshots.imgPlaque,
    `Plaque Face: ${plaqueLabel} (${plan.activeCount} / ${plan.totalCapacity} active)`
  );
  drawFigureBox(
    margin + halfW + 4, y, halfW, row2H,
    snapshots.img3d,
    `3D Eye & ${isCustom ? customDef.shortName : 'COMS Plaque'} (Isodose: 100% Red, 50% Orange, 25% Green, 10% Blue)`
  );

  // =========================================================================
  // PAGE 3: Orthogonal 2D Dose Cross-Sections (Meridional & Transverse, Large)
  // =========================================================================
  doc.addPage();
  drawHeaderFooter(3);
  y = 23.0;

  y = drawSectionTitle('8. Orthogonal 2D Dose Cross-Sections (Meridional & Transverse)', y);
  if (!state.noTumorMode) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.4);
    doc.setTextColor(...C.muted);
    const noteTxt = doc.splitTextToSize(
      `Note — Schematic Tumor Representation: The displayed tumor contour (${shapeLabel} model) is an idealized parametric geometry for visual reference and does not necessarily reflect exact patient-specific tumor morphology on B-scan US / OCT.`,
      contentW
    );
    doc.text(noteTxt, margin, y + 1.2);
    y += noteTxt.length * 3.1 + 2.2;
  }
  const sliceBoxH = !state.noTumorMode ? 110 : 114;
  const sliceIsoText = state.showSliceIsodose === false
    ? 'Isodose OFF'
    : (state.sliceIsoUnit === 'gy'
      ? `${plan.rxDoseGy.toFixed(0)}, ${(plan.rxDoseGy * 0.5).toFixed(0)}, ${(plan.rxDoseGy * 0.25).toFixed(0)}, ${(plan.rxDoseGy * 0.1).toFixed(0)} Gy`
      : '100%, 50%, 25%, 10% Rx');
  const sliceLegend = (state.plaqueMode === 'custom' && state.showEyelid)
    ? `${sliceIsoText} · Closed Eyelid & Conjunctiva`
    : sliceIsoText;
  drawFigureBox(
    margin, y, contentW, sliceBoxH,
    snapshots.imgSlice,
    `2D Meridional Plane — Longitudinal (${sliceLegend})`
  );
  y += sliceBoxH + 6.0;

  drawFigureBox(
    margin, y, contentW, sliceBoxH,
    snapshots.imgTransverse,
    `2D Transverse Plane — Orthogonal 90° (${sliceLegend})`
  );

  // =========================================================================
  // PAGE 4: 3D Ocular Substructure Dosimetry + DVH & PDD Plots
  // =========================================================================
  doc.addPage();
  drawHeaderFooter(4);
  y = 23.0;

  y = drawSectionTitle('9. 3D Ocular Substructure Dosimetry', y);
  if (!state.tumorPosConfirmed) {
    doc.setFillColor(254, 252, 232);
    doc.setDrawColor(217, 119, 6);
    doc.setLineWidth(0.35);
    doc.roundedRect(margin, y, contentW, 8.0, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.0);
    doc.setTextColor(146, 64, 14);
    doc.text('WARNING: Tumor/Plaque position was NOT confirmed on the Fundus Map — OAR doses (Optic Disc, Macula, Lens) are unverified.', margin + 2.8, y + 5.2);
    y += 10.0;
  }
  const stCols = [margin, margin + 54, margin + 80, margin + 106, margin + 130, margin + 156];
  doc.setFillColor(...C.bgSoft);
  doc.rect(margin, y, contentW, 7.2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.0);
  doc.setTextColor(...C.muted);
  doc.text('Structure', stCols[0] + 2, y + 5.0);
  doc.text('Dmax (Gy)', stCols[1], y + 5.0);
  doc.text('Dmean (Gy)', stCols[2], y + 5.0);
  doc.text('D95 (Gy)', stCols[3], y + 5.0);
  doc.text('V100 (%)', stCols[4], y + 5.0);
  doc.text('LDR Ref', stCols[5], y + 5.0);
  y += 7.2;

  const stRowH = 7.0;
  doc.setFontSize(9.3);
  for (const r of substructures.results) {
    if (r.isTarget) {
      doc.setFillColor(...C.bgTint);
      doc.rect(margin, y, contentW, stRowH, 'F');
    }
    doc.setFont('helvetica', r.isTarget ? 'bold' : 'normal');
    doc.setTextColor(...C.navy);
    doc.text(r.name, stCols[0] + 2, y + 4.9);
    doc.text(r.dMax.toFixed(1), stCols[1], y + 4.9);
    doc.text(r.dMean.toFixed(1), stCols[2], y + 4.9);
    doc.text(r.isTarget ? r.d95.toFixed(1) : '-', stCols[3], y + 4.9);
    doc.text(`${r.v100Pct.toFixed(1)}%`, stCols[4], y + 4.9);
    if (r.limitGy) {
      doc.setTextColor(...(r.status === 'warn' ? C.danger : r.status === 'caution' ? C.warn : C.ok));
      doc.text(`< ${r.limitGy} Gy`, stCols[5], y + 4.9);
    } else {
      doc.setTextColor(...C.muted);
      doc.text(r.isTarget ? 'Target' : '-', stCols[5], y + 4.9);
    }
    doc.setDrawColor(...C.border);
    doc.setLineWidth(0.18);
    doc.line(margin, y + stRowH, margin + contentW, y + stRowH);
    y += stRowH;
  }

  // Clinical reference footnote for LDR Ref column
  y += 4.2;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(...C.muted);
  const refNote = doc.splitTextToSize(
    'LDR Ref Basis: Clinical toxicity reference thresholds for continuous LDR I-125 episcleral plaque brachytherapy (~100–168 hr): Optic Disc & Macula < 50 Gy, Lens < 15 Gy, Cornea < 50 Gy, Sclera < 400 Gy (ABS Consensus Guidelines, Brachytherapy 2014; COMS Reports; Finger et al., IJROBP).',
    contentW - 2
  );
  doc.text(refNote, margin + 1, y);
  y += refNote.length * 3.3 + 5.5;

  y = drawSectionTitle(
    isCustom
      ? '10. Cumulative DVH & Depth-Dose Through Rx Point & Eye Center'
      : '10. Cumulative DVH & Central-Axis Depth-Dose (PDD)',
    y
  );
  const chartH = 102;
  drawFigureBox(
    margin, y, halfW, chartH,
    snapshots.imgDvh,
    state.noTumorMode
      ? 'Cumulative Dose-Volume Histogram (OARs)'
      : 'Cumulative Dose-Volume Histogram (Tumor & OARs)'
  );
  drawFigureBox(
    margin + halfW + 4, y, halfW, chartH,
    snapshots.imgPdd,
    isCustom
      ? 'Depth-Dose Through Rx Point & Eye Center (TG-43U1 · BioMed Clear Resin)'
      : 'Central-Axis Depth-Dose: TG-43U1 vs EGSnrc Hetero (IAI-125A, Lee/Kim 2024)'
  );

  const blob = doc.output('blob');
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank');
}
