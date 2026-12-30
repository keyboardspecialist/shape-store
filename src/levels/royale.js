// Street Royale arena generator: a multi-block cyberpunk city district with
// cleared central plaza, radiating boulevards & alleys, hologram monuments,
// plasma perimeter rails, black-market supply kiosk, smashable street props,
// and verified flood-filled street spawn points for escalating enemy waves.

import { Shape, posSeed } from '../grammar.js';
import { Scene, layoutCity } from '../city.js';
import { mulberry } from './layout.js';
import { NavGrid } from './nav.js';
import { THEME_BY_ID } from './themes.js';

export const ROYALE = { block: 28, street: 14, sidewalk: 2.5, radius: 1, plaza: 14, extent: 52 };

export function buildRoyaleArena(seed, cityGrammar, levelGrammar) {
  const R = mulberry((seed ^ 0x4f1bbcdc) >>> 0);
  const scene = new Scene();
  scene.setGrammar(cityGrammar);

  const P = ROYALE.block + ROYALE.street;
  const E = ROYALE.extent;
  let lots = layoutCity({
    seed: (seed ^ 0x51a7) >>> 0,
    radius: ROYALE.radius,
    block: ROYALE.block,
    street: ROYALE.street,
    sidewalk: ROYALE.sidewalk,
    density: 0.76,
    heightScale: 0.34,
  }, cityGrammar.types, cityGrammar.typeWeights);

  // Clear the central combat plaza and keep outer perimeter streets open for flanking
  lots = lots.filter((l) => {
    const dist = Math.hypot(l.x, l.z) - Math.hypot(l.w, l.d) * 0.5;
    if (dist < ROYALE.plaza) return false;
    // Trim overly massive lots that spill too close to the exact arena rim
    if (Math.abs(l.x) + l.w * 0.5 > E - 3 || Math.abs(l.z) + l.d * 0.5 > E - 3) {
      // Keep distant skyline towers outside the barrier for visual depth!
      return Math.abs(l.x) - l.w * 0.5 > E + 2 || Math.abs(l.z) - l.d * 0.5 > E + 2;
    }
    return true;
  });

  // 4 freestanding hologram monuments framing the central plaza
  const holoMonuments = [
    { type: 'HoloColumn',    x: -11.5, z: -11.5, w: 3.4, d: 3.4, height: 12, rot:   0, seed: (seed + 11) | 0, hue: 0.52 },
    { type: 'HoloOrb',       x:  11.5, z: -11.5, w: 3.8, d: 3.8, height: 11, rot:   0, seed: (seed + 22) | 0, hue: 0.92 },
    { type: 'HoloRings',     x: -11.5, z:  11.5, w: 3.8, d: 3.8, height: 12, rot:  45, seed: (seed + 33) | 0, hue: 0.84 },
    { type: 'HoloBillboard', x:  11.5, z:  11.5, w: 5.0, d: 3.2, height: 11, rot: -45, seed: (seed + 44) | 0, hue: 0.35 },
  ];
  let hid = 9100;
  for (const h of holoMonuments) lots.push(Object.assign({ id: hid++, detail: 1, lit: 0.65 }, h));

  scene.lots = lots;
  const { prims, lights } = scene.assemble();

  // Level-grammar street fixtures: central Black-Market Supply Kiosk + plasma arena perimeter rails
  const em = { grammar: levelGrammar, prims: [], lights: [], anchors: [], lotId: 0, maxPrims: 16000, truncated: false };
  const market = THEME_BY_ID.market;
  const base = { theme: market.look, themeId: market.id, props: market.props };

  // Supply Kiosk at (0, -5.5) with glowing pad & terminal
  const kScope = new Shape(em, [-2.5, 0, -8.0], 0, [5, 5, 5], Object.assign({}, base), 0, 0);
  kScope.seed = posSeed(kScope.center(), 0, 17);
  kScope.at(0.5, 0, 0.5, 4.0, 0.16, 4.0).cyl('metal', { color: '#1b1f2a' });
  kScope.at(0.4, 0.16, 0.4, 4.2, 0.05, 4.2).cyl('neon', { color: '#ffd02a', emit: 2.5 });
  kScope.at(1.7, 0.16, 1.8, 1.6, 1.3, 1.0).box('metal', { color: '#222634' });
  kScope.at(1.85, 1.46, 2.25, 1.3, 0.9, 0.10).box('screen', { color: '#05d9e8', emit: 2.2 });
  kScope.at(1.9, 2.55, 2.2, 1.2, 1.2, 0.12).box('holo', { color: '#ffd02a', emit: 2.4, p0: 5 * 1000 + 77 });
  kScope.light('#ffd02a', 14, 1.5, [2.5, 2.8, 2.5]);

  // Glowing cyberpunk perimeter barrier around [-E+2 .. E-2] so the combat ring is crystal clear
  const B = E - 2;
  const pScope = new Shape(em, [-B, 0, -B], 0, [B * 2, 4, B * 2], Object.assign({}, base), 0, 0);
  const segLen = 2 * B;
  // Low crimson plasma rails along all 4 sides
  pScope.at(0, 0.15, 0, segLen, 0.14, 0.18).neon('#ff2a6d', { emit: 2.8 });
  pScope.at(0, 0.85, 0, segLen, 0.08, 0.12).neon('#ff2a6d', { emit: 2.2 });
  pScope.at(0, 0.15, segLen - 0.18, segLen, 0.14, 0.18).neon('#ff2a6d', { emit: 2.8 });
  pScope.at(0, 0.85, segLen - 0.12, segLen, 0.08, 0.12).neon('#ff2a6d', { emit: 2.2 });
  pScope.at(0, 0.15, 0, 0.18, 0.14, segLen).neon('#ff2a6d', { emit: 2.8 });
  pScope.at(0, 0.85, 0, 0.12, 0.08, segLen).neon('#ff2a6d', { emit: 2.2 });
  pScope.at(segLen - 0.18, 0.15, 0, 0.18, 0.14, segLen).neon('#ff2a6d', { emit: 2.8 });
  pScope.at(segLen - 0.12, 0.85, 0, 0.12, 0.08, segLen).neon('#ff2a6d', { emit: 2.2 });
  // Pylon posts every 14 m along perimeter
  for (let d = 0; d <= segLen + 0.1; d += 14) {
    const clamped = Math.min(d, segLen);
    for (const [px, pz] of [[clamped, 0], [clamped, segLen], [0, clamped], [segLen, clamped]]) {
      pScope.at(px - 0.25, 0, pz - 0.25, 0.5, 2.2, 0.5).box('metal', { color: '#222430' });
      pScope.at(px - 0.18, 2.2, pz - 0.18, 0.36, 0.28, 0.36).sphere('neon', { color: '#ff2a6d', emit: 3.0 });
    }
  }

  for (const p of em.prims) prims.push(p);
  for (const l of em.lights) lights.push(l);

  // Build 1 m NavGrid across [-E, E] and block building footprints + kiosk + perimeter border
  const nav = new NavGrid(-E, -E, 2 * E, 2 * E, 1, 0);
  nav.walk.fill(1);
  const block = (x0, z0, x1, z1) => {
    for (let z = Math.max(0, Math.floor(z0 + E)); z < Math.min(nav.h, Math.ceil(z1 + E)); z++) {
      for (let x = Math.max(0, Math.floor(x0 + E)); x < Math.min(nav.w, Math.ceil(x1 + E)); x++) {
        nav.walk[nav.idx(x, z)] = 0;
      }
    }
  };
  for (const l of lots) {
    // Only block footprints inside the arena
    if (Math.abs(l.x) - l.w * 0.5 > E || Math.abs(l.z) - l.d * 0.5 > E) continue;
    block(l.x - l.w * 0.5 - 0.45, l.z - l.d * 0.5 - 0.45, l.x + l.w * 0.5 + 0.45, l.z + l.d * 0.5 + 0.45);
  }
  // Block supply kiosk console base (keep surrounding ring walkable)
  block(-1.2, -6.5, 1.2, -4.5);
  // Perimeter rim
  for (let z = 0; z < nav.h; z++) {
    for (let x = 0; x < nav.w; x++) {
      if (x < 3 || z < 3 || x >= nav.w - 3 || z >= nav.h - 3) nav.walk[nav.idx(x, z)] = 0;
    }
  }

  // Flood-fill reachability from (0, 2) so spawns & props NEVER land inside enclosed pockets
  const reach = new Uint8Array(nav.w * nav.h);
  const [sx, sz] = nav.toCell(0, 2);
  const q = [[sx, sz]];
  reach[nav.idx(sx, sz)] = 1;
  for (let qi = 0; qi < q.length; qi++) {
    const [cx, cz] = q[qi];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= nav.w || nz >= nav.h) continue;
      const id = nav.idx(nx, nz);
      if (reach[id] || !nav.walk[id]) continue;
      reach[id] = 1;
      q.push([nx, nz]);
    }
  }
  // Clear unreachable pockets from nav too
  for (let i = 0; i < nav.walk.length; i++) if (!reach[i]) nav.walk[i] = 0;

  // Gather candidate street spawn points (18..46 m from center, open 3x3 clearance)
  const cand = [];
  for (let z = 5; z < nav.h - 5; z += 3) {
    for (let x = 5; x < nav.w - 5; x += 3) {
      const [wx, wz] = nav.center(x, z);
      const dist = Math.hypot(wx, wz);
      if (dist < 17 || dist > E - 6) continue;
      if (nav.fits(wx, wz, 1.15)) cand.push([wx, wz]);
    }
  }
  // Shuffle deterministically and pick up to 28 well-distributed street spawn points
  for (let i = cand.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [cand[i], cand[j]] = [cand[j], cand[i]];
  }
  const spawns = [];
  for (const pt of cand) {
    if (spawns.length >= 28) break;
    if (spawns.every(([ox, oz]) => Math.hypot(ox - pt[0], oz - pt[1]) >= 8.5)) spawns.push(pt);
  }
  if (!spawns.length) spawns.push([0, 22], [22, 0], [0, -22], [-22, 0]);

  // Scatter smashable/explosive street physics props (barrels, explosive drums, crates, metal crates)
  const bodies = [];
  const PROP_POOL = [
    ['explosive', [0.88, 0.24, 0.14], [0.40, 0.50, 0.40]],
    ['barrel',    [0.36, 0.36, 0.38], [0.40, 0.55, 0.40]],
    ['toxic',     [0.32, 0.78, 0.24], [0.40, 0.55, 0.40]],
    ['crate',     [0.48, 0.35, 0.21], [0.46, 0.42, 0.46]],
    ['metalcrate',[0.24, 0.30, 0.38], [0.46, 0.42, 0.46]],
  ];
  for (let k = 0; k < 120 && bodies.length < 34; k++) {
    const x = (R() * 2 - 1) * (E - 7);
    const z = (R() * 2 - 1) * (E - 7);
    if (Math.hypot(x, z) < 8) continue;
    if (!nav.fits(x, z, 0.95)) continue;
    if (bodies.some((b) => Math.hypot(b.c[0] - x, b.c[2] - z) < 3.4)) continue;
    const [kind, color, half] = PROP_POOL[Math.floor(R() * PROP_POOL.length)];
    bodies.push({ kind, c: [x, half[1], z], h: half, yaw: R() * 6.28, color });
  }

  return {
    prims,
    lights,
    nav,
    bodies,
    spawns,
    lots,
    kiosk: [0, -4.0],
    supplyPos: [0, -1.6],
    spawn: [0, 2.5],
    P,
    extent: E,
    arenaR: B,
  };
}
