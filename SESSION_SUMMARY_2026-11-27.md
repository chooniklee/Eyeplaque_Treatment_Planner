# COMS Eye Plaque Treatment Planning System (Local Browser-Based) — Session Summary & Handoff

**Date**: 2026-11-27 (`Last updated 11/27/2026` in `index.html`)  
**Author**: Developed by Choonik Lee, PhD DABR  
**Workspace**: `G:\My Drive\Choonik UofM\Webapps (Gemini)\COMS EP WebTPS`  
**Status**: Fully functional zero-build local-browser clinical TPS (1000 px centered single-column UI) + 3-page Letter PDF report + 100% local UM Order Form PDF auto-parser.

---

## 1. Quick Start (Any Windows PC — Zero Node.js Required)
1. Double-click **`start_tps.bat`** in this folder.
   - Automatically uses `node serve.mjs 8095` if Node.js is installed, or falls back to built-in Windows PowerShell `.NET HttpListener` (`serve.ps1`) on **`http://127.0.0.1:8095`**.
2. Drag & drop any **University of Michigan Eye Plaque Order Form PDF** (e.g., `EP Order form example.pdf`) anywhere onto the browser window to auto-parse and start planning, or click **Load Example** in the top bar.

---

## 2. Project File Structure

| File | Purpose |
|---|---|
| `index.html` | **Centered 1000 px single-column scrollable clinical sheet UI** (no emoji/dot icons, unnumbered bold `14.5px` section headers; PDF report keeps numbered sections):<br>• **Topbar**: `COMS Eye Plaque Treatment Planning System` / `Local Browser-Based (No PHI Transmitted) · IsoAid IAI-125A · AAPM TG-43U1 / TG-129` / `Developed by Choonik Lee, PhD DABR (Last updated 11/27/2026)` + `Load Example`, `Reset`, `PDF Report`<br>• **Intake Row**: Patient Information (`Name`, `MRN`) on **left** + Order Form PDF Drop Zone on **right**<br>• **Implant & Removal Schedule**: 3-column horizontal row with inline `(Mon)`/`(Fri)` day badges inside date boxes<br>• **Treatment Site, Tumor Size & COMS Plaque Selection** (merged): 2-column controls (with `-180°..+180°` centered `Plaque Rotation` slider and solid-blue active `Load All` button) + **side-by-side Retinal/Fundus Map & COMS Plaque Seed Loader**<br>• **Prescription (Depth & Dose)** & **Calculation Physics Model**: 2-column side-by-side cards<br>• **Seed Air-Kerma Strength Calculation (IsoAid IAI-125A)**: Prominent `24px` bold $S_K$ readout + `mCi/seed`, `Total U (mCi)`, and `Rx Dose · cGy/h · Active Seeds`<br>• **Side-by-Side 3D Eye Viewport & 2D Meridional Dose Cross-Section** (440 px tall, top-right maximize icon expands to 540 px full 1000 px width)<br>• **Tabbed Dosimetry Tables**: `COMS Central Axis Points` (default) · `3D Substructures` · `Seed Physics`<br>• **Side-by-Side Cumulative DVH & Central-Axis PDD** charts |
| `styles.css` | Light clinical theme, `max-width: 1000px` centered sheet, unified `22px` figure header buttons, top-right pinned Maximize/Restore icons, unified `11px` 3D/2D legend typography, prominent `.sk-hero-input`, solid-blue `#btnLoadAllSeeds.active` |
| `src/physics.js` | **IsoAid Advantage IAI-125A** TG-43U1 2D Line & 1D Point multi-seed engine ($\Lambda = 0.981\text{ cGy}\cdot\text{h}^{-1}\cdot\text{U}^{-1}$, $L = 0.30\text{ cm}$, $T_{1/2} = 59.43\text{ d}$, $1\text{ mCi} = 1.270\text{ U}$), COMS 10–22 mm Round/Notched seed coordinates (**PS** & **TG-129**), **TG-129 Heterogeneous** (Silastic + Modulay gold backing + lip collimation), Tri-mode solver (`Solve U/seed` · `Solve Hours` · `Solve Rx Gy`), color-coded `COMS_REF_POINTS` |
| `src/eyeModel.js` | Standard Gullstrand/COMS 3D eye (`R_out = 12.0 mm`, `R_in = 11.0 mm`, OD/OS nasal-temporal flip), true elliptical `W × L × H` choroidal melanoma dome, signed `-180°..+180°` `Aim Notch → ONH` rotation solver, 3D OAR substructure sampling & COMS/ABS LDR toxicity limits |
| `src/viewport3d.js` | `Three.js` 3D eye + **TG-129 Fig. 2 COMS gold shell** (0.5 mm spherical backing + 0.5 mm raised cylindrical gold lip down to outer sclera enclosing Silastic insert + 4 lugs for 10 mm / 6 lugs for 12–22 mm welded to lip), individual 3D IAI-125A seeds, **globe-clipped** asymmetric 3D isodose shells (`100%`, `50%`, `25%` Rx), `PerspectiveCamera.setViewOffset()` + `_fitDistance()` framing that automatically avoids the top-left layer legend & bottom legend (temporarily cleared during centered `800×720` PDF snapshot capture) |
| `src/charts.js` | 5 HiDPI 2D canvases (with `2x` offscreen PDF rendering):<br>1. `PlaqueLoaderCanvas` (seamless rounded-trapezoid suture lugs, 0.5 mm lip rim, click-to-toggle seed loading)<br>2. `FundusMapCanvas` (`Post \| Ant`, free continuous drag from `0.0 mm` Limbus to `31.63 mm` Macula, true 3D spherical tumor & plaque projection)<br>3. `MeridionalSliceCanvas` (`Gy` default / `%` toggle, curved Inner Sclera tumor base, **true 2D plane cutout boundaries** for intersected seeds only, **top-left unified `11px` COMS Pts legend** with automatic eye/plaque shift & scaling to avoid overlap, isodose labels rendered **in front of** and clear of the right gold plaque lip, wheel zoom / drag pan)<br>4. `DvhChartCanvas` (rotated `Volume (%)` Y-axis)<br>5. `PddChartCanvas` (TG-43 Water vs TG-129 Hetero, rotated `Dose (Gy)` Y-axis, **dynamic patient-specific Y-axis auto-scaling** with clean tick intervals) |
| `src/orderParser.js` | **100% local client-side** UM Eye Plaque Order Form PDF parser (`pdfjs-dist@4.8.69`). Reads AcroForm text widgets + selected radio buttons via `appearanceState (/AS)`, `pdf.getFieldObjects()`, and spatial visible-label priority (`LEFT (OS)` / `RIGHT (OD)` etc.). Returns `missingFields[]` for mandatory clinical verification alert |
| `src/app.js` | Main controller: state management, numeric validation for Tumor `W`, `L`, `Height`, ABS default `Rx Depth = Apex of Tumor` checkbox + legacy COMS 5 mm rule, inline `(Mon)`/`(Fri)` day-of-week sync, signed `+`/`-` rotation readout, live `Load All` active highlight toggle, simultaneous DVH + PDD rendering, full-window PDF drag-and-drop overlay + missing-field safety `alert()` |
| `src/pdfReport.js` | 3-page Letter clinical Pre-Treatment Planning PDF via `jspdf@2.5.2` UMD (100% local blob):<br>• **Page 1**: 1. Patient & Tumor Characteristics, 2. Prescription & Implant Schedule (with day-of-week & dynamic `Rx Depth (Apex of Tumor \| COMS 5 mm)`), 3. Plaque (`IsoAid IAI-125A`, `$S_K$` subscript `@ Implant`), 4. COMS Central-Axis Reference Point Doses (+ TG-129 vs TG-43 note), 5. White-background Sign-Off (`Dosimetrist`, `Physicist`, `Attending Physician`)<br>• **Page 2**: High-res 3D Eye+Plaque, Plaque Face, Fundus Map, 2D Meridional Slice (`Gy` labels)<br>• **Page 3**: 8. 3D Ocular Substructure Dosimetry (`Dmax`, `Dmean`, `D95`, `V100`, `LDR Ref` + literature citation footnote), 9. Cumulative DVH & Central-Axis PDD |
| `start_tps.bat`, `serve.ps1`, `serve.mjs` | Zero-Node Windows local HTTP launcher (port `8095`) |
| `test_physics.mjs` | Automated Node.js physics verification suite |

---

## 3. Key Clinical & Design Decisions Locked In
- **Source Scope**: Strictly **IsoAid Advantage IAI-125A** (no other radionuclides).
- **PHI Security & Branding**: Avoid "Web" in clinical titles; explicitly state **`Local Browser-Based (No PHI Transmitted)`**. 100% local browser execution (`file.arrayBuffer()` + `URL.createObjectURL(blob)`). Update `Last updated mm/dd/yyyy` in `index.html` whenever edits are made.
- **Layout**: Centered **`1000px` single-column scrollable sheet** (no full-width 3-panel splitters) so appearance is consistent across all hospital monitors and laptops.
- **Prescription Depth (ABS Consensus)**: Defaults to **`Rx Depth = Apex of Tumor`** even for tumors `< 5.0 mm`, with an explicit checkbox to snap back to Apex or toggle legacy `COMS 5.0 mm min depth`.
- **Dosimetry Table Tab Order**: `COMS Central Axis Points` (1st, default) → `3D Substructures` (2nd) → `Seed Physics` (3rd).

---

## 4. Suggested Next Steps (When Resuming on Another PC)
1. **Air-Gapped Offline Vendor Bundle (Optional)**: Download `three@0.170.0`, `pdfjs-dist@4.8.69`, and `jspdf@2.5.2` into a local `./vendor/` folder so the TPS runs with zero internet access on clinical hospital networks.
2. **Differential Seed Loading / Individual Seed Strength**: Allow assigning different `S_K` values per seed or loading pre-assayed batch strength from an IsoAid source certificate PDF.
3. **Retinal Diagram Surface Isodose Contours**: Add crisp 100%/50%/25% contour lines on top of the Fundus colorwash (in addition to the current colorwash).
4. **Save / Load Plan JSON**: Export/import a local `.json` plan file for revisiting or archiving cases.
5. **Independent Verification Benchmark**: Cross-check `COMS Central Axis Points` and `Seed Physics` against Plaque Simulator v6 for several clinical cases (12–22 mm Round & Notched, `PS` vs `TG-129`, `Water` vs `Hetero`).
