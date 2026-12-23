// SHAPE//DESCENT: the hub city, a campaign of generated levels, a player, menus.
import { Grammar } from '../grammar.js';
import { buildGrid } from '../accel.js';
import { createRenderer, UNIFORM_VEC4S } from '../renderer.js';
import { generateLayout, VOID } from './layout.js';
import { planCampaign, layoutParams, THEME_BY_ID } from './themes.js';
import { installLevelRules, LV } from './rules.js';
import { buildLevel, viewYaw } from './build.js';
import { levelNav } from './nav.js';
import { buildHub, loadCityGrammar, HUB } from './hub.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const canvas = $('#gpu');
const CAMPAIGN_LEN = 60;
const SAVE_KEY = 'shape-descent-save', OPT_KEY = 'shape-descent-options';
const PLAYER_R = 0.35, RUN = 6.5;

// ------------------------------------------------------------------ persistent state
const load = (k, d) => { try { return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || 'null') || {}); } catch (e) { return Object.assign({}, d); } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
const opts = load(OPT_KEY, { resScale: 0.75, cutaway: true, showPath: false, minimap: true, rain: true });
let save = load(SAVE_KEY, null);
if (!save || !save.seed) save = null;

// ------------------------------------------------------------------ runtime state
const game = {
  mode: 'boot',      // boot | title | hub | level
  menu: null,        // id of the open menu overlay, if any
  menuStack: [],
  seed: 1337, deepest: 0, levelIndex: 0,
  plan: null, level: null, layout: null,
  world: null,       // { kind, nav, grid, floorY, interact: [...] }
  explored: null,
};
const player = { x: 0, z: 0, yaw: 0, phase: 0, speed: 0, path: null, visible: false };
const cam = { target: [0, 0], dist: 42, view: 0, yaw: viewYaw(0), pitch: -0.95, fov: 38, orbit: 0 };
const grammar = new Grammar();
installLevelRules(grammar);
let renderer = null;

// ------------------------------------------------------------------ worlds
function setWorld(w) {
  game.world = w;
  w.grid = buildGrid(w.prims, w.lights, 4);
  renderer.setScene(w.grid);
}
function enterHub(spawn) {
  const h = buildHub(game.seed, grammar);
  setWorld({
    kind: 'hub', prims: h.prims, lights: h.lights, nav: h.nav, floorY: 0,
    interact: [{ x: h.elevator[0], z: h.elevator[1], r: 4.0, label: 'Use the descent terminal', act: openTerminal }],
    hub: h,
  });
  game.mode = 'hub';
  game.level = null; game.layout = null;
  placePlayer(spawn || h.spawn, Math.PI);
  persist();
  card('THE HUB', 'NEON ROW', 'the last lit street above the descent', '#05d9e8');
}
function enterLevel(i) {
  game.levelIndex = Math.max(0, Math.min(CAMPAIGN_LEN - 1, i));
  game.deepest = Math.max(game.deepest, game.levelIndex);
  game.level = game.plan[game.levelIndex];
  game.layout = generateLayout(game.level.seed, layoutParams(game.level));
  game.explored = new Uint8Array(game.layout.W * game.layout.H);
  game.mode = 'level';
  rebuildLevel();
  const L = game.layout, T = LV.T;
  const en = L.entrance.tile, ex = L.exit.tile;
  // spawn on the lift, facing into the room
  placePlayer([(en[0] + 0.5) * T, (en[1] + 0.5) * T], 0);
  persist();
  const th = THEME_BY_ID[game.level.theme];
  card(`ACT ${game.level.actName}`, th.name.toUpperCase(), `level ${game.level.inAct + 1} of ${game.level.actLength} · depth ${game.level.depth + 1}`, th.look.neon[0]);
  void ex;
}
function rebuildLevel() {
  const out = buildLevel(game.layout, game.level, grammar, { view: cam.view, cutaway: opts.cutaway, showPath: opts.showPath });
  const L = game.layout, T = LV.T;
  const next = game.level.nextTheme ? THEME_BY_ID[game.level.nextTheme] : null;
  const exitLabel = game.levelIndex + 1 >= CAMPAIGN_LEN ? 'The bottom. (There is nothing deeper yet.)'
    : next ? `Descend into ${next.name}` : `Descend to depth ${game.level.depth + 2}`;
  setWorld({
    kind: 'level', prims: out.prims, lights: out.lights, nav: game.world && game.world.kind === 'level' && game.world.layout === L ? game.world.nav : levelNav(L),
    floorY: LV.BASE, layout: L,
    interact: [
      { x: (L.entrance.tile[0] + 0.5) * T, z: (L.entrance.tile[1] + 0.5) * T, r: 3.2, label: 'Ride the lift back to the hub', act: () => transition(() => enterHub()) },
      { x: (L.exit.tile[0] + 0.5) * T, z: (L.exit.tile[1] + 0.5) * T, r: 4.2, label: exitLabel, act: () => { if (game.levelIndex + 1 < CAMPAIGN_LEN) transition(() => enterLevel(game.levelIndex + 1)); } },
    ],
  });
  game.world.checks = L.checks;
  game.world.stats = { prims: out.prims.length, lights: out.lights.length };
}
function placePlayer(p, yaw) {
  player.x = p[0]; player.z = p[1]; player.yaw = yaw || 0;
  player.path = null; player.speed = 0; player.visible = true;
  cam.target = [p[0], p[1]];
  cam.dist = 32;
}
function persist() {
  save = { seed: game.seed, deepest: game.deepest, where: game.mode === 'level' ? 'level' : 'hub', level: game.levelIndex, t: Date.now() };
  store(SAVE_KEY, save);
}

// ------------------------------------------------------------------ menus / HUD
function showMenu(id) {
  for (const m of $$('.menu')) m.classList.add('hidden');
  if (id) $('#' + id).classList.remove('hidden');
  game.menu = id;
  $('#hud').classList.toggle('hidden', !!id || game.mode === 'title' || game.mode === 'boot');
}
function pushMenu(id) { game.menuStack.push(game.menu); showMenu(id); }
function popMenu() { showMenu(game.menuStack.pop() || null); }
function openTitle() {
  game.mode = 'title';
  player.visible = false;
  $('#btnContinue').disabled = !save;
  $('#saveNote').textContent = save ? `saved: depth ${save.deepest + 1} reached · ${save.where === 'level' ? 'in the depths' : 'in the hub'}` : '';
  game.menuStack = [];
  showMenu('title-menu');
}
function openPause() {
  if (game.mode !== 'hub' && game.mode !== 'level') return;
  $('#btnRecall').classList.toggle('hidden', game.mode !== 'level');
  $('#pauseWhere').textContent = whereText();
  game.menuStack = [];
  showMenu('pause-menu');
}
function openTerminal() {
  const box = $('#termActs');
  box.innerHTML = '';
  const acts = new Map();
  for (const L of game.plan) {
    if (L.index > game.deepest + 0) continue;
    if (!acts.has(L.act)) acts.set(L.act, []);
    acts.get(L.act).push(L);
  }
  for (const [, list] of acts) {
    const th = THEME_BY_ID[list[0].theme];
    const d = document.createElement('div');
    d.className = 'act';
    d.style.borderColor = th.look.neon[0];
    d.innerHTML = `<b style="color:${th.look.neon[0]}">ACT ${list[0].actName} · ${th.name}</b><small>${th.blurb}</small>`;
    const row = document.createElement('div');
    row.className = 'levels';
    for (const L of list) {
      const b = document.createElement('button');
      b.textContent = L.depth + 1;
      b.title = `depth ${L.depth + 1} · level ${L.inAct + 1}/${L.actLength}`;
      b.onclick = () => { showMenu(null); transition(() => enterLevel(L.index)); };
      row.appendChild(b);
    }
    d.appendChild(row);
    box.appendChild(d);
  }
  game.menuStack = [];
  showMenu('terminal');
}
function openDev() {
  const k = game.world && game.world.checks;
  $('#devChecks').textContent = game.mode === 'level' && k
    ? `seed ${game.seed} · level seed ${game.level.seed}\n` +
      `every tile reachable: ${k.reachable === 1 ? 'yes' : 'NO'} (${k.walkable} walkable)\n` +
      `exit reachable: ${k.exitReachable ? 'yes' : 'NO'} · path ${k.pathTiles} tiles\n` +
      `rooms ${k.rooms} · doors ${k.doors} · loops ${k.loops} · vaults ${k.vaults} · rooms without door ${k.roomsWithoutDoor}\n` +
      `prims ${game.world.stats.prims} · lights ${game.world.stats.lights}`
    : `seed ${game.seed} · hub · deepest depth ${game.deepest + 1}`;
  $('#devDepth').value = game.levelIndex + 1;
  pushMenu('dev');
}
function whereText() {
  if (game.mode === 'hub') return 'The hub · Neon Row';
  const th = THEME_BY_ID[game.level.theme];
  return `Act ${game.level.actName} · ${th.name} · depth ${game.level.depth + 1}`;
}
function card(a, n, sub, color) {
  $('#card .act').textContent = a;
  $('#card .name').textContent = n;
  $('#card .name').style.color = color || '#fff';
  $('#card .sub').textContent = sub;
  const el = $('#card');
  el.style.transition = 'none'; el.style.opacity = 1;
  clearTimeout(card._t);
  card._t = setTimeout(() => { el.style.transition = 'opacity 1.4s'; el.style.opacity = 0; }, 2400);
  const loc = $('#loc');
  loc.querySelector('.a').textContent = a;
  loc.querySelector('.n').textContent = n.charAt(0) + n.slice(1).toLowerCase();
  loc.querySelector('.n').style.color = color || '#fff';
}
let busy = false;
function transition(fn) {
  if (busy) return;
  busy = true;
  const f = $('#fade');
  f.style.opacity = 1;
  setTimeout(() => {
    const before = game.menu;
    try { fn(); } catch (e) { console.error(e); }
    if (game.menu === before) showMenu(null); // keep a menu the step itself opened (e.g. the title)
    setTimeout(() => { f.style.opacity = 0; busy = false; }, 80);
  }, 460);
}
function syncOptions() {
  $('#optRes').value = String(opts.resScale);
  $('#optCut').checked = opts.cutaway;
  $('#optPath').checked = opts.showPath;
  $('#optMap').checked = opts.minimap;
  $('#optRain').checked = opts.rain;
  $('#minimap').classList.toggle('hidden', !opts.minimap);
}
function bindMenus() {
  const act = {
    continue: () => { if (!save) return; startGame(save.seed, save.deepest, save.where === 'level' ? save.level : null); },
    new: () => { if (save) pushMenu('confirm-menu'); else act['new-confirm'](); },
    'new-confirm': () => startGame((Math.random() * 1e9) >>> 0, 0, null),
    options: () => { syncOptions(); pushMenu('options-menu'); },
    editor: () => { location.href = './'; },
    back: () => popMenu(),
    resume: () => showMenu(null),
    recall: () => transition(() => enterHub()),
    quit: () => { persist(); transition(() => { enterHubBackdrop(); openTitle(); }); },
    close: () => showMenu(null),
    dev: () => openDev(),
    'dev-go': () => { const d = Math.max(1, Math.min(CAMPAIGN_LEN, +$('#devDepth').value | 0)); transition(() => enterLevel(d - 1)); },
  };
  for (const b of $$('.menu button[data-act]')) b.addEventListener('click', () => act[b.dataset.act] && act[b.dataset.act]());
  $('#optRes').onchange = (e) => { opts.resScale = +e.target.value; store(OPT_KEY, opts); resize(); };
  $('#optCut').onchange = (e) => { opts.cutaway = e.target.checked; store(OPT_KEY, opts); if (game.mode === 'level') rebuildLevel(); };
  $('#optPath').onchange = (e) => { opts.showPath = e.target.checked; store(OPT_KEY, opts); if (game.mode === 'level') rebuildLevel(); };
  $('#optMap').onchange = (e) => { opts.minimap = e.target.checked; store(OPT_KEY, opts); syncOptions(); };
  $('#optRain').onchange = (e) => { opts.rain = e.target.checked; store(OPT_KEY, opts); };
  $('#prompt').addEventListener('click', () => interact());
}
function startGame(seed, deepest, levelIndex) {
  game.seed = seed; game.deepest = deepest;
  game.plan = planCampaign(seed, CAMPAIGN_LEN);
  game.menuStack = [];
  transition(() => { if (levelIndex === null || levelIndex === undefined) enterHub(); else enterLevel(levelIndex); });
}
// the title screen shows the hub behind the menu
function enterHubBackdrop() {
  const h = buildHub(game.seed, grammar);
  setWorld({ kind: 'hub', prims: h.prims, lights: h.lights, nav: h.nav, floorY: 0, interact: [], hub: h });
  game.level = null; game.layout = null;
  player.visible = false;
}

// ------------------------------------------------------------------ input
const keys = new Set();
let mouse = null; // {x, y, down}
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (k === 'escape') {
    if (game.menu && game.menu !== 'title-menu') { if (game.menuStack.length) popMenu(); else showMenu(null); }
    else if (!game.menu) openPause();
    return;
  }
  if (game.menu) return;
  keys.add(k);
  if (k === 'e' || k === 'enter') interact();
  if (k === 'z' || k === '[') rotate(-1);
  if (k === 'c' || k === ']') rotate(1);
  if (k === 'm') { opts.minimap = !opts.minimap; store(OPT_KEY, opts); syncOptions(); }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());
canvas.addEventListener('pointerdown', (e) => {
  if (game.menu || e.button !== 0) return;
  mouse = { x: e.clientX, y: e.clientY, down: true, t: 0 };
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ }
  moveToCursor(true);
});
canvas.addEventListener('pointermove', (e) => { if (mouse) { mouse.x = e.clientX; mouse.y = e.clientY; } });
canvas.addEventListener('pointerup', () => { mouse = null; });
canvas.addEventListener('wheel', (e) => { cam.dist = Math.max(18, Math.min(110, cam.dist * Math.exp(e.deltaY * 0.0012))); e.preventDefault(); }, { passive: false });

function rotate(dir) {
  cam.view = (cam.view + dir + 4) % 4;
  if (game.mode === 'level') rebuildLevel(); // cutaway walls depend on the view
}
function camBasis(yaw, pitch) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const fwd = [Math.sin(yaw) * cp, sp, Math.cos(yaw) * cp];
  const right = [-Math.cos(yaw), 0, Math.sin(yaw)];
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { fwd, right, up };
}
function camPos() {
  const { fwd } = camBasis(cam.yaw, cam.pitch);
  const fy = game.world ? game.world.floorY : 0;
  return [cam.target[0] - fwd[0] * cam.dist, fy + 1 - fwd[1] * cam.dist, cam.target[1] - fwd[2] * cam.dist];
}
// where the cursor ray meets the floor
function cursorFloor(mx, my) {
  const r = canvas.getBoundingClientRect();
  const nx = ((mx - r.left) / r.width) * 2 - 1, ny = -(((my - r.top) / r.height) * 2 - 1);
  const { fwd, right, up } = camBasis(cam.yaw, cam.pitch);
  const tf = Math.tan((cam.fov * Math.PI) / 360), asp = canvas.width / canvas.height;
  const rd = [0, 1, 2].map((i) => fwd[i] + right[i] * nx * tf * asp + up[i] * ny * tf);
  const ro = camPos();
  const fy = game.world.floorY;
  if (rd[1] >= -1e-4) return null;
  const t = (fy - ro[1]) / rd[1];
  return [ro[0] + rd[0] * t, ro[2] + rd[2] * t];
}
function moveToCursor(force) {
  if (!mouse || !game.world || (game.mode !== 'hub' && game.mode !== 'level')) return;
  const p = cursorFloor(mouse.x, mouse.y);
  if (!p) return;
  const last = player.path && player.path[player.path.length - 1];
  if (!force && last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.8) return;
  const path = game.world.nav.path(player.x, player.z, p[0], p[1], PLAYER_R);
  if (path && path.length) player.path = path;
}
function nearestInteract() {
  if (!game.world || !game.world.interact) return null;
  let best = null, bd = 1e9;
  for (const it of game.world.interact) {
    const d = Math.hypot(player.x - it.x, player.z - it.z);
    if (d < it.r && d < bd) { bd = d; best = it; }
  }
  return best;
}
function interact() {
  if (game.menu || busy) return;
  const it = nearestInteract();
  if (it) it.act();
}

// ------------------------------------------------------------------ update
function updatePlayer(dt, now) {
  const nav = game.world.nav;
  let mx = 0, mz = 0;
  const { fwd, right } = camBasis(cam.yaw, cam.pitch);
  const f = [fwd[0], fwd[2]], fl = Math.hypot(f[0], f[1]);
  f[0] /= fl; f[1] /= fl;
  const rt = [right[0], right[2]];
  if (keys.has('w')) { mx += f[0]; mz += f[1]; }
  if (keys.has('s')) { mx -= f[0]; mz -= f[1]; }
  if (keys.has('d')) { mx += rt[0]; mz += rt[1]; }
  if (keys.has('a')) { mx -= rt[0]; mz -= rt[1]; }
  let moved = 0;
  const ox = player.x, oz = player.z;
  if (mx || mz) {
    player.path = null;
    const l = Math.hypot(mx, mz);
    const s = RUN * dt / l;
    [player.x, player.z] = nav.step(player.x, player.z, mx * s, mz * s, PLAYER_R);
    player.yaw = turn(player.yaw, Math.atan2(mx, mz), dt);
  } else {
    if (mouse && now - (mouse.t || 0) > 120) { mouse.t = now; moveToCursor(false); }
    if (player.path && player.path.length) {
      let budget = RUN * dt;
      while (budget > 0 && player.path.length) {
        const [tx, tz] = player.path[0];
        const dx = tx - player.x, dz = tz - player.z, d = Math.hypot(dx, dz);
        if (d < 1e-3) { player.path.shift(); continue; }
        player.yaw = turn(player.yaw, Math.atan2(dx, dz), dt);
        const s = Math.min(budget, d);
        const [nx, nz] = nav.step(player.x, player.z, (dx / d) * s, (dz / d) * s, PLAYER_R);
        if (nx === player.x && nz === player.z) { player.path = null; break; } // stuck: give up
        player.x = nx; player.z = nz;
        budget -= s;
        if (s >= d) player.path.shift();
      }
      if (player.path && !player.path.length) player.path = null;
    }
  }
  moved = Math.hypot(player.x - ox, player.z - oz);
  player.phase += moved * 2.6;
  const target = dt > 0 ? Math.min(1, moved / dt / RUN) : 0;
  player.speed += (target - player.speed) * (1 - Math.exp(-dt * 12));
  // reveal the map around the player
  if (game.mode === 'level') {
    const L = game.layout, T = LV.T;
    const cx = Math.floor(player.x / T), cz = Math.floor(player.z / T);
    for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, z = cz + dz;
      if (x >= 0 && z >= 0 && x < L.W && z < L.H && dx * dx + dz * dz <= 17) game.explored[z * L.W + x] = 1;
    }
  }
}
function turn(a, b, dt) {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * (1 - Math.exp(-dt * 14));
}
function updateCamera(dt, now) {
  let yt = viewYaw(cam.view);
  if (game.mode === 'title') {
    cam.orbit += dt * 0.05;
    yt = cam.orbit;
    cam.target = [0, 4];
    cam.dist += (95 - cam.dist) * (1 - Math.exp(-dt));
    cam.yaw = yt;
    return;
  }
  let d = yt - cam.yaw;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  cam.yaw += d * (1 - Math.exp(-dt * 8));
  const k = 1 - Math.exp(-dt * 6);
  cam.target[0] += (player.x - cam.target[0]) * k;
  cam.target[1] += (player.z - cam.target[1]) * k;
  void now;
}

// ------------------------------------------------------------------ minimap
function drawMinimap() {
  if (!opts.minimap || game.menu || (game.mode !== 'hub' && game.mode !== 'level')) return;
  const c = $('#minimap'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const S = c.width;
  if (game.mode === 'level') {
    const L = game.layout, T = LV.T;
    const sc = S / Math.max(L.W, L.H);
    const th = THEME_BY_ID[game.level.theme].look;
    for (let z = 0; z < L.H; z++) {
      for (let x = 0; x < L.W; x++) {
        const i = z * L.W + x;
        if (L.tile[i] === VOID || !game.explored[i]) continue;
        const r = L.rid[i];
        g.fillStyle = L.blocked[i] ? '#3a4458' : r >= 0 && L.rooms[r].role === 'vault' ? '#6a5a2a' : r >= 0 ? '#2a3444' : '#1c2430';
        g.fillRect(x * sc, z * sc, Math.ceil(sc), Math.ceil(sc));
      }
    }
    if (opts.showPath) { g.fillStyle = th.accent; L.path.forEach(([x, z], i) => { if (i % 2 === 0 && game.explored[z * L.W + x]) g.fillRect((x + 0.5) * sc - 1, (z + 0.5) * sc - 1, 2, 2); }); }
    const mark = (m, col) => { if (game.explored[m.tile[1] * L.W + m.tile[0]]) { g.fillStyle = col; g.beginPath(); g.arc((m.tile[0] + 0.5) * sc, (m.tile[1] + 0.5) * sc, 4, 0, 7); g.fill(); } };
    mark(L.entrance, th.neon[0]);
    mark(L.exit, '#ffffff');
    dot(g, (player.x / T) * sc, (player.z / T) * sc);
  } else {
    const h = game.world.hub;
    const sc = S / (2 * HUB.extent);
    const tx = (x) => (x + HUB.extent) * sc;
    g.fillStyle = '#141a24'; g.fillRect(0, 0, S, S);
    g.fillStyle = '#2a3444';
    for (const l of h.lots) g.fillRect(tx(l.x - l.w / 2), tx(l.z - l.d / 2), l.w * sc, l.d * sc);
    g.fillStyle = '#05d9e8'; g.beginPath(); g.arc(tx(0), tx(0), 6.4 * sc, 0, 7); g.fill();
    dot(g, tx(player.x), tx(player.z));
  }
}
function dot(g, x, y) {
  g.fillStyle = '#ff2a6d'; g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fill();
  g.strokeStyle = '#fff'; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(player.yaw) * 9, y + Math.cos(player.yaw) * 9); g.stroke();
}

// ------------------------------------------------------------------ frame
function resize() {
  canvas.width = Math.max(64, Math.floor(canvas.clientWidth * opts.resScale));
  canvas.height = Math.max(64, Math.floor(canvas.clientHeight * opts.resScale));
}
window.addEventListener('resize', resize);
const U = new Float32Array(UNIFORM_VEC4S * 4);
let last = performance.now(), fpsAcc = 0, fpsN = 0;
const t0 = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { $('#fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps`; fpsAcc = 0; fpsN = 0; }
  if (!game.world) { requestAnimationFrame(frame); return; }
  const playing = (game.mode === 'hub' || game.mode === 'level') && !game.menu && !busy;
  if (playing) updatePlayer(dt, now);
  updateCamera(dt, now);
  drawMinimap();
  // interaction prompt
  const it = playing ? nearestInteract() : null;
  const pr = $('#prompt');
  if (it) { pr.innerHTML = `<kbd>E</kbd>${it.label}`; pr.classList.remove('hidden'); } else pr.classList.add('hidden');

  const { fwd, right, up } = camBasis(cam.yaw, cam.pitch);
  const pos = camPos();
  const g = game.world.grid.grid;
  const isLevel = game.world.kind === 'level';
  const look = isLevel ? THEME_BY_ID[game.level.theme].look : null;
  const P = HUB.block + HUB.street;
  const dest = player.path && player.path.length ? player.path[player.path.length - 1] : null;
  const fy = game.world.floorY;
  // stand on the entrance lift's platform
  let py = fy;
  if (isLevel) { const en = game.layout.entrance.tile; if (Math.hypot(player.x - (en[0] + 0.5) * LV.T, player.z - (en[1] + 0.5) * LV.T) < 2.3) py += 0.22; }
  U.set([
    pos[0], pos[1], pos[2], (now - t0) / 1000,
    fwd[0], fwd[1], fwd[2], Math.tan((cam.fov * Math.PI) / 360),
    right[0], right[1], right[2], canvas.width / canvas.height,
    up[0], up[1], up[2], 0,
    g.minX, g.minZ, g.cs, g.maxY,
    g.nx, g.nz, -1, 1,
    canvas.width, canvas.height, isLevel ? look.fog * 0.35 : 0.0022, isLevel ? look.glow : 0.035,
    isLevel ? -1 : P, HUB.street, HUB.sidewalk, isLevel ? 1 : 0.8,
    0, 0, 0, 0,
    1, 0, 0, 1,
    isLevel ? look.exposure : 1.3, 200, !isLevel && opts.rain && game.mode !== 'boot' ? 1 : 0, 0,
    dest ? dest[0] - 0.35 : 0, fy + 0.02, dest ? dest[1] - 0.35 : 0, dest ? 1 : 0,
    dest ? dest[0] + 0.35 : 0, fy + 0.08, dest ? dest[1] + 0.35 : 0, 0,
    0, 0, 0, 0,
    player.x, py, player.z, player.visible ? 1 : 0,
    player.yaw, player.phase, player.speed, 1,
  ]);
  renderer.render(U, null);
  requestAnimationFrame(frame);
}

async function main() {
  try { renderer = await createRenderer(canvas); } catch (e) {
    $('#fatal').style.display = 'block'; $('#fatal').textContent = 'SHAPE//DESCENT needs WebGPU (Chrome, Edge or Safari).\n\n' + e.message; console.error(e); return;
  }
  await loadCityGrammar();
  bindMenus();
  syncOptions();
  resize();
  game.seed = save ? save.seed : 1337;
  game.plan = planCampaign(game.seed, CAMPAIGN_LEN);
  enterHubBackdrop();
  openTitle();
  requestAnimationFrame(frame);
}
main();

window.descent = { game, player, cam, opts, enterLevel, enterHub, startGame, interact, openPause, rotate };
