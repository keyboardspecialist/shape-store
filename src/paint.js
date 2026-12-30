// Painted structures: a sparse voxel layer of building "intent" (one cell =
// one structural bay x one floor) that is decomposed into context-aware pieces
// and handed to the shape grammar:
//
//   PMass    merged solid blocks (greedy 3D merge per style)
//   PFacade  merged exterior wall rects (+z outward). attrs: ground, sign, floor0
//   PRoof    exposed roof rects. attrs: roof (painted type), terrace (a wall rises beside it)
//   PSoffit  exposed undersides of overhangs. attrs: drop (m), toGround
//   PCorner  convex vertical corner runs. attrs: sx, sz (outward diagonal)
//   PEdge    horizontal edge strips. attrs: kind = parapet | seam | eave
//   PBridge  skybridge spanning between two facades (+z along the span)
//
// Because the rules only ever see these pieces, everything they emit fits:
// trims only on exposed edges, shopfronts only at street level, windows on a
// world-aligned module grid, doors carved where bridges land, etc.
import { Shape, posSeed } from './grammar.js';

const OFF = 4096, SZ = 8192;
export const YS = 256; // max floors
export const CHUNK = 8; // chunk size in cells (x/z)
export const vkey = (x, y, z) => ((x + OFF) * SZ + (z + OFF)) * YS + y;
export function vunkey(k) {
  const y = k % YS;
  const r = (k - y) / YS;
  const zz = r % SZ;
  return [(r - zz) / SZ - OFF, y, zz - OFF];
}
const ckey = (cx, cz) => (cx + 2048) * 4096 + (cz + 2048);

// face directions: +x -x +z -z +y -y
export const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
export function dirIndex(n) {
  if (n[0] > 0.5) return 0; if (n[0] < -0.5) return 1;
  if (n[2] > 0.5) return 2; if (n[2] < -0.5) return 3;
  return n[1] > 0 ? 4 : 5;
}
const DIR_FACE = ['right', 'left', 'back', 'front'];
const fkey = (x, y, z, d) => vkey(x, y, z) * 8 + d;

function sameVox(a, b) {
  if (!a || !b) return a === b;
  return a.s === b.s && a.h === b.h && a.d === b.d;
}
function sameFace(a, b) {
  if (!a || !b) return a === b;
  return a.sign === b.sign && a.roof === b.roof && a.h === b.h;
}

// ---------------------------------------------------------------- layer
export class PaintLayer {
  constructor() {
    this.vox = new Map(); // vkey -> {s: style, h: hue, d: detail}
    this.faces = new Map(); // fkey -> {sign, h} (sides) | {roof} (top)
    this.bridges = []; // {x, y, z, dir, len, w, s, h}
    this.chunks = new Map(); // ckey -> {cx, cz, ver, keys: Set<vkey>}
    this.bridgeVer = 0;
    this.maxY = -1;
    this.undoStack = [];
    this.redoStack = [];
    this.stroke = null;
  }

  get(x, y, z) { return y < 0 || y >= YS ? undefined : this.vox.get(vkey(x, y, z)); }
  has(x, y, z) { return y >= 0 && y < YS && this.vox.has(vkey(x, y, z)); }
  getFace(x, y, z, d) { return this.faces.get(fkey(x, y, z, d)); }
  get count() { return this.vox.size; }

  topOf(x, z) {
    for (let y = this.maxY; y >= 0; y--) if (this.vox.has(vkey(x, y, z))) return y + 1;
    return 0;
  }

  _chunk(x, z, create) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const k = ckey(cx, cz);
    let c = this.chunks.get(k);
    if (!c && create) { c = { cx, cz, ver: 1, keys: new Set() }; this.chunks.set(k, c); }
    return c;
  }
  // faces / corners / edges look one cell across chunk borders, so dirty neighbors too
  _touch(x, z) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const c = this._chunk(x + dx, z + dz, false);
        if (c) c.ver++;
      }
    }
    if (this.bridges.length) this.bridgeVer++;
  }

  _rawVox(k, v) {
    const [x, y, z] = vunkey(k);
    const c = this._chunk(x, z, true);
    if (v) { this.vox.set(k, v); c.keys.add(k); if (y > this.maxY) this.maxY = y; }
    else { this.vox.delete(k); c.keys.delete(k); }
    c.ver++;
    this._touch(x, z);
  }
  _rawFace(k, v) {
    if (v) this.faces.set(k, v); else this.faces.delete(k);
    const [x, , z] = vunkey(Math.floor(k / 8));
    this._touch(x, z);
  }

  // ---- recorded edits (undoable)
  setVox(x, y, z, v) {
    if (y < 0 || y >= YS) return false;
    const k = vkey(x, y, z);
    const before = this.vox.get(k);
    if (sameVox(before, v || undefined)) return false;
    if (this.stroke && !this.stroke.v.has(k)) this.stroke.v.set(k, before);
    this._rawVox(k, v);
    return true;
  }
  setFace(x, y, z, d, v) {
    const k = fkey(x, y, z, d);
    const before = this.faces.get(k);
    if (sameFace(before, v || undefined)) return false;
    if (this.stroke && !this.stroke.f.has(k)) this.stroke.f.set(k, before);
    this._rawFace(k, v);
    return true;
  }
  setBridges(list) {
    if (this.stroke && !this.stroke.b) this.stroke.b = this.bridges;
    this.bridges = list;
    this.bridgeVer++;
  }

  begin() { this.stroke = { v: new Map(), f: new Map(), b: null, l: null, d: null }; }
  // A generated lot was replaced by painted cells in this stroke: undo brings it back.
  // (Lots live in the scene, so the owner applies these through onLots(add, remove).)
  recordLotRemoved(lot) {
    if (!this.stroke) return;
    if (!this.stroke.l) this.stroke.l = { add: [], remove: [] };
    this.stroke.l.add.push(lot);
  }
  // Snapshot a lot's live-SDF fractured state before modifying it in this stroke.
  recordLotDamage(lot) {
    if (!this.stroke) return;
    if (!this.stroke.d) this.stroke.d = new Map();
    if (this.stroke.d.has(lot)) return;
    this.stroke.d.set(lot, lot.damagedPrims ? {
      damagedPrims: lot.damagedPrims,
      damagedLights: lot.damagedLights,
      dmgVer: lot.dmgVer || 0,
      maxY: lot.maxY || 0,
    } : null);
  }
  end() {
    const s = this.stroke;
    this.stroke = null;
    if (!s || (!s.v.size && !s.f.size && !s.b && !s.l && !(s.d && s.d.size))) return;
    this.undoStack.push(s);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }
  _apply(entry) {
    const inv = { v: new Map(), f: new Map(), b: null, l: null, d: null };
    if (entry.l) {
      inv.l = { add: entry.l.remove, remove: entry.l.add };
      if (this.onLots) this.onLots(entry.l.add, entry.l.remove);
    }
    if (entry.d && entry.d.size) {
      inv.d = new Map();
      for (const [lot, snap] of entry.d) {
        inv.d.set(lot, lot.damagedPrims ? {
          damagedPrims: lot.damagedPrims,
          damagedLights: lot.damagedLights,
          dmgVer: lot.dmgVer || 0,
          maxY: lot.maxY || 0,
        } : null);
        if (snap) {
          lot.damagedPrims = snap.damagedPrims;
          lot.damagedLights = snap.damagedLights;
          lot.dmgVer = (snap.dmgVer || 0) + 1;
          lot.maxY = snap.maxY;
        } else {
          delete lot.damagedPrims;
          delete lot.damagedLights;
          delete lot.dmgVer;
        }
      }
    }
    for (const [k, v] of entry.v) { inv.v.set(k, this.vox.get(k)); this._rawVox(k, v); }
    for (const [k, v] of entry.f) { inv.f.set(k, this.faces.get(k)); this._rawFace(k, v); }
    if (entry.b) { inv.b = this.bridges; this.bridges = entry.b; this.bridgeVer++; }
    return inv;
  }
  undo() { const e = this.undoStack.pop(); if (!e) return false; this.redoStack.push(this._apply(e)); return true; }
  redo() { const e = this.redoStack.pop(); if (!e) return false; this.undoStack.push(this._apply(e)); return true; }

  clear() {
    this.begin();
    for (const k of Array.from(this.vox.keys())) { this.stroke.v.set(k, this.vox.get(k)); this._rawVox(k, null); }
    for (const k of Array.from(this.faces.keys())) { this.stroke.f.set(k, this.faces.get(k)); this._rawFace(k, null); }
    this.setBridges([]);
    this.end();
  }

  serialize() {
    const vox = [], faces = [];
    for (const [k, v] of this.vox) { const [x, y, z] = vunkey(k); vox.push([x, y, z, v.s, v.h, v.d]); }
    for (const [k, v] of this.faces) { const [x, y, z] = vunkey(Math.floor(k / 8)); faces.push([x, y, z, k % 8, v]); }
    return { vox, faces, bridges: this.bridges };
  }
  load(d) {
    this.vox.clear(); this.faces.clear(); this.chunks.clear();
    this.maxY = -1; this.undoStack = []; this.redoStack = [];
    for (const [x, y, z, s, h, dd] of (d && d.vox) || []) this._rawVox(vkey(x, y, z), { s, h, d: dd });
    for (const [x, y, z, dir, v] of (d && d.faces) || []) this._rawFace(fkey(x, y, z, dir), v);
    this.bridges = (d && d.bridges) || [];
    this.bridgeVer++;
  }

  // Voxel DDA raycast in world space. Returns {cell, n, t, ground} or null.
  raycast(ro, rd, C, F, maxT) {
    maxT = maxT || 3000;
    const o = [ro[0] / C, ro[1] / F, ro[2] / C];
    const d = [rd[0] / C, rd[1] / F, rd[2] / C];
    const top = this.maxY + 1;
    let t = 0;
    if (o[1] > top) {
      if (d[1] >= 0) return null;
      t = (o[1] - top) / -d[1] - 1e-4;
    }
    const p = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
    const cell = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
    const step = d.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const tDelta = d.map((v) => (v !== 0 ? Math.abs(1 / v) : Infinity));
    const tMax = [0, 1, 2].map((i) => {
      if (d[i] === 0) return Infinity;
      const b = step[i] > 0 ? cell[i] + 1 : cell[i];
      return t + (b - p[i]) / d[i];
    });
    let n = [0, 1, 0];
    for (let i = 0; i < 2000 && t < maxT; i++) {
      if (cell[1] < 0) return { cell: [cell[0], -1, cell[2]], n: [0, 1, 0], t, ground: true };
      if (cell[1] > top && step[1] >= 0) return null;
      if (this.has(cell[0], cell[1], cell[2])) return { cell: cell.slice(), n, t, ground: false };
      let a = 0;
      if (tMax[1] < tMax[a]) a = 1;
      if (tMax[2] < tMax[a]) a = 2;
      t = tMax[a];
      tMax[a] += tDelta[a];
      cell[a] += step[a];
      n = [0, 0, 0];
      n[a] = -step[a];
    }
    return null;
  }
}

// ---------------------------------------------------------------- decomposition
function makeEm(grammar) {
  return { grammar, prims: [], lights: [], anchors: [], lotId: 0, maxPrims: 40000, truncated: false };
}

function piece(em, sym, o, yaw, size, attr, salt) {
  const sh = new Shape(em, o, yaw, size, attr, 0, 0);
  sh.seed = posSeed(sh.center(), yaw, salt);
  em.grammar.invoke(sym, sh);
}

// face scope for the given dir of a world AABB box (cells -> world)
function faceOfBox(em, o, size, dir, attr, salt) {
  const box = new Shape(em, o, 0, size, attr, 0, 0);
  const f = box.faceScope(DIR_FACE[dir]);
  f.seed = posSeed(f.center(), f.yaw, salt);
  f._ctr = 0;
  return f;
}

export function generateChunk(layer, chunk, grammar) {
  const P = grammar.paint || {};
  const C = P.cell || 4, F = P.floor || 3.3;
  const em = makeEm(grammar);
  const V = (x, y, z) => layer.get(x, y, z);
  const has = (x, y, z) => layer.has(x, y, z);
  const mk = (v) => v.s + '|' + v.h + '|' + v.d;
  const attrsOf = (v, extra) => Object.assign(
    { style: v.s, hue: v.h, detail: v.d, painted: true },
    grammar.paintAttrs ? grammar.paintAttrs(v) : {}, extra || {});

  const cells = Array.from(chunk.keys).map(vunkey);
  cells.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
  const inChunk = (x, z) => Math.floor(x / CHUNK) === chunk.cx && Math.floor(z / CHUNK) === chunk.cz;

  try {
    // ---- 1. masses: greedy 3D merge of same-style cells
    const used = new Set();
    for (const [x, y, z] of cells) {
      const k0 = vkey(x, y, z);
      if (used.has(k0)) continue;
      const v = V(x, y, z), key = mk(v);
      const ok = (xx, yy, zz) => inChunk(xx, zz) && has(xx, yy, zz) && !used.has(vkey(xx, yy, zz)) && mk(V(xx, yy, zz)) === key;
      let x1 = x;
      while (ok(x1 + 1, y, z)) x1++;
      let z1 = z;
      for (;;) { let all = true; for (let xx = x; xx <= x1 && all; xx++) all = ok(xx, y, z1 + 1); if (!all) break; z1++; }
      let y1 = y;
      for (;;) {
        let all = true;
        for (let zz = z; zz <= z1 && all; zz++) for (let xx = x; xx <= x1 && all; xx++) all = ok(xx, y1 + 1, zz);
        if (!all) break;
        y1++;
      }
      for (let yy = y; yy <= y1; yy++) for (let zz = z; zz <= z1; zz++) for (let xx = x; xx <= x1; xx++) used.add(vkey(xx, yy, zz));
      piece(em, 'PMass', [x * C, y * F, z * C], 0, [(x1 - x + 1) * C, (y1 - y + 1) * F, (z1 - z + 1) * C],
        attrsOf(v, { floor0: y, floors: y1 - y + 1 }), 1);
    }

    // ---- 2. facades + 3. edges, per side direction
    for (let d = 0; d < 4; d++) {
      const [nx, , nz] = DIRS[d];
      const alongX = nx === 0; // face plane spans x (for ±z faces) or z (for ±x faces)
      // face cell key: plane|u|v ; u is the horizontal coordinate along the face
      const faceCells = new Map(); // "plane|v" rows
      const keyAt = new Map();
      for (const [x, y, z] of cells) {
        if (has(x + nx, y, z + nz)) continue;
        const plane = alongX ? z : x, u = alongX ? x : z;
        const fp = layer.getFace(x, y, z, d);
        const key = mk(V(x, y, z)) + '|' + (fp ? fp.sign + ':' + fp.h : '');
        keyAt.set(plane + '|' + u + '|' + y, key);
        const rk = plane + '|' + y;
        if (!faceCells.has(rk)) faceCells.set(rk, []);
        faceCells.get(rk).push(u);
      }
      const cellXYZ = (plane, u, y) => (alongX ? [u, y, plane] : [plane, y, u]);
      const boxOf = (plane, u0, u1, y0, y1) => {
        const h = (y1 - y0 + 1) * F;
        return alongX
          ? { o: [u0 * C, y0 * F, plane * C], s: [(u1 - u0 + 1) * C, h, C] }
          : { o: [plane * C, y0 * F, u0 * C], s: [C, h, (u1 - u0 + 1) * C] };
      };
      // greedy 2D merge in (u, y)
      const fused = new Set();
      const rows = Array.from(faceCells.keys()).map((rk) => rk.split('|').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      for (const [plane, y] of rows) {
        const us = faceCells.get(plane + '|' + y).sort((a, b) => a - b);
        for (const u of us) {
          const id = plane + '|' + u + '|' + y;
          if (fused.has(id)) continue;
          const key = keyAt.get(id);
          const ok = (uu, yy) => { const i2 = plane + '|' + uu + '|' + yy; return !fused.has(i2) && keyAt.get(i2) === key; };
          let u1 = u;
          while (ok(u1 + 1, y)) u1++;
          let y1 = y;
          for (;;) { let all = true; for (let uu = u; uu <= u1 && all; uu++) all = ok(uu, y1 + 1); if (!all) break; y1++; }
          for (let yy = y; yy <= y1; yy++) for (let uu = u; uu <= u1; uu++) fused.add(plane + '|' + uu + '|' + yy);
          const [cx, , cz] = cellXYZ(plane, u, y);
          const v = V(cx, y, cz);
          const fp = layer.getFace(cx, y, cz, d);
          const b = boxOf(plane, u, u1, y, y1);
          const f = faceOfBox(em, b.o, b.s, d, attrsOf(v, {
            ground: y === 0, floor0: y, floors: y1 - y + 1, dir: d,
            sign: fp && fp.sign ? fp.sign : null, signHue: fp ? fp.h : v.h,
          }), 2);
          grammar.invoke('PFacade', f);
        }
      }

      // edges: horizontal 1D runs per (plane, y, kind)
      const edgeRows = new Map();
      for (const [x, y, z] of cells) {
        if (has(x + nx, y, z + nz)) continue;
        const plane = alongX ? z : x, u = alongX ? x : z;
        const v = V(x, y, z);
        const sk = v.s + '|' + v.h;
        const kinds = [];
        if (!has(x, y + 1, z)) kinds.push('parapet');
        else if (!has(x + nx, y + 1, z + nz) && mk(V(x, y + 1, z)) !== mk(v)) kinds.push('seam');
        if (y > 0 && !has(x, y - 1, z)) kinds.push('eave');
        for (const kind of kinds) {
          const rk = kind + '|' + plane + '|' + y;
          if (!edgeRows.has(rk)) edgeRows.set(rk, []);
          edgeRows.get(rk).push([u, sk, x, z]);
        }
      }
      for (const [rk, list] of edgeRows) {
        const [kind, planeS, yS] = rk.split('|');
        const plane = +planeS, y = +yS;
        list.sort((a, b) => a[0] - b[0]);
        let i = 0;
        while (i < list.length) {
          let j = i;
          while (j + 1 < list.length && list[j + 1][0] === list[j][0] + 1 && list[j + 1][1] === list[i][1]) j++;
          const b = boxOf(plane, list[i][0], list[j][0], y, y);
          const v = V(list[i][2], y, list[i][3]);
          let f = faceOfBox(em, b.o, b.s, d, attrsOf(v, { kind, dir: d, floor0: y }), 3);
          f = kind === 'eave' ? f.resize(null, 0, null) : f.translate(0, F, 0).resize(null, 0, null);
          f = f.anchored(kind.length);
          grammar.invoke('PEdge', f);
          i = j + 1;
        }
      }
    }

    // ---- 4. roofs and 5. soffits: greedy 2D merge per level
    for (const up of [true, false]) {
      const keyAt = new Map();
      const levels = new Map();
      for (const [x, y, z] of cells) {
        if (up ? has(x, y + 1, z) : (y === 0 || has(x, y - 1, z))) continue;
        const fp = up ? layer.getFace(x, y, z, 4) : null;
        keyAt.set(x + '|' + y + '|' + z, mk(V(x, y, z)) + '|' + (fp ? fp.roof + ':' + (fp.h ?? '') : ''));
        if (!levels.has(y)) levels.set(y, []);
        levels.get(y).push([x, z]);
      }
      const fused = new Set();
      for (const [y, list] of levels) {
        list.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
        for (const [x, z] of list) {
          const id = x + '|' + y + '|' + z;
          if (fused.has(id)) continue;
          const key = keyAt.get(id);
          const ok = (xx, zz) => { const i2 = xx + '|' + y + '|' + zz; return inChunk(xx, zz) && !fused.has(i2) && keyAt.get(i2) === key; };
          let x1 = x;
          while (ok(x1 + 1, z)) x1++;
          let z1 = z;
          for (;;) { let all = true; for (let xx = x; xx <= x1 && all; xx++) all = ok(xx, z1 + 1); if (!all) break; z1++; }
          for (let zz = z; zz <= z1; zz++) for (let xx = x; xx <= x1; xx++) fused.add(xx + '|' + y + '|' + zz);
          const v = V(x, y, z);
          const o = [x * C, (up ? y + 1 : y) * F, z * C];
          const size = [(x1 - x + 1) * C, 0, (z1 - z + 1) * C];
          if (up) {
            // terrace if a wall rises anywhere along the perimeter
            let terrace = false;
            for (let xx = x - 1; xx <= x1 + 1 && !terrace; xx++) {
              for (let zz = z - 1; zz <= z1 + 1 && !terrace; zz++) {
                if (xx >= x && xx <= x1 && zz >= z && zz <= z1) continue;
                terrace = has(xx, y + 1, zz);
              }
            }
            const fp = layer.getFace(x, y, z, 4);
            piece(em, 'PRoof', o, 0, size, attrsOf(v, { roof: fp ? fp.roof : null, roofHue: fp && fp.h !== undefined ? fp.h : v.h, terrace, level: y + 1 }), 4);
          } else {
            let gap = 1e9, toGround = true;
            for (let zz = z; zz <= z1; zz++) {
              for (let xx = x; xx <= x1; xx++) {
                let yy = y - 1;
                while (yy >= 0 && !has(xx, yy, zz)) yy--;
                if (yy >= 0) toGround = false;
                gap = Math.min(gap, y - 1 - yy);
              }
            }
            piece(em, 'PSoffit', o, 0, size, attrsOf(v, { drop: gap * F, toGround }), 5);
          }
        }
      }
    }

    // ---- 6. convex vertical corners, merged into vertical runs
    const CORN = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
    for (const [x, y, z] of cells) {
      const v = V(x, y, z);
      for (const [sx, sz] of CORN) {
        const convex = (yy) => has(x, yy, z) && !has(x + sx, yy, z) && !has(x, yy, z + sz) && mk(V(x, yy, z)) === mk(v);
        if (!convex(y) || convex(y - 1)) continue; // only start of a run
        let y1 = y;
        while (convex(y1 + 1)) y1++;
        const px = (x + (sx > 0 ? 1 : 0)) * C, pz = (z + (sz > 0 ? 1 : 0)) * C;
        piece(em, 'PCorner', [px, y * F, pz], 0, [0, (y1 - y + 1) * F, 0], attrsOf(v, { sx, sz, floor0: y }), 6);
      }
    }
  } catch (e) {
    grammar.warn('painted chunk: ' + e.message);
  }
  return em;
}

export function generateBridges(layer, grammar) {
  const P = grammar.paint || {};
  const C = P.cell || 4, F = P.floor || 3.3;
  const em = makeEm(grammar);
  try {
    for (const b of layer.bridges) {
      const [nx, , nz] = DIRS[b.dir];
      const v = layer.get(b.x, b.y, b.z);
      const end = [b.x + nx * (b.len + 1), b.y, b.z + nz * (b.len + 1)];
      if (!v || !layer.has(end[0], end[1], end[2])) continue;
      const alongX = nx === 0;
      const w = Math.max(1, b.w || 1);
      const u0 = (alongX ? b.x : b.z) - Math.floor((w - 1) / 2);
      const o = alongX ? [u0 * C, b.y * F, b.z * C] : [b.x * C, b.y * F, u0 * C];
      const s = alongX ? [w * C, F, C] : [C, F, w * C];
      const attr = Object.assign({ style: b.s || v.s, hue: b.h === undefined ? v.h : b.h, detail: v.d, painted: true, span: b.len * C },
        grammar.paintAttrs ? grammar.paintAttrs({ s: b.s || v.s, h: b.h === undefined ? v.h : b.h, d: v.d }) : {});
      const f = faceOfBox(em, o, s, b.dir, attr, 7).deep(b.len * C).anchored(7);
      grammar.invoke('PBridge', f);
    }
  } catch (e) {
    grammar.warn('bridge: ' + e.message);
  }
  return em;
}
