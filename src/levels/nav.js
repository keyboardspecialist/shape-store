// Walkability grid (1 m cells) shared by dungeon levels and the hub city:
// A* with line-of-sight smoothing for click-to-move, and collision-aware
// stepping for direct (WASD) movement.

import { VOID } from './layout.js';
import { LV } from './rules.js';

// Precomputed 8-point unit circle rim offsets (zero-alloc fits() checks)
const RIM_X = new Float64Array(8);
const RIM_Z = new Float64Array(8);
for (let k = 0; k < 8; k++) {
  const a = (k / 8) * Math.PI * 2;
  RIM_X[k] = Math.cos(a);
  RIM_Z[k] = Math.sin(a);
}

export class NavGrid {
  constructor(ox, oz, w, h, cell, floorY) {
    Object.assign(this, { ox, oz, w, h, cell, floorY });
    this.walk = new Uint8Array(w * h);
  }
  idx(x, z) { return z * this.w + x; }
  toCell(px, pz) { return [Math.floor((px - this.ox) / this.cell), Math.floor((pz - this.oz) / this.cell)]; }
  center(cx, cz) { return [this.ox + (cx + 0.5) * this.cell, this.oz + (cz + 0.5) * this.cell]; }
  ok(cx, cz) { return cx >= 0 && cz >= 0 && cx < this.w && cz < this.h && this.walk[cz * this.w + cx] === 1; }
  walkableAt(px, pz) {
    const cx = Math.floor((px - this.ox) / this.cell);
    const cz = Math.floor((pz - this.oz) / this.cell);
    return cx >= 0 && cz >= 0 && cx < this.w && cz < this.h && this.walk[cz * this.w + cx] === 1;
  }
  // a circle of radius r fits here (sampled at its rim, zero allocations)
  fits(px, pz, r) {
    const ox = this.ox, oz = this.oz, cell = this.cell, w = this.w, h = this.h, walk = this.walk;
    let cx = Math.floor((px - ox) / cell), cz = Math.floor((pz - oz) / cell);
    if (cx < 0 || cz < 0 || cx >= w || cz >= h || walk[cz * w + cx] !== 1) return false;
    for (let k = 0; k < 8; k++) {
      cx = Math.floor((px + RIM_X[k] * r - ox) / cell);
      cz = Math.floor((pz + RIM_Z[k] * r - oz) / cell);
      if (cx < 0 || cz < 0 || cx >= w || cz >= h || walk[cz * w + cx] !== 1) return false;
    }
    return true;
  }
  // nearest walkable cell center to a point (for clicks on props / walls)
  nearest(px, pz, maxR) {
    const [cx, cz] = this.toCell(px, pz);
    if (this.ok(cx, cz)) return [cx, cz];
    for (let r = 1; r <= (maxR || 6); r++) {
      let best = null, bd = 1e9;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || !this.ok(cx + dx, cz + dz)) continue;
          const d = dx * dx + dz * dz;
          if (d < bd) { bd = d; best = [cx + dx, cz + dz]; }
        }
      }
      if (best) return best;
    }
    return null;
  }
  // straight walk between two points stays on walkable cells (sampled)
  los(ax, az, bx, bz, r) {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.ceil(d / (this.cell * 0.35));
    for (let i = 0; i <= n; i++) {
      const t = n ? i / n : 0;
      if (!this.fits(ax + (bx - ax) * t, az + (bz - az) * t, r)) return false;
    }
    return true;
  }
  // world-space path from a to b (8-connected A*, no corner cutting, then smoothed)
  path(ax, az, bx, bz, r) {
    const s = this.nearest(ax, az, 3), g = this.nearest(bx, bz, 8);
    if (!s || !g) return null;
    const W = this.w, N = W * this.h;
    const gs = new Float32Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
    const open = [];
    const push = (k, f) => {
      open.push([f, k]);
      let i = open.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (open[p][0] <= f) break; [open[p], open[i]] = [open[i], open[p]]; i = p; }
    };
    const pop = () => {
      const top = open[0], last = open.pop();
      if (open.length) {
        open[0] = last;
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= open.length) break;
          if (c + 1 < open.length && open[c + 1][0] < open[c][0]) c++;
          if (open[c][0] >= open[i][0]) break;
          [open[c], open[i]] = [open[i], open[c]]; i = c;
        }
      }
      return top[1];
    };
    const hEst = (x, z) => { const dx = Math.abs(x - g[0]), dz = Math.abs(z - g[1]); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
    const si = this.idx(s[0], s[1]), gi = this.idx(g[0], g[1]);
    gs[si] = 0; push(si, hEst(s[0], s[1]));
    const closed = new Uint8Array(N);
    let found = false, iter = 0;
    while (open.length && iter++ < 200000) {
      const k = pop();
      if (closed[k]) continue;
      closed[k] = 1;
      if (k === gi) { found = true; break; }
      const x = k % W, z = (k / W) | 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dz) continue;
          const nx = x + dx, nz = z + dz;
          if (!this.ok(nx, nz)) continue;
          if (dx && dz && (!this.ok(x + dx, z) || !this.ok(x, z + dz))) continue;
          const nk = this.idx(nx, nz);
          const ng = gs[k] + (dx && dz ? 1.414 : 1);
          if (ng < gs[nk]) { gs[nk] = ng; prev[nk] = k; push(nk, ng + hEst(nx, nz)); }
        }
      }
    }
    if (!found) return null;
    const cells = [];
    for (let k = gi; k >= 0; k = prev[k]) cells.push(this.center(k % W, (k / W) | 0));
    cells.reverse();
    // exact click point at the end if it is walkable
    if (this.fits(bx, bz, r)) cells[cells.length - 1] = [bx, bz];
    // string pulling: skip waypoints we can see past
    const out = [[ax, az]];
    let i = 0;
    while (i < cells.length - 1) {
      let j = cells.length - 1;
      const [cx, cz] = out[out.length - 1];
      while (j > i + 1 && !this.los(cx, cz, cells[j][0], cells[j][1], r)) j--;
      out.push(cells[j]);
      i = j;
    }
    out.shift();
    return out;
  }
  // move by (dx, dz) with sliding along blocked axes (zero-alloc into out)
  stepInto(out, px, pz, dx, dz, r) {
    if (this.fits(px + dx, pz + dz, r)) { out[0] = px + dx; out[1] = pz + dz; return out; }
    if (this.fits(px + dx, pz, r)) { out[0] = px + dx; out[1] = pz; return out; }
    if (this.fits(px, pz + dz, r)) { out[0] = px; out[1] = pz + dz; return out; }
    out[0] = px; out[1] = pz; return out;
  }
  // move by (dx, dz) with sliding along blocked axes
  step(px, pz, dx, dz, r) {
    return this.stepInto([0, 0], px, pz, dx, dz, r);
  }
}

// dungeon level: floor tiles minus prop slots and the exit stairwell
// freeTiles: prop slots furnished only with physics bodies (walkable once cleared)
export function levelNav(L, freeTiles) {
  const T = LV.T, K = 3; // 3x3 nav cells per tile
  const nav = new NavGrid(0, 0, L.W * K, L.H * K, T / K, LV.BASE);
  const free = new Set((freeTiles || []).map(([x, z]) => z * L.W + x));
  for (let z = 0; z < L.H; z++) {
    for (let x = 0; x < L.W; x++) {
      const i = z * L.W + x;
      if (L.tile[i] === VOID || (L.blocked[i] && !free.has(i))) continue;
      for (let j = 0; j < K; j++) for (let k = 0; k < K; k++) nav.walk[nav.idx(x * K + k, z * K + j)] = 1;
    }
  }
  // the stairwell hole (see the Exit rule): 3 m x 4.8 m around the exit marker
  if (L.exit) {
    const cx = (L.exit.tile[0] + 0.5) * T, cz = (L.exit.tile[1] + 0.5) * T;
    for (let z = 0; z < nav.h; z++) {
      for (let x = 0; x < nav.w; x++) {
        const [px, pz] = nav.center(x, z);
        if (Math.abs(px - cx) < 1.5 + 0.4 && Math.abs(pz - cz) < 2.4 + 0.4) nav.walk[nav.idx(x, z)] = 0;
      }
    }
  }
  return nav;
}
