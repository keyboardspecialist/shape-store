// Shared Runtime GPU-Driven SDF Rig, Skeleton, IK, Animation & Packer
// Used by BOTH SHAPE//FORGE (sdf-studio.html) and SHAPE//DESCENT (src/levels/main.js).
import { buildFromGrammar } from './grammar.js';
//
// Packed GPU primitive format: 4 vec4f (16 floats = 64 bytes) per primitive:
//   v0: (pos.x, pos.y, pos.z, flagsAsFloat)
//       flags u32:
//         bits  0..2  : shape (0=box, 1=sphere, 2=capsule, 3=cylinder, 4=torus, 5=cone, 6=hexPrism, 7=volume)
//         bits  3..5  : op    (0=union, 1=smooth, 2=subtract, 3=smoothSub, 4=intersect, 5=smoothInt)
//         bit   6     : mirrorX
//         bit   7     : useTint
//         bits  8..10 : slot (0..7)
//         bit   11    : inGroup (1 = apply op to local group accumulator instead of global res)
//         bits 12..19 : origIdx (0..255, source index in rig.prims for editor picking/selection)
//         bits 20..23 : pattern (0=none, 1=carbon, 2=brushed, 3=hex, 4=panels, 5=circuit, 6=hazard, 7=grip, 8=camo, 9=damascus, 10=worn)
//         bits 24..28 : texSlot (0=none, 1..31 = layer+1 in 2D triplanar texture array)
//         bits 29..31 : texScaleCode (0..7 -> [1.5, 3, 5, 8, 12, 18, 28, 44])
//   v1: invQuat (x, y, z, w) — transforms query point into primitive local space with zero trig!
//   v2: (size.x, size.y, size.z, roundOrVolSlot)
//   v3: (albedoMetalU32_as_f32, emitRoughU32_as_f32, emitStrength, smoothK)

export const PATTERNS = [
  'none', 'carbon', 'brushed', 'hex', 'panels',
  'circuit', 'hazard', 'grip', 'camo', 'damascus', 'worn',
];
export const PATTERN_ID = Object.fromEntries(PATTERNS.map((s, i) => [s, i]));
export const PATTERN_LABELS = {
  none: 'Solid PBR',
  carbon: 'Carbon Fiber',
  brushed: 'Brushed Titanium',
  hex: 'Hex Cyber-Mesh',
  panels: 'Armor Panels',
  circuit: 'Circuit Traces (Glow)',
  hazard: 'Hazard Stripes',
  grip: 'Diamond Grip Knurl',
  camo: 'Digital Camo',
  damascus: 'Damascus Ripple',
  worn: 'Battle-Worn Steel',
};
export const TEX_SCALES = [1.5, 3.0, 5.0, 8.0, 12.0, 18.0, 28.0, 44.0];

export function nearestScaleCode(scale = 5.0) {
  let best = 2, bestD = 1e9;
  for (let i = 0; i < TEX_SCALES.length; i++) {
    const d = Math.abs(TEX_SCALES[i] - scale);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

export const SHAPES = ['box', 'sphere', 'capsule', 'cylinder', 'torus', 'cone', 'prism', 'volume'];
export const SHAPE_ID = Object.fromEntries(SHAPES.map((s, i) => [s, i]));

export const OPS = ['union', 'smooth', 'subtract', 'smoothSub', 'intersect', 'smoothInt'];
export const OP_ID = Object.fromEntries(OPS.map((s, i) => [s, i]));
export const OP_LABELS = {
  union: 'Union',
  smooth: 'Smooth Union',
  subtract: 'Subtract',
  smoothSub: 'Smooth Subtract',
  intersect: 'Intersect',
  smoothInt: 'Smooth Intersect',
};

export const SCOPES = ['all', 'prev', 'bone'];
export const SCOPE_LABELS = {
  all: 'All Above',
  prev: 'Previous Part Only',
  bone: 'Same Bone Only',
};

export const SLOTS = [
  'Body',    // 0
  'Head',    // 1
  'Armor',   // 2
  'Arms',    // 3
  'Legs',    // 4
  'Weapon',  // 5
  'Offhand', // 6
  'Kit',     // 7
];

export const STANDARD_BONES = [
  { id: 'root',      name: 'Root',       parent: -1, pos: [0, 0.0, 0] },
  { id: 'pelvis',    name: 'Pelvis',     parent: 0,  pos: [0, 0.93, 0] },
  { id: 'torso',     name: 'Torso',      parent: 1,  pos: [0, 1.28, 0.01] },
  { id: 'head',      name: 'Head',       parent: 2,  pos: [0, 1.66, 0.01] },
  { id: 'shoulderL', name: 'Shoulder L', parent: 2,  pos: [-0.27, 1.40, 0] },
  { id: 'elbowL',    name: 'Elbow L',    parent: 4,  pos: [-0.30, 1.14, -0.04] },
  { id: 'handL',     name: 'Hand L',     parent: 5,  pos: [-0.32, 0.88, 0.06] },
  { id: 'shoulderR', name: 'Shoulder R', parent: 2,  pos: [0.27, 1.40, 0] },
  { id: 'elbowR',    name: 'Elbow R',    parent: 7,  pos: [0.30, 1.14, -0.04] },
  { id: 'handR',     name: 'Hand R',     parent: 8,  pos: [0.32, 0.88, 0.06] },
  { id: 'hipL',      name: 'Hip L',      parent: 1,  pos: [-0.115, 0.92, 0] },
  { id: 'kneeL',     name: 'Knee L',     parent: 10, pos: [-0.12, 0.50, 0.06] },
  { id: 'footL',     name: 'Foot L',     parent: 11, pos: [-0.13, 0.08, 0] },
  { id: 'hipR',      name: 'Hip R',      parent: 1,  pos: [0.115, 0.92, 0] },
  { id: 'kneeR',     name: 'Knee R',     parent: 13, pos: [0.12, 0.50, 0.06] },
  { id: 'footR',     name: 'Foot R',     parent: 14, pos: [0.13, 0.08, 0] },
];

export const BONE_MIRROR_MAP = {
  shoulderL: 'shoulderR', shoulderR: 'shoulderL',
  elbowL: 'elbowR', elbowR: 'elbowL',
  handL: 'handR', handR: 'handL',
  hipL: 'hipR', hipR: 'hipL',
  kneeL: 'kneeR', kneeR: 'kneeL',
  footL: 'footR', footR: 'footL',
};

// Runtime GPU dynBuf slot layout (appended cleanly to dynBuf after SHMASK_V4=2194)
export const RIG_HDR_V4 = 2196;     // 68 slots x 2 vec4f = 136 vec4f (2196..2331)
export const RIG_MAX_SLOTS = 68;
export const RIG_PRIM_V4 = 2332;    // 512 prims x 4 vec4f = 2048 vec4f (2332..4379)
export const RIG_MAX_PRIMS = 512;
export const RIG_TOTAL_V4 = RIG_PRIM_V4 + RIG_MAX_PRIMS * 4; // 4380 vec4f

// Slot ranges inside RIG_HDR_V4:
//   0..3   : Active P1..P4 live-posed custom class rigs
//   4..13  : Custom weapon rigs mapped to weapon look gw = 1..10 (in weapon-local space)
//   14..17 : Custom enemy rigs mapped by enemy actor type ty = 0..3
//   18..33 : Custom gear rigs: Head 18..22 (gh 1..5), Body 23..27 (gb 1..5), Offhand 28..33 (go 1..6)
//   34..48 : Custom street prop rigs mapped to propShape 1..15
//   49..64 : Per-player procedural loot grammar rigs (4 players x [weapon, head, body, offhand])
//   65..67 : Custom extended enemy rigs mapped to enemy actor types ty = 15..17 (Server Admin, Thin Client, Stim Junkie)
export const RIG_SLOT_PLAYERS = 0;
export const RIG_SLOT_WEAPONS = 4;
export const RIG_SLOT_ENEMIES = 14;
export const RIG_SLOT_GEAR = 18;
export const RIG_SLOT_PROPS = 34;
export const RIG_SLOT_LOOT = 49;
export const RIG_SLOT_ENEMIES_EXT = 65;

// ---- Math Helpers (Quaternions, Euler, Vector) ----
const DEG2RAD = Math.PI / 180;

export function eulerToQuat(rxDeg = 0, ryDeg = 0, rzDeg = 0) {
  const hx = rxDeg * DEG2RAD * 0.5;
  const hy = ryDeg * DEG2RAD * 0.5;
  const hz = rzDeg * DEG2RAD * 0.5;
  const sx = Math.sin(hx), cx = Math.cos(hx);
  const sy = Math.sin(hy), cy = Math.cos(hy);
  const sz = Math.sin(hz), cz = Math.cos(hz);
  // YXZ order (yaw, pitch, roll) — intuitive for characters & weapons
  return [
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz,
  ];
}

export function quatMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function quatInv(q) {
  const n2 = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3] || 1;
  return [-q[0] / n2, -q[1] / n2, -q[2] / n2, q[3] / n2];
}

export function quatRot(q, v) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const vx = v[0], vy = v[1], vz = v[2];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

export function quatFromTo(a, b) {
  const al = Math.hypot(a[0], a[1], a[2]) || 1;
  const bl = Math.hypot(b[0], b[1], b[2]) || 1;
  const ax = a[0] / al, ay = a[1] / al, az = a[2] / al;
  const bx = b[0] / bl, by = b[1] / bl, bz = b[2] / bl;
  const dot = ax * bx + ay * by + az * bz;
  if (dot < -0.9999) {
    let px = 1, py = 0, pz = 0;
    if (Math.abs(ax) > 0.9) { px = 0; py = 1; pz = 0; }
    const cx = ay * pz - az * py, cy = az * px - ax * pz, cz = ax * py - ay * px;
    const cl = Math.hypot(cx, cy, cz) || 1;
    return [cx / cl, cy / cl, cz / cl, 0];
  }
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
  const qw = 1 + dot;
  const ql = Math.hypot(cx, cy, cz, qw) || 1;
  return [cx / ql, cy / ql, cz / ql, qw / ql];
}

// ---- Bit packing helpers (exact match for WGSL unpack4x8unorm) ----
const _u32View = new Uint32Array(1);
const _f32View = new Float32Array(_u32View.buffer);

export function u32ToF32(u) {
  _u32View[0] = u >>> 0;
  return _f32View[0];
}

export function packRGBA8ToF32(r, g, b, a) {
  const ir = Math.max(0, Math.min(255, Math.round((r || 0) * 255)));
  const ig = Math.max(0, Math.min(255, Math.round((g || 0) * 255)));
  const ib = Math.max(0, Math.min(255, Math.round((b || 0) * 255)));
  const ia = Math.max(0, Math.min(255, Math.round((a || 0) * 255)));
  return u32ToF32((ir | (ig << 8) | (ib << 16) | (ia << 24)) >>> 0);
}

// ---- Forward Kinematics + Optional 2-Bone Analytical IK ----
export function getRigBones(rig) {
  if (rig && Array.isArray(rig.bones) && rig.bones.length) return rig.bones;
  return STANDARD_BONES;
}

export function sampleClipPose(rig, clipName, timeSec) {
  const clip = rig?.clips?.[clipName];
  if (!clip || !clip.keys || !clip.keys.length) return {};
  const keys = [...clip.keys].sort((a, b) => a.t - b.t);
  const dur = Math.max(0.05, clip.dur || 1.0);
  let t = clip.loop !== false ? ((timeSec % dur) + dur) % dur : Math.max(0, Math.min(dur, timeSec));

  if (keys.length === 1) return keys[0].bones || {};

  let k0 = keys[0], k1 = keys[keys.length - 1];
  let span = dur;
  let localT = 0;

  for (let i = 0; i < keys.length; i++) {
    const a = keys[i];
    const b = keys[(i + 1) % keys.length];
    const nextT = i + 1 < keys.length ? b.t : (clip.loop !== false ? dur + b.t : a.t);
    if (i === 0 && t < a.t) {
      if (clip.loop !== false) {
        const last = keys[keys.length - 1];
        k0 = last; k1 = a;
        span = (dur - last.t) + a.t;
        localT = (dur - last.t) + t;
      } else {
        return a.bones || {};
      }
      break;
    }
    if (t >= a.t && t <= nextT) {
      k0 = a; k1 = b;
      span = Math.max(1e-4, nextT - a.t);
      localT = t - a.t;
      break;
    }
    if (i === keys.length - 1) {
      if (clip.loop !== false) {
        k0 = a; k1 = keys[0];
        span = Math.max(1e-4, (dur - a.t) + keys[0].t);
        localT = t - a.t;
      } else {
        return a.bones || {};
      }
    }
  }

  let u = Math.max(0, Math.min(1, localT / Math.max(1e-4, span)));
  const ease = k0.ease || 'smooth';
  if (ease === 'smooth') u = u * u * (3 - 2 * u);
  else if (ease === 'snap') u = 1 - Math.pow(1 - u, 3);
  else if (ease === 'easeIn') u = u * u;

  const out = {};
  const b0 = k0.bones || {};
  const b1 = k1.bones || {};
  const ids = new Set([...Object.keys(b0), ...Object.keys(b1)]);
  for (const id of ids) {
    const p0 = b0[id]?.pos || [0, 0, 0];
    const p1 = b1[id]?.pos || [0, 0, 0];
    const r0 = b0[id]?.rot || [0, 0, 0];
    const r1 = b1[id]?.rot || [0, 0, 0];
    out[id] = {
      pos: [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u, p0[2] + (p1[2] - p0[2]) * u],
      rot: [r0[0] + (r1[0] - r0[0]) * u, r0[1] + (r1[1] - r0[1]) * u, r0[2] + (r1[2] - r0[2]) * u],
    };
  }
  return out;
}

// Compute procedural locomotion/attack pose overrides (for live game blending when a clip isn't authored)
// Uses non-linear anticipation -> quartic whip snap -> damped follow-through acceleration curves!
export function proceduralPose(phase = 0, speed = 0, swing = 0, isGun = false) {
  const sw = Math.sin(phase) * speed;
  const liftL = Math.pow(Math.max(0, Math.cos(phase - 0.35)), 1.35) * speed;
  const liftR = Math.pow(Math.max(0, -Math.cos(phase - 0.35)), 1.35) * speed;
  const bob = (-0.042 * Math.cos(phase * 2) + 0.012 * Math.sin(phase * 2)) * speed;
  const pose = {
    pelvis: { pos: [sw * 0.028, bob, 0], rot: [speed * 5, sw * 9, -sw * 2.5] },
    torso: { pos: [0, 0, 0], rot: [speed * 10, -sw * 13, 0] },
    head: { pos: [0, 0, 0], rot: [-speed * 5, sw * 5, 0] },
    hipL: { pos: [0, 0, 0], rot: [-sw * 38 - liftL * 14, 0, 0] },
    kneeL: { pos: [0, 0, 0], rot: [8 + liftL * 54 + Math.max(0, sw) * 18, 0, 0] },
    hipR: { pos: [0, 0, 0], rot: [sw * 38 - liftR * 14, 0, 0] },
    kneeR: { pos: [0, 0, 0], rot: [8 + liftR * 54 + Math.max(0, -sw) * 18, 0, 0] },
    shoulderL: { pos: [0, 0, 0], rot: [sw * 32, 0, 0] },
    elbowL: { pos: [0, 0, 0], rot: [-24 - Math.max(0, -sw) * 24, 0, 0] },
    shoulderR: { pos: [0, 0, 0], rot: [-sw * 32, 0, 0] },
    elbowR: { pos: [0, 0, 0], rot: [-24 - Math.max(0, sw) * 24, 0, 0] },
  };
  if (swing > 0.01) {
    // Convert countdown (1 -> 0) into forward progress u (0 -> 1)
    const u = Math.max(0, Math.min(1, 1 - swing));
    if (isGun) {
      const kick = Math.exp(-u * 10.5) * Math.min(1, u / 0.06);
      const aim = Math.min(1, (1 - u) * 3.5);
      pose.shoulderR.rot = [-78 * aim - kick * 24, -10 * aim, 0];
      pose.elbowR.rot = [-14 * aim - kick * 10, 0, 0];
      pose.shoulderL.rot = [-58 * aim - kick * 12, 22 * aim, 0];
      pose.elbowL.rot = [-35 * aim, 0, 0];
      pose.torso.rot[0] -= kick * 8;
      pose.torso.rot[1] -= 15 * aim;
    } else {
      const wUp = Math.pow(Math.min(1, u / 0.17), 1.8);
      const tSnap = Math.max(0, Math.min(1, (u - 0.17) / 0.28));
      const snap = 1 - Math.pow(1 - tSnap, 4);
      const rec = 1 - Math.max(0, Math.min(1, (u - 0.58) / 0.42));
      const arc = (-68 * wUp) + (175 + 14 * Math.sin(Math.max(0, (u - 0.45) / 0.55) * Math.PI)) * snap;
      pose.torso.rot[1] += (28 * wUp - 68 * snap) * rec;
      pose.torso.rot[0] += (-8 * wUp + 16 * snap) * rec;
      pose.shoulderR.rot = [-72 - Math.sin(snap * Math.PI) * 28, arc * 0.55, -22];
      pose.elbowR.rot = [-24 + snap * 12, 0, 0];
      pose.shoulderL.rot = [24 * snap, -18 * snap, 0];
    }
  }
  return pose;
}

// Blend two bone pose dictionaries (b overrides/adds onto a by weight w)
export function blendPoses(a, b, w = 1) {
  if (!b || w <= 0) return a || {};
  if (!a || w >= 1) return b;
  const out = {};
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const id of ids) {
    const pa = a[id]?.pos || [0, 0, 0], pb = b[id]?.pos || [0, 0, 0];
    const ra = a[id]?.rot || [0, 0, 0], rb = b[id]?.rot || [0, 0, 0];
    out[id] = {
      pos: [pa[0] + (pb[0] - pa[0]) * w, pa[1] + (pb[1] - pa[1]) * w, pa[2] + (pb[2] - pa[2]) * w],
      rot: [ra[0] + (rb[0] - ra[0]) * w, ra[1] + (rb[1] - ra[1]) * w, ra[2] + (rb[2] - ra[2]) * w],
    };
  }
  return out;
}

// Solve 2-bone analytical IK (e.g. shoulder->elbow->hand or hip->knee->foot)
export function solveTwoBoneIK(rootPos, midRest, endRest, targetPos, poleHint = [0, 0, -1]) {
  const l1 = Math.hypot(midRest[0] - rootPos[0], midRest[1] - rootPos[1], midRest[2] - rootPos[2]) || 0.25;
  const l2 = Math.hypot(endRest[0] - midRest[0], endRest[1] - midRest[1], endRest[2] - midRest[2]) || 0.25;
  const dx = targetPos[0] - rootPos[0], dy = targetPos[1] - rootPos[1], dz = targetPos[2] - rootPos[2];
  const dist = Math.max(0.02, Math.min(l1 + l2 - 0.005, Math.hypot(dx, dy, dz)));
  const dir = [dx / (Math.hypot(dx, dy, dz) || 1), dy / (Math.hypot(dx, dy, dz) || 1), dz / (Math.hypot(dx, dy, dz) || 1)];

  const cosA = Math.max(-1, Math.min(1, (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // Orthogonalize pole hint against dir
  const pd = poleHint[0] * dir[0] + poleHint[1] * dir[1] + poleHint[2] * dir[2];
  let px = poleHint[0] - dir[0] * pd, py = poleHint[1] - dir[1] * pd, pz = poleHint[2] - dir[2] * pd;
  const pl = Math.hypot(px, py, pz) || 1;
  px /= pl; py /= pl; pz /= pl;

  const midPos = [
    rootPos[0] + (dir[0] * cosA + px * sinA) * l1,
    rootPos[1] + (dir[1] * cosA + py * sinA) * l1,
    rootPos[2] + (dir[2] * cosA + pz * sinA) * l1,
  ];
  const endPos = [
    rootPos[0] + dir[0] * dist,
    rootPos[1] + dir[1] * dist,
    rootPos[2] + dir[2] * dist,
  ];
  return { midPos, endPos };
}

// Evaluate world transforms for all bones in the rig
export function evaluateSkeleton(rig, pose = {}) {
  const bones = getRigBones(rig);
  const world = new Array(bones.length);
  for (let i = 0; i < bones.length; i++) {
    const b = bones[i];
    const pEntry = pose[b.id] || {};
    const dp = pEntry.pos || [0, 0, 0];
    const dr = pEntry.rot || [0, 0, 0];
    const localQ = eulerToQuat(dr[0], dr[1], dr[2]);

    if (b.parent < 0 || !world[b.parent]) {
      world[i] = {
        id: b.id,
        pos: [b.pos[0] + dp[0], b.pos[1] + dp[1], b.pos[2] + dp[2]],
        quat: localQ,
      };
    } else {
      const parentB = bones[b.parent];
      const pw = world[b.parent];
      const rel = [
        b.pos[0] - parentB.pos[0] + dp[0],
        b.pos[1] - parentB.pos[1] + dp[1],
        b.pos[2] - parentB.pos[2] + dp[2],
      ];
      const rRel = quatRot(pw.quat, rel);
      world[i] = {
        id: b.id,
        pos: [pw.pos[0] + rRel[0], pw.pos[1] + rRel[1], pw.pos[2] + rRel[2]],
        quat: quatMul(pw.quat, localQ),
      };
    }
  }
  return world;
}

// Build evaluation order resolving 'bone' and 'prev' CSG scopes into flat inGroup flags
function resolveEvalOrder(allPrims) {
  const indexed = [];
  for (let i = 0; i < allPrims.length; i++) {
    if (!allPrims[i].hidden) indexed.push({ pr: allPrims[i], origIdx: i });
  }
  // Check which bones have at least one 'bone'-scoped boolean primitive
  const scopedBones = new Set();
  for (const item of indexed) {
    if (item.pr.scope === 'bone' && (OP_ID[item.pr.op] ?? 0) >= 1) {
      scopedBones.add(item.pr.bone | 0);
    }
  }
  const ordered = [];
  const emittedBones = new Set();

  for (const item of indexed) {
    const bi = item.pr.bone | 0;
    if (scopedBones.has(bi)) {
      if (emittedBones.has(bi)) continue;
      emittedBones.add(bi);
      // Emit all primitives for this bone consecutively in their relative order:
      // first primitive starts a fresh local group, rest operate inside that group!
      let first = true;
      for (const cand of indexed) {
        if ((cand.pr.bone | 0) !== bi) continue;
        const opId = OP_ID[cand.pr.op] ?? 0;
        const isGlobal = cand.pr.scope === 'all' && opId >= 2;
        ordered.push({ pr: cand.pr, origIdx: cand.origIdx, inGroup: !first && !isGlobal });
        first = false;
      }
    } else {
      const opId = OP_ID[item.pr.op] ?? 0;
      const inGroup = item.pr.scope === 'prev' && opId >= 1 && ordered.length > 0;
      ordered.push({ pr: item.pr, origIdx: item.origIdx, inGroup });
    }
  }
  return ordered;
}

// Compute tight bounding sphere of evaluated primitives
export function packRigPrimitives(rig, pose, outF32, startFloat = 0, maxPrims = 128, volSlotMap = null, texSlotMap = null) {
  const bones = evaluateSkeleton(rig, pose);
  const evalList = resolveEvalOrder(rig?.prims || []);
  let count = 0;
  let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;

  for (let i = 0; i < evalList.length && count < maxPrims; i++) {
    const { pr, origIdx, inGroup } = evalList[i];
    const bi = Math.max(0, Math.min(bones.length - 1, (pr.bone | 0)));
    const bw = bones[bi] || { pos: [0, 0, 0], quat: [0, 0, 0, 1] };

    const lp = pr.pos || [0, 0, 0];
    const lr = pr.rot || [0, 0, 0];
    const sz = pr.size || [0.1, 0.1, 0.1];
    const shapeId = SHAPE_ID[pr.shape] ?? 0;
    const volSlot = (shapeId === 7 && volSlotMap && pr.volId && volSlotMap.has(pr.volId))
      ? volSlotMap.get(pr.volId)
      : (shapeId === 7 ? -1 : 0);
    if (shapeId === 7 && volSlot < 0) continue; // skip unbaked/missing volume cleanly
    const rnd = shapeId === 7 ? volSlot : (pr.round || 0);
    const opId = OP_ID[pr.op] ?? 0;
    const mirror = pr.mirrorX ? 1 : 0;
    const useTint = pr.useClassTint ? 1 : 0;
    const slot = Math.max(0, Math.min(7, (pr.slot | 0)));

    const lq = eulerToQuat(lr[0], lr[1], lr[2]);
    const wq = quatMul(bw.quat, lq);
    const iq = quatInv(wq);
    const rPos = quatRot(bw.quat, lp);
    const wx = bw.pos[0] + rPos[0];
    const wy = bw.pos[1] + rPos[1];
    const wz = bw.pos[2] + rPos[2];

    const patId = PATTERN_ID[pr.pattern] ?? 0;
    const texLayer = (texSlotMap && pr.texId && texSlotMap.has(pr.texId)) ? (texSlotMap.get(pr.texId) + 1) : 0;
    const scCode = nearestScaleCode(pr.texScale ?? 5.0);

    const flags = ((shapeId & 7)
      | ((opId & 7) << 3)
      | (mirror << 6)
      | (useTint << 7)
      | ((slot & 7) << 8)
      | ((inGroup ? 1 : 0) << 11)
      | ((origIdx & 0xFF) << 12)
      | ((patId & 15) << 20)
      | ((texLayer & 31) << 24)
      | ((scCode & 7) << 29)) >>> 0;

    const col = pr.color || [0.18, 0.2, 0.24];
    const ecol = pr.emitColor || [0.02, 0.85, 0.91];
    const metal = pr.metal ?? 0.35;
    const rough = pr.rough ?? 0.38;
    const emit = pr.emit ?? 0;
    const smoothK = pr.smoothK ?? 0.04;

    const o = startFloat + count * 16;
    outF32[o + 0] = wx;
    outF32[o + 1] = wy;
    outF32[o + 2] = wz;
    outF32[o + 3] = u32ToF32(flags);

    outF32[o + 4] = iq[0];
    outF32[o + 5] = iq[1];
    outF32[o + 6] = iq[2];
    outF32[o + 7] = iq[3];

    outF32[o + 8] = Math.max(0.004, sz[0] || 0.05);
    outF32[o + 9] = Math.max(0.004, sz[1] || 0.05);
    outF32[o + 10] = Math.max(0.004, sz[2] || 0.05);
    outF32[o + 11] = Math.max(0, rnd);

    outF32[o + 12] = packRGBA8ToF32(col[0], col[1], col[2], metal);
    outF32[o + 13] = packRGBA8ToF32(ecol[0], ecol[1], ecol[2], rough);
    outF32[o + 14] = Math.max(0, emit);
    outF32[o + 15] = Math.max(0.001, smoothK);

    // Expand bounding box for non-subtractive primitives (and keep cutters inside editor bounds too)
    const bevelR = shapeId === 7 ? 0 : rnd;
    const r = Math.hypot(sz[0] || 0.1, sz[1] || 0.1, sz[2] || 0.1) + bevelR + (opId === 1 || opId === 3 || opId === 5 ? smoothK : 0) + 0.06;
    const sx = mirror ? Math.abs(wx) : wx;
    const xlo = mirror ? -sx - r : wx - r;
    const xhi = mirror ? sx + r : wx + r;
    if (xlo < minX) minX = xlo;
    if (xhi > maxX) maxX = xhi;
    if (wy - r < minY) minY = wy - r;
    if (wy + r > maxY) maxY = wy + r;
    if (wz - r < minZ) minZ = wz - r;
    if (wz + r > maxZ) maxZ = wz + r;
    count++;
  }

  let bx = 0, by = 1, bz = 0, br = 0.5;
  if (count > 0 && maxX > minX) {
    bx = (minX + maxX) * 0.5;
    by = (minY + maxY) * 0.5;
    bz = (minZ + maxZ) * 0.5;
    br = Math.hypot(maxX - bx, maxY - by, maxZ - bz) + 0.15;
  }
  return { count, bones, bound: [bx, by, bz, br] };
}

// ---- Optional WGSL Exporter (for baking any rig to standalone shader snippet) ----
export function exportRigToWGSL(rig) {
  const fnName = 'sdf_' + String(rig.id || 'custom').replace(/[^a-zA-Z0-9_]/g, '_');
  const lines = [
    `// Exported from SHAPE//FORGE — ${rig.name || rig.id}`,
    `fn ${fnName}(q: vec3f) -> vec2f {`,
    `  var res = vec2f(1e5, 0.0);`,
  ];
  const bones = evaluateSkeleton(rig, {});
  for (const pr of (rig.prims || [])) {
    if (pr.hidden) continue;
    const bw = bones[pr.bone | 0] || { pos: [0, 0, 0] };
    const px = ((bw.pos[0] + (pr.pos?.[0] || 0))).toFixed(3);
    const py = ((bw.pos[1] + (pr.pos?.[1] || 0))).toFixed(3);
    const pz = ((bw.pos[2] + (pr.pos?.[2] || 0))).toFixed(3);
    const sx = (pr.size?.[0] || 0.1).toFixed(3);
    const sy = (pr.size?.[1] || 0.1).toFixed(3);
    const sz = (pr.size?.[2] || 0.1).toFixed(3);
    const r = (pr.round || 0).toFixed(3);
    const pExpr = pr.mirrorX ? `vec3f(abs(q.x), q.y, q.z) - vec3f(${px}, ${py}, ${pz})` : `q - vec3f(${px}, ${py}, ${pz})`;
    let dExpr = `sdBox(${pExpr}, vec3f(${sx}, ${sy}, ${sz}), ${r})`;
    if (pr.shape === 'sphere') dExpr = `length(${pExpr}) - ${sx}`;
    else if (pr.shape === 'cylinder') dExpr = `sdCyl(${pExpr}, ${sx}, ${sy}) - ${r}`;
    else if (pr.shape === 'capsule') dExpr = `sdSeg(${pExpr}, vec3f(0.0, -${sy}, 0.0), vec3f(0.0, ${sy}, 0.0), ${sx})`;
    else if (pr.shape === 'torus') dExpr = `length(vec2f(length((${pExpr}).xz) - ${sx}, (${pExpr}).y)) - ${sy}`;
    else if (pr.shape === 'prism') dExpr = `sdPrism(${pExpr}, vec3f(${sx}, ${sy}, ${sz}))`;
    if (pr.op === 'subtract') lines.push(`  res.x = max(res.x, -(${dExpr}));`);
    else if (pr.op === 'smoothSub') lines.push(`  { let dd = ${dExpr}; let h = clamp(0.5 - 0.5*(res.x+dd)/${(pr.smoothK||0.04).toFixed(3)}, 0.0, 1.0); res.x = mix(res.x, -dd, h) + ${(pr.smoothK||0.04).toFixed(3)}*h*(1.0-h); }`);
    else if (pr.op === 'intersect') lines.push(`  res.x = max(res.x, ${dExpr});`);
    else if (pr.op === 'smoothInt') lines.push(`  { let dd = ${dExpr}; let h = clamp(0.5 - 0.5*(res.x-dd)/${(pr.smoothK||0.04).toFixed(3)}, 0.0, 1.0); res.x = mix(res.x, dd, h) + ${(pr.smoothK||0.04).toFixed(3)}*h*(1.0-h); }`);
    else if (pr.op === 'smooth') lines.push(`  { let dd = ${dExpr}; let h = clamp(0.5 + 0.5*(res.x-dd)/${(pr.smoothK||0.04).toFixed(3)}, 0.0, 1.0); res = vec2f(mix(res.x, dd, h) - ${(pr.smoothK||0.04).toFixed(3)}*h*(1.0-h), select(res.y, ${(pr.slot||0).toFixed(1)}, dd < res.x)); }`);
    else lines.push(`  res = pmin(res, ${dExpr}, ${(pr.slot || 0).toFixed(1)});`);
  }
  lines.push('  return res;', '}');
  return lines.join('\n');
}

// ---- Starter Presets matching SHAPE//DESCENT's 4 Human Hero Classes, Weapons & Enemies ----
function baseHumanoidPrims(accent, bulk = 1.0, opts = {}) {
  const skin = opts.skin || [0.64, 0.45, 0.35];
  const jacket = opts.jacket || [0.10, 0.09, 0.12];
  const shirt = opts.shirt || [0.045, 0.048, 0.060];
  const pants = opts.pants || [0.058, 0.062, 0.080];
  const boots = opts.boots || [0.085, 0.068, 0.062];
  const handCol = opts.gloves ? [0.065, 0.065, 0.075] : skin;
  return [
    // Sculpted V-taper streetwear jacket (exact outer half-extents for sdBox: round <= min(size))
    { id: 'chest', name: 'Jacket Torso', bone: 2, shape: 'box', op: 'union', smoothK: 0.04, mirrorX: false, pos: [0, 0.04, 0.004], rot: [0, 0, 0], size: [0.195 * bulk, 0.165, 0.115 * bulk], round: 0.055, slot: 0, color: jacket, metal: 0.08, rough: 0.52, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'traps', name: 'Shoulders & Traps', bone: 2, shape: 'capsule', op: 'smooth', smoothK: 0.045, mirrorX: false, pos: [0, 0.145, -0.004], rot: [0, 0, 90], size: [0.074 * bulk, 0.125 * bulk, 0.074], round: 0.0, slot: 0, color: jacket, metal: 0.08, rough: 0.52, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'waist', name: 'Waist', bone: 1, shape: 'box', op: 'smooth', smoothK: 0.045, mirrorX: false, pos: [0, 0.145, 0], rot: [0, 0, 0], size: [0.132 * bulk, 0.145, 0.098 * bulk], round: 0.042, slot: 0, color: jacket, metal: 0.06, rough: 0.54, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'inner_tee', name: 'Inner Undershirt', bone: 2, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.035, 0.096 * bulk], rot: [0, 0, 0], size: [0.058 * bulk, 0.145, 0.028], round: 0.014, slot: 0, color: shirt, metal: 0.02, rough: 0.72, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'lapels', name: 'Jacket Lapels', bone: 2, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.076 * bulk, 0.045, 0.106 * bulk], rot: [0, 0, -9], size: [0.028, 0.140, 0.020], round: 0.008, slot: 7, color: jacket, metal: 0.14, rough: 0.44, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'lapel_piping', name: 'Lapel Trim', bone: 2, shape: 'box', op: 'union', smoothK: 0.006, mirrorX: true, pos: [0.056 * bulk, 0.045, 0.120 * bulk], rot: [0, 0, -9], size: [0.007, 0.126, 0.007], round: 0.003, slot: 7, color: [0.03, 0.03, 0.04], metal: 0.2, rough: 0.2, emit: 1.15, emitColor: accent, useClassTint: true },
    { id: 'collar_wrap', name: 'Jacket Collar', bone: 2, shape: 'cylinder', op: 'union', smoothK: 0.015, mirrorX: false, pos: [0, 0.195, -0.012], rot: [8, 0, 0], size: [0.105 * bulk, 0.042, 0.105 * bulk], round: 0.012, slot: 0, color: jacket, metal: 0.10, rough: 0.48, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'collar_cut', name: 'Collar Opening', bone: 2, shape: 'cylinder', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, 0.205, 0.028], rot: [8, 0, 0], size: [0.084 * bulk, 0.068, 0.084 * bulk], round: 0.0, slot: 0, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'pelvis', name: 'Hips', bone: 1, shape: 'box', op: 'smooth', smoothK: 0.04, mirrorX: false, pos: [0, 0.01, 0], rot: [0, 0, 0], size: [0.148 * bulk, 0.082, 0.105 * bulk], round: 0.038, slot: 0, color: pants, metal: 0.05, rough: 0.66, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'belt', name: 'Leather Belt', bone: 1, shape: 'cylinder', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.058, 0], rot: [0, 0, 0], size: [0.136 * bulk, 0.024, 0.136 * bulk], round: 0.008, slot: 7, color: boots, metal: 0.14, rough: 0.40, emit: 0, emitColor: accent, useClassTint: false },
    // Clean stylized human head: sculpted oval cranium + tapered jaw/chin + ears + neck (NO uncanny blob nose or dot eyes!)
    { id: 'neck', name: 'Human Neck', bone: 3, shape: 'cylinder', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.142, -0.006], rot: [4, 0, 0], size: [0.052, 0.072, 0.052], round: 0.010, slot: 0, color: skin, metal: 0.0, rough: 0.56, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'head', name: 'Human Cranium', bone: 3, shape: 'box', op: 'smooth', smoothK: 0.026, mirrorX: false, pos: [0, 0.032, -0.004], rot: [0, 0, 0], size: [0.100, 0.118, 0.108], round: 0.068, slot: 1, color: skin, metal: 0.0, rough: 0.56, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'jaw', name: 'Sculpted Jaw & Chin', bone: 3, shape: 'box', op: 'smooth', smoothK: 0.030, mirrorX: false, pos: [0, -0.048, 0.020], rot: [14, 0, 0], size: [0.064, 0.058, 0.068], round: 0.038, slot: 1, color: skin, metal: 0.0, rough: 0.56, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'ears', name: 'Ears', bone: 3, shape: 'box', op: 'smooth', smoothK: 0.010, mirrorX: true, pos: [0.098, 0.008, -0.012], rot: [0, -10, -6], size: [0.016, 0.026, 0.018], round: 0.010, slot: 1, color: skin, metal: 0.0, rough: 0.56, emit: 0, emitColor: accent, useClassTint: false },
    // Muscular tapered arms + human hands
    { id: 'arm_uL', name: 'Upper Arm L', bone: 4, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.012, -0.13, -0.02], rot: [8, 0, -6], size: [0.062 * bulk, 0.13, 0.062], round: 0.0, slot: 3, color: jacket, metal: 0.08, rough: 0.52, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'arm_lL', name: 'Forearm L', bone: 5, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.01, -0.13, 0.05], rot: [-20, 0, -4], size: [0.048 * bulk, 0.13, 0.048], round: 0.0, slot: 3, color: jacket, metal: 0.08, rough: 0.52, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'hand_L', name: 'Hand L', bone: 6, shape: 'sphere', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, -0.01, 0.01], rot: [0, 0, 0], size: [0.044, 0.044, 0.044], round: 0.0, slot: 3, color: handCol, metal: 0.0, rough: 0.56, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'arm_uR', name: 'Upper Arm R', bone: 7, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.012, -0.13, -0.02], rot: [8, 0, 6], size: [0.062 * bulk, 0.13, 0.062], round: 0.0, slot: 3, color: jacket, metal: 0.08, rough: 0.52, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'arm_lR', name: 'Forearm R', bone: 8, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.01, -0.13, 0.05], rot: [-20, 0, 4], size: [0.048 * bulk, 0.13, 0.048], round: 0.0, slot: 3, color: jacket, metal: 0.08, rough: 0.52, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'hand_R', name: 'Hand R', bone: 9, shape: 'sphere', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, -0.01, 0.01], rot: [0, 0, 0], size: [0.044, 0.044, 0.044], round: 0.0, slot: 3, color: handCol, metal: 0.0, rough: 0.56, emit: 0, emitColor: accent, useClassTint: false },
    // Athletic human legs + leather streetwear boots
    { id: 'thighL', name: 'Thigh L', bone: 10, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.21, 0.02], rot: [-8, 0, 0], size: [0.082 * bulk, 0.21, 0.082], round: 0.0, slot: 4, color: pants, metal: 0.05, rough: 0.68, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'shinL', name: 'Shin L', bone: 11, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.005, -0.21, -0.02], rot: [8, 0, 0], size: [0.060 * bulk, 0.21, 0.060], round: 0.0, slot: 4, color: pants, metal: 0.05, rough: 0.66, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'bootL', name: 'Boot L', bone: 12, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.02, 0.045], rot: [0, 0, 0], size: [0.066, 0.058, 0.120], round: 0.026, slot: 4, color: boots, metal: 0.12, rough: 0.40, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'thighR', name: 'Thigh R', bone: 13, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.21, 0.02], rot: [-8, 0, 0], size: [0.082 * bulk, 0.21, 0.082], round: 0.0, slot: 4, color: pants, metal: 0.05, rough: 0.68, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'shinR', name: 'Shin R', bone: 14, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.005, -0.21, -0.02], rot: [8, 0, 0], size: [0.060 * bulk, 0.21, 0.060], round: 0.0, slot: 4, color: pants, metal: 0.05, rough: 0.66, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'bootR', name: 'Boot R', bone: 15, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.02, 0.045], rot: [0, 0, 0], size: [0.066, 0.058, 0.120], round: 0.026, slot: 4, color: boots, metal: 0.12, rough: 0.40, emit: 0, emitColor: accent, useClassTint: false },
  ];
}

function defaultClips() {
  return {
    idle: {
      dur: 2.2, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { pelvis: { pos: [0, -0.03, 0], rot: [0, -10, 0] }, torso: { pos: [0, 0, 0], rot: [4, -12, 0] }, hipL: { pos: [0, 0, 0], rot: [-16, -8, -4] }, kneeL: { pos: [0, 0, 0], rot: [18, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [14, 10, 4] }, kneeR: { pos: [0, 0, 0], rot: [16, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-26, 12, -10] }, elbowL: { pos: [0, 0, 0], rot: [-40, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-34, -12, 10] }, elbowR: { pos: [0, 0, 0], rot: [-36, 0, 0] } } },
        { t: 1.1, ease: 'smooth', bones: { pelvis: { pos: [0, -0.015, 0], rot: [0, -8, 0] }, torso: { pos: [0, 0.022, 0], rot: [2, -10, 0] }, hipL: { pos: [0, 0, 0], rot: [-14, -8, -4] }, kneeL: { pos: [0, 0, 0], rot: [15, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [12, 10, 4] }, kneeR: { pos: [0, 0, 0], rot: [14, 0, 0] }, shoulderL: { pos: [0, 0.01, 0], rot: [-30, 14, -12] }, elbowL: { pos: [0, 0, 0], rot: [-44, 0, 0] }, shoulderR: { pos: [0, 0.01, 0], rot: [-38, -14, 12] }, elbowR: { pos: [0, 0, 0], rot: [-40, 0, 0] } } },
      ],
      events: [],
    },
    walk: {
      dur: 0.64, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { pelvis: { pos: [0, 0.03, 0], rot: [8, 10, 0] }, torso: { pos: [0, 0, 0.04], rot: [16, -16, 0] }, hipL: { pos: [0, 0, 0], rot: [-46, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [18, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [38, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [56, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [38, 0, -6] }, elbowL: { pos: [0, 0, 0], rot: [-64, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-42, 0, 6] }, elbowR: { pos: [0, 0, 0], rot: [-72, 0, 0] } } },
        { t: 0.16, ease: 'smooth', bones: { pelvis: { pos: [0, -0.03, 0], rot: [6, 0, 0] }, torso: { pos: [0, 0, 0.04], rot: [14, 0, 0] }, hipL: { pos: [0, 0, 0], rot: [-8, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [24, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [8, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [36, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [0, 0, -6] }, elbowL: { pos: [0, 0, 0], rot: [-50, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [0, 0, 6] }, elbowR: { pos: [0, 0, 0], rot: [-50, 0, 0] } } },
        { t: 0.32, ease: 'smooth', bones: { pelvis: { pos: [0, 0.03, 0], rot: [8, -10, 0] }, torso: { pos: [0, 0, 0.04], rot: [16, 16, 0] }, hipL: { pos: [0, 0, 0], rot: [38, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [56, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [-46, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [18, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-42, 0, -6] }, elbowL: { pos: [0, 0, 0], rot: [-72, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [38, 0, 6] }, elbowR: { pos: [0, 0, 0], rot: [-64, 0, 0] } } },
        { t: 0.48, ease: 'smooth', bones: { pelvis: { pos: [0, -0.03, 0], rot: [6, 0, 0] }, torso: { pos: [0, 0, 0.04], rot: [14, 0, 0] }, hipL: { pos: [0, 0, 0], rot: [8, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [36, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [-8, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [24, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [0, 0, -6] }, elbowL: { pos: [0, 0, 0], rot: [-50, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [0, 0, 6] }, elbowR: { pos: [0, 0, 0], rot: [-50, 0, 0] } } },
      ],
      events: [],
    },
    attack: {
      dur: 0.46, loop: true,
      keys: [
        { t: 0.0, ease: 'snap', bones: { pelvis: { pos: [0, -0.05, -0.02], rot: [0, -18, 0] }, torso: { pos: [0, 0, -0.02], rot: [-6, -42, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-115, -55, -24] }, elbowR: { pos: [0, 0, 0], rot: [-42, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-18, 22, -16] } } },
        { t: 0.14, ease: 'snap', bones: { pelvis: { pos: [0, -0.08, 0.06], rot: [8, 24, 0] }, torso: { pos: [0, -0.03, 0.08], rot: [22, 54, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-68, 72, -12] }, elbowR: { pos: [0, 0, 0], rot: [-10, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [42, -28, -22] } } },
        { t: 0.34, ease: 'smooth', bones: { pelvis: { pos: [0, -0.04, 0.02], rot: [4, 8, 0] }, torso: { pos: [0, 0, 0.02], rot: [8, 16, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-28, 16, 0] }, elbowR: { pos: [0, 0, 0], rot: [-24, 0, 0] } } },
      ],
      events: [{ t: 0.12, sfx: 'blade_1', label: 'Whip Slash' }],
    },
    slam: {
      dur: 0.54, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { pelvis: { pos: [0, 0.02, -0.04], rot: [-8, 0, 0] }, torso: { pos: [0, 0.02, -0.04], rot: [-18, 16, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-155, -24, -14] }, shoulderR: { pos: [0, 0, 0], rot: [-155, 24, 14] }, elbowL: { pos: [0, 0, 0], rot: [-24, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-24, 0, 0] } } },
        { t: 0.22, ease: 'snap', bones: { pelvis: { pos: [0, -0.18, 0.08], rot: [16, -12, 0] }, torso: { pos: [0, -0.06, 0.10], rot: [36, -26, 0] }, hipL: { pos: [0, 0, 0], rot: [-42, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [56, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-28, -22, -8] }, shoulderR: { pos: [0, 0, 0], rot: [-28, 22, 8] }, elbowL: { pos: [0, 0, 0], rot: [-12, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-12, 0, 0] } } },
        { t: 0.44, ease: 'smooth', bones: { pelvis: { pos: [0, -0.04, 0], rot: [4, 0, 0] }, torso: { pos: [0, 0, 0], rot: [6, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-24, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-24, 0, 0] } } },
      ],
      events: [{ t: 0.20, sfx: 'slam', label: 'Overhead Cleave' }],
    },
    cast: {
      dur: 0.56, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { torso: { pos: [0, 0, -0.03], rot: [-10, -24, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-52, -32, -14] }, elbowL: { pos: [0, 0, 0], rot: [-75, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-48, -36, 18] }, elbowR: { pos: [0, 0, 0], rot: [-85, 0, 0] } } },
        { t: 0.20, ease: 'snap', bones: { torso: { pos: [0, 0.01, 0.06], rot: [16, 28, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-58, -28, -10] }, elbowL: { pos: [0, 0, 0], rot: [-78, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-104, 8, 6] }, elbowR: { pos: [0, 0, 0], rot: [-8, 0, 0] } } },
        { t: 0.46, ease: 'smooth', bones: { torso: { pos: [0, 0, 0], rot: [4, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-26, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-28, 0, 0] } } },
      ],
      events: [{ t: 0.18, sfx: 'circuit', label: 'Quickhack Thrust' }],
    },
    lan: {
      dur: 0.78, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { pelvis: { pos: [0, -0.08, 0], rot: [6, 0, 0] }, torso: { pos: [0, -0.02, 0], rot: [10, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-36, -24, -18] }, shoulderR: { pos: [0, 0, 0], rot: [-36, 24, 18] }, elbowL: { pos: [0, 0, 0], rot: [-68, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-68, 0, 0] } } },
        { t: 0.24, ease: 'snap', bones: { pelvis: { pos: [0, 0.02, 0], rot: [-4, 0, 0] }, torso: { pos: [0, 0.04, -0.02], rot: [-16, 0, 0] }, head: { pos: [0, 0.01, 0], rot: [-18, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-158, 12, -32] }, shoulderR: { pos: [0, 0, 0], rot: [-158, -12, 32] }, elbowL: { pos: [0, 0, 0], rot: [-14, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-14, 0, 0] } } },
        { t: 0.56, ease: 'smooth', bones: { pelvis: { pos: [0, 0.01, 0], rot: [-2, 0, 0] }, torso: { pos: [0, 0.03, -0.01], rot: [-12, 0, 0] }, head: { pos: [0, 0, 0], rot: [-12, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-148, 10, -28] }, shoulderR: { pos: [0, 0, 0], rot: [-148, -10, 28] }, elbowL: { pos: [0, 0, 0], rot: [-18, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-18, 0, 0] } } },
      ],
      events: [{ t: 0.22, sfx: 'lan_on', label: 'LAN Broadcast' }],
    },
    shockwave: {
      dur: 0.62, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { pelvis: { pos: [0, -0.14, 0], rot: [12, 0, 0] }, torso: { pos: [0, -0.04, 0.04], rot: [22, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-64, -46, -12] }, shoulderR: { pos: [0, 0, 0], rot: [-64, 46, 12] }, elbowL: { pos: [0, 0, 0], rot: [-88, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-88, 0, 0] } } },
        { t: 0.24, ease: 'snap', bones: { pelvis: { pos: [0, -0.04, 0], rot: [-4, 0, 0] }, torso: { pos: [0, 0.02, -0.03], rot: [-12, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-22, 24, -84] }, shoulderR: { pos: [0, 0, 0], rot: [-22, -24, 84] }, elbowL: { pos: [0, 0, 0], rot: [-10, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-10, 0, 0] } } },
        { t: 0.50, ease: 'smooth', bones: { pelvis: { pos: [0, -0.02, 0], rot: [0, 0, 0] }, torso: { pos: [0, 0, 0], rot: [0, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-24, 0, -18] }, shoulderR: { pos: [0, 0, 0], rot: [-24, 0, 18] } } },
      ],
      events: [{ t: 0.22, sfx: 'crash', label: 'Radial Shockwave' }],
    },
    throw: {
      dur: 0.52, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { torso: { pos: [0, 0, -0.04], rot: [-14, -44, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-78, 12, -10] }, elbowL: { pos: [0, 0, 0], rot: [-14, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-156, -32, 24] }, elbowR: { pos: [0, 0, 0], rot: [-72, 0, 0] } } },
        { t: 0.20, ease: 'snap', bones: { pelvis: { pos: [0, -0.08, 0.06], rot: [10, 22, 0] }, torso: { pos: [0, -0.02, 0.08], rot: [26, 42, 0] }, shoulderL: { pos: [0, 0, 0], rot: [36, -18, -22] }, shoulderR: { pos: [0, 0, 0], rot: [-36, 18, 8] }, elbowR: { pos: [0, 0, 0], rot: [-8, 0, 0] } } },
        { t: 0.42, ease: 'smooth', bones: { torso: { pos: [0, 0, 0], rot: [6, 8, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-22, 0, 0] } } },
      ],
      events: [{ t: 0.18, sfx: 'frag', label: 'Overhand Release' }],
    },
  };
}

export function createStarterRigs() {
  const roninCol = [1.0, 0.22, 0.48];
  const netCol = [0.02, 0.85, 0.91];
  const gunCol = [1.0, 0.72, 0.14];
  const secCol = [0.22, 1.0, 0.56];

  return [
    {
      id: 'class_ronin',
      name: 'Ronin',
      category: 'class',
      targetSlot: 0, // class 0
      overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        ...baseHumanoidPrims(roninCol, 1.0, { skin: [0.68, 0.48, 0.37], jacket: [0.14, 0.065, 0.095] }),
        // Full sculpted dark hair shell (clean face cutout!) + samurai ponytail + sleek angular cyber-shades
        { id: 'hair_cap', name: 'Swept Hair', bone: 3, shape: 'box', op: 'union', smoothK: 0.015, mirrorX: false, pos: [0, 0.056, -0.018], rot: [0, 0, 0], size: [0.110, 0.120, 0.116], round: 0.068, slot: 7, color: [0.045, 0.05, 0.072], metal: 0.06, rough: 0.32, emit: 0, emitColor: roninCol, useClassTint: false },
        { id: 'hair_cut', name: 'Hairline Cutout', bone: 3, shape: 'box', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, -0.012, 0.092], rot: [-18, 0, 0], size: [0.105, 0.112, 0.088], round: 0.018, slot: 7, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: roninCol, useClassTint: false },
        { id: 'ponytail', name: 'Samurai Ponytail', bone: 3, shape: 'capsule', op: 'union', smoothK: 0.012, mirrorX: false, pos: [0, 0.072, -0.185], rot: [72, 0, 0], size: [0.034, 0.125, 0.034], round: 0.0, slot: 7, color: [0.045, 0.05, 0.072], metal: 0.06, rough: 0.30, emit: 0, emitColor: roninCol, useClassTint: false },
        { id: 'shades', name: 'Cyber Optic Shades', bone: 3, shape: 'box', op: 'union', smoothK: 0.008, mirrorX: false, pos: [0, 0.026, 0.096], rot: [0, 0, 0], size: [0.096, 0.024, 0.022], round: 0.008, slot: 1, color: [0.02, 0.02, 0.03], metal: 0.5, rough: 0.08, emit: 0.30, emitColor: roninCol, useClassTint: true },
        { id: 'shades_slit', name: 'Optic Slit', bone: 3, shape: 'box', op: 'union', smoothK: 0.004, mirrorX: false, pos: [0, 0.026, 0.116], rot: [0, 0, 0], size: [0.084, 0.006, 0.006], round: 0.002, slot: 1, color: [0.04, 0.02, 0.03], metal: 0.2, rough: 0.1, emit: 1.9, emitColor: roninCol, useClassTint: true },
        { id: 'pauldron', name: 'Haori Shoulder Guards', bone: 2, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: true, pos: [0.245, 0.125, -0.01], rot: [0, 0, -12], size: [0.074, 0.028, 0.092], round: 0.016, slot: 7, color: [0.10, 0.07, 0.09], metal: 0.32, rough: 0.42, emit: 0.4, emitColor: roninCol, useClassTint: true },
        { id: 'tasset', name: 'Tailored Haori Hem', bone: 1, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: true, pos: [0.135, -0.15, -0.06], rot: [8, 0, 6], size: [0.056, 0.16, 0.076], round: 0.014, slot: 7, color: [0.11, 0.06, 0.085], metal: 0.12, rough: 0.50, emit: 0, emitColor: roninCol, useClassTint: false },
        { id: 'scabbard', name: 'Back Scabbard', bone: 2, shape: 'capsule', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0.0, -0.05, -0.148], rot: [0, 0, 28], size: [0.018, 0.35, 0.018], round: 0.0, slot: 7, color: [0.06, 0.06, 0.08], metal: 0.55, rough: 0.32, emit: 0, emitColor: roninCol, useClassTint: false },
      ],
      clips: defaultClips(),
    },
    {
      id: 'class_netrunner',
      name: 'Netrunner',
      category: 'class',
      targetSlot: 1, // class 1
      overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        ...baseHumanoidPrims(netCol, 0.90, { skin: [0.75, 0.56, 0.47], jacket: [0.075, 0.10, 0.16] }),
        // Full sculpted plum-violet bob with clean face cutout + sweeping bangs + sleek wrap-around tech shades
        { id: 'hair_bob', name: 'Violet Cyber-Bob', bone: 3, shape: 'box', op: 'union', smoothK: 0.016, mirrorX: false, pos: [0, 0.036, -0.020], rot: [0, 0, 0], size: [0.116, 0.132, 0.120], round: 0.068, slot: 7, color: [0.20, 0.075, 0.32], metal: 0.06, rough: 0.30, emit: 0, emitColor: netCol, useClassTint: false },
        { id: 'hair_cut', name: 'Bob Face Cutout', bone: 3, shape: 'box', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, -0.020, 0.090], rot: [-12, 0, 0], size: [0.098, 0.118, 0.088], round: 0.018, slot: 7, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: netCol, useClassTint: false },
        { id: 'hair_bangs', name: 'Swept Bangs', bone: 3, shape: 'box', op: 'union', smoothK: 0.012, mirrorX: false, pos: [0.018, 0.086, 0.082], rot: [12, -8, -16], size: [0.084, 0.032, 0.034], round: 0.016, slot: 7, color: [0.20, 0.075, 0.32], metal: 0.06, rough: 0.30, emit: 0, emitColor: netCol, useClassTint: false },
        { id: 'shades', name: 'Tech Visor Glasses', bone: 3, shape: 'box', op: 'union', smoothK: 0.008, mirrorX: false, pos: [0, 0.024, 0.096], rot: [0, 0, 0], size: [0.094, 0.024, 0.020], round: 0.008, slot: 1, color: [0.02, 0.04, 0.06], metal: 0.45, rough: 0.08, emit: 0.50, emitColor: netCol, useClassTint: true },
        { id: 'halo', name: 'Delicate Neural Halo', bone: 3, shape: 'torus', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.078, -0.138], rot: [90, 0, 0], size: [0.21, 0.011, 0.011], round: 0.0, slot: 7, color: [0.04, 0.12, 0.16], metal: 0.3, rough: 0.2, emit: 1.4, emitColor: netCol, useClassTint: true },
        { id: 'mantle', name: 'Tailored Tech-Coat', bone: 1, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: true, pos: [0.105, -0.19, -0.10], rot: [10, 0, 0], size: [0.076, 0.24, 0.020], round: 0.010, slot: 7, color: [0.07, 0.085, 0.14], metal: 0.12, rough: 0.46, emit: 0, emitColor: netCol, useClassTint: false },
      ],
      clips: defaultClips(),
    },
    {
      id: 'class_gunslinger',
      name: 'Gunslinger',
      category: 'class',
      targetSlot: 2, // class 2
      overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        ...baseHumanoidPrims(gunCol, 1.04, { skin: [0.58, 0.38, 0.26], jacket: [0.19, 0.12, 0.08] }),
        // Full sculpted chestnut hair tucked cleanly beneath the snugly seated leather fedora + stylish aviator cyber-shades!
        { id: 'hair_cap', name: 'Tousled Chestnut Hair', bone: 3, shape: 'box', op: 'union', smoothK: 0.015, mirrorX: false, pos: [0, 0.038, -0.022], rot: [0, 0, 0], size: [0.110, 0.118, 0.114], round: 0.064, slot: 7, color: [0.20, 0.11, 0.058], metal: 0.04, rough: 0.38, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'hair_cut', name: 'Hairline Cutout', bone: 3, shape: 'box', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, -0.014, 0.090], rot: [-14, 0, 0], size: [0.104, 0.112, 0.090], round: 0.018, slot: 7, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'aviators', name: 'Cyber Aviator Shades', bone: 3, shape: 'box', op: 'union', smoothK: 0.006, mirrorX: true, pos: [0.044, 0.022, 0.100], rot: [0, -14, -4], size: [0.036, 0.024, 0.016], round: 0.008, slot: 1, color: [0.025, 0.022, 0.02], metal: 0.72, rough: 0.08, emit: 0.25, emitColor: gunCol, useClassTint: true },
        { id: 'aviator_bridge', name: 'Shades Bridge', bone: 3, shape: 'box', op: 'union', smoothK: 0.004, mirrorX: false, pos: [0, 0.032, 0.108], rot: [0, 0, 0], size: [0.026, 0.006, 0.006], round: 0.002, slot: 1, color: [0.35, 0.28, 0.16], metal: 0.85, rough: 0.2, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'hat_brim', name: 'Leather Fedora Brim', bone: 3, shape: 'cylinder', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.106, 0.008], rot: [-5, 0, 0], size: [0.228, 0.010, 0.228], round: 0.005, slot: 7, color: [0.15, 0.092, 0.058], metal: 0.08, rough: 0.56, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'hat_band', name: 'Amber Hatband', bone: 3, shape: 'cylinder', op: 'union', smoothK: 0.005, mirrorX: false, pos: [0, 0.122, 0.006], rot: [-5, 0, 0], size: [0.118, 0.009, 0.118], round: 0.003, slot: 7, color: [0.12, 0.08, 0.04], metal: 0.2, rough: 0.3, emit: 1.25, emitColor: gunCol, useClassTint: true },
        { id: 'hat_crown', name: 'Leather Fedora Crown', bone: 3, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, 0.162, 0.004], rot: [-5, 0, 0], size: [0.104, 0.052, 0.116], round: 0.028, slot: 7, color: [0.15, 0.092, 0.058], metal: 0.08, rough: 0.56, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'scarf', name: 'Outlaw Neck Scarf', bone: 3, shape: 'torus', op: 'union', smoothK: 0.012, mirrorX: false, pos: [0, -0.115, 0.004], rot: [8, 0, 0], size: [0.072, 0.028, 0.028], round: 0.0, slot: 7, color: [0.14, 0.06, 0.05], metal: 0.04, rough: 0.68, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'pauldron_r', name: 'Leather Shoulder Poncho', bone: 7, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.02, 0.04, 0], rot: [0, 0, -10], size: [0.078, 0.042, 0.096], round: 0.022, slot: 7, color: [0.16, 0.10, 0.065], metal: 0.15, rough: 0.52, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'holsters', name: 'Twin Hip Holsters', bone: 1, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.175, -0.06, 0.02], rot: [0, 0, 0], size: [0.042, 0.094, 0.056], round: 0.015, slot: 7, color: [0.085, 0.065, 0.055], metal: 0.12, rough: 0.44, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'duster', name: 'Leather Duster Tail', bone: 1, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.21, -0.11], rot: [10, 0, 0], size: [0.180, 0.24, 0.022], round: 0.010, slot: 7, color: [0.15, 0.092, 0.058], metal: 0.08, rough: 0.56, emit: 0, emitColor: gunCol, useClassTint: false },
      ],
      clips: defaultClips(),
    },
    {
      id: 'class_netsec',
      name: 'NetSec',
      category: 'class',
      targetSlot: 3, // class 3
      overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        ...baseHumanoidPrims(secCol, 1.08, { skin: [0.38, 0.24, 0.16], jacket: [0.085, 0.135, 0.125] }),
        // Crisp sculpted high-top fade wrapping back/top + sleek tactical visor shades
        { id: 'hair_fade', name: 'Cropped High-Top Fade', bone: 3, shape: 'box', op: 'union', smoothK: 0.015, mirrorX: false, pos: [0, 0.072, -0.016], rot: [0, 0, 0], size: [0.106, 0.114, 0.114], round: 0.052, slot: 7, color: [0.065, 0.055, 0.052], metal: 0.04, rough: 0.46, emit: 0, emitColor: secCol, useClassTint: false },
        { id: 'hair_cut', name: 'Fade Hairline Cut', bone: 3, shape: 'box', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, -0.016, 0.092], rot: [-18, 0, 0], size: [0.108, 0.114, 0.090], round: 0.016, slot: 7, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: secCol, useClassTint: false },
        { id: 'shades', name: 'Tactical Visor Shades', bone: 3, shape: 'box', op: 'union', smoothK: 0.008, mirrorX: false, pos: [0, 0.025, 0.098], rot: [0, 0, 0], size: [0.096, 0.025, 0.022], round: 0.008, slot: 1, color: [0.02, 0.03, 0.035], metal: 0.55, rough: 0.08, emit: 0.45, emitColor: secCol, useClassTint: true },
        { id: 'backpack', name: 'Compact Comms Pack', bone: 2, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.02, -0.155], rot: [0, 0, 0], size: [0.135, 0.165, 0.060], round: 0.024, slot: 7, color: [0.085, 0.105, 0.115], metal: 0.35, rough: 0.42, emit: 0, emitColor: secCol, useClassTint: false },
        { id: 'antennas', name: 'Dual Comms Aerials', bone: 2, shape: 'capsule', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.098, 0.30, -0.172], rot: [-4, 0, -3], size: [0.010, 0.16, 0.010], round: 0.0, slot: 7, color: [0.12, 0.14, 0.15], metal: 0.65, rough: 0.30, emit: 0, emitColor: secCol, useClassTint: false },
        { id: 'beacon', name: 'Aerial Tip LEDs', bone: 2, shape: 'sphere', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.106, 0.48, -0.18], rot: [0, 0, 0], size: [0.018, 0.018, 0.018], round: 0.0, slot: 7, color: [0.04, 0.18, 0.12], metal: 0.2, rough: 0.2, emit: 1.4, emitColor: secCol, useClassTint: true },
        { id: 'med_pod', name: 'Shoulder Sensor Pod', bone: 4, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.04, 0.13, 0.01], rot: [0, 0, 0], size: [0.048, 0.046, 0.060], round: 0.018, slot: 7, color: [0.085, 0.105, 0.115], metal: 0.35, rough: 0.38, emit: 0.9, emitColor: secCol, useClassTint: true },
      ],
      clips: defaultClips(),
    },
    {
      id: 'weapon_katana', name: 'Mono-Katana', category: 'weapon', targetSlot: 1, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'blade', params: { style: 'katana', palette: 'cyan', bladeLength: 0.96, bladeWidth: 0.024, bladeThick: 0.009, guardStyle: 'tsuba', guardSize: 0.065, gripLength: 0.24, pommelStyle: 'cap', fullerCut: false, serrations: false, edgeGlow: 2.8, useClassTint: true } },
      prims: buildFromGrammar('blade', { style: 'katana', palette: 'cyan', bladeLength: 0.96, bladeWidth: 0.024, bladeThick: 0.009, guardStyle: 'tsuba', guardSize: 0.065, gripLength: 0.24, pommelStyle: 'cap', fullerCut: false, serrations: false, edgeGlow: 2.8, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_vibroblade', name: 'Vibro-Blade', category: 'weapon', targetSlot: 2, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'blade', params: { style: 'vibro', palette: 'crimson', bladeLength: 0.64, bladeWidth: 0.036, bladeThick: 0.012, guardStyle: 'knuckle', guardSize: 0.06, gripLength: 0.20, pommelStyle: 'ring', fullerCut: true, serrations: true, edgeGlow: 2.2, useClassTint: true } },
      prims: buildFromGrammar('blade', { style: 'vibro', palette: 'crimson', bladeLength: 0.64, bladeWidth: 0.036, bladeThick: 0.012, guardStyle: 'knuckle', guardSize: 0.06, gripLength: 0.20, pommelStyle: 'ring', fullerCut: true, serrations: true, edgeGlow: 2.2, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_stun_baton', name: 'Stun Baton', category: 'weapon', targetSlot: 3, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'heavy_melee', params: { style: 'stun_baton', palette: 'cyan', shaftLength: 0.72, shaftRadius: 0.028, headStyle: 'baton', headScale: 0.85, doubleSided: false, coreGlow: 3.0, useClassTint: true } },
      prims: buildFromGrammar('heavy_melee', { style: 'stun_baton', palette: 'cyan', shaftLength: 0.72, shaftRadius: 0.028, headStyle: 'baton', headScale: 0.85, doubleSided: false, coreGlow: 3.0, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_thermal_axe', name: 'Thermal Axe', category: 'weapon', targetSlot: 4, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'heavy_melee', params: { style: 'thermal_axe', palette: 'amber', shaftLength: 0.88, shaftRadius: 0.022, headStyle: 'axe', headScale: 1.05, doubleSided: false, coreGlow: 2.8, useClassTint: true } },
      prims: buildFromGrammar('heavy_melee', { style: 'thermal_axe', palette: 'amber', shaftLength: 0.88, shaftRadius: 0.022, headStyle: 'axe', headScale: 1.05, doubleSided: false, coreGlow: 2.8, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_grav_maul', name: 'Grav Maul', category: 'weapon', targetSlot: 5, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'heavy_melee', params: { style: 'grav_maul', palette: 'violet', shaftLength: 1.02, shaftRadius: 0.028, headStyle: 'maul', headScale: 1.15, doubleSided: true, coreGlow: 2.8, useClassTint: true } },
      prims: buildFromGrammar('heavy_melee', { style: 'grav_maul', palette: 'violet', shaftLength: 1.02, shaftRadius: 0.028, headStyle: 'maul', headScale: 1.15, doubleSided: true, coreGlow: 2.8, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_pistol', name: 'Smart Pistol', category: 'weapon', targetSlot: 6, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'firearm', params: { style: 'pistol', palette: 'stealth', barrelCount: '1', barrelLength: 0.22, barrelRadius: 0.018, recLength: 0.24, recHeight: 0.044, stockStyle: 'none', magStyle: 'internal', opticStyle: 'holo', muzzleStyle: 'comp', ventCuts: false, railGlow: 2.0, useClassTint: true } },
      prims: buildFromGrammar('firearm', { style: 'pistol', palette: 'stealth', barrelCount: '1', barrelLength: 0.22, barrelRadius: 0.018, recLength: 0.24, recHeight: 0.044, stockStyle: 'none', magStyle: 'internal', opticStyle: 'holo', muzzleStyle: 'comp', ventCuts: false, railGlow: 2.0, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_smg', name: 'Vector SMG', category: 'weapon', targetSlot: 7, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'firearm', params: { style: 'smg', palette: 'cyan', barrelCount: '1', barrelLength: 0.28, barrelRadius: 0.020, recLength: 0.32, recHeight: 0.054, stockStyle: 'compact', magStyle: 'straight', opticStyle: 'holo', muzzleStyle: 'suppressor', ventCuts: true, railGlow: 2.2, useClassTint: true } },
      prims: buildFromGrammar('firearm', { style: 'smg', palette: 'cyan', barrelCount: '1', barrelLength: 0.28, barrelRadius: 0.020, recLength: 0.32, recHeight: 0.054, stockStyle: 'compact', magStyle: 'straight', opticStyle: 'holo', muzzleStyle: 'suppressor', ventCuts: true, railGlow: 2.2, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_shotgun', name: 'Cyber Scattergun', category: 'weapon', targetSlot: 8, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'firearm', params: { style: 'shotgun', palette: 'amber', barrelCount: '2_side', barrelLength: 0.46, barrelRadius: 0.021, recLength: 0.42, recHeight: 0.058, stockStyle: 'tactical', magStyle: 'internal', opticStyle: 'iron', muzzleStyle: 'comp', ventCuts: false, railGlow: 2.2, useClassTint: true } },
      prims: buildFromGrammar('firearm', { style: 'shotgun', palette: 'amber', barrelCount: '2_side', barrelLength: 0.46, barrelRadius: 0.021, recLength: 0.42, recHeight: 0.058, stockStyle: 'tactical', magStyle: 'internal', opticStyle: 'iron', muzzleStyle: 'comp', ventCuts: false, railGlow: 2.2, useClassTint: true }),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_cyberdeck', name: 'Wrist Cyberdeck', category: 'weapon', targetSlot: 9, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      prims: [
        { id: 'deck_body', name: 'Deck Chassis', bone: 0, shape: 'box', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.04, 0.0, 0.0], rot: [0, 0, 0], size: [0.05, 0.11, 0.08], round: 0.012, slot: 5, color: [0.06, 0.07, 0.09], metal: 0.72, rough: 0.28, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false },
        { id: 'deck_holo', name: 'Holo Key Screen', bone: 0, shape: 'box', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.095, 0.0, 0.0], rot: [0, 0, 0], size: [0.012, 0.085, 0.06], round: 0.004, slot: 5, color: [0.02, 0.06, 0.08], metal: 0.2, rough: 0.12, emit: 2.6, emitColor: [0.02, 0.85, 0.91], useClassTint: true },
      ],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_monowire', name: 'Monowire Whip', category: 'weapon', targetSlot: 10, overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      prims: [
        { id: 'spool', name: 'Wrist Spool', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0, 0], rot: [90, 0, 0], size: [0.032, 0.04, 0.032], round: 0.005, slot: 5, color: [0.12, 0.14, 0.18], metal: 0.85, rough: 0.24, emit: 0, emitColor: [1, 0.2, 0.5], useClassTint: false },
        { id: 'wire1', name: 'Mono Filament A', bone: 0, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.02, -0.18, 0.14], rot: [36, 0, -6], size: [0.011, 0.22, 0.011], round: 0, slot: 5, color: [0.1, 0.04, 0.08], metal: 0.2, rough: 0.1, emit: 3.2, emitColor: [1.0, 0.18, 0.45], useClassTint: true },
        { id: 'wire2', name: 'Mono Filament B', bone: 0, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.04, -0.52, 0.28], rot: [22, 0, 4], size: [0.010, 0.22, 0.010], round: 0, slot: 5, color: [0.1, 0.04, 0.08], metal: 0.2, rough: 0.1, emit: 3.4, emitColor: [1.0, 0.18, 0.45], useClassTint: true },
      ],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },

    // ---- All 4 Enemy Archetypes (ty = 0..3) ----
    {
      id: 'enemy_trooper', name: 'Street Enforcer', category: 'enemy', targetSlot: 0, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        ...baseHumanoidPrims([1.0, 0.25, 0.20], 1.02, { skin: [0.54, 0.38, 0.29], hair: [0.06, 0.055, 0.06], jacket: [0.10, 0.095, 0.12], gloves: true }),
        { id: 'enforcer_cap', name: 'Tactical Cap', bone: 3, shape: 'sphere', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.072, -0.016], rot: [0, 0, 0], size: [0.114, 0.098, 0.120], round: 0.0, slot: 7, color: [0.06, 0.055, 0.065], metal: 0.12, rough: 0.44, emit: 0, emitColor: [1.0, 0.25, 0.20], useClassTint: false },
        { id: 'enforcer_visor', name: 'Enforcer Visor', bone: 3, shape: 'capsule', op: 'union', smoothK: 0.008, mirrorX: false, pos: [0, 0.026, 0.105], rot: [0, 0, 90], size: [0.018, 0.078, 0.018], round: 0.0, slot: 1, color: [0.02, 0.02, 0.03], metal: 0.2, rough: 0.12, emit: 2.0, emitColor: [1.0, 0.25, 0.20], useClassTint: false },
      ],
      clips: defaultClips(),
    },
    {
      id: 'enemy_drone', name: 'Recon Hover Drone', category: 'enemy', targetSlot: 1, overrideGame: false,
      bones: [{ id: 'root', name: 'Drone Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'character', params: { style: 'drone', palette: 'cyan', archetype: 'drone', bulk: 1.0, shoulderStyle: 'none', headKit: 'visor', backKit: 'none', glow: 2.6, useClassTint: false } },
      prims: buildFromGrammar('character', { style: 'drone', palette: 'cyan', archetype: 'drone', bulk: 1.0, shoulderStyle: 'none', headKit: 'visor', backKit: 'none', glow: 2.6, useClassTint: false }),
      clips: { idle: { dur: 1.6, loop: true, keys: [{ t: 0, ease: 'smooth', bones: { root: { pos: [0, 0, 0], rot: [0, 0, 0] } } }, { t: 0.8, ease: 'smooth', bones: { root: { pos: [0, 0.12, 0], rot: [0, 18, 0] } } }], events: [] } },
    },
    {
      id: 'enemy_spider', name: 'Hexapod Spider Mech', category: 'enemy', targetSlot: 2, overrideGame: false,
      bones: [{ id: 'root', name: 'Spider Origin', parent: -1, pos: [0, 0, 0] }],
      grammar: { id: 'character', params: { style: 'spider', palette: 'amber', archetype: 'spider', bulk: 1.0, shoulderStyle: 'none', headKit: 'visor', backKit: 'none', glow: 2.4, useClassTint: false } },
      prims: buildFromGrammar('character', { style: 'spider', palette: 'amber', archetype: 'spider', bulk: 1.0, shoulderStyle: 'none', headKit: 'visor', backKit: 'none', glow: 2.4, useClassTint: false }),
      clips: { idle: { dur: 1.2, loop: true, keys: [{ t: 0, ease: 'smooth', bones: { root: { pos: [0, 0, 0], rot: [0, 0, 0] } } }, { t: 0.6, ease: 'smooth', bones: { root: { pos: [0, 0.04, 0], rot: [3, 0, 0] } } }], events: [] } },
    },
    {
      id: 'enemy_boss', name: 'Chrome Sentinel Boss', category: 'enemy', targetSlot: 3, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      grammar: { id: 'character', params: { style: 'juggernaut', palette: 'crimson', archetype: 'humanoid', bulk: 1.42, shoulderStyle: 'heavy', headKit: 'horns', backKit: 'pack', glow: 3.0, useClassTint: false } },
      prims: buildFromGrammar('character', { style: 'juggernaut', palette: 'crimson', archetype: 'humanoid', bulk: 1.42, shoulderStyle: 'heavy', headKit: 'horns', backKit: 'pack', glow: 3.0, useClassTint: false }),
      clips: defaultClips(),
    },

    // ---- All 16 Gear Pieces (Head 1..5, Body 6..10, Offhand 11..16) ----
    ...[
      ['gear_head_visor',      'Head: Cyber Visor',     1, 'helmet', { style: 'visor', palette: 'cyan', shellStyle: 'visor_only', width: 0.135, height: 0.036, visorCut: false, crestStyle: 'none', jawGuard: false, glow: 2.6, useClassTint: true }],
      ['gear_head_helmet',     'Head: Tactical Helmet', 2, 'helmet', { style: 'helmet', palette: 'stealth', shellStyle: 'full', width: 0.142, height: 0.13, visorCut: true, crestStyle: 'mohawk', jawGuard: true, glow: 2.2, useClassTint: true }],
      ['gear_head_rebreather', 'Head: Rebreather Mask', 3, 'helmet', { style: 'rebreather', palette: 'emerald', shellStyle: 'mask', width: 0.085, height: 0.052, visorCut: false, crestStyle: 'none', jawGuard: true, glow: 1.8, useClassTint: true }],
      ['gear_head_halo',       'Head: Neural Halo',     4, 'helmet', { style: 'halo', palette: 'violet', shellStyle: 'halo', width: 0.175, height: 0.022, visorCut: false, crestStyle: 'antennas', jawGuard: false, glow: 3.0, useClassTint: true }],
      ['gear_head_hood',       'Head: Armored Cowl',    5, 'helmet', { style: 'hood', palette: 'crimson', shellStyle: 'hood', width: 0.16, height: 0.155, visorCut: true, crestStyle: 'none', jawGuard: false, glow: 2.4, useClassTint: true }],
      ['gear_body_jacket',     'Body: Street Jacket',   6, 'armor',  { style: 'jacket', palette: 'crimson', kind: 'chest', bulk: 1.0, shoulderStyle: 'none', coatTail: 0.0, packStyle: 'none', glow: 1.6, useClassTint: true }],
      ['gear_body_trench',     'Body: Cyber Trench',    7, 'armor',  { style: 'trench', palette: 'amber', kind: 'chest', bulk: 1.04, shoulderStyle: 'none', coatTail: 0.34, packStyle: 'none', glow: 1.6, useClassTint: true }],
      ['gear_body_vest',       'Body: Tactical Vest',   8, 'armor',  { style: 'jacket', palette: 'emerald', kind: 'chest', bulk: 1.08, shoulderStyle: 'med_pod', coatTail: 0.0, packStyle: 'rig', glow: 1.8, useClassTint: true }],
      ['gear_body_exo',        'Body: Heavy Exo-Rig',   9, 'armor',  { style: 'exo_rig', palette: 'stealth', kind: 'chest', bulk: 1.22, shoulderStyle: 'heavy', coatTail: 0.0, packStyle: 'thrusters', glow: 2.2, useClassTint: true }],
      ['gear_body_stealth',    'Body: Stealth Suit',    10,'armor',  { style: 'jacket', palette: 'violet', kind: 'chest', bulk: 0.94, shoulderStyle: 'samurai', coatTail: 0.0, packStyle: 'none', glow: 1.4, useClassTint: true }],
      ['gear_off_shield',      'Offhand: Riot Shield',  11,'armor',  { style: 'riot', palette: 'cyan', kind: 'shield', bulk: 1.0, shoulderStyle: 'none', coatTail: 0.0, packStyle: 'none', glow: 2.2, useClassTint: true }],
      ['gear_off_buckler',     'Offhand: Holo Buckler', 12,'armor',  { style: 'buckler', palette: 'violet', kind: 'buckler', bulk: 1.0, shoulderStyle: 'none', coatTail: 0.0, packStyle: 'none', glow: 2.6, useClassTint: true }],
    ].map(([id, name, slot, gId, params]) => ({
      id, name, category: 'gear', targetSlot: slot, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      grammar: { id: gId, params },
      prims: buildFromGrammar(gId, params),
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    })),
    {
      id: 'gear_off_rig', name: 'Offhand: Wrist Rig', category: 'gear', targetSlot: 13, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [{ id: 'w_rig', name: 'Wrist Emitter', bone: 6, shape: 'box', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0.10, 0], rot: [0, 0, 0], size: [0.045, 0.03, 0.055], round: 0.01, slot: 6, color: [0.1, 0.12, 0.15], metal: 0.7, rough: 0.28, emit: 2.0, emitColor: [0.02, 0.85, 0.91], useClassTint: true }],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'gear_off_pack', name: 'Offhand: Back Battery', category: 'gear', targetSlot: 14, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [{ id: 'b_pack', name: 'Back Battery Pack', bone: 2, shape: 'box', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, -0.06, -0.26], rot: [0, 0, 0], size: [0.20, 0.24, 0.10], round: 0.028, slot: 6, color: [0.09, 0.11, 0.14], metal: 0.75, rough: 0.3, emit: 1.6, emitColor: [0.22, 1, 0.56], useClassTint: true }],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'gear_off_bandolier', name: 'Offhand: Bandolier', category: 'gear', targetSlot: 15, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [{ id: 'bando', name: 'Ammo Bandolier', bone: 2, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, -0.04, 0.15], rot: [0, 0, 42], size: [0.036, 0.32, 0.036], round: 0, slot: 6, color: [0.18, 0.14, 0.08], metal: 0.7, rough: 0.35, emit: 0, emitColor: [1, 0.72, 0.14], useClassTint: false }],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'gear_off_orb', name: 'Offhand: Companion Orb', category: 'gear', targetSlot: 16, overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        { id: 'orb', name: 'Floating Holo Orb', bone: 2, shape: 'sphere', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [-0.44, 0.52, -0.06], rot: [0, 0, 0], size: [0.08, 0.08, 0.08], round: 0, slot: 6, color: [0.04, 0.12, 0.16], metal: 0.3, rough: 0.15, emit: 3.0, emitColor: [0.02, 0.85, 0.91], useClassTint: true },
        { id: 'orb_ring', name: 'Orb Ring', bone: 2, shape: 'torus', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [-0.44, 0.52, -0.06], rot: [32, 0, 18], size: [0.13, 0.012, 0.012], round: 0, slot: 6, color: [0.2, 0.24, 0.28], metal: 0.85, rough: 0.2, emit: 1.2, emitColor: [0.02, 0.85, 0.91], useClassTint: true },
      ],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },

    // ---- All 15 Street Props (propShape 1..15) ----
    ...[
      ['prop_barrel',   'Prop: Steel Barrel',    1, null, [
        { id: 'cyl', name: 'Barrel Drum', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, 0, 0], rot: [0, 0, 0], size: [0.34, 0.48, 0.34], round: 0.02, slot: 0, color: [0.16, 0.20, 0.24], metal: 0.7, rough: 0.38, emit: 0, emitColor: [1, 0.4, 0.1], useClassTint: false },
        { id: 'rib_t', name: 'Top Rib', bone: 0, shape: 'torus', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0.22, 0], rot: [0, 0, 0], size: [0.35, 0.025, 0.025], round: 0, slot: 0, color: [0.24, 0.28, 0.32], metal: 0.8, rough: 0.3, emit: 0, emitColor: [1, 0.4, 0.1], useClassTint: false },
        { id: 'rib_b', name: 'Bottom Rib', bone: 0, shape: 'torus', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, -0.22, 0], rot: [0, 0, 0], size: [0.35, 0.025, 0.025], round: 0, slot: 0, color: [0.24, 0.28, 0.32], metal: 0.8, rough: 0.3, emit: 0, emitColor: [1, 0.4, 0.1], useClassTint: false },
      ]],
      ['prop_canister', 'Prop: Hazard Canister', 2, null, [
        { id: 'body', name: 'Gas Tank', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, -0.06, 0], rot: [0, 0, 0], size: [0.24, 0.46, 0.24], round: 0.03, slot: 0, color: [0.55, 0.07, 0.05], metal: 0.55, rough: 0.34, emit: 0, emitColor: [1, 0.15, 0.08], useClassTint: false },
        { id: 'dome', name: 'Tank Dome', bone: 0, shape: 'sphere', op: 'smooth', scope: 'prev', smoothK: 0.03, mirrorX: false, pos: [0, 0.36, 0], rot: [0, 0, 0], size: [0.22, 0.22, 0.22], round: 0, slot: 0, color: [0.68, 0.70, 0.72], metal: 0.75, rough: 0.28, emit: 0, emitColor: [1, 0.15, 0.08], useClassTint: false },
        { id: 'valve', name: 'Warning Valve', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0.58, 0], rot: [0, 0, 0], size: [0.06, 0.08, 0.06], round: 0.01, slot: 7, color: [0.1, 0.1, 0.1], metal: 0.8, rough: 0.25, emit: 2.4, emitColor: [1.0, 0.12, 0.08], useClassTint: false },
      ]],
      ['prop_crate',    'Prop: Supply Crate',    3, { id: 'prop', params: { style: 'crate', palette: 'amber', kind: 'crate', width: 0.48, height: 0.42, depth: 0.48, bayCut: true, trimGlow: 1.8 } }, null],
      ['prop_terminal', 'Prop: Data Terminal',   4, { id: 'prop', params: { style: 'terminal', palette: 'cyan', kind: 'terminal', width: 0.48, height: 0.85, depth: 0.36, bayCut: false, trimGlow: 2.8 } }, null],
      ['prop_planter',  'Prop: Ceramic Urn',     5, null, [
        { id: 'urn', name: 'Urn Vessel', bone: 0, shape: 'sphere', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, -0.05, 0], rot: [0, 0, 0], size: [0.34, 0.42, 0.34], round: 0, slot: 0, color: [0.22, 0.18, 0.16], metal: 0.2, rough: 0.32, emit: 0, emitColor: [0.2, 1, 0.5], useClassTint: false },
        { id: 'rim', name: 'Urn Rim', bone: 0, shape: 'torus', op: 'smooth', scope: 'prev', smoothK: 0.03, mirrorX: false, pos: [0, 0.36, 0], rot: [0, 0, 0], size: [0.24, 0.045, 0.045], round: 0, slot: 0, color: [0.65, 0.56, 0.42], metal: 0.4, rough: 0.28, emit: 0, emitColor: [0.2, 1, 0.5], useClassTint: false },
      ]],
      ['prop_lantern',  'Prop: Street Lantern',  6, null, [
        { id: 'glow', name: 'Lantern Globe', bone: 0, shape: 'sphere', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0, 0], rot: [0, 0, 0], size: [0.28, 0.38, 0.28], round: 0, slot: 7, color: [0.3, 0.12, 0.08], metal: 0.1, rough: 0.6, emit: 2.6, emitColor: [1.0, 0.42, 0.18], useClassTint: false },
        { id: 'cap', name: 'Top Cap', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0.38, 0], rot: [0, 0, 0], size: [0.12, 0.04, 0.12], round: 0.01, slot: 0, color: [0.08, 0.08, 0.1], metal: 0.75, rough: 0.3, emit: 0, emitColor: [1, 0.4, 0.2], useClassTint: false },
      ]],
      ['prop_cart',     'Prop: Cargo Cart',      7, null, [
        { id: 'bed', name: 'Cart Tub', bone: 0, shape: 'box', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, 0.08, 0], rot: [0, 0, 0], size: [0.56, 0.26, 0.36], round: 0.03, slot: 0, color: [0.20, 0.16, 0.12], metal: 0.45, rough: 0.52, emit: 0, emitColor: [1, 0.6, 0.2], useClassTint: false },
        { id: 'cut', name: 'Tub Hollow', bone: 0, shape: 'box', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, 0.22, 0], rot: [0, 0, 0], size: [0.49, 0.24, 0.29], round: 0.01, slot: 0, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: [1, 0.6, 0.2], useClassTint: false },
        { id: 'wheels', name: 'Cart Wheels', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.22, -0.26, 0.34], rot: [90, 0, 0], size: [0.18, 0.05, 0.18], round: 0.01, slot: 0, color: [0.08, 0.08, 0.10], metal: 0.6, rough: 0.4, emit: 0, emitColor: [1, 0.6, 0.2], useClassTint: false },
      ]],
      ['prop_crystal',  'Prop: Data Crystal',    8, null, [
        { id: 'shard', name: 'Crystal Shard', bone: 0, shape: 'prism', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0, 0], rot: [10, 18, 8], size: [0.32, 0.65, 0.32], round: 0.01, slot: 7, color: [0.08, 0.24, 0.32], metal: 0.3, rough: 0.12, emit: 2.2, emitColor: [0.05, 0.88, 1.0], useClassTint: false },
      ]],
      ['prop_pylon',    'Prop: Energy Pylon',    9, null, [
        { id: 'prism', name: 'Tri-Pylon Spire', bone: 0, shape: 'prism', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0, 0], rot: [0, 0, 0], size: [0.34, 0.85, 0.34], round: 0.01, slot: 0, color: [0.09, 0.11, 0.15], metal: 0.8, rough: 0.24, emit: 1.4, emitColor: [0.75, 0.25, 1.0], useClassTint: false },
      ]],
      ['prop_pod',      'Prop: Cryo Pod',       10, { id: 'prop', params: { style: 'pod', palette: 'emerald', kind: 'pod', width: 0.44, height: 1.05, depth: 0.44, bayCut: false, trimGlow: 2.6 } }, null],
      ['prop_lamp',     'Prop: Signal Stand',   11, null, [
        { id: 'base', name: 'Stand Base', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, -0.58, 0], rot: [0, 0, 0], size: [0.28, 0.04, 0.28], round: 0.01, slot: 0, color: [0.65, 0.50, 0.24], metal: 0.9, rough: 0.26, emit: 0, emitColor: [1, 0.6, 0.2], useClassTint: false },
        { id: 'stem', name: 'Stem', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, -0.1, 0], rot: [0, 0, 0], size: [0.035, 0.48, 0.035], round: 0.005, slot: 0, color: [0.65, 0.50, 0.24], metal: 0.9, rough: 0.26, emit: 0, emitColor: [1, 0.6, 0.2], useClassTint: false },
        { id: 'bar', name: 'Crossbar', bone: 0, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0.32, 0], rot: [0, 0, 90], size: [0.025, 0.34, 0.025], round: 0, slot: 0, color: [0.65, 0.50, 0.24], metal: 0.9, rough: 0.26, emit: 0, emitColor: [1, 0.6, 0.2], useClassTint: false },
        { id: 'flames', name: 'Signal Nodes', bone: 0, shape: 'sphere', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: true, pos: [0.28, 0.46, 0], rot: [0, 0, 0], size: [0.055, 0.085, 0.055], round: 0, slot: 7, color: [0.2, 0.1, 0.05], metal: 0.1, rough: 0.2, emit: 2.8, emitColor: [1.0, 0.62, 0.18], useClassTint: false },
      ]],
      ['prop_car',      'Prop: Cyberpunk Car',  12, { id: 'prop', params: { style: 'car', palette: 'crimson', kind: 'car', width: 0.92, height: 0.62, depth: 1.95, bayCut: false, trimGlow: 2.8 } }, null],
      ['prop_trashcan', 'Prop: Street Trash',   13, null, [
        { id: 'bin', name: 'Ribbed Bin', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, -0.05, 0], rot: [0, 0, 0], size: [0.28, 0.42, 0.28], round: 0.02, slot: 0, color: [0.16, 0.18, 0.22], metal: 0.72, rough: 0.36, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false },
        { id: 'hood', name: 'Domed Hood', bone: 0, shape: 'sphere', op: 'smooth', scope: 'prev', smoothK: 0.02, mirrorX: false, pos: [0, 0.32, 0], rot: [0, 0, 0], size: [0.28, 0.28, 0.28], round: 0, slot: 0, color: [0.20, 0.22, 0.26], metal: 0.75, rough: 0.32, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false },
        { id: 'slot_cut', name: 'Trash Slot Cut', bone: 0, shape: 'box', op: 'subtract', scope: 'prev', smoothK: 0.01, mirrorX: false, pos: [0, 0.38, 0.22], rot: [0, 0, 0], size: [0.16, 0.10, 0.14], round: 0.02, slot: 0, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: [0, 0, 0], useClassTint: false },
      ]],
      ['prop_bench',    'Prop: Neon Bench',     14, { id: 'prop', params: { style: 'bench', palette: 'cyan', kind: 'bench', width: 1.10, height: 0.48, depth: 0.38, bayCut: false, trimGlow: 2.2 } }, null],
      ['prop_vending',  'Prop: Vending Machine',15, { id: 'prop', params: { style: 'vending', palette: 'crimson', kind: 'vending', width: 0.56, height: 1.05, depth: 0.42, bayCut: true, trimGlow: 2.6 } }, null],
    ].map(([id, name, slot, grammar, prims]) => ({
      id, name, category: 'prop', targetSlot: slot, overrideGame: false,
      bones: [{ id: 'root', name: 'Prop Origin', parent: -1, pos: [0, 0, 0] }],
      ...(grammar ? { grammar } : {}),
      prims: grammar ? buildFromGrammar(grammar.id, grammar.params) : prims,
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    })),
  ];
}
