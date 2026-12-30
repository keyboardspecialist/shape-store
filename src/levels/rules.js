// Shape grammar for dungeon levels. The layout stage (layout.js) decides where
// rooms, corridors, doors and prop slots go; these rules decide what they look
// like. Every scope carries:
//   attr.theme   look table of the current theme (palette, materials)
//   attr.themeId theme id, used to dispatch '<Rule>_<themeId>' variants
//   attr.props   which prop rules furnish rooms in this theme
// Scope conventions:
//   Floor   slab from the abyss (y=0) up to the walking surface
//   Wall    face scope [len, h, 0] on the floor edge; +z points out into the
//           void, so the room side is -z. attr.cut: the wall faces the camera
//           and is drawn low so you can see into the room
//   Door    face scope across an opening; +z points into the corridor
//   Room    room bounding box, attr.room (tiles, role, slots), attr.slots
//   slot    one tile [T, WALL, T]; local +z points at the wall behind it
//           (center slots: +z / x run along the row). Props must stay inside.
// Prop rules only draw inside their slot, which layout.js has already checked
// can't block a path.

export const LV = { T: 3, BASE: 3, WALL: 4.5, CUT: 1.0, THICK: 0.5 };

export function installLevelRules(G) {
  const { T, WALL, CUT, THICK } = LV;
  G.level = LV;
  const themed = (name, s) => {
    const v = name + '_' + s.attr.themeId;
    G.invoke(G.rules[v] ? v : name + '_default', s);
  };
  const wallColor = (s) => {
    const L = s.attr.theme;
    const id = s.attr.room ? s.attr.room.id : 7;
    return L.wallColor[id % L.wallColor.length];
  };
  const neonOf = (s, k) => { const n = s.attr.theme.neon; return n[(k === undefined ? s.randi(0, n.length - 1) : k) % n.length]; };
  // Theme-weighted animated hologram variant seed (0=globe 1=koi 2=dna 3=oni 4=gyro 5=ad 6=wave 7=dancer)
  const HOLO_BY_THEME = {
    drains:   [2, 4, 5, 0],
    market:   [1, 5, 6, 7, 3],
    vault:    [0, 2, 4, 5],
    foundry:  [4, 0, 5, 6],
    arcology: [0, 1, 2, 7, 6],
    chapel:   [3, 4, 7, 6],
    slums:    [5, 3, 2],
    refinery: [4, 5, 6],
  };
  const holoSeed = (s, kinds) => {
    const pool = kinds || HOLO_BY_THEME[s.attr.themeId] || [0, 1, 2, 3, 4, 5, 6, 7];
    return pool[s.randi(0, pool.length - 1)] * 1000 + s.randi(1, 999);
  };

  G.rule('Level', () => {});

  // ------------------------------------------------------------- floors
  G.rule('Floor', (s) => {
    const L = s.attr.theme;
    const corr = s.attr.zone === 'corridor';
    const pat = corr ? L.corridorFloor : L.floor;
    const emit = pat === 'polished' ? 3 : pat === 'marble' ? 2.2 : pat === 'hex' ? 1.4 : pat === 'cobble' ? 1.2 : 1.5;
    s.box('floor', { color: L.floorColor, floorPattern: pat, wet: L.wet, emit });
    if (corr) {
      // corridor lighting every three tiles
      s.top().eachCell((c) => c.light(L.light, 9, 0.7, [c.w / 2, 2.8, c.d / 2]), 3 * T);
    }
  });

  // ------------------------------------------------------------- walls & pillars
  G.rule('Wall', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT : WALL;
    s.extrude(h).deep(THICK).box(L.wall, { color: wallColor(s), pattern: L.wallPattern });
    // cap: trim on tall walls, a neon outline on cut walls so the room edge reads
    if (cut) {
      s.at(0, h, 0.05, s.w, 0.06, THICK - 0.1).neon(neonOf(s, 0), { emit: 1.6 });
      return;
    }
    s.at(0, h, -0.08, s.w, 0.18, THICK + 0.16).box('metal', { color: L.trim });
    s.eachCell((c) => themed('WallDeco', c), T, h);
  });

  G.rule('Pillar', (s) => themed('Pillar', s));
  G.rule('Pillar_default', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: L.wallPattern });
    if (s.attr.cut) s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 });
    else s.at(-0.08, h, -0.08, s.w + 0.16, 0.18, s.d + 0.16).box('metal', { color: L.trim });
  });
  G.rule('Pillar_drains', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'brick' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Iron culvert corner plinth & bolted pipe-flange collars
    s.at(-0.08, 0, -0.08, s.w + 0.16, 0.55, s.d + 0.16).box('metal', { color: '#2b302b', pattern: 'rust' });
    s.at(-0.06, 1.5, -0.06, s.w + 0.12, 0.16, s.d + 0.12).box('metal', { color: '#3e443d', pattern: 'rust' });
    s.at(-0.06, 3.3, -0.06, s.w + 0.12, 0.18, s.d + 0.12).box('metal', { color: '#3e443d', pattern: 'rust' });
    s.at(-0.1, h, -0.1, s.w + 0.2, 0.2, s.d + 0.2).box('metal', { color: L.trim });
  });
  G.rule('Pillar_market', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'corrugated' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Lacquered timber/steel bazaar corner post + warm cap ring
    s.at(-0.07, 0, -0.07, s.w + 0.14, 0.7, s.d + 0.14).box('metal', { color: '#3c2622' });
    s.at(-0.06, 2.7, -0.06, s.w + 0.12, 0.14, s.d + 0.12).box('metal', { color: '#6a2a24' });
    s.at(-0.1, h, -0.1, s.w + 0.2, 0.2, s.d + 0.2).box('metal', { color: L.trim });
    s.at(-0.05, 3.6, -0.05, s.w + 0.1, 0.06, s.d + 0.1).neon(neonOf(s, 2), { emit: 2.0 });
  });
  G.rule('Pillar_vault', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'circuit' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Precision beveled obsidian monolith pier with vertical fiber busbar
    s.at(-0.08, 0, -0.08, s.w + 0.16, 0.35, s.d + 0.16).box('metal', { color: '#10141c', pattern: 'panels' });
    s.at(-0.04, 0.35, s.d / 2 - 0.03, s.w + 0.08, h - 0.65, 0.06).neon(neonOf(s, 0), { emit: 1.9 });
    s.at(-0.1, h - 0.14, -0.1, s.w + 0.2, 0.32, s.d + 0.2).box('metal', { color: L.trim });
  });
  G.rule('Pillar_foundry', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'panels' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Heavy steel I-beam corner stanchion with hazard bumper base
    s.at(-0.09, 0, -0.09, s.w + 0.18, 0.62, s.d + 0.18).box('metal', { pattern: 'hazard' });
    s.at(-0.07, 3.6, -0.07, s.w + 0.14, 0.28, s.d + 0.14).box('metal', { color: '#38332e', pattern: 'rust' });
    s.at(-0.11, h, -0.11, s.w + 0.22, 0.22, s.d + 0.22).box('metal', { color: L.trim });
  });
  G.rule('Pillar_arcology', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'ceramic' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Fluted white-stone & brushed-chrome colonnade corner pillar with capital
    s.at(-0.08, 0, -0.08, s.w + 0.16, 0.42, s.d + 0.16).box('metal', { color: '#b4b8bc', pattern: 'ceramic' });
    s.at(-0.04, 0.42, -0.04, 0.08, h - 0.85, 0.08).box('metal', { color: '#cfd4d8' });
    s.at(s.w - 0.04, 0.42, s.d - 0.04, 0.08, h - 0.85, 0.08).box('metal', { color: '#cfd4d8' });
    s.at(-0.1, h - 0.32, -0.1, s.w + 0.2, 0.16, s.d + 0.2).box('metal', { color: '#c0c5ca' });
    s.at(-0.08, h - 0.14, -0.08, s.w + 0.16, 0.05, s.d + 0.16).neon(neonOf(s, 0), { emit: 1.7 });
    s.at(-0.12, h, -0.12, s.w + 0.24, 0.18, s.d + 0.24).box('metal', { color: '#9ea4aa', pattern: 'ceramic' });
  });
  G.rule('Pillar_chapel', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'ribbed' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Tiered Gothic stone corner pier with warm candle niche collar & spire cap
    s.at(-0.1, 0, -0.1, s.w + 0.2, 0.55, s.d + 0.2).box('metal', { color: '#1b1521', pattern: 'ribbed' });
    s.at(-0.06, 1.55, -0.06, s.w + 0.12, 0.14, s.d + 0.12).box('metal', { color: '#2e2436' });
    s.at(-0.03, 1.7, -0.03, s.w + 0.06, 0.08, s.d + 0.06).neon('#ffb05a', { emit: 2.2 });
    s.at(-0.1, h - 0.12, -0.1, s.w + 0.2, 0.26, s.d + 0.2).box('metal', { color: L.trim });
    s.at(-0.04, h + 0.14, -0.04, s.w + 0.08, 0.52, s.d + 0.08).prism('metal', { color: '#241c2c', pattern: 'ribbed' });
  });
  G.rule('Pillar_slums', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'graffiti' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 }); return; }
    // Patchwork corrugated tin jacket + rusty rebar collar + jury-rigged junction box & crooked neon tube
    s.at(-0.07, 0, -0.07, s.w + 0.14, 1.35, s.d + 0.14).box('metal', { color: '#463830', pattern: 'shanty' });
    s.at(-0.08, 2.35, -0.08, s.w + 0.16, 0.24, s.d + 0.16).box('metal', { color: '#3a2c24', pattern: 'rust' });
    s.at(-0.1, h - 0.14, -0.1, s.w + 0.2, 0.28, s.d + 0.2).box('metal', { color: L.trim, pattern: 'rust' });
    if (s.chance(0.55)) s.at(-0.06, 2.75, -0.06, 0.06, 1.15, 0.06).neon(neonOf(s, 1), { emit: 2.3 });
  });
  G.rule('Pillar_refinery', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: 'rust' });
    if (s.attr.cut) { s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.8 }); return; }
    // Heavy hazard-striped stanchion + vertical steel pipe riser + glowing ceramic HV insulator cap
    s.at(-0.1, 0, -0.1, s.w + 0.2, 0.72, s.d + 0.2).box('metal', { pattern: 'hazard' });
    s.at(-0.14, 0.72, s.d * 0.35, 0.22, h - 0.85, 0.22).cyl('metal', { color: '#58626c', pattern: 'ribbed', k: 0.06 });
    s.at(-0.09, 2.5, -0.09, s.w + 0.18, 0.22, s.d + 0.18).box('metal', { color: '#2b313a', pattern: 'panels' });
    s.at(-0.11, h - 0.16, -0.11, s.w + 0.22, 0.3, s.d + 0.22).box('metal', { color: L.trim, pattern: 'panels' });
    s.at(s.w * 0.5 - 0.12, h + 0.14, s.d * 0.5 - 0.12, 0.24, 0.38, 0.24).cyl('metal', { color: '#7a8a98', pattern: 'ceramic' });
    s.at(s.w * 0.5 - 0.09, h + 0.52, s.d * 0.5 - 0.09, 0.18, 0.18, 0.18).sphere('neon', { color: '#05d9e8', emit: 3.4 });
  });

  // wall decoration: one cell is a [T, h, 0] piece of the inner wall face (room side is -z)
  const inner = (c, x, y, w, h, d) => c.at(x, y, -d, w, h, d);
  G.rule('WallDeco_default', (c) => {
    if (c.attr.zone === 'corridor' && c.ix % 3 === 1) inner(c, c.w / 2 - 0.3, 3.0, 0.6, 0.15, 0.15).neon(c.attr.theme.light, { emit: 2.5 });
  });

  // DRAINS: ribbed culvert buttresses, twin bolted overhead storm pipes with flange rings & drip grates (0 holos)
  G.rule('WallDeco_drains', (c) => {
    const L = c.attr.theme;
    // Twin overhead storm pipes along wall
    inner(c, 0, 3.55, c.w, 0.34, 0.34).cyl('metal', { axis: 'x', color: '#4c524a', pattern: 'rust' });
    inner(c, 0, 3.12, c.w, 0.2, 0.2).cyl('metal', { axis: 'x', color: '#39403a' });
    // Bolted flange collars & culvert buttress pier every 2nd bay
    if (c.ix % 2 === 0) {
      inner(c, 0, 0, 0.36, 3.6, 0.24).box('metal', { color: '#2e342f', pattern: 'brick' });
      inner(c, 0, 3.35, 0.38, 0.65, 0.4).box('metal', { color: '#383e38', pattern: 'rust' }); // arched corbel bracket
      inner(c, c.w * 0.5 - 0.07, 3.49, 0.14, 0.46, 0.44).cyl('metal', { axis: 'x', color: '#2c302c' }); // pipe flange ring
    }
    // Recessed wall drip grate with subtle toxic seepage strip
    if (c.chance(0.32)) {
      inner(c, 0.9, 0.12, 1.2, 0.72, 0.1).box('dark');
      for (let i = 0; i < 3; i++) inner(c, 1.05 + i * 0.38, 0.16, 0.08, 0.64, 0.14).box('metal', { color: '#454c44', pattern: 'rust' });
      inner(c, 0.92, 0.08, 1.16, 0.05, 0.14).neon(neonOf(c, 0), { emit: 2.0 });
    } else if (c.chance(0.28)) {
      inner(c, 0.55, 0.22, c.w - 1.1, 0.06, 0.06).neon(neonOf(c, 0), { emit: 2.2 });
    }
    if (c.attr.zone === 'corridor' && c.ix % 3 === 1) {
      inner(c, c.w / 2 - 0.26, 2.55, 0.52, 0.22, 0.22).neon(L.light, { emit: 2.4 });
    }
  });

  // MARKET: slanted corrugated shop awnings with steel brackets, warm lantern festoon wires, painted signboards (<= 0.04 holos)
  G.rule('WallDeco_market', (c) => {
    const L = c.attr.theme;
    // Lower storefront panel or corrugated shutter bay
    if (c.chance(0.5)) {
      const pat = c.chance(0.45) ? 'brick' : 'corrugated';
      inner(c, 0.22, 0, c.w - 0.44, 2.35, 0.12).box('metal', { color: c.choose(['#6a4838', '#3c4856', '#5a3a46', '#5c4c34']), pattern: pat });
    }
    // Stepped corrugated shop awning overhang with steel support struts
    if (c.chance(0.42)) {
      const awnCol = c.choose(['#8a2e38', '#2a6266', '#8a6428', '#6a3c2a']);
      inner(c, 0.12, 2.74, c.w - 0.24, 0.1, 0.34).box('metal', { color: awnCol, pattern: 'corrugated' });
      inner(c, 0.12, 2.6, c.w - 0.24, 0.1, 0.58).box('metal', { color: awnCol, pattern: 'corrugated' });
      c.seg([0.28, 2.15, -0.04], [0.28, 2.6, -0.5], 0.03, 'dark');
      c.seg([c.w - 0.28, 2.15, -0.04], [c.w - 0.28, 2.6, -0.5], 0.03, 'dark');
    }
    // Painted physical shop signboard (rare 0.04 focal holo only!)
    if (c.chance(0.04)) {
      const hc = neonOf(c);
      inner(c, 0.45, 2.95, c.w - 0.9, 1.0, 0.14).box('holo', { color: hc, emit: 2.1, p0: holoSeed(c) });
    } else if (c.chance(0.32)) {
      inner(c, 0.42, 3.05, c.w - 0.84, 0.66, 0.14).box('sign', { color: neonOf(c), emit: 2.2 });
    }
    // Overhead festoon wire + warm hanging bazaar lanterns
    c.seg([0, 4.02, -0.22], [c.w / 2, 3.82, -0.26], 0.02, 'dark');
    c.seg([c.w / 2, 3.82, -0.26], [c.w, 4.02, -0.22], 0.02, 'dark');
    inner(c, c.w * 0.28 - 0.1, 3.68, 0.2, 0.24, 0.2).sphere('neon', { color: neonOf(c, c.ix), emit: 2.8 });
    inner(c, c.w * 0.72 - 0.1, 3.68, 0.2, 0.24, 0.2).sphere('neon', { color: neonOf(c, c.ix + 2), emit: 2.8 });
    if (c.ix % 3 === 1) c.light(L.light, 7, 0.5, [c.w / 2, 3.4, -1]);
  });

  // VAULT: deep recessed monolith wall pilasters with glowing vertical fiber busbars & recessed telemetry screens (0 holos)
  G.rule('WallDeco_vault', (c) => {
    const nc = neonOf(c, 0);
    // Deep chamfered monolith pilaster with inlaid fiber busbar
    inner(c, 0, 0, 0.34, c.h, 0.24).box('metal', { color: '#141924', pattern: 'panels' });
    inner(c, 0.13, 0.25, 0.07, c.h - 0.5, 0.27).neon(nc, { emit: 2.1 });
    // High overhead shielded data conduit channel
    inner(c, 0.34, 3.82, c.w - 0.34, 0.26, 0.22).box('metal', { color: '#10151f', pattern: 'circuit' });
    // Recessed telemetry screen or circuit data bus bay
    if (c.chance(0.28)) {
      inner(c, 0.65, 1.35, 1.75, 1.05, 0.12).box('metal', { color: '#0f131c' });
      inner(c, 0.75, 1.45, 1.55, 0.85, 0.15).box('screen', { color: nc, emit: 1.7 });
    } else if (c.chance(0.35)) {
      inner(c, 0.6, 0.9, 1.85, 2.4, 0.08).box('metal', { color: '#151c29', pattern: 'circuit' });
      inner(c, 0.7, 2.05, 1.65, 0.05, 0.11).neon(neonOf(c, 1), { emit: 1.6 });
    }
    if (c.attr.zone === 'corridor' && c.ix % 3 === 1) c.light(c.attr.theme.light, 8, 0.6, [c.w / 2, 3, -1]);
  });

  // FOUNDRY: diagonal steel I-beam wall buttresses, hazard dado rails, overhead crane girder & glowing slag vents (0 holos)
  G.rule('WallDeco_foundry', (c) => {
    // Yellow/black hazard dado rail
    inner(c, 0, 0, c.w, 0.58, 0.09).box('metal', { pattern: 'hazard' });
    // Overhead crane I-beam girder
    inner(c, 0, 3.82, c.w, 0.32, 0.28).box('metal', { color: '#3a342e', pattern: 'rust' });
    // Vertical steel I-beam buttress + diagonal gusset strut every 2nd bay
    if (c.ix % 2 === 0) {
      inner(c, 0.04, 0.58, 0.28, 3.24, 0.22).box('metal', { color: '#3e3834', pattern: 'panels' });
      c.seg([0.18, 2.0, -0.12], [0.18, 3.82, -0.44], 0.08, 'metal', { color: '#4d4640' });
    }
    // Glowing slag exhaust vent with heavy iron louvers
    if (c.chance(0.32)) {
      inner(c, 0.65, 1.85, 1.75, 1.15, 0.12).box('dark');
      inner(c, 0.78, 1.98, 1.49, 0.88, 0.14).neon('#ff5a1a', { emit: 2.0 });
      for (let i = 0; i < 4; i++) inner(c, 0.68, 1.98 + i * 0.27, 1.69, 0.08, 0.22).box('metal', { color: '#4e4842', pattern: 'rust' });
    }
    if (c.ix % 3 === 1) {
      inner(c, c.w / 2 - 0.32, 3.45, 0.64, 0.22, 0.3).neon(neonOf(c, 0), { emit: 2.4 });
      c.light(c.attr.theme.light, 8, 0.6, [c.w / 2, 3.2, -1]);
    }
  });

  // ARCOLOGY: tall curtain-glass bays with brushed-chrome fins, ceramic skirting & cove lighting (<= 0.04 holos)
  G.rule('WallDeco_arcology', (c) => {
    // Sleek ceramic dado plinth & chrome cornice
    inner(c, 0, 0, c.w, 0.38, 0.12).box('metal', { color: '#b4b8bc', pattern: 'ceramic' });
    inner(c, 0, c.h - 0.34, c.w, 0.18, 0.24).box('metal', { color: '#c4c8cc' });
    inner(c, 0, c.h - 0.42, c.w, 0.06, 0.18).neon(neonOf(c, 0), { emit: 1.8 });
    // Brushed-chrome architectural fin
    inner(c, 0, 0.38, 0.15, c.h - 0.72, 0.22).box('metal', { color: '#cfd4d8' });
    if (c.chance(0.62)) {
      inner(c, 0.26, 0.56, c.w - 0.44, 3.25, 0.08).box('glass', { color: '#183840', win: 1.5, lit: 0.55 });
      inner(c, c.w * 0.5 - 0.04, 0.56, 0.08, 3.25, 0.14).box('metal', { color: '#c8cdd2' });
    }
    if (c.chance(0.04)) {
      const hc = neonOf(c, 0);
      inner(c, c.w / 2 - 0.38, 1.45, 0.76, 1.8, 0.76).cyl('holo', { color: hc, emit: 2.0, p0: holoSeed(c) });
    }
    if (c.ix % 3 === 1) c.light(c.attr.theme.light, 9, 0.5, [c.w / 2, 3.4, -1]);
  });

  // CHAPEL: stepped Gothic cyber-buttresses & pointed lancet recessed light niches (<= 0.04 holos)
  G.rule('WallDeco_chapel', (c) => {
    const nc = neonOf(c, 0);
    // Stepped 3-tier Gothic cyber-buttress
    inner(c, 0, 0, 0.46, 1.4, 0.36).box('metal', { color: '#1d1724', pattern: 'ribbed' });
    inner(c, 0.04, 1.4, 0.38, 1.5, 0.26).box('metal', { color: '#221b2a', pattern: 'ribbed' });
    inner(c, 0.08, 2.9, 0.3, c.h - 2.9, 0.18).box('metal', { color: '#282032', pattern: 'ribbed' });
    inner(c, 0.19, 0.5, 0.08, c.h - 1.1, 0.29).neon(nc, { emit: 1.9 });
    // Pointed lancet recessed light niche
    if (c.chance(0.55)) {
      inner(c, c.w * 0.5 - 0.42, 0.85, 0.84, 2.35, 0.1).box('dark');
      inner(c, c.w * 0.5 - 0.44, 3.2, 0.88, 0.65, 0.14).prism('metal', { color: '#1b1522', pattern: 'ribbed' });
      inner(c, c.w * 0.5 - 0.14, 1.0, 0.28, 2.1, 0.13).box('glass', { color: '#381450', win: 0.7, lit: 0.85 });
      inner(c, c.w * 0.5 - 0.04, 1.05, 0.08, 2.0, 0.15).neon(neonOf(c, 1), { emit: 2.1 });
    } else if (c.chance(0.04)) {
      const hc = neonOf(c, 1);
      inner(c, c.w / 2 - 0.42, 1.95, 0.84, 1.1, 0.12).box('holo', { color: hc, emit: 2.0, p0: holoSeed(c) });
    }
    if (c.ix % 3 === 2) c.light(c.attr.theme.light, 7, 0.5, [c.w / 2, 3, -1]);
  });

  // SLUMS: graffiti cinderblock + patched tin sheets, tangled overhead power wires, busted junction boxes & bare sodium/neon tubes
  G.rule('WallDeco_slums', (c) => {
    // Sagging tangled black power cables across the upper alley wall
    inner(c, 0, 3.85, c.w, 0.07, 0.07).cyl('dark', { axis: 'x' });
    inner(c, 0, 3.62, c.w, 0.05, 0.05).cyl('dark', { axis: 'x' });
    if (c.chance(0.45)) {
      // Patchwork corrugated tin repair sheet bolted onto the cinderblock wall
      inner(c, 0.18, 0.05, c.w - 0.36, 2.15, 0.1).box('metal', { color: '#4a3d35', pattern: 'shanty' });
    } else if (c.chance(0.42)) {
      // Rusty breaker box + vertical conduit + jury-rigged glowing neon tube
      inner(c, 0.35, 1.25, 0.68, 0.92, 0.22).box('metal', { color: '#38302c', pattern: 'rust' });
      inner(c, 0.66, 0.0, 0.08, 3.85, 0.12).cyl('metal', { color: '#4c3e36', pattern: 'rust' });
      inner(c, 1.25, 2.55, 1.35, 0.08, 0.08).neon(neonOf(c), { emit: 2.6 });
    } else if (c.chance(0.32)) {
      // Makeshift corrugated rain overhang awning + warm bare sodium bulb
      inner(c, 0.08, 2.95, c.w - 0.16, 0.14, 0.68).box('metal', { color: '#3e3a38', pattern: 'shanty' });
      inner(c, c.w * 0.5 - 0.08, 2.78, 0.16, 0.16, 0.16).sphere('neon', { color: '#ff9a38', emit: 3.0 });
    }
    if (c.ix % 3 === 1) c.light(c.attr.theme.light, 7.5, 0.55, [c.w / 2, 2.8, -1.1]);
  });

  // REFINERY: heavy multi-tier overhead pressure pipes, flange collars, HV busbars, circuit switchgear & hazard trim
  G.rule('WallDeco_refinery', (c) => {
    // Continuous triple overhead pipe run along every refinery wall
    inner(c, 0, 3.85, c.w, 0.28, 0.28).cyl('metal', { axis: 'x', color: '#6b4f40', pattern: 'rust' });
    inner(c, 0, 3.42, c.w, 0.20, 0.20).cyl('metal', { axis: 'x', color: '#505b66', pattern: 'ribbed' });
    inner(c, 0, 3.12, c.w, 0.12, 0.12).cyl('dark', { axis: 'x' });
    // Bolted steel pipe-rack bracket + coupling flange every tile
    inner(c, c.w * 0.5 - 0.09, 2.95, 0.18, 1.25, 0.36).box('metal', { color: '#2b3038', pattern: 'panels', k: 0.05 });
    // Lower hazard rub-rail along wall base
    inner(c, 0, 0.0, c.w, 0.34, 0.08).box('metal', { pattern: 'hazard' });
    if (c.ix % 2 === 0) {
      // Vertical steel riser + glowing amber/cyan telemetry bar
      inner(c, 0.38, 0.34, 0.22, 3.5, 0.22).cyl('metal', { color: '#5c4d44', pattern: 'rust', k: 0.05 });
      inner(c, c.w * 0.5 - 0.45, 2.65, 0.9, 0.08, 0.12).neon(c.ix % 4 === 0 ? '#05d9e8' : '#ff8a14', { emit: 2.8 });
    } else if (c.chance(0.55)) {
      // Wall-mounted circuit breaker cabinet + ceramic HV insulator stubs
      inner(c, 0.55, 1.05, 1.15, 1.25, 0.28).box('metal', { color: '#24323f', pattern: 'circuit', emit: 0.5 });
      inner(c, 0.72, 2.3, 0.16, 0.32, 0.16).cyl('metal', { color: '#7a8a98', pattern: 'ceramic' });
      inner(c, 1.35, 2.3, 0.16, 0.32, 0.16).cyl('metal', { color: '#7a8a98', pattern: 'ceramic' });
      inner(c, 0.75, 2.62, 0.1, 0.1, 0.1).sphere('neon', { color: '#05d9e8', emit: 3.4 });
      inner(c, 1.38, 2.62, 0.1, 0.1, 0.1).sphere('neon', { color: '#05d9e8', emit: 3.4 });
    }
    if (c.ix % 3 === 1) c.light(c.ix % 6 === 1 ? '#05d9e8' : '#ff9438', 9.0, 0.65, [c.w / 2, 2.9, -1.2]);
  });

  // ------------------------------------------------------------- doors (themed per area)
  G.rule('Door', (s) => themed('Door', s));
  G.rule('Door_default', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    s.at(-0.45, 0, -0.3, 0.45, h, 0.6).box('metal', { color: L.trim });
    s.at(s.w, 0, -0.3, 0.45, h, 0.6).box('metal', { color: L.trim });
    s.at(-0.3, 0.2, -0.32, 0.06, h - 0.4, 0.06).neon(col, { emit: 2.5 });
    s.at(s.w + 0.24, 0.2, -0.32, 0.06, h - 0.4, 0.06).neon(col, { emit: 2.5 });
    if (!cut) {
      s.at(-0.45, WALL - 0.7, -0.3, s.w + 0.9, 0.7, 0.6).box('metal', { color: L.trim });
      s.at(0, WALL - 0.78, -0.2, s.w, 0.08, 0.4).neon(col, { emit: 2.5 });
      if (vault) s.at(0, WALL - 0.7, -0.32, s.w, 0.5, 0.04).box('metal', { pattern: 'hazard' });
    }
    s.light(col, 6, vault ? 1.2 : 0.6, [s.w / 2, 2.2, -0.8]);
  });

  // DRAINS: heavy bulkhead airlock door with round porthole & warning beacon
  G.rule('Door_drains', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Heavy pressure jambs with bolted steel collars
    s.at(-0.52, 0, -0.34, 0.52, h, 0.68).box('metal', { color: '#333933', pattern: 'rust' });
    s.at(s.w, 0, -0.34, 0.52, h, 0.68).box('metal', { color: '#333933', pattern: 'rust' });
    s.at(-0.56, 0.15, -0.38, 0.58, 0.32, 0.76).box('metal', { color: '#252a25' });
    s.at(s.w - 0.02, 0.15, -0.38, 0.58, 0.32, 0.76).box('metal', { color: '#252a25' });
    s.at(-0.32, 0.5, -0.36, 0.08, h - 0.7, 0.06).neon(col, { emit: 2.3 });
    s.at(s.w + 0.24, 0.5, -0.36, 0.08, h - 0.7, 0.06).neon(col, { emit: 2.3 });
    if (!cut) {
      // Riveted bulkhead header + centered round porthole + warning beacon dome
      s.at(-0.52, WALL - 0.9, -0.34, s.w + 1.04, 0.9, 0.68).box('metal', { color: '#2c322c', pattern: 'rust' });
      s.at(s.w / 2 - 0.38, WALL - 0.82, -0.38, 0.76, 0.76, 0.76).cyl('metal', { axis: 'z', color: '#1d221d' });
      s.at(s.w / 2 - 0.26, WALL - 0.7, -0.4, 0.52, 0.52, 0.8).cyl('glass', { axis: 'z', color: '#16382c', win: 0.6, lit: 0.7 });
      s.at(s.w + 0.08, WALL - 0.55, -0.42, 0.26, 0.26, 0.26).sphere('neon', { color: L.accent, emit: 3.0 });
      s.at(0, WALL - 0.96, -0.22, s.w, 0.06, 0.44).neon(col, { emit: 2.2 });
      if (vault) s.at(0, WALL - 0.86, -0.36, s.w, 0.3, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(col, 6, vault ? 1.2 : 0.6, [s.w / 2, 2.2, -0.8]);
  });

  // MARKET: wooden/metal market archway door with corrugated canopy, warm lanterns & painted signboard
  G.rule('Door_market', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    s.at(-0.42, 0, -0.28, 0.42, h, 0.56).box('metal', { color: '#3b2420' });
    s.at(s.w, 0, -0.28, 0.42, h, 0.56).box('metal', { color: '#3b2420' });
    s.at(-0.46, 0, -0.32, 0.5, 0.45, 0.64).box('metal', { color: '#261e1c' });
    s.at(s.w - 0.04, 0, -0.32, 0.5, 0.45, 0.64).box('metal', { color: '#261e1c' });
    s.at(-0.24, 0.5, -0.3, 0.06, h - 0.65, 0.06).neon(col, { emit: 2.2 });
    s.at(s.w + 0.18, 0.5, -0.3, 0.06, h - 0.65, 0.06).neon(col, { emit: 2.2 });
    if (!cut) {
      // Layered market archway canopy + painted signboard + hanging warm lanterns
      s.at(-0.55, WALL - 0.78, -0.44, s.w + 1.1, 0.24, 0.88).box('metal', { color: '#7a2a2e', pattern: 'corrugated' });
      s.at(-0.45, WALL - 0.54, -0.32, s.w + 0.9, 0.54, 0.64).box('metal', { color: '#2b2022' });
      s.at(0.25, WALL - 0.52, -0.38, s.w - 0.5, 0.44, 0.08).box('sign', { color: col, emit: 2.4 });
      s.at(-0.34, WALL - 1.12, -0.42, 0.28, 0.34, 0.28).sphere('neon', { color: L.light, emit: 3.0 });
      s.at(s.w + 0.06, WALL - 1.12, -0.42, 0.28, 0.34, 0.28).sphere('neon', { color: L.light, emit: 3.0 });
      if (vault) s.at(0, WALL - 0.82, -0.46, s.w, 0.2, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(col, 6.5, vault ? 1.2 : 0.7, [s.w / 2, 2.3, -0.8]);
  });

  // SLUMS: jury-rigged alley gate with rusted I-beam posts, patched corrugated lintel, sagging wire & naked sodium bulb
  G.rule('Door_slums', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Mismatched rusty steel & cinderblock jambs
    s.at(-0.46, 0, -0.34, 0.46, h, 0.68).box('metal', { color: '#382c26', pattern: 'rust' });
    s.at(s.w, 0, -0.34, 0.46, h, 0.68).box('metal', { color: '#3c3430', pattern: 'shanty' });
    s.at(-0.14, 0.25, -0.38, 0.06, h - 0.6, 0.06).neon(col, { emit: 2.2 });
    s.at(s.w + 0.08, 0.25, -0.38, 0.06, h - 0.6, 0.06).neon(neonOf(s, 1), { emit: 2.0 });
    if (!cut) {
      // Patched corrugated steel header + crooked overhead pipe + hazard warning stencil
      s.at(-0.5, WALL - 0.88, -0.44, s.w + 1.0, 0.88, 0.88).box('metal', { color: '#463830', pattern: 'shanty' });
      s.at(-0.4, WALL - 0.98, -0.22, s.w + 0.8, 0.12, 0.44).box('metal', { color: '#2b2420', pattern: 'rust' });
      // Bare dangling sodium cage-bulb + crooked spray sign
      s.at(s.w / 2 - 0.1, WALL - 1.16, -0.38, 0.2, 0.2, 0.2).sphere('neon', { color: '#ff9a38', emit: 3.2 });
      s.at(s.w * 0.2, WALL - 0.62, -0.48, s.w * 0.6, 0.34, 0.06).box('sign', { color: col, emit: 2.6 });
      if (vault) s.at(0, WALL - 0.92, -0.46, s.w, 0.22, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(vault ? L.accent : '#ff9a38', 7, vault ? 1.2 : 0.75, [s.w / 2, 2.3, -0.8]);
  });

  // REFINERY: heavy bolted bulkhead & HV switchyard gantry gate with overhead pipe bridge & arc isolators
  G.rule('Door_refinery', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : '#ff8a14';
    // Heavy hazard-striped steel I-beam jambs + vertical pipe stanchions
    s.at(-0.56, 0, -0.38, 0.56, h, 0.76).box('metal', { color: '#383d44', pattern: 'panels' });
    s.at(s.w, 0, -0.38, 0.56, h, 0.76).box('metal', { color: '#383d44', pattern: 'panels' });
    s.at(-0.6, 0, -0.42, 0.64, 0.9, 0.84).box('metal', { pattern: 'hazard' });
    s.at(s.w - 0.04, 0, -0.42, 0.64, 0.9, 0.84).box('metal', { pattern: 'hazard' });
    s.at(-0.28, 0.95, -0.44, 0.08, h - 1.2, 0.08).neon('#05d9e8', { emit: 2.5 });
    s.at(s.w + 0.2, 0.95, -0.44, 0.08, h - 1.2, 0.08).neon('#05d9e8', { emit: 2.5 });
    if (!cut) {
      // Heavy overhead gantry lintel + twin pressure pipes spanning over the gate
      s.at(-0.62, WALL - 0.92, -0.44, s.w + 1.24, 0.92, 0.88).box('metal', { color: '#2b313a', pattern: 'circuit', emit: 0.45 });
      s.at(-0.5, WALL - 0.35, -0.58, s.w + 1.0, 0.26, 0.26).cyl('metal', { axis: 'x', color: '#6b4f40', pattern: 'rust' });
      s.at(-0.5, WALL - 0.72, -0.56, s.w + 1.0, 0.18, 0.18).cyl('metal', { axis: 'x', color: '#505b66', pattern: 'ribbed' });
      // Twin glowing cyan HV arc isolator bulbs + hazard header stripe
      s.at(s.w * 0.22 - 0.12, WALL - 1.15, -0.38, 0.24, 0.24, 0.24).sphere('neon', { color: '#05d9e8', emit: 3.8 });
      s.at(s.w * 0.78 - 0.12, WALL - 1.15, -0.38, 0.24, 0.24, 0.24).sphere('neon', { color: '#05d9e8', emit: 3.8 });
      s.at(0, WALL - 0.98, -0.46, s.w, 0.2, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(col, 9, vault ? 1.3 : 0.85, [s.w / 2, 2.6, -0.9]);
  });

  // VAULT: beveled security bulkhead doorway with fiber-optic lock strips & keypad
  G.rule('Door_vault', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Double-stepped beveled dark-alloy jambs
    s.at(-0.52, 0, -0.34, 0.52, h, 0.68).box('metal', { color: '#121722', pattern: 'panels' });
    s.at(s.w, 0, -0.34, 0.52, h, 0.68).box('metal', { color: '#121722', pattern: 'panels' });
    s.at(-0.22, 0, -0.38, 0.22, h, 0.76).box('metal', { color: '#1b2232', pattern: 'circuit' });
    s.at(s.w, 0, -0.38, 0.22, h, 0.76).box('metal', { color: '#1b2232', pattern: 'circuit' });
    s.at(-0.26, 0.15, -0.4, 0.06, h - 0.3, 0.06).neon(col, { emit: 2.5 });
    s.at(s.w + 0.2, 0.15, -0.4, 0.06, h - 0.3, 0.06).neon(col, { emit: 2.5 });
    // Security biometric pad on right jamb
    s.at(s.w + 0.04, 1.05, -0.42, 0.14, 0.24, 0.06).box('screen', { color: col, emit: 2.0 });
    if (!cut) {
      s.at(-0.52, WALL - 0.78, -0.36, s.w + 1.04, 0.78, 0.72).box('metal', { color: '#10141e', pattern: 'panels' });
      s.at(-0.15, WALL - 0.54, -0.42, s.w + 0.3, 0.36, 0.84).box('metal', { color: '#182030', pattern: 'circuit' });
      s.at(0, WALL - 0.84, -0.24, s.w, 0.07, 0.48).neon(col, { emit: 2.6 });
      if (vault) s.at(0, WALL - 0.74, -0.44, s.w, 0.26, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(col, 6, vault ? 1.2 : 0.65, [s.w / 2, 2.2, -0.8]);
  });

  // FOUNDRY: massive riveted blast door with hazard bumpers & overhead crane I-beam header
  G.rule('Door_foundry', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Heavy blast jambs + hazard base bumpers + hydraulic side cylinders
    s.at(-0.56, 0, -0.36, 0.56, h, 0.72).box('metal', { color: '#3a342e', pattern: 'rust' });
    s.at(s.w, 0, -0.36, 0.56, h, 0.72).box('metal', { color: '#3a342e', pattern: 'rust' });
    s.at(-0.58, 0, -0.4, 0.58, 0.62, 0.8).box('metal', { pattern: 'hazard' });
    s.at(s.w, 0, -0.4, 0.58, 0.62, 0.8).box('metal', { pattern: 'hazard' });
    s.at(-0.46, 0.62, -0.42, 0.16, h - 0.7, 0.16).cyl('metal', { color: '#58524a' });
    s.at(s.w + 0.3, 0.62, -0.42, 0.16, h - 0.7, 0.16).cyl('metal', { color: '#58524a' });
    if (!cut) {
      // Massive overhanging steel crane I-beam header
      s.at(-0.68, WALL - 0.88, -0.44, s.w + 1.36, 0.22, 0.88).box('metal', { color: '#2b2622' });
      s.at(-0.56, WALL - 0.66, -0.3, s.w + 1.12, 0.44, 0.6).box('metal', { color: '#423a32', pattern: 'rust' });
      s.at(-0.68, WALL - 0.22, -0.44, s.w + 1.36, 0.22, 0.88).box('metal', { color: '#2b2622' });
      s.at(0, WALL - 0.64, -0.34, s.w, 0.28, 0.05).box('metal', { pattern: 'hazard' });
      s.at(0.15, WALL - 0.94, -0.24, s.w - 0.3, 0.07, 0.48).neon(col, { emit: 2.5 });
    }
    s.light(col, 6.5, vault ? 1.2 : 0.7, [s.w / 2, 2.2, -0.8]);
  });

  // ARCOLOGY: minimalist arched glass & brushed-chrome portal
  G.rule('Door_arcology', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Slender ceramic & chrome portal piers with frosted glass accent
    s.at(-0.42, 0, -0.28, 0.42, h, 0.56).box('metal', { color: '#adb2b8', pattern: 'ceramic' });
    s.at(s.w, 0, -0.28, 0.42, h, 0.56).box('metal', { color: '#adb2b8', pattern: 'ceramic' });
    s.at(-0.14, 0, -0.32, 0.14, h, 0.64).box('metal', { color: '#d0d5da' });
    s.at(s.w, 0, -0.32, 0.14, h, 0.64).box('metal', { color: '#d0d5da' });
    s.at(-0.24, 0.2, -0.32, 0.05, h - 0.4, 0.05).neon(col, { emit: 2.2 });
    s.at(s.w + 0.19, 0.2, -0.32, 0.05, h - 0.4, 0.05).neon(col, { emit: 2.2 });
    if (!cut) {
      // Clean stepped glass-transom portal header
      s.at(-0.46, WALL - 0.84, -0.32, s.w + 0.92, 0.16, 0.64).box('metal', { color: '#cfd4d8' });
      s.at(0, WALL - 0.68, -0.18, s.w, 0.48, 0.36).box('glass', { color: '#1b3f46', win: 1.2, lit: 0.65 });
      s.at(-0.46, WALL - 0.2, -0.34, s.w + 0.92, 0.2, 0.68).box('metal', { color: '#b4b8bc', pattern: 'ceramic' });
      s.at(0.1, WALL - 0.9, -0.2, s.w - 0.2, 0.06, 0.4).neon(col, { emit: 2.3 });
      if (vault) s.at(0, WALL - 0.84, -0.35, s.w, 0.18, 0.04).neon(L.accent, { emit: 3.0 });
    }
    s.light(col, 6.5, vault ? 1.2 : 0.6, [s.w / 2, 2.3, -0.8]);
  });

  // CHAPEL: grand vaulted processional doorway with compound stone piers, votive sconces & pointed gable crown
  G.rule('Door_chapel', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Compound stepped Gothic stone jambs
    s.at(-0.56, 0, -0.34, 0.56, h, 0.68).box('metal', { color: '#1c1623', pattern: 'ribbed' });
    s.at(s.w, 0, -0.34, 0.56, h, 0.68).box('metal', { color: '#1c1623', pattern: 'ribbed' });
    s.at(-0.24, 0, -0.4, 0.24, h, 0.8).box('metal', { color: '#271e30', pattern: 'ribbed' });
    s.at(s.w, 0, -0.4, 0.24, h, 0.8).box('metal', { color: '#271e30', pattern: 'ribbed' });
    s.at(-0.32, 0.2, -0.38, 0.06, h - 0.4, 0.06).neon(col, { emit: 2.2 });
    s.at(s.w + 0.26, 0.2, -0.38, 0.06, h - 0.4, 0.06).neon(col, { emit: 2.2 });
    if (!cut) {
      // Twin warm votive candle sconces on piers
      s.at(-0.46, 1.75, -0.46, 0.16, 0.22, 0.16).neon('#ffb05a', { emit: 3.0 });
      s.at(s.w + 0.3, 1.75, -0.46, 0.16, 0.22, 0.16).neon('#ffb05a', { emit: 3.0 });
      // Vaulted stone header + pointed Gothic gable crown + rose/lancet signal emblem
      s.at(-0.56, WALL - 0.92, -0.36, s.w + 1.12, 0.52, 0.72).box('metal', { color: '#1d1725', pattern: 'ribbed' });
      s.at(-0.28, WALL - 0.4, -0.42, s.w + 0.56, 0.95, 0.84).prism('metal', { color: '#261e30', pattern: 'ribbed' });
      s.at(s.w / 2 - 0.24, WALL - 0.82, -0.42, 0.48, 0.48, 0.1).cyl('neon', { axis: 'z', color: col, emit: 2.6 });
      s.at(0, WALL - 0.98, -0.24, s.w, 0.06, 0.48).neon(col, { emit: 2.4 });
      if (vault) s.at(0, WALL - 0.88, -0.4, s.w, 0.2, 0.05).neon(L.accent, { emit: 3.0 });
    }
    s.light(col, 6.5, vault ? 1.2 : 0.7, [s.w / 2, 2.3, -0.8]);
  });

  // SLUMS: jury-rigged alley gate with rusted I-beam posts, patched corrugated lintel, sagging wire & naked sodium bulb
  G.rule('Door_slums', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : neonOf(s, 0);
    // Mismatched rusty steel & cinderblock jambs
    s.at(-0.46, 0, -0.34, 0.46, h, 0.68).box('metal', { color: '#382c26', pattern: 'rust' });
    s.at(s.w, 0, -0.34, 0.46, h, 0.68).box('metal', { color: '#3c3430', pattern: 'shanty' });
    s.at(-0.14, 0.25, -0.38, 0.06, h - 0.6, 0.06).neon(col, { emit: 2.2 });
    s.at(s.w + 0.08, 0.25, -0.38, 0.06, h - 0.6, 0.06).neon(neonOf(s, 1), { emit: 2.0 });
    if (!cut) {
      // Patched corrugated steel header + crooked overhead pipe + hazard warning stencil
      s.at(-0.5, WALL - 0.88, -0.44, s.w + 1.0, 0.88, 0.88).box('metal', { color: '#463830', pattern: 'shanty' });
      s.at(-0.4, WALL - 0.98, -0.22, s.w + 0.8, 0.12, 0.44).box('metal', { color: '#2b2420', pattern: 'rust' });
      // Bare dangling sodium cage-bulb + crooked spray sign
      s.at(s.w / 2 - 0.1, WALL - 1.16, -0.38, 0.2, 0.2, 0.2).sphere('neon', { color: '#ff9a38', emit: 3.2 });
      s.at(s.w * 0.2, WALL - 0.62, -0.48, s.w * 0.6, 0.34, 0.06).box('sign', { color: col, emit: 2.6 });
      if (vault) s.at(0, WALL - 0.92, -0.46, s.w, 0.22, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(vault ? L.accent : '#ff9a38', 7, vault ? 1.2 : 0.75, [s.w / 2, 2.3, -0.8]);
  });

  // REFINERY: heavy bolted bulkhead & HV switchyard gantry gate with overhead pipe bridge & arc isolators
  G.rule('Door_refinery', (s) => {
    const L = s.attr.theme;
    const cut = s.attr.cut;
    const h = cut ? CUT + 0.3 : WALL;
    const vault = s.attr.role === 'vault';
    const col = vault ? L.accent : '#ff8a14';
    // Heavy hazard-striped steel I-beam jambs + vertical pipe stanchions
    s.at(-0.56, 0, -0.38, 0.56, h, 0.76).box('metal', { color: '#383d44', pattern: 'panels' });
    s.at(s.w, 0, -0.38, 0.56, h, 0.76).box('metal', { color: '#383d44', pattern: 'panels' });
    s.at(-0.6, 0, -0.42, 0.64, 0.9, 0.84).box('metal', { pattern: 'hazard' });
    s.at(s.w - 0.04, 0, -0.42, 0.64, 0.9, 0.84).box('metal', { pattern: 'hazard' });
    s.at(-0.28, 0.95, -0.44, 0.08, h - 1.2, 0.08).neon('#05d9e8', { emit: 2.5 });
    s.at(s.w + 0.2, 0.95, -0.44, 0.08, h - 1.2, 0.08).neon('#05d9e8', { emit: 2.5 });
    if (!cut) {
      // Heavy overhead gantry lintel + twin pressure pipes spanning over the gate
      s.at(-0.62, WALL - 0.92, -0.44, s.w + 1.24, 0.92, 0.88).box('metal', { color: '#2b313a', pattern: 'circuit', emit: 0.45 });
      s.at(-0.5, WALL - 0.35, -0.58, s.w + 1.0, 0.26, 0.26).cyl('metal', { axis: 'x', color: '#6b4f40', pattern: 'rust' });
      s.at(-0.5, WALL - 0.72, -0.56, s.w + 1.0, 0.18, 0.18).cyl('metal', { axis: 'x', color: '#505b66', pattern: 'ribbed' });
      // Twin glowing cyan HV arc isolator bulbs + hazard header stripe
      s.at(s.w * 0.22 - 0.12, WALL - 1.15, -0.38, 0.24, 0.24, 0.24).sphere('neon', { color: '#05d9e8', emit: 3.8 });
      s.at(s.w * 0.78 - 0.12, WALL - 1.15, -0.38, 0.24, 0.24, 0.24).sphere('neon', { color: '#05d9e8', emit: 3.8 });
      s.at(0, WALL - 0.98, -0.46, s.w, 0.2, 0.05).box('metal', { pattern: 'hazard' });
    }
    s.light(col, 9, vault ? 1.3 : 0.85, [s.w / 2, 2.6, -0.9]);
  });

  // ------------------------------------------------------------- rooms
  G.rule('Room', (s) => {
    const L = s.attr.theme, r = s.attr.room, P = s.attr.props;
    // ceiling-less lighting on a 3-tile grid over the room's tiles
    for (const [x, z] of r.tiles) {
      if ((x - r.x) % 3 !== 1 || (z - r.z) % 3 !== 1) continue;
      s.light(r.role === 'vault' ? L.accent : L.light, 13, 0.55, [(x - r.x + 0.5) * T, 6.0, (z - r.z + 0.5) * T]);
    }
    let firstCenter = true;
    const sockStart = s.em.sockets ? s.em.sockets.length : 0;
    for (const slot of s.attr.slots) {
      if (slot.attr.slot === 'center') {
        let sym;
        if (r.role === 'vault') sym = P.vault;
        else if (firstCenter && (r.role === 'hall' || r.role === 'hub')) sym = P.hall;
        else sym = slot.choose(P.center);
        firstCenter = false;
        slot.to(sym);
      } else if (slot.chance(0.85)) {
        slot.to(slot.choose(P.wall));
      }
    }
    // Cross-prop socket interaction pass: link nearby pipe_port & cable_port sockets
    // within this room via overhead industrial pipes and catenary power/data cables.
    if (s.em.sockets && s.em.sockets.length - sockStart >= 2) {
      const roomSocks = s.em.sockets.slice(sockStart);
      const linkKind = (tag, minD, maxD, maxLinks, emitFn) => {
        const list = roomSocks.filter((sk) => sk.name === tag && !sk.used);
        let linked = 0;
        for (let i = 0; i < list.length && linked < maxLinks; i++) {
          const a = list[i];
          if (a.used) continue;
          let best = null, bestD = maxD;
          for (let j = i + 1; j < list.length; j++) {
            const b = list[j];
            if (b.used) continue;
            const d = Math.hypot(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]);
            if (d >= minD && d <= bestD) { best = b; bestD = d; }
          }
          if (!best) continue;
          a.used = true; best.used = true;
          emitFn(a, best);
          linked++;
        }
      };
      // Convert world coordinates back to Room local coordinates (Room yaw === 0)
      const toLocal = (p) => [p[0] - s.o[0], p[1] - s.o[1], p[2] - s.o[2]];
      const isRef = s.attr.themeId === 'refinery';
      linkKind('pipe_port', 2.0, isRef ? 14.0 : 10.0, isRef ? 6 : 3, (a, b) => {
        const A = toLocal(a.pos), B = toLocal(b.pos);
        const topY = Math.min(WALL - 0.55, Math.max(A[1], B[1], 3.05));
        const r = isRef ? 0.14 : 0.11;
        if (topY > A[1] + 0.15) s.seg(A, [A[0], topY, A[2]], r, 'metal', { color: '#5e4b40', pattern: 'rust', k: 0.06 });
        if (topY > B[1] + 0.15) s.seg(B, [B[0], topY, B[2]], r, 'metal', { color: '#5e4b40', pattern: 'rust', k: 0.06 });
        s.seg([A[0], topY, A[2]], [B[0], topY, B[2]], r, 'metal', { color: '#685144', pattern: 'rust', k: 0.06 });
        if (isRef) {
          // Companion steel return pipe + mid-span flange collar
          const mx = 0.5 * (A[0] + B[0]), mz = 0.5 * (A[2] + B[2]);
          s.seg([A[0] + 0.28, topY - 0.22, A[2]], [B[0] + 0.28, topY - 0.22, B[2]], 0.08, 'metal', { color: '#4c5662', pattern: 'ribbed' });
          s.at(mx - 0.2, topY - 0.2, mz - 0.2, 0.4, 0.4, 0.4).sphere('metal', { color: '#2b3038', pattern: 'panels' });
        }
      });
      linkKind('power_line', 2.2, 15.0, isRef ? 6 : 3, (a, b) => {
        const A = toLocal(a.pos), B = toLocal(b.pos);
        const midY = Math.max(2.6, Math.min(A[1], B[1]) - 0.35);
        const dx = B[0] - A[0], dz = B[2] - A[2];
        const hl = Math.hypot(dx, dz) || 1;
        const px = (-dz / hl) * 0.22, pz = (dx / hl) * 0.22;
        for (const sgn of [-1, 1]) {
          const a1 = [A[0] + px * sgn, A[1], A[2] + pz * sgn];
          const b1 = [B[0] + px * sgn, B[1], B[2] + pz * sgn];
          const m1 = [0.5 * (a1[0] + b1[0]), midY, 0.5 * (a1[2] + b1[2])];
          s.seg(a1, m1, 0.036, 'dark');
          s.seg(m1, b1, 0.036, 'dark');
        }
        s.at(A[0] - 0.1, A[1] - 0.1, A[2] - 0.1, 0.2, 0.2, 0.2).sphere('neon', { color: '#05d9e8', emit: 3.4 });
        s.at(B[0] - 0.1, B[1] - 0.1, B[2] - 0.1, 0.2, 0.2, 0.2).sphere('neon', { color: '#05d9e8', emit: 3.4 });
      });
      linkKind('cable_port', 2.2, 11.5, isRef ? 6 : 4, (a, b) => {
        const A = toLocal(a.pos), B = toLocal(b.pos);
        const mid = [(A[0] + B[0]) * 0.5, Math.max(2.35, Math.min(A[1], B[1]) - 0.35), (A[2] + B[2]) * 0.5];
        s.seg(A, mid, 0.036, 'dark');
        s.seg(mid, B, 0.036, 'dark');
      });
    }
  });

  // ------------------------------------------------------------- props (one tile each)
  // helpers in slot space: x across the tile, z toward the wall (z = T is the wall)
  const tall = (s, h) => (s.attr.cut ? Math.min(h, 1.2) : h);

  // ---- physics props: body() emits a dynamic object instead of static geometry.
  // A slot furnished only with bodies is marked free so it stays walkable once
  // they're pushed away or smashed.
  const freeTile = (s) => {
    if (!s.em.freeTiles) return;
    const c = s.center();
    s.em.freeTiles.push([Math.floor(c[0] / T), Math.floor(c[2] / T)]);
  };
  // n non-overlapping footprints of size w x d inside the tile (best effort)
  const scatter = (s, n, w, d, margin) => {
    const out = [];
    margin = margin === undefined ? 0.2 : margin;
    for (let k = 0; k < n * 6 && out.length < n; k++) {
      const x = s.rand(margin, T - w - margin), z = s.rand(margin, T - d - margin);
      if (out.every(([a, b]) => Math.abs(a - x) > (w + 0.08) || Math.abs(b - z) > (d + 0.08))) out.push([x, z]);
    }
    return out;
  };
  G.rule('Barrels', (s) => {
    freeTile(s);
    for (const [x, z] of scatter(s, s.randi(2, 4), 0.8, 0.8)) {
      const k = s.choose([[5, 'barrel'], [3, 'toxic'], [1, 'explosive']]);
      s.at(x, 0, z, 0.8, k === 'explosive' ? 1.0 : 1.1, 0.8).body(k, { color: k === 'barrel' ? s.choose(['#6a4a2a', '#5a5a5e', '#7a6a2a']) : undefined });
    }
  });
  G.rule('PipeRun', (s) => {
    const h = tall(s, WALL);
    s.at(0.4, 0, T - 0.6, 0.45, h, 0.45).cyl('metal', { color: '#4a5048' });
    s.at(1.3, 0, T - 0.5, 0.3, h, 0.3).cyl('metal', { color: '#3e423c' });
    s.at(0.2, 0.9, T - 0.65, 2.6, 0.5, 0.5).cyl('metal', { axis: 'x', color: '#525a50' });
    s.at(2.2, 0.75, T - 0.8, 0.8, 0.8, 0.12).cyl('metal', { axis: 'z', color: '#8a2a1a' }); // valve wheel
    if (!s.attr.cut) s.socket('pipe_port', [0.62, Math.min(h - 0.4, 3.2), T - 0.4]);
  });
  G.rule('Valve', (s) => {
    s.at(0.6, 0, T - 0.5, 1.8, tall(s, 2.2), 0.4).box('metal', { color: '#40463e' });
    s.at(1.1, 1.0, T - 0.75, 0.8, 0.8, 0.12).cyl('metal', { axis: 'z', color: '#9a2a1a' });
    s.at(0.8, 0.3, T - 0.52, 0.12, 0.12, 0.04).neon('#7aff3a', { emit: 3 });
  });
  G.rule('Pump', (s) => {
    s.at(0.4, 0, 0.8, 2.2, 0.4, 1.6).box('metal', { color: '#3a3e3a' });
    s.at(0.6, 0.4, 1.0, 1.8, 0.9, 0.9).cyl('metal', { axis: 'x', color: '#4a6a4a' });
    s.at(1.3, 0.4, 1.9, 0.4, tall(s, 3.2), 0.4).cyl('metal', { color: '#3e443e' });
    s.at(0.5, 0.45, 0.95, 0.1, 0.1, 0.1).neon('#ff3a1a', { emit: 3 });
    if (!s.attr.cut) s.socket('pipe_port', [1.5, Math.min(tall(s, 3.2), 3.1), 2.1]);
  });
  G.rule('SludgeVat', (s) => {
    s.at(0.15, 0, 0.15, 2.7, 1.0, 2.7).cyl('metal', { color: '#3a403a', pattern: 'rust' });
    s.at(0.05, 0.95, 0.05, 2.9, 0.12, 2.9).cyl('metal', { color: '#2a2e2a' });
    s.at(0.35, 1.0, 0.35, 2.3, 0.04, 2.3).cyl('neon', { color: '#6aff2a', emit: 2.2 });
    s.light('#6aff2a', 9, 1.2, [T / 2, 1.8, T / 2]);
    s.socket('pipe_port', [T / 2, 1.05, T / 2]);
  });
  G.rule('SluiceGate', (s) => {
    const h = tall(s, 3.3);
    // Heavy twin guide rails & raised iron sluice plate against wall
    s.at(0.32, 0, T - 0.62, 0.24, h, 0.48).box('metal', { color: '#2f352f', pattern: 'rust' });
    s.at(T - 0.56, 0, T - 0.62, 0.24, h, 0.48).box('metal', { color: '#2f352f', pattern: 'rust' });
    s.at(0.56, 0.12, T - 0.46, T - 1.12, Math.min(h - 0.3, 2.2), 0.2).box('metal', { color: '#3d453d', pattern: 'corrugated' });
    s.at(0.45, 0.02, T - 0.78, T - 0.9, 0.08, 0.32).neon(neonOf(s, 0), { emit: 2.0 });
    if (!s.attr.cut) {
      s.at(0.28, h - 0.24, T - 0.66, T - 0.56, 0.24, 0.54).box('metal', { color: '#252a25' });
      s.at(1.38, 2.1, T - 0.58, 0.24, h - 2.1, 0.24).cyl('metal', { color: '#565c54' }); // worm gear screw
    }
    s.at(1.1, s.attr.cut ? 0.35 : 1.15, T - 0.72, 0.8, 0.8, 0.12).cyl('metal', { axis: 'z', color: '#8f2c1c' }); // handwheel
  });
  G.rule('PipeManifold', (s) => {
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.0 : T / 2;
    const h = tall(s, 3.0);
    // Skid base + vertical collector drum + 3 flanged distribution pipes
    s.at(0.35, 0, cz - 0.65, 2.3, 0.26, 1.3).box('metal', { color: '#2d332e', pattern: 'panels' });
    s.at(0.5, 0.26, cz - 0.4, 0.75, Math.min(h, 2.4), 0.75).cyl('metal', { color: '#465046', pattern: 'rust' });
    for (let i = 0; i < 3; i++) {
      const py = 0.52 + i * 0.55;
      if (py + 0.26 > h) break;
      s.at(1.1, py, cz - 0.16, 1.45, 0.24, 0.24).cyl('metal', { axis: 'x', color: i % 2 ? '#545c52' : '#3d453d' });
      s.at(1.75, py - 0.04, cz - 0.2, 0.1, 0.32, 0.32).cyl('metal', { axis: 'x', color: '#262b26' });
    }
    s.at(2.15, 0.26, cz - 0.25, 0.38, Math.min(h, 2.2), 0.38).cyl('metal', { color: '#3b423b' });
    s.at(0.78, 0.9, cz - 0.44, 0.16, 0.16, 0.06).neon(neonOf(s, 0), { emit: 2.6 });
  });
  G.rule('DrainGrate', (s) => {
    // Raised storm-drain catch basin with heavy iron bars over dimly glowing green sump
    s.at(0.2, 0, 0.2, 2.6, 0.24, 2.6).box('metal', { color: '#2d332e', pattern: 'rust' });
    s.at(0.38, 0.18, 0.38, 2.24, 0.08, 2.24).box('dark');
    s.at(0.52, 0.2, 0.52, 1.96, 0.05, 1.96).neon('#39ff8a', { emit: 1.5 });
    for (let i = 0; i < 6; i++) s.at(0.45 + i * 0.4, 0.24, 0.36, 0.12, 0.08, 2.28).box('metal', { color: '#444b43', pattern: 'rust' });
    s.at(0.24, 0.24, 0.24, 2.52, 0.04, 0.1).box('metal', { pattern: 'hazard' });
    s.at(2.2, 0.24, 2.2, 0.36, tall(s, 1.4), 0.36).cyl('metal', { color: '#485048' });
    s.light('#39ff8a', 6.5, 0.7, [T / 2, 0.9, T / 2]);
  });

  G.rule('Stall', (s) => {
    const L = s.attr.theme;
    const col = neonOf(s);
    s.at(0.2, 0, 1.2, T - 0.4, 1.0, 1.0).box('metal', { color: s.choose(['#5a3a2a', '#3a2a2a', '#2a3a4a']) });
    s.at(0.15, 1.0, 1.15, T - 0.3, 0.08, 1.1).box('metal', { color: '#2a2420' });
    s.at(0.4, 1.08, 1.4, 0.5, 0.3, 0.4).box('neon', { color: col, emit: 1.2 }); // wares
    if (!s.attr.cut) {
      s.at(0.2, 0, T - 0.4, T - 0.4, 2.8, 0.2).box('metal', { color: '#2a2224' });
      s.at(0, 2.6, 0.6, T, 0.1, T - 0.6).box('metal', { color: s.choose(['#8a2a3a', '#2a6a6a', '#8a6a2a']), pattern: 'corrugated' });
      s.at(0, 2.56, 0.58, T, 0.05, 0.06).neon(col, { emit: 3 });
      s.at(0.5, 3.0, T - 0.55, T - 1.0, 0.7, 0.12).box('sign', { color: col, emit: 2.4 });
    }
    s.at(1.3, s.attr.cut ? 1.4 : 2.1, 1.3, 0.35, 0.35, 0.35).sphere('neon', { color: L.light, emit: 3 });
    s.light(L.light, 6, 0.8, [T / 2, 2.0, 1.4]);
  });
  G.rule('Crates', (s) => {
    freeTile(s);
    for (const [x, z] of scatter(s, s.randi(2, 3), 1.0, 1.0)) {
      const metal = s.chance(0.35);
      const w = s.rand(0.8, 1.0);
      s.at(x, 0, z, w, 0.85, w).body(metal ? 'metalcrate' : 'crate', { color: metal ? s.choose(['#3a4a5a', '#4a4a4a', '#5a3a32']) : s.choose(['#7a5a36', '#6a4e30', '#856440']) });
      // sometimes a smaller crate stacked on top
      if (s.chance(0.4)) s.at(x + 0.1, 0.86, z + 0.1, w - 0.2, 0.65, w - 0.2).body('crate', { color: '#7a5a36' });
    }
  });
  G.rule('Lanterns', (s) => {
    const n = s.randi(1, 3);
    for (let i = 0; i < n; i++) {
      const x = 0.6 + i * 0.9, z = s.rand(0.8, 2.2), h = s.attr.cut ? 1.1 : s.rand(1.8, 2.8);
      s.seg([x, 0, z], [x, h, z], 0.04, 'dark');
      s.at(x - 0.22, h, z - 0.22, 0.44, 0.44, 0.44).sphere('neon', { color: neonOf(s), emit: 3 });
    }
    s.light(s.attr.theme.light, 6, 0.7, [T / 2, 2.2, T / 2]);
  });
  G.rule('NoodleBar', (s) => {
    const L = s.attr.theme;
    for (const [x, z, w, d] of [[0.2, 0.2, 2.6, 0.6], [0.2, 2.2, 2.6, 0.6], [0.2, 0.8, 0.6, 1.4]]) {
      s.at(x, 0, z, w, 1.0, d).box('metal', { color: '#4a2a2a' });
      s.at(x - 0.05, 1.0, z - 0.05, w + 0.1, 0.06, d + 0.1).box('metal', { color: '#2a1e1e' });
    }
    s.at(1.3, 1.0, 1.1, 0.8, 0.6, 0.8).cyl('metal', { color: '#6a6a6e' });
    s.at(1.35, 1.6, 1.15, 0.7, 0.04, 0.7).cyl('neon', { color: '#ffd0a0', emit: 2 });
    const nc = neonOf(s);
    for (const [x, z, w, d] of [[0.1, 0.1, 2.8, 0.06], [0.1, 2.84, 2.8, 0.06], [0.1, 0.1, 0.06, 2.8], [2.84, 0.1, 0.06, 2.8]]) s.at(x, 2.9, z, w, 0.06, d).neon(nc, { emit: 2.5 });
    for (const [x, y, z] of [[0, 0, 0], [T - 0.1, 0, 0], [0, 0, T - 0.1], [T - 0.1, 0, T - 0.1]]) s.at(x, y, z, 0.1, 2.9, 0.1).box('metal', { color: '#2a2224' });
    s.light(L.light, 9, 1.2, [T / 2, 2.4, T / 2]);
  });
  G.rule('FoodCart', (s) => {
    const L = s.attr.theme;
    const bodyCol = s.choose(['#7a2c24', '#2a4e5a', '#7a5824']);
    // Wheeled street-food cart with sizzling grill, broth pot & striped canopy
    s.at(0.45, 0, 0.65, 0.32, 0.42, 0.14).cyl('metal', { axis: 'z', color: '#221e1c' });
    s.at(2.2, 0, 0.65, 0.32, 0.42, 0.14).cyl('metal', { axis: 'z', color: '#221e1c' });
    s.at(0.45, 0, 2.2, 0.32, 0.42, 0.14).cyl('metal', { axis: 'z', color: '#221e1c' });
    s.at(2.2, 0, 2.2, 0.32, 0.42, 0.14).cyl('metal', { axis: 'z', color: '#221e1c' });
    s.at(0.38, 0.36, 0.72, 2.24, 0.74, 1.56).box('metal', { color: bodyCol, pattern: 'corrugated' });
    s.at(0.32, 1.1, 0.66, 2.36, 0.08, 1.68).box('metal', { color: '#3a3634' });
    s.at(0.65, 1.18, 1.05, 0.72, 0.42, 0.72).cyl('metal', { color: '#707278' }); // broth pot
    s.at(1.58, 1.18, 1.02, 0.78, 0.1, 0.86).neon('#ff7a2a', { emit: 2.2 }); // glowing grill coals
    if (!s.attr.cut) {
      for (const [px, pz] of [[0.42, 0.76], [2.48, 0.76], [0.42, 2.16], [2.48, 2.16]]) {
        s.at(px, 1.1, pz, 0.08, 1.65, 0.08).box('metal', { color: '#2b2422' });
      }
      s.at(0.22, 2.75, 0.56, 2.56, 0.14, 1.88).box('metal', { color: s.choose(['#9a2e36', '#2a6a66', '#9a6e28']), pattern: 'corrugated' });
      s.at(0.65, 2.32, 0.64, 0.28, 0.34, 0.28).sphere('neon', { color: L.light, emit: 3.0 });
      s.at(2.05, 2.32, 0.64, 0.28, 0.34, 0.28).sphere('neon', { color: neonOf(s, 2), emit: 3.0 });
    }
    s.light(L.light, 7, 0.9, [T / 2, 2.0, T / 2]);
  });
  G.rule('ShopShutter', (s) => {
    const h = tall(s, 3.0);
    // Shuttered storefront with overhead roller box, corrugated roll-up door & painted sign
    s.at(0.24, 0, T - 0.55, 0.2, h, 0.4).box('metal', { color: '#2a2224' });
    s.at(T - 0.44, 0, T - 0.55, 0.2, h, 0.4).box('metal', { color: '#2a2224' });
    s.at(0.44, 0, T - 0.42, T - 0.88, Math.min(h - 0.2, 2.45), 0.16).box('metal', { color: s.choose(['#4e4c50', '#5a463c', '#3c4a52']), pattern: 'corrugated' });
    if (!s.attr.cut) {
      s.at(0.2, 2.45, T - 0.66, T - 0.4, 0.46, 0.52).box('metal', { color: '#2d2628' });
      s.at(0.5, 2.98, T - 0.58, T - 1.0, 0.58, 0.12).box('sign', { color: neonOf(s), emit: 2.3 });
    }
    s.at(0.55, 0, T - 1.15, 0.62, 0.48, 0.55).box('metal', { color: '#6b4f32' }); // delivery crate outside shutter
  });
  G.rule('AwningBooth', (s) => {
    const L = s.attr.theme;
    const col = neonOf(s);
    // Compact merchant booth with display counter, slim poles & slanted corrugated awning
    s.at(0.28, 0, T - 1.45, T - 0.56, 0.95, 1.1).box('metal', { color: s.choose(['#52342c', '#323a4a', '#4a3a2a']) });
    s.at(0.22, 0.95, T - 1.5, T - 0.44, 0.08, 1.2).box('metal', { color: '#282220' });
    s.at(0.55, 1.03, T - 1.25, 0.6, 0.34, 0.5).box('metal', { color: '#7a5a38' });
    s.at(1.65, 1.03, T - 1.25, 0.55, 0.28, 0.45).box('neon', { color: col, emit: 1.3 });
    if (!s.attr.cut) {
      s.at(0.32, 0.95, T - 1.42, 0.08, 1.65, 0.08).box('metal', { color: '#2c2628' });
      s.at(T - 0.4, 0.95, T - 1.42, 0.08, 1.65, 0.08).box('metal', { color: '#2c2628' });
      const awn = s.choose(['#8f2e3a', '#2e6868', '#8c6828']);
      s.at(0.14, 2.68, T - 1.0, T - 0.28, 0.1, 0.92).box('metal', { color: awn, pattern: 'corrugated' });
      s.at(0.14, 2.54, T - 1.68, T - 0.28, 0.1, 0.72).box('metal', { color: awn, pattern: 'corrugated' });
      s.at(0.16, 2.5, T - 1.72, T - 0.32, 0.05, 0.06).neon(col, { emit: 2.5 });
      s.at(T / 2 - 0.16, 2.12, T - 1.48, 0.32, 0.36, 0.32).sphere('neon', { color: L.light, emit: 3.0 });
    }
    s.light(L.light, 6, 0.7, [T / 2, 2.0, T - 1.5]);
  });
  G.rule('StackCrateRack', (s) => {
    const wallSlot = s.attr.slot === 'wall';
    const z0 = wallSlot ? T - 1.15 : 0.95;
    const h = tall(s, 2.55);
    // Steel warehouse shelving frame stacked with timber & metal crates
    for (const [px, pz] of [[0.25, z0], [T - 0.35, z0], [0.25, z0 + 0.95], [T - 0.35, z0 + 0.95]]) {
      s.at(px, 0, pz, 0.1, h, 0.1).box('metal', { color: '#383436' });
    }
    s.at(0.25, 0.9, z0, T - 0.5, 0.06, 1.05).box('metal', { color: '#423e40' });
    s.at(0.42, 0.04, z0 + 0.1, 0.95, 0.82, 0.85).box('metal', { color: '#785834' });
    s.at(1.52, 0.04, z0 + 0.1, 1.02, 0.76, 0.85).box('metal', { color: '#3f4c58', pattern: 'corrugated' });
    if (h > 1.8) {
      s.at(0.25, 1.85, z0, T - 0.5, 0.06, 1.05).box('metal', { color: '#423e40' });
      s.at(0.5, 0.96, z0 + 0.14, 0.88, 0.78, 0.78).box('metal', { color: '#6a4c2e' });
      s.at(1.55, 0.96, z0 + 0.14, 0.85, 0.72, 0.78).box('metal', { color: '#82623c' });
    }
  });

  G.rule('ServerRack', (s) => {
    const L = s.attr.theme;
    const h = tall(s, 2.7);
    const wallSlot = s.attr.slot === 'wall';
    const z0 = wallSlot ? T - 1.1 : 1.0;
    s.at(0.15, 0, z0, T - 0.3, h, 1.0).box('metal', { color: '#12161e' });
    // the faces with blinking status lights: front for wall racks, both for aisles
    s.at(0.3, 0.2, z0 - 0.03, T - 0.6, h - 0.4, 0.04).box('glass', { color: '#0a1830', win: 0.35, lit: 0.55 });
    if (!wallSlot) s.at(0.3, 0.2, z0 + 1.0, T - 0.6, h - 0.4, 0.04).box('glass', { color: '#0a1830', win: 0.35, lit: 0.55 });
    s.at(0.15, h, z0, T - 0.3, 0.05, 1.0).neon(neonOf(s, 0), { emit: 1.5 });
    if (s.chance(0.3)) s.light(L.light, 5, 0.4, [T / 2, 1.5, z0 - 0.5]);
  });
  G.rule('Terminal', (s) => {
    // Sleek glowing telemetry terminal (clean screen without extra floating holo clutter)
    s.at(0.5, 0, T - 1.2, 2.0, 0.9, 0.9).box('metal', { color: '#161b26', pattern: 'panels' });
    s.at(0.56, 0.88, T - 1.28, 1.88, 0.08, 0.42).box('metal', { color: '#222a3a' });
    s.at(0.62, 0.9, T - 0.62, 1.76, 1.15, 0.14).box('metal', { color: '#10141d' });
    s.at(0.7, 0.98, T - 0.65, 1.6, 0.98, 0.08).box('screen', { color: neonOf(s, 0), emit: 1.9 });
    s.at(0.65, 0.76, T - 1.24, 1.7, 0.04, 0.04).neon(neonOf(s, 0), { emit: 2.2 });
    s.light(neonOf(s, 0), 5, 0.8, [T / 2, 1.5, T - 1.6]);
  });
  G.rule('CableTray', (s) => {
    const h = tall(s, 3.6);
    s.at(0.2, h - 0.3, T - 0.7, T - 0.4, 0.12, 0.6).box('metal', { color: '#2a2e38' });
    if (h > 2) s.at(0.2, h - 1.3, T - 0.7, T - 0.4, 0.12, 0.6).box('metal', { color: '#2a2e38' });
    s.at(1.2, 0, T - 0.55, 0.5, h - 0.2, 0.4).box('dark');
    s.seg([0.6, h - 0.25, T - 0.4], [1.3, 0.2, T - 0.9], 0.06, 'dark');
  });
  G.rule('CoolingCore', (s) => {
    const L = s.attr.theme;
    const h = tall(s, 3.4);
    s.at(0.4, 0, 0.4, 2.2, 0.32, 2.2).cyl('metal', { color: '#181f2e', pattern: 'circuit' });
    s.at(0.7, 0.32, 0.7, 1.6, h, 1.6).cyl('glass', { color: '#0a2a40', win: 0.6, lit: 0.85 });
    for (let i = 0; i < 3; i++) s.at(0.6, 0.8 + i * 0.95, 0.6, 1.8, 0.08, 1.8).cyl('neon', { color: neonOf(s, i), emit: 2.5 });
    if (!s.attr.cut) {
      // Machined cryogenic crown cap & cooling fins (crisp hardware, no holo spam)
      s.at(0.55, 0.32 + h, 0.55, 1.9, 0.32, 1.9).cyl('metal', { color: '#1a2234', pattern: 'panels' });
      s.at(0.95, 0.64 + h, 0.95, 1.1, 0.42, 1.1).cyl('metal', { color: '#121826' });
      s.at(0.9, 0.66 + h, 0.9, 1.2, 0.06, 1.2).cyl('neon', { color: neonOf(s, 0), emit: 2.6 });
    }
    s.light(L.accent, 12, 1.4, [T / 2, 2.4, T / 2]);
  });
  G.rule('MainframeMonolith', (s) => {
    const wallSlot = s.attr.slot === 'wall';
    const z0 = wallSlot ? T - 1.2 : 0.9;
    const h = tall(s, 3.4);
    const nc = neonOf(s, 0);
    // Stepped obsidian circuit monolith with vertical fiber busbars & recessed blade face
    s.at(0.35, 0, z0 - 0.08, 2.3, 0.28, 1.16).box('metal', { color: '#10141e' });
    s.at(0.45, 0.28, z0, 2.1, h - 0.28, 1.0).box('metal', { color: '#171e2d', pattern: 'circuit' });
    s.at(0.75, 0.48, z0 - 0.04, 1.5, h - 0.88, 0.06).box('glass', { color: '#0a1c34', win: 0.4, lit: 0.65 });
    s.at(0.52, 0.36, z0 - 0.05, 0.07, h - 0.56, 0.06).neon(nc, { emit: 2.2 });
    s.at(2.41, 0.36, z0 - 0.05, 0.07, h - 0.56, 0.06).neon(nc, { emit: 2.2 });
    if (!s.attr.cut) s.at(0.38, h, z0 - 0.06, 2.24, 0.16, 1.12).box('metal', { color: '#101520' });
  });
  G.rule('CryptoPillar', (s) => {
    const h = tall(s, 3.5);
    const nc = neonOf(s, 0);
    // Free-standing armored cryptographic core column with inlaid vertical fiber slits
    s.at(0.7, 0, 0.7, 1.6, 0.28, 1.6).box('metal', { color: '#111622' });
    s.at(0.76, 0.28, 0.76, 1.48, 0.05, 1.48).neon(nc, { emit: 2.0 });
    s.at(0.92, 0.33, 0.92, 1.16, h - 0.55, 1.16).box('metal', { color: '#1a2234', pattern: 'circuit' });
    s.at(1.46, 0.55, 0.88, 0.08, h - 0.95, 1.24).neon(nc, { emit: 2.2 });
    s.at(0.88, 0.55, 1.46, 1.24, h - 0.95, 0.08).neon(neonOf(s, 1), { emit: 2.0 });
    if (!s.attr.cut) s.at(0.78, h - 0.22, 0.78, 1.44, 0.26, 1.44).box('metal', { color: '#121826', pattern: 'panels' });
    s.light(nc, 7, 0.7, [T / 2, 1.8, T / 2]);
  });
  G.rule('DataBridge', (s) => {
    const h = tall(s, 3.3);
    const nc = neonOf(s, 0);
    // Overhead server cable bridge on twin slim edge stanchions
    s.at(0.18, 0, 1.22, 0.32, h, 0.56).box('metal', { color: '#182030', pattern: 'panels' });
    s.at(T - 0.5, 0, 1.22, 0.32, h, 0.56).box('metal', { color: '#182030', pattern: 'panels' });
    s.at(0.24, 0.2, 1.18, 0.06, h - 0.4, 0.06).neon(nc, { emit: 1.9 });
    s.at(T - 0.3, 0.2, 1.18, 0.06, h - 0.4, 0.06).neon(nc, { emit: 1.9 });
    if (!s.attr.cut) {
      s.at(0.14, h - 0.32, 1.08, T - 0.28, 0.24, 0.84).box('metal', { color: '#121824', pattern: 'circuit' });
      s.at(0.2, h - 0.08, 1.24, T - 0.4, 0.14, 0.52).box('dark');
      s.at(0.2, h - 0.38, 1.44, T - 0.4, 0.06, 0.12).neon(nc, { emit: 2.4 });
    }
  });

  G.rule('Drums', (s) => {
    freeTile(s);
    for (const [x, z] of scatter(s, s.randi(2, 4), 0.85, 0.85)) {
      s.at(x, 0, z, 0.85, 1.15, 0.85).body(s.chance(0.45) ? 'explosive' : 'barrel', { color: '#7a4a1a' });
    }
  });

  // ---- clutter: breakables scattered along room walls. Scope: one floor tile
  // [T, WALL, T], local +z toward the wall. build.js decides which tiles.
  G.rule('Clutter', (s) => themed('Clutter', s));
  // n footprints in a row along the wall (local +z), not overlapping
  const along = (s, n, w, d) => {
    const out = [];
    for (let k = 0; k < n * 6 && out.length < n; k++) {
      const x = s.rand(0.2, T - w - 0.2);
      if (out.every(([a]) => Math.abs(a - x) > w + 0.1)) out.push([x, T - d - 0.25 - s.rand(0, 0.35)]);
    }
    return out;
  };
  G.rule('Clutter_default', (s) => {
    for (const [x, z] of along(s, s.randi(1, 2), 0.8, 0.8)) s.at(x, 0, z, 0.8, 0.8, 0.8).body('crate', { color: '#6a5034' });
  });
  G.rule('Clutter_drains', (s) => {
    const pick = s.choose([[4, 'barrel'], [3, 'toxic'], [2, 'crate'], [1, 'explosive']]);
    for (const [x, z] of along(s, s.randi(1, 3), 0.8, 0.8)) {
      if (pick === 'crate') s.at(x, 0, z, 0.8, 0.75, 0.8).body('crate', { color: '#5a4a34' });
      else s.at(x, 0, z, 0.75, 1.05, 0.75).body(pick, { color: '#5a5a4e' });
    }
  });
  G.rule('Clutter_market', (s) => {
    const pick = s.choose([[4, 'crate'], [3, 'urn'], [2, 'lantern'], [2, 'cart']]);
    if (pick === 'cart') { s.at(0.4, 0, T - 1.5, 2.0, 1.0, 1.1).body('cart', { color: s.choose(['#7a3a2a', '#3a5a6a', '#7a6a2a']) }); return; }
    for (const [x, z] of along(s, s.randi(1, 3), 0.7, 0.7)) {
      if (pick === 'crate') s.at(x, 0, z, 0.7, 0.6, 0.7).body('crate', { color: s.choose(['#8a6a40', '#7a5a36']) });
      else if (pick === 'urn') s.at(x + 0.1, 0, z + 0.1, 0.55, 0.8, 0.55).body('urn', { color: s.choose(['#9a5a3a', '#3a6a7a', '#a08060']) });
      else s.at(x + 0.15, 0, z + 0.15, 0.45, 0.7, 0.45).body('lantern', { color: s.choose(s.attr.theme.neon) });
    }
  });
  G.rule('Clutter_vault', (s) => {
    const pick = s.choose([[3, 'terminal'], [3, 'glass'], [2, 'metalcrate']]);
    if (pick === 'terminal') { s.at(0.7, 0, T - 1.1, 1.0, 1.3, 0.7).body('terminal', { color: s.attr.theme.neon[0] }); return; }
    if (pick === 'glass') { s.at(0.6, 0, T - 1.3, 1.2, 1.4, 0.9).body('vitrine', { color: s.attr.theme.neon[0] }); return; }
    for (const [x, z] of along(s, s.randi(1, 2), 0.9, 0.9)) s.at(x, 0, z, 0.9, 0.8, 0.9).body('metalcrate', { color: '#2a3442' });
  });
  G.rule('Clutter_foundry', (s) => {
    const pick = s.choose([[3, 'explosive'], [3, 'barrel'], [2, 'metalcrate']]);
    for (const [x, z] of along(s, s.randi(1, 3), 0.75, 0.75)) {
      if (pick === 'metalcrate') s.at(x, 0, z, 0.9, 0.8, 0.9).body('metalcrate', { color: s.choose(['#5a4a32', '#4a4a4a']) });
      else s.at(x, 0, z, 0.7, pick === 'explosive' ? 1.0 : 1.1, 0.7).body(pick, { color: '#6a4a2a' });
    }
  });
  G.rule('Clutter_arcology', (s) => {
    const pick = s.choose([[3, 'vitrine'], [3, 'urn'], [2, 'pane']]);
    if (pick === 'pane') { s.at(0.3, 0, T - 0.55, 2.4, 1.9, 0.12).body('pane', { color: '#9adfe0' }); return; }
    if (pick === 'vitrine') { s.at(0.8, 0, T - 1.2, 1.0, 1.3, 0.8).body('vitrine', { color: s.attr.theme.neon[0] }); return; }
    for (const [x, z] of along(s, s.randi(1, 2), 0.7, 0.7)) s.at(x, 0, z, 0.7, 0.9, 0.7).body('urn', { color: s.choose(['#e8e4dc', '#c8c0b0', '#6a8a7a']) });
  });
  G.rule('Clutter_chapel', (s) => {
    const pick = s.choose([[4, 'urn'], [3, 'candles'], [1, 'crate']]);
    for (const [x, z] of along(s, s.randi(1, 3), 0.6, 0.6)) {
      if (pick === 'candles') s.at(x, 0, z, 0.5, 1.3, 0.5).body('candles', { color: '#ffb060' });
      else if (pick === 'urn') s.at(x, 0, z, 0.6, 0.85, 0.6).body('urn', { color: s.choose(['#5a3a5a', '#8a7a5a', '#3a2a3a']) });
      else s.at(x, 0, z, 0.6, 0.55, 0.6).body('crate', { color: '#4a3424' });
    }
  });
  G.rule('Clutter_slums', (s) => {
    const pick = s.choose([[4, 'barrel'], [3, 'crate'], [2, 'explosive'], [2, 'terminal'], [2, 'toxic']]);
    if (pick === 'terminal') { s.at(0.7, 0, T - 1.1, 0.95, 1.2, 0.7).body('terminal', { color: s.choose(['#a8ff1a', '#ff3b6b', '#05d9e8']) }); return; }
    for (const [x, z] of along(s, s.randi(1, 3), 0.75, 0.75)) {
      if (pick === 'crate') s.at(x, 0, z, 0.75, 0.65, 0.75).body('crate', { color: s.choose(['#5a4430', '#44483a', '#4a342c']) });
      else s.at(x, 0, z, 0.72, pick === 'explosive' ? 1.0 : 1.05, 0.72).body(pick, { color: s.choose(['#524034', '#3c483c', '#5a362c']) });
    }
  });
  G.rule('Clutter_refinery', (s) => {
    const pick = s.choose([[4, 'explosive'], [4, 'barrel'], [2, 'metalcrate'], [2, 'toxic'], [1, 'terminal']]);
    if (pick === 'terminal') { s.at(0.7, 0, T - 1.1, 0.95, 1.25, 0.7).body('terminal', { color: '#05d9e8' }); return; }
    for (const [x, z] of along(s, s.randi(1, 3), 0.75, 0.75)) {
      if (pick === 'metalcrate') s.at(x, 0, z, 0.9, 0.8, 0.9).body('metalcrate', { color: '#464c54' });
      else s.at(x, 0, z, 0.72, pick === 'explosive' ? 1.05 : 1.1, 0.72).body(pick, { color: s.choose(['#6b4a34', '#4e5862', '#7a3c24']) });
    }
  });

  // ---- REFINERY & ELECTRICAL GRID PROPS (pipes, HV switchgear, transformers, vessels, arc pylons, cracker core)
  G.rule('WallPipeRack', (s) => {
    const h = tall(s, 3.2);
    s.at(0.15, 0, T - 0.95, T - 0.3, 0.24, 0.85).box('metal', { pattern: 'hazard' });
    // Twin vertical steel frames + 3 horizontal smooth-blended pressure pipes
    s.at(0.25, 0.24, T - 0.78, 0.16, h - 0.24, 0.65).box('metal', { color: '#343a42', pattern: 'panels' });
    s.at(T - 0.41, 0.24, T - 0.78, 0.16, h - 0.24, 0.65).box('metal', { color: '#343a42', pattern: 'panels' });
    s.at(0.05, 0.85, T - 0.72, T - 0.1, 0.36, 0.36).cyl('metal', { axis: 'x', color: '#6b4f40', pattern: 'rust', k: 0.08 });
    s.at(0.05, 1.55, T - 0.68, T - 0.1, 0.28, 0.28).cyl('metal', { axis: 'x', color: '#505b66', pattern: 'ribbed', k: 0.08 });
    if (!s.attr.cut) {
      s.at(0.05, 2.35, T - 0.66, T - 0.1, 0.32, 0.32).cyl('metal', { axis: 'x', color: '#6b4f40', pattern: 'rust', k: 0.08 });
      s.at(T * 0.5 - 0.22, 0.85, T - 0.72, 0.44, 1.85, 0.44).cyl('metal', { color: '#3a424c', pattern: 'panels', k: 0.08 });
      s.at(T * 0.5 - 0.14, 1.88, T - 0.88, 0.28, 0.18, 0.12).neon('#ff8a14', { emit: 3.4 });
    }
    s.socket('pipe_port', [T * 0.5, Math.min(h, 2.75), T - 0.52], 0, ['pipe_port']);
    s.light('#ff8a14', 8, 0.75, [T * 0.5, 1.9, T - 1.1]);
  });

  G.rule('HVSwitchgear', (s) => {
    const h = tall(s, 2.5);
    s.at(0.25, 0, T - 1.25, T - 0.5, 0.22, 1.15).box('metal', { pattern: 'hazard' });
    s.at(0.35, 0.22, T - 1.18, T - 0.7, h - 0.22, 1.02).box('metal', { color: '#22303c', pattern: 'circuit', emit: 0.6, round: 0.04 });
    s.at(0.8, 1.15, T - 1.22, 1.4, 0.55, 0.06).box('screen', { color: '#05d9e8', emit: 2.8 });
    if (!s.attr.cut) {
      for (const ox of [0.75, 1.5, 2.25]) {
        s.at(ox - 0.14, h, T - 0.82, 0.28, 0.68, 0.28).cyl('metal', { color: '#7a8a98', pattern: 'ceramic', k: 0.05 });
        s.at(ox - 0.1, h + 0.66, T - 0.78, 0.2, 0.2, 0.2).sphere('neon', { color: '#05d9e8', emit: 4.0 });
      }
      s.seg([0.75, h + 0.76, T - 0.68], [2.25, h + 0.76, T - 0.68], 0.05, 'metal', { color: '#8a98a8' });
    }
    s.socket('power_line', [T * 0.5, Math.min(WALL - 0.6, h + 0.78), T - 0.68], 0, ['power_line']);
    s.socket('cable_port', [T * 0.5, Math.min(h, 2.2), T - 0.68], 0, ['cable_port']);
    s.light('#05d9e8', 9, 0.9, [T * 0.5, h + 0.5, T - 1.2]);
  });

  G.rule('PressureManifold', (s) => {
    const h = tall(s, 3.0);
    s.at(0.45, 0, T - 1.35, 2.1, 0.2, 1.2).box('metal', { pattern: 'hazard' });
    s.at(0.85, 0.2, T - 1.15, 1.3, h - 0.55, 1.0).cyl('metal', { color: '#644d40', pattern: 'rust', k: 0.12 });
    if (!s.attr.cut) {
      s.at(0.88, h - 0.72, T - 1.12, 1.24, 0.82, 0.94).sphere('metal', { color: '#505a64', pattern: 'panels', k: 0.14 });
      s.at(1.22, 1.35, T - 1.22, 0.56, 0.28, 0.12).neon('#ffd02a', { emit: 3.2 });
      s.seg([0.65, 0.5, T - 0.65], [0.65, h, T - 0.65], 0.12, 'metal', { color: '#58626e', pattern: 'ribbed', k: 0.06 });
    }
    s.socket('pipe_port', [1.5, Math.min(WALL - 0.6, h + 0.1), T - 0.65], 0, ['pipe_port']);
    s.light('#ffd02a', 7.5, 0.7, [1.5, 1.6, T - 1.3]);
  });

  G.rule('CableBusTray', (s) => {
    const h = tall(s, 3.3);
    s.at(0.4, 0, T - 0.55, 2.2, h, 0.45).box('metal', { color: '#2b3038', pattern: 'corrugated' });
    for (let i = 0; i < 4; i++) {
      const ox = 0.65 + i * 0.55;
      s.seg([ox, 0.1, T - 0.62], [ox, h, T - 0.62], 0.08, 'dark');
    }
    s.at(0.75, 1.25, T - 0.82, 1.5, 0.75, 0.35).box('metal', { color: '#283440', pattern: 'circuit', emit: 0.5 });
    s.at(0.95, 1.55, T - 0.86, 1.1, 0.08, 0.06).neon('#05d9e8', { emit: 3.2 });
    s.socket('cable_port', [1.5, Math.min(h, 2.85), T - 0.62], 0, ['cable_port']);
    s.socket('power_line', [1.5, Math.min(h, 3.05), T - 0.62], 0, ['power_line']);
  });

  G.rule('RefineryVessel', (s) => {
    const h = tall(s, 2.8);
    s.at(0.3, 0, 0.3, 2.4, 0.22, 2.4).box('metal', { pattern: 'hazard' });
    // Welded spherical pressure vessel on tripod legs + top riser pipe
    s.at(0.55, 0.55, 0.55, 1.9, Math.min(1.9, h - 0.4), 1.9).sphere('metal', { color: '#644e42', pattern: 'rust', k: 0.18 });
    for (const [lx, lz] of [[0.65, 0.65], [2.35, 0.65], [1.5, 2.35]]) {
      s.seg([lx, 0.2, lz], [1.5, 1.35, 1.5], 0.14, 'metal', { color: '#383e48', k: 0.1 });
    }
    s.at(0.52, 1.45, 0.52, 1.96, 0.08, 1.96).cyl('neon', { color: '#ff8a14', emit: 3.2 });
    if (!s.attr.cut) {
      s.at(1.22, 2.25, 1.22, 0.56, 0.85, 0.56).cyl('metal', { color: '#4d5660', pattern: 'ribbed', k: 0.12 });
    }
    s.socket('pipe_port', [1.5, Math.min(WALL - 0.6, h + 0.3), 1.5], 0, ['pipe_port']);
    s.light('#ff8a14', 9, 0.85, [1.5, 1.8, 1.5]);
  });

  G.rule('HVTransformerBay', (s) => {
    const h = tall(s, 2.2);
    s.at(0.25, 0, 0.25, 2.5, 0.2, 2.5).box('metal', { pattern: 'hazard' });
    s.at(0.5, 0.2, 0.55, 2.0, h - 0.2, 1.9).box('metal', { color: '#243240', pattern: 'circuit', emit: 0.6, round: 0.06 });
    s.at(0.32, 0.35, 0.72, 0.2, h - 0.5, 1.56).box('metal', { color: '#3b444e', pattern: 'ribbed', k: 0.06 });
    s.at(2.48, 0.35, 0.72, 0.2, h - 0.5, 1.56).box('metal', { color: '#3b444e', pattern: 'ribbed', k: 0.06 });
    if (!s.attr.cut) {
      for (const ox of [0.85, 1.5, 2.15]) {
        s.at(ox - 0.14, h, 1.36, 0.28, 0.82, 0.28).cyl('metal', { color: '#7a8a98', pattern: 'ceramic', k: 0.06 });
        s.at(ox - 0.11, h + 0.8, 1.39, 0.22, 0.22, 0.22).sphere('neon', { color: '#05d9e8', emit: 4.4 });
      }
      s.seg([0.85, h + 0.91, 1.5], [2.15, h + 0.91, 1.5], 0.05, 'metal', { color: '#94a4b4' });
    }
    s.socket('power_line', [1.5, Math.min(WALL - 0.55, h + 0.95), 1.5], 0, ['power_line']);
    s.socket('cable_port', [1.5, Math.min(h, 2.1), 1.5], 0, ['cable_port']);
    s.light('#05d9e8', 11, 1.1, [1.5, h + 0.9, 1.5]);
  });

  G.rule('ArcPylonNode', (s) => {
    const h = tall(s, 3.6);
    s.at(0.55, 0, 0.55, 1.9, 0.32, 1.9).box('metal', { pattern: 'hazard' });
    // Tapered indoor steel lattice pylon with glowing cyan HV crossarm
    for (const [bx, bz, tx, tz] of [[0.7, 0.7, 1.25, 1.25], [2.3, 0.7, 1.75, 1.25], [0.7, 2.3, 1.25, 1.75], [2.3, 2.3, 1.75, 1.75]]) {
      s.seg([bx, 0.28, bz], [tx, h, tz], 0.1, 'metal', { color: '#454e5a' });
    }
    s.seg([0.8, 0.9, 0.8], [2.0, 2.2, 1.0], 0.06, 'metal', { color: '#38404a' });
    s.seg([2.2, 0.9, 2.2], [1.0, 2.2, 2.0], 0.06, 'metal', { color: '#38404a' });
    if (!s.attr.cut) {
      s.at(0.4, h - 0.35, 1.35, 2.2, 0.16, 0.3).box('metal', { color: '#38404c', pattern: 'panels' });
      s.at(0.45, h - 0.2, 1.38, 0.24, 0.42, 0.24).cyl('metal', { color: '#7a8a98', pattern: 'ceramic' });
      s.at(2.31, h - 0.2, 1.38, 0.24, 0.42, 0.24).cyl('metal', { color: '#7a8a98', pattern: 'ceramic' });
      s.at(0.47, h + 0.2, 1.4, 0.2, 0.2, 0.2).sphere('neon', { color: '#05d9e8', emit: 4.8 });
      s.at(2.33, h + 0.2, 1.4, 0.2, 0.2, 0.2).sphere('neon', { color: '#05d9e8', emit: 4.8 });
    }
    s.socket('power_line', [1.5, Math.min(WALL - 0.5, h + 0.25), 1.5], 0, ['power_line']);
    s.light('#05d9e8', 12, 1.2, [1.5, h, 1.5]);
  });

  G.rule('PipeJunctionHub', (s) => {
    const h = tall(s, 3.1);
    s.at(0.5, 0, 0.5, 2.0, 0.22, 2.0).box('metal', { pattern: 'hazard' });
    s.at(1.05, 0.2, 1.05, 0.9, h - 0.2, 0.9).cyl('metal', { color: '#684e40', pattern: 'rust', k: 0.12 });
    s.at(0.35, 1.2, 1.25, 2.3, 0.5, 0.5).cyl('metal', { axis: 'x', color: '#4f5a64', pattern: 'ribbed', k: 0.12 });
    s.at(1.25, 1.2, 0.35, 0.5, 0.5, 2.3).cyl('metal', { axis: 'z', color: '#4f5a64', pattern: 'ribbed', k: 0.12 });
    s.at(1.0, 1.85, 1.0, 1.0, 0.1, 1.0).cyl('neon', { color: '#ffd02a', emit: 3.2 });
    s.socket('pipe_port', [1.5, Math.min(WALL - 0.55, h), 1.5], 0, ['pipe_port']);
    s.light('#ffd02a', 8, 0.75, [1.5, 1.9, 1.5]);
  });

  G.rule('CrackerCore', (s) => {
    const h = tall(s, 4.1);
    // Hero hall centerpiece: towering refinery cracking column + glowing furnace + diagonal pipe struts + HV ring
    s.at(0.1, 0, 0.1, 2.8, 0.3, 2.8).box('metal', { pattern: 'hazard' });
    s.at(0.65, 0.28, 0.65, 1.7, h - 0.28, 1.7).cyl('metal', { color: '#5c463c', pattern: 'rust', k: 0.18 });
    s.at(0.42, 1.85, 0.42, 2.16, 0.18, 2.16).cyl('metal', { color: '#343a44', pattern: 'corrugated', k: 0.14 });
    s.at(0.55, 0.65, 0.55, 1.9, 0.72, 1.9).cyl('neon', { color: '#ff6a14', emit: 4.2 });
    for (const [lx, lz] of [[0.25, 0.25], [2.75, 0.25], [0.25, 2.75], [2.75, 2.75]]) {
      s.seg([lx, 0.25, lz], [1.5, h * 0.78, 1.5], 0.13, 'metal', { color: '#505a64', pattern: 'ribbed', k: 0.08 });
    }
    if (!s.attr.cut) {
      s.at(0.48, h - 0.42, 0.48, 2.04, 0.12, 2.04).cyl('neon', { color: '#05d9e8', emit: 3.8 });
    }
    s.socket('pipe_port', [1.5, Math.min(WALL - 0.5, h - 0.15), 1.5], 0, ['pipe_port']);
    s.socket('power_line', [1.5, Math.min(WALL - 0.5, h - 0.35), 1.5], 0, ['power_line']);
    s.light('#ff721c', 14, 1.5, [1.5, 1.6, 1.5]);
    s.light('#05d9e8', 12, 1.0, [1.5, h - 0.2, 1.5]);
  });
  G.rule('RobotArm', (s) => {
    const h = s.attr.cut ? 1.2 : 2.6;
    s.at(1.0, 0, 1.4, 1.0, 0.5, 1.0).cyl('metal', { color: '#d08a1a', pattern: 'hazard' });
    const a = [1.5, 0.5, 1.9], b = [1.0, h, 1.3], c = [1.9, h - 0.6, 0.6];
    s.seg(a, b, 0.2, 'metal', { color: '#c87a1a' });
    s.seg(b, c, 0.15, 'metal', { color: '#c87a1a' });
    s.at(b[0] - 0.25, b[1] - 0.25, b[2] - 0.25, 0.5, 0.5, 0.5).sphere('metal', { color: '#3a3632' });
    s.at(c[0] - 0.15, c[1] - 0.15, c[2] - 0.15, 0.3, 0.3, 0.3).sphere('neon', { color: '#ff3a1a', emit: 3 });
  });
  G.rule('Vent', (s) => {
    s.at(0.4, 0, T - 1.2, 2.2, tall(s, 2.0), 1.1).box('metal', { color: '#3a3836' });
    for (let i = 0; i < 5; i++) s.at(0.5, 0.25 + i * 0.32, T - 1.24, 2.0, 0.08, 0.05).box('dark');
  });
  G.rule('Conveyor', (s) => {
    s.at(0, 0, 0.9, T, 0.8, 1.2).box('metal', { color: '#2e2c2a' });
    s.at(0, 0.8, 0.95, T, 0.06, 1.1).box('dark');
    s.at(0, 0.3, 0.88, T, 0.25, 0.04).box('metal', { pattern: 'hazard' });
    s.at(0, 0.3, 2.08, T, 0.25, 0.04).box('metal', { pattern: 'hazard' });
    if (s.chance(0.6)) s.at(s.rand(0.2, 1.6), 0.86, 1.05, 0.9, 0.7, 0.9).box('metal', { color: '#5a4a32', pattern: 'corrugated' });
  });
  G.rule('Furnace', (s) => {
    const L = s.attr.theme;
    s.at(0.2, 0, 0.2, 2.6, tall(s, 3.0), 2.6).cyl('metal', { color: '#3a3430', pattern: 'rust' });
    s.at(0.9, 0.4, 0.05, 1.2, 1.0, 0.2).neon('#ff5a1a', { emit: 4 });
    s.at(0.25, 0.1, 0.25, 2.5, 0.08, 2.5).cyl('neon', { color: '#ff8a1a', emit: 2 });
    if (!s.attr.cut) s.at(1.1, 3.0, 1.1, 0.8, 1.4, 0.8).cyl('metal', { color: '#2a2622' });
    s.light('#ff7a2a', 12, 1.6, [T / 2, 1.2, -0.4]);
    s.light(L.light, 8, 0.6, [T / 2, 3, T / 2]);
  });
  G.rule('GantryPillar', (s) => {
    const h = tall(s, 3.7);
    // Heavy steel H-frame gantry stanchion with hazard base, diagonal gussets & overhead hoist beam
    s.at(0.75, 0, 0.75, 1.5, 0.48, 1.5).box('metal', { pattern: 'hazard' });
    s.at(1.1, 0.48, 1.05, 0.8, h - 0.48, 0.9).box('metal', { color: '#3b3530', pattern: 'rust' });
    s.at(1.0, 0.48, 1.38, 1.0, h - 0.48, 0.24).box('metal', { color: '#2b2724' });
    if (!s.attr.cut) {
      s.at(0.2, h - 0.36, 1.16, T - 0.4, 0.36, 0.68).box('metal', { color: '#453e38', pattern: 'panels' });
      s.seg([1.1, 2.2, 1.5], [0.45, h - 0.32, 1.5], 0.09, 'metal', { color: '#4d4640' });
      s.seg([1.9, 2.2, 1.5], [2.55, h - 0.32, 1.5], 0.09, 'metal', { color: '#4d4640' });
      s.at(1.36, h, 1.36, 0.28, 0.24, 0.28).sphere('neon', { color: '#ff8a1a', emit: 3.0 });
    }
  });
  G.rule('SlagCrucible', (s) => {
    // Molten-slag pouring crucible suspended in a heavy steel trunnion cradle
    s.at(0.35, 0, 1.15, 0.34, 1.35, 0.7).box('metal', { color: '#2f2b28', pattern: 'rust' });
    s.at(2.31, 0, 1.15, 0.34, 1.35, 0.7).box('metal', { color: '#2f2b28', pattern: 'rust' });
    s.at(0.35, 0, 0.45, 2.3, 0.16, 2.1).box('metal', { color: '#282422', pattern: 'panels' });
    s.at(0.55, 0.26, 0.55, 1.9, 1.35, 1.9).cyl('metal', { color: '#3e3732', pattern: 'rust' });
    s.at(0.45, 1.52, 0.45, 2.1, 0.14, 2.1).cyl('metal', { color: '#2c2825' });
    s.at(0.68, 1.62, 0.68, 1.64, 0.05, 1.64).cyl('neon', { color: '#ff6a1a', emit: 3.2 });
    s.light('#ff6a1a', 10, 1.4, [T / 2, 2.1, T / 2]);
  });
  G.rule('PressMachine', (s) => {
    const h = tall(s, 3.3);
    // Heavy hydraulic stamping press against the wall with hot glowing ingot on anvil
    s.at(0.32, 0, T - 1.65, 2.36, 0.46, 1.45).box('metal', { pattern: 'hazard' });
    s.at(0.45, 0.46, T - 1.52, 2.1, 0.44, 1.2).box('metal', { color: '#38332f', pattern: 'panels' });
    s.at(0.42, 0.9, T - 1.4, 0.34, h - 0.9, 0.82).box('metal', { color: '#463f39', pattern: 'rust' });
    s.at(2.24, 0.9, T - 1.4, 0.34, h - 0.9, 0.82).box('metal', { color: '#463f39', pattern: 'rust' });
    s.at(1.1, 0.9, T - 1.22, 0.8, 0.18, 0.56).neon('#ff681a', { emit: 2.8 }); // hot stamped ingot
    if (!s.attr.cut) {
      s.at(0.32, h - 0.68, T - 1.54, 2.36, 0.68, 1.16).box('metal', { color: '#2e2a27', pattern: 'panels' });
      s.at(1.16, 1.45, T - 1.24, 0.68, h - 2.13, 0.68).cyl('metal', { color: '#6b6660' }); // hydraulic ram piston
    }
    s.light('#ff7a2a', 7, 0.9, [T / 2, 1.5, T - 1.6]);
  });

  G.rule('Planter', (s) => {
    s.at(0.4, 0, 0.4, 2.2, 0.7, 2.2).box('concrete', { color: '#a0a4a8' });
    s.at(0.5, 0.7, 0.5, 2.0, 0.05, 2.0).box('concrete', { color: '#2a2018' });
    const h = s.attr.cut ? 1.0 : s.rand(2.2, 3.2);
    s.at(1.35, 0.7, 1.35, 0.3, h, 0.3).cyl('concrete', { color: '#4a3a2a' });
    s.at(0.5, 0.7 + h - 0.6, 0.5, 2.0, 1.6, 2.0).sphere('concrete', { color: s.choose(['#2f5a3a', '#3a6a3a', '#2a4a3a']) });
    s.at(0.45, 0.7, 0.45, 2.1, 0.04, 0.04).neon(neonOf(s, 0), { emit: 2 });
  });
  G.rule('Bench', (s) => {
    s.at(0.4, 0.45, 1.2, 2.2, 0.12, 0.7).box('concrete', { color: '#c8ccd0' });
    s.at(0.6, 0, 1.3, 0.2, 0.45, 0.5).box('metal');
    s.at(2.2, 0, 1.3, 0.2, 0.45, 0.5).box('metal');
  });
  G.rule('GlassPanel', (s) => {
    const h = tall(s, 3.6);
    s.at(0.2, 0, T - 0.5, T - 0.4, h, 0.12).box('glass', { color: '#1a3a44', win: 1.4, lit: 0.5 });
    s.at(0.1, 0, T - 0.55, 0.12, h, 0.2).box('metal', { color: '#c8ccd0' });
    s.at(T - 0.22, 0, T - 0.55, 0.12, h, 0.2).box('metal', { color: '#c8ccd0' });
  });
  G.rule('HoloStatue', (s) => {
    const c = neonOf(s, 0);
    s.at(0.6, 0, 0.6, 1.8, 0.5, 1.8).cyl('concrete', { color: '#b0b4b8' });
    if (!s.attr.cut) {
      const hp0 = holoSeed(s, [7, 1, 2, 3]);
      s.at(1.2, 0.55, 1.2, 0.6, 1.5, 0.6).box('holo', { color: c, emit: 2.3, p0: hp0 });
      s.at(1.2, 2.1, 1.2, 0.6, 0.6, 0.6).sphere('holo', { color: c, emit: 2.4, p0: hp0 });
      s.at(0.85, 1.5, 1.35, 1.3, 0.22, 0.3).box('holo', { color: c, emit: 2.3, p0: hp0 });
      s.at(0.75, 2.85, 0.75, 1.5, 0.09, 1.5).cyl('holo', { color: c, emit: 2.4, p0: hp0 });
    }
    s.at(0.65, 0.5, 0.65, 1.7, 0.05, 1.7).cyl('neon', { color: c, emit: 2.2 });
    s.light(c, 9, 1.2, [T / 2, 1.8, T / 2]);
  });
  G.rule('WaterBasin', (s) => {
    const c = neonOf(s, 0);
    // Sleek terraced white-ceramic reflecting pool with minimalist chrome fountain
    s.at(0.18, 0, 0.18, 2.64, 0.32, 2.64).box('metal', { color: '#b8bcc0', pattern: 'ceramic' });
    s.at(0.34, 0.32, 0.34, 2.32, 0.24, 2.32).box('metal', { color: '#c8ccd0', pattern: 'ceramic' });
    s.at(0.48, 0.54, 0.48, 2.04, 0.04, 2.04).neon(c, { emit: 1.35 });
    const fh = s.attr.cut ? 0.55 : 1.35;
    s.at(1.32, 0.56, 1.32, 0.36, fh, 0.36).cyl('metal', { color: '#d4d8dc' });
    s.at(1.18, 0.56 + fh, 1.18, 0.64, 0.1, 0.64).cyl('glass', { color: '#2a7880', win: 0.6, lit: 0.85 });
    s.light(c, 8, 0.9, [T / 2, 1.5, T / 2]);
  });
  G.rule('AtriumColumn', (s) => {
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.05 : T / 2;
    const h = tall(s, 3.9);
    const c = neonOf(s, 0);
    // Fluted white-stone & chrome colonnade column with capital
    s.at(T / 2 - 0.65, 0, cz - 0.65, 1.3, 0.38, 1.3).box('metal', { color: '#b4b8bc', pattern: 'ceramic' });
    s.at(T / 2 - 0.44, 0.38, cz - 0.44, 0.88, h - 0.72, 0.88).cyl('metal', { color: '#c8ccd0', pattern: 'ceramic' });
    for (const [dx, dz] of [[-0.42, 0], [0.42, 0], [0, -0.42], [0, 0.42]]) {
      s.at(T / 2 + dx - 0.05, 0.38, cz + dz - 0.05, 0.1, h - 0.72, 0.1).box('metal', { color: '#dde2e6' });
    }
    if (!s.attr.cut) {
      s.at(T / 2 - 0.56, h - 0.34, cz - 0.56, 1.12, 0.16, 1.12).box('metal', { color: '#cfd4d8' });
      s.at(T / 2 - 0.5, h - 0.18, cz - 0.5, 1.0, 0.06, 1.0).neon(c, { emit: 1.9 });
      s.at(T / 2 - 0.68, h - 0.12, cz - 0.68, 1.36, 0.16, 1.36).box('metal', { color: '#b4b8bc', pattern: 'ceramic' });
    }
  });
  G.rule('TerraceGarden', (s) => {
    const c = neonOf(s, 0);
    // Two-tier stepped ceramic garden terrace with sculpted greenery
    s.at(0.24, 0, 0.24, 2.52, 0.44, 2.52).box('metal', { color: '#b4b8bc', pattern: 'ceramic' });
    s.at(0.32, 0.44, 0.32, 2.36, 0.05, 2.36).box('concrete', { color: '#2b2119' });
    s.at(0.56, 0.44, 0.56, 1.88, 0.38, 1.88).box('metal', { color: '#c8ccd0', pattern: 'ceramic' });
    s.at(0.64, 0.82, 0.64, 1.72, 0.05, 1.72).box('concrete', { color: '#2b2119' });
    s.at(0.28, 0.42, 0.22, 2.44, 0.04, 0.04).neon(c, { emit: 1.8 });
    if (s.attr.cut) {
      s.at(0.95, 0.84, 0.95, 1.1, 0.52, 1.1).sphere('concrete', { color: '#2f623e' });
    } else {
      const h = s.rand(1.4, 2.1);
      s.at(1.38, 0.84, 1.38, 0.24, h, 0.24).cyl('concrete', { color: '#4d3b2c' });
      s.at(0.75, 0.84 + h - 0.45, 0.75, 1.5, 1.1, 1.5).sphere('concrete', { color: '#2f623e' });
    }
    s.at(0.45, 0.48, 0.45, 0.72, 0.52, 0.72).sphere('concrete', { color: '#3b7042' });
    s.at(1.82, 0.48, 1.82, 0.68, 0.48, 0.68).sphere('concrete', { color: '#2b583a' });
  });

  // 3D volumetric hologram fixtures (fit cleanly inside a single 3x3 tile)
  G.rule('HoloPillar', (s) => {
    const c = neonOf(s);
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.05 : T / 2;
    const h = s.attr.cut ? 1.5 : s.rand(2.7, 3.6);
    s.at(T / 2 - 0.75, 0, cz - 0.75, 1.5, 0.34, 1.5).cyl('metal', { color: '#1b1d24' });
    s.at(T / 2 - 0.78, 0.34, cz - 0.78, 1.56, 0.06, 1.56).cyl('neon', { color: c, emit: 2.6 });
    const hp0 = holoSeed(s);
    s.at(T / 2 - 0.58, 0.44, cz - 0.58, 1.16, h, 1.16).cyl('holo', { color: c, emit: 2.3, p0: hp0 });
    if (!s.attr.cut) {
      s.at(T / 2 - 0.66, 0.44 + h * 0.5, cz - 0.66, 1.32, 0.07, 1.32).cyl('neon', { color: c, emit: 2.0 });
      s.at(T / 2 - 0.64, 0.44 + h, cz - 0.64, 1.28, 0.08, 1.28).cyl('neon', { color: c, emit: 2.6 });
    }
    s.light(c, 10, 1.25, [T / 2, 1.8, cz]);
  });

  G.rule('HoloOrb', (s) => {
    const c = neonOf(s);
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.1 : T / 2;
    s.at(T / 2 - 0.78, 0, cz - 0.78, 1.56, 0.38, 1.56).cyl('metal', { color: '#1a1c24' });
    s.at(T / 2 - 0.82, 0.38, cz - 0.82, 1.64, 0.06, 1.64).cyl('neon', { color: c, emit: 2.8 });
    // Emitter prongs cradling the floating holographic orb
    for (const dx of [-0.55, 0.55]) {
      s.at(T / 2 + dx - 0.07, 0.38, cz - 0.07, 0.14, 0.75, 0.14).box('metal', { color: '#262932' });
    }
    const r = s.attr.cut ? 0.55 : 0.82;
    const oy = s.attr.cut ? 0.85 : 1.55;
    const hp0 = holoSeed(s, [0, 4, 2, 1, 7]);
    s.at(T / 2 - r, oy, cz - r, r * 2, r * 2, r * 2).sphere('holo', { color: c, emit: 2.5, p0: hp0 });
    if (!s.attr.cut) {
      s.at(T / 2 - r * 1.18, oy + r - 0.04, cz - r * 1.18, r * 2.36, 0.08, r * 2.36).cyl('holo', { color: c, emit: 2.3, p0: hp0 });
    }
    s.light(c, 11, 1.35, [T / 2, oy + r, cz]);
  });

  G.rule('HoloRings', (s) => {
    const c = neonOf(s);
    const c2 = neonOf(s, 1);
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.1 : T / 2;
    s.at(T / 2 - 0.75, 0, cz - 0.75, 1.5, 0.3, 1.5).cyl('metal', { color: '#1a1c24' });
    s.at(T / 2 - 0.78, 0.3, cz - 0.78, 1.56, 0.06, 1.56).cyl('neon', { color: c, emit: 2.5 });
    const h = s.attr.cut ? 1.4 : 3.2;
    const hp0 = holoSeed(s, [4, 2, 6, 0]);
    s.at(T / 2 - 0.22, 0.36, cz - 0.22, 0.44, h, 0.44).cyl('holo', { color: c, emit: 2.2, p0: hp0 });
    const n = s.attr.cut ? 2 : 4;
    for (let i = 0; i < n; i++) {
      const f = i / Math.max(1, n - 1);
      const rad = 0.82 - f * 0.24;
      const ry = 0.75 + f * (h - 0.6);
      s.at(T / 2 - rad, ry, cz - rad, rad * 2, 0.14, rad * 2).cyl('holo', { color: i % 2 ? c2 : c, emit: 2.5, p0: hp0 });
    }
    s.light(c, 10, 1.3, [T / 2, 1.9, cz]);
  });

  G.rule('HoloArch', (s) => {
    const c = neonOf(s);
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 0.75 : T / 2;
    const h = s.attr.cut ? 1.5 : 3.1;
    // Sleek dark uprights + glowing emitter crossbar + dual translucent parallax panels
    s.at(0.32, 0, cz - 0.12, 0.16, h, 0.24).box('metal', { color: '#1e2028' });
    s.at(T - 0.48, 0, cz - 0.12, 0.16, h, 0.24).box('metal', { color: '#1e2028' });
    s.at(0.32, 0.28, cz - 0.14, T - 0.64, 0.08, 0.28).neon(c, { emit: 2.5 });
    if (!s.attr.cut) s.at(0.32, h - 0.06, cz - 0.14, T - 0.64, 0.08, 0.28).neon(c, { emit: 2.4 });
    const hp0 = holoSeed(s);
    s.at(0.52, 0.46, cz - 0.14, T - 1.04, h - 0.62, 0.10).box('holo', { color: c, emit: 2.3, p0: hp0 });
    if (!s.attr.cut) {
      s.at(0.66, 0.62, cz + 0.06, T - 1.32, h - 0.92, 0.08).box('holo', { color: neonOf(s, 1), emit: 1.7, p0: holoSeed(s) });
    }
    s.light(c, 9, 1.15, [T / 2, 1.8, cz - 0.5]);
  });

  G.rule('Candles', (s) => {
    const n = s.randi(4, 8);
    for (let i = 0; i < n; i++) {
      const x = 0.5 + s.rand(0, 2), z = 1.6 + s.rand(0, 1.0), h = s.rand(0.2, 0.7);
      s.at(x, 0, z, 0.12, h, 0.12).cyl('concrete', { color: '#d8d0c0' });
      s.at(x + 0.03, h, z + 0.03, 0.06, 0.12, 0.06).neon('#ffb05a', { emit: 4 });
    }
    s.light('#ffa050', 5, 0.8, [T / 2, 0.8, 2.0]);
  });
  G.rule('Shrine', (s) => {
    const c = neonOf(s, 1);
    const h = tall(s, 3.2);
    // Gothic stone shrine with pointed recessed icon & warm candle shelf (0 holos)
    s.at(0.5, 0, T - 0.9, 2.0, h, 0.6).box('metal', { color: '#1b1522', pattern: 'ribbed' });
    s.at(0.7, 0, T - 1.3, 1.6, 0.52, 0.5).box('metal', { color: '#292032', pattern: 'ribbed' });
    if (!s.attr.cut) {
      s.at(0.95, 1.35, T - 0.96, 1.1, 1.25, 0.08).box('glass', { color: '#381650', win: 0.6, lit: 0.85 });
      s.at(0.92, 2.6, T - 1.0, 1.16, 0.52, 0.16).prism('metal', { color: '#251d2e', pattern: 'ribbed' });
      s.at(1.44, 1.5, T - 0.99, 0.12, 0.95, 0.05).neon(c, { emit: 2.3 });
      s.at(1.18, 2.02, T - 0.99, 0.64, 0.1, 0.05).neon(c, { emit: 2.3 });
    }
    s.at(0.9, 0.52, T - 1.22, 1.2, 0.06, 0.3).neon('#ffb05a', { emit: 2.8 });
    s.light(c, 6, 0.9, [T / 2, 1.8, T - 1.6]);
  });
  G.rule('GothicPillar', (s) => {
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.05 : T / 2;
    const h = tall(s, 3.85);
    const c = neonOf(s, 0);
    // Tiered stone Gothic pillar with engaged shafts & warm votive candle alcove
    s.at(T / 2 - 0.72, 0, cz - 0.72, 1.44, 0.45, 1.44).box('metal', { color: '#1c1624', pattern: 'ribbed' });
    s.at(T / 2 - 0.48, 0.45, cz - 0.48, 0.96, h - 0.85, 0.96).box('metal', { color: '#261e30', pattern: 'ribbed' });
    for (const [dx, dz] of [[-0.46, -0.46], [0.46, -0.46], [-0.46, 0.46], [0.46, 0.46]]) {
      s.at(T / 2 + dx - 0.09, 0.45, cz + dz - 0.09, 0.18, h - 0.85, 0.18).cyl('metal', { color: '#32283e' });
    }
    // Candle alcove shelf on front face
    s.at(T / 2 - 0.32, 1.1, cz - 0.64, 0.64, 0.12, 0.22).box('metal', { color: '#1f1828' });
    s.at(T / 2 - 0.18, 1.22, cz - 0.58, 0.09, 0.22, 0.09).neon('#ffb05a', { emit: 3.0 });
    s.at(T / 2 + 0.09, 1.22, cz - 0.58, 0.09, 0.18, 0.09).neon('#ffb05a', { emit: 3.0 });
    if (!s.attr.cut) {
      s.at(T / 2 - 0.64, h - 0.4, cz - 0.64, 1.28, 0.28, 1.28).box('metal', { color: '#1d1725', pattern: 'ribbed' });
      s.at(T / 2 - 0.52, h - 0.12, cz - 0.52, 1.04, 0.06, 1.04).neon(c, { emit: 2.1 });
    }
  });
  G.rule('Reliquary', (s) => {
    const wallSlot = s.attr.slot === 'wall';
    const cz = wallSlot ? T - 1.15 : T / 2;
    const c = neonOf(s, 1);
    // Stepped Gothic reliquary housing a glowing signal crystal inside a spire cage
    s.at(T / 2 - 0.72, 0, cz - 0.72, 1.44, 0.36, 1.44).box('metal', { color: '#1c1623', pattern: 'ribbed' });
    s.at(T / 2 - 0.52, 0.36, cz - 0.52, 1.04, 0.62, 1.04).box('metal', { color: '#292033', pattern: 'ribbed' });
    s.at(T / 2 - 0.42, 0.98, cz - 0.42, 0.84, 0.82, 0.84).box('glass', { color: '#2c1240', win: 0.5, lit: 0.7 });
    s.at(T / 2 - 0.22, 1.18, cz - 0.22, 0.44, 0.44, 0.44).sphere('neon', { color: c, emit: 3.0 });
    if (!s.attr.cut) {
      for (const [dx, dz] of [[-0.44, -0.44], [0.44, -0.44], [-0.44, 0.44], [0.44, 0.44]]) {
        s.at(T / 2 + dx - 0.05, 0.98, cz + dz - 0.05, 0.1, 0.9, 0.1).box('metal', { color: '#3b3048' });
      }
      s.at(T / 2 - 0.52, 1.88, cz - 0.52, 1.04, 0.72, 1.04).prism('metal', { color: '#241c2e', pattern: 'ribbed' });
    }
    s.light(c, 7, 1.0, [T / 2, 1.5, cz]);
  });
  G.rule('SignalOrgan', (s) => {
    const hMax = tall(s, 3.85);
    const c = neonOf(s, 0);
    // Cathedral cyber-pipe organ against the wall: ribbed console + 7 graduated signal pipes
    s.at(0.32, 0, T - 1.15, 2.36, 0.95, 0.95).box('metal', { color: '#1d1725', pattern: 'ribbed' });
    s.at(0.55, 0.95, T - 1.1, 1.9, 0.14, 0.46).box('screen', { color: c, emit: 1.7 });
    for (let i = 0; i < 7; i++) {
      const dist = Math.abs(i - 3);
      const ph = Math.max(0.55, (hMax - 1.05) * (1 - dist * 0.18));
      const px = 0.48 + i * 0.32;
      s.at(px, 0.95, T - 0.58, 0.22, ph, 0.22).cyl('metal', { color: i % 2 ? '#5a5068' : '#433a50' });
      s.at(px - 0.01, 0.95 + ph - 0.12, T - 0.59, 0.24, 0.06, 0.24).cyl('neon', { color: i === 3 ? neonOf(s, 1) : c, emit: 2.2 });
    }
    s.light(c, 7, 0.85, [T / 2, 2.1, T - 1.3]);
  });
  G.rule('Pew', (s) => {
    s.at(0.15, 0.45, 1.0, T - 0.3, 0.1, 0.7).box('concrete', { color: '#2a1e24' });
    s.at(0.15, 0.45, 1.6, T - 0.3, 0.8, 0.12).box('concrete', { color: '#2a1e24' });
    s.at(0.3, 0, 1.1, 0.15, 0.45, 0.5).box('dark');
    s.at(T - 0.45, 0, 1.1, 0.15, 0.45, 0.5).box('dark');
  });
  G.rule('Altar', (s) => {
    const L = s.attr.theme;
    s.at(0.1, 0, 0.1, 2.8, 0.3, 2.8).box('concrete', { color: '#2a2030' });
    s.at(0.5, 0.3, 0.5, 2.0, 0.6, 2.0).box('concrete', { color: '#342838' });
    s.at(0.6, 0.9, 0.6, 1.8, 0.05, 1.8).neon(L.accent, { emit: 2.5 });
    if (!s.attr.cut) {
      const hp0 = holoSeed(s, [3, 4, 7]);
      s.at(1.32, 0.95, 1.32, 0.36, 2.7, 0.36).box('holo', { color: neonOf(s, 0), emit: 2.4, p0: hp0 });
      s.at(0.75, 2.95, 1.38, 1.5, 0.28, 0.24).box('holo', { color: neonOf(s, 0), emit: 2.4, p0: hp0 });
      s.at(0.85, 2.05, 0.85, 1.3, 0.1, 1.3).cyl('holo', { color: L.accent, emit: 2.2, p0: hp0 });
    }
    s.light(L.accent, 12, 1.4, [T / 2, 2.2, T / 2]);
  });

  // vault reward: a lit cache on a plinth
  G.rule('Cache', (s) => {
    const L = s.attr.theme;
    s.at(0.4, 0, 0.4, 2.2, 0.25, 2.2).box('metal', { color: '#22242a' });
    s.at(0.3, 0.02, 0.3, 2.4, 0.05, 2.4).neon(L.accent, { emit: 2.2 });
    s.at(0.8, 0.25, 1.0, 1.4, 0.75, 1.0).box('metal', { color: '#3a3632' });
    s.at(0.75, 1.0, 0.95, 1.5, 0.25, 1.1).box('metal', { color: '#2a2622' });
    s.at(0.78, 0.92, 0.93, 1.44, 0.06, 0.04).neon(L.accent, { emit: 3.5 });
    s.light(L.accent, 8, 1.6, [T / 2, 1.5, T / 2]);
  });

  // ------------------------------------------------------------- slum / back-alley dystopia props
  G.rule('ShantyLeanTo', (s) => {
    const h = tall(s, 2.75);
    const col = neonOf(s);
    // Patched corrugated tin lean-to shack against alley wall
    s.at(0.15, 0, T - 1.55, 2.7, h - 0.25, 1.45).box('metal', { color: '#4a3b33', pattern: 'shanty' });
    // Overhanging slanted corrugated awning roof + rusted rebar poles
    s.at(0.05, h - 0.25, T - 2.2, 2.9, 0.16, 2.15).box('metal', { color: '#3c4442', pattern: 'corrugated' });
    s.at(0.14, 0, T - 2.12, 0.1, h - 0.25, 0.1).cyl('metal', { color: '#4a362c', pattern: 'rust' });
    s.at(2.76, 0, T - 2.12, 0.1, h - 0.25, 0.1).cyl('metal', { color: '#4a362c', pattern: 'rust' });
    // Flickering interior TV slit & buzzing exterior AC box
    s.at(0.65, 1.1, T - 1.62, 1.0, 0.62, 0.08).box('screen', { color: col, emit: 2.2 });
    s.at(1.9, 1.25, T - 1.85, 0.68, 0.46, 0.34).box('metal', { color: '#585450', pattern: 'rust' });
    s.at(0.45, h - 0.42, T - 2.16, 2.1, 0.06, 0.06).neon('#ff9a38', { emit: 2.4 });
    s.light('#ff9a38', 7, 0.75, [1.5, 2.1, T - 2.2]);
  });

  G.rule('DumpsterBay', (s) => {
    // Heavy rusted green/teal steel back-alley dumpster with propped lid & overflowing garbage bags
    s.at(0.3, 0, T - 1.65, 2.4, 1.22, 1.35).box('metal', { color: '#264034', pattern: 'rust' });
    s.at(0.24, 1.18, T - 1.7, 2.52, 0.1, 1.44).box('metal', { color: '#1e3028', pattern: 'rust' });
    // Propped-open rear lid flap
    s.at(0.32, 1.28, T - 0.6, 2.36, 0.75, 0.12).box('metal', { color: '#1c2a24', pattern: 'corrugated' });
    // Overflowing trash sacks & tossed junk inside/beside dumpster
    s.at(0.65, 1.15, T - 1.35, 0.62, 0.48, 0.56).sphere('dark');
    s.at(1.35, 1.12, T - 1.25, 0.68, 0.52, 0.62).sphere('metal', { color: '#222624', pattern: 'shanty' });
    s.at(2.0, 0, T - 1.9, 0.55, 0.48, 0.52).sphere('dark');
    s.at(0.4, 0, T - 2.0, 0.52, 0.42, 0.46).box('metal', { color: '#5a4430' });
  });

  G.rule('BarrelFire', (s) => {
    // Rusted 55-gallon burn barrel with glowing hot embers, flame core & makeshift milk-crate seats
    s.at(1.05, 0, 1.05, 0.9, 1.15, 0.9).cyl('metal', { color: '#4a2e22', pattern: 'rust' });
    s.at(1.13, 1.05, 1.13, 0.74, 0.18, 0.74).cyl('neon', { color: '#ff5a14', emit: 4.5 });
    s.at(1.26, 1.18, 1.26, 0.48, 0.58, 0.48).prism('neon', { color: '#ffb82a', emit: 5.0 });
    // Punched glow vent holes on barrel side
    s.at(1.02, 0.62, 1.35, 0.96, 0.12, 0.22).neon('#ff4a10', { emit: 3.2 });
    // Makeshift milk-crate stools beside the fire
    s.at(0.28, 0, 1.22, 0.46, 0.42, 0.46).box('metal', { color: '#304458', pattern: 'panels' });
    s.at(2.26, 0, 1.28, 0.46, 0.42, 0.46).box('metal', { color: '#5a3228', pattern: 'panels' });
    s.light('#ff7a24', 10, 1.5, [1.5, 1.9, 1.5]);
  });

  G.rule('StimClinic', (s) => {
    // Sketchy back-alley stim-dealer & ripper booth with flickering acid-green neon cross & glowing vials
    const h = tall(s, 2.8);
    s.at(0.25, 0, T - 1.35, 2.5, 1.05, 1.15).box('metal', { color: '#323632', pattern: 'shanty' });
    s.at(0.2, 1.05, T - 1.48, 2.6, 0.1, 1.3).box('metal', { color: '#585c54', pattern: 'rust' });
    // Glowing acid-green & magenta stim-vial racks on counter
    for (let i = 0; i < 4; i++) {
      const vc = i % 2 === 0 ? '#a8ff1a' : '#ff3b6b';
      s.at(0.5 + i * 0.52, 1.15, T - 1.25, 0.16, 0.42, 0.16).cyl('neon', { color: vc, emit: 3.4 });
    }
    // Crooked overhead canopy + acid-green clinic neon cross
    s.at(0.24, 0, T - 1.32, 0.12, h, 0.12).cyl('metal', { color: '#463830', pattern: 'rust' });
    s.at(2.64, 0, T - 1.32, 0.12, h, 0.12).cyl('metal', { color: '#463830', pattern: 'rust' });
    s.at(0.15, h - 0.25, T - 1.65, 2.7, 0.22, 1.5).box('metal', { color: '#2a362e', pattern: 'corrugated' });
    s.at(1.42, h - 0.04, T - 1.68, 0.16, 0.58, 0.08).neon('#a8ff1a', { emit: 3.5 });
    s.at(1.21, h + 0.17, T - 1.68, 0.58, 0.16, 0.08).neon('#a8ff1a', { emit: 3.5 });
    s.light('#a8ff1a', 8.5, 1.1, [1.5, 2.2, T - 1.9]);
  });

  G.rule('ShippingShack', (s) => {
    // Converted corrugated shipping-container micro-dwelling in a slum courtyard
    const h = tall(s, 2.55);
    const col = s.choose(['#4e2a24', '#263a44', '#3e4228']);
    s.at(0.2, 0, 0.35, 2.6, h, 2.3).box('metal', { color: col, pattern: 'corrugated' });
    s.at(0.16, 0, 0.31, 2.68, 0.14, 2.38).box('metal', { color: '#2a2420', pattern: 'rust' });
    s.at(0.16, h - 0.12, 0.31, 2.68, 0.14, 2.38).box('metal', { color: '#2a2420', pattern: 'rust' });
    // Welded cutout window slit + makeshift exhaust chimney & satellite dish on roof
    s.at(0.75, 1.25, 0.3, 1.5, 0.45, 0.08).box('screen', { color: neonOf(s), emit: 2.0 });
    if (!s.attr.cut) {
      s.at(2.15, h, 1.85, 0.24, 0.95, 0.24).cyl('metal', { color: '#463830', pattern: 'rust' });
      s.at(0.65, h, 0.95, 0.72, 0.12, 0.72).cyl('metal', { color: '#686c70' });
    }
  });

  G.rule('ScrapHeap', (s) => {
    // Jagged mound of salvaged server racks, busted CRT monitors, pipes & cinderblocks
    s.at(0.3, 0, 0.5, 2.35, 0.65, 1.9).box('metal', { color: '#3c322c', pattern: 'rust' });
    s.at(0.55, 0.65, 0.72, 1.45, 0.62, 1.25).box('metal', { color: '#48403c', pattern: 'shanty' });
    s.at(1.25, 1.25, 1.0, 0.68, 0.52, 0.56).box('metal', { color: '#2c3036' });
    // Cracked still-glowing salvage screen jutting from the scrap
    s.at(1.3, 1.32, 0.96, 0.56, 0.38, 0.06).box('screen', { color: '#05d9e8', emit: 2.2 });
    s.seg([0.4, 0.2, 2.1], [2.45, 1.55, 0.7], 0.09, 'metal', { color: '#584438', pattern: 'rust' });
    s.seg([2.5, 0.15, 2.0], [0.8, 1.35, 0.9], 0.07, 'metal', { color: '#4a382c', pattern: 'rust' });
  });

  G.rule('WireNest', (s) => {
    // Bootleg power-theft junction pole with tangled wire loops & sparking transformer box
    const h = tall(s, 3.6);
    s.at(1.36, 0, T - 0.75, 0.28, h, 0.28).cyl('metal', { color: '#38302c', pattern: 'rust' });
    s.at(0.95, 1.4, T - 0.95, 1.1, 0.95, 0.42).box('metal', { color: '#3c3834', pattern: 'rust' });
    s.at(1.02, 1.95, T - 0.98, 0.96, 0.12, 0.06).neon('#ff8c1a', { emit: 2.6 });
    s.at(0.65, h - 0.4, T - 0.75, 1.7, 0.14, 0.2).box('metal', { color: '#2b2420' });
    s.seg([0.75, h - 0.4, T - 0.7], [1.45, 2.2, T - 0.9], 0.04, 'dark');
    s.seg([2.25, h - 0.4, T - 0.7], [1.55, 2.2, T - 0.9], 0.04, 'dark');
    s.light('#ff8c1a', 7, 0.7, [1.5, 2.2, T - 1.2]);
    if (!s.attr.cut) s.socket('cable_port', [1.5, h - 0.35, T - 0.7]);
  });

  G.rule('JunkieMattress', (s) => {
    // Back-alley crash pad: wooden pallet, soiled mattress, spent glowing stim vials & busted boombox
    s.at(0.45, 0, 0.55, 2.1, 0.14, 1.85).box('metal', { color: '#4a3624' });
    s.at(0.55, 0.14, 0.65, 1.9, 0.24, 1.55).box('metal', { color: '#58524a', pattern: 'shanty' });
    s.at(0.62, 0.36, 1.72, 0.68, 0.16, 0.38).box('metal', { color: '#6e6458' });
    // Scattered spent glowing stim canisters & flickering cracked CRT beside the pad
    s.at(0.22, 0, 1.1, 0.12, 0.28, 0.12).cyl('neon', { color: '#a8ff1a', emit: 3.0 });
    s.at(0.32, 0, 0.82, 0.12, 0.24, 0.12).cyl('neon', { color: '#ff3b6b', emit: 2.8 });
    s.at(2.38, 0, 1.55, 0.52, 0.46, 0.44).box('metal', { color: '#2a2c30' });
    s.at(2.34, 0.08, 1.62, 0.06, 0.3, 0.3).box('screen', { color: '#05d9e8', emit: 2.0 });
  });

  G.rule('ChopShop', (s) => {
    // Hall centerpiece: dystopian underground cyberware chop-shop & bootleg server den
    const h = tall(s, 3.6);
    // Rusted scaffold gantry frame around operating rig
    for (const [x, z] of [[0.18, 0.18], [2.66, 0.18], [0.18, 2.66], [2.66, 2.66]]) {
      s.at(x, 0, z, 0.16, h, 0.16).cyl('metal', { color: '#443228', pattern: 'rust' });
    }
    s.at(0.18, h - 0.18, 0.18, 2.64, 0.18, 2.64).box('metal', { color: '#382a24', pattern: 'shanty' });
    // Flickering surgical lamp bar & suspended diagnostic monitors
    s.at(0.75, h - 0.34, 1.32, 1.5, 0.14, 0.36).neon('#a8ff1a', { emit: 3.4 });
    // Rigged stainless cyber-chair / operating bench with blood-red & neon monitors
    s.at(0.65, 0, 0.95, 1.7, 0.82, 1.05).box('metal', { color: '#3a3e42', pattern: 'panels' });
    s.at(0.72, 0.82, 1.02, 1.56, 0.16, 0.9).box('metal', { color: '#582228' });
    s.at(0.55, 0.82, 0.42, 0.9, 0.95, 0.34).box('metal', { color: '#22262c' });
    s.at(0.62, 1.08, 0.74, 0.76, 0.52, 0.06).box('screen', { color: '#ff3b6b', emit: 2.6 });
    // Glowing stim-supply cryo tank beside the table
    s.at(2.15, 0, 0.45, 0.42, 1.35, 0.42).cyl('neon', { color: '#a8ff1a', emit: 3.0 });
    s.light('#a8ff1a', 12, 1.4, [1.5, 2.6, 1.5]);
    s.light('#ff3b6b', 9, 1.0, [1.5, 1.5, 0.6]);
    if (!s.attr.cut) s.socket('cable_port', [1.5, h - 0.2, 1.5]);
  });

  // ------------------------------------------------------------- entrance / exit (3x3 tiles, centered on the marker)
  G.rule('Entrance', (s) => {
    const L = s.attr.theme;
    const c = s.w / 2;
    const col = L.neon[0];
    // Sleek industrial lift platform + 4 corner beacon pylons + 1 subtle hovering ring
    s.at(c - 2.4, 0, c - 2.4, 4.8, 0.22, 4.8).cyl('metal', { color: '#282b32', pattern: 'panels' });
    s.at(c - 2.25, 0.22, c - 2.25, 4.5, 0.04, 4.5).cyl('neon', { color: col, emit: 2.1 });
    s.at(c - 2.0, 0.22, c - 2.0, 4.0, 0.08, 4.0).cyl('metal', { color: '#32353d', pattern: 'panels' });
    s.at(c - 1.15, 0.3, c - 1.15, 2.3, 0.04, 2.3).cyl('metal', { color: '#22252c' });
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = c + dx * 2.1, z = c + dz * 2.1;
      s.at(x - 0.16, 0, z - 0.16, 0.32, 2.35, 0.32).cyl('metal', { color: '#383b44' });
      s.at(x - 0.2, 0.8, z - 0.2, 0.4, 0.14, 0.4).cyl('metal', { color: '#24272f' });
      s.at(x - 0.12, 2.35, z - 0.12, 0.24, 0.24, 0.24).sphere('neon', { color: col, emit: 2.8 });
    }
    const hp0 = holoSeed(s, [4, 6, 0]);
    s.at(c - 1.45, 2.35, c - 1.45, 2.9, 0.08, 2.9).cyl('holo', { color: col, emit: 1.7, p0: hp0 });
    s.light(col, 12, 1.5, [c, 2.5, c]);
  });
  G.rule('Exit', (s) => {
    const L = s.attr.theme;
    const next = s.attr.nextLook;
    const col = next ? next.neon[0] : L.accent;
    const c = s.w / 2;
    const B = G.level.BASE;
    // stairwell: cut the floor away, then build the steps inside the hole
    const x0 = c - 1.5, z0 = c - 2.4, w = 3.0, d = 4.8;
    s.at(x0, -B + 0.4, z0, w, B + 0.2, d).carve();
    const steps = 8;
    for (let i = 0; i < steps; i++) {
      const y = -(i + 1) * ((B - 0.5) / steps);
      s.at(x0, y, z0 + i * (d / steps), w, 0.18, d / steps + 0.02).box('metal', { color: '#3a3c42', pattern: 'panels' });
    }
    s.at(x0 + 0.1, -B + 0.45, z0 + 0.1, w - 0.2, 0.05, d - 0.2).neon(col, { emit: 3 });
    // rim
    s.at(x0 - 0.15, 0, z0 - 0.15, w + 0.3, 0.06, 0.15).neon(col, { emit: 2.5 });
    s.at(x0 - 0.15, 0, z0 + d, w + 0.3, 0.06, 0.15).neon(col, { emit: 2.5 });
    s.at(x0 - 0.15, 0, z0, 0.15, 0.06, d).neon(col, { emit: 2.5 });
    s.at(x0 + w, 0, z0, 0.15, 0.06, d).neon(col, { emit: 2.5 });
    // Clean architectural descent gate + single crisp sign header (0 floating holos)
    s.at(x0 - 0.44, 0, z0 - 0.44, 0.38, 3.5, 0.38).box('metal', { color: L.trim, pattern: 'panels' });
    s.at(x0 + w + 0.06, 0, z0 - 0.44, 0.38, 3.5, 0.38).box('metal', { color: L.trim, pattern: 'panels' });
    s.at(x0 - 0.28, 0.2, z0 - 0.48, 0.07, 3.1, 0.06).neon(col, { emit: 2.4 });
    s.at(x0 + w + 0.21, 0.2, z0 - 0.48, 0.07, 3.1, 0.06).neon(col, { emit: 2.4 });
    s.at(x0 - 0.5, 3.5, z0 - 0.48, w + 1.0, 0.56, 0.46).box('metal', { color: L.trim, pattern: 'panels' });
    s.at(x0 - 0.32, 3.44, z0 - 0.36, w + 0.64, 0.06, 0.22).neon(col, { emit: 2.8 });
    s.at(x0 - 0.2, 3.6, z0 - 0.52, w + 0.4, 0.36, 0.06).box('sign', { color: col, emit: 3.0 });
    s.light(col, 10, 2.0, [c, -1.5, c]);
    s.light(col, 12, 1.2, [c, 2.5, z0 - 1]);
  });

  // the hub's descent elevator: scope is centered on the plaza, 14 x 30 x 14
  G.rule('HubElevator', (s) => {
    const c = s.w / 2;
    const col = '#05d9e8', hot = '#ff2a6d';
    s.at(c - 6.5, 0, c - 6.5, 13, 0.3, 13).cyl('metal', { color: '#24262e' });
    s.at(c - 6.6, 0.3, c - 6.6, 13.2, 0.05, 13.2).cyl('neon', { color: col, emit: 1.4 });
    s.at(c - 6.2, 0.3, c - 6.2, 12.4, 0.08, 12.4).cyl('metal', { color: '#2a2c34' });
    // glass shaft with rings, pylons and a crown
    s.at(c - 3.2, 0.3, c - 3.2, 6.4, 26, 6.4).cyl('glass', { color: '#08202c', win: 1.2, lit: 0.55 });
    for (let i = 0; i < 6; i++) s.at(c - 3.35, 2 + i * 4.4, c - 3.35, 6.7, 0.18, 6.7).cyl('neon', { color: i % 2 ? hot : col, emit: 2.2 });
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      s.at(c + dx * 4.3 - 0.4, 0, c + dz * 4.3 - 0.4, 0.8, 28, 0.8).box('metal', { color: '#30323a' });
      s.at(c + dx * 4.3 - 0.1, 0.5, c + dz * 4.3 - 0.45, 0.2, 27, 0.06).neon(col, { emit: 1.8 });
    }
    s.at(c - 5, 28, c - 5, 10, 1.2, 10).box('metal', { color: '#24262e' });
    s.at(c - 5.1, 28.4, c - 5.1, 10.2, 0.2, 10.2).neon(hot, { emit: 2.5 });
    // 'DESCENT' sign boards on the crown
    s.at(c - 4, 29.4, c + 4.6, 8, 2.2, 0.3).box('sign', { color: hot, emit: 3.2 });
    s.at(c - 4, 29.4, c - 4.9, 8, 2.2, 0.3).box('sign', { color: col, emit: 3.2 });
    // the gate on the +z side, facing the plaza approach
    s.at(c - 1.8, 0.3, c + 3.0, 0.4, 4.2, 0.6).box('metal', { color: '#30323a' });
    s.at(c + 1.4, 0.3, c + 3.0, 0.4, 4.2, 0.6).box('metal', { color: '#30323a' });
    s.at(c - 1.8, 4.5, c + 3.0, 3.6, 0.6, 0.6).box('metal', { color: '#30323a' });
    s.at(c - 1.4, 0.35, c + 3.2, 2.8, 4.1, 0.05).box('holo', { color: col, emit: 1.5, p0: 7 * 1000 + 42 });
    // terminal kiosk in front of the gate
    s.at(c + 2.4, 0.3, c + 4.6, 1.2, 1.2, 0.8).box('metal', { color: '#1e2028' });
    s.at(c + 2.5, 1.5, c + 4.9, 1.0, 0.8, 0.08).box('screen', { color: col, emit: 2.0 });
    s.light(col, 22, 2.0, [c, 4, c + 6]);
    s.light(hot, 30, 1.4, [c, 30, c]);
  });

  G.rule('PathMark', (s) => {
    s.at(s.w / 2 - 0.25, 0.01, s.d / 2 - 0.25, 0.5, 0.04, 0.5).neon(s.attr.theme.accent, { emit: 1.8 });
  });
}
