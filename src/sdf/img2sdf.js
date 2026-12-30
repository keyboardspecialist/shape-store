// WebGPU Differentiable Rendering Image-to-SDF Engine
// Implements Wang et al., SIGGRAPH Asia 2024:
//   "A Simple Approach to Differentiable Rendering of SDFs" (arXiv:2405.08733v1)
//
// Pipeline:
//   1. Image matting & camera rig builders (turntable / box6 / ortho12 single+dual view synthesis)
//   2. Synthetic analytical SDF multi-view demo generator (4 cyberpunk presets)
//   3. Coarse-to-fine (16^3 -> 32^3 -> 48^3/64^3) WebGPU compute optimizer:
//      - csDiffRender: sphere-tracing + relaxed boundary integral (Eq. 12-14) + self-occlusion
//                      + interior albedo & shape-from-shading normal adjoint + far-miss helper
//      - csAdamStep:   staggered-flux Eikonal regularization + Laplacian smoothing + Adam + RGB diffusion
//      - csRedistance: Godunov upwind Sussman PDE redistancing (keeps ||grad phi|| ~= 1)
//      - csUpsample:   trilinear coarse-to-fine grid upsampling
//   4. Narrow-band upwind color dilation & .sdf3d binary packing via encodeSDF3D()

import { encodeSDF3D } from './mesh_baker.js';

// ---- Shared Studio Lighting Constants (identical between JS demo renderer & WGSL csDiffRender) ----
// L1 = normalize(0.55, 0.78, 0.45), L2 = normalize(-0.65, 0.25, -0.55)
const L1_LEN = Math.hypot(0.55, 0.78, 0.45);
const L1 = [0.55 / L1_LEN, 0.78 / L1_LEN, 0.45 / L1_LEN];
const L1_COL = [0.76, 0.74, 0.70];

const L2_LEN = Math.hypot(-0.65, 0.25, -0.55);
const L2 = [-0.65 / L2_LEN, 0.25 / L2_LEN, -0.55 / L2_LEN];
const L2_COL = [0.24, 0.31, 0.42];

const AMB_BOT = [0.18, 0.20, 0.25];
const AMB_TOP = [0.32, 0.34, 0.38];

const BG_COL = [0.06, 0.07, 0.10];

// ---- Demo Presets ----
export const DEMO_PRESETS = [
  { id: 'cyber_torus',  name: 'Cyber Torus',  desc: 'Interlocking torus & core ring' },
  { id: 'oni_mask',     name: 'Oni Mask',     desc: 'Sculpted horned cyber mask' },
  { id: 'reactor_core', name: 'Reactor Core', desc: 'Dual gyroscopic rings + sphere' },
  { id: 'star_relic',   name: 'Star Relic',   desc: 'Beveled 5-point cyber emblem' },
];

// ---- Small Canvas / DataURL Helpers ----
function makeCanvas(w, h) {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  return null;
}

function rgbaToDataUrl(rgba, w, h, reuseCanvas = null) {
  const c = reuseCanvas || makeCanvas(w, h);
  if (!c || typeof c.toDataURL !== 'function') return '';
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(w, h);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ---- 1. Image Extraction & Edge-Aware Background Matting ----
export function extractImageView(imageSource, { size = 128, bgMode = 'auto', threshold = 0.14 } = {}) {
  const canvas = makeCanvas(size, size);
  if (!canvas) {
    throw new Error('extractImageView requires Canvas / OffscreenCanvas support');
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, size, size);

  let srcW = 0;
  let srcH = 0;
  let drawSrc = imageSource;

  if (typeof ImageData !== 'undefined' && imageSource instanceof ImageData) {
    srcW = imageSource.width;
    srcH = imageSource.height;
    const tmp = makeCanvas(srcW, srcH);
    tmp.getContext('2d').putImageData(imageSource, 0, 0);
    drawSrc = tmp;
  } else if (imageSource && typeof imageSource === 'object') {
    srcW = imageSource.naturalWidth || imageSource.videoWidth || imageSource.width || size;
    srcH = imageSource.naturalHeight || imageSource.videoHeight || imageSource.height || size;
  }

  if (srcW > 0 && srcH > 0 && drawSrc) {
    const scale = Math.min(size / srcW, size / srcH);
    const dw = srcW * scale;
    const dh = srcH * scale;
    const dx = (size - dw) * 0.5;
    const dy = (size - dh) * 0.5;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(drawSrc, dx, dy, dw, dh);
  }

  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;
  const nPix = size * size;

  // Determine effective matting mode
  let mode = bgMode;
  let bgR = 255;
  let bgG = 255;
  let bgB = 255;

  if (mode === 'auto') {
    // Sample 3x3 patches at all 4 corners
    const patch = Math.min(3, Math.max(1, size >> 5));
    const rs = [];
    const gs = [];
    const bs = [];
    let transparentCorners = 0;
    let totalCorners = 0;
    const corners = [
      [0, 0],
      [size - patch, 0],
      [0, size - patch],
      [size - patch, size - patch],
    ];
    for (const [cx, cy] of corners) {
      for (let oy = 0; oy < patch; oy++) {
        for (let ox = 0; ox < patch; ox++) {
          const i4 = ((cy + oy) * size + (cx + ox)) * 4;
          totalCorners++;
          if (d[i4 + 3] < 32) {
            transparentCorners++;
          } else {
            rs.push(d[i4]);
            gs.push(d[i4 + 1]);
            bs.push(d[i4 + 2]);
          }
        }
      }
    }
    if (transparentCorners > totalCorners * 0.5 || rs.length === 0) {
      mode = 'alpha';
    } else {
      rs.sort((a, b) => a - b);
      gs.sort((a, b) => a - b);
      bs.sort((a, b) => a - b);
      const mid = rs.length >> 1;
      bgR = rs[mid];
      bgG = gs[mid];
      bgB = bs[mid];
    }
  } else if (mode === 'white') {
    bgR = 255;
    bgG = 255;
    bgB = 255;
  } else if (mode === 'black') {
    bgR = 0;
    bgG = 0;
    bgB = 0;
  }

  if (mode === 'alpha') {
    for (let i = 0; i < nPix; i++) {
      const i4 = i * 4;
      if (d[i4 + 3] < 8) {
        d[i4] = 0;
        d[i4 + 1] = 0;
        d[i4 + 2] = 0;
        d[i4 + 3] = 0;
      }
    }
  } else {
    // Border-seeded 4-connected BFS flood-fill so matching interior colors are preserved
    const inv255 = 1 / 255;
    const invSqrt3 = 1 / Math.sqrt(3);
    const tol = Math.max(0.02, threshold);
    const tolHi = tol * 1.45;
    const tolGrad = tol * 0.35;

    const colorDist = (i4, r0, g0, b0) => {
      const dr = (d[i4] - r0) * inv255;
      const dg = (d[i4 + 1] - g0) * inv255;
      const db = (d[i4 + 2] - b0) * inv255;
      return Math.sqrt(dr * dr + dg * dg + db * db) * invSqrt3;
    };

    const bgMask = new Uint8Array(nPix);
    const queue = new Int32Array(nPix);
    let head = 0;
    let tail = 0;

    const trySeed = (idx) => {
      if (bgMask[idx]) return;
      const i4 = idx * 4;
      if (d[i4 + 3] < 20 || colorDist(i4, bgR, bgG, bgB) <= tolHi) {
        bgMask[idx] = 1;
        queue[tail++] = idx;
      }
    };

    for (let x = 0; x < size; x++) {
      trySeed(x);
      trySeed((size - 1) * size + x);
    }
    for (let y = 1; y < size - 1; y++) {
      trySeed(y * size);
      trySeed(y * size + (size - 1));
    }

    const dirs = [-1, 1, -size, size];
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % size;
      const cy = (cur - cx) / size;
      const c4 = cur * 4;
      const cr = d[c4];
      const cg = d[c4 + 1];
      const cb = d[c4 + 2];

      for (let k = 0; k < 4; k++) {
        if (k === 0 && cx === 0) continue;
        if (k === 1 && cx === size - 1) continue;
        if (k === 2 && cy === 0) continue;
        if (k === 3 && cy === size - 1) continue;
        const nb = cur + dirs[k];
        if (bgMask[nb]) continue;
        const n4 = nb * 4;
        if (d[n4 + 3] < 20) {
          bgMask[nb] = 1;
          queue[tail++] = nb;
          continue;
        }
        const distBg = colorDist(n4, bgR, bgG, bgB);
        if (distBg <= tol || (distBg <= tol * 1.75 && colorDist(n4, cr, cg, cb) <= tolGrad)) {
          bgMask[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    // Apply flood-filled matte with 1-pixel smooth feathering along silhouette edges
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        const i4 = idx * 4;
        if (bgMask[idx]) {
          d[i4] = 0;
          d[i4 + 1] = 0;
          d[i4 + 2] = 0;
          d[i4 + 3] = 0;
        } else {
          const touchesBg =
            (x > 0 && bgMask[idx - 1]) ||
            (x + 1 < size && bgMask[idx + 1]) ||
            (y > 0 && bgMask[idx - size]) ||
            (y + 1 < size && bgMask[idx + size]);
          if (touchesBg) {
            const distBg = colorDist(i4, bgR, bgG, bgB);
            const feather = smoothstep(tol * 0.65, tol * 1.55, distBg);
            const newA = Math.round(d[i4 + 3] * feather);
            d[i4 + 3] = newA;
            if (newA === 0) {
              d[i4] = 0;
              d[i4 + 1] = 0;
              d[i4 + 2] = 0;
            }
          }
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const previewDataUrl = typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
  return {
    rgba: new Uint8Array(imgData.data.buffer.slice(0)),
    width: size,
    height: size,
    previewDataUrl,
  };
}

// ---- 2. Camera Geometry & Multi-View Synthesis ----
function cameraPosFromSpherical(azimuthDeg, elevationDeg, distance) {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const ce = Math.cos(el);
  return [
    distance * ce * Math.sin(az),
    distance * Math.sin(el),
    distance * ce * Math.cos(az),
  ];
}

function computeCameraBasis(pos, target = [0, 0, 0]) {
  let fx = target[0] - pos[0];
  let fy = target[1] - pos[1];
  let fz = target[2] - pos[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;

  const upRef = Math.abs(fy) > 0.999 ? [0, 0, -1] : [0, 1, 0];
  // right = normalize(cross(forward, upRef))
  let rx = fy * upRef[2] - fz * upRef[1];
  let ry = fz * upRef[0] - fx * upRef[2];
  let rz = fx * upRef[1] - fy * upRef[0];
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;

  // up = cross(right, forward)
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  return {
    forward: [fx, fy, fz],
    right: [rx, ry, rz],
    up: [ux, uy, uz],
  };
}

function flipHorizontalRGBA(rgba, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const s = (row + (w - 1 - x)) * 4;
      const d = (row + x) * 4;
      out[d] = rgba[s];
      out[d + 1] = rgba[s + 1];
      out[d + 2] = rgba[s + 2];
      out[d + 3] = rgba[s + 3];
    }
  }
  return out;
}

function foreshortenHorizontalRGBA(rgba, w, h, xScale) {
  const out = new Uint8Array(w * h * 4);
  const half = (w - 1) * 0.5;
  const invScale = 1 / Math.max(0.25, xScale);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const sx = half + (x - half) * invScale;
      if (sx < 0 || sx > w - 1) continue;
      const x0 = Math.floor(sx);
      const x1 = Math.min(w - 1, x0 + 1);
      const t = sx - x0;
      const i0 = (row + x0) * 4;
      const i1 = (row + x1) * 4;
      const dst = (row + x) * 4;
      const a0 = rgba[i0 + 3];
      const a1 = rgba[i1 + 3];
      const a = Math.round(a0 * (1 - t) + a1 * t);
      if (a < 8) continue;
      out[dst] = Math.round(rgba[i0] * (1 - t) + rgba[i1] * t);
      out[dst + 1] = Math.round(rgba[i0 + 1] * (1 - t) + rgba[i1 + 1] * t);
      out[dst + 2] = Math.round(rgba[i0 + 2] * (1 - t) + rgba[i1 + 2] * t);
      out[dst + 3] = a;
    }
  }
  return out;
}

function measureSilhouetteBounds(rgba, w, h) {
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let cnt = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i4 = (y * w + x) * 4;
      if (rgba[i4 + 3] > 64) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        rSum += rgba[i4];
        gSum += rgba[i4 + 1];
        bSum += rgba[i4 + 2];
        cnt++;
      }
    }
  }
  if (cnt === 0) {
    return {
      cx: w * 0.5,
      cy: h * 0.5,
      rx: w * 0.28,
      ry: h * 0.28,
      avgCol: [180, 190, 210],
    };
  }
  return {
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    rx: Math.max(4, (maxX - minX) * 0.5),
    ry: Math.max(4, (maxY - minY) * 0.5),
    avgCol: [Math.round(rSum / cnt), Math.round(gSum / cnt), Math.round(bSum / cnt)],
  };
}

function buildSoftHullViewRGBA(rgba, w, h) {
  const b = measureSilhouetteBounds(rgba, w, h);
  const rx = b.rx;
  const rz = Math.max(4, Math.min(b.rx * 0.92, b.ry * 0.42));
  const cx = b.cx;
  const cz = h * 0.5;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const dz = (y - cz) / rz;
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / rx;
      const r2 = dx * dx + dz * dz;
      if (r2 <= 1.0) {
        const i4 = (y * w + x) * 4;
        // Soft edge feather
        const a = Math.round(255 * smoothstep(1.0, 0.88, Math.sqrt(r2)));
        out[i4] = b.avgCol[0];
        out[i4 + 1] = b.avgCol[1];
        out[i4 + 2] = b.avgCol[2];
        out[i4 + 3] = a;
      }
    }
  }
  return out;
}

// Synthesize an oblique silhouette from Front + Side views (visual-hull consistent!)
function buildObliqueFromFrontSide(frontRgba, sideRgba, w, h, angleDeg) {
  const out = new Uint8Array(w * h * 4);
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));

  // Per-row horizontal span of front & side silhouettes
  const fMin = new Int32Array(h).fill(w);
  const fMax = new Int32Array(h).fill(-1);
  const sMin = new Int32Array(h).fill(w);
  const sMax = new Int32Array(h).fill(-1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (frontRgba[(row + x) * 4 + 3] > 64) {
        if (x < fMin[y]) fMin[y] = x;
        if (x > fMax[y]) fMax[y] = x;
      }
      if (sideRgba[(row + x) * 4 + 3] > 64) {
        if (x < sMin[y]) sMin[y] = x;
        if (x > sMax[y]) sMax[y] = x;
      }
    }
  }

  const half = (w - 1) * 0.5;
  for (let y = 0; y < h; y++) {
    if (fMax[y] < fMin[y] || sMax[y] < sMin[y]) continue;
    const fRad = Math.max(1, (fMax[y] - fMin[y]) * 0.5);
    const sRad = Math.max(1, (sMax[y] - sMin[y]) * 0.5);
    const fCtr = (fMax[y] + fMin[y]) * 0.5 - half;
    const sCtr = (sMax[y] + sMin[y]) * 0.5 - half;
    // Projected ellipse support radius along rotated viewing direction
    const projRad = Math.hypot(fRad * c, sRad * s);
    const projCtr = half + fCtr * Math.cos(rad) + sCtr * Math.sin(rad);
    const row = y * w;

    for (let x = 0; x < w; x++) {
      const u = (x - projCtr) / Math.max(1, projRad);
      if (Math.abs(u) > 1.0) continue;
      // Map u back into front & side rows for blended albedo
      const fx = clamp(Math.round(half + fCtr + u * fRad), 0, w - 1);
      const sx = clamp(Math.round(half + sCtr + u * sRad), 0, w - 1);
      const fi = (row + fx) * 4;
      const si = (row + sx) * 4;
      const fa = frontRgba[fi + 3] / 255;
      const sa = sideRgba[si + 3] / 255;
      const wf = c * fa;
      const ws = s * sa;
      const wt = wf + ws;
      if (wt < 0.05) continue;
      const dst = (row + x) * 4;
      out[dst] = Math.round((frontRgba[fi] * wf + sideRgba[si] * ws) / wt);
      out[dst + 1] = Math.round((frontRgba[fi + 1] * wf + sideRgba[si + 1] * ws) / wt);
      out[dst + 2] = Math.round((frontRgba[fi + 2] * wf + sideRgba[si + 2] * ws) / wt);
      out[dst + 3] = Math.round(255 * smoothstep(1.0, 0.9, Math.abs(u)));
    }
  }
  return out;
}

function makeCameraView(raw, azimuthDeg, elevationDeg, distance, fovDeg, label, previewCanvas = null) {
  const azNorm = ((azimuthDeg % 360) + 360) % 360;
  const pos = cameraPosFromSpherical(azNorm, elevationDeg, distance);
  const previewDataUrl = raw.previewDataUrl || rgbaToDataUrl(raw.rgba, raw.width, raw.height, previewCanvas);
  return {
    rgba: raw.rgba,
    width: raw.width,
    height: raw.height,
    azimuthDeg: azNorm,
    elevationDeg,
    distance,
    fovDeg,
    pos,
    target: [0, 0, 0],
    label,
    previewDataUrl,
  };
}

export function buildCameraViews(
  rawViews,
  { layout = 'turntable', elevationDeg = 18, distance = 2.6, fovDeg = 42 } = {},
) {
  if (!rawViews || rawViews.length === 0) return [];
  const n = rawViews.length;
  const first = rawViews[0];
  const scratchCanvas = makeCanvas(first.width || 128, first.height || 128);

  if (layout === 'box6') {
    const presets = [
      { az: 0,   el: 0,   name: 'Front' },
      { az: 90,  el: 0,   name: 'Right' },
      { az: 180, el: 0,   name: 'Back' },
      { az: 270, el: 0,   name: 'Left' },
      { az: 0,   el: 80,  name: 'Top' },
      { az: 0,   el: -80, name: 'Bottom' },
    ];
    return rawViews.map((rv, i) => {
      const p = presets[i % 6];
      const ring = Math.floor(i / 6);
      const az = (p.az + ring * 45) % 360;
      const lbl = ring === 0 ? p.name : `${p.name} +${ring * 45}°`;
      return makeCameraView(rv, az, p.el, distance, fovDeg, lbl, scratchCanvas);
    });
  }

  if (layout === 'ortho12') {
    if (n === 1) {
      const v0 = rawViews[0];
      const w = v0.width;
      const h = v0.height;
      const backRgba = flipHorizontalRGBA(v0.rgba, w, h);
      const obliqueRgba = foreshortenHorizontalRGBA(v0.rgba, w, h, Math.cos((35 * Math.PI) / 180));
      const hullRgba = buildSoftHullViewRGBA(v0.rgba, w, h);
      const hullUrl = rgbaToDataUrl(hullRgba, w, h, scratchCanvas);
      const obUrl = rgbaToDataUrl(obliqueRgba, w, h, scratchCanvas);

      return [
        makeCameraView(v0, 0, 0, distance, fovDeg, 'Front (0°)', scratchCanvas),
        makeCameraView(
          { rgba: backRgba, width: w, height: h, previewDataUrl: rgbaToDataUrl(backRgba, w, h, scratchCanvas) },
          180, 0, distance, fovDeg, 'Back Mirror (180°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: obliqueRgba, width: w, height: h, previewDataUrl: obUrl },
          35, 6, distance, fovDeg, 'Oblique (+35°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: obliqueRgba, width: w, height: h, previewDataUrl: obUrl },
          325, 6, distance, fovDeg, 'Oblique (-35°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: hullRgba, width: w, height: h, previewDataUrl: hullUrl },
          0, 78, distance, fovDeg, 'Top Soft Hull', scratchCanvas,
        ),
        makeCameraView(
          { rgba: hullRgba, width: w, height: h, previewDataUrl: hullUrl },
          0, -78, distance, fovDeg, 'Bottom Soft Hull', scratchCanvas,
        ),
      ];
    }

    if (n === 2) {
      const front = rawViews[0];
      const side = rawViews[1];
      const w = front.width;
      const h = front.height;
      const sideRgba = (side.width === w && side.height === h)
        ? side.rgba
        : resampleRgbaNearest(side.rgba, side.width, side.height, w, h);

      const backRgba = flipHorizontalRGBA(front.rgba, w, h);
      const leftRgba = flipHorizontalRGBA(sideRgba, w, h);

      const ob45 = buildObliqueFromFrontSide(front.rgba, sideRgba, w, h, 45);
      const ob135 = buildObliqueFromFrontSide(backRgba, sideRgba, w, h, 45);
      const ob225 = buildObliqueFromFrontSide(backRgba, leftRgba, w, h, 45);
      const ob315 = buildObliqueFromFrontSide(front.rgba, leftRgba, w, h, 45);

      return [
        makeCameraView(front, 0, 0, distance, fovDeg, 'Front (0°)', scratchCanvas),
        makeCameraView(
          { rgba: sideRgba, width: w, height: h, previewDataUrl: side.previewDataUrl },
          90, 0, distance, fovDeg, 'Right (90°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: backRgba, width: w, height: h, previewDataUrl: rgbaToDataUrl(backRgba, w, h, scratchCanvas) },
          180, 0, distance, fovDeg, 'Back Mirror (180°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: leftRgba, width: w, height: h, previewDataUrl: rgbaToDataUrl(leftRgba, w, h, scratchCanvas) },
          270, 0, distance, fovDeg, 'Left Mirror (270°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: ob45, width: w, height: h, previewDataUrl: rgbaToDataUrl(ob45, w, h, scratchCanvas) },
          45, elevationDeg, distance, fovDeg, 'Oblique (45°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: ob135, width: w, height: h, previewDataUrl: rgbaToDataUrl(ob135, w, h, scratchCanvas) },
          135, elevationDeg, distance, fovDeg, 'Oblique (135°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: ob225, width: w, height: h, previewDataUrl: rgbaToDataUrl(ob225, w, h, scratchCanvas) },
          225, elevationDeg, distance, fovDeg, 'Oblique (225°)', scratchCanvas,
        ),
        makeCameraView(
          { rgba: ob315, width: w, height: h, previewDataUrl: rgbaToDataUrl(ob315, w, h, scratchCanvas) },
          315, elevationDeg, distance, fovDeg, 'Oblique (315°)', scratchCanvas,
        ),
      ];
    }
    // 3+ views in ortho12 falls through to turntable around 360°
  }

  // Default: 'turntable' — evenly spaced around 360° azimuth
  return rawViews.map((rv, i) => {
    const az = (i * 360) / n;
    return makeCameraView(rv, az, elevationDeg, distance, fovDeg, `Turntable ${Math.round(az)}°`, scratchCanvas);
  });
}

// ---- 3. Analytical Cyberpunk SDF Presets & Fast Demo View Generator ----
function sdTorusXY(x, y, z, R, r) {
  const qx = Math.sqrt(x * x + y * y) - R;
  return Math.sqrt(qx * qx + z * z) - r;
}

function sdTorusYZ(x, y, z, R, r) {
  const qx = Math.sqrt(y * y + z * z) - R;
  return Math.sqrt(qx * qx + x * x) - r;
}

function sdTorusXZ(x, y, z, R, r) {
  const qx = Math.sqrt(x * x + z * z) - R;
  return Math.sqrt(qx * qx + y * y) - r;
}

function sdCapsule(px, py, pz, ax, ay, az, bx, by, bz, r) {
  const pax = px - ax, pay = py - ay, paz = pz - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const h = clamp((pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz + 1e-8), 0, 1);
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  const dz = paz - baz * h;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}

function sdBox(px, py, pz, bx, by, bz, r = 0) {
  const qx = Math.abs(px) - bx;
  const qy = Math.abs(py) - by;
  const qz = Math.abs(pz) - bz;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const oz = qz > 0 ? qz : 0;
  const m = qx > qy ? (qx > qz ? qx : qz) : (qy > qz ? qy : qz);
  return Math.sqrt(ox * ox + oy * oy + oz * oz) + (m < 0 ? m : 0) - r;
}

function smin(a, b, k) {
  const diff = a - b;
  const ad = diff < 0 ? -diff : diff;
  const h = k > ad ? (k - ad) / k : 0;
  return (a < b ? a : b) - h * h * k * 0.25;
}

// Exact 2D 5-pointed star SDF (IQ formulation)
function sdStar5_2D(px, py, r, rf) {
  const k1x = 0.809016994375;
  const k1y = -0.587785252292;
  const k2x = -0.809016994375;
  const k2y = -0.587785252292;
  let x = px < 0 ? -px : px;
  let y = py;
  const t1 = k1x * x + k1y * y;
  if (t1 > 0) { x -= 2 * t1 * k1x; y -= 2 * t1 * k1y; }
  const t2 = k2x * x + k2y * y;
  if (t2 > 0) { x -= 2 * t2 * k2x; y -= 2 * t2 * k2y; }
  if (x < 0) x = -x;
  y -= r;
  const bax = rf * (-k1y);
  const bay = rf * k1x - 1;
  const h = clamp((x * bax + y * bay) / (bax * bax + bay * bay), 0, r);
  const dx = x - bax * h;
  const dy = y - bay * h;
  return Math.sqrt(dx * dx + dy * dy) * (y * bax - x * bay >= 0 ? 1 : -1);
}

// Precomputed rotation constants for reactor_core gyro rings
const C35 = Math.cos(0.610865), S35 = Math.sin(0.610865);
const C20 = Math.cos(0.349066), S20 = Math.sin(0.349066);
const C25 = Math.cos(0.436332), S25 = Math.sin(0.436332);

function sdfCyberTorus(x, y, z, out4) {
  const dOuter = sdTorusXY(x, y, z, 0.54, 0.165);
  const dInner = sdTorusYZ(x, y, z, 0.42, 0.135);
  const dCore = Math.sqrt(x * x + y * y + z * z) - 0.18;

  let d = dOuter;
  let r = 0.12, g = 0.86, b = 0.96;
  if (dInner < d) { d = dInner; r = 0.95; g = 0.18; b = 0.62; }
  if (dCore < d)  { d = dCore;  r = 1.00; g = 0.78; b = 0.22; }
  if (out4) { out4[0] = d; out4[1] = r; out4[2] = g; out4[3] = b; }
  return d;
}

function sdfOniMask(x, y, z, out4) {
  const ax = x < 0 ? -x : x;
  const jawScale = y < 0 ? 1.0 - 0.35 * (-y) : 1.0 + 0.08 * y;
  const fx = x / (jawScale > 0.55 ? jawScale : 0.55);
  const ex1 = fx * 1.7857, ey1 = (y - 0.02) * 1.6129, ez1 = (z - 0.06) * 2.7778;
  const faceOuter = (Math.sqrt(ex1 * ex1 + ey1 * ey1 + ez1 * ez1) - 1.0) * 0.42;
  const faceBack = -(z + 0.14);
  const ex2 = fx * 2.0833, ey2 = (y - 0.02) * 1.8519, ez2 = (z + 0.24) * 2.9412;
  const faceHollow = -((Math.sqrt(ex2 * ex2 + ey2 * ey2 + ez2 * ez2) - 1.0) * 0.38);
  const cutBack = faceBack < faceHollow ? faceBack : faceHollow;
  let dFace = faceOuter > cutBack ? faceOuter : cutBack;

  const dBrow = sdCapsule(ax, y, z, 0.05, 0.20, 0.34, 0.36, 0.27, 0.20, 0.075);
  const dCheek = sdCapsule(ax, y, z, 0.22, -0.05, 0.30, 0.38, -0.18, 0.14, 0.09);
  dFace = smin(dFace, dBrow, 0.06);
  dFace = smin(dFace, dCheek, 0.06);

  const dHorn1 = sdCapsule(ax, y, z, 0.22, 0.38, 0.16, 0.42, 0.62, 0.12, 0.085);
  const dHorn2 = sdCapsule(ax, y, z, 0.42, 0.62, 0.12, 0.34, 0.80, 0.22, 0.055);
  const dHorns = smin(dHorn1, dHorn2, 0.05);

  const dVisor = sdCapsule(ax, y, z, 0.10, 0.11, 0.36, 0.30, 0.17, 0.25, 0.052);

  const dChin = sdBox(x, y + 0.34, z - 0.22, 0.24, 0.14, 0.14, 0.05);
  const dFang = sdCapsule(ax, y, z, 0.16, -0.26, 0.34, 0.18, -0.12, 0.36, 0.042);
  const dJaw = smin(dChin, dFang, 0.03);

  let d = dFace;
  let r = 0.80, g = 0.15, b = 0.22;
  if (dHorns < d) { d = dHorns; r = 0.95; g = 0.82; b = 0.46; }
  if (dVisor < d) { d = dVisor; r = 0.12; g = 0.94; b = 0.98; }
  if (dJaw < d)   { d = dJaw;   r = 0.26; g = 0.31; b = 0.40; }
  if (out4) { out4[0] = d; out4[1] = r; out4[2] = g; out4[3] = b; }
  return d;
}

function sdfReactorCore(x, y, z, out4) {
  const dCore = Math.sqrt(x * x + y * y + z * z) - 0.30;

  const x1 = C20 * x - S20 * y;
  const y1 = S20 * x + C20 * y;
  const y1b = C35 * y1 - S35 * z;
  const z1b = S35 * y1 + C35 * z;
  const dRing1 = sdTorusXZ(x1, y1b, z1b, 0.66, 0.095);

  const x2 = C25 * x + S25 * y;
  const y2 = -S25 * x + C25 * y;
  const y2b = C35 * y2 + S35 * z;
  const z2b = -S35 * y2 + C35 * z;
  const dRing2 = sdTorusXY(x2, y2b, z2b, 0.50, 0.082);

  const ay = y < 0 ? -y : y;
  const rxz = Math.sqrt(x * x + z * z) - 0.16;
  const cx = rxz > 0 ? rxz : 0;
  const cy = ay - 0.62 > 0 ? ay - 0.62 : 0;
  const dCap = Math.sqrt(cx * cx + cy * cy) - 0.055;
  const dPylon = sdCapsule(x, ay, z, 0, 0.30, 0, 0, 0.58, 0, 0.075);
  const dCaps = dCap < dPylon ? dCap : dPylon;

  let d = dCore;
  let r = 0.14, g = 0.92, b = 1.00;
  if (dRing1 < d) { d = dRing1; r = 0.36; g = 0.42; b = 0.52; }
  if (dRing2 < d) { d = dRing2; r = 0.98; g = 0.46; b = 0.12; }
  if (dCaps < d)  { d = dCaps;  r = 0.22; g = 0.25; b = 0.34; }
  if (out4) { out4[0] = d; out4[1] = r; out4[2] = g; out4[3] = b; }
  return d;
}

function sdfStarRelic(x, y, z, out4) {
  const d2 = sdStar5_2D(x, y, 0.72, 0.46);
  const az = z < 0 ? -z : z;
  const ez = az - 0.14;
  const wx = d2 > 0 ? d2 : 0;
  const wy = ez > 0 ? ez : 0;
  const m = d2 > ez ? d2 : ez;
  const dStar = (m < 0 ? m : 0) + Math.sqrt(wx * wx + wy * wy) - 0.055;

  const dBezel = sdTorusXY(x, y, az - 0.12, 0.27, 0.068);
  const zs = z * 0.85;
  const dGem = Math.sqrt(x * x + y * y + zs * zs) - 0.21;

  let d = dStar;
  let r = 0.96, g = 0.76, b = 0.20;
  if (dBezel < d) { d = dBezel; r = 0.16; g = 0.34; b = 0.88; }
  if (dGem < d)   { d = dGem;   r = 0.14; g = 0.96; b = 0.72; }
  if (out4) { out4[0] = d; out4[1] = r; out4[2] = g; out4[3] = b; }
  return d;
}

const DEMO_SDF_FN = {
  cyber_torus: sdfCyberTorus,
  oni_mask: sdfOniMask,
  reactor_core: sdfReactorCore,
  star_relic: sdfStarRelic,
};

function shadeSurfaceJS(nx, ny, nz, ar, ag, ab) {
  const d1 = Math.max(0, nx * L1[0] + ny * L1[1] + nz * L1[2]);
  const d2 = Math.max(0, nx * L2[0] + ny * L2[1] + nz * L2[2]);
  const hy = ny * 0.5 + 0.5;
  const sr = AMB_BOT[0] + (AMB_TOP[0] - AMB_BOT[0]) * hy + d1 * L1_COL[0] + d2 * L2_COL[0];
  const sg = AMB_BOT[1] + (AMB_TOP[1] - AMB_BOT[1]) * hy + d1 * L1_COL[1] + d2 * L2_COL[1];
  const sb = AMB_BOT[2] + (AMB_TOP[2] - AMB_BOT[2]) * hy + d1 * L1_COL[2] + d2 * L2_COL[2];
  return [
    clamp(ar * sr, 0, 1),
    clamp(ag * sg, 0, 1),
    clamp(ab * sb, 0, 1),
  ];
}

export function generateDemoViews(
  presetId = 'cyber_torus',
  { numViews = 12, size = 128, elevationDeg = 18, distance = 2.6, fovDeg = 42 } = {},
) {
  const preset = DEMO_SDF_FN[presetId] ? presetId : 'cyber_torus';
  const sdfFn = DEMO_SDF_FN[preset];
  const halfTan = Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const invSize = 1 / size;
  const boundR = 0.92;
  const boundR2 = boundR * boundR;
  const out4 = new Float32Array(4);
  const epsN = 0.0025;
  const scratchCanvas = makeCanvas(size, size);
  const views = [];

  for (let vi = 0; vi < numViews; vi++) {
    const az = (vi * 360) / numViews;
    // Slight alternating under-view every 3rd frame when numViews >= 6 for complete 360° top+bottom coverage
    const el = (numViews >= 6 && elevationDeg !== 0 && vi % 3 === 2) ? -elevationDeg * 0.65 : elevationDeg;
    const pos = cameraPosFromSpherical(az, el, distance);
    const { forward, right, up } = computeCameraBasis(pos, [0, 0, 0]);
    const ox = pos[0], oy = pos[1], oz = pos[2];
    const oo = ox * ox + oy * oy + oz * oz;

    const rgba = new Uint8Array(size * size * 4);

    for (let py = 0; py < size; py++) {
      const v = 1 - ((py + 0.5) * invSize) * 2;
      const vy = v * halfTan;
      const baseX = forward[0] + up[0] * vy;
      const baseY = forward[1] + up[1] * vy;
      const baseZ = forward[2] + up[2] * vy;
      const rowOff = py * size;

      for (let px = 0; px < size; px++) {
        const u = ((px + 0.5) * invSize) * 2 - 1;
        const ux = u * halfTan;
        let dx = baseX + right[0] * ux;
        let dy = baseY + right[1] * ux;
        let dz = baseZ + right[2] * ux;
        const dl = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
        dx *= dl;
        dy *= dl;
        dz *= dl;

        // Fast bounding-sphere intersection test
        const b = ox * dx + oy * dy + oz * dz;
        const disc = b * b - (oo - boundR2);
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        let t = -b - sq;
        if (t < 0.05) t = 0.05;
        const tMax = -b + sq;
        if (t > tMax) continue;

        let hit = false;
        for (let step = 0; step < 36; step++) {
          const dist = sdfFn(ox + dx * t, oy + dy * t, oz + dz * t, null);
          if (dist < 0.0028) {
            hit = true;
            break;
          }
          t += dist;
          if (t > tMax) break;
        }

        if (!hit) continue;

        const hx = ox + dx * t;
        const hy = oy + dy * t;
        const hz = oz + dz * t;
        sdfFn(hx, hy, hz, out4);
        const ar = out4[1], ag = out4[2], ab = out4[3];

        // Tetrahedron normal (4 SDF evals instead of 6)
        const d0 = sdfFn(hx + epsN, hy - epsN, hz - epsN, null);
        const d1 = sdfFn(hx - epsN, hy - epsN, hz + epsN, null);
        const d2 = sdfFn(hx - epsN, hy + epsN, hz - epsN, null);
        const d3 = sdfFn(hx + epsN, hy + epsN, hz + epsN, null);
        let nx = d0 - d1 - d2 + d3;
        let ny = -d0 - d1 + d2 + d3;
        let nz = -d0 + d1 - d2 + d3;
        const nl = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        nx *= nl;
        ny *= nl;
        nz *= nl;

        const shaded = shadeSurfaceJS(nx, ny, nz, ar, ag, ab);
        const i4 = (rowOff + px) * 4;
        rgba[i4] = Math.round(shaded[0] * 255);
        rgba[i4 + 1] = Math.round(shaded[1] * 255);
        rgba[i4 + 2] = Math.round(shaded[2] * 255);
        rgba[i4 + 3] = 255;
      }
    }

    const previewDataUrl = rgbaToDataUrl(rgba, size, size, scratchCanvas);
    views.push({
      rgba,
      width: size,
      height: size,
      azimuthDeg: az,
      elevationDeg: el,
      distance,
      fovDeg,
      pos,
      target: [0, 0, 0],
      label: `Demo ${vi + 1} (${Math.round(az)}°)`,
      previewDataUrl,
    });
  }

  return views;
}

// ---- Helper: Resample RGBA if mixed view sizes are passed ----
function resampleRgbaNearest(rgba, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return rgba;
  const out = new Uint8Array(dw * dh * 4);
  const sxScale = sw / dw;
  const syScale = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor((y + 0.5) * syScale));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor((x + 0.5) * sxScale));
      const si = (sy * sw + sx) * 4;
      const di = (y * dw + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return out;
}

// ---- 4. WGSL Compute Shaders (Wang et al. 2024 arXiv:2405.08733v1) ----

const DIFF_RENDER_WGSL = /* wgsl */ `
const GRAD_SCALE: f32 = 8192.0;
const WEIGHT_SCALE: f32 = 1024.0;

const L1: vec3f = vec3f(${L1[0].toFixed(6)}, ${L1[1].toFixed(6)}, ${L1[2].toFixed(6)});
const L1_COL: vec3f = vec3f(${L1_COL[0].toFixed(4)}, ${L1_COL[1].toFixed(4)}, ${L1_COL[2].toFixed(4)});
const L2: vec3f = vec3f(${L2[0].toFixed(6)}, ${L2[1].toFixed(6)}, ${L2[2].toFixed(6)});
const L2_COL: vec3f = vec3f(${L2_COL[0].toFixed(4)}, ${L2_COL[1].toFixed(4)}, ${L2_COL[2].toFixed(4)});
const AMB_BOT: vec3f = vec3f(${AMB_BOT[0].toFixed(4)}, ${AMB_BOT[1].toFixed(4)}, ${AMB_BOT[2].toFixed(4)});
const AMB_TOP: vec3f = vec3f(${AMB_TOP[0].toFixed(4)}, ${AMB_TOP[1].toFixed(4)}, ${AMB_TOP[2].toFixed(4)});
const BG_COL: vec3f = vec3f(${BG_COL[0].toFixed(4)}, ${BG_COL[1].toFixed(4)}, ${BG_COL[2].toFixed(4)});

struct RenderParams {
  res: u32,
  imgW: u32,
  imgH: u32,
  batchCount: u32,
  stepIdx: u32,
  previewViewIdx: u32,
  writePreview: u32,
  viewOffset: u32,
  totalViews: u32,
  epsilon: f32,
  wRgb: f32,
  wMask: f32,
  wSfs: f32,
  jitterX: f32,
  jitterY: f32,
  viewStride: u32,
};

struct ViewCam {
  pos: vec4f,     // xyz = camera origin, w = tan(fov / 2)
  forward: vec4f, // xyz = forward,       w = aspect
  right: vec4f,   // xyz = right,         w = view weight
  up: vec4f,      // xyz = up,            w = unused
};

@group(0) @binding(0) var<uniform> P: RenderParams;
@group(0) @binding(1) var<storage, read> views: array<ViewCam>;
@group(0) @binding(2) var<storage, read> targetImgs: array<u32>;
@group(0) @binding(3) var<storage, read> vox: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> gradBuf: array<atomic<i32>>;
@group(0) @binding(5) var<storage, read_write> statsBuf: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> previewBuf: array<u32>;

fn voxIdx(x: u32, y: u32, z: u32, r: u32) -> u32 {
  return (z * r + y) * r + x;
}

fn sampleVox(p: vec3f) -> vec4f {
  let rf = f32(P.res);
  let r = P.res;
  let g = clamp((p + vec3f(1.0)) * (0.5 * rf) - vec3f(0.5), vec3f(0.0), vec3f(rf - 1.0001));
  let g0 = vec3u(floor(g));
  let g1 = min(g0 + vec3u(1u), vec3u(r - 1u));
  let f = fract(g);

  let c000 = vox[voxIdx(g0.x, g0.y, g0.z, r)];
  let c100 = vox[voxIdx(g1.x, g0.y, g0.z, r)];
  let c010 = vox[voxIdx(g0.x, g1.y, g0.z, r)];
  let c110 = vox[voxIdx(g1.x, g1.y, g0.z, r)];
  let c001 = vox[voxIdx(g0.x, g0.y, g1.z, r)];
  let c101 = vox[voxIdx(g1.x, g0.y, g1.z, r)];
  let c011 = vox[voxIdx(g0.x, g1.y, g1.z, r)];
  let c111 = vox[voxIdx(g1.x, g1.y, g1.z, r)];

  let c00 = mix(c000, c100, f.x);
  let c10 = mix(c010, c110, f.x);
  let c01 = mix(c001, c101, f.x);
  let c11 = mix(c011, c111, f.x);
  let c0 = mix(c00, c10, f.y);
  let c1 = mix(c01, c11, f.y);
  return mix(c0, c1, f.z);
}

fn samplePhi(p: vec3f) -> f32 {
  return sampleVox(p).w;
}

fn samplePhiGrad(p: vec3f, epsG: f32) -> vec3f {
  let inv2e = 0.5 / epsG;
  let gx = samplePhi(p + vec3f(epsG, 0.0, 0.0)) - samplePhi(p - vec3f(epsG, 0.0, 0.0));
  let gy = samplePhi(p + vec3f(0.0, epsG, 0.0)) - samplePhi(p - vec3f(0.0, epsG, 0.0));
  let gz = samplePhi(p + vec3f(0.0, 0.0, epsG)) - samplePhi(p - vec3f(0.0, 0.0, epsG));
  return vec3f(gx, gy, gz) * inv2e;
}

fn computeShade(n: vec3f) -> vec3f {
  let d1 = max(dot(n, L1), 0.0);
  let d2 = max(dot(n, L2), 0.0);
  let amb = mix(AMB_BOT, AMB_TOP, n.y * 0.5 + 0.5);
  return amb + d1 * L1_COL + d2 * L2_COL;
}

fn shadePoint(p: vec3f, epsG: f32) -> vec3f {
  let v = sampleVox(p);
  let g = samplePhiGrad(p, epsG);
  let gn = max(length(g), 1e-5);
  let n = g / gn;
  return clamp(v.xyz * computeShade(n), vec3f(0.0), vec3f(1.0));
}

fn scatterPhiCorner(idx: u32, w: f32, gVal: f32) {
  if (w < 1e-4) { return; }
  let base = idx * 6u;
  let gInt = i32(round(gVal * w * GRAD_SCALE));
  let wInt = i32(round(w * WEIGHT_SCALE));
  if (gInt != 0) {
    atomicAdd(&gradBuf[base + 0u], gInt);
  }
  if (wInt > 0) {
    atomicAdd(&gradBuf[base + 1u], wInt);
  }
}

fn scatterPhiGrad(p: vec3f, gradVal: f32) {
  if (any(p < vec3f(-1.0)) || any(p > vec3f(1.0))) { return; }
  let gClamped = clamp(gradVal, -28.0, 28.0);
  let rf = f32(P.res);
  let r = P.res;
  let g = clamp((p + vec3f(1.0)) * (0.5 * rf) - vec3f(0.5), vec3f(0.0), vec3f(rf - 1.0001));
  let g0 = vec3u(floor(g));
  let g1 = min(g0 + vec3u(1u), vec3u(r - 1u));
  let f = fract(g);
  let om = vec3f(1.0) - f;

  scatterPhiCorner(voxIdx(g0.x, g0.y, g0.z, r), om.x * om.y * om.z, gClamped);
  scatterPhiCorner(voxIdx(g1.x, g0.y, g0.z, r), f.x  * om.y * om.z, gClamped);
  scatterPhiCorner(voxIdx(g0.x, g1.y, g0.z, r), om.x * f.y  * om.z, gClamped);
  scatterPhiCorner(voxIdx(g1.x, g1.y, g0.z, r), f.x  * f.y  * om.z, gClamped);
  scatterPhiCorner(voxIdx(g0.x, g0.y, g1.z, r), om.x * om.y * f.z,  gClamped);
  scatterPhiCorner(voxIdx(g1.x, g0.y, g1.z, r), f.x  * om.y * f.z,  gClamped);
  scatterPhiCorner(voxIdx(g0.x, g1.y, g1.z, r), om.x * f.y  * f.z,  gClamped);
  scatterPhiCorner(voxIdx(g1.x, g1.y, g1.z, r), f.x  * f.y  * f.z,  gClamped);
}

fn scatterRgbCorner(idx: u32, w: f32, gRgb: vec3f) {
  if (w < 1e-4) { return; }
  let base = idx * 6u;
  let gr = i32(round(gRgb.x * w * GRAD_SCALE));
  let gg = i32(round(gRgb.y * w * GRAD_SCALE));
  let gb = i32(round(gRgb.z * w * GRAD_SCALE));
  let wi = i32(round(w * WEIGHT_SCALE));
  if (gr != 0) { atomicAdd(&gradBuf[base + 2u], gr); }
  if (gg != 0) { atomicAdd(&gradBuf[base + 3u], gg); }
  if (gb != 0) { atomicAdd(&gradBuf[base + 4u], gb); }
  if (wi > 0)  { atomicAdd(&gradBuf[base + 5u], wi); }
}

fn scatterRgbGrad(p: vec3f, gRgbIn: vec3f, weightScale: f32) {
  if (any(p < vec3f(-1.0)) || any(p > vec3f(1.0))) { return; }
  let gRgb = clamp(gRgbIn, vec3f(-4.0), vec3f(4.0));
  let rf = f32(P.res);
  let r = P.res;
  let g = clamp((p + vec3f(1.0)) * (0.5 * rf) - vec3f(0.5), vec3f(0.0), vec3f(rf - 1.0001));
  let g0 = vec3u(floor(g));
  let g1 = min(g0 + vec3u(1u), vec3u(r - 1u));
  let f = fract(g);
  let om = vec3f(1.0) - f;

  scatterRgbCorner(voxIdx(g0.x, g0.y, g0.z, r), om.x * om.y * om.z * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g1.x, g0.y, g0.z, r), f.x  * om.y * om.z * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g0.x, g1.y, g0.z, r), om.x * f.y  * om.z * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g1.x, g1.y, g0.z, r), f.x  * f.y  * om.z * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g0.x, g0.y, g1.z, r), om.x * om.y * f.z  * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g1.x, g0.y, g1.z, r), f.x  * om.y * f.z  * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g0.x, g1.y, g1.z, r), om.x * f.y  * f.z  * weightScale, gRgb);
  scatterRgbCorner(voxIdx(g1.x, g1.y, g1.z, r), f.x  * f.y  * f.z  * weightScale, gRgb);
}

fn unpackRgba8(u: u32) -> vec4f {
  return vec4f(
    f32(u & 255u) / 255.0,
    f32((u >> 8u) & 255u) / 255.0,
    f32((u >> 16u) & 255u) / 255.0,
    f32((u >> 24u) & 255u) / 255.0
  );
}

fn packRgba8(c: vec4f) -> u32 {
  let r = u32(clamp(round(c.x * 255.0), 0.0, 255.0));
  let g = u32(clamp(round(c.y * 255.0), 0.0, 255.0));
  let b = u32(clamp(round(c.z * 255.0), 0.0, 255.0));
  let a = u32(clamp(round(c.w * 255.0), 0.0, 255.0));
  return r | (g << 8u) | (b << 16u) | (a << 24u);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.imgW || gid.y >= P.imgH || gid.z >= P.batchCount) { return; }

  let px = gid.x;
  let py = gid.y;
  let viewIdx = (P.viewOffset + gid.z * P.viewStride) % P.totalViews;
  let cam = views[viewIdx];
  let pixIdx = py * P.imgW + px;
  let tgt = unpackRgba8(targetImgs[viewIdx * P.imgW * P.imgH + pixIdx]);
  let targetMask = tgt.w;
  let targetCol = mix(BG_COL, tgt.xyz, targetMask);

  // Sub-pixel jittered ray (exact pixel center when writing live preview)
  let jx = select(P.jitterX, 0.5, P.writePreview == 1u && gid.z == 0u);
  let jy = select(P.jitterY, 0.5, P.writePreview == 1u && gid.z == 0u);
  let u = ((f32(px) + jx) / f32(P.imgW)) * 2.0 - 1.0;
  let v = 1.0 - ((f32(py) + jy) / f32(P.imgH)) * 2.0;
  let halfTan = cam.pos.w;
  let aspect = cam.forward.w;
  let o = cam.pos.xyz;
  let d = normalize(cam.forward.xyz + cam.right.xyz * (u * aspect * halfTan) + cam.up.xyz * (v * halfTan));

  // Ray-AABB intersection with [-1, 1]^3
  let safeD = select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
  let invD = vec3f(1.0) / safeD;
  let t0 = (vec3f(-1.0) - o) * invD;
  let t1 = (vec3f( 1.0) - o) * invD;
  let tMinV = min(t0, t1);
  let tMaxV = max(t0, t1);
  let tNear = max(max(tMinV.x, tMinV.y), max(tMinV.z, 0.02));
  let tFar  = min(min(tMaxV.x, tMaxV.y), tMaxV.z);

  let h = 2.0 / f32(P.res);
  let eps = P.epsilon;
  let epsG = h * 0.75;

  var hit = false;
  var tHit = tNear;
  var hasSil = false;
  var silT = tNear;
  var silPhi = 1e9;
  var silPos = vec3f(0.0);

  var minPhi = 1e9;
  var minT = tNear;

  if (tNear < tFar) {
    var t = tNear;
    var prevValid = false;
    var prevT = tNear;
    var prevPhi = 1e9;
    var prevDirDeriv = 0.0;

    for (var s = 0u; s < 76u; s++) {
      if (t > tFar) { break; }
      let p = o + d * t;
      let phi = samplePhi(p);

      if (phi > 0.0 && phi < minPhi) {
        minPhi = phi;
        minT = t;
      }

      if (phi <= 0.0) {
        // Refine surface intersection via 1D secant step
        let frac = select(0.0, clamp(prevPhi / max(prevPhi - phi, 1e-6), 0.0, 1.0), prevValid && prevPhi > 0.0);
        tHit = mix(prevT, t, frac);
        hit = true;
        break;
      }

      // Track relaxed silhouette local minimum y* where phi(y*) in (0, eps] and grad(phi).d ~= 0
      var dirDeriv = 0.0;
      let nearBand = phi <= eps * 2.2;
      if (nearBand) {
        let gHere = samplePhiGrad(p, epsG);
        dirDeriv = dot(gHere, d);
        if (prevValid && prevPhi > 0.0 && prevDirDeriv < 0.0 && dirDeriv >= 0.0) {
          // 1D secant root of dirDeriv(t) = 0
          let alpha = clamp(-prevDirDeriv / max(dirDeriv - prevDirDeriv, 1e-6), 0.0, 1.0);
          let tStar = mix(prevT, t, alpha);
          let pStar = o + d * tStar;
          let phiStar = samplePhi(pStar);
          if (phiStar > 0.0 && phiStar <= eps && (!hasSil || phiStar < silPhi)) {
            hasSil = true;
            silT = tStar;
            silPos = pStar;
            silPhi = phiStar;
          }
        }
      }

      prevValid = nearBand;
      prevT = t;
      prevPhi = phi;
      prevDirDeriv = dirDeriv;

      // Adaptive safe sphere-trace step (fine steps near the relaxed band so y* is never skipped)
      let stepFar = clamp(phi * 0.80, h * 0.18, 0.14);
      let stepNear = clamp(phi * 0.55, h * 0.12, eps * 0.35);
      t += select(stepFar, stepNear, phi <= eps * 1.6);
    }

    // Fallback single-step refinement around closest approach if grazing minimum wasn't bracketed
    if (!hit && !hasSil && minPhi > 0.0 && minPhi <= eps) {
      let pMin = o + d * minT;
      let gMin = dot(samplePhiGrad(pMin, epsG), d);
      let tStar = clamp(minT - gMin * h * 0.4, tNear, tFar);
      let pStar = o + d * tStar;
      let phiStar = samplePhi(pStar);
      if (phiStar > 0.0 && phiStar <= eps) {
        hasSil = true;
        silT = tStar;
        silPos = pStar;
        silPhi = phiStar;
      } else {
        hasSil = true;
        silT = minT;
        silPos = pMin;
        silPhi = minPhi;
      }
    }
  }

  // Forward shaded prediction
  var predRgb = BG_COL;
  var predMask = 0.0;
  var hitPos = vec3f(0.0);
  var hitAlbedo = vec3f(0.5);
  var hitN = vec3f(0.0, 1.0, 0.0);
  var hitGn = 1.0;
  var hitShade = vec3f(1.0);

  if (hit) {
    hitPos = o + d * tHit;
    let hv = sampleVox(hitPos);
    hitAlbedo = hv.xyz;
    let hg = samplePhiGrad(hitPos, epsG);
    hitGn = max(length(hg), 1e-5);
    hitN = hg / hitGn;
    hitShade = computeShade(hitN);
    predRgb = clamp(hitAlbedo * hitShade, vec3f(0.0), vec3f(1.0));
    predMask = 1.0;
  }

  let dRgb = predRgb - targetCol;
  let dMask = predMask - targetMask;

  // ---- Adjoint Backpropagation (Wang et al. 2024, Eq. 12-14 + Interior Derivatives) ----
  let invEps = 1.0 / max(eps, 1e-4);

  if (hit) {
    if (targetMask >= 0.5) {
      // 1. Interior Albedo Derivative: dL/d(albedo) = (pred - target) * shade(n)
      let gAlbedo = dRgb * hitShade * P.wRgb;
      scatterRgbGrad(hitPos, gAlbedo, targetMask);

      // 2. Shape-from-Shading Normal Derivative: dL/d(grad phi) -> 6 finite-diff neighbors
      if (P.wSfs > 1e-4) {
        let wCol = dRgb * hitAlbedo * P.wRgb;
        let k1 = select(0.0, 1.0, dot(hitN, L1) > 0.0);
        let k2 = select(0.0, 1.0, dot(hitN, L2) > 0.0);
        let dL_dN = L1 * (k1 * dot(wCol, L1_COL))
                  + L2 * (k2 * dot(wCol, L2_COL))
                  + vec3f(0.0, 0.5 * dot(wCol, AMB_TOP - AMB_BOT), 0.0);
        let dL_dG = clamp((dL_dN - hitN * dot(dL_dN, hitN)) / max(hitGn, 0.35), vec3f(-1.5), vec3f(1.5));
        let sfsStep = P.wSfs * 0.5;
        scatterPhiGrad(hitPos + vec3f(epsG, 0.0, 0.0),  dL_dG.x * sfsStep);
        scatterPhiGrad(hitPos - vec3f(epsG, 0.0, 0.0), -dL_dG.x * sfsStep);
        scatterPhiGrad(hitPos + vec3f(0.0, epsG, 0.0),  dL_dG.y * sfsStep);
        scatterPhiGrad(hitPos - vec3f(0.0, epsG, 0.0), -dL_dG.y * sfsStep);
        scatterPhiGrad(hitPos + vec3f(0.0, 0.0, epsG),  dL_dG.z * sfsStep);
        scatterPhiGrad(hitPos - vec3f(0.0, 0.0, epsG), -dL_dG.z * sfsStep);
      }
    } else {
      // Excess geometry carving: predMask = 1, targetMask < 0.5 -> push phi positive (negative grad!)
      let gCarve = -invEps * (P.wMask * (1.0 - targetMask) + 0.35 * P.wRgb * dot(dRgb, dRgb));
      scatterPhiGrad(hitPos, gCarve);
      // Gentle interior probes along ray inside phi < 0 so concavities & torus holes carve cleanly
      for (var k = 1u; k <= 3u; k++) {
        let tp = tHit + f32(k) * h * 1.4;
        if (tp >= tFar) { break; }
        let pp = o + d * tp;
        if (samplePhi(pp) < 0.0) {
          scatterPhiGrad(pp, gCarve * 0.32);
        } else {
          break;
        }
      }
    }

    // 3. Self-Occlusion Relaxed Silhouette Integral (ray grazed y* before hitting deeper x_behind)
    if (hasSil && (tHit - silT) > max(eps * 1.4, h * 1.8)) {
      let fgSil = shadePoint(silPos, epsG);
      let deltaF = fgSil - predRgb;
      let gSil = -invEps * (P.wRgb * dot(dRgb, deltaF));
      scatterPhiGrad(silPos, gSil);
    }
  } else {
    // Miss ray
    if (hasSil) {
      // Relaxed Boundary Integral (Wang et al. Eq. 12-14):
      //   dL/dphi(y*) = -(1/eps) * (w_rgb * dot(pred - target, f_fg(y*) - f_bg) + w_mask * (m_pred - m_target))
      let fgSil = shadePoint(silPos, epsG);
      let deltaF = fgSil - BG_COL;
      let gSil = -invEps * (P.wRgb * dot(dRgb, deltaF) + P.wMask * dMask);
      scatterPhiGrad(silPos, gSil);

      // Pre-seed albedo along growing silhouette so new protrusions inherit target color cleanly
      if (targetMask > 0.5) {
        let curAlb = sampleVox(silPos).xyz;
        let estAlb = clamp(tgt.xyz * 1.15, vec3f(0.0), vec3f(1.0));
        scatterRgbGrad(silPos, (curAlb - estAlb) * 0.5, 0.20);
      }
    } else if (targetMask > 0.5 && minPhi < 1e8) {
      // Far-miss helper: gently pull phi downward at closest approach so protrusions outside r=0.65 grow into eps-band
      let pClose = o + d * minT;
      let gFar = (P.wMask * 0.55) / max(eps, minPhi);
      scatterPhiGrad(pClose, gFar);
      let curAlb = sampleVox(pClose).xyz;
      scatterRgbGrad(pClose, (curAlb - tgt.xyz) * 0.4, 0.10);
    }
  }

  // ---- Accumulate Stats (Loss, Silhouette IoU, Foreground PSNR) ----
  let rgbErr = dot(dRgb, dRgb) / 3.0;
  let maskErr = dMask * dMask;
  atomicAdd(&statsBuf[0u], u32(round(rgbErr * 256.0)));
  atomicAdd(&statsBuf[1u], u32(round(maskErr * 256.0)));
  let predFg = predMask > 0.5;
  let tgtFg = targetMask > 0.5;
  if (predFg && tgtFg) { atomicAdd(&statsBuf[2u], 1u); }
  if (predFg || tgtFg) {
    atomicAdd(&statsBuf[3u], 1u);
    atomicAdd(&statsBuf[6u], u32(round(rgbErr * 256.0)));
    atomicAdd(&statsBuf[7u], 1u);
  }
  atomicAdd(&statsBuf[4u], 1u);
  if (hit) { atomicAdd(&statsBuf[5u], 1u); }

  // ---- Live Preview Buffer (view slot 0 when writePreview == 1) ----
  if (P.writePreview == 1u && gid.z == 0u) {
    let outColor = select(vec4f(0.0, 0.0, 0.0, 0.0), vec4f(predRgb, 1.0), hit);
    previewBuf[pixIdx] = packRgba8(outColor);
  }
}
`;

const ADAM_STEP_WGSL = /* wgsl */ `
const GRAD_SCALE: f32 = 8192.0;
const WEIGHT_SCALE: f32 = 1024.0;

struct AdamParams {
  res: u32,
  step: u32,
  lrPhi: f32,
  lrRgb: f32,
  beta1: f32,
  beta2: f32,
  eikWeight: f32,
  lapWeight: f32,
  rgbDiffuse: f32,
  phiClamp: f32,
  rgbLapWeight: f32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> P: AdamParams;
@group(0) @binding(1) var<storage, read> voxIn: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> voxOut: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> gradBuf: array<i32>;
@group(0) @binding(4) var<storage, read_write> adamM: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> adamV: array<vec4f>;

fn vIdx(x: i32, y: i32, z: i32, r: i32) -> u32 {
  let cx = clamp(x, 0, r - 1);
  let cy = clamp(y, 0, r - 1);
  let cz = clamp(z, 0, r - 1);
  return u32((cz * r + cy) * r + cx);
}

fn readPhi(x: i32, y: i32, z: i32, r: i32) -> f32 {
  return voxIn[vIdx(x, y, z, r)].w;
}

// Staggered half-face Eikonal flux: ((||grad|| - 1) / ||grad||) * grad_axis
fn faceFlux(dAxis: f32, dT1: f32, dT2: f32, invH: f32) -> f32 {
  let ga = dAxis * invH;
  let gt1 = dT1 * invH;
  let gt2 = dT2 * invH;
  let norm = sqrt(ga * ga + gt1 * gt1 + gt2 * gt2 + 1e-6);
  let coeff = clamp((norm - 1.0) / norm, -0.45, 1.0);
  return coeff * ga;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let r = P.res;
  if (gid.x >= r || gid.y >= r || gid.z >= r) { return; }

  let ri = i32(r);
  let x = i32(gid.x);
  let y = i32(gid.y);
  let z = i32(gid.z);
  let idx = (gid.z * r + gid.y) * r + gid.x;
  let base = idx * 6u;

  // Read & clear accumulated adjoint gradients
  let gPhiRaw = f32(gradBuf[base + 0u]) / GRAD_SCALE;
  let wPhi    = f32(gradBuf[base + 1u]) / WEIGHT_SCALE;
  let gRgbRaw = vec3f(
    f32(gradBuf[base + 2u]),
    f32(gradBuf[base + 3u]),
    f32(gradBuf[base + 4u])
  ) / GRAD_SCALE;
  let wRgb = f32(gradBuf[base + 5u]) / WEIGHT_SCALE;

  gradBuf[base + 0u] = 0;
  gradBuf[base + 1u] = 0;
  gradBuf[base + 2u] = 0;
  gradBuf[base + 3u] = 0;
  gradBuf[base + 4u] = 0;
  gradBuf[base + 5u] = 0;

  let cur = voxIn[idx];
  let phi = cur.w;
  var rgb = cur.xyz;

  // Normalized data-term gradients
  var gPhi = select(0.0, gPhiRaw / (wPhi + 0.5), wPhi > 1e-4);
  var gRgb = select(vec3f(0.0), gRgbRaw / (wRgb + 0.25), wRgb > 1e-4);

  // 6-neighbor reads
  let vxP = voxIn[vIdx(x + 1, y, z, ri)];
  let vxM = voxIn[vIdx(x - 1, y, z, ri)];
  let vyP = voxIn[vIdx(x, y + 1, z, ri)];
  let vyM = voxIn[vIdx(x, y - 1, z, ri)];
  let vzP = voxIn[vIdx(x, y, z + 1, ri)];
  let vzM = voxIn[vIdx(x, y, z - 1, ri)];

  // Edge-preserving bilateral RGB smoothness (eliminates color speckles without blurring material seams)
  if (P.rgbLapWeight > 1e-5) {
    let d0 = vxP.xyz - rgb; let w0 = exp(-dot(d0, d0) * 12.0);
    let d1 = vxM.xyz - rgb; let w1 = exp(-dot(d1, d1) * 12.0);
    let d2 = vyP.xyz - rgb; let w2 = exp(-dot(d2, d2) * 12.0);
    let d3 = vyM.xyz - rgb; let w3 = exp(-dot(d3, d3) * 12.0);
    let d4 = vzP.xyz - rgb; let w4 = exp(-dot(d4, d4) * 12.0);
    let d5 = vzM.xyz - rgb; let w5 = exp(-dot(d5, d5) * 12.0);
    let wSum = max(w0 + w1 + w2 + w3 + w4 + w5, 1e-4);
    let rgbBilatAvg = (vxP.xyz * w0 + vxM.xyz * w1 + vyP.xyz * w2 + vyM.xyz * w3 + vzP.xyz * w4 + vzM.xyz * w5) / wSum;
    gRgb += P.rgbLapWeight * (rgb - rgbBilatAvg);
  }

  // 1. Exact Euler-Lagrange Eikonal regularization gradient: -div(((||grad|| - 1)/||grad||) * grad)
  if (P.eikWeight > 1e-5) {
    let invH = 0.5 * f32(r); // 1 / (2 / res)
    let fxp = faceFlux(
      vxP.w - phi,
      0.25 * ((vyP.w - vyM.w) + (readPhi(x + 1, y + 1, z, ri) - readPhi(x + 1, y - 1, z, ri))),
      0.25 * ((vzP.w - vzM.w) + (readPhi(x + 1, y, z + 1, ri) - readPhi(x + 1, y, z - 1, ri))),
      invH
    );
    let fxm = faceFlux(
      phi - vxM.w,
      0.25 * ((vyP.w - vyM.w) + (readPhi(x - 1, y + 1, z, ri) - readPhi(x - 1, y - 1, z, ri))),
      0.25 * ((vzP.w - vzM.w) + (readPhi(x - 1, y, z + 1, ri) - readPhi(x - 1, y, z - 1, ri))),
      invH
    );
    let fyp = faceFlux(
      vyP.w - phi,
      0.25 * ((vxP.w - vxM.w) + (readPhi(x + 1, y + 1, z, ri) - readPhi(x - 1, y + 1, z, ri))),
      0.25 * ((vzP.w - vzM.w) + (readPhi(x, y + 1, z + 1, ri) - readPhi(x, y + 1, z - 1, ri))),
      invH
    );
    let fym = faceFlux(
      phi - vyM.w,
      0.25 * ((vxP.w - vxM.w) + (readPhi(x + 1, y - 1, z, ri) - readPhi(x - 1, y - 1, z, ri))),
      0.25 * ((vzP.w - vzM.w) + (readPhi(x, y - 1, z + 1, ri) - readPhi(x, y - 1, z - 1, ri))),
      invH
    );
    let fzp = faceFlux(
      vzP.w - phi,
      0.25 * ((vxP.w - vxM.w) + (readPhi(x + 1, y, z + 1, ri) - readPhi(x - 1, y, z + 1, ri))),
      0.25 * ((vyP.w - vyM.w) + (readPhi(x, y + 1, z + 1, ri) - readPhi(x, y - 1, z + 1, ri))),
      invH
    );
    let fzm = faceFlux(
      phi - vzM.w,
      0.25 * ((vxP.w - vxM.w) + (readPhi(x + 1, y, z - 1, ri) - readPhi(x - 1, y, z - 1, ri))),
      0.25 * ((vyP.w - vyM.w) + (readPhi(x, y + 1, z - 1, ri) - readPhi(x, y - 1, z - 1, ri))),
      invH
    );
    let eikGrad = -((fxp - fxm) + (fyp - fym) + (fzp - fzm));
    gPhi += P.eikWeight * clamp(eikGrad, -2.0, 2.0);
  }

  // 2. Mild Laplacian smoothness: d/dphi [0.5 * sum (phi - phi_nb)^2] = 6 * (phi - phiAvg6)
  let phiAvg6 = (vxP.w + vxM.w + vyP.w + vyM.w + vzP.w + vzM.w) / 6.0;
  gPhi += P.lapWeight * (phi - phiAvg6) * 6.0;

  // Keep outermost boundary shell strictly exterior so object never fuses to box walls
  let isBorder = (gid.x == 0u || gid.x == r - 1u || gid.y == 0u || gid.y == r - 1u || gid.z == 0u || gid.z == r - 1u);
  if (isBorder && phi < 0.06) {
    gPhi -= (0.06 - phi) * 4.0;
  }

  // Adam update for (r, g, b, phi)
  let gVec = vec4f(gRgb, gPhi);
  let mPrev = adamM[idx];
  let vPrev = adamV[idx];
  let m = P.beta1 * mPrev + (1.0 - P.beta1) * gVec;
  let v = P.beta2 * vPrev + (1.0 - P.beta2) * (gVec * gVec);
  adamM[idx] = m;
  adamV[idx] = v;

  let sf = f32(max(P.step, 1u));
  let bc1 = max(1.0 - pow(P.beta1, sf), 1e-4);
  let bc2 = max(1.0 - pow(P.beta2, sf), 1e-4);
  let mHat = m / bc1;
  let vHat = v / bc2;

  let lrVec = vec4f(P.lrRgb, P.lrRgb, P.lrRgb, P.lrPhi);
  let delta = lrVec * mHat / (sqrt(vHat) + vec4f(1e-5));

  var newPhi = clamp(phi - delta.w, -P.phiClamp, P.phiClamp);
  if (isBorder) {
    newPhi = max(newPhi, 0.04);
  }
  rgb = rgb - delta.xyz;

  // Gentle RGB diffusion on unobserved voxels so interior/backside colors stay coherent
  if (wRgb < 0.05 && P.rgbDiffuse > 0.0) {
    let rgbAvg6 = (vxP.xyz + vxM.xyz + vyP.xyz + vyM.xyz + vzP.xyz + vzM.xyz) / 6.0;
    rgb = mix(rgb, rgbAvg6, P.rgbDiffuse);
  }
  rgb = clamp(rgb, vec3f(0.0), vec3f(1.0));

  voxOut[idx] = vec4f(rgb, newPhi);
}
`;

const REDISTANCE_WGSL = /* wgsl */ `
struct RedistParams {
  res: u32,
  dt: f32,
  h: f32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> P: RedistParams;
@group(0) @binding(1) var<storage, read> vox0: array<vec4f>;
@group(0) @binding(2) var<storage, read> voxSrc: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> voxDst: array<vec4f>;

fn vIdx(x: i32, y: i32, z: i32, r: i32) -> u32 {
  let cx = clamp(x, 0, r - 1);
  let cy = clamp(y, 0, r - 1);
  let cz = clamp(z, 0, r - 1);
  return u32((cz * r + cy) * r + cx);
}

fn godunovAxisSq(a: f32, b: f32, sgnPos: bool) -> f32 {
  if (sgnPos) {
    let ap = max(a, 0.0);
    let bm = min(b, 0.0);
    return max(ap * ap, bm * bm);
  }
  let am = min(a, 0.0);
  let bp = max(b, 0.0);
  return max(am * am, bp * bp);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let r = P.res;
  if (gid.x >= r || gid.y >= r || gid.z >= r) { return; }

  let ri = i32(r);
  let x = i32(gid.x);
  let y = i32(gid.y);
  let z = i32(gid.z);
  let idx = (gid.z * r + gid.y) * r + gid.x;

  let cur = voxSrc[idx];
  let phi = cur.w;
  let phi0 = vox0[idx].w;
  let invH = 1.0 / P.h;

  let a = (phi - voxSrc[vIdx(x - 1, y, z, ri)].w) * invH;
  let b = (voxSrc[vIdx(x + 1, y, z, ri)].w - phi) * invH;
  let c = (phi - voxSrc[vIdx(x, y - 1, z, ri)].w) * invH;
  let d = (voxSrc[vIdx(x, y + 1, z, ri)].w - phi) * invH;
  let e = (phi - voxSrc[vIdx(x, y, z - 1, ri)].w) * invH;
  let f = (voxSrc[vIdx(x, y, z + 1, ri)].w - phi) * invH;

  let sgnPos = phi0 >= 0.0;
  let gx2 = godunovAxisSq(a, b, sgnPos);
  let gy2 = godunovAxisSq(c, d, sgnPos);
  let gz2 = godunovAxisSq(e, f, sgnPos);
  let gNorm = sqrt(gx2 + gy2 + gz2);

  // Sussman smoothed sign anchors the zero level set phi0 = 0
  let sPhi0 = phi0 / sqrt(phi0 * phi0 + P.h * P.h);
  let newPhi = clamp(phi - P.dt * sPhi0 * (gNorm - 1.0), -1.8, 1.8);
  voxDst[idx] = vec4f(cur.xyz, newPhi);
}
`;

const UPSAMPLE_WGSL = /* wgsl */ `
struct UpsampleParams {
  srcRes: u32,
  dstRes: u32,
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> P: UpsampleParams;
@group(0) @binding(1) var<storage, read> srcVox: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dstVox: array<vec4f>;

fn sIdx(x: u32, y: u32, z: u32, r: u32) -> u32 {
  return (z * r + y) * r + x;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let dr = P.dstRes;
  if (gid.x >= dr || gid.y >= dr || gid.z >= dr) { return; }

  let sr = P.srcRes;
  let srf = f32(sr);
  let drf = f32(dr);
  // Map destination voxel center -> normalized [-1, 1] -> source voxel center space
  let p = (vec3f(gid) + vec3f(0.5)) * (2.0 / drf) - vec3f(1.0);
  let g = clamp((p + vec3f(1.0)) * (0.5 * srf) - vec3f(0.5), vec3f(0.0), vec3f(srf - 1.0001));
  let g0 = vec3u(floor(g));
  let g1 = min(g0 + vec3u(1u), vec3u(sr - 1u));
  let f = fract(g);

  let c000 = srcVox[sIdx(g0.x, g0.y, g0.z, sr)];
  let c100 = srcVox[sIdx(g1.x, g0.y, g0.z, sr)];
  let c010 = srcVox[sIdx(g0.x, g1.y, g0.z, sr)];
  let c110 = srcVox[sIdx(g1.x, g1.y, g0.z, sr)];
  let c001 = srcVox[sIdx(g0.x, g0.y, g1.z, sr)];
  let c101 = srcVox[sIdx(g1.x, g0.y, g1.z, sr)];
  let c011 = srcVox[sIdx(g0.x, g1.y, g1.z, sr)];
  let c111 = srcVox[sIdx(g1.x, g1.y, g1.z, sr)];

  let c00 = mix(c000, c100, f.x);
  let c10 = mix(c010, c110, f.x);
  let c01 = mix(c001, c101, f.x);
  let c11 = mix(c011, c111, f.x);
  let c0 = mix(c00, c10, f.y);
  let c1 = mix(c01, c11, f.y);

  let dIdx = (gid.z * dr + gid.y) * dr + gid.x;
  dstVox[dIdx] = mix(c0, c1, f.z);
}
`;

// Volume-preserving Taubin smooth (+lambda / -mu) on phi + bilateral narrow-band RGB smooth
const SMOOTH_WGSL = /* wgsl */ `
struct SmoothParams {
  res: u32,
  phiLambda: f32,
  rgbWeight: f32,
  bandWidth: f32,
};

@group(0) @binding(0) var<uniform> P: SmoothParams;
@group(0) @binding(1) var<storage, read> voxSrc: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> voxDst: array<vec4f>;

fn vIdx(x: i32, y: i32, z: i32, r: i32) -> u32 {
  let cx = clamp(x, 0, r - 1);
  let cy = clamp(y, 0, r - 1);
  let cz = clamp(z, 0, r - 1);
  return u32((cz * r + cy) * r + cx);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let r = P.res;
  if (gid.x >= r || gid.y >= r || gid.z >= r) { return; }

  let idx = (gid.z * r + gid.y) * r + gid.x;
  let cur = voxSrc[idx];

  let isBorder = (gid.x == 0u || gid.x == r - 1u || gid.y == 0u || gid.y == r - 1u || gid.z == 0u || gid.z == r - 1u);
  if (isBorder) {
    voxDst[idx] = cur;
    return;
  }

  let ri = i32(r);
  let x = i32(gid.x);
  let y = i32(gid.y);
  let z = i32(gid.z);

  let vxP = voxSrc[vIdx(x + 1, y, z, ri)];
  let vxM = voxSrc[vIdx(x - 1, y, z, ri)];
  let vyP = voxSrc[vIdx(x, y + 1, z, ri)];
  let vyM = voxSrc[vIdx(x, y - 1, z, ri)];
  let vzP = voxSrc[vIdx(x, y, z + 1, ri)];
  let vzM = voxSrc[vIdx(x, y, z - 1, ri)];

  let bandMask = 1.0 - smoothstep(P.bandWidth * 0.65, P.bandWidth, abs(cur.w));

  var newPhi = cur.w;
  if (abs(P.phiLambda) > 1e-5 && bandMask > 1e-4) {
    let phiAvg6 = (vxP.w + vxM.w + vyP.w + vyM.w + vzP.w + vzM.w) / 6.0;
    newPhi = clamp(cur.w + (P.phiLambda * bandMask) * (phiAvg6 - cur.w), -1.8, 1.8);
  }

  var newRgb = cur.xyz;
  if (P.rgbWeight > 1e-5 && bandMask > 1e-4) {
    let invBand = 1.0 / max(P.bandWidth * 0.35, 1e-4);
    let d0 = vxP.xyz - cur.xyz; let w0 = exp(-dot(d0, d0) * 14.0 - abs(vxP.w) * invBand);
    let d1 = vxM.xyz - cur.xyz; let w1 = exp(-dot(d1, d1) * 14.0 - abs(vxM.w) * invBand);
    let d2 = vyP.xyz - cur.xyz; let w2 = exp(-dot(d2, d2) * 14.0 - abs(vyP.w) * invBand);
    let d3 = vyM.xyz - cur.xyz; let w3 = exp(-dot(d3, d3) * 14.0 - abs(vyM.w) * invBand);
    let d4 = vzP.xyz - cur.xyz; let w4 = exp(-dot(d4, d4) * 14.0 - abs(vzP.w) * invBand);
    let d5 = vzM.xyz - cur.xyz; let w5 = exp(-dot(d5, d5) * 14.0 - abs(vzM.w) * invBand);
    let wSum = w0 + w1 + w2 + w3 + w4 + w5;
    if (wSum > 1e-5) {
      let rgbAvg = (vxP.xyz * w0 + vxM.xyz * w1 + vyP.xyz * w2 + vyM.xyz * w3 + vzP.xyz * w4 + vzM.xyz * w5) / wSum;
      newRgb = clamp(mix(cur.xyz, rgbAvg, P.rgbWeight * bandMask), vec3f(0.0), vec3f(1.0));
    }
  }

  voxDst[idx] = vec4f(newRgb, newPhi);
}
`;

// ---- Narrow-Band Upwind RGB Propagation (eliminates trilinear dark fringe bleeding!) ----
function dilateNarrowBandRgb(distF32, rgbF32, res) {
  const n = res * res * res;
  const h = 2.0 / res;
  const band = Math.max(0.18, h * 5.0);
  const src = new Float32Array(rgbF32);
  const dst = new Float32Array(rgbF32);
  const r2 = res * res;

  // 8 upwind sweeps pulling color outward/inward from smaller |phi| toward larger |phi|
  for (let pass = 0; pass < 8; pass++) {
    const a = (pass & 1) === 0 ? src : dst;
    const b = (pass & 1) === 0 ? dst : src;
    b.set(a);

    for (let z = 0; z < res; z++) {
      const zOff = z * r2;
      for (let y = 0; y < res; y++) {
        const yzOff = zOff + y * res;
        for (let x = 0; x < res; x++) {
          const i = yzOff + x;
          const ad = Math.abs(distF32[i]);
          // Keep voxels right on the surface anchored; dilate into surrounding narrow band
          if (ad < h * 0.85 || ad > band) continue;

          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let wSum = 0;

          if (x > 0) {
            const ni = i - 1;
            const nd = Math.abs(distF32[ni]);
            if (nd < ad) { const w = ad - nd; const c = ni * 3; rSum += a[c] * w; gSum += a[c + 1] * w; bSum += a[c + 2] * w; wSum += w; }
          }
          if (x + 1 < res) {
            const ni = i + 1;
            const nd = Math.abs(distF32[ni]);
            if (nd < ad) { const w = ad - nd; const c = ni * 3; rSum += a[c] * w; gSum += a[c + 1] * w; bSum += a[c + 2] * w; wSum += w; }
          }
          if (y > 0) {
            const ni = i - res;
            const nd = Math.abs(distF32[ni]);
            if (nd < ad) { const w = ad - nd; const c = ni * 3; rSum += a[c] * w; gSum += a[c + 1] * w; bSum += a[c + 2] * w; wSum += w; }
          }
          if (y + 1 < res) {
            const ni = i + res;
            const nd = Math.abs(distF32[ni]);
            if (nd < ad) { const w = ad - nd; const c = ni * 3; rSum += a[c] * w; gSum += a[c + 1] * w; bSum += a[c + 2] * w; wSum += w; }
          }
          if (z > 0) {
            const ni = i - r2;
            const nd = Math.abs(distF32[ni]);
            if (nd < ad) { const w = ad - nd; const c = ni * 3; rSum += a[c] * w; gSum += a[c + 1] * w; bSum += a[c + 2] * w; wSum += w; }
          }
          if (z + 1 < res) {
            const ni = i + r2;
            const nd = Math.abs(distF32[ni]);
            if (nd < ad) { const w = ad - nd; const c = ni * 3; rSum += a[c] * w; gSum += a[c + 1] * w; bSum += a[c + 2] * w; wSum += w; }
          }

          if (wSum > 1e-6) {
            const c = i * 3;
            const invW = 1 / wSum;
            b[c] = rSum * invW;
            b[c + 1] = gSum * invW;
            b[c + 2] = bSum * invW;
          }
        }
      }
    }
  }

  const finalRgb = (8 & 1) === 0 ? src : dst;
  const rgbU8 = new Uint8Array(n * 3);
  for (let i = 0; i < n * 3; i++) {
    rgbU8[i] = Math.round(clamp(finalRgb[i], 0, 1) * 255);
  }
  return rgbU8;
}

function yieldFrame() {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeAbortError() {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Image-to-SDF reconstruction aborted', 'AbortError');
  }
  const err = new Error('Image-to-SDF reconstruction aborted');
  err.name = 'AbortError';
  return err;
}

// ---- 5. WebGPU Differentiable Rendering Optimizer ----
export function createImageToSdfOptimizer(device) {
  if (!device) {
    throw new Error('createImageToSdfOptimizer requires a valid GPUDevice');
  }

  let pipelinesPromise = null;
  let destroyed = false;

  async function compileShader(code, label) {
    const mod = device.createShaderModule({ code, label });
    const info = await mod.getCompilationInfo();
    const errs = info.messages.filter((m) => m.type === 'error');
    if (errs.length > 0) {
      throw new Error(`WGSL compile error (${label}):\n${errs.map((e) => `L${e.lineNum}: ${e.message}`).join('\n')}`);
    }
    return mod;
  }

  async function getPipelines() {
    if (!pipelinesPromise) {
      pipelinesPromise = (async () => {
        const [mRender, mAdam, mRedist, mUp, mSmooth] = await Promise.all([
          compileShader(DIFF_RENDER_WGSL, 'img2sdf-diff-render'),
          compileShader(ADAM_STEP_WGSL, 'img2sdf-adam-step'),
          compileShader(REDISTANCE_WGSL, 'img2sdf-redistance'),
          compileShader(UPSAMPLE_WGSL, 'img2sdf-upsample'),
          compileShader(SMOOTH_WGSL, 'img2sdf-smooth'),
        ]);
        return {
          render: device.createComputePipeline({ layout: 'auto', compute: { module: mRender, entryPoint: 'main' }, label: 'img2sdf-render-pipe' }),
          adam: device.createComputePipeline({ layout: 'auto', compute: { module: mAdam, entryPoint: 'main' }, label: 'img2sdf-adam-pipe' }),
          redistance: device.createComputePipeline({ layout: 'auto', compute: { module: mRedist, entryPoint: 'main' }, label: 'img2sdf-redist-pipe' }),
          upsample: device.createComputePipeline({ layout: 'auto', compute: { module: mUp, entryPoint: 'main' }, label: 'img2sdf-upsample-pipe' }),
          smooth: device.createComputePipeline({ layout: 'auto', compute: { module: mSmooth, entryPoint: 'main' }, label: 'img2sdf-smooth-pipe' }),
        };
      })();
    }
    return pipelinesPromise;
  }

  function buildStagePlan(targetRes, quality) {
    const resList = [];
    if (targetRes > 16) resList.push(16);
    if (targetRes > 32) resList.push(32);
    resList.push(targetRes);

    const stepPresets = {
      fast:     [45, 40, 35],
      balanced: [70, 65, 55],
      high:     [100, 90, 80],
    };
    const rawSteps = stepPresets[quality] || stepPresets.balanced;
    const lrPhiHi  = [0.042, 0.018, 0.0085];
    const lrPhiLo  = [0.010, 0.0035, 0.0010];
    const lrRgbHi  = [0.085, 0.062, 0.045];
    const lrRgbLo  = [0.022, 0.014, 0.008];
    const sfsW     = [0.06,  0.10,  0.12];
    const redistEvery = [18, 20, 20];
    const redistIters = [6,  8,  8];
    const endRedist   = [10, 12, 20];

    return resList.map((res, idx) => {
      const k = Math.min(idx, 2);
      // Scale Laplacian weight UP with resolution (since discrete laplacian scales as h^2 = (2/res)^2)
      const resScale = res / 16;
      const lapWeight = 0.065 * resScale * (k === 2 ? 1.35 : 1.0);
      const rgbLapWeight = 0.035 * Math.sqrt(resScale);
      return {
        res,
        steps: rawSteps[k],
        lrPhiHi: lrPhiHi[k],
        lrPhiLo: lrPhiLo[k],
        lrRgbHi: lrRgbHi[k],
        lrRgbLo: lrRgbLo[k],
        lapWeight,
        rgbLapWeight,
        wSfs: sfsW[k],
        redistEvery: redistEvery[k],
        redistIters: redistIters[k],
        endRedist: endRedist[k],
      };
    });
  }

  async function reconstruct({
    views,
    targetRes = 64,
    quality = 'balanced',
    epsilonScale = 2.0,
    eikonalWeight = 0.08,
    onProgress = null,
    signal = null,
  } = {}) {
    if (destroyed) throw new Error('Optimizer has been destroyed');
    if (!views || views.length === 0) throw new Error('At least one camera view is required');
    if (signal?.aborted) throw makeAbortError();

    const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const pipes = await getPipelines();
    if (signal?.aborted) throw makeAbortError();

    const imgW = views[0].width || 128;
    const imgH = views[0].height || 128;
    const totalViews = views.length;
    const previewViewIdx = 0;

    // Normalize all target images to imgW x imgH & pack into single GPU u32 array
    const packedViewsF32 = new Float32Array(totalViews * 16);
    const packedImgsU32 = new Uint32Array(totalViews * imgW * imgH);
    const targetPreviewRgba = new Uint8Array(imgW * imgH * 4);

    for (let vi = 0; vi < totalViews; vi++) {
      const vw = views[vi];
      const pos = vw.pos || cameraPosFromSpherical(vw.azimuthDeg || 0, vw.elevationDeg || 0, vw.distance || 2.6);
      const tgt = vw.target || [0, 0, 0];
      const { forward, right, up } = computeCameraBasis(pos, tgt);
      const fovRad = ((vw.fovDeg || 42) * Math.PI) / 180;
      const halfTan = Math.tan(fovRad * 0.5);
      const aspect = imgW / imgH;

      const o = vi * 16;
      packedViewsF32[o + 0] = pos[0];
      packedViewsF32[o + 1] = pos[1];
      packedViewsF32[o + 2] = pos[2];
      packedViewsF32[o + 3] = halfTan;
      packedViewsF32[o + 4] = forward[0];
      packedViewsF32[o + 5] = forward[1];
      packedViewsF32[o + 6] = forward[2];
      packedViewsF32[o + 7] = aspect;
      packedViewsF32[o + 8] = right[0];
      packedViewsF32[o + 9] = right[1];
      packedViewsF32[o + 10] = right[2];
      packedViewsF32[o + 11] = 1.0;
      packedViewsF32[o + 12] = up[0];
      packedViewsF32[o + 13] = up[1];
      packedViewsF32[o + 14] = up[2];
      packedViewsF32[o + 15] = 0.0;

      const rgba = resampleRgbaNearest(vw.rgba, vw.width || imgW, vw.height || imgH, imgW, imgH);
      if (vi === previewViewIdx) targetPreviewRgba.set(rgba);
      const imgBase = vi * imgW * imgH;
      for (let p = 0; p < imgW * imgH; p++) {
        const p4 = p * 4;
        packedImgsU32[imgBase + p] =
          rgba[p4] | (rgba[p4 + 1] << 8) | (rgba[p4 + 2] << 16) | (rgba[p4 + 3] << 24);
      }
    }

    // Track every allocated GPU buffer so abort/error/completion cleans up 100%
    const ownedBuffers = new Set();
    const makeBuf = (desc) => {
      const b = device.createBuffer(desc);
      ownedBuffers.add(b);
      return b;
    };
    const freeBuf = (b) => {
      if (!b) return;
      ownedBuffers.delete(b);
      try { b.destroy(); } catch (_) { /* ignore */ }
    };

    try {
      // Static per-run buffers
      const viewsBuf = makeBuf({
        size: Math.max(64, packedViewsF32.byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-views',
      });
      device.queue.writeBuffer(viewsBuf, 0, packedViewsF32);

      const targetImgsBuf = makeBuf({
        size: Math.max(16, packedImgsU32.byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-target-imgs',
      });
      device.queue.writeBuffer(targetImgsBuf, 0, packedImgsU32);

      const statsBuf = makeBuf({
        size: 32,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-stats',
      });
      const statsReadBuf = makeBuf({
        size: 32,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-stats-read',
      });

      const previewBytes = imgW * imgH * 4;
      const previewBuf = makeBuf({
        size: previewBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        label: 'img2sdf-preview',
      });
      const previewReadBuf = makeBuf({
        size: previewBytes,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-preview-read',
      });

      const renderParamBuf = makeBuf({
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-render-params',
      });
      const adamParamBuf = makeBuf({
        size: 48,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-adam-params',
      });
      const redistParamBuf = makeBuf({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-redist-params',
      });
      const upsampleParamBuf = makeBuf({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-upsample-params',
      });
      // Two uniform buffers for Taubin shrink (+lambda) & inflate (-mu) passes so both encode in one submit
      const smoothPosParamBuf = makeBuf({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-smooth-pos-params',
      });
      const smoothNegParamBuf = makeBuf({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-smooth-neg-params',
      });

      // Stage plan
      const stages = buildStagePlan(targetRes, quality);
      const totalSteps = stages.reduce((acc, s) => acc + s.steps, 0);
      const lossHistory = [];
      let globalStep = 0;
      let lastLoss = 1.0;
      let lastIoU = 0.0;
      let lastPsnr = 0.0;

      // Uniform staging arrays
      const rParamBuf = new ArrayBuffer(64);
      const rParamU32 = new Uint32Array(rParamBuf);
      const rParamF32 = new Float32Array(rParamBuf);

      const aParamBuf = new ArrayBuffer(48);
      const aParamU32 = new Uint32Array(aParamBuf);
      const aParamF32 = new Float32Array(aParamBuf);

      const rdParamBuf = new ArrayBuffer(16);
      const rdParamU32 = new Uint32Array(rdParamBuf);
      const rdParamF32 = new Float32Array(rdParamBuf);

      const upParamU32 = new Uint32Array(4);
      const smParamBuf = new ArrayBuffer(16);
      const smParamU32 = new Uint32Array(smParamBuf);
      const smParamF32 = new Float32Array(smParamBuf);

      // Compute average target foreground RGB to initialize initial sphere albedo warmly
      let avgR = 0, avgG = 0, avgB = 0, avgCnt = 0;
      for (let i = 0; i < packedImgsU32.length; i++) {
        const u = packedImgsU32[i];
        if ((u >>> 24) > 128) {
          avgR += (u & 255) / 255;
          avgG += ((u >>> 8) & 255) / 255;
          avgB += ((u >>> 16) & 255) / 255;
          avgCnt++;
        }
      }
      const initR = avgCnt > 0 ? clamp((avgR / avgCnt) * 1.1, 0.25, 0.85) : 0.62;
      const initG = avgCnt > 0 ? clamp((avgG / avgCnt) * 1.1, 0.25, 0.85) : 0.66;
      const initB = avgCnt > 0 ? clamp((avgB / avgCnt) * 1.1, 0.25, 0.85) : 0.72;

      // Batch size per step (stochastic mini-batch with 360-deg coverage per step!)
      const maxBatch = quality === 'high' ? 8 : 6;
      const batchCount = Math.min(totalViews, maxBatch);
      const viewStride = totalViews > batchCount ? Math.max(1, Math.floor(totalViews / batchCount)) : 1;

      let prevVoxBuf = null;
      let prevRes = 0;
      let finalVoxBuf = null;
      let finalRes = targetRes;

      for (let stageIdx = 0; stageIdx < stages.length; stageIdx++) {
        if (signal?.aborted) throw makeAbortError();

        const st = stages[stageIdx];
        const res = st.res;
        const nVox = res * res * res;
        const voxBytes = nVox * 16;
        const gradBytes = nVox * 6 * 4;
        const h = 2.0 / res;
        const wgVox = Math.ceil(res / 4);
        const wgImgX = Math.ceil(imgW / 8);
        const wgImgY = Math.ceil(imgH / 8);

        // Allocate stage grid buffers
        let voxA = makeBuf({
          size: voxBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
          label: `img2sdf-voxA-${res}`,
        });
        let voxB = makeBuf({
          size: voxBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
          label: `img2sdf-voxB-${res}`,
        });
        const vox0 = makeBuf({
          size: voxBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          label: `img2sdf-vox0-${res}`,
        });
        const gradBuf = makeBuf({
          size: gradBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          label: `img2sdf-grad-${res}`,
        });
        const adamM = makeBuf({
          size: voxBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          label: `img2sdf-adamM-${res}`,
        });
        const adamV = makeBuf({
          size: voxBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          label: `img2sdf-adamV-${res}`,
        });

        // Initialize voxA: sphere (length(p) - 0.65) on stage 0, or trilinear upsample from previous stage
        if (stageIdx === 0 || !prevVoxBuf) {
          const initData = new Float32Array(nVox * 4);
          let ptr = 0;
          for (let z = 0; z < res; z++) {
            const pz = (z + 0.5) * h - 1.0;
            for (let y = 0; y < res; y++) {
              const py = (y + 0.5) * h - 1.0;
              for (let x = 0; x < res; x++) {
                const px = (x + 0.5) * h - 1.0;
                initData[ptr++] = initR;
                initData[ptr++] = initG;
                initData[ptr++] = initB;
                initData[ptr++] = Math.hypot(px, py, pz) - 0.65;
              }
            }
          }
          device.queue.writeBuffer(voxA, 0, initData);
        } else {
          upParamU32[0] = prevRes;
          upParamU32[1] = res;
          upParamU32[2] = 0;
          upParamU32[3] = 0;
          device.queue.writeBuffer(upsampleParamBuf, 0, upParamU32);
          const bgUp = device.createBindGroup({
            layout: pipes.upsample.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: upsampleParamBuf } },
              { binding: 1, resource: { buffer: prevVoxBuf } },
              { binding: 2, resource: { buffer: voxA } },
            ],
          });
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(pipes.upsample);
          pass.setBindGroup(0, bgUp);
          pass.dispatchWorkgroups(wgVox, wgVox, wgVox);
          pass.end();
          device.queue.submit([enc.finish()]);
          freeBuf(prevVoxBuf);
          prevVoxBuf = null;
        }

        // Zero gradBuf, adamM, adamV before starting this stage
        {
          const enc = device.createCommandEncoder();
          enc.clearBuffer(gradBuf, 0, gradBytes);
          enc.clearBuffer(adamM, 0, voxBytes);
          enc.clearBuffer(adamV, 0, voxBytes);
          device.queue.submit([enc.finish()]);
        }

        // Pre-build ping-pong bind groups for this stage
        const bgRenderA = device.createBindGroup({
          layout: pipes.render.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: renderParamBuf } },
            { binding: 1, resource: { buffer: viewsBuf } },
            { binding: 2, resource: { buffer: targetImgsBuf } },
            { binding: 3, resource: { buffer: voxA } },
            { binding: 4, resource: { buffer: gradBuf } },
            { binding: 5, resource: { buffer: statsBuf } },
            { binding: 6, resource: { buffer: previewBuf } },
          ],
        });
        const bgRenderB = device.createBindGroup({
          layout: pipes.render.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: renderParamBuf } },
            { binding: 1, resource: { buffer: viewsBuf } },
            { binding: 2, resource: { buffer: targetImgsBuf } },
            { binding: 3, resource: { buffer: voxB } },
            { binding: 4, resource: { buffer: gradBuf } },
            { binding: 5, resource: { buffer: statsBuf } },
            { binding: 6, resource: { buffer: previewBuf } },
          ],
        });

        const bgAdamAtoB = device.createBindGroup({
          layout: pipes.adam.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: adamParamBuf } },
            { binding: 1, resource: { buffer: voxA } },
            { binding: 2, resource: { buffer: voxB } },
            { binding: 3, resource: { buffer: gradBuf } },
            { binding: 4, resource: { buffer: adamM } },
            { binding: 5, resource: { buffer: adamV } },
          ],
        });
        const bgAdamBtoA = device.createBindGroup({
          layout: pipes.adam.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: adamParamBuf } },
            { binding: 1, resource: { buffer: voxB } },
            { binding: 2, resource: { buffer: voxA } },
            { binding: 3, resource: { buffer: gradBuf } },
            { binding: 4, resource: { buffer: adamM } },
            { binding: 5, resource: { buffer: adamV } },
          ],
        });

        const bgRedistAtoB = device.createBindGroup({
          layout: pipes.redistance.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: redistParamBuf } },
            { binding: 1, resource: { buffer: vox0 } },
            { binding: 2, resource: { buffer: voxA } },
            { binding: 3, resource: { buffer: voxB } },
          ],
        });
        const bgRedistBtoA = device.createBindGroup({
          layout: pipes.redistance.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: redistParamBuf } },
            { binding: 1, resource: { buffer: vox0 } },
            { binding: 2, resource: { buffer: voxB } },
            { binding: 3, resource: { buffer: voxA } },
          ],
        });

        const bgSmoothPosAtoB = device.createBindGroup({
          layout: pipes.smooth.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: smoothPosParamBuf } },
            { binding: 1, resource: { buffer: voxA } },
            { binding: 2, resource: { buffer: voxB } },
          ],
        });
        const bgSmoothPosBtoA = device.createBindGroup({
          layout: pipes.smooth.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: smoothPosParamBuf } },
            { binding: 1, resource: { buffer: voxB } },
            { binding: 2, resource: { buffer: voxA } },
          ],
        });
        const bgSmoothNegAtoB = device.createBindGroup({
          layout: pipes.smooth.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: smoothNegParamBuf } },
            { binding: 1, resource: { buffer: voxA } },
            { binding: 2, resource: { buffer: voxB } },
          ],
        });
        const bgSmoothNegBtoA = device.createBindGroup({
          layout: pipes.smooth.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: smoothNegParamBuf } },
            { binding: 1, resource: { buffer: voxB } },
            { binding: 2, resource: { buffer: voxA } },
          ],
        });

        // Write stage-constant RedistParams & Taubin SmoothParams once before loop
        rdParamU32[0] = res;
        rdParamF32[1] = 0.34 * h; // CFL-safe dt
        rdParamF32[2] = h;
        rdParamU32[3] = 0;
        device.queue.writeBuffer(redistParamBuf, 0, rdParamBuf);

        const narrowBand = Math.max(0.14, h * 4.5);
        // Taubin pass 1 (+lambda = +0.40) + bilateral narrow-band RGB smooth
        smParamU32[0] = res;
        smParamF32[1] = 0.40;
        smParamF32[2] = 0.42;
        smParamF32[3] = narrowBand;
        device.queue.writeBuffer(smoothPosParamBuf, 0, smParamBuf);

        // Taubin pass 2 (-mu = -0.42, volume-preserving inflate)
        smParamU32[0] = res;
        smParamF32[1] = -0.42;
        smParamF32[2] = 0.0;
        smParamF32[3] = narrowBand;
        device.queue.writeBuffer(smoothNegParamBuf, 0, smParamBuf);

        // Helper: run `pairs` volume-preserving Taubin (+lambda/-mu) + narrow-band RGB passes (even count -> preserves parity)
        const runTaubinSmooth = (enc, activeIsA, pairs) => {
          let curA = activeIsA;
          for (let k = 0; k < pairs; k++) {
            const p1 = enc.beginComputePass();
            p1.setPipeline(pipes.smooth);
            p1.setBindGroup(0, curA ? bgSmoothPosAtoB : bgSmoothPosBtoA);
            p1.dispatchWorkgroups(wgVox, wgVox, wgVox);
            p1.end();
            curA = !curA;

            const p2 = enc.beginComputePass();
            p2.setPipeline(pipes.smooth);
            p2.setBindGroup(0, curA ? bgSmoothNegAtoB : bgSmoothNegBtoA);
            p2.dispatchWorkgroups(wgVox, wgVox, wgVox);
            p2.end();
            curA = !curA;
          }
        };

        // Helper: run even number of Godunov Sussman redistancing steps, landing back in active parity
        const runRedistance = (enc, activeIsA, iters) => {
          const evenIters = iters + (iters & 1);
          enc.copyBufferToBuffer(activeIsA ? voxA : voxB, 0, vox0, 0, voxBytes);
          let curA = activeIsA;
          for (let k = 0; k < evenIters; k++) {
            const p = enc.beginComputePass();
            p.setPipeline(pipes.redistance);
            p.setBindGroup(0, curA ? bgRedistAtoB : bgRedistBtoA);
            p.dispatchWorkgroups(wgVox, wgVox, wgVox);
            p.end();
            curA = !curA;
          }
        };

        let activeIsA = true;
        const eps = Math.max(0.02, epsilonScale * h);

        // ---- Stage Optimization Loop ----
        for (let localStep = 1; localStep <= st.steps; localStep++) {
          if (signal?.aborted) throw makeAbortError();
          globalStep++;

          const progress = (localStep - 1) / Math.max(1, st.steps - 1);
          const cosRaw = 0.5 * (1 + Math.cos(Math.PI * progress));
          // Steeper cosine^1.5 tail settles fine 32^3/64^3 surfaces smoothly in the final 30%
          const cosDecay = cosRaw * Math.sqrt(cosRaw);
          const lrPhi = st.lrPhiLo + (st.lrPhiHi - st.lrPhiLo) * cosDecay;
          const lrRgb = st.lrRgbLo + (st.lrRgbHi - st.lrRgbLo) * cosDecay;

          const isLastStep = localStep === st.steps;
          const isFinalStageLastStep = isLastStep && stageIdx === stages.length - 1;
          const wantStats = (localStep === 1 || globalStep % 10 === 0 || isLastStep);
          const wantPreview = Boolean(onProgress) && wantStats;

          // Sub-pixel R2 quasi-random jitter
          const jx = (0.5 + globalStep * 0.7548776662) % 1.0;
          const jy = (0.5 + globalStep * 0.5698402910) % 1.0;
          const viewOffset = wantStats ? previewViewIdx : (globalStep % totalViews);

          // Write RenderParams
          rParamU32[0] = res;
          rParamU32[1] = imgW;
          rParamU32[2] = imgH;
          rParamU32[3] = batchCount;
          rParamU32[4] = globalStep;
          rParamU32[5] = previewViewIdx;
          rParamU32[6] = wantPreview ? 1 : 0;
          rParamU32[7] = viewOffset;
          rParamU32[8] = totalViews;
          rParamF32[9] = eps;
          rParamF32[10] = 1.0;  // wRgb
          rParamF32[11] = 2.2;  // wMask (strong silhouette anchoring)
          rParamF32[12] = st.wSfs;
          rParamF32[13] = jx;
          rParamF32[14] = jy;
          rParamU32[15] = viewStride;
          device.queue.writeBuffer(renderParamBuf, 0, rParamBuf);

          // Write AdamParams
          aParamU32[0] = res;
          aParamU32[1] = localStep;
          aParamF32[2] = lrPhi;
          aParamF32[3] = lrRgb;
          aParamF32[4] = 0.9;
          aParamF32[5] = 0.999;
          aParamF32[6] = eikonalWeight;
          aParamF32[7] = st.lapWeight;
          aParamF32[8] = 0.10; // rgbDiffuse on unobserved voxels
          aParamF32[9] = 1.6;  // phiClamp
          aParamF32[10] = st.rgbLapWeight;
          aParamU32[11] = 0;
          device.queue.writeBuffer(adamParamBuf, 0, aParamBuf);

          const enc = device.createCommandEncoder();
          enc.clearBuffer(statsBuf, 0, 32);

          // Pass 1: Differentiable forward + adjoint render
          {
            const pass = enc.beginComputePass();
            pass.setPipeline(pipes.render);
            pass.setBindGroup(0, activeIsA ? bgRenderA : bgRenderB);
            pass.dispatchWorkgroups(wgImgX, wgImgY, batchCount);
            pass.end();
          }

          // Pass 2: Eikonal + Laplacian + Adam update (separate compute pass guarantees full barrier!)
          {
            const pass = enc.beginComputePass();
            pass.setPipeline(pipes.adam);
            pass.setBindGroup(0, activeIsA ? bgAdamAtoB : bgAdamBtoA);
            pass.dispatchWorkgroups(wgVox, wgVox, wgVox);
            pass.end();
          }
          activeIsA = !activeIsA;

          // Periodic & end-of-stage volume-preserving Taubin smooth + Godunov Sussman redistancing
          const doRedist = (localStep % st.redistEvery === 0) || isLastStep;
          if (doRedist) {
            if (isFinalStageLastStep) {
              // 2 pairs of volume-preserving Taubin (+0.40 / -0.42) + 2-pass bilateral narrow-band RGB smooth
              runTaubinSmooth(enc, activeIsA, 2);
            } else if (res >= 32) {
              // Gentle single Taubin pair at mid/high res keeps micro-bumps from accumulating
              runTaubinSmooth(enc, activeIsA, 1);
            }
            const iters = isLastStep ? st.endRedist : st.redistIters;
            runRedistance(enc, activeIsA, iters);
          }

          // On the final step of the final stage, re-render the polished preview & stats after Taubin + redistancing!
          if (isFinalStageLastStep && wantStats) {
            enc.clearBuffer(statsBuf, 0, 32);
            const pass = enc.beginComputePass();
            pass.setPipeline(pipes.render);
            pass.setBindGroup(0, activeIsA ? bgRenderA : bgRenderB);
            pass.dispatchWorkgroups(wgImgX, wgImgY, batchCount);
            pass.end();
          }

          if (wantStats) {
            enc.copyBufferToBuffer(statsBuf, 0, statsReadBuf, 0, 32);
          }
          if (wantPreview) {
            enc.copyBufferToBuffer(previewBuf, 0, previewReadBuf, 0, previewBytes);
          }

          device.queue.submit([enc.finish()]);

          if (wantStats) {
            if (wantPreview) {
              await Promise.all([
                statsReadBuf.mapAsync(GPUMapMode.READ, 0, 32),
                previewReadBuf.mapAsync(GPUMapMode.READ, 0, previewBytes),
              ]);
            } else {
              await statsReadBuf.mapAsync(GPUMapMode.READ, 0, 32);
            }

            const stArr = new Uint32Array(statsReadBuf.getMappedRange(0, 32));
            const rayCount = Math.max(1, stArr[4]);
            const rgbLoss = (stArr[0] / 256.0) / rayCount;
            const maskLoss = (stArr[1] / 256.0) / rayCount;
            const maskInter = stArr[2];
            const maskUnion = stArr[3];
            const fgErrSum = stArr[6] / 256.0;
            const fgCnt = Math.max(1, stArr[7]);
            statsReadBuf.unmap();

            let predRgba = null;
            if (wantPreview) {
              predRgba = new Uint8Array(previewBytes);
              predRgba.set(new Uint8Array(previewReadBuf.getMappedRange(0, previewBytes)));
              previewReadBuf.unmap();
            }

            const loss = rgbLoss + 2.2 * maskLoss;
            const maskIoU = maskUnion > 0 ? maskInter / maskUnion : 0;
            const fgMse = fgErrSum / fgCnt;
            const psnr = 10 * Math.log10(1 / Math.max(fgMse, 1e-6));
            const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStart;

            lastLoss = loss;
            lastIoU = maskIoU;
            lastPsnr = psnr;
            lossHistory.push({ step: globalStep, res, loss, maskIoU, psnr });

            if (signal?.aborted) throw makeAbortError();

            if (onProgress) {
              onProgress({
                stage: stageIdx,
                stageCount: stages.length,
                res,
                step: globalStep,
                totalSteps,
                loss,
                maskIoU,
                psnr,
                elapsedMs,
                previewViewIdx,
                predRgba,
                targetRgba: targetPreviewRgba,
                previewSize: imgW,
              });
            }

            // Yield to browser UI thread so controls & Stop button stay responsive
            await yieldFrame();
          }
        }

        // Keep active volume buffer for next stage upsample or final readback; free everything else
        const activeBuf = activeIsA ? voxA : voxB;
        const inactiveBuf = activeIsA ? voxB : voxA;
        freeBuf(inactiveBuf);
        freeBuf(vox0);
        freeBuf(gradBuf);
        freeBuf(adamM);
        freeBuf(adamV);

        if (stageIdx < stages.length - 1) {
          prevVoxBuf = activeBuf;
          prevRes = res;
        } else {
          finalVoxBuf = activeBuf;
          finalRes = res;
        }
      }

      if (signal?.aborted) throw makeAbortError();

      // ---- Read back Final Volume & Export .sdf3d ----
      const finalVoxCount = finalRes * finalRes * finalRes;
      const finalBytes = finalVoxCount * 16;
      const finalReadBuf = makeBuf({
        size: finalBytes,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        label: 'img2sdf-final-read',
      });

      {
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(finalVoxBuf, 0, finalReadBuf, 0, finalBytes);
        device.queue.submit([enc.finish()]);
      }

      await finalReadBuf.mapAsync(GPUMapMode.READ, 0, finalBytes);
      const rawVox = new Float32Array(finalReadBuf.getMappedRange(0, finalBytes));
      const distF32 = new Float32Array(finalVoxCount);
      const rgbF32 = new Float32Array(finalVoxCount * 3);

      const hFinal = 2.0 / finalRes;
      let minX = 1, maxX = -1, minY = 1, maxY = -1, minZ = 1, maxZ = -1;
      let hasInside = false;
      let maxAbsDist = 0.5;

      for (let z = 0; z < finalRes; z++) {
        const pz = (z + 0.5) * hFinal - 1.0;
        for (let y = 0; y < finalRes; y++) {
          const py = (y + 0.5) * hFinal - 1.0;
          for (let x = 0; x < finalRes; x++) {
            const i = (z * finalRes + y) * finalRes + x;
            const o = i * 4;
            const r = rawVox[o + 0];
            const g = rawVox[o + 1];
            const b = rawVox[o + 2];
            const d = rawVox[o + 3];
            distF32[i] = d;
            rgbF32[i * 3 + 0] = r;
            rgbF32[i * 3 + 1] = g;
            rgbF32[i * 3 + 2] = b;
            const ad = Math.abs(d);
            if (ad > maxAbsDist) maxAbsDist = ad;
            if (d <= 0.0) {
              const px = (x + 0.5) * hFinal - 1.0;
              hasInside = true;
              if (px < minX) minX = px;
              if (px > maxX) maxX = px;
              if (py < minY) minY = py;
              if (py > maxY) maxY = py;
              if (pz < minZ) minZ = pz;
              if (pz > maxZ) maxZ = pz;
            }
          }
        }
      }
      finalReadBuf.unmap();

      // Dilate surface RGB cleanly into the narrow band so trilinear GPU sampling has zero dark fringe
      const rgbU8 = dilateNarrowBandRgb(distF32, rgbF32, finalRes);

      // Compute tight halfExtents & distance quantization scale
      const pad = hFinal * 1.5;
      const halfExtents = hasInside
        ? [
            clamp(Math.max(Math.abs(minX), Math.abs(maxX)) + pad, 0.2, 1.0),
            clamp(Math.max(Math.abs(minY), Math.abs(maxY)) + pad, 0.2, 1.0),
            clamp(Math.max(Math.abs(minZ), Math.abs(maxZ)) + pad, 0.2, 1.0),
          ]
        : [0.42, 0.42, 0.42];
      const maxDist = clamp(maxAbsDist * 1.02, 0.5, 2.0);

      const arrayBuffer = encodeSDF3D({
        res: finalRes,
        halfExtents,
        maxDist,
        distF32,
        rgbU8,
      });

      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStart;

      return {
        res: finalRes,
        halfExtents,
        maxDist,
        distF32,
        rgbU8,
        lossHistory,
        finalLoss: lastLoss,
        finalIoU: lastIoU,
        finalPsnr: lastPsnr,
        elapsedMs,
        arrayBuffer,
      };
    } finally {
      for (const b of ownedBuffers) {
        try { b.destroy(); } catch (_) { /* ignore */ }
      }
      ownedBuffers.clear();
    }
  }

  function destroy() {
    destroyed = true;
    pipelinesPromise = null;
  }

  return { reconstruct, destroy };
}
