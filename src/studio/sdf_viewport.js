// Dedicated real-time WebGPU SDF Viewport + Raymarch Picker for SHAPE//FORGE.
// Uses the EXACT same 64-byte GPU primitive buffer + rgba16float 3D volume atlas as SHAPE//DESCENT.
import { createVolumeAtlas } from '../sdf/volume_atlas.js';
import { createTextureAtlas } from '../sdf/tex_atlas.js';

const MAX_VIEWPORT_PRIMS = 256;

const WGSL = /* wgsl */ `
struct Cam {
  pos: vec4f,      // xyz, time
  fwd: vec4f,      // xyz, tanHalfFov
  right: vec4f,    // xyz, aspect
  up: vec4f,       // xyz, primCount
  sel: vec4f,      // selectedPrimIdx (-1 none), lightingPreset (0..2), showGrid (0/1), showFloor (0/1)
  tint: vec4f,     // tintRGB, glowScale
  pickNdc: vec4f,  // ndcX, ndcY, boundR, 0
  boundC: vec4f,   // boundCenter.xyz, 0
};

@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> primBuf: array<vec4f>;
@group(0) @binding(2) var sdfVolTex: texture_3d<f32>;
@group(0) @binding(3) var sdfVolSamp: sampler;
@group(0) @binding(4) var sdfTexArr: texture_2d_array<f32>;
@group(0) @binding(5) var sdfTexSamp: sampler;

fn qrot(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

fn sdBox(p: vec3f, b: vec3f, r: f32) -> f32 {
  let q = abs(p) - b + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}
fn sdCyl(p: vec3f, r: f32, h: f32) -> f32 {
  let d = abs(vec2f(length(p.xz), p.y)) - vec2f(r, h);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
fn sdSeg(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
fn sdPrism(p: vec3f, h: vec3f) -> f32 {
  let q = abs(p);
  return max(q.z - h.z, max(q.x * 0.866025 + p.y * 0.5, -p.y) - h.x * 0.5);
}
fn sdCone(p: vec3f, r: f32, h: f32) -> f32 {
  let q = vec2f(length(p.xz), p.y);
  let k1 = vec2f(0.0, h);
  let k2 = vec2f(-r, 2.0 * h);
  let ca = vec2f(q.x - min(q.x, select(r, 0.0, q.y > 0.0)), abs(q.y) - h);
  let cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / max(dot(k2, k2), 1e-6), 0.0, 1.0);
  let s = select(1.0, -1.0, cb.x < 0.0 && ca.y < 0.0);
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}

struct Hit { d: f32, idx: i32 };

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

fn evalOnePrim(q: vec3f, b: u32) -> f32 {
  let v0 = primBuf[b];
  let v1 = primBuf[b + 1u];
  let v2 = primBuf[b + 2u];
  let fl = bitcast<u32>(v0.w);
  let shape = fl & 7u;
  let mirror = (fl & 64u) != 0u;
  var qq = q;
  if (mirror) { qq.x = abs(qq.x); }
  let lp = qrot(v1, qq - v0.xyz);
  if (shape == 0u) { return sdBox(lp, v2.xyz, v2.w); }
  if (shape == 1u) { return length(lp) - v2.x; }
  if (shape == 2u) { return sdSeg(lp, vec3f(0.0, -v2.y, 0.0), vec3f(0.0, v2.y, 0.0), v2.x); }
  if (shape == 3u) { return sdCyl(lp, v2.x, v2.y) - v2.w; }
  if (shape == 4u) { return length(vec2f(length(lp.xz) - v2.x, lp.y)) - v2.y; }
  if (shape == 5u) { return sdCone(lp, v2.x, v2.y) - v2.w; }
  if (shape == 6u) { return sdPrism(lp, v2.xyz); }
  return sdRigVolume(lp, v2.xyz, v2.w);
}

fn applyOp(a: f32, aIdx: i32, d: f32, dIdx: i32, op: u32, k: f32, emitStr: f32) -> Hit {
  if (op == 0u) {
    if (d < a) { return Hit(d, dIdx); }
    return Hit(a, aIdx);
  } else if (op == 1u) {
    let kk = max(k, 0.001);
    let h = clamp(0.5 + 0.5 * (a - d) / kk, 0.0, 1.0);
    return Hit(mix(a, d, h) - kk * h * (1.0 - h), select(aIdx, dIdx, d < a));
  } else if (op == 2u) {
    let useCut = (-d > a) && (emitStr > 0.05);
    return Hit(max(a, -d), select(aIdx, dIdx, useCut));
  } else if (op == 3u) {
    let kk = max(k, 0.001);
    let h = clamp(0.5 - 0.5 * (a + d) / kk, 0.0, 1.0);
    let useCut = (-d > a) && (emitStr > 0.05);
    return Hit(mix(a, -d, h) + kk * h * (1.0 - h), select(aIdx, dIdx, useCut));
  } else if (op == 4u) {
    return Hit(max(a, d), select(aIdx, dIdx, d > a));
  } else {
    let kk = max(k, 0.001);
    let h = clamp(0.5 - 0.5 * (a - d) / kk, 0.0, 1.0);
    return Hit(mix(a, d, h) + kk * h * (1.0 - h), select(aIdx, dIdx, d > a));
  }
}

fn mapRig(q: vec3f) -> Hit {
  let cnt = u32(cam.up.w + 0.5);
  if (cnt == 0u) { return Hit(1e5, -1); }
  let bd = length(q - cam.boundC.xyz) - cam.pickNdc.z;
  if (bd > 0.45) { return Hit(bd, -1); }
  var res = Hit(1e5, -1);
  var grp = Hit(1e5, -1);
  var grpOp = 0u;
  var grpK = 0.04;
  var grpEmit = 0.0;
  var hasGrp = false;
  for (var i = 0u; i < cnt; i++) {
    let b = i * 4u;
    let v0 = primBuf[b];
    let v3 = primBuf[b + 3u];
    let fl = bitcast<u32>(v0.w);
    let op = (fl >> 3u) & 7u;
    let inGrp = (fl & 2048u) != 0u;
    let d = evalOnePrim(q, b);
    if (inGrp && hasGrp) {
      grp = applyOp(grp.d, grp.idx, d, i32(i), op, v3.w, v3.z);
    } else {
      if (hasGrp) {
        res = applyOp(res.d, res.idx, grp.d, grp.idx, grpOp, grpK, grpEmit);
        hasGrp = false;
      }
      if (op <= 1u) {
        grp = Hit(d, i32(i));
        grpOp = op; grpK = v3.w; grpEmit = v3.z; hasGrp = true;
      } else {
        res = applyOp(res.d, res.idx, d, i32(i), op, v3.w, v3.z);
      }
    }
  }
  if (hasGrp) {
    res = applyOp(res.d, res.idx, grp.d, grp.idx, grpOp, grpK, grpEmit);
  }
  return res;
}

// Find packed buffer index of currently selected boolean cutter (returns -1 if not a cutter)
fn findSelectedCutter() -> i32 {
  let selOrig = i32(cam.sel.x);
  if (selOrig < 0) { return -1; }
  let cnt = u32(cam.up.w + 0.5);
  for (var i = 0u; i < cnt; i++) {
    let fl = bitcast<u32>(primBuf[i * 4u].w);
    let orig = i32((fl >> 12u) & 0xFFu);
    let op = (fl >> 3u) & 7u;
    if (orig == selOrig && op >= 2u) { return i32(i); }
  }
  return -1;
}

fn calcCutterNormal(p: vec3f, b: u32) -> vec3f {
  let e = 0.002;
  let k1 = vec3f(1.0, -1.0, -1.0);
  let k2 = vec3f(-1.0, -1.0, 1.0);
  let k3 = vec3f(-1.0, 1.0, -1.0);
  let k4 = vec3f(1.0, 1.0, 1.0);
  return normalize(
    k1 * evalOnePrim(p + k1 * e, b) +
    k2 * evalOnePrim(p + k2 * e, b) +
    k3 * evalOnePrim(p + k3 * e, b) +
    k4 * evalOnePrim(p + k4 * e, b)
  );
}

fn calcNormal(p: vec3f) -> vec3f {
  let e = 0.0015;
  let k1 = vec3f(1.0, -1.0, -1.0);
  let k2 = vec3f(-1.0, -1.0, 1.0);
  let k3 = vec3f(-1.0, 1.0, -1.0);
  let k4 = vec3f(1.0, 1.0, 1.0);
  return normalize(
    k1 * mapRig(p + k1 * e).d +
    k2 * mapRig(p + k2 * e).d +
    k3 * mapRig(p + k3 * e).d +
    k4 * mapRig(p + k4 * e).d
  );
}

fn softShadow(ro: vec3f, rd: vec3f, mint: f32, maxt: f32) -> f32 {
  var res = 1.0;
  var t = mint;
  for (var i = 0; i < 28; i++) {
    let h = mapRig(ro + rd * t).d;
    res = min(res, 10.0 * h / max(t, 0.01));
    if (res < 0.01 || t > maxt) { break; }
    t += clamp(h, 0.02, 0.25);
  }
  return clamp(res, 0.0, 1.0);
}

fn calcAO(p: vec3f, n: vec3f) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  for (var i = 1; i <= 4; i++) {
    let h = 0.03 + 0.07 * f32(i);
    let d = mapRig(p + n * h).d;
    occ += (h - d) * sca;
    sca *= 0.72;
  }
  return clamp(1.0 - 2.2 * occ, 0.15, 1.0);
}

fn skyCol(rd: vec3f, preset: i32) -> vec3f {
  let y = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  if (preset == 1) { return mix(vec3f(0.08, 0.09, 0.11), vec3f(0.16, 0.19, 0.24), y); }
  if (preset == 2) { return mix(vec3f(0.08, 0.04, 0.03), vec3f(0.03, 0.04, 0.07), y); }
  return mix(vec3f(0.03, 0.045, 0.085), vec3f(0.015, 0.02, 0.045), y);
}

fn rigHash2(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}
fn rigScaleFromCode(c: u32) -> f32 {
  let lut = array<f32, 8>(1.5, 3.0, 5.0, 8.0, 12.0, 18.0, 28.0, 44.0);
  return lut[min(c, 7u)];
}
fn sampleTriplanar(lp: vec3f, ln: vec3f, layer: i32, sc: f32) -> vec3f {
  let w = pow(abs(ln), vec3f(4.0));
  let wn = w / max(w.x + w.y + w.z, 1e-4);
  let tx = textureSampleLevel(sdfTexArr, sdfTexSamp, lp.zy * sc, layer, 0.0).rgb;
  let ty = textureSampleLevel(sdfTexArr, sdfTexSamp, lp.xz * sc, layer, 0.0).rgb;
  let tz = textureSampleLevel(sdfTexArr, sdfTexSamp, lp.xy * sc, layer, 0.0).rgb;
  let srgb = tx * wn.x + ty * wn.y + tz * wn.z;
  return pow(max(srgb, vec3f(0.0)), vec3f(2.2));
}
struct MatMod { alb: vec3f, emit: vec3f, metal: f32, rough: f32 };
fn evalSurfaceMod(lp: vec3f, ln: vec3f, pat: u32, texSlot: u32, sc: f32, albIn: vec3f, emitIn: vec3f, ecol: vec3f, metalIn: f32, roughIn: f32) -> MatMod {
  var m = MatMod(albIn, emitIn, metalIn, roughIn);
  if (texSlot > 0u) {
    let tc = sampleTriplanar(lp, ln, i32(texSlot - 1u), sc * 0.45);
    let lum = dot(tc, vec3f(0.299, 0.587, 0.114));
    m.alb = mix(m.alb * tc * 1.65, tc, 0.45);
    m.rough = clamp(m.rough * (1.28 - lum * 0.65), 0.08, 0.95);
  }
  if (pat == 0u) { return m; }
  // Dominant triplanar UV for crisp 2D surface patterns
  let an = abs(ln);
  let uv = select(select(lp.xy, lp.zy, an.x >= an.y && an.x >= an.z), lp.xz, an.y >= an.x && an.y >= an.z) * sc;
  if (pat == 1u) {
    // Carbon Fiber diagonal twill weave
    let g = uv * 2.6;
    let id = floor(g);
    let f = fract(g);
    let diag = u32(abs(id.x + id.y)) & 1u;
    let fiber = select(sin(f.y * 3.14159), sin(f.x * 3.14159), diag == 0u);
    let shade = 0.52 + 0.68 * fiber;
    m.alb *= shade;
    m.rough = clamp(mix(0.42, 0.14, fiber), 0.08, 0.95);
    m.metal = max(m.metal, 0.35);
  } else if (pat == 2u) {
    // Brushed Titanium directional streaks
    let st = sin(uv.y * 18.0 + sin(uv.x * 3.0) * 1.5) * 0.5 + 0.5;
    let st2 = rigHash2(vec2f(floor(uv.x * 3.0), floor(uv.y * 28.0)));
    let br = 0.78 + 0.35 * (st * 0.6 + st2 * 0.4);
    m.alb *= br;
    m.metal = max(m.metal, 0.78);
    m.rough = clamp(m.rough * (1.15 - 0.35 * st), 0.10, 0.85);
  } else if (pat == 3u) {
    // Hex Cyber-Mesh
    let h = uv * 1.4;
    let row = floor(h.y);
    let fx = fract(h.x + select(0.0, 0.5, (u32(abs(row)) & 1u) == 1u)) - 0.5;
    let fy = fract(h.y) - 0.5;
    let hd = max(abs(fx) * 0.866 + abs(fy) * 0.5, abs(fy));
    let seam = smoothstep(0.39, 0.45, hd);
    m.alb *= (1.1 - seam * 0.58);
    m.rough = clamp(mix(m.rough, 0.72, seam), 0.08, 0.95);
    m.emit += ecol * seam * 0.28;
  } else if (pat == 4u) {
    // Riveted Armor Panels
    let g = uv * 0.85;
    let f = abs(fract(g) - 0.5);
    let seam = smoothstep(0.45, 0.49, max(f.x, f.y));
    let rivet = 1.0 - smoothstep(0.04, 0.075, length(f - vec2f(0.38, 0.38)));
    let cell = 0.88 + 0.22 * rigHash2(floor(g));
    m.alb = m.alb * cell * (1.0 - seam * 0.65) + vec3f(0.18) * rivet;
    m.metal = clamp(m.metal + rivet * 0.35, 0.0, 1.0);
    m.rough = clamp(mix(m.rough, 0.85, seam), 0.08, 0.95);
  } else if (pat == 5u) {
    // Glowing Circuit Traces
    let g = uv * 1.4;
    let id = floor(g);
    let f = fract(g);
    let r = rigHash2(id);
    let trX = smoothstep(0.08, 0.03, abs(f.y - 0.5)) * step(0.3, r);
    let trY = smoothstep(0.08, 0.03, abs(f.x - 0.5)) * step(0.45, fract(r * 7.3));
    let via = smoothstep(0.16, 0.09, length(f - 0.5)) * step(0.62, r);
    let mask = max(max(trX, trY), via);
    m.alb *= (1.0 - mask * 0.35);
    m.emit += ecol * (mask * 0.95 + via * 1.1);
  } else if (pat == 6u) {
    // Hazard Stripes
    let stripe = step(0.5, fract((uv.x + uv.y) * 0.9));
    m.alb = mix(vec3f(0.04, 0.045, 0.055), max(ecol * 0.72, vec3f(0.88, 0.62, 0.06)), stripe);
    m.rough = mix(0.65, 0.32, stripe);
  } else if (pat == 7u) {
    // Tactical Diamond Grip Knurling
    let k = uv * 4.0;
    let d1 = abs(fract(k.x + k.y) - 0.5);
    let d2 = abs(fract(k.x - k.y) - 0.5);
    let knurl = smoothstep(0.15, 0.42, min(d1, d2));
    m.alb *= (0.55 + 0.65 * knurl);
    m.rough = clamp(mix(0.85, 0.38, knurl), 0.1, 0.95);
  } else if (pat == 8u) {
    // Digital Cyber-Camo
    let c1 = rigHash2(floor(uv * 1.3));
    let c2 = rigHash2(floor(uv * 2.6 + vec2f(7.1, 3.3)));
    let tone = select(select(0.52, 1.0, c1 > 0.35), 1.48, c1 > 0.72 && c2 > 0.45);
    m.alb *= tone;
    m.rough = clamp(0.45 + 0.3 * c2, 0.1, 0.95);
  } else if (pat == 9u) {
    // Damascus Steel / Plasma Ripple
    let p3 = lp * sc * 1.8;
    let w = sin(p3.x * 2.1 + sin(p3.y * 3.3 + cos(p3.z * 2.7)) * 2.2);
    let band = 0.5 + 0.5 * sin(w * 5.0);
    m.alb *= (0.62 + 0.68 * band);
    m.metal = clamp(m.metal + 0.25, 0.0, 1.0);
    m.rough = clamp(mix(0.36, 0.12, band), 0.08, 0.9);
  } else {
    // Battle-Worn Chipped Steel
    let n1 = rigHash2(floor(uv * 5.0));
    let n2 = rigHash2(floor(uv * 14.0));
    let scratch = smoothstep(0.86, 0.96, sin(uv.x * 11.0 + uv.y * 4.0 + n1 * 6.0) * 0.5 + 0.5) * step(0.55, n2);
    m.alb = mix(m.alb * (0.76 + 0.32 * n1), vec3f(0.68, 0.72, 0.78), scratch * 0.85);
    m.metal = clamp(mix(m.metal, 0.95, scratch), 0.0, 1.0);
    m.rough = clamp(mix(m.rough + 0.15 * (1.0 - n1), 0.16, scratch), 0.08, 0.95);
  }
  return m;
}

fn shadeRig(p: vec3f, n: vec3f, rd: vec3f, hitIdx: i32) -> vec3f {
  let b = u32(hitIdx) * 4u;
  let v0 = primBuf[b];
  let v1 = primBuf[b + 1u];
  let v2 = primBuf[b + 2u];
  let v3 = primBuf[b + 3u];
  let fl = bitcast<u32>(v0.w);
  let shape = fl & 7u;
  let mirror = (fl & 64u) != 0u;
  let useTint = (fl & 128u) != 0u;
  let origIdx = i32((fl >> 12u) & 0xFFu);
  let pat = (fl >> 20u) & 15u;
  let texSlot = (fl >> 24u) & 31u;
  let sc = rigScaleFromCode((fl >> 29u) & 7u);
  let am = unpack4x8unorm(bitcast<u32>(v3.x));
  let er = unpack4x8unorm(bitcast<u32>(v3.y));
  var qq = p;
  var nn = n;
  if (mirror) {
    if (qq.x < 0.0) { nn.x = -nn.x; }
    qq.x = abs(qq.x);
  }
  let lp = qrot(v1, qq - v0.xyz);
  let ln = normalize(qrot(v1, nn));
  var alb = am.rgb;
  if (shape == 7u) {
    alb = sampleRigVolume(lp, v2.xyz, v2.w).rgb * am.rgb;
  }
  let ecol = select(er.rgb, cam.tint.rgb, useTint);
  let baseEmit = ecol * v3.z * cam.tint.w;
  let modMat = evalSurfaceMod(lp, ln, pat, texSlot, sc, alb, baseEmit, ecol, am.w, clamp(er.w, 0.08, 0.95));
  alb = modMat.alb;
  let metal = modMat.metal;
  let rough = modMat.rough;
  let emit = modMat.emit;

  let preset = i32(cam.sel.y + 0.5);
  let keyDir = normalize(vec3f(0.55, 0.85, 0.65));
  let rimDir = normalize(vec3f(-0.75, 0.45, -0.55));
  let fillDir = normalize(vec3f(-0.4, 0.25, 0.85));

  var keyCol = vec3f(1.65, 1.72, 1.85);
  var rimCol = vec3f(0.15, 1.45, 1.85);
  var fillCol = vec3f(1.15, 0.25, 0.55);
  if (preset == 1) {
    keyCol = vec3f(1.85, 1.82, 1.78);
    rimCol = vec3f(0.7, 0.85, 1.0);
    fillCol = vec3f(0.5, 0.52, 0.58);
  } else if (preset == 2) {
    keyCol = vec3f(2.0, 1.25, 0.65);
    rimCol = vec3f(0.25, 0.85, 1.4);
    fillCol = vec3f(1.3, 0.4, 0.15);
  }

  let ao = calcAO(p, n);
  let sh = softShadow(p + n * 0.008, keyDir, 0.02, 3.0);
  let v = -rd;
  let ndv = max(dot(n, v), 0.001);
  let f0 = mix(vec3f(0.04), alb, metal);
  let fres = f0 + (vec3f(1.0) - f0) * pow(1.0 - ndv, 5.0);
  let specPow = mix(96.0, 8.0, rough * rough);
  let diffAlb = alb * (1.0 - metal * 0.85);

  var col = vec3f(0.0);
  // Key light
  {
    let ndl = max(dot(n, keyDir), 0.0);
    let h = normalize(keyDir + v);
    let spec = pow(max(dot(n, h), 0.0), specPow) * (0.25 + 1.4 * (1.0 - rough));
    col += (diffAlb * ndl + fres * spec) * keyCol * sh;
  }
  // Rim light
  {
    let ndl = max(dot(n, rimDir), 0.0);
    let h = normalize(rimDir + v);
    let spec = pow(max(dot(n, h), 0.0), specPow * 0.7) * (0.3 + 1.1 * (1.0 - rough));
    col += (diffAlb * ndl * 0.45 + fres * spec) * rimCol * ao;
  }
  // Fill light
  {
    let ndl = max(dot(n, fillDir), 0.0);
    col += diffAlb * ndl * 0.35 * fillCol * ao;
  }

  // Ambient + subtle reflection
  let reflDir = reflect(rd, n);
  let env = skyCol(reflDir, preset);
  col += diffAlb * (0.22 + 0.18 * n.y) * ao + fres * env * (1.0 - rough * 0.75) * 1.1;
  col += emit;

  // Selection highlight pulse on the active primitive
  let selIdx = i32(cam.sel.x);
  if (selIdx >= 0 && origIdx == selIdx) {
    let pulse = 0.55 + 0.45 * sin(cam.pos.w * 6.0);
    let edge = pow(1.0 - ndv, 2.2);
    col += vec3f(0.05, 0.92, 1.0) * (0.14 + 0.65 * edge) * pulse;
  }
  return col;
}

fn shadeFloor(p: vec3f, rd: vec3f) -> vec3f {
  let preset = i32(cam.sel.y + 0.5);
  let dist = length(p.xz);
  let fade = exp(-dist * dist * 0.032);
  var base = vec3f(0.025, 0.032, 0.052);
  if (preset == 1) { base = vec3f(0.07, 0.075, 0.09); }
  if (cam.sel.z > 0.5) {
    let g1 = abs(fract(p.xz + 0.5) - 0.5);
    let g4 = abs(fract(p.xz * 4.0 + 0.5) - 0.5);
    let l1 = smoothstep(0.028, 0.008, min(g1.x, g1.y));
    let l4 = smoothstep(0.045, 0.012, min(g4.x, g4.y)) * 0.35;
    let axisX = smoothstep(0.018, 0.004, abs(p.z)) * step(0.0, p.x) * 0.9;
    let axisZ = smoothstep(0.018, 0.004, abs(p.x)) * step(0.0, p.z) * 0.9;
    base += vec3f(0.02, 0.52, 0.68) * (l1 * 0.42 + l4 * 0.25);
    base += vec3f(1.0, 0.22, 0.36) * axisX * 0.55;
    base += vec3f(0.18, 0.55, 1.0) * axisZ * 0.55;
  }
  // Soft rig contact shadow + single-bounce mirror reflection
  let keyDir = normalize(vec3f(0.55, 0.85, 0.65));
  let sh = softShadow(p + vec3f(0.0, 0.01, 0.0), keyDir, 0.02, 3.5);
  var col = base * (0.42 + 0.58 * sh);

  let reflRd = reflect(rd, vec3f(0.0, 1.0, 0.0));
  var rt = 0.04;
  for (var k = 0; k < 32; k++) {
    let h = mapRig(p + reflRd * rt);
    if (h.d < 0.004 && h.idx >= 0) {
      let rp = p + reflRd * rt;
      let rn = calcNormal(rp);
      col += shadeRig(rp, rn, reflRd, h.idx) * 0.26 * exp(-rt * 0.45);
      break;
    }
    rt += h.d;
    if (rt > 4.5) { break; }
  }
  return mix(skyCol(rd, preset), col, fade);
}

fn aces(x: vec3f) -> vec3f {
  let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3f(0.0), vec3f(1.0));
}

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))[vi];
  return vec4f(p, 0.0, 1.0);
}

@fragment fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let dims = vec2f(cam.pickNdc.w, cam.boundC.w);
  let uv = frag.xy / max(dims, vec2f(1.0));
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let rd = normalize(cam.fwd.xyz + cam.right.xyz * (ndc.x * cam.fwd.w * cam.right.w) + cam.up.xyz * (ndc.y * cam.fwd.w));
  let ro = cam.pos.xyz;

  // Floor plane intersection at y = 0
  var tFloor = 1e9;
  if (cam.sel.w > 0.5 && rd.y < -0.001 && ro.y > 0.001) {
    let tf = -ro.y / rd.y;
    if (tf > 0.0 && tf < 28.0) { tFloor = tf; }
  }

  var t = 0.05;
  var hitIdx: i32 = -1;
  let maxT = min(22.0, tFloor);
  for (var i = 0; i < 96; i++) {
    let h = mapRig(ro + rd * t);
    if (h.d < 0.0018) { hitIdx = h.idx; break; }
    t += h.d;
    if (t > maxT) { break; }
  }

  let preset = i32(cam.sel.y + 0.5);
  var col = skyCol(rd, preset);
  if (hitIdx >= 0) {
    let p = ro + rd * t;
    let n = calcNormal(p);
    col = shadeRig(p, n, rd, hitIdx);
  } else if (tFloor < 1e8) {
    col = shadeFloor(ro + rd * tFloor, rd);
  }

  // Translucent hologram ghost preview when a boolean cutter (subtract/intersect) is selected!
  let cutIdx = findSelectedCutter();
  if (cutIdx >= 0) {
    let cb = u32(cutIdx) * 4u;
    let cfl = bitcast<u32>(primBuf[cb].w);
    let cop = (cfl >> 3u) & 7u;
    var ct = 0.05;
    for (var k = 0; k < 56; k++) {
      let cd = evalOnePrim(ro + rd * ct, cb);
      if (cd < 0.003) {
        let cp = ro + rd * ct;
        let cn = calcCutterNormal(cp, cb);
        let ndv = abs(dot(cn, rd));
        let rim = pow(1.0 - ndv, 2.0);
        let scan = 0.72 + 0.28 * sin((cp.y + cp.x * 0.5) * 85.0 - cam.pos.w * 5.0);
        let ghostCol = select(vec3f(1.0, 0.22, 0.45), vec3f(1.0, 0.78, 0.12), cop >= 4u);
        let occ = select(1.0, 0.45, hitIdx >= 0 && ct > t);
        let alpha = clamp((0.18 + 0.65 * rim) * scan * occ, 0.0, 0.82);
        col = mix(col, ghostCol * (1.2 + 0.9 * rim), alpha);
        break;
      }
      ct += cd;
      if (ct > 14.0) { break; }
    }
  }

  // Subtle vignette + ACES tonemap + sRGB
  let vig = 1.0 - 0.16 * dot(ndc, ndc);
  col = pow(aces(col * 1.05 * vig), vec3f(1.0 / 2.2));
  return vec4f(col, 1.0);
}

@fragment fn fsPick() -> @location(0) vec4f {
  let ndc = cam.pickNdc.xy;
  let rd = normalize(cam.fwd.xyz + cam.right.xyz * (ndc.x * cam.fwd.w * cam.right.w) + cam.up.xyz * (ndc.y * cam.fwd.w));
  let ro = cam.pos.xyz;
  var t = 0.05;
  for (var i = 0; i < 96; i++) {
    let h = mapRig(ro + rd * t);
    if (h.d < 0.003 && h.idx >= 0) {
      let p = ro + rd * t;
      let fl = bitcast<u32>(primBuf[u32(h.idx) * 4u].w);
      let origIdx = f32((fl >> 12u) & 0xFFu);
      return vec4f(origIdx, p.x, p.y, p.z);
    }
    t += h.d;
    if (t > 24.0) { break; }
  }
  return vec4f(-1.0, 0.0, 0.0, 0.0);
}
`;

export async function createSDFViewport(canvas) {
  if (!navigator.gpu) throw new Error('WebGPU is required for SHAPE//FORGE.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter found.');
  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const mod = device.createShaderModule({ code: WGSL, label: 'sdf-forge' });
  const info = await mod.getCompilationInfo();
  const errs = info.messages.filter((m) => m.type === 'error');
  if (errs.length) throw new Error('SDF Forge WGSL error:\n' + errs.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n'));

  const F = GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, buffer: { type: 'uniform' } },
      { binding: 1, visibility: F, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
      { binding: 3, visibility: F, sampler: { type: 'filtering' } },
      { binding: 4, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      { binding: 5, visibility: F, sampler: { type: 'filtering' } },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const tri = { topology: 'triangle-list' };

  const pipeline = device.createRenderPipeline({
    layout, vertex: { module: mod, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
  });
  const pickPipeline = device.createRenderPipeline({
    layout, vertex: { module: mod, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mod, entryPoint: 'fsPick', targets: [{ format: 'rgba32float' }] },
  });

  const camBuf = device.createBuffer({ size: 8 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const primBuf = device.createBuffer({ size: MAX_VIEWPORT_PRIMS * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const pickTex = device.createTexture({ size: [1, 1], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const pickRead = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  const atlas = createVolumeAtlas(device);
  const texAtlas = createTextureAtlas(device);
  let boundAtlasVer = -1;
  let boundTexVer = -1;
  let bindGroup = null;
  function ensureBindGroup() {
    if (bindGroup && boundAtlasVer === atlas.version && boundTexVer === texAtlas.version) return bindGroup;
    boundAtlasVer = atlas.version;
    boundTexVer = texAtlas.version;
    bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: camBuf } },
        { binding: 1, resource: { buffer: primBuf } },
        { binding: 2, resource: atlas.view },
        { binding: 3, resource: atlas.sampler },
        { binding: 4, resource: texAtlas.view },
        { binding: 5, resource: texAtlas.sampler },
      ],
    });
    return bindGroup;
  }

  const camData = new Float32Array(32);
  let primCount = 0;
  let bound = [0, 1, 0, 1.5];
  let pickBusy = false;

  const cam = {
    target: [0, 0.98, 0],
    yaw: 0.48,
    pitch: 0.24,
    dist: 3.1,
    fov: 42,
  };

  function getBasis() {
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const pos = [
      cam.target[0] + sy * cp * cam.dist,
      cam.target[1] + sp * cam.dist,
      cam.target[2] + cy * cp * cam.dist,
    ];
    const fx = cam.target[0] - pos[0], fy = cam.target[1] - pos[1], fz = cam.target[2] - pos[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const fwd = [fx / fl, fy / fl, fz / fl];
    // right = normalize(cross(fwd, up0))
    let rx = -fwd[2], ry = 0, rz = fwd[0];
    const rl = Math.hypot(rx, ry, rz) || 1;
    const right = [rx / rl, 0, rz / rl];
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];
    const tanHalf = Math.tan((cam.fov * Math.PI) / 360);
    const aspect = Math.max(0.1, canvas.width / Math.max(1, canvas.height));
    return { pos, fwd, right, up, tanHalf, aspect };
  }

  function project(worldPos, cssW, cssH) {
    const b = getBasis();
    const dx = worldPos[0] - b.pos[0], dy = worldPos[1] - b.pos[1], dz = worldPos[2] - b.pos[2];
    const z = dx * b.fwd[0] + dy * b.fwd[1] + dz * b.fwd[2];
    if (z <= 0.05) return null;
    const x = dx * b.right[0] + dy * b.right[1] + dz * b.right[2];
    const y = dx * b.up[0] + dy * b.up[1] + dz * b.up[2];
    const ndcX = x / (z * b.tanHalf * b.aspect);
    const ndcY = y / (z * b.tanHalf);
    return {
      x: (ndcX * 0.5 + 0.5) * cssW,
      y: (0.5 - ndcY * 0.5) * cssH,
      z,
    };
  }

  function setPrimitives(f32, count, bnd) {
    primCount = Math.max(0, Math.min(MAX_VIEWPORT_PRIMS, count | 0));
    if (bnd) bound = bnd;
    if (primCount > 0) {
      device.queue.writeBuffer(primBuf, 0, f32.buffer, f32.byteOffset, primCount * 64);
    }
  }

  function writeCam(opts = {}) {
    const b = getBasis();
    camData[0] = b.pos[0]; camData[1] = b.pos[1]; camData[2] = b.pos[2]; camData[3] = opts.time || 0;
    camData[4] = b.fwd[0]; camData[5] = b.fwd[1]; camData[6] = b.fwd[2]; camData[7] = b.tanHalf;
    camData[8] = b.right[0]; camData[9] = b.right[1]; camData[10] = b.right[2]; camData[11] = b.aspect;
    camData[12] = b.up[0]; camData[13] = b.up[1]; camData[14] = b.up[2]; camData[15] = primCount;
    camData[16] = opts.selectedIdx ?? -1;
    camData[17] = opts.lighting ?? 0;
    camData[18] = opts.showGrid === false ? 0 : 1;
    camData[19] = opts.showFloor === false ? 0 : 1;
    const tc = opts.tint || [0.02, 0.85, 0.91];
    camData[20] = tc[0]; camData[21] = tc[1]; camData[22] = tc[2]; camData[23] = opts.glowScale ?? 1.0;
    camData[24] = opts.pickX ?? 0; camData[25] = opts.pickY ?? 0; camData[26] = bound[3]; camData[27] = canvas.width;
    camData[28] = bound[0]; camData[29] = bound[1]; camData[30] = bound[2]; camData[31] = canvas.height;
    device.queue.writeBuffer(camBuf, 0, camData);
  }

  function render(opts = {}) {
    if (canvas.width < 2 || canvas.height < 2) return;
    writeCam(opts);
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store',
        clearValue: { r: 0.02, g: 0.03, b: 0.06, a: 1 },
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, ensureBindGroup());
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
  }

  async function pick(ndcX, ndcY, opts = {}) {
    if (pickBusy) return null;
    pickBusy = true;
    try {
      writeCam({ ...opts, pickX: ndcX, pickY: ndcY });
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [{
          view: pickTex.createView(),
          loadOp: 'clear', storeOp: 'store',
          clearValue: { r: -1, g: 0, b: 0, a: 0 },
        }],
      });
      pass.setPipeline(pickPipeline);
      pass.setBindGroup(0, ensureBindGroup());
      pass.draw(3);
      pass.end();
      enc.copyTextureToBuffer({ texture: pickTex }, { buffer: pickRead, bytesPerRow: 256 }, [1, 1]);
      device.queue.submit([enc.finish()]);
      await pickRead.mapAsync(GPUMapMode.READ);
      const out = Array.from(new Float32Array(pickRead.getMappedRange(0, 16)));
      pickRead.unmap();
      return out[0] >= 0 ? { index: Math.round(out[0]), pos: [out[1], out[2], out[3]] } : null;
    } finally {
      pickBusy = false;
    }
  }

  return { device, atlas, texAtlas, cam, getBasis, project, setPrimitives, render, pick };
}
