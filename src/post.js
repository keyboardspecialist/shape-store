// Post-processing passes after the deferred SDF raymarch passes (see renderer.js):
//   temporal    - (q2) normal+depth-aware upsampling of half-res shadow/reflection and
//                 quarter-res GI buffers, plus 32-bit depth 2x2 temporal reprojection
//   denoiseH/V  - (q2) separable normal+depth-aware bilateral filter -> linear HDR
//   fsQ1        - (q1) single-pass normal+depth-aware upsample of half-res shadow & reflection -> HDR
//   fsFast      - (q0) zero-blur 1-tap combine -> HDR
//   bloom       - UV-exact 13-tap downsample chain + 4-tap bilinear upsample
//   final       - 1-tap native or 5-tap normalized Catmull-Rom upscale, bloom, exposure, tonemap, grain
import { SHADER } from './shader.js';

const U_STRUCT = SHADER.match(/struct U \{[\s\S]*?\n\};/)[0];
const COMMON = /* wgsl */ `
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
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

export const TEMPORAL = U_STRUCT + COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var curDirect: texture_2d<f32>; // .a = rough (+2 if dyn)
@group(0) @binding(2) var curDiff: texture_2d<f32>;   // .rgb = unshadowed diff, .a = octN.x
@group(0) @binding(3) var curSpecF: texture_2d<f32>;  // .rgb = F * specOcc, .a = octN.y
@group(0) @binding(4) var curDepth: texture_depth_2d;
@group(0) @binding(5) var prevDepth: texture_depth_2d;
@group(0) @binding(6) var histDiff: texture_2d<f32>;  // .rgb = accDiff, .a = integer history count
@group(0) @binding(7) var histSpec: texture_2d<f32>;  // .rgb = accSpec
@group(0) @binding(8) var giTex: texture_2d<f32>;     // quarter-res bounce (Lb, valid)
@group(0) @binding(9) var shadowTex: texture_2d<f32>; // half-res shadow delta (pickE*occ, valid)
@group(0) @binding(10) var reflTex: texture_2d<f32>;  // half-res reflection (Lr, valid)
struct TOut { @location(0) diff: vec4f, @location(1) spec: vec4f };
` + SPLIT_HELPERS + /* wgsl */ `

@fragment fn fs(vin: VOut) -> TOut {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(curDiff));
  let dim = vec2f(dimi);
  let uv = (vec2f(px) + 0.5) / dim;
  let sv = splitView(uv);
  let dep = loadDep(curDepth, px);
  var o: TOut;
  if (dep < 0.0 || !sv.isActive) { o.diff = vec4f(0.0); o.spec = vec4f(0.0); return o; }

  let cd = textureLoad(curDiff, px, 0);
  let csF = textureLoad(curSpecF, px, 0);
  let rghRaw = textureLoad(curDirect, px, 0).a;
  let dyn = rghRaw > 1.5;
  let rgh = rghRaw - select(0.0, 2.0, dyn);
  if (!ok3(cd.rgb) || !ok3(csF.rgb)) { o.diff = vec4f(0.0, 0.0, 0.0, 1.0); o.spec = vec4f(0.0, 0.0, 0.0, 1.0); return o; }
  let nrm = octDecode(vec2f(cd.a, csF.a));

  // 3x3 half-res bilateral loop upsamples shadow & reflection together
  let hdim = vec2i(textureDimensions(shadowTex));
  let hb = px / 2;
  let frameU = u32(u.frame.x);
  let tol = 0.02 * dep + 0.05;
  let wantRefl = u.gridDim.w > 0.5 && rgh < 0.44 && lum(csF.rgb) > 0.012;
  let sr = smoothstep(0.03, 0.42, rgh);
  let reflInvSig = 1.0 / (1.4 + sr * 10.0);

  var shAcc = vec3f(0.0); var shW = 0.0;
  var rfAcc = vec3f(0.0); var rfW = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nb = clamp(hb + vec2i(i, j), vec2i(0), hdim - 1);
      let nk = (frameU + u32(nb.x * 3 + nb.y * 5)) & 3u;
      let nfp = min(nb * 2 + vec2i(i32(nk & 1u), i32(nk >> 1u)), dimi - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(nfp) + 0.5) / dim) != sv.vp) { continue; }
      let ndep = loadDep(curDepth, nfp);
      if (ndep < 0.0) { continue; }
      let nn = octDecode(vec2f(textureLoad(curDiff, nfp, 0).a, textureLoad(curSpecF, nfp, 0).a));
      let dpx = vec2f(nfp - px);
      let d2 = dot(dpx, dpx);
      let wEdge = exp(-abs(ndep - dep) / tol) * pow16(max(dot(nrm, nn), 0.0));

      let sh = textureLoad(shadowTex, nb, 0);
      if (sh.w > 0.0 && ok3(sh.rgb)) {
        let ws = exp(-d2 * 0.45) * wEdge;
        shAcc += sh.rgb * ws; shW += ws;
      }
      if (wantRefl) {
        let rf = textureLoad(reflTex, nb, 0);
        if (rf.w > 0.0 && ok3(rf.rgb)) {
          let wr = exp(-d2 * reflInvSig) * wEdge;
          rfAcc += rf.rgb * wr; rfW += wr;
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
      let nn = octDecode(vec2f(textureLoad(curDiff, nfp, 0).a, textureLoad(curSpecF, nfp, 0).a));
      let dpx = vec2f(nfp - px);
      let d2 = dot(dpx, dpx);
      let wg = exp(-d2 * 0.045) * exp(-abs(ndep - dep) / tol) * pow8(max(dot(nrm, nn), 0.0));
      giAcc += g.rgb * wg; giW += wg;
    }
  }
  var curD = cd.rgb;
  if (shW > 1e-4) { curD = max(curD - shAcc / shW, vec3f(0.0)); }
  if (giW > 1e-4) { curD += giAcc / giW; }

  let ambSpec = csF.rgb * (vec3f(0.025, 0.022, 0.035) + curD * 0.12);
  var curS = ambSpec;
  if (wantRefl && rfW > 1e-4) {
    let Lr = rfAcc / rfW;
    curS = mix(csF.rgb * Lr, ambSpec, smoothstep(0.30, 0.44, rgh));
  }

  // 32-bit reprojection + manual 2x2 depth-aware gather
  var ok = !dyn && u.frame.w < 0.5;
  var hd = vec4f(0.0); var hs = vec3f(0.0);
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
        var hdAcc = vec4f(0.0); var hsAcc = vec3f(0.0); var wSum = 0.0;
        for (var oy = 0; oy <= 1; oy++) {
          let wy = select(1.0 - frac.y, frac.y, oy == 1);
          for (var ox = 0; ox <= 1; ox++) {
            let q = clamp(base + vec2i(ox, oy), vpMinPx, vpMaxPx);
            let hdep = loadDep(prevDepth, q);
            if (hdep > 0.0 && abs(hdep - expect) < htol) {
              let bw = select(1.0 - frac.x, frac.x, ox == 1) * wy;
              hdAcc += textureLoad(histDiff, q, 0) * bw;
              hsAcc += textureLoad(histSpec, q, 0).rgb * bw;
              wSum += bw;
            }
          }
        }
        if (wSum > 0.01) {
          hd = hdAcc / wSum;
          hs = hsAcc / wSum;
          ok = ok3(hd.rgb) && ok3(hs);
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
  o.diff = vec4f(mix(hd.rgb, curD, 1.0 / n), n);
  // temporal convergence on half-res rotating reflections (settles in ~3-4 frames, clamps spikes)
  if (ok && wantRefl) {
    let hsc = clamp(hs, curS * 0.35 - vec3f(0.02), curS * 2.5 + vec3f(0.05));
    o.spec = vec4f(mix(hsc, curS, 0.35), 1.0);
  } else {
    o.spec = vec4f(curS, 1.0);
  }
  return o;
}
`;

// Separable 1D horizontal bilateral filter (quality 2)
export const DENOISE_H = U_STRUCT + COMMON + /* wgsl */ `
@group(0) @binding(0) var curDirect: texture_2d<f32>;
@group(0) @binding(1) var curDiffN: texture_2d<f32>;
@group(0) @binding(2) var curSpecN: texture_2d<f32>;
@group(0) @binding(3) var curDepth: texture_depth_2d;
@group(0) @binding(4) var inDiff: texture_2d<f32>;
@group(0) @binding(5) var inSpec: texture_2d<f32>;
@group(0) @binding(6) var<uniform> u: U;

struct HOut { @location(0) diff: vec4f, @location(1) spec: vec4f };
` + SPLIT_HELPERS + /* wgsl */ `

@fragment fn fsH(vin: VOut) -> HOut {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(curDepth));
  let dim = vec2f(dimi);
  let myVp = splitVpOf((vec2f(px) + 0.5) / dim);
  let dep = loadDep(curDepth, px);
  let c = textureLoad(inDiff, px, 0);
  let cs = textureLoad(inSpec, px, 0).rgb;
  var o: HOut;
  if (dep < 0.0) { o.diff = c; o.spec = vec4f(cs, 1.0); return o; }

  let rghRaw = textureLoad(curDirect, px, 0).a;
  let rough = rghRaw - select(0.0, 2.0, rghRaw > 1.5);
  let nrm = octDecode(vec2f(textureLoad(curDiffN, px, 0).a, textureLoad(curSpecN, px, 0).a));
  let tol = 0.015 * dep + 0.04;

  let hn = max(c.w, 1.0);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / hn, 0.3, 1.0);
  var e = c.rgb; var w = 1.0;
  for (var dx = -2; dx <= 2; dx++) {
    if (dx == 0) { continue; }
    let q = clamp(px + vec2i(dx * stride, 0), vec2i(0), dimi - 1);
    if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(q) + 0.5) / dim) != myVp) { continue; }
    let dq = loadDep(curDepth, q);
    if (dq < 0.0) { continue; }
    let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
    let k = exp(-f32(dx * dx) * 0.35) * exp(-abs(dq - dep) / tol) * pow8(max(dot(nrm, nq), 0.0)) * nb;
    e += textureLoad(inDiff, q, 0).rgb * k; w += k;
  }
  o.diff = vec4f(e / w, c.w);

  // glossy reflection smoothing (half-res upsample already handles subtle gloss; only widen medium-rough)
  var es = cs; var ws = 1.0;
  if (rough > 0.1 && rough < 0.44) {
    let sr = smoothstep(0.1, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 4.0) * scale;
    for (var dx = -2; dx <= 2; dx++) {
      if (dx == 0) { continue; }
      let q = clamp(px + vec2i(i32(round(f32(dx) * sstride)), 0), vec2i(0), dimi - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(q) + 0.5) / dim) != myVp) { continue; }
      let dq = loadDep(curDepth, q);
      if (dq < 0.0) { continue; }
      let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
      let k = exp(-f32(dx * dx) * 0.3) * exp(-abs(dq - dep) / tol) * pow16(max(dot(nrm, nq), 0.0)) * sr;
      es += textureLoad(inSpec, q, 0).rgb * k; ws += k;
    }
  }
  o.spec = vec4f(es / ws, 1.0);
  return o;
}
`;

// Linear HDR combine passes:
//   fsFast - q0: zero-blur 1-tap combine
//   fsQ1   - q1: single-pass bilateral upsample of half-res shadow & reflection + combine
//   fsV    - q2: vertical bilateral filter + combine
export const COMPOSITE = U_STRUCT + COMMON + /* wgsl */ `
@group(0) @binding(0) var direct: texture_2d<f32>;
@group(0) @binding(1) var curDiffN: texture_2d<f32>;
@group(0) @binding(2) var curSpecN: texture_2d<f32>;
@group(0) @binding(3) var alb: texture_2d<f32>;
@group(0) @binding(4) var curDepth: texture_depth_2d;
@group(0) @binding(5) var inDiffH: texture_2d<f32>;
@group(0) @binding(6) var inSpecH: texture_2d<f32>;
@group(0) @binding(7) var shadowTex: texture_2d<f32>;
@group(0) @binding(8) var reflTex: texture_2d<f32>;
@group(0) @binding(9) var<uniform> u: U;
` + SPLIT_HELPERS + /* wgsl */ `

@fragment fn fsFast(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let d = textureLoad(direct, px, 0).rgb;
  let e = textureLoad(curDiffN, px, 0).rgb;
  let s = textureLoad(curSpecN, px, 0).rgb;
  let a = textureLoad(alb, px, 0);
  return vec4f(d + (a.rgb * a.rgb * e + s) * a.w, 1.0);
}

@fragment fn fsQ1(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(direct));
  let dim = vec2f(dimi);
  let myVp = splitVpOf((vec2f(px) + 0.5) / dim);
  let d4 = textureLoad(direct, px, 0);
  let dep = loadDep(curDepth, px);
  if (dep < 0.0) { return vec4f(d4.rgb, 1.0); }

  let e4 = textureLoad(curDiffN, px, 0);
  let csF = textureLoad(curSpecN, px, 0);
  let rgh = d4.a - select(0.0, 2.0, d4.a > 1.5);
  let nrm = octDecode(vec2f(e4.a, csF.a));

  let gd = vec2i(textureDimensions(shadowTex));
  let hb = px / 2;
  let tol = 0.02 * dep + 0.05;
  let wantRefl = u.gridDim.w > 0.5 && rgh < 0.44 && lum(csF.rgb) > 0.012;
  let sr = smoothstep(0.03, 0.42, rgh);
  let reflInvSig = 1.0 / (1.2 + sr * 14.0);

  var shAcc = vec3f(0.0); var shW = 0.0;
  var rfAcc = vec3f(0.0); var rfW = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nb = clamp(hb + vec2i(i, j), vec2i(0), gd - 1);
      let nfp = min(nb * 2, dimi - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(nfp) + 0.5) / dim) != myVp) { continue; }
      let ndep = loadDep(curDepth, nfp);
      if (ndep < 0.0) { continue; }
      let nn = octDecode(vec2f(textureLoad(curDiffN, nfp, 0).a, textureLoad(curSpecN, nfp, 0).a));
      let dpx = vec2f(nfp - px);
      let d2 = dot(dpx, dpx);
      let wEdge = exp(-abs(ndep - dep) / tol) * pow16(max(dot(nrm, nn), 0.0));

      let sh = textureLoad(shadowTex, nb, 0);
      if (sh.w > 0.0 && ok3(sh.rgb)) {
        let ws = exp(-d2 * 0.45) * wEdge;
        shAcc += sh.rgb * ws; shW += ws;
      }
      if (wantRefl) {
        let rf = textureLoad(reflTex, nb, 0);
        if (rf.w > 0.0 && ok3(rf.rgb)) {
          let wr = exp(-d2 * reflInvSig) * wEdge;
          rfAcc += rf.rgb * wr; rfW += wr;
        }
      }
    }
  }
  var e = e4.rgb;
  if (shW > 1e-4) { e = max(e - shAcc / shW, vec3f(0.0)); }
  let ambSpec = csF.rgb * (vec3f(0.025, 0.022, 0.035) + e * 0.12);
  var es = ambSpec;
  if (wantRefl && rfW > 1e-4) {
    es = mix(csF.rgb * (rfAcc / rfW), ambSpec, smoothstep(0.30, 0.44, rgh));
  }
  let a = textureLoad(alb, px, 0);
  return vec4f(d4.rgb + (a.rgb * a.rgb * e + es) * a.w, 1.0);
}

@fragment fn fsV(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(direct));
  let dim = vec2f(dimi);
  let myVp = splitVpOf((vec2f(px) + 0.5) / dim);
  let d4 = textureLoad(direct, px, 0);
  let dep = loadDep(curDepth, px);
  if (dep < 0.0) { return vec4f(d4.rgb, 1.0); }

  let c = textureLoad(inDiffH, px, 0);
  let cs = textureLoad(inSpecH, px, 0).rgb;
  let rough = d4.a - select(0.0, 2.0, d4.a > 1.5);
  let nrm = octDecode(vec2f(textureLoad(curDiffN, px, 0).a, textureLoad(curSpecN, px, 0).a));
  let tol = 0.015 * dep + 0.04;

  let hn = max(c.w, 1.0);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / hn, 0.3, 1.0);
  var e = c.rgb; var w = 1.0;
  for (var dy = -2; dy <= 2; dy++) {
    if (dy == 0) { continue; }
    let q = clamp(px + vec2i(0, dy * stride), vec2i(0), dimi - 1);
    if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(q) + 0.5) / dim) != myVp) { continue; }
    let dq = loadDep(curDepth, q);
    if (dq < 0.0) { continue; }
    let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
    let k = exp(-f32(dy * dy) * 0.35) * exp(-abs(dq - dep) / tol) * pow8(max(dot(nrm, nq), 0.0)) * nb;
    e += textureLoad(inDiffH, q, 0).rgb * k; w += k;
  }

  var es = cs; var ws = 1.0;
  if (rough > 0.1 && rough < 0.44) {
    let sr = smoothstep(0.1, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 4.0) * scale;
    for (var dy = -2; dy <= 2; dy++) {
      if (dy == 0) { continue; }
      let q = clamp(px + vec2i(0, i32(round(f32(dy) * sstride))), vec2i(0), dimi - 1);
      if (u.splitMeta.x > 1.5 && splitVpOf((vec2f(q) + 0.5) / dim) != myVp) { continue; }
      let dq = loadDep(curDepth, q);
      if (dq < 0.0) { continue; }
      let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
      let k = exp(-f32(dy * dy) * 0.3) * exp(-abs(dq - dep) / tol) * pow16(max(dot(nrm, nq), 0.0)) * sr;
      es += textureLoad(inSpecH, q, 0).rgb * k; ws += k;
    }
  }
  let a = textureLoad(alb, px, 0);
  return vec4f(d4.rgb + (a.rgb * a.rgb * (e / w) + es / ws) * a.w, 1.0);
}
`;

export const BLOOM_DOWN = COMMON + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
fn tap(uv: vec2f) -> vec3f { return min(textureSampleLevel(src, samp, uv, 0.0).rgb, vec3f(64.0)); }
fn down(uv: vec2f, karis: bool) -> vec4f {
  let sd = vec2f(textureDimensions(src));
  let t = 1.0 / sd;
  let a = tap(uv + t * vec2f(-2.0, -2.0)); let b = tap(uv + t * vec2f(0.0, -2.0)); let c = tap(uv + t * vec2f(2.0, -2.0));
  let d = tap(uv + t * vec2f(-2.0, 0.0));  let e = tap(uv);                       let f = tap(uv + t * vec2f(2.0, 0.0));
  let g = tap(uv + t * vec2f(-2.0, 2.0));  let h = tap(uv + t * vec2f(0.0, 2.0));  let i = tap(uv + t * vec2f(2.0, 2.0));
  let j = tap(uv + t * vec2f(-1.0, -1.0)); let k = tap(uv + t * vec2f(1.0, -1.0));
  let l = tap(uv + t * vec2f(-1.0, 1.0));  let m = tap(uv + t * vec2f(1.0, 1.0));
  if (!karis) {
    return vec4f(e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125, 1.0);
  }
  let g0 = (j + k + l + m) * 0.25; let g1 = (a + b + d + e) * 0.25; let g2 = (b + c + e + f) * 0.25;
  let g3 = (d + e + g + h) * 0.25; let g4 = (e + f + h + i) * 0.25;
  let w0 = 0.5 / (1.0 + lum(g0)); let w1 = 0.125 / (1.0 + lum(g1)); let w2 = 0.125 / (1.0 + lum(g2));
  let w3 = 0.125 / (1.0 + lum(g3)); let w4 = 0.125 / (1.0 + lum(g4));
  return vec4f((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
}
@fragment fn fsDown(vin: VOut) -> @location(0) vec4f { return down(vin.uv, false); }
@fragment fn fsDownKaris(vin: VOut) -> @location(0) vec4f { return down(vin.uv, true); }
`;

export const BLOOM_UP = COMMON + /* wgsl */ `
@group(0) @binding(0) var low: texture_2d<f32>;
@group(0) @binding(1) var cur: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@fragment fn fs(vin: VOut) -> @location(0) vec4f {
  let uv = vin.uv;
  let h = 0.5 / vec2f(textureDimensions(low));
  let s = (textureSampleLevel(low, samp, uv + vec2f(-h.x, -h.y), 0.0).rgb
         + textureSampleLevel(low, samp, uv + vec2f( h.x, -h.y), 0.0).rgb
         + textureSampleLevel(low, samp, uv + vec2f(-h.x,  h.y), 0.0).rgb
         + textureSampleLevel(low, samp, uv + vec2f( h.x,  h.y), 0.0).rgb) * 0.25;
  return vec4f(textureLoad(cur, vec2i(vin.pos.xy), 0).rgb + s, 1.0);
}
`;

export const FINAL = U_STRUCT + COMMON + /* wgsl */ `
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
    col = sampleCR(uv, ts, sv.uvMin, sv.uvMax);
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
