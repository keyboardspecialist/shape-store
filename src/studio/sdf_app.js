// SHAPE//FORGE — Interactive WebGPU SDF Character, Item & Animation Editor
import {
  SHAPES, OPS, OP_LABELS, SCOPES, SCOPE_LABELS, SLOTS, STANDARD_BONES, BONE_MIRROR_MAP,
  eulerToQuat, quatMul, quatRot, solveTwoBoneIK,
  getRigBones, sampleClipPose, evaluateSkeleton, packRigPrimitives,
  exportRigToWGSL, createStarterRigs,
} from '../sdf/rig.js';
import { createSDFViewport } from './sdf_viewport.js';

const $ = (id) => document.getElementById(id);

const CLASS_TINTS = [
  [1.0, 0.22, 0.48],  // Ronin
  [0.02, 0.85, 0.91], // Netrunner
  [1.0, 0.72, 0.14],  // Gunslinger
  [0.22, 1.0, 0.56],  // NetSec
];
const RARITY_TINTS = [
  [0.65, 0.72, 0.80], // Common
  [0.22, 0.95, 0.48], // Uncommon
  [0.12, 0.65, 1.0],  // Rare
  [0.75, 0.28, 1.0],  // Epic
  [1.0, 0.68, 0.12],  // Legendary
  [1.0, 0.18, 0.45],  // Mythic
];

const state = {
  rigs: [],
  curRig: null,
  catFilter: 'all',
  mode: 'sculpt',        // 'sculpt' | 'animate'
  selPrim: 0,
  selBone: 2,            // torso
  gizmo: 'move',         // 'move' | 'rot' | 'scale'
  showBones: true,
  showGrid: true,
  spin: false,
  lighting: 0,
  tintMode: 'class',
  previewWepId: '',
  // Animation playback
  clipName: 'idle',
  animTime: 0,
  playing: false,
  loop: true,
  speed: 1.0,
  manualPose: {},        // live edits before/after stamping keyframe
  sfxList: [],
  // Undo / Redo stacks
  undo: [],
  redo: [],
};

let vp = null;
let gpuCanvas, overlayCanvas, octx;
const packBuf = new Float32Array(256 * 16);
let lastBonesWorld = [];
let lastPrimWorld = [];
let toastTimer = 0;

// ---- Toast helper ----
function toast(msg, cls = '') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast show ${cls}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 2400);
}

// ---- Undo / Redo ----
function pushUndo() {
  if (!state.curRig) return;
  state.undo.push(JSON.stringify(state.curRig));
  if (state.undo.length > 50) state.undo.shift();
  state.redo.length = 0;
  updateUndoBtns();
}
function doUndo() {
  if (!state.undo.length || !state.curRig) return;
  state.redo.push(JSON.stringify(state.curRig));
  const snap = JSON.parse(state.undo.pop());
  replaceCurrentRig(snap);
  updateUndoBtns();
  toast('Undo');
}
function doRedo() {
  if (!state.redo.length || !state.curRig) return;
  state.undo.push(JSON.stringify(state.curRig));
  const snap = JSON.parse(state.redo.pop());
  replaceCurrentRig(snap);
  updateUndoBtns();
  toast('Redo');
}
function updateUndoBtns() {
  $('btnUndo').disabled = state.undo.length === 0;
  $('btnRedo').disabled = state.redo.length === 0;
}
function replaceCurrentRig(rig) {
  const idx = state.rigs.findIndex((r) => r.id === rig.id);
  if (idx >= 0) state.rigs[idx] = rig;
  state.curRig = rig;
  state.selPrim = Math.min(state.selPrim, Math.max(0, (rig.prims?.length || 1) - 1));
  renderAllUI();
}

// ---- RGB <-> Hex ----
function rgbToHex(c = [0.2, 0.2, 0.2]) {
  const f = (v) => Math.max(0, Math.min(255, Math.round((v || 0) * 255))).toString(16).padStart(2, '0');
  return '#' + f(c[0]) + f(c[1]) + f(c[2]);
}
function hexToRgb(hex) {
  const h = String(hex || '#333333').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ---- Audio preview for Animation SFX Event Markers ----
const sfxAudioCache = new Map();
function playSfxId(id) {
  if (!id) return;
  const url = `assets/sfx/${id}.wav`;
  try {
    const a = new Audio(url);
    a.volume = 0.75;
    a.play().catch(() => {});
  } catch (_) {}
}

// ---- Server API ----
async function loadRigsFromServer() {
  try {
    const r = await fetch('/api/rigs', { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      if (data.rigs && data.rigs.length) {
        state.rigs = data.rigs;
      }
    }
  } catch (_) {}
  if (!state.rigs.length) {
    state.rigs = createStarterRigs();
  }
  try {
    const r = await fetch('/api/assets', { cache: 'no-store' });
    if (r.ok) {
      const d = await r.json();
      state.sfxList = (d.items || []).filter((x) => x.type === 'sfx').map((x) => x.id);
    }
  } catch (_) {}

  populatePreviewWeapons();
  selectRig(state.rigs[0]);
}

async function saveCurrentRig() {
  if (!state.curRig) return;
  try {
    const r = await fetch('/api/rigs/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state.curRig),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || 'Save failed');
    renderRigList();
    toast(state.curRig.overrideGame ? `Saved ${state.curRig.name} — LIVE in Descent!` : `Saved ${state.curRig.name}`, 'ok');
  } catch (e) {
    toast('Save failed: ' + e.message, 'err');
  }
}

function populatePreviewWeapons() {
  const sel = $('selPreviewWep');
  sel.innerHTML = '<option value="">No Preview Weapon</option>';
  for (const r of state.rigs) {
    if (r.category === 'weapon') {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = 'Equip: ' + (r.name || r.id);
      sel.appendChild(opt);
    }
  }
}

function selectRig(rig) {
  state.curRig = rig;
  state.selPrim = rig.prims?.length ? 0 : -1;
  state.selBone = Math.min(2, (getRigBones(rig).length || 1) - 1);
  state.undo.length = 0;
  state.redo.length = 0;
  updateUndoBtns();

  const clipNames = Object.keys(rig.clips || {});
  state.clipName = clipNames.includes('idle') ? 'idle' : (clipNames[0] || 'idle');
  if (!rig.clips) rig.clips = { idle: { dur: 1.5, loop: true, keys: [], events: [] } };
  state.animTime = 0;
  state.manualPose = sampleClipPose(rig, state.clipName, 0);

  // Frame camera nicely for weapons vs characters
  if (vp) {
    if (rig.category === 'weapon') {
      vp.cam.target = [0, 0.05, 0.28];
      vp.cam.dist = 1.65;
      vp.cam.yaw = 0.85;
      vp.cam.pitch = 0.25;
    } else {
      vp.cam.target = [0, 1.04, 0];
      vp.cam.dist = 3.65;
      vp.cam.yaw = 0.45;
      vp.cam.pitch = 0.20;
    }
  }
  renderAllUI();
}

// ---- UI Rendering ----
function renderAllUI() {
  updateLiveButton();
  renderRigList();
  renderOutliner();
  renderClipBar();
  renderTimeline();
  renderInspector();
}

function updateLiveButton() {
  const on = !!state.curRig?.overrideGame;
  const btn = $('btnLiveOverride');
  btn.classList.toggle('on', on);
  $('liveLabel').textContent = on ? 'Live in Descent: ON' : 'Live in Descent: OFF';
}

function renderRigList() {
  const list = $('rigList');
  const filtered = state.rigs.filter((r) => state.catFilter === 'all' || r.category === state.catFilter);
  $('rigCount').textContent = String(filtered.length);
  list.innerHTML = '';
  for (const r of filtered) {
    const row = document.createElement('div');
    row.className = 'rig-row' + (state.curRig && state.curRig.id === r.id ? ' active' : '');
    const slotLabel = r.category === 'class' ? `Class ${r.targetSlot}`
      : r.category === 'weapon' ? `Wep #${r.targetSlot}`
      : `Enemy #${r.targetSlot}`;
    row.innerHTML = `
      <div style="min-width:0;">
        <div class="rig-name">${r.name || r.id}</div>
        <div class="rig-sub">${slotLabel} · ${(r.prims || []).length} prims</div>
      </div>
      <span class="badge ${r.overrideGame ? 'live' : ''}">${r.overrideGame ? 'LIVE' : r.category}</span>
    `;
    row.onclick = () => selectRig(r);
    list.appendChild(row);
  }
}

function renderOutliner() {
  const el = $('outliner');
  el.innerHTML = '';
  if (!state.curRig) return;

  if (state.mode === 'animate') {
    const bones = getRigBones(state.curRig);
    $('outlinerTitle').innerHTML = `Skeleton Bones (<span>${bones.length}</span>)`;
    $('addShapeBar').style.display = 'none';
    bones.forEach((b, i) => {
      const depth = getBoneDepth(bones, i);
      const row = document.createElement('div');
      row.className = 'prim-row' + (state.selBone === i ? ' active' : '');
      const hasPose = !!state.manualPose?.[b.id];
      row.innerHTML = `
        <div style="padding-left:${depth * 10}px;min-width:0;">
          <div class="prim-title">${depth ? '└ ' : ''}${b.name}</div>
          <div class="prim-meta"><span>${b.id}</span>${hasPose ? '<span style="color:var(--gold)">posed</span>' : ''}</div>
        </div>
        <span class="badge">#${i}</span>
      `;
      row.onclick = () => { state.selBone = i; renderOutliner(); renderInspector(); };
      el.appendChild(row);
    });
    return;
  }

  const prims = state.curRig.prims || [];
  const bones = getRigBones(state.curRig);
  $('outlinerTitle').innerHTML = `Primitives (<span id="primCount">${prims.length}</span>)`;
  $('addShapeBar').style.display = 'flex';
  const opBadge = (op) => {
    if (op === 'subtract') return '<span style="color:#ff5c7a;font-weight:700;">−SUB</span>';
    if (op === 'smoothSub') return '<span style="color:#ff5c7a;font-weight:700;">−sSUB</span>';
    if (op === 'intersect') return '<span style="color:#ffd02a;font-weight:700;">∩INT</span>';
    if (op === 'smoothInt') return '<span style="color:#ffd02a;font-weight:700;">∩sINT</span>';
    if (op === 'smooth') return '<span style="color:#05d9e8;">~SM</span>';
    return '';
  };
  prims.forEach((p, i) => {
    const row = document.createElement('div');
    const isCutter = p.op && p.op !== 'union' && p.op !== 'smooth';
    const isScoped = p.scope === 'prev' || p.scope === 'bone';
    row.className = 'prim-row' + (state.selPrim === i ? ' active' : '') + (p.hidden ? ' hidden-item' : '');
    const bName = bones[p.bone | 0]?.name || 'Root';
    const tags = [p.shape, bName];
    if (p.mirrorX) tags.push('⇄X');
    if (p.emit > 0.01) tags.push('✦glow');
    const ob = opBadge(p.op);
    const scTag = (p.op && p.op !== 'union' && isScoped) ? `<span style="color:var(--violet);">[${p.scope}]</span>` : '';
    row.innerHTML = `
      <div style="min-width:0;${isCutter && p.scope === 'prev' ? 'padding-left:10px;border-left:2px solid rgba(255,42,109,0.5);' : ''}">
        <div class="prim-title">${p.name || p.id || ('Prim ' + i)}</div>
        <div class="prim-meta">${ob}${scTag}${tags.map((t) => `<span>${t}</span>`).join('')}</div>
      </div>
      <div style="display:flex;gap:0px;">
        <button class="icon-btn" data-act="up" title="Move Up (Alt+↑)" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" data-act="dn" title="Move Down (Alt+↓)" ${i === prims.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-btn" data-act="hide" title="Hide/Show">${p.hidden ? '◌' : '◉'}</button>
        <button class="icon-btn" data-act="del" title="Delete">✕</button>
      </div>
    `;
    row.onclick = (e) => {
      const act = e.target?.dataset?.act;
      if (act === 'up' && i > 0) {
        pushUndo();
        [prims[i - 1], prims[i]] = [prims[i], prims[i - 1]];
        if (state.selPrim === i) state.selPrim = i - 1;
        else if (state.selPrim === i - 1) state.selPrim = i;
        renderOutliner(); renderInspector(); return;
      }
      if (act === 'dn' && i < prims.length - 1) {
        pushUndo();
        [prims[i + 1], prims[i]] = [prims[i], prims[i + 1]];
        if (state.selPrim === i) state.selPrim = i + 1;
        else if (state.selPrim === i + 1) state.selPrim = i;
        renderOutliner(); renderInspector(); return;
      }
      if (act === 'hide') {
        pushUndo(); p.hidden = !p.hidden; renderOutliner(); return;
      }
      if (act === 'del') {
        pushUndo(); prims.splice(i, 1);
        state.selPrim = Math.min(state.selPrim, prims.length - 1);
        renderOutliner(); renderInspector(); return;
      }
      state.selPrim = i;
      renderOutliner();
      renderInspector();
    };
    el.appendChild(row);
  });
}

function getBoneDepth(bones, i) {
  let d = 0, cur = bones[i];
  while (cur && cur.parent >= 0 && d < 8) { cur = bones[cur.parent]; d++; }
  return d;
}

// ---- Inspector ----
function makeSlider(label, axisCls, val, min, max, step, onInput, onCommit) {
  const row = document.createElement('div');
  row.className = 'slider-row';
  row.innerHTML = `<span class="ax ${axisCls}">${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}"><input type="number" step="${step}" value="${Number(val).toFixed(step >= 1 ? 0 : 3)}">`;
  const rng = row.children[1];
  const num = row.children[2];
  let pushed = false;
  rng.oninput = () => {
    if (!pushed && onCommit) { onCommit(); pushed = true; }
    const v = parseFloat(rng.value);
    num.value = step >= 1 ? v.toFixed(0) : v.toFixed(3);
    onInput(v);
  };
  rng.onchange = () => { pushed = false; };
  num.onchange = () => {
    if (onCommit) onCommit();
    const v = parseFloat(num.value) || 0;
    rng.value = Math.max(min, Math.min(max, v));
    onInput(v);
  };
  return row;
}

function renderInspector() {
  const body = $('inspBody');
  body.innerHTML = '';
  if (!state.curRig) return;

  if (state.mode === 'animate') {
    renderBoneInspector(body);
    return;
  }

  const prim = state.curRig.prims?.[state.selPrim];
  $('inspHeader').textContent = 'Primitive Inspector';
  $('inspSub').textContent = prim ? `#${state.selPrim} · ${prim.shape}` : 'None selected';

  // Rig metadata card (always visible at top or when no prim selected)
  const rigCard = document.createElement('div');
  rigCard.className = 'card';
  rigCard.innerHTML = `
    <div class="card-title"><span>Rig Settings</span><span style="color:var(--dim);">${state.curRig.id}</span></div>
    <div class="row2">
      <label class="fld">Name<input id="rigNameInp" type="text" value="${state.curRig.name || ''}" /></label>
      <label class="fld">Target Slot #<input id="rigSlotInp" type="number" min="0" max="15" value="${state.curRig.targetSlot | 0}" /></label>
    </div>
  `;
  rigCard.querySelector('#rigNameInp').onchange = (e) => { pushUndo(); state.curRig.name = e.target.value; renderRigList(); };
  rigCard.querySelector('#rigSlotInp').onchange = (e) => { pushUndo(); state.curRig.targetSlot = parseInt(e.target.value, 10) || 0; renderRigList(); };
  body.appendChild(rigCard);

  if (!prim) return;
  const bones = getRigBones(state.curRig);

  // Shape + CSG card
  const c1 = document.createElement('div');
  c1.className = 'card';
  c1.innerHTML = `
    <div class="card-title"><span>Geometry &amp; CSG</span></div>
    <div class="row2">
      <label class="fld">Part Name<input id="pName" type="text" value="${prim.name || ''}" /></label>
      <label class="fld">Attach Bone<select id="pBone">${bones.map((b, i) => `<option value="${i}" ${i === (prim.bone | 0) ? 'selected' : ''}>${b.name}</option>`).join('')}</select></label>
    </div>
    <div class="row2">
      <label class="fld">Shape<select id="pShape">${SHAPES.map((s) => `<option value="${s}" ${s === prim.shape ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="fld">CSG Op<select id="pOp">${OPS.map((o) => `<option value="${o}" ${o === (prim.op || 'union') ? 'selected' : ''}>${OP_LABELS[o] || o}</option>`).join('')}</select></label>
    </div>
    <div class="row2">
      <label class="fld">Boolean Scope<select id="pScope">${SCOPES.map((sc) => `<option value="${sc}" ${sc === (prim.scope || 'all') ? 'selected' : ''}>${SCOPE_LABELS[sc]}</option>`).join('')}</select></label>
      <label class="fld">Smooth K<input id="pSmooth" type="number" step="0.005" min="0.001" max="0.4" value="${(prim.smoothK ?? 0.04).toFixed(3)}" /></label>
    </div>
    <label class="chk-row"><input id="pMirror" type="checkbox" ${prim.mirrorX ? 'checked' : ''}/> Mirror across X</label>
  `;
  c1.querySelector('#pName').onchange = (e) => { pushUndo(); prim.name = e.target.value; renderOutliner(); };
  c1.querySelector('#pBone').onchange = (e) => { pushUndo(); prim.bone = parseInt(e.target.value, 10) || 0; renderOutliner(); };
  c1.querySelector('#pShape').onchange = (e) => { pushUndo(); prim.shape = e.target.value; renderOutliner(); $('inspSub').textContent = `#${state.selPrim} · ${prim.shape}`; };
  c1.querySelector('#pOp').onchange = (e) => {
    pushUndo();
    const prevOp = prim.op || 'union';
    prim.op = e.target.value;
    if ((prevOp === 'union' || prevOp === 'smooth') && prim.op !== 'union' && prim.op !== 'smooth' && !prim.scope) {
      prim.scope = 'prev';
    }
    renderOutliner(); renderInspector();
  };
  c1.querySelector('#pScope').onchange = (e) => { pushUndo(); prim.scope = e.target.value; renderOutliner(); };
  c1.querySelector('#pMirror').onchange = (e) => { pushUndo(); prim.mirrorX = e.target.checked; renderOutliner(); };
  c1.querySelector('#pSmooth').onchange = (e) => { pushUndo(); prim.smoothK = Math.max(0.001, parseFloat(e.target.value) || 0.04); };
  body.appendChild(c1);

  // Transform card (Position, Rotation, Size, Round)
  const c2 = document.createElement('div');
  c2.className = 'card';
  c2.innerHTML = `<div class="card-title"><span>Local Position (m)</span></div>`;
  const pos = prim.pos || (prim.pos = [0, 0, 0]);
  c2.appendChild(makeSlider('X', 'ax-x', pos[0], -1.2, 1.2, 0.005, (v) => { pos[0] = v; }, pushUndo));
  c2.appendChild(makeSlider('Y', 'ax-y', pos[1], -1.2, 1.2, 0.005, (v) => { pos[1] = v; }, pushUndo));
  c2.appendChild(makeSlider('Z', 'ax-z', pos[2], -1.2, 1.2, 0.005, (v) => { pos[2] = v; }, pushUndo));

  const rotTitle = document.createElement('div');
  rotTitle.className = 'card-title'; rotTitle.style.marginTop = '4px';
  rotTitle.innerHTML = `<span>Rotation (deg)</span>`;
  c2.appendChild(rotTitle);
  const rot = prim.rot || (prim.rot = [0, 0, 0]);
  c2.appendChild(makeSlider('X', 'ax-x', rot[0], -180, 180, 1, (v) => { rot[0] = v; }, pushUndo));
  c2.appendChild(makeSlider('Y', 'ax-y', rot[1], -180, 180, 1, (v) => { rot[1] = v; }, pushUndo));
  c2.appendChild(makeSlider('Z', 'ax-z', rot[2], -180, 180, 1, (v) => { rot[2] = v; }, pushUndo));

  const szTitle = document.createElement('div');
  szTitle.className = 'card-title'; szTitle.style.marginTop = '4px';
  szTitle.innerHTML = `<span>Size / Radius &amp; Bevel</span>`;
  c2.appendChild(szTitle);
  const sz = prim.size || (prim.size = [0.1, 0.1, 0.1]);
  c2.appendChild(makeSlider('X', 'ax-x', sz[0], 0.005, 0.9, 0.005, (v) => { sz[0] = v; }, pushUndo));
  c2.appendChild(makeSlider('Y', 'ax-y', sz[1], 0.005, 0.9, 0.005, (v) => { sz[1] = v; }, pushUndo));
  c2.appendChild(makeSlider('Z', 'ax-z', sz[2], 0.005, 0.9, 0.005, (v) => { sz[2] = v; }, pushUndo));
  c2.appendChild(makeSlider('R', '', prim.round || 0, 0, 0.18, 0.002, (v) => { prim.round = v; }, pushUndo));
  body.appendChild(c2);

  // Material & Emissive Glow card
  const c3 = document.createElement('div');
  c3.className = 'card';
  c3.innerHTML = `
    <div class="card-title"><span>Material &amp; Neon Glow</span></div>
    <div class="row3">
      <label class="fld">Slot<select id="pSlot">${SLOTS.map((s, i) => `<option value="${i}" ${i === (prim.slot | 0) ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="fld">Albedo<input id="pCol" type="color" value="${rgbToHex(prim.color)}" /></label>
      <label class="fld">Glow Color<input id="pECol" type="color" value="${rgbToHex(prim.emitColor)}" /></label>
    </div>
    <label class="chk-row"><input id="pTint" type="checkbox" ${prim.useClassTint ? 'checked' : ''}/> Auto-tint glow by Class / Rarity</label>
  `;
  c3.querySelector('#pSlot').onchange = (e) => { pushUndo(); prim.slot = parseInt(e.target.value, 10) || 0; };
  c3.querySelector('#pCol').oninput = (e) => { prim.color = hexToRgb(e.target.value); };
  c3.querySelector('#pECol').oninput = (e) => { prim.emitColor = hexToRgb(e.target.value); };
  c3.querySelector('#pTint').onchange = (e) => { pushUndo(); prim.useClassTint = e.target.checked; };
  c3.appendChild(makeSlider('M', '', prim.metal ?? 0.4, 0, 1, 0.02, (v) => { prim.metal = v; }, pushUndo));
  c3.appendChild(makeSlider('Rg', '', prim.rough ?? 0.35, 0.08, 0.95, 0.02, (v) => { prim.rough = v; }, pushUndo));
  c3.appendChild(makeSlider('Em', '', prim.emit ?? 0, 0, 4.5, 0.05, (v) => { prim.emit = v; renderOutliner(); }, pushUndo));
  body.appendChild(c3);
}

function renderBoneInspector(body) {
  const bones = getRigBones(state.curRig);
  const b = bones[state.selBone] || bones[0];
  $('inspHeader').textContent = 'Bone Pose & IK';
  $('inspSub').textContent = b ? `${b.name} (${b.id})` : '';
  if (!b) return;

  const entry = state.manualPose[b.id] || (state.manualPose[b.id] = { pos: [0, 0, 0], rot: [0, 0, 0] });

  const c1 = document.createElement('div');
  c1.className = 'card';
  c1.innerHTML = `
    <div class="card-title"><span>Bone Rotation (deg)</span><button id="btnResetBone" class="btn sm" type="button">Reset</button></div>
  `;
  c1.querySelector('#btnResetBone').onclick = () => {
    entry.pos = [0, 0, 0]; entry.rot = [0, 0, 0];
    renderOutliner(); renderInspector();
  };
  c1.appendChild(makeSlider('X', 'ax-x', entry.rot[0], -160, 160, 1, (v) => { entry.rot[0] = v; }));
  c1.appendChild(makeSlider('Y', 'ax-y', entry.rot[1], -160, 160, 1, (v) => { entry.rot[1] = v; }));
  c1.appendChild(makeSlider('Z', 'ax-z', entry.rot[2], -160, 160, 1, (v) => { entry.rot[2] = v; }));

  const pt = document.createElement('div');
  pt.className = 'card-title'; pt.style.marginTop = '6px';
  pt.innerHTML = '<span>Bone Offset (m)</span>';
  c1.appendChild(pt);
  c1.appendChild(makeSlider('X', 'ax-x', entry.pos[0], -0.5, 0.5, 0.005, (v) => { entry.pos[0] = v; }));
  c1.appendChild(makeSlider('Y', 'ax-y', entry.pos[1], -0.5, 0.5, 0.005, (v) => { entry.pos[1] = v; }));
  c1.appendChild(makeSlider('Z', 'ax-z', entry.pos[2], -0.5, 0.5, 0.005, (v) => { entry.pos[2] = v; }));
  body.appendChild(c1);

  // 2-Bone Analytical IK Helper for limbs!
  const ikChains = {
    handL: ['shoulderL', 'elbowL', 'handL', [0, 0, -1]],
    handR: ['shoulderR', 'elbowR', 'handR', [0, 0, -1]],
    footL: ['hipL', 'kneeL', 'footL', [0, 0, 1]],
    footR: ['hipR', 'kneeR', 'footR', [0, 0, 1]],
  };
  if (ikChains[b.id]) {
    const [rId, mId, eId, pole] = ikChains[b.id];
    const rB = bones.find((x) => x.id === rId);
    const mB = bones.find((x) => x.id === mId);
    const eB = bones.find((x) => x.id === eId);
    const curEnd = lastBonesWorld[state.selBone]?.pos || eB.pos;
    const ikTarget = [...curEnd];

    const cIk = document.createElement('div');
    cIk.className = 'card';
    cIk.innerHTML = `<div class="card-title"><span>2-Bone IK Target (${b.name})</span></div>`;
    const applyIK = () => {
      const world = evaluateSkeleton(state.curRig, state.manualPose);
      const rIdx = bones.findIndex((x) => x.id === rId);
      const rPos = world[rIdx]?.pos || rB.pos;
      const sol = solveTwoBoneIK(rPos, mB.pos, eB.pos, ikTarget, pole);
      // Approximate upper + lower pitch/yaw angles from solved vectors
      const d1 = [sol.midPos[0] - rPos[0], sol.midPos[1] - rPos[1], sol.midPos[2] - rPos[2]];
      const d2 = [sol.endPos[0] - sol.midPos[0], sol.endPos[1] - sol.midPos[1], sol.endPos[2] - sol.midPos[2]];
      const rx1 = Math.atan2(d1[2], -d1[1]) * 180 / Math.PI;
      const rz1 = Math.atan2(d1[0], -d1[1]) * 180 / Math.PI;
      const rx2 = Math.atan2(d2[2], -d2[1]) * 180 / Math.PI - rx1;
      state.manualPose[rId] = { pos: [0, 0, 0], rot: [-rx1, 0, rz1] };
      state.manualPose[mId] = { pos: [0, 0, 0], rot: [-rx2, 0, 0] };
    };
    cIk.appendChild(makeSlider('X', 'ax-x', ikTarget[0], -0.9, 0.9, 0.01, (v) => { ikTarget[0] = v; applyIK(); }));
    cIk.appendChild(makeSlider('Y', 'ax-y', ikTarget[1], 0.0, 2.1, 0.01, (v) => { ikTarget[1] = v; applyIK(); }));
    cIk.appendChild(makeSlider('Z', 'ax-z', ikTarget[2], -0.8, 1.0, 0.01, (v) => { ikTarget[2] = v; applyIK(); }));
    body.appendChild(cIk);
  }

  // Pose actions card
  const c2 = document.createElement('div');
  c2.className = 'card';
  c2.innerHTML = `
    <div class="card-title"><span>Pose Tools</span></div>
    <div class="row2">
      <button id="btnMirrorPose" class="btn" type="button">⇄ Mirror L↔R</button>
      <button id="btnClearPose" class="btn" type="button">Reset T-Pose</button>
    </div>
    <button id="btnStampKey" class="btn gold" type="button">◆ Stamp Keyframe at ${state.animTime.toFixed(2)}s</button>
  `;
  c2.querySelector('#btnMirrorPose').onclick = () => {
    const next = {};
    for (const [k, v] of Object.entries(state.manualPose)) {
      const mk = BONE_MIRROR_MAP[k] || k;
      next[mk] = { pos: [-v.pos[0], v.pos[1], v.pos[2]], rot: [v.rot[0], -v.rot[1], -v.rot[2]] };
    }
    state.manualPose = next;
    renderOutliner(); renderInspector();
    toast('Mirrored pose L ↔ R');
  };
  c2.querySelector('#btnClearPose').onclick = () => {
    state.manualPose = {};
    renderOutliner(); renderInspector();
  };
  c2.querySelector('#btnStampKey').onclick = () => stampKeyframe();
  body.appendChild(c2);
}

// ---- Timeline UI ----
function getCurClip() {
  if (!state.curRig) return null;
  if (!state.curRig.clips) state.curRig.clips = {};
  if (!state.curRig.clips[state.clipName]) {
    state.curRig.clips[state.clipName] = { dur: 1.0, loop: true, keys: [], events: [] };
  }
  return state.curRig.clips[state.clipName];
}

function renderClipBar() {
  const sel = $('selClip');
  sel.innerHTML = '';
  if (!state.curRig) return;
  const clips = state.curRig.clips || { idle: { dur: 1.5, loop: true, keys: [], events: [] } };
  for (const name of Object.keys(clips)) {
    const opt = document.createElement('option');
    opt.value = name; opt.textContent = name;
    if (name === state.clipName) opt.selected = true;
    sel.appendChild(opt);
  }
  const c = getCurClip();
  if (c) {
    $('inpClipDur').value = (c.dur || 1.0).toFixed(2);
    state.loop = c.loop !== false;
    $('btnLoopAnim').classList.toggle('active', state.loop);
  }
}

function renderTimeline() {
  const c = getCurClip();
  if (!c) return;
  const dur = Math.max(0.1, c.dur || 1.0);
  const ruler = $('tlRuler');
  ruler.innerHTML = '';
  for (let i = 0; i <= 5; i++) {
    const sp = document.createElement('span');
    sp.textContent = ((dur * i) / 5).toFixed(2) + 's';
    ruler.appendChild(sp);
  }
  const kWrap = $('tlKeys');
  kWrap.innerHTML = '';
  for (let i = 0; i < (c.keys || []).length; i++) {
    const k = c.keys[i];
    const pct = Math.max(0, Math.min(100, (k.t / dur) * 100));
    const el = document.createElement('div');
    el.className = 'tl-key' + (Math.abs(k.t - state.animTime) < 0.025 ? ' active' : '');
    el.style.left = pct + '%';
    el.title = `Keyframe @ ${k.t.toFixed(2)}s (${Object.keys(k.bones || {}).length} bones)`;
    el.onclick = (e) => {
      e.stopPropagation();
      state.playing = false;
      $('btnPlayAnim').textContent = '▶ Play';
      state.animTime = k.t;
      state.manualPose = structuredClone(k.bones || {});
      renderTimeline();
      renderInspector();
    };
    kWrap.appendChild(el);
  }

  const eWrap = $('tlEvents');
  eWrap.innerHTML = '';
  for (let i = 0; i < (c.events || []).length; i++) {
    const ev = c.events[i];
    const pct = Math.max(2, Math.min(98, (ev.t / dur) * 100));
    const el = document.createElement('div');
    el.className = 'tl-evt';
    el.style.left = pct + '%';
    el.textContent = `♪ ${ev.sfx}`;
    el.title = `Click to audition, Shift+Click to remove`;
    el.onclick = (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        pushUndo(); c.events.splice(i, 1); renderTimeline(); return;
      }
      playSfxId(ev.sfx);
    };
    eWrap.appendChild(el);
  }
  updatePlayheadUI();
}

function updatePlayheadUI() {
  const c = getCurClip();
  const dur = Math.max(0.1, c?.dur || 1.0);
  const pct = Math.max(0, Math.min(100, (state.animTime / dur) * 100));
  $('tlPlayhead').style.left = pct + '%';
  $('tlTimeText').textContent = `Time: ${state.animTime.toFixed(2)}s / ${dur.toFixed(2)}s`;
}

function stampKeyframe() {
  const c = getCurClip();
  if (!c) return;
  pushUndo();
  const t = Math.round(state.animTime * 100) / 100;
  const cleanPose = {};
  for (const [k, v] of Object.entries(state.manualPose)) {
    const isZero = v.pos.every((x) => Math.abs(x) < 1e-4) && v.rot.every((x) => Math.abs(x) < 1e-3);
    if (!isZero) cleanPose[k] = { pos: [...v.pos], rot: [...v.rot] };
  }
  const existing = (c.keys || []).find((k) => Math.abs(k.t - t) < 0.025);
  if (existing) {
    existing.bones = cleanPose;
    toast(`Updated keyframe @ ${t.toFixed(2)}s`, 'ok');
  } else {
    c.keys = c.keys || [];
    c.keys.push({ t, ease: 'smooth', bones: cleanPose });
    c.keys.sort((a, b) => a.t - b.t);
    toast(`Added keyframe @ ${t.toFixed(2)}s`, 'ok');
  }
  renderTimeline();
}

function deleteKeyframeAtPlayhead() {
  const c = getCurClip();
  if (!c || !c.keys?.length) return;
  const idx = c.keys.findIndex((k) => Math.abs(k.t - state.animTime) < 0.03);
  if (idx < 0) { toast('Move playhead onto a diamond keyframe first', 'err'); return; }
  pushUndo();
  c.keys.splice(idx, 1);
  renderTimeline();
  toast('Deleted keyframe');
}

// ---- Add / Duplicate Primitive ----
function addPrimitive(shape, asCutter = false) {
  if (!state.curRig) return;
  pushUndo();
  const isWep = state.curRig.category === 'weapon';
  const defSizes = {
    box: [0.10, 0.10, 0.10],
    sphere: [0.10, 0.10, 0.10],
    capsule: [0.045, 0.16, 0.045],
    cylinder: [0.08, 0.12, 0.08],
    torus: [0.14, 0.024, 0.024],
    cone: [0.10, 0.14, 0.10],
    prism: [0.12, 0.12, 0.08],
  };
  const ref = asCutter ? state.curRig.prims[state.selPrim] : null;
  const pr = {
    id: `${asCutter ? 'cut_' : ''}${shape}_${Date.now() % 10000}`,
    name: asCutter ? `Cut ${shape[0].toUpperCase() + shape.slice(1)}` : shape[0].toUpperCase() + shape.slice(1),
    bone: ref ? (ref.bone | 0) : (isWep ? 0 : Math.min(state.selBone, getRigBones(state.curRig).length - 1)),
    shape,
    op: asCutter ? 'smoothSub' : 'union',
    scope: asCutter ? 'prev' : 'all',
    smoothK: asCutter ? 0.015 : 0.04,
    mirrorX: ref ? !!ref.mirrorX : false,
    pos: ref ? [ref.pos[0], ref.pos[1], ref.pos[2] + (ref.size?.[2] || 0.08) * 0.65] : (isWep ? [0, 0.05, 0.25] : [0, 0.05, 0.12]),
    rot: ref ? [...ref.rot] : [0, 0, 0],
    size: asCutter ? [0.075, 0.055, 0.09] : [...(defSizes[shape] || [0.1, 0.1, 0.1])],
    round: shape === 'box' ? 0.012 : 0,
    slot: ref ? (ref.slot | 0) : (isWep ? 5 : 7),
    color: [0.14, 0.16, 0.20],
    metal: 0.55,
    rough: 0.32,
    emit: 0,
    emitColor: [1.0, 0.22, 0.45],
    useClassTint: false,
  };
  if (asCutter && state.selPrim >= 0) {
    state.curRig.prims.splice(state.selPrim + 1, 0, pr);
    state.selPrim = state.selPrim + 1;
  } else {
    state.curRig.prims.push(pr);
    state.selPrim = state.curRig.prims.length - 1;
  }
  state.mode = 'sculpt';
  syncModeButtons();
  renderAllUI();
  if (asCutter) toast('Added Smooth Subtract cutter (Previous Part Only)');
}

function duplicateSelectedPrim() {
  if (!state.curRig || state.selPrim < 0) return;
  const src = state.curRig.prims[state.selPrim];
  if (!src) return;
  pushUndo();
  const copy = structuredClone(src);
  copy.id = `${copy.shape}_${Date.now() % 10000}`;
  copy.name = (copy.name || 'Part') + ' Copy';
  copy.pos[0] += 0.05;
  state.curRig.prims.splice(state.selPrim + 1, 0, copy);
  state.selPrim++;
  renderOutliner();
  renderInspector();
  toast('Duplicated primitive');
}

// ---- 2D Overlay: Bone Skeleton + Interactive 3D Transform Gizmo ----
const GIZ_AXES = [
  { id: 0, vec: [1, 0, 0], col: '#ff4d6d', lbl: 'X' },
  { id: 1, vec: [0, 1, 0], col: '#39ff8a', lbl: 'Y' },
  { id: 2, vec: [0, 0, 1], col: '#4da6ff', lbl: 'Z' },
];
let gizScreenHandles = []; // [{ axis, x, y, ox, oy, dir2 }]

function getActiveGizmoOrigin() {
  if (!state.curRig) return null;
  if (state.mode === 'animate') {
    return lastBonesWorld[state.selBone]?.pos || null;
  }
  const p = lastPrimWorld[state.selPrim];
  return p || null;
}

function drawOverlay() {
  if (!vp || !octx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = overlayCanvas.clientWidth, h = overlayCanvas.clientHeight;
  if (overlayCanvas.width !== Math.round(w * dpr) || overlayCanvas.height !== Math.round(h * dpr)) {
    overlayCanvas.width = Math.round(w * dpr);
    overlayCanvas.height = Math.round(h * dpr);
  }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, w, h);
  gizScreenHandles = [];

  // 1. Bone skeleton overlay
  if (state.showBones && state.curRig && lastBonesWorld.length) {
    const bones = getRigBones(state.curRig);
    octx.lineWidth = 1.6;
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      if (b.parent >= 0 && lastBonesWorld[b.parent] && lastBonesWorld[i]) {
        const p0 = vp.project(lastBonesWorld[b.parent].pos, w, h);
        const p1 = vp.project(lastBonesWorld[i].pos, w, h);
        if (p0 && p1) {
          octx.strokeStyle = (state.mode === 'animate' && (state.selBone === i || state.selBone === b.parent))
            ? 'rgba(255, 208, 42, 0.88)' : 'rgba(5, 217, 232, 0.45)';
          octx.beginPath(); octx.moveTo(p0.x, p0.y); octx.lineTo(p1.x, p1.y); octx.stroke();
        }
      }
    }
    for (let i = 0; i < bones.length; i++) {
      const pt = vp.project(lastBonesWorld[i].pos, w, h);
      if (!pt) continue;
      const isSel = state.mode === 'animate' && state.selBone === i;
      octx.fillStyle = isSel ? '#ffd02a' : '#05d9e8';
      octx.beginPath(); octx.arc(pt.x, pt.y, isSel ? 5.5 : 3.4, 0, Math.PI * 2); octx.fill();
      if (isSel) {
        octx.strokeStyle = '#05070e'; octx.lineWidth = 1.5; octx.stroke();
      }
    }
  }

  // 2. Interactive 3D Transform Gizmo over selected primitive or bone
  const origin = getActiveGizmoOrigin();
  if (origin) {
    const o2 = vp.project(origin, w, h);
    if (o2) {
      const len = state.curRig?.category === 'weapon' ? 0.24 : 0.34;
      for (const ax of GIZ_AXES) {
        const tip3 = [origin[0] + ax.vec[0] * len, origin[1] + ax.vec[1] * len, origin[2] + ax.vec[2] * len];
        const t2 = vp.project(tip3, w, h);
        if (!t2) continue;
        const dx = t2.x - o2.x, dy = t2.y - o2.y;
        const dl = Math.hypot(dx, dy) || 1;
        octx.strokeStyle = ax.col;
        octx.lineWidth = 2.6;
        octx.beginPath(); octx.moveTo(o2.x, o2.y); octx.lineTo(t2.x, t2.y); octx.stroke();

        octx.fillStyle = ax.col;
        if (state.gizmo === 'scale') {
          octx.fillRect(t2.x - 4.5, t2.y - 4.5, 9, 9);
        } else if (state.gizmo === 'rot') {
          octx.beginPath(); octx.arc(t2.x, t2.y, 6, 0, Math.PI * 2); octx.stroke();
        } else {
          octx.beginPath(); octx.arc(t2.x, t2.y, 5, 0, Math.PI * 2); octx.fill();
        }
        octx.font = '700 10px ui-monospace, monospace';
        octx.fillText(ax.lbl, t2.x + (dx / dl) * 9 - 3, t2.y + (dy / dl) * 9 + 3);
        gizScreenHandles.push({ axis: ax.id, x: t2.x, y: t2.y, ox: o2.x, oy: o2.y, dir2: [dx / dl, dy / dl], pxLen: dl });
      }
      octx.fillStyle = '#fff';
      octx.beginPath(); octx.arc(o2.x, o2.y, 3.5, 0, Math.PI * 2); octx.fill();
    }
  }
}

// ---- Viewport Pointer Interaction (Orbit, Pan, Pick, Gizmo Drag) ----
function bindViewportInput() {
  let dragMode = null; // 'orbit' | 'pan' | 'gizmo'
  let dragAxis = -1;
  let gizDir2 = [1, 0];
  let startX = 0, startY = 0, lastX = 0, lastY = 0;
  let moved = false;

  overlayCanvas.oncontextmenu = (e) => e.preventDefault();

  overlayCanvas.onpointerdown = (e) => {
    const rect = overlayCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    startX = lastX = mx; startY = lastY = my; moved = false;
    overlayCanvas.setPointerCapture(e.pointerId);

    // 1. Check Gizmo handle hit first
    if (e.button === 0 && !e.shiftKey) {
      for (const h of gizScreenHandles) {
        if (Math.hypot(mx - h.x, my - h.y) < 14) {
          dragMode = 'gizmo';
          dragAxis = h.axis;
          gizDir2 = h.dir2;
          pushUndo();
          overlayCanvas.classList.add('dragging');
          return;
        }
      }
    }

    // 2. Orbit or Pan
    dragMode = (e.button === 2 || e.button === 1 || e.shiftKey) ? 'pan' : 'orbit';
    overlayCanvas.classList.add('dragging');
  };

  overlayCanvas.onpointermove = (e) => {
    if (!dragMode || !vp) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const dx = mx - lastX, dy = my - lastY;
    lastX = mx; lastY = my;
    if (Math.hypot(mx - startX, my - startY) > 4) moved = true;

    if (dragMode === 'orbit') {
      vp.cam.yaw -= dx * 0.008;
      vp.cam.pitch = Math.max(-1.25, Math.min(1.45, vp.cam.pitch + dy * 0.008));
    } else if (dragMode === 'pan') {
      const b = vp.getBasis();
      const sc = vp.cam.dist * 0.0018;
      vp.cam.target[0] -= (b.right[0] * dx - b.up[0] * dy) * sc;
      vp.cam.target[1] -= (b.right[1] * dx - b.up[1] * dy) * sc;
      vp.cam.target[2] -= (b.right[2] * dx - b.up[2] * dy) * sc;
    } else if (dragMode === 'gizmo') {
      const proj = dx * gizDir2[0] + dy * gizDir2[1];
      if (state.mode === 'animate') {
        const bones = getRigBones(state.curRig);
        const b = bones[state.selBone];
        if (!b) return;
        const entry = state.manualPose[b.id] || (state.manualPose[b.id] = { pos: [0, 0, 0], rot: [0, 0, 0] });
        if (state.gizmo === 'rot') entry.rot[dragAxis] += proj * 0.75;
        else entry.pos[dragAxis] += proj * 0.003;
      } else {
        const pr = state.curRig?.prims?.[state.selPrim];
        if (!pr) return;
        if (state.gizmo === 'move') pr.pos[dragAxis] = Math.round((pr.pos[dragAxis] + proj * 0.003) * 1000) / 1000;
        else if (state.gizmo === 'rot') pr.rot[dragAxis] = Math.round(pr.rot[dragAxis] + proj * 0.75);
        else if (state.gizmo === 'scale') pr.size[dragAxis] = Math.max(0.005, Math.round((pr.size[dragAxis] + proj * 0.0025) * 1000) / 1000);
      }
    }
  };

  overlayCanvas.onpointerup = async (e) => {
    const wasGizmo = dragMode === 'gizmo';
    dragMode = null;
    overlayCanvas.classList.remove('dragging');
    if (wasGizmo) { renderInspector(); return; }

    // Click without drag -> pick bone (if in animate mode) or GPU raymarch pick SDF primitive!
    if (!moved && e.button === 0 && vp && state.curRig) {
      const rect = overlayCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      if (state.mode === 'animate' && state.showBones) {
        let best = -1, bestD = 18;
        for (let i = 0; i < lastBonesWorld.length; i++) {
          const pt = vp.project(lastBonesWorld[i].pos, rect.width, rect.height);
          if (!pt) continue;
          const d = Math.hypot(mx - pt.x, my - pt.y);
          if (d < bestD) { bestD = d; best = i; }
        }
        if (best >= 0) {
          state.selBone = best;
          renderOutliner(); renderInspector();
          return;
        }
      }
      const ndcX = (mx / rect.width) * 2 - 1;
      const ndcY = 1 - (my / rect.height) * 2;
      const hit = await vp.pick(ndcX, ndcY, getRenderOpts(performance.now() * 0.001));
      if (hit && hit.index >= 0 && hit.index < (state.curRig.prims?.length || 0)) {
        state.selPrim = hit.index;
        if (state.mode !== 'sculpt') { state.mode = 'sculpt'; syncModeButtons(); }
        renderOutliner();
        renderInspector();
      }
    }
  };

  overlayCanvas.onwheel = (e) => {
    e.preventDefault();
    if (!vp) return;
    vp.cam.dist = Math.max(0.65, Math.min(9.0, vp.cam.dist * (1 + e.deltaY * 0.001)));
  };
}

// ---- Render Loop ----
function getRenderOpts(timeSec) {
  let tint = CLASS_TINTS[state.curRig?.targetSlot | 0] || CLASS_TINTS[1];
  let glowScale = 1.0;
  if (state.tintMode !== 'class') {
    const ri = parseInt(state.tintMode, 10) || 0;
    tint = RARITY_TINTS[ri] || RARITY_TINTS[0];
    glowScale = 0.75 + ri * 0.3;
  }
  return {
    time: timeSec,
    selectedIdx: state.mode === 'sculpt' ? state.selPrim : -1,
    lighting: state.lighting,
    showGrid: state.showGrid,
    showFloor: state.curRig?.category !== 'weapon',
    tint,
    glowScale,
  };
}

let lastT = performance.now();
function tick(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  if (vp && state.curRig) {
    // Resize GPU canvas cleanly
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const cw = Math.max(2, Math.round(gpuCanvas.clientWidth * dpr));
    const ch = Math.max(2, Math.round(gpuCanvas.clientHeight * dpr));
    if (gpuCanvas.width !== cw || gpuCanvas.height !== ch) {
      gpuCanvas.width = cw;
      gpuCanvas.height = ch;
    }

    if (state.spin) vp.cam.yaw += dt * 0.65;

    // Advance animation playhead + trigger synced SFX markers!
    const clip = getCurClip();
    const dur = Math.max(0.1, clip?.dur || 1.0);
    if (state.playing && clip) {
      const prevT = state.animTime;
      let nextT = prevT + dt * state.speed;
      if (state.loop) nextT = nextT % dur;
      else if (nextT >= dur) { nextT = dur; state.playing = false; $('btnPlayAnim').textContent = '▶ Play'; }
      // Check SFX markers crossed in (prevT, nextT]
      for (const ev of (clip.events || [])) {
        const crossed = nextT >= prevT
          ? (ev.t > prevT && ev.t <= nextT)
          : (ev.t > prevT || ev.t <= nextT);
        if (crossed) playSfxId(ev.sfx);
      }
      state.animTime = nextT;
      state.manualPose = sampleClipPose(state.curRig, state.clipName, state.animTime);
      updatePlayheadUI();
    }

    const pose = state.playing
      ? sampleClipPose(state.curRig, state.clipName, state.animTime)
      : state.manualPose;

    const res = packRigPrimitives(state.curRig, pose, packBuf, 0, 220);
    lastBonesWorld = res.bones;

    // Record world centers of each primitive for gizmo placement
    lastPrimWorld = [];
    const prims = state.curRig.prims || [];
    for (let i = 0; i < prims.length; i++) {
      const pr = prims[i];
      const bw = res.bones[pr.bone | 0] || { pos: [0, 0, 0], quat: [0, 0, 0, 1] };
      const rPos = quatRot(bw.quat, pr.pos || [0, 0, 0]);
      lastPrimWorld.push([bw.pos[0] + rPos[0], bw.pos[1] + rPos[1], bw.pos[2] + rPos[2]]);
    }

    let totalPrims = res.count;
    let bound = res.bound;

    // Optional live preview weapon attached to Hand R (bone 9)!
    if (state.previewWepId && state.curRig.category !== 'weapon') {
      const wep = state.rigs.find((r) => r.id === state.previewWepId);
      const handBone = res.bones[9];
      if (wep && handBone) {
        // Clone weapon prims shifted into handR world frame
        const wepRig = {
          bones: [{ id: 'root', parent: -1, pos: handBone.pos }],
          prims: (wep.prims || []).map((wp) => ({
            ...wp,
            bone: 0,
            pos: quatRot(handBone.quat, wp.pos || [0, 0, 0]),
          })),
        };
        const wRes = packRigPrimitives(wepRig, {}, packBuf, totalPrims * 16, 256 - totalPrims);
        totalPrims += wRes.count;
        bound = [bound[0], bound[1], bound[2], Math.max(bound[3], 2.2)];
      }
    }

    vp.setPrimitives(packBuf, totalPrims, bound);
    vp.render(getRenderOpts(now * 0.001));
    drawOverlay();
  }
  requestAnimationFrame(tick);
}

// ---- Wire Controls & Hotkeys ----
function syncModeButtons() {
  $('modeSculpt').classList.toggle('active', state.mode === 'sculpt');
  $('modeAnimate').classList.toggle('active', state.mode === 'animate');
}
function syncGizmoButtons() {
  $('gizMove').classList.toggle('active', state.gizmo === 'move');
  $('gizRot').classList.toggle('active', state.gizmo === 'rot');
  $('gizScale').classList.toggle('active', state.gizmo === 'scale');
}

function bindUI() {
  $('modeSculpt').onclick = () => { state.mode = 'sculpt'; syncModeButtons(); renderOutliner(); renderInspector(); };
  $('modeAnimate').onclick = () => { state.mode = 'animate'; syncModeButtons(); renderOutliner(); renderInspector(); };

  $('btnUndo').onclick = doUndo;
  $('btnRedo').onclick = doRedo;
  $('btnSaveRig').onclick = saveCurrentRig;
  $('btnLiveOverride').onclick = () => {
    if (!state.curRig) return;
    pushUndo();
    state.curRig.overrideGame = !state.curRig.overrideGame;
    updateLiveButton();
    renderRigList();
    toast(state.curRig.overrideGame ? 'Override ON — click Save Rig to push live to Descent' : 'Override OFF (reverts to built-in WGSL on Save)');
  };

  $('btnExportWgsl').onclick = () => {
    if (!state.curRig) return;
    $('wgslCode').textContent = exportRigToWGSL(state.curRig);
    $('modalWgsl').classList.add('open');
  };
  $('btnCloseWgsl').onclick = () => $('modalWgsl').classList.remove('open');
  $('btnCopyWgsl').onclick = () => {
    navigator.clipboard?.writeText($('wgslCode').textContent || '');
    toast('Copied WGSL to clipboard', 'ok');
  };

  $('rigFilters').onclick = (e) => {
    const cat = e.target?.dataset?.cat;
    if (!cat) return;
    state.catFilter = cat;
    for (const b of $('rigFilters').querySelectorAll('.pill')) b.classList.toggle('active', b.dataset.cat === cat);
    renderRigList();
  };

  $('addShapeBar').onclick = (e) => {
    const sh = e.target?.dataset?.add;
    const cut = e.target?.dataset?.cut;
    if (sh) addPrimitive(sh, false);
    else if (cut) addPrimitive(cut, true);
  };
  $('btnDupPrim').onclick = duplicateSelectedPrim;

  // Viewport toolbar
  $('gizMove').onclick = () => { state.gizmo = 'move'; syncGizmoButtons(); };
  $('gizRot').onclick = () => { state.gizmo = 'rot'; syncGizmoButtons(); };
  $('gizScale').onclick = () => { state.gizmo = 'scale'; syncGizmoButtons(); };
  $('btnToggleBones').onclick = () => { state.showBones = !state.showBones; $('btnToggleBones').classList.toggle('active', state.showBones); };
  $('btnToggleGrid').onclick = () => { state.showGrid = !state.showGrid; $('btnToggleGrid').classList.toggle('active', state.showGrid); };
  $('btnSpin').onclick = () => { state.spin = !state.spin; $('btnSpin').classList.toggle('active', state.spin); };

  document.querySelectorAll('[data-cam]').forEach((b) => {
    b.onclick = () => {
      if (!vp) return;
      const v = b.dataset.cam;
      if (v === 'front') { vp.cam.yaw = 0; vp.cam.pitch = 0.12; }
      else if (v === 'side') { vp.cam.yaw = Math.PI * 0.5; vp.cam.pitch = 0.12; }
      else if (v === 'back') { vp.cam.yaw = Math.PI; vp.cam.pitch = 0.12; }
      else { vp.cam.yaw = 0.45; vp.cam.pitch = 0.22; }
    };
  });
  $('selLighting').onchange = (e) => { state.lighting = parseInt(e.target.value, 10) || 0; };
  $('selTint').onchange = (e) => { state.tintMode = e.target.value; };
  $('selPreviewWep').onchange = (e) => { state.previewWepId = e.target.value; };

  // Timeline controls
  $('selClip').onchange = (e) => {
    state.clipName = e.target.value;
    state.animTime = 0;
    state.manualPose = sampleClipPose(state.curRig, state.clipName, 0);
    renderClipBar(); renderTimeline(); renderInspector();
  };
  $('btnNewClip').onclick = () => {
    const name = prompt('New clip name (e.g. dash, hit, death, victory):', 'dash');
    if (!name || !state.curRig) return;
    const clean = name.trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    if (!clean) return;
    pushUndo();
    state.curRig.clips[clean] = { dur: 0.6, loop: true, keys: [], events: [] };
    state.clipName = clean;
    state.animTime = 0;
    renderClipBar(); renderTimeline();
    toast(`Created clip "${clean}"`);
  };
  $('btnPlayAnim').onclick = () => {
    state.playing = !state.playing;
    $('btnPlayAnim').textContent = state.playing ? '❚❚ Pause' : '▶ Play';
  };
  $('btnLoopAnim').onclick = () => {
    const c = getCurClip();
    state.loop = !state.loop;
    if (c) c.loop = state.loop;
    $('btnLoopAnim').classList.toggle('active', state.loop);
  };
  $('selSpeed').onchange = (e) => { state.speed = parseFloat(e.target.value) || 1; };
  $('inpClipDur').onchange = (e) => {
    const c = getCurClip();
    if (!c) return;
    pushUndo();
    c.dur = Math.max(0.1, Math.min(10, parseFloat(e.target.value) || 1.0));
    renderTimeline();
  };
  $('btnAddKey').onclick = stampKeyframe;
  $('btnDelKey').onclick = deleteKeyframeAtPlayhead;
  $('btnAddSfx').onclick = () => {
    const c = getCurClip();
    if (!c) return;
    const sample = state.sfxList.length ? state.sfxList.slice(0, 12).join(', ') : 'blade_1, shotgun, crash, frag';
    const id = prompt(`SFX clip ID to trigger @ ${state.animTime.toFixed(2)}s\n(e.g. ${sample}):`, 'blade_1');
    if (!id) return;
    pushUndo();
    c.events = c.events || [];
    c.events.push({ t: Math.round(state.animTime * 100) / 100, sfx: id.trim(), label: id.trim() });
    renderTimeline();
    playSfxId(id.trim());
  };

  // Scrubbing on timeline track
  let scrubbing = false;
  const scrubTo = (e) => {
    const c = getCurClip();
    if (!c) return;
    const rect = $('tlTrack').getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    state.animTime = u * Math.max(0.1, c.dur || 1.0);
    state.manualPose = sampleClipPose(state.curRig, state.clipName, state.animTime);
    updatePlayheadUI();
  };
  $('tlTrack').onpointerdown = (e) => {
    scrubbing = true;
    state.playing = false;
    $('btnPlayAnim').textContent = '▶ Play';
    $('tlTrack').setPointerCapture(e.pointerId);
    scrubTo(e);
  };
  $('tlTrack').onpointermove = (e) => { if (scrubbing) scrubTo(e); };
  $('tlTrack').onpointerup = () => { if (scrubbing) { scrubbing = false; renderInspector(); } };

  // New Rig Modal
  $('btnNewRig').onclick = () => $('modalNew').classList.add('open');
  $('btnCancelNew').onclick = () => $('modalNew').classList.remove('open');
  $('btnConfirmNew').onclick = () => {
    const id = $('newRigId').value.trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    const name = $('newRigName').value.trim() || id;
    const cat = $('newRigCat').value;
    const slot = parseInt($('newRigSlot').value, 10) || 0;
    if (!id) { toast('Enter a Rig ID', 'err'); return; }
    const rig = {
      id, name, category: cat, targetSlot: slot, overrideGame: false,
      bones: cat === 'weapon' ? [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }] : structuredClone(STANDARD_BONES),
      prims: [{
        id: 'core', name: 'Core Block', bone: cat === 'weapon' ? 0 : 2, shape: 'box', op: 'union',
        smoothK: 0.04, mirrorX: false, pos: [0, 0, 0], rot: [0, 0, 0], size: [0.15, 0.15, 0.15], round: 0.02,
        slot: cat === 'weapon' ? 5 : 2, color: [0.14, 0.17, 0.22], metal: 0.6, rough: 0.3, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false,
      }],
      clips: { idle: { dur: 1.5, loop: true, keys: [], events: [] } },
    };
    state.rigs.push(rig);
    populatePreviewWeapons();
    selectRig(rig);
    $('modalNew').classList.remove('open');
    toast(`Created rig "${name}"`, 'ok');
  };

  // Global shortcuts
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) doRedo(); else doUndo();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveCurrentRig();
    } else if (e.key === ' ') {
      e.preventDefault();
      $('btnPlayAnim').click();
    } else if (e.key.toLowerCase() === 'w') {
      state.gizmo = 'move'; syncGizmoButtons();
    } else if (e.key.toLowerCase() === 'e') {
      state.gizmo = 'rot'; syncGizmoButtons();
    } else if (e.key.toLowerCase() === 'r') {
      state.gizmo = 'scale'; syncGizmoButtons();
    } else if (e.key.toLowerCase() === 'd' && state.mode === 'sculpt') {
      e.preventDefault(); duplicateSelectedPrim();
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && state.mode === 'sculpt' && state.curRig) {
      e.preventDefault();
      const prims = state.curRig.prims;
      const i = state.selPrim;
      const j = e.key === 'ArrowUp' ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < prims.length) {
        pushUndo();
        [prims[i], prims[j]] = [prims[j], prims[i]];
        state.selPrim = j;
        renderOutliner(); renderInspector();
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.mode === 'sculpt' && state.selPrim >= 0) {
      e.preventDefault();
      pushUndo();
      state.curRig.prims.splice(state.selPrim, 1);
      state.selPrim = Math.min(state.selPrim, state.curRig.prims.length - 1);
      renderOutliner(); renderInspector();
    }
  });
}

// ---- Boot ----
async function main() {
  gpuCanvas = $('gpuCanvas');
  overlayCanvas = $('overlayCanvas');
  octx = overlayCanvas.getContext('2d');
  bindUI();
  bindViewportInput();
  try {
    vp = await createSDFViewport(gpuCanvas);
  } catch (e) {
    $('vpFatal').style.display = 'flex';
    $('vpFatal').textContent = 'WebGPU unavailable: ' + e.message;
    console.error(e);
  }
  await loadRigsFromServer();
  requestAnimationFrame(tick);
}
main();
