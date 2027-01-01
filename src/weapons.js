// Cyberpunk city-destruction weapons simulation.
// Drives WebGPU SDF actors (beams, warheads, shockwaves, fireballs, tumbling
// 3D rubble, flames, spark/debris bursts, lit volumetric smoke), dynamic point
// lights, 3D SDF blast craters, camera shake, and optional Web Audio SFX.
import {
  MAX_ACTORS, ACTOR_FLOATS,
  MAX_DLIGHTS, DLIGHT_FLOATS,
  MAX_CRATERS, MAX_RIG_PRIMS,
} from './renderer.js';
import { PRIM, EMISSIVE } from './grammar.js';
import { f32ToF16Bits } from './accel.js';
import {
  primWorldAABB, primVolume, primCenter, isStructuralPrim, clonePrim, selectChunkPrims,
} from './fracture.js';

const TWO_PI = Math.PI * 2;
const MAX_SDF_CHUNKS = 32;
const LIGHT_SINGULARITY = [0.68, 0.28, 1.0];
const LIGHT_NUKE_CAP = [1.0, 0.56, 0.14];
const LIGHT_NUKE_STEM = [1.0, 0.36, 0.08];

// In-place Shell sort of light indices by descending score (zero allocation)
function sortLightIdxDesc(idx, score, n) {
  let gap = 1;
  while (gap < n) gap = gap * 3 + 1;
  for (gap = (gap - 1) / 3; gap >= 1; gap = (gap - 1) / 3) {
    for (let i = gap; i < n; i++) {
      const k = idx[i], s = score[k];
      let j = i;
      while (j >= gap && score[idx[j - gap]] < s) {
        idx[j] = idx[j - gap];
        j -= gap;
      }
      idx[j] = k;
    }
  }
}

function primBoundR(p) {
  if (p.type === PRIM.seg) {
    return 0.5 * Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]) + (p.r || 0.08);
  }
  const h = p.h;
  switch (p.type) {
    case PRIM.cylY: return Math.hypot(Math.min(h[0], h[2]), h[1]);
    case PRIM.cylX: return Math.hypot(Math.min(h[1], h[2]), h[0]);
    case PRIM.cylZ: return Math.hypot(Math.min(h[0], h[1]), h[2]);
    case PRIM.sphere: return Math.min(h[0], h[1], h[2]);
    default: return Math.hypot(h[0], h[1], h[2]);
  }
}

function shiftPrimLocal(p, com) {
  const np = clonePrim(p);
  if (np.type === PRIM.seg) {
    np.a[0] -= com[0]; np.a[1] -= com[1]; np.a[2] -= com[2];
    np.b[0] -= com[0]; np.b[1] -= com[1]; np.b[2] -= com[2];
  } else {
    np.c[0] -= com[0]; np.c[1] -= com[1]; np.c[2] -= com[2];
  }
  return np;
}

function buildSdfChunkGeometry(localPrims) {
  let boundR = 1.5;
  let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
  const solids = [];
  for (let i = 0; i < localPrims.length; i++) {
    const p = localPrims[i];
    if (p.op === 1) continue;
    const bb = primWorldAABB(p);
    if (bb[0] < minX) minX = bb[0];
    if (bb[1] < minY) minY = bb[1];
    if (bb[2] < minZ) minZ = bb[2];
    if (bb[3] > maxX) maxX = bb[3];
    if (bb[4] > maxY) maxY = bb[4];
    if (bb[5] > maxZ) maxZ = bb[5];
    const pc = primCenter(p);
    const pr = Math.hypot(pc[0], pc[1], pc[2]) + primBoundR(p);
    if (pr > boundR) boundR = pr;
    solids.push(p);
  }
  if (minX > maxX) { minX = minY = minZ = -1; maxX = maxY = maxZ = 1; }
  const halfExt = [
    Math.max(0.5, 0.5 * (maxX - minX)),
    Math.max(0.5, 0.5 * (maxY - minY)),
    Math.max(0.5, 0.5 * (maxZ - minZ)),
  ];
  solids.sort((a, b) => primVolume(b) - primVolume(a));
  const corners = [];
  const lim = Math.min(solids.length, 6);
  for (let i = 0; i < lim; i++) {
    const p = solids[i];
    if (p.type === PRIM.seg) {
      corners.push([p.a[0], p.a[1], p.a[2]], [p.b[0], p.b[1], p.b[2]]);
      continue;
    }
    const yaw = p.yaw || 0;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const [hx, hy, hz] = p.h;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const lx = sx * hx, ly = sy * hy, lz = sz * hz;
          corners.push([
            p.c[0] + lx * c + lz * s,
            p.c[1] + ly,
            p.c[2] - lx * s + lz * c,
          ]);
        }
      }
    }
  }
  if (!corners.length) {
    corners.push(
      [-halfExt[0], -halfExt[1], -halfExt[2]],
      [halfExt[0], halfExt[1], halfExt[2]],
    );
  }
  return { corners, boundR, halfExt };
}

export const WEAPONS = [
  {
    id: 'orbital',
    name: 'ion cannon',
    key: 'Z',
    hold: true,
    radius: 7.5,
    color: [0.15, 0.92, 1.0],
    hint: 'hold & drag to sweep an orbital plasma beam through skyscrapers',
  },
  {
    id: 'railgun',
    name: 'hyper-railgun',
    key: 'X',
    hold: false,
    radius: 5.5,
    color: [1.0, 0.25, 0.72],
    hint: 'click to punch a hypersonic plasma tunnel clean through buildings',
  },
  {
    id: 'missiles',
    name: 'micro-missiles',
    key: 'C',
    hold: false,
    radius: 7.0,
    color: [1.0, 0.56, 0.14],
    hint: 'click to launch a 6-warhead homing salvo with fire & debris',
  },
  {
    id: 'singularity',
    name: 'singularity',
    key: 'V',
    hold: false,
    radius: 14.5,
    color: [0.68, 0.22, 1.0],
    hint: 'click to deploy a gravity well that rips buildings apart then implodes',
  },
  {
    id: 'thermite',
    name: 'thermite',
    key: 'B',
    hold: false,
    radius: 6.0,
    color: [1.0, 0.42, 0.08],
    hint: 'click to splash burning thermite that melts downward through floors',
  },
  {
    id: 'nuke',
    name: 'tactical nuke',
    key: 'M',
    hold: false,
    radius: 26.0,
    color: [1.0, 0.85, 0.25],
    hint: 'click to drop a thermonuclear warhead — vaporizes a city block with a rising mushroom cloud',
  },
];

export const WEAPON_IDS = WEAPONS.map((w) => w.id);

// ------------------------------------------------------------------ hybrid Stable Audio 3 + procedural Web Audio SFX
const CITY_SFX_FILES = [
  'city_ion', 'railslug', 'missiles', 'city_singularity',
  'city_thermite', 'city_nuke', 'city_collapse', 'frag', 'prop_break',
];

function createAudio() {
  let ctx = null;
  let bus = null;
  let revBus = null;
  let noiseBuf = null;
  const cache = new Map();
  const loading = new Set();
  const lastAt = new Map();
  let preloaded = false;

  function loadClip(id) {
    if (!ctx || cache.has(id) || loading.has(id) || typeof fetch === 'undefined') return;
    loading.add(id);
    fetch(`assets/sfx/${id}.wav`)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((ab) => (ab && ctx ? ctx.decodeAudioData(ab) : null))
      .then((buf) => { if (buf) cache.set(id, buf); })
      .catch(() => { /* procedural fallback */ })
      .finally(() => { loading.delete(id); });
  }

  function ensure() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    try {
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 14;
      comp.ratio.value = 8;
      comp.attack.value = 0.002;
      comp.release.value = 0.12;

      const drive = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i * 2) / 255 - 1;
        curve[i] = Math.tanh(x * 2.0) / Math.tanh(2.0);
      }
      drive.curve = curve;
      drive.oversample = '2x';
      bus = ctx.createGain();
      bus.gain.value = 0.85;
      bus.connect(drive);
      drive.connect(comp);
      comp.connect(ctx.destination);

      // Wide skyscraper canyon slapback reverb
      if (ctx.createConvolver) {
        const irLen = Math.floor(ctx.sampleRate * 1.35);
        const ir = ctx.createBuffer(2, irLen, ctx.sampleRate);
        for (let ch = 0; ch < 2; ch++) {
          const d = ir.getChannelData(ch);
          let lp = 0;
          for (let i = 0; i < irLen; i++) {
            const t = i / ctx.sampleRate;
            lp += ((Math.random() * 2 - 1) - lp) * 0.22;
            d[i] = lp * Math.exp(-t * 2.8) * 0.6;
          }
          for (const [sec, amp] of [[0.075, 0.36], [0.165, 0.24], [0.28, 0.14]]) {
            const idx = Math.floor((sec + ch * 0.005) * ctx.sampleRate);
            if (idx > 0 && idx < irLen) d[idx] += (ch ? -amp : amp) * 0.5;
          }
        }
        const conv = ctx.createConvolver();
        conv.buffer = ir;
        revBus = ctx.createGain();
        revBus.gain.value = 0.45;
        revBus.connect(conv);
        conv.connect(comp);
      }

      const len = Math.floor(ctx.sampleRate * 1.5);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;

      if (!preloaded) {
        preloaded = true;
        for (const id of CITY_SFX_FILES) loadClip(id);
      }
      return ctx;
    } catch (_) {
      return null;
    }
  }

  function sample(id, vol = 0.85, rev = 0.35, rate = 1.0, minMs = 80) {
    const c = ensure();
    if (!c || !bus) return false;
    const now = performance.now();
    if (now - (lastAt.get(id) || 0) < minMs) return true;
    const buf = cache.get(id);
    if (!buf) { loadClip(id); return false; }
    lastAt.set(id, now);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.7, Math.min(1.35, rate * (0.95 + Math.random() * 0.10)));
    const g = c.createGain();
    g.gain.value = Math.max(0.05, Math.min(1.2, vol));
    src.connect(g);
    g.connect(bus);
    if (revBus && rev > 0.01) {
      const rg = c.createGain();
      rg.gain.value = vol * rev;
      src.connect(rg);
      rg.connect(revBus);
    }
    src.start(c.currentTime);
    return true;
  }

  function boom(vol = 0.28, dur = 0.7, freq = 140) {
    const c = ensure();
    if (!c || !noiseBuf || !bus) return;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = noiseBuf;
    const flt = c.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(freq * 4, t);
    flt.frequency.exponentialRampToValueAtTime(36, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(flt).connect(g).connect(bus);
    if (revBus) g.connect(revBus);
    src.start(t); src.stop(t + dur + 0.05);

    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(24, t + dur * 0.85);
    const og = c.createGain();
    og.gain.setValueAtTime(vol * 0.85, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.85);
    osc.connect(og).connect(bus);
    osc.start(t); osc.stop(t + dur);
  }
  function zap(f0 = 920, f1 = 110, dur = 0.42, vol = 0.2) {
    const c = ensure();
    if (!c || !bus) return;
    const t = c.currentTime;
    const osc = c.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const flt = c.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(f0 * 1.2, t);
    flt.Q.value = 2.0;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(flt).connect(g).connect(bus);
    osc.start(t); osc.stop(t + dur + 0.04);
  }
  function whoosh(vol = 0.12, dur = 0.32) {
    const c = ensure();
    if (!c || !noiseBuf || !bus) return;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = noiseBuf;
    const flt = c.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(350, t);
    flt.frequency.exponentialRampToValueAtTime(1900, t + dur * 0.5);
    flt.frequency.exponentialRampToValueAtTime(420, t + dur);
    flt.Q.value = 3.0;
    const g = c.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(flt).connect(g).connect(bus);
    src.start(t); src.stop(t + dur + 0.04);
  }
  return { sample, boom, zap, whoosh };
}

// ------------------------------------------------------------------ math helpers
function rand(a, b) { return a + Math.random() * (b - a); }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function norm3(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
function integrateQuat(q, wx, wy, wz, dt) {
  const [x, y, z, w] = q;
  const hx = 0.5 * dt * (wx * w + wy * z - wz * y);
  const hy = 0.5 * dt * (wy * w + wz * x - wx * z);
  const hz = 0.5 * dt * (wz * w + wx * y - wy * x);
  const hw = 0.5 * dt * (-wx * x - wy * y - wz * z);
  const nx = x + hx, ny = y + hy, nz = z + hz, nw = w + hw;
  const inv = 1 / (Math.hypot(nx, ny, nz, nw) || 1);
  q[0] = nx * inv; q[1] = ny * inv; q[2] = nz * inv; q[3] = nw * inv;
}
function qrotVec(q, v) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}
function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

const NEON_RGB = [
  [1.0, 0.16, 0.43],
  [0.02, 0.85, 0.91],
  [1.0, 0.62, 0.0],
  [0.7, 0.0, 1.0],
  [0.22, 1.0, 0.08],
  [1.0, 0.0, 0.78],
  [0.0, 1.0, 0.64],
  [1.0, 0.95, 0.0],
];
const STYLE_ID = { concrete: 0, glass: 1, industrial: 2, pods: 0, shanty: 2 };

function buildChunkCorners(boxes) {
  const pts = [];
  for (const b of boxes) {
    const [ox, oy, oz] = b.off;
    const [hx, hy, hz] = b.h;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          pts.push([ox + sx * hx, oy + sy * hy, oz + sz * hz]);
        }
      }
    }
  }
  return pts;
}

const RUBBLE_MATS = [
  { mat: 0, col: [0.22, 0.23, 0.27], em: 0.0 },
  { mat: 1, col: [0.34, 0.37, 0.42], em: 0.0 },
  { mat: 2, col: [0.12, 0.25, 0.35], em: 0.0 },
  { mat: 6, col: [0.05, 0.9, 1.0], em: 3.2 },
  { mat: 6, col: [1.0, 0.16, 0.48], em: 3.2 },
  { mat: 6, col: [1.0, 0.62, 0.08], em: 2.8 },
];

export class WeaponSim {
  constructor(opts = {}) {
    this.onCarve = opts.onCarve || null;
    this.onChunkHit = opts.onChunkHit || null;
    this.onBeginStroke = opts.onBeginStroke || null;
    this.onEndStroke = opts.onEndStroke || null;
    this.onBlast = opts.onBlast || null;
    this.power = 1.0;
    this.sound = true;
    this.removeBlocks = true;
    this.gravityCollapse = true;
    this.time = 0;
    this.shake = 0;

    this.beams = [];         // type 14 glowing beam segments
    this.missiles = [];      // type 4 homing/arcing warheads
    this.singularities = []; // type 4 gravity wells with pull-in + detonation
    this.nukes = [];         // active rising mushroom cloud simulations
    this.rings = [];         // type 5 shockwave rings
    this.fireballs = [];     // type 11 boiling explosions
    this.chunks = [];        // compound rigid-body collapsing building sections (type 8, mat 9)
    this.debris = [];        // type 8 rigid-body rubble chunks
    this.fires = [];         // type 9 lingering flames (thermite & blast fires)
    this.bursts = [];        // type 12/13 spark & debris bursts
    this.smoke = [];         // type 10 lit volumetric smoke plumes
    this.flashes = [];       // transient dynamic point lights
    this.craters = [];       // 3D SDF blast craters: { x, y, z, r, t }
    this.craterDirty = false;

    this._beamCarveT = 0;
    this._beamSfxT = 0;
    this._lastBeamPos = null;
    this._audio = createAudio();

    this.actorBuf = new Float32Array(MAX_ACTORS * ACTOR_FLOATS);
    this.lightBuf = new Float32Array(MAX_DLIGHTS * DLIGHT_FLOATS);
    this.craterBuf = new Float32Array(MAX_CRATERS * DLIGHT_FLOATS);
    this.rigHdrBuf = new Float32Array(68 * 8);
    this.rigPrimBuf = new Float32Array(MAX_RIG_PRIMS * 16);
    this.rigPrimU32 = new Uint32Array(this.rigPrimBuf.buffer);
    this.rigPrimCount = 0;
    this.rigDirty = false;

    // Reusable scratch buffers & bound callbacks for zero-allocation pack()
    this._lightCap = 256;
    this._lightTmp = new Float32Array(256 * DLIGHT_FLOATS);
    this._lightScore = new Float32Array(256);
    this._lightIdx = new Int32Array(256);
    this._packNA = 0;
    this._packMaxNonSmoke = MAX_ACTORS;
    this._packNL = 0;
    this._packCamX = 0;
    this._packCamY = 0;
    this._packCamZ = 0;
    this._canPushFn = () => this._packNA < this._packMaxNonSmoke;
    this._pushActorFn = (
      ax, ay, az, ty,
      b0, b1, b2, b3,
      cr, cg, cb, em,
      d0, d1, br, by,
      e0, e1, e2, e3,
      f0, f1, f2, f3,
    ) => {
      const na = this._packNA;
      if (na >= MAX_ACTORS) return;
      const ab = this.actorBuf, o = na * ACTOR_FLOATS;
      ab[o] = ax; ab[o + 1] = ay; ab[o + 2] = az; ab[o + 3] = ty;
      ab[o + 4] = b0; ab[o + 5] = b1; ab[o + 6] = b2; ab[o + 7] = b3;
      ab[o + 8] = cr; ab[o + 9] = cg; ab[o + 10] = cb; ab[o + 11] = em;
      ab[o + 12] = d0; ab[o + 13] = d1; ab[o + 14] = br; ab[o + 15] = by;
      ab[o + 16] = e0; ab[o + 17] = e1; ab[o + 18] = e2; ab[o + 19] = e3;
      ab[o + 20] = f0; ab[o + 21] = f1; ab[o + 22] = f2; ab[o + 23] = f3;
      this._packNA = na + 1;
    };
    this._pushLightFn = (x, y, z, r, col, intensity) => {
      if (intensity <= 0.02 || r <= 0.5) return;
      const i = this._packNL;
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
      tmp[o] = x; tmp[o + 1] = y; tmp[o + 2] = z; tmp[o + 3] = r;
      tmp[o + 4] = col[0]; tmp[o + 5] = col[1]; tmp[o + 6] = col[2]; tmp[o + 7] = intensity;
      const dx = x - this._packCamX, dy = y - this._packCamY, dz = z - this._packCamZ;
      this._lightScore[i] = (intensity * r * r) / (dx * dx + dy * dy + dz * dz + 120);
      this._lightIdx[i] = i;
      this._packNL = i + 1;
    };
  }

  clear() {
    this.beams.length = 0;
    this.missiles.length = 0;
    this.singularities.length = 0;
    this.nukes.length = 0;
    this.rings.length = 0;
    this.fireballs.length = 0;
    if (this.chunks.length) this.rigDirty = true;
    this.chunks.length = 0;
    this.debris.length = 0;
    this.fires.length = 0;
    this.bursts.length = 0;
    this.smoke.length = 0;
    this.flashes.length = 0;
    if (this.craters.length) {
      this.craters.length = 0;
      this.craterDirty = true;
    }
    this.shake = 0;
    this._lastBeamPos = null;
  }

  clearChunksForStroke(strokeId) {
    if (strokeId == null) {
      if (this.chunks.length) this.rigDirty = true;
      this.chunks.length = 0;
      return;
    }
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      if (this.chunks[i].strokeId === strokeId) {
        if (this.chunks[i].isLiveSdf) this.rigDirty = true;
        this.chunks.splice(i, 1);
      }
    }
  }

  hasActive() {
    return (
      this.beams.length > 0 || this.missiles.length > 0 || this.singularities.length > 0 ||
      this.nukes.length > 0 || this.rings.length > 0 || this.fireballs.length > 0 ||
      this.chunks.length > 0 || this.debris.length > 0 || this.fires.length > 0 ||
      this.bursts.length > 0 || this.smoke.length > 0 || this.flashes.length > 0 ||
      this.craters.length > 0 || this.shake > 0.01
    );
  }

  addShake(amount) {
    this.shake = Math.min(3.5, Math.max(this.shake, amount));
  }

  shakeOffset() {
    if (this.shake < 0.005) return [0, 0, 0];
    const s = this.shake * this.shake * 0.9;
    const t = this.time * 52;
    return [
      Math.sin(t * 1.13) * s,
      Math.cos(t * 1.47) * s * 0.85,
      Math.sin(t * 0.89 + 2.1) * s * 0.6,
    ];
  }

  groundY(x, z) {
    let y = 0;
    for (const c of this.craters) {
      const dx = x - c.x, dz = z - c.z;
      const r2 = c.r * c.r;
      const d2 = dx * dx + dz * dz;
      if (d2 < r2) {
        const bot = c.y - Math.sqrt(r2 - d2);
        if (bot < y) y = bot;
      }
    }
    return y;
  }

  explodeSecondary(pos, radius, isCar) {
    const [x, y, z] = pos;
    const r = radius;
    if (this.onCarve) this.onCarve([x, y, z], r * 0.7, 'sphere');
    this.addCrater(x, Math.max(0.1, y), z, r * 0.72);
    this.addShake(isCar ? 1.35 : 0.9);
    if (this.sound && !this._audio.sample('frag', isCar ? 0.88 : 0.65, 0.35, isCar ? 0.94 : 1.08, 70)) {
      this._audio.boom(isCar ? 0.3 : 0.22, 0.7, isCar ? 95 : 140);
    }
    this.spawnFireball(x, y + 0.8, z, 1.2, r * 0.95, [1.0, 0.45, 0.1], 6.0, 0.65);
    this.spawnRing(x, Math.max(0.4, y), z, 1.0, r * 2.1, [1.0, 0.62, 0.16], 4.4, 0.55, 1.3);
    this.addFlash(x, y + 2.0, z, 42, [1.0, 0.52, 0.14], 6.0, 0.55);
    this.spawnBurst(x, y + 0.6, z, true, 10, 26, 0.15, [1.0, 0.74, 0.25], 5.8, 1.0);
    this.spawnRubble(x, y + 1.0, z, isCar ? 8 : 5, 22, 0.85);
    this.spawnFire(x, Math.max(0.1, y), z, isCar ? 3.8 : 2.6, rand(5.0, 8.0), false);
    this.spawnSmoke(x, y + 2.0, z, 2.2, 10.5, 0.2, rand(4.5, 7.5), rand(4.5, 7.0), [0.14, 0.12, 0.14], 0.35);
    if (this.onBlast) this.onBlast([x, y, z], r * 1.4, isCar ? 24 : 18, false);
  }

  addCrater(x, y, z, r) {
    // When block removal is active, keep SDF craters tighter so the actual
    // removed voxel blocks stay sharp and jagged with glowing scorched edges.
    const scale = this.removeBlocks ? 0.55 : 1.08;
    const rad = clamp(r * scale, 1.4, 22);
    // merge into an overlapping crater if very close
    for (const c of this.craters) {
      const d = Math.hypot(c.x - x, c.y - y, c.z - z);
      if (d < Math.min(c.r, rad) * 0.62) {
        c.r = Math.min(24, Math.max(c.r, rad) + 0.85);
        c.t = this.time;
        this.craterDirty = true;
        return;
      }
    }
    if (this.craters.length >= MAX_CRATERS) this.craters.shift();
    this.craters.push({ x, y, z, r: rad, t: this.time });
    this.craterDirty = true;
  }

  // Spawn a true live-SDF rigid-body collapsing building section carrying its
  // actual grammar SDF primitives (real facade/glass/metal/neon/sign/roof/spire).
  spawnLiveSdfChunk(piece, blastCenter, blastRadius, strokeId) {
    if (!piece || !piece.prims || !piece.prims.length) return;
    const maxChunks = 24;
    while (this.chunks.length >= maxChunks) {
      const idx = this.chunks.findIndex((c) => c.settled > 1.0);
      this.chunks.splice(idx >= 0 ? idx : 0, 1);
      this.rigDirty = true;
    }

    const com = piece.com.slice();
    const chosen = selectChunkPrims(piece.prims, 44);
    const localPrims = chosen.map((p) => shiftPrimLocal(p, com));
    const { corners, boundR, halfExt } = buildSdfChunkGeometry(localPrims);

    let solidCount = 0;
    for (let i = 0; i < localPrims.length; i++) {
      if (isStructuralPrim(localPrims[i])) solidCount++;
    }

    let tx = 0, tz = 0;
    if (piece.toppleDir) {
      tx = piece.toppleDir[0];
      tz = piece.toppleDir[2];
    }
    if (Math.hypot(tx, tz) < 0.05 && blastCenter) {
      tx = blastCenter[0] - com[0];
      tz = blastCenter[2] - com[2];
    }
    if (Math.hypot(tx, tz) < 0.05) {
      const a = Math.random() * TWO_PI;
      tx = Math.cos(a); tz = Math.sin(a);
    }
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;

    const tipRate = clamp(1.18 / Math.sqrt(Math.max(4, boundR * 0.22)), 0.30, 1.32) * rand(0.85, 1.25);
    const omega = [tz * tipRate, rand(-0.20, 0.20), -tx * tipRate];

    const voxEquiv = Math.max(4, (piece.volume || 60) / 52.0);
    let vx = tx * rand(2.2, 5.4);
    let vy = rand(-1.2, 1.4);
    let vz = tz * rand(2.2, 5.4);
    if (blastCenter) {
      const dx = com[0] - blastCenter[0];
      const dy = com[1] - blastCenter[1];
      const dz = com[2] - blastCenter[2];
      const dist = Math.hypot(dx, dy, dz) || 1;
      const kick = clamp((blastRadius * 1.45 - dist) * 0.45, 0, 9.0) / Math.sqrt(Math.max(1, voxEquiv * 0.08));
      if (kick > 0) {
        vx += (dx / dist) * kick;
        vy += Math.max(0, (dy / dist) * kick * 0.45);
        vz += (dz / dist) * kick;
      }
    }

    const mass = Math.max(5, voxEquiv * 1.35);
    const invM = 1 / mass;
    const invI = 1 / (mass * Math.max(4, boundR * boundR * 0.34));

    this.chunks.push({
      isLiveSdf: true,
      slot: -1,
      pos: com,
      origCom: com.slice(),
      vel: [vx, vy, vz],
      q: [0, 0, 0, 1],
      omega,
      localPrims,
      cutY: piece.cutY !== undefined ? piece.cutY : -1000,
      accentCol: piece.accentCol ? piece.accentCol.slice() : [0.22, 0.78, 1.0],
      seed: Math.random() * 100,
      halfExt,
      corners,
      radius: boundR,
      mass,
      invM,
      invI,
      em: 1.05,
      dmg: 0.10,
      hits: 0,
      canSplit: solidCount > 1 || boundR > 7.5,
      settled: 0,
      age: 0,
      life: 32.0,
      strokeId: strokeId || 0,
    });
    this.rigDirty = true;

    const botY = Math.max(0.5, com[1] - halfExt[1] * 0.75);
    this.spawnSmoke(com[0], botY, com[2], 2.5, Math.min(14, boundR * 0.8), 0.17, rand(2.0, 4.5), rand(3.5, 5.5), [0.22, 0.2, 0.24], 0.18);
    this.spawnBurst(com[0], botY, com[2], true, 9, 17, 0.14, [1.0, 0.72, 0.28], 5.5, 0.9);
    if (this.sound && voxEquiv >= 6 && !this._audio.sample('city_collapse', 0.85, 0.45, 0.96, 260)) {
      this._audio.boom(0.28, 0.85, 68);
    }
  }

  _shatterLiveSdfChunk(c, impactPos, impactSpeed) {
    this.rigDirty = true;
    const structs = [];
    const decors = [];
    const cutters = [];
    for (let i = 0; i < c.localPrims.length; i++) {
      const p = c.localPrims[i];
      if (p.op === 1) cutters.push(p);
      else if (isStructuralPrim(p)) structs.push(p);
      else decors.push(p);
    }

    const clusters = [];
    if (structs.length >= 2) {
      // Split live structural primitives along the chunk's longest spatial axis
      let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
      for (const p of structs) {
        const pc = primCenter(p);
        if (pc[0] < minX) minX = pc[0]; if (pc[0] > maxX) maxX = pc[0];
        if (pc[1] < minY) minY = pc[1]; if (pc[1] > maxY) maxY = pc[1];
        if (pc[2] < minZ) minZ = pc[2]; if (pc[2] > maxZ) maxZ = pc[2];
      }
      const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
      const axis = sy >= sx && sy >= sz ? 1 : (sx >= sz ? 0 : 2);
      structs.sort((a, b) => primCenter(a)[axis] - primCenter(b)[axis]);
      const k = structs.length >= 6 && c.radius > 16 ? 3 : 2;
      for (let ci = 0; ci < k; ci++) clusters.push([]);
      for (let i = 0; i < structs.length; i++) {
        const ci = Math.min(k - 1, Math.floor((i * k) / structs.length));
        clusters[ci].push(structs[i]);
      }
      // Keep decorative signs/neon/antennas bonded to their closest structural cluster
      for (const dp of decors) {
        const dc = primCenter(dp);
        let bestCi = 0, bestD2 = 1e18;
        for (let ci = 0; ci < clusters.length; ci++) {
          for (const sp of clusters[ci]) {
            const sc = primCenter(sp);
            const d2 = (dc[0] - sc[0]) ** 2 + (dc[1] - sc[1]) ** 2 + (dc[2] - sc[2]) ** 2;
            if (d2 < bestD2) { bestD2 = d2; bestCi = ci; }
          }
        }
        clusters[bestCi].push(dp);
      }
      for (const cp of cutters) {
        const cc = primCenter(cp);
        let bestCi = 0, bestD2 = 1e18;
        for (let ci = 0; ci < clusters.length; ci++) {
          for (const sp of clusters[ci]) {
            const sc = primCenter(sp);
            const d2 = (cc[0] - sc[0]) ** 2 + (cc[1] - sc[1]) ** 2 + (cc[2] - sc[2]) ** 2;
            if (d2 < bestD2) { bestD2 = d2; bestCi = ci; }
          }
        }
        clusters[bestCi].push(clonePrim(cp));
      }
    } else if (structs.length === 1 && (structs[0].type === PRIM.box || structs[0].type === PRIM.cylY || structs[0].type === PRIM.prism)) {
      // Cleave a single huge live SDF monolith cleanly into 2 real live SDF halves
      const p0 = structs[0];
      const h = p0.h;
      const axis = (p0.type === PRIM.cylY || (h[1] >= h[0] && h[1] >= h[2])) ? 1 : (h[0] >= h[2] ? 0 : 2);
      const nh = [h[0], h[1], h[2]];
      nh[axis] = Math.max(0.85, h[axis] * 0.48);
      const yaw = p0.yaw || 0;
      const cs = Math.cos(yaw), sn = Math.sin(yaw);
      const halves = [];
      for (const sgn of [-1, 1]) {
        const np = clonePrim(p0);
        const shift = [0, 0, 0];
        shift[axis] = sgn * nh[axis] * 1.02;
        np.c[0] += shift[0] * cs + shift[2] * sn;
        np.c[1] += shift[1];
        np.c[2] += -shift[0] * sn + shift[2] * cs;
        np.h = nh.slice();
        if (np.round) np.round = Math.min(np.round, Math.min(nh[0], nh[1], nh[2]) * 0.45);
        halves.push([np]);
      }
      for (const dp of decors) {
        const dc = primCenter(dp);
        const c0 = halves[0][0].c, c1 = halves[1][0].c;
        const d0 = (dc[0] - c0[0]) ** 2 + (dc[1] - c0[1]) ** 2 + (dc[2] - c0[2]) ** 2;
        const d1 = (dc[0] - c1[0]) ** 2 + (dc[1] - c1[1]) ** 2 + (dc[2] - c1[2]) ** 2;
        halves[d1 < d0 ? 1 : 0].push(dp);
      }
      clusters.push(halves[0], halves[1]);
    }

    for (const cl of clusters) {
      if (!cl.length || this.chunks.length >= 28) break;
      let totV = 0, mx = 0, my = 0, mz = 0;
      let nStruct = 0;
      for (const p of cl) {
        if (p.op === 1) continue;
        if (isStructuralPrim(p)) nStruct++;
        const v = Math.max(0.2, primVolume(p));
        const pc = primCenter(p);
        mx += pc[0] * v; my += pc[1] * v; mz += pc[2] * v;
        totV += v;
      }
      if (totV < 1.5) continue;
      const subOff = [mx / totV, my / totV, mz / totV];
      const newLocal = selectChunkPrims(cl, 32).map((p) => shiftPrimLocal(p, subOff));
      const { corners, boundR, halfExt } = buildSdfChunkGeometry(newLocal);
      const wOff = qrotVec(c.q, subOff);
      const newPos = [c.pos[0] + wOff[0], Math.max(halfExt[1] * 0.45, c.pos[1] + wOff[1]), c.pos[2] + wOff[2]];
      const newOrigCom = [c.origCom[0] + subOff[0], c.origCom[1] + subOff[1], c.origCom[2] + subOff[2]];
      const dx = newPos[0] - impactPos[0];
      const dz = newPos[2] - impactPos[2];
      const dl = Math.hypot(dx, dz) || 1;
      const burst = clamp(impactSpeed * 0.25, 2.4, 9.2);
      const mass = Math.max(3, c.mass / clusters.length);

      this.chunks.push({
        isLiveSdf: true,
        slot: -1,
        pos: newPos,
        origCom: newOrigCom,
        vel: [
          c.vel[0] * 0.55 + (dx / dl) * burst + rand(-2.4, 2.4),
          Math.max(2.0, Math.abs(c.vel[1]) * 0.28 + rand(1.4, 5.2)),
          c.vel[2] * 0.55 + (dz / dl) * burst + rand(-2.4, 2.4),
        ],
        q: c.q.slice(),
        omega: [
          c.omega[0] * 0.8 + rand(-2.1, 2.1),
          c.omega[1] * 0.8 + rand(-1.7, 1.7),
          c.omega[2] * 0.8 + rand(-2.1, 2.1),
        ],
        localPrims: newLocal,
        cutY: -halfExt[1] + 0.15,
        accentCol: c.accentCol.slice(),
        seed: c.seed + rand(3.1, 17.7),
        halfExt,
        corners,
        radius: boundR,
        mass,
        invM: 1 / mass,
        invI: 1 / (mass * Math.max(3, boundR * boundR * 0.35)),
        em: c.em * 0.62,
        dmg: clamp(c.dmg + 0.34, 0, 0.95),
        hits: c.hits + 1,
        canSplit: (nStruct > 1 || boundR > 8.0) && c.hits < 1,
        settled: 0,
        age: Math.max(0, c.age * 0.45),
        life: 24.0,
        strokeId: c.strokeId,
      });
    }
  }

  packRigChunks() {
    this.rigHdrBuf.fill(0);
    let cursor = 0;
    let slot = 0;
    const f = this.rigPrimBuf;
    const u = this.rigPrimU32;
    for (let ci = 0; ci < this.chunks.length; ci++) {
      const c = this.chunks[ci];
      if (!c.isLiveSdf) continue;
      if (slot >= MAX_SDF_CHUNKS || cursor >= MAX_RIG_PRIMS) {
        c.slot = -1;
        continue;
      }
      const n = Math.min(c.localPrims.length, MAX_RIG_PRIMS - cursor);
      const ho = slot * 8;
      this.rigHdrBuf[ho] = cursor;
      this.rigHdrBuf[ho + 1] = n;
      this.rigHdrBuf[ho + 2] = c.radius;
      this.rigHdrBuf[ho + 3] = 1;
      this.rigHdrBuf[ho + 4] = c.origCom[0];
      this.rigHdrBuf[ho + 5] = c.origCom[1];
      this.rigHdrBuf[ho + 6] = c.origCom[2];
      this.rigHdrBuf[ho + 7] = 0;

      for (let i = 0; i < n; i++) {
        const p = c.localPrims[i];
        const o = cursor * 16;
        const glowing = EMISSIVE.indexOf(p.mat) >= 0 && (p.emit || 0) > 0.5 && (p.op || 0) === 0;
        let roundOrSegR = 0;
        let yawU16 = 0;
        if (p.type === PRIM.seg) {
          f[o] = p.a[0]; f[o + 1] = p.a[1]; f[o + 2] = p.a[2];
          f[o + 4] = p.b[0]; f[o + 5] = p.b[1]; f[o + 6] = p.b[2];
          roundOrSegR = p.r || 0.08;
        } else {
          f[o] = p.c[0]; f[o + 1] = p.c[1]; f[o + 2] = p.c[2];
          f[o + 4] = p.h[0]; f[o + 5] = p.h[1]; f[o + 6] = p.h[2];
          roundOrSegR = p.round || 0;
          const yaw = p.yaw || 0;
          yawU16 = yaw === 0 ? 0 : (Math.round((((yaw / TWO_PI) % 1) + 1) % 1 * 65536) & 0xFFFF);
        }
        const br = primBoundR(p);
        u[o + 3] = ((p.type & 7) | (((p.op || 0) & 3) << 3) | (glowing ? 32 : 0) | ((p.mat & 15) << 6) | (f32ToF16Bits(roundOrSegR) << 16)) >>> 0;
        u[o + 7] = ((yawU16 & 0xFFFF) | (f32ToF16Bits(br * 1.005) << 16)) >>> 0;
        f[o + 8] = p.color[0]; f[o + 9] = p.color[1]; f[o + 10] = p.color[2]; f[o + 11] = p.emit || 0;
        f[o + 12] = p.p0 || 0; f[o + 13] = p.p1 || 0; f[o + 14] = p.k || 0; f[o + 15] = p.lot || 0;
        cursor++;
      }
      c.slot = slot++;
    }
    this.rigPrimCount = cursor;
    this.rigDirty = false;
  }

  // Spawn a physically simulated compound building piece that detaches, tilts,
  // topples under gravity, slams into the street, and shatters into slabs.
  spawnCollapsedPiece(piece, blastCenter, blastRadius, strokeId) {
    if (!piece || !piece.boxes || !piece.boxes.length) return;
    // Keep total sub-box actor count bounded so other FX always have room
    const maxChunks = 18;
    while (this.chunks.length >= maxChunks) {
      const idx = this.chunks.findIndex((c) => c.settled > 1.0);
      this.chunks.splice(idx >= 0 ? idx : 0, 1);
    }

    const com = piece.com.slice();
    const boxes = piece.boxes.map((b) => {
      const hx = Math.max(0.8, (b.max[0] - b.min[0]) * 0.5);
      const hy = Math.max(0.8, (b.max[1] - b.min[1]) * 0.5);
      const hz = Math.max(0.8, (b.max[2] - b.min[2]) * 0.5);
      const cx = (b.min[0] + b.max[0]) * 0.5;
      const cy = (b.min[1] + b.max[1]) * 0.5;
      const cz = (b.min[2] + b.max[2]) * 0.5;
      return {
        off: [cx - com[0], cy - com[1], cz - com[2]],
        h: [hx, hy, hz],
        style: STYLE_ID[b.style] || 0,
        col: NEON_RGB[((b.hue || 0) % NEON_RGB.length + NEON_RGB.length) % NEON_RGB.length],
        seed: Math.random() * 100,
      };
    });
    const corners = buildChunkCorners(boxes);
    let maxR = 1.5;
    for (const c of corners) maxR = Math.max(maxR, Math.hypot(c[0], c[1], c[2]));

    // Initial toppling direction: lean toward the blast cut / undercut side!
    let tx = 0, tz = 0;
    if (piece.toppleDir) {
      tx = piece.toppleDir[0];
      tz = piece.toppleDir[2];
    }
    if (Math.hypot(tx, tz) < 0.05 && blastCenter) {
      tx = blastCenter[0] - com[0];
      tz = blastCenter[2] - com[2];
    }
    if (Math.hypot(tx, tz) < 0.05) {
      const a = Math.random() * Math.PI * 2;
      tx = Math.cos(a); tz = Math.sin(a);
    }
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;

    // Tipping angular velocity: rotate top of chunk toward (tx, 0, tz)
    // Axis = up x toppleDir = (0,1,0) x (tx,0,tz) = (tz, 0, -tx)
    const tipRate = clamp(1.15 / Math.sqrt(Math.max(4, maxR * 0.25)), 0.32, 1.35) * rand(0.85, 1.25);
    const omega = [tz * tipRate, rand(-0.22, 0.22), -tx * tipRate];

    // Slight horizontal drift in topple direction + upward/outward blast shock
    let vx = tx * rand(2.5, 6.0);
    let vy = rand(-1.5, 1.5);
    let vz = tz * rand(2.5, 6.0);
    if (blastCenter) {
      const dx = com[0] - blastCenter[0];
      const dy = com[1] - blastCenter[1];
      const dz = com[2] - blastCenter[2];
      const dist = Math.hypot(dx, dy, dz) || 1;
      const kick = clamp((blastRadius * 1.4 - dist) * 0.45, 0, 9.0) / Math.sqrt(Math.max(1, piece.voxCount * 0.08));
      if (kick > 0) {
        vx += (dx / dist) * kick;
        vy += Math.max(0, (dy / dist) * kick * 0.5);
        vz += (dz / dist) * kick;
      }
    }

    const mass = Math.max(4, piece.voxCount * 1.2);
    const invM = 1 / mass;
    const invI = 1 / (mass * Math.max(4, maxR * maxR * 0.36));

    this.chunks.push({
      pos: com,
      vel: [vx, vy, vz],
      q: [0, 0, 0, 1],
      omega,
      boxes,
      corners,
      radius: maxR,
      mass,
      invM,
      invI,
      em: 1.7,
      dmg: 0.2,
      hits: 0,
      canSplit: boxes.length > 1 || maxR > 6.5,
      settled: 0,
      age: 0,
      life: 28.0,
      strokeId: strokeId || 0,
    });

    // Fracture sparks & dust at the break plane
    const botY = Math.max(0.5, com[1] - maxR * 0.45);
    this.spawnSmoke(com[0], botY, com[2], 2.5, Math.min(13, maxR * 0.85), 0.17, rand(2.0, 4.5), rand(3.5, 5.5), [0.22, 0.2, 0.24], 0.18);
    this.spawnBurst(com[0], botY, com[2], true, 8, 16, 0.14, [1.0, 0.72, 0.28], 5.5, 0.9);
    if (this.sound && piece.voxCount >= 12 && !this._audio.sample('city_collapse', 0.85, 0.45, 0.96, 260)) {
      this._audio.boom(0.28, 0.85, 68);
    }
  }

  _shatterChunk(c, impactPos, impactSpeed) {
    if (c.isLiveSdf) {
      this._shatterLiveSdfChunk(c, impactPos, impactSpeed);
      return;
    }
    const pieces = [];
    if (c.boxes.length > 1) {
      // Break compound building into its individual architectural slabs
      for (const b of c.boxes) {
        const wOff = qrotVec(c.q, b.off);
        pieces.push({
          pos: [c.pos[0] + wOff[0], Math.max(b.h[1] * 0.5, c.pos[1] + wOff[1]), c.pos[2] + wOff[2]],
          boxes: [{ off: [0, 0, 0], h: b.h.slice(), style: b.style, col: b.col, seed: b.seed }],
        });
      }
    } else {
      // Cleave a single large slab along its longest local axis into 2 tumbling halves
      const b = c.boxes[0];
      const axis = b.h[1] >= b.h[0] && b.h[1] >= b.h[2] ? 1 : (b.h[0] >= b.h[2] ? 0 : 2);
      const nh = b.h.slice();
      nh[axis] = Math.max(0.9, b.h[axis] * 0.48);
      for (const sgn of [-1, 1]) {
        const localShift = [0, 0, 0];
        localShift[axis] = sgn * nh[axis] * 1.02;
        const wShift = qrotVec(c.q, localShift);
        pieces.push({
          pos: [c.pos[0] + wShift[0], Math.max(nh[1] * 0.5, c.pos[1] + wShift[1]), c.pos[2] + wShift[2]],
          boxes: [{ off: [0, 0, 0], h: nh.slice(), style: b.style, col: b.col, seed: b.seed + (sgn > 0 ? 7.3 : 0) }],
        });
      }
    }

    for (const pc of pieces) {
      if (this.chunks.length >= 22) break;
      const corners = buildChunkCorners(pc.boxes);
      let maxR = 1.2;
      for (const pt of corners) maxR = Math.max(maxR, Math.hypot(pt[0], pt[1], pt[2]));
      const dx = pc.pos[0] - impactPos[0];
      const dz = pc.pos[2] - impactPos[2];
      const dl = Math.hypot(dx, dz) || 1;
      const burst = clamp(impactSpeed * 0.26, 2.5, 9.5);
      const mass = Math.max(3, c.mass / pieces.length);
      this.chunks.push({
        pos: pc.pos,
        vel: [
          c.vel[0] * 0.55 + (dx / dl) * burst + rand(-2.5, 2.5),
          Math.max(2.0, Math.abs(c.vel[1]) * 0.28 + rand(1.5, 5.5)),
          c.vel[2] * 0.55 + (dz / dl) * burst + rand(-2.5, 2.5),
        ],
        q: c.q.slice(),
        omega: [
          c.omega[0] * 0.8 + rand(-2.2, 2.2),
          c.omega[1] * 0.8 + rand(-1.8, 1.8),
          c.omega[2] * 0.8 + rand(-2.2, 2.2),
        ],
        boxes: pc.boxes,
        corners,
        radius: maxR,
        mass,
        invM: 1 / mass,
        invI: 1 / (mass * Math.max(3, maxR * maxR * 0.36)),
        em: c.em * 0.45,
        dmg: clamp(c.dmg + 0.38, 0, 0.95),
        hits: c.hits + 1,
        canSplit: maxR > 7.5 && c.hits < 1,
        settled: 0,
        age: Math.max(0, c.age * 0.5),
        life: 22.0,
        strokeId: c.strokeId,
      });
    }
  }

  addFlash(x, y, z, r, col, intensity, life) {
    if (this.flashes.length > 64) this.flashes.shift();
    this.flashes.push({ x, y, z, r, col, intensity, age: 0, life });
  }

  spawnRing(x, y, z, r0, r1, col, em, life, scale = 1.0) {
    if (this.rings.length > 24) this.rings.shift();
    this.rings.push({ x, y, z, r0, r1, col, em, age: 0, life, scale });
  }

  spawnFireball(x, y, z, r0, r1, col, em, life) {
    if (this.fireballs.length > 24) this.fireballs.shift();
    this.fireballs.push({ x, y, z, r0, r1, col, em, age: 0, life });
  }

  spawnBurst(x, y, z, sparks, count, speed, sz, col, em, life, mat = 0) {
    if (this.bursts.length > 24) this.bursts.shift();
    this.bursts.push({
      x, y, z, sparks, count: Math.min(12, count), speed, sz, col, em,
      seed: Math.random() * 1000, age: 0, life, mat,
    });
  }

  spawnSmoke(x, y, z, r0, r1, density, vy, life, col = [0.16, 0.15, 0.19], glow = 0.0) {
    if (this.smoke.length >= 34) this.smoke.shift();
    this.smoke.push({
      x, y, z, vx: rand(-2.2, 2.2), vy, vz: rand(-2.2, 2.2),
      r0, r1, density, col, glow, phase: Math.random() * 10, age: 0, life,
    });
  }

  spawnRubble(x, y, z, count, speed, scale = 1.0, biasDir = null) {
    const maxDebris = 42;
    for (let i = 0; i < count; i++) {
      if (this.debris.length >= maxDebris) this.debris.shift();
      const pick = RUBBLE_MATS[Math.random() < 0.22 ? Math.floor(rand(3, 6)) : Math.floor(rand(0, 3))];
      const ang = Math.random() * Math.PI * 2;
      const el = rand(0.18, 1.15);
      const sp = speed * rand(0.45, 1.15);
      let vx = Math.cos(ang) * Math.cos(el) * sp;
      let vy = Math.sin(el) * sp;
      let vz = Math.sin(ang) * Math.cos(el) * sp;
      if (biasDir) {
        vx += biasDir[0] * sp * 0.85;
        vy += biasDir[1] * sp * 0.65;
        vz += biasDir[2] * sp * 0.85;
      }
      const s = scale * rand(0.55, 1.35);
      this.debris.push({
        x: x + rand(-1.5, 1.5),
        y: Math.max(0.6, y + rand(-1.0, 2.0)),
        z: z + rand(-1.5, 1.5),
        vx, vy, vz,
        q: [0, 0, 0, 1],
        wx: rand(-6, 6), wy: rand(-6, 6), wz: rand(-6, 6),
        h: [rand(0.45, 1.25) * s, rand(0.35, 1.0) * s, rand(0.45, 1.25) * s],
        shape: [0, 3, 8, 9][Math.floor(Math.random() * 4)],
        mat: pick.mat,
        col: pick.col,
        em: pick.em,
        dmg: rand(0.35, 0.95),
        age: 0,
        life: rand(6.0, 11.0),
      });
    }
  }

  spawnFire(x, y, z, scale, life, thermite = false) {
    if (this.fires.length >= 26) this.fires.shift();
    this.fires.push({
      x, y: Math.max(0.1, y), z,
      scale,
      col: thermite ? [1.0, 0.52, 0.14] : [1.0, 0.34, 0.08],
      em: thermite ? 4.8 : 3.2,
      phase: Math.random() * 10,
      age: 0,
      life,
      thermite,
      burnT: thermite ? 0.55 : 999,
      smokeT: rand(0.1, 0.45),
    });
  }

  // ------------------------------------------------------------------ firing entry points
  fire(weaponId, origin, target, camRight, camUp) {
    const p = this.power;
    const dx = target[0] - origin[0];
    const dy = target[1] - origin[1];
    const dz = target[2] - origin[2];
    const dir = norm3(dx, dy, dz);

    if (weaponId === 'orbital') {
      this._lastBeamPos = target.slice();
      this._beamCarveT = 0;
      this._beamSfxT = 0;
      this._pulseOrbital(target, true);
      return;
    }

    if (weaponId === 'railgun') {
      const start = [
        origin[0] + dir[0] * 14.0 + camRight[0] * 6.0 - camUp[0] * 3.0,
        Math.max(1.5, origin[1] + dir[1] * 14.0 + camRight[1] * 6.0 - camUp[1] * 3.0),
        origin[2] + dir[2] * 14.0 + camRight[2] * 6.0 - camUp[2] * 3.0,
      ];
      const pen = 88 * p;
      const end = [
        target[0] + dir[0] * pen,
        Math.max(0.2, target[1] + dir[1] * pen),
        target[2] + dir[2] * pen,
      ];
      this.beams.push({
        a: start, e: end,
        r0: 0.9 * Math.sqrt(p), r1: 0.14,
        col: [1.0, 0.24, 0.72], em: 7.0,
        phase: Math.random() * 10, age: 0, life: 1.25,
      });
      this.addShake(1.45 * Math.sqrt(p));
      if (this.sound && !this._audio.sample('railslug', 0.95, 0.40, 0.92, 60)) {
        this._audio.zap(1400, 95, 0.45, 0.24);
        this._audio.boom(0.32, 0.65, 160);
      }

      // Carve a hypersonic bore tunnel + craters + sonic rings along the shot axis
      const steps = 4;
      const r = 5.4 * p;
      if (this.onBeginStroke) this.onBeginStroke();
      for (let i = 0; i < steps; i++) {
        const dist = i * (11.0 * p);
        const cx = target[0] + dir[0] * dist;
        const cy = Math.max(0.4, target[1] + dir[1] * dist);
        const cz = target[2] + dir[2] * dist;
        if (this.onCarve) this.onCarve([cx, cy, cz], r * (1.0 - i * 0.08), 'sphere');
        if (i < 3) this.addCrater(cx, cy, cz, r * 0.78);
        this.spawnFireball(cx, cy, cz, 1.4, r * 0.72, [1.0, 0.3, 0.78], 5.0, 0.45 + i * 0.08);
        this.spawnRing(cx, cy, cz, 1.0, r * 1.75, [1.0, 0.45, 0.85], 4.0, 0.55 + i * 0.06, 1.2);
        this.addFlash(cx, cy, cz, 38 * p, [1.0, 0.3, 0.75], 5.5, 0.45);
        this.spawnSmoke(cx, cy + 1.5, cz, 2.2, 8.5 * p, 0.14, rand(3.5, 6.5), rand(3.2, 5.0), [0.22, 0.14, 0.24], 0.35);
      }
      if (this.onEndStroke) this.onEndStroke();
      if (this.onBlast) this.onBlast(target, r * 2.2, 28 * Math.sqrt(p), false);
      this.spawnBurst(target[0], target[1], target[2], true, 12, 34, 0.16, [1.0, 0.6, 0.9], 6.5, 1.1);
      this.spawnRubble(target[0], target[1], target[2], 12, 26 * Math.sqrt(p), 1.0 * Math.sqrt(p), dir);
      return;
    }

    if (weaponId === 'missiles') {
      const count = 6;
      if (this.sound && !this._audio.sample('missiles', 0.88, 0.30, 1.0, 90)) this._audio.whoosh(0.18, 0.38);
      for (let i = 0; i < count; i++) {
        const side = i % 2 === 0 ? 1 : -1;
        const spread = 12 * p;
        const sx = origin[0] + camRight[0] * side * (4.0 + i * 0.8) + camUp[0] * rand(-1.5, 2.5);
        const sy = Math.max(2.0, origin[1] + camRight[1] * side * 4.0 + camUp[1] * rand(-1.5, 2.5));
        const sz = origin[2] + camRight[2] * side * (4.0 + i * 0.8) + camUp[2] * rand(-1.5, 2.5);
        const tx = target[0] + rand(-spread, spread);
        const ty = Math.max(0.4, target[1] + rand(-spread * 0.45, spread * 0.55));
        const tz = target[2] + rand(-spread, spread);
        const dist = Math.hypot(tx - sx, ty - sy, tz - sz);
        const dur = clamp(dist / 135, 0.32, 1.35);
        // arc control point curving high and outward for classic cyberpunk Macross salvo look
        const mx = 0.5 * (sx + tx) + camRight[0] * side * rand(14, 34) + rand(-8, 8);
        const my = Math.max(sy, ty) + rand(16, 42);
        const mz = 0.5 * (sz + tz) + camRight[2] * side * rand(14, 34) + rand(-8, 8);
        this.missiles.push({
          kind: 'missile',
          p0: [sx, sy, sz],
          p1: [mx, my, mz],
          p2: [tx, ty, tz],
          pos: [sx, sy, sz],
          delay: i * 0.075,
          t: 0,
          dur,
          smokeT: 0,
          col: [1.0, 0.52, 0.14],
        });
      }
      return;
    }

    if (weaponId === 'singularity') {
      const start = [
        origin[0] + camUp[0] * -1.2,
        Math.max(1.5, origin[1] + camUp[1] * -1.2),
        origin[2] + camUp[2] * -1.2,
      ];
      const dist = Math.hypot(target[0] - start[0], target[1] - start[1], target[2] - start[2]);
      const dur = clamp(dist / 115, 0.25, 1.15);
      if (this.sound) this._audio.zap(220, 680, 0.5, 0.2);
      this.missiles.push({
        kind: 'singularity',
        p0: start,
        p1: [0.5 * (start[0] + target[0]), Math.max(start[1], target[1]) + 10, 0.5 * (start[2] + target[2])],
        p2: target.slice(),
        pos: start.slice(),
        delay: 0,
        t: 0,
        dur,
        smokeT: 0,
        col: [0.68, 0.22, 1.0],
      });
      return;
    }

    if (weaponId === 'thermite') {
      const count = 5;
      if (this.sound) this._audio.whoosh(0.16, 0.35);
      for (let i = 0; i < count; i++) {
        const spread = 11 * p;
        const tx = target[0] + (i === 0 ? 0 : rand(-spread, spread));
        const ty = Math.max(0.3, target[1] + (i === 0 ? 0 : rand(-spread * 0.35, spread * 0.35)));
        const tz = target[2] + (i === 0 ? 0 : rand(-spread, spread));
        const dist = Math.hypot(tx - origin[0], ty - origin[1], tz - origin[2]);
        const dur = clamp(dist / 95, 0.3, 1.25);
        this.missiles.push({
          kind: 'thermite',
          p0: origin.slice(),
          p1: [0.5 * (origin[0] + tx) + rand(-6, 6), Math.max(origin[1], ty) + rand(18, 32), 0.5 * (origin[2] + tz) + rand(-6, 6)],
          p2: [tx, ty, tz],
          pos: origin.slice(),
          delay: i * 0.055,
          t: 0,
          dur,
          smokeT: 0,
          col: [1.0, 0.72, 0.22],
        });
      }
      return;
    }

    if (weaponId === 'nuke') {
      // High-altitude hypersonic reentry warhead dropping from the stratosphere
      const start = [target[0] + rand(-18, 18), 265, target[2] + rand(-18, 18)];
      const mid = [0.5 * (start[0] + target[0]), 145, 0.5 * (start[2] + target[2])];
      if (this.sound) {
        this._audio.zap(1200, 140, 0.85, 0.22);
        this._audio.whoosh(0.24, 0.85);
      }
      this.beams.push({
        a: start,
        e: [target[0], Math.max(0.2, target[1]), target[2]],
        r0: 0.75,
        r1: 0.08,
        col: [1.0, 0.78, 0.3],
        em: 5.5,
        phase: Math.random() * 10,
        age: 0,
        life: 0.9,
      });
      this.missiles.push({
        kind: 'nuke',
        p0: start,
        p1: mid,
        p2: [target[0], Math.max(0.5, target[1]), target[2]],
        pos: start.slice(),
        delay: 0,
        t: 0,
        dur: 0.85,
        smokeT: 0,
        col: [1.0, 0.92, 0.55],
      });
    }
  }

  // Continuous sweep for Orbital Ion Cannon while pointer is held down
  holdBeam(target, dt) {
    this._beamCarveT -= dt;
    this._beamSfxT -= dt;
    const moved = !this._lastBeamPos ||
      Math.hypot(target[0] - this._lastBeamPos[0], target[1] - this._lastBeamPos[1], target[2] - this._lastBeamPos[2]) > 3.2;
    if (this._beamCarveT <= 0 || moved) {
      this._pulseOrbital(target, false);
      this._lastBeamPos = target.slice();
      this._beamCarveT = 0.11;
    }
    if (this._beamSfxT <= 0 && this.sound) {
      if (!this._audio.sample('city_ion', 0.62, 0.35, 1.0, 680)) {
        this._audio.zap(420 + Math.random() * 140, 130, 0.26, 0.14);
      }
      this._beamSfxT = 0.72;
    }
  }

  _pulseOrbital(target, initial) {
    const p = this.power;
    const [tx, ty, tz] = target;
    const topY = 250;
    const r = 7.2 * p;
    // Update or create the active orbital beam
    const existing = this.beams.find((b) => b.orbital);
    if (existing) {
      existing.a = [tx, topY, tz];
      existing.e = [tx, Math.max(0.0, ty - 2.0), tz];
      existing.age = 0;
      existing.life = 0.65;
      existing.r0 = 1.9 * Math.sqrt(p);
    } else {
      this.beams.push({
        orbital: true,
        a: [tx, topY, tz],
        e: [tx, Math.max(0.0, ty - 2.0), tz],
        r0: 2.05 * Math.sqrt(p),
        r1: 0.22,
        col: [0.18, 0.94, 1.0],
        em: 7.5,
        phase: Math.random() * 10,
        age: 0,
        life: 1.15,
      });
    }
    if (this.onCarve) this.onCarve([tx, ty, tz], r, 'column');
    this.addCrater(tx, Math.max(0.2, ty), tz, r * 0.92);
    if (this.onBlast) this.onBlast([tx, ty, tz], r * 1.7, (initial ? 26 : 16) * Math.sqrt(p), false);
    this.addShake(initial ? 1.8 * Math.sqrt(p) : 0.95 * Math.sqrt(p));
    this.addFlash(tx, ty + 3.0, tz, 55 * p, [0.22, 0.95, 1.0], 7.0, 0.35);
    this.addFlash(tx, ty + 35.0, tz, 65 * p, [0.12, 0.78, 1.0], 4.2, 0.3);
    this.spawnRing(tx, Math.max(0.4, ty + 0.5), tz, 1.5, r * 2.4, [0.3, 0.96, 1.0], 5.0, 0.55, 1.6);
    this.spawnFireball(tx, Math.max(1.0, ty + 1.5), tz, 1.8, r * 0.85, [0.35, 0.95, 1.0], 5.5, 0.45);
    this.spawnBurst(tx, ty + 1.0, tz, true, 10, 30, 0.18, [0.5, 0.98, 1.0], 6.0, 0.95);
    this.spawnRubble(tx, ty + 2.0, tz, initial ? 8 : 3, 22 * Math.sqrt(p), 1.0 * Math.sqrt(p));
    this.spawnSmoke(tx + rand(-2, 2), ty + 2.5, tz + rand(-2, 2), 2.8, 10.5 * p, 0.16, rand(5.5, 9.5), rand(3.5, 5.5), [0.16, 0.22, 0.28], 0.45);
    if (initial && this.sound && !this._audio.sample('city_ion', 0.92, 0.42, 0.95, 120)) {
      this._audio.zap(760, 72, 0.65, 0.24);
      this._audio.boom(0.36, 0.9, 110);
    }
  }

  _detonateMissile(pos) {
    const p = this.power;
    const [x, y, z] = pos;
    const r = 7.2 * p;
    if (this.onCarve) this.onCarve([x, y, z], r, 'sphere');
    this.addCrater(x, y, z, r * 0.85);
    if (this.onBlast) this.onBlast([x, y, z], r * 1.9, 26 * Math.sqrt(p), false);
    this.addShake(1.25 * Math.sqrt(p));
    if (this.sound && !this._audio.sample('frag', 0.78, 0.38, rand(0.92, 1.08), 55)) {
      this._audio.boom(0.24, 0.65, rand(105, 155));
    }

    this.spawnFireball(x, y + 0.8, z, 1.5, r * 0.92, [1.0, 0.44, 0.1], 5.6, 0.65);
    this.spawnRing(x, Math.max(0.4, y), z, 1.2, r * 2.1, [1.0, 0.6, 0.18], 4.2, 0.55, 1.35);
    this.addFlash(x, y + 2.0, z, 46 * p, [1.0, 0.5, 0.14], 6.0, 0.55);
    this.spawnBurst(x, y + 0.5, z, true, 10, 26, 0.15, [1.0, 0.72, 0.25], 5.5, 1.0);
    this.spawnRubble(x, y + 1.0, z, 6, 20 * Math.sqrt(p), 0.95 * Math.sqrt(p));
    this.spawnFire(x + rand(-2, 2), y, z + rand(-2, 2), rand(2.2, 3.8) * Math.sqrt(p), rand(4.5, 7.5), false);
    this.spawnSmoke(x, y + 2.0, z, 2.5, 11.5 * p, 0.19, rand(4.0, 7.5), rand(4.5, 7.5), [0.15, 0.13, 0.16], 0.32);
  }

  _spawnSingularity(pos) {
    const p = this.power;
    const [x, y, z] = pos;
    this.singularities.push({
      x, y: Math.max(2.0, y), z,
      age: 0,
      life: 1.45,
      radius: 15.0 * p,
      ringT: 0,
      ripT: 0,
    });
    this.addShake(0.6);
    if (this.sound && !this._audio.sample('city_singularity', 0.96, 0.48, 1.0, 200)) {
      this._audio.zap(95, 360, 1.35, 0.22);
    }
    // Rip an initial halo of masonry chunks to swirl into the gravity well
    this.spawnRubble(x, Math.max(2.0, y), z, 14, 18 * Math.sqrt(p), 1.05 * Math.sqrt(p));
  }

  _detonateSingularity(s) {
    const p = this.power;
    const { x, y, z, radius } = s;
    if (this.onCarve) this.onCarve([x, y, z], radius, 'sphere');
    this.addCrater(x, y, z, radius * 0.95);
    if (this.onBlast) this.onBlast([x, y, z], radius * 2.2, 42 * Math.sqrt(p), false);
    this.addShake(2.6 * Math.sqrt(p));
    if (this.sound && !this._audio.sample('frag', 0.95, 0.48, 0.78, 120)) {
      this._audio.boom(0.45, 1.25, 72);
      this._audio.zap(1100, 48, 0.75, 0.25);
    }
    this.spawnFireball(x, y, z, 2.2, radius * 0.95, [0.58, 0.22, 1.0], 7.0, 0.85);
    this.spawnRing(x, y, z, 1.5, radius * 2.5, [0.4, 0.85, 1.0], 6.0, 0.85, 2.0);
    this.spawnRing(x, y + 3.0, z, 1.0, radius * 1.9, [0.85, 0.25, 1.0], 5.0, 0.7, 1.5);
    this.addFlash(x, y + 3.0, z, 82 * p, [0.66, 0.34, 1.0], 9.0, 0.85);
    this.spawnBurst(x, y, z, true, 12, 42, 0.22, [0.65, 0.88, 1.0], 7.0, 1.3);
    this.spawnBurst(x, y, z, false, 12, 30, 0.65, [0.28, 0.24, 0.36], 0.2, 2.0, 1);
    // Blast all nearby swirling debris violently outward
    for (const d of this.debris) {
      const dx = d.x - x, dy = d.y - y, dz = d.z - z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < radius * 2.5 && dist > 0.1) {
        const push = 38 * Math.sqrt(p) / Math.max(2.0, dist * 0.25);
        d.vx += (dx / dist) * push;
        d.vy += (dy / dist) * push + 10;
        d.vz += (dz / dist) * push;
      }
    }
    for (let i = 0; i < 4; i++) {
      this.spawnSmoke(
        x + rand(-4, 4), y + rand(0, 5), z + rand(-4, 4),
        3.5, 15.0 * p, 0.18, rand(3.5, 7.0), rand(5.0, 8.0),
        [0.14, 0.11, 0.22], 0.5,
      );
    }
  }

  _detonateThermite(pos) {
    const p = this.power;
    const [x, y, z] = pos;
    const r = 4.8 * p;
    if (this.onCarve) this.onCarve([x, y, z], r, 'sphere');
    this.addCrater(x, y, z, r * 0.9);
    if (this.onBlast) this.onBlast([x, y, z], r * 1.6, 15 * Math.sqrt(p), false);
    this.addShake(0.65 * Math.sqrt(p));
    if (this.sound && !this._audio.sample('city_thermite', 0.85, 0.32, 1.0, 120)) {
      this._audio.boom(0.18, 0.45, 180);
    }

    this.spawnFireball(x, y + 0.5, z, 1.0, r * 0.7, [1.0, 0.72, 0.25], 6.0, 0.5);
    this.addFlash(x, y + 2.0, z, 36 * p, [1.0, 0.58, 0.16], 5.5, 0.65);
    this.spawnBurst(x, y + 0.8, z, true, 10, 20, 0.14, [1.0, 0.82, 0.35], 6.5, 1.15);
    this.spawnFire(x, y, z, rand(3.4, 5.2) * Math.sqrt(p), rand(6.5, 9.0), true);
    this.spawnFire(x + rand(-2.5, 2.5), y, z + rand(-2.5, 2.5), rand(2.2, 3.6) * Math.sqrt(p), rand(5.5, 8.0), true);
    this.spawnSmoke(x, y + 3.0, z, 2.2, 10.0 * p, 0.2, rand(4.5, 7.5), rand(5.0, 8.0), [0.14, 0.12, 0.13], 0.28);
  }

  _detonateNuke(pos) {
    const p = this.power;
    const [x, y, z] = pos;
    const r = 32.0 * p;

    // Single undoable city-block obliteration + domino structural collapse
    if (this.onBeginStroke) this.onBeginStroke();
    if (this.onCarve) {
      this.onCarve([x, Math.max(2.0, y), z], r, 'sphere');
      this.onCarve([x, Math.max(22.0, y + 26 * p), z], r * 0.85, 'sphere');
    }
    if (this.onEndStroke) this.onEndStroke();

    // Giant molten ground-zero crater (always prominent even with block removal on)
    const prevRemove = this.removeBlocks;
    this.removeBlocks = false;
    this.addCrater(x, Math.max(0.2, y), z, Math.min(24, r * 0.85));
    this.removeBlocks = prevRemove;

    this.addShake(3.5);
    if (this.sound && !this._audio.sample('city_nuke', 1.05, 0.55, 1.0, 250)) {
      this._audio.boom(0.55, 1.8, 48);
      this._audio.boom(0.42, 1.3, 110);
      this._audio.zap(880, 32, 1.2, 0.28);
    }

    // Blinding nuclear daylight thermal flash across the whole city skyline
    this.addFlash(x, y + 35 * p, z, 280 * p, [1.0, 0.92, 0.72], 24.0, 1.6);
    this.addFlash(x, y + 95 * p, z, 240 * p, [1.0, 0.54, 0.14], 16.0, 5.2);

    // Incandescent rising nuclear fireball dome
    this.spawnFireball(x, y + 14 * p, z, 8.0, 36.0 * p, [1.0, 0.88, 0.45], 11.5, 1.8);
    this.spawnFireball(x, y + 34 * p, z, 6.0, 28.0 * p, [1.0, 0.48, 0.1], 9.0, 2.8);

    // Immediate base-surge + rising stem + mushroom-head seed plumes so the cloud looms fast
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      this.spawnSmoke(
        x + Math.cos(a) * 18 * p, y + 26 * p, z + Math.sin(a) * 18 * p,
        10 * p, 30 * p, 0.24, rand(26, 36) * p, rand(6.0, 8.0),
        [0.36, 0.19, 0.12], 2.5,
      );
    }
    this.spawnSmoke(x, y + 16 * p, z, 9 * p, 22 * p, 0.25, 22 * p, 6.5, [0.3, 0.17, 0.12], 2.6);

    // Double supersonic Mach-stem shockwave rings racing across city blocks
    this.spawnRing(x, Math.max(1.5, y + 1.5), z, 5.0, 110 * p, [1.0, 0.92, 0.7], 8.0, 1.7, 3.0);
    this.spawnRing(x, Math.max(8.0, y + 18.0), z, 4.0, 78 * p, [1.0, 0.56, 0.16], 6.5, 1.4, 2.6);
    if (this.onBlast) this.onBlast([x, y, z], r * 2.4, 52 * Math.sqrt(p), false);

    // Radial blast wave: hurl all nearby toppling skyscraper chunks & debris outward!
    for (const c of this.chunks) {
      const dx = c.pos[0] - x, dz = c.pos[2] - z;
      const dist = Math.hypot(dx, dz) || 1;
      if (dist < r * 3.4) {
        const push = clamp((r * 3.4 - dist) * 0.42, 4, 24);
        c.vel[0] += (dx / dist) * push;
        c.vel[1] += rand(3, 10);
        c.vel[2] += (dz / dist) * push;
        // Tilt top away from ground zero
        c.omega[0] += (dz / dist) * 0.9;
        c.omega[2] -= (dx / dist) * 0.9;
      }
    }

    this.spawnBurst(x, y + 4.0, z, true, 12, 55, 0.28, [1.0, 0.88, 0.48], 8.0, 1.7);
    this.spawnRubble(x, y + 5.0, z, 18, 36 * Math.sqrt(p), 1.3 * Math.sqrt(p));

    // Street-level firestorm ring around ground zero
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + rand(-0.2, 0.2);
      const fr = rand(0.45, 1.05) * r;
      this.spawnFire(x + Math.cos(a) * fr, 0.2, z + Math.sin(a) * fr, rand(4.5, 7.2) * Math.sqrt(p), rand(7.0, 11.0), false);
    }

    // Launch timed rising mushroom-cloud simulation!
    this.nukes.push({
      x, y: Math.max(1.0, y), z,
      power: p,
      age: 0,
      life: 6.2,
      stemT: 0,
      capT: 0,
      wilsonDone: false,
    });
  }

  // ------------------------------------------------------------------ per-frame update
  update(dt) {
    this.time += dt;
    this.shake = Math.max(0, this.shake - dt * 2.8);

    // 1. Beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      b.age += dt;
      if (b.age >= b.life) this.beams.splice(i, 1);
    }

    // 2. Missiles / projectiles
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      if (m.delay > 0) { m.delay -= dt; continue; }
      m.t += dt / m.dur;
      const u = clamp(m.t, 0, 1);
      const o = 1 - u;
      m.pos[0] = o * o * m.p0[0] + 2 * o * u * m.p1[0] + u * u * m.p2[0];
      m.pos[1] = o * o * m.p0[1] + 2 * o * u * m.p1[1] + u * u * m.p2[1];
      m.pos[2] = o * o * m.p0[2] + 2 * o * u * m.p1[2] + u * u * m.p2[2];
      m.smokeT -= dt;
      if (m.smokeT <= 0 && m.kind !== 'singularity' && m.kind !== 'nuke') {
        m.smokeT = 0.065;
        this.spawnSmoke(m.pos[0], m.pos[1], m.pos[2], 0.8, 3.4, 0.12, 1.2, 1.4, [0.28, 0.24, 0.26], 0.25);
      }
      if (m.t >= 1) {
        this.missiles.splice(i, 1);
        if (m.kind === 'missile') this._detonateMissile(m.p2);
        else if (m.kind === 'singularity') this._spawnSingularity(m.p2);
        else if (m.kind === 'thermite') this._detonateThermite(m.p2);
        else if (m.kind === 'nuke') this._detonateNuke(m.p2);
      }
    }

    // 2b. Rising thermonuclear mushroom clouds (towering stem + billowing under-lit cap + Wilson ring)
    for (let i = this.nukes.length - 1; i >= 0; i--) {
      const n = this.nukes[i];
      n.age += dt;
      if (n.age >= n.life) { this.nukes.splice(i, 1); continue; }
      const p = n.power;
      const k = clamp(n.age / n.life, 0, 1);
      const capY = n.y + (40 + 165 * Math.sqrt(k)) * p;
      const capR = (18 + 46 * Math.sqrt(k)) * p;

      // Wilson condensation ring expanding around the rising stem at ~0.45s
      if (!n.wilsonDone && n.age > 0.45) {
        n.wilsonDone = true;
        this.spawnRing(n.x, n.y + 108 * p, n.z, 14 * p, 58 * p, [1.0, 0.92, 0.78], 5.5, 2.4, 2.8);
      }

      // Rising incandescent core & stem smoke puffs
      n.stemT -= dt;
      if (n.stemT <= 0 && n.age < 5.0) {
        n.stemT = 0.24;
        const sy = n.y + rand(8, Math.max(16, (capY - n.y) * 0.82));
        this.spawnSmoke(
          n.x + rand(-6, 6) * p, sy, n.z + rand(-6, 6) * p,
          8.0 * p, 19.0 * p, 0.24, rand(18, 28) * p, rand(4.8, 6.8),
          [0.3, 0.17, 0.12], 2.1 * (1 - k * 0.65),
        );
        if (n.age < 3.0) {
          this.spawnFireball(
            n.x + rand(-8, 8) * p, capY - 8 * p, n.z + rand(-8, 8) * p,
            8.0 * p, 24.0 * p, [1.0, 0.52, 0.12], 8.0 * (1 - k * 0.75), 1.15,
          );
        }
      }

      // Billowing mushroom cap torus plumes expanding outward above the skyline
      n.capT -= dt;
      if (n.capT <= 0 && n.age < 5.4) {
        n.capT = 0.18;
        const a = Math.random() * Math.PI * 2;
        const rad = rand(0.32, 1.0) * capR;
        this.spawnSmoke(
          n.x + Math.cos(a) * rad, capY + rand(-8, 12) * p, n.z + Math.sin(a) * rad,
          12.0 * p, 34.0 * p, 0.24, rand(5.0, 10.0) * p, rand(5.8, 8.8),
          [0.38, 0.2, 0.13], 2.4 * (1 - k * 0.55),
        );
      }
    }

    // 3. Singularities (pull debris into vortex, then implode)
    for (let i = this.singularities.length - 1; i >= 0; i--) {
      const s = this.singularities[i];
      s.age += dt;
      s.ringT -= dt;
      s.ripT -= dt;
      if (s.ringT <= 0) {
        s.ringT = 0.22;
        this.spawnRing(s.x, s.y, s.z, s.radius * 1.15, 0.8, [0.68, 0.25, 1.0], 5.0, 0.36, 1.3);
      }
      if (s.ripT <= 0) {
        s.ripT = 0.32;
        if (this.onCarve) {
          this.onCarve(
            [s.x + rand(-5, 5), Math.max(0.5, s.y + rand(-4, 4)), s.z + rand(-5, 5)],
            4.5 * this.power,
            'sphere',
          );
        }
        this.spawnRubble(s.x + rand(-7, 7), Math.max(1.5, s.y + rand(-3, 6)), s.z + rand(-7, 7), 4, 8, 0.9);
      }
      // Pull nearby debris, cars, props & pedestrians inward with tangential swirl!
      if (this.onBlast) this.onBlast([s.x, s.y, s.z], s.radius, 38 * dt, true);
      for (const d of this.debris) {
        const dx = s.x - d.x, dy = s.y - d.y, dz = s.z - d.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < s.radius * 2.8 && dist > 0.6) {
          const pull = (46 * dt) / Math.max(2.0, dist * 0.22);
          d.vx += (dx / dist) * pull - (dz / dist) * pull * 0.45;
          d.vy += (dy / dist) * pull + 14 * dt;
          d.vz += (dz / dist) * pull + (dx / dist) * pull * 0.45;
        }
      }
      if (s.age >= s.life) {
        this.singularities.splice(i, 1);
        this._detonateSingularity(s);
      }
    }

    // 4. Shockwave rings
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      if (r.age >= r.life) this.rings.splice(i, 1);
    }

    // 5. Fireballs
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const f = this.fireballs[i];
      f.age += dt;
      if (f.age >= f.life) this.fireballs.splice(i, 1);
    }

    // 5b. Collapsing rigid-body building chunks (gravity, toppling torque & ground shattering)
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      c.age += dt;
      if (c.age >= c.life) {
        if (c.isLiveSdf) this.rigDirty = true;
        this.chunks.splice(i, 1);
        continue;
      }
      c.vel[1] -= 26.0 * dt;
      c.pos[0] += c.vel[0] * dt;
      c.pos[1] += c.vel[1] * dt;
      c.pos[2] += c.vel[2] * dt;
      integrateQuat(c.q, c.omega[0], c.omega[1], c.omega[2], dt);

      // Find all corners penetrating the ground plane (including carved street craters!)
      let minPen = 0;
      let hitCount = 0;
      let cx = 0, cy = 0, cz = 0;
      for (const lc of c.corners) {
        const w = qrotVec(c.q, lc);
        const wx = c.pos[0] + w[0];
        const wy = c.pos[1] + w[1];
        const wz = c.pos[2] + w[2];
        const gy = this.groundY(wx, wz);
        const pen = wy - gy;
        if (pen < 0) {
          if (pen < minPen) minPen = pen;
          cx += w[0]; cy += w[1]; cz += w[2];
          hitCount++;
        }
      }

      if (hitCount > 0) {
        c.pos[1] -= minPen;
        const r = [cx / hitCount, cy / hitCount - minPen, cz / hitCount];
        const rotV = cross3(c.omega, r);
        const vx = c.vel[0] + rotV[0];
        const vy = c.vel[1] + rotV[1];
        const vz = c.vel[2] + rotV[2];

        if (vy < 0) {
          const imp = -vy;
          // Normal contact impulse with real angular torque (r x n) so tilted towers topple flat!
          const rxn = cross3(r, [0, 1, 0]);
          const angTerm = (rxn[0] * rxn[0] + rxn[1] * rxn[1] + rxn[2] * rxn[2]) * c.invI;
          const restitution = imp > 4.0 ? 0.16 : 0.0;
          const jn = (-(1 + restitution) * vy) / (c.invM + angTerm);
          c.vel[1] += jn * c.invM;
          c.omega[0] += rxn[0] * jn * c.invI;
          c.omega[1] += rxn[1] * jn * c.invI;
          c.omega[2] += rxn[2] * jn * c.invI;

          // Coulomb ground friction at the contact point (makes bottom edge catch & pitch over!)
          const vt = Math.hypot(vx, vz);
          if (vt > 0.05) {
            const tx = -vx / vt, tz = -vz / vt;
            const rxt = cross3(r, [tx, 0, tz]);
            const angT = (rxt[0] * rxt[0] + rxt[1] * rxt[1] + rxt[2] * rxt[2]) * c.invI;
            const jt = Math.min(vt / (c.invM + angT), jn * 0.65);
            c.vel[0] += tx * jt * c.invM;
            c.vel[2] += tz * jt * c.invM;
            c.omega[0] += rxt[0] * jt * c.invI;
            c.omega[1] += rxt[1] * jt * c.invI;
            c.omega[2] += rxt[2] * jt * c.invI;
          }

          // Hard crash into the street: dust cloud, shockwave, camera shake, shatter!
          if (imp > 9.5) {
            const hitPos = [c.pos[0] + r[0], 0.4, c.pos[2] + r[2]];
            c.hits++;
            c.em *= 0.55;
            c.dmg = clamp(c.dmg + 0.3, 0, 0.95);
            this.addShake(clamp(imp * Math.sqrt(c.mass) * 0.015, 0.35, 2.2));
            if (this.sound && !this._audio.sample('city_collapse', clamp(imp * 0.032, 0.45, 0.95), 0.45, rand(0.86, 1.06), 180)) {
              this._audio.boom(clamp(imp * 0.018, 0.16, 0.44), 0.95, rand(55, 88));
            }
            const dustR = clamp(c.radius * 0.95, 5.0, 16.0);
            this.spawnRing(hitPos[0], 0.4, hitPos[2], 1.5, dustR * 1.9, [0.85, 0.62, 0.38], 2.4, 0.75, 1.5);
            if (this.onBlast) this.onBlast(hitPos, dustR * 1.5, clamp(imp * 1.3, 12, 32), false);
            this.spawnRubble(hitPos[0], 1.5, hitPos[2], Math.min(10, 4 + Math.floor(c.radius * 0.4)), rand(12, 22), 0.9);
            this.spawnBurst(hitPos[0], 1.0, hitPos[2], true, 9, 22, 0.14, [1.0, 0.7, 0.3], 5.0, 0.95);
            for (let k = 0; k < 3; k++) {
              this.spawnSmoke(
                hitPos[0] + rand(-dustR * 0.45, dustR * 0.45), 1.6, hitPos[2] + rand(-dustR * 0.45, dustR * 0.45),
                2.8, dustR * 1.15, 0.2, rand(2.5, 5.5), rand(4.5, 7.5), [0.22, 0.2, 0.23], 0.15,
              );
            }
            if (c.canSplit && imp > 13.0) {
              this.chunks.splice(i, 1);
              this._shatterChunk(c, hitPos, imp);
              continue;
            }
          }
        }

        // Damping while sliding/resting on asphalt
        c.vel[0] *= Math.max(0, 1 - 2.6 * dt);
        c.vel[2] *= Math.max(0, 1 - 2.6 * dt);
        c.omega[0] *= Math.max(0, 1 - 2.2 * dt);
        c.omega[1] *= Math.max(0, 1 - 2.8 * dt);
        c.omega[2] *= Math.max(0, 1 - 2.2 * dt);
        if (Math.hypot(c.vel[0], c.vel[1], c.vel[2]) < 0.7 && Math.hypot(c.omega[0], c.omega[1], c.omega[2]) < 0.18) {
          c.settled += dt;
        } else {
          c.settled = 0;
        }
      } else {
        c.settled = 0;
        // Optional gentle deflection off adjacent standing buildings while falling
        if (this.onChunkHit && c.age > 0.25) {
          const push = this.onChunkHit(c.pos, c.radius * 0.55);
          if (push) {
            c.vel[0] += push[0] * 14 * dt;
            c.vel[2] += push[2] * 14 * dt;
            c.omega[0] += push[2] * 1.4 * dt;
            c.omega[2] -= push[0] * 1.4 * dt;
          }
        }
      }
    }

    // 6. Rigid-body rubble chunks
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.age += dt;
      if (d.age >= d.life) { this.debris.splice(i, 1); continue; }
      d.vy -= 24.0 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      const minY = this.groundY(d.x, d.z) + Math.min(d.h[0], d.h[1], d.h[2]) * 0.85;
      if (d.y < minY) {
        d.y = minY;
        if (Math.abs(d.vy) > 2.2) {
          d.vy = -d.vy * 0.34;
          d.vx *= 0.68;
          d.vz *= 0.68;
          d.wx *= 0.72; d.wy *= 0.72; d.wz *= 0.72;
        } else {
          d.vy = 0;
          d.vx *= Math.max(0, 1 - 6.0 * dt);
          d.vz *= Math.max(0, 1 - 6.0 * dt);
          d.wx *= Math.max(0, 1 - 6.0 * dt);
          d.wy *= Math.max(0, 1 - 6.0 * dt);
          d.wz *= Math.max(0, 1 - 6.0 * dt);
        }
      }
      integrateQuat(d.q, d.wx, d.wy, d.wz, dt);
    }

    // 7. Fires (thermite continues melting downward!)
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.age += dt;
      if (f.age >= f.life) { this.fires.splice(i, 1); continue; }
      f.smokeT -= dt;
      if (f.smokeT <= 0) {
        f.smokeT = rand(0.45, 0.9);
        this.spawnSmoke(
          f.x + rand(-1.2, 1.2), f.y + f.scale * 0.8, f.z + rand(-1.2, 1.2),
          1.4, 6.2, 0.14, rand(3.5, 6.0), rand(2.6, 4.2), [0.13, 0.11, 0.13], 0.22,
        );
      }
      if (f.thermite) {
        f.burnT -= dt;
        if (f.burnT <= 0) {
          f.burnT = rand(0.9, 1.35);
          f.y = Math.max(0.15, f.y - 3.3);
          const r = 4.2 * this.power;
          if (this.onCarve) this.onCarve([f.x, f.y, f.z], r, 'sphere');
          this.addCrater(f.x, f.y, f.z, r * 0.85);
          this.spawnBurst(f.x, f.y + 0.5, f.z, true, 7, 14, 0.12, [1.0, 0.78, 0.28], 6.0, 0.85);
        }
      }
    }

    // 8. Ballistic bursts
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dt;
      if (b.age >= b.life) this.bursts.splice(i, 1);
    }

    // 9. Volumetric smoke
    for (let i = this.smoke.length - 1; i >= 0; i--) {
      const s = this.smoke[i];
      s.age += dt;
      if (s.age >= s.life) { this.smoke.splice(i, 1); continue; }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      s.vy *= Math.max(0.2, 1 - 0.35 * dt);
    }

    // 10. Transient dynamic point lights
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const l = this.flashes[i];
      l.age += dt;
      if (l.age >= l.life) this.flashes.splice(i, 1);
    }
  }

  // ------------------------------------------------------------------ GPU buffer packing
  pack(camPos, extraPack) {
    const lb = this.lightBuf;
    this._packNA = 0;
    this._packNL = 0;
    this._packCamX = camPos[0];
    this._packCamY = camPos[1];
    this._packCamZ = camPos[2];

    const pushActor = this._pushActorFn;
    const pushLight = this._pushLightFn;

    // Reserve slots at the tail for smoke plumes (shader walks backward from nActors - 1)
    const maxNonSmoke = MAX_ACTORS - Math.min(this.smoke.length, 34);
    this._packMaxNonSmoke = maxNonSmoke;

    // Beams (type 14)
    for (const b of this.beams) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(b.age / b.life, 0, 1);
      const rad = b.r0 + (b.r1 - b.r0) * (k * k);
      const em = b.em * (1 - k * 0.85);
      pushActor(
        b.a[0], b.a[1], b.a[2], 14,
        0, b.phase, 1, 0,
        b.col[0], b.col[1], b.col[2], em,
        rad, 0, 0, 0,
        b.e[0], b.e[1], b.e[2], 0,
        0, 0, 0, 0,
      );
      pushLight(b.e[0], b.e[1] + 2.5, b.e[2], 48, b.col, em * 0.85);
    }

    // Active singularities (type 4 pulsing orb)
    for (const s of this.singularities) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(s.age / s.life, 0, 1);
      const sc = (2.8 + 4.8 * k) * (1 + 0.14 * Math.sin(this.time * 28));
      pushActor(
        s.x, s.y - 1.1 * sc, s.z, 4,
        0, this.time * 8, sc, 0,
        0.72, 0.25, 1.0, 5.5 + 4.0 * k,
        0, 0, 0.28 * sc + 1.0, 1.1 * sc,
        0, 0, 0, 0,
        0, 0, 0, 0,
      );
      pushLight(s.x, s.y, s.z, 45 + 30 * k, LIGHT_SINGULARITY, 5.5 + 5.0 * k);
    }

    // Missiles & projectiles (type 4 glowing warheads)
    for (const m of this.missiles) {
      if (m.delay > 0 || this._packNA >= maxNonSmoke) continue;
      const sc = m.kind === 'nuke' ? 4.4 : m.kind === 'singularity' ? 3.2 : 2.0;
      pushActor(
        m.pos[0], m.pos[1] - 1.1 * sc, m.pos[2], 4,
        0, this.time * 12, sc, 0,
        m.col[0], m.col[1], m.col[2], m.kind === 'nuke' ? 8.5 : 5.5,
        0, 0, 0.25 * sc + 0.8, 1.1 * sc,
        0, 0, 0, 0,
        0, 0, 0, 0,
      );
      pushLight(m.pos[0], m.pos[1], m.pos[2], m.kind === 'nuke' ? 52 : 24, m.col, m.kind === 'nuke' ? 6.5 : 3.2);
    }

    // Active rising nuclear mushroom-cloud internal core lights (under-lights the cap & stem!)
    for (const n of this.nukes) {
      const k = clamp(n.age / n.life, 0, 1);
      const capY = n.y + (40 + 165 * Math.sqrt(k)) * n.power;
      const fade = (1 - k * 0.75);
      pushLight(n.x, capY - 10 * n.power, n.z, 210 * n.power, LIGHT_NUKE_CAP, 14.0 * fade);
      pushLight(n.x, n.y + 18 * n.power, n.z, 130 * n.power, LIGHT_NUKE_STEM, 9.0 * fade);
    }

    // Fireballs (type 11)
    for (const f of this.fireballs) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(f.age / f.life, 0, 1);
      const ease = 1 - (1 - k) * (1 - k);
      const r = f.r0 + (f.r1 - f.r0) * ease;
      const em = f.em * (1 - k) * (1 - k * 0.4);
      pushActor(
        f.x, f.y, f.z, 11,
        0, 0, 1.0, 0,
        f.col[0], f.col[1], f.col[2], em,
        r, 0, r * 1.18 + 0.5, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
      );
    }

    // Shockwave rings (type 5)
    for (const r of this.rings) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(r.age / r.life, 0, 1);
      const ease = 1 - (1 - k) * (1 - k);
      const rad = (r.r0 + (r.r1 - r.r0) * ease) / r.scale;
      const em = r.em * (1 - k);
      pushActor(
        r.x, r.y, r.z, 5,
        0, 0, r.scale, 0,
        r.col[0], r.col[1], r.col[2], em,
        rad, 1.0, (rad + 0.35) * r.scale + 0.5, 0.12 * r.scale,
        0, 0, 0, 0,
        0, 0, 0, 0,
      );
    }

    // Flames (type 9)
    for (const f of this.fires) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(f.age / f.life, 0, 1);
      const fade = k > 0.72 ? (1 - k) / 0.28 : 1;
      const sc = f.scale * (0.4 + 0.6 * fade) * (0.9 + 0.14 * Math.sin(this.time * 13 + f.phase));
      pushActor(
        f.x, f.y, f.z, 9,
        0, f.phase, sc, 0,
        f.col[0], f.col[1], f.col[2], f.em * fade,
        0, 0, 0.72 * sc + 0.4, 0.55 * sc,
        0, 0, 0, 0,
        0, 0, 0, 0,
      );
      pushLight(f.x, f.y + sc * 0.9, f.z, 22 + sc * 4.5, f.col, 2.8 * fade * (0.85 + 0.2 * Math.sin(this.time * 17 + f.phase)));
    }

    // Ballistic spark & rubble bursts (type 12 / 13)
    for (const b of this.bursts) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(b.age / b.life, 0, 1);
      const br = Math.min(75, Math.max(b.speed * b.age, 4.9 * b.age * b.age) + b.sz * 2.5 + 2.5);
      pushActor(
        b.x, b.y, b.z, b.sparks ? 12 : 13,
        b.seed, b.age, 1.0, 0,
        b.col[0], b.col[1], b.col[2], b.em * (1 - k),
        b.count, b.speed, br, 0,
        Math.max(0.2, b.y), b.sz, b.mat, 0,
        0, 0, 0, 0,
      );
    }

    // Pack live-SDF collapsing building primitives into rig buffer whenever topology changed
    let rigUpdated = false;
    if (this.rigDirty) {
      this.packRigChunks();
      rigUpdated = true;
    }

    // Collapsing building chunks: live-SDF assemblies (sh=17) OR painted-voxel compound slabs (mat=9)
    for (const c of this.chunks) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(c.age / c.life, 0, 1);
      const shrink = k > 0.88 ? Math.max(0.05, (1 - k) / 0.12) : 1.0;
      if (c.isLiveSdf) {
        if (c.slot < 0) continue;
        const br = (c.radius + 0.25) * shrink;
        pushActor(
          c.pos[0], c.pos[1], c.pos[2], 8,
          c.slot, c.seed, shrink, 0,
          c.accentCol[0], c.accentCol[1], c.accentCol[2], c.em * shrink,
          17, c.dmg, br, c.cutY,
          c.q[0], c.q[1], c.q[2], c.q[3],
          c.halfExt[0] * shrink, c.halfExt[1] * shrink, c.halfExt[2] * shrink, 17,
        );
        if (c.em > 0.45) {
          pushLight(c.pos[0], c.pos[1], c.pos[2], 24 + c.radius, c.accentCol, c.em * 0.7 * shrink);
        }
        continue;
      }
      for (const b of c.boxes) {
        if (this._packNA >= maxNonSmoke) break;
        const wOff = qrotVec(c.q, b.off);
        const wx = c.pos[0] + wOff[0];
        const wy = c.pos[1] + wOff[1];
        const wz = c.pos[2] + wOff[2];
        const hx = b.h[0] * shrink, hy = b.h[1] * shrink, hz = b.h[2] * shrink;
        const br = Math.hypot(hx, hy, hz) + 0.15;
        pushActor(
          wx, wy, wz, 8,
          b.style, b.seed, 1.0, 0,
          b.col[0], b.col[1], b.col[2], c.em * shrink,
          3, c.dmg, br, 0,
          c.q[0], c.q[1], c.q[2], c.q[3],
          hx, hy, hz, 9,
        );
      }
      if (c.em > 0.55 && c.boxes.length) {
        pushLight(c.pos[0], c.pos[1], c.pos[2], 24 + c.radius, c.boxes[0].col, c.em * 0.75 * shrink);
      }
    }

    // Living city entities (driving cars, physics street props, walking pedestrians)
    if (extraPack) extraPack(pushActor, pushLight, this._canPushFn);

    // Rigid-body tumbling rubble (type 8)
    for (const d of this.debris) {
      if (this._packNA >= maxNonSmoke) break;
      const k = clamp(d.age / d.life, 0, 1);
      const shrink = k > 0.82 ? Math.max(0.05, (1 - k) / 0.18) : 1.0;
      const hx = d.h[0] * shrink, hy = d.h[1] * shrink, hz = d.h[2] * shrink;
      const br = Math.hypot(hx, hy, hz) + 0.15;
      pushActor(
        d.x, d.y, d.z, 8,
        0, 0, 1.0, 0,
        d.col[0], d.col[1], d.col[2], d.em * shrink,
        d.shape, d.dmg, br, 0,
        d.q[0], d.q[1], d.q[2], d.q[3],
        hx, hy, hz, d.mat,
      );
    }

    // Smoke plumes MUST BE PACKED LAST (shader walks backward from nActors - 1)
    for (const s of this.smoke) {
      if (this._packNA >= MAX_ACTORS) break;
      const k = clamp(s.age / s.life, 0, 1);
      const r = s.r0 + (s.r1 - s.r0) * Math.sqrt(k);
      const env = Math.sin(clamp(k * Math.PI, 0, Math.PI));
      const dens = s.density * env;
      if (dens < 0.004) continue;
      pushActor(
        s.x, s.y, s.z, 10,
        0, s.phase, 1.0, 0,
        s.col[0], s.col[1], s.col[2], dens,
        0, 0, r, 0,
        s.glow * (1 - k), 0, 0, 0,
        0, 0, 0, 0,
      );
    }

    // Transient flash lights
    for (const f of this.flashes) {
      const k = clamp(f.age / f.life, 0, 1);
      pushLight(f.x, f.y, f.z, f.r, f.col, f.intensity * (1 - k) * (1 - k));
    }

    // Sort dynamic lights by visual impact & pack up to MAX_DLIGHTS (zero allocation)
    const nCand = this._packNL;
    const nl = Math.min(nCand, MAX_DLIGHTS);
    const tmp = this._lightTmp;
    if (nCand <= 8 && nCand <= MAX_DLIGHTS) {
      const nFloats = nCand * DLIGHT_FLOATS;
      for (let i = 0; i < nFloats; i++) lb[i] = tmp[i];
    } else {
      const idx = this._lightIdx;
      sortLightIdxDesc(idx, this._lightScore, nCand);
      for (let i = 0; i < nl; i++) {
        const so = idx[i] * DLIGHT_FLOATS, doff = i * DLIGHT_FLOATS;
        lb[doff] = tmp[so]; lb[doff + 1] = tmp[so + 1];
        lb[doff + 2] = tmp[so + 2]; lb[doff + 3] = tmp[so + 3];
        lb[doff + 4] = tmp[so + 4]; lb[doff + 5] = tmp[so + 5];
        lb[doff + 6] = tmp[so + 6]; lb[doff + 7] = tmp[so + 7];
      }
    }

    // Pack craters when dirty
    const craterDirty = this.craterDirty;
    if (craterDirty) {
      const nc = Math.min(this.craters.length, MAX_CRATERS);
      for (let i = 0; i < nc; i++) {
        const c = this.craters[i];
        const o = i * DLIGHT_FLOATS;
        this.craterBuf[o] = c.x;
        this.craterBuf[o + 1] = c.y;
        this.craterBuf[o + 2] = c.z;
        this.craterBuf[o + 3] = c.r;
        this.craterBuf[o + 4] = c.t;
        this.craterBuf[o + 5] = 0;
        this.craterBuf[o + 6] = 0;
        this.craterBuf[o + 7] = 0;
      }
      this.craterDirty = false;
    }

    return {
      nActors: this._packNA,
      nLights: nl,
      nCraters: Math.min(this.craters.length, MAX_CRATERS),
      craterDirty,
      rigUpdated,
    };
  }
}
