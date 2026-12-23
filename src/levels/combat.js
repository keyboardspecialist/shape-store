// Combat for SHAPE//DESCENT: enemies, projectiles, effects, loot on the floor.
//
// The Sim owns everything that moves except the player's position (main.js
// moves the player; the Sim reads it and may push it, e.g. with a dash). It
// packs whatever is near the player into the renderer's actor buffer.

import { mulberry, VOID } from './layout.js';
import { LV } from './rules.js';
import { makeItem, heroStats, xpToNext, RARITY, INV_SIZE } from './items.js';
import { MAX_ACTORS, ACTOR_FLOATS, MAX_DLIGHTS, DLIGHT_FLOATS } from '../renderer.js';
import { Physics } from './physics.js';

// shader actor types
const A_HUMAN = 0, A_DRONE = 1, A_CRAWLER = 2, A_BRUTE = 3, A_BOLT = 4, A_RING = 5, A_LOOT = 6, A_CHIP = 7;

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

export const SKILLS = {
  attack: { cost: 0 },
  pulse: { cost: 8, cd: 0.32 },
  nova: { cost: 28, cd: 4.0, radius: 6.5 },
  dash: { cost: 14, cd: 2.6, dist: 7 },
  stim: { cd: 1.0 },
};

const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const angDiff = (a, b) => { const d = a - b; return Math.atan2(Math.sin(d), Math.cos(d)); };

export class Sim {
  // ctx: { nav, layout?, level?, theme?, hero, seed, floorY, bodies?, events(type, data) }
  constructor(ctx) {
    Object.assign(this, ctx);
    this.R = mulberry((ctx.seed || 1) ^ 0x51ed270b);
    this.enemies = []; this.shots = []; this.fx = []; this.loot = []; this.floaters = [];
    this.time = 0;
    this.depth = ctx.level ? ctx.level.depth : 0;
    this.boss = null;
    this.flow = null; this.flowCell = -1; this.flowT = 0;
    this.cd = { attack: 0, pulse: 0, nova: 0, dash: 0, stim: 0 };
    this.invuln = 0;
    this.dashing = null;
    this.swing = 0; // 0..1 swing animation for the player model
    this.refreshStats();
    if (this.hero.hp === null || this.hero.hp === undefined) this.hero.hp = this.stats.maxHp;
    if (this.hero.en === undefined) this.hero.en = this.stats.maxEn;
    this.buf = new Float32Array(MAX_ACTORS * ACTOR_FLOATS);
    this.lightBuf = new Float32Array(MAX_DLIGHTS * DLIGHT_FLOATS);
    this.nLights = 0;
    this.count = 0;
    this.phys = new Physics({ nav: this.nav, floorY: this.floorY, specs: ctx.bodies, sim: this });
  }
  get shake() { return this.phys.shake; }
  refreshStats() {
    this.stats = heroStats(this.hero);
    this.hero.hp = Math.min(this.hero.hp ?? this.stats.maxHp, this.stats.maxHp);
    this.hero.en = Math.min(this.hero.en ?? this.stats.maxEn, this.stats.maxEn);
  }

  // ------------------------------------------------------------ spawning
  populate() {
    const L = this.layout, T = LV.T, R = this.R, d = this.depth;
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
      if (room.role === 'exit' && bossLevel) packs = 0;
      for (let k = 0; k < packs; k++) {
        const [cx, cz] = tiles[Math.floor(R() * tiles.length)];
        const n = 2 + Math.floor(R() * 2.5) + Math.floor(d / 10);
        const elite = (room.role === 'vault' && k === 0) || (d > 0 && R() < 0.12 + d * 0.006);
        const kind = pick();
        for (let i = 0; i < n; i++) {
          const near = tiles.filter(([x, z]) => Math.abs(x - cx) + Math.abs(z - cz) <= 2);
          const [tx, tz] = near[Math.floor(R() * near.length)];
          const ent = i === 0 || R() < 0.65 ? kind : pick();
          this.spawn(ent[0], ent[1], (tx + 0.2 + R() * 0.6) * T, (tz + 0.2 + R() * 0.6) * T, { elite: elite && i === 0, pack: room.id * 16 + k });
        }
      }
    }
    // keep the population sane on big deep levels: thin out the farthest-from-path packs
    const cap = 26 + d * 2;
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
      for (let i = 0; i < 3; i++) {
        const [tx, tz] = tiles[Math.floor(R() * tiles.length)] || [bx, bz];
        const r = pick();
        this.spawn(r[0], r[1], (tx + 0.5) * T, (tz + 0.5) * T, { pack: -1 });
      }
    }
  }
  spawn(arch, name, x, z, o = {}) {
    const A = ARCH[arch], d = this.depth;
    const th = this.theme.look;
    const lvl = d + 1;
    let hp = A.hp * (1 + d * 0.28), scale = 1, col = [1, 0.16, 0.24];
    let dmg = A.dmg * (1 + d * 0.14), xp = A.xp * lvl, label = name;
    if (o.elite) { hp *= 3.2; dmg *= 1.4; scale = 1.22; xp *= 4; col = [1, 0.8, 0.15]; label = `${ELITE_WORDS[Math.floor(this.R() * ELITE_WORDS.length)]} ${name}`; }
    if (o.boss) { hp *= 14; dmg *= 1.8; scale = arch === 'drone' ? 2.6 : 1.65; xp *= 12; col = hex(th.accent === '#ffffff' ? th.neon[0] : th.accent); }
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

  // ------------------------------------------------------------ flow field toward the player
  updateFlow(px, pz) {
    const nav = this.nav;
    const [cx, cz] = nav.toCell(px, pz);
    const ci = cz * nav.w + cx;
    this.flowT -= 1;
    if (ci === this.flowCell && this.flowT > 0) return;
    this.flowCell = ci; this.flowT = 12;
    const N = nav.w * nav.h;
    if (!this.flow || this.flow.length !== N) this.flow = new Float32Array(N);
    const f = this.flow;
    f.fill(1e9);
    if (!nav.ok(cx, cz)) return;
    // two-queue Dijkstra approximation (BFS with 8-dir costs, bounded)
    const q = [ci]; f[ci] = 0;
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
  rollDamage(k = 1) {
    const s = this.stats;
    let v = (s.dmg[0] + this.R() * (s.dmg[1] - s.dmg[0])) * k;
    const crit = this.R() * 100 < s.crit;
    if (crit) v *= 1.75;
    return { v: Math.max(1, Math.round(v)), crit };
  }
  canUse(id) {
    const sk = SKILLS[id];
    return this.cd[id] <= 0 && this.hero.en >= (sk.cost || 0) && this.hero.hp > 0;
  }
  // melee swing in a 130° arc; true if it swung
  attack(player, yaw) {
    if (this.cd.attack > 0 || this.hero.hp <= 0) return false;
    this.cd.attack = this.stats.attackTime;
    player.yaw = yaw;
    this.swing = 1;
    this.fx.push({ kind: 'arc', x: player.x, z: player.z, yaw, r: 1.9, arc: 0.36, t: 0, life: 0.16, col: [0.6, 0.95, 1], emit: 5, y: 0 });
    let hit = 0;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - player.x, dz = e.z - player.z, d = Math.hypot(dx, dz);
      if (d > 2.5 + e.r) continue;
      if (d > 0.8 && Math.abs(angDiff(Math.atan2(dx, dz), yaw)) > 1.15) continue;
      const r = this.rollDamage(1);
      this.damage(e, r.v, r.crit, dx / (d || 1), dz / (d || 1), 3);
      hit++;
    }
    const r = this.rollDamage(1);
    hit += this.phys.swing(player.x, player.z, yaw, 2.3, 1.15, r.v, 75);
    if (hit) this.events('hit', { n: hit });
    return true;
  }
  pulse(player, tx, tz) {
    if (!this.canUse('pulse')) return false;
    this.cd.pulse = SKILLS.pulse.cd; this.hero.en -= SKILLS.pulse.cost;
    const dx = tx - player.x, dz = tz - player.z, l = Math.hypot(dx, dz) || 1;
    player.yaw = Math.atan2(dx, dz);
    this.swing = 0.6;
    const r = this.rollDamage(0.9 * (1 + this.stats.tech / 100));
    this.shots.push({ x: player.x + (dx / l) * 0.6, z: player.z + (dz / l) * 0.6, y: 1.2, vx: (dx / l) * 24, vz: (dz / l) * 24, life: 1.0, dmg: r.v, crit: r.crit, mine: true, col: [0.3, 0.95, 1], pierce: 1 });
    return true;
  }
  nova(player) {
    if (!this.canUse('nova')) return false;
    this.cd.nova = SKILLS.nova.cd; this.hero.en -= SKILLS.nova.cost;
    this.fx.push({ kind: 'nova', x: player.x, z: player.z, yaw: 0, r: 0.5, t: 0, life: 0.45, col: [0.55, 0.7, 1], emit: 6 });
    const R = SKILLS.nova.radius;
    for (const e of this.enemies) {
      if (e.dying) continue;
      const dx = e.x - player.x, dz = e.z - player.z, d = Math.hypot(dx, dz);
      if (d > R + e.r) continue;
      const r = this.rollDamage(1.5 * (1 + this.stats.tech / 100));
      this.damage(e, r.v, r.crit, dx / (d || 1), dz / (d || 1), 9);
      e.stun = 0.8;
    }
    this.phys.blast(player.x, this.floorY + 0.8, player.z, R, this.rollDamage(1.5).v, 260, 'nova');
    this.events('nova', {});
    return true;
  }
  dash(player, tx, tz) {
    if (!this.canUse('dash')) return false;
    const dx = tx - player.x, dz = tz - player.z, l = Math.hypot(dx, dz);
    if (l < 0.5) return false;
    this.cd.dash = SKILLS.dash.cd; this.hero.en -= SKILLS.dash.cost;
    const D = Math.min(SKILLS.dash.dist, l);
    this.dashing = { vx: (dx / l) * 26, vz: (dz / l) * 26, left: D, hit: new Set(), hitB: new Set() };
    player.yaw = Math.atan2(dx, dz);
    player.path = null;
    this.invuln = 0.35;
    return true;
  }
  stim() {
    const h = this.hero;
    if (this.cd.stim > 0 || h.stims <= 0 || h.hp >= this.stats.maxHp || h.hp <= 0) return false;
    h.stims--; this.cd.stim = SKILLS.stim.cd;
    this.healOver = { left: 1.5, rate: (this.stats.maxHp * 0.5) / 1.5 };
    this.events('stim', {});
    return true;
  }

  damage(e, v, crit, nx, nz, push) {
    e.hp -= v;
    e.flash = 1;
    if (!e.boss) { e.kx += nx * push; e.kz += nz * push; }
    this.aggro(e);
    this.floaters.push({ x: e.x, y: (e.A.by + 0.9) * e.scale, z: e.z, text: String(v), col: crit ? '#ffd02a' : '#ffffff', big: crit, t: 0 });
    if (this.stats.leech) this.heal(v * this.stats.leech / 100);
    if (e.hp <= 0) this.kill(e);
  }
  heal(v) { this.hero.hp = Math.min(this.stats.maxHp, this.hero.hp + v); }
  aggro(e) {
    if (e.state !== 'idle') return;
    for (const o of this.enemies) if (o.state === 'idle' && (o === e || (o.pack === e.pack && Math.hypot(o.x - e.x, o.z - e.z) < 14))) { o.state = 'chase'; o.cd = Math.max(o.cd, 0.3 + this.R() * 0.6); }
  }
  kill(e) {
    e.dying = 0.001; e.state = 'dead';
    this.events('kill', { e });
    this.gainXp(e.xp);
    const R = this.R, d = this.depth;
    const luck = e.boss ? 3 : e.elite ? 1.2 : 0;
    if (R() < (e.boss ? 1 : e.elite ? 0.9 : 0.45)) this.drop(e.x, e.z, 'credits', Math.round((2 + R() * 5) * (1 + d * 0.3) * (e.boss ? 12 : e.elite ? 3 : 1)));
    if (R() < (e.boss ? 1 : e.elite ? 0.35 : 0.05)) this.drop(e.x, e.z, 'stim', 1);
    const items = e.boss ? 3 : e.elite ? 1 + (R() < 0.4 ? 1 : 0) : R() < 0.11 ? 1 : 0;
    for (let i = 0; i < items; i++) {
      const it = makeItem((R() * 4294967296) >>> 0, d, { luck, rarity: e.boss && i === 0 ? 2 + (R() < 0.35 ? 1 : 0) : undefined });
      this.drop(e.x, e.z, 'item', 1, it);
    }
    if (e === this.boss) this.events('boss', { e });
  }
  // a cache spills loot
  openCache(x, z) {
    const R = this.R;
    this.drop(x, z, 'credits', Math.round((15 + R() * 20) * (1 + this.depth * 0.3)));
    this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck: 1.8 }));
    if (R() < 0.6) this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck: 1 }));
    if (R() < 0.5) this.drop(x, z, 'stim', 1);
  }
  // a broken prop spills a little loot
  spill(x, z, luck, item) {
    const R = this.R;
    if (item) this.drop(x, z, 'item', 1, makeItem((R() * 4294967296) >>> 0, this.depth, { luck }));
    else if (R() < 0.15) this.drop(x, z, 'stim', 1);
    else this.drop(x, z, 'credits', Math.round((2 + R() * 6) * (1 + this.depth * 0.3)));
  }
  drop(x, z, kind, amount, item) {
    // scatter onto a walkable spot nearby
    for (let k = 0; k < 12; k++) {
      const a = this.R() * 6.28, r = 0.6 + this.R() * 1.6;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (this.nav.fits(px, pz, 0.2)) { x = px; z = pz; break; }
    }
    this.loot.push({ kind, amount, item, x, z, phase: this.R() * 6, t: 0 });
  }
  gainXp(v) {
    const h = this.hero;
    h.xp += Math.round(v);
    while (h.xp >= xpToNext(h.lvl)) {
      h.xp -= xpToNext(h.lvl); h.lvl++;
      this.refreshStats();
      h.hp = this.stats.maxHp; h.en = this.stats.maxEn;
      this.events('levelup', { lvl: h.lvl });
    }
  }
  hurtPlayer(v, player) {
    if (this.invuln > 0 || this.hero.hp <= 0) return;
    const red = this.stats.armor / (this.stats.armor + 45 + this.depth * 9);
    const dmg = Math.max(1, Math.round(v * (1 - red)));
    this.hero.hp -= dmg;
    this.hurtFlash = 1;
    this.floaters.push({ x: player.x, y: 2.3, z: player.z, text: String(dmg), col: '#ff4060', t: 0 });
    if (this.hero.hp <= 0) { this.hero.hp = 0; this.events('death', {}); }
  }
  // pick up whatever the player stands on; returns picked item names
  pickup(player, force) {
    const h = this.hero;
    for (let i = this.loot.length - 1; i >= 0; i--) {
      const l = this.loot[i];
      const d = Math.hypot(l.x - player.x, l.z - player.z);
      const reach = l.kind === 'item' ? (force === l ? 1.6 : 0.9) : 1.5;
      if (d > reach) continue;
      if (l.kind === 'item' && h.inv.length >= INV_SIZE) { if (force === l) this.events('full', {}); continue; }
      this.loot.splice(i, 1);
      if (l.kind === 'credits') { h.credits += l.amount; this.floaters.push({ x: l.x, y: 1.0, z: l.z, text: `+${l.amount} ¢`, col: '#ffd02a', t: 0 }); }
      else if (l.kind === 'stim') { h.stims++; this.floaters.push({ x: l.x, y: 1.0, z: l.z, text: '+1 stim', col: '#39ff8a', t: 0 }); }
      else { h.inv.push(l.item); this.events('loot', { item: l.item }); }
    }
  }

  // ------------------------------------------------------------ simulation step
  update(dt, player) {
    this.time += dt;
    const h = this.hero, S = this.stats;
    for (const k in this.cd) this.cd[k] = Math.max(0, this.cd[k] - dt);
    this.invuln = Math.max(0, this.invuln - dt);
    this.swing = Math.max(0, this.swing - dt * 5);
    this.hurtFlash = Math.max(0, (this.hurtFlash || 0) - dt * 3);
    if (h.hp > 0) {
      h.en = Math.min(S.maxEn, h.en + dt * 11);
      this.heal(S.regen * dt);
      if (this.healOver) { this.heal(this.healOver.rate * dt); this.healOver.left -= dt; if (this.healOver.left <= 0) this.healOver = null; }
    }
    // dash: fast slide, damages what it passes through
    if (this.dashing) {
      const D = this.dashing, s = Math.min(D.left, 26 * dt);
      const [nx, nz] = this.nav.step(player.x, player.z, (D.vx / 26) * s, (D.vz / 26) * s, 0.35);
      const moved = Math.hypot(nx - player.x, nz - player.z);
      player.x = nx; player.z = nz;
      D.left -= s;
      if (Math.random() < 0.8) this.fx.push({ kind: 'trail', x: nx, z: nz, yaw: player.yaw, r: 0.45, t: 0, life: 0.25, col: [0.3, 0.9, 1], emit: 3 });
      for (const e of this.enemies) {
        if (e.dying || D.hit.has(e) || Math.hypot(e.x - nx, e.z - nz) > e.r + 0.9) continue;
        D.hit.add(e);
        const r = this.rollDamage(0.8);
        this.damage(e, r.v, r.crit, D.vx / 26, D.vz / 26, 4);
      }
      for (const b of this.phys.bodies) {
        if (b.dead || D.hitB.has(b) || Math.hypot(b.x - nx, b.z - nz) > b.bound + 0.6) continue;
        D.hitB.add(b);
        this.phys.hit(b, this.rollDamage(0.8).v, [(D.vx / 26) * 160, 50, (D.vz / 26) * 160], [b.x, b.y + b.h[1] * 0.5, b.z], 'melee');
      }
      if (D.left <= 1e-3 || moved < s * 0.2) this.dashing = null;
    }
    this.updateFlow(player.x, player.z);
    const nav = this.nav;
    // enemies
    for (const e of this.enemies) {
      e.flash = Math.max(0, e.flash - dt * 7);
      if (e.dying) { e.dying += dt; continue; }
      const A = e.A;
      const dx = player.x - e.x, dz = player.z - e.z, dist = Math.hypot(dx, dz);
      e.stun = Math.max(0, (e.stun || 0) - dt);
      // knockback
      if (Math.abs(e.kx) + Math.abs(e.kz) > 0.01) {
        [e.x, e.z] = nav.step(e.x, e.z, e.kx * dt, e.kz * dt, e.r);
        const k = Math.exp(-dt * 9); e.kx *= k; e.kz *= k;
      }
      if (e.state === 'idle') {
        e.aggroT -= dt;
        if (e.aggroT <= 0) {
          e.aggroT = 0.3;
          if (h.hp > 0 && dist < (e.boss ? 15 : 11) && nav.los(e.x, e.z, player.x, player.z, 0.05)) this.aggro(e);
        }
        e.speed01 *= 0.9;
        continue;
      }
      if (h.hp <= 0) { e.speed01 *= 0.9; continue; }
      if (dist > 40) { e.state = 'idle'; continue; } // lost the player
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
            if (dist < reach + 0.5 && Math.abs(angDiff(face, e.yaw)) < 1.2) this.hurtPlayer(e.dmg, player);
            this.fx.push({ kind: 'arc', x: e.x, z: e.z, yaw: e.yaw, r: reach * 0.9, arc: 0.3, t: 0, life: 0.14, col: e.col, emit: 4, y: 0 });
            if (e.boss) { // ground slam ring
              this.fx.push({ kind: 'nova', x: e.x, z: e.z, yaw: 0, r: 0.5, t: 0, life: 0.5, col: e.col, emit: 5, max: 5 });
              if (dist < 5) this.hurtPlayer(e.dmg * 0.5, player);
            }
          } else {
            const n = e.boss ? 5 : 1;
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
        // chase / keep range
        const los = dist < 16 && (e.losT = (e.losT || 0) - dt) <= 0 ? (e.losT = 0.25, e.los = nav.los(e.x, e.z, player.x, player.z, 0.05)) : e.los;
        if (ranged) {
          if (los && dist < A.range) {
            // strafe while in range, back off when crowded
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
      // separation from other enemies and the player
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
    // props: walking into them shoves them, then they simulate (and may hurt things)
    const P = this.phys;
    if (P.bodies.length) {
      if (h.hp > 0) P.pushCharacter(player, 0.35, 80, dt);
      for (const e of this.enemies) if (!e.dying && Math.abs(e.x - player.x) < 40 && Math.abs(e.z - player.z) < 40) P.pushCharacter(e, e.r, 60 * (e.A.bulk || 1) * (e.boss ? 4 : 1), dt);
    }
    P.update(dt, player);
    // projectiles
    for (const s of this.shots) {
      s.life -= dt;
      const steps = 3;
      for (let k = 0; k < steps && s.life > 0; k++) {
        s.x += (s.vx * dt) / steps; s.z += (s.vz * dt) / steps;
        const [cx, cz] = nav.toCell(s.x, s.z);
        if (!nav.ok(cx, cz)) { s.life = 0; this.fx.push({ kind: 'spark', x: s.x, z: s.z, y: s.y, r: 0.1, t: 0, life: 0.15, col: s.col, emit: 6 }); break; }
        const b = this.phys.shotHit(s.x, this.floorY + s.y, s.z);
        if (b) {
          const l = Math.hypot(s.vx, s.vz);
          this.phys.hit(b, s.mine ? s.dmg : s.dmg * 0.6, [(s.vx / l) * 30, 6, (s.vz / l) * 30], [s.x, this.floorY + s.y, s.z], 'shot');
          this.phys.sparks([s.x, this.floorY + s.y, s.z], 5, 3, s.col, 7);
          s.life = 0;
          break;
        }
        if (s.mine) {
          for (const e of this.enemies) {
            if (e.dying || (s.hitSet && s.hitSet.has(e))) continue;
            if (Math.hypot(e.x - s.x, e.z - s.z) < e.r + 0.35) {
              const l = Math.hypot(s.vx, s.vz);
              this.damage(e, s.dmg, s.crit, s.vx / l, s.vz / l, 2);
              (s.hitSet = s.hitSet || new Set()).add(e);
              if (--s.pierce < 0) { s.life = 0; }
              this.fx.push({ kind: 'spark', x: s.x, z: s.z, y: s.y, r: 0.1, t: 0, life: 0.15, col: s.col, emit: 6 });
              break;
            }
          }
        } else if (Math.hypot(player.x - s.x, player.z - s.z) < 0.55) {
          this.hurtPlayer(s.dmg, player);
          s.life = 0;
        }
      }
    }
    this.shots = this.shots.filter((s) => s.life > 0);
    for (const f of this.fx) f.t += dt;
    this.fx = this.fx.filter((f) => f.t < f.life);
    for (const f of this.floaters) f.t += dt;
    this.floaters = this.floaters.filter((f) => f.t < 0.9);
    for (const l of this.loot) l.t += dt;
    this.pickup(player, null);
  }

  // ------------------------------------------------------------ render packing
  pack(player) {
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
    const near = (x, z, r) => Math.abs(x - player.x) < r && Math.abs(z - player.z) < r;
    // dynamic lights: attacks and effects light the world (and show up in reflections)
    const lights = [];
    const light = (x, y, z, radius, col, inten) => { if (inten > 0.01 && near(x, z, 40)) lights.push([x, y, z, radius, col[0], col[1], col[2], inten]); };
    for (const f of this.fx) {
      const k = f.t / f.life;
      if (f.kind === 'arc') {
        light(f.x + Math.sin(f.yaw) * f.r * 0.7, fy + 1.0, f.z + Math.cos(f.yaw) * f.r * 0.7, 7, f.col, 0.9 * (1 - k));
      } else if (f.kind === 'nova') {
        const r = 0.5 + ((f.max || SKILLS.nova.radius) - 0.5) * Math.sqrt(k);
        light(f.x, fy + 1.2, f.z, r + 6, f.col, 1.6 * (1 - k));
      } else if (f.kind === 'spark') light(f.x, fy + f.y, f.z, 4.5, f.col, 0.7 * (1 - k));
      else if (f.kind === 'trail') light(f.x, fy + 1.0, f.z, 4, f.col, 0.25 * (1 - k));
    }
    for (const s of this.shots) light(s.x, fy + s.y, s.z, s.mine ? 8 : 7, s.col, s.mine ? 0.45 : 0.35);
    for (const e of this.enemies) if (e.flash > 0.05 && !e.dying) light(e.x, fy + e.A.by * e.scale, e.z, 4, [1, 0.9, 0.8], 0.35 * e.flash);
    for (const l of this.loot) if (l.kind === 'item' && l.item.rarity >= 1) light(l.x, fy + 0.6, l.z, 3.5, hex(RARITY[l.item.rarity].color), 0.06 * l.item.rarity);
    // props: collect their lights now, their actors after ours (see below)
    const deferred = [];
    this.phys.pack((...a) => deferred.push(a), light, near, player);
    lights.sort((a, b) => (Math.hypot(a[0] - player.x, a[2] - player.z) - a[3]) - (Math.hypot(b[0] - player.x, b[2] - player.z) - b[3]));
    this.nLights = Math.min(lights.length, MAX_DLIGHTS);
    for (let i = 0; i < this.nLights; i++) this.lightBuf.set(lights[i], i * DLIGHT_FLOATS);
    for (const f of this.fx) {
      const k = f.t / f.life;
      if (f.kind === 'arc') {
        const r = f.r * (0.7 + 0.3 * k);
        put(f.x, fy, f.z, A_RING, f.yaw, 0, 1, 0, f.col, f.emit * (1 - k), r, f.arc, r + 0.3, 1.0);
      } else if (f.kind === 'nova') {
        const r = 0.5 + ((f.max || SKILLS.nova.radius) - 0.5) * Math.sqrt(k);
        put(f.x, fy, f.z, A_RING, 0, 0, 1, 0, f.col, f.emit * (1 - k), r, 1, r + 0.3, 0.2);
      } else if (f.kind === 'trail') {
        const sc = 2.2 * (1 - k) + 0.05;
        put(f.x, fy + 1.0 - 1.1 * sc, f.z, A_BOLT, 0, 0, sc, 0, f.col, f.emit * (1 - k), 0, 0, 0.2 * sc + 0.3, 1.1 * sc);
      } else if (f.kind === 'spark') {
        const sc = 1.0 + k * 1.5;
        put(f.x, fy + f.y - 1.1 * sc, f.z, A_BOLT, 0, 0, sc, 0, f.col, f.emit * (1 - k), 0, 0, 0.2 * sc + 0.3, 1.1 * sc);
      }
    }
    for (const s of this.shots) { const sc = s.mine ? 1 : 1.2; put(s.x, fy + s.y - 1.1 * sc, s.z, A_BOLT, 0, 0, sc, 0, s.col, 7, 0, 0, 0.25 * sc + 0.35, 1.1 * sc); }
    const es = this.enemies.filter((e) => near(e.x, e.z, 38)).sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z));
    for (const e of es) {
      const A = e.A;
      let sc = e.scale, flash = e.flash * 0.8 + (e.tell ? 0.12 + 0.12 * Math.sin(this.time * 40) : 0), y = fy;
      if (e.dying) { const k = Math.min(1, e.dying / 0.7); sc *= 1 - k * 0.85; flash = 1 - k; y -= k * 0.3; }
      const emit = e.boss ? 5 : e.elite ? 4 : 3;
      put(e.x, y, e.z, A.type, e.yaw, e.phase, sc, flash, e.col, emit, A.bulk || 1, e.speed01, A.br * sc, A.by * sc);
    }
    for (const l of this.loot) {
      if (!near(l.x, l.z, 36)) continue;
      if (l.kind === 'item') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + this.time * 3, 1, 0, hex(RARITY[l.item.rarity].color), 2.5 + l.item.rarity, 0, 0, 0.5, 0.35);
      else if (l.kind === 'stim') put(l.x, fy, l.z, A_LOOT, l.phase, l.phase + this.time * 3, 0.6, 0, [0.22, 1, 0.55], 3, 0, 0, 0.35, 0.2);
      else put(l.x, fy, l.z, A_CHIP, l.phase + this.time * 2, 0, 1, 0, [1, 0.8, 0.15], 3, 0, 0, 0.3, 0.1);
    }
    for (const a of deferred) put(...a);
    this.count = n;
    return n;
  }
}

// enemies in the hub? none: the hub gets a Sim with no population, so loot / stats still work there
export const ARCHETYPES = ARCH;
void VOID; void xpToNext;
