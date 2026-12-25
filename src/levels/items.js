// Loot for SHAPE//DESCENT: eight gear slots, four rarities, rolled affixes, and the
// stat pipeline that turns class + level + gear + skill tree into the hero's numbers.
//
// An item is plain JSON (it lives in the save):
//   { id, slot, kind, look, rarity, ilvl, name, value,
//     wt?, dmg?: [lo, hi], speed?, range?   (weapons)
//     armor?, block?,                         (armor pieces, shields)
//     imp: {stat: v},                         (implicit: comes with the base)
//     stats: {affix: v} }                     (rolled affixes)

import { mulberry } from './layout.js';
import { CLASSES, NODES, heroClass } from './classes.js';

export const SLOTS = ['head', 'body', 'arms', 'legs', 'weapon', 'offhand', 'neural', 'chassis'];
export const SLOT_NAMES = { head: 'Head', body: 'Body', arms: 'Arms', legs: 'Legs', weapon: 'Weapon', offhand: 'Off-hand', neural: 'Neural implant', chassis: 'Chassis implant' };
// drop weights per slot
const SLOT_W = { head: 1, body: 1, arms: 1, legs: 1, weapon: 1.4, offhand: 0.8, neural: 0.9, chassis: 0.9 };
export const RARITY = [
  { id: 'common', name: 'Common', color: '#b8c4d0', affixes: [0, 0], mult: 1.0 },
  { id: 'tuned', name: 'Tuned', color: '#4aa8ff', affixes: [1, 2], mult: 1.12 },
  { id: 'prototype', name: 'Prototype', color: '#ffd02a', affixes: [3, 3], mult: 1.25 },
  { id: 'relic', name: 'Relic', color: '#ff7a1a', affixes: [4, 4], mult: 1.45 },
];
export const WEAPON_TYPES = { blade: 'blade', blunt: 'blunt', gun: 'gun', deck: 'cyberdeck' };

// bases. look = model variant the shader draws on the player (per slot); imp = implicit stats
export const KINDS = {
  weapon: [
    { kind: 'Mono-katana', wt: 'blade', look: 1, dmg: [7, 12], speed: 1.1 },
    { kind: 'Vibro-machete', wt: 'blade', look: 2, dmg: [8, 13], speed: 1.0 },
    { kind: 'Shock baton', wt: 'blunt', look: 3, dmg: [6, 10], speed: 1.25 },
    { kind: 'Thermal axe', wt: 'blade', look: 4, dmg: [11, 17], speed: 0.8 },
    { kind: 'Chain-blade', wt: 'blade', look: 5, dmg: [9, 14], speed: 0.95 },
    { kind: 'Heavy pistol', wt: 'gun', look: 6, dmg: [6, 10], speed: 1.0, range: 10 },
    { kind: 'Smart SMG', wt: 'gun', look: 7, dmg: [3, 6], speed: 1.7, range: 9 },
    { kind: 'Rail rifle', wt: 'gun', look: 8, dmg: [13, 21], speed: 0.6, range: 13 },
    { kind: 'Cyberdeck', wt: 'deck', look: 9, dmg: [5, 9], speed: 1.0, range: 8, imp: { tech: 8 } },
    { kind: 'Data lash', wt: 'deck', look: 10, dmg: [4, 8], speed: 1.25, range: 7, imp: { tech: 5 } },
  ],
  offhand: [
    { kind: 'Ballistic shield', look: 1, armor: 8, block: 12 },
    { kind: 'Riot buckler', look: 2, armor: 4, block: 18 },
    { kind: 'Smart-link', look: 3, imp: { crit: 4 } },
    { kind: 'Capacitor bank', look: 4, imp: { maxEn: 15 } },
    { kind: 'Ammo rig', look: 5, imp: { haste: 6 } },
    { kind: 'Holo-emitter', look: 6, imp: { tech: 10 } },
  ],
  head: [
    { kind: 'Optic visor', look: 1, armor: 2, imp: { crit: 2 } },
    { kind: 'Tactical helm', look: 2, armor: 6 },
    { kind: 'Rebreather mask', look: 3, armor: 3, imp: { regen: 0.4 } },
    { kind: 'Neural crown', look: 4, armor: 1, imp: { tech: 6 } },
    { kind: 'Hood & shades', look: 5, armor: 2, imp: { dodge: 2 } },
  ],
  body: [
    { kind: 'Mesh jacket', look: 1, armor: 6, imp: { move: 3 } },
    { kind: 'Kevlar coat', look: 2, armor: 9 },
    { kind: 'Ceramic vest', look: 3, armor: 12 },
    { kind: 'Reactive plate', look: 4, armor: 16, imp: { move: -4 } },
    { kind: 'Stealth suit', look: 5, armor: 6, imp: { dodge: 3 } },
  ],
  arms: [
    { kind: 'Grip gloves', look: 1, armor: 2, imp: { haste: 3 } },
    { kind: 'Hydraulic gauntlets', look: 2, armor: 5, imp: { dmg: 4 } },
    { kind: 'Arc wraps', look: 3, armor: 2, imp: { tech: 5 } },
    { kind: 'Kevlar sleeves', look: 4, armor: 5 },
  ],
  legs: [
    { kind: 'Cargo pants', look: 1, armor: 3, imp: { move: 3 } },
    { kind: 'Runner greaves', look: 2, armor: 4, imp: { move: 6 } },
    { kind: 'Servo legs', look: 3, armor: 8 },
    { kind: 'Plated boots', look: 4, armor: 6, imp: { dodge: 1 } },
  ],
  neural: [
    { kind: 'Reflex chip', look: 1, imp: { haste: 4 } },
    { kind: 'Cortex booster', look: 2, imp: { tech: 8 } },
    { kind: 'Optic array', look: 3, imp: { crit: 3 } },
    { kind: 'Threat analyzer', look: 4, imp: { dodge: 3 } },
    { kind: 'Pain editor', look: 5, imp: { maxHp: 12 } },
  ],
  chassis: [
    { kind: 'Synth heart', look: 1, imp: { maxHp: 15 } },
    { kind: 'Subdermal weave', look: 2, imp: { armor: 6 } },
    { kind: 'Bone lacing', look: 3, imp: { maxHp: 8, armor: 3 } },
    { kind: 'Nano-pump', look: 4, imp: { regen: 0.6 } },
    { kind: 'Battery spine', look: 5, imp: { maxEn: 12 } },
  ],
};
const KIND_BY_NAME = {};
for (const [slot, list] of Object.entries(KINDS)) for (const b of list) KIND_BY_NAME[b.kind] = Object.assign(b, { slot });

// affix: label, roll(ilvl, R) -> value, prefix word, slots that may roll it
const ARMOR = ['head', 'body', 'arms', 'legs'];
export const AFFIXES = {
  dmg:     { roll: (l, R) => Math.round(6 + R() * (8 + l * 1.2)), word: 'Brutal', slots: ['weapon', 'arms', 'neural'] },
  crit:    { roll: (l, R) => Math.round(3 + R() * (4 + l * 0.25)), word: 'Keen', slots: ['weapon', 'head', 'neural', 'offhand'] },
  critDmg: { roll: (l, R) => Math.round(12 + R() * (14 + l)), word: 'Savage', slots: ['weapon', 'head', 'neural'] },
  haste:   { roll: (l, R) => Math.round(5 + R() * (6 + l * 0.3)), word: 'Overclocked', slots: ['weapon', 'arms', 'neural', 'offhand'] },
  leech:   { roll: (l, R) => Math.round(2 + R() * 3), word: 'Vampiric', slots: ['weapon', 'arms'] },
  maxHp:   { roll: (l, R) => Math.round(10 + R() * (10 + l * 4)), word: 'Reinforced', slots: ['body', 'legs', 'head', 'chassis', 'offhand'] },
  armor:   { roll: (l, R) => Math.round(3 + R() * (3 + l * 1.5)), word: 'Hardened', slots: [...ARMOR, 'offhand', 'chassis'] },
  regen:   { roll: (l, R) => +(0.5 + R() * (0.8 + l * 0.12)).toFixed(1), word: 'Self-healing', slots: ['body', 'chassis', 'head'] },
  maxEn:   { roll: (l, R) => Math.round(8 + R() * (8 + l)), word: 'Capacitive', slots: ['neural', 'chassis', 'offhand', 'head'] },
  enRegen: { roll: (l, R) => +(1 + R() * (1.5 + l * 0.1)).toFixed(1), word: 'Charged', slots: ['neural', 'chassis'] },
  move:    { roll: (l, R) => Math.round(4 + R() * 6), word: 'Featherweight', slots: ['legs', 'body'] },
  dodge:   { roll: (l, R) => Math.round(2 + R() * 4), word: 'Elusive', slots: ['legs', 'body', 'head'] },
  tech:    { roll: (l, R) => Math.round(8 + R() * (10 + l)), word: 'Overcharged', slots: ['neural', 'weapon', 'head', 'offhand', 'arms'] },
  cdr:     { roll: (l, R) => Math.round(3 + R() * 5), word: 'Rapid', slots: ['neural', 'head', 'arms'] },
  thorns:  { roll: (l, R) => Math.round(3 + R() * (4 + l * 0.8)), word: 'Barbed', slots: ['body', 'offhand', 'chassis', 'arms'] },
  find:    { roll: (l, R) => Math.round(8 + R() * 14), word: 'Lucky', slots: ['head', 'neural', 'legs'] },
};

// every stat the sheet knows: label, section, display format, optional cap
//   fmt: 'int' | 'dec' | 'pct' | 'm'
export const STATS = {
  maxHp:   { label: 'Integrity', sec: 'Defense', fmt: 'int' },
  armor:   { label: 'Armor', sec: 'Defense', fmt: 'int' },
  dodge:   { label: 'Dodge chance', sec: 'Defense', fmt: 'pct', cap: 40, text: (v) => `+${v}% dodge chance` },
  block:   { label: 'Block chance', sec: 'Defense', fmt: 'pct', cap: 50, text: (v) => `${v}% chance to block half a hit` },
  regen:   { label: 'Integrity regen', sec: 'Defense', fmt: 'dec', unit: '/s', text: (v) => `+${v} integrity / s` },
  thorns:  { label: 'Thorns', sec: 'Defense', fmt: 'int', text: (v) => `melee attackers take ${v} damage` },
  dmg:     { label: 'Damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% damage` },
  meleeDmg:{ label: 'Melee damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% melee damage` },
  gunDmg:  { label: 'Gun damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% gun damage` },
  crit:    { label: 'Critical chance', sec: 'Offense', fmt: 'pct', cap: 75, text: (v) => `+${v}% critical chance` },
  critDmg: { label: 'Critical damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% critical damage` },
  haste:   { label: 'Attack speed', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% attack speed` },
  tech:    { label: 'Skill damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% skill damage` },
  leech:   { label: 'Leech', sec: 'Offense', fmt: 'pct', text: (v) => `${v}% of damage heals you` },
  range:   { label: 'Attack range', sec: 'Offense', fmt: 'm', text: (v) => `+${v} m range` },
  maxEn:   { label: 'Energy', sec: 'Utility', fmt: 'int' },
  enRegen: { label: 'Energy regen', sec: 'Utility', fmt: 'dec', unit: '/s', text: (v) => `+${v} energy / s` },
  cdr:     { label: 'Cooldown reduction', sec: 'Utility', fmt: 'pct', cap: 40, text: (v) => `+${v}% cooldown reduction` },
  move:    { label: 'Move speed', sec: 'Utility', fmt: 'pct', text: (v) => `${v > 0 ? '+' : ''}${v}% move speed` },
  find:    { label: 'Loot find', sec: 'Utility', fmt: 'pct', text: (v) => `+${v}% rarer loot` },
};
STATS.maxHp.text = (v) => `+${v} max integrity`;
STATS.armor.text = (v) => `+${v} armor`;
STATS.maxEn.text = (v) => `+${v} max energy`;
export const statText = (k, v) => (STATS[k] && STATS[k].text ? STATS[k].text(v) : `${k} ${v}`);

const RELIC_A = ['Saint', 'Widow', 'Ghost', 'Static', 'Halo', 'Ash', 'Neon', 'Null', 'Velvet', 'Rust', 'Cobalt', 'Echo'];
const RELIC_B = ['Requiem', 'Litany', 'Kiss', 'Verdict', 'Lullaby', 'Psalm', 'Signal', 'Debt', 'Promise', 'Static', 'Sermon', 'Hymn'];

let uid = Date.now() % 1e6;

// rarity weights shift with depth and with magic find (elites / bosses / caches, loot find)
export function rollRarity(R, depth, luck = 0) {
  const x = R() * (1 - Math.min(0.6, luck * 0.15 + depth * 0.004));
  if (x < 0.012 + luck * 0.02) return 3;
  if (x < 0.09 + luck * 0.06) return 2;
  if (x < 0.42 + luck * 0.08) return 1;
  return 0;
}
function pickSlot(R) {
  const tot = SLOTS.reduce((a, s) => a + SLOT_W[s], 0);
  let x = R() * tot;
  for (const s of SLOTS) { x -= SLOT_W[s]; if (x <= 0) return s; }
  return 'weapon';
}
// weapons a class likes (drops lean toward them 60% of the time)
const CLASS_WT = { ronin: ['blade', 'blunt'], netrunner: ['deck'], gunslinger: ['gun'] };

// opts: { slot, rarity, luck, kind (force a base by name), cls (bias weapon drops) }
export function makeItem(seed, ilvl, opts = {}) {
  const R = mulberry(seed >>> 0);
  let base = opts.kind && KIND_BY_NAME[opts.kind];
  const slot = base ? base.slot : opts.slot || pickSlot(R);
  const rarity = opts.rarity !== undefined ? opts.rarity : rollRarity(R, ilvl, opts.luck || 0);
  if (!base) {
    let list = KINDS[slot];
    if (slot === 'weapon' && opts.cls && CLASS_WT[opts.cls] && R() < 0.6) list = list.filter((b) => CLASS_WT[opts.cls].includes(b.wt));
    base = list[Math.floor(R() * list.length)];
  }
  const RA = RARITY[rarity];
  const scale = (1 + ilvl * 0.16) * RA.mult;
  const it = { id: `i${(uid++).toString(36)}`, slot, kind: base.kind, look: base.look, rarity, ilvl, imp: {}, stats: {} };
  if (base.dmg) {
    it.wt = base.wt; it.speed = base.speed;
    it.dmg = [Math.round(base.dmg[0] * scale), Math.round(base.dmg[1] * scale)];
    if (base.range) it.range = base.range;
  }
  if (base.armor) it.armor = Math.round(base.armor * scale);
  if (base.block) it.block = base.block;
  for (const [k, v] of Object.entries(base.imp || {})) {
    const s = v < 0 ? v : v * (1 + ilvl * 0.06);
    it.imp[k] = Number.isInteger(v) ? Math.round(s) : +s.toFixed(1);
  }
  const pool = Object.keys(AFFIXES).filter((k) => AFFIXES[k].slots.includes(slot));
  const n = RA.affixes[0] + Math.floor(R() * (RA.affixes[1] - RA.affixes[0] + 1));
  for (let i = 0; i < n && pool.length; i++) {
    const k = pool.splice(Math.floor(R() * pool.length), 1)[0];
    it.stats[k] = AFFIXES[k].roll(ilvl, R);
  }
  const keys = Object.keys(it.stats);
  if (rarity === 3) it.name = `"${RELIC_A[Math.floor(R() * RELIC_A.length)]} ${RELIC_B[Math.floor(R() * RELIC_B.length)]}" ${base.kind}`;
  else if (rarity >= 1 && keys.length) it.name = `${AFFIXES[keys[0]].word} ${base.kind}`;
  else it.name = base.kind;
  it.value = Math.round((8 + ilvl * 4) * (1 + rarity * rarity * 1.2) * (1 + keys.length * 0.25));
  return it;
}

// tooltip lines: [text, kind] with kind 'base' | 'imp' | 'affix'
export function itemLines(it) {
  const out = [];
  if (it.dmg) out.push([`${it.dmg[0]}–${it.dmg[1]} damage · ${it.speed.toFixed(2)} speed${it.range ? ` · ${it.range} m range` : ' · melee'}`, 'base']);
  if (it.armor) out.push([`${it.armor} armor`, 'base']);
  if (it.block) out.push([`${it.block}% block chance`, 'base']);
  for (const [k, v] of Object.entries(it.imp || {})) out.push([statText(k, v), 'imp']);
  for (const [k, v] of Object.entries(it.stats)) out.push([statText(k, v), 'affix']);
  return out;
}

// ------------------------------------------------------------------ stats
// The pipeline: every source adds flat amounts (`flat`) or percent increases
// (`inc`) to a stat; a stat's value is sum(flat) * (1 + sum(inc) / 100).
// Each contribution is recorded with its source so the sheet can show the math.
const UNARMED = { kind: 'Fists', wt: 'blunt', dmg: [3, 6], speed: 1.1 };
export function heroStats(hero) {
  const C = heroClass(hero);
  const flat = {}, inc = {}, src = {};
  for (const k in STATS) { flat[k] = 0; inc[k] = 0; src[k] = []; }
  const add = (k, v, from, mode = 'flat') => {
    if (!v || !(k in flat)) return;
    if (mode === 'inc') inc[k] += v; else flat[k] += v;
    src[k].push({ from, v, mode });
  };
  // base
  add('maxHp', 90, 'Base'); add('maxEn', 60, 'Base'); add('enRegen', 11, 'Base'); add('regen', 0.6, 'Base');
  add('crit', 5, 'Base'); add('critDmg', 75, 'Base');
  // class
  for (const [k, v] of Object.entries(C.base)) add(k, v, `${C.name} class`);
  // level
  const L = hero.lvl - 1;
  if (L > 0) {
    add('maxHp', L * 14, `Level ${hero.lvl}`); add('maxEn', L * 3, `Level ${hero.lvl}`);
    add('regen', +(L * 0.1).toFixed(1), `Level ${hero.lvl}`); add('dmg', L * 5, `Level ${hero.lvl}`);
  }
  // gear
  for (const slot of SLOTS) {
    const it = hero.eq[slot];
    if (!it) continue;
    if (it.armor) add('armor', it.armor, `${it.name} · base`);
    if (it.block) add('block', it.block, `${it.name} · base`);
    for (const [k, v] of Object.entries(it.imp || {})) add(k, v, `${it.name} · implicit`);
    for (const [k, v] of Object.entries(it.stats)) add(k, v, `${it.name} · affix`);
  }
  // skill tree
  const mods = {}, modSrc = {};
  for (const [id, r] of Object.entries(hero.skills || {})) {
    const n = NODES[id];
    if (!n || !r) continue;
    const from = `${n.name} ${r}/${n.max}`;
    for (const [k, v] of Object.entries(n.stats || {})) add(k, +(v * r).toFixed(2), from);
    for (const [k, v] of Object.entries(n.inc || {})) add(k, +(v * r).toFixed(2), from, 'inc');
    for (const [k, v] of Object.entries(n.mods || {})) {
      mods[k] = (mods[k] || 0) + v * r;
      (modSrc[k] = modSrc[k] || []).push({ from, v: +(v * r).toFixed(2), node: n, r });
    }
  }
  const S = { cls: C.id, mods, modSrc, src, flat, inc };
  for (const k in STATS) {
    let v = flat[k] * (1 + inc[k] / 100);
    if (STATS[k].cap !== undefined) v = Math.min(STATS[k].cap, v);
    S[k] = v;
  }
  // the weapon decides the basic attack
  const w = hero.eq.weapon || UNARMED;
  const wt = w.wt || 'blade';
  const typeInc = wt === 'gun' ? S.gunDmg : wt === 'blade' || wt === 'blunt' ? S.meleeDmg : 0;
  const totalInc = S.dmg + typeInc + (wt === 'deck' ? S.tech : 0);
  S.weapon = { kind: w.kind || w.name, name: w.name || w.kind, wt, base: w.dmg.slice(), speed: w.speed, ranged: wt === 'gun' || wt === 'deck' };
  S.dmgInc = totalInc;
  S.dmgRange = [w.dmg[0] * (1 + totalInc / 100), w.dmg[1] * (1 + totalInc / 100)];
  S.attackTime = 0.5 / (w.speed * (1 + S.haste / 100));
  S.reach = S.weapon.ranged ? (w.range || 9) + S.range : 2.2 * (1 + (mods['atk.arc'] || 0) / 100);
  return S;
}
// damage reduction from armor at a given depth (same formula as Sim.hurtPlayer)
export const armorReduction = (armor, depth) => armor / (armor + 45 + depth * 9);

// ------------------------------------------------------------------ hero
const STARTER = (kind, i) => makeItem(11 + i, 0, { kind, rarity: 0 });
export function newHero(cls = 'ronin') {
  const C = CLASSES[cls] || CLASSES.ronin;
  const eq = {};
  for (const s of SLOTS) eq[s] = null;
  Object.entries(C.start).forEach(([slot, kind], i) => { eq[slot] = STARTER(kind, i); });
  return { cls: C.id, lvl: 1, xp: 0, credits: 40, stims: 3, hp: null, inv: [], eq, skills: {} };
}
// bring a save from before classes / eight slots up to date
export function migrateHero(h) {
  if (!h) return h;
  const fixItem = (it) => {
    if (!it) return it;
    if (it.slot === 'armor') it.slot = 'body';
    if (it.kind === 'Threat analyser') { it.kind = 'Threat analyzer'; it.name = it.name.replace('analyser', 'analyzer'); }
    if (it.slot === 'implant') it.slot = it.kind === 'Synth heart' ? 'chassis' : 'neural';
    const b = KIND_BY_NAME[it.kind];
    if (b) { it.look = b.look; if (b.wt) { it.wt = b.wt; if (b.range && !it.range) it.range = b.range; } }
    if (!it.imp) it.imp = {};
    if (it.stats) {
      if ('speed' in it.stats) { it.stats.move = it.stats.speed; delete it.stats.speed; }
      if ('hp' in it.stats) { it.stats.maxHp = it.stats.hp; delete it.stats.hp; }
      if ('en' in it.stats) { it.stats.maxEn = it.stats.en; delete it.stats.en; }
    }
    return it;
  };
  if (!h.cls) h.cls = 'ronin';
  if (!h.skills) h.skills = {};
  const old = h.eq || {};
  const eq = {};
  for (const s of SLOTS) eq[s] = null;
  for (const it of Object.values(old)) { if (it) { fixItem(it); if (!eq[it.slot]) eq[it.slot] = it; else h.inv.push(it); } }
  h.eq = eq;
  h.inv = (h.inv || []).map(fixItem);
  return h;
}
export const xpToNext = (lvl) => Math.round(70 * Math.pow(lvl, 1.55));
export const INV_SIZE = 30;
