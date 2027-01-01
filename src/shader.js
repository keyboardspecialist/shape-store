// WGSL raymarcher split into five focused shader modules to minimize register
// pressure and maximize GPU occupancy:
//   SHADER_PREPASS   - quarter-res conservative cone depth pre-pass (fsPrepass)
//   SHADER_GEOM      - lean material-free primary raymarch -> gHit0/gHit1 + depth (fsGeom, fsPick)
//   SHADER_SHADE     - march-free primary surface shading + lighting -> 5-target G-buffer (fsShade)
//   SHADER_SHADOW    - lean material-free half-res shadow raymarch (fsShadow)
//   SHADER_SECONDARY - half-res reflection & quarter-res GI bounce raymarch (fsRefl, fsGI)

const F16_PREAMBLE_ON = `enable f16;\nalias hf = f16;\nalias hv2 = vec2<f16>;\nalias hv3 = vec3<f16>;\nalias hv4 = vec4<f16>;\n`;
const F16_PREAMBLE_OFF = `alias hf = f32;\nalias hv2 = vec2f;\nalias hv3 = vec3f;\nalias hv4 = vec4f;\n`;

export const U_STRUCT_WGSL = /* wgsl */ `
struct U {
  camPos: vec4f,   // xyz, time
  camFwd: vec4f,   // xyz, tan(fov/2)
  camRight: vec4f, // xyz, aspect
  camUp: vec4f,    // xyz, daytime (0 = night, 0.45 = dawn/dusk, 1 = bright day)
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
  deform: vec4f,   // crater count, simTime, floorY, extraCoopPlayers (0..3)
  // appended by the renderer
  prevPos: vec4f,  // previous frame camera (for reprojection)
  prevFwd: vec4f,
  prevRight: vec4f,
  prevUp: vec4f,
  frame: vec4f,    // frame index, lighting quality 0..3 (3 = analytical GI, no temporal), dynamic light count, history reset
  dlGrid: vec4f,   // 8x8 dynamic light grid: minX, minZ, invSpanX, invSpanZ
  crGrid: vec4f,   // 8x8 crater grid: minX, minZ, invSpanX, invSpanZ
  splitMeta: vec4f,  // x: splitCount (0=single, 2=2P L/R, 4=2x2 quad), y: activePlayers (1..4), z: allActorMaxY (0 if none), w: 0
  splitCam0: vec4f,  // viewport 0 camera origin xyz
  splitCam1: vec4f,  // viewport 1 camera origin xyz
  splitCam2: vec4f,  // viewport 2 camera origin xyz
  splitCam3: vec4f,  // viewport 3 camera origin xyz
  prevSplit0: vec4f, // viewport 0 previous camera origin xyz
  prevSplit1: vec4f, // viewport 1 previous camera origin xyz
  prevSplit2: vec4f, // viewport 2 previous camera origin xyz
  prevSplit3: vec4f, // viewport 3 previous camera origin xyz
  acGrid: vec4f,     // 8x8 actor grid: minX, minZ, invCellX, invCellZ (0 when no non-smoke actors)
  acBoundsY: vec4f,  // minY, maxY, bitcast<f32>(occLo), bitcast<f32>(occHi)
  jumpMin: vec4f,    // minX, minY, minZ, halfDiag
  jumpInv: vec4f,    // invSpanX, invSpanY, invSpanZ, active (>0.5 when baked)
  fogMin: vec4f,     // minX, minY, minZ, isCity (0=descent, 1=city)
  fogInv: vec4f,     // invSpanX, invSpanY, invSpanZ, active (>0.5 when baked)
};`;

const COMMON_SDF = U_STRUCT_WGSL + /* wgsl */ `

struct SplitView { vp: i32, isActive: bool, ro: vec3f, prevRo: vec3f, ndc: vec2f, asp: f32, uvMin: vec2f, uvMax: vec2f };

fn splitCamPos(vp: i32) -> vec3f {
  if (vp == 1) { return u.splitCam1.xyz; }
  if (vp == 2) { return u.splitCam2.xyz; }
  if (vp == 3) { return u.splitCam3.xyz; }
  return u.splitCam0.xyz;
}
fn splitPrevPos(vp: i32) -> vec3f {
  if (vp == 1) { return u.prevSplit1.xyz; }
  if (vp == 2) { return u.prevSplit2.xyz; }
  if (vp == 3) { return u.prevSplit3.xyz; }
  return u.prevSplit0.xyz;
}
fn splitView(uv: vec2f) -> SplitView {
  let sc = u.splitMeta.x;
  var sv: SplitView;
  if (sc < 1.5) {
    sv.vp = 0;
    sv.isActive = true;
    sv.ro = u.camPos.xyz;
    sv.prevRo = u.prevPos.xyz;
    sv.asp = u.camRight.w;
    sv.uvMin = vec2f(0.0, 0.0);
    sv.uvMax = vec2f(1.0, 1.0);
  } else if (sc < 3.0) {
    let right = uv.x >= 0.5;
    sv.vp = select(0, 1, right);
    sv.uvMin = vec2f(select(0.0, 0.5, right), 0.0);
    sv.uvMax = vec2f(select(0.5, 1.0, right), 1.0);
    sv.asp = u.camRight.w * 0.5;
    sv.ro = splitCamPos(sv.vp);
    sv.prevRo = splitPrevPos(sv.vp);
    sv.isActive = sv.vp < i32(u.splitMeta.y + 0.5);
  } else {
    let right = uv.x >= 0.5;
    let bot = uv.y >= 0.5;
    sv.vp = select(0, 1, right) + select(0, 2, bot);
    sv.uvMin = vec2f(select(0.0, 0.5, right), select(0.0, 0.5, bot));
    sv.uvMax = vec2f(select(0.5, 1.0, right), select(0.5, 1.0, bot));
    sv.asp = u.camRight.w;
    sv.ro = splitCamPos(sv.vp);
    sv.prevRo = splitPrevPos(sv.vp);
    sv.isActive = sv.vp < i32(u.splitMeta.y + 0.5);
  }
  let localUv = (uv - sv.uvMin) / (sv.uvMax - sv.uvMin);
  sv.ndc = vec2f(localUv.x * 2.0 - 1.0, 1.0 - localUv.y * 2.0);
  return sv;
}

struct Prim { a: vec4f, b: vec4f };
struct Mat { d: vec4f, e: vec4f };
// Compact 32B Prim (2 prims per 64B cache line):
//   a.xyz = center (or seg A) | a.w = u32(type:3 | op:2 | glowing:1 | mat:4 | f16(roundOrSegR):16)
//   b.xyz = half   (or seg B) | b.w = u32(yawU16:16 | f16(boundR * 1.005):16)
// Mat: d = color.rgb, emit | e = p0, p1, smoothK, lotId
fn primType(pr: Prim) -> u32 { return bitcast<u32>(pr.a.w) & 7u; }
fn primOp(pr: Prim) -> u32 { return (bitcast<u32>(pr.a.w) >> 3u) & 3u; }
fn primGlow(pr: Prim) -> bool { return (bitcast<u32>(pr.a.w) & 32u) != 0u; }
fn primMat(pr: Prim) -> u32 { return (bitcast<u32>(pr.a.w) >> 6u) & 15u; }
fn primRound(pr: Prim) -> f32 { return unpack2x16float(bitcast<u32>(pr.a.w) >> 16u).x; }
fn primYawU16(pr: Prim) -> u32 { return bitcast<u32>(pr.b.w) & 0xFFFFu; }
fn primBoundR(pr: Prim) -> f32 { return unpack2x16float(bitcast<u32>(pr.b.w) >> 16u).x; }
struct Light { p: vec4f, c: vec4f };
struct Actor { a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f, f: vec4f };

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> prims: array<Prim>;
@group(0) @binding(2) var<storage, read> cells: array<vec4u>;
@group(0) @binding(3) var<storage, read> primIdx: array<u32>;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<storage, read> lightIdx: array<u32>;
@group(0) @binding(6) var<storage, read> cellMaxY: array<f32>; // fine cells, then macro cells
@group(0) @binding(7) var<storage, read> mats: array<Mat>;

// All dynamic data is packed as flat vec4f into binding 8 (direct 16-byte loads, no 96-byte struct copies):
//   0..1535    : 256 Actors (6 vec4f each: +0 a, +1 b, +2 c, +3 d, +4 e, +5 f)
//   1536..1631 : 48 dynamic lights (2 vec4f each: pos/rad, rgb/intensity)
//   1632..1727 : 48 craters (2 vec4f each: (cx,cy,cz,r), (birthTime,0,0,0))
//   1728..1983 : 256 compact SoA actor bounds (1 vec4f each: xyz=center, w=signed radius; 0=smoke, <0=non-shadow FX)
//   1984..2015 : 8x8 dynamic light 48-bit mask grid (32 vec4f = 64 x vec2u)
//   2016..2047 : 8x8 crater 48-bit mask grid (32 vec4f = 64 x vec2u)
//   2048..2065 : 3 extra co-op players P2..P4 (6 vec4f each: p, p2, gear, gear2, gearR, gearR2)
//   2066..2193 : 8x8 actor 256-bit mask grid (128 vec4f = 64 cells x 2 vec4f = 8 u32/cell)
//   2194..2195 : 256-bit shadow-caster mask (2 vec4f = 8 u32)
@group(0) @binding(8) var<storage, read> dynBuf: array<vec4f>;
@group(0) @binding(9) var sdfVolTex: texture_3d<f32>;
@group(0) @binding(10) var sdfVolSamp: sampler;
@group(0) @binding(11) var sdfTexArr: texture_2d_array<f32>;
@group(0) @binding(12) var sdfTexSamp: sampler;
@group(0) @binding(13) var jumpTex: texture_3d<f32>;
@group(0) @binding(14) var fogVolTex: texture_3d<f32>;
const DLIGHT_V4 = 1536u;
const CRATER_V4 = 1632u;
const BOUNDS_V4 = 1728u;
const DLGRID_V4 = 1984u;
const CRGRID_V4 = 2016u;
const COOP_V4   = 2048u;
const ACGRID_V4 = 2066u;
const SHMASK_V4 = 2194u;
const RIG_HDR_V4  = 2196u; // 68 slots x 2 vec4f (h0: start, count, boundR, flags; h1: boundCenter/origCom.xyz, 0)
const RIG_PRIM_V4 = 2332u; // 1536 prims x 4 vec4f (64B/prim: rig prim OR live-SDF world Prim+Mat)
const FOW_META_V4 = 8476u; // (w, h, invTileSize, active)
const FOW_BITS_V4 = 8477u; // 128 vec4f = 512 u32 = 128x128 explored dungeon tile bitmask
const FOW_VIS_V4  = 8605u; // 128 vec4f = 512 u32 = 128x128 live wall-aware LOS tile bitmask
const VBEAM_META_V4 = 8733u; // (count, gain, 0, 0) — R3V Ray-Ray analytical volumetric beams
const VBEAM_DATA_V4 = 8734u; // 32 beams x 3 vec4f: +0=(ax,ay,az,w0), +1=(bx,by,bz,w1), +2=(r,g,b,scatter)

fn sampleFogVol(p: vec3f) -> vec4f {
  if (u.fogInv.w < 0.5) { return vec4f(0.0); }
  let uvw = (p - u.fogMin.xyz) * u.fogInv.xyz;
  if (any(uvw < vec3f(0.0)) || any(uvw > vec3f(1.0))) { return vec4f(0.0); }
  return textureSampleLevel(fogVolTex, sdfVolSamp, uvw, 0.0);
}

fn qrot(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }

fn sdRigCone(p: vec3f, r: f32, h: f32) -> f32 {
  let q = vec2f(length(p.xz), p.y);
  let k1 = vec2f(0.0, h);
  let k2 = vec2f(-r, 2.0 * h);
  let ca = vec2f(q.x - min(q.x, select(r, 0.0, q.y > 0.0)), abs(q.y) - h);
  let cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / max(dot(k2, k2), 1e-6), 0.0, 1.0);
  let s = select(1.0, -1.0, cb.x < 0.0 && ca.y < 0.0);
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}

fn sampleRigVolume(lp: vec3f, half: vec3f, slot: f32) -> vec4f {
  let dims = vec3f(textureDimensions(sdfVolTex));
  let numSlots = max(1.0, dims.z / 64.0);
  let uvw = clamp(lp / max(half * 2.0, vec3f(1e-4)) + vec3f(0.5), vec3f(0.008), vec3f(0.992));
  let zA = (floor(slot + 0.5) + uvw.z) / numSlots;
  return textureSampleLevel(sdfVolTex, sdfVolSamp, vec3f(uvw.x, uvw.y, zA), 0.0);
}

fn sdRigVolume(lp: vec3f, half: vec3f, slot: f32) -> f32 {
  let bd = sdBox(lp, half, 0.0);
  let s = sampleRigVolume(lp, half, slot);
  let sc = min(half.x, min(half.y, half.z));
  if (bd > 0.0) { return bd + max(s.a * sc, 0.0); }
  return s.a * sc;
}

fn applyRigOp(a: f32, aHit: f32, d: f32, dHit: f32, op: u32, k: f32, emitStr: f32) -> vec2f {
  if (op == 0u) {
    return select(vec2f(a, aHit), vec2f(d, dHit), d < a);
  } else if (op == 1u) {
    let kk = max(k, 0.001);
    let h = clamp(0.5 + 0.5 * (a - d) / kk, 0.0, 1.0);
    return vec2f(mix(a, d, h) - kk * h * (1.0 - h), select(aHit, dHit, d < a));
  } else if (op == 2u) {
    let useCut = (-d > a) && (emitStr > 0.05);
    return vec2f(max(a, -d), select(aHit, dHit, useCut));
  } else if (op == 3u) {
    let kk = max(k, 0.001);
    let h = clamp(0.5 - 0.5 * (a + d) / kk, 0.0, 1.0);
    let useCut = (-d > a) && (emitStr > 0.05);
    return vec2f(mix(a, -d, h) + kk * h * (1.0 - h), select(aHit, dHit, useCut));
  } else if (op == 4u) {
    return vec2f(max(a, d), select(aHit, dHit, d > a));
  } else {
    let kk = max(k, 0.001);
    let h = clamp(0.5 - 0.5 * (a - d) / kk, 0.0, 1.0);
    return vec2f(mix(a, d, h) + kk * h * (1.0 - h), select(aHit, dHit, d > a));
  }
}

fn evalRigDist(q: vec3f, slot: u32) -> vec2f {
  let h0 = dynBuf[RIG_HDR_V4 + slot * 2u];
  let cnt = u32(h0.y + 0.5);
  if (cnt == 0u) { return vec2f(1e5, -1.0); }
  let h1 = dynBuf[RIG_HDR_V4 + slot * 2u + 1u];
  let bd = length(q - h1.xyz) - h0.z;
  if (bd > 0.35) { return vec2f(bd, -1.0); }
  let start = u32(h0.x + 0.5);
  var res = vec2f(1e5, -1.0);
  var grp = vec2f(1e5, -1.0);
  var grpOp = 0u;
  var grpK = 0.04;
  var grpEmit = 0.0;
  var hasGrp = false;
  for (var i = 0u; i < cnt; i++) {
    let absIdx = start + i;
    let b = RIG_PRIM_V4 + absIdx * 4u;
    let v0 = dynBuf[b];
    let v2 = dynBuf[b + 2u];
    let v3 = dynBuf[b + 3u];
    let fl = bitcast<u32>(v0.w);
    let shape = fl & 7u;
    let op = (fl >> 3u) & 7u;
    let mirror = (fl & 64u) != 0u;
    let inGrp = (fl & 2048u) != 0u;
    var qq = q;
    if (mirror) { qq.x = abs(qq.x); }
    if (op == 0u || op == 1u) {
      if (!inGrp && hasGrp) {
        res = applyRigOp(res.x, res.y, grp.x, grp.y, grpOp, grpK, grpEmit);
        hasGrp = false;
      }
      let bestD = select(res.x, grp.x, inGrp && hasGrp);
      let k = select(0.0, max(v3.w, 0.001), op == 1u);
      let prBound = select(length(v2.xyz) + select(v2.w, 0.0, shape == 7u), v2.x + v2.y + v2.w, shape == 2u || shape == 4u);
      let dv = qq - v0.xyz;
      let thr = prBound + bestD + k;
      if (thr <= 0.0 || dot(dv, dv) > thr * thr) {
        if (!inGrp) {
          grp = vec2f(1e5, -1.0);
          grpOp = op; grpK = v3.w; grpEmit = v3.z; hasGrp = true;
        }
        continue;
      }
    }
    let v1 = dynBuf[b + 1u];
    let lp = qrot(v1, qq - v0.xyz);
    var d = 1e5;
    if (shape == 0u) { d = sdBox(lp, v2.xyz, v2.w); }
    else if (shape == 1u) { d = length(lp) - v2.x; }
    else if (shape == 2u) { d = sdSeg(lp, vec3f(0.0, -v2.y, 0.0), vec3f(0.0, v2.y, 0.0), v2.x); }
    else if (shape == 3u) { d = sdCyl(lp, v2.x, v2.y) - v2.w; }
    else if (shape == 4u) { d = length(vec2f(length(lp.xz) - v2.x, lp.y)) - v2.y; }
    else if (shape == 5u) { d = sdRigCone(lp, v2.x, v2.y) - v2.w; }
    else if (shape == 6u) { d = sdPrism(lp, v2.xyz); }
    else { d = sdRigVolume(lp, v2.xyz, v2.w); }
    if (inGrp && hasGrp) {
      grp = applyRigOp(grp.x, grp.y, d, f32(absIdx), op, v3.w, v3.z);
    } else {
      if (hasGrp) {
        res = applyRigOp(res.x, res.y, grp.x, grp.y, grpOp, grpK, grpEmit);
        hasGrp = false;
      }
      if (op <= 1u) {
        grp = vec2f(d, f32(absIdx));
        grpOp = op; grpK = v3.w; grpEmit = v3.z; hasGrp = true;
      } else {
        res = applyRigOp(res.x, res.y, d, f32(absIdx), op, v3.w, v3.z);
      }
    }
  }
  if (hasGrp) {
    res = applyRigOp(res.x, res.y, grp.x, grp.y, grpOp, grpK, grpEmit);
  }
  return res;
}

// Live-SDF collapsing building chunk evaluator: evaluates real world Prim+Mat
// entries stored in RIG_PRIM_V4 in the chunk's rotating rigid-body frame.
fn evalChunkDist(q: vec3f, slot: u32) -> vec2f {
  let h0 = dynBuf[RIG_HDR_V4 + slot * 2u];
  let cnt = u32(h0.y + 0.5);
  if (cnt == 0u) { return vec2f(1e5, -1.0); }
  let bd = length(q) - h0.z;
  if (bd > 0.35) { return vec2f(bd, -1.0); }
  let start = u32(h0.x + 0.5);
  var d = 1e5;
  var hitIdx = -1.0;
  for (var i = 0u; i < cnt; i++) {
    let absIdx = start + i;
    let b = RIG_PRIM_V4 + absIdx * 4u;
    let pr = Prim(dynBuf[b], dynBuf[b + 1u]);
    let op = primOp(pr);
    let tp = primType(pr);
    let ctr = select(pr.a.xyz, 0.5 * (pr.a.xyz + pr.b.xyz), tp == 6u);
    let dv = q - ctr;
    let br = primBoundR(pr);
    var need = d;
    if (op == 1u) { need = -d; }
    else if (op == 2u) { need = d + dynBuf[b + 3u].z; }
    let thr = br + need;
    if (thr <= 0.0 || dot(dv, dv) > thr * thr) { continue; }
    let dp = primDist(q, pr);
    if (op == 0u) {
      if (dp < d) { d = dp; hitIdx = f32(absIdx); }
    } else if (op == 1u) {
      if (-dp > d) {
        d = -dp;
        if (primMat(pr) == 8u) { hitIdx = f32(absIdx); }
      }
    } else {
      let kk = max(dynBuf[b + 3u].z, 1e-3);
      let h = clamp(0.5 + 0.5 * (d - dp) / kk, 0.0, 1.0);
      d = mix(d, dp, h) - kk * h * (1.0 - h);
      if (dp < d + kk * 0.25) { hitIdx = f32(absIdx); }
    }
  }
  return vec2f(d, hitIdx);
}

struct PlayerData { p: vec4f, p2: vec4f, g: vec4f, g2: vec4f, r: vec4f, r2: vec4f };
fn coopPlayerCount() -> i32 { return 1 + clamp(i32(u.deform.w + 0.5), 0, 3); }
fn loadPlayerPos(pi: i32) -> vec4f {
  if (pi == 0) { return u.player; }
  return dynBuf[COOP_V4 + u32(pi - 1) * 6u];
}

fn fowBitAt(base: u32, ix: i32, iz: i32, w: i32, h: i32) -> f32 {
  if (ix < 0 || iz < 0 || ix >= w || iz >= h) { return 0.0; }
  let bit = u32(iz * 128 + ix);
  let v4 = dynBuf[base + (bit >> 7u)];
  let word = bitcast<u32>(v4[(bit >> 5u) & 3u]);
  return select(0.0, 1.0, (word & (1u << (bit & 31u))) != 0u);
}

// Lean explored-only Fog of War query (ONLY reads FOW_BITS, skips FOW_VIS & co-op player sqrt loop)
fn fowExploredAt(xz: vec2f) -> f32 {
  let fm = dynBuf[FOW_META_V4];
  if (fm.w < 0.5) { return 1.0; }
  let fw = i32(fm.x + 0.5);
  let fh = i32(fm.y + 0.5);
  let gx = xz.x * fm.z - 0.5;
  let gz = xz.y * fm.z - 0.5;
  let ix = i32(floor(gx));
  let iz = i32(floor(gz));
  let fx = fract(gx);
  let fz = fract(gz);
  let e00 = fowBitAt(FOW_BITS_V4, ix, iz, fw, fh);
  let e10 = fowBitAt(FOW_BITS_V4, ix + 1, iz, fw, fh);
  let e01 = fowBitAt(FOW_BITS_V4, ix, iz + 1, fw, fh);
  let e11 = fowBitAt(FOW_BITS_V4, ix + 1, iz + 1, fw, fh);
  return mix(mix(e00, e10, fx), mix(e01, e11, fx), fz);
}

// Wall-aware 3-state Fog of War for Descent dungeons:
//   .x = liveVision (1.0 ONLY inside tiles with current wall-aware LOS + sight range, 0.0 behind walls)
//   .y = exploredMemory (1.0 inside explored tiles, smoothly fading to 0.0 shroud on unexplored rooms)
fn fowAt(xz: vec2f) -> vec2f {
  let fm = dynBuf[FOW_META_V4];
  if (fm.w < 0.5) { return vec2f(1.0, 1.0); }
  let fw = i32(fm.x + 0.5);
  let fh = i32(fm.y + 0.5);
  let gx = xz.x * fm.z - 0.5;
  let gz = xz.y * fm.z - 0.5;
  let ix = i32(floor(gx));
  let iz = i32(floor(gz));
  let fx = fract(gx);
  let fz = fract(gz);
  let e00 = fowBitAt(FOW_BITS_V4, ix, iz, fw, fh);
  let e10 = fowBitAt(FOW_BITS_V4, ix + 1, iz, fw, fh);
  let e01 = fowBitAt(FOW_BITS_V4, ix, iz + 1, fw, fh);
  let e11 = fowBitAt(FOW_BITS_V4, ix + 1, iz + 1, fw, fh);
  let expMem = mix(mix(e00, e10, fx), mix(e01, e11, fx), fz);
  if (expMem < 0.005) { return vec2f(0.0, 0.0); }

  let v00 = fowBitAt(FOW_VIS_V4, ix, iz, fw, fh);
  let v10 = fowBitAt(FOW_VIS_V4, ix + 1, iz, fw, fh);
  let v01 = fowBitAt(FOW_VIS_V4, ix, iz + 1, fw, fh);
  let v11 = fowBitAt(FOW_VIS_V4, ix + 1, iz + 1, fw, fh);
  let visMem = mix(mix(v00, v10, fx), mix(v01, v11, fx), fz);
  if (visMem < 0.005) { return vec2f(0.0, expMem); }

  var minD2 = 1e9;
  let np = coopPlayerCount();
  for (var pi = 0; pi < np; pi++) {
    let pp = loadPlayerPos(pi);
    if (pp.w > 0.5) {
      let d = xz - pp.xz;
      minD2 = min(minD2, dot(d, d));
    }
  }
  let radVis = 1.0 - smoothstep(13.0, 18.5, sqrt(minD2));
  let liveVis = smoothstep(0.08, 0.52, visMem) * radVis;
  return vec2f(liveVis, max(liveVis, expMem));
}

// Conservative pre-march wall-aware Fog-of-War early ray rejection for Descent top-down views.
// Uses expBits directly (which is a superset of live wall-aware LOS) so unexplored rooms
// right behind a thin wall next to the player are immediately rejected at 0 march steps!
fn fowRayShrouded(ro: vec3f, rd: vec3f) -> bool {
  if (u.city.x >= 0.0 || rd.y >= -0.05) { return false; }
  let fm = dynBuf[FOW_META_V4];
  if (fm.w < 0.5) { return false; }
  let topY = max(u.grid.w + 0.5, 4.0);
  let tHi = max((topY - ro.y) / rd.y, 0.0);
  let tLo = max((-1.0 - ro.y) / rd.y, tHi);
  let a = (ro + rd * tHi).xz;
  let b = (ro + rd * tLo).xz;
  let ab = b - a;
  let fw = i32(fm.x + 0.5);
  let fh = i32(fm.y + 0.5);
  let span = length(ab) * fm.z;
  let nSteps = clamp(i32(ceil(span)) + 1, 2, 12);
  let invN = 1.0 / f32(nSteps - 1);
  for (var k = 0; k < nSteps; k++) {
    let pt = a + ab * (f32(k) * invN);
    let gx = pt.x * fm.z - 0.5;
    let gz = pt.y * fm.z - 0.5;
    let ix = i32(floor(gx));
    let iz = i32(floor(gz));
    if (fowBitAt(FOW_BITS_V4, ix, iz, fw, fh) > 0.5 || fowBitAt(FOW_BITS_V4, ix + 1, iz, fw, fh) > 0.5 ||
        fowBitAt(FOW_BITS_V4, ix, iz + 1, fw, fh) > 0.5 || fowBitAt(FOW_BITS_V4, ix + 1, iz + 1, fw, fh) > 0.5) {
      return false;
    }
  }
  return true;
}
fn loadPlayerP2(pi: i32) -> vec4f {
  if (pi == 0) { return u.player2; }
  return dynBuf[COOP_V4 + u32(pi - 1) * 6u + 1u];
}
fn loadPlayer(pi: i32) -> PlayerData {
  if (pi == 0) { return PlayerData(u.player, u.player2, u.gear, u.gear2, u.gearR, u.gearR2); }
  let b = COOP_V4 + u32(pi - 1) * 6u;
  return PlayerData(dynBuf[b], dynBuf[b + 1u], dynBuf[b + 2u], dynBuf[b + 3u], dynBuf[b + 4u], dynBuf[b + 5u]);
}
fn playerIdFromIdx(pi: i32) -> f32 { return select(-4.0 - f32(pi), -3.0, pi == 0); }
fn playerIdxFromId(id: i32) -> i32 {
  if (id == -3) { return 0; }
  if (id <= -5 && id >= -7) { return -4 - id; }
  return -1;
}
fn playerAccentCol(pi: i32) -> vec3f {
  if (pi == 1) { return vec3f(1.0, 0.16, 0.43); }
  if (pi == 2) { return vec3f(0.22, 1.0, 0.12); }
  if (pi == 3) { return vec3f(1.0, 0.82, 0.16); }
  return vec3f(0.2, 0.9, 1.0);
}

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

const MACRO = 8;
const BAND = 2.0;   // vertical band height for prims, must match accel.js
const INV_BAND = 0.5;
const LBAND = 24.0; // vertical band height for static lights, must match accel.js
const PI = 3.14159265;
const MOON_DIR = vec3f(-0.52, 0.42, 0.74);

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
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn dayAmt() -> f32 { return clamp(u.camUp.w, 0.0, 1.0); }
fn skyLightDir() -> vec3f {
  let d = dayAmt();
  if (d < 0.001) { return normalize(MOON_DIR); }
  let dawn = vec3f(-0.84, 0.24, 0.48);
  let noon = vec3f(-0.44, 0.80, 0.40);
  return normalize(mix(mix(MOON_DIR, dawn, smoothstep(0.0, 0.42, d)), noon, smoothstep(0.35, 1.0, d)));
}
fn moonCol() -> vec3f {
  let night = select(vec3f(0.07, 0.08, 0.15), vec3f(0.02, 0.02, 0.04), u.city.x < 0.0);
  let d = dayAmt();
  if (d < 0.001 || u.city.x < 0.0) { return night; }
  let dawn = vec3f(1.55, 0.76, 0.38);
  let noon = vec3f(2.05, 1.94, 1.78);
  let sun = mix(dawn, noon, smoothstep(0.32, 0.88, d));
  return mix(night, sun, smoothstep(0.05, 0.45, d));
}
fn finite3(v: vec3f) -> vec3f {
  let b = bitcast<vec3u>(v) & vec3u(0x7f800000u);
  if (any(b == vec3u(0x7f800000u))) { return vec3f(0.0); }
  return max(v, vec3f(0.0));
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
  let i = floor(p); let f = hv2(fract(p));
  let w = f * f * (hv2(3.0) - hv2(2.0) * f);
  let a = hf(hash21(i)); let b = hf(hash21(i + vec2f(1.0, 0.0)));
  let c = hf(hash21(i + vec2f(0.0, 1.0))); let d = hf(hash21(i + vec2f(1.0, 1.0)));
  return f32(mix(mix(a, b, w.x), mix(c, d, w.x), w.y));
}
fn fbm2(p0: vec2f) -> f32 {
  var p = p0; var a = hf(0.5); var s = hf(0.0);
  for (var i = 0; i < 4; i++) { s += a * hf(noise2(p)); p = p * 2.03 + vec2f(1.7, 9.2); a *= hf(0.5); }
  return f32(s);
}
fn fbm2_2(p: vec2f) -> f32 {
  return f32((hf(noise2(p)) + hf(0.5) * hf(noise2(p * 2.03 + vec2f(1.7, 9.2)))) * hf(0.625));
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
fn sdTapSeg(p: vec3f, a: vec3f, b: vec3f, r0: f32, r1: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - mix(r0, r1, h);
}
fn smin(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0) / max(k, 1e-5);
  return min(a, b) - h * h * k * 0.25;
}
fn sdPrism(q: vec3f, h: vec3f) -> f32 {
  let n = normalize(vec2f(2.0 * h.y, h.z));
  let pl = dot(vec2f(abs(q.z), q.y), n) - dot(vec2f(h.z, -h.y), n);
  return max(sdBox(q, h, 0.0), pl);
}

fn toLocal(p: vec3f, pr: Prim) -> vec3f {
  let d = p - pr.a.xyz;
  let y = primYawU16(pr);
  if (y == 0u) { return d; }
  let ang = f32(y) * 9.587379924e-5;
  let c = cos(ang); let s = sin(ang);
  return vec3f(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
}
fn dirToLocal(n: vec3f, pr: Prim) -> vec3f {
  let y = primYawU16(pr);
  if (y == 0u) { return n; }
  let ang = f32(y) * 9.587379924e-5;
  let c = cos(ang); let s = sin(ang);
  return vec3f(n.x * c - n.z * s, n.y, n.x * s + n.z * c);
}
fn dirToWorld(v: vec3f, pr: Prim) -> vec3f {
  let y = primYawU16(pr);
  if (y == 0u) { return v; }
  let ang = f32(y) * 9.587379924e-5;
  let c = cos(ang); let s = sin(ang);
  return vec3f(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

// ---- players (P1..P4 articulated organic human 4-class SDF character rigs — lean GPU eval, CPU non-linear curves!)
struct PRig {
  chest: vec3f, head: vec3f,
  sR: vec3f, eR: vec3f, hR: vec3f,
  sL: vec3f, eL: vec3f, hL: vec3f,
  w: vec3f, side: vec3f,
  hipL: vec3f, knL: vec3f, ftL: vec3f,
  hipR: vec3f, knR: vec3f, ftR: vec3f,
  torsoYaw: f32, sideBank: f32, swingWgt: f32,
  bulk: f32, cls: i32,
};
var<private> pRayMask: u32 = 0u;
var<private> pRigs: array<PRig, 4>;
var<private> pRigMask: u32 = 0u;

fn playerLocal(p: vec3f, D: PlayerData) -> vec3f {
  let q = p - D.p.xyz;
  let c = cos(D.p2.x); let s = sin(D.p2.x);
  return vec3f(q.x * c - q.z * s, q.y, q.x * s + q.z * c); // +z = facing
}
fn playerDistOne(p: vec3f, D: PlayerData, pi: i32) -> f32 {
  let bound = length(p - (D.p.xyz + vec3f(0.0, 1.0, 0.0))) - 1.95;
  if (bound > 0.3) { return bound; }
  var R: PRig;
  if (pi >= 0 && pi < 4 && (pRigMask & (1u << u32(pi))) != 0u) {
    R = pRigs[u32(pi)];
  } else {
    R = buildPlayerRig(D);
  }
  return playerParts(playerLocal(p, D), D, pi, R).x;
}
fn buildPlayerRig(D: PlayerData) -> PRig {
  let sp = clamp(D.p2.z, 0.0, 1.2);
  let ph = D.p2.y;
  let gb = i32(D.g.y + 0.5);
  let cls = i32(D.g2.w + 0.5);
  let wl = i32(D.g2.x + 0.5);

  // Unpack CPU-evaluated non-linear motion & attack curves (ZERO pow/exp, minimal trig on GPU!)
  let mBits = u32(max(D.p2.w, 0.0) + 0.5);
  let hasMeta = D.p2.w > 1.5;
  let fwdLean = select(sp * 0.34, ((f32(mBits & 255u) / 255.0) * 2.0 - 1.0) * 0.68, hasMeta);
  let sideBank = select(0.0, ((f32((mBits >> 8u) & 255u) / 255.0) * 2.0 - 1.0) * 0.38, hasMeta);
  let atkTwist = select(0.0, ((f32((mBits >> 16u) & 255u) / 255.0) * 2.0 - 1.0) * 0.85, hasMeta);

  let sBits = u32(max(D.g2.z, 0.0) + 0.5);
  let hasSwing = D.g2.z > 1.5;
  let swAng = select(0.0, ((f32(sBits & 255u) / 255.0) - 0.5) * 4.0, hasSwing);
  let swPitch = select(-0.2, ((f32((sBits >> 8u) & 255u) / 255.0) - 0.5) * 2.8, hasSwing);
  let swWgt = select(clamp(D.g2.z, 0.0, 1.0), f32((sBits >> 16u) & 15u) / 15.0, hasSwing);
  let swMode = select(0u, (sBits >> 20u) & 15u, hasSwing);
  let isDashPose = swMode == 7u && swWgt > 0.05;
  let dashW = select(0.0, swWgt, isDashPose);

  var r: PRig;
  r.cls = cls;
  r.swingWgt = swWgt;
  let clsBulk = select(select(select(1.00, 0.90, cls == 1), 1.05, cls == 2), 1.10, cls == 3);
  r.bulk = clsBulk * select(select(1.0, 0.96, gb == 5), 1.07, gb == 4);
  let b = r.bulk;

  // Natural asymmetric gait bounce, hip sway, idle breathing & expressive class-specific bladed combat stances!
  let sPh = sin(ph);
  let cPh = cos(ph);
  let idleW = clamp(1.0 - sp * 2.6, 0.0, 1.0) * (1.0 - dashW);
  let breath = sin(time() * 2.3 + f32(cls) * 1.4) * 0.016 * idleW;
  let bounce = (-0.058 * (2.0 * cPh * cPh - 1.0) + 0.028 * sPh * cPh) * sp;
  let hipSway = sPh * 0.036 * sp + select(-0.018, 0.024, cls == 1) * idleW;
  let idleYaw = select(select(select(-0.24, 0.18, cls == 1), -0.20, cls == 2), -0.15, cls == 3) * idleW;
  let torsoYaw = clamp(-sPh * 0.28 * sp + idleYaw + atkTwist, -0.92, 0.92);
  let cT = 1.0 - 0.45 * torsoYaw * torsoYaw;

  r.torsoYaw = torsoYaw;
  r.sideBank = sideBank;

  // Articulated spine (pelvis -> forward-leaning athletic chest -> gaze-stabilized head)
  let leanDrop = abs(fwdLean) * 0.09 + idleW * 0.035;
  let pelv = vec3f(hipSway, 0.92 + bounce - leanDrop * 0.35 + breath * 0.35, 0.0);
  r.chest = pelv + vec3f(-sideBank * 0.30, 0.35 - leanDrop * 0.55 + breath, fwdLean * 0.44 + 0.03);
  r.head = r.chest + vec3f(-sideBank * 0.16, 0.345 - abs(fwdLean) * 0.04, fwdLean * 0.24 + 0.02);

  // Broad athletic shoulders rotating cleanly with torso twist
  let ax = 0.232 * b;
  r.sR = r.chest + vec3f( ax * cT, 0.105 - sideBank * 0.14, -ax * torsoYaw);
  r.sL = r.chest + vec3f(-ax * cT, 0.105 + sideBank * 0.14,  ax * torsoYaw);

  // Wide athletic human stance (bent knees + staggered feet when idle, high knee drive on sprint, low lunge on dash!)
  let lx = 0.114 * b;
  r.hipL = pelv + vec3f(-lx, -0.02,  sPh * 0.028 * sp + 0.025 * idleW);
  r.hipR = pelv + vec3f( lx, -0.02, -sPh * 0.028 * sp - 0.025 * idleW);
  let atkLunge = clamp(fwdLean, 0.0, 0.8) * 0.22 * swWgt * (1.0 - dashW);
  let zL0 = sPh * 0.48 * sp + (0.165 * idleW + atkLunge);
  let zR0 = -sPh * 0.48 * sp + (-0.145 * idleW - atkLunge * 0.8);
  let zL = mix(zL0,  0.34, dashW);
  let zR = mix(zR0, -0.46, dashW);
  let cLift = cPh * 0.94 + sPh * 0.34;
  let lL0 = max(0.0, cLift); let lR0 = max(0.0, -cLift);
  let liftL = mix(lL0 * lL0 * 0.28 * sp, 0.04, dashW);
  let liftR = mix(lR0 * lR0 * 0.28 * sp, 0.26, dashW);
  r.ftL = vec3f(-lx - 0.036 * idleW - 0.018 + hipSway * 0.25, 0.065 + liftL, zL);
  r.ftR = vec3f( lx + 0.042 * idleW + 0.018 + hipSway * 0.25, 0.065 + liftR, zR);
  r.knL = mix(r.hipL, r.ftL, 0.47) + vec3f(-0.028, 0.035 + liftL * 0.26, 0.125 + max(0.0, zL) * 0.38 + liftL * 0.72 + dashW * 0.14);
  r.knR = mix(r.hipR, r.ftR, 0.47) + vec3f( 0.028, 0.035 + liftR * 0.26, 0.125 + max(0.0, zR) * 0.38 + liftR * 0.72);

  // Expressive class-specific idle weapon holds + athletic pumping sprint arms!
  let armPump = sPh * 0.44 * sp;
  let armUp = max(0.0, sPh) * 0.16 * sp;
  let armUpL = max(0.0, -sPh) * 0.16 * sp;
  var hLRun = r.sL + vec3f(-0.065, -0.34 + armUpL, -armPump + 0.16 + sp * 0.10);
  var hRRun = r.sR + vec3f( 0.065, -0.34 + armUp,   armPump + 0.16 + sp * 0.10);
  var hLIdle = r.chest + vec3f(-0.18 * b, -0.14 + breath * 1.4, 0.24);
  var hRIdle = r.chest + vec3f( 0.22 * b, -0.17 + breath * 1.4, 0.28);
  var w = normalize(vec3f(-0.28, -0.22, 0.93));
  if (cls == 1) {
    hLIdle = r.chest + vec3f(-0.26 * b, -0.12 + breath * 1.5, 0.22);
    hRIdle = r.chest + vec3f( 0.16 * b, -0.04 + breath * 1.5, 0.32);
    w = normalize(vec3f(-0.12, 0.18, 0.97));
  } else if (cls == 2) {
    hLIdle = r.chest + vec3f(-0.26 * b, -0.24 + breath * 1.2, 0.14);
    hRIdle = r.chest + vec3f( 0.26 * b, -0.22 + breath * 1.2, 0.26);
    w = normalize(vec3f(0.06, -0.26, 0.96));
  } else if (cls == 3) {
    hLIdle = r.chest + vec3f(-0.08 * b, -0.14 + breath * 1.2, 0.38);
    hRIdle = r.chest + vec3f( 0.18 * b, -0.15 + breath * 1.2, 0.32);
    w = normalize(vec3f(-0.34, -0.16, 0.92));
  }
  var hL = mix(hLRun, hLIdle, idleW);
  var hR = mix(hRRun, hRIdle, idleW);

  if (swWgt > 0.01) {
    if (isDashPose) {
      // Mode 7: Low cyber-sprint ninja dash crouch — both arms & blade swept dramatically back!
      hR = mix(hR, r.sR + vec3f( 0.14, -0.20, -0.46), dashW);
      hL = mix(hL, r.sL + vec3f(-0.16, -0.18, -0.42), dashW);
      w = normalize(mix(w, vec3f(0.18, -0.12, -0.97), dashW));
    } else if (swMode == 6u) {
      // Mode 6: LAN BROADCAST / SQUAD UPLINK / HEAL CHANNEL — heroic skyward double-arm V-beacon salute!
      let spread = clamp(swAng, 0.0, 1.2);
      let lift = clamp(swPitch, -0.4, 1.4);
      hR = mix(hR, r.chest + vec3f( ax + 0.18 * spread, 0.06 + 0.44 * lift, 0.14), swWgt);
      hL = mix(hL, r.chest + vec3f(-ax - 0.18 * spread, 0.06 + 0.44 * lift, 0.14), swWgt);
      w = normalize(mix(w, normalize(vec3f(0.28, 0.92, 0.25)), swWgt));
    } else if (swMode == 5u) {
      // Mode 5: RADIAL SHOCKWAVE / SYSTEM CRASH / SEISMIC SLAM — tight chest cross -> explosive wide double-arm fling!
      let openAmt = clamp(swAng, -1.0, 1.7);
      let xSpread = select(0.06 * b, ax + 0.34 * clamp(openAmt, 0.0, 1.4), openAmt > 0.0);
      let zReach = select(0.28, 0.14, openAmt > 0.0);
      let yOff = select(-0.04, -0.06 + swPitch * 0.24, openAmt > 0.0);
      hR = mix(hR, r.chest + vec3f( xSpread, yOff, zReach), swWgt);
      hL = mix(hL, r.chest + vec3f(-xSpread, yOff, zReach), swWgt);
      w = normalize(mix(w, normalize(vec3f(select(-0.4, 0.85, openAmt > 0.0), swPitch * 0.5, 0.35)), swWgt));
    } else if (swMode == 4u) {
      // Mode 4: 360-DEG WHIRLWIND / TEMPEST SPIN — wide-arm horizontal blade tornado!
      let spinA = swAng * 1.65;
      let sSp = sin(spinA); let cSp = cos(spinA);
      let spinDir = normalize(vec3f(sSp, swPitch * 0.25, cSp));
      hR = mix(hR, r.chest + vec3f( sSp * 0.52, -0.02,  cSp * 0.52), swWgt);
      hL = mix(hL, r.chest + vec3f(-sSp * 0.44,  0.04, -cSp * 0.44), swWgt);
      w = normalize(mix(w, spinDir, swWgt));
    } else {
      let cp = cos(swPitch);
      let dir = normalize(vec3f(sin(swAng) * cp, sin(swPitch), cos(swAng) * cp));
      if (swMode == 2u) {
        // Mode 2: FIREARM AIM & RECOIL — two-hand support + snappy upward muzzle kick!
        w = normalize(mix(w, dir, swWgt));
        hR = mix(hR, r.chest + vec3f(ax * 0.50, 0.04 + swPitch * 0.28, 0.44 - max(0.0, swPitch) * 0.12), swWgt);
        hL = mix(hL, hR + w * select(0.10, 0.24, wl >= 7) + vec3f(-0.06, -0.04, 0.0), swWgt * 0.90);
      } else if (swMode == 3u) {
        // Mode 3: ONE-HAND QUICKHACK / CYBER-SPELL / BEAM CAST — left hand braced on wrist-deck, right arm snaps forward-high!
        let thrust = clamp(swPitch, -0.4, 1.0);
        hR = mix(hR, r.chest + vec3f(ax * 0.34 + swAng * 0.22, 0.08 + thrust * 0.30, 0.36 + thrust * 0.26), swWgt);
        hL = mix(hL, r.chest + vec3f(-ax * 0.52, -0.04, 0.24), swWgt * 0.90);
        w = normalize(mix(w, dir, swWgt));
      } else {
        // Mode 0 (one-hand whip slash / backhand cross / overhand throw) & Mode 1 (two-hand overhead cleave)!
        hR = mix(hR, r.sR + dir * 0.56 + vec3f(0.0, 0.04, 0.08), swWgt);
        w = normalize(mix(w, dir, swWgt));
        let offTgt = select(r.sL + vec3f(-0.22, -0.20, -0.26 - swAng * 0.14), hR + vec3f(-0.05, -0.04, -0.05), swMode == 1u);
        hL = mix(hL, offTgt, swWgt * 0.88);
      }
    }
  }
  r.hL = hL;
  r.hR = hR;
  r.eL = mix(r.sL, r.hL, 0.48) + vec3f(-0.105, -0.04, -0.145);
  r.eR = mix(r.sR, r.hR, 0.48) + vec3f( 0.105, -0.04, -0.145);
  r.w = w;
  r.side = normalize(cross(w, vec3f(0.0, 1.0, 0.0)) + vec3f(1e-4, 0.0, 0.0));
  return r;
}
fn pmin(a: vec2f, d: f32, id: f32) -> vec2f { return select(a, vec2f(d, id), d < a.x); }
fn playerParts(q: vec3f, D: PlayerData, pi: i32, R: PRig) -> vec2f {
  let cls = R.cls;
  let gh = i32(D.g.x + 0.5); let gb = i32(D.g.y + 0.5); let ga = i32(D.g.z + 0.5); let gl = i32(D.g.w + 0.5);
  let gw = i32(D.g2.x + 0.5); let go = i32(D.g2.y + 0.5);
  let b = R.bulk;

  // Small-angle torso twist frame (zero trig!) + head frame
  let sT = -R.torsoYaw; let cT = 1.0 - 0.45 * sT * sT;
  let dt = q - R.chest;
  let tq = vec3f(dt.x * cT + dt.z * sT, dt.y, -dt.x * sT + dt.z * cT);
  let hq = q - R.head;
  let atq = vec3f(abs(tq.x), tq.y, tq.z);
  let ahq = vec3f(abs(hq.x), hq.y, hq.z);
  let pelvPos = (R.hipL + R.hipR) * 0.5;

  var r = vec2f(1e5, 0.0);
  let hasCustomBody = pi >= 0 && pi < 4 && dynBuf[RIG_HDR_V4 + u32(pi) * 2u].y > 0.5;
  if (hasCustomBody) {
    let cr = evalRigDist(q, u32(pi));
    r = vec2f(cr.x, select(0.0, 100.0 + cr.y, cr.y >= 0.0));
  } else {
  // ---- 1) Sculpted Athletic Human Torso (flat-front broad V-taper chest, trim waist, contoured hips & streetwear jacket!) ----
  let rib = (length((tq - vec3f(0.0, 0.045, 0.0)) / vec3f(0.205 * b, 0.165, 0.106 * b)) - 1.0) * 0.106 * b;
  let waist = sdTapSeg(q, pelvPos + vec3f(0.0, 0.02, 0.0), R.chest + vec3f(0.0, 0.02, 0.0), 0.118 * b, 0.138 * b);
  let hips = sdTapSeg(q, R.hipL + vec3f(0.0, 0.04, 0.0), R.hipR + vec3f(0.0, 0.04, 0.0), 0.090 * b, 0.090 * b);
  let collar = max(sdCyl(tq - vec3f(0.0, 0.175, -0.015), 0.122 * b, 0.046), -(sdCyl(tq - vec3f(0.0, 0.185, 0.025), 0.090 * b, 0.072)));
  r = vec2f(min(smin(smin(rib, waist, 0.048), hips, 0.042), collar), 0.0);
  r = pmin(r, sdCyl(q - (pelvPos + vec3f(0.0, 0.055, 0.0)), 0.132 * b, 0.028), 10.0);

  // ---- 2) Stylized Human Head, Tapered Jaw, Subtle Ears & Neck + 3) Cyberpunk Hairstyles (skip when q.y < 1.25) ----
  if (q.y >= 1.25) {
    let cran = (length((hq - vec3f(0.0, 0.036, -0.006)) / vec3f(0.102, 0.122, 0.112)) - 1.0) * 0.102;
    let jaw = sdTapSeg(hq, vec3f(0.0, 0.004, 0.012), vec3f(0.0, -0.072, 0.034), 0.072, 0.040);
    let ears = sdBox(ahq - vec3f(0.098, 0.006, -0.014), vec3f(0.008, 0.018, 0.012), 0.008);
    let neck = sdTapSeg(q, R.chest + vec3f(0.0, 0.11, 0.0), R.head - vec3f(0.0, 0.048, 0.0), 0.060 * b, 0.048);
    r = pmin(r, min(smin(smin(cran, jaw, 0.032), ears, 0.010), neck), 8.0);

    // ---- 3) Expressive Cyberpunk Hairstyles per Class (part 9 = hair, bold isometric silhouette!) ----
    if (gh != 2 && gh != 5) {
      var hairD = max((length((hq - vec3f(0.0, 0.060, -0.016)) / vec3f(0.118, 0.128, 0.126)) - 1.0) * 0.110, hq.z - (0.026 + hq.y * 0.58));
      if (cls == 0) {
        // Ronin: thick swept dark hair + dynamic flowing samurai ponytail whipping with sprint & slash!
        let sway = clamp(D.p2.z, 0.0, 1.0) * 0.22;
        let whipX = -R.torsoYaw * 0.16 - R.sideBank * 0.14;
        hairD = min(hairD, sdTapSeg(hq, vec3f(0.0, 0.122, -0.088), vec3f(whipX, 0.050 - sway * 0.35, -0.34 - sway), 0.050, 0.018));
      } else if (cls == 1) {
        // Netrunner: lush asymmetric electric plum-violet cyber-bob framing cheeks & sweeping front bangs!
        hairD = min(hairD, min(sdTapSeg(ahq, vec3f(0.104, 0.064, -0.008), vec3f(0.098, -0.078, 0.032), 0.046, 0.026),
                               sdTapSeg(hq, vec3f(-0.078, 0.124, 0.052), vec3f(0.086, 0.072, 0.094), 0.042, 0.024)));
      } else if (cls == 2) {
        // Gunslinger: tousled locks curling beneath the dark leather outlaw hat brim
        hairD = min(hairD, sdTapSeg(ahq, vec3f(0.090, 0.028, -0.04), vec3f(0.082, -0.075, -0.078), 0.044, 0.026));
      } else {
        // NetSec: crisp athletic high-top fade
        hairD = min(hairD, sdBox(hq - vec3f(0.0, 0.138, -0.005), vec3f(0.086, 0.038, 0.098), 0.032));
      }
      r = pmin(r, hairD, 9.0);
    }
  }

  // ---- 4) Athletic Human Legs (sculpted thighs & calves) + Substantial Streetwear Combat Boots (skip when q.y > 1.15) ----
  if (q.y <= 1.15) {
    let legGear = gl == 1 || gl == 3;
    let thR0 = select(0.094, select(0.102, 0.110, gl == 3), legGear) * b;
    let thR1 = select(0.068, select(0.074, 0.082, gl == 3), legGear) * b;
    let shR1 = select(0.050, select(0.056, 0.062, gl == 3), legGear) * b;
    let legId = select(0.0, 4.0, legGear);
    r = pmin(r, min(min(sdTapSeg(q, R.hipL, R.knL, thR0, thR1), sdTapSeg(q, R.knL, R.ftL, thR1, shR1)),
                    min(sdTapSeg(q, R.hipR, R.knR, thR0, thR1), sdTapSeg(q, R.knR, R.ftR, thR1, shR1))), legId);
    let bootId = select(10.0, 4.0, gl == 3 || gl == 4);
    r = pmin(r, min(sdTapSeg(q, R.ftL + vec3f(0.0, -0.012, -0.030), R.ftL + vec3f(0.0, -0.022, 0.125), 0.060, 0.050),
                    sdTapSeg(q, R.ftR + vec3f(0.0, -0.012, -0.030), R.ftR + vec3f(0.0, -0.022, 0.125), 0.060, 0.050)), bootId);
  }

  // ---- 5) Muscular Tapered Human Arms (deltoid -> elbow -> forearm) + Hands ----
  let ar0 = select(0.070, 0.080, ga == 4) * b;
  let ar1 = select(0.052, 0.060, ga == 4) * b;
  let ar2 = select(0.038, 0.046, ga == 4) * b;
  let armId = select(0.0, 3.0, ga == 4);
  r = pmin(r, min(min(sdTapSeg(q, R.sL, R.eL, ar0, ar1), sdTapSeg(q, R.eL, R.hL, ar1, ar2)),
                  min(sdTapSeg(q, R.sR, R.eR, ar0, ar1), sdTapSeg(q, R.eR, R.hR, ar1, ar2))), armId);
  r = pmin(r, min(length(q - R.hL) - 0.046, length(q - R.hR) - 0.046), select(8.0, 3.0, ga >= 2));

  // ---- 6) Distinct Per-Class Human Cyberpunk Kit (tailored curved coats wrapping hips, moves fluidly in torso/head space!) ----
  let coatDrop = clamp(-tq.y - 0.16, 0.0, 0.42);
  let coatTrail = -coatDrop * (0.14 + clamp(D.p2.z, 0.0, 1.0) * 0.28);
  let coatShiftX = -R.sideBank * coatDrop * 0.42;
  let coatR = 0.136 * b + coatDrop * 0.18;
  let coatShell = max(abs(length(vec2f(tq.x - coatShiftX, tq.z - coatTrail)) - coatR) - 0.011, tq.z - 0.015);
  if (cls == 0) {
    // Ronin: slim layered cyber-samurai shoulder guards, tailored haori hem & diagonal back scabbard
    r = pmin(r, sdBox(atq - vec3f(0.255 * b, 0.125, -0.01), vec3f(0.072, 0.024, 0.088), 0.016), 7.0);
    r = pmin(r, max(coatShell, abs(tq.y + 0.34) - 0.15), 7.0);
    r = pmin(r, sdSeg(tq, vec3f(-0.15, 0.23, -0.152), vec3f(0.17, -0.34, -0.162), 0.018), 7.0);
  } else if (cls == 1) {
    // Netrunner: sleek popped tech-collar, delicate thin halo ring behind head & tailored curved tech-coat
    r = pmin(r, max(sdCyl(tq - vec3f(0.0, 0.215, -0.02), 0.155, 0.075), -(sdCyl(tq - vec3f(0.0, 0.215, 0.025), 0.124, 0.10))), 7.0);
    if (q.y >= 1.25) {
      r = pmin(r, length(vec2f(length(hq.xy - vec2f(0.0, 0.078)) - 0.21, hq.z + 0.138)) - 0.010, 7.0);
    }
    r = pmin(r, max(coatShell, abs(tq.y + 0.39) - 0.21), 7.0);
  } else if (cls == 2) {
    // Gunslinger: stylish dark leather wide-brim outlaw fedora (face clearly visible underneath!), poncho shoulder, twin holsters & curved duster
    if (q.y >= 1.25) {
      let hatQ = hq - vec3f(0.0, 0.136, 0.012);
      r = pmin(r, sdCyl(hatQ, 0.236, 0.010), 7.0);
      r = pmin(r, sdBox(hatQ - vec3f(0.0, 0.054, -0.004), vec3f(0.104, 0.050, 0.118), 0.028), 7.0);
    }
    r = pmin(r, sdBox(tq - vec3f(0.24 * b, 0.115, 0.0), vec3f(0.074, 0.040, 0.092), 0.022), 7.0);
    r = pmin(r, sdBox(vec3f(abs(q.x - pelvPos.x) - 0.180 * b, q.y - (pelvPos.y - 0.06), q.z - pelvPos.z - 0.02), vec3f(0.038, 0.090, 0.054), 0.015), 10.0);
    r = pmin(r, max(coatShell, abs(tq.y + 0.40) - 0.22), 7.0);
  } else {
    // NetSec: sleek compact comms-pack, slender dual aerials & low-profile shoulder sensor pod
    r = pmin(r, sdBox(tq - vec3f(0.0, -0.02, -0.178), vec3f(0.135, 0.165, 0.060), 0.024), 7.0);
    r = pmin(r, sdSeg(atq, vec3f(0.095, 0.14, -0.188), vec3f(0.110, 0.48, -0.20), 0.010), 7.0);
    r = pmin(r, length(atq - vec3f(0.110, 0.50, -0.20)) - 0.018, 7.0);
    r = pmin(r, sdBox(tq - vec3f(-0.25 * b, 0.19, 0.01), vec3f(0.046, 0.044, 0.058), 0.018), 7.0);
  }

  // ---- Equipped Gear Slots (Human-fitting cyberpunk accessories — procedural boxy loot head/body/offhand overrides disabled so human faces & jackets shine!) ----
  if (q.y >= 1.25 && gh >= 1 && gh <= 5) {
    let ghSlot = 18u + u32(gh - 1);
    if (dynBuf[RIG_HDR_V4 + ghSlot * 2u].y > 0.5) {
      let gr = evalRigDist(hq + vec3f(0.0, 1.66, 0.01), ghSlot);
      if (gr.x < r.x) { r = vec2f(gr.x, select(1.0, 100.0 + gr.y, gr.y >= 0.0)); }
    } else if (gh == 1) {
      // Sleek curved wrap-around cyber shades (leaves nose, cheeks, chin & hair visible!)
      r = pmin(r, sdTapSeg(hq, vec3f(-0.074, 0.024, 0.096), vec3f(0.074, 0.024, 0.096), 0.020, 0.020), 1.0);
    } else if (gh == 2) {
      // Sleek open-face ballistic half-helmet + ear comms (keeps human face & jaw visible!)
      let cap = max((length((hq - vec3f(0.0, 0.064, -0.014)) / vec3f(0.120, 0.118, 0.128)) - 1.0) * 0.108, -(hq.y - 0.026 + hq.z * 0.38));
      r = pmin(r, min(cap, length(ahq - vec3f(0.112, 0.012, -0.008)) - 0.024), 1.0);
    } else if (gh == 3) {
      // Slim cyberpunk jaw rebreather mask (eyes, brow & hair stay human!)
      r = pmin(r, sdTapSeg(hq, vec3f(0.0, -0.032, 0.092), vec3f(0.0, -0.066, 0.080), 0.044, 0.030), 1.0);
      r = pmin(r, length(ahq - vec3f(0.058, -0.048, 0.076)) - 0.020, 1.0);
    } else if (gh == 4) {
      // Thin neural crown ring above hair
      r = pmin(r, length(vec2f(length(hq.xz) - 0.140, hq.y - 0.120)) - 0.011, 1.0);
    } else {
      // Open-face streetwear hood (human face visible inside hood!)
      r = pmin(r, max((length((hq - vec3f(0.0, 0.046, -0.024)) / vec3f(0.132, 0.138, 0.138)) - 1.0) * 0.112, hq.z - 0.046), 1.0);
    }
  }
  if (gb >= 1 && gb <= 5) {
    let gbSlot = 23u + u32(gb - 1);
    if (dynBuf[RIG_HDR_V4 + gbSlot * 2u].y > 0.5) {
      let gr = evalRigDist(tq + vec3f(0.0, 1.28, 0.01), gbSlot);
      if (gr.x < r.x) { r = vec2f(gr.x, select(2.0, 100.0 + gr.y, gr.y >= 0.0)); }
    } else if (gb == 1) {
      // Fitted street chest-rig hugging human ribcage (smooth athletic contour!)
      r = pmin(r, (length((tq - vec3f(0.0, 0.04, 0.006)) / vec3f(0.212 * b, 0.162, 0.114 * b)) - 1.0) * 0.110 * b, 2.0);
    } else if (gb == 2) {
      // Fitted jacket + tailored curved coat-tail (no boxy slab!)
      r = pmin(r, (length((tq - vec3f(0.0, 0.04, 0.006)) / vec3f(0.214 * b, 0.165, 0.114 * b)) - 1.0) * 0.110 * b, 2.0);
      r = pmin(r, max(coatShell, abs(tq.y + 0.37) - 0.18), 2.0);
    } else if (gb == 3) {
      // Sleek contoured tactical chest-plate hugging upper ribcage
      r = pmin(r, (length((tq - vec3f(0.0, 0.04, 0.008)) / vec3f(0.210 * b, 0.158, 0.116 * b)) - 1.0) * 0.112 * b, 2.0);
    } else if (gb == 4) {
      // Armored street-jacket chest + contoured shoulder pads
      r = pmin(r, (length((tq - vec3f(0.0, 0.04, 0.008)) / vec3f(0.222 * b, 0.172, 0.122 * b)) - 1.0) * 0.116 * b, 2.0);
      r = pmin(r, sdBox(atq - vec3f(0.255 * b, 0.115, 0.0), vec3f(0.072, 0.044, 0.088), 0.026), 2.0);
    } else {
      // Slim stealth harness across upper chest
      r = pmin(r, (length((tq - vec3f(0.0, 0.055, 0.006)) / vec3f(0.200 * b, 0.135, 0.108 * b)) - 1.0) * 0.106 * b, 2.0);
    }
  }
  if (ga == 1) { r = pmin(r, min(length(q - R.hR), length(q - R.hL)) - 0.052, 3.0); }
  else if (ga == 2) { r = pmin(r, min(sdTapSeg(q, R.eR, R.hR, 0.060, 0.052), sdTapSeg(q, R.eL, R.hL, 0.060, 0.052)), 3.0); }
  else if (ga == 3) { r = pmin(r, min(sdTapSeg(q, R.eR, R.hR, 0.052, 0.044), sdTapSeg(q, R.eL, R.hL, 0.052, 0.044)), 3.0); }
  if (q.y <= 1.15 && gl >= 2) {
    if (gl == 2) { r = pmin(r, min(sdTapSeg(q, R.knL, R.ftL + vec3f(0.0, 0.08, 0.02), 0.068, 0.052), sdTapSeg(q, R.knR, R.ftR + vec3f(0.0, 0.08, 0.02), 0.068, 0.052)), 4.0); }
    else if (gl == 3) { r = pmin(r, min(length(q - R.knL), length(q - R.knR)) - 0.076, 4.0); }
    if (gl == 4 || gl == 3) {
      r = pmin(r, min(sdTapSeg(q, R.ftL + vec3f(0.0, 0.0, -0.02), R.ftL + vec3f(0.0, -0.015, 0.12), 0.056, 0.046),
                      sdTapSeg(q, R.ftR + vec3f(0.0, 0.0, -0.02), R.ftR + vec3f(0.0, -0.015, 0.12), 0.056, 0.046)), 4.0);
    }
  }
  } // end built-in body + armor
  if (gw >= 1) {
    let H = R.hR;
    let wBnd = length(q - H) - 1.35;
    if (wBnd < r.x) {
      if (wBnd > 0.2) {
        r = pmin(r, wBnd, 5.0);
      } else {
        let w = R.w; let sd = R.side;
        let wSlot = 4u + u32(max(0, gw - 1));
        let pLootWep = 49u + u32(clamp(pi, 0, 3)) * 4u;
        let hasForgeWep = gw <= 10 && dynBuf[RIG_HDR_V4 + wSlot * 2u].y > 0.5;
        let hasLootWep = pi >= 0 && pi < 4 && dynBuf[RIG_HDR_V4 + pLootWep * 2u].y > 0.5;
        if (hasForgeWep || hasLootWep) {
          let upW = normalize(cross(sd, w));
          let dq = q - H;
          let wq = vec3f(dot(dq, sd), dot(dq, upW), dot(dq, w));
          let wr = evalRigDist(wq, select(pLootWep, wSlot, hasForgeWep));
          if (wr.x < r.x) { r = vec2f(wr.x, select(5.0, 100.0 + wr.y, wr.y >= 0.0)); }
        } else if (gw == 1) {
          r = pmin(r, sdSeg(q, H + w * 0.1, H + w * 1.05, 0.017), 5.0);
          r = pmin(r, min(sdSeg(q, H + w * 0.08 - sd * 0.055, H + w * 0.08 + sd * 0.055, 0.018), sdSeg(q, H - w * 0.17, H + w * 0.07, 0.022)), 5.0);
        } else if (gw == 2) {
          r = pmin(r, sdSeg(q, H + w * 0.08, H + w * 0.7, 0.034), 5.0);
          r = pmin(r, sdSeg(q, H - w * 0.13, H + w * 0.07, 0.024), 5.0);
        } else if (gw == 3) {
          r = pmin(r, sdSeg(q, H - w * 0.1, H + w * 0.64, 0.032), 5.0);
        } else if (gw == 4) {
          r = pmin(r, sdSeg(q, H - w * 0.15, H + w * 0.74, 0.024), 5.0);
          r = pmin(r, sdSeg(q, H + w * 0.66 - sd * 0.02, H + w * 0.6 + sd * 0.17, 0.075), 5.0);
        } else if (gw == 5) {
          r = pmin(r, sdSeg(q, H + w * 0.08, H + w * 0.92, 0.04), 5.0);
          r = pmin(r, sdSeg(q, H - w * 0.15, H + w * 0.07, 0.026), 5.0);
        } else if (gw == 6) {
          r = pmin(r, sdSeg(q, H + w * 0.02, H + w * 0.28, 0.042), 5.0);
        } else if (gw == 7) {
          r = pmin(r, sdSeg(q, H - w * 0.05, H + w * 0.42, 0.05), 5.0);
          r = pmin(r, sdSeg(q, H + w * 0.12, H + w * 0.12 - vec3f(0.0, 0.14, 0.0), 0.026), 5.0);
        } else if (gw == 8) {
          r = pmin(r, sdSeg(q, H - w * 0.32, H + w * 0.80, 0.045), 5.0);
          r = pmin(r, sdSeg(q, H + w * 0.05 + vec3f(0.0, 0.07, 0.0), H + w * 0.3 + vec3f(0.0, 0.07, 0.0), 0.025), 5.0);
        } else if (gw == 9) {
          r = pmin(r, sdBox(q - mix(R.eR, R.hR, 0.65) - vec3f(0.04, 0.0, 0.0), vec3f(0.045, 0.10, 0.075), 0.012), 5.0);
        } else if (gw == 10) {
          let tw = time() * 3.0;
          r = pmin(r, sdSeg(q, H, H + vec3f(0.06 * sin(tw), -0.72, 0.3 + 0.08 * sin(tw * 1.3)), 0.013), 5.0);
        }
      }
    }
  }
  if (go >= 1 && go <= 6) {
    let goSlot = 28u + u32(go - 1);
    if (dynBuf[RIG_HDR_V4 + goSlot * 2u].y > 0.5) {
      let gr = evalRigDist(q, goSlot);
      if (gr.x < r.x) { r = vec2f(gr.x, select(6.0, 100.0 + gr.y, gr.y >= 0.0)); }
    } else if (go <= 3) {
      let L = R.hL;
      let oBnd = length(q - L) - 0.65;
      if (oBnd < r.x) {
        if (oBnd > 0.2) { r = pmin(r, oBnd, 6.0); }
        else if (go == 1) { r = pmin(r, sdBox(q - L - vec3f(-0.07, 0.14, 0.10), vec3f(0.022, 0.32, 0.18), 0.018), 6.0); }
        else if (go == 2) { let c = q - L - vec3f(-0.07, 0.12, 0.04); r = pmin(r, sdCyl(c.yxz, 0.18, 0.016) - 0.006, 6.0); }
        else { r = pmin(r, sdBox(q - L - vec3f(0.0, 0.08, 0.0), vec3f(0.036, 0.024, 0.045), 0.01), 6.0); }
      }
    } else if (go == 4) {
      if (length(dt) - 0.45 < r.x) { r = pmin(r, sdBox(tq - vec3f(0.0, -0.02, -0.175), vec3f(0.14, 0.18, 0.065), 0.026), 6.0); }
    } else if (go == 5) {
      if (length(dt) - 0.45 < r.x) { r = pmin(r, sdSeg(tq, vec3f(-0.18, 0.16, 0.13), vec3f(0.17, -0.22, 0.13), 0.028), 6.0); }
    } else {
      r = pmin(r, length(q - vec3f(-0.42, 1.82 + 0.04 * sin(time() * 2.0), -0.06)) - 0.065, 6.0);
    }
  }
  return r;
}

// Ultra-Fast Organic Articulated Humanoid SDF (6 tapered limbs with domain-bent knees/elbows, stride bounce, wind-up coil & strike snap!)
fn humanoid(q: vec3f, ph: f32, spRaw: f32, bulk: f32, coat: bool, wind01: f32, strike01: f32, rangedWind: f32, flash: f32) -> f32 {
  let flag = floor(spRaw * 0.5) * 2.0; // 2.0 = riot shield, 4.0 = squad leader crown
  let sp = clamp(spRaw - flag, 0.0, 1.0);
  let sw = sin(ph) * 0.34 * sp;
  let cPh = cos(ph);
  let bounce = -0.032 * (2.0 * cPh * cPh - 1.0) * sp;
  let wCoil = clamp(wind01, 0.0, 1.0);
  let sSnap = clamp(strike01, 0.0, 1.0);
  let lean = sp * 0.10 - wCoil * 0.08 + sSnap * 0.14 - clamp(flash, 0.0, 1.0) * 0.10;
  let b = bulk;
  let p = vec3f(q.x, q.y - bounce, q.z);

  // 1) Organic tapered human torso (waist -> broad shoulders) + oval head & neck (2 primitives!)
  var d = sdTapSeg(p, vec3f(0.0, 0.94, 0.0), vec3f(0.0, 1.38, lean), 0.125 * b, 0.195 * b);
  d = min(d, sdTapSeg(p, vec3f(0.0, 1.48, lean * 1.15), vec3f(0.0, 1.69, lean * 1.25 + 0.015), 0.050, 0.104));

  // 2) Tapered legs with smooth domain-bent knee flex & swing foot-lift (2 primitives!)
  let lx = 0.108 * b;
  let liftL = max(0.0, cPh) * 0.14 * sp;
  let liftR = max(0.0, -cPh) * 0.14 * sp;
  let knL = max(0.0, 1.0 - abs(p.y - 0.50) * 2.2) * (0.08 + max(0.0, sw) * 0.24 + liftL * 0.4);
  let knR = max(0.0, 1.0 - abs(p.y - 0.50) * 2.2) * (0.08 + max(0.0, -sw) * 0.24 + liftR * 0.4);
  d = min(d, sdTapSeg(p - vec3f(0.0, 0.0, knL), vec3f(-lx, 0.93, 0.0), vec3f(-lx - 0.01, 0.07 + liftL, sw), 0.075 * b, 0.044 * b));
  d = min(d, sdTapSeg(p - vec3f(0.0, 0.0, knR), vec3f( lx, 0.93, 0.0), vec3f( lx + 0.01, 0.07 + liftR, -sw), 0.075 * b, 0.044 * b));

  // 3) Tapered arms with natural elbow bend, telegraphed wind-up raise & vicious strike snap (2 primitives!)
  let ax = 0.23 * b;
  let elb = max(0.0, 1.0 - abs(p.y - 1.14) * 3.0) * 0.08;
  let atkAmt = max(wCoil, sSnap);
  let hLBase = vec3f(-ax - 0.04, 0.90, -sw * 0.68 + 0.10);
  let hRBase = vec3f( ax + 0.04, 0.90,  sw * 0.68 + 0.10);
  let hRTgt = select(vec3f(ax + 0.18 * b, 1.66, -0.18), vec3f(-0.10 * b, 1.24, 0.52), sSnap > 0.05 || rangedWind > 0.5);
  let hR = mix(hRBase, hRTgt, atkAmt);
  let hL = mix(hLBase, vec3f(-ax * 0.5, 1.22, 0.34), atkAmt * select(0.35, 0.85, rangedWind > 0.5));
  d = min(d, sdTapSeg(p + vec3f(0.0, 0.0, elb), vec3f(-ax, 1.38, lean), hL, 0.058 * b, 0.036 * b));
  d = min(d, sdTapSeg(p + vec3f(0.0, 0.0, elb), vec3f( ax, 1.38, lean), hR, 0.058 * b, 0.036 * b));

  if (b > 1.3) { d = min(d, sdBox(vec3f(abs(p.x) - 0.34 * b, p.y - 1.42, p.z - lean), vec3f(0.12, 0.085, 0.14), 0.035)); }
  if (flag > 1.5 && flag < 3.5) { d = min(d, sdBox(q - vec3f(-0.12, 1.02, 0.36), vec3f(0.34, 0.50, 0.04), 0.02)); }
  if (flag > 3.5) { d = min(d, length(vec2f(length(p.xz) - 0.24, p.y - 2.02)) - 0.024); }
  return d;
}

// ---- dynamic actors
fn actorLocal(p: vec3f, A: Actor) -> vec3f {
  if (A.a.w > 13.5 && A.a.w < 14.5) { return p; }
  let q = p - A.a.xyz;
  if (A.a.w > 7.5 && A.a.w < 8.5) { return qrot(vec4f(-A.e.xyz, A.e.w), q) / A.b.z; }
  let c = cos(A.b.x); let s = sin(A.b.x);
  return vec3f(q.x * c - q.z * s, q.y, q.x * s + q.z * c) / A.b.z;
}
fn propShape(q: vec3f, A: Actor) -> f32 {
  let sh = i32(A.d.x + 0.5);
  if (sh >= 1 && sh <= 15) {
    let pslot = 34u + u32(sh - 1);
    if (dynBuf[RIG_HDR_V4 + pslot * 2u].y > 0.5) { return evalRigDist(q, pslot).x; }
  }
  let h = A.f.xyz;
  let r = min(h.x, h.z);
  switch sh {
    case 1: {
      var d = sdCyl(q, r * 0.94, h.y - 0.02) - 0.02;
      return min(d, sdCyl(vec3f(q.x, abs(q.y) - h.y * 0.5, q.z), r, 0.03));
    }
    case 2: {
      let d = sdCyl(q + vec3f(0.0, h.y * 0.12, 0.0), r * 0.92, h.y * 0.86) - 0.03;
      let sh = length(q - vec3f(0.0, h.y * 0.62, 0.0)) - r * 0.75;
      return min(min(d, sh), sdCyl(q - vec3f(0.0, h.y * 0.9, 0.0), r * 0.22, h.y * 0.1));
    }
    case 3: { return sdBox(q, h, 0.006); }
    case 4: {
      var d = sdBox(q + vec3f(0.0, h.y * 0.3, 0.0), vec3f(h.x, h.y * 0.7, h.z), 0.03);
      var sq = q - vec3f(0.0, h.y * 0.62, -h.z * 0.1);
      let c = cos(0.35); let s = sin(0.35);
      sq = vec3f(sq.x, sq.y * c - sq.z * s, sq.y * s + sq.z * c);
      return min(d, sdBox(sq, vec3f(h.x * 0.92, h.y * 0.36, 0.05), 0.02));
    }
    case 5: {
      let t = q.y / h.y;
      let rr = r * (0.42 + 0.55 * exp(-((t + 0.15) * 1.7) * ((t + 0.15) * 1.7)) + 0.18 * smoothstep(0.75, 1.0, t));
      return max((length(q.xz) - rr) * 0.7, abs(q.y) - h.y);
    }
    case 6: {
      let d = (length(q / h) - 1.0) * min(h.x, min(h.y, h.z));
      return min(d, sdCyl(q - vec3f(0.0, h.y, 0.0), r * 0.35, 0.04));
    }
    case 7: {
      var d = sdBox(q - vec3f(0.0, h.y * 0.2, 0.0), vec3f(h.x, h.y * 0.5, h.z), 0.03);
      d = max(d, -sdBox(q - vec3f(0.0, h.y * 0.55, 0.0), vec3f(h.x - 0.07, h.y * 0.5, h.z - 0.07), 0.0));
      let w = vec3f(q.x - h.x * 0.35, q.y + h.y * 0.6, abs(q.z) - h.z * 0.95);
      d = min(d, sdCyl(w.xzy, h.y * 0.38, 0.05) - 0.01);
      return min(d, sdSeg(q, vec3f(-h.x, h.y * 0.5, -h.z * 0.6), vec3f(-h.x - 0.45, h.y * 0.75, -h.z * 0.6), 0.03));
    }
    case 8: { return max(sdBox(q, h, 0.01), dot(q, vec3f(0.62, 0.62, 0.48)) - min(h.x, min(h.y, h.z)) * 0.9); }
    case 9: { return sdPrism(q, h); }
    case 10: {
      var d = sdBox(q + vec3f(0.0, h.y * 0.6, 0.0), vec3f(h.x, h.y * 0.4, h.z), 0.02);
      d = min(d, abs(sdBox(q - vec3f(0.0, h.y * 0.4, 0.0), vec3f(h.x * 0.94, h.y * 0.6, h.z * 0.94), 0.0)) - 0.012);
      return min(d, length(q - vec3f(0.0, h.y * 0.12, 0.0)) - min(h.x, h.z) * 0.22);
    }
    case 11: {
      var d = sdCyl(q + vec3f(0.0, h.y * 0.95, 0.0), h.x * 0.8, h.y * 0.05);
      d = min(d, sdCyl(q, 0.035, h.y * 0.6));
      d = min(d, sdSeg(q, vec3f(-h.x * 0.75, h.y * 0.55, 0.0), vec3f(h.x * 0.75, h.y * 0.55, 0.0), 0.025));
      let cq = vec3f(abs(abs(q.x) - h.x * 0.375) - h.x * 0.375, q.y - h.y * 0.7, q.z);
      d = min(d, sdCyl(cq, 0.04, h.y * 0.14));
      return min(d, length((cq - vec3f(0.0, h.y * 0.2, 0.0)) / vec3f(0.03, 0.07, 0.03)) * 0.03 - 0.03);
    }
    case 12: {
      // cyberpunk car: wedge chassis + tapered cockpit cabin + 4 wheels
      var d = sdBox(q - vec3f(0.0, -h.y * 0.12, 0.0), vec3f(h.x, h.y * 0.44, h.z), 0.14);
      let cab = sdBox(q - vec3f(0.0, h.y * 0.42, -h.z * 0.08), vec3f(h.x * 0.8, h.y * 0.36, h.z * 0.48), 0.12);
      d = min(d, cab);
      let wq = vec3f(abs(q.x) - h.x * 0.92, q.y + h.y * 0.46, abs(q.z) - h.z * 0.62);
      d = min(d, sdCyl(wq.yxz, h.y * 0.48, 0.18));
      return d;
    }
    case 13: {
      // cyberpunk street trash can: ribbed cylinder + domed slotted hood
      var d = sdCyl(q + vec3f(0.0, h.y * 0.1, 0.0), r * 0.92, h.y * 0.82) - 0.02;
      d = min(d, length(q - vec3f(0.0, h.y * 0.56, 0.0)) - r * 0.92);
      d = max(d, -sdBox(q - vec3f(0.0, h.y * 0.66, r * 0.75), vec3f(r * 0.55, h.y * 0.2, r * 0.4), 0.02));
      return d;
    }
    case 14: {
      // neon street bench: seat slab + angled backrest + end supports
      var d = sdBox(q - vec3f(0.0, -h.y * 0.08, h.z * 0.06), vec3f(h.x, 0.07, h.z * 0.85), 0.02);
      d = min(d, sdBox(q - vec3f(0.0, h.y * 0.52, -h.z * 0.74), vec3f(h.x, h.y * 0.44, 0.06), 0.02));
      let lq = vec3f(abs(q.x) - h.x * 0.84, q.y + h.y * 0.54, q.z);
      d = min(d, sdBox(lq, vec3f(0.08, h.y * 0.46, h.z * 0.78), 0.02));
      return d;
    }
    case 15: {
      // cyberpunk vending machine: beveled cabinet with dispenser bay
      var d = sdBox(q, h, 0.04);
      d = max(d, -sdBox(q - vec3f(0.0, -h.y * 0.56, h.z * 0.9), vec3f(h.x * 0.68, h.y * 0.18, h.z * 0.25), 0.02));
      return d;
    }
    case 16: {
      // cyberpunk flying spinner: sleek tapered wedge fuselage, bubble canopy,
      // 4 flared anti-grav thruster nacelles, rear stabilizer fins, twin afterburners
      // & speed-scaled neon tail-light streaks (A.b.x = speedNorm 0..1)
      let noseT = clamp((q.z / max(h.z, 0.1) + 1.0) * 0.5, 0.0, 1.0);
      let bodyW = h.x * (0.74 - 0.18 * noseT);
      let bodyH = h.y * (0.42 - 0.12 * noseT);
      var d = sdBox(q - vec3f(0.0, -h.y * 0.06, 0.0), vec3f(bodyW, bodyH, h.z * 0.94), 0.14) * 0.88;
      let cab = sdBox(q - vec3f(0.0, h.y * 0.34, -h.z * 0.05), vec3f(h.x * 0.50, h.y * 0.34, h.z * 0.45), 0.16);
      let sm = max(0.14 - abs(d - cab), 0.0);
      d = min(d, cab) - sm * sm * (0.25 / 0.14);
      // 4 outboard anti-grav hover nacelles + connecting struts
      let pq = vec3f(abs(q.x) - h.x * 0.82, q.y + h.y * 0.12, abs(q.z) - h.z * 0.50);
      let pod = sdBox(pq, vec3f(h.x * 0.22, h.y * 0.26, h.z * 0.22), 0.09);
      let sq = vec3f(abs(q.x) - h.x * 0.60, q.y + h.y * 0.08, abs(q.z) - h.z * 0.50);
      let strut = sdBox(sq, vec3f(h.x * 0.24, h.y * 0.09, h.z * 0.11), 0.03);
      d = min(d, min(pod, strut));
      // Twin rear afterburner exhaust cones & canted rear fins
      let eq = vec3f(abs(q.x) - h.x * 0.32, q.y + h.y * 0.06, q.z + h.z * 0.92);
      d = min(d, sdCyl(eq.xzy, h.y * 0.23, h.z * 0.11));
      let fq = vec3f(abs(q.x) - h.x * 0.66, q.y - h.y * 0.22, q.z + h.z * 0.66);
      d = min(d, sdBox(fq, vec3f(0.05, h.y * 0.24, h.z * 0.22), 0.02));
      // Twin tapered neon light-trail streaks behind cruising spinners
      let sp = A.b.x;
      if (sp > 0.08) {
        let trailLen = h.z * (1.35 * sp);
        let z0 = -h.z * 0.96;
        let z1 = z0 - trailLen;
        let tq = vec3f(abs(q.x), q.y + h.y * 0.05, q.z);
        let tf = clamp((z0 - q.z) / max(trailLen, 0.1), 0.0, 1.0);
        let tr = mix(0.11, 0.025, tf);
        d = min(d, sdSeg(tq, vec3f(h.x * 0.46, 0.0, z0), vec3f(h.x * 0.36, 0.0, z1), tr));
      }
      return d;
    }
    case 17: {
      return evalChunkDist(q, u32(A.b.x + 0.5)).x;
    }
    default: { return sdBox(q, h, 0.025); }
  }
}
fn flameShape(q: vec3f, A: Actor) -> f32 {
  let t = time() * 9.0 + A.b.y * 6.0;
  let w = q + vec3f(0.07 * sin(q.y * 7.0 - t), 0.0, 0.07 * cos(q.y * 6.0 - t * 1.3)) * q.y;
  let a = (length((w - vec3f(0.0, 0.32, 0.0)) / vec3f(0.26, 0.42, 0.26)) - 1.0) * 0.22;
  let b = (length((w - vec3f(0.06 * sin(t * 0.7), 0.75 + 0.08 * sin(t), 0.0)) / vec3f(0.12, 0.26, 0.12)) - 1.0) * 0.1;
  return min(a, b);
}
fn burstShape(q: vec3f, A: Actor, sparks: bool) -> f32 {
  var d = 1e9;
  let n = min(i32(A.d.x + 0.5), 8);
  let t = A.b.y; let sd = A.b.x; let oy = A.e.x; let sz = A.e.y;
  let spd = A.d.y;
  let g196 = 19.6 * oy;
  let floorY = -oy + sz * 0.6;
  for (var k = 0; k < n; k++) {
    let fk = f32(k);
    var hv = fract(vec3f(sd + fk * 7.13, sd * 1.7 + fk * 3.71, sd * 2.3 + fk * 1.97) * 0.1031);
    hv *= hv + vec3f(33.33);
    hv = fract(hv * (hv + hv));
    let dir = normalize(vec3f(hv.x * 2.0 - 1.0, 0.20 + hv.y * 1.15, fract(hv.x * 3.7 + hv.z) * 2.0 - 1.0));
    let v0 = dir * (spd * (0.45 + 0.55 * hv.z));
    let tl = (v0.y + sqrt(v0.y * v0.y + g196)) * 0.10204082;
    let tt = min(t, tl);
    var pos = v0 * tt + vec3f(0.0, -4.9 * tt * tt, 0.0);
    if (sparks) {
      if (t > tl) { continue; }
      let vel = v0 + vec3f(0.0, -9.8 * tt, 0.0);
      d = min(d, sdSeg(q, pos, pos - vel * 0.03, sz));
    } else {
      pos.y = max(pos.y, floorY);
      var c = q - pos;
      let thr = d + sz * 1.7;
      if (thr > 0.0 && dot(c, c) > thr * thr) { continue; }
      let sp = (tt * 9.0 + hv.x * 6.0) * (0.5 + hv.z);
      let cs = cos(sp); let sn = sin(sp);
      c = vec3f(c.x * cs - c.y * sn, c.x * sn + c.y * cs, c.z);
      let s3 = sz * vec3f(0.6 + hv.y, 0.35 + 0.4 * hv.z, 0.5 + hv.x * 0.8);
      d = min(d, sdBox(c, s3, 0.0));
    }
  }
  return d;
}
fn actorShape(q: vec3f, A: Actor) -> f32 {
  let ty = i32(A.a.w + 0.5);
  let ph = A.b.y;
  if (ty >= 0 && ty <= 3) {
    let eslot = 14u + u32(ty);
    if (dynBuf[RIG_HDR_V4 + eslot * 2u].y > 0.5) { return evalRigDist(q, eslot).x; }
  }
  if (ty >= 15 && ty <= 17) {
    let eslot = 65u + u32(ty - 15);
    if (dynBuf[RIG_HDR_V4 + eslot * 2u].y > 0.5) { return evalRigDist(q, eslot).x; }
  }
  if (ty == 8) { return propShape(q, A); }
  if (ty == 9) { return flameShape(q, A); }
  if (ty == 11) {
    let r = A.d.x; let t = time() * 4.0;
    let n = sin(q.x * 5.0 + t) * sin(q.y * 4.0 - t * 1.3) * sin(q.z * 5.0 + t * 0.7);
    return (length(q) - r * (0.92 + 0.12 * n)) * 0.8;
  }
  if (ty == 14) {
    let pulse = 1.0 + 0.14 * sin(time() * 48.0 + A.b.y);
    return sdSeg(q, A.a.xyz, A.e.xyz, A.d.x * pulse);
  }
  if (ty == 12) { return burstShape(q, A, true); }
  if (ty == 13) { return burstShape(q, A, false); }
  if (ty == 0 || ty == 3 || ty == 15 || ty == 17) {
    let isJunkie = ty == 17;
    let bulkH = select(select(select(A.d.x, 1.7, ty == 3), 1.25, ty == 15), 0.80, isJunkie);
    let twitch = select(0.0, sin(time() * 22.0 + ph * 3.0) * 0.025, isJunkie);
    let hq = select(q, vec3f(q.x + twitch * clamp(q.y - 0.8, 0.0, 1.0), q.y, q.z - 0.10 * clamp(q.y - 0.7, 0.0, 1.0)), isJunkie);
    var d = humanoid(hq, select(ph, ph * 1.18, isJunkie), A.d.y, bulkH, false, A.e.x, A.e.y, A.e.z, A.b.w) * select(1.0, 0.95, isJunkie);
    if (ty == 15) {
      // SERVER ADMIN (Ringleader): blade-server rack backpack + router halo + uplink staff
      d = min(d, sdBox(q - vec3f(0.0, 1.28, -0.25), vec3f(0.28, 0.44, 0.14), 0.03));
      let aq = vec3f(abs(q.x) - 0.22, q.y, q.z + 0.25);
      d = min(d, sdSeg(aq, vec3f(0.0, 1.66, 0.0), vec3f(0.03, 2.24, -0.04), 0.022));
      let hc = q - vec3f(0.0, 2.04 + 0.04 * sin(time() * 4.5 + ph), 0.0);
      d = min(d, length(vec2f(length(hc.xz) - 0.38, hc.y)) - 0.032);
      d = min(d, sdSeg(q, vec3f(0.38, 0.38, 0.16), vec3f(0.38, 1.96, 0.22), 0.032));
      d = min(d, sdBox(q - vec3f(0.38, 2.04, 0.22), vec3f(0.09, 0.11, 0.09), 0.02));
    } else if (isJunkie) {
      // STIM JUNKIE / CHROME FIEND: 3 glowing stim-injector canisters + scrap-metal claw
      let v1 = sdSeg(q, vec3f(0.0, 1.16, -0.12), vec3f(0.0, 1.38, -0.30), 0.045);
      let v2 = sdSeg(q, vec3f(0.11, 1.24, -0.10), vec3f(0.20, 1.48, -0.26), 0.038);
      let v3 = sdSeg(q, vec3f(-0.11, 1.24, -0.10), vec3f(-0.20, 1.48, -0.26), 0.038);
      d = min(d, min(v1, min(v2, v3)));
      d = min(d, sdBox(q - vec3f(0.27, 0.96, 0.36), vec3f(0.04, 0.06, 0.28), 0.01));
    }
    return d;
  }
  if (ty == 16) {
    // THIN CLIENT (Underling): compact skeletal terminal-head drone humanoid with CRT head & whip antenna
    let sp = fract(A.d.y);
    let sw = sin(ph) * (0.24 * sp + 0.06);
    let bob = abs(cos(ph)) * 0.05 * sp;
    let hq = q - vec3f(0.0, 1.28 + bob, 0.05);
    var d = sdBox(hq, vec3f(0.23, 0.19, 0.18), 0.035);
    d = min(d, sdSeg(q, vec3f(0.0, 1.06 + bob, 0.0), vec3f(0.0, 1.15 + bob, 0.03), 0.055));
    d = min(d, sdBox(q - vec3f(0.0, 0.84 + bob, 0.0), vec3f(0.15, 0.22, 0.11), 0.03));
    d = min(d, sdSeg(q, vec3f(0.18, 0.98 + bob, 0.0), vec3f(0.24, 0.62 + bob, 0.14 - sw * 0.6), 0.042));
    d = min(d, sdSeg(q, vec3f(-0.18, 0.98 + bob, 0.0), vec3f(-0.24, 0.62 + bob, 0.14 + sw * 0.6), 0.042));
    d = min(d, sdSeg(q, vec3f(0.09, 0.64 + bob, 0.0), vec3f(0.11, 0.05, sw), 0.048));
    d = min(d, sdSeg(q, vec3f(-0.09, 0.64 + bob, 0.0), vec3f(-0.11, 0.05, -sw), 0.048));
    d = min(d, sdSeg(q, vec3f(-0.12, 1.45 + bob, -0.06), vec3f(-0.16, 1.88 + bob, -0.14), 0.016));
    return d;
  }
  if (ty == 1) {
    let h = 1.5 + 0.12 * sin(ph * 2.0);
    let c = q - vec3f(0.0, h, 0.0);
    var d = length(c) - 0.3;
    let ring = vec2f(length(c.xz) - 0.55, c.y);
    d = min(d, length(ring) - 0.05);
    d = min(d, sdSeg(c, vec3f(0.0, -0.3, 0.0), vec3f(0.0, -0.55, 0.0), 0.04));
    return d;
  }
  if (ty == 2) {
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
  if (ty == 4) {
    // 8 distinct projectile shapes (encoded in A.d.x):
    // 0=orb, 1=tracer slug, 2=lightning arc, 3=rail lance, 4=virus cube+ring, 5=rocket canister, 6=shuriken, 7=scan bar
    let sh = i32(A.d.x + 0.5);
    let c = q - vec3f(0.0, 1.1, 0.0);
    if (sh == 1) { return sdSeg(c, vec3f(0.0, 0.0, -0.45), vec3f(0.0, 0.0, 0.45), 0.055); }
    if (sh == 2) {
      let j = sin(time() * 45.0 + ph) * 0.14;
      let d1 = sdSeg(c, vec3f(-j, 0.05, -0.38), vec3f(j, -0.04, 0.0), 0.055);
      let d2 = sdSeg(c, vec3f(j, -0.04, 0.0), vec3f(-j * 0.8, 0.06, 0.38), 0.055);
      return min(d1, d2);
    }
    if (sh == 3) { return sdSeg(c, vec3f(0.0, 0.0, -0.85), vec3f(0.0, 0.0, 0.85), 0.065); }
    if (sh == 4) {
      let ca = cos(ph); let sa = sin(ph);
      let rc = vec3f(c.x * ca - c.z * sa, c.y, c.x * sa + c.z * ca);
      let oct = (abs(rc.x) + abs(rc.y) + abs(rc.z) - 0.24) * 0.577;
      let rng = length(vec2f(length(rc.xz) - 0.26, rc.y)) - 0.032;
      return min(oct, rng);
    }
    if (sh == 5) {
      let body = sdSeg(c, vec3f(0.0, 0.0, -0.26), vec3f(0.0, 0.0, 0.26), 0.095);
      let fin = sdBox(c - vec3f(0.0, 0.0, -0.20), vec3f(0.18, 0.025, 0.09), 0.01);
      return min(body, fin);
    }
    if (sh == 6) {
      let ca = cos(ph * 2.5); let sa = sin(ph * 2.5);
      let rc = vec3f(c.x * ca - c.z * sa, c.y, c.x * sa + c.z * ca);
      let b1 = sdBox(rc, vec3f(0.28, 0.022, 0.065), 0.008);
      let b2 = sdBox(rc, vec3f(0.065, 0.022, 0.28), 0.008);
      return min(b1, b2);
    }
    if (sh == 7) {
      let bar = sdBox(c, vec3f(0.95, 0.045, 0.09), 0.02);
      let tip = sdBox(vec3f(abs(c.x) - 0.88, c.y, c.z), vec3f(0.08, 0.14, 0.12), 0.02);
      return min(bar, tip);
    }
    return length(c) - 0.17 * (1.0 + 0.1 * sin(time() * 24.0 + ph));
  }
  if (ty == 5) {
    // 6 distinct AoE / Ring modes (encoded in A.b.y):
    // 0=arc/shockwave, 1=System Crash EMP dome, 2=Cryo ICE hex+spikes, 3=Ground zone field, 4=LAN packet ring, 5=Orbital beam
    let r = A.d.x;
    let mode = i32(A.b.y + 0.5);
    let lr = length(q.xz);
    let ang = atan2(q.x, q.z);
    if (mode == 1) {
      // SYSTEM CRASH: triple glitching concentric rings + 6 vertical holographic hex-data pillars!
      let gl = sin(ang * 8.0 + time() * 22.0) * 0.09;
      let r1 = length(vec2f(lr - r + gl, q.y - 0.25)) - 0.075;
      let r2 = length(vec2f(lr - r * 0.68 - gl * 0.6, q.y - 0.95)) - 0.055;
      let r3 = length(vec2f(lr - r * 0.36, q.y - 1.55)) - 0.045;
      let sa = fract((ang + 3.14159) / 1.0472) * 1.0472 - 0.5236;
      let pq = vec3f(sin(sa) * lr, q.y - 0.95, cos(sa) * lr - r * 0.85);
      let pil = sdBox(pq, vec3f(0.07, 0.88, 0.07), 0.015);
      return min(min(r1, min(r2, r3)), pil);
    }
    if (mode == 2) {
      // CRYO / ICE LOCKDOWN: faceted hex ring + jagged rising crystalline spikes!
      let hr = r * (0.93 + 0.07 * cos(ang * 6.0));
      let ring = length(vec2f(lr - hr, q.y - 0.22)) - 0.075;
      let sa = fract((ang + 3.14159) / 1.0472) * 1.0472 - 0.5236;
      let pq = vec3f(sin(sa) * lr, q.y - 0.65, cos(sa) * lr - hr);
      let spike = sdPrism(pq, vec3f(0.14, 0.58, 0.14));
      return min(ring, spike);
    }
    if (mode == 3) {
      // LINGERING GROUND ZONE (Quarantine, Static Cloud, Napalm, Med-Beacon): outer + inner security rings + floating motes
      let r1 = length(vec2f(lr - r, q.y - 0.16)) - 0.065;
      let r2 = length(vec2f(lr - r * 0.55, q.y - 0.10)) - 0.035;
      let sa = fract((ang + 3.14159 + time() * 0.9) / 1.0472) * 1.0472 - 0.5236;
      let my = 0.45 + 0.35 * sin(time() * 4.0 + floor((ang + 3.14159) / 1.0472));
      let mote = length(vec3f(sin(sa) * lr, q.y - my, cos(sa) * lr - r * 0.78)) - 0.085;
      return min(min(r1, r2), mote);
    }
    if (mode == 4) {
      // LAN PACKET RING: elevated twin telemetry rings + 6 racing bright packet nodes!
      let r1 = length(vec2f(lr - r, q.y - 0.20)) - 0.048;
      let r2 = length(vec2f(lr - r * 0.86, q.y - 0.48)) - 0.032;
      let sa = fract((ang + 3.14159 - time() * 3.5) / 1.0472) * 1.0472 - 0.5236;
      let pkt = sdBox(vec3f(sin(sa) * lr, q.y - 0.34, cos(sa) * lr - r * 0.93), vec3f(0.08, 0.055, 0.11), 0.015);
      return min(min(r1, r2), pkt);
    }
    if (mode == 5) {
      // ORBITAL PING: ground shock ring + bright core ring
      let r1 = length(vec2f(lr - r, q.y - 0.18)) - 0.08;
      let r2 = length(vec2f(lr - r * 0.35, q.y - 0.35)) - 0.06;
      return min(r1, r2);
    }
    let t = vec2f(lr - r, q.y - 0.9 * step(A.d.y, 0.99) - 0.12);
    var d = length(t) - 0.07;
    if (A.d.y < 0.99) {
      d = max(d, (abs(ang) - A.d.y * 3.14159) * r);
    }
    return d;
  }
  if (ty == 6) {
    let c = q - vec3f(0.0, 0.32 + 0.06 * sin(ph), 0.0);
    return sdBox(c, vec3f(0.22, 0.12, 0.16), 0.03);
  }
  return sdBox(q - vec3f(0.0, 0.08, 0.0), vec3f(0.12, 0.03, 0.12), 0.02);
}
fn actorCount() -> u32 { return u32(u.pick.z + 0.5); }

const MAX_CAND = 16u;
var<private> cand: array<u32, 16>;
var<private> candN: u32 = 0u;
var<private> dynTMin: f32 = 1e9;
var<private> dynTMax: f32 = -1.0;
var<private> skipPrimId: i32 = -1;
var<private> skipHolos: bool = false;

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

fn gatherActors(ro: vec3f, rd: vec3f, tmax: f32, shadowOnly: bool) {
  candN = 0u;
  pRayMask = 0u;
  pRigMask = 0u;
  dynTMin = 1e9;
  dynTMax = -1.0;
  let np = coopPlayerCount();
  for (var pi = 0; pi < np; pi++) {
    let pp = loadPlayerPos(pi);
    if (pp.w > 0.5) {
      let oc = ro - (pp.xyz + vec3f(0.0, 0.95, 0.0));
      let b = dot(oc, rd);
      let disc = b * b - (dot(oc, oc) - 1.6 * 1.6);
      if (disc > 0.0) {
        let sq = sqrt(disc);
        let tn = -b - sq;
        let tf = -b + sq;
        if (tf >= 0.0 && tn <= tmax) {
          pRayMask |= (1u << u32(pi));
          dynTMin = min(dynTMin, max(tn, 0.0));
          dynTMax = max(dynTMax, tf);
        }
      }
    }
  }
  let invCX = u.acGrid.z;
  if (invCX <= 0.0) { return; }
  let invCZ = u.acGrid.w;
  let minX = u.acGrid.x;
  let minZ = u.acGrid.y;
  let cellW = 1.0 / invCX;
  let cellD = 1.0 / invCZ;
  let maxX = minX + 8.0 * cellW;
  let maxZ = minZ + 8.0 * cellD;
  let minY = u.acBoundsY.x;
  let maxY = u.acBoundsY.y;

  // 3D ray-AABB clip against actor volume, clamped to [0, tmax]
  let invX = 1.0 / select(rd.x, 1e-9, abs(rd.x) < 1e-9);
  let invY = 1.0 / select(rd.y, 1e-9, abs(rd.y) < 1e-9);
  let invZ = 1.0 / select(rd.z, 1e-9, abs(rd.z) < 1e-9);
  let tx0 = (minX - ro.x) * invX; let tx1 = (maxX - ro.x) * invX;
  let ty0 = (minY - ro.y) * invY; let ty1 = (maxY - ro.y) * invY;
  let tz0 = (minZ - ro.z) * invZ; let tz1 = (maxZ - ro.z) * invZ;
  let t0 = max(max(max(min(tx0, tx1), min(ty0, ty1)), min(tz0, tz1)), 0.0);
  let t1 = min(min(min(max(tx0, tx1), max(ty0, ty1)), max(tz0, tz1)), tmax);
  if (t1 < t0) { return; }

  // Front-to-back 2D Amanatides-Woo DDA across [0..7] x [0..7]
  let p0 = ro + rd * t0;
  var gx = clamp(i32(floor((p0.x - minX) * invCX)), 0, 7);
  var gz = clamp(i32(floor((p0.z - minZ) * invCZ)), 0, 7);
  let stepX = select(-1, 1, rd.x >= 0.0);
  let stepZ = select(-1, 1, rd.z >= 0.0);
  let nextBx = minX + f32(gx + select(0, 1, rd.x >= 0.0)) * cellW;
  let nextBz = minZ + f32(gz + select(0, 1, rd.z >= 0.0)) * cellD;
  var tMaxX = select(1e9, t0 + (nextBx - p0.x) * invX, abs(rd.x) >= 1e-9);
  var tMaxZ = select(1e9, t0 + (nextBz - p0.z) * invZ, abs(rd.z) >= 1e-9);
  let tDeltaX = select(1e9, abs(cellW * invX), abs(rd.x) >= 1e-9);
  let tDeltaZ = select(1e9, abs(cellD * invZ), abs(rd.z) >= 1e-9);

  let occLo = bitcast<u32>(u.acBoundsY.z);
  let occHi = bitcast<u32>(u.acBoundsY.w);
  let hasHi = actorCount() > 128u;
  var m0 = vec4u(0u);
  var m1 = vec4u(0u);
  let tLim = t1 + 1e-4;
  for (var s = 0; s < 15; s++) {
    let cell = u32(gz * 8 + gx);
    let occWord = select(occLo, occHi, cell >= 32u);
    if ((occWord & (1u << (cell & 31u))) != 0u) {
      let b = ACGRID_V4 + cell * 2u;
      m0 |= bitcast<vec4u>(dynBuf[b]);
      if (hasHi) { m1 |= bitcast<vec4u>(dynBuf[b + 1u]); }
    }
    if (tMaxX < tMaxZ) {
      if (tMaxX > tLim) { break; }
      gx += stepX;
      if (gx < 0 || gx > 7) { break; }
      tMaxX += tDeltaX;
    } else {
      if (tMaxZ > tLim) { break; }
      gz += stepZ;
      if (gz < 0 || gz > 7) { break; }
      tMaxZ += tDeltaZ;
    }
  }
  if (shadowOnly) {
    m0 &= bitcast<vec4u>(dynBuf[SHMASK_V4]);
    if (hasHi) { m1 &= bitcast<vec4u>(dynBuf[SHMASK_V4 + 1u]); }
  }

  let nBlk = select(1u, 2u, hasHi);
  for (var blk = 0u; blk < nBlk; blk++) {
    let mv = select(m0, m1, blk == 1u);
    if ((mv.x | mv.y | mv.z | mv.w) == 0u) { continue; }
    for (var w = 0u; w < 4u; w++) {
      var bits = mv[w];
      let base = (blk * 4u + w) * 32u;
      while (bits != 0u) {
        let i = base + countTrailingZeros(bits);
        bits &= bits - 1u;
        let bnd = actorBound(i);
        if (bnd.w == 0.0 || (shadowOnly && bnd.w < 0.0)) { continue; }
        let rad = abs(bnd.w);
        let oc = ro - bnd.xyz;
        let b = dot(oc, rd);
        let disc = b * b - (dot(oc, oc) - rad * rad);
        if (disc <= 0.0) { continue; }
        let sq = sqrt(disc);
        var tn = -b - sq;
        var tf = -b + sq;
        if (tf < 0.0 || tn > tmax) { continue; }
        // Flat floor FX (shockwave rings / zones / slash arcs: non-shadow bnd.w < 0 with wide rad > 1.8m)
        // live in a thin floor slab; clip [tn, tf] to y in [bnd.y - 1.4, bnd.y + 1.4] so upper-air rays
        // don't evaluate dynDist across a giant 12m tall sphere during heavy combat!
        if (bnd.w < 0.0 && rad > 1.8) {
          let sy0 = (bnd.y - 1.4 - ro.y) * invY;
          let sy1 = (bnd.y + 1.4 - ro.y) * invY;
          tn = max(tn, min(sy0, sy1));
          tf = min(tf, max(sy0, sy1));
          if (tf < tn || tf < 0.0 || tn > tmax) { continue; }
        }
        cand[candN] = i;
        candN++;
        dynTMin = min(dynTMin, max(tn, 0.0));
        dynTMax = max(dynTMax, tf);
        if (candN >= MAX_CAND) { return; }
      }
    }
  }
}

// Hoist buildPlayerRig() ONCE per pixel for primary march (kept separate from gatherActors so prepass/shadow/secondary never allocate pRigs[4]!)
fn cachePlayerRigs() {
  if (pRayMask == 0u) { return; }
  let np = coopPlayerCount();
  for (var pi = 0; pi < np; pi++) {
    let pBit = 1u << u32(pi);
    if ((pRayMask & pBit) != 0u) {
      pRigs[u32(pi)] = buildPlayerRig(loadPlayer(pi));
      pRigMask |= pBit;
    }
  }
}

// Fast shadow / AO / reflection / GI proxy for dynamic actors & players (slim dynBuf loads, zero 96B struct copy!)
fn dynDistFastId(p: vec3f) -> vec2f {
  var best = vec2f(1e9, -3.0);
  if (pRayMask != 0u) {
    let np = coopPlayerCount();
    for (var pi = 0; pi < np; pi++) {
      if ((pRayMask & (1u << u32(pi))) == 0u) { continue; }
      let pp = loadPlayerPos(pi).xyz;
      let d = sdTapSeg(p - pp, vec3f(0.0, 0.20, 0.0), vec3f(0.0, 1.58, 0.0), 0.22, 0.25);
      if (d < best.x) { best = vec2f(d, playerIdFromIdx(pi)); }
    }
  }
  for (var k = 0u; k < candN; k++) {
    let i = cand[k];
    let bnd = actorBound(i);
    let rad = abs(bnd.w);
    let lb = length(p - bnd.xyz) - rad;
    if (lb >= best.x) { continue; }
    let ab = i * 6u;
    let Aa = dynBuf[ab];
    let ty = i32(Aa.w + 0.5);
    var d: f32;
    if (ty == 0 || ty == 3 || ty == 15 || ty == 16 || ty == 17) {
      let sc = dynBuf[ab + 1u].z;
      let q = (p - Aa.xyz) / max(sc, 0.1);
      d = sdTapSeg(q, vec3f(0.0, 0.20, 0.0), vec3f(0.0, 1.55, 0.0), 0.22, 0.26) * sc;
    } else if (ty == 8) {
      let sc = dynBuf[ab + 1u].z;
      let Ae = dynBuf[ab + 4u];
      let Af = dynBuf[ab + 5u];
      let q = qrot(vec4f(-Ae.xyz, Ae.w), p - Aa.xyz) / max(sc, 0.1);
      d = sdBox(q, Af.xyz, 0.04) * sc;
    } else {
      d = lb + rad * 0.38;
    }
    if (d < best.x) { best = vec2f(d, -100.0 - f32(i)); }
  }
  return best;
}
fn dynDistFast(p: vec3f) -> f32 { return dynDistFastId(p).x; }

// O(1) single-cell dynamic actor + player AO distance at point p0 (zero DDA, zero cand[16] in fsShade!)
fn dynPointAO(p0: vec3f) -> f32 {
  var dBest = 1e9;
  let np = coopPlayerCount();
  for (var pi = 0; pi < np; pi++) {
    let pp = loadPlayerPos(pi);
    if (pp.w > 0.5) {
      let d = sdTapSeg(p0 - pp.xyz, vec3f(0.0, 0.20, 0.0), vec3f(0.0, 1.58, 0.0), 0.22, 0.25);
      dBest = min(dBest, d);
    }
  }
  let invCX = u.acGrid.z;
  if (invCX <= 0.0 || p0.y < u.acBoundsY.x - 0.5 || p0.y > u.acBoundsY.y + 0.5) { return dBest; }
  let fx = (p0.x - u.acGrid.x) * invCX;
  let fz = (p0.z - u.acGrid.y) * u.acGrid.w;
  if (fx < 0.0 || fz < 0.0 || fx >= 8.0 || fz >= 8.0) { return dBest; }
  let cell = u32(fz) * 8u + u32(fx);
  let occWord = select(bitcast<u32>(u.acBoundsY.z), bitcast<u32>(u.acBoundsY.w), cell >= 32u);
  if ((occWord & (1u << (cell & 31u))) == 0u) { return dBest; }
  let b = ACGRID_V4 + cell * 2u;
  let hasHi = actorCount() > 128u;
  let m0 = bitcast<vec4u>(dynBuf[b]) & bitcast<vec4u>(dynBuf[SHMASK_V4]);
  var m1 = vec4u(0u);
  if (hasHi) { m1 = bitcast<vec4u>(dynBuf[b + 1u]) & bitcast<vec4u>(dynBuf[SHMASK_V4 + 1u]); }
  let nBlk = select(1u, 2u, hasHi);
  for (var blk = 0u; blk < nBlk; blk++) {
    let mv = select(m0, m1, blk == 1u);
    if ((mv.x | mv.y | mv.z | mv.w) == 0u) { continue; }
    for (var w = 0u; w < 4u; w++) {
      var bits = mv[w];
      let base = (blk * 4u + w) * 32u;
      while (bits != 0u) {
        let i = base + countTrailingZeros(bits);
        bits &= bits - 1u;
        let bnd = actorBound(i);
        if (bnd.w <= 0.0) { continue; }
        let lb = length(p0 - bnd.xyz) - bnd.w;
        if (lb >= min(dBest, 0.35)) { continue; }
        let ab = i * 6u;
        let Aa = dynBuf[ab];
        let ty = i32(Aa.w + 0.5);
        var d: f32;
        if (ty == 0 || ty == 3 || ty == 15 || ty == 16 || ty == 17) {
          let sc = dynBuf[ab + 1u].z;
          let q = (p0 - Aa.xyz) / max(sc, 0.1);
          d = sdTapSeg(q, vec3f(0.0, 0.20, 0.0), vec3f(0.0, 1.55, 0.0), 0.22, 0.26) * sc;
        } else if (ty == 8) {
          let sc = dynBuf[ab + 1u].z;
          let Ae = dynBuf[ab + 4u];
          let Af = dynBuf[ab + 5u];
          let q = qrot(vec4f(-Ae.xyz, Ae.w), p0 - Aa.xyz) / max(sc, 0.1);
          d = sdBox(q, Af.xyz, 0.04) * sc;
        } else {
          d = lb + bnd.w * 0.38;
        }
        dBest = min(dBest, d);
      }
    }
  }
  return dBest;
}

fn dynDist(p: vec3f) -> vec2f {
  var best = vec2f(1e9, -3.0);
  if (pRayMask != 0u) {
    let np = coopPlayerCount();
    for (var pi = 0; pi < np; pi++) {
      if ((pRayMask & (1u << u32(pi))) == 0u) { continue; }
      let d = playerDistOne(p, loadPlayer(pi), pi);
      if (d < best.x) { best = vec2f(d, playerIdFromIdx(pi)); }
    }
  }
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

fn primDist(p: vec3f, pr: Prim) -> f32 {
  let t = primType(pr);
  if (t == 6u) { return sdSeg(p, pr.a.xyz, pr.b.xyz, primRound(pr)); }
  let q = toLocal(p, pr);
  let h = pr.b.xyz;
  var d = 0.0;
  switch t {
    case 0u: { d = sdBox(q, h, primRound(pr)); }
    case 1u: { d = sdCyl(q, min(h.x, h.z), h.y); }
    case 2u: { d = sdCyl(q.yxz, min(h.y, h.z), h.x); }
    case 3u: { d = sdCyl(q.xzy, min(h.x, h.y), h.z); }
    case 4u: { d = length(q) - min(h.x, min(h.y, h.z)); }
    default: { d = sdPrism(q, h); }
  }
  return d;
}

fn cylGrad(c: vec3f, r: f32, hh: f32) -> vec3f {
  let rl = length(c.xz);
  let dx = rl - r;
  let dy = abs(c.y) - hh;
  let sy = select(-1.0, 1.0, c.y >= 0.0);
  let rxz = select(vec2f(1.0, 0.0), c.xz / rl, rl > 1e-6);
  if (dx > 0.0 && dy > 0.0) {
    let m = normalize(vec2f(dx, dy));
    return vec3f(rxz.x * m.x, sy * m.y, rxz.y * m.x);
  }
  if (dx > dy) { return vec3f(rxz.x, 0.0, rxz.y); }
  return vec3f(0.0, sy, 0.0);
}
fn primNormalExact(p: vec3f, pr: Prim) -> vec3f {
  let t = primType(pr);
  let q = toLocal(p, pr);
  let h = pr.b.xyz;
  var nl: vec3f;
  if (t == 0u) {
    let d = abs(q) - h + vec3f(primRound(pr));
    let m = max(d, vec3f(0.0));
    let sq = select(vec3f(-1.0), vec3f(1.0), q >= vec3f(0.0));
    if (dot(m, m) > 1e-12) { nl = normalize(m) * sq; }
    else if (d.x > d.y && d.x > d.z) { nl = vec3f(sq.x, 0.0, 0.0); }
    else if (d.y > d.z) { nl = vec3f(0.0, sq.y, 0.0); }
    else { nl = vec3f(0.0, 0.0, sq.z); }
  } else if (t == 4u) {
    let len = length(q);
    nl = select(vec3f(0.0, 1.0, 0.0), q / len, len > 1e-6);
  } else if (t == 1u) {
    nl = cylGrad(q, min(h.x, h.z), h.y);
  } else if (t == 2u) {
    nl = cylGrad(q.yxz, min(h.y, h.z), h.x).yxz;
  } else {
    nl = cylGrad(q.xzy, min(h.x, h.y), h.z).xzy;
  }
  return dirToWorld(nl, pr);
}

fn bandRange(ci: u32, y: f32) -> vec2u {
  let c = cells[ci];
  let b = u32(max(floor(y * INV_BAND), 0.0));
  if (b >= c.y) { return vec2u(0u); }
  let o = c.x + 2u * b;
  return vec2u(primIdx[o], primIdx[o + 1u]);
}
fn lightRange(ci: u32, y: f32) -> vec2u {
  let c = cells[ci];
  if (c.w == 0u) { return vec2u(0u); }
  let b = u32(max(floor(y / LBAND), 0.0));
  if (b >= c.w) { return vec2u(0u); }
  let o = c.z + 2u * b;
  return vec2u(lightIdx[o], lightIdx[o + 1u]);
}
fn cellOf(p: vec3f) -> i32 {
  let g = (p.xz - u.grid.xy) / u.grid.z;
  let ix = i32(floor(g.x)); let iz = i32(floor(g.y));
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) { return -1; }
  return iz * nx + ix;
}

// Fast exact lower-bound cull + SDF eval:
// - Axis-aligned boxes (~85% of all prims) use exact L-inf AABB cull (qm >= need) and skip
//   boundR unpack, sphere dot, toLocal, switch dispatch, and round unpack when r==0.
// - All other prims use bounding-sphere cull + primDist.
// Returns 1e9 if culled (guaranteed dd >= need), else exact primDist(p, pr).
fn evalPrimBound(p: vec3f, pr: Prim, need: f32) -> f32 {
  let aw = bitcast<u32>(pr.a.w);
  let bw = bitcast<u32>(pr.b.w);
  if ((aw & 7u) == 0u && (bw & 0xFFFFu) == 0u) {
    let q = abs(p - pr.a.xyz) - pr.b.xyz;
    let qm = max(q.x, max(q.y, q.z));
    if (qm >= need) { return 1e9; }
    let rBits = aw >> 16u;
    if (rBits == 0u) {
      return length(max(q, vec3f(0.0))) + min(qm, 0.0);
    }
    let rr = unpack2x16float(rBits).x;
    let w = q + vec3f(rr);
    return length(max(w, vec3f(0.0))) + min(qm + rr, 0.0) - rr;
  }
  var bc = pr.a.xyz;
  if ((aw & 7u) == 6u) { bc = 0.5 * (pr.a.xyz + pr.b.xyz); }
  let thr = need + unpack2x16float(bw >> 16u).x;
  if (thr <= 0.0) { return 1e9; }
  let dp = p - bc;
  if (dot(dp, dp) >= thr * thr) { return 1e9; }
  return primDist(p, pr);
}

fn mapBandDist(p: vec3f, br: vec2u) -> f32 {
  var d = 1e9;
  let cnt = br.y & 0xFFFFu;
  let end = br.x + cnt;
  let hasCSG = (br.y & 0x10000u) != 0u;
  let checkHolo = skipHolos && (br.y & 0x40000u) != 0u;
  if (!hasCSG) {
    for (var k = br.x; k < end; k++) {
      let i = primIdx[k];
      if (i32(i) == skipPrimId) { continue; }
      let pr = prims[i];
      if (checkHolo && primMat(pr) == 7u) { continue; }
      let dd = evalPrimBound(p, pr, d);
      if (dd < d) { d = dd; }
    }
  } else {
    for (var k = br.x; k < end; k++) {
      let i = primIdx[k];
      if (i32(i) == skipPrimId) { continue; }
      let pr = prims[i];
      if (checkHolo && primMat(pr) == 7u) { continue; }
      let op = primOp(pr);
      var need: f32;
      if (op == 0u) { need = d; } else if (op == 1u) { need = -d; } else { need = d + mats[i].e.z; }
      let dd = evalPrimBound(p, pr, need);
      if (dd >= 1e8) { continue; }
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
  }
  if (u.deform.x > 0.5) { d = carve(p, d); }
  return d;
}
fn mapCellDist(p: vec3f, ci: u32) -> f32 {
  let my = cellMaxY[ci];
  if (p.y > my + 0.05) { return p.y - my; }
  return mapBandDist(p, bandRange(ci, p.y));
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
fn groundDist(p: vec3f) -> f32 {
  var d = p.y;
  if (u.deform.x > 0.5 && u.city.x >= 0.0) { d = carve(p, d); }
  return d;
}
fn mapStaticGround(p: vec3f) -> f32 { return min(mapStatic(p), groundDist(p)); }
fn mapAll(p: vec3f) -> f32 { return min(mapScene(p), groundDist(p)); }

fn mapNorm(p: vec3f, id: i32) -> f32 {
  if (id == -4) { return groundDist(p); }
  if (id >= 0) { return mapStatic(p); }
  if (id <= -100) {
    let A = loadActor(u32(-100 - id));
    return actorShape(actorLocal(p, A), A) * A.b.z;
  }
  let pi = playerIdxFromId(id);
  if (pi >= 0) { return playerDistOne(p, loadPlayer(pi), pi); }
  return dynDistFast(p);
}
fn calcNormalGround(p: vec3f, t: f32) -> vec3f {
  let e = vec2f(1.0, -1.0) * (0.0015 + t * 0.0003);
  return normalize(
    e.xyy * groundDist(p + e.xyy) + e.yyx * groundDist(p + e.yyx) +
    e.yxy * groundDist(p + e.yxy) + e.xxx * groundDist(p + e.xxx));
}
fn calcNormalStatic(p: vec3f, t: f32) -> vec3f {
  let e = vec2f(1.0, -1.0) * (0.0015 + t * 0.0003);
  return normalize(
    e.xyy * mapStatic(p + e.xyy) + e.yyx * mapStatic(p + e.yyx) +
    e.yxy * mapStatic(p + e.yxy) + e.xxx * mapStatic(p + e.xxx));
}
fn calcNormalFor(p: vec3f, t: f32, id: i32) -> vec3f {
  if (id == -4) { return calcNormalGround(p, t); }
  if (id >= 0) { return calcNormalStatic(p, t); }
  let h = 0.0015 + t * 0.0003;
  var n = vec3f(0.0);
  if (id <= -100) {
    let A = loadActor(u32(-100 - id));
    for (var k = 0; k < 4; k++) {
      let off = vec3f(select(-1.0, 1.0, (k == 0) || (k == 3)), select(-1.0, 1.0, (k == 2) || (k == 3)), select(-1.0, 1.0, (k == 1) || (k == 3)));
      n += off * actorShape(actorLocal(p + off * h, A), A);
    }
    return normalize(n);
  }
  let pi = playerIdxFromId(id);
  if (pi >= 0) {
    // Hoist loadPlayer + buildPlayerRig ONCE outside all 4 normal taps (4x faster compile & runtime!)
    let D = loadPlayer(pi);
    let R = buildPlayerRig(D);
    for (var k = 0; k < 4; k++) {
      let off = vec3f(select(-1.0, 1.0, (k == 0) || (k == 3)), select(-1.0, 1.0, (k == 2) || (k == 3)), select(-1.0, 1.0, (k == 1) || (k == 3)));
      n += off * playerParts(playerLocal(p + off * h, D), D, pi, R).x;
    }
    return normalize(n);
  }
  return vec3f(0.0, 1.0, 0.0);
}

// 3D ray-AABB entry jump into the scene + actor volume (skips empty air above levels and outside the city)
fn primaryStart(ro: vec3f, rd: vec3f) -> f32 {
  let hasA = actorCount() > 0u;
  let cs = u.grid.z;
  let pad = select(0.0, 2.5, u.player.w > 0.5 || hasA);
  var gmin = u.grid.xy - vec2f(pad);
  var gmax = u.grid.xy + u.gridDim.xy * cs + vec2f(pad);
  var topY = max(u.grid.w + 0.2, select(-1e9, u.player.y + 4.0, u.player.w > 0.5));
  if (u.acGrid.z > 0.0) {
    let acMin = u.acGrid.xy;
    let acMax = acMin + vec2f(8.0 / u.acGrid.z, 8.0 / u.acGrid.w);
    gmin = min(gmin, acMin - vec2f(0.5));
    gmax = max(gmax, acMax + vec2f(0.5));
    topY = max(topY, u.acBoundsY.y + 0.5);
  }
  if (u.splitMeta.z > 0.0) {
    topY = max(topY, u.splitMeta.z + 0.5);
  }
  let invX = 1.0 / select(rd.x, 1e-6, abs(rd.x) < 1e-6);
  let invY = 1.0 / select(rd.y, 1e-6, abs(rd.y) < 1e-6);
  let invZ = 1.0 / select(rd.z, 1e-6, abs(rd.z) < 1e-6);
  let tx0 = (gmin.x - ro.x) * invX; let tx1 = (gmax.x - ro.x) * invX;
  let ty0 = (-1e4 - ro.y) * invY;   let ty1 = (topY - ro.y) * invY;
  let tz0 = (gmin.y - ro.z) * invZ; let tz1 = (gmax.y - ro.z) * invZ;
  let tEnter = max(max(min(tx0, tx1), min(ty0, ty1)), min(tz0, tz1));
  let tExit  = min(min(max(tx0, tx1), max(ty0, ty1)), max(tz0, tz1));
  if (tExit < max(tEnter, 0.0)) { return 1200.0; }
  return max(tEnter, 0.0);
}

// Conservative 3D jump-map distance lower bound (returns < 0 when inactive, deformed, or out of bounds)
fn sampleJumpSafe(p: vec3f) -> f32 {
  if (u.jumpInv.w < 0.5 || u.deform.x > 0.5) { return -1.0; }
  let uvw = (p - u.jumpMin.xyz) * u.jumpInv.xyz;
  if (any(uvw <= vec3f(0.005)) || any(uvw >= vec3f(0.995))) { return -1.0; }
  return textureSampleLevel(jumpTex, sdfVolSamp, uvw, 0.0).x - u.jumpMin.w;
}
`;

// ------------------------------------------------------------------ Module 0: Quarter-Res Conservative Depth Pre-Pass
const PREPASS_WGSL = /* wgsl */ `
@fragment fn fsPrepass(vin: VSOut) -> @location(0) f32 {
  let qp = vec2i(vin.pos.xy);
  let fd = vec2i(max(u.res.xy, vec2f(1.0)));
  let fp = min(qp * 4 + vec2i(2), fd - vec2i(1));
  let uv = (vec2f(fp) + 0.5) / vec2f(fd);
  let sv = splitView(uv);
  if (!sv.isActive) { return 0.0; }

  let ro = sv.ro;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * sv.asp + u.camUp.xyz * sv.ndc.y * tf);
  if (fowRayShrouded(ro, rd)) { return 1200.0; }
  let coneTan = 2.0 * (2.0 * tf / max(u.res.y, 1.0));
  let tmax = 1200.0;
  let tG = select(1e9, -ro.y / rd.y, rd.y < -1e-5);
  let tGCone = select(1e9, max(0.0, (ro.y - 0.12) / (coneTan - rd.y)), u.city.x >= 0.0 && rd.y < coneTan - 1e-5 && ro.y > 0.12);
  var gCrater = false;
  if (u.deform.x > 0.5 && u.city.x >= 0.0 && tG < tmax) {
    let gcm = gridMask(CRGRID_V4, u.crGrid, (ro + rd * tG).xz);
    gCrater = (gcm.x | gcm.y) != 0u;
  }
  let tEnd = min(tmax, min(tG, tGCone));
  var t = primaryStart(ro, rd);
  if (gCrater) { t = min(t, max(tG - 0.25, 0.0)); }
  if (t >= tEnd) {
    return max(0.0, tEnd - tEnd * coneTan - 0.25);
  }
  gatherActors(ro, rd, tEnd, false);
  let hasDyn = (pRayMask != 0u) || candN > 0u;
  let cs = u.grid.z;
  let invCs = 1.0 / cs;
  let gmin = u.grid.xy;
  let gmax = gmin + u.gridDim.xy * cs;
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  let mnx = (nx + MACRO - 1) / MACRO;
  let nCells = nx * nz;
  let topY = u.grid.w;
  let inv = vec2f(1.0 / select(rd.x, 1e-6, abs(rd.x) < 1e-6), 1.0 / select(rd.z, 1e-6, abs(rd.z) < 1e-6));
  let invY = 1.0 / select(rd.y, 1e-6, abs(rd.y) < 1e-6);
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5);
  let acTopY = select(-1e9, u.acBoundsY.y + 0.5, u.acGrid.z > 0.0);
  let ceilY = max(topY, select(-1e9, max(u.player.y + 4.0, acTopY), hasDyn));

  let preSteps = select(48, 28, u.city.x < 0.0);
  for (var i = 0; i < preSteps; i++) {
    if (t >= tEnd) { t = tEnd; break; }
    let coneR = t * coneTan + 0.12;
    let p = ro + rd * t;
    if (p.y > ceilY + coneR + 0.1 && rd.y >= coneTan) { t = tEnd; break; }
    if (hasDyn && t >= dynTMin - coneR - 0.25) { break; }
    if (u.deform.x > 0.5) {
      let cm = gridMask(CRGRID_V4, u.crGrid, p.xz);
      if ((cm.x | cm.y) != 0u) { break; }
    }
    if (u.city.x >= 0.0 && p.y <= coneR) { break; }
    var stp: f32;
    let g = (p.xz - gmin) * invCs;
    if (g.x >= 0.0 && g.y >= 0.0 && g.x < u.gridDim.x && g.y < u.gridDim.y) {
      let ix = i32(g.x); let iz = i32(g.y);
      let mx = ix / MACRO; let mz = iz / MACRO;
      let mY = cellMaxY[nCells + mz * mnx + mx];
      if (p.y > mY + coneR + 0.05) {
        let mmin = gmin + vec2f(f32(mx * MACRO), f32(mz * MACRO)) * cs;
        let mmax = min(mmin + vec2f(cs * f32(MACRO)), gmax);
        let tx = (select(mmin.x, mmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(mmin.y, mmax.y, rd.z > 0.0) - p.z) * inv.y;
        stp = min(max(min(tx, tz), 0.0) + 0.01, max((p.y - mY - coneR) * descend, 0.02));
      } else {
        let ci = u32(iz * nx + ix);
        let cmin = gmin + vec2f(f32(ix), f32(iz)) * cs;
        let cmax = cmin + vec2f(cs);
        let tx = (select(cmin.x, cmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(cmin.y, cmax.y, rd.z > 0.0) - p.z) * inv.y;
        var tExit = max(min(tx, tz), 0.0) + 0.01;
        let cY = cellMaxY[ci];
        if (p.y > cY + coneR + 0.05) {
          stp = min(tExit, max((p.y - cY - coneR) * descend, 0.02));
        } else {
          let jSafe = sampleJumpSafe(p);
          if (jSafe > max(0.25, coneR)) {
            stp = jSafe;
          } else if (p.y > cY + 0.05) {
            break;
          } else {
            let bnd = max(floor(p.y * INV_BAND), 0.0);
            if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) * invY + 0.01); }
            else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) * invY + 0.01); }
            let br = bandRange(ci, p.y);
            if ((br.y & 0xFFFFu) == 0u) {
              stp = tExit;
            } else {
              let d = mapBandDist(p, br);
              if (d <= coneR) { break; }
              stp = min(d, tExit);
            }
          }
        }
      }
    } else {
      if (!hasDyn && !gCrater && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { t = tEnd; break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
    }
    if (hasDyn) {
      stp = min(stp, max(dynTMin - coneR - 0.25 - t, 0.0));
      if (stp <= 0.0) { break; }
    }
    t += stp;
  }
  return max(0.0, t - t * coneTan - 0.25);
}
`;

// ------------------------------------------------------------------ materials & lighting (primary + secondary)
const MATERIALS_WGSL = /* wgsl */ `
const HORIZON = vec3f(0.085, 0.03, 0.09);
var<private> curCamPos: vec3f = vec3f(0.0);

fn fogColor(rd: vec3f) -> vec3f {
  let dn = clamp(hf(-rd.y) * hf(2.5), hf(0.0), hf(1.0));
  let up = clamp(hf(rd.y) * hf(2.0), hf(0.0), hf(1.0));
  let horN = hv3(HORIZON);
  let nFog = mix(mix(horN, hv3(0.03, 0.014, 0.04), dn), hv3(0.03, 0.025, 0.06), up);
  let d = hf(dayAmt());
  if (d < hf(0.001) || u.city.x < 0.0) { return vec3f(nFog); }
  let dawnHor = hv3(0.74, 0.36, 0.28);
  let dayHor = hv3(0.60, 0.76, 0.92);
  let dayUp = hv3(0.24, 0.48, 0.82);
  let dayDn = hv3(0.38, 0.44, 0.52);
  let dt = smoothstep(hf(0.35), hf(0.85), d);
  let hor = mix(dawnHor, dayHor, dt);
  let dFog = mix(mix(hor, dayDn, dn), mix(hv3(0.22, 0.24, 0.42), dayUp, dt), up);
  return vec3f(mix(nFog, dFog, smoothstep(hf(0.02), hf(0.45), d)));
}

fn sky(rd: vec3f) -> vec3f {
  let y = max(rd.y, 0.0);
  let d = dayAmt();
  let nightBase = mix(HORIZON, vec3f(0.004, 0.006, 0.02), pow(y, 0.4));
  let dawnBase = mix(vec3f(0.86, 0.38, 0.24), vec3f(0.10, 0.14, 0.34), pow(y, 0.5));
  let dayBase = mix(vec3f(0.62, 0.80, 0.96), vec3f(0.12, 0.36, 0.78), pow(y, 0.55));
  var c = mix(nightBase, mix(dawnBase, dayBase, smoothstep(0.35, 0.85, d)), smoothstep(0.02, 0.42, d));
  // Stars fade out after dawn
  let starVis = 1.0 - smoothstep(0.08, 0.35, d);
  if (starVis > 0.01) {
    let sp = floor(rd * 350.0);
    let sh = hash31(sp);
    c += vec3f(0.7, 0.75, 1.0) * step(0.9985, sh) * (sh - 0.9985) * 600.0 * smoothstep(0.1, 0.4, y) * starVis;
  }
  if (rd.y > 0.0) {
    let cp = rd.xz / (rd.y + 0.12) * 1.6 + vec2f(time() * 0.01, 0.0);
    let cl = smoothstep(0.45, 0.85, fbm2(cp));
    let nCloud = vec3f(0.12, 0.04, 0.11) * (1.0 - y);
    let dawnCloud = vec3f(1.0, 0.62, 0.42);
    let dayCloud = vec3f(0.96, 0.98, 1.02);
    let cloudCol = mix(nCloud, mix(dawnCloud, dayCloud, smoothstep(0.38, 0.85, d)), smoothstep(0.05, 0.45, d));
    c = mix(c, cloudCol, cl * mix(0.7, 0.58, d) * (1.0 - smoothstep(0.2, 0.9, y)));
  }
  let sd = skyLightDir();
  let mm = dot(rd, sd);
  let orbCol = mix(vec3f(0.95, 0.9, 1.0), mix(vec3f(3.0, 1.6, 0.75), vec3f(3.2, 3.0, 2.5), smoothstep(0.35, 0.85, d)), smoothstep(0.05, 0.4, d));
  let haloCol = mix(vec3f(0.25, 0.25, 0.45), mix(vec3f(1.0, 0.45, 0.18), vec3f(0.85, 0.82, 0.68), smoothstep(0.35, 0.85, d)), smoothstep(0.05, 0.4, d));
  c += orbCol * smoothstep(0.9990, 0.99965, mm) * mix(1.6, 2.2, d);
  c += haloCol * pow(max(mm, 0.0), mix(300.0, 28.0, d)) * mix(0.4, 0.55, d);
  return c;
}

struct Surf { alb: vec3f, emit: vec3f, refl: f32, spec: f32, rough: f32, metal: f32 };

fn rarCol(r: f32) -> vec3f {
  let i = i32(r + 0.5);
  if (i == 1) { return vec3f(0.29, 0.66, 1.0); }
  if (i == 2) { return vec3f(1.0, 0.82, 0.16); }
  if (i == 3) { return vec3f(1.0, 0.48, 0.1); }
  return vec3f(0.72, 0.77, 0.82);
}
fn classColFor(clsF: f32) -> vec3f {
  let c = i32(clsF + 0.5);
  if (c == 1) { return vec3f(0.02, 0.85, 0.91); }
  if (c == 2) { return vec3f(1.0, 0.82, 0.16); }
  if (c == 3) { return vec3f(0.22, 1.0, 0.54); }
  return vec3f(1.0, 0.16, 0.43);
}

fn applyCraterShade(p: vec3f, k: u32, s: ptr<function, Surf>) {
  let c = crater(k);
  if (u.city.x >= 0.0) {
    // city mode: 3D blast scorch, molten rim, and carved street crater pit
    let dist = length(p - c.xyz);
    if (dist > c.w * 1.95) { return; }
    let rim = 1.0 - smoothstep(c.w * 0.82, c.w * 1.9, dist);
    let g = noise2(p.xz * 2.0 + vec2f(p.y * 2.0, f32(k) * 3.7));
    let burn = rim * (0.65 + 0.35 * g);
    let inPit = p.y < -0.02;
    if (inPit) {
      let depth = clamp(-p.y / max(c.w * 0.75, 0.5), 0.0, 1.0);
      (*s).alb = mix(vec3f(0.08, 0.075, 0.07), vec3f(0.014, 0.012, 0.014), sqrt(depth)) * (0.65 + 0.7 * g);
      (*s).rough = 0.95; (*s).refl = 0.0; (*s).metal = 0.0; (*s).spec = 0.25;
      let age = craterAge(k);
      let crackLine = 1.0 - smoothstep(0.0, 0.055, abs(noise2(p.xz * 0.55 + vec2f(f32(k) * 7.3, p.y * 0.4)) - 0.5));
      let magma = crackLine * smoothstep(0.18, 0.85, depth) * exp(-age * 0.14);
      (*s).emit += vec3f(2.6, 0.58, 0.1) * magma * 3.2;
    } else {
      (*s).alb *= 1.0 - 0.85 * burn;
      (*s).refl *= 1.0 - burn;
      (*s).rough = mix((*s).rough, 0.94, burn);
      (*s).spec *= 1.0 - 0.7 * burn;
      (*s).emit *= 1.0 - 0.85 * burn;
    }
    let age = craterAge(k);
    let rimHot = select(1.0 - smoothstep(0.0, c.w * 0.28, abs(dist - c.w)), 1.0 - smoothstep(0.0, 0.55, -p.y), inPit) * exp(-age * 0.18);
    let crack = smoothstep(0.45, 0.86, g);
    (*s).emit += vec3f(2.4, 0.52, 0.1) * rimHot * (0.25 + 1.6 * crack) * 2.2;
    return;
  }
  let fy = c.y - c.w * 0.55;
  let open = c.w * 0.835;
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
fn craterShade(p: vec3f, s: ptr<function, Surf>) {
  if (u.city.x < 0.0 && p.y > u.deform.z + 0.65) { return; }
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

fn chunkSurf(pTex: vec3f, nLoc: vec3f, pr: Prim, mt: Mat) -> Surf {
  let mid = i32(primMat(pr));
  let col = mt.d.rgb;
  let em = mt.d.w;
  let g = noise2(pTex.xz * 1.35 + vec2f(pTex.y * 0.9, pTex.z * 0.4));
  if (mid == 8 && em > 0.2) {
    let cr = smoothstep(0.54, 0.88, g);
    return Surf(vec3f(0.032, 0.028, 0.032) * (0.55 + 0.85 * g), col * em * cr, 0.0, 0.25, 0.94, 0.15 * cr);
  }
  if (mid == 7) {
    let scan = 0.65 + 0.35 * sin(pTex.y * 12.0 - time() * 8.0);
    return Surf(vec3f(0.0), col * em * 0.75 * scan, 0.0, 0.25, 0.6, 0.0);
  }
  if (mid == 3 || mid == 5 || mid == 6) {
    return Surf(col * 0.12, col * em, 0.0, 0.25, 0.55, 0.0);
  }
  if (mid == 2 || mid == 4) {
    if (abs(nLoc.y) < 0.5) {
      let wuv = vec2f(select(pTex.x, pTex.z, abs(nLoc.x) > abs(nLoc.z)), pTex.y) * vec2f(0.45, 0.33);
      let wf = fract(wuv);
      let pane = step(0.14, wf.x) * step(wf.x, 0.86) * step(0.18, wf.y) * step(wf.y, 0.84);
      let lit = step(0.42, hash21(floor(wuv))) * pane;
      let winCol = mix(col * (0.7 + 0.3 * g), vec3f(0.04, 0.06, 0.09), pane);
      return Surf(winCol, col * em * lit * select(0.95, 0.55, mid == 4), 0.22 * pane, mix(0.35, 0.9, pane), mix(0.75, 0.14, pane), 0.15 * (1.0 - pane));
    }
    return Surf(col * (0.75 + 0.3 * g), vec3f(0.0), 0.0, 0.3, 0.78, 0.0);
  }
  if (mid == 1) {
    let seam = smoothstep(0.02, 0.06, min(fract(pTex.y * 0.5), 1.0 - fract(pTex.y * 0.5)));
    return Surf(col * (0.78 + 0.3 * g) * (0.65 + 0.35 * seam), vec3f(0.0), 0.06, 0.72, 0.34 + 0.16 * g, 0.52 * seam);
  }
  return Surf(col * (0.76 + 0.36 * g), vec3f(0.0), 0.0, 0.32, clamp(0.78 - 0.12 * g, 0.45, 0.92), 0.0);
}

fn propSurf(q: vec3f, nWorld: vec3f, A: Actor) -> Surf {
  let h = A.f.xyz; let col = A.c.rgb; let em = A.c.w; let dmg = A.d.y;
  let mat = i32(A.f.w + 0.5); let sh = i32(A.d.x + 0.5);
  if (sh == 17) {
    let slot = u32(A.b.x + 0.5);
    let cr = evalChunkDist(q, slot);
    if (cr.y >= 0.0) {
      let absIdx = u32(cr.y + 0.5);
      let b = RIG_PRIM_V4 + absIdx * 4u;
      let pr = Prim(dynBuf[b], dynBuf[b + 1u]);
      let mt = Mat(dynBuf[b + 2u], dynBuf[b + 3u]);
      let origCom = dynBuf[RIG_HDR_V4 + slot * 2u + 1u].xyz;
      let nLoc = normalize(qrot(vec4f(-A.e.xyz, A.e.w), nWorld) + vec3f(1e-5, 0.0, 0.0));
      var cs = chunkSurf(q + origCom, nLoc, pr, mt);
      let pMid = primMat(pr);
      if (pMid != 8u) {
        // Subtle power flicker / dimming as the detached structure breaks apart
        let flick = 0.85 + 0.15 * sin(time() * 19.0 + A.b.y * 7.0 + q.y * 0.7);
        cs.emit *= clamp(em, 0.2, 1.35) * select(1.0, flick, dmg > 0.25);
      }
      // Charred fracture plane & glowing exposed rebar along the break underside
      let cutY = A.d.w;
      if (cutY > -900.0 && q.y < cutY + 0.42 && nLoc.y < -0.35) {
        let g = noise2((q.xz + origCom.xz) * 1.45 + vec2f(A.b.y * 3.7));
        let rebar = smoothstep(0.68, 0.92, g);
        cs.alb = vec3f(0.032, 0.03, 0.034) * (0.55 + 0.85 * g);
        cs.rough = 0.95; cs.refl = 0.0; cs.metal = 0.25 * rebar;
        cs.emit = vec3f(2.0, 0.48, 0.10) * rebar * clamp(1.1 - dmg * 0.45, 0.25, 1.1);
      } else if (dmg > 0.05) {
        let sc = smoothstep(0.42, 0.88, noise2((q.xy + origCom.xy) * 0.45 + q.z * 0.3) + dmg * 0.35);
        cs.alb *= 1.0 - 0.45 * sc * dmg;
        cs.refl *= 1.0 - 0.65 * dmg;
      }
      return cs;
    }
    return Surf(vec3f(0.09, 0.095, 0.11), vec3f(0.0), 0.0, 0.35, 0.8, 0.0);
  }
  if (sh >= 1 && sh <= 15) {
    let pslot = 34u + u32(sh - 1);
    if (dynBuf[RIG_HDR_V4 + pslot * 2u].y > 0.5) {
      let pr = evalRigDist(q, pslot);
      if (pr.y >= 0.0) { return rigSurfFromPrim(u32(pr.y + 0.5), q, normalize(q + vec3f(0.0, 0.001, 0.0)), col, max(0.6, em * 0.5)); }
    }
  }
  var s = Surf(col, vec3f(0.0), 0.0, 0.35, 0.7, 0.0);
  let gn = noise2(q.xz * 9.0 + q.y * 3.0);
  if (mat == 0) {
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
    s.alb = vec3f(0.55, 0.06, 0.04); s.rough = 0.35; s.spec = 0.6;
    let band = abs(q.y + h.y * 0.05) < h.y * 0.18;
    if (band) { s.alb = select(vec3f(0.02), vec3f(0.9, 0.65, 0.05), fract((q.y + atan2(q.x, q.z) * 0.3) * 4.0) > 0.5); }
    if (q.y > h.y * 0.5) { s.alb = vec3f(0.7); }
    if (q.y > h.y * 0.82) { s.alb = vec3f(0.08); s.metal = 0.8; s.emit = vec3f(1.0, 0.1, 0.05) * em; }
  } else if (mat == 4) {
    s.alb = col * (0.7 + 0.4 * gn); s.metal = 0.4; s.rough = 0.5;
    if (abs(q.y - h.y * 0.15) < 0.05 || q.y > h.y - 0.03) { s.emit = vec3f(0.45, 1.0, 0.2) * em * (0.7 + 0.3 * sin(time() * 3.0 + q.x * 8.0)); }
  } else if (mat == 5) {
    let band = step(0.82, fract(q.y / h.y * 2.5 + 0.2));
    s.alb = mix(col, vec3f(0.85, 0.75, 0.5), band * 0.8);
    s.rough = 0.28; s.spec = 0.7;
  } else if (mat == 6) {
    let rib = step(0.85, fract(q.y / h.y * 3.0));
    s.alb = col * 0.4;
    s.emit = col * em * (1.0 - 0.7 * rib) * (0.9 + 0.1 * sin(time() * 7.0 + A.b.y));
    s.rough = 0.9;
  } else if (mat == 7) {
    s.alb = vec3f(0.05, 0.055, 0.065); s.metal = 0.5; s.rough = 0.4;
    if (q.y > h.y * 0.3 && q.z > -h.z * 0.1 && abs(q.x) < h.x * 0.8) {
      let row = floor(q.y * 30.0);
      let txt = step(0.45, hash21(vec2f(floor(q.x * 22.0), row - floor(time() * 4.0)))) * step(0.3, fract(q.y * 30.0));
      let dead = step(0.6, dmg) * step(0.5, hash11(floor(time() * 12.0)));
      s.emit = col * em * (0.25 + 0.75 * txt) * (1.0 - dead);
      s.alb = vec3f(0.01); s.refl = 0.4; s.rough = 0.08;
    }
  } else if (mat == 8) {
    s.alb = vec3f(0.75, 0.55, 0.25); s.metal = 1.0; s.rough = 0.3;
    let cq = vec3f(abs(abs(q.x) - h.x * 0.375) - h.x * 0.375, q.y - h.y * 0.7, q.z);
    if (abs(cq.y) < h.y * 0.15 && length(cq.xz) < 0.05) { s.alb = vec3f(0.85, 0.82, 0.75); s.metal = 0.0; s.rough = 0.6; }
    if (cq.y > h.y * 0.14) { s.emit = vec3f(1.0, 0.6, 0.2) * em; s.alb = vec3f(0.0); }
  } else if (mat == 9) {
    // collapsing cyberpunk building slab: architectural facade, lit flickering windows, neon trim & scorched break plane
    let st = i32(A.b.x + 0.5);
    let sd = A.b.y;
    let e = h - abs(q);
    let isTop = e.y < 0.18 && q.y > 0.0;
    let isBot = e.y < 0.28 && q.y < 0.0;
    let isWall = !isTop && !isBot;
    if (st == 1) { s = Surf(vec3f(0.04, 0.06, 0.09), vec3f(0.0), 0.55, 0.9, 0.16, 0.25); }
    else if (st == 2) { s = Surf(vec3f(0.11, 0.12, 0.14), vec3f(0.0), 0.08, 0.55, 0.45, 0.72); }
    else { s = Surf(vec3f(0.10, 0.105, 0.125), vec3f(0.0), 0.04, 0.4, 0.78, 0.08); }
    if (isWall) {
      let uCoord = select(q.x + h.x, q.z + h.z, e.x < e.z);
      let vCoord = q.y + h.y;
      let cellU = floor(uCoord / 1.9);
      let cellV = floor(vCoord / 3.3);
      let fu = fract(uCoord / 1.9);
      let fv = fract(vCoord / 3.3);
      let win = fu > 0.16 && fu < 0.84 && fv > 0.26 && fv < 0.78;
      if (win) {
        let wh = hash21(vec2f(cellU + sd * 17.0, cellV + sd * 31.0));
        let flick = 0.72 + 0.28 * sin(time() * 22.0 + wh * 50.0);
        let lit = step(0.46, wh) * em * flick;
        s.alb = vec3f(0.015, 0.02, 0.03);
        s.refl = 0.7; s.rough = 0.08; s.spec = 1.0;
        let wcol = mix(vec3f(1.0, 0.86, 0.58), col, step(0.72, wh));
        s.emit = wcol * lit * 1.45;
      }
      // neon edge trim at parapet & corners
      if (q.y > h.y - 0.26 || (e.x < 0.14 && e.z < 0.14)) {
        s.emit += col * max(em, 0.3) * 1.15;
      }
    } else if (isTop) {
      s.alb = vec3f(0.06, 0.065, 0.08); s.rough = 0.82;
      if (min(e.x, e.z) < 0.28) { s.emit = col * max(em, 0.35) * 1.3; }
    } else if (isBot) {
      // fractured underside with glowing rebar/embers
      let g = noise2(q.xz * 1.6 + vec2f(sd * 5.0));
      s.alb = vec3f(0.035, 0.032, 0.035) * (0.6 + 0.8 * g); s.rough = 0.95;
      s.emit = vec3f(1.8, 0.42, 0.08) * smoothstep(0.55, 0.9, g) * clamp(1.0 - dmg * 0.5, 0.2, 1.0) * 1.4;
    }
  } else if (mat == 10) {
    // cyberpunk car: sleek metallic body, dark cabin glass, headlights, tail-light bar & neon underglow
    s = Surf(mix(vec3f(0.06, 0.065, 0.085), col * 0.45, 0.55), vec3f(0.0), 0.38, 0.85, 0.22, 0.78);
    let onWheel = abs(q.x) > h.x * 0.84 && q.y < -h.y * 0.15 && abs(abs(q.z) - h.z * 0.62) < h.y * 0.52;
    if (onWheel) {
      s = Surf(vec3f(0.02, 0.02, 0.025), vec3f(0.0), 0.0, 0.2, 0.88, 0.0);
    } else if (q.y > h.y * 0.18 && abs(q.z + h.z * 0.08) < h.z * 0.46) {
      s = Surf(vec3f(0.01, 0.018, 0.028), vec3f(0.0), 0.85, 1.0, 0.06, 0.0);
    } else if (q.z > h.z - 0.18 && abs(q.x) > h.x * 0.42 && abs(q.y + h.y * 0.06) < h.y * 0.22) {
      s.emit = vec3f(0.85, 0.96, 1.0) * max(em, 1.0) * 3.8;
    } else if (q.z < -h.z + 0.18 && abs(q.y + h.y * 0.04) < h.y * 0.18) {
      s.emit = vec3f(1.0, 0.08, 0.22) * max(em, 1.0) * 3.6;
    } else if (q.y < -h.y * 0.38 && abs(q.x) > h.x * 0.7) {
      s.emit = col * max(em, 0.8) * 1.8;
    }
  } else if (mat == 11) {
    // street trash can: brushed ribbed steel + hazard band + LED status ring
    let rib = 0.5 + 0.5 * cos(atan2(q.x, q.z) * 18.0);
    s = Surf(vec3f(0.14, 0.15, 0.17) * (0.85 + 0.25 * rib), vec3f(0.0), 0.08, 0.55, 0.42, 0.72);
    if (abs(q.y - h.y * 0.25) < 0.07) { s.emit = col * max(em, 0.8) * 1.4; }
  } else if (mat == 12) {
    // neon street bench: dark composite slats + steel supports + neon under-seat edge
    let slat = step(0.15, fract(q.z * 9.0));
    s = Surf(vec3f(0.11, 0.10, 0.12) * (0.75 + 0.25 * slat), vec3f(0.0), 0.05, 0.45, 0.55, 0.35);
    if (q.y < -h.y * 0.22) { s.alb = vec3f(0.2, 0.22, 0.25); s.metal = 0.8; s.rough = 0.32; }
    if (q.z > h.z * 0.72 && abs(q.y + h.y * 0.08) < 0.08) { s.emit = col * max(em, 0.9) * 2.2; }
  } else if (mat == 13) {
    // cyberpunk vending machine: glowing product rows & neon marquee
    s = Surf(vec3f(0.06, 0.07, 0.09), vec3f(0.0), 0.12, 0.6, 0.38, 0.65);
    if (q.z > h.z - 0.08 && abs(q.x) < h.x * 0.82) {
      if (q.y > h.y * 0.68) {
        s.emit = col * max(em, 1.0) * 2.8;
      } else if (q.y > -h.y * 0.28) {
        let row = floor((q.y + h.y) * 3.8);
        let cx = floor((q.x + h.x) * 5.2);
        let h1 = hash21(vec2f(cx + A.b.y * 7.0, row));
        let item = step(0.22, fract((q.y + h.y) * 3.8)) * step(0.18, fract((q.x + h.x) * 5.2));
        let pcol = mix(col, vec3f(1.0, 0.85, 0.35), step(0.55, h1));
        s.alb = vec3f(0.02); s.refl = 0.6; s.rough = 0.08;
        s.emit = pcol * (0.45 + 1.35 * item) * max(em, 0.8);
      }
    }
  } else if (mat == 14) {
    // cyberpunk flying spinner: metallic aero hull, glossy canopy, pulsing anti-grav thruster rings,
    // twin afterburners, dual headlights, full-width crimson tail bar & optional patrol strobe bar
    let seam = smoothstep(0.03, 0.06, abs(fract(q.z * 0.9) - 0.5));
    s = Surf(mix(vec3f(0.05, 0.055, 0.075), col * 0.48, 0.58) * (0.88 + 0.12 * seam), vec3f(0.0), 0.44, 0.9, 0.20, 0.82);
    let isPatrol = A.b.y >= 50.0;
    let pulse = 0.82 + 0.18 * sin(time() * 14.0 + A.b.y * 2.3);
    let onPod = abs(q.x) > h.x * 0.60 && abs(abs(q.z) - h.z * 0.50) < h.z * 0.26;
    if (q.z < -h.z * 0.98) {
      // glowing crimson-orange neon light-trail streaks behind cruising spinners
      let sp = max(A.b.x, 0.1);
      let tf = clamp((-h.z * 0.96 - q.z) / max(h.z * 1.35 * sp, 0.1), 0.0, 1.0);
      let fade = (1.0 - tf) * (1.0 - tf);
      s = Surf(vec3f(0.02), vec3f(0.0), 0.0, 0.0, 0.9, 0.0);
      let tcol = select(vec3f(1.0, 0.12, 0.24), vec3f(0.22, 0.72, 1.0), isPatrol);
      s.emit = tcol * max(em, 1.0) * (4.6 * fade + 0.55) * pulse;
    } else if (isPatrol && q.y > h.y * 0.52 && abs(q.z + h.z * 0.08) < h.z * 0.14 && abs(q.x) < h.x * 0.42) {
      let flash = step(0.5, fract(time() * 3.8 + A.b.y * 0.17));
      let isLeft = q.x > 0.0;
      let redOn = select(flash, 1.0 - flash, isLeft);
      s.alb = vec3f(0.03); s.rough = 0.1;
      s.emit = mix(vec3f(0.10, 0.45, 1.0), vec3f(1.0, 0.08, 0.18), redOn) * max(em, 1.0) * 5.2;
    } else if (onPod && q.y < -h.y * 0.22) {
      // glowing anti-grav repulsor pads beneath the 4 nacelles
      s.alb = vec3f(0.02); s.rough = 0.2;
      s.emit = mix(vec3f(0.14, 0.88, 1.0), col, 0.28) * max(em, 1.0) * 3.2 * pulse;
    } else if (q.y > h.y * 0.16 && abs(q.z + h.z * 0.05) < h.z * 0.44 && abs(q.x) < h.x * 0.54) {
      // dark reflective aero canopy glass
      s = Surf(vec3f(0.01, 0.02, 0.032), vec3f(0.0), 0.92, 1.0, 0.05, 0.0);
    } else if (q.z > h.z * 0.82 && abs(q.x) > h.x * 0.20 && abs(q.y + h.y * 0.06) < h.y * 0.22) {
      // dual high-beam forward headlights
      s.emit = vec3f(0.92, 0.97, 1.0) * max(em, 1.0) * 4.8;
    } else if (q.z < -h.z * 0.86 && abs(abs(q.x) - h.x * 0.32) < h.y * 0.24 && abs(q.y + h.y * 0.06) < h.y * 0.24) {
      // twin rear plasma afterburner cores
      s.emit = vec3f(0.28, 0.82, 1.0) * max(em, 1.0) * 5.0 * pulse;
    } else if (q.z < -h.z * 0.84 && abs(q.y + h.y * 0.04) < h.y * 0.18) {
      // full-width neon crimson tail-light bar
      s.emit = vec3f(1.0, 0.08, 0.20) * max(em, 1.0) * 4.4;
    } else if (onPod && abs(q.x) > h.x * 0.96 && abs(q.y + h.y * 0.12) < h.y * 0.08) {
      // neon side accent strips along outer hover pods
      s.emit = col * max(em, 0.9) * 2.4;
    } else if (onPod) {
      // dark armored carbon nacelles
      s = Surf(vec3f(0.045, 0.05, 0.06), vec3f(0.0), 0.18, 0.7, 0.35, 0.75);
    }
  }
  if (dmg > 0.01) {
    let sc = smoothstep(0.3, 0.8, noise2(q.xy * 6.0 + q.z * 4.0) + dmg * 0.6);
    s.alb *= 1.0 - 0.7 * sc * dmg;
    s.refl *= 1.0 - dmg;
  }
  s.emit += mix(s.alb, vec3f(1.0, 0.95, 0.9), 0.5) * A.b.w * 0.8;
  return s;
}

fn rigScaleFromCode(c: u32) -> f32 {
  let lut = array<f32, 8>(1.5, 3.0, 5.0, 8.0, 12.0, 18.0, 28.0, 44.0);
  return lut[min(c, 7u)];
}
fn sampleRigTriplanar(lp: vec3f, ln: vec3f, layer: i32, sc: f32) -> vec3f {
  let w = pow(abs(ln), vec3f(4.0));
  let wn = w / max(w.x + w.y + w.z, 1e-4);
  let tx = textureSampleLevel(sdfTexArr, sdfTexSamp, lp.zy * sc, layer, 0.0).rgb;
  let ty = textureSampleLevel(sdfTexArr, sdfTexSamp, lp.xz * sc, layer, 0.0).rgb;
  let tz = textureSampleLevel(sdfTexArr, sdfTexSamp, lp.xy * sc, layer, 0.0).rgb;
  return pow(max(tx * wn.x + ty * wn.y + tz * wn.z, vec3f(0.0)), vec3f(2.2));
}
fn rigSurfFromPrim(primAbsIdx: u32, q: vec3f, nLocal: vec3f, tintCol: vec3f, glowScale: f32) -> Surf {
  let b = RIG_PRIM_V4 + primAbsIdx * 4u;
  let v0 = dynBuf[b];
  let v1 = dynBuf[b + 1u];
  let v2 = dynBuf[b + 2u];
  let v3 = dynBuf[b + 3u];
  let fl = bitcast<u32>(v0.w);
  let shape = fl & 7u;
  let mirror = (fl & 64u) != 0u;
  let useTint = (fl & 128u) != 0u;
  let pat = (fl >> 20u) & 15u;
  let texSlot = (fl >> 24u) & 31u;
  let sc = rigScaleFromCode((fl >> 29u) & 7u);
  let am = unpack4x8unorm(bitcast<u32>(v3.x));
  let er = unpack4x8unorm(bitcast<u32>(v3.y));
  var qq = q;
  var nn = nLocal;
  if (mirror) {
    if (qq.x < 0.0) { nn.x = -nn.x; }
    qq.x = abs(qq.x);
  }
  let lp = qrot(v1, qq - v0.xyz);
  let ln = normalize(qrot(v1, nn) + vec3f(1e-5, 0.0, 0.0));
  var alb = am.rgb;
  var metal = am.w;
  var rough = clamp(er.w, 0.08, 0.95);
  if (shape == 7u) {
    alb = sampleRigVolume(lp, v2.xyz, v2.w).rgb * am.rgb;
  }
  let ecol = select(er.rgb, tintCol, useTint);
  var emit = ecol * v3.z * glowScale;
  if (texSlot > 0u) {
    let tc = sampleRigTriplanar(lp, ln, i32(texSlot - 1u), sc * 0.45);
    let lum = dot(tc, vec3f(0.299, 0.587, 0.114));
    alb = mix(alb * tc * 1.65, tc, 0.45);
    rough = clamp(rough * (1.28 - lum * 0.65), 0.08, 0.95);
  }
  if (pat > 0u) {
    let an = abs(ln);
    let uv = select(select(lp.xy, lp.zy, an.x >= an.y && an.x >= an.z), lp.xz, an.y >= an.x && an.y >= an.z) * sc;
    if (pat == 1u) {
      let g = uv * 2.6; let id = floor(g); let f = fract(g);
      let fiber = select(sin(f.y * 3.14159), sin(f.x * 3.14159), (u32(abs(id.x + id.y)) & 1u) == 0u);
      alb *= (0.52 + 0.68 * fiber); rough = clamp(mix(0.42, 0.14, fiber), 0.08, 0.95); metal = max(metal, 0.35);
    } else if (pat == 2u) {
      let st = sin(uv.y * 18.0 + sin(uv.x * 3.0) * 1.5) * 0.5 + 0.5;
      alb *= (0.78 + 0.35 * st); metal = max(metal, 0.78); rough = clamp(rough * (1.15 - 0.35 * st), 0.10, 0.85);
    } else if (pat == 3u) {
      let h = uv * 1.4; let row = floor(h.y);
      let fx = fract(h.x + select(0.0, 0.5, (u32(abs(row)) & 1u) == 1u)) - 0.5; let fy = fract(h.y) - 0.5;
      let seam = smoothstep(0.39, 0.45, max(abs(fx) * 0.866 + abs(fy) * 0.5, abs(fy)));
      alb *= (1.1 - seam * 0.58); rough = clamp(mix(rough, 0.72, seam), 0.08, 0.95); emit += ecol * seam * 0.28;
    } else if (pat == 4u) {
      let g = uv * 0.85; let f = abs(fract(g) - 0.5);
      let seam = smoothstep(0.45, 0.49, max(f.x, f.y));
      let rivet = 1.0 - smoothstep(0.04, 0.075, length(f - vec2f(0.38, 0.38)));
      alb = alb * (0.88 + 0.22 * hash21(floor(g))) * (1.0 - seam * 0.65) + vec3f(0.18) * rivet;
      metal = clamp(metal + rivet * 0.35, 0.0, 1.0);
    } else if (pat == 5u) {
      let g = uv * 1.4; let id = floor(g); let f = fract(g); let r = hash21(id);
      let mask = max(max(smoothstep(0.08, 0.03, abs(f.y - 0.5)) * step(0.3, r), smoothstep(0.08, 0.03, abs(f.x - 0.5)) * step(0.45, fract(r * 7.3))), smoothstep(0.16, 0.09, length(f - 0.5)) * step(0.62, r));
      alb *= (1.0 - mask * 0.35); emit += ecol * mask * 1.25;
    } else if (pat == 6u) {
      let stripe = step(0.5, fract((uv.x + uv.y) * 0.9));
      alb = mix(vec3f(0.04, 0.045, 0.055), max(ecol * 0.72, vec3f(0.88, 0.62, 0.06)), stripe);
    } else if (pat == 7u) {
      let k = uv * 4.0;
      let knurl = smoothstep(0.15, 0.42, min(abs(fract(k.x + k.y) - 0.5), abs(fract(k.x - k.y) - 0.5)));
      alb *= (0.55 + 0.65 * knurl); rough = clamp(mix(0.85, 0.38, knurl), 0.1, 0.95);
    } else if (pat == 8u) {
      let c1 = hash21(floor(uv * 1.3)); let c2 = hash21(floor(uv * 2.6 + vec2f(7.1, 3.3)));
      alb *= select(select(0.52, 1.0, c1 > 0.35), 1.48, c1 > 0.72 && c2 > 0.45);
    } else if (pat == 9u) {
      let p3 = lp * sc * 1.8;
      let band = 0.5 + 0.5 * sin(sin(p3.x * 2.1 + sin(p3.y * 3.3 + cos(p3.z * 2.7)) * 2.2) * 5.0);
      alb *= (0.62 + 0.68 * band); metal = clamp(metal + 0.25, 0.0, 1.0); rough = clamp(mix(0.36, 0.12, band), 0.08, 0.9);
    } else {
      let n1 = hash21(floor(uv * 5.0)); let n2 = hash21(floor(uv * 14.0));
      let scratch = smoothstep(0.86, 0.96, sin(uv.x * 11.0 + uv.y * 4.0 + n1 * 6.0) * 0.5 + 0.5) * step(0.55, n2);
      alb = mix(alb * (0.76 + 0.32 * n1), vec3f(0.68, 0.72, 0.78), scratch * 0.85);
      metal = clamp(mix(metal, 0.95, scratch), 0.0, 1.0);
    }
  }
  return Surf(alb, emit, 0.0, 0.72, rough, metal);
}

fn actorSurf(p: vec3f, n: vec3f, i: u32) -> Surf {
  let A = loadActor(i);
  let q = actorLocal(p, A);
  let ty = i32(A.a.w + 0.5);
  let col = A.c.rgb; let em = A.c.w;
  if (ty >= 0 && ty <= 3) {
    let eslot = 14u + u32(ty);
    if (dynBuf[RIG_HDR_V4 + eslot * 2u].y > 0.5) {
      let er = evalRigDist(q, eslot);
      if (er.y >= 0.0) {
        var cs = rigSurfFromPrim(u32(er.y + 0.5), q, normalize(q - vec3f(0.0, 1.0, 0.0)), col, max(0.6, em * 0.5));
        cs.emit += vec3f(1.0, 0.95, 0.9) * A.b.w * 3.0;
        return cs;
      }
    }
  }
  if (ty >= 15 && ty <= 17) {
    let eslot = 65u + u32(ty - 15);
    if (dynBuf[RIG_HDR_V4 + eslot * 2u].y > 0.5) {
      let er = evalRigDist(q, eslot);
      if (er.y >= 0.0) {
        var cs = rigSurfFromPrim(u32(er.y + 0.5), q, normalize(q - vec3f(0.0, 1.0, 0.0)), col, max(0.6, em * 0.5));
        cs.emit += vec3f(1.0, 0.95, 0.9) * A.b.w * 3.0;
        return cs;
      }
    }
  }
  var s = Surf(mix(vec3f(0.05, 0.05, 0.06), col * 0.25, 0.35), vec3f(0.0), 0.0, 0.5, 0.4, 0.55);
  if (ty == 8) { return propSurf(q, n, A); }
  if (ty == 9) {
    let k = clamp(q.y / 1.05, 0.0, 1.0);
    return Surf(vec3f(0.0), mix(vec3f(1.0, 0.7, 0.3) * 1.3, col, smoothstep(0.0, 0.55, k)) * em * (1.0 - k * 0.7), 0.0, 0.0, 1.0, 0.0);
  }
  if (ty == 11) {
    let k = clamp(length(q) / max(A.d.x, 0.01), 0.0, 1.0);
    return Surf(vec3f(0.02), mix(vec3f(1.0, 0.72, 0.35) * 1.2, col, smoothstep(0.2, 0.9, k)) * em, 0.0, 0.0, 1.0, 0.0);
  }
  if (ty == 14) {
    let pa = p - A.a.xyz; let ba = A.e.xyz - A.a.xyz;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    let radial = length(pa - ba * h) / max(A.d.x, 0.01);
    let core = mix(col, vec3f(1.0), smoothstep(0.95, 0.2, radial) * 0.85);
    return Surf(vec3f(0.0), core * em, 0.0, 0.0, 1.0, 0.0);
  }
  if (ty == 12) { return Surf(vec3f(0.0), col * em, 0.0, 0.0, 1.0, 0.0); }
  if (ty == 13) {
    let m = i32(A.e.z + 0.5);
    s = Surf(col, col * em, 0.0, 0.4, 0.7, 0.0);
    if (m == 1) { s.metal = 0.7; s.rough = 0.4; }
    if (m == 2) { s.alb = col * 0.3; s.refl = 0.9; s.rough = 0.05; s.spec = 1.0; }
    if (m == 5) { s.rough = 0.35; s.spec = 0.6; }
    return s;
  }
  if (ty == 0 || ty == 3) {
    // Humanized Street Enforcer / Gang Cyber-Merc: warm skin on exposed jaw & neck, matte tactical street-jacket & pants, glowing visor strip!
    s = Surf(mix(vec3f(0.08, 0.085, 0.105), col * 0.28, 0.34), vec3f(0.0), 0.0, 0.48, 0.56, 0.18);
    if (q.y < 0.92) { s.alb = vec3f(0.06, 0.065, 0.08); s.rough = 0.68; s.metal = 0.05; }
    if (q.y < 0.16) { s.alb = vec3f(0.045, 0.04, 0.04); s.rough = 0.42; }
    if (q.y > 1.44 && q.y < 1.63 && q.z > -0.02 && ty == 0) {
      // Exposed human jaw & neck skin under tactical visor!
      s = Surf(vec3f(0.54, 0.38, 0.29), vec3f(0.0), 0.0, 0.32, 0.60, 0.0);
    }
    if (q.y > 1.67 && q.y < 1.80 && ty == 0) {
      // Dark hair / tactical cap crown
      s = Surf(vec3f(0.06, 0.055, 0.06), vec3f(0.0), 0.0, 0.62, 0.38, 0.08);
    }
    if (q.y > 1.60 && q.y < 1.68 && q.z > 0.04) { s.emit = col * em * 1.1; s.alb = vec3f(0.02); s.rough = 0.12; }
    if (abs(q.x) < 0.035 && q.z > 0.10 && q.y > 1.0 && q.y < 1.40) { s.emit = col * em * 0.65; }
    if (ty == 3 && q.y > 1.44 && abs(q.x) > 0.28) { s.emit = col * em * 0.65; s.metal = 0.72; s.rough = 0.28; }
    // Glowing Riot Shield face & Leader Halo Crown!
    if (q.z > 0.30 && q.y > 0.5 && q.y < 1.55) { s.emit = col * em * 0.85; s.alb = vec3f(0.06, 0.09, 0.14); s.metal = 0.7; }
    if (q.y > 1.92) { s.emit = vec3f(1.0, 0.8, 0.18) * em * 1.4; s.alb = vec3f(0.0); }
  } else if (ty == 1) {
    let h = 1.5 + 0.12 * sin(A.b.y * 2.0);
    let c = q - vec3f(0.0, h, 0.0);
    if (length(c.xz) > 0.45 || (c.z > 0.2 && abs(c.y) < 0.12)) { s.emit = col * em; }
  } else if (ty == 2) {
    if (q.z > 0.6 || (abs(q.x) < 0.05 && q.y > 0.6)) { s.emit = col * em; }
  } else if (ty == 15) {
    // SERVER ADMIN surface: obsidian server armor, blinking rack LED matrix on back, glowing halo & staff beacon
    s = Surf(vec3f(0.04, 0.05, 0.075), vec3f(0.0), 0.15, 0.72, 0.32, 0.78);
    if (q.y > 1.92) {
      // Holographic router halo & staff beacon tip
      s.emit = col * em * 1.45; s.alb = vec3f(0.02);
    } else if (q.z < -0.14 && q.y > 0.86 && q.y < 1.70) {
      // Blade-server backpack with blinking green/cyan/amber rack-status LED rows
      let row = floor(q.y * 14.0);
      let ledX = fract(q.x * 16.0);
      let blink = step(0.42, hash21(vec2f(floor(q.x * 16.0), row + floor(time() * 4.5))));
      let led = step(0.35, ledX) * step(ledX, 0.72) * step(0.32, fract(q.y * 14.0)) * blink;
      let ledCol = mix(col, vec3f(0.22, 1.0, 0.45), step(0.5, fract(row * 0.37)));
      s.alb = vec3f(0.03, 0.035, 0.045); s.metal = 0.82;
      s.emit = ledCol * em * 1.15 * led;
    } else if (q.y > 1.56 && q.y < 1.72 && q.z > 0.04) {
      // Wide glowing sysadmin visor
      s.emit = col * em * 1.3;
    } else if (q.x > 0.30 && q.z > 0.12) {
      // Uplink staff shaft trim
      s.alb = vec3f(0.12, 0.14, 0.18); s.metal = 0.9;
      if (fract(q.y * 4.0) > 0.78) { s.emit = col * em * 0.9; }
    }
  } else if (ty == 16) {
    // THIN CLIENT surface: weathered putty/slate CRT terminal head with live glowing scanline screen & chest dongle
    s = Surf(vec3f(0.14, 0.145, 0.15), vec3f(0.0), 0.08, 0.5, 0.48, 0.45);
    if (q.y > 1.08 && q.y < 1.52) {
      // Monitor casing
      s.alb = vec3f(0.22, 0.23, 0.21); s.rough = 0.55; s.metal = 0.18;
      if (q.z > 0.18 && abs(q.x) < 0.18 && q.y > 1.16 && q.y < 1.42) {
        // Glowing CRT display face with horizontal scanlines & blinking cursor/status bars
        let scan = 0.65 + 0.35 * sin(q.y * 110.0 - time() * 14.0);
        let txt = step(0.38, hash21(vec2f(floor(q.x * 26.0), floor(q.y * 28.0) - floor(time() * 3.0))));
        s.alb = vec3f(0.01); s.refl = 0.5; s.rough = 0.08;
        s.emit = col * em * (0.55 + 0.85 * txt) * scan;
      }
    } else if (q.y > 1.52) {
      // Antenna tip ping
      s.alb = vec3f(0.18); s.metal = 0.8;
      if (q.y > 1.78) { s.emit = col * em * 1.3; }
    } else if (abs(q.x) < 0.12 && q.z > 0.07 && q.y > 0.72 && q.y < 0.98) {
      // Chest network link LED
      s.emit = col * em * (0.7 + 0.3 * sin(time() * 10.0));
    }
  } else if (ty == 17) {
    // STIM JUNKIE surface: grimy oil-stained rags, rusted jagged scrap-blade & pulsing neon stim vials on spine
    s = Surf(vec3f(0.085, 0.075, 0.07), vec3f(0.0), 0.04, 0.35, 0.78, 0.18);
    if (q.z < -0.11 && q.y > 1.12 && q.y < 1.52) {
      // Pulsing toxic neon stim-injector vials on spine
      let pulse = 0.75 + 0.25 * sin(time() * 16.0 + q.y * 12.0);
      s.alb = vec3f(0.04); s.rough = 0.15;
      s.emit = col * em * 1.45 * pulse;
    } else if (q.x > 0.20 && q.z > 0.14 && q.y > 0.84 && q.y < 1.10) {
      // Jagged rusted scrap-blade with heated edge
      s = Surf(vec3f(0.24, 0.14, 0.09), vec3f(0.0), 0.1, 0.65, 0.45, 0.82);
      if (q.z > 0.46) { s.emit = vec3f(1.0, 0.38, 0.12) * em * 0.9; }
    } else if (q.y > 1.56 && q.y < 1.68 && q.z > 0.08) {
      // Wired manic glowing eyes
      s.emit = col * em * 1.5;
    }
  } else {
    s.emit = col * em; s.alb = col * 0.2;
  }
  s.emit += vec3f(1.0, 0.95, 0.9) * A.b.w * 3.0;
  return s;
}

fn playerSurf(p: vec3f, n: vec3f, pi: i32) -> Surf {
  let D = loadPlayer(pi);
  let q = playerLocal(p, D);
  let R = buildPlayerRig(D);
  let part = i32(playerParts(q, D, pi, R).y + 0.5);
  let cc = classColFor(D.g2.w);
  if (part >= 100) {
    let pidx = u32(part - 100);
    let fl = bitcast<u32>(dynBuf[RIG_PRIM_V4 + pidx * 4u].w);
    let slot = (fl >> 8u) & 7u;
    var tint = select(playerAccentCol(pi), cc, pi == 0);
    var gScale = 1.0;
    if (slot == 5u) { tint = rarCol(D.r2.x); gScale = 0.75 + max(0.0, D.r2.x) * 0.45; }
    else if (slot == 6u) { tint = rarCol(D.r2.y); gScale = 0.75 + max(0.0, D.r2.y) * 0.45; }
    else if (slot >= 1u && slot <= 4u) {
      let rr = select(select(select(D.r.x, D.r.y, slot == 2u), D.r.z, slot == 3u), D.r.w, slot == 4u);
      if (rr >= 0.0) { tint = rarCol(rr); gScale = 0.75 + rr * 0.4; }
    }
    let cp = cos(D.p2.x); let sp = sin(D.p2.x);
    var nLoc = vec3f(n.x * cp - n.z * sp, n.y, n.x * sp + n.z * cp);
    var sq = q;
    if (slot == 5u) {
      let upW = normalize(cross(R.side, R.w));
      let dq = q - R.hR;
      sq = vec3f(dot(dq, R.side), dot(dq, upW), dot(dq, R.w));
      nLoc = vec3f(dot(nLoc, R.side), dot(nLoc, upW), dot(nLoc, R.w));
    }
    return rigSurfFromPrim(pidx, sq, nLoc, tint, gScale);
  }
  var s = Surf(vec3f(0.08, 0.085, 0.105), vec3f(0.0), 0.0, 0.45, 0.56, 0.12);
  let sT = -R.torsoYaw; let cT = 1.0 - 0.48 * sT * sT;
  let dt = q - R.chest;
  let tq = vec3f(dt.x * cT + dt.z * sT, dt.y, -dt.x * sT + dt.z * cT);
  let hq = q - R.head;
  let pelvPos = (R.hipL + R.hipR) * 0.5;
  let cls = R.cls;
  if (part == 8) {
    // Natural warm human skin tone (4 distinct humans across the 4 classes!)
    let skinCol = select(select(select(
      vec3f(0.68, 0.48, 0.37), // Ronin: warm ivory-olive
      vec3f(0.75, 0.56, 0.47), cls == 1), // Netrunner: soft peach-ivory
      vec3f(0.58, 0.38, 0.26), cls == 2), // Gunslinger: sun-weathered bronze
      vec3f(0.38, 0.24, 0.16), cls == 3); // NetSec: rich warm deep brown
    s = Surf(skinCol, vec3f(0.0), 0.0, 0.28, 0.56, 0.0);
    // Sleek reflective dark cyberpunk shades across eye-line (stylish, unmistakably human — zero uncanny dot eyes!)
    if (q.y > 1.45 && hq.z > 0.062 && hq.y > 0.008 && hq.y < 0.042 && abs(hq.x) < 0.088) {
      let rim = select(0.28, 1.35, abs(hq.y - 0.025) < 0.005);
      s = Surf(vec3f(0.02, 0.025, 0.035), cc * rim, 0.35, 0.95, 0.08, 0.45);
    }
    return s;
  }
  if (part == 9) {
    // Sculpted cyberpunk human hair with natural silky specular sheen
    let hairCol = select(select(select(
      vec3f(0.045, 0.05, 0.072), // Ronin: ink-black
      vec3f(0.20, 0.075, 0.32), cls == 1), // Netrunner: electric plum-violet
      vec3f(0.22, 0.12, 0.062), cls == 2), // Gunslinger: chestnut brown
      vec3f(0.07, 0.06, 0.058), cls == 3); // NetSec: dark espresso
    return Surf(hairCol, vec3f(0.0), 0.0, 0.72, 0.30, 0.06);
  }
  if (part == 10) {
    // Tactical leather boots, belt & holsters
    s = Surf(vec3f(0.085, 0.068, 0.062), vec3f(0.0), 0.0, 0.56, 0.40, 0.10);
    if (abs(q.y - (pelvPos.y + 0.05)) < 0.026 && q.z > 0.09 && abs(q.x - pelvPos.x) < 0.036) {
      s = Surf(vec3f(0.48, 0.50, 0.56), cc * 0.4, 0.1, 0.85, 0.22, 0.85);
    }
    return s;
  }
  if (part == 0) {
    // Per-class fitted cyberpunk streetwear (distinct rich jacket vs dark trousers fabric!)
    let jacketCol = select(select(select(
      vec3f(0.14, 0.065, 0.095), // Ronin: deep crimson-charcoal haori jacket
      vec3f(0.075, 0.10, 0.16), cls == 1), // Netrunner: midnight cyber-indigo tech-coat
      vec3f(0.19, 0.12, 0.08), cls == 2), // Gunslinger: weathered saddle-leather duster
      vec3f(0.085, 0.135, 0.125), cls == 3); // NetSec: tactical slate-teal field jacket
    let pantCol = vec3f(0.058, 0.062, 0.080);
    let isUpper = q.y > pelvPos.y + 0.04;
    s = Surf(select(pantCol, jacketCol, isUpper), vec3f(0.0), 0.0, 0.42, select(0.68, 0.50, isUpper), 0.06);
    // Crisp thin cyber-piping along jacket lapels & collar rim
    if (isUpper && abs(abs(tq.x) - 0.068) < 0.012 && tq.z > 0.072 && tq.y > -0.14 && tq.y < 0.16) {
      s.emit = cc * 1.15;
    }
    if (tq.y > 0.205 && tq.y < 0.225) { s.emit = cc * 0.75; }
    return s;
  }
  if (part == 7) {
    let accent = select(playerAccentCol(pi), cc, pi == 0);
    let kitCol = select(select(select(
      vec3f(0.10, 0.07, 0.09), // Ronin: dark crimson-carbon
      vec3f(0.07, 0.085, 0.14), cls == 1), // Netrunner: dark indigo tech-cloth
      vec3f(0.15, 0.092, 0.058), cls == 2), // Gunslinger: rich dark leather fedora & duster
      vec3f(0.085, 0.105, 0.115), cls == 3); // NetSec: matte tactical carbon
    s.alb = kitCol;
    s.metal = select(0.32, 0.10, cls == 2);
    s.rough = select(0.42, 0.56, cls == 2);
    // Tasteful thin neon accents per class (NEVER blow out whole hats, backpacks, or shoulder pads!)
    if (cls == 0) {
      if (abs(tq.x) > 0.285 * R.bulk && tq.y > 0.10) { s.emit = accent * 1.15; }
      else if (tq.z < -0.14 && tq.y > 0.21) { s.emit = accent * 1.1; }
    } else if (cls == 1) {
      if (hq.z < -0.11 && hq.y > -0.02) { s.emit = accent * 1.05; s.alb = vec3f(0.04); }
      else if (tq.y > 0.275 && tq.z > -0.08) { s.emit = accent * 0.95; }
    } else if (cls == 2) {
      // ONLY a razor-thin glowing hatband around the base of the crown — brim & crown stay rich dark leather!
      if (abs(hq.y - 0.148) < 0.011 && length(hq.xz) < 0.132) { s.emit = accent * 1.25; }
    } else {
      // NetSec: tiny antenna tip LEDs + subtle backpack status strip + shoulder lens
      if (tq.y > 0.50) { s.emit = accent * 1.2; }
      else if (tq.z < -0.235 && abs(tq.x) < 0.065 && abs(tq.y - 0.04) < 0.016) { s.emit = accent * 1.1; }
      else if (tq.x < -0.20 && tq.z > 0.045 && tq.y > 0.15) { s.emit = accent * 1.2; }
    }
    return s;
  }
  var rr = -1.0; var look = 0;
  if (part == 1) { rr = D.r.x; look = i32(D.g.x + 0.5); }
  else if (part == 2) { rr = D.r.y; look = i32(D.g.y + 0.5); }
  else if (part == 3) { rr = D.r.z; look = i32(D.g.z + 0.5); }
  else if (part == 4) { rr = D.r.w; look = i32(D.g.w + 0.5); }
  else if (part == 5) { rr = D.r2.x; look = i32(D.g2.x + 0.5); }
  else { rr = D.r2.y; look = i32(D.g2.y + 0.5); }
  let rc = rarCol(rr);
  let glow = 0.55 + max(0.0, rr) * 0.40;
  s = Surf(mix(vec3f(0.075, 0.08, 0.095), rc * 0.22, 0.30), vec3f(0.0), 0.0, 0.60, 0.42, 0.22);
  if (part == 1) {
    // Head accessories shaded in head-local space (hq) so accents track head motion!
    if (look == 1) { s.alb = vec3f(0.02, 0.025, 0.035); s.rough = 0.10; s.refl = 0.25; if (hq.z > 0.095 && abs(hq.y - 0.024) < 0.012) { s.emit = rc * 1.35 * glow; } }
    if (look == 2) { s.metal = 0.55; s.rough = 0.32; if (abs(hq.x) > 0.10 && abs(hq.y - 0.012) < 0.014) { s.emit = rc * 1.15 * glow; } }
    if (look == 3) { s.alb = vec3f(0.06, 0.065, 0.075); if (length(vec3f(abs(hq.x), hq.y, hq.z) - vec3f(0.056, -0.048, 0.074)) < 0.022) { s.emit = rc * 1.1 * glow; } }
    if (look == 4) { s.emit = rc * 1.15 * glow; s.alb = rc * 0.2; }
    if (look == 5) { s.alb = mix(vec3f(0.06, 0.065, 0.08), rc * 0.16, 0.25); s.rough = 0.62; s.metal = 0.05; if (hq.z > 0.028) { s.emit = rc * 0.85 * glow; } }
  } else if (part == 2) {
    // Body outerwear shaded in torso-local space (tq) so lapels & seams track torso twist!
    if (look == 1 || look == 2) { s.alb = mix(vec3f(0.08, 0.065, 0.075), rc * 0.16, 0.24); s.rough = 0.46; s.spec = 0.6; }
    if (look == 3) { s.alb = vec3f(0.14, 0.15, 0.17); s.rough = 0.48; }
    if (look == 4) { s.alb = vec3f(0.18, 0.19, 0.22); s.metal = 0.68; s.rough = 0.30; }
    if (look == 5) { s.alb = vec3f(0.035, 0.04, 0.05); s.rough = 0.28; }
    let lapel = abs(abs(tq.x) - 0.072) < 0.012 && tq.z > 0.075 && look <= 2;
    let seam = abs(fract(tq.y * 7.0) - 0.5) < 0.035 && (look == 3 || look == 4);
    if (lapel || seam) { s.emit = rc * 1.1 * glow; }
    if (look == 5 && abs(fract(tq.y * 2.5 + abs(tq.x) * 3.0) - 0.5) < 0.016 && tq.z > 0.02) { s.emit = rc * 0.8 * glow; }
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
      s = Surf(vec3f(0.62, 0.64, 0.68), vec3f(0.0), 0.15, 1.0, 0.16, 0.9);
      if (along < 0.08) { s = Surf(vec3f(0.05, 0.04, 0.04), vec3f(0.0), 0.0, 0.5, 0.6, 0.0); }
      else if (look == 1 || look == 5) { s.emit = rc * (0.35 + 0.5 * glow) * smoothstep(0.1, 1.0, along); }
      if (look == 3 && along > 0.45) { s.emit = vec3f(0.4, 0.8, 1.6) * (1.0 + 2.0 * R.swingWgt); }
      if (look == 4 && along > 0.5) { s.emit = vec3f(1.6, 0.45, 0.1) * glow; s.alb = vec3f(0.3, 0.1, 0.05); }
    } else if (look <= 8) {
      s = Surf(vec3f(0.07, 0.07, 0.08), vec3f(0.0), 0.0, 0.8, 0.3, 0.8);
      if (along > 0.05 && along < 0.6 && q.y > R.hR.y + 0.025 + along * R.w.y) { s.emit = rc * 1.2 * glow; }
      if ((along > 0.25 && look == 6) || (along > 0.37 && look == 7) || (along > 0.74 && look == 8)) { s.emit = vec3f(1.6, 1.1, 0.5) * clamp(R.swingWgt * 1.8, 0.0, 2.0); }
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

fn segDist(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a; let ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
fn glyphDist(g: vec2f, seed: f32) -> f32 {
  if (g.x < -0.6 || g.x > 2.6 || g.y < -0.6 || g.y > 2.9) { return 1e3; }
  var d2 = 1e6;
  for (var j = 0; j < 3; j++) {
    let fj = f32(j);
    let dyh = g.y - fj;
    let dyh2 = dyh * dyh;
    let dxv = g.x - fj;
    let dxv2 = dxv * dxv;
    for (var i = 0; i < 2; i++) {
      let fi = f32(i);
      if (hash21(vec2f(fi + fj * 3.0, seed)) > 0.5) {
        let dx = g.x - clamp(g.x, fi, fi + 1.0);
        d2 = min(d2, dx * dx + dyh2);
      }
      if (hash21(vec2f(fj * 5.0 + fi + 17.0, seed)) > 0.52) {
        let dy = g.y - clamp(g.y, fi, fi + 1.0);
        d2 = min(d2, dxv2 + dy * dy);
      }
    }
  }
  for (var k = 0; k < 4; k++) {
    let o = vec2f(f32(k & 1), f32(k >> 1u));
    let r = hash21(vec2f(f32(k) + 41.0, seed));
    if (r > 0.8) {
      let pa = g - o;
      let h = clamp((pa.x + pa.y) * 0.5, 0.0, 1.0);
      let v = pa - vec2f(h);
      d2 = min(d2, dot(v, v));
    } else if (r < 0.12) {
      let pa = g - (o + vec2f(1.0, 0.0));
      let h = clamp((pa.y - pa.x) * 0.5, 0.0, 1.0);
      let v = pa - vec2f(-h, h);
      d2 = min(d2, dot(v, v));
    }
  }
  if (hash21(vec2f(seed, 77.0)) > 0.7) {
    let vd = g - vec2f(1.0, 2.45);
    d2 = min(d2, dot(vd, vd));
  }
  return sqrt(d2);
}
fn tube(d: f32, r: f32, aa: f32, col: vec3f, on: f32) -> vec3f {
  let body = smoothstep(r + aa, r - aa, d);
  let core = smoothstep(r * 0.55 + aa, 0.0, d);
  let halo = exp(-max(d - r, 0.0) / (r * 2.2));
  let lit = col * (body * 1.15 + halo * 0.35) + mix(col, vec3f(1.0), 0.75) * core * 0.9;
  return mix(col * body * 0.035, lit, on);
}
fn signPattern(q: vec3f, nl: vec3f, h: vec3f, p: vec3f, col: vec3f, em: f32, seed: f32) -> Surf {
  var s = Surf(vec3f(0.012, 0.012, 0.016), vec3f(0.0), 0.0, 0.5, 0.35, 0.0);
  var thin = 0; var ta = h.x;
  if (h.y < ta) { thin = 1; ta = h.y; }
  if (h.z < ta) { thin = 2; ta = h.z; }
  let an = abs(nl);
  var face = 0;
  if (an.y > an.x && an.y > an.z) { face = 1; } else if (an.z > an.x) { face = 2; }
  if (face != thin) { s.alb = vec3f(0.04); s.spec = 0.6; return s; }
  var uvv: vec2f; var ext: vec2f;
  if (thin == 0) { uvv = q.zy; ext = h.zy; } else if (thin == 1) { uvv = q.xz; ext = h.xz; } else { uvv = q.xy; ext = h.xy; }
  let px = max(length(p - curCamPos) * u.camFwd.w * 2.0 / u.res.y, 0.004);
  let tm = time();
  let h1 = hash11(seed + 3.1); let h2 = hash11(seed * 1.7 + 9.2);
  let col2 = select(normalize(col.zxy + vec3f(0.05)) * length(col), vec3f(1.0, 0.86, 0.7) * length(col) * 0.75, h2 > 0.55);
  let mode = i32(floor(h1 * 5.0));
  var master = 0.97 + 0.03 * sin(tm * 377.0 + seed);
  if (mode == 4 && hash11(floor(tm * 9.0) + seed) > 0.8) { master *= 0.15; }
  let edge = min(min(uvv.x + ext.x, ext.x - uvv.x), min(uvv.y + ext.y, ext.y - uvv.y));
  let br = clamp(min(ext.x, ext.y) * 0.035, 0.025, 0.06);
  var e = tube(abs(edge - br * 2.6), br, px, col2, master);
  if (h2 > 0.7) { e += tube(abs(edge - br * 5.6), br * 0.7, px, col, master); }
  let vertical = ext.y > ext.x;
  let along = select(uvv.x, uvv.y, vertical);
  let across = select(uvv.y, -uvv.x, vertical);
  let len = select(ext.x, ext.y, vertical);
  let wid = select(ext.y, ext.x, vertical);
  let cw = wid * 2.0 * 0.8;
  let n = max(floor(len * 2.0 / cw), 1.0);
  let pad = (len * 2.0 - n * cw) * 0.5;
  let v = (along + len - pad) / cw;
  let ci = clamp(floor(v), 0.0, n - 1.0);
  let idx = select(ci, n - 1.0 - ci, vertical);
  let lc = vec2f(v - ci, across / cw + 0.5);
  let g = (lc - vec2f(0.5)) * vec2f(2.0 / 0.62) + vec2f(1.0);
  let dl = glyphDist(g, idx * 7.13 + seed) * cw * 0.62 * 0.5;
  let tr = clamp(cw * 0.06, 0.02, 0.1);
  var on = master * (0.85 + 0.25 * hash11(idx + seed * 3.0));
  var lcol = col;
  if (mode == 1) {
    let per = n * 0.18 + 3.2;
    let ph = fract(tm / per + h2) * per;
    on *= step(idx, ph / 0.18);
    let tail = ph - n * 0.18;
    if (tail > 1.6 && tail < 2.4) { on *= step(0.5, fract(tail * 2.5)); }
    if (tail > 2.9) { on = 0.0; }
  } else if (mode == 2) {
    let bad = floor(hash11(seed + 5.5) * n);
    if (idx == bad) { on *= select(0.0, 0.9, hash11(floor(tm * 18.0) + seed) > 0.55) * step(0.25, fract(tm * 0.13 + h2)); }
  } else if (mode == 3) {
    let sw = step(0.5, fract(tm * 0.5 + h2));
    lcol = select(col, col2, abs(fract(idx * 0.5) - sw * 0.5) < 0.25);
  }
  e += tube(dl, tr, px, lcol, on);
  s.emit = e * em;
  return s;
}

// ---- Real translucent animated 3D holograms (8 distinct variants!)
// Variants (encoded in floor(seed / 1000.0) mod 8, or auto-hashed from world pos if seed == 0):
//   0 = 3D Rotating Cyber-Globe & Orbiting Satellites
//   1 = Swimming Neon Cyber-Koi / Dragon Ribbon
//   2 = Spinning 3D DNA Double Helix & Bio-Scanner
//   3 = Cyber-Oni / Sentinel Hologram Mask
//   4 = Rotating 3D Tesseract / Gyroscope Core
//   5 = Matrix Cyber-Ad & Scrolling Glyph Rain
//   6 = Synthwave Horizon Sun & Live Audio Spectrum
//   7 = Blade Runner Rotating Cyber-Figure & Rising Rings
fn rot2(p: vec2f, a: f32) -> vec2f {
  let c = cos(a); let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

fn holoCore2D(uv: vec2f, tm: f32, vtype: i32, sub: f32, vd: vec3f) -> vec2f {
  // Returns vec2f(primaryIntensity, secondaryAccentIntensity)
  var p1 = 0.0;
  var p2 = 0.0;
  // Subtle view-angle parallax shift for real 3D floating depth
  let par = vd.xy * 0.08;
  let u0 = uv + par;

  if (vtype == 0) {
    // 0: ROTATING 3D WIREFRAME CYBER-GLOBE + ORBITAL RING + SATELLITES
    let r = 0.56;
    let d2 = dot(u0, u0);
    if (d2 < r * r) {
      let z = sqrt(max(r * r - d2, 0.0));
      var sp = vec3f(u0.x, u0.y, z) / r;
      let tilt = rot2(sp.yz, 0.32); sp.y = tilt.x; sp.z = tilt.y;
      let lon = atan2(sp.x, sp.z) + tm * 0.9 + sub;
      let lat = asin(clamp(sp.y, -1.0, 1.0));
      let glon = smoothstep(0.08, 0.0, abs(fract(lon / 0.5236) - 0.5));
      let glat = smoothstep(0.08, 0.0, abs(fract(lat / 0.3927) - 0.5));
      let rim = pow(1.0 - clamp(z / r, 0.0, 1.0), 2.2);
      let cont = smoothstep(0.54, 0.62, noise2(vec2f(lon * 1.4, lat * 2.2) + sub));
      p1 = max(max(glon, glat) * 0.9, rim * 1.15) + cont * 0.28;
      // Pulsing city node dots on globe
      let b1 = smoothstep(0.09, 0.0, length(vec2f(fract(lon * 0.95) - 0.5, fract(lat * 1.6) - 0.5)));
      p2 += b1 * 1.1;
    }
    // Tilted 3D orbital ring + racing satellite node
    let ru = rot2(u0, -0.35);
    let ringD = abs(length(vec2f(ru.x, ru.y * 3.1)) - 0.80);
    let ring = smoothstep(0.032, 0.0, ringD);
    let satAng = tm * 1.9 + sub;
    let satP = vec2f(cos(satAng) * 0.80, sin(satAng) * 0.80 / 3.1);
    let sat = smoothstep(0.06, 0.0, length(ru - satP));
    p2 = max(p2, ring * 0.85 + sat * 1.5);
  } else if (vtype == 1) {
    // 1: SWIMMING NEON CYBER-KOI / DRAGON SERPENT
    let t = tm * 1.7 + sub;
    var bestB = 1e3;
    var bestF = 1e3;
    for (var i = 0; i < 11; i++) {
      let fi = f32(i) / 10.0;
      let ph = t - fi * 1.35;
      let pos = vec2f(sin(ph) * 0.58, sin(ph * 2.0) * 0.30 + cos(ph * 0.7) * 0.14);
      let rad = (0.115 * sin(fi * 3.14159) + 0.025) * (1.15 - fi * 0.55);
      let d = length(u0 - pos) - rad;
      bestB = min(bestB, d);
      if (i == 2 || i == 6 || i == 9) {
        let flap = sin(t * 6.0 - fi * 5.0) * 0.08;
        let fpos = pos + vec2f(0.0, (select(-1.0, 1.0, i == 2)) * (0.11 + flap));
        bestF = min(bestF, length((u0 - fpos) * vec2f(1.0, 2.2)) - 0.075);
      }
    }
    let scaleGrid = 0.65 + 0.35 * sin((u0.x + u0.y) * 38.0 - t * 6.0);
    p1 = smoothstep(0.028, 0.0, abs(bestB)) * 1.25 + smoothstep(0.01, -0.05, bestB) * 0.55 * scaleGrid;
    p2 = smoothstep(0.025, 0.0, bestF) * 1.15;
    // Water ripple rings behind koi
    let rip = abs(fract(length(u0) * 2.4 - tm * 0.45) - 0.5);
    p1 += smoothstep(0.04, 0.0, rip) * 0.25 * smoothstep(0.95, 0.2, length(u0));
  } else if (vtype == 2) {
    // 2: SPINNING 3D DNA DOUBLE HELIX + BIO-SCANNER
    let y = u0.y;
    let ph = y * 5.2 + tm * 2.4 + sub;
    let x1 = sin(ph) * 0.34;
    let x2 = -x1;
    let z1 = cos(ph);
    let d1 = abs(u0.x - x1);
    let d2 = abs(u0.x - x2);
    let s1 = smoothstep(0.042, 0.0, d1) * (0.65 + 0.45 * z1);
    let s2 = smoothstep(0.042, 0.0, d2) * (0.65 - 0.45 * z1);
    p1 = max(s1, s2) * 1.25;
    // Horizontal base-pair rungs
    let ry = abs(fract(y * 3.8 + tm * 0.55) - 0.5);
    let inSpan = step(min(x1, x2), u0.x) * step(u0.x, max(x1, x2));
    p2 = smoothstep(0.09, 0.0, ry) * inSpan * 0.95;
    // Side diagnostic telemetry ruler ticks
    let side = smoothstep(0.02, 0.0, abs(abs(u0.x) - 0.66)) * step(0.5, fract(u0.y * 9.0 - tm * 1.2));
    p2 += side * 0.55;
  } else if (vtype == 3) {
    // 3: CYBER-ONI / SENTINEL HOLOGRAM MASK
    let ax = vec2f(abs(u0.x), u0.y);
    let bob = sin(tm * 2.1 + sub) * 0.04;
    let m = vec2f(ax.x, ax.y - bob);
    // Angular mask outline + jawline
    let face = max(abs(m.x) - 0.44 + max(0.0, -m.y) * 0.42, abs(m.y - 0.02) - 0.48);
    let outline = smoothstep(0.032, 0.0, abs(face));
    // Swept Oni horns
    let horn = segDist(m, vec2f(0.24, 0.42), vec2f(0.56, 0.80));
    // Glowing slanted cyber visor eyes + scanning pupil
    let eye = segDist(m, vec2f(0.11, 0.14), vec2f(0.32, 0.21));
    let scanX = 0.21 + sin(tm * 3.5 + sub) * 0.08;
    let pupil = smoothstep(0.055, 0.0, length(m - vec2f(scanX, 0.175)));
    // Cyber-fang grill
    let mouth = smoothstep(0.024, 0.0, abs(m.y + 0.21)) * step(m.x, 0.25) * step(0.35, fract(m.x * 16.0));
    p1 = outline * 1.15 + smoothstep(0.035, 0.0, horn) * 1.2 + mouth * 0.9;
    p2 = smoothstep(0.04, 0.0, eye) * 1.45 + pupil * 1.6;
    // Rotating outer halo behind mask
    let haloD = abs(length(u0 - vec2f(0.0, bob)) - 0.72);
    p1 += smoothstep(0.022, 0.0, haloD) * step(0.3, fract(atan2(u0.y, u0.x) * 2.5 + tm * 0.8)) * 0.65;
  } else if (vtype == 4) {
    // 4: ROTATING 3D TESSERACT / GYROSCOPE CORE
    let a1 = tm * 1.15 + sub;
    let a2 = tm * 0.78 - sub * 0.5;
    // 3 counter-rotating gimbal ellipses
    let g1 = rot2(u0, a1);
    let g2 = rot2(u0, -a2 * 1.3);
    let g3 = rot2(u0, a1 * 0.6 + 1.1);
    let r1 = smoothstep(0.026, 0.0, abs(length(vec2f(g1.x, g1.y * 2.2)) - 0.68));
    let r2 = smoothstep(0.026, 0.0, abs(length(vec2f(g2.x * 2.1, g2.y)) - 0.56));
    let r3 = smoothstep(0.026, 0.0, abs(length(g3) - 0.44));
    // Spinning diamond octahedron core
    let dc = rot2(u0, -a1 * 1.7);
    let oct = abs(abs(dc.x) + abs(dc.y) - 0.28);
    let core = smoothstep(0.025, 0.0, oct) * 1.35 + smoothstep(0.14, 0.0, length(u0)) * (0.7 + 0.3 * sin(tm * 6.0));
    p1 = max(r1, r3) * 1.1 + core * 0.6;
    p2 = max(r2 * 1.15, core * 1.25);
  } else if (vtype == 5) {
    // 5: SCROLLING MATRIX CYBER-AD & BRAND EMBLEM
    // Multi-column falling cyber-glyph rain
    let colI = floor((u0.x + 1.0) * 5.0);
    let spd = 0.7 + hash11(colI + sub) * 1.1;
    let gy = u0.y * 4.0 + tm * spd + hash11(colI * 3.1 + sub) * 6.0;
    let rowI = floor(gy);
    let cell = vec2f(fract((u0.x + 1.0) * 5.0), fract(gy));
    let gd = glyphDist((cell - 0.5) * 3.2 + 1.0, colI * 13.7 + rowI * 5.3 + sub);
    let rain = smoothstep(0.24, 0.0, gd) * (0.45 + 0.55 * hash11(rowI + colI * 11.0));
    // Foreground rotating neon diamond brand crest + promo bars
    let du = rot2(u0 - vec2f(0.0, 0.08), sin(tm * 0.9 + sub) * 0.25);
    let crest = smoothstep(0.03, 0.0, abs(abs(du.x) + abs(du.y) - 0.42));
    let innerC = smoothstep(0.025, 0.0, abs(abs(du.x) + abs(du.y) - 0.24));
    let ticker = smoothstep(0.03, 0.0, abs(u0.y + 0.62)) * step(0.35, fract(u0.x * 5.0 - tm * 1.8));
    p1 = rain * 0.72 + crest * 1.25;
    p2 = innerC * 1.3 + ticker * 1.1;
  } else if (vtype == 6) {
    // 6: SYNTHWAVE HORIZON SUN + PERSPECTIVE GRID + LIVE AUDIO SPECTRUM
    let sunP = u0 - vec2f(0.0, 0.22);
    let sunD = length(sunP) - 0.42;
    let sunSlice = step(0.28 + max(0.0, -sunP.y) * 1.1, fract(sunP.y * 9.0 - tm * 0.9));
    let sun = smoothstep(0.02, 0.0, sunD) * select(1.0, sunSlice, sunP.y < 0.05);
    // Perspective scrolling synthwave floor grid below horizon
    var grid = 0.0;
    if (u0.y < -0.08) {
      let depth = 0.35 / max(-u0.y - 0.04, 0.04);
      let gx = abs(fract(u0.x * depth * 0.75) - 0.5);
      let gz = abs(fract(depth * 0.65 - tm * 1.5) - 0.5);
      grid = max(smoothstep(0.06, 0.0, gx), smoothstep(0.06, 0.0, gz)) * smoothstep(-0.08, -0.22, u0.y);
    }
    // Live bouncing audio spectrum bars along horizon
    let bi = floor((u0.x + 1.0) * 8.0);
    let bh = 0.10 + 0.36 * abs(sin(tm * 4.5 + bi * 1.7 + sub) * cos(tm * 2.3 - bi * 0.9));
    let bar = step(0.18, fract((u0.x + 1.0) * 8.0)) * step(fract((u0.x + 1.0) * 8.0), 0.82)
      * step(-0.08, u0.y) * step(u0.y, -0.08 + bh);
    p1 = grid * 1.0 + bar * 0.95;
    p2 = sun * 1.35;
  } else {
    // 7: BLADE RUNNER ROTATING CYBER-SILHOUETTE + RISING ENERGY RINGS
    let bob = sin(tm * 2.2 + sub) * 0.05;
    let sway = sin(tm * 1.6 + sub) * 0.06;
    let m = u0 - vec2f(0.0, bob);
    let ax = vec2f(abs(m.x), m.y);
    // Sculpted silhouette: head, V-torso, flared arms, legs
    let hd = length(m - vec2f(sway * 0.4, 0.48)) - 0.11;
    let tr = max(abs(m.x - sway * 0.2) - (0.16 + m.y * 0.14), abs(m.y - 0.14) - 0.22);
    let arm = segDist(ax, vec2f(0.17, 0.30), vec2f(0.42, 0.10 + sin(tm * 2.4 + sub) * 0.16)) - 0.038;
    let leg = segDist(ax, vec2f(0.08, -0.08), vec2f(0.14, -0.62)) - 0.048;
    let fig = min(min(hd, tr), min(arm, leg));
    let figEdge = smoothstep(0.028, 0.0, abs(fig));
    let figFill = smoothstep(0.0, -0.03, fig) * (0.45 + 0.35 * sin(m.y * 42.0 - tm * 8.0));
    // Rising elliptical hologram rings around figure
    let ry = fract((u0.y + 0.85) * 0.55 - tm * 0.35) * 1.7 - 0.85;
    let rng = smoothstep(0.025, 0.0, abs(length(vec2f(u0.x, (u0.y - ry) * 4.5)) - 0.56));
    p1 = figEdge * 1.35 + figFill * 0.75;
    p2 = rng * 1.15;
  }
  return vec2f(p1, p2);
}

fn holoEval(p: vec3f, rd: vec3f, id: i32) -> vec4f {
  let pr = prims[id];
  let mt = mats[id];
  let q = toLocal(p, pr);
  let h = max(pr.b.xyz, vec3f(0.04));
  let rdL = dirToLocal(rd, pr);
  let col = mt.d.rgb;
  let em = max(mt.d.w, 1.5);
  let rawSeed = mt.e.x;
  let posHash = hash31(floor(pr.a.xyz * 0.35));
  let vtype = select(i32(floor(posHash * 8.0)) % 8, i32(floor(rawSeed / 1000.0)) % 8, rawSeed >= 1.0);
  let sub = select(posHash * 62.8, (rawSeed % 1000.0) * 0.0628, rawSeed >= 1.0);
  let tm = time();

  // Map surface point into [-1..1] hologram plane coordinates (works on flat signs, deep volumes, AND cylinders/statues!)
  let tp = primType(pr);
  var uv: vec2f;
  var edgeD: f32;
  if (tp >= 1u && tp <= 4u) {
    // Cylindrical / spherical hologram: wrap horizontally by angle, vertically by y
    let ang = atan2(q.x, q.z);
    uv = vec2f(sin(ang + tm * 0.4) * 0.9, clamp(q.y / max(h.y, 0.2), -1.0, 1.0));
    edgeD = 1.0 - abs(uv.y);
  } else {
    // Box hologram: use the two largest axes as width/height (with slight glitch tear!)
    var u2: vec2f;
    if (h.z <= h.x && h.z <= h.y) { u2 = q.xy / h.xy; }
    else if (h.x <= h.y && h.x <= h.z) { u2 = q.zy / h.zy; }
    else { u2 = q.xz / h.xz; }
    uv = u2;
    edgeD = min(1.0 - abs(uv.x), 1.0 - abs(uv.y));
  }

  // Occasional horizontal digital glitch tear!
  let gTick = floor(tm * 7.0 + sub);
  let gRow = hash11(gTick * 1.7 + floor(uv.y * 7.0));
  let glitchOn = step(0.92, hash11(gTick * 3.3 + sub)) * step(0.75, gRow);
  let gShift = (hash11(gTick + floor(uv.y * 12.0)) - 0.5) * 0.22 * glitchOn;
  let uvG = vec2f(uv.x + gShift, uv.y);

  // Animated 3D core evaluation + analytical edge fringe (single holoCore2D call)
  let coreC = holoCore2D(uvG, tm, vtype, sub, rdL);
  let fringe = smoothstep(0.25, 0.95, coreC.x) * (1.0 - smoothstep(0.85, 1.35, coreC.x));

  // Secondary complementary neon accent
  let col2 = normalize(vec3f(col.z + 0.12, col.x + 0.08, col.y + 0.15)) * max(length(col), 0.7);
  let colMix = col * coreC.x + col2 * coreC.y + vec3f(col.r * 0.65, 0.05, col2.b * 0.55) * fringe * 0.75;

  // Fine holographic scanlines + subtle vertical projector interference + Fresnel edge shimmer
  let scan = 0.68 + 0.32 * sin(p.y * 28.0 - tm * 10.0);
  let flicker = 0.90 + 0.10 * hash11(floor(tm * 18.0) + sub);
  // Corner framing brackets & subtle edge rim
  let corner = smoothstep(0.045, 0.0, edgeD) * step(0.55, max(abs(uv.x), abs(uv.y)));
  let rim = smoothstep(0.14, 0.0, edgeD) * 0.38 + corner * 0.95;
  // Faint volumetric projector haze inside bounds
  let haze = 0.09 * smoothstep(1.25, 0.1, length(uv));

  let intensity = clamp(coreC.x + coreC.y, 0.0, 1.8);
  let rgb = (colMix + col * (rim + haze) + vec3f(1.0) * smoothstep(1.1, 1.65, intensity) * 0.55) * em * scan * flicker;
  let alpha = clamp(haze * 1.4 + rim * 0.45 + intensity * 0.68, 0.10, 0.92);
  return vec4f(rgb, alpha);
}

fn screenPattern(st: vec2f, aspect: f32, col: vec3f, p0: f32) -> vec3f {
  let ty = floor(p0 / 1000.0);
  let sd = p0 - ty * 1000.0;
  let tm = time() + sd;
  let col2 = vec3f(col.z, col.x, col.y);
  var c = vec3f(0.0);
  let p = vec2f(st.x * aspect, st.y);
  if (ty < 0.5) {
    let ctr = vec2f(aspect * 0.32, 0.55);
    let r = length(p - ctr);
    c = mix(col2 * 0.15, col, smoothstep(0.3, 0.28, r) * (0.6 + 0.4 * sin(r * 40.0 - tm * 4.0)));
    let tick = step(0.08, st.y) * step(st.y, 0.22);
    let bars = step(0.5, fract(p.x * 3.0 - tm * 0.6)) * step(0.3, hash11(floor(p.x * 3.0 - tm * 0.6) + sd));
    c += col2 * tick * bars;
    let blk = step(aspect * 0.55, p.x) * step(p.x, aspect * 0.92) * step(0.45, st.y) * step(st.y, 0.8);
    c += vec3f(1.0) * blk * step(0.5, fract(tm * 0.7)) * 0.8;
  } else if (ty < 1.5) {
    let cols = 14.0;
    let cx = floor(p.x * cols / aspect * 2.0);
    let sp = 0.3 + hash11(cx + sd) * 0.8;
    let cy = floor(st.y * 12.0 + tm * sp * 6.0);
    let lit = step(0.35, hash21(vec2f(cx, cy)));
    let head = fract(-tm * sp * 0.5 + hash11(cx));
    let trail = clamp(1.0 - abs(fract(st.y + head) - 0.5) * 2.5, 0.0, 1.0);
    c = col * lit * trail * 1.3 + col2 * 0.05;
  } else if (ty < 2.5) {
    let d = fract((p.x + p.y) * 1.5 - tm * 0.4);
    c = mix(col, col2, step(0.5, d)) * 0.5;
    let word = step(0.3, st.y) * step(st.y, 0.7) * step(0.5, fract(p.x * 2.5)) * step(0.5, hash11(floor(p.x * 2.5) + floor(tm)));
    c += vec3f(1.0, 0.95, 0.9) * word;
  } else {
    let n = fbm2(p * 3.0 + vec2f(tm * 0.3, -tm * 0.2));
    c = mix(col2 * 0.2, col, floor(n * 5.0) / 5.0) + col * step(0.97, fract(st.y * 3.0 - tm));
  }
  c *= 0.8 + 0.2 * sin(st.y * 300.0);
  c *= smoothstep(0.0, 0.03, st.x) * smoothstep(0.0, 0.03, 1.0 - st.x) * smoothstep(0.0, 0.03, st.y) * smoothstep(0.0, 0.03, 1.0 - st.y);
  return c;
}

fn hash22(p: vec2f) -> vec2f {
  var p3 = fract(vec3f(p.x, p.y, p.x) * vec3f(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
fn noise2Grad(p: vec2f) -> vec3f {
  let i = floor(p); let f = fract(p);
  let u2 = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  let k1 = b - a; let k2 = c - a; let k3 = a - b - c + d;
  return vec3f(a + k1 * u2.x + k2 * u2.y + k3 * u2.x * u2.y,
               du.x * (k1 + k3 * u2.y),
               du.y * (k2 + k3 * u2.x));
}
fn hexInfo(q: vec2f) -> vec4f {
  let r = vec2f(1.0, 1.7320508);
  let h = r * 0.5;
  let a = (q - r * floor(q / r)) - h;
  let b = ((q - h) - r * floor((q - h) / r)) - h;
  let gv = select(b, a, dot(a, a) < dot(b, b));
  let id = floor((q - gv) * 2.0 + vec2f(0.5));
  let ag = abs(gv);
  let hx = max(dot(ag, vec2f(0.5, 0.8660254)), ag.x);
  return vec4f(gv.x, gv.y, hx, hash21(id));
}
fn cobbleInfo(xz: vec2f) -> vec4f {
  let p = xz * vec2f(2.15, 2.55);
  let row = floor(p.y);
  let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
  let px = p.x + stag;
  let ci = vec2f(floor(px), row);
  let f = vec2f(fract(px), fract(p.y)) - vec2f(0.5);
  let jit = (hash22(ci) - vec2f(0.5)) * 0.10;
  let d = f - jit;
  let ad = abs(d) / vec2f(0.43, 0.41);
  let ad2 = ad * ad;
  let r = sqrt(sqrt(ad2.x * ad2.x + ad2.y * ad2.y));
  let crown = 1.0 - smoothstep(0.72, 1.02, r);
  return vec4f(d.x, d.y, crown, hash21(ci + vec2f(17.3, 5.1)));
}
fn diamondTread(xz: vec2f) -> vec3f {
  let p = xz * 4.2;
  let ci = floor(p);
  let f = fract(p) - vec2f(0.5);
  let par = (ci.x + ci.y) - 2.0 * floor((ci.x + ci.y) * 0.5);
  let c = 0.7071068;
  let s = select(-c, c, par < 0.5);
  let q = vec2f(f.x * c - f.y * s, f.x * s + f.y * c);
  let d2 = q.x * q.x * 8.0 + q.y * q.y * 64.0;
  if (d2 >= 1.0) { return vec3f(0.0); }
  let lug = 1.0 - d2;
  let dq = vec2f(-16.0 * q.x, -128.0 * q.y) * 0.018;
  let gxz = vec2f(dq.x * c + dq.y * s, -dq.x * s + dq.y * c);
  return vec3f(lug, gxz.x, gxz.y);
}
fn floorPuddle(xz: vec2f, wet: f32) -> f32 {
  if (wet <= 0.001) { return 0.0; }
  return smoothstep(0.48, 0.66, fbm2_2(xz * 0.13 + vec2f(7.0, 3.1))) * wet;
}
fn circuitPattern(uv: vec2f, seed: f32) -> vec3f {
  let pu = fract(uv * 0.667);
  let pedge = min(min(pu.x, 1.0 - pu.x), min(pu.y, 1.0 - pu.y));
  let pseam = smoothstep(0.012, 0.036, pedge);
  let cu = uv * 2.667;
  let ci = floor(cu);
  let cf = fract(cu);
  let h = hash21(ci + seed);
  let h2 = hash21(ci * 1.7 + vec2f(9.2, 4.1) + seed);
  // Orthogonal + diagonal PCB routing per cell
  var tr = 1.0;
  if (h < 0.35) {
    tr = min(abs(cf.x - 0.25), abs(cf.y - 0.72));
  } else if (h < 0.7) {
    let diag = abs((cf.x - 0.5) - (cf.y - 0.5)) * 0.7071;
    let br = select(abs(cf.y - 0.28), abs(cf.x - 0.74), cf.x > 0.5);
    tr = min(diag, br);
  } else {
    tr = min(abs(cf.x - 0.5), abs(cf.y - 0.5));
  }
  let via = length(cf - vec2f(0.25, 0.72));
  let traceLine = 1.0 - smoothstep(0.022, 0.055, tr);
  let viaRing = (1.0 - smoothstep(0.055, 0.095, via)) * smoothstep(0.022, 0.045, via);
  let recess = clamp(max(traceLine, viaRing) * pseam + (1.0 - pseam), 0.0, 1.0);
  // Subtle emissive micro-busbar lines on selected routing lanes
  let busLine = (1.0 - smoothstep(0.008, 0.026, tr)) * step(0.68, h2) * pseam;
  let pulse = 0.65 + 0.35 * sin(uv.y * 2.4 - time() * 1.9 + floor(uv.x * 1.33) * 2.1);
  let busGlow = (busLine * pulse + (1.0 - pseam) * 0.22 * step(0.55, hash11(floor(uv.x * 0.667) + seed)));
  return vec3f(recess, busGlow, pseam);
}
fn roofSurf(xz: vec2f, col: vec3f, glassRoof: bool) -> Surf {
  var s = Surf(col * 0.55, vec3f(0.0), 0.0, 0.32, 0.78, 0.0);
  let grit = noise2(xz * 5.5) * 0.55 + noise2(xz * 19.0) * 0.45;
  let grime = fbm2_2(xz * 0.17 + vec2f(3.7, 1.9));
  if (glassRoof) {
    // Architectural skylight / tar-membrane roof grid with metal mullions
    let g = fract(xz * 0.42);
    let rib = 1.0 - smoothstep(0.025, 0.055, min(min(g.x, 1.0 - g.x), min(g.y, 1.0 - g.y)));
    let baseGlass = mix(vec3f(0.03, 0.045, 0.06), col * 0.45 + vec3f(0.02), 0.5) * (0.85 + 0.25 * grit);
    let frameCol = vec3f(0.11, 0.12, 0.14) * (0.85 + 0.25 * grime);
    s.alb = mix(baseGlass, frameCol, rib);
    s.spec = mix(0.85, 0.65, rib);
    s.rough = mix(0.18 + 0.12 * grime, 0.42, rib);
    s.metal = mix(0.15, 0.55, rib);
    s.refl = mix(0.18, 0.04, rib);
  } else {
    // Tarred gravel roof with overlapping membrane seams & drain grime
    let strip = fract(xz.x * 0.38);
    let lapSeam = 1.0 - smoothstep(0.015, 0.055, min(strip, 1.0 - strip));
    let crossSeam = 1.0 - smoothstep(0.01, 0.032, min(fract(xz.y * 0.18), 1.0 - fract(xz.y * 0.18)));
    let seam = max(lapSeam, crossSeam * 0.7);
    let tarBase = mix(vec3f(0.045, 0.046, 0.052), col * 0.55, 0.55);
    s.alb = tarBase * (0.72 + 0.48 * grit) * (1.0 - 0.28 * smoothstep(0.42, 0.85, grime));
    s.alb = mix(s.alb, vec3f(0.022, 0.023, 0.026), seam * 0.65);
    s.spec = mix(0.28, 0.52, seam);
    s.rough = mix(0.84 - 0.12 * grit, 0.48, seam);
  }
  if (u.city.w > 0.001) {
    let rpud = smoothstep(0.50, 0.68, fbm2_2(xz * 0.14 + vec2f(9.2, 4.4))) * u.city.w;
    s.alb *= 1.0 - 0.45 * rpud;
    s.refl = max(s.refl, rpud * 0.72);
    s.rough = mix(s.rough, 0.05, rpud);
    s.spec = mix(s.spec, 0.92, rpud);
  }
  return s;
}

fn windows(uv: vec2f, spacing: vec2f, seed: f32, lit: f32, wall: vec3f, shape: i32, p: vec3f, tw: vec3f) -> Surf {
  var s = Surf(wall, vec3f(0.0), 0.0, 0.15, 0.7, 0.0);
  let glass = shape == 1;
  let g = uv / spacing;
  let cell = floor(g);
  let f = fract(g);
  var inWin: bool;
  switch shape {
    case 1: { inWin = f.x > 0.05 && f.x < 0.95 && f.y > 0.08 && f.y < 0.96; }
    case 2: { inWin = f.y > 0.62 && f.y < 0.74 && f.x > 0.04 && f.x < 0.96 && fract(cell.y * 0.5) < 0.25; }
    case 3: { inWin = f.y > 0.32 && f.y < 0.8 && f.x > 0.015 && f.x < 0.985; }
    case 4: { inWin = length((f - vec2f(0.5, 0.56)) * spacing) < min(spacing.x, spacing.y) * 0.22; }
    default: { inWin = f.x > 0.22 && f.x < 0.78 && f.y > 0.32 && f.y < 0.84; }
  }
  let wu = dot(p, tw);
  // Architectural interior mullions inside window openings
  var inMull = false;
  if (inWin) {
    if (glass) {
      inMull = abs(f.y - 0.34) < 0.018 || (spacing.x > 2.2 && abs(f.x - 0.5) < 0.016);
    } else if (shape == 3) {
      inMull = abs(f.x - 0.5) < 0.022 || abs(f.y - 0.78) < 0.018;
    } else if (shape == 0) {
      inMull = abs(f.x - 0.5) < 0.022 || abs(f.y - 0.66) < 0.02;
    }
  }
  if (!inWin || inMull) {
    if (inMull) {
      s.alb = select(wall * 0.45 + vec3f(0.03), vec3f(0.08, 0.09, 0.11), glass);
      s.spec = 0.78; s.rough = 0.26; s.metal = 0.6;
      return s;
    }
    let flTone = 0.90 + 0.18 * hash11(cell.y * 1.7 + seed);
    if (length(p - curCamPos) > 75.0) {
      if (glass) {
        let spandrel = f.y <= 0.08 || f.y >= 0.96;
        s.alb = select((wall * 1.65 + vec3f(0.03)) * 0.99, vec3f(0.09, 0.10, 0.12) * 0.86 * flTone, spandrel);
        s.spec = 0.82; s.rough = select(0.28, 0.42, spandrel); s.metal = 0.58;
      } else {
        s.alb = wall * 0.92 * flTone;
        s.rough = 0.78;
        if (shape == 2) { s.spec = 0.55; s.rough = 0.42; s.metal = 0.25; }
        else if (shape == 3) { s.spec = 0.42; s.rough = 0.58; }
      }
      return s;
    }
    let fineG = noise2(vec2f(wu * 5.2, p.y * 4.8) + seed);
    if (glass) {
      let spandrel = f.y <= 0.08 || f.y >= 0.96;
      let brush = noise2(vec2f(wu * 1.8, p.y * 14.0) + seed);
      let spGrime = smoothstep(0.45, 0.95, noise2(vec2f(wu * 2.4, p.y * 0.15 + seed)));
      s.alb = (wall * 1.65 + vec3f(0.03)) * (0.86 + 0.26 * brush);
      s.spec = 0.82; s.rough = 0.22 + 0.14 * spGrime; s.metal = 0.58;
      if (spandrel) {
        let groove = smoothstep(0.0, 0.022, abs(f.y - 0.04));
        s.alb = vec3f(0.09, 0.10, 0.12) * (0.72 + 0.28 * groove) * (1.0 - 0.28 * spGrime) * flTone;
        s.rough = 0.34 + 0.18 * spGrime;
      }
    } else {
      let gr = noise2(vec2f(wu * 0.65, p.y * 0.08) + seed);
      let streak = smoothstep(0.52, 0.98, noise2(vec2f(wu * 3.2, p.y * 0.045 + seed)));
      let slabJoint = smoothstep(0.0, 0.032, min(f.y, 1.0 - f.y));
      // Rain grime pooling directly under window sills
      let sillDrip = select(0.0, (1.0 - smoothstep(0.08, 0.32, f.y)) * step(0.20, f.x) * step(f.x, 0.80) * (0.5 + 0.5 * noise2(vec2f(wu * 6.5, p.y * 0.4))), shape == 0 || shape == 3);
      s.alb = wall * (0.72 + 0.44 * gr) * (0.88 + 0.22 * fineG) * (0.76 + 0.24 * slabJoint) * flTone * (1.0 - 0.34 * streak - 0.22 * sillDrip);
      s.rough = clamp(0.68 + 0.18 * (1.0 - fineG) + 0.12 * streak, 0.35, 0.92);
      if (shape == 0) {
        if (f.x > 0.18 && f.x < 0.82 && ((f.y > 0.27 && f.y < 0.32) || (f.y > 0.84 && f.y < 0.885))) {
          s.alb *= 1.48; s.rough = 0.58;
        }
      } else if (shape == 2) {
        let rib = abs(sin(wu * 12.566));
        s.alb *= 0.68 + 0.34 * rib;
        s.spec = 0.55; s.rough = mix(0.52, 0.28, rib); s.metal = 0.25;
      } else if (shape == 3) {
        let spBand = smoothstep(0.0, 0.04, abs(f.y - 0.16));
        s.alb *= (0.84 + 0.16 * step(0.5, fract(wu * 0.5))) * (0.78 + 0.22 * spBand);
        s.spec = 0.42; s.rough = 0.48 + 0.2 * fineG;
      }
    }
    return s;
  }
  var wk: vec3f;
  if (dot(tw, tw) < 0.5) {
    wk = vec3f(cell.x, round((p.y - uv.y) / spacing.y) + cell.y, 7.0);
  } else {
    let ou = dot(p, tw) - uv.x;
    let nrm = vec3f(tw.z, 0.0, -tw.x);
    wk = vec3f(round(ou / spacing.x) + cell.x, round((p.y - uv.y) / spacing.y) + cell.y, round(dot(p, nrm) * 2.0));
  }
  wk += vec3f(seed * 0.37);
  let r = hash31(wk * 0.731 + vec3f(0.17, 0.29, 0.53));
  let r2 = hash31(wk * 1.371 + vec3f(3.3, 1.1, 7.7));
  s.alb = select(vec3f(0.012, 0.015, 0.02), wall * 0.6 + vec3f(0.01, 0.02, 0.03), glass);
  s.spec = 0.9; s.rough = 0.11;
  s.refl = select(0.08, 0.5, glass);
  if (glass) {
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
    if (r2 < 0.3) { inten *= 0.55 + 0.45 * step(0.45, fract(f.y * 9.0)); }
    inten *= 0.75 + 0.25 * smoothstep(0.0, 0.6, f.y);
    if (r2 > 0.985) { inten *= 0.4 + 0.6 * hash11(floor(time() * 9.0) + r * 50.0); }
    s.emit = wc * inten;
  }
  return s;
}

fn groundSurf(p: vec3f) -> Surf {
  var s = Surf(vec3f(0.03), vec3f(0.0), 0.0, 0.4, 0.4, 0.0);
  if (u.city.x < 0.0) { s.alb = vec3f(0.004, 0.004, 0.006); s.spec = 0.0; return s; }
  let P = u.city.x; let st = u.city.y; let sw = u.city.z;
  let lp = p.xz - P * floor(p.xz / P);
  let dx = min(lp.x, P - lp.x);
  let dz = min(lp.y, P - lp.y);
  let inX = dx < st * 0.5;
  let inZ = dz < st * 0.5;
  let far = length(p - curCamPos) > 75.0;
  var puddle = 0.0;
  if (u.city.w > 0.001) {
    puddle = smoothstep(0.42, 0.62, select(fbm2(p.xz * 0.07), noise2(p.xz * 0.07) * 0.94, far));
  }
  var gritMed = 0.5;
  var gritFine = 0.5;
  var grit = 0.5;
  if (!far) {
    gritMed = noise2(p.xz * 3.4);
    gritFine = noise2(p.xz * 17.5);
    grit = gritMed * 0.58 + gritFine * 0.42;
  }
  if (inX || inZ) {
    // Rich multi-frequency asphalt aggregate + tar patchiness + subtle tar cracks
    var asphPatch = 0.5;
    var crack = 0.0;
    var tarSpec = 0.0;
    if (!far) {
      asphPatch = noise2(p.xz * 0.42 + vec2f(4.1, 7.3));
      crack = 1.0 - smoothstep(0.0, 0.032, abs(fbm2_2(p.xz * 0.34 + vec2f(2.7, 8.1)) - 0.5));
      tarSpec = smoothstep(0.76, 0.95, gritFine);
    }
    var tire = 0.0;
    let wheelOff = clamp(st * 0.042, 0.35, 0.72);
    if (inX && !inZ) {
      let laneD = min(abs(dx - st * 0.125), abs(dx - st * 0.375));
      let t2 = (laneD - wheelOff) * 3.1;
      tire = exp(-t2 * t2);
    } else if (inZ && !inX) {
      let laneD = min(abs(dz - st * 0.125), abs(dz - st * 0.375));
      let t2 = (laneD - wheelOff) * 3.1;
      tire = exp(-t2 * t2);
    }
    let gutter = smoothstep(st * 0.5 - 0.55, st * 0.5 - 0.06, select(max(dx, dz), select(dz, dx, inX), inX != inZ));
    let pudEff = clamp(puddle + 0.18 * tire * u.city.w + 0.25 * gutter * u.city.w, 0.0, 1.0);
    s.alb = vec3f(0.026, 0.027, 0.032) * (0.72 + 0.42 * grit) * (0.86 + 0.28 * asphPatch) * (1.0 - 0.18 * tire) * (1.0 - 0.45 * crack) * (1.0 - 0.22 * gutter);
    s.alb += vec3f(0.012) * tarSpec * (1.0 - pudEff);
    s.refl = u.city.w * mix(0.24 + 0.14 * tire, 0.95, pudEff);
    s.rough = clamp(mix(0.64 - 0.14 * tire - 0.08 * tarSpec, 0.05, pudEff), 0.05, 0.85);
    s.spec = mix(0.45 + 0.2 * tarSpec, 0.92, pudEff);
    // Weathered/chipped road markings
    var paintWear = 0.65 * (1.0 - 0.32 * tire);
    if (!far) {
      let chip = smoothstep(0.24, 0.64, noise2(p.xz * 2.9 + vec2f(11.3, 4.2)) * 0.65 + gritFine * 0.35);
      paintWear = chip * (1.0 - 0.32 * tire);
    }
    var pMask = 0.0;
    var pCol = vec3f(0.0);
    if (inX && !inZ) {
      let along = p.z;
      let yl = (1.0 - smoothstep(0.09, 0.13, dx)) * step(fract(along / 6.0), 0.5);
      let wl = (1.0 - smoothstep(0.055, 0.085, abs(dx - st * 0.25))) * step(fract(along / 4.0), 0.4);
      if (yl > 0.01) { pMask = yl; pCol = vec3f(0.52, 0.38, 0.05); }
      else if (wl > 0.01) { pMask = wl; pCol = vec3f(0.36, 0.36, 0.38); }
    } else if (inZ && !inX) {
      let along = p.x;
      let yl = (1.0 - smoothstep(0.09, 0.13, dz)) * step(fract(along / 6.0), 0.5);
      let wl = (1.0 - smoothstep(0.055, 0.085, abs(dz - st * 0.25))) * step(fract(along / 4.0), 0.4);
      if (yl > 0.01) { pMask = yl; pCol = vec3f(0.52, 0.38, 0.05); }
      else if (wl > 0.01) { pMask = wl; pCol = vec3f(0.36, 0.36, 0.38); }
    } else {
      let ex = st * 0.5 - dx; let ez = st * 0.5 - dz;
      let cx = step(ex, 2.0) * step(0.15, ex) * step(fract(p.z * 0.8), 0.5);
      let cz = step(ez, 2.0) * step(0.15, ez) * step(fract(p.x * 0.8), 0.5);
      pMask = max(cx, cz);
      pCol = vec3f(0.32, 0.32, 0.34);
    }
    if (pMask > 0.01) {
      let wAmt = pMask * (0.28 + 0.72 * paintWear);
      s.alb = mix(s.alb, pCol * (0.85 + 0.25 * gritMed), wAmt);
      s.rough = mix(s.rough, 0.68, wAmt * (1.0 - pudEff));
    }
  } else if (dx < st * 0.5 + sw || dz < st * 0.5 + sw) {
    // Cracked concrete sidewalk slabs + tactile curb edge + occasional drain grates
    let slabP = p.xz * 0.75;
    let si = floor(slabP);
    let sf = fract(slabP);
    let edge = min(min(sf.x, 1.0 - sf.x), min(sf.y, 1.0 - sf.y));
    let seam = smoothstep(0.016, 0.048, edge);
    let bevel = smoothstep(0.032, 0.058, edge) * (1.0 - smoothstep(0.058, 0.10, edge));
    let sh = hash21(si);
    var grime = 0.18;
    var crack = 0.0;
    if (!far) {
      grime = smoothstep(0.45, 0.85, fbm2_2(p.xz * 0.25 + vec2f(6.1, 2.3)));
      if (sh > 0.58) {
        let cn = noise2(p.xz * 2.2 + si * 3.1) - 0.5;
        crack = (1.0 - smoothstep(0.0, 0.026, abs((sf.x - 0.5) * 0.8 + (sf.y - 0.5) * 0.5 + cn * 0.55))) * seam;
      }
    }
    let curbD = min(dx, dz) - st * 0.5;
    s.alb = vec3f(0.078, 0.075, 0.082) * (0.86 + 0.26 * sh) * (0.52 + 0.48 * seam + 0.12 * bevel) * (0.84 + 0.30 * grit) * (1.0 - 0.22 * grime) * (1.0 - 0.55 * crack);
    s.refl = u.city.w * mix(0.10, 0.58, puddle);
    s.rough = mix(0.74 - 0.12 * seam, 0.08, puddle * u.city.w);
    s.spec = mix(0.38, 0.86, puddle * u.city.w);
    if (curbD < 0.28) {
      // Tactile concrete curb blocks with weathered pale top & mortar cuts
      let alongCurb = select(p.x, p.z, dx < dz);
      let cJoint = smoothstep(0.018, 0.05, min(fract(alongCurb * 0.85), 1.0 - fract(alongCurb * 0.85)));
      let cBevel = smoothstep(0.0, 0.06, curbD) * (1.0 - smoothstep(0.22, 0.28, curbD));
      s.alb = vec3f(0.145, 0.142, 0.148) * (0.65 + 0.35 * cJoint) * (0.82 + 0.26 * grit) * (0.85 + 0.20 * cBevel);
      s.rough = mix(0.62, 0.15, puddle * u.city.w);
    } else if (!far && curbD < 0.62 && max(dx, dz) < st * 0.5 + sw + 2.2) {
      // Tactile paving warning blister strip near intersections
      let dots = 1.0 - smoothstep(0.18, 0.34, length(fract(p.xz * 7.5) - vec2f(0.5)));
      s.alb = mix(vec3f(0.16, 0.13, 0.05), vec3f(0.24, 0.20, 0.08), dots) * (0.82 + 0.25 * grit);
      s.rough = 0.58;
    } else if (!far && curbD < 1.05 && curbD > 0.32) {
      // Occasional cast-iron sidewalk storm drain grate
      let gCell = floor(p.xz * 0.25);
      if (hash21(gCell + vec2f(23.1, 7.7)) > 0.82) {
        let gf = fract(p.xz * 0.25);
        if (gf.x > 0.36 && gf.x < 0.64 && gf.y > 0.36 && gf.y < 0.64) {
          let lu = (gf - vec2f(0.36)) / 0.28;
          let frame = max(step(lu.x, 0.12), max(step(0.88, lu.x), max(step(lu.y, 0.12), step(0.88, lu.y))));
          let slots = step(0.42, fract(lu.x * 7.0));
          let iron = max(frame, slots);
          s.alb = mix(vec3f(0.008, 0.009, 0.011), vec3f(0.095, 0.098, 0.105) * (0.85 + 0.25 * grit), iron);
          s.metal = 0.68 * iron;
          s.rough = mix(0.9, 0.34, iron);
          s.spec = mix(0.05, 0.85, iron);
        }
      }
    }
  } else {
    let lp2 = fract(p.xz * 0.5);
    let lSeam = smoothstep(0.015, 0.04, min(min(lp2.x, 1.0 - lp2.x), min(lp2.y, 1.0 - lp2.y)));
    s.alb = vec3f(0.048, 0.049, 0.055) * (0.76 + 0.40 * grit) * (0.78 + 0.22 * lSeam);
    s.refl = u.city.w * 0.25 * puddle;
    s.rough = mix(0.76, 0.12, puddle * u.city.w);
  }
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
  let grit = noise2(xz * 6.5) * 0.58 + noise2(xz * 19.5) * 0.42;
  let grime = select(0.0, fbm2_2(xz * 0.22), pat != 1 && pat != 3);
  if (pat == 0) {
    // 0: tiles - stone/concrete tiles with beveled grout, cracks, subtle moss/grime
    let t = fract(xz / 1.5); let ti = floor(xz / 1.5);
    let edge = min(min(t.x, 1.0 - t.x), min(t.y, 1.0 - t.y));
    let seam = smoothstep(0.018, 0.048, edge);
    let bevel = smoothstep(0.032, 0.056, edge) * (1.0 - smoothstep(0.056, 0.095, edge));
    let odd = hash21(ti);
    let vein = noise2(xz * 2.8 + ti * 1.9);
    var crack = 0.0;
    if (odd > 0.64) {
      let cn = noise2(xz * 2.4 + ti * 4.3) - 0.5;
      crack = (1.0 - smoothstep(0.0, 0.025, abs((t.x - 0.5) * 0.75 - (t.y - 0.5) * 0.6 + cn * 0.5))) * seam;
    }
    let moss = smoothstep(0.52, 0.86, grime) * (1.0 - seam * 0.65);
    s.alb = col * (0.86 + 0.28 * odd) * (0.88 + 0.22 * grit) * (0.90 + 0.18 * vein);
    s.alb *= (0.48 + 0.52 * seam + 0.14 * bevel) * (1.0 - 0.52 * crack);
    s.alb = mix(s.alb, mix(col * 0.45, vec3f(0.06, 0.11, 0.05), 0.45), moss * 0.65);
    s.spec = mix(0.32, 0.78, seam * (1.0 - moss * 0.7));
    s.rough = clamp(mix(0.76, 0.28 + 0.20 * grit, seam) + 0.22 * moss + 0.25 * crack, 0.12, 0.92);
  } else if (pat == 1) {
    // 1: grating - industrial steel catwalk grating with diamond crossbars, structural beams & under-floor glow
    let g = fract(xz * 3.0);
    let orthBar = max(smoothstep(0.74, 0.82, g.x), smoothstep(0.74, 0.82, g.y));
    let d1 = abs(fract((xz.x + xz.y) * 2.1) - 0.5);
    let d2 = abs(fract((xz.x - xz.y) * 2.1) - 0.5);
    let diagBar = 1.0 - smoothstep(0.055, 0.105, min(d1, d2));
    let m3 = fract(xz / 3.0);
    let mainBeam = 1.0 - smoothstep(0.032, 0.056, min(min(m3.x, 1.0 - m3.x), min(m3.y, 1.0 - m3.y)));
    let sub15 = fract(xz / 1.5);
    let subBeam = 1.0 - smoothstep(0.015, 0.030, min(min(sub15.x, 1.0 - sub15.x), min(sub15.y, 1.0 - sub15.y)));
    let bar = max(max(orthBar * 0.85, diagBar), max(mainBeam, subBeam));
    let beamEdge = mainBeam * (0.85 + 0.35 * smoothstep(0.35, 0.75, grit));
    let metalCol = col * (0.95 + 0.35 * grit) + vec3f(0.06) * beamEdge;
    let underGrid = smoothstep(0.3, 0.8, noise2(xz * 0.45)) * (0.55 + 0.45 * sin(xz.x * 1.4 + xz.y * 0.9));
    s.alb = mix(col * 0.06, metalCol, bar);
    s.emit = col * em * 0.34 * (1.0 - bar) * (0.35 + 0.65 * underGrid);
    s.spec = mix(0.10, 0.86, bar);
    s.rough = mix(0.85, 0.24 + 0.18 * grit, bar);
    s.metal = 0.76 * bar;
  } else if (pat == 2) {
    // 2: plates - heavy foundry diamond-tread steel plates, bolt seams, oil slicks & hazard borders
    let t = fract(xz / 3.0); let ti = floor(xz / 3.0);
    let edge = min(min(t.x, 1.0 - t.x), min(t.y, 1.0 - t.y));
    let seam = smoothstep(0.012, 0.030, edge);
    let tread = diamondTread(xz).x * seam;
    let boltP = fract(xz / 0.75) - vec2f(0.5);
    let bolt = (1.0 - smoothstep(0.055, 0.085, length(boltP))) * step(edge, 0.14);
    let ph = hash21(ti + vec2f(1.9, 6.4));
    let oil = smoothstep(0.60, 0.82, fbm2_2(xz * 0.28 + vec2f(13.2, 4.7)));
    s.alb = col * (0.84 + 0.26 * ph) * (0.85 + 0.24 * grit) * (0.52 + 0.48 * seam);
    s.alb *= 1.0 + 0.34 * tread + 0.35 * bolt;
    s.alb = mix(s.alb, s.alb * vec3f(0.32, 0.36, 0.44) + vec3f(0.015, 0.025, 0.035), oil * 0.78);
    s.spec = mix(0.76, 0.94, max(tread * 0.6, oil));
    s.rough = clamp(mix(0.56, 0.28 + 0.14 * (1.0 - tread), seam), 0.08, 0.72);
    s.rough = mix(s.rough, 0.10, oil);
    s.metal = mix(0.58, 0.78, tread) * (1.0 - 0.35 * oil);
    s.refl = max(s.refl, oil * 0.36);
    if (hash21(ti + vec2f(3.7, 1.1)) > 0.88 && edge < 0.11 && edge > 0.018) {
      let chip = smoothstep(0.32, 0.68, noise2(xz * 4.5 + 2.1));
      let hCol = mix(vec3f(0.025), vec3f(0.58, 0.43, 0.04), step(0.5, fract((xz.x + xz.y) * 1.25)));
      s.alb = mix(s.alb, hCol, 0.35 + 0.65 * chip);
      s.metal *= 1.0 - 0.8 * chip;
      s.rough = mix(s.rough, 0.46, chip);
    }
  } else if (pat == 3) {
    // 3: polished - reflective data-crypt glass/slate panels with glowing circuit-grid seams & micro-scratches
    let t = fract(xz / 3.0); let ti = floor(xz / 3.0);
    let edge = min(min(t.x, 1.0 - t.x), min(t.y, 1.0 - t.y));
    let mainLine = 1.0 - smoothstep(0.006, 0.024, edge);
    let subEdge = min(abs(t.x - 0.5), abs(t.y - 0.5));
    let subLine = (1.0 - smoothstep(0.004, 0.014, subEdge)) * 0.45;
    let ph = hash21(ti + vec2f(4.2, 8.7));
    // Internal fine circuit bus trace on selected panels
    let busTrace = select(0.0, (1.0 - smoothstep(0.005, 0.015, min(abs(t.x - 0.25), abs(t.y - 0.75)))) * step(0.25, t.x) * step(t.y, 0.75), ph > 0.55);
    let scratch = noise2(vec2f(xz.x * 26.0, xz.y * 3.8)) * 0.5 + noise2(vec2f(xz.x * 3.8, xz.y * 26.0)) * 0.5;
    let glint = 0.75 + 0.25 * sin(xz.x * 0.9 - time() * 1.6 + ph * 6.28);
    s.alb = col * (0.86 + 0.16 * ph) * (0.92 + 0.14 * scratch);
    s.emit = col * em * (0.68 * mainLine + 0.26 * subLine + 0.42 * busTrace) * glint;
    s.refl = 0.34 * (1.0 - 0.5 * mainLine);
    s.spec = 0.94;
    s.rough = clamp(0.09 + 0.09 * scratch + 0.18 * mainLine, 0.07, 0.35);
    s.metal = 0.18;
  } else if (pat == 4) {
    // 4: hex - arcology beveled stone hex pavers with subtle veining & luminous inlays
    let hx = hexInfo(xz / 1.15);
    let tile = 1.0 - smoothstep(0.44, 0.49, hx.z);
    let bevel = smoothstep(0.375, 0.425, hx.z) * (1.0 - smoothstep(0.425, 0.455, hx.z));
    let inlay = smoothstep(0.455, 0.492, hx.z);
    let vein = 0.5 + 0.5 * sin(xz.x * 2.1 + xz.y * 1.35 + fbm2_2(xz * 0.85) * 4.5);
    let veinSharp = pow(vein, 4.0);
    s.alb = col * (0.88 + 0.20 * hx.w) * (0.90 + 0.16 * grit);
    s.alb = mix(s.alb, s.alb * 1.24 + vec3f(0.04), veinSharp * 0.35);
    s.alb *= (0.56 + 0.44 * tile + 0.16 * bevel) * (1.0 - 0.10 * smoothstep(0.55, 0.88, grime));
    let accentHex = 0.55 + 0.45 * step(0.66, hx.w);
    s.emit = col * em * 0.42 * inlay * accentHex;
    s.spec = 0.88;
    s.rough = clamp(mix(0.54, 0.18 + 0.12 * (1.0 - veinSharp), tile), 0.10, 0.65);
    s.refl = 0.14 * tile;
  } else if (pat == 5) {
    // 5: cobble - wet night-market cobblestones / worn flagstones with mortar seams & rainwater sheen
    let cb = cobbleInfo(xz);
    let crown = cb.z;
    let sh = cb.w;
    let tint = mix(vec3f(0.88, 0.86, 0.94), vec3f(1.12, 1.02, 0.90), sh);
    let wornTop = smoothstep(0.35, 0.95, crown);
    let mortarCol = col * 0.26 * (0.8 + 0.35 * grit);
    let stoneCol = col * tint * (0.78 + 0.36 * grit) * (1.0 - 0.18 * smoothstep(0.48, 0.85, grime));
    s.alb = mix(mortarCol, stoneCol * (0.86 + 0.20 * wornTop), crown);
    let sheen = (0.35 + 0.65 * wet) * wornTop;
    s.spec = mix(0.28, 0.86, crown);
    s.rough = clamp(mix(0.76, 0.22 + 0.18 * (1.0 - sheen), crown), 0.12, 0.84);
    s.refl = max(s.refl, 0.18 * sheen);
  } else if (pat == 6) {
    // 6: marble - veined dark cathedral stone/marble slabs with inlaid geometric border lines
    let t = fract(xz / 2.0); let ti = floor(xz / 2.0);
    let edge = min(min(t.x, 1.0 - t.x), min(t.y, 1.0 - t.y));
    let slab = smoothstep(0.012, 0.032, edge);
    let sh = hash21(ti + vec2f(5.3, 2.9));
    let warp = fbm2_2(xz * 0.62 + ti * 0.73);
    let v1 = pow(clamp(1.0 - abs(sin(xz.x * 1.4 + xz.y * 0.95 + warp * 4.4)), 0.0, 1.0), 9.0);
    let v2 = pow(clamp(1.0 - abs(sin(xz.x * 3.1 - xz.y * 2.4 + warp * 5.8)), 0.0, 1.0), 14.0);
    let veinCol = mix(col * 1.9 + vec3f(0.10, 0.09, 0.13), vec3f(0.48, 0.42, 0.30), 0.35);
    // Inlaid geometric cathedral border & corner diamond
    let borderLine = 1.0 - smoothstep(0.005, 0.014, abs(edge - 0.088));
    let cd = abs(t - vec2f(0.5));
    let cornerDia = 1.0 - smoothstep(0.005, 0.015, abs((0.5 - cd.x) + (0.5 - cd.y) - 0.165));
    let inlay = clamp(max(borderLine, cornerDia * step(0.32, max(cd.x, cd.y))), 0.0, 1.0) * slab;
    s.alb = col * (0.82 + 0.26 * sh) * (0.90 + 0.16 * grit) * (0.45 + 0.55 * slab);
    s.alb = mix(s.alb, veinCol, clamp(v1 * 0.55 + v2 * 0.32, 0.0, 0.78) * slab);
    let inlayCol = mix(vec3f(0.52, 0.42, 0.22), col * 2.2 + vec3f(0.18, 0.12, 0.22), 0.4);
    s.alb = mix(s.alb, inlayCol, inlay * 0.85);
    s.emit = col * em * 0.22 * inlay;
    s.metal = 0.72 * inlay;
    s.spec = 0.92;
    s.rough = clamp(mix(0.58, 0.13 + 0.09 * v1, slab) * (1.0 - 0.25 * inlay), 0.09, 0.65);
    s.refl = 0.26 * slab * (1.0 - 0.3 * inlay);
  } else {
    // 7: alley - oil-slick cracked back-alley asphalt, tar patch seams, iridescent slicks & scattered litter
    let patchId = floor(xz * 0.38);
    let patchH = hash21(patchId + vec2f(11.4, 3.7));
    let patchF = fract(xz * 0.38);
    let pEdge = min(min(patchF.x, 1.0 - patchF.x), min(patchF.y, 1.0 - patchF.y));
    let tarSeam = 1.0 - smoothstep(0.008, 0.028, pEdge);
    // Jagged asphalt cracks
    let cWarp = fbm2_2(xz * 0.9 + vec2f(2.1, 7.3));
    let crack = 1.0 - smoothstep(0.0, 0.032, abs(sin(xz.x * 1.7 + cWarp * 4.2) * cos(xz.y * 1.4 - cWarp * 3.8)));
    // Iridescent rainbow oil-slick puddle sheen
    let oilN = fbm2_2(xz * 0.32 + vec2f(19.3, 6.2));
    let oil = smoothstep(0.54, 0.76, oilN);
    let irid = 0.5 + 0.5 * cos(vec3f(0.0, 2.09, 4.18) + (oilN * 14.0 + xz.x * 0.7 + xz.y * 0.5));
    // Scattered damp scrap / paper litter flecks
    let litCell = floor(xz * 2.8);
    let litH = hash21(litCell + vec2f(31.2, 8.9));
    let litF = fract(xz * 2.8) - vec2f(0.5);
    let litter = step(0.91, litH) * (1.0 - smoothstep(0.10, 0.18, max(abs(litF.x), abs(litF.y))));
    let litCol = mix(vec3f(0.32, 0.28, 0.22), vec3f(0.28, 0.12, 0.18), step(0.955, litH));
    s.alb = col * (0.72 + 0.32 * patchH) * (0.76 + 0.42 * grit) * (1.0 - 0.35 * grime);
    s.alb = mix(s.alb, vec3f(0.015, 0.015, 0.018), clamp(tarSeam * 0.75 + crack * 0.72, 0.0, 0.85));
    s.alb = mix(s.alb, s.alb * 0.45 + irid * 0.16, oil * 0.78);
    s.alb = mix(s.alb, litCol, litter * 0.72);
    s.spec = mix(0.34, 0.96, max(oil, tarSeam * 0.4));
    s.rough = clamp(mix(0.78 - 0.14 * grit, 0.08, oil) - 0.18 * tarSeam, 0.06, 0.90);
    s.refl = max(s.refl, oil * 0.58);
  }
  if (wet > 0.0) {
    let pud = floorPuddle(xz, wet);
    s.alb *= 1.0 - 0.48 * pud;
    s.refl = max(s.refl, pud * 0.82);
    s.rough = mix(s.rough, 0.04, pud);
    s.spec = mix(s.spec, 0.95, pud);
  }
  return s;
}

fn primSurf(p: vec3f, n: vec3f, id: i32) -> Surf {
  return primSurfCore(p, n, p, prims[id], mats[id], id, false);
}

fn primSurfCore(pEval: vec3f, nEval: vec3f, pTex: vec3f, pr: Prim, mt: Mat, id: i32, isChunk: bool) -> Surf {
  let mid = i32(primMat(pr));
  let col = mt.d.rgb;
  let em = mt.d.w;
  // Early-dispatch materials that don't need full UV / tangent / atan2 setup
  if (mid == 9) {
    if (abs(nEval.y) < 0.5) { return Surf(col * 0.5, vec3f(0.0), 0.0, 0.2, 0.6, 0.0); }
    return floorSurf(pTex.xz, col, i32(mt.e.y + 0.5), mt.e.x, em);
  }
  if (mid == 7) {
    if (isChunk) {
      let scan = 0.65 + 0.35 * sin(pTex.y * 12.0 - time() * 8.0);
      return Surf(vec3f(0.0), col * em * 0.75 * scan, 0.0, 0.25, 0.6, 0.0);
    }
    let he = holoEval(pEval, normalize(pEval - curCamPos), id);
    return Surf(vec3f(0.0), he.rgb, 0.0, 0.25, 0.6, 0.0);
  }
  if (mid == 8) {
    if (isChunk && em > 0.2) {
      // Scorched blast crater / fracture cut face with glowing ember cracks
      let g = noise2(pTex.xz * 1.35 + vec2f(pTex.y * 0.9, pTex.z * 0.4));
      let cr = smoothstep(0.54, 0.88, g);
      return Surf(vec3f(0.032, 0.028, 0.032) * (0.55 + 0.85 * g), col * em * cr, 0.0, 0.25, 0.94, 0.15 * cr);
    }
    return Surf(col, vec3f(0.0), 0.0, 0.3, 0.6, 0.0);
  }
  if (mid > 9) {
    return Surf(col, vec3f(0.0), 0.0, 0.3, 0.6, 0.0);
  }
  let tp = primType(pr);
  if (mid == 3) {
    var fl = 1.0;
    if (mt.e.x > 0.5 && mt.e.x < 1.5) { fl = step(0.5, fract(time() * 0.7 + f32(id) * 0.37)) + 0.05; }
    else if (hash11(mt.e.x) > 0.92) { fl = select(1.0, 0.1, hash11(floor(time() * 14.0) + mt.e.x) > 0.75); }
    var core = 1.0;
    if (tp != 6u) {
      let q = toLocal(pEval, pr);
      let nl = dirToLocal(nEval, pr);
      let h = pr.b.xyz;
      let ax = abs(nl);
      var cu = 0.0; var ch = 1.0;
      if (ax.x > 0.5) { if (h.y < h.z) { cu = q.y; ch = h.y; } else { cu = q.z; ch = h.z; } }
      else if (ax.z > 0.5) { if (h.y < h.x) { cu = q.y; ch = h.y; } else { cu = q.x; ch = h.x; } }
      else { if (h.x < h.z) { cu = q.x; ch = h.x; } else { cu = q.z; ch = h.z; } }
      core = 1.0 - (cu / ch) * (cu / ch);
    }
    let emit = mix(col, mix(col, vec3f(1.0), 0.7), core * core * core) * em * fl * (0.6 + 0.55 * core);
    return Surf(col * 0.1, emit, 0.0, 0.25, 0.6, 0.0);
  }
  var s = Surf(col, vec3f(0.0), 0.0, 0.25, 0.6, 0.0);
  var q = pEval; var nl = nEval;
  if (tp != 6u) { q = toLocal(pEval, pr); nl = dirToLocal(nEval, pr); }
  let h = pr.b.xyz;
  if (mid == 6) { return signPattern(q, nl, h, pTex, col, em, mt.e.x); }
  if (mid == 5) {
    let ln = abs(nl);
    var st: vec2f; var aspect: f32;
    if (ln.z >= ln.x && ln.z >= ln.y) { st = (q.xy + h.xy) / (2.0 * h.xy); aspect = h.x / h.y; if (nl.z > 0.0) { st.x = 1.0 - st.x; } }
    else if (ln.x >= ln.y) { st = (q.zy + h.zy) / (2.0 * h.zy); aspect = h.z / h.y; if (nl.x < 0.0) { st.x = 1.0 - st.x; } }
    else { st = vec2f(0.5); aspect = 1.0; }
    if (ln.y > 0.5) { s.alb = vec3f(0.05); }
    else { s.emit = screenPattern(st, aspect, col, mt.e.x) * em; s.alb = vec3f(0.02); }
    return s;
  }
  let side = abs(nl.y) < 0.5;
  var uv: vec2f;
  var faceId = 0.0;
  if (tp == 1u) {
    uv = vec2f((atan2(q.z, q.x) + 3.14159) * min(h.x, h.z), q.y + h.y);
  } else if (!side) {
    uv = vec2f(q.x + h.x, q.z + h.z); faceId = select(5.0, 6.0, nl.y > 0.0);
  } else if (abs(nl.x) > abs(nl.z)) {
    uv = vec2f(q.z + h.z, q.y + h.y); faceId = select(1.0, 2.0, nl.x > 0.0);
  } else {
    uv = vec2f(q.x + h.x, q.y + h.y); faceId = select(3.0, 4.0, nl.z > 0.0);
  }
  var tw = normalize(vec3f(-nEval.z, 0.0, nEval.x) + vec3f(1e-4, 0.0, 0.0));
  if (tp != 1u && tp != 6u) {
    var lt = vec3f(1.0, 0.0, 0.0);
    if (abs(nl.x) > abs(nl.z)) { lt = vec3f(0.0, 0.0, 1.0); }
    tw = dirToWorld(lt, pr);
  }
  let wu = select(pTex.x, dot(pTex, tw), side);
  let wv = select(pTex.z, pTex.y, side);
  let seed = faceId * 13.0;
  let p = pTex;
  switch mid {
    case 0: {
      // Concrete: formwork board lines, tie-rod dimples, vertical rainwater streaks & aggregate grain
      let bRow = floor(wv * 1.65);
      let bf = fract(wv * 1.65);
      let boardSeam = smoothstep(0.02, 0.07, min(bf, 1.0 - bf));
      let boardTone = 0.88 + 0.22 * hash11(bRow * 3.1 + seed);
      // Tie-rod dimples every 1.2m centered on each formwork course
      let tieU = fract(wu * 0.833) - 0.5;
      let tieV = bf - 0.5;
      let tieD = length(vec2f(tieU * 1.2, tieV * 0.6));
      let dimple = 1.0 - smoothstep(0.032, 0.068, tieD);
      let tieDrip = (1.0 - smoothstep(0.0, 0.075, abs(tieU * 1.2))) * (1.0 - smoothstep(0.0, 0.5, bf)) * select(0.0, 0.35, side);
      let gr = noise2(vec2f(wu * 0.85, wv * 0.14) + seed);
      let agg = noise2(vec2f(wu, wv) * 6.5 + seed) * 0.55 + noise2(vec2f(wu, wv) * 19.0) * 0.45;
      let streak = select(0.0, smoothstep(0.54, 0.96, noise2(vec2f(wu * 3.1, p.y * 0.045 + seed))), side);
      s.alb = col * (0.74 + 0.38 * gr) * (0.86 + 0.26 * agg) * boardTone * (0.72 + 0.28 * boardSeam);
      s.alb *= (1.0 - 0.34 * streak - 0.42 * dimple - tieDrip);
      s.spec = mix(0.34, 0.52, streak);
      s.rough = clamp(0.74 + 0.16 * (1.0 - agg) - 0.22 * streak + 0.12 * (1.0 - boardSeam), 0.38, 0.94);
    }
    case 1: {
      let pat = i32(mt.e.y + 0.5) - 10;
      if (pat == 1) {
        // 1: corrugated - deep corrugated ribs with specular ridge highlights & trough dirt
        let rib = 0.5 + 0.5 * sin(wu * 18.85);
        let ridge = smoothstep(0.55, 0.98, rib);
        let trough = 1.0 - smoothstep(0.02, 0.45, rib);
        let lap = smoothstep(0.018, 0.055, min(fract(wv * 0.42), 1.0 - fract(wv * 0.42)));
        let dirt = trough * (0.45 + 0.55 * noise2(vec2f(wu * 1.6, wv * 0.55) + seed));
        let grain = noise2(vec2f(wu * 3.0, wv * 8.0) + seed);
        s.alb = col * (0.58 + 0.48 * rib) * (0.86 + 0.26 * grain) * (0.76 + 0.24 * lap);
        s.alb = mix(s.alb, s.alb * vec3f(0.45, 0.40, 0.35), dirt * 0.62);
        s.alb += col * 0.18 * ridge;
        s.spec = mix(0.32, 0.88, ridge);
        s.rough = clamp(mix(0.68, 0.22, ridge) + 0.16 * dirt, 0.16, 0.86);
        s.metal = mix(0.18, 0.58, ridge) * (1.0 - 0.5 * dirt);
      } else if (pat == 2) {
        // 2: hazard - weathered yellow/black diagonal hazard stripes with paint-wear chipping
        let band = fract((wu + wv) * 0.88);
        let st = smoothstep(0.46, 0.50, band) * (1.0 - smoothstep(0.96, 1.0, band));
        let chipN = fbm2_2(vec2f(wu, wv) * 1.9 + seed) * 0.65 + noise2(vec2f(wu, wv) * 9.5) * 0.35;
        let chip = smoothstep(0.60, 0.78, chipN);
        let grime = smoothstep(0.45, 0.85, noise2(vec2f(wu * 0.9, wv * 0.4) + seed));
        let paintCol = mix(vec3f(0.025, 0.026, 0.03), vec3f(0.58, 0.43, 0.04), st) * (1.0 - 0.28 * grime);
        let bareSteel = mix(col, vec3f(0.18, 0.19, 0.21), 0.5) * (0.8 + 0.3 * noise2(vec2f(wu, wv) * 6.0));
        s.alb = mix(paintCol, bareSteel, chip);
        s.metal = 0.55 * chip;
        s.rough = mix(0.44 + 0.18 * grime, 0.26, chip);
        s.spec = mix(0.45, 0.84, chip);
      } else if (pat == 3) {
        // 3: rust - multi-scale corroded iron, flaking rust blotches & water-stained streaks
        let n1 = fbm2_2(vec2f(wu, wv) * 0.55 + seed);
        let n2 = noise2(vec2f(wu, wv) * 3.8 + seed);
        let pit = noise2(vec2f(wu, wv) * 16.0);
        let flake = smoothstep(0.42, 0.72, n1 * 0.62 + n2 * 0.38);
        let orangeEdge = smoothstep(0.36, 0.52, n1 * 0.62 + n2 * 0.38) * (1.0 - smoothstep(0.58, 0.74, n1 * 0.62 + n2 * 0.38));
        let streak = select(0.0, smoothstep(0.50, 0.90, noise2(vec2f(wu * 3.6, p.y * 0.10 + seed))), side);
        let ironCol = col * (0.78 + 0.32 * pit);
        let rustDark = vec3f(0.16, 0.055, 0.022) * (0.75 + 0.45 * pit);
        let rustBright = vec3f(0.38, 0.13, 0.032);
        s.alb = mix(ironCol, rustDark, flake);
        s.alb = mix(s.alb, rustBright, orangeEdge * 0.72);
        s.alb = mix(s.alb, vec3f(0.14, 0.05, 0.02), streak * 0.48);
        s.spec = mix(0.72, 0.24, flake);
        s.rough = clamp(mix(0.36, 0.88, flake) + 0.10 * (1.0 - pit), 0.28, 0.95);
        s.metal = 0.42 * (1.0 - flake) * (1.0 - 0.5 * streak);
      } else if (pat == 4) {
        // 4: ceramic - glazed subway/architectural ceramic tiles with crisp grout & gloss variation
        let row = floor(wv * 3.0);
        let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
        let tx = fract(wu * 1.5 + stag);
        let ty = fract(wv * 3.0);
        let tid = vec2f(floor(wu * 1.5 + stag), row);
        let gx = smoothstep(0.025, 0.062, min(tx, 1.0 - tx));
        let gy = smoothstep(0.045, 0.095, min(ty, 1.0 - ty));
        let grout = gx * gy;
        let th = hash21(tid + seed);
        let glazeShift = 0.90 + 0.18 * th;
        let pillow = 0.92 + 0.08 * sin(tx * PI) * sin(ty * PI);
        let groutCol = col * 0.35 + vec3f(0.03);
        s.alb = mix(groutCol, col * glazeShift * pillow, grout);
        s.spec = mix(0.25, 0.94, grout);
        s.rough = mix(0.78, 0.10 + 0.10 * th, grout);
        s.refl = 0.16 * grout;
        s.metal = 0.0;
      } else if (pat == 5) {
        // 5: ribbed - fluted Gothic stone / architectural vertical columns & stepped molding bands
        let flute = abs(sin(wu * 7.854));
        let arris = smoothstep(0.0, 0.22, flute);
        let bandF = fract(wv * 0.667);
        let moldBand = smoothstep(0.0, 0.04, bandF) * (1.0 - smoothstep(0.11, 0.15, bandF));
        let moldShadow = smoothstep(0.15, 0.24, bandF) * (1.0 - smoothstep(0.24, 0.32, bandF));
        let stone = noise2(vec2f(wu, wv) * 4.5 + seed) * 0.6 + noise2(vec2f(wu, wv) * 16.0) * 0.4;
        let patina = smoothstep(0.45, 0.88, noise2(vec2f(wu * 1.4, wv * 0.25) + seed));
        let fluteShade = mix(0.62 + 0.38 * arris, 1.18, moldBand) * (1.0 - 0.26 * moldShadow);
        s.alb = col * fluteShade * (0.84 + 0.28 * stone) * (1.0 - 0.22 * patina * (1.0 - arris));
        s.spec = mix(0.32, 0.56, max(arris * 0.7, moldBand));
        s.rough = clamp(mix(0.76, 0.44, max(arris * 0.7, moldBand)) + 0.12 * (1.0 - stone), 0.34, 0.90);
        s.metal = 0.0;
      } else if (pat == 6) {
        // 6: circuit - dark server-crypt paneling with fine recessed PCB traces & subtle emissive busbar micro-lines
        let cp = circuitPattern(vec2f(wu, wv), seed);
        let recess = cp.x;
        let busGlow = cp.y;
        let pseam = cp.z;
        let brush = noise2(vec2f(wu * 2.5, wv * 20.0) + seed);
        let baseDark = col * (0.72 + 0.22 * brush) * (0.68 + 0.32 * pseam);
        let traceTint = mix(col * 0.35, vec3f(0.03, 0.10, 0.13), 0.5);
        s.alb = mix(baseDark, traceTint, recess * 0.78);
        let glowCol = mix(col * 1.8 + vec3f(0.02, 0.08, 0.12), vec3f(0.06, 0.78, 0.98), 0.62);
        let glowStr = max(0.46, em * 0.55);
        s.emit = glowCol * busGlow * glowStr;
        s.spec = mix(0.88, 0.45, recess);
        s.rough = mix(0.19 + 0.08 * brush, 0.48, recess);
        s.metal = mix(0.56, 0.22, recess);
        s.refl = 0.14 * (1.0 - recess);
      } else if (pat == 7) {
        // 7: brick - weathered urban masonry / damp storm-drain brickwork with mortar joints & vertical moisture stains
        let row = floor(wv * 4.2);
        let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
        let bx = fract(wu * 2.1 + stag);
        let by = fract(wv * 4.2);
        let bid = vec2f(floor(wu * 2.1 + stag), row);
        let wear = (noise2(vec2f(wu, wv) * 10.5) - 0.5) * 0.035;
        let mx = smoothstep(0.025, 0.075, min(bx, 1.0 - bx) + wear);
        let my = smoothstep(0.055, 0.125, min(by, 1.0 - by) + wear);
        let brick = mx * my;
        let bh = hash21(bid + seed);
        let bGrain = noise2(vec2f(wu, wv) * 14.0 + seed);
        let damp = select(0.0, smoothstep(0.46, 0.84, noise2(vec2f(wu * 2.3, p.y * 0.14 + seed))), side);
        let tint = mix(vec3f(0.82, 0.74, 0.72), vec3f(1.18, 0.98, 0.86), bh);
        let brickCol = col * tint * (0.82 + 0.30 * bGrain);
        let mortarCol = col * 0.42 + vec3f(0.035, 0.036, 0.033);
        s.alb = mix(mortarCol, brickCol, brick) * (1.0 - 0.38 * damp);
        s.spec = mix(0.28, 0.72, damp * brick);
        s.rough = clamp(mix(0.88, 0.78 - 0.10 * bGrain, brick) - 0.44 * damp * brick, 0.24, 0.94);
        s.metal = 0.0;
      } else if (pat == 8) {
        // 8: graffiti - weathered back-alley cinderblock wall with damp soot & layered cyberpunk spray-paint tags
        let row = floor(wv * 2.8);
        let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
        let bx = fract(wu * 1.4 + stag);
        let by = fract(wv * 2.8);
        let bid = vec2f(floor(wu * 1.4 + stag), row);
        let mortar = smoothstep(0.02, 0.055, min(bx, 1.0 - bx)) * smoothstep(0.04, 0.095, min(by, 1.0 - by));
        let bh = hash21(bid + seed);
        let grain = noise2(vec2f(wu, wv) * 12.0 + seed);
        let soot = smoothstep(0.45, 0.88, noise2(vec2f(wu * 1.6, p.y * 0.16 + seed)));
        let baseWall = mix(col * 0.48, col * (0.82 + 0.30 * bh) * (0.82 + 0.32 * grain), mortar) * (1.0 - 0.34 * soot);
        s.alb = baseWall;
        s.spec = 0.26; s.rough = clamp(0.86 - 0.14 * grain, 0.58, 0.95); s.metal = 0.0;
        // Layered spray-paint graffiti tags & drip stencils across eye-level zone (wv ~ 0.4..3.2m)
        if (side && wv > 0.35 && wv < 3.45) {
          let zCell = floor(vec2f(wu * 0.42, wv * 0.45));
          let zh = hash21(zCell + seed * 0.7);
          if (zh > 0.34) {
            let w1 = fbm2_2(vec2f(wu * 1.85, wv * 1.55) + zCell * 3.1);
            let stroke1 = 1.0 - smoothstep(0.04, 0.19, abs(sin(wu * 3.6 + w1 * 5.8) + cos(wv * 3.2 - w1 * 4.4) * 0.55));
            let drip = smoothstep(0.62, 0.92, noise2(vec2f(wu * 9.5, wv * 0.55 + zCell.x))) * smoothstep(2.6, 0.6, wv);
            let mask = clamp((stroke1 * 0.92 + drip * 0.45) * smoothstep(0.35, 0.75, wv) * smoothstep(3.45, 2.8, wv), 0.0, 1.0);
            let pSel = fract(zh * 13.7);
            var gCol = vec3f(0.88, 0.12, 0.44);
            if (pSel > 0.72) { gCol = vec3f(0.55, 0.92, 0.10); }
            else if (pSel > 0.45) { gCol = vec3f(0.06, 0.78, 0.92); }
            else if (pSel > 0.22) { gCol = vec3f(0.95, 0.46, 0.08); }
            let outline = smoothstep(0.18, 0.38, mask) * (1.0 - smoothstep(0.45, 0.68, mask));
            s.alb = mix(s.alb, vec3f(0.025, 0.022, 0.03), outline * 0.85);
            s.alb = mix(s.alb, gCol * (0.76 + 0.32 * grain), smoothstep(0.36, 0.72, mask) * 0.88);
            s.rough = mix(s.rough, 0.52, mask * 0.65);
          }
        }
      } else if (pat == 9) {
        // 9: shanty - patched mismatched scrap corrugated tin, rusted steel sheets & blue tarp panels
        let su = vec2f(wu * 0.58, wv * 0.72);
        let si = floor(su);
        let sf = fract(su);
        let sh = hash21(si + seed * 1.3);
        let edge = min(min(sf.x, 1.0 - sf.x), min(sf.y, 1.0 - sf.y));
        let seam = smoothstep(0.015, 0.045, edge);
        let rib = select(0.5 + 0.5 * sin(wu * 22.0), 0.5 + 0.5 * sin(wv * 22.0), sh > 0.62);
        let rN = fbm2_2(vec2f(wu, wv) * 1.6 + si * 2.7);
        let rustAmt = smoothstep(0.46, 0.78, rN);
        var sheetCol = col * (0.85 + 0.35 * sh);
        var isTarp = false;
        if (sh > 0.78) {
          // Faded blue/teal plastic tarp patch
          sheetCol = vec3f(0.08, 0.22, 0.34) * (0.85 + 0.25 * rN);
          isTarp = true;
        } else if (sh > 0.52) {
          // Oxidized industrial green-teal tin sheet
          sheetCol = vec3f(0.16, 0.24, 0.22) * (0.82 + 0.30 * rib);
        } else if (sh < 0.22) {
          // Heavy red-brown rusted iron plate
          sheetCol = vec3f(0.30, 0.14, 0.08) * (0.78 + 0.32 * rN);
        }
        let rustCol = vec3f(0.28, 0.11, 0.05) * (0.72 + 0.38 * noise2(vec2f(wu, wv) * 9.0));
        s.alb = mix(sheetCol * (0.78 + 0.28 * rib), rustCol, select(rustAmt * 0.62, 0.0, isTarp)) * (0.48 + 0.52 * seam);
        s.metal = select(mix(0.68, 0.18, rustAmt) * seam, 0.04, isTarp);
        s.rough = select(clamp(mix(0.34, 0.84, rustAmt), 0.22, 0.90), 0.58 + 0.18 * rN, isTarp);
        s.spec = select(mix(0.76, 0.24, rustAmt), 0.42, isTarp);
      } else {
        // 0 (and default): panels - recessed steel armor panels with corner rivets, brushed grain & tone/roughness shift
        let puv = select(vec2f(wu, wv), uv, tp == 1u);
        let pu = fract(puv * 0.5);
        let pi = floor(puv * 0.5);
        let edge = min(min(pu.x, 1.0 - pu.x), min(pu.y, 1.0 - pu.y));
        let seam = smoothstep(0.015, 0.042, edge);
        let cham = smoothstep(0.032, 0.055, edge) * (1.0 - smoothstep(0.055, 0.088, edge));
        let cDist = length(abs(pu - vec2f(0.5)) - vec2f(0.415));
        let rivet = 1.0 - smoothstep(0.016, 0.034, cDist);
        let ph = hash21(pi + seed);
        let brush = noise2(vec2f(puv.x * 2.2, puv.y * 24.0) + seed);
        let smudge = noise2(puv * 0.85 + seed);
        s.alb = col * (0.84 + 0.28 * ph) * (0.86 + 0.22 * brush) * (0.58 + 0.42 * seam + 0.14 * cham);
        s.alb = mix(s.alb, s.alb * 1.35 + vec3f(0.04), rivet * 0.75);
        s.spec = mix(0.45, 0.88, seam);
        s.rough = clamp(0.22 + 0.20 * ph + 0.14 * smudge + 0.32 * (1.0 - seam) - 0.10 * rivet, 0.14, 0.85);
        s.metal = mix(0.28, 0.58, seam);
      }
    }
    case 2: {
      let wshape = floor(mt.e.x / 100.0);
      if (side) { s = windows(uv, vec2f(mt.e.x - wshape * 100.0, mt.e.y), seed, em, col, i32(wshape), p, select(tw, vec3f(0.0), tp == 1u)); }
      else { s = roofSurf(p.xz, col, false); }
    }
    case 4: {
      let gshape = floor(mt.e.x / 100.0);
      if (side) { s = windows(uv, vec2f(mt.e.x - gshape * 100.0, mt.e.y), seed, em * 0.6, col, 1, p, select(tw, vec3f(0.0), tp == 1u)); }
      else { s = roofSurf(p.xz, col, true); }
    }
    default: { s.alb = col; s.spec = 0.3; }
  }
  return s;
}

// ---- PBR
struct PBR { diff: hv3, f0: hv3, r: hf, a: hf };
fn pbrOf(s: Surf) -> PBR {
  let refl = clamp(hf(s.refl), hf(0.0), hf(1.0));
  let r = clamp(mix(hf(s.rough), hf(0.03), sqrt(refl)), hf(0.03), hf(1.0));
  let alb = hv3(s.alb);
  let met = clamp(hf(s.metal), hf(0.0), hf(1.0));
  let f0 = mix(hv3(hf(0.02) + hf(0.03) * hf(s.spec) + hf(0.16) * refl), alb, met);
  return PBR(alb * (hf(1.0) - met), f0, r, r * r);
}
fn fresnel(f0: hv3, c: hf) -> hv3 {
  let x = clamp(hf(1.0) - c, hf(0.0), hf(1.0));
  let x2 = x * x;
  return f0 + (hv3(1.0) - f0) * (x2 * x2 * x);
}
fn ggxSpec(n: vec3f, v: vec3f, l: vec3f, nv: f32, nl: f32, P: PBR) -> vec3f {
  let h = normalize(v + l);
  let nh = max(hf(dot(n, h)), hf(0.0));
  let vh = max(hf(dot(v, h)), hf(0.0));
  let nvh = max(hf(nv), hf(1e-3));
  let nlh = max(hf(nl), hf(0.0));
  let al = max(P.a, hf(0.03));
  let a2 = al * al;
  let dd = max(nh * nh * (a2 - hf(1.0)) + hf(1.0), hf(0.0008));
  let rD = al / dd;
  let D = rD * rD * hf(0.31830988);
  let k = al * hf(0.5);
  let V = hf(0.25) / ((nlh * (hf(1.0) - k) + k) * (nvh * (hf(1.0) - k) + k));
  let dv = hf(min(f32(D) * f32(V), 60.0));
  return vec3f(fresnel(P.f0, vh) * (dv * nlh * hf(3.14159265)));
}
fn ggxSphere(n: vec3f, v: vec3f, l: vec3f, nv: f32, nl: f32, P: PBR, dl: f32, rl: f32) -> vec3f {
  var Q = P;
  Q.a = min(hf(1.0), P.a + hf(rl / (2.0 * max(dl, 0.1))));
  let k = P.a / Q.a;
  return ggxSpec(n, v, l, nv, nl, Q) * f32(k * k);
}
fn envBRDF(f0: hv3, nv: hf, r: hf) -> hv3 {
  let c0 = hv4(-1.0, -0.0275, -0.572, 0.022);
  let c1 = hv4(1.0, 0.0425, 1.04, -0.04);
  let q = r * c0 + c1;
  let a004 = min(q.x * q.x, exp2(hf(-9.28) * nv)) * q.x + q.y;
  let ab = hv2(-1.04, 1.04) * a004 + q.zw;
  return f0 * ab.x + hv3(ab.y);
}
fn ambientConst(p: vec3f, n: vec3f) -> vec3f {
  let ny = hf(n.y) * hf(0.5) + hf(0.5);
  var a = mix(hv3(0.03, 0.015, 0.035), hv3(0.025, 0.03, 0.06), ny);
  a += hv3(0.04, 0.012, 0.035) * hf(exp(-max(p.y, 0.0) * 0.03));
  let d = hf(dayAmt());
  if (d > hf(0.001) && u.city.x >= 0.0) {
    let dawnAmb = mix(hv3(0.14, 0.09, 0.09), hv3(0.24, 0.18, 0.26), ny);
    let dayAmb = mix(hv3(0.22, 0.20, 0.18), hv3(0.30, 0.44, 0.66), ny);
    a = mix(a, mix(dawnAmb, dayAmb, smoothstep(hf(0.35), hf(0.85), d)), smoothstep(hf(0.04), hf(0.45), d));
  }
  return vec3f(a);
}

struct Lit { e: vec3f, spec: vec3f, bounce: vec3f };
fn sceneLights(p: vec3f, n: vec3f, v: vec3f, nv: f32, P: PBR, wantSpec: bool, wantBounce: bool, maxL: u32) -> Lit {
  var r = Lit(vec3f(0.0), vec3f(0.0), vec3f(0.0));
  let doSpec = wantSpec && P.r < hf(0.86);
  let md = skyLightDir();
  let mc = moonCol();
  let ndm = dot(n, md);
  if (ndm > 0.0) {
    r.e = mc * ndm;
    if (doSpec) { r.spec += ggxSpec(n, v, md, nv, ndm, P) * mc; }
  }
  if (wantBounce) {
    let backSky = clamp(0.38 - 0.38 * ndm, 0.0, 0.7);
    let gndTint = mix(vec3f(0.18, 0.14, 0.24), vec3f(0.32, 0.26, 0.22), dayAmt());
    r.bounce += mc * (backSky * 0.28) * mix(vec3f(0.62, 0.74, 1.0), gndTint, clamp(-n.y * 0.5 + 0.5, 0.0, 1.0));
  }
  let ci = cellOf(p);
  if (ci >= 0) {
    let lr = lightRange(u32(ci), p.y);
    let end = lr.x + min(lr.y, maxL);
    for (var k = lr.x; k < end; k++) {
      let L = lights[lightIdx[k]];
      let lv = L.p.xyz - p;
      let d2 = dot(lv, lv);
      let r2 = L.p.w * L.p.w;
      if (d2 >= r2) { continue; }
      let ndlv = dot(n, lv);
      let win = 1.0 - d2 / r2;
      let win2 = win * win;
      let baseC = L.c.rgb * L.c.w;
      if (ndlv <= 0.0) {
        if (wantBounce) {
          r.bounce += baseC * (win2 * 2.1 / (d2 + 16.0));
        }
        continue;
      }
      let invD = inverseSqrt(max(d2, 1e-4));
      let nl = ndlv * invD;
      let lc = baseC * (win2 * 18.0 / (d2 + 4.0));
      r.e += lc * nl;
      if (doSpec) { r.spec += ggxSphere(n, v, lv * invD, nv, nl, P, d2 * invD, 0.6) * lc; }
      if (wantBounce) {
        let wrap = 0.55 + 0.45 * nl;
        r.bounce += baseC * (win2 * 6.5 / (d2 + 16.0)) * wrap;
      }
    }
  }
  return r;
}

fn evalDLight(k: u32, p: vec3f, n: vec3f, v: vec3f, nv: f32, P: PBR, wantSpec: bool, wantBounce: bool, r: ptr<function, Lit>) {
  let lp = dlightPos(k);
  let lv = lp.xyz - p;
  let d2 = dot(lv, lv);
  let r2 = lp.w * lp.w;
  if (d2 >= r2) { return; }
  let ndlv = dot(n, lv);
  let lc4 = dlightCol(k);
  let win = 1.0 - d2 / r2;
  let win2 = win * win;
  let baseC = lc4.rgb * lc4.w;
  if (ndlv <= 0.0) {
    if (wantBounce) {
      (*r).bounce += baseC * (win2 * 1.7 / (d2 + 10.0));
    }
    return;
  }
  let invD = inverseSqrt(max(d2, 1e-4));
  let nl = ndlv * invD;
  let lc = baseC * (win2 * 18.0 / (d2 + 1.0));
  (*r).e += lc * nl;
  if (wantSpec) { (*r).spec += ggxSphere(n, v, lv * invD, nv, nl, P, d2 * invD, 0.35) * lc; }
  if (wantBounce) {
    let wrap = 0.55 + 0.45 * nl;
    (*r).bounce += baseC * (win2 * 5.0 / (d2 + 10.0)) * wrap;
  }
}
fn dynLights(p: vec3f, n: vec3f, v: vec3f, nv: f32, P: PBR, wantSpec: bool, wantBounce: bool, maxDL: u32) -> Lit {
  var r = Lit(vec3f(0.0), vec3f(0.0), vec3f(0.0));
  let doSpec = wantSpec && P.r < hf(0.86);
  if (u.frame.z > 0.5 && maxDL > 0u) {
    let m = gridMask(DLGRID_V4, u.dlGrid, p.xz);
    var done = 0u;
    for (var w = 0u; w < 2u; w++) {
      var bits = select(m.x, m.y, w == 1u);
      let base = w * 32u;
      while (bits != 0u && done < maxDL) {
        let k = countTrailingZeros(bits) + base;
        bits &= bits - 1u;
        evalDLight(k, p, n, v, nv, P, doSpec, wantBounce, &r);
        done += 1u;
      }
      if (done >= maxDL) { break; }
    }
  }
  let np = coopPlayerCount();
  for (var pi = 0; pi < np; pi++) {
    let pp = loadPlayerPos(pi);
    if (pp.w > 0.5 && loadPlayerP2(pi).w > 0.5) {
      let lv = pp.xyz + vec3f(0.0, 2.6, 0.0) - p;
      let d2 = dot(lv, lv);
      let ndlv = dot(n, lv);
      if (d2 < 100.0 && (ndlv > 0.0 || wantBounce)) {
        let invD = inverseSqrt(max(d2, 1e-4));
        let nl = ndlv * invD;
        let win = 1.0 - d2 / 100.0;
        let win2 = win * win;
        let baseC = mix(vec3f(0.55, 0.8, 1.0), playerAccentCol(pi), select(0.35, 0.0, pi == 0));
        if (nl > 0.0) {
          let lc = baseC * (win2 * 9.0 / (d2 + 4.0));
          r.e += lc * nl;
          if (doSpec) { r.spec += ggxSphere(n, v, lv * invD, nv, nl, P, d2 * invD, 1.5) * lc; }
        }
        if (wantBounce) {
          let wrap = clamp(0.5 + 0.5 * nl, 0.1, 1.0);
          r.bounce += baseC * (win2 * 3.0 / (d2 + 12.0)) * wrap;
        }
      }
    }
  }
  return r;
}
`;

// ------------------------------------------------------------------ Module 1a: Primary Geometry Raymarch + Pick (NO MATERIALS_WGSL)
const GEOM_WGSL = /* wgsl */ `
@group(1) @binding(0) var prepassDepth: texture_2d<f32>;
@group(1) @binding(1) var shellTex: texture_2d<f32>;

var<private> evals: f32 = 0.0;
struct MapRes { d: f32, id: i32, nd: f32, nid: i32, pure: bool };
struct Hit { t: f32, id: i32, glow: vec3f, steps: f32, pureBand: bool };

fn mapBandRaw(p: vec3f, br: vec2u, wantGlow: bool) -> MapRes {
  var r = MapRes(1e9, -2, select(2.2, 1.4, u.city.x < 0.0), -1, true);
  let cnt = br.y & 0xFFFFu;
  let end = br.x + cnt;
  let hasCSG = (br.y & 0x10000u) != 0u;
  let doGlow = wantGlow && (br.y & 0x20000u) != 0u;
  let checkHolo = skipHolos && (br.y & 0x40000u) != 0u;
  if (!hasCSG) {
    for (var k = br.x; k < end; k++) {
      let i = primIdx[k];
      if (i32(i) == skipPrimId) { continue; }
      let pr = prims[i];
      var glowing = false;
      if (checkHolo || doGlow) {
        if (checkHolo && primMat(pr) == 7u) { continue; }
        glowing = doGlow && primGlow(pr);
      }
      var need = r.d;
      if (glowing) { need = max(need, r.nd); }
      let dd = evalPrimBound(p, pr, need);
      if (dd >= 1e8) { continue; }
      evals += 1.0;
      if (dd < r.d) { r.d = dd; r.id = i32(i); }
      if (glowing && dd < r.nd) { r.nd = dd; r.nid = i32(i); }
    }
  } else {
    for (var k = br.x; k < end; k++) {
      let i = primIdx[k];
      if (i32(i) == skipPrimId) { continue; }
      let pr = prims[i];
      if (checkHolo && primMat(pr) == 7u) { continue; }
      let op = primOp(pr);
      let glowing = doGlow && primGlow(pr);
      var need: f32;
      if (op == 0u) { need = r.d; } else if (op == 1u) { need = 0.02 - r.d; } else { need = r.d + mats[i].e.z; }
      if (glowing) { need = max(need, r.nd); }
      let dd = evalPrimBound(p, pr, need);
      if (dd >= 1e8) { continue; }
      evals += 1.0;
      if (op == 0u) {
        if (dd < r.d) { r.d = dd; r.id = i32(i); }
      } else if (op == 1u) {
        if (-dd > r.d - 0.02) { r.pure = false; }
        r.d = max(r.d, -dd);
      } else {
        let kk = max(mats[i].e.z, 1e-3);
        if (abs(dd - r.d) < kk) { r.pure = false; }
        let hh = clamp(0.5 + 0.5 * (dd - r.d) / kk, 0.0, 1.0);
        if (dd < r.d) { r.id = i32(i); }
        r.d = mix(dd, r.d, hh) - kk * hh * (1.0 - hh);
      }
      if (glowing && dd < r.nd) { r.nd = dd; r.nid = i32(i); }
    }
  }
  return r;
}

fn mapBand(p: vec3f, br: vec2u, wantGlow: bool) -> MapRes {
  var r = mapBandRaw(p, br, wantGlow);
  if (u.deform.x > 0.5) { r.d = carve(p, r.d); }
  return r;
}

fn march(ro: vec3f, rd: vec3f, t0: f32, tmax: f32, maxSteps: i32, wantGlow: bool, reGather: bool, tShell: f32, shellId: i32) -> Hit {
  var h = Hit(tmax, -2, vec3f(0.0), 0.0, false);
  let useShell = shellId >= 0 && tShell < tmax;
  let isLvl0 = u.city.x < 0.0;
  let shellSnap = select(0.006, 0.035, isLvl0);
  let tLim = select(tmax, min(tmax, tShell), useShell);
  let tG = select(1e9, -ro.y / rd.y, rd.y < -1e-5);
  var gCrater = false;
  if (u.deform.x > 0.5 && u.city.x >= 0.0 && tG < tLim) {
    let gcm = gridMask(CRGRID_V4, u.crGrid, (ro + rd * tG).xz);
    gCrater = (gcm.x | gcm.y) != 0u;
  }
  let tFloor = select(tG, select(1e9, (ro.y + 28.0) / -rd.y, rd.y < -1e-5), gCrater);
  let tEnd = min(tLim, tFloor);
  var t = select(t0, min(t0, max(tG - 0.25, 0.0)), gCrater);
  if (reGather) {
    gatherActors(ro, rd, tEnd, false);
    cachePlayerRigs();
    if ((pRayMask != 0u || candN > 0u) && t > dynTMin - 0.25) {
      t = max(min(t, dynTMin - 0.25), 0.0);
    }
  }
  if (t >= tEnd || (useShell && t >= tShell - shellSnap)) {
    if (!gCrater && t >= tG && tG < tLim) { h.t = tG; h.id = -1; return h; }
    if (gCrater && t >= tFloor && tFloor < tLim) { h.t = tFloor; h.id = -4; return h; }
    if (useShell && t >= tShell - shellSnap) { h.t = tShell; h.id = shellId; h.pureBand = true; return h; }
    return h;
  }
  let cs = u.grid.z;
  let invCs = 1.0 / cs;
  let gmin = u.grid.xy;
  let gmax = gmin + u.gridDim.xy * cs;
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  let mnx = (nx + MACRO - 1) / MACRO;
  let nCells = nx * nz;
  let topY = u.grid.w;
  let inv = vec2f(1.0 / select(rd.x, 1e-6, abs(rd.x) < 1e-6), 1.0 / select(rd.z, 1e-6, abs(rd.z) < 1e-6));
  let invY = 1.0 / select(rd.y, 1e-6, abs(rd.y) < 1e-6);
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5);
  let hasDyn = (pRayMask != 0u) || candN > 0u;
  let acTopY = select(-1e9, u.acBoundsY.y + 0.5, u.acGrid.z > 0.0);
  let ceilY = max(topY, select(-1e9, max(u.player.y + 4.0, acTopY), hasDyn));
  let isLvl = u.city.x < 0.0;
  let pixEps = select(0.78, 1.05, isLvl) * u.camFwd.w / max(u.res.y, 1.0);
  let epsSlope = max(select(0.0008, 0.00115, isLvl), pixEps);
  let epsBase = select(0.0018, 0.0032, isLvl);
  var prevD = 0.0;
  var overStep = 0.0;
  var allowJump = true;
  var lastId = -2;
  var lastD = 1e9;
  var i = 0;
  for (; i < maxSteps; i++) {
    if (t >= tEnd || (useShell && t >= tShell - shellSnap)) { break; }
    let p = ro + rd * t;
    if (p.y > ceilY && rd.y >= 0.0) { break; }
    let eps = epsBase + t * epsSlope;
    let stepGlow = wantGlow && t < 220.0 && u.res.w > 0.001 && (!isLvl || i < 20);
    var dp = 1e9;
    var dynId = -2.0;
    if (hasDyn) {
      if (t < dynTMin - 0.15) {
        dp = dynTMin - t;
      } else if (t <= dynTMax + 0.15) {
        let dyn = dynDist(p);
        dp = dyn.x; dynId = dyn.y;
        if (dp < eps) { h.t = t; h.id = i32(dynId); h.steps = f32(i); return h; }
      }
    }
    var gd = 1e9;
    if (gCrater) {
      gd = groundDist(p);
      if (gd < eps) { h.t = t; h.id = select(-1, -4, p.y < -0.02); h.steps = f32(i); return h; }
    }
    var stp: f32;
    let jThresh = select(max(0.25, eps), max(0.12, eps), isLvl);
    let g = (p.xz - gmin) * invCs;
    if (g.x >= 0.0 && g.y >= 0.0 && g.x < u.gridDim.x && g.y < u.gridDim.y) {
      let ix = i32(g.x); let iz = i32(g.y);
      let mx = ix / MACRO; let mz = iz / MACRO;
      let mY = cellMaxY[nCells + mz * mnx + mx];
      if (p.y > mY + 0.05) {
        // Above entire 8x8 macro-cell: take full macro-cell leap (up to 64m!) instead of small jump-map steps
        let mmin = gmin + vec2f(f32(mx * MACRO), f32(mz * MACRO)) * cs;
        let mmax = min(mmin + vec2f(cs * f32(MACRO)), gmax);
        let tx = (select(mmin.x, mmax.x, rd.x > 0.0) - p.x) * inv.x;
        let tz = (select(mmin.y, mmax.y, rd.z > 0.0) - p.z) * inv.y;
        stp = min(max(min(tx, tz), 0.0) + 0.01, max((p.y - mY) * descend, 0.02));
        overStep = 0.0; prevD = 0.0; allowJump = true;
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
          // Above this column's tallest building: take full column leap (or larger jump-map leap if bigger)
          stp = min(tExit, max((p.y - cY) * descend, 0.02));
          if (allowJump) {
            let jSafe = sampleJumpSafe(p);
            let jGlowOk = isLvl || !stepGlow || jSafe > 0.78;
            if (jSafe > stp && jGlowOk) { stp = jSafe; }
          }
          overStep = 0.0; prevD = 0.0; allowJump = true;
          lastId = -2; lastD = 1e9;
        } else {
          var didJump = false;
          if (allowJump) {
            let jSafe = sampleJumpSafe(p);
            let jGlowOk = isLvl || !stepGlow || jSafe > 0.78;
            if (jSafe > jThresh && jGlowOk && (overStep == 0.0 || jSafe + prevD >= overStep)) {
              stp = jSafe;
              overStep = 0.0; prevD = 0.0;
              lastId = -2; lastD = 1e9;
              didJump = true;
            } else if (jSafe <= jThresh) {
              allowJump = false;
            }
          }
          if (!didJump) {
            let bnd = max(floor(p.y * INV_BAND), 0.0);
            if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) * invY + 0.01); }
            else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) * invY + 0.01); }
            let br = bandRange(ci, p.y);
            if ((br.y & 0xFFFFu) == 0u) {
              stp = tExit; overStep = 0.0; prevD = 0.0; allowJump = true; lastId = -2; lastD = 1e9;
            } else {
              let m = mapBand(p, br, stepGlow);
              if (overStep > 0.0 && m.d + prevD < overStep) {
                t = t - overStep + prevD;
                overStep = 0.0;
                prevD = 0.0;
                continue;
              }
              if (m.d < eps) { h.t = t; h.id = m.id; h.steps = f32(i); h.pureBand = m.pure; return h; }
              let inDyn = hasDyn && t >= dynTMin - 0.25 && t <= dynTMax + 0.25;
              let pureStatic = !inDyn && !gCrater;
              let candOver = m.d * select(select(1.42, 1.55, (br.y & 0x10000u) == 0u), select(1.48, 1.65, (br.y & 0x10000u) == 0u), isLvl);
              if (pureStatic && m.d > eps * 4.0 && candOver < tExit - 0.02 && t + candOver < tEnd) {
                stp = candOver;
                overStep = candOver;
                prevD = m.d;
              } else {
                stp = min(m.d, tExit);
                overStep = 0.0;
                prevD = 0.0;
              }
              if (stepGlow && m.nid >= 0) {
                let md = mats[m.nid].d;
                h.glow += md.rgb * md.w * exp(-max(m.nd, 0.0) * 1.4) * min(min(min(m.d, tExit), dp), 2.0);
              }
              lastId = m.id; lastD = m.d;
            }
          }
        }
      }
    } else {
      if (!hasDyn && !gCrater && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { t = tEnd; break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
      overStep = 0.0; prevD = 0.0;
      lastId = -2; lastD = 1e9;
    }
    let dt = min(min(stp, dp), gd);
    if (stepGlow && dynId < -99.0) {
      let ab = u32(-100.0 - dynId) * 6u;
      let ty = dynBuf[ab].w;
      if (ty > 13.5 && ty < 14.5) {
        let col = dynBuf[ab + 2u];
        let bd = max(sdSeg(p, dynBuf[ab].xyz, dynBuf[ab + 4u].xyz, dynBuf[ab + 3u].x), 0.0);
        h.glow += col.rgb * col.w * exp(-bd * 0.95) * min(dt, 2.5) * 0.42;
      } else if ((ty > 3.5 && ty < 5.5) || (ty > 8.5 && ty < 9.5) || (ty > 10.5 && ty < 12.5)) {
        let col = dynBuf[ab + 2u];
        h.glow += col.rgb * col.w * exp(-dp * 2.5) * min(dt, 1.0) * 0.6;
      }
    }
    t += dt;
  }
  h.steps = f32(i);
  if (!gCrater && t >= tG && tG < tLim) { h.t = tG; h.id = -1; return h; }
  if (gCrater && t >= tFloor && tFloor < tLim) { h.t = tFloor; h.id = -4; return h; }
  if (useShell && (t >= tShell - shellSnap || i >= maxSteps)) { h.t = tShell; h.id = shellId; h.pureBand = true; return h; }
  if (i >= maxSteps && lastId >= 0 && lastD < 0.5) { h.t = t; h.id = lastId; }
  return h;
}

struct GeomOut {
  @location(0) hit0: vec2f,        // rg32float (8B/px): ((id+1024)*4+flags | steps, holoId | evals)
  @location(1) hit1: vec4f,        // rgba16float (8B/px): (glow.rgb, holoT)
  @builtin(frag_depth) depth: f32, // depth32float: hitUse.t / 1200.0 (1.0 = sky/shroud)
};

@fragment fn fsGeom(vin: VSOut) -> GeomOut {
  let uv = vec2f(vin.ndc.x * 0.5 + 0.5, 0.5 - vin.ndc.y * 0.5);
  let sv = splitView(uv);
  var o: GeomOut;
  o.hit0 = vec2f(4088.0, -1.0); // id=-2 -> (1022)*4 + 0 = 4088.0, holoId=-1.0
  o.hit1 = vec4f(0.0, 0.0, 0.0, -1.0);
  o.depth = 1.0;

  if (!sv.isActive) { return o; }

  let ro = sv.ro;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * sv.asp + u.camUp.xyz * sv.ndc.y * tf);

  // Pre-march Fog of War early exit: shrouded unexplored pixels skip prepass, march, lighting & post completely!
  if (u.misc.w < 0.5 && fowRayShrouded(ro, rd)) { return o; }

  // Conservative 2x2 corner min read from quarter-res depth pre-pass (only when pre-pass active)
  let px = vec2i(vin.pos.xy);
  var tStart = primaryStart(ro, rd);
  if (u.splitMeta.w > 0.5) {
    let pd = vec2i(textureDimensions(prepassDepth));
    let fd = vec2f(max(u.res.xy, vec2f(1.0)));
    let qMin = clamp(vec2i(ceil((sv.uvMin * fd - vec2f(2.5)) * 0.25)), vec2i(0), pd - vec2i(1));
    let qMaxRaw = select(vec2i(floor((sv.uvMax * fd - vec2f(2.501)) * 0.25)), pd - vec2i(1), sv.uvMax >= vec2f(0.999));
    let qMax = clamp(qMaxRaw, qMin, pd - vec2i(1));
    let qb = clamp((px - vec2i(2)) / 4, qMin, qMax);
    let q00 = textureLoad(prepassDepth, qb, 0).x;
    let q10 = textureLoad(prepassDepth, min(qb + vec2i(1, 0), qMax), 0).x;
    let q01 = textureLoad(prepassDepth, min(qb + vec2i(0, 1), qMax), 0).x;
    let q11 = textureLoad(prepassDepth, min(qb + vec2i(1, 1), qMax), 0).x;
    let tPre = min(min(q00, q10), min(q01, q11));
    tStart = max(tStart, tPre);
  }

  // Optional rasterized proxy shell depth/primId early termination (disabled during dynamic craters or when shellTex is 1x1 dummy)
  var tShell = 1200.0;
  var shellId = -2;
  let shDim = vec2i(textureDimensions(shellTex));
  if (u.deform.x < 0.5 && shDim.x > 1) {
    let sh = textureLoad(shellTex, min(px, shDim - vec2i(1)), 0);
    if (sh.x < 1199.0 && sh.y >= 0.0) {
      tShell = sh.x;
      shellId = i32(round(sh.y));
    }
  }

  let primaryMaxSteps = select(min(i32(u.misc.y), 400), min(i32(u.misc.y), 116), u.city.x < 0.0);
  var hit = march(ro, rd, tStart, 1200.0, primaryMaxSteps, true, true, tShell, shellId);

  if (u.misc.w > 0.5) {
    o.hit0 = vec2f(hit.steps, evals);
    o.hit1 = vec4f(0.0, 0.0, 0.0, -1.0);
    o.depth = select(clamp(hit.t / 1200.0, 0.0, 0.99999), 1.0, hit.id == -2);
    return o;
  }

  // True translucent hologram pass-through: when primary ray hits mat==7, record holo hit
  // and march cleanly through it so fsShade can composite over the real scene behind!
  var hitUse = hit;
  var holoId = -1;
  var holoT = -1.0;
  if (hit.id >= 0 && primMat(prims[hit.id]) == 7u) {
    holoId = hit.id;
    holoT = hit.t;
    skipPrimId = hit.id;
    hitUse = march(ro, rd, hit.t + 0.04, 650.0, 52, false, false, 1200.0, -2);
    skipPrimId = -1;
  }

  // In Descent dungeons (u.city.x < 0), id == -1 is empty void outside room slabs,
  // and unexplored Fog-of-War tiles (fow.y < 0.015) early-exit as shroud:
  // skip normal, AO, lights, shadows, reflections & GI completely!
  if (u.city.x < 0.0 && hitUse.id == -1) { hitUse.id = -2; }
  if (u.city.x < 0.0 && hitUse.id != -2) {
    if (fowExploredAt((ro + rd * hitUse.t).xz) < 0.015) {
      hitUse.id = -2;
      hit.glow = vec3f(0.0);
    }
  }

  var hasSolidCand = pRayMask != 0u;
  if (!hasSolidCand) {
    for (var ck = 0u; ck < candN; ck++) {
      if (actorBound(cand[ck]).w > 0.0) { hasSolidCand = true; break; }
    }
  }
  let hitFlags = select(0, 1, hitUse.pureBand) + select(0, 2, hasSolidCand);
  o.hit0 = vec2f(f32((hitUse.id + 1024) * 4 + hitFlags), select(-1.0, f32(holoId), holoId >= 0));
  o.hit1 = vec4f(min(finite3(hit.glow), vec3f(60000.0)), holoT);
  o.depth = select(clamp(hitUse.t / 1200.0, 0.0, 0.99999), 1.0, hitUse.id == -2);
  return o;
}

@fragment fn fsPick(vin: VSOut) -> @location(0) vec4f {
  let ro = u.camPos.xyz;
  let tf = u.camFwd.w;
  let nd = u.pick.xy;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * nd.x * tf * u.camRight.w + u.camUp.xyz * nd.y * tf);
  let h = march(ro, rd, primaryStart(ro, rd), 1200.0, i32(u.misc.y), false, true, 1200.0, -2);
  if (h.id == -2) { return vec4f(-1.0, 0.0, 0.0, 0.0); }
  var n = vec3f(0.0, 1.0, 0.0);
  if (h.id >= 0) { n = calcNormalStatic(ro + rd * h.t, h.t); }
  return vec4f(h.t, n);
}
`;

// ------------------------------------------------------------------ Module 1b: Primary Surface Shading & Lighting (NO march() loop)
const SHADE_WGSL = /* wgsl */ `
@group(1) @binding(0) var gHit0: texture_2d<f32>;  // rg32float: ((id+1024)*4+flags | steps, holoId | evals)
@group(1) @binding(1) var gHit1: texture_2d<f32>;  // rgba16float: (glow.rgb, holoT)
@group(1) @binding(2) var gDepth: texture_depth_2d; // depth32float: hitT / 1200.0 (1.0 = sky/shroud)

fn calcAO(p: vec3f, n: vec3f, t: f32, doDyn: bool) -> f32 {
  if (t >= 65.0) { return 1.0; }
  let p0 = p + n * 0.16;
  var d0 = mapStaticGround(p0);
  if (doDyn) { d0 = min(d0, dynPointAO(p0)); }
  var occ = (0.16 - d0) * 1.15;
  occ += (0.85 - mapStaticGround(p + n * 0.85)) * 0.62;
  let ao = clamp(1.0 - 0.56 * occ, 0.0, 1.0);
  if (t > 45.0) { return mix(ao, 1.0, smoothstep(45.0, 65.0, t)); }
  return ao;
}

fn puddleRipples(xz: vec2f, tm: f32) -> vec2f {
  var g = vec2f(0.0);
  for (var k = 0; k < 2; k++) {
    let fk = f32(k);
    let p = xz * (1.55 + fk * 0.55) + vec2f(fk * 13.7, fk * 7.3);
    let ci = floor(p);
    let f = fract(p);
    let rnd = hash22(ci + vec2f(fk * 31.1, 0.0));
    let ph = fract(tm * (0.85 + 0.30 * rnd.x) + rnd.y);
    let ctr = vec2f(0.28) + rnd * 0.44;
    let d = f - ctr;
    let dist = length(d);
    let rad = ph * 0.38;
    let dr = dist - rad;
    let env = exp(-dr * dr * 115.0) * (1.0 - ph) * smoothstep(0.0, 0.08, ph) * (1.0 - smoothstep(0.28, 0.48, dist));
    g += (d / max(dist, 0.004)) * (cos(dr * 46.0) * env);
  }
  return g;
}

fn seamSlope1D(f: f32, w: f32) -> f32 {
  if (f < w) { return -1.0; }
  if (f > 1.0 - w) { return 1.0; }
  return 0.0;
}

fn groundNormal(p: vec3f, t: f32) -> vec3f {
  if (u.city.x < 0.0 || t >= 68.0) { return vec3f(0.0, 1.0, 0.0); }
  let bf = 1.0 - smoothstep(22.0, 68.0, t);
  let P = u.city.x; let st = u.city.y; let sw = u.city.z;
  let lp = p.xz - P * floor(p.xz / P);
  let dx = min(lp.x, P - lp.x);
  let dz = min(lp.y, P - lp.y);
  let inRoad = dx < st * 0.5 || dz < st * 0.5;
  let inWalk = !inRoad && (dx < st * 0.5 + sw || dz < st * 0.5 + sw);
  var puddle = 0.0;
  if (u.city.w > 0.001) { puddle = smoothstep(0.42, 0.62, fbm2(p.xz * 0.07)); }
  let dry = 1.0 - puddle * 0.92 * clamp(u.city.w, 0.0, 1.0);
  var g = vec2f(0.0);
  if (inRoad) {
    let g1 = noise2Grad(p.xz * 14.0).yz;
    let g2 = noise2Grad(p.xz * 2.8).yz;
    g += (g1 * 0.038 + g2 * 0.022) * dry;
  } else if (inWalk) {
    let sf = fract(p.xz * 0.75);
    let sj = vec2f(seamSlope1D(sf.x, 0.042), seamSlope1D(sf.y, 0.042));
    let g1 = noise2Grad(p.xz * 11.0).yz;
    g += (sj * 0.075 + g1 * 0.026) * dry;
    let curbD = min(dx, dz) - st * 0.5;
    if (curbD < 0.08) {
      let cs = (1.0 - curbD / 0.08) * 0.16;
      if (dx < dz) { g.x += select(cs, -cs, lp.x < P * 0.5); }
      else { g.y += select(cs, -cs, lp.y < P * 0.5); }
    }
  } else {
    let g1 = noise2Grad(p.xz * 9.0).yz;
    g += g1 * 0.024 * dry;
  }
  if (puddle > 0.04 && u.city.w > 0.05) {
    let breeze = (vec2f(noise2(p.xz * 1.7 + vec2f(time() * 0.55, 0.0)), noise2(p.xz * 1.7 + vec2f(5.2, time() * 0.45))) - 0.5) * 0.012;
    g += breeze * puddle;
    if (u.misc.z > 0.5 && t < 30.0) {
      let rf = 1.0 - smoothstep(10.0, 30.0, t);
      g += puddleRipples(p.xz, time()) * puddle * u.city.w * rf * 0.095;
    }
  }
  g *= bf;
  return normalize(vec3f(g.x, 1.0, g.y));
}

fn floorBump(xz: vec2f, pat: i32, wet: f32, t: f32) -> vec2f {
  if (t >= 34.0) { return vec2f(0.0); }
  let bf = 1.0 - smoothstep(12.0, 34.0, t);
  let pud = floorPuddle(xz, wet);
  let dry = 1.0 - pud * 0.94;
  var g = vec2f(0.0);
  if (pat == 0) {
    let tf = fract(xz / 1.5);
    let sj = vec2f(seamSlope1D(tf.x, 0.048), seamSlope1D(tf.y, 0.048));
    g = sj * 0.095 + noise2Grad(xz * 9.5).yz * 0.026;
  } else if (pat == 1) {
    let gf = fract(xz * 3.0);
    let ox = select(0.0, select(1.0, -1.0, gf.x > 0.88), gf.x > 0.72);
    let oy = select(0.0, select(1.0, -1.0, gf.y > 0.88), gf.y > 0.72);
    let m3 = fract(xz / 3.0);
    let bm = vec2f(seamSlope1D(m3.x, 0.052), seamSlope1D(m3.y, 0.052));
    g = vec2f(ox, oy) * 0.075 - bm * 0.085;
  } else if (pat == 2) {
    let tf = fract(xz / 3.0);
    let sj = vec2f(seamSlope1D(tf.x, 0.028), seamSlope1D(tf.y, 0.028));
    let tr = diamondTread(xz);
    g = sj * 0.085 + tr.yz * 0.14 + noise2Grad(xz * 12.0).yz * 0.015;
  } else if (pat == 3) {
    let tf = fract(xz / 3.0);
    let sj = vec2f(seamSlope1D(tf.x, 0.020), seamSlope1D(tf.y, 0.020));
    g = sj * 0.045 + noise2Grad(vec2f(xz.x * 16.0, xz.y * 4.0)).yz * 0.008;
  } else if (pat == 4) {
    let hx = hexInfo(xz / 1.15);
    let bevelSlope = smoothstep(0.41, 0.48, hx.z) * (1.0 - smoothstep(0.48, 0.50, hx.z));
    let dir = hx.xy / max(length(hx.xy), 0.005);
    g = dir * bevelSlope * 0.11 + noise2Grad(xz * 8.0).yz * 0.016;
  } else if (pat == 5) {
    let cb = cobbleInfo(xz);
    // Cobblestone pillow dome curvature + fine stone grain
    g = cb.xy * (0.28 * cb.z) + noise2Grad(xz * 11.0).yz * 0.024;
  } else if (pat == 6) {
    let tf = fract(xz / 2.0);
    let sj = vec2f(seamSlope1D(tf.x, 0.026), seamSlope1D(tf.y, 0.026));
    g = sj * 0.065 + noise2Grad(xz * 5.0).yz * 0.010;
  } else {
    // 7: alley - cracked patch seams + coarse weathered back-alley asphalt aggregate
    let pf = fract(xz * 0.38);
    let sj = vec2f(seamSlope1D(pf.x, 0.026), seamSlope1D(pf.y, 0.026));
    g = sj * 0.075 + noise2Grad(xz * 9.5).yz * 0.038 + noise2Grad(xz * 22.0).yz * 0.020;
  }
  return clamp(g * dry * bf, vec2f(-0.32), vec2f(0.32));
}

fn applyPrimBump(p: vec3f, id: i32, t: f32, n: ptr<function, vec3f>) {
  if (t >= 34.0) { return; }
  let pr = prims[id];
  let mid = i32(primMat(pr));
  let n0 = *n;
  if (mid == 9) {
    if (abs(n0.y) >= 0.5) {
      let mt = mats[id];
      let gb = floorBump(p.xz, i32(mt.e.y + 0.5), mt.e.x, t);
      *n = normalize(vec3f(n0.x + gb.x, n0.y, n0.z + gb.y));
    }
    return;
  }
  if (t >= 32.0) { return; }
  let bf = 1.0 - smoothstep(12.0, 32.0, t);
  if (mid == 2 || mid == 4) {
    // Subtle rooftop gravel/membrane micro-bump (softened inside puddles)
    if (abs(n0.y) >= 0.5) {
      let rpud = select(0.0, smoothstep(0.50, 0.68, fbm2_2(p.xz * 0.14 + vec2f(9.2, 4.4))) * u.city.w, u.city.w > 0.001);
      let dry = 1.0 - rpud * 0.94;
      let g = noise2Grad(p.xz * 12.0).yz * 0.030 * dry * bf;
      *n = normalize(vec3f(n0.x + g.x, n0.y, n0.z + g.y));
    }
    return;
  }
  if (mid != 0 && mid != 1) { return; }
  let side = abs(n0.y) < 0.5;
  let tp = primType(pr);
  var T = vec3f(1.0, 0.0, 0.0);
  var B = vec3f(0.0, 0.0, 1.0);
  if (side) {
    T = normalize(vec3f(-n0.z, 0.0, n0.x) + vec3f(1e-4, 0.0, 0.0));
    if (tp != 1u && tp != 6u) {
      let nl = dirToLocal(n0, pr);
      var lt = vec3f(1.0, 0.0, 0.0);
      if (abs(nl.x) > abs(nl.z)) { lt = vec3f(0.0, 0.0, 1.0); }
      T = dirToWorld(lt, pr);
    }
    B = vec3f(0.0, 1.0, 0.0);
  }
  let wu = select(p.x, dot(p, T), side);
  let wv = select(p.z, p.y, side);
  var g = vec2f(0.0);
  if (mid == 0) {
    // Concrete: horizontal formwork board groove + tie-rod dimple + aggregate
    let bv = seamSlope1D(fract(wv * 1.65), 0.06);
    let tu = fract(wu * 0.833) - 0.5;
    let tv = fract(wv * 1.65) - 0.5;
    let td = vec2f(tu * 1.2, tv * 0.6);
    let tlen = length(td);
    let dimp = select(vec2f(0.0), (td / max(tlen, 0.005)) * 0.09, tlen < 0.065 && tlen > 0.015);
    g = vec2f(0.0, bv * 0.085) + dimp + noise2Grad(vec2f(wu, wv) * 11.0).yz * 0.032;
  } else {
    let mt = mats[id];
    let pat = i32(mt.e.y + 0.5) - 10;
    if (pat == 1) {
      // Corrugated ribs: exact sinusoidal slope
      g = vec2f(cos(wu * 18.85) * 0.19, seamSlope1D(fract(wv * 0.42), 0.045) * 0.06);
    } else if (pat == 2) {
      // Hazard: subtle paint-chip edge + grain
      g = noise2Grad(vec2f(wu, wv) * 5.0).yz * 0.045;
    } else if (pat == 3) {
      // Rust: corroded multi-scale pitting
      g = noise2Grad(vec2f(wu, wv) * 3.8).yz * 0.065 + noise2Grad(vec2f(wu, wv) * 14.0).yz * 0.040;
    } else if (pat == 4) {
      // Ceramic: crisp tile grout bevel
      let row = floor(wv * 3.0);
      let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
      let tx = fract(wu * 1.5 + stag);
      let ty = fract(wv * 3.0);
      g = vec2f(seamSlope1D(tx, 0.055), seamSlope1D(ty, 0.085)) * 0.09;
    } else if (pat == 5) {
      // Ribbed Gothic stone: concave vertical flutes + stepped molding ledges
      let s = sin(wu * 7.854);
      let c = cos(wu * 7.854);
      let bandF = fract(wv * 0.667);
      let inMold = bandF < 0.15;
      let fluteSlope = select(c * select(-1.0, 1.0, s >= 0.0) * 0.16, 0.0, inMold);
      let ledge = select(0.0, -0.14, bandF > 0.11 && bandF < 0.16) + select(0.0, 0.12, bandF < 0.04);
      g = vec2f(fluteSlope, ledge) + noise2Grad(vec2f(wu, wv) * 9.0).yz * 0.022;
    } else if (pat == 6) {
      // Circuit: recessed server panel seam + fine PCB trace edge
      let pu = fract(vec2f(wu, wv) * 0.667);
      g = vec2f(seamSlope1D(pu.x, 0.032), seamSlope1D(pu.y, 0.032)) * 0.08 + noise2Grad(vec2f(wu, wv) * 14.0).yz * 0.014;
    } else if (pat == 7) {
      // Brick: mortar joint step + rough masonry grain
      let row = floor(wv * 4.2);
      let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
      let bx = fract(wu * 2.1 + stag);
      let by = fract(wv * 4.2);
      g = vec2f(seamSlope1D(bx, 0.065), seamSlope1D(by, 0.11)) * 0.115 + noise2Grad(vec2f(wu, wv) * 13.0).yz * 0.034;
    } else if (pat == 8) {
      // Graffiti cinderblock: mortar joints + coarse spalled concrete
      let row = floor(wv * 2.8);
      let stag = 0.5 * (row - 2.0 * floor(row * 0.5));
      let bx = fract(wu * 1.4 + stag);
      let by = fract(wv * 2.8);
      g = vec2f(seamSlope1D(bx, 0.052), seamSlope1D(by, 0.09)) * 0.11 + noise2Grad(vec2f(wu, wv) * 11.5).yz * 0.036;
    } else if (pat == 9) {
      // Shanty: mismatched corrugated tin ribs + overlapping sheet seams
      let su = vec2f(wu * 0.58, wv * 0.72);
      let sf = fract(su);
      let sh = hash21(floor(su));
      let ribG = select(vec2f(cos(wu * 22.0) * 0.17, 0.0), vec2f(0.0, cos(wv * 22.0) * 0.17), sh > 0.62);
      g = ribG + vec2f(seamSlope1D(sf.x, 0.042), seamSlope1D(sf.y, 0.042)) * 0.095 + noise2Grad(vec2f(wu, wv) * 9.0).yz * 0.025;
    } else {
      // Panels: armor seam bevel + corner rivets + brushed grain
      let pu = fract(vec2f(wu, wv) * 0.5);
      let pc = pu - vec2f(0.5);
      let rv = abs(pc) - vec2f(0.415);
      let rlen = length(rv);
      let rSlope = select(vec2f(0.0), (rv / max(rlen, 0.005)) * vec2f(select(-1.0, 1.0, pc.x >= 0.0), select(-1.0, 1.0, pc.y >= 0.0)) * 0.11, rlen < 0.036 && rlen > 0.008);
      g = vec2f(seamSlope1D(pu.x, 0.036), seamSlope1D(pu.y, 0.036)) * 0.085 + rSlope + noise2Grad(vec2f(wu * 2.5, wv * 18.0)).yz * 0.015;
    }
  }
  g = clamp(g * bf, vec2f(-0.28), vec2f(0.28));
  *n = normalize(n0 + T * g.x + B * g.y);
}

fn surfaceAt(p: vec3f, rd: vec3f, id: i32, t: f32, pureBand: bool, n: ptr<function, vec3f>) -> Surf {
  if (id == -1) {
    *n = groundNormal(p, t);
    var s = groundSurf(p);
    if (u.deform.x > 0.5 && u.city.x >= 0.0) { craterShade(p, &s); }
    return s;
  }
  if (id == -4) {
    *n = calcNormalFor(p, t, -4);
    var s = groundSurf(p);
    craterShade(p, &s);
    return s;
  }
  if (id >= 0) {
    let pr = prims[id];
    var noCrater = true;
    if (u.deform.x > 0.5) {
      let cm = gridMask(CRGRID_V4, u.crGrid, p.xz);
      noCrater = (cm.x | cm.y) == 0u;
    }
    if (pureBand && primType(pr) <= 4u && noCrater) {
      *n = primNormalExact(p, pr);
    } else {
      *n = calcNormalFor(p, t, id);
    }
    var s = primSurf(p, *n, id);
    if (!noCrater) { craterShade(p, &s); }
    applyPrimBump(p, id, t, n);
    return s;
  }
  *n = calcNormalFor(p, t, id);
  let pIdx = playerIdxFromId(id);
  if (pIdx >= 0) { return playerSurf(p, *n, pIdx); }
  return actorSurf(p, *n, u32(-100 - id));
}

fn heat(v: f32) -> vec3f {
  return clamp(vec3f(v * 3.0 - 1.5, 1.5 - abs(v * 3.0 - 1.5), 1.5 - v * 3.0), vec3f(0.0), vec3f(1.0));
}

struct FSOut {
  @location(0) direct: vec4f,      // g[0] (rg11b10ufloat/rgba16float): .rgb = finite3(col), .a = 1.0
  @location(1) diff: vec4f,        // g[1] (rg11b10ufloat/rgba16float): .rgb = finite3(E), .a = 1.0
  @location(2) spec: vec4f,        // g[2] (rgba8unorm): .rgb = clamp(F, 0..1), .a = clamp(T, 0..1)
  @location(3) alb: vec4f,         // g[3] (rgba8unorm): .rgb = clamp(sqrt(P.diff), 0..1), .a = 1.0
  @location(4) normRgh: vec4f,     // g[4] (rgb10a2unorm): .rg = octEncode(n)*0.5+0.5, .b = rough, .a = dyn
};

// R3V Ray-Voxel Volumetric Fog Integration using Simpson's 3/8 Rule (4 or 7 trilinear taps, zero noise!)
fn integrateFogVol(ro: vec3f, rd: vec3f, primaryT: f32) -> vec3f {
  if (u.fogInv.w < 0.5) { return vec3f(0.0); }
  let isLvl = u.city.x < 0.0;
  let day = u.camUp.w;
  let fogGain = clamp(u.res.z * select(42.0, 26.0, isLvl), 0.04, 0.55) * (1.0 - day * 0.72);
  if (fogGain < 0.005) { return vec3f(0.0); }

  let bmin = u.fogMin.xyz;
  let bmax = bmin + 1.0 / max(u.fogInv.xyz, vec3f(1e-6));
  let ird = 1.0 / select(rd, vec3f(1e-6), abs(rd) < vec3f(1e-6));
  let ta = (bmin - ro) * ird;
  let tb = (bmax - ro) * ird;
  let tn = min(ta, tb);
  let tf = max(ta, tb);
  let t0 = max(max(max(tn.x, tn.y), tn.z), 0.4);
  let t1 = min(min(min(tf.x, tf.y), tf.z), min(primaryT, select(135.0, 56.0, isLvl)));
  let span = t1 - t0;
  if (span < 0.35) { return vec3f(0.0); }

  let fd = u.res.z * 0.75;
  var acc = vec3f(0.0);
  if (span < 16.0) {
    // 1 Simpson 3/8 composite interval (4 taps: weights 1, 3, 3, 1 * 3*dt/8)
    let dt = span * 0.33333334;
    let wts = array<f32, 4>(1.0, 3.0, 3.0, 1.0);
    for (var i = 0; i < 4; i++) {
      let t = t0 + f32(i) * dt;
      let p = ro + rd * t;
      let fv = sampleFogVol(p);
      var vis = 1.0;
      if (isLvl) { vis = smoothstep(0.02, 0.45, fowExploredAt(p.xz)); }
      acc += fv.rgb * (fv.a * vis * exp(-t * fd) * wts[i]);
    }
    acc *= (3.0 * dt * 0.125);
  } else {
    // 2 Simpson 3/8 composite intervals (7 taps: weights 1, 3, 3, 2, 3, 3, 1 * 3*dt/8)
    let dt = span * 0.16666667;
    let wts = array<f32, 7>(1.0, 3.0, 3.0, 2.0, 3.0, 3.0, 1.0);
    for (var i = 0; i < 7; i++) {
      let t = t0 + f32(i) * dt;
      let p = ro + rd * t;
      let fv = sampleFogVol(p);
      var vis = 1.0;
      if (isLvl) { vis = smoothstep(0.02, 0.45, fowExploredAt(p.xz)); }
      acc += fv.rgb * (fv.a * vis * exp(-t * fd) * wts[i]);
    }
    acc *= (3.0 * dt * 0.125);
  }
  return acc * fogGain * select(0.024, 0.056, isLvl);
}

// Fast odd-symmetric Abramowitz-Stegun erf(z) approximation (max error < 5e-4)
fn erfApprox(z: f32) -> f32 {
  let a = abs(z);
  let t = 1.0 / (1.0 + 0.3275911 * a);
  let y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-a * a);
  return select(-y, y, z >= 0.0);
}

// Mykhailo Moroz R3V analytical single-scatter difference integral: int (1/h - K(h)) dx
fn r3vScatterF0(x: f32, d: f32, R: f32) -> f32 {
  let invR = 1.0 / R;
  let xr = x * invR;
  let e = (d * invR) * (d * invR);
  let y = xr * xr;
  let poly = 3.75 - 5.0 * (e + y * 0.33333334) + 2.25 * (e * e + 0.6666667 * e * y + 0.2 * y * y);
  return asinh(x / max(d, 1e-4)) - xr * poly;
}

// R3V Ray-Ray Analytical Volumetric Beams:
//   - Exact ray-vs-beam-cylinder/slab interval [tMin, tMax] clipped to [0, primaryT] (zero grazing/zenith arcing!)
//   - Cylindrical beams (lasers/weapons): exact Moroz R3V Gaussian erf core + (1/h - K(h)) arsinh scatter
//   - Conical beams (searchlights/headlights/floodlights): Simpson's 3/8 integral over exact ray-cone span
//     with smooth inverse-square axial fade reaching zero cleanly before the far end (no hard endcaps!).
fn evalVolBeams(ro: vec3f, rd: vec3f, primaryT: f32) -> vec3f {
  let vbMeta = dynBuf[VBEAM_META_V4];
  let nBeams = u32(max(vbMeta.x, 0.0));
  if (nBeams == 0u || vbMeta.y <= 0.001) { return vec3f(0.0); }
  let isLvl = u.city.x < 0.0;
  let dayFade = 1.0 - u.camUp.w * 0.72;
  let fd = u.res.z * 0.65;
  var total = vec3f(0.0);

  for (var bi = 0u; bi < nBeams; bi++) {
    let base = VBEAM_DATA_V4 + bi * 3u;
    let b0 = dynBuf[base];      // A.xyz, w0
    let b1 = dynBuf[base + 1u]; // B.xyz, w1
    let b2 = dynBuf[base + 2u]; // color*power.rgb, scatter
    let ab = b1.xyz - b0.xyz;
    let L = length(ab);
    if (L < 0.05) { continue; }
    let w0 = max(b0.w, 0.02);
    let w1 = max(b1.w, 0.02);
    let wMax = max(w0, w1);
    let isCone = w1 > w0 * 1.08;
    let R = select(max(wMax * 4.8, b2.w * 3.8), max(wMax * 2.8, b2.w * 3.2), isCone);

    // Quick bounding-sphere cull around beam midpoint
    let mid = 0.5 * (b0.xyz + b1.xyz);
    let oc = ro - mid;
    let bm = dot(oc, rd);
    let boundR = 0.5 * L + R;
    if (-bm + boundR < 0.0 || -bm - boundR > primaryT) { continue; }
    if (dot(oc, oc) - bm * bm > boundR * boundR) { continue; }

    // Decompose ray into axial coordinate u(t) = u0 + ud*t and perpendicular vector pPerp(t) = p0 + dp*t
    let uDir = ab / L;
    let wVec = ro - b0.xyz;
    let u0 = dot(wVec, uDir);
    let ud = dot(rd, uDir);
    let p0 = wVec - uDir * u0;
    let dp = rd - uDir * ud;

    // 1. Exact axial slab intersection: u(t) in [0, L]
    var tMin = 0.05;
    var tMax = primaryT;
    if (abs(ud) > 1e-5) {
      let invUd = 1.0 / ud;
      let ta = -u0 * invUd;
      let tb = (L - u0) * invUd;
      tMin = max(tMin, min(ta, tb));
      tMax = min(tMax, max(ta, tb));
    } else if (u0 < 0.0 || u0 > L) {
      continue;
    }
    if (tMax <= tMin) { continue; }

    if (!isCone) {
      // 2a. Exact radial outer-cylinder intersection: |p0 + dp*t| <= R
      let qa = dot(dp, dp);
      let qb = dot(p0, dp);
      let qc = dot(p0, p0) - R * R;
      if (qa > 1e-6) {
        let disc = qb * qb - qa * qc;
        if (disc <= 0.0) { continue; }
        let sq = sqrt(disc);
        let invQa = 1.0 / qa;
        tMin = max(tMin, (-qb - sq) * invQa);
        tMax = min(tMax, (-qb + sq) * invQa);
      } else if (qc >= 0.0) {
        continue;
      }
      if (tMax <= tMin) { continue; }

      // Cylindrical laser / weapon beam: exact Moroz R3V Gaussian erf core + (1/h - K(h)) arsinh scatter
      let sinA = sqrt(max(qa, 1e-5));
      let tClose = clamp(-qb / max(qa, 1e-6), tMin, tMax);
      let perpVec = p0 + dp * tClose;
      let d = length(perpVec);
      let w = 0.5 * (w0 + w1);
      let x0 = (tMin - tClose) * sinA;
      let x1 = (tMax - tClose) * sinA;
      let invSqrt2W = 0.70710678 / w;
      let erfSpan = 0.5 * (erfApprox(x1 * invSqrt2W) - erfApprox(x0 * invSqrt2W));
      let core = exp(-0.5 * (d * d) / (w * w)) * (0.39894228 / (w * max(sinA, 0.25))) * max(erfSpan, 0.0);

      var scatter = 0.0;
      if (b2.w > 0.01) {
        let dEff = sqrt(d * d + w * w);
        if (dEff < R * 0.995) {
          let xMax = sqrt(max(R * R - dEff * dEff, 0.0));
          let sx0 = clamp(x0, -xMax, xMax);
          let sx1 = clamp(x1, -xMax, xMax);
          if (sx1 > sx0) {
            scatter = max(r3vScatterF0(sx1, dEff, R) - r3vScatterF0(sx0, dEff, R), 0.0) / max(sinA, 0.28);
          }
        }
      }
      let pMid = ro + rd * tClose;
      let fogTrans = exp(-tClose * fd);
      var fowVis = 1.0;
      if (isLvl) { fowVis = smoothstep(0.02, 0.45, fowExploredAt(pMid.xz)); }
      total += b2.rgb * ((core + scatter * b2.w * 0.14) * fogTrans * fowVis);
    } else {
      // 2b. Strictly positive-definite bounding cylinder (qa = dot(dp, dp) >= 0 ALWAYS:
      // zero double-cone nappes, zero qa<0 circle artifacts, zero branch discontinuities at any angle!)
      let R0 = w0 * 2.8;
      let R1 = w1 * 2.8;
      let kSlope = (R1 - R0) / L;
      let qa = dot(dp, dp);
      let qb = dot(p0, dp);
      let p0sq = dot(p0, p0);
      let qc = p0sq - R1 * R1;
      if (qa > 1e-6) {
        let disc = qb * qb - qa * qc;
        if (disc <= 0.0) { continue; }
        let sq = sqrt(disc);
        let invQa = 1.0 / qa;
        tMin = max(tMin, (-qb - sq) * invQa);
        tMax = min(tMax, (-qb + sq) * invQa);
        if (tMax <= tMin) { continue; }
        // Tighten radial bounds to local cone radius at closest approach for transverse rays
        // (keeps Simpson taps tightly packed even near the narrow emitter w0!)
        if (qa > 0.03) {
          let tClose = clamp(-qb * invQa, tMin, tMax);
          let uClose = clamp(u0 + ud * tClose, 0.0, L);
          let rBase = clamp((R0 + kSlope * uClose) * 1.5, R0 * 1.4, R1);
          let rTight = mix(R1, rBase, smoothstep(0.03, 0.14, qa));
          let discT = qb * qb - qa * (p0sq - rTight * rTight);
          if (discT <= 0.0) { continue; }
          let sqT = sqrt(discT);
          tMin = max(tMin, (-qb - sqT) * invQa);
          tMax = min(tMax, (-qb + sqT) * invQa);
        }
      } else if (qc >= 0.0) {
        continue;
      }
      if (tMax <= tMin) { continue; }

      // Conical searchlight / headlight / floodlight: Simpson's 3/8 integral over [tMin, tMax]
      // Smoothly vanishes to exact 0 at u=L and r=2.8*w(u) (zero endcaps, zero circles, zero arcs!)
      let span = tMax - tMin;
      var coneSum = 0.0;
      if (span < 14.0) {
        let dt = span * 0.33333334;
        let wts = array<f32, 4>(1.0, 3.0, 3.0, 1.0);
        for (var si = 0; si < 4; si++) {
          let t = tMin + f32(si) * dt;
          let uFrac = clamp((u0 + ud * t) / L, 0.0, 1.0);
          let w = mix(w0, w1, uFrac);
          let rLoc = w * 2.8;
          let r2 = dot(p0 + dp * t, p0 + dp * t);
          let env = max(1.0 - r2 / (rLoc * rLoc), 0.0);
          if (env <= 0.0) { continue; }
          let gCore = exp(-0.5 * r2 / (w * w)) * (0.39894228 / w) * env;
          let gHalo = (b2.w * 0.075) * env * env / sqrt(r2 + w * w * 2.0);
          let endFade = 1.0 - uFrac;
          let axial = smoothstep(0.0, 0.025, uFrac) * (endFade * endFade) / (0.35 + 1.8 * uFrac * uFrac);
          let pSample = ro + rd * t;
          var fowVis = 1.0;
          if (isLvl) { fowVis = smoothstep(0.02, 0.45, fowExploredAt(pSample.xz)); }
          coneSum += (gCore + gHalo) * axial * exp(-t * fd) * fowVis * wts[si];
        }
        coneSum *= (3.0 * dt * 0.125);
      } else {
        let dt = span * 0.16666667;
        let wts = array<f32, 7>(1.0, 3.0, 3.0, 2.0, 3.0, 3.0, 1.0);
        for (var si = 0; si < 7; si++) {
          let t = tMin + f32(si) * dt;
          let uFrac = clamp((u0 + ud * t) / L, 0.0, 1.0);
          let w = mix(w0, w1, uFrac);
          let rLoc = w * 2.8;
          let r2 = dot(p0 + dp * t, p0 + dp * t);
          let env = max(1.0 - r2 / (rLoc * rLoc), 0.0);
          if (env <= 0.0) { continue; }
          let gCore = exp(-0.5 * r2 / (w * w)) * (0.39894228 / w) * env;
          let gHalo = (b2.w * 0.075) * env * env / sqrt(r2 + w * w * 2.0);
          let endFade = 1.0 - uFrac;
          let axial = smoothstep(0.0, 0.025, uFrac) * (endFade * endFade) / (0.35 + 1.8 * uFrac * uFrac);
          let pSample = ro + rd * t;
          var fowVis = 1.0;
          if (isLvl) { fowVis = smoothstep(0.02, 0.45, fowExploredAt(pSample.xz)); }
          coneSum += (gCore + gHalo) * axial * exp(-t * fd) * fowVis * wts[si];
        }
        coneSum *= (3.0 * dt * 0.125);
      }
      total += b2.rgb * coneSum;
    }
  }
  return total * vbMeta.y * dayFade;
}

@fragment fn fsShade(vin: VSOut) -> FSOut {
  let uv = vec2f(vin.ndc.x * 0.5 + 0.5, 0.5 - vin.ndc.y * 0.5);
  let sv = splitView(uv);
  var o: FSOut;
  o.direct = vec4f(0.0, 0.0, 0.0, 1.0);
  o.diff = vec4f(0.0, 0.0, 0.0, 1.0);
  o.spec = vec4f(0.0, 0.0, 0.0, 1.0);
  o.alb = vec4f(0.0, 0.0, 0.0, 1.0);
  o.normRgh = vec4f(0.5, 0.5, 1.0, 0.0);

  if (!sv.isActive) {
    let g = abs(fract(sv.ndc * vec2f(8.0 * sv.asp, 8.0)) - 0.5);
    let line = 1.0 - smoothstep(0.0, 0.032, min(g.x, g.y));
    let bg = vec3f(0.015, 0.02, 0.032) + vec3f(0.006, 0.016, 0.024) * line;
    o.direct = vec4f(bg, 1.0);
    return o;
  }

  let ro = sv.ro;
  curCamPos = ro;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * sv.asp + u.camUp.xyz * sv.ndc.y * tf);

  let px = vec2i(vin.pos.xy);
  let hit0 = textureLoad(gHit0, px, 0);
  let hit1 = textureLoad(gHit1, px, 0);
  let dn = textureLoad(gDepth, px, 0);

  if (u.misc.w > 0.5) {
    var dbg: vec3f;
    if (u.misc.w < 1.5) { dbg = heat(hit0.x / u.misc.y); }
    else if (u.misc.w > 2.5) { dbg = heat(hit0.y / 600.0); }
    else {
      let dt = select(dn * 1200.0, 400.0, dn >= 0.99999);
      let pc = ro + rd * min(dt, 400.0);
      let ci = cellOf(pc);
      var cnt = 0.0;
      if (ci >= 0) { cnt = f32(bandRange(u32(ci), pc.y).y & 0xFFFFu); }
      dbg = heat(cnt / 64.0) * select(1.0, 0.4, dn >= 0.99999);
    }
    o.direct = vec4f(dbg * 0.6 / max(u.misc.x, 0.1), 1.0);
    return o;
  }

  let pk = u32(max(round(hit0.x), 0.0));
  let hitId = i32(pk >> 2u) - 1024;
  let pureBand = (pk & 1u) != 0u;
  let rayHadDyn = (pk & 2u) != 0u;
  let holoId = i32(round(hit0.y));
  let holoT = hit1.a;
  let hasHolo = holoId >= 0 && holoT >= 0.0;

  // Fast early exit for unexplored FOW shroud / sky / empty void (ONLY hitId == -2; dynamic actors/players have id <= -3!)
  if (hitId == -2 && !hasHolo && all(hit1.rgb <= vec3f(1e-5)) && u.city.x < 0.0) {
    o.direct = vec4f(finite3(fogColor(rd)), 1.0);
    return o;
  }

  let hitT = select(dn * 1200.0, 1200.0, dn >= 0.99999 || hitId == -2);
  let primaryT = select(hitT, holoT, hasHolo);

  var col: vec3f;
  var T = 1.0;
  let q = u.frame.y;
  var fow = vec2f(1.0, 1.0);
  if (u.city.x < 0.0 && hitId != -2) {
    fow = fowAt((ro + rd * hitT).xz);
  }
  if (hitId == -2) {
    col = select(sky(rd), fogColor(rd), u.city.x < 0.0);
  } else {
    let p = ro + rd * hitT;
    let isDynHit = hitId == -3 || hitId <= -5;
    var n = vec3f(0.0, 1.0, 0.0);
    let s = surfaceAt(p, rd, hitId, hitT, pureBand, &n);
    let isRayGI = q > 1.5 && q < 2.5;
    let isAnalyticGI = q > 2.5;
    var ao = 1.0;
    let aoMaxT = select(65.0, 90.0, isRayGI);
    if (hitT < aoMaxT) {
      let doDynAO = (rayHadDyn || isDynHit) && n.y > 0.4;
      if (isRayGI) {
        let p0 = p + n * 0.25;
        var d0 = mapStaticGround(p0);
        if (doDynAO) { d0 = min(d0, dynPointAO(p0)); }
        ao = clamp(0.5 + 2.2 * d0, 0.0, 1.0) * clamp(0.6 + 0.4 * mapStaticGround(p + n * 1.0), 0.0, 1.0);
        if (hitT > 65.0) { ao = mix(ao, 1.0, smoothstep(65.0, 90.0, hitT)); }
      } else {
        ao = calcAO(p, n, hitT, doDynAO);
      }
    }
    let P = pbrOf(s);
    let pRough = f32(P.r);
    let pDiff = vec3f(P.diff);
    let v = -rd;
    let nv = max(dot(n, v), 1e-3);
    let specOcc = clamp(pow(max(nv + ao, 0.0), exp2(-16.0 * pRough - 1.0)) - 1.0 + ao, 0.0, 1.0);

    let wantSpec = pRough < 0.86;
    let L = sceneLights(p, n, v, nv, P, wantSpec, isAnalyticGI, select(8u, 6u, u.city.x < 0.0));
    let D = dynLights(p, n, v, nv, P, wantSpec, isAnalyticGI, select(48u, 10u, u.city.x < 0.0));
    col = s.emit + (L.spec + D.spec) * specOcc + pDiff * D.e;

    var Eind = ambientConst(p, n) * ao;
    if (isRayGI) {
      Eind *= select(0.45, 0.65, u.city.x < 0.0);
    } else if (isAnalyticGI) {
      let fvBounce = select(vec3f(0.0), sampleFogVol(p + n * select(1.6, 0.9, u.city.x < 0.0)).rgb, u.fogInv.w > 0.5);
      Eind = (ambientConst(p, n) * select(0.72, 0.82, u.city.x < 0.0)
            + L.bounce * select(0.55, 0.48, u.city.x < 0.0)
            + D.bounce * 0.45
            + fvBounce * select(0.24, 0.34, u.city.x < 0.0)) * ao;
    }
    let E = L.e + Eind;
    let F = vec3f(envBRDF(P.f0, hf(nv), P.r)) * specOcc;

    if (hitId >= 0) {
      if (abs(mats[hitId].e.w - u.gridDim.z) < 0.5) {
        let rim = pow(1.0 - abs(dot(n, -rd)), 3.0);
        let stripes = step(0.85, fract(p.y * 0.5 - time() * 0.8));
        col += vec3f(0.1, 0.8, 1.0) * (0.06 + rim * 0.5 + stripes * 0.15);
      }
    }

    let fd = u.res.z * (0.55 + 0.45 * exp(-max(p.y, 0.0) * 0.02));
    var fogT = exp(-hitT * fd);
    var streamVis = 1.0;
    if (u.city.x >= 0.0 && u.player.w < 0.5 && u.deform.w > 1.0 && hitId >= 0) {
      let gmin = u.grid.xy;
      let gmax = gmin + u.gridDim.xy * u.grid.z;
      let edgeD = min(min(p.x - gmin.x, gmax.x - p.x), min(p.z - gmin.y, gmax.y - p.z));
      let svEdge = clamp(edgeD / u.deform.w, 0.0, 1.0);
      streamVis = svEdge * svEdge * (3.0 - 2.0 * svEdge);
      fogT *= streamVis;
    }
    var colOut = col * fogT + fogColor(rd) * (1.0 - fogT);
    var Eout = E * streamVis;
    var Fout = F * streamVis;
    var rghOut = pRough;
    if (fow.x < 0.999) {
      let edgeVis = smoothstep(0.015, 0.48, fow.y);
      let edgeSoft = edgeVis * edgeVis;
      let memScale = mix(0.24, 1.0, fow.x) * edgeVis;
      let shroud = fogColor(rd);
      colOut = mix(shroud, colOut * mix(0.18, 1.0, fow.x), edgeSoft);
      Eout = E * memScale;
      Fout = F * fow.x;
      if (fow.x < 0.08) { rghOut = 1.0; }
    }
    col = colOut;
    T = fogT * smoothstep(0.015, 0.48, fow.y);
    let on = octEncode(n) * 0.5 + 0.5;
    o.diff = vec4f(finite3(Eout), 1.0);
    o.spec = vec4f(clamp(finite3(Fout), vec3f(0.0), vec3f(1.0)), 1.0);
    o.alb = vec4f(clamp(sqrt(max(pDiff, vec3f(0.0))), vec3f(0.0), vec3f(1.0)), 1.0);
    o.normRgh = vec4f(clamp(on, vec2f(0.0), vec2f(1.0)), clamp(rghOut, 0.0, 1.0), select(0.0, 1.0, hitId <= -3));
  }
  if (hasHolo) {
    let hp = ro + rd * holoT;
    let holoLayer = holoEval(hp, rd, holoId);
    if (holoLayer.a > 0.001) {
      let hfd = u.res.z * (0.55 + 0.45 * exp(-max(hp.y, 0.0) * 0.02));
      var holoFog = exp(-holoT * hfd);
      if (u.city.x >= 0.0 && u.player.w < 0.5 && u.deform.w > 1.0) {
        let gmin = u.grid.xy;
        let gmax = gmin + u.gridDim.xy * u.grid.z;
        let edgeD = min(min(hp.x - gmin.x, gmax.x - hp.x), min(hp.z - gmin.y, gmax.y - hp.z));
        holoFog *= smoothstep(0.0, u.deform.w, edgeD);
      }
      col = col * (1.0 - holoLayer.a * 0.42) + holoLayer.rgb * holoFog;
    }
  }
  var glowEdgeVis = 1.0;
  if (u.city.x >= 0.0 && u.player.w < 0.5 && u.deform.w > 1.0 && hitId >= 0) {
    let gp = ro + rd * hitT;
    let gmin = u.grid.xy;
    let gmax = gmin + u.gridDim.xy * u.grid.z;
    let edgeD = min(min(gp.x - gmin.x, gmax.x - gp.x), min(gp.z - gmin.y, gmax.y - gp.z));
    glowEdgeVis = smoothstep(0.0, u.deform.w, edgeD);
  }
  col += hit1.rgb * u.res.w * 0.2 * smoothstep(0.015, 0.42, fow.y) * glowEdgeVis;
  // R3V volumetric fog (Simpson's 3/8 rule over wall-occluded 3D radiance grid) + analytical ray-beam shafts
  col += integrateFogVol(ro, rd, primaryT);
  col += evalVolBeams(ro, rd, primaryT);

  // smoke and gas clouds (packed last in dynBuf)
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
    let t1 = min(-b + half, primaryT);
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
      var smDone = 0u;
      for (var w = 0u; w < 2u; w++) {
        var bits = select(smMask.x, smMask.y, w == 1u);
        let base = w * 32u;
        while (bits != 0u && smDone < 4u) {
          let k = countTrailingZeros(bits) + base; bits &= bits - 1u;
          let lp = dlightPos(k); let lv = lp.xyz - pm; let d2 = dot(lv, lv); let r2 = lp.w * lp.w;
          if (d2 < r2) { let lc4 = dlightCol(k); let win = 1.0 - d2 / r2; E += lc4.rgb * lc4.w * win * win * 9.0 / (d2 + 1.0); smDone += 1u; }
        }
        if (smDone >= 4u) { break; }
      }
    }
    let sm = Ac.rgb * E + Ac.rgb * Ae.x;
    col = col * (1.0 - a) + sm * a;
    T *= 1.0 - a;
  }

  // player x-ray silhouettes when occluded behind walls (P1..P4 in their signature colors)
  let npX = coopPlayerCount();
  for (var pi = 0; pi < npX; pi++) {
    if (playerIdxFromId(hitId) == pi) { continue; }
    let pp = loadPlayerPos(pi);
    if (pp.w > 0.5) {
      let oc = ro - (pp.xyz + vec3f(0.0, 0.95, 0.0));
      let b = dot(oc, rd);
      let cc = dot(oc, oc) - 1.6 * 1.6;
      let disc = b * b - cc;
      if (disc > 0.0) {
        let sq = sqrt(disc);
        var tp = max(-b - sq, 0.0);
        let tEndP = -b + sq;
        if (tEndP > hitT) {
          var hitP = false;
          for (var k = 0; k < 12; k++) {
            let qp = ro + rd * tp - pp.xyz;
            let d = min(sdTapSeg(qp, vec3f(0.0, 0.14, 0.0), vec3f(0.0, 1.44, 0.0), 0.19, 0.23), length(qp - vec3f(0.0, 1.64, 0.0)) - 0.13);
            if (d < 0.015) { hitP = true; break; }
            tp += d;
            if (tp > tEndP) { break; }
          }
          if (hitP && tp > hitT) { col = mix(col, playerAccentCol(pi), 0.45); T *= 0.55; }
        }
      }
    }
  }

  // brush cursor overlay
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
      let occl = select(1.0, 0.3, tN > primaryT);
      let ph = ro + rd * tN;
      let qq = min(ph - bmin, bmax - ph);
      let mn = min(qq.x, min(qq.y, qq.z));
      let mxx = max(qq.x, max(qq.y, qq.z));
      let mid = qq.x + qq.y + qq.z - mn - mxx;
      let ew = 0.06 + tN * 0.0025;
      let edge = 1.0 - smoothstep(ew * 0.5, ew, mid);
      let thick = clamp((min(tF, primaryT) - tN) * 0.05, 0.0, 1.0);
      let a = (0.05 + 0.1 * thick) * occl;
      col = mix(col, cc, a);
      T *= 1.0 - a;
      col += cc * edge * 0.8 * occl;
    }
  }

  // screen-space rain streaks
  if (u.misc.z > 0.5) {
    for (var l = 0; l < 2; l++) {
      let fl = f32(l);
      let sc = vec2f(160.0 + fl * 90.0, 1.2 + fl * 0.6);
      let sp = vec2f((sv.ndc.x + sv.ndc.y * 0.06) * sc.x, sv.ndc.y * sc.y + time() * (2.2 + fl));
      let cid = floor(sp.x);
      let r = hash11(cid * 1.37 + fl * 31.0);
      let ph = fract(sp.y + r * 7.0);
      let streak = smoothstep(0.0, 0.12, ph) * smoothstep(0.22, 0.12, ph) * step(0.7, r) * smoothstep(0.5, 0.1, abs(fract(sp.x) - 0.5));
      col += vec3f(0.5, 0.55, 0.7) * streak * (0.05 - fl * 0.02);
    }
  }
  o.direct = vec4f(finite3(col), 1.0);
  o.spec.w = clamp(T, 0.0, 1.0);
  return o;
}
`;

// ------------------------------------------------------------------ Module 2: Material-free half-res shadow raymarch
const SHADOW_WGSL = /* wgsl */ `
@group(1) @binding(0) var gDepth: texture_depth_2d;
@group(1) @binding(1) var gNormRgh: texture_2d<f32>; // .rg*2-1 = octN, .b = rough, .a > 0.5 = dyn
@group(1) @binding(2) var gSpecF: texture_2d<f32>;   // .rgb = F * specOcc

fn marchShadow(ro: vec3f, rd: vec3f, tmax: f32, maxSteps: i32, checkActors: bool) -> f32 {
  let tG = select(1e9, -ro.y / rd.y, rd.y < -1e-5);
  let tEnd = min(tmax, tG);
  if (checkActors) {
    gatherActors(ro, rd, tEnd, true);
  } else {
    candN = 0u;
    pRayMask = 0u;
  }
  let cs = u.grid.z;
  let invCs = 1.0 / cs;
  let gmin = u.grid.xy;
  let gmax = gmin + u.gridDim.xy * cs;
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  let mnx = (nx + MACRO - 1) / MACRO;
  let nCells = nx * nz;
  let topY = u.grid.w;
  let inv = vec2f(1.0 / select(rd.x, 1e-6, abs(rd.x) < 1e-6), 1.0 / select(rd.z, 1e-6, abs(rd.z) < 1e-6));
  let invY = 1.0 / select(rd.y, 1e-6, abs(rd.y) < 1e-6);
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5);
  let hasDyn = (pRayMask != 0u) || candN > 0u;
  let acTopY = select(-1e9, u.acBoundsY.y + 0.5, u.acGrid.z > 0.0);
  let ceilY = max(topY, select(-1e9, max(u.player.y + 4.0, acTopY), hasDyn));
  var t = 0.0;
  for (var i = 0; i < maxSteps; i++) {
    if (t >= tEnd) { break; }
    let p = ro + rd * t;
    if (p.y > ceilY && rd.y >= 0.0) { return 1.0; }
    let eps = 0.012 + t * 0.004;
    var dp = 1e9;
    if (hasDyn) {
      if (t < dynTMin - 0.15) {
        dp = dynTMin - t;
      } else if (t <= dynTMax + 0.15) {
        dp = dynDistFast(p);
        if (dp < eps) { return 0.0; }
      }
    }
    var stp: f32;
    let g = (p.xz - gmin) * invCs;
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
          let jSafe = sampleJumpSafe(p);
          if (jSafe > max(0.25, eps)) {
            stp = jSafe;
          } else {
            let bnd = max(floor(p.y * INV_BAND), 0.0);
            if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) * invY + 0.01); }
            else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) * invY + 0.01); }
            let br = bandRange(ci, p.y);
            if ((br.y & 0xFFFFu) == 0u) {
              stp = tExit;
            } else {
              let d = mapBandDist(p, br);
              if (d < eps) { return 0.0; }
              stp = select(min(d, tExit), min(d * 1.3, tExit), d > eps * 3.0 && d < tExit);
            }
          }
        }
      }
    } else {
      if (!hasDyn && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { t = tEnd; break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
    }
    t += min(stp, dp);
  }
  return select(1.0, 0.0, t >= tG && tG < tmax);
}

// Half-res dominant-light shadow pass: returns (subtractedDiffuse.rgb, valid)
@fragment fn fsShadow(vin: VSOut) -> @location(0) vec4f {
  skipHolos = true;
  let hp = vec2i(vin.pos.xy);
  if (u.frame.y > 1.5 && u.frame.y < 2.5 && (((hp.x + hp.y + i32(u.frame.x)) & 1) != 0)) {
    return vec4f(0.0, 0.0, 0.0, -1.0);
  }
  let fd = vec2i(textureDimensions(gDepth));
  let k = select(0u, (u32(u.frame.x) + u32(hp.x * 3 + hp.y * 5)) & 3u, u.frame.y > 1.5 && u.frame.y < 2.5);
  let fp = min(hp * 2 + vec2i(i32(k & 1u), i32(k >> 1u)), fd - 1);
  let uv = (vec2f(fp) + 0.5) / vec2f(fd);
  let sv = splitView(uv);
  if (!sv.isActive) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let dn = textureLoad(gDepth, fp, 0);
  if (dn >= 0.99999) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let t = dn * 1200.0;
  if (t > 200.0) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * sv.asp + u.camUp.xyz * sv.ndc.y * tf);
  let p = sv.ro + rd * t;
  if (u.city.x < 0.0 && fowAt(p.xz).x < 0.08) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let n = octDecode(textureLoad(gNormRgh, fp, 0).xy * 2.0 - 1.0);

  // find dominant grid light (or sun/moon) purely from diffuse contribution
  let md = skyLightDir();
  let mc = moonCol();
  var pick = md;
  var pickDist = select(90.0, 60.0, u.city.x < 0.0);
  var pickE = mc * max(dot(n, md), 0.0);
  var pickW = lum(pickE);
  let ci = cellOf(p);
  if (ci >= 0) {
    let lr = lightRange(u32(ci), p.y);
    let end = lr.x + min(lr.y, 8u);
    for (var j = lr.x; j < end; j++) {
      let L = lights[lightIdx[j]];
      let lv = L.p.xyz - p;
      let d2 = dot(lv, lv);
      let r2 = L.p.w * L.p.w;
      if (d2 >= r2) { continue; }
      let ndlv = dot(n, lv);
      if (ndlv <= 0.0) { continue; }
      let invD = inverseSqrt(max(d2, 1e-4));
      let win = 1.0 - d2 / r2;
      let e = L.c.rgb * L.c.w * (win * win * 18.0 / (d2 + 4.0)) * (ndlv * invD);
      let w = lum(e);
      if (w > pickW) { pick = lv * invD; pickDist = d2 * invD; pickW = w; pickE = e; }
    }
  }
  let isLvlSh = u.city.x < 0.0;
  if (pickW < 0.025) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let shSteps = select(20, 14, isLvlSh);
  let shMaxD = select(pickDist - 0.7, min(pickDist - 0.55, 24.0), isLvlSh);
  let vis = marchShadow(p + n * 0.05 + pick * 0.02, pick, max(shMaxD, 0.05), shSteps, t < 70.0);
  return vec4f(finite3(pickE * (1.0 - vis)), 1.0);
}
`;

// ------------------------------------------------------------------ Module 3: Half-res Reflections & Quarter-res GI
const SECONDARY_WGSL = /* wgsl */ `
@group(1) @binding(0) var gDepth: texture_depth_2d;
@group(1) @binding(1) var gNormRgh: texture_2d<f32>; // .rg*2-1 = octN, .b = rough, .a > 0.5 = dyn
@group(1) @binding(2) var gSpecF: texture_2d<f32>;   // .rgb = F * specOcc

var<private> rngState: u32 = 1u;
fn pcgHash(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn rinit(px: vec2f, frame: f32) {
  rngState = pcgHash(u32(px.x) + pcgHash(u32(px.y) + pcgHash(u32(frame))));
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

fn mapBandHit(p: vec3f, br: vec2u) -> vec2f {
  var d = 1e9;
  var id = -2.0;
  let cnt = br.y & 0xFFFFu;
  let end = br.x + cnt;
  let hasCSG = (br.y & 0x10000u) != 0u;
  let checkHolo = skipHolos && (br.y & 0x40000u) != 0u;
  if (!hasCSG) {
    for (var k = br.x; k < end; k++) {
      let i = primIdx[k];
      if (i32(i) == skipPrimId) { continue; }
      let pr = prims[i];
      if (checkHolo && primMat(pr) == 7u) { continue; }
      let dd = evalPrimBound(p, pr, d);
      if (dd < d) { d = dd; id = f32(i); }
    }
  } else {
    for (var k = br.x; k < end; k++) {
      let i = primIdx[k];
      if (i32(i) == skipPrimId) { continue; }
      let pr = prims[i];
      if (checkHolo && primMat(pr) == 7u) { continue; }
      let op = primOp(pr);
      var need: f32;
      if (op == 0u) { need = d; } else if (op == 1u) { need = -d; } else { need = d + mats[i].e.z; }
      let dd = evalPrimBound(p, pr, need);
      if (dd >= 1e8) { continue; }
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
  }
  if (u.deform.x > 0.5) { d = carve(p, d); }
  return vec2f(d, id);
}

fn marchHit(ro: vec3f, rd: vec3f, tmax: f32, maxSteps: i32, epsBase: f32, epsSlope: f32, checkActors: bool) -> vec2f {
  let tG = select(1e9, -ro.y / rd.y, rd.y < -1e-5);
  var gCrater = false;
  if (u.deform.x > 0.5 && u.city.x >= 0.0 && tG < tmax) {
    let gcm = gridMask(CRGRID_V4, u.crGrid, (ro + rd * tG).xz);
    gCrater = (gcm.x | gcm.y) != 0u;
  }
  let tFloor = select(tG, select(1e9, (ro.y + 28.0) / -rd.y, rd.y < -1e-5), gCrater);
  let tEnd = min(tmax, tFloor);
  if (checkActors) {
    gatherActors(ro, rd, tEnd, false);
  } else {
    candN = 0u;
    pRayMask = 0u;
  }
  let cs = u.grid.z;
  let invCs = 1.0 / cs;
  let gmin = u.grid.xy;
  let gmax = gmin + u.gridDim.xy * cs;
  let nx = i32(u.gridDim.x); let nz = i32(u.gridDim.y);
  let mnx = (nx + MACRO - 1) / MACRO;
  let nCells = nx * nz;
  let topY = u.grid.w;
  let inv = vec2f(1.0 / select(rd.x, 1e-6, abs(rd.x) < 1e-6), 1.0 / select(rd.z, 1e-6, abs(rd.z) < 1e-6));
  let invY = 1.0 / select(rd.y, 1e-6, abs(rd.y) < 1e-6);
  let descend = select(1e9, -1.0 / rd.y, rd.y < -1e-5);
  let hasDyn = (pRayMask != 0u) || candN > 0u;
  let acTopY = select(-1e9, u.acBoundsY.y + 0.5, u.acGrid.z > 0.0);
  let ceilY = max(topY, select(-1e9, max(u.player.y + 4.0, acTopY), hasDyn));
  var t = 0.0;
  for (var i = 0; i < maxSteps; i++) {
    if (t >= tEnd) { break; }
    let p = ro + rd * t;
    if (p.y > ceilY && rd.y >= 0.0) { return vec2f(tmax, -2.0); }
    let eps = epsBase + t * epsSlope;
    var dp = 1e9;
    if (hasDyn) {
      if (t < dynTMin - 0.15) {
        dp = dynTMin - t;
      } else if (t <= dynTMax + 0.15) {
        let dyn = dynDistFastId(p);
        dp = dyn.x;
        if (dp < eps) { return vec2f(t, dyn.y); }
      }
    }
    var gd = 1e9;
    if (gCrater) {
      gd = groundDist(p);
      if (gd < eps) { return vec2f(t, select(-1.0, -4.0, p.y < -0.02)); }
    }
    var stp: f32;
    let g = (p.xz - gmin) * invCs;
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
          let jSafe = sampleJumpSafe(p);
          if (jSafe > max(0.25, eps)) {
            stp = jSafe;
          } else {
            let bnd = max(floor(p.y * INV_BAND), 0.0);
            if (rd.y > 1e-5) { tExit = min(tExit, ((bnd + 1.0) * BAND - p.y) * invY + 0.01); }
            else if (rd.y < -1e-5 && bnd > 0.0) { tExit = min(tExit, (bnd * BAND - p.y) * invY + 0.01); }
            let br = bandRange(ci, p.y);
            if ((br.y & 0xFFFFu) == 0u) {
              stp = tExit;
            } else {
              let m = mapBandHit(p, br);
              if (m.x < eps) { return vec2f(t, m.y); }
              stp = select(min(m.x, tExit), min(m.x * 1.25, tExit), m.x > eps * 4.0 && m.x < tExit);
            }
          }
        }
      }
    } else {
      if (!hasDyn && !gCrater && ((p.x < gmin.x && rd.x <= 0.0) || (p.x > gmax.x && rd.x >= 0.0) || (p.z < gmin.y && rd.z <= 0.0) || (p.z > gmax.y && rd.z >= 0.0))) { t = tEnd; break; }
      let q = max(max(gmin - p.xz, p.xz - gmax), vec2f(0.0));
      stp = length(q) + 0.05;
    }
    t += min(min(stp, dp), gd);
  }
  if (!gCrater && t >= tG && tG < tmax) { return select(vec2f(tG, -1.0), vec2f(tmax, -2.0), u.city.x < 0.0); }
  if (gCrater && t >= tFloor && tFloor < tmax) { return vec2f(tFloor, -4.0); }
  return vec2f(tmax, -2.0);
}

fn primNormal(p: vec3f, pr: Prim) -> vec3f {
  if (primType(pr) <= 4u) { return primNormalExact(p, pr); }
  let e = vec2f(1.0, -1.0) * 0.004;
  return normalize(
    e.xyy * primDist(p + e.xyy, pr) + e.yyx * primDist(p + e.yyx, pr) +
    e.yxy * primDist(p + e.yxy, pr) + e.xxx * primDist(p + e.xxx, pr));
}

fn shadeSecondary(p: vec3f, n: vec3f, rd: vec3f, s: Surf) -> vec3f {
  let P = pbrOf(s);
  let v = -rd;
  let L = sceneLights(p, n, v, 1.0, P, false, false, 6u);
  let D = dynLights(p, n, v, 1.0, P, false, false, select(16u, 6u, u.city.x < 0.0));
  return s.emit + vec3f(P.diff) * (L.e + D.e + ambientConst(p, n) * 0.8);
}

fn traceRadiance(ro: vec3f, rd: vec3f, tmax: f32, steps: i32, tAcc: f32, isRefl: bool, checkAct: bool, rgh: f32) -> vec3f {
  let h = marchHit(ro, rd, tmax, steps, select(0.012, 0.0048, isRefl), select(0.005, 0.002, isRefl), checkAct && tAcc < 90.0);
  let hid = i32(round(h.y));
  if (hid == -2) { return select(sky(rd), fogColor(rd), u.city.x < 0.0); }
  let p2 = ro + rd * h.x;
  var n2 = vec3f(0.0, 1.0, 0.0);
  var s2: Surf;
  if (hid == -1) {
    s2 = groundSurf(p2);
    if (u.deform.x > 0.5 && u.city.x >= 0.0) { craterShade(p2, &s2); }
  } else if (hid == -4) {
    n2 = calcNormalGround(p2, h.x + tAcc);
    s2 = groundSurf(p2);
    craterShade(p2, &s2);
  } else if (hid >= 0) {
    if (u.deform.x > 0.5 && p2.y < u.deform.z - 0.01) { n2 = calcNormalStatic(p2, h.x + tAcc); }
    else { n2 = primNormal(p2, prims[hid]); }
    s2 = primSurf(p2, n2, hid);
    if (u.deform.x > 0.5) { craterShade(p2, &s2); }
  } else {
    let pIdx2 = playerIdxFromId(hid);
    if (pIdx2 >= 0) {
      let Dp = loadPlayer(pIdx2);
      n2 = normalize(p2 - (Dp.p.xyz + vec3f(0.0, 0.95, 0.0)) + vec3f(0.0, 0.001, 0.0));
      let cc = classColFor(Dp.g2.w);
      let glow = select(0.18, 0.85, p2.y - Dp.p.y > 1.35);
      s2 = Surf(vec3f(0.14, 0.12, 0.14), cc * glow, 0.0, 0.5, 0.45, 0.2);
    } else {
      let ai = u32(max(0, -100 - hid));
      let A = loadActor(ai);
      n2 = normalize(p2 - (A.a.xyz + vec3f(0.0, 0.9, 0.0)) + vec3f(0.0, 0.001, 0.0));
      s2 = Surf(A.c.rgb * 0.35 + vec3f(0.06), A.c.rgb * A.c.w * 0.55, 0.0, 0.5, 0.45, 0.25);
    }
    if (!isRefl) { s2.emit = vec3f(0.0); }
  }
  let c = shadeSecondary(p2, n2, rd, s2);
  let fd = u.res.z * (0.55 + 0.45 * exp(-max(p2.y, 0.0) * 0.02));
  return mix(c, fogColor(rd), 1.0 - exp(-h.x * fd));
}

// Half-res mirror reflection pass: deterministic full half-res (zero static shimmer); outputs (Lr.rgb, valid)
@fragment fn fsRefl(vin: VSOut) -> @location(0) vec4f {
  let hp = vec2i(vin.pos.xy);
  let fd = vec2i(textureDimensions(gDepth));
  let baseFp = hp * 2;
  // Pick the glossiest valid pixel in the 2x2 quad so thin tile seams / road dashes / grates
  // don't punch holes in half-res reflections when zoomed out!
  var fp = min(baseFp, fd - 1);
  var dn = textureLoad(gDepth, fp, 0);
  var nr = textureLoad(gNormRgh, fp, 0);
  var sp4 = textureLoad(gSpecF, fp, 0);
  var bestRgh = select(1.0, nr.z, dn < 0.99999 && nr.z < 0.44 && lum(sp4.rgb) > 0.012);
  if (bestRgh >= 0.24) {
    for (var qk = 1; qk < 4; qk++) {
      let cfp = min(baseFp + vec2i(qk & 1, qk >> 1), fd - 1);
      let cdn = textureLoad(gDepth, cfp, 0);
      if (cdn >= 0.99999) { continue; }
      let cnr = textureLoad(gNormRgh, cfp, 0);
      if (cnr.z >= bestRgh || cnr.z >= 0.44) { continue; }
      let csp = textureLoad(gSpecF, cfp, 0);
      if (lum(csp.rgb) <= 0.012) { continue; }
      fp = cfp; dn = cdn; nr = cnr; sp4 = csp; bestRgh = cnr.z;
    }
  }
  if (bestRgh >= 0.44) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let uv = (vec2f(fp) + 0.5) / vec2f(fd);
  let sv = splitView(uv);
  if (!sv.isActive) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let rgh = nr.z;
  let isLvl = u.city.x < 0.0;
  let t = dn * 1200.0;
  curCamPos = sv.ro;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * sv.asp + u.camUp.xyz * sv.ndc.y * tf);
  let p = sv.ro + rd * t;
  let n = octDecode(nr.xy * 2.0 - 1.0);
  // Gently damp sub-pixel micro-bump aliasing on distant horizontal floors/roads so rays stay coherent
  var nRefl = n;
  if (n.y > 0.72) {
    let distFlat = smoothstep(14.0, 38.0, t) * 0.55;
    nRefl = normalize(mix(n, vec3f(0.0, 1.0, 0.0), distFlat));
  }
  let dir = reflect(rd, nRefl);
  let range = select(240.0, 68.0, isLvl);
  let rSteps = select(select(24, 34, rgh < 0.25), 16, isLvl);
  let rCheckAct = select(true, rgh < 0.16, isLvl);
  var Lr = traceRadiance(p + nRefl * 0.04, dir, range, rSteps, t, true, rCheckAct, rgh);
  // Smooth rough-bounce ambient fallback from baked 3D radiance volume (zero noise, softens far rough reflections)
  if (u.fogInv.w > 0.5 && rgh > 0.18) {
    let fvR = sampleFogVol(p + nRefl * select(1.5, 0.9, isLvl)).rgb;
    let roughMix = smoothstep(0.18, 0.44, rgh) * 0.26;
    Lr += fvR * roughMix;
  }
  let lr = lum(Lr);
  if (lr > 12.0) { Lr *= 12.0 / lr; }
  return vec4f(finite3(Lr), 1.0);
}

// Quarter-res one-bounce diffuse GI pass: outputs (Lb.rgb, valid)
@fragment fn fsGI(vin: VSOut) -> @location(0) vec4f {
  let qp = vec2i(vin.pos.xy);
  let fd = vec2i(textureDimensions(gDepth));
  let k = (u32(u.frame.x) + u32(qp.x * 7 + qp.y * 13)) & 15u;
  let fp = min(qp * 4 + vec2i(i32(k & 3u), i32(k >> 2u)), fd - 1);
  let uv = (vec2f(fp) + 0.5) / vec2f(fd);
  let sv = splitView(uv);
  if (!sv.isActive) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let dn = textureLoad(gDepth, fp, 0);
  if (dn >= 0.99999) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let t = dn * 1200.0;
  if (t > 140.0) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  curCamPos = sv.ro;
  let tf = u.camFwd.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * sv.asp + u.camUp.xyz * sv.ndc.y * tf);
  let p = sv.ro + rd * t;
  if (u.city.x < 0.0 && fowAt(p.xz).x < 0.08) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let n = octDecode(textureLoad(gNormRgh, fp, 0).xy * 2.0 - 1.0);
  rinit(vin.pos.xy * 3.0 + vec2f(17.0, 5.0), u.frame.x);
  let range = select(32.0, 18.0, u.city.x < 0.0);
  let bd = cosineDir(n);
  var Lb = traceRadiance(p + n * 0.05, bd, range, select(16, 12, u.city.x < 0.0), t, false, false, 0.5);
  let lb = lum(Lb);
  if (lb > 4.0) { Lb *= 4.0 / lb; }
  return vec4f(finite3(Lb), 1.0);
}
`;

export function buildShaders(useF16 = false) {
  const pre = useF16 ? F16_PREAMBLE_ON : F16_PREAMBLE_OFF;
  return {
    geom: pre + COMMON_SDF + GEOM_WGSL,
    shade: pre + COMMON_SDF + MATERIALS_WGSL + SHADE_WGSL,
    shadow: pre + COMMON_SDF + SHADOW_WGSL,
    secondary: pre + COMMON_SDF + MATERIALS_WGSL + SECONDARY_WGSL,
    prepass: pre + COMMON_SDF + PREPASS_WGSL,
  };
}
