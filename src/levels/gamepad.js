// Web Gamepad API driver for SHAPE//DESCENT (Xbox & Nintendo Switch Pro styles).
// Supports up to 8 raw browser gamepad indices (important on SteamOS / Linux where
// virtual controllers may occupy earlier indices) and up to 4 simultaneous co-op players,
// with per-pad twin-stick movement/aiming, ARPG combat buttons, menu navigation,
// menu-exit button swallowing, hot-join detection, and dual-motor rumble.

const DEAD = 0.17;
const MAX_RAW_PADS = 8;
const NINTENDO_RE = /nintendo|switch|pro controller|joy-?con|057e/i;

export function detectStyle(id, pref = 'auto') {
  if (pref === 'xbox' || pref === 'nintendo') return pref;
  return NINTENDO_RE.test(id || '') ? 'nintendo' : 'xbox';
}

export function padLabels(style) {
  if (style === 'nintendo') {
    return {
      name: 'Nintendo Pro',
      confirm: 'A', cancel: 'B', secondary: 'Y',
      attack: 'ZR', pulse: 'R', nova: 'ZL', dash: 'L', lan: 'X',
      stim: '▲', map: '▼', rotL: '◄', rotR: '►',
      interact: 'B', inv: '−', pause: '+', labels: 'L3',
      tabL: 'L', tabR: 'R', playerPrev: 'ZL', playerNext: 'ZR',
    };
  }
  return {
    name: 'Xbox',
    confirm: 'A', cancel: 'B', secondary: 'X',
    attack: 'RT', pulse: 'RB', nova: 'LT', dash: 'LB', lan: 'Y',
    stim: '▲', map: '▼', rotL: '◄', rotR: '►',
    interact: 'A', inv: 'View', pause: 'Menu', labels: 'L3',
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
    style: 'xbox',
    prev: new Uint8Array(20),
    swallow: new Uint8Array(20),
    trigBase: [0, 0],
    trigMidOffset: [false, false],
    trigSeen: [false, false],
    lastInputMs: 0,
    menuExitLock: 0,
    navRepeatT: 0,
    lastNavDir: '',
    state: emptyPadState(slot),
  }));
  let prevInMenu = false;

  function rawPads() {
    if (!navigator.getGamepads) return [];
    return navigator.getGamepads() || [];
  }

  function rumble(strong = 0.4, weak = 0.3, duration = 120, padSlot = 0) {
    const s = slots[padSlot];
    if (!s || !s.connected || !s.active || (hooks.rumbleEnabled && !hooks.rumbleEnabled())) return;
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

  function pollAll(dt, inMenu, stylePref) {
    const list = rawPads();
    const wasAnyActive = anyActive();
    const exitedMenu = prevInMenu && !inMenu;
    // Track if a menu opened during this poll tick so subsequent pads don't fire gameplay actions
    let menuNow = !!inMenu;

    for (let si = 0; si < MAX_RAW_PADS; si++) {
      const s = slots[si];
      const gp = (list[si] && list[si].connected) ? list[si] : null;
      if (!gp) {
        if (s.connected) {
          s.connected = false;
          s.active = false;
          s.padId = '';
          s.prev.fill(0);
          s.swallow.fill(0);
          s.trigBase[0] = 0; s.trigBase[1] = 0;
          s.trigMidOffset[0] = false; s.trigMidOffset[1] = false;
          s.trigSeen[0] = false; s.trigSeen[1] = false;
          s.lastInputMs = 0;
          s.menuExitLock = 0;
          s.state = emptyPadState(si);
          if (hooks.onDisconnect) hooks.onDisconnect(si);
        }
        continue;
      }

      const nextStyle = detectStyle(gp.id, stylePref);
      const justConnected = !s.connected;
      if (!s.connected || gp.id !== s.padId || nextStyle !== s.style) {
        const wasConn = s.connected;
        const styleChanged = wasConn && nextStyle !== s.style;
        s.connected = true;
        s.padId = gp.id;
        s.style = nextStyle;
        if (!wasConn && hooks.onConnect) {
          hooks.onConnect({ slot: si, id: gp.id, style: s.style, labels: padLabels(s.style) });
        } else if (styleChanged && hooks.onStyleChange) {
          hooks.onStyleChange({ slot: si, id: gp.id, style: s.style, labels: padLabels(s.style) });
        }
      }

      const ls = radialStick(gp.axes[0], gp.axes[1]);
      const rs = radialStick(gp.axes[2], gp.axes[3]);
      const cur = new Uint8Array(24);
      const nBtn = Math.min(20, (gp.buttons && gp.buttons.length) || 0);
      if (justConnected) {
        // Calibrate analog triggers (buttons 6 & 7) on connect: on Linux / SteamOS Firefox,
        // uncalibrated evdev triggers often rest at value=0.5 (or 1.0 if inverted) until first pulled.
        for (let ti = 0; ti < 2; ti++) {
          const bi = 6 + ti;
          const { raw } = btnRaw(gp, bi);
          s.trigSeen[ti] = raw > 0.02;
          if (raw > 0.15 && raw < 0.92) {
            s.trigBase[ti] = raw;
            s.trigMidOffset[ti] = true;
          } else {
            s.trigBase[ti] = 0;
            s.trigMidOffset[ti] = false;
            if (raw >= 0.92) {
              s.swallow[bi] = 1;
              s.prev[bi] = 1;
            }
          }
        }
      }
      for (let i = 0; i < nBtn; i++) {
        const { raw, pressed, hasPressed } = btnRaw(gp, i);
        if (i === 6 || i === 7) {
          const ti = i - 6;
          // Late-arriving Linux/SteamOS evdev midpoint: if the very first non-zero reading
          // jumps straight into 0.42..0.58 (e.g. when the right stick wakes up HID reports),
          // calibrate it as the resting midpoint instead of firing a trigger skill!
          if (!s.trigSeen[ti] && raw > 0.02) {
            s.trigSeen[ti] = true;
            if (raw >= 0.42 && raw <= 0.58) {
              s.trigMidOffset[ti] = true;
              s.trigBase[ti] = raw;
            }
          }
          if (raw < 0.15 && !pressed) {
            s.trigMidOffset[ti] = false;
            s.trigBase[ti] = 0;
          }
          if (s.trigMidOffset[ti]) {
            if (!pressed && raw < s.trigBase[ti]) s.trigBase[ti] = raw;
            const onTh = Math.max(0.76, s.trigBase[ti] + 0.24);
            const offTh = Math.max(0.64, s.trigBase[ti] + 0.14);
            cur[i] = (s.prev[i] ? raw > offTh : raw > onTh) ? 1 : 0;
          } else if (raw >= 0.98 && pressed) {
            // Pure digital trigger (e.g. Switch Pro ZL/ZR) or full pull
            cur[i] = 1;
          } else {
            // Normal [0..1] analog trigger with hysteresis so stick/analog noise never double-fires
            const onTh = 0.44;
            const offTh = 0.22;
            cur[i] = (s.prev[i] ? raw > offTh : raw > onTh) ? 1 : 0;
          }
        } else {
          cur[i] = (hasPressed ? pressed : raw > 0.5) ? 1 : 0;
        }
      }

      if (exitedMenu) {
        s.menuExitLock = 0.22;
        for (let i = 0; i < nBtn; i++) {
          if (cur[i] || s.prev[i]) s.swallow[i] = 1;
        }
      }
      if (s.menuExitLock > 0) s.menuExitLock = Math.max(0, s.menuExitLock - dt);
      for (let i = 0; i < nBtn; i++) {
        if (s.swallow[i] && cur[i] === 0) s.swallow[i] = 0;
      }

      let anyInput = Math.hypot(ls[0], ls[1]) > 0.05 || Math.hypot(rs[0], rs[1]) > 0.05;
      for (let i = 0; i < nBtn; i++) {
        if (cur[i] && !s.swallow[i]) anyInput = true;
      }
      if (anyInput) {
        s.lastInputMs = performance.now();
        if (!s.active) s.active = true;
      }

      const just = (i) => cur[i] === 1 && s.prev[i] === 0 && !s.swallow[i];
      const liveCur = (i) => (cur[i] === 1 && !s.swallow[i] ? 1 : 0);
      // Select / View / Minus = btn 8 (plus btn 17 Capture/Touchpad on Switch Pro / DualSense as fallback)
      const justSelect = () => just(8) || just(17);

      if (menuNow) {
        const allowMenu = !hooks.canControlMenu || hooks.canControlMenu(si);
        if (allowMenu) {
          let dir = '';
          if (cur[12] || ls[1] < -0.55) dir = 'up';
          else if (cur[13] || ls[1] > 0.55) dir = 'down';
          else if (cur[14] || ls[0] < -0.55) dir = 'left';
          else if (cur[15] || ls[0] > 0.55) dir = 'right';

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
          } else if (just(cancelBtn) || just(9)) {
            s.swallow[cancelBtn] = 1;
            s.swallow[9] = 1;
            s.menuExitLock = 0.22;
            hooks.onMenuNav && hooks.onMenuNav('cancel', si);
          } else if (just(2)) hooks.onMenuNav && hooks.onMenuNav('secondary', si);
          else if (justSelect()) {
            s.swallow[8] = 1; s.swallow[17] = 1;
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
          if (!locked && (just(9) || just(0) || just(1))) {
            s.swallow[9] = 1; s.swallow[0] = 1; s.swallow[1] = 1;
            if (hooks.onUnboundPress) {
              const openedMenu = hooks.onUnboundPress(si, { slot: si, id: gp.id, style: s.style, labels: padLabels(s.style) }, just(9) ? 'start' : 'face');
              if (openedMenu) menuNow = true;
            }
          } else if (anyInput && hooks.onUnboundMove) {
            hooks.onUnboundMove(si, { slot: si, id: gp.id, style: s.style, labels: padLabels(s.style) });
            // Re-check immediately so pressing Select on a freshly-claimed pad opens inventory on the first press!
            isBound = hooks.isPadBound ? hooks.isPadBound(si) : false;
          }
        }
        if (isBound && !locked && !menuNow) {
          if (just(9)) {
            s.swallow[9] = 1; s.menuExitLock = 0.22;
            hooks.onAction && hooks.onAction('pause', si);
            menuNow = true;
          } else if (justSelect()) {
            s.swallow[8] = 1; s.swallow[17] = 1; s.menuExitLock = 0.22;
            hooks.onAction && hooks.onAction('inventory', si);
            menuNow = true;
          } else {
            if (just(13)) hooks.onAction && hooks.onAction('map', si);
            if (just(12)) hooks.onAction && hooks.onAction('stim', si);
            if (just(14)) hooks.onAction && hooks.onAction('rotL', si);
            if (just(15)) hooks.onAction && hooks.onAction('rotR', si);
            if (just(5) || just(2)) hooks.onAction && hooks.onAction('pulse', si);
            if (just(6)) hooks.onAction && hooks.onAction('nova', si);
            if (just(4) || just(1)) hooks.onAction && hooks.onAction('dash', si);
            if (just(3)) hooks.onAction && hooks.onAction('lan', si);
            if (just(0)) {
              hooks.onAction && hooks.onAction('south', si);
              if (hooks.isInMenu && hooks.isInMenu()) {
                s.swallow[0] = 1;
                s.menuExitLock = 0.22;
                menuNow = true;
              }
            }
          }
        }
      }

      for (let i = 0; i < 20; i++) s.prev[i] = cur[i];
      s.state = {
        slot: si,
        connected: s.connected,
        active: s.active,
        id: s.padId,
        style: s.style,
        ls,
        rs,
        attackHeld: !menuNow && s.active && s.menuExitLock <= 0 && (liveCur(7) === 1 || liveCur(0) === 1),
        labelsHeld: !menuNow && s.active && liveCur(10) === 1,
        anyInput,
      };
    }

    prevInMenu = !!inMenu || menuNow;
    const nowAnyActive = anyActive();
    if (nowAnyActive !== wasAnyActive && hooks.onActiveChange) {
      hooks.onActiveChange(nowAnyActive, primaryStyle());
    }
    return slots.map((s) => s.state);
  }

  function poll(dt, inMenu, stylePref) {
    const all = pollAll(dt, inMenu, stylePref);
    return all.find((x) => x.connected && x.active) || all.find((x) => x.connected) || all[0];
  }

  function setInactive(onlySlot) {
    const wasAny = anyActive();
    if (onlySlot !== undefined && onlySlot >= 0) {
      if (slots[onlySlot]) { slots[onlySlot].active = false; slots[onlySlot].state.active = false; }
    } else if (onlySlot === undefined) {
      for (const s of slots) { s.active = false; s.state.active = false; }
    }
    const nowAny = anyActive();
    if (wasAny && !nowAny && hooks.onActiveChange) hooks.onActiveChange(false, primaryStyle());
  }

  function swallowPad(padSlot) {
    const s = slots[padSlot];
    if (!s) return;
    s.menuExitLock = 0.24;
    for (let i = 0; i < 20; i++) s.swallow[i] = 1;
  }

  return {
    poll,
    pollAll,
    rumble,
    setInactive,
    swallowPad,
    isActive: anyActive,
    isConnected: anyConnected,
    connectedSlots: () => slots.filter((s) => s.connected).map((s) => s.slot),
    connectedCount: () => slots.filter((s) => s.connected).length,
    getSlot: (i) => (slots[i] ? slots[i].state : emptyPadState(i)),
    lastInputTime: (i) => (slots[i] ? slots[i].lastInputMs : 0),
    getStyle: primaryStyle,
  };
}
