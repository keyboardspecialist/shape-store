// Classes, abilities, LAN protocols, and deep 5-tier skill trees for SHAPE//DESCENT.
//
// Four distinct classes:
//   - Ronin      (Street samurai — sole dash class, high-mobility melee burst & parry)
//   - Netrunner  (Combat hacker — true caster: AoE, DoTs, CC, debuffs & King of LAN buffs)
//   - Gunslinger (Mercenary gunfighter — ranged burst, ordnance, turrets & tactical marks)
//   - NetSec     (Network security — support/healer: virus scans, quarantine, shields & cleanse)
//
// Every hero has 4 active skill slots:
//   pulse (1), nova (2), dash (3 / tactical — ONLY Ronin dashes), lan (4 / squad LAN aura)
// Each class starts with 4 starter skills and can unlock 6 more active skills inside its
// 3 deep 5-tier skill trees (10 active skills per class = 40 total). Learned active skills
// can be equipped into their matching slot right from the Skills tab.
//
// ALL damage skills scale directly off weapon damage (stats.dmgRange), so weapon upgrades
// directly power up abilities across every class.

export const SKILL_SLOTS = ['pulse', 'nova', 'dash', 'lan'];

export const CLASSES = {
  ronin: {
    id: 'ronin', name: 'Ronin', title: 'Street samurai', color: '#ff2a6d', look: 0,
    blurb: 'Chromed blade-for-hire and the only runner with a phase dash. Closes fast, carves through squads, and shrugs off return fire.',
    base: { maxHp: 24, armor: 10, regen: 0.3, meleeDmg: 8 },
    start: { weapon: 'Mono-katana', body: 'Kevlar coat', legs: 'Cargo pants' },
    trees: ['blade', 'chrome', 'kinetics'],
    skills: { pulse: 'wave', nova: 'slam', dash: 'blink', lan: 'adrenlink' },
  },
  netrunner: {
    id: 'netrunner', name: 'Netrunner', title: 'Combat hacker', color: '#05d9e8', look: 1,
    blurb: 'Pure cyber-caster and master of the squad LAN. Locks down rooms with AoE daemons, corrosive DoTs, and potent team overclock packets.',
    base: { maxEn: 45, enRegen: 2.5, tech: 12, lanPower: 25 },
    start: { weapon: 'Cyberdeck', body: 'Mesh jacket', head: 'Neural crown' },
    trees: ['quickhacks', 'daemons', 'netcraft'],
    skills: { pulse: 'circuit', nova: 'crash', dash: 'lockdown', lan: 'overclocklan' },
  },
  gunslinger: {
    id: 'gunslinger', name: 'Gunslinger', title: 'Mercenary gunfighter', color: '#ffd02a', look: 2,
    blurb: 'Ex-security contractor armed with heavy iron, explosives, and target painters. Controls lanes with turrets, marks, and raw firepower.',
    base: { crit: 5, move: 5, gunDmg: 8, dodge: 3 },
    start: { weapon: 'Heavy pistol', body: 'Ceramic vest', arms: 'Grip gloves' },
    trees: ['marksman', 'demolitions', 'tactics'],
    skills: { pulse: 'scatter', nova: 'frag', dash: 'painter', lan: 'fireteam' },
  },
  netsec: {
    id: 'netsec', name: 'NetSec', title: 'Network security', color: '#39ff8a', look: 3,
    blurb: 'Field security and squad medic. Sweeps rooms with Virus Scans, deploys Quarantine domes, patches armor shields, and purges threats.',
    base: { maxHp: 18, armor: 8, maxEn: 30, healPower: 20, lanPower: 15 },
    start: { weapon: 'Scan emitter', body: 'Ceramic vest', head: 'Optic visor', offhand: 'Holo-emitter' },
    trees: ['firewall', 'diagnostics', 'biopatch'],
    skills: { pulse: 'virusscan', nova: 'quarantine', dash: 'nanitepatch', lan: 'firewalllan' },
  },
};
export const CLASS_IDS = Object.keys(CLASSES);

// All 40 active abilities across 4 classes.
// k = weapon damage multiplier (directly scales off weapon damage!).
// shape / aoe / zone control distinct 3D raymarched visuals in shader.js.
export const ABILITIES = {
  // ================================================================ RONIN (10)
  wave: {
    slot: 'pulse', cls: 'ronin', name: 'Rending Wave', cost: 16, cd: 0.75, k: 1.25, pierce: 3, speed: 16, col: [1, 0.2, 0.45],
    desc: 'Launch a glowing blade crescent that cuts through a line of enemies.',
  },
  whirlwind: {
    slot: 'pulse', cls: 'ronin', unlock: 'sk_whirlwind', name: 'Whirlwind Cut', cost: 20, cd: 1.2, k: 1.35, radius: 3.4, bleed: 0.45, bleedDur: 3.0, col: [1, 0.15, 0.4],
    desc: 'Spin 360° with twin arcs, slicing every nearby enemy and inflicting Bleed.',
  },
  shuriken: {
    slot: 'pulse', cls: 'ronin', unlock: 'sk_shuriken', name: 'Shuriken Fan', cost: 15, cd: 0.65, k: 0.68, pellets: 3, spread: 0.42, bleed: 0.35, bleedDur: 2.5, slow: 0.3, slowDur: 2.0, col: [1, 0.45, 0.65],
    desc: 'Hurl a fan of spinning mono-blades that inflict Bleed and slow targets.',
  },
  slam: {
    slot: 'nova', cls: 'ronin', name: 'Seismic Slam', cost: 38, cd: 4.8, k: 1.85, radius: 5.0, stun: 0.8, crater: 1.6, col: [1, 0.45, 0.3],
    desc: 'Drive your blade into the floor: shocks, knocks back, stuns, and cracks the ground.',
  },
  execute: {
    slot: 'nova', cls: 'ronin', unlock: 'sk_execute', name: 'Execution Slash', cost: 36, cd: 4.0, k: 2.35, radius: 4.2, shred: 30, shredDur: 5.0, execBonus: 0.6, col: [1, 0.12, 0.25],
    desc: 'Heavy forward cleave that shreds armor and deals +60% damage to bleeding or wounded foes.',
  },
  tempest: {
    slot: 'nova', cls: 'ronin', unlock: 'sk_tempest', name: 'Tempest Pull', cost: 40, cd: 5.5, k: 1.6, radius: 6.2, pull: 1, stun: 0.7, crater: 1.4, col: [1, 0.3, 0.65],
    desc: 'Vacuum-slash shockwave that yanks nearby enemies inward and slams them down.',
  },
  blink: {
    slot: 'dash', cls: 'ronin', isDash: true, name: 'Blink Step', cost: 22, cd: 2.6, k: 0.95, dist: 8, speed: 30, invuln: 0.35, col: [1, 0.3, 0.55],
    desc: 'The sole phase dash: burst through enemies in a streak, slicing everything in your path.',
  },
  deflect: {
    slot: 'dash', cls: 'ronin', name: 'Deflect Stance', unlock: 'sk_deflect', cost: 24, cd: 6.5, k: 0.8, buffDur: 3.8, dr: 38, thornsBonus: 18, col: [1, 0.65, 0.75],
    desc: 'Enter a chromed parry stance: -38% damage taken and counter-shock attackers for 3.8 s.',
  },
  adrenlink: {
    slot: 'lan', cls: 'ronin', isLan: true, reserve: 0.28, name: 'Adrenaline Link', cost: 0, cd: 0.6, k: 0, lanBuff: { haste: 18, move: 14 }, col: [1, 0.28, 0.52],
    desc: 'Sustained LAN Aura (reserves 28% max energy): broadcasts reflex sync to the squad (+18% attack speed, +14% move speed).',
  },
  aegismesh: {
    slot: 'lan', cls: 'ronin', isLan: true, reserve: 0.34, unlock: 'sk_aegismesh', name: 'Aegis Mesh', cost: 0, cd: 0.6, k: 0, lanBuff: { armorPct: 30, thorns: 14, dr: 10 }, col: [1, 0.52, 0.38],
    desc: 'Sustained LAN Aura (reserves 34% max energy): syncs subdermal plating across the team (+30% armor, +10% DR, thorns).',
  },

  // ================================================================ NETRUNNER (10)
  circuit: {
    slot: 'pulse', cls: 'netrunner', name: 'Short Circuit', cost: 14, cd: 0.42, k: 0.92, chain: 2, jump: 6.0, vuln: 12, vulnDur: 3.5, col: [0.25, 0.95, 1],
    desc: 'Jagged bolt of hostile code that arcs between targets and shocks them (+12% damage taken).',
  },
  malware: {
    slot: 'pulse', cls: 'netrunner', unlock: 'sk_malware', name: 'Malware Swarm', cost: 20, cd: 1.0, k: 0.55, pellets: 3, spread: 0.55, corrupt: 0.75, corruptDur: 4.0, col: [0.35, 1, 0.75],
    desc: 'Release 3 homing data-packets that infect targets with heavy Corrupt DoT (spreads on kill).',
  },
  crash: {
    slot: 'nova', cls: 'netrunner', name: 'System Crash', cost: 42, cd: 5.5, k: 1.25, radius: 7.5, stun: 1.6, corrupt: 0.5, corruptDur: 3.5, vuln: 22, vulnDur: 5.0, col: [0.45, 0.78, 1],
    desc: 'Multi-ring EMP hack dome: locks down enemies, fries circuits with Corrupt DoT, and amplifies damage taken.',
  },
  orbital: {
    slot: 'nova', cls: 'netrunner', unlock: 'sk_orbital', name: 'Orbital Ping', cost: 46, cd: 6.5, k: 2.5, radius: 4.6, delay: 0.45, shred: 35, shredDur: 6.0, crater: 1.3, col: [0.2, 0.9, 1],
    desc: 'Designate a target zone for a sky-to-floor laser lance: massive burst damage and -35% armor shred.',
  },
  blackwall: {
    slot: 'nova', cls: 'netrunner', unlock: 'sk_blackwall', name: 'Blackwall Vortex', cost: 48, cd: 8.5, k: 0.55, radius: 5.8, zoneDur: 4.5, zoneKind: 'vortex', stun: 1.0, col: [0.68, 0.35, 1],
    desc: 'Tear open a data singularity for 4.5 s that drags enemies inward, pulses damage, and ends in a Crash.',
  },
  lockdown: {
    slot: 'dash', cls: 'netrunner', name: 'Cryo Lockdown', cost: 28, cd: 5.5, k: 0.75, radius: 4.8, root: 2.4, slow: 0.45, slowDur: 4.0, col: [0.5, 0.92, 1],
    desc: 'Target an area with ICE protocols: freezes enemies in place for 2.4 s and chills them afterward.',
  },
  staticcloud: {
    slot: 'dash', cls: 'netrunner', unlock: 'sk_staticcloud', name: 'Neuro-Static Cloud', cost: 30, cd: 7.0, k: 0.42, radius: 5.2, zoneDur: 6.0, zoneKind: 'static', slow: 0.4, weaken: 25, col: [0.2, 0.85, 0.9],
    desc: 'Deploy a 6 s toxic static field that continuously damages, slows (-40%), and weakens (-25% dmg) enemies.',
  },
  overclocklan: {
    slot: 'lan', cls: 'netrunner', isLan: true, reserve: 0.30, name: 'Overclock LAN', cost: 0, cd: 0.6, k: 0, lanBuff: { dmg: 22, enRegen: 3.5, cdr: 15 }, col: [0.15, 0.92, 1],
    desc: 'Sustained LAN Aura (reserves 30% max energy): overclocks the squad (+22% damage, +3.5 energy/s, +15% CDR).',
  },
  syncproto: {
    slot: 'lan', cls: 'netrunner', isLan: true, reserve: 0.34, unlock: 'sk_syncproto', name: 'Sync Protocol', cost: 0, cd: 0.6, k: 0, lanBuff: { crit: 16, critDmg: 35, leech: 4 }, col: [0.55, 0.65, 1],
    desc: 'Sustained LAN Aura (reserves 34% max energy): neural target-sync across the party (+16% crit, +35% crit dmg, +4% leech).',
  },
  rootaccess: {
    slot: 'lan', cls: 'netrunner', isLan: true, unlock: 'sk_rootaccess', name: 'Root Access', cost: 50, cd: 18, k: 0.8, radius: 9.0, lanDur: 12, lanBuff: { dmg: 30, haste: 20, enRegen: 4.5, cdr: 20 }, vuln: 25, vulnDur: 6.0, col: [0.72, 0.45, 1],
    desc: 'Burst LAN Override (timed): broadcasts full overclock to allies for 12 s while pulsing Vulnerability onto all nearby foes.',
  },

  // ================================================================ GUNSLINGER (10)
  scatter: {
    slot: 'pulse', cls: 'gunslinger', name: 'Scattershot', cost: 16, cd: 0.65, k: 0.48, pellets: 5, spread: 0.5, col: [1, 0.8, 0.3],
    desc: 'Unload a close-range fan of heavy tracer buckshot with knockback.',
  },
  railslug: {
    slot: 'pulse', cls: 'gunslinger', unlock: 'sk_railslug', name: 'Rail Slug', cost: 22, cd: 1.15, k: 1.85, pierce: 5, shred: 20, shredDur: 4.0, col: [1, 0.92, 0.55],
    desc: 'Fire a hyper-velocity piercing tungsten beam-slug that punches through armor and squads.',
  },
  missiles: {
    slot: 'pulse', cls: 'gunslinger', unlock: 'sk_missiles', name: 'Micro-Missiles', cost: 24, cd: 1.6, k: 0.72, pellets: 4, spread: 0.7, blastR: 2.3, col: [1, 0.55, 0.2],
    desc: 'Launch a salvo of 4 homing micro-rockets that detonate in radial blasts.',
  },
  frag: {
    slot: 'nova', cls: 'gunslinger', name: 'Frag Grenade', cost: 36, cd: 4.0, k: 2.1, radius: 4.2, fuse: 0.6, count: 1, crater: 1.9, col: [1, 0.55, 0.2],
    desc: 'Lob an explosive canister at the cursor. Shatters enemies, cover, and the floor.',
  },
  napalm: {
    slot: 'nova', cls: 'gunslinger', unlock: 'sk_napalm', name: 'Napalm Canister', cost: 38, cd: 6.0, k: 0.52, radius: 4.8, fuse: 0.55, zoneDur: 6.0, zoneKind: 'napalm', crater: 1.2, col: [1, 0.35, 0.1],
    desc: 'Throw an incendiary canister that blankets the floor in burning napalm for 6 s.',
  },
  painter: {
    slot: 'dash', cls: 'gunslinger', name: 'Target Painter', cost: 22, cd: 5.0, k: 0.85, pierce: 4, vuln: 28, vulnDur: 6.0, buffDur: 4.5, hasteBonus: 25, col: [1, 0.25, 0.18],
    desc: 'Sweep a laser designator beam that Marks targets (+28% damage taken) and boosts your fire rate (+25%).',
  },
  bullettime: {
    slot: 'dash', cls: 'gunslinger', unlock: 'sk_bullettime', name: 'Bullet Time', cost: 30, cd: 8.5, k: 0, buffDur: 4.5, hasteBonus: 45, critBonus: 25, col: [1, 0.9, 0.35],
    desc: 'Trigger reflex boosters for 4.5 s: +45% attack speed, +25% crit chance, and instant weapon ready.',
  },
  turret: {
    slot: 'dash', cls: 'gunslinger', unlock: 'sk_turret', name: 'Auto-Turret', cost: 34, cd: 10.0, k: 0.55, radius: 10.5, zoneDur: 11.0, zoneKind: 'turret', col: [1, 0.72, 0.25],
    desc: 'Deploy a stationary gun turret for 11 s that fires weapon-scaled tracer bursts at nearby enemies.',
  },
  fireteam: {
    slot: 'lan', cls: 'gunslinger', isLan: true, reserve: 0.28, name: 'Fireteam Uplink', cost: 0, cd: 0.6, k: 0, lanBuff: { dmg: 18, crit: 12 }, col: [1, 0.82, 0.25],
    desc: 'Sustained LAN Aura (reserves 28% max energy): shares ballistic telemetry (+18% weapon damage, +12% crit chance).',
  },
  suppressnet: {
    slot: 'lan', cls: 'gunslinger', isLan: true, reserve: 0.32, unlock: 'sk_suppressnet', name: 'Suppressive Net', cost: 0, cd: 0.6, k: 0, lanBuff: { haste: 22, dodge: 18, move: 10 }, col: [1, 0.65, 0.2],
    desc: 'Sustained LAN Aura (reserves 32% max energy): broadcasts evasion & reload cadence (+22% haste, +18% dodge, +10% move).',
  },

  // ================================================================ NETSEC (10)
  virusscan: {
    slot: 'pulse', cls: 'netsec', name: 'Virus Scan', cost: 17, cd: 0.95, k: 1.05, pierce: 6, speed: 17, shred: 28, shredDur: 5.5, vuln: 16, vulnDur: 5.5, healAlly: 0.08, col: [0.22, 1, 0.55],
    desc: 'Sweep a wide diagnostic scan wave: damages & exposes foes (-28% armor, +16% dmg taken) while healing allies.',
  },
  packettrace: {
    slot: 'pulse', cls: 'netsec', unlock: 'sk_packettrace', name: 'Packet Trace', cost: 18, cd: 0.85, k: 1.1, chain: 2, jump: 6.5, vuln: 30, vulnDur: 6.0, healAlly: 0.1, col: [0.3, 1, 0.8],
    desc: 'Fire a diagnostic arc bolt that marks enemies (+30% dmg taken) and bounces healing nanites to wounded allies.',
  },
  quarantine: {
    slot: 'nova', cls: 'netsec', name: 'Quarantine Field', cost: 38, cd: 7.5, k: 0.35, radius: 5.5, zoneDur: 6.0, zoneKind: 'quarantine', slow: 0.35, weaken: 30, dr: 25, healPct: 0.055, col: [0.22, 1, 0.6],
    desc: 'Project a 6 s security dome: heals allies inside (+25% DR) while slowing and weakening (-30% dmg) enemies.',
  },
  emppurge: {
    slot: 'nova', cls: 'netsec', unlock: 'sk_emppurge', name: 'EMP Purge', cost: 40, cd: 6.0, k: 1.45, radius: 7.0, stun: 1.5, shred: 35, shredDur: 6.0, purge: 1, col: [0.4, 1, 0.85],
    desc: 'Security purge blast: interrupts attacks, strips enemy shields/leader buffs, shreds armor, and stuns.',
  },
  nanitepatch: {
    slot: 'dash', cls: 'netsec', name: 'Nanite Patch', cost: 32, cd: 6.5, k: 0, radius: 11.0, healPct: 0.24, shieldPct: 0.22, cleanse: 1, col: [0.3, 1, 0.55],
    desc: 'Instant squad patch: heals all nearby teammates, grants an Energy Shield, and cleanses debuffs.',
  },
  stasis: {
    slot: 'dash', cls: 'netsec', unlock: 'sk_stasis', name: 'Threat Quarantine', cost: 32, cd: 7.5, k: 0.85, radius: 5.0, root: 2.8, weaken: 40, vuln: 22, vulnDur: 5.5, col: [0.2, 0.95, 0.72],
    desc: 'Lock an enemy squad in a stasis cage for 2.8 s, slashing their damage (-40%) and exposing weak points.',
  },
  meddrone: {
    slot: 'dash', cls: 'netsec', unlock: 'sk_meddrone', name: 'Med-Beacon', cost: 34, cd: 10.0, k: 0, radius: 6.2, zoneDur: 9.0, zoneKind: 'medzone', healPct: 0.075, enPct: 3.5, col: [0.35, 1, 0.65],
    desc: 'Deploy a repair beacon for 9 s that pulses steady integrity heals and energy recovery to nearby teammates.',
  },
  firewalllan: {
    slot: 'lan', cls: 'netsec', isLan: true, reserve: 0.30, name: 'Firewall Protocol', cost: 0, cd: 0.6, k: 0, lanBuff: { armorPct: 25, dr: 16, regen: 3.5 }, col: [0.2, 1, 0.58],
    desc: 'Sustained LAN Aura (reserves 30% max energy): encrypted defense barriers (+25% armor, +16% DR, +3.5 HP/s regen).',
  },
  zerotrust: {
    slot: 'lan', cls: 'netsec', isLan: true, reserve: 0.36, unlock: 'sk_zerotrust', name: 'Zero-Trust Mesh', cost: 0, cd: 0.6, k: 0, shieldPct: 0.22, lanBuff: { dr: 20, thorns: 20, armorPct: 20 }, col: [0.4, 1, 0.9],
    desc: 'Sustained LAN Aura (reserves 36% max energy): refreshes squad Energy Shields (+20% DR, +20% armor, counter-thorns).',
  },
  hotfix: {
    slot: 'lan', cls: 'netsec', isLan: true, unlock: 'sk_hotfix', name: 'Hotfix Broadcast', cost: 50, cd: 18, k: 0, radius: 12.0, healPct: 0.32, revivePulse: 1, lanDur: 12, lanBuff: { dmg: 18, move: 18, regen: 4 }, col: [0.45, 1, 0.45],
    desc: 'Burst LAN Patch (timed): burst-heals the party, revives downed teammates within 12 m, and buffs speed & damage for 12 s.',
  },
};

export const STIM = { name: 'Stim', cd: 1.2, heal: 0.48, desc: 'Inject a stim: restores 48% of your integrity over 1.5 s.' };

const P = (v) => `${v > 0 ? '+' : ''}${v}`;

// Deep 5-tier trees: tiers unlock at 0 / 4 / 8 / 13 / 18 points spent in that tree.
// 10 nodes per tree (30 nodes per class, ~80-90 total ranks per class), including
// 2 unlockable active skills per tree (at tier 1 & tier 3)!
export const TIER_REQ = [0, 4, 8, 13, 18];

export const TREES = {
  // ================================================================ RONIN
  blade: {
    name: 'Blade', cls: 'ronin', blurb: 'Edge mastery, bleeds, and lethal slashes.', nodes: [
      { id: 'honed', name: 'Honed Edge', tier: 0, max: 5, stats: { meleeDmg: 5 }, desc: (r) => `${P(5 * r)}% melee damage` },
      { id: 'precision', name: 'Precision', tier: 0, max: 5, stats: { crit: 2 }, desc: (r) => `${P(2 * r)}% critical chance` },
      { id: 'sk_whirlwind', name: 'Whirlwind Cut', tier: 1, max: 3, active: 'whirlwind', mods: { 'whirlwind.dmg': 15 }, desc: (r) => `Unlocks [Pulse] Whirlwind Cut · rank ${r}: ${P(15 * (r - 1))}% dmg` },
      { id: 'widearc', name: 'Wide Arc', tier: 1, max: 4, mods: { 'atk.arc': 12 }, desc: (r) => `melee swings cover ${P(12 * r)}% more arc & reach` },
      { id: 'bloodlet', name: 'Bloodletting', tier: 2, max: 4, stats: { leech: 1.2, dotDmg: 10 }, desc: (r) => `${(1.2 * r).toFixed(1)}% leech, ${P(10 * r)}% DoT damage` },
      { id: 'rend', name: 'Rending Edge', tier: 2, max: 4, mods: { 'wave.pierce': 1, 'wave.dmg': 12 }, desc: (r) => `Rending Wave pierces ${P(r)} more & deals ${P(12 * r)}% dmg` },
      { id: 'sk_execute', name: 'Execution Slash', tier: 3, max: 3, active: 'execute', mods: { 'execute.dmg': 16 }, desc: (r) => `Unlocks [Nova] Execution Slash · rank ${r}: ${P(16 * (r - 1))}% dmg` },
      { id: 'serrated', name: 'Serrated Steel', tier: 3, max: 4, stats: { armorPen: 8 }, mods: { bleed: 12 }, desc: (r) => `${P(8 * r)}% armor penetration, melee hits bleed (${12 * r}%)` },
      { id: 'blossom', name: 'Death Blossom', tier: 4, max: 3, stats: { critDmg: 25, haste: 6 }, desc: (r) => `${P(25 * r)}% critical damage, ${P(6 * r)}% attack speed` },
      { id: 'kensei', name: 'Kensei', tier: 4, max: 1, stats: { meleeDmg: 20, crit: 8 }, desc: () => '+20% melee damage, +8% crit chance' },
    ],
  },
  chrome: {
    name: 'Chrome', cls: 'ronin', blurb: 'Subdermal armor, parry stances, and Aegis LAN.', nodes: [
      { id: 'plating', name: 'Subdermal Plating', tier: 0, max: 5, inc: { armor: 7 }, desc: (r) => `${P(7 * r)}% armor` },
      { id: 'synthmuscle', name: 'Synth Muscle', tier: 0, max: 5, inc: { maxHp: 5 }, desc: (r) => `${P(5 * r)}% max integrity` },
      { id: 'sk_deflect', name: 'Deflect Stance', tier: 1, max: 3, active: 'deflect', mods: { 'deflect.cd': -0.6 }, desc: (r) => `Unlocks [Slot 3] Deflect Stance · rank ${r}: -${(0.6 * (r - 1)).toFixed(1)}s CD` },
      { id: 'reactive', name: 'Reactive Skin', tier: 1, max: 4, stats: { thorns: 6 }, desc: (r) => `attackers take ${6 * r} thorns damage` },
      { id: 'nanites', name: 'Nanite Repair', tier: 2, max: 4, stats: { regen: 0.7 }, desc: (r) => `${P((0.7 * r).toFixed(1))} integrity / s` },
      { id: 'bulwark', name: 'Bulwark', tier: 2, max: 4, stats: { armor: 10, block: 4 }, desc: (r) => `${P(10 * r)} armor, ${P(4 * r)}% block chance` },
      { id: 'sk_aegismesh', name: 'Aegis Mesh', tier: 3, max: 3, active: 'aegismesh', stats: { lanPower: 10 }, desc: (r) => `Unlocks [LAN] Aegis Mesh · ${P(10 * r)}% LAN potency` },
      { id: 'dermal', name: 'Dermal Capacitor', tier: 3, max: 4, stats: { shieldMax: 22 }, desc: (r) => `${P(22 * r)} Energy Shield capacity` },
      { id: 'unbroken', name: 'Unbroken', tier: 4, max: 2, mods: { laststand: 1 }, stats: { maxHp: 25 }, desc: (r) => `below 35% HP take ${20 + 10 * r}% less dmg, ${P(25 * r)} HP` },
      { id: 'juggernaut', name: 'Chrome Juggernaut', tier: 4, max: 1, inc: { armor: 25, maxHp: 15 }, desc: () => '+25% armor, +15% max integrity' },
    ],
  },
  kinetics: {
    name: 'Kinetics', cls: 'ronin', blurb: 'Blink Step mastery, shurikens, and battlefield tempo.', nodes: [
      { id: 'momentum', name: 'Momentum', tier: 0, max: 5, stats: { move: 3 }, desc: (r) => `${P(3 * r)}% move speed` },
      { id: 'overdrive', name: 'Overdrive', tier: 0, max: 5, stats: { cdr: 3 }, desc: (r) => `${P(3 * r)}% cooldown reduction` },
      { id: 'sk_shuriken', name: 'Shuriken Fan', tier: 1, max: 3, active: 'shuriken', mods: { 'shuriken.pellets': 1 }, desc: (r) => `Unlocks [Pulse] Shuriken Fan · ${P(r - 1)} extra blades` },
      { id: 'impact', name: 'Impact Step', tier: 1, max: 4, mods: { 'blink.dmg': 25 }, desc: (r) => `Blink Step deals ${P(25 * r)}% more damage` },
      { id: 'aftershock', name: 'Aftershock', tier: 2, max: 4, mods: { 'slam.radius': 0.6 }, stats: { skillArea: 6 }, desc: (r) => `Seismic Slam +${(0.6 * r).toFixed(1)} m, ${P(6 * r)}% AoE size` },
      { id: 'faultline', name: 'Fault Line', tier: 2, max: 4, mods: { 'slam.dmg': 15, 'slam.stun': 0.2 }, desc: (r) => `Seismic Slam ${P(15 * r)}% dmg, +${(0.2 * r).toFixed(1)}s stun` },
      { id: 'sk_tempest', name: 'Tempest Pull', tier: 3, max: 3, active: 'tempest', mods: { 'tempest.dmg': 16 }, desc: (r) => `Unlocks [Nova] Tempest Pull · rank ${r}: ${P(16 * (r - 1))}% dmg` },
      { id: 'warlink', name: 'War-Link Bus', tier: 3, max: 4, stats: { lanPower: 12 }, desc: (r) => `${P(12 * r)}% LAN aura potency & duration` },
      { id: 'afterimage', name: 'Afterimage', tier: 4, max: 1, mods: { 'blink.reset': 1 }, desc: () => 'killing with Blink Step refunds its cooldown' },
      { id: 'flashstep', name: 'Sandevistan Core', tier: 4, max: 2, stats: { haste: 10, move: 6, cdr: 5 }, desc: (r) => `${P(10 * r)}% attack speed, ${P(6 * r)}% move, ${P(5 * r)}% CDR` },
    ],
  },

  // ================================================================ NETRUNNER
  quickhacks: {
    name: 'Quickhacks', cls: 'netrunner', blurb: 'Arc chains, viral packets, and orbital strikes.', nodes: [
      { id: 'overclock', name: 'Overclock', tier: 0, max: 5, stats: { tech: 6 }, desc: (r) => `${P(6 * r)}% skill damage` },
      { id: 'spike', name: 'Packet Spike', tier: 0, max: 5, stats: { crit: 2 }, desc: (r) => `${P(2 * r)}% critical chance` },
      { id: 'sk_malware', name: 'Malware Swarm', tier: 1, max: 3, active: 'malware', mods: { 'malware.pellets': 1 }, desc: (r) => `Unlocks [Pulse] Malware Swarm · ${P(r - 1)} extra packets` },
      { id: 'arcchain', name: 'Arc Chain', tier: 1, max: 4, mods: { 'circuit.chain': 1 }, desc: (r) => `Short Circuit arcs to ${P(r)} more target${r > 1 ? 's' : ''}` },
      { id: 'lean', name: 'Lean Code', tier: 2, max: 4, mods: { 'circuit.cost': -1.2 }, stats: { enRegen: 1 }, desc: (r) => `Short Circuit -${(1.2 * r).toFixed(1)} cost, +${r} energy/s` },
      { id: 'cascade', name: 'Cascade', tier: 2, max: 4, mods: { 'circuit.dmg': 14 }, desc: (r) => `Short Circuit ${P(14 * r)}% dmg, no jump falloff` },
      { id: 'sk_orbital', name: 'Orbital Ping', tier: 3, max: 3, active: 'orbital', mods: { 'orbital.dmg': 16 }, desc: (r) => `Unlocks [Nova] Orbital Ping · rank ${r}: ${P(16 * (r - 1))}% dmg` },
      { id: 'exploit', name: 'Exploit Vector', tier: 3, max: 4, stats: { armorPen: 8, bossDmg: 8 }, desc: (r) => `${P(8 * r)}% armor pen, ${P(8 * r)}% vs leaders/bosses` },
      { id: 'zeroday', name: 'Zero Day', tier: 4, max: 3, stats: { critDmg: 28 }, desc: (r) => `${P(28 * r)}% critical damage` },
      { id: 'godmode', name: 'Daemon Lord', tier: 4, max: 1, stats: { tech: 25, cdr: 10 }, desc: () => '+25% skill damage, +10% cooldown reduction' },
    ],
  },
  daemons: {
    name: 'Daemons', cls: 'netrunner', blurb: 'System Crash, corrosive DoTs, and AoE crowd control.', nodes: [
      { id: 'overheat', name: 'Overheat', tier: 0, max: 5, stats: { dotDmg: 10 }, mods: { burn: 5 }, desc: (r) => `${P(10 * r)}% DoT dmg, hits burn (${5 * r}%)` },
      { id: 'deepcrash', name: 'Deep Crash', tier: 0, max: 5, stats: { statusDur: 8 }, mods: { 'crash.stun': 0.18 }, desc: (r) => `${P(8 * r)}% CC duration, Crash +${(0.18 * r).toFixed(2)}s stun` },
      { id: 'sk_staticcloud', name: 'Neuro-Static Cloud', tier: 1, max: 3, active: 'staticcloud', mods: { 'staticcloud.radius': 0.6 }, desc: (r) => `Unlocks [Slot 3] Static Cloud · +${(0.6 * (r - 1)).toFixed(1)}m radius` },
      { id: 'worm', name: 'Worm Propagation', tier: 1, max: 4, stats: { skillArea: 8 }, mods: { 'crash.radius': 0.7 }, desc: (r) => `${P(8 * r)}% AoE size, System Crash +${(0.7 * r).toFixed(1)}m` },
      { id: 'payload', name: 'Payload', tier: 2, max: 4, mods: { 'crash.dmg': 18 }, desc: (r) => `System Crash deals ${P(18 * r)}% more damage` },
      { id: 'shortfuse', name: 'Short Fuse', tier: 2, max: 4, stats: { cdr: 4 }, desc: (r) => `${P(4 * r)}% cooldown reduction` },
      { id: 'sk_blackwall', name: 'Blackwall Vortex', tier: 3, max: 3, active: 'blackwall', mods: { 'blackwall.dmg': 18 }, desc: (r) => `Unlocks [Nova] Blackwall Vortex · rank ${r}: ${P(18 * (r - 1))}% dmg` },
      { id: 'cryocore', name: 'Deep Freeze ICE', tier: 3, max: 4, mods: { 'lockdown.radius': 0.6 }, stats: { statusDur: 10 }, desc: (r) => `Lockdown +${(0.6 * r).toFixed(1)}m, ${P(10 * r)}% debuff duration` },
      { id: 'contagion', name: 'Contagion', tier: 4, max: 1, mods: { contagion: 1 }, desc: () => 'burning/corrupted enemies explode in a Crash pulse on death' },
      { id: 'meltdown', name: 'Synapse Meltdown', tier: 4, max: 2, stats: { dotDmg: 25, skillArea: 12 }, desc: (r) => `${P(25 * r)}% DoT damage, ${P(12 * r)}% AoE radius` },
    ],
  },
  netcraft: {
    name: 'Netcraft', cls: 'netrunner', blurb: 'King of the LAN: squad buff packets, energy, and ICE.', nodes: [
      { id: 'capacitor', name: 'Capacitor', tier: 0, max: 5, inc: { maxEn: 8 }, desc: (r) => `${P(8 * r)}% max energy` },
      { id: 'flux', name: 'Flux Bus', tier: 0, max: 5, inc: { enRegen: 8 }, desc: (r) => `${P(8 * r)}% energy regeneration` },
      { id: 'sk_syncproto', name: 'Sync Protocol', tier: 1, max: 3, active: 'syncproto', stats: { lanPower: 10 }, desc: (r) => `Unlocks [LAN] Sync Protocol · ${P(10 * r)}% LAN potency` },
      { id: 'bandwidth', name: 'High Bandwidth', tier: 1, max: 4, stats: { lanPower: 14 }, desc: (r) => `${P(14 * r)}% LAN aura potency & duration` },
      { id: 'barrier', name: 'ICE Barrier', tier: 2, max: 4, mods: { shield: 9 }, stats: { shieldMax: 15 }, desc: (r) => `${9 * r}% dmg drained from energy, +${15 * r} Shield` },
      { id: 'firewall', name: 'Personal ICE', tier: 2, max: 4, inc: { armor: 10 }, stats: { maxHp: 12 }, desc: (r) => `${P(10 * r)}% armor, ${P(12 * r)} integrity` },
      { id: 'sk_rootaccess', name: 'Root Access', tier: 3, max: 3, active: 'rootaccess', stats: { lanPower: 12 }, desc: (r) => `Unlocks [LAN] Root Access · ${P(12 * r)}% LAN potency` },
      { id: 'meshrelay', name: 'Mesh Relay', tier: 3, max: 4, stats: { cdr: 4, enRegen: 1.2 }, desc: (r) => `${P(4 * r)}% CDR, +${(1.2 * r).toFixed(1)} energy/s` },
      { id: 'multicast', name: 'Multicast Kernel', tier: 4, max: 2, stats: { lanPower: 25, tech: 12 }, desc: (r) => `${P(25 * r)}% LAN potency, ${P(12 * r)}% skill damage` },
      { id: 'architect', name: 'LAN Architect', tier: 4, max: 1, stats: { lanPower: 35, maxEn: 40 }, desc: () => '+35% LAN potency, +40 max energy (team buff king)' },
    ],
  },

  // ================================================================ GUNSLINGER
  marksman: {
    name: 'Marksman', cls: 'gunslinger', blurb: 'Precision iron, rail slugs, and lethal criticals.', nodes: [
      { id: 'steady', name: 'Steady Aim', tier: 0, max: 5, stats: { gunDmg: 5 }, desc: (r) => `${P(5 * r)}% gun damage` },
      { id: 'eagle', name: 'Eagle Eye', tier: 0, max: 5, stats: { crit: 2 }, desc: (r) => `${P(2 * r)}% critical chance` },
      { id: 'sk_railslug', name: 'Rail Slug', tier: 1, max: 3, active: 'railslug', mods: { 'railslug.dmg': 15 }, desc: (r) => `Unlocks [Pulse] Rail Slug · rank ${r}: ${P(15 * (r - 1))}% dmg` },
      { id: 'hollow', name: 'Hollow Points', tier: 1, max: 4, mods: { 'gun.pierce': 1 }, desc: (r) => `bullets pierce ${P(r)} enem${r > 1 ? 'ies' : 'y'}` },
      { id: 'barrel', name: 'Long Barrel', tier: 2, max: 4, stats: { range: 1.0, armorPen: 6 }, desc: (r) => `${P(r)} m range, ${P(6 * r)}% armor penetration` },
      { id: 'quickdraw', name: 'Quickdraw', tier: 2, max: 4, stats: { haste: 5 }, desc: (r) => `${P(5 * r)}% attack speed` },
      { id: 'sk_bullettime', name: 'Bullet Time', tier: 3, max: 3, active: 'bullettime', mods: { 'bullettime.cd': -0.8 }, desc: (r) => `Unlocks [Slot 3] Bullet Time · -${(0.8 * (r - 1)).toFixed(1)}s CD` },
      { id: 'bounty', name: 'Big Game Hunter', tier: 3, max: 4, stats: { bossDmg: 10, crit: 2 }, desc: (r) => `${P(10 * r)}% vs leaders/bosses, ${P(2 * r)}% crit` },
      { id: 'headhunter', name: 'Headhunter', tier: 4, max: 3, stats: { critDmg: 28 }, desc: (r) => `${P(28 * r)}% critical damage` },
      { id: 'deadeye', name: 'Deadeye', tier: 4, max: 1, stats: { gunDmg: 20, crit: 10 }, desc: () => '+20% gun damage, +10% crit chance' },
    ],
  },
  demolitions: {
    name: 'Demolitions', cls: 'gunslinger', blurb: 'Grenades, napalm zones, micro-missiles, and blast radius.', nodes: [
      { id: 'bigger', name: 'Bigger Boom', tier: 0, max: 5, stats: { skillArea: 6 }, mods: { 'frag.radius': 0.35 }, desc: (r) => `${P(6 * r)}% AoE size, Frag +${(0.35 * r).toFixed(2)}m` },
      { id: 'choke', name: 'Wide Choke', tier: 0, max: 5, mods: { 'scatter.pellets': 1 }, desc: (r) => `Scattershot fires ${P(r)} extra pellet${r > 1 ? 's' : ''}` },
      { id: 'sk_napalm', name: 'Napalm Canister', tier: 1, max: 3, active: 'napalm', mods: { 'napalm.dmg': 16 }, desc: (r) => `Unlocks [Nova] Napalm Canister · rank ${r}: ${P(16 * (r - 1))}% dmg` },
      { id: 'shaped', name: 'Shaped Charge', tier: 1, max: 4, mods: { 'frag.dmg': 18 }, desc: (r) => `Frag Grenade deals ${P(18 * r)}% more damage` },
      { id: 'incend', name: 'Incendiary Rounds', tier: 2, max: 4, stats: { dotDmg: 10 }, mods: { burn: 6 }, desc: (r) => `${P(10 * r)}% DoT dmg, hits burn (${6 * r}%)` },
      { id: 'cluster', name: 'Cluster Munitions', tier: 2, max: 2, mods: { 'frag.count': 1 }, desc: (r) => `throw ${P(r)} extra Frag Grenade${r > 1 ? 's' : ''}` },
      { id: 'sk_missiles', name: 'Micro-Missiles', tier: 3, max: 3, active: 'missiles', mods: { 'missiles.pellets': 1 }, desc: (r) => `Unlocks [Pulse] Micro-Missiles · ${P(r - 1)} extra rockets` },
      { id: 'shrapnel', name: 'Shrapnel', tier: 3, max: 4, stats: { armorPen: 7, tech: 6 }, desc: (r) => `${P(7 * r)}% armor pen, ${P(6 * r)}% skill damage` },
      { id: 'fuse', name: 'Hair Trigger', tier: 4, max: 2, mods: { 'frag.cd': -0.8 }, stats: { cdr: 5 }, desc: (r) => `Frag -${(0.8 * r).toFixed(1)}s CD, ${P(5 * r)}% CDR` },
      { id: 'ordnance', name: 'Heavy Ordnance', tier: 4, max: 1, stats: { skillArea: 20, tech: 20 }, desc: () => '+20% AoE size, +20% skill damage' },
    ],
  },
  tactics: {
    name: 'Tactics', cls: 'gunslinger', blurb: 'Auto-turrets, target marks, evasion, and Fireteam LAN.', nodes: [
      { id: 'fleet', name: 'Fleet Foot', tier: 0, max: 5, stats: { move: 3 }, desc: (r) => `${P(3 * r)}% move speed` },
      { id: 'evasion', name: 'Evasion', tier: 0, max: 5, stats: { dodge: 3 }, desc: (r) => `${P(3 * r)}% dodge chance` },
      { id: 'sk_turret', name: 'Auto-Turret', tier: 1, max: 3, active: 'turret', mods: { 'turret.dmg': 18 }, desc: (r) => `Unlocks [Slot 3] Auto-Turret · rank ${r}: ${P(18 * (r - 1))}% dmg` },
      { id: 'lining', name: 'Kevlar Lining', tier: 1, max: 4, inc: { armor: 9 }, desc: (r) => `${P(9 * r)}% armor` },
      { id: 'medic', name: 'Field Medic', tier: 2, max: 4, mods: { 'stim.heal': 14 }, stats: { regen: 0.4 }, desc: (r) => `stims heal ${P(14 * r)}% more, +${(0.4 * r).toFixed(1)} HP/s` },
      { id: 'spotter', name: 'Spotter Link', tier: 2, max: 4, stats: { statusDur: 10, lanPower: 10 }, desc: (r) => `${P(10 * r)}% Mark duration & LAN potency` },
      { id: 'sk_suppressnet', name: 'Suppressive Net', tier: 3, max: 3, active: 'suppressnet', stats: { lanPower: 10 }, desc: (r) => `Unlocks [LAN] Suppressive Net · ${P(10 * r)}% LAN potency` },
      { id: 'adrenaline', name: 'Adrenaline Rush', tier: 3, max: 3, mods: { adrenaline: 3 }, desc: (r) => `kills restore ${3 * r} energy` },
      { id: 'overwatch', name: 'Overwatch', tier: 4, max: 2, stats: { haste: 10, dodge: 5, bossDmg: 10 }, desc: (r) => `${P(10 * r)}% haste, ${P(5 * r)}% dodge, ${P(10 * r)}% boss dmg` },
      { id: 'veteran', name: 'Solo Veteran', tier: 4, max: 1, stats: { maxHp: 40, dmg: 15, lanPower: 20 }, desc: () => '+40 integrity, +15% damage, +20% LAN potency' },
    ],
  },

  // ================================================================ NETSEC
  firewall: {
    name: 'Firewall', cls: 'netsec', blurb: 'Energy shields, EMP purges, and squad protection.', nodes: [
      { id: 'hardwall', name: 'Hardened Wall', tier: 0, max: 5, inc: { armor: 8 }, desc: (r) => `${P(8 * r)}% armor` },
      { id: 'shieldcap', name: 'Shield Grid', tier: 0, max: 5, stats: { shieldMax: 18 }, desc: (r) => `${P(18 * r)} max Energy Shield` },
      { id: 'sk_emppurge', name: 'EMP Purge', tier: 1, max: 3, active: 'emppurge', mods: { 'emppurge.dmg': 16 }, desc: (r) => `Unlocks [Nova] EMP Purge · rank ${r}: ${P(16 * (r - 1))}% dmg` },
      { id: 'warden', name: 'Security Warden', tier: 1, max: 4, stats: { maxHp: 18, block: 4 }, desc: (r) => `${P(18 * r)} integrity, ${P(4 * r)}% block` },
      { id: 'widequad', name: 'Broad Quarantine', tier: 2, max: 4, stats: { skillArea: 8 }, mods: { 'quarantine.radius': 0.6 }, desc: (r) => `${P(8 * r)}% AoE size, Quarantine +${(0.6 * r).toFixed(1)}m` },
      { id: 'counterice', name: 'Counter-Intrusion', tier: 2, max: 4, stats: { thorns: 8, lanPower: 10 }, desc: (r) => `${8 * r} thorns, ${P(10 * r)}% LAN potency` },
      { id: 'sk_zerotrust', name: 'Zero-Trust Mesh', tier: 3, max: 3, active: 'zerotrust', stats: { lanPower: 12 }, desc: (r) => `Unlocks [LAN] Zero-Trust Mesh · ${P(12 * r)}% LAN potency` },
      { id: 'redundant', name: 'Redundant Cores', tier: 3, max: 4, inc: { maxHp: 6, armor: 6 }, desc: (r) => `${P(6 * r)}% max integrity & armor` },
      { id: 'bastion', name: 'Net Bastion', tier: 4, max: 2, stats: { shieldMax: 45, cdr: 6 }, desc: (r) => `${P(45 * r)} Energy Shield, ${P(6 * r)}% CDR` },
      { id: 'airgap', name: 'Air-Gap Protocol', tier: 4, max: 1, stats: { lanPower: 30, armor: 25, healPower: 15 }, desc: () => '+30% LAN potency, +25 armor, +15% heal power' },
    ],
  },
  diagnostics: {
    name: 'Diagnostics', cls: 'netsec', blurb: 'Virus Scans, vulnerability exploits, and threat stasis.', nodes: [
      { id: 'deepscan', name: 'Deep Scan', tier: 0, max: 5, stats: { tech: 6 }, desc: (r) => `${P(6 * r)}% skill damage` },
      { id: 'heuristics', name: 'Heuristics', tier: 0, max: 5, stats: { statusDur: 9 }, desc: (r) => `${P(9 * r)}% debuff & scan duration` },
      { id: 'sk_packettrace', name: 'Packet Trace', tier: 1, max: 3, active: 'packettrace', mods: { 'packettrace.chain': 1 }, desc: (r) => `Unlocks [Pulse] Packet Trace · ${P(r - 1)} extra jumps` },
      { id: 'cve', name: 'Zero-Day Audit', tier: 1, max: 4, stats: { armorPen: 9, bossDmg: 8 }, desc: (r) => `${P(9 * r)}% armor pen, ${P(8 * r)}% vs leaders/bosses` },
      { id: 'scanamp', name: 'Wide-Band Scanner', tier: 2, max: 4, mods: { 'virusscan.dmg': 15 }, stats: { skillArea: 6 }, desc: (r) => `Virus Scan ${P(15 * r)}% dmg, ${P(6 * r)}% AoE size` },
      { id: 'packetcap', name: 'Packet Capture', tier: 2, max: 4, stats: { enRegen: 1.5, cdr: 3 }, desc: (r) => `+${(1.5 * r).toFixed(1)} energy/s, ${P(3 * r)}% CDR` },
      { id: 'sk_stasis', name: 'Threat Quarantine', tier: 3, max: 3, active: 'stasis', mods: { 'stasis.radius': 0.5 }, desc: (r) => `Unlocks [Slot 3] Threat Quarantine · +${(0.5 * (r - 1)).toFixed(1)}m` },
      { id: 'telemetry', name: 'Live Telemetry', tier: 3, max: 4, stats: { crit: 3, critDmg: 12 }, desc: (r) => `${P(3 * r)}% crit chance, ${P(12 * r)}% crit damage` },
      { id: 'audit', name: 'Full System Audit', tier: 4, max: 2, stats: { tech: 15, statusDur: 20, armorPen: 10 }, desc: (r) => `${P(15 * r)}% skill dmg, ${P(20 * r)}% debuff dur, ${P(10 * r)}% pen` },
      { id: 'sysadmin', name: 'Sysadmin Override', tier: 4, max: 1, stats: { cdr: 12, lanPower: 25, tech: 18 }, desc: () => '+12% CDR, +25% LAN potency, +18% skill damage' },
    ],
  },
  biopatch: {
    name: 'Bio-Patch', cls: 'netsec', blurb: 'Squad healing, Med-Beacons, cleanses, and Hotfix LAN.', nodes: [
      { id: 'triage', name: 'Triage', tier: 0, max: 5, stats: { healPower: 8 }, desc: (r) => `${P(8 * r)}% healing & shield power` },
      { id: 'medcap', name: 'Reserve Cells', tier: 0, max: 5, inc: { maxEn: 7 }, stats: { regen: 0.4 }, desc: (r) => `${P(7 * r)}% max energy, +${(0.4 * r).toFixed(1)} HP/s` },
      { id: 'sk_meddrone', name: 'Med-Beacon', tier: 1, max: 3, active: 'meddrone', mods: { 'meddrone.radius': 0.6 }, desc: (r) => `Unlocks [Slot 3] Med-Beacon · +${(0.6 * (r - 1)).toFixed(1)}m radius` },
      { id: 'rapidpatch', name: 'Rapid Patch', tier: 1, max: 4, mods: { 'nanitepatch.cd': -0.5 }, stats: { healPower: 6 }, desc: (r) => `Nanite Patch -${(0.5 * r).toFixed(1)}s CD, ${P(6 * r)}% heals` },
      { id: 'stimpack', name: 'Med-Kit Supply', tier: 2, max: 4, mods: { 'stim.heal': 15 }, stats: { move: 3 }, desc: (r) => `stims heal ${P(15 * r)}% more, ${P(3 * r)}% move speed` },
      { id: 'uplink', name: 'Squad Uplink', tier: 2, max: 4, stats: { lanPower: 12, enRegen: 1.0 }, desc: (r) => `${P(12 * r)}% LAN potency, +${r} energy/s` },
      { id: 'sk_hotfix', name: 'Hotfix Broadcast', tier: 3, max: 3, active: 'hotfix', stats: { healPower: 10 }, desc: (r) => `Unlocks [LAN] Hotfix Broadcast · ${P(10 * r)}% heal power` },
      { id: 'antivirus', name: 'Active Antivirus', tier: 3, max: 4, stats: { maxHp: 16, regen: 0.8 }, desc: (r) => `${P(16 * r)} integrity, +${(0.8 * r).toFixed(1)} HP/s` },
      { id: 'lifeline', name: 'Lifeline Bus', tier: 4, max: 2, stats: { healPower: 20, lanPower: 15 }, desc: (r) => `${P(20 * r)}% healing & shield power, ${P(15 * r)}% LAN` },
      { id: 'miracle', name: 'Zero-Downtime', tier: 4, max: 1, stats: { healPower: 30, cdr: 10, maxEn: 30 }, desc: () => '+30% heal power, +10% CDR, +30 max energy' },
    ],
  },
};

// node lookup
export const NODES = {};
for (const [tid, t] of Object.entries(TREES)) for (const n of t.nodes) NODES[n.id] = Object.assign(n, { tree: tid });

export const heroClass = (hero) => CLASSES[hero && hero.cls] || CLASSES.ronin;
export const pointsSpent = (hero, tree) => Object.entries((hero && hero.skills) || {}).reduce((a, [id, r]) => a + (NODES[id] && (!tree || NODES[id].tree === tree) ? r : 0), 0);
export const pointsFree = (hero) => Math.max(0, (hero ? hero.lvl : 1) - pointsSpent(hero));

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
  // Auto-equip newly unlocked active skill on rank 1 so the player can use it right away!
  const n = NODES[id];
  if (n && n.active && hero.skills[id] === 1) {
    equipAbility(hero, n.active);
  }
  return true;
}
export const respecCost = (hero) => 35 * hero.lvl;
export function respec(hero) {
  hero.skills = {};
  hero.loadout = Object.assign({}, heroClass(hero).skills);
}

// Active skill loadout helpers (lets players swap between starter & unlocked active skills per slot)
export function isAbilityUnlocked(hero, abId) {
  const A = ABILITIES[abId];
  if (!A) return false;
  const C = heroClass(hero);
  if (A.cls && A.cls !== C.id) return false;
  if (!A.unlock) return true;
  return !!((hero && hero.skills && hero.skills[A.unlock]) > 0);
}
export function equipAbility(hero, abId) {
  const A = ABILITIES[abId];
  if (!A || !isAbilityUnlocked(hero, abId)) return false;
  if (!hero.loadout) hero.loadout = Object.assign({}, heroClass(hero).skills);
  hero.loadout[A.slot] = abId;
  return true;
}
export function abilityId(hero, slot) {
  const C = heroClass(hero);
  const pick = hero && hero.loadout && hero.loadout[slot];
  if (pick && ABILITIES[pick] && ABILITIES[pick].slot === slot && isAbilityUnlocked(hero, pick)) return pick;
  return C.skills[slot];
}
export const abilityFor = (hero, slot) => ABILITIES[abilityId(hero, slot)];

// An ability's live numbers for a hero's stats S (from heroStats):
// ALL damage skills scale directly off weapon damage S.dmgRange!
export function abilityStats(id, S) {
  const A = ABILITIES[id] || ABILITIES.wave;
  const m = (k) => S.mods[`${id}.${k}`] || 0;
  const cdr = Math.min(45, S.cdr || 0) / 100;
  const areaMult = 1 + (S.skillArea || 0) / 100;
  const durMult = 1 + (S.statusDur || 0) / 100;
  const lanMult = 1 + (S.lanPower || 0) / 100;
  const healMult = 1 + (S.healPower || 0) / 100;
  const dotMult = 1 + (S.dotDmg || 0) / 100;

  const o = Object.assign({}, A, { id });
  o.cost = Math.max(0, A.cost + m('cost'));
  o.cd = Math.max(0.15, (A.cd + m('cd')) * (1 - cdr));
  // Skill damage is anchored to weapon damage S.dmgRange * k * (1 + nodeMods) * (1 + tech%)
  o.mult = (A.k || 0) * (1 + m('dmg') / 100) * (1 + (S.tech || 0) / 100);
  o.dmg = [S.dmgRange[0] * o.mult, S.dmgRange[1] * o.mult];
  o.dotMult = dotMult;
  o.lanMult = lanMult;
  o.healMult = healMult;
  o.durMult = durMult;

  if ('pierce' in A) o.pierce = A.pierce + m('pierce');
  if ('radius' in A) o.radius = (A.radius + m('radius')) * areaMult;
  if ('stun' in A) o.stun = (A.stun + m('stun')) * durMult;
  if ('root' in A) o.root = A.root * durMult;
  if ('chain' in A) o.chain = A.chain + m('chain');
  if ('invuln' in A) o.invuln = A.invuln + m('invuln');
  if ('pellets' in A) o.pellets = A.pellets + m('pellets');
  if ('count' in A) o.count = A.count + m('count');
  if ('lanDur' in A) o.lanDur = A.lanDur * (1 + (S.lanPower || 0) / 200);
  if (A.reserve) {
    // Higher LAN power makes sustained LAN reservations leaner (never below 14% max energy)
    o.reservePct = Math.max(0.14, A.reserve / (1 + (S.lanPower || 0) / 250));
  }
  if ('healPct' in A) o.healPct = A.healPct * healMult;
  if ('healAlly' in A) o.healAlly = A.healAlly * healMult;
  if ('shieldPct' in A) o.shieldPct = A.shieldPct * healMult;

  const f1 = (v) => (Math.round(v * 10) / 10).toString();
  const lines = o.reservePct
    ? [['Reserves', `${Math.round(o.reservePct * 100)}% max EN (${Math.round(S.maxEn * o.reservePct)})`, 'sustained toggle aura'], ['Toggle CD', `${o.cd.toFixed(2)} s`]]
    : [['Energy', f1(o.cost)], ['Cooldown', `${o.cd.toFixed(2)} s`]];
  if (A.k) {
    const lbl = A.pellets ? 'Damage / hit' : A.zoneDur ? 'Damage / tick' : 'Damage';
    lines.push([lbl, `${Math.round(o.dmg[0])}–${Math.round(o.dmg[1])}`, `${Math.round(o.mult * 100)}% weapon dmg`]);
  }
  if (o.pierce !== undefined) lines.push(['Pierces', String(o.pierce)]);
  if (o.chain !== undefined) lines.push(['Chains', `${o.chain} × ${A.jump} m${S.mods['circuit.dmg'] ? '' : ', −15%/jump'}`]);
  if (o.radius !== undefined) lines.push(['Radius', `${f1(o.radius)} m`]);
  if (o.stun) lines.push(['Stun', `${o.stun.toFixed(2)} s`]);
  if (o.root) lines.push(['Freeze / Root', `${o.root.toFixed(2)} s`]);
  if (A.vuln) lines.push(['Vulnerability', `+${A.vuln}% dmg taken (${(A.vulnDur * durMult).toFixed(1)} s)`]);
  if (A.shred) lines.push(['Armor Shred', `−${A.shred}% armor (${(A.shredDur * durMult).toFixed(1)} s)`]);
  if (A.weaken) lines.push(['Weaken', `−${A.weaken}% enemy dmg`]);
  if (o.healPct) lines.push(['Heal', `${Math.round(o.healPct * 100)}% max HP${A.zoneDur ? ' / s' : ''}`]);
  if (o.shieldPct) lines.push(['Shield', `${Math.round(o.shieldPct * 100)}% max HP`]);
  if (o.lanDur) lines.push(['LAN Aura', `${o.lanDur.toFixed(1)} s · ${Math.round(lanMult * 100)}% potency`]);
  if (o.reservePct) lines.push(['LAN Potency', `${Math.round(lanMult * 100)}% while active`]);
  if (o.pellets !== undefined) lines.push(['Projectiles', String(o.pellets)]);
  if (o.count !== undefined && o.count > 1) lines.push(['Canisters', String(o.count)]);
  if (A.dist) lines.push(['Distance', `${A.dist} m`]);
  if (A.zoneDur) lines.push(['Zone Duration', `${A.zoneDur.toFixed(1)} s`]);
  if (o.invuln !== undefined) lines.push(['Untouchable', `${o.invuln.toFixed(2)} s`]);

  o.lines = lines;
  o.mods = Object.entries(S.modSrc)
    .filter(([k]) => k.startsWith(id + '.') || (id === 'blink' && k === 'blink.reset'))
    .flatMap(([, list]) => list)
    .filter((x, i, arr) => arr.findIndex((y) => y.node === x.node) === i);
  o.feeds = [];
  if (A.k) o.feeds.push(`weapon dmg (${Math.round(S.dmgRange[0])}–${Math.round(S.dmgRange[1])})`);
  if (S.tech && A.k) o.feeds.push(`skill dmg +${Math.round(S.tech)}%`);
  if (S.skillArea && A.radius) o.feeds.push(`AoE +${Math.round(S.skillArea)}%`);
  if (S.lanPower && A.isLan) o.feeds.push(`LAN power +${Math.round(S.lanPower)}%`);
  if (S.healPower && (A.healPct || A.shieldPct || A.healAlly)) o.feeds.push(`heal power +${Math.round(S.healPower)}%`);
  if (S.cdr) o.feeds.push(`CDR −${Math.round(Math.min(45, S.cdr))}%`);
  return o;
}

// Basic attack stats (weapon-driven)
export function attackStats(S) {
  const W = S.weapon;
  const o = { id: 'attack', name: W.ranged ? (W.wt === 'deck' ? 'Data Bolt' : W.wt === 'scan' ? 'Pulse Beam' : 'Shoot') : 'Strike', cost: 0, cd: S.attackTime };
  o.desc = W.ranged
    ? (W.wt === 'deck' ? 'Your deck launches a homing data packet at the target.' : W.wt === 'scan' ? 'Fire a focused security pulse beam.' : 'Fire your gun at the target.')
    : 'Swing your weapon in an arc in front of you.';
  o.dmg = S.dmgRange.slice();
  o.pierce = W.ranged ? (S.mods['gun.pierce'] || 0) : undefined;
  o.lines = [['Damage', `${Math.round(o.dmg[0])}–${Math.round(o.dmg[1])}`], ['Rate', `${(1 / S.attackTime).toFixed(2)} / s`], ['Reach', `${S.reach.toFixed(1)} m`]];
  if (W.wt === 'gun' && o.pierce) o.lines.push(['Pierces', String(o.pierce)]);
  o.mods = [].concat(S.modSrc['atk.arc'] || [], W.wt === 'gun' ? S.modSrc['gun.pierce'] || [] : []);
  o.feeds = [];
  return o;
}
