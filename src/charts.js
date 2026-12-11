/**
 * 2D Clinical Visualization Canvases for COMS Eye Plaque 3D Web TPS:
 *   1. PlaqueLoaderCanvas    : Interactive Plaque Simulator-style COMS Plaque Face & Seed Slot Editor
 *   2. FundusMapCanvas       : Interactive Polar Retinal / Fundus Map (Post | Ant + Retinal Isodoses)
 *   3. MeridionalSliceCanvas : Zoomable 2D Meridional Dose Cross-Section (% | Gy + OAR Projections)
 *   4. DvhChartCanvas        : Cumulative Dose-Volume Histogram (Tumor + OARs)
 *   5. PddChartCanvas        : Central-Axis Depth-Dose Curve (TG-43 Water vs TG-129 Hetero)
 */

import { EYE_ANATOMY, clockAndLimbusToNormal, getOpticDiscNormal, buildLocalFrameFromNormal, buildTumorFrameFromNormal, worldToPlaqueLocal, plaqueLocalToWorld, evaluateTumorProfile } from './eyeModel.js';
import { COMS_REF_POINTS, COMS_RX_POINT_COLOR } from './physics.js';
import { getCustomPlaqueDef } from './customPlaques.js';
import { doseColorRGBA } from './viewport3d.js';

const DEG2RAD = Math.PI / 180;

function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const isOffscreen = rect.width < 10 || rect.height < 10;
  const dpr = isOffscreen ? (Number(canvas.dataset?.pdfDpr) || 2) : Math.min(window.devicePixelRatio || 1, 2);
  const w = isOffscreen ? Math.max(120, Math.round((canvas.width || 640) / dpr)) : Math.max(120, Math.floor(rect.width));
  const h = isOffscreen ? Math.max(100, Math.round((canvas.height || 640) / dpr)) : Math.max(100, Math.floor(rect.height));
  if (!isOffscreen && (canvas.width !== w * dpr || canvas.height !== h * dpr)) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/**
 * 1. Interactive COMS Plaque Face & Seed Loading Editor (Plaque Simulator style)
 * Click any numbered seed slot to toggle ON/OFF (partial seed loading).
 */
export class PlaqueLoaderCanvas {
  constructor(canvas, onToggleSeed) {
    this.canvas = canvas;
    this.onToggleSeed = onToggleSeed;
    this._hitTargets = [];
    this._hoverId = null;
    this._lastParams = null;
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;

    const clampPan = (w, h) => {
      if (this.zoom <= 1.001) {
        this.panX = 0;
        this.panY = 0;
        return;
      }
      const maxPan = Math.min(w, h) * 0.45 * (this.zoom - 0.65);
      this.panX = Math.max(-maxPan, Math.min(maxPan, this.panX));
      this.panY = Math.max(-maxPan, Math.min(maxPan, this.panY));
    };

    canvas.addEventListener('pointermove', (e) => {
      const id = this._findHit(e);
      if (id !== this._hoverId) {
        this._hoverId = id;
        canvas.style.cursor = id !== null ? 'pointer' : 'default';
        if (this._lastParams) this.render(this._lastParams);
      }
    });

    canvas.addEventListener('pointerleave', () => {
      if (this._hoverId !== null) {
        this._hoverId = null;
        canvas.style.cursor = 'default';
        if (this._lastParams) this.render(this._lastParams);
      }
    });

    canvas.addEventListener('click', (e) => {
      const id = this._findHit(e);
      if (id !== null && this.onToggleSeed) {
        this.onToggleSeed(id);
      }
    });

    // Cursor-anchored mouse-wheel zoom (enabled for COMS 16 mm – 22 mm plaques & Custom Conformer)
    canvas.addEventListener('wheel', (e) => {
      const isCust = Boolean(this._lastParams?.doseField?.isCustom);
      if (!this._lastParams || this._lastParams.forPdf || (!isCust && (this._lastParams.plaqueSize || 0) < 16)) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const oldZoom = this.zoom;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const newZoom = Math.max(1.0, Math.min(3.0, oldZoom * factor));
      if (Math.abs(newZoom - oldZoom) < 1e-4) return;

      if (newZoom <= 1.01) {
        this.zoom = 1.0;
        this.panX = 0;
        this.panY = 0;
      } else {
        const baseCx = rect.width * 0.5;
        const baseCy = rect.height * 0.485;
        const oldCx = baseCx + this.panX;
        const oldCy = baseCy + this.panY;
        const ratio = newZoom / oldZoom;
        this.zoom = newZoom;
        this.panX = (mx - (mx - oldCx) * ratio) - baseCx;
        this.panY = (my - (my - oldCy) * ratio) - baseCy;
        clampPan(rect.width, rect.height);
      }
      this.render(this._lastParams);
    }, { passive: false });

    canvas.addEventListener('dblclick', () => {
      if (this.zoom <= 1.01 && this.panX === 0 && this.panY === 0) return;
      this.zoom = 1.0;
      this.panX = 0;
      this.panY = 0;
      if (this._lastParams) this.render(this._lastParams);
    });
  }

  _findHit(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    for (const t of this._hitTargets) {
      if (Math.hypot(mx - t.x, my - t.y) <= t.r) return t.id;
    }
    return null;
  }

  render(params) {
    this._lastParams = params;
    const { plaqueSize, isNotched, doseField, dataset, rotationDeg = 0 } = params;
    const isCustom = Boolean(doseField && doseField.isCustom);
    const customDef = isCustom ? getCustomPlaqueDef(doseField.customPlaqueId) : null;
    const effPlaqueSize = isCustom ? customDef.outerMajorMm : plaqueSize;
    const zoomEnabled = !params.forPdf && effPlaqueSize >= 16;
    if (!zoomEnabled && (this.zoom !== 1.0 || this.panX !== 0 || this.panY !== 0)) {
      this.zoom = 1.0;
      this.panX = 0;
      this.panY = 0;
    }
    const effZoom = zoomEnabled ? this.zoom : 1.0;
    const effPanX = zoomEnabled ? this.panX : 0;
    const effPanY = zoomEnabled ? this.panY : 0;

    const { ctx, w, h } = prepareCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5 + effPanX;
    const cy = (params.forPdf ? h * 0.5 : h * 0.485) + effPanY;
    const maxR = Math.min(w, h) * (params.forPdf ? 0.41 : 0.45) * effZoom;
    const halfDia = effPlaqueSize * 0.5;
    const lipWallMm = isCustom ? 0.0 : 0.65;
    const outerR = halfDia + lipWallMm;
    const sc = maxR / (outerR + (isCustom ? 0.9 : 1.45));
    const notchAllowed = !isCustom && isNotched && plaqueSize >= 12;

    if (isCustom) {
      // Custom 3D-Printed BioMed Clear Resin Conformer Face (Elliptical Shell + 14 mm Central Cornea Opening + 12 Suture Holes)
      const rxOut = (customDef.outerMajorMm * 0.5) * sc;
      const ryOut = (customDef.outerMinorMm * 0.5) * sc;
      const rHole = (customDef.corneaHoleDiamMm * 0.5) * sc;

      ctx.save();
      // Subtle resin gradient fill (evenodd punches out central 14 mm cornea opening)
      const resinGrad = ctx.createRadialGradient(cx - rxOut * 0.2, cy - ryOut * 0.2, rHole * 0.6, cx, cy, rxOut);
      resinGrad.addColorStop(0, '#f0f9ff');
      resinGrad.addColorStop(0.55, '#bae6fd');
      resinGrad.addColorStop(1, '#7dd3fc');

      ctx.beginPath();
      ctx.ellipse(cx, cy, rxOut, ryOut, 0, 0, Math.PI * 2);
      ctx.moveTo(cx + rHole, cy);
      ctx.arc(cx, cy, rHole, 0, Math.PI * 2, true);
      ctx.fillStyle = resinGrad;
      ctx.fill('evenodd');

      // Outer elliptical rim & inner corneal opening rim
      ctx.beginPath();
      ctx.ellipse(cx, cy, rxOut, ryOut, 0, 0, Math.PI * 2);
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 2.0;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, rHole, 0, Math.PI * 2);
      ctx.strokeStyle = '#0369a1';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 2]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Subtle axes & center corneal opening label
      ctx.strokeStyle = 'rgba(2, 132, 199, 0.22)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(cx - rxOut, cy); ctx.lineTo(cx + rxOut, cy);
      ctx.moveTo(cx, cy - ryOut); ctx.lineTo(cx, cy + ryOut);
      ctx.stroke();

      ctx.fillStyle = '#0369a1';
      ctx.font = '600 10.5px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Cornea Opening', cx, cy - 6);
      ctx.font = '500 9.5px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#64748b';
      ctx.fillText(`Ø ${customDef.corneaHoleDiamMm.toFixed(1)} mm`, cx, cy + 7);

      // Suture holes matching STL (4 bilateral for Conformer2022, 2 large lateral for Conformer2025)
      for (const hPt of (customDef.sutureHolesMm || [])) {
        const holePx = Math.max(2.6, (hPt.r || 0.72) * sc);
        const hx = cx + hPt.x * sc;
        const hy = cy - hPt.y * sc;
        ctx.beginPath();
        ctx.arc(hx, hy, holePx, 0, Math.PI * 2);
        ctx.fillStyle = '#f8fafc';
        ctx.fill();
        ctx.strokeStyle = '#0284c7';
        ctx.lineWidth = 1.15;
        ctx.stroke();
      }
      ctx.restore();
    } else {
    // Draw realistic COMS suture lugs (4 for 10 mm, 6 for 12-22 mm) as seamless rounded-trapezoid tabs
    const lugAnglesDeg = plaqueSize === 10
      ? [112, 160, 200, 248]
      : [100, 132, 164, 196, 228, 260];

    const grad = ctx.createRadialGradient(cx - maxR * 0.18, cy - maxR * 0.18, 4, cx, cy, (outerR + 1.5) * sc);
    grad.addColorStop(0, '#fef08a');
    grad.addColorStop(0.7, '#facc15');
    grad.addColorStop(1, '#d97706');

    const drawLugPath = (c, baseW, tipW, reach, cornerR) => {
      c.beginPath();
      c.moveTo(-baseW, -0.35 * sc);
      c.lineTo(baseW, -0.35 * sc);
      c.lineTo(tipW, reach - cornerR);
      c.quadraticCurveTo(tipW, reach, tipW - cornerR, reach);
      c.lineTo(-(tipW - cornerR), reach);
      c.quadraticCurveTo(-tipW, reach, -tipW, reach - cornerR);
      c.closePath();
    };

    const lugBaseW = Math.max(4.4, 0.90 * sc);
    const lugTipW = Math.max(3.5, 0.70 * sc);
    const lugReach = Math.max(6.0, 1.28 * sc);
    const lugCornerR = Math.max(2.0, 0.42 * sc);
    const holeDist = lugReach * 0.56;
    const holeR = Math.max(1.6, 0.27 * sc);

    // 1. Stroke + fill lug tabs first at outer gold lip radius
    ctx.save();
    for (const deg of lugAnglesDeg) {
      const rad = deg * DEG2RAD;
      ctx.save();
      ctx.translate(cx + outerR * sc * Math.cos(rad), cy - outerR * sc * Math.sin(rad));
      // Rotate so local +Y points radially outward from plaque center
      ctx.rotate(-Math.PI / 2 - rad);
      drawLugPath(ctx, lugBaseW, lugTipW, lugReach, lugCornerR);
      ctx.fillStyle = '#eab308';
      ctx.fill();
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // 2. Draw COMS gold plaque outer body (including 0.5 mm raised gold lip) with optional +X notch cutout
    const tracePlaqueRim = (baseRad) => {
      ctx.beginPath();
      if (!notchAllowed) {
        ctx.arc(cx, cy, baseRad * sc, 0, Math.PI * 2);
      } else {
        const nx = baseRad + 0.4;
        const nRad = 3.0;
        const steps = 96;
        for (let i = 0; i <= steps; i++) {
          const phi = (i / steps) * Math.PI * 2;
          let r = baseRad;
          if (Math.cos(phi) > 0.2) {
            const disc = nRad * nRad - nx * nx * Math.sin(phi) * Math.sin(phi);
            if (disc > 0) r = Math.max(2.2, Math.min(baseRad, nx * Math.cos(phi) - Math.sqrt(disc)));
          }
          const px = cx + r * sc * Math.cos(phi);
          const py = cy - r * sc * Math.sin(phi);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
    };

    ctx.save();
    tracePlaqueRim(outerR);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Subtle concentric & radial carrier grid lines + inner lip seam (Plaque Simulator style)
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(146, 64, 14, 0.24)';
    ctx.lineWidth = 1.0;
    tracePlaqueRim(halfDia);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(146, 64, 14, 0.14)';
    ctx.lineWidth = 0.8;
    for (const frac of [0.28, 0.54, 0.78]) {
      ctx.beginPath();
      ctx.arc(cx, cy, halfDia * frac * sc, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + halfDia * sc * Math.cos(a), cy - halfDia * sc * Math.sin(a));
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();

    // 3. Re-fill lug base seam & punch crisp circular suture holes
    ctx.save();
    for (const deg of lugAnglesDeg) {
      const rad = deg * DEG2RAD;
      ctx.save();
      ctx.translate(cx + outerR * sc * Math.cos(rad), cy - outerR * sc * Math.sin(rad));
      ctx.rotate(-Math.PI / 2 - rad);

      // Blend base seam into gold rim
      ctx.fillStyle = '#eab308';
      ctx.fillRect(-lugBaseW + 1.2, -1.6, (lugBaseW - 1.2) * 2, 3.2);

      // Crisp circular suture hole
      ctx.beginPath();
      ctx.arc(0, holeDist, holeR, 0, Math.PI * 2);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 1.0;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    } // end COMS plaque face

    // Draw seeds & build click hit-targets (using exact Plaque Simulator seed active length & slender profile)
    this._hitTargets = [];
    for (const s of doseField.allSlots) {
      const px = cx + s.x * sc;
      const py = cy - s.y * sc;
      const ang = Math.atan2(-(s.ends[1].y - s.ends[0].y), s.ends[1].x - s.ends[0].x);
      const halfSeedLenMm = Math.min(1.55, Math.hypot(s.ends[1].x - s.ends[0].x, s.ends[1].y - s.ends[0].y) * 0.5);

      if (s.isNotchRemoved) {
        continue;
      }

      const isHover = this._hoverId === s.id;
      const hitR = Math.max(8, sc * 1.05);
      this._hitTargets.push({ id: s.id, x: px, y: py, r: hitR });

      // Slender Plaque Simulator seed bar (3.0 mm active length)
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(-halfSeedLenMm * sc, 0);
      ctx.lineTo(halfSeedLenMm * sc, 0);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(3.2, sc * 0.36);
      if (s.isActive) {
        ctx.strokeStyle = isHover ? '#0369a1' : '#991b1b';
      } else {
        ctx.strokeStyle = isHover ? '#64748b' : 'rgba(148, 163, 184, 0.45)';
      }
      ctx.stroke();
      ctx.restore();

      // Clean numbered badge (large & legible on screen and in PDF)
      const badgeR = Math.max(6.8, Math.min(10.0, sc * 0.86));
      ctx.beginPath();
      ctx.arc(px, py, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = s.isActive ? '#ffffff' : '#f1f5f9';
      ctx.fill();
      ctx.strokeStyle = s.isActive ? (isHover ? '#0284c7' : '#475569') : '#94a3b8';
      ctx.lineWidth = isHover ? 1.8 : 1.2;
      ctx.stroke();

      ctx.fillStyle = s.isActive ? '#0f172a' : '#94a3b8';
      ctx.font = `bold ${Math.round(badgeR * 1.18)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(s.displayId), px, py + 0.5);
    }

    // Project Custom Conformer Rx Point(s) onto Plaque Face (shows exact Rx target(s) for full & partial loading)
    if (isCustom && Array.isArray(params.customRxPoints) && params.customRxPoints.length > 0) {
      const rxPts = params.customRxPoints;
      const isSingle = rxPts.length === 1;
      ctx.save();
      for (const pt of rxPts) {
        const rxPx = cx + pt.x * sc;
        const rxPy = cy - pt.y * sc;
        // Crisp red target dot with white halo
        ctx.beginPath();
        ctx.arc(rxPx, rxPy, isSingle ? 4.8 : 3.6, 0, Math.PI * 2);
        ctx.fillStyle = COMS_RX_POINT_COLOR;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        if (isSingle) {
          // Place "Rx" label radially inward toward cornea center so it never overlaps the seed badge
          const norm = Math.hypot(pt.x, pt.y) || 1;
          const lx = rxPx - (pt.x / norm) * 14;
          const ly = rxPy + (pt.y / norm) * 14;
          ctx.font = 'bold 10.5px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 3.2;
          ctx.strokeText('Rx', lx, ly);
          ctx.fillStyle = '#b91c1c';
          ctx.fillText('Rx', lx, ly);
        }
      }
      if (!isSingle) {
        // Subtle inline "● Rx (Active Avg)" note just below Cornea Opening diameter
        ctx.font = '600 9px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#b91c1c';
        ctx.fillText(`● Rx (${rxPts.length}-slot avg)`, cx, cy + 19);
      }
      ctx.restore();
    }

    // Compact plaque identity badge (top-left corner) + subtle footer caption (omitted in clean PDF export)
    if (!params.forPdf) {
      ctx.save();
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.font = '700 11.5px Inter, system-ui, sans-serif';
      const titleTxt = isCustom
        ? `${customDef.shortName} (${doseField.allSlots.length}-Seed Resin)`
        : `COMS ${plaqueSize} mm ${notchAllowed ? 'Notched' : 'Round'}`;
      const tw = ctx.measureText(titleTxt).width;
      const boxW = tw + 14;
      const boxH = 21;
      const boxX = 8;
      const boxY = 8;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.50)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.fillText(titleTxt, boxX + 7, boxY + boxH * 0.5 + 0.5);
      ctx.restore();

      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#475569';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(isCustom ? 'Coords: STL (Exact)' : `Coords: ${dataset.toUpperCase()}`, 8, h - 7);
      ctx.textAlign = 'right';
      ctx.fillText(`Rot ${Math.round(rotationDeg)}° · Click seed to toggle`, w - 8, h - 7);

      // Subtle gray wheel-zoom hint in top-right corner for COMS 16–22 mm plaques
      if (zoomEnabled) {
        ctx.save();
        const isZoomed = effZoom > 1.01;
        const hintTxt = isZoomed ? `Zoom ${effZoom.toFixed(1)}x · Dbl-click reset` : 'Wheel zoom';
        ctx.font = '500 10px system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        if (isZoomed) {
          const tw = ctx.measureText(hintTxt).width;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.roundRect(w - tw - 18, 8, tw + 12, 19, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#475569';
          ctx.fillText(hintTxt, w - 12, 18);
        } else {
          ctx.fillStyle = '#94a3b8';
          ctx.fillText(hintTxt, w - 9, 18);
        }
        ctx.restore();
      }
    }
  }
}

/**
 * 2. Interactive Polar Fundus / Retinal Map (Post | Ant projection + live retinal isodoses)
 */
export class FundusMapCanvas {
  constructor(canvas, onPickPosition) {
    this.canvas = canvas;
    this.onPickPosition = onPickPosition;
    this._dragging = false;
    this._panning = false;
    this._panLastX = 0;
    this._panLastY = 0;
    this._viewMode = 'posterior';
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;
    this._lastParams = null;

    const computeMaxR = (w, h) => Math.max(32, Math.min((w - 126) * 0.5, (h - 42) * 0.5));
    this._computeMaxR = computeMaxR;

    const clampPan = (w, h) => {
      if (this.zoom <= 1.001) {
        this.panX = 0;
        this.panY = 0;
        return;
      }
      const maxPan = computeMaxR(w, h) * (this.zoom - 0.55);
      this.panX = Math.max(-maxPan, Math.min(maxPan, this.panX));
      this.panY = Math.max(-maxPan, Math.min(maxPan, this.panY));
    };

    const handlePointer = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const cx = rect.width * 0.5 + this.panX;
      const cy = rect.height * 0.5 + this.panY;
      const maxR = computeMaxR(rect.width, rect.height) * this.zoom;

      const dx = px - cx;
      const dy = -(py - cy);
      const rNorm = Math.min(1.0, Math.hypot(dx, dy) / maxR);

      const thetaDeg = this._viewMode === 'anterior'
        ? rNorm * 180
        : 180 - rNorm * (180 - EYE_ANATOMY.limbusThetaDeg);
      const minArcMm = this._viewMode === 'anterior'
        ? -EYE_ANATOMY.limbusThetaDeg * DEG2RAD * EYE_ANATOMY.outerRadiusMm
        : 0.0; // Allow dragging all the way to Cornea Apex (-6.07 mm) in Anterior view
      const maxArcMm = (180 - EYE_ANATOMY.limbusThetaDeg) * DEG2RAD * EYE_ANATOMY.outerRadiusMm; // ~31.63 mm (exact Macula center)
      const limbusArcMm = Math.max(
        minArcMm,
        Math.min(maxArcMm, ((thetaDeg - EYE_ANATOMY.limbusThetaDeg) * DEG2RAD) * EYE_ANATOMY.outerRadiusMm)
      );

      const phi = Math.atan2(dy, dx);
      let clockHour = ((Math.PI / 2 - phi) / (Math.PI / 6)) % 12;
      if (clockHour <= 0) clockHour += 12;

      if (this.onPickPosition) {
        this.onPickPosition({
          clockHour: Number(clockHour.toFixed(3)),
          limbusArcMm: Number(limbusArcMm.toFixed(2)),
          button: this._dragButton || 0
        });
      }
    };

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      // Middle-drag or Shift+Left-drag pans when zoomed in
      if (e.button === 1 || (e.button === 0 && e.shiftKey && this.zoom > 1.01)) {
        e.preventDefault();
        this._panning = true;
        this._panLastX = e.clientX;
        this._panLastY = e.clientY;
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (e.button !== 0 && e.button !== 2) return; // Left = Tumor, Right = Plaque (when unlocked)
      this._dragging = true;
      this._dragButton = e.button;
      canvas.setPointerCapture(e.pointerId);
      handlePointer(e);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this._panning) {
        const rect = canvas.getBoundingClientRect();
        this.panX += e.clientX - this._panLastX;
        this.panY += e.clientY - this._panLastY;
        this._panLastX = e.clientX;
        this._panLastY = e.clientY;
        clampPan(rect.width, rect.height);
        if (this._lastParams) this.render(this._lastParams);
        return;
      }
      if (this._dragging) handlePointer(e);
    });
    canvas.addEventListener('pointerup', () => { this._dragging = false; this._panning = false; });
    canvas.addEventListener('pointercancel', () => { this._dragging = false; this._panning = false; });

    // Mouse-wheel zoom toward cursor (1.0x – 4.0x)
    canvas.addEventListener('wheel', (e) => {
      if (!this._lastParams) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const oldZoom = this.zoom;
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      const newZoom = Math.max(1.0, Math.min(4.0, oldZoom * factor));
      if (Math.abs(newZoom - oldZoom) < 1e-4) return;

      if (newZoom <= 1.01) {
        this.zoom = 1.0;
        this.panX = 0;
        this.panY = 0;
      } else {
        const oldCx = rect.width * 0.5 + this.panX;
        const oldCy = rect.height * 0.5 + this.panY;
        const ratio = newZoom / oldZoom;
        const newCx = mx - (mx - oldCx) * ratio;
        const newCy = my - (my - oldCy) * ratio;
        this.zoom = newZoom;
        this.panX = newCx - rect.width * 0.5;
        this.panY = newCy - rect.height * 0.5;
        clampPan(rect.width, rect.height);
      }
      this.render(this._lastParams);
    }, { passive: false });

    // Double-click resets zoom & pan to 1.0x
    canvas.addEventListener('dblclick', () => {
      if (this.zoom <= 1.01 && this.panX === 0 && this.panY === 0) return;
      this.resetView();
      if (this._lastParams) this.render(this._lastParams);
    });
  }

  resetView() {
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;
  }

  render(params) {
    this._lastParams = params;
    const {
      eye = 'OD',
      noTumorMode = false,
      viewMode = 'posterior',
      tumorClockHour,
      tumorLimbusArcMm,
      tumorWidthMm = 10.0,
      tumorLengthMm = 10.0,
      plaqueFrame,
      plaqueSize,
      isNotched,
      doseField,
      grid3D,
      doseScaleGyPerUnitRate,
      rxDoseGy,
      showIsodose = true,
      tumorRotationDeg = 0
    } = params;
    this._viewMode = viewMode;
    const isAnt = viewMode === 'anterior';
    const { ctx, w, h } = prepareCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5 + this.panX;
    const cy = h * 0.5 + this.panY;
    const maxR = this._computeMaxR(w, h) * this.zoom;
    const thetaSpan = isAnt ? 180 : (180 - EYE_ANATOMY.limbusThetaDeg);

    const radiusForThetaDeg = (thetaDeg) => isAnt
      ? (thetaDeg / 180) * maxR
      : ((180 - thetaDeg) / thetaSpan) * maxR;

    const projectWorld = (p) => {
      const len = Math.hypot(p.x, p.y, p.z) || 1;
      const theta = Math.acos(Math.max(-1, Math.min(1, p.z / len)));
      const phi = Math.atan2(p.y, p.x);
      const r = radiusForThetaDeg(theta / DEG2RAD);
      return { x: cx + r * Math.cos(phi), y: cy - r * Math.sin(phi) };
    };

    // Background disk
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.fill();

    // Optional live inner-retina dose colorwash + marching-squares isodose contours on fundus disk
    if (showIsodose && grid3D && plaqueFrame && doseScaleGyPerUnitRate > 0 && rxDoseGy > 0) {
      const gridN = 64;
      const off = document.createElement('canvas');
      off.width = gridN;
      off.height = gridN;
      const octx = off.getContext('2d');
      const img = octx.createImageData(gridN, gridN);
      const doseGrid = showIsodose ? new Float32Array(gridN * gridN) : null;
      const R_in = EYE_ANATOMY.innerRadiusMm;

      for (let py = 0; py < gridN; py++) {
        const ny = -(py / (gridN - 1) * 2 - 1);
        for (let px = 0; px < gridN; px++) {
          const nx = px / (gridN - 1) * 2 - 1;
          const rn = Math.hypot(nx, ny);
          if (rn > 1.0) continue;
          const theta = (isAnt ? rn * 180 : 180 - rn * thetaSpan) * DEG2RAD;
          const phi = Math.atan2(ny, nx);
          const wx = R_in * Math.sin(theta) * Math.cos(phi);
          const wy = R_in * Math.sin(theta) * Math.sin(phi);
          const wz = R_in * Math.cos(theta);
          const loc = worldToPlaqueLocal({ x: wx, y: wy, z: wz }, plaqueFrame);
          if (loc.z < -2 || loc.z > 24 || Math.abs(loc.x) > 14 || Math.abs(loc.y) > 14) continue;
          const dose = grid3D.sampleGrid(loc.x, loc.y, loc.z) * doseScaleGyPerUnitRate;
          if (doseGrid) doseGrid[py * gridN + px] = dose;
          if (dose < rxDoseGy * 0.10) continue;
          const [r, g, b, a] = doseColorRGBA(dose / rxDoseGy, 78);
          const idx = (py * gridN + px) * 4;
          img.data[idx] = r; img.data[idx + 1] = g; img.data[idx + 2] = b; img.data[idx + 3] = a;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(off, cx - maxR, cy - maxR, maxR * 2, maxR * 2);

      // Marching-Squares Retinal Surface Isodose Contours (100%, 50%, 25% Rx)
      if (showIsodose && doseGrid) {
        const isoLevels = [
          { pct: 1.0,  color: '#dc2626', width: 2.0, dash: [] },
          { pct: 0.5,  color: '#ea580c', width: 1.3, dash: [] },
          { pct: 0.25, color: '#16a34a', width: 1.2, dash: [] }
        ];
        const cellW = (maxR * 2) / (gridN - 1);
        const x0 = cx - maxR;
        const y0 = cy - maxR;
        const interp = (a, b, va, vb, th) => a + ((th - va) * (b - a)) / (vb - va);

        for (const lvl of isoLevels) {
          const th = rxDoseGy * lvl.pct;
          ctx.strokeStyle = lvl.color;
          ctx.lineWidth = lvl.width;
          ctx.setLineDash(lvl.dash);
          ctx.beginPath();
          for (let j = 0; j < gridN - 1; j++) {
            const yy1 = y0 + j * cellW;
            const yy2 = yy1 + cellW;
            for (let i = 0; i < gridN - 1; i++) {
              const xx1 = x0 + i * cellW;
              const xx2 = xx1 + cellW;
              const d1 = doseGrid[j * gridN + i];
              const d2 = doseGrid[j * gridN + i + 1];
              const d3 = doseGrid[(j + 1) * gridN + i + 1];
              const d4 = doseGrid[(j + 1) * gridN + i];
              const pts = [];
              if ((d1 < th) !== (d2 < th)) pts.push([interp(xx1, xx2, d1, d2, th), yy1]);
              if ((d2 < th) !== (d3 < th)) pts.push([xx2, interp(yy1, yy2, d2, d3, th)]);
              if ((d3 < th) !== (d4 < th)) pts.push([interp(xx2, xx1, d3, d4, th), yy2]);
              if ((d4 < th) !== (d1 < th)) pts.push([xx1, interp(yy2, yy1, d4, d1, th)]);
              if (pts.length >= 2) {
                ctx.moveTo(pts[0][0], pts[0][1]);
                ctx.lineTo(pts[1][0], pts[1][1]);
              }
            }
          }
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      ctx.restore();

      // Compact bottom-right Fundus Legend (always shows Plaque + Tumor if present + optional Isodose lines)
      {
        ctx.save();
        const items = [];
        if (!noTumorMode && tumorWidthMm > 0 && tumorLengthMm > 0) {
          items.push({ label: 'Tumor', type: 'fill', fill: 'rgba(147, 51, 234, 0.32)', stroke: '#7e22ce' });
        }
        items.push({ label: 'Plaque Rim', type: 'line', color: '#92400e', width: 1.8, dash: [4, 2] });
        if (showIsodose) {
          items.push(
            { label: `100% (${rxDoseGy.toFixed(0)} Gy)`, type: 'line', color: '#dc2626', width: 2.0, dash: [] },
            { label: `50% (${(rxDoseGy * 0.5).toFixed(0)} Gy)`, type: 'line', color: '#ea580c', width: 1.3, dash: [] },
            { label: `25% (${(rxDoseGy * 0.25).toFixed(0)} Gy)`, type: 'line', color: '#16a34a', width: 1.2, dash: [] }
          );
        }
        ctx.font = '600 9.5px system-ui, sans-serif';
        let maxW = 0;
        for (const it of items) maxW = Math.max(maxW, ctx.measureText(it.label).width);
        const bw = maxW + 26;
        const bh = items.length * 13 + 8;
        const bx = w - bw - 8;
        const by = h - bh - 8;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 6);
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        items.forEach((it, idx) => {
          const ly = by + 10 + idx * 13;
          if (it.type === 'fill') {
            ctx.fillStyle = it.fill;
            ctx.strokeStyle = it.stroke;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.roundRect(bx + 6, ly - 4, 12, 8, 2);
            ctx.fill();
            ctx.stroke();
          } else {
            ctx.strokeStyle = it.color;
            ctx.lineWidth = it.width;
            ctx.setLineDash(it.dash);
            ctx.beginPath();
            ctx.moveTo(bx + 6, ly);
            ctx.lineTo(bx + 18, ly);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.fillStyle = '#334155';
          ctx.fillText(it.label, bx + 22, ly + 0.5);
        });
        ctx.restore();
      }
    }

    // Anterior cornea/iris shading
    if (isAnt) {
      const rLimbus = radiusForThetaDeg(EYE_ANATOMY.limbusThetaDeg);
      ctx.fillStyle = 'rgba(224, 242, 254, 0.55)';
      ctx.beginPath();
      ctx.arc(cx, cy, rLimbus, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(100, 116, 139, 0.22)';
      ctx.beginPath();
      ctx.arc(cx, cy, rLimbus * 0.88, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
      ctx.beginPath();
      ctx.arc(cx, cy, rLimbus * 0.36, 0, Math.PI * 2);
      ctx.fill();
    }

    // Concentric rings
    const rings = isAnt
      ? [
          { theta: 180, label: 'Post. Pole', color: '#94a3b8', dash: [] },
          { theta: 135, label: '', color: '#cbd5e1', dash: [2, 4] },
          { theta: 90, label: 'Equator', color: '#64748b', dash: [4, 4] },
          { theta: 48, label: 'Ora', color: '#94a3b8', dash: [3, 3] },
          { theta: EYE_ANATOMY.limbusThetaDeg, label: 'Limbus', color: '#0284c7', dash: [] }
        ]
      : [
          { theta: EYE_ANATOMY.limbusThetaDeg, label: 'Limbus', color: '#0284c7', dash: [] },
          { theta: 48, label: 'Ora', color: '#94a3b8', dash: [3, 3] },
          { theta: 90, label: 'Equator', color: '#64748b', dash: [4, 4] },
          { theta: 135, label: '', color: '#cbd5e1', dash: [2, 4] }
        ];

    for (const rg of rings) {
      const r = radiusForThetaDeg(rg.theta);
      ctx.save();
      ctx.strokeStyle = rg.color;
      ctx.lineWidth = rg.theta === EYE_ANATOMY.limbusThetaDeg ? 1.8 : 1;
      ctx.setLineDash(rg.dash);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      if (rg.label && !(isAnt && rg.theta === EYE_ANATOMY.limbusThetaDeg)) {
        ctx.fillStyle = '#475569';
        ctx.font = '10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(rg.label, cx, cy - r + 11);
      }
    }

    // Clock spokes
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.7)';
    ctx.lineWidth = 0.9;
    for (let hr = 1; hr <= 12; hr++) {
      const phi = Math.PI / 2 - hr * (Math.PI / 6);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + maxR * Math.cos(phi), cy - maxR * Math.sin(phi));
      ctx.stroke();
    }

    // Macula or Cornea center landmark
    if (isAnt) {
      const rLimbus = radiusForThetaDeg(EYE_ANATOMY.limbusThetaDeg);
      ctx.fillStyle = '#0369a1';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Cornea', cx, cy + rLimbus + 11);
    } else {
      const macPx = (1.5 / (EYE_ANATOMY.outerRadiusMm * thetaSpan * DEG2RAD)) * maxR;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(4, macPx), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#b45309';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Macula', cx, cy + Math.max(4, macPx) + 10);
    }

    // Optic Disc (ON) + True-to-Scale Episcleral Optic Nerve Sheath (5.0 mm dia / R = 2.5 mm, matching Plaque Simulator)
    const odNorm = getOpticDiscNormal(eye);
    const odPt = projectWorld(odNorm);
    {
      const R_out = EYE_ANATOMY.outerRadiusMm;
      const sheathR = 2.5; // Episcleral dural optic nerve sheath radius (5.0 mm diameter)
      const odFrame = buildLocalFrameFromNormal(odNorm, R_out, 0);
      ctx.save();
      ctx.beginPath();
      const sSteps = 40;
      for (let i = 0; i <= sSteps; i++) {
        const a = (i / sSteps) * Math.PI * 2;
        const u = sheathR * Math.cos(a);
        const v = sheathR * Math.sin(a);
        const sag = R_out - Math.sqrt(Math.max(1, R_out * R_out - sheathR * sheathR));
        const wPt = plaqueLocalToWorld(u, v, sag, odFrame);
        const p2 = projectWorld(wPt);
        if (i === 0) ctx.moveTo(p2.x, p2.y);
        else ctx.lineTo(p2.x, p2.y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(100, 116, 139, 0.08)';
      ctx.fill();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.15;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    ctx.fillStyle = 'rgba(245, 158, 11, 0.8)';
    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(odPt.x, odPt.y, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#92400e';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('ON', odPt.x, odPt.y - 16);



    // Clip Tumor, Plaque Rim & Seeds strictly inside the Fundus disk (prevents anterior cornea overflow in Post view)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.clip();

    // True 3D Spherical Elliptical Tumor Footprint (W circumferential x L meridional, independently rotatable)
    // Projected through the exact same projectWorld() mapping as the COMS Plaque so margins are 100% true-to-scale!
    if (!noTumorMode && tumorWidthMm > 0 && tumorLengthMm > 0) {
      const R_in = EYE_ANATOMY.innerRadiusMm;
      const tN = clockAndLimbusToNormal(tumorClockHour, tumorLimbusArcMm);
      const tFrame = buildTumorFrameFromNormal(tN, R_in, tumorRotationDeg);
      const rx = Math.min(R_in - 0.3, Math.max(0.5, tumorWidthMm * 0.5));
      const ry = Math.min(R_in - 0.3, Math.max(0.5, tumorLengthMm * 0.5));

      ctx.save();
      ctx.beginPath();
      const steps = 96;
      let prevPt = null;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const u = rx * Math.cos(a);
        const v = ry * Math.sin(a);
        const sag = R_in - Math.sqrt(Math.max(1, R_in * R_in - (u * u + v * v)));
        const wPt = plaqueLocalToWorld(u, v, sag, tFrame);
        const p2 = projectWorld(wPt);
        const isAntipodeJump = prevPt && Math.hypot(p2.x - prevPt.x, p2.y - prevPt.y) > maxR * 0.85;
        if (i === 0 || isAntipodeJump) ctx.moveTo(p2.x, p2.y);
        else ctx.lineTo(p2.x, p2.y);
        prevPt = p2;
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(147, 51, 234, 0.28)';
      ctx.fill();
      ctx.strokeStyle = '#7e22ce';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // True COMS or Custom Conformer Plaque perimeter & projected seed dots
    if (plaqueFrame) {
      const isCustom = Boolean(doseField && doseField.isCustom);
      if (isCustom) {
        const cDef = getCustomPlaqueDef(doseField.customPlaqueId);
        const zOriginLocal = 11.0 - cDef.seatOffsetZMm;
        const rInStl = cDef.innerRadiusStlMm;
        const drawConformerLoop = (rxMm, ryMm, strokeColor, dashArr, lw, fixedZStl = null) => {
          ctx.save();
          ctx.beginPath();
          const steps = 96;
          let prevPt = null;
          for (let i = 0; i <= steps; i++) {
            const phi = (i / steps) * Math.PI * 2;
            const lx = rxMm * Math.cos(phi);
            const ly = ryMm * Math.sin(phi);
            const rho2 = lx * lx + ly * ly;
            const zStl = fixedZStl !== null ? fixedZStl : Math.sqrt(Math.max(1, rInStl * rInStl - rho2));
            const lz = zOriginLocal - zStl;
            const wPt = plaqueLocalToWorld(lx, ly, lz, plaqueFrame);
            const p2 = projectWorld(wPt);
            const isAntipodeJump = prevPt && Math.hypot(p2.x - prevPt.x, p2.y - prevPt.y) > maxR * 0.85;
            if (i === 0 || isAntipodeJump) ctx.moveTo(p2.x, p2.y);
            else ctx.lineTo(p2.x, p2.y);
            prevPt = p2;
          }
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = lw;
          ctx.setLineDash(dashArr);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        };
        const isConical = Boolean(cDef.sliceContoursStl);
        // Outer elliptical rim & inner corneal opening
        drawConformerLoop(cDef.outerMajorMm * 0.5, cDef.outerMinorMm * 0.5, '#0284c7', [5, 2.5], 2.0, isConical ? 6.20 : null);
        drawConformerLoop(cDef.corneaHoleDiamMm * 0.5, cDef.corneaHoleDiamMm * 0.5, '#0369a1', [3, 2], 1.6, isConical ? 10.10 : null);
      } else {
      const halfDia = plaqueSize * 0.5;
      const notchAllowed = isNotched && plaqueSize >= 12;
      ctx.save();
      ctx.beginPath();
      const steps = 96;
      let prevPt = null;
      for (let i = 0; i <= steps; i++) {
        const phi = (i / steps) * Math.PI * 2;
        let r = halfDia;
        if (notchAllowed && Math.cos(phi) > 0.2) {
          const nx = halfDia + 0.4;
          const nRad = 3.0;
          const disc = nRad * nRad - nx * nx * Math.sin(phi) * Math.sin(phi);
          if (disc > 0) r = Math.max(2.2, Math.min(halfDia, nx * Math.cos(phi) - Math.sqrt(disc)));
        }
        const lx = r * Math.cos(phi);
        const ly = r * Math.sin(phi);
        const lz = 11.0 - Math.sqrt(Math.max(1, 12.0 * 12.0 - r * r));
        const wPt = plaqueLocalToWorld(lx, ly, lz, plaqueFrame);
        const p2 = projectWorld(wPt);
        // Break stroke cleanly if plaque rim wraps across the antipodal pole (e.g. Cornea apex in Post view)
        const isAntipodeJump = prevPt && Math.hypot(p2.x - prevPt.x, p2.y - prevPt.y) > maxR * 0.85;
        if (i === 0 || isAntipodeJump) ctx.moveTo(p2.x, p2.y);
        else ctx.lineTo(p2.x, p2.y);
        prevPt = p2;
      }
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 2.0;
      ctx.setLineDash([4, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      }

      // Active seed projections
      if (doseField) {
        ctx.fillStyle = '#0369a1';
        for (const s of doseField.activeSeeds) {
          const wPt = plaqueLocalToWorld(s.x, s.y, s.z, plaqueFrame);
          const p2 = projectWorld(wPt);
          ctx.beginPath();
          ctx.arc(p2.x, p2.y, 1.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();

    // Always-visible Cardinal Direction Labels (clamped inside canvas edges even when zoomed in)
    {
      const leftAnat = eye === 'OD' ? 'Temporal' : 'Nasal';
      const rightAnat = eye === 'OD' ? 'Nasal' : 'Temporal';
      const isZoomed = this.zoom > 1.01;
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

      const drawCardPill = (bx, by, bw, bh) => {
        if (!isZoomed) return;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 4);
        ctx.fill();
        ctx.stroke();
      };

      ctx.save();
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textBaseline = 'alphabetic';

      // Top: 12:00 (Sup)
      const supX = clamp(cx, 54, w - 54);
      const supY = Math.max(15, cy - maxR - 7);
      const supW = ctx.measureText('12:00 (Sup)').width + 10;
      drawCardPill(supX - supW * 0.5, supY - 12, supW, 16);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#334155';
      ctx.fillText('12:00 (Sup)', supX, supY);

      // Bottom: 6:00 (Inf)
      const infX = clamp(cx, 54, w - 54);
      const infY = Math.min(h - 7, cy + maxR + 14);
      const infW = ctx.measureText('6:00 (Inf)').width + 10;
      drawCardPill(infX - infW * 0.5, infY - 12, infW, 16);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#334155';
      ctx.fillText('6:00 (Inf)', infX, infY);

      // Left: Temporal / Nasal (9:00)
      const leftW = Math.max(ctx.measureText(leftAnat).width, 26) + 10;
      const leftY = clamp(cy, 44, h - 44);
      const leftRightEdge = Math.max(leftW + 4, cx - maxR - 8);
      drawCardPill(leftRightEdge - leftW + 4, leftY - 14, leftW, 30);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#0369a1';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillText(leftAnat, leftRightEdge, leftY - 2);
      ctx.fillStyle = '#475569';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.fillText('9:00', leftRightEdge, leftY + 11);

      // Right: Nasal / Temporal (3:00)
      ctx.font = 'bold 11px system-ui, sans-serif';
      const rightW = Math.max(ctx.measureText(rightAnat).width, 26) + 10;
      const rightY = clamp(cy, 44, h - 44);
      const rightLeftEdge = Math.min(w - rightW - 4, cx + maxR + 8);
      drawCardPill(rightLeftEdge - 4, rightY - 14, rightW, 30);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#0369a1';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillText(rightAnat, rightLeftEdge, rightY - 2);
      ctx.fillStyle = '#475569';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.fillText('3:00', rightLeftEdge, rightY + 11);

      ctx.restore();
    }

    // Subtle top-right zoom pill when zoomed in
    if (this.zoom > 1.01) {
      ctx.save();
      const zTxt = `Zoom ${this.zoom.toFixed(1)}x · Dbl-click reset`;
      ctx.font = '600 10px system-ui, sans-serif';
      const tw = ctx.measureText(zTxt).width;
      const pw = tw + 12;
      const ph = 18;
      const px = w - pw - 8;
      const py = 8;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 5);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(zTxt, px + 6, py + ph * 0.5 + 0.5);
      ctx.restore();
    }
  }
}

/**
 * 3. Interactive 2D Meridional Dose Cross-Section (Wheel Zoom + Drag Pan + Double-Click Reset)
 * Plane passes through Globe Center (0, 0, 0) and Plaque Center.
 *   vAxis = plaqueFrame.normal (toward plaque; v = +12 mm outer sclera, v = +11 mm inner sclera, v = 0 globe center)
 *   uAxis = plaqueFrame.meridAxis (true meridional tangent axis)
 */
export class MeridionalSliceCanvas {
  constructor(canvas, onViewChange = null) {
    this.canvas = canvas;
    this.onViewChange = onViewChange;
    this.zoom = 1.0;
    this.panU = 0.0;
    this.panV = 0.0;
    this._lastParams = null;
    this._dragging = false;
    this._lastPtr = null;

    const notifyViewChange = () => {
      if (this.onViewChange) {
        this.onViewChange({ zoom: this.zoom, panU: this.panU, panV: this.panV });
      }
    };

    canvas.addEventListener('wheel', (e) => {
      if (!this._lastParams) return; // Stand-by: allow normal page scrolling without zooming
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoom = Math.max(0.45, Math.min(4.5, this.zoom * factor));
      this.render(this._lastParams);
      notifyViewChange();
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
      if (!this._lastParams || e.button !== 0) return; // Left-click drag only; right-click disabled
      this._dragging = true;
      this._lastPtr = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this._dragging || !this._lastPtr || !this._lastScale) return;
      const dx = e.clientX - this._lastPtr.x;
      const dy = e.clientY - this._lastPtr.y;
      this._lastPtr = { x: e.clientX, y: e.clientY };
      this.panU += dx / this._lastScale;
      this.panV -= dy / this._lastScale;
      if (this._lastParams) this.render(this._lastParams);
      notifyViewChange();
    });
    canvas.addEventListener('pointerup', () => { this._dragging = false; });
    canvas.addEventListener('pointercancel', () => { this._dragging = false; });
    canvas.addEventListener('dblclick', () => {
      if (!this._lastParams) return;
      this.zoom = 1.0;
      this.panU = 0.0;
      this.panV = 0.0;
      this.render(this._lastParams);
      notifyViewChange();
    });
  }

  syncView({ zoom, panU, panV }) {
    this.zoom = zoom;
    this.panU = panU;
    this.panV = panV;
    if (this._lastParams) this.render(this._lastParams);
  }

  resetStandby() {
    this._lastParams = null;
    this.zoom = 1.0;
    this.panU = 0.0;
    this.panV = 0.0;
  }

  render(params) {
    this._lastParams = params;
    const {
      eye = 'OD',
      noTumorMode = false,
      tumorShape = 'dome',
      planeMode = 'meridional', // 'meridional' | 'transverse' (orthogonal 90° plane through plaque central axis)
      plaqueSize = 16,
      plaqueFrame,
      tumorClockHour,
      tumorLimbusArcMm,
      tumorWidthMm = 10.0,
      tumorLengthMm = 10.0,
      tumorApexMm,
      tumorRotationDeg = 0,
      doseField,
      grid3D,
      doseScaleGyPerUnitRate,
      rxDoseGy,
      rxDepthMm,
      isodoseUnit = 'pct',
      showComsPoints = true,
      showLegendBox = true,
      layers = {}
    } = params;
    const isTransverse = planeMode === 'transverse';

    const showLayer = (k, def = true) => (layers[k] !== undefined ? layers[k] : def);
    const { ctx, w, h } = prepareCanvas(this.canvas);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const R_out = EYE_ANATOMY.outerRadiusMm;
    const R_in = EYE_ANATOMY.innerRadiusMm;
    const isPdf = Boolean(params.forPdf);
    const isCustomPlaque = Boolean(doseField && doseField.isCustom);
    const showEyelid = isCustomPlaque && Boolean(params.showEyelid);

    // Pre-compute top-left COMS & Conjunctiva legend geometry so the eye/plaque scale & shift clear of it
    const comsDrawPts = showComsPoints
      ? [
          ...COMS_REF_POINTS,
          { id: 'rx', shortName: `Rx Point (${rxDepthMm.toFixed(1)} mm)`, zMm: rxDepthMm, color: COMS_RX_POINT_COLOR }
        ]
      : [];
    const conjLegItems = showEyelid
      ? [
          { label: 'Bulbar Conj.', color: '#eab308' },
          { label: 'Fornix', color: '#e11d48' },
          { label: 'Palpebral Conj.', color: '#10b981' }
        ]
      : [];
    const hasAnyLegend = showLegendBox && (showComsPoints || conjLegItems.length > 0);
    const legFontSize = isPdf ? 9.5 : 11;
    const legHdrSize = isPdf ? 8.0 : 9.0;
    const legDotR = isPdf ? 3.2 : 3.5;
    const legLineH = isPdf ? 13 : 15.5;
    const legHdrH = isPdf ? 12 : 14;
    const legPadX = isPdf ? 6 : 8;
    const legPadY = isPdf ? 5 : 6;
    let legW = 0;
    let legH = 0;
    if (hasAnyLegend) {
      ctx.save();
      ctx.font = `600 ${legFontSize}px 'Segoe UI', system-ui, sans-serif`;
      let maxTextW = 0;
      for (const pt of comsDrawPts) {
        const tw = ctx.measureText(pt.shortName).width;
        if (tw > maxTextW) maxTextW = tw;
      }
      for (const cj of conjLegItems) {
        const tw = ctx.measureText(cj.label).width;
        if (tw > maxTextW) maxTextW = tw;
      }
      ctx.font = `700 ${legHdrSize}px 'Segoe UI', system-ui, sans-serif`;
      if (conjLegItems.length > 0) {
        maxTextW = Math.max(maxTextW, ctx.measureText('CONJUNCTIVA').width);
      }
      ctx.restore();
      legW = legPadX * 2 + legDotR * 2 + 6 + maxTextW;
      let hAcc = legPadY * 2;
      if (showComsPoints) hAcc += comsDrawPts.length * legLineH;
      if (conjLegItems.length > 0) {
        if (showComsPoints) hAcc += 6; // divider spacing
        hAcc += legHdrH + conjLegItems.length * legLineH;
      }
      legH = hAcc;
    }

    // Reserve clearance for top-left corner legend only when drawn inside the canvas (e.g. PDF)
    const leftReserve = hasAnyLegend ? Math.min(w * 0.34, legW + (showEyelid ? 20 : 12)) : 14;
    const rightReserve = isPdf ? 26 : 30;
    const topReserve = isPdf ? 14 : 10;
    const bottomReserve = isPdf ? 12 : (showLegendBox ? 20 : 10);
    const availW = Math.max(140, w - leftReserve - rightReserve);
    const availH = Math.max(140, h - topReserve - bottomReserve);

    const baseScale = Math.min(availW / (showEyelid ? 33.5 : 29.0), availH / (showEyelid ? 33.0 : 32.0));
    const scale = baseScale * this.zoom;
    this._lastScale = scale;

    const focusV = showEyelid ? 2.1 : 1.375; // vertical midpoint of Eye + Plaque (+ Closed Eyelid when ON)
    const cx = leftReserve + availW * 0.5 + this.panU * scale;
    const cy = topReserve + availH * 0.5 + (focusV - this.panV) * scale;
    const toX = (u) => cx + u * scale;
    const toY = (v) => cy - v * scale;

    // 1. Subtle millimeter grid
    const gridStepMm = scale >= 18 ? 2 : 5;
    const uMin = -cx / scale, uMax = (w - cx) / scale;
    const vMin = (cy - h) / scale, vMax = cy / scale;

    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.30)';
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    for (let ug = Math.floor(uMin / gridStepMm) * gridStepMm; ug <= uMax; ug += gridStepMm) {
      ctx.moveTo(toX(ug), 0); ctx.lineTo(toX(ug), h);
    }
    for (let vg = Math.floor(vMin / gridStepMm) * gridStepMm; vg <= vMax; vg += gridStepMm) {
      ctx.moveTo(0, toY(vg)); ctx.lineTo(w, toY(vg));
    }
    ctx.stroke();
    ctx.restore();

    // Orthogonal cutting-plane basis:
    //   Meridional : uAxis = meridAxis, nPlane = baseXAxis
    //   Transverse : uAxis = baseXAxis, nPlane = meridAxis
    const uAxis = isTransverse ? plaqueFrame.baseXAxis : plaqueFrame.meridAxis;
    const nAxis = plaqueFrame.normal;
    const nPlane = isTransverse ? plaqueFrame.meridAxis : plaqueFrame.baseXAxis;
    // Map (u, v) on meridional plane into plaque-local (lx, ly, lz)
    // pWorld = u * uAxis + v * nAxis; origin = R_in * nAxis
    // dx = pWorld - origin = u * uAxis + (v - R_in) * nAxis
    const uxDotX = uAxis.x * plaqueFrame.xAxis.x + uAxis.y * plaqueFrame.xAxis.y + uAxis.z * plaqueFrame.xAxis.z;
    const uxDotY = uAxis.x * plaqueFrame.yAxis.x + uAxis.y * plaqueFrame.yAxis.y + uAxis.z * plaqueFrame.yAxis.z;

    const sampleUV = (u, v) => {
      const lx = u * uxDotX;
      const ly = u * uxDotY;
      const lz = R_in - v;
      return grid3D.sampleGrid(lx, ly, lz) * doseScaleGyPerUnitRate;
    };

    // 2. Soft Rx-calibrated dose colorwash inside the eye globe (+ closed eyelid / conjunctiva in Custom Plaque mode)
    const showSliceIsodose = params.showIsodose !== false;
    const customDefForLid = isCustomPlaque ? getCustomPlaqueDef(doseField.customPlaqueId) : null;
    const lidA = (customDefForLid && customDefForLid.id === 'conformer2025') ? 15.8 : 14.8;
    const lidB = 12.5;
    const lidV0 = 3.5;
    const lidVBase = 0.5;
    const insideTissue = (u, v) => {
      if (u * u + v * v <= R_out * R_out) return true;
      if (!showEyelid || v < lidVBase) return false;
      const eu = u / lidA;
      const ev = (v - lidV0) / lidB;
      return (eu * eu + ev * ev) <= 1.0;
    };

    if (showSliceIsodose) {
      const imgW = Math.max(120, Math.floor(w));
      const imgH = Math.max(100, Math.floor(h));
      const off = document.createElement('canvas');
      off.width = imgW;
      off.height = imgH;
      const octx = off.getContext('2d');
      const img = octx.createImageData(imgW, imgH);
      const vMaxScan = showEyelid ? (lidV0 + lidB + 0.5) : (R_out + 1);

      for (let py = 0; py < imgH; py += 2) {
        const v = (cy - py) / scale;
        if (v < -R_out || v > vMaxScan) continue;
        for (let px = 0; px < imgW; px += 2) {
          const u = (px - cx) / scale;
          if (!insideTissue(u, v)) continue;
          const dose = sampleUV(u, v);
          const [r, g, b, a] = doseColorRGBA(dose / rxDoseGy, 92);
          if (a === 0) continue;
          for (let dy = 0; dy < 2 && py + dy < imgH; dy++) {
            for (let dx = 0; dx < 2 && px + dx < imgW; dx++) {
              const idx = ((py + dy) * imgW + (px + dx)) * 4;
              img.data[idx] = r; img.data[idx + 1] = g; img.data[idx + 2] = b; img.data[idx + 3] = a;
            }
          }
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.drawImage(off, 0, 0, w, h);
    }

    // Optional Reference Closed Eyelid schematic (Custom Plaque mode: palpebral conjunctiva + lid skin draping over Conformer)
    const lidTBase = Math.asin(Math.max(-0.95, Math.min(0.95, (lidVBase - lidV0) / lidB)));
    const traceLidOuterArc = (nSteps = 84) => {
      const tStart = Math.PI - lidTBase; // left side at v = lidVBase
      const tEnd = lidTBase;             // right side at v = lidVBase
      for (let i = 0; i <= nSteps; i++) {
        const t = tStart + (tEnd - tStart) * (i / nSteps);
        const u = lidA * Math.cos(t);
        const v = lidV0 + lidB * Math.sin(t);
        if (i === 0) ctx.moveTo(toX(u), toY(v));
        else ctx.lineTo(toX(u), toY(v));
      }
    };

    if (showEyelid) {
      ctx.save();
      const vBase = lidVBase;
      const uSclAtBase = Math.sqrt(Math.max(0, R_out * R_out - vBase * vBase));

      // Draw translucent closed-eyelid soft tissue cap between outer skin & globe/cornea
      ctx.beginPath();
      traceLidOuterArc(84);
      // Return along outer sclera boundary (right -> left) to shade only the periocular lid tissue
      ctx.lineTo(toX(uSclAtBase), toY(vBase));
      const thStart = Math.atan2(vBase, uSclAtBase);
      const thEnd = Math.PI - thStart;
      for (let i = 0; i <= 48; i++) {
        const a = thStart + (thEnd - thStart) * (i / 48);
        ctx.lineTo(toX(R_out * Math.cos(a)), toY(R_out * Math.sin(a)));
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(214, 188, 165, 0.16)';
      ctx.fill();

      // Crisp subtle dashed outer eyelid skin contour (smoothly reaches v = lidVBase)
      ctx.beginPath();
      traceLidOuterArc(84);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // On Meridional (vertical) slice, show delicate upper/lower lid fissure seam meeting in front of Cornea
      if (!isTransverse) {
        ctx.beginPath();
        ctx.moveTo(toX(0), toY(EYE_ANATOMY.corneaApexZMm + 0.35));
        ctx.lineTo(toX(0), toY(lidV0 + lidB));
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // Subtle muted caption at top of eyelid dome
      ctx.fillStyle = '#64748b';
      ctx.font = '600 9.5px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Closed Eyelid (Ref)', toX(0), toY(lidV0 + lidB) - 6);
      ctx.restore();
    }

    // 3. Ocular substructures projected onto meridional plane
    const azU = uAxis.z, azV = nAxis.z;
    const azLen = Math.hypot(azU, azV) || 1;
    const axU = azU / azLen, axV = azV / azLen;
    const trU = -axV, trV = axU;
    const eyeToXY = (rEye, zEye) => [toX(zEye * axU + rEye * trU), toY(zEye * axV + rEye * trV)];

    const thetaLimbus = EYE_ANATOMY.limbusThetaDeg * DEG2RAD;
    const limbusR = R_out * Math.sin(thetaLimbus);
    const limbusZ = R_out * Math.cos(thetaLimbus);

    const showAntStructures = !isTransverse || isCustomPlaque;

    if (showAntStructures && showLayer('cornea', true)) {
      const domeH = EYE_ANATOMY.corneaApexZMm - limbusZ;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const f = -1 + (2 * i) / 64;
        const [px, py] = eyeToXY(f * limbusR, limbusZ + domeH * Math.sqrt(Math.max(0, 1 - f * f)));
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.fillStyle = 'rgba(224, 242, 254, 0.35)';
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    if (showAntStructures && showLayer('iris', true)) {
      const zIris = limbusZ - 0.55;
      ctx.save();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2.4;
      for (const sgn of [-1, 1]) {
        const [x1, y1] = eyeToXY(sgn * 2.1, zIris);
        const [x2, y2] = eyeToXY(sgn * (limbusR - 0.15), zIris);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      ctx.restore();
    }

    if (showAntStructures && showLayer('lens', true)) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const ang = (i / 64) * Math.PI * 2;
        const [px, py] = eyeToXY(
          EYE_ANATOMY.lensEquatorialRadiusMm * Math.cos(ang),
          EYE_ANATOMY.lensCenterZMm + EYE_ANATOMY.lensHalfThicknessMm * Math.sin(ang)
        );
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.fill();
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      const [lx, ly] = eyeToXY(0, EYE_ANATOMY.lensCenterZMm);
      ctx.fillStyle = '#0369a1';
      ctx.font = 'bold 9.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Lens', lx, ly + 3);
      ctx.restore();
    }

    // Outer & Inner Sclera circles
    if (showLayer('sclera', true)) {
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(toX(0), toY(0), R_out * scale, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.0;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(toX(0), toY(0), R_in * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Macula & Optic Disc markers projected into (u, v)
    const projUV = (p) => ({
      u: p.x * uAxis.x + p.y * uAxis.y + p.z * uAxis.z,
      v: p.x * nAxis.x + p.y * nAxis.y + p.z * nAxis.z
    });
    if (showLayer('macula', true)) {
      const mp = projUV({ x: 0, y: 0, z: -R_in });
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(toX(mp.u), toY(mp.v), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (showLayer('opticNerve', true)) {
      const odN = getOpticDiscNormal(eye);
      const op = projUV({ x: odN.x * R_in, y: odN.y * R_in, z: odN.z * R_in });
      ctx.fillStyle = '#eab308';
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(toX(op.u), toY(op.v), 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 4. Tumor dome silhouette (Choroidal melanoma: true chordal base L hugging Inner Sclera R_in = 11.0 mm + rounded ellipsoidal dome)
    if (!noTumorMode && showLayer('tumor', true) && tumorWidthMm > 0 && tumorLengthMm > 0 && tumorApexMm > 0) {
      const tN = clockAndLimbusToNormal(tumorClockHour, tumorLimbusArcMm);
      const tPos = projUV({ x: tN.x * R_in, y: tN.y * R_in, z: tN.z * R_in });
      const tAng = Math.atan2(tPos.u, tPos.v);
      // Exact chordal half-base of the rotated W x L elliptical tumor along this cutting plane
      const semiW = Math.max(0.5, tumorWidthMm * 0.5);
      const semiL = Math.max(0.5, tumorLengthMm * 0.5);
      const tFrameSlice = buildTumorFrameFromNormal(tN, R_in, tumorRotationDeg);
      const dotX = uAxis.x * tFrameSlice.xAxis.x + uAxis.y * tFrameSlice.xAxis.y + uAxis.z * tFrameSlice.xAxis.z;
      const dotY = uAxis.x * tFrameSlice.yAxis.x + uAxis.y * tFrameSlice.yAxis.y + uAxis.z * tFrameSlice.yAxis.z;
      const cutNorm = Math.hypot(dotX, dotY) || 1;
      const effSemi = 1 / Math.hypot((dotX / cutNorm) / semiW, (dotY / cutNorm) / semiL);
      const halfBase = Math.min(R_in - 0.25, Math.max(0.5, effSemi));
      const halfAngle = Math.asin(halfBase / R_in);
      const apexH = Math.max(0.3, tumorApexMm);

      const toTumorXY = (uLoc, vLoc) => {
        const uRot = uLoc * Math.cos(tAng) + vLoc * Math.sin(tAng);
        const vRot = -uLoc * Math.sin(tAng) + vLoc * Math.cos(tAng);
        return [toX(uRot), toY(vRot)];
      };

      ctx.save();
      ctx.beginPath();
      const nHalf = 28;
      // Left profile: from left base rim (t=1, u=-halfBase) up to apex (t=0, u=0)
      for (let i = 0; i <= nHalf; i++) {
        const t = 1 - i / nHalf;
        const { rFrac, hFrac } = evaluateTumorProfile(tumorShape, t);
        const uLoc = -halfBase * rFrac;
        const vSclera = Math.sqrt(Math.max(1, R_in * R_in - uLoc * uLoc));
        const vLoc = vSclera - apexH * hFrac;
        const [px, py] = toTumorXY(uLoc, vLoc);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      // Right profile: from apex (t=0, u=0) down to right base rim (t=1, u=+halfBase)
      for (let i = 1; i <= nHalf; i++) {
        const t = i / nHalf;
        const { rFrac, hFrac } = evaluateTumorProfile(tumorShape, t);
        const uLoc = halfBase * rFrac;
        const vSclera = Math.sqrt(Math.max(1, R_in * R_in - uLoc * uLoc));
        const vLoc = vSclera - apexH * hFrac;
        const [px, py] = toTumorXY(uLoc, vLoc);
        ctx.lineTo(px, py);
      }
      // Curved base hugging the exact Inner Sclera circle (from right edge +halfAngle back to left edge -halfAngle)
      for (let i = nHalf; i >= 0; i--) {
        const th = -halfAngle + (2 * halfAngle * i) / nHalf;
        const [px, py] = toTumorXY(R_in * Math.sin(th), R_in * Math.cos(th));
        ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(147, 51, 234, 0.28)';
      ctx.fill();
      ctx.strokeStyle = '#7e22ce';
      ctx.lineWidth = 2.0;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // 5. Marching-Squares Isodose Contours (100%, 50%, 25%, 10% Rx) — unified colors with Fundus Map
    const labelSpots = [];
    if (showSliceIsodose) {
    const levels = [
      { pct: 1.0,  color: '#dc2626', width: 2.2 },
      { pct: 0.5,  color: '#ea580c', width: 1.6 },
      { pct: 0.25, color: '#16a34a', width: 1.4 },
      { pct: 0.10, color: '#0284c7', width: 1.2 }
    ];
    const gN = showEyelid ? 64 : 52;
    const gridVals = new Float32Array((gN + 1) * (gN + 1));
    const uSpan = showEyelid ? 16.5 : 13.0;
    const vBot = -12.5;
    const vTop = showEyelid ? 16.5 : 12.5;
    for (let j = 0; j <= gN; j++) {
      const v = vBot + (j / gN) * (vTop - vBot);
      for (let i = 0; i <= gN; i++) {
        const u = -uSpan + (i / gN) * (2 * uSpan);
        gridVals[j * (gN + 1) + i] = sampleUV(u, v);
      }
    }

    ctx.save();
    ctx.beginPath();
    if (showEyelid) {
      // Clip to exact union of Eye Globe + Closed Eyelid anterior tissue envelope (matches insideTissue 1:1)
      const vBase = lidVBase;
      traceLidOuterArc(84);
      // Continue around lower hemisphere of the globe (right -> bottom -> left)
      const thBase = Math.atan2(vBase, Math.sqrt(Math.max(0, R_out * R_out - vBase * vBase)));
      ctx.arc(toX(0), toY(0), R_out * scale, -thBase, Math.PI + thBase, false);
      ctx.closePath();
    } else {
      ctx.arc(toX(0), toY(0), R_out * scale, 0, Math.PI * 2);
    }
    ctx.clip();

    for (const lvl of levels) {
      const thresh = rxDoseGy * lvl.pct;
      ctx.strokeStyle = lvl.color;
      ctx.lineWidth = lvl.width;
      ctx.beginPath();
      let bestU = -Infinity, bestV = 0;

      for (let j = 0; j < gN; j++) {
        const v1 = vBot + (j / gN) * (vTop - vBot);
        const v2 = vBot + ((j + 1) / gN) * (vTop - vBot);
        for (let i = 0; i < gN; i++) {
          const u1 = -uSpan + (i / gN) * (2 * uSpan);
          const u2 = -uSpan + ((i + 1) / gN) * (2 * uSpan);
          const d1 = gridVals[j * (gN + 1) + i];
          const d2 = gridVals[j * (gN + 1) + i + 1];
          const d3 = gridVals[(j + 1) * (gN + 1) + i + 1];
          const d4 = gridVals[(j + 1) * (gN + 1) + i];

          const pts = [];
          const interp = (a, b, va, vb) => a + ((thresh - va) * (b - a)) / (vb - va);
          if ((d1 < thresh) !== (d2 < thresh)) pts.push([interp(u1, u2, d1, d2), v1]);
          if ((d2 < thresh) !== (d3 < thresh)) pts.push([u2, interp(v1, v2, d2, d3)]);
          if ((d3 < thresh) !== (d4 < thresh)) pts.push([interp(u2, u1, d3, d4), v2]);
          if ((d4 < thresh) !== (d1 < thresh)) pts.push([u1, interp(v2, v1, d4, d1)]);

          if (pts.length >= 2) {
            ctx.moveTo(toX(pts[0][0]), toY(pts[0][1]));
            ctx.lineTo(toX(pts[1][0]), toY(pts[1][1]));
            const inEye = pts[0][0] * pts[0][0] + pts[0][1] * pts[0][1] <= R_out * R_out;
            if (inEye && pts[0][0] > bestU && pts[0][1] < R_in - 0.5) {
              bestU = pts[0][0];
              bestV = pts[0][1];
            }
          }
        }
      }
      ctx.stroke();

      if (bestU > -Infinity) {
        const txt = isodoseUnit === 'gy' ? `${(rxDoseGy * lvl.pct).toFixed(0)} Gy` : `${Math.round(lvl.pct * 100)}%`;
        labelSpots.push({ u: bestU, v: bestV, x: toX(bestU) + 4, y: toY(bestV), text: txt, color: lvl.color });
      }
    }
    ctx.restore();
    } // end showSliceIsodose

    // 6. Plaque cross-section: COMS Gold Plaque OR Custom 3D-Printed BioMed Clear Resin Conformer
    if (showLayer('plaque', true)) {
      if (isCustomPlaque) {
        const cDef = getCustomPlaqueDef(doseField.customPlaqueId);
        // Effective half-width of the elliptical Custom Plaque along this slice's uAxis
        const semiA = cDef.outerMajorMm * 0.5;
        const semiB = cDef.outerMinorMm * 0.5;
        const uNorm = Math.hypot(uxDotX, uxDotY) || 1;
        const rOuterU = 1 / Math.hypot((uxDotX / uNorm) / semiA, (uxDotY / uNorm) / semiB);
        const rHoleU = cDef.corneaHoleDiamMm * 0.5;
        const vCenter = cDef.seatOffsetZMm;

        ctx.save();
        ctx.fillStyle = 'rgba(186, 230, 253, 0.72)';
        ctx.strokeStyle = '#0284c7';
        ctx.lineWidth = 1.4;
        ctx.lineJoin = 'round';

        if (cDef.sliceContoursStl) {
          // Smooth continuous CAD-accurate envelope contour (tracks major vs minor axis automatically at any rotation)
          const alongMajor = Math.abs(uxDotX) >= Math.abs(uxDotY);
          const contours = alongMajor ? cDef.sliceContoursStl.transverse : cDef.sliceContoursStl.meridional;
          for (const sgn of [-1, 1]) {
            for (const poly of contours) {
              ctx.beginPath();
              poly.forEach(([rhoStl, zStl], idx) => {
                const u = sgn * rhoStl;
                const v = zStl + vCenter;
                if (idx === 0) ctx.moveTo(toX(u), toY(v));
                else ctx.lineTo(toX(u), toY(v));
              });
              ctx.closePath();
              ctx.fill();
              ctx.stroke();
            }
          }
        } else {
          const rInS = cDef.innerRadiusStlMm;
          const rOutS = cDef.outerRadiusStlMm;
          const rMid = 0.5 * (rInS + rOutS);
          const rCap = 0.5 * (rOutS - rInS); // ~0.94 mm rounded fillet radius matching 3D-printed Conformer rim

          // Place rounded end-cap centers on rMid so inner rim starts at rHoleU and outer rim ends at rOuterU
          const thIn = Math.asin(Math.min(0.92, (rHoleU + rCap * 0.85) / rMid));
          const thOut = Math.asin(Math.min(0.95, Math.max(thIn + 0.08, (rOuterU - rCap * 0.85) / rMid)));

          // Draw left & right smoothly rounded resin ring cross-section lobes flanking the open cornea
          for (const sgn of [-1, 1]) {
            ctx.beginPath();
            const nArc = 18;
            const nCap = 12;

            // 1. Inner concave arc (rInS) from thIn -> thOut
            for (let i = 0; i <= nArc; i++) {
              const th = thIn + (thOut - thIn) * (i / nArc);
              const u = sgn * rInS * Math.sin(th);
              const v = vCenter + rInS * Math.cos(th);
              if (i === 0) ctx.moveTo(toX(u), toY(v));
              else ctx.lineTo(toX(u), toY(v));
            }

            // 2. Smooth semicircular outer rim fillet around (rMid, thOut)
            const uOutC = sgn * rMid * Math.sin(thOut);
            const vOutC = vCenter + rMid * Math.cos(thOut);
            const rxO = sgn * Math.sin(thOut), ryO = Math.cos(thOut);
            const txO = sgn * Math.cos(thOut), tyO = -Math.sin(thOut);
            for (let i = 1; i <= nCap; i++) {
              const a = (i / nCap) * Math.PI;
              const u = uOutC + rCap * (-Math.cos(a) * rxO + Math.sin(a) * txO);
              const v = vOutC + rCap * (-Math.cos(a) * ryO + Math.sin(a) * tyO);
              ctx.lineTo(toX(u), toY(v));
            }

            // 3. Outer convex arc (rOutS) from thOut -> thIn
            for (let i = 1; i <= nArc; i++) {
              const th = thOut - (thOut - thIn) * (i / nArc);
              const u = sgn * rOutS * Math.sin(th);
              const v = vCenter + rOutS * Math.cos(th);
              ctx.lineTo(toX(u), toY(v));
            }

            // 4. Smooth semicircular inner corneal-opening rim fillet around (rMid, thIn)
            const uInC = sgn * rMid * Math.sin(thIn);
            const vInC = vCenter + rMid * Math.cos(thIn);
            const rxI = sgn * Math.sin(thIn), ryI = Math.cos(thIn);
            const txI = -sgn * Math.cos(thIn), tyI = Math.sin(thIn);
            for (let i = 1; i < nCap; i++) {
              const a = (i / nCap) * Math.PI;
              const u = uInC + rCap * (Math.cos(a) * rxI + Math.sin(a) * txI);
              const v = vInC + rCap * (Math.cos(a) * ryI + Math.sin(a) * tyI);
              ctx.lineTo(toX(u), toY(v));
            }

            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();
      } else {
      const halfIn = Math.min(plaqueSize * 0.5, R_out - 0.65);
      const halfOut = Math.min(halfIn + 0.5, R_out - 0.15);
      const rBackIn = R_out + 2.25;
      const rBackOut = R_out + 2.75;

      // Translucent Silastic insert inside the gold lip
      const angSclIn = Math.asin(halfIn / R_out);
      const angBackIn = Math.asin(halfIn / rBackIn);
      ctx.save();
      ctx.fillStyle = 'rgba(203, 213, 225, 0.45)';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(toX(0), toY(0), R_out * scale, -Math.PI / 2 - angSclIn, -Math.PI / 2 + angSclIn, false);
      ctx.lineTo(toX(halfIn), toY(Math.sqrt(rBackIn * rBackIn - halfIn * halfIn)));
      ctx.arc(toX(0), toY(0), rBackIn * scale, -Math.PI / 2 + angBackIn, -Math.PI / 2 - angBackIn, true);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Continuous 0.5 mm Gold-Alloy Backing + Raised Cylindrical Lip
      const angBackOut = Math.asin(halfOut / rBackOut);
      ctx.fillStyle = 'rgba(245, 197, 66, 0.85)';
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      // Outer dome from left corner to right corner
      ctx.arc(toX(0), toY(0), rBackOut * scale, -Math.PI / 2 - angBackOut, -Math.PI / 2 + angBackOut, false);
      // Right outer lip down to sclera, across 0.5 mm rim, up inner lip
      ctx.lineTo(toX(halfOut), toY(Math.sqrt(R_out * R_out - halfOut * halfOut)));
      ctx.lineTo(toX(halfIn), toY(Math.sqrt(R_out * R_out - halfIn * halfIn)));
      ctx.lineTo(toX(halfIn), toY(Math.sqrt(rBackIn * rBackIn - halfIn * halfIn)));
      // Inner dome from right to left
      ctx.arc(toX(0), toY(0), rBackIn * scale, -Math.PI / 2 + angBackIn, -Math.PI / 2 - angBackIn, true);
      // Left inner lip down to sclera, across 0.5 mm rim, up outer lip
      ctx.lineTo(toX(-halfIn), toY(Math.sqrt(R_out * R_out - halfIn * halfIn)));
      ctx.lineTo(toX(-halfOut), toY(Math.sqrt(R_out * R_out - halfOut * halfOut)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      }
    }

    // 6b. Detailed Conjunctival Target Anatomy (semi-transparent thick bands wrapping around Conformer when Eyelid is ON)
    //     - Yellow : Bulbar conjunctiva (Limbus -> outer sclera under Conformer)
    //     - Rose   : Conjunctival fornix (U-turn cul-de-sac wrapping around outer rim of Conformer)
    //     - Green  : Palpebral conjunctiva (inner eyelid lining over Conformer -> lid margin in front of Cornea)
    if (showEyelid && showLayer('plaque', true)) {
      const cDef = getCustomPlaqueDef(doseField.customPlaqueId);
      const is2025 = cDef.id === 'conformer2025';
      const vOff = cDef.seatOffsetZMm;
      const bandW = Math.max(3.6, Math.min(6.0, 0.42 * scale));

      // Smooth quadratic midpoint spline for silky-smooth anatomical bands
      const drawBand = (ptsUV, strokeStyle) => {
        if (ptsUV.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(toX(ptsUV[0][0]), toY(ptsUV[0][1]));
        if (ptsUV.length === 2) {
          ctx.lineTo(toX(ptsUV[1][0]), toY(ptsUV[1][1]));
        } else {
          for (let i = 1; i < ptsUV.length - 1; i++) {
            const mx = 0.5 * (ptsUV[i][0] + ptsUV[i + 1][0]);
            const my = 0.5 * (ptsUV[i][1] + ptsUV[i + 1][1]);
            ctx.quadraticCurveTo(toX(ptsUV[i][0]), toY(ptsUV[i][1]), toX(mx), toY(my));
          }
          const last = ptsUV[ptsUV.length - 1];
          ctx.lineTo(toX(last[0]), toY(last[1]));
        }
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = bandW;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      };

      ctx.save();
      for (const sgn of [-1, 1]) {
        if (is2025) {
          // Conformer2025 (flared 2-row): follows exact OUTER perimeter of the STL contour (zero overlap inside resin!)
          const alongMajor = Math.abs(uxDotX) >= Math.abs(uxDotY);
          const rimCx = alongMajor ? 13.02 : 12.02;
          const rimCy = alongMajor ? 6.45 : 6.70;
          const rimR = 1.05;
          // Yellow: Bulbar conjunctiva hugging inner concave sclera surface
          const bulbarPts = [
            [sgn * 6.0, 10.39], [sgn * 7.2, 9.58], [sgn * 8.4, 8.55], [sgn * 9.5, 7.30],
            [sgn * 10.8, 6.20], [sgn * (rimCx - 0.35), rimCy - rimR * 0.96]
          ];
          // Rose: Conjunctival fornix smoothly hugging ONLY the outer rounded rim (-105 deg -> +72 deg, strictly outside!)
          const fornixPts = [];
          for (let i = 0; i <= 14; i++) {
            const a = (-105 + (177 * i) / 14) * DEG2RAD;
            fornixPts.push([sgn * (rimCx + rimR * Math.cos(a)), rimCy + rimR * Math.sin(a)]);
          }
          const fEnd = fornixPts[fornixPts.length - 1];
          // Green: Palpebral conjunctiva gliding strictly along the OUTSIDE of the conical dome -> over Cornea apex
          const palpebralPts = alongMajor
            ? [
                fEnd, [sgn * 12.40, 7.82], [sgn * 11.45, 8.55], [sgn * 10.55, 9.35],
                [sgn * 9.60, 10.25], [sgn * 8.60, 11.15], [sgn * 7.65, 11.78],
                [sgn * 5.60, 12.60], [sgn * 3.00, 13.28], [sgn * 0.30, 13.52]
              ]
            : [
                fEnd, [sgn * 11.65, 8.20], [sgn * 10.85, 9.00], [sgn * 10.00, 9.88],
                [sgn * 9.05, 10.78], [sgn * 8.05, 11.55], [sgn * 7.40, 11.82],
                [sgn * 5.60, 12.60], [sgn * 3.00, 13.28], [sgn * 0.30, 13.52]
              ];
          drawBand(bulbarPts, 'rgba(234, 179, 8, 0.56)');      // Yellow: Bulbar conjunctiva
          drawBand(fornixPts, 'rgba(225, 29, 72, 0.52)');      // Rose/Red: Conjunctival fornix
          drawBand(palpebralPts, 'rgba(16, 185, 129, 0.52)');  // Green: Palpebral conjunctiva
        } else {
          // Conformer2022 (spherical 1-row): hugs R_in=14.12 -> rounded outer rim -> R_out=16.0 -> cornea apex
          const semiA = cDef.outerMajorMm * 0.5;
          const semiB = cDef.outerMinorMm * 0.5;
          const uNorm = Math.hypot(uxDotX, uxDotY) || 1;
          const rOuterU = 1 / Math.hypot((uxDotX / uNorm) / semiA, (uxDotY / uNorm) / semiB);
          const rIn = cDef.innerRadiusStlMm;
          const rOut = cDef.outerRadiusStlMm;
          const rMid = 0.5 * (rIn + rOut);
          const rCap = 0.5 * (rOut - rIn) + 0.22;
          const thStart = Math.asin(Math.min(0.92, 6.1 / rIn));
          const thFornixStart = Math.asin(Math.min(0.94, (rOuterU - 1.4) / rIn));
          const thOut = Math.asin(Math.min(0.95, (rOuterU - 0.85) / rMid));

          const bulbarPts = [];
          for (let i = 0; i <= 10; i++) {
            const th = thStart + (thFornixStart - thStart) * (i / 10);
            bulbarPts.push([sgn * (rIn - 0.12) * Math.sin(th), vOff + (rIn - 0.12) * Math.cos(th)]);
          }
          const fornixPts = [bulbarPts[bulbarPts.length - 1]];
          const uC = sgn * rMid * Math.sin(thOut), vC = vOff + rMid * Math.cos(thOut);
          const rxO = sgn * Math.sin(thOut), ryO = Math.cos(thOut);
          const txO = sgn * Math.cos(thOut), tyO = -Math.sin(thOut);
          for (let i = 0; i <= 10; i++) {
            const a = (i / 10) * Math.PI;
            fornixPts.push([
              uC + rCap * (-Math.cos(a) * rxO + Math.sin(a) * txO),
              vC + rCap * (-Math.cos(a) * ryO + Math.sin(a) * tyO)
            ]);
          }
          const palpebralPts = [fornixPts[fornixPts.length - 1]];
          const thInOut = Math.asin(Math.min(0.92, 7.6 / rOut));
          for (let i = 1; i <= 10; i++) {
            const th = thOut - (thOut - thInOut) * (i / 10);
            palpebralPts.push([sgn * (rOut + 0.18) * Math.sin(th), vOff + (rOut + 0.18) * Math.cos(th)]);
          }
          // Smooth bridge over anterior cornea to closed lid margin at u = 0
          palpebralPts.push([sgn * 5.2, 12.95], [sgn * 2.6, 13.42], [sgn * 0.3, 13.55]);

          drawBand(bulbarPts, 'rgba(234, 179, 8, 0.56)');      // Yellow: Bulbar conjunctiva
          drawBand(fornixPts, 'rgba(225, 29, 72, 0.50)');      // Rose/Red: Conjunctival fornix
          drawBand(palpebralPts, 'rgba(16, 185, 129, 0.52)');  // Green: Palpebral conjunctiva
        }
      }
      ctx.restore();
    }

    // True 2D Cutting-Plane Cutout Boundaries for I-125 Seeds (only seeds physically intersected by this plane!)
    if (showLayer('seeds', true) && doseField) {
      const seedR = 0.40; // IsoAid IAI-125A outer titanium capsule radius (0.8 mm OD)
      const seedHalfL = 2.25; // 4.5 mm overall capsule length

      ctx.save();
      ctx.fillStyle = 'rgba(224, 242, 254, 0.72)';
      ctx.strokeStyle = '#0369a1';
      ctx.lineWidth = 1.5;

      for (const s of doseField.activeSeeds) {
        const cw = plaqueLocalToWorld(s.x, s.y, s.z, plaqueFrame);
        // Seed unit axis in world space
        const uw = {
          x: s.ux * plaqueFrame.xAxis.x + s.uy * plaqueFrame.yAxis.x + s.uz * plaqueFrame.zAxis.x,
          y: s.ux * plaqueFrame.xAxis.y + s.uy * plaqueFrame.yAxis.y + s.uz * plaqueFrame.zAxis.y,
          z: s.ux * plaqueFrame.xAxis.z + s.uy * plaqueFrame.yAxis.z + s.uz * plaqueFrame.zAxis.z
        };
        const p0 = { x: cw.x - seedHalfL * uw.x, y: cw.y - seedHalfL * uw.y, z: cw.z - seedHalfL * uw.z };
        const p1 = { x: cw.x + seedHalfL * uw.x, y: cw.y + seedHalfL * uw.y, z: cw.z + seedHalfL * uw.z };
        const d0 = p0.x * nPlane.x + p0.y * nPlane.y + p0.z * nPlane.z;
        const d1 = p1.x * nPlane.x + p1.y * nPlane.y + p1.z * nPlane.z;

        // Case A: Seed lies almost parallel & within capsule radius of the meridional plane (longitudinal cut)
        if (Math.abs(d0) <= seedR + 0.12 && Math.abs(d1) <= seedR + 0.12) {
          const uv0 = projUV(p0);
          const uv1 = projUV(p1);
          const x0 = toX(uv0.u), y0 = toY(uv0.v);
          const x1 = toX(uv1.u), y1 = toY(uv1.v);
          const ang = Math.atan2(y1 - y0, x1 - x0);
          const lenPx = Math.hypot(x1 - x0, y1 - y0);
          const radPx = Math.max(2.2, seedR * scale);
          ctx.save();
          ctx.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5);
          ctx.rotate(ang);
          ctx.beginPath();
          ctx.roundRect(-lenPx * 0.5, -radPx, lenPx, radPx * 2, radPx);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
          continue;
        }

        // Case B: Seed crosses the meridional plane (transverse / oblique elliptical cross-section)
        if ((d0 <= seedR && d1 >= -seedR) || (d1 <= seedR && d0 >= -seedR)) {
          const denom = d1 - d0;
          if (Math.abs(denom) < 1e-6) continue;
          const t = Math.max(0, Math.min(1, -d0 / denom));
          const pint = {
            x: p0.x + t * (p1.x - p0.x),
            y: p0.y + t * (p1.y - p0.y),
            z: p0.z + t * (p1.z - p0.z)
          };
          const distCenter = Math.abs(pint.x * nPlane.x + pint.y * nPlane.y + pint.z * nPlane.z);
          if (distCenter > seedR + 0.05) continue;

          const uv = projUV(pint);
          const cosInc = Math.max(0.22, Math.abs(uw.x * nPlane.x + uw.y * nPlane.y + uw.z * nPlane.z));
          const rMinor = Math.max(2.2, seedR * scale);
          const rMajor = Math.min(seedHalfL * scale, rMinor / cosInc);
          const uAxisComp = uw.x * uAxis.x + uw.y * uAxis.y + uw.z * uAxis.z;
          const vAxisComp = uw.x * nAxis.x + uw.y * nAxis.y + uw.z * nAxis.z;
          const ellAng = Math.atan2(-vAxisComp, uAxisComp);

          ctx.beginPath();
          ctx.ellipse(toX(uv.u), toY(uv.v), rMajor, rMinor, ellAng, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Draw non-overlapping right-flank isodose labels IN FRONT of plaque & nudged clear of the right gold lip
    const plaqueHalfOut = Math.min(Math.min(plaqueSize * 0.5, R_out - 0.65) + 0.5, R_out - 0.15);
    const plaqueLipBottomY = toY(Math.sqrt(Math.max(1, R_out * R_out - plaqueHalfOut * plaqueHalfOut)));
    const plaqueOuterRightX = toX(plaqueHalfOut) + 5;
    labelSpots.sort((a, b) => a.y - b.y);
    let lastY = -999;
    ctx.save();
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    for (const lb of labelSpots) {
      const yPos = Math.max(lb.y, lastY + 12);
      lastY = yPos;
      const xPos = (showLayer('plaque', true) && yPos <= plaqueLipBottomY + 8)
        ? Math.max(lb.x, plaqueOuterRightX)
        : lb.x;
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      const tw = ctx.measureText(lb.text).width;
      ctx.fillRect(xPos - 2, yPos - 9, tw + 4, 11);
      ctx.fillStyle = lb.color;
      ctx.fillText(lb.text, xPos, yPos);
    }
    ctx.restore();

    // 7. Central Axis dashed line (Inner Sclera v = 11 -> Opposite Retina v = -11)
    ctx.save();
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(toX(0), toY(R_in));
    ctx.lineTo(toX(0), toY(-R_in));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // 8. Optional Color-Coded COMS Central-Axis Reference Points + Top-Left Legend (unified 11px font)
    if (showComsPoints) {
      ctx.save();
      for (const pt of comsDrawPts) {
        // In Custom Conformer mode, Rx point sits under the peripheral ring (drawn in Step 9), not on the empty cornea axis
        if (isCustomPlaque && pt.id === 'rx') continue;
        const py = toY(R_in - pt.zMm);
        const px = toX(0);
        const isRx = pt.id === 'rx';
        ctx.beginPath();
        ctx.arc(px, py, isRx ? 4.4 : 3.6, 0, Math.PI * 2);
        ctx.fillStyle = pt.color;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.restore();
    }

    if (hasAnyLegend) {
      ctx.save();
      const legX = 8;
      const legY = 8;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(legX, legY, legW, legH, 7);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let curY = legY + legPadY;

      if (showComsPoints) {
        ctx.font = `600 ${legFontSize}px 'Segoe UI', system-ui, sans-serif`;
        comsDrawPts.forEach((pt) => {
          const cyItem = curY + legLineH * 0.5;
          ctx.beginPath();
          ctx.arc(legX + legPadX + legDotR, cyItem, legDotR, 0, Math.PI * 2);
          ctx.fillStyle = pt.color;
          ctx.fill();
          ctx.fillStyle = pt.id === 'rx' ? '#991b1b' : '#334155';
          ctx.fillText(pt.shortName, legX + legPadX + legDotR * 2 + 5, cyItem + 0.5);
          curY += legLineH;
        });
      }

      if (conjLegItems.length > 0) {
        if (showComsPoints) {
          curY += 3;
          ctx.strokeStyle = 'rgba(203, 213, 225, 0.9)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(legX + legPadX, curY);
          ctx.lineTo(legX + legW - legPadX, curY);
          ctx.stroke();
          curY += 3;
        }
        ctx.font = `700 ${legHdrSize}px 'Segoe UI', system-ui, sans-serif`;
        ctx.fillStyle = '#64748b';
        ctx.fillText('CONJUNCTIVA', legX + legPadX, curY + legHdrH * 0.5);
        curY += legHdrH;

        ctx.font = `600 ${legFontSize}px 'Segoe UI', system-ui, sans-serif`;
        conjLegItems.forEach((cj) => {
          const cyItem = curY + legLineH * 0.5;
          ctx.beginPath();
          ctx.arc(legX + legPadX + legDotR, cyItem, legDotR, 0, Math.PI * 2);
          ctx.fillStyle = cj.color;
          ctx.fill();
          ctx.fillStyle = '#334155';
          ctx.fillText(cj.label, legX + legPadX + legDotR * 2 + 5, cyItem + 0.5);
          curY += legLineH;
        });
      }
      ctx.restore();
    }

    // 9. Topmost Layer: Rx Depth Double-Headed Arrow (↕) & "Rx X.X mm" Label (black with white outline)
    if (isCustomPlaque) {
      // Show Ring Rx point ONLY on the slice plane that contains the selected clock target
      // (3:00 / 9:00 -> Transverse horizontal slice; 12:00 / 6:00 -> Meridional vertical slice; Active Avg -> both)
      const rxTarget = params.customRxTarget || '3:00';
      const isHorizTarget = rxTarget === '3:00' || rxTarget === '9:00' || rxTarget === 'horizontal';
      const isVertTarget = rxTarget === '12:00' || rxTarget === '6:00' || rxTarget === 'vertical';
      const isAvgTarget = rxTarget === 'ring_avg';
      const showOnThisSlice = isAvgTarget || (isTransverse ? isHorizTarget : isVertTarget);

      if (showOnThisSlice) {
        const cDef = getCustomPlaqueDef(doseField.customPlaqueId);
        const rInS = cDef.innerRadiusStlMm;
        const vCenter = cDef.seatOffsetZMm;
        const th = isTransverse
          ? (cDef.rxThetaHorizRad || Math.asin(Math.min(0.95, 10.55 / cDef.seedRadiusStlMm)))
          : (cDef.rxThetaVertRad || Math.asin(Math.min(0.95, 9.15 / cDef.seedRadiusStlMm)));

        const rxSlotIdSet = new Set(
          (Array.isArray(params.customRxPoints) && params.customRxPoints.length > 0)
            ? params.customRxPoints.map((p) => p.slotId).filter(Boolean)
            : (doseField.activeSeeds || []).map((s) => s.id)
        );
        const xDot = plaqueFrame.xAxis.x * uAxis.x + plaqueFrame.xAxis.y * uAxis.y + plaqueFrame.xAxis.z * uAxis.z;
        const yDot = plaqueFrame.yAxis.x * uAxis.x + plaqueFrame.yAxis.y * uAxis.y + plaqueFrame.yAxis.z * uAxis.z;
        const posSgn = isTransverse ? (xDot >= 0 ? 1 : -1) : (yDot >= 0 ? 1 : -1);

        // Determine which side(s) of this slice should display an Rx marker
        const cardIds = cDef.cardinalSlotIds || { '3:00': 4, '9:00': 10, '12:00': 1, '6:00': 7 };
        const sidesToDraw = [];
        if (isAvgTarget) {
          const posActive = isTransverse ? rxSlotIdSet.has(cardIds['3:00']) : rxSlotIdSet.has(cardIds['12:00']);
          const negActive = isTransverse ? rxSlotIdSet.has(cardIds['9:00']) : rxSlotIdSet.has(cardIds['6:00']);
          if (posActive) sidesToDraw.push({ sgnU: posSgn, withLabel: true });
          if (negActive) sidesToDraw.push({ sgnU: -posSgn, withLabel: !posActive });
        } else {
          const sgnU = isTransverse
            ? (rxTarget === '9:00' ? -posSgn : posSgn)
            : (rxTarget === '6:00' ? -posSgn : posSgn);
          sidesToDraw.push({ sgnU, withLabel: true });
        }

        for (const side of sidesToDraw) {
          const sgnU = side.sgnU;
          const uSurf = sgnU * rInS * Math.sin(th);
          const vSurf = vCenter + rInS * Math.cos(th);
          const rRx = Math.max(2.0, rInS - rxDepthMm);
          const uRx = sgnU * rRx * Math.sin(th);
          const vRx = vCenter + rRx * Math.cos(th);

          const x0 = toX(uSurf), y0 = toY(vSurf);
          const x1 = toX(uRx), y1 = toY(vRx);
          const dx = x1 - x0, dy = y1 - y0;
          const dist = Math.hypot(dx, dy) || 1;
          const ux = dx / dist, uy = dy / dist;
          const px = -uy, py = ux;
          const ah = Math.max(3.2, Math.min(5.2, dist * 0.35));
          const aw = ah * 0.72;

          const drawRadArrow = () => {
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            if (dist >= 6) {
              ctx.moveTo(x0 + ux * ah + px * aw, y0 + uy * ah + py * aw);
              ctx.lineTo(x0, y0);
              ctx.lineTo(x0 + ux * ah - px * aw, y0 + uy * ah - py * aw);
              ctx.moveTo(x1 - ux * ah + px * aw, y1 - uy * ah + py * aw);
              ctx.lineTo(x1, y1);
              ctx.lineTo(x1 - ux * ah - px * aw, y1 - uy * ah - py * aw);
            }
          };

          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 4.2;
          drawRadArrow();
          ctx.stroke();
          ctx.strokeStyle = '#000000';
          ctx.lineWidth = 1.65;
          drawRadArrow();
          ctx.stroke();

          // Red Rx target dot
          ctx.beginPath();
          ctx.arc(x1, y1, 4.4, 0, Math.PI * 2);
          ctx.fillStyle = COMS_RX_POINT_COLOR;
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.4;
          ctx.stroke();

          if (side.withLabel) {
            const rxLabel = `Rx ${rxDepthMm.toFixed(1)} mm`;
            const lx = sgnU >= 0 ? x1 - 7 : x1 + 7;
            const ly = y1 + 11;
            ctx.font = 'bold 11px system-ui, sans-serif';
            ctx.textAlign = sgnU >= 0 ? 'right' : 'left';
            ctx.textBaseline = 'middle';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 3.6;
            ctx.miterLimit = 2;
            ctx.strokeText(rxLabel, lx, ly);
            ctx.fillStyle = '#000000';
            ctx.fillText(rxLabel, lx, ly);
          }
          ctx.restore();
        }
      }
    } else {
      const xAxisPx = toX(0);
      const yScl = toY(R_in);
      const yRx = toY(R_in - rxDepthMm);
      const totalSpan = Math.abs(yRx - yScl);
      const padTop = showComsPoints ? Math.min(3.8, totalSpan * 0.16) : 0.5;
      const padBot = showComsPoints ? Math.min(4.6, totalSpan * 0.18) : 0.5;
      const ay0 = yScl + padTop;
      const ay1 = yRx - padBot;
      const arrowSpan = Math.max(0, ay1 - ay0);
      const ahLen = Math.max(2.8, Math.min(5.2, arrowSpan * 0.34));
      const ahHalfW = Math.max(2.2, Math.min(3.8, ahLen * 0.72));

      const drawDoubleArrowPath = () => {
        ctx.beginPath();
        // Vertical shaft
        ctx.moveTo(xAxisPx, ay0);
        ctx.lineTo(xAxisPx, ay1);
        if (arrowSpan >= 5.5) {
          // Upper arrowhead (pointing up toward Inner Sclera)
          ctx.moveTo(xAxisPx - ahHalfW, ay0 + ahLen);
          ctx.lineTo(xAxisPx, ay0);
          ctx.lineTo(xAxisPx + ahHalfW, ay0 + ahLen);
          // Lower arrowhead (pointing down toward Rx point)
          ctx.moveTo(xAxisPx - ahHalfW, ay1 - ahLen);
          ctx.lineTo(xAxisPx, ay1);
          ctx.lineTo(xAxisPx + ahHalfW, ay1 - ahLen);
        }
      };

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // White halo behind double-headed arrow
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4.2;
      drawDoubleArrowPath();
      ctx.stroke();

      // Crisp black double-headed arrow on top
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1.65;
      drawDoubleArrowPath();
      ctx.stroke();

      // Rx label (black text with crisp white outline on topmost layer)
      const rxLabel = `Rx ${rxDepthMm.toFixed(1)} mm`;
      const labelX = xAxisPx - 7;
      const labelY = (yScl + yRx) * 0.5;
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3.6;
      ctx.miterLimit = 2;
      ctx.strokeText(rxLabel, labelX, labelY);
      ctx.fillStyle = '#000000';
      ctx.fillText(rxLabel, labelX, labelY);
      ctx.restore();
    }

    // 10. Non-intrusive millimeter grid tick labels (bottom & left edges) + bottom-right scale bar (UI & PDF)
    {
      ctx.save();
      const tickFontPx = isPdf ? 8.0 : 8.5;
      ctx.font = `500 ${tickFontPx}px system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(100, 116, 139, 0.78)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = 0.8;

      const scaleBarMm = gridStepMm; // 5 mm (default) or 2 mm (zoomed in)
      const scaleBarPx = scaleBarMm * scale;
      const barRight = w - 10;
      const barLeft = barRight - scaleBarPx;
      const barY = h - 7;
      const bottomMaxX = Math.min(w - 16, barLeft - 14);
      const bottomMinX = 24;
      const leftMinY = hasAnyLegend ? (8 + legH + 10) : 12;
      const leftMaxY = h - 18;

      // Bottom horizontal ruler ticks (u in mm, 0 = central axis)
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      for (let ug = Math.floor(uMin / gridStepMm) * gridStepMm; ug <= uMax; ug += gridStepMm) {
        const px = toX(ug);
        if (px < bottomMinX || px > bottomMaxX) continue;
        ctx.beginPath();
        ctx.moveTo(px, h);
        ctx.lineTo(px, h - 3);
        ctx.stroke();
        ctx.fillText(`${Math.round(ug)}`, px, h - 3.5);
      }

      // Left vertical ruler ticks (v in mm, 0 = eye center)
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let vg = Math.floor(vMin / gridStepMm) * gridStepMm; vg <= vMax; vg += gridStepMm) {
        const py = toY(vg);
        if (py < leftMinY || py > leftMaxY) continue;
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(3, py);
        ctx.stroke();
        ctx.fillText(`${Math.round(vg)}`, 4.5, py);
      }

      // Compact bottom-right scale bar & grid pitch indicator (e.g. "5 mm/grid")
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.80)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(barLeft, barY - 2.5);
      ctx.lineTo(barLeft, barY);
      ctx.lineTo(barRight, barY);
      ctx.lineTo(barRight, barY - 2.5);
      ctx.stroke();

      ctx.fillStyle = 'rgba(71, 85, 105, 0.85)';
      ctx.font = `600 ${tickFontPx}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${scaleBarMm} mm`, (barLeft + barRight) * 0.5, barY - 2.5);
      ctx.restore();
    }

    // On-canvas zoom hint (only when standalone; unified card renders shared footer bar)
    if (!params.forPdf && showLegendBox) {
      ctx.fillStyle = '#64748b';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`Zoom ${this.zoom.toFixed(1)}x · Wheel zoom · Left-drag pan · Dbl-click reset`, 8, h - 7);
    }
  }
}

/**
 * 4. Cumulative DVH Chart Canvas
 */
export class DvhChartCanvas {
  constructor(canvas) {
    this.canvas = canvas;
  }

  render({ results, dvhMaxGy, nBins, rxDoseGy }) {
    const { ctx, w, h } = prepareCanvas(this.canvas);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 52, r: 16, t: 18, b: 32 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const toX = (gy) => pad.l + (gy / dvhMaxGy) * pw;
    const toY = (pct) => pad.t + ((100 - pct) / 100) * ph;

    // Grid
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let p = 0; p <= 100; p += 20) {
      const y = toY(p);
      ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y);
    }
    const stepGy = dvhMaxGy <= 150 ? 25 : 50;
    for (let g = 0; g <= dvhMaxGy; g += stepGy) {
      const x = toX(g);
      ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph);
    }
    ctx.stroke();

    // Axes
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    // Rx vertical reference line
    if (rxDoseGy > 0 && rxDoseGy <= dvhMaxGy) {
      const xRx = toX(rxDoseGy);
      ctx.save();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xRx, pad.t); ctx.lineTo(xRx, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#dc2626';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`Rx ${rxDoseGy.toFixed(0)} Gy`, xRx, pad.t - 4);
    }

    // Curves
    for (const r of results) {
      if (r.id === 'sclera') continue; // Sclera peaks at 300-400 Gy; omit from DVH clutter or keep optional
      ctx.save();
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.isTarget ? 2.5 : 1.5;
      ctx.beginPath();
      for (let b = 0; b <= nBins; b++) {
        const gy = (b / nBins) * dvhMaxGy;
        const x = toX(gy);
        const y = toY(r.dvhCurve[b]);
        if (b === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Labels
    ctx.fillStyle = '#475569';
    ctx.font = '10.5px system-ui, sans-serif';
    ctx.textAlign = 'right';
    for (let p = 0; p <= 100; p += 20) {
      ctx.fillText(`${p}%`, pad.l - 5, toY(p) + 3.5);
    }
    ctx.textAlign = 'center';
    for (let g = 0; g <= dvhMaxGy; g += stepGy) {
      ctx.fillText(`${g}`, toX(g), pad.t + ph + 14);
    }
    ctx.fillStyle = '#334155';
    ctx.font = 'bold 10.5px system-ui, sans-serif';
    ctx.fillText('Dose (Gy)', pad.l + pw * 0.5, h - 5);

    // Rotated Y-axis label: Volume (%)
    ctx.save();
    ctx.translate(13, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Volume (%)', 0, 0);
    ctx.restore();

    // Compact legend top-right
    const legendItems = results.filter((r) => r.id !== 'sclera');
    let ly = pad.t + 10;
    ctx.textAlign = 'right';
    ctx.font = '600 9.5px system-ui, sans-serif';
    for (const item of legendItems) {
      const label = item.name.split(' (')[0];
      ctx.fillStyle = item.color;
      ctx.fillRect(pad.l + pw - 8, ly - 5, 7, 3);
      ctx.fillStyle = '#334155';
      ctx.fillText(label, pad.l + pw - 12, ly);
      ly += 12;
    }
  }
}

/**
 * 5. Central-Axis Depth-Dose Curve (TG-43 Water vs TG-129 Heterogeneous)
 */
export class PddChartCanvas {
  constructor(canvas) {
    this.canvas = canvas;
  }

  render({ pddCurve, rxDepthMm, rxDoseGy, medium, isCustom = false }) {
    const { ctx, w, h } = prepareCanvas(this.canvas);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 16, t: 18, b: 32 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const maxZ = 22.0;
    const isHetOnly = !isCustom && medium === 'tg129_het';
    let peakDose = rxDoseGy * 1.15;
    for (const pt of pddCurve) {
      if (!isHetOnly && pt.tg43Gy > peakDose) peakDose = pt.tg43Gy;
      if (!isCustom && pt.hetGy > peakDose) peakDose = pt.hetGy;
    }
    const niceSteps = [10, 20, 25, 50, 100, 200, 250, 500, 1000];
    const rawStep = (peakDose * 1.08) / 6;
    const yStep = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep / 500) * 500;
    const yMax = Math.max(yStep * 2, Math.ceil((peakDose * 1.08) / yStep) * yStep);

    const toX = (z) => pad.l + (z / maxZ) * pw;
    const toY = (d) => pad.t + (1 - Math.min(1, d / yMax)) * ph;

    // Grid
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let z = 0; z <= 22; z += 5) {
      const x = toX(z);
      ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph);
    }
    for (let d = 0; d <= yMax; d += yStep) {
      const y = toY(d);
      ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y);
    }
    ctx.stroke();

    // Axes
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    // Rx depth & dose crosshairs
    const xRx = toX(rxDepthMm);
    const yRx = toY(rxDoseGy);
    ctx.save();
    ctx.strokeStyle = 'rgba(220, 38, 38, 0.55)';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(xRx, pad.t); ctx.lineTo(xRx, pad.t + ph);
    ctx.moveTo(pad.l, yRx); ctx.lineTo(pad.l + pw, yRx);
    ctx.stroke();
    ctx.restore();

    // TG-43 Water curve (hidden when Heterogeneity-Corrected mode is active)
    if (!isHetOnly) {
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      pddCurve.forEach((pt, idx) => {
        const x = toX(pt.zMm), y = toY(pt.tg43Gy);
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // TG-129 Heterogeneous curve (COMS gold/Silastic only; N/A for BioMed Clear Resin custom applicators)
    if (!isCustom) {
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = isHetOnly ? 2.5 : 1.5;
      ctx.setLineDash(isHetOnly ? [] : [5, 3]);
      ctx.beginPath();
      pddCurve.forEach((pt, idx) => {
        const x = toX(pt.zMm), y = toY(pt.hetGy);
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Rx point dot
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(xRx, yRx, 4, 0, Math.PI * 2);
    ctx.fill();

    // Axis ticks & titles
    ctx.fillStyle = '#475569';
    ctx.font = '10.5px system-ui, sans-serif';
    ctx.textAlign = 'right';
    for (let d = 0; d <= yMax; d += yStep) {
      ctx.fillText(`${d}`, pad.l - 5, toY(d) + 3.5);
    }
    ctx.textAlign = 'center';
    for (let z = 0; z <= 20; z += 5) {
      ctx.fillText(`${z}`, toX(z), pad.t + ph + 14);
    }
    ctx.fillText('22', toX(22), pad.t + ph + 14);
    ctx.fillStyle = '#334155';
    ctx.font = 'bold 10.5px system-ui, sans-serif';
    ctx.fillText(
      isCustom ? 'Depth Inward Toward Eye Center (mm)' : 'Depth from Inner Sclera (mm)',
      pad.l + pw * 0.5,
      h - 5
    );

    // Rotated Y-axis label: Dose (Gy)
    ctx.save();
    ctx.translate(13, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Dose (Gy)', 0, 0);
    ctx.restore();

    // Legend
    ctx.textAlign = 'right';
    ctx.font = '600 10px system-ui, sans-serif';
    if (isCustom) {
      ctx.fillStyle = '#0284c7';
      ctx.fillText('— TG-43U1 (Water-Equivalent)', pad.l + pw - 4, pad.t + 12);
    } else if (isHetOnly) {
      ctx.fillStyle = '#d97706';
      ctx.fillText('— TG-129 Heterogeneity-Corrected (Au+Silastic)', pad.l + pw - 4, pad.t + 12);
    } else {
      ctx.fillStyle = '#0284c7';
      ctx.fillText('— TG-43U1', pad.l + pw - 4, pad.t + 12);
      ctx.fillStyle = '#d97706';
      ctx.fillText('--- EGSnrc Hetero (IAI-125A, Lee/Kim 2024)', pad.l + pw - 4, pad.t + 25);
    }
  }
}
