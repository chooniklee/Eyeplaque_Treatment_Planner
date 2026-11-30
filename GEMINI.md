# COMS Eye Plaque 3D Web TPS — Project Guidelines

## 1. Project Goal
Build a clean, zero-build, browser-based **3D COMS Ocular Brachytherapy Treatment Planning System (TPS)** for **I-125** and **Pd-103** episcleral eye plaques (10–22 mm standard & notched COMS plaques), inspired by Plaque Simulator and the University of Michigan clinical workflow.

## 2. Core Engineering & UI Standards
- **Activate the global `ocular-brachy-web-tps` skill** at the start of design/implementation to reuse proven patterns for:
  - Zero-build ES Modules + Three.js (`importmap`) + Windows zero-Node launcher (`start_tps.bat` + `serve.ps1` using `.NET HttpListener`).
  - Standard COMS / Gullstrand 3D eye coordinate system (`R_outer = 12.0 mm`, `R_in = 11.0 mm`, `+Z` Anterior, `-Z` Posterior, `+Y` Superior, `OD`/`OS` nasal-temporal flip).
  - 3-panel resizable layout with 4 draggable dividers (`localStorage` persistence), maximize toggles, mouse-wheel range sliders, frosted-glass floating tooltips, and HiDPI canvas guards.
  - Interactive `Post | Ant` Retinal/Fundus Map, zoomable 2D Meridional Dose Cross-Section (`% | Gy`), 3D Eye Viewport (`Dose Plane` and `Dose Grid Box` OFF by default), and 3-page Letter PDF Pre-Treatment Report via `jspdf.umd.min.js`.
- **Optional UI Skeleton Reference**: The prior LV Y-90 Web TPS at `g:\My Drive\Choonik UofM\Research\Brachytherapy\LV disc MCNP\web-tps\` can be referenced for reusable non-physics modules (`eyeModel.js`, `viewport3d.js`, `charts.js`, `styles.css`, `serve.ps1`, `pdfReport.js`).

## 3. COMS Brachytherapy Physics Requirements
- **Dosimetry Formalism**: Implement **AAPM TG-43U1** (1D point-source and 2D line-source anisotropy) with exact multi-seed superposition across all loaded slots in the COMS Silastic carrier.
- **Radionuclides**: Support standard **I-125** (e.g., Model 6711, IsoAid IAI-125A; $T_{1/2} = 59.40\text{ d}$) and **Pd-103** (e.g., TheraSeed 200; $T_{1/2} = 16.99\text{ d}$) with exact decay-during-implant integration over the planned implant duration (typically 7 days / 168 h, or custom duration to deliver 85 Gy to Rx point).
- **COMS Plaque Geometry & Heterogeneity (TG-129 / TG-221)**:
  - Standard circular COMS plaques: **10, 12, 14, 16, 18, 20, 22 mm** (plus notched variants for juxtapapillary tumors) with official COMS seed slot coordinates on the spherical Silastic carrier (`R_carrier ≈ 12.3 mm`, `1.4 mm` offset from outer sclera).
  - Clearly distinguish **Homogeneous Water (TG-43)** vs **Heterogeneous Plaque Correction** (gold alloy backing + lip collimation + Silastic carrier attenuation, TG-129/TG-221) with a toggleable comparison readout.
- **Prescription & OAR Constraints (COMS / ABS LDR)**:
  - Standard COMS prescription: **85 Gy** to tumor apex (or 5.0 mm minimum depth for lesions `< 5.0 mm` per COMS protocol, with manual override).
  - Include standard LDR ocular OAR reference thresholds (Optic Disc, Macula/Fovea, Lens, Sclera contact zone, Opposite Retina) and clearly report `Out of grid` if any bounded 3D matrix is used.
- **Physics Transparency**: Always state clearly which terms are exact TG-43 / published MC tables vs analytical approximations.

## 4. Communication & Workflow Preferences
- Respond concisely in **Korean** unless asked otherwise; keep standard medical physics terms in English (e.g., *penumbra*, *anisotropy*, *collimation*, *TG-43*, *TG-129*).
- Keep every file clean, modular, and directly runnable on Windows without Node.js or Python build tools.
