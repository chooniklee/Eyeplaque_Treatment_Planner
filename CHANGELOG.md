# COMS Eye Plaque 3D Web TPS — Development Changelog

## 2026-11-28 ~ 2026-11-29

### 1. Clinical Physics & Dosimetry Enhancements
- **TG-43U1 2D Line-Source Standardization (`index.html`, `src/app.js`, `src/pdfReport.js`)**
  - Unified all UI, table, chart, and PDF terminology to **AAPM TG-43U1**.
  - Removed the 1D Point-Source UI toggle to eliminate clinical selection risk per ABS / AAPM TG-43U1 recommendations (point-source physics engine tables preserved in `src/physics.js`).
  - Added an explicit **TG-43U1 Source Spec Box** (`Formalism: AAPM TG-43U1 2D Line-Source`, `IsoAid Advantage IAI-125A`, `T½ = 59.43 d`, `Λ = 0.981 cGy/hr/U`, `Active L = 3.0 mm`) inside *Physics Calculation Model*.
  - Restricted TG-129 heterogeneity comparison strictly to the **Central Axis** (Rx depth readout, Central-Axis PDD, and PDF Section 4) and styled the comparison note in neutral dark slate (`#334155`).
  - Standardized all time units to **`hr`** and dose rates to **`cGy/hr`**, and added **`(0 mm = Inner Sclera)`** depth convention to both web and PDF COMS Point headers.
- **Tumor Morphology Models & Uniform 3D Voxel DVH (`src/eyeModel.js`, `src/viewport3d.js`, `src/charts.js`, `src/app.js`)**
  - Added selectable **Tumor Shape** morphologies matching Plaque Simulator & B-scan US/OCT findings: **`Dome` | `Peak` | `Plateau` | `Mushroom`**.
  - Calibrated **`Dome`** (`h(r) = H · (1 - r²)^0.72`) against Plaque Simulator coronal/meridional renderings for wide-base / low-apex lesions (strictly convex, zero lateral shoulder bulge or pinched beak), and **`Peak`** (`h(r) = H · cos(πr/2)^1.35`) for natural rounded-apex bell profiles, with full mathematical/clinical rationale documented in `src/eyeModel.js`.
  - Upgraded `Tumor (GTV)` 3D substructure sampling from 10-layer polar rings to an **adaptive uniform-volume 3D Cartesian voxel grid** (`~2,200` equal-volume voxels with doubled depth resolution `nz ≥ 16–22`), producing smooth, volumetrically exact Tumor DVH curves (`D95 / Dmean / V100`) in ~2–3 ms.
  - Added automatic **Schematic Tumor Shape Caution** banner below the 2D slices for wide-base / low-apex or partial `V100 < 98%` cases.
- **Post-Excision Mode & Cornea-Centered Placement (`index.html`, `src/app.js`, `src/eyeModel.js`, `src/viewport3d.js`, `src/charts.js`)**
  - Added **`No discrete tumor (e.g. Post-excision)`** checkbox: clears & disables `Tumor W / L / Height` and `Tumor Shape`, switches `Rx Depth` to `(Custom)`, omits the tumor mesh/silhouette/DVH row, and allows direct plaque dragging on the Fundus Map.
  - Added toggleable **`Center on Cornea`** button (ON snaps plaque to `+Z` Cornea apex in `Ant` view without artificial offset; OFF restores prior position & Fundus view).
- **Optic Nerve Sheath (`ON`) Visualization & Physical Collision Limit (`src/charts.js`, `src/eyeModel.js`, `src/app.js`)**
  - Renamed `ONH` → **`ON`** across UI and Fundus Map, and added a true-to-scale dashed **Optic Nerve Sheath (`5.0 mm` diameter / `R = 2.5 mm`)** ring around `ON`.
  - Implemented exact 3D spherical collision clamping (`clampPlaqueOutsideOpticNerveSheath`) preventing COMS plaques from impaling the Optic Nerve (Round plaques stop flush at the sheath; Notched plaques cradle the sheath cleanly inside the notch).
  - Auto-activated **`Aim Notch → ON`** (blue active highlight + continuous ON tracking) whenever a Notched plaque is selected, automatically turning OFF upon manual plaque rotation.

### 2. Interactive 3D & 2D Visualization Upgrades
- **3D Eye Viewport (`src/viewport3d.js`, `index.html`, `styles.css`)**
  - Replaced semi-transparent 3D isodose shells with crisp **3D Vector Isodose Lines** (`100% Red`, `50% Orange`, `25% Green`, `10% Blue`) on independently toggleable **`Isodose (Mer.)`** (default ON) and **`Isodose (Trans.)`** (default OFF) orthogonal planes.
  - Added subtle bottom-right mouse control hint (`Left-drag rotate · Right-drag pan · Wheel zoom`).
- **Unified 2D Orthogonal Cross-Section Card (`index.html`, `styles.css`, `src/charts.js`, `src/app.js`)**
  - Merged **Meridional (Longitudinal)** and **Transverse (Orthogonal 90°)** slices into a single card with shared top controls (`COMS Pts`, `% | Gy`), a **center shared COMS Axis legend**, synchronized wheel zoom / left-drag pan / double-click reset, right-click drag disabled, and individual maximize toggles.
  - Centered the 2D vertical midpoint (`focusV = +1.375 mm`) across Eye (`-12.0 mm`) + COMS Plaque outer dome (`+14.75 mm`).
- **Retinal / Fundus Map & Plaque Face (`src/charts.js`, `src/app.js`, `styles.css`)**
  - Clipped Tumor, Plaque Rim, and Seeds strictly inside the Fundus disk with antipodal wrap-around protection.
  - Replaced manual Plaque Clock/Limbus sliders with direct **Left-drag (Tumor) / Right-drag (Plaque)** when `Center Plaque over Tumor` is unchecked.
  - Blurred unconfirmed Fundus Maps (`.field-required-pending`) with a centered confirmation badge and hidden unconfirmed coordinates until user placement.
  - Removed the `X` and `Notch` text from the Plaque Face diagram and centered a larger **`COMS XX mm Notched / Round`** badge at top-center.

### 3. Clinical Workflow, Layout & PDF Order Form Parser
- **950 px Single-Column Sheet & Sticky Patient Header (`index.html`, `styles.css`, `src/app.js`)**
  - Tightened page width to **`950 px`**, widened `Patient Name` / slimmed `MRN`, balanced top controls **5:5**, and moved **`Seed Air-Kerma Strength Calculation`** directly between top controls and Fundus/Plaque.
  - Made the top webpage title bar scroll normally while pinning **`Patient Information`** at the top by default with a toggleable **Pin button** (`overflow-x: clip`).
  - Placed day-of-week badges (`(Mon)`, `(Fri)`) directly beside dates at matching `13.5 px` font size.
  - Updated **Load Example** default tumor position to **`3:24 Nasal · 17.9 mm from Limbus`**.
- **UM Order Form PDF Parser & Safety Validation (`src/orderParser.js`, `src/app.js`, `styles.css`)**
  - Fixed date/time parsing (combined fields, multiple date/time formats, prevented `101 hr` overwrite, prevented `Plaque Diameter` / times from mis-parsing as `Tumor W × L`).
  - Added automatic **Schedule Date Validation & Weekend Check** (`Removal ≤ Implant`, Saturday/Sunday alerts, unusual duration `< 24 hr` or `> 240 hr`) in both the Review Pop-up Modal and inline schedule banner.
  - Dropping a new patient's Order Form PDF cleanly resets all prior patient fields, Plaque ID prefix, 2D zoom/pan, and returns the dosimetry table to **`COMS Central Axis Points`**.
  - Eliminated ~0.3 s full-window drag-over lag by removing full-screen `backdrop-filter: blur` over the WebGL canvas.
  - Updated dropzone privacy copy to `No PHI is shared over internet. Only local PDF parsing.`

### 4. 4-Page Clinical PDF Report (`src/pdfReport.js`, `src/app.js`)
- Expanded to a clean **4-page Letter report (`Page 1–4 of 4`)**:
  - **Header (all pages)**: `Eyeplaque Treatment Plan Report | Patient: ... (MRN: ...) | OD (Right) / OS (Left)`
  - **Page 1**: Sleek single-line title `COMS EYE PLAQUE PRE-TREATMENT PLAN REPORT`, left-aligned `w3` boxes in Sections 1 & 2 (removed redundant Rx Dose Rate from Section 2), balanced **3×2 grid** in Section 3 (`Plaque | Source Model (T½ = 59.43 d) | Calculation Model` over `Active Seeds × Seed S_K = Total S_K`, removed mCi apparent activity), `N/A` uniformity for post-excision mode, and neutral dark-slate TG-129 note in Section 4.
  - **Page 2**: Large hero **Retinal / Fundus Polar Diagram** (`134 mm`) on top (blurred with clinical warning if unconfirmed) + **Plaque Face** & **3D Eye Geometry** side-by-side below.
  - **Page 3**: Full-width stacked **2D Meridional** & **2D Transverse (90°)** cross-sections with official subtle schematic tumor representation footnote.
  - **Page 4**: **3D Ocular Substructure Dosimetry** (with unconfirmed-Fundus OAR warning banner if applicable) + enlarged **Cumulative DVH & Central-Axis PDD** charts.
