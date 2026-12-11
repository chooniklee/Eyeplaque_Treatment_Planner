/**
 * COMS Eye Plaque Brachytherapy Physics Engine — IsoAid Advantage IAI-125A
 *
 * Implements:
 *   1. Exact AAPM TG-43U1 2D Line-Source & 1D Point-Source multi-seed superposition
 *      (Lambda = 0.981 cGy h^-1 U^-1, L = 0.30 cm, T1/2 = 59.43 d, 1 mCi = 1.270 U)
 *   2. Official COMS 10–22 mm Round & Notched seed coordinates for both:
 *        - Plaque Simulator (PS_DATA)
 *        - AAPM TG-129 (TG129_DATA)
 *      Coordinate convention (plaque-local mm):
 *        z =  0.0 mm : Inner Sclera (R_in = 11.0 mm from globe center)
 *        z = -1.0 mm : External Sclera (R_out = 12.0 mm from globe center)
 *        z = -2.4 mm : Central seed axis (1.4 mm outside outer sclera)
 *        z = +5.0 mm : COMS 5 mm reference point
 *        z = +11.0 mm: Globe center (Eye Origin)
 *        z = +22.0 mm: Opposite Retina
 *      Notch is centered on the +X rim (x > 0, y = 0) before plaque rotation.
 *   3. Optional TG-129 Heterogeneous Plaque Correction:
 *        - Published MC Silastic carrier + Modulay gold backing depth attenuation
 *          (Chiu-Tsao et al., AAPM TG-129, Med. Phys. 2012)
 *        - Analytical gold-lip geometric collimation for off-axis rays
 *   4. Exact decay-during-implant integration & tri-mode solver
 *      (Solve Activity U/seed | Solve Duration h | Solve Rx Dose Gy)
 */

import { getCustomPlaqueDef, getCustomRxEvaluationPoints } from './customPlaques.js';

export const ISOTOPE_CONSTANTS = {
  name: 'IsoAid Advantage IAI-125A',
  shortName: 'IsoAid IAI-125A',
  isotope: 'I-125',
  Lambda: 0.981,       // cGy / (h * U)
  L: 0.30,             // Active length in cm (3.0 mm)
  HalfLifeDays: 59.43, // Days (TG-43U1 / UM 2nd Check)
  U_PER_MCI: 1.270     // Apparent activity conversion: 1 mCi = 1.270 U
};

export const LAMBDA_DECAY_PER_H = Math.LN2 / (ISOTOPE_CONSTANTS.HalfLifeDays * 24.0);

// Exact TG-43U1 Radial Dose Function g(r) for IsoAid IAI-125A (r in cm)
export const G_TABLE = {
  r:     [0.10, 0.15, 0.25, 0.50, 0.75, 1.00, 1.50, 2.00, 3.00, 4.00, 5.00, 6.00, 7.00, 8.00, 9.00, 10.00],
  line:  [1.040, 1.053, 1.066, 1.080, 1.035, 1.000, 0.902, 0.800, 0.611, 0.468, 0.368, 0.294, 0.227, 0.165, 0.141, 0.090],
  point: [0.686, 0.833, 0.967, 1.056, 1.029, 1.000, 0.906, 0.804, 0.615, 0.471, 0.371, 0.296, 0.229, 0.166, 0.142, 0.091]
};

// Exact TG-43U1 2D Anisotropy Function F(r, theta) for IsoAid IAI-125A (r in cm, theta in deg)
export const F_TABLE = {
  r:     [0.5, 1.0, 2.0, 3.0, 5.0, 7.0],
  theta: [0, 5, 10, 20, 30, 40, 50, 60, 70, 80, 90],
  data: [
    [0.352, 0.406, 0.493, 0.520, 0.578, 0.612],
    [0.411, 0.465, 0.545, 0.584, 0.658, 0.701],
    [0.481, 0.527, 0.601, 0.642, 0.704, 0.726],
    [0.699, 0.719, 0.757, 0.775, 0.794, 0.799],
    [0.848, 0.846, 0.862, 0.862, 0.869, 0.879],
    [0.948, 0.936, 0.932, 0.916, 0.937, 0.969],
    [1.002, 0.986, 0.974, 0.961, 0.963, 0.971],
    [1.029, 1.024, 1.008, 0.993, 0.990, 1.001],
    [1.029, 1.039, 1.027, 1.006, 1.016, 1.010],
    [0.999, 1.025, 1.024, 1.023, 1.009, 1.025],
    [1.000, 1.000, 1.000, 1.000, 1.000, 1.000]
  ]
};

// Published EGSnrc (egs_brachy) central-axis heterogeneity correction factors (HCF = D_hetero / D_TG43U1)
// specifically for IsoAid Advantage IAI-125A seeds in fully loaded 10–22 mm COMS plaques
// (Modulay gold-alloy backing + Silastic insert + interseed attenuation).
// Source: Lee YC, Nik Akhtar M, Kim Y, Jung JW. Brachytherapy 23(3):377–386 (2024), Table 3.
export const TG129_HET_DEPTH_TABLE = {
  zMm: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 20, 22],
  bySize: {
    10: [0.888, 0.897, 0.897, 0.894, 0.888, 0.882, 0.875, 0.867, 0.862, 0.855, 0.850, 0.844, 0.828, 0.809, 0.802],
    12: [0.875, 0.886, 0.889, 0.889, 0.884, 0.881, 0.874, 0.870, 0.863, 0.858, 0.851, 0.847, 0.831, 0.816, 0.813],
    14: [0.868, 0.880, 0.883, 0.884, 0.881, 0.878, 0.872, 0.868, 0.866, 0.861, 0.856, 0.852, 0.833, 0.818, 0.809],
    16: [0.851, 0.869, 0.877, 0.880, 0.879, 0.877, 0.873, 0.868, 0.866, 0.861, 0.854, 0.852, 0.835, 0.820, 0.814],
    18: [0.853, 0.865, 0.872, 0.876, 0.876, 0.873, 0.869, 0.867, 0.864, 0.859, 0.857, 0.850, 0.836, 0.812, 0.812],
    20: [0.848, 0.862, 0.869, 0.872, 0.872, 0.871, 0.871, 0.868, 0.865, 0.861, 0.858, 0.849, 0.834, 0.821, 0.814],
    22: [0.853, 0.864, 0.868, 0.870, 0.870, 0.870, 0.866, 0.866, 0.865, 0.858, 0.854, 0.851, 0.838, 0.815, 0.814]
  },
  ratio: [0.851, 0.869, 0.877, 0.880, 0.879, 0.877, 0.873, 0.868, 0.866, 0.861, 0.854, 0.852, 0.835, 0.820, 0.814]
};

export const PLAQUE_SIZES = [10, 12, 14, 16, 18, 20, 22];

// Seed ID removed on +X rim for Notched COMS plaques (10 mm has no notched variant)
export const NOTCH_REMOVAL_MAP = {
  10: null,
  12: 3,
  14: 4,
  16: 4,
  18: 5,
  20: 5,
  22: 5
};

// Official AAPM TG-129 COMS Seed Coordinates (mm, origin at inner sclera, +z inward)
export const TG129_DATA = {
  10: [
    {id:1,x:-2.30,y:-2.30,z:-2.01,ends:[{x:-3.89,y:-0.71,z:-2.01},{x:-0.71,y:-3.89,z:-2.01}]},
    {id:2,x:2.30,y:-2.30,z:-2.01,ends:[{x:0.71,y:-3.89,z:-2.01},{x:3.89,y:-0.71,z:-2.01}]},
    {id:3,x:2.30,y:2.30,z:-2.01,ends:[{x:3.89,y:0.71,z:-2.01},{x:0.71,y:3.89,z:-2.01}]},
    {id:4,x:-2.30,y:2.30,z:-2.01,ends:[{x:-0.71,y:3.89,z:-2.01},{x:-3.89,y:0.71,z:-2.01}]},
    {id:5,x:0,y:0,z:-2.40,ends:[{x:2.25,y:0,z:-2.40},{x:-2.25,y:0,z:-2.40}]}
  ],
  12: [
    {id:1,x:-3.72,y:-2.70,z:-1.60,ends:[{x:-5.04,y:-0.88,z:-1.60},{x:-2.40,y:-4.52,z:-1.60}]},
    {id:2,x:1.42,y:-4.37,z:-1.60,ends:[{x:-0.72,y:-5.07,z:-1.60},{x:3.56,y:-3.68,z:-1.60}]},
    {id:3,x:4.60,y:0,z:-1.60,ends:[{x:4.60,y:-2.25,z:-1.60},{x:4.60,y:2.25,z:-1.60}]},
    {id:4,x:1.42,y:4.37,z:-1.60,ends:[{x:3.56,y:3.68,z:-1.60},{x:-0.72,y:5.07,z:-1.60}]},
    {id:5,x:-3.72,y:2.70,z:-1.60,ends:[{x:-2.40,y:4.52,z:-1.60},{x:-5.04,y:0.88,z:-1.60}]},
    {id:6,x:0,y:-2.70,z:-2.13,ends:[{x:-2.25,y:-2.70,z:-2.13},{x:2.25,y:-2.70,z:-2.13}]},
    {id:7,x:0,y:2.70,z:-2.13,ends:[{x:2.25,y:2.70,z:-2.13},{x:-2.25,y:2.70,z:-2.13}]},
    {id:8,x:0,y:0,z:-2.40,ends:[{x:2.25,y:0,z:-2.40},{x:-2.25,y:0,z:-2.40}]}
  ],
  14: [
    {id:1,x:-5.90,y:0,z:-1.06,ends:[{x:-5.90,y:2.25,z:-1.06},{x:-5.90,y:-2.25,z:-1.06}]},
    {id:2,x:-2.95,y:-5.11,z:-1.06,ends:[{x:-4.90,y:-3.98,z:-1.06},{x:-1.00,y:-6.23,z:-1.06}]},
    {id:3,x:2.95,y:-5.11,z:-1.06,ends:[{x:1.00,y:-6.23,z:-1.06},{x:4.90,y:-3.98,z:-1.06}]},
    {id:4,x:5.90,y:0,z:-1.06,ends:[{x:5.90,y:-2.25,z:-1.06},{x:5.90,y:2.25,z:-1.06}]},
    {id:5,x:2.95,y:5.11,z:-1.06,ends:[{x:4.90,y:3.98,z:-1.06},{x:1.00,y:6.23,z:-1.06}]},
    {id:6,x:-2.95,y:5.11,z:-1.06,ends:[{x:-1.00,y:6.23,z:-1.06},{x:-4.90,y:3.98,z:-1.06}]},
    {id:7,x:-4.10,y:0,z:-1.77,ends:[{x:-4.10,y:2.25,z:-1.77},{x:-4.10,y:-2.25,z:-1.77}]},
    {id:8,x:0,y:-4.10,z:-1.77,ends:[{x:-2.25,y:-4.10,z:-1.77},{x:2.25,y:-4.10,z:-1.77}]},
    {id:9,x:4.10,y:0,z:-1.77,ends:[{x:4.10,y:-2.25,z:-1.77},{x:4.10,y:2.25,z:-1.77}]},
    {id:10,x:0,y:4.10,z:-1.77,ends:[{x:2.25,y:4.10,z:-1.77},{x:-2.25,y:4.10,z:-1.77}]},
    {id:11,x:0,y:-2.10,z:-2.24,ends:[{x:-2.25,y:-2.10,z:-2.24},{x:2.25,y:-2.10,z:-2.24}]},
    {id:12,x:0,y:2.10,z:-2.24,ends:[{x:2.25,y:2.10,z:-2.24},{x:-2.25,y:2.10,z:-2.24}]},
    {id:13,x:0,y:0,z:-2.40,ends:[{x:2.25,y:0,z:-2.40},{x:-2.25,y:0,z:-2.40}]}
  ],
  16: [
    {id:1,x:-5.68,y:-2.73,z:-0.87,ends:[{x:-6.65,y:-0.71,z:-0.87},{x:-4.70,y:-4.76,z:-0.87}]},
    {id:2,x:-1.40,y:-6.14,z:-0.87,ends:[{x:-3.60,y:-5.64,z:-0.87},{x:0.79,y:-6.64,z:-0.87}]},
    {id:3,x:3.93,y:-4.93,z:-0.87,ends:[{x:2.17,y:-6.33,z:-0.87},{x:5.69,y:-3.52,z:-0.87}]},
    {id:4,x:6.30,y:0,z:-0.87,ends:[{x:6.30,y:-2.25,z:-0.87},{x:6.30,y:2.25,z:-0.87}]},
    {id:5,x:3.93,y:4.93,z:-0.87,ends:[{x:5.69,y:3.52,z:-0.87},{x:2.17,y:6.33,z:-0.87}]},
    {id:6,x:-1.40,y:6.14,z:-0.87,ends:[{x:0.79,y:6.64,z:-0.87},{x:-3.60,y:5.64,z:-0.87}]},
    {id:7,x:-5.68,y:2.73,z:-0.87,ends:[{x:-4.70,y:4.76,z:-0.87},{x:-6.65,y:0.71,z:-0.87}]},
    {id:8,x:-4.50,y:0,z:-1.64,ends:[{x:-4.50,y:2.25,z:-1.64},{x:-4.50,y:-2.25,z:-1.64}]},
    {id:9,x:0,y:-4.50,z:-1.64,ends:[{x:-2.25,y:-4.50,z:-1.64},{x:2.25,y:-4.50,z:-1.64}]},
    {id:10,x:4.50,y:0,z:-1.64,ends:[{x:4.50,y:-2.25,z:-1.64},{x:4.50,y:2.25,z:-1.64}]},
    {id:11,x:0,y:4.50,z:-1.64,ends:[{x:2.25,y:4.50,z:-1.64},{x:-2.25,y:4.50,z:-1.64}]},
    {id:12,x:0,y:-1.80,z:-2.28,ends:[{x:-2.25,y:-1.80,z:-2.28},{x:2.25,y:-1.80,z:-2.28}]},
    {id:13,x:0,y:1.80,z:-2.28,ends:[{x:2.25,y:1.80,z:-2.28},{x:-2.25,y:1.80,z:-2.28}]}
  ],
  18: [
    {id:1,x:-7.70,y:0,z:-0.03,ends:[{x:-7.70,y:2.25,z:-0.03},{x:-7.70,y:-2.25,z:-0.03}]},
    {id:2,x:-5.44,y:-5.44,z:-0.03,ends:[{x:-7.04,y:-3.85,z:-0.03},{x:-3.85,y:-7.04,z:-0.03}]},
    {id:3,x:0,y:-7.70,z:-0.03,ends:[{x:-2.25,y:-7.70,z:-0.03},{x:2.25,y:-7.70,z:-0.03}]},
    {id:4,x:5.44,y:-5.44,z:-0.03,ends:[{x:3.85,y:-7.04,z:-0.03},{x:7.04,y:-3.85,z:-0.03}]},
    {id:5,x:7.70,y:0,z:-0.03,ends:[{x:7.70,y:-2.25,z:-0.03},{x:7.70,y:2.25,z:-0.03}]},
    {id:6,x:5.44,y:5.44,z:-0.03,ends:[{x:7.04,y:3.85,z:-0.03},{x:3.85,y:7.04,z:-0.03}]},
    {id:7,x:0,y:7.70,z:-0.03,ends:[{x:2.25,y:7.70,z:-0.03},{x:-2.25,y:7.70,z:-0.03}]},
    {id:8,x:-5.44,y:5.44,z:-0.03,ends:[{x:-3.85,y:7.04,z:-0.03},{x:-7.04,y:3.85,z:-0.03}]},
    {id:9,x:-6.20,y:0,z:-0.92,ends:[{x:-6.20,y:2.25,z:-0.92},{x:-6.20,y:-2.25,z:-0.92}]},
    {id:10,x:-3.10,y:-5.37,z:-0.92,ends:[{x:-5.05,y:-4.24,z:-0.92},{x:-1.15,y:-6.49,z:-0.92}]},
    {id:11,x:3.10,y:-5.37,z:-0.92,ends:[{x:1.15,y:-6.49,z:-0.92},{x:5.05,y:-4.24,z:-0.92}]},
    {id:12,x:6.20,y:0,z:-0.92,ends:[{x:6.20,y:-2.25,z:-0.92},{x:6.20,y:2.25,z:-0.92}]},
    {id:13,x:3.10,y:5.37,z:-0.92,ends:[{x:5.05,y:4.24,z:-0.92},{x:1.15,y:6.49,z:-0.92}]},
    {id:14,x:-3.10,y:5.37,z:-0.92,ends:[{x:-1.15,y:6.49,z:-0.92},{x:-5.05,y:4.24,z:-0.92}]},
    {id:15,x:-3.18,y:-3.18,z:-1.64,ends:[{x:-4.77,y:-1.59,z:-1.64},{x:-1.59,y:-4.77,z:-1.64}]},
    {id:16,x:3.18,y:-3.18,z:-1.64,ends:[{x:1.59,y:-4.77,z:-1.64},{x:4.77,y:-1.59,z:-1.64}]},
    {id:17,x:3.18,y:3.18,z:-1.64,ends:[{x:4.77,y:1.59,z:-1.64},{x:1.59,y:4.77,z:-1.64}]},
    {id:18,x:-3.18,y:3.18,z:-1.64,ends:[{x:-1.59,y:4.77,z:-1.64},{x:-4.77,y:1.59,z:-1.64}]},
    {id:19,x:0,y:-2.00,z:-2.25,ends:[{x:-2.25,y:-2.00,z:-2.25},{x:2.25,y:-2.00,z:-2.25}]},
    {id:20,x:0,y:2.00,z:-2.25,ends:[{x:2.25,y:2.00,z:-2.25},{x:-2.25,y:2.00,z:-2.25}]},
    {id:21,x:0,y:0,z:-2.40,ends:[{x:2.25,y:0,z:-2.40},{x:-2.25,y:0,z:-2.40}]}
  ],
  20: [
    {id:1,x:-8.08,y:-2.94,z:0.64,ends:[{x:-8.85,y:-0.83,z:0.64},{x:-7.31,y:-5.06,z:0.64}]},
    {id:2,x:-4.30,y:-7.45,z:0.64,ends:[{x:-6.25,y:-6.32,z:0.64},{x:-2.35,y:-8.57,z:0.64}]},
    {id:3,x:1.49,y:-8.47,z:0.64,ends:[{x:-0.72,y:-8.86,z:0.64},{x:3.71,y:-8.08,z:0.64}]},
    {id:4,x:6.59,y:-5.53,z:0.64,ends:[{x:5.14,y:-7.25,z:0.64},{x:8.03,y:-3.80,z:0.64}]},
    {id:5,x:8.60,y:0,z:0.64,ends:[{x:8.60,y:-2.25,z:0.64},{x:8.60,y:2.25,z:0.64}]},
    {id:6,x:6.59,y:5.53,z:0.64,ends:[{x:8.03,y:3.80,z:0.64},{x:5.14,y:7.25,z:0.64}]},
    {id:7,x:1.49,y:8.47,z:0.64,ends:[{x:3.71,y:8.08,z:0.64},{x:-0.72,y:8.86,z:0.64}]},
    {id:8,x:-4.30,y:7.45,z:0.64,ends:[{x:-2.35,y:8.57,z:0.64},{x:-6.25,y:6.32,z:0.64}]},
    {id:9,x:-8.08,y:2.94,z:0.64,ends:[{x:-7.31,y:5.06,z:0.64},{x:-8.85,y:0.83,z:0.64}]},
    {id:10,x:-6.53,y:-1.49,z:-0.65,ends:[{x:-7.03,y:0.70,z:-0.65},{x:-6.03,y:-3.68,z:-0.65}]},
    {id:11,x:-2.91,y:-6.04,z:-0.65,ends:[{x:-4.93,y:-5.06,z:-0.65},{x:-0.88,y:-7.01,z:-0.65}]},
    {id:12,x:2.91,y:-6.04,z:-0.65,ends:[{x:0.88,y:-7.01,z:-0.65},{x:4.93,y:-5.06,z:-0.65}]},
    {id:13,x:6.53,y:-1.49,z:-0.65,ends:[{x:6.03,y:-3.68,z:-0.65},{x:7.03,y:0.70,z:-0.65}]},
    {id:14,x:5.24,y:4.18,z:-0.65,ends:[{x:6.64,y:2.42,z:-0.65},{x:3.84,y:5.94,z:-0.65}]},
    {id:15,x:0,y:6.70,z:-0.65,ends:[{x:2.25,y:6.70,z:-0.65},{x:-2.25,y:6.70,z:-0.65}]},
    {id:16,x:-5.24,y:4.18,z:-0.65,ends:[{x:-3.84,y:5.94,z:-0.65},{x:-6.64,y:2.42,z:-0.65}]},
    {id:17,x:-3.80,y:-2.76,z:-1.57,ends:[{x:-5.12,y:-0.94,z:-1.57},{x:-2.48,y:-4.58,z:-1.57}]},
    {id:18,x:1.45,y:-4.47,z:-1.57,ends:[{x:-0.69,y:-5.17,z:-1.57},{x:3.59,y:-3.77,z:-1.57}]},
    {id:19,x:4.70,y:0,z:-1.57,ends:[{x:4.70,y:-1.50,z:-1.57},{x:4.70,y:1.50,z:-1.57}]},
    {id:20,x:1.45,y:4.47,z:-1.57,ends:[{x:3.59,y:3.77,z:-1.57},{x:-0.69,y:5.17,z:-1.57}]},
    {id:21,x:-3.80,y:2.76,z:-1.57,ends:[{x:-2.48,y:4.58,z:-1.57},{x:-5.12,y:0.94,z:-1.57}]},
    {id:22,x:0,y:-2.25,z:-2.21,ends:[{x:-2.25,y:-2.25,z:-2.21},{x:2.25,y:-2.25,z:-2.21}]},
    {id:23,x:0,y:2.25,z:-2.21,ends:[{x:2.25,y:2.25,z:-2.21},{x:-2.25,y:2.25,z:-2.21}]},
    {id:24,x:0,y:0,z:-2.40,ends:[{x:2.25,y:0,z:-2.40},{x:-2.25,y:0,z:-2.40}]}
  ],
  22: [
    {id:1,x:-9.20,y:0,z:1.15,ends:[{x:-9.20,y:2.25,z:1.15},{x:-9.20,y:-2.25,z:1.15}]},
    {id:2,x:-6.51,y:-6.51,z:1.15,ends:[{x:-8.10,y:-4.91,z:1.15},{x:-4.91,y:-8.10,z:1.15}]},
    {id:3,x:0,y:-9.20,z:1.15,ends:[{x:-2.25,y:-9.20,z:1.15},{x:2.25,y:-9.20,z:1.15}]},
    {id:4,x:6.51,y:-6.51,z:1.15,ends:[{x:4.91,y:-8.10,z:1.15},{x:8.10,y:-4.91,z:1.15}]},
    {id:5,x:9.20,y:0,z:1.15,ends:[{x:9.20,y:-2.25,z:1.15},{x:9.20,y:2.25,z:1.15}]},
    {id:6,x:6.51,y:6.51,z:1.15,ends:[{x:7.42,y:5.29,z:0.96},{x:5.29,y:7.42,z:0.96}]},
    {id:7,x:0,y:9.20,z:1.15,ends:[{x:2.25,y:9.20,z:1.15},{x:-2.25,y:9.20,z:1.15}]},
    {id:8,x:-6.51,y:6.51,z:1.15,ends:[{x:-4.91,y:8.10,z:1.15},{x:-8.10,y:4.91,z:1.15}]},
    {id:9,x:-7.19,y:-1.27,z:-0.29,ends:[{x:-7.58,y:0.95,z:-0.29},{x:-6.80,y:-3.48,z:-0.29}]},
    {id:10,x:-2.50,y:-6.86,z:-0.29,ends:[{x:-4.61,y:-6.09,z:-0.29},{x:-0.38,y:-7.63,z:-0.29}]},
    {id:11,x:4.69,y:-5.59,z:-0.29,ends:[{x:2.97,y:-7.04,z:-0.29},{x:6.42,y:-4.15,z:-0.29}]},
    {id:12,x:7.19,y:1.27,z:-0.29,ends:[{x:7.58,y:-0.95,z:-0.29},{x:6.80,y:3.48,z:-0.29}]},
    {id:13,x:2.50,y:6.86,z:-0.29,ends:[{x:4.61,y:6.09,z:-0.29},{x:0.38,y:7.63,z:-0.29}]},
    {id:14,x:-4.69,y:5.59,z:-0.29,ends:[{x:-2.97,y:7.04,z:-0.29},{x:-6.42,y:4.15,z:-0.29}]},
    {id:15,x:-3.09,y:-3.68,z:-1.53,ends:[{x:-4.81,y:-2.23,z:-1.53},{x:-1.36,y:-5.12,z:-1.53}]},
    {id:16,x:3.68,y:-3.09,z:-1.53,ends:[{x:2.23,y:-4.81,z:-1.53},{x:5.12,y:-1.36,z:-1.53}]},
    {id:17,x:3.31,y:3.31,z:-1.57,ends:[{x:4.37,y:2.25,z:-1.57},{x:2.25,y:4.37,z:-1.57}]},
    {id:18,x:-3.31,y:3.31,z:-1.57,ends:[{x:-2.25,y:4.37,z:-1.57},{x:-4.37,y:2.25,z:-1.57}]},
    {id:19,x:0.20,y:-2.24,z:-2.21,ends:[{x:-2.05,y:-2.44,z:-2.21},{x:2.44,y:-2.05,z:-2.21}]},
    {id:20,x:-0.20,y:2.24,z:-2.21,ends:[{x:2.05,y:2.44,z:-2.21},{x:-2.44,y:2.05,z:-2.21}]},
    {id:21,x:0,y:0,z:-2.40,ends:[{x:2.24,y:0.20,z:-2.40},{x:-2.24,y:-0.20,z:-2.40}]}
  ]
};

// Plaque Simulator COMS Seed Coordinates (mm, origin at inner sclera, +z inward)
export const PS_DATA = {
  10: [
    {id:1,x:-2.03,y:-2.03,z:-2.10,ends:[{x:-3.09,y:-0.97,z:-2.10},{x:-0.97,y:-3.09,z:-2.10}]},
    {id:2,x:2.03,y:-2.03,z:-2.10,ends:[{x:0.97,y:-3.09,z:-2.10},{x:3.09,y:-0.97,z:-2.10}]},
    {id:3,x:2.03,y:2.03,z:-2.10,ends:[{x:3.09,y:0.97,z:-2.10},{x:0.97,y:3.09,z:-2.10}]},
    {id:4,x:-2.03,y:2.03,z:-2.10,ends:[{x:-0.97,y:3.09,z:-2.10},{x:-3.09,y:0.97,z:-2.10}]},
    {id:5,x:0,y:0,z:-2.40,ends:[{x:-1.50,y:0,z:-2.40},{x:1.50,y:0,z:-2.40}]}
  ],
  12: [
    {id:1,x:-3.79,y:-2.75,z:-1.57,ends:[{x:-4.67,y:-1.54,z:-1.57},{x:-2.91,y:-3.97,z:-1.57}]},
    {id:2,x:1.45,y:-4.46,z:-1.57,ends:[{x:0.02,y:-4.92,z:-1.57},{x:2.87,y:-3.99,z:-1.57}]},
    {id:3,x:4.69,y:0,z:-1.57,ends:[{x:4.69,y:-1.50,z:-1.57},{x:4.69,y:1.50,z:-1.57}]},
    {id:4,x:1.45,y:4.46,z:-1.57,ends:[{x:2.87,y:3.99,z:-1.57},{x:0.02,y:4.92,z:-1.57}]},
    {id:5,x:-3.79,y:2.75,z:-1.57,ends:[{x:-2.91,y:3.97,z:-1.57},{x:-4.67,y:1.54,z:-1.57}]},
    {id:6,x:0,y:-2.85,z:-2.10,ends:[{x:-1.50,y:-2.85,z:-2.10},{x:1.50,y:-2.85,z:-2.10}]},
    {id:7,x:0,y:2.85,z:-2.10,ends:[{x:1.50,y:2.85,z:-2.10},{x:-1.50,y:2.85,z:-2.10}]},
    {id:8,x:0,y:0,z:-2.40,ends:[{x:-1.50,y:0,z:-2.40},{x:1.50,y:0,z:-2.40}]}
  ],
  14: [
    {id:1,x:-6.01,y:0,z:-1.01,ends:[{x:-6.01,y:1.50,z:-1.01},{x:-6.01,y:-1.50,z:-1.01}]},
    {id:2,x:-3.00,y:-5.20,z:-1.01,ends:[{x:-4.30,y:-4.45,z:-1.01},{x:-1.70,y:-5.95,z:-1.01}]},
    {id:3,x:3.00,y:-5.20,z:-1.01,ends:[{x:1.70,y:-5.95,z:-1.01},{x:4.30,y:-4.45,z:-1.01}]},
    {id:4,x:6.01,y:0,z:-1.01,ends:[{x:6.01,y:-1.50,z:-1.01},{x:6.01,y:1.50,z:-1.01}]},
    {id:5,x:3.00,y:5.20,z:-1.01,ends:[{x:4.30,y:4.45,z:-1.01},{x:1.70,y:5.95,z:-1.01}]},
    {id:6,x:-3.00,y:5.20,z:-1.01,ends:[{x:-1.70,y:5.95,z:-1.01},{x:-4.30,y:4.45,z:-1.01}]},
    {id:7,x:-4.01,y:0,z:-1.80,ends:[{x:-4.01,y:1.50,z:-1.80},{x:-4.01,y:-1.50,z:-1.80}]},
    {id:8,x:0,y:-4.01,z:-1.80,ends:[{x:-1.50,y:-4.01,z:-1.80},{x:1.50,y:-4.01,z:-1.80}]},
    {id:9,x:4.01,y:0,z:-1.80,ends:[{x:4.01,y:-1.50,z:-1.80},{x:4.01,y:1.50,z:-1.80}]},
    {id:10,x:0,y:4.01,z:-1.80,ends:[{x:1.50,y:4.01,z:-1.80},{x:-1.50,y:4.01,z:-1.80}]},
    {id:11,x:0,y:-1.91,z:-2.27,ends:[{x:-1.50,y:-1.91,z:-2.27},{x:1.50,y:-1.91,z:-2.27}]},
    {id:12,x:0,y:1.91,z:-2.27,ends:[{x:1.50,y:1.91,z:-2.27},{x:-1.50,y:1.91,z:-2.27}]},
    {id:13,x:0,y:0,z:-2.40,ends:[{x:-1.50,y:0,z:-2.40},{x:1.50,y:0,z:-2.40}]}
  ],
  16: [
    {id:1,x:-5.78,y:-2.82,z:-0.80,ends:[{x:-6.44,y:-1.47,z:-0.80},{x:-5.12,y:-4.17,z:-0.80}]},
    {id:2,x:-1.45,y:-6.27,z:-0.80,ends:[{x:-2.91,y:-5.93,z:-0.80},{x:0.01,y:-6.60,z:-0.80}]},
    {id:3,x:4.05,y:-5.00,z:-0.80,ends:[{x:2.88,y:-5.94,z:-0.80},{x:5.21,y:-4.05,z:-0.80}]},
    {id:4,x:6.43,y:0,z:-0.80,ends:[{x:6.43,y:-1.50,z:-0.80},{x:6.43,y:1.50,z:-0.80}]},
    {id:5,x:4.05,y:5.00,z:-0.80,ends:[{x:5.21,y:4.05,z:-0.80},{x:2.88,y:5.94,z:-0.80}]},
    {id:6,x:-1.45,y:6.27,z:-0.80,ends:[{x:0.01,y:6.60,z:-0.80},{x:-2.91,y:5.93,z:-0.80}]},
    {id:7,x:-5.78,y:2.82,z:-0.80,ends:[{x:-5.12,y:4.17,z:-0.80},{x:-6.44,y:1.47,z:-0.80}]},
    {id:8,x:-4.46,y:0,z:-1.65,ends:[{x:-4.46,y:1.50,z:-1.65},{x:-4.46,y:-1.50,z:-1.65}]},
    {id:9,x:0,y:-4.46,z:-1.65,ends:[{x:-1.50,y:-4.46,z:-1.65},{x:1.50,y:-4.46,z:-1.65}]},
    {id:10,x:4.46,y:0,z:-1.65,ends:[{x:4.46,y:-1.50,z:-1.65},{x:4.46,y:1.50,z:-1.65}]},
    {id:11,x:0,y:4.46,z:-1.65,ends:[{x:1.50,y:4.46,z:-1.65},{x:-1.50,y:4.46,z:-1.65}]},
    {id:12,x:0,y:-1.67,z:-2.30,ends:[{x:-1.50,y:-1.67,z:-2.30},{x:1.50,y:-1.67,z:-2.30}]},
    {id:13,x:0,y:1.67,z:-2.30,ends:[{x:1.50,y:1.67,z:-2.30},{x:-1.50,y:1.67,z:-2.30}]}
  ],
  18: [
    {id:1,x:-7.86,y:0,z:0.08,ends:[{x:-7.86,y:1.50,z:0.08},{x:-7.86,y:-1.50,z:0.08}]},
    {id:2,x:-5.56,y:-5.56,z:0.08,ends:[{x:-6.62,y:-4.50,z:0.08},{x:-4.50,y:-6.62,z:0.08}]},
    {id:3,x:0,y:-7.86,z:0.08,ends:[{x:-1.50,y:-7.86,z:0.08},{x:1.50,y:-7.86,z:0.08}]},
    {id:4,x:5.56,y:-5.56,z:0.08,ends:[{x:4.50,y:-6.62,z:0.08},{x:6.62,y:-4.50,z:0.08}]},
    {id:5,x:7.86,y:0,z:0.08,ends:[{x:7.86,y:-1.50,z:0.08},{x:7.86,y:1.50,z:0.08}]},
    {id:6,x:5.56,y:5.56,z:0.08,ends:[{x:6.62,y:4.50,z:0.08},{x:4.50,y:6.62,z:0.08}]},
    {id:7,x:0,y:7.86,z:0.08,ends:[{x:1.50,y:7.86,z:0.08},{x:-1.50,y:7.86,z:0.08}]},
    {id:8,x:-5.56,y:5.56,z:0.08,ends:[{x:-4.50,y:6.62,z:0.08},{x:-6.62,y:4.50,z:0.08}]},
    {id:9,x:-6.01,y:0,z:-1.01,ends:[{x:-6.01,y:1.50,z:-1.01},{x:-6.01,y:-1.50,z:-1.01}]},
    {id:10,x:-3.00,y:-5.20,z:-1.01,ends:[{x:-4.30,y:-4.45,z:-1.01},{x:-1.70,y:-5.95,z:-1.01}]},
    {id:11,x:3.00,y:-5.20,z:-1.01,ends:[{x:1.70,y:-5.95,z:-1.01},{x:4.30,y:-4.45,z:-1.01}]},
    {id:12,x:6.01,y:0,z:-1.01,ends:[{x:6.01,y:-1.50,z:-1.01},{x:6.01,y:1.50,z:-1.01}]},
    {id:13,x:3.00,y:5.20,z:-1.01,ends:[{x:4.30,y:4.45,z:-1.01},{x:1.70,y:5.95,z:-1.01}]},
    {id:14,x:-3.00,y:5.20,z:-1.01,ends:[{x:-1.70,y:5.95,z:-1.01},{x:-4.30,y:4.45,z:-1.01}]},
    {id:15,x:-2.99,y:-2.99,z:-1.73,ends:[{x:-4.05,y:-1.93,z:-1.73},{x:-1.93,y:-4.05,z:-1.73}]},
    {id:16,x:2.99,y:-2.99,z:-1.73,ends:[{x:1.93,y:-4.05,z:-1.73},{x:4.05,y:-1.93,z:-1.73}]},
    {id:17,x:2.99,y:2.99,z:-1.73,ends:[{x:4.05,y:1.93,z:-1.73},{x:1.93,y:4.05,z:-1.73}]},
    {id:18,x:-2.99,y:2.99,z:-1.73,ends:[{x:-1.93,y:4.05,z:-1.73},{x:-4.05,y:1.93,z:-1.73}]},
    {id:19,x:0,y:-1.91,z:-2.27,ends:[{x:-1.50,y:-1.91,z:-2.27},{x:1.50,y:-1.91,z:-2.27}]},
    {id:20,x:0,y:1.91,z:-2.27,ends:[{x:1.50,y:1.91,z:-2.27},{x:-1.50,y:1.91,z:-2.27}]},
    {id:21,x:0,y:0,z:-2.40,ends:[{x:-1.50,y:0,z:-2.40},{x:1.50,y:0,z:-2.40}]}
  ],
  20: [
    {id:1,x:-8.15,y:-2.97,z:0.70,ends:[{x:-8.67,y:-1.56,z:0.70},{x:-7.64,y:-4.38,z:0.70}]},
    {id:2,x:-4.34,y:-7.51,z:0.70,ends:[{x:-5.64,y:-6.76,z:0.70},{x:-3.04,y:-8.26,z:0.70}]},
    {id:3,x:1.51,y:-8.55,z:0.70,ends:[{x:0.03,y:-8.81,z:0.70},{x:2.98,y:-8.29,z:0.70}]},
    {id:4,x:6.65,y:-5.58,z:0.70,ends:[{x:5.68,y:-6.73,z:0.70},{x:7.61,y:-4.43,z:0.70}]},
    {id:5,x:8.68,y:0,z:0.70,ends:[{x:8.68,y:-1.50,z:0.70},{x:8.68,y:1.50,z:0.70}]},
    {id:6,x:6.65,y:5.58,z:0.70,ends:[{x:7.61,y:4.43,z:0.70},{x:5.68,y:6.73,z:0.70}]},
    {id:7,x:1.51,y:8.55,z:0.70,ends:[{x:2.98,y:8.29,z:0.70},{x:0.03,y:8.81,z:0.70}]},
    {id:8,x:-4.34,y:7.51,z:0.70,ends:[{x:-3.04,y:8.26,z:0.70},{x:-5.64,y:6.76,z:0.70}]},
    {id:9,x:-8.15,y:2.97,z:0.70,ends:[{x:-7.64,y:4.38,z:0.70},{x:-8.67,y:1.56,z:0.70}]},
    {id:10,x:-6.62,y:-1.29,z:-0.62,ends:[{x:-6.91,y:0.19,z:-0.62},{x:-6.34,y:-2.76,z:-0.62}]},
    {id:11,x:-3.17,y:-5.96,z:-0.62,ends:[{x:-4.49,y:-5.25,z:-0.62},{x:-1.84,y:-6.66,z:-0.62}]},
    {id:12,x:2.74,y:-6.16,z:-0.62,ends:[{x:1.37,y:-6.77,z:-0.62},{x:4.11,y:-5.55,z:-0.62}]},
    {id:13,x:6.52,y:-1.75,z:-0.62,ends:[{x:6.13,y:-3.19,z:-0.62},{x:6.90,y:-0.30,z:-0.62}]},
    {id:14,x:5.46,y:3.97,z:-0.62,ends:[{x:6.34,y:2.75,z:-0.62},{x:4.58,y:5.18,z:-0.62}]},
    {id:15,x:0.24,y:6.74,z:-0.62,ends:[{x:1.73,y:6.69,z:-0.62},{x:-1.26,y:6.79,z:-0.62}]},
    {id:16,x:-5.09,y:4.43,z:-0.62,ends:[{x:-4.11,y:5.56,z:-0.62},{x:-6.08,y:3.29,z:-0.62}]},
    {id:17,x:-3.79,y:-2.75,z:-1.57,ends:[{x:-4.67,y:-1.54,z:-1.57},{x:-2.91,y:-3.97,z:-1.57}]},
    {id:18,x:1.45,y:-4.46,z:-1.57,ends:[{x:0.02,y:-4.92,z:-1.57},{x:2.87,y:-3.99,z:-1.57}]},
    {id:19,x:4.69,y:0,z:-1.57,ends:[{x:4.69,y:-1.50,z:-1.57},{x:4.69,y:1.50,z:-1.57}]},
    {id:20,x:1.45,y:4.46,z:-1.57,ends:[{x:2.87,y:3.99,z:-1.57},{x:0.02,y:4.92,z:-1.57}]},
    {id:21,x:-3.79,y:2.75,z:-1.57,ends:[{x:-2.91,y:3.97,z:-1.57},{x:-4.67,y:1.54,z:-1.57}]},
    {id:22,x:0,y:-2.14,z:-2.23,ends:[{x:-1.50,y:-2.14,z:-2.23},{x:1.50,y:-2.14,z:-2.23}]},
    {id:23,x:0,y:2.14,z:-2.23,ends:[{x:1.50,y:2.14,z:-2.23},{x:-1.50,y:2.14,z:-2.23}]},
    {id:24,x:0,y:0,z:-2.40,ends:[{x:-1.50,y:0,z:-2.40},{x:1.50,y:0,z:-2.40}]}
  ],
  22: [
    {id:1,x:-8.99,y:0,z:0.96,ends:[{x:-8.99,y:1.50,z:0.96},{x:-8.99,y:-1.50,z:0.96}]},
    {id:2,x:-6.36,y:-6.36,z:0.96,ends:[{x:-7.42,y:-5.29,z:0.96},{x:-5.29,y:-7.42,z:0.96}]},
    {id:3,x:0,y:-8.99,z:0.96,ends:[{x:-1.50,y:-8.99,z:0.96},{x:1.50,y:-8.99,z:0.96}]},
    {id:4,x:6.36,y:-6.36,z:0.96,ends:[{x:5.29,y:-7.42,z:0.96},{x:7.42,y:-5.29,z:0.96}]},
    {id:5,x:8.99,y:0,z:0.96,ends:[{x:8.99,y:-1.50,z:0.96},{x:8.99,y:1.50,z:0.96}]},
    {id:6,x:6.36,y:6.36,z:0.96,ends:[{x:7.42,y:5.29,z:0.96},{x:5.29,y:7.42,z:0.96}]},
    {id:7,x:0,y:8.99,z:0.96,ends:[{x:1.50,y:8.99,z:0.96},{x:-1.50,y:8.99,z:0.96}]},
    {id:8,x:-6.36,y:6.36,z:0.96,ends:[{x:-5.29,y:7.42,z:0.96},{x:-7.42,y:5.29,z:0.96}]},
    {id:9,x:-7.07,y:-1.12,z:-0.38,ends:[{x:-7.30,y:0.36,z:-0.38},{x:-6.84,y:-2.60,z:-0.38}]},
    {id:10,x:-2.91,y:-6.54,z:-0.38,ends:[{x:-4.28,y:-5.93,z:-0.38},{x:-1.54,y:-7.15,z:-0.38}]},
    {id:11,x:4.41,y:-5.64,z:-0.38,ends:[{x:3.23,y:-6.56,z:-0.38},{x:5.59,y:-4.72,z:-0.38}]},
    {id:12,x:7.13,y:0.62,z:-0.38,ends:[{x:7.26,y:-0.87,z:-0.38},{x:7.00,y:2.12,z:-0.38}]},
    {id:13,x:3.25,y:6.38,z:-0.38,ends:[{x:4.59,y:5.70,z:-0.38},{x:1.91,y:7.06,z:-0.38}]},
    {id:14,x:-4.60,y:5.48,z:-0.38,ends:[{x:-3.45,y:6.45,z:-0.38},{x:-5.75,y:4.52,z:-0.38}]},
    {id:15,x:-3.31,y:-3.31,z:-1.57,ends:[{x:-4.37,y:-2.25,z:-1.57},{x:-2.25,y:-4.37,z:-1.57}]},
    {id:16,x:3.31,y:-3.31,z:-1.57,ends:[{x:2.25,y:-4.37,z:-1.57},{x:4.37,y:-2.25,z:-1.57}]},
    {id:17,x:3.31,y:3.31,z:-1.57,ends:[{x:4.37,y:2.25,z:-1.57},{x:2.25,y:4.37,z:-1.57}]},
    {id:18,x:-3.31,y:3.31,z:-1.57,ends:[{x:-2.25,y:4.37,z:-1.57},{x:-4.37,y:2.25,z:-1.57}]},
    {id:19,x:0,y:-2.14,z:-2.23,ends:[{x:-1.50,y:-2.14,z:-2.23},{x:1.50,y:-2.14,z:-2.23}]},
    {id:20,x:0,y:2.14,z:-2.23,ends:[{x:1.50,y:2.14,z:-2.23},{x:-1.50,y:2.14,z:-2.23}]},
    {id:21,x:0,y:0,z:-2.40,ends:[{x:-1.50,y:0,z:-2.40},{x:1.50,y:0,z:-2.40}]}
  ]
};

// Reference geometry factor G_L(r0 = 1 cm, theta0 = pi/2)
export const G_REF_L = (() => {
  const r = 1.0;
  const L = ISOTOPE_CONSTANTS.L;
  return (Math.atan(L / (2 * r)) - Math.atan(-L / (2 * r))) / (L * r);
})();

/**
 * Linear interpolation of TG-43 radial dose function g(r) (r in cm).
 */
export function calculate_g(rCm, isPoint = false) {
  const data = isPoint ? G_TABLE.point : G_TABLE.line;
  const rs = G_TABLE.r;
  if (rCm <= rs[0]) return data[0];
  if (rCm >= rs[rs.length - 1]) return data[data.length - 1];
  let i = 0;
  while (i < rs.length - 2 && rCm > rs[i + 1]) i++;
  return data[i] + ((rCm - rs[i]) * (data[i + 1] - data[i])) / (rs[i + 1] - rs[i]);
}

/**
 * Bilinear interpolation of TG-43 2D anisotropy function F(r, theta) (r in cm, theta in deg).
 */
export function calculate_F(rCm, thetaDeg, isPoint = false) {
  if (isPoint) return 1.0;
  const t = thetaDeg > 90 ? 180 - thetaDeg : Math.max(0, thetaDeg);
  const reff = Math.max(0.5, Math.min(rCm, 7.0));
  let i = 0;
  while (i < F_TABLE.r.length - 2 && reff > F_TABLE.r[i + 1]) i++;
  let j = 0;
  while (j < F_TABLE.theta.length - 2 && t > F_TABLE.theta[j + 1]) j++;
  const r1 = F_TABLE.r[i], r2 = F_TABLE.r[i + 1];
  const t1 = F_TABLE.theta[j], t2 = F_TABLE.theta[j + 1];
  const Q11 = F_TABLE.data[j][i], Q12 = F_TABLE.data[j][i + 1];
  const Q21 = F_TABLE.data[j + 1][i], Q22 = F_TABLE.data[j + 1][i + 1];
  const f1 = Q11 + ((reff - r1) * (Q12 - Q11)) / (r2 - r1);
  const f2 = Q21 + ((reff - r1) * (Q22 - Q21)) / (r2 - r1);
  return f1 + ((t - t1) * (f2 - f1)) / (t2 - t1);
}

/**
 * Published EGSnrc (egs_brachy) central-axis heterogeneity correction factor (HCF)
 * for IsoAid IAI-125A COMS plaques (Modulay gold backing + Silastic insert + interseed)
 * vs depth z (mm from inner sclera) and COMS plaque diameter (10–22 mm).
 * Ref: Lee YC, Nik Akhtar M, Kim Y, Jung JW. Brachytherapy 23(3):377–386 (2024), Table 3.
 */
export function interpolateTg129HetFactor(zMm, plaqueSize = 16) {
  const zs = TG129_HET_DEPTH_TABLE.zMm;
  const rs = TG129_HET_DEPTH_TABLE.bySize[plaqueSize] || TG129_HET_DEPTH_TABLE.ratio;
  if (zMm <= zs[0]) return rs[0];
  if (zMm >= zs[zs.length - 1]) return rs[rs.length - 1];
  let i = 0;
  while (i < zs.length - 2 && zMm > zs[i + 1]) i++;
  return rs[i] + ((zMm - zs[i]) * (rs[i + 1] - rs[i])) / (zs[i + 1] - zs[i]);
}

/**
 * Decay-corrected effective treatment hours T_eff = (1 - exp(-lambda * t)) / lambda.
 */
export function computeEffectiveHours(durationHours) {
  if (!Number.isFinite(durationHours) || durationHours <= 0) return 0;
  return (1 - Math.exp(-LAMBDA_DECAY_PER_H * durationHours)) / LAMBDA_DECAY_PER_H;
}

/**
 * Inverse of computeEffectiveHours: given required T_eff (h), solve exact implant duration (h).
 */
export function solveDurationFromEffectiveHours(tEffHours) {
  if (!Number.isFinite(tEffHours) || tEffHours <= 0) return 0;
  const arg = 1 - LAMBDA_DECAY_PER_H * tEffHours;
  if (arg <= 0.0001) return Infinity; // Cannot achieve with I-125 decay even at infinite time
  return -Math.log(arg) / LAMBDA_DECAY_PER_H;
}

/**
 * Get all seed slots for a given COMS plaque configuration, precomputing unit axis vectors
 * in cm for fast TG-43 evaluation.
 * Note: Plaque rotation is handled by the 3D plaqueFrame itself; here coordinates stay in
 * canonical plaque-local space (+X = notch side).
 */
export function getPlaqueSeeds({
  plaqueMode = 'coms',
  customPlaqueId = 'conformer09',
  size = 16,
  isNotched = false,
  dataset = 'ps',
  disabledIds = null
}) {
  const isCustom = plaqueMode === 'custom';
  const baseMap = dataset === 'tg129' ? TG129_DATA : PS_DATA;
  const raw = isCustom
    ? getCustomPlaqueDef(customPlaqueId).seeds
    : (baseMap[size] || baseMap[16]);
  const notchId = (!isCustom && isNotched && NOTCH_REMOVAL_MAP[size]) ? NOTCH_REMOVAL_MAP[size] : null;
  const disabledSet = disabledIds instanceof Set ? disabledIds : new Set(disabledIds || []);

  const allSlots = [];
  const activeSeeds = [];
  let displayIdx = 1;

  for (const s of raw) {
    const isNotchRemoved = notchId !== null && s.id === notchId;
    const isUserDisabled = !isNotchRemoved && disabledSet.has(s.id);
    const isActive = !isNotchRemoved && !isUserDisabled;

    // Precompute cm center and unit direction vector u
    const sxCm = s.x * 0.1;
    const syCm = s.y * 0.1;
    const szCm = s.z * 0.1;
    const dx = s.ends[1].x - s.ends[0].x;
    const dy = s.ends[1].y - s.ends[0].y;
    const dz = s.ends[1].z - s.ends[0].z;
    const len = Math.hypot(dx, dy, dz) || 1;

    const slot = {
      id: s.id,
      displayId: isNotchRemoved ? null : displayIdx++,
      x: s.x,
      y: s.y,
      z: s.z,
      ends: s.ends,
      sxCm,
      syCm,
      szCm,
      ux: dx / len,
      uy: dy / len,
      uz: dz / len,
      isNotchRemoved,
      isUserDisabled,
      isActive
    };
    allSlots.push(slot);
    if (isActive) activeSeeds.push(slot);
  }

  return {
    allSlots,
    activeSeeds,
    notchRemovedId: notchId,
    totalCapacity: raw.length - (notchId !== null ? 1 : 0)
  };
}

/**
 * Evaluate exact TG-43U1 dose rate (cGy/h per 1 U) from a single seed to a point (pxMm, pyMm, pzMm)
 * in plaque-local coordinates (mm, origin at inner sclera, +z inward).
 */
export function evaluateSingleSeedTG43(seed, pxMm, pyMm, pzMm, isPoint = false) {
  const rx = pxMm * 0.1 - seed.sxCm;
  const ry = pyMm * 0.1 - seed.syCm;
  const rz = pzMm * 0.1 - seed.szCm;
  const r = Math.max(0.05, Math.hypot(rx, ry, rz)); // clamp 0.5 mm min to avoid singularity inside capsule

  const g = calculate_g(r, isPoint);
  let G, F, thetaDeg;

  if (isPoint) {
    G = 1 / (r * r);
    F = 1.0;
    thetaDeg = 90.0;
  } else {
    const dot = rx * seed.ux + ry * seed.uy + rz * seed.uz;
    const cosT = Math.max(-1, Math.min(1, dot / r));
    const theta = Math.acos(cosT);
    thetaDeg = (theta * 180) / Math.PI;
    const st = Math.sin(theta);
    const L = ISOTOPE_CONSTANTS.L;
    if (Math.abs(st) < 1e-4) {
      const denom = Math.max(1e-4, r * r - (L * 0.5) * (L * 0.5));
      G = 1 / denom;
    } else {
      const rCos = r * cosT;
      const rSin = r * st;
      G = (Math.atan((rCos + L * 0.5) / rSin) - Math.atan((rCos - L * 0.5) / rSin)) / (L * rSin);
    }
    F = calculate_F(r, thetaDeg, false);
  }

  const gref = isPoint ? 1.0 : G_REF_L;
  // cGy/h per 1 U
  const rateCGyPerHPerU = ISOTOPE_CONSTANTS.Lambda * (G / gref) * g * F;
  return { rMm: r * 10, thetaDeg, g, G, F, rateCGyPerHPerU };
}

/**
 * Analytical gold-lip collimation transmission factor for a ray from seed to point (mm)
 * in plaque-local coordinates (z = 0 inner sclera, R_out = 12 mm at z = -1 mm).
 */
function computeLipCollimationTransmission(seed, pxMm, pyMm, pzMm, plaqueSizeMm) {
  const halfR = plaqueSizeMm * 0.5;
  const rOuter = 12.0;
  // Z coordinate of plaque rim lip where it meets outer sclera (z_lip = 11 - sqrt(12^2 - R_p^2))
  const rClamp = Math.min(halfR, rOuter - 0.1);
  const zLip = 11.0 - Math.sqrt(rOuter * rOuter - rClamp * rClamp);

  // If point is behind the plaque backing sphere (outside globe behind plaque), heavily shielded
  const distFromCenter = Math.hypot(pxMm, pyMm, 11.0 - pzMm);
  if (distFromCenter > 13.8 && pzMm < zLip) {
    return 0.04;
  }

  // Ray-plane intersection at z = zLip (only if ray goes from seed behind lip to point ahead of lip)
  const dz = pzMm - seed.z;
  if (dz > 0.05 && seed.z < zLip && pzMm > zLip) {
    const t = (zLip - seed.z) / dz;
    const ix = seed.x + t * (pxMm - seed.x);
    const iy = seed.y + t * (pyMm - seed.y);
    const rInt = Math.hypot(ix, iy);
    // Inner aperture radius of gold lip (0.5 mm wall thickness)
    const rAperture = Math.max(2.0, halfR - 0.5);
    if (rInt > rAperture) {
      // Smooth 0.4 mm penumbra transition into 0.5 mm Modulay gold attenuation (~5% transmission at 28 keV)
      const excess = rInt - rAperture;
      const frac = Math.min(1, excess / 0.4);
      return 1.0 - 0.94 * frac;
    }
  }
  return 1.0;
}

/**
 * Complete 3D COMS Dose Field evaluator (exact multi-seed TG-43 + optional TG-129 heterogeneity).
 * Provides both exact analytical evaluation and fast trilinearly-interpolated 3D grid sampling
 * for interactive 2D slices and 3D isodose shells.
 */
export class ComsDoseField {
  constructor({
    plaqueMode = 'coms',
    customPlaqueId = 'conformer09',
    size = 16,
    isNotched = false,
    dataset = 'ps',
    model = 'line',
    medium = 'tg43', // 'tg43' (Homogeneous Water) | 'tg129_het' (Heterogeneous COMS Plaque)
    disabledIds = null
  }) {
    this.plaqueMode = plaqueMode;
    this.customPlaqueId = customPlaqueId;
    this.isCustom = plaqueMode === 'custom';
    this.size = this.isCustom ? 24 : size;
    this.isNotched = this.isCustom ? false : isNotched;
    this.dataset = dataset;
    this.model = model;
    // BioMed Clear Resin custom plaques have NO gold backing -> always water-equivalent TG-43U1
    this.medium = this.isCustom ? 'tg43' : medium;
    this.isPoint = model === 'point';
    this.isHet = !this.isCustom && medium === 'tg129_het';

    const { allSlots, activeSeeds, notchRemovedId, totalCapacity } = getPlaqueSeeds({
      plaqueMode,
      customPlaqueId,
      size,
      isNotched,
      dataset,
      disabledIds
    });
    this.allSlots = allSlots;
    this.activeSeeds = activeSeeds;
    this.notchRemovedId = notchRemovedId;
    this.totalCapacity = totalCapacity;
  }

  /**
   * Exact analytical dose rate (Gy/h per 1 U/seed) at plaque-local point (x, y, z) in mm.
   */
  sampleRateGyPerHPerU(xMm, yMm, zMm, forceMedium = null) {
    const useHet = this.isCustom ? false : (forceMedium ? forceMedium === 'tg129_het' : this.isHet);
    let sumCGy = 0;
    const hetDepthFactor = useHet ? interpolateTg129HetFactor(zMm, this.size) : 1.0;

    for (let i = 0; i < this.activeSeeds.length; i++) {
      const s = this.activeSeeds[i];
      const res = evaluateSingleSeedTG43(s, xMm, yMm, zMm, this.isPoint);
      let contrib = res.rateCGyPerHPerU;
      if (useHet) {
        const lipT = computeLipCollimationTransmission(s, xMm, yMm, zMm, this.size);
        contrib *= hetDepthFactor * lipT;
      }
      sumCGy += contrib;
    }
    return sumCGy * 0.01; // cGy/h -> Gy/h per U/seed
  }

  /**
   * Detailed seed-by-seed breakdown at a target point (e.g., Rx point) for Physics 2nd Check table.
   */
  evaluateSeedBreakdown(xMm, yMm, zMm, seedActivityU, tEffHours) {
    const hetDepthFactor = this.isHet ? interpolateTg129HetFactor(zMm, this.size) : 1.0;
    const rows = [];
    let totalGy = 0;

    for (const s of this.activeSeeds) {
      const res = evaluateSingleSeedTG43(s, xMm, yMm, zMm, this.isPoint);
      const lipT = this.isHet ? computeLipCollimationTransmission(s, xMm, yMm, zMm, this.size) : 1.0;
      const hetF = this.isHet ? hetDepthFactor * lipT : 1.0;
      const doseGy = (seedActivityU * res.rateCGyPerHPerU * hetF * tEffHours) * 0.01;
      totalGy += doseGy;
      rows.push({
        id: s.id,
        displayId: s.displayId,
        x: s.x,
        y: s.y,
        z: s.z,
        rMm: res.rMm,
        thetaDeg: res.thetaDeg,
        g: res.g,
        G: res.G,
        F: res.F,
        hetF,
        doseGy
      });
    }
    return { rows, totalGy };
  }

  /**
   * Every point in the eye is analytically scored (no bounded grid clipping).
   */
  containsPoint() {
    return true;
  }

  /**
   * Build a fast 3D volume grid (Gy/h per U/seed) covering the plaque + entire eye
   * for smooth 3D isodose shells & rapid 2D slice rendering.
   * Plaque-local bounds: x,y in [-14, 14] mm (29 pts, 1 mm), z in [-2, 24] mm (27 pts, 1 mm).
   */
  buildFastGrid3D() {
    const nx = 29, ny = 29, nz = 27;
    const xMin = -14, xMax = 14;
    const yMin = -14, yMax = 14;
    const zMin = -2, zMax = 24;
    const dx = (xMax - xMin) / (nx - 1);
    const dy = (yMax - yMin) / (ny - 1);
    const dz = (zMax - zMin) / (nz - 1);

    const data = new Float32Array(nx * ny * nz);
    for (let iz = 0; iz < nz; iz++) {
      const z = zMin + iz * dz;
      for (let iy = 0; iy < ny; iy++) {
        const y = yMin + iy * dy;
        for (let ix = 0; ix < nx; ix++) {
          const x = xMin + ix * dx;
          data[iz * ny * nx + iy * nx + ix] = this.sampleRateGyPerHPerU(x, y, z);
        }
      }
    }

    const sampleGrid = (x, y, z) => {
      if (x < xMin || x > xMax || y < yMin || y > yMax || z < zMin || z > zMax) {
        return this.sampleRateGyPerHPerU(x, y, z);
      }
      const fx = (x - xMin) / dx;
      const fy = (y - yMin) / dy;
      const fz = (z - zMin) / dz;
      const ix = Math.min(nx - 2, Math.max(0, Math.floor(fx)));
      const iy = Math.min(ny - 2, Math.max(0, Math.floor(fy)));
      const iz = Math.min(nz - 2, Math.max(0, Math.floor(fz)));
      const tx = fx - ix, ty = fy - iy, tz = fz - iz;

      const idx = (a, b, c) => c * ny * nx + b * nx + a;
      const c000 = data[idx(ix, iy, iz)];
      const c100 = data[idx(ix + 1, iy, iz)];
      const c010 = data[idx(ix, iy + 1, iz)];
      const c110 = data[idx(ix + 1, iy + 1, iz)];
      const c001 = data[idx(ix, iy, iz + 1)];
      const c101 = data[idx(ix + 1, iy, iz + 1)];
      const c011 = data[idx(ix, iy + 1, iz + 1)];
      const c111 = data[idx(ix + 1, iy + 1, iz + 1)];

      const c00 = c000 + tx * (c100 - c000);
      const c10 = c010 + tx * (c110 - c010);
      const c01 = c001 + tx * (c101 - c001);
      const c11 = c011 + tx * (c111 - c011);
      const c0 = c00 + ty * (c10 - c00);
      const c1 = c01 + ty * (c11 - c01);
      return c0 + tz * (c1 - c0);
    };

    return { nx, ny, nz, xMin, xMax, yMin, yMax, zMin, zMax, dx, dy, dz, data, sampleGrid };
  }
}

/**
 * Standard COMS Central-Axis Reference Points (mm from inner sclera along +z).
 */
export const COMS_REF_POINTS = [
  { id: 'ext_sclera', name: 'External Sclera (-1 mm)', shortName: 'Ext. Sclera (-1 mm)', zMm: -1.0, color: '#64748b' },
  { id: 'sclera',     name: 'Inner Sclera (0 mm)',      shortName: 'Inner Sclera (0 mm)', zMm:  0.0, color: '#8b5cf6' },
  { id: 'coms_5mm',   name: 'COMS Reference (5 mm)',    shortName: 'COMS Ref (5 mm)',     zMm:  5.0, color: '#10b981' },
  { id: 'eye_origin', name: 'Eye Origin (11 mm)',       shortName: 'Eye Origin (11 mm)',  zMm: 11.0, color: '#f59e0b' },
  { id: 'opp_retina', name: 'Opposite Retina (22 mm)',  shortName: 'Opp. Retina (22 mm)', zMm: 22.0, color: '#06b6d4' }
];
export const COMS_RX_POINT_COLOR = '#dc2626';

/**
 * Solve the full COMS 1D/3D treatment plan given user inputs and solver mode:
 *   solveMode:
 *     - 'activity' : Given rxDoseGy & durationHours -> solves required seedActivityU (U/seed)
 *     - 'duration' : Given rxDoseGy & seedActivityU -> solves required durationHours (h)
 *     - 'dose'     : Given seedActivityU & durationHours -> solves delivered rxDoseGy (Gy)
 */
export function solveComsPlan({
  plaqueMode = 'coms',
  customPlaqueId = 'conformer09',
  customRxTarget = 'horizontal',
  plaqueSize = 16,
  isNotched = false,
  dataset = 'ps',
  model = 'line',
  medium = 'tg43',
  disabledIds = null,
  solveMode = 'activity',
  rxDoseGy = 85.0,
  rxDepthMm = 5.0,
  seedActivityU = 4.0,
  durationHours = 101.0
}) {
  const isCustom = plaqueMode === 'custom';
  const doseField = new ComsDoseField({
    plaqueMode,
    customPlaqueId,
    size: plaqueSize,
    isNotched,
    dataset,
    model,
    medium,
    disabledIds
  });

  let rxPointLocal = { x: 0, y: 0, z: rxDepthMm, label: `Rx (${rxDepthMm.toFixed(1)} mm)` };
  let customRxInfo = null;
  let rateRxPerU = 0;
  let rateRxPerUTg43 = 0;
  let rateRxPerUHet = 0;

  if (isCustom) {
    const activeIds = doseField.activeSeeds.map((s) => s.id);
    customRxInfo = getCustomRxEvaluationPoints(customPlaqueId, rxDepthMm, customRxTarget, activeIds);
    rxPointLocal = customRxInfo.primary;
    const pts = customRxInfo.points;
    let sumRate = 0;
    for (const pt of pts) {
      sumRate += doseField.sampleRateGyPerHPerU(pt.x, pt.y, pt.z, 'tg43');
    }
    rateRxPerU = pts.length > 0 ? sumRate / pts.length : 0;
    rateRxPerUTg43 = rateRxPerU;
    rateRxPerUHet = rateRxPerU; // No gold backing -> TG-43U1 water-equivalent
  } else {
    rateRxPerU = doseField.sampleRateGyPerHPerU(0, 0, rxDepthMm);
    rateRxPerUTg43 = doseField.sampleRateGyPerHPerU(0, 0, rxDepthMm, 'tg43');
    rateRxPerUHet = doseField.sampleRateGyPerHPerU(0, 0, rxDepthMm, 'tg129_het');
  }

  let finalRxDoseGy = rxDoseGy;
  let finalSeedActivityU = seedActivityU;
  let finalDurationHours = durationHours;
  let tEffHours = computeEffectiveHours(durationHours);
  let durationFeasible = true;

  if (solveMode === 'activity') {
    tEffHours = computeEffectiveHours(durationHours);
    finalSeedActivityU = (rateRxPerU > 0 && tEffHours > 0)
      ? rxDoseGy / (rateRxPerU * tEffHours)
      : 0;
  } else if (solveMode === 'duration') {
    const reqTEff = (rateRxPerU > 0 && seedActivityU > 0)
      ? rxDoseGy / (rateRxPerU * seedActivityU)
      : 0;
    const solvedH = solveDurationFromEffectiveHours(reqTEff);
    if (!Number.isFinite(solvedH) || solvedH > 2000) {
      durationFeasible = false;
      finalDurationHours = 0;
      tEffHours = 0;
    } else {
      finalDurationHours = solvedH;
      tEffHours = reqTEff;
    }
  } else {
    // solveMode === 'dose'
    tEffHours = computeEffectiveHours(durationHours);
    finalRxDoseGy = finalSeedActivityU * rateRxPerU * tEffHours;
  }

  // Multiplier to convert rate (Gy/h per U/seed) -> total integrated dose (Gy)
  const doseScaleGyPerUnitRate = finalSeedActivityU * tEffHours;
  const rxDoseRateCGyPerH = finalSeedActivityU * rateRxPerU * 100.0; // cGy/h at implant

  // Evaluate standard COMS central-axis points (both primary medium and TG-43 vs TG-129 comparison)
  const comsPoints = {};
  const comsPointsTg43 = {};
  const comsPointsHet = {};
  for (const pt of COMS_REF_POINTS) {
    comsPoints[pt.id] = doseField.sampleRateGyPerHPerU(0, 0, pt.zMm) * doseScaleGyPerUnitRate;
    comsPointsTg43[pt.id] = doseField.sampleRateGyPerHPerU(0, 0, pt.zMm, 'tg43') * doseScaleGyPerUnitRate;
    comsPointsHet[pt.id] = doseField.sampleRateGyPerHPerU(0, 0, pt.zMm, 'tg129_het') * doseScaleGyPerUnitRate;
  }
  comsPoints.rx = rateRxPerU * doseScaleGyPerUnitRate;
  comsPointsTg43.rx = rateRxPerUTg43 * doseScaleGyPerUnitRate;
  comsPointsHet.rx = rateRxPerUHet * doseScaleGyPerUnitRate;

  const activeCount = doseField.activeSeeds.length;
  const totalActivityU = finalSeedActivityU * activeCount;
  const seedActivityMci = finalSeedActivityU / ISOTOPE_CONSTANTS.U_PER_MCI;
  const totalActivityMci = totalActivityU / ISOTOPE_CONSTANTS.U_PER_MCI;

  const hetVsTg43Pct = rateRxPerUTg43 > 0
    ? ((rateRxPerUHet - rateRxPerUTg43) / rateRxPerUTg43) * 100.0
    : 0;

  const seedBreakdownRx = doseField.evaluateSeedBreakdown(
    rxPointLocal.x, rxPointLocal.y, rxPointLocal.z, finalSeedActivityU, tEffHours
  );

  // Build 1D PDD curve along central axis (COMS) or radially inward under the Horizontal Ring (Custom)
  const pddCurve = [];
  if (isCustom) {
    const def = getCustomPlaqueDef(customPlaqueId);
    const thetaHoriz = def.rxThetaHorizRad || Math.asin(Math.min(0.95, 10.55 / def.seedRadiusStlMm));
    const zOriginLocal = 11.0 - def.seatOffsetZMm;
    for (let d = 0; d <= 22.001; d += 0.5) {
      const rP = def.innerRadiusStlMm - d;
      const px = rP * Math.sin(thetaHoriz);
      const pz = zOriginLocal - rP * Math.cos(thetaHoriz);
      const gy = doseField.sampleRateGyPerHPerU(px, 0, pz, 'tg43') * doseScaleGyPerUnitRate;
      pddCurve.push({ zMm: Number(d.toFixed(1)), tg43Gy: gy, hetGy: gy });
    }
  } else {
    for (let z = 0; z <= 22.001; z += 0.5) {
      pddCurve.push({
        zMm: Number(z.toFixed(1)),
        tg43Gy: doseField.sampleRateGyPerHPerU(0, 0, z, 'tg43') * doseScaleGyPerUnitRate,
        hetGy: doseField.sampleRateGyPerHPerU(0, 0, z, 'tg129_het') * doseScaleGyPerUnitRate
      });
    }
  }

  const customCorneaCenterGy = (isCustom && customRxInfo)
    ? doseField.sampleRateGyPerHPerU(
        customRxInfo.corneaCenterPt.x,
        customRxInfo.corneaCenterPt.y,
        customRxInfo.corneaCenterPt.z,
        'tg43'
      ) * doseScaleGyPerUnitRate
    : null;

  return {
    doseField,
    plaqueMode,
    customPlaqueId: isCustom ? customPlaqueId : null,
    customRxTarget: isCustom ? customRxTarget : null,
    rxPointLocal,
    customRxInfo,
    customCorneaCenterGy,
    solveMode,
    rxDoseGy: finalRxDoseGy,
    rxDepthMm,
    seedActivityU: finalSeedActivityU,
    seedActivityMci,
    totalActivityU,
    totalActivityMci,
    durationHours: finalDurationHours,
    tEffHours,
    durationFeasible,
    rxDoseRateCGyPerH,
    doseScaleGyPerUnitRate,
    activeCount,
    totalCapacity: doseField.totalCapacity,
    comsPoints,
    comsPointsTg43,
    comsPointsHet,
    hetVsTg43Pct,
    seedBreakdownRx,
    pddCurve
  };
}
