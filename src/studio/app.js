// SHAPE//STUDIO — Audio Asset Manager (SFX & Music)
// Supports live waveform editing, A/B take auditioning, non-destructive DSP
// (trim, auto-trim, fade, normalize, pitch, HPF/LPF, reverse), and direct
// Stable Audio 3 generation via /api/sa3/generate.

const $ = (s) => document.querySelector(s);

let audioCtx = null;
function getCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

const state = {
  sa3Url: 'http://100.84.53.81:8188',
  items: [],
  tab: 'sfx', // 'sfx' | 'music'
  category: 'All',
  search: '',
  selectedKey: null, // `${type}:${id}`
  takes: [], // [{ id, label, buffer, isCandidate, seed, prompt }]
  activeTakeIdx: 0,
  loop: false,
  playing: null, // { src, startedAt, offset, duration, rate }
  rafId: 0,
  generating: false,
  edits: defaultEdits(),
};

function defaultEdits() {
  return {
    trimStart: 0, // 0..1 fraction
    trimEnd: 1,   // 0..1 fraction
    fadeInMs: 2,
    fadeOutMs: 35,
    gainDb: 0,
    pitch: 1.0,
    hpf: 0,
    lpf: 20000,
    normalize: true,
    reverse: false,
  };
}

let toastTimer = 0;
function toast(msg, col = '#05d9e8') {
  const el = $('#toast');
  el.textContent = msg;
  el.style.borderColor = col;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function itemKey(it) { return `${it.type}:${it.id}`; }
function currentItem() { return state.items.find((x) => itemKey(x) === state.selectedKey) || null; }
function activeTake() { return state.takes[state.activeTakeIdx] || null; }

// ---- WAV PCM-16 Encoder (client-side after OfflineAudioContext render)
function encodeWav(audioBuf) {
  const nch = audioBuf.numberOfChannels;
  const sr = audioBuf.sampleRate;
  const len = audioBuf.length;
  const ab = new ArrayBuffer(44 + len * nch * 2);
  const dv = new DataView(ab);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + len * nch * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, nch, true);
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * nch * 2, true);
  dv.setUint16(32, nch * 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, len * nch * 2, true);
  const chans = [];
  for (let c = 0; c < nch; c++) chans.push(audioBuf.getChannelData(c));
  let pos = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < nch; c++) {
      let v = chans[c][i];
      if (v > 1) v = 1;
      else if (v < -1) v = -1;
      dv.setInt16(pos, Math.round(v * 32767), true);
      pos += 2;
    }
  }
  return ab;
}

// ---- Non-Destructive DSP Render (returns edited AudioBuffer)
async function renderEditedBuffer(srcBuf, ed, targetChCount = null) {
  if (!srcBuf) return null;
  const sr = srcBuf.sampleRate;
  const nch = targetChCount || srcBuf.numberOfChannels;
  const startSamp = Math.max(0, Math.min(srcBuf.length - 1, Math.floor(ed.trimStart * srcBuf.length)));
  const endSamp = Math.max(startSamp + 64, Math.min(srcBuf.length, Math.floor(ed.trimEnd * srcBuf.length)));
  const sliceLen = endSamp - startSamp;

  // Create trimmed + optionally reversed AudioBuffer
  const ctx = getCtx();
  const sliced = ctx.createBuffer(nch, sliceLen, sr);
  for (let c = 0; c < nch; c++) {
    const out = sliced.getChannelData(c);
    if (nch === 1 && srcBuf.numberOfChannels > 1) {
      const l = srcBuf.getChannelData(0), r = srcBuf.getChannelData(1);
      for (let i = 0; i < sliceLen; i++) {
        const si = ed.reverse ? (endSamp - 1 - i) : (startSamp + i);
        out[i] = 0.5 * (l[si] + r[si]);
      }
    } else {
      const inp = srcBuf.getChannelData(Math.min(c, srcBuf.numberOfChannels - 1));
      for (let i = 0; i < sliceLen; i++) {
        const si = ed.reverse ? (endSamp - 1 - i) : (startSamp + i);
        out[i] = inp[si];
      }
    }
  }

  // Render pitch + HPF/LPF + fade + gain through OfflineAudioContext
  const rate = Math.max(0.5, Math.min(2.0, ed.pitch || 1.0));
  const outLen = Math.max(64, Math.ceil(sliceLen / rate));
  const off = new OfflineAudioContext(nch, outLen, sr);
  const src = off.createBufferSource();
  src.buffer = sliced;
  src.playbackRate.value = rate;

  let node = src;
  if (ed.hpf > 10) {
    const f = off.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = ed.hpf;
    f.Q.value = 0.707;
    node.connect(f);
    node = f;
  }
  if (ed.lpf < 19800) {
    const f = off.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = ed.lpf;
    f.Q.value = 0.707;
    node.connect(f);
    node = f;
  }

  const g = off.createGain();
  const linGain = Math.pow(10, (ed.gainDb || 0) / 20);
  const outDur = outLen / sr;
  const fi = Math.min(outDur * 0.45, (ed.fadeInMs || 0) / 1000);
  const fo = Math.min(outDur * 0.45, (ed.fadeOutMs || 0) / 1000);
  if (fi > 0.0005) {
    g.gain.setValueAtTime(0.0001, 0);
    g.gain.linearRampToValueAtTime(linGain, fi);
  } else {
    g.gain.setValueAtTime(linGain, 0);
  }
  if (fo > 0.0005) {
    g.gain.setValueAtTime(linGain, Math.max(fi, outDur - fo));
    g.gain.linearRampToValueAtTime(0.0001, outDur);
  }
  node.connect(g);
  g.connect(off.destination);
  src.start(0);

  const rendered = await off.startRendering();
  if (ed.normalize) {
    let peak = 0;
    for (let c = 0; c < rendered.numberOfChannels; c++) {
      const d = rendered.getChannelData(c);
      for (let i = 0; i < d.length; i++) {
        const a = Math.abs(d[i]);
        if (a > peak) peak = a;
      }
    }
    if (peak > 1e-5) {
      const norm = 0.891 / peak; // -1 dBFS
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const d = rendered.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] = Math.max(-1, Math.min(1, d[i] * norm));
      }
    }
  }
  return rendered;
}

// ---- Playback
function stopPlayback() {
  if (state.playing) {
    try { state.playing.src.stop(); } catch (_) { /* */ }
    state.playing = null;
  }
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
  drawWaveform();
}

async function playAudio(raw = false, seekFrac = null) {
  const tk = activeTake();
  if (!tk || !tk.buffer) return;
  stopPlayback();
  const ctx = getCtx();
  const buf = raw ? tk.buffer : await renderEditedBuffer(tk.buffer, state.edits);
  if (!buf) return;

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = state.loop;
  src.connect(ctx.destination);

  let offset = 0;
  if (seekFrac !== null && !raw) {
    const span = Math.max(0.001, state.edits.trimEnd - state.edits.trimStart);
    const localF = Math.max(0, Math.min(0.99, (seekFrac - state.edits.trimStart) / span));
    offset = localF * buf.duration;
  } else if (seekFrac !== null && raw) {
    offset = Math.max(0, Math.min(buf.duration - 0.01, seekFrac * buf.duration));
  }

  state.playing = {
    src,
    startedAt: ctx.currentTime - offset,
    duration: buf.duration,
    raw,
    trimStart: raw ? 0 : state.edits.trimStart,
    trimEnd: raw ? 1 : state.edits.trimEnd,
  };
  src.onended = () => {
    if (state.playing && state.playing.src === src && !state.loop) {
      state.playing = null;
      drawWaveform();
    }
  };
  src.start(0, offset);
  tickPlayhead();
}

function tickPlayhead() {
  drawWaveform();
  if (state.playing) state.rafId = requestAnimationFrame(tickPlayhead);
}

// Quick audition directly from sidebar list row
async function quickPlayItem(it) {
  try {
    const ctx = getCtx();
    const resp = await fetch(`${encodeURI(it.file)}?t=${it.mtime || Date.now()}`);
    if (!resp.ok) return toast(`File missing: ${it.file}`, '#ff2a6d');
    const buf = await ctx.decodeAudioData(await resp.arrayBuffer());
    stopPlayback();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch (e) {
    toast(`Play error: ${e.message}`, '#ff2a6d');
  }
}

// ---- Waveform Rendering & Trim Handle Dragging
let dragMode = null; // 'start' | 'end' | null

function drawWaveform() {
  const wrap = $('#waveWrap');
  const canvas = $('#waveCanvas');
  if (!wrap || !canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = wrap.clientWidth || 600;
  const H = wrap.clientHeight || 156;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#050811';
  g.fillRect(0, 0, W, H);

  // Subtle grid lines
  g.strokeStyle = 'rgba(30, 48, 76, 0.45)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, H / 2); g.lineTo(W, H / 2);
  for (let i = 1; i < 8; i++) {
    const gx = Math.round((W * i) / 8) + 0.5;
    g.moveTo(gx, 0); g.lineTo(gx, H);
  }
  g.stroke();

  const tk = activeTake();
  if (!tk || !tk.buffer) {
    g.fillStyle = '#5a7090';
    g.font = '12px ui-monospace, Menlo, monospace';
    g.textAlign = 'center';
    g.fillText(tk ? 'Decoding audio…' : 'No audio loaded — click Generate New Take', W / 2, H / 2 + 4);
    return;
  }

  const buf = tk.buffer;
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
  const n = ch0.length;
  const ed = state.edits;
  const x0 = Math.round(ed.trimStart * W);
  const x1 = Math.round(ed.trimEnd * W);

  // Draw waveform bars
  const step = Math.max(1, Math.floor(n / W));
  for (let x = 0; x < W; x++) {
    const idx = Math.floor((x / W) * n);
    let mn = 0, mx = 0;
    const end = Math.min(n, idx + step);
    for (let i = idx; i < end; i++) {
      const si = ed.reverse ? (n - 1 - i) : i;
      const v = 0.5 * (ch0[si] + ch1[si]);
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    const inTrim = x >= x0 && x <= x1;
    const amp = Math.max(Math.abs(mn), Math.abs(mx));
    g.fillStyle = inTrim
      ? (tk.isCandidate ? `rgba(255, 208, 42, ${0.55 + amp * 0.45})` : `rgba(5, 217, 232, ${0.5 + amp * 0.5})`)
      : 'rgba(90, 112, 144, 0.28)';
    const yTop = H * 0.5 - mx * H * 0.46;
    const yBot = H * 0.5 - mn * H * 0.46;
    g.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
  }

  // Shaded trimmed-out curtains
  g.fillStyle = 'rgba(3, 5, 11, 0.58)';
  if (x0 > 0) g.fillRect(0, 0, x0, H);
  if (x1 < W) g.fillRect(x1, 0, W - x1, H);

  // Fade ramps overlay
  const trimDur = Math.max(0.001, (ed.trimEnd - ed.trimStart) * buf.duration);
  const fiPx = Math.min(x1 - x0, ((ed.fadeInMs / 1000) / trimDur) * (x1 - x0));
  const foPx = Math.min(x1 - x0, ((ed.fadeOutMs / 1000) / trimDur) * (x1 - x0));
  g.strokeStyle = 'rgba(57, 255, 138, 0.7)';
  g.lineWidth = 1.5;
  if (fiPx > 2) {
    g.beginPath(); g.moveTo(x0, H); g.lineTo(x0 + fiPx, 6); g.stroke();
  }
  if (foPx > 2) {
    g.beginPath(); g.moveTo(x1 - foPx, 6); g.lineTo(x1, H); g.stroke();
  }

  // Trim handles
  g.fillStyle = '#05d9e8';
  g.fillRect(x0 - 1, 0, 2, H);
  g.fillRect(x0, 0, 10, 14);
  g.fillStyle = '#ff2a6d';
  g.fillRect(x1 - 1, 0, 2, H);
  g.fillRect(x1 - 10, 0, 10, 14);

  // Playhead
  if (state.playing && audioCtx) {
    let elapsed = audioCtx.currentTime - state.playing.startedAt;
    if (state.loop && state.playing.duration > 0) elapsed %= state.playing.duration;
    const frac = Math.max(0, Math.min(1, elapsed / Math.max(0.001, state.playing.duration)));
    const px = (state.playing.trimStart + frac * (state.playing.trimEnd - state.playing.trimStart)) * W;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke();
  }

  // Time labels
  g.fillStyle = 'rgba(226, 236, 248, 0.75)';
  g.font = '10.5px ui-monospace, Menlo, monospace';
  g.textAlign = 'left';
  g.fillText(`${(ed.trimStart * buf.duration).toFixed(3)}s`, Math.min(W - 60, x0 + 14), 12);
  g.textAlign = 'right';
  g.fillText(`${(ed.trimEnd * buf.duration).toFixed(3)}s`, Math.max(60, x1 - 14), 12);
}

function setupWaveformPointer() {
  const wrap = $('#waveWrap');
  const fracAt = (ev) => {
    const r = wrap.getBoundingClientRect();
    return Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
  };
  wrap.addEventListener('pointerdown', (ev) => {
    const tk = activeTake();
    if (!tk || !tk.buffer) return;
    const f = fracAt(ev);
    const tol = 14 / Math.max(1, wrap.clientWidth);
    if (Math.abs(f - state.edits.trimStart) <= tol) {
      dragMode = 'start';
      wrap.setPointerCapture(ev.pointerId);
    } else if (Math.abs(f - state.edits.trimEnd) <= tol) {
      dragMode = 'end';
      wrap.setPointerCapture(ev.pointerId);
    } else {
      playAudio(false, f);
    }
  });
  wrap.addEventListener('pointermove', (ev) => {
    if (!dragMode) return;
    const f = fracAt(ev);
    if (dragMode === 'start') {
      state.edits.trimStart = Math.min(f, state.edits.trimEnd - 0.01);
    } else {
      state.edits.trimEnd = Math.max(f, state.edits.trimStart + 0.01);
    }
    syncEditorControls();
    drawWaveform();
  });
  wrap.addEventListener('pointerup', () => { dragMode = null; });
}

// ---- Auto-Trim Silence (< 2ms pre-attack, dead tail removed)
function autoTrimSilence() {
  const tk = activeTake();
  if (!tk || !tk.buffer) return;
  const buf = tk.buffer;
  const n = buf.length;
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(Math.abs(ch0[i]), Math.abs(ch1[i]));
    if (a > peak) peak = a;
  }
  if (peak < 1e-4) return toast('Clip appears silent', '#ff2a6d');

  const onsetThr = peak * 0.04;
  let s = 0;
  for (let i = 0; i < n; i++) {
    if (Math.max(Math.abs(ch0[i]), Math.abs(ch1[i])) >= onsetThr) {
      s = Math.max(0, i - Math.floor(buf.sampleRate * 0.002));
      break;
    }
  }
  const tailThr = peak * 0.005;
  let e = n;
  for (let i = n - 1; i > s + Math.floor(buf.sampleRate * 0.08); i--) {
    if (Math.max(Math.abs(ch0[i]), Math.abs(ch1[i])) >= tailThr) {
      e = Math.min(n, i + Math.floor(buf.sampleRate * 0.045));
      break;
    }
  }
  state.edits.trimStart = s / n;
  state.edits.trimEnd = e / n;
  state.edits.fadeInMs = 2;
  state.edits.fadeOutMs = 35;
  syncEditorControls();
  drawWaveform();
  toast(`Auto-trimmed to ${((e - s) / buf.sampleRate).toFixed(3)}s`, '#ffd02a');
}

// ---- UI Sync
function syncEditorControls() {
  const tk = activeTake();
  const dur = tk && tk.buffer ? tk.buffer.duration : 1;
  const ed = state.edits;
  $('#edTrimStart').value = ed.trimStart.toFixed(3);
  $('#edTrimEnd').value = ed.trimEnd.toFixed(3);
  $('#valTrimStart').textContent = `${(ed.trimStart * dur).toFixed(3)}s`;
  $('#valTrimEnd').textContent = `${(ed.trimEnd * dur).toFixed(3)}s`;
  const outDur = Math.max(0.01, ((ed.trimEnd - ed.trimStart) * dur) / (ed.pitch || 1));
  $('#trimReadout').innerHTML = `Output: <b>${outDur.toFixed(3)}s</b>`;
  $('#edFadeIn').value = ed.fadeInMs;
  $('#valFadeIn').textContent = `${ed.fadeInMs} ms`;
  $('#edFadeOut').value = ed.fadeOutMs;
  $('#valFadeOut').textContent = `${ed.fadeOutMs} ms`;
  $('#edGain').value = ed.gainDb;
  $('#valGain').textContent = `${ed.gainDb > 0 ? '+' : ''}${Number(ed.gainDb).toFixed(1)} dB`;
  $('#edPitch').value = ed.pitch;
  $('#valPitch').textContent = `${Number(ed.pitch).toFixed(2)}×`;
  $('#edHpf').value = ed.hpf;
  $('#valHpf').textContent = ed.hpf > 0 ? `${ed.hpf} Hz` : 'Off';
  $('#edLpf').value = ed.lpf;
  $('#valLpf').textContent = ed.lpf < 19800 ? `${ed.lpf} Hz` : 'Off';
  $('#edNormalize').checked = !!ed.normalize;
  $('#edReverse').checked = !!ed.reverse;
}

function renderTakePills() {
  const wrap = $('#takePills');
  wrap.innerHTML = '';
  state.takes.forEach((tk, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `take-pill${tk.isCandidate ? ' cand' : ''}${idx === state.activeTakeIdx ? ' active' : ''}`;
    const durTxt = tk.buffer ? ` (${tk.buffer.duration.toFixed(2)}s)` : '';
    b.textContent = `${tk.label}${durTxt}`;
    b.onclick = () => {
      stopPlayback();
      state.activeTakeIdx = idx;
      state.edits = defaultEdits();
      if (tk.seed !== undefined && tk.seed !== null) $('#inSeed').value = tk.seed;
      renderTakePills();
      syncEditorControls();
      drawWaveform();
    };
    wrap.appendChild(b);
  });
}

function renderSidebar() {
  const sfxItems = state.items.filter((x) => x.type === 'sfx');
  const musItems = state.items.filter((x) => x.type === 'music');
  $('#countSfx').textContent = sfxItems.length;
  $('#countMusic').textContent = musItems.length;
  $('#tabSfx').classList.toggle('active', state.tab === 'sfx');
  $('#tabMusic').classList.toggle('active', state.tab === 'music');

  const pool = state.tab === 'sfx' ? sfxItems : musItems;
  const cats = ['All', ...Array.from(new Set(pool.map((x) => x.category || 'Uncategorized')))];
  if (!cats.includes(state.category)) state.category = 'All';

  const catWrap = $('#catPills');
  catWrap.innerHTML = '';
  for (const c of cats) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `cat-pill${c === state.category ? ' active' : ''}`;
    b.textContent = c;
    b.onclick = () => { state.category = c; renderSidebar(); };
    catWrap.appendChild(b);
  }

  const q = state.search.trim().toLowerCase();
  const filtered = pool.filter((x) => {
    if (state.category !== 'All' && (x.category || 'Uncategorized') !== state.category) return false;
    if (!q) return true;
    return (x.id || '').toLowerCase().includes(q)
      || (x.name || '').toLowerCase().includes(q)
      || (x.category || '').toLowerCase().includes(q)
      || (x.prompt || '').toLowerCase().includes(q);
  });

  const list = $('#assetList');
  list.innerHTML = '';
  for (const it of filtered) {
    const row = document.createElement('div');
    row.className = `asset-row${itemKey(it) === state.selectedKey ? ' active' : ''}`;
    const durTxt = it.actual_duration != null ? `${it.actual_duration.toFixed(2)}s` : `${it.duration}s`;
    const kbTxt = it.size ? (it.size >= 1024 * 1024 ? `${(it.size / (1024 * 1024)).toFixed(1)}MB` : `${Math.round(it.size / 1024)}KB`) : 'missing';
    row.innerHTML = `
      <button type="button" class="row-play" title="Quick play">▶</button>
      <div class="row-info">
        <div class="row-title">${it.name || it.id}</div>
        <div class="row-meta"><span>${it.category || ''}</span><span>·</span><span>${durTxt}</span></div>
      </div>
      <span class="row-badge${it.exists ? '' : ' missing'}">${kbTxt}</span>
    `;
    row.querySelector('.row-play').onclick = (ev) => { ev.stopPropagation(); quickPlayItem(it); };
    row.onclick = () => selectAsset(it);
    list.appendChild(row);
  }
}

async function selectAsset(it) {
  stopPlayback();
  state.selectedKey = itemKey(it);
  state.edits = defaultEdits();
  state.takes = [];
  state.activeTakeIdx = 0;

  $('#curTitle').textContent = it.name ? `${it.name} (${it.id})` : it.id;
  $('#curPath').textContent = it.file;
  const chips = [
    `Cat: <b>${it.category || 'Custom'}</b>`,
    `File: <b>${it.exists ? (it.size >= 1048576 ? (it.size / 1048576).toFixed(2) + ' MB' : Math.round(it.size / 1024) + ' KB') : 'missing'}</b>`,
    `SR: <b>${it.actual_sr || it.sample_rate || 24000} Hz</b>`,
    `Ch: <b>${(it.actual_channels || (it.stereo ? 2 : 1)) === 2 ? 'Stereo' : 'Mono'}</b>`,
  ];
  $('#curChips').innerHTML = chips.map((c) => `<span class="chip">${c}</span>`).join('');
  $('#btnRevert').disabled = !it.has_backup;

  $('#inPrompt').value = it.prompt || '';
  $('#inNegPrompt').value = it.negative_prompt || '';
  $('#inDur').value = it.duration || (it.type === 'music' ? 60 : 1.5);
  $('#valDur').textContent = `${$('#inDur').value}s`;
  $('#inSteps').value = it.steps || 8;
  $('#inCfg').value = it.cfg_scale ?? 1.0;
  $('#inSeed').value = it.seed ?? 101;
  $('#edSr').value = String(it.sample_rate || (it.type === 'music' ? 44100 : 24000));
  $('#edChannels').value = it.stereo ? 'stereo' : 'mono';
  $('#genStatus').textContent = '';

  renderSidebar();
  if (it.exists) {
    state.takes = [{ id: 'saved', label: 'Saved File', buffer: null, isCandidate: false, seed: it.seed }];
    renderTakePills();
    drawWaveform();
    try {
      const resp = await fetch(`${encodeURI(it.file)}?t=${it.mtime || Date.now()}`);
      if (resp.ok) {
        const ab = await resp.arrayBuffer();
        const buf = await getCtx().decodeAudioData(ab);
        if (state.selectedKey === itemKey(it)) {
          state.takes[0].buffer = buf;
          renderTakePills();
          syncEditorControls();
          drawWaveform();
        }
      }
    } catch (e) {
      toast(`Decode warning: ${e.message}`, '#ffd02a');
    }
  } else {
    renderTakePills();
    syncEditorControls();
    drawWaveform();
  }
}

// ---- API Calls
async function loadAssets(keepSelection = false) {
  const resp = await fetch('/api/assets');
  const data = await resp.json();
  state.items = data.items || [];
  if (data.sa3_url) {
    state.sa3Url = data.sa3_url;
    $('#sa3Url').value = state.sa3Url;
  }
  renderSidebar();
  const cur = keepSelection ? currentItem() : null;
  if (cur) {
    await selectAsset(cur);
  } else if (state.items.length) {
    const first = state.items.find((x) => x.type === state.tab) || state.items[0];
    await selectAsset(first);
  }
}

async function pingSa3() {
  const url = $('#sa3Url').value.trim();
  const pill = $('#sa3Status');
  const txt = $('#sa3StatusText');
  pill.className = 'status-pill';
  txt.textContent = 'Pinging…';
  try {
    const r = await fetch(`/api/sa3/health?url=${encodeURIComponent(url)}`);
    const d = await r.json();
    if (d.ok) {
      pill.className = 'status-pill ok';
      txt.textContent = `ONLINE · ${d.model || 'SA3'} (${d.sr || 44100}Hz)`;
      if (url !== state.sa3Url) {
        state.sa3Url = url;
        fetch('/api/sa3/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sa3_url: url }) }).catch(() => {});
      }
    } else {
      pill.className = 'status-pill err';
      txt.textContent = 'OFFLINE';
    }
  } catch (_) {
    pill.className = 'status-pill err';
    txt.textContent = 'OFFLINE';
  }
}

async function generateTakes(count = 1) {
  const it = currentItem();
  if (!it || state.generating) return;
  const prompt = $('#inPrompt').value.trim();
  if (!prompt) return toast('Enter a prompt first', '#ff2a6d');

  state.generating = true;
  $('#btnGenOne').disabled = true;
  $('#btnGenThree').disabled = true;
  const tStart = performance.now();
  const baseSeed = parseInt($('#inSeed').value, 10);
  const startSeed = Number.isNaN(baseSeed) || baseSeed < 0 ? Math.floor(Math.random() * 90000) + 100 : baseSeed;

  let timer = setInterval(() => {
    const sec = ((performance.now() - tStart) / 1000).toFixed(1);
    const curTxt = $('#genStatus').dataset.step || 'Generating';
    $('#genStatus').textContent = `${curTxt} (${sec}s)…`;
  }, 200);

  try {
    for (let k = 0; k < count; k++) {
      const seed = count === 1 ? startSeed : (startSeed + k * 19);
      $('#genStatus').dataset.step = count > 1 ? `Generating take ${k + 1}/${count} (seed ${seed})` : `Generating (seed ${seed})`;
      const resp = await fetch('/api/sa3/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sa3_url: $('#sa3Url').value.trim(),
          prompt,
          negative_prompt: $('#inNegPrompt').value.trim() || null,
          duration: parseFloat($('#inDur').value) || 1.5,
          steps: parseInt($('#inSteps').value, 10) || 8,
          cfg_scale: parseFloat($('#inCfg').value) || 1.0,
          seed,
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: resp.statusText }));
        throw new Error(err.error || `HTTP ${resp.status}`);
      }
      const ab = await resp.arrayBuffer();
      const buf = await getCtx().decodeAudioData(ab);
      const candNum = state.takes.filter((t) => t.isCandidate).length + 1;
      state.takes.push({
        id: `cand_${Date.now()}_${k}`,
        label: `Take ${candNum} (#${seed})`,
        buffer: buf,
        isCandidate: true,
        seed,
        prompt,
      });
      state.activeTakeIdx = state.takes.length - 1;
      state.edits = defaultEdits();
      $('#inSeed').value = seed;
      renderTakePills();
      syncEditorControls();
      if (it.type === 'sfx') autoTrimSilence();
      else drawWaveform();
    }
    const totalS = ((performance.now() - tStart) / 1000).toFixed(1);
    $('#genStatus').textContent = `Done in ${totalS}s — click Play or Save!`;
    toast(`Generated ${count} take${count > 1 ? 's' : ''} (${totalS}s)`, '#39ff8a');
    playAudio(false);
  } catch (e) {
    $('#genStatus').textContent = `Error: ${e.message}`;
    toast(`Generation failed: ${e.message}`, '#ff2a6d');
  } finally {
    clearInterval(timer);
    state.generating = false;
    $('#btnGenOne').disabled = false;
    $('#btnGenThree').disabled = false;
  }
}

async function saveCurrent(audioToo = true) {
  const it = currentItem();
  if (!it) return;
  const wantSr = parseInt($('#edSr').value, 10) || 24000;
  const stereo = $('#edChannels').value === 'stereo';
  const meta = {
    id: it.id,
    type: it.type,
    name: it.name || it.id,
    category: it.category || 'Custom',
    prompt: $('#inPrompt').value.trim(),
    negative_prompt: $('#inNegPrompt').value.trim(),
    duration: parseFloat($('#inDur').value) || 1.5,
    steps: parseInt($('#inSteps').value, 10) || 8,
    cfg_scale: parseFloat($('#inCfg').value) || 1.0,
    seed: parseInt($('#inSeed').value, 10) || 100,
    sample_rate: wantSr,
    stereo,
  };

  try {
    let resp;
    if (audioToo) {
      const tk = activeTake();
      if (!tk || !tk.buffer) return toast('No audio loaded to save', '#ff2a6d');
      const rendered = await renderEditedBuffer(tk.buffer, state.edits, stereo ? 2 : 1);
      const wavAb = encodeWav(rendered);
      resp = await fetch('/api/assets/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
          'X-Asset-Meta': encodeURIComponent(JSON.stringify(meta)),
        },
        body: wavAb,
      });
    } else {
      resp = await fetch('/api/assets/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(meta),
      });
    }
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || 'Save failed');
    const idx = state.items.findIndex((x) => itemKey(x) === itemKey(it));
    if (idx >= 0) state.items[idx] = data.item;
    toast(audioToo ? `Saved ${data.item.file}` : `Saved prompt for ${it.id}`, '#39ff8a');
    await selectAsset(data.item);
  } catch (e) {
    toast(`Save error: ${e.message}`, '#ff2a6d');
  }
}

async function revertCurrent() {
  const it = currentItem();
  if (!it) return;
  try {
    const resp = await fetch('/api/assets/revert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: it.id, type: it.type }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || 'Revert failed');
    const idx = state.items.findIndex((x) => itemKey(x) === itemKey(it));
    if (idx >= 0) state.items[idx] = data.item;
    toast(`Reverted ${it.id} to previous take`, '#ffd02a');
    await selectAsset(data.item);
  } catch (e) {
    toast(`Revert error: ${e.message}`, '#ff2a6d');
  }
}

// ---- Wire Events
function bindUi() {
  $('#tabSfx').onclick = () => { state.tab = 'sfx'; state.category = 'All'; renderSidebar(); };
  $('#tabMusic').onclick = () => { state.tab = 'music'; state.category = 'All'; renderSidebar(); };
  $('#searchInput').oninput = (e) => { state.search = e.target.value; renderSidebar(); };
  $('#btnPingSa3').onclick = pingSa3;
  $('#btnPlay').onclick = () => playAudio(false);
  $('#btnPlayRaw').onclick = () => playAudio(true);
  $('#btnStop').onclick = stopPlayback;
  $('#btnLoop').onclick = () => {
    state.loop = !state.loop;
    $('#btnLoop').classList.toggle('active', state.loop);
    if (state.playing) state.playing.src.loop = state.loop;
  };
  $('#btnAutoTrim').onclick = autoTrimSilence;
  $('#btnResetEdits').onclick = () => { state.edits = defaultEdits(); syncEditorControls(); drawWaveform(); };
  $('#btnRandSeed').onclick = () => { $('#inSeed').value = Math.floor(Math.random() * 90000) + 100; };
  $('#inDur').oninput = (e) => { $('#valDur').textContent = `${e.target.value}s`; };
  $('#btnGenOne').onclick = () => generateTakes(1);
  $('#btnGenThree').onclick = () => generateTakes(3);
  $('#btnSaveAll').onclick = () => saveCurrent(true);
  $('#btnSaveMeta').onclick = () => saveCurrent(false);
  $('#btnRevert').onclick = revertCurrent;

  const bindRange = (id, key, parse = parseFloat, post = null) => {
    $(id).oninput = (e) => {
      state.edits[key] = parse(e.target.value);
      if (post) post();
      syncEditorControls();
      drawWaveform();
    };
  };
  bindRange('#edTrimStart', 'trimStart', parseFloat, () => {
    if (state.edits.trimStart >= state.edits.trimEnd - 0.01) state.edits.trimStart = state.edits.trimEnd - 0.01;
  });
  bindRange('#edTrimEnd', 'trimEnd', parseFloat, () => {
    if (state.edits.trimEnd <= state.edits.trimStart + 0.01) state.edits.trimEnd = state.edits.trimStart + 0.01;
  });
  bindRange('#edFadeIn', 'fadeInMs', parseInt);
  bindRange('#edFadeOut', 'fadeOutMs', parseInt);
  bindRange('#edGain', 'gainDb', parseFloat);
  bindRange('#edPitch', 'pitch', parseFloat);
  bindRange('#edHpf', 'hpf', parseInt);
  bindRange('#edLpf', 'lpf', parseInt);
  $('#edNormalize').onchange = (e) => { state.edits.normalize = e.target.checked; };
  $('#edReverse').onchange = (e) => { state.edits.reverse = e.target.checked; drawWaveform(); };

  // New Asset Modal
  $('#btnNewAsset').onclick = () => {
    $('#newType').value = state.tab;
    $('#newCat').value = state.tab === 'music' ? 'Zone Music' : 'Custom';
    $('#newId').value = '';
    $('#newPrompt').value = '';
    $('#newModal').classList.add('open');
    $('#newId').focus();
  };
  $('#btnNewCancel').onclick = () => $('#newModal').classList.remove('open');
  $('#btnNewCreate').onclick = async () => {
    const type = $('#newType').value;
    const id = $('#newId').value.trim();
    if (!id) return toast('Enter an asset ID', '#ff2a6d');
    const resp = await fetch('/api/assets/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        type,
        name: id,
        category: $('#newCat').value.trim() || 'Custom',
        prompt: $('#newPrompt').value.trim(),
        negative_prompt: type === 'music'
          ? 'vocals, singing, speech, lyrics'
          : 'music, melody, singing, vocals, speech, background noise, hiss',
        duration: type === 'music' ? 60 : 1.5,
        sample_rate: type === 'music' ? 44100 : 24000,
        stereo: type === 'music',
        steps: type === 'music' ? 12 : 8,
        cfg_scale: 1.0,
        seed: Math.floor(Math.random() * 90000) + 100,
      }),
    });
    const d = await resp.json();
    if (!resp.ok || !d.ok) return toast(d.error || 'Create failed', '#ff2a6d');
    $('#newModal').classList.remove('open');
    state.tab = type;
    state.items.push(d.item);
    await selectAsset(d.item);
    toast(`Created ${d.item.file} — click Generate New Take!`, '#39ff8a');
  };

  // Spacebar play/stop (when not typing in inputs)
  window.addEventListener('keydown', (ev) => {
    const tag = (ev.target && ev.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      if (state.playing) stopPlayback();
      else playAudio(false);
    }
  });
  window.addEventListener('resize', drawWaveform);
  setupWaveformPointer();
}

bindUi();
loadAssets();
pingSa3();
