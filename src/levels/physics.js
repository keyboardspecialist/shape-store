// Physics props for SHAPE//DESCENT: crates, barrels, glass, terminals, urns...
//
// The level grammar places them with the body() terminal; this module turns
// those specs into rigid bodies that tumble, stack, get shoved by the player
// and enemies, block shots, and break in kind-specific ways: wood splinters,
// metal spills chunks and sparks, glass shatters, ceramics burst, toxic drums
// leak a damaging gas, explosive canisters blow up (and set each other off),
// terminals short out in a shower of sparks, lanterns and candles start fires.
//
// Rigid bodies are oriented boxes (cylinders get a ring of contact points so
// barrels roll): sequential impulses against the floor, nav-grid walls, AABB
// separation between bodies, sleeping when at rest.

const G = 9.8;
const PHYS_INV_CELL = 0.25; // 4m spatial hash cells for body queries
const PHYS_BUCKETS = 512;
const PHYS_MASK = PHYS_BUCKETS - 1;

// kind: shape (shader), material (shader), hit points, mass (kg), how it breaks, loot odds, ...
export const KINDS = {
  crate:      { shape: 0, mat: 0, hp: 16, mass: 18, brk: 'splinter', loot: 0.2, flammable: true, color: [0.48, 0.35, 0.21] },
  metalcrate: { shape: 0, mat: 1, hp: 42, mass: 42, brk: 'chunks', loot: 0.3, color: [0.24, 0.29, 0.35] },
  barrel:     { shape: 1, mat: 1, hp: 30, mass: 30, brk: 'chunks', round: true, color: [0.42, 0.29, 0.17] },
  toxic:      { shape: 1, mat: 4, hp: 22, mass: 30, brk: 'toxic', round: true, emit: 2.2, light: [[0.45, 1, 0.2], 4.5, 0.22], color: [0.2, 0.32, 0.15] },
  explosive:  { shape: 2, mat: 3, hp: 12, mass: 22, brk: 'explode', round: true, emit: 1.2, color: [0.55, 0.06, 0.04] },
  pane:       { shape: 3, mat: 2, hp: 5, mass: 14, brk: 'shatter', fragile: 2, color: [0.6, 0.85, 0.9] },
  vitrine:    { shape: 10, mat: 2, hp: 9, mass: 40, brk: 'shatter', fragile: 1, loot: 0.65, luck: 1.3, emit: 3, light: [null, 3.5, 0.25], color: [0.1, 0.85, 0.9] },
  terminal:   { shape: 4, mat: 7, hp: 28, mass: 55, brk: 'short', emit: 2.6, light: [null, 4, 0.22], color: [0.1, 0.85, 0.9] },
  urn:        { shape: 5, mat: 5, hp: 7, mass: 9, brk: 'ceramic', fragile: 1.5, loot: 0.3, round: true, color: [0.6, 0.35, 0.23] },
  lantern:    { shape: 6, mat: 6, hp: 4, mass: 3, brk: 'fire', fragile: 1, round: true, emit: 3.2, light: [null, 6, 0.45], flammable: true, color: [1, 0.35, 0.2] },
  cart:       { shape: 7, mat: 0, hp: 40, mass: 48, brk: 'splinter', loot: 0.15, flammable: true, color: [0.48, 0.23, 0.16] },
  candles:    { shape: 11, mat: 8, hp: 12, mass: 8, brk: 'fire', round: true, emit: 4, light: [[1, 0.6, 0.25], 6, 0.4], color: [1, 0.7, 0.4] },
  debris:     { shape: 8, mat: 0, hp: Infinity, mass: 3, debris: true },
};
const MAT_COLOR = [[0.45, 0.33, 0.2], [0.3, 0.32, 0.35], [0.5, 0.75, 0.8], [0.55, 0.06, 0.04], [0.2, 0.32, 0.15], [0.7, 0.6, 0.5], [0.9, 0.5, 0.3], [0.1, 0.1, 0.12], [0.75, 0.55, 0.25]];

// ---- scalar vector / quaternion helpers (zero-allocation hot path)
const _v0 = [0, 0, 0], _v1 = [0, 0, 0];
const _tmpCol = [0, 0, 0];
const COL_FUSE = [1, 0.15, 0.05];
const COL_FIRE_L = [1, 0.5, 0.15];
const COL_GAS = [0.4, 1, 0.25];
const COL_FIREBALL_L = [1, 0.5, 0.18];
const COL_FLAME = [1, 0.28, 0.04];
const AX_P = ['x', 'y', 'z'];
const AX_V = ['vx', 'vy', 'vz'];
const cmpD2 = (a, b) => a._d2 - b._d2;

function qrotInto(q, vx, vy, vz, out) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out[0] = vx + qw * tx + (qy * tz - qz * ty);
  out[1] = vy + qw * ty + (qz * tx - qx * tz);
  out[2] = vz + qw * tz + (qx * ty - qy * tx);
  return out;
}
function qrotInvInto(q, vx, vy, vz, out) {
  const qx = -q[0], qy = -q[1], qz = -q[2], qw = q[3];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out[0] = vx + qw * tx + (qy * tz - qz * ty);
  out[1] = vy + qw * ty + (qz * tx - qx * tz);
  out[2] = vz + qw * tz + (qx * ty - qy * tx);
  return out;
}
function qrot(q, v) {
  return qrotInto(q, v[0], v[1], v[2], [0, 0, 0]);
}
function qnorm(q) {
  const q0 = q[0], q1 = q[1], q2 = q[2], q3 = q[3];
  const l = Math.sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3) || 1;
  const inv = 1 / l;
  q[0] = q0 * inv; q[1] = q1 * inv; q[2] = q2 * inv; q[3] = q3 * inv;
}

// how far a ballistic burst particle (see burstShape in the shader) can get from its
// origin: launched at elevation 0.15..1.3 rad, it stops where it lands
const boundCache = new Map();
function burstReach(speed, oy) {
  const key = Math.round(speed * 10) * 1000 + Math.round(oy * 20);
  let r = boundCache.get(key);
  if (r !== undefined) return r;
  r = 0;
  for (let el = 0.15; el <= 1.31; el += 0.05) {
    const vy = Math.sin(el) * speed, vh = Math.cos(el) * speed;
    const tl = (vy + Math.sqrt(vy * vy + 2 * G * oy)) / G;
    for (let k = 0; k <= 8; k++) {
      const t = (tl * k) / 8;
      r = Math.max(r, Math.hypot(vh * t, vy * t - 0.5 * G * t * t));
    }
  }
  boundCache.set(key, r);
  return r;
}

class Body {
  constructor(kind, K, c, h, yaw, col) {
    this.kind = kind; this.K = K;
    this.x = c[0]; this.y = c[1]; this.z = c[2];
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.w = [0, 0, 0];
    this.q = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    this.h = h.slice();
    this.m = K.mass * Math.max(0.4, (8 * h[0] * h[1] * h[2]) / 0.55);
    if (K.debris) this.m = K.mass;
    // box inertia (diagonal, body frame), inverted
    const [a, b, d] = h.map((v) => 2 * v);
    this.invI = [12 / (this.m * (b * b + d * d)), 12 / (this.m * (a * a + d * d)), 12 / (this.m * (a * a + b * b))];
    this.col = col || K.color || [0.5, 0.5, 0.5];
    this.hp = K.hp; this.maxHp = K.hp;
    this.shape = K.shape; this.mat = K.mat;
    this.emit = K.emit || 0;
    this.flash = 0; this.dmg = 0;
    this.asleep = true; this.still = 0; this.pinned = 0;
    this.phase = Math.random() * 6;
    this.bound = Math.hypot(h[0], h[1], h[2]) + 0.05;
    // contact points: box corners, or two rings for round things (so barrels roll)
    this.pts = [];
    if (K.round) {
      const r = Math.min(h[0], h[2]);
      for (const sy of [-1, 1]) for (let k = 0; k < 8; k++) this.pts.push([Math.cos(k * Math.PI / 4) * r, sy * h[1], Math.sin(k * Math.PI / 4) * r]);
    } else for (let k = 0; k < 8; k++) this.pts.push([(k & 1 ? 1 : -1) * h[0], (k & 2 ? 1 : -1) * h[1], (k & 4 ? 1 : -1) * h[2]]);
    this._wpts = new Float32Array(this.pts.length * 3);
    this._ext = [0, 0, 0];
    this._extDirty = true;
    this._d2 = 0;
    this._idx = -1;
    this._gcx = 0;
    this._gcz = 0;
    this._visit = 0;
    this._awakeTick = 0;
    this.hasGood = false;
    this.goodX = c[0];
    this.goodZ = c[2];
    this.ext();
  }
  wake() { this.asleep = false; this.still = 0; this._extDirty = true; }
  // world-space inverse inertia times (vx, vy, vz), written into out
  iwInto(vx, vy, vz, out) {
    const q = this.q, invI = this.invI;
    qrotInvInto(q, vx, vy, vz, _v0);
    return qrotInto(q, _v0[0] * invI[0], _v0[1] * invI[1], _v0[2] * invI[2], out);
  }
  // world-space inverse inertia times a vector
  iw(v) {
    return this.iwInto(v[0], v[1], v[2], [0, 0, 0]);
  }
  impulseXYZ(jx, jy, jz, rx, ry, rz, hasR) {
    const invM = 1 / this.m;
    this.vx += jx * invM; this.vy += jy * invM; this.vz += jz * invM;
    if (hasR) {
      const dw = this.iwInto(ry * jz - rz * jy, rz * jx - rx * jz, rx * jy - ry * jx, _v1);
      this.w[0] += dw[0]; this.w[1] += dw[1]; this.w[2] += dw[2];
    }
    this.wake();
  }
  impulse(J, r) {
    if (r) this.impulseXYZ(J[0], J[1], J[2], r[0], r[1], r[2], true);
    else this.impulseXYZ(J[0], J[1], J[2], 0, 0, 0, false);
  }
  // world AABB half extents (zero-allocation, cached while asleep)
  ext() {
    if (this.asleep && !this._extDirty) return this._ext;
    const q = this.q, h = this.h, e = this._ext;
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const xx = qx * qx, yy = qy * qy, zz = qz * qz;
    const xy = qx * qy, xz = qx * qz, yz = qy * qz;
    const xw = qx * qw, yw = qy * qw, zw = qz * qw;
    const hx = h[0], hy = h[1], hz = h[2];
    e[0] = Math.abs(1 - 2 * (yy + zz)) * hx + Math.abs(2 * (xy - zw)) * hy + Math.abs(2 * (xz + yw)) * hz;
    e[1] = Math.abs(2 * (xy + zw)) * hx + Math.abs(1 - 2 * (xx + zz)) * hy + Math.abs(2 * (yz - xw)) * hz;
    e[2] = Math.abs(2 * (xz - yw)) * hx + Math.abs(2 * (yz + xw)) * hy + Math.abs(1 - 2 * (xx + yy)) * hz;
    if (this.asleep) this._extDirty = false;
    return e;
  }
  // world point -> inside the box (with margin)?
  contains(px, py, pz, margin) {
    qrotInvInto(this.q, px - this.x, py - this.y, pz - this.z, _v0);
    return Math.abs(_v0[0]) < this.h[0] + margin && Math.abs(_v0[1]) < this.h[1] + margin && Math.abs(_v0[2]) < this.h[2] + margin;
  }
}

export class Physics {
  // ctx: { nav, floorY, specs: [{kind, c, h, yaw, color}], sim }
  constructor(ctx) {
    this.nav = ctx.nav; this.fy = ctx.floorY; this.sim = ctx.sim;
    this.bodies = []; this.fx = []; this.fires = []; this.clouds = [];
    this._awake = [];
    this._live = [];
    this._nearBodies = [];
    this._singlePlayer = [null];
    this._gridHead = new Int32Array(PHYS_BUCKETS);
    this._gridNext = new Int32Array(128);
    this._gridDirty = true;
    this._visitStamp = 0;
    this._stepTick = 0;
    this._stepOut = [0, 0];
    this.shake = 0;
    this.time = 0;
    for (const s of ctx.specs || []) {
      const K = KINDS[s.kind];
      if (!K) continue;
      const b = new Body(s.kind, K, s.c, s.h, s.yaw || 0, s.color);
      this.bodies.push(b);
    }
  }
  get R() { return this.sim.R; }

  rebuildGrid() {
    const bodies = this.bodies;
    const n = bodies.length;
    if (this._gridNext.length < n) {
      let cap = this._gridNext.length;
      while (cap < n) cap *= 2;
      this._gridNext = new Int32Array(cap);
    }
    const head = this._gridHead;
    const next = this._gridNext;
    head.fill(-1);
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      b._idx = i;
      if (b.dead) { next[i] = -1; continue; }
      const cx = Math.floor(b.x * PHYS_INV_CELL);
      const cz = Math.floor(b.z * PHYS_INV_CELL);
      b._gcx = cx;
      b._gcz = cz;
      const h = ((cx * 73856093) ^ (cz * 19349663)) & PHYS_MASK;
      next[i] = head[h];
      head[h] = i;
    }
    this._gridDirty = false;
  }

  // ------------------------------------------------------------ damage / interaction
  // hit a body: damage, an impulse at a world point, a source tag
  hit(b, dmg, J, at, src) {
    if (b.dead || b.K.debris) { if (J && !b.dead) b.impulse(J, at ? [at[0] - b.x, at[1] - b.y, at[2] - b.z] : null); return; }
    if (J) b.impulse(J, at ? [at[0] - b.x, at[1] - b.y, at[2] - b.z] : null);
    b.wake();
    if (b.fuse !== undefined) { if (src === 'blast') b.fuse = Math.min(b.fuse, 0.12); return; }
    b.hp -= dmg;
    if (src !== 'burn' && src !== 'fire') b.flash = 1;
    b.dmg = Math.min(1, Math.max(b.dmg, 1 - b.hp / b.maxHp));
    if (src === 'fire' || src === 'blast') { if (b.K.flammable && this.R() < (src === 'blast' ? 0.6 : 0.3)) b.burning = 5 + this.R() * 3; }
    if (b.hp <= 0) this.destroy(b, src);
  }
  // everything in a sphere: damage with falloff and an outward impulse
  blast(x, y, z, radius, dmg, J, src, skip) {
    for (const b of this.bodies) {
      if (b === skip || b.dead) continue;
      const dx = b.x - x, dy = b.y - y, dz = b.z - z, d = Math.hypot(dx, dy, dz);
      if (d > radius + b.bound) continue;
      const f = Math.max(0, 1 - Math.max(0, d - b.bound * 0.5) / radius);
      const l = d || 1;
      const up = 0.45;
      this.hit(b, dmg * f, [(dx / l) * J * f, (dy / l + up) * J * f, (dz / l) * J * f], [b.x - (dx / l) * b.bound * 0.5, b.y - 0.1, b.z - (dz / l) * b.bound * 0.5], src);
    }
  }
  // melee swing / dash: bodies within reach in a cone
  swing(px, pz, yaw, reach, cone, dmg, J) {
    let n = 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    for (const b of this.bodies) {
      if (b.dead) continue;
      const dx = b.x - px, dz = b.z - pz, d = Math.hypot(dx, dz);
      if (d > reach + b.bound * 0.8) continue;
      if (d > 0.6 && (dx * fx + dz * fz) / d < Math.cos(cone)) continue;
      const nx = d > 0.6 ? dx / d : fx, nz = d > 0.6 ? dz / d : fz;
      this.hit(b, dmg, [nx * J, J * 0.25, nz * J], [b.x - nx * 0.2, b.y + b.h[1] * 0.5, b.z - nz * 0.2], 'melee');
      n++;
    }
    return n;
  }
  // a projectile at (x, y, z) world: the body it hits, if any (spatial grid query)
  shotHit(x, y, z) {
    const bodies = this.bodies;
    if (!bodies.length) return null;
    if (this._gridDirty) this.rebuildGrid();
    const head = this._gridHead, next = this._gridNext;
    const ccx = Math.floor(x * PHYS_INV_CELL), ccz = Math.floor(z * PHYS_INV_CELL);
    const stamp = ++this._visitStamp;
    for (let dcz = -1; dcz <= 1; dcz++) {
      const ncz = ccz + dcz;
      for (let dcx = -1; dcx <= 1; dcx++) {
        const ncx = ccx + dcx;
        const bucket = ((ncx * 73856093) ^ (ncz * 19349663)) & PHYS_MASK;
        for (let bi = head[bucket]; bi !== -1; bi = next[bi]) {
          const b = bodies[bi];
          if (b.dead || b.K.debris || b._visit === stamp) continue;
          b._visit = stamp;
          if (Math.abs(b.x - x) > b.bound + 0.2 || Math.abs(b.z - z) > b.bound + 0.2) continue;
          // props are short: a shot aimed at one (at chest height) still hits it
          const top = b.y + b.ext()[1];
          if (top - this.fy < 0.45) continue;
          if (b.contains(x, Math.min(y, top - 0.15), z, 0.18)) return b;
        }
      }
    }
    return null;
  }
  // a footprint of AABB half extents e fits on walkable ground at (x, z)
  fits(e, x, z) {
    const ex = Math.max(0.05, e[0] - 0.04), ez = Math.max(0.05, e[2] - 0.04);
    const nav = this.nav;
    return nav.walkableAt(x - ex, z - ez)
      && nav.walkableAt(x + ex, z - ez)
      && nav.walkableAt(x - ex, z + ez)
      && nav.walkableAt(x + ex, z + ez)
      && nav.walkableAt(x, z - ez)
      && nav.walkableAt(x, z + ez)
      && nav.walkableAt(x - ex, z)
      && nav.walkableAt(x + ex, z);
  }
  // push a walking character (player / enemy) out of bodies, shoving the bodies (spatial grid query)
  pushCharacter(c, r, mass, dt) {
    const bodies = this.bodies;
    if (!bodies.length) { c._px = c.x; c._pz = c.z; return; }
    if (this._gridDirty) this.rebuildGrid();
    const fy = this.fy;
    const invDt = 1 / Math.max(dt, 1e-3);
    const pvx = c._px === undefined ? 0 : (c.x - c._px) * invDt;
    const pvz = c._pz === undefined ? 0 : (c.z - c._pz) * invDt;
    let ox = 0, oz = 0;
    const head = this._gridHead, next = this._gridNext;
    const ccx = Math.floor(c.x * PHYS_INV_CELL), ccz = Math.floor(c.z * PHYS_INV_CELL);
    const stamp = ++this._visitStamp;
    for (let dcz = -1; dcz <= 1; dcz++) {
      const ncz = ccz + dcz;
      for (let dcx = -1; dcx <= 1; dcx++) {
        const ncx = ccx + dcx;
        const bucket = ((ncx * 73856093) ^ (ncz * 19349663)) & PHYS_MASK;
        for (let bi = head[bucket]; bi !== -1; bi = next[bi]) {
          const b = bodies[bi];
          if (b.dead || b._visit === stamp) continue;
          b._visit = stamp;
          if (Math.abs(b.x - c.x) > b.bound + r || Math.abs(b.z - c.z) > b.bound + r) continue;
          const e = b.ext();
          if (b.y - e[1] > fy + 1.7 || b.y + e[1] < fy + 0.12) continue;
          const cy = Math.max(fy + 0.15, Math.min(fy + 1.6, b.y));
          qrotInvInto(b.q, c.x - b.x, cy - b.y, c.z - b.z, _v0);
          const bh = b.h;
          const clx = Math.max(-bh[0], Math.min(bh[0], _v0[0]));
          const cly = Math.max(-bh[1], Math.min(bh[1], _v0[1]));
          const clz = Math.max(-bh[2], Math.min(bh[2], _v0[2]));
          qrotInto(b.q, clx, cly, clz, _v1);
          let dx = c.x - (b.x + _v1[0]), dz = c.z - (b.z + _v1[2]);
          let d = Math.hypot(dx, dz);
          if (d < 1e-4) { dx = c.x - b.x; dz = c.z - b.z; d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d; d = 0; }
          else { dx /= d; dz /= d; }
          if (d >= r) continue;
          const pen = r - d;
          if (b.K.debris) { // debris gets kicked around, never blocks
            b.impulseXYZ(-dx * b.m * 2.5, b.m * 0.8, -dz * b.m * 2.5, 0, 0.05, 0, true);
            continue;
          }
          // the lighter thing gives way; a body pinned against a wall doesn't
          let share = b.pinned > 0 ? 0 : mass / (mass + b.m);
          if (share > 0 && !this.fits(e, b.x - dx * pen * share, b.z - dz * pen * share)) { share = 0; b.pinned = 0.25; }
          if (share > 0) {
            b.x -= dx * pen * share; b.z -= dz * pen * share;
            if (Math.floor(b.x * PHYS_INV_CELL) !== b._gcx || Math.floor(b.z * PHYS_INV_CELL) !== b._gcz) {
              this._gridDirty = true;
            }
          }
          const push = Math.max(0, -(pvx * dx + pvz * dz));
          // bring the body up to the pusher's speed (not beyond); shove a little above the
          // center so tall light things tip over
          const want = Math.min(6, push * 1.1 + pen * share * invDt * 0.3);
          const vn = -(b.vx * dx + b.vz * dz);
          if (share > 0 && vn < want) {
            const dv = (want - vn) * b.m * 0.7;
            const ry = bh[1] > 1.4 * Math.max(bh[0], bh[2]) ? Math.min(bh[1] * 0.5, 0.45) : 0;
            b.impulseXYZ(-dx * dv, 0, -dz * dv, dx * bh[0], ry, dz * bh[2], true);
          }
          ox += dx * pen * (1 - share); oz += dz * pen * (1 - share);
        }
      }
    }
    if (ox || oz) {
      const so = this.nav.stepInto(this._stepOut, c.x, c.z, ox, oz, r * 0.8);
      c.x = so[0]; c.z = so[1];
    }
    c._px = c.x; c._pz = c.z;
  }

  // ------------------------------------------------------------ breaking
  destroy(b, src) {
    const K = b.K, R = this.R;
    const brk = b.wreck ? 'chunks' : K.brk;
    if (brk === 'explode') { if (b.fuse === undefined) { b.fuse = src === 'blast' ? 0.15 + R() * 0.15 : 0.85; b.hp = 1; } return; }
    if (brk === 'short') { this.short(b); return; }
    b.dead = true;
    this._gridDirty = true;
    const c = [b.x, b.y, b.z];
    const top = b.y + b.ext()[1];
    const col = b.col;
    // neighbors resting on it fall
    for (const o of this.bodies) if (!o.dead && Math.abs(o.x - b.x) < b.bound + o.bound && Math.abs(o.z - b.z) < b.bound + o.bound) o.wake();
    if (brk === 'splinter') {
      this.bits(c, 12, 4.5, 0.09, 0, col, b.burning ? 1.2 : 0);
      this.debris(b, 3, 0, 'plank');
      this.smoke(c[0], this.fy + 0.4, c[2], 0.5, 1.3, 0.5, 1.2, [0.55, 0.5, 0.45], 0.8);
      if (b.burning) this.fire(c[0], c[2], 3.5, 0.9);
    } else if (brk === 'chunks') {
      this.sparks([c[0], top - 0.1, c[2]], 9, 5.5, [1, 0.7, 0.3], 7);
      this.bits(c, 8, 4, 0.08, 1, col, 0);
      this.debris(b, 3, 1, 'chunk');
      this.smoke(c[0], this.fy + 0.5, c[2], 0.5, 1.4, 0.6, 1.6, [0.4, 0.4, 0.42], 0.7);
      this.light(c[0], top, c[2], 6, [1, 0.6, 0.3], 1.2, 0.25);
    } else if (brk === 'shatter') {
      this.bits(c, 16, 3.5, 0.07, 2, [0.6, 0.85, 0.9], 0);
      this.bits([c[0], top - 0.2, c[2]], 10, 2.5, 0.05, 2, [0.6, 0.85, 0.9], 0);
      this.debris(b, 2, 2, 'shard');
      if (b.shape === 10) this.light(c[0], c[1], c[2], 5, col, 1.5, 0.3);
      this.light(c[0], c[1], c[2], 3, [0.7, 0.9, 1], 0.5, 0.12);
    } else if (brk === 'ceramic') {
      this.bits(c, 14, 3.2, 0.07, 5, col, 0);
      this.debris(b, 2, 5, 'chunk');
      this.smoke(c[0], this.fy + 0.3, c[2], 0.4, 1.0, 0.4, 1.0, [0.7, 0.62, 0.55], 0.9);
    } else if (brk === 'toxic') {
      this.sparks([c[0], top, c[2]], 6, 4, [0.5, 1, 0.3], 6);
      this.bits(c, 8, 3.5, 0.08, 1, col, 0);
      this.debris(b, 2, 1, 'chunk');
      this.gas(c[0], c[2], 2.8, 8);
    } else if (brk === 'fire') {
      this.bits(c, 8, 3, 0.05, b.mat === 8 ? 1 : 0, col, 1.5);
      this.fire(c[0], c[2], b.mat === 8 ? 5 : 6, 1.0);
      this.light(c[0], c[1], c[2], 6, [1, 0.6, 0.25], 1.5, 0.2);
    }
    if (K.loot && R() < K.loot) this.sim.spill(c[0], c[2], K.luck || 0.5, R() < (b.shape === 10 ? 0.85 : 0.25));
    if (this.sim && this.sim.events) this.sim.events('prop_break', { x: c[0], z: c[2], mat: b.mat });
  }
  short(b) {
    const R = this.R;
    b.wreck = 3.5; b.hp = 22; b.maxHp = 22; b.dmg = 1; b.flash = 1;
    const top = b.y + b.ext()[1];
    this.sparks([b.x, top, b.z], 12, 6, [0.6, 0.9, 1], 9);
    this.smoke(b.x, top, b.z, 0.4, 1.6, 0.6, 6, [0.25, 0.25, 0.28], 1.0);
    this.light(b.x, top, b.z, 7, [0.5, 0.8, 1], 2.5, 0.25);
    void R;
  }
  explode(b) {
    const S = this.sim, R = this.R, fy = this.fy;
    b.dead = true;
    this._gridDirty = true;
    const x = b.x, y = b.y, z = b.z;
    const RAD = 4.6;
    this.shake = Math.min(1.5, this.shake + 1);
    this.fx.push({ kind: 'fireball', x, y: y + 0.2, z, t: 0, life: 0.75, r: 2.3 });
    this.fx.push({ kind: 'ring', x, z, t: 0, life: 0.4 });
    this.light(x, y + 0.6, z, 16, [1, 0.55, 0.2], 6, 0.7);
    this.sparks([x, y, z], 10, 7, [1, 0.75, 0.3], 9);
    this.bits([x, y, z], 12, 5.5, 0.09, 1, [0.25, 0.08, 0.05], 2.5);
    this.debris(b, 3, 1, 'chunk', 7);
    for (let i = 0; i < 3; i++) this.smoke(x + (R() - 0.5) * 1.5, y + 0.5 + i * 0.6, z + (R() - 0.5) * 1.5, 1.0, 3.2, 0.7 + i * 0.25, 6 + R() * 3, [0.16, 0.15, 0.15], 1.0, 0.25);
    if (R() < 0.7) this.fire(x + (R() - 0.5) * 2, z + (R() - 0.5) * 2, 4 + R() * 2, 1.1);
    // knock everything around, set off the neighbors
    this.blast(x, y, z, RAD, 60, 320, 'blast', b);
    if (S.crater) S.crater(x, z, 1.5);
    const d = S.depth || 0;
    for (const e of S.enemies) {
      if (e.dying) continue;
      const dx = e.x - x, dz = e.z - z, dist = Math.hypot(dx, dz);
      if (dist > RAD + e.r) continue;
      const f = 1 - Math.max(0, dist - e.r) / RAD;
      S.damage(e, Math.max(1, Math.round(48 * (1 + d * 0.3) * f)), false, dx / (dist || 1), dz / (dist || 1), 14 * f);
      e.stun = Math.max(e.stun || 0, 0.6 * f);
    }
    const ps = this.players || (this.player ? [this.player] : []);
    for (const p of ps) {
      const dist = Math.hypot(p.x - x, p.z - z);
      if (dist < RAD) S.hurtPlayer(Math.round(24 * (1 + d * 0.22) * (1 - dist / RAD) ** 2), p);
    }
    S.events('explode', { x, z });
    void fy;
  }

  // ------------------------------------------------------------ effects
  sparks(at, n, speed, col, emit) {
    this.fx.push({ kind: 'sparks', x: at[0], y: at[1], z: at[2], seed: this.R() * 100, n: Math.min(n, 8), speed, col, emit, t: 0, life: 0.7 });
  }
  bits(at, n, speed, size, mat, col, emit) {
    this.fx.push({ kind: 'bits', x: at[0], y: at[1], z: at[2], seed: this.R() * 100, n: Math.min(n, 8), speed, size, mat, col, emit, t: 0, life: 1.4 + this.R() * 0.4 });
  }
  smoke(x, y, z, r0, r1, rise, life, col, dens, glow) {
    let nSmoke = 0;
    for (let i = 0; i < this.fx.length; i++) if (this.fx[i].kind === 'smoke' && ++nSmoke > 18) return;
    this.fx.push({ kind: 'smoke', x, y, z, r0, r1, rise, t: 0, life, col, dens, glow: glow || 0, seed: this.R() * 10 });
  }
  light(x, y, z, radius, col, inten, life) { this.fx.push({ kind: 'light', x, y, z, radius, col, inten, t: 0, life }); }
  fire(x, z, life, r) {
    if (!this.nav.walkableAt(x, z)) return;
    this.fires.push({ x, z, r, t: 0, life, tick: 0, seed: this.R() * 10 });
    this.smoke(x, this.fy + 1.6, z, 0.4, 1.4, 0.9, life, [0.14, 0.13, 0.13], 0.8);
  }
  gas(x, z, r, life) {
    this.clouds.push({ x, z, r, t: 0, life, tick: 0 });
    for (let i = 0; i < 3; i++) {
      const a = i * 2.1;
      this.fx.push({ kind: 'smoke', x: x + Math.cos(a) * r * 0.4, y: this.fy + 0.7 + i * 0.25, z: z + Math.sin(a) * r * 0.4, r0: 0.6, r1: r * 0.85, rise: 0.12, t: 0, life, col: [0.35, 0.9, 0.25], dens: 0.55, glow: 0.12, seed: i * 3.1 });
    }
  }
  // a few loose physical pieces of a broken body
  debris(b, n, mat, kind, speed = 3) {
    const R = this.R;
    let liveCount = 0;
    for (let i = 0; i < this.bodies.length; i++) if (this.bodies[i].K.debris && !this.bodies[i].dead) liveCount++;
    if (liveCount + n > 36) {
      let evict = liveCount + n - 36;
      for (let i = 0; i < this.bodies.length && evict > 0; i++) {
        const o = this.bodies[i];
        if (o.K.debris && !o.dead) { o.dead = true; evict--; }
      }
    }
    for (let i = 0; i < n; i++) {
      const s = Math.min(b.h[0], b.h[1], b.h[2]);
      let h;
      if (kind === 'plank') h = [b.h[0] * (0.7 + R() * 0.3), 0.025, 0.07 + R() * 0.04];
      else if (kind === 'shard') h = [0.12 + R() * 0.15, 0.1 + R() * 0.15, 0.012];
      else h = [s * (0.25 + R() * 0.2), s * (0.2 + R() * 0.2), s * (0.25 + R() * 0.2)];
      let px = b.x + (R() - 0.5) * b.h[0], pz = b.z + (R() - 0.5) * b.h[2];
      if (!this.nav.walkableAt(px, pz)) { px = b.x; pz = b.z; }
      const o = new Body('debris', KINDS.debris, [px, b.y + (R() - 0.3) * b.h[1], pz], h, R() * 6.28, b.col);
      o.mat = mat; o.shape = kind === 'shard' ? 9 : kind === 'plank' ? 0 : 8;
      if (mat === 2) o.col = [0.6, 0.85, 0.9];
      o.life = 7 + R() * 4;
      o.hot = speed > 5 ? 1 : 0;
      o.m = 2 + R() * 2;
      const a = R() * 6.28;
      o.impulse([Math.cos(a) * speed * o.m * (0.4 + R() * 0.6), speed * o.m * (0.3 + R() * 0.5), Math.sin(a) * speed * o.m * (0.4 + R() * 0.6)], [(R() - 0.5) * 0.1, 0.05, (R() - 0.5) * 0.1]);
      this.bodies.push(o);
    }
    this._gridDirty = true;
  }

  // ------------------------------------------------------------ simulation
  update(dt, players) {
    let ps;
    if (Array.isArray(players)) ps = players;
    else if (players) { this._singlePlayer[0] = players; ps = this._singlePlayer; }
    else { ps = this._live; ps.length = 0; }
    this.players = ps;
    this.player = ps[0] || null;
    this.time += dt;
    this.shake = Math.max(0, this.shake - dt * 2.5);
    const S = this.sim, R = this.R, d = S.depth || 0;
    // fuses, burning, wrecks
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (b.dead) continue;
      b.flash = Math.max(0, b.flash - dt * 6);
      b.pinned = Math.max(0, b.pinned - dt);
      if (b.fuse !== undefined) {
        b.fuse -= dt;
        b.emit = (b.K.emit || 1) * (Math.sin(this.time * (b.fuse < 0.4 ? 60 : 30)) > 0 ? 7 : 0.5);
        if (R() < dt * 14) this.sparks([b.x, b.y + b.h[1], b.z], 3, 2.5, [1, 0.8, 0.3], 8);
        if (b.fuse <= 0) this.explode(b);
        continue;
      }
      if (b.burning > 0) {
        b.burning -= dt;
        b.tick = (b.tick || 0) - dt;
        if (b.tick <= 0) {
          b.tick = 0.5;
          this.hit(b, 3, null, null, 'burn');
          // spread to flammable neighbors
          for (let j = 0; j < this.bodies.length; j++) {
            const o = this.bodies[j];
            if (o === b || o.dead || !o.K.flammable || o.burning > 0) continue;
            if (Math.hypot(o.x - b.x, o.z - b.z) < b.bound + o.bound + 0.3 && R() < 0.2) o.burning = 5 + R() * 3;
          }
        }
      }
      if (b.wreck > 0) {
        b.wreck -= dt;
        b.emit = b.K.emit * (R() < 0.3 ? 0.8 : 0.1);
        if (R() < dt * 5) { this.sparks([b.x + (R() - 0.5) * b.h[0], b.y + b.h[1], b.z], 5, 4, [0.6, 0.9, 1], 9); this.light(b.x, b.y + b.h[1], b.z, 5, [0.5, 0.8, 1], 1.5, 0.12); }
        b.zap = (b.zap || 0) - dt;
        if (b.zap <= 0) {
          b.zap = 0.5;
          for (const e of S.enemies) if (!e.dying && Math.hypot(e.x - b.x, e.z - b.z) < 1.8 + e.r) S.damage(e, 5 + d, false, 0, 0, 0);
          for (const p of ps) if (Math.hypot(p.x - b.x, p.z - b.z) < 1.6) S.hurtPlayer(4 + d, p);
        }
        if (b.wreck <= 0) b.emit = 0;
      }
      if (b.K.debris) {
        b.life -= dt;
        if (b.hot) b.hot = Math.max(0, b.hot - dt * 0.4);
        if (b.life <= 0) b.dead = true;
      }
    }
    // floor fires: burn whoever stands in them, ignite what's near
    let w = 0;
    for (let i = 0; i < this.fires.length; i++) {
      const f = this.fires[i];
      f.t += dt; f.tick -= dt;
      if (f.tick <= 0) {
        f.tick = 0.45;
        for (const e of S.enemies) if (!e.dying && Math.hypot(e.x - f.x, e.z - f.z) < f.r + e.r) S.damage(e, 4 + d, false, 0, 0, 0);
        for (const p of ps) if (Math.hypot(p.x - f.x, p.z - f.z) < f.r + 0.3) S.hurtPlayer(3 + d * 0.6, p);
        for (const b of this.bodies) if (!b.dead && Math.hypot(b.x - f.x, b.z - f.z) < f.r + b.bound) this.hit(b, 2, null, null, 'fire');
      }
      if (f.t < f.life) this.fires[w++] = f;
    }
    this.fires.length = w;
    // toxic gas
    w = 0;
    for (let i = 0; i < this.clouds.length; i++) {
      const c = this.clouds[i];
      c.t += dt; c.tick -= dt;
      if (c.tick <= 0) {
        c.tick = 0.5;
        for (const e of S.enemies) if (!e.dying && Math.hypot(e.x - c.x, e.z - c.z) < c.r) S.damage(e, 3 + d, false, 0, 0, 0);
        for (const p of ps) if (Math.hypot(p.x - c.x, p.z - c.z) < c.r) S.hurtPlayer(3 + d * 0.5, p);
      }
      if (c.t < c.life) this.clouds[w++] = c;
    }
    this.clouds.length = w;
    w = 0;
    for (let i = 0; i < this.fx.length; i++) {
      const f = this.fx[i];
      f.t += dt;
      if (f.t < f.life) this.fx[w++] = f;
    }
    this.fx.length = w;

    // rigid bodies
    const n = Math.min(4, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let s = 0; s < n; s++) if (!this.step(h)) break;
    w = 0;
    for (let i = 0; i < this.bodies.length; i++) {
      if (!this.bodies[i].dead) this.bodies[w++] = this.bodies[i];
    }
    if (w !== this.bodies.length) {
      this.bodies.length = w;
      this._gridDirty = true;
    }
  }
  step(h) {
    const fy = this.fy;
    const bodies = this.bodies;
    const awake = this._awake;
    awake.length = 0;
    const tick = ++this._stepTick;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b.dead && !b.asleep) {
        b._awakeTick = tick;
        awake.push(b);
      }
    }
    if (awake.length === 0) return false;
    for (let ai = 0; ai < awake.length; ai++) {
      const b = awake[ai];
      b.vy -= G * h;
      const ox = b.x, oz = b.z;
      b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
      // orientation: q += 0.5 * (w, 0) * q * h
      const bw = b.w, wx = bw[0], wy = bw[1], wz = bw[2], q = b.q;
      const hh = 0.5 * h;
      const q0 = q[0], q1 = q[1], q2 = q[2], q3 = q[3];
      q[0] = q0 + hh * (wx * q3 + wy * q2 - wz * q1);
      q[1] = q1 + hh * (wy * q3 + wz * q0 - wx * q2);
      q[2] = q2 + hh * (wz * q3 + wx * q1 - wy * q0);
      q[3] = q3 + hh * (-wx * q0 - wy * q1 - wz * q2);
      qnorm(q);
      // floor contacts: sequential impulses over the contact points (scalar, zero-alloc)
      let pen = 0, touching = false;
      const nPts = b.pts.length, wpts = b._wpts, invM = 1 / b.m, invN = 1 / nPts;
      for (let p = 0; p < nPts; p++) {
        const lp = b.pts[p];
        qrotInto(q, lp[0], lp[1], lp[2], _v0);
        const po = p * 3;
        wpts[po] = _v0[0]; wpts[po + 1] = _v0[1]; wpts[po + 2] = _v0[2];
      }
      for (let it = 0; it < 3; it++) {
        const itMult = it === 0 ? 2 : 1;
        for (let p = 0; p < nPts; p++) {
          const po = p * 3;
          const rx = wpts[po], ry = wpts[po + 1], rz = wpts[po + 2];
          const py = b.y + ry;
          if (py > fy + 0.002) continue;
          touching = true;
          if (it === 0 && fy - py > pen) pen = fy - py;
          const vpx = b.vx + bw[1] * rz - bw[2] * ry;
          const vpy = b.vy + bw[2] * rx - bw[0] * rz;
          const vpz = b.vz + bw[0] * ry - bw[1] * rx;
          if (vpy >= 0) continue;
          // rn = cross(r, [0, 1, 0]) = [-rz, 0, rx]
          const iwRn = b.iwInto(-rz, 0, rx, _v1);
          const k = invM + (iwRn[2] * rx - iwRn[0] * rz);
          const rest = vpy < -2.5 ? 0.25 : 0;
          const j = (-(1 + rest) * vpy) / k * invN * itMult;
          // hard landings hurt fragile things
          if (it === 0 && vpy < -3.2 && b.K.fragile && !b.dead) b.hitQueue = Math.max(b.hitQueue || 0, (-vpy - 3.2) * 4 * b.K.fragile);
          // friction
          const vtl = Math.hypot(vpx, vpz);
          let Jx = 0, Jy = j, Jz = 0;
          if (vtl > 1e-4) {
            const tx = vpx / vtl, tz = vpz / vtl;
            // cross(r, [tx, 0, tz]) = [ry * tz, rz * tx - rx * tz, -ry * tx]
            const iwRt = b.iwInto(ry * tz, rz * tx - rx * tz, -ry * tx, _v1);
            const kt = invM + (iwRt[1] * rz - iwRt[2] * ry) * tx + (iwRt[0] * ry - iwRt[1] * rx) * tz;
            const jt = Math.min(vtl / kt * invN, 0.85 * j);
            Jx = -tx * jt; Jz = -tz * jt;
          }
          b.vx += Jx * invM; b.vy += Jy * invM; b.vz += Jz * invM;
          const dw = b.iwInto(ry * Jz - rz * Jy, rz * Jx - rx * Jz, rx * Jy - ry * Jx, _v1);
          bw[0] += dw[0]; bw[1] += dw[1]; bw[2] += dw[2];
        }
      }
      if (pen > 0) b.y += pen * 0.8;
      // fell through (shouldn't): put it back on the floor
      if (b.y < fy - 1) { b.y = fy + b.h[1]; b.vy = 0; }
      // damping: air, and rolling resistance while on the floor
      const lin = Math.exp(-h * (touching ? 2.5 : 0.05)), ang = Math.exp(-h * (touching ? 4 : 0.3));
      b.vx *= lin; b.vz *= lin; bw[0] *= ang; bw[1] *= ang; bw[2] *= ang;
      // walls: the footprint must stay on walkable ground
      const e = b.ext();
      if (!this.fits(e, b.x, b.z)) {
        if (this.fits(e, ox, b.z)) { b.x = ox; b.vx *= -0.3; }
        else if (this.fits(e, b.x, oz)) { b.z = oz; b.vz *= -0.3; }
        else if (this.fits(e, ox, oz)) { b.x = ox; b.z = oz; b.vx *= -0.3; b.vz *= -0.3; }
        else if (b.hasGood) { b.x = b.goodX; b.z = b.goodZ; b.vx = 0; b.vz = 0; }
        b.pinned = 0.25;
        bw[1] *= 0.5;
      }
      if (this.fits(e, b.x, b.z)) { b.hasGood = true; b.goodX = b.x; b.goodZ = b.z; }
      if (b.hitQueue) { const v = b.hitQueue; b.hitQueue = 0; this.hit(b, v, null, null, 'impact'); }
      // sleep (caches resting _ext on sleep)
      const en = b.vx * b.vx + b.vz * b.vz + (touching || b.supported ? 0 : b.vy * b.vy) + (bw[0] * bw[0] + bw[1] * bw[1] + bw[2] * bw[2]) * 0.3;
      if (en < 0.03 && (touching || b.supported)) {
        b.still += h;
        if (b.still > 0.5 && !b.burning && b.fuse === undefined) {
          b.asleep = true; b._extDirty = false;
          b.vx = b.vy = b.vz = 0; bw[0] = bw[1] = bw[2] = 0;
        }
      } else b.still = 0;
      b.supported = false;
    }
    // body vs body: spatial-grid AABB separation for awake bodies only (debris only collides with floor/walls)
    this.rebuildGrid();
    const head = this._gridHead, next = this._gridNext;
    for (let ai = 0; ai < awake.length; ai++) {
      const a = awake[ai];
      if (a.dead || a.K.debris) continue;
      const ea = a.ext();
      const acx = a._gcx, acz = a._gcz;
      const stamp = ++this._visitStamp;
      for (let dcz = -1; dcz <= 1; dcz++) {
        const ncz = acz + dcz;
        for (let dcx = -1; dcx <= 1; dcx++) {
          const ncx = acx + dcx;
          const bucket = ((ncx * 73856093) ^ (ncz * 19349663)) & PHYS_MASK;
          for (let bi = head[bucket]; bi !== -1; bi = next[bi]) {
            const b = bodies[bi];
            if (b === a || b.dead || b.K.debris || b._visit === stamp) continue;
            b._visit = stamp;
            if (b._awakeTick === tick && b._idx <= a._idx) continue;
            if (a.asleep && b.asleep) continue;
            const eb = b.ext();
            const ox = ea[0] + eb[0] - Math.abs(a.x - b.x), oy = ea[1] + eb[1] - Math.abs(a.y - b.y), oz = ea[2] + eb[2] - Math.abs(a.z - b.z);
            if (ox <= -0.03 || oy <= -0.03 || oz <= -0.03) continue;
            // a moving body wakes what it touches, and whatever rests on it (so a stacked crate
            // falls when the one below goes); a sleeper otherwise stays put like a wall
            const mover = a.asleep ? b : a, other = a.asleep ? a : b;
            if (other.asleep) {
              const sp = Math.hypot(mover.vx, mover.vy, mover.vz);
              if (sp > 0.4 || other.y > mover.y + 0.05) other.wake();
            }
            if (ox <= 0 || oy <= 0 || oz <= 0) continue;
            const ia = a.asleep ? 0 : 1 / a.m, ib = b.asleep ? 0 : 1 / b.m, sum = ia + ib;
            if (sum <= 0) continue;
            let axis = 0, ov = ox;
            if (oy < ov) { axis = 1; ov = oy; }
            if (oz < ov) { axis = 2; ov = oz; }
            const P = AX_P[axis], V = AX_V[axis];
            const sgn = a[P] < b[P] ? -1 : 1; // direction a moves
            a[P] += sgn * ov * (ia / sum) * 0.8; b[P] -= sgn * ov * (ib / sum) * 0.8;
            if (axis !== 1) this._gridDirty = true;
            const rel = (a[V] - b[V]) * sgn; // > 0: separating
            if (rel < 0) {
              const j = -rel / sum * 1.1;
              a[V] += sgn * j * ia; b[V] -= sgn * j * ib;
            }
            if (axis === 1) {
              // resting one on the other: friction drags the top one along
              const top = sgn > 0 ? a : b, bot = sgn > 0 ? b : a;
              top.supported = true;
              const k2 = Math.min(1, h * 8);
              top.vx += (bot.vx - top.vx) * k2; top.vz += (bot.vz - top.vz) * k2;
            }
          }
        }
      }
    }
    return true;
  }

  // ------------------------------------------------------------ render packing (zero-allocation)
  packLights(light, near) {
    const fy = this.fy, T = this.time;
    const bodies = this.bodies;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (b.dead || !near(b.x, b.z, 36)) continue;
      const L = b.K.light;
      if (L && b.emit > 0.05) {
        const col = L[0] || b.col;
        const k = b.wreck > 0 ? (Math.random() < 0.4 ? 1 : 0.1) : 1;
        light(b.x, b.y + b.h[1] + 0.2, b.z, L[1], col, L[2] * k * (b.emit / (b.K.emit || 1)));
      }
      if (b.fuse !== undefined) light(b.x, b.y + b.h[1], b.z, 5, COL_FUSE, Math.sin(T * 30) > 0 ? 0.8 : 0.1);
      if (b.burning > 0) light(b.x, b.y + b.h[1] + 0.5, b.z, 7, COL_FIRE_L, 0.7 + 0.25 * Math.sin(T * 17 + b.phase));
    }
    const fires = this.fires;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      const k = Math.min(1, f.t * 4) * Math.min(1, (f.life - f.t) * 1.5);
      light(f.x, fy + 0.8, f.z, 8, COL_FIRE_L, (0.9 + 0.3 * Math.sin(T * 13 + f.seed)) * k);
    }
    const clouds = this.clouds;
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      light(c.x, fy + 0.8, c.z, c.r + 3, COL_GAS, 0.18 * Math.min(1, (c.life - c.t) * 0.5));
    }
    const fx = this.fx;
    for (let i = 0; i < fx.length; i++) {
      const f = fx[i];
      const k = f.t / f.life;
      if (f.kind === 'light') light(f.x, f.y, f.z, f.radius, f.col, f.inten * (1 - k) * (1 - k));
      else if (f.kind === 'fireball') light(f.x, f.y + 0.5, f.z, 14, COL_FIREBALL_L, 4 * (1 - k));
      else if (f.kind === 'sparks' && k < 0.5) light(f.x, f.y, f.z, 4, f.col, 0.5 * (1 - k * 2));
    }
  }

  // put(x, y, z, type, yaw, phase, scale, flash, col, emit, aux0, aux1, br, by, e0, e1, e2, e3, f0, f1, f2, f3)
  packActors(put, near, players, nearBodies) {
    const fy = this.fy, T = this.time;
    const fx = this.fx;
    // effects (they live briefly and matter most), then bodies nearest first
    for (let i = 0; i < fx.length; i++) {
      const f = fx[i];
      if (!near(f.x, f.z, 34)) continue;
      const k = f.t / f.life;
      if (f.kind === 'fireball') {
        const r = f.r * (0.35 + 0.65 * Math.sqrt(Math.min(1, k * 2.2))) * (1 - 0.3 * k);
        _tmpCol[0] = 1; _tmpCol[1] = 0.35 - 0.2 * k; _tmpCol[2] = 0.08;
        put(f.x, f.y + r * 0.3 * k, f.z, 11, 0, k, 1, 0, _tmpCol, 4 * (1 - k) * (1 - k) + 0.2, r, 0, r * 1.25, 0);
      } else if (f.kind === 'ring') {
        const r = 0.5 + 5 * Math.sqrt(k);
        put(f.x, fy, f.z, 5, 0, 0, 1, 0, COL_FIRE_L, 6 * (1 - k), r, 1, r + 0.3, 0.2);
      } else if (f.kind === 'sparks') {
        const reach = Math.min(f.speed * f.t, burstReach(f.speed, f.y - fy)) + 0.25;
        put(f.x, f.y, f.z, 12, f.seed, f.t, 1, 0, f.col, f.emit * (1 - k), f.n, f.speed, reach, 0, f.y - fy, 0.016, 0, 0);
      } else if (f.kind === 'bits') {
        const reach = Math.min(f.speed * f.t, burstReach(f.speed, f.y - fy)) + f.size * 2 + 0.2;
        const fade = Math.min(1, (f.life - f.t) * 2.5);
        put(f.x, f.y, f.z, 13, f.seed, f.t, 1, 0, f.col, f.emit * Math.max(0, 1 - f.t * 0.7), f.n, f.speed, reach, 0, f.y - fy, f.size * fade, f.mat, 0);
      }
    }
    const fires = this.fires;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (!near(f.x, f.z, 34)) continue;
      const k = Math.min(1, f.t * 4) * Math.min(1, (f.life - f.t) * 1.2);
      const sc = f.r * (0.9 + 0.15 * Math.sin(T * 9 + f.seed)) * k;
      put(f.x, fy, f.z, 9, 0, f.seed, sc, 0, COL_FLAME, 2.6, 0, 0, 0.9 * sc + 0.1, 0.5 * sc);
      put(f.x + 0.3 * f.r, fy, f.z - 0.2 * f.r, 9, 0, f.seed + 2, sc * 0.6, 0, COL_FLAME, 2.6, 0, 0, 0.9 * sc * 0.6 + 0.1, 0.3 * sc);
    }
    const bs = nearBodies || this._nearBodies;
    bs.length = 0;
    const bodies = this.bodies;
    const isArr = Array.isArray(players);
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (b.dead || !near(b.x, b.z, 34)) continue;
      if (isArr) {
        let m = 1e18;
        for (let j = 0; j < players.length; j++) {
          const p = players[j];
          const dx = b.x - p.x, dz = b.z - p.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < m) m = d2;
        }
        b._d2 = m;
      } else {
        const dx = b.x - players.x, dz = b.z - players.z;
        b._d2 = dx * dx + dz * dz;
      }
      bs.push(b);
    }
    if (bs.length > 1) bs.sort(cmpD2);
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.burning > 0) put(b.x, b.y + b.ext()[1] - 0.15, b.z, 9, 0, b.phase, 0.9, 0, COL_FLAME, 2.6, 0, 0, 0.95, 0.45);
      let shrink = 1;
      if (b.K.debris && b.life < 1) shrink = Math.max(0.05, b.life);
      const emit = b.K.debris ? (b.hot || 0) * 3 : b.emit;
      let col = b.col;
      if (b.K.debris && b.hot) {
        _tmpCol[0] = Math.min(1, col[0] + b.hot);
        _tmpCol[1] = col[1] * (1 - b.hot * 0.5) + b.hot * 0.3;
        _tmpCol[2] = col[2];
        col = _tmpCol;
      }
      const q = b.q, bh = b.h;
      put(b.x, b.y, b.z, 8, 0, b.phase, 1, b.flash, col, emit, b.shape, b.dmg, b.bound * shrink, 0,
        q[0], q[1], q[2], q[3], bh[0] * shrink, bh[1] * shrink, bh[2] * shrink, b.mat);
    }
    // smoke last: if the budget runs out it's the first thing to go
    for (let i = 0; i < fx.length; i++) {
      const f = fx[i];
      if (f.kind !== 'smoke' || !near(f.x, f.z, 34)) continue;
      const k = f.t / f.life;
      const r = f.r0 + (f.r1 - f.r0) * Math.sqrt(k);
      const env = Math.min(1, f.t * 3) * (1 - k) * (1 - k);
      put(f.x, f.y + f.rise * f.t, f.z, 10, 0, f.seed, 1, 0, f.col, f.dens * env, 0, 0, r, 0, f.glow * env, 0, 0, 0);
    }
  }

  pack(put, light, near, player) {
    this.packLights(light, near);
    this.packActors(put, near, player, this._nearBodies);
  }
}
void MAT_COLOR; void qrot;
