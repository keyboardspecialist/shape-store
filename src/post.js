// Post-processing passes after the raymarch (see renderer.js):
//   temporal  - reprojects last frame's lighting with the depth buffer and blends in the
//               new noisy samples (diffuse GI / shadows accumulate up to ~40 frames,
//               glossy reflections fewer, clipped to the local sample distribution)
//   composite - edge-aware spatial filter on the accumulated lighting, then
//               direct + albedo * diffuse + specular, all in linear HDR
//   bloom     - 13-tap downsample chain (Karis-weighted first level) + tent upsample
//   final     - Catmull-Rom upscale to the canvas, bloom, exposure, tonemap, grain
import { SHADER } from './shader.js';

const U_STRUCT = SHADER.match(/struct U \{[\s\S]*?\n\};/)[0];
const VS = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`;

export const TEMPORAL = U_STRUCT + VS + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var curDiff: texture_2d<f32>;
@group(0) @binding(2) var curSpec: texture_2d<f32>;
@group(0) @binding(3) var histDiff: texture_2d<f32>;
@group(0) @binding(4) var histSpec: texture_2d<f32>;
@group(0) @binding(5) var samp: sampler;
@group(0) @binding(6) var giTex: texture_2d<f32>; // quarter-res bounce (irradiance, distance)
struct TOut { @location(0) diff: vec4f, @location(1) spec: vec4f };

fn ok3(v: vec3f) -> bool { let b = bitcast<vec3u>(v) & vec3u(0x7f800000u); return !any(b == vec3u(0x7f800000u)); }
@fragment fn fs(@builtin(position) pos: vec4f) -> TOut {
  let px = vec2i(pos.xy);
  let dimi = vec2i(textureDimensions(curDiff));
  let dim = vec2f(dimi);
  let cd = textureLoad(curDiff, px, 0);
  let cs = textureLoad(curSpec, px, 0);
  var o: TOut;
  let dyn = cs.w > 1.5; // player / enemies / props / effects move: don't trust history there
  let rgh = cs.w - select(0.0, 2.0, dyn);
  if (cd.w < 0.0) { o.diff = vec4f(0.0); o.spec = vec4f(0.0, 0.0, 0.0, -1.0); return o; }
  // never let a NaN in: it would live in the history forever and bleed through the filters
  if (!ok3(cd.rgb) || !ok3(cs.rgb)) { o.diff = vec4f(0.0, 0.0, 0.0, 1.0); o.spec = vec4f(0.0, 0.0, 0.0, cd.w); return o; }
  // add the bounce, upsampled from the nearby quarter-res samples on the same surface
  var cur = cd.rgb;
  if (u.frame.y > 1.5) {
    let gd = vec2i(textureDimensions(giTex));
    let hb = px / 2;
    var acc = vec3f(0.0); var ws = 0.0;
    let tol = 0.02 * cd.w + 0.05;
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let g = textureLoad(giTex, clamp(hb + vec2i(i, j), vec2i(0), gd - 1), 0);
        if (g.w < 0.0 || !ok3(g.rgb)) { continue; }
        let w = exp(-abs(g.w - cd.w) / tol) * select(0.5, 1.0, i == 0 && j == 0);
        acc += g.rgb * w; ws += w;
      }
    }
    if (ws > 1e-3) { cur += acc / ws; }
  }
  // where was this surface point last frame?
  let ndc = vec2f(pos.x / dim.x * 2.0 - 1.0, 1.0 - pos.y / dim.y * 2.0);
  let tf = u.camFwd.w; let asp = u.camRight.w;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * ndc.x * tf * asp + u.camUp.xyz * ndc.y * tf);
  let P = u.camPos.xyz + rd * cd.w;
  let v = P - u.prevPos.xyz;
  let z = dot(v, u.prevFwd.xyz);
  var ok = z > 0.05 && u.frame.w < 0.5;
  var puv = vec2f(-1.0);
  if (ok) {
    let pn = vec2f(dot(v, u.prevRight.xyz) / (z * tf * asp), dot(v, u.prevUp.xyz) / (z * tf));
    puv = vec2f(pn.x * 0.5 + 0.5, 0.5 - pn.y * 0.5);
    ok = all(puv > vec2f(0.0)) && all(puv < vec2f(1.0));
  }
  var hd = vec4f(0.0); var hs = vec4f(0.0);
  if (ok) {
    let pp = clamp(vec2i(puv * dim), vec2i(0), dimi - 1);
    let hdepth = textureLoad(histSpec, pp, 0).w;
    let expect = length(v);
    ok = abs(hdepth - expect) < 0.03 * expect + 0.06; // disocclusion: it was something else
    hd = textureSampleLevel(histDiff, samp, puv, 0.0);
    hs = textureSampleLevel(histSpec, samp, puv, 0.0);
  }
  if (!ok3(hd.rgb) || !ok3(hs.rgb)) { ok = false; hd = vec4f(0.0); hs = vec4f(0.0); }
  let n = select(1.0, min(floor(hd.w), select(64.0, 2.0, dyn)) + 1.0, ok);
  // .w: history length, with the roughness in the fraction (the composite's spec filter needs it)
  o.diff = vec4f(mix(hd.rgb, cur, 1.0 / n), n + clamp(rgh, 0.0, 0.99));
  // reflections move with the view: clip the history to the spread of the new samples
  var m1 = vec3f(0.0); var m2 = vec3f(0.0);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let c = textureLoad(curSpec, clamp(px + vec2i(dx, dy), vec2i(0), dimi - 1), 0).rgb;
      m1 += c; m2 += c * c;
    }
  }
  m1 /= 9.0; m2 /= 9.0;
  let sg = sqrt(max(m2 - m1 * m1, vec3f(0.0)));
  // tight clip for mirror-like reflections (they move with the view), loose for glossy ones:
  // their samples are sparse, so a 3x3 of one noisy frame says little about the true value
  let kc = mix(1.5, 10.0, smoothstep(0.04, 0.2, rgh));
  let hsc = clamp(hs.rgb, m1 - kc * sg - 0.02 * kc, m1 + kc * sg + 0.02 * kc);
  // reflections are traced along the mirror direction, so they're stable as they are: a light
  // touch of history only takes the edge off aliasing, never anything that has to settle
  let aS = select(1.0, 0.6, ok && !dyn);
  o.spec = vec4f(mix(hsc, cs.rgb, aS), cd.w);
  return o;
}
`;

export const COMPOSITE = VS + /* wgsl */ `
@group(0) @binding(1) var direct: texture_2d<f32>;
@group(0) @binding(2) var alb: texture_2d<f32>;
@group(0) @binding(3) var accDiff: texture_2d<f32>;
@group(0) @binding(4) var accSpec: texture_2d<f32>;

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let dimi = vec2i(textureDimensions(direct));
  let d = textureLoad(direct, px, 0).rgb;
  let c = textureLoad(accDiff, px, 0);
  let cs = textureLoad(accSpec, px, 0);
  let dep = cs.w;
  if (dep < 0.0) { return vec4f(d, 1.0); }
  // edge-aware blur: wide while few samples have accumulated, gentle afterwards
  let hn = floor(c.w);
  let rough = fract(c.w);
  let stride = select(1, 2, hn < 8.0);
  let nb = clamp(10.0 / max(hn, 1.0), 0.3, 1.0);
  var e = c.rgb; var es = cs.rgb; var w = 1.0; var ws = 1.0;
  let tol = 0.015 * dep + 0.04;
  for (var dy = -2; dy <= 2; dy++) {
    for (var dx = -2; dx <= 2; dx++) {
      if (dx == 0 && dy == 0) { continue; }
      let q = clamp(px + vec2i(dx, dy) * stride, vec2i(0), dimi - 1);
      let dq = textureLoad(accSpec, q, 0).w;
      if (dq < 0.0) { continue; }
      let k = exp(-f32(dx * dx + dy * dy) * 0.35) * exp(-abs(dq - dep) / tol) * nb;
      e += textureLoad(accDiff, q, 0).rgb * k; w += k;
    }
  }
  // glossy reflections: the mirror image, blurred over a footprint that grows with roughness
  // (deterministic, so it's stable the moment the camera stops)
  let sr = smoothstep(0.03, 0.45, rough);
  if (sr > 0.0) {
    let sstride = 1.0 + sr * 5.0;
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        if (dx == 0 && dy == 0) { continue; }
        let q = clamp(px + vec2i(vec2f(f32(dx), f32(dy)) * sstride), vec2i(0), dimi - 1);
        let sq = textureLoad(accSpec, q, 0);
        if (sq.w < 0.0) { continue; }
        let k = exp(-f32(dx * dx + dy * dy) * 0.3) * exp(-abs(sq.w - dep) / tol) * sr;
        es += sq.rgb * k; ws += k;
      }
    }
  }
  e /= w; es /= ws;
  let a = textureLoad(alb, px, 0);
  return vec4f(d + (a.rgb * a.rgb * e + es) * a.w, 1.0);
}
`;

export const BLOOM_DOWN = VS + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
fn tap(uv: vec2f) -> vec3f { return min(textureSampleLevel(src, samp, uv, 0.0).rgb, vec3f(64.0)); }
fn down(pos: vec4f, karis: bool) -> vec4f {
  let sd = vec2f(textureDimensions(src));
  let uv = pos.xy * 2.0 / sd;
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
@fragment fn fsDown(@builtin(position) pos: vec4f) -> @location(0) vec4f { return down(pos, false); }
@fragment fn fsDownKaris(@builtin(position) pos: vec4f) -> @location(0) vec4f { return down(pos, true); }
`;

export const BLOOM_UP = VS + /* wgsl */ `
@group(0) @binding(0) var low: texture_2d<f32>;
@group(0) @binding(1) var cur: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let od = vec2f(textureDimensions(cur));
  let uv = pos.xy / od;
  let t = 1.0 / vec2f(textureDimensions(low));
  var s = textureSampleLevel(low, samp, uv, 0.0).rgb * 4.0;
  s += (textureSampleLevel(low, samp, uv + vec2f(-t.x, 0.0), 0.0).rgb + textureSampleLevel(low, samp, uv + vec2f(t.x, 0.0), 0.0).rgb +
        textureSampleLevel(low, samp, uv + vec2f(0.0, -t.y), 0.0).rgb + textureSampleLevel(low, samp, uv + vec2f(0.0, t.y), 0.0).rgb) * 2.0;
  s += textureSampleLevel(low, samp, uv - t, 0.0).rgb + textureSampleLevel(low, samp, uv + t, 0.0).rgb +
       textureSampleLevel(low, samp, uv + vec2f(t.x, -t.y), 0.0).rgb + textureSampleLevel(low, samp, uv + vec2f(-t.x, t.y), 0.0).rgb;
  return vec4f(textureLoad(cur, vec2i(pos.xy), 0).rgb + s / 16.0, 1.0);
}
`;

export const FINAL = U_STRUCT + VS + /* wgsl */ `
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
struct Post { bloom: vec4f, out: vec4f }; // strength, levels, -, - | output w, h, -, -
@group(0) @binding(4) var<uniform> post: Post;

// 9-tap Catmull-Rom: a sharp upscale from the render resolution to the canvas
fn sampleCR(uv: vec2f) -> vec3f {
  let ts = vec2f(textureDimensions(hdr));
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

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / post.out.xy;
  var col = sampleCR(uv);
  let b = textureSampleLevel(bloom, samp, uv, 0.0).rgb / post.bloom.y;
  col = mix(col, b, post.bloom.x);
  col *= u.misc.x;
  col = aces(col);
  let ndc = uv * 2.0 - 1.0;
  col *= 1.0 - 0.25 * dot(ndc * 0.7, ndc * 0.7);
  col = pow(col, vec3f(1.0 / 2.2));
  col += (hash21(pos.xy + vec2f(u.camPos.w * 60.0, 0.0)) - 0.5) * 0.012;
  return vec4f(col, 1.0);
}
`;
