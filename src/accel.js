// Uniform XZ grid acceleration structure for the raymarcher.
// Each XZ column is split into BAND-high slabs; every slab stores the indices of
// the primitives whose world AABB overlaps it (in emission order, so CSG
// subtracts apply correctly). Rays only test prims near their own height, and
// empty slabs (the air under a skybridge, above a podium) are skipped outright.
// Static lights are similarly banded vertically (LBAND) so tall towers don't
// waste per-cell light slots on lights far above or below the shading point.
//
// primIdx layout:  [per column: nBands  x (start, count | bandFlags)] [prim refs...]
// lightIdx layout: [per column: nLBands x (start, count)] [light refs...]
// cells[ci] = (prim band header offset, nBands, light band header offset, nLBands)
import { PRIM, EMISSIVE } from './grammar.js';

export const PRIM_FLOATS = 8; // compact 32B geometry: a(center/A, packed flags+f16 round/r), b(half/B, packed yawU16+f16 boundR)
export const MAT_FLOATS = 8; // material: d, e
export const MACRO = 8; // must match shader
export const BAND = 2; // vertical band height for prims in meters; must match shader
export const LBAND = 24; // vertical band height for static lights in meters; must match shader
const BAND_CSG = 0x10000; // any prim in band has op === 1 || op === 2
const BAND_GLOW = 0x20000; // any prim in band is glowing
const BAND_HOLO = 0x40000; // any prim in band has mat === 7
const GLOW_PAD = 1.25; // glowing prims pad vertical bands so their halo isn't cut at band edges
export const LIGHT_FLOATS = 8;
export const MAX_LIGHTS_PER_CELL = 8;

const TWO_PI = Math.PI * 2;
const _packBuf = new ArrayBuffer(4);
const _packF32 = new Float32Array(_packBuf);
const _packU32 = new Uint32Array(_packBuf);

export function u32ToF32(u) {
  _packU32[0] = u >>> 0;
  return _packF32[0];
}

// Exact IEEE-754 binary16 encoder (round-to-nearest-even; clamps finite overflow to max finite f16 65504)
export function f32ToF16Bits(val) {
  _packF32[0] = val;
  const x = _packU32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xFF;
  const mant = x & 0x7FFFFF;
  if (exp === 0xFF) {
    return sign | 0x7C00 | (mant ? (0x0200 | (mant >>> 13)) : 0);
  }
  const newExp = exp - 127 + 15;
  if (newExp >= 31) return sign | 0x7BFF;
  if (newExp <= 0) {
    if (newExp < -10) return sign;
    const m = mant | 0x800000;
    const shift = 14 - newExp;
    const half = 1 << (shift - 1);
    const frac = m & ((1 << shift) - 1);
    let res = m >>> shift;
    if (frac > half || (frac === half && (res & 1))) res++;
    return sign | res;
  }
  const rem = mant & 0x1FFF;
  let hMant = mant >>> 13;
  let hExp = newExp;
  if (rem > 0x1000 || (rem === 0x1000 && (hMant & 1))) {
    hMant++;
    if (hMant === 0x400) {
      hMant = 0;
      hExp++;
      if (hExp >= 31) return sign | 0x7BFF;
    }
  }
  return sign | (hExp << 10) | hMant;
}

function primAABB(p) {
  if (p.type === PRIM.seg) {
    const r = p.r + p.k;
    return [
      Math.min(p.a[0], p.b[0]) - r, Math.min(p.a[1], p.b[1]) - r, Math.min(p.a[2], p.b[2]) - r,
      Math.max(p.a[0], p.b[0]) + r, Math.max(p.a[1], p.b[1]) + r, Math.max(p.a[2], p.b[2]) + r,
    ];
  }
  const c = Math.abs(Math.cos(p.yaw)), s = Math.abs(Math.sin(p.yaw));
  const ex = c * p.h[0] + s * p.h[2] + p.k;
  const ez = s * p.h[0] + c * p.h[2] + p.k;
  const ey = p.h[1] + p.k;
  return [p.c[0] - ex, p.c[1] - ey, p.c[2] - ez, p.c[0] + ex, p.c[1] + ey, p.c[2] + ez];
}

function primBoundRadius(p) {
  if (p.type === PRIM.seg) {
    return 0.5 * Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]) + p.r;
  }
  const h = p.h;
  switch (p.type) {
    case PRIM.cylY: return Math.hypot(Math.min(h[0], h[2]), h[1]);
    case PRIM.cylX: return Math.hypot(Math.min(h[1], h[2]), h[0]);
    case PRIM.cylZ: return Math.hypot(Math.min(h[0], h[1]), h[2]);
    case PRIM.sphere: return Math.min(h[0], h[1], h[2]);
    default: return Math.hypot(h[0], h[1], h[2]);
  }
}

export function buildGrid(prims, lights, cellSize) {
  let cs = cellSize || 6;
  const N = prims.length;
  // AABBs into one flat typed array
  const bb = new Float32Array(N * 6);
  let minX = 1e9, minZ = 1e9, maxX = -1e9, maxZ = -1e9, maxY = 1;
  for (let i = 0; i < N; i++) {
    const b = primAABB(prims[i]);
    bb.set(b, i * 6);
    if (b[0] < minX) minX = b[0];
    if (b[2] < minZ) minZ = b[2];
    if (b[3] > maxX) maxX = b[3];
    if (b[5] > maxZ) maxZ = b[5];
    if (b[4] > maxY) maxY = b[4];
  }
  if (!N) { minX = minZ = -10; maxX = maxZ = 10; }
  minX -= 1; minZ -= 1; maxX += 1; maxZ += 1;
  let nx = Math.ceil((maxX - minX) / cs), nz = Math.ceil((maxZ - minZ) / cs);
  while (nx * nz > 256 * 256) { cs *= 1.25; nx = Math.ceil((maxX - minX) / cs); nz = Math.ceil((maxZ - minZ) / cs); }
  const nCells = nx * nz;

  const mnx = Math.ceil(nx / MACRO), mnz = Math.ceil(nz / MACRO);
  const cellMaxY = new Float32Array(nCells + mnx * mnz); // fine cells, then macro cells

  // pass 1: column spans, band ranges, column heights
  const span = new Int32Array(N * 6);
  const nBands = new Uint32Array(nCells);
  const bandOf = (y) => Math.max(0, Math.floor(y / BAND));
  for (let i = 0; i < N; i++) {
    const o = i * 6;
    const pad = EMISSIVE.indexOf(prims[i].mat) >= 0 && prims[i].emit > 0.5 && prims[i].op === 0 ? GLOW_PAD : 0;
    const x0 = Math.max(0, Math.floor((bb[o] - minX) / cs));
    const x1 = Math.min(nx - 1, Math.floor((bb[o + 3] - minX) / cs));
    const z0 = Math.max(0, Math.floor((bb[o + 2] - minZ) / cs));
    const z1 = Math.min(nz - 1, Math.floor((bb[o + 5] - minZ) / cs));
    const b0 = bandOf(bb[o + 1] - pad), b1 = bandOf(bb[o + 4] + pad);
    span.set([x0, x1, z0, z1, b0, b1], i * 6);
    const isUnion = prims[i].op !== 1;
    const top = bb[o + 4] + pad;
    if (isUnion && top > maxY) maxY = top;
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const ci = z * nx + x;
        if (b1 + 1 > nBands[ci]) nBands[ci] = b1 + 1;
        if (isUnion && top > cellMaxY[ci]) cellMaxY[ci] = top;
      }
    }
  }
  // band headers come first in primIdx
  const bandBase = new Uint32Array(nCells);
  let nb = 0;
  for (let i = 0; i < nCells; i++) { bandBase[i] = nb; nb += nBands[i]; }
  // pass 2: count refs and accumulate per-band metadata flags
  const counts = new Uint32Array(Math.max(1, nb));
  const bandFlags = new Uint32Array(Math.max(1, nb));
  let refs = 0;
  for (let i = 0; i < N; i++) {
    const p = prims[i];
    const o = i * 6;
    const x0 = span[o], x1 = span[o + 1], z0 = span[o + 2], z1 = span[o + 3], b0 = span[o + 4], b1 = span[o + 5];
    let pFlag = 0;
    if (p.op === 1 || p.op === 2) pFlag |= BAND_CSG;
    if (EMISSIVE.indexOf(p.mat) >= 0 && p.emit > 0.5 && p.op === 0) pFlag |= BAND_GLOW;
    if (p.mat === 7) pFlag |= BAND_HOLO;
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const base = bandBase[z * nx + x];
        for (let b = b0; b <= b1; b++) {
          const k = base + b;
          counts[k]++;
          if (pFlag) bandFlags[k] |= pFlag;
        }
      }
    }
    refs += (x1 - x0 + 1) * (z1 - z0 + 1) * (b1 - b0 + 1);
  }
  const head = nb * 2;
  const primIdx = new Uint32Array(Math.max(4, head + refs));
  const fill = new Uint32Array(Math.max(1, nb));
  let acc = head, maxPerCell = 0;
  for (let k = 0; k < nb; k++) {
    primIdx[k * 2] = acc; primIdx[k * 2 + 1] = (counts[k] & 0xFFFF) | bandFlags[k];
    fill[k] = acc; acc += counts[k];
    if (counts[k] > maxPerCell) maxPerCell = counts[k];
  }
  // pass 3: fill (emission order preserved within each band)
  for (let i = 0; i < N; i++) {
    const o = i * 6;
    const x0 = span[o], x1 = span[o + 1], z0 = span[o + 2], z1 = span[o + 3], b0 = span[o + 4], b1 = span[o + 5];
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const base = bandBase[z * nx + x];
        for (let b = b0; b <= b1; b++) primIdx[fill[base + b]++] = i;
      }
    }
  }

  // ---- vertically banded static lights
  const maxLBand = Math.max(0, Math.floor((maxY + 4) / LBAND));
  const nLBands = new Uint32Array(nCells);
  const lSpan = new Int32Array(lights.length * 6);
  const range = (lo, hi, n, mn) => [
    Math.max(0, Math.floor((lo - mn) / cs)),
    Math.min(n - 1, Math.floor((hi - mn) / cs)),
  ];
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i];
    const [x0, x1] = range(l.p[0] - l.r, l.p[0] + l.r, nx, minX);
    const [z0, z1] = range(l.p[2] - l.r, l.p[2] + l.r, nz, minZ);
    const b0 = Math.max(0, Math.floor((l.p[1] - l.r) / LBAND));
    const b1 = Math.min(maxLBand, Math.max(0, Math.floor((l.p[1] + l.r) / LBAND)));
    lSpan.set([x0, x1, z0, z1, b0, b1], i * 6);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const ci = z * nx + x;
        if (b1 + 1 > nLBands[ci]) nLBands[ci] = b1 + 1;
      }
    }
  }
  const lbandBase = new Uint32Array(nCells);
  let nlb = 0;
  for (let i = 0; i < nCells; i++) { lbandBase[i] = nlb; nlb += nLBands[i]; }
  const lBuckets = new Array(nlb);
  for (let k = 0; k < nlb; k++) lBuckets[k] = [];

  for (let i = 0; i < lights.length; i++) {
    const l = lights[i];
    const o = i * 6;
    const x0 = lSpan[o], x1 = lSpan[o + 1], z0 = lSpan[o + 2], z1 = lSpan[o + 3], b0 = lSpan[o + 4], b1 = lSpan[o + 5];
    const r = l.r, rInv = 1 / Math.max(r, 1);
    for (let z = z0; z <= z1; z++) {
      const cz = minZ + (z + 0.5) * cs;
      const dz = Math.max(0, Math.abs(cz - l.p[2]) - cs * 0.5);
      for (let x = x0; x <= x1; x++) {
        const cx = minX + (x + 0.5) * cs;
        const dx = Math.max(0, Math.abs(cx - l.p[0]) - cs * 0.5);
        const d2xz = dx * dx + dz * dz;
        if (d2xz > r * r) continue;
        const base = lbandBase[z * nx + x];
        for (let b = b0; b <= b1; b++) {
          const by0 = b * LBAND, by1 = by0 + LBAND;
          const dy = l.p[1] < by0 ? by0 - l.p[1] : l.p[1] > by1 ? l.p[1] - by1 : 0;
          const d2 = d2xz + dy * dy;
          if (d2 > r * r) continue;
          const d = Math.sqrt(d2);
          lBuckets[base + b].push([i, l.i * Math.max(0.05, 1 - d * rInv)]);
        }
      }
    }
  }

  let lightRefs = 0;
  for (let k = 0; k < nlb; k++) {
    const L = lBuckets[k];
    if (L.length > MAX_LIGHTS_PER_CELL) { L.sort((a, b) => b[1] - a[1]); L.length = MAX_LIGHTS_PER_CELL; }
    lightRefs += L.length;
  }
  const lHead = nlb * 2;
  const lightIdx = new Uint32Array(Math.max(4, lHead + lightRefs));
  let lo = lHead;
  for (let k = 0; k < nlb; k++) {
    const L = lBuckets[k];
    lightIdx[k * 2] = lo; lightIdx[k * 2 + 1] = L.length;
    for (let j = 0; j < L.length; j++) lightIdx[lo++] = L[j][0];
  }

  const cells = new Uint32Array(nCells * 4);
  for (let i = 0; i < nCells; i++) {
    cells[i * 4] = bandBase[i] * 2;
    cells[i * 4 + 1] = nBands[i];
    cells[i * 4 + 2] = lbandBase[i] * 2;
    cells[i * 4 + 3] = nLBands[i];
  }

  // macro-cell max heights
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const m = nCells + Math.floor(z / MACRO) * mnx + Math.floor(x / MACRO);
      if (cellMaxY[z * nx + x] > cellMaxY[m]) cellMaxY[m] = cellMaxY[z * nx + x];
    }
  }

  // pack prims: 32-byte compact geometry (2 prims per 64B cache line) and material in separate buffers
  // primF.a = (center/A.xyz, u32(type:3 | op:2 | glowing:1 | mat:4 | f16(roundOrSegR):16))
  // primF.b = (half/B.xyz,   u32(yawU16:16 | f16(boundR * 1.005):16))
  const primF = new Float32Array(Math.max(1, prims.length) * PRIM_FLOATS);
  const primU = new Uint32Array(primF.buffer);
  const matF = new Float32Array(Math.max(1, prims.length) * MAT_FLOATS);
  for (let i = 0; i < N; i++) {
    const p = prims[i];
    const o = i * PRIM_FLOATS;
    const glowing = EMISSIVE.indexOf(p.mat) >= 0 && p.emit > 0.5 && p.op === 0;
    let roundOrSegR;
    let yawU16;
    if (p.type === PRIM.seg) {
      primF[o] = p.a[0]; primF[o + 1] = p.a[1]; primF[o + 2] = p.a[2];
      primF[o + 4] = p.b[0]; primF[o + 5] = p.b[1]; primF[o + 6] = p.b[2];
      roundOrSegR = p.r;
      yawU16 = 0;
    } else {
      primF[o] = p.c[0]; primF[o + 1] = p.c[1]; primF[o + 2] = p.c[2];
      primF[o + 4] = p.h[0]; primF[o + 5] = p.h[1]; primF[o + 6] = p.h[2];
      roundOrSegR = p.round || 0;
      const yaw = p.yaw || 0;
      yawU16 = yaw === 0 ? 0 : (Math.round((((yaw / TWO_PI) % 1) + 1) % 1 * 65536) & 0xFFFF);
    }
    const boundR = primBoundRadius(p);
    primU[o + 3] = ((p.type & 7) | ((p.op & 3) << 3) | (glowing ? 32 : 0) | ((p.mat & 15) << 6) | (f32ToF16Bits(roundOrSegR) << 16)) >>> 0;
    primU[o + 7] = ((yawU16 & 0xFFFF) | (f32ToF16Bits(boundR * 1.005) << 16)) >>> 0;
    const m = i * MAT_FLOATS;
    matF[m] = p.color[0]; matF[m + 1] = p.color[1]; matF[m + 2] = p.color[2]; matF[m + 3] = p.emit;
    matF[m + 4] = p.p0; matF[m + 5] = p.p1; matF[m + 6] = p.k; matF[m + 7] = p.lot;
  }

  const lightF = new Float32Array(Math.max(1, lights.length) * LIGHT_FLOATS);
  lights.forEach((l, i) => {
    lightF.set([l.p[0], l.p[1], l.p[2], l.r, l.color[0], l.color[1], l.color[2], l.i], i * LIGHT_FLOATS);
  });

  return {
    primF, matF, lightF, cells, primIdx, lightIdx, cellMaxY, prims,
    grid: { minX, minZ, cs, nx, nz, maxY },
    stats: { prims: N, lights: lights.length, refs, maxPerCell, cells: nCells, bands: nb, lbands: nlb },
  };
}
