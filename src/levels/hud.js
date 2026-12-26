// In-world overlay (health bars, damage numbers, loot labels), the bottom HUD
// (integrity / energy / XP, skill bar) and the inventory + vendor panels.

import { RARITY, itemLines, heroStats, xpToNext, makeItem, SLOTS, SLOT_NAMES, INV_SIZE, STATS, WEAPON_TYPES, armorReduction, statText, newHero } from './items.js';
import { CLASSES, CLASS_IDS, TREES, TIER_REQ, ABILITIES, STIM, SKILL_SLOTS, heroClass, pointsFree, pointsSpent, canLearn, respecCost, abilityStats, attackStats, abilityId, isAbilityUnlocked } from './classes.js';
import { PLAYER_COLORS, partyScale } from './combat.js';

const $ = (s) => document.querySelector(s);
let touch = false;
export function setTouchMode(on) { touch = on; if (!on) closePop(); }
// touch: tapping an item opens a card with its actions (no hover, no right-click)
function closePop() { const p = document.querySelector('#itemPop'); if (p) p.classList.add('hidden'); }
function popItem(it, cmp, actions) {
  const p = $('#itemPop');
  p.innerHTML = tooltip(it, cmp) + '<div class="pop-acts"></div>';
  const row = p.querySelector('.pop-acts');
  for (const a of actions.concat([{ label: 'Cancel', fn: () => {} }])) {
    const b = document.createElement('button');
    b.textContent = a.label;
    b.onclick = (e) => { e.stopPropagation(); closePop(); a.fn(); };
    row.appendChild(b);
  }
  p.classList.remove('hidden');
}
// wire a cell: mouse = hover tooltip + click; touch = tap opens the action card
function wire(c, it, cmp, click, actions) {
  bindTip(c, it, cmp);
  c.onclick = (e) => { if (touch) popItem(it, cmp, actions); else click(e); };
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------------------------------------------------------------- high-visibility custom cursor
export const CURSOR_COLORS = [
  { id: '#05d9e8', name: 'Neon cyan' },
  { id: '#39ff14', name: 'Toxic green' },
  { id: '#ffe600', name: 'Tactical yellow' },
  { id: '#ff2a6d', name: 'Cyber magenta' },
  { id: '#ff7b00', name: 'Blazing orange' },
  { id: '#ffffff', name: 'Bright white' },
];

export function buildCursorSvg(style, color, size) {
  const s = Math.max(20, Math.min(64, size | 0 || 32));
  const c = s / 2;
  const col = color || '#05d9e8';
  const dark = '#03050a';
  let body = '';
  let hx = Math.round(c), hy = Math.round(c);

  if (style === 'chevron') {
    hx = Math.round(s * 0.14);
    hy = Math.round(s * 0.12);
    const p1 = `${(s * 0.14).toFixed(1)},${(s * 0.12).toFixed(1)}`;
    const p2 = `${(s * 0.84).toFixed(1)},${(s * 0.44).toFixed(1)}`;
    const p3 = `${(s * 0.54).toFixed(1)},${(s * 0.56).toFixed(1)}`;
    const p4 = `${(s * 0.42).toFixed(1)},${(s * 0.86).toFixed(1)}`;
    body = `<polygon points="${p1} ${p2} ${p3} ${p4}" fill="${col}" stroke="${dark}" stroke-width="${(s * 0.11).toFixed(1)}" stroke-linejoin="round"/>`
      + `<polygon points="${p1} ${p2} ${p3} ${p4}" fill="none" stroke="#ffffff" stroke-opacity="0.7" stroke-width="${Math.max(1, s * 0.035).toFixed(1)}" stroke-linejoin="round"/>`;
  } else if (style === 'ring') {
    const r = s * 0.34;
    const sw = Math.max(2, s * 0.085);
    const t0 = s * 0.05, t1 = s * 0.18;
    body = `<circle cx="${c}" cy="${c}" r="${r.toFixed(1)}" fill="none" stroke="${dark}" stroke-width="${(sw + 3).toFixed(1)}"/>`
      + `<circle cx="${c}" cy="${c}" r="${r.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${sw.toFixed(1)}"/>`
      + `<g stroke="${dark}" stroke-width="${(sw + 2.5).toFixed(1)}" stroke-linecap="round">`
      + `<line x1="${c}" y1="${t0}" x2="${c}" y2="${t1}"/><line x1="${c}" y1="${s - t0}" x2="${c}" y2="${s - t1}"/>`
      + `<line x1="${t0}" y1="${c}" x2="${t1}" y2="${c}"/><line x1="${s - t0}" y1="${c}" x2="${s - t1}" y2="${c}"/></g>`
      + `<g stroke="${col}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round">`
      + `<line x1="${c}" y1="${t0}" x2="${c}" y2="${t1}"/><line x1="${c}" y1="${s - t0}" x2="${c}" y2="${s - t1}"/>`
      + `<line x1="${t0}" y1="${c}" x2="${t1}" y2="${c}"/><line x1="${s - t0}" y1="${c}" x2="${s - t1}" y2="${c}"/></g>`
      + `<circle cx="${c}" cy="${c}" r="${Math.max(2, s * 0.075).toFixed(1)}" fill="#ffffff" stroke="${dark}" stroke-width="1.5"/>`;
  } else if (style === 'cross') {
    const pad = s * 0.08, gap = s * 0.14;
    const sw = Math.max(2.4, s * 0.1);
    const segs = `<line x1="${c}" y1="${pad}" x2="${c}" y2="${c - gap}"/><line x1="${c}" y1="${c + gap}" x2="${c}" y2="${s - pad}"/>`
      + `<line x1="${pad}" y1="${c}" x2="${c - gap}" y2="${c}"/><line x1="${c + gap}" y1="${c}" x2="${s - pad}" y2="${c}"/>`;
    body = `<g stroke="${dark}" stroke-width="${(sw + 3.2).toFixed(1)}" stroke-linecap="round">${segs}</g>`
      + `<g stroke="${col}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round">${segs}</g>`
      + `<circle cx="${c}" cy="${c}" r="${Math.max(2, s * 0.07).toFixed(1)}" fill="#ffffff" stroke="${dark}" stroke-width="1.5"/>`;
  } else {
    // tactical reticle (default): bold angled corner ticks + inner ring + center dot
    const r = s * 0.28, pad = s * 0.06, gap = s * 0.17;
    const sw = Math.max(2.2, s * 0.085);
    const segs = `<line x1="${c}" y1="${pad}" x2="${c}" y2="${c - gap}"/><line x1="${c}" y1="${c + gap}" x2="${c}" y2="${s - pad}"/>`
      + `<line x1="${pad}" y1="${c}" x2="${c - gap}" y2="${c}"/><line x1="${c + gap}" y1="${c}" x2="${s - pad}" y2="${c}"/>`;
    body = `<circle cx="${c}" cy="${c}" r="${r.toFixed(1)}" fill="none" stroke="${dark}" stroke-width="${(sw + 2.8).toFixed(1)}"/>`
      + `<g stroke="${dark}" stroke-width="${(sw + 3.0).toFixed(1)}" stroke-linecap="round">${segs}</g>`
      + `<circle cx="${c}" cy="${c}" r="${r.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${(sw * 0.85).toFixed(1)}" stroke-dasharray="${(r * 0.95).toFixed(1)} ${(r * 0.62).toFixed(1)}"/>`
      + `<g stroke="${col}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round">${segs}</g>`
      + `<circle cx="${c}" cy="${c}" r="${Math.max(2.1, s * 0.075).toFixed(1)}" fill="#ffffff" stroke="${dark}" stroke-width="1.5"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${body}</svg>`;
  return { svg, hx, hy };
}

export function cursorCss(style, color, size, fallback = 'crosshair') {
  if (style === 'system') return fallback;
  const { svg, hx, hy } = buildCursorSvg(style, color, size);
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hx} ${hy}, ${fallback}`;
}

// Draw a crisp styled virtual reticle on the 2D overlay canvas for controller aiming (P1-P4)
function drawVirtualReticle(g, x, y, style, col, size) {
  const sz = Math.max(8, (size || 32) * 0.44);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const strokeDual = (pathFn) => {
    g.strokeStyle = 'rgba(0,0,0,0.82)';
    g.lineWidth = 4.4;
    g.beginPath(); pathFn(); g.stroke();
    g.strokeStyle = col;
    g.lineWidth = 2.0;
    g.beginPath(); pathFn(); g.stroke();
  };
  if (style === 'chevron') {
    const s = sz * 1.35;
    strokeDual(() => {
      g.moveTo(x, y);
      g.lineTo(x + s * 0.95, y + s * 0.42);
      g.lineTo(x + s * 0.55, y + s * 0.58);
      g.lineTo(x + s * 0.38, y + s * 0.98);
      g.closePath();
    });
    g.fillStyle = col;
    g.globalAlpha = 0.85;
    g.fill();
  } else if (style === 'ring') {
    strokeDual(() => {
      g.arc(x, y, sz * 0.78, 0, Math.PI * 2);
      g.moveTo(x - sz * 1.1, y); g.lineTo(x - sz * 0.78, y);
      g.moveTo(x + sz * 0.78, y); g.lineTo(x + sz * 1.1, y);
      g.moveTo(x, y - sz * 1.1); g.lineTo(x, y - sz * 0.78);
      g.moveTo(x, y + sz * 0.78); g.lineTo(x, y + sz * 1.1);
    });
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill();
  } else if (style === 'cross') {
    strokeDual(() => {
      g.moveTo(x - sz * 1.05, y); g.lineTo(x - sz * 0.3, y);
      g.moveTo(x + sz * 0.3, y); g.lineTo(x + sz * 1.05, y);
      g.moveTo(x, y - sz * 1.05); g.lineTo(x, y - sz * 0.3);
      g.moveTo(x, y + sz * 0.3); g.lineTo(x, y + sz * 1.05);
    });
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill();
  } else {
    // tactical reticle (default)
    strokeDual(() => {
      g.arc(x, y, sz * 0.64, 0, Math.PI * 2);
      g.moveTo(x - sz, y); g.lineTo(x - sz * 0.36, y);
      g.moveTo(x + sz * 0.36, y); g.lineTo(x + sz, y);
      g.moveTo(x, y - sz); g.lineTo(x, y - sz * 0.36);
      g.moveTo(x, y + sz * 0.36); g.lineTo(x, y + sz);
    });
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

// ---------------------------------------------------------------- world overlay
// project(x, y, z) -> [sx, sy] in CSS pixels or null
export function drawOverlay(g, sim, project, hoverLoot, hoverEnemy, showLabels, ui) {
  const W = g.canvas.width, H = g.canvas.height, dpr = W / g.canvas.clientWidth || 1;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!sim) return [];
  const ts = (ui && ui.textScale) || 1;
  const labels = [];
  const fy = sim.floorY;

  // cursor visualization (3D floor ring, aim line, target lock-on brackets, screen halo, controller comfort circle)
  const viz = ui && ui.cursorViz;
  const hv = ui && ui.hover;
  const isPad = !!(ui && ui.padActive);
  const now = performance.now() / 1000;

  // Co-op player rings, P1..P4 tags, downed revive rings, and extra-player controller reticles
  const party = ui && ui.party;
  if (party && party.length > 1) {
    for (const p of party) {
      if (!p.visible) continue;
      const pCol = p.downed ? '#ff2a6d' : (p.color || PLAYER_COLORS[p.idx] || '#05d9e8');
      // 3D floor ring around each player
      const r = p.downed ? (0.95 + 0.12 * Math.sin(now * 9)) : 0.62;
      const segs = 24;
      let started = false;
      g.save();
      g.beginPath();
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const pt = project(p.x + Math.cos(a) * r, fy + 0.05, p.z + Math.sin(a) * r);
        if (!pt) continue;
        if (!started) { g.moveTo(pt[0], pt[1]); started = true; } else g.lineTo(pt[0], pt[1]);
      }
      if (started) {
        g.strokeStyle = 'rgba(0,0,0,0.65)';
        g.lineWidth = 4;
        g.stroke();
        g.strokeStyle = pCol;
        g.globalAlpha = p.downed ? 0.95 : 0.78;
        g.lineWidth = p.downed ? 2.4 : 1.7;
        g.stroke();
      }
      // Revive progress arc around downed player
      if (p.downed && p.reviveProg > 0.01) {
        const rr = 1.25;
        let rs = false;
        g.beginPath();
        const steps = Math.max(4, Math.ceil(segs * p.reviveProg));
        for (let i = 0; i <= steps; i++) {
          const a = -Math.PI * 0.5 + (i / segs) * Math.PI * 2;
          const pt = project(p.x + Math.cos(a) * rr, fy + 0.08, p.z + Math.sin(a) * rr);
          if (!pt) continue;
          if (!rs) { g.moveTo(pt[0], pt[1]); rs = true; } else g.lineTo(pt[0], pt[1]);
        }
        if (rs) {
          g.strokeStyle = '#39ff8a';
          g.globalAlpha = 1;
          g.lineWidth = 3.2;
          g.stroke();
        }
      }
      g.restore();

      // Floating P1..P4 badge above head
      const hp = project(p.x, fy + (p.downed ? 1.3 : 2.15), p.z);
      if (hp) {
        const tag = p.downed
          ? (p.reviveProg > 0.01 ? `P${p.idx + 1} REVIVING ${Math.round(p.reviveProg * 100)}%` : `P${p.idx + 1} DOWN · REVIVE`)
          : `P${p.idx + 1}`;
        const px = Math.round(10.5 * ts);
        g.save();
        g.font = `bold ${px}px ui-monospace, Menlo, monospace`;
        g.textAlign = 'center';
        const tw = g.measureText(tag).width + 10;
        const th = Math.round(15 * ts);
        g.fillStyle = p.downed ? 'rgba(42,6,16,0.9)' : 'rgba(6,10,18,0.82)';
        g.fillRect(hp[0] - tw / 2, hp[1] - th, tw, th);
        g.strokeStyle = pCol;
        g.lineWidth = 1.2;
        g.strokeRect(hp[0] - tw / 2 + 0.5, hp[1] - th + 0.5, tw - 1, th - 1);
        g.fillStyle = pCol;
        g.fillText(tag, hp[0], hp[1] - Math.round(th * 0.24));
        g.restore();
      }

      // Per-player controller reticle, floor ring, aim line & target lock for P2..P4 (using each player's own reticle prefs!)
      if (p.idx > 0 && p.padActive && !p.downed && p.padAim && p.padAim.sx >= 0) {
        const pc = p.cursor || {};
        const pStyle = pc.style || 'reticle';
        const pSize = pc.size || 32;
        const pRetCol = pc.color || pCol;
        const pViz = pc.viz || 'lock';
        const ax = p.padAim.sx, ay = p.padAim.sy;
        const locked = p.padAim.enemy && !p.padAim.enemy.dying ? p.padAim.enemy : null;
        const rCol = locked ? (pRetCol.toLowerCase() === '#ff2a6d' ? '#ffffff' : '#ff2a6d') : pRetCol;

        // Optional aim line & projected floor ring
        if (pViz === 'lock' || pViz === 'full') {
          if (pViz === 'full') {
            const p0 = project(p.x, fy + 0.14, p.z);
            const p1 = project(p.padAim.x, fy + 0.05, p.padAim.z);
            if (p0 && p1) {
              g.save();
              g.strokeStyle = rCol;
              g.globalAlpha = locked ? 0.42 : 0.25;
              g.lineWidth = 1.4;
              g.setLineDash([6, 6]);
              g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke();
              g.restore();
            }
          }
          const fr = (locked ? 0.68 : 0.45) + 0.04 * Math.sin(now * 6 + p.idx);
          let fStart = false;
          g.save();
          g.beginPath();
          for (let i = 0; i <= 20; i++) {
            const a = (i / 20) * Math.PI * 2;
            const pt = project(p.padAim.x + Math.cos(a) * fr, fy + 0.05, p.padAim.z + Math.sin(a) * fr);
            if (!pt) continue;
            if (!fStart) { g.moveTo(pt[0], pt[1]); fStart = true; } else g.lineTo(pt[0], pt[1]);
          }
          if (fStart) {
            g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 3.5; g.stroke();
            g.strokeStyle = rCol; g.globalAlpha = 0.8; g.lineWidth = 1.6; g.stroke();
          }
          g.restore();
        }
        // Target lock brackets
        if ((pViz === 'lock' || pViz === 'full') && locked) {
          const top = project(locked.x, fy + locked.A.by * locked.scale * 1.7, locked.z);
          const bot = project(locked.x, fy + 0.05, locked.z);
          if (top && bot) {
            const h = Math.max(22, bot[1] - top[1]) + 8;
            const w = Math.max(20, h * (locked.A.type === 0 ? 0.55 : 0.85)) + 8;
            const cx = (top[0] + bot[0]) * 0.5, cy = (top[1] + bot[1]) * 0.5;
            const hw = w * 0.5, hh = h * 0.5, br = Math.min(9, hw * 0.42);
            g.save();
            g.strokeStyle = pRetCol;
            g.lineWidth = 2.2;
            g.beginPath();
            g.moveTo(cx - hw, cy - hh + br); g.lineTo(cx - hw, cy - hh); g.lineTo(cx - hw + br, cy - hh);
            g.moveTo(cx + hw - br, cy - hh); g.lineTo(cx + hw, cy - hh); g.lineTo(cx + hw, cy - hh + br);
            g.moveTo(cx - hw, cy + hh - br); g.lineTo(cx - hw, cy + hh); g.lineTo(cx - hw + br, cy + hh);
            g.moveTo(cx + hw - br, cy + hh); g.lineTo(cx + hw, cy + hh); g.lineTo(cx + hw, cy + hh - br);
            g.stroke();
            g.restore();
          }
        }
        // Screen-space halo
        if (pViz === 'ring' || pViz === 'full') {
          const hr = pSize * 0.68;
          g.save();
          const grad = g.createRadialGradient(ax, ay, hr * 0.15, ax, ay, hr * 1.4);
          grad.addColorStop(0, rCol + '40'); grad.addColorStop(1, rCol + '00');
          g.fillStyle = grad;
          g.beginPath(); g.arc(ax, ay, hr * 1.4, 0, Math.PI * 2); g.fill();
          g.restore();
        }
        drawVirtualReticle(g, ax, ay, pStyle, rCol, pSize);
      }
    }
  }

  if (!touch && (isPad || (viz && viz !== 'off')) && hv && hv.x >= 0 && hv.y >= 0) {
    const col = (ui && ui.cursorColor) || '#05d9e8';
    const activeCol = hoverEnemy ? '#ff2a6d' : hoverLoot ? '#ffd02a' : col;

    // 0. Subtle circular aim boundary around player in controller mode
    if (isPad && ui.playerPt && ui.padRadius) {
      const [px, pz] = ui.playerPt;
      const pr = ui.padRadius;
      const segs = 36;
      let started = false;
      g.save();
      g.beginPath();
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const pt = project(px + Math.cos(a) * pr, fy + 0.04, pz + Math.sin(a) * pr);
        if (!pt) continue;
        if (!started) { g.moveTo(pt[0], pt[1]); started = true; } else g.lineTo(pt[0], pt[1]);
      }
      if (started) {
        g.strokeStyle = col;
        g.globalAlpha = ui.padAiming ? 0.24 : 0.11;
        g.lineWidth = 1.25;
        g.setLineDash([7, 7]);
        g.stroke();
      }
      g.restore();
    }

    // 1. Projected 3D floor targeting ring & optional tactical aim line
    if ((isPad || viz === 'lock' || viz === 'full') && ui.floorPt) {
      const [fx, fz] = ui.floorPt;
      if ((viz === 'full' || (isPad && viz !== 'off')) && ui.playerPt) {
        const p0 = project(ui.playerPt[0], fy + 0.14, ui.playerPt[1]);
        const p1 = project(fx, fy + 0.05, fz);
        if (p0 && p1) {
          g.save();
          g.strokeStyle = activeCol;
          g.globalAlpha = hoverEnemy ? 0.42 : 0.25;
          g.lineWidth = 1.5;
          g.setLineDash([6, 6]);
          g.beginPath();
          g.moveTo(p0[0], p0[1]);
          g.lineTo(p1[0], p1[1]);
          g.stroke();
          g.restore();
        }
      }
      const r = (hoverEnemy ? 0.72 : (ui.clicking ? 0.62 : 0.48)) + 0.04 * Math.sin(now * 6);
      const segs = 24;
      let started = false;
      g.save();
      g.beginPath();
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const pt = project(fx + Math.cos(a) * r, fy + 0.05, fz + Math.sin(a) * r);
        if (!pt) continue;
        if (!started) { g.moveTo(pt[0], pt[1]); started = true; } else g.lineTo(pt[0], pt[1]);
      }
      if (started) {
        g.strokeStyle = 'rgba(0,0,0,0.65)';
        g.lineWidth = 4;
        g.stroke();
        g.strokeStyle = activeCol;
        g.globalAlpha = 0.85;
        g.lineWidth = 1.8;
        g.stroke();
      }
      g.restore();
    }

    // 2. Lock-on brackets around hovered / broad-locked enemy
    if ((isPad || viz === 'lock' || viz === 'full') && hoverEnemy && !hoverEnemy.dying) {
      const top = project(hoverEnemy.x, fy + hoverEnemy.A.by * hoverEnemy.scale * 1.7, hoverEnemy.z);
      const bot = project(hoverEnemy.x, fy + 0.05, hoverEnemy.z);
      if (top && bot) {
        const h = Math.max(24, bot[1] - top[1]) + 10;
        const w = Math.max(22, h * (hoverEnemy.A.type === 0 ? 0.55 : 0.85)) + 10;
        const cx = (top[0] + bot[0]) * 0.5, cy = (top[1] + bot[1]) * 0.5;
        const pulse = 1 + 0.06 * Math.sin(now * 14);
        const hw = (w * 0.5) * pulse, hh = (h * 0.5) * pulse, br = Math.min(10, hw * 0.45);
        g.save();
        g.strokeStyle = '#ff2a6d';
        g.lineWidth = 2.4;
        g.shadowColor = '#ff2a6d';
        g.shadowBlur = 10;
        g.beginPath();
        g.moveTo(cx - hw, cy - hh + br); g.lineTo(cx - hw, cy - hh); g.lineTo(cx - hw + br, cy - hh);
        g.moveTo(cx + hw - br, cy - hh); g.lineTo(cx + hw, cy - hh); g.lineTo(cx + hw, cy - hh + br);
        g.moveTo(cx - hw, cy + hh - br); g.lineTo(cx - hw, cy + hh); g.lineTo(cx - hw + br, cy + hh);
        g.moveTo(cx + hw - br, cy + hh); g.lineTo(cx + hw, cy + hh); g.lineTo(cx + hw, cy + hh - br);
        g.stroke();
        g.restore();
      }
    }

    // 3. Crisp virtual reticle drawn directly on canvas in controller mode (matches P1's chosen style!)
    if (isPad) {
      drawVirtualReticle(g, hv.x, hv.y, (ui && ui.cursorStyle) || 'reticle', activeCol, (ui && ui.cursorSize) || 32);
    }

    // 4. Screen-space visibility glow halo around the pointer
    if (viz === 'ring' || viz === 'full') {
      const hr = ((ui && ui.cursorSize) || 32) * 0.72 + (ui.clicking ? 4 : 0);
      g.save();
      const grad = g.createRadialGradient(hv.x, hv.y, hr * 0.15, hv.x, hv.y, hr * 1.45);
      grad.addColorStop(0, activeCol + '44');
      grad.addColorStop(0.65, activeCol + '18');
      grad.addColorStop(1, activeCol + '00');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(hv.x, hv.y, hr * 1.45, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = activeCol;
      g.globalAlpha = 0.65;
      g.lineWidth = 1.5;
      g.beginPath();
      const a0 = now * 1.8;
      g.arc(hv.x, hv.y, hr, a0, a0 + Math.PI * 0.65);
      g.moveTo(hv.x + Math.cos(a0 + Math.PI) * hr, hv.y + Math.sin(a0 + Math.PI) * hr);
      g.arc(hv.x, hv.y, hr, a0 + Math.PI, a0 + Math.PI * 1.65);
      g.stroke();
      g.restore();
    }
  }

  // enemy bars: damaged, targeted, squad leaders, and elites + debuff tags
  const namePx = Math.round(11 * ts);
  const tagPx = Math.round(9.5 * ts);
  for (const e of sim.enemies) {
    if (e.dying || e.boss) continue;
    if (!(e.hp < e.maxHp || e.elite || e.leader || e === hoverEnemy)) continue;
    const p = project(e.x, fy + (e.A.by + 1.0) * e.scale + 0.35, e.z);
    if (!p) continue;
    const w = Math.round((e.elite ? 64 : e.leader ? 56 : 40) * Math.max(1, ts * 0.92));
    g.fillStyle = 'rgba(0,0,0,0.68)'; g.fillRect(p[0] - w / 2 - 1, p[1] - 1, w + 2, 6);
    g.fillStyle = e.elite ? '#ffd02a' : e.leader ? '#ff9d2a' : '#ff3048';
    g.fillRect(p[0] - w / 2, p[1], (w * Math.max(0, e.hp)) / e.maxHp, 4);
    if (e.elite || e.leader || e === hoverEnemy) {
      g.font = `${namePx}px ui-monospace, Menlo, monospace`; g.textAlign = 'center';
      g.fillStyle = e.elite ? '#ffd02a' : e.leader ? '#ffb84a' : '#ffb0b8';
      const prefix = e.leader && !e.elite ? '★ ' : '';
      g.fillText(prefix + e.name, p[0], p[1] - 5);
    }
    const tags = [];
    if (e.root > 0) tags.push(['FRZ', '#70f4ff']);
    if (e.stun > 0) tags.push(['STUN', '#ffd02a']);
    if (e.vuln > 0) tags.push(['VULN', '#ff50e8']);
    if (e.shred > 0) tags.push(['SHRED', '#ff9040']);
    if (e.corrupt > 0) tags.push(['CORR', '#45ffaa']);
    if (e.bleed > 0) tags.push(['BLD', '#ff3060']);
    if (e.burn > 0) tags.push(['BURN', '#ff9a3a']);
    if (e.weaken > 0) tags.push(['WEAK', '#80a8ff']);
    if (e.leaderBuffed) tags.push(['★BUFF', '#ffd02a']);
    if (tags.length) {
      g.font = `bold ${tagPx}px ui-monospace, Menlo, monospace`;
      g.textAlign = 'center';
      const txt = tags.slice(0, 3).map((t) => t[0]).join(' ');
      g.fillStyle = '#000'; g.fillText(txt, p[0] + 1, p[1] + 15);
      g.fillStyle = tags[0][1]; g.fillText(txt, p[0], p[1] + 14);
    }
  }
  // floating numbers
  g.textAlign = 'center';
  const bigPx = Math.round(18 * ts), smPx = Math.round(13 * ts);
  for (const f of sim.floaters) {
    const p = project(f.x, fy + f.y + f.t * 1.6, f.z);
    if (!p) continue;
    g.globalAlpha = Math.min(1, (0.9 - f.t) * 3);
    g.font = `bold ${f.big ? bigPx : smPx}px ui-monospace, Menlo, monospace`;
    g.fillStyle = '#000'; g.fillText(f.text, p[0] + 1, p[1] + 1);
    g.fillStyle = f.col; g.fillText(f.text, p[0], p[1]);
  }
  g.globalAlpha = 1;
  // loot labels (items always, credits / stims only when Alt is held)
  const lblPx = Math.round(11 * ts);
  const lblH = Math.round(16 * ts);
  g.font = `${lblPx}px ui-monospace, Menlo, monospace`;
  for (const l of sim.loot) {
    if (l.kind !== 'item' && !showLabels) continue;
    const p = project(l.x, fy + 0.8, l.z);
    if (!p) continue;
    const text = l.kind === 'item' ? l.item.name : l.kind === 'stim' ? 'Stim' : `${l.amount} ¢`;
    const col = l.kind === 'item' ? RARITY[l.item.rarity].color : l.kind === 'stim' ? '#39ff8a' : '#ffd02a';
    const w = g.measureText(text).width + Math.round(10 * ts);
    labels.push({ x: p[0] - w / 2, y: p[1] - lblH, w, h: lblH, loot: l, text, col });
  }
  // stack overlapping labels upward, nearest to the bottom first
  labels.sort((a, b) => b.y - a.y);
  for (let i = 0; i < labels.length; i++) {
    const a = labels[i];
    for (let moved = true, guard = 0; moved && guard < 40; guard++) {
      moved = false;
      for (let j = 0; j < i; j++) {
        const b = labels[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) { a.y = b.y - a.h - 1; moved = true; }
      }
    }
  }
  for (const b of labels) {
    const hot = b.loot === hoverLoot;
    g.fillStyle = hot ? 'rgba(30,40,60,0.95)' : 'rgba(6,8,14,0.82)';
    g.fillRect(b.x, b.y, b.w, b.h);
    g.strokeStyle = b.col; g.globalAlpha = hot ? 1 : 0.5; g.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1); g.globalAlpha = 1;
    g.fillStyle = b.col; g.fillText(b.text, b.x + b.w / 2, b.y + Math.round(lblH * 0.74));
  }
  return labels;
}

// ---------------------------------------------------------------- HUD bars
export const SKILL_GLYPH = {
  // Ronin
  wave: '☾', whirlwind: '↻', shuriken: '✦', slam: '✺', execute: '⚔', tempest: '◎', blink: '»', deflect: '◈', adrenlink: '⚡', aegismesh: '⛨',
  // Netrunner
  circuit: 'ϟ', malware: '❖', crash: '◎', orbital: '╿', blackwall: '◉', lockdown: '❄', staticcloud: '░', overclocklan: '📡', syncproto: '☍', rootaccess: '⌘',
  // Gunslinger
  scatter: '⁂', railslug: '━', missiles: '➤', frag: '✹', napalm: '♨', painter: '⌖', bullettime: '◷', turret: '⊞', fireteam: '⊕', suppressnet: '◈',
  // NetSec
  virusscan: '⟐', packettrace: '⌁', quarantine: '⬡', emppurge: '✺', nanitepatch: '✚', stasis: '⛨', meddrone: '⊕', firewalllan: '⛨', zerotrust: '◈', hotfix: '✚',
};
let partyHudKey = '';
const fmtCd = (cd) => (cd >= 10 ? String(Math.ceil(cd)) : cd.toFixed(1));
function applyCooldownUI(el, cd, max, showNum) {
  const frac = max > 0 ? Math.min(1, Math.max(0, cd / max)) : 0;
  const cooling = cd > 0.05 && frac > 0.01;
  const wasCooling = el.classList.contains('cooling');
  const cdEl = el.querySelector('.cd');
  if (cdEl) {
    cdEl.style.height = `${frac * 100}%`;
    cdEl.classList.toggle('zero', !cooling);
  }
  const tEl = el.querySelector('.cdt');
  if (tEl) tEl.textContent = (showNum && cooling) ? fmtCd(cd) : '';
  el.classList.toggle('cooling', cooling);
  if (wasCooling && !cooling && showNum) {
    el.classList.remove('ready');
    void el.offsetWidth;
    el.classList.add('ready');
  }
}

export function updateHud(sim, hero, extra) {
  const party = extra && extra.players && extra.players.length > 1 ? extra.players : null;
  document.body.classList.toggle('coop', !!party);
  const barsEl = $('#bars');
  const xpEl = $('#xpbar');
  const partyEl = $('#partyHud');
  const badgeEl = $('#coopBadge');

  if (party) {
    barsEl.classList.add('hidden');
    xpEl.classList.add('hidden');
    partyEl.classList.remove('hidden');
    const sc = sim.scale || partyScale(party.length);
    badgeEl.innerHTML = `${party.length}P CO-OP · ENEMIES <b>${sc.hpMult.toFixed(2)}× HP</b> · <b>${sc.countMult.toFixed(2)}× COUNT</b> · LOOT <b>${sc.lootMult.toFixed(2)}×</b>`;
    badgeEl.classList.remove('hidden');

    const key = party.map((p) => `${p.idx}:${p.hero.id || ''}:${p.hero.name || ''}:${p.hero.cls}:${SKILL_SLOTS.map((s) => abilityId(p.hero, s)).join(',')}`).join('|');
    if (key !== partyHudKey) {
      partyHudKey = key;
      partyEl.innerHTML = '';
      for (const p of party) {
        const C = heroClass(p.hero);
        const card = document.createElement('div');
        card.className = 'pcard';
        card.id = `pcard-${p.idx}`;
        card.style.setProperty('--pc', p.color || PLAYER_COLORS[p.idx]);
        const gP = SKILL_GLYPH[abilityId(p.hero, 'pulse')] || '◉';
        const gN = SKILL_GLYPH[abilityId(p.hero, 'nova')] || '✺';
        const gD = SKILL_GLYPH[abilityId(p.hero, 'dash')] || '◈';
        const gL = SKILL_GLYPH[abilityId(p.hero, 'lan')] || '📡';
        const titleTxt = p.hero.name ? `${esc(p.hero.name)} · ${C.name}` : C.name;
        card.innerHTML = `<div class="ptop"><span class="pbadge">P${p.idx + 1}</span><span class="pcls">${titleTxt}</span><span class="plvl">LV 1</span><span class="pcred">0 ¢</span></div>
          <div class="pbar hp"><div class="fill"></div><span></span></div>
          <div class="pbar en"><div class="fill"></div><div class="res"></div></div>
          <div class="pskills">
            <div class="psk" data-s="pulse"><span class="pk"></span><span class="pg">${gP}</span><div class="cd zero"></div><span class="cdt"></span></div>
            <div class="psk" data-s="nova"><span class="pk"></span><span class="pg">${gN}</span><div class="cd zero"></div><span class="cdt"></span></div>
            <div class="psk" data-s="dash"><span class="pk"></span><span class="pg">${gD}</span><div class="cd zero"></div><span class="cdt"></span></div>
            <div class="psk" data-s="lan"><span class="pk"></span><span class="pg">${gL}</span><div class="cd zero"></div><span class="cdt"></span></div>
            <div class="psk" data-s="stim" style="color:#39ff8a"><span class="pk"></span><span class="pg">✚<b>3</b></span><div class="cd zero"></div><span class="cdt"></span></div>
          </div>
          <div class="pxp"><div class="fill"></div></div>`;
        card.onclick = () => { if (extra.onOpenChar) extra.onOpenChar(p.idx); };
        partyEl.appendChild(card);
      }
    }

    let maxHurt = 0;
    let allLow = true;
    for (const p of party) {
      const st = sim.stateOf(p);
      const h = st.hero, S = st.stats;
      const card = $(`#pcard-${p.idx}`);
      if (!card) continue;
      card.classList.toggle('downed', !!st.downed);
      const free = pointsFree(h);
      const lvlEl = card.querySelector('.plvl');
      lvlEl.textContent = free ? `LV ${h.lvl} +${free}` : `LV ${h.lvl}`;
      lvlEl.classList.toggle('pts', free > 0);
      card.querySelector('.pcred').textContent = `${h.credits} ¢`;
      const hpPct = st.downed ? st.reviveProg * 100 : (100 * Math.max(0, h.hp)) / S.maxHp;
      card.querySelector('.pbar.hp .fill').style.width = `${hpPct}%`;
      const shTxt = st.shield > 1 ? ` +${Math.round(st.shield)}SH` : '';
      card.querySelector('.pbar.hp span').textContent = st.downed
        ? (st.reviveProg > 0.01 ? `REVIVING ${Math.round(st.reviveProg * 100)}%` : 'DOWNED · REVIVE')
        : `${Math.ceil(Math.max(0, h.hp))}/${Math.round(S.maxHp)}${shTxt}`;
      const resPct = sim.reservedPctOf ? sim.reservedPctOf(st) : 0;
      card.querySelector('.pbar.en .fill').style.width = `${(100 * Math.max(0, h.en)) / S.maxEn}%`;
      const resEl = card.querySelector('.pbar.en .res');
      if (resEl) resEl.style.width = `${resPct * 100}%`;
      card.querySelector('.pxp .fill').style.width = `${(100 * h.xp) / xpToNext(h.lvl)}%`;
      const skKeys = extra.skillKeys && extra.skillKeys[p.idx];
      for (const s of SKILL_SLOTS) {
        const el = card.querySelector(`.psk[data-s="${s}"]`);
        if (!el || !st.ab[s]) continue;
        if (skKeys) {
          const pk = el.querySelector('.pk');
          if (pk && pk.textContent !== skKeys[s]) pk.textContent = skKeys[s] || '';
        }
        const mx = st.ab[s].cd || 1;
        applyCooldownUI(el, st.cd[s], mx, true);
        const isResOn = s === 'lan' && !!st.reservedLan && st.ab.lan && st.ab.lan.id === st.reservedLan;
        el.classList.toggle('aura-on', isResOn);
        el.classList.toggle('dim', st.downed || (!st.ab[s].reservePct && h.en < st.ab[s].cost));
      }
      const stEl = card.querySelector('.psk[data-s="stim"]');
      if (skKeys) {
        const pk = stEl.querySelector('.pk');
        if (pk && pk.textContent !== skKeys.stim) pk.textContent = skKeys.stim || '';
      }
      stEl.querySelector('b').textContent = String(h.stims);
      applyCooldownUI(stEl, st.cd.stim, STIM.cd, true);
      stEl.classList.toggle('dim', st.downed || h.stims <= 0);

      maxHurt = Math.max(maxHurt, st.hurtFlash || 0);
      if (!st.downed && h.hp / S.maxHp >= 0.3) allLow = false;
    }
    $('#vignette').style.opacity = String(Math.max(maxHurt * 0.7, allLow ? 0.35 + 0.15 * Math.sin(performance.now() / 180) : 0));
  } else {
    barsEl.classList.remove('hidden');
    xpEl.classList.remove('hidden');
    partyEl.classList.add('hidden');
    badgeEl.classList.add('hidden');

    const S = sim.stats;
    const st0 = sim.pStates[0];
    const hp = Math.max(0, hero.hp), en = Math.max(0, hero.en), sh = Math.max(0, (st0 && st0.shield) || 0);
    $('#hpFill').style.width = `${(100 * hp) / S.maxHp}%`;
    const shEl = $('#shFill');
    if (shEl) shEl.style.width = `${Math.min(100, (100 * sh) / Math.max(1, S.maxHp))}%`;
    $('#hpText').textContent = sh > 1 ? `${Math.ceil(hp)} / ${Math.round(S.maxHp)} (+${Math.round(sh)} SH)` : `${Math.ceil(hp)} / ${Math.round(S.maxHp)}`;
    const resPct = (sim.reservedPctOf && st0) ? sim.reservedPctOf(st0) : 0;
    const usableEn = Math.round(S.maxEn * (1 - resPct));
    $('#enFill').style.width = `${(100 * en) / S.maxEn}%`;
    const enResEl = $('#enRes');
    if (enResEl) enResEl.style.width = `${resPct * 100}%`;
    $('#enText').textContent = resPct > 0
      ? `${Math.floor(en)} / ${usableEn} (${Math.round(resPct * 100)}% RES)`
      : `${Math.floor(en)} / ${Math.round(S.maxEn)}`;
    $('#xpFill').style.width = `${(100 * hero.xp) / xpToNext(hero.lvl)}%`;
    $('#credits').textContent = `${hero.credits} ¢`;
    $('#vignette').style.opacity = String(Math.max(sim.hurtFlash * 0.8, hp / S.maxHp < 0.3 ? 0.35 + 0.15 * Math.sin(performance.now() / 180) : 0));
    const setSkill = (id, key, cd, max, usable, label, showNum, auraOn) => {
      const el = $(`#sk-${id}`);
      if (!el) return;
      applyCooldownUI(el, cd, max, showNum);
      el.classList.toggle('dim', !usable);
      el.classList.toggle('aura-on', !!auraOn);
      if (label !== undefined) el.querySelector('.n').textContent = label;
    };
    setSkill('attack', 'LMB', sim.cd.attack, S.attackTime, true, undefined, false, false);
    for (const id of SKILL_SLOTS) {
      if (!sim.ab[id]) continue;
      const isResOn = id === 'lan' && !!(st0 && st0.reservedLan && sim.ab.lan && sim.ab.lan.id === st0.reservedLan);
      const usable = sim.ab[id].reservePct ? true : hero.en >= sim.ab[id].cost;
      setSkill(id, '', sim.cd[id], sim.ab[id].cd, usable, undefined, true, isResOn);
    }
    setSkill('stim', 'Q', sim.cd.stim, STIM.cd, hero.stims > 0, `×${hero.stims}`, true, false);
    const free = pointsFree(hero);
    $('#lvl').textContent = free ? `LV ${hero.lvl} · +${free} pt` : `LV ${hero.lvl}`;
  }
  // Active LAN Packet Auras banner (shared across the entire squad!)
  const lb = $('#lanBanner');
  if (lb) {
    if (sim.lanAuras && sim.lanAuras.length) {
      lb.classList.remove('hidden');
      lb.innerHTML = sim.lanAuras.map((a) => {
        const col = '#' + (a.col || [0.02, 0.85, 0.91]).map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');
        const tag = a.reserved ? `RES ${Math.round((a.reservePct || 0.3) * 100)}%` : `${a.left.toFixed(1)}s`;
        return `<div class="lan-pill" style="--lc:${col}">LAN: ${esc(a.name.toUpperCase())}<b>${tag}</b></div>`;
      }).join('');
    } else {
      lb.classList.add('hidden');
    }
  }
  // boss bar
  const b = sim.boss;
  const bb = $('#bossbar');
  if (b && !b.dying && b.state !== 'idle') {
    bb.classList.remove('hidden');
    bb.querySelector('.name').textContent = b.name;
    bb.querySelector('.fill').style.width = `${(100 * Math.max(0, b.hp)) / b.maxHp}%`;
  } else bb.classList.add('hidden');
}

// ---------------------------------------------------------------- inventory / vendor
function tooltip(it, cmp) {
  const R = RARITY[it.rarity];
  const sub = it.wt ? `${SLOT_NAMES[it.slot]} · ${WEAPON_TYPES[it.wt]}` : SLOT_NAMES[it.slot];
  let h = `<div class="tt-name" style="color:${R.color}">${esc(it.name)}</div><div class="tt-sub">${R.name} ${sub.toLowerCase()} · item level ${it.ilvl + 1}</div>`;
  h += itemLines(it).map(([l, k]) => `<div class="tt-${k}">${esc(l)}</div>`).join('');
  h += `<div class="tt-val">worth ${it.value} ¢</div>`;
  if (cmp && cmp !== it) {
    h += `<div class="tt-cmp">equipped: <span style="color:${RARITY[cmp.rarity].color}">${esc(cmp.name)}</span></div>`;
    h += itemLines(cmp).map(([l]) => `<div class="tt-old">${esc(l)}</div>`).join('');
  }
  return h;
}
function cell(it, cls) {
  const d = document.createElement('div');
  d.className = 'cell ' + (cls || '');
  if (it) {
    d.style.borderColor = RARITY[it.rarity].color;
    d.innerHTML = `<span class="ic ${it.slot}${it.wt ? ' ' + it.wt : ''}" style="color:${RARITY[it.rarity].color}"></span><span class="lbl" style="color:${RARITY[it.rarity].color}">${esc(it.kind)}</span>`;
  }
  return d;
}
function placeTip(e) {
  const tip = $('#tip');
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(innerWidth - r.width - 8, e.clientX + 16)}px`;
  tip.style.top = `${Math.min(innerHeight - r.height - 8, e.clientY + 12)}px`;
}
function bindTipHtml(el, html) {
  const tip = $('#tip');
  el._tipHtml = html;
  el.addEventListener('mouseenter', (e) => { if (touch) return; tip.innerHTML = typeof html === 'function' ? html() : html; tip.classList.remove('hidden'); placeTip(e); });
  el.addEventListener('mousemove', placeTip);
  el.addEventListener('mouseleave', () => tip.classList.add('hidden'));
}
function bindTip(el, it, cmp) { bindTipHtml(el, () => tooltip(it, cmp)); }

// Anchor tooltip directly beside a controller-focused element (auto-flips to stay on screen)
// If inlineTipEl is passed (multi-player side-by-side windows), render inside that window's own tooltip box.
export function showTipForEl(el, inlineTipEl) {
  if (inlineTipEl) {
    if (!el || !el._tipHtml) { inlineTipEl.classList.add('hidden'); inlineTipEl.innerHTML = ''; return; }
    inlineTipEl.innerHTML = typeof el._tipHtml === 'function' ? el._tipHtml() : el._tipHtml;
    inlineTipEl.classList.remove('hidden');
    return;
  }
  const tip = $('#tip');
  if (!el || !el._tipHtml) { tip.classList.add('hidden'); return; }
  tip.innerHTML = typeof el._tipHtml === 'function' ? el._tipHtml() : el._tipHtml;
  tip.classList.remove('hidden');
  const er = el.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  let left = er.right + 12;
  if (left + tr.width > innerWidth - 10) left = er.left - tr.width - 12;
  if (left < 10) left = Math.max(10, Math.min(innerWidth - tr.width - 10, er.left));
  let top = er.top;
  if (top + tr.height > innerHeight - 44) top = innerHeight - tr.height - 44;
  if (top < 10) top = 10;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}
export function hideTip() {
  const tip = $('#tip');
  if (tip) tip.classList.add('hidden');
}

// ---------------------------------------------------------------- paper doll
// An SVG figure wearing the equipped gear: every slot has a few looks (item.look)
// drawn in the item's rarity color. Mirrors what the shader puts on the player.
const DARK = '#141c28', EDGE = '#2c3c54';
const GEAR_SVG = {
  head: {
    1: (c) => `<rect x="83" y="37" width="34" height="8" rx="3" fill="${c}" filter="url(#dglow)"/>`,
    2: (c) => `<path d="M81 50 A19 19 0 0 1 119 50 L119 55 L81 55 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="86" y="44" width="28" height="4" fill="${c}" filter="url(#dglow)"/>`,
    3: (c) => `<path d="M86 47 L114 47 L110 61 L90 61 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><circle cx="86" cy="56" r="4" fill="${DARK}" stroke="${c}"/><circle cx="114" cy="56" r="4" fill="${DARK}" stroke="${c}"/>`,
    4: (c) => `<circle cx="100" cy="44" r="21" fill="none" stroke="${c}" stroke-width="2" filter="url(#dglow)"/>${[-40, -20, 0, 20, 40].map((a) => { const r = (a * Math.PI) / 180; return `<line x1="${100 + Math.sin(r) * 21}" y1="${44 - Math.cos(r) * 21}" x2="${100 + Math.sin(r) * 28}" y2="${44 - Math.cos(r) * 28}" stroke="${c}" stroke-width="2"/>`; }).join('')}`,
    5: (c) => `<path d="M78 54 Q77 21 100 21 Q123 21 122 54 L116 66 L84 66 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="86" y="39" width="12" height="6" rx="2" fill="#000" stroke="${c}"/><rect x="102" y="39" width="12" height="6" rx="2" fill="#000" stroke="${c}"/>`,
  },
  body: {
    1: (c) => `<path d="M70 69 L130 69 L126 156 L74 156 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><line x1="100" y1="72" x2="100" y2="154" stroke="${c}" stroke-width="1.5"/>`,
    2: (c) => `<path d="M69 69 L131 69 L138 236 L104 236 L100 170 L96 236 L62 236 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><line x1="94" y1="72" x2="94" y2="160" stroke="${c}" stroke-width="1.5" filter="url(#dglow)"/><line x1="106" y1="72" x2="106" y2="160" stroke="${c}" stroke-width="1.5" filter="url(#dglow)"/>`,
    3: (c) => `<rect x="77" y="78" width="21" height="34" rx="3" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="102" y="78" width="21" height="34" rx="3" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="80" y="116" width="40" height="30" rx="3" fill="${DARK}" stroke="${c}" stroke-width="2"/>`,
    4: (c) => `<path d="M68 70 L132 70 L126 152 L74 152 Z" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><ellipse cx="66" cy="80" rx="17" ry="12" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><ellipse cx="134" cy="80" rx="17" ry="12" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><path d="M84 90 L116 90 L110 120 L90 120 Z" fill="none" stroke="${c}" stroke-width="1.5"/>`,
    5: (c) => `<path d="M72 69 L128 69 L123 152 L77 152 Z" fill="${DARK}" stroke="${EDGE}"/><path d="M80 80 L92 92 L92 130 M120 80 L108 92 L108 130 M100 100 L100 148" fill="none" stroke="${c}" stroke-width="1.2" filter="url(#dglow)"/>`,
  },
  arms: {
    1: (c) => `<circle cx="55" cy="182" r="8" fill="${DARK}" stroke="${c}" stroke-width="2"/><circle cx="145" cy="182" r="8" fill="${DARK}" stroke="${c}" stroke-width="2"/>`,
    2: (c) => `<line x1="60" y1="132" x2="55" y2="180" stroke="${c}" stroke-width="21" stroke-linecap="round"/><line x1="60" y1="132" x2="55" y2="180" stroke="${DARK}" stroke-width="17" stroke-linecap="round"/><line x1="140" y1="132" x2="145" y2="180" stroke="${c}" stroke-width="21" stroke-linecap="round"/><line x1="140" y1="132" x2="145" y2="180" stroke="${DARK}" stroke-width="17" stroke-linecap="round"/>`,
    3: (c) => [140, 150, 160, 170].map((y) => `<line x1="${50}" y1="${y}" x2="${66}" y2="${y - 3}" stroke="${c}" stroke-width="2" filter="url(#dglow)"/><line x1="${134}" y1="${y - 3}" x2="${150}" y2="${y}" stroke="${c}" stroke-width="2" filter="url(#dglow)"/>`).join(''),
    4: (c) => `<polyline points="72,77 60,130 56,176" fill="none" stroke="${c}" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/><polyline points="128,77 140,130 144,176" fill="none" stroke="${c}" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>`,
  },
  legs: {
    1: (c) => `<polyline points="88,160 84,236 82,290" fill="none" stroke="${c}" stroke-width="19" stroke-linecap="round" opacity="0.5"/><polyline points="112,160 116,236 118,290" fill="none" stroke="${c}" stroke-width="19" stroke-linecap="round" opacity="0.5"/><rect x="72" y="196" width="10" height="14" fill="${DARK}" stroke="${c}"/><rect x="118" y="196" width="10" height="14" fill="${DARK}" stroke="${c}"/>`,
    2: (c) => `<rect x="76" y="242" width="14" height="44" rx="4" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="110" y="242" width="14" height="44" rx="4" fill="${DARK}" stroke="${c}" stroke-width="2"/>`,
    3: (c) => `<polyline points="88,160 84,236 82,290" fill="none" stroke="${DARK}" stroke-width="24" stroke-linecap="round"/><polyline points="112,160 116,236 118,290" fill="none" stroke="${DARK}" stroke-width="24" stroke-linecap="round"/><circle cx="84" cy="236" r="9" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><circle cx="116" cy="236" r="9" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><line x1="88" y1="168" x2="84" y2="226" stroke="${c}" stroke-width="2"/><line x1="112" y1="168" x2="116" y2="226" stroke="${c}" stroke-width="2"/>`,
    4: (c) => `<path d="M70 280 L92 280 L94 304 L66 304 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><path d="M108 280 L130 280 L134 304 L106 304 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/>`,
  },
  // in the right hand (viewer's left, hand at 55,182)
  weapon: {
    1: (c) => `<line x1="55" y1="182" x2="24" y2="66" stroke="${c}" stroke-width="3.5" filter="url(#dglow)"/><line x1="55" y1="182" x2="61" y2="206" stroke="#3a2a20" stroke-width="5" stroke-linecap="round"/><line x1="47" y1="180" x2="63" y2="176" stroke="${EDGE}" stroke-width="3"/>`,
    2: (c) => `<path d="M55 180 L30 96 L40 94 L60 176 Z" fill="${c}" opacity="0.85"/><line x1="56" y1="182" x2="60" y2="200" stroke="#3a2a20" stroke-width="5" stroke-linecap="round"/>`,
    3: (c) => `<line x1="55" y1="190" x2="38" y2="118" stroke="${EDGE}" stroke-width="7" stroke-linecap="round"/><line x1="42" y1="134" x2="37" y2="114" stroke="${c}" stroke-width="7" stroke-linecap="round" filter="url(#dglow)"/>`,
    4: (c) => `<line x1="56" y1="196" x2="36" y2="104" stroke="#3a2a20" stroke-width="5" stroke-linecap="round"/><path d="M38 104 L18 96 L14 124 L42 120 Z" fill="${c}" filter="url(#dglow)"/>`,
    5: (c) => `<line x1="55" y1="182" x2="28" y2="78" stroke="${EDGE}" stroke-width="8"/><line x1="55" y1="182" x2="28" y2="78" stroke="${c}" stroke-width="8" stroke-dasharray="3 3"/><line x1="55" y1="182" x2="60" y2="202" stroke="#3a2a20" stroke-width="5" stroke-linecap="round"/>`,
    6: (c) => `<path d="M44 172 L70 172 L70 180 L58 180 L56 194 L48 194 L50 180 L44 180 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/>`,
    7: (c) => `<path d="M32 172 L72 172 L72 182 L62 182 L60 196 L52 196 L54 182 L32 182 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="40" y="182" width="7" height="16" fill="${DARK}" stroke="${c}"/>`,
    8: (c) => `<path d="M14 170 L80 170 L80 182 L64 182 L62 196 L54 196 L56 182 L14 182 Z" fill="${DARK}" stroke="${c}" stroke-width="2"/><line x1="16" y1="176" x2="54" y2="176" stroke="${c}" stroke-width="2" filter="url(#dglow)"/>`,
    9: (c) => `<rect x="34" y="178" width="34" height="22" rx="3" fill="${DARK}" stroke="${c}" stroke-width="2"/><rect x="39" y="182" width="24" height="10" fill="${c}" opacity="0.6" filter="url(#dglow)"/><path d="M68 186 Q90 200 84 230" fill="none" stroke="${c}" stroke-width="1.5"/>`,
    10: (c) => `<path d="M55 182 Q20 160 40 120 Q60 84 30 60" fill="none" stroke="${c}" stroke-width="3" filter="url(#dglow)"/>`,
  },
  // in the left hand (viewer's right, hand at 145,182)
  offhand: {
    1: (c) => `<rect x="134" y="128" width="40" height="76" rx="5" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><rect x="142" y="140" width="24" height="6" fill="${c}" opacity="0.7"/>`,
    2: (c) => `<circle cx="152" cy="176" r="20" fill="${DARK}" stroke="${c}" stroke-width="2.5"/><circle cx="152" cy="176" r="6" fill="${c}" opacity="0.7"/>`,
    3: (c) => `<rect x="138" y="160" width="12" height="9" fill="${DARK}" stroke="${c}" stroke-width="1.5"/><path d="M144 160 Q150 100 116 44" fill="none" stroke="${c}" stroke-width="1" stroke-dasharray="2 3" filter="url(#dglow)"/>`,
    4: (c) => `<rect x="124" y="142" width="16" height="22" rx="2" fill="${DARK}" stroke="${c}" stroke-width="2"/><line x1="128" y1="148" x2="136" y2="148" stroke="${c}"/><line x1="128" y1="154" x2="136" y2="154" stroke="${c}"/>`,
    5: (c) => `<line x1="74" y1="72" x2="124" y2="152" stroke="${c}" stroke-width="6" stroke-dasharray="4 2"/>`,
    6: (c) => `<circle cx="150" cy="168" r="7" fill="${c}" filter="url(#dglow)" opacity="0.85"/><circle cx="150" cy="168" r="13" fill="none" stroke="${c}" opacity="0.5"/>`,
  },
  neural: { any: (c) => `<circle cx="115" cy="38" r="3.5" fill="${c}" filter="url(#dglow)"/><path d="M115 38 L122 30" stroke="${c}" stroke-width="1.5"/>` },
  chassis: { any: (c) => `<path d="M100 88 L107 98 L100 112 L93 98 Z" fill="${c}" opacity="0.8" filter="url(#dglow)"/><line x1="100" y1="112" x2="100" y2="150" stroke="${c}" stroke-width="1.5" stroke-dasharray="3 3"/>` },
};
export function paperDoll(hero, accent) {
  const eq = hero.eq;
  const cls = hero.cls || 'ronin';
  const g = (slot) => {
    const it = eq[slot];
    if (!it) return '';
    const tab = GEAR_SVG[slot];
    const f = tab[it.look] || tab.any || tab[1];
    return f ? f(RARITY[it.rarity].color) : '';
  };
  const limb = (pts, w) => `<polyline points="${pts}" fill="none" stroke="${EDGE}" stroke-width="${w + 2}" stroke-linecap="round" stroke-linejoin="round"/><polyline points="${pts}" fill="none" stroke="#18212e" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const legsHeavy = eq.legs && eq.legs.look === 3;
  // Distinct per-class base silhouette details (matching shader.js!)
  let clsBack = '', clsFront = '';
  if (cls === 'ronin') {
    clsBack = `<line x1="74" y1="68" x2="128" y2="178" stroke="${accent}" stroke-width="5" opacity="0.7"/>`;
    clsFront = `<path d="M58 66 L78 72 L76 86 L54 80 Z M142 66 L122 72 L124 86 L146 80 Z" fill="${DARK}" stroke="${accent}" stroke-width="1.8"/>`
      + `<path d="M74 152 L84 152 L80 202 L68 196 Z M126 152 L116 152 L120 202 L132 196 Z" fill="${DARK}" stroke="${accent}" stroke-width="1.5"/>`
      + `<path d="M88 30 L74 14 M112 30 L126 14" stroke="${accent}" stroke-width="2.5" filter="url(#dglow)"/>`;
  } else if (cls === 'netrunner') {
    clsBack = `<circle cx="100" cy="46" r="32" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="6 4" filter="url(#dglow)"/>`
      + `<circle cx="132" cy="36" r="4" fill="${accent}" filter="url(#dglow)"/>`
      + `<path d="M72 68 L62 216 L78 216 L84 152 M128 68 L138 216 L122 216 L116 152" fill="${DARK}" stroke="${accent}" stroke-width="1.5" opacity="0.85"/>`;
    clsFront = `<path d="M82 64 Q100 48 118 64 L114 74 L86 74 Z" fill="${DARK}" stroke="${accent}" stroke-width="1.6"/>`;
  } else if (cls === 'gunslinger') {
    clsBack = `<path d="M68 148 L132 148 L142 232 L58 232 Z" fill="${DARK}" stroke="${accent}" stroke-width="1.6" opacity="0.8"/>`;
    clsFront = `<ellipse cx="100" cy="30" rx="34" ry="5" fill="${DARK}" stroke="${accent}" stroke-width="2"/><path d="M84 30 L88 15 L112 15 L116 30 Z" fill="${DARK}" stroke="${accent}" stroke-width="1.8"/>`
      + `<rect x="66" y="156" width="12" height="24" rx="2" fill="${DARK}" stroke="${accent}" stroke-width="1.5"/><rect x="122" y="156" width="12" height="24" rx="2" fill="${DARK}" stroke="${accent}" stroke-width="1.5"/>`;
  } else if (cls === 'netsec') {
    clsBack = `<rect x="74" y="68" width="52" height="68" rx="4" fill="${DARK}" stroke="${accent}" stroke-width="1.8"/>`
      + `<line x1="82" y1="68" x2="78" y2="14" stroke="${accent}" stroke-width="2.5"/><circle cx="78" cy="12" r="4" fill="${accent}" filter="url(#dglow)"/>`
      + `<line x1="118" y1="68" x2="122" y2="14" stroke="${accent}" stroke-width="2.5"/><circle cx="122" cy="12" r="4" fill="${accent}" filter="url(#dglow)"/>`;
    clsFront = `<rect x="126" y="54" width="18" height="16" rx="3" fill="${DARK}" stroke="${accent}" stroke-width="1.8"/><circle cx="135" cy="62" r="3" fill="${accent}" filter="url(#dglow)"/>`;
  }
  return `<svg class="dollsvg" viewBox="0 0 200 320" xmlns="http://www.w3.org/2000/svg">
  <defs><filter id="dglow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <radialGradient id="dfloor"><stop offset="0" stop-color="${accent}" stop-opacity="0.35"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient></defs>
  <ellipse cx="100" cy="304" rx="70" ry="10" fill="url(#dfloor)"/>
  ${clsBack}
  ${eq.offhand && eq.offhand.look === 4 ? g('offhand') : ''}
  ${legsHeavy ? '' : limb('88,160 84,236 82,292', 14) + limb('112,160 116,236 118,292', 14)}
  <polygon points="72,292 90,292 92,304 68,304" fill="#18212e" stroke="${EDGE}"/><polygon points="110,292 128,292 132,304 108,304" fill="#18212e" stroke="${EDGE}"/>
  ${g('legs')}
  <polygon points="68,70 132,70 120,136 80,136" fill="#18212e" stroke="${EDGE}" stroke-width="2"/>
  <polygon points="80,136 120,136 124,162 76,162" fill="#141c28" stroke="${EDGE}" stroke-width="1.5"/>
  ${g('body')}
  ${limb('70,76 58,130 55,176', 11) + limb('130,76 142,130 145,176', 11)}
  <circle cx="55" cy="182" r="5.5" fill="#18212e" stroke="${EDGE}"/><circle cx="145" cy="182" r="5.5" fill="#18212e" stroke="${EDGE}"/>
  ${g('arms')}
  <rect x="94" y="56" width="12" height="14" fill="#18212e" stroke="${EDGE}"/>
  <polygon points="86,30 114,30 117,48 108,60 92,60 83,48" fill="#18212e" stroke="${EDGE}" stroke-width="2"/>
  ${eq.head ? '' : `<rect x="88" y="40" width="24" height="4" rx="2" fill="${accent}" filter="url(#dglow)"/>`}
  ${clsFront}
  ${g('head')}${g('chassis')}${g('neural')}
  ${g('weapon')}${eq.offhand && eq.offhand.look !== 4 ? g('offhand') : ''}
</svg>`;
}

// the doll with its eight slot boxes around it
const DOLL_L = ['head', 'body', 'arms', 'legs'], DOLL_R = ['neural', 'chassis', 'weapon', 'offhand'];
function dollPanel(hero, on, cmpFor) {
  const C = heroClass(hero);
  const box = document.createElement('div');
  box.className = 'doll';
  const col = (slots, cls) => {
    const d = document.createElement('div'); d.className = 'dcol ' + cls;
    for (const slot of slots) {
      const it = hero.eq[slot];
      const c = cell(it, 'eq');
      c.dataset.slot = slot;
      c.dataset.focusKey = `eq:${slot}`;
      if (!it) c.innerHTML = `<span class="ic ${slot} ghost"></span><span class="empty">${SLOT_NAMES[slot]}</span>`;
      else wire(c, it, cmpFor ? cmpFor(slot) : null, () => on.unequip(slot), [{ label: 'Unequip', fn: () => on.unequip(slot) }]);
      d.appendChild(c);
    }
    return d;
  };
  box.appendChild(col(DOLL_L, 'l'));
  const fig = document.createElement('div'); fig.className = 'dfig';
  fig.innerHTML = paperDoll(hero, C.color);
  box.appendChild(fig);
  box.appendChild(col(DOLL_R, 'r'));
  return box;
}
function invGrid(hero, mode, on) {
  const grid = document.createElement('div'); grid.className = 'grid';
  for (let i = 0; i < INV_SIZE; i++) {
    const it = hero.inv[i];
    const c = cell(it);
    c.dataset.focusKey = `inv:${i}`;
    if (it) {
      wire(c, it, hero.eq[it.slot], (e) => (mode === 'vendor' ? on.sell(i) : e.shiftKey ? on.drop(i) : on.equip(i)),
        mode === 'vendor' ? [{ label: `Sell · ${it.value} ¢`, fn: () => on.sell(i) }, { label: 'Equip', fn: () => on.equip(i) }]
          : [{ label: 'Equip', fn: () => on.equip(i) }, { label: 'Drop', fn: () => on.drop(i) }]);
      c.oncontextmenu = (e) => { e.preventDefault(); if (mode === 'vendor') on.sell(i); else on.drop(i); };
      c._padSecondary = () => { if (mode === 'vendor') on.equip(i); else on.drop(i); };
    }
    grid.appendChild(c);
  }
  return grid;
}

// ---------------------------------------------------------------- the character panel
// tabs: gear (paper doll + inventory), stats (the sheet), skills (the trees)
export function renderCharacter(root, hero, tab, on, ctx = {}) {
  root.innerHTML = '';
  $('#tip').classList.add('hidden');
  const C = heroClass(hero);
  const head = document.createElement('div'); head.className = 'chead';
  const free = pointsFree(hero);
  const titleName = hero.name ? `${esc(hero.name)} · ${C.name.toUpperCase()}` : C.name.toUpperCase();
  head.innerHTML = `<span class="cname" style="color:${C.color}">${titleName}</span><span class="dim">${C.title} · level ${hero.lvl} · ${hero.xp} / ${xpToNext(hero.lvl)} xp</span>`;
  const tabs = document.createElement('div'); tabs.className = 'tabs';
  for (const [id, label] of [['gear', 'Gear'], ['stats', 'Stat sheet'], ['skills', `Skills${free ? ` · ${free} pt${free > 1 ? 's' : ''}` : ''}`]]) {
    const b = document.createElement('button');
    b.textContent = label; b.className = (tab === id ? 'on' : '') + (id === 'skills' && free ? ' pts' : '');
    b.dataset.focusKey = `tab:${id}`;
    b.onclick = () => on.tab(id);
    tabs.appendChild(b);
  }
  head.appendChild(tabs);
  root.appendChild(head);
  const body = document.createElement('div'); body.className = 'cbody ' + tab;
  root.appendChild(body);
  if (tab === 'gear') {
    body.appendChild(dollPanel(hero, on));
    const right = document.createElement('div'); right.className = 'gright';
    right.appendChild(invGrid(hero, 'inv', on));
    const S = heroStats(hero);
    const q = document.createElement('div'); q.className = 'quick';
    q.innerHTML = quickStats(S, ctx.depth || 0);
    right.appendChild(q);
    body.appendChild(right);
  } else if (tab === 'stats') body.appendChild(statSheet(hero, ctx.depth || 0));
  else body.appendChild(skillTrees(hero, on));
}
const fmt = (k, v) => {
  const f = STATS[k] ? STATS[k].fmt : 'dec';
  if (f === 'int') return String(Math.round(v));
  if (f === 'pct') return `${Math.round(v * 10) / 10}%`;
  if (f === 'm') return `${(Math.round(v * 10) / 10).toFixed(1)} m`;
  return (Math.round(v * 10) / 10).toFixed(1) + (STATS[k].unit || '');
};
function quickStats(S, depth) {
  const rows = [
    ['Damage', `${Math.round(S.dmgRange[0])}–${Math.round(S.dmgRange[1])}`], ['Attacks / s', (1 / S.attackTime).toFixed(2)],
    ['Integrity', Math.round(S.maxHp)], ['Energy', Math.round(S.maxEn)], ['Armor', `${Math.round(S.armor)} (−${Math.round(armorReduction(S.armor, depth) * 100)}%)`],
    ['Crit', `${Math.round(S.crit)}% × ${(1 + S.critDmg / 100).toFixed(2)}`], ['Skill dmg', `+${Math.round(S.tech)}%`], ['Move', `${S.move >= 0 ? '+' : ''}${Math.round(S.move)}%`],
  ];
  return rows.map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('') + '<div class="hint">full breakdown: Stat sheet tab</div>';
}

// one row per stat with every source that touched it, and the formula
const CORE = ['maxHp', 'armor', 'dodge', 'regen', 'crit', 'critDmg', 'haste', 'tech', 'maxEn', 'enRegen', 'cdr', 'move'];
function srcLines(list, unitPct) {
  return list.map((s) => `<div class="src"><span>${esc(s.from)}</span><span class="${s.mode === 'inc' ? 'inc' : s.v < 0 ? 'neg' : ''}">${s.v > 0 ? '+' : ''}${Math.round(s.v * 10) / 10}${s.mode === 'inc' || unitPct ? '%' : ''}</span></div>`).join('');
}
function statRow(label, value, inner, cls = '') {
  return `<details class="srow ${cls}" open><summary><span>${label}</span><b>${value}</b></summary>${inner}</details>`;
}
function statSheet(hero, depth) {
  const S = heroStats(hero);
  const wrap = document.createElement('div'); wrap.className = 'sheet';
  const secs = {};
  const sec = (name) => secs[name] || (secs[name] = []);
  // weapon damage and attack rate first
  const W = S.weapon;
  const typeKey = W.wt === 'gun' ? 'gunDmg' : W.wt === 'deck' ? 'tech' : 'meleeDmg';
  const incList = [].concat(S.src.dmg, S.src[typeKey].map((x) => Object.assign({}, x, { from: `${x.from} (${STATS[typeKey].label.toLowerCase()})` })));
  sec('Offense').push(statRow('Weapon damage', `${Math.round(S.dmgRange[0])}–${Math.round(S.dmgRange[1])}`,
    `<div class="src"><span>${esc(W.name)} (${WEAPON_TYPES[W.wt]})</span><span>${W.base[0]}–${W.base[1]}</span></div>` + srcLines(incList, true) +
    `<div class="formula">${W.base[0]}–${W.base[1]} × (1 + ${Math.round(S.dmgInc)}%)</div>`, 'big'));
  sec('Offense').push(statRow('Attack rate', `${(1 / S.attackTime).toFixed(2)} / s`,
    `<div class="src"><span>${esc(W.name)} speed</span><span>${W.speed.toFixed(2)}</span></div>` + srcLines(S.src.haste, true) +
    `<div class="formula">2 × ${W.speed.toFixed(2)} × (1 + ${Math.round(S.haste)}%)</div>`));
  sec('Offense').push(statRow('Attack reach', `${S.reach.toFixed(1)} m`, W.ranged
    ? `<div class="src"><span>${esc(W.name)} range</span><span>${(S.reach - S.range).toFixed(1)} m</span></div>` + srcLines(S.src.range.map((x) => Object.assign({}, x)), false)
    : `<div class="src"><span>melee</span><span>2.2 m</span></div>` + (S.modSrc['atk.arc'] || []).map((x) => `<div class="src"><span>${esc(x.from)}</span><span class="inc">+${x.v}%</span></div>`).join('')));
  for (const [k, def] of Object.entries(STATS)) {
    if (k === 'dmg' || k === 'meleeDmg' || k === 'gunDmg' || k === 'range' || k === 'haste') continue;
    const list = S.src[k];
    if (!list.length && !CORE.includes(k)) continue;
    let inner = srcLines(list.filter((x) => x.mode !== 'inc'), def.fmt === 'pct');
    const incs = list.filter((x) => x.mode === 'inc');
    if (incs.length) inner += srcLines(incs) + `<div class="formula">${fmt(k, S.flat[k])} × (1 + ${Math.round(S.inc[k] * 10) / 10}%)</div>`;
    if (def.cap !== undefined && S.flat[k] * (1 + S.inc[k] / 100) > def.cap) inner += `<div class="formula cap">capped at ${def.cap}%</div>`;
    if (k === 'armor') inner += `<div class="formula">takes ${Math.round(armorReduction(S.armor, depth) * 100)}% less damage at depth ${depth + 1}</div>`;
    if (k === 'critDmg') inner += `<div class="formula">critical hits deal ×${(1 + S.critDmg / 100).toFixed(2)}</div>`;
    if (!list.length) inner = '<div class="src none">no sources</div>';
    sec(def.sec).push(statRow(def.label, fmt(k, S[k]), inner));
  }
  // special effects from tree nodes that aren't tied to one ability
  const extra = ['burn', 'shield', 'laststand', 'contagion', 'adrenaline', 'stim.heal'].filter((k) => S.modSrc[k]);
  if (extra.length) {
    sec('Effects').push(...extra.map((k) => {
      const list = S.modSrc[k];
      return statRow(list[0].node.name, list[0].node.desc(hero.skills[list[0].node.id]), list.map((x) => `<div class="src"><span>${esc(x.from)}</span><span></span></div>`).join(''));
    }));
  }
  for (const name of ['Offense', 'Defense', 'Utility', 'Effects']) {
    if (!secs[name]) continue;
    const d = document.createElement('div'); d.className = 'ssec';
    d.innerHTML = `<h3>${name.toUpperCase()}</h3>` + secs[name].join('');
    wrap.appendChild(d);
  }
  // abilities: the numbers combat uses, and which nodes changed them
  const ab = document.createElement('div'); ab.className = 'ssec abil';
  ab.innerHTML = '<h3>ABILITIES</h3>' + [attackStats(S), ...SKILL_SLOTS.map((s) => abilityStats(abilityId(hero, s), S)), stimInfo(S)].map((a, i) => abilityCard(a, ['attack', ...SKILL_SLOTS, 'stim'][i])).join('');
  wrap.appendChild(ab);
  return wrap;
}
function stimInfo(S) {
  const heal = STIM.heal * (1 + (S.mods['stim.heal'] || 0) / 100) * (1 + (S.healPower || 0) / 100);
  return { name: STIM.name, desc: STIM.desc, lines: [['Heals', `${Math.round(S.maxHp * heal)} over 1.8 s`], ['Cooldown', `${STIM.cd} s`]], mods: S.modSrc['stim.heal'] || [], feeds: [] };
}
const SLOT_KEY = { attack: 'basic', pulse: 'slot 1', nova: 'slot 2', dash: 'slot 3', lan: 'LAN aura', stim: 'stim' };
function abilityCard(a, slot) {
  const mods = a.mods.length ? `<div class="amods">${a.mods.map((m) => `<div>◆ ${esc(m.from)} — ${esc(m.node.desc(m.r))}</div>`).join('')}</div>` : '';
  const feeds = a.feeds.length ? `<div class="afeed">scaled by ${a.feeds.join(', ')}</div>` : '';
  return `<div class="acard"><div class="atop"><b>${esc(a.name)}</b><span class="dim">${SLOT_KEY[slot]}</span></div><div class="adesc">${esc(a.desc)}</div>
    <div class="alines">${a.lines.map(([k, v, n]) => `<div><span>${k}</span><b>${v}</b>${n ? `<i>${n}</i>` : ''}</div>`).join('')}</div>${feeds}${mods}</div>`;
}

// ---------------------------------------------------------------- deep 5-tier skill trees + Active Skill Loadout
const SLOT_TITLES = { pulse: 'Slot 1 · Primary', nova: 'Slot 2 · Heavy / AoE', dash: 'Slot 3 · Tactical', lan: 'Slot 4 · LAN Packet' };

function skillTrees(hero, on) {
  const C = heroClass(hero);
  const wrap = document.createElement('div'); wrap.className = 'trees';
  const free = pointsFree(hero);
  const bar = document.createElement('div'); bar.className = 'tbar';
  bar.innerHTML = `<span><b class="${free ? 'pts' : ''}">${free}</b> skill point${free === 1 ? '' : 's'} free · 5 tiers unlock at ${TIER_REQ.slice(1).join(' / ')} pts · click unlocked skills to equip</span>`;
  const rb = document.createElement('button');
  const spent = pointsSpent(hero);
  rb.textContent = `Reset all (${respecCost(hero)} ¢)`;
  rb.disabled = !spent;
  rb.onclick = () => on.respec();
  bar.appendChild(rb);
  wrap.appendChild(bar);

  // Active Skill Loadout bar: lets players swap any unlocked active skill into its slot!
  const lbar = document.createElement('div'); lbar.className = 'loadout-bar';
  for (const sl of SKILL_SLOTS) {
    const curId = abilityId(hero, sl);
    const unlocked = Object.entries(ABILITIES)
      .filter(([id, a]) => a.cls === C.id && a.slot === sl && isAbilityUnlocked(hero, id));
    const box = document.createElement('div'); box.className = 'lslot';
    box.innerHTML = `<div class="lhd">${SLOT_TITLES[sl]}</div><div class="lopts"></div>`;
    const optsRow = box.querySelector('.lopts');
    for (const [aid, ab] of unlocked) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = aid === curId ? 'on' : '';
      btn.dataset.focusKey = `loadout:${aid}`;
      btn.textContent = `${SKILL_GLYPH[aid] || '◉'} ${ab.name}`;
      bindTipHtml(btn, () => `<div class="tt-name">${esc(ab.name)}</div><div>${esc(ab.desc)}</div><div class="tt-imp">${aid === curId ? 'Currently equipped' : 'Click to equip in ' + SLOT_TITLES[sl]}</div>`);
      btn.onclick = () => { if (on.equipSkill) on.equipSkill(aid); };
      optsRow.appendChild(btn);
    }
    lbar.appendChild(box);
  }
  wrap.appendChild(lbar);

  const cols = document.createElement('div'); cols.className = 'tcols';
  for (const tid of C.trees) {
    const T = TREES[tid];
    const n = pointsSpent(hero, tid);
    const col = document.createElement('div'); col.className = 'tree';
    col.innerHTML = `<h3 style="color:${C.color}">${T.name.toUpperCase()} <span class="dim">${n}</span></h3><div class="tblurb">${T.blurb}</div>`;
    for (let tier = 0; tier < TIER_REQ.length; tier++) {
      const row = document.createElement('div');
      const open = n >= TIER_REQ[tier];
      row.className = 'tier' + (open ? '' : ' locked');
      if (!open) row.dataset.req = `${TIER_REQ[tier] - n} more in ${T.name}`;
      for (const node of T.nodes.filter((x) => x.tier === tier)) {
        const r = hero.skills[node.id] || 0;
        const b = document.createElement('button');
        const can = canLearn(hero, node.id);
        const actAb = node.active ? ABILITIES[node.active] : null;
        const isEq = actAb && abilityId(hero, actAb.slot) === node.active;
        b.dataset.focusKey = `node:${node.id}`;
        b.className = 'node' + (r ? ' has' : '') + (r >= node.max ? ' max' : '') + (can ? ' can' : '') + (actAb ? ' act' : '') + (isEq ? ' equipped' : '');
        const slotTag = actAb ? (actAb.isLan ? 'LAN' : actAb.isDash ? 'DASH' : actAb.slot === 'dash' ? 'TACTICAL' : actAb.slot.toUpperCase()) : '';
        const badge = actAb
          ? `<div class="actbadge">${isEq ? '★ EQUIPPED' : r > 0 ? '◆ UNLOCKED · CLICK TO EQUIP' : `✦ ACTIVE [${slotTag}]`}</div>`
          : '';
        b.innerHTML = `${badge}<div class="nn">${esc(node.name)}</div><div class="pips">${'●'.repeat(r)}${'○'.repeat(node.max - r)}</div><div class="nd">${esc(node.desc(Math.max(1, r)))}</div>`;
        bindTipHtml(b, () => `<div class="tt-name">${esc(node.name)} <span class="dim">${r}/${node.max}</span></div>` +
          (actAb ? `<div class="tt-base">${esc(actAb.desc)}</div>` : '') +
          (r ? `<div>now: ${esc(node.desc(r))}</div>` : '') +
          (r < node.max ? `<div class="tt-imp">${r ? 'next' : 'rank 1'}: ${esc(node.desc(r + 1))}</div>` : '<div class="dim">maxed</div>') +
          (actAb && r > 0 && !isEq ? '<div class="tt-imp">Click (or press Secondary) to equip into active bar</div>' : '') +
          (!open ? `<div class="tt-old">needs ${TIER_REQ[tier]} points in ${T.name}</div>` : !free && r < node.max ? '<div class="tt-old">no free points</div>' : ''));
        b.onclick = () => {
          if (can) on.learn(node.id);
          else if (actAb && r > 0 && on.equipSkill) on.equipSkill(node.active);
        };
        b._padSecondary = () => {
          if (actAb && r > 0 && on.equipSkill) on.equipSkill(node.active);
        };
        row.appendChild(b);
      }
      col.appendChild(row);
    }
    cols.appendChild(col);
  }
  wrap.appendChild(cols);
  return wrap;
}

// ---------------------------------------------------------------- class select (4 distinct classes!)
export function renderClassSelect(root, sel, onPick) {
  root.innerHTML = '';
  for (const id of CLASS_IDS) {
    const C = CLASSES[id];
    const h = newHero(id);
    const card = document.createElement('div');
    card.className = 'ccard' + (sel === id ? ' sel' : '');
    card.style.setProperty('--cc', C.color);
    const base = Object.entries(C.base).map(([k, v]) => statText(k, v)).join(' · ');
    const abil = SKILL_SLOTS.map((s) => [s, ABILITIES[C.skills[s]]]);
    card.innerHTML = `<div class="cdoll">${paperDoll(h, C.color)}</div>
      <div class="cinfo"><div class="cname" style="color:${C.color}">${C.name.toUpperCase()}</div><div class="dim">${C.title}</div>
      <p>${C.blurb}</p><div class="cbase">${base}</div>
      <div class="cab">${abil.map(([s, a]) => `<div><b>${s === 'lan' ? '[LAN] ' : ''}${a.name}</b> — ${a.desc}</div>`).join('')}</div>
      <div class="ctrees">${C.trees.map((t) => `<span>${TREES[t].name}</span>`).join('')}</div>
      <div class="dim">starts with: ${Object.values(h.eq).filter(Boolean).map((it) => it.kind).join(', ')}</div></div>`;
    card.onclick = () => onPick(id);
    root.appendChild(card);
  }
}

// vendor: compact equipped strip (compare against it) + the bag
export function renderInventory(root, hero, mode, on) {
  root.innerHTML = '';
  $('#tip').classList.add('hidden');
  const eq = document.createElement('div'); eq.className = 'equip strip';
  for (const slot of SLOTS) {
    const it = hero.eq[slot];
    const c = cell(it, 'mini');
    if (!it) c.innerHTML = `<span class="ic ${slot} ghost"></span>`;
    else wire(c, it, null, () => on.unequip(slot), [{ label: 'Unequip', fn: () => on.unequip(slot) }]);
    c.title = SLOT_NAMES[slot];
    eq.appendChild(c);
  }
  root.appendChild(eq);
  root.appendChild(invGrid(hero, mode, on));
}
export function renderVendor(root, stock, hero, on) {
  root.innerHTML = '';
  const grid = document.createElement('div'); grid.className = 'grid stock';
  stock.forEach((it, i) => {
    const c = cell(it);
    c.dataset.focusKey = `stock:${i}`;
    const price = it.value * 4;
    c.insertAdjacentHTML('beforeend', `<span class="price ${hero.credits < price ? 'poor' : ''}">${price} ¢</span>`);
    wire(c, it, hero.eq[it.slot], () => on.buy(i, price), [{ label: `Buy · ${price} ¢`, fn: () => on.buy(i, price) }]);
    grid.appendChild(c);
  });
  root.appendChild(grid);
}
export function vendorStock(seed, depth, cls) {
  const out = [];
  for (let i = 0; i < 12; i++) out.push(makeItem(seed * 31 + i * 7919, Math.max(0, depth - 1 + (i % 3)), { luck: 0.6 + (i % 4) * 0.3, cls }));
  return out;
}

// ---------------------------------------------------------------- co-op lobby & party switchers
export function renderCoopSetup(root, state, on) {
  // state: { count, classes: ['ronin',...], activeSlot, inputLabels: ['KB+M / Pad 1', ...], midRun }
  root.innerHTML = '';
  const sc = partyScale(state.count);
  const bar = document.createElement('div');
  bar.className = 'coop-bar';

  const row1 = document.createElement('div');
  row1.className = 'coop-row';
  const lbl = document.createElement('span');
  lbl.className = 'lbl';
  lbl.textContent = 'Party size';
  row1.appendChild(lbl);

  const cnt = document.createElement('div');
  cnt.className = 'coop-cnt';
  for (let n = 1; n <= 4; n++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = n === 1 ? '1P Solo' : `${n}P Co-op`;
    b.className = state.count === n ? 'on' : '';
    b.onclick = () => on.setCount(n);
    cnt.appendChild(b);
  }
  row1.appendChild(cnt);

  const scaleEl = document.createElement('div');
  scaleEl.className = 'coop-scale';
  scaleEl.innerHTML = state.count === 1
    ? 'Standard solo scaling · <b>1.0×</b> enemies &amp; loot'
    : `Enemies: <b>${sc.hpMult.toFixed(2)}× HP</b> · <b>${sc.countMult.toFixed(2)}× count</b> · <b>${sc.dmgMult.toFixed(2)}× dmg</b> · Loot: <b>${sc.lootMult.toFixed(2)}× drops</b> · <b>+${sc.luckBonus.toFixed(2)} luck</b>`;
  row1.appendChild(scaleEl);
  bar.appendChild(row1);

  if (state.count > 1 || state.midRun) {
    const slots = document.createElement('div');
    slots.className = 'coop-slots';
    for (let i = 0; i < state.count; i++) {
      const clsId = state.classes[i] || 'ronin';
      const C = CLASSES[clsId];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pslot' + (state.activeSlot === i ? ' on' : '');
      b.style.setProperty('--pc', PLAYER_COLORS[i]);
      const inp = state.inputLabels && state.inputLabels[i] ? state.inputLabels[i] : '';
      b.innerHTML = `<span class="tag">P${i + 1}</span><span>${C.name}</span>${inp ? `<span class="inp">· ${esc(inp)}</span>` : ''}`;
      b.onclick = () => {
        if (state.midRun && on.cycleClass) on.cycleClass(i);
        else if (on.selectSlot) on.selectSlot(i);
      };
      if (state.midRun) b.title = 'Click to cycle class for new slot (existing heroes keep their class)';
      slots.appendChild(b);
    }
    bar.appendChild(slots);
  }
  root.appendChild(bar);
}

export function renderPartySwitcher(root, heroes, activeIdx, onPick) {
  if (!heroes || heroes.length <= 1) {
    root.classList.add('hidden');
    root.innerHTML = '';
    return;
  }
  root.classList.remove('hidden');
  root.innerHTML = '';
  heroes.forEach((h, i) => {
    const C = heroClass(h);
    const free = pointsFree(h);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = i === activeIdx ? 'on' : '';
    b.style.setProperty('--pc', PLAYER_COLORS[i]);
    const label = h.name ? `${esc(h.name)} (${C.name})` : C.name;
    b.innerHTML = `<b style="color:${PLAYER_COLORS[i]}">P${i + 1}</b> · ${label} · LV ${h.lvl}${free ? `<span class="pts">+${free}</span>` : ''}`;
    b.onclick = () => onPick(i);
    root.appendChild(b);
  });
}

// Persistent roster card picker (for hot-join / loading existing real characters)
export function renderRosterPicker(root, roster, selId, onPick, onDelete) {
  root.innerHTML = '';
  if (!roster.length) {
    root.innerHTML = '<div class="dim" style="padding:12px 2px">No available saved characters in your roster yet — switch to Create New to make one.</div>';
    return;
  }
  const grid = document.createElement('div');
  grid.className = 'roster-grid';
  for (const h of roster) {
    const C = heroClass(h);
    const card = document.createElement('div');
    card.className = 'rcard' + (h.id === selId ? ' sel' : '');
    card.dataset.heroId = h.id;
    card.style.setProperty('--cc', C.color);
    const wName = h.eq && h.eq.weapon ? h.eq.weapon.name : 'Unarmed';
    const eqCount = h.eq ? Object.values(h.eq).filter(Boolean).length : 0;
    card.innerHTML = `<div class="rdoll">${paperDoll(h, C.color)}</div>
      <div>
        <div class="rname">${esc(h.name || 'RUNNER')}</div>
        <div class="rsub">${C.name} · LV ${h.lvl}</div>
        <div class="rmeta">${esc(wName)}<br>${eqCount}/8 gear · ${h.credits || 0} ¢</div>
      </div>`;
    if (onDelete) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'rdel';
      del.title = 'Delete character from roster';
      del.textContent = '×';
      del.onclick = (e) => { e.stopPropagation(); onDelete(h.id); };
      card.appendChild(del);
    }
    card.onclick = () => onPick(h.id);
    grid.appendChild(card);
  }
  root.appendChild(grid);
}
