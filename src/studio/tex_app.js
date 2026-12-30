// SHAPE//TEX Studio UI Controller — binds WebGPU seamless texture engine,
// 2D tile/channel inspector, 3D interactive triplanar preview, cyberpunk presets,
// and assets/textures/ library CRUD via tools/serve.py.

import {
  GENERATORS,
  GENERATOR_BY_ID,
  OVERLAYS,
  DEFAULT_PARAMS,
  TEX_PRESETS,
  createTextureStudioEngine,
} from './tex_gen.js';

const $ = (id) => document.getElementById(id);

const state = {
  params: { ...DEFAULT_PARAMS, ...TEX_PRESETS[0].params },
  activePresetId: TEX_PRESETS[0].id,
  activeLibId: null,
  resolution: 256,
  viewMode: 'split', // 'split' | '2d' | '3d'
  tiles: 2,          // 1 | 2
  showGuides: true,
  channel: 0,        // 0=albedo, 1=height, 2=normal, 3=rough, 4=ao
  shape: 0,          // 0=sphere, 1=box, 2=cyl, 3=torus
  lighting: 0,       // 0=neon, 1=neutral, 2=warm
  autoSpin: true,
  textures: [],
  busy: false,
};

let engine = null;
let dirtySynth = true;
let dirty2D = true;
let toastTimer = null;

function toast(msg, kind = '') {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 2800);
}

function sanitizeTexId(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_\-]/g, '')
    .slice(0, 64);
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

// ---- Populate Static Dropdowns & Presets ----
function populateSelectors() {
  const selGen = $('selGenerator');
  selGen.innerHTML = GENERATORS.map(
    (g) => `<option value="${g.id}">${g.name}</option>`
  ).join('');

  const selOv = $('selOverlay');
  selOv.innerHTML = OVERLAYS.map(
    (o) => `<option value="${o.id}">${o.name}</option>`
  ).join('');
}

function renderPresetGallery() {
  $('presetCount').textContent = String(TEX_PRESETS.length);
  const host = $('presetList');
  host.innerHTML = '';
  for (const preset of TEX_PRESETS) {
    const p = preset.params;
    const gen = GENERATOR_BY_ID[p.generator];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-card' + (state.activePresetId === preset.id && !state.activeLibId ? ' active' : '');
    btn.dataset.preset = preset.id;
    btn.innerHTML = `
      <div class="preset-swatches">
        <span style="background:${p.colorA}"></span>
        <span style="background:${p.colorB}"></span>
        <span style="background:${p.colorAccent}"></span>
      </div>
      <div class="preset-info">
        <div class="preset-name">${preset.name}</div>
        <div class="preset-meta">
          <span>${gen ? gen.name : p.generator}</span>
          <span class="preset-tag">${preset.tag}</span>
        </div>
      </div>
    `;
    btn.addEventListener('click', () => applyPreset(preset));
    host.appendChild(btn);
  }
}

function applyPreset(preset) {
  state.params = { ...DEFAULT_PARAMS, ...preset.params };
  state.activePresetId = preset.id;
  state.activeLibId = null;
  $('inpSaveId').value = preset.id;
  updateLibPreviewBanner();
  syncControlsFromState();
  renderPresetGallery();
  renderLibraryList();
  markDirty();
  toast(`Preset: ${preset.name}`);
}

// ---- Sync Inspector Controls <-> State ----
function syncControlsFromState() {
  const p = state.params;
  $('selGenerator').value = p.generator;
  const gen = GENERATOR_BY_ID[p.generator];
  $('genDesc').textContent = gen ? gen.desc : '';
  $('inpSeed').value = String(p.seed);

  $('rngScale').value = String(p.scale);
  $('valScale').textContent = `${p.scale}×`;
  $('rngDetail').value = String(p.detail);
  $('valDetail').textContent = Number(p.detail).toFixed(2);
  $('rngContrast').value = String(p.contrast);
  $('valContrast').textContent = Number(p.contrast).toFixed(2);
  $('rngBump').value = String(p.bumpStrength);
  $('valBump').textContent = Number(p.bumpStrength).toFixed(2);

  $('colA').value = p.colorA;
  $('hexA').textContent = p.colorA.toLowerCase();
  $('colB').value = p.colorB;
  $('hexB').textContent = p.colorB.toLowerCase();
  $('colAccent').value = p.colorAccent;
  $('hexAccent').textContent = p.colorAccent.toLowerCase();
  $('rngAccentGlow').value = String(p.accentGlow);
  $('valAccentGlow').textContent = Number(p.accentGlow).toFixed(2);

  $('rngScratches').value = String(p.scratches);
  $('valScratches').textContent = Number(p.scratches).toFixed(2);
  $('rngGrime').value = String(p.grime);
  $('valGrime').textContent = Number(p.grime).toFixed(2);
  $('rngRust').value = String(p.rust);
  $('valRust').textContent = Number(p.rust).toFixed(2);
  $('rngEdgeWear').value = String(p.edgeWear);
  $('valEdgeWear').textContent = Number(p.edgeWear).toFixed(2);
  $('rngGrain').value = String(p.grain);
  $('valGrain').textContent = Number(p.grain).toFixed(2);

  $('selOverlay').value = p.overlay;
  $('rngOverlayStr').value = String(p.overlayStrength);
  $('valOverlayStr').textContent = Number(p.overlayStrength).toFixed(2);

  $('selRes').value = String(state.resolution);
}

function exitLibraryPreviewIfActive() {
  if (!state.activeLibId) return;
  state.activeLibId = null;
  updateLibPreviewBanner();
  renderLibraryList();
  renderPresetGallery();
}

function updateLibPreviewBanner() {
  const banner = $('libPreviewBanner');
  const badge = $('inspModeBadge');
  if (state.activeLibId) {
    banner.classList.add('show');
    $('libPreviewName').textContent = state.activeLibId;
    badge.textContent = 'LIB PREVIEW';
    badge.style.color = 'var(--hot)';
  } else {
    banner.classList.remove('show');
    badge.textContent = 'LIVE GPU';
    badge.style.color = 'var(--green)';
  }
}

function markDirty() {
  dirtySynth = true;
  dirty2D = true;
}

function setParam(key, val) {
  exitLibraryPreviewIfActive();
  state.params[key] = val;
  state.activePresetId = null;
  markDirty();
}

function bindInspectorControls() {
  $('selGenerator').addEventListener('change', (e) => {
    const genId = e.target.value;
    setParam('generator', genId);
    const gen = GENERATOR_BY_ID[genId];
    $('genDesc').textContent = gen ? gen.desc : '';
    renderPresetGallery();
  });

  $('inpSeed').addEventListener('input', (e) => {
    const v = Math.max(0, Math.min(999999, Math.floor(Number(e.target.value) || 0)));
    setParam('seed', v);
  });

  const randomizeSeed = () => {
    const next = Math.floor(Math.random() * 99999) + 1;
    $('inpSeed').value = String(next);
    setParam('seed', next);
    toast(`Seed #${next}`);
  };
  $('btnRandomSeed').addEventListener('click', randomizeSeed);
  $('btnRandomSeedTop').addEventListener('click', randomizeSeed);

  const bindRange = (id, valId, key, fmt, parse = parseFloat) => {
    const el = $(id);
    const out = $(valId);
    el.addEventListener('input', () => {
      const v = parse(el.value);
      out.textContent = fmt(v);
      setParam(key, v);
    });
  };

  bindRange('rngScale', 'valScale', 'scale', (v) => `${v}×`, (s) => Math.max(1, Math.min(12, parseInt(s, 10) || 1)));
  bindRange('rngDetail', 'valDetail', 'detail', (v) => v.toFixed(2));
  bindRange('rngContrast', 'valContrast', 'contrast', (v) => v.toFixed(2));
  bindRange('rngBump', 'valBump', 'bumpStrength', (v) => v.toFixed(2));
  bindRange('rngAccentGlow', 'valAccentGlow', 'accentGlow', (v) => v.toFixed(2));
  bindRange('rngScratches', 'valScratches', 'scratches', (v) => v.toFixed(2));
  bindRange('rngGrime', 'valGrime', 'grime', (v) => v.toFixed(2));
  bindRange('rngRust', 'valRust', 'rust', (v) => v.toFixed(2));
  bindRange('rngEdgeWear', 'valEdgeWear', 'edgeWear', (v) => v.toFixed(2));
  bindRange('rngGrain', 'valGrain', 'grain', (v) => v.toFixed(2));
  bindRange('rngOverlayStr', 'valOverlayStr', 'overlayStrength', (v) => v.toFixed(2));

  const bindColor = (id, hexId, key) => {
    const el = $(id);
    const out = $(hexId);
    el.addEventListener('input', () => {
      out.textContent = el.value.toLowerCase();
      setParam(key, el.value);
    });
  };
  bindColor('colA', 'hexA', 'colorA');
  bindColor('colB', 'hexB', 'colorB');
  bindColor('colAccent', 'hexAccent', 'colorAccent');

  $('selOverlay').addEventListener('change', (e) => {
    const ov = e.target.value;
    setParam('overlay', ov);
    if (ov !== 'none' && Number(state.params.overlayStrength) < 0.05) {
      state.params.overlayStrength = 0.45;
      $('rngOverlayStr').value = '0.45';
      $('valOverlayStr').textContent = '0.45';
    }
  });

  $('btnResetWeather').addEventListener('click', () => {
    exitLibraryPreviewIfActive();
    state.params.scratches = 0;
    state.params.grime = 0;
    state.params.rust = 0;
    state.params.edgeWear = 0;
    state.params.grain = 0;
    syncControlsFromState();
    markDirty();
    toast('Weathering cleared');
  });

  $('selRes').addEventListener('change', (e) => {
    state.resolution = parseInt(e.target.value, 10) === 512 ? 512 : 256;
    if (!state.activeLibId) markDirty();
  });
}

// ---- Viewport Layout, 2D Controls & 3D Orbit ----
function setViewMode(mode) {
  state.viewMode = mode;
  const split = $('vpSplit');
  split.classList.remove('mode-2d', 'mode-3d');
  if (mode === '2d') split.classList.add('mode-2d');
  if (mode === '3d') split.classList.add('mode-3d');

  $('btnViewSplit').classList.toggle('active', mode === 'split');
  $('btnView2D').classList.toggle('active', mode === '2d');
  $('btnView3D').classList.toggle('active', mode === '3d');
  requestAnimationFrame(() => {
    resizeCanvases();
    dirty2D = true;
  });
}

function resizeCanvases() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const c2 = $('canvas2d');
  const c3 = $('canvas3d');
  if (c2 && state.viewMode !== '3d') {
    const w = Math.max(2, Math.floor(c2.clientWidth * dpr));
    const h = Math.max(2, Math.floor(c2.clientHeight * dpr));
    if (c2.width !== w || c2.height !== h) {
      c2.width = w;
      c2.height = h;
      dirty2D = true;
    }
  }
  if (c3 && state.viewMode !== '2d') {
    const w = Math.max(2, Math.floor(c3.clientWidth * dpr));
    const h = Math.max(2, Math.floor(c3.clientHeight * dpr));
    if (c3.width !== w || c3.height !== h) {
      c3.width = w;
      c3.height = h;
    }
  }
}

function bindViewportControls() {
  $('btnViewSplit').addEventListener('click', () => setViewMode('split'));
  $('btnView2D').addEventListener('click', () => setViewMode('2d'));
  $('btnView3D').addEventListener('click', () => setViewMode('3d'));

  $('btnTile1').addEventListener('click', () => {
    state.tiles = 1;
    $('btnTile1').classList.add('active');
    $('btnTile2').classList.remove('active');
    dirty2D = true;
  });
  $('btnTile2').addEventListener('click', () => {
    state.tiles = 2;
    $('btnTile2').classList.add('active');
    $('btnTile1').classList.remove('active');
    dirty2D = true;
  });
  $('btnGuides').addEventListener('click', () => {
    state.showGuides = !state.showGuides;
    $('btnGuides').classList.toggle('active', state.showGuides);
    dirty2D = true;
  });

  $('channelBtns').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-ch]');
    if (!btn) return;
    state.channel = parseInt(btn.dataset.ch, 10) || 0;
    for (const b of $('channelBtns').querySelectorAll('button[data-ch]')) {
      b.classList.toggle('active', b === btn);
    }
    dirty2D = true;
  });

  $('shapeBtns').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-shape]');
    if (!btn) return;
    state.shape = parseInt(btn.dataset.shape, 10) || 0;
    for (const b of $('shapeBtns').querySelectorAll('button[data-shape]')) {
      b.classList.toggle('active', b === btn);
    }
  });

  $('selLighting').addEventListener('change', (e) => {
    state.lighting = parseInt(e.target.value, 10) || 0;
  });

  $('btnSpin').addEventListener('click', () => {
    state.autoSpin = !state.autoSpin;
    $('btnSpin').classList.toggle('active', state.autoSpin);
  });

  const resetCam = () => {
    if (!engine) return;
    engine.cam.yaw = 0.55;
    engine.cam.pitch = 0.28;
    engine.cam.dist = 2.85;
  };
  $('btnResetCam').addEventListener('click', resetCam);

  // 3D Orbit Drag & Wheel Zoom
  const c3 = $('canvas3d');
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  c3.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    c3.classList.add('dragging');
    c3.setPointerCapture(e.pointerId);
  });
  c3.addEventListener('pointermove', (e) => {
    if (!dragging || !engine) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    engine.cam.yaw -= dx * 0.009;
    engine.cam.pitch = Math.max(-1.35, Math.min(1.35, engine.cam.pitch + dy * 0.008));
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    c3.classList.remove('dragging');
    try { c3.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  c3.addEventListener('pointerup', endDrag);
  c3.addEventListener('pointercancel', endDrag);

  c3.addEventListener('wheel', (e) => {
    if (!engine) return;
    e.preventDefault();
    engine.cam.dist = Math.max(1.5, Math.min(5.2, engine.cam.dist * (1 + e.deltaY * 0.0012)));
  }, { passive: false });

  c3.addEventListener('dblclick', resetCam);

  $('btnExitLibPreview').addEventListener('click', () => {
    exitLibraryPreviewIfActive();
    markDirty();
  });
}

// ---- Texture Library (GET /api/textures, POST /api/textures/upload, POST /api/textures/delete) ----
async function refreshLibrary() {
  try {
    const r = await fetch('/api/textures', { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      state.textures = data.textures || [];
      renderLibraryList();
      return;
    }
  } catch (_) {}

  // Fallback to static index.json if API isn't running
  try {
    const r = await fetch('assets/textures/index.json', { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      state.textures = data.textures || [];
      renderLibraryList();
    }
  } catch (_) {}
}

function renderLibraryList() {
  $('texCount').textContent = String(state.textures.length);
  const host = $('texLibList');
  host.innerHTML = '';
  if (!state.textures.length) {
    host.innerHTML = '<div class="lib-empty">No textures in assets/textures/ yet.<br/>Generate &amp; click Save!</div>';
    return;
  }

  for (const tex of state.textures) {
    const row = document.createElement('div');
    row.className = 'lib-row' + (state.activeLibId === tex.id ? ' active' : '');
    const bust = tex.mtime || Date.now();
    const imgUrl = `${tex.file}?v=${bust}`;

    const thumb = document.createElement('img');
    thumb.className = 'lib-thumb';
    thumb.src = imgUrl;
    thumb.alt = tex.id;
    thumb.loading = 'lazy';

    const info = document.createElement('div');
    info.className = 'lib-info';
    info.innerHTML = `
      <div class="lib-id" title="${tex.id}">${tex.id}</div>
      <div class="lib-meta">${formatBytes(tex.size)}</div>
    `;

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'lib-del';
    delBtn.title = `Delete ${tex.id}`;
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteLibraryTexture(tex.id);
    });

    row.appendChild(thumb);
    row.appendChild(info);
    row.appendChild(delBtn);

    row.addEventListener('click', () => previewLibraryTexture(tex, imgUrl));
    host.appendChild(row);
  }
}

async function previewLibraryTexture(tex, imgUrl) {
  if (!engine) return;
  try {
    await engine.loadExternalImage(imgUrl, Number(state.params.bumpStrength || 1.4));
    state.activeLibId = tex.id;
    $('inpSaveId').value = tex.id;
    updateLibPreviewBanner();
    renderLibraryList();
    renderPresetGallery();
    dirtySynth = false;
    dirty2D = true;
    toast(`Previewing ${tex.id} on 2D + 3D mesh`);
  } catch (err) {
    toast(`Failed to load ${tex.id}: ${err.message}`, 'err');
  }
}

async function deleteLibraryTexture(id) {
  if (!window.confirm(`Delete texture "${id}" from assets/textures/? (A backup is kept in assets/.studio_backup/)`)) {
    return;
  }
  try {
    const r = await fetch('/api/textures/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${r.status}`);
    }
    state.textures = data.textures || state.textures.filter((t) => t.id !== id);
    if (state.activeLibId === id) {
      state.activeLibId = null;
      updateLibPreviewBanner();
      markDirty();
    }
    renderLibraryList();
    toast(`Deleted "${id}"`, 'ok');
  } catch (err) {
    toast(`Delete failed: ${err.message}`, 'err');
  }
}

// ---- Save to assets/textures/ & Download PNG ----
async function saveToServer() {
  if (!engine || state.busy) return;
  const id = sanitizeTexId($('inpSaveId').value);
  if (!id) {
    toast('Enter a valid Texture ID (letters, digits, _ or -)', 'err');
    $('inpSaveId').focus();
    return;
  }
  $('inpSaveId').value = id;
  state.busy = true;
  try {
    const blob = await engine.exportPNG(state.resolution);
    const buf = await blob.arrayBuffer();
    const r = await fetch('/api/textures/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-Tex-Id': id,
        'X-Tex-Ext': '.png',
      },
      body: buf,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${r.status}`);
    }
    state.textures = data.textures || state.textures;
    renderLibraryList();
    toast(`Saved ${data.file} (${formatBytes(data.size)})`, 'ok');
  } catch (err) {
    toast(`Save failed: ${err.message}`, 'err');
  } finally {
    state.busy = false;
  }
}

async function downloadPNG(normal = false) {
  if (!engine || state.busy) return;
  const id = sanitizeTexId($('inpSaveId').value) || state.params.generator;
  state.busy = true;
  try {
    const blob = normal
      ? await engine.exportNormalPNG(state.resolution)
      : await engine.exportPNG(state.resolution);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = normal ? `${id}_normal_${state.resolution}.png` : `${id}_${state.resolution}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Downloaded ${a.download}`, 'ok');
  } catch (err) {
    toast(`Export failed: ${err.message}`, 'err');
  } finally {
    state.busy = false;
  }
}

function bindExportActions() {
  $('btnSaveTex').addEventListener('click', saveToServer);
  $('btnSaveTexTop').addEventListener('click', saveToServer);
  $('btnDownloadPng').addEventListener('click', () => downloadPNG(false));
  $('btnDownloadPngTop').addEventListener('click', () => downloadPNG(false));
  $('btnDownloadNormalTop').addEventListener('click', () => downloadPNG(true));
  $('btnRefreshLib').addEventListener('click', () => {
    refreshLibrary().then(() => toast('Texture library refreshed'));
  });
}

// ---- Main Animation Loop ----
let lastTs = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (!engine) return;
  const dt = Math.min(0.05, lastTs ? (ts - lastTs) / 1000 : 0.016);
  lastTs = ts;

  if (dirtySynth && !state.activeLibId) {
    // Synthesize at 512px for crisp live studio inspection (or selected resolution)
    const liveRes = Math.max(state.resolution, 512);
    engine.synthesize(state.params, liveRes);
    dirtySynth = false;
    dirty2D = true;
  }

  if (state.viewMode !== '3d' && dirty2D) {
    engine.render2D({
      tiles: state.tiles,
      channel: state.channel,
      showGuides: state.showGuides,
    });
    dirty2D = false;
  }

  if (state.viewMode !== '2d') {
    if (state.autoSpin) {
      engine.cam.yaw += dt * 0.42;
    }
    engine.render3D({
      time: ts * 0.001,
      shape: state.shape,
      lighting: state.lighting,
      uvScale: 0.72,
    });
  }
}

// ---- Boot ----
async function init() {
  populateSelectors();
  renderPresetGallery();
  syncControlsFromState();
  bindInspectorControls();
  bindViewportControls();
  bindExportActions();
  refreshLibrary();

  const ro = new ResizeObserver(() => resizeCanvases());
  ro.observe($('vpSplit'));
  window.addEventListener('resize', resizeCanvases);
  window.addEventListener('beforeunload', () => {
    if (engine) engine.destroy();
  });

  try {
    resizeCanvases();
    engine = await createTextureStudioEngine($('canvas2d'), $('canvas3d'));
    // Check optional ?preset= or ?gen= query param
    const qs = new URLSearchParams(location.search);
    const qPreset = qs.get('preset');
    const qGen = qs.get('gen');
    if (qPreset) {
      const found = TEX_PRESETS.find((p) => p.id === qPreset);
      if (found) applyPreset(found);
    } else if (qGen && GENERATOR_BY_ID[qGen]) {
      state.params.generator = qGen;
      state.activePresetId = null;
      $('inpSaveId').value = qGen;
      syncControlsFromState();
      renderPresetGallery();
    }
    markDirty();
    requestAnimationFrame(frame);
  } catch (err) {
    const fatal = $('vpFatal');
    fatal.style.display = 'flex';
    fatal.innerHTML = `<div><h3>WebGPU Initialization Error</h3><pre style="color:#ffd2e0;white-space:pre-wrap;max-width:640px;text-align:left;">${String(err.message || err)}</pre></div>`;
  }
}

init();
