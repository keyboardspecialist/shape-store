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
    s.box('floor', { color: L.floorColor, floorPattern: pat, wet: L.wet, emit: pat === 'polished' ? 3 : pat === 'hex' ? 1.4 : 1.5 });
    if (corr) {
      // corridor lighting every three tiles
      s.top().eachCell((c) => c.light(L.light, 9, 0.7, [c.w / 2, 2.8, c.d / 2]), 3 * T);
    }
  });

  // ------------------------------------------------------------- walls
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
  G.rule('Pillar', (s) => {
    const L = s.attr.theme;
    const h = s.attr.cut ? CUT : WALL;
    s.extrude(h).box(L.wall, { color: wallColor(s), pattern: L.wallPattern });
    if (s.attr.cut) s.at(0, h, 0, s.w, 0.06, s.d).neon(neonOf(s, 0), { emit: 1.6 });
    else s.at(-0.08, h, -0.08, s.w + 0.16, 0.18, s.d + 0.16).box('metal', { color: L.trim });
  });

  // wall decoration: one cell is a [T, h, 0] piece of the inner wall face (room side is -z)
  const inner = (c, x, y, w, h, d) => c.at(x, y, -d, w, h, d);
  G.rule('WallDeco_default', (c) => {
    if (c.attr.zone === 'corridor' && c.ix % 3 === 1) inner(c, c.w / 2 - 0.3, 3.0, 0.6, 0.15, 0.15).neon(c.attr.theme.light, { emit: 2.5 });
  });
  G.rule('WallDeco_drains', (c) => {
    const L = c.attr.theme;
    // a pipe runs the length of the wall; stained water line; green strip lights
    inner(c, 0, 3.3, c.w, 0.36, 0.36).cyl('metal', { axis: 'x', color: '#4a5048' });
    if (c.ix % 4 === 0) inner(c, 0.1, 0, 0.3, 3.3, 0.3).cyl('metal', { color: '#3a403a' });
    if (c.chance(0.35)) inner(c, 0.4, 0.25, c.w - 0.8, 0.06, 0.06).neon(neonOf(c, 0), { emit: 2.5 });
    if (c.chance(0.14)) {
      const hc = neonOf(c, 0);
      inner(c, c.w / 2 - 0.55, 1.5, 1.1, 1.1, 0.14).box('holo', { color: hc, emit: 1.7, p0: holoSeed(c) });
    }
    if (c.attr.zone === 'corridor' && c.ix % 3 === 1) inner(c, c.w / 2 - 0.25, 2.6, 0.5, 0.2, 0.2).neon(L.light, { emit: 2.5 });
  });
  G.rule('WallDeco_market', (c) => {
    const L = c.attr.theme;
    if (c.chance(0.5)) inner(c, 0.25, 0, c.w - 0.5, 2.4, 0.12).box('metal', { color: c.choose(['#6a4a3a', '#3a4a5a', '#5a3a4a']), pattern: 'corrugated' });
    if (c.chance(0.24)) {
      const hc = neonOf(c);
      if (c.chance(0.4)) {
        // Wall-mounted translucent round holo column
        inner(c, c.w / 2 - 0.36, 1.35, 0.72, 2.1, 0.72).cyl('holo', { color: hc, emit: 2.2, p0: holoSeed(c) });
        inner(c, c.w / 2 - 0.4, 1.28, 0.8, 0.08, 0.8).cyl('neon', { color: hc, emit: 2.4 });
      } else {
        // Floating translucent market holo banner
        inner(c, 0.35, 2.35, c.w - 0.7, 1.35, 0.16).box('holo', { color: hc, emit: 2.2, p0: holoSeed(c) });
      }
    } else if (c.chance(0.32)) {
      inner(c, 0.4, 3.0, c.w - 0.8, 0.7, 0.15).box('sign', { color: neonOf(c), emit: 2.2 });
    }
    // string lights along the top
    for (let i = 0; i < 4; i++) inner(c, 0.3 + i * 0.75, 3.9 - (i % 2) * 0.12, 0.12, 0.12, 0.12).neon(neonOf(c, i + c.ix), { emit: 3 });
    if (c.ix % 3 === 1) c.light(L.light, 7, 0.5, [c.w / 2, 3.4, -1]);
  });
  G.rule('WallDeco_vault', (c) => {
    inner(c, 0, 0, 0.08, c.h, 0.1).neon(neonOf(c, 0), { emit: 2.2 });
    if (c.chance(0.24)) {
      const hc = neonOf(c, 0);
      if (c.chance(0.45)) {
        // Wall-mounted floating holo data orb
        inner(c, c.w / 2 - 0.48, 1.9, 0.96, 0.96, 0.96).sphere('holo', { color: hc, emit: 2.2, p0: holoSeed(c, [0, 2, 4]) });
      } else {
        inner(c, 0.55, 1.6, 1.9, 1.25, 0.12).box('holo', { color: hc, emit: 2.0, p0: holoSeed(c) });
      }
    } else if (c.chance(0.25)) {
      inner(c, 0.7, 1.4, 1.6, 0.9, 0.08).box('screen', { color: neonOf(c, 0), emit: 1.6 });
    }
    if (c.attr.zone === 'corridor' && c.ix % 3 === 1) c.light(c.attr.theme.light, 8, 0.6, [c.w / 2, 3, -1]);
  });
  G.rule('WallDeco_foundry', (c) => {
    inner(c, 0, 0, c.w, 0.55, 0.08).box('metal', { pattern: 'hazard' });
    if (c.chance(0.2)) {
      const hc = neonOf(c, 0);
      inner(c, 0.5, 1.9, 2.0, 1.2, 0.14).box('holo', { color: hc, emit: 2.0, p0: holoSeed(c) });
    } else if (c.chance(0.3)) {
      const v = inner(c, 0.6, 2.2, 1.8, 1.1, 0.15);
      v.box('dark');
      for (let i = 0; i < 4; i++) inner(c, 0.65, 2.3 + i * 0.25, 1.7, 0.06, 0.2).box('metal', { color: '#5a5650' });
    }
    if (c.ix % 3 === 1) {
      inner(c, c.w / 2 - 0.3, 3.4, 0.6, 0.25, 0.3).neon(neonOf(c, 0), { emit: 2.5 });
      c.light(c.attr.theme.light, 8, 0.6, [c.w / 2, 3.2, -1]);
    }
  });
  G.rule('WallDeco_arcology', (c) => {
    if (c.chance(0.55)) inner(c, 0.3, 0.6, c.w - 0.6, 3.0, 0.08).box('glass', { color: '#1a3a40', win: 1.5, lit: 0.6 });
    if (c.chance(0.2)) {
      const hc = neonOf(c, 0);
      inner(c, c.w / 2 - 0.45, 1.5, 0.9, 1.9, 0.9).cyl('holo', { color: hc, emit: 2.1, p0: holoSeed(c) });
    }
    inner(c, 0, c.h - 0.4, c.w, 0.08, 0.2).neon(neonOf(c, 0), { emit: 1.8 });
    if (c.ix % 3 === 1) c.light(c.attr.theme.light, 9, 0.5, [c.w / 2, 3.4, -1]);
  });
  G.rule('WallDeco_chapel', (c) => {
    inner(c, 0, 0, 0.45, c.h, 0.35).box('concrete', { color: '#1e1824' });
    inner(c, 0.17, 0.5, 0.1, c.h - 1.2, 0.1).neon(neonOf(c, 0), { emit: 2 });
    if (c.chance(0.32)) {
      const hc = neonOf(c, 1);
      if (c.chance(0.45)) inner(c, c.w / 2 - 0.35, 1.6, 0.7, 2.0, 0.7).cyl('holo', { color: hc, emit: 2.2, p0: holoSeed(c) });
      else inner(c, c.w / 2 - 0.5, 2.1, 1.0, 1.2, 0.12).box('holo', { color: hc, emit: 2.1, p0: holoSeed(c) });
    }
    if (c.ix % 3 === 2) c.light(c.attr.theme.light, 7, 0.5, [c.w / 2, 3, -1]);
  });

  // ------------------------------------------------------------- doors
  G.rule('Door', (s) => {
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

  // ------------------------------------------------------------- rooms
  G.rule('Room', (s) => {
    const L = s.attr.theme, r = s.attr.room, P = s.attr.props;
    // ceiling-less lighting on a 3-tile grid over the room's tiles
    for (const [x, z] of r.tiles) {
      if ((x - r.x) % 3 !== 1 || (z - r.z) % 3 !== 1) continue;
      s.light(r.role === 'vault' ? L.accent : L.light, 13, 0.55, [(x - r.x + 0.5) * T, 6.0, (z - r.z + 0.5) * T]);
    }
    let firstCenter = true;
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
  });
  G.rule('SludgeVat', (s) => {
    s.at(0.15, 0, 0.15, 2.7, 1.0, 2.7).cyl('metal', { color: '#3a403a', pattern: 'rust' });
    s.at(0.35, 1.0, 0.35, 2.3, 0.04, 2.3).cyl('neon', { color: '#6aff2a', emit: 2.2 });
    s.at(0.05, 0.95, 0.05, 2.9, 0.12, 2.9).cyl('metal', { color: '#2a2e2a' });
    s.at(0.35, 1.0, 0.35, 2.3, 0.04, 2.3).cyl('neon', { color: '#6aff2a', emit: 2.2 });
    s.light('#6aff2a', 9, 1.2, [T / 2, 1.8, T / 2]);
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
    s.at(0.5, 0, T - 1.2, 2.0, 0.9, 0.9).box('metal', { color: '#1a1e28' });
    s.at(0.7, 0.9, T - 0.6, 1.6, 1.0, 0.08).box('screen', { color: neonOf(s, 0), emit: 1.8 });
    s.at(0.9, 2.0, T - 1.0, 1.2, 0.7, 0.05).box('holo', { color: neonOf(s, 2), emit: 1.7, p0: s.randi(0, 7) * 1000 + s.randi(1, 999) });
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
    s.at(0.4, 0, 0.4, 2.2, 0.3, 2.2).cyl('metal', { color: '#1a2030' });
    s.at(0.7, 0.3, 0.7, 1.6, h, 1.6).cyl('glass', { color: '#0a2a40', win: 0.6, lit: 0.8 });
    for (let i = 0; i < 3; i++) s.at(0.6, 0.8 + i * 0.95, 0.6, 1.8, 0.08, 1.8).cyl('neon', { color: neonOf(s, i), emit: 2.5 });
    if (!s.attr.cut) {
      const hc = neonOf(s, 0);
      s.at(0.75, 0.3 + h + 0.15, 0.75, 1.5, 1.5, 1.5).sphere('holo', { color: hc, emit: 2.4, p0: holoSeed(s, [0, 4, 2]) });
    }
    s.light(L.accent, 12, 1.4, [T / 2, 2.4, T / 2]);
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
    s.at(0.5, 0, T - 0.9, 2.0, tall(s, 3.2), 0.6).box('concrete', { color: '#1a1420' });
    s.at(0.7, 0, T - 1.3, 1.6, 0.5, 0.5).box('concrete', { color: '#2a2030' });
    if (!s.attr.cut) s.at(1.0, 1.6, T - 0.98, 1.0, 1.0, 0.08).box('holo', { color: c, emit: 2.4, p0: s.randi(0, 7) * 1000 + s.randi(1, 999) });
    s.at(0.9, 0.5, T - 1.2, 1.2, 0.06, 0.3).neon('#ffb05a', { emit: 3 });
    s.light(c, 6, 0.9, [T / 2, 1.8, T - 1.6]);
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

  // ------------------------------------------------------------- entrance / exit (3x3 tiles, centered on the marker)
  G.rule('Entrance', (s) => {
    const L = s.attr.theme;
    const c = s.w / 2;
    const col = L.neon[0];
    s.at(c - 2.4, 0, c - 2.4, 4.8, 0.2, 4.8).cyl('metal', { color: '#2a2c32' });
    s.at(c - 2.25, 0.2, c - 2.25, 4.5, 0.03, 4.5).cyl('neon', { color: col, emit: 2.2 });
    s.at(c - 2.0, 0.2, c - 2.0, 4.0, 0.06, 4.0).cyl('metal', { color: '#30323a' });
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = c + dx * 2.1, z = c + dz * 2.1;
      s.at(x - 0.15, 0, z - 0.15, 0.3, 2.4, 0.3).cyl('metal', { color: '#3a3c44' });
      s.at(x - 0.12, 2.4, z - 0.12, 0.24, 0.24, 0.24).sphere('neon', { color: col, emit: 3 });
    }
    const hp0 = holoSeed(s, [4, 6, 0]);
    s.at(c - 0.22, 0.26, c - 0.22, 0.44, 6.8, 0.44).cyl('holo', { color: col, emit: 1.5, p0: hp0 });
    s.at(c - 1.35, 1.8, c - 1.35, 2.7, 0.12, 2.7).cyl('holo', { color: col, emit: 2.0, p0: hp0 });
    s.at(c - 0.95, 3.4, c - 0.95, 1.9, 0.10, 1.9).cyl('holo', { color: L.accent, emit: 2.1, p0: hp0 });
    s.light(col, 12, 1.6, [c, 2.5, c]);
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
      s.at(x0, y, z0 + i * (d / steps), w, 0.18, d / steps + 0.02).box('metal', { color: '#3a3c42' });
    }
    s.at(x0 + 0.1, -B + 0.45, z0 + 0.1, w - 0.2, 0.05, d - 0.2).neon(col, { emit: 3 });
    // rim
    s.at(x0 - 0.15, 0, z0 - 0.15, w + 0.3, 0.06, 0.15).neon(col, { emit: 2.5 });
    s.at(x0 - 0.15, 0, z0 + d, w + 0.3, 0.06, 0.15).neon(col, { emit: 2.5 });
    s.at(x0 - 0.15, 0, z0, 0.15, 0.06, d).neon(col, { emit: 2.5 });
    s.at(x0 + w, 0, z0, 0.15, 0.06, d).neon(col, { emit: 2.5 });
    // a gate frame over the top of the stairs
    s.at(x0 - 0.4, 0, z0 - 0.4, 0.3, 3.4, 0.3).box('metal', { color: L.trim });
    s.at(x0 + w + 0.1, 0, z0 - 0.4, 0.3, 3.4, 0.3).box('metal', { color: L.trim });
    s.at(x0 - 0.4, 3.4, z0 - 0.4, w + 0.8, 0.4, 0.3).box('metal', { color: L.trim });
    s.at(x0 - 0.2, 3.45, z0 - 0.45, w + 0.4, 0.3, 0.05).box('sign', { color: col, emit: 3 });
    // Floating translucent hologram banner & beacon orb above the descent gate
    const exHp0 = holoSeed(s, [4, 0, 6]);
    s.at(x0 - 0.05, 3.9, z0 - 0.32, w + 0.1, 1.35, 0.12).box('holo', { color: col, emit: 2.4, p0: exHp0 });
    s.at(c - 0.5, 5.45, z0 - 0.72, 1.0, 1.0, 1.0).sphere('holo', { color: col, emit: 2.6, p0: exHp0 });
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
