// Web Gamepad API driver for SHAPE//DESCENT (Xbox & Nintendo Switch Pro styles).
// Handles twin-stick movement/aiming, ARPG combat buttons, menu navigation,
// automatic Xbox/Nintendo glyph labeling, and optional dual-motor rumble.

const DEAD = 0.17;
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
      tabL: 'L', tabR: 'R',
    };
  }
  return {
    name: 'Xbox',
    confirm: 'A', cancel: 'B', secondary: 'X',
    attack: 'RT', pulse: 'RB', nova: 'LT', dash: 'LB',
    stim: '▲', map: '▼', rotL: '◄', rotR: '►',
    interact: 'A', inv: 'View', pause: 'Menu', labels: 'L3',
    tabL: 'LB', tabR: 'RB',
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

export function createGamepad(hooks) {
  let active = false;
  let connected = false;
  let padId = '';
  let style = 'xbox';
  const prev = new Uint8Array(20);
  let navRepeatT = 0;
  let lastNavDir = '';

  function findPad() {
    if (!navigator.getGamepads) return null;
    const list = navigator.getGamepads();
    if (!list) return null;
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].connected) return list[i];
    }
    return null;
  }

  function rumble(strong = 0.4, weak = 0.3, duration = 120) {
    if (!active || (hooks.rumbleEnabled && !hooks.rumbleEnabled())) return;
    const gp = findPad();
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

  function poll(dt, inMenu, stylePref) {
    const gp = findPad();
    if (!gp) {
      if (connected) {
        connected = false;
        active = false;
        padId = '';
        if (hooks.onDisconnect) hooks.onDisconnect();
      }
      return { connected: false, active: false, style, ls: [0, 0], rs: [0, 0], attackHeld: false, labelsHeld: false };
    }

    const nextStyle = detectStyle(gp.id, stylePref);
    if (!connected || gp.id !== padId || nextStyle !== style) {
      const wasConn = connected;
      connected = true;
      padId = gp.id;
      style = nextStyle;
      if (!wasConn && hooks.onConnect) hooks.onConnect({ id: gp.id, style, labels: padLabels(style) });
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
    if (anyInput && !active) {
      active = true;
      if (hooks.onActiveChange) hooks.onActiveChange(true, style);
    }

    const just = (i) => cur[i] === 1 && prev[i] === 0;

    if (inMenu) {
      // Menu navigation: D-pad or Left Stick + confirm/cancel + LB/RB tabs
      let dir = '';
      if (cur[12] || ls[1] < -0.55) dir = 'up';
      else if (cur[13] || ls[1] > 0.55) dir = 'down';
      else if (cur[14] || ls[0] < -0.55) dir = 'left';
      else if (cur[15] || ls[0] > 0.55) dir = 'right';

      if (dir) {
        if (dir !== lastNavDir) {
          lastNavDir = dir;
          navRepeatT = 0.32;
          if (hooks.onMenuNav) hooks.onMenuNav(dir);
        } else {
          navRepeatT -= dt;
          if (navRepeatT <= 0) {
            navRepeatT = 0.13;
            if (hooks.onMenuNav) hooks.onMenuNav(dir);
          }
        }
      } else {
        lastNavDir = '';
        navRepeatT = 0;
      }

      // Confirm / Cancel respect Nintendo (A=right btn 1, B=bottom btn 0) vs Xbox (A=bottom btn 0, B=right btn 1)
      const confirmBtn = style === 'nintendo' ? 1 : 0;
      const cancelBtn = style === 'nintendo' ? 0 : 1;
      if (just(confirmBtn)) hooks.onMenuNav && hooks.onMenuNav('confirm');
      else if (just(cancelBtn) || just(9)) hooks.onMenuNav && hooks.onMenuNav('cancel');
      else if (just(2)) hooks.onMenuNav && hooks.onMenuNav('secondary');
      else if (just(8)) hooks.onMenuNav && hooks.onMenuNav('toggleInv');
      if (just(4)) hooks.onMenuNav && hooks.onMenuNav('tabPrev');
      if (just(5)) hooks.onMenuNav && hooks.onMenuNav('tabNext');
      if (Math.abs(rs[1]) > 0.15 && hooks.onMenuScroll) hooks.onMenuScroll(rs[1] * dt);
    } else if (active) {
      // Gameplay combat & utility bindings (consistent physical layout across Xbox & Nintendo Pro)
      if (just(9)) hooks.onAction && hooks.onAction('pause');
      if (just(8)) hooks.onAction && hooks.onAction('inventory');
      if (just(13)) hooks.onAction && hooks.onAction('map');
      if (just(12)) hooks.onAction && hooks.onAction('stim');
      if (just(14)) hooks.onAction && hooks.onAction('rotL');
      if (just(15)) hooks.onAction && hooks.onAction('rotR');
      if (just(5) || just(2)) hooks.onAction && hooks.onAction('pulse');
      if (just(6) || just(3)) hooks.onAction && hooks.onAction('nova');
      if (just(4) || just(1)) hooks.onAction && hooks.onAction('dash');
      if (just(0)) hooks.onAction && hooks.onAction('south'); // interact if prompt active, else attack
      if (just(11)) hooks.onAction && hooks.onAction('zoomCycle');
    }

    for (let i = 0; i < 16; i++) prev[i] = cur[i];
    return {
      connected,
      active,
      style,
      ls,
      rs,
      attackHeld: !inMenu && active && (cur[7] === 1 || cur[0] === 1),
      labelsHeld: !inMenu && active && cur[10] === 1,
    };
  }

  function setInactive() {
    if (!active) return;
    active = false;
    if (hooks.onActiveChange) hooks.onActiveChange(false, style);
  }

  return {
    poll,
    rumble,
    setInactive,
    isActive: () => active,
    isConnected: () => connected,
    getStyle: () => style,
  };
}
