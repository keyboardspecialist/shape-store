// Web Gamepad API driver for SHAPE//DESCENT (Xbox & Nintendo Switch Pro styles).
// Supports up to 8 raw browser gamepad indices (important on SteamOS / Linux where
// virtual controllers may occupy earlier indices), both W3C 'standard' and Linux raw
// 'evdev' (mapping === '') layouts, per-trigger resting/midpoint/inverted calibration,
// full user-rebindable controller buttons & trigger axes, live hardware diagnostics,
// menu navigation, menu-exit button swallowing, hot-join detection, and dual-motor rumble.

const DEAD = 0.17;
const MAX_RAW_PADS = 8;
const NINTENDO_RE = /nintendo|switch|pro controller|joy-?con|057e/i;
const BOGUS_PAD_RE = /\b(mouse|keyboard|touchpad|trackpad|touchscreen|virtual pointer|pen|stylus|unifying|logi bolt|receiver|motion sensors?|imu|gyro|accelerometer|consumer control|system control|headset|audio)\b/i;
const PAD_BIND_STORE = 'shape.descent.padbinds.v1';
const PAD_BIND_STORE_V2 = 'shape.descent.padbinds.v2';

export function isRealGamepad(gp) {
  if (!gp || !gp.connected) return false;
  const nA = (gp.axes && gp.axes.length) || 0;
  const nB = (gp.buttons && gp.buttons.length) || 0;
  if (nA < 2 || nB < 6) return false;
  if (BOGUS_PAD_RE.test(gp.id || '')) return false;
  return true;
}

export function detectStyle(id, pref = 'auto') {
  if (pref === 'xbox' || pref === 'nintendo') return pref;
  return NINTENDO_RE.test(id || '') ? 'nintendo' : 'xbox';
}

export const PAD_ACTIONS = [
  { id: 'attack',    label: 'Basic attack (hold)',         def: ['btn:7', ''] },
  { id: 'pulse',     label: 'Skill 1 · Primary',           def: ['btn:5', 'btn:2'] },
  { id: 'nova',      label: 'Skill 2 · Heavy / AoE',       def: ['btn:6', ''] },
  { id: 'dash',      label: 'Skill 3 · Tactical / Dash',   def: ['btn:4', 'btn:1'] },
  { id: 'lan',       label: 'Skill 4 · LAN Packet aura',   def: ['btn:3', ''] },
  { id: 'stim',      label: 'Stim',                        def: ['btn:12', ''] },
  { id: 'interact',  label: 'Interact',                    def: ['btn:0', ''] },
  { id: 'inventory', label: 'Inventory / Character panel', def: ['btn:8', 'btn:17'] },
  { id: 'pause',     label: 'Pause / Menu',                def: ['btn:9', ''] },
  { id: 'map',       label: 'Cycle minimap',               def: ['btn:13', ''] },
  { id: 'rotL',      label: 'Rotate view left',            def: ['btn:14', ''] },
  { id: 'rotR',      label: 'Rotate view right',           def: ['btn:15', ''] },
  { id: 'labels',    label: 'Show loot labels (hold)',     def: ['btn:10', ''] },
];

export function defaultPadBinds() {
  const b = {};
  for (const a of PAD_ACTIONS) b[a.id] = a.def.slice();
  return b;
}

export function loadPadBinds() {
  const b = defaultPadBinds();
  try {
    const raw = JSON.parse(localStorage.getItem(PAD_BIND_STORE) || 'null');
    if (raw) {
      for (const a of PAD_ACTIONS) {
        if (Array.isArray(raw[a.id])) b[a.id] = [String(raw[a.id][0] || ''), String(raw[a.id][1] || '')];
      }
    }
  } catch (_) { /* ignore */ }
  return b;
}

export function savePadBinds(b) {
  try { localStorage.setItem(PAD_BIND_STORE, JSON.stringify(b)); } catch (_) { /* ignore */ }
}

export function loadAllPadBinds(count = 4) {
  const out = Array.from({ length: count }, () => defaultPadBinds());
  try {
    const rawV2 = JSON.parse(localStorage.getItem(PAD_BIND_STORE_V2) || 'null');
    if (Array.isArray(rawV2) && rawV2.length) {
      for (let pi = 0; pi < count; pi++) {
        const src = rawV2[pi];
        if (!src || typeof src !== 'object') continue;
        for (const a of PAD_ACTIONS) {
          if (Array.isArray(src[a.id])) out[pi][a.id] = [String(src[a.id][0] || ''), String(src[a.id][1] || '')];
        }
      }
      return out;
    }
  } catch (_) { /* ignore */ }
  // Migrate legacy single-player v1 bindings into P1 cleanly
  out[0] = loadPadBinds();
  return out;
}

export function saveAllPadBinds(all) {
  try {
    localStorage.setItem(PAD_BIND_STORE_V2, JSON.stringify(all));
    if (Array.isArray(all) && all[0]) localStorage.setItem(PAD_BIND_STORE, JSON.stringify(all[0]));
  } catch (_) { /* ignore */ }
}

export function assignPadBind(b, id, slot, tok) {
  if (tok) {
    for (const a of PAD_ACTIONS) {
      for (let i = 0; i < 2; i++) {
        if (b[a.id][i] === tok && !(a.id === id && i === slot)) b[a.id][i] = '';
      }
    }
  }
  b[id][slot] = tok;
  for (const a of PAD_ACTIONS) {
    if (!b[a.id][0] && b[a.id][1]) { b[a.id][0] = b[a.id][1]; b[a.id][1] = ''; }
  }
}

const XBOX_BTN_NAMES = {
  0: 'A', 1: 'B', 2: 'X', 3: 'Y',
  4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT',
  8: 'View', 9: 'Menu', 10: 'L3', 11: 'R3',
  12: '▲', 13: '▼', 14: '◄', 15: '►',
  16: 'Guide', 17: 'Share',
};
const NINT_BTN_NAMES = {
  0: 'B', 1: 'A', 2: 'Y', 3: 'X',
  4: 'L', 5: 'R', 6: 'ZL', 7: 'ZR',
  8: '−', 9: '+', 10: 'L3', 11: 'R3',
  12: '▲', 13: '▼', 14: '◄', 15: '►',
  16: 'Home', 17: 'Cap',
};

export function padTokenName(tok, style = 'xbox') {
  if (!tok) return '';
  if (tok.startsWith('btn:')) {
    const n = +tok.slice(4);
    const map = style === 'nintendo' ? NINT_BTN_NAMES : XBOX_BTN_NAMES;
    return map[n] || `B${n}`;
  }
  if (tok.startsWith('axis+:')) return `A${tok.slice(6)}+`;
  if (tok.startsWith('axis-:')) return `A${tok.slice(6)}−`;
  return tok;
}

export function padLabels(style, binds = null) {
  const b = binds || defaultPadBinds();
  const lbl = (id, fb) => {
    const arr = b[id];
    const t = arr && (arr[0] || arr[1]);
    return t ? padTokenName(t, style) : fb;
  };
  if (style === 'nintendo') {
    return {
      name: 'Nintendo Pro',
      confirm: 'A', cancel: 'B', secondary: 'Y',
      attack: lbl('attack', 'ZR'), pulse: lbl('pulse', 'R'), nova: lbl('nova', 'ZL'),
      dash: lbl('dash', 'L'), lan: lbl('lan', 'X'),
      stim: lbl('stim', '▲'), map: lbl('map', '▼'),
      rotL: lbl('rotL', '◄'), rotR: lbl('rotR', '►'),
      interact: lbl('interact', 'B'), inv: lbl('inventory', '−'),
      pause: lbl('pause', '+'), labels: lbl('labels', 'L3'),
      tabL: 'L', tabR: 'R', playerPrev: 'ZL', playerNext: 'ZR',
    };
  }
  return {
    name: 'Xbox',
    confirm: 'A', cancel: 'B', secondary: 'X',
    attack: lbl('attack', 'RT'), pulse: lbl('pulse', 'RB'), nova: lbl('nova', 'LT'),
    dash: lbl('dash', 'LB'), lan: lbl('lan', 'Y'),
    stim: lbl('stim', '▲'), map: lbl('map', '▼'),
    rotL: lbl('rotL', '◄'), rotR: lbl('rotR', '►'),
    interact: lbl('interact', 'A'), inv: lbl('inventory', 'View'),
    pause: lbl('pause', 'Menu'), labels: lbl('labels', 'L3'),
    tabL: 'LB', tabR: 'RB', playerPrev: 'LT', playerNext: 'RT',
  };
}

function radialStick(ax, ay) {
  const l = Math.hypot(ax || 0, ay || 0);
  if (l < DEAD) return [0, 0];
  const s = Math.min(1, (l - DEAD) / (1 - DEAD));
  return [(ax / l) * s, (ay / l) * s];
}

function btnRaw(gp, i) {
  const b = gp.buttons && gp.buttons[i];
  if (!b) return { raw: 0, pressed: false, hasPressed: false };
  if (typeof b === 'number') return { raw: b, pressed: b > 0.5, hasPressed: false };
  const raw = typeof b.value === 'number' ? b.value : (b.pressed ? 1 : 0);
  const hasPressed = typeof b.pressed === 'boolean';
  return { raw, pressed: hasPressed ? b.pressed : raw > 0.5, hasPressed };
}

function isEvdevLayout(gp, axisRest = null) {
  if (!gp) return false;
  if (gp.mapping === 'standard') return false;
  const nA = (gp.axes && gp.axes.length) || 0;
  const nB = (gp.buttons && gp.buttons.length) || 0;
  if (nA < 6) return false;
  // Standard Linux xpad / Steam Virtual Gamepad raw evdev (<=15 buttons), OR any non-standard
  // Linux controller (e.g. DualSense / Switch Pro / 8BitDo with 16-18 buttons) whose axis 2 or 5
  // rests at ±1 (analog trigger axis instead of right-stick X).
  if (nB <= 15) return true;
  if (axisRest) {
    if (Math.abs(axisRest[2] || 0) > 0.72 || Math.abs(axisRest[5] || 0) > 0.72) return true;
  } else {
    const a2 = gp.axes[2] || 0, a5 = gp.axes[5] || 0;
    if (Math.abs(a2) > 0.72 || Math.abs(a5) > 0.72) return true;
  }
  return false;
}

function emptyPadState(slot) {
  return {
    slot,
    connected: false,
    active: false,
    id: '',
    style: 'xbox',
    ls: [0, 0],
    rs: [0, 0],
    attackHeld: false,
    labelsHeld: false,
    inMenu: false,
    anyInput: false,
  };
}

export function createGamepad(hooks) {
  // Indexed directly by browser Gamepad.index (0..7) so hardware indices NEVER shift
  // when virtual or physical controllers connect/disconnect.
  const slots = Array.from({ length: MAX_RAW_PADS }, (_, slot) => ({
    slot,
    connected: false,
    active: false,
    padId: '',
    mapping: '',
    evdev: false,
    style: 'xbox',
    prev: new Uint8Array(20),
    swallow: new Uint8Array(20),
    trigMode: ['zero', 'zero'], // 'zero' | 'mid' | 'inv'
    trigBase: [0, 0],
    trigStillN: [0, 0],
    trigPrevRaw: [0, 0],
    axisRest: new Float32Array(12),
    axisPrevAct: new Uint8Array(24), // 2 per axis: [axis+ , axis-]
    axisInit: false,
    lastInputMs: 0,
    lastRsMs: 0,
    lastBtnMs: 0,
    lastRumbleMs: 0,
    lastRumbleMag: 0,
    menuExitLock: 0,
    prevInMenu: false,
    navRepeatT: 0,
    lastNavDir: '',
    diag: null,
    state: emptyPadState(slot),
  }));
  let capture = null; // { cb, armed: false }

  function rawPads() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
    return navigator.getGamepads() || [];
  }

  function currentBinds(slot = 0) {
    return (hooks.getBinds && hooks.getBinds(slot)) || defaultPadBinds();
  }

  function rumble(strong = 0.4, weak = 0.3, duration = 120, padSlot = 0) {
    const s = slots[padSlot];
    if (!s || !s.connected || !s.active || (hooks.rumbleEnabled && !hooks.rumbleEnabled())) return;
    // Per-pad BT-safe rate limit (prevents flooding Bluetooth HCI TX queues in multi-pad co-op)
    const nowMs = performance.now();
    const mag = Math.max(strong, weak);
    if ((nowMs - s.lastRumbleMs) < 110 && mag <= s.lastRumbleMag + 0.15) return;
    s.lastRumbleMs = nowMs;
    s.lastRumbleMag = mag;
    const list = rawPads();
    const gp = list[padSlot];
    const act = gp && gp.vibrationActuator;
    if (!act || !act.playEffect) return;
    try {
      act.playEffect('dual-rumble', {
        startDelay: 0,
        duration,
        weakMagnitude: Math.max(0, Math.min(1, weak)),
        strongMagnitude: Math.max(0, Math.min(1, strong)),
      }).catch(() => {});
    } catch (_) { /* unsupported */ }
  }

  function anyActive() {
    return slots.some((s) => s.connected && s.active);
  }

  function anyConnected() {
    return slots.some((s) => s.connected);
  }

  function primaryStyle() {
    const s = slots.find((x) => x.connected && x.active) || slots.find((x) => x.connected);
    return s ? s.style : 'xbox';
  }

  function calibrateTrigger(s, ti, raw) {
    s.trigPrevRaw[ti] = raw;
    s.trigStillN[ti] = 0;
    if (raw >= 0.85) {
      s.trigMode[ti] = 'inv';
      s.trigBase[ti] = raw;
    } else if (raw >= 0.35) {
      s.trigMode[ti] = 'mid';
      s.trigBase[ti] = raw;
    } else {
      s.trigMode[ti] = 'zero';
      s.trigBase[ti] = 0;
    }
  }

  function evalTrigger(s, ti, raw, pressed, prevOn) {
    // Recovery to zero baseline whenever a midpoint-offset trigger genuinely rests near 0
    if (s.trigMode[ti] === 'mid' && raw < 0.12 && !pressed) {
      s.trigMode[ti] = 'zero';
      s.trigBase[ti] = 0;
      s.trigStillN[ti] = 0;
    }
    // Detect late-arriving static Linux evdev 0.5 rest only if completely stationary for 18 frames
    if (s.trigMode[ti] === 'zero' && raw >= 0.44 && raw <= 0.56) {
      if (Math.abs(raw - s.trigPrevRaw[ti]) < 0.015) s.trigStillN[ti]++;
      else s.trigStillN[ti] = 0;
      if (s.trigStillN[ti] >= 18) {
        s.trigMode[ti] = 'mid';
        s.trigBase[ti] = raw;
      }
    } else {
      s.trigStillN[ti] = 0;
    }
    s.trigPrevRaw[ti] = raw;

    if (s.trigMode[ti] === 'inv') {
      return (prevOn ? raw < 0.78 : raw < 0.62) ? 1 : 0;
    }
    if (s.trigMode[ti] === 'mid') {
      if (!pressed && raw < s.trigBase[ti]) s.trigBase[ti] = raw;
      const onTh = Math.max(0.75, s.trigBase[ti] + 0.24);
      const offTh = Math.max(0.62, s.trigBase[ti] + 0.12);
      return (prevOn ? raw > offTh : raw > onTh) ? 1 : 0;
    }
    // Normal [0..1] trigger (handles both analog Xbox triggers and digital Switch Pro ZL/ZR)
    if (pressed && (raw >= 0.98 || raw === 0)) return 1;
    const onTh = 0.35;
    const offTh = 0.18;
    return (prevOn ? (raw > offTh || pressed) : raw > onTh) ? 1 : 0;
  }

  function snapshotAxes(s, gp) {
    const nA = Math.min(12, (gp.axes && gp.axes.length) || 0);
    for (let i = 0; i < nA; i++) s.axisRest[i] = gp.axes[i] || 0;
    s.axisInit = true;
    s.axisPrevAct.fill(0);
  }

  function recalibrate() {
    const list = rawPads();
    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const s = slots[si];
      const gp = isRealGamepad(list[si]) ? list[si] : null;
      if (!gp) continue;
      const ev = isEvdevLayout(gp, s.axisInit ? s.axisRest : null);
      snapshotAxes(s, gp);
      const evNow = isEvdevLayout(gp, s.axisRest);
      s.evdev = evNow;
      const ltRaw = evNow ? ((gp.axes[2] ?? -1) + 1) * 0.5 : btnRaw(gp, 6).raw;
      const rtRaw = evNow ? ((gp.axes[5] ?? -1) + 1) * 0.5 : btnRaw(gp, 7).raw;
      calibrateTrigger(s, 0, ltRaw);
      calibrateTrigger(s, 1, rtRaw);
      s.prev.fill(0);
      s.swallow.fill(1);
    }
  }

  function evalToken(tok, cur, prev, swallow, axisAct, axisPrev) {
    if (!tok) return { on: false, just: false };
    if (tok.startsWith('btn:')) {
      const i = +tok.slice(4);
      if (i < 0 || i >= 20) return { on: false, just: false };
      const on = cur[i] === 1 && !swallow[i];
      const just = on && prev[i] === 0;
      return { on, just };
    }
    if (tok.startsWith('axis+:') || tok.startsWith('axis-:')) {
      const pos = tok.startsWith('axis+:');
      const ai = +tok.slice(6);
      if (ai < 0 || ai >= 12) return { on: false, just: false };
      const idx = ai * 2 + (pos ? 0 : 1);
      const on = axisAct[idx] === 1;
      const just = on && axisPrev[idx] === 0;
      return { on, just };
    }
    return { on: false, just: false };
  }

  function actionState(actId, binds, cur, prev, swallow, axisAct, axisPrev) {
    const arr = binds[actId] || [];
    let on = false, just = false;
    for (let i = 0; i < arr.length; i++) {
      if (!arr[i]) continue;
      const r = evalToken(arr[i], cur, prev, swallow, axisAct, axisPrev);
      if (r.on) on = true;
      if (r.just) just = true;
    }
    return { on, just };
  }

  function swallowActionTokens(actId, binds, s) {
    const arr = binds[actId] || [];
    for (const tok of arr) {
      if (tok && tok.startsWith('btn:')) {
        const i = +tok.slice(4);
        if (i >= 0 && i < 20) s.swallow[i] = 1;
      }
    }
  }

  function pollAll(dt, inMenuOrFn, stylePrefOrFn) {
    const list = rawPads();
    const wasAnyActive = anyActive();
    const isMenuFn = typeof inMenuOrFn === 'function';
    const isStyleFn = typeof stylePrefOrFn === 'function';
    let globalMenuOpened = false;

    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const s = slots[si];
      const binds = currentBinds(si);
      const stylePref = isStyleFn ? stylePrefOrFn(si) : stylePrefOrFn;
      const gp = isRealGamepad(list[si]) ? list[si] : null;
      if (!gp) {
        if (s.connected) {
          s.connected = false;
          s.active = false;
          s.padId = '';
          s.mapping = '';
          s.evdev = false;
          s.prev.fill(0);
          s.swallow.fill(0);
          s.trigMode[0] = 'zero'; s.trigMode[1] = 'zero';
          s.trigBase[0] = 0; s.trigBase[1] = 0;
          s.trigStillN[0] = 0; s.trigStillN[1] = 0;
          s.axisInit = false;
          s.axisPrevAct.fill(0);
          s.lastInputMs = 0;
          s.lastRsMs = 0;
          s.lastBtnMs = 0;
          s.menuExitLock = 0;
          s.prevInMenu = false;
          s.navRepeatT = 0;
          s.lastNavDir = '';
          s.diag = null;
          s.state = emptyPadState(si);
          if (hooks.onDisconnect) hooks.onDisconnect(si);
        }
        continue;
      }

      const nextStyle = detectStyle(gp.id, stylePref);
      const justConnected = !s.connected;
      if (justConnected || !s.axisInit) snapshotAxes(s, gp);
      const ev = isEvdevLayout(gp, s.axisRest);
      if (!s.connected || gp.id !== s.padId || nextStyle !== s.style) {
        const wasConn = s.connected;
        const styleChanged = wasConn && nextStyle !== s.style;
        s.connected = true;
        s.padId = gp.id;
        s.mapping = gp.mapping || '';
        s.evdev = ev;
        s.style = nextStyle;
        if (!wasConn && hooks.onConnect) {
          hooks.onConnect({ slot: si, id: gp.id, style: s.style, labels: padLabels(s.style, binds) });
        } else if (styleChanged && hooks.onStyleChange) {
          hooks.onStyleChange({ slot: si, id: gp.id, style: s.style, labels: padLabels(s.style, binds) });
        }
      }

      // Normalize axes & buttons into logical W3C layout for both 'standard' and Linux raw 'evdev'
      const ls = radialStick(gp.axes[0], gp.axes[1]);
      const rsXIdx = ev ? 3 : 2;
      const rsYIdx = ev ? 4 : 3;
      const rs = radialStick(gp.axes[rsXIdx], gp.axes[rsYIdx]);

      const cur = new Uint8Array(20);
      const nBtn = Math.min(20, (gp.buttons && gp.buttons.length) || 0);
      const nAxes = Math.min(12, (gp.axes && gp.axes.length) || 0);

      // Compute raw axis digital activations relative to calibrated rest (for custom axis binds)
      const axisAct = new Uint8Array(24);
      for (let ai = 0; ai < nAxes; ai++) {
        const v = gp.axes[ai] || 0;
        const rest = s.axisRest[ai] || 0;
        if (rest <= -0.75) {
          // Trigger-like axis resting at -1 -> +1
          const norm = (v + 1) * 0.5;
          axisAct[ai * 2] = (s.axisPrevAct[ai * 2] ? norm > 0.2 : norm > 0.4) ? 1 : 0;
        } else if (rest >= 0.75) {
          // Inverted trigger axis resting at +1 -> -1
          const norm = (1 - v) * 0.5;
          axisAct[ai * 2 + 1] = (s.axisPrevAct[ai * 2 + 1] ? norm > 0.2 : norm > 0.4) ? 1 : 0;
        } else {
          const d = v - rest;
          axisAct[ai * 2] = (s.axisPrevAct[ai * 2] ? d > 0.45 : d > 0.65) ? 1 : 0;
          axisAct[ai * 2 + 1] = (s.axisPrevAct[ai * 2 + 1] ? d < -0.45 : d < -0.65) ? 1 : 0;
        }
      }

      const ltRaw = ev ? ((gp.axes[2] ?? -1) + 1) * 0.5 : btnRaw(gp, 6).raw;
      const rtRaw = ev ? ((gp.axes[5] ?? -1) + 1) * 0.5 : btnRaw(gp, 7).raw;
      if (justConnected) {
        calibrateTrigger(s, 0, ltRaw);
        calibrateTrigger(s, 1, rtRaw);
      }

      if (ev) {
        // Linux raw evdev mapping (e.g. xpad / Steam Virtual Gamepad in Firefox)
        const rawB = (idx) => {
          const { raw, pressed, hasPressed } = btnRaw(gp, idx);
          return (hasPressed ? pressed : raw > 0.5) ? 1 : 0;
        };
        cur[0] = rawB(0); cur[1] = rawB(1); cur[2] = rawB(2); cur[3] = rawB(3);
        cur[4] = rawB(4); cur[5] = rawB(5);
        cur[6] = evalTrigger(s, 0, ltRaw, ltRaw > 0.5, s.prev[6] === 1);
        cur[7] = evalTrigger(s, 1, rtRaw, rtRaw > 0.5, s.prev[7] === 1);
        cur[8] = rawB(6);  // Select / Back
        cur[9] = rawB(7);  // Start
        cur[16] = rawB(8); // Guide
        cur[10] = rawB(9); // L3
        cur[11] = rawB(10);// R3
        const dx = nAxes > 6 ? (gp.axes[6] || 0) : 0;
        const dy = nAxes > 7 ? (gp.axes[7] || 0) : 0;
        cur[12] = dy < -0.5 ? 1 : 0;
        cur[13] = dy > 0.5 ? 1 : 0;
        cur[14] = dx < -0.5 ? 1 : 0;
        cur[15] = dx > 0.5 ? 1 : 0;
      } else {
        for (let i = 0; i < nBtn; i++) {
          const { raw, pressed, hasPressed } = btnRaw(gp, i);
          if (i === 6 || i === 7) {
            cur[i] = evalTrigger(s, i - 6, raw, pressed, s.prev[i] === 1);
          } else {
            cur[i] = (hasPressed ? pressed : raw > 0.5) ? 1 : 0;
          }
        }
      }

      // Live diagnostics snapshot for Options -> Controls -> Controller
      const pressedLogical = [];
      for (let i = 0; i < 18; i++) if (cur[i]) pressedLogical.push(i);
      const rawButtons = [];
      for (let i = 0; i < nBtn; i++) {
        const br = btnRaw(gp, i);
        if (br.pressed || br.raw > 0.08) rawButtons.push([i, +br.raw.toFixed(2)]);
      }
      const rawAxes = [];
      for (let i = 0; i < nAxes; i++) rawAxes.push(+(gp.axes[i] || 0).toFixed(2));
      s.diag = {
        slot: si, id: gp.id, mapping: gp.mapping || '(none)',
        mode: ev ? 'evdev' : 'standard', style: s.style,
        nButtons: nBtn, nAxes, ls, rs,
        trigMode: s.trigMode.slice(),
        pressedLogical, rawButtons, rawAxes,
      };

      let slotInMenu = isMenuFn ? (!!inMenuOrFn(si) || globalMenuOpened) : (!!inMenuOrFn || globalMenuOpened);
      const slotExitedMenu = s.prevInMenu && !slotInMenu;
      const slotEnteredMenu = !s.prevInMenu && slotInMenu;

      if (slotExitedMenu) {
        s.menuExitLock = 0.22;
        for (let i = 0; i < 20; i++) {
          if (cur[i] || s.prev[i]) s.swallow[i] = 1;
        }
      }
      if (slotEnteredMenu) {
        s.lastNavDir = '';
        s.navRepeatT = 0;
        for (let i = 0; i < 20; i++) {
          if (cur[i] || s.prev[i]) s.swallow[i] = 1;
        }
      }
      if (s.menuExitLock > 0) s.menuExitLock = Math.max(0, s.menuExitLock - dt);
      for (let i = 0; i < 20; i++) {
        if (s.swallow[i] && cur[i] === 0) s.swallow[i] = 0;
      }

      const rsMoved = Math.hypot(rs[0], rs[1]) > 0.08;
      let btnPressed = false;
      for (let i = 0; i < 18; i++) {
        if (cur[i] && !s.swallow[i]) btnPressed = true;
      }
      const anyInput = Math.hypot(ls[0], ls[1]) > 0.08 || rsMoved || btnPressed;
      if (anyInput) {
        const nowMs = performance.now();
        s.lastInputMs = nowMs;
        if (rsMoved) s.lastRsMs = nowMs;
        if (btnPressed) s.lastBtnMs = nowMs;
        if (!s.active) {
          s.active = true;
          if (hooks.onSlotActive) hooks.onSlotActive(si, true, s.style);
        }
      }

      const just = (i) => cur[i] === 1 && s.prev[i] === 0 && !s.swallow[i];

      // ---- Controller binding capture mode (Options -> Controls -> Controller)
      if (capture) {
        const filterOk = capture.filterSlot < 0 || !slots[capture.filterSlot] || !slots[capture.filterSlot].connected || capture.filterSlot === si;
        let anyDown = false;
        for (let i = 0; i < 18; i++) if (cur[i]) anyDown = true;
        if (filterOk) {
          if (!capture.armed) {
            if (!anyDown) capture.armed = true;
          } else {
            let capturedTok = null;
            // 1) Any newly pressed logical button
            for (let i = 0; i < 18; i++) {
              if (cur[i] === 1 && s.prev[i] === 0) { capturedTok = `btn:${i}`; s.swallow[i] = 1; break; }
            }
            // 2) Fallback: any non-stick trigger axis pulled past threshold
            if (!capturedTok) {
              const stickAxes = new Set([0, 1, rsXIdx, rsYIdx]);
              for (let ai = 0; ai < nAxes; ai++) {
                if (stickAxes.has(ai)) continue;
                if (axisAct[ai * 2] === 1 && s.axisPrevAct[ai * 2] === 0) { capturedTok = `axis+:${ai}`; break; }
                if (axisAct[ai * 2 + 1] === 1 && s.axisPrevAct[ai * 2 + 1] === 0) { capturedTok = `axis-:${ai}`; break; }
              }
            }
            if (capturedTok) {
              const cb = capture.cb;
              capture = null;
              s.menuExitLock = 0.25;
              for (let i = 0; i < 20; i++) s.swallow[i] = 1;
              cb(capturedTok, si);
            }
          }
        }
        for (let i = 0; i < 20; i++) s.prev[i] = cur[i];
        s.axisPrevAct.set(axisAct);
        s.prevInMenu = slotInMenu;
        s.state = {
          slot: si, connected: s.connected, active: s.active, id: s.padId, style: s.style,
          ls, rs, attackHeld: false, labelsHeld: false, inMenu: slotInMenu, anyInput,
        };
        continue;
      }

      const act = (id) => actionState(id, binds, cur, s.prev, s.swallow, axisAct, s.axisPrevAct);

      if (slotInMenu) {
        const allowMenu = !hooks.canControlMenu || hooks.canControlMenu(si);
        if (allowMenu) {
          let dir = '';
          if ((cur[12] && !s.swallow[12]) || ls[1] < -0.55) dir = 'up';
          else if ((cur[13] && !s.swallow[13]) || ls[1] > 0.55) dir = 'down';
          else if ((cur[14] && !s.swallow[14]) || ls[0] < -0.55) dir = 'left';
          else if ((cur[15] && !s.swallow[15]) || ls[0] > 0.55) dir = 'right';

          if (dir) {
            if (dir !== s.lastNavDir) {
              s.lastNavDir = dir;
              s.navRepeatT = 0.32;
              if (hooks.onMenuNav) hooks.onMenuNav(dir, si);
            } else {
              s.navRepeatT -= dt;
              if (s.navRepeatT <= 0) {
                s.navRepeatT = 0.13;
                if (hooks.onMenuNav) hooks.onMenuNav(dir, si);
              }
            }
          } else {
            s.lastNavDir = '';
            s.navRepeatT = 0;
          }

          const confirmBtn = s.style === 'nintendo' ? 1 : 0;
          const cancelBtn = s.style === 'nintendo' ? 0 : 1;
          if (just(confirmBtn)) {
            s.swallow[confirmBtn] = 1;
            hooks.onMenuNav && hooks.onMenuNav('confirm', si);
          } else if (act('pause').just) {
            swallowActionTokens('pause', binds, s);
            s.menuExitLock = 0.22;
            hooks.onMenuNav && hooks.onMenuNav('start', si);
          } else if (just(cancelBtn)) {
            s.swallow[cancelBtn] = 1;
            s.menuExitLock = 0.22;
            hooks.onMenuNav && hooks.onMenuNav('cancel', si);
          } else if (just(2)) hooks.onMenuNav && hooks.onMenuNav('secondary', si);
          else if (act('inventory').just) {
            swallowActionTokens('inventory', binds, s);
            s.menuExitLock = 0.22;
            hooks.onMenuNav && hooks.onMenuNav('toggleInv', si);
          }
          if (just(4)) hooks.onMenuNav && hooks.onMenuNav('tabPrev', si);
          if (just(5)) hooks.onMenuNav && hooks.onMenuNav('tabNext', si);
          if (just(6)) hooks.onMenuNav && hooks.onMenuNav('playerPrev', si);
          if (just(7)) hooks.onMenuNav && hooks.onMenuNav('playerNext', si);
          if (Math.abs(rs[1]) > 0.15 && hooks.onMenuScroll) hooks.onMenuScroll(rs[1] * dt, si);
        }
      } else if (s.active) {
        let isBound = hooks.isPadBound ? hooks.isPadBound(si) : (si === 0);
        const locked = s.menuExitLock > 0;
        if (!isBound) {
          if (!locked && (act('pause').just || just(0) || just(1))) {
            swallowActionTokens('pause', binds, s);
            s.swallow[0] = 1; s.swallow[1] = 1;
            if (hooks.onUnboundPress) {
              const openedMenu = hooks.onUnboundPress(si, { slot: si, id: gp.id, style: s.style, labels: padLabels(s.style, binds) }, act('pause').just ? 'start' : 'face');
              if (openedMenu) {
                slotInMenu = true;
                globalMenuOpened = true;
                s.lastNavDir = '';
                s.navRepeatT = 0;
              }
            }
          } else if (anyInput && hooks.onUnboundMove) {
            hooks.onUnboundMove(si, { slot: si, id: gp.id, style: s.style, labels: padLabels(s.style, binds) });
            isBound = hooks.isPadBound ? hooks.isPadBound(si) : false;
          }
        }
        if (isBound && !locked && !slotInMenu) {
          if (act('pause').just) {
            swallowActionTokens('pause', binds, s);
            hooks.onAction && hooks.onAction('pause', si);
            const opened = isMenuFn ? !!inMenuOrFn(si) : true;
            if (opened) {
              s.menuExitLock = 0.22;
              s.lastNavDir = '';
              s.navRepeatT = 0;
              for (let i = 0; i < 20; i++) if (cur[i]) s.swallow[i] = 1;
              slotInMenu = true;
              if (!isMenuFn) globalMenuOpened = true;
            }
          } else if (act('inventory').just) {
            swallowActionTokens('inventory', binds, s);
            hooks.onAction && hooks.onAction('inventory', si);
            const opened = isMenuFn ? !!inMenuOrFn(si) : true;
            if (opened) {
              s.menuExitLock = 0.22;
              s.lastNavDir = '';
              s.navRepeatT = 0;
              for (let i = 0; i < 20; i++) if (cur[i]) s.swallow[i] = 1;
              slotInMenu = true;
              if (!isMenuFn) globalMenuOpened = true;
            }
          } else {
            if (act('map').just) hooks.onAction && hooks.onAction('map', si);
            if (act('stim').just) hooks.onAction && hooks.onAction('stim', si);
            if (act('rotL').just) hooks.onAction && hooks.onAction('rotL', si);
            if (act('rotR').just) hooks.onAction && hooks.onAction('rotR', si);
            if (act('pulse').just) hooks.onAction && hooks.onAction('pulse', si);
            if (act('nova').just) hooks.onAction && hooks.onAction('nova', si);
            if (act('dash').just) hooks.onAction && hooks.onAction('dash', si);
            if (act('lan').just) hooks.onAction && hooks.onAction('lan', si);
            if (act('interact').just) {
              hooks.onAction && hooks.onAction('south', si);
              const opened = isMenuFn
                ? (!!inMenuOrFn(si) || !!(hooks.isInMenu && hooks.isInMenu(si)))
                : !!(hooks.isInMenu && hooks.isInMenu(si));
              if (opened) {
                swallowActionTokens('interact', binds, s);
                s.menuExitLock = 0.22;
                s.lastNavDir = '';
                s.navRepeatT = 0;
                for (let i = 0; i < 20; i++) if (cur[i]) s.swallow[i] = 1;
                slotInMenu = true;
                if (!isMenuFn) globalMenuOpened = true;
              }
            }
          }
        }
      }

      const atk = !slotInMenu && s.active && s.menuExitLock <= 0 && act('attack').on;
      const lblOn = !slotInMenu && s.active && act('labels').on;

      for (let i = 0; i < 20; i++) s.prev[i] = cur[i];
      s.axisPrevAct.set(axisAct);
      s.prevInMenu = slotInMenu;
      s.state = {
        slot: si,
        connected: s.connected,
        active: s.active,
        id: s.padId,
        style: s.style,
        ls,
        rs,
        attackHeld: atk,
        labelsHeld: lblOn,
        inMenu: slotInMenu,
        anyInput,
      };
    }

    const nowAnyActive = anyActive();
    if (nowAnyActive !== wasAnyActive && hooks.onActiveChange) {
      hooks.onActiveChange(nowAnyActive, primaryStyle());
    }
    return slots.map((s) => s.state);
  }

  function poll(dt, inMenuOrFn, stylePref) {
    const all = pollAll(dt, inMenuOrFn, stylePref);
    return all.find((x) => x.connected && x.active) || all.find((x) => x.connected) || all[0];
  }

  function setInactive(onlySlot) {
    const wasAny = anyActive();
    if (onlySlot !== undefined && onlySlot >= 0) {
      if (slots[onlySlot] && slots[onlySlot].active) {
        slots[onlySlot].active = false;
        slots[onlySlot].state.active = false;
        if (hooks.onSlotActive) hooks.onSlotActive(onlySlot, false, slots[onlySlot].style);
      }
    } else if (onlySlot === undefined) {
      for (const s of slots) {
        const was = s.active;
        s.active = false; s.state.active = false;
        if (was && hooks.onSlotActive) hooks.onSlotActive(s.slot, false, s.style);
      }
    }
    const nowAny = anyActive();
    if (wasAny && !nowAny && hooks.onActiveChange) hooks.onActiveChange(false, primaryStyle());
  }

  // Synchronously detect whether a DOM mouse move/click is actually SteamOS Desktop Mode
  // emulating the mouse from a connected controller's right stick or triggers (slots 0..7).
  // Returns the matching pad slot index (>= 0), or -1 if this looks like a genuine mouse event.
  // Optional `allowedSlotFn(slot)` lets multi-player KB+M P1 ignore P2-P4 pads while still catching P1's pad.
  function detectSyntheticMouseSlot(kind = 'move', allowedSlotFn = null) {
    const nowMs = performance.now();
    const list = rawPads();
    for (let si = 0; si < MAX_RAW_PADS; si++) {
      if (allowedSlotFn && !allowedSlotFn(si)) continue;
      const s = slots[si];
      if (s.connected) {
        if (kind === 'move' && (nowMs - s.lastRsMs) < 420) return si;
        if (kind === 'click' && ((nowMs - s.lastBtnMs) < 360 || (nowMs - s.lastRsMs) < 260)) return si;
      }
      const gp = isRealGamepad(list[si]) ? list[si] : null;
      if (!gp) continue;
      const ev = s.connected ? s.evdev : isEvdevLayout(gp);
      const rsX = gp.axes[ev ? 3 : 2] || 0;
      const rsY = gp.axes[ev ? 4 : 3] || 0;
      if (Math.hypot(rsX, rsY) > 0.13) return si;
      // Also check ANY non-left-stick axis deflected from calibrated rest (catches unusual Linux/SteamOS evdev mappings!)
      if (s.connected && s.axisInit && gp.axes) {
        const nA = Math.min(8, gp.axes.length);
        for (let ai = 2; ai < nA; ai++) {
          if (Math.abs((gp.axes[ai] || 0) - (s.axisRest[ai] || 0)) > 0.16) return si;
        }
      }
      if (kind === 'click') {
        if (ev) {
          const lt = ((gp.axes[2] ?? -1) + 1) * 0.5;
          const rt = ((gp.axes[5] ?? -1) + 1) * 0.5;
          if (evalTrigger(s, 0, lt, lt > 0.5, false) || evalTrigger(s, 1, rt, rt > 0.5, false)) return si;
          if (btnRaw(gp, 0).pressed || btnRaw(gp, 1).pressed) return si;
        } else {
          const lt = btnRaw(gp, 6), rt = btnRaw(gp, 7);
          if (evalTrigger(s, 0, lt.raw, lt.pressed, false) || evalTrigger(s, 1, rt.raw, rt.pressed, false)) return si;
          if (btnRaw(gp, 0).pressed || btnRaw(gp, 1).pressed) return si;
        }
      }
    }
    return -1;
  }

  function isSyntheticMouseEvent(kind = 'move', allowedSlotFn = null) {
    return detectSyntheticMouseSlot(kind, allowedSlotFn) >= 0;
  }

  function setActive(slot) {
    const s = slots[slot];
    if (!s || !s.connected) return;
    const wasAny = anyActive();
    const nowMs = performance.now();
    s.lastInputMs = nowMs;
    if (!s.active) {
      s.active = true;
      s.state.active = true;
      if (hooks.onSlotActive) hooks.onSlotActive(slot, true, s.style);
      if (!wasAny && hooks.onActiveChange) hooks.onActiveChange(true, primaryStyle());
    }
  }

  function lastAnyInputTime() {
    let best = 0;
    for (let i = 0; i < MAX_RAW_PADS; i++) {
      if (slots[i].connected && slots[i].lastInputMs > best) best = slots[i].lastInputMs;
    }
    return best;
  }

  function swallowPad(padSlot) {
    const s = slots[padSlot];
    if (!s) return;
    s.menuExitLock = 0.24;
    for (let i = 0; i < 20; i++) s.swallow[i] = 1;
  }

  function swallowSlot(si) {
    const s = slots[si];
    if (!s) return;
    s.menuExitLock = Math.max(s.menuExitLock, 0.22);
    s.lastNavDir = '';
    s.navRepeatT = 0;
    for (let i = 0; i < 20; i++) s.swallow[i] = 1;
  }

  function startCapture(cb, filterSlot = -1) {
    capture = { cb, armed: false, filterSlot };
  }

  function cancelCapture() {
    capture = null;
  }

  function diagnostics() {
    return slots.filter((s) => s.connected && s.diag).map((s) => s.diag);
  }

  function ignoredSlots() {
    const list = rawPads();
    const out = [];
    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const gp = list[si];
      if (!gp || !gp.connected || isRealGamepad(gp)) continue;
      out.push({
        slot: si,
        id: gp.id || '(unknown HID)',
        nButtons: (gp.buttons && gp.buttons.length) || 0,
        nAxes: (gp.axes && gp.axes.length) || 0,
      });
    }
    return out;
  }

  function displayNumber(slot) {
    const conn = slots.filter((s) => s.connected).map((s) => s.slot);
    const idx = conn.indexOf(slot);
    return idx >= 0 ? idx + 1 : (slot + 1);
  }

  return {
    poll,
    pollAll,
    rumble,
    setActive,
    setInactive,
    swallowPad,
    swallowSlot,
    recalibrate,
    startCapture,
    cancelCapture,
    isCapturing: () => !!capture,
    diagnostics,
    ignoredSlots,
    displayNumber,
    isActive: anyActive,
    isConnected: anyConnected,
    connectedSlots: () => slots.filter((s) => s.connected).map((s) => s.slot),
    connectedCount: () => slots.filter((s) => s.connected).length,
    getSlot: (i) => (slots[i] ? slots[i].state : emptyPadState(i)),
    lastInputTime: (i) => (slots[i] ? slots[i].lastInputMs : 0),
    lastAnyInputTime,
    detectSyntheticMouseSlot,
    isSyntheticMouseEvent,
    getStyle: primaryStyle,
  };
}
