// SHAPE//DESCENT: a campaign of generated levels, rendered with the SDF raymarcher.
import { Grammar } from '../grammar.js';
import { buildGrid } from '../accel.js';
import { createRenderer, UNIFORM_VEC4S } from '../renderer.js';
import { generateLayout, VOID } from './layout.js';
import { planCampaign, layoutParams, THEME_BY_ID } from './themes.js';
import { installLevelRules, LV } from './rules.js';
import { buildLevel, viewYaw } from './build.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#gpu');
const params = new URLSearchParams(location.search);
const CAMPAIGN_LEN = 60;

const state = {
  seed: +(params.get('seed') || 1337),
  index: +(params.get('level') || 0),
  view: 0, cutaway: true, showPath: false,
  resScale: 0.75,
};
const cam = { target: [0, 0], dist: 70, yaw: viewYaw(0), pitch: -0.95, fov: 38 };
let plan = planCampaign(state.seed, CAMPAIGN_LEN);
let layout = null, level = null, grid = null, renderer = null;
const grammar = new Grammar();
installLevelRules(grammar);

// ------------------------------------------------------------------ level
function loadLevel(i, keepCamera) {
  state.index = Math.max(0, Math.min(CAMPAIGN_LEN - 1, i));
  level = plan[state.index];
  layout = generateLayout(level.seed, layoutParams(level));
  rebuild();
  if (!keepCamera) jumpTo(layout.entrance);
  history.replaceState(null, '', `?seed=${state.seed}&level=${state.index}`);
  showTitle();
  syncUI();
}
function rebuild() {
  const t = performance.now();
  const out = buildLevel(layout, level, grammar, { view: state.view, cutaway: state.cutaway, showPath: state.showPath });
  grid = buildGrid(out.prims, out.lights, 4);
  renderer.setScene(grid);
  const ms = performance.now() - t;
  const k = layout.checks;
  const ok = (b) => (b ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>');
  $('#checks').innerHTML =
    `${ok(k.reachable === 1)} every tile reachable (${k.walkable} walkable)\n` +
    `${ok(k.exitReachable)} exit reachable · path ${k.pathTiles} tiles\n` +
    `${ok(!k.roomsWithoutDoor)} every room has a door · ${k.doors} doors\n` +
    `rooms ${k.rooms} · loops ${k.loops} · vaults ${k.vaults}\n` +
    `prims ${out.prims.length} · lights ${out.lights.length} · build ${ms.toFixed(0)}ms` +
    (out.warnings.length ? `\n<span class="bad">${out.warnings.join('\n')}</span>` : '');
  drawMinimap();
}
function jumpTo(m) {
  if (!m) return;
  cam.target = [(m.tile[0] + 0.5) * LV.T, (m.tile[1] + 0.5) * LV.T];
}

// ------------------------------------------------------------------ UI
function showTitle() {
  const T = THEME_BY_ID[level.theme];
  $('#title .act').textContent = `ACT ${level.actName}`;
  $('#title .name').textContent = T.name.toUpperCase();
  $('#title .name').style.color = T.look.neon[0];
  $('#title .sub').textContent = `level ${level.inAct + 1} of ${level.actLength} · depth ${level.depth + 1}`;
  const el = $('#title');
  el.style.transition = 'none'; el.style.opacity = 1;
  setTimeout(() => { el.style.transition = 'opacity 1.2s'; el.style.opacity = 0; }, 2600);
}
function syncUI() {
  const T = THEME_BY_ID[level.theme];
  $('#seed').value = state.seed;
  $('#levelLabel').textContent = `depth ${level.depth + 1} · ${level.inAct + 1}/${level.actLength}`;
  const nx = level.nextTheme ? `<br>exit descends into <span style="color:${THEME_BY_ID[level.nextTheme].look.neon[0]}">${THEME_BY_ID[level.nextTheme].name}</span>` : '';
  $('#themeInfo').innerHTML = `<span style="color:${T.look.neon[0]}">Act ${level.actName} · ${T.name}</span><br>${T.blurb}${nx}`;
  // act strip
  const acts = $('#acts');
  acts.innerHTML = '';
  for (const L of plan) {
    if (L.inAct !== 0) continue;
    const d = document.createElement('div');
    d.style.background = THEME_BY_ID[L.theme].look.neon[0];
    d.style.flex = L.actLength;
    d.title = `Act ${L.actName}: ${THEME_BY_ID[L.theme].name} (${L.actLength} levels)`;
    if (L.act === level.act) d.className = 'cur';
    d.onclick = () => loadLevel(L.index);
    acts.appendChild(d);
  }
  $('#cutaway').classList.toggle('on', state.cutaway);
  $('#pathBtn').classList.toggle('on', state.showPath);
}
function drawMinimap() {
  const c = $('#minimap'), g = c.getContext('2d');
  const W = layout.W, H = layout.H, s = Math.floor(c.width / Math.max(W, H));
  const ox = (c.width - W * s) / 2, oz = (c.height - H * s) / 2;
  c._map = { s, ox, oz };
  const T = THEME_BY_ID[level.theme].look;
  g.fillStyle = '#05070c'; g.fillRect(0, 0, c.width, c.height);
  for (let z = 0; z < H; z++) {
    for (let x = 0; x < W; x++) {
      const t = layout.tile[z * W + x];
      if (t === VOID) continue;
      const r = layout.rid[z * W + x];
      const role = r >= 0 ? layout.rooms[r].role : null;
      g.fillStyle = layout.blocked[z * W + x] ? '#3a4458' : role === 'vault' ? '#6a5a2a' : r >= 0 ? '#2a3444' : '#1c2430';
      g.fillRect(ox + x * s, oz + z * s, s, s);
    }
  }
  g.fillStyle = T.accent;
  layout.path.forEach(([x, z], i) => { if (i % 2 === 0) g.fillRect(ox + x * s + s / 2 - 1, oz + z * s + s / 2 - 1, 2, 2); });
  const mark = (m, col, diamond) => {
    if (!m) return;
    const x = ox + (m.tile[0] + 0.5) * s, z = oz + (m.tile[1] + 0.5) * s;
    g.fillStyle = col; g.beginPath();
    if (diamond) { g.moveTo(x, z - 6); g.lineTo(x + 6, z); g.lineTo(x, z + 6); g.lineTo(x - 6, z); }
    else g.arc(x, z, 5, 0, Math.PI * 2);
    g.fill();
  };
  mark(layout.entrance, T.neon[0]);
  mark(layout.exit, level.nextTheme ? THEME_BY_ID[level.nextTheme].look.neon[0] : '#ffffff', true);
  c._base = g.getImageData(0, 0, c.width, c.height);
}
function drawMinimapCamera() {
  const c = $('#minimap'), g = c.getContext('2d');
  if (!c._base) return;
  g.putImageData(c._base, 0, 0);
  const { s, ox, oz } = c._map;
  const x = ox + (cam.target[0] / LV.T) * s, z = oz + (cam.target[1] / LV.T) * s;
  // view marker: a dot plus a tick pointing the way the camera looks
  g.strokeStyle = 'rgba(255,255,255,0.85)'; g.fillStyle = '#fff';
  g.beginPath(); g.arc(x, z, 3, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.moveTo(x, z); g.lineTo(x + Math.sin(cam.yaw) * 10, z + Math.cos(cam.yaw) * 10); g.stroke();
}

function bindUI() {
  $('#prev').onclick = () => loadLevel(state.index - 1);
  $('#next').onclick = () => loadLevel(state.index + 1);
  $('#newCampaign').onclick = () => { state.seed = (Math.random() * 1e6) | 0; plan = planCampaign(state.seed, CAMPAIGN_LEN); loadLevel(0); };
  $('#seed').onchange = (e) => { state.seed = +e.target.value | 0; plan = planCampaign(state.seed, CAMPAIGN_LEN); loadLevel(0); };
  $('#rotL').onclick = () => rotate(-1);
  $('#rotR').onclick = () => rotate(1);
  $('#toEntrance').onclick = () => jumpTo(layout.entrance);
  $('#toExit').onclick = () => jumpTo(layout.exit);
  $('#cutaway').onclick = () => { state.cutaway = !state.cutaway; rebuild(); syncUI(); };
  $('#pathBtn').onclick = () => { state.showPath = !state.showPath; rebuild(); syncUI(); };
  $('#minimap').addEventListener('pointerdown', (e) => {
    const c = e.currentTarget, m = c._map;
    const b = c.getBoundingClientRect();
    const px = ((e.clientX - b.left) / b.width) * c.width, pz = ((e.clientY - b.top) / b.height) * c.height;
    cam.target = [((px - m.ox) / m.s) * LV.T, ((pz - m.oz) / m.s) * LV.T];
  });
}
function rotate(dir) {
  state.view = (state.view + dir + 4) % 4;
  rebuild(); // cutaway walls depend on which way the camera faces
}

// ------------------------------------------------------------------ camera / input
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  keys.add(k);
  if (k === 'q') rotate(-1);
  if (k === 'e') rotate(1);
  if (k === 'n') loadLevel(state.index + 1);
  if (k === 'b') loadLevel(state.index - 1);
  if (k === ' ') { jumpTo(layout.entrance); e.preventDefault(); }
  if (k === 'x') jumpTo(layout.exit);
  if (k === 'h') document.body.classList.toggle('noui');
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
let drag = null;
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ } });
canvas.addEventListener('pointerup', () => { drag = null; });
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag = { x: e.clientX, y: e.clientY };
  const k = cam.dist / canvas.clientHeight * 1.3;
  pan(-dx * k, dy * k / Math.abs(Math.sin(cam.pitch)));
});
canvas.addEventListener('wheel', (e) => { cam.dist = Math.max(18, Math.min(220, cam.dist * Math.exp(e.deltaY * 0.0012))); e.preventDefault(); }, { passive: false });
function pan(right, fwd) {
  const y = cam.yaw;
  cam.target[0] += -Math.cos(y) * right + Math.sin(y) * fwd;
  cam.target[1] += Math.sin(y) * right + Math.cos(y) * fwd;
}
function updateCamera(dt) {
  const sp = cam.dist * 0.9 * dt;
  if (keys.has('w')) pan(0, sp);
  if (keys.has('s')) pan(0, -sp);
  if (keys.has('a')) pan(-sp, 0);
  if (keys.has('d')) pan(sp, 0);
  // ease the yaw toward the current quarter-turn
  let target = viewYaw(state.view), d = target - cam.yaw;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  cam.yaw += d * (1 - Math.exp(-dt * 8));
  const lim = [layout.W * LV.T, layout.H * LV.T];
  cam.target[0] = Math.max(0, Math.min(lim[0], cam.target[0]));
  cam.target[1] = Math.max(0, Math.min(lim[1], cam.target[1]));
}
function camBasis() {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fwd = [Math.sin(cam.yaw) * cp, sp, Math.cos(cam.yaw) * cp];
  const right = [-Math.cos(cam.yaw), 0, Math.sin(cam.yaw)];
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { fwd, right, up };
}

// ------------------------------------------------------------------ frame
function resize() {
  canvas.width = Math.max(64, Math.floor(canvas.clientWidth * state.resScale));
  canvas.height = Math.max(64, Math.floor(canvas.clientHeight * state.resScale));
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
  updateCamera(dt);
  drawMinimapCamera();
  const { fwd, right, up } = camBasis();
  const tgt = [cam.target[0], LV.BASE, cam.target[1]];
  const pos = [tgt[0] - fwd[0] * cam.dist, tgt[1] - fwd[1] * cam.dist, tgt[2] - fwd[2] * cam.dist];
  const look = THEME_BY_ID[level.theme].look;
  const g = grid.grid;
  U.set([
    pos[0], pos[1], pos[2], (now - t0) / 1000,
    fwd[0], fwd[1], fwd[2], Math.tan((cam.fov * Math.PI) / 360),
    right[0], right[1], right[2], canvas.width / canvas.height,
    up[0], up[1], up[2], 0,
    g.minX, g.minZ, g.cs, g.maxY,
    g.nx, g.nz, -1, 1,
    canvas.width, canvas.height, look.fog * 0.35, look.glow,
    -1, 0, 0, 1, // level mode: the ground is the abyss
    0, 0, 0, 0,
    1, 0, 0, 1,
    look.exposure, 200, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ]);
  renderer.render(U, null);
  requestAnimationFrame(frame);
}

async function main() {
  try { renderer = await createRenderer(canvas); } catch (e) {
    $('#fatal').style.display = 'block'; $('#fatal').textContent = e.message; console.error(e); return;
  }
  bindUI();
  resize();
  loadLevel(state.index);
  cam.yaw = viewYaw(state.view);
  requestAnimationFrame(frame);
}
main();

window.levels = { state, cam, get layout() { return layout; }, get level() { return level; }, plan: () => plan, loadLevel, rotate, jumpTo };
