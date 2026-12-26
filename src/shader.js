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
  pick: vec4f,     // pick ray ndc.xy, actorCount, -
  player: vec4f,   // feet position xyz, visible
  player2: vec4f,  // facing yaw, walk phase, speed 0..1, light on
  gear: vec4f,     // player gear looks: head, body, arms, legs (0 = nothing)
  gear2: vec4f,    // weapon look, off-hand look, swing 0..1, class
  gearR: vec4f,    // rarity of head, body, arms, legs (-1 = empty)
  gearR2: vec4f,   // rarity of weapon, off-hand, neural, chassis
  deform: vec4f,   // crater count, simTime, floorY, -
  // appended by the renderer
  prevPos: vec4f,  // previous frame camera (for reprojection)
  prevFwd: vec4f,
  prevRight: vec4f,
  prevUp: vec4f,
  frame: vec4f,    // frame index, lighting quality 0..2, dynamic light count, history reset
  dlGrid: vec4f,   // 8x8 dynamic light grid: minX, minZ, invSpanX, invSpanZ
  crGrid: vec4f,   // 8x8 crater grid: minX, minZ, invSpanX, invSpanZ
};

struct Prim { a: vec4f, b: vec4f, c: vec4f };
struct Mat { d: vec4f, e: vec4f };
// a: center.xyz, type | b: half.xyz, round | c: cos, sin, boundRadius, op + glowing*8 + mat*16
// d: color.rgb, emit  | e: p0, p1, smoothK, lotId
// seg: a.xyz = A, b.xyz = B, b.w = radius
struct Light { p: vec4f, c: vec4f };

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> prims: array<Prim>;
@group(0) @binding(2) var<storage, read> cells: array<vec4u>;
@group(0) @binding(3) var<storage, read> primIdx: array<u32>;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<storage, read> lightIdx: array<u32>;
struct Actor { a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f, f: vec4f };
// a: feet xyz, type | b: yaw, phase, scale, hit flash | c: color rgb, emit | d: aux0, aux1, bound radius, bound center y
// e, f: per-type extras. props (type 8): a = center, e = orientation quaternion, f = half extents, material;
// d.x = shape, d.y = damage 0..1. Bursts (12 sparks, 13 debris): b.x seed, b.y age, d.x count, d.y speed,
// e.x height above floor, e.y particle size, e.z material. Smoke (10): d.z radius, c.w density, e.x self-glow.
// All dynamic data is packed as flat vec4f into binding 8 (direct 16-byte loads, no 96-byte struct copies):
//   0..959     : 160 Actors (6 vec4f each: +0 a, +1 b, +2 c, +3 d, +4 e, +5 f)
//   960..1055  : 48 dynamic lights (2 vec4f each: pos/rad, rgb/intensity)
//   1056..1151 : 48 craters (2 vec4f each: (cx,cy,cz,r), (birthTime,0,0,0))
//   1152..1311 : 160 compact SoA actor bounds (1 vec4f each: xyz=center, w=signed radius; 0=smoke, <0=non-shadow FX)
//   1312..1343 : 8x8 dynamic light 48-bit mask grid (32 vec4f = 64 x vec2u)
//   1344..1375 : 8x8 crater 48-bit mask grid (32 vec4f = 64 x vec2u)
@group(0) @binding(8) var<storage, read> dynBuf: array<vec4f>;
const DLIGHT_V4 = 960u;
const CRATER_V4 = 1056u;
const BOUNDS_V4 = 1152u;
const DLGRID_V4 = 1312u;
const CRGRID_V4 = 1344u;

fn loadActor(i: u32) -> Actor {
  let b = i * 6u;
  return Actor(dynBuf[b], dynBuf[b + 1u], dynBuf[b + 2u], dynBuf[b + 3u], dynBuf[b + 4u], dynBuf[b + 5u]);
}
fn actorBound(i: u32) -> vec4f { return dynBuf[BOUNDS_V4 + i]; }
fn dlightPos(k: u32) -> vec4f { return dynBuf[DLIGHT_V4 + k * 2u]; }
fn dlightCol(k: u32) -> vec4f { return dynBuf[DLIGHT_V4 + k * 2u + 1u]; }
fn crater(k: u32) -> vec4f { return dynBuf[CRATER_V4 + k * 2u]; }
fn craterAge(k: u32) -> f32 { return max(u.deform.y - dynBuf[CRATER_V4 + k * 2u + 1u].x, 0.0); }
fn gridMask(base: u32, g: vec4f, xz: vec2f) -> vec2u {
  if (g.z <= 0.0) { return vec2u(0u); }
  let fx = (xz.x - g.x) * g.z;
  let fz = (xz.y - g.y) * g.w;
  if (fx < 0.0 || fz < 0.0 || fx >= 8.0 || fz >= 8.0) { return vec2u(0u); }
  let cell = u32(fz) * 8u + u32(fx);
  let v = dynBuf[base + (cell >> 1u)];
  if ((cell & 1u) == 0u) { return vec2u(bitcast<u32>(v.x), bitcast<u32>(v.y)); }
  return vec2u(bitcast<u32>(v.z), bitcast<u32>(v.w));
}

@group(0) @binding(6) var<storage, read> cellMaxY: array<f32>; // fine cells, then macro cells
@group(0) @binding(7) var<storage, read> mats: array<Mat>;

const MACRO = 8;
const BAND = 8.0;   // vertical band height for prims, must match accel.js
const LBAND = 24.0; // vertical band height for static lights, must match accel.js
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
fn octEncode(n: vec3f) -> vec2f {
  let s = abs(n.x) + abs(n.y) + abs(n.z);
  var p = n.xy / max(s, 1e-6);
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sy = select(-1.0, 1.0, p.y >= 0.0);
    p = vec2f((1.0 - abs(p.y)) * sx, (1.0 - abs(p.x)) * sy);
  }
  return p;
}
fn octDecode(e: vec2f) -> vec3f {
  var v = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    let sx = select(-1.0, 1.0, v.x >= 0.0);
    let sy = select(-1.0, 1.0, v.y >= 0.0);
    v = vec3f((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy, v.z);
  }
  return normalize(v);
}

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

// ---- player: an analytic figure that moves every frame without touching the grid.
// Ray-sphere culled per ray; rotation-invariant sphere check runs before yaw rotation.
struct PRig { sR: vec3f, hR: vec3f, sL: vec3f, hL: vec3f, w: vec3f, side: vec3f, hipL: vec3f, ftL: vec3f, hipR: vec3f, ftR: vec3f, bulk: f32 };
var<private> pRayHit: bool = false;

fn playerLocal(p: vec3f) -> vec3f {
  let q = p - u.player.xyz;
  let c = cos(u.player2.x); let s = sin(u.player2.x);
  return vec3f(q.x * c - q.z * s, q.y, q.x * s + q.z * c); // +z = facing
}
fn playerDist(p: vec3f) -> f32 {
  if (!pRayHit) { return 1e9; }
  // rotation-invariant sphere check before rotating into player local space
  let bound = length(p - (u.player.xyz + vec3f(0.0, 0.95, 0.0))) - 1.6;
  if (bound > 0.3) { return bound; }
  return playerParts(playerLocal(p)).x;
}
fn rarCol(r: f32) -> vec3f {
  let i = i32(r + 0.5);
  if (i == 1) { return vec3f(0.29, 0.66, 1.0); }
  if (i == 2) { return vec3f(1.0, 0.82, 0.16); }
  if (i == 3) { return vec3f(1.0, 0.48, 0.1); }
  return vec3f(0.72, 0.77, 0.82);
}
fn classCol() -> vec3f {
  let c = i32(u.gear2.w + 0.5);
  if (c == 1) { return vec3f(0.02, 0.85, 0.91); }
  if (c == 2) { return vec3f(1.0, 0.82, 0.16); }
  return vec3f(1.0, 0.16, 0.43);
}
fn buildPlayerRig() -> PRig {
  let sp = u.player2.z;
  let sw = sin(u.player2.y) * 0.32 * sp;
  let gb = i32(u.gear.y + 0.5);
  var r: PRig;
  r.bulk = select(select(1.0, 0.95, gb == 5), 1.1, gb == 4);
  let ax = 0.27 * r.bulk; let lx = 0.1 * r.bulk;
  r.sR = vec3f(ax, 1.36, 0.0); r.sL = vec3f(-ax, 1.36, 0.0);
  r.hL = vec3f(-ax - 0.04, 0.86, -sw * 0.7);
  let wl = i32(u.gear2.x + 0.5);
  let k = clamp(u.gear2.z, 0.0, 1.0); // 1 right after an attack, falls to 0
  var hR = vec3f(ax + 0.04, 0.86, sw * 0.7);
  var w = normalize(vec3f(0.05, -0.55, 0.85));
  if (wl >= 6 && wl <= 8) {
    // guns: raised to aim while firing, muzzle down at rest
    let aim = smoothstep(0.0, 0.25, k);
    w = normalize(mix(vec3f(0.0, -0.85, 0.5), vec3f(-0.04, 0.0, 1.0), aim));
    hR = mix(hR, vec3f(ax * 0.6, 1.3, 0.5), aim);
  } else if (wl == 9 || wl == 10) {
    let aim = smoothstep(0.0, 0.25, k);
    hR = mix(hR, vec3f(ax * 0.8, 1.25, 0.45), aim);
  } else if (k > 0.0) {
    // blades: a sweep across the front, right to left
    let b = mix(-0.8, 1.6, k);
    let dir = normalize(vec3f(sin(b), -0.15, cos(b)));
    let wgt = smoothstep(0.0, 0.2, k);
    hR = mix(hR, r.sR + dir * 0.5, wgt);
    w = normalize(mix(w, dir, wgt));
  }
  r.hR = hR; r.w = w;
  r.side = normalize(cross(w, vec3f(0.0, 1.0, 0.0)) + vec3f(1e-4, 0.0, 0.0));
  r.hipL = vec3f(-lx, 0.92, 0.0); r.ftL = vec3f(-lx - 0.01, 0.08, sw);
  r.hipR = vec3f(lx, 0.92, 0.0); r.ftR = vec3f(lx + 0.01, 0.08, -sw);
  return r;
}
fn pmin(a: vec2f, d: f32, id: f32) -> vec2f { return select(a, vec2f(d, id), d < a.x); }
// (distance, part): 0 undersuit, 1 head gear, 2 body gear, 3 arm gear, 4 leg gear, 5 weapon, 6 off-hand, 7 pack
fn playerParts(q: vec3f) -> vec2f {
  let R = buildPlayerRig();
  let gh = i32(u.gear.x + 0.5); let gb = i32(u.gear.y + 0.5); let ga = i32(u.gear.z + 0.5); let gl = i32(u.gear.w + 0.5);
  let gw = i32(u.gear2.x + 0.5); let go = i32(u.gear2.y + 0.5);
  // the body
  var r = vec2f(sdSeg(q, vec3f(0.0, 1.0, 0.0), vec3f(0.0, 1.38, 0.0), 0.2 * R.bulk), 0.0);
  r = pmin(r, length(q - vec3f(0.0, 1.66, 0.02)) - 0.15, 0.0);
  let legGear = gl == 1 || gl == 3;
  let lr = select(0.075, select(0.085, 0.1, gl == 3), legGear);
  r = pmin(r, sdSeg(q, R.hipL, R.ftL, lr), select(0.0, 4.0, legGear));
  r = pmin(r, sdSeg(q, R.hipR, R.ftR, lr), select(0.0, 4.0, legGear));
  let ar = select(0.06, 0.072, ga == 4);
  r = pmin(r, sdSeg(q, R.sL, R.hL, ar), select(0.0, 3.0, ga == 4));
  r = pmin(r, sdSeg(q, R.sR, R.hR, ar), select(0.0, 3.0, ga == 4));
  r = pmin(r, sdBox(q - vec3f(0.0, 1.22, -0.23), vec3f(0.15, 0.17, 0.06), 0.02), 7.0);
  // head
  if (gh == 1) { r = pmin(r, sdBox(q - vec3f(0.0, 1.665, 0.1), vec3f(0.135, 0.03, 0.075), 0.015), 1.0); }
  else if (gh == 2) { r = pmin(r, max(length(q - vec3f(0.0, 1.68, 0.0)) - 0.185, 1.575 - q.y), 1.0); }
  else if (gh == 3) {
    r = pmin(r, sdBox(q - vec3f(0.0, 1.575, 0.12), vec3f(0.075, 0.045, 0.05), 0.02), 1.0);
    r = pmin(r, length(vec3f(abs(q.x), q.y, q.z) - vec3f(0.085, 1.56, 0.12)) - 0.04, 1.0);
  }
  else if (gh == 4) { r = pmin(r, length(vec2f(length(q.xz) - 0.168, q.y - 1.73)) - 0.022, 1.0); }
  else if (gh == 5) {
    r = pmin(r, max(length(q - vec3f(0.0, 1.69, -0.03)) - 0.2, q.z - 0.07), 1.0);
    r = pmin(r, sdBox(q - vec3f(0.0, 1.672, 0.145), vec3f(0.11, 0.02, 0.015), 0.008), 1.0);
  }
  // body
  if (gb == 1) {
    r = pmin(r, sdSeg(q, vec3f(0.0, 0.96, 0.0), vec3f(0.0, 1.4, 0.0), 0.218 * R.bulk), 2.0);
    r = pmin(r, sdSeg(q, vec3f(-0.12, 1.47, -0.02), vec3f(0.12, 1.47, -0.02), 0.05), 2.0);
  } else if (gb == 2) {
    r = pmin(r, sdSeg(q, vec3f(0.0, 0.98, 0.0), vec3f(0.0, 1.4, 0.0), 0.218), 2.0);
    r = pmin(r, max(sdSeg(q, vec3f(0.0, 0.4, -0.02), vec3f(0.0, 1.05, -0.02), 0.26 - (1.05 - clamp(q.y, 0.4, 1.05)) * -0.06), -q.z - 0.34), 2.0);
  } else if (gb == 3) {
    r = pmin(r, sdBox(q - vec3f(0.0, 1.2, 0.0), vec3f(0.19, 0.2, 0.19), 0.06), 2.0);
  } else if (gb == 4) {
    r = pmin(r, sdBox(q - vec3f(0.0, 1.21, 0.0), vec3f(0.22, 0.22, 0.21), 0.07), 2.0);
    r = pmin(r, sdBox(vec3f(abs(q.x), q.y, q.z) - vec3f(0.34, 1.45, 0.0), vec3f(0.11, 0.075, 0.13), 0.04), 2.0);
  } else if (gb == 5) {
    r = pmin(r, sdSeg(q, vec3f(0.0, 0.98, 0.0), vec3f(0.0, 1.39, 0.0), 0.205), 2.0);
  }
  // arms
  if (ga == 1) { r = pmin(r, min(length(q - R.hR), length(q - R.hL)) - 0.066, 3.0); }
  else if (ga == 2) { r = pmin(r, min(sdSeg(q, mix(R.sR, R.hR, 0.48), R.hR, 0.088), sdSeg(q, mix(R.sL, R.hL, 0.48), R.hL, 0.088)), 3.0); }
  else if (ga == 3) { r = pmin(r, min(sdSeg(q, mix(R.sR, R.hR, 0.5), R.hR, 0.067), sdSeg(q, mix(R.sL, R.hL, 0.5), R.hL, 0.067)), 3.0); }
  // legs
  let kL = mix(R.hipL, R.ftL, 0.5) + vec3f(0.0, 0.0, 0.03);
  let kR = mix(R.hipR, R.ftR, 0.5) + vec3f(0.0, 0.0, 0.03);
  if (gl == 2) { r = pmin(r, min(sdSeg(q, kL, R.ftL + vec3f(0.0, 0.08, 0.03), 0.088), sdSeg(q, kR, R.ftR + vec3f(0.0, 0.08, 0.03), 0.088)), 4.0); }
  else if (gl == 3) { r = pmin(r, min(length(q - kL), length(q - kR)) - 0.105, 4.0); }
  if (gl == 4 || gl == 3) {
    r = pmin(r, min(sdBox(q - R.ftL - vec3f(0.0, 0.0, 0.04), vec3f(0.07, 0.075, 0.12), 0.03), sdBox(q - R.ftR - vec3f(0.0, 0.0, 0.04), vec3f(0.07, 0.075, 0.12), 0.03)), 4.0);
  }
  // weapon (right hand)
  let H = R.hR; let w = R.w; let sd = R.side;
  if (gw == 1) { // mono-katana
    r = pmin(r, sdSeg(q, H + w * 0.1, H + w * 1.02, 0.016), 5.0);
    r = pmin(r, min(sdSeg(q, H + w * 0.08 - sd * 0.05, H + w * 0.08 + sd * 0.05, 0.018), sdSeg(q, H - w * 0.17, H + w * 0.07, 0.022)), 5.0);
  } else if (gw == 2) { // machete: broad
    r = pmin(r, sdSeg(q, H + w * 0.08, H + w * 0.68, 0.034), 5.0);
    r = pmin(r, sdSeg(q, H - w * 0.13, H + w * 0.07, 0.024), 5.0);
  } else if (gw == 3) { // shock baton
    r = pmin(r, sdSeg(q, H - w * 0.1, H + w * 0.62, 0.032), 5.0);
  } else if (gw == 4) { // thermal axe
    r = pmin(r, sdSeg(q, H - w * 0.15, H + w * 0.72, 0.024), 5.0);
    r = pmin(r, sdSeg(q, H + w * 0.66 - sd * 0.02, H + w * 0.6 + sd * 0.17, 0.075), 5.0);
  } else if (gw == 5) { // chain-blade
    r = pmin(r, sdSeg(q, H + w * 0.08, H + w * 0.9, 0.04), 5.0);
    r = pmin(r, sdSeg(q, H - w * 0.15, H + w * 0.07, 0.026), 5.0);
  } else if (gw == 6) { // heavy pistol
    r = pmin(r, sdSeg(q, H + w * 0.02, H + w * 0.27, 0.042), 5.0);
  } else if (gw == 7) { // smart SMG
    r = pmin(r, sdSeg(q, H - w * 0.05, H + w * 0.4, 0.05), 5.0);
    r = pmin(r, sdSeg(q, H + w * 0.12, H + w * 0.12 - vec3f(0.0, 0.14, 0.0), 0.026), 5.0);
  } else if (gw == 8) { // rail rifle
    r = pmin(r, sdSeg(q, H - w * 0.32, H + w * 0.78, 0.045), 5.0);
    r = pmin(r, sdSeg(q, H + w * 0.05 + vec3f(0.0, 0.07, 0.0), H + w * 0.3 + vec3f(0.0, 0.07, 0.0), 0.025), 5.0);
  } else if (gw == 9) { // cyberdeck on the forearm
    r = pmin(r, sdBox(q - mix(R.sR, R.hR, 0.72) - vec3f(0.035, 0.0, 0.0), vec3f(0.045, 0.1, 0.075), 0.012), 5.0);
  } else if (gw == 10) { // data lash: a live cable
    let tw = time() * 3.0;
    r = pmin(r, sdSeg(q, H, H + vec3f(0.06 * sin(tw), -0.72, 0.3 + 0.08 * sin(tw * 1.3)), 0.013), 5.0);
  }
  // off-hand (left)
  let L = R.hL;
  if (go == 1) { r = pmin(r, sdBox(q - L - vec3f(-0.07, 0.18, 0.1), vec3f(0.024, 0.36, 0.2), 0.02), 6.0); }
  else if (go == 2) { let c = q - L - vec3f(-0.07, 0.14, 0.04); r = pmin(r, sdCyl(c.yxz, 0.2, 0.018) - 0.006, 6.0); }
  else if (go == 3) { r = pmin(r, sdBox(q - L - vec3f(0.0, 0.1, 0.0), vec3f(0.04, 0.026, 0.05), 0.01), 6.0); }
  else if (go == 4) { r = pmin(r, sdBox(q - vec3f(0.0, 1.17, -0.29), vec3f(0.2, 0.24, 0.1), 0.03), 6.0); }
  else if (go == 5) { r = pmin(r, sdSeg(q, vec3f(-0.21, 1.43, 0.16), vec3f(0.19, 0.98, 0.17), 0.034), 6.0); }
  else if (go == 6) { r = pmin(r, length(q - vec3f(-0.45, 1.8 + 0.04 * sin(time() * 2.0), -0.06)) - 0.07, 6.0); }
  return r;
}

// a walking figure, feet at the origin facing +z; bulk widens torso and limbs
fn humanoid(q: vec3f, ph: f32, sp: f32, bulk: f32, coat: bool) -> f32 {
  let sw = sin(ph) * 0.32 * sp;
  var d = sdSeg(q, vec3f(0.0, 1.0, 0.0), vec3f(0.0, 1.38, 0.0), 0.21 * bulk);   // torso
  d = min(d, length(q - vec3f(0.0, 1.66, 0.02)) - 0.15);                          // head
  let lx = 0.1 * bulk; let ax = 0.27 * bulk;
  d = min(d, sdSeg(q, vec3f(-lx, 0.92, 0.0), vec3f(-lx - 0.01, 0.08, sw), 0.075 * bulk));    // legs
  d = min(d, sdSeg(q, vec3f(lx, 0.92, 0.0), vec3f(lx + 0.01, 0.08, -sw), 0.075 * bulk));
  d = min(d, sdSeg(q, vec3f(-ax, 1.36, 0.0), vec3f(-ax - 0.04, 0.86, -sw * 0.7), 0.06 * bulk)); // arms
  d = min(d, sdSeg(q, vec3f(ax, 1.36, 0.0), vec3f(ax + 0.04, 0.86, sw * 0.7), 0.06 * bulk));
  if (coat) {
    // long coat skirt and a backpack unit
    d = min(d, max(sdSeg(q, vec3f(0.0, 0.62, -0.02), vec3f(0.0, 1.05, -0.02), 0.25), -q.z - 0.3));
    d = min(d, sdBox(q - vec3f(0.0, 1.22, -0.24), vec3f(0.16, 0.18, 0.07), 0.02));
  }
  if (bulk > 1.3) {
    // brutes: armored shoulders
    d = min(d, sdBox(q - vec3f(-0.42, 1.42, 0.0), vec3f(0.16, 0.12, 0.18), 0.04));
    d = min(d, sdBox(q - vec3f(0.42, 1.42, 0.0), vec3f(0.16, 0.12, 0.18), 0.04));
  }
  return d;
}

// ---- dynamic actors: enemies, projectiles, effects, loot
fn qrot(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn actorLocal(p: vec3f, A: Actor) -> vec3f {
  let q = p - A.a.xyz;
  if (A.a.w > 7.5 && A.a.w < 8.5) { return qrot(vec4f(-A.e.xyz, A.e.w), q); }
  let c = cos(A.b.x); let s = sin(A.b.x);
  return vec3f(q.x * c - q.z * s, q.y, q.x * s + q.z * c) / A.b.z;
}
// ---- physics props (local frame centered on the body, half extents f.xyz)
fn propShape(q: vec3f, A: Actor) -> f32 {
  let h = A.f.xyz;
  let r = min(h.x, h.z);
  switch i32(A.d.x + 0.5) {
    case 1: { // barrel with two rolling hoops
      var d = sdCyl(q, r * 0.94, h.y - 0.02) - 0.02;
      return min(d, sdCyl(vec3f(q.x, abs(q.y) - h.y * 0.5, q.z), r, 0.03));
    }
    case 2: { // pressurized canister: body, shoulder, valve
      let d = sdCyl(q + vec3f(0.0, h.y * 0.12, 0.0), r * 0.92, h.y * 0.86) - 0.03;
      let sh = length(q - vec3f(0.0, h.y * 0.62, 0.0)) - r * 0.75;
      return min(min(d, sh), sdCyl(q - vec3f(0.0, h.y * 0.9, 0.0), r * 0.22, h.y * 0.1));
    }
    case 3: { return sdBox(q, h, 0.006); } // glass pane
    case 4: { // terminal: cabinet + tilted screen
      var d = sdBox(q + vec3f(0.0, h.y * 0.3, 0.0), vec3f(h.x, h.y * 0.7, h.z), 0.03);
      var sq = q - vec3f(0.0, h.y * 0.62, -h.z * 0.1);
      let c = cos(0.35); let s = sin(0.35);
      sq = vec3f(sq.x, sq.y * c - sq.z * s, sq.y * s + sq.z * c);
      return min(d, sdBox(sq, vec3f(h.x * 0.92, h.y * 0.36, 0.05), 0.02));
    }
    case 5: { // urn: lathed profile
      let t = q.y / h.y;
      let rr = r * (0.42 + 0.55 * exp(-((t + 0.15) * 1.7) * ((t + 0.15) * 1.7)) + 0.18 * smoothstep(0.75, 1.0, t));
      return max((length(q.xz) - rr) * 0.7, abs(q.y) - h.y);
    }
    case 6: { // paper lantern + cap
      let d = (length(q / h) - 1.0) * min(h.x, min(h.y, h.z));
      return min(d, sdCyl(q - vec3f(0.0, h.y, 0.0), r * 0.35, 0.04));
    }
    case 7: { // hand cart: open tub on two wheels
      var d = sdBox(q - vec3f(0.0, h.y * 0.2, 0.0), vec3f(h.x, h.y * 0.5, h.z), 0.03);
      d = max(d, -sdBox(q - vec3f(0.0, h.y * 0.55, 0.0), vec3f(h.x - 0.07, h.y * 0.5, h.z - 0.07), 0.0));
      let w = vec3f(q.x - h.x * 0.35, q.y + h.y * 0.6, abs(q.z) - h.z * 0.95);
      d = min(d, sdCyl(w.xzy, h.y * 0.38, 0.05) - 0.01);
      return min(d, sdSeg(q, vec3f(-h.x, h.y * 0.5, -h.z * 0.6), vec3f(-h.x - 0.45, h.y * 0.75, -h.z * 0.6), 0.03));
    }
    case 8: { // debris chunk: a box with one beveled corner
      return max(sdBox(q, h, 0.01), dot(q, vec3f(0.62, 0.62, 0.48)) - min(h.x, min(h.y, h.z)) * 0.9);
    }
    case 9: { return sdPrism(q, h); } // shard
    case 10: { // vitrine: pedestal, glass shell, glowing artifact
      var d = sdBox(q + vec3f(0.0, h.y * 0.6, 0.0), vec3f(h.x, h.y * 0.4, h.z), 0.02);
      d = min(d, abs(sdBox(q - vec3f(0.0, h.y * 0.4, 0.0), vec3f(h.x * 0.94, h.y * 0.6, h.z * 0.94), 0.0)) - 0.012);
      return min(d, length(q - vec3f(0.0, h.y * 0.12, 0.0)) - min(h.x, h.z) * 0.22);
    }
    case 11: { // candelabra
      var d = sdCyl(q + vec3f(0.0, h.y * 0.95, 0.0), h.x * 0.8, h.y * 0.05);
      d = min(d, sdCyl(q, 0.035, h.y * 0.6));
      d = min(d, sdSeg(q, vec3f(-h.x * 0.75, h.y * 0.55, 0.0), vec3f(h.x * 0.75, h.y * 0.55, 0.0), 0.025));
      let cq = vec3f(abs(abs(q.x) - h.x * 0.375) - h.x * 0.375, q.y - h.y * 0.7, q.z);
      d = min(d, sdCyl(cq, 0.04, h.y * 0.14));
      return min(d, length((cq - vec3f(0.0, h.y * 0.2, 0.0)) / vec3f(0.03, 0.07, 0.03)) * 0.03 - 0.03);
    }
    default: { return sdBox(q, h, 0.025); } // crate
  }
}
// flame tongue in unit space (scaled by b.z), licking upward
fn flameShape(q: vec3f, A: Actor) -> f32 {
  let t = time() * 9.0 + A.b.y * 6.0;
  let w = q + vec3f(0.07 * sin(q.y * 7.0 - t), 0.0, 0.07 * cos(q.y * 6.0 - t * 1.3)) * q.y;
  let a = (length((w - vec3f(0.0, 0.32, 0.0)) / vec3f(0.26, 0.42, 0.26)) - 1.0) * 0.22;
  let b = (length((w - vec3f(0.06 * sin(t * 0.7), 0.75 + 0.08 * sin(t), 0.0)) / vec3f(0.12, 0.26, 0.12)) - 1.0) * 0.1;
  return min(a, b);
}
// ballistic particle bursts: sparks (12) and debris / shards / embers (13), all analytic in time
fn burstShape(q: vec3f, A: Actor, sparks: bool) -> f32 {
  var d = 1e9;
  let n = i32(A.d.x + 0.5);
  let t = A.b.y;
  let sd = A.b.x;
  let oy = A.e.x;
  let sz = A.e.y;
  for (var k = 0; k < n; k++) {
    let fk = f32(k);
    let h1 = hash11(sd + fk * 7.13); let h2 = hash11(sd * 1.7 + fk * 3.71); let h3 = hash11(sd * 2.3 + fk * 1.97);
    let az = h1 * 6.2832; let el = 0.15 + h2 * 1.15;
    let ce = cos(el);
    let v0 = vec3f(cos(az) * ce, sin(el), sin(az) * ce) * A.d.y * (0.45 + 0.55 * h3);
    // land on the floor and stop
    let tl = (v0.y + sqrt(v0.y * v0.y + 19.6 * oy)) / 9.8;
    let tt = min(t, tl);
    var pos = v0 * tt + vec3f(0.0, -4.9 * tt * tt, 0.0);
    if (sparks) {
      if (t > tl) { continue; }
      let vel = v0 + vec3f(0.0, -9.8 * tt, 0.0);
      d = min(d, sdSeg(q, pos, pos - vel * 0.03, sz));
    } else {
      pos.y = max(pos.y, -oy + sz * 0.6);
      var c = q - pos;
      let thr = d + sz * 1.7;
      if (thr > 0.0 && dot(c, c) > thr * thr) { continue; }
      let sp = (tt * 9.0 + h1 * 6.0) * (0.5 + h3);
      let cs = cos(sp); let sn = sin(sp);
      c = vec3f(c.x * cs - c.y * sn, c.x * sn + c.y * cs, c.z);
      c = vec3f(c.x, c.y * cs - c.z * sn, c.y * sn + c.z * cs);
      let s3 = sz * vec3f(0.6 + h2, 0.35 + 0.4 * h3, 0.5 + h1 * 0.8);
      d = min(d, sdBox(c, s3, 0.0));
    }
  }
  return d;
}
fn actorShape(q: vec3f, A: Actor) -> f32 {
  let ty = i32(A.a.w + 0.5);
  let ph = A.b.y;
  if (ty == 8) { return propShape(q, A); }
  if (ty == 9) { return flameShape(q, A); }
  if (ty == 11) {
    // fireball: churning sphere of radius d.x
    let r = A.d.x;
    let t = time() * 4.0;
    let n = sin(q.x * 5.0 + t) * sin(q.y * 4.0 - t * 1.3) * sin(q.z * 5.0 + t * 0.7);
    return (length(q) - r * (0.92 + 0.12 * n)) * 0.8;
  }
  if (ty == 12) { return burstShape(q, A, true); }
  if (ty == 13) { return burstShape(q, A, false); }
  if (ty == 0) { return humanoid(q, ph, A.d.y, A.d.x, false); }
  if (ty == 3) { return humanoid(q, ph, A.d.y, 1.7, false); }
  if (ty == 1) {
    // drone: hovering core, ring, eye
    let h = 1.5 + 0.12 * sin(ph * 2.0);
    let c = q - vec3f(0.0, h, 0.0);
    var d = length(c) - 0.3;
    let ring = vec2f(length(c.xz) - 0.55, c.y);
    d = min(d, length(ring) - 0.05);
    d = min(d, sdSeg(c, vec3f(0.0, -0.3, 0.0), vec3f(0.0, -0.55, 0.0), 0.04));
    return d;
  }
  if (ty == 2) {
    // crawler: low body, six skittering legs
    let b = q - vec3f(0.0, 0.42, 0.0);
    var d = (length(b / vec3f(0.42, 0.26, 0.62)) - 1.0) * 0.26;
    d = min(d, length(b - vec3f(0.0, 0.05, 0.6)) - 0.17);
    for (var k = 0; k < 3; k++) {
      let z = -0.35 + f32(k) * 0.35;
      let lift = 0.12 * max(sin(ph * 2.0 + f32(k) * 2.1), 0.0);
      d = min(d, sdSeg(q, vec3f(0.3, 0.45, z), vec3f(0.75, 0.05 + lift, z + 0.15), 0.045));
      d = min(d, sdSeg(q, vec3f(-0.3, 0.45, z), vec3f(-0.75, 0.05 + 0.12 * max(sin(ph * 2.0 + f32(k) * 2.1 + 3.1), 0.0), z + 0.15), 0.045));
    }
    return d;
  }
  if (ty == 4) { return length(q - vec3f(0.0, 1.1, 0.0)) - 0.18; }
  if (ty == 5) {
    // ring on the floor (nova) or a slashing arc (aux1 < 1 = fraction of the circle, centered on +z)
    let r = A.d.x;
    let t = vec2f(length(q.xz) - r, q.y - 0.9 * step(A.d.y, 0.99) - 0.12);
    var d = length(t) - 0.07;
    if (A.d.y < 0.99) {
      let ang = abs(atan2(q.x, q.z));
      d = max(d, (ang - A.d.y * 3.14159) * r);
    }
    return d;
  }
  if (ty == 6) {
    // loot on the floor
    let c = q - vec3f(0.0, 0.32 + 0.06 * sin(ph), 0.0);
    return sdBox(c, vec3f(0.22, 0.12, 0.16), 0.03);
  }
  // 7: credit chip
  return sdBox(q - vec3f(0.0, 0.08, 0.0), vec3f(0.12, 0.03, 0.12), 0.02);
}
fn actorCount() -> u32 { return u32(u.pick.z + 0.5); }

// actors whose bounding sphere the current ray crosses (set at the start of each march)
const MAX_CAND = 16u;
var<private> cand: array<u32, 16>;
var<private> candN: u32 = 0u;

// carving via the 8x8 crater bitmask grid: O(1) lookup, no ray-list cap, works for AO/normals too
fn carve(p: vec3f, d: f32) -> f32 {
  let m = gridMask(CRGRID_V4, u.crGrid, p.xz);
  if ((m.x | m.y) == 0u) { return d; }
  var r = d;
  for (var w = 0u; w < 2u; w++) {
    var bits = select(m.x, m.y, w == 1u);
    let base = w * 32u;
    while (bits != 0u) {
      let k = countTrailingZeros(bits) + base;
      bits &= bits - 1u;
      let c = crater(k);
      r = max(r, c.w - length(p - c.xyz));
    }
  }
  return r;
}

fn applyCraterShade(p: vec3f, k: u32, s: ptr<function, Surf>) {
  let c = crater(k);
  let fy = c.y - c.w * 0.55;
  let open = c.w * 0.835; // radius of the hole at floor level
  let dd = length(p.xz - c.xz);
  if (dd > open * 1.9 || p.y > fy + 0.6) { return; }
  let inBowl = p.y < fy - 0.01;
  let burn = (1.0 - smoothstep(open * 0.7, open * 1.85, dd)) * (0.7 + 0.3 * noise2(p.xz * 6.0));
  (*s).alb *= 1.0 - 0.78 * burn;
  (*s).refl *= 1.0 - burn;
  (*s).rough = mix((*s).rough, 0.92, burn);
  (*s).spec *= 1.0 - 0.6 * burn;
  let lip = 1.0 - smoothstep(0.0, c.w * 0.18, abs(dd - open * 1.04));
  if (!inBowl && lip > 0.0) { (*s).alb = mix((*s).alb, vec3f(0.13, 0.12, 0.115) * (0.6 + 0.8 * noise2(p.xz * 9.0)), lip * 0.5); }
  if (inBowl) {
    // broken rubble: darker toward the bottom, with molten cracks while it's fresh
    let g = noise2(p.xz * 4.0 + vec2f(f32(k) * 3.1, p.y));
    let depth = clamp((fy - p.y) / (c.w * 0.45), 0.0, 1.0);
    (*s).alb = mix(vec3f(0.07, 0.065, 0.06), vec3f(0.012, 0.011, 0.01), sqrt(depth)) * (0.7 + 0.6 * g);
    (*s).rough = 0.95; (*s).refl = 0.0; (*s).metal = 0.0; (*s).spec = 0.3;
    let age = craterAge(k);
    let line = 1.0 - smoothstep(0.0, 0.035, abs(noise2(p.xz * 2.2 + vec2f(f32(k) * 7.3)) - 0.5));
    let crack = line * smoothstep(0.35, 0.9, depth);
    (*s).alb *= 1.0 - 0.6 * line;
    (*s).emit += vec3f(1.6, 0.42, 0.08) * crack * exp(-age * 0.5) * 3.0;
  }
}
// scorch, rubble and (for fresh ones) glowing cracks around craters, via the 8x8 crater grid
fn craterShade(p: vec3f, s: ptr<function, Surf>) {
  if (p.y > u.deform.z + 0.65) { return; }
  let m = gridMask(CRGRID_V4, u.crGrid, p.xz);
  for (var w = 0u; w < 2u; w++) {
    var bits = select(m.x, m.y, w == 1u);
    let base = w * 32u;
    while (bits != 0u) {
      let k = countTrailingZeros(bits) + base;
      bits &= bits - 1u;
      applyCraterShade(p, k, s);
    }
  }
}

fn gatherActors(ro: vec3f, rd: vec3f, tmax: f32, shadowOnly: bool) {
  candN = 0u;
  pRayHit = false;
  if (u.player.w > 0.5) {
    let oc = ro - (u.player.xyz + vec3f(0.0, 0.95, 0.0));
    let b = dot(oc, rd);
    let disc = b * b - (dot(oc, oc) - 1.6 * 1.6);
    if (disc > 0.0) {
      let sq = sqrt(disc);
      pRayHit = (-b + sq >= 0.0 && -b - sq <= tmax);
    }
  }
  let n = actorCount();
  for (var i = 0u; i < n; i++) {
    let bnd = actorBound(i);
    // 0 = smoke; negative = non-shadow-casting FX (flames, sparks, bolts, rings, loot)
    if (bnd.w == 0.0 || (shadowOnly && bnd.w < 0.0)) { continue; }
    let rad = abs(bnd.w);
    let oc = ro - bnd.xyz;
    let b = dot(oc, rd);
    let disc = b * b - (dot(oc, oc) - rad * rad);
    if (disc <= 0.0) { continue; }
    let sq = sqrt(disc);
    if (-b + sq < 0.0 || -b - sq > tmax) { continue; }
    cand[candN] = i;
    candN++;
    if (candN >= MAX_CAND) { break; }
  }
}
// nearest dynamic thing: (distance, id) with id -3 = player, -100 - i = actor i
fn dynDist(p: vec3f) -> vec2f {
  var best = vec2f(playerDist(p), -3.0);
  for (var k = 0u; k < candN; k++) {
    let i = cand[k];
    let bnd = actorBound(i);
    let rad = abs(bnd.w);
    let lb = length(p - bnd.xyz) - rad;
    if (lb > best.x) { continue; }
    if (lb > 0.4) { best = vec2f(lb, -100.0 - f32(i)); continue; }
    let A = loadActor(i);
    let d = actorShape(actorLocal(p, A), A) * A.b.z;
    if (d < best.x) { best = vec2f(d, -100.0 - f32(i)); }
  }
  return best;
}
fn actorSurf(p: vec3f, i: u32) -> Surf {
  let A = loadActor(i);
  let q = actorLocal(p, A);
  let ty = i32(A.a.w + 0.5);
  let col = A.c.rgb; let em = A.c.w;
  var s = Surf(mix(vec3f(0.05, 0.05, 0.06), col * 0.25, 0.35), vec3f(0.0), 0.0, 0.5, 0.4, 0.55);
  if (ty == 8) { return propSurf(q, A); }
  if (ty == 9) {
    let k = clamp(q.y / 1.05, 0.0, 1.0);
    s = Surf(vec3f(0.0), mix(vec3f(1.0, 0.7, 0.3) * 1.3, col, smoothstep(0.0, 0.55, k)) * em * (1.0 - k * 0.7), 0.0, 0.0, 1.0, 0.0);
    return s;
  }
  if (ty == 11) {
    let k = clamp(length(q) / max(A.d.x, 0.01), 0.0, 1.0);
    s = Surf(vec3f(0.02), mix(vec3f(1.0, 0.72, 0.35) * 1.2, col, smoothstep(0.2, 0.9, k)) * em, 0.0, 0.0, 1.0, 0.0);
    return s;
  }
  if (ty == 12) { s = Surf(vec3f(0.0), col * em, 0.0, 0.0, 1.0, 0.0); return s; }
  if (ty == 13) {
    let m = i32(A.e.z + 0.5);
    s = Surf(col, col * em, 0.0, 0.4, 0.7, 0.0);
    if (m == 1) { s.metal = 0.7; s.rough = 0.4; }
    if (m == 2) { s.alb = col * 0.3; s.refl = 0.9; s.rough = 0.05; s.spec = 1.0; }
    if (m == 5) { s.rough = 0.35; s.spec = 0.6; }
    return s;
  }
  if (ty == 0 || ty == 3) {
    if (q.y > 1.58 && q.y < 1.7 && q.z > 0.04) { s.emit = col * em; }
    if (abs(q.x) < 0.04 && q.z > 0.1 && q.y > 0.9 && q.y < 1.4) { s.emit = col * em * 0.7; }
    if (ty == 3 && q.y > 1.48 && abs(q.x) > 0.3) { s.emit = col * em * 0.6; }
  } else if (ty == 1) {
    let h = 1.5 + 0.12 * sin(A.b.y * 2.0);
    let c = q - vec3f(0.0, h, 0.0);
    if (length(c.xz) > 0.45 || (c.z > 0.2 && abs(c.y) < 0.12)) { s.emit = col * em; }
  } else if (ty == 2) {
    if (q.z > 0.6 || (abs(q.x) < 0.05 && q.y > 0.6)) { s.emit = col * em; }
  } else {
    s.emit = col * em; s.alb = col * 0.2;
  }
  s.emit += vec3f(1.0, 0.95, 0.9) * A.b.w * 3.0; // hit flash
  return s;
}
// materials (f.w): 0 wood, 1 metal, 2 glass, 3 hazard, 4 toxic, 5 ceramic, 6 paper, 7 electronics, 8 brass
fn propSurf(q: vec3f, A: Actor) -> Surf {
  let h = A.f.xyz;
  let col = A.c.rgb;
  let em = A.c.w;
  let dmg = A.d.y;
  let mat = i32(A.f.w + 0.5);
  let sh = i32(A.d.x + 0.5);
  var s = Surf(col, vec3f(0.0), 0.0, 0.35, 0.7, 0.0);
  let gn = noise2(q.xz * 9.0 + q.y * 3.0);
  if (mat == 0) {
    // planks with a darker frame
    let e = h - abs(q);
    let frame = select(0.0, 1.0, (select(0.0, 1.0, e.x < 0.07) + select(0.0, 1.0, e.y < 0.07) + select(0.0, 1.0, e.z < 0.07)) >= 2.0);
    let plank = step(0.9, fract(q.y * 4.5 + 0.5));
    s.alb = col * (0.75 + 0.35 * noise2(vec2f(q.x + q.z, q.y * 0.3) * vec2f(3.0, 40.0))) * (1.0 - 0.35 * frame) * (1.0 - 0.45 * plank);
    s.rough = 0.75;
    if (sh == 7 && q.y < -h.y * 0.25) { s.alb = vec3f(0.06); s.metal = 0.6; s.rough = 0.45; }
  } else if (mat == 1) {
    let rib = 0.5 + 0.5 * cos((q.x + q.z) * 40.0);
    s.alb = col * (0.8 + 0.2 * rib) * (0.85 + 0.3 * gn);
    s.metal = 0.6; s.rough = 0.38 + 0.2 * gn;
    if (sh == 1 && abs(abs(q.y) - h.y * 0.5) < 0.04) { s.rough = 0.25; s.alb = col * 1.3; }
  } else if (mat == 2) {
    s = Surf(vec3f(0.02, 0.03, 0.035), vec3f(0.0), 1.0, 1.0, 0.03, 0.0);
    if (sh == 10 && q.y < -h.y * 0.2) { s = Surf(vec3f(0.05, 0.05, 0.06), vec3f(0.0), 0.0, 0.5, 0.35, 0.7); }
    if (sh == 10 && length(q - vec3f(0.0, h.y * 0.12, 0.0)) < min(h.x, h.z) * 0.26) { s.emit = col * em; s.refl = 0.0; }
  } else if (mat == 3) {
    // explosive canister: red body, hazard band, white shoulder, a warning light
    s.alb = vec3f(0.55, 0.06, 0.04); s.rough = 0.35; s.spec = 0.6;
    let band = abs(q.y + h.y * 0.05) < h.y * 0.18;
    if (band) { s.alb = select(vec3f(0.02), vec3f(0.9, 0.65, 0.05), fract((q.y + atan2(q.x, q.z) * 0.3) * 4.0) > 0.5); }
    if (q.y > h.y * 0.5) { s.alb = vec3f(0.7); }
    if (q.y > h.y * 0.82) { s.alb = vec3f(0.08); s.metal = 0.8; s.emit = vec3f(1.0, 0.1, 0.05) * em; }
  } else if (mat == 4) {
    // toxic drum: dark green, a glowing seep band and lid
    s.alb = col * (0.7 + 0.4 * gn); s.metal = 0.4; s.rough = 0.5;
    if (abs(q.y - h.y * 0.15) < 0.05 || q.y > h.y - 0.03) { s.emit = vec3f(0.45, 1.0, 0.2) * em * (0.7 + 0.3 * sin(time() * 3.0 + q.x * 8.0)); }
  } else if (mat == 5) {
    // glazed ceramic with painted bands
    let band = step(0.82, fract(q.y / h.y * 2.5 + 0.2));
    s.alb = mix(col, vec3f(0.85, 0.75, 0.5), band * 0.8);
    s.rough = 0.28; s.spec = 0.7;
  } else if (mat == 6) {
    // paper lantern: glowing, with ribs
    let rib = step(0.85, fract(q.y / h.y * 3.0));
    s.alb = col * 0.4;
    s.emit = col * em * (1.0 - 0.7 * rib) * (0.9 + 0.1 * sin(time() * 7.0 + A.b.y));
    s.rough = 0.9;
  } else if (mat == 7) {
    // terminal: dark cabinet, a screen of scrolling text
    s.alb = vec3f(0.05, 0.055, 0.065); s.metal = 0.5; s.rough = 0.4;
    if (q.y > h.y * 0.3 && q.z > -h.z * 0.1 && abs(q.x) < h.x * 0.8) {
      let row = floor(q.y * 30.0);
      let txt = step(0.45, hash21(vec2f(floor(q.x * 22.0), row - floor(time() * 4.0)))) * step(0.3, fract(q.y * 30.0));
      let dead = step(0.6, dmg) * step(0.5, hash11(floor(time() * 12.0)));
      s.emit = col * em * (0.25 + 0.75 * txt) * (1.0 - dead);
      s.alb = vec3f(0.01); s.refl = 0.4; s.rough = 0.08;
    }
  } else if (mat == 8) {
    // brass candelabra, white wax, flames
    s.alb = vec3f(0.75, 0.55, 0.25); s.metal = 1.0; s.rough = 0.3;
    let cq = vec3f(abs(abs(q.x) - h.x * 0.375) - h.x * 0.375, q.y - h.y * 0.7, q.z);
    if (abs(cq.y) < h.y * 0.15 && length(cq.xz) < 0.05) { s.alb = vec3f(0.85, 0.82, 0.75); s.metal = 0.0; s.rough = 0.6; }
    if (cq.y > h.y * 0.14) { s.emit = vec3f(1.0, 0.6, 0.2) * em; s.alb = vec3f(0.0); }
  }
  // damage: scorch and grime
  if (dmg > 0.01) {
    let sc = smoothstep(0.3, 0.8, noise2(q.xy * 6.0 + q.z * 4.0) + dmg * 0.6);
    s.alb *= 1.0 - 0.7 * sc * dmg;
    s.refl *= 1.0 - dmg;
  }
  s.emit += mix(s.alb, vec3f(1.0, 0.95, 0.9), 0.5) * A.b.w * 0.8;
  return s;
}
fn playerSurf(p: vec3f, n: vec3f) -> Surf {
  let q = playerLocal(p);
  let part = i32(playerParts(q).y + 0.5);
  let cc = classCol();
  var s = Surf(vec3f(0.05, 0.05, 0.065), vec3f(0.0), 0.0, 0.6, 0.35, 0.3);
  let R = buildPlayerRig();
  if (part == 0) {
    // undersuit: class-colored visor slit and neon piping
    if (q.y > 1.6 && q.y < 1.7 && q.z > 0.04 && i32(u.gear.x + 0.5) == 0) { s.emit = cc * 1.8; s.alb = vec3f(0.0); }
    if (abs(q.x) > 0.06 && abs(q.x) < 0.09 && q.z > 0.1 && q.y > 0.95 && q.y < 1.4) { s.emit = cc * 1.4; }
    return s;
  }
  if (part == 7) {
    if (q.z < -0.27 && abs(q.y - 1.22) < 0.03) { s.emit = cc * 1.6; }
    return s;
  }
  var rr = -1.0; var look = 0;
  if (part == 1) { rr = u.gearR.x; look = i32(u.gear.x + 0.5); }
  else if (part == 2) { rr = u.gearR.y; look = i32(u.gear.y + 0.5); }
  else if (part == 3) { rr = u.gearR.z; look = i32(u.gear.z + 0.5); }
  else if (part == 4) { rr = u.gearR.w; look = i32(u.gear.w + 0.5); }
  else if (part == 5) { rr = u.gearR2.x; look = i32(u.gear2.x + 0.5); }
  else { rr = u.gearR2.y; look = i32(u.gear2.y + 0.5); }
  let rc = rarCol(rr);
  let glow = 0.6 + rr * 0.45; // rarer gear burns brighter
  // armor shells: dark tinted plastics / metals with rarity-colored trim
  s = Surf(mix(vec3f(0.07, 0.075, 0.09), rc * 0.22, 0.35), vec3f(0.0), 0.0, 0.65, 0.4, 0.25);
  if (part == 1) {
    if (look == 1 || look == 5) { if (q.z > 0.12 && abs(q.y - 1.668) < 0.026) { s.emit = rc * 2.2 * glow; s.alb = vec3f(0.0); s.rough = 0.1; } }
    if (look == 2) { s.metal = 0.7; s.rough = 0.28; if (q.z > 0.12 && abs(q.y - 1.65) < 0.018) { s.emit = rc * 2.0 * glow; } }
    if (look == 3) { if (length(vec3f(abs(q.x), q.y, q.z) - vec3f(0.085, 1.56, 0.16)) < 0.03) { s.emit = rc * 1.4 * glow; } }
    if (look == 4) { s.emit = rc * 1.8 * glow; s.alb = rc * 0.3; }
  } else if (part == 2) {
    if (look == 1 || look == 2) { s.alb = mix(vec3f(0.06, 0.05, 0.06), rc * 0.15, 0.25); s.rough = 0.42; s.spec = 0.7; } // leathers
    if (look == 3) { s.alb = vec3f(0.2, 0.21, 0.22); s.rough = 0.45; }
    if (look == 4) { s.alb = vec3f(0.26, 0.27, 0.3); s.metal = 0.85; s.rough = 0.28; }
    if (look == 5) { s.alb = vec3f(0.02, 0.02, 0.025); s.rough = 0.25; }
    // trim: coat lapels, plate seams, suit circuitry
    let lapel = abs(abs(q.x) - 0.075) < 0.012 && q.z > 0.08 && look <= 2;
    let seam = abs(fract(q.y * 7.0) - 0.5) < 0.04 && (look == 3 || look == 4);
    if (lapel || seam) { s.emit = rc * 1.5 * glow; }
    // stealth suit: a faint diagonal circuit on the chest
    if (look == 5 && abs(fract(q.y * 2.5 + abs(q.x) * 3.0) - 0.5) < 0.018 && q.z > 0.0 && q.y > 1.0) { s.emit = rc * 0.9 * glow; }
  } else if (part == 3 || part == 4) {
    s.metal = select(0.3, 0.75, look == 2 || (part == 4 && look == 3));
    s.rough = 0.35;
    let band = abs(fract(q.y * 9.0) - 0.5) < 0.05;
    if ((part == 3 && look == 3 && band) || (part == 4 && look == 3 && abs(q.y - 0.5) < 0.03)) { s.emit = rc * 1.6 * glow; }
    if (part == 3 && look == 2 && abs(q.y - 0.95) < 0.02) { s.emit = rc * 1.4 * glow; }
    if (part == 4 && look == 2 && abs(fract(q.y * 6.0) - 0.5) < 0.05) { s.emit = rc * 1.2 * glow; }
  } else if (part == 5) {
    let along = dot(q - R.hR, R.w);
    if (look <= 5) {
      // blades: polished steel, hilt wrap, glowing edge on the good stuff
      s = Surf(vec3f(0.62, 0.64, 0.68), vec3f(0.0), 0.15, 1.0, 0.16, 0.9);
      if (along < 0.08) { s = Surf(vec3f(0.05, 0.04, 0.04), vec3f(0.0), 0.0, 0.5, 0.6, 0.0); }
      else if (look == 1 || look == 5) { s.emit = rc * (0.35 + 0.5 * glow) * smoothstep(0.1, 1.0, along); }
      if (look == 3 && along > 0.45) { s.emit = vec3f(0.4, 0.8, 1.6) * (1.0 + 2.0 * clamp(u.gear2.z, 0.0, 1.0)); }
      if (look == 4 && along > 0.5) { s.emit = vec3f(1.6, 0.45, 0.1) * glow; s.alb = vec3f(0.3, 0.1, 0.05); }
    } else if (look <= 8) {
      s = Surf(vec3f(0.07, 0.07, 0.08), vec3f(0.0), 0.0, 0.8, 0.3, 0.8);
      if (along > 0.05 && along < 0.6 && q.y > R.hR.y + 0.025 + along * R.w.y) { s.emit = rc * 1.2 * glow; }
      if ((along > 0.25 && look == 6) || (along > 0.37 && look == 7) || (along > 0.74 && look == 8)) { s.emit = vec3f(1.6, 1.1, 0.5) * clamp(u.gear2.z * 2.0, 0.0, 2.0); }
    } else {
      s = Surf(vec3f(0.06, 0.06, 0.07), rc * 1.4 * glow, 0.0, 0.6, 0.3, 0.4);
      if (look == 9) { s.emit = select(vec3f(0.0), vec3f(0.2, 1.4, 1.2) * glow, abs(q.x - R.hR.x - 0.08) < 0.02); }
    }
  } else {
    s.rough = 0.35;
    if (look == 1 || look == 2) { s.alb = vec3f(0.1, 0.11, 0.13); s.metal = 0.6; if (abs(q.y - R.hL.y - 0.3) < 0.03 || (look == 2 && length(q - R.hL - vec3f(-0.09, 0.14, 0.04)) < 0.06)) { s.emit = rc * 1.6 * glow; } }
    if (look == 3 || look == 4) { if (abs(fract(q.y * 10.0) - 0.5) < 0.08) { s.emit = rc * 1.3 * glow; } }
    if (look == 5) { s.alb = vec3f(0.18, 0.14, 0.08); s.metal = 0.7; }
    if (look == 6) { s.emit = rc * 3.0 * glow; s.alb = vec3f(0.0); }
  }
  return s;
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

// (start, count) of the static light list for the vertical light band containing height y
fn lightRange(ci: u32, y: f32) -> vec2u {
  let c = cells[ci];
  if (c.w == 0u) { return vec2u(0u); }
  let b = u32(max(floor(y / LBAND), 0.0));
  if (b >= c.w) { return vec2u(0u); }
  let o = c.z + 2u * b;
  return vec2u(lightIdx[o], lightIdx[o + 1u]);
}

// scalar distance-only band evaluation (for shadow rays, normals, AO): no id/glow tracking
fn mapBandDist(p: vec3f, br: vec2u) -> f32 {
  var d = 1e9;
  let end = br.x + br.y;
  for (var k = br.x; k < end; k++) {
    let i = primIdx[k];
    let pr = prims[i];
    let op = u32(pr.c.w + 0.5) & 3u;
    var bc = pr.a.xyz;
    if (pr.a.w > 5.5) { bc = 0.5 * (pr.a.xyz + pr.b.xyz); }
    let rad = pr.c.z;
    var need: f32;
    if (op == 0u) { need = d; } else if (op == 1u) { need = -d; } else { need = d + mats[i].e.z; }
    let thr = need + rad;
    if (thr <= 0.0) { continue; }
    let dp = p - bc;
    if (dot(dp, dp) >= thr * thr) { continue; }
    let dd = primDist(p, pr);
    if (op == 0u) {
      d = min(d, dd);
    } else if (op == 1u) {
      d = max(d, -dd);
    } else {
      let kk = max(mats[i].e.z, 1e-3);
      let hh = clamp(0.5 + 0.5 * (dd - d) / kk, 0.0, 1.0);
      d = mix(dd, d, hh) - kk * hh * (1.0 - hh);
    }
  }
  if (u.deform.x > 0.5) { d = carve(p, d); }
  return d;
}

fn mapCellDist(p: vec3f, ci: u32) -> f32 {
  let my = cellMaxY[ci];
  if (p.y > my + 0.05) { return p.y - my; }
  return mapBandDist(p, bandRange(ci, p.y));
}

fn mapBand(p: vec3f, br: vec2u, wantGlow: bool) -> MapRes {
  var r = mapBandRaw(p, br, wantGlow);
  if (u.deform.x > 0.5) { r.d = carve(p, r.d); }
  return r;
}
fn mapBandRaw(p: vec3f, br: vec2u, wantGlow: bool) -> MapRes {
  var r = MapRes(1e9, -2, 1e9, -1);
  let end = br.x + br.y;
  for (var k = br.x; k < end; k++) {
    let i = primIdx[k];
    let pr = prims[i];
    let flags = u32(pr.c.w + 0.5);
    let op = flags & 3u;
    let glowing = (flags & 8u) != 0u;
    // precomputed tight bounding radius in pr.c.z; squared-distance test avoids sqrt on rejected prims
    var bc = pr.a.xyz;
    if (pr.a.w > 5.5) { bc = 0.5 * (pr.a.xyz + pr.b.xyz); }
    let rad = pr.c.z;
    var need: f32;
    if (op == 0u) { need = r.d; } else if (op == 1u) { need = -r.d; } else { need = r.d + mats[i].e.z; }
    if (wantGlow && glowing) { need = max(need, r.nd); }
    let thr = need + rad;
    if (thr <= 0.0) { continue; }
    let dp = p - bc;
    if (dot(dp, dp) >= thr * thr) { continue; }
    let dd = primDist(p, pr);
    evals += 1.0;
    if (op == 0u) {
      if (dd < r.d) { r.d = dd; r.id = i32(i); }
    } else if (op == 1u) {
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

fn mapStatic(p: vec3f) -> f32 {
  let ci = cellOf(p);
  if (ci < 0) { return 1e9; }
  return mapCellDist(p, u32(ci));
}
fn mapScene(p: vec3f) -> f32 {
  let dp = dynDist(p).x;
  let ci = cellOf(p);
  if (ci < 0) { return dp; }
  return min(mapCellDist(p, u32(ci)), dp);
}
fn mapAll(p: vec3f) -> f32 { return min(mapScene(p), p.y); }

// lean hit-only band evaluation (for reflection & GI rays): tracks (d, id) only, no glow/evals
fn mapBandHit(p: vec3f, br: vec2u) -> vec2f {
  var d = 1e9;
  var id = -2.0;
  let end = br.x + br.y;
  for (var k = br.x; k < end; k++) {
    let i = primIdx[k];
    let pr = prims[i];
    let op = u32(pr.c.w + 0.5) & 3u;
    var bc = pr.a.xyz;
    if (pr.a.w > 5.5) { bc = 0.5 * (pr.a.xyz + pr.b.xyz); }
    let rad = pr.c.z;
    var need: f32;
    if (op == 0u) { need = d; } else if (op == 1u) { need = -d; } else { need = d + mats[i].e.z; }
    let thr = need + rad;
    if (thr <= 0.0) { continue; }
    let dp = p - bc;
    if (dot(dp, dp) >= thr * thr) { continue; }
    let dd = primDist(p, pr);
    if (op == 0u) {
      if (dd < d) { d = dd; id = f32(i); }
    } else if (op == 1u) {
      d = max(d, -dd);
    } else {
      let kk = max(mats[i].e.z, 1e-3);
      let hh = clamp(0.5 + 0.5 * (dd - d) / kk, 0.0, 1.0);
      if (dd < d) { id = f32(i); }
      d = mix(dd, d, hh) - kk * hh * (1.0 - hh);
    }
  }
  if (u.deform.x > 0.5) { d = carve(p, d); }
  return vec2f(d, id);
}

// lean secondary raymarch (reflections & GI): returns (t, id), no glow/lastId/lastD overhead
fn marchHit(ro: vec3f, rd: vec3f, tmax: f32, maxSteps: i32) -> vec2f {
  gatherActors(ro, rd, tmax, false);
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
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5);
  let hasDyn = pRayHit || candN > 0u;
  var t = 0.0;
  for (var i = 0; i < maxSteps; i++) {
    if (t >= tEnd) { break; }
    let p = ro + rd * t;
    if (p.y > max(topY, select(-1e9, u.player.y + 4.0, hasDyn)) && rd.y >= 0.0) { return vec2f(tmax, -2.0); }
    let eps = 0.0048 + t * 0.002;
    var dp = 1e9;
    if (hasDyn) {
      let dyn = dynDist(p);
      dp = dyn.x;
      if (dp < eps) { return vec2f(t, dyn.y); }
    }
    var stp: f32;
    let g = (p.xz - gmin) / cs;
    if (g.x >= 0.0 && g.y >= 0.0 && g.x < u.gridDim.x && g.y < u.gridDim.y) {
      let ix = i32(g.x); let iz = i32(g.y);
      let mx = ix / MACRO; let mz = iz / MACRO;
      let mY = cellMaxY[nCells + mz * mnx + mx];
      if (p.y > mY + 0.05) {
        let mmin = gmin + vec2f(f32(mx * MACRO), f32(mz * MACRO)) * cs;
        let mmax = min(mmin + vec2f(cs * f32(MACRO)), gmax);
        let tx = (select(mmin.x, mmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(mmin.y, mmax.y, rd.z > 0.0) - p.z) * inv.y;
        stp = min(max(min(tx, tz), 0.0) + 0.01, max((p.y - mY) * descend, 0.02));
      } else {
        let ci = u32(iz * nx + ix);
        let cmin = gmin + vec2f(f32(ix), f32(iz)) * cs;
        let cmax = cmin + vec2f(cs);
        let tx = (select(cmin.x, cmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(cmin.y, cmax.y, rd.z > 0.0) - p.z) * inv.y;
        var tExit = max(min(tx, tz), 0.0) + 0.01;
        let cY = cellMaxY[ci];
        if (p.y > cY + 0.05) {
          stp = min(tExit, max((p.y - cY) * descend, 0.02));
        } else {
          let bnd = max(floor(p.y / BAND), 0.0);
          if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) / rd.y + 0.01); }
          else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) / rd.y + 0.01); }
          let br = bandRange(ci, p.y);
          if (br.y == 0u) {
            stp = tExit;
          } else {
            let m = mapBandHit(p, br);
            if (m.x < eps) { return vec2f(t, m.y); }
            stp = min(m.x, tExit);
          }
        }
      }
    } else {
      if (!hasDyn && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
    }
    t += min(stp, dp);
  }
  if (t >= tG && tG < tmax) { return vec2f(tG, -1.0); }
  return vec2f(tmax, -2.0);
}

// fast analytic/single-prim normal for secondary rays (avoids 4x full grid traversal on reflection & GI hits)
fn primNormal(p: vec3f, pr: Prim) -> vec3f {
  let t = i32(pr.a.w + 0.5);
  if (t == 0) {
    let q = toLocal(p, pr);
    let d = abs(q) - pr.b.xyz;
    var nl: vec3f;
    if (d.x > d.y && d.x > d.z) { nl = vec3f(sign(q.x), 0.0, 0.0); }
    else if (d.y > d.z) { nl = vec3f(0.0, sign(q.y), 0.0); }
    else { nl = vec3f(0.0, 0.0, sign(q.z)); }
    return vec3f(nl.x * pr.c.x + nl.z * pr.c.y, nl.y, -nl.x * pr.c.y + nl.z * pr.c.x);
  }
  let e = vec2f(1.0, -1.0) * 0.004;
  return normalize(
    e.xyy * primDist(p + e.xyy, pr) + e.yyx * primDist(p + e.yyx, pr) +
    e.yxy * primDist(p + e.yxy, pr) + e.xxx * primDist(p + e.xxx, pr));
}

// lean binary occlusion march for shadow rays: scalar distance only, skips non-shadow FX, no glow/id tracking
fn marchShadow(ro: vec3f, rd: vec3f, tmax: f32, maxSteps: i32) -> f32 {
  gatherActors(ro, rd, tmax, true);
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
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5);
  let hasDyn = pRayHit || candN > 0u;
  var t = 0.0;
  for (var i = 0; i < maxSteps; i++) {
    if (t >= tEnd) { break; }
    let p = ro + rd * t;
    if (p.y > max(topY, select(-1e9, u.player.y + 4.0, hasDyn)) && rd.y >= 0.0) { return 1.0; }
    let eps = 0.0048 + t * 0.002;
    var dp = 1e9;
    if (hasDyn) {
      dp = dynDist(p).x;
      if (dp < eps) { return 0.0; }
    }
    var stp: f32;
    let g = (p.xz - gmin) / cs;
    if (g.x >= 0.0 && g.y >= 0.0 && g.x < u.gridDim.x && g.y < u.gridDim.y) {
      let ix = i32(g.x); let iz = i32(g.y);
      let mx = ix / MACRO; let mz = iz / MACRO;
      let mY = cellMaxY[nCells + mz * mnx + mx];
      if (p.y > mY + 0.05) {
        let mmin = gmin + vec2f(f32(mx * MACRO), f32(mz * MACRO)) * cs;
        let mmax = min(mmin + vec2f(cs * f32(MACRO)), gmax);
        let tx = (select(mmin.x, mmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(mmin.y, mmax.y, rd.z > 0.0) - p.z) * inv.y;
        stp = min(max(min(tx, tz), 0.0) + 0.01, max((p.y - mY) * descend, 0.02));
      } else {
        let ci = u32(iz * nx + ix);
        let cmin = gmin + vec2f(f32(ix), f32(iz)) * cs;
        let cmax = cmin + vec2f(cs);
        let tx = (select(cmin.x, cmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(cmin.y, cmax.y, rd.z > 0.0) - p.z) * inv.y;
        var tExit = max(min(tx, tz), 0.0) + 0.01;
        let cY = cellMaxY[ci];
        if (p.y > cY + 0.05) {
          stp = min(tExit, max((p.y - cY) * descend, 0.02));
        } else {
          let bnd = max(floor(p.y / BAND), 0.0);
          if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) / rd.y + 0.01); }
          else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) / rd.y + 0.01); }
          let br = bandRange(ci, p.y);
          if (br.y == 0u) {
            stp = tExit;
          } else {
            let d = mapBandDist(p, br);
            if (d < eps) { return 0.0; }
            stp = min(d, tExit);
          }
        }
      }
    } else {
      if (!hasDyn && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
    }
    t += min(stp, dp);
  }
  return select(1.0, 0.0, t >= tG && tG < tmax);
}

struct Hit { t: f32, id: i32, glow: vec3f, steps: f32 };

fn march(ro: vec3f, rd: vec3f, t0: f32, tmax: f32, maxSteps: i32, wantGlow: bool, epsK: f32, shadowOnly: bool) -> Hit {
  var h = Hit(tmax, -2, vec3f(0.0), 0.0);
  gatherActors(ro, rd, tmax, shadowOnly);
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
  let hasDyn = pRayHit || candN > 0u;
  var t = t0;
  var lastId = -2;
  var lastD = 1e9;
  var i = 0;
  for (; i < maxSteps; i++) {
    if (t >= tEnd) { break; }
    let p = ro + rd * t;
    if (p.y > max(topY, select(-1e9, u.player.y + 4.0, hasDyn)) && rd.y >= 0.0) { break; }
    let eps = (0.0012 + t * 0.0005) * epsK;
    var dp = 1e9;
    var dynId = -2.0;
    if (hasDyn) {
      let dyn = dynDist(p);
      dp = dyn.x; dynId = dyn.y;
      if (dp < eps) { h.t = t; h.id = i32(dynId); h.steps = f32(i); return h; }
    }
    var stp: f32;
    let g = (p.xz - gmin) / cs;
    if (g.x >= 0.0 && g.y >= 0.0 && g.x < u.gridDim.x && g.y < u.gridDim.y) {
      let ix = i32(g.x); let iz = i32(g.y);
      let mx = ix / MACRO; let mz = iz / MACRO;
      let mY = cellMaxY[nCells + mz * mnx + mx];
      if (p.y > mY + 0.05) {
        let mmin = gmin + vec2f(f32(mx * MACRO), f32(mz * MACRO)) * cs;
        let mmax = min(mmin + vec2f(cs * f32(MACRO)), gmax);
        let tx = (select(mmin.x, mmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(mmin.y, mmax.y, rd.z > 0.0) - p.z) * inv.y;
        stp = min(max(min(tx, tz), 0.0) + 0.01, max((p.y - mY) * descend, 0.02));
        lastId = -2; lastD = 1e9;
      } else {
        let ci = u32(iz * nx + ix);
        let cmin = gmin + vec2f(f32(ix), f32(iz)) * cs;
        let cmax = cmin + vec2f(cs);
        let tx = (select(cmin.x, cmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(cmin.y, cmax.y, rd.z > 0.0) - p.z) * inv.y;
        var tExit = max(min(tx, tz), 0.0) + 0.01;
        let cY = cellMaxY[ci];
        if (p.y > cY + 0.05) {
          stp = min(tExit, max((p.y - cY) * descend, 0.02));
          lastId = -2; lastD = 1e9;
        } else {
          let bnd = max(floor(p.y / BAND), 0.0);
          if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) / rd.y + 0.01); }
          else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) / rd.y + 0.01); }
          let br = bandRange(ci, p.y);
          if (br.y == 0u) {
            stp = tExit; lastId = -2; lastD = 1e9;
          } else {
            let m = mapBand(p, br, wantGlow);
            if (m.d < eps) { h.t = t; h.id = m.id; h.steps = f32(i); return h; }
            stp = min(m.d, tExit);
            if (wantGlow && m.nid >= 0) {
              let md = mats[m.nid].d;
              h.glow += md.rgb * md.w * exp(-max(m.nd, 0.0) * 1.4) * min(min(stp, dp), 2.0);
            }
            lastId = m.id; lastD = m.d;
          }
        }
      }
    } else {
      if (!hasDyn && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
      lastId = -2; lastD = 1e9;
    }
    let dt = min(stp, dp);
    if (wantGlow && dynId < -99.0) {
      let ab = u32(-100.0 - dynId) * 6u;
      let ty = dynBuf[ab].w;
      if ((ty > 3.5 && ty < 5.5) || (ty > 8.5 && ty < 9.5) || (ty > 10.5 && ty < 12.5)) {
        let col = dynBuf[ab + 2u];
        h.glow += col.rgb * col.w * exp(-dp * 2.5) * min(dt, 1.0) * 0.6;
      }
    }
    t += dt;
  }
  h.steps = f32(i);
  if (t >= tG && tG < tmax) { h.t = tG; h.id = -1; return h; }
  // primary rays only: if we ran out of steps right next to a surface, accept it
  if (!shadowOnly && epsK < 1.5 && i >= maxSteps && lastId >= 0 && lastD < 0.5) { h.t = t; h.id = lastId; }
  return h;
}

// analytic start distance into the scene volume for primary camera rays (skips empty sky/air in 1 op)
fn primaryStart(ro: vec3f, rd: vec3f) -> f32 {
  let topY = max(u.grid.w + 0.2, select(-1e9, u.player.y + 4.0, u.player.w > 0.5));
  if (ro.y <= topY) { return 0.0; }
  if (rd.y >= -1e-5) { return 1200.0; }
  return max((topY - ro.y) / rd.y, 0.0);
}

fn mapNorm(p: vec3f, isStatic: bool) -> f32 {
  if (isStatic) { return mapStatic(p); }
  return dynDist(p).x;
}
fn calcNormalFor(p: vec3f, t: f32, id: i32) -> vec3f {
  let e = vec2f(1.0, -1.0) * (0.0015 + t * 0.0003);
  let st = id >= 0;
  return normalize(
    e.xyy * mapNorm(p + e.xyy, st) + e.yyx * mapNorm(p + e.yyx, st) +
    e.yxy * mapNorm(p + e.yxy, st) + e.xxx * mapNorm(p + e.xxx, st));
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
// alb, emission, refl = wetness / mirror-ness, spec = dielectric specular level, rough = perceptual roughness, metal
struct Surf { alb: vec3f, emit: vec3f, refl: f32, spec: f32, rough: f32, metal: f32 };

fn segDist(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a; let ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}

// Distance (in lattice units) to a "character" bent from neon tube: strokes
// between the nodes of a 3x3 lattice (0..2 on each axis), chosen by seed.
fn glyphDist(g: vec2f, seed: f32) -> f32 {
  var d = 1e3;
  for (var j = 0; j < 3; j++) {
    let fj = f32(j);
    for (var i = 0; i < 2; i++) {
      let fi = f32(i);
      // horizontal stroke (fi,fj)-(fi+1,fj), vertical stroke (fj,fi)-(fj,fi+1)
      if (hash21(vec2f(fi + fj * 3.0, seed)) > 0.5) { d = min(d, segDist(g, vec2f(fi, fj), vec2f(fi + 1.0, fj))); }
      if (hash21(vec2f(fj * 5.0 + fi + 17.0, seed)) > 0.52) { d = min(d, segDist(g, vec2f(fj, fi), vec2f(fj, fi + 1.0))); }
    }
  }
  // a diagonal in some of the four lattice squares
  for (var k = 0; k < 4; k++) {
    let o = vec2f(f32(k & 1), f32(k >> 1u));
    let r = hash21(vec2f(f32(k) + 41.0, seed));
    if (r > 0.8) { d = min(d, segDist(g, o, o + vec2f(1.0))); }
    else if (r < 0.12) { d = min(d, segDist(g, o + vec2f(1.0, 0.0), o + vec2f(0.0, 1.0))); }
  }
  // a dot accent now and then
  if (hash21(vec2f(seed, 77.0)) > 0.7) { d = min(d, length(g - vec2f(1.0, 2.0 + 0.45))); }
  return d;
}

// lit tube from a distance: white-hot core, colored body, halo on the backing
fn tube(d: f32, r: f32, aa: f32, col: vec3f, on: f32) -> vec3f {
  let body = smoothstep(r + aa, r - aa, d);
  let core = smoothstep(r * 0.55 + aa, 0.0, d);
  let halo = exp(-max(d - r, 0.0) / (r * 2.2));
  let lit = col * (body * 1.15 + halo * 0.35) + mix(col, vec3f(1.0), 0.75) * core * 0.9;
  // switched-off tube: faint colored glass, so the letters still read
  return mix(col * body * 0.035, lit, on);
}

fn signPattern(q: vec3f, nl: vec3f, h: vec3f, p: vec3f, col: vec3f, em: f32, seed: f32) -> Surf {
  var s = Surf(vec3f(0.012, 0.012, 0.016), vec3f(0.0), 0.0, 0.5, 0.35, 0.0);
  // glyph faces are those perpendicular to the thinnest axis
  var thin = 0; var ta = h.x;
  if (h.y < ta) { thin = 1; ta = h.y; }
  if (h.z < ta) { thin = 2; ta = h.z; }
  let an = abs(nl);
  var face = 0;
  if (an.y > an.x && an.y > an.z) { face = 1; } else if (an.z > an.x) { face = 2; }
  if (face != thin) { s.alb = vec3f(0.04); s.spec = 0.6; return s; }
  var uvv: vec2f; var ext: vec2f;
  if (thin == 0) { uvv = q.zy; ext = h.zy; } else if (thin == 1) { uvv = q.xz; ext = h.xz; } else { uvv = q.xy; ext = h.xy; }
  // size of a pixel on the sign, in meters (anti-aliasing without derivatives)
  let px = max(length(p - u.camPos.xyz) * u.camFwd.w * 2.0 / u.res.y, 0.004);
  let tm = time();
  let h1 = hash11(seed + 3.1);
  let h2 = hash11(seed * 1.7 + 9.2);
  // second hue: a neighbor on the color wheel, or warm white
  let col2 = select(normalize(col.zxy + vec3f(0.05)) * length(col), vec3f(1.0, 0.86, 0.7) * length(col) * 0.75, h2 > 0.55);

  // behavior, per sign: 0 steady hum, 1 typing sequence, 2 broken letter, 3 two-tone marquee, 4 stutter
  let mode = i32(floor(h1 * 5.0));
  var master = 0.97 + 0.03 * sin(tm * 377.0 + seed);
  if (mode == 4 && hash11(floor(tm * 9.0) + seed) > 0.8) { master *= 0.15; }

  // border tube (second hue), sometimes doubled
  let edge = min(min(uvv.x + ext.x, ext.x - uvv.x), min(uvv.y + ext.y, ext.y - uvv.y));
  let br = clamp(min(ext.x, ext.y) * 0.035, 0.025, 0.06);
  var e = tube(abs(edge - br * 2.6), br, px, col2, master);
  if (h2 > 0.7) { e += tube(abs(edge - br * 5.6), br * 0.7, px, col, master); }

  // characters run along the long axis
  let vertical = ext.y > ext.x;
  let along = select(uvv.x, uvv.y, vertical);
  let across = select(uvv.y, -uvv.x, vertical);
  let len = select(ext.x, ext.y, vertical);
  let wid = select(ext.y, ext.x, vertical);
  let cw = wid * 2.0 * 0.8; // character cell (square)
  let n = max(floor(len * 2.0 / cw), 1.0);
  let pad = (len * 2.0 - n * cw) * 0.5;
  let v = (along + len - pad) / cw;
  let ci = clamp(floor(v), 0.0, n - 1.0);
  // vertical signs read top-down
  let idx = select(ci, n - 1.0 - ci, vertical);
  let lc = vec2f(v - ci, across / cw + 0.5);           // 0..1 inside the cell
  let g = (lc - vec2f(0.5)) * vec2f(2.0 / 0.62) + vec2f(1.0); // lattice 0..2 with margins
  let dl = glyphDist(g, idx * 7.13 + seed) * cw * 0.62 * 0.5; // back to meters
  let tr = clamp(cw * 0.06, 0.02, 0.1);

  var on = master * (0.85 + 0.25 * hash11(idx + seed * 3.0)); // tubes age unevenly
  var lcol = col;
  if (mode == 1) {
    // letters light one by one, hold, blink twice, go dark
    let per = n * 0.18 + 3.2;
    let ph = fract(tm / per + h2) * per;
    let k = ph / 0.18;
    on *= step(idx, k);
    let tail = ph - n * 0.18;
    if (tail > 1.6 && tail < 2.4) { on *= step(0.5, fract(tail * 2.5)); }
    if (tail > 2.9) { on = 0.0; }
  } else if (mode == 2) {
    // one dying letter buzzes and drops out
    let bad = floor(hash11(seed + 5.5) * n);
    if (idx == bad) { on *= select(0.0, 0.9, hash11(floor(tm * 18.0) + seed) > 0.55) * step(0.25, fract(tm * 0.13 + h2)); }
  } else if (mode == 3) {
    // alternate letters in two colors, swapping
    let sw = step(0.5, fract(tm * 0.5 + h2));
    lcol = select(col, col2, abs(fract(idx * 0.5) - sw * 0.5) < 0.25);
  }
  e += tube(dl, tr, px, lcol, on);
  s.emit = e * em;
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
  var s = Surf(wall, vec3f(0.0), 0.0, 0.15, 0.7, 0.0);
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
  // merged neighbors agree and nothing jitters per pixel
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
  var s = Surf(vec3f(0.03), vec3f(0.0), 0.0, 0.4, 0.4, 0.0);
  if (u.city.x < 0.0) {
    // level mode: the ground plane is the abyss outside the walls
    s.alb = vec3f(0.004, 0.004, 0.006); s.spec = 0.0;
    return s;
  }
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
    s.rough = 0.55;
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

fn floorSurf(xz: vec2f, col: vec3f, pat: i32, wet: f32, em: f32) -> Surf {
  var s = Surf(col, vec3f(0.0), 0.0, 0.35, 0.5, 0.0);
  // fine grit, plus a broad, faint grime: soft value noise at mid scales reads as blotches
  let grit = noise2(xz * 7.0) * 0.6 + noise2(xz * 19.0) * 0.4;
  let grime = fbm2(xz * 0.21);
  let clean = select(1.0, 0.35, pat >= 3); // polished stone and hex tiles are kept clean
  s.alb = col * (1.0 + 0.16 * clean * (grit - 0.5)) * (1.0 - 0.18 * clean * smoothstep(0.5, 0.85, grime));
  if (pat == 0) {
    // 1.5 m tiles with dark grout, a few cracked / missing
    let t = fract(xz / 1.5); let ti = floor(xz / 1.5);
    let seam = step(0.035, t.x) * step(0.035, t.y) * step(t.x, 0.965) * step(t.y, 0.965);
    let odd = hash21(ti);
    s.alb *= (0.55 + 0.45 * seam) * (0.85 + 0.3 * odd);
    if (odd > 0.96) { s.alb *= 0.4; }
    // sealed tiles: glossy, the grout matte
    s.spec = 0.8; s.rough = mix(0.6, 0.26, seam);
  } else if (pat == 1) {
    // grating over a glowing undercroft
    let g = fract(xz * 2.5);
    let bar = max(step(0.78, g.x), step(0.78, g.y));
    let frame = max(step(0.95, fract(xz.x / 3.0)), step(0.95, fract(xz.y / 3.0)));
    s.alb = mix(col * 0.12, col * (0.9 + 0.3 * grit), max(bar, frame));
    s.emit = col * em * 0.25 * (1.0 - max(bar, frame)) * (0.5 + 0.5 * noise2(xz * 0.4));
    s.spec = 0.6; s.rough = 0.35; s.metal = 0.5;
  } else if (pat == 2) {
    // big steel plates, rivets, hazard border every few plates
    let t = fract(xz / 3.0);
    let seam = step(0.02, t.x) * step(0.02, t.y);
    let rv = length(fract(xz / 0.75) - 0.5);
    s.alb *= (0.6 + 0.4 * seam) * (1.0 + 0.6 * step(rv, 0.07));
    let ti = floor(xz / 3.0);
    if (hash21(ti + 3.7) > 0.975 && min(min(t.x, 1.0 - t.x), min(t.y, 1.0 - t.y)) < 0.12) {
      s.alb = mix(vec3f(0.02), vec3f(0.55, 0.42, 0.04), step(0.5, fract((xz.x + xz.y) * 1.2)));
    }
    s.spec = 0.7; s.rough = 0.3; s.metal = 0.3;
  } else if (pat == 3) {
    // polished stone with a faint lit grid
    let t = fract(xz / 3.0);
    let line = 1.0 - smoothstep(0.0, 0.025, min(min(t.x, 1.0 - t.x), min(t.y, 1.0 - t.y)));
    s.alb = col * (0.9 + 0.15 * grit);
    s.emit = col * em * 0.6 * line;
    s.refl = 0.28; s.spec = 0.9; s.rough = 0.12;
  } else {
    // hex tiles
    let q = xz / 1.2;
    let r = vec2f(1.0, 1.732);
    let a = (q - r * floor(q / r)) - r * 0.5;
    let b = ((q - r * 0.5) - r * floor((q - r * 0.5) / r)) - r * 0.5;
    let gv = select(b, a, dot(a, a) < dot(b, b));
    let ag = abs(gv);
    let hx = max(dot(ag, vec2f(0.5, 0.866)), ag.x); // 0.5 at the cell edge
    let tile = smoothstep(0.49, 0.45, hx);
    s.alb *= 0.6 + 0.4 * tile;
    s.emit = col * em * 0.35 * smoothstep(0.46, 0.5, hx);
    s.spec = 0.9; s.rough = mix(0.5, 0.2, tile); // polished hex tiles
  }
  // standing water
  if (wet > 0.0) {
    let pud = smoothstep(0.5, 0.65, fbm2(xz * 0.13 + 7.0)) * wet;
    s.alb *= 1.0 - 0.5 * pud;
    s.refl = max(s.refl, pud * 0.8);
    s.rough = mix(s.rough, 0.05, pud);
  }
  return s;
}

fn primSurf(p: vec3f, n: vec3f, id: i32) -> Surf {
  let pr = prims[id];
  let mt = mats[id];
  let mid = i32(u32(pr.c.w + 0.5) >> 4u);
  let col = mt.d.rgb;
  let em = mt.d.w;
  var s = Surf(col, vec3f(0.0), 0.0, 0.25, 0.6, 0.0);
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
      s.spec = 0.4; s.rough = 0.8;
    }
    case 1: { // metal: p1 >= 10 selects a pattern (11 corrugated, 12 hazard, 13 rust)
      let pat = i32(mt.e.y + 0.5) - 10;
      let panel = step(0.04, fract(uv.x * 0.5)) * step(0.04, fract(uv.y * 0.5));
      s.alb = col * (0.75 + 0.25 * panel) * (0.85 + 0.3 * noise2(uv * 2.0 + seed));
      s.spec = 0.8; s.rough = 0.32 + 0.2 * noise2(uv * 0.7 + seed); s.metal = 0.45;
      if (pat == 1) {
        s.alb = col * (0.65 + 0.35 * abs(sin(wu * 12.566))) * (0.85 + 0.3 * noise2(vec2f(wu, p.y) * 0.7));
        s.metal = 0.15; s.rough = 0.45;
      } else if (pat == 2) {
        let st = step(0.5, fract((wu + p.y) * 0.9));
        s.alb = mix(vec3f(0.02), vec3f(0.55, 0.42, 0.04), st);
        s.metal = 0.0; s.rough = 0.5;
      } else if (pat == 3) {
        let n1 = fbm2(vec2f(wu, p.y) * 0.45 + seed);
        let blot = floor(noise2(vec2f(wu * 0.35, p.y * 0.5)) * 4.0);
        let tint = mix(vec3f(0.30, 0.13, 0.06), vec3f(0.22, 0.22, 0.2), fract(blot * 0.37));
        s.alb = mix(col, tint, smoothstep(0.35, 0.75, n1)) * (0.7 + 0.3 * abs(sin(wu * 9.0)));
        s.spec = 0.35; s.rough = 0.7; s.metal = 0.0;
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
      // tube look: white-hot along the middle of the visible face
      var core = 1.0;
      if (tp != 6) {
        let ax = abs(nl);
        // the tube's length is its longest axis; the other free axis on this face is "across"
        var cu = 0.0; var ch = 1.0;
        if (ax.x > 0.5) { if (h.y < h.z) { cu = q.y; ch = h.y; } else { cu = q.z; ch = h.z; } }
        else if (ax.z > 0.5) { if (h.y < h.x) { cu = q.y; ch = h.y; } else { cu = q.x; ch = h.x; } }
        else { if (h.x < h.z) { cu = q.x; ch = h.x; } else { cu = q.z; ch = h.z; } }
        core = 1.0 - (cu / ch) * (cu / ch);
      }
      s.emit = mix(col, mix(col, vec3f(1.0), 0.7), core * core * core) * em * fl * (0.6 + 0.55 * core);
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
      s = signPattern(q, nl, h, p, col, em, mt.e.x);
    }
    case 7: { // hologram
      let scan = 0.45 + 0.55 * step(0.4, fract(p.y * 6.0 - time() * 2.0));
      let fl = 0.85 + 0.15 * hash11(floor(time() * 20.0));
      s.emit = col * em * scan * fl;
      s.alb = vec3f(0.0);
    }
    case 9: { // floor: world-space patterns on top faces, plain sides
      if (abs(nl.y) < 0.5) { s.alb = col * 0.5; s.spec = 0.2; }
      else { s = floorSurf(p.xz, col, i32(mt.e.y + 0.5), mt.e.x, em); }
    }
    default: { // dark
      s.alb = col; s.spec = 0.3;
    }
  }
  return s;
}

// ------------------------------------------------------------------ lighting
const PI = 3.14159265;

// ---- random numbers (PCG), seeded per pixel and frame
var<private> rngState: u32 = 1u;
fn pcgHash(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
// decorrelated per pixel and per frame (a linear seed gives blotchy, structured noise)
fn rinit(px: vec2f, frame: f32) {
  rngState = pcgHash(u32(px.x) + pcgHash(u32(px.y) + pcgHash(u32(frame))));
}
// NaN / Inf never reach the history buffers (one bad sample would persist and spread)
fn finite3(v: vec3f) -> vec3f {
  let b = bitcast<vec3u>(v) & vec3u(0x7f800000u);
  if (any(b == vec3u(0x7f800000u))) { return vec3f(0.0); }
  return max(v, vec3f(0.0));
}
fn rand() -> f32 {
  rngState = rngState * 747796405u + 2891336453u;
  var w = ((rngState >> ((rngState >> 28u) + 4u)) ^ rngState) * 277803737u;
  w = (w >> 22u) ^ w;
  return f32(w) / 4294967296.0;
}
fn basis(n: vec3f) -> mat3x3f {
  let sg = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (sg + n.z);
  let b = n.x * n.y * a;
  return mat3x3f(vec3f(1.0 + sg * n.x * n.x * a, sg * b, -sg * n.x), vec3f(b, sg + n.y * n.y * a, -n.y), n);
}
fn cosineDir(n: vec3f) -> vec3f {
  let r1 = rand(); let r2 = rand();
  let ph = 2.0 * PI * r1;
  let st = sqrt(r2);
  return normalize(basis(n) * vec3f(cos(ph) * st, sin(ph) * st, sqrt(max(1.0 - r2, 0.0))));
}
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// ---- PBR (metal / roughness). Convention: E = (1/pi) * irradiance, so diffuse radiance
// is P.diff * E, specular BRDF is scaled by PI, and cosine-sampled bounce radiance is Lb directly.
struct PBR { diff: vec3f, f0: vec3f, r: f32, a: f32 };
fn pbrOf(s: Surf) -> PBR {
  // wetness (refl) smooths the surface quickly: a thin film of water is a mirror
  let r = clamp(mix(s.rough, 0.03, sqrt(clamp(s.refl, 0.0, 1.0))), 0.03, 1.0);
  // standing water over dark ground reads brighter than its 2% Fresnel: lift F0 with wetness
  let f0 = mix(vec3f(0.02 + 0.03 * s.spec + 0.16 * clamp(s.refl, 0.0, 1.0)), s.alb, s.metal);
  return PBR(s.alb * (1.0 - s.metal), f0, r, r * r);
}
fn fresnel(f0: vec3f, c: f32) -> vec3f { return f0 + (1.0 - f0) * pow(clamp(1.0 - c, 0.0, 1.0), 5.0); }
// highlight of a light with a physical size (radius rl at distance dl): widen the lobe and
// renormalize (Karis). Point-light highlights on semi-glossy floors read as hot round blobs.
fn ggxSphere(n: vec3f, v: vec3f, l: vec3f, P: PBR, dl: f32, rl: f32) -> vec3f {
  var Q = P;
  Q.a = min(1.0, P.a + rl / (2.0 * max(dl, 0.1)));
  let k = P.a / Q.a;
  return ggxSpec(n, v, l, Q) * k * k;
}
fn ggxSpec(n: vec3f, v: vec3f, l: vec3f, P: PBR) -> vec3f {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 1e-3);
  let nh = max(dot(n, h), 0.0);
  let vh = max(dot(v, h), 0.0);
  let al = max(P.a, 0.03); // lights have size: no infinitely sharp highlights (they sparkle)
  let a2 = al * al;
  let dd = nh * nh * (a2 - 1.0) + 1.0;
  let D = a2 / (PI * dd * dd);
  let k = al * 0.5;
  let V = 0.25 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k));
  return fresnel(P.f0, vh) * min(D * V, 60.0) * nl * PI;
}
// split-sum environment BRDF (Karis' analytic fit)
fn envBRDF(f0: vec3f, nv: f32, r: f32) -> vec3f {
  let c0 = vec4f(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4f(1.0, 0.0425, 1.04, -0.04);
  let q = r * c0 + c1;
  let a004 = min(q.x * q.x, exp2(-9.28 * nv)) * q.x + q.y;
  let ab = vec2f(-1.04, 1.04) * a004 + q.zw;
  return f0 * ab.x + ab.y;
}

fn ambientConst(p: vec3f, n: vec3f) -> vec3f {
  var a = mix(vec3f(0.03, 0.015, 0.035), vec3f(0.025, 0.03, 0.06), n.y * 0.5 + 0.5);
  a += vec3f(0.04, 0.012, 0.035) * exp(-max(p.y, 0.0) * 0.03); // street-level smog glow
  return a;
}
fn moonCol() -> vec3f { return select(vec3f(0.07, 0.08, 0.15), vec3f(0.02, 0.02, 0.04), u.city.x < 0.0); }

// all grid lights (+ moon) at p, unshadowed. Also tracks the dominant light's diffuse and
// specular contributions so a single shadow ray can shadow both cleanly.
struct Lit { e: vec3f, spec: vec3f, pick: vec3f, pickDist: f32, pickW: f32, pickE: vec3f, pickSpec: vec3f };
fn sceneLights(p: vec3f, n: vec3f, v: vec3f, P: PBR, wantSpec: bool, wantPick: bool) -> Lit {
  var r = Lit(vec3f(0.0), vec3f(0.0), vec3f(0.0), 0.0, 0.0, vec3f(0.0), vec3f(0.0));
  let md = normalize(MOON_DIR);
  let mc = moonCol();
  let em = mc * max(dot(n, md), 0.0);
  r.e = em;
  var sm = vec3f(0.0);
  if (wantSpec) { sm = ggxSpec(n, v, md, P) * mc; r.spec += sm; }
  if (wantPick) {
    let w = lum(em);
    if (w > 0.0) { r.pick = md; r.pickDist = select(160.0, 60.0, u.city.x < 0.0); r.pickW = w; r.pickE = em; r.pickSpec = sm; }
  }
  let ci = cellOf(p);
  if (ci >= 0) {
    let lr = lightRange(u32(ci), p.y);
    let end = lr.x + lr.y;
    for (var k = lr.x; k < end; k++) {
      let L = lights[lightIdx[k]];
      let lv = L.p.xyz - p;
      let d2 = dot(lv, lv);
      let r2 = L.p.w * L.p.w;
      if (d2 >= r2) { continue; }
      let ndlv = dot(n, lv);
      if (ndlv <= 0.0) { continue; }
      let invD = inverseSqrt(max(d2, 1e-4));
      let l = lv * invD;
      let win = 1.0 - d2 / r2;
      let att = win * win * 18.0 / (d2 + 4.0);
      let lc = L.c.rgb * L.c.w * att;
      let e = lc * (ndlv * invD);
      r.e += e;
      var sp = vec3f(0.0);
      if (wantSpec) { sp = ggxSphere(n, v, l, P, d2 * invD, 0.6) * lc; r.spec += sp; }
      if (wantPick) {
        let w = lum(e);
        if (w > r.pickW) { r.pick = l; r.pickDist = d2 * invD; r.pickW = w; r.pickE = e; r.pickSpec = sp; }
      }
    }
  }
  return r;
}

// dynamic lights (attacks, effects) via the 8x8 bitmask grid, plus the player's own lamp
struct DynLit { e: vec3f, spec: vec3f };
fn evalDLight(k: u32, p: vec3f, n: vec3f, v: vec3f, P: PBR, wantSpec: bool, r: ptr<function, DynLit>) {
  let lp = dlightPos(k);
  let lv = lp.xyz - p;
  let d2 = dot(lv, lv);
  let r2 = lp.w * lp.w;
  if (d2 >= r2) { return; }
  let ndlv = dot(n, lv);
  if (ndlv <= 0.0) { return; }
  let lc4 = dlightCol(k);
  let invD = inverseSqrt(max(d2, 1e-4));
  let l = lv * invD;
  let win = 1.0 - d2 / r2;
  let lc = lc4.rgb * lc4.w * win * win * 18.0 / (d2 + 1.0);
  (*r).e += lc * (ndlv * invD);
  if (wantSpec) { (*r).spec += ggxSphere(n, v, l, P, d2 * invD, 0.35) * lc; }
}
fn dynLights(p: vec3f, n: vec3f, v: vec3f, P: PBR, wantSpec: bool) -> DynLit {
  var r = DynLit(vec3f(0.0), vec3f(0.0));
  if (u.frame.z > 0.5) {
    let m = gridMask(DLGRID_V4, u.dlGrid, p.xz);
    for (var w = 0u; w < 2u; w++) {
      var bits = select(m.x, m.y, w == 1u);
      let base = w * 32u;
      while (bits != 0u) {
        let k = countTrailingZeros(bits) + base;
        bits &= bits - 1u;
        evalDLight(k, p, n, v, P, wantSpec, &r);
      }
    }
  }
  if (u.player.w > 0.5 && u.player2.w > 0.5) {
    let lv = u.player.xyz + vec3f(0.0, 2.6, 0.0) - p;
    let d2 = dot(lv, lv);
    let ndlv = dot(n, lv);
    if (d2 < 100.0 && ndlv > 0.0) {
      let invD = inverseSqrt(max(d2, 1e-4));
      let l = lv * invD;
      let win = 1.0 - d2 / 100.0;
      let lc = vec3f(0.55, 0.8, 1.0) * win * win * 9.0 / (d2 + 4.0);
      r.e += lc * (ndlv * invD);
      if (wantSpec) { r.spec += ggxSphere(n, v, l, P, d2 * invD, 1.5) * lc; }
    }
  }
  return r;
}
// radiance leaving a surface seen by a secondary ray (reflection / bounce): unshadowed diffuse + emission
fn shadeSecondary(p: vec3f, n: vec3f, rd: vec3f, s: Surf) -> vec3f {
  let P = pbrOf(s);
  let v = -rd;
  let L = sceneLights(p, n, v, P, false, false);
  let D = dynLights(p, n, v, P, false);
  return s.emit + P.diff * (L.e + D.e + ambientConst(p, n) * 0.8);
}
// trace a secondary ray and return the radiance it brings back (fogged consistently with primary rays)
fn traceRadiance(ro: vec3f, rd: vec3f, tmax: f32, steps: i32, tAcc: f32, isRefl: bool) -> vec3f {
  let h = marchHit(ro, rd, tmax, steps);
  let hid = i32(round(h.y));
  if (hid == -2) { return select(sky(rd), fogColor(rd), u.city.x < 0.0); }
  let p2 = ro + rd * h.x;
  var n2 = vec3f(0.0, 1.0, 0.0);
  var s2: Surf;
  if (hid == -1) {
    s2 = groundSurf(p2);
  } else if (hid >= 0) {
    if (u.deform.x > 0.5 && p2.y < u.deform.z - 0.01) { n2 = calcNormalFor(p2, h.x + tAcc, hid); }
    else { n2 = primNormal(p2, prims[hid]); }
    s2 = primSurf(p2, n2, hid);
    if (u.deform.x > 0.5) { craterShade(p2, &s2); }
  } else {
    n2 = calcNormalFor(p2, h.x + tAcc, hid);
    if (hid == -3) { s2 = playerSurf(p2, n2); }
    else { s2 = actorSurf(p2, u32(-100 - hid)); }
    // diffuse bounce accumulates over many frames: suppress moving emitter smears
    if (!isRefl) { s2.emit = vec3f(0.0); }
  }
  let c = shadeSecondary(p2, n2, rd, s2);
  let fd = u.res.z * (0.55 + 0.45 * exp(-max(p2.y, 0.0) * 0.02));
  return mix(c, fogColor(rd), 1.0 - exp(-h.x * fd));
}
// 1 if no solid geometry blocks the way from p toward l (up to dist)
fn visible(p: vec3f, n: vec3f, l: vec3f, dist: f32) -> f32 {
  let o = p + n * 0.05 + l * 0.02;
  return marchShadow(o, l, max(dist - 0.7, 0.05), 38);
}

fn surfaceAt(p: vec3f, rd: vec3f, id: i32, t: f32, n: ptr<function, vec3f>) -> Surf {
  if (id == -1) {
    let w = vec2f(noise2(p.xz * 1.7 + vec2f(time() * 0.6, 0.0)), noise2(p.xz * 1.7 + vec2f(5.2, time() * 0.5))) - 0.5;
    *n = normalize(vec3f(w.x * 0.022, 1.0, w.y * 0.022));
    return groundSurf(p);
  }
  *n = calcNormalFor(p, t, id);
  if (id == -3) { return playerSurf(p, *n); }
  if (id <= -100) { return actorSurf(p, u32(-100 - id)); }
  var s = primSurf(p, *n, id);
  if (u.deform.x > 0.5) { craterShade(p, &s); }
  return s;
}

fn heat(v: f32) -> vec3f {
  return clamp(vec3f(v * 3.0 - 1.5, 1.5 - abs(v * 3.0 - 1.5), 1.5 - v * 3.0), vec3f(0.0), vec3f(1.0));
}

struct GOut {
  @location(0) direct: vec4f, // emission + direct light + overlays, roughness (+2 if dyn)
  @location(1) diff: vec4f,   // diffuse irradiance (1/pi units), octN.x
  @location(2) spec: vec4f,   // indirect specular (weighted), octN.y
  @location(3) alb: vec4f,    // sqrt(diffuse albedo), transmittance through fog / overlays
  @builtin(frag_depth) depth: f32, // depth32float: hit.t / 1200.0 (1.0 = sky)
};

@fragment fn fs(vin: VSOut) -> GOut {
  let ro = u.camPos.xyz;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * vin.ndc.x * tf * u.camRight.w + u.camUp.xyz * vin.ndc.y * tf);
  rinit(vin.pos.xy, u.frame.x);
  let hit = march(ro, rd, primaryStart(ro, rd), 1200.0, i32(u.misc.y), true, 1.0, false);
  var o: GOut;
  o.diff = vec4f(0.0);
  o.spec = vec4f(0.0);
  o.alb = vec4f(0.0, 0.0, 0.0, 1.0);
  o.depth = 1.0;

  if (u.misc.w > 0.5) {
    var dbg: vec3f;
    if (u.misc.w < 1.5) { dbg = heat(hit.steps / u.misc.y); }
    else if (u.misc.w > 2.5) { dbg = heat(evals / 600.0); }
    else {
      let pc = ro + rd * min(hit.t, 400.0);
      let ci = cellOf(pc);
      var cnt = 0.0;
      if (ci >= 0) { cnt = f32(bandRange(u32(ci), pc.y).y); }
      dbg = heat(cnt / 64.0) * select(1.0, 0.4, hit.id == -2);
    }
    // undo the tonemap roughly so the debug colors read as-is
    o.direct = vec4f(dbg * 0.6 / max(u.misc.x, 0.1), 0.0);
    return o;
  }

  var col: vec3f;
  var T = 1.0; // how much of the surface's indirect light survives fog / overlays
  var rghOut = 0.0;
  let q = u.frame.y;
  if (hit.id == -2) {
    col = select(sky(rd), fogColor(rd), u.city.x < 0.0);
  } else {
    let p = ro + rd * hit.t;
    var n = vec3f(0.0, 1.0, 0.0);
    let s = surfaceAt(p, rd, hit.id, hit.t, &n);
    // with GI the bounce ray handles ambient occlusion; a cheap 2-tap AO is enough for specular
    var ao: f32;
    if (q > 1.5) { ao = clamp(0.5 + 2.2 * mapAll(p + n * 0.25), 0.0, 1.0) * clamp(0.6 + 0.4 * mapAll(p + n * 1.0), 0.0, 1.0); }
    else { ao = calcAO(p, n); }
    let P = pbrOf(s);
    let v = -rd;
    let nv = max(dot(n, v), 1e-3);
    let specOcc = clamp(pow(max(nv + ao, 0.0), exp2(-16.0 * P.r - 1.0)) - 1.0 + ao, 0.0, 1.0);

    // direct lights + dynamic lights (compute col before visible() so s.emit/D.spec/D.e don't stay live across the shadow march)
    let L = sceneLights(p, n, v, P, true, q > 0.5);
    let D = dynLights(p, n, v, P, true);
    col = s.emit + (L.spec + D.spec) * specOcc + P.diff * D.e;

    var E = L.e;
    var Eind = ambientConst(p, n) * ao;
    if (q > 0.5 && L.pickW > 0.0) {
      // shadow both diffuse and specular of the dominant light
      let occ = 1.0 - visible(p, n, L.pick, L.pickDist);
      E -= L.pickE * occ;
      col -= L.pickSpec * specOcc * occ;
    }

    // with GI on, the quarter-res bounce is added in the temporal pass; keep a modest
    // constant fill standing in for higher-order bounces
    if (q > 1.5) { Eind *= select(0.45, 0.65, u.city.x < 0.0); }
    E += Eind;

    // indirect specular: a mirror reflection ray (blurred by roughness in post), or ambient fill
    let F = envBRDF(P.f0, nv, P.r);
    var S = F * Eind;
    let doRefl = q > 0.5 && u.gridDim.w > 0.5 && (P.r < 0.44) && lum(F) > 0.015;
    if (doRefl) {
      let dir = reflect(rd, n);
      let range = select(300.0, 110.0, u.city.x < 0.0);
      var Lr = traceRadiance(p + n * 0.04, dir, range, select(36, 52, P.r < 0.25), hit.t, true);
      let lr = lum(Lr);
      if (lr > 12.0) { Lr *= 12.0 / lr; }
      S = mix(F * Lr, S, smoothstep(0.30, 0.44, P.r));
    }
    S *= specOcc;

    // selection highlight
    if (hit.id >= 0) {
      if (abs(mats[hit.id].e.w - u.gridDim.z) < 0.5) {
        let rim = pow(1.0 - abs(dot(n, -rd)), 3.0);
        let stripes = step(0.85, fract(p.y * 0.5 - time() * 0.8));
        col += vec3f(0.1, 0.8, 1.0) * (0.06 + rim * 0.5 + stripes * 0.15);
      }
    }

    // fog: distance + height
    let fd = u.res.z * (0.55 + 0.45 * exp(-max(p.y, 0.0) * 0.02));
    let fogT = exp(-hit.t * fd);
    col = col * fogT + fogColor(rd) * (1.0 - fogT);
    T = fogT;
    let on = octEncode(n);
    rghOut = P.r + select(0.0, 2.0, hit.id <= -3); // +2: a moving thing, no history
    o.diff = vec4f(finite3(E), on.x);
    o.spec = vec4f(finite3(S), on.y);
    o.alb = vec4f(sqrt(P.diff), 1.0);
    o.depth = clamp(hit.t / 1200.0, 0.0, 0.99999);
  }
  col += hit.glow * u.res.w * 0.2; // a hint of airborne glow; bloom does the rest

  // smoke and gas clouds: analytic spheres of soft density, lit by overlapping dynamic lights.
  // They're packed last, so walk back from the end until the first non-smoke actor.
  let nA = actorCount();
  for (var j = 0u; j < nA; j++) {
    let i = nA - 1u - j;
    let ab = i * 6u;
    let Aa = dynBuf[ab];
    if (Aa.w < 9.5 || Aa.w > 10.5) { break; }
    let Ad = dynBuf[ab + 3u];
    let R = Ad.z;
    let oc = ro - Aa.xyz;
    let b = dot(oc, rd);
    let h2 = dot(oc, oc) - b * b;
    if (h2 > R * R) { continue; }
    let half = sqrt(R * R - h2);
    let t0 = max(-b - half, 0.0);
    let t1 = min(-b + half, hit.t);
    if (t1 <= t0) { continue; }
    let Ab = dynBuf[ab + 1u];
    let Ac = dynBuf[ab + 2u];
    let Ae = dynBuf[ab + 4u];
    let pm = ro + rd * (0.5 * (t0 + t1));
    let wisp = 0.45 + 0.9 * noise2(pm.xz * 1.3 + vec2f(pm.y * 0.7 + Ab.y, time() * 0.25 + Ab.y * 3.0));
    let tau = Ac.w * (t1 - t0) * (1.0 - h2 / (R * R)) * wisp;
    let a = 1.0 - exp(-tau);
    var E = vec3f(0.03, 0.03, 0.035) + ambientConst(pm, vec3f(0.0, 1.0, 0.0)) * 0.4;
    if (u.frame.z > 0.5) {
      let smMask = gridMask(DLGRID_V4, u.dlGrid, pm.xz);
      for (var w = 0u; w < 2u; w++) {
        var bits = select(smMask.x, smMask.y, w == 1u);
        let base = w * 32u;
        while (bits != 0u) {
          let k = countTrailingZeros(bits) + base; bits &= bits - 1u;
          let lp = dlightPos(k); let lv = lp.xyz - pm; let d2 = dot(lv, lv); let r2 = lp.w * lp.w;
          if (d2 < r2) { let lc4 = dlightCol(k); let win = 1.0 - d2 / r2; E += lc4.rgb * lc4.w * win * win * 9.0 / (d2 + 1.0); }
        }
      }
    }
    let sm = Ac.rgb * E + Ac.rgb * Ae.x;
    col = col * (1.0 - a) + sm * a;
    T *= 1.0 - a;
  }

  // player hidden behind something: draw an x-ray silhouette
  if (u.player.w > 0.5 && hit.id != -3) {
    let oc = ro - (u.player.xyz + vec3f(0.0, 0.95, 0.0));
    let b = dot(oc, rd);
    let cc = dot(oc, oc) - 1.6 * 1.6;
    let disc = b * b - cc;
    if (disc > 0.0) {
      var tp = max(-b - sqrt(disc), 0.0);
      let tEndP = -b + sqrt(disc);
      var hitP = false;
      for (var k = 0; k < 24; k++) {
        let d = playerParts(playerLocal(ro + rd * tp)).x;
        if (d < 0.004) { hitP = true; break; }
        tp += d;
        if (tp > tEndP) { break; }
      }
      if (hitP && tp > hit.t) { col = mix(col, vec3f(0.2, 0.9, 1.0), 0.45); T *= 0.55; }
    }
  }

  // brush cursor: analytic box overlay, dimmed where occluded by the scene
  if (u.curMin.w > 0.5) {
    let bmin = u.curMin.xyz; let bmax = u.curMax.xyz;
    let ird = 1.0 / select(rd, vec3f(1e-6), abs(rd) < vec3f(1e-6));
    let ta = (bmin - ro) * ird; let tb = (bmax - ro) * ird;
    let tn = min(ta, tb); let tfr = max(ta, tb);
    let tN = max(max(tn.x, tn.y), max(tn.z, 0.0));
    let tF = min(tfr.x, min(tfr.y, tfr.z));
    if (tF > tN) {
      let kind = u.curMax.w;
      var cc = vec3f(0.1, 0.9, 1.0);
      if (kind > 0.5 && kind < 1.5) { cc = vec3f(1.0, 0.15, 0.25); }
      if (kind > 1.5 && kind < 2.5) { cc = vec3f(1.0, 0.75, 0.1); }
      if (kind > 2.5) { cc = vec3f(0.6, 0.6, 0.7); }
      let occl = select(1.0, 0.3, tN > hit.t);
      let ph = ro + rd * tN;
      let qq = min(ph - bmin, bmax - ph);
      let mn = min(qq.x, min(qq.y, qq.z));
      let mxx = max(qq.x, max(qq.y, qq.z));
      let mid = qq.x + qq.y + qq.z - mn - mxx;
      let ew = 0.06 + tN * 0.0025;
      let edge = 1.0 - smoothstep(ew * 0.5, ew, mid);
      let thick = clamp((min(tF, hit.t) - tN) * 0.05, 0.0, 1.0);
      let a = (0.05 + 0.1 * thick) * occl;
      col = mix(col, cc, a);
      T *= 1.0 - a;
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
  o.direct = vec4f(finite3(col), rghOut);
  o.alb.w = T;
  return o;
}

// ---- one-bounce diffuse GI at quarter resolution: each half-res pixel picks one of its
// four full-res pixels (rotating every frame), reads exact 32-bit depth and octahedral
// normal from the G-buffer, and traces one cosine-weighted ray. Output: (Lb, valid).
@group(1) @binding(0) var gDepth: texture_depth_2d;
@group(1) @binding(1) var gDiffN: texture_2d<f32>; // .a = octN.x
@group(1) @binding(2) var gSpecN: texture_2d<f32>; // .a = octN.y

@fragment fn fsGI(vin: VSOut) -> @location(0) vec4f {
  let hp = vec2i(vin.pos.xy);
  let fd = vec2i(textureDimensions(gDepth));
  let k = (u32(u.frame.x) + u32(hp.x * 3 + hp.y * 5)) & 3u;
  let fp = min(hp * 2 + vec2i(i32(k & 1u), i32(k >> 1u)), fd - 1);
  let dn = textureLoad(gDepth, fp, 0);
  if (dn >= 0.99999) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let t = dn * 1200.0;
  let ndc = vec2f((f32(fp.x) + 0.5) / f32(fd.x) * 2.0 - 1.0, 1.0 - (f32(fp.y) + 0.5) / f32(fd.y) * 2.0);
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * ndc.x * tf * u.camRight.w + u.camUp.xyz * ndc.y * tf);
  let p = u.camPos.xyz + rd * t;
  let n = octDecode(vec2f(textureLoad(gDiffN, fp, 0).a, textureLoad(gSpecN, fp, 0).a));
  rinit(vin.pos.xy * 3.0 + vec2f(17.0, 5.0), u.frame.x);
  let range = select(45.0, 22.0, u.city.x < 0.0);
  let bd = cosineDir(n);
  var Lb = traceRadiance(p + n * 0.05, bd, range, 32, t, false);
  let lb = lum(Lb);
  if (lb > 4.0) { Lb *= 4.0 / lb; } // firefly clamp
  // Under the pipeline's diffuse convention (Lo = albedo * E), cosine-weighted MC estimate is Lb directly
  return vec4f(finite3(Lb), 1.0);
}

// 1-pixel pick pass: distance + normal of whatever is visible under the cursor
@fragment fn fsPick(vin: VSOut) -> @location(0) vec4f {
  let ro = u.camPos.xyz;
  let tf = u.camFwd.w;
  let nd = u.pick.xy;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * nd.x * tf * u.camRight.w + u.camUp.xyz * nd.y * tf);
  let h = march(ro, rd, primaryStart(ro, rd), 1200.0, i32(u.misc.y), false, 1.0, false);
  if (h.id == -2) { return vec4f(-1.0, 0.0, 0.0, 0.0); }
  var n = vec3f(0.0, 1.0, 0.0);
  if (h.id >= 0) { n = calcNormalFor(ro + rd * h.t, h.t, h.id); }
  return vec4f(h.t, n);
}
`;
