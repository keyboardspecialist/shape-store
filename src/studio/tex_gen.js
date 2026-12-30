// SHAPE//TEX — WebGPU Procedural Seamless Texture Generator & Dual 2D/3D PBR Preview Engine.
// All 12 procedural generators, weathering passes, and overlays use exact periodic integer-lattice
// math so every texture tiles 100% seamlessly at [0,1]^2 with zero boundary discontinuities.

export const GENERATORS = [
  { id: 'carbon_weave',      index: 0,  name: 'Carbon Weave',      desc: 'Twill carbon fiber weave with resin sheen' },
  { id: 'hex_armor',         index: 1,  name: 'Hex Armor',         desc: 'Interlocking beveled ballistic hex tiles + rivets' },
  { id: 'cyber_circuit',     index: 2,  name: 'Cyber Circuit',     desc: 'Orthogonal PCB traces, pads, IC blocks & neon buses' },
  { id: 'scratched_steel',   index: 3,  name: 'Scratched Steel',   desc: 'Anisotropic brushed titanium + directional scratches' },
  { id: 'hazard_metal',      index: 4,  name: 'Hazard Metal',      desc: 'Diamond-plate tread + worn diagonal safety stripes' },
  { id: 'tactical_leather',  index: 5,  name: 'Tactical Leather',  desc: 'Pebbled Voronoi ballistic cordura + stitched seams' },
  { id: 'brutalist_concrete',index: 6,  name: 'Brutalist Concrete',desc: 'Poured architectural slabs, tie-holes, cracks & streaks' },
  { id: 'corrugated_rust',   index: 7,  name: 'Corrugated Rust',   desc: 'Slum corrugated sheet metal + rust blooms & drips' },
  { id: 'holo_grid',         index: 8,  name: 'Holo Grid',         desc: 'Neon cyber data-grid + sub-cells + glowing nodes' },
  { id: 'tech_vent',         index: 9,  name: 'Tech Vent',         desc: 'Recessed industrial cooling louvers + reactor glow' },
  { id: 'obsidian_trim',     index: 10, name: 'Obsidian Trim',     desc: 'Veined dark cyber-basalt with metallic & neon veins' },
  { id: 'graffiti_plaster',  index: 11, name: 'Graffiti Plaster',  desc: 'Stained urban plaster with spraypaint & peeling grime' },
];

export const GENERATOR_BY_ID = Object.fromEntries(GENERATORS.map((g) => [g.id, g]));

export const OVERLAYS = [
  { id: 'none',           index: 0, name: 'None' },
  { id: 'hazard',         index: 1, name: 'Hazard Stripes' },
  { id: 'panels',         index: 2, name: 'Armor Panels' },
  { id: 'hex_micro',      index: 3, name: 'Micro Hex Mesh' },
  { id: 'grime_splatter', index: 4, name: 'Oil / Grime Splatter' },
  { id: 'scanlines',      index: 5, name: 'Holo Scanlines' },
];

export const OVERLAY_BY_ID = Object.fromEntries(OVERLAYS.map((o) => [o.id, o]));

export const DEFAULT_PARAMS = {
  generator: 'carbon_weave',
  seed: 42,
  scale: 4,
  detail: 0.65,
  contrast: 1.05,
  bumpStrength: 1.35,
  colorA: '#121722',
  colorB: '#2a3548',
  colorAccent: '#05d9e8',
  accentGlow: 0.28,
  scratches: 0.12,
  grime: 0.14,
  rust: 0.0,
  edgeWear: 0.18,
  grain: 0.15,
  overlay: 'none',
  overlayStrength: 0.45,
};

export const TEX_PRESETS = [
  {
    id: 'night_city_carbon',
    name: 'Night City Carbon',
    tag: 'Stealth Armor',
    params: {
      generator: 'carbon_weave', seed: 101, scale: 5, detail: 0.72, contrast: 1.15, bumpStrength: 1.5,
      colorA: '#0d111a', colorB: '#263247', colorAccent: '#05d9e8', accentGlow: 0.35,
      scratches: 0.10, grime: 0.08, rust: 0.0, edgeWear: 0.16, grain: 0.12,
      overlay: 'none', overlayStrength: 0.0,
    },
  },
  {
    id: 'arasaka_obsidian',
    name: 'Arasaka Obsidian',
    tag: 'Corp Trim',
    params: {
      generator: 'obsidian_trim', seed: 777, scale: 3, detail: 0.78, contrast: 1.25, bumpStrength: 1.1,
      colorA: '#0b0c14', colorB: '#d4a64a', colorAccent: '#ff2a6d', accentGlow: 0.48,
      scratches: 0.06, grime: 0.05, rust: 0.0, edgeWear: 0.12, grain: 0.08,
      overlay: 'panels', overlayStrength: 0.32,
    },
  },
  {
    id: 'rust_warren_corrugated',
    name: 'Rust Warren Corrugated',
    tag: 'Slums Metal',
    params: {
      generator: 'corrugated_rust', seed: 404, scale: 3, detail: 0.76, contrast: 1.1, bumpStrength: 1.9,
      colorA: '#3b4a56', colorB: '#667580', colorAccent: '#b84a1c', accentGlow: 0.0,
      scratches: 0.28, grime: 0.48, rust: 0.62, edgeWear: 0.35, grain: 0.25,
      overlay: 'grime_splatter', overlayStrength: 0.35,
    },
  },
  {
    id: 'netsec_circuit',
    name: 'NetSec Circuit',
    tag: 'Data Core',
    params: {
      generator: 'cyber_circuit', seed: 2077, scale: 3, detail: 0.80, contrast: 1.18, bumpStrength: 1.4,
      colorA: '#09191b', colorB: '#1e5f68', colorAccent: '#05d9e8', accentGlow: 0.85,
      scratches: 0.08, grime: 0.12, rust: 0.0, edgeWear: 0.20, grain: 0.10,
      overlay: 'scanlines', overlayStrength: 0.22,
    },
  },
  {
    id: 'hazard_industrial',
    name: 'Hazard Industrial',
    tag: 'Heavy Deck',
    params: {
      generator: 'hazard_metal', seed: 512, scale: 3, detail: 0.70, contrast: 1.12, bumpStrength: 1.85,
      colorA: '#1d2128', colorB: '#8c96a4', colorAccent: '#f0b818', accentGlow: 0.08,
      scratches: 0.42, grime: 0.38, rust: 0.18, edgeWear: 0.52, grain: 0.20,
      overlay: 'grime_splatter', overlayStrength: 0.28,
    },
  },
  {
    id: 'tactical_kevlar',
    name: 'Tactical Kevlar',
    tag: 'Ballistic Gear',
    params: {
      generator: 'tactical_leather', seed: 309, scale: 4, detail: 0.74, contrast: 1.08, bumpStrength: 1.55,
      colorA: '#181c22', colorB: '#323a46', colorAccent: '#ff9c2a', accentGlow: 0.15,
      scratches: 0.15, grime: 0.22, rust: 0.0, edgeWear: 0.25, grain: 0.22,
      overlay: 'hex_micro', overlayStrength: 0.24,
    },
  },
  {
    id: 'brutalist_tower',
    name: 'Brutalist Tower',
    tag: 'Megablock',
    params: {
      generator: 'brutalist_concrete', seed: 88, scale: 2, detail: 0.75, contrast: 1.06, bumpStrength: 1.65,
      colorA: '#4e545d', colorB: '#7b828c', colorAccent: '#28323e', accentGlow: 0.0,
      scratches: 0.12, grime: 0.45, rust: 0.10, edgeWear: 0.28, grain: 0.34,
      overlay: 'none', overlayStrength: 0.0,
    },
  },
  {
    id: 'holo_matrix',
    name: 'Holo Matrix',
    tag: 'Cyber Grid',
    params: {
      generator: 'holo_grid', seed: 909, scale: 4, detail: 0.72, contrast: 1.25, bumpStrength: 0.9,
      colorA: '#060c1a', colorB: '#ff2a6d', colorAccent: '#05d9e8', accentGlow: 0.95,
      scratches: 0.0, grime: 0.05, rust: 0.0, edgeWear: 0.08, grain: 0.08,
      overlay: 'scanlines', overlayStrength: 0.38,
    },
  },
  {
    id: 'ballistic_hex',
    name: 'Ballistic Hex',
    tag: 'Exo Plating',
    params: {
      generator: 'hex_armor', seed: 616, scale: 4, detail: 0.75, contrast: 1.15, bumpStrength: 1.8,
      colorA: '#18202c', colorB: '#3a4960', colorAccent: '#05d9e8', accentGlow: 0.55,
      scratches: 0.22, grime: 0.16, rust: 0.0, edgeWear: 0.36, grain: 0.14,
      overlay: 'none', overlayStrength: 0.0,
    },
  },
  {
    id: 'reactor_vent',
    name: 'Reactor Vent',
    tag: 'Cooling Bay',
    params: {
      generator: 'tech_vent', seed: 256, scale: 2, detail: 0.70, contrast: 1.16, bumpStrength: 2.0,
      colorA: '#1c222b', colorB: '#465264', colorAccent: '#ff2a6d', accentGlow: 0.88,
      scratches: 0.24, grime: 0.32, rust: 0.08, edgeWear: 0.34, grain: 0.16,
      overlay: 'hazard', overlayStrength: 0.18,
    },
  },
  {
    id: 'brushed_titanium',
    name: 'Brushed Titanium',
    tag: 'Weapon Alloy',
    params: {
      generator: 'scratched_steel', seed: 73, scale: 4, detail: 0.76, contrast: 1.10, bumpStrength: 1.3,
      colorA: '#4d5868', colorB: '#9aa8ba', colorAccent: '#39ff8a', accentGlow: 0.12,
      scratches: 0.45, grime: 0.16, rust: 0.0, edgeWear: 0.38, grain: 0.16,
      overlay: 'panels', overlayStrength: 0.36,
    },
  },
  {
    id: 'slum_graffiti',
    name: 'Neon Alley Plaster',
    tag: 'Street Wall',
    params: {
      generator: 'graffiti_plaster', seed: 1337, scale: 2, detail: 0.78, contrast: 1.14, bumpStrength: 1.6,
      colorA: '#55524e', colorB: '#2e3138', colorAccent: '#ff2a6d', accentGlow: 0.25,
      scratches: 0.18, grime: 0.50, rust: 0.14, edgeWear: 0.22, grain: 0.36,
      overlay: 'grime_splatter', overlayStrength: 0.30,
    },
  },
];

export function hexToRgb01(hex) {
  const s = String(hex || '#808080').replace('#', '').trim();
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [0.5, 0.5, 0.5];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ============================================================================
// WGSL 1: PROCEDURAL SEAMLESS SYNTHESIS (PASS 1: ALBEDO + HEIGHT/ROUGH/AO/EMIT)
// ============================================================================
const SYNTH_WGSL = /* wgsl */ `
const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

struct TexParams {
  p0: vec4f, // x: generatorId, y: seed, z: scale (int 1..12), w: detail (0..1)
  p1: vec4f, // x: contrast, y: bumpStrength, z: accentGlow, w: overlayId
  p2: vec4f, // x: scratches, y: grime, z: rust, w: edgeWear
  p3: vec4f, // x: grain, y: overlayStrength, z: res, w: unused
  colA: vec4f,
  colB: vec4f,
  colAcc: vec4f,
};

@group(0) @binding(0) var<uniform> u: TexParams;

struct SynthOut {
  @location(0) albedo: vec4f,
  @location(1) hre: vec4f, // r=height, g=roughness, b=ao, a=emissive
};

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

// ---- Exact integer-modulo periodic hash & noise primitives ----
fn pcg(v: u32) -> u32 {
  var s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn wrapCoord(c: i32, p: i32) -> u32 {
  let pm = max(p, 1);
  return u32(((c % pm) + pm) % pm);
}

fn hash21p(cell: vec2i, period: vec2i, seed: u32) -> f32 {
  let cx = wrapCoord(cell.x, period.x);
  let cy = wrapCoord(cell.y, period.y);
  let h = pcg(cx ^ pcg(cy ^ pcg(seed)));
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn hash22p(cell: vec2i, period: vec2i, seed: u32) -> vec2f {
  let cx = wrapCoord(cell.x, period.x);
  let cy = wrapCoord(cell.y, period.y);
  let h1 = pcg(cx ^ pcg(cy ^ pcg(seed)));
  let h2 = pcg(h1 ^ 0x9e3779b9u);
  return vec2f(f32(h1 & 0x00ffffffu), f32(h2 & 0x00ffffffu)) / 16777216.0;
}

fn vnoiseP(uv: vec2f, period: vec2i, seed: u32) -> f32 {
  let pf = vec2f(f32(max(period.x, 1)), f32(max(period.y, 1)));
  let p = uv * pf;
  let i0 = vec2i(floor(p));
  let f = fract(p);
  let t = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = hash21p(i0, period, seed);
  let b = hash21p(i0 + vec2i(1, 0), period, seed);
  let c = hash21p(i0 + vec2i(0, 1), period, seed);
  let d = hash21p(i0 + vec2i(1, 1), period, seed);
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

fn fbmP(uv: vec2f, basePeriod: vec2i, octaves: i32, seed: u32) -> f32 {
  var val = 0.0;
  var amp = 0.5;
  var norm = 0.0;
  var per = max(basePeriod, vec2i(1));
  for (var o = 0; o < 6; o++) {
    if (o >= octaves) { break; }
    val += amp * vnoiseP(uv, per, seed + u32(o) * 197u);
    norm += amp;
    per = per * 2;
    amp *= 0.5;
  }
  return val / max(norm, 1e-4);
}

fn ridgedFbmP(uv: vec2f, basePeriod: vec2i, octaves: i32, seed: u32) -> f32 {
  var val = 0.0;
  var amp = 0.5;
  var norm = 0.0;
  var per = max(basePeriod, vec2i(1));
  for (var o = 0; o < 6; o++) {
    if (o >= octaves) { break; }
    let n = 1.0 - abs(vnoiseP(uv, per, seed + u32(o) * 263u) * 2.0 - 1.0);
    val += amp * n * n;
    norm += amp;
    per = per * 2;
    amp *= 0.5;
  }
  return val / max(norm, 1e-4);
}

// Periodic Voronoi returning (f1, edgeDist, cellId, f2)
fn voronoiP(uv: vec2f, period: vec2i, seed: u32, jitter: f32) -> vec4f {
  let pf = vec2f(f32(max(period.x, 1)), f32(max(period.y, 1)));
  let p = uv * pf;
  let i0 = vec2i(floor(p));
  let f = fract(p);

  var minDist = 8.0;
  var bestOff = vec2i(0, 0);
  var bestR = vec2f(0.0);
  var bestId = 0.0;

  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let off = vec2i(x, y);
      let cell = i0 + off;
      let rnd = hash22p(cell, period, seed);
      let r = vec2f(f32(x), f32(y)) + (vec2f(0.5) + (rnd - vec2f(0.5)) * jitter) - f;
      let d = dot(r, r);
      if (d < minDist) {
        minDist = d;
        bestOff = off;
        bestR = r;
        bestId = hash21p(cell, period, seed + 911u);
      }
    }
  }

  var edgeDist = 8.0;
  var f2 = 8.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let off = vec2i(x, y);
      let cell = i0 + off;
      let rnd = hash22p(cell, period, seed);
      let r = vec2f(f32(x), f32(y)) + (vec2f(0.5) + (rnd - vec2f(0.5)) * jitter) - f;
      let dd = dot(r, r);
      if (off.x != bestOff.x || off.y != bestOff.y) {
        f2 = min(f2, dd);
        let diff = r - bestR;
        let len = length(diff);
        if (len > 1e-4) {
          let ed = dot(0.5 * (bestR + r), diff / len);
          edgeDist = min(edgeDist, ed);
        }
      }
    }
  }
  return vec4f(sqrt(minDist), edgeDist, bestId, sqrt(f2));
}

// Exact seamless rectangularly-periodic hexagonal lattice
// Returns (hexEdgeDist [0 at center, 0.5 at edge], radialDist, cellId, localAngle01)
struct HexSample {
  edgeD: f32,
  radD: f32,
  id: f32,
  local: vec2f,
};

fn hexGridP(uv: vec2f, scale: i32, seed: u32) -> HexSample {
  let ny = max(scale, 1);
  let nx = max(i32(round(f32(ny) * 1.7320508)), 2);
  let sy = f32(nx) / f32(ny);
  let p = vec2f(uv.x * f32(nx), uv.y * f32(ny));

  let ca = floor(p);
  let cb = floor(p - vec2f(0.5));
  let da = (fract(p) - vec2f(0.5)) * vec2f(1.0, sy);
  let db = (fract(p - vec2f(0.5)) - vec2f(0.5)) * vec2f(1.0, sy);

  let useA = dot(da, da) < dot(db, db);
  let d = select(db, da, useA);
  let cell = select(vec2i(cb) * 2 + vec2i(1, 1), vec2i(ca) * 2, useA);
  let h = abs(d);
  let nDiag = normalize(vec2f(1.0, sy));
  let edgeD = max(dot(h, nDiag), h.x);
  let id = hash21p(cell, vec2i(nx * 2, ny * 2), seed);
  return HexSample(edgeD, length(d), id, d);
}

struct MatSample {
  albedo: vec3f,
  height: f32,
  rough: f32,
  ao: f32,
  emissive: f32,
};

// 0. Carbon Weave (2x2 twill carbon fiber)
fn genCarbonWeave(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let n = sc * 4;
  let pf = f32(n);
  let gp = uv * pf;
  let ci = vec2i(floor(gp));
  let f = fract(gp);

  let twill = (((ci.x + ci.y) % 4) + 4) % 4;
  let isHoriz = twill < 2;

  // Along-tow & across-tow coordinates
  let across = select(f.x, f.y, isHoriz);
  let along = select(f.y, f.x, isHoriz);
  let phase = select(f32(twill - 2), f32(twill), isHoriz); // 0 or 1 along 2-cell over-span
  let spanU = (phase + along) * 0.5;

  // Crown profile across the tow & slight arch over the crossing tow
  let crown = pow(max(sin(across * PI), 0.0), 0.55);
  let arch = 0.68 + 0.32 * sin(spanU * PI);
  let gap = smoothstep(0.03, 0.14, across) * smoothstep(0.03, 0.14, 1.0 - across);

  // Micro fiber filaments along each tow
  let filFreq = 12.0 + detail * 10.0;
  let fil = 0.5 + 0.5 * sin(across * PI * filFreq + hash21p(ci, vec2i(n, n), seed) * 3.0);
  let micro = vnoiseP(uv, vec2i(n * 4, n * 4), seed + 31u);

  let h = clamp(crown * arch * (0.86 + 0.14 * fil * detail) * (0.2 + 0.8 * gap), 0.0, 1.0);
  // Anisotropic optical sheen difference between warp and weft tows
  let sheen = select(0.55, 1.0, isHoriz) * (0.75 + 0.25 * arch);
  var col = mix(u.colA.rgb, u.colB.rgb, clamp(sheen * (0.7 + 0.3 * fil), 0.0, 1.0));
  col *= (0.35 + 0.65 * gap) * (0.9 + 0.14 * micro);

  // Optional neon tracer filament woven every 4th tow
  var emit = 0.0;
  if (u.p1.z > 0.02) {
    let tracerIdx = (((ci.y % 4) + 4) % 4) == 0;
    let tracerLine = smoothstep(0.14, 0.03, abs(across - 0.5)) * select(0.0, 1.0, isHoriz && tracerIdx) * gap;
    let str = tracerLine * u.p1.z;
    col = mix(col, u.colAcc.rgb * 1.25, str * 0.85);
    emit = str * 0.9;
  }

  let rough = clamp(mix(0.52, 0.20, gap * crown) + (1.0 - fil) * 0.08 * detail, 0.08, 0.95);
  let ao = clamp(0.28 + 0.72 * gap * arch, 0.0, 1.0);
  return MatSample(col, h, rough, ao, emit);
}

// 1. Hex Armor (interlocking beveled ballistic hex tiles + rivets)
fn genHexArmor(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let hx = hexGridP(uv, sc, seed);
  let bevelW = 0.065 + (1.0 - detail) * 0.03;
  let groove = smoothstep(0.49, 0.45, hx.edgeD);
  let plateau = smoothstep(0.46, 0.46 - bevelW, hx.edgeD);

  // Subtle recessed inner hex ring & center rivet
  let innerRing = smoothstep(0.018, 0.004, abs(hx.edgeD - 0.30));
  let rivetRim = smoothstep(0.085, 0.06, hx.radD);
  let rivetPin = smoothstep(0.048, 0.032, hx.radD);

  let microGrain = fbmP(uv, vec2i(sc * 8, sc * 8), 4, seed + 55u);
  let brushed = vnoiseP(uv, vec2i(sc * 4, sc * 28), seed + 91u);

  var h = groove * (0.28 + 0.58 * plateau) - innerRing * 0.14 * detail;
  h = h - rivetRim * 0.10 + rivetPin * 0.18;
  h += (microGrain - 0.5) * 0.05 * detail;

  let tileShade = 0.86 + 0.28 * hx.id;
  var col = mix(u.colA.rgb, u.colB.rgb, clamp(0.25 + 0.55 * plateau * tileShade + 0.16 * brushed, 0.0, 1.0));
  col *= (0.22 + 0.78 * groove);
  col = mix(col, u.colB.rgb * 1.18, rivetPin * 0.65);

  // Neon seam or inner ring glow
  let seamGlow = smoothstep(0.42, 0.495, hx.edgeD) * (0.45 + 0.55 * step(0.45, hx.id));
  let accentMask = max(seamGlow, innerRing * 0.7) * u.p1.z;
  col = mix(col, u.colAcc.rgb * 1.35, clamp(accentMask * 0.85, 0.0, 1.0));

  let rough = clamp(mix(0.68, 0.32, plateau) + (microGrain - 0.5) * 0.12 - rivetPin * 0.12, 0.1, 0.95);
  let ao = clamp(0.18 + 0.82 * groove - innerRing * 0.25 - (rivetRim - rivetPin) * 0.2, 0.05, 1.0);
  return MatSample(col, clamp(h, 0.0, 1.0), rough, ao, accentMask);
}

// 2. Cyber Circuit (orthogonal PCB traces, pads, IC blocks & emissive neon traces)
fn genCyberCircuit(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let n = sc * 4;
  let pf = f32(n);
  let gp = uv * pf;
  let ci = vec2i(floor(gp));
  let f = fract(gp) - vec2f(0.5);

  let rnd = hash21p(ci, vec2i(n, n), seed);
  let rnd2 = hash21p(ci, vec2i(n, n), seed + 173u);

  // Orthogonal & 45-deg Truchet PCB routing
  var td = 1.0;
  if (rnd < 0.28) {
    // Straight horizontal + optional parallel bus
    td = abs(f.y);
    if (detail > 0.4) { td = min(td, abs(abs(f.y) - 0.26)); }
  } else if (rnd < 0.56) {
    // Straight vertical + parallel bus
    td = abs(f.x);
    if (detail > 0.4) { td = min(td, abs(abs(f.x) - 0.26)); }
  } else if (rnd < 0.78) {
    // 90-deg chamfered corner
    let q = select(f, -f, rnd < 0.67);
    let d1 = max(abs(q.x), -q.y);
    let d2 = max(abs(q.y), -q.x);
    td = min(d1, d2);
  } else {
    // Cross / T-junction
    td = min(abs(f.x), abs(f.y));
  }

  let traceW = 0.055 + (1.0 - detail) * 0.03;
  let trace = smoothstep(traceW + 0.025, traceW - 0.01, td);

  // Solder vias / circular pads
  let hasPad = step(0.62, rnd2);
  let rPad = length(f);
  let padOuter = smoothstep(0.19, 0.15, rPad) * hasPad;
  let padHole = smoothstep(0.08, 0.055, rPad) * hasPad;

  // Coarse IC chip blocks
  let nc = max(sc * 2, 2);
  let cp = uv * f32(nc);
  let icCell = vec2i(floor(cp));
  let icF = fract(cp) - vec2f(0.5);
  let icRnd = hash21p(icCell, vec2i(nc, nc), seed + 401u);
  let hasIc = step(0.68, icRnd);
  let icBox = max(abs(icF.x) - 0.28, abs(icF.y) - 0.22);
  let icBody = smoothstep(0.02, -0.02, icBox) * hasIc;
  let icBevel = smoothstep(0.02, -0.06, icBox) * hasIc;
  let pinWave = smoothstep(0.25, 0.65, sin(icF.x * PI * 10.0));
  let icPins = smoothstep(0.06, 0.03, abs(abs(icF.y) - 0.25)) * step(abs(icF.x), 0.24) * pinWave * hasIc;

  // Substrate fiberglass micro-weave
  let subWeave = (0.5 + 0.5 * sin(uv.x * TAU * f32(n * 4))) * (0.5 + 0.5 * sin(uv.y * TAU * f32(n * 4)));
  let subNoise = fbmP(uv, vec2i(n * 2, n * 2), 3, seed + 61u);

  var h = 0.25 + 0.04 * subWeave * detail + 0.03 * subNoise;
  h = max(h, 0.25 + trace * 0.26);
  h = max(h, 0.25 + padOuter * 0.34);
  h = mix(h, 0.12, padHole);
  h = max(h, 0.25 + icPins * 0.30);
  h = mix(h, 0.68 + 0.24 * icBevel, icBody);

  var col = u.colA.rgb * (0.85 + 0.22 * subWeave + 0.1 * subNoise);
  let activeTrace = step(0.58, hash21p(ci, vec2i(n, n), seed + 887u));
  let metalCol = mix(u.colB.rgb, u.colB.rgb * 1.35 + vec3f(0.08), 0.5);
  col = mix(col, metalCol, max(trace * (1.0 - icBody), max(padOuter, icPins)));
  col = mix(col, u.colA.rgb * 0.25, padHole);
  col = mix(col, mix(u.colA.rgb * 0.45, vec3f(0.06, 0.07, 0.10), 0.65), icBody);

  // Glowing neon active traces + IC status LED dot
  let ledDot = smoothstep(0.055, 0.025, length(icF - vec2f(0.16, 0.10))) * icBody;
  let glowMask = clamp((trace * activeTrace * (1.0 - icBody) + padOuter * activeTrace * 0.7 + ledDot * 1.2) * u.p1.z, 0.0, 1.0);
  col = mix(col, u.colAcc.rgb * 1.4, glowMask * 0.9);

  let rough = clamp(mix(0.46, 0.22, max(trace, max(padOuter, icPins))) + icBody * 0.28, 0.12, 0.92);
  let ao = clamp(0.88 - padHole * 0.65 - smoothstep(0.07, 0.0, abs(icBox)) * hasIc * 0.38, 0.1, 1.0);
  return MatSample(col, clamp(h, 0.0, 1.0), rough, ao, glowMask);
}

// 3. Scratched Steel (anisotropic brushed titanium/steel + directional micro-scratches)
fn genScratchedSteel(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  // Strong horizontal brushed streaks (anisotropic integer periods!)
  let brush1 = fbmP(uv, vec2i(sc * 2, sc * 28), 4, seed + 11u);
  let brush2 = vnoiseP(uv, vec2i(sc * 4, sc * 64), seed + 47u);
  let macroVar = fbmP(uv, vec2i(sc * 2, sc * 2), 3, seed + 83u);

  // Subtle horizontal & vertical machined sheet seams
  let px = fract(uv.x * f32(sc));
  let py = fract(uv.y * f32(sc));
  let seamX = smoothstep(0.014, 0.003, min(px, 1.0 - px));
  let seamY = smoothstep(0.014, 0.003, min(py, 1.0 - py));
  let seam = max(seamX, seamY) * 0.65;
  let panelId = hash21p(vec2i(floor(uv * f32(sc))), vec2i(sc, sc), seed + 199u);

  // Fine directional + diagonal micro-scratches (exact periodic!)
  let s1 = pow(max(1.0 - abs(vnoiseP(uv, vec2i(sc * 3, sc * 36), seed + 313u) * 2.0 - 1.0), 0.0), 10.0);
  let uvDiag = vec2f(fract(uv.x + uv.y), fract(uv.y * 2.0));
  let s2 = pow(max(1.0 - abs(vnoiseP(uvDiag, vec2i(sc * 4, sc * 32), seed + 521u) * 2.0 - 1.0), 0.0), 12.0);
  let microScr = clamp((s1 * 0.7 + s2 * 0.85) * (0.4 + 0.8 * detail), 0.0, 1.0);

  let brushMix = mix(brush1, brush2, 0.35 * detail);
  var h = 0.52 + (brushMix - 0.5) * 0.22 + (macroVar - 0.5) * 0.08 - microScr * 0.14 - seam * 0.35;

  let tone = clamp(0.25 + 0.55 * brushMix + (panelId - 0.5) * 0.16 + (macroVar - 0.5) * 0.12, 0.0, 1.0);
  var col = mix(u.colA.rgb, u.colB.rgb, tone);
  col = mix(col, mix(u.colB.rgb, vec3f(0.95), 0.45), microScr * 0.55);
  col *= (1.0 - seam * 0.65);

  // Optional neon accent pinstripe near panel edge
  let stripe = smoothstep(0.018, 0.004, abs(py - 0.08)) * u.p1.z;
  col = mix(col, u.colAcc.rgb * 1.25, stripe * 0.8);

  let rough = clamp(0.22 + (1.0 - brushMix) * 0.24 - microScr * 0.12 + seam * 0.35, 0.08, 0.92);
  let ao = clamp(1.0 - seam * 0.65 - microScr * 0.18, 0.15, 1.0);
  return MatSample(col, clamp(h, 0.0, 1.0), rough, ao, stripe);
}

// 4. Hazard Metal (diamond-plate metal + worn diagonal hazard stripes)
fn genHazardMetal(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let n = sc * 4;
  let gp = uv * f32(n);
  let ci = vec2i(floor(gp));
  let f = fract(gp) - vec2f(0.5);

  // Alternating 90-degree diamond tread lugs
  let alt = (((ci.x + ci.y) % 2) + 2) % 2;
  let q = select(f.yx, f, alt == 0);
  // Elongated almond/diamond lug SDF
  let lugD = length(vec2f(q.x * 1.45, q.y * 3.6)) - 0.48;
  let lug = smoothstep(0.12, -0.08, lugD);
  let lugCrown = smoothstep(0.05, -0.30, lugD);

  // Diagonal safety stripes (exact integer period!)
  let stripeFreq = f32(sc * 2);
  let stripeNoise = fbmP(uv, vec2i(sc * 8, sc * 8), 4, seed + 211u);
  let diag = fract((uv.x + uv.y) * stripeFreq + (stripeNoise - 0.5) * 0.035);
  let stripeMask = smoothstep(0.46, 0.50, diag) * smoothstep(0.99, 0.95, diag);

  // Chipped paint wear concentrated on raised tread tops + blotchy wear
  let wearNoise = fbmP(uv, vec2i(sc * 6, sc * 6), 4, seed + 389u);
  let paintChip = smoothstep(0.48, 0.72, wearNoise + lugCrown * 0.42 + detail * 0.12);

  let metalTex = fbmP(uv, vec2i(sc * 10, sc * 10), 3, seed + 77u);
  let paintCol = mix(u.colA.rgb, u.colAcc.rgb, stripeMask);
  let bareMetal = mix(u.colA.rgb * 0.6, u.colB.rgb, 0.55 + 0.35 * metalTex + 0.15 * lugCrown);

  var col = mix(paintCol, bareMetal, clamp(paintChip * 0.85, 0.0, 1.0));
  col *= (0.85 + 0.25 * lugCrown);

  let h = clamp(0.28 + lug * 0.38 + lugCrown * 0.26 + (metalTex - 0.5) * 0.06 * detail, 0.0, 1.0);
  let rough = clamp(mix(0.56, 0.26, paintChip * 0.7 + lugCrown * 0.3) + (1.0 - metalTex) * 0.1, 0.14, 0.92);
  let ao = clamp(0.75 + 0.25 * lug - smoothstep(0.18, 0.0, abs(lugD)) * 0.22, 0.25, 1.0);
  let emit = stripeMask * (1.0 - paintChip) * u.p1.z * 0.45;
  return MatSample(col, h, rough, ao, emit);
}

// 5. Tactical Leather (pebbled Voronoi ballistic leather / cordura + seam lines)
fn genTacticalLeather(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let per = vec2i(sc * 10, sc * 10);
  let vor = voronoiP(uv, per, seed + 17u, 0.88);
  let microVor = voronoiP(uv, per * 2, seed + 137u, 0.82);

  // Rounded leather pebble dome
  let dome = smoothstep(0.0, 0.24, vor.y);
  let pebble = pow(max(dome, 0.0), 0.65) * (0.84 + 0.16 * smoothstep(0.0, 0.22, microVor.y) * detail);

  // Stitched ballistic panel seams
  let sp = uv * f32(sc);
  let fx = fract(sp.x);
  let fy = fract(sp.y);
  let seamX = smoothstep(0.032, 0.005, min(fx, 1.0 - fx));
  let seamY = smoothstep(0.032, 0.005, min(fy, 1.0 - fy));
  let seam = max(seamX, seamY);

  // Parallel stitch thread lines flanking seams
  let stitchBandX = smoothstep(0.012, 0.003, abs(min(fx, 1.0 - fx) - 0.055));
  let stitchDashX = smoothstep(0.30, 0.55, sin(uv.y * TAU * f32(sc * 14)));
  let stitchBandY = smoothstep(0.012, 0.003, abs(min(fy, 1.0 - fy) - 0.055));
  let stitchDashY = smoothstep(0.30, 0.55, sin(uv.x * TAU * f32(sc * 14)));
  let stitch = max(stitchBandX * stitchDashX, stitchBandY * stitchDashY) * (1.0 - seam);

  let macroVar = fbmP(uv, vec2i(sc * 3, sc * 3), 3, seed + 311u);
  let h = clamp(0.24 + pebble * 0.56 - seam * 0.36 + stitch * 0.22 + (macroVar - 0.5) * 0.06, 0.0, 1.0);

  let cellShade = 0.86 + 0.26 * vor.z;
  var col = mix(u.colA.rgb, u.colB.rgb, clamp(pebble * 0.72 * cellShade + (macroVar - 0.5) * 0.16, 0.0, 1.0));
  col *= (1.0 - seam * 0.55);
  col = mix(col, mix(u.colB.rgb, u.colAcc.rgb, 0.75), stitch * 0.9);

  let rough = clamp(mix(0.76, 0.38, pebble) + seam * 0.2 - stitch * 0.1, 0.2, 0.95);
  let ao = clamp(0.45 + 0.55 * dome - seam * 0.42, 0.1, 1.0);
  let emit = stitch * u.p1.z * 0.65;
  return MatSample(col, h, rough, ao, emit);
}

// 6. Brutalist Concrete (poured architectural slabs, tie-holes, cracks & rain streaks)
fn genBrutalistConcrete(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let sx = sc;
  let sy = sc * 2;
  let gp = vec2f(uv.x * f32(sx), uv.y * f32(sy));
  let ci = vec2i(floor(gp));
  let f = fract(gp);

  let slabId = hash21p(ci, vec2i(sx, sy), seed + 23u);
  let jointX = smoothstep(0.022, 0.004, min(f.x, 1.0 - f.x));
  let jointY = smoothstep(0.036, 0.007, min(f.y, 1.0 - f.y));
  let joint = max(jointX, jointY);

  // Architectural form-tie recessed bolt holes near slab corners
  let corner = abs(f - vec2f(0.5));
  let holeDist = length((corner - vec2f(0.34, 0.26)) * vec2f(1.0, 0.55));
  let tieHole = smoothstep(0.038, 0.020, holeDist);
  let tieRim = smoothstep(0.056, 0.036, holeDist) * (1.0 - tieHole);

  // Aggregate texture + pitted air bubbles
  let agg = fbmP(uv, vec2i(sc * 6, sc * 6), 5, seed + 97u);
  let pitsVor = voronoiP(uv, vec2i(sc * 14, sc * 14), seed + 239u, 0.92);
  let pits = smoothstep(0.16, 0.05, pitsVor.x) * step(0.55, pitsVor.z) * detail;

  // Vertical rainwater grime streaks
  let streak = fbmP(uv, vec2i(sc * 10, sc * 2), 4, seed + 409u);
  let drip = smoothstep(0.45, 0.78, streak) * (1.0 - f.y * 0.45);

  // Jagged hairline cracks
  let crackVor = voronoiP(fract(uv + (vec2f(agg, streak) - vec2f(0.5)) * 0.04), vec2i(sc * 3, sc * 3), seed + 613u, 0.9);
  let crack = smoothstep(0.028, 0.004, crackVor.y) * step(0.52, crackVor.z) * (0.4 + 0.6 * detail);

  var h = 0.58 + (agg - 0.5) * 0.24 - joint * 0.42 - tieHole * 0.45 + tieRim * 0.06 - pits * 0.22 - crack * 0.32;

  let tone = clamp(0.28 + 0.5 * agg + (slabId - 0.5) * 0.18, 0.0, 1.0);
  var col = mix(u.colA.rgb, u.colB.rgb, tone);
  col = mix(col, u.colA.rgb * 0.52, drip * 0.48);
  col = mix(col, u.colA.rgb * 0.28, max(joint, max(tieHole, crack)));
  col = mix(col, u.colA.rgb * 0.45, pits * 0.65);

  // Optional subtle painted brutalist accent band
  let band = smoothstep(0.06, 0.02, abs(f.y - 0.5)) * step(0.65, slabId) * u.p1.z;
  col = mix(col, u.colAcc.rgb, band * 0.75);

  let rough = clamp(0.74 + (1.0 - agg) * 0.18 + pits * 0.1 - drip * 0.12, 0.45, 0.98);
  let ao = clamp(0.95 - joint * 0.62 - tieHole * 0.72 - crack * 0.58 - pits * 0.35, 0.08, 1.0);
  return MatSample(col, clamp(h, 0.0, 1.0), rough, ao, band * 0.35);
}

// 7. Corrugated Rust (slum corrugated sheet metal + oxidized rust patches & grime drips)
fn genCorrugatedRust(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let ribs = f32(sc * 4);
  let wave = 0.5 + 0.5 * sin(uv.x * TAU * ribs);
  let ribProfile = smoothstep(0.08, 0.92, wave);

  // Horizontal overlapping sheet seams + rivets
  let py = fract(uv.y * f32(sc));
  let seam = smoothstep(0.032, 0.005, py);
  let rivetX = fract(uv.x * ribs + 0.25) - 0.5;
  let rivetY = py - 0.07;
  let rivet = smoothstep(0.11, 0.05, length(vec2f(rivetX * 0.45, rivetY * 2.5)));

  // Organic rust blooms & crusty micro-pitting
  let rustMacro = fbmP(uv, vec2i(sc * 3, sc * 3), 5, seed + 157u);
  let rustFine = fbmP(uv, vec2i(sc * 12, sc * 12), 4, seed + 293u);
  let rustVal = rustMacro * 0.72 + rustFine * 0.28 + (1.0 - ribProfile) * 0.14 + seam * 0.22;
  let rustMask = smoothstep(0.46, 0.68, rustVal);

  // Vertical grime & rust runoff drips
  let dripNoise = fbmP(uv, vec2i(sc * 12, sc * 2), 4, seed + 449u);
  let drip = smoothstep(0.50, 0.80, dripNoise) * (1.0 - ribProfile * 0.45);

  let metalGrain = fbmP(uv, vec2i(sc * 6, sc * 14), 3, seed + 71u);
  var col = mix(u.colA.rgb, u.colB.rgb, clamp(0.25 + 0.55 * ribProfile + (metalGrain - 0.5) * 0.2, 0.0, 1.0));
  let rustColA = mix(vec3f(0.42, 0.16, 0.07), u.colAcc.rgb, 0.45);
  let rustColB = mix(vec3f(0.68, 0.29, 0.10), u.colAcc.rgb * 1.15, 0.35);
  let rustCol = mix(rustColA, rustColB, rustFine);

  col = mix(col, rustCol, rustMask * 0.92);
  col = mix(col, col * 0.42, drip * 0.5);
  col = mix(col, u.colB.rgb * 1.1, rivet * 0.6);
  col *= (1.0 - seam * 0.55);

  var h = 0.18 + ribProfile * 0.62 - seam * 0.24 + rivet * 0.16;
  h += (rustFine - 0.5) * 0.12 * rustMask * detail + (metalGrain - 0.5) * 0.04;

  let rough = clamp(mix(0.36, 0.92, rustMask) + drip * 0.12 - rivet * 0.12, 0.16, 0.98);
  let ao = clamp(0.55 + 0.45 * ribProfile - seam * 0.45 - drip * 0.18, 0.12, 1.0);
  return MatSample(col, clamp(h, 0.0, 1.0), rough, ao, 0.0);
}

// 8. Holo Grid (neon cyber data-grid + sub-cells + glowing intersections)
fn genHoloGrid(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let nMain = sc * 2;
  let nSub = sc * 8;
  let fm = fract(uv * f32(nMain));
  let fs = fract(uv * f32(nSub));
  let cm = vec2i(floor(uv * f32(nMain)));
  let cs = vec2i(floor(uv * f32(nSub)));

  let dm = min(min(fm.x, 1.0 - fm.x), min(fm.y, 1.0 - fm.y));
  let ds = min(min(fs.x, 1.0 - fs.x), min(fs.y, 1.0 - fs.y));

  let mainLine = smoothstep(0.042, 0.008, dm);
  let mainHalo = smoothstep(0.14, 0.0, dm) * 0.45;
  let subLine = smoothstep(0.055, 0.012, ds) * (0.45 + 0.45 * detail);

  // Glowing node diamond at major intersections
  let corner = vec2f(min(fm.x, 1.0 - fm.x), min(fm.y, 1.0 - fm.y));
  let node = smoothstep(0.10, 0.02, corner.x + corner.y);

  // Lit data cells
  let cellRnd = hash21p(cs, vec2i(nSub, nSub), seed + 127u);
  let litCell = step(0.84 - detail * 0.14, cellRnd);
  let mainRnd = hash21p(cm, vec2i(nMain, nMain), seed + 353u);
  let scan = 0.85 + 0.15 * sin(uv.y * TAU * f32(sc * 16));

  let glow = max(u.p1.z, 0.25);
  var col = u.colA.rgb * (0.75 + 0.25 * scan);
  col += u.colB.rgb * litCell * (0.28 + 0.35 * mainRnd) * glow;
  col += u.colAcc.rgb * (subLine * 0.45 + mainHalo * 0.65) * glow;
  col = mix(col, mix(u.colAcc.rgb, vec3f(1.0), 0.35) * 1.25, clamp((mainLine + node) * glow, 0.0, 1.0));

  let h = clamp(0.32 + subLine * 0.12 + mainLine * 0.34 + node * 0.22 + litCell * 0.08, 0.0, 1.0);
  let rough = clamp(0.28 - mainLine * 0.14 - node * 0.14 + (1.0 - litCell) * 0.12, 0.08, 0.85);
  let ao = clamp(0.82 + mainLine * 0.18, 0.4, 1.0);
  let emit = clamp((mainLine + node + subLine * 0.4 + litCell * 0.45) * glow, 0.0, 1.0);
  return MatSample(col, h, rough, ao, emit);
}

// 9. Tech Vent (recessed industrial cooling louvers + glowing interior slits)
fn genTechVent(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let gp = uv * f32(sc);
  let ci = vec2i(floor(gp));
  let f = fract(gp);

  // Outer heavy frame border
  let bx = min(f.x, 1.0 - f.x);
  let by = min(f.y, 1.0 - f.y);
  let frameEdge = min(bx, by);
  let isFrame = smoothstep(0.11, 0.085, frameEdge);
  let frameBevel = smoothstep(0.13, 0.07, frameEdge);

  // Corner hex bolts on frame
  let fc = abs(f - vec2f(0.5));
  let boltD = length(fc - vec2f(0.445, 0.445));
  let bolt = smoothstep(0.028, 0.014, boltD);

  // Interior louver slats
  let slatCount = 6.0 + floor(detail * 4.0);
  let slatY = fract(f.y * slatCount);
  let slatFace = smoothstep(0.18, 0.28, slatY) * smoothstep(0.96, 0.88, slatY);
  let slatSlope = clamp((slatY - 0.22) / 0.68, 0.0, 1.0);
  let slit = smoothstep(0.26, 0.06, slatY) * (1.0 - isFrame);

  let metalNoise = fbmP(uv, vec2i(sc * 8, sc * 8), 4, seed + 179u);
  let bayId = hash21p(ci, vec2i(sc, sc), seed + 503u);

  let interiorH = mix(0.08, 0.25 + slatSlope * 0.45, slatFace);
  var h = mix(interiorH, 0.72 + 0.18 * frameBevel + bolt * 0.12, isFrame);
  h += (metalNoise - 0.5) * 0.05 * detail;

  let slatCol = mix(u.colA.rgb * 0.55, u.colB.rgb, 0.2 + 0.65 * slatSlope);
  let frameCol = mix(u.colA.rgb, u.colB.rgb, 0.35 + 0.25 * metalNoise + (bayId - 0.5) * 0.12);
  var col = mix(slatCol, frameCol, isFrame);
  col = mix(col, u.colB.rgb * 1.25, bolt * 0.7);
  col = mix(col, u.colA.rgb * 0.15, slit * 0.85);

  // Glowing reactor/heat-sink radiance from inside slits
  let slitGlow = (slit * 1.15 + smoothstep(0.45, 0.18, slatY) * (1.0 - isFrame) * 0.35) * u.p1.z;
  col = mix(col, u.colAcc.rgb * 1.45, clamp(slitGlow, 0.0, 1.0));

  let rough = clamp(mix(0.44, 0.34, isFrame) + (1.0 - metalNoise) * 0.14 - bolt * 0.12, 0.14, 0.95);
  let ao = clamp(mix(0.16 + 0.72 * slatSlope, 0.92, isFrame) - slit * 0.45, 0.08, 1.0);
  return MatSample(col, clamp(h, 0.0, 1.0), rough, ao, clamp(slitGlow, 0.0, 1.0));
}

// 10. Obsidian Trim (veined dark cyber-basalt/marble with metallic/neon veins)
fn genObsidianTrim(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  // Periodic domain warp
  let wx = fbmP(uv, vec2i(sc * 2, sc * 2), 4, seed + 19u) - 0.5;
  let wy = fbmP(uv, vec2i(sc * 2, sc * 2), 4, seed + 107u) - 0.5;
  let wuv = fract(uv + vec2f(wx, wy) * (0.14 + 0.10 * detail));

  let baseNoise = fbmP(wuv, vec2i(sc * 3, sc * 3), 5, seed + 223u);
  let veinRaw = ridgedFbmP(wuv, vec2i(sc * 2, sc * 2), 5, seed + 347u);
  let primaryVein = pow(max(veinRaw, 0.0), 4.2 - detail * 1.1);

  let neonRaw = ridgedFbmP(fract(wuv + vec2f(0.37, 0.19)), vec2i(sc * 3, sc * 3), 4, seed + 577u);
  let neonVein = pow(max(neonRaw, 0.0), 6.5) * u.p1.z;

  // Luxury inlaid metallic trim frame on coarse grid
  let fg = fract(uv * f32(sc));
  let trimD = min(min(fg.x, 1.0 - fg.x), min(fg.y, 1.0 - fg.y));
  let trimGroove = smoothstep(0.022, 0.005, trimD);
  let trimInlay = smoothstep(0.012, 0.003, abs(trimD - 0.048));

  var col = mix(u.colA.rgb * 0.72, u.colA.rgb * 1.35 + vec3f(0.03), baseNoise);
  col = mix(col, u.colB.rgb * 1.15, clamp(primaryVein * 1.35 + trimInlay * 0.9, 0.0, 1.0));
  col = mix(col, u.colAcc.rgb * 1.4, clamp(neonVein * 1.6, 0.0, 1.0));
  col *= (1.0 - trimGroove * 0.7);

  let h = clamp(0.56 + (baseNoise - 0.5) * 0.08 - primaryVein * 0.10 - neonVein * 0.14 - trimGroove * 0.36 + trimInlay * 0.12, 0.0, 1.0);
  let rough = clamp(0.16 + baseNoise * 0.14 + primaryVein * 0.16 - trimInlay * 0.08 + trimGroove * 0.4, 0.06, 0.92);
  let ao = clamp(0.95 - trimGroove * 0.65 - primaryVein * 0.15, 0.15, 1.0);
  return MatSample(col, h, rough, ao, clamp(neonVein * 1.5, 0.0, 1.0));
}

// 11. Graffiti Plaster (dystopian stained plaster with spraypaint blocks & peeling grime)
fn genGraffitiPlaster(uv: vec2f, sc: i32, detail: f32, seed: u32) -> MatSample {
  let plaster = fbmP(uv, vec2i(sc * 4, sc * 4), 5, seed + 41u);
  let fineStucco = fbmP(uv, vec2i(sc * 16, sc * 16), 3, seed + 163u);

  // Peeling paint islands revealing raw darker concrete underneath
  let peelField = fbmP(uv, vec2i(sc * 3, sc * 3), 4, seed + 277u);
  let peeled = smoothstep(0.54, 0.60, peelField);
  let peelLip = smoothstep(0.04, 0.0, abs(peelField - 0.57));

  // Spraypaint street-art blocks & diagonal stencil slashes (periodic!)
  let blockPer = vec2i(sc * 2, sc * 2);
  let bp = uv * vec2f(f32(blockPer.x), f32(blockPer.y));
  let bCell = vec2i(floor(bp));
  let bF = fract(bp) - vec2f(0.5);
  let bRnd = hash21p(bCell, blockPer, seed + 431u);
  let sprayEdge = (fbmP(uv, vec2i(sc * 12, sc * 12), 3, seed + 601u) - 0.5) * 0.18;

  let blockDist = max(abs(bF.x) - 0.32, abs(bF.y) - 0.24) + sprayEdge;
  let sprayBlock = smoothstep(0.08, -0.05, blockDist) * step(0.45, bRnd);

  // Secondary contrasting aerosol stencil stripe
  let diag = fract((uv.x * 2.0 - uv.y) * f32(sc));
  let slashMask = smoothstep(0.08, 0.01, abs(diag - 0.5) + sprayEdge * 0.5) * step(0.52, fbmP(uv, vec2i(sc * 2, sc * 2), 3, seed + 733u));

  // Vertical urban grime drips
  let drips = smoothstep(0.52, 0.80, fbmP(uv, vec2i(sc * 10, sc * 2), 4, seed + 827u));

  let rawConcrete = u.colB.rgb * (0.65 + 0.35 * fineStucco);
  let topPlaster = mix(u.colA.rgb, u.colA.rgb * 1.25, plaster);
  var col = mix(topPlaster, rawConcrete, peeled);

  // Street paint colors derived from accent + complementary cyan/gold shift
  let altPaint = vec3f(u.colAcc.b, u.colAcc.r * 0.65 + 0.3, u.colAcc.g * 0.5 + 0.4);
  col = mix(col, u.colAcc.rgb, sprayBlock * (1.0 - peeled * 0.7) * 0.88);
  col = mix(col, altPaint, slashMask * (1.0 - peeled * 0.5) * 0.78);
  col = mix(col, col * 0.48, drips * 0.45);

  let h = clamp(0.56 + (plaster - 0.5) * 0.20 + (fineStucco - 0.5) * 0.14 * detail - peeled * 0.24 + peelLip * 0.10, 0.0, 1.0);
  let rough = clamp(0.78 + (1.0 - fineStucco) * 0.14 - sprayBlock * 0.18 - slashMask * 0.15, 0.35, 0.98);
  let ao = clamp(0.92 - peeled * 0.25 - peelLip * 0.35 - drips * 0.2, 0.15, 1.0);
  let emit = max(sprayBlock, slashMask) * (1.0 - peeled * 0.7) * u.p1.z * 0.5;
  return MatSample(col, h, rough, ao, emit);
}

// ---- Universal Seamless Weathering Stack ----
fn applyWeathering(mIn: MatSample, uv: vec2f, sc: i32, seed: u32) -> MatSample {
  var m = mIn;
  let wScr = u.p2.x;
  let wGrime = u.p2.y;
  let wRust = u.p2.z;
  let wEdge = u.p2.w;
  let wGrain = u.p3.x;

  // 1. Directional & cross micro-scratches
  if (wScr > 0.005) {
    let uvA = vec2f(fract(uv.x + uv.y), uv.y);
    let uvB = vec2f(uv.x, fract(uv.y - uv.x));
    let sA = pow(max(1.0 - abs(vnoiseP(uvA, vec2i(sc * 4, sc * 28), seed + 1009u) * 2.0 - 1.0), 0.0), 11.0);
    let sB = pow(max(1.0 - abs(vnoiseP(uvB, vec2i(sc * 24, sc * 4), seed + 1217u) * 2.0 - 1.0), 0.0), 11.0);
    let sMask = clamp((sA + sB) * wScr * 1.15, 0.0, 1.0);
    let scrCol = mix(u.colB.rgb, vec3f(0.88, 0.92, 0.96), 0.55);
    m.albedo = mix(m.albedo, scrCol, sMask * 0.72);
    m.height = clamp(m.height - sMask * 0.12, 0.0, 1.0);
    m.rough = clamp(m.rough - sMask * 0.22, 0.08, 0.98);
  }

  // 2. Edge wear (bright exposed metal on elevated ridges)
  if (wEdge > 0.005) {
    let wearN = fbmP(uv, vec2i(sc * 6, sc * 6), 3, seed + 1423u);
    let ridge = smoothstep(0.55, 0.85, m.height + (wearN - 0.5) * 0.32);
    let eMask = ridge * wEdge * 0.85;
    let wornMetal = mix(u.colB.rgb, vec3f(0.82, 0.86, 0.92), 0.45);
    m.albedo = mix(m.albedo, wornMetal, eMask);
    m.rough = clamp(m.rough - eMask * 0.28, 0.1, 0.98);
  }

  // 3. Crevice-biased urban grime & oil soot
  if (wGrime > 0.005) {
    let gNoise = fbmP(uv, vec2i(sc * 4, sc * 4), 4, seed + 1601u);
    let cavity = clamp((1.0 - m.ao) * 1.2 + (1.0 - m.height) * 0.45, 0.0, 1.0);
    let gMask = clamp((0.35 * gNoise + 0.65 * cavity * (0.45 + 0.55 * gNoise)) * wGrime * 1.25, 0.0, 0.92);
    m.albedo = mix(m.albedo, vec3f(0.05, 0.055, 0.06), gMask);
    m.rough = clamp(m.rough + gMask * 0.32, 0.1, 0.98);
    m.emissive *= (1.0 - gMask * 0.7);
  }

  // 4. Oxidized rust patches
  if (wRust > 0.005) {
    let rMacro = fbmP(uv, vec2i(sc * 3, sc * 3), 4, seed + 1811u);
    let rFine = fbmP(uv, vec2i(sc * 12, sc * 12), 3, seed + 1993u);
    let thresh = mix(0.84, 0.24, wRust);
    let rMask = smoothstep(thresh - 0.14, thresh + 0.12, rMacro * 0.72 + rFine * 0.28 + (1.0 - m.ao) * 0.18);
    let rustCol = mix(vec3f(0.36, 0.13, 0.05), vec3f(0.68, 0.28, 0.09), rFine);
    m.albedo = mix(m.albedo, rustCol, rMask * 0.92);
    m.height = clamp(m.height + (rFine - 0.45) * 0.14 * rMask, 0.0, 1.0);
    m.rough = clamp(mix(m.rough, 0.94, rMask), 0.1, 0.98);
    m.emissive *= (1.0 - rMask);
  }

  // 5. Fine tactile surface grain
  if (wGrain > 0.005) {
    let gr = vnoiseP(uv, vec2i(sc * 32, sc * 32), seed + 2207u) - 0.5;
    m.albedo = clamp(m.albedo + vec3f(gr * wGrain * 0.24), vec3f(0.0), vec3f(1.5));
    m.height = clamp(m.height + gr * wGrain * 0.10, 0.0, 1.0);
  }

  return m;
}

// ---- Universal Seamless Overlay Layer ----
fn applyOverlay(mIn: MatSample, uv: vec2f, sc: i32, seed: u32) -> MatSample {
  var m = mIn;
  let ov = i32(u.p1.w + 0.5);
  let str = u.p3.y;
  if (ov <= 0 || str <= 0.005) { return m; }

  if (ov == 1) {
    // Diagonal hazard stripe band
    let diag = fract((uv.x + uv.y) * f32(sc * 2));
    let band = smoothstep(0.05, 0.09, fract(uv.y * f32(sc))) * smoothstep(0.30, 0.26, fract(uv.y * f32(sc)));
    let stripe = smoothstep(0.46, 0.50, diag) * smoothstep(0.99, 0.95, diag);
    let paint = mix(vec3f(0.08, 0.09, 0.11), u.colAcc.rgb, stripe);
    let chip = smoothstep(0.35, 0.72, fbmP(uv, vec2i(sc * 8, sc * 8), 3, seed + 3001u));
    let a = band * str * (0.45 + 0.55 * chip);
    m.albedo = mix(m.albedo, paint, a);
    m.rough = mix(m.rough, 0.52, a * 0.7);
  } else if (ov == 2) {
    // Recessed armor panel seams + corner bolts
    let gp = uv * f32(sc);
    let f = fract(gp);
    let edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
    let seam = smoothstep(0.022, 0.004, edge) * str;
    let fc = abs(f - vec2f(0.5));
    let bolt = smoothstep(0.032, 0.015, length(fc - vec2f(0.42, 0.42))) * str;
    m.albedo = mix(m.albedo, m.albedo * 0.22, seam);
    m.albedo = mix(m.albedo, u.colB.rgb * 1.15, bolt * 0.65);
    m.height = clamp(m.height - seam * 0.35 + bolt * 0.15, 0.0, 1.0);
    m.ao = clamp(m.ao - seam * 0.55, 0.1, 1.0);
  } else if (ov == 3) {
    // Micro hex mesh embossing
    let hx = hexGridP(uv, sc * 3, seed + 3109u);
    let ridge = smoothstep(0.42, 0.49, hx.edgeD) * str;
    m.albedo = mix(m.albedo, m.albedo * 0.65, ridge * 0.7);
    m.height = clamp(m.height - ridge * 0.22, 0.0, 1.0);
    m.rough = clamp(m.rough + ridge * 0.2, 0.08, 0.98);
    m.ao = clamp(m.ao - ridge * 0.3, 0.1, 1.0);
  } else if (ov == 4) {
    // Oil / grime splatter droplets
    let vor = voronoiP(uv, vec2i(sc * 4, sc * 4), seed + 3307u, 0.92);
    let wobble = (fbmP(uv, vec2i(sc * 10, sc * 10), 3, seed + 3407u) - 0.5) * 0.22;
    let splat = smoothstep(0.28, 0.12, vor.x + wobble) * step(0.45, vor.z) * str;
    m.albedo = mix(m.albedo, vec3f(0.04, 0.045, 0.055), splat * 0.85);
    m.rough = mix(m.rough, 0.14, splat * 0.85); // glossy wet oil!
  } else if (ov == 5) {
    // Cyber holo scanlines
    let line = 0.5 + 0.5 * sin(uv.y * TAU * f32(sc * 16));
    let a = line * str;
    m.albedo = mix(m.albedo, m.albedo * 0.62 + u.colAcc.rgb * 0.25 * u.p1.z, a * 0.7);
    m.emissive = clamp(m.emissive + line * str * u.p1.z * 0.35, 0.0, 1.0);
  }
  return m;
}

@fragment fn fs(@builtin(position) frag: vec4f) -> SynthOut {
  let res = max(u.p3.z, 1.0);
  let uv = frag.xy / res;
  let genId = i32(u.p0.x + 0.5);
  let seed = u32(max(u.p0.y, 0.0));
  let sc = max(i32(round(u.p0.z)), 1);
  let detail = clamp(u.p0.w, 0.0, 1.0);

  var m: MatSample;
  if (genId == 0) { m = genCarbonWeave(uv, sc, detail, seed); }
  else if (genId == 1) { m = genHexArmor(uv, sc, detail, seed); }
  else if (genId == 2) { m = genCyberCircuit(uv, sc, detail, seed); }
  else if (genId == 3) { m = genScratchedSteel(uv, sc, detail, seed); }
  else if (genId == 4) { m = genHazardMetal(uv, sc, detail, seed); }
  else if (genId == 5) { m = genTacticalLeather(uv, sc, detail, seed); }
  else if (genId == 6) { m = genBrutalistConcrete(uv, sc, detail, seed); }
  else if (genId == 7) { m = genCorrugatedRust(uv, sc, detail, seed); }
  else if (genId == 8) { m = genHoloGrid(uv, sc, detail, seed); }
  else if (genId == 9) { m = genTechVent(uv, sc, detail, seed); }
  else if (genId == 10) { m = genObsidianTrim(uv, sc, detail, seed); }
  else { m = genGraffitiPlaster(uv, sc, detail, seed); }

  m = applyWeathering(m, uv, sc, seed);
  m = applyOverlay(m, uv, sc, seed);

  // Contrast adjustment
  let contrast = clamp(u.p1.x, 0.2, 2.5);
  m.albedo = clamp((m.albedo - vec3f(0.5)) * contrast + vec3f(0.5), vec3f(0.0), vec3f(1.0));
  m.height = clamp((m.height - 0.5) * mix(1.0, contrast, 0.65) + 0.5, 0.0, 1.0);

  return SynthOut(
    vec4f(m.albedo, 1.0),
    vec4f(m.height, clamp(m.rough, 0.05, 0.99), clamp(m.ao, 0.05, 1.0), clamp(m.emissive, 0.0, 1.0))
  );
}
`;

// ============================================================================
// WGSL 2: IMAGE -> HRE DERIVATION (FOR PREVIEWING LIBRARY ASSETS IN 2D & 3D)
// ============================================================================
const IMG_DERIVE_WGSL = /* wgsl */ `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(srcTex));
  let uv = frag.xy / max(dims, vec2f(1.0));
  let c = textureSampleLevel(srcTex, srcSamp, uv, 0.0).rgb;
  let lum = dot(c, vec3f(0.299, 0.587, 0.114));
  let sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  let rough = clamp(0.68 - lum * 0.35, 0.18, 0.92);
  let ao = clamp(0.45 + lum * 0.55, 0.15, 1.0);
  let emit = smoothstep(0.62, 0.92, sat) * smoothstep(0.45, 0.85, max(c.r, max(c.g, c.b)));
  return vec4f(lum, rough, ao, emit);
}
`;

// ============================================================================
// WGSL 3: NORMAL + CAVITY AO DERIVATION (PASS 2, SEAMLESS WRAP SAMPLING)
// ============================================================================
const NORMAL_WGSL = /* wgsl */ `
struct NormUniform {
  info: vec4f, // x: res, y: bumpStrength, z: 0, w: 0
};
@group(0) @binding(0) var<uniform> nu: NormUniform;
@group(0) @binding(1) var hreTex: texture_2d<f32>;
@group(0) @binding(2) var repeatSamp: sampler;

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let res = max(nu.info.x, 1.0);
  let texel = 1.0 / res;
  let uv = frag.xy * texel;

  let tl = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(-texel, -texel), 0.0).r;
  let tc = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(0.0, -texel), 0.0).r;
  let tr = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(texel, -texel), 0.0).r;
  let ml = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(-texel, 0.0), 0.0).r;
  let mc = textureSampleLevel(hreTex, repeatSamp, uv, 0.0);
  let mr = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(texel, 0.0), 0.0).r;
  let bl = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(-texel, texel), 0.0).r;
  let bc = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(0.0, texel), 0.0).r;
  let br = textureSampleLevel(hreTex, repeatSamp, uv + vec2f(texel, texel), 0.0).r;

  // Scharr 3x3 gradient operator (rotationally balanced!)
  let dx = (3.0 * tr + 10.0 * mr + 3.0 * br) - (3.0 * tl + 10.0 * ml + 3.0 * bl);
  let dy = (3.0 * bl + 10.0 * bc + 3.0 * br) - (3.0 * tl + 10.0 * tc + 3.0 * tr);
  let strength = nu.info.y * 0.22;
  let n = normalize(vec3f(-dx * strength, -dy * strength, 1.0));

  // Multi-radius seamless height-cavity AO blended with generator crevice AO
  let r2 = texel * 3.0;
  let r3 = texel * 7.0;
  let avgNear = (tl + tc + tr + ml + mr + bl + bc + br) * 0.125;
  let avgMid = 0.25 * (
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(r2, 0.0), 0.0).r +
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(-r2, 0.0), 0.0).r +
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(0.0, r2), 0.0).r +
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(0.0, -r2), 0.0).r
  );
  let avgFar = 0.25 * (
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(r3, r3), 0.0).r +
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(-r3, r3), 0.0).r +
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(r3, -r3), 0.0).r +
    textureSampleLevel(hreTex, repeatSamp, uv + vec2f(-r3, -r3), 0.0).r
  );
  let cav = max(avgNear - mc.r, 0.0) * 1.4 + max(avgMid - mc.r, 0.0) * 1.1 + max(avgFar - mc.r, 0.0) * 0.8;
  let hAo = clamp(1.0 - cav * (0.7 + 0.35 * nu.info.y), 0.12, 1.0);
  let finalAo = clamp(mc.b * (0.45 + 0.55 * hAo), 0.05, 1.0);

  return vec4f(n * 0.5 + vec3f(0.5), finalAo);
}
`;

// ============================================================================
// WGSL 4: 2D TILE / CHANNEL INSPECT PREVIEW SHADER
// ============================================================================
const VIEW2D_WGSL = /* wgsl */ `
struct View2DUniform {
  v0: vec4f, // x: canvasW, y: canvasH, z: tiles (1 or 2), w: channel (0=albedo,1=height,2=normal,3=rough,4=ao)
  v1: vec4f, // x: showGuides (0/1), y: 0, z: 0, w: 0
};
@group(0) @binding(0) var<uniform> vu: View2DUniform;
@group(0) @binding(1) var albedoTex: texture_2d<f32>;
@group(0) @binding(2) var hreTex: texture_2d<f32>;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var repeatSamp: sampler;

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let dims = max(vu.v0.xy, vec2f(1.0));
  let side = min(dims.x, dims.y) * 0.90;
  let origin = (dims - vec2f(side)) * 0.5;
  let rel = (frag.xy - origin) / max(side, 1.0);

  // Dark studio background outside the centered square tile preview
  if (rel.x < 0.0 || rel.x > 1.0 || rel.y < 0.0 || rel.y > 1.0) {
    let border = min(min(abs(rel.x), abs(rel.x - 1.0)), min(abs(rel.y), abs(rel.y - 1.0))) * side;
    if (border < 1.5 && rel.x > -0.01 && rel.x < 1.01 && rel.y > -0.01 && rel.y < 1.01) {
      return vec4f(0.11, 0.24, 0.36, 1.0);
    }
    let gx = i32(floor(frag.x / 16.0));
    let gy = i32(floor(frag.y / 16.0));
    let chk = select(0.022, 0.032, ((gx + gy) & 1) == 0);
    return vec4f(chk, chk * 1.15, chk * 1.55, 1.0);
  }

  let tiles = max(vu.v0.z, 1.0);
  let uv = rel * tiles;
  let ch = i32(vu.v0.w + 0.5);

  var col = vec3f(0.0);
  if (ch == 0) {
    col = textureSampleLevel(albedoTex, repeatSamp, uv, 0.0).rgb;
  } else if (ch == 1) {
    let h = textureSampleLevel(hreTex, repeatSamp, uv, 0.0).r;
    col = vec3f(h);
  } else if (ch == 2) {
    col = textureSampleLevel(normalTex, repeatSamp, uv, 0.0).rgb;
  } else if (ch == 3) {
    let r = textureSampleLevel(hreTex, repeatSamp, uv, 0.0).g;
    col = vec3f(r);
  } else {
    let ao = textureSampleLevel(normalTex, repeatSamp, uv, 0.0).a;
    col = vec3f(ao);
  }

  // Optional dashed cyan seam guide at 0.5 in 2x2 mode
  if (tiles > 1.5 && vu.v1.x > 0.5) {
    let pxX = abs(rel.x - 0.5) * side;
    let pxY = abs(rel.y - 0.5) * side;
    let dashX = step(0.45, fract(frag.y / 10.0));
    let dashY = step(0.45, fract(frag.x / 10.0));
    let guide = max(step(pxX, 0.75) * dashX, step(pxY, 0.75) * dashY);
    col = mix(col, vec3f(0.02, 0.85, 0.91), guide * 0.65);
  }

  return vec4f(col, 1.0);
}
`;

// ============================================================================
// WGSL 5: 3D INTERACTIVE TRIPLANAR PBR SDF PREVIEW SHADER
// ============================================================================
const VIEW3D_WGSL = /* wgsl */ `
struct View3DUniform {
  camPos: vec4f,   // xyz, time
  camFwd: vec4f,   // xyz, tanHalfFov
  camRight: vec4f, // xyz, aspect
  camUp: vec4f,    // xyz, shapeId (0=sphere,1=box,2=cyl,3=torus)
  opts: vec4f,     // x: canvasW, y: canvasH, z: lighting (0=neon,1=neutral,2=warm), w: uvScale
};
@group(0) @binding(0) var<uniform> vu: View3DUniform;
@group(0) @binding(1) var albedoTex: texture_2d<f32>;
@group(0) @binding(2) var hreTex: texture_2d<f32>;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var repeatSamp: sampler;

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pts[vi], 0.0, 1.0);
}

fn sdBox(p: vec3f, b: vec3f, r: f32) -> f32 {
  let q = abs(p) - b + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

fn sdCyl(p: vec3f, r: f32, h: f32, rad: f32) -> f32 {
  let d = abs(vec2f(length(p.xz), p.y)) - vec2f(r - rad, h - rad);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0))) - rad;
}

fn sdTorus(p: vec3f, t: vec2f) -> f32 {
  let q = vec2f(length(p.xz) - t.x, p.y);
  return length(q) - t.y;
}

fn mapShape(p: vec3f) -> f32 {
  let sh = i32(vu.camUp.w + 0.5);
  if (sh == 0) { return length(p) - 0.88; }
  if (sh == 1) { return sdBox(p, vec3f(0.72), 0.13); }
  if (sh == 2) { return sdCyl(p, 0.64, 0.72, 0.08); }
  // Tilt torus slightly so both hole and outer ring showcase well
  let c = cos(0.42); let s = sin(0.42);
  let tp = vec3f(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
  return sdTorus(tp, vec2f(0.66, 0.28));
}

fn calcNormal(p: vec3f) -> vec3f {
  let e = 0.0012;
  let k1 = vec3f(1.0, -1.0, -1.0);
  let k2 = vec3f(-1.0, -1.0, 1.0);
  let k3 = vec3f(-1.0, 1.0, -1.0);
  let k4 = vec3f(1.0, 1.0, 1.0);
  return normalize(
    k1 * mapShape(p + k1 * e) +
    k2 * mapShape(p + k2 * e) +
    k3 * mapShape(p + k3 * e) +
    k4 * mapShape(p + k4 * e)
  );
}

fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + vec3f(0.03))) / (x * (2.43 * x + vec3f(0.59)) + vec3f(0.14)), vec3f(0.0), vec3f(1.0));
}

fn skyCol(rd: vec3f, preset: i32) -> vec3f {
  let t = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  if (preset == 1) {
    return mix(vec3f(0.09, 0.10, 0.13), vec3f(0.20, 0.23, 0.28), t);
  }
  if (preset == 2) {
    return mix(vec3f(0.05, 0.03, 0.025), vec3f(0.14, 0.09, 0.06), t);
  }
  return mix(vec3f(0.015, 0.025, 0.055), vec3f(0.05, 0.08, 0.16), t);
}

fn ggxLight(n: vec3f, v: vec3f, l: vec3f, lCol: vec3f, baseCol: vec3f, rough: f32, metallic: f32) -> vec3f {
  let ndl = max(dot(n, l), 0.0);
  if (ndl <= 0.0) { return vec3f(0.0); }
  let h = normalize(l + v);
  let ndh = max(dot(n, h), 0.0);
  let vdh = max(dot(v, h), 0.0);
  let ndv = max(dot(n, v), 0.001);

  let a = max(rough * rough, 0.015);
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  let D = a2 / (3.14159265 * denom * denom + 1e-5);
  let k = (rough + 1.0) * (rough + 1.0) * 0.125;
  let G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  let f0 = mix(vec3f(0.04), baseCol, metallic);
  let F = f0 + (vec3f(1.0) - f0) * pow(max(1.0 - vdh, 0.0), 5.0);

  let spec = (D * G * F) / max(4.0 * ndv * ndl, 0.001);
  let kd = (vec3f(1.0) - F) * (1.0 - metallic);
  return (kd * baseCol / 3.14159265 + spec) * lCol * ndl;
}

@fragment fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let dims = max(vu.opts.xy, vec2f(1.0));
  let uv = frag.xy / dims;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let rd = normalize(vu.camFwd.xyz + vu.camRight.xyz * (ndc.x * vu.camFwd.w * vu.camRight.w) + vu.camUp.xyz * (ndc.y * vu.camFwd.w));
  let ro = vu.camPos.xyz;
  let preset = i32(vu.opts.z + 0.5);

  // Subtle floor plane at y = -1.05
  var tFloor = 1e9;
  if (rd.y < -0.001 && ro.y > -1.04) {
    let tf = (-1.05 - ro.y) / rd.y;
    if (tf > 0.0 && tf < 26.0) { tFloor = tf; }
  }

  var t = 0.05;
  var hit = false;
  let maxT = min(22.0, tFloor);
  for (var i = 0; i < 84; i++) {
    let d = mapShape(ro + rd * t);
    if (d < 0.0012) { hit = true; break; }
    t += d;
    if (t > maxT) { break; }
  }

  var col = skyCol(rd, preset);

  if (hit) {
    let p = ro + rd * t;
    let gn = calcNormal(p);
    let v = -rd;

    // Triplanar blending weights
    var w = pow(abs(gn), vec3f(6.0));
    w = w / max(w.x + w.y + w.z, 1e-4);

    let sc = vu.opts.w;
    let uvX = p.zy * sc + vec2f(0.5);
    let uvY = p.xz * sc + vec2f(0.5);
    let uvZ = p.xy * sc + vec2f(0.5);

    let albX = textureSampleLevel(albedoTex, repeatSamp, uvX, 0.0).rgb;
    let albY = textureSampleLevel(albedoTex, repeatSamp, uvY, 0.0).rgb;
    let albZ = textureSampleLevel(albedoTex, repeatSamp, uvZ, 0.0).rgb;
    let albSrgb = albX * w.x + albY * w.y + albZ * w.z;
    let baseCol = pow(max(albSrgb, vec3f(0.0)), vec3f(2.2));

    let hreX = textureSampleLevel(hreTex, repeatSamp, uvX, 0.0);
    let hreY = textureSampleLevel(hreTex, repeatSamp, uvY, 0.0);
    let hreZ = textureSampleLevel(hreTex, repeatSamp, uvZ, 0.0);
    let hre = hreX * w.x + hreY * w.y + hreZ * w.z;

    let ntX = textureSampleLevel(normalTex, repeatSamp, uvX, 0.0);
    let ntY = textureSampleLevel(normalTex, repeatSamp, uvY, 0.0);
    let ntZ = textureSampleLevel(normalTex, repeatSamp, uvZ, 0.0);
    let ao = ntX.a * w.x + ntY.a * w.y + ntZ.a * w.z;

    // Whiteout triplanar normal mapping (world-space sign-corrected!)
    let tnX = ntX.rgb * 2.0 - vec3f(1.0);
    let tnY = ntY.rgb * 2.0 - vec3f(1.0);
    let tnZ = ntZ.rgb * 2.0 - vec3f(1.0);
    let sgn = select(vec3f(-1.0), vec3f(1.0), gn >= vec3f(0.0));
    let wnX = vec3f(tnX.z * sgn.x, tnX.y, tnX.x);
    let wnY = vec3f(tnY.x, tnY.z * sgn.y, tnY.y);
    let wnZ = vec3f(tnZ.x, tnZ.y, tnZ.z * sgn.z);
    let n = normalize(wnX * w.x + wnY * w.y + wnZ * w.z + gn * 0.12);

    let rough = clamp(hre.g, 0.08, 0.96);
    let emit = hre.a;
    // Estimate metallic subtly from low roughness & dark-to-mid saturation
    let metallic = clamp((0.55 - rough) * 1.1, 0.0, 0.65);

    // 3-point studio lighting presets
    var l1Dir = normalize(vec3f(0.65, 0.85, 0.72));
    var l1Col = vec3f(2.4, 2.5, 2.8);
    var l2Dir = normalize(vec3f(-0.85, 0.35, -0.55));
    var l2Col = vec3f(0.25, 1.85, 2.35);
    var l3Dir = normalize(vec3f(0.35, -0.25, -0.92));
    var l3Col = vec3f(2.15, 0.35, 0.95);
    var ambCol = vec3f(0.14, 0.19, 0.28);

    if (preset == 1) {
      l1Col = vec3f(2.8, 2.75, 2.7);
      l2Col = vec3f(1.25, 1.32, 1.45);
      l3Col = vec3f(0.85, 0.82, 0.78);
      ambCol = vec3f(0.26, 0.28, 0.32);
    } else if (preset == 2) {
      l1Col = vec3f(3.0, 1.95, 1.05);
      l2Col = vec3f(0.65, 0.95, 1.55);
      l3Col = vec3f(1.6, 0.75, 0.30);
      ambCol = vec3f(0.20, 0.14, 0.10);
    }

    var lit = baseCol * ambCol * (0.45 + 0.55 * n.y) * ao;
    lit += ggxLight(n, v, l1Dir, l1Col, baseCol, rough, metallic) * ao;
    lit += ggxLight(n, v, l2Dir, l2Col, baseCol, rough, metallic) * (0.5 + 0.5 * ao);
    lit += ggxLight(n, v, l3Dir, l3Col, baseCol, rough, metallic) * (0.5 + 0.5 * ao);

    // Environment fresnel reflection & rim
    let rVec = reflect(-v, n);
    let fres = pow(max(1.0 - max(dot(n, v), 0.0), 0.0), 4.0);
    lit += skyCol(rVec, preset) * mix(0.06, 0.55, fres) * (1.0 - rough * 0.75) * ao;

    // Self-illumination for neon traces / holo grids / vents
    lit += baseCol * emit * 2.2;

    col = lit;
  } else if (tFloor < 1e8) {
    let fp = ro + rd * tFloor;
    let dist = length(fp.xz);
    let fade = exp(-dist * dist * 0.055);
    let g = abs(fract(fp.xz * 2.0 + vec2f(0.5)) - vec2f(0.5));
    let line = smoothstep(0.04, 0.0, min(g.x, g.y));
    let shadow = smoothstep(0.55, 1.35, dist);
    let gridTint = select(vec3f(0.04, 0.34, 0.42), vec3f(0.25, 0.27, 0.32), preset == 1);
    let floorCol = mix(skyCol(rd, preset), vec3f(0.025, 0.035, 0.06) + gridTint * line * 0.45, fade);
    col = floorCol * (0.35 + 0.65 * shadow);
  }

  let vig = 1.0 - 0.14 * dot(ndc, ndc);
  col = pow(aces(col * 1.05 * vig), vec3f(1.0 / 2.2));
  return vec4f(col, 1.0);
}
`;

export async function createTextureStudioEngine(canvas2d, canvas3d) {
  if (!navigator.gpu) throw new Error('WebGPU is required for SHAPE//TEX.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter found.');
  const device = await adapter.requestDevice();
  const format = navigator.gpu.getPreferredCanvasFormat();

  const ctx2d = canvas2d.getContext('webgpu');
  const ctx3d = canvas3d.getContext('webgpu');
  ctx2d.configure({ device, format, alphaMode: 'opaque' });
  ctx3d.configure({ device, format, alphaMode: 'opaque' });

  async function compileMod(code, label) {
    const mod = device.createShaderModule({ code, label });
    const info = await mod.getCompilationInfo();
    const errs = info.messages.filter((m) => m.type === 'error');
    if (errs.length) {
      throw new Error(`WGSL [${label}] error:\n` + errs.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n'));
    }
    return mod;
  }

  const [synthMod, imgDeriveMod, normalMod, view2dMod, view3dMod] = await Promise.all([
    compileMod(SYNTH_WGSL, 'tex-synth'),
    compileMod(IMG_DERIVE_WGSL, 'tex-img-derive'),
    compileMod(NORMAL_WGSL, 'tex-normal'),
    compileMod(VIEW2D_WGSL, 'tex-view2d'),
    compileMod(VIEW3D_WGSL, 'tex-view3d'),
  ]);

  const F = GPUShaderStage.FRAGMENT;
  const tri = { topology: 'triangle-list' };

  const repeatSampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
  });

  // Pass 1: Procedural synthesis -> MRT (albedoTex, hreTex)
  const synthBgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }],
  });
  const synthPipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [synthBgl] }),
    vertex: { module: synthMod, entryPoint: 'vs' },
    primitive: tri,
    fragment: {
      module: synthMod,
      entryPoint: 'fs',
      targets: [{ format: 'rgba8unorm' }, { format: 'rgba8unorm' }],
    },
  });

  // Pass 1b: Derive HRE from an uploaded library image
  const imgDeriveBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'float' } },
      { binding: 1, visibility: F, sampler: { type: 'filtering' } },
    ],
  });
  const imgDerivePipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [imgDeriveBgl] }),
    vertex: { module: imgDeriveMod, entryPoint: 'vs' },
    primitive: tri,
    fragment: {
      module: imgDeriveMod,
      entryPoint: 'fs',
      targets: [{ format: 'rgba8unorm' }],
    },
  });

  // Pass 2: Normal + Cavity AO from hreTex
  const normalBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, buffer: { type: 'uniform' } },
      { binding: 1, visibility: F, texture: { sampleType: 'float' } },
      { binding: 2, visibility: F, sampler: { type: 'filtering' } },
    ],
  });
  const normalPipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [normalBgl] }),
    vertex: { module: normalMod, entryPoint: 'vs' },
    primitive: tri,
    fragment: {
      module: normalMod,
      entryPoint: 'fs',
      targets: [{ format: 'rgba8unorm' }],
    },
  });

  // 2D Preview Pipeline
  const view2dBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, buffer: { type: 'uniform' } },
      { binding: 1, visibility: F, texture: { sampleType: 'float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'float' } },
      { binding: 3, visibility: F, texture: { sampleType: 'float' } },
      { binding: 4, visibility: F, sampler: { type: 'filtering' } },
    ],
  });
  const view2dPipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [view2dBgl] }),
    vertex: { module: view2dMod, entryPoint: 'vs' },
    primitive: tri,
    fragment: {
      module: view2dMod,
      entryPoint: 'fs',
      targets: [{ format }],
    },
  });

  // 3D Triplanar Preview Pipeline
  const view3dBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, buffer: { type: 'uniform' } },
      { binding: 1, visibility: F, texture: { sampleType: 'float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'float' } },
      { binding: 3, visibility: F, texture: { sampleType: 'float' } },
      { binding: 4, visibility: F, sampler: { type: 'filtering' } },
    ],
  });
  const view3dPipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [view3dBgl] }),
    vertex: { module: view3dMod, entryPoint: 'vs' },
    primitive: tri,
    fragment: {
      module: view3dMod,
      entryPoint: 'fs',
      targets: [{ format }],
    },
  });

  // Uniform buffers
  const synthBuf = device.createBuffer({ size: 7 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const normalBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const view2dBuf = device.createBuffer({ size: 2 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const view3dBuf = device.createBuffer({ size: 5 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  const synthBg = device.createBindGroup({
    layout: synthBgl,
    entries: [{ binding: 0, resource: { buffer: synthBuf } }],
  });

  // Synthesis target textures (managed on resolution change)
  let synthRes = 0;
  let albedoTex = null;
  let hreTex = null;
  let normalTex = null;
  let normalBg = null;
  let imgDeriveBg = null;
  let view2dBg = null;
  let view3dBg = null;

  function allocateTargets(res) {
    if (res === synthRes && albedoTex) return;
    if (albedoTex) albedoTex.destroy();
    if (hreTex) hreTex.destroy();
    if (normalTex) normalTex.destroy();

    synthRes = res;
    const usage =
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.COPY_DST;

    albedoTex = device.createTexture({ size: [res, res], format: 'rgba8unorm', usage });
    hreTex = device.createTexture({ size: [res, res], format: 'rgba8unorm', usage });
    normalTex = device.createTexture({ size: [res, res], format: 'rgba8unorm', usage });

    const albView = albedoTex.createView();
    const hreView = hreTex.createView();
    const nrmView = normalTex.createView();

    normalBg = device.createBindGroup({
      layout: normalBgl,
      entries: [
        { binding: 0, resource: { buffer: normalBuf } },
        { binding: 1, resource: hreView },
        { binding: 2, resource: repeatSampler },
      ],
    });
    imgDeriveBg = device.createBindGroup({
      layout: imgDeriveBgl,
      entries: [
        { binding: 0, resource: albView },
        { binding: 1, resource: repeatSampler },
      ],
    });
    view2dBg = device.createBindGroup({
      layout: view2dBgl,
      entries: [
        { binding: 0, resource: { buffer: view2dBuf } },
        { binding: 1, resource: albView },
        { binding: 2, resource: hreView },
        { binding: 3, resource: nrmView },
        { binding: 4, resource: repeatSampler },
      ],
    });
    view3dBg = device.createBindGroup({
      layout: view3dBgl,
      entries: [
        { binding: 0, resource: { buffer: view3dBuf } },
        { binding: 1, resource: albView },
        { binding: 2, resource: hreView },
        { binding: 3, resource: nrmView },
        { binding: 4, resource: repeatSampler },
      ],
    });
  }

  allocateTargets(512);

  let lastParams = { ...DEFAULT_PARAMS };
  let isCustomImageMode = false;

  function packParams(params, res) {
    const gen = GENERATOR_BY_ID[params.generator] || GENERATORS[0];
    const ov = OVERLAY_BY_ID[params.overlay] || OVERLAYS[0];
    const colA = hexToRgb01(params.colorA);
    const colB = hexToRgb01(params.colorB);
    const colAcc = hexToRgb01(params.colorAccent);
    const data = new Float32Array(28);
    data[0] = gen.index;
    data[1] = Math.max(0, Math.floor(Number(params.seed) || 0));
    data[2] = Math.max(1, Math.min(12, Math.round(Number(params.scale) || 4)));
    data[3] = Number(params.detail ?? 0.65);

    data[4] = Number(params.contrast ?? 1.0);
    data[5] = Number(params.bumpStrength ?? 1.3);
    data[6] = Number(params.accentGlow ?? 0.25);
    data[7] = ov.index;

    data[8] = Number(params.scratches ?? 0);
    data[9] = Number(params.grime ?? 0);
    data[10] = Number(params.rust ?? 0);
    data[11] = Number(params.edgeWear ?? 0);

    data[12] = Number(params.grain ?? 0);
    data[13] = Number(params.overlayStrength ?? 0);
    data[14] = res;
    data[15] = 0;

    data[16] = colA[0]; data[17] = colA[1]; data[18] = colA[2]; data[19] = 1;
    data[20] = colB[0]; data[21] = colB[1]; data[22] = colB[2]; data[23] = 1;
    data[24] = colAcc[0]; data[25] = colAcc[1]; data[26] = colAcc[2]; data[27] = 1;
    return data;
  }

  function synthesize(params, res = synthRes) {
    isCustomImageMode = false;
    lastParams = { ...DEFAULT_PARAMS, ...params };
    allocateTargets(res);

    const pData = packParams(lastParams, res);
    device.queue.writeBuffer(synthBuf, 0, pData);
    device.queue.writeBuffer(normalBuf, 0, new Float32Array([res, Number(lastParams.bumpStrength ?? 1.3), 0, 0]));

    const enc = device.createCommandEncoder();
    // Pass 1: Procedural Albedo + HRE
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: albedoTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } },
          { view: hreTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 } },
        ],
      });
      pass.setPipeline(synthPipeline);
      pass.setBindGroup(0, synthBg);
      pass.draw(3);
      pass.end();
    }
    // Pass 2: Seamless Normal + Cavity AO
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: normalTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 1, a: 1 } },
        ],
      });
      pass.setPipeline(normalPipeline);
      pass.setBindGroup(0, normalBg);
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([enc.finish()]);
  }

  async function loadExternalImage(url, bumpStrength = 1.4) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`Failed to load ${url}`);
    const blob = await r.blob();
    const bmp = await createImageBitmap(blob);
    const res = bmp.width >= 512 ? 512 : 256;
    allocateTargets(res);

    const c = document.createElement('canvas');
    c.width = res;
    c.height = res;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, res, res);
    bmp.close();
    const imgData = ctx.getImageData(0, 0, res, res).data;

    device.queue.writeTexture(
      { texture: albedoTex },
      imgData,
      { bytesPerRow: res * 4, rowsPerImage: res },
      [res, res]
    );

    device.queue.writeBuffer(normalBuf, 0, new Float32Array([res, bumpStrength, 0, 0]));
    const enc = device.createCommandEncoder();
    // Derive HRE from image
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: hreTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 } },
        ],
      });
      pass.setPipeline(imgDerivePipeline);
      pass.setBindGroup(0, imgDeriveBg);
      pass.draw(3);
      pass.end();
    }
    // Derive Normal + AO
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: normalTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 1, a: 1 } },
        ],
      });
      pass.setPipeline(normalPipeline);
      pass.setBindGroup(0, normalBg);
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([enc.finish()]);
    isCustomImageMode = true;
  }

  // 3D Orbit Camera
  const cam = {
    yaw: 0.55,
    pitch: 0.28,
    dist: 2.85,
    fov: 40,
  };

  function getCamBasis() {
    const aspect = Math.max(0.1, canvas3d.width / Math.max(1, canvas3d.height));
    // Compensate camera distance on portrait viewports (aspect < 1) so the 3D mesh
    // stays comfortably framed with breathing room without fisheye FOV distortion.
    const effDist = cam.dist / Math.max(0.4, Math.min(1.0, aspect));
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const pos = [sy * cp * effDist, sp * effDist, cy * cp * effDist];
    const fl = Math.hypot(pos[0], pos[1], pos[2]) || 1;
    const fwd = [-pos[0] / fl, -pos[1] / fl, -pos[2] / fl];
    let rx = -fwd[2], rz = fwd[0];
    const rl = Math.hypot(rx, rz) || 1;
    const right = [rx / rl, 0, rz / rl];
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];
    const tanHalf = Math.tan((cam.fov * Math.PI) / 360);
    return { pos, fwd, right, up, tanHalf, aspect };
  }

  const v2Data = new Float32Array(8);
  const v3Data = new Float32Array(20);

  function render2D(opts = {}) {
    if (canvas2d.width < 2 || canvas2d.height < 2) return;
    v2Data[0] = canvas2d.width;
    v2Data[1] = canvas2d.height;
    v2Data[2] = opts.tiles === 2 ? 2 : 1;
    v2Data[3] = opts.channel ?? 0;
    v2Data[4] = opts.showGuides ? 1 : 0;
    device.queue.writeBuffer(view2dBuf, 0, v2Data);

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: ctx2d.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store',
        clearValue: { r: 0.02, g: 0.025, b: 0.045, a: 1 },
      }],
    });
    pass.setPipeline(view2dPipeline);
    pass.setBindGroup(0, view2dBg);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
  }

  function render3D(opts = {}) {
    if (canvas3d.width < 2 || canvas3d.height < 2) return;
    const b = getCamBasis();
    v3Data[0] = b.pos[0]; v3Data[1] = b.pos[1]; v3Data[2] = b.pos[2]; v3Data[3] = opts.time || 0;
    v3Data[4] = b.fwd[0]; v3Data[5] = b.fwd[1]; v3Data[6] = b.fwd[2]; v3Data[7] = b.tanHalf;
    v3Data[8] = b.right[0]; v3Data[9] = b.right[1]; v3Data[10] = b.right[2]; v3Data[11] = b.aspect;
    v3Data[12] = b.up[0]; v3Data[13] = b.up[1]; v3Data[14] = b.up[2]; v3Data[15] = opts.shape ?? 0;
    v3Data[16] = canvas3d.width; v3Data[17] = canvas3d.height;
    v3Data[18] = opts.lighting ?? 0;
    v3Data[19] = opts.uvScale ?? 0.72;
    device.queue.writeBuffer(view3dBuf, 0, v3Data);

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: ctx3d.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store',
        clearValue: { r: 0.015, g: 0.022, b: 0.045, a: 1 },
      }],
    });
    pass.setPipeline(view3dPipeline);
    pass.setBindGroup(0, view3dBg);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
  }

  async function readTextureToPNG(texture, srcSize, outSize = srcSize, forceOpaque = true) {
    const bytesPerRow = Math.ceil((srcSize * 4) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * srcSize,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer(
      { texture },
      { buffer: readBuf, bytesPerRow, rowsPerImage: srcSize },
      [srcSize, srcSize]
    );
    device.queue.submit([enc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(readBuf.getMappedRange());
    const rgba = new Uint8ClampedArray(srcSize * srcSize * 4);
    for (let y = 0; y < srcSize; y++) {
      const srcOff = y * bytesPerRow;
      const dstOff = y * srcSize * 4;
      rgba.set(mapped.subarray(srcOff, srcOff + srcSize * 4), dstOff);
    }
    readBuf.unmap();
    readBuf.destroy();

    if (forceOpaque) {
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    }

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = srcSize;
    srcCanvas.height = srcSize;
    srcCanvas.getContext('2d').putImageData(new ImageData(rgba, srcSize, srcSize), 0, 0);

    let finalCanvas = srcCanvas;
    if (outSize !== srcSize) {
      finalCanvas = document.createElement('canvas');
      finalCanvas.width = outSize;
      finalCanvas.height = outSize;
      const ctx = finalCanvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(srcCanvas, 0, 0, outSize, outSize);
    }

    return new Promise((resolve, reject) => {
      finalCanvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png');
    });
  }

  async function exportChannelPNG(size = 256, mode = 'albedo') {
    const targetSize = size === 512 ? 512 : 256;
    if (isCustomImageMode) {
      return readTextureToPNG(mode === 'normal' ? normalTex : albedoTex, synthRes, targetSize, true);
    }

    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC;
    const expAlb = device.createTexture({ size: [targetSize, targetSize], format: 'rgba8unorm', usage });
    const expHre = device.createTexture({ size: [targetSize, targetSize], format: 'rgba8unorm', usage });
    const expNrm = mode === 'normal'
      ? device.createTexture({ size: [targetSize, targetSize], format: 'rgba8unorm', usage })
      : null;

    const expSynthBuf = device.createBuffer({ size: 7 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const expSynthBg = device.createBindGroup({
      layout: synthBgl,
      entries: [{ binding: 0, resource: { buffer: expSynthBuf } }],
    });
    device.queue.writeBuffer(expSynthBuf, 0, packParams(lastParams, targetSize));

    let expNormBuf = null;
    try {
      const enc = device.createCommandEncoder();
      {
        const pass = enc.beginRenderPass({
          colorAttachments: [
            { view: expAlb.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } },
            { view: expHre.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 } },
          ],
        });
        pass.setPipeline(synthPipeline);
        pass.setBindGroup(0, expSynthBg);
        pass.draw(3);
        pass.end();
      }
      if (mode === 'normal' && expNrm) {
        expNormBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(expNormBuf, 0, new Float32Array([targetSize, Number(lastParams.bumpStrength ?? 1.3), 0, 0]));
        const expNormBg = device.createBindGroup({
          layout: normalBgl,
          entries: [
            { binding: 0, resource: { buffer: expNormBuf } },
            { binding: 1, resource: expHre.createView() },
            { binding: 2, resource: repeatSampler },
          ],
        });
        const pass = enc.beginRenderPass({
          colorAttachments: [
            { view: expNrm.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 1, a: 1 } },
          ],
        });
        pass.setPipeline(normalPipeline);
        pass.setBindGroup(0, expNormBg);
        pass.draw(3);
        pass.end();
      }
      device.queue.submit([enc.finish()]);
      return await readTextureToPNG(mode === 'normal' ? expNrm : expAlb, targetSize, targetSize, true);
    } finally {
      expAlb.destroy();
      expHre.destroy();
      if (expNrm) expNrm.destroy();
      expSynthBuf.destroy();
      if (expNormBuf) expNormBuf.destroy();
    }
  }

  function exportPNG(size = 256) {
    return exportChannelPNG(size, 'albedo');
  }

  function exportNormalPNG(size = 256) {
    return exportChannelPNG(size, 'normal');
  }

  function destroy() {
    if (albedoTex) albedoTex.destroy();
    if (hreTex) hreTex.destroy();
    if (normalTex) normalTex.destroy();
    synthBuf.destroy();
    normalBuf.destroy();
    view2dBuf.destroy();
    view3dBuf.destroy();
  }

  return {
    device,
    cam,
    get isCustomImageMode() { return isCustomImageMode; },
    synthesize,
    loadExternalImage,
    render2D,
    render3D,
    exportPNG,
    exportNormalPNG,
    destroy,
  };
}
