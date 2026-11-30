/**
 * Client-side University of Michigan Eye Plaque Order Form PDF Parser
 * 100% local browser memory execution (zero network / zero PHI upload).
 *
 * Supports BOTH:
 *   1. Fillable AcroForm PDFs (reads PDF.js Widget Annotations + pdf.getFieldObjects()
 *      + widget appearanceState (/AS) + spatial label matching for Text & Radio fields)
 *   2. Flattened / Print-to-PDF documents (line-ordered text regex fallback)
 *
 * Returns parsed clinical fields + `missingFields` array for clinical verification alerts.
 */

import { PLAQUE_SIZES } from './physics.js';

const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs';
const PDFJS_WORKER_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';

let pdfjsLibPromise = null;

async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import(PDFJS_CDN).then((lib) => {
      if (lib?.GlobalWorkerOptions) {
        lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
      }
      return lib;
    });
  }
  return pdfjsLibPromise;
}

const pad2 = (n) => String(n).padStart(2, '0');
const cleanPdfVal = (v) => {
  if (v == null) return '';
  if (Array.isArray(v)) v = v.find((x) => x != null && String(x).trim() !== '') ?? '';
  return String(v).replace(/^\/+/, '').trim();
};

function parseDateToIso(str) {
  if (!str) return null;
  const s = String(str).trim();
  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${pad2(iso[2])}-${pad2(iso[3])}`;
  const mdy = s.match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})/);
  if (mdy) {
    let yr = Number(mdy[3]);
    if (yr < 100) yr += 2000;
    const mo = Number(mdy[1]);
    const dy = Number(mdy[2]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      return `${yr}-${pad2(mo)}-${pad2(dy)}`;
    }
  }
  const monMap = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const named = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{2,4})\b/i);
  if (named) {
    const mo = monMap[named[1].slice(0, 3).toLowerCase()];
    const dy = Number(named[2]);
    let yr = Number(named[3]);
    if (yr < 100) yr += 2000;
    if (mo && dy >= 1 && dy <= 31) return `${yr}-${pad2(mo)}-${pad2(dy)}`;
  }
  return null;
}

function parseTimeTo24h(str) {
  if (!str) return null;
  const s = String(str).trim();
  // Match H:MM [AM/PM / a.m./p.m.]
  let m = s.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?/i);
  if (m) {
    let h = Number(m[1]);
    const min = Number(m[2]);
    if (m[3]) {
      const isPm = /^p/i.test(m[3]);
      if (isPm && h < 12) h += 12;
      if (!isPm && h === 12) h = 0;
    }
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${pad2(h)}:${pad2(min)}`;
    }
  }
  // Match H AM/PM (without minutes, e.g., "2 PM", "2 p.m.")
  m = s.match(/\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (m) {
    let h = Number(m[1]);
    const isPm = /^p/i.test(m[2]);
    if (isPm && h < 12) h += 12;
    if (!isPm && h === 12) h = 0;
    if (h >= 0 && h <= 23) return `${pad2(h)}:00`;
  }
  // Match 4-digit military time (e.g., "1400", "0830")
  m = s.match(/^([01]\d|2[0-3])([0-5]\d)$/);
  if (m) return `${m[1]}:${m[2]}`;
  return null;
}

function extractTextItems(textContent) {
  const items = [];
  for (const it of textContent.items || []) {
    if (!it.str || !it.str.trim()) continue;
    items.push({
      str: it.str.trim(),
      x: it.transform[4],
      y: it.transform[5],
      w: it.width || 0
    });
  }
  return items;
}

/**
 * Collect the full label immediately to the right of a radio/checkbox widget rect,
 * stopping before the next button on the same row so adjacent options never bleed together.
 */
function findLabelRightOf(rect, textItems, allBtnRects = [], maxDx = 120, maxDy = 12) {
  const rx2 = rect[2];
  const rcy = (rect[1] + rect[3]) * 0.5;

  // Find x1 of the next button to the right on the same row
  let nextBtnX = rx2 + maxDx;
  for (const br of allBtnRects) {
    const bcy = (br[1] + br[3]) * 0.5;
    if (Math.abs(bcy - rcy) <= maxDy && br[0] > rx2 + 2) {
      if (br[0] < nextBtnX) nextBtnX = br[0];
    }
  }

  const rowItems = textItems
    .filter((it) => Math.abs(it.y + 3 - rcy) <= maxDy && it.x >= rx2 - 4 && it.x < nextBtnX - 1)
    .sort((a, b) => a.x - b.x);

  return rowItems.map((it) => it.str).join(' ').trim();
}

/**
 * Collect text label immediately to the left of a text widget rect.
 */
function findLabelLeftOf(rect, textItems, maxDx = 135, maxDy = 12) {
  const rx1 = rect[0];
  const rcy = (rect[1] + rect[3]) * 0.5;
  const rowItems = textItems
    .filter((it) => Math.abs(it.y + 3 - rcy) <= maxDy && it.x < rx1 + 4 && (rx1 - (it.x + it.w)) <= maxDx)
    .sort((a, b) => a.x - b.x);
  return rowItems.map((it) => it.str).join(' ').trim();
}

/**
 * Parse a UM Eye Plaque Order Form PDF File (File or ArrayBuffer).
 */
export async function parseOrderFormPdf(fileOrBuffer) {
  const buf = fileOrBuffer instanceof ArrayBuffer
    ? fileOrBuffer
    : await fileOrBuffer.arrayBuffer();

  const pdfjsLib = await getPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const page = await pdf.getPage(1);

  const [textContent, annotations, fieldObjects] = await Promise.all([
    page.getTextContent(),
    page.getAnnotations(),
    pdf.getFieldObjects ? pdf.getFieldObjects().catch(() => null) : Promise.resolve(null)
  ]);

  const textItems = extractTextItems(textContent);

  // Build map of resolved field values from pdf.getFieldObjects() (handles inherited radio group /V!)
  const resolvedFieldValMap = new Map();
  if (fieldObjects && typeof fieldObjects === 'object') {
    for (const [fName, entries] of Object.entries(fieldObjects)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const val = cleanPdfVal(entry?.value);
        if (val && val !== 'Off') {
          resolvedFieldValMap.set(fName, val);
          break;
        }
      }
    }
  }

  // Build line-ordered plain text (for fallback)
  const rows = [];
  for (const it of textItems) {
    let row = rows.find((r) => Math.abs(r.y - it.y) <= 4);
    if (!row) {
      row = { y: it.y, items: [] };
      rows.push(row);
    }
    row.items.push(it);
  }
  rows.sort((a, b) => b.y - a.y);
  const rawText = rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ')).join('\n');

  const result = {
    patientName: null,
    patientMrn: null,
    eye: null,
    tumorWidthMm: null,
    tumorLengthMm: null,
    tumorApexMm: null,
    plaqueSize: null,
    isNotched: null,
    implantDate: null,
    removalDate: null,
    durationHours: null,
    rxDoseGy: null,
    notes: [],
    orderedBy: null,
    reviewedBy: null,
    missingFields: [],
    sourceType: 'acroform'
  };

  // Collect all button rects first so label-right-of stops cleanly before the next radio option
  const allBtnRects = (annotations || [])
    .filter((a) => a.subtype === 'Widget' && a.fieldType === 'Btn' && a.rect)
    .map((a) => a.rect);

  const textWidgets = [];
  const selectedButtons = [];

  for (const a of annotations || []) {
    if (a.subtype !== 'Widget' || !a.rect) continue;
    const cy = (a.rect[1] + a.rect[3]) * 0.5;
    const cx = (a.rect[0] + a.rect[2]) * 0.5;
    const fName = (a.fieldName || '').trim();

    if (a.fieldType === 'Tx' || a.fieldType === 'Ch') {
      const val = cleanPdfVal(a.fieldValue) || resolvedFieldValMap.get(fName) || '';
      if (val) {
        textWidgets.push({
          fieldName: fName,
          fieldType: a.fieldType,
          value: val,
          rect: a.rect,
          cx,
          cy,
          leftLabel: findLabelLeftOf(a.rect, textItems)
        });
      }
    } else if (a.fieldType === 'Btn') {
      const fVal = cleanPdfVal(a.fieldValue) || resolvedFieldValMap.get(fName) || '';
      const bVal = cleanPdfVal(a.buttonValue);
      const asVal = cleanPdfVal(a.appearanceState);

      // Detect selected radio/checkbox reliably across all PDF.js / AcroForm variants:
      //   1. Widget appearanceState (/AS) is non-empty and not 'Off'
      //   2. Resolved fieldValue matches this widget's buttonValue (and neither is 'Off')
      //   3. For standalone checkboxes without buttonValue, fieldValue is truthy and not 'Off'
      const isSelected = Boolean(
        (asVal && asVal.toLowerCase() !== 'off') ||
        (fVal && fVal.toLowerCase() !== 'off' && bVal && fVal === bVal) ||
        (!a.radioButton && !bVal && fVal && fVal.toLowerCase() !== 'off')
      );

      if (isSelected) {
        selectedButtons.push({
          fieldName: fName,
          value: fVal || asVal,
          buttonValue: bVal || asVal,
          rect: a.rect,
          cx,
          cy,
          rightLabel: findLabelRightOf(a.rect, textItems, allBtnRects) || bVal || asVal || fVal
        });
      }
    }
  }

  // Track Y-coordinates of key rows for spatial disambiguation
  const findRowY = (pattern) => {
    const hit = textItems.find((it) => pattern.test(it.str));
    return hit ? hit.y + 3 : null;
  };
  const yInsertion = findRowY(/Plaque\s*Insertion/i) ?? findRowY(/Insertion/i);
  const yRemoval = findRowY(/Plaque\s*Removal/i) ?? findRowY(/Removal/i);
  const yEye = findRowY(/^Eye\s*:?$/i);
  const yBase = findRowY(/Tumor\s*Base/i);
  const yHeight = findRowY(/Tumor\s*Height/i);

  let insertionDateIso = null;
  let insertionTime24 = null;
  let removalDateIso = null;
  let removalTime24 = null;
  const baseRowNums = [];

  // 1. Parse Text Widgets
  for (const w of textWidgets) {
    const fn = w.fieldName.toLowerCase();
    const ll = w.leftLabel.toLowerCase();
    const val = w.value;

    if (!result.patientName && (/patient.*name|pt.*name|^name$/i.test(fn) || /patient\s*name/i.test(ll))) {
      result.patientName = val;
      continue;
    }
    if (!result.patientMrn && (/reg|mrn|cpi|umid/i.test(fn) || /registration|mrn/i.test(ll))) {
      result.patientMrn = val;
      continue;
    }

    if ((yInsertion !== null && Math.abs(w.cy - yInsertion) <= 18) || /insert|implant/i.test(fn)) {
      const dIso = parseDateToIso(val);
      const t24 = parseTimeTo24h(val);
      if (dIso && !insertionDateIso) insertionDateIso = dIso;
      if (t24 && !insertionTime24) insertionTime24 = t24;
      continue;
    }

    if ((yRemoval !== null && Math.abs(w.cy - yRemoval) <= 18) || /remov|explant/i.test(fn)) {
      const dIso = parseDateToIso(val);
      const t24 = parseTimeTo24h(val);
      if (dIso && !removalDateIso) removalDateIso = dIso;
      if (t24 && !removalTime24) removalTime24 = t24;
      continue;
    }

    // Parse strict positive millimeter scalar (rejects dates like "14/02/2026", times like "14:30", or "COMS 14 mm")
    const parseStrictMm = (s) => {
      const m = String(s || '').trim().match(/^(\d+(?:\.\d+)?)\s*(?:mm)?$/i);
      return m ? Number(m[1]) : NaN;
    };

    if (/plaque.*(size|diam)|^size$/i.test(fn) || /plaque\s*(size|diam)/i.test(ll)) {
      const m = val.match(/\b(10|12|14|16|18|20|22)\b/);
      if (m) result.plaqueSize = Number(m[1]);
      continue;
    }

    if ((yBase !== null && Math.abs(w.cy - yBase) <= 12) || (!/plaque/i.test(fn) && /base|width|length|tumor.*diam/i.test(fn))) {
      const num = parseStrictMm(val);
      if (Number.isFinite(num) && num >= 1 && num <= 25) {
        baseRowNums.push({ x: w.cx, val: num });
      }
      continue;
    }

    if ((yHeight !== null && Math.abs(w.cy - yHeight) <= 12) || (!/plaque/i.test(fn) && /height|apex|thick/i.test(fn))) {
      const num = parseStrictMm(val);
      if (Number.isFinite(num) && num >= 0.4 && num <= 18) {
        result.tumorApexMm = num;
      }
      continue;
    }

    if (/feature|shape|notch/i.test(fn) || /feature/i.test(ll)) {
      if (/notch/i.test(val)) result.isNotched = true;
      else if (/round/i.test(val)) result.isNotched = false;
      continue;
    }

    if (/note|comment|rx|dose|dropdown/i.test(fn) || /notes/i.test(ll) || /\b\d{2,3}(?:\.\d+)?\s*Gy\b/i.test(val)) {
      result.notes.push(val);
      const gyMatch = val.match(/\b(\d{2,3}(?:\.\d+)?)\s*Gy\b/i);
      if (gyMatch && !result.rxDoseGy) {
        const g = Number(gyMatch[1]);
        if (g >= 20 && g <= 150) result.rxDoseGy = g;
      }
      continue;
    }

    if (/placed|surgeon|ophth/i.test(fn) || /order\s*placed/i.test(ll)) {
      result.orderedBy = val;
    } else if (/review|rad\s*onc/i.test(fn) || /reviewed\s*by/i.test(ll)) {
      result.reviewedBy = val;
    }
  }

  if (baseRowNums.length >= 2) {
    baseRowNums.sort((a, b) => a.x - b.x);
    result.tumorWidthMm = baseRowNums[0].val;
    result.tumorLengthMm = baseRowNums[1].val;
  } else if (baseRowNums.length === 1) {
    result.tumorWidthMm = baseRowNums[0].val;
    result.tumorLengthMm = baseRowNums[0].val;
  }

  // 2. Parse Selected Radio Buttons (ALWAYS prioritize visible printed rightLabel over internal buttonValue/fieldName!)
  for (const b of selectedButtons) {
    const visLbl = (b.rightLabel || '').trim();
    const fallbackLbl = `${b.buttonValue || ''} ${b.value || ''}`.trim();
    const lbl = `${visLbl} ${fallbackLbl}`.trim();

    if (yInsertion !== null && Math.abs(b.cy - yInsertion) <= 18) {
      const t24 = parseTimeTo24h(visLbl) || parseTimeTo24h(fallbackLbl);
      if (t24) insertionTime24 = t24;
      continue;
    }

    if (yRemoval !== null && Math.abs(b.cy - yRemoval) <= 18) {
      const t24 = parseTimeTo24h(visLbl) || parseTimeTo24h(fallbackLbl);
      if (t24) removalTime24 = t24;
      continue;
    }

    // Eye laterality radio: check visible printed label next to the checked dot FIRST!
    const isEyeRow = yEye !== null && Math.abs(b.cy - yEye) <= 14;
    if (isEyeRow || /eye/i.test(b.fieldName)) {
      if (/\bOS\b|\bLEFT\b/i.test(visLbl)) { result.eye = 'OS'; continue; }
      if (/\bOD\b|\bRIGHT\b/i.test(visLbl)) { result.eye = 'OD'; continue; }
      if (/\bOS\b|\bLEFT\b/i.test(fallbackLbl)) { result.eye = 'OS'; continue; }
      if (/\bOD\b|\bRIGHT\b/i.test(fallbackLbl)) { result.eye = 'OD'; continue; }
    }
    if (!result.eye) {
      if (/\bLEFT\s*\(OS\)|\bOS\b/i.test(visLbl)) { result.eye = 'OS'; continue; }
      if (/\bRIGHT\s*\(OD\)|\bOD\b/i.test(visLbl)) { result.eye = 'OD'; continue; }
    }

    const sizeMatch = visLbl.match(/COMS\s*(10|12|14|16|18|20|22)\s*mm/i) || lbl.match(/COMS\s*(10|12|14|16|18|20|22)\s*mm/i) || lbl.match(/^(10|12|14|16|18|20|22)$/);
    if (sizeMatch && !result.plaqueSize) {
      result.plaqueSize = Number(sizeMatch[1]);
      continue;
    }

    if (/\bNOTCHED?\b/i.test(visLbl) && result.isNotched === null) { result.isNotched = true; continue; }
    if (/\bROUND\b/i.test(visLbl) && result.isNotched === null) { result.isNotched = false; continue; }
    if (/\bNOTCHED?\b/i.test(fallbackLbl) && result.isNotched === null) { result.isNotched = true; continue; }
    if (/\bROUND\b/i.test(fallbackLbl) && result.isNotched === null) { result.isNotched = false; continue; }
  }

  // 2b. Also check fieldObjects directly for Eye if still null (e.g. export value is 'OS'/'OD'/'Left'/'Right')
  if (!result.eye && resolvedFieldValMap.size > 0) {
    for (const [fName, val] of resolvedFieldValMap.entries()) {
      if (/eye|laterality|site/i.test(fName) || /^(OD|OS|Left|Right|Left\s*\(OS\)|Right\s*\(OD\))$/i.test(val)) {
        if (/\bOS\b|\bLEFT\b/i.test(val)) { result.eye = 'OS'; break; }
        if (/\bOD\b|\bRIGHT\b/i.test(val)) { result.eye = 'OD'; break; }
      }
    }
  }

  // 3. Flattened PDF fallback
  if (textWidgets.length === 0 && selectedButtons.length === 0) {
    result.sourceType = 'text';
    const pm = rawText.match(/Patient\s*Name\s*:\s*([^\n]+?)(?:\s+Registration|$)/i);
    if (pm) result.patientName = pm[1].trim();
    const mm = rawText.match(/Registration\s*#\s*:\s*([A-Za-z0-9\-]+)/i);
    if (mm) result.patientMrn = mm[1].trim();
    const bm = rawText.match(/Tumor\s*Base[^:\n]*:\s*(\d+(?:\.\d+)?)\s*[xX×]\s*(\d+(?:\.\d+)?)/i);
    if (bm) {
      result.tumorWidthMm = Number(bm[1]);
      result.tumorLengthMm = Number(bm[2]);
    }
    const hm = rawText.match(/Tumor\s*Height[^:\n]*:\s*(\d+(?:\.\d+)?)/i);
    if (hm) result.tumorApexMm = Number(hm[1]);
    const sm = rawText.match(/Plaque\s*size\s*:\s*COMS\s*(10|12|14|16|18|20|22)/i);
    if (sm) result.plaqueSize = Number(sm[1]);
    const fm = rawText.match(/Feature\s*:\s*(Notched|Round)/i);
    if (fm) result.isNotched = /notch/i.test(fm[1]);
    const gm = rawText.match(/\b(\d{2,3}(?:\.\d+)?)\s*Gy\b/i);
    if (gm) result.rxDoseGy = Number(gm[1]);
  }

  // Assemble Implant / Removal ISO timestamps & Duration
  result.insertionTime24 = insertionTime24;
  result.removalTime24 = removalTime24;
  if (insertionDateIso) {
    result.implantDate = `${insertionDateIso}T${insertionTime24 || '08:30'}`;
  }
  if (removalDateIso) {
    result.removalDate = `${removalDateIso}T${removalTime24 || '14:00'}`;
  }
  // Schedule Date Validation & Weekend Check
  const scheduleWarnings = [];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (result.implantDate) {
    const start = new Date(result.implantDate);
    if (!Number.isNaN(start.getTime())) {
      const dow = start.getDay();
      if (dow === 0 || dow === 6) {
        scheduleWarnings.push(`Implant Date (${insertionDateIso}, ${DAY_NAMES[dow]}) falls on a weekend — verify OR schedule.`);
      }
    }
  }
  if (result.removalDate) {
    const end = new Date(result.removalDate);
    if (!Number.isNaN(end.getTime())) {
      const dow = end.getDay();
      if (dow === 0 || dow === 6) {
        scheduleWarnings.push(`Removal Date (${removalDateIso}, ${DAY_NAMES[dow]}) falls on a weekend — verify OR schedule.`);
      }
    }
  }
  if (result.implantDate && result.removalDate) {
    const start = new Date(result.implantDate);
    const end = new Date(result.removalDate);
    const diffH = (end - start) / 3600000;
    if (Number.isFinite(diffH) && diffH > 0) {
      result.durationHours = Number(diffH.toFixed(1));
      if (diffH < 24 || diffH > 240) {
        scheduleWarnings.push(`Unusual implant duration (${result.durationHours.toFixed(1)} hr) — verify Implant & Removal dates.`);
      }
    } else if (Number.isFinite(diffH) && diffH <= 0) {
      scheduleWarnings.push(`Removal Date (${removalDateIso}) is earlier than or equal to Implant Date (${insertionDateIso}) — verify year/date typo!`);
    }
  }
  result.scheduleWarnings = scheduleWarnings;

  if (result.plaqueSize && !PLAQUE_SIZES.includes(result.plaqueSize)) {
    result.plaqueSize = null;
  }

  // Clinical Safety Audit: explicitly list any critical field that failed to parse!
  const missing = [];
  if (!result.patientName) missing.push('Patient Name');
  if (!result.patientMrn) missing.push('MRN / Registration #');
  if (!result.eye) missing.push('Treatment Site (OD / OS)');
  if (!result.tumorWidthMm || !result.tumorLengthMm) missing.push('Tumor Base (W x L)');
  if (!result.tumorApexMm) missing.push('Tumor Height (Apex)');
  if (!result.plaqueSize) missing.push('COMS Plaque Size');
  if (result.isNotched === null) missing.push('Plaque Shape (Round / Notched)');
  if (!result.implantDate || !insertionTime24) missing.push('Implant Date / Time');
  if (!result.removalDate || !removalTime24) missing.push('Removal Date / Time');
  result.missingFields = missing;

  return result;
}
