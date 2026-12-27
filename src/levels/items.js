// Loot for SHAPE//DESCENT: eight gear slots, four rarities, wide numeric & affix variance,
// and the stat pipeline that turns class + level + gear + skill tree into the hero's numbers.
import { buildLootVisual } from '../sdf/loot_sdf.js';
//
// An item is plain JSON (it lives in the save):
//   { id, slot, kind, look, rarity, ilvl, name, value, qual?,
//     wt?, dmg?: [lo, hi], speed?, range?   (weapons)
//     armor?, block?,                         (armor pieces, shields)
//     imp: {stat: v},                         (implicit: comes with the base)
//     stats: {affix: v} }                     (rolled affixes)

import { mulberry } from './layout.js';
import { CLASSES, NODES, heroClass } from './classes.js';

export const SLOTS = ['head', 'body', 'arms', 'legs', 'weapon', 'offhand', 'neural', 'chassis'];
export const SLOT_NAMES = { head: 'Head', body: 'Body', arms: 'Arms', legs: 'Legs', weapon: 'Weapon', offhand: 'Off-hand', neural: 'Neural implant', chassis: 'Chassis implant' };
const SLOT_W = { head: 1, body: 1, arms: 1, legs: 1, weapon: 1.45, offhand: 0.85, neural: 0.9, chassis: 0.9 };

export const RARITY = [
  { id: 'common', name: 'Common', color: '#b8c4d0', affixes: [0, 1], mult: 0.94 },
  { id: 'tuned', name: 'Tuned', color: '#4aa8ff', affixes: [1, 2], mult: 1.08 },
  { id: 'prototype', name: 'Prototype', color: '#ffd02a', affixes: [2, 3], mult: 1.24 },
  { id: 'relic', name: 'Relic', color: '#ff7a1a', affixes: [4, 5], mult: 1.42 },
];
export const WEAPON_TYPES = { blade: 'blade', blunt: 'blunt', gun: 'gun', deck: 'cyberdeck', scan: 'security emitter' };

// bases. look = model variant the shader draws on the player (per slot); imp = implicit stats
export const KINDS = {
  weapon: [
    { kind: 'Mono-katana', wt: 'blade', look: 1, dmg: [7, 12], speed: 1.1 },
    { kind: 'Vibro-machete', wt: 'blade', look: 2, dmg: [8, 13], speed: 1.0 },
    { kind: 'Shock baton', wt: 'blunt', look: 3, dmg: [6, 10], speed: 1.25 },
    { kind: 'Thermal axe', wt: 'blade', look: 4, dmg: [11, 18], speed: 0.78 },
    { kind: 'Chain-blade', wt: 'blade', look: 5, dmg: [9, 15], speed: 0.94 },
    { kind: 'Heavy pistol', wt: 'gun', look: 6, dmg: [6, 10], speed: 1.0, range: 10 },
    { kind: 'Smart SMG', wt: 'gun', look: 7, dmg: [3, 6], speed: 1.65, range: 9 },
    { kind: 'Rail rifle', wt: 'gun', look: 8, dmg: [13, 21], speed: 0.58, range: 13 },
    { kind: 'Street shotgun', wt: 'gun', look: 8, dmg: [3, 5], speed: 0.78, range: 8, pellets: 5, spread: 0.56 },
    { kind: 'Plasma launcher', wt: 'gun', look: 8, dmg: [10, 17], speed: 0.62, range: 10.5, splash: 2.8 },
    { kind: 'Cyberdeck', wt: 'deck', look: 9, dmg: [6, 10], speed: 1.0, range: 8.5, imp: { tech: 6 } },
    { kind: 'Data lash', wt: 'deck', look: 10, dmg: [5, 9], speed: 1.22, range: 7.5, imp: { dotDmg: 8 } },
    { kind: 'Arc-chain deck', wt: 'deck', look: 9, dmg: [5, 9], speed: 0.96, range: 8.5, chains: 2, imp: { tech: 6 } },
    { kind: 'Grav-maul', wt: 'blunt', look: 4, dmg: [11, 17], speed: 0.72, aoe360: 3.1, imp: { armor: 5 } },
    { kind: 'Scan emitter', wt: 'scan', look: 7, dmg: [5, 9], speed: 1.15, range: 10, imp: { healPower: 8 } },
    { kind: 'Firewall baton', wt: 'blunt', look: 3, dmg: [7, 11], speed: 1.1, imp: { shieldMax: 16 } },
    { kind: 'Med-beam carbine', wt: 'scan', look: 8, dmg: [7, 12], speed: 0.92, range: 11.5, imp: { lanPower: 10 } },
    { kind: 'Wideband scanner', wt: 'scan', look: 7, dmg: [4, 7], speed: 0.94, range: 9.5, pellets: 3, spread: 0.60, pierce: 2, imp: { healPower: 8, lanPower: 6 } },
    { kind: 'Pulse array', wt: 'scan', look: 8, dmg: [6, 10], speed: 0.84, range: 9.5, splash: 2.7, wide: 0.5, imp: { shieldMax: 18, healPower: 6 } },
  ],
  offhand: [
    { kind: 'Ballistic shield', look: 1, armor: 8, block: 12 },
    { kind: 'Riot buckler', look: 2, armor: 4, block: 18 },
    { kind: 'Smart-link', look: 3, imp: { crit: 3 } },
    { kind: 'Capacitor bank', look: 4, imp: { maxEn: 14 } },
    { kind: 'Ammo rig', look: 5, imp: { haste: 5 } },
    { kind: 'Holo-emitter', look: 6, imp: { tech: 8 } },
    { kind: 'Patch projector', look: 6, imp: { healPower: 12, shieldMax: 14 } },
    { kind: 'Firewall array', look: 4, imp: { lanPower: 12, armor: 5 } },
  ],
  head: [
    { kind: 'Optic visor', look: 1, armor: 2, imp: { crit: 2 } },
    { kind: 'Tactical helm', look: 2, armor: 6 },
    { kind: 'Rebreather mask', look: 3, armor: 3, imp: { regen: 0.4 } },
    { kind: 'Neural crown', look: 4, armor: 1, imp: { tech: 5, lanPower: 6 } },
    { kind: 'Hood & shades', look: 5, armor: 2, imp: { dodge: 2 } },
  ],
  body: [
    { kind: 'Mesh jacket', look: 1, armor: 5, imp: { move: 3 } },
    { kind: 'Kevlar coat', look: 2, armor: 8 },
    { kind: 'Ceramic vest', look: 3, armor: 11 },
    { kind: 'Reactive plate', look: 4, armor: 16, imp: { move: -4 } },
    { kind: 'Stealth suit', look: 5, armor: 5, imp: { dodge: 3 } },
  ],
  arms: [
    { kind: 'Grip gloves', look: 1, armor: 2, imp: { haste: 3 } },
    { kind: 'Hydraulic gauntlets', look: 2, armor: 5, imp: { dmg: 3 } },
    { kind: 'Arc wraps', look: 3, armor: 2, imp: { tech: 4 } },
    { kind: 'Kevlar sleeves', look: 4, armor: 5 },
  ],
  legs: [
    { kind: 'Cargo pants', look: 1, armor: 3, imp: { move: 2 } },
    { kind: 'Runner greaves', look: 2, armor: 4, imp: { move: 5 } },
    { kind: 'Servo legs', look: 3, armor: 8 },
    { kind: 'Plated boots', look: 4, armor: 6, imp: { dodge: 1 } },
  ],
  neural: [
    { kind: 'Reflex chip', look: 1, imp: { haste: 4 } },
    { kind: 'Cortex booster', look: 2, imp: { tech: 6 } },
    { kind: 'Optic array', look: 3, imp: { crit: 3 } },
    { kind: 'Threat analyzer', look: 4, imp: { dodge: 3 } },
    { kind: 'Pain editor', look: 5, imp: { maxHp: 12 } },
    { kind: 'LAN transceiver', look: 2, imp: { lanPower: 10 } },
  ],
  chassis: [
    { kind: 'Synth heart', look: 1, imp: { maxHp: 14 } },
    { kind: 'Subdermal weave', look: 2, imp: { armor: 6 } },
    { kind: 'Bone lacing', look: 3, imp: { maxHp: 8, armor: 3 } },
    { kind: 'Nano-pump', look: 4, imp: { regen: 0.5 } },
    { kind: 'Battery spine', look: 5, imp: { maxEn: 12 } },
    { kind: 'Aegis capacitor', look: 5, imp: { shieldMax: 20 } },
  ],
};
const KIND_BY_NAME = {};
for (const [slot, list] of Object.entries(KINDS)) for (const b of list) KIND_BY_NAME[b.kind] = Object.assign(b, { slot });

// Skewed roll helper: most rolls land low-to-mid; high rolls feel rare and exciting!
const skewRoll = (R, lo, hi) => lo + Math.pow(R(), 1.45) * (hi - lo);

// 24 distinct affix types with wide numeric variance
const ARMOR = ['head', 'body', 'arms', 'legs'];
export const AFFIXES = {
  dmg:       { roll: (l, R) => Math.round(skewRoll(R, 2, 11 + l * 1.1)), word: 'Brutal', slots: ['weapon', 'arms', 'neural'] },
  meleeDmg:  { roll: (l, R) => Math.round(skewRoll(R, 3, 14 + l * 1.2)), word: 'Razor', slots: ['weapon', 'arms', 'chassis'] },
  gunDmg:    { roll: (l, R) => Math.round(skewRoll(R, 3, 14 + l * 1.2)), word: 'Calibrated', slots: ['weapon', 'arms', 'head'] },
  crit:      { roll: (l, R) => Math.round(skewRoll(R, 1, 6 + l * 0.25)), word: 'Keen', slots: ['weapon', 'head', 'neural', 'offhand'] },
  critDmg:   { roll: (l, R) => Math.round(skewRoll(R, 6, 26 + l * 1.1)), word: 'Savage', slots: ['weapon', 'head', 'neural'] },
  haste:     { roll: (l, R) => Math.round(skewRoll(R, 2, 10 + l * 0.3)), word: 'Overclocked', slots: ['weapon', 'arms', 'neural', 'offhand'] },
  leech:     { roll: (l, R) => +(skewRoll(R, 0.8, 3.8 + l * 0.08)).toFixed(1), word: 'Vampiric', slots: ['weapon', 'arms'] },
  maxHp:     { roll: (l, R) => Math.round(skewRoll(R, 5, 18 + l * 3.8)), word: 'Reinforced', slots: ['body', 'legs', 'head', 'chassis', 'offhand'] },
  armor:     { roll: (l, R) => Math.round(skewRoll(R, 2, 7 + l * 1.4)), word: 'Hardened', slots: [...ARMOR, 'offhand', 'chassis'] },
  shieldMax: { roll: (l, R) => Math.round(skewRoll(R, 8, 26 + l * 3.0)), word: 'Shielded', slots: ['body', 'offhand', 'chassis', 'head'] },
  regen:     { roll: (l, R) => +(skewRoll(R, 0.2, 1.4 + l * 0.1)).toFixed(1), word: 'Self-healing', slots: ['body', 'chassis', 'head'] },
  maxEn:     { roll: (l, R) => Math.round(skewRoll(R, 4, 16 + l * 1.1)), word: 'Capacitive', slots: ['neural', 'chassis', 'offhand', 'head'] },
  enRegen:   { roll: (l, R) => +(skewRoll(R, 0.4, 2.4 + l * 0.1)).toFixed(1), word: 'Charged', slots: ['neural', 'chassis', 'offhand'] },
  move:      { roll: (l, R) => Math.round(skewRoll(R, 2, 9)), word: 'Featherweight', slots: ['legs', 'body'] },
  dodge:     { roll: (l, R) => Math.round(skewRoll(R, 1, 6)), word: 'Elusive', slots: ['legs', 'body', 'head'] },
  tech:      { roll: (l, R) => Math.round(skewRoll(R, 3, 15 + l * 1.0)), word: 'Overcharged', slots: ['neural', 'weapon', 'head', 'offhand', 'arms'] },
  skillArea: { roll: (l, R) => Math.round(skewRoll(R, 4, 16 + l * 0.4)), word: 'Wide-Band', slots: ['neural', 'offhand', 'head', 'weapon'] },
  dotDmg:    { roll: (l, R) => Math.round(skewRoll(R, 5, 22 + l * 1.1)), word: 'Corrosive', slots: ['weapon', 'neural', 'arms'] },
  lanPower:  { roll: (l, R) => Math.round(skewRoll(R, 5, 20 + l * 0.6)), word: 'Broadcast', slots: ['neural', 'offhand', 'head', 'chassis'] },
  healPower: { roll: (l, R) => Math.round(skewRoll(R, 5, 20 + l * 0.6)), word: 'Triage', slots: ['offhand', 'chassis', 'head', 'neural'] },
  armorPen:  { roll: (l, R) => Math.round(skewRoll(R, 3, 14 + l * 0.4)), word: 'Piercing', slots: ['weapon', 'arms', 'neural'] },
  statusDur: { roll: (l, R) => Math.round(skewRoll(R, 5, 18 + l * 0.4)), word: 'Locking', slots: ['neural', 'head', 'offhand'] },
  bossDmg:   { roll: (l, R) => Math.round(skewRoll(R, 5, 18 + l * 0.5)), word: 'Hunter', slots: ['weapon', 'head', 'neural'] },
  cdr:       { roll: (l, R) => Math.round(skewRoll(R, 2, 8)), word: 'Rapid', slots: ['neural', 'head', 'arms'] },
  thorns:    { roll: (l, R) => Math.round(skewRoll(R, 2, 9 + l * 0.9)), word: 'Barbed', slots: ['body', 'offhand', 'chassis', 'arms'] },
  find:      { roll: (l, R) => Math.round(skewRoll(R, 4, 18)), word: 'Lucky', slots: ['head', 'neural', 'legs'] },
};

// Every stat the sheet knows: label, section, display format, optional cap
export const STATS = {
  maxHp:     { label: 'Integrity', sec: 'Defense', fmt: 'int' },
  shieldMax: { label: 'Energy shield', sec: 'Defense', fmt: 'int', text: (v) => `+${v} energy shield` },
  armor:     { label: 'Armor', sec: 'Defense', fmt: 'int' },
  dodge:     { label: 'Dodge chance', sec: 'Defense', fmt: 'pct', cap: 40, text: (v) => `+${v}% dodge chance` },
  block:     { label: 'Block chance', sec: 'Defense', fmt: 'pct', cap: 50, text: (v) => `${v}% chance to block half a hit` },
  regen:     { label: 'Integrity regen', sec: 'Defense', fmt: 'dec', unit: '/s', text: (v) => `+${v} integrity / s` },
  thorns:    { label: 'Thorns', sec: 'Defense', fmt: 'int', text: (v) => `attackers take ${v} damage` },
  dmg:       { label: 'Damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% damage` },
  meleeDmg:  { label: 'Melee damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% melee damage` },
  gunDmg:    { label: 'Gun damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% gun damage` },
  crit:      { label: 'Critical chance', sec: 'Offense', fmt: 'pct', cap: 75, text: (v) => `+${v}% critical chance` },
  critDmg:   { label: 'Critical damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% critical damage` },
  haste:     { label: 'Attack speed', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% attack speed` },
  tech:      { label: 'Skill damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% skill damage` },
  dotDmg:    { label: 'DoT damage', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% DoT damage` },
  armorPen:  { label: 'Armor penetration', sec: 'Offense', fmt: 'pct', cap: 65, text: (v) => `+${v}% armor penetration` },
  bossDmg:   { label: 'Elite / boss dmg', sec: 'Offense', fmt: 'pct', text: (v) => `+${v}% vs leaders & bosses` },
  leech:     { label: 'Leech', sec: 'Offense', fmt: 'pct', text: (v) => `${v}% of damage heals you` },
  range:     { label: 'Attack range', sec: 'Offense', fmt: 'm', text: (v) => `+${v} m range` },
  maxEn:     { label: 'Energy', sec: 'Utility', fmt: 'int' },
  enRegen:   { label: 'Energy regen', sec: 'Utility', fmt: 'dec', unit: '/s', text: (v) => `+${v} energy / s` },
  cdr:       { label: 'Cooldown reduction', sec: 'Utility', fmt: 'pct', cap: 45, text: (v) => `+${v}% cooldown reduction` },
  skillArea: { label: 'AoE radius', sec: 'Utility', fmt: 'pct', cap: 60, text: (v) => `+${v}% AoE radius` },
  statusDur: { label: 'Debuff / CC duration', sec: 'Utility', fmt: 'pct', cap: 80, text: (v) => `+${v}% debuff / CC duration` },
  lanPower:  { label: 'LAN aura potency', sec: 'Utility', fmt: 'pct', text: (v) => `+${v}% LAN aura potency` },
  healPower: { label: 'Heal & shield power', sec: 'Utility', fmt: 'pct', text: (v) => `+${v}% healing & shields` },
  move:      { label: 'Move speed', sec: 'Utility', fmt: 'pct', text: (v) => `${v > 0 ? '+' : ''}${v}% move speed` },
  find:      { label: 'Loot find', sec: 'Utility', fmt: 'pct', text: (v) => `+${v}% rarer loot` },
};
STATS.maxHp.text = (v) => `+${v} max integrity`;
STATS.armor.text = (v) => `+${v} armor`;
STATS.maxEn.text = (v) => `+${v} max energy`;
export const statText = (k, v) => (STATS[k] && STATS[k].text ? STATS[k].text(v) : `${k} ${v}`);

const RELIC_A = ['Saint', 'Widow', 'Ghost', 'Static', 'Halo', 'Ash', 'Neon', 'Null', 'Velvet', 'Rust', 'Cobalt', 'Echo', 'Cipher', 'Proxy'];
const RELIC_B = ['Requiem', 'Litany', 'Kiss', 'Verdict', 'Lullaby', 'Psalm', 'Signal', 'Debt', 'Promise', 'Static', 'Sermon', 'Hymn', 'Firewall', 'Daemon'];

let uid = Date.now() % 1e6;

// Tighter rarity curve: Common dominates baseline drops; Prototype & Relic are genuinely rare!
export function rollRarity(R, depth, luck = 0) {
  const shift = Math.min(0.45, luck * 0.08 + depth * 0.0025);
  const x = R() * (1 - shift);
  if (x < 0.008 + luck * 0.01) return 3;   // Relic (~0.8% base)
  if (x < 0.062 + luck * 0.032) return 2;  // Prototype (~5.4% base)
  if (x < 0.31 + luck * 0.055) return 1;   // Tuned (~25% base)
  return 0;                                // Common (~69% base)
}
function pickSlot(R) {
  const tot = SLOTS.reduce((a, s) => a + SLOT_W[s], 0);
  let x = R() * tot;
  for (const s of SLOTS) { x -= SLOT_W[s]; if (x <= 0) return s; }
  return 'weapon';
}
// Weapons each class prefers (drops lean toward them 58% of the time)
const CLASS_WT = { ronin: ['blade', 'blunt'], netrunner: ['deck'], gunslinger: ['gun'], netsec: ['scan', 'blunt'] };

// opts: { slot, rarity, luck, kind (force a base by name), cls (bias weapon drops), starter }
export function makeItem(seed, ilvl, opts = {}) {
  const R = mulberry(seed >>> 0);
  let base = opts.kind && KIND_BY_NAME[opts.kind];
  const slot = base ? base.slot : opts.slot || pickSlot(R);
  const rarity = opts.rarity !== undefined ? opts.rarity : rollRarity(R, ilvl, opts.luck || 0);
  if (!base) {
    let list = KINDS[slot];
    if (slot === 'weapon' && opts.cls && CLASS_WT[opts.cls] && R() < 0.58) list = list.filter((b) => CLASS_WT[opts.cls].includes(b.wt));
    base = list[Math.floor(R() * list.length)];
  }
  const RA = RARITY[rarity];
  // Wide base quality variance (0.74x..1.26x, skewed slightly low so top rolls feel great!)
  const qual = opts.starter ? 1.0 : +(0.74 + Math.pow(R(), 1.25) * 0.52).toFixed(2);
  const scale = (1 + ilvl * 0.14) * RA.mult * qual;
  const it = { id: `i${(uid++).toString(36)}`, slot, kind: base.kind, look: base.look, rarity, ilvl, qual, vseed: (seed >>> 0) || 1337, imp: {}, stats: {} };
  if (base.dmg) {
    it.wt = base.wt;
    it.speed = opts.starter ? base.speed : +(base.speed * (0.92 + R() * 0.16)).toFixed(2);
    const lo = Math.max(2, Math.round(base.dmg[0] * scale));
    const hi = Math.max(lo + 2, Math.round(base.dmg[1] * scale * (0.94 + R() * 0.14)));
    it.dmg = [lo, hi];
    if (base.range) it.range = base.range;
    for (const k of ['pellets', 'spread', 'splash', 'chains', 'pierce', 'wide', 'aoe360']) {
      if (base[k]) it[k] = base[k];
    }
  }
  if (base.armor) it.armor = Math.max(1, Math.round(base.armor * scale));
  if (base.block) it.block = Math.max(5, Math.round(base.block * (0.85 + R() * 0.3)));
  for (const [k, v] of Object.entries(base.imp || {})) {
    const s = v < 0 ? v : v * (1 + ilvl * 0.05) * (opts.starter ? 1 : 0.8 + R() * 0.4);
    it.imp[k] = Number.isInteger(v) ? Math.max(v < 0 ? v : 1, Math.round(s)) : +s.toFixed(1);
  }
  const pool = Object.keys(AFFIXES).filter((k) => AFFIXES[k].slots.includes(slot));
  // Common items only roll 1 affix ~30% of the time; higher rarities roll progressively more
  const n = opts.starter ? 0
    : rarity === 0 ? (R() < 0.3 ? 1 : 0)
    : RA.affixes[0] + Math.floor(R() * (RA.affixes[1] - RA.affixes[0] + 1));
  for (let i = 0; i < n && pool.length; i++) {
    const k = pool.splice(Math.floor(R() * pool.length), 1)[0];
    it.stats[k] = AFFIXES[k].roll(ilvl, R);
  }
  const keys = Object.keys(it.stats);
  if (rarity === 3) it.name = `"${RELIC_A[Math.floor(R() * RELIC_A.length)]} ${RELIC_B[Math.floor(R() * RELIC_B.length)]}" ${base.kind}`;
  else if (rarity >= 1 && keys.length) it.name = `${AFFIXES[keys[0]].word} ${base.kind}`;
  else if (keys.length) it.name = `${AFFIXES[keys[0]].word} ${base.kind}`;
  else it.name = base.kind;
  it.value = Math.round((8 + ilvl * 4) * (1 + rarity * rarity * 1.25) * (1 + keys.length * 0.25) * qual);
  return it;
}

// tooltip lines: [text, kind] with kind 'base' | 'imp' | 'affix'
export function itemLines(it) {
  const out = [];
  const qTag = it.qual && it.qual !== 1 ? ` · ${Math.round(it.qual * 100)}% roll` : '';
  if (it.dmg) out.push([`${it.dmg[0]}–${it.dmg[1]} damage · ${it.speed.toFixed(2)} speed${it.range ? ` · ${it.range} m range` : ' · melee'}${qTag}`, 'base']);
  if (it.pellets > 1) out.push([it.wt === 'scan' ? `${it.pellets}-beam piercing scan fan` : `${it.pellets}-pellet cone spread`, 'imp']);
  if (it.splash) out.push([`${it.splash.toFixed(1)} m ${it.wt === 'scan' ? 'diagnostic AoE pulse' : 'explosive AoE splash'}`, 'imp']);
  if (it.chains) out.push([`chains to +${it.chains} nearby enemies`, 'imp']);
  if (it.aoe360) out.push([`${it.aoe360.toFixed(1)} m 360° shockwave cleave`, 'imp']);
  if (it.armor) out.push([`${it.armor} armor${!it.dmg ? qTag : ''}`, 'base']);
  if (it.block) out.push([`${it.block}% block chance`, 'base']);
  for (const [k, v] of Object.entries(it.imp || {})) out.push([statText(k, v), 'imp']);
  const vis = buildLootVisual(it);
  if (vis) out.push([`${vis.frameLabel} · ${vis.finishLabel}`, 'imp']);
  for (const [k, v] of Object.entries(it.stats)) out.push([statText(k, v), 'affix']);
  return out;
}

// ------------------------------------------------------------------ stats
const UNARMED = { kind: 'Fists', wt: 'blunt', dmg: [3, 5], speed: 1.05 };
export function heroStats(hero) {
  const C = heroClass(hero);
  const flat = {}, inc = {}, src = {};
  for (const k in STATS) { flat[k] = 0; inc[k] = 0; src[k] = []; }
  const add = (k, v, from, mode = 'flat') => {
    if (!v || !(k in flat)) return;
    if (mode === 'inc') inc[k] += v; else flat[k] += v;
    src[k].push({ from, v, mode });
  };
  // base (balanced sustain + meaningful energy pressure with LAN reservations)
  add('maxHp', 95, 'Base'); add('maxEn', 60, 'Base'); add('enRegen', 6.2, 'Base'); add('regen', 0.5, 'Base');
  add('crit', 5, 'Base'); add('critDmg', 65, 'Base');
  // class
  for (const [k, v] of Object.entries(C.base)) add(k, v, `${C.name} class`);
  // level (trimmed so gear & weapons genuinely drive your power!)
  const L = hero.lvl - 1;
  if (L > 0) {
    add('maxHp', L * 11, `Level ${hero.lvl}`); add('maxEn', L * 2, `Level ${hero.lvl}`);
    add('regen', +(L * 0.06).toFixed(2), `Level ${hero.lvl}`); add('dmg', L * 2, `Level ${hero.lvl}`);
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
  // Weapon drives basic attack AND serves as the damage foundation for ALL skills!
  // (No double-dipping S.tech on decks: tech scales skills cleanly in abilityStats.)
  const w = hero.eq.weapon || UNARMED;
  const wt = w.wt || 'blade';
  const typeInc = wt === 'gun' ? S.gunDmg : (wt === 'blade' || wt === 'blunt') ? S.meleeDmg : 0;
  const totalInc = S.dmg + typeInc;
  S.weapon = {
    kind: w.kind || w.name, name: w.name || w.kind, wt, base: w.dmg.slice(), speed: w.speed,
    ranged: wt === 'gun' || wt === 'deck' || wt === 'scan',
    pellets: w.pellets || 1, spread: w.spread || 0, splash: w.splash || 0,
    chains: w.chains || 0, pierce: w.pierce || 0, wide: w.wide || 0, aoe360: w.aoe360 || 0,
  };
  S.dmgInc = totalInc;
  S.dmgRange = [w.dmg[0] * (1 + totalInc / 100), w.dmg[1] * (1 + totalInc / 100)];
  S.attackTime = 0.52 / (w.speed * (1 + S.haste / 100));
  S.reach = S.weapon.ranged ? (w.range || 9) + S.range : 2.2 * (1 + (mods['atk.arc'] || 0) / 100);
  return S;
}

export const armorReduction = (armor, depth) => armor / (armor + 46 + depth * 9);

// ------------------------------------------------------------------ hero
const STARTER = (kind, i) => makeItem(11 + i, 0, { kind, rarity: 0, starter: true });
export function newHero(cls = 'ronin') {
  const C = CLASSES[cls] || CLASSES.ronin;
  const eq = {};
  for (const s of SLOTS) eq[s] = null;
  Object.entries(C.start).forEach(([slot, kind], i) => { eq[slot] = STARTER(kind, i); });
  return {
    cls: C.id,
    lvl: 1,
    xp: 0,
    credits: 40,
    stims: 3,
    hp: null,
    inv: [],
    eq,
    skills: {},
    loadout: Object.assign({}, C.skills),
  };
}

// Pre-loaded beat-'em-up hero for Gauntlet Arcade mode (no inventory/gear micromanagement)
const ARCADE_KIT = {
  ronin:      { weapon: 'Mono-katana',      offhand: 'Riot buckler',    head: 'Optic visor',   body: 'Mesh jacket',   arms: 'Hydraulic gauntlets', legs: 'Runner greaves', neural: 'Reflex chip',     chassis: 'Synth heart' },
  gunslinger: { weapon: 'Street shotgun',   offhand: 'Ammo rig',        head: 'Optic visor',   body: 'Kevlar coat',   arms: 'Grip gloves',         legs: 'Runner greaves', neural: 'Optic array',     chassis: 'Battery spine' },
  netrunner:  { weapon: 'Arc-chain deck',   offhand: 'Holo-emitter',    head: 'Neural crown',  body: 'Stealth suit',  arms: 'Arc wraps',           legs: 'Runner greaves', neural: 'Cortex booster',  chassis: 'Battery spine' },
  netsec:     { weapon: 'Wideband scanner', offhand: 'Patch projector', head: 'Neural crown',  body: 'Ceramic vest',  arms: 'Arc wraps',           legs: 'Servo legs',     neural: 'LAN transceiver', chassis: 'Aegis capacitor' },
};
export function newArcadeHero(cls = 'ronin') {
  const C = CLASSES[cls] || CLASSES.ronin;
  const kit = ARCADE_KIT[C.id] || ARCADE_KIT.ronin;
  const eq = {};
  for (const s of SLOTS) eq[s] = null;
  Object.entries(kit).forEach(([slot, kind], i) => {
    const it = makeItem(4200 + i * 31 + C.id.charCodeAt(0) * 17, 4, { kind, rarity: slot === 'weapon' ? 2 : 1 });
    // Generous arcade energy regen & speed so skills flow non-stop
    if (slot === 'neural') it.stats.enRegen = Math.max(it.stats.enRegen || 0, 3.2);
    if (slot === 'legs') it.stats.move = Math.max(it.stats.move || 0, 10);
    if (slot === 'weapon') it.stats.haste = Math.max(it.stats.haste || 0, 12);
    eq[slot] = it;
  });
  return {
    cls: C.id,
    lvl: 5,
    xp: 0,
    credits: 0,
    stims: 4,
    hp: null,
    inv: [],
    eq,
    skills: {},
    loadout: Object.assign({}, C.skills),
  };
}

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
  if (!h.cls || !CLASSES[h.cls]) h.cls = 'ronin';
  if (!h.skills) h.skills = {};
  // Prune any retired skill node IDs cleanly (refunds their skill points automatically!)
  for (const k of Object.keys(h.skills)) {
    if (!NODES[k]) delete h.skills[k];
  }
  const C = CLASSES[h.cls];
  if (!h.loadout) h.loadout = Object.assign({}, C.skills);
  for (const sl of ['pulse', 'nova', 'dash', 'lan']) {
    if (!h.loadout[sl]) h.loadout[sl] = C.skills[sl];
  }
  const old = h.eq || {};
  const eq = {};
  for (const s of SLOTS) eq[s] = null;
  for (const it of Object.values(old)) { if (it) { fixItem(it); if (!eq[it.slot]) eq[it.slot] = it; else h.inv.push(it); } }
  h.eq = eq;
  h.inv = (h.inv || []).map(fixItem);
  return h;
}

// Steady, deep progression curve: meaningful leveling well past level 20 without stalling
export const xpToNext = (lvl) => Math.round(105 * Math.pow(lvl, 1.72));
export const INV_SIZE = 30;
