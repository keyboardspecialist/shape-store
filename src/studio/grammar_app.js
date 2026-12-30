// SHAPE//GRAMMAR — Interactive Visual & Code Shape Grammar Component Studio.
// Renders City Buildings, Descent Level Props, and Reusable Subrules live through
// the REAL game WebGPU SDF raymarcher (renderer.js + accel.js) with 3D socket,
// clearance, and selected-node scope overlays.

import { compileRules, Grammar, Shape, SpatialContext, posSeed } from '../grammar.js';
import { buildGrid } from '../accel.js';
import { createRenderer, UNIFORM_VEC4S } from '../renderer.js';
import { installLevelRules, LV } from '../levels/rules.js';
import { THEMES, THEME_BY_ID } from '../levels/themes.js';
import {
  NODE_TYPES, CONTAINER_TYPES, MATERIAL_LIST, PATTERN_LIST, FLOOR_PATTERN_LIST, WINDOW_LIST,
  STARTER_TEMPLATES, createDefaultNode, compileComponentToCode, installCustomComponent,
} from '../grammar_components.js';

const $ = (id) => document.getElementById(id);

const BUILTIN_CITY_RULES = ['Tower', 'Megablock', 'Stack', 'Spire', 'Plaza', 'HoloColumn', 'HoloOrb', 'HoloMonument'];
const BUILTIN_LEVEL_RULES = ['ChopShop', 'StimClinic', 'ServerRack', 'SludgeVat', 'BarrelFire', 'WireNest', 'PipeRun', 'Pump', 'DumpsterBay', 'ShippingShack', 'ScrapHeap', 'AwningBooth'];

const state = {
  components: [],
  curComp: null,
  readOnlyBuiltin: false,
  filter: 'all',
  selNodeId: 'root',
  selPartId: null,
  undo: [],
  showOverlay: true,
  roomPreview: true,
  neighborTest: false,
  daytime: false,
  spin: false,
  cam: { yaw: 0.65, pitch: 0.36, dist: 58, target: [0, 18, 0] },
  previewScopeBox: null,
  baseCityRulesSrc: '',
  lastResult: { prims: [], lights: [], sockets: [], boxes: [], traceBoxes: [], warnings: [], ms: 0 },
  renderer: null,
  grid: null,
  U: new Float32Array(UNIFORM_VEC4S * 4),
};

const gpuCanvas = $('gpuCanvas');
const overlayCanvas = $('overlayCanvas');
const octx = overlayCanvas.getContext('2d');

let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---- Tree traversal helpers ----
function findNodeInfo(root, targetId, parent = null, list = null, index = -1) {
  if (!root) return null;
  if (root.id === targetId) return { node: root, parent, list, index };
  if (root.children) {
    for (let i = 0; i < root.children.length; i++) {
      const r = findNodeInfo(root.children[i], targetId, root, root.children, i);
      if (r) return r;
    }
  }
  if (root.parts) {
    for (let pi = 0; pi < root.parts.length; pi++) {
      const pt = root.parts[pi];
      if (pt.id === targetId) return { node: pt, parent: root, list: root.parts, index: pi, isPart: true };
      if (pt.children) {
        for (let i = 0; i < pt.children.length; i++) {
          const r = findNodeInfo(pt.children[i], targetId, pt, pt.children, i);
          if (r) return r;
        }
      }
    }
  }
  return null;
}

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function reassignIds(node) {
  node.id = 'n_' + Math.random().toString(36).slice(2, 8);
  if (node.children) node.children.forEach(reassignIds);
  if (node.parts) {
    node.parts.forEach((pt) => {
      pt.id = 'p_' + Math.random().toString(36).slice(2, 8);
      if (pt.children) pt.children.forEach(reassignIds);
    });
  }
  return node;
}

function pushUndo() {
  if (!state.curComp || state.readOnlyBuiltin) return;
  state.undo.push(cloneJson(state.curComp));
  if (state.undo.length > 40) state.undo.shift();
}

function doUndo() {
  if (!state.undo.length || state.readOnlyBuiltin) return;
  const prev = state.undo.pop();
  const idx = state.components.findIndex((c) => c.id === prev.id);
  if (idx >= 0) state.components[idx] = prev;
  state.curComp = prev;
  renderAll();
  rebuildPreview();
}

// ---- Camera math ----
function getCamBasis() {
  const { yaw, pitch, dist, target } = state.cam;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const pos = [target[0] + sy * cp * dist, Math.max(0.6, target[1] + sp * dist), target[2] + cy * cp * dist];
  const fx = target[0] - pos[0], fy = target[1] - pos[1], fz = target[2] - pos[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  const fwd = [fx / fl, fy / fl, fz / fl];
  // right-handed camera basis matching src/main.js: right = cross(fwd, worldUp), up = cross(right, fwd)
  const rx = -fwd[2], rz = fwd[0];
  const rl = Math.hypot(rx, rz) || 1;
  const right = [rx / rl, 0, rz / rl];
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  return { pos, fwd, right, up };
}

function projectPoint(p, w, h) {
  const { pos, fwd, right, up } = getCamBasis();
  const tf = Math.tan((50 * Math.PI) / 360);
  const asp = w / Math.max(1, h);
  const vx = p[0] - pos[0], vy = p[1] - pos[1], vz = p[2] - pos[2];
  const z = vx * fwd[0] + vy * fwd[1] + vz * fwd[2];
  if (z < 0.05) return null;
  const nx = (vx * right[0] + vy * right[1] + vz * right[2]) / (z * tf * asp);
  const ny = (vx * up[0] + vy * up[1] + vz * up[2]) / (z * tf);
  return { x: (nx * 0.5 + 0.5) * w, y: (0.5 - ny * 0.5) * h, z };
}

function fitCameraToComp(comp) {
  const pv = comp?.preview || { w: 18, h: 46, d: 18 };
  const isLvl = comp?.domain === 'level_prop' || comp?.domain === 'level_arch';
  if (isLvl && state.roomPreview) {
    state.cam.target = [0.4, 1.4, 0.8];
    state.cam.dist = 18.2;
    state.cam.pitch = 0.62;
    state.cam.yaw = Math.PI + Math.PI * 0.25;
  } else if (isLvl) {
    state.cam.target = [0, 1.8, 0];
    state.cam.dist = 6.8;
    state.cam.pitch = 0.34;
    state.cam.yaw = Math.PI + 0.52;
  } else {
    const span = Math.max(pv.w || 18, pv.d || 18, (pv.h || 40) * 0.78);
    state.cam.target = [0, (pv.h || 40) * 0.44, 0];
    state.cam.dist = Math.max(14, span * 1.48);
    state.cam.pitch = 0.32;
    state.cam.yaw = Math.PI + 0.62;
  }
}

// ---- Compile & Rebuild Live WebGPU Scene ----
function buildGrammarForPreview(comp) {
  const isLvl = comp.domain === 'level_prop' || comp.domain === 'level_arch';
  let G;
  if (isLvl) {
    G = new Grammar();
    installLevelRules(G);
  } else {
    G = compileRules(state.baseCityRulesSrc);
  }
  // Install all other custom components (so ruleRef can call any saved component!)
  for (const other of state.components) {
    if (other.id === comp.id) continue;
    try { installCustomComponent(G, other, null); } catch (_) {}
  }
  if (!state.readOnlyBuiltin) {
    installCustomComponent(G, comp, null);
  }
  return G;
}

// Link pipe_port, power_line, and cable_port sockets inside the live Descent Room preview
function linkPreviewRoomSockets(em, G, th, WALL, roomOrigin) {
  if (!em.sockets || em.sockets.length < 2) return;
  const s = new Shape(em, roomOrigin, 0, [LV.T * 5, WALL, LV.T * 5], { theme: th.look, themeId: th.id }, 611, 0);
  const roomSocks = em.sockets.slice();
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
  const toLocal = (p) => [p[0] - s.o[0], p[1] - s.o[1], p[2] - s.o[2]];
  const isRef = th.id === 'refinery';
  linkKind('pipe_port', 1.8, 14.5, 6, (a, b) => {
    const A = toLocal(a.pos), B = toLocal(b.pos);
    const topY = Math.min(WALL - 0.55, Math.max(A[1], B[1], 3.05));
    const r = isRef ? 0.14 : 0.11;
    if (topY > A[1] + 0.15) s.seg(A, [A[0], topY, A[2]], r, 'metal', { color: '#5e4b40', pattern: 'rust', k: 0.06 });
    if (topY > B[1] + 0.15) s.seg(B, [B[0], topY, B[2]], r, 'metal', { color: '#5e4b40', pattern: 'rust', k: 0.06 });
    s.seg([A[0], topY, A[2]], [B[0], topY, B[2]], r, 'metal', { color: '#685144', pattern: 'rust', k: 0.06 });
    if (isRef) {
      const mx = 0.5 * (A[0] + B[0]), mz = 0.5 * (A[2] + B[2]);
      s.seg([A[0] + 0.28, topY - 0.22, A[2]], [B[0] + 0.28, topY - 0.22, B[2]], 0.08, 'metal', { color: '#4c5662', pattern: 'ribbed' });
      s.at(mx - 0.2, topY - 0.2, mz - 0.2, 0.4, 0.4, 0.4).sphere('metal', { color: '#2b3038', pattern: 'panels' });
    }
  });
  linkKind('power_line', 2.0, 15.0, 6, (a, b) => {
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
  linkKind('cable_port', 2.0, 13.0, 6, (a, b) => {
    const A = toLocal(a.pos), B = toLocal(b.pos);
    const mid = [(A[0] + B[0]) * 0.5, Math.max(2.35, Math.min(A[1], B[1]) - 0.35), (A[2] + B[2]) * 0.5];
    s.seg(A, mid, 0.036, 'dark');
    s.seg(mid, B, 0.036, 'dark');
  });
}

function buildDescentRoomPreview(em, G, comp, pv, th) {
  const { T, BASE, WALL, THICK } = LV;
  const N = 5;
  const half = (N * T) * 0.5; // 7.5m -> room tiles cover [-7.5, +7.5] in X and Z, floor surface at y = 0
  const seedBase = (pv.seed | 0) || 42;
  const mockRoom = { id: 1 + (seedBase % 7), role: 'room', x: 0, z: 0, w: N, h: N, tiles: [] };
  for (let gz = 0; gz < N; gz++) for (let gx = 0; gx < N; gx++) mockRoom.tiles.push([gx, gz]);
  const baseAttr = { theme: th.look, themeId: th.id, props: th.props, zone: 'room', room: mockRoom, role: 'room' };
  const mkScope = (o, sz, extra, salt) => {
    const s = new Shape(em, o, 0, sz, Object.assign({}, baseAttr, extra || {}), 0, 0);
    s.seed = posSeed([o[0] + seedBase * 0.37, o[1], o[2] - seedBase * 0.29], 0, salt);
    return s;
  };

  // 1. Full 5x5 themed floor slab (surface at y = 0)
  G.invoke('Floor', mkScope([-half, -BASE, -half], [N * T, BASE, N * T], { zone: 'room' }, 11));

  // 2. Four room walls: +Z (back) and +X (right) are full height; -Z (front) and -X (left) are cutaway (1m)
  const addWall = (o, sz, faceName, cut, dir, salt) => {
    const strip = mkScope(o, sz, { cut, dir }, salt);
    const face = strip.faceScope(faceName);
    face.seed = posSeed([face.o[0] + seedBase, face.o[1], face.o[2]], face.yaw, salt + 2);
    face._ctr = 0;
    G.invoke('Wall', face);
  };
  // +Z full back wall (5 tiles)
  addWall([-half, 0, half - T], [N * T, WALL, T], 'back', false, 2, 21);
  // +X full right wall split around a 1-tile doorway in the middle (z = -1.5..+1.5)
  addWall([half - T, 0, -half], [T, WALL, 2 * T], 'right', false, 0, 23);
  addWall([half - T, 0, T * 0.5], [T, WALL, 2 * T], 'right', false, 0, 25);
  // Door arch on +X middle tile
  {
    const dStrip = mkScope([half - T, 0, -T * 0.5], [T, WALL, T], { cut: false, dir: 0 }, 41);
    const dFace = dStrip.faceScope('right');
    dFace.seed = posSeed([dFace.o[0] + seedBase, 0, dFace.o[2]], dFace.yaw, 43);
    dFace._ctr = 0;
    dFace.at(-0.2, 0, -1.6, dFace.w + 0.4, WALL, 3.2).reserve('doorway');
    G.invoke('Door', dFace);
  }
  // -Z front cutaway wall (5 tiles) & -X left cutaway wall (5 tiles)
  addWall([-half, 0, -half], [N * T, WALL, T], 'front', true, 3, 27);
  addWall([-half, 0, -half], [T, WALL, N * T], 'left', true, 1, 29);

  // 3. Four themed corner pillars
  const corners = [
    [half, half, false],
    [-half - THICK, half, true],
    [half, -half - THICK, true],
    [-half - THICK, -half - THICK, true],
  ];
  for (let i = 0; i < corners.length; i++) {
    const [px, pz, cut] = corners[i];
    G.invoke('Pillar', mkScope([px, 0, pz], [THICK, WALL, THICK], { cut }, 31 + i));
  }

  // 4. Room overhead ambient lights (matching Descent Room rule)
  const roomScope = mkScope([-half, 0, -half], [N * T, WALL, N * T], {}, 61);
  roomScope.light(th.look.light, 15, 0.72, [4.5, 5.8, 4.5]);
  roomScope.light(th.look.light, 15, 0.72, [10.5, 5.8, 10.5]);
  roomScope.light(th.look.accent || th.look.light, 13, 0.48, [10.5, 5.0, 4.5]);

  // Helper to place a tile prop (dir: 0=+X right wall, 2=+Z back wall, -1=center)
  const placeTile = (gx, gz, yawDeg, kind, ruleSym, isHero) => {
    const ox = -half + gx * T;
    const oz = -half + gz * T;
    const tileS = mkScope([ox, 0, oz], [T, WALL, T], { slot: kind, cut: false }, isHero ? 53 : (71 + gx * 7 + gz * 13));
    const s = yawDeg ? tileS.rotate(yawDeg) : tileS;
    s.seed = posSeed([seedBase + gx * 19, 0, gz * 31], yawDeg, isHero ? 53 : 79);
    s._ctr = 0;
    const prevTrace = em._trace;
    if (!isHero) em._trace = false;
    if (G.rules[ruleSym]) G.invoke(ruleSym, s);
    em._trace = prevTrace;
    if (isHero) {
      state.previewScopeBox = { minX: ox, maxX: ox + T, minY: 0, maxY: WALL, minZ: oz, maxZ: oz + T };
    }
  };

  // Pick biome companion props (different from the hero rule if possible)
  const wallPool = (th.props?.wall || []).filter((r) => G.rules[r] && r !== comp.ruleName);
  const centerPool = (th.props?.center || []).filter((r) => G.rules[r] && r !== comp.ruleName);
  const pickWall = (k) => wallPool.length ? wallPool[(seedBase + k) % wallPool.length] : null;
  const pickCenter = (k) => centerPool.length ? centerPool[(seedBase + k) % centerPool.length] : null;

  const isCenter = comp.slotKind === 'center';
  if (isCenter) {
    // Hero centerpiece right at room center tile (2, 2)
    placeTile(2, 2, 0, 'center', comp.ruleName, true);
    // Companion biome wall props along +Z back wall & +X right wall
    const w0 = pickWall(0), w1 = pickWall(1), w2 = pickWall(2), w3 = pickWall(3);
    if (w0) placeTile(1, 4, 0, 'wall', w0, false);
    if (w1) placeTile(3, 4, 0, 'wall', w1, false);
    if (w2) placeTile(4, 3, 90, 'wall', w2, false);
    if (w3) placeTile(4, 1, 90, 'wall', w3, false);
  } else {
    // Hero wall prop centered on the prominent +Z back wall tile (2, 4)
    placeTile(2, 4, 0, 'wall', comp.ruleName, true);
    // Flanking biome wall props + off-center centerpiece (so view to hero stays unobstructed)
    const w0 = pickWall(0), w1 = pickWall(1), w2 = pickWall(2), c0 = pickCenter(0);
    if (w0) placeTile(1, 4, 0, 'wall', w0, false);
    if (w1) placeTile(3, 4, 0, 'wall', w1, false);
    if (w2) placeTile(4, 1, 90, 'wall', w2, false);
    if (c0) placeTile(1, 2, 0, 'center', c0, false);
  }

  // 5. Auto-link room sockets (overhead pipes, powerlines, cables) between hero & companion props!
  linkPreviewRoomSockets(em, G, th, WALL, [-half, 0, -half]);
}

function rebuildPreview() {
  const comp = state.curComp;
  if (!comp || !state.renderer) return;
  const t0 = performance.now();
  const pv = comp.preview || (comp.preview = { w: 18, h: 46, d: 18, seed: 42, themeId: 'market' });
  const isLvl = comp.domain === 'level_prop' || comp.domain === 'level_arch';

  let warnMsg = '';
  let G;
  try {
    G = buildGrammarForPreview(comp);
  } catch (e) {
    warnMsg = 'Compile error: ' + e.message;
    $('stWarn').textContent = warnMsg;
    $('stWarn').style.color = 'var(--hot)';
    return;
  }

  const ctx = new SpatialContext(8);
  const em = {
    grammar: G, prims: [], lights: [], anchors: [], sockets: [], ctx,
    lotId: 1, maxPrims: 8000, truncated: false,
    _trace: true, _traceSelected: state.selNodeId, _traceBoxes: [],
  };

  // Optional Neighbor Test building (1.6m beside +X face to test hasClearance / ifClear live!)
  if (state.neighborTest) {
    const gap = isLvl ? 0.6 : 1.6;
    const nw = isLvl ? 2.5 : 14;
    const nh = isLvl ? 4.5 : Math.max(24, pv.h * 0.9);
    const nd = isLvl ? 3.0 : Math.max(14, pv.d);
    const nx = pv.w * 0.5 + gap + nw * 0.5;
    ctx.registerBox({
      minX: nx - nw * 0.5, maxX: nx + nw * 0.5,
      minY: 0, maxY: nh,
      minZ: -nd * 0.5, maxZ: nd * 0.5,
    }, 'building', 999);
    // Emit semi-dark neighbor mass so user can visually see the alley & clearance test!
    em.prims.push({
      type: 0, c: [nx, nh * 0.5, 0], h: [nw * 0.5, nh * 0.5, nd * 0.5], yaw: 0,
      mat: 0, op: 0, color: [0.06, 0.07, 0.09], emit: 0, p0: 1, p1: 3.3, k: 0, round: 0, lot: 999,
    });
  }

  state.previewScopeBox = null;
  try {
    if (isLvl) {
      const th = THEME_BY_ID[pv.themeId || 'market'] || THEMES[0];
      const T = LV.T, WALL = LV.WALL;
      if (state.roomPreview) {
        buildDescentRoomPreview(em, G, comp, pv, th);
      } else {
        // Isolated 3x3m Descent tile showcase pad + rear backplate wall
        const floorShape = new Shape(em, [-T * 1.5, -0.35, -T * 1.5], 0, [T * 3, 0.35, T * 3], { theme: th.look, themeId: th.id }, 11, 0);
        floorShape.box('floor', { color: th.look.floorColor, floorPattern: th.look.floor, wet: th.look.wet, emit: 1.5 });
        if ((comp.slotKind || 'wall') !== 'center') {
          const backWall = new Shape(em, [-T * 1.5, 0, T * 0.5], 0, [T * 3, WALL, 0.45], { theme: th.look, themeId: th.id }, 13, 0);
          backWall.box(th.look.wall, { color: th.look.wallColor[0], pattern: th.look.wallPattern });
          backWall.at(0, WALL, -0.06, T * 3, 0.16, 0.57).box('metal', { color: th.look.trim });
        }

        const attr = { theme: th.look, themeId: th.id, props: th.props, slot: comp.slotKind || 'wall', cut: false, room: { id: 1, role: 'room' } };
        const s = new Shape(em, [-T * 0.5, 0, -T * 0.5], 0, [T, WALL, T], attr, posSeed([pv.seed || 1, 0, 1], 0, 53), 0);
        G.invoke(comp.ruleName, s);
        state.previewScopeBox = { minX: -T * 0.5, maxX: T * 0.5, minY: 0, maxY: WALL, minZ: -T * 0.5, maxZ: T * 0.5 };
        // Ambient showcase lights for small level props
        em.lights.push({ p: [-3.2, 4.2, -3.2], r: 16, color: [0.55, 0.72, 1.0], i: 0.75 });
        em.lights.push({ p: [3.2, 3.6, -2.5], r: 14, color: [1.0, 0.65, 0.45], i: 0.55 });
      }
    } else if (comp.domain === 'subrule') {
      const sw = pv.w || 12, sh = pv.h || 12, sd = pv.d || 12;
      const lot = {
        id: 1, x: 0, z: 0, w: sw, d: sd, rot: 0,
        type: comp.ruleName, seed: (pv.seed | 0) || 42,
        height: sh, hue: -1, detail: 1, lit: 0.38,
        neonA: '#ff2a6d', neonB: '#05d9e8', wall: '#2a2b33', metal: '#4a4c55',
      };
      const o = [-sw * 0.5, 0, -sd * 0.5];
      const s = new Shape(em, o, 0, [sw, sh, sd], lot, (lot.seed * 2654435761) >>> 0, 0);
      G.invoke(comp.ruleName, s);
      em.lights.push({ p: [-sw * 1.4, sh * 0.9, -sd * 1.4], r: Math.max(35, sh * 1.8), color: [0.35, 0.65, 1.0], i: 0.85 });
      em.lights.push({ p: [sw * 1.3, sh * 0.6, sd * 1.3], r: Math.max(30, sh * 1.5), color: [1.0, 0.35, 0.55], i: 0.55 });
    } else {
      const lot = {
        id: 1, x: 0, z: 0, w: pv.w || 18, d: pv.d || 18, rot: 0,
        type: comp.ruleName, seed: (pv.seed | 0) || 42,
        height: pv.h || 46, hue: -1, detail: 1, lit: 0.38,
      };
      const o = [-lot.w * 0.5, 0, -lot.d * 0.5];
      const s = new Shape(em, o, 0, [lot.w, 0, lot.d], Object.assign({}, lot), (lot.seed * 2654435761) >>> 0, 0);
      G.invoke('Lot', s);
      // Subtle showcase rim lights so dark concrete reads crisply even before adding neon
      em.lights.push({ p: [-lot.w * 1.4, lot.height * 0.7, -lot.d * 1.4], r: Math.max(45, lot.height * 1.4), color: [0.35, 0.65, 1.0], i: 0.85 });
      em.lights.push({ p: [lot.w * 1.3, lot.height * 0.5, lot.d * 1.3], r: Math.max(40, lot.height * 1.2), color: [1.0, 0.35, 0.55], i: 0.55 });
    }
  } catch (e) {
    warnMsg = 'Runtime error: ' + e.message;
  }

  const cs = isLvl ? 2 : 6;
  state.grid = buildGrid(em.prims, em.lights, cs);
  state.renderer.setScene(state.grid);

  const ms = +(performance.now() - t0).toFixed(1);
  state.lastResult = {
    prims: em.prims, lights: em.lights, sockets: em.sockets,
    boxes: ctx.boxes, traceBoxes: em._traceBoxes,
    warnings: G.warnings.slice(), ms,
  };

  $('stPrims').textContent = String(em.prims.length);
  $('stLights').textContent = String(em.lights.length);
  $('stSockets').textContent = String(em.sockets.length);
  $('stMs').textContent = `${ms}ms`;
  if (warnMsg) {
    $('stWarn').textContent = warnMsg;
    $('stWarn').style.color = 'var(--hot)';
  } else if (G.warnings.length) {
    $('stWarn').textContent = '⚠ ' + G.warnings[0];
    $('stWarn').style.color = 'var(--gold)';
  } else {
    $('stWarn').textContent = 'OK';
    $('stWarn').style.color = 'var(--green)';
  }

  if (comp.mode === 'visual' && !state.readOnlyBuiltin) {
    $('codeEditor').value = compileComponentToCode(comp);
  }
}

// ---- 2D Overlay (Scope Wireframe, Sockets, Clearances, Selected Node Highlight) ----
function drawBoxWire(b, color, dashed, w, h, lineWidth = 1.4) {
  const pts = [
    [b.minX, b.minY, b.minZ], [b.maxX, b.minY, b.minZ], [b.maxX, b.minY, b.maxZ], [b.minX, b.minY, b.maxZ],
    [b.minX, b.maxY, b.minZ], [b.maxX, b.maxY, b.minZ], [b.maxX, b.maxY, b.maxZ], [b.minX, b.maxY, b.maxZ],
  ].map((p) => projectPoint(p, w, h));
  if (pts.some((p) => !p)) return;
  const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  octx.save();
  octx.strokeStyle = color;
  octx.lineWidth = lineWidth;
  if (dashed) octx.setLineDash([5, 4]);
  octx.beginPath();
  for (const [i, j] of edges) {
    octx.moveTo(pts[i].x, pts[i].y);
    octx.lineTo(pts[j].x, pts[j].y);
  }
  octx.stroke();
  octx.restore();
}

function drawOverlay() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = overlayCanvas.clientWidth, h = overlayCanvas.clientHeight;
  if (!w || !h) return;
  if (overlayCanvas.width !== Math.round(w * dpr) || overlayCanvas.height !== Math.round(h * dpr)) {
    overlayCanvas.width = Math.round(w * dpr);
    overlayCanvas.height = Math.round(h * dpr);
  }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, w, h);
  if (!state.showOverlay || !state.curComp) return;

  const pv = state.curComp.preview || { w: 18, h: 46, d: 18 };
  const isLvl = state.curComp.domain === 'level_prop' || state.curComp.domain === 'level_arch';
  const sw = isLvl ? LV.T : (pv.w || 18);
  const sh = isLvl ? LV.WALL : (pv.h || 46);
  const sd = isLvl ? LV.T : (pv.d || 18);
  // Scope bounding box
  const scopeBox = state.previewScopeBox || { minX: -sw * 0.5, maxX: sw * 0.5, minY: 0, maxY: sh, minZ: -sd * 0.5, maxZ: sd * 0.5 };
  drawBoxWire(scopeBox, 'rgba(5,217,232,0.44)', true, w, h, 1.3);

  // Reserved clearance zones (doorway, etc.)
  for (const b of state.lastResult.boxes) {
    if (b.tag === 'building') continue;
    drawBoxWire(b, 'rgba(255,158,0,0.68)', true, w, h, 1.5);
  }

  // Selected node 3D scope highlight
  for (const tb of state.lastResult.traceBoxes) {
    drawBoxWire(tb, 'rgba(57,255,138,0.9)', false, w, h, 2.0);
  }

  // Exported 3D Sockets
  octx.font = 'bold 10px ui-monospace, monospace';
  for (const sk of state.lastResult.sockets) {
    const pt = projectPoint(sk.pos, w, h);
    if (!pt) continue;
    const r = 6;
    octx.save();
    octx.translate(pt.x, pt.y);
    octx.rotate(Math.PI / 4);
    octx.fillStyle = 'rgba(255,208,42,0.3)';
    octx.strokeStyle = '#ffd02a';
    octx.lineWidth = 1.8;
    octx.fillRect(-r, -r, r * 2, r * 2);
    octx.strokeRect(-r, -r, r * 2, r * 2);
    octx.restore();
    const lbl = `◈ ${sk.name}`;
    const tw = octx.measureText(lbl).width + 8;
    octx.fillStyle = 'rgba(5,7,14,0.82)';
    octx.fillRect(pt.x + 9, pt.y - 8, tw, 15);
    octx.fillStyle = '#ffd02a';
    octx.fillText(lbl, pt.x + 13, pt.y + 3);
  }
}

// ---- Render Loop ----
function renderFrame(now) {
  requestAnimationFrame(renderFrame);
  if (!state.renderer || !state.grid) return;
  if (state.spin) state.cam.yaw += 0.005;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.max(16, Math.round(gpuCanvas.clientWidth * dpr));
  const ch = Math.max(16, Math.round(gpuCanvas.clientHeight * dpr));
  if (gpuCanvas.width !== cw || gpuCanvas.height !== ch) {
    gpuCanvas.width = cw;
    gpuCanvas.height = ch;
  }

  const { pos, fwd, right, up } = getCamBasis();
  const U = state.U;
  const g = state.grid.grid;
  const day = state.daytime ? 0.92 : 0.0;
  const isLvl = state.curComp && (state.curComp.domain === 'level_prop' || state.curComp.domain === 'level_arch');
  U.fill(0);
  U[0] = pos[0]; U[1] = pos[1]; U[2] = pos[2]; U[3] = now * 0.001;
  U[4] = fwd[0]; U[5] = fwd[1]; U[6] = fwd[2]; U[7] = Math.tan((50 * Math.PI) / 360);
  U[8] = right[0]; U[9] = right[1]; U[10] = right[2]; U[11] = cw / ch;
  U[12] = up[0]; U[13] = up[1]; U[14] = up[2]; U[15] = day;
  U[16] = g.minX; U[17] = g.minZ; U[18] = g.cs; U[19] = g.maxY;
  U[20] = g.nx; U[21] = g.nz; U[22] = -1; U[23] = 1; // reflections on
  U[24] = cw; U[25] = ch; U[26] = isLvl ? 0.006 : 0.0022; U[27] = 0.035 * (1 - day * 0.6);
  U[28] = isLvl ? -1 : 4000; U[29] = 4000; U[30] = 0; U[31] = isLvl ? 0.2 : 0.55;
  U[39] = 0.42 * (1 - day * 0.65);
  U[40] = 1.28 * (1 - day * 0.3); U[41] = 112; U[42] = 0; U[43] = 0;

  state.renderer.render(U, null);
  drawOverlay();
}

// ---- UI Rendering: Component Library, Rule Tree, Inspector ----
function renderCompList() {
  const el = $('compList');
  el.innerHTML = '';
  let list = [];
  if (state.filter === 'builtin') {
    for (const r of BUILTIN_CITY_RULES) list.push({ id: '__b_city_' + r, name: r, ruleName: r, domain: 'city', builtin: true, preview: { w: 18, h: 52, d: 18, seed: 42 } });
    for (const r of BUILTIN_LEVEL_RULES) list.push({ id: '__b_lvl_' + r, name: r, ruleName: r, domain: 'level_prop', builtin: true, preview: { w: 3, h: 4.5, d: 3, seed: 42, themeId: 'slums' } });
  } else {
    list = state.components.filter((c) => {
      if (state.filter === 'city') return c.domain === 'city';
      if (state.filter === 'level') return c.domain === 'level_prop' || c.domain === 'level_arch';
      if (state.filter === 'subrule') return c.domain === 'subrule';
      return true;
    });
  }
  $('compCount').textContent = String(state.components.length);

  for (const c of list) {
    const row = document.createElement('div');
    row.className = 'comp-row' + (state.curComp && state.curComp.id === c.id ? ' active' : '');
    const domBadge = c.domain === 'city' ? '<span class="badge city">CITY</span>' : c.domain === 'subrule' ? '<span class="badge">SUB</span>' : '<span class="badge lvl">LVL</span>';
    const liveBadge = !c.builtin && c.enabled !== false ? '<span class="badge live">LIVE</span>' : '';
    row.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div class="comp-name">${c.name || c.id}</div>
        <div class="comp-sub">${c.ruleName || c.id}${c.builtin ? ' · built-in' : ' · ' + (c.mode || 'visual')}</div>
      </div>
      <div style="display:flex;align-items:center;gap:3px;">
        ${domBadge}${liveBadge}
        ${!c.builtin ? '<button class="icon-btn del-btn" title="Delete component">✕</button>' : ''}
      </div>
    `;
    row.onclick = (e) => {
      if (e.target.classList.contains('del-btn')) return;
      selectComp(c, !!c.builtin);
    };
    const delBtn = row.querySelector('.del-btn');
    if (delBtn) {
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete custom grammar "${c.name}"?`)) return;
        await fetch('/api/grammars/delete', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: c.id }),
        });
        state.components = state.components.filter((x) => x.id !== c.id);
        if (state.curComp && state.curComp.id === c.id) {
          selectComp(state.components[0] || cloneJson(STARTER_TEMPLATES[0]), false);
        } else {
          renderCompList();
        }
        toast(`Deleted ${c.id}`, 'ok');
      };
    }
    el.appendChild(row);
  }
}

const NODE_ICONS = {
  group: '▸', transform: '⤢', split: '⊞', repeat: '↻', comp: '⬡', chance: '🎲',
  ifClear: '🛡', reserve: '⊘', socket: '◈', socketBridge: '⛓', ruleRef: '→',
  box: '■', cyl: '▮', sphere: '●', prism: '▲', neon: '✦', carve: '−', seg: '╱', light: '☀',
};

function renderRuleTree() {
  const el = $('ruleTree');
  el.innerHTML = '';
  const comp = state.curComp;
  if (!comp) return;
  if (state.readOnlyBuiltin) {
    el.innerHTML = `<div style="padding:10px;color:var(--dim);font-size:11px;">Inspecting built-in rule <strong>${comp.ruleName}</strong>.<br/><br/>Click <strong>+ New</strong> to compose a custom rule that can call <code>${comp.ruleName}</code> via <strong>+Rule</strong>!</div>`;
    return;
  }
  if (comp.mode === 'code') {
    el.innerHTML = `<div style="padding:10px;color:var(--dim);font-size:11px;">Editing in <strong>CGA Code</strong> mode.<br/>Edit JS in the bottom drawer and click <strong>▶ Compile Code</strong> (or switch back to <strong>Visual Tree</strong>).</div>`;
    return;
  }

  const walk = (node, depth, isPart = false) => {
    const row = document.createElement('div');
    row.className = 'tree-row'
      + (state.selNodeId === node.id ? ' active' : '')
      + (isPart ? ' part-row' : '')
      + (node.disabled ? ' disabled' : '');
    row.style.paddingLeft = (6 + depth * 12) + 'px';
    const icon = isPart ? '├' : (NODE_ICONS[node.type] || '·');
    const title = isPart ? `${node.label || 'Part'} (${node.kind}:${node.size})` : `${node.name || node.type}`;
    const sub = isPart ? '' : `<span style="color:var(--dim);font-size:9px;margin-left:5px;">${node.type === 'ruleRef' ? node.target : node.type === 'socket' ? node.socketName : node.type}</span>`;
    row.innerHTML = `
      <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        <span style="color:${node.type === 'socket' || node.type === 'ifClear' ? 'var(--gold)' : node.type === 'carve' ? 'var(--hot)' : 'var(--cyan)'};margin-right:4px;">${icon}</span>${title}${sub}
      </div>
      <div style="display:flex;gap:1px;">
        ${!isPart && node.id !== 'root' ? '<button class="icon-btn bUp" title="Move Up">↑</button><button class="icon-btn bDn" title="Move Down">↓</button><button class="icon-btn bEye" title="Toggle">◉</button><button class="icon-btn bDel" title="Delete">✕</button>' : ''}
      </div>
    `;
    row.onclick = (e) => {
      if (e.target.closest('button')) return;
      state.selNodeId = node.id;
      renderRuleTree();
      renderInspector();
      rebuildPreview();
    };
    const info = findNodeInfo(comp.root, node.id);
    if (row.querySelector('.bUp')) {
      row.querySelector('.bUp').onclick = () => {
        if (!info || !info.list || info.index <= 0) return;
        pushUndo();
        const tmp = info.list[info.index - 1];
        info.list[info.index - 1] = info.node;
        info.list[info.index] = tmp;
        renderRuleTree(); rebuildPreview();
      };
    }
    if (row.querySelector('.bDn')) {
      row.querySelector('.bDn').onclick = () => {
        if (!info || !info.list || info.index >= info.list.length - 1) return;
        pushUndo();
        const tmp = info.list[info.index + 1];
        info.list[info.index + 1] = info.node;
        info.list[info.index] = tmp;
        renderRuleTree(); rebuildPreview();
      };
    }
    if (row.querySelector('.bEye')) {
      row.querySelector('.bEye').onclick = () => {
        pushUndo();
        node.disabled = !node.disabled;
        renderRuleTree(); rebuildPreview();
      };
    }
    if (row.querySelector('.bDel')) {
      row.querySelector('.bDel').onclick = () => {
        if (!info || !info.list) return;
        pushUndo();
        info.list.splice(info.index, 1);
        state.selNodeId = 'root';
        renderRuleTree(); renderInspector(); rebuildPreview();
      };
    }
    el.appendChild(row);

    if (node.parts) {
      for (const pt of node.parts) walk(pt, depth + 1, true);
    }
    if (node.children) {
      for (const ch of node.children) walk(ch, depth + 1, false);
    }
  };
  walk(comp.root, 0, false);
}

function addNodeToSelection(type) {
  const comp = state.curComp;
  if (!comp || state.readOnlyBuiltin || comp.mode !== 'visual') return;
  pushUndo();
  const node = createDefaultNode(type);
  const info = findNodeInfo(comp.root, state.selNodeId);
  const parentNode = info && (info.isPart || CONTAINER_TYPES.has(info.node.type)) ? info.node : (info ? info.parent : null);
  const inFlatFace = parentNode && (
    parentNode.type === 'comp' ||
    (parentNode.type === 'transform' && parentNode.anchorTop && !(parentNode.extrude > 0))
  );
  // Sensible default sizing so new boxes/cyls/prisms always appear with real 3D volume
  if (comp.domain === 'level_prop' && (type === 'box' || type === 'cyl' || type === 'prism' || type === 'neon' || type === 'carve')) {
    node.rel = false;
    node.offset = [0.6, 0, 0.6];
    node.size = [1.8, 1.4, 1.8];
  } else if (inFlatFace && (type === 'box' || type === 'cyl' || type === 'prism' || type === 'neon' || type === 'carve')) {
    node.rel = false;
    if (parentNode.type === 'comp' && parentNode.face !== 'top' && parentNode.face !== 'bottom') {
      node.offset = [1, 1, 0];
      node.size = [3, 3, 1.2];
    } else {
      node.offset = [1, 0, 1];
      node.size = [4, 4, 4];
    }
  }
  if (info && (info.isPart || CONTAINER_TYPES.has(info.node.type))) {
    info.node.children = info.node.children || [];
    info.node.children.push(node);
  } else if (info && info.list) {
    info.list.splice(info.index + 1, 0, node);
  } else {
    comp.root.children.push(node);
  }
  state.selNodeId = node.id;
  renderRuleTree();
  renderInspector();
  rebuildPreview();
}

function numRow(label, vals, step, onChange) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div style="font-size:10px;color:var(--dim);margin-bottom:3px;">${label}</div>`;
  const grid = document.createElement('div');
  grid.className = vals.length === 2 ? 'row2' : 'row3';
  const axes = vals.length === 2 ? ['X', 'Z'] : ['X', 'Y', 'Z'];
  const inputs = [];
  vals.forEach((v, i) => {
    const inp = document.createElement('input');
    inp.type = 'number'; inp.step = String(step); inp.value = String(v ?? 0);
    inp.title = axes[i];
    inputs.push(inp);
    inp.onchange = () => {
      onChange(inputs.map((el) => parseFloat(el.value) || 0));
    };
    grid.appendChild(inp);
  });
  wrap.appendChild(grid);
  return wrap;
}

function colorField(label, val, onChange) {
  const wrap = document.createElement('div');
  const isToken = ['neonA', 'neonB', 'wall', 'metal'].includes(val);
  wrap.innerHTML = `
    <div style="font-size:10px;color:var(--dim);margin-bottom:3px;">${label}</div>
    <div style="display:grid;grid-template-columns:1fr 56px;gap:5px;">
      <select class="cTok">
        <option value="custom" ${!isToken ? 'selected' : ''}>Custom Hex</option>
        <option value="neonA" ${val === 'neonA' ? 'selected' : ''}>Theme Neon A</option>
        <option value="neonB" ${val === 'neonB' ? 'selected' : ''}>Theme Neon B</option>
        <option value="wall" ${val === 'wall' ? 'selected' : ''}>Theme Wall</option>
        <option value="metal" ${val === 'metal' ? 'selected' : ''}>Theme Metal</option>
      </select>
      <input type="color" class="cHex" value="${isToken ? '#05d9e8' : (val || '#3c4350')}" ${isToken ? 'disabled' : ''} />
    </div>
  `;
  const tok = wrap.querySelector('.cTok');
  const hex = wrap.querySelector('.cHex');
  tok.onchange = () => {
    if (tok.value === 'custom') { hex.disabled = false; onChange(hex.value); }
    else { hex.disabled = true; onChange(tok.value); }
  };
  hex.oninput = () => onChange(hex.value);
  return wrap;
}

function renderInspector() {
  const body = $('inspBody');
  body.innerHTML = '';
  const comp = state.curComp;
  if (!comp) return;

  // Card 1: Component Metadata & Domain Binding
  const cMeta = document.createElement('div');
  cMeta.className = 'card';
  cMeta.innerHTML = `
    <div class="card-title"><span>Component Settings</span><span style="color:var(--gold);">${comp.domain}</span></div>
    <div class="row2">
      <label class="fld">Name<input id="cName" type="text" value="${comp.name || ''}" ${state.readOnlyBuiltin ? 'disabled' : ''} /></label>
      <label class="fld">Rule Symbol<input id="cRule" type="text" value="${comp.ruleName || ''}" ${state.readOnlyBuiltin ? 'disabled' : ''} /></label>
    </div>
    <div class="row2">
      <label class="fld">Domain
        <select id="cDom" ${state.readOnlyBuiltin ? 'disabled' : ''}>
          <option value="city" ${comp.domain === 'city' ? 'selected' : ''}>City Building / Lot</option>
          <option value="level_prop" ${comp.domain === 'level_prop' ? 'selected' : ''}>Descent Level Prop</option>
          <option value="subrule" ${comp.domain === 'subrule' ? 'selected' : ''}>Reusable Subrule</option>
        </select>
      </label>
      <label class="fld">${comp.domain === 'city' ? 'Auto-Gen Spawn Weight' : 'Slot Kind (Level)'}
        ${comp.domain === 'city'
          ? `<input id="cWeight" type="number" step="0.2" min="0" max="10" value="${comp.spawnWeight ?? 1.5}" ${state.readOnlyBuiltin ? 'disabled' : ''} title="0 = manual Emplace only; higher = spawns more often in generated cities" />`
          : `<select id="cSlot" ${state.readOnlyBuiltin || comp.domain !== 'level_prop' ? 'disabled' : ''}>
              <option value="wall" ${(comp.slotKind || 'wall') === 'wall' ? 'selected' : ''}>Wall Slot</option>
              <option value="center" ${comp.slotKind === 'center' ? 'selected' : ''}>Centerpiece</option>
              <option value="both" ${comp.slotKind === 'both' ? 'selected' : ''}>Wall + Center</option>
            </select>`}
      </label>
    </div>
    ${comp.domain === 'level_prop' ? `<div class="row2">
      <label class="fld">Room Spawn Weight
        <input id="cLvlWeight" type="number" step="1" min="1" max="5" value="${comp.spawnWeight ?? 1}" ${state.readOnlyBuiltin ? 'disabled' : ''} title="1 = standard rarity; 2–5 = appears more often in room prop slots" />
      </label>
      <div style="display:flex;align-items:flex-end;font-size:10px;color:var(--dim);padding-bottom:4px;">Copies in room pool</div>
    </div>` : ''}
  `;
  if (!state.readOnlyBuiltin) {
    cMeta.querySelector('#cName').onchange = (e) => { comp.name = e.target.value.trim() || comp.id; renderCompList(); };
    cMeta.querySelector('#cRule').onchange = (e) => { comp.ruleName = e.target.value.replace(/[^a-zA-Z0-9_]/g, '') || comp.id; rebuildPreview(); renderCompList(); };
    cMeta.querySelector('#cDom').onchange = (e) => {
      comp.domain = e.target.value;
      if (comp.domain === 'level_prop') { comp.preview = { w: 3, h: 4.5, d: 3, seed: comp.preview?.seed || 42, themeId: comp.preview?.themeId || 'slums' }; }
      else if (comp.domain === 'city') { comp.preview = { w: 18, h: 46, d: 18, seed: comp.preview?.seed || 42, themeId: 'market' }; }
      syncPreviewInputs(); fitCameraToComp(comp); renderAll(); rebuildPreview();
    };
    if (cMeta.querySelector('#cSlot')) cMeta.querySelector('#cSlot').onchange = (e) => { comp.slotKind = e.target.value; rebuildPreview(); };
    if (cMeta.querySelector('#cWeight')) cMeta.querySelector('#cWeight').onchange = (e) => { comp.spawnWeight = Math.max(0, parseFloat(e.target.value) || 0); };
    if (cMeta.querySelector('#cLvlWeight')) cMeta.querySelector('#cLvlWeight').onchange = (e) => { comp.spawnWeight = Math.max(1, Math.min(5, Math.round(parseFloat(e.target.value) || 1))); };
    if (comp.domain === 'level_prop') {
      const tg = document.createElement('div');
      comp.themes = Array.isArray(comp.themes) ? comp.themes : ['slums', 'vault', 'market'];
      tg.innerHTML = `<div class="tag-hdr"><span>Active Descent Biomes (${comp.themes.length}/${THEMES.length})</span><span class="tag-actions"><button type="button" class="btn sm" id="btnBiomesAll" style="padding:1px 5px;">All</button><button type="button" class="btn sm" id="btnBiomesNone" style="padding:1px 5px;">None</button></span></div>`;
      const grid = document.createElement('div');
      grid.className = 'theme-grid';
      for (const th of THEMES) {
        const active = comp.themes.includes(th.id);
        const chip = document.createElement('div');
        chip.className = 'tag-chip' + (active ? ' on' : '');
        chip.title = th.name;
        chip.innerHTML = `
          <label class="chk-row" style="font-size:10px;flex:1;min-width:0;gap:5px;"><input type="checkbox" ${active ? 'checked' : ''} /> <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${th.id}</span></label>
          <button type="button" class="tag-prev" title="Preview in ${th.name}">👁</button>
        `;
        chip.querySelector('input').onchange = (e) => {
          if (e.target.checked && !comp.themes.includes(th.id)) comp.themes.push(th.id);
          else comp.themes = comp.themes.filter((x) => x !== th.id);
          renderInspector();
        };
        chip.querySelector('.tag-prev').onclick = () => {
          comp.preview = comp.preview || { w: 3, h: 4.5, d: 3, seed: 42 };
          comp.preview.themeId = th.id;
          $('selTheme').value = th.id;
          rebuildPreview();
        };
        grid.appendChild(chip);
      }
      tg.appendChild(grid);
      tg.querySelector('#btnBiomesAll').onclick = () => { comp.themes = THEMES.map((t) => t.id); renderInspector(); };
      tg.querySelector('#btnBiomesNone').onclick = () => { comp.themes = []; renderInspector(); };
      cMeta.appendChild(tg);
    } else if (comp.domain === 'city') {
      const dg = document.createElement('div');
      const isIndDef = /^ind_/.test(comp.id || '') || ['RefineryCracker', 'ChemTankFarm', 'PowerSubstation', 'GridRelayTower', 'CoolingTowerPair', 'PowerTurbineHall'].includes(comp.ruleName);
      if (!Array.isArray(comp.districts) || !comp.districts.length) {
        comp.districts = isIndDef ? ['industrial'] : ['downtown', 'mixed'];
      }
      dg.innerHTML = `<div class="tag-hdr"><span>City Builder Zones / Districts</span></div>`;
      const grid = document.createElement('div');
      grid.className = 'theme-grid';
      for (const [dk, dlbl] of [['downtown', 'Neon Downtown'], ['industrial', 'Heavy Industrial'], ['mixed', 'Mixed City']]) {
        const on = comp.districts.includes(dk);
        const chip = document.createElement('div');
        chip.className = 'tag-chip' + (on ? ' on' : '');
        chip.innerHTML = `<label class="chk-row" style="font-size:10px;flex:1;gap:5px;"><input type="checkbox" ${on ? 'checked' : ''} /> ${dlbl}</label>`;
        chip.querySelector('input').onchange = (e) => {
          if (e.target.checked && !comp.districts.includes(dk)) comp.districts.push(dk);
          else comp.districts = comp.districts.filter((x) => x !== dk);
          renderInspector();
        };
        grid.appendChild(chip);
      }
      dg.appendChild(grid);
      cMeta.appendChild(dg);
    }
  }
  body.appendChild(cMeta);

  if (state.readOnlyBuiltin || comp.mode === 'code') {
    $('inspHeader').textContent = state.readOnlyBuiltin ? 'Built-in Inspector' : 'CGA Code Mode';
    $('inspSub').textContent = comp.ruleName;
    return;
  }

  // Card 2: Selected Visual Rule Node Inspector
  const info = findNodeInfo(comp.root, state.selNodeId);
  if (!info) return;
  const n = info.node;
  $('inspHeader').textContent = info.isPart ? 'Split Part' : `Node: ${n.type}`;
  $('inspSub').textContent = n.name || n.label || n.id;

  const cNode = document.createElement('div');
  cNode.className = 'card';

  if (info.isPart) {
    cNode.innerHTML = `
      <div class="card-title"><span>Split Segment</span><button id="btnDelPart" class="btn sm hot" type="button">✕ Remove</button></div>
      <label class="fld">Label<input id="pLbl" type="text" value="${n.label || ''}" /></label>
      <div class="row2">
        <label class="fld">Mode
          <select id="pKind">
            <option value="abs" ${n.kind === 'abs' ? 'selected' : ''}>abs (meters)</option>
            <option value="rel" ${n.kind === 'rel' ? 'selected' : ''}>rel (weight)</option>
            <option value="rep" ${n.kind === 'rep' ? 'selected' : ''}>rep (tile step)</option>
          </select>
        </label>
        <label class="fld">Size / Weight<input id="pSz" type="number" step="0.2" min="0.1" value="${n.size ?? 1}" /></label>
      </div>
    `;
    cNode.querySelector('#pLbl').onchange = (e) => { n.label = e.target.value; renderRuleTree(); };
    cNode.querySelector('#pKind').onchange = (e) => { pushUndo(); n.kind = e.target.value; renderRuleTree(); rebuildPreview(); };
    cNode.querySelector('#pSz').onchange = (e) => { pushUndo(); n.size = Math.max(0.1, parseFloat(e.target.value) || 1); renderRuleTree(); rebuildPreview(); };
    cNode.querySelector('#btnDelPart').onclick = () => {
      if (info.list.length <= 1) return toast('Split needs at least 1 part', 'err');
      pushUndo(); info.list.splice(info.index, 1); state.selNodeId = info.parent.id; renderRuleTree(); renderInspector(); rebuildPreview();
    };
    body.appendChild(cNode);
    return;
  }

  cNode.innerHTML = `<div class="card-title"><span>${n.type.toUpperCase()} PROPERTIES</span></div>`;
  const nameFld = document.createElement('label');
  nameFld.className = 'fld';
  nameFld.innerHTML = `Node Name<input type="text" value="${n.name || ''}" />`;
  nameFld.querySelector('input').onchange = (e) => { n.name = e.target.value; renderRuleTree(); };
  cNode.appendChild(nameFld);

  const t = n.type;
  const upd = () => { renderRuleTree(); rebuildPreview(); };

  if (['box', 'cyl', 'sphere', 'prism', 'neon', 'carve', 'reserve'].includes(t)) {
    const relChk = document.createElement('label');
    relChk.className = 'chk-row';
    relChk.innerHTML = `<input type="checkbox" ${n.rel ? 'checked' : ''} /> Relative to Parent Scope (0..1)`;
    relChk.querySelector('input').onchange = (e) => {
      pushUndo();
      n.rel = e.target.checked;
      renderInspector();
      upd();
    };
    cNode.appendChild(relChk);
    cNode.appendChild(numRow(n.rel ? 'Offset (0..1 of parent)' : 'Offset (meters)', n.offset || [0, 0, 0], n.rel ? 0.05 : 0.2, (v) => { pushUndo(); n.offset = v; upd(); }));
    cNode.appendChild(numRow(n.rel ? 'Size (0..1 of parent)' : 'Size (meters)', n.size || [1, 1, 1], n.rel ? 0.05 : 0.2, (v) => { pushUndo(); n.size = v; upd(); }));
  }

  if (['box', 'cyl', 'sphere', 'prism', 'seg'].includes(t)) {
    const rMat = document.createElement('div');
    rMat.className = 'row2';
    rMat.innerHTML = `
      <label class="fld">Material<select class="fMat">${MATERIAL_LIST.map((m) => `<option value="${m}" ${n.mat === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label class="fld">Pattern<select class="fPat">${PATTERN_LIST.map((p) => `<option value="${p}" ${(n.pattern || '') === p ? 'selected' : ''}>${p || '(none)'}</option>`).join('')}</select></label>
    `;
    rMat.querySelector('.fMat').onchange = (e) => { pushUndo(); n.mat = e.target.value; renderInspector(); upd(); };
    rMat.querySelector('.fPat').onchange = (e) => { pushUndo(); n.pattern = e.target.value; upd(); };
    cNode.appendChild(rMat);

    if (n.mat === 'facade' || n.mat === 'glass') {
      const rWin = document.createElement('div');
      rWin.className = 'row2';
      rWin.innerHTML = `
        <label class="fld">Windows<select class="fWin">${WINDOW_LIST.map((w) => `<option value="${w}" ${(n.windows || '') === w ? 'selected' : ''}>${w || 'default'}</option>`).join('')}</select></label>
        <label class="fld">Win Spacing<input class="fWsp" type="number" step="0.1" min="0.5" max="6" value="${n.win || 1.7}" /></label>
      `;
      rWin.querySelector('.fWin').onchange = (e) => { pushUndo(); n.windows = e.target.value; upd(); };
      rWin.querySelector('.fWsp').onchange = (e) => { pushUndo(); n.win = parseFloat(e.target.value) || 1.7; upd(); };
      cNode.appendChild(rWin);
    }
    if (n.mat === 'floor') {
      const rFl = document.createElement('div');
      rFl.className = 'row2';
      rFl.innerHTML = `
        <label class="fld">Floor Pat<select class="fFl">${FLOOR_PATTERN_LIST.map((p) => `<option value="${p}" ${(n.floorPattern || '') === p ? 'selected' : ''}>${p || 'tiles'}</option>`).join('')}</select></label>
        <label class="fld">Wetness<input class="fWet" type="number" step="0.05" min="0" max="1" value="${n.wet ?? 0.3}" /></label>
      `;
      rFl.querySelector('.fFl').onchange = (e) => { pushUndo(); n.floorPattern = e.target.value; upd(); };
      rFl.querySelector('.fWet').onchange = (e) => { pushUndo(); n.wet = parseFloat(e.target.value) || 0; upd(); };
      cNode.appendChild(rFl);
    }
    if (t === 'cyl') {
      const axFld = document.createElement('label');
      axFld.className = 'fld';
      axFld.innerHTML = `Cylinder Axis<select><option value="y" ${(n.axis || 'y') === 'y' ? 'selected' : ''}>Y (Vertical)</option><option value="x" ${n.axis === 'x' ? 'selected' : ''}>X</option><option value="z" ${n.axis === 'z' ? 'selected' : ''}>Z</option></select>`;
      axFld.querySelector('select').onchange = (e) => { pushUndo(); n.axis = e.target.value; upd(); };
      cNode.appendChild(axFld);
    }
    cNode.appendChild(colorField('Color / Theme Token', n.color, (c) => { pushUndo(); n.color = c; upd(); }));
    const rEm = document.createElement('div');
    rEm.className = 'row3';
    rEm.innerHTML = `
      <label class="fld">Emit<input class="fEm" type="number" step="0.2" min="0" max="12" value="${n.emit ?? 0}" /></label>
      <label class="fld">Round<input class="fRd" type="number" step="0.02" min="0" max="2" value="${n.round ?? 0}" /></label>
      <label class="fld" title="SDF smooth-union fillet radius (m); >0 smoothly melts into neighbors">Smooth K<input class="fBk" type="number" step="0.05" min="0" max="4" value="${n.blendK ?? 0}" /></label>
    `;
    rEm.querySelector('.fEm').onchange = (e) => { pushUndo(); n.emit = parseFloat(e.target.value) || 0; upd(); };
    rEm.querySelector('.fRd').onchange = (e) => { pushUndo(); n.round = parseFloat(e.target.value) || 0; upd(); };
    rEm.querySelector('.fBk').onchange = (e) => { pushUndo(); n.blendK = Math.max(0, parseFloat(e.target.value) || 0); upd(); };
    cNode.appendChild(rEm);
  }

  if (t === 'neon') {
    cNode.appendChild(colorField('Neon Color', n.color, (c) => { pushUndo(); n.color = c; upd(); }));
    const rN = document.createElement('div');
    rN.className = 'row2';
    rN.innerHTML = `
      <label class="fld">Emit Intensity<input class="fEm" type="number" step="0.2" min="0.2" max="12" value="${n.emit ?? 3.4}" /></label>
      <label class="fld">Point Light Radius<input class="fLr" type="number" step="1" min="0" max="40" value="${n.light ?? 0}" /></label>
    `;
    rN.querySelector('.fEm').onchange = (e) => { pushUndo(); n.emit = parseFloat(e.target.value) || 3; upd(); };
    rN.querySelector('.fLr').onchange = (e) => { pushUndo(); n.light = parseFloat(e.target.value) || 0; upd(); };
    cNode.appendChild(rN);
  }

  if (t === 'carve') {
    const shF = document.createElement('label');
    shF.className = 'fld';
    shF.innerHTML = `Cutter Shape<select><option value="box" ${(n.shape || 'box') === 'box' ? 'selected' : ''}>Box</option><option value="cyl" ${n.shape === 'cyl' ? 'selected' : ''}>Cylinder</option></select>`;
    shF.querySelector('select').onchange = (e) => { pushUndo(); n.shape = e.target.value; upd(); };
    cNode.appendChild(shF);
  }

  if (t === 'seg') {
    const relChk = document.createElement('label');
    relChk.className = 'chk-row';
    relChk.innerHTML = `<input type="checkbox" ${n.rel ? 'checked' : ''} /> Relative Endpoints (0..1)`;
    relChk.querySelector('input').onchange = (e) => { pushUndo(); n.rel = e.target.checked; upd(); };
    cNode.appendChild(relChk);
    cNode.appendChild(numRow('Point A', n.a || [0, 0, 0], 0.1, (v) => { pushUndo(); n.a = v; upd(); }));
    cNode.appendChild(numRow('Point B', n.b || [1, 1, 1], 0.1, (v) => { pushUndo(); n.b = v; upd(); }));
    const rF = document.createElement('label');
    rF.className = 'fld';
    rF.innerHTML = `Radius (m)<input type="number" step="0.01" min="0.01" max="1" value="${n.r ?? 0.08}" />`;
    rF.querySelector('input').onchange = (e) => { pushUndo(); n.r = parseFloat(e.target.value) || 0.08; upd(); };
    cNode.appendChild(rF);
  }

  if (t === 'light') {
    cNode.appendChild(colorField('Light Color', n.color, (c) => { pushUndo(); n.color = c; upd(); }));
    cNode.appendChild(numRow('Position', n.at || [0.5, 0.7, 0.5], 0.1, (v) => { pushUndo(); n.at = v; upd(); }));
    const rL = document.createElement('div');
    rL.className = 'row2';
    rL.innerHTML = `
      <label class="fld">Radius<input class="fR" type="number" step="1" min="1" max="50" value="${n.radius ?? 10}" /></label>
      <label class="fld">Intensity<input class="fI" type="number" step="0.1" min="0.1" max="5" value="${n.intensity ?? 1.1}" /></label>
    `;
    rL.querySelector('.fR').onchange = (e) => { pushUndo(); n.radius = parseFloat(e.target.value) || 10; upd(); };
    rL.querySelector('.fI').onchange = (e) => { pushUndo(); n.intensity = parseFloat(e.target.value) || 1; upd(); };
    cNode.appendChild(rL);
  }

  if (t === 'transform') {
    const topChk = document.createElement('label');
    topChk.className = 'chk-row';
    topChk.innerHTML = `<input type="checkbox" ${n.anchorTop ? 'checked' : ''} /> Anchor on Top of Parent (.top())`;
    topChk.querySelector('input').onchange = (e) => { pushUndo(); n.anchorTop = e.target.checked; upd(); };
    cNode.appendChild(topChk);
    cNode.appendChild(numRow('Translate (m)', n.translate || [0, 0, 0], 0.25, (v) => { pushUndo(); n.translate = v; upd(); }));
    cNode.appendChild(numRow('Shrink X / Z (m)', n.shrink || [0, 0], 0.2, (v) => { pushUndo(); n.shrink = v; upd(); }));
    const rX = document.createElement('div');
    rX.className = 'row3';
    rX.innerHTML = `
      <label class="fld">Yaw°<input class="fY" type="number" step="5" value="${n.rotateDeg || 0}" /></label>
      <label class="fld">Extrude H<input class="fE" type="number" step="0.5" min="0" value="${n.extrude || 0}" /></label>
      <label class="fld">Deep Z<input class="fD" type="number" step="0.2" min="0" value="${n.deep || 0}" /></label>
    `;
    rX.querySelector('.fY').onchange = (e) => { pushUndo(); n.rotateDeg = parseFloat(e.target.value) || 0; upd(); };
    rX.querySelector('.fE').onchange = (e) => { pushUndo(); n.extrude = parseFloat(e.target.value) || 0; upd(); };
    rX.querySelector('.fD').onchange = (e) => { pushUndo(); n.deep = parseFloat(e.target.value) || 0; upd(); };
    cNode.appendChild(rX);
  }

  if (t === 'split') {
    const axF = document.createElement('div');
    axF.className = 'row2';
    axF.innerHTML = `
      <label class="fld">Split Axis<select class="fAx"><option value="x" ${n.axis === 'x' ? 'selected' : ''}>X (Width)</option><option value="y" ${(n.axis || 'y') === 'y' ? 'selected' : ''}>Y (Height)</option><option value="z" ${n.axis === 'z' ? 'selected' : ''}>Z (Depth)</option></select></label>
      <div style="display:flex;align-items:flex-end;"><button id="btnAddPart" class="btn sm primary" type="button" style="width:100%;">+ Add Split Part</button></div>
    `;
    axF.querySelector('.fAx').onchange = (e) => { pushUndo(); n.axis = e.target.value; upd(); };
    axF.querySelector('#btnAddPart').onclick = () => {
      pushUndo();
      n.parts = n.parts || [];
      const pid = 'p_' + Math.random().toString(36).slice(2, 8);
      n.parts.push({ id: pid, kind: 'rel', size: 1, label: `Part ${n.parts.length + 1}`, children: [] });
      state.selNodeId = pid;
      renderRuleTree(); renderInspector(); rebuildPreview();
    };
    cNode.appendChild(axF);
  }

  if (t === 'repeat') {
    const rR = document.createElement('div');
    rR.className = 'row2';
    rR.innerHTML = `
      <label class="fld">Axis<select class="fAx"><option value="x" ${(n.axis || 'x') === 'x' ? 'selected' : ''}>X</option><option value="y" ${n.axis === 'y' ? 'selected' : ''}>Y</option><option value="z" ${n.axis === 'z' ? 'selected' : ''}>Z</option></select></label>
      <label class="fld">Tile Step (m)<input class="fSt" type="number" step="0.5" min="0.5" value="${n.step ?? 4}" /></label>
    `;
    rR.querySelector('.fAx').onchange = (e) => { pushUndo(); n.axis = e.target.value; upd(); };
    rR.querySelector('.fSt').onchange = (e) => { pushUndo(); n.step = Math.max(0.5, parseFloat(e.target.value) || 4); upd(); };
    cNode.appendChild(rR);
  }

  if (t === 'comp') {
    const fF = document.createElement('label');
    fF.className = 'fld';
    fF.innerHTML = `Target Face<select>${['sides', 'front', 'back', 'left', 'right', 'top', 'bottom'].map((fc) => `<option value="${fc}" ${(n.face || 'sides') === fc ? 'selected' : ''}>${fc}</option>`).join('')}</select>`;
    fF.querySelector('select').onchange = (e) => { pushUndo(); n.face = e.target.value; upd(); };
    cNode.appendChild(fF);
  }

  if (t === 'chance') {
    const fP = document.createElement('label');
    fP.className = 'fld';
    fP.innerHTML = `Probability (0..1)<input type="number" step="0.05" min="0" max="1" value="${n.prob ?? 0.5}" />`;
    fP.querySelector('input').onchange = (e) => { pushUndo(); n.prob = Math.max(0, Math.min(1, parseFloat(e.target.value) || 0)); upd(); };
    cNode.appendChild(fP);
  }

  if (t === 'ifClear') {
    const rC = document.createElement('div');
    rC.className = 'row2';
    rC.innerHTML = `
      <label class="fld">Min Clearance (m)<input class="fD" type="number" step="0.25" min="0.2" max="20" value="${n.dist ?? 2.0}" /></label>
      <label class="fld">Check Tag<input class="fT" type="text" value="${n.tag || 'building'}" /></label>
    `;
    rC.querySelector('.fD').onchange = (e) => { pushUndo(); n.dist = parseFloat(e.target.value) || 2; upd(); };
    rC.querySelector('.fT').onchange = (e) => { pushUndo(); n.tag = e.target.value.trim() || 'building'; upd(); };
    cNode.appendChild(rC);
  }

  if (t === 'reserve') {
    const rR = document.createElement('div');
    rR.className = 'row2';
    rR.innerHTML = `
      <label class="fld">Zone Tag<input class="fT" type="text" value="${n.tag || 'doorway'}" /></label>
      <label class="fld">Margin (m)<input class="fM" type="number" step="0.1" min="0" value="${n.margin ?? 0.2}" /></label>
    `;
    rR.querySelector('.fT').onchange = (e) => { pushUndo(); n.tag = e.target.value.trim() || 'doorway'; upd(); };
    rR.querySelector('.fM').onchange = (e) => { pushUndo(); n.margin = parseFloat(e.target.value) || 0; upd(); };
    cNode.appendChild(rR);
  }

  if (t === 'socket') {
    const rS = document.createElement('div');
    rS.className = 'row2';
    rS.innerHTML = `
      <label class="fld">Socket Name<input class="fSn" type="text" value="${n.socketName || 'pipe_port'}" /></label>
      <label class="fld">Yaw°<input class="fSy" type="number" step="15" value="${n.yawDeg || 0}" /></label>
    `;
    rS.querySelector('.fSn').onchange = (e) => { pushUndo(); n.socketName = e.target.value.trim() || 'port'; upd(); };
    rS.querySelector('.fSy').onchange = (e) => { pushUndo(); n.yawDeg = parseFloat(e.target.value) || 0; upd(); };
    cNode.appendChild(rS);
    const relChk = document.createElement('label');
    relChk.className = 'chk-row';
    relChk.innerHTML = `<input type="checkbox" ${n.rel ? 'checked' : ''} /> Relative Position (0..1)`;
    relChk.querySelector('input').onchange = (e) => { pushUndo(); n.rel = e.target.checked; upd(); };
    cNode.appendChild(relChk);
    cNode.appendChild(numRow('Socket Position', n.at || [0.5, 0.85, 0.5], 0.05, (v) => { pushUndo(); n.at = v; upd(); }));
  }

  if (t === 'group') {
    const bkF = document.createElement('label');
    bkF.className = 'fld';
    bkF.innerHTML = `Inherited Smooth Blend K (m)<input type="number" step="0.05" min="0" max="4" value="${n.blendK ?? 0}" />`;
    bkF.querySelector('input').onchange = (e) => { pushUndo(); n.blendK = Math.max(0, parseFloat(e.target.value) || 0); upd(); };
    cNode.appendChild(bkF);
  }

  if (t === 'socketBridge') {
    const rB = document.createElement('div');
    rB.className = 'row2';
    rB.innerHTML = `
      <label class="fld">Socket Tag<input class="fTg" type="text" value="${n.tag || 'pipe_port'}" /></label>
      <label class="fld">Link Style<select class="fSt">
        <option value="pipe" ${(n.style || 'pipe') === 'pipe' ? 'selected' : ''}>Overhead Pipe Rack</option>
        <option value="hv_lines" ${n.style === 'hv_lines' ? 'selected' : ''}>Triple HV Powerlines</option>
        <option value="cable" ${n.style === 'cable' ? 'selected' : ''}>Sagging Conduit Cable</option>
      </select></label>
    `;
    rB.querySelector('.fTg').onchange = (e) => { pushUndo(); n.tag = e.target.value.trim() || 'pipe_port'; upd(); };
    rB.querySelector('.fSt').onchange = (e) => { pushUndo(); n.style = e.target.value; upd(); };
    cNode.appendChild(rB);
    const rB2 = document.createElement('div');
    rB2.className = 'row3';
    rB2.innerHTML = `
      <label class="fld">Radius<input class="fR" type="number" step="0.02" min="0.03" max="1" value="${n.radius ?? 0.22}" /></label>
      <label class="fld">Max Dist<input class="fMd" type="number" step="2" min="2" max="120" value="${n.maxDist ?? 28}" /></label>
      <label class="fld">Smooth K<input class="fBk" type="number" step="0.05" min="0" max="2" value="${n.blendK ?? 0.08}" /></label>
    `;
    rB2.querySelector('.fR').onchange = (e) => { pushUndo(); n.radius = Math.max(0.03, parseFloat(e.target.value) || 0.2); upd(); };
    rB2.querySelector('.fMd').onchange = (e) => { pushUndo(); n.maxDist = Math.max(2, parseFloat(e.target.value) || 28); upd(); };
    rB2.querySelector('.fBk').onchange = (e) => { pushUndo(); n.blendK = Math.max(0, parseFloat(e.target.value) || 0); upd(); };
    cNode.appendChild(rB2);
    cNode.appendChild(colorField('Pipe/Cable Color', n.color || '#5c524a', (c) => { pushUndo(); n.color = c; upd(); }));
  }

  if (t === 'ruleRef') {
    const choices = [
      ...['Podium', 'Section', 'Mass', 'Crown', 'ShopFront', 'BladeSign', 'Billboard', 'Balconies', 'Helipad', 'Antennas', 'RoofMech', 'Tanks', 'StreetFurniture'],
      ...['PipeRun', 'Pump', 'SludgeVat', 'ServerRack', 'BarrelFire', 'WireNest', 'StimClinic', 'ChopShop'],
      ...state.components.map((c) => c.ruleName).filter((r) => r && r !== comp.ruleName),
    ];
    const uniq = Array.from(new Set(choices));
    const rF = document.createElement('label');
    rF.className = 'fld';
    rF.innerHTML = `Target Rule<select>${uniq.map((r) => `<option value="${r}" ${n.target === r ? 'selected' : ''}>${r}</option>`).join('')}</select>`;
    rF.querySelector('select').onchange = (e) => { pushUndo(); n.target = e.target.value; upd(); };
    cNode.appendChild(rF);
    const rOpt = document.createElement('div');
    rOpt.className = 'row2';
    rOpt.innerHTML = `
      <label class="fld" title="Optional socket tag to snap this subrule onto (empty = use current scope)">Mount Socket<input class="fSk" type="text" placeholder="(current scope)" value="${n.attachSocket || ''}" /></label>
      <label class="fld" title="Smooth SDF blend radius inherited by called rule">Smooth K (m)<input class="fBk" type="number" step="0.05" min="0" max="4" value="${n.blendK ?? 0}" /></label>
    `;
    rOpt.querySelector('.fSk').onchange = (e) => { pushUndo(); n.attachSocket = e.target.value.trim(); renderInspector(); upd(); };
    rOpt.querySelector('.fBk').onchange = (e) => { pushUndo(); n.blendK = Math.max(0, parseFloat(e.target.value) || 0); upd(); };
    cNode.appendChild(rOpt);
    if (n.attachSocket) {
      cNode.appendChild(numRow('Mount Scope Size (W / H / D)', n.attachSize || [3, 3, 3], 0.5, (v) => { pushUndo(); n.attachSize = v; upd(); }));
    }
  }

  body.appendChild(cNode);
}

function syncPreviewInputs() {
  const pv = state.curComp?.preview || { w: 18, h: 46, d: 18, seed: 42, themeId: 'market' };
  $('inpW').value = pv.w || 18;
  $('inpH').value = pv.h || 46;
  $('inpD').value = pv.d || 18;
  $('inpSeed').value = pv.seed || 42;
  $('selTheme').value = pv.themeId || 'market';
  const isLvl = state.curComp?.domain === 'level_prop' || state.curComp?.domain === 'level_arch';
  $('selTheme').style.display = isLvl ? '' : 'none';
  if ($('btnRoomPreview')) {
    $('btnRoomPreview').style.display = isLvl ? '' : 'none';
    $('btnRoomPreview').classList.toggle('active', !!state.roomPreview);
  }
  if ($('btnTestGame')) {
    $('btnTestGame').textContent = isLvl ? 'Test in Descent ↗' : 'Test in City ↗';
  }
}

function syncModeUI() {
  const mode = state.curComp?.mode || 'visual';
  $('modeVisual').classList.toggle('active', mode === 'visual');
  $('modeCode').classList.toggle('active', mode === 'code');
  $('codeEditor').readOnly = mode === 'visual' || state.readOnlyBuiltin;
  $('btnRunCode').disabled = mode !== 'code' || state.readOnlyBuiltin;
  const on = state.curComp && state.curComp.enabled !== false && !state.readOnlyBuiltin;
  $('btnLive').classList.toggle('on', !!on);
  $('liveLabel').textContent = state.readOnlyBuiltin ? 'Built-in Rule' : (on ? 'Live in Game: ON' : 'Live in Game: OFF');
}

function renderAll() {
  syncModeUI();
  syncPreviewInputs();
  renderCompList();
  renderRuleTree();
  renderInspector();
}

function selectComp(comp, isBuiltin = false) {
  state.curComp = comp;
  state.readOnlyBuiltin = isBuiltin;
  state.selNodeId = comp.root ? comp.root.id : 'root';
  state.undo.length = 0;
  if (comp.mode === 'code') $('codeEditor').value = comp.code || compileComponentToCode(comp);
  fitCameraToComp(comp);
  renderAll();
  rebuildPreview();
}

// ---- Server Persistence ----
async function saveCurrentComp() {
  const comp = state.curComp;
  if (!comp || state.readOnlyBuiltin) return toast('Clone or create a custom component to save', 'err');
  if (comp.mode === 'visual') comp.code = compileComponentToCode(comp);
  else comp.code = $('codeEditor').value;
  try {
    const r = await fetch('/api/grammars/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(comp),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || 'Save failed');
    const idx = state.components.findIndex((x) => x.id === comp.id);
    if (idx >= 0) state.components[idx] = comp;
    else state.components.push(comp);
    renderCompList();
    toast(`Saved assets/grammars/${comp.id}.json (live in game!)`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

// ---- Viewport Pointer Orbit / Pan / Zoom ----
function bindViewportPointer() {
  let dragging = false, pan = false, lx = 0, ly = 0;
  overlayCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  overlayCanvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    pan = e.button === 2 || e.shiftKey;
    lx = e.clientX; ly = e.clientY;
    overlayCanvas.classList.add('dragging');
    overlayCanvas.setPointerCapture(e.pointerId);
  });
  overlayCanvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lx, dy = e.clientY - ly;
    lx = e.clientX; ly = e.clientY;
    if (pan) {
      const { right, up } = getCamBasis();
      const s = state.cam.dist * 0.002;
      state.cam.target[0] -= (right[0] * dx - up[0] * dy) * s;
      state.cam.target[1] -= (right[1] * dx - up[1] * dy) * s;
      state.cam.target[2] -= (right[2] * dx - up[2] * dy) * s;
    } else {
      state.cam.yaw -= dx * 0.008;
      state.cam.pitch = Math.max(-0.2, Math.min(1.45, state.cam.pitch + dy * 0.007));
    }
  });
  overlayCanvas.addEventListener('pointerup', () => { dragging = false; overlayCanvas.classList.remove('dragging'); });
  overlayCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.cam.dist = Math.max(3, Math.min(260, state.cam.dist * (1 + e.deltaY * 0.0012)));
  }, { passive: false });
}

// ---- Init ----
async function init() {
  // Populate theme & new-component template dropdowns
  $('selTheme').innerHTML = THEMES.map((t) => `<option value="${t.id}">${t.name}</option>`).join('');
  $('newTpl').innerHTML = STARTER_TEMPLATES.map((t) => `<option value="${t.id}">${t.name} (${t.domain})</option>`).join('') + '<option value="blank">Empty Scope</option>';

  try {
    state.renderer = await createRenderer(gpuCanvas);
    state.renderer.setQuality(3); // Analytical GI: crisp, zero shimmer
    state.renderer.setRenderScale(0.75);
  } catch (e) {
    $('vpFatal').style.display = 'flex';
    $('vpFatal').textContent = 'WebGPU init failed: ' + e.message;
    return;
  }

  state.baseCityRulesSrc = await (await fetch('src/rules.js?v=' + Date.now(), { cache: 'no-store' })).text();
  try {
    const r = await fetch('/api/grammars', { cache: 'no-store' });
    const d = await r.json();
    state.components = d.grammars || [];
  } catch (_) {
    state.components = [];
  }
  if (!state.components.length) {
    state.components = STARTER_TEMPLATES.map((t) => cloneJson(t));
  }

  // Bind UI controls
  $('compFilters').onclick = (e) => {
    const dom = e.target?.dataset?.dom;
    if (!dom) return;
    state.filter = dom;
    $('compFilters').querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p.dataset.dom === dom));
    renderCompList();
  };
  $('addNodeBar').onclick = (e) => {
    const t = e.target?.dataset?.add;
    if (t) addNodeToSelection(t);
  };
  $('btnDupNode').onclick = () => {
    const comp = state.curComp;
    if (!comp || state.readOnlyBuiltin || comp.mode !== 'visual') return;
    const info = findNodeInfo(comp.root, state.selNodeId);
    if (!info || !info.list) return;
    pushUndo();
    const copy = reassignIds(cloneJson(info.node));
    copy.name = (copy.name || copy.label || 'Copy') + ' Copy';
    info.list.splice(info.index + 1, 0, copy);
    state.selNodeId = copy.id;
    renderRuleTree(); renderInspector(); rebuildPreview();
  };

  $('modeVisual').onclick = () => {
    if (!state.curComp || state.readOnlyBuiltin) return;
    state.curComp.mode = 'visual';
    syncModeUI(); renderRuleTree(); renderInspector(); rebuildPreview();
  };
  $('modeCode').onclick = () => {
    if (!state.curComp || state.readOnlyBuiltin) return;
    if (!state.curComp.code) state.curComp.code = compileComponentToCode(state.curComp);
    state.curComp.mode = 'code';
    $('codeEditor').value = state.curComp.code;
    syncModeUI(); renderRuleTree(); renderInspector();
  };
  $('btnRunCode').onclick = () => {
    if (!state.curComp || state.curComp.mode !== 'code') return;
    state.curComp.code = $('codeEditor').value;
    rebuildPreview();
  };
  $('btnCopyCode').onclick = () => {
    navigator.clipboard?.writeText($('codeEditor').value || '');
    toast('Copied CGA rule JS to clipboard', 'ok');
  };
  $('btnUndo').onclick = doUndo;
  $('btnSaveComp').onclick = saveCurrentComp;
  $('btnTestGame').onclick = async () => {
    const comp = state.curComp;
    if (!comp) return;
    if (!state.readOnlyBuiltin) await saveCurrentComp();
    const isLvl = comp.domain === 'level_prop' || comp.domain === 'level_arch';
    if (isLvl) {
      const thId = (comp.preview && comp.preview.themeId) || (comp.themes && comp.themes[0]) || 'refinery';
      window.open(`levels.html?theme=${encodeURIComponent(thId)}`, '_blank');
    } else {
      const dists = Array.isArray(comp.districts) ? comp.districts : [];
      const zone = dists.includes('industrial') && !dists.includes('downtown') ? 'industrial'
        : dists.includes('downtown') && !dists.includes('industrial') ? 'downtown' : 'mixed';
      window.open(`index.html?zone=${encodeURIComponent(zone)}`, '_blank');
    }
  };
  $('btnRoomPreview').onclick = () => {
    state.roomPreview = !state.roomPreview;
    $('btnRoomPreview').classList.toggle('active', state.roomPreview);
    fitCameraToComp(state.curComp);
    rebuildPreview();
  };
  $('btnLive').onclick = () => {
    if (!state.curComp || state.readOnlyBuiltin) return;
    state.curComp.enabled = state.curComp.enabled === false;
    syncModeUI(); renderCompList();
    toast(state.curComp.enabled ? 'Enabled — click Save Component to push live' : 'Disabled for live game');
  };

  const onDim = () => {
    if (!state.curComp) return;
    const pv = state.curComp.preview || (state.curComp.preview = {});
    pv.w = Math.max(2, parseFloat($('inpW').value) || 18);
    pv.h = Math.max(2, parseFloat($('inpH').value) || 46);
    pv.d = Math.max(2, parseFloat($('inpD').value) || 18);
    pv.seed = parseInt($('inpSeed').value, 10) || 42;
    pv.themeId = $('selTheme').value;
    rebuildPreview();
  };
  ['inpW', 'inpH', 'inpD', 'inpSeed', 'selTheme'].forEach((id) => $(id).addEventListener('change', onDim));
  $('btnRandSeed').onclick = () => { $('inpSeed').value = String(Math.floor(Math.random() * 9999) + 1); onDim(); };
  $('btnNeighbor').onclick = () => { state.neighborTest = !state.neighborTest; $('btnNeighbor').classList.toggle('active', state.neighborTest); rebuildPreview(); };
  $('btnSockets').onclick = () => { state.showOverlay = !state.showOverlay; $('btnSockets').classList.toggle('active', state.showOverlay); };
  $('btnDay').onclick = () => { state.daytime = !state.daytime; $('btnDay').classList.toggle('active', state.daytime); };
  $('btnSpin').onclick = () => { state.spin = !state.spin; $('btnSpin').classList.toggle('active', state.spin); };
  document.querySelectorAll('[data-cam]').forEach((b) => {
    b.onclick = () => {
      const m = b.dataset.cam;
      if (m === 'iso') { state.cam.yaw = Math.PI + Math.PI * 0.25; state.cam.pitch = 0.62; }
      else if (m === '34') { state.cam.yaw = Math.PI + 0.58; state.cam.pitch = 0.34; }
      else if (m === 'front') { state.cam.yaw = Math.PI; state.cam.pitch = 0.14; }
      else if (m === 'top') { state.cam.yaw = Math.PI + 0.01; state.cam.pitch = 1.42; }
    };
  });

  // New Component Modal
  $('btnNewComp').onclick = () => $('modalNew').classList.add('open');
  $('btnCancelNew').onclick = () => $('modalNew').classList.remove('open');
  $('btnConfirmNew').onclick = () => {
    const id = ($('newId').value || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '_') || ('comp_' + Date.now().toString(36));
    const ruleName = ($('newRule').value || '').trim().replace(/[^a-zA-Z0-9_]/g, '') || id.replace(/(^|_)([a-z])/g, (_, __, ch) => ch.toUpperCase());
    const name = ($('newName').value || '').trim() || ruleName;
    const domain = $('newDomain').value;
    const tplId = $('newTpl').value;
    const tpl = STARTER_TEMPLATES.find((t) => t.id === tplId);
    const comp = tpl
      ? { ...cloneJson(tpl), id, name, ruleName, domain }
      : {
          id, name, ruleName, domain, mode: 'visual', enabled: true,
          themes: ['slums', 'vault', 'market'], slotKind: 'wall',
          preview: domain === 'level_prop' ? { w: 3, h: 4.5, d: 3, seed: 42, themeId: 'slums' } : { w: 18, h: 46, d: 18, seed: 42, themeId: 'market' },
          root: { id: 'root', type: 'group', name: 'Root', children: [createDefaultNode('box')] },
        };
    state.components.push(comp);
    $('modalNew').classList.remove('open');
    selectComp(comp, false);
    toast(`Created ${name}`, 'ok');
  };

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveCurrentComp(); }
  });

  bindViewportPointer();
  selectComp(state.components[0], false);
  requestAnimationFrame(renderFrame);
}

init();
