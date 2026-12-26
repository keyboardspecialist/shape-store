// Gamepad flight & editor controller for SHAPE//CITY (City Builder mode).
// Supports Xbox & Nintendo Switch Pro styles, both W3C 'standard' and Linux/SteamOS
// Firefox raw 'evdev' (mapping === '') layouts, and inverted/midpoint trigger calibration.

import { detectStyle } from './levels/gamepad.js';

const DEAD = 0.16;

function radialStick(ax, ay) {
  const l = Math.hypot(ax || 0, ay || 0);
  if (l < DEAD) return [0, 0];
  const s = Math.min(1, (l - DEAD) / (1 - DEAD));
  // Gentle quadratic response curve for smooth precision aiming + fast turns
  const c = s * (0.45 + 0.55 * s);
  return [(ax / l) * c, (ay / l) * c];
}

function btnRaw(gp, i) {
  const b = gp.buttons && gp.buttons[i];
  if (!b) return { raw: 0, pressed: false, hasPressed: false };
  if (typeof b === 'number') return { raw: b, pressed: b > 0.5, hasPressed: false };
  const raw = typeof b.value === 'number' ? b.value : (b.pressed ? 1 : 0);
  const hasPressed = typeof b.pressed === 'boolean';
  return { raw, pressed: hasPressed ? b.pressed : raw > 0.5, hasPressed };
}

function isEvdev(gp) {
  if (!gp || gp.mapping === 'standard') return false;
  const nA = (gp.axes && gp.axes.length) || 0;
  const nB = (gp.buttons && gp.buttons.length) || 0;
  return nA >= 6 && nB <= 15;
}

export function cityPadLabels(style) {
  if (style === 'nintendo') {
    return {
      name: 'Nintendo Pro',
      fire: 'ZR', alt: 'ZL', prev: 'L', next: 'R',
      cat: 'X', undo: 'Y', up: 'B', down: 'A',
      boost: 'L3', day: '−', ui: '+',
    };
  }
  return {
    name: 'Xbox',
    fire: 'RT', alt: 'LT', prev: 'LB', next: 'RB',
    cat: 'Y', undo: 'X', up: 'A', down: 'B',
    boost: 'L3', day: 'View', ui: 'Menu',
  };
}

export function createCityGamepad(hooks = {}) {
  let padIdx = -1;
  let connected = false;
  let active = false;
  let style = 'xbox';
  let padId = '';
  const prev = new Uint8Array(20);
  const trigMode = ['zero', 'zero'];
  const trigBase = [0, 0];
  const trigPrevRaw = [0, 0];
  const trigStillN = [0, 0];
  let boostToggle = false;
  let lastInputMs = 0;

  function calibrateTrig(ti, raw) {
    trigPrevRaw[ti] = raw;
    trigStillN[ti] = 0;
    if (raw >= 0.85) { trigMode[ti] = 'inv'; trigBase[ti] = raw; }
    else if (raw >= 0.35) { trigMode[ti] = 'mid'; trigBase[ti] = raw; }
    else { trigMode[ti] = 'zero'; trigBase[ti] = 0; }
  }

  function evalTrig(ti, raw, pressed, prevOn) {
    if (trigMode[ti] === 'mid' && raw < 0.12 && !pressed) {
      trigMode[ti] = 'zero'; trigBase[ti] = 0; trigStillN[ti] = 0;
    }
    if (trigMode[ti] === 'zero' && raw >= 0.44 && raw <= 0.56) {
      if (Math.abs(raw - trigPrevRaw[ti]) < 0.015) trigStillN[ti]++;
      else trigStillN[ti] = 0;
      if (trigStillN[ti] >= 18) { trigMode[ti] = 'mid'; trigBase[ti] = raw; }
    } else {
      trigStillN[ti] = 0;
    }
    trigPrevRaw[ti] = raw;
    if (trigMode[ti] === 'inv') return (prevOn ? raw < 0.78 : raw < 0.62) ? 1 : 0;
    if (trigMode[ti] === 'mid') {
      if (!pressed && raw < trigBase[ti]) trigBase[ti] = raw;
      return (prevOn ? raw > Math.max(0.62, trigBase[ti] + 0.12) : raw > Math.max(0.75, trigBase[ti] + 0.24)) ? 1 : 0;
    }
    if (pressed && (raw >= 0.98 || raw === 0)) return 1;
    return (prevOn ? (raw > 0.18 || pressed) : raw > 0.35) ? 1 : 0;
  }

  function rawPads() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
    return navigator.getGamepads() || [];
  }

  function rumble(strong = 0.45, weak = 0.3, duration = 120) {
    if (!connected || !active || padIdx < 0) return;
    const gp = rawPads()[padIdx];
    const act = gp && gp.vibrationActuator;
    if (!act || !act.playEffect) return;
    try {
      act.playEffect('dual-rumble', {
        startDelay: 0, duration,
        weakMagnitude: Math.max(0, Math.min(1, weak)),
        strongMagnitude: Math.max(0, Math.min(1, strong)),
      }).catch(() => {});
    } catch (_) { /* unsupported */ }
  }

  function setInactive() {
    if (!active) return;
    active = false;
    if (hooks.onActiveChange) hooks.onActiveChange(false, style);
  }

  function poll() {
    const list = rawPads();
    let gp = (padIdx >= 0 && list[padIdx] && list[padIdx].connected) ? list[padIdx] : null;
    if (!gp) {
      for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].connected) { gp = list[i]; padIdx = i; break; }
      }
    }
    if (!gp) {
      if (connected) {
        connected = false;
        padIdx = -1;
        padId = '';
        prev.fill(0);
        if (active) setInactive();
        if (hooks.onDisconnect) hooks.onDisconnect();
      }
      return null;
    }

    const ev = isEvdev(gp);
    const justConnected = !connected || gp.id !== padId;
    if (justConnected) {
      const wasConn = connected;
      connected = true;
      padId = gp.id;
      style = detectStyle(gp.id, 'auto');
      const ltRaw = ev ? ((gp.axes[2] ?? -1) + 1) * 0.5 : btnRaw(gp, 6).raw;
      const rtRaw = ev ? ((gp.axes[5] ?? -1) + 1) * 0.5 : btnRaw(gp, 7).raw;
      calibrateTrig(0, ltRaw);
      calibrateTrig(1, rtRaw);
      prev.fill(0);
      if (!wasConn && hooks.onConnect) hooks.onConnect({ id: gp.id, style, labels: cityPadLabels(style) });
    }

    const ls = radialStick(gp.axes[0], gp.axes[1]);
    const rs = radialStick(gp.axes[ev ? 3 : 2], gp.axes[ev ? 4 : 3]);
    const cur = new Uint8Array(20);
    const nBtn = Math.min(20, (gp.buttons && gp.buttons.length) || 0);
    const nAxes = Math.min(12, (gp.axes && gp.axes.length) || 0);
    const ltRaw = ev ? ((gp.axes[2] ?? -1) + 1) * 0.5 : btnRaw(gp, 6).raw;
    const rtRaw = ev ? ((gp.axes[5] ?? -1) + 1) * 0.5 : btnRaw(gp, 7).raw;

    if (ev) {
      const rb = (i) => { const r = btnRaw(gp, i); return (r.hasPressed ? r.pressed : r.raw > 0.5) ? 1 : 0; };
      cur[0] = rb(0); cur[1] = rb(1); cur[2] = rb(2); cur[3] = rb(3);
      cur[4] = rb(4); cur[5] = rb(5);
      cur[6] = evalTrig(0, ltRaw, ltRaw > 0.5, prev[6] === 1);
      cur[7] = evalTrig(1, rtRaw, rtRaw > 0.5, prev[7] === 1);
      cur[8] = rb(6); cur[9] = rb(7); cur[16] = rb(8); cur[10] = rb(9); cur[11] = rb(10);
      const dx = nAxes > 6 ? (gp.axes[6] || 0) : 0;
      const dy = nAxes > 7 ? (gp.axes[7] || 0) : 0;
      cur[12] = dy < -0.5 ? 1 : 0;
      cur[13] = dy > 0.5 ? 1 : 0;
      cur[14] = dx < -0.5 ? 1 : 0;
      cur[15] = dx > 0.5 ? 1 : 0;
    } else {
      for (let i = 0; i < nBtn; i++) {
        const { raw, pressed, hasPressed } = btnRaw(gp, i);
        if (i === 6 || i === 7) cur[i] = evalTrig(i - 6, raw, pressed, prev[i] === 1);
        else cur[i] = (hasPressed ? pressed : raw > 0.5) ? 1 : 0;
      }
    }

    let any = Math.hypot(ls[0], ls[1]) > 0.05 || Math.hypot(rs[0], rs[1]) > 0.05;
    for (let i = 0; i < 18; i++) if (cur[i]) any = true;
    if (any) {
      lastInputMs = performance.now();
      if (!active) {
        active = true;
        if (hooks.onActiveChange) hooks.onActiveChange(true, style);
      }
    }

    const just = (i) => cur[i] === 1 && prev[i] === 0;
    const rel = (i) => cur[i] === 0 && prev[i] === 1;
    if (just(10)) boostToggle = !boostToggle;

    const out = {
      connected,
      active,
      style,
      ls,
      rs,
      up: cur[0] === 1,
      down: cur[1] === 1,
      boost: boostToggle || cur[10] === 1,
      fire: cur[7] === 1,
      fireJust: just(7),
      fireRel: rel(7),
      alt: cur[6] === 1,
      altJust: just(6),
      altRel: rel(6),
      prevTool: just(4),
      nextTool: just(5),
      nextCat: just(3),
      undo: just(2),
      dUp: just(12),
      dDown: just(13),
      dLeft: just(14),
      dRight: just(15),
      toggleDay: just(8) || just(11),
      toggleUI: just(9),
    };

    for (let i = 0; i < 20; i++) prev[i] = cur[i];
    return out;
  }

  return {
    poll,
    rumble,
    setInactive,
    isActive: () => active,
    isConnected: () => connected,
    getStyle: () => style,
    lastInputTime: () => lastInputMs,
  };
}
