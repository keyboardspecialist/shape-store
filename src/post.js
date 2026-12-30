// Post-processing passes after the deferred SDF raymarch passes (see renderer.js):
//   TEMPORAL   - (q2, @compute) slim G-buffer unpack, normal+depth-aware upsampling of half-res
//                shadow/reflection and quarter-res GI buffers, plus 2x2 depth-aware temporal reprojection
//   DENOISE_H  - (q2, @compute) horizontal bilateral filter with 16x8 workgroup SRAM tile cache
//   COMP_V     - (q2, @compute) vertical bilateral filter with 8x16 workgroup SRAM tile cache -> linear HDR
//   COMP_Q1    - (q1/q3, @compute) single-pass bilateral upsample of half-res shadow & reflection -> linear HDR
//   COMP_FAST  - (q0, @compute) zero-blur 1-tap combine -> linear HDR
//   BLOOM_DOWN - (@compute) UV-exact 9-tap Karis/box-tent downsample chain
//   BLOOM_UP   - (@compute) 4-tap bilinear tent upsample + add
//   FINAL      - (@fragment) 1-tap native or 5-tap Catmull-Rom + CAS upscale, bloom, exposure, tonemap, grain
import { SHADER } from './shader.js';

const U_STRUCT = SHADER.match(/struct U \{[\s\S]*?\n\};/)[0];

const COMMON_MATH = /* wgsl */ `
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn ok3(v: vec3f) -> bool { let b = bitcast<vec3u>(v) & vec3u(0x7f800000u); return !any(b == vec3u(0x7f800000u)); }
fn octDecode(e: vec2f) -> vec3f {
  var v = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    let sx = select(-1.0, 1.0, v.x >= 0.0);
    let sy = select(-1.0, 1.0, v.y >= 0.0);
    v = vec3f((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy, v.z);
  }
  return normalize(v);
}
fn loadDep(tex: texture_depth_2d, px: vec2i) -> f32 {
  let d = textureLoad(tex, px, 0);
  return select(d * 1200.0, -1.0, d >= 0.99999);
}
fn pow8(x: f32) -> f32 { let a = x * x; let b = a * a; return b * b; }
fn pow16(x: f32) -> f32 { let a = pow8(x); return a * a; }
`;

const COMMON_VS = /* wgsl */ `
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
`;

const SPLIT_HELPERS = /* wgsl */ `
struct SplitView { vp: i32, isActive: bool, ro: vec3f, prevRo: vec3f, ndc: vec2f, asp: f32, uvMin: vec2f, uvMax: vec2f };
fn splitVpOf(uv: vec2f) -> i32 {
  let sc = u.splitMeta.x;
  if (sc < 1.5) { return 0; }
  if (sc < 3.0) { return select(0, 1, uv.x >= 0.5); }
  return select(0, 1, uv.x >= 0.5) + select(0, 2, uv.y >= 0.5);
}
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
`;

export const TEMPORAL = U_STRUCT + COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var curDiff: texture_2d<f32>;     // rg11b10ufloat: .rgb = unshadowed diff E
@group(0) @binding(2) var curSpecF: texture_2d<f32>;    // rgba8unorm: .rgb = F * specOcc, .a = T
@group(0) @binding(3) var curNormRgh: texture_2d<f32>;  // rgb10a2unorm: .xy = octN*0.5+0.5, .z = rgh, .w = dyn
@group(0) @binding(4) var curDepth: texture_depth_2d;
@group(0) @binding(5) var prevDepth: texture_depth_2d;
@group(0) @binding(6) var histDiff: texture_2d<f32>;    // .rgb = accDiff, .a = integer history count
@group(0) @binding(7) var giTex: texture_2d<f32>;       // quarter-res bounce (Lb, valid)
@group(0) @binding(8) var shadowTex: texture_2d<f32>;   // half-res shadow delta (pickE*occ, valid)
@group(0) @binding(9) var reflTex: texture_2d<f32>;     // half-res reflection (Lr, valid)
@group(0) @binding(10) var outDiff: texture_storage_2d<rgba16float, write>;
@group(0) @binding(11) var outSpec: texture_storage_2d<rgba16float, write>;
` + SPLIT_HELPERS + /* wgsl */ `

@compute @workgroup_size(8, 8, 1)
fn csTemporal(@builtin(global_invocation_id) gid: vec3u) {
  let px = vec2i(gid.xy);
  let dimi = vec2i(textureDimensions(curDiff));
  if (any(px >= dimi)) { return; }
  let dim = vec2f(dimi);
  let uv = (vec2f(px) + 0.5) / dim;
  let sv = splitView(uv);
  let dep = loadDep(curDepth, px);
  if (dep < 0.0 || !sv.isActive) {
    textureStore(outDiff, px, vec4f(0.0));
    textureStore(outSpec, px, vec4f(0.0));
    return;
  }

  let cd = textureLoad(curDiff, px, 0).rgb;
  let csF = textureLoad(curSpecF, px, 0).rgb;
  let nr = textureLoad(curNormRgh, px, 0);
  let rgh = nr.z;
  let dyn = nr.w > 0.5;
  if (!ok3(cd) || !ok3(csF)) {
    textureStore(outDiff, px, vec4f(0.0, 0.0, 0.0, 1.0));
    textureStore(outSpec, px, vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let nrm = octDecode(nr.xy * 2.0 - 1.0);

  // 3x3 half-res bilateral loop upsamples shadow & reflection together
  let hdim = vec2i(textureDimensions(shadowTex));
  let hb = px / 2;
  let frameU = u32(u.frame.x);
  let tol = 0.02 * dep + 0.05;
  let wantRefl = u.gridDim.w > 0.5 && rgh < 0.44 && lum(csF) > 0.012;
  let sr = smoothstep(0.03, 0.42, rgh);
  let reflInvSig = 1.0 / (1.2 + sr * 14.0);

  var shAcc = vec3f(0.0); var shW = 0.0;
  var rfAcc = vec3f(0.0); var rfW = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nb = clamp(hb + vec2i(i, j), vec2i(0), hdim - 1);
      let nk = (frameU + u32(nb.x * 3 + nb.y * 5)) & 3u;
      let nfp = min(nb * 2 + vec2i(i32(nk & 1u), i32(nk >> 1u)), dimi - 1);
      if (u.splitMeta.x <= 1.5 || splitVpOf((vec2f(nfp) + 0.5) / dim) == sv.vp) {
        let ndep = loadDep(curDepth, nfp);
        if (ndep >= 0.0) {
          let sh = textureLoad(shadowTex, nb, 0);
          if (sh.w > 0.0 && ok3(sh.rgb)) {
            let nn = octDecode(textureLoad(curNormRgh, nfp, 0).xy * 2.0 - 1.0);
            let dpx = vec2f(nfp - px);
            let ws = exp(-dot(dpx, dpx) * 0.45) * exp(-abs(ndep - dep) / tol) * pow16(max(dot(nrm, nn), 0.0));
            shAcc += sh.rgb * ws; shW += ws;
          }
        }
      }
      if (wantRefl) {
        let rfp = min(nb * 2, dimi - 1);
        if (u.splitMeta.x <= 1.5 || splitVpOf((vec2f(rfp) + 0.5) / dim) == sv.vp) {
          let rdep = loadDep(curDepth, rfp);
          if (rdep >= 0.0) {
            let rf = textureLoad(reflTex, nb, 0);
            if (rf.w > 0.0 && ok3(rf.rgb)) {
              let rn = octDecode(textureLoad(curNormRgh, rfp, 0).xy * 2.0 - 1.0);
              let rpx = vec2f(rfp - px);
              let wr = exp(-dot(rpx, rpx) * reflInvSig) * exp(-abs(rdep - dep) / tol) * pow16(max(dot(nrm, rn), 0.0));
              rfAcc += rf.rgb * wr; rfW += wr;
            }
          }
        }
      }
    }
  }

  // separate 3x3 quarter-res bilateral loop for GI
  let qd = vec2i(textureDimensions(giTex));
  let qb = px / 4;
  var giAcc = vec3f(0.0); var giW = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nb = clamp(qb + vec2i(i, j), vec2i(0), qd - 1);
      let nk = (frameU + u32(nb.x * 7 + nb.y * 13)) & 15u;
      let nfp = min(nb * 4 + vec2i(i32(nk & 3u), i32(nk >> 2u)), dimi - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(nfp) + 0.5) / dim) != sv.vp) { continue; }
      let ndep = loadDep(curDepth, nfp);
      if (ndep < 0.0) { continue; }
      let g = textureLoad(giTex, nb, 0);
      if (g.w <= 0.0 || !ok3(g.rgb)) { continue; }
      let nn = octDecode(textureLoad(curNormRgh, nfp, 0).xy * 2.0 - 1.0);
      let dpx = vec2f(nfp - px);
      let d2 = dot(dpx, dpx);
      let wg = exp(-d2 * 0.045) * exp(-abs(ndep - dep) / tol) * pow8(max(dot(nrm, nn), 0.0));
      giAcc += g.rgb * wg; giW += wg;
    }
  }
  var curD = cd;
  if (shW > 1e-4) { curD = max(curD - shAcc / shW, vec3f(0.0)); }
  if (giW > 1e-4) { curD += giAcc / giW; }

  // 32-bit reprojection + manual 2x2 depth-aware gather (diffuse GI + shadows)
  var ok = !dyn && u.frame.w < 0.5;
  var hd = vec4f(0.0);
  if (ok) {
    let tf = u.camFwd.w; let asp = sv.asp;
    let rd = normalize(u.camFwd.xyz + u.camRight.xyz * sv.ndc.x * tf * asp + u.camUp.xyz * sv.ndc.y * tf);
    let P = sv.ro + rd * dep;
    let v = P - sv.prevRo;
    let z = dot(v, u.prevFwd.xyz);
    if (z > 0.05) {
      let pn = vec2f(dot(v, u.prevRight.xyz) / (z * tf * asp), dot(v, u.prevUp.xyz) / (z * tf));
      let localPuv = vec2f(pn.x * 0.5 + 0.5, 0.5 - pn.y * 0.5);
      if (all(localPuv > vec2f(0.002)) && all(localPuv < vec2f(0.998))) {
        let puv = mix(sv.uvMin, sv.uvMax, localPuv);
        let expect = length(v);
        let htol = 0.025 * expect + 0.05;
        let fpos = puv * dim - 0.5;
        let base = vec2i(floor(fpos));
        let frac = fract(fpos);
        let vpMinPx = max(vec2i(ceil(sv.uvMin * dim - 0.5)), vec2i(0));
        let vpMaxPx = min(vec2i(ceil(sv.uvMax * dim - 0.5)) - vec2i(1), dimi - vec2i(1));
        var hdAcc = vec4f(0.0); var wSum = 0.0;
        for (var oy = 0; oy <= 1; oy++) {
          let wy = select(1.0 - frac.y, frac.y, oy == 1);
          for (var ox = 0; ox <= 1; ox++) {
            let q = clamp(base + vec2i(ox, oy), vpMinPx, vpMaxPx);
            let hdep = loadDep(prevDepth, q);
            if (hdep > 0.0 && abs(hdep - expect) < htol) {
              let bw = select(1.0 - frac.x, frac.x, ox == 1) * wy;
              hdAcc += textureLoad(histDiff, q, 0) * bw;
              wSum += bw;
            }
          }
        }
        if (wSum > 0.01) {
          hd = hdAcc / wSum;
          ok = ok3(hd.rgb);
        } else {
          ok = false;
        }
      } else {
        ok = false;
      }
    } else {
      ok = false;
    }
  }
  let n = select(1.0, min(floor(hd.w + 0.5), 64.0) + 1.0, ok);
  let accD = mix(hd.rgb, curD, 1.0 / n);
  textureStore(outDiff, px, vec4f(accD, n));

  // Derive ambient specular fallback from temporally accumulated diffuse; reflections are deterministic full half-res (zero shimmer)
  let ambSpec = csF * (vec3f(0.025, 0.022, 0.035) + accD * 0.12);
  var curS = ambSpec;
  if (wantRefl && rfW > 1e-4) {
    let Lr = rfAcc / rfW;
    curS = mix(csF * Lr, ambSpec, smoothstep(0.28, 0.44, rgh));
  }
  textureStore(outSpec, px, vec4f(curS, 1.0));
}
`;

// Separable 1D horizontal bilateral filter (quality 2) with 16x8 workgroup SRAM tile cache
export const DENOISE_H = U_STRUCT + COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var curNormRgh: texture_2d<f32>;
@group(0) @binding(1) var curDepth: texture_depth_2d;
@group(0) @binding(2) var inDiff: texture_2d<f32>;
@group(0) @binding(3) var inSpec: texture_2d<f32>;
@group(0) @binding(4) var<uniform> u: U;
@group(0) @binding(5) var outDiff: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var outSpec: texture_storage_2d<rgba16float, write>;

var<workgroup> tileDiff: array<vec4f, 128>; // 16x8 horizontal tile (8 inner + 4 left + 4 right halo)
var<workgroup> tileGeo: array<vec4f, 128>;  // .x = depth, .yzw = decoded unit normal
var<workgroup> tileRgh: array<f32, 128>;    // roughness
` + SPLIT_HELPERS + /* wgsl */ `

@compute @workgroup_size(8, 8, 1)
fn csH(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wid: vec3u,
) {
  let dimi = vec2i(textureDimensions(curDepth));
  let baseX = i32(wid.x) * 8 - 4;
  let gy = clamp(i32(wid.y) * 8 + i32(lid.y), 0, dimi.y - 1);
  let rowOff = i32(lid.y) * 16;

  // Unconditional 2-texel-per-thread tile load before barrier (zero divergent control flow)
  for (var it = 0; it < 2; it++) {
    let tx = i32(lid.x) + it * 8;
    let q = vec2i(clamp(baseX + tx, 0, dimi.x - 1), gy);
    let idx = rowOff + tx;
    let d = loadDep(curDepth, q);
    let nr = textureLoad(curNormRgh, q, 0);
    let n = select(vec3f(0.0, 1.0, 0.0), octDecode(nr.xy * 2.0 - 1.0), d >= 0.0);
    tileGeo[idx] = vec4f(d, n.x, n.y, n.z);
    tileDiff[idx] = textureLoad(inDiff, q, 0);
    tileRgh[idx] = nr.z;
  }

  workgroupBarrier();

  let px = vec2i(gid.xy);
  if (any(px >= dimi)) { return; }

  let dim = vec2f(dimi);
  let myVp = splitVpOf((vec2f(px) + 0.5) / dim);
  let cx = i32(lid.x) + 4;
  let cIdx = rowOff + cx;
  let geo = tileGeo[cIdx];
  let dep = geo.x;
  let c = tileDiff[cIdx];
  let cs = textureLoad(inSpec, px, 0).rgb;
  if (dep < 0.0) {
    textureStore(outDiff, px, c);
    textureStore(outSpec, px, vec4f(cs, 1.0));
    return;
  }

  let rough = tileRgh[cIdx];
  let nrm = geo.yzw;
  let tol = 0.015 * dep + 0.04;

  let hn = max(c.w, 1.0);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / hn, 0.3, 1.0);
  var e = c.rgb; var w = 1.0;
  for (var dx = -2; dx <= 2; dx++) {
    if (dx == 0) { continue; }
    let off = dx * stride;
    let qx = clamp(px.x + off, 0, dimi.x - 1);
    if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(f32(qx), f32(px.y)) + 0.5) / dim) != myVp) { continue; }
    let tIdx = rowOff + cx + off;
    let gq = tileGeo[tIdx];
    let dq = gq.x;
    if (dq < 0.0) { continue; }
    let nq = gq.yzw;
    let k = exp(-f32(dx * dx) * 0.35) * exp(-abs(dq - dep) / tol) * pow8(max(dot(nrm, nq), 0.0)) * nb;
    e += tileDiff[tIdx].rgb * k; w += k;
  }
  textureStore(outDiff, px, vec4f(e / w, c.w));

  // glossy reflection smoothing (half-res upsample already handles subtle gloss; only widen medium-rough)
  var es = cs; var ws = 1.0;
  if (u.gridDim.w > 0.5 && rough > 0.08 && rough < 0.44) {
    let sr = smoothstep(0.08, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 4.0) * scale;
    for (var dx = -2; dx <= 2; dx++) {
      if (dx == 0) { continue; }
      let off = i32(round(f32(dx) * sstride));
      let qx = clamp(px.x + off, 0, dimi.x - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(f32(qx), f32(px.y)) + 0.5) / dim) != myVp) { continue; }
      var dq: f32;
      var nq: vec3f;
      if (abs(off) <= 4) {
        let gq = tileGeo[rowOff + cx + off];
        dq = gq.x;
        nq = gq.yzw;
      } else {
        let q = vec2i(qx, px.y);
        dq = loadDep(curDepth, q);
        nq = octDecode(textureLoad(curNormRgh, q, 0).xy * 2.0 - 1.0);
      }
      if (dq < 0.0) { continue; }
      let k = exp(-f32(dx * dx) * 0.3) * exp(-abs(dq - dep) / tol) * pow16(max(dot(nrm, nq), 0.0)) * sr;
      es += textureLoad(inSpec, vec2i(qx, px.y), 0).rgb * k; ws += k;
    }
  }
  textureStore(outSpec, px, vec4f(es / ws, 1.0));
}
`;

// Linear HDR combine (quality 0): zero-blur 1-tap combine
export const COMP_FAST = /* wgsl */ `
@group(0) @binding(0) var direct: texture_2d<f32>;
@group(0) @binding(1) var curDiff: texture_2d<f32>;
@group(0) @binding(2) var curSpecF: texture_2d<f32>;
@group(0) @binding(3) var alb: texture_2d<f32>;
@group(0) @binding(4) var outHdr: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn csFast(@builtin(global_invocation_id) gid: vec3u) {
  let px = vec2i(gid.xy);
  let dimi = vec2i(textureDimensions(direct));
  if (any(px >= dimi)) { return; }
  let d = textureLoad(direct, px, 0).rgb;
  let e = textureLoad(curDiff, px, 0).rgb;
  let s4 = textureLoad(curSpecF, px, 0);
  let a = textureLoad(alb, px, 0).rgb;
  let ambSpec = s4.rgb * (vec3f(0.025, 0.022, 0.035) + e * 0.28);
  textureStore(outHdr, px, vec4f(d + (a * a * e + ambSpec) * s4.a, 1.0));
}
`;

// Half-res separable bilateral reflection blur (csReflBlurH + csReflBlurV) with on-chip SRAM tile cache:
// 16x8 (H) and 8x16 (V) workgroups load only 2 texels/thread (4x fewer VRAM reads than uncached taps!)
// and run a contiguous stride=1 Gaussian/bilateral filter so wet streets & damp floors stay silky with zero screendoor.
export const REFL_BLUR = U_STRUCT + COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var inRefl: texture_2d<f32>;
@group(0) @binding(1) var curNormRgh: texture_2d<f32>;
@group(0) @binding(2) var curDepth: texture_depth_2d;
@group(0) @binding(3) var<uniform> u: U;
@group(0) @binding(4) var outRefl: texture_storage_2d<rgba16float, write>;

var<workgroup> rbRefl: array<vec4f, 192>; // 24x8 (H) or 8x24 (V)
var<workgroup> rbGeo: array<vec4f, 192>;  // .x = depth, .yzw = unit normal
var<workgroup> rbRgh: array<f32, 192>;    // roughness
` + SPLIT_HELPERS + /* wgsl */ `

fn rbLoadTile(idx: i32, nb: vec2i, hdim: vec2i, dimi: vec2i) {
  let q = clamp(nb, vec2i(0), hdim - 1);
  let fp = min(q * 2, dimi - 1);
  let d = loadDep(curDepth, fp);
  let nr = textureLoad(curNormRgh, fp, 0);
  let n = select(vec3f(0.0, 1.0, 0.0), octDecode(nr.xy * 2.0 - 1.0), d >= 0.0);
  rbRefl[idx] = textureLoad(inRefl, q, 0);
  rbGeo[idx] = vec4f(d, n.x, n.y, n.z);
  rbRgh[idx] = nr.z;
}

fn rbFilterCenter(hp: vec2i, cIdx: i32, strideIdx: i32, axis: vec2i, hdim: vec2i, dimi: vec2i) {
  if (any(hp >= hdim)) { return; }
  let c = rbRefl[cIdx];
  if (c.w <= 0.0 || !ok3(c.rgb)) {
    textureStore(outRefl, hp, vec4f(0.0, 0.0, 0.0, -1.0));
    return;
  }
  let geo = rbGeo[cIdx];
  let dep = geo.x;
  if (dep < 0.0) {
    textureStore(outRefl, hp, c);
    return;
  }
  let dim = vec2f(dimi);
  let fp = min(hp * 2, dimi - 1);
  let myVp = splitVpOf((vec2f(fp) + 0.5) / dim);
  let rgh = rbRgh[cIdx];
  let nrm = geo.yzw;
  let isFloor = nrm.y > 0.72;
  let sr = smoothstep(0.04, 0.42, rgh);
  let distAmt = smoothstep(10.0, 42.0, dep);
  let radius = i32(clamp(round(1.5 + sr * 2.0 + distAmt * 1.5), 2.0, 4.0));
  let sigma = 0.75 + sr * 1.9 + distAmt * 1.4;
  let inv2Sig2 = 0.5 / (sigma * sigma);
  let tol = 0.028 * dep + 0.09;

  var acc = c.rgb;
  var wSum = 1.0;
  for (var d = -radius; d <= radius; d++) {
    if (d == 0) { continue; }
    let nb = hp + axis * d;
    if (nb.x < 0 || nb.y < 0 || nb.x >= hdim.x || nb.y >= hdim.y) { continue; }
    if (u.splitMeta.x > 1.5) {
      let nfp = min(nb * 2, dimi - 1);
      if (splitVpOf((vec2f(nfp) + 0.5) / dim) != myVp) { continue; }
    }
    let tIdx = cIdx + d * strideIdx;
    let s = rbRefl[tIdx];
    if (s.w <= 0.0 || !ok3(s.rgb)) { continue; }
    let ng = rbGeo[tIdx];
    let ndep = ng.x;
    if (ndep < 0.0) { continue; }
    let nn = ng.yzw;
    let wDep = exp(-abs(ndep - dep) / tol);
    let ndot = max(dot(nrm, nn), 0.0);
    let sameFloor = isFloor && nn.y > 0.72;
    let wNorm = select(pow8(ndot), ndot * ndot, sameFloor);
    let w = exp(-f32(d * d) * inv2Sig2) * wDep * wNorm;
    acc += s.rgb * w;
    wSum += w;
  }
  textureStore(outRefl, hp, vec4f(acc / max(wSum, 1e-4), 1.0));
}

@compute @workgroup_size(16, 8, 1)
fn csReflBlurH(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wid: vec3u,
) {
  let hdim = vec2i(textureDimensions(inRefl));
  let dimi = vec2i(textureDimensions(curDepth));
  let baseX = i32(wid.x) * 16 - 4;
  let gy = clamp(i32(wid.y) * 8 + i32(lid.y), 0, hdim.y - 1);
  let lx = i32(lid.x);
  let ly = i32(lid.y);
  rbLoadTile(ly * 24 + lx, vec2i(baseX + lx, gy), hdim, dimi);
  if (lx < 8) {
    rbLoadTile(ly * 24 + lx + 16, vec2i(baseX + lx + 16, gy), hdim, dimi);
  }
  workgroupBarrier();
  rbFilterCenter(vec2i(gid.xy), ly * 24 + (lx + 4), 1, vec2i(1, 0), hdim, dimi);
}

@compute @workgroup_size(8, 16, 1)
fn csReflBlurV(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wid: vec3u,
) {
  let hdim = vec2i(textureDimensions(inRefl));
  let dimi = vec2i(textureDimensions(curDepth));
  let baseY = i32(wid.y) * 16 - 4;
  let gx = clamp(i32(wid.x) * 8 + i32(lid.x), 0, hdim.x - 1);
  let lx = i32(lid.x);
  let ly = i32(lid.y);
  rbLoadTile(ly * 8 + lx, vec2i(gx, baseY + ly), hdim, dimi);
  if (ly < 8) {
    rbLoadTile((ly + 16) * 8 + lx, vec2i(gx, baseY + ly + 16), hdim, dimi);
  }
  workgroupBarrier();
  rbFilterCenter(vec2i(gid.xy), (ly + 4) * 8 + lx, 8, vec2i(0, 1), hdim, dimi);
}
`;

// Linear HDR combine (quality 1 & 3): single-pass bilateral upsample of half-res shadow & pre-filtered reflection + combine
export const COMP_Q1 = U_STRUCT + COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var direct: texture_2d<f32>;
@group(0) @binding(1) var curDiff: texture_2d<f32>;
@group(0) @binding(2) var curSpecF: texture_2d<f32>;
@group(0) @binding(3) var alb: texture_2d<f32>;
@group(0) @binding(4) var curNormRgh: texture_2d<f32>;
@group(0) @binding(5) var curDepth: texture_depth_2d;
@group(0) @binding(6) var shadowTex: texture_2d<f32>;
@group(0) @binding(7) var reflTex: texture_2d<f32>;
@group(0) @binding(8) var<uniform> u: U;
@group(0) @binding(9) var outHdr: texture_storage_2d<rgba16float, write>;
` + SPLIT_HELPERS + /* wgsl */ `

@compute @workgroup_size(8, 8, 1)
fn csQ1(@builtin(global_invocation_id) gid: vec3u) {
  let px = vec2i(gid.xy);
  let dimi = vec2i(textureDimensions(direct));
  if (any(px >= dimi)) { return; }
  let dim = vec2f(dimi);
  let myVp = splitVpOf((vec2f(px) + 0.5) / dim);
  let d = textureLoad(direct, px, 0).rgb;
  let dep = loadDep(curDepth, px);
  if (dep < 0.0) {
    textureStore(outHdr, px, vec4f(d, 1.0));
    return;
  }

  let e3 = textureLoad(curDiff, px, 0).rgb;
  let csF = textureLoad(curSpecF, px, 0);
  let nr = textureLoad(curNormRgh, px, 0);
  let rgh = nr.z;
  let nrm = octDecode(nr.xy * 2.0 - 1.0);

  let gd = vec2i(textureDimensions(shadowTex));
  let hb = px / 2;
  let tol = 0.02 * dep + 0.05;
  let wantRefl = u.gridDim.w > 0.5 && rgh < 0.44 && lum(csF.rgb) > 0.012;
  let sr = smoothstep(0.03, 0.42, rgh);
  let distBlur = smoothstep(12.0, 40.0, dep);
  let blurAmt = max(sr, distBlur * 0.65);
  let reflInvSig = 1.0 / (2.8 + blurAmt * 24.0);
  let isFloor = nrm.y > 0.72;

  var shAcc = vec3f(0.0); var shW = 0.0;
  var rfAcc = vec3f(0.0); var rfW = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nb = clamp(hb + vec2i(i, j), vec2i(0), gd - 1);
      let nfp = min(nb * 2, dimi - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(nfp) + 0.5) / dim) != myVp) { continue; }
      let ndep = loadDep(curDepth, nfp);
      if (ndep < 0.0) { continue; }
      let nn = octDecode(textureLoad(curNormRgh, nfp, 0).xy * 2.0 - 1.0);
      let dpx = vec2f(nfp - px);
      let d2 = dot(dpx, dpx);
      let wDep = exp(-abs(ndep - dep) / tol);
      let ndot = max(dot(nrm, nn), 0.0);
      let wEdge = wDep * pow16(ndot);

      let sh = textureLoad(shadowTex, nb, 0);
      if (sh.w > 0.0 && ok3(sh.rgb)) {
        let ws = exp(-d2 * 0.45) * wEdge;
        shAcc += sh.rgb * ws; shW += ws;
      }
      if (wantRefl) {
        let rf = textureLoad(reflTex, nb, 0);
        if (rf.w > 0.0 && ok3(rf.rgb)) {
          let nd2 = ndot * ndot;
          let nd4 = nd2 * nd2;
          let sameFloor = isFloor && nn.y > 0.72;
          let wNormR = select(mix(nd4 * nd4 * nd4 * nd4, nd4, blurAmt), mix(nd4, nd2, blurAmt), sameFloor);
          let wr = exp(-d2 * reflInvSig) * wDep * wNormR;
          rfAcc += rf.rgb * wr; rfW += wr;
        }
      }
    }
  }
  var e = e3;
  if (shW > 1e-4) { e = max(e - shAcc / shW, vec3f(0.0)); }
  let ambSpec = csF.rgb * (vec3f(0.025, 0.022, 0.035) + e * 0.12);
  var es = ambSpec;
  if (wantRefl && rfW > 1e-4) {
    es = mix(csF.rgb * (rfAcc / rfW), ambSpec, smoothstep(0.28, 0.44, rgh));
  }
  let a = textureLoad(alb, px, 0).rgb;
  textureStore(outHdr, px, vec4f(d + (a * a * e + es) * csF.a, 1.0));
}
`;

// Linear HDR combine (quality 2): vertical bilateral filter with 8x16 workgroup SRAM tile cache + combine
export const COMP_V = U_STRUCT + COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var direct: texture_2d<f32>;
@group(0) @binding(1) var curNormRgh: texture_2d<f32>;
@group(0) @binding(2) var curSpecF: texture_2d<f32>;
@group(0) @binding(3) var alb: texture_2d<f32>;
@group(0) @binding(4) var curDepth: texture_depth_2d;
@group(0) @binding(5) var inDiffH: texture_2d<f32>;
@group(0) @binding(6) var inSpecH: texture_2d<f32>;
@group(0) @binding(7) var<uniform> u: U;
@group(0) @binding(8) var outHdr: texture_storage_2d<rgba16float, write>;

var<workgroup> tileDiff: array<vec4f, 128>; // 8x16 vertical tile (8 inner + 4 top + 4 bottom halo)
var<workgroup> tileGeo: array<vec4f, 128>;  // .x = depth, .yzw = decoded unit normal
var<workgroup> tileRgh: array<f32, 128>;    // roughness
` + SPLIT_HELPERS + /* wgsl */ `

@compute @workgroup_size(8, 8, 1)
fn csV(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wid: vec3u,
) {
  let dimi = vec2i(textureDimensions(direct));
  let baseY = i32(wid.y) * 8 - 4;
  let gx = clamp(i32(wid.x) * 8 + i32(lid.x), 0, dimi.x - 1);
  let lx = i32(lid.x);

  // Unconditional 2-texel-per-thread tile load before barrier (zero divergent control flow)
  for (var it = 0; it < 2; it++) {
    let ty = i32(lid.y) + it * 8;
    let q = vec2i(gx, clamp(baseY + ty, 0, dimi.y - 1));
    let idx = ty * 8 + lx;
    let d = loadDep(curDepth, q);
    let nr = textureLoad(curNormRgh, q, 0);
    let n = select(vec3f(0.0, 1.0, 0.0), octDecode(nr.xy * 2.0 - 1.0), d >= 0.0);
    tileGeo[idx] = vec4f(d, n.x, n.y, n.z);
    tileDiff[idx] = textureLoad(inDiffH, q, 0);
    tileRgh[idx] = nr.z;
  }

  workgroupBarrier();

  let px = vec2i(gid.xy);
  if (any(px >= dimi)) { return; }

  let dim = vec2f(dimi);
  let myVp = splitVpOf((vec2f(px) + 0.5) / dim);
  let d3 = textureLoad(direct, px, 0).rgb;
  let cy = i32(lid.y) + 4;
  let cIdx = cy * 8 + lx;
  let geo = tileGeo[cIdx];
  let dep = geo.x;
  if (dep < 0.0) {
    textureStore(outHdr, px, vec4f(d3, 1.0));
    return;
  }

  let c = tileDiff[cIdx];
  let cs = textureLoad(inSpecH, px, 0).rgb;
  let rough = tileRgh[cIdx];
  let nrm = geo.yzw;
  let tol = 0.015 * dep + 0.04;

  let hn = max(c.w, 1.0);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / hn, 0.3, 1.0);
  var e = c.rgb; var w = 1.0;
  for (var dy = -2; dy <= 2; dy++) {
    if (dy == 0) { continue; }
    let off = dy * stride;
    let qy = clamp(px.y + off, 0, dimi.y - 1);
    if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(f32(px.x), f32(qy)) + 0.5) / dim) != myVp) { continue; }
    let tIdx = (cy + off) * 8 + lx;
    let gq = tileGeo[tIdx];
    let dq = gq.x;
    if (dq < 0.0) { continue; }
    let nq = gq.yzw;
    let k = exp(-f32(dy * dy) * 0.35) * exp(-abs(dq - dep) / tol) * pow8(max(dot(nrm, nq), 0.0)) * nb;
    e += tileDiff[tIdx].rgb * k; w += k;
  }

  var es = cs; var ws = 1.0;
  if (u.gridDim.w > 0.5 && rough > 0.08 && rough < 0.44) {
    let sr = smoothstep(0.08, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 4.0) * scale;
    for (var dy = -2; dy <= 2; dy++) {
      if (dy == 0) { continue; }
      let off = i32(round(f32(dy) * sstride));
      let qy = clamp(px.y + off, 0, dimi.y - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(f32(px.x), f32(qy)) + 0.5) / dim) != myVp) { continue; }
      var dq: f32;
      var nq: vec3f;
      if (abs(off) <= 4) {
        let gq = tileGeo[(cy + off) * 8 + lx];
        dq = gq.x;
        nq = gq.yzw;
      } else {
        let q = vec2i(px.x, qy);
        dq = loadDep(curDepth, q);
        nq = octDecode(textureLoad(curNormRgh, q, 0).xy * 2.0 - 1.0);
      }
      if (dq < 0.0) { continue; }
      let k = exp(-f32(dy * dy) * 0.3) * exp(-abs(dq - dep) / tol) * pow16(max(dot(nrm, nq), 0.0)) * sr;
      es += textureLoad(inSpecH, vec2i(px.x, qy), 0).rgb * k; ws += k;
    }
  }
  let a = textureLoad(alb, px, 0).rgb;
  let s4 = textureLoad(curSpecF, px, 0);
  let diffE = e / w;
  let useRefl = u.gridDim.w > 0.5 && rough < 0.44 && lum(s4.rgb) > 0.012;
  let specFinal = select(s4.rgb * (vec3f(0.025, 0.022, 0.035) + diffE * 0.12), es / ws, useRefl);
  textureStore(outHdr, px, vec4f(d3 + (a * a * diffE + specFinal) * s4.a, 1.0));
}
`;

export const COMPOSITE = COMP_V;

export const BLOOM_DOWN = COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;

fn tap(uv: vec2f) -> vec3f { return min(textureSampleLevel(src, samp, uv, 0.0).rgb, vec3f(64.0)); }
fn down(uv: vec2f, karis: bool) -> vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let e = tap(uv);
  let j = tap(uv + t * vec2f(-1.0, -1.0)); let k = tap(uv + t * vec2f(1.0, -1.0));
  let l = tap(uv + t * vec2f(-1.0,  1.0)); let m = tap(uv + t * vec2f(1.0,  1.0));
  let b = tap(uv + t * vec2f( 0.0, -2.0)); let d = tap(uv + t * vec2f(-2.0, 0.0));
  let f = tap(uv + t * vec2f( 2.0,  0.0)); let h = tap(uv + t * vec2f( 0.0, 2.0));
  if (!karis) {
    return vec4f(e * 0.25 + (j + k + l + m) * 0.125 + (b + d + f + h) * 0.0625, 1.0);
  }
  let g0 = (j + k + l + m) * 0.25;
  let g1 = (e + b + d + j) * 0.25; let g2 = (e + b + f + k) * 0.25;
  let g3 = (e + d + h + l) * 0.25; let g4 = (e + f + h + m) * 0.25;
  let w0 = 0.5 / (1.0 + lum(g0)); let w1 = 0.125 / (1.0 + lum(g1)); let w2 = 0.125 / (1.0 + lum(g2));
  let w3 = 0.125 / (1.0 + lum(g3)); let w4 = 0.125 / (1.0 + lum(g4));
  return vec4f((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
}

@compute @workgroup_size(8, 8, 1)
fn csDown(@builtin(global_invocation_id) gid: vec3u) {
  let px = vec2i(gid.xy);
  let dd = vec2i(textureDimensions(dst));
  if (any(px >= dd)) { return; }
  let uv = (vec2f(px) + 0.5) / vec2f(dd);
  textureStore(dst, px, down(uv, false));
}

@compute @workgroup_size(8, 8, 1)
fn csDownKaris(@builtin(global_invocation_id) gid: vec3u) {
  let px = vec2i(gid.xy);
  let dd = vec2i(textureDimensions(dst));
  if (any(px >= dd)) { return; }
  let uv = (vec2f(px) + 0.5) / vec2f(dd);
  textureStore(dst, px, down(uv, true));
}
`;

export const BLOOM_UP = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var hi: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn csUp(@builtin(global_invocation_id) gid: vec3u) {
  let px = vec2i(gid.xy);
  let dd = vec2i(textureDimensions(dst));
  if (any(px >= dd)) { return; }
  let uv = (vec2f(px) + 0.5) / vec2f(dd);
  let h = 0.5 / vec2f(textureDimensions(src));
  let s = (textureSampleLevel(src, samp, uv + vec2f(-h.x, -h.y), 0.0).rgb
         + textureSampleLevel(src, samp, uv + vec2f( h.x, -h.y), 0.0).rgb
         + textureSampleLevel(src, samp, uv + vec2f(-h.x,  h.y), 0.0).rgb
         + textureSampleLevel(src, samp, uv + vec2f( h.x,  h.y), 0.0).rgb) * 0.25;
  textureStore(dst, px, vec4f(textureLoad(hi, px, 0).rgb + s, 1.0));
}
`;

export const FINAL = U_STRUCT + COMMON_VS + COMMON_MATH + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
struct Post { bloom: vec4f, out: vec4f };
@group(0) @binding(4) var<uniform> post: Post;
` + SPLIT_HELPERS + /* wgsl */ `

fn sampleCR(uv: vec2f, ts: vec2f, uvMin: vec2f, uvMax: vec2f) -> vec3f {
  let sp = uv * ts;
  let tp = floor(sp - 0.5) + 0.5;
  let f = sp - tp;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let halfPx = 0.5 / ts;
  let lo = uvMin + halfPx;
  let hi = uvMax - halfPx;
  let t0 = clamp((tp - 1.0) / ts, lo, hi);
  let t3 = clamp((tp + 2.0) / ts, lo, hi);
  let t12 = clamp((tp + w2 / w12) / ts, lo, hi);
  var c = vec3f(0.0);
  c += textureSampleLevel(hdr, samp, vec2f(t12.x, t0.y), 0.0).rgb * (w12.x * w0.y);
  c += textureSampleLevel(hdr, samp, vec2f(t0.x, t12.y), 0.0).rgb * (w0.x * w12.y);
  c += textureSampleLevel(hdr, samp, vec2f(t12.x, t12.y), 0.0).rgb * (w12.x * w12.y);
  c += textureSampleLevel(hdr, samp, vec2f(t3.x, t12.y), 0.0).rgb * (w3.x * w12.y);
  c += textureSampleLevel(hdr, samp, vec2f(t12.x, t3.y), 0.0).rgb * (w12.x * w3.y);
  let wSum = 1.0 - (w0.x + w3.x) * (w0.y + w3.y);
  return max(c / max(wSum, 1e-4), vec3f(0.0));
}
fn toPercep(c: vec3f, ex: f32) -> vec3f {
  let x = max(c * ex, vec3f(0.0));
  return sqrt(x / (vec3f(1.0) + x));
}
fn fromPercep(p: vec3f, ex: f32) -> vec3f {
  let q = max(p, vec3f(0.0));
  let y2 = min(q * q, vec3f(0.99999));
  return y2 / (max(vec3f(1.0) - y2, vec3f(1e-5)) * ex);
}
fn easuGrad(dir: ptr<function, vec2f>, len: ptr<function, f32>, w: f32, lC: f32, lW: f32, lE: f32, lN: f32, lS: f32) {
  let dx = lE - lW;
  let lenX = max(abs(lE - lC), abs(lC - lW));
  let gx = clamp(abs(dx) / max(lenX, 1e-4), 0.0, 1.0);
  let dy = lS - lN;
  let lenY = max(abs(lS - lC), abs(lC - lN));
  let gy = clamp(abs(dy) / max(lenY, 1e-4), 0.0, 1.0);
  *dir += vec2f(dx, dy) * w;
  *len += (gx * gx + gy * gy) * 0.5 * w;
}
fn easuTap(acc: ptr<function, vec3f>, wSum: ptr<function, f32>, off: vec2f, dir: vec2f, len2: vec2f, lob: f32, clp: f32, c: vec3f) {
  // Rotate offset into local edge frame (v.x along gradient, v.y along edge) and apply anisotropic Lanczos-2
  let v = vec2f(off.x * dir.x + off.y * dir.y, -off.x * dir.y + off.y * dir.x) * len2;
  let d2 = min(dot(v, v), clp);
  let wb = 0.4 * d2 - 1.0;
  let wa = lob * d2 - 1.0;
  let w = (1.5625 * wb * wb - 0.5625) * (wa * wa);
  *acc += c * w;
  *wSum += w;
}
// AMD FSR1-style 12-tap Edge-Adaptive Spatial Upsampling (EASU):
// Reconstructs crisp diagonal isometric walls, pipes & characters from 0.6x-0.75x with zero temporal ghosting
// and strict [min4, max4] anti-ringing clamping.
fn sampleEASU(uv: vec2f, ts: vec2f, uvMin: vec2f, uvMax: vec2f) -> vec3f {
  let dimi = vec2i(ts);
  let vpMin = clamp(vec2i(ceil(uvMin * ts - 0.5)), vec2i(0), dimi - vec2i(1));
  let vpMax = clamp(vec2i(ceil(uvMax * ts - 0.5)) - vec2i(1), vpMin, dimi - vec2i(1));
  let sp = uv * ts - 0.5;
  let p = vec2i(floor(sp));
  let f = sp - vec2f(p);

  let cB = max(textureLoad(hdr, clamp(p + vec2i( 0, -1), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cC = max(textureLoad(hdr, clamp(p + vec2i( 1, -1), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cE = max(textureLoad(hdr, clamp(p + vec2i(-1,  0), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cF = max(textureLoad(hdr, clamp(p + vec2i( 0,  0), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cG = max(textureLoad(hdr, clamp(p + vec2i( 1,  0), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cH = max(textureLoad(hdr, clamp(p + vec2i( 2,  0), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cI = max(textureLoad(hdr, clamp(p + vec2i(-1,  1), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cJ = max(textureLoad(hdr, clamp(p + vec2i( 0,  1), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cK = max(textureLoad(hdr, clamp(p + vec2i( 1,  1), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cL = max(textureLoad(hdr, clamp(p + vec2i( 2,  1), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cN = max(textureLoad(hdr, clamp(p + vec2i( 0,  2), vpMin, vpMax), 0).rgb, vec3f(0.0));
  let cO = max(textureLoad(hdr, clamp(p + vec2i( 1,  2), vpMin, vpMax), 0).rgb, vec3f(0.0));

  let ex = max(u.misc.x, 1e-4);
  let lB = lum(toPercep(cB, ex)); let lC = lum(toPercep(cC, ex));
  let lE = lum(toPercep(cE, ex)); let lF = lum(toPercep(cF, ex));
  let lG = lum(toPercep(cG, ex)); let lH = lum(toPercep(cH, ex));
  let lI = lum(toPercep(cI, ex)); let lJ = lum(toPercep(cJ, ex));
  let lK = lum(toPercep(cK, ex)); let lL = lum(toPercep(cL, ex));
  let lN = lum(toPercep(cN, ex)); let lO = lum(toPercep(cO, ex));

  var dir = vec2f(0.0);
  var elen = 0.0;
  easuGrad(&dir, &elen, (1.0 - f.x) * (1.0 - f.y), lF, lE, lG, lB, lJ);
  easuGrad(&dir, &elen, f.x * (1.0 - f.y),         lG, lF, lH, lC, lK);
  easuGrad(&dir, &elen, (1.0 - f.x) * f.y,         lJ, lI, lK, lF, lN);
  easuGrad(&dir, &elen, f.x * f.y,                 lK, lJ, lL, lG, lO);

  let d2 = dot(dir, dir);
  let dirN = select(vec2f(1.0, 0.0), dir * inverseSqrt(d2), d2 > 1e-6);
  let el = clamp(elen * elen, 0.0, 1.0);
  // Stretch kernel along edge (dirN perpendicular) and tighten across edge (dirN)
  let stretch = 1.0 / max(max(abs(dirN.x), abs(dirN.y)), 0.7071);
  let len2 = vec2f(1.0 + (stretch - 1.0) * el, 1.0 - 0.5 * el);
  let lob = 0.5 - 0.29 * el;
  let clp = 1.0 / lob;

  var acc = vec3f(0.0);
  var wSum = 0.0;
  easuTap(&acc, &wSum, vec2f( 0.0, -1.0) - f, dirN, len2, lob, clp, cB);
  easuTap(&acc, &wSum, vec2f( 1.0, -1.0) - f, dirN, len2, lob, clp, cC);
  easuTap(&acc, &wSum, vec2f(-1.0,  0.0) - f, dirN, len2, lob, clp, cE);
  easuTap(&acc, &wSum, vec2f( 0.0,  0.0) - f, dirN, len2, lob, clp, cF);
  easuTap(&acc, &wSum, vec2f( 1.0,  0.0) - f, dirN, len2, lob, clp, cG);
  easuTap(&acc, &wSum, vec2f( 2.0,  0.0) - f, dirN, len2, lob, clp, cH);
  easuTap(&acc, &wSum, vec2f(-1.0,  1.0) - f, dirN, len2, lob, clp, cI);
  easuTap(&acc, &wSum, vec2f( 0.0,  1.0) - f, dirN, len2, lob, clp, cJ);
  easuTap(&acc, &wSum, vec2f( 1.0,  1.0) - f, dirN, len2, lob, clp, cK);
  easuTap(&acc, &wSum, vec2f( 2.0,  1.0) - f, dirN, len2, lob, clp, cL);
  easuTap(&acc, &wSum, vec2f( 0.0,  2.0) - f, dirN, len2, lob, clp, cN);
  easuTap(&acc, &wSum, vec2f( 1.0,  2.0) - f, dirN, len2, lob, clp, cO);

  let cMin4 = min(min(cF, cG), min(cJ, cK));
  let cMax4 = max(max(cF, cG), max(cJ, cK));
  return clamp(acc / max(wSum, 1e-4), cMin4, cMax4);
}
fn casSharpen(c: vec3f, uv: vec2f, ts: vec2f, uvMin: vec2f, uvMax: vec2f, strength: f32) -> vec3f {
  let px = 0.75 / ts;
  let halfPx = 0.5 / ts;
  let lo = uvMin + halfPx;
  let hi = uvMax - halfPx;
  let n = max(textureSampleLevel(hdr, samp, clamp(uv + vec2f(0.0, -px.y), lo, hi), 0.0).rgb, vec3f(0.0));
  let s = max(textureSampleLevel(hdr, samp, clamp(uv + vec2f(0.0,  px.y), lo, hi), 0.0).rgb, vec3f(0.0));
  let w = max(textureSampleLevel(hdr, samp, clamp(uv + vec2f(-px.x, 0.0), lo, hi), 0.0).rgb, vec3f(0.0));
  let e = max(textureSampleLevel(hdr, samp, clamp(uv + vec2f( px.x, 0.0), lo, hi), 0.0).rgb, vec3f(0.0));
  let ex = max(u.misc.x, 1e-4);
  let pc = toPercep(c, ex);
  let pn = toPercep(n, ex);
  let ps = toPercep(s, ex);
  let pw = toPercep(w, ex);
  let pe = toPercep(e, ex);
  let lc = lum(pc);
  let ln = lum(pn);
  let ls = lum(ps);
  let lw = lum(pw);
  let le = lum(pe);
  let lMin = min(lc, min(min(ln, ls), min(lw, le)));
  let lMax = max(lc, max(max(ln, ls), max(lw, le)));
  // Subtle filmic RCAS sharpening: crisps upscaled edges without turning reflections or dark textures gritty
  let amp = sqrt(clamp(min(lMin + 0.05, 1.0 - lMax) / max(lMax, 0.06), 0.0, 1.0));
  let weight = -amp * mix(0.05, 0.13, clamp(strength, 0.0, 1.0));
  let pSharp = (pc + weight * (pn + ps + pw + pe)) / max(1.0 + 4.0 * weight, 1e-3);
  let cMin = min(c, min(min(n, s), min(w, e)));
  let cMax = max(c, max(max(n, s), max(w, e)));
  return clamp(fromPercep(pSharp, ex), cMin, cMax);
}
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn hash21(p: vec2f) -> f32 { var q = fract(p * vec2f(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }

@fragment fn fs(vin: VOut) -> @location(0) vec4f {
  let uv = vin.uv;
  let sv = splitView(uv);
  let ts = vec2f(textureDimensions(hdr));
  var col: vec3f;
  if (abs(ts.x - post.out.x) < 0.5 && abs(ts.y - post.out.y) < 0.5) {
    col = max(textureLoad(hdr, vec2i(vin.pos.xy), 0).rgb, vec3f(0.0));
  } else {
    col = select(sampleCR(uv, ts, sv.uvMin, sv.uvMax), sampleEASU(uv, ts, sv.uvMin, sv.uvMax), sv.isActive);
    let scale = clamp(1.0 - ts.x / max(post.out.x, 1.0), 0.0, 0.72);
    if (sv.isActive && scale > 1e-3) {
      let strength = clamp(scale * 1.35, 0.0, 1.0);
      col = casSharpen(col, uv, ts, sv.uvMin, sv.uvMax, strength);
    }
  }
  if (sv.isActive && post.bloom.x > 0.0) {
    let b = textureSampleLevel(bloom, samp, uv, 0.0).rgb / post.bloom.y;
    col = mix(col, b, post.bloom.x);
  }
  col *= u.misc.x;
  col = aces(col);
  col *= 1.0 - 0.25 * dot(sv.ndc * 0.7, sv.ndc * 0.7);
  col = pow(col, vec3f(1.0 / 2.2));
  if (sv.isActive) {
    col += (hash21(vin.pos.xy + vec2f(u.camPos.w * 60.0, 0.0)) - 0.5) * 0.012;
  }
  if (u.splitMeta.x > 1.5) {
    let dx = abs(vin.pos.x - post.out.x * 0.5);
    var dLine = dx;
    if (u.splitMeta.x > 3.0) {
      let dy = abs(vin.pos.y - post.out.y * 0.5);
      dLine = min(dLine, dy);
    }
    let core = 1.0 - smoothstep(0.6, 1.35, dLine);
    col = mix(col, vec3f(0.02, 0.04, 0.07), core * 0.88);
  }
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;
