// The hub: a low-rise district from the city generator with a plaza cleared
// around the descent elevator. The player returns here between descents.

import { compileRules, Shape, posSeed } from '../grammar.js';
import { loadCustomGrammars, installCustomComponent } from '../grammar_components.js';
import { cachedFetchText } from '../asset_cache.js';
import { Scene, layoutCity } from '../city.js';
import { NavGrid } from './nav.js';
import { THEME_BY_ID } from './themes.js';

export const HUB = { block: 40, street: 12, sidewalk: 3, radius: 1, plaza: 30, extent: 96 };

let cityGrammar = null;
export function getCityGrammar() { return cityGrammar; }
export async function loadCityGrammar() {
  if (cityGrammar) return cityGrammar;
  const [src, customComps] = await Promise.all([
    cachedFetchText('src/rules.js'),
    loadCustomGrammars(null, 'city'),
  ]);
  if (!src) throw new Error('Failed to load src/rules.js');
  const g = compileRules(src);
  if (Array.isArray(customComps)) {
    for (const comp of customComps) installCustomComponent(g, comp);
  }
  cityGrammar = g;
  return cityGrammar;
}

// Returns { prims, lights, nav, interact: {elevator:[x,z]}, spawn: [x,z] }
export function buildHub(seed, levelGrammar) {
  const scene = new Scene();
  scene.setGrammar(cityGrammar);
  const P = HUB.block + HUB.street;
  let lots = layoutCity({ seed: seed ^ 0x5a5a, radius: HUB.radius, block: HUB.block, street: HUB.street, sidewalk: HUB.sidewalk, density: 0.95, heightScale: 0.22 }, cityGrammar.types, cityGrammar.typeWeights);
  // clear the plaza around the central crossing
  lots = lots.filter((l) => Math.hypot(l.x, l.z) - Math.hypot(l.w, l.d) / 2 > HUB.plaza);
  // 4 freestanding hologram monuments framing the hub plaza & descent elevator
  const hubHolos = [
    { type: 'HoloColumn',   x: -11, z:  13, w: 3.6, d: 3.6, height: 11, rot:   0, seed: 711, hue: 0.52 },
    { type: 'HoloOrb',      x:  11, z:  13, w: 4.0, d: 4.0, height: 10, rot:   0, seed: 722, hue: 0.92 },
    { type: 'HoloRings',    x: -14, z: -10, w: 4.2, d: 4.2, height: 12, rot:  45, seed: 733, hue: 0.84 },
    { type: 'HoloMonument', x:  14, z: -10, w: 4.0, d: 4.0, height: 12, rot: -45, seed: 744, hue: 0.56 },
  ];
  let hid = 9000;
  for (const h of hubHolos) lots.push(Object.assign({ id: hid++, detail: 1, lit: 0.6 }, h));
  scene.lots = lots;
  const { prims, lights } = scene.assemble();

  // elevator + a ring of market stalls (level grammar, market look)
  const em = { grammar: levelGrammar, prims: [], lights: [], anchors: [], lotId: 0, maxPrims: 20000, truncated: false };
  const market = THEME_BY_ID.market;
  const base = { theme: market.look, themeId: market.id, props: market.props };
  const el = new Shape(em, [-7, 0, -7], 0, [14, 30, 14], Object.assign({}, base), 0, 0);
  el.seed = posSeed(el.center(), 0, 1);
  levelGrammar.invoke('HubElevator', el);
  const stalls = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    if (Math.abs(Math.sin(a)) < 0.3 && Math.cos(a) > 0) continue; // keep the approach to the gate open
    const r = 19;
    const cx = Math.sin(a) * r, cz = Math.cos(a) * r;
    const t = new Shape(em, [cx - 1.5, 0, cz - 1.5], 0, [3, 4.5, 3], Object.assign({ slot: 'wall' }, base), 0, 0);
    const s = t.rotate((a * 180) / Math.PI); // back of the stall faces outward
    s.seed = posSeed(s.center(), 0, 9 + i);
    levelGrammar.invoke('Stall', s);
    stalls.push([cx, cz]);
  }
  for (const p of em.prims) prims.push(p);
  for (const l of em.lights) lights.push(l);

  // walkability: streets and plaza, minus building footprints, stalls and the elevator
  const E = HUB.extent;
  const nav = new NavGrid(-E, -E, 2 * E, 2 * E, 1, 0);
  nav.walk.fill(1);
  const block = (x0, z0, x1, z1) => {
    for (let z = Math.max(0, Math.floor(z0 + E)); z < Math.min(nav.h, Math.ceil(z1 + E)); z++) {
      for (let x = Math.max(0, Math.floor(x0 + E)); x < Math.min(nav.w, Math.ceil(x1 + E)); x++) nav.walk[nav.idx(x, z)] = 0;
    }
  };
  for (const l of lots) block(l.x - l.w / 2 - 0.4, l.z - l.d / 2 - 0.4, l.x + l.w / 2 + 0.4, l.z + l.d / 2 + 0.4);
  for (const [x, z] of stalls) block(x - 1.6, z - 1.6, x + 1.6, z + 1.6);
  for (let z = 0; z < nav.h; z++) {
    for (let x = 0; x < nav.w; x++) {
      const [px, pz] = nav.center(x, z);
      if (Math.hypot(px, pz) < 6.4) nav.walk[nav.idx(x, z)] = 0; // elevator base
      if (px > 1.8 && px < 4.2 && pz > 3.8 && pz < 5.8) nav.walk[nav.idx(x, z)] = 0; // terminal kiosk
    }
  }
  // edge of the map: stay within the district
  for (let z = 0; z < nav.h; z++) for (let x = 0; x < nav.w; x++) if (x < 2 || z < 2 || x >= nav.w - 2 || z >= nav.h - 2) nav.walk[nav.idx(x, z)] = 0;

  return { prims, lights, nav, lots, stalls, elevator: [0, 7.5], terminal: [3, 6.5], spawn: [0, 16], P };
}
