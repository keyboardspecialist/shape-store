// City layout + scene assembly (per-lot caching, cables between anchors).
import { hashMix, MATERIALS, PRIM, parseColor } from './grammar.js';
import { PaintLayer, generateChunk, generateBridges } from './paint.js';

function rng(seed) {
  let c = 0;
  return () => hashMix(seed, ++c) / 4294967296;
}

export const CITY_DEFAULTS = {
  seed: 1337,
  radius: 3, // blocks from center in each direction
  block: 40, // block size
  street: 12, // street width
  sidewalk: 3,
  density: 0.92, // chance a lot gets built
  heightScale: 1,
};

// Returns lots: {id, x, z, w, d, rot, type, seed, height, hue, detail, lit}
export function layoutCity(opts, types) {
  const o = Object.assign({}, CITY_DEFAULTS, opts || {});
  const R = rng(o.seed);
  const P = o.block + o.street;
  const lots = [];
  let id = 1;
  const pickType = (w, d, dist) => {
    const small = Math.min(w, d) < 12;
    const big = Math.min(w, d) > 18;
    const central = dist < P * 1.5;
    const table = [
      ['Tower', central ? 6 : 3],
      ['Megablock', big ? 4 : 1],
      ['Stack', small ? 3 : central ? 0.3 : 1.5],
      ['Spire', big && central ? 2 : 0.4],
      ['Plaza', small ? 0.2 : 0.6],
    ].filter((t) => types.indexOf(t[0]) >= 0);
    let tot = 0;
    for (const t of table) tot += t[1];
    let r = R() * tot;
    for (const t of table) { r -= t[1]; if (r <= 0) return t[0]; }
    return table.length ? table[0][0] : types[0];
  };

  for (let bz = -o.radius; bz <= o.radius; bz++) {
    for (let bx = -o.radius; bx <= o.radius; bx++) {
      // block interior (inside sidewalks)
      const x0 = bx * P + o.street / 2 + o.sidewalk;
      const z0 = bz * P + o.street / 2 + o.sidewalk;
      const size = o.block - 2 * o.sidewalk;
      const rects = [];
      const subdivide = (x, z, w, d, depth) => {
        const maxLot = 12 + R() * 16;
        if ((w <= maxLot && d <= maxLot) || depth > 5) { rects.push([x, z, w, d]); return; }
        const gap = R() < 0.5 ? 1.5 : 0.5; // alleys
        if (w >= d) {
          const t = w * (0.35 + R() * 0.3);
          subdivide(x, z, t - gap / 2, d, depth + 1);
          subdivide(x + t + gap / 2, z, w - t - gap / 2, d, depth + 1);
        } else {
          const t = d * (0.35 + R() * 0.3);
          subdivide(x, z, w, t - gap / 2, depth + 1);
          subdivide(x, z + t + gap / 2, w, d - t - gap / 2, depth + 1);
        }
      };
      subdivide(x0, z0, size, size, 0);
      for (const [x, z, w, d] of rects) {
        if (R() > o.density) continue;
        const cx = x + w / 2, cz = z + d / 2;
        const dist = Math.hypot(cx, cz);
        const hMax = (28 + 150 * Math.exp(-Math.pow(dist / (P * 2.2), 2))) * o.heightScale;
        const type = pickType(w, d, dist);
        lots.push({
          id: id++, x: cx, z: cz, w, d, rot: 0, type,
          seed: Math.floor(R() * 1e9),
          height: Math.round(hMax * (0.35 + 0.65 * R())),
          hue: -1, detail: 1, lit: 0.22 + R() * 0.25,
        });
      }
    }
  }
  return lots;
}

// ---------------------------------------------------------------- scene
export class Scene {
  constructor() {
    this.grammar = null;
    this.lots = [];
    this.cache = new Map(); // lotId -> {key, prims, lights, anchors, bounds}
    this.warnings = [];
    this.cableSeed = 7;
    this.paint = new PaintLayer();
    this.paintCache = new Map(); // chunk key -> {ver, prims, lights}
    this.bridgeCache = null;
    this.cableCache = null;
  }

  setGrammar(g) {
    this.grammar = g;
    this.cache.clear();
    this.paintCache.clear();
    this.bridgeCache = null;
    this.cableCache = null;
  }

  lotKey(lot) {
    return JSON.stringify([lot.x, lot.z, lot.w, lot.d, lot.rot, lot.type, lot.seed, lot.height, lot.hue, lot.detail, lot.lit]);
  }

  buildLot(lot) {
    const key = this.lotKey(lot);
    const hit = this.cache.get(lot.id);
    if (hit && hit.key === key) return hit;
    this.grammar.warnings = [];
    let em;
    try {
      em = this.grammar.run(lot, 'Lot', 5000);
    } catch (e) {
      em = { prims: [], lights: [], anchors: [], truncated: false };
      this.grammar.warnings.push('lot ' + lot.id + ': ' + e.message);
    }
    let maxY = 0;
    for (const p of em.prims) {
      const top = p.type === PRIM.seg ? Math.max(p.a[1], p.b[1]) + p.r : p.c[1] + p.h[1];
      if (p.op === 0 && top > maxY) maxY = top;
    }
    const res = {
      key, prims: em.prims, lights: em.lights, anchors: em.anchors, maxY,
      warnings: this.grammar.warnings.slice(), truncated: em.truncated,
    };
    this.cache.set(lot.id, res);
    return res;
  }

  // Assemble everything into flat prim/light arrays. Order matters for CSG:
  // lots, painted chunks, cables, then bridges (whose door carves must cut
  // through whatever they land on).
  assemble() {
    const prims = [], lights = [], anchors = [];
    const warnings = new Set();
    const live = new Set();
    const sig = [];
    for (const lot of this.lots) {
      live.add(lot.id);
      const r = this.buildLot(lot);
      lot.maxY = r.maxY;
      sig.push(lot.id + r.key);
      for (const p of r.prims) prims.push(p);
      for (const l of r.lights) lights.push(l);
      for (const a of r.anchors) anchors.push({ p: a, lot: lot.id });
      for (const w of r.warnings) warnings.add(w);
      if (r.truncated) warnings.add('lot ' + lot.id + ' hit the primitive budget');
    }
    for (const k of Array.from(this.cache.keys())) if (!live.has(k)) this.cache.delete(k);

    // painted structures, cached per chunk version
    const g = this.grammar;
    for (const [k, ch] of this.paint.chunks) {
      if (!ch.keys.size) { this.paintCache.delete(k); continue; }
      let r = this.paintCache.get(k);
      if (!r || r.ver !== ch.ver) {
        g.warnings = [];
        const em = generateChunk(this.paint, ch, g);
        r = { ver: ch.ver, prims: em.prims, lights: em.lights, warnings: g.warnings.slice() };
        this.paintCache.set(k, r);
      }
      for (const p of r.prims) prims.push(p);
      for (const l of r.lights) lights.push(l);
      for (const w of r.warnings) warnings.add(w);
    }
    for (const k of Array.from(this.paintCache.keys())) if (!this.paint.chunks.has(k)) this.paintCache.delete(k);

    // cables between lots (cached while the lots are unchanged)
    const sigKey = sig.join(';');
    if (!this.cableCache || this.cableCache.key !== sigKey) {
      const cp = [];
      this.addCables(anchors, cp);
      this.cableCache = { key: sigKey, prims: cp };
    }
    for (const p of this.cableCache.prims) prims.push(p);

    if (!this.bridgeCache || this.bridgeCache.ver !== this.paint.bridgeVer) {
      g.warnings = [];
      const em = generateBridges(this.paint, g);
      this.bridgeCache = { ver: this.paint.bridgeVer, prims: em.prims, lights: em.lights, warnings: g.warnings.slice() };
    }
    for (const p of this.bridgeCache.prims) prims.push(p);
    for (const l of this.bridgeCache.lights) lights.push(l);
    for (const w of this.bridgeCache.warnings) warnings.add(w);

    this.warnings = Array.from(warnings);
    return { prims, lights };
  }

  addCables(anchors, prims) {
    const used = new Set();
    const cableColor = parseColor('#0a0a0c');
    let count = 0;
    for (let i = 0; i < anchors.length && count < 260; i++) {
      const A = anchors[i];
      let best = -1, bestD = 1e9;
      for (let j = 0; j < anchors.length; j++) {
        if (j === i || anchors[j].lot === A.lot) continue;
        const B = anchors[j];
        const dx = B.p[0] - A.p[0], dz = B.p[2] - A.p[2], dy = B.p[1] - A.p[1];
        const d = Math.hypot(dx, dz);
        if (d < 6 || d > 34 || Math.abs(dy) > d * 0.6) continue;
        const key = i < j ? i + ':' + j : j + ':' + i;
        if (used.has(key)) continue;
        if (d < bestD) { bestD = d; best = j; }
      }
      if (best < 0) continue;
      if (hashMix(this.cableSeed, i) / 4294967296 > 0.55) continue;
      used.add(i < best ? i + ':' + best : best + ':' + i);
      const a = A.p, b = anchors[best].p;
      const sag = bestD * 0.12;
      const N = 6;
      let prev = a;
      for (let k = 1; k <= N; k++) {
        const t = k / N;
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
        prims.push({ type: PRIM.seg, a: prev, b: p, r: 0.06, mat: MATERIALS.dark, op: 0, color: cableColor, emit: 0, p0: 0, p1: 0, k: 0, lot: 0 });
        prev = p;
      }
      count++;
    }
  }
}
