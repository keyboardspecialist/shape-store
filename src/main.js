import { compileRules, MATERIALS, PRIM } from './grammar.js';
import { loadCustomGrammars } from './grammar_components.js';
import { cachedFetchText } from './asset_cache.js';
import { Scene, layoutCity, layoutBlock, CITY_DEFAULTS } from './city.js';
import { buildGrid } from './accel.js';
import { createRenderer, UNIFORM_VEC4S, MAX_VBEAMS, VBEAM_FLOATS } from './renderer.js?v=0.9.44';
import { TOOLS, BRUSH_TOOLS, plan, apply, preview, planeHit } from './brush.js';
import { vkey, vunkey, DIRS } from './paint.js';
import { WEAPONS, WEAPON_IDS, WeaponSim } from './weapons.js';
import { fractureLotPrims } from './fracture.js';
import { LIFE_TOOLS, LIFE_TOOL_IDS, PROP_KINDS, CityLifeSim } from './props.js';
import { createCityGamepad, cityPadLabels } from './citypad.js';
import { createCityRadial } from './city_radial.js';
import { createCockpitRenderer } from './cockpit.js';
import { createCruiseController } from './cruise.js';

const $ = (s) => document.querySelector(s);
const BUILD_VERSION = 'v0.9.44';
if ($('#cityVer')) $('#cityVer').textContent = `SHAPE//CITY ${BUILD_VERSION}`;
const canvas = $('#gpu');
const statusEl = $('#status');

const state = {
  city: Object.assign({}, CITY_DEFAULTS),
  view: {
    resScale: 0.6, daytime: 0, exposure: 1.3, fog: 0.0035, glow: 0.035, bloom: 0.045, reflections: true,
    wet: 0.8, lit: 1, steps: 200, cell: 4, rain: true, debug: 0, fov: 60,
  },
  mode: 'select', // select | place | grab | <brush tool id> | <weapon id>
  firing: false,
  place: { type: 'Tower', w: 18, d: 18, height: 80 },
  brush: {
    radius: 1, round: true, style: 'concrete', hue: 0, detail: 1,
    floors: 12, maxFloors: 120, sign: 'billboard', roof: 'antenna', bridgeW: 1,
  },
  stroke: null, // active brush stroke
  pick: null, // last GPU pick under the cursor: {ro, rd, t, n}
  cursor: null, // brush preview box
  mouse: null,
  selected: -1,
  grab: null,
  hover: null, // ground point under cursor
};

const cam = { pos: [0, 40, -190], yaw: 0, pitch: -0.12, vel: [0, 0, 0] };

// ?embed=1: chrome-less player (X Player Card / iframes). ?poster=1 also hides the badge.
const params = new URLSearchParams(location.search);
const EMBED = params.has('embed');
const POSTER = params.has('poster');
if (EMBED) {
  document.body.classList.add('embed');
  if (POSTER) document.body.classList.add('poster');
  state.view.resScale = parseFloat(params.get('res')) || 0.5;
  state.view.steps = 160;
}
// auto-orbit while nobody is interacting (embed mode only)
let lastInput = -1e9;
for (const ev of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(ev, () => { lastInput = performance.now(); }, { passive: true });
const orbit = { a: -0.35 };
function autoOrbit(now, dt) {
  if (!EMBED || now - lastInput < 6000) return;
  orbit.a += dt * 0.045;
  const R = 175, h = 62 + 22 * Math.sin(orbit.a * 0.7);
  const target = [Math.sin(orbit.a) * R, h, -Math.cos(orbit.a) * R];
  const k = now - lastInput < 9000 ? 1 - Math.exp(-dt * 1.2) : 1; // ease back in after the user lets go
  for (let i = 0; i < 3; i++) cam.pos[i] += (target[i] - cam.pos[i]) * k;
  const yaw = Math.atan2(-cam.pos[0], -cam.pos[2]);
  const pitch = Math.atan2(30 - cam.pos[1], Math.hypot(cam.pos[0], cam.pos[2]));
  let dy = yaw - cam.yaw;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  cam.yaw += dy * k;
  cam.pitch += (pitch - cam.pitch) * k;
}
const keys = new Set();
const scene = new Scene();
let renderer = null;
let grid = null;
let dirty = true;
let lastRebuild = 0;
let nextId = 1;
let strokeCounter = 1;
let rulesSrc = '';
let defaultRules = '';

// Greedy 3D box merge for an orphaned voxel island so a collapsing tower
// topples as one solid multi-tier architectural silhouette.
function decomposeOrphan(cells, P) {
  const rem = new Map();
  for (const c of cells) rem.set(vkey(c.x, c.y, c.z), c);
  cells.sort((a, b) => (a.y - b.y) || (a.z - b.z) || (a.x - b.x));
  const boxes = [];
  for (const c of cells) {
    const k0 = vkey(c.x, c.y, c.z);
    if (!rem.has(k0)) continue;
    let x1 = c.x, z1 = c.z, y1 = c.y;
    while (rem.has(vkey(x1 + 1, c.y, c.z))) x1++;
    outerZ: while (true) {
      for (let x = c.x; x <= x1; x++) if (!rem.has(vkey(x, c.y, z1 + 1))) break outerZ;
      z1++;
    }
    outerY: while (true) {
      for (let z = c.z; z <= z1; z++) {
        for (let x = c.x; x <= x1; x++) if (!rem.has(vkey(x, y1 + 1, z))) break outerY;
      }
      y1++;
    }
    for (let y = c.y; y <= y1; y++) {
      for (let z = c.z; z <= z1; z++) {
        for (let x = c.x; x <= x1; x++) rem.delete(vkey(x, y, z));
      }
    }
    boxes.push({
      min: [c.x * P.cell, c.y * P.floor, c.z * P.cell],
      max: [(x1 + 1) * P.cell, (y1 + 1) * P.floor, (z1 + 1) * P.cell],
      vol: (x1 - c.x + 1) * (y1 - c.y + 1) * (z1 - c.z + 1),
      style: c.v.s,
      hue: c.v.h,
    });
  }
  boxes.sort((a, b) => b.vol - a.vol);
  return boxes;
}

// 3D structural stability check: detects orphaned (ungrounded) sections AND
// severely undercut upper floors, removes them from scene.paint inside the
// active undo stroke, and spawns physically toppling compound building chunks.
function collapseOrphans(erasedCells, blastCenter, blastRadius, strokeId) {
  const P = paintDims();
  const cluster = new Set();
  const q = [];
  let minY = 1e9, maxY = -1e9;
  for (const [ex, ey, ez] of erasedCells) {
    if (ey < minY) minY = ey;
    if (ey > maxY) maxY = ey;
    for (const d of DIRS) {
      const nx = ex + d[0], ny = ey + d[1], nz = ez + d[2];
      if (!scene.paint.has(nx, ny, nz)) continue;
      const k = vkey(nx, ny, nz);
      if (!cluster.has(k)) { cluster.add(k); q.push(k); }
    }
  }
  if (!q.length) return false;

  // Collect ALL connected surviving voxels in the damaged building(s) without
  // truncating tall skyscrapers mid-way (previous 4500 cap stranded upper floors!).
  const MAX_SCAN = 200000;
  for (let qi = 0; qi < q.length && cluster.size < MAX_SCAN; qi++) {
    const [x, y, z] = vunkey(q[qi]);
    for (const d of DIRS) {
      const nx = x + d[0], ny = y + d[1], nz = z + d[2];
      if (!scene.paint.has(nx, ny, nz)) continue;
      const nk = vkey(nx, ny, nz);
      if (!cluster.has(nk)) { cluster.add(nk); q.push(nk); if (cluster.size >= MAX_SCAN) break; }
    }
  }

  // Structural undercut shear: if a blast hollowed out >78% of a floor's
  // cross-section beneath a tall heavy upper section, snap the remaining
  // stressed support pillars so the upper tower heels over and topples!
  const byFloor = new Map();
  for (const k of cluster) {
    const [, y] = vunkey(k);
    let arr = byFloor.get(y);
    if (!arr) { arr = []; byFloor.set(y, arr); }
    arr.push(k);
  }
  let snapped = false;
  let hingePos = null;
  for (let y = Math.max(0, minY - 1); y <= maxY + 1; y++) {
    const cur = byFloor.get(y);
    const above = byFloor.get(y + 1);
    if (!cur || !above || cur.length === 0) continue;
    if (cur.length <= Math.max(2, Math.floor(above.length * 0.22))) {
      let upperCount = 0;
      for (const [fy, arr] of byFloor) if (fy > y) upperCount += arr.length;
      if (upperCount >= 10) {
        let hx = 0, hy = 0, hz = 0;
        for (const sk of cur) {
          const [sx, sy, sz] = vunkey(sk);
          hx += (sx + 0.5) * P.cell;
          hy += (sy + 0.5) * P.floor;
          hz += (sz + 0.5) * P.cell;
          scene.paint.setVox(sx, sy, sz, null);
          cluster.delete(sk);
        }
        hingePos = [hx / cur.length, hy / cur.length, hz / cur.length];
        snapped = true;
        break;
      }
    }
  }

  // Flood-fill ground support from y === 0
  const grounded = new Set();
  const gq = [];
  for (const k of cluster) {
    const [, y] = vunkey(k);
    if (y === 0) { grounded.add(k); gq.push(k); }
  }
  for (let qi = 0; qi < gq.length; qi++) {
    const [x, y, z] = vunkey(gq[qi]);
    for (const d of DIRS) {
      const nk = vkey(x + d[0], y + d[1], z + d[2]);
      if (cluster.has(nk) && !grounded.has(nk)) { grounded.add(nk); gq.push(nk); }
    }
  }

  // Group all ungrounded (orphaned) voxels into separate connected pieces
  const visited = new Set();
  let removedAny = snapped;
  for (const k of cluster) {
    if (grounded.has(k) || visited.has(k)) continue;
    const compKeys = [k];
    visited.add(k);
    for (let qi = 0; qi < compKeys.length; qi++) {
      const [x, y, z] = vunkey(compKeys[qi]);
      for (const d of DIRS) {
        const nk = vkey(x + d[0], y + d[1], z + d[2]);
        if (cluster.has(nk) && !grounded.has(nk) && !visited.has(nk)) {
          visited.add(nk);
          compKeys.push(nk);
        }
      }
    }

    const cells = [];
    for (const ck of compKeys) {
      const [x, y, z] = vunkey(ck);
      const v = scene.paint.get(x, y, z);
      if (v) cells.push({ x, y, z, v });
      if (scene.paint.setVox(x, y, z, null)) removedAny = true;
    }
    if (!cells.length) continue;

    if (cells.length <= 2) {
      const c0 = cells[0];
      weapons.spawnRubble(
        (c0.x + 0.5) * P.cell, (c0.y + 0.5) * P.floor, (c0.z + 0.5) * P.cell,
        cells.length * 3, 12, 1.1,
      );
      continue;
    }

    const allBoxes = decomposeOrphan(cells, P);
    const keepBoxes = allBoxes.slice(0, 5);
    // Spawn smaller splinter debris for any tiny extra fragments beyond 5 sub-boxes
    for (let j = 5; j < Math.min(allBoxes.length, 9); j++) {
      const b = allBoxes[j];
      weapons.spawnRubble(
        0.5 * (b.min[0] + b.max[0]), 0.5 * (b.min[1] + b.max[1]), 0.5 * (b.min[2] + b.max[2]),
        2, 14, 1.0,
      );
    }

    let totV = 0, cx = 0, cy = 0, cz = 0;
    for (const b of keepBoxes) {
      cx += 0.5 * (b.min[0] + b.max[0]) * b.vol;
      cy += 0.5 * (b.min[1] + b.max[1]) * b.vol;
      cz += 0.5 * (b.min[2] + b.max[2]) * b.vol;
      totV += b.vol;
    }
    const com = [cx / totV, cy / totV, cz / totV];
    // Lean away from snapped support hinge (or toward the blast cut) so it topples convincingly!
    const toppleDir = hingePos
      ? [com[0] - hingePos[0], 0, com[2] - hingePos[2]]
      : [blastCenter[0] - com[0], 0, blastCenter[2] - com[2]];

    weapons.spawnCollapsedPiece(
      { com, boxes: keepBoxes, voxCount: cells.length, toppleDir },
      blastCenter,
      blastRadius,
      strokeId,
    );
  }
  return removedAny;
}

// Structural destruction: fracture hit generated lots directly as live SDF
// primitive assemblies (preserving all grammar geometry, materials, windows,
// signs & spires while both standing and toppling!), and carve any hand-painted
// voxel blocks with unbounded gravity collapse. All undoable in one ⌘Z stroke.
function carveBlast(center, radius, shape) {
  if (!weapons.removeBlocks) return;
  const [cx, cy, cz] = center;
  const P = paintDims();
  const own = !scene.paint.stroke;
  if (own) scene.paint.begin();
  if (!scene.paint.stroke._wid) scene.paint.stroke._wid = ++strokeCounter;
  const strokeId = scene.paint.stroke._wid;

  const carveR = radius * 1.18;
  const pad = carveR + 2.0;
  const hitLots = scene.lots.filter((lot) => {
    if (shape !== 'column' && cy - carveR > (lot.maxY || lot.height || 0) + 2) return false;
    const lotR = Math.hypot(lot.w, lot.d) * 0.5;
    return Math.hypot(lot.x - cx, lot.z - cz) <= lotR + pad;
  });

  let carved = false;
  for (const lot of hitLots) {
    let curPrims = lot.damagedPrims;
    let curLights = lot.damagedLights;
    if (!curPrims) {
      const built = scene.cache.get(lot.id) || scene.buildLot(lot);
      curPrims = (built && built.prims) || [];
      curLights = (built && built.lights) || [];
    }
    if (!curPrims.length) continue;
    const res = fractureLotPrims(curPrims, curLights, center, carveR, shape, weapons.gravityCollapse);
    if (!res.changed) continue;
    carved = true;

    // Sample sparks/rubble at pulverized primitive centers
    const dStep = Math.max(1, Math.ceil(res.destroyedPts.length / 4));
    for (let i = 0; i < res.destroyedPts.length; i += dStep) {
      const pt = res.destroyedPts[i];
      weapons.spawnRubble(pt[0], Math.max(0.8, pt[1]), pt[2], 2, 16, 1.0);
    }

    if (res.standingPrims.length === 0) {
      // Whole building collapsed or pulverized: remove lot cleanly (Undo restores prior state)
      scene.paint.recordLotRemoved(lot);
      deleteLot(lot);
    } else {
      scene.paint.recordLotDamage(lot);
      lot.damagedPrims = res.standingPrims;
      lot.damagedLights = res.standingLights;
      lot.dmgVer = (lot.dmgVer || 0) + 1;
      lot.maxY = res.standingMaxY;
    }

    for (const piece of res.fallingPieces) {
      weapons.spawnLiveSdfChunk(piece, center, carveR, strokeId);
    }
  }

  // Also carve any hand-painted voxel cells inside the blast volume
  const erased = [];
  if (scene.paint.count > 0) {
    const x0 = Math.floor((cx - carveR) / P.cell), x1 = Math.ceil((cx + carveR) / P.cell);
    const z0 = Math.floor((cz - carveR) / P.cell), z1 = Math.ceil((cz + carveR) / P.cell);
    const r2 = carveR * carveR;
    for (let gx = x0; gx <= x1; gx++) {
      const wx = (gx + 0.5) * P.cell - cx;
      for (let gz = z0; gz <= z1; gz++) {
        const wz = (gz + 0.5) * P.cell - cz;
        const d2xz = wx * wx + wz * wz;
        if (d2xz > r2) continue;
        if (shape === 'column') {
          const top = Math.max(scene.paint.topOf(gx, gz), Math.ceil((cy + carveR) / P.floor));
          for (let gy = 0; gy < top; gy++) {
            if (scene.paint.has(gx, gy, gz) && scene.paint.setVox(gx, gy, gz, null)) {
              carved = true;
              erased.push([gx, gy, gz]);
            }
          }
        } else {
          const y0 = Math.max(0, Math.floor((cy - carveR) / P.floor));
          const y1 = Math.ceil((cy + carveR) / P.floor);
          for (let gy = y0; gy <= y1; gy++) {
            const wy = (gy + 0.5) * P.floor - cy;
            if (d2xz + wy * wy <= r2 && scene.paint.has(gx, gy, gz) && scene.paint.setVox(gx, gy, gz, null)) {
              carved = true;
              erased.push([gx, gy, gz]);
            }
          }
        }
      }
    }
  }
  if (weapons.gravityCollapse && erased.length) {
    if (collapseOrphans(erased, center, carveR, strokeId)) carved = true;
  }
  if (own) scene.paint.end();
  if (carved) dirty = true;
}

function deflectFallingChunk(pos, radius) {
  const lot = lotAt(pos, radius);
  if (!lot) return null;
  const dx = pos[0] - lot.x, dz = pos[2] - lot.z;
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, 0, dz / l];
}

let batchOwnStroke = false;
let cityLife = null;
const weapons = new WeaponSim({
  onCarve: carveBlast,
  onChunkHit: deflectFallingChunk,
  onBlast: (center, radius, force, isPull) => cityLife && cityLife.applyBlast(center, radius, force, isPull),
  onBeginStroke: () => {
    if (!scene.paint.stroke) {
      scene.paint.begin();
      scene.paint.stroke._wid = ++strokeCounter;
      batchOwnStroke = true;
    }
  },
  onEndStroke: () => {
    if (batchOwnStroke) {
      batchOwnStroke = false;
      scene.paint.end();
    }
  },
});
cityLife = new CityLifeSim({
  onExplode: (pos, rad, isCar) => weapons.explodeSecondary(pos, rad, isCar),
});
const packCityLife = (pa, pl, cp) => cityLife.packInto(pa, pl, cp);

function lifeSurfaceY(x, y, z) {
  const P = paintDims();
  let best = -1e9;
  const gx = Math.floor(x / P.cell), gz = Math.floor(z / P.cell);
  const maxGy = Math.min(scene.paint.maxY, Math.floor((y + 0.5) / P.floor));
  for (let gy = maxGy; gy >= 0; gy--) {
    if (scene.paint.has(gx, gy, gz)) { best = Math.max(best, (gy + 1) * P.floor); break; }
  }
  const lot = lotAtXYZ(x, y, z, 0.1);
  if (lot) {
    const top = lot.maxY || lot.height || 0;
    if (y >= top - 1.6) best = Math.max(best, top);
  }
  return best;
}

function lifeBlocked(x, y, z, rad) {
  const P = paintDims();
  if (y >= 0 && scene.paint.has(Math.floor(x / P.cell), Math.floor(y / P.floor), Math.floor(z / P.cell))) return true;
  const lot = lotAtXYZ(x, y, z, rad);
  if (lot && y < (lot.maxY || lot.height || 0) - 0.9) return true;
  return false;
}
const lifeEnv = {
  groundY: (x, z) => weapons.groundY(x, z),
  surfaceY: lifeSurfaceY,
  isBlocked: lifeBlocked,
  get camPos() { return cam.pos; },
};

// ------------------------------------------------------------------ Cyberpunk Car & Spinner Cruise Mode
const cruise = createCruiseController();
let cockpit = null;
let cruisePrevNoUi = false;
let cruisePadThrottle = 0;
let cruisePadBrake = 0;
let padCruiseTurnLatched = 0;
let padCruiseTierLatched = 0;
let lastFrameTimeSec = 0;
let lastCruiseHudMs = 0;

let cruiseHudBuilt = false;
let cruiseHudLastHints = '';
let cruiseHudEls = null;

function ensureCruiseHudDom(el) {
  if (cruiseHudBuilt) return;
  cruiseHudBuilt = true;
  el.innerHTML = `<div class="crz-bar">`
    + `<span class="crz-tag"></span>`
    + `<span class="crz-stat" data-k="spd"></span>`
    + `<span class="crz-stat" data-k="alt"></span>`
    + `<span class="crz-sig"></span>`
    + `<button class="crz-btn" type="button" data-crz="switch"></button>`
    + `<button class="crz-btn" type="button" data-crz="center">Center</button>`
    + `<button class="crz-btn hot" type="button" data-crz="exit">Exit</button>`
    + `</div>`
    + `<div class="crz-hints"></div>`;
  cruiseHudEls = {
    tag: el.querySelector('.crz-tag'),
    spd: el.querySelector('[data-k="spd"]'),
    alt: el.querySelector('[data-k="alt"]'),
    sig: el.querySelector('.crz-sig'),
    sw: el.querySelector('[data-crz="switch"]'),
    hints: el.querySelector('.crz-hints'),
  };
}

function updateCruiseHud(force = false) {
  const el = $('#cruiseHud');
  if (!el) return;
  const active = cruise.isActive() && (!cityRadial || !cityRadial.isOpen());
  el.classList.toggle('hidden', !active);
  if (!active) return;
  const now = performance.now();
  if (!force && now - lastCruiseHudMs < 90) return;
  lastCruiseHudMs = now;
  ensureCruiseHudDom(el);
  const st = cruise.state;
  const isFlyer = st.kind === 'flyer';
  const kmh = Math.round(st.speed * 3.6);
  const alt = Math.max(0, Math.round(st.y));
  const sig = st.turnSignal < 0 ? '◄ TURN' : st.turnSignal > 0 ? 'TURN ►' : (st.turnQueued < 0 ? '◄ QUEUED' : st.turnQueued > 0 ? 'QUEUED ►' : 'AUTO');
  const accent = isFlyer ? '#05d9e8' : '#ff2a6d';
  const title = isFlyer ? 'TYRELL AV-9 // SPINNER' : 'QUADRA MK-IV // COUPE';
  const switchLabel = isFlyer ? 'Street Car' : 'Flying Spinner';
  let hints = '';
  if (cityPad.isActive()) {
    const p = cityPadLabels(cityPad.getStyle());
    hints = `<b>RS</b> Look Around · <b>LS ◄►</b> Turn · ${isFlyer ? '<b>LS ▲▼</b> Altitude · ' : ''}<b>${p.fire}/${p.alt}</b> Speed · <b>${p.up}</b> ${switchLabel} · <b>${p.undo}</b> Center · <b>${p.down}</b> Exit · <b>${p.prev}</b> Radial`;
  } else {
    hints = `<b>Drag</b> Look Around · <b>A/D</b> Turn · ${isFlyer ? '<b>Q/E</b> Altitude · ' : ''}<b>W/S</b> Speed · <b>Space</b> ${switchLabel} · <b>C</b> Center · <b>Esc</b> Exit`;
  }
  el.style.setProperty('--ca', accent);
  cruiseHudEls.tag.textContent = title;
  cruiseHudEls.spd.textContent = `${kmh} KM/H`;
  cruiseHudEls.alt.textContent = isFlyer ? `ALT ${alt}M` : 'STREET';
  cruiseHudEls.sig.textContent = sig;
  cruiseHudEls.sw.textContent = switchLabel;
  if (hints !== cruiseHudLastHints) {
    cruiseHudLastHints = hints;
    cruiseHudEls.hints.innerHTML = hints;
  }
}

function startCruise(kind = 'car') {
  if (state.firing) { state.firing = false; if (scene.paint.stroke && !state.stroke) scene.paint.end(); }
  if (state.stroke) endStroke();
  if (state.mode === 'grab') endGrab(false);
  if (cityRadial && cityRadial.isOpen()) cityRadial.close(false);
  const wasActive = cruise.isActive();
  if (!wasActive) {
    cruisePrevNoUi = document.body.classList.contains('noui');
    document.body.classList.add('cruising');
    document.body.classList.add('noui');
  }
  cruise.start(kind, cam, state.city);
  cruise.applyToCamera(cam);
  // Make sure the city streets & skyways feel alive around the vehicle!
  if (!cityLife.hasActive() && cityLife.skyTraffic === 0) {
    endlessAutoLife = true;
    cityLife.populateStreets(state.city, cam.pos);
    cityLife.setSkyTraffic(32, state.city, cam.pos);
    if (skyTrafficCtrl) skyTrafficCtrl.sync();
  }
  if ($('#cruiseToggle')) $('#cruiseToggle').classList.add('on');
  updateCruiseHud(true);
  updatePadHud();
  flash(kind === 'flyer'
    ? 'TYRELL AV-9 // FLYING SPINNER CRUISE — look around!'
    : 'QUADRA MK-IV // STREET COUPE CRUISE — look around!');
}

function stopCruise() {
  if (!cruise.isActive()) return;
  cruise.stop();
  cam.pos[1] = Math.max(cam.pos[1] + 8, 16);
  document.body.classList.remove('cruising');
  if (!cruisePrevNoUi) document.body.classList.remove('noui');
  if ($('#cruiseToggle')) $('#cruiseToggle').classList.remove('on');
  updateCruiseHud(true);
  updatePadHud();
  flash('exited cruise mode');
}

function toggleCruiseKind() {
  if (!cruise.isActive()) { startCruise('car'); return; }
  const next = cruise.switchKind(cam, state.city);
  cruise.applyToCamera(cam);
  updateCruiseHud(true);
  flash(next === 'flyer' ? 'switched to FLYING SPINNER' : 'switched to STREET COUPE');
}

if ($('#cruiseHud')) {
  $('#cruiseHud').addEventListener('pointerdown', (e) => {
    if (e.target && e.target.closest && e.target.closest('[data-crz]')) e.stopPropagation();
  });
  $('#cruiseHud').addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-crz]') : null;
    if (!btn) return;
    e.stopPropagation();
    const act = btn.dataset.crz;
    if (act === 'switch') toggleCruiseKind();
    else if (act === 'center') { cruise.centerHead(); flash('view centered'); }
    else if (act === 'exit') stopCruise();
  });
}

// ------------------------------------------------------------------ rules
function applyRules(src) {
  try {
    const g = compileRules(src, defaultRules);
    scene.setGrammar(g);
    rulesSrc = src;
    $('#ruleErr').textContent = g.inherited.length
      ? `note: these rules aren't in the editor, using the defaults: ${g.inherited.join(', ')} (reset to default to see them)`
      : '';
    refreshTypeLists();
    dirty = true;
    return true;
  } catch (e) {
    $('#ruleErr').textContent = e.message;
    return false;
  }
}

// ------------------------------------------------------------------ Endless City chunk streaming
let endlessCenter = { bx: 0, bz: 0 };
let endlessStreamR = 5;
let lastEndlessStream = 0;
const endlessOverrides = new Map(); // 'bx,bz' -> lots[] (preserves edits, emplacements & battle damage!)
const endlessBlockCache = new Map(); // 'bx,bz' -> generated lots[] (deterministic per block; constant detail so Scene.cache hits 100%!)
let endlessPrewarmList = []; // upcoming frontier blocks sorted by camera heading

function endlessBlockOf(x, z) {
  const P = Math.max(8, (state.city.block || 40) + (state.city.street || 12));
  return [Math.floor(x / P + 0.5), Math.floor(z / P + 0.5)];
}
function getEndlessBlockLots(bx, bz) {
  const key = `${bx},${bz}`;
  if (endlessOverrides.has(key)) return endlessOverrides.get(key);
  let bl = endlessBlockCache.get(key);
  if (!bl) {
    // Fixed deterministic detail (0.8) so moving the camera NEVER invalidates cached lot primitives!
    bl = layoutBlock(bx, bz, state.city, scene.grammar.types, scene.grammar.typeWeights, scene.grammar.typeDistricts, 0.8);
    endlessBlockCache.set(key, bl);
    if (endlessBlockCache.size > 480) {
      const firstK = endlessBlockCache.keys().next().value;
      endlessBlockCache.delete(firstK);
    }
  }
  return bl;
}
function snapshotEndlessBlock(blkKey) {
  if (!state.city.endless || !blkKey) return;
  const arr = scene.lots.filter((l) => l._blk === blkKey);
  endlessOverrides.set(blkKey, arr);
}
function snapshotDirtyEndlessBlocks() {
  if (!state.city.endless) return;
  const byBlk = new Map();
  for (let i = 0; i < scene.lots.length; i++) {
    const l = scene.lots[i];
    if (!l._blk) {
      const [bx, bz] = endlessBlockOf(l.x, l.z);
      l._blk = `${bx},${bz}`;
      l._edited = true;
    }
    if (l._edited || l.damagedPrims) {
      let arr = byBlk.get(l._blk);
      if (!arr) { arr = []; byBlk.set(l._blk, arr); }
      arr.push(l);
    }
  }
  for (const blkKey of byBlk.keys()) snapshotEndlessBlock(blkKey);
}
function queueEndlessFrontier(cbx, cbz) {
  const R = endlessStreamR;
  const { fwd } = camBasis();
  const fx = fwd[0], fz = fwd[2];
  const cand = [];
  // Pre-warm the next 1-block ring around the active window, prioritizing blocks directly ahead of the camera!
  for (let bz = cbz - R - 1; bz <= cbz + R + 1; bz++) {
    for (let bx = cbx - R - 1; bx <= cbx + R + 1; bx++) {
      if (Math.abs(bx - cbx) <= R && Math.abs(bz - cbz) <= R) continue;
      const dx = bx - cbx, dz = bz - cbz;
      const inv = 1 / Math.max(1, Math.hypot(dx, dz));
      const dot = (dx * fx + dz * fz) * inv;
      cand.push({ bx, bz, prio: dot });
    }
  }
  cand.sort((a, b) => b.prio - a.prio);
  endlessPrewarmList = cand;
}
function stepEndlessPrewarm() {
  if (!state.city.endless || !scene.grammar || !endlessPrewarmList.length) return;
  const tStart = performance.now();
  // Time-slice to <= 3.5 ms/frame so pre-warming is 100% invisible at 60fps!
  while (endlessPrewarmList.length && (performance.now() - tStart) < 3.5) {
    const item = endlessPrewarmList[0];
    const lots = getEndlessBlockLots(item.bx, item.bz);
    const built = scene.prewarmBlock(lots, 2);
    if (built === 0) endlessPrewarmList.shift();
  }
}
function buildEndlessWindow(cbx, cbz) {
  const R = Math.max(4, Math.min(7, state.city.radius || 5));
  endlessStreamR = R;
  endlessCenter = { bx: cbx, bz: cbz };
  const lots = [];
  for (let bz = cbz - R; bz <= cbz + R; bz++) {
    for (let bx = cbx - R; bx <= cbx + R; bx++) {
      const bl = getEndlessBlockLots(bx, bz);
      for (let i = 0; i < bl.length; i++) lots.push(bl[i]);
    }
  }
  scene.lots = lots;
  let maxId = nextId;
  for (let i = 0; i < lots.length; i++) if (lots[i].id >= maxId) maxId = lots[i].id + 1;
  nextId = maxId;
  queueEndlessFrontier(cbx, cbz);
}
let endlessAutoLife = true; // automatically keeps streamed Endless streets alive with cars, crowd & props!

function updateEndlessStream(now) {
  if (!state.city.endless || !scene.grammar) return;
  // Always pre-warm upcoming blocks incrementally every frame!
  stepEndlessPrewarm();
  if (now - lastEndlessStream < 320) return;
  const [cbx, cbz] = endlessBlockOf(cam.pos[0], cam.pos[2]);
  if (cbx === endlessCenter.bx && cbz === endlessCenter.bz) return;
  lastEndlessStream = now;
  snapshotDirtyEndlessBlocks();
  buildEndlessWindow(cbx, cbz);
  cityLife.streamEndlessLife(state.city, cam.pos, endlessAutoLife);
  if (state.selected >= 0 && !lotById(state.selected)) select(-1);
  dirty = true;
  if (typeof updatePadHud === 'function') updatePadHud();
}

function resetCameraToCity(force = false) {
  const P = Math.max(8, (state.city.block || 40) + (state.city.street || 12));
  const span = Math.max(120, ((state.city.radius || 4) + 0.8) * P);
  const camDist = Math.hypot(cam.pos[0], cam.pos[2]);
  if (!force && camDist <= span + 110) return false;
  const dist = Math.max(160, Math.min(480, span * 0.82 + 55));
  cam.pos[0] = 0;
  cam.pos[1] = Math.max(42, Math.min(135, dist * 0.28));
  cam.pos[2] = -dist;
  cam.yaw = 0;
  cam.pitch = -0.18;
  return true;
}

function regenerateCity() {
  weapons.clear();
  cityLife.clear(true);
  endlessOverrides.clear();
  endlessBlockCache.clear();
  endlessPrewarmList = [];
  scene.endlessMode = !!state.city.endless;
  if (state.city.endless) {
    const [cbx, cbz] = endlessBlockOf(cam.pos[0], cam.pos[2]);
    buildEndlessWindow(cbx, cbz);
    endlessAutoLife = true;
  } else {
    scene.lots = layoutCity(state.city, scene.grammar.types, scene.grammar.typeWeights, scene.grammar.typeDistricts);
    nextId = scene.lots.reduce((m, l) => Math.max(m, l.id), 0) + 1;
    resetCameraToCity(false);
  }
  // converted/damaged lots from the old layout shouldn't come back on undo
  for (const e of scene.paint.undoStack.concat(scene.paint.redoStack)) { e.l = null; e.d = null; }
  if (cityLife.skyTraffic > 0) cityLife.populateSkyways(state.city, cityLife.skyTraffic, cam.pos);
  if (state.city.endless && endlessAutoLife) cityLife.streamEndlessLife(state.city, cam.pos, true);
  select(-1);
  dirty = true;
  if (typeof updatePadHud === 'function') updatePadHud();
}

function rebuild() {
  const t0 = performance.now();
  const { prims, lights } = scene.assemble();
  rebuildLotIndex();
  const t1 = performance.now();
  // Auto-adapt grid cell size on giant mega-cities so buildGrid stays fast and sharp
  const effCell = scene.lots.length > 420 ? Math.max(state.view.cell, 8)
    : scene.lots.length > 200 ? Math.max(state.view.cell, 6)
      : state.view.cell;
  grid = buildGrid(prims, lights, effCell);
  const t2 = performance.now();
  renderer.setScene(grid);
  if (weapons.craters.length) weapons.craterDirty = true;
  const s = grid.stats;
  const endTag = state.city.endless ? ` · ENDLESS [${endlessCenter.bx},${endlessCenter.bz}]` : '';
  $('#stats').textContent =
    `lots ${scene.lots.length}${endTag} · painted ${scene.paint.count} · prims ${s.prims} · lights ${s.lights}\n` +
    `grid ${grid.grid.nx}×${grid.grid.nz} (${grid.grid.cs.toFixed(1)}m) · refs ${s.refs} · max/cell ${s.maxPerCell}\n` +
    `grammar ${(t1 - t0).toFixed(1)}ms · grid ${(t2 - t1).toFixed(1)}ms`;
  $('#warn').textContent = scene.warnings.slice(0, 6).join('\n');
  dirty = false;
  lastRebuild = t2;
}

// ------------------------------------------------------------------ camera
function camBasis() {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fwd = [Math.sin(cam.yaw) * cp, sp, Math.cos(cam.yaw) * cp];
  const right = [-Math.cos(cam.yaw), 0, Math.sin(cam.yaw)];
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  return { fwd, right, up };
}

function screenNdc(mx, my) {
  const r = canvas.getBoundingClientRect();
  return [((mx - r.left) / r.width) * 2 - 1, 1 - ((my - r.top) / r.height) * 2];
}
function rayFromScreen(mx, my) {
  const r = canvas.getBoundingClientRect();
  const [x, y] = screenNdc(mx, my);
  const { fwd, right, up } = camBasis();
  const tf = Math.tan((state.view.fov * Math.PI) / 360);
  const aspect = r.width / r.height;
  const d = [0, 1, 2].map((i) => fwd[i] + right[i] * x * tf * aspect + up[i] * y * tf);
  const l = Math.hypot(d[0], d[1], d[2]);
  return { ro: cam.pos.slice(), rd: d.map((v) => v / l) };
}

function groundHit(ray) {
  if (ray.rd[1] >= -1e-4) return null;
  const t = -ray.ro[1] / ray.rd[1];
  return [ray.ro[0] + ray.rd[0] * t, ray.ro[2] + ray.rd[2] * t];
}

function pickLot(ray) {
  let best = null, bestT = 1e9;
  for (const lot of scene.lots) {
    const yaw = (lot.rot * Math.PI) / 180, c = Math.cos(yaw), s = Math.sin(yaw);
    const dx = ray.ro[0] - lot.x, dz = ray.ro[2] - lot.z;
    const o = [dx * c - dz * s, ray.ro[1], dx * s + dz * c];
    const d = [ray.rd[0] * c - ray.rd[2] * s, ray.rd[1], ray.rd[0] * s + ray.rd[2] * c];
    const lo = [-lot.w / 2, 0, -lot.d / 2], hi = [lot.w / 2, Math.max(1, lot.maxY || 1), lot.d / 2];
    let t0 = 0, t1 = 1e9;
    for (let i = 0; i < 3; i++) {
      const inv = 1 / (Math.abs(d[i]) < 1e-9 ? 1e-9 : d[i]);
      let a = (lo[i] - o[i]) * inv, b = (hi[i] - o[i]) * inv;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    }
    if (t0 <= t1 && t0 < bestT) { bestT = t0; best = lot; }
  }
  return best;
}

function focusLot(lot) {
  const h = Math.max(20, lot.maxY || lot.height);
  const dist = Math.max(lot.w, lot.d, h) * 1.4 + 20;
  const target = [lot.x, h * 0.5, lot.z];
  const { fwd } = camBasis();
  cam.pos = [target[0] - fwd[0] * dist, Math.max(3, target[1] - fwd[1] * dist), target[2] - fwd[2] * dist];
  const d = [target[0] - cam.pos[0], target[1] - cam.pos[1], target[2] - cam.pos[2]];
  cam.yaw = Math.atan2(d[0], d[2]);
  cam.pitch = Math.atan2(d[1], Math.hypot(d[0], d[2]));
}

// ------------------------------------------------------------------ input
let drag = null;
let lifeDragLast = null;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
const isBrush = () => BRUSH_TOOLS.indexOf(state.mode) >= 0;
const isWeapon = () => WEAPON_IDS.indexOf(state.mode) >= 0;
const isLife = () => LIFE_TOOL_IDS.indexOf(state.mode) >= 0;
const paintDims = () => scene.grammar.paint || { cell: 4, floor: 3.3 };

function spawnLifeAt(target, mode = state.mode) {
  if (!target) return;
  if (mode === 'people') cityLife.spawnPerson(target, state.city);
  else if (mode === 'cars') cityLife.spawnCar(target, state.city, false);
  else if (mode === 'flyers') cityLife.spawnFlyer(target, state.city);
  else if (mode === 'props') cityLife.spawnProp(cityLife.propKind, target);
}

function lifeTarget(ray, mode = state.mode) {
  if (mode === 'flyers') {
    const t = weaponTarget(ray);
    if (t && Math.hypot(t[0] - ray.ro[0], t[1] - ray.ro[1], t[2] - ray.ro[2]) < 180) {
      return [t[0], Math.max(18, t[1] + 5), t[2]];
    }
    const dist = 55;
    return [
      ray.ro[0] + ray.rd[0] * dist,
      Math.max(18, Math.min(126, ray.ro[1] + ray.rd[1] * dist)),
      ray.ro[2] + ray.rd[2] * dist,
    ];
  }
  return weaponTarget(ray);
}

function weaponTarget(ray) {
  const pk = state.pick;
  if (pk && pk.t > 0) {
    return [pk.ro[0] + pk.rd[0] * pk.t, Math.max(0.1, pk.ro[1] + pk.rd[1] * pk.t), pk.ro[2] + pk.rd[2] * pk.t];
  }
  const P = paintDims();
  const vh = scene.paint.raycast(ray.ro, ray.rd, P.cell, P.floor);
  if (vh && !vh.ground) {
    return [ray.ro[0] + ray.rd[0] * vh.t, Math.max(0.1, ray.ro[1] + ray.rd[1] * vh.t), ray.ro[2] + ray.rd[2] * vh.t];
  }
  const lot = pickLot(ray);
  if (lot) return [lot.x, Math.max(2, (lot.maxY || lot.height || 20) * 0.5), lot.z];
  const g = groundHit(ray);
  return g ? [g[0], 0.1, g[1]] : null;
}

function fireWeaponAt(target, weaponId = state.mode) {
  if (!target) return;
  const { right, up } = camBasis();
  weapons.fire(weaponId, cam.pos.slice(), target, right, up);
}

// What the brush is pointing at. The voxel DDA only knows painted cells, so it
// is reconciled with the GPU pick (true SDF depth of whatever is visible):
// if something else (a generated building, a sign...) is in front, the brush
// builds against that surface instead of tunneling through to the ground.
function brushHit(ray) {
  const P = paintDims();
  const st = state.stroke;
  if (st && st.plane) return planeHit(ray, st.plane, P.cell, P.floor);
  const vh = scene.paint.raycast(ray.ro, ray.rd, P.cell, P.floor);
  const pk = state.pick;
  if (!pk || pk.t < 0) return vh;
  if (vh && !vh.ground && vh.t <= pk.t + 1.5) return vh; // painted cell is what we see (or sits right behind a decoration)
  const p = [0, 1, 2].map((i) => pk.ro[i] + pk.rd[i] * pk.t);
  // snap the surface normal to the dominant axis
  const a = Math.abs(pk.n[0]) > Math.abs(pk.n[1]) ? (Math.abs(pk.n[0]) > Math.abs(pk.n[2]) ? 0 : 2) : (Math.abs(pk.n[1]) > Math.abs(pk.n[2]) ? 1 : 2);
  const n = [0, 0, 0];
  n[a] = pk.n[a] >= 0 ? 1 : -1;
  if (n[1] > 0 && p[1] < 0.05) return { cell: [Math.floor(p[0] / P.cell), -1, Math.floor(p[2] / P.cell)], n, t: pk.t, ground: true };
  // the cell just outside the surface becomes the build target; `cell` is the one behind it
  const out = [Math.floor((p[0] + n[0] * 0.05) / P.cell), Math.floor((p[1] + n[1] * 0.05) / P.floor), Math.floor((p[2] + n[2] * 0.05) / P.cell)];
  return { cell: [out[0] - n[0], out[1] - n[1], out[2] - n[2]], n, t: pk.t, ground: false, surface: true, p, ray: { ro: pk.ro, rd: pk.rd } };
}
// key that decides whether a drag has moved far enough to dab again
function dabKey(tool, hit) {
  if (tool === 'raise' || tool === 'mass') {
    const c = hit.ground || hit.n[1] !== 0 ? [hit.cell[0], hit.cell[2]] : [hit.cell[0] + hit.n[0], hit.cell[2] + hit.n[2]];
    return c.join(',');
  }
  return hit.cell.join(',') + '|' + hit.n.join(',');
}
// A brush touching a generated building converts it to painted cells first
// (same stroke, so one undo brings the original back), then edits those cells.
// Only tools that edit an existing structure do this; raise / mass / add build
// new cells against the generated surface and leave the building alone.
const ADOPT_TOOLS = ['erase', 'style', 'hue', 'detail', 'sign', 'roof', 'bridge'];
function adoptGenerated(hit, erase) {
  if (!hit || !hit.surface || !hit.p) return hit;
  if (ADOPT_TOOLS.indexOf(state.mode) < 0 && !(state.mode === 'add' && erase)) return hit;
  const lot = lotAt(hit.p);
  if (!lot || !voxelizeLot(lot, true)) return hit;
  const P = paintDims();
  let msg = `${lot.type} converted to painted cells (undo restores it)`;
  // a bridge also needs the building it lands on
  if (state.mode === 'bridge' && hit.n[1] === 0) {
    for (let d = 2; d < 24 * P.cell; d += 1) {
      const q = [hit.p[0] + hit.n[0] * d, hit.p[1], hit.p[2] + hit.n[2] * d];
      if (scene.paint.has(Math.floor(q[0] / P.cell), Math.floor(q[1] / P.floor), Math.floor(q[2] / P.cell))) break;
      const other = lotAt(q, 0);
      if (other) { voxelizeLot(other, true); msg = 'both buildings converted to painted cells (undo restores them)'; break; }
    }
  }
  flash(msg);
  dirty = true;
  // re-aim at the new cells: step the ray back a little so it starts outside them
  const ro = hit.ray.ro, rd = hit.ray.rd;
  const vh = scene.paint.raycast(ro, rd, P.cell, P.floor);
  return vh && !vh.ground ? vh : hit;
}
function dab(hit, erase) {
  hit = adoptGenerated(hit, erase);
  const ops = plan(scene.paint, state.mode, hit, state.brush, erase);
  if (apply(scene.paint, ops)) dirty = true;
}
function eyedrop(hit) {
  if (!hit || hit.ground) return;
  const v = scene.paint.get(hit.cell[0], hit.cell[1], hit.cell[2]);
  if (!v) return;
  Object.assign(state.brush, { style: v.s, hue: v.h, detail: v.d });
  syncBrushUI();
  flash(`picked ${v.s} · hue ${v.h} · detail ${v.d}`);
}
function startStroke(e) {
  const ray = rayFromScreen(e.clientX, e.clientY);
  const hit = brushHit(ray);
  if (e.altKey) { eyedrop(hit); return; }
  if (!hit) return;
  const P = paintDims();
  scene.paint.begin();
  const st = { tool: state.mode, erase: e.shiftKey, key: dabKey(state.mode, hit), t: performance.now(), plane: null };
  if (state.mode === 'add' && !e.shiftKey) {
    // lock the stroke to the plane of the face we started on
    const axis = hit.n[0] !== 0 ? 0 : hit.n[1] !== 0 ? 1 : 2;
    const size = axis === 1 ? P.floor : P.cell;
    const cell = hit.ground ? -1 : hit.cell[axis];
    const coord = (cell + (hit.n[axis] > 0 ? 1 : 0)) * size;
    st.plane = { axis, coord, cell, n: hit.n.slice() };
  }
  state.stroke = st;
  dab(hit, st.erase);
}
function continueStroke(e) {
  const st = state.stroke;
  const hit = brushHit(rayFromScreen(e.clientX, e.clientY));
  if (!hit) return;
  const k = dabKey(st.tool, hit);
  if (k === st.key) return;
  st.key = k; st.t = performance.now();
  dab(hit, st.erase || e.shiftKey);
}
function endStroke() {
  if (!state.stroke) return;
  scene.paint.end();
  state.stroke = null;
}

let lastCityMouse = { x: -1, y: -1 };
const CITY_PAD_OPT_KEY = 'shape-city-padopts';
const cityPadOpts = (() => {
  const def = { padLock: true, ignoreMouse: false, showDesktopUi: false };
  try { return Object.assign(def, JSON.parse(localStorage.getItem(CITY_PAD_OPT_KEY) || 'null') || {}); }
  catch (_) { return def; }
})();
function saveCityPadOpts() {
  try { localStorage.setItem(CITY_PAD_OPT_KEY, JSON.stringify(cityPadOpts)); } catch (_) { /* ignore */ }
}
const isPointerLocked = () => document.pointerLockElement === canvas;
let wasPointerLocked = false;
let userUnlockedEsc = false; // true after user explicitly presses Esc to exit lock
function isIgnoreMouseActive() {
  return cityPadOpts.ignoreMouse === true && cityPad.isConnected();
}
function shouldAutoLock() {
  return !EMBED && cityPadOpts.padLock !== false && !isPointerLocked() && !userUnlockedEsc && cityPad.isConnected();
}
function tryLockPointer() {
  if (EMBED || cityPadOpts.padLock === false || isPointerLocked() || !canvas.requestPointerLock) return;
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {});
  } catch (_) { /* requires user gesture */ }
}
function releasePointerLock() {
  if (isPointerLocked() && document.exitPointerLock) {
    try { document.exitPointerLock(); } catch (_) { /* ignore */ }
  }
}
function syncPadLockHint() {
  const el = $('#padLockHint');
  if (!el) return;
  // Keep visible whenever a controller is connected and pointer isn't locked (NEVER vanish on mouse move!)
  const show = !EMBED && cityPadOpts.padLock !== false && !isPointerLocked() && cityPad.isConnected();
  el.classList.toggle('hidden', !show);
  if (show) {
    el.textContent = userUnlockedEsc
      ? 'Mouse unlocked · Click here to re-lock for controller (Esc unlocks)'
      : 'Click anywhere to lock mouse for controller · Esc unlocks';
  }
}
function syncDesktopUiVis() {
  document.body.classList.toggle('pad-hide-ui', cityPad.isActive() && !cityPadOpts.showDesktopUi);
}
document.addEventListener('pointerlockchange', () => {
  const locked = isPointerLocked();
  if (!locked && wasPointerLocked) {
    userUnlockedEsc = true;
    flash('Mouse unlocked (click top banner to re-lock for controller)');
  } else if (locked) {
    userUnlockedEsc = false;
    cityPad.setActive();
    flash('Mouse locked for controller (Esc to unlock)');
  }
  wasPointerLocked = locked;
  syncPadLockHint();
  updatePadHud();
});
if ($('#padLockHint')) {
  $('#padLockHint').addEventListener('click', (e) => {
    e.stopPropagation();
    userUnlockedEsc = false;
    cityPad.setActive();
    tryLockPointer();
  });
}

// Capture-phase auto-lock & SteamOS mouse protection:
// While a controller is connected and user hasn't pressed Esc, ANY click locks the mouse automatically until Esc!
window.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  if (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock()) {
    if (e.target !== $('#padLockHint') && cityPad.isActive()) {
      document.body.classList.add('pad-active');
      syncDesktopUiVis();
    }
    return;
  }
  if (cityPad.isSyntheticMouseEvent('move')) {
    document.body.classList.add('pad-active');
    syncDesktopUiVis();
  }
}, true);
window.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse') return;
  if (e.target === $('#padLockHint')) return;
  if (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock() || cityPad.isSyntheticMouseEvent('click')) {
    if (cityPadOpts.padLock !== false && !isPointerLocked()) {
      cityPad.setActive();
      tryLockPointer();
    }
    e.preventDefault();
    e.stopPropagation();
  }
}, true);
window.addEventListener('click', (e) => {
  if (!e.isTrusted) return;
  if (e.target === $('#padLockHint')) return;
  if (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock()) {
    if (cityPadOpts.padLock !== false && !isPointerLocked()) {
      cityPad.setActive();
      tryLockPointer();
    }
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock() || cityPad.isSyntheticMouseEvent('click'))) {
    if (cityPadOpts.padLock !== false && !isPointerLocked()) {
      cityPad.setActive();
      tryLockPointer();
    }
    e.preventDefault();
    return;
  }
  if (e.pointerType === 'mouse' && cityPad.isActive()) {
    lastCityMouse.x = e.clientX; lastCityMouse.y = e.clientY;
    releasePointerLock();
    cityPad.setInactive();
  }
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
  drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button };
  if (cruise.isActive()) return;
  if (isBrush() && e.button === 0) startStroke(e);
  else if (isLife() && e.button === 0) {
    const t = lifeTarget(rayFromScreen(e.clientX, e.clientY));
    if (t) { spawnLifeAt(t); lifeDragLast = t.slice(); }
  } else if (isWeapon() && e.button === 0) {
    state.firing = true;
    const w = WEAPONS.find((x) => x.id === state.mode);
    if (w && w.hold && !scene.paint.stroke) scene.paint.begin();
    const t = weaponTarget(rayFromScreen(e.clientX, e.clientY));
    if (t) fireWeaponAt(t);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') {
    if (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock() || cityPad.isSyntheticMouseEvent('move')) return;
    if (cityPad.isActive()) {
      if ((performance.now() - cityPad.lastInputTime()) < 450) return;
      if (lastCityMouse.x < 0) { lastCityMouse.x = e.clientX; lastCityMouse.y = e.clientY; return; }
      if (Math.hypot(e.clientX - lastCityMouse.x, e.clientY - lastCityMouse.y) < 18) return;
      releasePointerLock();
      cityPad.setInactive();
    }
    lastCityMouse.x = e.clientX; lastCityMouse.y = e.clientY;
  }
  const ray = rayFromScreen(e.clientX, e.clientY);
  state.hover = groundHit(ray);
  state.mouse = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
  if (state.stroke) continueStroke(e);
  if (lifeDragLast && isLife() && (state.mode === 'people' || state.mode === 'props')) {
    const t = weaponTarget(ray);
    const minDist = state.mode === 'people' ? 2.4 : 3.2;
    if (t && Math.hypot(t[0] - lifeDragLast[0], t[1] - lifeDragLast[1], t[2] - lifeDragLast[2]) >= minDist) {
      spawnLifeAt(t);
      lifeDragLast = t.slice();
    }
  }
  if (state.mode === 'grab' && state.grab && state.hover) {
    const lot = lotById(state.selected);
    if (lot) {
      lot.x = Math.round((state.hover[0] + state.grab.off[0]) * 2) / 2;
      lot.z = Math.round((state.hover[1] + state.grab.off[1]) * 2) / 2;
      lotGridDirty = true;
      dirty = true;
      syncSelectionUI();
    }
  }
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.moved += Math.abs(dx) + Math.abs(dy);
  drag.x = e.clientX; drag.y = e.clientY;
  if (cruise.isActive()) {
    cruise.addLook(dx * 0.0044, -dy * 0.0040);
    return;
  }
  if (drag.moved > 4 && !((isBrush() || isWeapon() || isLife()) && drag.button === 0)) {
    cam.yaw -= dx * 0.004;
    cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch - dy * 0.004));
  }
});
canvas.addEventListener('pointerup', (e) => {
  const wasClick = drag && drag.moved <= 4 && drag.button === 0;
  drag = null;
  if (cruise.isActive()) return;
  if (lifeDragLast) { lifeDragLast = null; return; }
  if (state.firing) {
    state.firing = false;
    if (scene.paint.stroke && !state.stroke) scene.paint.end();
    return;
  }
  if (state.stroke) { endStroke(); return; }
  if (!wasClick || isBrush() || isWeapon() || isLife()) return;
  const ray = rayFromScreen(e.clientX, e.clientY);
  if (state.mode === 'grab') { endGrab(true); return; }
  if (state.mode === 'place') {
    const g = groundHit(ray);
    if (!g) return;
    const lot = {
      id: nextId++, x: Math.round(g[0] * 2) / 2, z: Math.round(g[1] * 2) / 2,
      w: state.place.w, d: state.place.d, rot: 0, type: state.place.type,
      seed: Math.floor(Math.random() * 1e9), height: state.place.height,
      hue: -1, detail: 1, lit: 0.4,
    };
    scene.lots.push(lot);
    select(lot.id);
    dirty = true;
    return;
  }
  const lot = pickLot(ray);
  select(lot ? lot.id : -1);
});
canvas.addEventListener('pointerleave', () => { state.mouse = null; state.pick = null; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const { fwd } = camBasis();
  const amt = -Math.sign(e.deltaY) * Math.min(40, Math.abs(e.deltaY) * 0.15) * (e.shiftKey ? 3 : 1);
  for (let i = 0; i < 3; i++) cam.pos[i] += fwd[i] * amt;
  cam.pos[1] = Math.max(0.5, cam.pos[1]);
}, { passive: false });

const typing = () => {
  const a = document.activeElement;
  return a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'range' && a.type !== 'checkbox') || a.tagName === 'SELECT');
};

window.addEventListener('keydown', (e) => {
  if (typing()) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && document.activeElement.id === 'rules') {
      applyRules($('#rules').value);
      e.preventDefault();
    }
    return;
  }
  keys.add(e.code);
  const lot = lotById(state.selected);
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
  // While cruising, route vehicle & cabin keys exclusively to Cruise Mode (never let tool hotkeys like 'C' hijack them!)
  if (cruise.isActive()) {
    switch (e.code) {
      case 'Tab': e.preventDefault(); if (cityRadial) { if (cityRadial.isOpen()) cityRadial.close(false); else cityRadial.open(-1, false); } break;
      case 'KeyV': if (e.shiftKey) toggleCruiseKind(); else stopCruise(); break;
      case 'Space': e.preventDefault(); toggleCruiseKind(); break;
      case 'KeyC': cruise.centerHead(); flash('view centered'); break;
      case 'KeyA': case 'ArrowLeft': cruise.queueTurn(-1); flash('queued LEFT turn'); break;
      case 'KeyD': case 'ArrowRight': cruise.queueTurn(1); flash('queued RIGHT turn'); break;
      case 'KeyQ': if (cruise.state.kind === 'flyer') { cruise.shiftTier(-1); flash(`altitude tier ${cruise.state.tierIdx + 1}`); } break;
      case 'KeyE': if (cruise.state.kind === 'flyer') { cruise.shiftTier(1); flash(`altitude tier ${cruise.state.tierIdx + 1}`); } break;
      case 'KeyH': stopCruise(); resetCameraToCity(true); flash('centered camera on city'); break;
      case 'Escape': if (cityRadial && cityRadial.isOpen()) cityRadial.close(false); else stopCruise(); break;
      default: break;
    }
    return;
  }
  const tool = TOOLS.find((t) => t.key && 'Digit' + t.key === e.code);
  if (tool) { setMode(tool.id); return; }
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    const wp = WEAPONS.find((w) => w.key && 'Key' + w.key === e.code);
    if (wp) { setMode(wp.id); return; }
    const lt = LIFE_TOOLS.find((t) => t.key && 'Key' + t.key === e.code);
    if (lt) { setMode(lt.id); return; }
  }
  if (isBrush() && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
    state.brush.radius = Math.max(0, Math.min(8, state.brush.radius + (e.code === 'BracketRight' ? 1 : -1)));
    syncBrushUI();
    return;
  }
  switch (e.code) {
    case 'Tab': e.preventDefault(); if (cityRadial) { if (cityRadial.isOpen()) cityRadial.close(false); else cityRadial.open(-1, false); } break;
    case 'KeyV': startCruise(e.shiftKey ? 'flyer' : 'car'); break;
    case 'Digit1': setMode('select'); break;
    case 'Digit2': setMode('place'); break;
    case 'KeyG': if (lot) startGrab(lot); break;
    case 'KeyR': if (lot) { lot.rot = ((lot.rot + (e.shiftKey ? -15 : 15) + 540) % 360) - 180; lotGridDirty = true; dirty = true; syncSelectionUI(); } break;
    case 'KeyN': if (lot) { lot.seed = Math.floor(Math.random() * 1e9); dirty = true; syncSelectionUI(); } break;
    case 'KeyF': if (lot) focusLot(lot); break;
    case 'KeyH': resetCameraToCity(true); flash('centered camera on city'); break;
    case 'BracketRight': if (lot) { lot.height = Math.min(300, lot.height + 6); dirty = true; syncSelectionUI(); } break;
    case 'BracketLeft': if (lot) { lot.height = Math.max(4, lot.height - 6); dirty = true; syncSelectionUI(); } break;
    case 'Delete': case 'Backspace': if (lot) deleteLot(lot); break;
    case 'Escape': if (cityRadial && cityRadial.isOpen()) cityRadial.close(false); else if (state.mode === 'grab') endGrab(false); else select(-1); break;
    default: break;
  }
});
window.addEventListener('keyup', (e) => { keys.delete(e.code); if (state.mouse && e.key === 'Shift') state.mouse.shift = false; });
window.addEventListener('keydown', (e) => { if (state.mouse && e.key === 'Shift') state.mouse.shift = true; });
window.addEventListener('blur', () => keys.clear());

function updateCamera(dt) {
  const { fwd, right } = camBasis();
  const flat = [Math.sin(cam.yaw), 0, Math.cos(cam.yaw)];
  const sp = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 140 : 40) * dt;
  const mv = [0, 0, 0];
  const add = (v, s) => { for (let i = 0; i < 3; i++) mv[i] += v[i] * s; };
  if (keys.has('KeyW') || keys.has('ArrowUp')) add(fwd, 1);
  if (keys.has('KeyS') || keys.has('ArrowDown')) add(fwd, -1);
  if (keys.has('KeyA') || keys.has('ArrowLeft')) add(right, -1);
  if (keys.has('KeyD') || keys.has('ArrowRight')) add(right, 1);
  if (keys.has('KeyE') || keys.has('Space')) mv[1] += 1;
  if (keys.has('KeyQ')) mv[1] -= 1;
  void flat;
  for (let i = 0; i < 3; i++) cam.pos[i] += mv[i] * sp;
  cam.pos[1] = Math.max(0.5, cam.pos[1]);
}

// ------------------------------------------------------------------ selection / tools
function lotById(id) { return scene.lots.find((l) => l.id === id) || null; }

function undo() {
  endStroke();
  const top = scene.paint.undoStack[scene.paint.undoStack.length - 1];
  if (scene.paint.undo()) {
    if (top && top._wid) weapons.clearChunksForStroke(top._wid);
    dirty = true;
    flash('undo');
  }
}
function redo() { endStroke(); if (scene.paint.redo()) { dirty = true; flash('redo'); } }

// Convert a generated lot into painted cells so it can be edited with brushes.
// Cells follow the building's actual masses (setbacks, tiers, drums), not just
// its footprint. Undo restores the generated lot. Works inside an open stroke.
const LOT_STYLE = { Tower: 'concrete', Megablock: 'pods', Stack: 'shanty', Spire: 'glass', Plaza: null };
const SOLID_MATS = [MATERIALS.concrete, MATERIALS.metal, MATERIALS.facade, MATERIALS.glass];
function lotCells(lot) {
  const P = paintDims();
  const yaw = (lot.rot * Math.PI) / 180, c = Math.cos(yaw), sn = Math.sin(yaw);
  const R = Math.hypot(lot.w, lot.d) / 2;
  const inFoot = (x, z) => {
    const dx = (x + 0.5) * P.cell - lot.x, dz = (z + 0.5) * P.cell - lot.z;
    const lx = dx * c - dz * sn, lz = dx * sn + dz * c;
    return Math.abs(lx) <= lot.w / 2 && Math.abs(lz) <= lot.d / 2;
  };
  const built = scene.cache.get(lot.id);
  const solids = ((built && built.prims) || []).filter((p) => p.op === 0 && (p.type === PRIM.box || p.type === PRIM.cylY) &&
    SOLID_MATS.indexOf(p.mat) >= 0 && Math.min(p.h[0], p.h[2]) >= 1.5 && p.h[1] >= 1.0);
  const inside = (x, y, z) => {
    const px = (x + 0.5) * P.cell, py = (y + 0.5) * P.floor, pz = (z + 0.5) * P.cell;
    for (const p of solids) {
      const dx = px - p.c[0], dz = pz - p.c[2], cy = Math.cos(p.yaw), sy = Math.sin(p.yaw);
      const lx = dx * cy - dz * sy, lz = dx * sy + dz * cy, ly = py - p.c[1];
      if (Math.abs(ly) > p.h[1]) continue;
      if (p.type === PRIM.box ? Math.abs(lx) <= p.h[0] && Math.abs(lz) <= p.h[2] : (lx / p.h[0]) ** 2 + (lz / p.h[2]) ** 2 <= 1) return true;
    }
    return false;
  };
  const top = Math.max(1, Math.ceil(Math.max(lot.maxY || 0, lot.height || 10) / P.floor));
  const out = [];
  for (let x = Math.floor((lot.x - R) / P.cell); x <= Math.ceil((lot.x + R) / P.cell); x++) {
    for (let z = Math.floor((lot.z - R) / P.cell); z <= Math.ceil((lot.z + R) / P.cell); z++) {
      if (!inFoot(x, z)) continue;
      for (let y = 0; y < top; y++) if (inside(x, y, z)) out.push([x, y, z]);
    }
  }
  if (!out.length) {
    // nothing chunky enough to sample: fall back to footprint x height
    const floors = Math.max(1, Math.round((lot.height || 10) / P.floor));
    for (let x = Math.floor((lot.x - R) / P.cell); x <= Math.ceil((lot.x + R) / P.cell); x++) {
      for (let z = Math.floor((lot.z - R) / P.cell); z <= Math.ceil((lot.z + R) / P.cell); z++) {
        if (inFoot(x, z)) for (let y = 0; y < floors; y++) out.push([x, y, z]);
      }
    }
  }
  return out;
}
// painted style closest to what the generated building is mostly made of
function lotStyle(lot) {
  const base = LOT_STYLE[lot.type] === undefined ? 'concrete' : LOT_STYLE[lot.type];
  if (!base || base === 'pods' || base === 'shanty') return base;
  const built = scene.cache.get(lot.id);
  const area = {};
  for (const p of (built && built.prims) || []) {
    if (p.op !== 0 || SOLID_MATS.indexOf(p.mat) < 0 || !p.h) continue;
    const a = (p.h[0] + p.h[2]) * p.h[1]; // side area
    area[p.mat] = (area[p.mat] || 0) + a;
  }
  const best = Object.keys(area).sort((x, y) => area[y] - area[x])[0];
  if (+best === MATERIALS.glass) return 'glass';
  if (+best === MATERIALS.metal) return 'industrial';
  return base;
}
function voxelizeLot(lot, quiet) {
  const style = lotStyle(lot);
  if (!style) { if (!quiet) flash(`${lot.type} lots can't be converted to painted cells`); return false; }
  const hue = lot.hue >= 0 ? lot.hue : lot.seed % 8;
  const v = { s: style, h: hue, d: lot.detail === undefined ? 1 : lot.detail };
  const own = !scene.paint.stroke;
  if (own) scene.paint.begin();
  for (const [x, y, z] of lotCells(lot)) if (!scene.paint.has(x, y, z)) scene.paint.setVox(x, y, z, v);
  scene.paint.recordLotRemoved(lot);
  if (own) scene.paint.end();
  deleteLot(lot);
  if (!quiet) flash(`${lot.type} → painted ${style} cells (undo restores it)`);
  return true;
}
// 2D spatial hash over scene.lots for O(1) lotAt() queries (24m cells, integer-packed keys)
const LOT_CELL = 24;
const lotGrid = new Map();
let lotGridDirty = true;
let lotGridRef = null;
let lotGridLen = -1;

function rebuildLotIndex() {
  lotGrid.clear();
  const lots = scene.lots;
  for (let i = 0; i < lots.length; i++) {
    const lot = lots[i];
    const yaw = ((lot.rot || 0) * Math.PI) / 180;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    lot._cosYaw = c;
    lot._sinYaw = s;
    const hw = lot.w * 0.5, hd = lot.d * 0.5;
    const ac = Math.abs(c), as = Math.abs(s);
    const ex = hw * ac + hd * as;
    const ez = hw * as + hd * ac;
    const x0 = Math.floor((lot.x - ex) / LOT_CELL);
    const x1 = Math.floor((lot.x + ex) / LOT_CELL);
    const z0 = Math.floor((lot.z - ez) / LOT_CELL);
    const z1 = Math.floor((lot.z + ez) / LOT_CELL);
    for (let cz = z0; cz <= z1; cz++) {
      const zOff = cz + 0x80000;
      for (let cx = x0; cx <= x1; cx++) {
        const key = (cx + 0x80000) * 0x100000 + zOff;
        let bucket = lotGrid.get(key);
        if (!bucket) { bucket = []; lotGrid.set(key, bucket); }
        bucket.push(lot);
      }
    }
  }
  lotGridDirty = false;
  lotGridRef = lots;
  lotGridLen = lots.length;
}

// generated lot containing a world point (within a small margin)
function lotAtXYZ(px, py, pz, m) {
  if (lotGridDirty || lotGridRef !== scene.lots || lotGridLen !== scene.lots.length) {
    rebuildLotIndex();
  }
  if (lotGrid.size === 0) return null;
  // Scale query margin by sqrt(2) so rotated lot corners expanded by m in local space are always covered
  const qm = m > 0 ? m * 1.42 : 0;
  const x0 = Math.floor((px - qm) / LOT_CELL);
  const x1 = Math.floor((px + qm) / LOT_CELL);
  const z0 = Math.floor((pz - qm) / LOT_CELL);
  const z1 = Math.floor((pz + qm) / LOT_CELL);
  if (x0 === x1 && z0 === z1) {
    const bucket = lotGrid.get((x0 + 0x80000) * 0x100000 + (z0 + 0x80000));
    if (!bucket) return null;
    for (let i = 0; i < bucket.length; i++) {
      const lot = bucket[i];
      if (py > (lot.maxY || lot.height || 0) + m) continue;
      const c = lot._cosYaw, s = lot._sinYaw;
      const dx = px - lot.x, dz = pz - lot.z;
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      if (Math.abs(lx) <= lot.w * 0.5 + m && Math.abs(lz) <= lot.d * 0.5 + m) return lot;
    }
    return null;
  }
  for (let cz = z0; cz <= z1; cz++) {
    const zOff = cz + 0x80000;
    for (let cx = x0; cx <= x1; cx++) {
      const bucket = lotGrid.get((cx + 0x80000) * 0x100000 + zOff);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const lot = bucket[i];
        if (py > (lot.maxY || lot.height || 0) + m) continue;
        const c = lot._cosYaw, s = lot._sinYaw;
        const dx = px - lot.x, dz = pz - lot.z;
        const lx = dx * c - dz * s, lz = dx * s + dz * c;
        if (Math.abs(lx) <= lot.w * 0.5 + m && Math.abs(lz) <= lot.d * 0.5 + m) return lot;
      }
    }
  }
  return null;
}

function lotAt(p, margin) {
  return lotAtXYZ(p[0], p[1], p[2], margin === undefined ? 0.6 : margin);
}
scene.paint.onLots = (add, remove) => {
  scene.lots = scene.lots.filter((l) => remove.indexOf(l) < 0).concat(add.filter((l) => scene.lots.indexOf(l) < 0));
  select(-1);
  dirty = true;
};

function select(id) {
  state.selected = id;
  syncSelectionUI();
}

function deleteLot(lot) {
  const blk = lot && lot._blk;
  scene.lots = scene.lots.filter((l) => l !== lot);
  if (state.city.endless && blk) snapshotEndlessBlock(blk);
  select(-1);
  dirty = true;
}

function startGrab(lot) {
  state.mode = 'grab';
  const off = state.hover ? [lot.x - state.hover[0], lot.z - state.hover[1]] : [0, 0];
  state.grab = { orig: [lot.x, lot.z], off };
  updateModeUI();
}
function endGrab(commit) {
  const lot = lotById(state.selected);
  if (!commit && lot && state.grab) { lot.x = state.grab.orig[0]; lot.z = state.grab.orig[1]; lotGridDirty = true; dirty = true; }
  state.grab = null;
  state.mode = 'select';
  updateModeUI();
  syncSelectionUI();
}
function setMode(m) {
  if (state.mode === 'grab') endGrab(false);
  if (state.firing) { state.firing = false; if (scene.paint.stroke && !state.stroke) scene.paint.end(); }
  endStroke();
  state.mode = m;
  updateModeUI();
}
function updateModeUI() {
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  $('#placeOpts').style.display = state.mode === 'place' ? '' : 'none';
  $('#brushOpts').style.display = isBrush() ? '' : 'none';
  for (const r of brushRows) r.row.style.display = !r.tools || r.tools.indexOf(state.mode) >= 0 ? '' : 'none';
  const ret = $('#padReticle');
  if (ret) {
    ret.style.setProperty('--rc', isWeapon() ? '#ff2a6d' : isLife() ? '#39ff14' : isBrush() ? '#05d9e8' : '#ffd02a');
  }
  const tool = TOOLS.find((t) => t.id === state.mode);
  const wp = WEAPONS.find((w) => w.id === state.mode);
  const lt = LIFE_TOOLS.find((t) => t.id === state.mode);
  $('#modeHint').textContent = tool
    ? tool.hint + ' · [ ] size · alt-click: pick · right-drag: look · ⌘Z / ⇧⌘Z undo/redo'
    : wp
      ? wp.hint + ' · right-drag: look · ⌘Z restores buildings'
      : lt
        ? lt.hint + ' · right-drag: look'
        : {
          select: 'click a building to select · G grab · R rotate · N reseed · [ ] height · F focus · Del delete',
          place: 'click the ground to emplace a new lot',
          grab: 'move the mouse to drag · click to drop · Esc cancel',
        }[state.mode];
  if (typeof updatePadHud === 'function') updatePadHud();
}

// ------------------------------------------------------------------ UI builders
function slider(parent, label, min, max, step, get, set) {
  const row = document.createElement('label');
  row.className = 'row';
  row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><output></output>`;
  const inp = row.querySelector('input'), out = row.querySelector('output');
  const fmt = (v) => (Math.abs(v) >= 100 || step >= 1 ? Math.round(v) : (+v).toFixed(step < 0.01 ? 4 : 2));
  const sync = () => { const v = get(); inp.value = v; out.textContent = fmt(v); };
  inp.addEventListener('input', () => { set(parseFloat(inp.value)); out.textContent = fmt(inp.value); });
  parent.appendChild(row);
  sync();
  return { sync, row };
}
function checkbox(parent, label, get, set) {
  const row = document.createElement('label');
  row.className = 'row';
  row.innerHTML = `<span>${label}</span><input type="checkbox">`;
  const inp = row.querySelector('input');
  inp.checked = get();
  inp.addEventListener('change', () => set(inp.checked));
  parent.appendChild(row);
  return { row, sync: () => { inp.checked = get(); } };
}
function selectBox(parent, label, options, get, set) {
  const row = document.createElement('label');
  row.className = 'row';
  row.innerHTML = `<span>${label}</span><select></select>`;
  const sel = row.querySelector('select');
  const fill = (opts) => {
    sel.innerHTML = opts.map((o) => `<option value="${o}">${o}</option>`).join('');
    sel.value = get();
  };
  fill(options);
  sel.addEventListener('change', () => { set(sel.value); sel.blur(); });
  parent.appendChild(row);
  return { fill, row, sync: () => { sel.value = get(); } };
}

let selControls = [];
let typeSelects = [];
let brushRows = []; // {row, sync, tools}
const NEON_SWATCH = ['#ff2a6d', '#05d9e8', '#ff9e00', '#b300ff', '#39ff14', '#ff00c8', '#00ffa3', '#fff200'];

function syncBrushUI() {
  for (const r of brushRows) if (r.sync) r.sync();
  const sw = $('#hueSwatch');
  if (sw) sw.style.background = NEON_SWATCH[state.brush.hue % NEON_SWATCH.length];
}

function buildToolbox() {
  const tb = $('#toolButtons');
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.dataset.mode = t.id;
    b.textContent = (t.key ? t.key + ' · ' : '') + t.label;
    b.title = t.hint;
    b.addEventListener('click', () => setMode(t.id));
    tb.appendChild(b);
  }
  const o = $('#brushOpts');
  const B = state.brush;
  const G = scene.grammar;
  const add = (ctrl, tools) => { ctrl.tools = tools || null; brushRows.push(ctrl); return ctrl; };
  const ALL_AREA = ['raise', 'mass', 'add', 'erase', 'style', 'hue', 'detail', 'sign', 'roof'];
  add(slider(o, 'size (cells)', 0, 8, 1, () => B.radius, (x) => (B.radius = x)), ALL_AREA);
  add(checkbox(o, 'round brush', () => B.round, (x) => (B.round = x)), ALL_AREA);
  add(selectBox(o, 'style', G.styles || ['concrete'], () => B.style, (x) => (B.style = x)), ['raise', 'mass', 'add', 'style', 'bridge']);
  const hue = add(slider(o, 'hue <i id="hueSwatch"></i>', 0, 7, 1, () => B.hue, (x) => { B.hue = x; syncBrushUI(); }), ['raise', 'mass', 'add', 'hue', 'sign', 'roof', 'bridge']);
  void hue;
  add(slider(o, 'detail', 0, 2, 0.5, () => B.detail, (x) => (B.detail = x)), ['raise', 'mass', 'add', 'detail']);
  add(slider(o, 'floors', 1, 80, 1, () => B.floors, (x) => (B.floors = x)), ['mass']);
  add(selectBox(o, 'sign', G.signs || ['billboard'], () => B.sign, (x) => (B.sign = x)), ['sign']);
  add(selectBox(o, 'roof', G.roofs || ['auto'], () => B.roof, (x) => (B.roof = x)), ['roof']);
  add(slider(o, 'bridge width', 1, 3, 1, () => B.bridgeW, (x) => (B.bridgeW = x)), ['bridge']);
  $('#undoBtn').addEventListener('click', undo);
  $('#redoBtn').addEventListener('click', redo);
  $('#clearPaint').addEventListener('click', () => { endStroke(); scene.paint.clear(); dirty = true; });
  syncBrushUI();
}

function refreshBrushLists() {
  const G = scene.grammar;
  for (const r of brushRows) {
    if (!r.fill) continue;
    const label = r.row.querySelector('span').textContent;
    if (label === 'style' && G.styles) r.fill(G.styles);
    if (label === 'sign' && G.signs) r.fill(G.signs);
    if (label === 'roof' && G.roofs) r.fill(G.roofs);
  }
}

function buildUI() {
  const v = $('#viewPanel');
  const dayCtrl = slider(v, 'time of day', 0, 1, 0.02, () => state.view.daytime, (x) => {
    state.view.daytime = x;
    syncDayBtn();
  });
  const dayBtn = $('#dayToggle');
  function syncDayBtn() {
    if (!dayBtn) return;
    const d = state.view.daytime;
    dayBtn.textContent = d > 0.65 ? '☀' : d > 0.2 ? '◐' : '☾';
    dayBtn.title = d > 0.5 ? 'switch to night' : 'switch to daytime';
  }
  function toggleDaytime() {
    state.view.daytime = state.view.daytime > 0.5 ? 0 : 1;
    dayCtrl.sync();
    syncDayBtn();
    flash(state.view.daytime > 0.5 ? 'daytime' : 'night');
  }
  window._toggleDaytime = toggleDaytime;
  if (dayBtn) {
    dayBtn.addEventListener('click', toggleDaytime);
    syncDayBtn();
  }
  slider(v, 'resolution', 0.25, 2, 0.05, () => state.view.resScale, (x) => { state.view.resScale = x; resize(); });
  slider(v, 'exposure', 0.3, 4, 0.05, () => state.view.exposure, (x) => (state.view.exposure = x));
  slider(v, 'fog', 0, 0.015, 0.0005, () => state.view.fog, (x) => (state.view.fog = x));
  slider(v, 'neon glow', 0, 0.15, 0.005, () => state.view.glow, (x) => (state.view.glow = x));
  slider(v, 'wetness', 0, 1, 0.05, () => state.view.wet, (x) => (state.view.wet = x));
  slider(v, 'lit windows', 0, 2, 0.05, () => state.view.lit, (x) => (state.view.lit = x));
  slider(v, 'max steps', 48, 400, 8, () => state.view.steps, (x) => (state.view.steps = x));
  slider(v, 'fov', 30, 100, 1, () => state.view.fov, (x) => (state.view.fov = x));
  const LIGHT = ['classic', 'shadows', 'full GI', 'analytical GI'];
  const lightCtrl = selectBox(v, 'lighting', LIGHT, () => LIGHT[renderer ? renderer.quality : 2], (x) => renderer && renderer.setQuality(LIGHT.indexOf(x)));
  slider(v, 'bloom', 0, 0.2, 0.005, () => state.view.bloom, (x) => { state.view.bloom = x; if (renderer) renderer.setBloom(x); });
  const reflCtrl = checkbox(v, 'reflections', () => state.view.reflections, (x) => (state.view.reflections = x));
  const rainCtrl = checkbox(v, 'rain', () => state.view.rain, (x) => (state.view.rain = x));
  selectBox(v, 'debug', ['off', 'steps', 'cell load', 'prim evals'], () => ['off', 'steps', 'cell load', 'prim evals'][state.view.debug], (x) => (state.view.debug = ['off', 'steps', 'cell load', 'prim evals'].indexOf(x)));

  const c = $('#cityPanel');
  const endlessCtrl = checkbox(c, 'endless city', () => !!state.city.endless, (x) => {
    state.city.endless = x;
    if (x && (state.city.radius < 4 || state.city.radius > 6)) { state.city.radius = 5; radiusCtrl.sync(); }
    regenerateCity();
    if (!x) resetCameraToCity(false);
    flash(x ? 'ENDLESS CITY MODE — fly forever!' : 'finite city mode · camera centered');
  });
  const layoutCtrl = selectBox(c, 'layout', ['grid', 'radial', 'organic'], () => state.city.layout || 'grid', (x) => { state.city.layout = x; regenerateCity(); });
  const ZONE_OPTS = ['mixed districts', 'heavy industrial', 'neon downtown'];
  const ZONE_IDS = ['mixed', 'industrial', 'downtown'];
  const zoneCtrl = selectBox(c, 'zone', ZONE_OPTS, () => ZONE_OPTS[Math.max(0, ZONE_IDS.indexOf(state.city.zone || 'mixed'))], (x) => {
    state.city.zone = ZONE_IDS[Math.max(0, ZONE_OPTS.indexOf(x))];
    regenerateCity();
  });
  const seedCtrl = slider(c, 'seed', 1, 9999, 1, () => state.city.seed, (x) => (state.city.seed = x));
  const radiusCtrl = slider(c, 'radius (blocks)', 0, 12, 1, () => state.city.radius, (x) => (state.city.radius = x));
  const blockCtrl = slider(c, 'block size', 24, 80, 1, () => state.city.block, (x) => (state.city.block = x));
  const streetCtrl = slider(c, 'street width', 6, 24, 1, () => state.city.street, (x) => (state.city.street = x));
  const densityCtrl = slider(c, 'density', 0.1, 1, 0.01, () => state.city.density, (x) => (state.city.density = x));
  const heightCtrl = slider(c, 'height scale', 0.2, 2.5, 0.05, () => state.city.heightScale, (x) => (state.city.heightScale = x));

  const p = $('#placeOpts');
  typeSelects.push(selectBox(p, 'type', scene.grammar.types, () => state.place.type, (x) => (state.place.type = x)));
  const placeWCtrl = slider(p, 'width', 3, 60, 0.5, () => state.place.w, (x) => (state.place.w = x));
  const placeDCtrl = slider(p, 'depth', 3, 60, 0.5, () => state.place.d, (x) => (state.place.d = x));
  const placeHCtrl = slider(p, 'height', 4, 250, 1, () => state.place.height, (x) => (state.place.height = x));
  window._citySyncCtrls = {
    dayCtrl, lightCtrl, reflCtrl, rainCtrl, endlessCtrl, layoutCtrl, zoneCtrl,
    seedCtrl, radiusCtrl, blockCtrl, streetCtrl, densityCtrl, heightCtrl,
    placeWCtrl, placeDCtrl, placeHCtrl, LIGHT, ZONE_IDS, ZONE_OPTS,
  };

  const s = $('#selPanel');
  const L = () => lotById(state.selected) || {};
  const setL = (k) => (x) => { const l = lotById(state.selected); if (l) { l[k] = x; l._edited = true; if (k === 'w' || k === 'd' || k === 'rot' || k === 'x' || k === 'z') lotGridDirty = true; dirty = true; } };
  const ts = selectBox(s, 'type', scene.grammar.types, () => L().type, setL('type'));
  typeSelects.push(ts);
  selControls = [
    ts,
    slider(s, 'seed', 0, 999999999, 1, () => L().seed || 0, setL('seed')),
    slider(s, 'height', 4, 300, 1, () => L().height || 0, setL('height')),
    slider(s, 'width', 4, 80, 0.5, () => L().w || 0, setL('w')),
    slider(s, 'depth', 4, 80, 0.5, () => L().d || 0, setL('d')),
    slider(s, 'rotation', -180, 180, 1, () => L().rot || 0, setL('rot')),
    slider(s, 'neon hue (-1 rnd)', -1, 7, 1, () => (L().hue === undefined ? -1 : L().hue), setL('hue')),
    slider(s, 'detail', 0, 2, 0.05, () => (L().detail === undefined ? 1 : L().detail), setL('detail')),
    slider(s, 'lit fraction', 0, 1, 0.01, () => L().lit || 0, setL('lit')),
  ];

  document.querySelectorAll('#ui > .panel [data-mode]:not(#toolButtons *):not(#weaponButtons *):not(#lifeButtons *)').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  buildToolbox();
  const wb = $('#weaponButtons');
  for (const w of WEAPONS) {
    const b = document.createElement('button');
    b.dataset.mode = w.id;
    b.textContent = `${w.key} · ${w.name}`;
    b.title = w.hint;
    b.addEventListener('click', () => setMode(w.id));
    wb.appendChild(b);
  }
  const wo = $('#weaponOpts');
  slider(wo, 'blast power', 0.5, 2.0, 0.1, () => weapons.power, (x) => (weapons.power = x));
  const rmRow = checkbox(wo, 'remove blocks', () => weapons.removeBlocks, (x) => {
    weapons.removeBlocks = x;
    gravRow.row.style.opacity = x ? '' : '0.45';
  });
  const gravRow = checkbox(wo, 'gravity collapse', () => weapons.gravityCollapse, (x) => (weapons.gravityCollapse = x));
  void rmRow;
  checkbox(wo, 'sound effects', () => weapons.sound, (x) => (weapons.sound = x));
  $('#clearWreck').addEventListener('click', () => { weapons.clear(); flash('wreckage & craters cleared'); });

  const lb = $('#lifeButtons');
  for (const t of LIFE_TOOLS) {
    const b = document.createElement('button');
    b.dataset.mode = t.id;
    b.textContent = `${t.key} · ${t.label}`;
    b.title = t.hint;
    b.addEventListener('click', () => setMode(t.id));
    lb.appendChild(b);
  }
  const lo = $('#lifeOpts');
  skyTrafficCtrl = slider(lo, 'sky traffic', 0, 56, 2, () => cityLife.skyTraffic, (x) => cityLife.setSkyTraffic(x, state.city, cam.pos));
  selectBox(lo, 'prop type', PROP_KINDS, () => cityLife.propKind, (x) => (cityLife.propKind = x));
  if ($('#cruiseCarBtn')) $('#cruiseCarBtn').addEventListener('click', () => startCruise('car'));
  if ($('#cruiseFlyerBtn')) $('#cruiseFlyerBtn').addEventListener('click', () => startCruise('flyer'));
  if ($('#cruiseToggle')) $('#cruiseToggle').addEventListener('click', () => {
    if (cruise.isActive()) stopCruise();
    else startCruise('car');
  });
  $('#populateBtn').addEventListener('click', () => {
    endlessAutoLife = true;
    cityLife.populateStreets(state.city, cam.pos);
    if (cityLife.skyTraffic === 0) {
      cityLife.setSkyTraffic(36, state.city, cam.pos);
      skyTrafficCtrl.sync();
    }
    const c = cityLife.countSummary();
    flash(`populated: ${c.flyers} flyers · ${c.cars} cars · ${c.people} people · ${c.props} props`);
  });
  $('#clearLifeBtn').addEventListener('click', () => {
    endlessAutoLife = false;
    cityLife.clear(false);
    skyTrafficCtrl.sync();
    flash('cleared props, traffic & crowd');
  });

  $('#voxBtn').addEventListener('click', () => { const l = lotById(state.selected); if (l) voxelizeLot(l); });
  $('#regen').addEventListener('click', regenerateCity);
  if ($('#centerCam')) $('#centerCam').addEventListener('click', () => { resetCameraToCity(true); flash('centered camera on city'); });
  $('#clear').addEventListener('click', () => { weapons.clear(); cityLife.clear(false); if (skyTrafficCtrl) skyTrafficCtrl.sync(); scene.lots = []; select(-1); dirty = true; });
  $('#reseed').addEventListener('click', () => { const l = lotById(state.selected); if (l) { l.seed = Math.floor(Math.random() * 1e9); dirty = true; syncSelectionUI(); } });
  $('#grabBtn').addEventListener('click', () => { const l = lotById(state.selected); if (l) startGrab(l); });
  $('#focusBtn').addEventListener('click', () => { const l = lotById(state.selected); if (l) focusLot(l); });
  $('#delBtn').addEventListener('click', () => { const l = lotById(state.selected); if (l) deleteLot(l); });
  $('#dupBtn').addEventListener('click', () => {
    const l = lotById(state.selected);
    if (!l) return;
    const n = Object.assign({}, l, { id: nextId++, x: l.x + l.w + 4, seed: Math.floor(Math.random() * 1e9), _edited: true });
    const [nbx, nbz] = endlessBlockOf(n.x, n.z);
    n._blk = `${nbx},${nbz}`;
    scene.lots.push(n); select(n.id); dirty = true;
  });
  $('#applyRules').addEventListener('click', () => applyRules($('#rules').value));
  $('#resetRules').addEventListener('click', () => { $('#rules').value = defaultRules; applyRules(defaultRules); });
  $('#save').addEventListener('click', () => {
    localStorage.setItem('shapecity', JSON.stringify({ lots: scene.lots.map(stripLot), paint: scene.paint.serialize(), rules: rulesSrc, city: state.city, cam }));
    flash('saved to localStorage');
  });
  $('#load').addEventListener('click', () => {
    const raw = localStorage.getItem('shapecity');
    if (!raw) return flash('nothing saved');
    const d = JSON.parse(raw);
    if (d.rules) { $('#rules').value = d.rules; applyRules(d.rules); }
    Object.assign(state.city, d.city || {});
    scene.lots = d.lots || [];
    scene.paint.load(d.paint);
    nextId = scene.lots.reduce((m, l) => Math.max(m, l.id), 0) + 1;
    if (d.cam) Object.assign(cam, d.cam);
    select(-1); dirty = true;
    flash('loaded');
  });
  $('#exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ lots: scene.lots.map(stripLot), paint: scene.paint.serialize(), rules: rulesSrc })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'city.json'; a.click();
  });
  document.querySelectorAll('.panel h3').forEach((h) => h.addEventListener('click', () => h.parentElement.classList.toggle('collapsed')));
  $('#toggleUI').addEventListener('click', () => document.body.classList.toggle('noui'));
  if ($('#radialToggle')) $('#radialToggle').addEventListener('click', () => {
    if (cityRadial) { if (cityRadial.isOpen()) cityRadial.close(false); else cityRadial.open(-1, false); }
  });
  updateModeUI();
  syncSelectionUI();
}

function stripLot(l) {
  const o = Object.assign({}, l);
  delete o.maxY;
  delete o._cosYaw;
  delete o._sinYaw;
  return o;
}

function refreshTypeLists() {
  if (!scene.grammar) return;
  for (const t of typeSelects) t.fill(scene.grammar.types);
  refreshBrushLists();
}

function syncSelectionUI() {
  const lot = lotById(state.selected);
  $('#selPanel').style.display = lot ? '' : 'none';
  $('#selTitle').textContent = lot ? `Selected · lot #${lot.id}` : '';
  if (lot) for (const c of selControls) c.sync();
}

let flashTimer = 0;
function flash(msg) {
  statusEl.textContent = msg;
  statusEl.style.opacity = 1;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (statusEl.style.opacity = 0), 1500);
}

// ------------------------------------------------------------------ frame
function resize() {
  // the canvas is full resolution; the renderer marches resScale (relative to CSS pixels)
  // of it and upscales sharply
  const s = state.view.resScale;
  const maxDpr = s <= 0.75 ? 1 : 1.5;
  const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
  canvas.width = Math.max(64, Math.floor(canvas.clientWidth * dpr));
  canvas.height = Math.max(64, Math.floor(canvas.clientHeight * dpr));
  if (renderer) renderer.setRenderScale(s / dpr);
}
window.addEventListener('resize', resize);

const U = new Float32Array(UNIFORM_VEC4S * 4);
let lastPickValid = false, lastPickTime = 0;
let lpMx = 0, lpMy = 0, lpCx = 0, lpCy = 0, lpCz = 0, lpYaw = 0, lpPitch = 0, lpPrims = -1, lpRefs = -1;
let lastActors = 0, lastLights = 0;
const vbeamBuf = new Float32Array(MAX_VBEAMS * VBEAM_FLOATS);
const _topFlyerD2 = new Float32Array(8);
const _topFlyer = new Array(8);
let prevVolBeamN = -1;
let cachedTowers = null;
let cachedTowersRef = null;
let cachedTowersLen = -1;
const SEARCHLIGHT_COLS = [
  [0.08, 0.82, 1.0],
  [1.0, 0.18, 0.56],
  [1.0, 0.62, 0.14],
  [0.14, 0.96, 0.78],
  [0.62, 0.24, 1.0],
  [1.0, 0.36, 0.22],
];
function writeVolBeam(n, ax, ay, az, w0, bx, by, bz, w1, r, g, b, sc) {
  const o = n * VBEAM_FLOATS;
  vbeamBuf[o] = ax; vbeamBuf[o + 1] = ay; vbeamBuf[o + 2] = az; vbeamBuf[o + 3] = w0;
  vbeamBuf[o + 4] = bx; vbeamBuf[o + 5] = by; vbeamBuf[o + 6] = bz; vbeamBuf[o + 7] = w1;
  vbeamBuf[o + 8] = r;  vbeamBuf[o + 9] = g;  vbeamBuf[o + 10] = b; vbeamBuf[o + 11] = sc;
}
function packCityVolBeams(tSec) {
  let n = 0;
  // 1. Active weapon beams (Ion Cannon, Hyper-Railgun, Nuke reentry)
  const wBeams = weapons.beams;
  for (let i = 0; i < wBeams.length && n < MAX_VBEAMS; i++) {
    const bm = wBeams[i];
    const fade = Math.max(0, 1 - bm.age / Math.max(bm.life, 0.01));
    const em = (bm.em || 5.0) * fade * 0.65;
    if (em < 0.05) continue;
    const r0 = Math.max(0.18, bm.r0 || 0.5);
    const r1 = Math.max(0.18, bm.r1 || r0);
    writeVolBeam(n++, bm.a[0], bm.a[1], bm.a[2], r0, bm.e[0], bm.e[1], bm.e[2], r1,
      bm.col[0] * em, bm.col[1] * em, bm.col[2] * em, 1.5);
  }
  // 2. Sweeping megatower searchlights (top 6 tallest buildings)
  if (scene.lots !== cachedTowersRef || scene.lots.length !== cachedTowersLen) {
    cachedTowersRef = scene.lots;
    cachedTowersLen = scene.lots.length;
    cachedTowers = scene.lots
      .filter((l) => (l.maxY || l.height || 0) >= 34)
      .slice()
      .sort((a, b) => (b.maxY || b.height || 0) - (a.maxY || a.height || 0))
      .slice(0, 6);
  }
  if (cachedTowers && state.view.daytime < 0.7) {
    const gMeta = grid && grid.grid;
    const edgeFadeW = state.city.endless ? Math.max(55, (state.city.block + state.city.street) * 1.55) : 0;
    for (let i = 0; i < cachedTowers.length && n < MAX_VBEAMS - 8; i++) {
      const lot = cachedTowers[i];
      let vis = 1.0;
      if (edgeFadeW > 0 && gMeta) {
        const gminX = gMeta.minX, gminZ = gMeta.minZ;
        const gmaxX = gminX + gMeta.nx * gMeta.cs, gmaxZ = gminZ + gMeta.nz * gMeta.cs;
        const ed = Math.min(lot.x - gminX, gmaxX - lot.x, lot.z - gminZ, gmaxZ - lot.z);
        const s = Math.max(0, Math.min(1, ed / edgeFadeW));
        vis = s * s * (3 - 2 * s);
        if (vis < 0.03) continue;
      }
      const topY = (lot.maxY || lot.height || 60) + 1.2;
      const spd = 0.22 + (i % 3) * 0.09;
      const az = tSec * spd + i * 1.37;
      const tilt = 0.36 + 0.16 * Math.sin(tSec * (0.31 + i * 0.05) + i);
      const len = 135.0;
      const dx = Math.sin(az) * Math.sin(tilt) * len;
      const dy = Math.cos(tilt) * len;
      const dz = Math.cos(az) * Math.sin(tilt) * len;
      const col = SEARCHLIGHT_COLS[i % SEARCHLIGHT_COLS.length];
      const pwr = 0.28 * vis;
      writeVolBeam(n++, lot.x, topY, lot.z, 0.55, lot.x + dx, topY + dy, lot.z + dz, 6.2,
        col[0] * pwr, col[1] * pwr, col[2] * pwr, 0.75);
    }
  }
  // 3. Nearest flying spinner volumetric headlight cones (zero-alloc top-8 insertion)
  const flyers = cityLife.flyers;
  if (flyers && flyers.length && state.view.daytime < 0.75) {
    const cx = cam.pos[0], cy = cam.pos[1], cz = cam.pos[2];
    let nearN = 0;
    for (let i = 0; i < flyers.length; i++) {
      const fl = flyers[i];
      if (!fl.flying) continue;
      const fx = fl.x - cx, fy = fl.y - cy, fz = fl.z - cz;
      const d2 = fx * fx + fy * fy + fz * fz;
      if (d2 >= 175 * 175) continue;
      if (nearN < 8 || d2 < _topFlyerD2[nearN - 1]) {
        let j = nearN < 8 ? nearN++ : 7;
        while (j > 0 && d2 < _topFlyerD2[j - 1]) {
          _topFlyerD2[j] = _topFlyerD2[j - 1];
          _topFlyer[j] = _topFlyer[j - 1];
          j--;
        }
        _topFlyerD2[j] = d2;
        _topFlyer[j] = fl;
      }
    }
    for (let i = 0; i < nearN && n < MAX_VBEAMS; i++) {
      const fl = _topFlyer[i];
      const sx = Math.sin(fl.yaw), sz = Math.cos(fl.yaw);
      const ax = fl.x + sx * 2.2, ay = fl.y - 0.15, az = fl.z + sz * 2.2;
      const len = fl.patrol ? 22.0 : 15.5;
      const bx = ax + sx * len, by = ay - len * 0.22, bz = az + sz * len;
      const r = fl.patrol ? 0.18 : 0.95;
      const g = fl.patrol ? 0.86 : 0.88;
      const b = fl.patrol ? 1.0 : 0.78;
      const pwr = fl.patrol ? 0.65 : 0.42;
      writeVolBeam(n++, ax, ay, az, 0.28, bx, by, bz, fl.patrol ? 2.1 : 1.55,
        r * pwr, g * pwr, b * pwr, 0.48);
    }
    for (let i = 0; i < nearN; i++) _topFlyer[i] = null;
  }
  if (n > 0 || prevVolBeamN !== 0) {
    renderer.setVolBeams(vbeamBuf, n, 1.0);
    prevVolBeamN = n;
  }
}
let last = performance.now(), fpsAcc = 0, fpsN = 0;
const t0 = performance.now();

const KBM_HELP = 'drag / right-drag: look · WASD: move · Q/E: down/up · shift: fast · wheel: dolly · Tab: radial menu';
const MODE_CATS = () => [
  { name: 'Weapons', color: '#ff2a6d', ids: WEAPON_IDS },
  { name: 'Build', color: '#05d9e8', ids: ['select', 'place', 'raise', 'mass', 'add', 'erase', 'bridge', 'roof', 'sign', 'hue'] },
  { name: 'Living City', color: '#39ff14', ids: LIFE_TOOL_IDS },
];
let skyTrafficCtrl = null;
let padLifeLast = null;
const cityPad = createCityGamepad({
  onConnect: (info) => {
    const n = cityPad.displayNumber ? cityPad.displayNumber(info.slot) : ((info.slot ?? 0) + 1);
    flash(`${info.labels.name} Pad #${n} connected — hold ${info.labels.prev} or press ${info.labels.radial} for Radial Wheel`);
    if (shouldAutoLock()) tryLockPointer();
    if (isIgnoreMouseActive()) {
      document.body.classList.add('pad-active');
      syncDesktopUiVis();
    }
    syncPadLockHint();
    updatePadHelp();
    updatePadHud();
  },
  onSwitch: (info) => {
    const n = cityPad.displayNumber ? cityPad.displayNumber(info.slot) : ((info.slot ?? 0) + 1);
    flash(`Switched to ${info.labels.name} Pad #${n}`);
    updatePadHelp();
    updatePadHud();
  },
  onDisconnect: () => {
    if (cityRadial && cityRadial.isOpen()) cityRadial.close(false);
    document.body.classList.remove('pad-active', 'pad-hide-ui');
    releasePointerLock();
    syncPadLockHint();
    updatePadHelp();
    updatePadHud();
  },
  onActiveChange: (on) => {
    document.body.classList.toggle('pad-active', on || isIgnoreMouseActive());
    syncDesktopUiVis();
    if (on) { lastCityMouse.x = -1; lastCityMouse.y = -1; drag = null; }
    else if (!isIgnoreMouseActive()) releasePointerLock();
    syncPadLockHint();
    updatePadHelp();
    updatePadHud();
  },
});

const WEAPON_ICONS = {
  orbital: '⚡', railgun: '━', missiles: '☄', singularity: '◉', thermite: '✹', nuke: '☢',
};
const BUILD_META = {
  select: { icon: '⊹', short: 'Select', label: 'Select / Grab', sub: 'RT pick lot · LT grab · X reseed' },
  place:  { icon: '▣', short: 'Emplace', label: 'Emplace Lot', sub: 'RT place building · D-pad type/height' },
  raise:  { icon: '▲', short: 'Raise', label: 'Raise Floors', sub: 'RT raise floors · LT lower' },
  mass:   { icon: '■', short: 'Mass', label: 'Mass Block', sub: 'RT paint block · LT clear' },
  add:    { icon: '＋', short: 'Add', label: 'Add Voxels', sub: 'RT extrude face · LT erase' },
  erase:  { icon: '−', short: 'Carve', label: 'Carve / Erase', sub: 'RT carve arches & gaps' },
  bridge: { icon: '═', short: 'Bridge', label: 'Skybridge', sub: 'RT span skybridge · LT remove' },
  roof:   { icon: '⌂', short: 'Roof', label: 'Roof Props', sub: 'RT paint roof · D-pad ▲▼ prop' },
  sign:   { icon: '◈', short: 'Signs', label: 'Neon Signs', sub: 'RT paint sign · D-pad ▲▼ sign' },
  hue:    { icon: '◐', short: 'Hue', label: 'Neon Hue', sub: 'RT repaint neon · D-pad ▲▼ hue' },
};
const LIFE_META = {
  people: { icon: '●', short: 'People', label: 'Crowd', sub: 'RT spawn walking pedestrians' },
  cars:   { icon: '▤', short: 'Cars', label: 'Street Cars', sub: 'RT spawn driving neon cars' },
  flyers: { icon: '▲', short: 'Flyers', label: 'Sky Flyers', sub: 'RT launch aerial spinners' },
  props:  { icon: '⬡', short: 'Props', label: 'Street Props', sub: 'RT drop props · D-pad ◄► type' },
};
const HUE_NAMES = ['Cyan', 'Magenta', 'Lime', 'Amber', 'Violet', 'Coral', 'Mint', 'Ice'];

function buildRadialRings() {
  const ctrls = window._citySyncCtrls || {};
  const LIGHT = ctrls.LIGHT || ['classic', 'shadows', 'full GI', 'analytical GI'];
  const ZONE_IDS = ctrls.ZONE_IDS || ['mixed', 'industrial', 'downtown'];
  const ZONE_SHORT = { mixed: 'Mixed', industrial: 'Industrial', downtown: 'Downtown' };
  const LAYOUTS = ['grid', 'radial', 'organic'];
  const curZone = state.city.zone || 'mixed';
  const curLayout = state.city.layout || 'grid';
  const curLightIdx = renderer ? renderer.quality : 2;
  const isDay = (state.view.daytime || 0) > 0.5;

  const weaponsRing = {
    name: 'Weapons',
    color: '#ff2a6d',
    items: [
      ...WEAPONS.map((w) => ({
        id: w.id,
        icon: WEAPON_ICONS[w.id] || '✹',
        short: w.name.replace('hyper-', '').replace('micro-', '').replace('tactical ', ''),
        label: w.name,
        sub: w.hint,
        active: state.mode === w.id,
        act: () => { setMode(w.id); flash(`weapon: ${w.name}`); },
      })),
      {
        id: 'blast-power',
        icon: '⚡',
        short: 'Power',
        badge: `${weapons.power.toFixed(1)}×`,
        label: `Blast Power: ${weapons.power.toFixed(1)}×`,
        sub: 'LT / RT to adjust explosion & beam scale',
        keepOpen: true,
        step: (dir) => {
          weapons.power = Math.max(0.5, Math.min(2.0, +(weapons.power + dir * 0.2).toFixed(1)));
          flash(`blast power: ${weapons.power.toFixed(1)}×`);
          updatePadHud();
        },
      },
      {
        id: 'clear-wreck',
        icon: '✕',
        short: 'Clear',
        label: 'Clear Wreckage',
        sub: 'Remove craters, debris & collapsed chunks',
        keepOpen: true,
        act: () => { weapons.clear(); flash('wreckage & craters cleared'); },
      },
    ],
  };

  const buildIds = ['select', 'place', 'raise', 'mass', 'add', 'erase', 'bridge', 'roof', 'sign', 'style'];
  const buildRing = {
    name: 'Build',
    color: '#05d9e8',
    items: buildIds.map((id) => {
      const m = BUILD_META[id] || (id === 'style'
        ? { icon: '▤', short: 'Style', label: 'Repaint Style', sub: 'RT repaint architectural style of cells' }
        : { icon: '◆', short: id, label: id, sub: '' });
      return {
        id,
        icon: m.icon,
        short: m.short,
        label: m.label,
        sub: m.sub,
        active: state.mode === id || (id === 'select' && state.mode === 'grab'),
        act: () => { setMode(id); flash(modeDisplayName(id)); },
      };
    }),
  };

  // Dedicated STYLE & LOT ring for full building size, style, hue, detail & lot actions on controller!
  const G = scene.grammar || {};
  const styles = (G.styles && G.styles.length) ? G.styles : ['concrete', 'glass', 'industrial'];
  const types = (G.types && G.types.length) ? G.types : ['Tower'];
  const selLot = lotById(state.selected);
  const curType = selLot ? selLot.type : state.place.type;
  const curW = selLot ? selLot.w : state.place.w;
  const curD = selLot ? selLot.d : state.place.d;
  const curH = selLot ? selLot.height : (state.mode === 'mass' ? state.brush.floors : state.place.height);
  const curHueName = HUE_NAMES[state.brush.hue % HUE_NAMES.length];

  const styleRing = {
    name: 'Style',
    color: '#c070ff',
    items: [
      {
        id: 'brush-size',
        icon: '◯',
        short: 'Size',
        badge: `${state.brush.radius}`,
        label: `Brush Size: ${state.brush.radius}`,
        sub: 'LT / RT to resize brush radius (0–8 cells)',
        keepOpen: true,
        step: (dir) => {
          state.brush.radius = Math.max(0, Math.min(8, state.brush.radius + dir));
          syncBrushUI(); updatePadHud();
          flash(`brush size: ${state.brush.radius}`);
        },
      },
      {
        id: 'brush-round',
        icon: state.brush.round ? '●' : '■',
        short: state.brush.round ? 'Round' : 'Square',
        badge: state.brush.round ? 'ON' : 'BOX',
        label: `Brush Shape: ${state.brush.round ? 'Round' : 'Square'}`,
        sub: 'Toggle round circular vs square box brush',
        active: !!state.brush.round,
        keepOpen: true,
        act: () => {
          state.brush.round = !state.brush.round;
          syncBrushUI(); updatePadHud();
          flash(state.brush.round ? 'brush: round' : 'brush: square');
        },
      },
      {
        id: 'paint-style',
        icon: '▤',
        short: 'Style',
        badge: state.brush.style,
        label: `Style: ${state.brush.style}`,
        sub: 'LT / RT cycle architecture style for painted structures',
        keepOpen: true,
        step: (dir) => {
          const i = (styles.indexOf(state.brush.style) + dir + styles.length) % styles.length;
          state.brush.style = styles[i];
          syncBrushUI(); updatePadHud();
          flash(`paint style: ${state.brush.style}`);
        },
      },
      {
        id: 'paint-hue',
        icon: '◐',
        short: 'Hue',
        badge: curHueName,
        label: `Neon Hue: ${curHueName}`,
        sub: selLot ? 'LT / RT change neon hue on brush & selected lot' : 'LT / RT change neon palette hue (0–7)',
        keepOpen: true,
        step: (dir) => {
          state.brush.hue = (state.brush.hue + dir + 8) % 8;
          if (selLot) { selLot.hue = state.brush.hue; selLot._edited = true; dirty = true; syncSelectionUI(); }
          syncBrushUI(); updatePadHud();
          flash(`neon hue: ${HUE_NAMES[state.brush.hue % HUE_NAMES.length]}`);
        },
      },
      {
        id: 'paint-detail',
        icon: '❖',
        short: 'Detail',
        badge: `${state.brush.detail.toFixed(1)}`,
        label: `Detail: ${state.brush.detail.toFixed(1)}`,
        sub: 'LT / RT adjust detail (0 plain · 1 normal · 2 busy)',
        keepOpen: true,
        step: (dir) => {
          state.brush.detail = Math.max(0, Math.min(2, +(state.brush.detail + dir * 0.5).toFixed(1)));
          if (selLot) { selLot.detail = state.brush.detail; selLot._edited = true; dirty = true; syncSelectionUI(); }
          syncBrushUI(); updatePadHud();
          flash(`detail: ${state.brush.detail.toFixed(1)}`);
        },
      },
      {
        id: 'lot-type',
        icon: '▣',
        short: 'Bldg Type',
        badge: curType.slice(0, 10),
        label: `Type: ${curType}`,
        sub: selLot ? 'LT / RT change selected building grammar' : 'LT / RT choose building type to emplace',
        keepOpen: true,
        step: (dir) => {
          const i = (types.indexOf(curType) + dir + types.length) % types.length;
          if (selLot) {
            selLot.type = types[i]; selLot._edited = true; dirty = true; syncSelectionUI();
          } else {
            state.place.type = types[i];
            for (const s of typeSelects) s.sync();
          }
          updatePadHud();
          flash(`building type: ${types[i]}`);
        },
      },
      {
        id: 'lot-footprint',
        icon: '⬚',
        short: 'Footprint',
        badge: `${Math.round(curW)}×${Math.round(curD)}m`,
        label: `Footprint: ${Math.round(curW)}×${Math.round(curD)} m`,
        sub: selLot ? 'LT / RT resize selected lot width & depth' : 'LT / RT resize emplace building width & depth',
        keepOpen: true,
        step: (dir) => {
          if (selLot) {
            selLot.w = Math.max(4, Math.min(80, selLot.w + dir * 3));
            selLot.d = Math.max(4, Math.min(80, selLot.d + dir * 3));
            selLot._edited = true; dirty = true; syncSelectionUI();
            flash(`lot footprint: ${Math.round(selLot.w)}×${Math.round(selLot.d)}m`);
          } else {
            state.place.w = Math.max(4, Math.min(60, state.place.w + dir * 3));
            state.place.d = Math.max(4, Math.min(60, state.place.d + dir * 3));
            if (ctrls.placeWCtrl) ctrls.placeWCtrl.sync();
            if (ctrls.placeDCtrl) ctrls.placeDCtrl.sync();
            flash(`emplace footprint: ${Math.round(state.place.w)}×${Math.round(state.place.d)}m`);
          }
          updatePadHud();
        },
      },
      {
        id: 'lot-height',
        icon: '⇕',
        short: state.mode === 'mass' && !selLot ? 'Floors' : 'Height',
        badge: state.mode === 'mass' && !selLot ? `${curH} fl` : `${Math.round(curH)}m`,
        label: state.mode === 'mass' && !selLot ? `Mass Floors: ${curH}` : `Height: ${Math.round(curH)} m`,
        sub: 'LT / RT adjust height (selected lot / emplace / mass)',
        keepOpen: true,
        step: (dir) => {
          if (selLot) {
            selLot.height = Math.max(4, Math.min(300, selLot.height + dir * 10));
            selLot._edited = true; dirty = true; syncSelectionUI();
            flash(`lot height: ${selLot.height}m`);
          } else if (state.mode === 'mass') {
            state.brush.floors = Math.max(1, Math.min(80, state.brush.floors + dir * 3));
            syncBrushUI();
            flash(`mass floors: ${state.brush.floors}`);
          } else {
            state.place.height = Math.max(4, Math.min(250, state.place.height + dir * 12));
            if (ctrls.placeHCtrl) ctrls.placeHCtrl.sync();
            flash(`emplace height: ${state.place.height}m`);
          }
          updatePadHud();
        },
      },
      {
        id: 'lot-dup-vox',
        icon: selLot ? '⧉' : '◈',
        short: selLot ? 'Voxelize' : 'Hue Paint',
        label: selLot ? 'Voxelize → Paint' : 'Neon Hue Brush',
        sub: selLot ? 'Convert selected lot to editable painted voxels' : 'Equip Neon Hue repaint brush',
        keepOpen: false,
        act: () => {
          if (selLot) voxelizeLot(selLot);
          else { setMode('hue'); flash('brush: hue'); }
        },
      },
      {
        id: 'lot-del-dup',
        icon: selLot ? '✕' : '❖',
        short: selLot ? 'Delete Lot' : 'Detail Brush',
        label: selLot ? 'Delete Selected Lot' : 'Detail Brush',
        sub: selLot ? 'Delete the currently selected building' : 'Equip Detail repaint brush',
        keepOpen: false,
        act: () => {
          if (selLot) { deleteLot(selLot); flash('deleted building'); }
          else { setMode('detail'); flash('brush: detail'); }
        },
      },
    ],
  };

  const livingRing = {
    name: 'Living',
    color: '#39ff14',
    items: [
      {
        id: 'cruise-car',
        icon: '🚗',
        short: cruise.isActive() && cruise.state.kind === 'car' ? 'Exit Car' : 'Car Cruise',
        badge: cruise.isActive() && cruise.state.kind === 'car' ? 'ON' : '',
        label: cruise.isActive() && cruise.state.kind === 'car' ? 'Exit Street Car Cruise' : 'Street Car Cruise',
        sub: 'Auto-drive cyberpunk coupe with modeled interior & free-look',
        active: cruise.isActive() && cruise.state.kind === 'car',
        keepOpen: false,
        act: () => {
          if (cruise.isActive() && cruise.state.kind === 'car') stopCruise();
          else startCruise('car');
        },
      },
      {
        id: 'cruise-flyer',
        icon: '🛸',
        short: cruise.isActive() && cruise.state.kind === 'flyer' ? 'Exit Flyer' : 'Flyer Cruise',
        badge: cruise.isActive() && cruise.state.kind === 'flyer' ? 'ON' : '',
        label: cruise.isActive() && cruise.state.kind === 'flyer' ? 'Exit Spinner Cruise' : 'Flying Spinner Cruise',
        sub: 'Auto-fly panoramic cyberpunk spinner through neon skyways',
        active: cruise.isActive() && cruise.state.kind === 'flyer',
        keepOpen: false,
        act: () => {
          if (cruise.isActive() && cruise.state.kind === 'flyer') stopCruise();
          else startCruise('flyer');
        },
      },
      ...LIFE_TOOLS.map((t) => {
        const m = LIFE_META[t.id] || { icon: '●', short: t.label, label: t.label, sub: t.hint };
        return {
          id: t.id,
          icon: m.icon,
          short: m.short,
          label: m.label,
          sub: m.sub,
          active: state.mode === t.id,
          act: () => { setMode(t.id); flash(`living city: ${t.label}`); },
        };
      }),
      {
        id: 'prop-kind',
        icon: '⬡',
        short: 'Prop Type',
        badge: cityLife.propKind,
        label: `Prop: ${cityLife.propKind}`,
        sub: 'LT / RT choose street prop type to place',
        keepOpen: true,
        step: (dir) => {
          const i = (PROP_KINDS.indexOf(cityLife.propKind) + dir + PROP_KINDS.length) % PROP_KINDS.length;
          cityLife.propKind = PROP_KINDS[i];
          flash(`prop: ${cityLife.propKind}`);
          updatePadHud();
        },
      },
      {
        id: 'sky-traffic',
        icon: '✈',
        short: 'Traffic',
        badge: `${cityLife.skyTraffic}`,
        label: `Sky Traffic: ${cityLife.skyTraffic}`,
        sub: 'LT / RT adjust flying spinner count (0–56)',
        keepOpen: true,
        step: (dir) => {
          cityLife.setSkyTraffic(Math.max(0, Math.min(56, cityLife.skyTraffic + dir * 6)), state.city, cam.pos);
          if (skyTrafficCtrl) skyTrafficCtrl.sync();
          flash(`sky traffic: ${cityLife.skyTraffic}`);
          updatePadHud();
        },
      },
      {
        id: 'populate',
        icon: '✦',
        short: 'Populate',
        label: 'Populate Streets',
        sub: 'Fill streets & skies with cars, flyers & crowd',
        keepOpen: true,
        act: () => {
          endlessAutoLife = true;
          cityLife.populateStreets(state.city, cam.pos);
          if (cityLife.skyTraffic === 0) {
            cityLife.setSkyTraffic(36, state.city, cam.pos);
            if (skyTrafficCtrl) skyTrafficCtrl.sync();
          }
          const c = cityLife.countSummary();
          flash(`populated: ${c.flyers} flyers · ${c.cars} cars · ${c.people} people`);
        },
      },
      {
        id: 'clear-life',
        icon: '✕',
        short: 'Clear',
        label: 'Clear Crowd',
        sub: 'Remove street props, traffic & pedestrians',
        keepOpen: true,
        act: () => {
          endlessAutoLife = false;
          cityLife.clear(false);
          if (skyTrafficCtrl) skyTrafficCtrl.sync();
          flash('cleared props, traffic & crowd');
        },
      },
    ],
  };

  // Dedicated CITY GEN ring: Endless Mode, Expanded Radius (1-12!), District, Layout, Height Scale, Density, Block/Street Size, Regen!
  const curRadius = state.city.radius || 4;
  const sideBlocks = state.city.endless ? (Math.max(4, Math.min(7, curRadius)) * 2 + 1) : (curRadius * 2 + 1);
  const cityRing = {
    name: 'City',
    color: '#ff9e00',
    items: [
      {
        id: 'endless',
        icon: '∞',
        short: 'Endless',
        badge: state.city.endless ? 'ON' : 'OFF',
        label: `Endless City (${state.city.endless ? 'ON' : 'OFF'})`,
        sub: 'Stream infinite deterministic city blocks as you fly',
        active: !!state.city.endless,
        keepOpen: true,
        act: () => {
          state.city.endless = !state.city.endless;
          if (state.city.endless && (state.city.radius < 4 || state.city.radius > 6)) state.city.radius = 5;
          if (ctrls.endlessCtrl) ctrls.endlessCtrl.sync();
          if (ctrls.radiusCtrl) ctrls.radiusCtrl.sync();
          regenerateCity();
          if (!state.city.endless) resetCameraToCity(false);
          flash(state.city.endless ? 'ENDLESS CITY MODE — fly forever!' : 'finite city mode · camera centered');
        },
      },
      {
        id: 'city-size',
        icon: '⊞',
        short: state.city.endless ? 'Horizon' : 'City Size',
        badge: `${sideBlocks}×${sideBlocks}`,
        label: state.city.endless ? `Stream Window: ${sideBlocks}×${sideBlocks} blks` : `City Size: ${sideBlocks}×${sideBlocks} blocks`,
        sub: state.city.endless ? 'LT / RT adjust active streaming horizon (9×9 to 15×15)' : 'LT / RT expand static city up to 25×25 blocks (>1.3 km!)',
        keepOpen: true,
        step: (dir) => {
          const mn = state.city.endless ? 4 : 1;
          const mx = state.city.endless ? 7 : 12;
          state.city.radius = Math.max(mn, Math.min(mx, (state.city.radius || 4) + dir));
          if (ctrls.radiusCtrl) ctrls.radiusCtrl.sync();
          regenerateCity();
          const sb = state.city.radius * 2 + 1;
          flash(state.city.endless ? `stream horizon: ${sb}×${sb} blocks` : `city size: ${sb}×${sb} blocks`);
        },
      },
      {
        id: 'zone',
        icon: '▣',
        short: 'District',
        badge: ZONE_SHORT[curZone] || curZone,
        label: `District: ${ZONE_SHORT[curZone] || curZone}`,
        sub: 'LT / RT cycle Mixed / Heavy Industrial / Downtown',
        keepOpen: true,
        step: (dir) => {
          const next = ZONE_IDS[(ZONE_IDS.indexOf(curZone) + dir + ZONE_IDS.length) % ZONE_IDS.length];
          state.city.zone = next;
          if (ctrls.zoneCtrl) ctrls.zoneCtrl.sync();
          regenerateCity();
          flash(`district: ${ZONE_SHORT[next] || next}`);
          updatePadHud();
        },
      },
      {
        id: 'layout',
        icon: '◎',
        short: 'Layout',
        badge: curLayout,
        label: `Layout: ${curLayout}`,
        sub: 'LT / RT cycle Grid / Radial / Organic street plan',
        keepOpen: true,
        step: (dir) => {
          const next = LAYOUTS[(LAYOUTS.indexOf(curLayout) + dir + LAYOUTS.length) % LAYOUTS.length];
          state.city.layout = next;
          if (ctrls.layoutCtrl) ctrls.layoutCtrl.sync();
          regenerateCity();
          flash(`layout: ${next}`);
          updatePadHud();
        },
      },
      {
        id: 'height-scale',
        icon: '⇕',
        short: 'Skyline',
        badge: `${(state.city.heightScale || 1).toFixed(2)}×`,
        label: `Skyline Height: ${(state.city.heightScale || 1).toFixed(2)}×`,
        sub: 'LT / RT scale city building heights (0.4×–2.4×)',
        keepOpen: true,
        step: (dir) => {
          state.city.heightScale = Math.max(0.4, Math.min(2.4, +((state.city.heightScale || 1) + dir * 0.2).toFixed(2)));
          if (ctrls.heightCtrl) ctrls.heightCtrl.sync();
          regenerateCity();
          flash(`skyline height: ${state.city.heightScale.toFixed(2)}×`);
        },
      },
      {
        id: 'density',
        icon: '▦',
        short: 'Density',
        badge: `${Math.round((state.city.density || 0.9) * 100)}%`,
        label: `City Density: ${Math.round((state.city.density || 0.9) * 100)}%`,
        sub: 'LT / RT adjust building density (20%–100%)',
        keepOpen: true,
        step: (dir) => {
          state.city.density = Math.max(0.2, Math.min(1.0, +((state.city.density || 0.9) + dir * 0.1).toFixed(2)));
          if (ctrls.densityCtrl) ctrls.densityCtrl.sync();
          regenerateCity();
          flash(`city density: ${Math.round(state.city.density * 100)}%`);
        },
      },
      {
        id: 'block-size',
        icon: '⬚',
        short: 'Blocks',
        badge: `${state.city.block}m`,
        label: `Block Size: ${state.city.block} m`,
        sub: 'LT / RT adjust city block width (24–76 m)',
        keepOpen: true,
        step: (dir) => {
          state.city.block = Math.max(24, Math.min(76, (state.city.block || 40) + dir * 6));
          if (ctrls.blockCtrl) ctrls.blockCtrl.sync();
          regenerateCity();
          flash(`block size: ${state.city.block}m`);
        },
      },
      {
        id: 'street-width',
        icon: '═',
        short: 'Streets',
        badge: `${state.city.street}m`,
        label: `Street Width: ${state.city.street} m`,
        sub: 'LT / RT adjust avenue width (6–24 m)',
        keepOpen: true,
        step: (dir) => {
          state.city.street = Math.max(6, Math.min(24, (state.city.street || 12) + dir * 2));
          if (ctrls.streetCtrl) ctrls.streetCtrl.sync();
          regenerateCity();
          flash(`street width: ${state.city.street}m`);
        },
      },
      {
        id: 'regen',
        icon: '↻',
        short: 'New Seed',
        badge: `#${state.city.seed}`,
        label: `Regenerate (#${state.city.seed})`,
        sub: 'Roll a new random seed and rebuild the city',
        keepOpen: true,
        act: () => {
          state.city.seed = 1 + Math.floor(Math.random() * 9998);
          if (ctrls.seedCtrl) ctrls.seedCtrl.sync();
          regenerateCity();
          flash(`new city · seed #${state.city.seed}`);
        },
      },
    ],
  };

  const worldRing = {
    name: 'World',
    color: '#ffe600',
    items: [
      {
        id: 'day',
        icon: isDay ? '☀' : '☾',
        short: 'Time',
        badge: isDay ? 'Day' : 'Night',
        label: isDay ? 'Time: Daytime' : 'Time: Night',
        sub: 'Toggle neon night / sunlit daytime',
        active: isDay,
        keepOpen: true,
        act: () => { if (window._toggleDaytime) window._toggleDaytime(); updatePadHud(); },
      },
      {
        id: 'rain',
        icon: '☂',
        short: 'Rain',
        badge: state.view.rain ? 'ON' : 'OFF',
        label: `Rain (${state.view.rain ? 'On' : 'Off'})`,
        sub: 'Toggle cyberpunk rainfall',
        active: !!state.view.rain,
        keepOpen: true,
        act: () => {
          state.view.rain = !state.view.rain;
          if (ctrls.rainCtrl) ctrls.rainCtrl.sync();
          flash(state.view.rain ? 'rain: on' : 'rain: off');
          updatePadHud();
        },
      },
      {
        id: 'lighting',
        icon: '✦',
        short: 'Lighting',
        badge: LIGHT[curLightIdx] || 'GI',
        label: `Lighting: ${LIGHT[curLightIdx] || 'GI'}`,
        sub: 'LT / RT cycle Classic / Shadows / Full GI / Analytical GI',
        keepOpen: true,
        step: (dir) => {
          const next = (curLightIdx + dir + LIGHT.length) % LIGHT.length;
          if (renderer) renderer.setQuality(next);
          if (ctrls.lightCtrl) ctrls.lightCtrl.sync();
          flash(`lighting: ${LIGHT[next]}`);
        },
      },
      {
        id: 'reflections',
        icon: '◈',
        short: 'Reflect',
        badge: state.view.reflections ? 'ON' : 'OFF',
        label: `Reflections (${state.view.reflections ? 'On' : 'Off'})`,
        sub: 'Toggle wet-street & glass reflections',
        active: !!state.view.reflections,
        keepOpen: true,
        act: () => {
          state.view.reflections = !state.view.reflections;
          if (ctrls.reflCtrl) ctrls.reflCtrl.sync();
          flash(state.view.reflections ? 'reflections: on' : 'reflections: off');
        },
      },
      {
        id: 'center-cam',
        icon: '⌖',
        short: 'Center Cam',
        label: 'Center Camera on City',
        sub: 'Warp camera back to the city skyline overview (H)',
        keepOpen: false,
        act: () => {
          if (cruise.isActive()) stopCruise();
          resetCameraToCity(true);
          if (state.city.endless) updateEndlessStream(performance.now() + 999);
          flash('centered camera on city');
        },
      },
      {
        id: 'world-cruise',
        icon: cruise.isActive() ? '✕' : '🚗',
        short: cruise.isActive() ? 'Exit Cruise' : 'Cruise Mode',
        badge: cruise.isActive() ? (cruise.state.kind === 'flyer' ? 'AV-9' : 'CAR') : '',
        label: cruise.isActive() ? 'Exit Cruise Mode' : 'Cyberpunk Cruise Mode',
        sub: cruise.isActive() ? 'Leave vehicle interior & return to free-fly' : 'Hop into the autopilot cyberpunk coupe (switch to spinner inside!)',
        active: cruise.isActive(),
        keepOpen: false,
        act: () => {
          if (cruise.isActive()) stopCruise();
          else startCruise('car');
        },
      },
      {
        id: 'save-city',
        icon: '▤',
        short: 'Save',
        label: 'Save City',
        sub: 'Save current lots, paint & camera to browser storage',
        keepOpen: true,
        act: () => {
          localStorage.setItem('shapecity', JSON.stringify({ lots: scene.lots.map(stripLot), paint: scene.paint.serialize(), rules: rulesSrc, city: state.city, cam }));
          flash('city saved');
        },
      },
      {
        id: 'ignore-mouse',
        icon: '⌖',
        short: 'Lock Mouse',
        badge: cityPadOpts.ignoreMouse ? 'ON' : 'OFF',
        label: `Ignore Mouse (${cityPadOpts.ignoreMouse ? 'On' : 'Off'})`,
        sub: 'SteamOS: block OS mouse & keep cursor locked',
        active: !!cityPadOpts.ignoreMouse,
        keepOpen: true,
        act: () => {
          cityPadOpts.ignoreMouse = !cityPadOpts.ignoreMouse;
          saveCityPadOpts();
          if (cityPadOpts.ignoreMouse) tryLockPointer();
          syncPadLockHint();
          flash(cityPadOpts.ignoreMouse ? 'ignore mouse: ON (SteamOS)' : 'ignore mouse: OFF');
        },
      },
      {
        id: 'sidebar',
        icon: '◧',
        short: 'Sidebar',
        badge: cityPadOpts.showDesktopUi ? 'ON' : 'OFF',
        label: `Desktop UI (${cityPadOpts.showDesktopUi ? 'Shown' : 'Hidden'})`,
        sub: 'Show or hide the full right-hand inspector',
        active: !!cityPadOpts.showDesktopUi,
        keepOpen: true,
        act: () => {
          cityPadOpts.showDesktopUi = !cityPadOpts.showDesktopUi;
          saveCityPadOpts();
          syncDesktopUiVis();
          flash(cityPadOpts.showDesktopUi ? 'desktop inspector: shown' : 'desktop inspector: hidden');
        },
      },
      {
        id: 'descent',
        icon: '↗',
        short: 'Descent',
        label: 'Play SHAPE//DESCENT ↗',
        sub: 'Jump into the Descent / Gauntlet Arcade game',
        keepOpen: false,
        act: () => { location.href = 'levels.html'; },
      },
    ],
  };

  return [weaponsRing, buildRing, styleRing, livingRing, cityRing, worldRing];
}

const cityRadial = createCityRadial($('#cityRadial'), buildRadialRings, {
  getLabels: () => cityPadLabels(cityPad.getStyle()),
  onSelect: () => {
    cityPad.rumble(0.18, 0.28, 55);
    updatePadHud();
  },
  onOpenChange: (isOpen) => {
    if (!isOpen) cityPad.swallowButtons();
    updateCruiseHud(true);
    updatePadHud();
  },
});

window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
  if (['Escape', 'Meta', 'Alt', 'Control', 'Shift', 'CapsLock', 'OS', 'Unidentified', 'Tab'].includes(e.key) || /^F\d+$/.test(e.key)) return;
  if (isIgnoreMouseActive()) return;
  if (cityPad.isActive()) cityPad.setInactive();
}, true);

function updatePadHelp() {
  const el = $('#help');
  if (!el) return;
  if (cityPad.isActive() || cityPad.isConnected()) {
    const p = cityPadLabels(cityPad.getStyle());
    el.textContent = `LS: fly · RS: look · ${p.up}/${p.down}: up/down · Hold ${p.prev} / ${p.radial}: Radial Menu · ${p.next}: next tool · ${p.world}: World Menu · ${p.fire}: use · ${p.alt}: erase/grab · ${p.undo}: undo`;
  } else {
    el.textContent = KBM_HELP;
  }
}

function updatePadHud() {
  const el = $('#cityPadHud');
  if (!el) return;
  const show = !EMBED && cityPad.isActive() && !cruise.isActive() && (!cityRadial || !cityRadial.isOpen());
  el.classList.toggle('hidden', !show);
  if (!show) return;
  const p = cityPadLabels(cityPad.getStyle());
  let cat = 'BUILD', accent = '#05d9e8', name = state.mode, meta = '';
  const wp = WEAPONS.find((w) => w.id === state.mode);
  const lt = LIFE_TOOLS.find((t) => t.id === state.mode);
  const bt = TOOLS.find((t) => t.id === state.mode);
  if (wp) {
    cat = 'WEAPON'; accent = '#ff2a6d'; name = wp.name;
    meta = `Power ${weapons.power.toFixed(1)}× (D-pad ◄►)`;
  } else if (lt) {
    cat = 'LIVING'; accent = '#39ff14'; name = lt.label;
    meta = state.mode === 'flyers' ? `Sky traffic ${cityLife.skyTraffic} (D-pad ◄►)` : `Prop: ${cityLife.propKind} (D-pad ◄►)`;
  } else if (bt) {
    cat = 'BRUSH'; accent = '#05d9e8'; name = bt.label;
    const extra = state.mode === 'sign' ? `Sign: ${state.brush.sign}`
      : state.mode === 'roof' ? `Roof: ${state.brush.roof}`
        : `Hue: ${HUE_NAMES[state.brush.hue % HUE_NAMES.length]}`;
    meta = `Size ${state.brush.radius} (◄►) · ${extra} (▲▼)`;
  } else if (state.mode === 'place') {
    cat = 'EMPLACE'; accent = '#05d9e8'; name = state.place.type;
    meta = `Height ${state.place.height}m (▲▼) · Type (◄►)`;
  } else {
    cat = state.mode === 'grab' ? 'GRAB' : 'SELECT'; accent = '#ffe600';
    const lot = lotById(state.selected);
    name = lot ? `${lot.type} #${lot.id}` : 'Aim at building';
    meta = lot ? `H ${lot.height}m (▲▼) · Rot ${lot.rot}° (◄►) · ${p.undo} reseed` : `${p.fire} select · ${p.alt} grab`;
  }
  const sectorBadge = state.city.endless ? ` · ∞ [${endlessCenter.bx},${endlessCenter.bz}]` : '';
  el.style.setProperty('--ha', accent);
  el.innerHTML = `<div class="cph-main"><span class="cph-cat">${cat}</span><span class="cph-tool">${name}</span><span class="cph-meta">${meta}${sectorBadge}</span></div>`
    + `<div class="cph-hints"><b>Hold ${p.prev} / ${p.radial}</b> Radial · <b>${p.next}</b> Next · <b>${p.world}</b> City/World · <b>${p.fire}</b> Use · <b>${p.alt}</b> Erase/Grab · <b>${p.undo}</b> Undo · <b>${p.boost}</b> Boost</div>`;
}

function modeDisplayName(id) {
  const wp = WEAPONS.find((w) => w.id === id);
  if (wp) return `weapon: ${wp.name}`;
  const lt = LIFE_TOOLS.find((t) => t.id === id);
  if (lt) return `living city: ${lt.label}`;
  const bt = TOOLS.find((t) => t.id === id);
  if (bt) return `brush: ${bt.label}`;
  return id === 'place' ? 'emplace lot' : id;
}

function updateCityGamepad(dt, now) {
  const pad = cityPad.poll();
  if (!pad || !pad.active) return;

  // 0) Radial Wheel Mode (Hold LB/L, or latched via Y/X or Menu/+)
  if (cityRadial.isOpen()) {
    // Stop any active fire/stroke while radial is open
    if (state.firing) { state.firing = false; if (scene.paint.stroke && !state.stroke) scene.paint.end(); }
    if (state.stroke) endStroke();
    const rsLen = Math.hypot(pad.rs[0], pad.rs[1]);
    const lsLen = Math.hypot(pad.ls[0], pad.ls[1]);
    if (rsLen >= lsLen && rsLen > 0.25) cityRadial.updateStick(pad.rs[0], pad.rs[1]);
    else if (lsLen > 0.25) cityRadial.updateStick(pad.ls[0], pad.ls[1]);

    if (pad.nextTool || pad.dRight) { cityRadial.cycleRing(1); cityPad.rumble(0.1, 0.16, 35); }
    else if (pad.dLeft || (!cityRadial.isHoldMode() && pad.lbJust)) { cityRadial.cycleRing(-1); cityPad.rumble(0.1, 0.16, 35); }

    // Live parameter tuning right on any tunable wedge via LT/RT or D-Pad ▲/▼!
    if (pad.fireJust || pad.dUp) {
      if (cityRadial.stepCurrent(1)) cityPad.rumble(0.12, 0.2, 35);
    } else if (pad.altJust || pad.dDown) {
      if (cityRadial.stepCurrent(-1)) cityPad.rumble(0.12, 0.2, 35);
    }

    if (cityRadial.isHoldMode() && pad.lbRel) {
      cityRadial.close(true); // release LB confirms highlighted slice!
    } else if (pad.confirmJust) {
      cityRadial.confirm(false);
    } else if (pad.cancelJust || pad.worldMenu || (!cityRadial.isHoldMode() && pad.radialToggle)) {
      cityRadial.close(false);
    }
    return;
  }

  // Open Radial Wheel immediately on LB hold, Y toggle, or Menu (City ring)
  if (pad.lbJust) {
    cityRadial.open(-1, true);
    return;
  }
  if (pad.radialToggle) {
    cityRadial.open(-1, false);
    return;
  }
  if (pad.worldMenu) {
    cityRadial.open(4, false); // Jump straight to City Gen ring (Endless, Size, District, Layout)!
    return;
  }

  // 0.5) Cyberpunk Car & Flying Spinner Cruise Mode Controls!
  if (cruise.isActive()) {
    if (Math.hypot(pad.rs[0], pad.rs[1]) > 0.01) {
      cruise.addLook(pad.rs[0] * 2.35 * dt, -pad.rs[1] * 1.85 * dt);
    }
    cruisePadThrottle = pad.fire ? 1 : 0;
    cruisePadBrake = pad.alt ? 1 : 0;

    // Edge-triggered turn queuing on LS ◄/► or D-Pad ◄/►
    const lsTurn = pad.ls[0] > 0.58 ? 1 : pad.ls[0] < -0.58 ? -1 : 0;
    if (lsTurn !== 0 && padCruiseTurnLatched === 0) {
      cruise.queueTurn(lsTurn);
      cityPad.rumble(0.12, 0.2, 45);
      flash(lsTurn < 0 ? 'queued LEFT turn' : 'queued RIGHT turn');
    }
    padCruiseTurnLatched = lsTurn;
    if (pad.dLeft) { cruise.queueTurn(-1); cityPad.rumble(0.12, 0.2, 45); flash('queued LEFT turn'); }
    else if (pad.dRight) { cruise.queueTurn(1); cityPad.rumble(0.12, 0.2, 45); flash('queued RIGHT turn'); }

    // Edge-triggered flyer altitude tier shift on LS ▲/▼ or D-Pad ▲/▼
    const lsTier = pad.ls[1] < -0.58 ? 1 : pad.ls[1] > 0.58 ? -1 : 0;
    if (cruise.state.kind === 'flyer') {
      if (lsTier !== 0 && padCruiseTierLatched === 0) {
        cruise.shiftTier(lsTier);
        cityPad.rumble(0.1, 0.16, 40);
        flash(`altitude tier ${cruise.state.tierIdx + 1}`);
      }
      if (pad.dUp) { cruise.shiftTier(1); cityPad.rumble(0.1, 0.16, 40); flash(`altitude tier ${cruise.state.tierIdx + 1}`); }
      else if (pad.dDown) { cruise.shiftTier(-1); cityPad.rumble(0.1, 0.16, 40); flash(`altitude tier ${cruise.state.tierIdx + 1}`); }
    }
    padCruiseTierLatched = lsTier;

    if (pad.confirmJust || pad.nextTool) {
      toggleCruiseKind();
      cityPad.rumble(0.28, 0.35, 90);
    } else if (pad.cancelJust) {
      stopCruise();
      cityPad.rumble(0.15, 0.2, 60);
    } else if (pad.undo) {
      cruise.centerHead();
      flash('view centered');
    }
    if (pad.toggleDay && window._toggleDaytime) window._toggleDaytime();
    return;
  }
  cruisePadThrottle = 0;
  cruisePadBrake = 0;

  // 1) Twin-stick flight + elevation
  const lookSpeed = 2.25 * dt;
  if (Math.hypot(pad.rs[0], pad.rs[1]) > 0.01) {
    cam.yaw -= pad.rs[0] * lookSpeed;
    cam.pitch = Math.max(-1.48, Math.min(1.48, cam.pitch - pad.rs[1] * lookSpeed * 0.85));
  }
  const { fwd, right } = camBasis();
  const sp = (pad.boost ? 130 : 42) * dt;
  const mv = [0, 0, 0];
  const add = (v, s) => { for (let i = 0; i < 3; i++) mv[i] += v[i] * s; };
  if (Math.abs(pad.ls[1]) > 0.01) add(fwd, -pad.ls[1]);
  if (Math.abs(pad.ls[0]) > 0.01) add(right, pad.ls[0]);
  if (pad.up) mv[1] += 1;
  if (pad.down) mv[1] -= 1;
  for (let i = 0; i < 3; i++) cam.pos[i] += mv[i] * sp;
  cam.pos[1] = Math.max(0.5, cam.pos[1]);

  // 2) Aim center reticle (feeds GPU picking, 3D brush preview, weapon radius, emplace ghost)
  const cx = canvas.clientWidth * 0.5;
  const cy = canvas.clientHeight * 0.5;
  const ray = rayFromScreen(cx, cy);
  state.hover = groundHit(ray);
  state.mouse = { x: cx, y: cy, shift: pad.alt };

  // Keep grabbed lot synced to center reticle
  if (state.mode === 'grab' && state.grab && state.hover) {
    const lot = lotById(state.selected);
    if (lot) {
      lot.x = Math.round((state.hover[0] + state.grab.off[0]) * 2) / 2;
      lot.z = Math.round((state.hover[1] + state.grab.off[1]) * 2) / 2;
      lotGridDirty = true;
      dirty = true;
      syncSelectionUI();
    }
  }

  // 3) Quick tool cycle (RB) + day/night + undo
  if (pad.toggleDay && window._toggleDaytime) window._toggleDaytime();
  if (pad.nextTool) {
    const cats = MODE_CATS();
    const curCat = cats.find((c) => c.ids.includes(state.mode)) || cats[0];
    const idx = Math.max(0, curCat.ids.indexOf(state.mode));
    const next = curCat.ids[(idx + 1) % curCat.ids.length];
    setMode(next);
    flash(modeDisplayName(next));
  }
  if (pad.undo) {
    const lot = lotById(state.selected);
    if (state.mode === 'select' && lot) {
      lot.seed = Math.floor(Math.random() * 1e9);
      dirty = true;
      syncSelectionUI();
      flash('reseeded building');
    } else {
      undo();
    }
  }

  // 4) Context-sensitive D-pad adjustments
  if (pad.dLeft || pad.dRight) {
    const step = pad.dRight ? 1 : -1;
    if (isBrush()) {
      state.brush.radius = Math.max(0, Math.min(8, state.brush.radius + step));
      syncBrushUI();
      updatePadHud();
      flash(`brush size: ${state.brush.radius}`);
    } else if (isWeapon()) {
      weapons.power = Math.max(0.5, Math.min(2.0, +(weapons.power + step * 0.2).toFixed(1)));
      updatePadHud();
      flash(`blast power: ${weapons.power.toFixed(1)}×`);
    } else if (state.mode === 'place') {
      const types = scene.grammar.types || ['Tower'];
      const ti = (types.indexOf(state.place.type) + step + types.length) % types.length;
      state.place.type = types[ti];
      for (const s of typeSelects) s.sync();
      updatePadHud();
      flash(`emplace: ${state.place.type}`);
    } else if (isLife()) {
      if (state.mode === 'flyers') {
        cityLife.setSkyTraffic(cityLife.skyTraffic + step * 4, state.city, cam.pos);
        if (skyTrafficCtrl) skyTrafficCtrl.sync();
        updatePadHud();
        flash(`sky traffic: ${cityLife.skyTraffic}`);
      } else {
        const ki = (PROP_KINDS.indexOf(cityLife.propKind) + step + PROP_KINDS.length) % PROP_KINDS.length;
        cityLife.propKind = PROP_KINDS[ki];
        updatePadHud();
        flash(`prop: ${cityLife.propKind}`);
      }
    } else if (state.selected >= 0) {
      const lot = lotById(state.selected);
      if (lot) {
        lot.rot = ((lot.rot + step * 15 + 540) % 360) - 180;
        lotGridDirty = true;
        dirty = true;
        syncSelectionUI();
        updatePadHud();
        flash(`rot: ${lot.rot}°`);
      }
    }
  }
  if (pad.dUp || pad.dDown) {
    const step = pad.dUp ? 1 : -1;
    if (isBrush()) {
      const G = scene.grammar;
      if (state.mode === 'sign' && G.signs && G.signs.length) {
        state.brush.sign = G.signs[(G.signs.indexOf(state.brush.sign) + step + G.signs.length) % G.signs.length];
        syncBrushUI();
        updatePadHud();
        flash(`sign: ${state.brush.sign}`);
      } else if (state.mode === 'roof' && G.roofs && G.roofs.length) {
        state.brush.roof = G.roofs[(G.roofs.indexOf(state.brush.roof) + step + G.roofs.length) % G.roofs.length];
        syncBrushUI();
        updatePadHud();
        flash(`roof: ${state.brush.roof}`);
      } else {
        state.brush.hue = (state.brush.hue + step + 8) % 8;
        syncBrushUI();
        updatePadHud();
        flash(`neon hue: ${HUE_NAMES[state.brush.hue % HUE_NAMES.length]}`);
      }
    } else if (state.mode === 'place') {
      state.place.height = Math.max(4, Math.min(250, state.place.height + step * 10));
      updatePadHud();
      flash(`height: ${state.place.height} m`);
    } else if (state.selected >= 0) {
      const lot = lotById(state.selected);
      if (lot) {
        lot.height = Math.max(4, Math.min(300, lot.height + step * 8));
        dirty = true;
        syncSelectionUI();
        updatePadHud();
        flash(`height: ${lot.height} m`);
      }
    }
  }

  // 5) Primary (RT) & Secondary (LT) trigger actions at center reticle
  const fakeEv = { clientX: cx, clientY: cy, shiftKey: pad.alt };
  if (isBrush()) {
    if (pad.fireJust || pad.altJust) startStroke({ clientX: cx, clientY: cy, shiftKey: pad.altJust || pad.alt });
    else if ((pad.fire || pad.alt) && state.stroke) continueStroke(fakeEv);
    if ((pad.fireRel || pad.altRel) && !pad.fire && !pad.alt) endStroke();
  } else if (isWeapon()) {
    if (pad.fireJust) {
      state.firing = true;
      const w = WEAPONS.find((x) => x.id === state.mode);
      if (w && w.hold && !scene.paint.stroke) scene.paint.begin();
      const t = weaponTarget(ray);
      if (t) {
        fireWeaponAt(t);
        cityPad.rumble(state.mode === 'nuke' ? 0.95 : 0.6, 0.45, state.mode === 'nuke' ? 350 : 140);
      }
    } else if (pad.fireRel) {
      state.firing = false;
      if (scene.paint.stroke && !state.stroke) scene.paint.end();
    }
  } else if (isLife()) {
    if (pad.fireJust) {
      const t = lifeTarget(ray);
      if (t) { spawnLifeAt(t); padLifeLast = t.slice(); cityPad.rumble(0.2, 0.25, 60); }
    } else if (pad.fire && padLifeLast && (state.mode === 'people' || state.mode === 'props')) {
      const t = lifeTarget(ray);
      const minD = state.mode === 'people' ? 2.4 : 3.2;
      if (t && Math.hypot(t[0] - padLifeLast[0], t[1] - padLifeLast[1], t[2] - padLifeLast[2]) >= minD) {
        spawnLifeAt(t); padLifeLast = t.slice();
      }
    } else if (pad.fireRel) {
      padLifeLast = null;
    }
  } else if (state.mode === 'grab') {
    if (pad.fireJust) endGrab(true);
    else if (pad.altJust) endGrab(false);
  } else if (state.mode === 'place') {
    if (pad.fireJust && state.hover) {
      const lot = {
        id: nextId++, x: Math.round(state.hover[0] * 2) / 2, z: Math.round(state.hover[1] * 2) / 2,
        w: state.place.w, d: state.place.d, rot: 0, type: state.place.type,
        seed: Math.floor(Math.random() * 1e9), height: state.place.height,
        hue: -1, detail: 1, lit: 0.4,
      };
      scene.lots.push(lot);
      select(lot.id);
      dirty = true;
      cityPad.rumble(0.35, 0.25, 90);
      flash(`emplaced ${lot.type}`);
    }
  } else {
    // select mode
    if (pad.fireJust) {
      const lot = pickLot(ray);
      select(lot ? lot.id : -1);
    } else if (pad.altJust) {
      const lot = lotById(state.selected);
      if (lot) startGrab(lot);
    }
  }
  void now;
}

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { $('#fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps · ${canvas.width}×${canvas.height}`; fpsAcc = 0; fpsN = 0; }

  if (!cruise.isActive()) updateCamera(dt);
  updateCityGamepad(dt, now);
  if (cruise.isActive()) {
    const kbThrottle = (keys.has('KeyW') || keys.has('ArrowUp')) ? 1 : 0;
    const kbBrake = (keys.has('KeyS') || keys.has('ArrowDown')) ? 1 : 0;
    cruise.update(dt, state.city, {
      groundY: lifeEnv.groundY,
      isBlocked: lifeEnv.isBlocked,
      props: cityLife.props,
    }, {
      throttle: Math.max(kbThrottle, cruisePadThrottle),
      brake: Math.max(kbBrake, cruisePadBrake),
    });
    cruise.applyToCamera(cam);
    updateCruiseHud(false);
  }
  updateEndlessStream(now);
  if (!cruise.isActive()) autoOrbit(now, dt);
  // holding the raise brush still keeps growing the columns
  const st = state.stroke;
  if (st && st.tool === 'raise' && state.mouse && now - st.t > 220) {
    st.t = now;
    const hit = brushHit(rayFromScreen(state.mouse.x, state.mouse.y));
    if (hit) dab(hit, st.erase);
  }
  // continuous orbital beam sweep while holding mouse button
  if (state.firing && state.mode === 'orbital' && state.mouse) {
    const t = weaponTarget(rayFromScreen(state.mouse.x, state.mouse.y));
    if (t) weapons.holdBeam(t, dt);
  }
  weapons.update(dt);
  if (cityLife.hasActive() || cityLife.skyTraffic > 0) cityLife.update(dt, state.city, lifeEnv);

  // throttle scene rebuilds slightly during rapid continuous weapon carving
  if (dirty && (!weapons.hasActive() || now - lastRebuild > 85)) rebuild();

  let nActors = 0, nCraters = Math.min(weapons.craters.length, 48);
  const anyDyn = weapons.hasActive() || cityLife.hasActive() || weapons.rigDirty;
  if (anyDyn || lastActors > 0 || lastLights > 0 || weapons.craterDirty) {
    const pk = weapons.pack(cam.pos, cityLife.hasActive() ? packCityLife : null);
    nActors = pk.nActors;
    nCraters = pk.nCraters;
    if (pk.rigUpdated) {
      renderer.setRigBuffer(weapons.rigHdrBuf, weapons.rigPrimBuf, weapons.rigPrimCount);
    }
    if (nActors > 0 || pk.nLights > 0 || lastActors > 0 || lastLights > 0) {
      renderer.setActors(weapons.actorBuf, nActors, weapons.lightBuf, pk.nLights);
      lastActors = nActors;
      lastLights = pk.nLights;
    }
    if (pk.craterDirty) renderer.setCraters(weapons.craterBuf, nCraters);
  }

  state.cursor = null;
  if (!cruise.isActive() && isBrush() && state.mouse) {
    const hit = brushHit(rayFromScreen(state.mouse.x, state.mouse.y));
    if (hit) {
      const P = paintDims();
      const erase = st ? st.erase : state.mouse.shift;
      state.cursor = preview(scene.paint, state.mode, hit, state.brush, erase, P.cell, P.floor);
    }
  } else if (!cruise.isActive() && (isWeapon() || isLife()) && state.mouse) {
    const ray = rayFromScreen(state.mouse.x, state.mouse.y);
    const t = isLife() ? lifeTarget(ray) : weaponTarget(ray);
    if (t) {
      if (isWeapon()) {
        const wp = WEAPONS.find((w) => w.id === state.mode);
        const r = (wp ? wp.radius : 6) * weapons.power * 0.55;
        state.cursor = {
          min: [t[0] - r, Math.max(0.05, t[1] - r), t[2] - r],
          max: [t[0] + r, Math.max(0.05, t[1] - r) + r * 2, t[2] + r],
          color: 1,
        };
      } else {
        const r = state.mode === 'flyers' ? 2.6 : state.mode === 'cars' ? 2.2 : state.mode === 'people' ? 0.65 : 1.0;
        const h = state.mode === 'flyers' ? 1.5 : state.mode === 'cars' ? 1.6 : 1.9;
        state.cursor = {
          min: [t[0] - r, Math.max(0.05, t[1]), t[2] - r],
          max: [t[0] + r, Math.max(0.05, t[1]) + h, t[2] + r],
          color: 0,
        };
      }
    }
  }
  const cur = state.cursor;
  let pickReq = null, pickNdcX = 0, pickNdcY = 0;
  const wantPick = !cruise.isActive() && (isBrush() || isWeapon() || isLife()) && state.mouse;
  const pickInterval = state.firing ? 65 : 500;
  if (wantPick) {
    const mx = state.mouse.x, my = state.mouse.y;
    const cx = cam.pos[0], cy = cam.pos[1], cz = cam.pos[2];
    const prims = grid.stats.prims, refs = grid.stats.refs;
    const changed = !lastPickValid || mx !== lpMx || my !== lpMy || cx !== lpCx || cy !== lpCy || cz !== lpCz
      || cam.yaw !== lpYaw || cam.pitch !== lpPitch || prims !== lpPrims || refs !== lpRefs;
    if (changed || now - lastPickTime > pickInterval) {
      lastPickValid = true;
      lpMx = mx; lpMy = my; lpCx = cx; lpCy = cy; lpCz = cz;
      lpYaw = cam.yaw; lpPitch = cam.pitch; lpPrims = prims; lpRefs = refs;
      lastPickTime = now;
      const ndc = screenNdc(mx, my);
      pickNdcX = ndc[0]; pickNdcY = ndc[1];
      pickReq = {
        meta: rayFromScreen(mx, my),
        onResult: (v, ray) => { state.pick = { ro: ray.ro, rd: ray.rd, t: v[0], n: [v[1], v[2], v[3]] }; },
      };
    }
  } else {
    lastPickValid = false;
    state.pick = null;
  }

  const { fwd, right: baseRight, up: baseUp } = camBasis();
  let right = baseRight, up = baseUp;
  if (cruise.isActive()) {
    const roll = cruise.state.bank * 0.42 * Math.cos(cruise.state.headYaw);
    if (Math.abs(roll) > 1e-4) {
      const cr = Math.cos(roll), sr = Math.sin(roll);
      right = [
        baseRight[0] * cr + baseUp[0] * sr,
        baseRight[1] * cr + baseUp[1] * sr,
        baseRight[2] * cr + baseUp[2] * sr,
      ];
      up = [
        baseUp[0] * cr - baseRight[0] * sr,
        baseUp[1] * cr - baseRight[1] * sr,
        baseUp[2] * cr - baseRight[2] * sr,
      ];
    }
  }
  const shk = weapons.shakeOffset();
  const v = state.view, g = grid.grid;
  const time = (now - t0) / 1000;
  lastFrameTimeSec = time;
  const effFov = cruise.isActive() ? Math.max(v.fov || 60, 68) : v.fov;
  const lotSel = lotById(state.selected);
  let gh0 = 0, gh1 = 0, gh2 = 0, gh3 = 0;
  let gh20 = 1, gh21 = 0, gh22 = 0;
  if (cruise.isActive() || isBrush() || isWeapon() || isLife()) {
    // gh20 = 1, gh21 = 0, gh22 = 0
  } else if (state.mode === 'place' && state.hover) {
    gh0 = state.hover[0]; gh1 = state.hover[1]; gh2 = state.place.w / 2; gh3 = state.place.d / 2;
    gh22 = 1;
  } else if (lotSel) {
    const yaw = (lotSel.rot * Math.PI) / 180;
    gh0 = lotSel.x; gh1 = lotSel.z; gh2 = lotSel.w / 2; gh3 = lotSel.d / 2;
    gh20 = Math.cos(yaw); gh21 = Math.sin(yaw); gh22 = 1;
  }
  const day = v.daytime || 0;
  // Slightly soften indoor lit-window glare & fog glow in bright midday sun while keeping exposure crisp
  const litEff = v.lit * (1 - day * 0.72);
  const glowEff = v.glow * (1 - day * 0.65);
  const expEff = v.exposure * (1 - day * 0.34);
  U[0] = cam.pos[0] + shk[0]; U[1] = cam.pos[1] + shk[1]; U[2] = cam.pos[2] + shk[2]; U[3] = time;
  U[4] = fwd[0]; U[5] = fwd[1]; U[6] = fwd[2]; U[7] = Math.tan((effFov * Math.PI) / 360);
  U[8] = right[0]; U[9] = right[1]; U[10] = right[2]; U[11] = canvas.width / canvas.height;
  U[12] = up[0]; U[13] = up[1]; U[14] = up[2]; U[15] = day;
  U[16] = g.minX; U[17] = g.minZ; U[18] = g.cs; U[19] = g.maxY;
  U[20] = g.nx; U[21] = g.nz; U[22] = state.selected; U[23] = v.reflections ? 1 : 0;
  U[24] = canvas.width; U[25] = canvas.height; U[26] = v.fog; U[27] = glowEff;
  const isGridLayout = (state.city.layout || 'grid') === 'grid';
  U[28] = isGridLayout ? state.city.block + state.city.street : 4000;
  U[29] = isGridLayout ? state.city.street : 4000;
  U[30] = isGridLayout ? state.city.sidewalk : 0;
  U[31] = v.wet;
  U[32] = gh0; U[33] = gh1; U[34] = gh2; U[35] = gh3;
  U[36] = gh20; U[37] = gh21; U[38] = gh22; U[39] = litEff;
  U[40] = expEff; U[41] = v.steps; U[42] = v.rain ? 1 : 0; U[43] = v.debug;
  U[44] = cur ? cur.min[0] - 0.05 : 0; U[45] = cur ? cur.min[1] - 0.05 : 0; U[46] = cur ? cur.min[2] - 0.05 : 0; U[47] = cur ? 1 : 0;
  U[48] = cur ? cur.max[0] + 0.05 : 0; U[49] = cur ? cur.max[1] + 0.05 : 0; U[50] = cur ? cur.max[2] + 0.05 : 0; U[51] = cur ? cur.color : 0;
  U[52] = pickNdcX; U[53] = pickNdcY; U[54] = nActors; U[55] = 0;
  const endlessFadeW = state.city.endless ? Math.max(55, (state.city.block + state.city.street) * 1.55) : 0;
  U[80] = nCraters; U[81] = weapons.time; U[82] = 0; U[83] = endlessFadeW;
  packCityVolBeams(U[3]);
  renderer.setMirrorCamera(cruise.isActive() ? cruise.rearviewCamera() : null);
  renderer.render(U, pickReq);
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ boot
async function main() {
  const urlZone = new URLSearchParams(location.search).get('zone');
  if (urlZone && ['mixed', 'industrial', 'downtown'].includes(urlZone)) {
    state.city.zone = urlZone;
  }
  // Start WebGPU shader compilation IN PARALLEL with cached rules.js + custom city grammars!
  let rulesReady = false;
  try {
    const [r] = await Promise.all([
      createRenderer(canvas),
      (async () => {
        defaultRules = (await cachedFetchText('src/rules.js')) || '';
        if (defaultRules.indexOf("G.rule('PMass'") < 0) {
          flash('src/rules.js looks stale (no painted-structure rules) — hard reload with ⌘⇧R');
        }
        $('#rules').value = defaultRules;
        rulesReady = applyRules(defaultRules);
        if (rulesReady) await loadCustomGrammars(scene.grammar, 'city');
      })(),
    ]);
    renderer = r;
    cockpit = createCockpitRenderer(renderer.device, renderer.format);
    renderer.setPostOverlay((enc, targetView, width, height, env) => {
      if (!cockpit || !cruise.isActive()) return;
      const p = cruise.cockpitParams(state.view, lastFrameTimeSec);
      if (!p) return;
      p.fov = Math.max(state.view.fov || 60, 68);
      cockpit.render(enc, targetView, width, height, p, env);
    });
  } catch (e) {
    console.error(e);
    if (EMBED) {
      document.body.classList.add('nogpu');
      $('#fatal').style.display = 'block';
      $('#fatal').textContent = 'Live 3D needs WebGPU — open in Chrome, Edge or Safari to explore.';
      return;
    }
    $('#fatal').style.display = 'block';
    $('#fatal').textContent = e.message;
    return;
  }
  if (!rulesReady) return;
  buildUI();
  regenerateCity();
  resize();
  requestAnimationFrame(frame);
}
main();

// debugging / console tweaking handle
// scripting: app.brushAt('sign', {cell:[x,y,z], n:[0,0,-1]}, {sign:'billboard'})
function brushAt(tool, hit, opts, erase) {
  const b = Object.assign({}, state.brush, opts || {});
  hit = Object.assign({ ground: false, n: [0, 1, 0] }, hit);
  scene.paint.begin();
  const changed = apply(scene.paint, plan(scene.paint, tool, hit, b, !!erase));
  scene.paint.end();
  if (changed) dirty = true;
  return changed;
}
window.app = { version: BUILD_VERSION, get renderer() { return renderer; }, state, cam, scene, weapons, cityLife, cityPad, cityRadial, cityPadOpts, cruise, startCruise, stopCruise, toggleCruiseKind, tryLockPointer, releasePointerLock, isPointerLocked, fireWeaponAt, spawnLifeAt, rebuild: () => { dirty = true; }, select, focusLot, lotById, setMode, undo, redo, voxelizeLot, brushAt };
