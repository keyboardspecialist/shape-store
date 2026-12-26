// Post-processing passes after the raymarch (see renderer.js):
//   temporal    - (quality 2) normal+depth-aware quarter-res GI upsample, 32-bit depth
//                 reprojection with manual 2x2 depth-aware gather, and temporal accumulation
//   denoiseH/V  - separable normal+depth-aware bilateral filter (diffuse + glossy reflections
//                 at quality 2; glossy reflections only at quality 1; direct combine at quality 0)
//   bloom       - 13-tap downsample chain (Karis-weighted first level) + tent upsample (UV-exact)
//   final       - 1-tap native or 9-tap Catmull-Rom upscale, bloom, exposure, tonemap, grain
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

export const TEMPORAL = U_STRUCT + COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var curDirect: texture_2d<f32>; // .a = rough (+2 if dyn)
@group(0) @binding(2) var curDiff: texture_2d<f32>;   // .rgb = diff, .a = octN.x
@group(0) @binding(3) var curSpec: texture_2d<f32>;   // .rgb = spec, .a = octN.y
@group(0) @binding(4) var curDepth: texture_depth_2d;
@group(0) @binding(5) var prevDepth: texture_depth_2d;
@group(0) @binding(6) var histDiff: texture_2d<f32>;  // .rgb = accDiff, .a = integer history count
@group(0) @binding(7) var histSpec: texture_2d<f32>;  // .rgb = accSpec
@group(0) @binding(8) var giTex: texture_2d<f32>;     // quarter-res bounce (Lb, valid)
struct TOut { @location(0) diff: vec4f, @location(1) spec: vec4f };

@fragment fn fs(vin: VOut) -> TOut {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(curDiff));
  let dim = vec2f(dimi);
  let dep = loadDep(curDepth, px);
  var o: TOut;
  if (dep < 0.0) { o.diff = vec4f(0.0); o.spec = vec4f(0.0); return o; }

  let cd = textureLoad(curDiff, px, 0);
  let cs = textureLoad(curSpec, px, 0);
  let rghRaw = textureLoad(curDirect, px, 0).a;
  let dyn = rghRaw > 1.5;
  let rgh = rghRaw - select(0.0, 2.0, dyn);
  // never let a NaN in: it would live in the history forever and bleed through the filters
  if (!ok3(cd.rgb) || !ok3(cs.rgb)) { o.diff = vec4f(0.0, 0.0, 0.0, 1.0); o.spec = vec4f(0.0, 0.0, 0.0, 1.0); return o; }
  let nrm = octDecode(vec2f(cd.a, cs.a));

  // add the quarter-res bounce, upsampled with exact 32-bit depth + normal stopping
  var cur = cd.rgb;
  let gd = vec2i(textureDimensions(giTex));
  let hb = px / 2;
  let frameU = u32(u.frame.x);
  var acc = vec3f(0.0); var ws = 0.0;
  let tol = 0.02 * dep + 0.05;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nb = clamp(hb + vec2i(i, j), vec2i(0), gd - 1);
      let g = textureLoad(giTex, nb, 0);
      if (g.w < 0.0 || !ok3(g.rgb)) { continue; }
      let nk = (frameU + u32(nb.x * 3 + nb.y * 5)) & 3u;
      let nfp = min(nb * 2 + vec2i(i32(nk & 1u), i32(nk >> 1u)), dimi - 1);
      let ndep = loadDep(curDepth, nfp);
      if (ndep < 0.0) { continue; }
      let nn = octDecode(vec2f(textureLoad(curDiff, nfp, 0).a, textureLoad(curSpec, nfp, 0).a));
      let dpx = vec2f(nfp - px);
      let wSp = exp(-dot(dpx, dpx) * 0.18);
      let wDep = exp(-abs(ndep - dep) / tol);
      let wNrm = pow8(max(dot(nrm, nn), 0.0));
      let w = wSp * wDep * wNrm;
      acc += g.rgb * w; ws += w;
    }
  }
  if (ws > 1e-4) { cur += acc / ws; }

  // reproject surface point to previous frame using full 32-bit depth + manual 2x2 depth-aware gather
  var ok = !dyn && u.frame.w < 0.5;
  var hd = vec4f(0.0); var hs = vec3f(0.0);
  if (ok) {
    let ndc = vec2f(vin.pos.x / dim.x * 2.0 - 1.0, 1.0 - vin.pos.y / dim.y * 2.0);
    let tf = u.camFwd.w; let asp = u.camRight.w;
    let rd = normalize(u.camFwd.xyz + u.camRight.xyz * ndc.x * tf * asp + u.camUp.xyz * ndc.y * tf);
    let P = u.camPos.xyz + rd * dep;
    let v = P - u.prevPos.xyz;
    let z = dot(v, u.prevFwd.xyz);
    if (z > 0.05) {
      let pn = vec2f(dot(v, u.prevRight.xyz) / (z * tf * asp), dot(v, u.prevUp.xyz) / (z * tf));
      let puv = vec2f(pn.x * 0.5 + 0.5, 0.5 - pn.y * 0.5);
      if (all(puv > vec2f(0.0)) && all(puv < vec2f(1.0))) {
        let expect = length(v);
        let htol = 0.025 * expect + 0.05;
        let fpos = puv * dim - 0.5;
        let base = vec2i(floor(fpos));
        let frac = fract(fpos);
        var hdAcc = vec4f(0.0); var hsAcc = vec3f(0.0); var wSum = 0.0;
        for (var oy = 0; oy <= 1; oy++) {
          let wy = select(1.0 - frac.y, frac.y, oy == 1);
          for (var ox = 0; ox <= 1; ox++) {
            let q = clamp(base + vec2i(ox, oy), vec2i(0), dimi - 1);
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
  o.diff = vec4f(mix(hd.rgb, cur, 1.0 / n), n);

  // reflections: only run the 3x3 variance clip when history is valid and a reflection ray was traced
  if (ok && rgh < 0.5) {
    var m1 = vec3f(0.0); var m2 = vec3f(0.0);
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let c = textureLoad(curSpec, clamp(px + vec2i(dx, dy), vec2i(0), dimi - 1), 0).rgb;
        m1 += c; m2 += c * c;
      }
    }
    m1 /= 9.0; m2 /= 9.0;
    let sg = sqrt(max(m2 - m1 * m1, vec3f(0.0)));
    let kc = mix(1.5, 6.0, smoothstep(0.04, 0.25, rgh));
    let hsc = clamp(hs, m1 - kc * sg - 0.02 * kc, m1 + kc * sg + 0.02 * kc);
    o.spec = vec4f(mix(hsc, cs.rgb, 0.6), 1.0);
  } else {
    o.spec = vec4f(cs.rgb, 1.0);
  }
  return o;
}
`;

// Separable 1D horizontal bilateral filter (normal + 32-bit depth edge-stopping).
// fsH:     quality 2 — filters accumulated diffuse and glossy reflections
// fsSpecH: quality 1 — filters glossy reflections only (diffuse is deterministic & sharp)
export const DENOISE_H = COMMON + /* wgsl */ `
@group(0) @binding(0) var curDirect: texture_2d<f32>; // .a = rough (+2 if dyn)
@group(0) @binding(1) var curDiffN: texture_2d<f32>;  // .a = octN.x
@group(0) @binding(2) var curSpecN: texture_2d<f32>;  // .rgb = spec (for q1), .a = octN.y
@group(0) @binding(3) var curDepth: texture_depth_2d;
@group(0) @binding(4) var inDiff: texture_2d<f32>;    // .rgb = accDiff, .a = hn
@group(0) @binding(5) var inSpec: texture_2d<f32>;

struct HOut { @location(0) diff: vec4f, @location(1) spec: vec4f };

@fragment fn fsH(vin: VOut) -> HOut {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(curDepth));
  let dep = loadDep(curDepth, px);
  let c = textureLoad(inDiff, px, 0);
  let cs = textureLoad(inSpec, px, 0).rgb;
  var o: HOut;
  if (dep < 0.0) { o.diff = c; o.spec = vec4f(cs, 1.0); return o; }

  let rghRaw = textureLoad(curDirect, px, 0).a;
  let rough = rghRaw - select(0.0, 2.0, rghRaw > 1.5);
  let nrm = octDecode(vec2f(textureLoad(curDiffN, px, 0).a, textureLoad(curSpecN, px, 0).a));
  let tol = 0.015 * dep + 0.04;

  // diffuse horizontal 5-tap
  let hn = max(c.w, 1.0);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / hn, 0.3, 1.0);
  var e = c.rgb; var w = 1.0;
  for (var dx = -2; dx <= 2; dx++) {
    if (dx == 0) { continue; }
    let q = clamp(px + vec2i(dx * stride, 0), vec2i(0), dimi - 1);
    let dq = loadDep(curDepth, q);
    if (dq < 0.0) { continue; }
    let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
    let k = exp(-f32(dx * dx) * 0.35) * exp(-abs(dq - dep) / tol) * pow8(max(dot(nrm, nq), 0.0)) * nb;
    e += textureLoad(inDiff, q, 0).rgb * k; w += k;
  }
  o.diff = vec4f(e / w, c.w);

  // glossy reflection horizontal 5-tap: only where a reflection ray was traced (0.03 < rough < 0.5)
  var es = cs; var ws = 1.0;
  if (rough > 0.03 && rough < 0.44) {
    let sr = smoothstep(0.03, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 5.0) * scale;
    for (var dx = -2; dx <= 2; dx++) {
      if (dx == 0) { continue; }
      let q = clamp(px + vec2i(i32(round(f32(dx) * sstride)), 0), vec2i(0), dimi - 1);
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

@fragment fn fsSpecH(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(curDepth));
  let dep = loadDep(curDepth, px);
  let cs4 = textureLoad(curSpecN, px, 0);
  if (dep < 0.0) { return vec4f(cs4.rgb, 1.0); }
  let rghRaw = textureLoad(curDirect, px, 0).a;
  let rough = rghRaw - select(0.0, 2.0, rghRaw > 1.5);
  if (rough <= 0.03 || rough >= 0.44) { return vec4f(cs4.rgb, 1.0); }

  let nrm = octDecode(vec2f(textureLoad(curDiffN, px, 0).a, cs4.a));
  let tol = 0.015 * dep + 0.04;
  let sr = smoothstep(0.03, 0.42, rough);
  let scale = max(f32(dimi.y) / 720.0, 0.5);
  let sstride = (1.0 + sr * 5.0) * scale;
  var es = cs4.rgb; var ws = 1.0;
  for (var dx = -2; dx <= 2; dx++) {
    if (dx == 0) { continue; }
    let q = clamp(px + vec2i(i32(round(f32(dx) * sstride)), 0), vec2i(0), dimi - 1);
    let dq = loadDep(curDepth, q);
    if (dq < 0.0) { continue; }
    let sq = textureLoad(curSpecN, q, 0);
    let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, sq.a));
    let k = exp(-f32(dx * dx) * 0.3) * exp(-abs(dq - dep) / tol) * pow16(max(dot(nrm, nq), 0.0)) * sr;
    es += sq.rgb * k; ws += k;
  }
  return vec4f(es / ws, 1.0);
}
`;

// Vertical pass + linear HDR combine:
//   fsV     - quality 2: vertical filter on diffuse + glossy spec, then combine
//   fsSpecV - quality 1: vertical filter on glossy spec only, sharp diffuse, then combine
//   fsFast  - quality 0: zero-blur 1-tap combine
export const COMPOSITE = COMMON + /* wgsl */ `
@group(0) @binding(0) var direct: texture_2d<f32>;   // .rgb = direct, .a = rough (+2 if dyn)
@group(0) @binding(1) var curDiffN: texture_2d<f32>; // .rgb = sharp diff (q0/q1), .a = octN.x
@group(0) @binding(2) var curSpecN: texture_2d<f32>; // .rgb = spec (q0), .a = octN.y
@group(0) @binding(3) var alb: texture_2d<f32>;      // .rgb = sqrt(albedo), .a = transmittance
@group(0) @binding(4) var curDepth: texture_depth_2d;
@group(0) @binding(5) var inDiffH: texture_2d<f32>;
@group(0) @binding(6) var inSpecH: texture_2d<f32>;

@fragment fn fsFast(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let d = textureLoad(direct, px, 0).rgb;
  if (loadDep(curDepth, px) < 0.0) { return vec4f(d, 1.0); }
  let e = textureLoad(curDiffN, px, 0).rgb;
  let s = textureLoad(curSpecN, px, 0).rgb;
  let a = textureLoad(alb, px, 0);
  return vec4f(d + (a.rgb * a.rgb * e + s) * a.w, 1.0);
}

@fragment fn fsSpecV(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(direct));
  let d4 = textureLoad(direct, px, 0);
  let dep = loadDep(curDepth, px);
  if (dep < 0.0) { return vec4f(d4.rgb, 1.0); }
  let e4 = textureLoad(curDiffN, px, 0);
  let cs = textureLoad(inSpecH, px, 0).rgb;
  let rough = d4.a - select(0.0, 2.0, d4.a > 1.5);
  var es = cs; var ws = 1.0;
  if (rough > 0.03 && rough < 0.44) {
    let nrm = octDecode(vec2f(e4.a, textureLoad(curSpecN, px, 0).a));
    let tol = 0.015 * dep + 0.04;
    let sr = smoothstep(0.03, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 5.0) * scale;
    for (var dy = -2; dy <= 2; dy++) {
      if (dy == 0) { continue; }
      let q = clamp(px + vec2i(0, i32(round(f32(dy) * sstride))), vec2i(0), dimi - 1);
      let dq = loadDep(curDepth, q);
      if (dq < 0.0) { continue; }
      let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
      let k = exp(-f32(dy * dy) * 0.3) * exp(-abs(dq - dep) / tol) * pow16(max(dot(nrm, nq), 0.0)) * sr;
      es += textureLoad(inSpecH, q, 0).rgb * k; ws += k;
    }
  }
  let a = textureLoad(alb, px, 0);
  return vec4f(d4.rgb + (a.rgb * a.rgb * e4.rgb + es / ws) * a.w, 1.0);
}

@fragment fn fsV(vin: VOut) -> @location(0) vec4f {
  let px = vec2i(vin.pos.xy);
  let dimi = vec2i(textureDimensions(direct));
  let d4 = textureLoad(direct, px, 0);
  let dep = loadDep(curDepth, px);
  if (dep < 0.0) { return vec4f(d4.rgb, 1.0); }

  let c = textureLoad(inDiffH, px, 0);
  let cs = textureLoad(inSpecH, px, 0).rgb;
  let rough = d4.a - select(0.0, 2.0, d4.a > 1.5);
  let nrm = octDecode(vec2f(textureLoad(curDiffN, px, 0).a, textureLoad(curSpecN, px, 0).a));
  let tol = 0.015 * dep + 0.04;

  // diffuse vertical 5-tap
  let hn = max(c.w, 1.0);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / hn, 0.3, 1.0);
  var e = c.rgb; var w = 1.0;
  for (var dy = -2; dy <= 2; dy++) {
    if (dy == 0) { continue; }
    let q = clamp(px + vec2i(0, dy * stride), vec2i(0), dimi - 1);
    let dq = loadDep(curDepth, q);
    if (dq < 0.0) { continue; }
    let nq = octDecode(vec2f(textureLoad(curDiffN, q, 0).a, textureLoad(curSpecN, q, 0).a));
    let k = exp(-f32(dy * dy) * 0.35) * exp(-abs(dq - dep) / tol) * pow8(max(dot(nrm, nq), 0.0)) * nb;
    e += textureLoad(inDiffH, q, 0).rgb * k; w += k;
  }

  // glossy reflection vertical 5-tap (only where a reflection ray was traced)
  var es = cs; var ws = 1.0;
  if (rough > 0.03 && rough < 0.44) {
    let sr = smoothstep(0.03, 0.42, rough);
    let scale = max(f32(dimi.y) / 720.0, 0.5);
    let sstride = (1.0 + sr * 5.0) * scale;
    for (var dy = -2; dy <= 2; dy++) {
      if (dy == 0) { continue; }
      let q = clamp(px + vec2i(0, i32(round(f32(dy) * sstride))), vec2i(0), dimi - 1);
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
  // first level: weight the five 2x2 groups by 1 / (1 + luma) so single hot pixels don't flicker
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
  let t = 1.0 / vec2f(textureDimensions(low));
  var s = textureSampleLevel(low, samp, uv, 0.0).rgb * 4.0;
  s += (textureSampleLevel(low, samp, uv + vec2f(-t.x, 0.0), 0.0).rgb + textureSampleLevel(low, samp, uv + vec2f(t.x, 0.0), 0.0).rgb +
        textureSampleLevel(low, samp, uv + vec2f(0.0, -t.y), 0.0).rgb + textureSampleLevel(low, samp, uv + vec2f(0.0, t.y), 0.0).rgb) * 2.0;
  s += textureSampleLevel(low, samp, uv - t, 0.0).rgb + textureSampleLevel(low, samp, uv + t, 0.0).rgb +
       textureSampleLevel(low, samp, uv + vec2f(t.x, -t.y), 0.0).rgb + textureSampleLevel(low, samp, uv + vec2f(-t.x, t.y), 0.0).rgb;
  return vec4f(textureLoad(cur, vec2i(vin.pos.xy), 0).rgb + s / 16.0, 1.0);
}
`;

export const FINAL = U_STRUCT + COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
struct Post { bloom: vec4f, out: vec4f }; // strength, levels, -, - | output w, h, -, -
@group(0) @binding(4) var<uniform> post: Post;

// 9-tap Catmull-Rom: a sharp upscale from the render resolution to the canvas
fn sampleCR(uv: vec2f, ts: vec2f) -> vec3f {
  let sp = uv * ts;
  let tp = floor(sp - 0.5) + 0.5;
  let f = sp - tp;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (tp - 1.0) / ts; let t3 = (tp + 2.0) / ts; let t12 = (tp + w2 / w12) / ts;
  var c = vec3f(0.0);
  c += textureSampleLevel(hdr, samp, vec2f(t0.x, t0.y), 0.0).rgb * w0.x * w0.y;
  c += textureSampleLevel(hdr, samp, vec2f(t12.x, t0.y), 0.0).rgb * w12.x * w0.y;
  c += textureSampleLevel(hdr, samp, vec2f(t3.x, t0.y), 0.0).rgb * w3.x * w0.y;
  c += textureSampleLevel(hdr, samp, vec2f(t0.x, t12.y), 0.0).rgb * w0.x * w12.y;
  c += textureSampleLevel(hdr, samp, vec2f(t12.x, t12.y), 0.0).rgb * w12.x * w12.y;
  c += textureSampleLevel(hdr, samp, vec2f(t3.x, t12.y), 0.0).rgb * w3.x * w12.y;
  c += textureSampleLevel(hdr, samp, vec2f(t0.x, t3.y), 0.0).rgb * w0.x * w3.y;
  c += textureSampleLevel(hdr, samp, vec2f(t12.x, t3.y), 0.0).rgb * w12.x * w3.y;
  c += textureSampleLevel(hdr, samp, vec2f(t3.x, t3.y), 0.0).rgb * w3.x * w3.y;
  return max(c, vec3f(0.0));
}
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn hash21(p: vec2f) -> f32 { var q = fract(p * vec2f(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }

@fragment fn fs(vin: VOut) -> @location(0) vec4f {
  let uv = vin.uv;
  let ts = vec2f(textureDimensions(hdr));
  var col: vec3f;
  if (abs(ts.x - post.out.x) < 0.5 && abs(ts.y - post.out.y) < 0.5) {
    col = max(textureLoad(hdr, vec2i(vin.pos.xy), 0).rgb, vec3f(0.0));
  } else {
    col = sampleCR(uv, ts);
  }
  if (post.bloom.x > 0.0) {
    let b = textureSampleLevel(bloom, samp, uv, 0.0).rgb / post.bloom.y;
    col = mix(col, b, post.bloom.x);
  }
  col *= u.misc.x;
  col = aces(col);
  let ndc = uv * 2.0 - 1.0;
  col *= 1.0 - 0.25 * dot(ndc * 0.7, ndc * 0.7);
  col = pow(col, vec3f(1.0 / 2.2));
  col += (hash21(vin.pos.xy + vec2f(u.camPos.w * 60.0, 0.0)) - 0.5) * 0.012;
  return vec4f(col, 1.0);
}
`;
