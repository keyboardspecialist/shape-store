// Uniform XZ grid acceleration structure for the raymarcher.
// Each XZ column is split into BAND-high slabs; every slab stores the indices of
// the primitives whose world AABB overlaps it (in emission order, so CSG
// subtracts apply correctly). Rays only test prims near their own height, and
// empty slabs (the air under a skybridge, above a podium) are skipped outright.
// Lights stay per column.
//
// primIdx layout: [per column: nBands x (start, count)] [prim refs...]
// cells[ci] = (band header offset, nBands, light start, light count)
import { PRIM, EMISSIVE } from './grammar.js';

export const PRIM_FLOATS = 12; // geometry: a, b, c
export const MAT_FLOATS = 8; // material: d, e
export const MACRO = 8; // must match shader
export const BAND = 8; // vertical band height in meters; must match shader
const GLOW_PAD = 1.5; // glowing prims also go into nearby bands so their halo isn't cut at band edges
export const LIGHT_FLOATS = 8;
export const MAX_LIGHTS_PER_CELL = 12;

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

  const cellLights = new Array(nCells);
  const mnx = Math.ceil(nx / MACRO), mnz = Math.ceil(nz / MACRO);
  const cellMaxY = new Float32Array(nCells + mnx * mnz); // fine cells, then macro cells
  for (let i = 0; i < nCells; i++) cellLights[i] = [];

  const range = (lo, hi, n, mn) => [
    Math.max(0, Math.floor((lo - mn) / cs)),
    Math.min(n - 1, Math.floor((hi - mn) / cs)),
  ];

  // pass 1: column spans, band ranges, column heights
  const span = new Int32Array(N * 6);
  const nBands = new Uint32Array(nCells);
  const bandOf = (y) => Math.max(0, Math.floor(y / BAND));
  for (let i = 0; i < N; i++) {
    const o = i * 6;
    const x0 = Math.max(0, Math.floor((bb[o] - minX) / cs)), x1 = Math.min(nx - 1, Math.floor((bb[o + 3] - minX) / cs));
    const z0 = Math.max(0, Math.floor((bb[o + 2] - minZ) / cs)), z1 = Math.min(nz - 1, Math.floor((bb[o + 5] - minZ) / cs));
    const pad = EMISSIVE.indexOf(prims[i].mat) >= 0 && prims[i].emit > 0.5 ? GLOW_PAD : 0;
    const b0 = bandOf(bb[o + 1] - pad), b1 = bandOf(bb[o + 4] + pad);
    span.set([x0, x1, z0, z1, b0, b1], i * 6);
    const isUnion = prims[i].op !== 1;
    const top = bb[o + 4];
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
  // pass 2: count refs per band
  const counts = new Uint32Array(Math.max(1, nb));
  let refs = 0;
  for (let i = 0; i < N; i++) {
    const o = i * 6;
    const x0 = span[o], x1 = span[o + 1], z0 = span[o + 2], z1 = span[o + 3], b0 = span[o + 4], b1 = span[o + 5];
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const base = bandBase[z * nx + x];
        for (let b = b0; b <= b1; b++) counts[base + b]++;
      }
    }
    refs += (x1 - x0 + 1) * (z1 - z0 + 1) * (b1 - b0 + 1);
  }
  const head = nb * 2;
  const primIdx = new Uint32Array(Math.max(4, head + refs));
  const fill = new Uint32Array(Math.max(1, nb));
  let acc = head, maxPerCell = 0;
  for (let k = 0; k < nb; k++) {
    primIdx[k * 2] = acc; primIdx[k * 2 + 1] = counts[k];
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

  lights.forEach((l, i) => {
    const [x0, x1] = range(l.p[0] - l.r, l.p[0] + l.r, nx, minX);
    const [z0, z1] = range(l.p[2] - l.r, l.p[2] + l.r, nz, minZ);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const cx = minX + (x + 0.5) * cs, cz = minZ + (z + 0.5) * cs;
        const d = Math.hypot(cx - l.p[0], cz - l.p[2]);
        if (d > l.r + cs * 0.71) continue;
        cellLights[z * nx + x].push([i, l.i * Math.max(0.05, 1 - d / (l.r + cs))]);
      }
    }
  });

  // flatten lights
  const cells = new Uint32Array(nCells * 4);
  let lightRefs = 0;
  for (let i = 0; i < nCells; i++) {
    const L = cellLights[i];
    if (L.length > MAX_LIGHTS_PER_CELL) { L.sort((a, b) => b[1] - a[1]); L.length = MAX_LIGHTS_PER_CELL; }
    lightRefs += L.length;
  }
  const lightIdx = new Uint32Array(Math.max(4, lightRefs));
  let lo = 0;
  for (let i = 0; i < nCells; i++) {
    const L = cellLights[i];
    cells[i * 4] = bandBase[i] * 2; cells[i * 4 + 1] = nBands[i];
    cells[i * 4 + 2] = lo; cells[i * 4 + 3] = L.length;
    for (const k of L) lightIdx[lo++] = k[0];
  }

  // macro-cell max heights
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const m = nCells + Math.floor(z / MACRO) * mnx + Math.floor(x / MACRO);
      if (cellMaxY[z * nx + x] > cellMaxY[m]) cellMaxY[m] = cellMaxY[z * nx + x];
    }
  }

  // pack prims: geometry and material in separate buffers
  const primF = new Float32Array(Math.max(1, prims.length) * PRIM_FLOATS);
  const matF = new Float32Array(Math.max(1, prims.length) * MAT_FLOATS);
  for (let i = 0; i < N; i++) {
    const p = prims[i];
    const o = i * PRIM_FLOATS;
    const glowing = EMISSIVE.indexOf(p.mat) >= 0 && p.emit > 0.5 && p.op === 0;
    const op = p.op + (glowing ? 8 : 0);
    if (p.type === PRIM.seg) {
      primF[o] = p.a[0]; primF[o + 1] = p.a[1]; primF[o + 2] = p.a[2]; primF[o + 3] = p.type;
      primF[o + 4] = p.b[0]; primF[o + 5] = p.b[1]; primF[o + 6] = p.b[2]; primF[o + 7] = p.r;
      primF[o + 8] = 1; primF[o + 9] = 0;
    } else {
      primF[o] = p.c[0]; primF[o + 1] = p.c[1]; primF[o + 2] = p.c[2]; primF[o + 3] = p.type;
      primF[o + 4] = p.h[0]; primF[o + 5] = p.h[1]; primF[o + 6] = p.h[2]; primF[o + 7] = p.round || 0;
      primF[o + 8] = Math.cos(p.yaw); primF[o + 9] = Math.sin(p.yaw);
    }
    primF[o + 10] = p.mat; primF[o + 11] = op;
    const m = i * MAT_FLOATS;
    matF[m] = p.color[0]; matF[m + 1] = p.color[1]; matF[m + 2] = p.color[2]; matF[m + 3] = p.emit;
    matF[m + 4] = p.p0; matF[m + 5] = p.p1; matF[m + 6] = p.k; matF[m + 7] = p.lot;
  }

  const lightF = new Float32Array(Math.max(1, lights.length) * LIGHT_FLOATS);
  lights.forEach((l, i) => {
    lightF.set([l.p[0], l.p[1], l.p[2], l.r, l.color[0], l.color[1], l.color[2], l.i], i * LIGHT_FLOATS);
  });

  return {
    primF, matF, lightF, cells, primIdx, lightIdx, cellMaxY,
    grid: { minX, minZ, cs, nx, nz, maxY },
    stats: { prims: N, lights: lights.length, refs, maxPerCell, cells: nCells, bands: nb },
  };
}
