// WGSL raymarcher. Scene = grammar primitives in a uniform XZ grid + analytic ground.
export const SHADER = /* wgsl */ `
struct U {
  camPos: vec4f,   // xyz, time
  camFwd: vec4f,   // xyz, tan(fov/2)
  camRight: vec4f, // xyz, aspect
  camUp: vec4f,    // xyz, -
  grid: vec4f,     // minX, minZ, cellSize, maxY
  gridDim: vec4f,  // nx, nz, selectedLot, reflections
  res: vec4f,      // w, h, fogDensity, glow
  city: vec4f,     // period, street, sidewalk, wetness
  ghost: vec4f,    // cx, cz, hw, hd
  ghost2: vec4f,   // cos, sin, active, litScale
  misc: vec4f,     // exposure, maxSteps, rain, debug
  curMin: vec4f,   // brush cursor box min.xyz, active
  curMax: vec4f,   // brush cursor box max.xyz, color kind
  pick: vec4f,     // pick ray ndc.xy
};

struct Prim { a: vec4f, b: vec4f, c: vec4f };
struct Mat { d: vec4f, e: vec4f };
// a: center.xyz, type | b: half.xyz, round | c: cos, sin, material, op (+8 if glowing)
// d: color.rgb, emit  | e: p0, p1, smoothK, lotId
// seg: a.xyz = A, b.xyz = B, b.w = radius
struct Light { p: vec4f, c: vec4f };

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> prims: array<Prim>;
@group(0) @binding(2) var<storage, read> cells: array<vec4u>;
@group(0) @binding(3) var<storage, read> primIdx: array<u32>;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<storage, read> lightIdx: array<u32>;
@group(0) @binding(6) var<storage, read> cellMaxY: array<f32>; // fine cells, then macro cells
@group(0) @binding(7) var<storage, read> mats: array<Mat>;

const MACRO = 8;
const BAND = 8.0; // vertical band height, must match accel.js
var<private> evals: f32 = 0.0; // debug: primitive evaluations this pixel

struct VSOut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VSOut;
  o.pos = vec4f(pts[i], 0.0, 1.0);
  o.ndc = pts[i];
  return o;
}

// ------------------------------------------------------------------ utils
fn hash11(p: f32) -> f32 { var x = fract(p * 0.1031); x *= x + 33.33; x *= x + x; return fract(x); }
fn hash21(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
fn hash31(p: vec3f) -> f32 {
  var p3 = fract(p * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
fn noise2(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = hash21(i); let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0)); let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
fn fbm2(p0: vec2f) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < 4; i++) { s += a * noise2(p); p = p * 2.03 + vec2f(1.7, 9.2); a *= 0.5; }
  return s;
}
fn time() -> f32 { return u.camPos.w; }

// ------------------------------------------------------------------ SDFs
fn sdBox(q: vec3f, h: vec3f, r: f32) -> f32 {
  let d = abs(q) - h + vec3f(r);
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0) - r;
}
fn sdCyl(q: vec3f, r: f32, hh: f32) -> f32 {
  let d = vec2f(length(q.xz) - r, abs(q.y) - hh);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
fn sdSeg(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
fn sdPrism(q: vec3f, h: vec3f) -> f32 {
  let n = normalize(vec2f(2.0 * h.y, h.z));
  let pl = dot(vec2f(abs(q.z), q.y), n) - dot(vec2f(h.z, -h.y), n);
  return max(sdBox(q, h, 0.0), pl);
}

fn toLocal(p: vec3f, pr: Prim) -> vec3f {
  let d = p - pr.a.xyz;
  let c = pr.c.x; let s = pr.c.y;
  return vec3f(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
}
fn dirToLocal(n: vec3f, pr: Prim) -> vec3f {
  let c = pr.c.x; let s = pr.c.y;
  return vec3f(n.x * c - n.z * s, n.y, n.x * s + n.z * c);
}

fn primDist(p: vec3f, pr: Prim) -> f32 {
  let t = i32(pr.a.w + 0.5);
  if (t == 6) { return sdSeg(p, pr.a.xyz, pr.b.xyz, pr.b.w); }
  let q = toLocal(p, pr);
  let h = pr.b.xyz;
  var d = 0.0;
  switch t {
    case 0: { d = sdBox(q, h, pr.b.w); }
    case 1: { d = sdCyl(q, min(h.x, h.z), h.y); }
    case 2: { d = sdCyl(q.yxz, min(h.y, h.z), h.x); }
    case 3: { d = sdCyl(q.xzy, min(h.x, h.y), h.z); }
    case 4: { d = length(q) - min(h.x, min(h.y, h.z)); }
    default: { d = sdPrism(q, h); }
  }
  return d;
}


// ------------------------------------------------------------------ scene
struct MapRes { d: f32, id: i32, nd: f32, nid: i32 };

// (start, count) of the prim list for the band containing height y
fn bandRange(ci: u32, y: f32) -> vec2u {
  let c = cells[ci];
  let b = u32(max(floor(y / BAND), 0.0));
  if (b >= c.y) { return vec2u(0u); }
  let o = c.x + 2u * b;
  return vec2u(primIdx[o], primIdx[o + 1u]);
}

fn mapCell(p: vec3f, ci: u32, wantGlow: bool) -> MapRes {
  var r = MapRes(1e9, -2, 1e9, -1);
  let my = cellMaxY[ci];
  if (p.y > my + 0.05) { r.d = p.y - my; return r; }
  return mapBand(p, bandRange(ci, p.y), wantGlow);
}

fn mapBand(p: vec3f, br: vec2u, wantGlow: bool) -> MapRes {
  var r = MapRes(1e9, -2, 1e9, -1);
  let end = br.x + br.y;
  for (var k = br.x; k < end; k++) {
    let i = primIdx[k];
    let pr = prims[i];
    let glowing = pr.c.w > 7.5;
    let op = pr.c.w - select(0.0, 8.0, glowing);
    // cheap bounding-sphere lower bound; skip prims that can't change the result
    var bc = pr.a.xyz; var rad = length(pr.b.xyz);
    if (pr.a.w > 5.5) { bc = 0.5 * (pr.a.xyz + pr.b.xyz); rad = 0.5 * length(pr.b.xyz - pr.a.xyz) + pr.b.w; }
    let lb = length(p - bc) - rad;
    var need: f32;
    if (op < 0.5) { need = r.d; } else if (op < 1.5) { need = -r.d; } else { need = r.d + mats[i].e.z; }
    if (wantGlow && glowing) { need = max(need, r.nd); }
    if (lb >= need) { continue; }
    let dd = primDist(p, pr);
    evals += 1.0;
    if (op < 0.5) {
      if (dd < r.d) { r.d = dd; r.id = i32(i); }
    } else if (op < 1.5) {
      r.d = max(r.d, -dd);
    } else {
      let kk = max(mats[i].e.z, 1e-3);
      let hh = clamp(0.5 + 0.5 * (dd - r.d) / kk, 0.0, 1.0);
      if (dd < r.d) { r.id = i32(i); }
      r.d = mix(dd, r.d, hh) - kk * hh * (1.0 - hh);
    }
    if (wantGlow && glowing && dd < r.nd) { r.nd = dd; r.nid = i32(i); }
  }
  return r;
}

fn cellOf(p: vec3f) -> i32 {
  let g = (p.xz - u.grid.xy) / u.grid.z;
  let ix = i32(floor(g.x)); let iz = i32(floor(g.y));
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) { return -1; }
  return iz * nx + ix;
}

fn mapScene(p: vec3f) -> f32 {
  let ci = cellOf(p);
  if (ci < 0) { return 1e9; }
  return mapCell(p, u32(ci), false).d;
}
fn mapAll(p: vec3f) -> f32 { return min(mapScene(p), p.y); }

struct Hit { t: f32, id: i32, glow: vec3f, steps: f32 };

fn march(ro: vec3f, rd: vec3f, tmax: f32, maxSteps: i32, wantGlow: bool, epsK: f32) -> Hit {
  var h = Hit(tmax, -2, vec3f(0.0), 0.0);
  let cs = u.grid.z;
  let gmin = u.grid.xy;
  let gmax = gmin + u.gridDim.xy * cs;
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  let mnx = (nx + MACRO - 1) / MACRO;
  let nCells = nx * nz;
  let topY = u.grid.w;
  let inv = vec2f(1.0 / select(rd.x, 1e-6, abs(rd.x) < 1e-6), 1.0 / select(rd.z, 1e-6, abs(rd.z) < 1e-6));
  let tG = select(1e9, -ro.y / rd.y, rd.y < -1e-5);
  let tEnd = min(tmax, tG);
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5); // t per unit of height lost
  var t = 0.0;
  var lastId = -2;
  var lastD = 1e9;
  var i = 0;
  for (; i < maxSteps; i++) {
    if (t >= tEnd) { break; }
    let p = ro + rd * t;
    if (p.y > topY && rd.y >= 0.0) { break; }
    var stp: f32;
    let g = (p.xz - gmin) / cs;
    if (g.x >= 0.0 && g.y >= 0.0 && g.x < u.gridDim.x && g.y < u.gridDim.y) {
      let ix = i32(g.x); let iz = i32(g.y);
      // macro cell: skip the whole 8x8 block if we're above everything in it
      let mx = ix / MACRO; let mz = iz / MACRO;
      let mY = cellMaxY[nCells + mz * mnx + mx];
      if (p.y > mY + 0.05) {
        let mmin = gmin + vec2f(f32(mx * MACRO), f32(mz * MACRO)) * cs;
        let mmax = min(mmin + vec2f(cs * f32(MACRO)), gmax);
        let tx = (select(mmin.x, mmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(mmin.y, mmax.y, rd.z > 0.0) - p.z) * inv.y;
        stp = min(max(min(tx, tz), 0.0) + 0.01, max((p.y - mY) * descend, 0.02));
        lastId = -2; lastD = 1e9;
        t += stp;
        continue;
      }
      let ci = u32(iz * nx + ix);
      let cmin = gmin + vec2f(f32(ix), f32(iz)) * cs;
      let cmax = cmin + vec2f(cs);
      let tx = (select(cmin.x, cmax.x, rd.x > 0.0) - p.x) * inv.x;
      let tz = (select(cmin.y, cmax.y, rd.z > 0.0) - p.z) * inv.y;
      var tExit = max(min(tx, tz), 0.0) + 0.01;
      let cY = cellMaxY[ci];
      if (p.y > cY + 0.05) {
        // above everything in this cell: fly to the exit or until we sink to its top
        stp = min(tExit, max((p.y - cY) * descend, 0.02));
        lastId = -2; lastD = 1e9;
        t += stp;
        continue;
      }
      // the cell is also bounded vertically by its band (band 0 reaches down forever)
      let bnd = max(floor(p.y / BAND), 0.0);
      if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) / rd.y + 0.01); }
      else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) / rd.y + 0.01); }
      let br = bandRange(ci, p.y);
      if (br.y == 0u) {
        // nothing at this height in this column (e.g. the air under a skybridge)
        lastId = -2; lastD = 1e9;
        t += tExit;
        continue;
      }
      let m = mapBand(p, br, wantGlow);
      let eps = (0.0012 + t * 0.0005) * epsK;
      if (m.d < eps) { h.t = t; h.id = m.id; h.steps = f32(i); return h; }
      stp = min(m.d, tExit);
      if (wantGlow && m.nid >= 0) {
        let md = mats[m.nid].d;
        h.glow += md.rgb * md.w * exp(-max(m.nd, 0.0) * 1.4) * min(stp, 2.0);
      }
      lastId = m.id; lastD = m.d;
    } else {
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
      lastId = -2; lastD = 1e9;
    }
    t += stp;
  }
  h.steps = f32(i);
  if (t >= tG && tG < tmax) { h.t = tG; h.id = -1; return h; }
  // ran out of steps right next to a surface: accept it
  if (i >= maxSteps && lastId >= 0 && lastD < 0.5) { h.t = t; h.id = lastId; }
  return h;
}

fn calcNormal(p: vec3f, t: f32) -> vec3f {
  let e = vec2f(1.0, -1.0) * (0.0015 + t * 0.0003);
  return normalize(
    e.xyy * mapScene(p + e.xyy) + e.yyx * mapScene(p + e.yyx) +
    e.yxy * mapScene(p + e.yxy) + e.xxx * mapScene(p + e.xxx));
}

fn calcAO(p: vec3f, n: vec3f) -> f32 {
  var occ = 0.0; var sca = 1.0;
  for (var i = 0; i < 5; i++) {
    let hh = 0.06 + 0.45 * f32(i);
    let d = mapAll(p + n * hh);
    occ += (hh - d) * sca;
    sca *= 0.7;
  }
  return clamp(1.0 - 0.45 * occ, 0.0, 1.0);
}

// ------------------------------------------------------------------ sky / fog
const MOON_DIR = vec3f(-0.52, 0.42, 0.74);

const HORIZON = vec3f(0.085, 0.03, 0.09);

fn fogColor(rd: vec3f) -> vec3f {
  // continuous with the sky at the horizon; darker smog when looking down
  let dn = clamp(-rd.y * 2.5, 0.0, 1.0);
  let up = clamp(rd.y * 2.0, 0.0, 1.0);
  return mix(mix(HORIZON, vec3f(0.03, 0.014, 0.04), dn), vec3f(0.03, 0.025, 0.06), up);
}

fn sky(rd: vec3f) -> vec3f {
  let y = max(rd.y, 0.0);
  var c = mix(HORIZON, vec3f(0.004, 0.006, 0.02), pow(y, 0.4));
  // stars
  let sp = floor(rd * 350.0);
  let sh = hash31(sp);
  c += vec3f(0.7, 0.75, 1.0) * step(0.9985, sh) * (sh - 0.9985) * 600.0 * smoothstep(0.1, 0.4, y);
  // clouds lit from below by city glow
  if (rd.y > 0.0) {
    let cp = rd.xz / (rd.y + 0.12) * 1.6 + vec2f(time() * 0.01, 0.0);
    let cl = smoothstep(0.45, 0.85, fbm2(cp));
    c = mix(c, vec3f(0.12, 0.04, 0.11) * (1.0 - y), cl * 0.7 * (1.0 - smoothstep(0.2, 0.9, y)));
  }
  // moon
  let mm = dot(rd, normalize(MOON_DIR));
  c += vec3f(0.95, 0.9, 1.0) * smoothstep(0.9993, 0.99965, mm) * 1.6;
  c += vec3f(0.25, 0.25, 0.45) * pow(max(mm, 0.0), 300.0) * 0.4;
  return c;
}

// ------------------------------------------------------------------ materials
struct Surf { alb: vec3f, emit: vec3f, refl: f32, spec: f32, rough: f32 };

fn glyph(c: vec2f, seed: f32) -> f32 {
  // stroke "characters" on a 3x3 node lattice
  if (c.x < 0.12 || c.x > 0.88 || c.y < 0.08 || c.y > 0.92) { return 0.0; }
  let g = (c - vec2f(0.12, 0.08)) / vec2f(0.76, 0.84) * 2.0;
  let w = 0.16;
  var on = 0.0;
  // horizontal strokes
  let jy = round(g.y);
  let ix = clamp(floor(g.x), 0.0, 1.0);
  if (abs(g.y - jy) < w && hash21(vec2f(ix + jy * 3.0, seed)) > 0.45) { on = 1.0; }
  // vertical strokes
  let jx = round(g.x);
  let iy = clamp(floor(g.y), 0.0, 1.0);
  if (abs(g.x - jx) < w && hash21(vec2f(jx * 5.0 + iy + 17.0, seed)) > 0.5) { on = 1.0; }
  return on;
}

fn signPattern(q: vec3f, nl: vec3f, h: vec3f, col: vec3f, em: f32, seed: f32) -> Surf {
  var s = Surf(col * 0.05, vec3f(0.0), 0.0, 0.3, 0.5);
  // glyph faces are those perpendicular to the thinnest axis
  var thin = 0; var ta = h.x;
  if (h.y < ta) { thin = 1; ta = h.y; }
  if (h.z < ta) { thin = 2; ta = h.z; }
  let an = abs(nl);
  var face = 0;
  if (an.y > an.x && an.y > an.z) { face = 1; } else if (an.z > an.x) { face = 2; }
  if (face != thin) { s.alb = vec3f(0.05); s.spec = 0.6; return s; }
  // 2D coords on the face (a: along first free axis, b: second)
  var uvv: vec2f; var ext: vec2f;
  if (thin == 0) { uvv = q.zy; ext = h.zy; } else if (thin == 1) { uvv = q.xz; ext = h.xz; } else { uvv = q.xy; ext = h.xy; }
  let st = (uvv + ext) / (2.0 * ext); // 0..1
  // border tube
  let edge = min(min(st.x, 1.0 - st.x) * ext.x, min(st.y, 1.0 - st.y) * ext.y) * 2.0;
  var e = vec3f(0.0);
  if (edge < 0.12) { e = col * em * 1.2; }
  // characters run along the long axis
  let vertical = ext.y > ext.x;
  let cw = select(ext.y, ext.x, vertical) * 2.0 * 0.86;
  var cc: vec2f;
  var ci: f32;
  if (vertical) { let v = (uvv.y + ext.y) / cw; ci = floor(v); cc = vec2f((uvv.x + ext.x * 0.86) / cw, fract(v)); }
  else { let v = (uvv.x + ext.x) / cw; ci = floor(v); cc = vec2f(fract(v), (uvv.y + ext.y * 0.86) / cw); }
  let gl = glyph(cc, ci * 7.13 + seed);
  let alt = hash11(seed + 3.1);
  let col2 = select(col, vec3f(1.0, 0.95, 0.9), alt > 0.6);
  e += col2 * em * gl;
  // animated chase on some signs
  if (alt < 0.25) { e *= 0.55 + 0.45 * step(0.5, fract(ci * 0.25 - time() * 1.5)); }
  s.emit = e + col * 0.04 * em;
  return s;
}

fn screenPattern(st: vec2f, aspect: f32, col: vec3f, p0: f32) -> vec3f {
  let ty = floor(p0 / 1000.0);
  let sd = p0 - ty * 1000.0;
  let tm = time() + sd;
  let col2 = vec3f(col.z, col.x, col.y);
  var c = vec3f(0.0);
  let p = vec2f(st.x * aspect, st.y);
  if (ty < 0.5) {
    // pulsing logo + ticker
    let ctr = vec2f(aspect * 0.32, 0.55);
    let r = length(p - ctr);
    c = mix(col2 * 0.15, col, smoothstep(0.3, 0.28, r) * (0.6 + 0.4 * sin(r * 40.0 - tm * 4.0)));
    let tick = step(0.08, st.y) * step(st.y, 0.22);
    let bars = step(0.5, fract(p.x * 3.0 - tm * 0.6)) * step(0.3, hash11(floor(p.x * 3.0 - tm * 0.6) + sd));
    c += col2 * tick * bars;
    let blk = step(aspect * 0.55, p.x) * step(p.x, aspect * 0.92) * step(0.45, st.y) * step(st.y, 0.8);
    c += vec3f(1.0) * blk * step(0.5, fract(tm * 0.7)) * 0.8;
  } else if (ty < 1.5) {
    // falling glyph columns
    let cols = 14.0;
    let cx = floor(p.x * cols / aspect * 2.0);
    let sp = 0.3 + hash11(cx + sd) * 0.8;
    let yy = st.y * 12.0 + tm * sp * 6.0;
    let cy = floor(yy);
    let lit = step(0.35, hash21(vec2f(cx, cy)));
    let head = fract(-tm * sp * 0.5 + hash11(cx) );
    let trail = clamp(1.0 - abs(fract(st.y + head) - 0.5) * 2.5, 0.0, 1.0);
    c = col * lit * trail * 1.3 + col2 * 0.05;
  } else if (ty < 2.5) {
    // diagonal sweep + big words
    let d = fract((p.x + p.y) * 1.5 - tm * 0.4);
    c = mix(col, col2, step(0.5, d)) * 0.5;
    let word = step(0.3, st.y) * step(st.y, 0.7) * step(0.5, fract(p.x * 2.5)) * step(0.5, hash11(floor(p.x * 2.5) + floor(tm)));
    c += vec3f(1.0, 0.95, 0.9) * word;
  } else {
    // posterized noise "video"
    let n = fbm2(p * 3.0 + vec2f(tm * 0.3, -tm * 0.2));
    let lv = floor(n * 5.0) / 5.0;
    c = mix(col2 * 0.2, col, lv) + col * step(0.97, fract(st.y * 3.0 - tm));
  }
  // scanlines + edge vignette
  c *= 0.8 + 0.2 * sin(st.y * 300.0);
  c *= smoothstep(0.0, 0.03, st.x) * smoothstep(0.0, 0.03, 1.0 - st.x) * smoothstep(0.0, 0.03, st.y) * smoothstep(0.0, 0.03, 1.0 - st.y);
  return c;
}

// window layouts: 0 punched, 1 curtain wall, 2 slit (industrial), 3 ribbon, 4 porthole
fn windows(uv: vec2f, spacing: vec2f, seed: f32, lit: f32, wall: vec3f, shape: i32, p: vec3f, tw: vec3f) -> Surf {
  var s = Surf(wall, vec3f(0.0), 0.0, 0.15, 0.7);
  let glass = shape == 1;
  let g = uv / spacing;
  let cell = floor(g);
  let f = fract(g);
  var inWin: bool;
  switch shape {
    case 1: { inWin = f.x > 0.05 && f.x < 0.95 && f.y > 0.06 && f.y < 0.97; }
    case 2: { inWin = f.y > 0.62 && f.y < 0.74 && f.x > 0.04 && f.x < 0.96 && fract(cell.y * 0.5) < 0.25; }
    case 3: { inWin = f.y > 0.32 && f.y < 0.8 && f.x > 0.015 && f.x < 0.985; }
    case 4: { inWin = length((f - vec2f(0.5, 0.56)) * spacing) < min(spacing.x, spacing.y) * 0.22; }
    default: { inWin = f.x > 0.22 && f.x < 0.78 && f.y > 0.32 && f.y < 0.84; }
  }
  let wu = dot(p, tw);
  if (!inWin) {
    if (glass) {
      s.alb = wall * 1.8 + vec3f(0.03);
      s.spec = 0.8; s.rough = 0.25;
      // horizontal spandrel line at each floor
      if (f.y < 0.06) { s.alb = vec3f(0.12, 0.13, 0.15); }
    } else {
      let gr = noise2(vec2f(wu * 0.6, p.y * 0.07) + seed);
      let streak = smoothstep(0.55, 1.0, noise2(vec2f(wu * 3.0, p.y * 0.04 + seed)));
      s.alb = wall * (0.75 + 0.5 * gr) * (1.0 - 0.35 * streak);
      if (shape == 0) {
        // sill + lintel
        if (f.x > 0.19 && f.x < 0.81 && ((f.y > 0.27 && f.y < 0.32) || (f.y > 0.84 && f.y < 0.88))) { s.alb *= 1.5; }
      } else if (shape == 2) {
        // corrugated cladding
        s.alb *= 0.7 + 0.3 * abs(sin(wu * 12.566));
        s.spec = 0.5; s.rough = 0.35;
      } else if (shape == 3) {
        // spandrel panel between ribbons
        s.alb *= 0.85 + 0.15 * step(0.5, fract(wu * 0.5));
      }
    }
    return s;
  }
  // window identity = integer index on its face, offset by the face's world-space
  // origin (constant per face, a multiple of the module for painted boxes), so
  // merged neighbours agree and nothing jitters per pixel
  var wk: vec3f;
  if (dot(tw, tw) < 0.5) {
    wk = vec3f(cell.x, round((p.y - uv.y) / spacing.y) + cell.y, 7.0); // cylinders: no stable tangent
  } else {
    let ou = dot(p, tw) - uv.x;
    let nrm = vec3f(tw.z, 0.0, -tw.x);
    wk = vec3f(round(ou / spacing.x) + cell.x, round((p.y - uv.y) / spacing.y) + cell.y, round(dot(p, nrm) * 2.0));
  }
  wk += vec3f(seed * 0.37);
  let r = hash31(wk * 0.731 + vec3f(0.17, 0.29, 0.53));
  let r2 = hash31(wk * 1.371 + vec3f(3.3, 1.1, 7.7));
  s.alb = select(vec3f(0.012, 0.015, 0.02), wall * 0.6 + vec3f(0.01, 0.02, 0.03), glass);
  s.spec = 0.9; s.rough = 0.12;
  s.refl = select(0.0, 0.5, glass);
  if (glass) {
    // tinted glass with a faint lit interior, brighter toward the ceiling
    s.emit = (wall * 1.4 + vec3f(0.005, 0.012, 0.02)) * (0.5 + 0.8 * f.y) * (0.7 + 0.6 * r2);
  }
  if (r < lit * u.ghost2.w) {
    var wc = vec3f(1.0, 0.72, 0.42);
    if (r2 > 0.55) { wc = vec3f(0.62, 0.8, 1.0); }
    if (r2 > 0.9) { wc = vec3f(1.0, 0.25, 0.65); }
    if (r2 > 0.96) { wc = vec3f(0.2, 1.0, 0.85); }
    if (shape == 2) { wc = vec3f(1.0, 0.55, 0.18); }
    if (glass && r2 < 0.55) { wc = vec3f(0.75, 0.9, 1.0); }
    var inten = 0.25 + 0.75 * hash11(r * 91.0);
    // blinds / interior variation
    if (r2 < 0.3) { inten *= 0.55 + 0.45 * step(0.45, fract(f.y * 9.0)); }
    inten *= 0.75 + 0.25 * smoothstep(0.0, 0.6, f.y);
    // TV flicker
    if (r2 > 0.985) { inten *= 0.4 + 0.6 * hash11(floor(time() * 9.0) + r * 50.0); }
    s.emit = wc * inten;
  }
  return s;
}

fn groundSurf(p: vec3f) -> Surf {
  var s = Surf(vec3f(0.03), vec3f(0.0), 0.0, 0.4, 0.4);
  let P = u.city.x; let st = u.city.y; let sw = u.city.z;
  let lp = p.xz - P * floor(p.xz / P);
  let dx = min(lp.x, P - lp.x);
  let dz = min(lp.y, P - lp.y);
  let inX = dx < st * 0.5;
  let inZ = dz < st * 0.5;
  let puddle = smoothstep(0.42, 0.62, fbm2(p.xz * 0.07));
  let grit = noise2(p.xz * 3.0);
  if (inX || inZ) {
    // asphalt
    s.alb = vec3f(0.028, 0.028, 0.032) * (0.8 + 0.4 * grit);
    s.refl = u.city.w * mix(0.3, 0.95, puddle);
    s.rough = 0.25;
    if (inX && !inZ) {
      let along = p.z;
      if (abs(dx) < 0.12 && fract(along / 6.0) < 0.5) { s.alb = vec3f(0.5, 0.38, 0.05); }
      if (abs(dx - st * 0.25) < 0.08 && fract(along / 4.0) < 0.4) { s.alb = vec3f(0.35); }
    } else if (inZ && !inX) {
      let along = p.x;
      if (abs(dz) < 0.12 && fract(along / 6.0) < 0.5) { s.alb = vec3f(0.5, 0.38, 0.05); }
      if (abs(dz - st * 0.25) < 0.08 && fract(along / 4.0) < 0.4) { s.alb = vec3f(0.35); }
    } else {
      // crosswalk stripes near intersection edges
      let ex = st * 0.5 - dx; let ez = st * 0.5 - dz;
      if (ex < 2.0 && fract(p.z * 0.8) < 0.5) { s.alb = vec3f(0.3); }
      if (ez < 2.0 && fract(p.x * 0.8) < 0.5) { s.alb = vec3f(0.3); }
    }
  } else if (dx < st * 0.5 + sw || dz < st * 0.5 + sw) {
    // sidewalk tiles + curb
    let tl = fract(p.xz * 0.8);
    let seam = step(0.06, tl.x) * step(0.06, tl.y);
    s.alb = vec3f(0.075, 0.072, 0.08) * (0.6 + 0.4 * seam) * (0.85 + 0.3 * grit);
    s.refl = u.city.w * mix(0.12, 0.6, puddle);
    if (min(dx, dz) < st * 0.5 + 0.25) { s.alb = vec3f(0.14); }
  } else {
    s.alb = vec3f(0.05, 0.05, 0.055) * (0.8 + 0.4 * grit);
    s.refl = u.city.w * 0.25 * puddle;
  }
  // placement ghost
  if (u.ghost2.z > 0.5) {
    let d = p.xz - u.ghost.xy;
    let q = vec2f(d.x * u.ghost2.x - d.y * u.ghost2.y, d.x * u.ghost2.y + d.y * u.ghost2.x);
    let e = abs(q) - u.ghost.zw;
    let sd = max(e.x, e.y);
    if (abs(sd) < 0.25) { s.emit = vec3f(0.1, 1.2, 1.5) * 2.0; }
    else if (sd < 0.0) { s.emit = vec3f(0.02, 0.12, 0.16) * (0.6 + 0.4 * step(0.5, fract((q.x + q.y) * 0.5 - time()))); }
  }
  return s;
}

fn primSurf(p: vec3f, n: vec3f, id: i32) -> Surf {
  let pr = prims[id];
  let mt = mats[id];
  let mid = i32(pr.c.z + 0.5);
  let col = mt.d.rgb;
  let em = mt.d.w;
  var s = Surf(col, vec3f(0.0), 0.0, 0.25, 0.6);
  let tp = i32(pr.a.w + 0.5);
  var q = p; var nl = n;
  if (tp != 6) { q = toLocal(p, pr); nl = dirToLocal(n, pr); }
  let h = pr.b.xyz;
  let side = abs(nl.y) < 0.5;
  var uv: vec2f;
  var faceId = 0.0;
  if (tp == 1) {
    uv = vec2f((atan2(q.z, q.x) + 3.14159) * min(h.x, h.z), q.y + h.y);
  } else if (abs(nl.x) > abs(nl.z)) {
    uv = vec2f(q.z + h.z, q.y + h.y); faceId = select(1.0, 2.0, nl.x > 0.0);
  } else {
    uv = vec2f(q.x + h.x, q.y + h.y); faceId = select(3.0, 4.0, nl.z > 0.0);
  }
  // world-space tangent along uv.x (for world-stable patterns)
  var tw = normalize(vec3f(-n.z, 0.0, n.x) + vec3f(1e-4, 0.0, 0.0));
  if (tp != 1 && tp != 6) {
    var lt = vec3f(1.0, 0.0, 0.0);
    if (abs(nl.x) > abs(nl.z)) { lt = vec3f(0.0, 0.0, 1.0); }
    tw = vec3f(lt.x * pr.c.x + lt.z * pr.c.y, 0.0, -lt.x * pr.c.y + lt.z * pr.c.x);
  }
  let wu = dot(p, tw);
  let seed = faceId * 13.0;
  switch mid {
    case 0: { // concrete
      let gr = noise2(vec2f(wu * 0.8, p.y * 0.1) + seed);
      let streak = smoothstep(0.6, 1.0, noise2(vec2f(wu * 2.5, p.y * 0.03 + seed)));
      s.alb = col * (0.7 + 0.5 * gr) * (1.0 - 0.3 * streak);
      s.spec = 0.1;
    }
    case 1: { // metal: p1 >= 10 selects a pattern (11 corrugated, 12 hazard, 13 rust)
      let pat = i32(mt.e.y + 0.5) - 10;
      let panel = step(0.04, fract(uv.x * 0.5)) * step(0.04, fract(uv.y * 0.5));
      s.alb = col * (0.75 + 0.25 * panel) * (0.85 + 0.3 * noise2(uv * 2.0 + seed));
      s.spec = 0.8; s.rough = 0.3;
      if (pat == 1) {
        s.alb = col * (0.65 + 0.35 * abs(sin(wu * 12.566))) * (0.85 + 0.3 * noise2(vec2f(wu, p.y) * 0.7));
      } else if (pat == 2) {
        let st = step(0.5, fract((wu + p.y) * 0.9));
        s.alb = mix(vec3f(0.02), vec3f(0.55, 0.42, 0.04), st);
      } else if (pat == 3) {
        let n1 = fbm2(vec2f(wu, p.y) * 0.45 + seed);
        let blot = floor(noise2(vec2f(wu * 0.35, p.y * 0.5)) * 4.0);
        let tint = mix(vec3f(0.30, 0.13, 0.06), vec3f(0.22, 0.22, 0.2), fract(blot * 0.37));
        s.alb = mix(col, tint, smoothstep(0.35, 0.75, n1)) * (0.7 + 0.3 * abs(sin(wu * 9.0)));
        s.spec = 0.35; s.rough = 0.6;
      }
    }
    case 2: { // facade with windows
      let wshape = floor(mt.e.x / 100.0);
      if (side) { s = windows(uv, vec2f(mt.e.x - wshape * 100.0, mt.e.y), seed, em, col, i32(wshape), p, select(tw, vec3f(0.0), tp == 1)); }
      else { s.alb = col * 0.6 * (0.7 + 0.3 * noise2(q.xz * 1.5)); }
    }
    case 3: { // neon
      var fl = 1.0;
      if (mt.e.x > 0.5 && mt.e.x < 1.5) { fl = step(0.5, fract(time() * 0.7 + f32(id) * 0.37)) + 0.05; }
      else if (hash11(mt.e.x) > 0.92) { fl = select(1.0, 0.1, hash11(floor(time() * 14.0) + mt.e.x) > 0.75); }
      s.emit = col * em * fl;
      s.alb = col * 0.1;
    }
    case 4: { // glass curtain wall
      let gshape = floor(mt.e.x / 100.0);
      if (side) { s = windows(uv, vec2f(mt.e.x - gshape * 100.0, mt.e.y), seed, em * 0.6, col, 1, p, select(tw, vec3f(0.0), tp == 1)); }
      else { s.alb = vec3f(0.05); }
    }
    case 5: { // screen
      let ln = abs(nl);
      var st: vec2f; var aspect: f32;
      if (ln.z >= ln.x && ln.z >= ln.y) { st = (q.xy + h.xy) / (2.0 * h.xy); aspect = h.x / h.y; if (nl.z > 0.0) { st.x = 1.0 - st.x; } }
      else if (ln.x >= ln.y) { st = (q.zy + h.zy) / (2.0 * h.zy); aspect = h.z / h.y; if (nl.x < 0.0) { st.x = 1.0 - st.x; } }
      else { st = vec2f(0.5); aspect = 1.0; }
      if (ln.y > 0.5) { s.alb = vec3f(0.05); }
      else { s.emit = screenPattern(st, aspect, col, mt.e.x) * em; s.alb = vec3f(0.02); }
    }
    case 6: { // sign
      s = signPattern(q, nl, h, col, em, mt.e.x);
    }
    case 7: { // hologram
      let scan = 0.45 + 0.55 * step(0.4, fract(p.y * 6.0 - time() * 2.0));
      let fl = 0.85 + 0.15 * hash11(floor(time() * 20.0));
      s.emit = col * em * scan * fl;
      s.alb = vec3f(0.0);
    }
    default: { // dark
      s.alb = col; s.spec = 0.3;
    }
  }
  return s;
}

// ------------------------------------------------------------------ lighting
fn shade(p: vec3f, n: vec3f, rd: vec3f, s: Surf, ao: f32) -> vec3f {
  let md = normalize(MOON_DIR);
  var diff = vec3f(0.07, 0.08, 0.15) * max(dot(n, md), 0.0);
  diff += mix(vec3f(0.03, 0.015, 0.035), vec3f(0.025, 0.03, 0.06), n.y * 0.5 + 0.5) * ao;
  // street-level smog glow
  diff += vec3f(0.04, 0.012, 0.035) * exp(-max(p.y, 0.0) * 0.03) * ao;
  var spec = vec3f(0.0);
  let shin = mix(8.0, 160.0, 1.0 - s.rough);
  spec += vec3f(0.07, 0.08, 0.15) * pow(max(dot(n, normalize(md - rd)), 0.0), shin) * s.spec;
  let ci = cellOf(p);
  if (ci >= 0) {
    let c = cells[u32(ci)];
    let end = c.z + c.w;
    for (var k = c.z; k < end; k++) {
      let L = lights[lightIdx[k]];
      let lv = L.p.xyz - p;
      let d2 = dot(lv, lv);
      let r2 = L.p.w * L.p.w;
      if (d2 > r2) { continue; }
      let l = lv * inverseSqrt(d2);
      let win = 1.0 - d2 / r2;
      let att = win * win * 18.0 / (d2 + 4.0);
      let lc = L.c.rgb * L.c.w * att;
      diff += lc * max(dot(n, l), 0.0);
      spec += lc * pow(max(dot(n, normalize(l - rd)), 0.0), shin) * s.spec;
    }
  }
  return s.alb * diff + spec + s.emit;
}

fn surfaceAt(p: vec3f, rd: vec3f, id: i32, t: f32, n: ptr<function, vec3f>) -> Surf {
  if (id == -1) {
    let w = vec2f(noise2(p.xz * 1.7 + vec2f(time() * 0.6, 0.0)), noise2(p.xz * 1.7 + vec2f(5.2, time() * 0.5))) - 0.5;
    *n = normalize(vec3f(w.x * 0.022, 1.0, w.y * 0.022));
    return groundSurf(p);
  }
  *n = calcNormal(p, t);
  return primSurf(p, *n, id);
}

fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

fn heat(v: f32) -> vec3f {
  return clamp(vec3f(v * 3.0 - 1.5, 1.5 - abs(v * 3.0 - 1.5), 1.5 - v * 3.0), vec3f(0.0), vec3f(1.0));
}

@fragment fn fs(vin: VSOut) -> @location(0) vec4f {
  let ro = u.camPos.xyz;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * vin.ndc.x * tf * u.camRight.w + u.camUp.xyz * vin.ndc.y * tf);
  let hit = march(ro, rd, 1200.0, i32(u.misc.y), true, 1.0);

  if (u.misc.w > 0.5) {
    if (u.misc.w < 1.5) { return vec4f(heat(hit.steps / u.misc.y), 1.0); }
    if (u.misc.w > 2.5) { return vec4f(heat(evals / 600.0), 1.0); }
    let pc = ro + rd * min(hit.t, 400.0);
    let ci = cellOf(pc);
    var cnt = 0.0;
    if (ci >= 0) { cnt = f32(bandRange(u32(ci), pc.y).y); }
    return vec4f(heat(cnt / 64.0) * select(1.0, 0.4, hit.id == -2), 1.0);
  }

  var col: vec3f;
  if (hit.id == -2) {
    col = sky(rd);
  } else {
    let p = ro + rd * hit.t;
    var n = vec3f(0.0, 1.0, 0.0);
    let s = surfaceAt(p, rd, hit.id, hit.t, &n);
    let ao = calcAO(p, n);
    col = shade(p, n, rd, s, ao);

    let fres = s.refl * (0.2 + 0.8 * pow(1.0 - max(dot(-rd, n), 0.0), 5.0));
    if (u.gridDim.w > 0.5 && fres > 0.03) {
      let rr = reflect(rd, n);
      let h2 = march(p + n * 0.04, rr, 350.0, 64, false, 4.0);
      var rc: vec3f;
      if (h2.id == -2) { rc = sky(rr); }
      else {
        let p2 = p + n * 0.04 + rr * h2.t;
        var n2 = vec3f(0.0, 1.0, 0.0);
        let s2 = surfaceAt(p2, rr, h2.id, h2.t + hit.t, &n2);
        rc = shade(p2, n2, rr, s2, 1.0);
        rc = mix(rc, fogColor(rr), 1.0 - exp(-h2.t * u.res.z));
      }
      col = col * (1.0 - fres * 0.5) + rc * fres;
    }

    // selection highlight
    if (hit.id >= 0) {
      if (abs(mats[hit.id].e.w - u.gridDim.z) < 0.5) {
        let rim = pow(1.0 - abs(dot(n, -rd)), 3.0);
        let stripes = step(0.85, fract(p.y * 0.5 - time() * 0.8));
        col = col * 0.8 + vec3f(0.1, 0.8, 1.0) * (0.06 + rim * 0.5 + stripes * 0.15);
      }
    }

    // fog: distance + height
    let fd = u.res.z * (0.55 + 0.45 * exp(-max(p.y, 0.0) * 0.02));
    col = mix(col, fogColor(rd), 1.0 - exp(-hit.t * fd));
  }
  col += hit.glow * u.res.w;

  // brush cursor: analytic box overlay, dimmed where occluded by the scene
  if (u.curMin.w > 0.5) {
    let bmin = u.curMin.xyz; let bmax = u.curMax.xyz;
    let ird = 1.0 / select(rd, vec3f(1e-6), abs(rd) < vec3f(1e-6));
    let ta = (bmin - ro) * ird; let tb = (bmax - ro) * ird;
    let tn = min(ta, tb); let tf = max(ta, tb);
    let tN = max(max(tn.x, tn.y), max(tn.z, 0.0));
    let tF = min(tf.x, min(tf.y, tf.z));
    if (tF > tN) {
      let kind = u.curMax.w;
      var cc = vec3f(0.1, 0.9, 1.0);
      if (kind > 0.5 && kind < 1.5) { cc = vec3f(1.0, 0.15, 0.25); }
      if (kind > 1.5 && kind < 2.5) { cc = vec3f(1.0, 0.75, 0.1); }
      if (kind > 2.5) { cc = vec3f(0.6, 0.6, 0.7); }
      let occl = select(1.0, 0.3, tN > hit.t);
      // distance to the nearest box edge on the entry face
      let ph = ro + rd * tN;
      let q = min(ph - bmin, bmax - ph);
      let mn = min(q.x, min(q.y, q.z));
      let mxx = max(q.x, max(q.y, q.z));
      let mid = q.x + q.y + q.z - mn - mxx;
      let ew = 0.06 + tN * 0.0025;
      let edge = 1.0 - smoothstep(ew * 0.5, ew, mid);
      let thick = clamp((min(tF, hit.t) - tN) * 0.05, 0.0, 1.0);
      col = mix(col, cc, (0.05 + 0.1 * thick) * occl);
      col += cc * edge * 0.8 * occl;
    }
  }

  // rain streaks (screen space, two layers)
  if (u.misc.z > 0.5) {
    for (var l = 0; l < 2; l++) {
      let fl = f32(l);
      let sc = vec2f(160.0 + fl * 90.0, 1.2 + fl * 0.6);
      let sp = vec2f((vin.ndc.x + vin.ndc.y * 0.06) * sc.x, vin.ndc.y * sc.y + time() * (2.2 + fl));
      let cid = floor(sp.x);
      let r = hash11(cid * 1.37 + fl * 31.0);
      let ph = fract(sp.y + r * 7.0);
      let streak = smoothstep(0.0, 0.12, ph) * smoothstep(0.22, 0.12, ph) * step(0.7, r) * smoothstep(0.5, 0.1, abs(fract(sp.x) - 0.5));
      col += vec3f(0.5, 0.55, 0.7) * streak * (0.05 - fl * 0.02);
    }
  }

  col *= u.misc.x;
  col = aces(col);
  let vg = 1.0 - 0.25 * dot(vin.ndc * 0.7, vin.ndc * 0.7);
  col *= vg;
  col = pow(col, vec3f(1.0 / 2.2));
  col += (hash21(vin.pos.xy + vec2f(time() * 60.0, 0.0)) - 0.5) * 0.015;
  return vec4f(col, 1.0);
}

// 1-pixel pick pass: distance + normal of whatever is visible under the cursor
@fragment fn fsPick(vin: VSOut) -> @location(0) vec4f {
  let ro = u.camPos.xyz;
  let tf = u.camFwd.w;
  let nd = u.pick.xy;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * nd.x * tf * u.camRight.w + u.camUp.xyz * nd.y * tf);
  let h = march(ro, rd, 1200.0, i32(u.misc.y), false, 1.0);
  if (h.id == -2) { return vec4f(-1.0, 0.0, 0.0, 0.0); }
  var n = vec3f(0.0, 1.0, 0.0);
  if (h.id >= 0) { n = calcNormal(ro + rd * h.t, h.t); }
  return vec4f(h.t, n);
}
`;
