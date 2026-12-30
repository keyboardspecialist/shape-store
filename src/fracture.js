// Live-SDF structural fracture, primitive slicing & unbounded connectivity graph
// for generated grammar buildings. Keeps both damaged standing structures AND
// detached collapsing sections as true live SDF primitive assemblies (zero
// voxelization proxy downgrade, zero floating upper sections on tall towers).
import { PRIM, MATERIALS } from './grammar.js';

const DECOR_MATS = new Set([
  MATERIALS.neon,
  MATERIALS.sign,
  MATERIALS.screen,
  MATERIALS.holo,
]);

export function primWorldAABB(p) {
  if (p.type === PRIM.seg) {
    const r = (p.r || 0.08) + (p.k || 0);
    return [
      Math.min(p.a[0], p.b[0]) - r,
      Math.min(p.a[1], p.b[1]) - r,
      Math.min(p.a[2], p.b[2]) - r,
      Math.max(p.a[0], p.b[0]) + r,
      Math.max(p.a[1], p.b[1]) + r,
      Math.max(p.a[2], p.b[2]) + r,
    ];
  }
  const yaw = p.yaw || 0;
  const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  const k = p.k || 0;
  const ex = c * p.h[0] + s * p.h[2] + k;
  const ez = s * p.h[0] + c * p.h[2] + k;
  const ey = p.h[1] + k;
  return [
    p.c[0] - ex, p.c[1] - ey, p.c[2] - ez,
    p.c[0] + ex, p.c[1] + ey, p.c[2] + ez,
  ];
}

export function primVolume(p) {
  if (p.type === PRIM.seg) {
    const len = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]);
    return Math.PI * (p.r || 0.08) * (p.r || 0.08) * len;
  }
  const h = p.h;
  if (p.type === PRIM.cylY) return Math.PI * Math.min(h[0], h[2]) ** 2 * (2 * h[1]);
  if (p.type === PRIM.cylX) return Math.PI * Math.min(h[1], h[2]) ** 2 * (2 * h[0]);
  if (p.type === PRIM.cylZ) return Math.PI * Math.min(h[0], h[1]) ** 2 * (2 * h[2]);
  if (p.type === PRIM.sphere) return (4 / 3) * Math.PI * Math.min(h[0], h[1], h[2]) ** 3;
  return 8 * h[0] * h[1] * h[2];
}

export function primCenter(p) {
  if (p.type === PRIM.seg) {
    return [
      0.5 * (p.a[0] + p.b[0]),
      0.5 * (p.a[1] + p.b[1]),
      0.5 * (p.a[2] + p.b[2]),
    ];
  }
  return p.c;
}

export function isStructuralPrim(p) {
  if (!p || p.op === 1) return false;
  if (p.type === PRIM.seg) return false;
  if (DECOR_MATS.has(p.mat)) return false;
  const h = p.h;
  if (!h) return false;
  // Thin decorative fins, mullions, antennas, or tiny trim pieces cannot hold up a skyscraper
  if (Math.min(h[0], h[2]) < 0.42 && h[1] > 1.8) return false;
  if (h[1] < 0.16 && Math.max(h[0], h[2]) < 1.5) return false;
  return primVolume(p) >= 2.2;
}

export function clonePrim(p) {
  const o = {
    type: p.type,
    mat: p.mat,
    op: p.op || 0,
    color: p.color ? [p.color[0], p.color[1], p.color[2]] : [0.2, 0.2, 0.22],
    emit: p.emit || 0,
    p0: p.p0 || 0,
    p1: p.p1 || 0,
    k: p.k || 0,
    lot: p.lot || 0,
  };
  if (p.type === PRIM.seg) {
    o.a = [p.a[0], p.a[1], p.a[2]];
    o.b = [p.b[0], p.b[1], p.b[2]];
    o.r = p.r || 0.08;
  } else {
    o.c = [p.c[0], p.c[1], p.c[2]];
    o.h = [p.h[0], p.h[1], p.h[2]];
    o.yaw = p.yaw || 0;
    o.round = p.round || 0;
  }
  return o;
}

function makeSliceY(p, y0, y1) {
  const hy = 0.5 * (y1 - y0);
  if (hy < 0.45) return null;
  const np = clonePrim(p);
  np.c[1] = 0.5 * (y0 + y1);
  np.h[1] = hy;
  if (np.round) np.round = Math.min(np.round, Math.min(np.h[0], np.h[1], np.h[2]) * 0.45);
  return np;
}

// Create a sub-box in p's local rotated frame spanning [lx0..lx1, ly0..ly1, lz0..lz1]
function makeLocalSubBox(p, lx0, lx1, ly0, ly1, lz0, lz1) {
  const hx = 0.5 * (lx1 - lx0);
  const hy = 0.5 * (ly1 - ly0);
  const hz = 0.5 * (lz1 - lz0);
  if (hx < 0.45 || hy < 0.45 || hz < 0.45) return null;
  const mx = 0.5 * (lx0 + lx1);
  const my = 0.5 * (ly0 + ly1);
  const mz = 0.5 * (lz0 + lz1);
  const yaw = p.yaw || 0;
  // toLocal uses (dx*c - dz*s, dy, dx*s + dz*c), so inverse local->world uses +s/-s:
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const np = clonePrim(p);
  np.c[0] = p.c[0] + mx * c + mz * s;
  np.c[1] = p.c[1] + my;
  np.c[2] = p.c[2] - mx * s + mz * c;
  np.h = [hx, hy, hz];
  if (np.round) np.round = Math.min(np.round, Math.min(hx, hy, hz) * 0.45);
  return np;
}

function blastOverlapDist(p, cx, cy, cz, R, isCol) {
  if (p.type === PRIM.seg) {
    const mx = 0.5 * (p.a[0] + p.b[0]) - cx;
    const my = 0.5 * (p.a[1] + p.b[1]) - cy;
    const mz = 0.5 * (p.a[2] + p.b[2]) - cz;
    const halfLen = 0.5 * Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]) + (p.r || 0.08);
    const d = isCol ? Math.hypot(mx, mz) : Math.hypot(mx, my, mz);
    return d - halfLen - R;
  }
  const yaw = p.yaw || 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const dx = cx - p.c[0], dy = cy - p.c[1], dz = cz - p.c[2];
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const qx = Math.max(0, Math.abs(lx) - p.h[0]);
  const qy = isCol ? 0 : Math.max(0, Math.abs(dy) - p.h[1]);
  const qz = Math.max(0, Math.abs(lz) - p.h[2]);
  return Math.hypot(qx, qy, qz) - R;
}

// Slice or carve a single additive primitive against a blast volume.
// Returns { kept: Prim[], destroyed: boolean, cutY: number|null }
function carveSinglePrim(p, cx, cy, cz, R, isCol) {
  if (blastOverlapDist(p, cx, cy, cz, R, isCol) > 0) {
    return { kept: [p], destroyed: false, cutY: null };
  }

  // Segments, tiny props, and thin decorative elements inside the blast:
  // tall vertical trim/neon strips slice cleanly at the blast height instead of spanning across air!
  if (p.type === PRIM.seg || !isStructuralPrim(p)) {
    if (!isCol && p.type !== PRIM.seg && p.h && p.h[1] > 4.0) {
      const y0 = p.c[1] - p.h[1], y1 = p.c[1] + p.h[1];
      const cutHalf = Math.max(1.2, R * 0.85);
      const kept = [];
      const low = makeSliceY(p, y0, Math.min(y1, cy - cutHalf));
      const high = makeSliceY(p, Math.max(y0, cy + cutHalf), y1);
      if (low) kept.push(low);
      if (high) kept.push(high);
      return { kept, destroyed: true, cutY: null };
    }
    const pc = primCenter(p);
    const dist = isCol ? Math.hypot(pc[0] - cx, pc[2] - cz) : Math.hypot(pc[0] - cx, pc[1] - cy, pc[2] - cz);
    const maxSpan = p.type === PRIM.seg
      ? 0.5 * Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2])
      : Math.max(p.h[0], p.h[1], p.h[2]);
    if (dist <= R * 1.05 + maxSpan * 0.45) {
      return { kept: [], destroyed: true, cutY: null };
    }
    return { kept: [p], destroyed: false, cutY: null };
  }

  const yaw = p.yaw || 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const dx = cx - p.c[0], dy = cy - p.c[1], dz = cz - p.c[2];
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const hx = p.h[0], hy = p.h[1], hz = p.h[2];

  // Check if entire primitive is engulfed by the blast
  const farX = Math.abs(lx) + hx;
  const farZ = Math.abs(lz) + hz;
  const farY = isCol ? 0 : (Math.abs(dy) + hy);
  if (Math.hypot(farX, farY, farZ) <= R * 1.18) {
    return { kept: [], destroyed: true, cutY: null };
  }

  // Column blast (orbital laser): vaporize the horizontal footprint inside R
  if (isCol) {
    const minDimXZ = Math.min(hx, hz);
    const distAxis = Math.hypot(lx, lz);
    if (distAxis <= R * 0.92 + minDimXZ * 0.25 && R >= minDimXZ * 0.55) {
      return { kept: [], destroyed: true, cutY: null };
    }
    // Wide box clipped by column: split along X/Z around the column
    if (p.type === PRIM.box) {
      const cutX0 = Math.max(-hx, lx - R * 0.92), cutX1 = Math.min(hx, lx + R * 0.92);
      const cutZ0 = Math.max(-hz, lz - R * 0.92), cutZ1 = Math.min(hz, lz + R * 0.92);
      const kept = [];
      const add = (np) => { if (np) kept.push(np); };
      add(makeLocalSubBox(p, -hx, cutX0, -hy, hy, -hz, hz));
      add(makeLocalSubBox(p, cutX1, hx, -hy, hy, -hz, hz));
      add(makeLocalSubBox(p, cutX0, cutX1, -hy, hy, -hz, cutZ0));
      add(makeLocalSubBox(p, cutX0, cutX1, -hy, hy, cutZ1, hz));
      return { kept, destroyed: kept.length === 0, cutY: null };
    }
    return { kept: [], destroyed: true, cutY: null };
  }

  // Spherical blast: decide between clean vertical shear slice vs. 3D architectural notch
  const minXZ = Math.min(hx, hz);
  const maxXZ = Math.max(hx, hz);
  const distAxisXZ = Math.hypot(lx, lz);

  // Full cross-section horizontal cut (e.g. rocket/nuke/railgun punching through a tower shaft or cylinder)
  const fullCut =
    p.type !== PRIM.box ||
    (R >= minXZ * 0.62 && distAxisXZ <= maxXZ * 0.78 + R * 0.45) ||
    (R >= maxXZ * 0.52 && distAxisXZ <= maxXZ * 0.55);

  if (fullCut && (p.type === PRIM.box || p.type === PRIM.cylY || p.type === PRIM.prism)) {
    const y0 = p.c[1] - hy;
    const y1 = p.c[1] + hy;
    const effDist = Math.max(0, distAxisXZ - minXZ * 0.42);
    const chord = Math.sqrt(Math.max(R * R * 0.30, R * R - effDist * effDist * 0.45));
    const cutHalf = Math.max(1.4, Math.min(R * 0.96, chord * 0.88));
    const cutBot = cy - cutHalf;
    const cutTop = cy + cutHalf;
    const kept = [];
    const low = makeSliceY(p, y0, Math.min(y1, cutBot));
    const high = makeSliceY(p, Math.max(y0, cutTop), y1);
    if (low) kept.push(low);
    if (high) kept.push(high);
    return { kept, destroyed: true, cutY: cutTop };
  }

  // Glancing / corner bite on a wide box (e.g. Megablock): 3D architectural sub-box split around blast
  if (p.type === PRIM.box) {
    const rBox = R * 0.86;
    const cx0 = Math.max(-hx, lx - rBox), cx1 = Math.min(hx, lx + rBox);
    const cy0 = Math.max(-hy, dy - rBox), cy1 = Math.min(hy, dy + rBox);
    const cz0 = Math.max(-hz, lz - rBox), cz1 = Math.min(hz, lz + rBox);
    if (cx1 - cx0 < 0.6 || cy1 - cy0 < 0.6 || cz1 - cz0 < 0.6) {
      return { kept: [p], destroyed: false, cutY: null };
    }
    const kept = [];
    const add = (np) => { if (np) kept.push(np); };
    // Below & above the notched vertical band (full XZ footprint!)
    add(makeLocalSubBox(p, -hx, hx, -hy, cy0, -hz, hz));
    add(makeLocalSubBox(p, -hx, hx, cy1, hy, -hz, hz));
    // Surviving flanking wings inside the blasted vertical band [cy0..cy1]
    add(makeLocalSubBox(p, -hx, cx0, cy0, cy1, -hz, hz));
    add(makeLocalSubBox(p, cx1, hx, cy0, cy1, -hz, hz));
    add(makeLocalSubBox(p, cx0, cx1, cy0, cy1, -hz, cz0));
    add(makeLocalSubBox(p, cx0, cx1, cy0, cy1, cz1, hz));
    return { kept, destroyed: true, cutY: p.c[1] + cy1 };
  }

  // Small/other solid primitive (sphere, horizontal cyl, prism) overlapping blast
  if (Math.hypot(dx, dy, dz) <= R * 1.15) {
    return { kept: [], destroyed: true, cutY: null };
  }
  return { kept: [p], destroyed: false, cutY: null };
}

function aabbOverlap(a, b, pad) {
  return (
    a[0] <= b[3] + pad && a[3] >= b[0] - pad &&
    a[1] <= b[4] + pad && a[4] >= b[1] - pad &&
    a[2] <= b[5] + pad && a[5] >= b[2] - pad
  );
}

function aabbGapSq(a, b) {
  const dx = a[0] > b[3] ? a[0] - b[3] : (b[0] > a[3] ? b[0] - a[3] : 0);
  const dy = a[1] > b[4] ? a[1] - b[4] : (b[1] > a[4] ? b[1] - a[4] : 0);
  const dz = a[2] > b[5] ? a[2] - b[5] : (b[2] > a[5] ? b[2] - a[5] : 0);
  return dx * dx + dy * dy + dz * dz;
}

// Build structural adjacency graph & flood-fill ground support with ZERO size cap.
function computeGroundedStructural(structPrims, structBB) {
  const n = structPrims.length;
  const adj = Array.from({ length: n }, () => []);
  const CONTACT = 0.52;
  for (let i = 0; i < n; i++) {
    const bi = structBB[i];
    for (let j = i + 1; j < n; j++) {
      const bj = structBB[j];
      if (!aabbOverlap(bi, bj, CONTACT)) continue;
      adj[i].push(j);
      adj[j].push(i);
    }
  }
  const grounded = new Uint8Array(n);
  const q = [];
  for (let i = 0; i < n; i++) {
    if (structBB[i][1] <= 0.65) {
      grounded[i] = 1;
      q.push(i);
    }
  }
  for (let qi = 0; qi < q.length; qi++) {
    const u = q[qi];
    const nb = adj[u];
    for (let k = 0; k < nb.length; k++) {
      const v = nb[k];
      if (!grounded[v]) {
        grounded[v] = 1;
        q.push(v);
      }
    }
  }
  return { adj, grounded };
}

// Fracture a lot's live SDF primitives against a blast.
// Returns:
//   {
//     changed: boolean,
//     standingPrims: Prim[],
//     standingLights: Light[],
//     standingMaxY: number,
//     fallingPieces: Array<{ com, prims, volume, cutY, toppleDir, accentCol }>,
//     destroyedPts: Array<[x, y, z]>,
//   }
export function fractureLotPrims(origPrims, origLights, blastCenter, blastRadius, shape, gravityCollapse = true) {
  const [cx, cy, cz] = blastCenter;
  const isCol = shape === 'column';
  const R = blastRadius;

  const cutters = [];
  const additive = [];
  for (let i = 0; i < origPrims.length; i++) {
    const p = origPrims[i];
    if (p.op === 1) cutters.push(clonePrim(p));
    else additive.push(clonePrim(p));
  }

  let changed = false;
  let survived = [];
  const destroyedPts = [];
  let minCutY = 1e9;

  for (let i = 0; i < additive.length; i++) {
    const p = additive[i];
    const r = carveSinglePrim(p, cx, cy, cz, R, isCol);
    if (r.destroyed) {
      changed = true;
      const pc = primCenter(p);
      destroyedPts.push([pc[0], pc[1], pc[2]]);
    }
    if (r.cutY !== null && r.cutY < minCutY) minCutY = r.cutY;
    for (let j = 0; j < r.kept.length; j++) survived.push(r.kept[j]);
  }

  if (!changed) {
    return {
      changed: false,
      standingPrims: origPrims,
      standingLights: origLights,
      standingMaxY: 0,
      fallingPieces: [],
      destroyedPts,
    };
  }

  // Partition surviving primitives into load-bearing structural vs decorative attachments
  let structPrims = [];
  const decorPrims = [];
  for (let i = 0; i < survived.length; i++) {
    if (isStructuralPrim(survived[i])) structPrims.push(survived[i]);
    else decorPrims.push(survived[i]);
  }

  let structBB = structPrims.map(primWorldAABB);
  let hingePos = null;

  if (gravityCollapse && structPrims.length > 0) {
    let { adj, grounded } = computeGroundedStructural(structPrims, structBB);

    // Undercut structural shear check: if a wide tower/megablock had >74% of its
    // cross-section blown out beneath a heavy upper mass, snap the overloaded slivers!
    const yMinScan = Math.max(0.5, isCol ? 1.0 : cy - R * 0.9);
    const yMaxScan = isCol ? 40.0 : cy + R * 0.9;
    let sheared = false;
    for (let ySlice = yMinScan; ySlice <= yMaxScan; ySlice += 2.5) {
      let supArea = 0;
      let upperVol = 0;
      let upperMaxArea = 0;
      const sliceIdx = [];
      for (let i = 0; i < structPrims.length; i++) {
        if (!grounded[i]) continue;
        const b = structBB[i];
        const area = Math.max(0.25, (b[3] - b[0]) * (b[5] - b[2]));
        if (b[1] <= ySlice + 0.3 && b[4] >= ySlice - 0.3) {
          supArea += area;
          sliceIdx.push(i);
        }
        if (b[4] > ySlice + 2.2) {
          const aboveFrac = Math.min(1, (b[4] - ySlice) / Math.max(0.5, b[4] - b[1]));
          upperVol += primVolume(structPrims[i]) * aboveFrac;
          if (area > upperMaxArea) upperMaxArea = area;
        }
      }
      if (sliceIdx.length > 0 && upperVol >= 180 && upperMaxArea > 0 && supArea <= upperMaxArea * 0.26) {
        // Snap overloaded support pillars at ySlice!
        let hx = 0, hy = 0, hz = 0;
        const nextStruct = [];
        const sliceSet = new Set(sliceIdx);
        for (let i = 0; i < structPrims.length; i++) {
          const sp = structPrims[i];
          if (!sliceSet.has(i)) {
            nextStruct.push(sp);
            continue;
          }
          const pc = primCenter(sp);
          hx += pc[0]; hy += ySlice; hz += pc[2];
          const b = structBB[i];
          const low = makeSliceY(sp, b[1], ySlice - 1.0);
          const high = makeSliceY(sp, ySlice + 1.0, b[4]);
          if (low) nextStruct.push(low);
          if (high) nextStruct.push(high);
        }
        hingePos = [hx / sliceIdx.length, hy / sliceIdx.length, hz / sliceIdx.length];
        structPrims = nextStruct;
        structBB = structPrims.map(primWorldAABB);
        ({ adj, grounded } = computeGroundedStructural(structPrims, structBB));
        if (ySlice + 1.0 < minCutY) minCutY = ySlice + 1.0;
        sheared = true;
        break;
      }
    }

    // Group ungrounded structural primitives into connected components (NO cap!)
    const compId = new Int32Array(structPrims.length); // 0 = grounded, 1..K = falling pieces
    let nComps = 0;
    for (let i = 0; i < structPrims.length; i++) {
      if (grounded[i] || compId[i] !== 0) continue;
      nComps++;
      compId[i] = nComps;
      const q = [i];
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi];
        const nb = adj[u];
        for (let k = 0; k < nb.length; k++) {
          const v = nb[k];
          if (!grounded[v] && compId[v] === 0) {
            compId[v] = nComps;
            q.push(v);
          }
        }
      }
    }

    // Collect component primitive lists (0 = standing, 1..nComps = falling)
    const compPrims = Array.from({ length: nComps + 1 }, () => []);
    const compBBs = Array.from({ length: nComps + 1 }, () => [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]);
    const expandBB = (dst, bb) => {
      if (bb[0] < dst[0]) dst[0] = bb[0];
      if (bb[1] < dst[1]) dst[1] = bb[1];
      if (bb[2] < dst[2]) dst[2] = bb[2];
      if (bb[3] > dst[3]) dst[3] = bb[3];
      if (bb[4] > dst[4]) dst[4] = bb[4];
      if (bb[5] > dst[5]) dst[5] = bb[5];
    };

    for (let i = 0; i < structPrims.length; i++) {
      const cid = compId[i];
      compPrims[cid].push(structPrims[i]);
      expandBB(compBBs[cid], structBB[i]);
    }

    // Assign every decorative primitive (signs, neon strips, antennas, screens, holos)
    // to whichever structural component it touches; never leave unattached floating decor!
    for (let i = 0; i < decorPrims.length; i++) {
      const dp = decorPrims[i];
      const db = primWorldAABB(dp);
      let bestComp = -1;
      let bestGapSq = 1.65 * 1.65; // max attachment gap
      for (let j = 0; j < structPrims.length; j++) {
        const g2 = aabbGapSq(db, structBB[j]);
        if (g2 < bestGapSq) {
          bestGapSq = g2;
          bestComp = compId[j];
        }
      }
      if (bestComp >= 0) {
        compPrims[bestComp].push(dp);
        expandBB(compBBs[bestComp], db);
      } else {
        // Detached floating sign/antenna with no supporting wall -> turn into rubble/sparks
        const pc = primCenter(dp);
        destroyedPts.push([pc[0], pc[1], pc[2]]);
      }
    }

    // Attach original architectural CSG cutters to whichever component they overlap
    for (let i = 0; i < cutters.length; i++) {
      const cp = cutters[i];
      const cb = primWorldAABB(cp);
      for (let cid = 0; cid <= nComps; cid++) {
        if (!compPrims[cid].length) continue;
        if (aabbOverlap(cb, compBBs[cid], 0.2)) {
          compPrims[cid].push(clonePrim(cp));
        }
      }
    }

    // Add a live scorched SDF blast-crater cutter to the standing stump if near the cut
    // (capped so repeated hits stay fast)
    const standingPrims = compPrims[0];
    if (standingPrims.length > 0 && !isCol) {
      let existingCraters = 0;
      for (let i = 0; i < standingPrims.length; i++) {
        if (standingPrims[i].op === 1 && standingPrims[i].mat === MATERIALS.dark) existingCraters++;
      }
      if (existingCraters < 6 && aabbOverlap(compBBs[0], [cx - R, cy - R, cz - R, cx + R, cy + R, cz + R], 0.4)) {
        standingPrims.push({
          type: PRIM.sphere,
          c: [cx, cy, cz],
          h: [R * 0.72, R * 0.72, R * 0.72],
          yaw: 0,
          round: 0,
          mat: MATERIALS.dark,
          op: 1,
          color: [0.05, 0.045, 0.05],
          emit: 0,
          p0: 0, p1: 0, k: 0, lot: 0,
        });
      }
    }

    // Keep only static lights that belong to the standing stump
    const standingLights = [];
    if (standingPrims.length > 0 && origLights && origLights.length) {
      const sb = compBBs[0];
      for (let i = 0; i < origLights.length; i++) {
        const l = origLights[i];
        const lp = l.p;
        if (lp[0] >= sb[0] - 4 && lp[0] <= sb[3] + 4 && lp[1] >= sb[1] - 4 && lp[1] <= sb[4] + 4 && lp[2] >= sb[2] - 4 && lp[2] <= sb[5] + 4) {
          const dBlast = isCol ? Math.hypot(lp[0] - cx, lp[2] - cz) : Math.hypot(lp[0] - cx, lp[1] - cy, lp[2] - cz);
          if (dBlast > R * 0.9) standingLights.push(l);
        }
      }
    }

    let standingMaxY = 0;
    for (let i = 0; i < standingPrims.length; i++) {
      const p = standingPrims[i];
      if (p.op === 1) continue;
      const top = p.type === PRIM.seg ? Math.max(p.a[1], p.b[1]) + (p.r || 0.08) : p.c[1] + p.h[1];
      if (top > standingMaxY) standingMaxY = top;
    }

    // Package each detached falling component as a live-SDF rigid-body chunk!
    const fallingPieces = [];
    for (let cid = 1; cid <= nComps; cid++) {
      const list = compPrims[cid];
      if (!list.length) continue;
      let totV = 0, mx = 0, my = 0, mz = 0;
      let accentCol = [0.22, 0.78, 1.0];
      let hasAccent = false;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (p.op === 1) continue;
        const v = Math.max(0.2, primVolume(p));
        const pc = primCenter(p);
        mx += pc[0] * v; my += pc[1] * v; mz += pc[2] * v;
        totV += v;
        if (!hasAccent && (p.mat === MATERIALS.neon || p.mat === MATERIALS.sign || p.mat === MATERIALS.screen) && p.color) {
          accentCol = [p.color[0], p.color[1], p.color[2]];
          hasAccent = true;
        }
      }
      if (totV < 4.5) {
        const pc = primCenter(list[0]);
        destroyedPts.push([pc[0], pc[1], pc[2]]);
        continue;
      }
      const com = [mx / totV, my / totV, mz / totV];
      const bb = compBBs[cid];
      const localCutY = (bb[1] > 1.2) ? (bb[1] - com[1]) : -1000;
      const toppleDir = hingePos
        ? [com[0] - hingePos[0], 0, com[2] - hingePos[2]]
        : [cx - com[0], 0, cz - com[2]];

      // Optional glowing scorch crater cutter on the detached chunk if blast grazed its fracture face
      if (!isCol && aabbOverlap(bb, [cx - R, cy - R, cz - R, cx + R, cy + R, cz + R], 0.35)) {
        list.push({
          type: PRIM.sphere,
          c: [cx, cy, cz],
          h: [R * 0.68, R * 0.68, R * 0.68],
          yaw: 0,
          round: 0,
          mat: MATERIALS.dark,
          op: 1,
          color: [1.0, 0.34, 0.08],
          emit: 2.2,
          p0: 0, p1: 0, k: 0, lot: 0,
        });
      }

      fallingPieces.push({
        com,
        prims: list,
        volume: totV,
        cutY: localCutY,
        toppleDir,
        accentCol,
      });
    }

    return {
      changed: true,
      standingPrims,
      standingLights,
      standingMaxY,
      fallingPieces,
      destroyedPts,
      sheared,
    };
  }

  // gravityCollapse disabled: keep everything that survived the blast
  const standingPrims = survived.concat(cutters);
  let standingMaxY = 0;
  for (let i = 0; i < standingPrims.length; i++) {
    const p = standingPrims[i];
    if (p.op === 1) continue;
    const top = p.type === PRIM.seg ? Math.max(p.a[1], p.b[1]) + (p.r || 0.08) : p.c[1] + p.h[1];
    if (top > standingMaxY) standingMaxY = top;
  }
  return {
    changed: true,
    standingPrims,
    standingLights: origLights || [],
    standingMaxY,
    fallingPieces: [],
    destroyedPts,
  };
}

// Select the most visually significant live primitives for a GPU rigid-body chunk
// (up to maxPrims), keeping structural mass first, then emissive signs/neon/roofs,
// and preserving CSG subtract cutters at the end so they cut the chunk's solids.
export function selectChunkPrims(prims, maxPrims = 44) {
  if (prims.length <= maxPrims) return prims;
  const cutters = [];
  const structs = [];
  const decors = [];
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i];
    if (p.op === 1) cutters.push(p);
    else if (isStructuralPrim(p)) structs.push(p);
    else decors.push(p);
  }
  structs.sort((a, b) => primVolume(b) - primVolume(a));
  decors.sort((a, b) => {
    const ea = (a.emit || 0) * 8 + primVolume(a);
    const eb = (b.emit || 0) * 8 + primVolume(b);
    return eb - ea;
  });
  const keepCutters = cutters.slice(0, Math.min(4, cutters.length));
  const rem = Math.max(1, maxPrims - keepCutters.length);
  const nStruct = Math.min(structs.length, Math.max(Math.ceil(rem * 0.65), rem - decors.length));
  const nDecor = Math.min(decors.length, rem - nStruct);
  return structs.slice(0, nStruct).concat(decors.slice(0, nDecor), keepCutters);
}
