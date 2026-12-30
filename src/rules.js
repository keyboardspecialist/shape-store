// ============================================================================
//  CYBERPUNK SHAPE GRAMMAR
//  This file is a function body evaluated with (G, S, H):
//    G.rule(name, shape => {...})   define a rule
//    S.abs(size, sym) / S.rel(weight, sym) / S.rep(size, sym)   split parts
//
//  Shape transforms (return new shapes):
//    translate(x,y,z) resize(x,y,z) at(x,y,z,w,h,d) extrude(h) deep(d)
//    grow(dx,dy,dz) shrink(dx,dz) centered(w,h,d) rotate(deg) top(h) with({..})
//  Invocations:
//    to(sym) pick([[w,sym],..]) split(axis,[parts]) repeat(axis,size,sym)
//    comp({front,back,left,right,sides,top,bottom})
//      -> face scopes: x along face, y up, +z outward, size [w,h,0]
//  Terminals:
//    box(mat,o) cyl(mat,{axis}) sphere(mat) prism(mat) seg(a,b,r,mat)
//    carve(o) neon(color,{light:radius}) light(color,r,i,at) anchor(at)
//  Materials: concrete metal facade glass neon screen sign holo dark
//  Options: color, emit, round, win (window spacing), floor (floor height),
//           lit (lit-window fraction), p0 (pattern seed), k (smooth blend)
//  Lot attrs: type height seed hue detail lit w d
// ============================================================================

const NEON = ['#ff2a6d', '#05d9e8', '#ff9e00', '#b300ff', '#39ff14', '#ff00c8', '#00ffa3', '#fff200'];
const WALLS = ['#2a2b33', '#34302d', '#22272e', '#3b3540', '#2d3530', '#403a33', '#2b2633'];
const METALS = ['#4a4c55', '#5b5048', '#3c4a52', '#55463f', '#3d3d46'];
const BRICKS = ['#5c3b32', '#4f3a34', '#63443a', '#483836', '#563f38'];
const CERAMICS = ['#6c767e', '#767a76', '#546974', '#807b72', '#4c5e68'];
const RIBBED = ['#464852', '#525056', '#3a404a', '#59534b'];
const CIRCUITS = ['#223342', '#263846', '#1e2c3a', '#2c3648'];
const AWNINGS = ['#6a2e32', '#2b4d5e', '#5c4b2c', '#2d5242', '#4d3357', '#5a3f32'];
const CONTAINERS = ['#7a2e2e', '#2e5a7a', '#7a6a2e', '#2e7a4f', '#5a2e7a', '#7a4a2e', '#555a60'];
const WARM = ['#ffb36b', '#ffd59e', '#ff8f6b'];

G.types = ['Tower', 'Megablock', 'Stack', 'Spire', 'Plaza', 'HoloColumn', 'HoloOrb', 'HoloBillboard', 'HoloRings', 'HoloMonument'];
G.palettes = NEON;

const FLOOR = 3.3;

// ---------------------------------------------------------------- lot
G.rule('Lot', s => {
  const hue = s.attr.hue >= 0 ? s.attr.hue : s.randi(0, NEON.length - 1);
  const podStyle = s.choose([[3, 'brick'], [2, 'ceramic'], [2, 'ribbed'], [2, 'panels'], [2, 'circuit'], [2, 'concrete']]);
  const podColor = podStyle === 'brick' ? s.choose(BRICKS)
    : podStyle === 'ceramic' ? s.choose(CERAMICS)
    : podStyle === 'ribbed' ? s.choose(RIBBED)
    : podStyle === 'circuit' ? s.choose(CIRCUITS)
    : podStyle === 'panels' ? s.choose(METALS)
    : s.choose(WALLS);
  const L = s.with({
    neonA: NEON[hue % NEON.length],
    neonB: NEON[(hue + s.randi(2, 5)) % NEON.length],
    wall: s.choose(WALLS),
    metal: s.choose(METALS),
    podStyle,
    podColor,
    metalPat: s.choose([[3, 'panels'], [2, 'ribbed'], [2, 'circuit'], [1, 'corrugated'], [1, 'rust']]),
    winStyle: s.choose([[4, 'punched'], [2, 'ribbon'], [2, 'slit']]),
    detail: s.attr.detail === undefined ? 1 : s.attr.detail,
    style: s.choose([[3, 'facade'], [1, 'glass']]),
  });
  L.to(s.attr.type || s.choose([[3, 'Tower'], [3, 'Megablock'], [2, 'Stack'], [1, 'Spire'], [1, 'Plaza']]));
  L.to('StreetFurniture');
});

// ---------------------------------------------------------------- tower
G.rule('Tower', s => {
  const H = Math.max(14, s.attr.height);
  const podH = Math.min(H * 0.3, s.choose([4.6, 5.2, 8.4]));
  s.extrude(podH).to('Podium');
  s.translate(0, podH, 0)
    .extrude(H - podH)
    .shrink(s.rand(1.0, 2.6), s.rand(1.0, 2.6))
    .to('Mass');
});

// Recursive setbacks: split the mass vertically, shrink the upper part.
G.rule('Mass', s => {
  const H = s.h;
  if (H > 34 && s.w > 7 && s.d > 7 && s.chance(0.75)) {
    const h1 = Math.max(FLOOR * 3, Math.round(H * s.rand(0.4, 0.65) / FLOOR) * FLOOR);
    s.extrude(h1).to('Section');
    s.translate(0, h1, 0).extrude(0).to('Terrace');
    let up = s.translate(0, h1, 0).extrude(H - h1).shrink(s.rand(1.0, 3.2), s.rand(1.0, 3.2));
    if (s.chance(0.2)) up = up.shrink(0.8, 0.8).rotate(s.choose([-8, 8, 12]));
    if (s.chance(0.12) && up.w > 8) up.to('DrumTop');
    else up.to('Mass');
  } else {
    s.to('Section');
    s.top().to('Crown');
  }
});

G.rule('Section', s => {
  const glass = s.attr.style === 'glass';
  s.box(glass ? 'glass' : 'facade', {
    color: glass ? '#0b1520' : s.attr.wall,
    win: glass ? 1.4 : s.choose([1.6, 1.9, 2.4]),
    windows: glass ? 'curtain' : s.attr.winStyle,
    floor: FLOOR,
  });
  if (s.h > 12) s.repeat('y', s.choose([10, 13.2, 16.5]), 'Band');
  if (s.chance(0.35 * s.attr.detail)) s.to('CornerNeon');
  s.comp({ sides: 'Facade' });
});

G.rule('DrumTop', s => {
  const r = Math.min(s.w, s.d);
  const c = s.centered(r, s.h, r);
  c.cyl('glass', { color: '#0b1520', win: 1.3, windows: 'curtain', floor: FLOOR });
  c.repeat('y', 9.9, b => {
    b.translate(0, b.h - 0.3, 0).extrude(0.3).grow(0.35).cyl('neon', { color: b.attr.neonA, emit: 3 });
  });
  c.top().with({ roundRoof: true }).to('Crown');
});

G.rule('Band', b => {
  b.translate(0, b.h - 0.45, 0).extrude(0.45).grow(0.25).box('metal', { color: b.attr.metal, pattern: b.attr.metalPat || 'panels' });
});

G.rule('CornerNeon', s => {
  const c = s.chance(0.5) ? s.attr.neonA : s.attr.neonB;
  const t = 0.22;
  for (const [x, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    s.at(x * s.w - t / 2, 0.5, z * s.d - t / 2, t, s.h - 1, t).neon(c, { emit: 3.5 });
  }
});

G.rule('Terrace', t => {
  t.grow(0.25).extrude(0.5).box('metal', { color: t.attr.metal, pattern: t.attr.metalPat || 'ribbed' });
  if (t.chance(0.5 * t.attr.detail)) t.translate(0, 0.5, 0).grow(0.3).extrude(0.1).neon(t.attr.neonB, { emit: 3 });
  const n = t.randi(0, 3);
  for (let i = 0; i < n; i++) {
    t.at(t.rand(0.5, t.w - 2), 0.5, t.rand(0.4, 1.2), 1.4, 1.0, 1.0).box('metal', { color: '#5c5f66', pattern: i % 2 ? 'panels' : 'corrugated', round: 0.08 });
  }
});

// ---------------------------------------------------------------- podium / shops
G.rule('Podium', s => {
  const ps = s.attr.podStyle || 'concrete';
  if (ps === 'concrete') s.box('concrete', { color: s.attr.wall });
  else s.box('metal', { color: s.attr.podColor || s.attr.wall, pattern: ps });
  // grounded plinth trim (emitted before ShopFront so storefront carves cut doorways cleanly)
  s.extrude(0.38).grow(0.14).box('metal', { color: s.attr.metal, pattern: ps === 'brick' ? 'ribbed' : ps === 'circuit' ? 'circuit' : 'panels' });
  s.comp({ sides: 'ShopFront' });
  const cornicePat = ps === 'circuit' ? 'circuit' : ps === 'brick' ? 'ribbed' : (s.attr.metalPat || 'panels');
  s.top().grow(0.4).translate(0, -0.5, 0).extrude(0.5).box('metal', { color: s.attr.metal, pattern: cornicePat });
});

G.rule('ShopFront', f => {
  if (f.w < 3 || f.h < 3.6) return;
  f.repeat('x', f.rand(4.5, 7.5), 'ShopBay');
});

G.rule('ShopBay', f => {
  const W = f.w;
  if (W < 2.5) return;
  // recessed storefront opening + reserve doorway clearance so street furniture never blocks it
  f.at(0.45, 0, -0.7, W - 0.9, 2.8, 1.0).carve();
  f.at(0.35, 0, 0.05, W - 0.7, 3.0, 2.4).reserve('doorway');
  const lit = f.chance(0.75);
  const glow = lit ? f.choose([[5, f.choose(WARM)], [3, '#9fd8ff'], [1, f.attr.neonA]]) : '#3b3e46';
  if (lit) {
    f.at(0.45, 0, -0.7, W - 0.9, 2.8, 0.06).neon(glow, { emit: 0.45 });
    // storefront mullion + crisp kickplate sill trim
    f.at(W / 2 - 0.06, 0, -0.55, 0.12, 2.8, 0.08).box('metal', { color: '#1b1d24', pattern: 'panels' });
    if (W >= 3.2 && f.chance(0.65)) {
      const trimPat = f.attr.podStyle === 'ceramic' ? 'ceramic' : f.attr.podStyle === 'brick' ? 'ribbed' : 'panels';
      f.at(0.45, 0, -0.62, W - 0.9, 0.34, 0.14).box('metal', { color: f.attr.metal, pattern: trimPat });
    }
    if (f.chance(0.45)) f.light(glow, 7, 0.6, [W / 2, 1.6, 1.2]);
  } else {
    // closed shop corrugated metal roll-shutter
    f.at(0.45, 0, -0.66, W - 0.9, 2.8, 0.08).box('metal', { color: glow, pattern: 'corrugated' });
  }
  // corrugated storefront awning (only if alley/street in front is clear of neighboring buildings)
  if (f.chance(0.6)) {
    const awnD = f.rand(1.0, 1.8);
    if (f.hasClearance(awnD + 0.25, 'building')) {
      const awnCol = f.chance(0.55) ? f.choose(AWNINGS) : f.attr.metal;
      f.at(0.25, 2.85, 0, W - 0.5, 0.14, awnD).box('metal', { color: awnCol, pattern: 'corrugated' });
    }
  }
  // sign over the shop
  if (f.h > 4.2 && f.chance(0.6 * f.attr.detail)) {
    const c = f.choose([f.attr.neonA, f.attr.neonB]);
    const sw = Math.min(W - 0.8, f.rand(2, 4.5));
    const sg = f.at((W - sw) / 2, 3.25, 0, sw, 0.75, 0.2);
    if (f.chance(0.5)) sg.box('sign', { color: c });
    else sg.neon(c, { emit: 4 });
    f.light(c, 9, 0.9, [W / 2, 3.6, 1.5]);
  }
});

// ---------------------------------------------------------------- facades
G.rule('Facade', f => {
  const W = f.w, H = f.h, D = f.attr.detail;
  if (W < 4 || H < 6) return;
  if (H > 18 && f.chance(0.35 * D)) f.to('BladeSign');
  else if (W > 9 && H > 16 && f.chance(0.25 * D)) f.to('Billboard');
  if (f.chance(0.45 * D)) f.to('ACUnits');
  if (f.chance(0.3 * D)) f.to('Pipes');
  if (W > 7 && f.chance(0.25 * D)) f.to('Balconies');
  if (f.chance(0.6)) f.anchor([f.rand(1, W - 1), f.rand(5, Math.min(H - 1, 28)), 0]);
});

// vertical blade sign sticking out of the facade (glyph pattern on both sides)
G.rule('BladeSign', f => {
  const sw = f.rand(1.4, 2.6);
  const sh = Math.min(f.h * f.rand(0.3, 0.55), 26);
  const x = f.rand(0.8, f.w - 0.8);
  const y = f.rand(4, Math.max(4.5, f.h - sh - 2));
  const c = f.choose([f.attr.neonA, f.attr.neonB]);
  const gap = 0.35, th = 0.35;
  if (!f.at(x - 0.3, y, 0.1, 0.6, sh, gap + sw + 0.35).hasClearance(gap + sw + 0.35, 'building')) return;
  f.at(x - th / 2, y, gap, th, sh, sw).box('sign', { color: c, p0: f.randi(0, 9999) });
  f.at(x - th / 2 - 0.08, y - 0.08, gap - 0.04, th + 0.16, 0.12, sw + 0.08).box('metal', { color: '#24262e', pattern: 'panels' });
  f.at(x - th / 2 - 0.08, y + sh - 0.04, gap - 0.04, th + 0.16, 0.12, sw + 0.08).box('metal', { color: '#24262e', pattern: 'panels' });
  for (const yy of [y + 0.6, y + sh - 0.8]) f.at(x - 0.1, yy, 0, 0.2, 0.2, gap + 0.1).box('metal', { pattern: 'panels' });
  f.light(c, 14, 1.3, [x, y + sh * 0.3, gap + sw / 2]);
  f.light(c, 14, 1.3, [x, y + sh * 0.75, gap + sw / 2]);
});

G.rule('Billboard', f => {
  const bw = Math.min(f.w - 2, f.rand(7, 15));
  const bh = bw * f.rand(0.42, 0.62);
  const x = (f.w - bw) / 2;
  const y = f.rand(8, Math.max(8.5, f.h - bh - 3));
  if (!f.at(x, y, 0.08, bw, bh, 1.1).hasClearance(1.1, 'building')) return;
  f.at(x - 0.35, y - 0.35, 0, bw + 0.7, bh + 0.7, 0.45).box('metal', { color: '#181a22', pattern: 'panels' });
  f.at(x, y, 0.4, bw, bh, 0.12).box('screen', { color: f.attr.neonA, p0: f.randi(0, 3) * 1000 + f.randi(0, 999) });
  f.light(f.attr.neonA, 24, 1.6, [f.w / 2, y + bh / 2, 4]);
  // little spotlights on top
  for (let i = 0; i < 3; i++) f.at(x + (i + 0.5) * bw / 3 - 0.15, y + bh + 0.35, 0.2, 0.3, 0.6, 0.3).box('metal', { color: '#33363e', pattern: 'panels' });
});

G.rule('ACUnits', f => {
  const n = Math.min(9, Math.floor(f.w * f.h / 70));
  for (let i = 0; i < n; i++) {
    const x = f.rand(0.4, f.w - 1.4);
    const y = Math.floor(f.rand(1, f.h / FLOOR)) * FLOOR + 0.3;
    if (y > f.h - 1.2) continue;
    f.at(x, y, 0, 1.0, 0.7, 0.6).box('metal', { color: f.choose(['#686c72', '#5c6066', '#73716c']), pattern: 'corrugated', round: 0.05 });
  }
});

G.rule('Pipes', f => {
  const n = f.randi(1, 3);
  const x0 = f.rand(0.3, f.w - 2);
  const pipePat = f.choose([[3, 'rust'], [2, 'panels'], [1, 'ribbed']]);
  for (let i = 0; i < n; i++) {
    const r = f.rand(0.3, 0.6);
    f.at(x0 + i * 0.8, 0, 0, r, f.h, r).cyl('metal', { color: f.attr.metal, pattern: pipePat });
  }
  if (f.chance(0.5)) {
    const y = f.rand(5, f.h - 2);
    f.at(0.2, y, 0, f.w - 0.4, 0.45, 0.45).cyl('metal', { axis: 'x', color: f.attr.metal, pattern: pipePat });
    f.at(x0 - 0.08, y - 0.08, -0.04, 0.62, 0.62, 0.56).box('metal', { color: '#35373e', pattern: 'panels' });
  }
});

G.rule('Balconies', f => {
  const bw = f.rand(2.5, 4);
  const x = f.rand(0.5, f.w - bw - 0.5);
  const top = Math.min(f.h - 2, FLOOR * 18);
  if (!f.at(x, FLOOR, 0.1, bw, Math.max(1, top - FLOOR), 1.5).hasClearance(1.5, 'building')) return;
  f.at(x, FLOOR, 0, bw, top - FLOOR, 1.2).repeat('y', FLOOR, 'Balcony');
});

G.rule('Balcony', b => {
  if (!b.chance(0.8)) return;
  b.extrude(0.18).box('concrete', { color: b.attr.wall });
  b.at(0, 0.18, b.d - 0.06, b.w, 0.9, 0.06).box('metal', { color: '#262830', pattern: b.choose(['ribbed', 'corrugated', 'panels']) });
  if (b.chance(0.2)) b.at(0.1, -0.07, b.d - 0.2, b.w - 0.2, 0.06, 0.12).neon(b.attr.neonB, { emit: 3 });
});

// ---------------------------------------------------------------- roofs
G.rule('Crown', t => {
  const parPat = t.attr.podStyle === 'brick' ? 'brick' : (t.attr.metalPat || 'panels');
  let c;
  if (t.attr.roundRoof) {
    t.grow(0.25).extrude(0.65).cyl('metal', { color: t.attr.metal, pattern: 'ribbed' });
    c = t.translate(0, 0.65, 0);
  } else {
    // 4-wall parapet trim revealing textured rooftop membrane/gravel inside
    const pw = 0.42, ph = 0.72, ov = 0.14;
    const W = t.w, D = t.d;
    t.at(-ov, -0.1, -ov, W + 2 * ov, ph, pw).box('metal', { color: t.attr.metal, pattern: parPat });
    t.at(-ov, -0.1, D - pw + ov, W + 2 * ov, ph, pw).box('metal', { color: t.attr.metal, pattern: parPat });
    if (D > 2 * pw) {
      t.at(-ov, -0.1, pw - ov, pw, ph, D - 2 * pw + 2 * ov).box('metal', { color: t.attr.metal, pattern: parPat });
      t.at(W - pw + ov, -0.1, pw - ov, pw, ph, D - 2 * pw + 2 * ov).box('metal', { color: t.attr.metal, pattern: parPat });
    }
    c = (W > 4 && D > 4) ? t.shrink(0.45, 0.45) : t;
  }
  c.pick([[3, 'Antennas'], [2, 'Helipad'], [2, 'RoofSign'], [2, 'Spike'], [2, 'Tanks']]);
  if (!t.attr.roundRoof && c.w >= 6 && c.d >= 6 && c.chance(0.55)) c.to('RoofMech');
  else if (c.chance(0.35)) c.to('Tanks');
  c.anchor([c.w / 2, 0.4, 0]);
});

// compact rooftop HVAC unit + optional pipe manifold
G.rule('RoofMech', t => {
  const x = t.rand(0.4, Math.max(0.5, t.w - 2.6));
  const z = t.rand(0.4, Math.max(0.5, t.d - 2.2));
  t.at(x, 0, z, 1.8, 1.0, 1.3).box('metal', { color: '#62666e', pattern: 'corrugated', round: 0.06 });
  t.at(x + 0.35, 1.0, z + 0.25, 1.1, 0.1, 0.8).box('dark', { color: '#14161c' });
  if (t.w >= 7 && t.chance(0.55)) {
    const px = t.rand(0.5, Math.max(0.6, t.w - 3.6));
    const pz = t.rand(0.5, Math.max(0.6, t.d - 1.2));
    const ppat = t.choose(['rust', 'panels']);
    t.at(px, 0.55, pz, 2.8, 0.34, 0.34).cyl('metal', { axis: 'x', color: '#4d4742', pattern: ppat });
    t.at(px + 0.2, 0, pz + 0.02, 0.3, 0.72, 0.3).cyl('metal', { color: '#3b3c42', pattern: 'panels' });
    t.at(px + 2.3, 0, pz + 0.02, 0.3, 0.72, 0.3).cyl('metal', { color: '#3b3c42', pattern: 'panels' });
  }
});

G.rule('Antennas', t => {
  const n = t.randi(1, 4);
  for (let i = 0; i < n; i++) {
    const h = t.rand(5, 24);
    const r = t.rand(0.12, 0.3);
    const x = t.rand(1, Math.max(1.1, t.w - 1)), z = t.rand(1, Math.max(1.1, t.d - 1));
    if (i === 0 && t.w > 3 && t.d > 3) {
      t.at(x - 0.5, 0, z - 0.5, 1.0, 0.85, 1.0).box('metal', { color: t.choose(CIRCUITS), pattern: t.chance(0.55) ? 'circuit' : 'panels' });
    }
    t.at(x - r, 0, z - r, 2 * r, h, 2 * r).cyl('metal', { color: '#3d3f48', pattern: i % 2 ? 'panels' : 'ribbed' });
    if (h > 14) t.at(x - r * 1.4, h * 0.45, z - r * 1.4, 2.8 * r, 0.55, 2.8 * r).cyl('metal', { pattern: 'hazard' });
    if (t.chance(0.5)) t.at(x - 1.2, h * 0.7, z - 0.06, 2.4, 0.12, 0.12).box('metal', { color: '#3d3f48', pattern: 'panels' });
    t.at(x - 0.3, h, z - 0.3, 0.6, 0.6, 0.6).sphere('neon', { color: '#ff1020', emit: 6, p0: 1 });
  }
});

G.rule('Helipad', t => {
  const R = Math.min(t.w, t.d) * 0.85;
  if (R < 6) return t.to('Antennas');
  const pad = t.centered(R, 0.5, R);
  pad.at(0, 0, 0, R, 0.55, R).centered(R * 0.54, 0.55, R * 0.54).cyl('metal', { color: '#2b2e35', pattern: 'panels' });
  pad.translate(0, 0.55, 0).extrude(0.32).cyl('floor', { color: '#323640', floorPattern: 'plates', wet: 0.25 });
  pad.translate(0, 0.58, 0).extrude(0.24).grow(0.18).cyl('metal', { pattern: 'hazard' });
  pad.translate(0, 0.72, 0).extrude(0.14).grow(0.28).cyl('neon', { color: t.attr.neonA, emit: 3.6 });
  // subtle painted steel 'H' landing mark
  const hs = R * 0.34, bar = Math.max(0.26, R * 0.045);
  pad.translate(0, 0.86, 0).centered(hs, 0.05, hs).at(0, 0, 0, bar, 0.05, hs).box('metal', { color: '#cfd6de', pattern: 'panels' });
  pad.translate(0, 0.86, 0).centered(hs, 0.05, hs).at(hs - bar, 0, 0, bar, 0.05, hs).box('metal', { color: '#cfd6de', pattern: 'panels' });
  pad.translate(0, 0.86, 0).centered(hs, 0.05, hs).at(bar, 0, (hs - bar) / 2, hs - 2 * bar, 0.05, bar).box('metal', { color: '#cfd6de', pattern: 'panels' });
  t.light(t.attr.neonA, 16, 1.2, [t.w / 2, 3, t.d / 2]);
});

G.rule('RoofSign', t => {
  const bw = Math.min(Math.max(t.w, t.d) * 0.9, t.rand(8, 16));
  const bh = bw * t.rand(0.35, 0.5);
  const legH = t.rand(2, 5);
  const s = t.centered(bw, legH + bh, 0.4).rotate(t.w < t.d ? 90 : 0).rotate(t.choose([0, 180]));
  s.at(0, legH, 0, bw, bh, 0.4).box('metal', { color: '#161820', pattern: 'panels' });
  s.at(0.25, legH + 0.25, -0.12, bw - 0.5, bh - 0.5, 0.12).box(t.chance(0.5) ? 'screen' : 'sign', { color: t.attr.neonB, p0: t.randi(0, 3999) });
  for (const x of [bw * 0.2, bw * 0.8]) s.at(x - 0.15, 0, 0.1, 0.3, legH, 0.3).box('metal', { color: '#33363e', pattern: 'ribbed' });
  s.light(t.attr.neonB, 22, 1.6, [bw / 2, legH + bh / 2, -3]);
});

G.rule('Spike', t => {
  let w = Math.min(t.w, t.d) * 0.7;
  let y = 0;
  const n = t.randi(3, 5);
  for (let i = 0; i < n; i++) {
    const h = t.rand(2.5, 5);
    t.translate(0, y, 0).centered(w, h, w).box('metal', { color: t.attr.metal, pattern: i % 2 === 0 ? 'ribbed' : 'circuit' });
    if (t.chance(0.6)) t.translate(0, y + h - 0.2, 0).centered(w + 0.3, 0.15, w + 0.3).neon(t.attr.neonA, { emit: 3 });
    y += h;
    w *= t.rand(0.55, 0.75);
  }
  const nh = t.rand(8, 20);
  t.translate(0, y, 0).centered(0.4, nh, 0.4).cyl('metal', { color: '#888c94', pattern: 'panels' });
  t.translate(0, y + nh, 0).centered(0.7, 0.7, 0.7).sphere('neon', { color: '#ff1020', emit: 6, p0: 1 });
});

G.rule('Tanks', t => {
  const n = t.randi(1, 2);
  for (let i = 0; i < n; i++) {
    const r = t.rand(2, 3.2);
    if (t.w < r + 1 || t.d < r + 1) return;
    const x = t.rand(0.5, t.w - r - 0.5), z = t.rand(0.5, t.d - r - 0.5);
    for (const [lx, lz] of [[0.2, 0.2], [r - 0.4, 0.2], [0.2, r - 0.4], [r - 0.4, r - 0.4]])
      t.at(x + lx, 0, z + lz, 0.2, 1.2, 0.2).box('metal', { color: '#33363e', pattern: 'panels' });
    const tankPat = t.choose([[3, 'rust'], [2, 'corrugated'], [2, 'panels']]);
    t.at(x, 1.2, z, r, r * t.rand(0.8, 1.3), r).cyl('metal', { color: t.choose(['#5c4a3a', '#4a4e55', '#6b5a45']), pattern: tankPat });
    // outlet riser pipe into roof deck
    t.at(x + r * 0.5 - 0.16, 0, z + r * 0.5 - 0.16, 0.32, 1.25, 0.32).cyl('metal', { color: '#453d38', pattern: 'rust' });
  }
});

// ---------------------------------------------------------------- megablock
G.rule('Megablock', s => {
  const H = Math.max(16, s.attr.height * 0.7);
  s.extrude(H).split('y', [S.abs(5.2, 'Podium'), S.rep(s.rand(9, 14), 'Slab')]);
});

G.rule('Slab', s => {
  const kx = s.rand(0, 3), kz = s.rand(0, 3);
  const b = s.at(kx * s.random(), 0, kz * s.random(), s.w - kx, s.h, s.d - kz);
  b.box('facade', { color: b.attr.wall, win: 1.5, windows: b.choose(['punched', 'ribbon', 'slit']), lit: (b.attr.lit || 0.35) * 0.9 });
  b.comp({ sides: 'Pods' });
  b.translate(0, b.h - 0.6, 0).extrude(0.6).grow(0.35).box('metal', { color: b.attr.metal, pattern: b.choose(['ribbed', 'panels', 'circuit']) });
  if (s.chance(0.35 * b.attr.detail)) b.translate(0, b.h * 0.45, 0).extrude(0.3).grow(0.12).neon(b.attr.neonA, { emit: 3 });
  if (s.idx === s.n - 1) b.top().to('Crown');
});

G.rule('Pods', f => {
  if (f.w < 4) return;
  const D = f.attr.detail;
  const n = Math.min(8, Math.floor(f.w / 3));
  for (let i = 0; i < n; i++) {
    if (!f.chance(0.35 * D)) continue;
    const x = f.rand(0.3, f.w - 2.8);
    const y = Math.floor(f.rand(0, Math.max(0, f.h / FLOOR - 1))) * FLOOR + 0.2;
    const pod = f.at(x, y, 0, 2.4, 2.6, f.rand(0.8, 1.6));
    if (f.chance(0.65)) pod.box('metal', { color: f.choose(CONTAINERS), pattern: f.choose(['corrugated', 'ceramic', 'panels']), round: 0.2 });
    else pod.box('concrete', { color: f.choose(CONTAINERS), round: 0.25 });
    if (f.chance(0.6)) pod.at(0.5, 0.7, pod.d - 0.02, 1.4, 1.0, 0.06).neon(f.choose(WARM.concat([f.attr.neonA])), { emit: 1.2 });
  }
  if (f.chance(0.35 * D)) f.to('ACUnits');
  if (f.h > 14 && f.chance(0.22 * D)) f.to('BladeSign');
  if (f.chance(0.5)) f.anchor([f.rand(1, f.w - 1), f.rand(4, Math.max(4.5, f.h - 1)), 0]);
});

// ---------------------------------------------------------------- container stacks
G.rule('Stack', s => {
  const levels = Math.max(2, Math.min(9, Math.round(s.attr.height / 4)));
  s.extrude(levels * 2.7).split('y', [S.rep(2.7, 'StackLevel')]);
});

G.rule('StackLevel', l => {
  const lvl = l.idx, n = l.n;
  l.split('z', [S.rep(2.6, r => r.with({ lvl, lvls: n }).split('x', [S.rep(6.2, 'Container')]))]);
});

G.rule('Container', c => {
  const fill = 1.0 - 0.6 * (c.attr.lvl / Math.max(1, c.attr.lvls - 1));
  if (!c.chance(fill)) return;
  const shift = c.rand(-0.6, 0.6);
  const b = c.translate(shift, 0, 0).grow(-0.06, 0, -0.06).extrude(c.h - 0.08);
  b.box('metal', { color: c.choose(CONTAINERS), pattern: c.choose([[5, 'corrugated'], [2, 'rust'], [1, 'panels']]) });
  if (c.chance(0.3)) {
    b.at(1.2, 0.8, -0.05, 1.6, 0.9, 0.3).carve();
    b.at(1.2, 0.8, 0.15, 1.6, 0.9, 0.05).neon(c.choose(WARM.concat([c.attr.neonA, c.attr.neonB])), { emit: 1.4 });
  }
  if (c.chance(0.12 * c.attr.detail)) {
    b.at(0.5, b.h + 0.05, 0.4, 1.6, 0.45, 0.1).box('sign', { color: c.attr.neonB, p0: c.randi(0, 999) });
    b.light(c.attr.neonB, 8, 0.8, [1.3, b.h + 0.5, -1]);
  }
  if (c.attr.lvl === c.attr.lvls - 1 && c.chance(0.3)) b.at(0, b.h, 0, b.w, 1.0, b.d).prism('metal', { color: '#3c3f44', pattern: 'corrugated' });
  if (c.chance(0.06)) c.anchor([c.w / 2, c.h, 0]);
});

// ---------------------------------------------------------------- spire / arcology
G.rule('Spire', s => {
  const H = Math.max(30, s.attr.height * 1.15);
  const R = Math.min(s.w, s.d);
  s.extrude(5.2).to('Podium');
  const core = s.translate(0, 5.2, 0).centered(R * 0.9, H, R * 0.9);
  core.split('y', [S.rep(s.rand(10, 18), 'Drum')]);
});

G.rule('Drum', d => {
  const t = 1 - (d.idx / Math.max(1, d.n)) * 0.55;
  const r = d.w * t;
  const c = d.centered(r, d.h, r);
  c.cyl(d.attr.style === 'glass' ? 'glass' : 'facade', {
    color: d.attr.style === 'glass' ? '#0b1520' : d.attr.wall,
    win: 1.6,
    windows: d.attr.style === 'glass' ? 'curtain' : d.choose(['ribbon', 'slit', 'punched']),
    floor: FLOOR,
  });
  c.translate(0, d.h - 0.6, 0).extrude(0.6).grow(0.4).cyl('metal', { color: d.attr.metal, pattern: d.choose(['ribbed', 'circuit', 'panels']) });
  if (d.chance(0.7)) c.translate(0, d.h * 0.5, 0).extrude(0.25).grow(0.15).cyl('neon', { color: d.idx % 2 ? d.attr.neonA : d.attr.neonB, emit: 3.5 });
  if (d.idx === d.n - 1) c.top().translate(0, 0, 0).to('Spike');
});

// ---------------------------------------------------------------- plaza
G.rule('Plaza', s => {
  const fpat = s.choose(['tiles', 'hex', 'cobble', 'marble']);
  s.extrude(0.3).box('floor', { color: fpat === 'marble' ? '#363844' : '#3a3d46', floorPattern: fpat, wet: 0.35 });
  const g = s.translate(0, 0.3, 0);
  // central hologram
  const ped = g.centered(3.2, 1.0, 3.2);
  ped.cyl('metal', { color: '#222630', pattern: s.choose(['ribbed', 'circuit', 'panels']) });
  ped.translate(0, 1.0, 0).centered(3.4, 0.12, 3.4).cyl('neon', { color: s.attr.neonA, emit: 4 });
  const holo = ped.translate(0, 1.2, 0);
  holo.pick([[1, 'HoloFigure'], [1, 'HoloRing']]);
  s.light(s.attr.neonA, 22, 2.0, [s.w / 2, 5, s.d / 2]);
  // kiosks around the edge
  const n = s.randi(1, 3);
  for (let i = 0; i < n; i++) {
    const side = s.randi(0, 3);
    const k = g.rotate(side * 90).centered(Math.min(s.w, s.d), 0, Math.min(s.w, s.d));
    k.at(k.rand(1, k.w - 4), 0, 0.5, 3, 2.6, 2.2).to('Kiosk');
  }
  // planters with masonry/ceramic textures
  const planPat = s.choose(['brick', 'ceramic', 'ribbed']);
  const planCol = planPat === 'brick' ? s.choose(BRICKS) : planPat === 'ceramic' ? s.choose(CERAMICS) : s.choose(RIBBED);
  for (const [x, z] of [[1, 1], [s.w - 2.6, 1], [1, s.d - 2.6], [s.w - 2.6, s.d - 2.6]]) {
    g.at(x, 0, z, 1.6, 0.8, 1.6).box('metal', { color: planCol, pattern: planPat, round: 0.08 });
    g.at(x + 0.6, 0.8, z + 0.6, 0.4, 3, 0.4).cyl('dark');
    g.at(x - 0.3, 3.4, z - 0.3, 2.2, 1.8, 2.2).sphere('concrete', { color: '#123a2a' });
  }
});

G.rule('HoloFigure', h => {
  const c = h.attr.neonB;
  const p0 = h.randi(0, 7) * 1000 + h.randi(1, 999);
  h.centered(1.6, 4, 1.0).box('holo', { color: c, round: 0.5, p0 });
  h.translate(0, 4.2, 0).centered(1.3, 1.3, 1.3).sphere('holo', { color: c, p0 });
  h.translate(0, 1.2, 0).centered(3.6, 0.6, 0.6).box('holo', { color: c, round: 0.25, p0 });
});

G.rule('HoloRing', h => {
  const c = h.attr.neonB;
  const p0 = h.randi(0, 7) * 1000 + h.randi(1, 999);
  for (let i = 0; i < 4; i++) {
    h.translate(0, 0.8 + i * 1.6, 0).centered(4 - i * 0.7, 0.22, 4 - i * 0.7).cyl('holo', { color: c, p0 });
  }
  h.translate(0, 0.5, 0).centered(0.55, 7, 0.55).cyl('holo', { color: c, p0 });
});

// ---- Freestanding ground-placeable hologram structures (Emplace tool -> G.types!)
G.rule('HoloColumn', s => {
  const c = s.attr.neonA || s.choose(NEON);
  const p0 = s.randi(0, 7) * 1000 + s.randi(1, 999);
  const dia = Math.max(1.8, Math.min(s.w, s.d) * 0.84);
  const Hh = Math.max(4.5, Math.min(s.attr.height || 14, 90));
  s.centered(dia + 0.6, 0.55, dia + 0.6).cyl('metal', { color: '#1f2836', pattern: 'circuit' });
  s.translate(0, 0.55, 0).centered(dia + 0.15, 0.12, dia + 0.15).cyl('neon', { color: c, emit: 4.0 });
  s.translate(0, 0.75, 0).centered(dia, Hh - 1.3, dia).cyl('holo', { color: c, emit: 2.35, p0 });
  s.translate(0, Hh - 0.55, 0).centered(dia + 0.15, 0.12, dia + 0.15).cyl('neon', { color: c, emit: 3.6 });
  s.translate(0, Hh - 0.43, 0).centered(dia + 0.4, 0.24, dia + 0.4).cyl('metal', { color: '#1f2836', pattern: 'panels' });
  s.light(c, Math.min(34, dia * 3 + 10), 1.8, [s.w / 2, Hh * 0.5, s.d / 2]);
});

G.rule('HoloOrb', s => {
  const c = s.attr.neonA || s.choose(NEON);
  const p0 = s.choose([0, 4, 2, 1]) * 1000 + s.randi(1, 999);
  const dia = Math.max(2.0, Math.min(s.w, s.d) * 0.85);
  const baseH = Math.max(1.2, Math.min((s.attr.height || 10) * 0.18, 8));
  s.centered(dia * 0.72, baseH, dia * 0.72).cyl('metal', { color: '#222836', pattern: 'ribbed' });
  s.translate(0, baseH, 0).centered(dia * 0.76, 0.14, dia * 0.76).cyl('neon', { color: c, emit: 4.2 });
  s.translate(0, baseH + 0.14, 0).centered(dia * 0.18, dia * 0.35, dia * 0.18).cyl('holo', { color: c, emit: 1.8, p0 });
  s.translate(0, baseH + dia * 0.32, 0).centered(dia, dia, dia).sphere('holo', { color: c, emit: 2.4, p0 });
  s.light(c, Math.min(36, dia * 3.5 + 10), 2.0, [s.w / 2, baseH + dia * 0.8, s.d / 2]);
});

G.rule('HoloBillboard', s => {
  const c = s.attr.neonA || s.choose(NEON);
  const p0 = s.randi(0, 7) * 1000 + s.randi(1, 999);
  const W = Math.max(3, s.w), Hh = Math.max(4.5, Math.min(s.attr.height || 14, 60));
  const legH = Math.min(Hh * 0.28, 6);
  const bH = Math.max(2.5, Hh - legH);
  s.at(W * 0.16, 0, s.d / 2 - 0.25, 0.5, legH + 0.4, 0.5).box('metal', { color: '#1d222e', pattern: 'ribbed' });
  s.at(W * 0.84 - 0.5, 0, s.d / 2 - 0.25, 0.5, legH + 0.4, 0.5).box('metal', { color: '#1d222e', pattern: 'ribbed' });
  s.at(W * 0.08, legH, s.d / 2 - 0.2, W * 0.84, 0.28, 0.4).box('metal', { color: '#202634', pattern: 'circuit' });
  s.at(W * 0.1, legH + 0.28, s.d / 2 - 0.08, W * 0.8, 0.08, 0.16).neon(c, { emit: 3.8 });
  s.at(W * 0.08, legH + 0.4, s.d / 2 - 0.12, W * 0.84, bH - 0.5, 0.24).box('holo', { color: c, emit: 2.35, p0 });
  s.light(c, Math.min(34, W * 1.6 + 8), 1.8, [W / 2, legH + bH * 0.5, s.d / 2 + 2]);
});

G.rule('HoloRings', s => {
  const c = s.attr.neonA || s.choose(NEON);
  const p0 = s.randi(0, 7) * 1000 + s.randi(1, 999);
  const dia = Math.max(2.4, Math.min(s.w, s.d) * 0.88);
  const Hh = Math.max(6, Math.min(s.attr.height || 16, 70));
  const n = Math.max(3, Math.min(7, Math.round(Hh / 2.6)));
  s.centered(dia * 0.65, 0.6, dia * 0.65).cyl('metal', { color: '#1e2634', pattern: 'circuit' });
  s.translate(0, 0.6, 0).centered(dia * 0.7, 0.14, dia * 0.7).cyl('neon', { color: c, emit: 4.0 });
  s.translate(0, 0.74, 0).centered(dia * 0.14, Hh - 0.8, dia * 0.14).cyl('holo', { color: c, emit: 2.2, p0 });
  for (let i = 0; i < n; i++) {
    const f = i / Math.max(1, n - 1);
    const rd = dia * (1.0 - f * 0.42);
    const ry = 1.4 + f * (Hh - 2.4);
    s.translate(0, ry, 0).centered(rd, 0.24, rd).cyl('holo', { color: c, emit: 2.4, p0: (i % 8) * 1000 + (p0 % 1000) });
  }
  s.light(c, Math.min(36, dia * 3 + 10), 1.9, [s.w / 2, Hh * 0.5, s.d / 2]);
});

G.rule('HoloMonument', s => {
  const c = s.attr.neonA || s.choose(NEON);
  const p0 = 7 * 1000 + s.randi(1, 999);
  const dia = Math.max(2.6, Math.min(s.w, s.d) * 0.82);
  const Hh = Math.max(7, Math.min(s.attr.height || 18, 80));
  const pedH = Math.min(2.2, Hh * 0.16);
  const figH = Hh - pedH;
  s.centered(dia, pedH, dia).cyl('metal', { color: '#2e323e', pattern: 'ribbed' });
  s.translate(0, pedH, 0).centered(dia + 0.18, 0.14, dia + 0.18).cyl('neon', { color: c, emit: 4.2 });
  // Tall translucent figure hologram + flanking holo ring
  s.translate(0, pedH + 0.2, 0).centered(dia * 0.42, figH * 0.68, dia * 0.28).box('holo', { color: c, round: 0.35, emit: 2.35, p0 });
  s.translate(0, pedH + figH * 0.72, 0).centered(dia * 0.28, dia * 0.28, dia * 0.28).sphere('holo', { color: c, emit: 2.45, p0 });
  s.translate(0, pedH + figH * 0.36, 0).centered(dia * 0.86, 0.22, dia * 0.86).cyl('holo', { color: c, emit: 2.3, p0 });
  s.light(c, Math.min(38, dia * 3.5 + 12), 2.0, [s.w / 2, pedH + figH * 0.5, s.d / 2]);
});

G.rule('Kiosk', k => {
  const kpat = k.choose(['corrugated', 'ceramic', 'panels']);
  k.box('metal', { color: kpat === 'ceramic' ? k.choose(CERAMICS) : k.choose(CONTAINERS), pattern: kpat, round: 0.05 });
  k.at(0.3, 0.9, -0.05, k.w - 0.6, 1.2, 0.4).carve();
  k.at(0.3, 0.9, 0.3, k.w - 0.6, 1.2, 0.05).neon(k.choose(WARM), { emit: 1.5 });
  k.at(-0.2, k.h, -0.8, k.w + 0.4, 0.1, k.d + 1.0).box('metal', { color: '#2a2c34', pattern: 'corrugated' });
  k.at(0.3, k.h + 0.1, 0.2, k.w - 0.6, 0.5, 0.12).box('sign', { color: k.attr.neonA, p0: k.randi(0, 999) });
  k.light(k.attr.neonA, 7, 0.8, [k.w / 2, 2, -1.5]);
});

// ---------------------------------------------------------------- street
G.rule('StreetFurniture', s => {
  if (s.w < 8 || !s.chance(0.7)) return;
  const x = s.rand(1, s.w - 1);
  const spot = s.at(x - 0.4, 0, -1.9, 0.8, 4.5, 0.8);
  if (spot.intersects('doorway', { includeSelf: true }) || spot.intersects('building')) return;
  s.translate(x, 0, -1.6).to('Lamp');
});

G.rule('Lamp', l => {
  const c = l.choose(['#cfe8ff', '#ffd59e', l.attr.neonA]);
  l.at(-0.12, 0, -0.12, 0.24, 7, 0.24).cyl('metal', { color: '#2e3038', pattern: 'ribbed' });
  l.at(-0.08, 6.8, -2.0, 0.16, 0.16, 2.0).box('metal', { color: '#2e3038', pattern: 'panels' });
  l.at(-0.3, 6.55, -2.4, 0.6, 0.25, 0.8).neon(c, { emit: 5 });
  l.light(c, 14, 1.4, [0, 5.5, -2.0]);
});

// ============================================================================
//  PAINTED STRUCTURES
//  Brushes paint voxels of intent (one cell = one 4m bay x one floor). The
//  engine decomposes them into context-aware pieces and calls these rules:
//    PMass    merged solid block            attrs: style hue detail floor0 floors
//    PFacade  merged exterior wall (+z out) attrs: ground sign signHue floor0
//    PRoof    exposed roof                  attrs: roof (painted type) terrace
//    PSoffit  underside of an overhang      attrs: drop (m) toGround
//    PCorner  convex vertical corner run    attrs: sx sz (outward diagonal)
//    PEdge    horizontal edge strip         attrs: kind = parapet | seam | eave
//    PBridge  skybridge (+z along the span)
//  Colors are a pure function of painted style + hue, so adjacent pieces match.
//  Use eachCell() for per-module features: its cells are seeded by world
//  position, so they don't reshuffle while you keep painting nearby.
// ============================================================================

G.paint = { cell: 4, floor: FLOOR };
G.styles = ['concrete', 'glass', 'pods', 'shanty', 'industrial'];
G.roofs = ['auto', 'antenna', 'helipad', 'tanks', 'billboard', 'spire', 'garden', 'holo-column', 'holo-orb', 'holo-billboard', 'holo-rings', 'holo-statue', 'none'];
G.signs = ['billboard', 'glyph', 'blade', 'neon', 'holo', 'holo-column', 'holo-orb', 'holo-rings', 'holo-arch', 'holo-globe', 'holo-koi', 'holo-dna', 'holo-oni', 'holo-gyro', 'holo-ad', 'holo-wave', 'holo-dancer'];

// Each style has its own wall + window treatment and its own silhouette
// features, so they read differently even from a distance.
const STYLE = {
  // residential slab: light weathered concrete, small punched windows, balconies + AC units
  concrete: { mat: 'facade', windows: 'punched', win: 2.0, walls: ['#8e877a', '#7c828a', '#92826e', '#84807c'], trim: '#5a5a60' },
  // corporate: blue-tinted reflective curtain wall, fins, glowing crown
  glass: { mat: 'glass', windows: 'curtain', win: 4 / 3, walls: ['#0f2c40', '#0c2834', '#1b1a3c', '#0e302c'], trim: '#1c2a34' },
  // capsule tower: dark core with ribbon windows, covered in cream pods with portholes
  pods: { mat: 'facade', windows: 'ribbon', win: 4.0, walls: ['#202228', '#262224', '#1e2426'], trim: '#30323a' },
  // kowloon-ish: rusted patchwork, bright container cladding, lit hatches, clutter
  shanty: { mat: 'metal', pattern: 'rust', walls: ['#4c3a2e', '#40392f', '#4a4034'], trim: '#2a2420' },
  // plant: corrugated cladding, slit windows, pipes, ducts, hazard bands, stacks
  industrial: { mat: 'facade', windows: 'slit', win: 4.0, walls: ['#4c544a', '#544a3e', '#3e4c52'], trim: '#2e3236' },
};
const POD_COLORS = ['#d8d2c4', '#c9ced2', '#e0d6bc', '#bfc8c0', '#d6c8c8'];
const SHANTY_COLORS = ['#a8402e', '#2e6a9a', '#b08a2e', '#2e8a5a', '#7a3a9a', '#c06a2e', '#6a7078', '#3a8a8a'];

G.paintAttrs = v => {
  const st = STYLE[v.s] || STYLE.concrete;
  return {
    neonA: NEON[v.h % NEON.length],
    neonB: NEON[(v.h + 3) % NEON.length],
    wall: st.walls[v.h % st.walls.length],
    metal: st.trim,
    lit: v.s === 'industrial' ? 0.55 : v.s === 'glass' ? 0.4 : 0.32,
  };
};

// stable random per vertical column (ignores height, so growing a run keeps the choice)
const colRand = (s, salt) => H.hashMix(H.hashMix(Math.round(s.o[0] * 4) + (salt || 0), Math.round(s.o[2] * 4)), 99) / 4294967296;

G.rule('PMass', s => {
  const st = STYLE[s.attr.style] || STYLE.concrete;
  s.box(st.mat, { color: s.attr.wall, win: st.win, windows: st.windows, pattern: st.pattern, floor: FLOOR });
});

G.rule('PFacade', f => {
  const a = f.attr;
  if (a.sign) { f.to('PSign'); return; }
  const CW = G.paint.cell;
  if (a.ground) {
    const street = f.extrude(FLOOR + 1.0);
    if (a.style === 'industrial') street.eachCell(c => c.to('LoadingBay'), CW, FLOOR + 1.0);
    else street.eachCell(c => c.to('ShopBay'), CW, FLOOR + 1.0);
  }
  f.eachCell(c => {
    if (a.ground && c.iy === 0) return; // street level handled above
    c.to('PCell_' + a.style);
  });
  // column features run the full height of the wall
  if (a.style === 'glass') f.eachCell(c => c.at(-0.06, 0, 0, 0.12, c.h, 0.45).box('metal', { color: a.metal, pattern: 'ribbed' }), CW, f.h);
  if (a.style === 'industrial') f.eachCell(c => { if (colRand(c, 3) < 0.45) c.at(c.w * 0.62, 0, 0, 0.6, c.h, 0.6).cyl('metal', { color: '#5a4a3a', pattern: 'rust' }); }, CW, f.h);
  if (a.style === 'concrete' && f.h > FLOOR * 3) f.eachCell(c => { if (colRand(c, 9) < 0.18) c.at(c.w * 0.85, 0, 0, 0.25, c.h, 0.25).cyl('metal', { color: '#2c2c32', pattern: 'rust' }); }, CW, f.h);
});

G.rule('PCell_concrete', c => {
  const D = c.attr.detail;
  if (c.chance(0.16 * D)) {
    // balcony with railing, sometimes laundry-lit doorway
    c.at(0.4, 0, 0, c.w - 0.8, 0.18, 1.3).box('concrete', { color: c.attr.wall });
    c.at(0.4, 0.18, 1.24, c.w - 0.8, 1.0, 0.06).box('metal', { color: '#22242a', pattern: 'ribbed' });
    if (c.chance(0.3)) c.at(0.5, 0.18, 1.0, 0.06, 1.0, 0.25).box('metal', { color: '#22242a', pattern: 'panels' });
  } else if (c.chance(0.13 * D)) {
    c.at(c.rand(0.3, c.w - 1.3), 0.25, 0, 1.0, 0.7, 0.6).box('metal', { color: '#8a8d92', pattern: 'corrugated', round: 0.05 });
  }
});
G.rule('PCell_glass', c => {
  if (c.attr.detail >= 1.5 && c.chance(0.05)) c.at(0, 0.02, 0.02, c.w, 0.12, 0.06).neon(c.attr.neonA, { emit: 2.5 });
  else if (c.chance(0.08 * c.attr.detail)) c.at(0.1, 0, 0, c.w - 0.2, 0.32, 0.12).box('metal', { color: '#20303e', pattern: 'circuit' });
});
G.rule('PCell_pods', c => {
  const D = c.attr.detail;
  if (!c.chance(0.72 * Math.min(1.2, D))) return;
  const w = 2.6, x = c.rand(0.1, Math.max(0.15, c.w - w - 0.1));
  const pod = c.at(x, 0.2, 0, w, 2.85, c.rand(1.3, 2.0));
  if (c.chance(0.55)) pod.box('metal', { color: c.choose(POD_COLORS), pattern: 'ceramic', round: 0.4 });
  else pod.box('concrete', { color: c.choose(POD_COLORS), round: 0.45 });
  const on = c.chance(0.55);
  pod.at(w / 2 - 0.55, 0.9, pod.d - 0.06, 1.1, 1.1, 0.12).cyl('neon', { axis: 'z', color: on ? c.choose(WARM.concat(['#9fd8ff'])) : '#0a0c10', emit: on ? 1.6 : 0 });
  pod.at(w / 2 - 0.7, 0.75, pod.d - 0.1, 1.4, 1.4, 0.1).cyl('metal', { axis: 'z', color: '#3a3c42', pattern: 'panels' });
});
G.rule('PCell_shanty', c => {
  const D = c.attr.detail;
  const floor = c.attr.floor0 + c.iy;
  if (c.chance(0.85)) {
    const useBrick = floor <= 2 && c.chance(0.32);
    c.at(c.rand(-0.2, 0.3), c.rand(-0.1, 0.4), 0, c.w * c.rand(0.55, 1.05), c.h * c.rand(0.55, 1.0), c.rand(0.1, 0.5))
      .box('metal', { color: useBrick ? c.choose(BRICKS) : c.choose(SHANTY_COLORS), pattern: useBrick ? 'brick' : c.chance(0.75) ? 'corrugated' : 'rust' });
  }
  if (c.chance(0.32 * D)) {
    const x = c.rand(0.4, c.w - 1.8);
    c.at(x, 0.8, -0.1, 1.4, 1.1, 0.8).carve();
    c.at(x, 0.8, 0.0, 1.4, 1.1, 0.05).neon(c.choose(WARM.concat([c.attr.neonA])), { emit: 1.4 });
  }
  if (c.chance(0.1 * D)) c.at(c.rand(0.3, c.w - 1.3), 0.3, 0.3, 1.0, 0.7, 0.6).box('metal', { color: '#7a7d82', pattern: 'corrugated', round: 0.05 });
  if (c.chance(0.07 * D)) c.at(c.rand(0.2, c.w - 1.6), c.h - 1.0, 0.5, 1.4, 0.55, 0.12).box('sign', { color: c.attr.neonB, p0: c.randi(0, 999) });
  if (c.chance(0.08)) c.at(0, c.h - 0.2, 0.2, c.w, 0.08, 1.4).box('metal', { color: c.choose(SHANTY_COLORS), pattern: 'rust' }); // jury-rigged ledge
});
G.rule('PCell_industrial', c => {
  const floor = c.attr.floor0 + c.iy;
  if (floor % 4 === 2) c.at(0, 1.2, 0, c.w, 0.8, 0.8).box('metal', { color: '#3a3e42', pattern: 'corrugated' }); // continuous duct
  else if (c.chance(0.12 * c.attr.detail)) {
    c.at(c.w / 2 - 0.9, 0.5, 0, 1.8, 1.8, 0.4).cyl('metal', { axis: 'z', color: '#2a2c30', pattern: 'panels' }); // wall fan
    c.at(c.w / 2 - 0.15, 1.25, 0.35, 0.3, 0.3, 0.1).box('metal', { color: '#555', pattern: 'panels' });
  } else if (floor % 4 === 1 && c.chance(0.14 * c.attr.detail)) {
    c.at(c.w * 0.2, 0.6, 0, 1.1, 1.4, 0.3).box('metal', { color: '#233240', pattern: 'circuit' }); // junction box
  }
  if (floor % 4 === 0 && c.chance(0.25)) c.light('#ff9a40', 8, 0.6, [c.w / 2, 1.5, 1.5]);
});
G.rule('LoadingBay', c => {
  c.at(0.35, 0, -0.4, c.w - 0.7, 3.2, 0.6).carve();
  c.at(0.35, 0, -0.38, c.w - 0.7, 3.2, 0.05).box('metal', { color: '#5a5e62', pattern: 'corrugated' });
  c.at(0, 3.25, 0, c.w, 0.4, 0.15).box('metal', { pattern: 'hazard' });
  if (c.chance(0.5)) { c.at(c.w / 2 - 0.3, 3.7, 0, 0.6, 0.25, 0.5).neon('#ffa040', { emit: 4 }); c.light('#ff9a40', 10, 1.0, [c.w / 2, 3, 2]); }
});

G.rule('PSign', f => {
  const c = NEON[f.attr.signHue % NEON.length];
  const W = f.w, Hh = f.h;
  switch (f.attr.sign) {
    case 'billboard':
      f.at(0.15, 0.15, 0, W - 0.3, Hh - 0.3, 0.45).box('metal', { color: '#16161b' });
      f.at(0.45, 0.45, 0.4, W - 0.9, Hh - 0.9, 0.12).box('screen', { color: c, p0: f.randi(0, 3) * 1000 + f.randi(0, 999) });
      f.light(c, Math.max(12, Math.min(32, W * 1.4)), 1.6, [W / 2, Hh / 2, 4]);
      break;
    case 'glyph':
      f.at(0.3, 0.3, 0, W - 0.6, Hh - 0.6, 0.25).box('sign', { color: c, p0: f.randi(0, 9999) });
      f.light(c, Math.max(10, Math.min(24, W)), 1.2, [W / 2, Hh / 2, 3]);
      break;
    case 'blade': {
      const th = 0.35, sw = Math.min(3.2, 1.5 + W * 0.08);
      f.at(W / 2 - th / 2, 0.3, 0.35, th, Hh - 0.6, sw).box('sign', { color: c, p0: f.randi(0, 9999) });
      for (const y of [0.6, Hh - 0.8]) f.at(W / 2 - 0.1, y, 0, 0.2, 0.2, 0.45).box('metal');
      f.light(c, 14, 1.3, [W / 2, Hh * 0.3, 0.35 + sw / 2]);
      if (Hh > 8) f.light(c, 14, 1.3, [W / 2, Hh * 0.75, 0.35 + sw / 2]);
      break;
    }
    case 'neon': {
      const t = 0.14;
      f.at(0, 0.05, 0.05, W, t, 0.15).neon(c);
      f.at(0, Hh - t - 0.05, 0.05, W, t, 0.15).neon(c);
      f.at(0.05, 0, 0.05, t, Hh, 0.15).neon(c);
      f.at(W - t - 0.05, 0, 0.05, t, Hh, 0.15).neon(c);
      for (let y = FLOOR; y < Hh - 0.5; y += FLOOR) f.at(0.4, y, 0.05, W - 0.8, t * 0.7, 0.12).neon(NEON[(f.attr.signHue + 3) % NEON.length], { emit: 3 });
      f.light(c, Math.max(10, Math.min(24, W)), 1.0, [W / 2, Hh / 2, 2]);
      break;
    }
    case 'holo':
    case 'holo-column':
    case 'holo-orb':
    case 'holo-rings':
    case 'holo-arch':
    case 'holo-globe':
    case 'holo-koi':
    case 'holo-dna':
    case 'holo-oni':
    case 'holo-gyro':
    case 'holo-ad':
    case 'holo-wave':
    case 'holo-dancer': {
      const HOLO_MAP = { 'holo-globe': 0, 'holo-koi': 1, 'holo-dna': 2, 'holo-oni': 3, 'holo-gyro': 4, 'holo-ad': 5, 'holo-wave': 6, 'holo-dancer': 7 };
      const vt = f.attr.sign in HOLO_MAP ? HOLO_MAP[f.attr.sign] : f.randi(0, 7);
      const p0 = vt * 1000 + f.randi(1, 999);
      if (f.attr.sign === 'holo-column') {
        // Explicit cylindrical 3D holographic projection column with neon emitter rings!
        const dia = Math.max(1.2, Math.min(W - 0.6, 4.4));
        f.at((W - dia) / 2, 0.65, 1.0, dia, Math.max(1.5, Hh - 1.3), dia).cyl('holo', { color: c, emit: 2.35, p0 });
        f.at((W - dia) / 2 - 0.1, 0.45, 0.9, dia + 0.2, 0.18, dia + 0.2).cyl('metal', { color: '#1b1d24' });
        f.at((W - dia) / 2, 0.60, 1.0, dia, 0.08, dia).cyl('neon', { color: c, emit: 3.6 });
        f.at((W - dia) / 2 - 0.1, Hh - 0.63, 0.9, dia + 0.2, 0.18, dia + 0.2).cyl('metal', { color: '#1b1d24' });
        f.at((W - dia) / 2, Hh - 0.68, 1.0, dia, 0.08, dia).cyl('neon', { color: c, emit: 3.6 });
      } else if (f.attr.sign === 'holo-orb') {
        // Explicit floating 3D holographic sphere suspended between emitter prongs!
        const dia = Math.max(1.4, Math.min(W - 0.6, Hh - 0.9, 5.2));
        const cx = (W - dia) / 2, cy = (Hh - dia) / 2;
        f.at(cx, cy, 1.2, dia, dia, dia).sphere('holo', { color: c, emit: 2.4, p0: (f.choose([0, 4, 2, 1])) * 1000 + (p0 % 1000) });
        for (const py of [Math.max(0.2, cy - 0.45), Math.min(Hh - 0.35, cy + dia + 0.25)]) {
          f.at(W / 2 - 0.14, py, 0, 0.28, 0.22, 1.2 + dia * 0.5).box('metal', { color: '#1b1d24' });
          f.at(W / 2 - 0.18, py + 0.02, 1.15 + dia * 0.45, 0.36, 0.16, 0.18).neon(c, { emit: 3.8 });
        }
      } else if (f.attr.sign === 'holo-rings') {
        // Explicit stacked concentric 3D holo rings around a vertical projector core!
        const dia = Math.max(1.4, Math.min(W - 0.5, 4.6));
        const n = Math.max(3, Math.min(6, Math.round(Hh / 2.2)));
        f.at(W / 2 - 0.25, 0.5, 1.1 + dia * 0.5 - 0.25, 0.5, Math.max(1.5, Hh - 1.0), 0.5).cyl('holo', { color: c, emit: 2.2, p0 });
        for (let i = 0; i < n; i++) {
          const t = i / Math.max(1, n - 1);
          const rd = dia * (0.62 + 0.38 * Math.sin(t * Math.PI));
          const ry = 0.8 + t * Math.max(1.0, Hh - 1.8);
          f.at((W - rd) / 2, ry, 1.1 + (dia - rd) / 2, rd, 0.22, rd).cyl('holo', { color: c, emit: 2.45, p0 });
        }
        f.at(W / 2 - 0.15, 0.35, 0, 0.3, 0.25, 1.1 + dia * 0.5).box('metal', { color: '#1b1d24' });
        f.at(W / 2 - 0.15, Hh - 0.55, 0, 0.3, 0.25, 1.1 + dia * 0.5).box('metal', { color: '#1b1d24' });
      } else if (f.attr.sign === 'holo-arch') {
        // Explicit dual-layer parallax street billboard (back holo screen + forward floating emblem!)
        const c2 = NEON[(f.attr.signHue + 3) % NEON.length];
        f.at(0.45, 0.45, 1.15, W - 0.9, Hh - 0.9, 0.12).box('holo', { color: c2, emit: 1.9, p0: 5 * 1000 + (p0 % 1000) });
        f.at(0.95, 0.85, 2.25, Math.max(1.2, W - 1.9), Math.max(1.2, Hh - 1.7), 0.16).box('holo', { color: c, emit: 2.5, p0 });
        for (const x of [0.65, W - 0.85]) for (const y of [0.65, Hh - 0.85]) {
          f.at(x, y, 0, 0.16, 0.16, 2.15).box('metal', { color: '#1c1e26' });
          f.at(x + 0.02, y + 0.02, 2.10, 0.12, 0.12, 0.10).neon(c, { emit: 3.6 });
        }
      } else {
        // Floating translucent street hologram panel + hardware emitter arms with glowing lenses!
        f.at(0.55, 0.55, 1.75, W - 1.1, Hh - 1.1, 0.14).box('holo', { color: c, emit: 2.3, p0 });
        for (const x of [0.75, W - 0.95]) for (const y of [0.75, Hh - 0.95]) {
          f.at(x, y, 0, 0.16, 0.16, 1.65).box('metal', { color: '#1c1e26' });
          f.at(x + 0.02, y + 0.02, 1.60, 0.12, 0.12, 0.10).neon(c, { emit: 3.5 });
        }
        f.at(0.65, 0.38, 1.45, W - 1.3, 0.12, 0.28).box('metal', { color: '#181a22' });
        f.at(0.85, 0.48, 1.55, W - 1.7, 0.05, 0.10).neon(c, { emit: 3.2 });
      }
      f.light(c, Math.max(14, Math.min(28, W * 1.1)), 1.55, [W / 2, Hh / 2, 3.2]);
      break;
    }
    default: break;
  }
});

G.rule('PRoof', r => {
  const a = r.attr;
  const type = a.roof || 'auto';
  const named = { antenna: 'Antennas', helipad: 'Helipad', tanks: 'Tanks', billboard: 'RoofSign', spire: 'Spike', garden: 'PGarden' };
  if (named[type]) { r.to(named[type]); return; }
  if (type && type.startsWith('holo-')) {
    const col = NEON[(a.roofHue !== undefined ? a.roofHue : 0) % NEON.length];
    const h = Math.max(7, Math.min(22, Math.min(r.w, r.d) * 1.45));
    const rr = r.with({ neonA: col, height: h });
    if (type === 'holo-column') rr.to('HoloColumn');
    else if (type === 'holo-orb') rr.to('HoloOrb');
    else if (type === 'holo-billboard') rr.to('HoloBillboard');
    else if (type === 'holo-rings') rr.to('HoloRings');
    else if (type === 'holo-statue') rr.to('HoloMonument');
    return;
  }
  if (type === 'none') return;
  if (a.terrace) { r.eachCell(c => { if (c.chance(0.1 * a.detail)) c.to('Planter'); }); return; }
  r.eachCell(c => c.to('PRoofCell_' + a.style));
});

G.rule('PRoofCell_concrete', c => {
  const D = c.attr.detail;
  if (c.chance(0.07 * D)) {
    for (const [x, z] of [[0.8, 0.8], [2.8, 0.8], [0.8, 2.8], [2.8, 2.8]]) c.at(x, 0, z, 0.2, 1.4, 0.2).box('metal', { color: '#33363e', pattern: 'panels' });
    c.at(0.6, 1.4, 0.6, 2.8, 2.6, 2.8).cyl('metal', { color: c.choose(['#5c4a3a', '#4a4e55', '#6b5a45']), pattern: c.choose(['rust', 'panels']) });
  } else if (c.chance(0.14 * D)) {
    c.centered(1.4, 1.0, 1.0).box('metal', { color: '#7a7d82', pattern: 'corrugated', round: 0.08 });
  } else if (c.chance(0.06 * D)) {
    c.at(0.6, 0.45, 1.6, 2.6, 0.32, 0.32).cyl('metal', { axis: 'x', color: '#4d4640', pattern: 'rust' });
    c.at(0.8, 0, 1.62, 0.28, 0.6, 0.28).cyl('metal', { color: '#3a3b40', pattern: 'panels' });
  }
});
G.rule('PRoofCell_glass', c => {
  if (c.chance(0.06 * c.attr.detail)) {
    c.centered(2.6, 1.2, 2.6).box('metal', { color: '#24303c', pattern: c.chance(0.5) ? 'circuit' : 'ribbed' });
    c.translate(0, 1.2, 0).centered(2.0, 0.1, 2.0).box('dark', { color: '#14161c' });
  }
});
G.rule('PRoofCell_pods', c => {
  if (c.chance(0.18 * c.attr.detail)) c.centered(1.2, 0.9, 1.0).box('metal', { color: '#7a7d82', pattern: 'corrugated', round: 0.08 });
  else if (c.chance(0.05)) c.centered(0.15, c.rand(3, 7), 0.15).cyl('metal', { color: '#44464e', pattern: 'ribbed' });
});
G.rule('PRoofCell_shanty', c => {
  const D = c.attr.detail;
  if (c.chance(0.22 * D)) c.at(c.rand(0, 1), 0, c.rand(0, 1), c.rand(2, 3.5), c.rand(1.2, 2.2), c.rand(2, 3.5)).prism('metal', { color: c.choose(SHANTY_COLORS), pattern: 'corrugated' }); // shack / tarp
  else if (c.chance(0.2 * D)) c.at(c.rand(0, 2), 0, c.rand(0, 2), c.rand(0.8, 1.6), c.rand(0.6, 1.4), c.rand(0.8, 1.6)).box('metal', { color: c.choose(SHANTY_COLORS), pattern: c.choose(['rust', 'corrugated', 'panels']) });
  if (c.chance(0.1 * D)) {
    const h = c.rand(3, 9);
    c.centered(0.12, h, 0.12).cyl('metal', { color: '#3a3a3a', pattern: 'panels' });
    c.translate(0, h, 0).centered(0.35, 0.35, 0.35).sphere('neon', { color: '#ff1020', emit: 5, p0: 1 });
  }
  if (c.chance(0.05)) c.translate(0, 0.3, 0).centered(1.6, 1.6, 0.2).rotate(c.rand(0, 180)).cyl('metal', { axis: 'z', color: '#c8c8c8', pattern: 'panels' }); // dish
});
G.rule('PRoofCell_industrial', c => {
  const D = c.attr.detail;
  if (c.chance(0.07 * D)) {
    const h = c.rand(8, 18);
    c.centered(1.8, h, 1.8).cyl('metal', { color: '#3a3430', pattern: 'rust' });
    c.translate(0, h - 1.2, 0).centered(2.0, 0.3, 2.0).cyl('metal', { pattern: 'hazard' });
    c.translate(0, h, 0).centered(1.2, 0.2, 1.2).cyl('neon', { color: '#ff6a20', emit: 3 });
    c.light('#ff7a30', 12, 1.0, [c.w / 2, h + 1, c.d / 2]);
  } else if (c.chance(0.16 * D)) {
    c.centered(2.6, 1.0, 2.6).cyl('metal', { color: '#3e4246', pattern: 'panels' }); // fan housing
    c.translate(0, 1.0, 0).centered(2.2, 0.1, 2.2).cyl('dark');
  } else if (c.chance(0.12 * D)) c.centered(1.2, 1.6, 2.4).box('metal', { color: '#4a4e52', pattern: 'corrugated' });
});

G.rule('Planter', c => {
  const p = c.choose(['brick', 'ceramic', 'ribbed']);
  const col = p === 'brick' ? c.choose(BRICKS) : p === 'ceramic' ? c.choose(CERAMICS) : c.choose(RIBBED);
  c.centered(1.6, 0.8, 1.6).box('metal', { color: col, pattern: p, round: 0.08 });
  c.centered(0.3, 2.2, 0.3).translate(0, 0.8, 0).cyl('dark');
  c.translate(0, 2.6, 0).centered(1.9, 1.5, 1.9).sphere('concrete', { color: '#123a2a' });
});

G.rule('PGarden', r => {
  r.centered(r.w - 0.4, 0.35, r.d - 0.4).box('floor', { color: '#1c3226', floorPattern: r.choose(['hex', 'tiles']), wet: 0.2 });
  r.translate(0, 0.35, 0).centered(r.w - 0.2, 0.08, r.d - 0.2).box('neon', { color: r.attr.neonA, emit: 0 });
  r.eachCell(c => { if (c.chance(0.5)) c.translate(0, 0.35, 0).to('Planter'); });
  r.light(r.attr.neonA, 14, 0.8, [r.w / 2, 2, r.d / 2]);
});

G.rule('PSoffit', s => {
  const a = s.attr;
  s.eachCell(c => {
    if (c.chance(0.5)) c.centered(c.w * 0.6, 0, 0.25).translate(0, -0.08, 0).extrude(0.08).neon(a.neonA, { emit: 2.5 });
  });
  if (a.drop < 30) s.light(a.neonA, Math.min(18, a.drop + 6), 1.0, [s.w / 2, -1.5, s.d / 2]);
  // support columns under low overhangs that hang over open ground
  if (a.toGround && a.drop <= FLOOR * 6) {
    const t = 0.7;
    for (const [x, z] of [[0.4, 0.4], [s.w - 0.4 - t, 0.4], [0.4, s.d - 0.4 - t], [s.w - 0.4 - t, s.d - 0.4 - t]]) {
      s.at(x, -a.drop, z, t, a.drop, t).cyl('metal', { color: a.wall, pattern: 'ribbed' });
    }
  }
});

G.rule('PCorner', k => {
  const a = k.attr, h = k.h, st = a.style;
  if (st === 'shanty' || st === 'pods') return;
  if (st === 'glass') {
    k.at(-0.2, 0, -0.2, 0.4, h, 0.4).box('metal', { color: a.metal, pattern: 'ribbed' });
    if (a.detail >= 1) k.at(a.sx * 0.2 - 0.06, 0.3, a.sz * 0.2 - 0.06, 0.12, h - 0.3, 0.12).neon(a.neonA, { emit: 3.5 });
    return;
  }
  if (st === 'industrial') { k.at(-0.3, 0, -0.3, 0.6, h, 0.6).box('metal', { color: '#2a2c30', pattern: 'panels' }); return; }
  k.at(-0.25, 0, -0.25, 0.5, h, 0.5).box('metal', { color: a.metal, pattern: 'ribbed' });
  if (a.detail >= 1.5 || (a.detail >= 1 && colRand(k, 5) < 0.2)) {
    k.at(a.sx * 0.27 - 0.08, 0.4, a.sz * 0.27 - 0.08, 0.16, h - 0.8, 0.16).neon(a.neonA, { emit: 3.5 });
  }
});

G.rule('PEdge', e => {
  const a = e.attr, W = e.w, st = a.style;
  if (a.kind === 'parapet') {
    if (st === 'glass') {
      // glowing crown
      e.at(-0.25, 0, -0.3, W + 0.5, 1.4, 0.45).box('glass', { color: a.wall, win: 1.0, lit: 0 });
      e.at(-0.25, 1.4, -0.3, W + 0.5, 0.35, 0.5).neon(a.neonA, { emit: 3.5 });
    } else if (st === 'concrete') {
      e.at(-0.35, -0.1, -0.35, W + 0.7, 0.9, 0.6).box('metal', { color: a.metal, pattern: 'ribbed' }); // cornice
      if (a.detail >= 1.5) e.at(-0.35, 0.8, 0.12, W + 0.7, 0.1, 0.15).neon(a.neonA, { emit: 3 });
    } else if (st === 'pods') {
      e.at(-0.3, 0, -0.35, W + 0.6, 0.6, 0.5).box('metal', { color: a.metal, pattern: 'ceramic' });
      if (a.detail >= 1) e.at(-0.3, 0.6, 0.05, W + 0.6, 0.1, 0.12).neon(a.neonA, { emit: 3 });
    } else {
      // railing: posts + rail (shanty / industrial)
      e.at(-0.1, 1.05, -0.08, W + 0.2, 0.08, 0.08).box('metal', { color: st === 'industrial' ? '#b08a2e' : '#3a3430', pattern: st === 'industrial' ? 'hazard' : 'rust' });
      for (let x = 0; x <= W + 0.01; x += 2) e.at(x - 0.04, 0, -0.08, 0.08, 1.1, 0.08).box('metal', { color: '#2a2a2a', pattern: 'panels' });
    }
  } else if (a.kind === 'seam') {
    e.at(-0.25, -0.25, 0, W + 0.5, 0.5, 0.35).box('metal', { color: a.metal, pattern: st === 'glass' ? 'circuit' : 'ribbed' });
    if (a.detail >= 1.5) e.at(-0.25, -0.05, 0.33, W + 0.5, 0.1, 0.06).neon(a.neonB, { emit: 3 });
  } else {
    e.at(-0.25, -0.35, 0, W + 0.5, 0.35, 0.3).box('metal', { color: a.metal, pattern: 'panels' });
    if (st === 'glass' || st === 'pods' || a.detail >= 1.5) e.at(-0.25, -0.45, 0.12, W + 0.5, 0.1, 0.15).neon(a.neonB, { emit: 3 });
  }
});

G.rule('PBridge', b => {
  const a = b.attr, W = b.w, L = b.d;
  const bw = Math.min(W - 0.8, 3.4), x0 = (W - bw) / 2;
  b.at(x0 + 0.35, 0.35, -1.2, bw - 0.7, 2.5, L + 2.4).carve(); // doors into both buildings
  b.at(x0, 0, -0.2, bw, 0.35, L + 0.4).box('metal', { color: a.metal, pattern: 'panels' });
  b.at(x0, 0.35, -0.1, 0.12, 2.6, L + 0.2).box('glass', { color: '#0b1520', win: 1.2, lit: 0 });
  b.at(x0 + bw - 0.12, 0.35, -0.1, 0.12, 2.6, L + 0.2).box('glass', { color: '#0b1520', win: 1.2, lit: 0 });
  b.at(x0 - 0.1, 2.95, -0.2, bw + 0.2, 0.25, L + 0.4).box('metal', { color: a.metal, pattern: 'ribbed' });
  b.at(x0 + 0.3, -0.06, 0, bw - 0.6, 0.08, L).neon(a.neonA, { emit: 3 });
  b.at(x0 + 0.5, 2.86, 0, bw - 1.0, 0.06, L).neon('#cfe8ff', { emit: 1.5 });
  b.light(a.neonA, Math.max(10, L * 0.6), 1.2, [W / 2, -1.2, L / 2]);
});
