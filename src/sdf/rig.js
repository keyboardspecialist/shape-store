// Shared Runtime GPU-Driven SDF Rig, Skeleton, IK, Animation & Packer
// Used by BOTH SHAPE//FORGE (sdf-studio.html) and SHAPE//DESCENT (src/levels/main.js).
//
// Packed GPU primitive format: 4 vec4f (16 floats = 64 bytes) per primitive:
//   v0: (pos.x, pos.y, pos.z, flagsAsFloat)
//       flags u32:
//         bits  0..2  : shape (0=box, 1=sphere, 2=capsule, 3=cylinder, 4=torus, 5=cone, 6=hexPrism)
//         bits  3..5  : op    (0=union, 1=smooth, 2=subtract, 3=smoothSub, 4=intersect, 5=smoothInt)
//         bit   6     : mirrorX
//         bit   7     : useTint
//         bits  8..10 : slot (0..7)
//         bit   11    : inGroup (1 = apply op to local group accumulator instead of global res)
//         bits 12..21 : origIdx (0..1023, source index in rig.prims for editor picking/selection)
//   v1: invQuat (x, y, z, w) — transforms query point into primitive local space with zero trig!
//   v2: (size.x, size.y, size.z, round)
//   v3: (albedoMetalU32_as_f32, emitRoughU32_as_f32, emitStrength, smoothK)

export const SHAPES = ['box', 'sphere', 'capsule', 'cylinder', 'torus', 'cone', 'prism'];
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
export const RIG_HDR_V4 = 2196;     // 48 slots x 2 vec4f = 96 vec4f (2196..2291)
export const RIG_MAX_SLOTS = 48;
export const RIG_PRIM_V4 = 2292;    // 512 prims x 4 vec4f = 2048 vec4f (2292..4339)
export const RIG_MAX_PRIMS = 512;
export const RIG_TOTAL_V4 = RIG_PRIM_V4 + RIG_MAX_PRIMS * 4; // 4340 vec4f

// Slot ranges inside RIG_HDR_V4:
//   0..3   : Active P1..P4 live-posed custom class rigs
//   4..13  : Custom weapon rigs mapped to weapon look gw = 1..10 (in weapon-local space)
//   14..29 : Custom enemy rigs mapped by enemy visual slot (0..15)
//   30..39 : Custom head/body/offhand gear overrides
export const RIG_SLOT_PLAYERS = 0;
export const RIG_SLOT_WEAPONS = 4;
export const RIG_SLOT_ENEMIES = 14;
export const RIG_SLOT_GEAR = 30;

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
export function proceduralPose(phase = 0, speed = 0, swing = 0, isGun = false) {
  const sw = Math.sin(phase) * speed;
  const bob = Math.abs(Math.cos(phase)) * 0.035 * speed;
  const pose = {
    pelvis: { pos: [0, bob, 0], rot: [speed * 4, sw * 5, 0] },
    torso: { pos: [0, 0, 0], rot: [speed * 6, -sw * 7, 0] },
    hipL: { pos: [0, 0, 0], rot: [-sw * 34, 0, 0] },
    kneeL: { pos: [0, 0, 0], rot: [Math.max(0, sw) * 40, 0, 0] },
    hipR: { pos: [0, 0, 0], rot: [sw * 34, 0, 0] },
    kneeR: { pos: [0, 0, 0], rot: [Math.max(0, -sw) * 40, 0, 0] },
    shoulderL: { pos: [0, 0, 0], rot: [sw * 28, 0, 0] },
    elbowL: { pos: [0, 0, 0], rot: [-18 - Math.max(0, -sw) * 20, 0, 0] },
    shoulderR: { pos: [0, 0, 0], rot: [-sw * 28, 0, 0] },
    elbowR: { pos: [0, 0, 0], rot: [-18 - Math.max(0, sw) * 20, 0, 0] },
  };
  if (swing > 0.01) {
    const k = Math.max(0, Math.min(1, swing));
    if (isGun) {
      const aim = Math.min(1, k * 4);
      pose.shoulderR.rot = [-75 * aim, -10 * aim, 0];
      pose.elbowR.rot = [-12 * aim, 0, 0];
      pose.torso.rot[1] -= 12 * aim;
    } else {
      const arc = -55 + k * 155;
      pose.torso.rot[1] += (k - 0.5) * 42;
      pose.shoulderR.rot = [-75 + Math.sin(k * Math.PI) * -25, arc * 0.55, -20];
      pose.elbowR.rot = [-22, 0, 0];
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
export function packRigPrimitives(rig, pose, outF32, startFloat = 0, maxPrims = 128) {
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
    const rnd = pr.round || 0;
    const shapeId = SHAPE_ID[pr.shape] ?? 0;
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

    const flags = (shapeId & 7)
      | ((opId & 7) << 3)
      | (mirror << 6)
      | (useTint << 7)
      | ((slot & 7) << 8)
      | ((inGroup ? 1 : 0) << 11)
      | ((origIdx & 0x3FF) << 12);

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
    const r = Math.hypot(sz[0] || 0.1, sz[1] || 0.1, sz[2] || 0.1) + rnd + (opId === 1 || opId === 3 || opId === 5 ? smoothK : 0) + 0.06;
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

// ---- Starter Presets matching SHAPE//DESCENT's 4 Classes, Weapons & Enemies ----
function baseHumanoidPrims(accent, bulk = 1.0) {
  return [
    { id: 'chest', name: 'Chest', bone: 2, shape: 'box', op: 'union', smoothK: 0.04, mirrorX: false, pos: [0, 0.04, 0.01], rot: [0, 0, 0], size: [0.19 * bulk, 0.16, 0.125 * bulk], round: 0.035, slot: 2, color: [0.09, 0.10, 0.13], metal: 0.55, rough: 0.34, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'waist', name: 'Waist', bone: 1, shape: 'box', op: 'smooth', smoothK: 0.04, mirrorX: false, pos: [0, 0.13, 0], rot: [0, 0, 0], size: [0.135 * bulk, 0.11, 0.10 * bulk], round: 0.03, slot: 0, color: [0.06, 0.065, 0.08], metal: 0.3, rough: 0.48, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'pelvis', name: 'Pelvis', bone: 1, shape: 'box', op: 'union', smoothK: 0.03, mirrorX: false, pos: [0, 0.0, 0], rot: [0, 0, 0], size: [0.155 * bulk, 0.075, 0.11 * bulk], round: 0.03, slot: 0, color: [0.07, 0.075, 0.095], metal: 0.4, rough: 0.42, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'neck', name: 'Neck', bone: 3, shape: 'cylinder', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.14, 0], rot: [0, 0, 0], size: [0.056, 0.06, 0.056], round: 0.01, slot: 0, color: [0.06, 0.06, 0.07], metal: 0.2, rough: 0.5, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'head', name: 'Cranium', bone: 3, shape: 'box', op: 'union', smoothK: 0.03, mirrorX: false, pos: [0, 0.02, 0], rot: [0, 0, 0], size: [0.105, 0.12, 0.115], round: 0.045, slot: 1, color: [0.08, 0.09, 0.11], metal: 0.5, rough: 0.3, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'visor', name: 'Cyber Visor', bone: 3, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, 0.02, 0.11], rot: [0, 0, 0], size: [0.095, 0.026, 0.03], round: 0.012, slot: 1, color: [0.02, 0.03, 0.04], metal: 0.2, rough: 0.15, emit: 2.4, emitColor: accent, useClassTint: true },
    { id: 'chest_trim', name: 'Chest Glow Strip', bone: 2, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.075 * bulk, 0.02, 0.135 * bulk], rot: [0, 0, 0], size: [0.014, 0.11, 0.012], round: 0.005, slot: 7, color: [0.05, 0.05, 0.06], metal: 0.2, rough: 0.2, emit: 1.8, emitColor: accent, useClassTint: true },
    { id: 'arm_uL', name: 'Upper Arm L', bone: 4, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.015, -0.13, -0.02], rot: [8, 0, -6], size: [0.054 * bulk, 0.13, 0.054], round: 0.0, slot: 3, color: [0.07, 0.075, 0.09], metal: 0.35, rough: 0.45, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'arm_lL', name: 'Forearm L', bone: 5, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.01, -0.13, 0.05], rot: [-20, 0, -4], size: [0.048 * bulk, 0.13, 0.048], round: 0.0, slot: 3, color: [0.09, 0.10, 0.12], metal: 0.5, rough: 0.35, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'arm_uR', name: 'Upper Arm R', bone: 7, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.015, -0.13, -0.02], rot: [8, 0, 6], size: [0.054 * bulk, 0.13, 0.054], round: 0.0, slot: 3, color: [0.07, 0.075, 0.09], metal: 0.35, rough: 0.45, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'arm_lR', name: 'Forearm R', bone: 8, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.01, -0.13, 0.05], rot: [-20, 0, 4], size: [0.048 * bulk, 0.13, 0.048], round: 0.0, slot: 3, color: [0.09, 0.10, 0.12], metal: 0.5, rough: 0.35, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'thighL', name: 'Thigh L', bone: 10, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.21, 0.02], rot: [-8, 0, 0], size: [0.068 * bulk, 0.21, 0.068], round: 0.0, slot: 4, color: [0.06, 0.065, 0.08], metal: 0.3, rough: 0.48, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'shinL', name: 'Shin L', bone: 11, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.005, -0.21, -0.02], rot: [8, 0, 0], size: [0.056 * bulk, 0.21, 0.056], round: 0.0, slot: 4, color: [0.08, 0.09, 0.11], metal: 0.45, rough: 0.38, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'bootL', name: 'Boot L', bone: 12, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.02, 0.045], rot: [0, 0, 0], size: [0.064, 0.056, 0.115], round: 0.02, slot: 4, color: [0.05, 0.055, 0.07], metal: 0.5, rough: 0.35, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'thighR', name: 'Thigh R', bone: 13, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.21, 0.02], rot: [-8, 0, 0], size: [0.068 * bulk, 0.21, 0.068], round: 0.0, slot: 4, color: [0.06, 0.065, 0.08], metal: 0.3, rough: 0.48, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'shinR', name: 'Shin R', bone: 14, shape: 'capsule', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.005, -0.21, -0.02], rot: [8, 0, 0], size: [0.056 * bulk, 0.21, 0.056], round: 0.0, slot: 4, color: [0.08, 0.09, 0.11], metal: 0.45, rough: 0.38, emit: 0, emitColor: accent, useClassTint: false },
    { id: 'bootR', name: 'Boot R', bone: 15, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.02, 0.045], rot: [0, 0, 0], size: [0.064, 0.056, 0.115], round: 0.02, slot: 4, color: [0.05, 0.055, 0.07], metal: 0.5, rough: 0.35, emit: 0, emitColor: accent, useClassTint: false },
  ];
}

function defaultClips() {
  return {
    idle: {
      dur: 2.0, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { torso: { pos: [0, 0, 0], rot: [0, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [4, 0, -4] }, shoulderR: { pos: [0, 0, 0], rot: [4, 0, 4] } } },
        { t: 1.0, ease: 'smooth', bones: { torso: { pos: [0, 0.025, 0], rot: [2, 0, 0] }, shoulderL: { pos: [0, 0.01, 0], rot: [-3, 0, -7] }, shoulderR: { pos: [0, 0.01, 0], rot: [-3, 0, 7] } } },
      ],
      events: [],
    },
    walk: {
      dur: 0.72, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { pelvis: { pos: [0, 0.02, 0], rot: [4, 6, 0] }, torso: { pos: [0, 0, 0], rot: [6, -8, 0] }, hipL: { pos: [0, 0, 0], rot: [-32, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [12, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [28, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [36, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [24, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-26, 0, 0] } } },
        { t: 0.18, ease: 'smooth', bones: { pelvis: { pos: [0, -0.02, 0], rot: [3, 0, 0] }, torso: { pos: [0, 0, 0], rot: [5, 0, 0] }, hipL: { pos: [0, 0, 0], rot: [-6, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [18, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [6, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [24, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [0, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [0, 0, 0] } } },
        { t: 0.36, ease: 'smooth', bones: { pelvis: { pos: [0, 0.02, 0], rot: [4, -6, 0] }, torso: { pos: [0, 0, 0], rot: [6, 8, 0] }, hipL: { pos: [0, 0, 0], rot: [28, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [36, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [-32, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [12, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-26, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [24, 0, 0] } } },
        { t: 0.54, ease: 'smooth', bones: { pelvis: { pos: [0, -0.02, 0], rot: [3, 0, 0] }, torso: { pos: [0, 0, 0], rot: [5, 0, 0] }, hipL: { pos: [0, 0, 0], rot: [6, 0, 0] }, kneeL: { pos: [0, 0, 0], rot: [24, 0, 0] }, hipR: { pos: [0, 0, 0], rot: [-6, 0, 0] }, kneeR: { pos: [0, 0, 0], rot: [18, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [0, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [0, 0, 0] } } },
      ],
      events: [],
    },
    attack: {
      dur: 0.44, loop: true,
      keys: [
        { t: 0.0, ease: 'snap', bones: { torso: { pos: [0, 0, 0], rot: [6, -34, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-110, -45, -18] }, elbowR: { pos: [0, 0, 0], rot: [-35, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [24, 15, -12] } } },
        { t: 0.14, ease: 'snap', bones: { torso: { pos: [0, -0.03, 0.05], rot: [14, 38, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-62, 58, -10] }, elbowR: { pos: [0, 0, 0], rot: [-10, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-30, -18, -8] } } },
        { t: 0.34, ease: 'smooth', bones: { torso: { pos: [0, 0, 0], rot: [4, 12, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-20, 12, 0] }, elbowR: { pos: [0, 0, 0], rot: [-15, 0, 0] } } },
      ],
      events: [{ t: 0.12, sfx: 'blade_1', label: 'Slash Impact' }],
    },
    cast: {
      dur: 0.70, loop: true,
      keys: [
        { t: 0.0, ease: 'smooth', bones: { torso: { pos: [0, 0, 0], rot: [-6, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-68, -22, -16] }, shoulderR: { pos: [0, 0, 0], rot: [-68, 22, 16] }, elbowL: { pos: [0, 0, 0], rot: [-45, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-45, 0, 0] } } },
        { t: 0.32, ease: 'snap', bones: { torso: { pos: [0, 0.04, 0.05], rot: [12, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-92, 14, -6] }, shoulderR: { pos: [0, 0, 0], rot: [-92, -14, 6] }, elbowL: { pos: [0, 0, 0], rot: [-8, 0, 0] }, elbowR: { pos: [0, 0, 0], rot: [-8, 0, 0] } } },
        { t: 0.62, ease: 'smooth', bones: { torso: { pos: [0, 0, 0], rot: [0, 0, 0] }, shoulderL: { pos: [0, 0, 0], rot: [-15, 0, 0] }, shoulderR: { pos: [0, 0, 0], rot: [-15, 0, 0] } } },
      ],
      events: [{ t: 0.30, sfx: 'crash', label: 'Packet Burst' }],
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
        ...baseHumanoidPrims(roninCol, 1.0),
        { id: 'pauldron', name: 'Samurai Pauldrons', bone: 2, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: true, pos: [0.29, 0.17, 0], rot: [0, 0, -14], size: [0.105, 0.042, 0.125], round: 0.018, slot: 7, color: [0.10, 0.09, 0.12], metal: 0.75, rough: 0.28, emit: 0.8, emitColor: roninCol, useClassTint: true },
        { id: 'tasset', name: 'Armored Tassets', bone: 1, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: true, pos: [0.19, -0.17, -0.01], rot: [0, 0, 8], size: [0.055, 0.19, 0.12], round: 0.015, slot: 7, color: [0.09, 0.09, 0.11], metal: 0.65, rough: 0.32, emit: 0, emitColor: roninCol, useClassTint: false },
        { id: 'horns', name: 'Oni Cyber Horns', bone: 3, shape: 'capsule', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.11, 0.15, 0.01], rot: [-28, 0, -34], size: [0.018, 0.095, 0.018], round: 0.0, slot: 7, color: [0.12, 0.06, 0.09], metal: 0.5, rough: 0.22, emit: 2.2, emitColor: roninCol, useClassTint: true },
        { id: 'scabbard', name: 'Back Scabbard', bone: 2, shape: 'capsule', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0.0, -0.05, -0.17], rot: [0, 0, 28], size: [0.025, 0.39, 0.025], round: 0.0, slot: 7, color: [0.06, 0.06, 0.08], metal: 0.7, rough: 0.3, emit: 0, emitColor: roninCol, useClassTint: false },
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
        ...baseHumanoidPrims(netCol, 0.88),
        { id: 'collar', name: 'High Collar Outer', bone: 2, shape: 'cylinder', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, 0.28, -0.02], rot: [0, 0, 0], size: [0.185, 0.11, 0.185], round: 0.01, slot: 7, color: [0.06, 0.09, 0.12], metal: 0.55, rough: 0.3, emit: 0, emitColor: netCol, useClassTint: false },
        { id: 'collar_cut', name: 'Collar Hollow', bone: 2, shape: 'cylinder', op: 'smoothSub', scope: 'prev', smoothK: 0.015, mirrorX: false, pos: [0, 0.29, 0.03], rot: [0, 0, 0], size: [0.145, 0.14, 0.145], round: 0.0, slot: 7, color: [0, 0, 0], metal: 0, rough: 0.5, emit: 0, emitColor: netCol, useClassTint: false },
        { id: 'halo', name: 'Neural Halo', bone: 3, shape: 'torus', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.07, -0.14], rot: [90, 0, 0], size: [0.25, 0.018, 0.018], round: 0.0, slot: 7, color: [0.05, 0.14, 0.18], metal: 0.4, rough: 0.2, emit: 2.6, emitColor: netCol, useClassTint: true },
        { id: 'mantle', name: 'Split Tech Mantle', bone: 1, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: true, pos: [0.12, -0.22, -0.15], rot: [6, 0, 0], size: [0.082, 0.34, 0.024], round: 0.012, slot: 7, color: [0.05, 0.07, 0.10], metal: 0.45, rough: 0.36, emit: 0, emitColor: netCol, useClassTint: false },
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
        ...baseHumanoidPrims(gunCol, 1.06),
        { id: 'hat_brim', name: 'Outlaw Hat Brim', bone: 3, shape: 'cylinder', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.12, 0.02], rot: [-4, 0, 0], size: [0.24, 0.014, 0.24], round: 0.005, slot: 7, color: [0.10, 0.08, 0.06], metal: 0.25, rough: 0.45, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'hat_crown', name: 'Outlaw Hat Crown', bone: 3, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, 0.18, 0.01], rot: [-4, 0, 0], size: [0.115, 0.055, 0.13], round: 0.02, slot: 7, color: [0.08, 0.07, 0.06], metal: 0.3, rough: 0.42, emit: 0.4, emitColor: gunCol, useClassTint: true },
        { id: 'pauldron_r', name: 'Asym Shoulder Plate', bone: 7, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0.03, 0.05, 0], rot: [0, 0, -10], size: [0.10, 0.065, 0.12], round: 0.025, slot: 7, color: [0.16, 0.13, 0.09], metal: 0.72, rough: 0.3, emit: 0.8, emitColor: gunCol, useClassTint: true },
        { id: 'holsters', name: 'Twin Hip Holsters', bone: 1, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.21, -0.08, 0.02], rot: [0, 0, 0], size: [0.045, 0.10, 0.065], round: 0.016, slot: 7, color: [0.11, 0.08, 0.05], metal: 0.4, rough: 0.45, emit: 0, emitColor: gunCol, useClassTint: false },
        { id: 'duster', name: 'Duster Coat Tail', bone: 1, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.25, -0.15], rot: [8, 0, 0], size: [0.23, 0.30, 0.035], round: 0.015, slot: 7, color: [0.09, 0.07, 0.06], metal: 0.2, rough: 0.52, emit: 0, emitColor: gunCol, useClassTint: false },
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
        ...baseHumanoidPrims(secCol, 1.12),
        { id: 'backpack', name: 'Scanner Rig Pack', bone: 2, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, -0.02, -0.22], rot: [0, 0, 0], size: [0.19, 0.22, 0.095], round: 0.025, slot: 7, color: [0.08, 0.11, 0.10], metal: 0.65, rough: 0.32, emit: 0, emitColor: secCol, useClassTint: false },
        { id: 'antennas', name: 'Twin Comms Antennas', bone: 2, shape: 'capsule', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.14, 0.40, -0.24], rot: [-4, 0, -3], size: [0.016, 0.26, 0.016], round: 0.0, slot: 7, color: [0.14, 0.18, 0.16], metal: 0.8, rough: 0.25, emit: 0, emitColor: secCol, useClassTint: false },
        { id: 'beacon', name: 'Antenna Beacons', bone: 2, shape: 'sphere', op: 'union', smoothK: 0.01, mirrorX: true, pos: [0.15, 0.67, -0.25], rot: [0, 0, 0], size: [0.036, 0.036, 0.036], round: 0.0, slot: 7, color: [0.04, 0.2, 0.12], metal: 0.2, rough: 0.2, emit: 2.5, emitColor: secCol, useClassTint: true },
        { id: 'med_pod', name: 'Holo-Med Shoulder Pod', bone: 4, shape: 'box', op: 'union', smoothK: 0.02, mirrorX: false, pos: [-0.07, 0.16, 0.02], rot: [0, 0, 0], size: [0.07, 0.065, 0.085], round: 0.02, slot: 7, color: [0.1, 0.14, 0.12], metal: 0.6, rough: 0.3, emit: 1.6, emitColor: secCol, useClassTint: true },
      ],
      clips: defaultClips(),
    },
    {
      id: 'weapon_katana',
      name: 'Mono-Katana',
      category: 'weapon',
      targetSlot: 1, // gw = 1 (Katana)
      overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      prims: [
        { id: 'grip', name: 'Wrapped Grip', bone: 0, shape: 'capsule', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0, -0.06], rot: [90, 0, 0], size: [0.022, 0.13, 0.022], round: 0.0, slot: 5, color: [0.06, 0.05, 0.06], metal: 0.15, rough: 0.65, emit: 0, emitColor: [1, 0.2, 0.5], useClassTint: false },
        { id: 'tsuba', name: 'Cyber Tsuba Guard', bone: 0, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0, 0.08], rot: [0, 0, 0], size: [0.065, 0.032, 0.016], round: 0.006, slot: 5, color: [0.22, 0.24, 0.28], metal: 0.85, rough: 0.22, emit: 0, emitColor: [1, 0.2, 0.5], useClassTint: false },
        { id: 'blade', name: 'Carbon Spine', bone: 0, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.008, 0.58], rot: [0, 0, 0], size: [0.011, 0.022, 0.49], round: 0.004, slot: 5, color: [0.58, 0.62, 0.68], metal: 0.95, rough: 0.14, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false },
        { id: 'edge', name: 'Plasma Mono-Edge', bone: 0, shape: 'box', op: 'union', smoothK: 0.005, mirrorX: false, pos: [0, -0.016, 0.58], rot: [0, 0, 0], size: [0.006, 0.008, 0.48], round: 0.002, slot: 5, color: [0.1, 0.2, 0.25], metal: 0.2, rough: 0.1, emit: 2.8, emitColor: [0.02, 0.85, 0.91], useClassTint: true },
      ],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'weapon_shotgun',
      name: 'Cyber Scattergun',
      category: 'weapon',
      targetSlot: 8, // gw = 8 (Heavy Rifle / Shotgun)
      overrideGame: false,
      bones: [{ id: 'root', name: 'Grip Origin', parent: -1, pos: [0, 0, 0] }],
      prims: [
        { id: 'receiver', name: 'Heavy Receiver', bone: 0, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.03, 0.14], rot: [0, 0, 0], size: [0.042, 0.056, 0.26], round: 0.012, slot: 5, color: [0.09, 0.10, 0.12], metal: 0.78, rough: 0.32, emit: 0, emitColor: [1, 0.72, 0.14], useClassTint: false },
        { id: 'stock', name: 'Tactical Stock', bone: 0, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, 0.01, -0.22], rot: [4, 0, 0], size: [0.032, 0.058, 0.14], round: 0.01, slot: 5, color: [0.06, 0.06, 0.07], metal: 0.4, rough: 0.5, emit: 0, emitColor: [1, 0.72, 0.14], useClassTint: false },
        { id: 'barrels', name: 'Twin Barrels', bone: 0, shape: 'cylinder', op: 'union', smoothK: 0.005, mirrorX: true, pos: [0.022, 0.05, 0.54], rot: [90, 0, 0], size: [0.021, 0.24, 0.021], round: 0.003, slot: 5, color: [0.22, 0.24, 0.27], metal: 0.9, rough: 0.24, emit: 0, emitColor: [1, 0.72, 0.14], useClassTint: false },
        { id: 'rail_glow', name: 'Charge Rail', bone: 0, shape: 'box', op: 'union', smoothK: 0.005, mirrorX: false, pos: [0, 0.095, 0.28], rot: [0, 0, 0], size: [0.014, 0.012, 0.24], round: 0.004, slot: 5, color: [0.1, 0.08, 0.04], metal: 0.3, rough: 0.2, emit: 2.2, emitColor: [1.0, 0.65, 0.12], useClassTint: true },
        { id: 'pump', name: 'Forend Pump', bone: 0, shape: 'box', op: 'union', smoothK: 0.01, mirrorX: false, pos: [0, -0.01, 0.46], rot: [0, 0, 0], size: [0.036, 0.032, 0.12], round: 0.01, slot: 5, color: [0.14, 0.11, 0.08], metal: 0.3, rough: 0.55, emit: 0, emitColor: [1, 0.72, 0.14], useClassTint: false },
      ],
      clips: { idle: { dur: 1.0, loop: true, keys: [], events: [] } },
    },
    {
      id: 'enemy_sentinel',
      name: 'Chrome Sentinel',
      category: 'enemy',
      targetSlot: 0,
      overrideGame: false,
      bones: structuredClone(STANDARD_BONES),
      prims: [
        ...baseHumanoidPrims([1.0, 0.16, 0.28], 1.22),
        { id: 'heavy_sh', name: 'Heavy Shoulder Armor', bone: 2, shape: 'box', op: 'union', smoothK: 0.03, mirrorX: true, pos: [0.36, 0.17, 0], rot: [0, 0, -10], size: [0.14, 0.10, 0.15], round: 0.03, slot: 2, color: [0.14, 0.13, 0.16], metal: 0.85, rough: 0.26, emit: 0, emitColor: [1, 0.16, 0.28], useClassTint: false },
        { id: 'core', name: 'Reactor Core', bone: 2, shape: 'sphere', op: 'union', smoothK: 0.02, mirrorX: false, pos: [0, 0.04, 0.15], rot: [0, 0, 0], size: [0.068, 0.068, 0.068], round: 0, slot: 7, color: [0.2, 0.02, 0.04], metal: 0.2, rough: 0.15, emit: 3.2, emitColor: [1.0, 0.16, 0.28], useClassTint: false },
      ],
      clips: defaultClips(),
    },
  ];
}
