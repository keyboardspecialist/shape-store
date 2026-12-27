// Shape grammar engine (CGA-style).
//
// A Shape is an oriented scope: origin `o` (world-space min corner), yaw rotation
// about +Y, and size `s` = [x, y, z] in its local frame. Rules are functions that
// receive a Shape and either derive new shapes (transforms return new Shapes),
// invoke other rules (to / split / repeat / comp / pick) or emit terminal SDF
// primitives (box / cyl / sphere / prism / seg / carve / neon / light ...).
//
// Note: kept free of `??`, `?.` and class fields so it also runs under old Node.

export const MATERIALS = {
  concrete: 0, metal: 1, facade: 2, neon: 3, glass: 4,
  screen: 5, sign: 6, holo: 7, dark: 8, floor: 9,
};
export const MATERIAL_NAMES = Object.keys(MATERIALS);
export const EMISSIVE = [3, 5, 6, 7];

export const PRIM = { box: 0, cylY: 1, cylX: 2, cylZ: 3, sphere: 4, prism: 5, seg: 6 };
export const OP = { union: 0, subtract: 1, smooth: 2 };

const DEFAULT_COLOR = {
  concrete: '#3a3a44', metal: '#55565e', facade: '#2c2d36', neon: '#ff2a6d',
  glass: '#0d1824', screen: '#05d9e8', sign: '#ff2a6d', holo: '#05d9e8', dark: '#0b0b0e',
  floor: '#2a2b30',
};
const DEFAULT_EMIT = { neon: 4, screen: 2.2, sign: 3, holo: 2.5 };
// facade / glass window layouts (o.windows) and metal surface patterns (o.pattern)
export const WINDOW_SHAPES = { punched: 0, curtain: 1, slit: 2, ribbon: 3, porthole: 4 };
export const METAL_PATTERNS = { panels: 0, corrugated: 1, hazard: 2, rust: 3, ceramic: 4, ribbed: 5, circuit: 6, brick: 7, graffiti: 8, shanty: 9 };
// floor surface patterns (o.floorPattern) for the 'floor' material; o.wet 0..1 adds puddles
export const FLOOR_PATTERNS = { tiles: 0, grating: 1, plates: 2, polished: 3, hex: 4, cobble: 5, marble: 6, alley: 7 };

// ---------------------------------------------------------------- hashing / rng
export function hash32(x) {
  x |= 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
export function hashMix(a, b) {
  return hash32((a ^ Math.imul(b | 0, 0x9e3779b1)) + 0x632be5ab);
}
export function strHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const colorCache = new Map();
export function parseColor(c) {
  if (Array.isArray(c)) return c;
  if (typeof c === 'number') return [c, c, c];
  let v = colorCache.get(c);
  if (v) return v;
  let hex = String(c).replace('#', '');
  if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('');
  const n = parseInt(hex, 16);
  // sRGB -> linear
  v = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => Math.pow(x / 255, 2.2));
  colorCache.set(c, v);
  return v;
}

// ---------------------------------------------------------------- split helpers
export const S = {
  abs: (size, sym) => ({ k: 'abs', size, sym }), // absolute size
  rel: (weight, sym) => ({ k: 'rel', size: weight, sym }), // share of remaining space
  rep: (size, sym) => ({ k: 'rep', size, sym }), // repeat ~size pieces to fill remaining
};

const AXIS = { x: 0, y: 1, z: 2 };

// Seed derived from a world position (+ orientation): stable no matter how the
// surrounding pieces were merged or in which order they were generated.
export function posSeed(p, yaw, salt) {
  let h = hashMix(Math.round(p[0] * 8), Math.round(p[1] * 8));
  h = hashMix(h, Math.round(p[2] * 8));
  h = hashMix(h, Math.round((yaw || 0) * 100));
  return hashMix(h, salt || 0);
}
function or(v, d) { return v === undefined || v === null ? d : v; }

// ---------------------------------------------------------------- Shape
export class Shape {
  constructor(em, o, yaw, s, attr, seed, depth) {
    this.em = em;
    this.o = o;
    this.yaw = yaw;
    this.s = s;
    this.attr = attr;
    this.seed = seed >>> 0;
    this.depth = depth;
    this.idx = 0; // index within split group
    this.n = 1; // split group count
    this.face = null; // set by comp()
    this._ctr = 0;
  }

  // ---- size accessors
  get w() { return this.s[0]; }
  get h() { return this.s[1]; }
  get d() { return this.s[2]; }
  get grammar() { return this.em.grammar; }

  // ---- randomness (deterministic per shape)
  random() {
    this._ctr++;
    return hashMix(this.seed, this._ctr) / 4294967296;
  }
  rand(a, b) {
    if (a === undefined) return this.random();
    if (b === undefined) { b = a; a = 0; }
    return a + (b - a) * this.random();
  }
  randi(a, b) { return Math.floor(this.rand(a, b + 1 - 1e-9)); }
  chance(p) { return this.random() < p; }
  // choose([[weight, value], ...]) or choose([a, b, c])
  choose(list) {
    if (!list.length) return undefined;
    if (!Array.isArray(list[0])) return list[Math.floor(this.random() * list.length) % list.length];
    let tot = 0;
    for (const it of list) tot += it[0];
    let r = this.random() * tot;
    for (const it of list) { r -= it[0]; if (r <= 0) return it[1]; }
    return list[list.length - 1][1];
  }

  // ---- frame helpers
  local(x, y, z) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return [this.o[0] + x * c + z * s, this.o[1] + y, this.o[2] - x * s + z * c];
  }
  center() { return this.local(this.s[0] / 2, this.s[1] / 2, this.s[2] / 2); }

  derive(o, yaw, s, salt) {
    const c = new Shape(this.em, o, yaw, s, Object.create(this.attr), hashMix(this.seed, salt === undefined ? ++this._ctr * 7919 : salt), this.depth + 1);
    c.idx = this.idx; c.n = this.n; c.face = this.face;
    return c;
  }
  copy() { return this.derive(this.o.slice(), this.yaw, this.s.slice()); }

  // ---- transforms (return new Shapes)
  translate(x, y, z) {
    return this.derive(this.local(x || 0, y || 0, z || 0), this.yaw, this.s.slice());
  }
  resize(x, y, z) {
    return this.derive(this.o.slice(), this.yaw, [or(x, this.s[0]), or(y, this.s[1]), or(z, this.s[2])]);
  }
  // translate + resize in one go (local coords)
  at(x, y, z, w, h, d) { return this.translate(x, y, z).resize(w, h, d); }
  extrude(h) { return this.resize(null, h, null); }
  deep(d) { return this.resize(null, null, d); } // set z size (outward thickness on faces)
  grow(dx, dy, dz) {
    dx = dx || 0; dy = dy || 0; dz = or(dz, dx);
    return this.translate(-dx, -dy, -dz).resize(this.s[0] + 2 * dx, this.s[1] + 2 * dy, this.s[2] + 2 * dz);
  }
  shrink(dx, dz) { return this.grow(-dx, 0, or(dz, dx) * -1); }
  // centered box in xz of size w x d (y anchored at bottom)
  centered(w, h, d) {
    w = or(w, this.s[0]); h = or(h, this.s[1]); d = or(d, this.s[2]);
    return this.translate((this.s[0] - w) / 2, 0, (this.s[2] - d) / 2).resize(w, h, d);
  }
  // rotate about scope center (degrees)
  rotate(deg) {
    const yaw = this.yaw + deg * Math.PI / 180;
    const ctr = this.center();
    const hx = this.s[0] / 2, hz = this.s[2] / 2;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const o = [ctr[0] - (hx * c + hz * s), this.o[1], ctr[2] - (-hx * s + hz * c)];
    return this.derive(o, yaw, this.s.slice());
  }
  top(h) { return this.translate(0, this.s[1], 0).resize(null, h || 0, null); }
  with(obj) {
    const c = this.copy();
    for (const k in obj) c.attr[k] = obj[k];
    return c;
  }

  // ---- rule invocation
  to(sym, attrs) {
    const target = attrs ? this.with(attrs) : this;
    this.grammar.invoke(sym, target);
    return this;
  }
  pick(list) { return this.to(this.choose(list)); }

  split(axis, parts) {
    const ax = AXIS[axis];
    const total = this.s[ax];
    let absSum = 0, relSum = 0;
    for (const p of parts) {
      if (p.k === 'abs') absSum += p.size;
      else relSum += p.k === 'rel' ? p.size : 1;
    }
    let scale = 1, rem = total - absSum;
    if (rem < 0) { scale = absSum > 0 ? total / absSum : 0; rem = 0; }
    const segs = [];
    let pos = 0;
    parts.forEach((p, pi) => {
      if (p.k === 'abs') {
        segs.push({ pos, len: p.size * scale, sym: p.sym, idx: 0, n: 1, pi });
        pos += p.size * scale;
      } else if (p.k === 'rel') {
        const len = relSum > 0 ? rem * p.size / relSum : 0;
        segs.push({ pos, len, sym: p.sym, idx: 0, n: 1, pi });
        pos += len;
      } else {
        const share = relSum > 0 ? rem / relSum : 0;
        if (share < p.size * 0.5) { pos += share; return; }
        const n = Math.max(1, Math.round(share / p.size));
        const len = share / n;
        for (let i = 0; i < n; i++) segs.push({ pos: pos + i * len, len, sym: p.sym, idx: i, n, pi });
        pos += share;
      }
    });
    for (const sg of segs) {
      if (sg.len <= 1e-4 || !sg.sym) continue;
      const off = [0, 0, 0]; off[ax] = sg.pos;
      const size = this.s.slice(); size[ax] = sg.len;
      const c = this.derive(this.local(off[0], off[1], off[2]), this.yaw, size, (sg.pi + 1) * 131 + sg.idx * 7 + 3);
      c.idx = sg.idx; c.n = sg.n;
      this.grammar.invoke(sg.sym, c);
    }
    return this;
  }
  repeat(axis, size, sym) { return this.split(axis, [S.rep(size, sym)]); }

  // Face scope of this box (no invocation). Face scopes: local x runs along
  // the face, y up, +z points outward; size = [faceWidth, height, 0].
  faceScope(name) {
    const [sx, sy, sz] = this.s;
    const P = Math.PI;
    const defs = {
      front: [P, [sx, 0, 0], sx, sz, 977],
      right: [P / 2, [sx, 0, sz], sz, sx, 1954],
      back: [0, [0, 0, sz], sx, sz, 2931],
      left: [-P / 2, [0, 0, 0], sz, sx, 3908],
    };
    if (name === 'top' || name === 'bottom') {
      const c = this.derive(this.local(0, name === 'top' ? sy : 0, 0), this.yaw, [sx, 0, sz], name === 'top' ? 4441 : 4447);
      c.face = name;
      return c;
    }
    const [th, org, width, behind, salt] = defs[name];
    const c = this.derive(this.local(org[0], org[1], org[2]), this.yaw + th, [width, sy, 0], salt);
    c.face = name;
    c.attr.behind = behind;
    return c;
  }

  // Component split into faces: comp({front, right, back, left, sides, top, bottom})
  comp(map) {
    for (const name of ['front', 'right', 'back', 'left']) {
      const sym = map[name] || map.sides;
      if (sym) this.grammar.invoke(sym, this.faceScope(name));
    }
    if (map.top) this.grammar.invoke(map.top, this.faceScope('top'));
    if (map.bottom) this.grammar.invoke(map.bottom, this.faceScope('bottom'));
    return this;
  }

  // Seed this shape from its world position (stable across re-merges).
  anchored(salt) {
    const c = this.copy();
    c.seed = posSeed(c.center(), c.yaw, salt);
    c._ctr = 0;
    return c;
  }

  // Iterate module cells. Wall scopes (h > 0) split into x by y cells of
  // cell x floor; flat scopes (roofs / undersides) split into x by z cells.
  // Each cell is seeded from its world position, so per-cell decisions are
  // stable while the user keeps painting around them.
  eachCell(fn, cw, ch) {
    const P = this.grammar.paint || {};
    cw = cw || P.cell || 4;
    const flat = this.s[1] < 1e-3;
    ch = ch || (flat ? cw : (P.floor || 3.3));
    const ax2 = flat ? 2 : 1;
    const nx = Math.max(1, Math.round(this.s[0] / cw));
    const ny = Math.max(1, Math.round(this.s[ax2] / ch));
    const w = this.s[0] / nx, h = this.s[ax2] / ny;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const size = this.s.slice();
        size[0] = w; size[ax2] = h;
        const c = flat
          ? this.derive(this.local(i * w, 0, j * h), this.yaw, size, 0)
          : this.derive(this.local(i * w, j * h, 0), this.yaw, size, 0);
        c.seed = posSeed(c.center(), c.yaw, 77);
        c._ctr = 0;
        c.ix = i; c.iy = j; c.nx = nx; c.ny = ny;
        fn(c, i, j);
      }
    }
    return this;
  }

  // ---- terminals
  _prim(type, mat, o) {
    o = o || {};
    const em = this.em;
    if (em.prims.length >= em.maxPrims) { em.truncated = true; return this; }
    const matName = typeof mat === 'number' ? MATERIAL_NAMES[mat] : (mat || 'concrete');
    const matId = MATERIALS[matName];
    if (matId === undefined) throw new Error('Unknown material "' + mat + '"');
    const sx = Math.max(this.s[0], 0.03), sy = Math.max(this.s[1], 0.03), sz = Math.max(this.s[2], 0.03);
    const h = [sx / 2, sy / 2, sz / 2];
    const ctr = this.local(this.s[0] / 2, this.s[1] / 2, this.s[2] / 2);
    let emit = or(o.emit, or(DEFAULT_EMIT[matName], 0));
    if (matId === MATERIALS.facade || matId === MATERIALS.glass) emit = or(o.lit, or(this.attr.lit, 0.35));
    if (matId === MATERIALS.floor) {
      o = Object.assign({}, o, { p0: or(o.p0, or(o.wet, 0)), p1: or(o.p1, or(FLOOR_PATTERNS[o.floorPattern], 0)) });
      emit = or(o.emit, 0);
    }
    em.prims.push({
      type, c: ctr, h, yaw: this.yaw,
      mat: matId, op: o.op || 0,
      color: parseColor(or(o.color, DEFAULT_COLOR[matName])),
      emit,
      p0: or(o.p0, matId === MATERIALS.facade || matId === MATERIALS.glass
        ? or(o.win, 1.7) + 100 * or(WINDOW_SHAPES[o.windows], matId === MATERIALS.glass ? 1 : 0)
        : (this.seed % 997)),
      p1: or(o.p1, o.pattern ? 10 + or(METAL_PATTERNS[o.pattern], 0) : or(o.floor, 3.3)),
      k: o.k || 0,
      round: Math.min(o.round || 0, Math.min(h[0], h[1], h[2])),
      lot: em.lotId,
    });
    return this;
  }
  box(mat, o) { return this._prim(PRIM.box, mat, o); }
  cyl(mat, o) {
    const ax = (o && o.axis) || 'y';
    return this._prim(ax === 'x' ? PRIM.cylX : ax === 'z' ? PRIM.cylZ : PRIM.cylY, mat, o);
  }
  sphere(mat, o) { return this._prim(PRIM.sphere, mat, o); }
  prism(mat, o) { return this._prim(PRIM.prism, mat, o); } // gable: ridge along local x
  // subtract a box (or cyl via o.shape='cyl') from everything emitted before it
  carve(o) {
    o = Object.assign({}, o || {}, { op: OP.subtract });
    if (o.shape === 'cyl') return this.cyl('concrete', o);
    return this._prim(PRIM.box, 'concrete', o);
  }
  // capsule segment between two local-space points
  seg(a, b, r, mat, o) {
    o = o || {};
    const em = this.em;
    if (em.prims.length >= em.maxPrims) { em.truncated = true; return this; }
    const A = this.local(a[0], a[1], a[2]), B = this.local(b[0], b[1], b[2]);
    const matName = mat || 'dark';
    em.prims.push({
      type: PRIM.seg, a: A, b: B, r, mat: MATERIALS[matName], op: o.op || 0,
      color: parseColor(or(o.color, DEFAULT_COLOR[matName])), emit: or(o.emit, or(DEFAULT_EMIT[matName], 0)),
      p0: or(o.p0, 0), p1: 0, k: o.k || 0, lot: em.lotId,
    });
    return this;
  }
  neon(color, o) {
    o = Object.assign({}, o || {});
    o.color = color || o.color;
    this.box('neon', o);
    if (o.light) this.light(o.color, o.light, or(o.lightIntensity, 1));
    return this;
  }
  // point light at scope center (or local offset)
  light(color, radius, intensity, at) {
    const p = at ? this.local(at[0], at[1], at[2]) : this.center();
    this.em.lights.push({ p, r: radius || 10, color: parseColor(color || '#ffffff'), i: intensity === undefined ? 1 : intensity });
    return this;
  }
  // physics body: a dynamic object filling this scope (kinds: see levels/physics.js).
  // Emitters that don't simulate (the city) ignore it.
  body(kind, o) {
    const em = this.em;
    if (!em.bodies || em.bodies.length >= (em.maxBodies || 1e9)) return this;
    o = o || {};
    em.bodies.push({
      kind, c: this.center(), h: [this.s[0] / 2, this.s[1] / 2, this.s[2] / 2], yaw: this.yaw + (o.yaw || 0),
      color: o.color ? parseColor(o.color) : null, opts: o, seed: this.seed,
    });
    return this;
  }
  // register a cable anchor (local offset, default scope center)
  anchor(at) {
    const p = at ? this.local(at[0], at[1], at[2]) : this.center();
    this.em.anchors.push(p);
    return this;
  }
}

// ---------------------------------------------------------------- Grammar
export class Grammar {
  constructor() {
    this.rules = {};
    this.types = [];
    this.palettes = [];
    this.warnings = [];
    this.maxDepth = 64;
  }
  rule(name, fn) { this.rules[name] = fn; return this; }

  invoke(sym, shape) {
    if (shape.depth > this.maxDepth) { this.warn('max depth reached at ' + sym); return; }
    if (typeof sym === 'function') { sym(shape); return; }
    const fn = this.rules[sym];
    if (!fn) { this.warn('missing rule "' + sym + '"'); return; }
    fn(shape);
  }
  warn(msg) { if (this.warnings.length < 20 && this.warnings.indexOf(msg) < 0) this.warnings.push(msg); }

  // Run the grammar for a lot. lot: {x, z, w, d, rot (deg), seed, ...attrs}
  run(lot, root, maxPrims) {
    const em = { grammar: this, prims: [], lights: [], anchors: [], lotId: lot.id, maxPrims: maxPrims || 6000, truncated: false };
    const yaw = (lot.rot || 0) * Math.PI / 180;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const hx = lot.w / 2, hz = lot.d / 2;
    const o = [lot.x - (hx * c + hz * s), 0, lot.z - (-hx * s + hz * c)];
    const attr = Object.assign({}, lot);
    const shape = new Shape(em, o, yaw, [lot.w, 0, lot.d], attr, hashMix(lot.seed >>> 0, 0x51ed), 0);
    this.invoke(root || 'Lot', shape);
    return em;
  }
}

// Compile rule source text. Source is a function body receiving (G, S, H).
// Compile rule source text. Source is a function body receiving (G, S, H).
// If baseSrc is given it runs first, so rules missing from src (e.g. an older
// saved rule set) fall back to the defaults; G.inherited lists those.
export function compileRules(src, baseSrc, root) {
  const H = { hash32, hashMix, strHash, parseColor };
  const run = (G, code) => {
    // eslint-disable-next-line no-new-func
    const fn = new Function('G', 'S', 'H', '"use strict";\n' + code);
    fn(G, S, H);
  };
  const G = new Grammar();
  G.inherited = [];
  let base = null;
  if (baseSrc && baseSrc !== src) {
    run(G, baseSrc);
    base = Object.keys(G.rules);
  }
  const own = new Grammar();
  run(own, src); // to know which rules src itself defines
  run(G, src);
  if (base) G.inherited = base.filter((k) => !own.rules[k]);
  root = root || 'Lot';
  if (!G.rules[root]) throw new Error('rules must define a "' + root + '" rule');
  return G;
}
