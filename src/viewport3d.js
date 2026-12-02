import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EYE_ANATOMY, clockAndLimbusToNormal, getOpticDiscNormal, buildLocalFrameFromNormal, buildTumorFrameFromNormal, evaluateTumorProfile } from './eyeModel.js';

const DEG2RAD = Math.PI / 180;

/**
 * Unified Rx-calibrated dosimetry colormap aligned 1:1 with Isodose Contour lines:
 *   10% Rx -> Blue   (#0284c7)
 *   25% Rx -> Green  (#16a34a)
 *   50% Rx -> Orange (#ea580c)
 *  100% Rx -> Red    (#dc2626)
 * fracRx = dose / rxDoseGy -> [r, g, b, a] (0..255)
 */
export function doseColorRGBA(fracRx, alphaMax = 210) {
  if (fracRx <= 0.05) return [0, 0, 0, 0];
  const lerp = (a, b, u) => Math.round(a + (b - a) * u);
  let r, g, b;
  if (fracRx < 0.10) {
    // Soft fade-in to 10% Blue (#0284c7)
    r = 2; g = 132; b = 199;
  } else if (fracRx < 0.25) {
    // 10% Blue (#0284c7) -> 25% Green (#16a34a)
    const u = (fracRx - 0.10) / 0.15;
    r = lerp(2, 22, u); g = lerp(132, 163, u); b = lerp(199, 74, u);
  } else if (fracRx < 0.50) {
    // 25% Green (#16a34a) -> 50% Orange (#ea580c)
    const u = (fracRx - 0.25) / 0.25;
    r = lerp(22, 234, u); g = lerp(163, 88, u); b = lerp(74, 12, u);
  } else if (fracRx < 1.00) {
    // 50% Orange (#ea580c) -> 100% Red (#dc2626)
    const u = (fracRx - 0.50) / 0.50;
    r = lerp(234, 220, u); g = lerp(88, 38, u); b = lerp(12, 38, u);
  } else {
    // >= 100% Rx: deep crimson (#dc2626 -> #b91c1c)
    const u = Math.min(1, (fracRx - 1.00) / 0.60);
    r = lerp(220, 185, u); g = lerp(38, 28, u); b = lerp(38, 28, u);
  }
  // Smooth alpha ramp from 5% -> 25% Rx so low-dose fringes stay subtle while >=25% is crisp
  const aScale = fracRx < 0.10
    ? ((fracRx - 0.05) / 0.05) * 0.45
    : Math.min(1, 0.45 + ((fracRx - 0.10) / 0.40) * 0.55);
  const a = Math.round(alphaMax * aScale);
  return [r, g, b, a];
}

export class EyeViewport3D {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf4f7fb);

    const w = container.clientWidth || 640;
    const h = container.clientHeight || 480;

    this.camera = new THREE.PerspectiveCamera(36, w / h, 0.1, 300);
    this.camera.position.set(-28, 12, -26);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.sortObjects = true;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 115;
    this.controls.target.set(0, 0, 0);

    // Lighting
    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.95);
    this.scene.add(hemi);
    const dir1 = new THREE.DirectionalLight(0xffffff, 1.05);
    dir1.position.set(25, 30, 35);
    this.scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0x93c5fd, 0.5);
    dir2.position.set(-30, -20, -25);
    this.scene.add(dir2);

    // Scene groups
    this.eyeGroup = new THREE.Group();
    this.tumorGroup = new THREE.Group();
    this.plaqueGroup = new THREE.Group();
    this.seedsGroup = new THREE.Group();
    this.isodoseGroup = new THREE.Group();
    this.dosePlaneMerGroup = new THREE.Group();
    this.dosePlaneTransGroup = new THREE.Group();
    this.doseGridGroup = new THREE.Group();

    this.scene.add(this.eyeGroup);
    this.scene.add(this.tumorGroup);
    this.scene.add(this.plaqueGroup);
    this.plaqueGroup.add(this.seedsGroup);
    this.plaqueGroup.add(this.isodoseGroup);
    this.plaqueGroup.add(this.dosePlaneMerGroup);
    this.plaqueGroup.add(this.dosePlaneTransGroup);
    this.plaqueGroup.add(this.doseGridGroup);

    this.layerVisibility = {
      sclera: true,
      cornea: true,
      iris: true,
      lens: true,
      ciliary: true,
      retina: false,
      macula: true,
      opticNerve: true,
      tumor: true,
      plaque: true,
      seeds: true,
      dosePlaneMer: true,
      dosePlaneTrans: false,
      doseGrid: false
    };

    this._lastPlaqueFrame = null;
    this._currentPreset = 'plaque';
    this._buildStaticEyeParts('OD');
    this._setupResize();
    this._animate();
  }

  /**
   * Compute unobstructed region (avoiding top-left layer legend & bottom legend)
   * and apply PerspectiveCamera.setViewOffset so the 3D eye sits cleanly to the right
   * of the legend while keeping OrbitControls centered on (0, 0, 0).
   */
  _getLegendClearance(w, h) {
    const leftPad = w >= 300 ? Math.min(118, w * 0.27) : 0;
    const bottomPad = h >= 220 ? 28 : 0;
    return {
      leftPad,
      bottomPad,
      usableW: Math.max(140, w - leftPad - 10),
      usableH: Math.max(140, h - bottomPad - 10)
    };
  }

  _applyViewOffset(w, h) {
    if (!w || !h) return;
    const { leftPad, bottomPad } = this._getLegendClearance(w, h);
    const shiftX = leftPad * 0.5;
    const shiftY = bottomPad * 0.5;
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, -shiftX, shiftY, w, h);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Compute dynamic camera distance to fit a bounding sphere of radiusMm cleanly
   * inside the unobstructed viewport area (accounting for legend clearance).
   */
  _fitDistance(radiusMm, ignoreLegend = false) {
    const vFovRad = (this.camera.fov * Math.PI) / 180;
    if (ignoreLegend) {
      const aspect = Math.max(0.4, this.camera.aspect || 1.2);
      const hFovRad = 2 * Math.atan(Math.tan(vFovRad * 0.5) * aspect);
      const limitingFov = Math.min(vFovRad, hFovRad);
      return radiusMm / Math.sin(limitingFov * 0.5);
    }
    const w = this.container.clientWidth || 460;
    const h = this.container.clientHeight || 390;
    const { usableW, usableH } = this._getLegendClearance(w, h);
    const limitingPx = Math.min(usableW, usableH);
    return (radiusMm / Math.sin(vFovRad * 0.5)) * (h / limitingPx);
  }

  _setupResize() {
    const applySize = () => {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w > 0 && h > 0) {
        this._applyViewOffset(w, h);
        this.renderer.setSize(w, h);
      }
    };
    applySize();
    this._resizeObserver = new ResizeObserver(applySize);
    this._resizeObserver.observe(this.container);
  }

  _animate() {
    this._raf = requestAnimationFrame(() => this._animate());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  _clearGroup(group, keepSet = null) {
    for (let i = group.children.length - 1; i >= 0; i--) {
      const obj = group.children[i];
      if (keepSet && keepSet.has(obj)) continue;
      group.remove(obj);
      obj.traverse((node) => {
        if (node.geometry) node.geometry.dispose();
        if (node.material) {
          if (Array.isArray(node.material)) node.material.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
          else {
            if (node.material.map) node.material.map.dispose();
            node.material.dispose();
          }
        }
      });
    }
  }

  _buildStaticEyeParts(eye) {
    this._clearGroup(this.eyeGroup);
    this._currentEye = eye;

    const R_out = EYE_ANATOMY.outerRadiusMm;
    const R_in = EYE_ANATOMY.innerRadiusMm;
    const thetaLimbus = EYE_ANATOMY.limbusThetaDeg * DEG2RAD;

    // 1. Sclera outer shell
    const scleraGeo = new THREE.SphereGeometry(R_out, 64, 48, 0, Math.PI * 2, thetaLimbus, Math.PI - thetaLimbus);
    scleraGeo.rotateX(Math.PI / 2);
    const scleraMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      emissive: 0x334155,
      emissiveIntensity: 0.05,
      transparent: true,
      opacity: 0.14,
      roughness: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.scleraMesh = new THREE.Mesh(scleraGeo, scleraMat);
    this.scleraMesh.renderOrder = 2;
    this.scleraMesh.visible = this.layerVisibility.sclera;
    this.eyeGroup.add(this.scleraMesh);

    // Equator guide ring
    const eqGeo = new THREE.RingGeometry(R_out - 0.03, R_out + 0.03, 64);
    const eqMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.24, side: THREE.DoubleSide });
    this.eqRingMesh = new THREE.Mesh(eqGeo, eqMat);
    this.eqRingMesh.visible = this.layerVisibility.sclera;
    this.eyeGroup.add(this.eqRingMesh);

    // Limbus seam
    const limbusR = R_out * Math.sin(thetaLimbus);
    const limbusZ = R_out * Math.cos(thetaLimbus);
    const limbusGeo = new THREE.TorusGeometry(limbusR, 0.04, 10, 64);
    const limbusMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.35 });
    this.limbusMesh = new THREE.Mesh(limbusGeo, limbusMat);
    this.limbusMesh.position.z = limbusZ;
    this.limbusMesh.visible = this.layerVisibility.cornea;
    this.eyeGroup.add(this.limbusMesh);

    // 2. Cornea anterior dome
    const domeH = EYE_ANATOMY.corneaApexZMm - limbusZ;
    const corneaPts = [];
    for (let i = 0; i <= 20; i++) {
      const f = i / 20;
      corneaPts.push(new THREE.Vector2(f * limbusR, limbusZ + domeH * Math.sqrt(Math.max(0, 1 - f * f))));
    }
    const corneaGeo = new THREE.LatheGeometry(corneaPts, 48);
    corneaGeo.rotateX(Math.PI / 2);
    const corneaMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.16,
      roughness: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.corneaMesh = new THREE.Mesh(corneaGeo, corneaMat);
    this.corneaMesh.renderOrder = 3;
    this.corneaMesh.visible = this.layerVisibility.cornea;
    this.eyeGroup.add(this.corneaMesh);

    // 2b. Iris
    const irisGeo = new THREE.RingGeometry(2.1, limbusR - 0.15, 48);
    const irisMat = new THREE.MeshStandardMaterial({
      color: 0x64748b, transparent: true, opacity: 0.42, roughness: 0.55, side: THREE.DoubleSide, depthWrite: false
    });
    this.irisMesh = new THREE.Mesh(irisGeo, irisMat);
    this.irisMesh.position.z = limbusZ - 0.55;
    this.irisMesh.visible = this.layerVisibility.iris;
    this.eyeGroup.add(this.irisMesh);

    // 2c. Inner Retina shell (OFF by default)
    const retinaGeo = new THREE.SphereGeometry(R_in, 64, 48, 0, Math.PI * 2, 48 * DEG2RAD, Math.PI - 48 * DEG2RAD);
    retinaGeo.rotateX(Math.PI / 2);
    const retinaMat = new THREE.MeshPhysicalMaterial({
      color: 0xfca5a5, transparent: true, opacity: 0.14, roughness: 0.4, side: THREE.DoubleSide, depthWrite: false
    });
    this.retinaMesh = new THREE.Mesh(retinaGeo, retinaMat);
    this.retinaMesh.renderOrder = 1;
    this.retinaMesh.visible = this.layerVisibility.retina;
    this.eyeGroup.add(this.retinaMesh);

    // 3. Lens
    const lensGeo = new THREE.SphereGeometry(1, 32, 24);
    lensGeo.scale(EYE_ANATOMY.lensEquatorialRadiusMm, EYE_ANATOMY.lensEquatorialRadiusMm, EYE_ANATOMY.lensHalfThicknessMm);
    const lensMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8, transparent: true, opacity: 0.52, roughness: 0.15, depthWrite: false
    });
    this.lensMesh = new THREE.Mesh(lensGeo, lensMat);
    this.lensMesh.position.z = EYE_ANATOMY.lensCenterZMm;
    this.lensMesh.visible = this.layerVisibility.lens;
    this.eyeGroup.add(this.lensMesh);

    // 4. Ciliary body
    const cilPts = [];
    const thStart = 31 * DEG2RAD, thEnd = 48 * DEG2RAD, cilThick = 0.75;
    for (let i = 0; i <= 10; i++) {
      const th = thStart + (i / 10) * (thEnd - thStart);
      cilPts.push(new THREE.Vector2(R_in * Math.sin(th), R_in * Math.cos(th)));
    }
    for (let i = 10; i >= 0; i--) {
      const th = thStart + (i / 10) * (thEnd - thStart);
      cilPts.push(new THREE.Vector2((R_in - cilThick) * Math.sin(th), (R_in - cilThick) * Math.cos(th)));
    }
    cilPts.push(cilPts[0].clone());
    const cilGeo = new THREE.LatheGeometry(cilPts, 48);
    cilGeo.rotateX(Math.PI / 2);
    const cilMat = new THREE.MeshStandardMaterial({
      color: 0x8b5cf6, transparent: true, opacity: 0.36, roughness: 0.6, side: THREE.DoubleSide, depthWrite: false
    });
    this.ciliaryMesh = new THREE.Mesh(cilGeo, cilMat);
    this.ciliaryMesh.visible = this.layerVisibility.ciliary;
    this.eyeGroup.add(this.ciliaryMesh);

    // 5. Macula / Fovea
    const macGeo = new THREE.CylinderGeometry(EYE_ANATOMY.maculaRadiusMm, EYE_ANATOMY.maculaRadiusMm, 0.18, 32);
    macGeo.rotateX(Math.PI / 2);
    const macMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0x78350f, roughness: 0.4 });
    this.maculaMesh = new THREE.Mesh(macGeo, macMat);
    this.maculaMesh.position.set(0, 0, -R_in + 0.05);
    this.maculaMesh.visible = this.layerVisibility.macula;
    this.eyeGroup.add(this.maculaMesh);

    // 6. Optic Disc + Optic Nerve
    const odNorm = getOpticDiscNormal(eye);
    const odGeo = new THREE.CylinderGeometry(EYE_ANATOMY.opticDiscRadiusMm, EYE_ANATOMY.opticDiscRadiusMm, 0.25, 28);
    const odMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0x92400e, roughness: 0.35 });
    this.opticDiscMesh = new THREE.Mesh(odGeo, odMat);
    this.opticDiscMesh.position.set(odNorm.x * R_in, odNorm.y * R_in, odNorm.z * R_in);
    this.opticDiscMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(odNorm.x, odNorm.y, odNorm.z));
    this.opticDiscMesh.visible = this.layerVisibility.opticNerve;
    this.eyeGroup.add(this.opticDiscMesh);

    const nerveLen = EYE_ANATOMY.opticNerveLengthMm;
    const nerveGeo = new THREE.CylinderGeometry(EYE_ANATOMY.opticNerveRadiusMm, EYE_ANATOMY.opticNerveRadiusMm * 1.1, nerveLen, 24);
    const nerveMat = new THREE.MeshStandardMaterial({ color: 0xfde68a, transparent: true, opacity: 0.68, roughness: 0.5 });
    this.opticNerveMesh = new THREE.Mesh(nerveGeo, nerveMat);
    const nerveCenterR = R_out + nerveLen * 0.5 - 0.3;
    this.opticNerveMesh.position.set(odNorm.x * nerveCenterR, odNorm.y * nerveCenterR, odNorm.z * nerveCenterR);
    this.opticNerveMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(odNorm.x, odNorm.y, odNorm.z));
    this.opticNerveMesh.visible = this.layerVisibility.opticNerve;
    this.eyeGroup.add(this.opticNerveMesh);
  }

  updateScene({
    eye = 'OD',
    noTumorMode = false,
    tumorShape = 'dome',
    plaqueSize = 16,
    isNotched = false,
    tumorClockHour = 9.0,
    tumorLimbusArcMm = 18.0,
    tumorWidthMm = 10.0,
    tumorLengthMm = 10.0,
    tumorApexMm = 5.0,
    tumorRotationDeg = 0,
    plaqueFrame,
    doseField,
    grid3D,
    doseScaleGyPerUnitRate,
    rxDoseGy
  }) {
    if (eye !== this._currentEye) {
      this._buildStaticEyeParts(eye);
    }
    this._lastPlaqueFrame = plaqueFrame;

    if (noTumorMode || !(tumorWidthMm > 0) || !(tumorLengthMm > 0) || !(tumorApexMm > 0)) {
      this._clearGroup(this.tumorGroup);
    } else {
      this._updateTumorMesh(tumorClockHour, tumorLimbusArcMm, tumorWidthMm, tumorLengthMm, tumorApexMm, tumorRotationDeg, tumorShape);
    }
    this._updatePlaqueAndSeeds(plaqueSize, isNotched, plaqueFrame, doseField);
    this._clearGroup(this.isodoseGroup);
    this._updateDoseCutPlane(grid3D, doseScaleGyPerUnitRate, rxDoseGy, plaqueFrame);
    this._updateDoseGridBox(grid3D);
  }

  _updateTumorMesh(clockHour, limbusArcMm, widthMm, lengthMm, apexMm, rotationDeg = 0, tumorShape = 'dome') {
    this._clearGroup(this.tumorGroup);
    const tNorm = clockAndLimbusToNormal(clockHour, limbusArcMm);
    const tFrame = buildTumorFrameFromNormal(tNorm, EYE_ANATOMY.innerRadiusMm, rotationDeg);
    const rxBase = Math.max(0.6, widthMm * 0.5);
    const ryBase = Math.max(0.6, lengthMm * 0.5);
    const apexH = Math.max(0.3, apexMm);
    const R_in = EYE_ANATOMY.innerRadiusMm;

    // Build true 3D tumor solid matching selected morphology (Dome / Peak / Plateau / Mushroom) conforming to Inner Sclera
    const nRad = 22, nAng = 40;
    const positions = [];
    const indices = [];
    const stride = nAng + 1;
    // Top (inner vitreous-facing) surface: from apex (t=0) to base rim on inner sclera (t=1)
    for (let ir = 0; ir <= nRad; ir++) {
      const t = ir / nRad;
      const { rFrac, hFrac } = evaluateTumorProfile(tumorShape, t);
      for (let ia = 0; ia <= nAng; ia++) {
        const a = (ia / nAng) * Math.PI * 2;
        const u = rFrac * rxBase * Math.cos(a);
        const v = rFrac * ryBase * Math.sin(a);
        const sag = R_in - Math.sqrt(Math.max(1, R_in * R_in - (u * u + v * v)));
        const h = apexH * hFrac + sag;
        positions.push(u, v, h);
      }
    }
    // Curved underside base conforming to the Inner Sclera sphere (h = sag)
    const baseStart = positions.length / 3;
    for (let ir = 0; ir <= nRad; ir++) {
      const f = ir / nRad;
      for (let ia = 0; ia <= nAng; ia++) {
        const a = (ia / nAng) * Math.PI * 2;
        const u = f * rxBase * Math.cos(a);
        const v = f * ryBase * Math.sin(a);
        const sag = R_in - Math.sqrt(Math.max(1, R_in * R_in - (u * u + v * v)));
        positions.push(u, v, sag);
      }
    }

    for (let ir = 0; ir < nRad; ir++) {
      for (let ia = 0; ia < nAng; ia++) {
        const a = ir * stride + ia, b = a + 1, c = a + stride, d = c + 1;
        indices.push(a, c, b, b, c, d);
        const ba = baseStart + a, bb = baseStart + b, bc = baseStart + c, bd = baseStart + d;
        indices.push(ba, bb, bc, bb, bd, bc);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0x9333ea,
      emissive: 0x3b0764,
      roughness: 0.35,
      transparent: true,
      opacity: 0.84,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geo, mat);
    const basis = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(tFrame.xAxis.x, tFrame.xAxis.y, tFrame.xAxis.z),
      new THREE.Vector3(tFrame.yAxis.x, tFrame.yAxis.y, tFrame.yAxis.z),
      new THREE.Vector3(tFrame.zAxis.x, tFrame.zAxis.y, tFrame.zAxis.z)
    );
    mesh.position.set(tFrame.origin.x, tFrame.origin.y, tFrame.origin.z);
    mesh.quaternion.setFromRotationMatrix(basis);
    mesh.visible = this.layerVisibility.tumor;
    this.tumorGroup.add(mesh);
  }

  /**
   * Build true 3D COMS Gold Alloy Shell (Modulay) + Silastic Carrier + Individual IAI-125A Seeds.
   * Plaque-local origin is Inner Sclera (z = 0); Globe center is at (0, 0, +11.0).
   */
  _updatePlaqueAndSeeds(plaqueSize, isNotched, plaqueFrame, doseField) {
    const keep = new Set([this.seedsGroup, this.isodoseGroup, this.dosePlaneMerGroup, this.dosePlaneTransGroup, this.doseGridGroup]);
    this._clearGroup(this.plaqueGroup, keep);
    this._clearGroup(this.seedsGroup);

    const m = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(plaqueFrame.xAxis.x, plaqueFrame.xAxis.y, plaqueFrame.xAxis.z),
      new THREE.Vector3(plaqueFrame.yAxis.x, plaqueFrame.yAxis.y, plaqueFrame.yAxis.z),
      new THREE.Vector3(plaqueFrame.zAxis.x, plaqueFrame.zAxis.y, plaqueFrame.zAxis.z)
    );
    this.plaqueGroup.position.set(plaqueFrame.origin.x, plaqueFrame.origin.y, plaqueFrame.origin.z);
    this.plaqueGroup.quaternion.setFromRotationMatrix(m);

    const halfDia = plaqueSize * 0.5;
    const wallT = 0.5;     // Official TG-129 Fig. 2 gold alloy thickness (0.5 mm)
    const R_scl = 12.0;    // Outer sclera contact sphere radius
    const R_backIn = 14.25;  // Inner surface of gold backing dome
    const R_backOut = 14.75; // Outer surface of gold backing dome (0.5 mm thick, ~2.75 mm total height)
    const notchAllowed = isNotched && plaqueSize >= 12;

    // Helper: inner radius of gold lip (outer radius of Silastic insert) at azimuthal angle phi
    const rimRadiusAtPhi = (phi, baseR) => {
      const rMax = Math.min(baseR, R_scl - 0.65);
      if (!notchAllowed) return rMax;
      const nx = rMax + 0.4;
      const nRad = 3.0;
      const c = Math.cos(phi);
      if (c <= 0.2) return rMax;
      const disc = nRad * nRad - nx * nx * Math.sin(phi) * Math.sin(phi);
      if (disc <= 0) return rMax;
      return Math.max(2.2, Math.min(rMax, nx * c - Math.sqrt(disc)));
    };

    const zOnSphere = (R, r) => 11.0 - Math.sqrt(Math.max(0.25, R * R - r * r));

    // 1. Continuous TG-129 Fig. 2 Gold-Alloy Shell (0.5 mm spherical backing + 0.5 mm raised cylindrical lip to sclera)
    const buildTg129GoldShell = (radialSteps = 12, angSteps = 72) => {
      const positions = [];
      const indices = [];
      const stride = angSteps + 1;

      const addRing = (rFunc, zFunc) => {
        const start = positions.length / 3;
        for (let ia = 0; ia <= angSteps; ia++) {
          const phi = (ia / angSteps) * Math.PI * 2;
          const r = rFunc(phi);
          positions.push(r * Math.cos(phi), r * Math.sin(phi), zFunc(phi, r));
        }
        return start;
      };

      const stitch = (ringA, ringB, flip = false) => {
        for (let ia = 0; ia < angSteps; ia++) {
          const a = ringA + ia, b = a + 1;
          const c = ringB + ia, d = c + 1;
          if (!flip) indices.push(a, c, b, b, c, d);
          else indices.push(a, b, c, b, d, c);
        }
      };

      // Profile rings around the closed cross-section of the gold cup:
      // (a) Outer spherical dome: center (r=0) -> outer corner (r = rOut, z = z_backOut)
      const outerDomeRings = [];
      for (let ir = 0; ir <= radialSteps; ir++) {
        const f = ir / radialSteps;
        outerDomeRings.push(addRing(
          (phi) => f * (rimRadiusAtPhi(phi, halfDia) + wallT),
          (phi, r) => zOnSphere(R_backOut, r)
        ));
      }
      for (let ir = 0; ir < radialSteps; ir++) stitch(outerDomeRings[ir], outerDomeRings[ir + 1], false);

      // (b) Outer cylindrical lip wall down to outer sclera (r = rOut, z = z_scl)
      const outerLipBottom = addRing(
        (phi) => rimRadiusAtPhi(phi, halfDia) + wallT,
        (phi, r) => zOnSphere(R_scl, Math.min(r, R_scl - 0.15))
      );
      stitch(outerDomeRings[radialSteps], outerLipBottom, false);

      // (c) Bottom lip rim contacting outer sclera (rOut -> rIn at z_scl)
      const innerLipBottom = addRing(
        (phi) => rimRadiusAtPhi(phi, halfDia),
        (phi, r) => zOnSphere(R_scl, Math.min(r, R_scl - 0.15))
      );
      stitch(outerLipBottom, innerLipBottom, false);

      // (d) Inner cylindrical lip wall up to inner backing dome (r = rIn, z = z_backIn)
      const innerDomeRings = [];
      for (let ir = radialSteps; ir >= 0; ir--) {
        const f = ir / radialSteps;
        innerDomeRings.push(addRing(
          (phi) => f * rimRadiusAtPhi(phi, halfDia),
          (phi, r) => zOnSphere(R_backIn, r)
        ));
      }
      stitch(innerLipBottom, innerDomeRings[0], false);
      for (let ir = 0; ir < radialSteps; ir++) stitch(innerDomeRings[ir], innerDomeRings[ir + 1], false);

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    // Silastic carrier insert sitting cleanly inside the gold cup (between R_scl and R_backIn)
    const buildSilasticInsert = (radialSteps = 10, angSteps = 56) => {
      const positions = [];
      const indices = [];
      const addRing = (rFunc, zFunc) => {
        const start = positions.length / 3;
        for (let ia = 0; ia <= angSteps; ia++) {
          const phi = (ia / angSteps) * Math.PI * 2;
          const r = rFunc(phi);
          positions.push(r * Math.cos(phi), r * Math.sin(phi), zFunc(phi, r));
        }
        return start;
      };
      const stitch = (ringA, ringB) => {
        for (let ia = 0; ia < angSteps; ia++) {
          const a = ringA + ia, b = a + 1;
          const c = ringB + ia, d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      };

      const backRings = [];
      for (let ir = 0; ir <= radialSteps; ir++) {
        const f = ir / radialSteps;
        backRings.push(addRing(
          (phi) => f * (rimRadiusAtPhi(phi, halfDia) - 0.06),
          (phi, r) => zOnSphere(R_backIn - 0.05, r)
        ));
      }
      for (let ir = 0; ir < radialSteps; ir++) stitch(backRings[ir], backRings[ir + 1]);

      const frontRings = [];
      for (let ir = radialSteps; ir >= 0; ir--) {
        const f = ir / radialSteps;
        frontRings.push(addRing(
          (phi) => f * (rimRadiusAtPhi(phi, halfDia) - 0.06),
          (phi, r) => zOnSphere(R_scl + 0.05, Math.min(r, R_scl - 0.2))
        ));
      }
      stitch(backRings[radialSteps], frontRings[0]);
      for (let ir = 0; ir < radialSteps; ir++) stitch(frontRings[ir], frontRings[ir + 1]);

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    // 1. Gold Alloy COMS Backing Shell + Raised Lip (bright clinical gold, semi-translucent so seeds show through)
    const goldGroup = new THREE.Group();
    goldGroup.name = 'plaqueHardware';
    goldGroup.visible = this.layerVisibility.plaque;

    const goldGeo = buildTg129GoldShell();
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xf5c542,
      emissive: 0x785000,
      emissiveIntensity: 0.22,
      metalness: 0.42,
      roughness: 0.28,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide
    });
    goldGroup.add(new THREE.Mesh(goldGeo, goldMat));

    // 2. Silastic Seed Carrier Insert (nested inside the gold lip)
    const silGeo = buildSilasticInsert();
    const silMat = new THREE.MeshPhysicalMaterial({
      color: 0xcbd5e1,
      transparent: true,
      opacity: 0.20,
      roughness: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    goldGroup.add(new THREE.Mesh(silGeo, silMat));

    // 3. Realistic COMS Suture Eyelets (4 lugs for 10 mm, 6 lugs for 12–22 mm)
    // Welded continuously to the bottom of the gold lip (r = rOut, z = z_scl), hugging the outer sclera.
    const lugAnglesDeg = plaqueSize === 10
      ? [112, 160, 200, 248]
      : [100, 132, 164, 196, 228, 260];

    const lugShape = new THREE.Shape();
    const lugHalfW = 0.85;
    const lugReach = 1.38;
    const lugCapR = 0.78;
    lugShape.moveTo(-lugHalfW, -0.35);
    lugShape.lineTo(lugHalfW, -0.35);
    lugShape.lineTo(lugCapR, lugReach - lugCapR);
    lugShape.absarc(0, lugReach - lugCapR, lugCapR, 0, Math.PI, false);
    lugShape.lineTo(-lugHalfW, -0.35);

    const holePath = new THREE.Path();
    holePath.absarc(0, lugReach - lugCapR + 0.04, 0.36, 0, Math.PI * 2, true);
    lugShape.holes.push(holePath);

    const lugGeo = new THREE.ExtrudeGeometry(lugShape, {
      depth: wallT,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: 2,
      curveSegments: 16
    });
    const lugMat = new THREE.MeshStandardMaterial({
      color: 0xf5c542,
      emissive: 0x785000,
      emissiveIntensity: 0.24,
      metalness: 0.45,
      roughness: 0.26
    });

    for (const deg of lugAnglesDeg) {
      const phi = deg * DEG2RAD;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const rLug = rimRadiusAtPhi(phi, halfDia) + wallT - 0.12;
      const px = rLug * cp;
      const py = rLug * sp;
      const pz = zOnSphere(R_scl, Math.min(rLug, R_scl - 0.15));

      // Right-handed tangent basis at the outer sclera lip: (T_az, T_out, N_sphere)
      const nSphere = new THREE.Vector3(px, py, pz - 11.0).normalize();
      const tAz = new THREE.Vector3(-sp, cp, 0).normalize();
      const tOut = new THREE.Vector3().crossVectors(nSphere, tAz).normalize();
      const basis = new THREE.Matrix4().makeBasis(tAz, tOut, nSphere);

      const lugMesh = new THREE.Mesh(lugGeo, lugMat);
      lugMesh.position.set(px, py, pz);
      lugMesh.quaternion.setFromRotationMatrix(basis);
      goldGroup.add(lugMesh);
    }

    // 4. Central axis guide line (0 to 11 mm inward)
    const axisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, -2.5),
      new THREE.Vector3(0, 0, 11.0)
    ]);
    const axisMat = new THREE.LineBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.6 });
    goldGroup.add(new THREE.Line(axisGeo, axisMat));

    this.plaqueGroup.add(goldGroup);

    // 5. Individual IsoAid IAI-125A Seeds (4.5 mm x 0.8 mm titanium capsules)
    const seedGeo = new THREE.CylinderGeometry(0.4, 0.4, 4.5, 14);
    const activeSeedMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0369a1,
      emissiveIntensity: 0.25,
      metalness: 0.65,
      roughness: 0.22
    });
    const disabledSeedMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.25,
      wireframe: true
    });

    const yUp = new THREE.Vector3(0, 1, 0);
    for (const slot of doseField.allSlots) {
      if (slot.isNotchRemoved) continue;
      const mesh = new THREE.Mesh(seedGeo, slot.isActive ? activeSeedMat : disabledSeedMat);
      mesh.position.set(slot.x, slot.y, slot.z);
      const dir = new THREE.Vector3(slot.ux, slot.uy, slot.uz).normalize();
      mesh.quaternion.setFromUnitVectors(yUp, dir);
      this.seedsGroup.add(mesh);
    }
    this.seedsGroup.visible = this.layerVisibility.seeds;
  }

  /**
   * Build true asymmetric 3D isodose shells (100% Rx, 50% Rx, 25% Rx) directly from grid3D.
   * Sweeps 28 depth slices x 28 azimuthal angles so notched / partially-loaded plaques
   * display exact asymmetric 3D isodose indentation!
   */
  _updateIsodoseShells(grid3D, doseScaleGyPerUnitRate, rxDoseGy) {
    this._clearGroup(this.isodoseGroup);
    if (!grid3D || doseScaleGyPerUnitRate <= 0 || rxDoseGy <= 0) return;

    const levels = [
      { pct: 1.0,  color: 0xff3b30, opacity: 0.30 },
      { pct: 0.5,  color: 0xfacc15, opacity: 0.16 },
      { pct: 0.25, color: 0x38bdf8, opacity: 0.10 }
    ];

    const nPhi = 32;
    const zMin = -0.95; // Just inside outer sclera (z = -1.0 mm)
    const zMax = 22.8;  // Just inside opposite outer sclera (z = +23.0 mm)
    const zSteps = 48;
    const R_clip = EYE_ANATOMY.outerRadiusMm - 0.06; // 11.94 mm: strictly inside outer sclera

    for (const lvl of levels) {
      const targetRate = (rxDoseGy * lvl.pct) / doseScaleGyPerUnitRate;
      const rings = [];

      for (let iz = 0; iz <= zSteps; iz++) {
        const z = zMin + (iz / zSteps) * (zMax - zMin);
        const dz = z - EYE_ANATOMY.innerRadiusMm; // globe center is at z = +11.0 mm
        const rGlobeSq = R_clip * R_clip - dz * dz;
        if (rGlobeSq <= 0.04) continue;
        const rGlobeMax = Math.sqrt(rGlobeSq);

        // Check if any point inside the globe at this depth reaches targetRate
        let hasInside = grid3D.sampleGrid(0, 0, z) >= targetRate;
        if (!hasInside) {
          const rProbe = Math.min(3.5, rGlobeMax * 0.7);
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * Math.PI * 2;
            if (grid3D.sampleGrid(rProbe * Math.cos(a), rProbe * Math.sin(a), z) >= targetRate) {
              hasInside = true;
              break;
            }
          }
        }
        if (!hasInside) {
          if (rings.length > 0) {
            const tipRing = [];
            for (let ip = 0; ip <= nPhi; ip++) tipRing.push([0, 0, z]);
            rings.push(tipRing);
          }
          break;
        }

        const ring = [];
        const rStep = 0.4;
        for (let ip = 0; ip <= nPhi; ip++) {
          const phi = (ip / nPhi) * Math.PI * 2;
          const cp = Math.cos(phi), sp = Math.sin(phi);
          let rOut = 0;
          let prevR = 0;
          let prevV = grid3D.sampleGrid(0, 0, z);
          for (let r = rStep; r <= rGlobeMax + rStep * 0.5; r += rStep) {
            const rc = Math.min(r, rGlobeMax);
            const v = grid3D.sampleGrid(rc * cp, rc * sp, z);
            if (prevV >= targetRate && v < targetRate) {
              const frac = (prevV - targetRate) / Math.max(1e-9, prevV - v);
              rOut = Math.min(rGlobeMax, prevR + frac * (rc - prevR));
              break;
            }
            if (v >= targetRate) rOut = rc;
            prevR = rc;
            prevV = v;
            if (rc >= rGlobeMax) break;
          }
          ring.push([rOut * cp, rOut * sp, z]);
        }
        rings.push(ring);
      }

      if (rings.length < 2) continue;

      const positions = [];
      const indices = [];
      const stride = nPhi + 1;
      for (let ir = 0; ir < rings.length; ir++) {
        for (let ip = 0; ip <= nPhi; ip++) {
          const p = rings[ir][ip];
          positions.push(p[0], p[1], p[2]);
        }
      }
      for (let ir = 0; ir < rings.length - 1; ir++) {
        for (let ip = 0; ip < nPhi; ip++) {
          const a = ir * stride + ip;
          const b = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();

      const mat = new THREE.MeshPhysicalMaterial({
        color: lvl.color,
        transparent: true,
        opacity: lvl.opacity,
        roughness: 0.35,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 4;
      this.isodoseGroup.add(mesh);
    }

    this.isodoseGroup.visible = this.layerVisibility.isodose;
  }

  _updateDoseCutPlane(grid3D, doseScaleGyPerUnitRate, rxDoseGy, plaqueFrame) {
    this._clearGroup(this.dosePlaneMerGroup);
    this._clearGroup(this.dosePlaneTransGroup);
    if (!grid3D || !plaqueFrame || doseScaleGyPerUnitRate <= 0 || rxDoseGy <= 0) return;

    const isoLevels = [
      { pct: 1.0,  color: 0xdc2626 }, // 100% Rx Red
      { pct: 0.5,  color: 0xea580c }, //  50% Rx Orange
      { pct: 0.25, color: 0x16a34a }, //  25% Rx Green
      { pct: 0.10, color: 0x0284c7 }  //  10% Rx Blue
    ];

    const buildIsoLinesGroup = (uWorldAxis) => {
      const grp = new THREE.Group();
      const cosPhi = uWorldAxis.x * plaqueFrame.xAxis.x + uWorldAxis.y * plaqueFrame.xAxis.y + uWorldAxis.z * plaqueFrame.xAxis.z;
      const sinPhi = uWorldAxis.x * plaqueFrame.yAxis.x + uWorldAxis.y * plaqueFrame.yAxis.y + uWorldAxis.z * plaqueFrame.yAxis.z;

      const gN = 56;
      const uMin = -12.2, uMax = 12.2;
      const zMin = -1.0, zMax = 23.0;
      const vals = new Float32Array((gN + 1) * (gN + 1));

      for (let j = 0; j <= gN; j++) {
        const z = zMin + (j / gN) * (zMax - zMin);
        for (let i = 0; i <= gN; i++) {
          const u = uMin + (i / gN) * (uMax - uMin);
          const lx = u * cosPhi;
          const ly = u * sinPhi;
          vals[j * (gN + 1) + i] = grid3D.sampleGrid(lx, ly, z) * doseScaleGyPerUnitRate;
        }
      }

      const insideGlobe = (u, z) => (u * u + (z - 11.0) * (z - 11.0)) <= 12.05 * 12.05;
      const interp = (a, b, va, vb, th) => a + ((th - va) * (b - a)) / (vb - va);

      // Subtle cut-plane guide ring on the outer sclera circle so the plane orientation is crystal clear
      {
        const ringPts = [];
        const segs = 64;
        for (let k = 0; k <= segs; k++) {
          const a = (k / segs) * Math.PI * 2;
          const u = 11.95 * Math.cos(a);
          const z = 11.0 + 11.95 * Math.sin(a);
          ringPts.push(new THREE.Vector3(u * cosPhi, u * sinPhi, z));
        }
        const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
        const ringMat = new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.35 });
        grp.add(new THREE.Line(ringGeo, ringMat));
      }

      // Marching-squares 3D vector isodose contour lines
      for (const lvl of isoLevels) {
        const th = rxDoseGy * lvl.pct;
        const segVerts = [];

        for (let j = 0; j < gN; j++) {
          const z1 = zMin + (j / gN) * (zMax - zMin);
          const z2 = zMin + ((j + 1) / gN) * (zMax - zMin);
          for (let i = 0; i < gN; i++) {
            const u1 = uMin + (i / gN) * (uMax - uMin);
            const u2 = uMin + ((i + 1) / gN) * (uMax - uMin);
            const uMid = (u1 + u2) * 0.5;
            const zMid = (z1 + z2) * 0.5;
            if (!insideGlobe(uMid, zMid)) continue;

            const d1 = vals[j * (gN + 1) + i];
            const d2 = vals[j * (gN + 1) + i + 1];
            const d3 = vals[(j + 1) * (gN + 1) + i + 1];
            const d4 = vals[(j + 1) * (gN + 1) + i];

            const pts = [];
            if ((d1 < th) !== (d2 < th)) pts.push([interp(u1, u2, d1, d2, th), z1]);
            if ((d2 < th) !== (d3 < th)) pts.push([u2, interp(z1, z2, d2, d3, th)]);
            if ((d3 < th) !== (d4 < th)) pts.push([interp(u2, u1, d3, d4, th), z2]);
            if ((d4 < th) !== (d1 < th)) pts.push([u1, interp(z2, z1, d4, d1, th)]);

            if (pts.length >= 2) {
              const [pu1, pz1] = pts[0];
              const [pu2, pz2] = pts[1];
              segVerts.push(pu1 * cosPhi, pu1 * sinPhi, pz1, pu2 * cosPhi, pu2 * sinPhi, pz2);
            }
          }
        }

        if (segVerts.length > 0) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.Float32BufferAttribute(segVerts, 3));
          const mat = new THREE.LineBasicMaterial({ color: lvl.color, transparent: true, opacity: 0.92 });
          grp.add(new THREE.LineSegments(geo, mat));
        }
      }
      return grp;
    };

    this.dosePlaneMerGroup.add(buildIsoLinesGroup(plaqueFrame.meridAxis));
    this.dosePlaneMerGroup.visible = this.layerVisibility.dosePlaneMer;

    this.dosePlaneTransGroup.add(buildIsoLinesGroup(plaqueFrame.baseXAxis));
    this.dosePlaneTransGroup.visible = this.layerVisibility.dosePlaneTrans;
  }

  _updateDoseGridBox(grid3D) {
    this._clearGroup(this.doseGridGroup);
    if (!grid3D) return;
    const w = grid3D.xMax - grid3D.xMin;
    const h = grid3D.yMax - grid3D.yMin;
    const d = grid3D.zMax - grid3D.zMin;
    const boxGeo = new THREE.BoxGeometry(w, h, d);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const line = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.45 })
    );
    line.position.set(
      (grid3D.xMin + grid3D.xMax) * 0.5,
      (grid3D.yMin + grid3D.yMax) * 0.5,
      (grid3D.zMin + grid3D.zMax) * 0.5
    );
    this.doseGridGroup.add(line);
    this.doseGridGroup.visible = this.layerVisibility.doseGrid;
  }

  setInteractive(enabled) {
    this.controls.enabled = Boolean(enabled);
    this.controls.enableZoom = Boolean(enabled);
  }

  setLayerVisibility(layer, visible) {
    this.layerVisibility[layer] = visible;
    if (layer === 'sclera') {
      if (this.scleraMesh) this.scleraMesh.visible = visible;
      if (this.eqRingMesh) this.eqRingMesh.visible = visible;
    } else if (layer === 'cornea') {
      if (this.corneaMesh) this.corneaMesh.visible = visible;
      if (this.limbusMesh) this.limbusMesh.visible = visible;
    } else if (layer === 'iris' && this.irisMesh) {
      this.irisMesh.visible = visible;
    } else if (layer === 'lens' && this.lensMesh) {
      this.lensMesh.visible = visible;
    } else if (layer === 'ciliary' && this.ciliaryMesh) {
      this.ciliaryMesh.visible = visible;
    } else if (layer === 'retina' && this.retinaMesh) {
      this.retinaMesh.visible = visible;
    } else if (layer === 'macula' && this.maculaMesh) {
      this.maculaMesh.visible = visible;
    } else if (layer === 'opticNerve') {
      if (this.opticDiscMesh) this.opticDiscMesh.visible = visible;
      if (this.opticNerveMesh) this.opticNerveMesh.visible = visible;
    } else if (layer === 'tumor') {
      this.tumorGroup.children.forEach((c) => { c.visible = visible; });
    } else if (layer === 'plaque') {
      this.plaqueGroup.children.forEach((c) => { if (c.name === 'plaqueHardware') c.visible = visible; });
    } else if (layer === 'seeds') {
      this.seedsGroup.visible = visible;
    } else if (layer === 'isodose') {
      this.isodoseGroup.visible = visible;
    } else if (layer === 'dosePlaneMer') {
      this.dosePlaneMerGroup.visible = visible;
    } else if (layer === 'dosePlaneTrans') {
      this.dosePlaneTransGroup.visible = visible;
    } else if (layer === 'doseGrid') {
      this.doseGridGroup.visible = visible;
    }
  }

  setCameraPreset(preset) {
    this._currentPreset = preset;
    this.controls.target.set(0, 0, 0);
    // Fit entire eye (R=12) + COMS plaque (+3 mm) + optic nerve (+7.5 mm) comfortably with margin
    const dFull = this._fitDistance(20.5);

    if (preset === 'anterior') {
      this.camera.position.set(0, 0, dFull);
    } else if (preset === 'posterior') {
      this.camera.position.set(0, 0, -dFull);
    } else if (preset === 'superior') {
      this.camera.position.set(0, dFull, 0.1);
    } else if (preset === 'side') {
      this.camera.position.set(-dFull, 4, 0);
    } else if (preset === 'plaque' && this._lastPlaqueFrame) {
      const f = this._lastPlaqueFrame;
      const dPlaque = this._fitDistance(19.0);
      // Oblique direction facing the plaque while keeping the entire globe & optic nerve in frame
      const dir = new THREE.Vector3(
        f.normal.x * 1.0 + f.xAxis.x * 0.42 + f.yAxis.x * 0.30,
        f.normal.y * 1.0 + f.xAxis.y * 0.42 + f.yAxis.y * 0.30,
        f.normal.z * 1.0 + f.xAxis.z * 0.42 + f.yAxis.z * 0.30
      ).normalize();
      this.camera.position.copy(dir.multiplyScalar(dPlaque));
      this.controls.target.set(f.normal.x * 1.5, f.normal.y * 1.5, f.normal.z * 1.5);
    }
    this.controls.update();
  }

  /**
   * Capture a crisp, tightly-framed high-res snapshot sized for the PDF report box,
   * temporarily matching the target aspect ratio and zooming in cleanly without disturbing the live view.
   */
  captureSnapshot(targetW = 800, targetH = 720) {
    const prevW = this.container.clientWidth || 640;
    const prevH = this.container.clientHeight || 480;
    const prevAspect = this.camera.aspect;
    const prevPos = this.camera.position.clone();
    const prevTarget = this.controls.target.clone();
    const prevPR = this.renderer.getPixelRatio();

    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(targetW, targetH, false);
      this.camera.clearViewOffset();
      this.camera.aspect = targetW / targetH;
      this.camera.updateProjectionMatrix();

      // Keep the user's exact viewing angle, but zoom in cleanly so eye + plaque + isodoses fill ~90% of the PDF box
      const dir = prevPos.clone().sub(prevTarget);
      const len = dir.length() || 1;
      dir.divideScalar(len);
      const tightDist = this._fitDistance(13.8, true);
      this.camera.position.copy(prevTarget).addScaledVector(dir, tightDist);
      this.camera.lookAt(prevTarget);

      this.renderer.render(this.scene, this.camera);
      return {
        dataUrl: this.renderer.domElement.toDataURL('image/png'),
        w: targetW,
        h: targetH
      };
    } finally {
      this.renderer.setPixelRatio(prevPR);
      this.renderer.setSize(prevW, prevH, false);
      this.camera.aspect = prevAspect;
      this.camera.position.copy(prevPos);
      this.controls.target.copy(prevTarget);
      this._applyViewOffset(prevW, prevH);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    }
  }
}
