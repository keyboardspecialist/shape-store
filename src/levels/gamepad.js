// Web Gamepad API driver for SHAPE//DESCENT (Xbox & Nintendo Switch Pro styles).
// Supports 1 to 4 simultaneous local controllers for couch co-op, with per-pad
// twin-stick movement/aiming, ARPG combat buttons, menu navigation,
// automatic Xbox/Nintendo glyph labeling, hot-join detection, and dual-motor rumble.

const DEAD = 0.17;
const MAX_PADS = 4;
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
      attack: 'ZR', pulse: 'R', nova: 'ZL', dash: 'L',
      stim: '▲', map: '▼', rotL: '◄', rotR: '►',
      interact: 'B', inv: '−', pause: '+', labels: 'L3',
      tabL: 'L', tabR: 'R', playerPrev: 'ZL', playerNext: 'ZR',
    };
  }
  return {
    name: 'Xbox',
    confirm: 'A', cancel: 'B', secondary: 'X',
    attack: 'RT', pulse: 'RB', nova: 'LT', dash: 'LB',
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

function btnVal(gp, i) {
  const b = gp.buttons && gp.buttons[i];
  if (!b) return 0;
  return typeof b === 'number' ? b : (b.pressed ? Math.max(1, b.value || 1) : (b.value || 0));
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
  // Per-slot state for up to 4 connected gamepads (packed in connection order 0..3)
  const slots = Array.from({ length: MAX_PADS }, (_, slot) => ({
    slot,
    connected: false,
    active: false,
    padId: '',
    rawIndex: -1,
    style: 'xbox',
    prev: new Uint8Array(20),
    swallow: new Uint8Array(20),
    menuExitLock: 0,
    navRepeatT: 0,
    lastNavDir: '',
    state: emptyPadState(slot),
  }));
  let prevInMenu = false;

  function listConnectedPads() {
    if (!navigator.getGamepads) return [];
    const list = navigator.getGamepads();
    if (!list) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < MAX_PADS; i++) {
      if (list[i] && list[i].connected) out.push(list[i]);
    }
    return out;
  }

  function rumble(strong = 0.4, weak = 0.3, duration = 120, padSlot = 0) {
    const s = slots[padSlot];
    if (!s || !s.connected || !s.active || (hooks.rumbleEnabled && !hooks.rumbleEnabled())) return;
    const pads = listConnectedPads();
    const gp = pads[padSlot];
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
    const pads = listConnectedPads();
    const wasAnyActive = anyActive();
    const exitedMenu = prevInMenu && !inMenu;

    for (let si = 0; si < MAX_PADS; si++) {
      const s = slots[si];
      const gp = pads[si] || null;
      if (!gp) {
        if (s.connected) {
          s.connected = false;
          s.active = false;
          s.padId = '';
          s.rawIndex = -1;
          s.prev.fill(0);
          s.swallow.fill(0);
          s.menuExitLock = 0;
          s.state = emptyPadState(si);
          if (hooks.onDisconnect) hooks.onDisconnect(si);
        }
        continue;
      }

      const nextStyle = detectStyle(gp.id, stylePref);
      if (!s.connected || gp.id !== s.padId || nextStyle !== s.style) {
        const wasConn = s.connected;
        s.connected = true;
        s.padId = gp.id;
        s.rawIndex = gp.index;
        s.style = nextStyle;
        if (!wasConn && hooks.onConnect) {
          hooks.onConnect({ slot: si, id: gp.id, style: s.style, labels: padLabels(s.style) });
        }
      }

      const ls = radialStick(gp.axes[0], gp.axes[1]);
      const rs = radialStick(gp.axes[2], gp.axes[3]);
      const cur = new Uint8Array(20);
      let anyInput = Math.hypot(ls[0], ls[1]) > 0.05 || Math.hypot(rs[0], rs[1]) > 0.05;
      for (let i = 0; i < 16; i++) {
        const th = (i === 6 || i === 7) ? 0.35 : 0.5;
        cur[i] = btnVal(gp, i) > th ? 1 : 0;
        if (cur[i]) anyInput = true;
      }
      if (anyInput && !s.active) {
        s.active = true;
      }

      // When transitioning out of a menu, swallow any held buttons until physically released
      // and apply a brief grace window so B/A/Start cannot accidentally fire skills or attacks.
      if (exitedMenu) {
        s.menuExitLock = 0.22;
        for (let i = 0; i < 16; i++) {
          if (cur[i] || s.prev[i]) s.swallow[i] = 1;
        }
      }
      if (s.menuExitLock > 0) s.menuExitLock = Math.max(0, s.menuExitLock - dt);
      for (let i = 0; i < 16; i++) {
        if (s.swallow[i] && cur[i] === 0) s.swallow[i] = 0;
      }

      const just = (i) => cur[i] === 1 && s.prev[i] === 0 && !s.swallow[i];
      const liveCur = (i) => (cur[i] === 1 && !s.swallow[i] ? 1 : 0);

      if (inMenu) {
        // Any connected controller can navigate menus (for couch co-op ease)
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
        if (just(confirmBtn)) hooks.onMenuNav && hooks.onMenuNav('confirm', si);
        else if (just(cancelBtn) || just(9)) {
          s.swallow[cancelBtn] = 1;
          s.swallow[9] = 1;
          s.menuExitLock = 0.22;
          hooks.onMenuNav && hooks.onMenuNav('cancel', si);
        } else if (just(2)) hooks.onMenuNav && hooks.onMenuNav('secondary', si);
        else if (just(8)) {
          s.swallow[8] = 1;
          s.menuExitLock = 0.22;
          hooks.onMenuNav && hooks.onMenuNav('toggleInv', si);
        }
        if (just(4)) hooks.onMenuNav && hooks.onMenuNav('tabPrev', si);
        if (just(5)) hooks.onMenuNav && hooks.onMenuNav('tabNext', si);
        if (just(6)) hooks.onMenuNav && hooks.onMenuNav('playerPrev', si);
        if (just(7)) hooks.onMenuNav && hooks.onMenuNav('playerNext', si);
        if (Math.abs(rs[1]) > 0.15 && hooks.onMenuScroll) hooks.onMenuScroll(rs[1] * dt, si);
      } else if (s.active) {
        // Check if this pad is currently assigned to a player; if not, Start or A requests hot-join
        const isBound = hooks.isPadBound ? hooks.isPadBound(si) : (si === 0);
        const locked = s.menuExitLock > 0;
        if (!isBound) {
          if (!locked && (just(9) || just(0) || just(1))) {
            if (hooks.onJoinRequest) hooks.onJoinRequest(si, { slot: si, id: gp.id, style: s.style, labels: padLabels(s.style) });
          }
        } else if (!locked) {
          if (just(9)) hooks.onAction && hooks.onAction('pause', si);
          if (just(8)) hooks.onAction && hooks.onAction('inventory', si);
          if (just(13)) hooks.onAction && hooks.onAction('map', si);
          if (just(12)) hooks.onAction && hooks.onAction('stim', si);
          if (just(14)) hooks.onAction && hooks.onAction('rotL', si);
          if (just(15)) hooks.onAction && hooks.onAction('rotR', si);
          if (just(5) || just(2)) hooks.onAction && hooks.onAction('pulse', si);
          if (just(6) || just(3)) hooks.onAction && hooks.onAction('nova', si);
          if (just(4) || just(1)) hooks.onAction && hooks.onAction('dash', si);
          if (just(0)) hooks.onAction && hooks.onAction('south', si);
          if (just(11)) hooks.onAction && hooks.onAction('zoomCycle', si);
        }
      }

      for (let i = 0; i < 16; i++) s.prev[i] = cur[i];
      s.state = {
        slot: si,
        connected: s.connected,
        active: s.active,
        id: s.padId,
        style: s.style,
        ls,
        rs,
        attackHeld: !inMenu && s.active && s.menuExitLock <= 0 && (liveCur(7) === 1 || liveCur(0) === 1),
        labelsHeld: !inMenu && s.active && liveCur(10) === 1,
        anyInput,
      };
    }

    prevInMenu = !!inMenu;
    const nowAnyActive = anyActive();
    if (nowAnyActive !== wasAnyActive && hooks.onActiveChange) {
      hooks.onActiveChange(nowAnyActive, primaryStyle());
    }
    return slots.map((s) => s.state);
  }

  function poll(dt, inMenu, stylePref) {
    const all = pollAll(dt, inMenu, stylePref);
    return all[0];
  }

  function setInactive(onlySlot) {
    const wasAny = anyActive();
    if (onlySlot !== undefined) {
      if (slots[onlySlot]) { slots[onlySlot].active = false; slots[onlySlot].state.active = false; }
    } else {
      for (const s of slots) { s.active = false; s.state.active = false; }
    }
    const nowAny = anyActive();
    if (wasAny && !nowAny && hooks.onActiveChange) hooks.onActiveChange(false, primaryStyle());
  }

  return {
    poll,
    pollAll,
    rumble,
    setInactive,
    isActive: anyActive,
    isConnected: anyConnected,
    connectedCount: () => slots.filter((s) => s.connected).length,
    getSlot: (i) => (slots[i] ? slots[i].state : emptyPadState(i)),
    getStyle: primaryStyle,
  };
}
