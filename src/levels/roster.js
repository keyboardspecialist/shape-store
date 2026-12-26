// Persistent ARPG character roster for SHAPE//DESCENT.
// Every player (P1-P4) plays a real, named, persistent character with their own
// class, level, XP, 8-slot gear, bag, skill tree, credits, and stims stored in
// localStorage so players can drop in/out across sessions with their real characters.

import { migrateHero } from './items.js';

const ROSTER_KEY = 'shape-descent-roster';

const HANDLES = [
  'KIRA', 'VEX', 'JAX', 'NOVA', 'SORA', 'NYX', 'KAI', 'RIVEN',
  'ZERO', 'ECHO', 'TARO', 'MIRA', 'ZED', 'LYRA', 'CORV', 'SABLE',
  'DANTE', 'YUKI', 'REN', 'VALE', 'ASH', 'KESTREL', 'ORYX', 'CIPHER',
];

export function randomHandle(exclude = []) {
  const used = new Set(exclude.map((s) => String(s || '').toUpperCase()));
  const pool = HANDLES.filter((h) => !used.has(h));
  const list = pool.length ? pool : HANDLES;
  return list[Math.floor(Math.random() * list.length)];
}

export function ensureHeroMeta(hero, fallbackIdx = 0, usedNames = []) {
  if (!hero) return hero;
  if (!hero.id) {
    hero.id = `ch_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}_${fallbackIdx}`;
  }
  if (!hero.name || !String(hero.name).trim()) {
    hero.name = randomHandle(usedNames);
  }
  hero.updatedAt = Date.now();
  return hero;
}

export function loadRoster() {
  try {
    const raw = JSON.parse(localStorage.getItem(ROSTER_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const h of raw) {
      if (!h || typeof h !== 'object') continue;
      const m = migrateHero(JSON.parse(JSON.stringify(h)));
      ensureHeroMeta(m);
      out.push(m);
    }
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out;
  } catch (_) {
    return [];
  }
}

export function saveRoster(list) {
  try {
    localStorage.setItem(ROSTER_KEY, JSON.stringify(list));
  } catch (_) { /* storage blocked */ }
}

export function upsertRosterHeroes(heroes) {
  if (!heroes || !heroes.length) return;
  const roster = loadRoster();
  const byId = new Map(roster.map((h) => [h.id, h]));
  const used = roster.map((h) => h.name);
  for (let i = 0; i < heroes.length; i++) {
    const h = heroes[i];
    if (!h) continue;
    ensureHeroMeta(h, i, used);
    used.push(h.name);
    byId.set(h.id, JSON.parse(JSON.stringify(h)));
  }
  const merged = Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  saveRoster(merged);
}

export function deleteRosterHero(id) {
  const next = loadRoster().filter((h) => h.id !== id);
  saveRoster(next);
  return next;
}
