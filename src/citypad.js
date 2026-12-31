// Gamepad flight & editor controller for SHAPE//CITY (City Builder mode).
// Supports up to 8 raw browser gamepad slots (so secondary Bluetooth/USB controllers
// on SteamOS / Linux seamlessly take over when slot 0 is idle), Xbox & Nintendo Switch Pro
// styles, both W3C 'standard' and raw Linux 'evdev' layouts, inverted/midpoint trigger
// calibration, and synchronous SteamOS desktop-mode mouse-emulation filtering.

import { detectStyle, isRealGamepad } from './levels/gamepad.js';

const DEAD = 0.16;
const MAX_RAW_PADS = 8;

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

function isEvdev(gp, axisRest = null) {
  if (!gp || gp.mapping === 'standard') return false;
  const nA = (gp.axes && gp.axes.length) || 0;
  const nB = (gp.buttons && gp.buttons.length) || 0;
  if (nA < 6) return false;
  if (nB <= 15) return true;
  if (axisRest) {
    if (Math.abs(axisRest[2] || 0) > 0.72 || Math.abs(axisRest[5] || 0) > 0.72) return true;
  } else {
    if (Math.abs(gp.axes[2] || 0) > 0.72 || Math.abs(gp.axes[5] || 0) > 0.72) return true;
  }
  return false;
}

export function cityPadLabels(style) {
  if (style === 'nintendo') {
    return {
      name: 'Nintendo Pro',
      fire: 'ZR', alt: 'ZL', prev: 'L', next: 'R',
      radial: 'X', undo: 'Y', up: 'B', down: 'A',
      confirm: 'A', cancel: 'B',
      boost: 'L3', day: '−', world: '+',
    };
  }
  return {
    name: 'Xbox',
    fire: 'RT', alt: 'LT', prev: 'LB', next: 'RB',
    radial: 'Y', undo: 'X', up: 'A', down: 'B',
    confirm: 'A', cancel: 'B',
    boost: 'L3', day: 'View', world: 'Menu',
  };
}

export function createCityGamepad(hooks = {}) {
  const slots = Array.from({ length: MAX_RAW_PADS }, (_, slot) => ({
    slot,
    connected: false,
    padId: '',
    style: 'xbox',
    evdev: false,
    prev: new Uint8Array(20),
    swallow: new Uint8Array(20),
    trigMode: ['zero', 'zero'],
    trigBase: [0, 0],
    trigPrevRaw: [0, 0],
    trigStillN: [0, 0],
    axisRest: new Float32Array(12),
    axisInit: false,
    lastInputMs: 0,
    lastRsMs: 0,
    lastBtnMs: 0,
    lastRumbleMs: 0,
    lastRumbleMag: 0,
  }));

  let activeSlot = -1;
  let active = false;
  let boostToggle = false;
  let lastInputMs = 0;

  function calibrateTrig(s, ti, raw) {
    s.trigPrevRaw[ti] = raw;
    s.trigStillN[ti] = 0;
    if (raw >= 0.85) { s.trigMode[ti] = 'inv'; s.trigBase[ti] = raw; }
    else if (raw >= 0.35) { s.trigMode[ti] = 'mid'; s.trigBase[ti] = raw; }
    else { s.trigMode[ti] = 'zero'; s.trigBase[ti] = 0; }
  }

  function evalTrig(s, ti, raw, pressed, prevOn) {
    if (s.trigMode[ti] === 'mid' && raw < 0.12 && !pressed) {
      s.trigMode[ti] = 'zero'; s.trigBase[ti] = 0; s.trigStillN[ti] = 0;
    }
    if (s.trigMode[ti] === 'zero' && raw >= 0.44 && raw <= 0.56) {
      if (Math.abs(raw - s.trigPrevRaw[ti]) < 0.015) s.trigStillN[ti]++;
      else s.trigStillN[ti] = 0;
      if (s.trigStillN[ti] >= 18) { s.trigMode[ti] = 'mid'; s.trigBase[ti] = raw; }
    } else {
      s.trigStillN[ti] = 0;
    }
    s.trigPrevRaw[ti] = raw;
    if (s.trigMode[ti] === 'inv') return (prevOn ? raw < 0.78 : raw < 0.62) ? 1 : 0;
    if (s.trigMode[ti] === 'mid') {
      if (!pressed && raw < s.trigBase[ti]) s.trigBase[ti] = raw;
      return (prevOn ? raw > Math.max(0.62, s.trigBase[ti] + 0.12) : raw > Math.max(0.75, s.trigBase[ti] + 0.24)) ? 1 : 0;
    }
    if (pressed && (raw >= 0.98 || raw === 0)) return 1;
    return (prevOn ? (raw > 0.18 || pressed) : raw > 0.35) ? 1 : 0;
  }

  function rawPads() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
    return navigator.getGamepads() || [];
  }

  function anyConnected() {
    return slots.some((s) => s.connected);
  }

  function currentStyle() {
    if (activeSlot >= 0 && slots[activeSlot].connected) return slots[activeSlot].style;
    const first = slots.find((s) => s.connected);
    return first ? first.style : 'xbox';
  }

  function rumble(strong = 0.45, weak = 0.3, duration = 120) {
    if (!active || activeSlot < 0 || !slots[activeSlot].connected) return;
    const s = slots[activeSlot];
    const nowMs = performance.now();
    const mag = Math.max(strong, weak);
    if ((nowMs - s.lastRumbleMs) < 110 && mag <= s.lastRumbleMag + 0.15) return;
    s.lastRumbleMs = nowMs;
    s.lastRumbleMag = mag;
    const gp = rawPads()[activeSlot];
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

  function setActive(slot) {
    const idx = (typeof slot === 'number' && slot >= 0 && slots[slot] && slots[slot].connected)
      ? slot
      : (activeSlot >= 0 && slots[activeSlot].connected ? activeSlot : slots.findIndex((x) => x.connected));
    if (idx < 0) return;
    activeSlot = idx;
    const nowMs = performance.now();
    lastInputMs = nowMs;
    slots[idx].lastInputMs = nowMs;
    if (!active) {
      active = true;
      if (hooks.onActiveChange) hooks.onActiveChange(true, slots[idx].style);
    }
  }

  function swallowButtons() {
    if (activeSlot < 0 || !slots[activeSlot]) return;
    const s = slots[activeSlot];
    for (let i = 0; i < 20; i++) if (s.prev[i]) s.swallow[i] = 1;
  }

  function setInactive() {
    if (!active) return;
    active = false;
    if (hooks.onActiveChange) hooks.onActiveChange(false, currentStyle());
  }

  // Synchronously detect SteamOS desktop-mode right-stick / trigger mouse emulation across ALL slots (0..7)
  // and immediately re-activate that controller so unplugging a wireless mouse never leaves it stuck in mouse mode!
  function isSyntheticMouseEvent(kind = 'move') {
    const nowMs = performance.now();
    const list = rawPads();
    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const s = slots[si];
      let matched = false;
      if (s.connected) {
        if (kind === 'move' && (nowMs - s.lastRsMs) < 420) matched = true;
        if (kind === 'click' && ((nowMs - s.lastBtnMs) < 360 || (nowMs - s.lastRsMs) < 260)) matched = true;
      }
      if (!matched) {
        const gp = isRealGamepad(list[si]) ? list[si] : null;
        if (!gp) continue;
        const ev = s.connected ? s.evdev : isEvdev(gp);
        const rsX = gp.axes[ev ? 3 : 2] || 0;
        const rsY = gp.axes[ev ? 4 : 3] || 0;
        if (Math.hypot(rsX, rsY) > 0.13) matched = true;
        else if (s.connected && s.axisInit && gp.axes) {
          const nA = Math.min(8, gp.axes.length);
          for (let ai = 2; ai < nA; ai++) {
            if (Math.abs((gp.axes[ai] || 0) - (s.axisRest[ai] || 0)) > 0.16) { matched = true; break; }
          }
        }
        if (!matched && kind === 'click') {
          if (ev) {
            const lt = ((gp.axes[2] ?? -1) + 1) * 0.5;
            const rt = ((gp.axes[5] ?? -1) + 1) * 0.5;
            if (evalTrig(s, 0, lt, lt > 0.5, false) || evalTrig(s, 1, rt, rt > 0.5, false)) matched = true;
            else if (btnRaw(gp, 0).pressed || btnRaw(gp, 1).pressed) matched = true;
          } else {
            const lt = btnRaw(gp, 6), rt = btnRaw(gp, 7);
            if (evalTrig(s, 0, lt.raw, lt.pressed, false) || evalTrig(s, 1, rt.raw, rt.pressed, false)) matched = true;
            else if (btnRaw(gp, 0).pressed || btnRaw(gp, 1).pressed) matched = true;
          }
        }
      }
      if (matched) {
        lastInputMs = nowMs;
        if (s.connected) {
          s.lastInputMs = nowMs;
          if (activeSlot !== si) activeSlot = si;
          if (!active) {
            active = true;
            if (hooks.onActiveChange) hooks.onActiveChange(true, s.style);
          }
        }
        return true;
      }
    }
    return false;
  }

  function poll() {
    const list = rawPads();
    const nowMs = performance.now();
    const readouts = new Array(MAX_RAW_PADS).fill(null);

    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const s = slots[si];
      const gp = isRealGamepad(list[si]) ? list[si] : null;
      if (!gp) {
        if (s.connected) {
          s.connected = false;
          s.padId = '';
          s.evdev = false;
          s.axisInit = false;
          s.prev.fill(0);
          s.lastInputMs = 0;
          s.lastRsMs = 0;
          s.lastBtnMs = 0;
          if (activeSlot === si) activeSlot = -1;
          if (!anyConnected()) {
            if (active) setInactive();
            if (hooks.onDisconnect) hooks.onDisconnect();
          }
        }
        continue;
      }

      const justConnected = !s.connected || gp.id !== s.padId;
      if (justConnected || !s.axisInit) {
        const nA = Math.min(12, (gp.axes && gp.axes.length) || 0);
        for (let ai = 0; ai < nA; ai++) s.axisRest[ai] = gp.axes[ai] || 0;
        s.axisInit = true;
      }
      const ev = isEvdev(gp, s.axisRest);
      if (justConnected) {
        const hadAny = anyConnected();
        s.connected = true;
        s.padId = gp.id;
        s.evdev = ev;
        s.style = detectStyle(gp.id, 'auto');
        const ltRaw = ev ? ((gp.axes[2] ?? -1) + 1) * 0.5 : btnRaw(gp, 6).raw;
        const rtRaw = ev ? ((gp.axes[5] ?? -1) + 1) * 0.5 : btnRaw(gp, 7).raw;
        calibrateTrig(s, 0, ltRaw);
        calibrateTrig(s, 1, rtRaw);
        s.prev.fill(0);
        if (activeSlot < 0) activeSlot = si;
        if (!hadAny && hooks.onConnect) hooks.onConnect({ slot: si, id: gp.id, style: s.style, labels: cityPadLabels(s.style) });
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
        cur[6] = evalTrig(s, 0, ltRaw, ltRaw > 0.5, s.prev[6] === 1);
        cur[7] = evalTrig(s, 1, rtRaw, rtRaw > 0.5, s.prev[7] === 1);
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
          if (i === 6 || i === 7) cur[i] = evalTrig(s, i - 6, raw, pressed, s.prev[i] === 1);
          else cur[i] = (hasPressed ? pressed : raw > 0.5) ? 1 : 0;
        }
      }

      const rsMoved = Math.hypot(rs[0], rs[1]) > 0.05;
      let btnPressed = false;
      for (let i = 0; i < 18; i++) if (cur[i]) btnPressed = true;
      const any = Math.hypot(ls[0], ls[1]) > 0.05 || rsMoved || btnPressed;
      if (any) {
        s.lastInputMs = nowMs;
        if (rsMoved) s.lastRsMs = nowMs;
        if (btnPressed) s.lastBtnMs = nowMs;
        lastInputMs = nowMs;
        // Seamless secondary-controller takeover: whichever controller is actively used owns City Builder!
        if (activeSlot !== si) {
          activeSlot = si;
          if (hooks.onSwitch) hooks.onSwitch({ slot: si, id: gp.id, style: s.style, labels: cityPadLabels(s.style) });
        }
        if (!active) {
          active = true;
          if (hooks.onActiveChange) hooks.onActiveChange(true, s.style);
        }
      }

      readouts[si] = { s, ls, rs, cur };
    }

    if (activeSlot < 0 || !readouts[activeSlot]) {
      const first = slots.find((x) => x.connected);
      if (first) activeSlot = first.slot;
    }

    let out = null;
    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const rd = readouts[si];
      if (!rd) continue;
      const { s, ls, rs, cur } = rd;
      if (si === activeSlot) {
        for (let i = 0; i < 20; i++) {
          if (s.swallow[i] && cur[i] === 0) s.swallow[i] = 0;
        }
        const held = (i) => cur[i] === 1 && !s.swallow[i];
        const just = (i) => cur[i] === 1 && s.prev[i] === 0 && !s.swallow[i];
        const rel = (i) => cur[i] === 0 && s.prev[i] === 1;
        if (just(10)) boostToggle = !boostToggle;
        const confirmBtn = s.style === 'nintendo' ? 1 : 0;
        const cancelBtn = s.style === 'nintendo' ? 0 : 1;
        out = {
          slot: si,
          connected: true,
          active,
          style: s.style,
          ls,
          rs,
          up: held(0),
          down: held(1),
          confirmJust: just(confirmBtn),
          cancelJust: just(cancelBtn),
          boost: boostToggle || held(10),
          fire: held(7),
          fireJust: just(7),
          fireRel: rel(7),
          alt: held(6),
          altJust: just(6),
          altRel: rel(6),
          lbHeld: held(4),
          lbJust: just(4),
          lbRel: rel(4),
          prevTool: just(4),
          nextTool: just(5),
          radialToggle: just(3),
          undo: just(2),
          dUp: just(12),
          dDown: just(13),
          dLeft: just(14),
          dRight: just(15),
          toggleDay: just(8) || just(11),
          worldMenu: just(9),
        };
      }
      for (let i = 0; i < 20; i++) s.prev[i] = cur[i];
    }
    return out;
  }

  return {
    poll,
    rumble,
    setActive,
    setInactive,
    swallowButtons,
    isSyntheticMouseEvent,
    isActive: () => active,
    isConnected: anyConnected,
    getStyle: currentStyle,
    getActiveSlot: () => activeSlot,
    displayNumber: (slot) => {
      const conn = slots.filter((x) => x.connected).map((x) => x.slot);
      const idx = conn.indexOf(slot);
      return idx >= 0 ? idx + 1 : (slot + 1);
    },
    lastInputTime: () => lastInputMs,
  };
}
