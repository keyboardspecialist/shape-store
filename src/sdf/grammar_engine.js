// Unified 3D Scope + Typed Socket + Scoped-CSG Shape Grammar Engine for SHAPE//FORGE & SHAPE//DESCENT.
// Provides:
//   - Full 3D oriented scopes (pos + YXZ quaternion frame + size + bone/slot inheritance)
//   - CGA operations in 3D: translate, rotate, scale, split(abs/rel/rep), repeat, comp (6 faces)
//   - Scoped CSG groups (local solid + subtract without leaking into unrelated assemblies)
//   - Typed 3D Sockets & cross-category recursive attachment snapping (e.g. Blade bayonet on Firearm,
//     Plasma Turret on Car roof, Companion Orb on Armor, Holo Scope on Top Rail)
//   - Declarative JSON recipe evaluation returning { prims, sockets, tree, stats }

import { eulerToQuat, quatMul, quatRot } from './rig.js';

const RAD2DEG = 180 / Math.PI;

export function quatToEulerYXZ(q) {
  const [x, y, z, w] = q;
  // Rotation matrix elements for R = Ry(yaw) * Rx(pitch) * Rz(roll)
  const r00 = 1 - 2 * (y * y + z * z);
  const r02 = 2 * (x * z + w * y);
  const r10 = 2 * (x * y + w * z);
  const r11 = 1 - 2 * (x * x + z * z);
  const r12 = 2 * (y * z - w * x);
  const r20 = 2 * (x * z - w * y);
  const r22 = 1 - 2 * (x * x + y * y);

  const sinX = Math.max(-1, Math.min(1, -r12));
  const rx = Math.asin(sinX);
  let ry, rz;
  if (Math.abs(Math.cos(rx)) > 1e-5) {
    ry = Math.atan2(r02, r22);
    rz = Math.atan2(r10, r11);
  } else {
    ry = Math.atan2(-r20, r00);
    rz = 0;
  }
  const clean = (v) => (Math.abs(v) < 1e-4 ? 0 : +v.toFixed(2));
  return [clean(rx * RAD2DEG), clean(ry * RAD2DEG), clean(rz * RAD2DEG)];
}

export const SPLIT = {
  abs: (size, fn) => ({ k: 'abs', size, fn }),
  rel: (weight, fn) => ({ k: 'rel', size: weight, fn }),
  rep: (size, fn) => ({ k: 'rep', size, fn }),
};

const AXIS_IDX = { x: 0, y: 1, z: 2 };

export class SdfContext {
  constructor(palette, seed = 1337) {
    this.palette = palette;
    this.seed = seed >>> 0;
    this.prims = [];
    this.sockets = [];
    this.tree = { id: 'root', label: 'Assembly', kind: 'root', children: [] };
    this._idCtr = 0;
    this._groupCtr = 0;
  }

  uid(prefix = 'p') {
    return `${prefix}_${++this._idCtr}`;
  }
}

export class SdfScope {
  constructor(ctx, opts = {}) {
    this.ctx = ctx;
    this.pos = opts.pos ? opts.pos.slice() : [0, 0, 0];
    this.quat = opts.quat ? opts.quat.slice() : [0, 0, 0, 1];
    this.size = opts.size ? opts.size.slice() : [1, 1, 1];
    this.scale = opts.scale ?? 1.0;
    this.bone = opts.bone ?? 0;
    this.slot = opts.slot ?? 5;
    this.mirror = !!opts.mirror;
    this.palette = opts.palette || ctx.palette;
    this.useClassTint = !!opts.useClassTint;
    this.pattern = opts.pattern || 'none';
    this.texId = opts.texId || '';
    this.texScale = opts.texScale ?? 5.0;
    this.node = opts.node || ctx.tree;
    this.prefix = opts.prefix || '';
    this.groupId = opts.groupId || 0;
  }

  derive(patch = {}) {
    return new SdfScope(this.ctx, {
      pos: patch.pos || this.pos,
      quat: patch.quat || this.quat,
      size: patch.size || this.size,
      scale: patch.scale ?? this.scale,
      bone: patch.bone ?? this.bone,
      slot: patch.slot ?? this.slot,
      mirror: patch.mirror ?? this.mirror,
      palette: patch.palette || this.palette,
      useClassTint: patch.useClassTint ?? this.useClassTint,
      pattern: patch.pattern ?? this.pattern,
      texId: patch.texId ?? this.texId,
      texScale: patch.texScale ?? this.texScale,
      node: patch.node || this.node,
      prefix: patch.prefix ?? this.prefix,
      groupId: patch.groupId ?? this.groupId,
    });
  }

  localPoint(x, y, z) {
    const r = quatRot(this.quat, [x * this.scale, y * this.scale, z * this.scale]);
    return [this.pos[0] + r[0], this.pos[1] + r[1], this.pos[2] + r[2]];
  }

  translate(x = 0, y = 0, z = 0) {
    return this.derive({ pos: this.localPoint(x, y, z) });
  }

  rotate(rx = 0, ry = 0, rz = 0) {
    const dq = eulerToQuat(rx, ry, rz);
    return this.derive({ quat: quatMul(this.quat, dq) });
  }

  scaled(s) {
    return this.derive({ scale: this.scale * s });
  }

  resize(w, h, d) {
    return this.derive({
      size: [w ?? this.size[0], h ?? this.size[1], d ?? this.size[2]],
    });
  }

  with(patch) {
    return this.derive(patch);
  }

  // CGA 3D axis split centered on the scope's bounding box [-size/2, +size/2]
  split(axis, parts) {
    const ax = AXIS_IDX[axis] ?? 0;
    const total = this.size[ax];
    let absSum = 0;
    let relSum = 0;
    for (const p of parts) {
      if (p.k === 'abs') absSum += p.size;
      else relSum += p.k === 'rel' ? p.size : 1;
    }
    let sc = 1;
    let rem = total - absSum;
    if (rem < 0) {
      sc = absSum > 0 ? total / absSum : 0;
      rem = 0;
    }
    let cursor = -total * 0.5;
    for (const p of parts) {
      if (p.k === 'abs') {
        const len = p.size * sc;
        if (len > 1e-4 && p.fn) {
          const off = [0, 0, 0];
          off[ax] = cursor + len * 0.5;
          const sz = this.size.slice();
          sz[ax] = len;
          p.fn(this.translate(off[0], off[1], off[2]).resize(sz[0], sz[1], sz[2]));
        }
        cursor += len;
      } else if (p.k === 'rel') {
        const len = relSum > 0 ? (rem * p.size) / relSum : 0;
        if (len > 1e-4 && p.fn) {
          const off = [0, 0, 0];
          off[ax] = cursor + len * 0.5;
          const sz = this.size.slice();
          sz[ax] = len;
          p.fn(this.translate(off[0], off[1], off[2]).resize(sz[0], sz[1], sz[2]));
        }
        cursor += len;
      } else {
        const share = relSum > 0 ? rem / relSum : 0;
        const n = Math.max(1, Math.round(share / Math.max(1e-3, p.size)));
        const len = share / n;
        for (let i = 0; i < n; i++) {
          if (len > 1e-4 && p.fn) {
            const off = [0, 0, 0];
            off[ax] = cursor + (i + 0.5) * len;
            const sz = this.size.slice();
            sz[ax] = len;
            p.fn(this.translate(off[0], off[1], off[2]).resize(sz[0], sz[1], sz[2]), i, n);
          }
        }
        cursor += share;
      }
    }
    return this;
  }

  repeat(axis, count, fn) {
    const ax = AXIS_IDX[axis] ?? 0;
    const n = Math.max(1, count | 0);
    const len = this.size[ax] / n;
    for (let i = 0; i < n; i++) {
      const off = [0, 0, 0];
      off[ax] = -this.size[ax] * 0.5 + (i + 0.5) * len;
      const sz = this.size.slice();
      sz[ax] = len;
      fn(this.translate(off[0], off[1], off[2]).resize(sz[0], sz[1], sz[2]), i, n);
    }
    return this;
  }

  // 3D 6-face scope decomposition (+z outward on each face)
  comp(map) {
    const [w, h, d] = this.size;
    const faces = {
      front:  { off: [0, 0,  d * 0.5], rot: [0, 0, 0],     sz: [w, h, 0.02] },
      back:   { off: [0, 0, -d * 0.5], rot: [0, 180, 0],   sz: [w, h, 0.02] },
      right:  { off: [ w * 0.5, 0, 0], rot: [0, 90, 0],    sz: [d, h, 0.02] },
      left:   { off: [-w * 0.5, 0, 0], rot: [0, -90, 0],   sz: [d, h, 0.02] },
      top:    { off: [0,  h * 0.5, 0], rot: [-90, 0, 0],   sz: [w, d, 0.02] },
      bottom: { off: [0, -h * 0.5, 0], rot: [90, 0, 0],    sz: [w, d, 0.02] },
    };
    for (const [k, def] of Object.entries(faces)) {
      const fn = map[k] || (k !== 'top' && k !== 'bottom' ? map.sides : null);
      if (fn) {
        fn(
          this.translate(def.off[0], def.off[1], def.off[2])
            .rotate(def.rot[0], def.rot[1], def.rot[2])
            .resize(def.sz[0], def.sz[1], def.sz[2]),
          k
        );
      }
    }
    return this;
  }

  // Local CSG assembly group: isolates subtract/smoothSub ops to solids in this group!
  group(name, fn) {
    const gid = ++this.ctx._groupCtr;
    const gNode = { id: `grp_${gid}`, label: name, kind: 'group', children: [] };
    this.node.children.push(gNode);
    const startIdx = this.ctx.prims.length;
    const childScope = this.derive({ node: gNode, groupId: gid });
    fn(childScope);
    // Ensure subtractive cutters inside this group target their local solids cleanly
    const added = this.ctx.prims.slice(startIdx);
    const solids = added.filter((p) => p.op !== 'subtract' && p.op !== 'smoothSub');
    if (solids.length === 1) {
      for (const p of added) {
        if (p.op === 'subtract' || p.op === 'smoothSub') p.scope = 'prev';
      }
    }
    return this;
  }

  // Emit a 3D SDF primitive transformed by this scope's 3D frame
  emit(id, name, opts = {}) {
    const lp = opts.pos || [0, 0, 0];
    const lr = opts.rot || [0, 0, 0];
    const sz = opts.size || [this.size[0] * 0.5, this.size[1] * 0.5, this.size[2] * 0.5];
    const worldPos = this.localPoint(lp[0], lp[1], lp[2]);
    const localQ = eulerToQuat(lr[0] || 0, lr[1] || 0, lr[2] || 0);
    const worldQ = quatMul(this.quat, localQ);
    const worldRot = quatToEulerYXZ(worldQ);
    const s = this.scale;
    const pal = this.palette;
    const round = (opts.round ?? 0.008) * s;
    const pid = this.prefix ? `${this.prefix}_${id}` : id;
    const pr = {
      id: pid,
      name,
      bone: opts.bone ?? this.bone,
      shape: opts.shape || 'box',
      op: opts.op || 'union',
      scope: opts.scope || 'all',
      smoothK: (opts.smoothK ?? 0.02) * s,
      mirrorX: opts.mirrorX !== undefined ? !!opts.mirrorX : this.mirror,
      pos: worldPos.map((v) => +v.toFixed(4)),
      rot: worldRot,
      size: [+(sz[0] * s).toFixed(4), +(sz[1] * s).toFixed(4), +(sz[2] * s).toFixed(4)],
      round: +round.toFixed(4),
      slot: opts.slot ?? this.slot,
      color: opts.color || pal.body,
      metal: opts.metal ?? 0.65,
      rough: opts.rough ?? 0.3,
      emit: opts.emit ?? 0,
      emitColor: opts.emitColor || pal.glow,
      useClassTint: opts.useClassTint !== undefined ? !!opts.useClassTint : this.useClassTint,
      pattern: opts.pattern ?? this.pattern,
      texId: opts.texId ?? this.texId,
      texScale: opts.texScale ?? this.texScale,
    };
    this.ctx.prims.push(pr);
    this.node.children.push({ id: pid, label: name, kind: 'prim', shape: pr.shape, op: pr.op });
    return pr;
  }

  // Declare a typed 3D Socket (attachment port) exported by this assembly
  socket(name, opts = {}) {
    const lp = opts.pos || [0, 0, 0];
    const lr = opts.rot || [0, 0, 0];
    const worldPos = this.localPoint(lp[0], lp[1], lp[2]);
    const localQ = eulerToQuat(lr[0] || 0, lr[1] || 0, lr[2] || 0);
    const worldQ = quatMul(this.quat, localQ);
    const worldRot = quatToEulerYXZ(worldQ);
    const fullName = this.prefix ? `${this.prefix}.${name}` : name;
    const sock = {
      name: fullName,
      shortName: name,
      label: opts.label || name.replace(/_/g, ' '),
      bone: opts.bone ?? this.bone,
      slot: opts.slot ?? this.slot,
      pos: worldPos.map((v) => +v.toFixed(4)),
      rot: worldRot,
      quat: worldQ,
      scale: (opts.scale ?? 1.0) * this.scale,
      accepts: Array.isArray(opts.accepts) ? opts.accepts : [opts.accepts || 'any'],
      defaultModule: opts.defaultModule || '',
      meta: opts.meta || null,
    };
    this.ctx.sockets.push(sock);
    this.node.children.push({ id: `sock_${fullName}`, label: `◈ ${sock.label}`, kind: 'socket', accepts: sock.accepts });
    return sock;
  }
}

// =====================================================================
// MODULAR SOCKET ATTACHMENT LIBRARY (Cross-Category Composable Parts)
// Every module builds in its own local mount frame (mount origin = [0,0,0])
// and can itself declare nested child sockets!
// =====================================================================
export const ATTACHMENT_MODULES = {
  // ---- Optics (mount on top_rail) ----
  optic_holo: {
    id: 'optic_holo', name: 'Holo Red-Dot Sight', tags: ['optic', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.group('Holo Optic', (g) => {
        g.emit('base', 'Optic Housing', { shape: 'box', pos: [0, 0.022, 0], size: [0.022, 0.024, 0.048], round: 0.005, color: pal.trim, metal: 0.72, rough: 0.28 });
        g.emit('cut', 'Optic Window Cut', { shape: 'box', op: 'subtract', scope: 'prev', pos: [0, 0.026, 0], size: [0.015, 0.016, 0.06], round: 0.002 });
      });
      sc.emit('dot', 'Holo Reticle', { shape: 'sphere', pos: [0, 0.026, 0], size: [0.006, 0.006, 0.006], round: 0, color: pal.body, emit: p.glow ?? 2.6, emitColor: pal.glow });
    },
  },
  optic_scope: {
    id: 'optic_scope', name: 'Sniper Telemetry Scope', tags: ['optic', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('mount', 'Scope Risers', { shape: 'box', pos: [0, 0.014, 0], size: [0.016, 0.016, 0.065], round: 0.003, color: pal.body, metal: 0.75, rough: 0.32 });
      sc.emit('tube', 'Scope Barrel', { shape: 'cylinder', pos: [0, 0.042, 0.01], rot: [90, 0, 0], size: [0.024, 0.125, 0.024], round: 0.004, color: pal.trim, metal: 0.82, rough: 0.22 });
      sc.emit('lens', 'Front Objective Glow', { shape: 'cylinder', pos: [0, 0.042, 0.136], rot: [90, 0, 0], size: [0.019, 0.006, 0.019], round: 0.001, color: pal.body, emit: p.glow ?? 2.2, emitColor: pal.glow });
    },
  },
  optic_smartlink: {
    id: 'optic_smartlink', name: 'Smart-Link Rangefinder', tags: ['optic', 'roof_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('pod', 'Smartlink Box', { shape: 'box', pos: [0, 0.024, 0], size: [0.032, 0.022, 0.056], round: 0.006, color: pal.body, metal: 0.78, rough: 0.26, pattern: 'circuit' });
      sc.emit('sensor', 'Dual Optical Lens', { shape: 'cylinder', mirrorX: true, pos: [0.014, 0.024, 0.056], rot: [90, 0, 0], size: [0.009, 0.008, 0.009], round: 0.001, color: pal.body, emit: p.glow ?? 2.8, emitColor: pal.glow });
      sc.emit('ant', 'Uplink Mast', { shape: 'capsule', pos: [0.024, 0.072, -0.025], size: [0.005, 0.04, 0.005], round: 0, color: pal.metal, metal: 0.9, rough: 0.2 });
    },
  },

  // ---- Muzzles (mount on muzzle) ----
  muzzle_suppressor: {
    id: 'muzzle_suppressor', name: 'Stealth Suppressor', tags: ['muzzle', 'any'],
    build(sc) {
      const pal = sc.palette;
      sc.emit('can', 'Suppressor Tube', { shape: 'cylinder', pos: [0, 0, 0.085], rot: [90, 0, 0], size: [0.026, 0.09, 0.026], round: 0.003, color: pal.trim, metal: 0.72, rough: 0.34, pattern: 'carbon' });
      sc.socket('tip', { label: 'Suppressor Tip', pos: [0, 0, 0.175], accepts: ['muzzle'] });
    },
  },
  muzzle_comp: {
    id: 'muzzle_comp', name: 'Slotted Compensator', tags: ['muzzle', 'any'],
    build(sc) {
      const pal = sc.palette;
      sc.group('Compensator', (g) => {
        g.emit('body', 'Brake Block', { shape: 'box', pos: [0, 0, 0.036], size: [0.028, 0.026, 0.042], round: 0.005, color: pal.trim, metal: 0.86, rough: 0.24 });
        g.emit('port', 'Gas Port Cut', { shape: 'box', op: 'subtract', scope: 'prev', pos: [0, 0.004, 0.038], size: [0.045, 0.011, 0.022], round: 0.002 });
      });
    },
  },
  muzzle_rail_prongs: {
    id: 'muzzle_rail_prongs', name: 'Accelerator Rail Prongs', tags: ['muzzle', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('prongs', 'Plasma Prongs', { shape: 'box', mirrorX: true, pos: [0.028, 0, 0.075], size: [0.009, 0.028, 0.09], round: 0.003, color: pal.metal, metal: 0.88, rough: 0.2, emit: (p.glow ?? 2.2) * 0.55, emitColor: pal.glow });
      sc.emit('arc', 'Muzzle Core', { shape: 'box', pos: [0, 0, 0.07], size: [0.008, 0.008, 0.075], round: 0.002, color: pal.body, emit: p.glow ?? 2.8, emitColor: pal.glow });
    },
  },

  // ---- Underbarrel / Cross-Class Weapon Attachments (mount on underbarrel) ----
  ub_bayonet: {
    id: 'ub_bayonet', name: 'Plasma Bayonet (Blade Hybrid)', tags: ['underbarrel', 'muzzle', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('lug', 'Bayonet Mount', { shape: 'box', pos: [0, -0.008, 0.02], size: [0.016, 0.014, 0.045], round: 0.004, color: pal.trim, metal: 0.82, rough: 0.28 });
      sc.emit('blade', 'Bayonet Steel', { shape: 'box', pos: [0, -0.026, 0.20], size: [0.007, 0.024, 0.17], round: 0.003, color: pal.metal, metal: 0.94, rough: 0.16, pattern: 'brushed' });
      sc.emit('edge', 'Plasma Edge', { shape: 'box', pos: [0, -0.048, 0.21], size: [0.004, 0.006, 0.165], round: 0.002, color: pal.body, emit: p.glow ?? 2.6, emitColor: pal.glow });
    },
  },
  ub_grenade: {
    id: 'ub_grenade', name: 'Underbarrel Grenade Launcher', tags: ['underbarrel', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('tube', '40mm Launcher Tube', { shape: 'cylinder', pos: [0, -0.032, 0.06], rot: [90, 0, 0], size: [0.026, 0.115, 0.026], round: 0.004, color: pal.body, metal: 0.74, rough: 0.32, pattern: 'hazard' });
      sc.emit('grip', 'Launcher Foregrip', { shape: 'box', pos: [0, -0.064, -0.01], rot: [-12, 0, 0], size: [0.018, 0.035, 0.022], round: 0.005, color: pal.trim, metal: 0.4, rough: 0.5 });
      sc.emit('ind', 'Armed Indicator', { shape: 'box', pos: [0, -0.032, 0.15], size: [0.028, 0.006, 0.012], round: 0.002, color: pal.body, emit: p.glow ?? 2.2, emitColor: pal.glow });
    },
  },
  ub_laser: {
    id: 'ub_laser', name: 'Tactical Laser + Foregrip', tags: ['underbarrel', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('pod', 'Laser Module', { shape: 'box', pos: [0, -0.018, 0.03], size: [0.018, 0.014, 0.05], round: 0.004, color: pal.trim, metal: 0.72, rough: 0.3 });
      sc.emit('grip', 'Angled Foregrip', { shape: 'capsule', pos: [0, -0.062, -0.01], rot: [16, 0, 0], size: [0.014, 0.042, 0.014], round: 0, color: pal.body, metal: 0.3, rough: 0.58, pattern: 'grip' });
      sc.emit('emitter', 'Laser Diode', { shape: 'sphere', pos: [0, -0.018, 0.084], size: [0.007, 0.007, 0.007], round: 0, color: pal.body, emit: p.glow ?? 3.2, emitColor: pal.glow });
    },
  },

  // ---- Magazines (mount on mag_well) ----
  mag_plasma_cell: {
    id: 'mag_plasma_cell', name: 'Overcharged Plasma Cell', tags: ['mag', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('frame', 'Cell Cage', { shape: 'box', pos: [0, -0.048, 0], size: [0.024, 0.056, 0.03], round: 0.005, color: pal.trim, metal: 0.8, rough: 0.28 });
      sc.emit('core', 'Plasma Core', { shape: 'cylinder', pos: [0, -0.048, 0], size: [0.018, 0.046, 0.018], round: 0.003, color: pal.body, emit: p.glow ?? 3.0, emitColor: pal.glow });
    },
  },
  mag_drum: {
    id: 'mag_drum', name: 'High-Cap Drum Mag', tags: ['mag', 'any'],
    build(sc) {
      const pal = sc.palette;
      sc.emit('drum', 'Drum Housing', { shape: 'cylinder', pos: [0, -0.052, 0], rot: [90, 0, 0], size: [0.072, 0.042, 0.072], round: 0.008, color: pal.trim, metal: 0.68, rough: 0.34, pattern: 'panels' });
    },
  },

  // ---- Headgear Crests (mount on crest_mount) ----
  crest_horns: {
    id: 'crest_horns', name: 'Oni Cyber Horns', tags: ['crest', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('horns', 'Oni Horns', { shape: 'capsule', mirrorX: true, pos: [0.095, 0.035, 0.02], rot: [-26, 0, -34], size: [0.018, 0.095, 0.018], round: 0, color: pal.trim, metal: 0.62, rough: 0.22, emit: p.glow ?? 2.6, emitColor: pal.glow });
    },
  },
  crest_halo: {
    id: 'crest_halo', name: 'Neural Halo Ring', tags: ['crest', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('halo', 'Neural Halo', { shape: 'torus', pos: [0, 0.055, 0], size: [0.16, 0.015, 0.015], round: 0, color: pal.body, metal: 0.5, rough: 0.16, emit: p.glow ?? 3.0, emitColor: pal.glow });
    },
  },
  crest_mohawk: {
    id: 'crest_mohawk', name: 'Sensor Fin Crest', tags: ['crest', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('fin', 'Sensor Fin', { shape: 'box', pos: [0, 0.045, -0.01], size: [0.016, 0.055, 0.135], round: 0.008, color: pal.trim, metal: 0.8, rough: 0.24, emit: (p.glow ?? 2.2) * 0.65, emitColor: pal.glow });
    },
  },
  crest_antennas: {
    id: 'crest_antennas', name: 'Twin Comms Antennas', tags: ['crest', 'roof_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('ants', 'Twin Antennas', { shape: 'capsule', mirrorX: true, pos: [0.11, 0.055, -0.02], rot: [-14, 0, -8], size: [0.011, 0.11, 0.011], round: 0, color: pal.metal, metal: 0.85, rough: 0.22 });
      sc.emit('tips', 'Beacon Tips', { shape: 'sphere', mirrorX: true, pos: [0.125, 0.16, -0.045], size: [0.014, 0.014, 0.014], round: 0, color: pal.body, emit: p.glow ?? 2.6, emitColor: pal.glow });
    },
  },

  // ---- Back / Shoulder / Companion Modules (mount on back_mount, shoulder_mount) ----
  back_thrusters: {
    id: 'back_thrusters', name: 'Twin Jump Thrusters', tags: ['back_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('pods', 'Thruster Pods', { shape: 'cylinder', mirrorX: true, pos: [0.11, 0.02, -0.06], rot: [12, 0, 0], size: [0.062, 0.16, 0.062], round: 0.01, color: pal.metal, metal: 0.85, rough: 0.25 });
      sc.emit('nozzles', 'Plasma Nozzles', { shape: 'sphere', mirrorX: true, pos: [0.11, -0.14, -0.09], size: [0.045, 0.045, 0.045], round: 0, color: pal.body, emit: (p.glow ?? 2.4) * 1.2, emitColor: pal.glow });
    },
  },
  back_capacitor: {
    id: 'back_capacitor', name: 'Twin-Cell Capacitor Pack', tags: ['back_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('pack', 'Capacitor Chassis', { shape: 'box', pos: [0, 0, -0.06], size: [0.18, 0.21, 0.085], round: 0.024, color: pal.body, metal: 0.72, rough: 0.3, pattern: 'panels' });
      sc.emit('cells', 'Energy Cells', { shape: 'cylinder', mirrorX: true, pos: [0.08, 0, -0.14], size: [0.036, 0.15, 0.036], round: 0.008, color: pal.body, emit: p.glow ?? 2.6, emitColor: pal.glow });
    },
  },
  back_scabbard: {
    id: 'back_scabbard', name: 'Diagonal Cyber Scabbard', tags: ['back_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('sheath', 'Katana Sheath', { shape: 'capsule', pos: [0, -0.04, -0.04], rot: [0, 0, 28], size: [0.025, 0.39, 0.025], round: 0, color: pal.trim, metal: 0.72, rough: 0.3 });
      sc.emit('trim', 'Sheath Neon', { shape: 'box', pos: [0.16, 0.26, -0.04], rot: [0, 0, 28], size: [0.028, 0.02, 0.028], round: 0.004, color: pal.body, emit: p.glow ?? 2.2, emitColor: pal.glow });
    },
  },
  shoulder_gyro_orb: {
    id: 'shoulder_gyro_orb', name: 'Companion Gyro Drone Orb', tags: ['shoulder_mount', 'roof_mount', 'surface_top', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('orb', 'Companion Core', { shape: 'sphere', pos: [0, 0.18, 0], size: [0.08, 0.08, 0.08], round: 0, color: pal.body, emit: (p.glow ?? 2.5) * 1.1, emitColor: pal.glow });
      sc.emit('ring', 'Gyro Gimbal Ring', { shape: 'torus', pos: [0, 0.18, 0], rot: [32, 0, 22], size: [0.135, 0.013, 0.013], round: 0, color: pal.metal, metal: 0.88, rough: 0.2, emit: (p.glow ?? 2.5) * 0.5, emitColor: pal.glow });
    },
  },

  // ---- Vehicle / Prop Roof & Surface Modules (Cross-Class Hybrids!) ----
  roof_turret: {
    id: 'roof_turret', name: 'Twin Plasma Roof Turret', tags: ['roof_mount', 'surface_top', 'back_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('pedestal', 'Turret Ring', { shape: 'cylinder', pos: [0, 0.06, 0], size: [0.22, 0.06, 0.22], round: 0.01, color: pal.trim, metal: 0.82, rough: 0.28 });
      sc.emit('housing', 'Turret Pod', { shape: 'box', pos: [0, 0.18, -0.02], size: [0.19, 0.11, 0.22], round: 0.025, color: pal.body, metal: 0.78, rough: 0.26, pattern: 'hex' });
      sc.emit('barrels', 'Twin Plasma Barrels', { shape: 'cylinder', mirrorX: true, pos: [0.085, 0.19, 0.34], rot: [90, 0, 0], size: [0.026, 0.28, 0.026], round: 0.004, color: pal.metal, metal: 0.92, rough: 0.18 });
      sc.emit('sensor', 'Target Eye', { shape: 'sphere', pos: [0, 0.22, 0.20], size: [0.042, 0.042, 0.042], round: 0, color: pal.body, emit: p.glow ?? 3.0, emitColor: pal.glow });
      sc.socket('muzzle', { label: 'Turret Muzzle', pos: [0, 0.19, 0.62], accepts: ['muzzle'] });
    },
  },
  roof_lightbar: {
    id: 'roof_lightbar', name: 'Patrol Strobe Lightbar', tags: ['roof_mount', 'surface_top', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('rail', 'Lightbar Frame', { shape: 'box', pos: [0, 0.04, 0], size: [0.46, 0.028, 0.07], round: 0.008, color: pal.body, metal: 0.75, rough: 0.28 });
      sc.emit('cyan_pod', 'Cyan Strobe', { shape: 'box', pos: [-0.26, 0.075, 0], size: [0.17, 0.036, 0.06], round: 0.01, color: pal.body, emit: p.glow ?? 3.2, emitColor: [0.04, 0.85, 1.0], useClassTint: false });
      sc.emit('red_pod', 'Crimson Strobe', { shape: 'box', pos: [0.26, 0.075, 0], size: [0.17, 0.036, 0.06], round: 0.01, color: pal.body, emit: p.glow ?? 3.2, emitColor: [1.0, 0.15, 0.3], useClassTint: false });
    },
  },
  roof_holo_sign: {
    id: 'roof_holo_sign', name: 'Holo Emitter Fin', tags: ['roof_mount', 'surface_top', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.emit('emitter', 'Projector Base', { shape: 'box', pos: [0, 0.04, 0], size: [0.28, 0.04, 0.12], round: 0.01, color: pal.trim, metal: 0.8, rough: 0.28 });
      sc.emit('holo', 'Holo Banner', { shape: 'box', pos: [0, 0.34, 0], size: [0.36, 0.24, 0.018], round: 0.008, color: pal.body, emit: p.glow ?? 2.8, emitColor: pal.glow, pattern: 'circuit' });
    },
  },
  top_crate: {
    id: 'top_crate', name: 'Stacked Supply Crate', tags: ['surface_top', 'roof_mount', 'any'],
    build(sc, p) {
      const pal = sc.palette;
      sc.group('Stacked Crate', (g) => {
        g.emit('box', 'Cargo Case', { shape: 'box', pos: [0, 0.16, 0], size: [0.22, 0.16, 0.18], round: 0.018, color: pal.trim, metal: 0.65, rough: 0.36, pattern: 'panels' });
        g.emit('cut', 'Lid Groove', { shape: 'box', op: 'smoothSub', scope: 'prev', smoothK: 0.008, pos: [0, 0.22, 0.17], size: [0.14, 0.04, 0.03], round: 0.004 });
      });
      sc.emit('latch', 'Crate Latch', { shape: 'box', pos: [0, 0.22, 0.18], size: [0.06, 0.018, 0.012], round: 0.003, color: pal.body, emit: p.glow ?? 2.0, emitColor: pal.glow });
      sc.socket('surface_top', { label: 'Crate Top', pos: [0, 0.32, 0], accepts: ['surface_top', 'roof_mount'] });
    },
  },
};

export const ATTACHMENT_LIST = Object.values(ATTACHMENT_MODULES);

export function compatibleModulesForSocket(socket) {
  if (!socket) return ATTACHMENT_LIST;
  const acc = socket.accepts || ['any'];
  if (acc.includes('any')) return ATTACHMENT_LIST;
  return ATTACHMENT_LIST.filter((m) => m.tags.some((t) => acc.includes(t)));
}

// Recursively apply declarative attachment map onto exported sockets
export function applyAttachments(ctx, attachments, getPalFn, depth = 0) {
  if (!attachments || depth > 4) return;
  const pending = Object.entries(attachments);
  for (const [sockName, cfg] of pending) {
    if (!cfg || !cfg.moduleId) continue;
    const mod = ATTACHMENT_MODULES[cfg.moduleId];
    if (!mod) continue;
    const sock = ctx.sockets.find((s) => s.name === sockName || s.shortName === sockName);
    if (!sock) continue;
    const pal = cfg.palette && getPalFn ? getPalFn(cfg.palette) : ctx.palette;
    const off = cfg.offset || [0, 0, 0];
    const rot = cfg.rot || [0, 0, 0];
    const scVal = cfg.scale ?? 1.0;
    const attNode = { id: `att_${sockName}`, label: `${sock.label} → ${mod.name}`, kind: 'attachment', moduleId: mod.id, children: [] };
    ctx.tree.children.push(attNode);
    const scope = new SdfScope(ctx, {
      pos: sock.pos,
      quat: sock.quat,
      scale: sock.scale * scVal,
      bone: sock.bone,
      slot: sock.slot,
      palette: pal,
      useClassTint: cfg.useClassTint ?? true,
      node: attNode,
      prefix: `att_${sockName.replace(/[^a-zA-Z0-9_]/g, '_')}`,
    })
      .translate(off[0] || 0, off[1] || 0, off[2] || 0)
      .rotate(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    mod.build(scope, cfg);
    if (cfg.attachments) {
      applyAttachments(ctx, cfg.attachments, getPalFn, depth + 1);
    }
  }
}
