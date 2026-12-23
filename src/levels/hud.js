// In-world overlay (health bars, damage numbers, loot labels), the bottom HUD
// (integrity / energy / XP, skill bar) and the inventory + vendor panels.

import { RARITY, itemLines, heroStats, xpToNext, makeItem, SLOTS, INV_SIZE } from './items.js';
import { SKILLS } from './combat.js';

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

// ---------------------------------------------------------------- world overlay
// project(x, y, z) -> [sx, sy] in CSS pixels or null
export function drawOverlay(g, sim, project, hoverLoot, hoverEnemy, showLabels) {
  const W = g.canvas.width, H = g.canvas.height, dpr = W / g.canvas.clientWidth || 1;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!sim) return [];
  const labels = [];
  const fy = sim.floorY;
  // enemy bars: damaged or targeted ones, plus elites and bosses
  for (const e of sim.enemies) {
    if (e.dying || e.boss) continue;
    if (!(e.hp < e.maxHp || e.elite || e === hoverEnemy)) continue;
    const p = project(e.x, fy + (e.A.by + 1.0) * e.scale + 0.3, e.z);
    if (!p) continue;
    const w = e.elite ? 60 : 40;
    g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(p[0] - w / 2 - 1, p[1] - 1, w + 2, 6);
    g.fillStyle = e.elite ? '#ffd02a' : '#ff3048'; g.fillRect(p[0] - w / 2, p[1], (w * Math.max(0, e.hp)) / e.maxHp, 4);
    if (e.elite || e === hoverEnemy) {
      g.font = '11px ui-monospace, Menlo, monospace'; g.textAlign = 'center';
      g.fillStyle = e.elite ? '#ffd02a' : '#ffb0b8';
      g.fillText(e.name, p[0], p[1] - 5);
    }
  }
  // floating numbers
  g.textAlign = 'center';
  for (const f of sim.floaters) {
    const p = project(f.x, fy + f.y + f.t * 1.6, f.z);
    if (!p) continue;
    g.globalAlpha = Math.min(1, (0.9 - f.t) * 3);
    g.font = `${f.big ? 'bold 18px' : 'bold 13px'} ui-monospace, Menlo, monospace`;
    g.fillStyle = '#000'; g.fillText(f.text, p[0] + 1, p[1] + 1);
    g.fillStyle = f.col; g.fillText(f.text, p[0], p[1]);
  }
  g.globalAlpha = 1;
  // loot labels (items always, credits / stims only when Alt is held)
  g.font = '11px ui-monospace, Menlo, monospace';
  for (const l of sim.loot) {
    if (l.kind !== 'item' && !showLabels) continue;
    const p = project(l.x, fy + 0.8, l.z);
    if (!p) continue;
    const text = l.kind === 'item' ? l.item.name : l.kind === 'stim' ? 'Stim' : `${l.amount} ¢`;
    const col = l.kind === 'item' ? RARITY[l.item.rarity].color : l.kind === 'stim' ? '#39ff8a' : '#ffd02a';
    const w = g.measureText(text).width + 10;
    labels.push({ x: p[0] - w / 2, y: p[1] - 16, w, h: 16, loot: l, text, col });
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
    g.fillStyle = b.col; g.fillText(b.text, b.x + b.w / 2, b.y + 12);
  }
  return labels;
}

// ---------------------------------------------------------------- HUD bars
export function updateHud(sim, hero, extra) {
  const S = sim.stats;
  const hp = Math.max(0, hero.hp), en = Math.max(0, hero.en);
  $('#hpFill').style.width = `${(100 * hp) / S.maxHp}%`;
  $('#hpText').textContent = `${Math.ceil(hp)} / ${Math.round(S.maxHp)}`;
  $('#enFill').style.width = `${(100 * en) / S.maxEn}%`;
  $('#enText').textContent = `${Math.floor(en)} / ${Math.round(S.maxEn)}`;
  $('#xpFill').style.width = `${(100 * hero.xp) / xpToNext(hero.lvl)}%`;
  $('#lvl').textContent = `LV ${hero.lvl}`;
  $('#credits').textContent = `${hero.credits} ¢`;
  $('#vignette').style.opacity = String(Math.max(sim.hurtFlash * 0.8, hp / S.maxHp < 0.3 ? 0.35 + 0.15 * Math.sin(performance.now() / 180) : 0));
  const setSkill = (id, key, cd, max, usable, label) => {
    const el = $(`#sk-${id}`);
    el.querySelector('.cd').style.height = `${max ? Math.min(1, cd / max) * 100 : 0}%`;
    el.classList.toggle('dim', !usable);
    if (label !== undefined) el.querySelector('.n').textContent = label;
  };
  setSkill('attack', 'LMB', sim.cd.attack, S.attackTime, true);
  setSkill('pulse', 'RMB', sim.cd.pulse, SKILLS.pulse.cd, hero.en >= SKILLS.pulse.cost);
  setSkill('nova', '1', sim.cd.nova, SKILLS.nova.cd, hero.en >= SKILLS.nova.cost);
  setSkill('dash', '2', sim.cd.dash, SKILLS.dash.cd, hero.en >= SKILLS.dash.cost);
  setSkill('stim', 'Q', sim.cd.stim, SKILLS.stim.cd, hero.stims > 0, `×${hero.stims}`);
  // boss bar
  const b = sim.boss;
  const bb = $('#bossbar');
  if (b && !b.dying && b.state !== 'idle') {
    bb.classList.remove('hidden');
    bb.querySelector('.name').textContent = b.name;
    bb.querySelector('.fill').style.width = `${(100 * Math.max(0, b.hp)) / b.maxHp}%`;
  } else bb.classList.add('hidden');
  void extra;
}

// ---------------------------------------------------------------- inventory / vendor
function tooltip(it, cmp) {
  const R = RARITY[it.rarity];
  let h = `<div class="tt-name" style="color:${R.color}">${esc(it.name)}</div><div class="tt-sub">${R.name} ${it.slot} · item level ${it.ilvl + 1}</div>`;
  h += itemLines(it).map((l) => `<div>${esc(l)}</div>`).join('');
  h += `<div class="tt-val">worth ${it.value} ¢</div>`;
  if (cmp && cmp !== it) {
    h += `<div class="tt-cmp">equipped: <span style="color:${RARITY[cmp.rarity].color}">${esc(cmp.name)}</span></div>`;
    h += itemLines(cmp).map((l) => `<div class="tt-old">${esc(l)}</div>`).join('');
  }
  return h;
}
function cell(it, cls) {
  const d = document.createElement('div');
  d.className = 'cell ' + (cls || '');
  if (it) {
    d.style.borderColor = RARITY[it.rarity].color;
    d.innerHTML = `<span class="ic ${it.slot}"></span><span class="lbl" style="color:${RARITY[it.rarity].color}">${esc(it.kind)}</span>`;
  }
  return d;
}
function bindTip(el, it, cmp) {
  const tip = $('#tip');
  el.addEventListener('mouseenter', () => {
    if (touch) return; tip.innerHTML = tooltip(it, cmp); tip.classList.remove('hidden'); });
  el.addEventListener('mousemove', (e) => {
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(innerWidth - r.width - 8, e.clientX + 16)}px`;
    tip.style.top = `${Math.min(innerHeight - r.height - 8, e.clientY + 12)}px`;
  });
  el.addEventListener('mouseleave', () => tip.classList.add('hidden'));
}
function statsText(hero) {
  const S = heroStats(hero);
  return [
    `level ${hero.lvl} · ${hero.xp} / ${xpToNext(hero.lvl)} xp`,
    `integrity ${Math.round(S.maxHp)} · energy ${Math.round(S.maxEn)}`,
    `damage ${Math.round(S.dmg[0])}–${Math.round(S.dmg[1])} · ${(1 / S.attackTime).toFixed(2)} swings/s`,
    `crit ${S.crit}% · armour ${S.armor} · regen ${S.regen.toFixed(1)}/s`,
    S.leech ? `leech ${S.leech}%` : '', S.move ? `move +${S.move}%` : '', S.tech ? `tech +${S.tech}%` : '',
  ].filter(Boolean).join('\n');
}

// mode: 'inv' (click equips, shift-click drops) or 'vendor' (click sells)
export function renderInventory(root, hero, mode, on) {
  root.innerHTML = '';
  $('#tip').classList.add('hidden');
  const eq = document.createElement('div'); eq.className = 'equip';
  for (const slot of SLOTS) {
    const it = hero.eq[slot];
    const c = cell(it, 'eq');
    c.dataset.slot = slot;
    if (!it) c.innerHTML = `<span class="empty">${slot}</span>`;
    else {
      wire(c, it, null, () => on.unequip(slot), [{ label: 'Unequip', fn: () => on.unequip(slot) }]);
    }
    eq.appendChild(c);
  }
  root.appendChild(eq);
  const st = document.createElement('pre'); st.className = 'stats'; st.textContent = statsText(hero);
  root.appendChild(st);
  const grid = document.createElement('div'); grid.className = 'grid';
  for (let i = 0; i < INV_SIZE; i++) {
    const it = hero.inv[i];
    const c = cell(it);
    if (it) {
      wire(c, it, hero.eq[it.slot], (e) => (mode === 'vendor' ? on.sell(i) : e.shiftKey ? on.drop(i) : on.equip(i)),
        mode === 'vendor' ? [{ label: `Sell · ${it.value} ¢`, fn: () => on.sell(i) }, { label: 'Equip', fn: () => on.equip(i) }]
          : [{ label: 'Equip', fn: () => on.equip(i) }, { label: 'Drop', fn: () => on.drop(i) }]);
      c.oncontextmenu = (e) => { e.preventDefault(); if (mode === 'vendor') on.sell(i); else on.drop(i); };
    }
    grid.appendChild(c);
  }
  root.appendChild(grid);
}
export function renderVendor(root, stock, hero, on) {
  root.innerHTML = '';
  const grid = document.createElement('div'); grid.className = 'grid stock';
  stock.forEach((it, i) => {
    const c = cell(it);
    const price = it.value * 4;
    c.insertAdjacentHTML('beforeend', `<span class="price ${hero.credits < price ? 'poor' : ''}">${price} ¢</span>`);
    wire(c, it, hero.eq[it.slot], () => on.buy(i, price), [{ label: `Buy · ${price} ¢`, fn: () => on.buy(i, price) }]);
    grid.appendChild(c);
  });
  root.appendChild(grid);
}
export function vendorStock(seed, depth) {
  const out = [];
  for (let i = 0; i < 8; i++) out.push(makeItem(seed * 31 + i * 7919, Math.max(0, depth - 1 + (i % 3)), { luck: 0.6 + (i % 4) * 0.3 }));
  return out;
}
