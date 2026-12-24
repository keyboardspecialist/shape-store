// Classes, abilities and skill trees for SHAPE//DESCENT.
//
// A hero picks one of three archetypes when the game starts. The class sets the
// starting kit, a few base stats, which version of each skill button it gets
// (pulse / nova / dash slots) and three skill trees. One skill point per level.
//
// A tree node can grant, per rank:
//   stats: flat amounts added to a stat        (e.g. crit +2)
//   inc:   percent increases to a stat          (e.g. armor +8%)
//   mods:  ability modifiers read by combat.js  (e.g. 'circuit.chain' +1)
// heroStats() (items.js) folds stats / inc into the sheet with their sources;
// mods are summed into stats.mods and shown per ability on the stat sheet.

export const CLASSES = {
  ronin: {
    id: 'ronin', name: 'Ronin', title: 'Street samurai', color: '#ff2a6d', look: 0,
    blurb: 'Chromed blade-for-hire. Closes the distance, carves through crowds and shrugs off the return fire.',
    base: { maxHp: 25, armor: 8, regen: 0.4 },
    start: { weapon: 'Mono-katana', body: 'Kevlar coat', legs: 'Cargo pants' },
    trees: ['blade', 'chrome', 'kinetics'],
    skills: { pulse: 'wave', nova: 'slam', dash: 'blink' },
  },
  netrunner: {
    id: 'netrunner', name: 'Netrunner', title: 'Combat hacker', color: '#05d9e8', look: 1,
    blurb: 'Fries nervous systems from across the room. Fragile, but nothing gets close while the daemons run.',
    base: { maxEn: 45, enRegen: 4, tech: 15 },
    start: { weapon: 'Cyberdeck', body: 'Mesh jacket', head: 'Neural crown' },
    trees: ['quickhacks', 'daemons', 'ice'],
    skills: { pulse: 'circuit', nova: 'crash', dash: 'ghost' },
  },
  gunslinger: {
    id: 'gunslinger', name: 'Gunslinger', title: 'Corporate solo', color: '#ffd02a', look: 2,
    blurb: 'Ex-security contractor with a heavy pistol and a bag of grenades. Keeps moving, keeps shooting.',
    base: { crit: 4, move: 6, dodge: 3 },
    start: { weapon: 'Heavy pistol', body: 'Ceramic vest', arms: 'Grip gloves' },
    trees: ['marksman', 'demolitions', 'tactics'],
    skills: { pulse: 'scatter', nova: 'frag', dash: 'roll' },
  },
};
export const CLASS_IDS = Object.keys(CLASSES);

// the three skill buttons per class; k = weapon damage multiplier (scaled by skill damage)
export const ABILITIES = {
  // ronin
  wave:    { slot: 'pulse', name: 'Rending Wave', cost: 10, cd: 0.7, k: 1.3, pierce: 3, speed: 15, col: [1, 0.2, 0.45],
             desc: 'A crescent of edge-energy that cuts through a line of enemies.' },
  slam:    { slot: 'nova', name: 'Seismic Slam', cost: 26, cd: 4.5, k: 1.9, radius: 5, stun: 0.6, crater: 1.6, col: [1, 0.45, 0.3],
             desc: 'Drive the blade into the floor: everything nearby is knocked back and stunned. Cracks the ground.' },
  blink:   { slot: 'dash', name: 'Blink Step', cost: 12, cd: 2.4, k: 0.9, dist: 8, speed: 30, invuln: 0.35, col: [1, 0.3, 0.55],
             desc: 'A burst of reflex-boosted speed that slices whatever you pass through.' },
  // netrunner
  circuit: { slot: 'pulse', name: 'Short Circuit', cost: 8, cd: 0.32, k: 0.95, chain: 2, jump: 5.5, col: [0.3, 0.95, 1],
             desc: 'A bolt of hostile code that arcs to nearby targets.' },
  crash:   { slot: 'nova', name: 'System Crash', cost: 30, cd: 5, k: 1.2, radius: 7.5, stun: 1.6, crater: 0, col: [0.55, 0.7, 1],
             desc: 'Broadcast a crash routine: every target in range locks up.' },
  ghost:   { slot: 'dash', name: 'Ghost Protocol', cost: 14, cd: 3, k: 0, dist: 7, speed: 40, invuln: 0.9, col: [0.4, 0.8, 1],
             desc: 'Drop off every sensor and slip through the crowd untouched.' },
  // gunslinger
  scatter: { slot: 'pulse', name: 'Scattershot', cost: 9, cd: 0.55, k: 0.55, pellets: 5, spread: 0.5, col: [1, 0.8, 0.3],
             desc: 'A fan of buckshot from the off-hand sawn-off.' },
  frag:    { slot: 'nova', name: 'Frag Grenade', cost: 24, cd: 3.5, k: 2.2, radius: 4.2, fuse: 0.6, count: 1, crater: 1.9, col: [1, 0.55, 0.2],
             desc: 'Lob a grenade at the cursor. Blows holes in enemies, cover and the floor.' },
  roll:    { slot: 'dash', name: 'Combat Roll', cost: 10, cd: 2, k: 0, dist: 5.5, speed: 24, invuln: 0.45, col: [1, 0.85, 0.4],
             desc: 'Roll out of trouble. Your weapon is ready to fire again when you come up.' },
};
export const STIM = { name: 'Stim', cd: 1, heal: 0.5, desc: 'Inject a stim: restores half your integrity over 1.5 s.' };

// helpers for node text
const P = (v) => `${v > 0 ? '+' : ''}${v}`;

// tiers unlock at 0 / 3 / 6 points spent in the tree
export const TIER_REQ = [0, 3, 6];
export const TREES = {
  // ---------------------------------------------------------------- Ronin
  blade: { name: 'Blade', cls: 'ronin', blurb: 'Edge work: damage, criticals, reach.', nodes: [
    { id: 'honed', name: 'Honed Edge', tier: 0, max: 5, stats: { meleeDmg: 6 }, desc: (r) => `${P(6 * r)}% melee damage` },
    { id: 'precision', name: 'Precision', tier: 0, max: 5, stats: { crit: 2 }, desc: (r) => `${P(2 * r)}% critical chance` },
    { id: 'widearc', name: 'Wide Arc', tier: 1, max: 3, mods: { 'atk.arc': 15 }, desc: (r) => `melee swings cover ${P(15 * r)}% more arc and reach` },
    { id: 'bloodlet', name: 'Bloodletting', tier: 1, max: 3, stats: { leech: 1.5 }, desc: (r) => `${(1.5 * r).toFixed(1)}% of damage dealt heals you` },
    { id: 'rend', name: 'Rending Wave', tier: 2, max: 3, mods: { 'wave.pierce': 1, 'wave.dmg': 15 }, desc: (r) => `Rending Wave pierces ${P(r)} more and deals ${P(15 * r)}% damage` },
    { id: 'blossom', name: 'Death Blossom', tier: 2, max: 1, stats: { critDmg: 40 }, desc: (r) => `${P(40 * r)}% critical damage` },
  ] },
  chrome: { name: 'Chrome', cls: 'ronin', blurb: 'Subdermal armour and synthetic muscle.', nodes: [
    { id: 'plating', name: 'Subdermal Plating', tier: 0, max: 5, inc: { armor: 8 }, desc: (r) => `${P(8 * r)}% armour` },
    { id: 'synthmuscle', name: 'Synth Muscle', tier: 0, max: 5, inc: { maxHp: 5 }, desc: (r) => `${P(5 * r)}% max integrity` },
    { id: 'reactive', name: 'Reactive Skin', tier: 1, max: 3, stats: { thorns: 5 }, desc: (r) => `melee attackers take ${5 * r} damage` },
    { id: 'nanites', name: 'Nanite Repair', tier: 1, max: 3, stats: { regen: 0.6 }, desc: (r) => `${P((0.6 * r).toFixed(1))} integrity / s` },
    { id: 'bulwark', name: 'Bulwark', tier: 2, max: 3, stats: { armor: 12 }, inc: { maxHp: 4 }, desc: (r) => `${P(12 * r)} armour, ${P(4 * r)}% max integrity` },
    { id: 'unbroken', name: 'Unbroken', tier: 2, max: 1, mods: { 'laststand': 1 }, desc: () => 'below 30% integrity you take 30% less damage' },
  ] },
  kinetics: { name: 'Kinetics', cls: 'ronin', blurb: 'Momentum: Blink Step and Seismic Slam.', nodes: [
    { id: 'momentum', name: 'Momentum', tier: 0, max: 5, stats: { move: 3 }, desc: (r) => `${P(3 * r)}% move speed` },
    { id: 'overdrive', name: 'Overdrive', tier: 0, max: 5, stats: { cdr: 3 }, desc: (r) => `${P(3 * r)}% cooldown reduction` },
    { id: 'impact', name: 'Impact Step', tier: 1, max: 3, mods: { 'blink.dmg': 35 }, desc: (r) => `Blink Step deals ${P(35 * r)}% damage` },
    { id: 'aftershock', name: 'Aftershock', tier: 1, max: 3, mods: { 'slam.radius': 0.7 }, desc: (r) => `Seismic Slam radius ${P((0.7 * r).toFixed(1))} m` },
    { id: 'faultline', name: 'Fault Line', tier: 2, max: 3, mods: { 'slam.dmg': 20, 'slam.stun': 0.25 }, desc: (r) => `Seismic Slam deals ${P(20 * r)}% damage, stuns ${P((0.25 * r).toFixed(2))} s longer` },
    { id: 'afterimage', name: 'Afterimage', tier: 2, max: 1, mods: { 'blink.reset': 1 }, desc: () => 'killing with Blink Step refunds its cooldown' },
  ] },
  // ---------------------------------------------------------------- Netrunner
  quickhacks: { name: 'Quickhacks', cls: 'netrunner', blurb: 'Short Circuit and raw processing power.', nodes: [
    { id: 'overclock', name: 'Overclock', tier: 0, max: 5, stats: { tech: 8 }, desc: (r) => `${P(8 * r)}% skill damage` },
    { id: 'spike', name: 'Packet Spike', tier: 0, max: 5, stats: { crit: 2 }, desc: (r) => `${P(2 * r)}% critical chance` },
    { id: 'arcchain', name: 'Arc Chain', tier: 1, max: 3, mods: { 'circuit.chain': 1 }, desc: (r) => `Short Circuit arcs to ${P(r)} more target${r > 1 ? 's' : ''}` },
    { id: 'lean', name: 'Lean Code', tier: 1, max: 3, mods: { 'circuit.cost': -1.5 }, desc: (r) => `Short Circuit costs ${(1.5 * r).toFixed(1)} less energy` },
    { id: 'cascade', name: 'Cascade', tier: 2, max: 3, mods: { 'circuit.dmg': 15 }, desc: (r) => `Short Circuit deals ${P(15 * r)}% damage and loses no damage per jump` },
    { id: 'zeroday', name: 'Zero Day', tier: 2, max: 1, stats: { critDmg: 50 }, desc: () => '+50% critical damage' },
  ] },
  daemons: { name: 'Daemons', cls: 'netrunner', blurb: 'System Crash and lingering malware.', nodes: [
    { id: 'overheat', name: 'Overheat', tier: 0, max: 5, mods: { burn: 6 }, desc: (r) => `hits burn for ${6 * r}% of their damage over 2 s` },
    { id: 'deepcrash', name: 'Deep Crash', tier: 0, max: 5, mods: { 'crash.stun': 0.2 }, desc: (r) => `System Crash stuns ${P((0.2 * r).toFixed(1))} s longer` },
    { id: 'worm', name: 'Worm', tier: 1, max: 3, mods: { 'crash.radius': 1 }, desc: (r) => `System Crash radius ${P(r)} m` },
    { id: 'payload', name: 'Payload', tier: 1, max: 3, mods: { 'crash.dmg': 25 }, desc: (r) => `System Crash deals ${P(25 * r)}% damage` },
    { id: 'shortfuse', name: 'Short Fuse', tier: 2, max: 3, stats: { cdr: 5 }, desc: (r) => `${P(5 * r)}% cooldown reduction` },
    { id: 'contagion', name: 'Contagion', tier: 2, max: 1, mods: { contagion: 1 }, desc: () => 'burning enemies that die spread a crash pulse' },
  ] },
  ice: { name: 'ICE', cls: 'netrunner', blurb: 'Intrusion countermeasures: energy and shielding.', nodes: [
    { id: 'capacitor', name: 'Capacitor', tier: 0, max: 5, inc: { maxEn: 8 }, desc: (r) => `${P(8 * r)}% max energy` },
    { id: 'flux', name: 'Flux', tier: 0, max: 5, inc: { enRegen: 8 }, desc: (r) => `${P(8 * r)}% energy regeneration` },
    { id: 'barrier', name: 'Barrier', tier: 1, max: 3, mods: { shield: 12 }, desc: (r) => `${12 * r}% of damage taken is drained from energy instead` },
    { id: 'firewall', name: 'Firewall', tier: 1, max: 3, inc: { armor: 12 }, stats: { maxHp: 10 }, desc: (r) => `${P(12 * r)}% armour, ${P(10 * r)} integrity` },
    { id: 'phantom', name: 'Phantom', tier: 2, max: 3, mods: { 'ghost.invuln': 0.25, 'ghost.cd': -0.35 }, desc: (r) => `Ghost Protocol lasts ${P((0.25 * r).toFixed(2))} s longer, recharges ${(0.35 * r).toFixed(2)} s faster` },
    { id: 'blackice', name: 'Black ICE', tier: 2, max: 1, mods: { 'ghost.crash': 1 }, desc: () => 'Ghost Protocol leaves a System Crash where you started' },
  ] },
  // ---------------------------------------------------------------- Gunslinger
  marksman: { name: 'Marksman', cls: 'gunslinger', blurb: 'Gun damage, reach and criticals.', nodes: [
    { id: 'steady', name: 'Steady Aim', tier: 0, max: 5, stats: { gunDmg: 6 }, desc: (r) => `${P(6 * r)}% gun damage` },
    { id: 'eagle', name: 'Eagle Eye', tier: 0, max: 5, stats: { crit: 2 }, desc: (r) => `${P(2 * r)}% critical chance` },
    { id: 'hollow', name: 'Hollow Points', tier: 1, max: 3, mods: { 'gun.pierce': 1 }, desc: (r) => `bullets pierce ${P(r)} enem${r > 1 ? 'ies' : 'y'}` },
    { id: 'barrel', name: 'Long Barrel', tier: 1, max: 3, stats: { range: 1.2 }, desc: (r) => `${P((1.2 * r).toFixed(1))} m range` },
    { id: 'quickdraw', name: 'Quickdraw', tier: 2, max: 3, stats: { haste: 6 }, desc: (r) => `${P(6 * r)}% attack speed` },
    { id: 'headhunter', name: 'Headhunter', tier: 2, max: 1, stats: { critDmg: 45 }, desc: () => '+45% critical damage' },
  ] },
  demolitions: { name: 'Demolitions', cls: 'gunslinger', blurb: 'Frag Grenades and Scattershot.', nodes: [
    { id: 'bigger', name: 'Bigger Boom', tier: 0, max: 5, mods: { 'frag.radius': 0.4 }, desc: (r) => `Frag Grenade radius ${P((0.4 * r).toFixed(1))} m` },
    { id: 'choke', name: 'Wide Choke', tier: 0, max: 5, mods: { 'scatter.pellets': 1 }, desc: (r) => `Scattershot fires ${P(r)} pellet${r > 1 ? 's' : ''}` },
    { id: 'shaped', name: 'Shaped Charge', tier: 1, max: 3, mods: { 'frag.dmg': 25 }, desc: (r) => `Frag Grenade deals ${P(25 * r)}% damage` },
    { id: 'incend', name: 'Incendiary', tier: 1, max: 3, mods: { burn: 8 }, desc: (r) => `hits burn for ${8 * r}% of their damage over 2 s` },
    { id: 'cluster', name: 'Cluster Munitions', tier: 2, max: 2, mods: { 'frag.count': 1 }, desc: (r) => `throw ${P(r)} extra grenade${r > 1 ? 's' : ''}` },
    { id: 'fuse', name: 'Hair Trigger', tier: 2, max: 1, mods: { 'frag.cd': -1.2 }, desc: () => 'Frag Grenade recharges 1.2 s faster' },
  ] },
  tactics: { name: 'Tactics', cls: 'gunslinger', blurb: 'Mobility, evasion and field medicine.', nodes: [
    { id: 'fleet', name: 'Fleet Foot', tier: 0, max: 5, stats: { move: 3 }, desc: (r) => `${P(3 * r)}% move speed` },
    { id: 'evasion', name: 'Evasion', tier: 0, max: 5, stats: { dodge: 3 }, desc: (r) => `${P(3 * r)}% dodge chance` },
    { id: 'lining', name: 'Kevlar Lining', tier: 1, max: 3, inc: { armor: 10 }, desc: (r) => `${P(10 * r)}% armour` },
    { id: 'medic', name: 'Field Medic', tier: 1, max: 3, mods: { 'stim.heal': 15 }, stats: { regen: 0.3 }, desc: (r) => `stims heal ${P(15 * r)}% more, ${P((0.3 * r).toFixed(1))} integrity / s` },
    { id: 'rollreload', name: 'Tactical Reload', tier: 2, max: 3, mods: { 'roll.crit': 1, 'roll.cd': -0.25 }, desc: (r) => `the first shot after a Combat Roll crits; roll recharges ${(0.25 * r).toFixed(2)} s faster` },
    { id: 'adrenaline', name: 'Adrenaline', tier: 2, max: 1, mods: { adrenaline: 1 }, desc: () => 'kills restore 4 energy' },
  ] },
};
// node lookup
export const NODES = {};
for (const [tid, t] of Object.entries(TREES)) for (const n of t.nodes) NODES[n.id] = Object.assign(n, { tree: tid });

export const heroClass = (hero) => CLASSES[hero.cls] || CLASSES.ronin;
export const pointsSpent = (hero, tree) => Object.entries(hero.skills || {}).reduce((a, [id, r]) => a + (NODES[id] && (!tree || NODES[id].tree === tree) ? r : 0), 0);
export const pointsFree = (hero) => Math.max(0, hero.lvl - pointsSpent(hero));
export function canLearn(hero, id) {
  const n = NODES[id];
  if (!n || pointsFree(hero) <= 0) return false;
  if (!heroClass(hero).trees.includes(n.tree)) return false;
  if ((hero.skills[id] || 0) >= n.max) return false;
  return pointsSpent(hero, n.tree) >= TIER_REQ[n.tier];
}
export function learn(hero, id) {
  if (!canLearn(hero, id)) return false;
  hero.skills[id] = (hero.skills[id] || 0) + 1;
  return true;
}
export const respecCost = (hero) => 25 * hero.lvl;
export function respec(hero) { hero.skills = {}; }

// the ability bound to a skill slot for this hero
export const abilityFor = (hero, slot) => ABILITIES[heroClass(hero).skills[slot]];
export const abilityId = (hero, slot) => heroClass(hero).skills[slot];

// An ability's live numbers for a hero's stats S (from heroStats): what combat
// uses and what the stat sheet prints. lines = [label, value] pairs;
// mods = the tree modifiers that changed it, with their sources.
export function abilityStats(id, S) {
  const A = ABILITIES[id];
  const m = (k) => S.mods[`${id}.${k}`] || 0;
  const cdr = Math.min(40, S.cdr || 0) / 100;
  const o = Object.assign({}, A, { id });
  o.cost = Math.max(0, A.cost + m('cost'));
  o.cd = Math.max(0.1, (A.cd + m('cd')) * (1 - cdr));
  o.mult = A.k * (1 + m('dmg') / 100) * (1 + (S.tech || 0) / 100);
  o.dmg = [S.dmgRange[0] * o.mult, S.dmgRange[1] * o.mult];
  if ('pierce' in A) o.pierce = A.pierce + m('pierce');
  if ('radius' in A) o.radius = A.radius + m('radius');
  if ('stun' in A) o.stun = A.stun + m('stun');
  if ('chain' in A) o.chain = A.chain + m('chain');
  if ('invuln' in A) o.invuln = A.invuln + m('invuln');
  if ('pellets' in A) o.pellets = A.pellets + m('pellets');
  if ('count' in A) o.count = A.count + m('count');
  const f1 = (v) => (Math.round(v * 10) / 10).toString();
  const lines = [['Energy', f1(o.cost)], ['Cooldown', `${o.cd.toFixed(2)} s`]];
  if (A.k) lines.push([id === 'scatter' ? 'Damage / pellet' : 'Damage', `${Math.round(o.dmg[0])}–${Math.round(o.dmg[1])}`, `${Math.round(o.mult * 100)}% weapon damage`]);
  if (o.pierce !== undefined) lines.push(['Pierces', String(o.pierce)]);
  if (o.chain !== undefined) lines.push(['Chains', `${o.chain} × ${A.jump} m${S.mods['circuit.dmg'] ? '' : ', −15% per jump'}`]);
  if (o.radius !== undefined) lines.push(['Radius', `${f1(o.radius)} m`]);
  if (o.stun) lines.push(['Stun', `${o.stun.toFixed(2)} s`]);
  if (o.pellets !== undefined) lines.push(['Pellets', String(o.pellets)]);
  if (o.count !== undefined && o.count > 1) lines.push(['Grenades', String(o.count)]);
  if (A.dist) lines.push(['Distance', `${A.dist} m`]);
  if (o.invuln !== undefined) lines.push(['Untouchable', `${o.invuln.toFixed(2)} s`]);
  o.lines = lines;
  o.mods = Object.entries(S.modSrc).filter(([k]) => k.startsWith(id + '.') || (id === 'roll' && k === 'roll.crit') || (id === 'blink' && k === 'blink.reset') || (id === 'ghost' && k === 'ghost.crash'))
    .flatMap(([, list]) => list).filter((x, i, arr) => arr.findIndex((y) => y.node === x.node) === i);
  // the general multipliers that fed it
  o.feeds = [];
  if (S.tech) o.feeds.push(`skill damage +${Math.round(S.tech)}%`);
  if (S.cdr) o.feeds.push(`cooldowns −${Math.round(Math.min(40, S.cdr))}%`);
  return o;
}
// the basic attack's numbers (weapon-driven)
export function attackStats(S) {
  const W = S.weapon;
  const o = { id: 'attack', name: W.ranged ? (W.wt === 'deck' ? 'Data Bolt' : 'Shoot') : 'Strike', cost: 0, cd: S.attackTime };
  o.desc = W.ranged ? (W.wt === 'deck' ? 'Your deck spits a homing packet at the target.' : 'Fire your gun at the target.') : 'Swing your weapon in an arc in front of you.';
  o.dmg = S.dmgRange.slice();
  o.pierce = W.ranged ? (S.mods['gun.pierce'] || 0) : undefined;
  o.lines = [['Damage', `${Math.round(o.dmg[0])}–${Math.round(o.dmg[1])}`], ['Rate', `${(1 / S.attackTime).toFixed(2)} / s`], ['Reach', `${S.reach.toFixed(1)} m`]];
  if (W.wt === 'gun' && o.pierce) o.lines.push(['Pierces', String(o.pierce)]);
  o.mods = [].concat(S.modSrc['atk.arc'] || [], W.wt === 'gun' ? S.modSrc['gun.pierce'] || [] : []);
  o.feeds = [];
  return o;
}
