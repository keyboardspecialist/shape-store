// Neon SVG Radial Wheel menu for SHAPE//CITY (City Builder controller & quick-menu UI).
// Supports 4 category rings (Weapons, Build/Brushes, Living City, World & City),
// hold-to-aim (LB) and latched (Y / Menu) modes, stick aiming with sticky highlight,
// live status values, and full mouse click/hover support.

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function polar(cx, cy, r, ang) {
  return [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r];
}

function wedgePath(cx, cy, rIn, rOut, a0, a1) {
  const large = (a1 - a0) > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, rOut, a0);
  const [x1, y1] = polar(cx, cy, rOut, a1);
  const [x2, y2] = polar(cx, cy, rIn, a1);
  const [x3, y3] = polar(cx, cy, rIn, a0);
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${rOut} ${rOut} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} A ${rIn} ${rIn} 0 ${large} 0 ${x3.toFixed(1)} ${y3.toFixed(1)} Z`;
}

export function createCityRadial(root, getRings, callbacks = {}) {
  let open = false;
  let holdMode = false; // true while opened by holding LB/L; false when latched via Y/Menu
  let ringIdx = 0;
  let hoverIdx = 0;
  let lastStickAng = null;
  let rings = [];

  root.innerHTML = `
    <div class="cr-backdrop"></div>
    <div class="cr-shell">
      <div class="cr-tabs" id="crTabs"></div>
      <div class="cr-wheel-wrap">
        <svg class="cr-svg" viewBox="0 0 480 480" width="480" height="480" id="crSvg"></svg>
        <div class="cr-center" id="crCenter">
          <div class="cr-cat" id="crCat"></div>
          <div class="cr-icon" id="crIcon"></div>
          <div class="cr-title" id="crTitle"></div>
          <div class="cr-sub" id="crSub"></div>
        </div>
      </div>
      <div class="cr-legend" id="crLegend"></div>
    </div>
  `;

  const tabsEl = root.querySelector('#crTabs');
  const svg = root.querySelector('#crSvg');
  const catEl = root.querySelector('#crCat');
  const iconEl = root.querySelector('#crIcon');
  const titleEl = root.querySelector('#crTitle');
  const subEl = root.querySelector('#crSub');
  const legendEl = root.querySelector('#crLegend');
  const backdrop = root.querySelector('.cr-backdrop');

  backdrop.addEventListener('click', () => close(false));

  function refreshRings() {
    rings = getRings() || [];
    if (!rings.length) return;
    ringIdx = ((ringIdx % rings.length) + rings.length) % rings.length;
    const items = rings[ringIdx].items || [];
    if (hoverIdx < 0 || hoverIdx >= items.length) hoverIdx = 0;
  }

  function render() {
    if (!open) return;
    refreshRings();
    const ring = rings[ringIdx];
    if (!ring) return;
    const items = ring.items || [];
    const accent = ring.color || '#05d9e8';
    root.style.setProperty('--ra', accent);

    // 1) Top category pills
    tabsEl.innerHTML = '';
    rings.forEach((r, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cr-tab' + (i === ringIdx ? ' on' : '');
      b.style.setProperty('--tc', r.color || '#05d9e8');
      b.textContent = r.name;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        ringIdx = i;
        hoverIdx = defaultHoverForRing(rings[i]);
        render();
      });
      tabsEl.appendChild(b);
    });

    // 2) SVG wheel wedges
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const cx = 240, cy = 240, rIn = 88, rOut = 212;
    const n = items.length;
    const step = (Math.PI * 2) / Math.max(1, n);
    const gap = Math.min(0.032, step * 0.08);
    // Start at top (-PI/2) centered on slice 0
    const base = -Math.PI * 0.5 - step * 0.5;

    // Outer subtle ring
    svg.appendChild(svgEl('circle', {
      cx, cy, r: rOut + 8,
      fill: 'none', stroke: accent, 'stroke-opacity': 0.22, 'stroke-width': 1.5,
      'stroke-dasharray': '6 6',
    }));

    items.forEach((it, i) => {
      const a0 = base + i * step + gap;
      const a1 = base + (i + 1) * step - gap;
      const mid = (a0 + a1) * 0.5;
      const isHover = i === hoverIdx;
      const isActive = !!it.active;

      const g = svgEl('g', { class: 'cr-slice' + (isHover ? ' hover' : '') + (isActive ? ' active' : '') });
      const path = svgEl('path', {
        d: wedgePath(cx, cy, isHover ? rIn - 4 : rIn, isHover ? rOut + 7 : rOut, a0, a1),
        fill: isHover ? accent : (isActive ? 'rgba(20, 34, 52, 0.94)' : 'rgba(8, 12, 22, 0.9)'),
        'fill-opacity': isHover ? 0.28 : 0.92,
        stroke: isHover ? accent : (isActive ? accent : '#22344a'),
        'stroke-width': isHover ? 2.5 : (isActive ? 1.8 : 1.1),
      });
      g.appendChild(path);

      // Slice icon + label
      const rMid = (rIn + rOut) * 0.5 + (isHover ? 3 : 0);
      const [lx, ly] = polar(cx, cy, rMid, mid);

      const iconT = svgEl('text', {
        x: lx.toFixed(1),
        y: (ly - (it.badge ? 10 : 6)).toFixed(1),
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        fill: isHover ? '#ffffff' : (isActive ? accent : '#cfe9ff'),
        'font-size': n >= 9 ? '16' : '19',
        'font-family': 'ui-monospace, Menlo, monospace',
      });
      iconT.textContent = it.icon || '◆';
      g.appendChild(iconT);

      const lblT = svgEl('text', {
        x: lx.toFixed(1),
        y: (ly + (it.badge ? 7 : 12)).toFixed(1),
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        fill: isHover ? '#ffffff' : (isActive ? '#ffffff' : '#b7d4e8'),
        'font-size': n >= 9 ? '10.5' : '11.5',
        'font-weight': isHover || isActive ? 'bold' : 'normal',
        'letter-spacing': '0.06em',
        'font-family': 'ui-monospace, Menlo, monospace',
      });
      lblT.textContent = it.short || it.label;
      g.appendChild(lblT);

      if (it.badge) {
        const bdg = svgEl('text', {
          x: lx.toFixed(1),
          y: (ly + 21).toFixed(1),
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          fill: isHover ? '#fff' : accent,
          'font-size': '9.5',
          'font-family': 'ui-monospace, Menlo, monospace',
        });
        bdg.textContent = it.badge;
        g.appendChild(bdg);
      }

      g.addEventListener('mouseenter', () => {
        if (hoverIdx !== i) { hoverIdx = i; render(); }
      });
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        hoverIdx = i;
        confirm();
      });
      svg.appendChild(g);
    });

    // Inner hub ring + stick aim pointer dot
    svg.appendChild(svgEl('circle', {
      cx, cy, r: rIn - 6,
      fill: 'rgba(6, 10, 18, 0.95)',
      stroke: accent, 'stroke-width': 2, 'stroke-opacity': 0.85,
    }));
    if (lastStickAng !== null) {
      const [px, py] = polar(cx, cy, rIn - 6, lastStickAng);
      svg.appendChild(svgEl('circle', {
        cx: px.toFixed(1), cy: py.toFixed(1), r: 5,
        fill: '#fff', stroke: accent, 'stroke-width': 2,
      }));
    }

    // 3) Center info readout
    const cur = items[hoverIdx] || items[0];
    catEl.textContent = ring.name.toUpperCase();
    catEl.style.color = accent;
    iconEl.textContent = cur ? (cur.icon || '◆') : '';
    iconEl.style.color = accent;
    titleEl.textContent = cur ? cur.label : '';
    const isTunable = !!(cur && typeof cur.step === 'function');
    subEl.textContent = cur ? (cur.sub || cur.badge || '') : '';
    root.classList.toggle('tunable', isTunable);

    // 4) Bottom legend
    const L = (callbacks.getLabels && callbacks.getLabels()) || { prev: 'LB', next: 'RB', alt: 'LT', fire: 'RT', confirm: 'A', cancel: 'B' };
    const confirmLbl = L.confirm || 'A';
    const cancelLbl = L.cancel || 'B';
    const tuneHint = isTunable ? ` · <b>${L.alt || 'LT'}/${L.fire || 'RT'}</b> adjust` : '';
    legendEl.innerHTML = holdMode
      ? `<b>Stick</b> aim · <b>${L.next} / D-Pad</b> tab${tuneHint} · release <b>${L.prev}</b> or <b>${confirmLbl}</b> pick · <b>${cancelLbl}</b> cancel`
      : `<b>Stick</b> aim · <b>${L.prev}/${L.next}</b> tab${tuneHint} · <b>${confirmLbl}</b> select · <b>${cancelLbl}</b> close`;
  }

  function defaultHoverForRing(ring) {
    if (!ring || !ring.items) return 0;
    const actIdx = ring.items.findIndex((it) => it.active);
    return actIdx >= 0 ? actIdx : 0;
  }

  function openWheel(startRingIdx = -1, asHold = false) {
    refreshRings();
    if (!rings.length) return;
    if (startRingIdx >= 0 && startRingIdx < rings.length) {
      ringIdx = startRingIdx;
    } else {
      const activeRing = rings.findIndex((r) => r.items && r.items.some((it) => it.active));
      if (activeRing >= 0) ringIdx = activeRing;
    }
    hoverIdx = defaultHoverForRing(rings[ringIdx]);
    lastStickAng = null;
    holdMode = !!asHold;
    open = true;
    root.classList.remove('hidden');
    render();
    if (callbacks.onOpenChange) callbacks.onOpenChange(true);
  }

  function close(applyCurrent = false) {
    if (!open) return;
    if (applyCurrent) {
      confirm(true);
      return;
    }
    open = false;
    holdMode = false;
    root.classList.add('hidden');
    if (callbacks.onOpenChange) callbacks.onOpenChange(false);
  }

  function stepCurrent(dir = 1) {
    if (!open) return false;
    refreshRings();
    const ring = rings[ringIdx];
    const it = ring && ring.items && ring.items[hoverIdx];
    if (!it) return false;
    if (typeof it.step === 'function') {
      it.step(dir >= 0 ? 1 : -1);
      if (callbacks.onSelect) callbacks.onSelect(it, ring);
      render();
      return true;
    }
    return false;
  }

  function confirm(forceClose = false) {
    if (!open) return;
    refreshRings();
    const ring = rings[ringIdx];
    const it = ring && ring.items && ring.items[hoverIdx];
    if (it && typeof it.act === 'function') it.act();
    else if (it && typeof it.step === 'function') it.step(1);
    if (callbacks.onSelect) callbacks.onSelect(it, ring);
    // Keep wheel open for toggle/cycle/step actions in latched mode so users can tune freely!
    if (it && (it.keepOpen || typeof it.step === 'function') && !holdMode && !forceClose) {
      render();
      return;
    }
    open = false;
    holdMode = false;
    root.classList.add('hidden');
    if (callbacks.onOpenChange) callbacks.onOpenChange(false);
  }

  function cycleRing(step) {
    if (!open) return;
    refreshRings();
    if (!rings.length) return;
    ringIdx = (ringIdx + step + rings.length) % rings.length;
    hoverIdx = defaultHoverForRing(rings[ringIdx]);
    lastStickAng = null;
    render();
  }

  function updateStick(sx, sy) {
    if (!open) return false;
    const len = Math.hypot(sx, sy);
    if (len < 0.28) return false;
    const ring = rings[ringIdx];
    const n = ring && ring.items ? ring.items.length : 0;
    if (!n) return false;
    const ang = Math.atan2(sy, sx);
    lastStickAng = ang;
    const step = (Math.PI * 2) / n;
    // Slice 0 is centered at -PI/2 (top)
    let rel = ang - (-Math.PI * 0.5 - step * 0.5);
    while (rel < 0) rel += Math.PI * 2;
    while (rel >= Math.PI * 2) rel -= Math.PI * 2;
    const idx = Math.floor(rel / step) % n;
    if (idx !== hoverIdx) {
      hoverIdx = idx;
      render();
      return true;
    }
    render();
    return false;
  }

  return {
    open: openWheel,
    close,
    confirm,
    stepCurrent,
    cycleRing,
    updateStick,
    render,
    isOpen: () => open,
    isHoldMode: () => holdMode,
    getRingIndex: () => ringIdx,
  };
}
