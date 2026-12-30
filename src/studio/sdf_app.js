// SHAPE//FORGE — Interactive WebGPU SDF Character, Item & Animation Editor
import {
  SHAPES, OPS, OP_LABELS, SCOPES, SCOPE_LABELS, SLOTS, STANDARD_BONES, BONE_MIRROR_MAP,
  PATTERNS, PATTERN_LABELS, TEX_SCALES,
  eulerToQuat, quatMul, quatRot, solveTwoBoneIK,
  getRigBones, sampleClipPose, evaluateSkeleton, packRigPrimitives,
  exportRigToWGSL, createStarterRigs,
} from '../sdf/rig.js';
import { createSDFViewport } from './sdf_viewport.js';
import {
  parseOBJ, parseGLB, createDemoOniMaskMesh,
  bakeMeshToSDF3D, encodeSDF3D,
} from '../sdf/mesh_baker.js';
import {
  GRAMMARS, GRAMMAR_LIST, GRAMMAR_PALETTES,
  ATTACHMENT_MODULES, compatibleModulesForSocket,
  evaluateGrammar, buildFromGrammar, mutateGrammarParams,
} from '../sdf/grammar.js';
import {
  DEMO_PRESETS,
  extractImageView,
  buildCameraViews,
  generateDemoViews,
  createImageToSdfOptimizer,
} from '../sdf/img2sdf.js';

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
  rigSearch: '',
  mode: 'sculpt',        // 'grammar' | 'sculpt' | 'animate'
  grammarSeed: 1337,
  selPrim: 0,
  selBone: 2,            // torso
  gizmo: 'move',         // 'move' | 'rot' | 'scale'
  showBones: true,
  showSockets: true,
  activeSockets: [],
  activeGrammarTree: null,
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
  volumes: [],           // baked .sdf3d volume ids from assets/sdf/
  textures: [],          // seamless PNG/JPG/WebP triplanar texture ids from assets/textures/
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

  if (vp?.atlas) {
    try {
      const r = await fetch('/api/sdf', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        state.volumes = (d.volumes || []).map((v) => v.id);
        await Promise.all((d.volumes || []).map((v) => vp.atlas.loadVolumeFile(v.id, v.file).catch(() => {})));
      }
    } catch (_) {}
  }

  if (vp?.texAtlas) {
    try {
      const r = await fetch('/api/textures', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        state.textures = (d.textures || []).map((t) => t.id);
        await Promise.all((d.textures || []).map((t) => vp.texAtlas.loadTextureFile(t.id, t.file).catch(() => {})));
      }
    } catch (_) {}
  }

  populatePreviewWeapons();
  selectRig(state.rigs[0]);
}

async function refreshTextures(showToast = true) {
  if (!vp?.texAtlas) return;
  try {
    const r = await fetch('/api/textures', { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    const list = d.textures || [];
    state.textures = list.map((t) => t.id);
    await Promise.all(
      list.map((t) => vp.texAtlas.loadTextureFile(t.id, `${t.file}?t=${t.mtime || Date.now()}`).catch(() => {}))
    );
    renderInspector();
    if (showToast) toast(`Refreshed ${list.length} texture${list.length === 1 ? '' : 's'}`, 'ok');
  } catch (err) {
    if (showToast) toast('Texture refresh failed: ' + err.message, 'err');
  }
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
  refreshActiveGrammarMeta(rig);
  state.undo.length = 0;
  state.redo.length = 0;
  updateUndoBtns();

  const clipNames = Object.keys(rig.clips || {});
  state.clipName = clipNames.includes('idle') ? 'idle' : (clipNames[0] || 'idle');
  if (!rig.clips) rig.clips = { idle: { dur: 1.5, loop: true, keys: [], events: [] } };
  state.animTime = 0;
  state.manualPose = sampleClipPose(rig, state.clipName, 0);

  // Frame camera nicely for weapons, props, gear, and characters
  if (vp) {
    if (rig.category === 'weapon') {
      vp.cam.target = [0, 0.04, 0.34];
      vp.cam.dist = 1.65;
      vp.cam.yaw = 0.88;
      vp.cam.pitch = 0.24;
    } else if (rig.category === 'prop') {
      vp.cam.target = [0, 0.05, 0];
      vp.cam.dist = rig.id === 'prop_car' ? 4.4 : 2.8;
      vp.cam.yaw = 0.58;
      vp.cam.pitch = 0.28;
    } else if (rig.category === 'gear') {
      const slot = rig.targetSlot | 0;
      const ty = slot <= 5 ? 1.68 : slot <= 10 ? 1.24 : 1.05;
      vp.cam.target = [0, ty, 0.04];
      vp.cam.dist = slot <= 5 ? 1.15 : 1.85;
      vp.cam.yaw = 0.45;
      vp.cam.pitch = 0.16;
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
  const q = (state.rigSearch || '').trim().toLowerCase();
  const filtered = state.rigs.filter((r) => {
    if (state.catFilter !== 'all' && r.category !== state.catFilter) return false;
    if (q && !(r.name || '').toLowerCase().includes(q) && !(r.id || '').toLowerCase().includes(q) && !(r.grammar?.id || '').includes(q)) return false;
    return true;
  });
  $('rigCount').textContent = String(filtered.length);
  list.innerHTML = '';
  for (const r of filtered) {
    const row = document.createElement('div');
    row.className = 'rig-row' + (state.curRig && state.curRig.id === r.id ? ' active' : '');
    const slotLabel = r.category === 'class' ? `Class ${r.targetSlot}`
      : r.category === 'weapon' ? `Wep #${r.targetSlot}`
      : r.category === 'gear' ? (r.targetSlot <= 5 ? `Head #${r.targetSlot}` : r.targetSlot <= 10 ? `Body #${r.targetSlot - 5}` : `Off #${r.targetSlot - 10}`)
      : r.category === 'prop' ? `Prop #${r.targetSlot}`
      : `Enemy #${r.targetSlot}`;
    const gTag = r.grammar?.id ? ` · ✦${r.grammar.id}` : '';
    row.innerHTML = `
      <div style="min-width:0;">
        <div class="rig-name">${r.name || r.id}</div>
        <div class="rig-sub">${slotLabel} · ${(r.prims || []).length}p${gTag}</div>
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
    const tags = [p.shape === 'volume' ? `vol:${p.volId || '?'}` : p.shape, bName];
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

  if (state.mode === 'grammar') {
    renderGrammarInspector(body);
    return;
  }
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
    ${prim.shape === 'volume' ? `
    <label class="fld">Baked 3D Volume (.sdf3d)
      <select id="pVolId">${state.volumes.length
        ? state.volumes.map((v) => `<option value="${v}" ${v === prim.volId ? 'selected' : ''}>${v}</option>`).join('')
        : '<option value="">(None — click Import Mesh)</option>'}</select>
    </label>` : ''}
    <div class="row2">
      <label class="fld">Boolean Scope<select id="pScope">${SCOPES.map((sc) => `<option value="${sc}" ${sc === (prim.scope || 'all') ? 'selected' : ''}>${SCOPE_LABELS[sc]}</option>`).join('')}</select></label>
      <label class="fld">Smooth K<input id="pSmooth" type="number" step="0.005" min="0.001" max="0.4" value="${(prim.smoothK ?? 0.04).toFixed(3)}" /></label>
    </div>
    <label class="chk-row"><input id="pMirror" type="checkbox" ${prim.mirrorX ? 'checked' : ''}/> Mirror across X</label>
  `;
  c1.querySelector('#pName').onchange = (e) => { pushUndo(); prim.name = e.target.value; renderOutliner(); };
  c1.querySelector('#pBone').onchange = (e) => { pushUndo(); prim.bone = parseInt(e.target.value, 10) || 0; renderOutliner(); };
  c1.querySelector('#pShape').onchange = (e) => {
    pushUndo();
    prim.shape = e.target.value;
    if (prim.shape === 'volume' && !prim.volId && state.volumes.length) prim.volId = state.volumes[0];
    renderOutliner(); renderInspector();
  };
  const volSel = c1.querySelector('#pVolId');
  if (volSel) volSel.onchange = (e) => { pushUndo(); prim.volId = e.target.value; renderOutliner(); };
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

  // Material, Surface Pattern & Triplanar Image Texture card
  const c3 = document.createElement('div');
  c3.className = 'card';
  c3.innerHTML = `
    <div class="card-title"><span>Material, Texture &amp; Glow</span></div>
    <div class="row3">
      <label class="fld">Slot<select id="pSlot">${SLOTS.map((s, i) => `<option value="${i}" ${i === (prim.slot | 0) ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="fld">Albedo<input id="pCol" type="color" value="${rgbToHex(prim.color)}" /></label>
      <label class="fld">Glow Color<input id="pECol" type="color" value="${rgbToHex(prim.emitColor)}" /></label>
    </div>
    <div class="row2">
      <label class="fld">Procedural Pattern
        <select id="pPat">${PATTERNS.map((pt) => `<option value="${pt}" ${pt === (prim.pattern || 'none') ? 'selected' : ''}>${PATTERN_LABELS[pt] || pt}</option>`).join('')}</select>
      </label>
      <label class="fld">Tiling Scale
        <select id="pTexScale">${TEX_SCALES.map((sc) => `<option value="${sc}" ${Math.abs(sc - (prim.texScale ?? 5.0)) < 0.4 ? 'selected' : ''}>${sc}x</option>`).join('')}</select>
      </label>
    </div>
    <div style="display:flex;gap:4px;align-items:flex-end;">
      <label class="fld" style="flex:1;min-width:0;">Triplanar Image (PNG/JPG)
        <select id="pTexId">
          <option value="">None</option>
          ${state.textures.map((t) => `<option value="${t}" ${t === (prim.texId || '') ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </label>
      <button id="btnRefreshTex" class="btn sm" type="button" title="Refresh textures from assets/textures/">⟳</button>
      <button id="btnUpTex" class="btn sm primary" type="button" title="Upload a seamless PNG/JPG/WebP texture to assets/textures/">⬆ PNG</button>
      <a id="btnGenTex" class="btn sm gold" href="tex-studio.html" target="_blank" rel="noopener" style="text-decoration:none;white-space:nowrap;" title="Open SHAPE//TEX Procedural Texture Generator">✦ Gen</a>
      <input id="inpUpTex" type="file" accept="image/png,image/jpeg,image/webp" style="display:none;" />
    </div>
    <label class="chk-row"><input id="pTint" type="checkbox" ${prim.useClassTint ? 'checked' : ''}/> Auto-tint glow by Class / Rarity</label>
  `;
  c3.querySelector('#pSlot').onchange = (e) => { pushUndo(); prim.slot = parseInt(e.target.value, 10) || 0; };
  c3.querySelector('#pCol').oninput = (e) => { prim.color = hexToRgb(e.target.value); };
  c3.querySelector('#pECol').oninput = (e) => { prim.emitColor = hexToRgb(e.target.value); };
  c3.querySelector('#pPat').onchange = (e) => { pushUndo(); prim.pattern = e.target.value; };
  c3.querySelector('#pTexScale').onchange = (e) => { pushUndo(); prim.texScale = parseFloat(e.target.value) || 5.0; };
  c3.querySelector('#pTexId').onchange = (e) => { pushUndo(); prim.texId = e.target.value || ''; };
  c3.querySelector('#btnRefreshTex').onclick = () => refreshTextures(true);
  const upInp = c3.querySelector('#inpUpTex');
  c3.querySelector('#btnUpTex').onclick = () => upInp.click();
  upInp.onchange = async () => {
    const f = upInp.files?.[0];
    if (!f || !vp?.texAtlas) return;
    const ext = (f.name.match(/\.(png|jpg|jpeg|webp)$/i)?.[0] || '.png').toLowerCase();
    const tid = f.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-]/g, '_').toLowerCase() || ('tex_' + (Date.now() % 10000));
    try {
      const ab = await f.arrayBuffer();
      const resp = await fetch('/api/textures/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Tex-Id': tid, 'X-Tex-Ext': ext },
        body: ab,
      });
      if (!resp.ok) throw new Error('Upload failed');
      const rgba = await vp.texAtlas.imageToRGBA(new Blob([ab], { type: f.type || 'image/png' }));
      vp.texAtlas.setTexturePixels(tid, rgba);
      if (!state.textures.includes(tid)) state.textures.push(tid);
      pushUndo();
      prim.texId = tid;
      renderInspector();
      toast(`Uploaded triplanar texture "${tid}"!`, 'ok');
    } catch (err) {
      toast('Texture upload failed: ' + err.message, 'err');
    }
  };
  c3.querySelector('#pTint').onchange = (e) => { pushUndo(); prim.useClassTint = e.target.checked; };
  c3.appendChild(makeSlider('M', '', prim.metal ?? 0.4, 0, 1, 0.02, (v) => { prim.metal = v; }, pushUndo));
  c3.appendChild(makeSlider('Rg', '', prim.rough ?? 0.35, 0.08, 0.95, 0.02, (v) => { prim.rough = v; }, pushUndo));
  c3.appendChild(makeSlider('Em', '', prim.emit ?? 0, 0, 4.5, 0.05, (v) => { prim.emit = v; renderOutliner(); }, pushUndo));
  body.appendChild(c3);
}

function defaultGrammarForRig(rig) {
  if (rig.grammar?.id && GRAMMARS[rig.grammar.id]) return rig.grammar;
  if (rig.category === 'weapon') return { id: 'blade', params: { ...GRAMMARS.blade.defaults }, attachments: {} };
  if (rig.category === 'gear') return { id: (rig.targetSlot | 0) <= 5 ? 'helmet' : 'armor', params: { ...(rig.targetSlot <= 5 ? GRAMMARS.helmet.defaults : GRAMMARS.armor.defaults) }, attachments: {} };
  if (rig.category === 'prop') return { id: 'prop', params: { ...GRAMMARS.prop.defaults }, attachments: {} };
  return { id: 'character', params: { ...GRAMMARS.character.defaults }, attachments: {} };
}

function refreshActiveGrammarMeta(rig) {
  if (!rig) { state.activeSockets = []; state.activeGrammarTree = null; return; }
  const active = rig.grammar?.id && GRAMMARS[rig.grammar.id] ? rig.grammar : (state.mode === 'grammar' ? defaultGrammarForRig(rig) : null);
  if (!active) { state.activeSockets = []; state.activeGrammarTree = null; return; }
  const ev = evaluateGrammar(active.id, active.params || {}, active.attachments || {});
  state.activeSockets = ev.sockets;
  state.activeGrammarTree = ev.tree;
}

function applyGrammarNow(rig, gId, params, recordUndo = false, attachments = undefined) {
  if (recordUndo) pushUndo();
  const prevAtt = attachments !== undefined ? attachments : (rig.grammar?.id === gId ? (rig.grammar.attachments || {}) : {});
  rig.grammar = { id: gId, params: { ...params }, attachments: JSON.parse(JSON.stringify(prevAtt || {})) };
  const ev = evaluateGrammar(gId, rig.grammar.params, rig.grammar.attachments);
  rig.prims = ev.prims;
  state.activeSockets = ev.sockets;
  state.activeGrammarTree = ev.tree;
  state.selPrim = Math.min(state.selPrim, Math.max(0, rig.prims.length - 1));
  renderOutliner();
  renderRigList();
}

function renderGrammarInspector(body) {
  const rig = state.curRig;
  const active = defaultGrammarForRig(rig);
  const g = GRAMMARS[active.id] || GRAMMARS.blade;
  const params = { ...g.defaults, ...(active.params || {}) };
  const attachments = JSON.parse(JSON.stringify(active.attachments || {}));
  const ev = evaluateGrammar(g.id, params, attachments);
  state.activeSockets = ev.sockets;
  state.activeGrammarTree = ev.tree;

  $('inspHeader').textContent = 'Shape Grammar Studio';
  $('inspSub').textContent = `${g.name} · ${ev.sockets.length} sockets`;

  // Card 1: Grammar Class + Style Presets + Seeded Randomizer
  const cTop = document.createElement('div');
  cTop.className = 'card';
  cTop.innerHTML = `
    <div class="card-title"><span>Item Grammar Class</span><span style="color:var(--gold);">${rig.grammar ? 'COMPOSABLE' : 'READY'}</span></div>
    <label class="fld">Grammar Class
      <select id="gClass">${GRAMMAR_LIST.map((gr) => `<option value="${gr.id}" ${gr.id === g.id ? 'selected' : ''}>${gr.name} (${gr.category})</option>`).join('')}</select>
    </label>
    <div style="display:flex;flex-wrap:wrap;gap:4px;" id="gStylePills">
      ${g.styles.map((st) => `<button type="button" class="pill ${params.style === st ? 'active' : ''}" data-st="${st}">${st}</button>`).join('')}
    </div>
    <div style="display:flex;gap:5px;align-items:center;margin-top:2px;">
      <input id="gSeed" type="number" value="${state.grammarSeed}" style="width:74px;" title="Deterministic mutation seed" />
      <button id="gMutate" class="btn sm gold" type="button" style="flex:1;">🎲 Mutate Style</button>
      <button id="gRandAll" class="btn sm primary" type="button" style="flex:1;">🎲 Randomize</button>
    </div>
  `;
  cTop.querySelector('#gClass').onchange = (e) => {
    const nid = e.target.value;
    const ng = GRAMMARS[nid];
    if (!ng) return;
    applyGrammarNow(rig, nid, { ...ng.defaults }, true, {});
    renderInspector();
  };
  cTop.querySelector('#gStylePills').onclick = (e) => {
    const st = e.target?.dataset?.st;
    if (!st) return;
    const next = g.applyStyle(params, st);
    applyGrammarNow(rig, g.id, next, true, attachments);
    renderInspector();
  };
  cTop.querySelector('#gSeed').onchange = (e) => { state.grammarSeed = parseInt(e.target.value, 10) || 1337; };
  cTop.querySelector('#gMutate').onclick = () => {
    state.grammarSeed = (state.grammarSeed * 1664525 + 1013904223) % 99999;
    const next = mutateGrammarParams(g.id, state.grammarSeed, params.style);
    applyGrammarNow(rig, g.id, next, true, attachments);
    renderInspector();
  };
  cTop.querySelector('#gRandAll').onclick = () => {
    state.grammarSeed = (state.grammarSeed * 1664525 + 1013904223) % 99999;
    const next = mutateGrammarParams(g.id, state.grammarSeed, null);
    applyGrammarNow(rig, g.id, next, true, attachments);
    renderInspector();
  };
  body.appendChild(cTop);

  // Card 2: Color Palette Swatches
  const cPal = document.createElement('div');
  cPal.className = 'card';
  cPal.innerHTML = `<div class="card-title"><span>Material Palette</span></div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:5px;" id="gPalGrid"></div>`;
  const palGrid = cPal.querySelector('#gPalGrid');
  for (const pal of GRAMMAR_PALETTES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm' + (params.palette === pal.id ? ' active' : '');
    btn.style.justifyContent = 'flex-start';
    btn.innerHTML = `<span style="width:10px;height:10px;border-radius:50%;background:${rgbToHex(pal.glow)};box-shadow:0 0 6px ${rgbToHex(pal.glow)};flex-shrink:0;"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${pal.id}</span>`;
    btn.onclick = () => {
      params.palette = pal.id;
      applyGrammarNow(rig, g.id, params, true, attachments);
      renderInspector();
    };
    palGrid.appendChild(btn);
  }
  body.appendChild(cPal);

  // Card 2B: 3D Socket Composition (Snap Cross-Category Modules!)
  const cSock = document.createElement('div');
  cSock.className = 'card';
  const attachedCount = Object.values(attachments).filter((a) => a && a.moduleId).length;
  cSock.innerHTML = `
    <div class="card-title">
      <span>◈ 3D Socket Composition</span>
      <span style="color:var(--cyan);">${attachedCount}/${ev.sockets.length} attached</span>
    </div>
    <div style="font-size:10px;color:var(--dim);">Snap cross-class modules onto exported 3D sockets (nested sockets appear automatically).</div>
    <div id="gSocketList" style="display:flex;flex-direction:column;gap:6px;"></div>
  `;
  const sList = cSock.querySelector('#gSocketList');
  for (const sock of ev.sockets) {
    const curAtt = attachments[sock.name] || null;
    const compat = compatibleModulesForSocket(sock);
    const isNested = sock.name.includes('.');
    const row = document.createElement('div');
    row.style.cssText = `background:#060a14;border:1px solid ${curAtt?.moduleId ? 'rgba(255,208,42,0.55)' : 'var(--line)'};border-radius:5px;padding:6px;display:flex;flex-direction:column;gap:5px;${isNested ? 'margin-left:10px;border-left:2px solid var(--cyan);' : ''}`;
    row.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
        <span style="font-size:10px;font-weight:700;color:${curAtt?.moduleId ? 'var(--gold)' : 'var(--cyan)'};">◈ ${sock.label}</span>
        <span style="font-size:9px;color:var(--dim);">${sock.accepts.join(', ')}</span>
      </div>
      <select class="sockSel">
        <option value="">— Open Socket —</option>
        ${compat.map((m) => `<option value="${m.id}" ${curAtt?.moduleId === m.id ? 'selected' : ''}>${m.name}</option>`).join('')}
      </select>
    `;
    row.querySelector('.sockSel').onchange = (e) => {
      const mid = e.target.value;
      if (!mid) {
        delete attachments[sock.name];
      } else {
        attachments[sock.name] = { ...(attachments[sock.name] || {}), moduleId: mid, scale: attachments[sock.name]?.scale ?? 1.0 };
      }
      applyGrammarNow(rig, g.id, params, true, attachments);
      renderInspector();
    };
    if (curAtt?.moduleId) {
      const sub = document.createElement('div');
      sub.className = 'row2';
      sub.innerHTML = `
        <label class="fld">Scale
          <input type="number" class="attScale" step="0.1" min="0.3" max="2.5" value="${curAtt.scale ?? 1.0}" />
        </label>
        <label class="fld">Palette
          <select class="attPal">
            <option value="">Inherit</option>
            ${GRAMMAR_PALETTES.map((pl) => `<option value="${pl.id}" ${curAtt.palette === pl.id ? 'selected' : ''}>${pl.id}</option>`).join('')}
          </select>
        </label>
      `;
      sub.querySelector('.attScale').onchange = (e) => {
        attachments[sock.name].scale = Math.max(0.3, Math.min(2.5, parseFloat(e.target.value) || 1.0));
        applyGrammarNow(rig, g.id, params, true, attachments);
        renderInspector();
      };
      sub.querySelector('.attPal').onchange = (e) => {
        if (e.target.value) attachments[sock.name].palette = e.target.value;
        else delete attachments[sock.name].palette;
        applyGrammarNow(rig, g.id, params, true, attachments);
        renderInspector();
      };
      row.appendChild(sub);
    }
    sList.appendChild(row);
  }
  body.appendChild(cSock);

  // Card 3: Parametric Rule Controls (live 60fps regeneration!)
  const cParams = document.createElement('div');
  cParams.className = 'card';
  cParams.innerHTML = `<div class="card-title"><span>Parametric Rules</span><span style="color:var(--dim);">${ev.prims.length} prims</span></div>`;

  for (const field of g.schema) {
    if (field.key === 'style' || field.key === 'palette') continue;
    if (field.type === 'select') {
      const lbl = document.createElement('label');
      lbl.className = 'fld';
      lbl.innerHTML = `${field.label}<select>${field.options.map((o) => `<option value="${o}" ${params[field.key] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
      lbl.querySelector('select').onchange = (e) => {
        params[field.key] = e.target.value;
        applyGrammarNow(rig, g.id, params, true, attachments);
        renderInspector();
      };
      cParams.appendChild(lbl);
    } else if (field.type === 'toggle') {
      const lbl = document.createElement('label');
      lbl.className = 'chk-row';
      lbl.innerHTML = `<input type="checkbox" ${params[field.key] ? 'checked' : ''} /> ${field.label}`;
      lbl.querySelector('input').onchange = (e) => {
        params[field.key] = e.target.checked;
        applyGrammarNow(rig, g.id, params, true, attachments);
        renderInspector();
      };
      cParams.appendChild(lbl);
    } else if (field.type === 'range') {
      const wrap = document.createElement('div');
      wrap.style.display = 'flex'; wrap.style.flexDirection = 'column'; wrap.style.gap = '2px';
      const cap = document.createElement('div');
      cap.style.cssText = 'font-size:10px;color:var(--dim);';
      cap.textContent = field.label;
      wrap.appendChild(cap);
      wrap.appendChild(makeSlider('•', '', params[field.key] ?? field.min, field.min, field.max, field.step, (v) => {
        params[field.key] = v;
        applyGrammarNow(rig, g.id, params, false, attachments);
      }, pushUndo));
      cParams.appendChild(wrap);
    }
  }
  body.appendChild(cParams);

  // Card 4: Live Derivation Tree + Composable Recipe JSON
  const cAct = document.createElement('div');
  cAct.className = 'card';
  const recipeObj = { id: g.id, params, attachments };
  const treeLines = [];
  const walkTree = (n, pad) => {
    const icon = n.kind === 'attachment' ? '⚡' : n.kind === 'socket' ? '◈' : n.kind === 'group' ? '▸' : '·';
    treeLines.push(`${pad}${icon} ${n.label}${n.op && n.op !== 'union' ? ` [${n.op}]` : ''}`);
    if (n.children) for (const ch of n.children) walkTree(ch, pad + '  ');
  };
  walkTree(ev.tree, '');
  cAct.innerHTML = `
    <div class="card-title"><span>Assembly Tree &amp; Recipe</span></div>
    <pre style="margin:0;max-height:110px;overflow:auto;background:#04070f;border:1px solid var(--line);border-radius:4px;padding:6px;font-size:9.5px;color:#9fd8ff;user-select:text;">${treeLines.join('\n')}</pre>
    <button id="gGoSculpt" class="btn primary" type="button">→ Fine-Tune Primitives in Sculpt</button>
    <textarea id="gJson" rows="5" style="font-size:10px;">${JSON.stringify(recipeObj, null, 2)}</textarea>
    <button id="gApplyJson" class="btn sm" type="button">Apply Composable Recipe JSON</button>
  `;
  cAct.querySelector('#gGoSculpt').onclick = () => {
    if (!rig.grammar) applyGrammarNow(rig, g.id, params, true, attachments);
    state.mode = 'sculpt';
    syncModeButtons();
    renderOutliner();
    renderInspector();
  };
  cAct.querySelector('#gApplyJson').onclick = () => {
    try {
      const parsed = JSON.parse(cAct.querySelector('#gJson').value);
      const nextId = parsed.id && GRAMMARS[parsed.id] ? parsed.id : g.id;
      const ng = GRAMMARS[nextId];
      const nextParams = parsed.params ? { ...ng.defaults, ...parsed.params } : { ...ng.defaults, ...parsed };
      const nextAtt = parsed.attachments || {};
      applyGrammarNow(rig, nextId, nextParams, true, nextAtt);
      renderInspector();
      toast('Applied composable grammar recipe!', 'ok');
    } catch (e) {
      toast('Invalid JSON: ' + e.message, 'err');
    }
  };
  body.appendChild(cAct);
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

  // 1B. 3D Grammar Attachment Socket Markers (diamond ports in world space)
  if (state.showSockets && state.activeSockets.length && state.curRig && lastBonesWorld.length) {
    const atts = state.curRig.grammar?.attachments || {};
    octx.font = 'bold 10px ui-monospace, monospace';
    for (const sk of state.activeSockets) {
      const bw = lastBonesWorld[sk.bone] || lastBonesWorld[0];
      if (!bw) continue;
      const off = quatRot(bw.quat, sk.pos);
      const wp = [bw.pos[0] + off[0], bw.pos[1] + off[1], bw.pos[2] + off[2]];
      const pt = vp.project(wp, w, h);
      if (!pt) continue;
      const attached = !!(atts[sk.name]?.moduleId);
      const col = attached ? '#ffd02a' : '#05d9e8';
      const r = attached ? 6.5 : 5.5;
      octx.save();
      octx.translate(pt.x, pt.y);
      octx.rotate(Math.PI / 4);
      octx.fillStyle = attached ? 'rgba(255,208,42,0.28)' : 'rgba(5,217,232,0.22)';
      octx.strokeStyle = col;
      octx.lineWidth = 1.8;
      octx.fillRect(-r, -r, r * 2, r * 2);
      octx.strokeRect(-r, -r, r * 2, r * 2);
      octx.restore();
      octx.fillStyle = 'rgba(5,7,14,0.78)';
      const lbl = sk.shortName || sk.name;
      const tw = octx.measureText(lbl).width + 8;
      octx.fillRect(pt.x + 9, pt.y - 8, tw, 15);
      octx.fillStyle = col;
      octx.fillText(lbl, pt.x + 13, pt.y + 3);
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
    showFloor: state.curRig?.category !== 'weapon' && state.curRig?.category !== 'gear',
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

    const res = packRigPrimitives(state.curRig, pose, packBuf, 0, 220, vp.atlas?.slotMap, vp.texAtlas?.slotMap);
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
        const wRes = packRigPrimitives(wepRig, {}, packBuf, totalPrims * 16, 256 - totalPrims, vp.atlas?.slotMap, vp.texAtlas?.slotMap);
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
  $('modeGrammar').classList.toggle('active', state.mode === 'grammar');
  $('modeSculpt').classList.toggle('active', state.mode === 'sculpt');
  $('modeAnimate').classList.toggle('active', state.mode === 'animate');
}
function syncGizmoButtons() {
  $('gizMove').classList.toggle('active', state.gizmo === 'move');
  $('gizRot').classList.toggle('active', state.gizmo === 'rot');
  $('gizScale').classList.toggle('active', state.gizmo === 'scale');
}

function bindUI() {
  $('modeGrammar').onclick = () => { state.mode = 'grammar'; syncModeButtons(); renderOutliner(); renderInspector(); };
  $('modeSculpt').onclick = () => { state.mode = 'sculpt'; syncModeButtons(); renderOutliner(); renderInspector(); };
  $('modeAnimate').onclick = () => { state.mode = 'animate'; syncModeButtons(); renderOutliner(); renderInspector(); };
  $('rigSearch').oninput = (e) => { state.rigSearch = e.target.value; renderRigList(); };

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
  $('btnAddVol').onclick = () => {
    if (!state.volumes.length) { openMeshModal(); return; }
    addVolumePrimitive(state.volumes[0], 0.32, state.curRig?.category === 'weapon' ? 0 : state.selBone);
  };
  $('btnImportMesh').onclick = () => openMeshModal();
  bindMeshImporter();
  $('btnImg2Sdf').onclick = () => openImg2SdfModal();
  bindImg2SdfModal();
  $('btnDupPrim').onclick = duplicateSelectedPrim;

  // Viewport toolbar
  $('gizMove').onclick = () => { state.gizmo = 'move'; syncGizmoButtons(); };
  $('gizRot').onclick = () => { state.gizmo = 'rot'; syncGizmoButtons(); };
  $('gizScale').onclick = () => { state.gizmo = 'scale'; syncGizmoButtons(); };
  $('btnToggleBones').onclick = () => { state.showBones = !state.showBones; $('btnToggleBones').classList.toggle('active', state.showBones); };
  if ($('btnToggleSockets')) $('btnToggleSockets').onclick = () => { state.showSockets = !state.showSockets; $('btnToggleSockets').classList.toggle('active', state.showSockets); };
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
    const gId = $('newRigGrammar').value;
    if (!id) { toast('Enter a Rig ID', 'err'); return; }
    const needsSkel = cat === 'class' || cat === 'enemy' || cat === 'gear';
    const gObj = gId && GRAMMARS[gId] ? { id: gId, params: { ...GRAMMARS[gId].defaults } } : null;
    const prims = gObj ? buildFromGrammar(gObj.id, gObj.params) : [{
      id: 'core', name: 'Core Block', bone: needsSkel ? 2 : 0, shape: 'box', op: 'union', scope: 'all',
      smoothK: 0.04, mirrorX: false, pos: [0, 0, 0], rot: [0, 0, 0], size: [0.15, 0.15, 0.15], round: 0.02,
      slot: cat === 'weapon' ? 5 : 2, color: [0.14, 0.17, 0.22], metal: 0.6, rough: 0.3, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false,
    }];
    const rig = {
      id, name, category: cat, targetSlot: slot, overrideGame: false,
      bones: needsSkel ? structuredClone(STANDARD_BONES) : [{ id: 'root', name: 'Origin', parent: -1, pos: [0, 0, 0] }],
      ...(gObj ? { grammar: gObj } : {}),
      prims,
      clips: { idle: { dur: 1.5, loop: true, keys: [], events: [] } },
    };
    state.rigs.push(rig);
    populatePreviewWeapons();
    if (gObj) { state.mode = 'grammar'; syncModeButtons(); }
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

// ---- Mesh -> 3D SDF Volume Importer ----
let pendingMeshTris = null;

function addVolumePrimitive(volId, scaleM = 0.32, boneIdx = 2) {
  if (!state.curRig) return;
  pushUndo();
  const isWep = state.curRig.category === 'weapon';
  const bIdx = isWep ? 0 : Math.max(0, Math.min(getRigBones(state.curRig).length - 1, boneIdx | 0));
  const pr = {
    id: `vol_${volId}_${Date.now() % 1000}`,
    name: volId,
    bone: bIdx,
    shape: 'volume',
    volId,
    op: 'union',
    scope: 'all',
    smoothK: 0.03,
    mirrorX: false,
    pos: isWep ? [0, 0.04, 0.28] : [0, 0.04, 0.04],
    rot: [0, 0, 0],
    size: [scaleM, scaleM, scaleM],
    round: 0,
    slot: isWep ? 5 : 7,
    color: [1.0, 1.0, 1.0], // white multiplier preserves baked mesh colors 1:1
    metal: 0.45,
    rough: 0.35,
    emit: 0,
    emitColor: [0.02, 0.85, 0.91],
    useClassTint: false,
  };
  state.curRig.prims.push(pr);
  state.selPrim = state.curRig.prims.length - 1;
  state.mode = 'sculpt';
  syncModeButtons();
  renderAllUI();
}

function openMeshModal() {
  const bones = getRigBones(state.curRig);
  const sel = $('meshBone');
  sel.innerHTML = bones.map((b, i) => `<option value="${i}" ${i === state.selBone ? 'selected' : ''}>${b.name}</option>`).join('');
  $('meshProgBar').style.width = '0%';
  $('modalMesh').classList.add('open');
}

async function loadMeshFileObj(file) {
  if (!file) return;
  const name = file.name || 'mesh';
  const cleanId = name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-]/g, '_').toLowerCase() || 'mesh_sdf';
  $('meshVolId').value = cleanId;
  $('meshFileLabel').textContent = `Loaded: ${name} (${Math.round(file.size / 1024)} KB) — parsing…`;
  $('btnBakeMesh').disabled = true;
  try {
    if (name.toLowerCase().endsWith('.glb')) {
      const ab = await file.arrayBuffer();
      pendingMeshTris = await parseGLB(ab);
    } else {
      const txt = await file.text();
      pendingMeshTris = parseOBJ(txt);
    }
    const nTris = Math.floor(pendingMeshTris.length / 12);
    $('meshFileLabel').textContent = `${name} · ${nTris.toLocaleString()} triangles ready`;
    $('meshStatus').textContent = `Ready to bake ${nTris.toLocaleString()} triangles on WebGPU.`;
    $('btnBakeMesh').disabled = false;
  } catch (e) {
    pendingMeshTris = null;
    $('meshStatus').textContent = 'Parse error: ' + e.message;
    toast('Mesh parse error: ' + e.message, 'err');
  }
}

function bindMeshImporter() {
  const drop = $('meshDropZone');
  const inp = $('meshFileInput');
  drop.onclick = () => inp.click();
  inp.onchange = () => { if (inp.files?.[0]) loadMeshFileObj(inp.files[0]); };
  drop.ondragover = (e) => { e.preventDefault(); drop.style.background = 'rgba(5,217,232,0.12)'; };
  drop.ondragleave = () => { drop.style.background = '#040812'; };
  drop.ondrop = (e) => {
    e.preventDefault(); drop.style.background = '#040812';
    if (e.dataTransfer?.files?.[0]) loadMeshFileObj(e.dataTransfer.files[0]);
  };

  // Also allow dragging .obj/.glb straight onto the 3D viewport!
  const vpWrap = $('vpWrap');
  vpWrap.ondragover = (e) => { e.preventDefault(); };
  vpWrap.ondrop = (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f && /\.(obj|glb)$/i.test(f.name)) {
      e.preventDefault();
      openMeshModal();
      loadMeshFileObj(f);
    }
  };

  $('btnDemoMesh').onclick = () => {
    pendingMeshTris = createDemoOniMaskMesh();
    const nTris = Math.floor(pendingMeshTris.length / 12);
    $('meshVolId').value = 'demo_cyber_knot';
    $('meshFileLabel').textContent = `Built-in Demo Mesh · ${nTris.toLocaleString()} triangles`;
    $('meshStatus').textContent = 'Ready to bake on WebGPU Compute.';
    $('btnBakeMesh').disabled = false;
  };

  $('btnCancelMesh').onclick = () => $('modalMesh').classList.remove('open');

  $('btnBakeMesh').onclick = async () => {
    if (!pendingMeshTris || !vp?.device || !vp?.atlas) return;
    const volId = ($('meshVolId').value || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    if (!volId) { toast('Enter a Volume ID', 'err'); return; }
    const res = parseInt($('meshRes').value, 10) || 64;
    const boneIdx = parseInt($('meshBone').value, 10) || 0;
    const scaleM = Math.max(0.05, parseFloat($('meshScale').value) || 0.32);

    $('btnBakeMesh').disabled = true;
    const t0 = performance.now();
    $('meshStatus').textContent = `Baking ${res}³ SDF on WebGPU… 0%`;
    try {
      const baked = await bakeMeshToSDF3D(vp.device, pendingMeshTris, {
        res,
        onProgress: (p) => {
          const pct = Math.round(p * 100);
          $('meshProgBar').style.width = pct + '%';
          $('meshStatus').textContent = `Baking ${res}³ SDF on WebGPU… ${pct}%`;
        },
      });
      const dtSec = ((performance.now() - t0) / 1000).toFixed(2);
      const bin = encodeSDF3D(baked);
      // Save .sdf3d binary to assets/sdf/ via local dev server
      const resp = await fetch('/api/sdf/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Sdf-Id': volId },
        body: bin,
      });
      if (!resp.ok) throw new Error('Server save failed');

      vp.atlas.setVolume(volId, baked);
      if (!state.volumes.includes(volId)) state.volumes.push(volId);
      addVolumePrimitive(volId, scaleM, boneIdx);
      $('meshStatus').textContent = `Baked ${baked.triCount.toLocaleString()} tris → ${res}³ SDF in ${dtSec}s (${Math.round(bin.byteLength / 1024)} KB)!`;
      $('modalMesh').classList.remove('open');
      toast(`Baked "${volId}" (${res}³) in ${dtSec}s!`, 'ok');
    } catch (e) {
      $('meshStatus').textContent = 'Bake error: ' + e.message;
      toast('Bake error: ' + e.message, 'err');
    } finally {
      $('btnBakeMesh').disabled = false;
    }
  };
}

// ---- Image -> 3D SDF Reconstructor Modal (Wang et al., SIGGRAPH Asia 2024) ----
const i2sState = {
  mode: 'none',       // 'none' | 'demo' | 'upload'
  rawSources: [],     // [{ name, src }] for uploaded images so matte/layout edits re-extract cleanly
  rawViews: [],       // output of extractImageView
  views: [],          // CameraView[] ready for createImageToSdfOptimizer
  selectedView: 0,
  running: false,
  abortCtrl: null,
  lossHistory: [],
  stageMarkers: [],   // [{ idx, label }]
  lastPreview: null,  // { predRgba, targetRgba, size, viewIdx }
  lastResult: null,   // result returned by optimizer.reconstruct()
};

function drawCheckerRgba(canvas, rgba, size, diffTargetRgba = null) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width || 128;
  const h = canvas.height || 128;
  ctx.clearRect(0, 0, w, h);

  // Subtle dark checkerboard background
  const cell = 8;
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      ctx.fillStyle = (((x / cell) + (y / cell)) & 1) ? '#0a1020' : '#060a14';
      ctx.fillRect(x, y, cell, cell);
    }
  }
  if (!rgba || !size) return;

  const isFloat = rgba instanceof Float32Array;
  const img = ctx.createImageData(size, size);
  const dst = img.data;
  const n = size * size * 4;

  if (diffTargetRgba) {
    const tIsFloat = diffTargetRgba instanceof Float32Array;
    for (let i = 0; i < n; i += 4) {
      const pr = isFloat ? rgba[i] * 255 : rgba[i];
      const pg = isFloat ? rgba[i + 1] * 255 : rgba[i + 1];
      const pb = isFloat ? rgba[i + 2] * 255 : rgba[i + 2];
      const pa = isFloat ? rgba[i + 3] * 255 : rgba[i + 3];
      const tr = tIsFloat ? diffTargetRgba[i] * 255 : diffTargetRgba[i];
      const tg = tIsFloat ? diffTargetRgba[i + 1] * 255 : diffTargetRgba[i + 1];
      const tb = tIsFloat ? diffTargetRgba[i + 2] * 255 : diffTargetRgba[i + 2];
      const ta = tIsFloat ? diffTargetRgba[i + 3] * 255 : diffTargetRgba[i + 3];
      const rgbErr = (Math.abs(pr - tr) + Math.abs(pg - tg) + Math.abs(pb - tb)) / (3 * 255);
      const aErr = Math.abs(pa - ta) / 255;
      const err = Math.min(1, (rgbErr * 0.65 + aErr * 1.15) * 2.4);
      // Heatmap: dark blue -> cyan -> gold -> hot pink
      let r = 0, g = 0, b = 0;
      if (err < 0.33) {
        const u = err / 0.33;
        r = 10; g = Math.round(24 + u * 195); b = Math.round(45 + u * 190);
      } else if (err < 0.66) {
        const u = (err - 0.33) / 0.33;
        r = Math.round(10 + u * 245); g = Math.round(219 - u * 15); b = Math.round(235 - u * 195);
      } else {
        const u = (err - 0.66) / 0.34;
        r = 255; g = Math.round(204 - u * 162); b = Math.round(40 + u * 69);
      }
      dst[i] = r; dst[i + 1] = g; dst[i + 2] = b; dst[i + 3] = 255;
    }
  } else {
    for (let i = 0; i < n; i += 4) {
      const a = (isFloat ? rgba[i + 3] : rgba[i + 3] / 255);
      const px = ((i >> 2) % size) >> 3;
      const py = Math.floor((i >> 2) / size) >> 3;
      const bgR = ((px + py) & 1) ? 10 : 6;
      const bgG = ((px + py) & 1) ? 16 : 10;
      const bgB = ((px + py) & 1) ? 32 : 20;
      const r = isFloat ? rgba[i] * 255 : rgba[i];
      const g = isFloat ? rgba[i + 1] * 255 : rgba[i + 1];
      const b = isFloat ? rgba[i + 2] * 255 : rgba[i + 2];
      dst[i] = Math.max(0, Math.min(255, Math.round(r * a + bgR * (1 - a))));
      dst[i + 1] = Math.max(0, Math.min(255, Math.round(g * a + bgG * (1 - a))));
      dst[i + 2] = Math.max(0, Math.min(255, Math.round(b * a + bgB * (1 - a))));
      dst[i + 3] = 255;
    }
  }

  if (size === w && size === h) {
    ctx.putImageData(img, 0, 0);
  } else {
    const tmp = document.createElement('canvas');
    tmp.width = size; tmp.height = size;
    tmp.getContext('2d').putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, w, h);
  }
}

function renderI2sPreviewCanvases() {
  const showDiff = !!$('i2sShowDiff')?.checked;
  $('i2sPredLabel').textContent = showDiff ? 'Error / Diff Heatmap' : 'Reconstructed SDF';
  const lp = i2sState.lastPreview;
  if (lp) {
    $('i2sViewIdx').textContent = `View #${lp.viewIdx ?? 0}`;
    drawCheckerRgba($('i2sTargetCanvas'), lp.targetRgba, lp.size);
    drawCheckerRgba($('i2sPredCanvas'), lp.predRgba, lp.size, showDiff ? lp.targetRgba : null);
    return;
  }
  const v = i2sState.views[i2sState.selectedView] || i2sState.views[0];
  if (v) {
    $('i2sViewIdx').textContent = v.label || `View #${i2sState.selectedView}`;
    drawCheckerRgba($('i2sTargetCanvas'), v.rgba, v.width || 128);
  } else {
    $('i2sViewIdx').textContent = '—';
    drawCheckerRgba($('i2sTargetCanvas'), null, 0);
  }
  drawCheckerRgba($('i2sPredCanvas'), null, 0);
}

function drawI2sLossSparkline() {
  const canvas = $('i2sLossCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#04070f';
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal grid
  ctx.strokeStyle = 'rgba(40,60,94,0.45)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = Math.round((h * i) / 4) + 0.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }

  const hist = i2sState.lossHistory;
  if (!hist.length) {
    $('i2sLossRange').textContent = '—';
    ctx.fillStyle = '#5a6f8c';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText('Loss history will plot here during optimization…', 10, h * 0.54);
    return;
  }

  let lo = Infinity, hi = -Infinity;
  for (const v of hist) {
    if (Number.isFinite(v)) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo)) return;
  if (hi - lo < 1e-6) { hi = lo + 1e-3; }
  const pad = 6;
  const span = hi - lo;
  $('i2sLossRange').textContent = `${hist[hist.length - 1].toFixed(4)} (min ${lo.toFixed(4)})`;

  // Stage transition markers
  ctx.font = '9px ui-monospace, monospace';
  for (const m of i2sState.stageMarkers) {
    if (m.idx <= 0 || hist.length < 2) continue;
    const x = pad + ((w - pad * 2) * m.idx) / Math.max(1, hist.length - 1);
    ctx.strokeStyle = 'rgba(255,208,42,0.45)';
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    ctx.fillStyle = 'rgba(255,208,42,0.85)';
    ctx.fillText(m.label, Math.min(w - 28, x + 3), 11);
  }

  // Area fill under curve
  const xAt = (i) => pad + ((w - pad * 2) * i) / Math.max(1, hist.length - 1);
  const yAt = (v) => (h - pad) - ((v - lo) / span) * (h - pad * 2);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(5,217,232,0.32)');
  grad.addColorStop(1, 'rgba(5,217,232,0.02)');
  ctx.beginPath();
  ctx.moveTo(xAt(0), h - pad);
  for (let i = 0; i < hist.length; i++) ctx.lineTo(xAt(i), yAt(hist[i]));
  ctx.lineTo(xAt(hist.length - 1), h - pad);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Curve stroke
  ctx.beginPath();
  for (let i = 0; i < hist.length; i++) {
    const x = xAt(i), y = yAt(hist[i]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#05d9e8';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Current head dot
  const lx = xAt(hist.length - 1), ly = yAt(hist[hist.length - 1]);
  ctx.fillStyle = '#ff2a6d';
  ctx.beginPath(); ctx.arc(lx, ly, 3, 0, Math.PI * 2); ctx.fill();
}

function renderI2sThumbStrip() {
  const strip = $('i2sThumbStrip');
  if (!strip) return;
  strip.innerHTML = '';
  if (!i2sState.views.length) {
    strip.innerHTML = '<span style="font-size:10px;color:var(--dim);margin:auto;">No views loaded — drop images or click Load Demo Views</span>';
    $('i2sFileHint').textContent = 'Supports 1–24 turntable or orthographic views · Auto background matting';
    renderI2sPreviewCanvases();
    return;
  }
  if (i2sState.selectedView >= i2sState.views.length) i2sState.selectedView = 0;
  $('i2sFileHint').textContent = `${i2sState.views.length} view${i2sState.views.length === 1 ? '' : 's'} ready (${i2sState.mode === 'demo' ? 'synthetic multi-view' : 'uploaded images'})`;

  i2sState.views.forEach((v, idx) => {
    const card = document.createElement('div');
    card.className = 'i2s-thumb' + (idx === i2sState.selectedView ? ' active' : '');
    const az = Number.isFinite(v.azimuthDeg) ? `${Math.round(v.azimuthDeg)}°` : `#${idx}`;
    const lbl = v.label || az;
    card.innerHTML = `
      <img src="${v.previewDataUrl || ''}" alt="${lbl}" />
      <div class="i2s-thumb-lbl">${lbl}</div>
      <button class="i2s-thumb-rm" type="button" title="Remove view">×</button>
    `;
    card.onclick = () => {
      i2sState.selectedView = idx;
      if (!i2sState.running) i2sState.lastPreview = null;
      renderI2sThumbStrip();
    };
    card.querySelector('.i2s-thumb-rm').onclick = (e) => {
      e.stopPropagation();
      if (i2sState.running) return;
      if (i2sState.mode === 'upload') {
        i2sState.rawSources.splice(idx, 1);
        i2sState.rawViews.splice(idx, 1);
        rebuildUploadedCameraViews();
      } else {
        i2sState.views.splice(idx, 1);
        if (!i2sState.views.length) i2sState.mode = 'none';
      }
      i2sState.lastPreview = null;
      i2sState.lastResult = null;
      $('btnI2sApply').disabled = true;
      renderI2sThumbStrip();
    };
    strip.appendChild(card);
  });
  renderI2sPreviewCanvases();
}

function getI2sCameraOpts() {
  return {
    layout: $('i2sLayout')?.value || 'turntable',
    elevationDeg: parseFloat($('i2sElevation')?.value) || 18,
    distance: 2.6,
    fovDeg: 42,
  };
}

function rebuildUploadedCameraViews() {
  if (!i2sState.rawViews.length) {
    i2sState.views = [];
    i2sState.mode = 'none';
    return;
  }
  i2sState.views = buildCameraViews(i2sState.rawViews, getI2sCameraOpts());
}

function reextractUploadedViews() {
  if (i2sState.mode !== 'upload' || !i2sState.rawSources.length) return;
  const bgMode = $('i2sBgMode')?.value || 'auto';
  const threshold = Math.max(0.01, Math.min(0.6, parseFloat($('i2sThreshold')?.value) || 0.14));
  i2sState.rawViews = i2sState.rawSources.map((item) =>
    extractImageView(item.src, { size: 128, bgMode, threshold })
  );
  rebuildUploadedCameraViews();
  i2sState.lastPreview = null;
  renderI2sThumbStrip();
}

async function addUploadedImageFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name) || /^image\//.test(f.type));
  if (!files.length) return;
  if (i2sState.mode === 'demo') {
    i2sState.rawSources = [];
    i2sState.rawViews = [];
    i2sState.views = [];
  }
  i2sState.mode = 'upload';
  const bgMode = $('i2sBgMode')?.value || 'auto';
  const threshold = Math.max(0.01, Math.min(0.6, parseFloat($('i2sThreshold')?.value) || 0.14));
  for (const f of files) {
    try {
      const bmp = await createImageBitmap(f);
      const view = extractImageView(bmp, { size: 128, bgMode, threshold });
      i2sState.rawSources.push({ name: f.name, src: bmp });
      i2sState.rawViews.push(view);
    } catch (err) {
      toast(`Failed to read ${f.name}: ${err.message}`, 'err');
    }
  }
  if (i2sState.rawSources.length) {
    const cleanId = i2sState.rawSources[0].name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-]/g, '_').toLowerCase();
    if (cleanId && (!$('i2sVolId').value || $('i2sVolId').value === 'img2sdf_vol' || $('i2sVolId').value.startsWith('sdf_'))) {
      $('i2sVolId').value = cleanId;
    }
  }
  rebuildUploadedCameraViews();
  i2sState.lastPreview = null;
  i2sState.lastResult = null;
  $('btnI2sApply').disabled = true;
  renderI2sThumbStrip();
  $('i2sStatus').textContent = `Loaded ${i2sState.views.length} view${i2sState.views.length === 1 ? '' : 's'} — click ▶ Reconstruct SDF.`;
}

function resetI2sMonitorUI() {
  i2sState.lossHistory = [];
  i2sState.stageMarkers = [];
  i2sState.lastPreview = null;
  $('i2sStatStage').textContent = 'Idle';
  $('i2sStatIter').textContent = '0 / 0';
  $('i2sStatLoss').textContent = '—';
  $('i2sStatIoU').textContent = '—';
  $('i2sStatPsnr').textContent = '—';
  $('i2sStatTime').textContent = '0.0s';
  $('i2sProgBar').style.width = '0%';
  drawI2sLossSparkline();
  renderI2sPreviewCanvases();
}

function openImg2SdfModal() {
  const bones = getRigBones(state.curRig);
  const sel = $('i2sBone');
  if (sel) {
    sel.innerHTML = bones.map((b, i) => `<option value="${i}" ${i === state.selBone ? 'selected' : ''}>${b.name}</option>`).join('');
  }
  drawI2sLossSparkline();
  renderI2sPreviewCanvases();
  $('modalImg2Sdf').classList.add('open');
}

function closeImg2SdfModal() {
  if (i2sState.running && i2sState.abortCtrl) {
    i2sState.abortCtrl.abort();
  }
  $('modalImg2Sdf').classList.remove('open');
}

function bindImg2SdfModal() {
  // Populate demo preset selector from DEMO_PRESETS
  const presetSel = $('i2sDemoPreset');
  if (presetSel && Array.isArray(DEMO_PRESETS)) {
    presetSel.innerHTML = DEMO_PRESETS.map((p) =>
      `<option value="${p.id}" title="${p.desc || ''}">${p.name}${p.desc ? ' — ' + p.desc : ''}</option>`
    ).join('');
  }

  const drop = $('i2sDropZone');
  const inp = $('i2sFileInput');
  drop.onclick = () => inp.click();
  inp.onchange = () => {
    if (inp.files?.length) addUploadedImageFiles(inp.files);
    inp.value = '';
  };
  drop.ondragover = (e) => { e.preventDefault(); drop.style.background = 'rgba(5,217,232,0.14)'; };
  drop.ondragleave = () => { drop.style.background = '#040812'; };
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.style.background = '#040812';
    if (e.dataTransfer?.files?.length) addUploadedImageFiles(e.dataTransfer.files);
  };

  $('btnI2sClear').onclick = () => {
    if (i2sState.running) return;
    i2sState.mode = 'none';
    i2sState.rawSources = [];
    i2sState.rawViews = [];
    i2sState.views = [];
    i2sState.selectedView = 0;
    i2sState.lastResult = null;
    $('btnI2sApply').disabled = true;
    resetI2sMonitorUI();
    renderI2sThumbStrip();
    $('i2sStatus').textContent = 'Cleared all views.';
  };

  $('btnI2sLoadDemo').onclick = () => {
    if (i2sState.running) return;
    const presetId = $('i2sDemoPreset').value || DEMO_PRESETS?.[0]?.id;
    if (!presetId) return;
    const elev = parseFloat($('i2sElevation').value) || 18;
    try {
      const views = generateDemoViews(presetId, {
        numViews: 12,
        size: 128,
        elevationDeg: elev,
        distance: 2.6,
        fovDeg: 42,
      });
      i2sState.mode = 'demo';
      i2sState.rawSources = [];
      i2sState.rawViews = [];
      i2sState.views = views;
      i2sState.selectedView = 0;
      i2sState.lastResult = null;
      $('btnI2sApply').disabled = true;
      $('i2sVolId').value = `sdf_${presetId.replace(/[^a-zA-Z0-9_\-]/g, '_')}`;
      resetI2sMonitorUI();
      renderI2sThumbStrip();
      $('i2sStatus').textContent = `Loaded ${views.length} synthetic multi-view targets for "${presetId}" — click ▶ Reconstruct SDF.`;
      toast(`Loaded ${views.length} demo views (${presetId})`, 'ok');
    } catch (err) {
      $('i2sStatus').textContent = 'Demo load error: ' + err.message;
      toast('Demo load error: ' + err.message, 'err');
    }
  };

  $('i2sLayout').onchange = () => {
    if (i2sState.mode === 'upload') {
      rebuildUploadedCameraViews();
      renderI2sThumbStrip();
    }
  };
  $('i2sElevation').onchange = () => {
    if (i2sState.mode === 'upload') {
      rebuildUploadedCameraViews();
      renderI2sThumbStrip();
    }
  };
  $('i2sBgMode').onchange = () => reextractUploadedViews();
  $('i2sThreshold').onchange = () => reextractUploadedViews();

  $('i2sEpsScale').oninput = (e) => {
    $('i2sEpsVal').textContent = parseFloat(e.target.value).toFixed(1);
  };
  $('i2sShowDiff').onchange = () => renderI2sPreviewCanvases();

  $('btnI2sClose').onclick = closeImg2SdfModal;
  $('btnI2sCloseX').onclick = closeImg2SdfModal;

  $('btnI2sStop').onclick = () => {
    if (i2sState.abortCtrl) {
      i2sState.abortCtrl.abort();
      $('i2sStatus').textContent = 'Stopping optimization…';
    }
  };

  $('btnI2sRun').onclick = async () => {
    if (i2sState.running) return;
    if (!vp?.device) {
      toast('WebGPU device unavailable', 'err');
      return;
    }
    if (!i2sState.views.length) {
      toast('Load images or click Load Demo Views first', 'err');
      return;
    }

    const targetRes = parseInt($('i2sRes').value, 10) || 64;
    const quality = $('i2sQuality').value || 'balanced';
    const epsilonScale = parseFloat($('i2sEpsScale').value) || 2.0;
    const eikonalWeight = Math.max(0, parseFloat($('i2sEikonal').value) || 0.08);

    i2sState.running = true;
    i2sState.lastResult = null;
    i2sState.abortCtrl = new AbortController();
    resetI2sMonitorUI();
    $('btnI2sRun').disabled = true;
    $('btnI2sStop').disabled = false;
    $('btnI2sApply').disabled = true;
    $('i2sStatus').textContent = `Initializing coarse-to-fine WebGPU differentiable SDF (${targetRes}³, ${quality})…`;

    const optimizer = createImageToSdfOptimizer(vp.device);
    let lastStageKey = '';
    try {
      const result = await optimizer.reconstruct({
        views: i2sState.views,
        targetRes,
        quality,
        epsilonScale,
        eikonalWeight,
        signal: i2sState.abortCtrl.signal,
        onProgress: (info) => {
          const stageLbl = info.res ? `${info.res}³` : (info.stage || 'Opt');
          if (stageLbl !== lastStageKey) {
            lastStageKey = stageLbl;
            i2sState.stageMarkers.push({ idx: i2sState.lossHistory.length, label: stageLbl });
          }
          if (Number.isFinite(info.loss)) {
            i2sState.lossHistory.push(info.loss);
          }
          const pct = info.totalSteps > 0 ? Math.min(100, Math.round((info.step / info.totalSteps) * 100)) : 0;
          $('i2sStatStage').textContent = info.stage ? `${info.stage} (${info.res}³)` : `${info.res}³`;
          $('i2sStatIter').textContent = `${info.step} / ${info.totalSteps}`;
          $('i2sStatLoss').textContent = Number.isFinite(info.loss) ? info.loss.toFixed(4) : '—';
          $('i2sStatIoU').textContent = Number.isFinite(info.maskIoU) ? `${(info.maskIoU * 100).toFixed(1)}%` : '—';
          $('i2sStatPsnr').textContent = Number.isFinite(info.psnr) ? `${info.psnr.toFixed(1)} dB` : '—';
          $('i2sStatTime').textContent = `${((info.elapsedMs || 0) / 1000).toFixed(1)}s`;
          $('i2sProgBar').style.width = `${pct}%`;
          $('i2sStatus').textContent = `Optimizing ${info.res}³ SDF — step ${info.step}/${info.totalSteps} · IoU ${((info.maskIoU || 0) * 100).toFixed(1)}%`;

          if (info.predRgba && info.targetRgba) {
            i2sState.lastPreview = {
              predRgba: info.predRgba,
              targetRgba: info.targetRgba,
              size: info.previewSize || 128,
              viewIdx: info.previewViewIdx ?? 0,
            };
            renderI2sPreviewCanvases();
          }
          drawI2sLossSparkline();
        },
      });

      if (result) {
        i2sState.lastResult = result;
        if (Array.isArray(result.lossHistory) && result.lossHistory.length > i2sState.lossHistory.length) {
          i2sState.lossHistory = result.lossHistory
            .map((v) => (typeof v === 'number' ? v : v?.loss))
            .filter(Number.isFinite);
          drawI2sLossSparkline();
        }
        const dtSec = ((result.elapsedMs || 0) / 1000).toFixed(2);
        const iouPct = ((result.finalIoU || 0) * 100).toFixed(1);
        $('i2sStatStage').textContent = `Done (${result.res}³)`;
        $('i2sStatLoss').textContent = Number.isFinite(result.finalLoss) ? result.finalLoss.toFixed(4) : $('i2sStatLoss').textContent;
        $('i2sStatIoU').textContent = `${iouPct}%`;
        $('i2sStatTime').textContent = `${dtSec}s`;
        $('i2sProgBar').style.width = '100%';
        $('i2sStatus').textContent = `Reconstructed ${result.res}³ SDF in ${dtSec}s · IoU ${iouPct}% · Ready to save & add to rig!`;
        $('btnI2sApply').disabled = false;
        toast(`Reconstructed ${result.res}³ SDF (IoU ${iouPct}%) in ${dtSec}s!`, 'ok');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || i2sState.abortCtrl?.signal?.aborted) {
        $('i2sStatus').textContent = 'Reconstruction stopped by user.';
        toast('Reconstruction stopped');
      } else {
        $('i2sStatus').textContent = 'Reconstruction error: ' + err.message;
        toast('Image → SDF error: ' + err.message, 'err');
        console.error(err);
      }
    } finally {
      try { optimizer.destroy(); } catch (_) {}
      i2sState.running = false;
      i2sState.abortCtrl = null;
      $('btnI2sRun').disabled = false;
      $('btnI2sStop').disabled = true;
    }
  };

  $('btnI2sApply').onclick = async () => {
    const res = i2sState.lastResult;
    if (!res || !vp?.atlas) return;
    const volId = ($('i2sVolId').value || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    if (!volId) { toast('Enter a Volume ID', 'err'); return; }
    const boneIdx = parseInt($('i2sBone').value, 10) || 0;
    const scaleM = Math.max(0.05, parseFloat($('i2sScale').value) || 0.35);

    $('btnI2sApply').disabled = true;
    try {
      const bin = res.arrayBuffer || encodeSDF3D(res);
      const resp = await fetch('/api/sdf/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Sdf-Id': volId },
        body: bin,
      });
      if (!resp.ok) throw new Error('Server save failed');

      vp.atlas.setVolume(volId, res);
      if (!state.volumes.includes(volId)) state.volumes.push(volId);
      addVolumePrimitive(volId, scaleM, boneIdx);
      $('modalImg2Sdf').classList.remove('open');
      toast(`Saved "${volId}" (${res.res}³) & added to rig!`, 'ok');
    } catch (err) {
      $('i2sStatus').textContent = 'Save error: ' + err.message;
      toast('Save error: ' + err.message, 'err');
      $('btnI2sApply').disabled = false;
    }
  };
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
