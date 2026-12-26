// Combat for SHAPE//DESCENT: enemies, projectiles, effects, loot on the floor.
// Supports 1 to 4 local co-op players with enemy strength/count scaling, loot scaling,
// multi-source flow field pathfinding, downed/revive state, and per-player combat stats.

import { mulberry, VOID } from './layout.js';
import { LV } from './rules.js';
import { makeItem, heroStats, xpToNext, RARITY, INV_SIZE, armorReduction } from './items.js';
import { ABILITIES, STIM, abilityStats, attackStats, abilityId } from './classes.js';
import { MAX_ACTORS, ACTOR_FLOATS, MAX_DLIGHTS, DLIGHT_FLOATS } from '../renderer.js';
import { Physics } from './physics.js';

// shader actor types
const A_HUMAN = 0, A_DRONE = 1, A_CRAWLER = 2, A_BRUTE = 3, A_BOLT = 4, A_RING = 5, A_LOOT = 6, A_CHIP = 7;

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
    countMult: +(1 + k * 0.38).toFixed(2),   // 1.00x / 1.38x / 1.76x / 2.14x enemies per pack
    capMult: +(1 + k * 0.42).toFixed(2),     // 1.00x / 1.42x / 1.84x / 2.26x level enemy cap
    eliteBonus: +(k * 0.06).toFixed(2),      // +6% elite pack chance per extra player
    bossEscorts: 3 + k * 2,                  // 3 / 5 / 7 / 9 escorts on boss floors
    hpMult: +(1 + k * 0.55).toFixed(2),      // 1.00x / 1.55x / 2.10x / 2.65x enemy HP
    bossHpMult: +(1 + k * 0.65).toFixed(2),  // 1.00x / 1.65x / 2.30x / 2.95x boss HP
    dmgMult: +(1 + k * 0.16).toFixed(2),     // 1.00x / 1.16x / 1.32x / 1.48x enemy damage
    lootMult: +(1 + k * 0.55).toFixed(2),    // 1.00x / 1.55x / 2.10x / 2.65x item & stim drops
    luckBonus: +(k * 0.25).toFixed(2),       // +0.25 / +0.50 / +0.75 rarity luck
    creditMult: +(1 + k * 0.40).toFixed(2),  // 1.00x / 1.40x / 1.80x / 2.20x credits
  };
}

// archetypes: body, hit points, damage, move speed, radius, attack
const ARCH = {
  thug:    { type: A_HUMAN, bulk: 1.0, hp: 34, dmg: 7, speed: 3.7, r: 0.4, reach: 1.5, cd: 1.1, wind: 0.32, xp: 8, by: 0.95, br: 1.1 },
  gunner:  { type: A_HUMAN, bulk: 0.85, hp: 24, dmg: 6, speed: 3.2, r: 0.38, range: 10, cd: 1.7, wind: 0.45, xp: 9, by: 0.95, br: 1.1 },
  drone:   { type: A_DRONE, hp: 18, dmg: 5, speed: 4.3, r: 0.5, range: 9, cd: 1.35, wind: 0.35, xp: 8, by: 1.5, br: 0.85 },
  crawler: { type: A_CRAWLER, hp: 15, dmg: 5, speed: 5.8, r: 0.5, reach: 1.3, cd: 0.8, wind: 0.2, xp: 6, by: 0.4, br: 1.0 },
  brute:   { type: A_BRUTE, bulk: 1.7, hp: 95, dmg: 15, speed: 2.7, r: 0.65, reach: 2.1, cd: 1.9, wind: 0.55, xp: 22, by: 1.0, br: 1.35 },
};
// [archetype, name, weight] per theme
const ROSTER = {
  drains:   [['crawler', 'Sludge crawler', 5], ['thug', 'Drain scavver', 4], ['brute', 'Sewer hulk', 2]],
  market:   [['thug', 'Tong enforcer', 5], ['gunner', 'Market shooter', 4], ['drone', 'Hawker drone', 3]],
  vault:    [['drone', 'Sentinel drone', 5], ['crawler', 'Data mite', 4], ['gunner', 'Archive warden', 3]],
  foundry:  [['crawler', 'Scrap spider', 4], ['drone', 'Welder drone', 4], ['brute', 'Forge golem', 2]],
  arcology: [['gunner', 'Security officer', 5], ['drone', 'Gardener drone', 3], ['thug', 'Exec bodyguard', 4]],
  chapel:   [['thug', 'Signal cultist', 5], ['crawler', 'Choir crawler', 4], ['brute', 'Deacon hulk', 2]],
};
const BOSS = {
  drains: ['brute', 'THE PUMP KING'], market: ['brute', 'MADAME LANTERN'], vault: ['drone', 'ARCHIVIST-0'],
  foundry: ['brute', 'THE CRUCIBLE'], arcology: ['drone', 'THE GARDENER'], chapel: ['brute', 'THE BROADCAST SAINT'],
};
const ELITE_WORDS = ['Overclocked', 'Chromed', 'Feral', 'Shielded', 'Burning', 'Hollow'];
const CLASS_BULK = { ronin: 1.0, netrunner: 0.84, gunslinger: 1.15 };

export const MAX_CRATERS = 48;
export const CRATER_FLOATS = 8; // (center, radius) + (birth time, -, -, -)

const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const angDiff = (a, b) => { const d = a - b; return Math.atan2(Math.sin(d), Math.cos(d)); };

function makePlayerState(hero, idx) {
  return {
    idx,
    hero,
    stats: null,
    ab: {},
    atk: null,
    cd: { attack: 0, pulse: 0, nova: 0, dash: 0, stim: 0 },
    invuln: 0,
    dashing: null,
    swing: 0,
    hurtFlash: 0,
    nextCrit: false,
    healOver: null,
    downed: false,
    reviveProg: 0,
  };
}

export class Sim {
  // ctx: { nav, layout?, level?, theme?, hero, heroes?, seed, floorY, bodies?, events(type, data) }
  constructor(ctx) {
    Object.assign(this, ctx);
    this.R = mulberry((ctx.seed || 1) ^ 0x51ed270b);
    this.enemies = []; this.shots = []; this.fx = []; this.loot = []; this.floaters = [];
    this.time = 0;
    this.depth = ctx.level ? ctx.level.depth : 0;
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
      st.downed = st.hero.hp <= 0;
    }

    this.buf = new Float32Array(MAX_ACTORS * ACTOR_FLOATS);
    this.lightBuf = new Float32Array(MAX_DLIGHTS * DLIGHT_FLOATS);
    this.nLights = 0;
    this.count = 0;
    this.phys = new Physics({ nav: this.nav, floorY: this.floorY, specs: ctx.bodies, sim: this });
  }

  // Backwards-compatible accessors delegating to Player 1 (slot 0)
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
  get shake() { return this.phys.shake; }
  set shake(v) { this.phys.shake = Math.min(1.5, Math.max(this.phys.shake, v)); }

  stateOf(p) {
    if (typeof p === 'number') return this.pStates[p] || this.pStates[0];
    if (p && typeof p.idx === 'number' && this.pStates[p.idx]) return this.pStates[p.idx];
    return this.pStates[0];
  }

  syncParty(heroes) {
    const oldScale = this.scale;
    this.heroes = heroes;
    const next = [];
    for (let i = 0; i < heroes.length; i++) {
      const existing = this.pStates.find((s) => s.hero === heroes[i]);
      if (existing) {
        existing.idx = i;
        next.push(existing);
      } else {
        const st = makePlayerState(heroes[i], i);
        this.refreshState(st);
        if (st.hero.hp === null || st.hero.hp === undefined || st.hero.hp <= 0) st.hero.hp = st.stats.maxHp;
        if (st.hero.en === undefined) st.hero.en = st.stats.maxEn;
        next.push(st);
      }
    }
    this.pStates = next;
    this.scale = partyScale(this.heroes.length);
    this.refreshStats();
    // Smoothly rescale remaining idle/undamaged enemies on mid-run drop-in/drop-out
    if (oldScale.players !== this.scale.players) {
      const hpRatio = this.scale.hpMult / oldScale.hpMult;
      const bossRatio = this.scale.bossHpMult / oldScale.bossHpMult;
      const dmgRatio = this.scale.dmgMult / oldScale.dmgMult;
      for (const e of this.enemies) {
        if (e.dying) continue;
        const r = e.boss ? bossRatio : hpRatio;
        const pct = e.hp / Math.max(1, e.maxHp);
        e.maxHp = Math.max(1, Math.round(e.maxHp * r));
        e.hp = Math.max(1, Math.round(e.maxHp * pct));
        e.dmg = e.dmg * dmgRatio;
      }
    }
  }

  refreshState(st) {
    const S = st.stats = heroStats(st.hero);
    st.ab = {};
    for (const slot of ['pulse', 'nova', 'dash']) st.ab[slot] = abilityStats(abilityId(st.hero, slot), S);
    st.atk = attackStats(S);
    st.hero.hp = Math.min(st.hero.hp ?? S.maxHp, S.maxHp);
    st.hero.en = Math.min(st.hero.en ?? S.maxEn, S.maxEn);
  }

  refreshStats(idx) {
    if (typeof idx === 'number' && this.pStates[idx]) {
      this.refreshState(this.pStates[idx]);
      return;
    }
    for (const st of this.pStates) this.refreshState(st);
  }

  // Average loot find across active party + co-op luck bonus
  partyLuck(base = 0) {
    let bestFind = 0;
    for (const st of this.pStates) bestFind = Math.max(bestFind, st.stats ? st.stats.find : 0);
    return base + bestFind / 100 + this.scale.luckBonus;
  }

  pickDropClass() {
    const h = this.heroes[Math.floor(this.R() * this.heroes.length)] || this.heroes[0];
    return h ? h.cls : 'ronin';
  }

  // ------------------------------------------------------------ spawning
  populate() {
    const L = this.layout, T = LV.T, R = this.R, d = this.depth;
    const sc = this.scale;
    const roster = ROSTER[this.level.theme];
    const wsum = roster.reduce((a, r) => a + r[2], 0);
    const pick = () => { let x = R() * wsum; for (const r of roster) { x -= r[2]; if (x <= 0) return r; } return roster[0]; };
    const bossLevel = this.level.inAct === this.level.actLength - 1;
    const free = (room) => room.tiles.filter(([x, z]) => !L.blocked[z * L.W + x]);
    const enT = L.entrance.tile;
    for (const room of L.live || L.rooms) {
      if (!room.tiles || !room.tiles.length) continue;
      if (room.role === 'entrance') continue;
      const tiles = free(room).filter(([x, z]) => Math.hypot(x - enT[0], z - enT[1]) > 7);
      if (!tiles.length) continue;
      let packs = 1 + Math.floor(room.tiles.length / 70) + (room.role === 'hall' ? 1 : 0);
      if (sc.players >= 3 && room.tiles.length > 55 && R() < 0.35 * (sc.players - 2)) packs++;
      if (room.role === 'exit' && bossLevel) packs = 0;
      for (let k = 0; k < packs; k++) {
        const [cx, cz] = tiles[Math.floor(R() * tiles.length)];
        const baseN = 2 + Math.floor(R() * 2.5) + Math.floor(d / 10);
        const n = Math.max(baseN, Math.round(baseN * sc.countMult));
        const elite = (room.role === 'vault' && k === 0) || (d > 0 && R() < 0.12 + d * 0.006 + sc.eliteBonus);
        const kind = pick();
        for (let i = 0; i < n; i++) {
          const near = tiles.filter(([x, z]) => Math.abs(x - cx) + Math.abs(z - cz) <= 3);
          const [tx, tz] = (near.length ? near : tiles)[Math.floor(R() * (near.length ? near : tiles).length)];
          const ent = i === 0 || R() < 0.65 ? kind : pick();
          this.spawn(ent[0], ent[1], (tx + 0.2 + R() * 0.6) * T, (tz + 0.2 + R() * 0.6) * T, { elite: elite && i === 0, pack: room.id * 16 + k });
        }
      }
    }
    // Scale population cap cleanly for 1..4 players
    const cap = Math.round((26 + d * 2) * sc.capMult);
    if (this.enemies.length > cap) {
      for (let i = this.enemies.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [this.enemies[i], this.enemies[j]] = [this.enemies[j], this.enemies[i]]; }
      this.enemies.sort((a, b) => (b.elite - a.elite));
      this.enemies.length = cap;
    }
    if (bossLevel) {
      const ex = L.exit.tile;
      const [base, name] = BOSS[this.level.theme];
      const room = L.rooms[L.exit.room];
      const tiles = free(room).filter(([x, z]) => Math.hypot(x - ex[0], z - ex[1]) > 2.5);
      const [bx, bz] = tiles.length ? tiles[Math.floor(tiles.length / 2)] : [ex[0], ex[1] + 2];
      this.boss = this.spawn(base, name, (bx + 0.5) * T, (bz + 0.5) * T, { boss: true, pack: -1 });
      for (let i = 0; i < sc.bossEscorts; i++) {
        const [tx, tz] = tiles[Math.floor(R() * tiles.length)] || [bx, bz];
        const r = pick();
        this.spawn(r[0], r[1], (tx + 0.5) * T, (tz + 0.5) * T, { elite: sc.players >= 3 && i === 0, pack: -1 });
      }
    }
  }

  spawn(arch, name, x, z, o = {}) {
    const A = ARCH[arch], d = this.depth, sc = this.scale;
    const th = this.theme.look;
    const lvl = d + 1;
    let hp = A.hp * (1 + d * 0.28) * (o.boss ? sc.bossHpMult : sc.hpMult), scale = 1, col = [1, 0.16, 0.24];
    let dmg = A.dmg * (1 + d * 0.14) * sc.dmgMult, xp = A.xp * lvl, label = name;
    if (o.elite) { hp *= 3.2; dmg *= 1.4; scale = 1.22; xp *= 4; col = [1, 0.8, 0.15]; label = `${ELITE_WORDS[Math.floor(this.R() * ELITE_WORDS.length)]} ${name}`; }
    if (o.boss) { hp *= 14; dmg *= 1.8; scale = arch === 'drone' ? 2.6 : 1.65; xp *= 12; col = hex(th.accent === '#ffffff' ? th.neon[0] : th.accent); }
    hp = Math.round(hp);
    if (!this.nav.fits(x, z, A.r * scale)) {
      const c = this.nav.nearest(x, z, 4);
      if (!c) return null;
      [x, z] = this.nav.center(c[0], c[1]);
    }
    const e = {
      arch, A, name: label, lvl, x, z, yaw: this.R() * 6.28, phase: this.R() * 10, speed01: 0,
      hp, maxHp: hp, dmg, xp, scale, col, r: A.r * scale, elite: !!o.elite, boss: !!o.boss, pack: o.pack,
      state: 'idle', t: 0, cd: 0.5 + this.R(), flash: 0, kx: 0, kz: 0, aggroT: this.R() * 0.3, dying: 0, strafe: this.R() < 0.5 ? 1 : -1,
      volley: 0,
    };
    this.enemies.push(e);
    return e;
  }

  // ------------------------------------------------------------ multi-source flow field
  updateFlow(alivePlayers) {
    const nav = this.nav;
    if (!alivePlayers.length) return;
    const seeds = [];
    let key = '';
    for (const p of alivePlayers) {
      const [cx, cz] = nav.toCell(p.x, p.z);
      if (!nav.ok(cx, cz)) continue;
      const ci = cz * nav.w + cx;
      seeds.push(ci);
      key += ci + ',';
    }
    this.flowT -= 1;
    if (key === this.flowKey && this.flowT > 0) return;
    this.flowKey = key; this.flowT = 12;
    const N = nav.w * nav.h;
    if (!this.flow || this.flow.length !== N) this.flow = new Float32Array(N);
    const f = this.flow;
    f.fill(1e9);
    if (!seeds.length) return;
    const q = [];
    for (const ci of seeds) {
      if (f[ci] > 0) { f[ci] = 0; q.push(ci); }
    }
    for (let h = 0; h < q.length; h++) {
      const k = q[h], x = k % nav.w, z = (k / nav.w) | 0, g = f[k];
      if (g > 70) continue;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = x + dx, nz = z + dz;
        if (!nav.ok(nx, nz) || (dx && dz && (!nav.ok(x + dx, z) || !nav.ok(x, z + dz)))) continue;
        const nk = nz * nav.w + nx, ng = g + (dx && dz ? 1.414 : 1);
        if (ng < f[nk] - 1e-3) { f[nk] = ng; q.push(nk); }
      }
    }
  }
  flowDir(x, z) {
    const nav = this.nav, f = this.flow;
    if (!f) return null;
    const [cx, cz] = nav.toCell(x, z);
    let best = null, bv = nav.ok(cx, cz) ? f[cz * nav.w + cx] : 1e9;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue;
      const nx = cx + dx, nz = cz + dz;
      if (!nav.ok(nx, nz) || (dx && dz && (!nav.ok(cx + dx, cz) || !nav.ok(cx, cz + dz)))) continue;
      const v = f[nz * nav.w + nx];
      if (v < bv) { bv = v; best = nav.center(nx, nz); }
    }
    if (!best) return null;
    const dx = best[0] - x, dz = best[1] - z, l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l, bv];
  }

  // ------------------------------------------------------------ player actions
  rollDamage(k = 1, forceCrit = false, st = this.pStates[0]) {
    const s = st.stats;
    let v = (s.dmgRange[0] + this.R() * (s.dmgRange[1] - s.dmgRange[0])) * k;
    const crit = forceCrit || this.R() * 100 < s.crit;
    if (crit) v *= 1 + s.critDmg / 100;
    return { v: Math.max(1, Math.round(v)), crit };
  }
  abDamage(ab, k = 1, st = this.pStates[0]) { return this.rollDamage(ab.mult * k, false, st); }
  canUse(slot, p) {
    const st = this.stateOf(p);
    const ab = slot === 'stim' ? { cost: 0 } : st.ab[slot];
    return !st.downed && st.cd[slot] <= 0 && st.hero.en >= (ab.cost || 0) && st.hero.hp > 0;
  }
  spend(slot, st) { const ab = st.ab[slot]; st.cd[slot] = ab.cd; st.hero.en -= ab.cost; return ab; }
  nearestEnemyTo(x, z, r, skip) {
    let best = null, bd = r;
    for (const e of this.enemies) {
      if (e.dying || (skip && skip.has(e))) continue;
      const d = Math.hypot(e.x - x, e.z - z) - e.r;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }
  // basic attack: melee arc, or a shot for guns / decks. true if it fired
  attack(player, yaw, target) {
    const st = this.stateOf(player);
    if (st.downed || st.cd.attack > 0 || st.hero.hp <= 0) return false;
    const S = st.stats, W = S.weapon;
    st.cd.attack = S.attackTime;
    player.yaw = yaw;
    st.swing = 1;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    if (W.ranged) {
      const crit = st.nextCrit; st.nextCrit = false;
      const r = this.rollDamage(1, crit, st);
      const deck = W.wt === 'deck';
      const sp = deck ? 20 : 34;
      const shotCol = st.idx > 0 ? PLAYER_RGB[st.idx] : (deck ? [0.35, 1, 0.85] : [1, 0.85, 0.45]);
      this.shots.push({
        x: player.x + fx * 0.6, z: player.z + fz * 0.6, y: 1.25, vx: fx * sp, vz: fz * sp, life: (S.reach + 1) / sp, dmg: r.v, crit: r.crit,
        mine: true, owner: st.idx, col: shotCol, pierce: deck ? 0 : S.mods['gun.pierce'] || 0,
        home: deck ? (target && !target.dying ? target : this.coneTarget(player, yaw, S.reach)) : null, small: !deck,
      });
      this.fx.push({ kind: 'spark', x: player.x + fx * 0.7, z: player.z + fz * 0.7, y: 1.25, r: 0.1, t: 0, life: 0.08, col: shotCol, emit: 5 });
      this.events('attack', { kind: deck ? 'deck' : 'gun', x: player.x, z: player.z, idx: st.idx });
      return true;
    }
    const reach = S.reach + 0.3, cone = 1.15 * (1 + (S.mods['atk.arc'] || 0) / 100);
    const arcCol = st.idx > 0 ? PLAYER_RGB[st.idx] : [0.6, 0.95, 1];
    this.fx.push({ kind: 'arc', x: player.x, z: player.z, yaw, r: 1.9 * reach / 2.5, arc: 0.36 * cone / 1.15, t: 0, life: 0.16, col: arcCol, emit: 5, y: 0 });
    this.events('attack', { kind: 'blade', x: player.x, z: player.z, idx: st.idx });
    let hit = 0;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - player.x, dz = e.z - player.z, d = Math.hypot(dx, dz);
      if (d > reach + e.r) continue;
      if (d > 0.8 && Math.abs(angDiff(Math.atan2(dx, dz), yaw)) > cone) continue;
      const r = this.rollDamage(1, false, st);
      this.damage(e, r.v, r.crit, dx / (d || 1), dz / (d || 1), 3, false, st);
      hit++;
    }
    const r = this.rollDamage(1, false, st);
    hit += this.phys.swing(player.x, player.z, yaw, reach - 0.2, cone, r.v, 75);
    if (hit) this.events('hit', { n: hit, idx: st.idx });
    return true;
  }
  coneTarget(player, yaw, range) {
    let best = null, bs = 1e9;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - player.x, dz = e.z - player.z, d = Math.hypot(dx, dz);
      const a = Math.abs(angDiff(Math.atan2(dx, dz), yaw));
      if (d > range + 1 || a > 0.6) continue;
      const s = d * (1 + a * 3);
      if (s < bs) { bs = s; best = e; }
    }
    return best;
  }
  // skill slot 1 (pulse): Rending Wave / Short Circuit / Scattershot
  pulse(player, tx, tz, target) {
    const st = this.stateOf(player);
    if (!this.canUse('pulse', st)) return false;
    const ab = this.spend('pulse', st);
    const dx = tx - player.x, dz = tz - player.z, l = Math.hypot(dx, dz) || 1;
    const yaw = Math.atan2(dx, dz);
    player.yaw = yaw;
    st.swing = 0.6;
    const ox = player.x + (dx / l) * 0.6, oz = player.z + (dz / l) * 0.6;
    if (ab.id === 'wave') {
      const r = this.abDamage(ab, 1, st);
      this.shots.push({ x: ox, z: oz, y: 1.0, vx: (dx / l) * ab.speed, vz: (dz / l) * ab.speed, life: 0.75, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: ab.pierce, wide: 0.9, wave: yaw });
    } else if (ab.id === 'circuit') {
      const r = this.abDamage(ab, 1, st);
      const home = target && !target.dying ? target : this.coneTarget(player, yaw, 12);
      this.shots.push({ x: ox, z: oz, y: 1.2, vx: (dx / l) * 26, vz: (dz / l) * 26, life: 0.9, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: 0, chain: ab.chain, home, falloff: st.stats.mods['circuit.dmg'] ? 1 : 0.85 });
    } else {
      const n = ab.pellets;
      for (let i = 0; i < n; i++) {
        const a = yaw + (n > 1 ? (i / (n - 1) - 0.5) * ab.spread : 0) + (this.R() - 0.5) * 0.06;
        const r = this.abDamage(ab, 1, st);
        const sp = 30 + this.R() * 4;
        this.shots.push({ x: ox, z: oz, y: 1.2, vx: Math.sin(a) * sp, vz: Math.cos(a) * sp, life: 0.36, dmg: r.v, crit: r.crit, mine: true, owner: st.idx, col: ab.col, pierce: 0, small: true });
      }
      this.fx.push({ kind: 'spark', x: ox, z: oz, y: 1.2, r: 0.1, t: 0, life: 0.12, col: ab.col, emit: 8 });
      this.shake = 0.25;
    }
    this.events('skill', { id: ab.id, x: player.x, z: player.z, idx: st.idx });
    return true;
  }
  // skill slot 2 (nova): Seismic Slam / System Crash / Frag Grenade
  nova(player, tx, tz) {
    const st = this.stateOf(player);
    if (!this.canUse('nova', st)) return false;
    const ab = this.spend('nova', st);
    if (ab.id === 'frag') {
      for (let i = 0; i < ab.count; i++) {
        let gx = tx, gz = tz;
        const dx = gx - player.x, dz = gz - player.z, l = Math.hypot(dx, dz);
        if (l > 11) { gx = player.x + (dx / l) * 11; gz = player.z + (dz / l) * 11; }
        if (i) { const a = this.R() * 6.28, rr = 1.6 + this.R() * 1.4; gx += Math.cos(a) * rr; gz += Math.sin(a) * rr; }
        if (!this.nav.fits(gx, gz, 0.1)) { const c = this.nav.nearest(gx, gz, 3); if (c) [gx, gz] = this.nav.center(c[0], c[1]); }
        this.grenades.push({ x0: player.x, z0: player.z, x1: gx, z1: gz, t: -i * 0.12, fuse: ab.fuse + i * 0.08, ab, owner: st.idx });
      }
      player.yaw = Math.atan2(tx - player.x, tz - player.z);
      st.swing = 0.8;
      this.events('skill', { id: 'frag_throw', x: player.x, z: player.z, idx: st.idx });
      return true;
    }
    this.burst(player.x, player.z, ab, true, 1, st.idx);
    return true;
  }
  // a radial hit: slam, crash, grenade, contagion pulses
  burst(x, z, ab, fromPlayer, k = 1, ownerIdx = 0) {
    const st = this.stateOf(ownerIdx);
    const R = ab.radius;
    const crash = ab.id === 'crash';
    this.fx.push({ kind: 'nova', x, z, yaw: 0, r: 0.5, t: 0, life: 0.45, col: ab.col, emit: 6, max: R });
    let n = 0;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - x, dz = e.z - z, d = Math.hypot(dx, dz);
      if (d > R + e.r) continue;
      const f = ab.id === 'frag' ? 1 - 0.5 * Math.max(0, d - e.r) / R : 1;
      const r = this.abDamage(ab, f * k, st);
      this.damage(e, r.v, r.crit, dx / (d || 1), dz / (d || 1), crash ? 2 : 10, false, st);
      if (ab.stun) e.stun = Math.max(e.stun || 0, ab.stun);
      n++;
    }
    this.phys.blast(x, this.floorY + 0.8, z, R, this.abDamage(ab, k, st).v, crash ? 80 : 300, ab.id === 'frag' ? 'blast' : 'nova');
    if (ab.crater) {
      this.crater(x, z, ab.crater * Math.min(1.4, 0.8 + R / 10));
      this.phys.bits([x, this.floorY + 0.2, z], 8, 6, 0.08, 5, [0.3, 0.3, 0.32], 0);
      this.phys.smoke(x, this.floorY + 0.4, z, 0.8, 2.6, 0.5, 3.5, [0.22, 0.2, 0.19], 0.8, 0);
      this.phys.shake = Math.min(1.5, this.phys.shake + (ab.id === 'frag' ? 0.8 : 0.5));
    }
    if (ab.id === 'frag') {
      this.phys.fx.push({ kind: 'fireball', x, y: this.floorY + 0.5, z, t: 0, life: 0.6, r: R * 0.45 });
      this.phys.light(x, this.floorY + 1, z, 14, [1, 0.55, 0.2], 5, 0.6);
      this.phys.sparks([x, this.floorY + 0.4, z], 8, 7, [1, 0.75, 0.3], 9);
      // a grenade at the thrower's feet hurts only the thrower (no friendly fire)
      const p = this.players[st.idx] || this.player;
      if (fromPlayer && p) {
        const dist = Math.hypot(p.x - x, p.z - z);
        if (dist < R * 0.6) this.hurtPlayer(Math.round(st.stats.maxHp * 0.12 * (1 - dist / (R * 0.6))), p);
      }
    }
    this.events('nova', { n, id: ab.id, x, z, idx: st.idx });
  }
  dash(player, tx, tz) {
    const st = this.stateOf(player);
    if (!this.canUse('dash', st)) return false;
    const dx = tx - player.x, dz = tz - player.z, l = Math.hypot(dx, dz);
    if (l < 0.5) return false;
    const ab = this.spend('dash', st);
    const D = Math.min(ab.dist, l);
    st.dashing = { vx: (dx / l) * ab.speed, vz: (dz / l) * ab.speed, speed: ab.speed, left: D, hit: new Set(), hitB: new Set(), ab };
    if (ab.id === 'ghost' && st.stats.mods['ghost.crash']) this.burst(player.x, player.z, Object.assign({}, st.ab.nova.id === 'crash' ? st.ab.nova : ABILITIES.crash, { k: 0.5, crater: 0 }), true, 0.5, st.idx);
    if (ab.id === 'roll') { st.cd.attack = 0; if (st.stats.mods['roll.crit']) st.nextCrit = true; }
    player.yaw = Math.atan2(dx, dz);
    player.path = null;
    st.invuln = ab.invuln;
    this.events('skill', { id: ab.id, x: player.x, z: player.z, idx: st.idx });
    return true;
  }
  stim(player) {
    const st = this.stateOf(player);
    const h = st.hero;
    if (st.downed || st.cd.stim > 0 || h.stims <= 0 || h.hp >= st.stats.maxHp || h.hp <= 0) return false;
    h.stims--; st.cd.stim = STIM.cd;
    const heal = STIM.heal * (1 + (st.stats.mods['stim.heal'] || 0) / 100);
    st.healOver = { left: 1.5, rate: (st.stats.maxHp * heal) / 1.5 };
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
    e.hp -= v;
    if (!dot) {
      e.flash = 1;
      if (!e.boss) { e.kx += nx * push; e.kz += nz * push; }
      this.floaters.push({ x: e.x, y: (e.A.by + 0.9) * e.scale, z: e.z, text: String(v), col: crit ? '#ffd02a' : '#ffffff', big: crit, t: 0 });
      this.events('dmg', { crit, x: e.x, z: e.z, idx: st.idx });
      const burn = st.stats.mods.burn;
      if (burn) { e.burn = Math.min(4, 2); e.burnDps = Math.max(e.burnDps || 0, (v * burn / 100) / 2); e.burnOwner = st.idx; }
    }
    this.aggro(e);
    if (st.stats.leech && !st.downed) this.heal(v * st.stats.leech / 100, st);
    if (e.hp <= 0) this.kill(e, st);
  }
  heal(v, st = this.pStates[0]) {
    if (st.downed) return;
    st.hero.hp = Math.min(st.stats.maxHp, st.hero.hp + v);
  }
  aggro(e) {
    if (e.state !== 'idle') return;
    for (const o of this.enemies) if (o.state === 'idle' && (o === e || (o.pack === e.pack && Math.hypot(o.x - e.x, o.z - e.z) < 14))) { o.state = 'chase'; o.cd = Math.max(o.cd, 0.3 + this.R() * 0.6); }
  }
  kill(e, killerSt = this.pStates[0]) {
    e.dying = 0.001; e.state = 'dead';
    const st = this.stateOf(killerSt);
    this.events('kill', { e, idx: st.idx });
    this.gainXp(e.xp);
    const M = st.stats.mods;
    if (M.adrenaline && !st.downed) st.hero.en = Math.min(st.stats.maxEn, st.hero.en + 4);
    if (M['blink.reset'] && st.dashing && st.dashing.ab.id === 'blink') st.cd.dash = 0;
    if (M.contagion && e.burn > 0) this.contagion.push([e.x, e.z, e.burnOwner ?? st.idx]);
    const R = this.R, d = this.depth, sc = this.scale;
    const luck = this.partyLuck(e.boss ? 3 : e.elite ? 1.2 : 0);
    if (R() < Math.min(1, (e.boss ? 1 : e.elite ? 0.92 : 0.45) * (1 + (sc.players - 1) * 0.15))) {
      this.drop(e.x, e.z, 'credits', Math.round((2 + R() * 5) * (1 + d * 0.3) * (e.boss ? 12 : e.elite ? 3 : 1) * sc.creditMult));
    }
    const stimChance = Math.min(1, (e.boss ? 1 : e.elite ? 0.35 : 0.05) * sc.lootMult);
    if (R() < stimChance) {
      const stimCount = e.boss ? Math.min(sc.players, 1 + Math.floor(sc.players / 2)) : 1;
      for (let i = 0; i < stimCount; i++) this.drop(e.x, e.z, 'stim', 1);
    }
    // Scale item drops generously with party size so all 4 players gear up briskly
    let items = 0;
    if (e.boss) {
      items = 2 + sc.players; // 3 / 4 / 5 / 6 items on boss kills
    } else if (e.elite) {
      const raw = (1 + (R() < 0.4 ? 1 : 0)) * sc.lootMult;
      items = Math.floor(raw) + (R() < (raw - Math.floor(raw)) ? 1 : 0);
    } else {
      const chance = 0.11 * sc.lootMult;
      if (R() < chance) items++;
      if (chance > 0.2 && R() < (chance - 0.18) * 0.5) items++;
    }
    const guaranteedRare = e.boss ? Math.min(sc.players, 2) : 0;
    for (let i = 0; i < items; i++) {
      const it = makeItem((R() * 4294967296) >>> 0, d, {
        luck,
        cls: this.pickDropClass(),
        rarity: i < guaranteedRare ? 2 + (R() < 0.35 ? 1 : 0) : undefined,
      });
      this.drop(e.x, e.z, 'item', 1, it);
    }
    if (e === this.boss) this.events('boss', { e });
  }
  // a cache spills loot (scales cleanly with party size)
  openCache(x, z) {
    const R = this.R, sc = this.scale;
    this.drop(x, z, 'credits', Math.round((15 + R() * 20) * (1 + this.depth * 0.3) * sc.creditMult));
    const count = 1 + sc.players; // 2 / 3 / 4 / 5 items
    for (let i = 0; i < count; i++) {
      this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck: this.partyLuck(i === 0 ? 1.8 : 1.0), cls: this.pickDropClass() }));
    }
    const stims = Math.max(1, Math.ceil(sc.players * 0.5));
    for (let i = 0; i < stims; i++) if (i === 0 ? R() < 0.65 : R() < 0.5) this.drop(x, z, 'stim', 1);
  }
  // a broken prop spills a little loot
  spill(x, z, luck, item) {
    const R = this.R, sc = this.scale;
    if (item || (sc.players > 1 && R() < 0.04 * (sc.players - 1))) {
      this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck: this.partyLuck(luck), cls: this.pickDropClass() }));
    } else if (R() < Math.min(0.45, 0.15 * sc.lootMult)) {
      this.drop(x, z, 'stim', 1);
    } else {
      this.drop(x, z, 'credits', Math.round((2 + R() * 6) * (1 + this.depth * 0.3) * sc.creditMult));
    }
  }
  drop(x, z, kind, amount, item) {
    for (let k = 0; k < 12; k++) {
      const a = this.R() * 6.28, r = 0.6 + this.R() * 1.8;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (this.nav.fits(px, pz, 0.2)) { x = px; z = pz; break; }
    }
    this.loot.push({ kind, amount, item, x, z, phase: this.R() * 6, t: 0 });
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
        if (!st.downed) { h.hp = st.stats.maxHp; h.en = st.stats.maxEn; }
        leveled = h.lvl;
      }
    }
    if (leveled !== null) this.events('levelup', { lvl: leveled });
  }
  hurtPlayer(v, player, src) {
    const st = this.stateOf(player);
    if (st.invuln > 0 || st.downed || st.hero.hp <= 0) return;
    const S = st.stats, M = S.mods, h = st.hero;
    if (src && S.thorns && !src.dying) this.damage(src, Math.round(S.thorns), false, 0, 0, 0, false, st);
    if (S.dodge && this.R() * 100 < S.dodge) { this.floaters.push({ x: player.x, y: 2.3, z: player.z, text: 'dodge', col: '#9fe8ff', t: 0 }); this.events('dodge', { x: player.x, z: player.z, idx: st.idx }); return; }
    let blocked = false;
    if (S.block && this.R() * 100 < S.block) { v *= 0.5; blocked = true; }
    let dmg = v * (1 - armorReduction(S.armor, this.depth));
    if (M.laststand && h.hp < S.maxHp * 0.3) dmg *= 0.7;
    if (M.shield) { const take = Math.min(h.en, dmg * M.shield / 100); h.en -= take; dmg -= take; }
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
    for (let i = this.loot.length - 1; i >= 0; i--) {
      const l = this.loot[i];
      const d = Math.hypot(l.x - player.x, l.z - player.z);
      const reach = l.kind === 'item' ? (force === l ? 1.6 : 0.9) : 1.5;
      if (d > reach) continue;
      if (l.kind === 'item' && h.inv.length >= INV_SIZE) { if (force === l) this.events('full', { idx: st.idx }); continue; }
      this.loot.splice(i, 1);
      if (l.kind === 'credits') {
        // Shared party credit pickup so everyone gears up without squabbling over chips
        for (const o of this.pStates) o.hero.credits += l.amount;
        this.floaters.push({ x: l.x, y: 1.0, z: l.z, text: `+${l.amount} ¢`, col: '#ffd02a', t: 0 });
        this.events('credits', { amount: l.amount, x: l.x, z: l.z, idx: st.idx });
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

  // ------------------------------------------------------------ simulation step
  update(dt, playersInput) {
    this.time += dt;
    const players = Array.isArray(playersInput) ? playersInput : [playersInput];
    this.players = players;
    this.player = players[0] || null;

    // Per-player timers, regen, dashes, and revives
    const alivePlayers = [];
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const st = this.stateOf(p);
      const h = st.hero, S = st.stats;
      for (const k in st.cd) st.cd[k] = Math.max(0, st.cd[k] - dt);
      st.invuln = Math.max(0, st.invuln - dt);
      st.swing = Math.max(0, st.swing - dt * 5);
      st.hurtFlash = Math.max(0, (st.hurtFlash || 0) - dt * 3);
      if (!st.downed && h.hp > 0) {
        alivePlayers.push(p);
        h.en = Math.min(S.maxEn, h.en + dt * S.enRegen);
        this.heal(S.regen * dt, st);
        if (st.healOver) {
          this.heal(st.healOver.rate * dt, st);
          st.healOver.left -= dt;
          if (st.healOver.left <= 0) st.healOver = null;
        }
      }
      // dash: fast slide, damages what it passes through
      if (st.dashing && !st.downed) {
        const D = st.dashing, V = D.speed, s = Math.min(D.left, V * dt), ab = D.ab;
        const [nx, nz] = this.nav.step(p.x, p.z, (D.vx / V) * s, (D.vz / V) * s, 0.35);
        const moved = Math.hypot(nx - p.x, nz - p.z);
        p.x = nx; p.z = nz;
        D.left -= s;
        if (this.R() < (ab.id === 'roll' ? 0.4 : 0.8)) {
          this.fx.push({ kind: 'trail', x: nx, z: nz, yaw: p.yaw, r: 0.45, t: 0, life: ab.id === 'ghost' ? 0.4 : 0.25, col: ab.col, emit: ab.id === 'ghost' ? 1.5 : 3 });
        }
        if (ab.k > 0) {
          for (const e of this.enemies) {
            if (e.dying || D.hit.has(e) || Math.hypot(e.x - nx, e.z - nz) > e.r + 0.9) continue;
            D.hit.add(e);
            const r = this.abDamage(ab, 1, st);
            this.damage(e, r.v, r.crit, D.vx / V, D.vz / V, 4, false, st);
          }
        }
        if (ab.id !== 'ghost') {
          for (const b of this.phys.bodies) {
            if (b.dead || D.hitB.has(b) || Math.hypot(b.x - nx, b.z - nz) > b.bound + 0.6) continue;
            D.hitB.add(b);
            this.phys.hit(b, ab.k > 0 ? this.abDamage(ab, 1, st).v : 2, [(D.vx / V) * 160, 50, (D.vz / V) * 160], [b.x, b.y + b.h[1] * 0.5, b.z], 'melee');
          }
        }
        if (D.left <= 1e-3 || moved < s * 0.2) st.dashing = null;
      }
    }

    // Co-op revive progress: standing near a downed teammate revives them
    if (players.length > 1 && alivePlayers.length > 0) {
      for (const p of players) {
        const st = this.stateOf(p);
        if (!st.downed) continue;
        let helpers = 0;
        for (const a of alivePlayers) {
          if (Math.hypot(a.x - p.x, a.z - p.z) < 2.5) helpers++;
        }
        if (helpers > 0) {
          st.reviveProg = Math.min(1, st.reviveProg + dt * (0.5 + 0.25 * (helpers - 1)));
          if (st.reviveProg >= 1) {
            st.downed = false;
            st.reviveProg = 0;
            st.hero.hp = Math.round(st.stats.maxHp * 0.5);
            st.hero.en = Math.round(st.stats.maxEn * 0.5);
            st.invuln = 2.0;
            this.fx.push({ kind: 'nova', x: p.x, z: p.z, yaw: 0, r: 0.4, t: 0, life: 0.45, col: PLAYER_RGB[st.idx] || [0.2, 1, 0.8], emit: 5, max: 3.2 });
            this.floaters.push({ x: p.x, y: 2.5, z: p.z, text: 'REVIVED!', col: PLAYER_COLORS[st.idx] || '#39ff14', big: true, t: 0 });
            this.events('revive', { idx: st.idx, player: p, hero: st.hero });
          }
        } else {
          st.reviveProg = Math.max(0, st.reviveProg - dt * 0.25);
        }
      }
    }

    // grenades in flight
    for (const g of this.grenades) {
      g.t += dt;
      if (g.t >= g.fuse) {
        g.done = true;
        this.burst(g.x1, g.z1, g.ab, true, 1, g.owner || 0);
      }
    }
    this.grenades = this.grenades.filter((g) => !g.done);
    this.updateFlow(alivePlayers);
    const nav = this.nav;
    const anyAlive = alivePlayers.length > 0;

    // enemies
    for (const e of this.enemies) {
      e.flash = Math.max(0, e.flash - dt * 7);
      if (e.dying) { e.dying += dt; continue; }
      if (e.burn > 0) {
        e.burn -= dt;
        e.burnAcc = (e.burnAcc || 0) + e.burnDps * dt;
        if (e.burnAcc >= 1 || (e.burn <= 0 && e.burnAcc > 0.2)) {
          const v = Math.max(1, Math.round(e.burnAcc)); e.burnAcc = 0;
          this.floaters.push({ x: e.x + (this.R() - 0.5) * 0.4, y: (e.A.by + 0.6) * e.scale, z: e.z, text: String(v), col: '#ff9a3a', t: 0.25 });
          this.damage(e, v, false, 0, 0, 0, true, e.burnOwner ?? 0);
          if (e.dying) continue;
        }
        if (e.burn <= 0) e.burnDps = 0;
      }
      const A = e.A;
      const targetP = this.nearestLivingPlayer(e.x, e.z, alivePlayers) || this.player;
      const dx = targetP.x - e.x, dz = targetP.z - e.z, dist = Math.hypot(dx, dz);
      e.stun = Math.max(0, (e.stun || 0) - dt);
      if (Math.abs(e.kx) + Math.abs(e.kz) > 0.01) {
        [e.x, e.z] = nav.step(e.x, e.z, e.kx * dt, e.kz * dt, e.r);
        const k = Math.exp(-dt * 9); e.kx *= k; e.kz *= k;
      }
      if (e.state === 'idle') {
        e.aggroT -= dt;
        if (e.aggroT <= 0) {
          e.aggroT = 0.3;
          if (anyAlive && dist < (e.boss ? 16 : 11.5) && nav.los(e.x, e.z, targetP.x, targetP.z, 0.05)) this.aggro(e);
        }
        e.speed01 *= 0.9;
        continue;
      }
      if (!anyAlive) { e.speed01 *= 0.9; continue; }
      if (dist > 44) { e.state = 'idle'; continue; }
      e.cd -= dt;
      const face = Math.atan2(dx, dz);
      let mx = 0, mz = 0, spd = A.speed * (e.boss ? 0.9 : 1);
      if (e.stun > 0) spd = 0;
      const ranged = !!A.range && !(e.boss && dist < 3.5);
      const reach = (A.reach || 1.5) * e.scale * (e.boss ? 0.8 : 1) + 0.35;
      if (e.state === 'wind') {
        e.t -= dt;
        e.yaw += angDiff(face, e.yaw) * (1 - Math.exp(-dt * 6));
        e.tell = 1;
        if (e.t <= 0) {
          e.tell = 0;
          if (e.windKind === 'melee') {
            for (const p of alivePlayers) {
              const pdx = p.x - e.x, pdz = p.z - e.z, pd = Math.hypot(pdx, pdz);
              if (pd < reach + 0.5 && Math.abs(angDiff(Math.atan2(pdx, pdz), e.yaw)) < 1.2) this.hurtPlayer(e.dmg, p, e);
            }
            this.fx.push({ kind: 'arc', x: e.x, z: e.z, yaw: e.yaw, r: reach * 0.9, arc: 0.3, t: 0, life: 0.14, col: e.col, emit: 4, y: 0 });
            if (e.boss) {
              this.fx.push({ kind: 'nova', x: e.x, z: e.z, yaw: 0, r: 0.5, t: 0, life: 0.5, col: e.col, emit: 5, max: 5 });
              for (const p of alivePlayers) if (Math.hypot(p.x - e.x, p.z - e.z) < 5) this.hurtPlayer(e.dmg * 0.5, p);
            }
          } else {
            const n = e.boss ? (4 + this.scale.players) : 1;
            for (let i = 0; i < n; i++) {
              const a = Math.atan2(dx, dz) + (i - (n - 1) / 2) * 0.22 + (this.R() - 0.5) * 0.08;
              const y = A.type === A_DRONE ? 1.5 * e.scale : 1.25 * e.scale;
              this.shots.push({ x: e.x + Math.sin(a) * e.r, z: e.z + Math.cos(a) * e.r, y, vx: Math.sin(a) * 11, vz: Math.cos(a) * 11, life: 2.2, dmg: e.dmg * (e.boss ? 0.6 : 1), mine: false, col: [1, 0.25, 0.3] });
            }
          }
          e.state = 'chase';
          e.cd = A.cd * (e.boss ? 0.7 : 1) * (0.8 + this.R() * 0.4);
        }
      } else {
        const los = dist < 16 && (e.losT = (e.losT || 0) - dt) <= 0 ? (e.losT = 0.25, e.los = nav.los(e.x, e.z, targetP.x, targetP.z, 0.05)) : e.los;
        if (ranged) {
          if (los && dist < A.range) {
            const want = dist < A.range * 0.5 ? -1 : 0;
            mx = (dx / dist) * want + (dz / dist) * e.strafe * 0.6;
            mz = (dz / dist) * want - (dx / dist) * e.strafe * 0.6;
            if (this.R() < dt * 0.4) e.strafe *= -1;
            if (e.cd <= 0) { e.state = 'wind'; e.windKind = 'shot'; e.t = A.wind; }
          } else {
            const f = this.flowDir(e.x, e.z);
            if (f) { mx = f[0]; mz = f[1]; }
          }
        } else if (dist < reach) {
          if (e.cd <= 0) { e.state = 'wind'; e.windKind = 'melee'; e.t = A.wind * (e.boss ? 1.2 : 1); }
        } else if (los && dist < 6) {
          mx = dx / dist; mz = dz / dist;
        } else {
          const f = this.flowDir(e.x, e.z);
          if (f) { mx = f[0]; mz = f[1]; }
        }
        if (e.boss && e.cd <= 0 && dist >= reach && dist < 14 && los && e.state === 'chase') {
          e.state = 'wind'; e.windKind = 'shot'; e.t = 0.6;
        }
        if (mx || mz) e.yaw += angDiff(Math.atan2(mx, mz), e.yaw) * (1 - Math.exp(-dt * 8));
        else e.yaw += angDiff(face, e.yaw) * (1 - Math.exp(-dt * 8));
      }
      for (const o of this.enemies) {
        if (o === e || o.dying) continue;
        const ox = e.x - o.x, oz = e.z - o.z, od = Math.hypot(ox, oz), min = e.r + o.r + 0.1;
        if (od < min && od > 1e-4) { mx += (ox / od) * (min - od) * 2.5; mz += (oz / od) * (min - od) * 2.5; }
      }
      if (dist < e.r + 0.45 && dist > 1e-4) { mx -= (dx / dist) * 2; mz -= (dz / dist) * 2; }
      const ml = Math.hypot(mx, mz);
      if (ml > 1e-4 && spd > 0) {
        const s = Math.min(1, ml) * spd * dt;
        const ox = e.x, oz = e.z;
        [e.x, e.z] = nav.step(e.x, e.z, (mx / ml) * s, (mz / ml) * s, e.r);
        const moved = Math.hypot(e.x - ox, e.z - oz);
        e.phase += moved * (A.type === A_CRAWLER ? 4 : 2.6);
        e.speed01 += (Math.min(1, moved / dt / A.speed) - e.speed01) * (1 - Math.exp(-dt * 10));
      } else e.speed01 *= Math.exp(-dt * 8);
      if (A.type === A_DRONE) e.phase += dt * 1.5;
    }
    this.enemies = this.enemies.filter((e) => !e.dying || e.dying < 0.7);

    // props: walking into them shoves them, then they simulate
    const P = this.phys;
    if (P.bodies.length) {
      for (const p of alivePlayers) P.pushCharacter(p, 0.35, 80, dt);
      for (const e of this.enemies) {
        if (e.dying) continue;
        const nearP = players.some((p) => Math.abs(e.x - p.x) < 42 && Math.abs(e.z - p.z) < 42);
        if (nearP) P.pushCharacter(e, e.r, 60 * (e.A.bulk || 1) * (e.boss ? 4 : 1), dt);
      }
    }
    P.update(dt, alivePlayers);

    // projectiles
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
        if (!nav.ok(cx, cz)) { s.life = 0; this.fx.push({ kind: 'spark', x: s.x, z: s.z, y: s.y, r: 0.1, t: 0, life: 0.15, col: s.col, emit: 6 }); break; }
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
          s.life = 0;
          break;
        }
        if (s.mine) {
          const ownerSt = this.stateOf(s.owner || 0);
          for (const e of this.enemies) {
            if (e.dying || (s.hitSet && s.hitSet.has(e))) continue;
            if (Math.hypot(e.x - s.x, e.z - s.z) < e.r + (s.wide || 0.35)) {
              const l = Math.hypot(s.vx, s.vz);
              this.damage(e, s.dmg, s.crit, s.vx / l, s.vz / l, s.wide ? 4 : 2, false, ownerSt);
              (s.hitSet = s.hitSet || new Set()).add(e);
              if (s.chain > 0) {
                const nx = this.nearestEnemyTo(e.x, e.z, ABILITIES.circuit.jump, s.hitSet);
                if (nx) {
                  const dx = nx.x - e.x, dz = nx.z - e.z, dl = Math.hypot(dx, dz) || 1;
                  this.shots.push({
                    x: e.x, z: e.z, y: s.y, vx: (dx / dl) * 30, vz: (dz / dl) * 30, life: 0.5, dmg: Math.max(1, Math.round(s.dmg * s.falloff)), crit: s.crit, mine: true, owner: s.owner || 0, col: s.col,
                    pierce: 0, chain: s.chain - 1, home: nx, falloff: s.falloff, hitSet: s.hitSet,
                  });
                }
                s.chain = 0;
              }
              if (--s.pierce < 0) { s.life = 0; }
              this.fx.push({ kind: 'spark', x: s.x, z: s.z, y: s.y, r: 0.1, t: 0, life: 0.15, col: s.col, emit: 6 });
              break;
            }
          }
        } else {
          for (const p of alivePlayers) {
            if (Math.hypot(p.x - s.x, p.z - s.z) < 0.55) {
              this.hurtPlayer(s.dmg, p);
              s.life = 0;
              break;
            }
          }
        }
      }
    }
    this.shots = this.shots.filter((s) => s.life > 0);
    // Contagion: burning kills spread a small crash
    if (this.contagion.length) {
      const list = this.contagion; this.contagion = [];
      for (const [x, z, ownerIdx] of list.slice(0, 4)) {
        const ost = this.stateOf(ownerIdx || 0);
        const ab = Object.assign({}, ABILITIES.crash, { id: 'crash', radius: 3.5, stun: 0.8, mult: ost.ab.nova.mult * 0.5, crater: 0 });
        this.burst(x, z, ab, true, 1, ost.idx);
      }
    }
    for (const f of this.fx) f.t += dt;
    this.fx = this.fx.filter((f) => f.t < f.life);
    for (const f of this.floaters) f.t += dt;
    this.floaters = this.floaters.filter((f) => f.t < 0.9);
    for (const l of this.loot) l.t += dt;
    for (const p of alivePlayers) this.pickup(p, null);
  }

  // ------------------------------------------------------------ render packing
  pack(playersInput) {
    const players = Array.isArray(playersInput) ? playersInput : [playersInput];
    const p0 = players[0];
    // Party center for sorting & culling
    let cx = 0, cz = 0;
    for (const p of players) { cx += p.x; cz += p.z; }
    cx /= players.length; cz /= players.length;
    const center = { x: cx, z: cz };

    const B = this.buf, F = ACTOR_FLOATS;
    let n = 0;
    const put = (x, y, z, type, yaw, phase, scale, flash, col, emit, aux0, aux1, br, by, e4, f4) => {
      if (n >= MAX_ACTORS) return;
      const o = n * F;
      B[o] = x; B[o + 1] = y; B[o + 2] = z; B[o + 3] = type;
      B[o + 4] = yaw; B[o + 5] = phase; B[o + 6] = scale; B[o + 7] = flash;
      B[o + 8] = col[0]; B[o + 9] = col[1]; B[o + 10] = col[2]; B[o + 11] = emit;
      B[o + 12] = aux0; B[o + 13] = aux1; B[o + 14] = br; B[o + 15] = by;
      if (e4) { B[o + 16] = e4[0]; B[o + 17] = e4[1]; B[o + 18] = e4[2]; B[o + 19] = e4[3]; }
      if (f4) { B[o + 20] = f4[0]; B[o + 21] = f4[1]; B[o + 22] = f4[2]; B[o + 23] = f4[3]; }
      n++;
    };
    const fy = this.floorY;
    const near = (x, z, r) => players.some((p) => Math.abs(x - p.x) < r && Math.abs(z - p.z) < r);

    // dynamic lights
    const lights = [];
    const light = (x, y, z, radius, col, inten) => { if (inten > 0.01 && near(x, z, 44)) lights.push([x, y, z, radius, col[0], col[1], col[2], inten]); };

    // Co-op players P2..P4 personal signature neon glow lights
    if (players.length > 1) {
      for (let i = 0; i < players.length; i++) {
        const p = players[i], st = this.stateOf(p);
        if (!p.visible) continue;
        const col = PLAYER_RGB[st.idx] || PLAYER_RGB[0];
        const pulse = st.downed ? (0.15 + 0.2 * (0.5 + 0.5 * Math.sin(this.time * 10))) : 0.32;
        light(p.x, fy + 1.15, p.z, 5.5, col, pulse);
      }
    }

    for (const f of this.fx) {
      const k = f.t / f.life;
      if (f.kind === 'arc') {
        light(f.x + Math.sin(f.yaw) * f.r * 0.7, fy + 1.0, f.z + Math.cos(f.yaw) * f.r * 0.7, 7, f.col, 0.9 * (1 - k));
      } else if (f.kind === 'nova') {
        const r = 0.5 + ((f.max || 6.5) - 0.5) * Math.sqrt(k);
        light(f.x, fy + 1.2, f.z, r + 6, f.col, 1.6 * (1 - k));
      } else if (f.kind === 'spark') light(f.x, fy + f.y, f.z, 4.5, f.col, 0.7 * (1 - k));
      else if (f.kind === 'trail') light(f.x, fy + 1.0, f.z, 4, f.col, 0.25 * (1 - k));
    }
    for (const s of this.shots) light(s.x, fy + s.y, s.z, s.mine ? 8 : 7, s.col, s.mine ? 0.45 : 0.35);
    for (const e of this.enemies) if (e.flash > 0.05 && !e.dying) light(e.x, fy + e.A.by * e.scale, e.z, 4, [1, 0.9, 0.8], 0.35 * e.flash);
    for (const l of this.loot) if (l.kind === 'item' && l.item.rarity >= 1) light(l.x, fy + 0.6, l.z, 3.5, hex(RARITY[l.item.rarity].color), 0.06 * l.item.rarity);
    const deferred = [];
    this.phys.pack((...a) => deferred.push(a), light, near, center);
    for (const g of this.grenades) light(g.x1, fy + 0.4, g.z1, 4, [1, 0.5, 0.15], 0.12 + 0.2 * (g.t / g.fuse));
    lights.sort((a, b) => (Math.hypot(a[0] - cx, a[2] - cz) - a[3]) - (Math.hypot(b[0] - cx, b[2] - cz) - b[3]));
    this.nLights = Math.min(lights.length, MAX_DLIGHTS);
    for (let i = 0; i < this.nLights; i++) this.lightBuf.set(lights[i], i * DLIGHT_FLOATS);

    // Pack Co-op teammates P2..P4 first so they never get culled even in hectic 4P firefights
    for (let i = 1; i < players.length; i++) {
      const p = players[i];
      if (!p.visible) continue;
      const st = this.stateOf(p);
      const col = PLAYER_RGB[st.idx] || PLAYER_RGB[1];
      const sc = st.downed ? 0.58 : 1.04;
      const bulk = CLASS_BULK[st.hero.cls] || 1.0;
      const flash = Math.min(1, st.hurtFlash * 0.85 + st.swing * 0.4 + (st.downed ? 0.25 * (0.5 + 0.5 * Math.sin(this.time * 9)) : 0));
      const emit = st.downed ? 1.8 : 5.5;
      put(p.x, fy, p.z, A_HUMAN, p.yaw, p.phase, sc, flash, col, emit, bulk, st.downed ? 0 : p.speed, 1.15 * sc, 0.95 * sc);
    }

    for (const f of this.fx) {
      const k = f.t / f.life;
      if (f.kind === 'arc') {
        const r = f.r * (0.7 + 0.3 * k);
        put(f.x, fy, f.z, A_RING, f.yaw, 0, 1, 0, f.col, f.emit * (1 - k), r, f.arc, r + 0.3, 1.0);
      } else if (f.kind === 'nova') {
        const r = 0.5 + ((f.max || 6.5) - 0.5) * Math.sqrt(k);
        put(f.x, fy, f.z, A_RING, 0, 0, 1, 0, f.col, f.emit * (1 - k), r, 1, r + 0.3, 0.2);
      } else if (f.kind === 'trail') {
        const sc = 2.2 * (1 - k) + 0.05;
        put(f.x, fy + 1.0 - 1.1 * sc, f.z, A_BOLT, 0, 0, sc, 0, f.col, f.emit * (1 - k), 0, 0, 0.2 * sc + 0.3, 1.1 * sc);
      } else if (f.kind === 'spark') {
        const sc = 1.0 + k * 1.5;
        put(f.x, fy + f.y - 1.1 * sc, f.z, A_BOLT, 0, 0, sc, 0, f.col, f.emit * (1 - k), 0, 0, 0.2 * sc + 0.3, 1.1 * sc);
      }
    }
    for (const s of this.shots) {
      if (s.wave !== undefined) { put(s.x, fy, s.z, A_RING, s.wave, 0, 1, 0, s.col, 6, 1.1, 0.5, 1.5, 1.0); continue; }
      const sc = s.small ? 0.6 : s.mine ? 1 : 1.2;
      put(s.x, fy + s.y - 1.1 * sc, s.z, A_BOLT, 0, 0, sc, 0, s.col, 7, 0, 0, 0.25 * sc + 0.35, 1.1 * sc);
    }
    for (const g of this.grenades) {
      const k = Math.max(0, Math.min(1, g.t / Math.max(0.01, g.fuse * 0.75)));
      const x = g.x0 + (g.x1 - g.x0) * k, z = g.z0 + (g.z1 - g.z0) * k, y = 1.3 * (1 - k) + 3.2 * k * (1 - k) + 0.12;
      const blink = Math.sin(g.t * (14 + g.t * 40)) > 0 ? 6 : 1.5;
      put(x, fy + y - 1.1 * 0.35, z, A_BOLT, 0, 0, 0.35, 0, [1, 0.5, 0.15], blink, 0, 0, 0.5, 0.4);
    }
    const es = this.enemies.filter((e) => near(e.x, e.z, 44)).sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
    for (const e of es) {
      const A = e.A;
      let sc = e.scale, flash = e.flash * 0.8 + (e.tell ? 0.12 + 0.12 * Math.sin(this.time * 40) : 0), y = fy;
      if (e.dying) { const k = Math.min(1, e.dying / 0.7); sc *= 1 - k * 0.85; flash = 1 - k; y -= k * 0.3; }
      const emit = e.boss ? 5 : e.elite ? 4 : 3;
      put(e.x, y, e.z, A.type, e.yaw, e.phase, sc, flash, e.col, emit, A.bulk || 1, e.speed01, A.br * sc, A.by * sc);
    }
    for (const l of this.loot) {
      if (!near(l.x, l.z, 42)) continue;
      if (l.kind === 'item') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + this.time * 3, 1, 0, hex(RARITY[l.item.rarity].color), 2.5 + l.item.rarity, 0, 0, 0.5, 0.35);
      else if (l.kind === 'stim') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + this.time * 3, 0.6, 0, [0.22, 1, 0.55], 3, 0, 0, 0.35, 0.2);
      else put(l.x, fy, l.z, A_CHIP, l.phase + this.time * 2, 0, 1, 0, [1, 0.8, 0.15], 3, 0, 0, 0.3, 0.1);
    }
    for (const a of deferred) put(...a);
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
    void p0;
    return n;
  }
}

export const ARCHETYPES = ARCH;
void VOID; void xpToNext;
