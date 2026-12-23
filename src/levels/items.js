// Loot for SHAPE//DESCENT: three gear slots, four rarities, rolled affixes.
//
// An item is plain JSON (it lives in the save):
//   { id, slot, kind, rarity, ilvl, name, dmg?: [lo, hi], armor?, stats: {affix: value}, value }

import { mulberry } from './layout.js';

export const SLOTS = ['weapon', 'armor', 'implant'];
export const RARITY = [
  { id: 'common', name: 'Common', color: '#b8c4d0', affixes: [0, 0], mult: 1.0 },
  { id: 'tuned', name: 'Tuned', color: '#4aa8ff', affixes: [1, 2], mult: 1.12 },
  { id: 'prototype', name: 'Prototype', color: '#ffd02a', affixes: [3, 3], mult: 1.25 },
  { id: 'relic', name: 'Relic', color: '#ff7a1a', affixes: [4, 4], mult: 1.45 },
];

const KINDS = {
  weapon: [
    { kind: 'Mono-katana', dmg: [7, 12], speed: 1.1 },
    { kind: 'Vibro-machete', dmg: [8, 13], speed: 1.0 },
    { kind: 'Shock baton', dmg: [6, 10], speed: 1.25 },
    { kind: 'Thermal axe', dmg: [11, 17], speed: 0.8 },
    { kind: 'Chain-blade', dmg: [9, 14], speed: 0.95 },
  ],
  armor: [
    { kind: 'Mesh jacket', armor: 6 },
    { kind: 'Kevlar coat', armor: 9 },
    { kind: 'Ceramic vest', armor: 12 },
    { kind: 'Reactive plate', armor: 15 },
  ],
  implant: [
    { kind: 'Reflex chip' }, { kind: 'Cortex booster' }, { kind: 'Synth heart' }, { kind: 'Optic array' },
  ],
};

// affix: label, roll(ilvl, R) -> value, prefix name, which slots may roll it
export const AFFIXES = {
  dmg:   { label: (v) => `+${v}% damage`, roll: (l, R) => Math.round(6 + R() * (8 + l * 1.2)), word: 'Brutal', slots: ['weapon', 'implant'] },
  crit:  { label: (v) => `+${v}% critical chance`, roll: (l, R) => Math.round(3 + R() * (4 + l * 0.25)), word: 'Keen', slots: ['weapon', 'implant'] },
  haste: { label: (v) => `+${v}% attack speed`, roll: (l, R) => Math.round(5 + R() * (6 + l * 0.3)), word: 'Overclocked', slots: ['weapon', 'implant'] },
  leech: { label: (v) => `${v}% of damage heals you`, roll: (l, R) => Math.round(2 + R() * 3), word: 'Vampiric', slots: ['weapon'] },
  hp:    { label: (v) => `+${v} max integrity`, roll: (l, R) => Math.round(10 + R() * (10 + l * 4)), word: 'Reinforced', slots: ['armor', 'implant'] },
  armor: { label: (v) => `+${v} armour`, roll: (l, R) => Math.round(3 + R() * (3 + l * 1.5)), word: 'Hardened', slots: ['armor'] },
  regen: { label: (v) => `+${v} integrity / s`, roll: (l, R) => +(0.5 + R() * (0.8 + l * 0.12)).toFixed(1), word: 'Self-healing', slots: ['armor', 'implant'] },
  en:    { label: (v) => `+${v} max energy`, roll: (l, R) => Math.round(8 + R() * (8 + l)), word: 'Capacitive', slots: ['implant', 'armor'] },
  speed: { label: (v) => `+${v}% move speed`, roll: (l, R) => Math.round(4 + R() * 6), word: 'Featherweight', slots: ['armor', 'implant'] },
  tech:  { label: (v) => `+${v}% pulse & nova damage`, roll: (l, R) => Math.round(8 + R() * (10 + l)), word: 'Overcharged', slots: ['implant', 'weapon'] },
};

const RELIC_A = ['Saint', 'Widow', 'Ghost', 'Static', 'Halo', 'Ash', 'Neon', 'Null', 'Velvet', 'Rust', 'Cobalt', 'Echo'];
const RELIC_B = ['Requiem', 'Litany', 'Kiss', 'Verdict', 'Lullaby', 'Psalm', 'Signal', 'Debt', 'Promise', 'Static', 'Sermon', 'Hymn'];

let uid = Date.now() % 1e6;

// rarity weights shift with depth and with magic find (elites / bosses / caches)
export function rollRarity(R, depth, luck = 0) {
  const x = R() * (1 - Math.min(0.6, luck * 0.15 + depth * 0.004));
  if (x < 0.012 + luck * 0.02) return 3;
  if (x < 0.09 + luck * 0.06) return 2;
  if (x < 0.42 + luck * 0.08) return 1;
  return 0;
}

export function makeItem(seed, ilvl, opts = {}) {
  const R = mulberry(seed >>> 0);
  const slot = opts.slot || SLOTS[Math.floor(R() * 3)];
  const rarity = opts.rarity !== undefined ? opts.rarity : rollRarity(R, ilvl, opts.luck || 0);
  const base = KINDS[slot][Math.floor(R() * KINDS[slot].length)];
  const RA = RARITY[rarity];
  const scale = (1 + ilvl * 0.16) * RA.mult;
  const it = { id: `i${(uid++).toString(36)}`, slot, kind: base.kind, rarity, ilvl, stats: {} };
  if (base.dmg) { it.dmg = [Math.round(base.dmg[0] * scale), Math.round(base.dmg[1] * scale)]; it.speed = base.speed; }
  if (base.armor) it.armor = Math.round(base.armor * scale);
  const pool = Object.keys(AFFIXES).filter((k) => AFFIXES[k].slots.includes(slot));
  const n = RA.affixes[0] + Math.floor(R() * (RA.affixes[1] - RA.affixes[0] + 1));
  for (let i = 0; i < n && pool.length; i++) {
    const k = pool.splice(Math.floor(R() * pool.length), 1)[0];
    it.stats[k] = AFFIXES[k].roll(ilvl, R);
  }
  if (slot === 'implant' && !n) it.stats.hp = AFFIXES.hp.roll(ilvl, R); // a plain implant still does something
  const keys = Object.keys(it.stats);
  if (rarity === 3) it.name = `"${RELIC_A[Math.floor(R() * RELIC_A.length)]} ${RELIC_B[Math.floor(R() * RELIC_B.length)]}" ${base.kind}`;
  else if (rarity >= 1 && keys.length) it.name = `${AFFIXES[keys[0]].word} ${base.kind}`;
  else it.name = base.kind;
  it.value = Math.round((8 + ilvl * 4) * (1 + rarity * rarity * 1.2) * (1 + keys.length * 0.25));
  return it;
}

export function itemLines(it) {
  const out = [];
  if (it.dmg) out.push(`${it.dmg[0]}–${it.dmg[1]} damage · ${it.speed.toFixed(2)} speed`);
  if (it.armor) out.push(`${it.armor} armour`);
  for (const [k, v] of Object.entries(it.stats)) out.push(AFFIXES[k].label(v));
  return out;
}

// the hero's derived numbers from level + equipped gear
export function heroStats(hero) {
  const s = { maxHp: 90 + (hero.lvl - 1) * 14, maxEn: 60 + (hero.lvl - 1) * 3, armor: 0, dmg: [4, 7], speed: 1.0,
    dmgPct: 0, crit: 5, haste: 0, leech: 0, regen: 0.6 + hero.lvl * 0.1, move: 0, tech: 0 };
  for (const slot of SLOTS) {
    const it = hero.eq[slot];
    if (!it) continue;
    if (it.dmg) { s.dmg = it.dmg.slice(); s.speed = it.speed; }
    if (it.armor) s.armor += it.armor;
    const t = it.stats;
    s.dmgPct += t.dmg || 0; s.crit += t.crit || 0; s.haste += t.haste || 0; s.leech += t.leech || 0;
    s.maxHp += t.hp || 0; s.armor += t.armor || 0; s.regen += t.regen || 0; s.maxEn += t.en || 0;
    s.move += t.speed || 0; s.tech += t.tech || 0;
  }
  const lv = 1 + (hero.lvl - 1) * 0.05;
  s.dmg = [s.dmg[0] * lv * (1 + s.dmgPct / 100), s.dmg[1] * lv * (1 + s.dmgPct / 100)];
  s.attackTime = 0.5 / (s.speed * (1 + s.haste / 100));
  return s;
}

export function newHero() {
  return {
    lvl: 1, xp: 0, credits: 40, stims: 3, hp: null, inv: [],
    eq: { weapon: makeItem(11, 0, { slot: 'weapon', rarity: 0 }), armor: makeItem(12, 0, { slot: 'armor', rarity: 0 }), implant: null },
  };
}
export const xpToNext = (lvl) => Math.round(70 * Math.pow(lvl, 1.55));
export const INV_SIZE = 24;
