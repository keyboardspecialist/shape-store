// Combat for SHAPE//DESCENT: 10 enemy archetypes, tactical squads with leaders,
// 40 class abilities (including squad LAN packet auras, lingering AoE zones, buffs/debuffs,
// healing & Energy Shields), distinct projectile/AoE shapes, and 1..4 player co-op scaling.

import { mulberry, VOID } from './layout.js';
import { LV } from './rules.js';
import { makeItem, heroStats, xpToNext, RARITY, INV_SIZE, armorReduction } from './items.js';
import { ABILITIES, STIM, SKILL_SLOTS, abilityStats, attackStats, abilityId } from './classes.js';
import { MAX_ACTORS, ACTOR_FLOATS, MAX_DLIGHTS, DLIGHT_FLOATS } from '../renderer.js';
import { Physics } from './physics.js';

// shader actor types
const A_HUMAN = 0, A_DRONE = 1, A_CRAWLER = 2, A_BRUTE = 3, A_BOLT = 4, A_RING = 5, A_LOOT = 6, A_CHIP = 7, A_BEAM = 14, A_ADMIN = 15, A_THINCLIENT = 16, A_JUNKIE = 17;

// projectile shape variants (encoded in A.d.x for A_BOLT)
export const SH_ORB = 0, SH_TRACER = 1, SH_ARC = 2, SH_RAIL = 3, SH_VIRUS = 4, SH_ROCKET = 5, SH_SHURIKEN = 6, SH_SCAN = 7;

// ring / AoE visual modes (encoded in A.b.y for A_RING)
export const RM_WAVE = 0, RM_CRASH = 1, RM_ICE = 2, RM_ZONE = 3, RM_LAN = 4, RM_BEAM = 5;

export const PLAYER_COLORS = ['#05d9e8', '#ff2a6d', '#39ff14', '#ffd02a'];
export const PLAYER_RGB = [
  [0.02, 0.85, 0.91],
  [1.0, 0.16, 0.43],
  [0.22, 1.0, 0.08],
  [1.0, 0.82, 0.16],
];

// Co-op scaling multipliers for 1..4 local players
export function partyScale(n) {
  const k = Math.max(1, Math.min(4, n | 0)) - 1;
  return {
    players: k + 1,
    countMult: +(1 + k * 0.34).toFixed(2),
    capMult: +(1 + k * 0.38).toFixed(2),
    eliteBonus: +(k * 0.04).toFixed(2),
    bossEscorts: 2 + k * 2,
    hpMult: +(1 + k * 0.38).toFixed(2),
    bossHpMult: +(1 + k * 0.48).toFixed(2),
    dmgMult: +(1 + k * 0.08).toFixed(2),
    lootMult: +(1 + k * 0.52).toFixed(2),
    luckBonus: +(k * 0.20).toFixed(2),
    creditMult: +(1 + k * 0.40).toFixed(2),
  };
}

// 10 distinct enemy archetypes + Gauntlet Arcade spawner pod (backed down for snappy, heroic 1.0x pacing)
const ARCH = {
  thug:      { type: A_HUMAN,   bulk: 1.0,  hp: 34,  dmg: 6.0,  speed: 3.8, r: 0.42, reach: 1.6,  cd: 1.15, wind: 0.34, xp: 10, armor: 1,  by: 0.95, br: 1.1 },
  gunner:    { type: A_HUMAN,   bulk: 0.88, hp: 26,  dmg: 4.8,  speed: 3.2, r: 0.38, range: 11.5, cd: 1.8,  wind: 0.48, xp: 11, armor: 1,  by: 0.95, br: 1.1, burst: 2 },
  drone:     { type: A_DRONE,   bulk: 1.0,  hp: 21,  dmg: 4.8,  speed: 4.4, r: 0.5,  range: 10,   cd: 1.45, wind: 0.38, xp: 10, armor: 0,  by: 1.5,  br: 0.85 },
  crawler:   { type: A_CRAWLER, bulk: 1.0,  hp: 16,  dmg: 4.2,  speed: 5.7, r: 0.48, reach: 1.35, cd: 0.85, wind: 0.22, xp: 7,  armor: 0,  by: 0.4,  br: 1.0 },
  brute:     { type: A_BRUTE,   bulk: 1.75, hp: 92,  dmg: 11.5, speed: 2.7, r: 0.68, reach: 2.2,  cd: 1.95, wind: 0.58, xp: 28, armor: 7,  by: 1.05, br: 1.4, slam: true },
  sniper:    { type: A_HUMAN,   bulk: 0.78, hp: 24,  dmg: 11.5, speed: 3.0, r: 0.36, range: 16.0, cd: 2.8,  wind: 0.95, xp: 15, armor: 1,  by: 0.95, br: 1.1, sniper: true },
  hacker:    { type: A_HUMAN,   bulk: 0.82, hp: 30,  dmg: 6.0,  speed: 3.1, r: 0.38, range: 11.5, cd: 2.4,  wind: 0.60, xp: 16, armor: 1,  by: 0.95, br: 1.1, hacker: true },
  riot:      { type: A_BRUTE,   bulk: 1.45, hp: 76,  dmg: 8.0,  speed: 2.8, r: 0.58, reach: 1.85, cd: 1.55, wind: 0.46, xp: 20, armor: 10, by: 1.0,  br: 1.25, frontShield: true },
  bomber:    { type: A_DRONE,   bulk: 1.1,  hp: 18,  dmg: 13.0, speed: 5.1, r: 0.48, reach: 1.7,  cd: 0.70, wind: 0.45, xp: 13, armor: 0,  by: 1.35, br: 0.9, bomber: true },
  commander:  { type: A_BRUTE,      bulk: 1.55, hp: 102, dmg: 9.0,  speed: 3.1, r: 0.60, range: 11.0, reach: 1.9, cd: 1.65, wind: 0.50, xp: 34, armor: 8, by: 1.1,  br: 1.35, leader: true },
  admin:      { type: A_ADMIN,      bulk: 1.25, hp: 96,  dmg: 7.5,  speed: 2.8, r: 0.56, range: 13.0, reach: 1.8, cd: 1.85, wind: 0.52, xp: 38, armor: 7, by: 1.15, br: 1.48, leader: true, admin: true },
  thinclient: { type: A_THINCLIENT, bulk: 0.78, hp: 17,  dmg: 4.0,  speed: 5.0, r: 0.36, range: 9.2,  reach: 1.35, cd: 1.35, wind: 0.34, xp: 8,  armor: 0, by: 0.85, br: 1.05, thinClient: true },
  junkie:     { type: A_JUNKIE,     bulk: 0.85, hp: 29,  dmg: 6.4,  speed: 4.8, r: 0.40, reach: 1.55, cd: 0.85, wind: 0.26, xp: 12, armor: 0, by: 0.92, br: 1.12, junkie: true },
  spawner:    { type: A_DRONE,      bulk: 1.6,  hp: 68,  dmg: 0,    speed: 0,   r: 0.72, reach: 0,    cd: 3.8,  wind: 0,    xp: 0,  armor: 2, by: 1.2,  br: 1.35, spawner: true },
};

// Squad compositions per theme: { name, leader: [arch, title], minions: [[arch, title, min, max], ...] }
const SQUAD_TEMPLATES = {
  drains: [
    { leader: ['commander', 'Drain Warlord'], minions: [['thug', 'Drain scavver', 2, 3], ['crawler', 'Sludge crawler', 2, 4]] },
    { leader: ['brute', 'Sewer Alpha'], minions: [['crawler', 'Sludge crawler', 4, 6], ['bomber', 'Gas ticker', 1, 2]] },
    { leader: ['hacker', 'Sump Splicer'], minions: [['thug', 'Drain scavver', 2, 4], ['gunner', 'Pipe shooter', 1, 2]] },
  ],
  market: [
    { leader: ['commander', 'Triad Captain'], minions: [['thug', 'Tong enforcer', 2, 3], ['gunner', 'Market shooter', 2, 3]] },
    { leader: ['riot', 'Bazaar Enforcer'], minions: [['gunner', 'Market shooter', 2, 3], ['sniper', 'Rooftop marksman', 1, 2]] },
    { leader: ['hacker', 'Black-Market Netrunner'], minions: [['drone', 'Hawker drone', 2, 3], ['bomber', 'Flash ticker', 1, 2]] },
  ],
  vault: [
    { leader: ['admin', 'Server Admin'], minions: [['thinclient', 'Thin Client', 4, 6]] },
    { leader: ['commander', 'Archive Overseer'], minions: [['drone', 'Sentinel drone', 2, 3], ['gunner', 'Archive warden', 2, 3]] },
    { leader: ['riot', 'Vault Aegis'], minions: [['sniper', 'Laser sentry', 1, 2], ['crawler', 'Data mite', 3, 5]] },
    { leader: ['hacker', 'ICE Daemon'], minions: [['thinclient', 'Thin Client', 3, 4], ['bomber', 'Logic bomb', 1, 2]] },
  ],
  foundry: [
    { leader: ['brute', 'Forge Overseer'], minions: [['crawler', 'Scrap spider', 3, 5], ['bomber', 'Slag drone', 2, 3]] },
    { leader: ['commander', 'Smelter Captain'], minions: [['riot', 'Heat-shield guard', 1, 2], ['drone', 'Welder drone', 2, 3]] },
    { leader: ['hacker', 'Arc Foreman'], minions: [['thug', 'Foundry bruiser', 2, 3], ['gunner', 'Rivet gunner', 2, 3]] },
  ],
  arcology: [
    { leader: ['admin', 'Corp SysAdmin'], minions: [['thinclient', 'Corp Thin Client', 3, 5], ['riot', 'Corp Riot Unit', 1, 1]] },
    { leader: ['commander', 'SecOps Commander'], minions: [['riot', 'Corp Riot Unit', 1, 2], ['gunner', 'Security officer', 2, 3], ['sniper', 'Corp rail-sniper', 1, 1]] },
    { leader: ['hacker', 'Exec Netrunner'], minions: [['drone', 'Gardener drone', 2, 3], ['thug', 'Exec bodyguard', 2, 3]] },
    { leader: ['riot', 'Apex Shield-Bearer'], minions: [['gunner', 'Security officer', 2, 4], ['bomber', 'Breach drone', 1, 2]] },
  ],
  chapel: [
    { leader: ['commander', 'Signal Archon'], minions: [['thug', 'Signal cultist', 3, 4], ['hacker', 'Choir splicer', 1, 2]] },
    { leader: ['brute', 'Deacon Hulk'], minions: [['crawler', 'Choir crawler', 4, 6], ['bomber', 'Zealot drone', 1, 2]] },
    { leader: ['admin', 'Node Hierophant'], minions: [['thinclient', 'Choir Terminal', 3, 5], ['thug', 'Signal cultist', 1, 2]] },
  ],
  slums: [
    { leader: ['admin', 'Bootleg Server Admin'], minions: [['thinclient', 'Hijacked Thin Client', 3, 5], ['junkie', 'Stim Junkie', 1, 2]] },
    { leader: ['brute', 'Chop-Shop Enforcer'], minions: [['junkie', 'Chrome Fiend', 3, 5], ['bomber', 'Pipe-Bomb Drone', 1, 2]] },
    { leader: ['hacker', 'Alley Ripperdoc'], minions: [['junkie', 'Wired Twitcher', 2, 4], ['gunner', 'Shanty Lookout', 2, 3]] },
    { leader: ['admin', 'Back-Alley Sysop'], minions: [['thinclient', 'Burner Thin Client', 4, 5]] },
  ],
  refinery: [
    { leader: ['admin', 'Grid Load SysAdmin'], minions: [['thinclient', 'Arc Thin Client', 3, 5], ['drone', 'HV Patrol Drone', 1, 2]] },
    { leader: ['commander', 'Refinery Shift Chief'], minions: [['riot', 'Hazmat Shield Guard', 1, 2], ['gunner', 'Pipe-Deck Trooper', 2, 3]] },
    { leader: ['hacker', 'Substation Splicer'], minions: [['drone', 'Arc Welder Drone', 2, 3], ['bomber', 'Flare-Charge Drone', 1, 2]] },
    { leader: ['brute', 'Cracker-Core Juggernaut'], minions: [['crawler', 'Conduit Mite', 3, 5], ['bomber', 'Pressure Ticker', 1, 2]] },
  ],
};

// Solo/mixed fallback roster for escorts
const ROSTER = {
  drains:   [['crawler', 'Sludge crawler', 5], ['thug', 'Drain scavver', 4], ['bomber', 'Gas ticker', 2], ['brute', 'Sewer hulk', 2]],
  market:   [['thug', 'Tong enforcer', 5], ['gunner', 'Market shooter', 4], ['drone', 'Hawker drone', 3], ['sniper', 'Rooftop marksman', 2]],
  vault:    [['thinclient', 'Thin Client', 5], ['drone', 'Sentinel drone', 4], ['crawler', 'Data mite', 3], ['gunner', 'Archive warden', 3], ['hacker', 'ICE Daemon', 2]],
  foundry:  [['crawler', 'Scrap spider', 4], ['drone', 'Welder drone', 4], ['bomber', 'Slag drone', 3], ['brute', 'Forge golem', 2]],
  arcology: [['gunner', 'Security officer', 5], ['thinclient', 'Corp Thin Client', 3], ['riot', 'Corp Riot Unit', 3], ['sniper', 'Corp rail-sniper', 2], ['hacker', 'Exec Netrunner', 2]],
  chapel:   [['thug', 'Signal cultist', 5], ['crawler', 'Choir crawler', 4], ['hacker', 'Choir splicer', 3], ['brute', 'Deacon hulk', 2]],
  slums:    [['junkie', 'Chrome Fiend', 6], ['thinclient', 'Hijacked Thin Client', 4], ['thug', 'Alley scrapper', 3], ['gunner', 'Shanty lookout', 2], ['bomber', 'Pipe-Bomb Drone', 2]],
  refinery: [['drone', 'Arc Welder Drone', 5], ['gunner', 'Pipe-Deck Trooper', 4], ['thinclient', 'Arc Thin Client', 4], ['bomber', 'Flare-Charge Drone', 3], ['riot', 'Hazmat Shield Guard', 2]],
};
const BOSS = {
  drains: ['brute', 'THE PUMP KING'], market: ['commander', 'MADAME LANTERN'], vault: ['admin', 'ARCHIVIST-0 // ROOT'],
  foundry: ['brute', 'THE CRUCIBLE'], arcology: ['commander', 'THE GARDENER'], chapel: ['brute', 'THE BROADCAST SAINT'],
  slums: ['admin', 'ROOT // KINGPIN'], refinery: ['admin', 'THE KILOWATT WARDEN'],
};
const ELITE_WORDS = ['Overclocked', 'Chromed', 'Feral', 'Hardened', 'Volatile', 'Apex'];

export const MAX_CRATERS = 48;
export const CRATER_FLOATS = 8;

const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const angDiff = (a, b) => { const d = a - b; return Math.atan2(Math.sin(d), Math.cos(d)); };

// Precomputed rarity RGB table & hoisted pack() color constants (zero per-frame allocs)
const RARITY_RGB = RARITY.map((r) => hex(r.color));
const COL_FLASH = [1, 0.9, 0.8];
const COL_GRENADE_L = [1, 0.5, 0.15];
const COL_NAPALM = [1, 0.3, 0.08];
const COL_FRAG = [1, 0.55, 0.15];
const COL_ROOT = [0.45, 0.92, 1.0];
const COL_CORRUPT = [0.35, 1.0, 0.65];
const COL_VULN = [1.0, 0.3, 0.9];
const COL_SPAWNER = [0.95, 0.2, 1.0];
const COL_LEADER_RING = [1, 0.75, 0.15];
const COL_STIM = [0.22, 1, 0.55];
const COL_OVERDRIVE = [0.05, 0.95, 1.0];
const COL_BOMB = [1.0, 0.18, 0.65];
const COL_CHIP = [1, 0.8, 0.15];
const PACK_NEAR_R = 24;

const cmpD2 = (a, b) => a._d2 - b._d2;

function isNearAny(x, z, r, players) {
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (Math.abs(x - p.x) < r && Math.abs(z - p.z) < r) return true;
  }
  return false;
}

function minDistSq(x, z, players) {
  let m = 1e18;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const dx = x - p.x, dz = z - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < m) m = d2;
  }
  return m;
}

function sortLightIdx(idx, score, n) {
  let gap = 1;
  while (gap < n) gap = gap * 3 + 1;
  for (gap = (gap - 1) / 3; gap >= 1; gap = (gap - 1) / 3) {
    for (let i = gap; i < n; i++) {
      const k = idx[i], s = score[k];
      let j = i;
      while (j >= gap && score[idx[j - gap]] > s) {
        idx[j] = idx[j - gap];
        j -= gap;
      }
      idx[j] = k;
    }
  }
}

function makePlayerState(hero, idx) {
  return {
    idx,
    hero,
    stats: null,
    ab: {},
    atk: null,
    cd: { attack: 0, pulse: 0, nova: 0, dash: 0, lan: 0, stim: 0 },
    invuln: 0,
    dashing: null,
    dashProg: 0,
    swing: 0,
    swingDur: 0.25,
    swingKind: 0, // 0=forehand whip, 1=backhand cross, 2=overhead cleave, 3=one-hand quickhack cast, 4=gun recoil, 5=360 whirlwind spin, 6=overhand throw, 7=radial shockwave/slam, 8=LAN skyward broadcast
    comboIdx: 0,
    comboTimer: 0,
    hurtFlash: 0,
    nextCrit: false,
    healOver: null,
    shield: 0,
    shieldDelay: 0,
    reservedLan: null, // active sustained LAN aura ID reserving a % of maxEn
    buffs: [],     // [{ id, name, left, col, dr, haste, crit, thorns, slow, weaken }]
    downed: false,
    reviveProg: 0,
  };
}

export class Sim {
  constructor(ctx) {
    Object.assign(this, ctx);
    this.R = mulberry((ctx.seed || 1) ^ 0x51ed270b);
    this.enemies = []; this.shots = []; this.fx = []; this.loot = []; this.floaters = [];
    this.zones = [];   // lingering AoE fields (quarantine, static, vortex, napalm, medzone, turret)
    this.strikes = []; // delayed strikes (Orbital Ping)
    this.beams = [];   // short-lived 3D laser/arc/LAN connector beams
    this.lanAuras = []; // squad-wide active LAN packet buffs [{ id, name, ownerIdx, left, maxLeft, col, mult, buff }]
    this.time = 0;
    this.splitScreen = !!(ctx && ctx.splitScreen);
    this.depth = ctx.level ? ctx.level.depth : 0;
    this.difficulty = Math.max(0.4, Math.min(2.0, Number(ctx.difficulty) || 1.0));
    this.boss = null;
    this.flow = null; this.flowKey = ''; this.flowT = 0;
    this.grenades = [];
    this.craters = [];
    this.craterBuf = new Float32Array(MAX_CRATERS * CRATER_FLOATS);
    this.nCraters = 0;
    this.craterDirty = false;
    this.contagion = [];
    this.players = [];
    this.player = null;

    this.heroes = (ctx.heroes && ctx.heroes.length) ? ctx.heroes : [ctx.hero];
    this.pStates = this.heroes.map((h, i) => makePlayerState(h, i));
    this.scale = partyScale(this.heroes.length);
    this.refreshStats();
    for (const st of this.pStates) {
      if (st.hero.hp === null || st.hero.hp === undefined) st.hero.hp = st.stats.maxHp;
      if (st.hero.en === undefined) st.hero.en = st.stats.maxEn;
      st.shield = st.stats.shieldMax || 0;
      st.downed = st.hero.hp <= 0;
    }

    this.buf = new Float32Array(MAX_ACTORS * ACTOR_FLOATS);
    this.lightBuf = new Float32Array(MAX_DLIGHTS * DLIGHT_FLOATS);
    this.nLights = 0;
    this.count = 0;
    this.shake = 0;

    // Reusable scratch buffers for zero-allocation pack() & update()
    this._lightCap = 256;
    this._lightTmp = new Float32Array(256 * DLIGHT_FLOATS);
    this._lightScore = new Float32Array(256);
    this._lightIdx = new Int32Array(256);
    this._nearEnemies = [];
    this._nearBodies = [];
    this._alivePlayers = [];
    this._activeLeaders = [];
    this._singlePlayer = [null];
    this._flowQ = null;
    this._flowSeeds = [];
    this._flowOut = [0, 0, 0];
    this._stepOut = [0, 0];
    this._sepHead = new Int32Array(1024);
    this._sepNext = new Int32Array(128);
    this._sepCX = new Int32Array(128);
    this._sepCZ = new Int32Array(128);
    this._packPlayers = null;
    this._packN = 0;
    this._packNLights = 0;
    this._nearFn = (x, z, r) => isNearAny(x, z, r, this._packPlayers);
    this._putFn = (x, y, z, type, yaw, phase, scale, flash, col, emit, aux0, aux1, br, by, e0, e1, e2, e3, f0, f1, f2, f3) => {
      const n = this._packN;
      if (n >= MAX_ACTORS) return;
      const B = this.buf, o = n * ACTOR_FLOATS;
      B[o] = x; B[o + 1] = y; B[o + 2] = z; B[o + 3] = type;
      B[o + 4] = yaw; B[o + 5] = phase; B[o + 6] = scale; B[o + 7] = flash;
      B[o + 8] = col[0]; B[o + 9] = col[1]; B[o + 10] = col[2]; B[o + 11] = emit;
      B[o + 12] = aux0; B[o + 13] = aux1; B[o + 14] = br; B[o + 15] = by;
      if (e0 !== undefined) { B[o + 16] = e0; B[o + 17] = e1; B[o + 18] = e2; B[o + 19] = e3; }
      if (f0 !== undefined) { B[o + 20] = f0; B[o + 21] = f1; B[o + 22] = f2; B[o + 23] = f3; }
      this._packN = n + 1;
    };
    this._lightFn = (x, y, z, radius, col, inten) => {
      if (inten <= 0.01 || !isNearAny(x, z, PACK_NEAR_R, this._packPlayers)) return;
      const i = this._packNLights;
      if (i >= this._lightCap) {
        const nextCap = this._lightCap * 2;
        const nt = new Float32Array(nextCap * DLIGHT_FLOATS);
        nt.set(this._lightTmp);
        const ns = new Float32Array(nextCap);
        ns.set(this._lightScore);
        const ni = new Int32Array(nextCap);
        ni.set(this._lightIdx);
        this._lightCap = nextCap;
        this._lightTmp = nt;
        this._lightScore = ns;
        this._lightIdx = ni;
      }
      const o = i * DLIGHT_FLOATS, tmp = this._lightTmp;
      tmp[o] = x; tmp[o + 1] = y; tmp[o + 2] = z; tmp[o + 3] = radius;
      tmp[o + 4] = col[0]; tmp[o + 5] = col[1]; tmp[o + 6] = col[2]; tmp[o + 7] = inten;
      this._lightScore[i] = minDistSq(x, z, this._packPlayers) - radius * radius;
      this._lightIdx[i] = i;
      this._packNLights = i + 1;
    };

    this.phys = new Physics({ nav: ctx.nav, floorY: ctx.floorY, specs: ctx.bodies || [], sim: this });
    this.royale = ctx.royale ? {
      wave: 0,
      state: 'intermission', // 'intermission' | 'active'
      timer: 2.2,
      spawnT: 0,
      pending: [],
      kills: 0,
      totalWave: 0,
      bossWave: false,
      spawns: ctx.royale.spawns || [[0, 22], [22, 0], [0, -22], [-22, 0]],
      supplyPos: ctx.royale.supplyPos || [0, -1.6],
    } : null;
    this.arcade = ctx.arcade ? {
      floor: ctx.arcade.floor || 1,
      score: ctx.arcade.score || 0,
      combo: 0,
      comboT: 0,
      bestCombo: ctx.arcade.bestCombo || 0,
      kills: ctx.arcade.kills || 0,
      spawnersLeft: 0,
    } : null;
    if (ctx.layout) {
      if (this.arcade) this.populateArcade();
      else this.populate();
    }
  }

  get hero() { return this.pStates[0].hero; }
  set hero(h) { if (this.pStates && this.pStates[0]) this.pStates[0].hero = h; }
  get stats() { return this.pStates[0].stats; }
  get ab() { return this.pStates[0].ab; }
  get atk() { return this.pStates[0].atk; }
  get cd() { return this.pStates[0].cd; }
  get invuln() { return this.pStates[0].invuln; }
  set invuln(v) { this.pStates[0].invuln = v; }
  get dashing() { return this.pStates[0].dashing; }
  set dashing(v) { this.pStates[0].dashing = v; }
  get swing() { return this.pStates[0].swing; }
  set swing(v) { this.pStates[0].swing = v; }
  get hurtFlash() { return this.pStates[0].hurtFlash; }
  set hurtFlash(v) { this.pStates[0].hurtFlash = v; }
  get nextCrit() { return this.pStates[0].nextCrit; }
  set nextCrit(v) { this.pStates[0].nextCrit = v; }

  stateOf(p) {
    if (p && p.hero && p.stats) return p;
    if (typeof p === 'number') return this.pStates[p] || this.pStates[0];
    if (p && typeof p.idx === 'number' && this.pStates[p.idx]) return this.pStates[p.idx];
    return this.pStates[0];
  }

  syncParty(heroes) {
    this.heroes = heroes;
    this.scale = partyScale(heroes.length);
    const next = [];
    for (let i = 0; i < heroes.length; i++) {
      const existing = this.pStates.find((s) => s.hero === heroes[i]);
      if (existing) {
        existing.idx = i;
        next.push(existing);
      } else {
        const st = makePlayerState(heroes[i], i);
        this.refreshState(st);
        if (st.hero.hp === null || st.hero.hp === undefined) st.hero.hp = st.stats.maxHp;
        if (st.hero.en === undefined) st.hero.en = st.stats.maxEn;
        st.shield = st.stats.shieldMax || 0;
        st.downed = st.hero.hp <= 0;
        next.push(st);
      }
    }
    this.pStates = next;
    this.refreshStats();
  }

  // Compute live combat bonuses from active squad LAN auras + personal buffs + zones!
  liveMods(st) {
    let m = st._lm;
    if (!m) m = st._lm = { dmg: 0, haste: 0, move: 0, crit: 0, critDmg: 0, armorPct: 0, dr: 0, regen: 0, enRegen: 0, cdr: 0, dodge: 0, leech: 0, thorns: 0, slow: 0, weaken: 0 };
    else {
      m.dmg = 0; m.haste = 0; m.move = 0; m.crit = 0; m.critDmg = 0;
      m.armorPct = 0; m.dr = 0; m.regen = 0; m.enRegen = 0; m.cdr = 0;
      m.dodge = 0; m.leech = 0; m.thorns = 0; m.slow = 0; m.weaken = 0;
    }
    const auras = this.lanAuras;
    for (let i = 0; i < auras.length; i++) {
      const a = auras[i];
      if (a.left <= 0) continue;
      const k = a.mult || 1;
      const bf = a.buff;
      if (bf) {
        for (const key in bf) {
          if (key in m) m[key] += bf[key] * k;
        }
      }
    }
    const buffs = st.buffs;
    for (let i = 0; i < buffs.length; i++) {
      const b = buffs[i];
      if (b.left <= 0) continue;
      if (b.dr) m.dr += b.dr;
      if (b.haste) m.haste += b.haste;
      if (b.move) m.move += b.move;
      if (b.dmgBoost) m.dmg += b.dmgBoost;
      if (b.crit) m.crit += b.crit;
      if (b.thorns) m.thorns += b.thorns;
      if (b.slow) m.slow = Math.max(m.slow, b.slow);
      if (b.weaken) m.weaken = Math.max(m.weaken, b.weaken);
    }
    // Check if standing in a friendly Quarantine dome
    const pl = this.players[st.idx];
    if (pl) {
      const zones = this.zones;
      for (let i = 0; i < zones.length; i++) {
        const z = zones[i];
        if (z.kind === 'quarantine' && Math.hypot(pl.x - z.x, pl.z - z.z) <= z.r) {
          m.dr += z.dr || 25;
        }
      }
    }
    m.dr = Math.min(65, m.dr);
    return m;
  }

  explodeBarrel(b) {
    const R = 4.2, dmg = Math.round(32 + this.depth * 9);
    this.fx.push({ kind: 'nova', mode: RM_WAVE, x: b.x, z: b.z, yaw: 0, r: 0.4, t: 0, life: 0.45, col: [1, 0.48, 0.14], emit: 7, max: R });
    this.phys.blast(b.x, b.y + 0.5, b.z, R, dmg, 340, 'blast');
    this.phys.fx.push({ kind: 'fireball', x: b.x, y: b.y + 0.4, z: b.z, t: 0, life: 0.55, r: 2.0 });
    this.phys.light(b.x, b.y + 1, b.z, 14, [1, 0.52, 0.16], 5, 0.55);
    this.crater(b.x, b.z, 1.85);
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - b.x, dz = e.z - b.z, d = Math.hypot(dx, dz);
      if (d < R + e.r) this.damage(e, Math.round(dmg * (1 - 0.5 * d / (R + e.r))), false, dx / (d || 1), dz / (d || 1), 9, false, this.pStates[0]);
    }
    for (const p of this.players) {
      const pd = Math.hypot(p.x - b.x, p.z - b.z);
      if (pd < R * 0.7) this.hurtPlayer(Math.round(dmg * 0.45 * (1 - pd / R)), p);
    }
    this.events('nova', { n: 1, id: 'barrel', x: b.x, z: b.z });
  }

  reservedPctOf(st) {
    if (!st || st.downed || !st.reservedLan) return 0;
    const ab = st.ab && st.ab.lan;
    if (!ab || ab.id !== st.reservedLan || !ab.reservePct) return 0;
    return Math.min(0.75, ab.reservePct);
  }
  usableMaxEn(st) {
    if (!st || !st.stats) return 1;
    return Math.max(1, st.stats.maxEn * (1 - this.reservedPctOf(st)));
  }

  refreshState(st) {
    const S = heroStats(st.hero);
    st.stats = S;
    st.ab = {};
    for (const s of SKILL_SLOTS) st.ab[s] = abilityStats(abilityId(st.hero, s), S);
    st.atk = attackStats(S);
    // If player swapped away from a reserved LAN skill, release its reservation cleanly
    if (st.reservedLan && (!st.ab.lan || st.ab.lan.id !== st.reservedLan || !st.ab.lan.reservePct)) {
      st.reservedLan = null;
      this.lanAuras = this.lanAuras.filter((a) => !(a.reserved && a.ownerIdx === st.idx));
    }
    if (st.hero.hp !== null && st.hero.hp !== undefined) st.hero.hp = Math.min(st.hero.hp, S.maxHp);
    if (st.hero.en !== undefined) st.hero.en = Math.min(st.hero.en, this.usableMaxEn(st));
    if (st.shield > (S.shieldMax || 0) * 1.6 + S.maxHp * 0.5) st.shield = Math.max(S.shieldMax || 0, S.maxHp * 0.5);
  }
  refreshStats(idx) {
    if (typeof idx === 'number' && this.pStates[idx]) {
      this.refreshState(this.pStates[idx]);
      return;
    }
    for (const st of this.pStates) this.refreshState(st);
  }

  setDifficulty(next) {
    const d = Math.max(0.4, Math.min(2.0, +(Number(next) || 1.0).toFixed(2)));
    this.difficulty = d;
    const dmgM = Math.pow(d, 0.85);
    const xpM = 1 + Math.max(0, d - 1) * 0.25;
    for (const e of this.enemies) {
      if (e.dying || !e.baseMaxHp) continue;
      const frac = e.maxHp > 0 ? Math.max(0, Math.min(1, e.hp / e.maxHp)) : 1;
      e.maxHp = Math.max(5, Math.round(e.baseMaxHp * d));
      e.hp = Math.max(1, Math.round(e.maxHp * frac));
      e.dmg = e.baseDmg * dmgM;
      e.armor = e.baseArmor * d;
      e.xp = Math.round(e.baseXp * xpM);
    }
  }

  partyLuck(base = 0) {
    let bestFind = 0;
    for (const st of this.pStates) bestFind = Math.max(bestFind, st.stats ? st.stats.find : 0);
    return base + bestFind / 80 + this.scale.luckBonus + Math.max(0, this.difficulty - 1) * 0.25;
  }

  pickDropClass() {
    const h = this.heroes[Math.floor(this.R() * this.heroes.length)] || this.heroes[0];
    return h ? h.cls : 'ronin';
  }

  // ------------------------------------------------------------ spawning (Squad Leaders + Packs!)
  populate() {
    const L = this.layout, T = LV.T, R = this.R, d = this.depth;
    const sc = this.scale;
    const squads = SQUAD_TEMPLATES[this.level.theme] || SQUAD_TEMPLATES.drains;
    const roster = ROSTER[this.level.theme] || ROSTER.drains;
    const wsum = roster.reduce((a, r) => a + r[2], 0);
    const pick = () => { let x = R() * wsum; for (const r of roster) { x -= r[2]; if (x <= 0) return r; } return roster[0]; };
    const bossLevel = this.level.inAct === this.level.actLength - 1;
    const free = (room) => room.tiles.filter(([x, z]) => !L.blocked[z * L.W + x]);
    const enT = L.entrance.tile;
    let squadId = 1;

    for (const room of L.live || L.rooms) {
      if (!room.tiles || !room.tiles.length) continue;
      if (room.role === 'entrance') continue;
      const tiles = free(room).filter(([x, z]) => Math.hypot(x - enT[0], z - enT[1]) > 7);
      if (!tiles.length) continue;
      let packs = 1 + Math.floor(room.tiles.length / 55) + (room.role === 'hall' ? 1 : 0);
      if (sc.players >= 2 && room.tiles.length > 45 && R() < 0.35 * (sc.players - 1)) packs++;
      if (room.role === 'exit' && bossLevel) packs = 0;

      for (let k = 0; k < packs; k++) {
        const [cx, cz] = tiles[Math.floor(R() * tiles.length)];
        const near = tiles.filter(([x, z]) => Math.abs(x - cx) + Math.abs(z - cz) <= 4);
        const pool = near.length >= 3 ? near : tiles;
        const tpl = squads[Math.floor(R() * squads.length)];
        const sid = squadId++;
        const isEliteLeader = (room.role === 'vault' && k === 0) || R() < 0.16 + d * 0.006 + sc.eliteBonus;

        // Spawn the Squad Leader!
        const [lx, lz] = pool[Math.floor(R() * pool.length)];
        const leaderArch = tpl.leader[0];
        this.spawn(leaderArch, tpl.leader[1], (lx + 0.25 + R() * 0.5) * T, (lz + 0.25 + R() * 0.5) * T, {
          leader: true,
          elite: isEliteLeader,
          pack: sid,
        });

        // Spawn the Leader's minion pack (balanced density & party scaling)
        for (const [mArch, mName, lo, hi] of tpl.minions) {
          const baseN = Math.max(1, lo - 1 + Math.floor(R() * Math.max(1, hi - lo + 1)) + (d >= 10 && R() < 0.3 ? 1 : 0));
          const count = Math.max(1, Math.round(baseN * sc.countMult));
          for (let m = 0; m < count; m++) {
            const [tx, tz] = pool[Math.floor(R() * pool.length)];
            this.spawn(mArch, mName, (tx + 0.2 + R() * 0.6) * T, (tz + 0.2 + R() * 0.6) * T, {
              pack: sid,
            });
          }
        }
      }
    }

    // Denser than original (26+2d) without turning corridors into walls
    const cap = Math.min(105, Math.round((36 + d * 2.5) * sc.capMult));
    if (this.enemies.length > cap) {
      for (let i = this.enemies.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [this.enemies[i], this.enemies[j]] = [this.enemies[j], this.enemies[i]]; }
      this.enemies.sort((a, b) => ((b.elite ? 2 : 0) + (b.leader ? 1 : 0)) - ((a.elite ? 2 : 0) + (a.leader ? 1 : 0)));
      this.enemies.length = cap;
    }

    if (bossLevel) {
      const ex = L.exit.tile;
      const [base, name] = BOSS[this.level.theme] || BOSS.drains;
      const room = L.rooms[L.exit.room];
      const tiles = free(room).filter(([x, z]) => Math.hypot(x - ex[0], z - ex[1]) > 2.5);
      const [bx, bz] = tiles.length ? tiles[Math.floor(tiles.length / 2)] : [ex[0], ex[1] + 2];
      this.boss = this.spawn(base, name, (bx + 0.5) * T, (bz + 0.5) * T, { boss: true, leader: true, pack: -1 });
      for (let i = 0; i < sc.bossEscorts; i++) {
        const [tx, tz] = tiles[Math.floor(R() * tiles.length)] || [bx, bz];
        const r = pick();
        this.spawn(r[0], r[1], (tx + 0.5) * T, (tz + 0.5) * T, { elite: sc.players >= 2 && i === 0, pack: -1 });
      }
    }
  }

  populateArcade() {
    const L = this.layout, T = LV.T, R = this.R, sc = this.scale;
    const free = (r) => r.tiles.filter(([x, z]) => !L.blocked[z * L.W + x]);
    const pool = ROSTER[this.level.theme] || ROSTER.drains;
    const pick = () => {
      const tot = pool.reduce((a, p) => a + p[2], 0);
      let x = R() * tot;
      for (const p of pool) { x -= p[2]; if (x <= 0) return p; }
      return pool[0];
    };
    const fl = this.arcade.floor;
    const bossFloor = fl % 3 === 0;
    let pods = 0;

    for (const r of L.live) {
      if (r.role === 'entrance') continue;
      const tiles = free(r);
      if (tiles.length < 2) continue;
      // Place 1-2 destructible Gauntlet Spawner Pods in non-entrance rooms!
      const nPods = r.role === 'hall' || tiles.length > 26 ? 2 : 1;
      for (let k = 0; k < nPods && pods < Math.round((8 + fl * 1.2) * sc.capMult); k++) {
        const [tx, tz] = tiles[Math.floor(((k + 0.5) / nPods) * tiles.length)];
        const pod = this.spawn('spawner', 'NEXUS POD', (tx + 0.5) * T, (tz + 0.5) * T, { pack: -1 });
        if (pod) {
          pod.cd = 1.6 + R() * 2.2;
          pods++;
        }
      }
      // Initial beat-'em-up fodder swarm in each room
      const nMob = Math.min(tiles.length, Math.round((3 + R() * 3) * sc.countMult));
      for (let i = 0; i < nMob; i++) {
        const [tx, tz] = tiles[Math.floor(R() * tiles.length)];
        const e = pick();
        const elite = fl >= 2 && R() < 0.08 + sc.eliteBonus;
        this.spawn(e[0], e[1], (tx + 0.5) * T, (tz + 0.5) * T, { elite, pack: r.id });
      }
      // Scatter walk-over Food / Score pickups in rooms!
      if (R() < 0.55) {
        const [tx, tz] = tiles[Math.floor(R() * tiles.length)];
        this.drop((tx + 0.5) * T, (tz + 0.5) * T, R() < 0.5 ? 'food' : 'score', 150);
      }
    }
    this.arcade.spawnersLeft = pods;

    if (bossFloor) {
      const ex = L.exit.tile;
      const [base, name] = BOSS[this.level.theme] || BOSS.drains;
      const room = L.rooms[L.exit.room];
      const tiles = free(room).filter(([x, z]) => Math.hypot(x - ex[0], z - ex[1]) > 2.5);
      const [bx, bz] = tiles.length ? tiles[Math.floor(tiles.length / 2)] : [ex[0], ex[1] + 2];
      this.boss = this.spawn(base, name, (bx + 0.5) * T, (bz + 0.5) * T, { boss: true, leader: true, pack: -1 });
    }
  }

  spawn(arch, name, x, z, o = {}) {
    const A = ARCH[arch] || ARCH.thug, d = this.depth, sc = this.scale;
    const th = this.theme.look;
    const lvl = d + 1;
    // Snappy, heroic base curve (backed down from punishing early floors; Difficulty slider scales up to 2.0x)
    const depthHp = 1 + d * 0.28 + d * d * 0.006;
    const depthDmg = 1 + d * 0.13;
    const arcMult = this.arcade && !o.boss && !A.spawner ? 0.76 : 1.0;
    let hp = A.hp * depthHp * arcMult * (o.boss ? sc.bossHpMult : sc.hpMult);
    let dmg = A.dmg * depthDmg * (this.arcade ? 0.85 : 1.0) * sc.dmgMult;
    let armor = (A.armor || 0) + d * 1.6;
    let scale = A.spawner ? 1.35 : 1, xp = A.xp * (1 + d * 0.55), label = name;

    // Distinct archetype base colors
    let col = [1, 0.16, 0.24];
    if (A.spawner) col = [0.95, 0.18, 0.95];
    else if (A.admin) col = [0.06, 0.92, 1.0];
    else if (A.thinClient) col = [0.18, 0.96, 0.72];
    else if (A.junkie) col = [0.66, 1.0, 0.12];
    else if (A.sniper) col = [1, 0.08, 0.12];
    else if (A.hacker) col = [0.68, 0.25, 1.0];
    else if (A.frontShield) col = [0.25, 0.65, 1.0];
    else if (A.bomber) col = [1.0, 0.42, 0.08];
    else if (A.leader) col = [1.0, 0.72, 0.12];

    const isLeader = !!(o.leader || A.leader);
    if (o.boss) {
      hp *= 7.2; dmg *= 1.35; armor += 12;
      scale = arch === 'drone' ? 2.6 : 1.72; xp *= 10;
      col = A.admin ? [0.06, 0.95, 1.0] : hex(th.accent === '#ffffff' ? th.neon[0] : th.accent);
    } else if (o.elite) {
      hp *= 1.85; dmg *= 1.16; armor += 5; scale = Math.max(scale, 1.26); xp *= 3.0;
      col = A.admin ? [0.15, 1.0, 0.92] : [1.0, 0.85, 0.2];
      label = `${ELITE_WORDS[Math.floor(this.R() * ELITE_WORDS.length)]} ${name}`;
    } else if (isLeader) {
      hp *= 1.38; dmg *= 1.10; armor += 3; scale = Math.max(scale, 1.16); xp *= 2.1;
      if (!A.admin) col = [1.0, 0.68, 0.14];
    }
    const packId = (o.pack !== undefined && o.pack >= 0) ? o.pack : (A.admin ? 900 + Math.floor(this.R() * 900) : o.pack);
    const baseMaxHp = Math.max(5, Math.round(hp));
    const baseDmg = dmg;
    const baseArmor = armor;
    const baseXp = Math.round(xp);
    const diff = this.difficulty || 1.0;
    hp = Math.max(5, Math.round(baseMaxHp * diff));
    dmg = baseDmg * Math.pow(diff, 0.85);
    armor = baseArmor * diff;
    xp = Math.round(baseXp * (1 + Math.max(0, diff - 1) * 0.25));
    if (!this.nav.fits(x, z, A.r * scale)) {
      const c = this.nav.nearest(x, z, 4);
      if (!c) return null;
      [x, z] = this.nav.center(c[0], c[1]);
    }
    const e = {
      arch, A, name: label, lvl, x, z, yaw: this.R() * 6.28, phase: this.R() * 10, speed01: 0,
      hp, maxHp: hp, dmg, armor, xp, baseMaxHp, baseDmg, baseArmor, baseXp, scale, col, r: A.r * scale,
      elite: !!o.elite, boss: !!o.boss, leader: isLeader, pack: packId,
      state: 'idle', t: 0, cd: 0.45 + this.R() * 0.8, flash: 0, kx: 0, kz: 0, aggroT: this.R() * 0.3, dying: 0,
      strafe: this.R() < 0.5 ? 1 : -1, burstLeft: 0,
      // Status debuffs
      stun: 0, root: 0, slow: 0, slowAmt: 0, vuln: 0, vulnAmt: 0, shred: 0, shredAmt: 0, weaken: 0, weakenAmt: 0,
      burn: 0, burnDps: 0, burnOwner: 0,
      corrupt: 0, corruptDps: 0, corruptOwner: 0,
      bleed: 0, bleedDps: 0, bleedOwner: 0,
      leaderBuffed: false,
      adminLinked: false,
      orphaned: false,
      provisionCd: 4.5 + this.R() * 2.5,
      stimRush: 0,
      stimUsed: false,
      zigPhase: this.R() * 6.28,
    };
    this.enemies.push(e);
    return e;
  }

  // ------------------------------------------------------------ multi-source flow field
  updateFlow(alivePlayers) {
    const nav = this.nav;
    if (!alivePlayers.length) return;
    const seeds = this._flowSeeds;
    seeds.length = 0;
    const ox = nav.ox, oz = nav.oz, cell = nav.cell, W = nav.w, H = nav.h;
    let key = '';
    for (let i = 0; i < alivePlayers.length; i++) {
      const p = alivePlayers[i];
      const cx = Math.floor((p.x - ox) / cell);
      const cz = Math.floor((p.z - oz) / cell);
      if (cx < 0 || cz < 0 || cx >= W || cz >= H || nav.walk[cz * W + cx] !== 1) continue;
      const ci = cz * W + cx;
      seeds.push(ci);
      key += ci + ',';
    }
    this.flowT -= 1;
    if (key === this.flowKey && this.flowT > 0) return;
    this.flowKey = key; this.flowT = 12;
    const N = W * H;
    if (!this.flow || this.flow.length !== N) this.flow = new Float32Array(N);
    const f = this.flow;
    f.fill(1e9);
    if (!seeds.length) return;
    let q = this._flowQ;
    if (!q || q.length < N * 2) {
      q = this._flowQ = new Int32Array(Math.max(1024, N * 2));
    }
    let tail = 0;
    for (let i = 0; i < seeds.length; i++) {
      const ci = seeds[i];
      if (f[ci] > 0) { f[ci] = 0; q[tail++] = ci; }
    }
    const walk = nav.walk;
    for (let h = 0; h < tail; h++) {
      const k = q[h], x = k % W, z = (k / W) | 0, g = f[k];
      if (g > 70) continue;
      for (let dz = -1; dz <= 1; dz++) {
        const nz = z + dz;
        if (nz < 0 || nz >= H) continue;
        const rowN = nz * W, rowZ = z * W;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dz) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= W) continue;
          const nk = rowN + nx;
          if (walk[nk] !== 1) continue;
          if (dx && dz && (walk[rowZ + nx] !== 1 || walk[rowN + x] !== 1)) continue;
          const ng = g + (dx && dz ? 1.414 : 1);
          if (ng < f[nk] - 1e-3) {
            f[nk] = ng;
            if (tail >= q.length) {
              const nq = new Int32Array(q.length * 2);
              nq.set(q);
              q = this._flowQ = nq;
            }
            q[tail++] = nk;
          }
        }
      }
    }
  }
  flowDir(x, z) {
    const nav = this.nav, f = this.flow;
    if (!f) return null;
    const ox = nav.ox, oz = nav.oz, cell = nav.cell, W = nav.w, H = nav.h, walk = nav.walk;
    const cx = Math.floor((x - ox) / cell), cz = Math.floor((z - oz) / cell);
    let bnx = -1, bnz = -1;
    let bv = (cx >= 0 && cz >= 0 && cx < W && cz < H && walk[cz * W + cx] === 1) ? f[cz * W + cx] : 1e9;
    for (let dz = -1; dz <= 1; dz++) {
      const nz = cz + dz;
      if (nz < 0 || nz >= H) continue;
      const rowN = nz * W, rowZ = cz * W;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= W) continue;
        const nk = rowN + nx;
        if (walk[nk] !== 1) continue;
        if (dx && dz && (walk[rowZ + nx] !== 1 || walk[rowN + cx] !== 1)) continue;
        const v = f[nk];
        if (v < bv) { bv = v; bnx = nx; bnz = nz; }
      }
    }
    if (bnx < 0) return null;
    const dx = (ox + (bnx + 0.5) * cell) - x, dz = (oz + (bnz + 0.5) * cell) - z;
    const l = Math.hypot(dx, dz) || 1;
    const out = this._flowOut;
    out[0] = dx / l; out[1] = dz / l; out[2] = bv;
    return out;
  }

  // ------------------------------------------------------------ damage / status helpers
  rollDamage(k = 1, forceCrit = false, st = this.pStates[0]) {
    const s = st.stats;
    const lm = this.liveMods(st);
    const dmgMult = Math.max(0.4, (1 + lm.dmg / 100) * (1 - lm.weaken / 100));
    let v = (s.dmgRange[0] + this.R() * (s.dmgRange[1] - s.dmgRange[0])) * k * dmgMult;
    const critChance = Math.min(85, s.crit + lm.crit);
    const crit = forceCrit || this.R() * 100 < critChance;
    if (crit) v *= 1 + (s.critDmg + lm.critDmg) / 100;
    return { v: Math.max(1, Math.round(v)), crit };
  }
  abDamage(ab, k = 1, st = this.pStates[0]) { return this.rollDamage((ab.mult || 0) * k, false, st); }

  shouldTether() { return !this.splitScreen; }

  inputMenuOpen(player, inputObj) {
    if (inputObj && typeof inputObj.menuOpen === 'boolean') return inputObj.menuOpen;
    if (player && typeof player.menuOpen === 'boolean') return player.menuOpen;
    if (player && player.input && typeof player.input.menuOpen === 'boolean') return player.input.menuOpen;
    return null;
  }

  isMenuOpen(player, inputObj) {
    const explicit = this.inputMenuOpen(player, inputObj);
    if (explicit !== null) return explicit;
    const st = player ? this.stateOf(player) : null;
    return !!(st && st.menuOpen);
  }

  canUse(slot, p) {
    const st = this.stateOf(p);
    if (this.isMenuOpen(p)) return false;
    const ab = slot === 'stim' ? { cost: 0 } : st.ab[slot];
    if (!ab) return false;
    if (ab.reservePct) return !st.downed && st.cd[slot] <= 0 && st.hero.hp > 0;
    return !st.downed && st.cd[slot] <= 0 && st.hero.en >= (ab.cost || 0) && st.hero.hp > 0;
  }
  spend(slot, st) {
    const ab = st.ab[slot];
    const lm = this.liveMods(st);
    const extraCdr = Math.min(0.3, (lm.cdr || 0) / 100);
    st.cd[slot] = Math.max(0.15, ab.cd * (1 - extraCdr));
    st.hero.en -= ab.cost;
    return ab;
  }
  nearestEnemyTo(x, z, r, skip) {
    let best = null, bd = r;
    for (const e of this.enemies) {
      if (e.dying || (skip && skip.has(e))) continue;
      const d = Math.hypot(e.x - x, e.z - z) - e.r;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }
  applyDebuffs(e, ab, hitDmg, st) {
    if (!e || e.dying || !ab) return;
    const dm = ab.durMult || 1;
    const dotM = ab.dotMult || 1;
    if (ab.stun) e.stun = Math.max(e.stun || 0, ab.stun * (e.boss ? 0.5 : 1));
    if (ab.root) e.root = Math.max(e.root || 0, ab.root * (e.boss ? 0.45 : 1));
    if (ab.slow) {
      e.slow = Math.max(e.slow || 0, (ab.slowDur || 3.0) * dm);
      e.slowAmt = Math.max(e.slowAmt || 0, ab.slow);
    }
    if (ab.vuln) {
      e.vuln = Math.max(e.vuln || 0, (ab.vulnDur || 5.0) * dm);
      e.vulnAmt = Math.max(e.vulnAmt || 0, ab.vuln);
    }
    if (ab.shred) {
      e.shred = Math.max(e.shred || 0, (ab.shredDur || 5.0) * dm);
      e.shredAmt = Math.max(e.shredAmt || 0, ab.shred);
    }
    if (ab.weaken) {
      e.weaken = Math.max(e.weaken || 0, (ab.weakenDur || 4.0) * dm);
      e.weakenAmt = Math.max(e.weakenAmt || 0, ab.weaken);
    }
    if (ab.corrupt && hitDmg > 0) {
      const dur = (ab.corruptDur || 3.5) * dm;
      e.corrupt = Math.max(e.corrupt || 0, dur);
      e.corruptDps = Math.max(e.corruptDps || 0, (hitDmg * ab.corrupt * dotM) / 2.2);
      e.corruptOwner = st.idx;
    }
    if (ab.bleed && hitDmg > 0) {
      const dur = (ab.bleedDur || 3.0) * dm;
      e.bleed = Math.max(e.bleed || 0, dur);
      e.bleedDps = Math.max(e.bleedDps || 0, (hitDmg * ab.bleed * dotM) / 2.2);
      e.bleedOwner = st.idx;
    }
    if (ab.purge) {
      e.leaderBuffed = false;
      if (e.state === 'wind') { e.state = 'chase'; e.tell = 0; e.cd = Math.max(e.cd, 1.2); }
      this.floaters.push({ x: e.x, y: (e.A.by + 1.1) * e.scale, z: e.z, text: 'PURGED', col: '#40ffd0', t: 0.1 });
    }
  }
  addBeam(x0, y0, z0, x1, y1, z1, col, r = 0.06, life = 0.22, emit = 8) {
    this.beams.push({ x0, y0, z0, x1, y1, z1, col, r, t: 0, life, emit });
  }
  grantShield(st, amt) {
    if (st.downed || amt <= 0) return;
    const cap = (st.stats.shieldMax || 0) + st.stats.maxHp * 0.55;
    st.shield = Math.min(cap, st.shield + amt);
  }
  addBuff(st, buff) {
    const idx = st.buffs.findIndex((b) => b.id === buff.id);
    if (idx >= 0) st.buffs[idx] = buff;
    else st.buffs.push(buff);
  }

  // ------------------------------------------------------------ basic attack
  attack(player, yaw, target) {
    const st = this.stateOf(player);
    if (st.downed || st.cd.attack > 0 || st.hero.hp <= 0 || this.isMenuOpen(player)) return false;
    const S = st.stats, W = S.weapon;
    const lm = this.liveMods(st);
    const hasteFactor = 1 + (lm.haste || 0) / 100;
    st.cd.attack = Math.max(0.12, S.attackTime / Math.max(0.5, hasteFactor));
    player.yaw = yaw;
    st.swing = 1;
    if (W.ranged) {
      const isDeckCast = W.wt === 'deck' || W.wt === 'scan';
      st.swingKind = isDeckCast ? 3 : 4;
      st.swingDur = isDeckCast ? 0.32 : Math.max(0.18, Math.min(0.28, st.cd.attack * 0.92));
    } else if (W.aoe360 > 0 || W.wt === 'blunt') {
      st.swingKind = 2;
      st.swingDur = Math.max(0.36, Math.min(0.48, st.cd.attack * 1.02));
    } else {
      st.comboIdx = st.comboTimer > 0 ? (st.comboIdx + 1) % 3 : 0;
      st.comboTimer = 1.25;
      st.swingKind = st.comboIdx;
      st.swingDur = st.comboIdx === 2 ? Math.max(0.36, Math.min(0.46, st.cd.attack * 1.04)) : Math.max(0.26, Math.min(0.35, st.cd.attack * 0.94));
    }
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    if (W.ranged) {
      const crit = st.nextCrit; st.nextCrit = false;
      const deck = W.wt === 'deck', scan = W.wt === 'scan';
      const pellets = W.pellets || 1;
      const spread = W.spread || 0;
      const sp = W.splash ? (scan ? 19 : 20) : (deck ? 21 : scan ? 27 : pellets > 1 ? 30 : 35);
      const shape = W.splash ? (scan ? SH_SCAN : SH_ROCKET)
        : W.chains ? SH_ARC
        : deck ? SH_VIRUS
        : scan ? SH_SCAN
        : SH_TRACER;
      const shotCol = st.idx > 0 ? PLAYER_RGB[st.idx] : (deck ? [0.25, 0.98, 0.95] : scan ? [0.25, 1, 0.6] : W.splash ? [1, 0.55, 0.2] : [1, 0.85, 0.45]);
      const basePierce = (W.pierce || 0) + (deck ? 0 : (S.mods['gun.pierce'] || 0));
      for (let i = 0; i < pellets; i++) {
        const a = pellets > 1 ? yaw + (i - (pellets - 1) / 2) * (spread / Math.max(1, pellets - 1)) + (this.R() - 0.5) * 0.03 : yaw;
        const ax = Math.sin(a), az = Math.cos(a);
        const r = this.rollDamage(1, crit, st);
        this.shots.push({
          x: player.x + ax * 0.6, z: player.z + az * 0.6, y: 1.25, vx: ax * sp, vz: az * sp,
          life: (S.reach + 1) / sp, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: shotCol,
          pierce: basePierce,
          blastR: W.splash || 0,
          chain: W.chains || 0,
          falloff: 0.72,
          wide: W.wide || 0,
          home: deck ? (target && !target.dying ? target : this.coneTarget(player, a, S.reach)) : null,
          shape, small: !deck && !scan && !W.splash,
        });
      }
      this.fx.push({ kind: 'spark', x: player.x + fx * 0.7, z: player.z + fz * 0.7, y: 1.25, r: W.splash ? 0.22 : 0.12, t: 0, life: 0.09, col: shotCol, emit: 6 });
      const snd = (pellets > 1 && !scan) ? 'shotgun'
        : (pellets > 1 && scan) ? 'wideband'
        : W.chains ? 'arc_chain'
        : (W.splash && !scan) ? 'plasma'
        : scan ? 'scan'
        : deck ? 'deck'
        : 'gun';
      this.events('attack', { kind: snd, x: player.x, z: player.z, idx: st.idx });
      return true;
    }
    const is360 = W.aoe360 > 0;
    const reach = is360 ? W.aoe360 : (S.reach + 0.3);
    const cone = is360 ? Math.PI : 1.15 * (1 + (S.mods['atk.arc'] || 0) / 100);
    const arcCol = st.idx > 0 ? PLAYER_RGB[st.idx] : (is360 ? [1, 0.72, 0.25] : [0.6, 0.95, 1]);
    if (is360) {
      this.fx.push({ kind: 'nova', mode: RM_WAVE, x: player.x, z: player.z, yaw: 0, r: 0.4, t: 0, life: 0.26, col: arcCol, emit: 6, max: reach });
      this.events('attack', { kind: 'grav_maul', x: player.x, z: player.z, idx: st.idx });
    } else {
      this.fx.push({ kind: 'arc', mode: RM_WAVE, x: player.x, z: player.z, yaw, r: 1.9 * reach / 2.5, arc: 0.36 * cone / 1.15, t: 0, life: 0.16, col: arcCol, emit: 5, y: 0 });
      this.events('attack', { kind: W.wt === 'blunt' ? 'blunt' : 'blade', x: player.x, z: player.z, idx: st.idx });
    }
    let hit = 0;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - player.x, dz = e.z - player.z, d = Math.hypot(dx, dz);
      if (d > reach + e.r) continue;
      if (!is360 && d > 0.8 && Math.abs(angDiff(Math.atan2(dx, dz), yaw)) > cone) continue;
      const r = this.rollDamage(1, false, st);
      this.damage(e, r.v, r.crit, dx / (d || 1), dz / (d || 1), is360 ? 5.5 : 3, false, st);
      if (S.mods.bleed) {
        e.bleed = Math.max(e.bleed || 0, 2.5);
        e.bleedDps = Math.max(e.bleedDps || 0, (r.v * S.mods.bleed / 100) / 2.2);
        e.bleedOwner = st.idx;
      }
      hit++;
    }
    const r = this.rollDamage(1, false, st);
    hit += this.phys.swing(player.x, player.z, yaw, reach - 0.2, cone, r.v, is360 ? 115 : 75);
    if (hit) this.events('hit', { n: hit, idx: st.idx });
    return true;
  }

  coneTarget(player, yaw, range) {
    let best = null, bs = 1e9;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - player.x, dz = e.z - player.z, d = Math.hypot(dx, dz);
      const a = Math.abs(angDiff(Math.atan2(dx, dz), yaw));
      if (d > range + 1 || a > 0.65) continue;
      const s = d * (1 + a * 3);
      if (s < bs) { bs = s; best = e; }
    }
    return best;
  }

  clampTarget(player, tx, tz, maxR = 12) {
    let gx = tx, gz = tz;
    const dx = gx - player.x, dz = gz - player.z, l = Math.hypot(dx, dz);
    if (l > maxR) { gx = player.x + (dx / l) * maxR; gz = player.z + (dz / l) * maxR; }
    if (!this.nav.fits(gx, gz, 0.1)) {
      const c = this.nav.nearest(gx, gz, 3);
      if (c) [gx, gz] = this.nav.center(c[0], c[1]);
    }
    return [gx, gz];
  }

  // ------------------------------------------------------------ unified 40-skill dispatcher
  pulse(player, tx, tz, target) { return this.cast(player, 'pulse', tx, tz, target); }
  nova(player, tx, tz, target)  { return this.cast(player, 'nova', tx, tz, target); }
  dash(player, tx, tz, target)  { return this.cast(player, 'dash', tx, tz, target); }
  lan(player, tx, tz, target)   { return this.cast(player, 'lan', tx, tz, target); }

  cast(player, slot, tx, tz, target) {
    const st = this.stateOf(player);
    if (!this.canUse(slot, st)) return false;
    const ab = st.ab[slot];
    if (!ab) return false;
    const dx = (tx ?? player.x) - player.x, dz = (tz ?? player.z) - player.z;
    const l = Math.hypot(dx, dz) || 1;
    const yaw = Math.atan2(dx, dz);

    // Special check: Blink Step requires minimal travel vector
    if (ab.isDash && Math.hypot(dx, dz) < 0.4) return false;

    this.spend(slot, st);
    player.yaw = yaw;
    // Differentiate animations across all 40 skills: LAN broadcast, dash, spin, throw, shockwave, firearm burst, heavy cleave, or quickhack cast!
    const id = ab.id;
    const isLanOff = !!(ab.isLan && ab.reservePct && st.reservedLan === id);
    if (ab.isLan || id === 'nanitepatch' || id === 'bullettime' || id === 'deflect') {
      st.swingKind = 8; // Skyward two-hand LAN beacon / uplink broadcast!
      st.swingDur = isLanOff ? 0.24 : 0.56;
      st.swing = isLanOff ? 0.65 : 1.0;
    } else if (ab.isDash) {
      st.swingKind = 0;
      st.swingDur = 0.26;
      st.swing = 0.0; // Dash crouch pose takes over via st.dashProg!
    } else if (id === 'whirlwind' || id === 'tempest') {
      st.swingKind = 5; // Full 360-deg wide-arm spinning slash!
      st.swingDur = 0.44;
      st.swing = 1.0;
    } else if (id === 'frag' || id === 'napalm' || id === 'turret' || id === 'shuriken') {
      st.swingKind = 6; // Athletic overhand pitching throw!
      st.swingDur = 0.36;
      st.swing = 1.0;
    } else if (id === 'slam' || id === 'crash' || id === 'emppurge' || id === 'staticcloud' || id === 'blackwall') {
      st.swingKind = 7; // Two-hand coiled chest gather -> violent radial shockwave spread!
      st.swingDur = 0.46;
      st.swing = 1.0;
    } else if (id === 'execute') {
      st.swingKind = 2; // Heavy two-hand overhead guillotine cleave!
      st.swingDur = 0.42;
      st.swing = 1.0;
    } else if (id === 'scatter' || id === 'railslug' || id === 'missiles' || id === 'painter') {
      st.swingKind = 4; // Heavy two-hand ordnance/firearm recoil kick!
      st.swingDur = id === 'railslug' ? 0.34 : 0.28;
      st.swing = 1.0;
    } else {
      st.swingKind = 3; // Crisp one-hand cyber-deck projection / beam cast!
      st.swingDur = 0.36;
      st.swing = 1.0;
    }
    const ox = player.x + (dx / l) * 0.6, oz = player.z + (dz / l) * 0.6;

    // 1. LAN AURA / PACKET BROADCAST SKILLS (sustained Energy Reservation toggles + timed burst ultimates!)
    if (ab.isLan) {
      const mult = ab.lanMult || 1;
      const colHex = '#' + ab.col.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
      // Toggleable Energy-Reserved LAN Protocol
      if (ab.reservePct) {
        if (st.reservedLan === ab.id) {
          st.reservedLan = null;
          this.lanAuras = this.lanAuras.filter((a) => !(a.reserved && a.ownerIdx === st.idx));
          this.floaters.push({ x: player.x, y: 2.45, z: player.z, text: `LAN OFF: ${ab.name.toUpperCase()}`, col: '#8aa0b8', t: 0 });
          this.events('skill', { id: ab.id, lan: true, off: true, x: player.x, z: player.z, idx: st.idx });
          return true;
        }
        st.reservedLan = ab.id;
        st.hero.en = Math.min(st.hero.en, this.usableMaxEn(st));
        this.lanAuras = this.lanAuras.filter((a) => !(a.reserved && a.ownerIdx === st.idx));
        this.lanAuras.push({
          id: ab.id, name: ab.name, ownerIdx: st.idx, reserved: true, reservePct: ab.reservePct,
          left: 1, maxLeft: 1, shieldTick: 2.5, shieldPct: ab.shieldPct || 0,
          col: ab.col, mult, buff: ab.lanBuff || {},
        });
        this.fx.push({ kind: 'nova', mode: RM_LAN, x: player.x, z: player.z, yaw: 0, r: 0.5, t: 0, life: 0.75, col: ab.col, emit: 7, max: 11 });
        for (const p of this.players) {
          const pst = this.stateOf(p);
          if (p !== player && Math.hypot(p.x - player.x, p.z - player.z) < 26) this.addBeam(player.x, this.floorY + 1.35, player.z, p.x, this.floorY + 1.35, p.z, ab.col, 0.055, 0.45, 7);
          if (ab.shieldPct && !pst.downed) this.grantShield(pst, Math.round(pst.stats.maxHp * ab.shieldPct * mult));
        }
        this.floaters.push({ x: player.x, y: 2.55, z: player.z, text: `LAN ON: ${ab.name.toUpperCase()} (−${Math.round(ab.reservePct * 100)}% EN)`, col: colHex, big: true, t: 0 });
        this.events('skill', { id: ab.id, lan: true, x: player.x, z: player.z, idx: st.idx });
        return true;
      }

      // Timed Burst Ultimate LAN Broadcast (Root Access, Hotfix Broadcast)
      const aura = {
        id: ab.id, name: ab.name, ownerIdx: st.idx, reserved: false, left: ab.lanDur || 12, maxLeft: ab.lanDur || 12,
        col: ab.col, mult, buff: ab.lanBuff || {},
      };
      const existing = this.lanAuras.findIndex((a) => a.id === ab.id && !a.reserved);
      if (existing >= 0) this.lanAuras[existing] = aura;
      else this.lanAuras.push(aura);

      this.fx.push({ kind: 'nova', mode: RM_LAN, x: player.x, z: player.z, yaw: 0, r: 0.5, t: 0, life: 0.75, col: ab.col, emit: 7, max: 11 });
      for (const p of this.players) {
        const pst = this.stateOf(p);
        if (p !== player && Math.hypot(p.x - player.x, p.z - player.z) < 26) {
          this.addBeam(player.x, this.floorY + 1.35, player.z, p.x, this.floorY + 1.35, p.z, ab.col, 0.055, 0.45, 7);
        }
        if (ab.shieldPct && !pst.downed) this.grantShield(pst, Math.round(pst.stats.maxHp * ab.shieldPct * mult));
        if (ab.healPct && !pst.downed) {
          const healAmt = Math.round(pst.stats.maxHp * ab.healPct * (ab.healMult || 1));
          this.heal(healAmt, pst);
          this.floaters.push({ x: p.x, y: 2.3, z: p.z, text: `+${healAmt}`, col: '#39ff8a', t: 0 });
        }
        if (ab.revivePulse && pst.downed && Math.hypot(p.x - player.x, p.z - player.z) <= (ab.radius || 12)) {
          pst.downed = false; pst.reviveProg = 0;
          pst.hero.hp = Math.round(pst.stats.maxHp * 0.55);
          pst.invuln = 2.0;
          this.floaters.push({ x: p.x, y: 2.6, z: p.z, text: 'HOTFIX REVIVE!', col: '#39ff8a', big: true, t: 0 });
          this.events('revive', { idx: pst.idx, player: p, hero: pst.hero });
        }
      }
      this.floaters.push({ x: player.x, y: 2.55, z: player.z, text: `LAN: ${ab.name.toUpperCase()}`, col: colHex, big: true, t: 0 });
      if (ab.vuln && ab.radius) {
        for (const e of this.enemies) {
          if (e.dying || Math.hypot(e.x - player.x, e.z - player.z) > ab.radius + e.r) continue;
          const r = ab.k ? this.abDamage(ab, 1, st) : null;
          if (r) this.damage(e, r.v, r.crit, 0, 0, 2, false, st);
          this.applyDebuffs(e, ab, r ? r.v : 10, st);
        }
      }
      this.events('skill', { id: ab.id, lan: true, x: player.x, z: player.z, idx: st.idx });
      return true;
    }

    // 2. RONIN DASH (sole dash skill in the game!)
    if (ab.isDash) {
      const D = Math.min(ab.dist, l);
      st.dashing = { vx: (dx / l) * ab.speed, vz: (dz / l) * ab.speed, speed: ab.speed, left: D, total: D, hit: new Set(), hitB: new Set(), ab };
      st.dashProg = 1.0;
      player.path = null;
      st.invuln = ab.invuln;
      this.events('skill', { id: ab.id, x: player.x, z: player.z, idx: st.idx });
      return true;
    }

    // 3. SPECIFIC SKILLS
    switch (ab.id) {
      case 'wave': {
        const r = this.abDamage(ab, 1, st);
        this.shots.push({ x: ox, z: oz, y: 1.0, vx: (dx / l) * ab.speed, vz: (dz / l) * ab.speed, life: 0.78, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: ab.pierce, wide: 0.95, wave: yaw, ab });
        break;
      }
      case 'whirlwind': {
        const R = ab.radius;
        this.fx.push({ kind: 'arc', mode: RM_WAVE, x: player.x, z: player.z, yaw, r: R * 0.9, arc: 0.99, t: 0, life: 0.24, col: ab.col, emit: 7, y: 0 });
        this.fx.push({ kind: 'nova', mode: RM_WAVE, x: player.x, z: player.z, yaw: 0, r: 0.4, t: 0, life: 0.28, col: [1, 0.5, 0.65], emit: 5, max: R });
        for (const e of this.enemies) {
          if (e.dying) continue;
          const ex = e.x - player.x, ez = e.z - player.z, d = Math.hypot(ex, ez);
          if (d <= R + e.r) {
            const r = this.abDamage(ab, 1, st);
            this.damage(e, r.v, r.crit, ex / (d || 1), ez / (d || 1), 5, false, st);
            this.applyDebuffs(e, ab, r.v, st);
          }
        }
        break;
      }
      case 'shuriken': {
        const n = ab.pellets;
        for (let i = 0; i < n; i++) {
          const a = yaw + (n > 1 ? (i / (n - 1) - 0.5) * ab.spread : 0);
          const r = this.abDamage(ab, 1, st);
          this.shots.push({ x: ox, z: oz, y: 1.15, vx: Math.sin(a) * 26, vz: Math.cos(a) * 26, life: 0.65, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: 1, shape: SH_SHURIKEN, ab });
        }
        break;
      }
      case 'execute': {
        const R = ab.radius;
        this.fx.push({ kind: 'arc', mode: RM_WAVE, x: player.x, z: player.z, yaw, r: R * 0.95, arc: 0.48, t: 0, life: 0.26, col: ab.col, emit: 9, y: 0 });
        for (const e of this.enemies) {
          if (e.dying) continue;
          const ex = e.x - player.x, ez = e.z - player.z, d = Math.hypot(ex, ez);
          if (d > R + e.r) continue;
          if (d > 0.7 && Math.abs(angDiff(Math.atan2(ex, ez), yaw)) > 1.25) continue;
          const bonus = (e.bleed > 0 || e.hp < e.maxHp * 0.45) ? (1 + (ab.execBonus || 0.6)) : 1;
          const r = this.abDamage(ab, bonus, st);
          this.damage(e, r.v, r.crit, ex / (d || 1), ez / (d || 1), 8, false, st);
          this.applyDebuffs(e, ab, r.v, st);
        }
        this.shake = Math.max(this.shake, 0.35);
        break;
      }
      case 'deflect': {
        this.addBuff(st, { id: 'deflect', name: 'Deflect', left: ab.buffDur, col: ab.col, dr: ab.dr, thorns: ab.thornsBonus });
        this.fx.push({ kind: 'nova', mode: RM_ICE, x: player.x, z: player.z, yaw: 0, r: 0.4, t: 0, life: 0.45, col: ab.col, emit: 6, max: 2.6 });
        this.floaters.push({ x: player.x, y: 2.4, z: player.z, text: 'DEFLECT', col: '#ff90b0', t: 0 });
        break;
      }
      case 'circuit':
      case 'packettrace': {
        const r = this.abDamage(ab, 1, st);
        const home = target && !target.dying ? target : this.coneTarget(player, yaw, 13);
        this.shots.push({
          x: ox, z: oz, y: 1.2, vx: (dx / l) * 28, vz: (dz / l) * 28, life: 0.9, dmg: r.v, crit: r.crit,
          mine: true, owner: st.idx, col: ab.col, pierce: 0, chain: ab.chain, home,
          falloff: (ab.id === 'circuit' && st.stats.mods['circuit.dmg']) ? 1 : 0.85,
          shape: SH_ARC, ab,
        });
        break;
      }
      case 'malware': {
        const n = ab.pellets;
        for (let i = 0; i < n; i++) {
          const a = yaw + (n > 1 ? (i / (n - 1) - 0.5) * ab.spread : 0);
          const r = this.abDamage(ab, 1, st);
          const home = this.coneTarget(player, a, 12);
          this.shots.push({
            x: ox, z: oz, y: 1.25, vx: Math.sin(a) * 18, vz: Math.cos(a) * 18, life: 1.2, dmg: r.v, crit: r.crit,
            mine: true, owner: st.idx, col: ab.col, pierce: 0, home, shape: SH_VIRUS, ab,
          });
        }
        break;
      }
      case 'orbital': {
        const [gx, gz] = this.clampTarget(player, tx, tz, 13);
        this.strikes.push({ x: gx, z: gz, t: 0, delay: ab.delay || 0.45, ab, owner: st.idx });
        this.fx.push({ kind: 'nova', mode: RM_CRASH, x: gx, z: gz, yaw: 0, r: ab.radius * 0.85, t: 0, life: ab.delay || 0.45, col: ab.col, emit: 5, max: ab.radius });
        break;
      }
      case 'lockdown':
      case 'stasis': {
        const [gx, gz] = this.clampTarget(player, tx, tz, 12);
        const R = ab.radius;
        this.fx.push({ kind: 'nova', mode: RM_ICE, x: gx, z: gz, yaw: 0, r: 0.6, t: 0, life: 0.65, col: ab.col, emit: 7, max: R });
        for (const e of this.enemies) {
          if (e.dying || Math.hypot(e.x - gx, e.z - gz) > R + e.r) continue;
          const r = this.abDamage(ab, 1, st);
          this.damage(e, r.v, r.crit, 0, 0, 1, false, st);
          this.applyDebuffs(e, ab, r.v, st);
          this.floaters.push({ x: e.x, y: (e.A.by + 1.0) * e.scale, z: e.z, text: ab.id === 'stasis' ? 'QUARANTINED' : 'FROZEN', col: '#70f4ff', t: 0.1 });
        }
        break;
      }
      case 'staticcloud':
      case 'blackwall':
      case 'quarantine':
      case 'meddrone':
      case 'turret': {
        const maxR = (ab.id === 'quarantine' || ab.id === 'meddrone') ? 7 : 12;
        const [gx, gz] = this.clampTarget(player, tx, tz, maxR);
        this.zones.push({
          kind: ab.zoneKind, x: gx, z: gz, r: ab.radius, left: ab.zoneDur, maxLeft: ab.zoneDur,
          tickT: 0.15, col: ab.col, ab, owner: st.idx, dr: ab.dr || 0,
        });
        this.fx.push({ kind: 'nova', mode: ab.zoneKind === 'vortex' ? RM_CRASH : RM_ZONE, x: gx, z: gz, yaw: 0, r: 0.5, t: 0, life: 0.5, col: ab.col, emit: 6, max: ab.radius });
        break;
      }
      case 'scatter': {
        const n = ab.pellets;
        for (let i = 0; i < n; i++) {
          const a = yaw + (n > 1 ? (i / (n - 1) - 0.5) * ab.spread : 0) + (this.R() - 0.5) * 0.06;
          const r = this.abDamage(ab, 1, st);
          const sp = 32 + this.R() * 4;
          this.shots.push({ x: ox, z: oz, y: 1.2, vx: Math.sin(a) * sp, vz: Math.cos(a) * sp, life: 0.36, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: 0, shape: SH_TRACER, small: true, ab });
        }
        this.fx.push({ kind: 'spark', x: ox, z: oz, y: 1.2, r: 0.1, t: 0, life: 0.12, col: ab.col, emit: 8 });
        this.shake = Math.max(this.shake, 0.25);
        break;
      }
      case 'railslug': {
        const r = this.abDamage(ab, 1, st);
        this.shots.push({ x: ox, z: oz, y: 1.25, vx: (dx / l) * 44, vz: (dz / l) * 44, life: 0.55, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: ab.pierce, shape: SH_RAIL, ab });
        this.addBeam(ox, this.floorY + 1.25, oz, ox + (dx / l) * 14, this.floorY + 1.25, oz + (dz / l) * 14, ab.col, 0.07, 0.18, 9);
        this.shake = Math.max(this.shake, 0.3);
        break;
      }
      case 'missiles': {
        const n = ab.pellets;
        for (let i = 0; i < n; i++) {
          const a = yaw + (n > 1 ? (i / (n - 1) - 0.5) * ab.spread : 0);
          const r = this.abDamage(ab, 1, st);
          const home = this.coneTarget(player, a, 13);
          this.shots.push({ x: ox, z: oz, y: 1.3, vx: Math.sin(a) * 20, vz: Math.cos(a) * 20, life: 1.0, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: 0, home, blastR: ab.blastR || 2.3, shape: SH_ROCKET, ab });
        }
        break;
      }
      case 'frag':
      case 'napalm': {
        const count = ab.count || 1;
        for (let i = 0; i < count; i++) {
          let [gx, gz] = this.clampTarget(player, tx, tz, 11.5);
          if (i) { const a = this.R() * 6.28, rr = 1.6 + this.R() * 1.4; [gx, gz] = this.clampTarget(player, gx + Math.cos(a) * rr, gz + Math.sin(a) * rr, 12); }
          this.grenades.push({ x0: player.x, z0: player.z, x1: gx, z1: gz, t: -i * 0.12, fuse: ab.fuse + i * 0.08, ab, owner: st.idx });
        }
        this.events('skill', { id: 'frag_throw', x: player.x, z: player.z, idx: st.idx });
        return true;
      }
      case 'painter': {
        const r = this.abDamage(ab, 1, st);
        this.shots.push({ x: ox, z: oz, y: 1.25, vx: (dx / l) * 40, vz: (dz / l) * 40, life: 0.45, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: ab.pierce, shape: SH_RAIL, ab });
        this.addBeam(ox, this.floorY + 1.25, oz, ox + (dx / l) * 13, this.floorY + 1.25, oz + (dz / l) * 13, ab.col, 0.045, 0.28, 9);
        this.addBuff(st, { id: 'painter', name: 'Target Lock', left: ab.buffDur || 4.5, col: ab.col, haste: ab.hasteBonus || 25 });
        this.floaters.push({ x: player.x, y: 2.35, z: player.z, text: 'LOCKED ON', col: '#ff6644', t: 0 });
        break;
      }
      case 'bullettime': {
        st.cd.attack = 0;
        st.nextCrit = true;
        this.addBuff(st, { id: 'bullettime', name: 'Bullet Time', left: ab.buffDur || 4.5, col: ab.col, haste: ab.hasteBonus || 45, crit: ab.critBonus || 25 });
        this.fx.push({ kind: 'nova', mode: RM_LAN, x: player.x, z: player.z, yaw: 0, r: 0.4, t: 0, life: 0.4, col: ab.col, emit: 6, max: 3.4 });
        this.floaters.push({ x: player.x, y: 2.4, z: player.z, text: 'BULLET TIME', col: '#ffd02a', big: true, t: 0 });
        break;
      }
      case 'virusscan': {
        const r = this.abDamage(ab, 1, st);
        this.shots.push({ x: ox, z: oz, y: 1.05, vx: (dx / l) * ab.speed, vz: (dz / l) * ab.speed, life: 0.72, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: ab.pierce, wide: 1.25, shape: SH_SCAN, healAlly: ab.healAlly, ab });
        break;
      }
      case 'nanitepatch': {
        const R = ab.radius || 11;
        this.fx.push({ kind: 'nova', mode: RM_LAN, x: player.x, z: player.z, yaw: 0, r: 0.5, t: 0, life: 0.55, col: ab.col, emit: 7, max: R * 0.7 });
        for (const p of this.players) {
          const pst = this.stateOf(p);
          if (Math.hypot(p.x - player.x, p.z - player.z) > R) continue;
          if (pst.downed) {
            pst.reviveProg = Math.min(0.95, pst.reviveProg + 0.5);
            continue;
          }
          const healAmt = Math.round(pst.stats.maxHp * (ab.healPct || 0.24));
          const shAmt = Math.round(pst.stats.maxHp * (ab.shieldPct || 0.22));
          this.heal(healAmt, pst);
          this.grantShield(pst, shAmt);
          // Cleanse negative debuffs!
          pst.buffs = pst.buffs.filter((b) => !b.slow && !b.weaken);
          this.floaters.push({ x: p.x, y: 2.35, z: p.z, text: `+${healAmt} / +${shAmt} SH`, col: '#39ff8a', t: 0 });
          if (p !== player) this.addBeam(player.x, this.floorY + 1.2, player.z, p.x, this.floorY + 1.2, p.z, ab.col, 0.05, 0.35, 7);
        }
        break;
      }
      default: {
        // Radial bursts: slam, tempest, crash, emppurge
        this.burst(player.x, player.z, ab, true, 1, st.idx);
        return true;
      }
    }
    this.events('skill', { id: ab.id, x: player.x, z: player.z, idx: st.idx });
    return true;
  }

  // Radial AoE hit: Seismic Slam, Tempest Pull, System Crash, EMP Purge, Frag/Napalm, Orbital Ping, Contagion
  burst(x, z, ab, fromPlayer, k = 1, ownerIdx = 0) {
    const st = this.stateOf(ownerIdx);
    const R = ab.radius || 4.5;
    const isCrash = ab.id === 'crash' || ab.id === 'emppurge';
    const mode = isCrash ? RM_CRASH : ab.id === 'orbital' ? RM_BEAM : RM_WAVE;
    this.fx.push({ kind: 'nova', mode, x, z, yaw: 0, r: 0.5, t: 0, life: isCrash ? 0.65 : 0.48, col: ab.col, emit: isCrash ? 8 : 6, max: R });
    if (isCrash) {
      // Richer multi-ring System Crash / EMP Purge detonation + glitch arc beams to hit enemies!
      this.fx.push({ kind: 'nova', mode: RM_ICE, x, z, yaw: 0.5, r: 0.3, t: 0, life: 0.52, col: [0.35, 0.98, 1], emit: 6, max: R * 0.72 });
      this.phys.light(x, this.floorY + 1.5, z, R + 7, ab.col, 4.5, 0.6);
      this.shake = Math.max(this.shake, 0.32);
    }
    if (ab.id === 'orbital') {
      this.addBeam(x, this.floorY + 0.1, z, x, this.floorY + 18, z, ab.col, 0.38, 0.42, 12);
      this.phys.light(x, this.floorY + 2, z, 18, ab.col, 6, 0.5);
      this.shake = Math.max(this.shake, 0.6);
    }
    let n = 0;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - x, dz = e.z - z, d = Math.hypot(dx, dz);
      if (d > R + e.r) continue;
      const f = ab.id === 'frag' ? 1 - 0.5 * Math.max(0, d - e.r) / R : 1;
      const r = this.abDamage(ab, f * k, st);
      const pushDir = ab.pull ? -1 : 1;
      const pushMag = ab.pull ? Math.min(12, d * 2.2) : (isCrash ? 2.5 : 10);
      this.damage(e, r.v, r.crit, (dx / (d || 1)) * pushDir, (dz / (d || 1)) * pushDir, pushMag, false, st);
      this.applyDebuffs(e, ab, r.v, st);
      if (isCrash && n < 8) {
        this.addBeam(x, this.floorY + 1.1, z, e.x, this.floorY + e.A.by * e.scale, e.z, [0.45, 0.95, 1], 0.04, 0.25, 9);
      }
      n++;
    }
    this.phys.blast(x, this.floorY + 0.8, z, R, this.abDamage(ab, k, st).v, isCrash ? 90 : 300, ab.id === 'frag' ? 'blast' : 'nova');
    if (ab.crater) {
      this.crater(x, z, ab.crater * Math.min(1.4, 0.8 + R / 10));
      this.phys.bits([x, this.floorY + 0.2, z], 8, 6, 0.08, 5, [0.3, 0.3, 0.32], 0);
      this.phys.smoke(x, this.floorY + 0.4, z, 0.8, 2.6, 0.5, 3.5, [0.22, 0.2, 0.19], 0.8, 0);
      this.phys.shake = Math.min(1.5, this.phys.shake + (ab.id === 'frag' ? 0.8 : 0.5));
    }
    if (ab.id === 'frag' || ab.id === 'napalm') {
      this.phys.fx.push({ kind: 'fireball', x, y: this.floorY + 0.5, z, t: 0, life: 0.6, r: R * 0.45 });
      this.phys.light(x, this.floorY + 1, z, 14, [1, 0.55, 0.2], 5, 0.6);
      this.phys.sparks([x, this.floorY + 0.4, z], 8, 7, [1, 0.75, 0.3], 9);
      if (ab.id === 'napalm') {
        this.zones.push({ kind: 'napalm', x, z, r: R, left: ab.zoneDur || 6, maxLeft: ab.zoneDur || 6, tickT: 0.2, col: ab.col, ab, owner: st.idx });
      }
      const p = this.players[st.idx] || this.player;
      if (fromPlayer && ab.id === 'frag' && p) {
        const dist = Math.hypot(p.x - x, p.z - z);
        if (dist < R * 0.55) this.hurtPlayer(Math.round(st.stats.maxHp * 0.12 * (1 - dist / (R * 0.55))), p);
      }
    }
    this.events('nova', { n, id: ab.id, x, z, idx: st.idx });
  }

  stim(player) {
    const st = this.stateOf(player);
    const h = st.hero;
    if (st.downed || st.cd.stim > 0 || h.stims <= 0 || h.hp >= st.stats.maxHp || h.hp <= 0) return false;
    h.stims--; st.cd.stim = STIM.cd;
    const heal = STIM.heal * (1 + (st.stats.mods['stim.heal'] || 0) / 100) * (1 + (st.stats.healPower || 0) / 100);
    st.healOver = { left: 1.8, rate: (st.stats.maxHp * heal) / 1.8 };
    this.events('stim', { idx: st.idx });
    return true;
  }

  crater(x, z, r) {
    if (!this.level) return;
    const y = this.floorY + r * 0.55;
    for (const c of this.craters) if (Math.hypot(c.x - x, c.z - z) < c.r * 0.35 && r <= c.r * 1.1) { c.r = Math.min(3.2, Math.max(c.r, r) * 1.06); c.y = this.floorY + c.r * 0.55; c.t = this.time; this.craterDirty = true; return; }
    this.craters.push({ x, y, z, r, t: this.time });
    if (this.craters.length > MAX_CRATERS) this.craters.shift();
    this.craterDirty = true;
  }

  damage(e, v, crit, nx, nz, push, dot, attacker = this.pStates[0]) {
    if (e.dying) return;
    const st = this.stateOf(attacker);
    const S = st.stats;

    // Elite/Leader/Boss bonus
    if ((e.elite || e.leader || e.boss) && S.bossDmg) v *= (1 + S.bossDmg / 100);
    // Vulnerability debuff (+% damage taken)
    if (e.vuln > 0 && e.vulnAmt) v *= (1 + e.vulnAmt / 100);
    // Squad leader LAN aura grants minions -12% damage taken until leader dies!
    if (e.leaderBuffed) v *= 0.88;
    // Riot shield blocks 40% of frontal hits unless stunned, frozen, or shredded!
    let shielded = false;
    if (!dot && e.A.frontShield && e.stun <= 0 && e.root <= 0 && (e.shred <= 0)) {
      const hitDot = Math.sin(e.yaw) * nx + Math.cos(e.yaw) * nz;
      if (hitDot < -0.35) {
        shielded = true;
        v *= 0.6;
        if (this.R() < 0.4) this.floaters.push({ x: e.x, y: (e.A.by + 1.0) * e.scale, z: e.z, text: 'SHIELD', col: '#5ac8ff', t: 0.2 });
      }
    }
    // Enemy armor mitigation (reduced by Armor Shred debuff & player Armor Pen!)
    const effArmor = Math.max(0, (e.armor || 0) * (1 - (e.shred > 0 ? e.shredAmt : 0) / 100) * (1 - (S.armorPen || 0) / 100));
    v *= (1 - effArmor / (effArmor + 65 + this.depth * 8));
    v = Math.max(1, Math.round(v));

    e.hp -= v;
    if (!dot) {
      e.flash = 1;
      if (!e.boss) { e.kx += nx * push; e.kz += nz * push; }
      this.floaters.push({ x: e.x, y: (e.A.by + 0.9) * e.scale, z: e.z, text: String(v), col: crit ? '#ffd02a' : '#ffffff', big: crit, t: 0 });
      const w = st.hero.eq && st.hero.eq.weapon;
      const wt = w ? (w.wt === 'gun' ? 'gun' : (w.wt === 'deck' || w.wt === 'scan') ? 'deck' : 'blade') : (st.hero.cls === 'ronin' ? 'blade' : 'gun');
      this.events('dmg', { crit, wt, shield: shielded, x: e.x, z: e.z, idx: st.idx });
      const burn = S.mods.burn;
      if (burn) {
        const dotM = 1 + (S.dotDmg || 0) / 100;
        e.burn = Math.min(4, 2.2);
        e.burnDps = Math.max(e.burnDps || 0, (v * burn / 100 * dotM) / 2.2);
        e.burnOwner = st.idx;
      }
    }
    this.aggro(e);
    const lm = this.liveMods(st);
    const leech = (S.leech || 0) + (lm.leech || 0);
    if (leech && !st.downed) this.heal(v * leech / 100, st);
    if (e.hp <= 0) this.kill(e, st);
  }

  heal(v, st = this.pStates[0]) {
    if (st.downed || v <= 0) return;
    st.hero.hp = Math.min(st.stats.maxHp, st.hero.hp + v);
  }

  aggro(e) {
    if (e.state !== 'idle') return;
    for (const o of this.enemies) {
      if (o.state === 'idle' && (o === e || (o.pack === e.pack && Math.hypot(o.x - e.x, o.z - e.z) < 16))) {
        o.state = 'chase';
        o.cd = Math.max(o.cd, 0.25 + this.R() * 0.55);
      }
    }
  }

  kill(e, killerSt = this.pStates[0]) {
    e.dying = 0.001; e.state = 'dead';
    const st = this.stateOf(killerSt);
    this.events('kill', { e, idx: st.idx });
    if (!this.arcade) this.gainXp(e.xp);

    // Gauntlet Arcade: combo multiplier, score pops, spawner explosion & walk-over beat-'em-up pickups (zero gear clutter!)
    if (this.arcade) {
      const ar = this.arcade;
      ar.kills++;
      ar.combo++;
      ar.comboT = 4.6;
      if (ar.combo > ar.bestCombo) ar.bestCombo = ar.combo;
      const prevMult = 1 + Math.min(7, Math.floor((ar.combo - 1) / 4));
      const mult = 1 + Math.min(7, Math.floor(ar.combo / 4));
      if (mult > prevMult && (mult === 2 || mult === 4 || mult === 6 || mult === 8)) {
        this.events('arcade_combo', { mult, x: e.x, z: e.z, idx: st.idx });
      }
      const basePts = e.boss ? 2500 : e.A.spawner ? 500 : e.elite ? 250 : e.leader ? 200 : 100;
      const pts = basePts * mult;
      ar.score += pts;
      if (e.A.spawner) {
        ar.spawnersLeft = Math.max(0, this.enemies.filter((o) => !o.dying && o.A.spawner).length);
        this.fx.push({ kind: 'nova', mode: RM_CRASH, x: e.x, z: e.z, yaw: 0, r: 0.4, t: 0, life: 0.48, col: [0.95, 0.2, 1.0], emit: 7, max: 5.5 });
        this.shake = Math.max(this.shake, 0.45);
        this.floaters.push({ x: e.x, y: 2.6, z: e.z, text: `POD SMASHED +${pts}`, col: '#ff52f0', big: true, t: 0 });
        this.events('spawner_break', { x: e.x, z: e.z, idx: st.idx });
      } else if (e.boss || mult >= 3) {
        this.floaters.push({ x: e.x, y: 2.3, z: e.z, text: `+${pts} (×${mult})`, col: '#ffd02a', big: e.boss, t: 0 });
      }
      const R = this.R;
      if (e.boss) {
        this.drop(e.x, e.z, 'food', 1);
        this.drop(e.x + 0.9, e.z, 'overdrive', 1);
        this.drop(e.x - 0.9, e.z, 'score', 500);
        this.events('boss', { e });
      } else if (e.A.spawner) {
        const roll = R();
        this.drop(e.x, e.z, roll < 0.48 ? 'food' : roll < 0.78 ? 'overdrive' : 'bomb', 1);
        this.drop(e.x + 0.6, e.z, 'score', 250);
      } else {
        const roll = R();
        if (roll < 0.14) this.drop(e.x, e.z, 'food', 1);
        else if (roll < 0.20) this.drop(e.x, e.z, 'overdrive', 1);
        else if (roll < 0.23) this.drop(e.x, e.z, 'bomb', 1);
        else if (roll < 0.52) this.drop(e.x, e.z, 'score', 100);
      }
      return;
    }

    // Volatile bomber explodes on death!
    if (e.A.bomber) {
      this.fx.push({ kind: 'nova', mode: RM_WAVE, x: e.x, z: e.z, yaw: 0, r: 0.4, t: 0, life: 0.4, col: [1, 0.35, 0.1], emit: 7, max: 3.4 });
      this.crater(e.x, e.z, 1.2);
      for (const p of this.players) {
        if (Math.hypot(p.x - e.x, p.z - e.z) < 3.4) this.hurtPlayer(Math.round(e.dmg * 0.8), p);
      }
    }

    // Killing a Server Admin triggers KERNEL PANIC across all linked Thin Clients!
    if (e.A.admin) {
      this.fx.push({ kind: 'nova', mode: RM_CRASH, x: e.x, z: e.z, yaw: 0, r: 0.6, t: 0, life: 0.6, col: [0.08, 0.92, 1.0], emit: 7, max: 9.5 });
      this.floaters.push({ x: e.x, y: 2.7, z: e.z, text: 'KERNEL PANIC!', col: '#05d9e8', big: true, t: 0 });
      this.events('squad_broken', { x: e.x, z: e.z, idx: st.idx });
      const linked = this.enemies.filter((o) => !o.dying && o !== e && o.pack === e.pack);
      for (const o of linked) {
        o.leaderBuffed = false;
        o.adminLinked = false;
        if (o.A.thinClient) {
          o.orphaned = true;
          o.col = [1.0, 0.22, 0.14];
          o.stun = Math.max(o.stun || 0, 2.6);
          this.addBeam(e.x, this.floorY + 1.9 * e.scale, e.z, o.x, this.floorY + 1.3 * o.scale, o.z, [1.0, 0.22, 0.16], 0.045, 0.38, 9);
          this.floaters.push({ x: o.x, y: 2.0, z: o.z, text: 'HOST LOST!', col: '#ff4a38', t: 0 });
          const shock = Math.max(4, Math.round(o.maxHp * 0.48));
          o.hp -= shock;
          o.flash = 1.0;
          if (o.hp <= 0) this.kill(o, st);
        } else {
          o.stun = Math.max(o.stun || 0, 1.4);
        }
      }
    } else if (e.leader && !e.boss) {
      // Killing a regular Squad Leader shocks & staggers their pack!
      this.fx.push({ kind: 'nova', mode: RM_CRASH, x: e.x, z: e.z, yaw: 0, r: 0.5, t: 0, life: 0.45, col: [1, 0.78, 0.2], emit: 5, max: 7 });
      this.floaters.push({ x: e.x, y: 2.5, z: e.z, text: 'SQUAD BROKEN!', col: '#ffd02a', big: true, t: 0 });
      this.events('squad_broken', { x: e.x, z: e.z, idx: st.idx });
      for (const o of this.enemies) {
        if (!o.dying && o.pack === e.pack) { o.stun = Math.max(o.stun || 0, 1.0); o.leaderBuffed = false; }
      }
    }

    const M = st.stats.mods;
    if (M.adrenaline && !st.downed) st.hero.en = Math.min(st.stats.maxEn, st.hero.en + M.adrenaline);
    if (M['blink.reset'] && st.dashing && st.dashing.ab.id === 'blink') st.cd.dash = 0;
    if ((M.contagion && (e.burn > 0 || e.corrupt > 0)) || e.corrupt > 0) {
      if (M.contagion) this.contagion.push([e.x, e.z, e.corruptOwner ?? e.burnOwner ?? st.idx]);
      else {
        // Malware Corrupt spreads to 1 nearby enemy on kill!
        const nxt = this.nearestEnemyTo(e.x, e.z, 5.5);
        if (nxt) {
          nxt.corrupt = Math.max(nxt.corrupt || 0, 3.0);
          nxt.corruptDps = Math.max(nxt.corruptDps || 0, e.corruptDps * 0.85);
          nxt.corruptOwner = e.corruptOwner ?? st.idx;
          this.addBeam(e.x, this.floorY + 1.0, e.z, nxt.x, this.floorY + 1.0, nxt.z, [0.35, 1, 0.75], 0.04, 0.25, 8);
        }
      }
    }

    const R = this.R, d = this.depth, sc = this.scale;
    const luck = this.partyLuck(e.boss ? 2.2 : e.elite ? 0.9 : e.leader ? 0.45 : 0);
    if (R() < Math.min(1, (e.boss ? 1 : e.elite ? 0.9 : e.leader ? 0.7 : 0.38) * (1 + (sc.players - 1) * 0.12))) {
      this.drop(e.x, e.z, 'credits', Math.round((2 + R() * 5) * (1 + d * 0.28) * (e.boss ? 11 : e.elite ? 3 : e.leader ? 2 : 1) * sc.creditMult));
    }
    const stimChance = Math.min(1, (e.boss ? 1 : e.elite ? 0.3 : e.leader ? 0.16 : e.A.junkie ? 0.18 : 0.04) * sc.lootMult);
    if (R() < stimChance) {
      const stimCount = e.boss ? Math.min(sc.players, 1 + Math.floor(sc.players / 2)) : 1;
      for (let i = 0; i < stimCount; i++) this.drop(e.x, e.z, 'stim', 1);
    }
    let items = 0;
    if (e.boss) items = 2 + sc.players;
    else if (e.elite) {
      const raw = (1 + (R() < 0.3 ? 1 : 0)) * sc.lootMult;
      items = Math.floor(raw) + (R() < (raw - Math.floor(raw)) ? 1 : 0);
    } else if (e.leader) {
      if (R() < 0.42 * sc.lootMult) items++;
    } else {
      if (R() < 0.075 * sc.lootMult) items++;
    }
    const guaranteedRare = e.boss ? Math.min(sc.players, 1) : 0;
    for (let i = 0; i < items; i++) {
      const it = makeItem((R() * 4294967296) >>> 0, d, {
        luck,
        cls: this.pickDropClass(),
        rarity: i < guaranteedRare ? 2 + (R() < 0.22 ? 1 : 0) : undefined,
      });
      this.drop(e.x, e.z, 'item', 1, it, { dropGrace: 0 });
    }
    if (this.royale) this.royale.kills++;
    if (e === this.boss) {
      if (this.royale) this.events('royale_boss', { e, wave: this.royale.wave });
      else this.events('boss', { e });
    }
  }

  openCache(x, z) {
    const R = this.R, sc = this.scale;
    this.drop(x, z, 'credits', Math.round((15 + R() * 18) * (1 + this.depth * 0.28) * sc.creditMult));
    const count = 1 + sc.players;
    for (let i = 0; i < count; i++) {
      this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck: this.partyLuck(i === 0 ? 1.2 : 0.6), cls: this.pickDropClass() }), { dropGrace: 0 });
    }
    const stims = Math.max(1, Math.ceil(sc.players * 0.5));
    for (let i = 0; i < stims; i++) if (i === 0 ? R() < 0.65 : R() < 0.45) this.drop(x, z, 'stim', 1);
  }
  spill(x, z, luck, item) {
    const R = this.R, sc = this.scale;
    if (item || (sc.players > 1 && R() < 0.03 * (sc.players - 1))) {
      this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck: this.partyLuck(luck), cls: this.pickDropClass() }), { dropGrace: 0 });
    } else if (R() < Math.min(0.4, 0.13 * sc.lootMult)) {
      this.drop(x, z, 'stim', 1);
    } else {
      this.drop(x, z, 'credits', Math.round((2 + R() * 5) * (1 + this.depth * 0.28) * sc.creditMult));
    }
  }
  drop(x, z, kind, amount, item, opts) {
    for (let k = 0; k < 12; k++) {
      const a = this.R() * 6.28, r = 0.6 + this.R() * 1.8;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (this.nav.fits(px, pz, 0.2)) { x = px; z = pz; break; }
    }
    const dropGrace = (opts && typeof opts.dropGrace === 'number') ? opts.dropGrace : (kind === 'item' ? 1.5 : 0);
    this.loot.push({ kind, amount, item, x, z, phase: this.R() * 6, t: 0, dropGrace });
  }
  gainXp(v) {
    const add = Math.round(v);
    let leveled = null;
    for (const st of this.pStates) {
      const h = st.hero;
      h.xp += add;
      while (h.xp >= xpToNext(h.lvl)) {
        h.xp -= xpToNext(h.lvl); h.lvl++;
        this.refreshState(st);
        if (!st.downed) { h.hp = st.stats.maxHp; h.en = this.usableMaxEn(st); }
        leveled = h.lvl;
      }
    }
    if (leveled !== null) this.events('levelup', { lvl: leveled });
  }

  hurtPlayer(v, player, src) {
    const st = this.stateOf(player);
    if (st.invuln > 0 || st.downed || st.hero.hp <= 0) return;
    const S = st.stats, M = S.mods, h = st.hero;
    const lm = this.liveMods(st);
    const totalThorns = (S.thorns || 0) + (lm.thorns || 0);
    if (src && totalThorns > 0 && !src.dying) this.damage(src, Math.round(totalThorns), false, 0, 0, 0, false, st);
    const dodge = Math.min(55, (S.dodge || 0) + (lm.dodge || 0));
    if (dodge && this.R() * 100 < dodge) {
      this.floaters.push({ x: player.x, y: 2.3, z: player.z, text: 'dodge', col: '#9fe8ff', t: 0 });
      this.events('dodge', { x: player.x, z: player.z, idx: st.idx });
      return;
    }
    let blocked = false;
    if (S.block && this.R() * 100 < S.block) { v *= 0.5; blocked = true; }
    const effArmor = S.armor * (1 + (lm.armorPct || 0) / 100);
    let dmg = v * (1 - armorReduction(effArmor, this.depth)) * (1 - (lm.dr || 0) / 100);
    if (M.laststand && h.hp < S.maxHp * 0.35) dmg *= (1 - (0.2 + 0.1 * M.laststand));
    if (M.shield) { const take = Math.min(h.en, dmg * M.shield / 100); h.en -= take; dmg -= take; }

    // Energy Shield absorbs damage before Integrity!
    st.shieldDelay = 3.5;
    if (st.shield > 0) {
      const hadShield = st.shield;
      const absorb = Math.min(st.shield, dmg);
      st.shield -= absorb;
      dmg -= absorb;
      if (hadShield > 0 && st.shield <= 0.1) {
        this.events('shield_break', { x: player.x, z: player.z, idx: st.idx });
      }
      if (dmg <= 0.5) {
        this.floaters.push({ x: player.x, y: 2.3, z: player.z, text: `-${Math.round(absorb)} SH`, col: '#40e8ff', t: 0 });
        this.events('block', { dmg: Math.round(absorb), x: player.x, z: player.z, idx: st.idx });
        return;
      }
    }

    dmg = Math.max(1, Math.round(dmg));
    h.hp -= dmg;
    st.hurtFlash = 1;
    this.events(blocked ? 'block' : 'hurt', { dmg, x: player.x, z: player.z, idx: st.idx });
    this.floaters.push({ x: player.x, y: 2.3, z: player.z, text: blocked ? `${dmg} ▣` : String(dmg), col: '#ff4060', t: 0 });
    if (h.hp <= 0) {
      h.hp = 0;
      st.dashing = null;
      const anyOtherAlive = this.pStates.some((o) => o !== st && !o.downed && o.hero.hp > 0);
      if (this.pStates.length > 1 && anyOtherAlive) {
        st.downed = true;
        st.reviveProg = 0;
        this.floaters.push({ x: player.x, y: 2.6, z: player.z, text: `P${st.idx + 1} DOWN!`, col: '#ff2a6d', big: true, t: 0 });
        this.events('downed', { idx: st.idx, player, hero: h });
      } else {
        st.downed = true;
        st.reviveProg = 0;
        this.events('death', { idx: st.idx });
      }
    }
  }

  pickup(player, force) {
    const st = this.stateOf(player);
    if (st.downed || st.hero.hp <= 0) return;
    const h = st.hero;
    const inMenu = this.isMenuOpen(player);
    for (let i = this.loot.length - 1; i >= 0; i--) {
      const l = this.loot[i];
      if (!force && l.kind === 'item') {
        if (inMenu) continue;
        if (l.dropGrace > 0 && l.t < l.dropGrace) continue;
      }
      const d = Math.hypot(l.x - player.x, l.z - player.z);
      const reach = l.kind === 'item' ? (force === l ? 1.6 : 0.9) : 1.5;
      if (d > reach) continue;
      if (l.kind === 'item' && h.inv.length >= INV_SIZE) { if (force === l) this.events('full', { idx: st.idx }); continue; }
      this.loot.splice(i, 1);
      if (l.kind === 'credits') {
        for (const o of this.pStates) o.hero.credits += l.amount;
        this.floaters.push({ x: l.x, y: 1.0, z: l.z, text: `+${l.amount} ¢`, col: '#ffd02a', t: 0 });
        this.events('credits', { amount: l.amount, x: l.x, z: l.z, idx: st.idx });
      } else if (l.kind === 'score') {
        const ar = this.arcade;
        const mult = ar ? 1 + Math.min(7, Math.floor(ar.combo / 4)) : 1;
        const pts = (l.amount || 100) * mult;
        if (ar) ar.score += pts;
        this.floaters.push({ x: l.x, y: 1.3, z: l.z, text: `+${pts} PTS`, col: '#ffd02a', t: 0 });
        this.events('credits', { amount: pts, x: l.x, z: l.z, idx: st.idx });
      } else if (l.kind === 'food') {
        const healAmt = Math.round(st.stats.maxHp * 0.36);
        this.heal(healAmt, st);
        st.hero.en = Math.min(this.usableMaxEn(st), st.hero.en + Math.round(st.stats.maxEn * 0.45));
        this.floaters.push({ x: l.x, y: 1.8, z: l.z, text: `FOOD +${healAmt} HP`, col: '#39ff8a', big: true, t: 0 });
        this.events('stim', { x: l.x, z: l.z, idx: st.idx });
      } else if (l.kind === 'overdrive') {
        this.addBuff(st, { id: 'overdrive', name: 'OVERDRIVE', left: 10, col: [0.1, 0.95, 1.0], haste: 45, move: 25, dmgBoost: 40 });
        this.fx.push({ kind: 'nova', mode: RM_LAN, x: player.x, z: player.z, yaw: 0, r: 0.4, t: 0, life: 0.4, col: [0.1, 0.95, 1.0], emit: 6, max: 3.5 });
        this.floaters.push({ x: l.x, y: 2.1, z: l.z, text: 'OVERDRIVE!', col: '#05d9e8', big: true, t: 0 });
        this.events('arcade_overdrive', { x: l.x, z: l.z, idx: st.idx });
      } else if (l.kind === 'bomb') {
        const R = 15;
        this.fx.push({ kind: 'nova', mode: RM_CRASH, x: player.x, z: player.z, yaw: 0, r: 0.6, t: 0, life: 0.55, col: [1, 0.18, 0.65], emit: 8, max: R });
        this.shake = Math.max(this.shake, 0.9);
        this.floaters.push({ x: player.x, y: 2.5, z: player.z, text: 'SMART BOMB!', col: '#ff2a6d', big: true, t: 0 });
        this.events('arcade_bomb', { x: player.x, z: player.z, idx: st.idx });
        const bDmg = Math.round((st.stats.dmgRange[1] * 4.5) * (1 + this.depth * 0.2));
        for (const e of this.enemies) {
          if (e.dying) continue;
          const dx = e.x - player.x, dz = e.z - player.z, dist = Math.hypot(dx, dz);
          if (dist <= R) {
            this.damage(e, e.boss ? Math.round(bDmg * 0.4) : bDmg, true, dx / (dist || 1), dz / (dist || 1), 6, false, st);
            e.stun = Math.max(e.stun || 0, 1.6);
          }
        }
      } else if (l.kind === 'stim') {
        h.stims++;
        this.floaters.push({ x: l.x, y: 1.0, z: l.z, text: this.pStates.length > 1 ? `P${st.idx + 1} +1 stim` : '+1 stim', col: '#39ff8a', t: 0 });
        this.events('pickup_stim', { x: l.x, z: l.z, idx: st.idx });
      } else {
        h.inv.push(l.item);
        this.events('loot', { item: l.item, x: l.x, z: l.z, idx: st.idx });
      }
    }
  }

  nearestLivingPlayer(x, z, alivePlayers) {
    let best = null, bd = 1e9;
    for (const p of alivePlayers) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  targetPlayerFor(e, alivePlayers, nav, dt) {
    if (!alivePlayers.length) return this.player;
    if (alivePlayers.length === 1) return alivePlayers[0];
    e.tgtT = (e.tgtT || 0) - dt;
    if (e._tgtP && e.tgtT > 0 && alivePlayers.includes(e._tgtP)) return e._tgtP;
    e.tgtT = 0.2;
    let best = alivePlayers[0], bestScore = 1e9;
    for (const p of alivePlayers) {
      const d = Math.hypot(p.x - e.x, p.z - e.z);
      const visible = d < 18 && nav.los(e.x, e.z, p.x, p.z, 0.05);
      const score = visible ? d : d + 9;
      if (score < bestScore) { bestScore = score; best = p; }
    }
    e._tgtP = best;
    return best;
  }

  _tickDot(e, dt, key, dpsKey, accKey, ownKey, col) {
    if (e[key] <= 0) return false;
    e[key] -= dt;
    e[accKey] = (e[accKey] || 0) + e[dpsKey] * dt;
    if (e[accKey] >= 1 || (e[key] <= 0 && e[accKey] > 0.25)) {
      const v = Math.max(1, Math.round(e[accKey])); e[accKey] = 0;
      this.floaters.push({ x: e.x + (this.R() - 0.5) * 0.4, y: (e.A.by + 0.6) * e.scale, z: e.z, text: String(v), col, t: 0.25 });
      this.damage(e, v, false, 0, 0, 0, true, e[ownKey] ?? 0);
      if (e.dying) return true;
    }
    if (e[key] <= 0) e[dpsKey] = 0;
    return false;
  }

  // ------------------------------------------------------------ simulation step
  update(dt, playersInput, inputs) {
    this.time += dt;
    this.shake = Math.max(0, this.shake - dt * 1.5);
    let players;
    if (Array.isArray(playersInput)) players = playersInput;
    else { this._singlePlayer[0] = playersInput; players = this._singlePlayer; }
    this.players = players;
    this.player = players[0] || null;

    // Tick squad LAN auras (sustained reserved auras stay live while owner is up; timed bursts count down)
    let w = 0;
    for (let i = 0; i < this.lanAuras.length; i++) {
      const a = this.lanAuras[i];
      if (a.reserved) {
        const own = this.pStates[a.ownerIdx];
        if (!own || own.downed || own.reservedLan !== a.id) {
          a.left = 0;
          if (own && own.downed && own.reservedLan === a.id) own.reservedLan = null;
        } else {
          a.left = 1;
          a.reservePct = this.reservedPctOf(own);
          a.mult = (own.ab && own.ab.lan && own.ab.lan.lanMult) || a.mult;
          // Zero-Trust Mesh periodically tops up squad Energy Shields while reserved!
          if (a.shieldPct) {
            a.shieldTick = (a.shieldTick || 2.5) - dt;
            if (a.shieldTick <= 0) {
              a.shieldTick = 3.0;
              for (const pst of this.pStates) if (!pst.downed) this.grantShield(pst, Math.round(pst.stats.maxHp * a.shieldPct * 0.35 * a.mult));
            }
          }
        }
      } else {
        a.left -= dt;
      }
      if (a.left > 0) this.lanAuras[w++] = a;
    }
    this.lanAuras.length = w;

    // Per-player timers, buffs, shield recharge, regen, dashes, revives
    const alivePlayers = this._alivePlayers;
    alivePlayers.length = 0;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const st = this.stateOf(p);
      const h = st.hero, S = st.stats;
      const inp = Array.isArray(inputs) ? inputs[i] : null;
      const menuOpen = !!this.inputMenuOpen(p, inp);
      st.menuOpen = menuOpen;
      if (menuOpen) {
        st.dashing = null;
        p.path = null;
        p.target = null;
        p.speed = 0;
      }
      for (const k in st.cd) st.cd[k] = Math.max(0, st.cd[k] - dt);
      st.invuln = Math.max(0, st.invuln - dt);
      st.swing = Math.max(0, st.swing - dt / Math.max(0.12, st.swingDur || 0.25));
      st.comboTimer = Math.max(0, (st.comboTimer || 0) - dt);
      st.dashProg = st.dashing ? 1.0 : (st.dashProg || 0) * Math.exp(-dt * 10.5);
      st.hurtFlash = Math.max(0, (st.hurtFlash || 0) - dt * 3);
      let bw = 0;
      for (let bi = 0; bi < st.buffs.length; bi++) {
        const b = st.buffs[bi];
        b.left -= dt;
        if (b.left > 0) st.buffs[bw++] = b;
      }
      st.buffs.length = bw;

      if (!st.downed && h.hp > 0) {
        alivePlayers.push(p);
        const lm = this.liveMods(st);
        const capEn = this.usableMaxEn(st);
        h.en = Math.min(capEn, h.en + dt * (S.enRegen + (lm.enRegen || 0)));
        this.heal((S.regen + (lm.regen || 0)) * dt, st);
        if (st.healOver) {
          this.heal(st.healOver.rate * dt, st);
          st.healOver.left -= dt;
          if (st.healOver.left <= 0) st.healOver = null;
        }
        // Recharge innate Energy Shield after brief out-of-hit delay
        if (S.shieldMax > 0) {
          st.shieldDelay = Math.max(0, (st.shieldDelay || 0) - dt);
          if (st.shieldDelay <= 0 && st.shield < S.shieldMax) {
            st.shield = Math.min(S.shieldMax, st.shield + S.shieldMax * 0.16 * dt);
          }
        }
      }
      if (st.dashing && !st.downed) {
        const D = st.dashing, V = D.speed, ab = D.ab;
        // Differentiated ballistic ease-out dash curve: explosive launch (1.6x) -> sleek decelerating glide (0.55x)!
        const prog = 1 - Math.max(0, Math.min(1, D.left / Math.max(0.1, D.total || D.left)));
        const curveMult = 1.62 - 1.04 * prog * prog;
        const s = Math.min(D.left, V * curveMult * dt);
        const so = this.nav.stepInto(this._stepOut, p.x, p.z, (D.vx / V) * s, (D.vz / V) * s, 0.35);
        const nx = so[0], nz = so[1];
        const moved = Math.hypot(nx - p.x, nz - p.z);
        p.x = nx; p.z = nz;
        D.left -= s;
        if (this.R() < 0.8) {
          this.fx.push({ kind: 'trail', x: nx, z: nz, yaw: p.yaw, r: 0.45, t: 0, life: 0.25, col: ab.col, emit: 3.5 });
        }
        if (ab.k > 0) {
          for (const e of this.enemies) {
            if (e.dying || D.hit.has(e) || Math.hypot(e.x - nx, e.z - nz) > e.r + 0.95) continue;
            D.hit.add(e);
            const r = this.abDamage(ab, 1, st);
            this.damage(e, r.v, r.crit, D.vx / V, D.vz / V, 4, false, st);
          }
        }
        for (const b of this.phys.bodies) {
          if (b.dead || D.hitB.has(b) || Math.hypot(b.x - nx, b.z - nz) > b.bound + 0.6) continue;
          D.hitB.add(b);
          this.phys.hit(b, ab.k > 0 ? this.abDamage(ab, 1, st).v : 2, [(D.vx / V) * 160, 50, (D.vz / V) * 160], [b.x, b.y + b.h[1] * 0.5, b.z], 'melee');
        }
        if (D.left <= 1e-3 || moved < s * 0.2) st.dashing = null;
      }
    }

    // Co-op revive progress
    if (players.length > 1 && alivePlayers.length > 0) {
      for (const p of players) {
        const st = this.stateOf(p);
        if (!st.downed) continue;
        let helpers = 0;
        for (const a of alivePlayers) if (Math.hypot(a.x - p.x, a.z - p.z) < 2.6) helpers++;
        if (helpers > 0) {
          st.reviveProg = Math.min(1, st.reviveProg + dt * (0.5 + 0.25 * (helpers - 1)));
          if (st.reviveProg >= 1) {
            st.downed = false; st.reviveProg = 0;
            st.hero.hp = Math.round(st.stats.maxHp * 0.5);
            st.hero.en = Math.round(st.stats.maxEn * 0.5);
            st.invuln = 2.0;
            this.fx.push({ kind: 'nova', mode: RM_LAN, x: p.x, z: p.z, yaw: 0, r: 0.4, t: 0, life: 0.45, col: PLAYER_RGB[st.idx] || [0.2, 1, 0.8], emit: 5, max: 3.2 });
            this.floaters.push({ x: p.x, y: 2.5, z: p.z, text: 'REVIVED!', col: PLAYER_COLORS[st.idx] || '#39ff14', big: true, t: 0 });
            this.events('revive', { idx: st.idx, player: p, hero: st.hero });
          }
        } else {
          st.reviveProg = Math.max(0, st.reviveProg - dt * 0.25);
        }
      }
    }

    // Delayed orbital strikes
    w = 0;
    for (let i = 0; i < this.strikes.length; i++) {
      const sk = this.strikes[i];
      sk.t += dt;
      if (sk.t >= sk.delay) {
        sk.done = true;
        this.burst(sk.x, sk.z, sk.ab, true, 1, sk.owner || 0);
      } else {
        this.strikes[w++] = sk;
      }
    }
    this.strikes.length = w;

    // Lingering ground zones (Quarantine, Med-Beacon, Static Cloud, Blackwall Vortex, Napalm, Auto-Turret)
    w = 0;
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      z.left -= dt;
      z.tickT -= dt;
      const ost = this.stateOf(z.owner || 0);
      if (z.kind === 'vortex') {
        for (const e of this.enemies) {
          if (e.dying || e.boss) continue;
          const dx = z.x - e.x, dz = z.z - e.z, d = Math.hypot(dx, dz);
          if (d < z.r + e.r && d > 0.4) {
            const so = this.nav.stepInto(this._stepOut, e.x, e.z, (dx / d) * 3.8 * dt, (dz / d) * 3.8 * dt, e.r);
            e.x = so[0]; e.z = so[1];
          }
        }
      }
      if (z.tickT <= 0) {
        if (z.kind === 'turret') {
          z.tickT = 0.42;
          const tgt = this.nearestEnemyTo(z.x, z.z, z.r);
          if (tgt && this.nav.los(z.x, z.z, tgt.x, tgt.z, 0.05)) {
            const dx = tgt.x - z.x, dz = tgt.z - z.z, dl = Math.hypot(dx, dz) || 1;
            const r = this.abDamage(z.ab, 1, ost);
            this.shots.push({ x: z.x, z: z.z, y: 1.0, vx: (dx / dl) * 32, vz: (dz / dl) * 32, life: 0.45, dmg: r.v, crit: r.crit, mine: true, owner: ost.idx, col: z.col, pierce: 0, shape: SH_TRACER, small: true, ab: z.ab });
          }
        } else {
          z.tickT = 0.55;
          if (z.kind === 'quarantine' || z.kind === 'medzone') {
            for (const p of alivePlayers) {
              if (Math.hypot(p.x - z.x, p.z - z.z) <= z.r) {
                const pst = this.stateOf(p);
                const healAmt = Math.round(pst.stats.maxHp * (z.ab.healPct || 0.06) * 0.55);
                if (healAmt > 0 && pst.hero.hp < pst.stats.maxHp) {
                  this.heal(healAmt, pst);
                  if (this.R() < 0.45) this.floaters.push({ x: p.x, y: 2.1, z: p.z, text: `+${healAmt}`, col: '#39ff8a', t: 0.2 });
                }
                if (z.ab.enPct) pst.hero.en = Math.min(pst.stats.maxEn, pst.hero.en + z.ab.enPct * 0.55);
              }
            }
          }
          if (z.kind === 'quarantine' || z.kind === 'static' || z.kind === 'vortex' || z.kind === 'napalm') {
            for (const e of this.enemies) {
              if (e.dying || Math.hypot(e.x - z.x, e.z - z.z) > z.r + e.r) continue;
              if (z.ab.k > 0) {
                const r = this.abDamage(z.ab, 0.55, ost);
                this.damage(e, r.v, r.crit, 0, 0, 0, true, ost);
                if (this.R() < 0.55) this.floaters.push({ x: e.x, y: (e.A.by + 0.7) * e.scale, z: e.z, text: String(r.v), col: z.kind === 'napalm' ? '#ff8830' : '#65e8ff', t: 0.25 });
              }
              this.applyDebuffs(e, z.ab, 10, ost);
            }
          }
        }
      }
      // Blackwall Vortex ends in a System Crash!
      if (z.left <= 0 && z.kind === 'vortex') {
        this.burst(z.x, z.z, Object.assign({}, ABILITIES.crash, { radius: z.r, mult: ost.ab.nova.mult * 0.9, crater: 0 }), true, 1, ost.idx);
      }
      if (z.left > 0) this.zones[w++] = z;
    }
    this.zones.length = w;

    // Grenades in flight
    w = 0;
    for (let i = 0; i < this.grenades.length; i++) {
      const g = this.grenades[i];
      g.t += dt;
      if (g.t >= g.fuse) {
        g.done = true;
        this.burst(g.x1, g.z1, g.ab, true, 1, g.owner || 0);
      } else {
        this.grenades[w++] = g;
      }
    }
    this.grenades.length = w;

    this.updateFlow(alivePlayers);
    if (this.royale) this.updateRoyale(dt, alivePlayers);
    if (this.arcade) {
      if (this.arcade.comboT > 0) {
        this.arcade.comboT -= dt;
        if (this.arcade.comboT <= 0) this.arcade.combo = 0;
      }
      let spCnt = 0;
      for (let i = 0; i < this.enemies.length; i++) { const o = this.enemies[i]; if (!o.dying && o.A.spawner) spCnt++; }
      this.arcade.spawnersLeft = spCnt;
    }
    const nav = this.nav;
    const anyAlive = alivePlayers.length > 0;

    // Update squad leader & Server Admin uplink aura flags + glowing LAN link beams!
    const activeLeaders = this._activeLeaders;
    activeLeaders.length = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.dying && e.leader) activeLeaders.push(e);
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      e.leaderBuffed = false;
      e.adminLinked = false;
      if (e.dying || e.leader || e.boss) continue;
      for (let j = 0; j < activeLeaders.length; j++) {
        const ld = activeLeaders[j];
        const linkR = ld.A.admin ? 15.5 : 11;
        if (ld.pack === e.pack && Math.hypot(ld.x - e.x, ld.z - e.z) < linkR) {
          e.leaderBuffed = true;
          if (ld.A.admin) {
            e.adminLinked = true;
            e.orphaned = false;
            if (ld.state !== 'idle' && this.R() < dt * 1.55 && this.beams.length < 22) {
              this.addBeam(ld.x, this.floorY + 1.95 * ld.scale, ld.z, e.x, this.floorY + (e.A.thinClient ? 1.35 : e.A.by) * e.scale, e.z, [0.08, 0.95, 1.0], 0.032, 0.32, 7.5);
            }
          } else if (ld.state !== 'idle' && this.R() < dt * 0.45 && this.beams.length < 18) {
            this.addBeam(ld.x, this.floorY + 1.45 * ld.scale, ld.z, e.x, this.floorY + e.A.by * e.scale, e.z, [1, 0.72, 0.16], 0.03, 0.24, 6);
          }
          break;
        }
      }
    }

    // Rebuild 4m spatial hash for O(E) enemy separation (zero allocations)
    const sepN = this.enemies.length;
    if (this._sepNext.length < sepN) {
      let cap = this._sepNext.length;
      while (cap < sepN) cap *= 2;
      this._sepNext = new Int32Array(cap);
      this._sepCX = new Int32Array(cap);
      this._sepCZ = new Int32Array(cap);
    }
    const sepHead = this._sepHead;
    const sepNext = this._sepNext;
    const sepCX = this._sepCX;
    const sepCZ = this._sepCZ;
    sepHead.fill(-1);
    for (let i = 0; i < sepN; i++) {
      const e = this.enemies[i];
      if (e.dying) continue;
      const cx = Math.floor(e.x * 0.25);
      const cz = Math.floor(e.z * 0.25);
      sepCX[i] = cx;
      sepCZ[i] = cz;
      const h = ((cx * 73856093) ^ (cz * 19349663)) & 1023;
      sepNext[i] = sepHead[h];
      sepHead[h] = i;
    }

    // Enemies
    for (let ei = 0; ei < this.enemies.length; ei++) {
      const e = this.enemies[ei];
      e.flash = Math.max(0, e.flash - dt * 7);
      if (e.dying) { e.dying += dt; continue; }

      // Tick status debuffs & DoTs (Burn, Corrupt, Bleed)
      e.stun = Math.max(0, e.stun - dt);
      e.root = Math.max(0, e.root - dt);
      e.slow = Math.max(0, e.slow - dt); if (e.slow <= 0) e.slowAmt = 0;
      e.vuln = Math.max(0, e.vuln - dt); if (e.vuln <= 0) e.vulnAmt = 0;
      e.shred = Math.max(0, e.shred - dt); if (e.shred <= 0) e.shredAmt = 0;
      e.weaken = Math.max(0, e.weaken - dt); if (e.weaken <= 0) e.weakenAmt = 0;

      if (this._tickDot(e, dt, 'burn', 'burnDps', 'burnAcc', 'burnOwner', '#ff9a3a')) continue;
      if (this._tickDot(e, dt, 'corrupt', 'corruptDps', 'corruptAcc', 'corruptOwner', '#45ffaa')) continue;
      if (this._tickDot(e, dt, 'bleed', 'bleedDps', 'bleedAcc', 'bleedOwner', '#ff3060')) continue;

      const A = e.A;
      // Gauntlet Arcade destructible Spawner Pod: hovers, pulses, and warps in swarm minions until smashed!
      if (A.spawner) {
        e.phase += dt * 3.5;
        e.yaw += dt * 1.4;
        if (anyAlive) {
          const nearestP = this.nearestLivingPlayer(e.x, e.z, alivePlayers);
          const pd = nearestP ? Math.hypot(nearestP.x - e.x, nearestP.z - e.z) : 999;
          if (pd < 24) {
            e.cd -= dt;
            if (e.cd <= 0) {
              e.cd = Math.max(2.4, 4.2 - this.depth * 0.12) + this.R() * 1.1;
              let liveMobs = 0;
              for (let mi = 0; mi < this.enemies.length; mi++) { const o = this.enemies[mi]; if (!o.dying && !o.A.spawner) liveMobs++; }
              if (liveMobs < Math.round(30 * this.scale.capMult)) {
                const pool = ROSTER[this.level.theme] || ROSTER.drains;
                const nSpawn = this.scale.players >= 3 ? 3 : 2;
                this.fx.push({ kind: 'nova', mode: RM_LAN, x: e.x, z: e.z, yaw: 0, r: 0.3, t: 0, life: 0.35, col: [0.95, 0.2, 1.0], emit: 6, max: 2.4 });
                for (let k = 0; k < nSpawn; k++) {
                  const pick = pool[Math.floor(this.R() * pool.length)];
                  const ang = this.R() * 6.28;
                  const mob = this.spawn(pick[0], pick[1], e.x + Math.cos(ang) * 1.35, e.z + Math.sin(ang) * 1.35, { pack: -1 });
                  if (mob) mob.state = 'chase';
                }
              }
            }
          }
        }
        continue;
      }
      const nearP = this.nearestLivingPlayer(e.x, e.z, alivePlayers) || this.player;
      const nearDist = nearP ? Math.hypot(nearP.x - e.x, nearP.z - e.z) : 999;
      const targetP = e.state === 'idle' ? nearP : this.targetPlayerFor(e, alivePlayers, nav, dt);
      const dx = targetP.x - e.x, dz = targetP.z - e.z, dist = Math.hypot(dx, dz);
      if (Math.abs(e.kx) + Math.abs(e.kz) > 0.01) {
        const so = nav.stepInto(this._stepOut, e.x, e.z, e.kx * dt, e.kz * dt, e.r);
        e.x = so[0]; e.z = so[1];
        const k = Math.exp(-dt * 9); e.kx *= k; e.kz *= k;
      }
      if (e.state === 'idle') {
        e.aggroT -= dt;
        if (e.aggroT <= 0) {
          e.aggroT = 0.28;
          if (anyAlive) {
            const aggroR = e.boss ? 17 : A.sniper ? 16 : 12.5;
            for (const p of alivePlayers) {
              if (Math.hypot(p.x - e.x, p.z - e.z) < aggroR && nav.los(e.x, e.z, p.x, p.z, 0.05)) {
                e._tgtP = p;
                this.aggro(e);
                break;
              }
            }
          }
        }
        e.speed01 *= 0.9;
        continue;
      }
      if (!anyAlive) { e.speed01 *= 0.9; continue; }
      if (nearDist > 46) { e.state = 'idle'; e._tgtP = null; continue; }
      e.cd -= dt;

      // Stim Junkie: trigger toxic STIM RUSH overdose burst below 55% HP!
      if (A.junkie) {
        if (e.stimRush > 0) {
          e.stimRush = Math.max(0, e.stimRush - dt);
          e.hp = Math.max(1, e.hp - e.maxHp * 0.025 * dt);
        } else if (!e.stimUsed && e.hp < e.maxHp * 0.55 && e.stun <= 0) {
          e.stimUsed = true;
          e.stimRush = 3.8;
          e.col = [0.78, 1.0, 0.16];
          this.fx.push({ kind: 'nova', mode: RM_WAVE, x: e.x, z: e.z, yaw: 0, r: 0.35, t: 0, life: 0.35, col: [0.66, 1.0, 0.12], emit: 6, max: 2.2 });
          this.floaters.push({ x: e.x, y: 2.1, z: e.z, text: 'STIM RUSH!', col: '#a8ff1a', t: 0 });
        }
      }

      // Server Admin: periodically re-provision destroyed Thin Client underlings!
      if (A.admin && e.stun <= 0 && nearDist < 22) {
        e.provisionCd -= dt;
        if (e.provisionCd <= 0) {
          e.provisionCd = (e.boss ? 5.6 : 7.8) / Math.max(0.7, this.difficulty || 1.0);
          let packClients = 0, liveTotal = 0;
          for (let mi = 0; mi < this.enemies.length; mi++) {
            const o = this.enemies[mi];
            if (o.dying) continue;
            liveTotal++;
            if (o.pack === e.pack && o.A.thinClient) packClients++;
          }
          const wantMax = e.boss ? 5 : (this.scale.players >= 3 ? 4 : 3);
          const cap = Math.round(44 * this.scale.capMult);
          if (packClients < wantMax && liveTotal < cap) {
            const nSpawn = Math.min(wantMax - packClients, e.boss ? 2 : 1);
            this.fx.push({ kind: 'nova', mode: RM_LAN, x: e.x, z: e.z, yaw: 0, r: 0.4, t: 0, life: 0.48, col: [0.06, 0.95, 1.0], emit: 6.5, max: 3.4 });
            this.floaters.push({ x: e.x, y: 2.45 * e.scale, z: e.z, text: 'PROVISIONING...', col: '#05d9e8', t: 0 });
            for (let k = 0; k < nSpawn; k++) {
              const ang = this.R() * 6.28;
              const tc = this.spawn('thinclient', 'Thin Client', e.x + Math.cos(ang) * 1.55, e.z + Math.sin(ang) * 1.55, { pack: e.pack });
              if (tc) {
                tc.state = 'chase';
                tc.adminLinked = true;
                this.addBeam(e.x, this.floorY + 1.95 * e.scale, e.z, tc.x, this.floorY + 1.35, tc.z, [0.08, 0.98, 1.0], 0.05, 0.45, 9);
              }
            }
          }
        }
      }

      const face = Math.atan2(dx, dz);
      let mx = 0, mz = 0;
      const linkSpd = e.adminLinked ? 1.28 : e.orphaned ? 0.72 : (e.leaderBuffed ? 1.15 : 1);
      const rushSpd = e.stimRush > 0 ? 1.45 : 1;
      let spd = A.speed * (e.boss ? 0.92 : 1) * linkSpd * rushSpd * (1 - (e.slowAmt || 0));
      if (e.stun > 0 || e.root > 0) spd = 0;
      const ranged = !!A.range && !(e.boss && dist < 3.5) && !(A.leader && !A.admin && dist < 2.4) && !(A.thinClient && dist < 2.1);
      const reach = (A.reach || 1.5) * e.scale * (e.boss ? 0.8 : 1) + 0.35;
      const linkDmg = e.adminLinked ? 1.24 : e.orphaned ? 0.75 : (e.leaderBuffed ? 1.18 : 1);
      const effDmg = e.dmg * linkDmg * (1 - (e.weakenAmt || 0) / 100);

      if (e.state === 'wind') {
        if (e.stun > 0) { e.state = 'chase'; e.tell = 0; e.wind01 = 0; e.cd = 0.5; continue; }
        e.t -= dt;
        e.yaw += angDiff(face, e.yaw) * (1 - Math.exp(-dt * (A.sniper ? 3.5 : 6)));
        e.tell = 1;
        e.wind01 = Math.max(0, Math.min(1, 1 - e.t / Math.max(0.08, e.windMax || A.wind || 0.45)));
        // Sniper laser-sight telegraph beam!
        if (A.sniper && this.R() < 0.45) {
          this.addBeam(e.x, this.floorY + 1.3 * e.scale, e.z, e.x + Math.sin(e.yaw) * 16, this.floorY + 1.2, e.z + Math.cos(e.yaw) * 16, [1, 0.1, 0.12], 0.025, 0.06, 5);
        }
        if (e.t <= 0) {
          e.tell = 0;
          e.wind01 = 0;
          e.strike01 = 1.0;
          if (A.bomber) {
            // Kamikaze detonation!
            this.kill(e, this.pStates[0]);
            continue;
          } else if (e.windKind === 'melee') {
            for (const p of alivePlayers) {
              const pdx = p.x - e.x, pdz = p.z - e.z, pd = Math.hypot(pdx, pdz);
              if (pd < reach + 0.55 && Math.abs(angDiff(Math.atan2(pdx, pdz), e.yaw)) < 1.25) this.hurtPlayer(effDmg, p, e);
            }
            this.fx.push({ kind: 'arc', mode: RM_WAVE, x: e.x, z: e.z, yaw: e.yaw, r: reach * 0.9, arc: 0.3, t: 0, life: 0.14, col: e.col, emit: 4, y: 0 });
            if (e.boss || A.slam) {
              const sR = e.boss ? 5.2 : 3.2;
              this.fx.push({ kind: 'nova', mode: RM_WAVE, x: e.x, z: e.z, yaw: 0, r: 0.5, t: 0, life: 0.45, col: e.col, emit: 5, max: sR });
              for (const p of alivePlayers) if (Math.hypot(p.x - e.x, p.z - e.z) < sR) this.hurtPlayer(effDmg * (e.boss ? 0.55 : 0.4), p);
            }
          } else if (A.hacker) {
            // Enemy hacker fires homing virus bolt AND drops a debuff static pulse at player!
            const a = Math.atan2(dx, dz);
            this.shots.push({ x: e.x + Math.sin(a) * e.r, z: e.z + Math.cos(a) * e.r, y: 1.25 * e.scale, vx: Math.sin(a) * 11, vz: Math.cos(a) * 11, life: 2.3, dmg: effDmg, mine: false, col: [0.75, 0.28, 1.0], shape: SH_VIRUS, debuff: 'slow' });
            this.fx.push({ kind: 'nova', mode: RM_CRASH, x: targetP.x, z: targetP.z, yaw: 0, r: 0.4, t: 0, life: 0.45, col: [0.75, 0.25, 1.0], emit: 5, max: 3.0 });
            this.events('enemy_fire', { hacker: true, x: e.x, z: e.z });
            for (const p of alivePlayers) {
              if (Math.hypot(p.x - targetP.x, p.z - targetP.z) < 3.0) {
                this.addBuff(this.stateOf(p), { id: 'eslow', name: 'Hacked', left: 2.5, col: [0.75, 0.25, 1], slow: 0.3, weaken: 18 });
              }
            }
          } else if (A.sniper) {
            const a = e.yaw;
            this.shots.push({ x: e.x + Math.sin(a) * e.r, z: e.z + Math.cos(a) * e.r, y: 1.3 * e.scale, vx: Math.sin(a) * 28, vz: Math.cos(a) * 28, life: 1.2, dmg: effDmg, mine: false, col: [1, 0.15, 0.18], shape: SH_RAIL });
            this.addBeam(e.x, this.floorY + 1.3 * e.scale, e.z, e.x + Math.sin(a) * 15, this.floorY + 1.3, e.z + Math.cos(a) * 15, [1, 0.2, 0.2], 0.06, 0.18, 9);
            this.events('enemy_fire', { sniper: true, x: e.x, z: e.z });
          } else if (A.admin) {
            // Server Admin fires twin cyan virus packets AND overclocks its linked Thin Clients!
            const n = e.boss ? (4 + this.scale.players) : 2;
            this.events('enemy_fire', { hacker: true, x: e.x, z: e.z });
            for (let i = 0; i < n; i++) {
              const a = Math.atan2(dx, dz) + (i - (n - 1) / 2) * 0.22;
              this.shots.push({ x: e.x + Math.sin(a) * e.r, z: e.z + Math.cos(a) * e.r, y: 1.55 * e.scale, vx: Math.sin(a) * 12.5, vz: Math.cos(a) * 12.5, life: 2.4, dmg: effDmg * (e.boss ? 0.75 : 0.85), mine: false, col: [0.08, 0.95, 1.0], shape: SH_VIRUS });
            }
            for (let mi = 0; mi < this.enemies.length; mi++) {
              const o = this.enemies[mi];
              if (!o.dying && o.pack === e.pack && o.A.thinClient) {
                o.cd = Math.max(0.05, o.cd - 0.45);
                if (this.beams.length < 22) this.addBeam(e.x, this.floorY + 1.95 * e.scale, e.z, o.x, this.floorY + 1.35 * o.scale, o.z, [0.1, 1.0, 0.95], 0.04, 0.22, 8.5);
              }
            }
          } else if (A.thinClient) {
            // Thin Client fires rapid micro-arc data ping!
            const a = Math.atan2(dx, dz) + (e.orphaned ? (this.R() - 0.5) * 0.45 : (this.R() - 0.5) * 0.08);
            this.events('enemy_fire', { x: e.x, z: e.z });
            this.shots.push({ x: e.x + Math.sin(a) * e.r, z: e.z + Math.cos(a) * e.r, y: 1.25 * e.scale, vx: Math.sin(a) * 13.5, vz: Math.cos(a) * 13.5, life: 1.8, dmg: effDmg, mine: false, col: e.orphaned ? [1.0, 0.28, 0.16] : [0.18, 0.96, 0.78], shape: SH_ARC });
          } else {
            const n = e.boss ? (5 + this.scale.players) : (A.burst || (e.leader ? 3 : 1));
            const shape = A.type === A_DRONE ? SH_ORB : SH_TRACER;
            this.events('enemy_fire', { x: e.x, z: e.z });
            for (let i = 0; i < n; i++) {
              const spread = e.boss ? 0.2 : 0.14;
              const a = Math.atan2(dx, dz) + (i - (n - 1) / 2) * spread + (this.R() - 0.5) * 0.06;
              const y = A.type === A_DRONE ? 1.5 * e.scale : 1.25 * e.scale;
              const sp = shape === SH_TRACER ? 14 : 11.5;
              this.shots.push({ x: e.x + Math.sin(a) * e.r, z: e.z + Math.cos(a) * e.r, y, vx: Math.sin(a) * sp, vz: Math.cos(a) * sp, life: 2.2, dmg: effDmg * (e.boss ? 0.65 : n > 1 ? 0.72 : 1), mine: false, col: e.leader ? [1, 0.72, 0.2] : [1, 0.28, 0.3], shape });
            }
          }
          e.state = 'chase';
          e.cd = A.cd * (e.boss ? 0.68 : 1) * (e.stimRush > 0 ? 0.72 : 1) * (0.8 + this.R() * 0.4);
        }
      } else {
        const los = dist < 18 && (e.losT = (e.losT || 0) - dt) <= 0 ? (e.losT = 0.25, e.los = nav.los(e.x, e.z, targetP.x, targetP.z, 0.05)) : e.los;
        if (ranged) {
          if (los && dist < A.range) {
            const want = dist < A.range * 0.45 ? -1 : 0;
            mx = (dx / dist) * want + (dz / dist) * e.strafe * 0.6;
            mz = (dz / dist) * want - (dx / dist) * e.strafe * 0.6;
            if (this.R() < dt * 0.4) e.strafe *= -1;
            if (e.cd <= 0 && e.stun <= 0) {
              e.state = 'wind'; e.windKind = 'shot'; e.t = A.wind; e.windMax = e.t;
              if (A.sniper) this.events('enemy_sniper', { x: e.x, z: e.z });
            }
          } else {
            const f = this.flowDir(e.x, e.z);
            if (f) { mx = f[0]; mz = f[1]; }
          }
        } else if (dist < reach) {
          if (e.cd <= 0 && e.stun <= 0) {
            e.state = 'wind'; e.windKind = 'melee'; e.t = A.wind * (e.boss ? 1.15 : 1); e.windMax = e.t;
            if (A.bomber) this.events('enemy_beep', { x: e.x, z: e.z });
          }
        } else if (los && dist < 7) {
          mx = dx / dist; mz = dz / dist;
          if (A.junkie && dist > 1.8) {
            // Erratic wired zig-zag rush!
            const zig = Math.sin(this.time * (e.stimRush > 0 ? 8.5 : 5.4) + e.zigPhase) * 0.62;
            mx += (dz / dist) * zig;
            mz -= (dx / dist) * zig;
          }
        } else {
          const f = this.flowDir(e.x, e.z);
          if (f) { mx = f[0]; mz = f[1]; }
        }
        if (e.boss && e.cd <= 0 && dist >= reach && dist < 15 && los && e.state === 'chase') {
          e.state = 'wind'; e.windKind = 'shot'; e.t = 0.55; e.windMax = 0.55;
        }
        e.wind01 = (e.wind01 || 0) * Math.exp(-dt * 12);
        e.strike01 = Math.max(0, (e.strike01 || 0) - dt * 3.6);
        if (mx || mz) e.yaw += angDiff(Math.atan2(mx, mz), e.yaw) * (1 - Math.exp(-dt * 8));
        else e.yaw += angDiff(face, e.yaw) * (1 - Math.exp(-dt * 8));
      }
      const ecx = ei < sepN ? sepCX[ei] : Math.floor(e.x * 0.25);
      const ecz = ei < sepN ? sepCZ[ei] : Math.floor(e.z * 0.25);
      for (let dcz = -1; dcz <= 1; dcz++) {
        const ncz = ecz + dcz;
        for (let dcx = -1; dcx <= 1; dcx++) {
          const ncx = ecx + dcx;
          const bucket = ((ncx * 73856093) ^ (ncz * 19349663)) & 1023;
          for (let oi = sepHead[bucket]; oi !== -1; oi = sepNext[oi]) {
            if (oi === ei || sepCX[oi] !== ncx || sepCZ[oi] !== ncz) continue;
            const o = this.enemies[oi];
            if (o.dying) continue;
            const ox = e.x - o.x, oz = e.z - o.z;
            const min = e.r + o.r + 0.1;
            const d2 = ox * ox + oz * oz;
            if (d2 < min * min && d2 > 1e-8) {
              const od = Math.sqrt(d2);
              const f = ((min - od) / od) * 2.5;
              mx += ox * f; mz += oz * f;
            }
          }
        }
      }
      if (dist < e.r + 0.45 && dist > 1e-4) { mx -= (dx / dist) * 2; mz -= (dz / dist) * 2; }
      const ml = Math.hypot(mx, mz);
      if (ml > 1e-4 && spd > 0) {
        const s = Math.min(1, ml) * spd * dt;
        const ox = e.x, oz = e.z;
        const so = nav.stepInto(this._stepOut, e.x, e.z, (mx / ml) * s, (mz / ml) * s, e.r);
        e.x = so[0]; e.z = so[1];
        const moved = Math.hypot(e.x - ox, e.z - oz);
        e.phase += moved * (A.type === A_CRAWLER ? 4 : 2.6);
        e.speed01 += (Math.min(1, moved / dt / A.speed) - e.speed01) * (1 - Math.exp(-dt * 10));
      } else e.speed01 *= Math.exp(-dt * 8);
      if (A.type === A_DRONE) e.phase += dt * 1.5;
    }
    w = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.dying || e.dying < 0.7) this.enemies[w++] = e;
    }
    this.enemies.length = w;

    // Props
    const P = this.phys;
    if (P.bodies.length) {
      for (let i = 0; i < alivePlayers.length; i++) {
        const p = alivePlayers[i];
        if (!this.stateOf(p).menuOpen) P.pushCharacter(p, 0.35, 80, dt);
      }
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.dying) continue;
        if (isNearAny(e.x, e.z, 42, players)) P.pushCharacter(e, e.r, 60 * (e.A.bulk || 1) * (e.boss ? 4 : 1), dt);
      }
    }
    P.update(dt, alivePlayers);

    // Projectiles
    for (const s of this.shots) {
      s.life -= dt;
      if (s.home) {
        if (s.home.dying) s.home = null;
        else {
          const hx = s.home.x - s.x, hz = s.home.z - s.z, hl = Math.hypot(hx, hz) || 1, sp = Math.hypot(s.vx, s.vz);
          const k = 1 - Math.exp(-dt * 14);
          s.vx += ((hx / hl) * sp - s.vx) * k; s.vz += ((hz / hl) * sp - s.vz) * k;
          const nl = Math.hypot(s.vx, s.vz) || 1; s.vx = (s.vx / nl) * sp; s.vz = (s.vz / nl) * sp;
        }
      }
      const steps = 3;
      for (let k = 0; k < steps && s.life > 0; k++) {
        s.x += (s.vx * dt) / steps; s.z += (s.vz * dt) / steps;
        const [cx, cz] = nav.toCell(s.x, s.z);
        if (!nav.ok(cx, cz)) {
          s.life = 0;
          if (s.blastR) this.miniBlast(s);
          this.fx.push({ kind: 'spark', x: s.x, z: s.z, y: s.y, r: 0.1, t: 0, life: 0.15, col: s.col, emit: 6 });
          break;
        }
        const b = s.wide ? null : this.phys.shotHit(s.x, this.floorY + s.y, s.z);
        if (s.wide) {
          for (const pb of this.phys.bodies) {
            if (pb.dead || (s.hitB && s.hitB.has(pb)) || Math.hypot(pb.x - s.x, pb.z - s.z) > pb.bound + s.wide) continue;
            (s.hitB = s.hitB || new Set()).add(pb);
            this.phys.hit(pb, s.dmg, [s.vx * 4, 20, s.vz * 4], [pb.x, pb.y, pb.z], 'melee');
          }
        }
        if (b) {
          const l = Math.hypot(s.vx, s.vz);
          this.phys.hit(b, s.mine ? s.dmg : s.dmg * 0.6, [(s.vx / l) * 30, 6, (s.vz / l) * 30], [s.x, this.floorY + s.y, s.z], 'shot');
          this.phys.sparks([s.x, this.floorY + s.y, s.z], 5, 3, s.col, 7);
          if (s.blastR) this.miniBlast(s);
          s.life = 0;
          break;
        }
        if (s.mine) {
          const ownerSt = this.stateOf(s.owner || 0);
          // Virus Scan heals allies it passes through!
          if (s.healAlly) {
            for (const p of alivePlayers) {
              if (p.idx === ownerSt.idx || (s.healSet && s.healSet.has(p))) continue;
              if (Math.hypot(p.x - s.x, p.z - s.z) < 1.35) {
                (s.healSet = s.healSet || new Set()).add(p);
                const pst = this.stateOf(p);
                const amt = Math.round(pst.stats.maxHp * s.healAlly);
                this.heal(amt, pst);
                this.floaters.push({ x: p.x, y: 2.2, z: p.z, text: `+${amt}`, col: '#39ff8a', t: 0 });
              }
            }
          }
          for (const e of this.enemies) {
            if (e.dying || (s.hitSet && s.hitSet.has(e))) continue;
            if (Math.hypot(e.x - s.x, e.z - s.z) < e.r + (s.wide || 0.35)) {
              const l = Math.hypot(s.vx, s.vz) || 1;
              this.damage(e, s.dmg, s.crit, s.vx / l, s.vz / l, s.wide ? 4 : 2, false, ownerSt);
              if (s.ab) this.applyDebuffs(e, s.ab, s.dmg, ownerSt);
              (s.hitSet = s.hitSet || new Set()).add(e);
              if (s.blastR) this.miniBlast(s, e);
              // Packet Trace bounces heal nanites to the most wounded ally!
              if (s.ab && s.ab.id === 'packettrace' && alivePlayers.length) {
                let low = alivePlayers[0];
                for (const p of alivePlayers) if (this.stateOf(p).hero.hp / this.stateOf(p).stats.maxHp < this.stateOf(low).hero.hp / this.stateOf(low).stats.maxHp) low = p;
                const lst = this.stateOf(low);
                const hAmt = Math.round(lst.stats.maxHp * (s.ab.healAlly || 0.1));
                this.heal(hAmt, lst);
                this.addBeam(e.x, this.floorY + 1.1, e.z, low.x, this.floorY + 1.2, low.z, [0.3, 1, 0.75], 0.04, 0.28, 7);
                this.floaters.push({ x: low.x, y: 2.25, z: low.z, text: `+${hAmt}`, col: '#39ff8a', t: 0 });
              }
              if (s.chain > 0) {
                const jumpR = (s.ab && s.ab.jump) || 6.0;
                const nx = this.nearestEnemyTo(e.x, e.z, jumpR, s.hitSet);
                if (nx) {
                  this.addBeam(e.x, this.floorY + 1.1, e.z, nx.x, this.floorY + 1.1, nx.z, s.col, 0.055, 0.22, 10);
                  const dx = nx.x - e.x, dz = nx.z - e.z, dl = Math.hypot(dx, dz) || 1;
                  this.shots.push({
                    x: e.x, z: e.z, y: s.y, vx: (dx / dl) * 32, vz: (dz / dl) * 32, life: 0.5,
                    dmg: Math.max(1, Math.round(s.dmg * s.falloff)), crit: s.crit, mine: true, owner: s.owner || 0, col: s.col,
                    pierce: 0, chain: s.chain - 1, home: nx, falloff: s.falloff, hitSet: s.hitSet, shape: SH_ARC, ab: s.ab,
                  });
                }
                s.chain = 0;
              }
              if (--s.pierce < 0) s.life = 0;
              this.fx.push({ kind: 'spark', x: s.x, z: s.z, y: s.y, r: 0.1, t: 0, life: 0.15, col: s.col, emit: 6 });
              break;
            }
          }
        } else {
          for (const p of alivePlayers) {
            if (Math.hypot(p.x - s.x, p.z - s.z) < 0.55) {
              this.hurtPlayer(s.dmg, p);
              if (s.debuff === 'slow') this.addBuff(this.stateOf(p), { id: 'eslow', name: 'Slowed', left: 2.2, col: s.col, slow: 0.3 });
              s.life = 0;
              break;
            }
          }
        }
      }
    }
    w = 0;
    for (let i = 0; i < this.shots.length; i++) {
      if (this.shots[i].life > 0) this.shots[w++] = this.shots[i];
    }
    this.shots.length = w;

    // Contagion pulses
    if (this.contagion.length) {
      const list = this.contagion; this.contagion = [];
      const nCont = Math.min(4, list.length);
      for (let i = 0; i < nCont; i++) {
        const [x, z, ownerIdx] = list[i];
        const ost = this.stateOf(ownerIdx || 0);
        const ab = Object.assign({}, ABILITIES.crash, { id: 'crash', radius: 3.8, stun: 0.8, mult: (ost.ab.nova ? ost.ab.nova.mult : 1.0) * 0.55, crater: 0 });
        this.burst(x, z, ab, true, 1, ost.idx);
      }
    }

    w = 0;
    for (let i = 0; i < this.fx.length; i++) {
      const f = this.fx[i];
      f.t += dt;
      if (f.t < f.life) this.fx[w++] = f;
    }
    this.fx.length = w;
    w = 0;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      b.t += dt;
      if (b.t < b.life) this.beams[w++] = b;
    }
    this.beams.length = w;
    w = 0;
    for (let i = 0; i < this.floaters.length; i++) {
      const f = this.floaters[i];
      f.t += dt;
      if (f.t < 0.9) this.floaters[w++] = f;
    }
    this.floaters.length = w;
    for (let i = 0; i < this.loot.length; i++) this.loot[i].t += dt;
    for (let i = 0; i < alivePlayers.length; i++) this.pickup(alivePlayers[i], null);
  }

  miniBlast(s, directHit) {
    const ownerSt = this.stateOf(s.owner || 0);
    const R = s.blastR || 2.3;
    this.fx.push({ kind: 'nova', mode: s.shape === SH_SCAN ? RM_LAN : RM_WAVE, x: s.x, z: s.z, yaw: 0, r: 0.3, t: 0, life: 0.28, col: s.col, emit: 6, max: R });
    this.events('explode', { x: s.x, z: s.z, idx: ownerSt.idx });
    for (const e of this.enemies) {
      if (e.dying || e === directHit) continue;
      const dx = e.x - s.x, dz = e.z - s.z, d = Math.hypot(dx, dz);
      if (d <= R + e.r) this.damage(e, Math.round(s.dmg * 0.75), false, dx / (d || 1), dz / (d || 1), 4, false, ownerSt);
    }
  }

  // ------------------------------------------------------------ Street Royale wave director
  startRoyaleWave() {
    const ry = this.royale;
    if (!ry) return;
    ry.wave++;
    this.depth = Math.max(0, Math.floor((ry.wave - 1) * 1.35));
    ry.bossWave = ry.wave % 3 === 0;
    ry.state = 'active';
    ry.spawnT = 0;
    ry.pending = [];

    const R = this.R;
    const w = ry.wave;
    const total = Math.min(54, Math.round((8 + w * 3.4) * (this.scale.countMult || 1)));
    const pool = [
      ['thug', 'Street Punk', 4],
      ['junkie', 'Stim Junkie', 4],
      ['gunner', 'Neon Gunman', 3],
      ['drone', 'Security Drone', 2],
      ['crawler', 'Spider-Bot', 2],
    ];
    if (w >= 2) { pool.push(['brute', 'Chrome Brute', 2], ['hacker', 'Net Hacker', 2], ['riot', 'Riot Trooper', 2], ['thinclient', 'Thin Client', 3]); }
    if (w >= 3) { pool.push(['sniper', 'Rooftop Sniper', 2], ['bomber', 'Volatile Bomber', 2]); }
    const pick = () => {
      const tot = pool.reduce((a, p) => a + p[2], 0);
      let x = R() * tot;
      for (const p of pool) { x -= p[2]; if (x <= 0) return p; }
      return pool[0];
    };

    const nLeaders = w >= 2 ? Math.min(4, Math.floor(w / 2) + (this.scale.players >= 3 ? 1 : 0)) : 0;
    for (let i = 0; i < nLeaders; i++) {
      const isAdmin = (i % 2 === 1) || (w % 2 === 0 && i === 0);
      const packId = 500 + w * 10 + i;
      ry.pending.push({ arch: isAdmin ? 'admin' : 'commander', name: isAdmin ? 'Server Admin' : 'Syndicate Captain', leader: true, pack: packId });
      if (isAdmin) {
        for (let tc = 0; tc < 3; tc++) ry.pending.push({ arch: 'thinclient', name: 'Thin Client', pack: packId });
      }
    }
    for (let i = ry.pending.length; i < total; i++) {
      const r = pick();
      const elite = w >= 2 && R() < Math.min(0.26, 0.07 + w * 0.025);
      ry.pending.push({ arch: r[0], name: r[1], elite, pack: nLeaders ? 500 + w * 10 + (i % nLeaders) : -1 });
    }
    if (ry.bossWave) {
      const BOSS_NAMES = ['IRON SHOGUN', 'CHROME WARDEN', 'NULL ARCHON', 'APEX ENFORCER', 'SYNDICATE TITAN', 'BLACKWALL REAPER'];
      const bArch = ['brute', 'riot', 'gunner', 'drone'][Math.floor((w / 3 - 1) % 4)];
      const bName = BOSS_NAMES[Math.floor((w / 3 - 1) % BOSS_NAMES.length)];
      ry.pending.unshift({ arch: bArch, name: bName, boss: true, pack: -1 });
    }
    ry.totalWave = ry.pending.length;
    this.events('wave_start', { wave: w, count: ry.totalWave, bossWave: ry.bossWave });
  }

  updateRoyale(dt, alivePlayers) {
    const ry = this.royale;
    if (!ry || !alivePlayers.length) return;
    if (ry.state === 'intermission') {
      ry.timer -= dt;
      if (ry.timer <= 0) this.startRoyaleWave();
      return;
    }
    if (ry.pending.length) {
      ry.spawnT -= dt;
      let aliveEnemies = 0;
      for (let i = 0; i < this.enemies.length; i++) if (!this.enemies[i].dying) aliveEnemies++;
      if (ry.spawnT <= 0 && aliveEnemies < 28) {
        const batch = Math.min(ry.pending.length, ry.wave >= 5 ? 3 : 2);
        const cands = ry.spawns.filter(([sx, sz]) => {
          const minD = Math.sqrt(minDistSq(sx, sz, alivePlayers));
          return minD >= 15 && minD <= 48;
        });
        const useList = cands.length ? cands : ry.spawns;
        const basePt = useList[Math.floor(this.R() * useList.length)];
        for (let i = 0; i < batch; i++) {
          const spec = ry.pending.shift();
          const ang = this.R() * 6.28;
          const off = i === 0 ? 0 : 1.4 + this.R() * 1.4;
          const e = this.spawn(spec.arch, spec.name, basePt[0] + Math.cos(ang) * off, basePt[1] + Math.sin(ang) * off, spec);
          if (e) {
            e.state = 'chase';
            e.cd = 0.4 + this.R() * 0.5;
            if (spec.boss) this.boss = e;
          }
        }
        ry.spawnT = Math.max(0.32, 0.72 - ry.wave * 0.03);
      }
    }
    let living = 0;
    for (let i = 0; i < this.enemies.length; i++) if (!this.enemies[i].dying) living++;
    if (ry.pending.length === 0 && living === 0) {
      const credBonus = 35 + ry.wave * 18;
      const xpBonus = 30 + ry.wave * 15;
      for (const st of this.pStates) {
        st.hero.credits += credBonus;
        if (st.downed || st.hero.hp <= 0) {
          st.downed = false; st.reviveProg = 0;
          st.hero.hp = Math.round(st.stats.maxHp * 0.65);
          st.hero.en = Math.round(st.stats.maxEn * 0.65);
        } else {
          st.hero.hp = Math.min(st.stats.maxHp, st.hero.hp + Math.round(st.stats.maxHp * 0.25));
          st.hero.en = Math.min(this.usableMaxEn(st), st.hero.en + Math.round(st.stats.maxEn * 0.35));
        }
      }
      this.gainXp(xpBonus);
      const [sx, sz] = ry.supplyPos;
      const cls = this.heroes[Math.floor(this.R() * this.heroes.length)].cls;
      const rar = ry.bossWave ? Math.min(3, 2 + (this.R() < 0.4 ? 1 : 0)) : Math.min(3, 1 + (this.R() < 0.3 ? 1 : 0));
      this.drop(sx, sz, 'item', 1, makeItem((this.R() * 1e9) | 0, this.depth + 1, { rarity: rar, cls }), { dropGrace: 0 });
      this.drop(sx + 1.1, sz, 'stim', 1);
      if (this.scale.players >= 2) this.drop(sx - 1.1, sz, 'item', 1, makeItem((this.R() * 1e9) | 0, this.depth + 1, { rarity: rar, cls }), { dropGrace: 0 });
      this.fx.push({ kind: 'nova', mode: RM_LAN, x: sx, z: sz, yaw: 0, r: 0.4, t: 0, life: 0.6, col: [1, 0.82, 0.16], emit: 7, max: 5.5 });
      ry.state = 'intermission';
      ry.timer = 5.5;
      this.events('wave_clear', { wave: ry.wave, kills: ry.kills, credBonus, xpBonus, bossWave: ry.bossWave });
    }
  }

  // ------------------------------------------------------------ render packing (zero-allocation)
  pack(playersInput, isDungeon = false, isVisibleFn = null) {
    let players;
    if (Array.isArray(playersInput)) players = playersInput;
    else { this._singlePlayer[0] = playersInput; players = this._singlePlayer; }
    this._packPlayers = players;
    this._packN = 0;
    this._packNLights = 0;
    const enemyVisR = isDungeon ? 18.2 : PACK_NEAR_R;
    const enemyVisR2 = enemyVisR * enemyVisR;

    const put = this._putFn;
    const light = this._lightFn;
    const near = this._nearFn;
    const fy = this.floorY;
    const T = this.time;

    // Dynamic lights
    if (players.length > 1) {
      for (let i = 0; i < players.length; i++) {
        const p = players[i], st = this.stateOf(p);
        if (!p.visible) continue;
        const col = PLAYER_RGB[st.idx] || PLAYER_RGB[0];
        const pulse = st.downed ? (0.15 + 0.2 * (0.5 + 0.5 * Math.sin(T * 10))) : 0.32;
        light(p.x, fy + 1.15, p.z, 5.5, col, pulse);
      }
    }
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      light(z.x, fy + 1.1, z.z, z.r + 4, z.col, 0.75);
    }
    for (let i = 0; i < this.fx.length; i++) {
      const f = this.fx[i];
      const k = f.t / f.life;
      if (f.kind === 'arc') light(f.x + Math.sin(f.yaw) * f.r * 0.7, fy + 1.0, f.z + Math.cos(f.yaw) * f.r * 0.7, 7, f.col, 0.9 * (1 - k));
      else if (f.kind === 'nova') {
        const r = 0.5 + ((f.max || 6.5) - 0.5) * Math.sqrt(k);
        light(f.x, fy + 1.2, f.z, r + 6, f.col, 1.6 * (1 - k));
      } else if (f.kind === 'spark') light(f.x, fy + f.y, f.z, 4.5, f.col, 0.7 * (1 - k));
      else if (f.kind === 'trail') light(f.x, fy + 1.0, f.z, 4, f.col, 0.25 * (1 - k));
    }
    for (let i = 0; i < this.shots.length; i++) {
      const s = this.shots[i];
      light(s.x, fy + s.y, s.z, s.mine ? 8 : 7, s.col, s.mine ? 0.48 : 0.35);
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.dying) continue;
      if (isDungeon && (minDistSq(e.x, e.z, players) > enemyVisR2 || (isVisibleFn && !isVisibleFn(e.x, e.z)))) continue;
      if (e.flash > 0.05) light(e.x, fy + e.A.by * e.scale, e.z, 4, COL_FLASH, 0.35 * e.flash);
      else if (e.leader) light(e.x, fy + 1.4, e.z, 5.5, e.col, 0.32);
    }
    for (let i = 0; i < this.loot.length; i++) {
      const l = this.loot[i];
      if (isDungeon && (minDistSq(l.x, l.z, players) > enemyVisR2 || (isVisibleFn && !isVisibleFn(l.x, l.z)))) continue;
      if (l.kind === 'item' && l.item.rarity >= 1) light(l.x, fy + 0.6, l.z, 3.5, RARITY_RGB[l.item.rarity] || RARITY_RGB[0], 0.06 * l.item.rarity);
    }
    this.phys.packLights(light, near);
    for (let i = 0; i < this.grenades.length; i++) {
      const g = this.grenades[i];
      light(g.x1, fy + 0.4, g.z1, 4, COL_GRENADE_L, 0.12 + 0.2 * (g.t / g.fuse));
    }

    const nCand = this._packNLights;
    const maxL = isDungeon ? Math.min(MAX_DLIGHTS, 20) : MAX_DLIGHTS;
    const tmp = this._lightTmp, dst = this.lightBuf;
    if (nCand <= 8 && nCand <= maxL) {
      this.nLights = nCand;
      const nFloats = nCand * DLIGHT_FLOATS;
      for (let i = 0; i < nFloats; i++) dst[i] = tmp[i];
    } else {
      // Always sort brightest lights first when >8 so shader per-pixel light cap picks the strongest lights
      const idx = this._lightIdx;
      sortLightIdx(idx, this._lightScore, nCand);
      const take = Math.min(nCand, maxL);
      this.nLights = take;
      for (let i = 0; i < take; i++) {
        const so = idx[i] * DLIGHT_FLOATS, doff = i * DLIGHT_FLOATS;
        dst[doff]     = tmp[so];     dst[doff + 1] = tmp[so + 1];
        dst[doff + 2] = tmp[so + 2]; dst[doff + 3] = tmp[so + 3];
        dst[doff + 4] = tmp[so + 4]; dst[doff + 5] = tmp[so + 5];
        dst[doff + 6] = tmp[so + 6]; dst[doff + 7] = tmp[so + 7];
      }
    }

    // 1. Beams (lightning chains, LAN links, rail traces, orbital lance, sniper lasers)
    for (let i = 0; i < this.beams.length; i++) {
      const bm = this.beams[i];
      const k = 1 - bm.t / bm.life;
      const my = (bm.y0 + bm.y1) * 0.5;
      const halfL = Math.hypot(bm.x1 - bm.x0, bm.y1 - bm.y0, bm.z1 - bm.z0) * 0.5 + bm.r + 0.35;
      put(bm.x0, bm.y0, bm.z0, A_BEAM, 0, bm.t * 25, 1, 0, bm.col, bm.emit * k, bm.r * (0.45 + 0.55 * k), 0, halfL, my - bm.y0, bm.x1, bm.y1, bm.z1, 0);
    }

    // 2. Lingering Ground Zones (Quarantine, Static Cloud, Vortex, Napalm, Med-Beacon, Turret)
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      const fade = Math.min(1, z.left / 0.8);
      if (z.kind === 'turret') {
        put(z.x, fy, z.z, A_DRONE, T * 2.5, T * 3, 0.72, 0, z.col, 4.5 * fade, 0, 0, 0.8, 1.1);
        put(z.x, fy, z.z, A_RING, 0, RM_ZONE, 1, 0, z.col, 2.2 * fade, 1.25, 1, 1.5, 0.25);
      } else {
        const rmode = z.kind === 'vortex' ? RM_CRASH : RM_ZONE;
        put(z.x, fy, z.z, A_RING, T * (z.kind === 'vortex' ? 3.5 : 0.7), rmode, 1, 0, z.col, 3.6 * fade, z.r, 1, z.r + 0.6, 0.7);
      }
    }

    // 3. Active LAN Aura rings around players (subtle telemetry halo at feet!)
    if (this.lanAuras.length) {
      const topLan = this.lanAuras[this.lanAuras.length - 1];
      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (!p.visible || this.stateOf(p).downed) continue;
        put(p.x, fy, p.z, A_RING, T * 1.4, RM_LAN, 1, 0, topLan.col, 2.2, 0.88, 1, 1.25, 0.2);
      }
    }

    // 4. Burst & Slash FX
    for (let i = 0; i < this.fx.length; i++) {
      const f = this.fx[i];
      const k = f.t / f.life;
      if (f.kind === 'arc') {
        const r = f.r * (0.7 + 0.3 * k);
        put(f.x, fy, f.z, A_RING, f.yaw, f.mode || RM_WAVE, 1, 0, f.col, f.emit * (1 - k), r, f.arc, r + 0.4, 1.0);
      } else if (f.kind === 'nova') {
        const r = 0.5 + ((f.max || 6.5) - 0.5) * Math.sqrt(k);
        const mode = f.mode || RM_WAVE;
        put(f.x, fy, f.z, A_RING, (f.yaw || 0) + k * 2.0, mode, 1, 0, f.col, f.emit * (1 - k), r, 1, r + 0.6, mode === RM_CRASH ? 1.1 : 0.35);
      } else if (f.kind === 'trail') {
        const sc = 2.2 * (1 - k) + 0.05;
        put(f.x, fy + 1.0 - 1.1 * sc, f.z, A_BOLT, f.yaw || 0, 0, sc, 0, f.col, f.emit * (1 - k), SH_ORB, 0, 0.25 * sc + 0.3, 1.1 * sc);
      } else if (f.kind === 'spark') {
        const sc = 1.0 + k * 1.5;
        put(f.x, fy + f.y - 1.1 * sc, f.z, A_BOLT, 0, 0, sc, 0, f.col, f.emit * (1 - k), SH_ORB, 0, 0.25 * sc + 0.3, 1.1 * sc);
      }
    }

    // 5. Distinct Projectiles (crescent wave, tracer slug, arc bolt, rail lance, virus cube, rocket, shuriken, scan bar)
    for (let i = 0; i < this.shots.length; i++) {
      const s = this.shots[i];
      const syaw = Math.atan2(s.vx, s.vz);
      if (s.wave !== undefined) {
        put(s.x, fy, s.z, A_RING, s.wave, RM_WAVE, 1, 0, s.col, 6.5, 1.15, 0.5, 1.6, 1.0);
        continue;
      }
      const shape = s.shape !== undefined ? s.shape : (s.small ? SH_TRACER : SH_ORB);
      const sc = shape === SH_SCAN ? 1.35 : shape === SH_RAIL ? 1.15 : shape === SH_ROCKET ? 1.05 : s.small ? 0.72 : s.mine ? 1.0 : 1.15;
      const bRad = shape === SH_SCAN ? 1.6 : shape === SH_RAIL ? 1.1 : (0.45 * sc + 0.35);
      put(s.x, fy + s.y - 1.1 * sc, s.z, A_BOLT, syaw, T * 8, sc, 0, s.col, 7.5, shape, 0, bRad, 1.1 * sc);
    }

    // 6. Thrown Canisters / Grenades
    for (let i = 0; i < this.grenades.length; i++) {
      const g = this.grenades[i];
      const k = Math.max(0, Math.min(1, g.t / Math.max(0.01, g.fuse * 0.75)));
      const x = g.x0 + (g.x1 - g.x0) * k, z = g.z0 + (g.z1 - g.z0) * k, y = 1.3 * (1 - k) + 3.2 * k * (1 - k) + 0.12;
      const blink = Math.sin(g.t * (14 + g.t * 40)) > 0 ? 7 : 2.0;
      const col = g.ab && g.ab.id === 'napalm' ? COL_NAPALM : COL_FRAG;
      put(x, fy + y - 1.1 * 0.65, z, A_BOLT, g.t * 8, g.t * 10, 0.65, 0, col, blink, SH_ROCKET, 0, 0.6, 0.7);
    }

    // 7. Enemies (masked to live player vision in dungeons so Fog of War hides unseen enemies!)
    const es = this._nearEnemies;
    es.length = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!isNearAny(e.x, e.z, enemyVisR, players)) continue;
      const d2 = minDistSq(e.x, e.z, players);
      if (isDungeon && (d2 > enemyVisR2 || (isVisibleFn && !isVisibleFn(e.x, e.z)))) continue;
      e._d2 = d2;
      es.push(e);
    }
    if (es.length > 1) es.sort(cmpD2);
    for (let i = 0; i < es.length; i++) {
      const e = es[i];
      const A = e.A;
      let sc = e.scale, flash = e.flash * 0.8 + (e.tell ? 0.15 + 0.15 * Math.sin(T * 42) : 0), y = fy;
      if (e.dying) { const k = Math.min(1, e.dying / 0.7); sc *= 1 - k * 0.85; flash = 1 - k; y -= k * 0.3; }
      const emit = e.boss ? 5.5 : e.elite ? 4.5 : e.leader ? 4.0 : 3.0;
      let col = e.col;
      if (e.root > 0) col = COL_ROOT;
      else if (e.corrupt > 0) col = COL_CORRUPT;
      else if (e.vuln > 0) col = COL_VULN;
      // Pack subtype marker in aux1 (speed01 + integer flag for riot shield / leader crown in shader!)
      // Pack telegraph wind-up & strike snap into A.e (e0=wind01, e1=strike01, e2=isRangedWind, e3=0)
      const flag = A.frontShield ? 2.0 : e.leader ? 4.0 : 0.0;
      put(e.x, y, e.z, A.type, e.yaw, e.phase, sc, flash, col, emit, A.bulk || 1, Math.min(0.95, e.speed01) + flag, A.br * sc, A.by * sc, e.wind01 || 0, e.strike01 || 0, e.windKind === 'shot' ? 1 : 0, 0);
      // Leader or Gauntlet Spawner Pod ground ring!
      if ((e.leader || A.spawner) && !e.dying) {
        const ringCol = A.spawner ? COL_SPAWNER : (A.admin ? [0.06, 0.92, 1.0] : (e.boss ? col : COL_LEADER_RING));
        put(e.x, fy, e.z, A_RING, T * (A.spawner ? 2.4 : A.admin ? 1.8 : 1.2), A.spawner ? RM_CRASH : RM_LAN, 1, 0, ringCol, A.spawner ? 4.2 : 3.2, e.r + 0.55, 1, e.r + 0.9, 0.22);
      }
    }

    // 8. Loot & Arcade Pickups
    for (let i = 0; i < this.loot.length; i++) {
      const l = this.loot[i];
      if (!isNearAny(l.x, l.z, PACK_NEAR_R, players)) continue;
      if (l.kind === 'item') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + T * 3, 1, 0, RARITY_RGB[l.item.rarity] || RARITY_RGB[0], 2.5 + l.item.rarity, 0, 0, 0.5, 0.35);
      else if (l.kind === 'stim' || l.kind === 'food') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + T * 3.5, l.kind === 'food' ? 0.95 : 0.6, 0, COL_STIM, 4.2, 0, 0, 0.45, 0.25);
      else if (l.kind === 'overdrive') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + T * 5, 1.05, 0, COL_OVERDRIVE, 5.2, 0, 0, 0.5, 0.3);
      else if (l.kind === 'bomb') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + T * 5, 1.05, 0, COL_BOMB, 5.4, 0, 0, 0.5, 0.3);
      else put(l.x, fy, l.z, A_CHIP, l.phase + T * 2, 0, 1, 0, COL_CHIP, 3.2, 0, 0, 0.3, 0.1);
    }

    // 9. Physics props, fire, bursts, smoke (packed directly into this.buf, zero deferred allocs)
    this.phys.packActors(put, near, players, this._nearBodies);

    const n = this._packN;
    this.count = n;

    if (this.craterDirty) {
      const C = this.craterBuf;
      this.nCraters = this.craters.length;
      for (let i = 0; i < this.nCraters; i++) {
        const c = this.craters[i], o = i * CRATER_FLOATS;
        C[o] = c.x; C[o + 1] = c.y; C[o + 2] = c.z; C[o + 3] = c.r;
        C[o + 4] = c.t; C[o + 5] = 0; C[o + 6] = 0; C[o + 7] = 0;
      }
    }
    return n;
  }
}

export { Sim as CombatSim };
export const ARCHETYPES = ARCH;
void VOID;
