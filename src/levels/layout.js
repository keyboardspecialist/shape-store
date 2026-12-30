// Level layout: rooms and corridors on a tile grid.
//
// This stage owns the logic; the shape grammar only dresses the result. It
// guarantees:
//   * every floor tile is reachable from the entrance (MST connections + a
//     final flood fill that would drop anything unreachable),
//   * entrance and exit are (approximately) the two most distant rooms, so the
//     critical path crosses the level,
//   * corridors avoid brushing past unrelated rooms (A* with penalties), and
//     corridor stubs that lead nowhere are pruned,
//   * prop slots never block a door, the entrance / exit, or split a room into
//     pockets: a slot is only accepted if the room stays fully connected.
// Dead-end rooms off the critical path become vaults, so detours pay off.

export const VOID = 0, ROOM = 1, CORR = 2;
export const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]; // +x -x +z -z

export function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- tiny binary heap for A*
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

function shapeMask(shape, w, h, R) {
  const m = new Uint8Array(w * h).fill(1);
  const clear = (x0, z0, cw, ch) => {
    for (let j = z0; j < z0 + ch; j++) for (let i = x0; i < x0 + cw; i++) m[j * w + i] = 0;
  };
  if (shape === 'oct') {
    const c = Math.max(1, Math.floor(Math.min(w, h) / 3.2));
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (i + j < c || (w - 1 - i) + j < c || i + (h - 1 - j) < c || (w - 1 - i) + (h - 1 - j) < c) m[j * w + i] = 0;
      }
    }
  } else if (shape === 'L') {
    const cw = Math.floor(w * 0.45), ch = Math.floor(h * 0.45);
    const q = Math.floor(R() * 4);
    clear(q & 1 ? w - cw : 0, q & 2 ? h - ch : 0, cw, ch);
  } else if (shape === 'cross') {
    const cw = Math.floor(w / 3), ch = Math.floor(h / 3);
    clear(0, 0, cw, ch); clear(w - cw, 0, cw, ch); clear(0, h - ch, cw, ch); clear(w - cw, h - ch, cw, ch);
  }
  return m;
}

function pickShape(R, weights, w, h) {
  const ok = { rect: true, oct: w >= 5 && h >= 5, L: w >= 6 && h >= 6, cross: w >= 7 && h >= 7 };
  let tot = 0;
  for (const k in weights) if (ok[k]) tot += weights[k];
  let r = R() * tot;
  for (const k in weights) { if (!ok[k]) continue; r -= weights[k]; if (r <= 0) return k; }
  return 'rect';
}

// P: { W, H, rooms, roomMin, roomMax, bigRoom, pad, corridor (1|2), loops, turn,
//      shapes {rect, oct, L, cross}, center ('rows'|'grid'|'center'|'none'),
//      wallDensity, centerDensity, hallArea }
export function generateLayout(seed, P) {
  const R = mulberry(seed);
  const ri = (a, b) => a + Math.floor(R() * (b - a + 1));
  const W = P.W, H = P.H;
  const tile = new Uint8Array(W * H);
  const rid = new Int16Array(W * H).fill(-1);
  const I = (x, z) => z * W + x;
  const inb = (x, z) => x >= 1 && z >= 1 && x < W - 1 && z < H - 1;
  const floor = (x, z) => x >= 0 && z >= 0 && x < W && z < H && tile[I(x, z)] !== VOID;

  // ---- 1. rooms (zone-specific architectural layout archetypes)
  const rooms = [];
  const arch = P.arch || 'scattered';
  const tryPlaceRoom = (x, z, w, h, shape, pad) => {
    if (w < 3 || h < 3 || x < 2 || z < 2 || x + w > W - 2 || z + h > H - 2) return null;
    if (rooms.some((r) => x - pad < r.x + r.w && x + w + pad > r.x && z - pad < r.z + r.h && z + h + pad > r.z)) return null;
    const sh = shape || pickShape(R, P.shapes, w, h);
    const mask = shapeMask(sh, w, h, R);
    const tiles = [];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (mask[j * w + i]) tiles.push([x + i, z + j]);
    if (tiles.length < 6) return null;
    const room = { id: rooms.length, x, z, w, h, shape: sh, tiles };
    for (const [tx, tz] of tiles) { tile[I(tx, tz)] = ROOM; rid[I(tx, tz)] = room.id; }
    let best = tiles[0], bd = 1e9;
    for (const [tx, tz] of tiles) {
      const d = Math.abs(tx + 0.5 - (x + w / 2)) + Math.abs(tz + 0.5 - (z + h / 2));
      if (d < bd) { bd = d; best = [tx, tz]; }
    }
    room.c = best;
    rooms.push(room);
    return room;
  };

  if (arch === 'open_atrium') {
    // Grand central octagonal/cross atrium hall + sparse spacious outer pavilions
    const cw = Math.min(14, Math.max(9, Math.round(Math.min(W, H) * 0.27)));
    const cx = Math.floor((W - cw) / 2), cz = Math.floor((H - cw) / 2);
    tryPlaceRoom(cx, cz, cw, cw, R() < 0.65 ? 'oct' : 'cross', 2);
    const target = Math.max(5, Math.round(P.rooms * 0.72));
    for (let a = 0; a < target * 90 && rooms.length < target; a++) {
      let w = ri(P.roomMin, P.roomMax), h = ri(P.roomMin, P.roomMax);
      if (R() < P.bigRoom) { w = Math.round(w * 1.25); h = Math.round(h * 1.25); }
      const x = ri(2, W - w - 2), z = ri(2, H - h - 2);
      tryPlaceRoom(x, z, w, h, null, P.pad);
    }
  } else if (arch === 'cathedral_spine') {
    // Symmetric axial processional nave + mirrored side transepts & chapels
    const horiz = R() < 0.5;
    const mid = Math.floor((horiz ? H : W) / 2);
    const spineCount = Math.max(3, Math.min(5, Math.floor((horiz ? W : H) / 11)));
    const span = (horiz ? W : H) - 6;
    for (let s = 0; s < spineCount; s++) {
      const isMid = s === Math.floor(spineCount / 2);
      const len = isMid ? ri(7, 10) : ri(5, 8);
      const wid = isMid ? ri(7, 10) : ri(5, 8);
      const pos = Math.round(3 + (s + 0.5) * (span / spineCount) - len / 2);
      const w = horiz ? len : wid, h = horiz ? wid : len;
      const x = horiz ? pos : mid - Math.floor(w / 2);
      const z = horiz ? mid - Math.floor(h / 2) : pos;
      tryPlaceRoom(x, z, w, h, isMid ? 'cross' : (R() < 0.5 ? 'oct' : 'cross'), 2);
    }
    // Mirrored side chapels flanking the nave
    const sidePairs = Math.max(2, Math.floor((P.rooms - rooms.length) / 2));
    for (let a = 0; a < sidePairs * 40 && rooms.length < P.rooms; a++) {
      const w = ri(P.roomMin, P.roomMax - 1), h = ri(P.roomMin, P.roomMax - 1);
      const along = ri(3, (horiz ? W - w : H - h) - 3);
      const off = ri(6, Math.max(7, Math.floor((horiz ? H : W) / 2) - (horiz ? h : w) - 2));
      const sh = pickShape(R, P.shapes, w, h);
      if (horiz) {
        tryPlaceRoom(along, mid - off - h, w, h, sh, 2);
        tryPlaceRoom(along, mid + off, w, h, sh, 2);
      } else {
        tryPlaceRoom(mid - off - w, along, w, h, sh, 2);
        tryPlaceRoom(mid + off, along, w, h, sh, 2);
      }
    }
  } else if (arch === 'grid_catacomb') {
    // Rigid corporate modular server grid aligned along straight orthogonal avenues
    const cellW = ri(6, 7), cellH = ri(6, 7), gap = 3;
    const stepX = cellW + gap, stepZ = cellH + gap;
    const cols = Math.max(3, Math.floor((W - 4) / stepX));
    const rows = Math.max(3, Math.floor((H - 4) / stepZ));
    const offX = Math.floor((W - (cols * stepX - gap)) / 2);
    const offZ = Math.floor((H - (rows * stepZ - gap)) / 2);
    const cells = [];
    for (let rz = 0; rz < rows; rz++) for (let cx = 0; cx < cols; cx++) cells.push([cx, rz]);
    // Shuffle cells so sparser depths keep an organic subset on the rigid grid
    for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
    const want = Math.max(6, Math.min(cells.length, Math.round(cells.length * 0.78)));
    for (let k = 0; k < cells.length && rooms.length < want; k++) {
      const [cx, rz] = cells[k];
      const x = offX + cx * stepX, z = offZ + rz * stepZ;
      const rw = R() < 0.25 ? cellW - 1 : cellW;
      const rh = R() < 0.25 ? cellH - 1 : cellH;
      tryPlaceRoom(x, z, rw, rh, 'rect', 2);
    }
  } else if (arch === 'industrial_halls') {
    // Fewer, massive elongated factory bays & L-shaped assembly halls
    const target = Math.max(5, Math.round(P.rooms * 0.62));
    for (let a = 0; a < target * 110 && rooms.length < target; a++) {
      const horiz = R() < 0.5;
      let w = ri(P.roomMin, P.roomMax), h = ri(P.roomMin, P.roomMax);
      if (R() < P.bigRoom) {
        if (horiz) w = Math.min(Math.floor(W * 0.42), Math.round(w * 1.65));
        else h = Math.min(Math.floor(H * 0.42), Math.round(h * 1.65));
      }
      const x = ri(2, W - w - 2), z = ri(2, H - h - 2);
      tryPlaceRoom(x, z, w, h, null, P.pad);
    }
  } else if (arch === 'refinery_grid') {
    // Heavy industrial switchyard chambers & long refinery pipe galleries with looping haulage corridors
    const target = Math.max(6, Math.round(P.rooms * 0.82));
    for (let a = 0; a < target * 115 && rooms.length < target; a++) {
      const horiz = R() < 0.5;
      let w = ri(P.roomMin, P.roomMax), h = ri(P.roomMin, P.roomMax);
      if (R() < P.bigRoom) {
        if (horiz) w = Math.min(Math.floor(W * 0.38), Math.round(w * 1.45));
        else h = Math.min(Math.floor(H * 0.38), Math.round(h * 1.45));
      }
      if (w > W - 5 || h > H - 5) continue;
      const x = ri(2, W - w - 2), z = ri(2, H - h - 2);
      tryPlaceRoom(x, z, w, h, null, P.pad);
    }
  } else if (arch === 'alley_warren') {
    // Cramped techno-slum back-alleys: irregular tight shanty pockets, elongated alley courts & L-shaped dens
    for (let a = 0; a < P.rooms * 120 && rooms.length < P.rooms; a++) {
      let w = ri(P.roomMin, P.roomMax), h = ri(P.roomMin, P.roomMax);
      if (R() < 0.35) {
        // Tight rectangular back-alley courtyard slit
        if (R() < 0.5) { w = Math.max(3, Math.min(4, w)); h = Math.min(9, h + 2); }
        else { h = Math.max(3, Math.min(4, h)); w = Math.min(9, w + 2); }
      } else if (R() < P.bigRoom) {
        w = Math.round(w * 1.35); h = Math.round(h * 1.3);
      }
      if (w > W - 5 || h > H - 5) continue;
      const x = ri(2, W - w - 2), z = ri(2, H - h - 2);
      tryPlaceRoom(x, z, w, h, null, 1);
    }
  } else {
    // Scattered, dense bazaar, or compact sewer-maze rooms
    for (let a = 0; a < P.rooms * 100 && rooms.length < P.rooms; a++) {
      let w = ri(P.roomMin, P.roomMax), h = ri(P.roomMin, P.roomMax);
      if (R() < P.bigRoom) { w = Math.round(w * 1.45); h = Math.round(h * 1.35); }
      if (w > W - 6 || h > H - 6) continue;
      const x = ri(2, W - w - 2), z = ri(2, H - h - 2);
      tryPlaceRoom(x, z, w, h, null, P.pad);
    }
  }
  // Fallback safety: if a structured archetype placed fewer than 5 rooms on a small map, top up cleanly
  for (let a = 0; a < 200 && rooms.length < 5; a++) {
    const w = ri(4, 6), h = ri(4, 6);
    tryPlaceRoom(ri(2, W - w - 2), ri(2, H - h - 2), w, h, 'rect', 1);
  }

  // ---- 2. connection graph: MST + a few loops
  const n = rooms.length;
  const pairs = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      pairs.push([Math.hypot(rooms[i].c[0] - rooms[j].c[0], rooms[i].c[1] - rooms[j].c[1]), i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const parent = rooms.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const edges = [];
  const adj = rooms.map(() => new Set());
  for (const [, i, j] of pairs) {
    const a = find(i), b = find(j);
    if (a === b) continue;
    parent[a] = b;
    edges.push([i, j]); adj[i].add(j); adj[j].add(i);
  }
  const hops = (s, t) => {
    const seen = new Map([[s, 0]]);
    const q = [s];
    while (q.length) {
      const u = q.shift();
      if (u === t) return seen.get(u);
      for (const v of adj[u]) if (!seen.has(v)) { seen.set(v, seen.get(u) + 1); q.push(v); }
    }
    return 1e9;
  };
  // loops: only between near neighbors that are far apart in the graph
  const near = rooms.map((r, i) => pairs.filter((p) => p[1] === i || p[2] === i).slice(0, 3));
  const maxExtra = Math.ceil(n * P.loops * 0.5);
  let extra = 0;
  const cand = [];
  near.forEach((l) => l.forEach((p) => cand.push(p)));
  cand.sort((a, b) => a[0] - b[0]);
  for (const [, i, j] of cand) {
    if (extra >= maxExtra) break;
    if (adj[i].has(j)) continue;
    if (hops(i, j) < 3 || R() > P.loops) continue;
    edges.push([i, j]); adj[i].add(j); adj[j].add(i); extra++;
  }

  // ---- 3. corridors (A* over tiles, state = tile x incoming direction)
  const adjOther = (x, z, a, b) => {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= W || zz >= H) continue;
        const r = rid[I(xx, zz)];
        if (r >= 0 && r !== a && r !== b) return true;
      }
    }
    return false;
  };
  const adjRoom = (x, z, r) => {
    for (const [dx, dz] of DIRS) {
      const xx = x + dx, zz = z + dz;
      if (xx >= 0 && zz >= 0 && xx < W && zz < H && rid[I(xx, zz)] === r) return true;
    }
    return false;
  };
  const turnCost = P.turn;
  function carve(a, b) {
    const A = rooms[a], B = rooms[b];
    const N = W * H * 5;
    const g = new Float32Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const heap = new Heap();
    const hEst = (x, z) => Math.max(0, B.x - x, x - (B.x + B.w - 1)) + Math.max(0, B.z - z, z - (B.z + B.h - 1));
    for (const [x, z] of A.tiles) {
      const s = I(x, z) * 5 + 4;
      g[s] = 0; heap.push(hEst(x, z), s);
    }
    let goal = -1;
    while (heap.size) {
      const s = heap.pop();
      const ti = (s / 5) | 0, dIn = s % 5;
      const x = ti % W, z = (ti / W) | 0;
      if (rid[ti] === b) { goal = s; break; }
      const gs = g[s];
      for (let d = 0; d < 4; d++) {
        const nx = x + DIRS[d][0], nz = z + DIRS[d][1];
        if (!inb(nx, nz)) continue;
        const ni = I(nx, nz);
        const r = rid[ni];
        let c;
        if (tile[ni] === ROOM) {
          if (r !== a && r !== b) continue;
          c = 1;
        } else if (tile[ni] === CORR) {
          c = 0.7 + (adjOther(nx, nz, a, b) ? 25 : 0);
        } else {
          c = 1 + (adjOther(nx, nz, a, b) ? 25 : 0) + (adjRoom(nx, nz, a) || adjRoom(nx, nz, b) ? 3 : 0);
        }
        if (dIn < 4 && d !== dIn && tile[ti] !== ROOM) c += turnCost;
        const ns = ni * 5 + d;
        const ng = gs + c;
        if (ng < g[ns]) { g[ns] = ng; prev[ns] = s; heap.push(ng + hEst(nx, nz), ns); }
      }
    }
    if (goal < 0) return false;
    const path = [];
    for (let s = goal; s >= 0; s = prev[s]) path.push((s / 5) | 0);
    for (const ti of path) {
      if (tile[ti] !== VOID) continue;
      tile[ti] = CORR;
      if (P.corridor > 1) {
        const x = ti % W, z = (ti / W) | 0;
        for (const [dx, dz] of [[1, 0], [0, 1], [1, 1]]) {
          const xx = x + dx, zz = z + dz;
          if (!inb(xx, zz) || tile[I(xx, zz)] !== VOID || adjOther(xx, zz, a, b)) continue;
          tile[I(xx, zz)] = CORR;
        }
      }
    }
    return true;
  }
  const failed = [];
  for (const [i, j] of edges) if (!carve(i, j)) failed.push([i, j]);

  // ---- 3b. Extra labyrinthine sewer-maze bypass tunnels (drains archetype)
  if (P.mazeLoops && P.mazeLoops > 0) {
    const corrTiles = [];
    for (let z = 2; z < H - 2; z++) for (let x = 2; x < W - 2; x++) if (tile[I(x, z)] === CORR) corrTiles.push([x, z]);
    const nearAnyRoom = (x, z) => {
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, zz = z + dz;
        if (xx >= 0 && zz >= 0 && xx < W && zz < H && tile[I(xx, zz)] === ROOM) return true;
      }
      return false;
    };
    const countFloorNb = (x, z) => {
      let c = 0;
      for (const [dx, dz] of DIRS) if (floor(x + dx, z + dz)) c++;
      return c;
    };
    let carvedLoops = 0;
    const wantLoops = P.mazeLoops;
    for (let attempt = 0; attempt < wantLoops * 14 && carvedLoops < wantLoops && corrTiles.length; attempt++) {
      const [sx, sz] = corrTiles[Math.floor(R() * corrTiles.length)];
      let x = sx, z = sz, dir = Math.floor(R() * 4);
      const trail = [];
      const trailSet = new Set([I(sx, sz)]);
      let joined = false;
      const maxLen = ri(10, 26);
      for (let step = 0; step < maxLen; step++) {
        if (step > 0 && R() < 0.38) dir = (dir + (R() < 0.5 ? 1 : 3)) & 3;
        let moved = false;
        for (let tryD = 0; tryD < 4; tryD++) {
          const d = (dir + tryD) & 3;
          const nx = x + DIRS[d][0], nz = z + DIRS[d][1];
          if (!inb(nx, nz) || trailSet.has(I(nx, nz))) continue;
          if (tile[I(nx, nz)] === CORR && step >= 5) {
            joined = true;
            moved = true;
            break;
          }
          if (tile[I(nx, nz)] === VOID && !nearAnyRoom(nx, nz) && countFloorNb(nx, nz) <= (step === 0 ? 1 : 0)) {
            x = nx; z = nz; dir = d;
            trail.push([x, z]);
            trailSet.add(I(x, z));
            moved = true;
            break;
          }
        }
        if (joined || !moved) break;
      }
      if (joined && trail.length >= 4) {
        for (const [tx, tz] of trail) { tile[I(tx, tz)] = CORR; corrTiles.push([tx, tz]); }
        carvedLoops++;
      }
    }
  }

  // ---- 4. prune corridor stubs that lead nowhere
  for (let changed = true; changed;) {
    changed = false;
    for (let z = 0; z < H; z++) {
      for (let x = 0; x < W; x++) {
        if (tile[I(x, z)] !== CORR) continue;
        let nb = 0, nearRoom = false;
        for (const [dx, dz] of DIRS) {
          if (floor(x + dx, z + dz)) nb++;
          if (x + dx >= 0 && z + dz >= 0 && x + dx < W && z + dz < H && tile[I(x + dx, z + dz)] === ROOM) nearRoom = true;
        }
        if (nb <= 1 && !nearRoom) { tile[I(x, z)] = VOID; changed = true; }
      }
    }
  }

  // ---- 5. reachability (drop anything the entrance could never reach)
  const bfs = (sx, sz, block) => {
    const dist = new Int32Array(W * H).fill(-1);
    const from = new Int32Array(W * H).fill(-1);
    const q = [I(sx, sz)];
    dist[q[0]] = 0;
    for (let h = 0; h < q.length; h++) {
      const ti = q[h], x = ti % W, z = (ti / W) | 0;
      for (const [dx, dz] of DIRS) {
        const xx = x + dx, zz = z + dz;
        if (!floor(xx, zz)) continue;
        const ni = I(xx, zz);
        if (dist[ni] >= 0 || (block && block[ni])) continue;
        dist[ni] = dist[ti] + 1; from[ni] = ti; q.push(ni);
      }
    }
    return { dist, from, order: q };
  };
  let dropped = 0;
  if (n) {
    const r0 = bfs(rooms[0].c[0], rooms[0].c[1]);
    for (let i = 0; i < W * H; i++) if (tile[i] !== VOID && r0.dist[i] < 0) { tile[i] = VOID; rid[i] = -1; dropped++; }
  }
  const live = rooms.filter((r) => tile[I(r.c[0], r.c[1])] === ROOM);
  for (const r of live) r.tiles = r.tiles.filter(([x, z]) => tile[I(x, z)] === ROOM);

  // ---- 6. doors (room tile edges that open onto corridor), grouped into spans
  const doorEdges = [];
  for (const r of live) {
    r.doors = [];
    for (const [x, z] of r.tiles) {
      DIRS.forEach(([dx, dz], d) => {
        const xx = x + dx, zz = z + dz;
        if (xx >= 0 && zz >= 0 && xx < W && zz < H && tile[I(xx, zz)] === CORR) doorEdges.push({ room: r.id, x, z, dir: d });
      });
    }
  }
  const doors = [];
  const key = (e) => e.room + ':' + e.dir + ':' + (e.dir < 2 ? e.x : e.z);
  const groups = new Map();
  for (const e of doorEdges) { const k = key(e); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  for (const list of groups.values()) {
    const along = (e) => (list[0].dir < 2 ? e.z : e.x);
    list.sort((a, b) => along(a) - along(b));
    let cur = null;
    for (const e of list) {
      if (cur && along(e) === along(cur.last) + 1) { cur.len++; cur.last = e; continue; }
      cur = { room: e.room, x: e.x, z: e.z, dir: e.dir, len: 1, last: e };
      doors.push(cur);
    }
  }
  for (const d of doors) { delete d.last; rooms[d.room].doors.push(d); }

  // corridor components link rooms
  const comp = new Int32Array(W * H).fill(-1);
  let nComp = 0;
  for (let i = 0; i < W * H; i++) {
    if (tile[i] !== CORR || comp[i] >= 0) continue;
    const q = [i]; comp[i] = nComp;
    for (let h = 0; h < q.length; h++) {
      const ti = q[h], x = ti % W, z = (ti / W) | 0;
      for (const [dx, dz] of DIRS) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= W || zz >= H) continue;
        const ni = I(xx, zz);
        if (tile[ni] === CORR && comp[ni] < 0) { comp[ni] = nComp; q.push(ni); }
      }
    }
    nComp++;
  }
  const compRooms = Array.from({ length: nComp }, () => new Set());
  for (const d of doors) {
    const [dx, dz] = DIRS[d.dir];
    compRooms[comp[I(d.x + dx, d.z + dz)]].add(d.room);
  }
  for (const r of live) r.links = new Set();
  for (const set of compRooms) for (const a of set) for (const b of set) if (a !== b) rooms[a].links.add(b);

  // ---- 7. entrance / exit: the two ends of the (approximate) diameter
  let entrance = null, exit = null, path = [];
  if (live.length >= 2) {
    const farRoom = (dist, skip) => {
      let best = null, bd = -1;
      for (const r of live) { const d = dist[I(r.c[0], r.c[1])]; if (r !== skip && d > bd) { bd = d; best = r; } }
      return best;
    };
    const a = farRoom(bfs(live[0].c[0], live[0].c[1]).dist);
    const b = farRoom(bfs(a.c[0], a.c[1]).dist, a);
    const [en, ex] = R() < 0.5 ? [a, b] : [b, a];
    // markers sit deep in the room, away from its doors
    const marker = (r) => {
      const inRoom = new Set(r.tiles.map(([x, z]) => I(x, z)));
      const dd = new Map();
      const q = [];
      for (const d of r.doors) {
        const [dx, dz] = d.dir < 2 ? [0, 1] : [1, 0];
        for (let k = 0; k < d.len; k++) { const ti = I(d.x + dx * k, d.z + dz * k); dd.set(ti, 0); q.push(ti); }
      }
      for (let h = 0; h < q.length; h++) {
        const ti = q[h], x = ti % W, z = (ti / W) | 0;
        for (const [dx, dz] of DIRS) {
          const ni = I(x + dx, z + dz);
          if (inRoom.has(ni) && !dd.has(ni)) { dd.set(ni, dd.get(ti) + 1); q.push(ni); }
        }
      }
      const interior = ([x, z]) => {
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!inRoom.has(I(x + dx, z + dz))) return false;
        return true;
      };
      let best = r.c, bd = -1;
      for (const t of r.tiles) {
        const d = (dd.get(I(t[0], t[1])) || 0) + (interior(t) ? 100 : 0);
        if (d > bd) { bd = d; best = t; }
      }
      return best;
    };
    entrance = { room: en.id, tile: marker(en) };
    exit = { room: ex.id, tile: marker(ex) };
  }

  // ---- 8. roles
  const hallArea = P.hallArea || 70;
  for (const r of live) {
    r.area = r.tiles.length;
    r.role = r.area >= hallArea ? 'hall' : r.links.size >= 3 ? 'hub' : 'room';
  }
  if (entrance) {
    const tr = bfs(entrance.tile[0], entrance.tile[1]);
    for (let ti = I(exit.tile[0], exit.tile[1]); ti >= 0; ti = tr.from[ti]) path.push([ti % W, (ti / W) | 0]);
    path.reverse();
    const onPath = new Set(path.map(([x, z]) => rid[I(x, z)]).filter((r) => r >= 0));
    for (const r of live) {
      r.onPath = onPath.has(r.id);
      if (r.links.size <= 1 && !r.onPath) r.role = 'vault';
    }
    rooms[entrance.room].role = 'entrance';
    rooms[exit.room].role = 'exit';
  }

  // ---- 9. prop slots that can never block anything
  const blocked = new Uint8Array(W * H);
  for (const r of live) {
    r.slots = [];
    const inRoom = new Set(r.tiles.map(([x, z]) => I(x, z)));
    const reserved = new Set();
    for (const d of r.doors) {
      const [ax, az] = d.dir < 2 ? [0, 1] : [1, 0];
      const [dx, dz] = DIRS[d.dir];
      for (let k = -1; k <= d.len; k++) {
        for (let depth = 0; depth < 2; depth++) {
          reserved.add(I(d.x + ax * k - dx * depth, d.z + az * k - dz * depth));
        }
      }
    }
    for (const m of [entrance, exit]) {
      if (!m || m.room !== r.id) continue;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) reserved.add(I(m.tile[0] + dx, m.tile[1] + dz));
    }
    const isVoid = (x, z) => !floor(x, z);
    const voidDist = (x, z) => {
      for (let k = 1; k <= 2; k++) {
        for (let dz = -k; dz <= k; dz++) for (let dx = -k; dx <= k; dx++) if (isVoid(x + dx, z + dz)) return k;
      }
      return 3;
    };
    const free = r.tiles.filter(([x, z]) => !reserved.has(I(x, z)));
    const startTile = r.doors.length ? I(r.doors[0].x, r.doors[0].z) : I(r.c[0], r.c[1]);
    const connected = () => {
      const seen = new Set([startTile]);
      const q = [startTile];
      for (let h = 0; h < q.length; h++) {
        const ti = q[h], x = ti % W, z = (ti / W) | 0;
        for (const [dx, dz] of DIRS) {
          const ni = I(x + dx, z + dz);
          if (inRoom.has(ni) && !blocked[ni] && !seen.has(ni)) { seen.add(ni); q.push(ni); }
        }
      }
      let open = 0;
      for (const ti of inRoom) if (!blocked[ti]) open++;
      return seen.size === open;
    };
    const tryAdd = (x, z, slot) => {
      const ti = I(x, z);
      if (reserved.has(ti) || blocked[ti]) return;
      blocked[ti] = 1;
      if (!connected()) { blocked[ti] = 0; return; }
      r.slots.push(slot);
    };
    // center pieces first (they matter more), then the walls
    const pattern = r.role === 'vault' || r.role === 'exit' || r.role === 'entrance' ? 'center' : P.center;
    const longX = r.w >= r.h;
    const center = free.filter(([x, z]) => voidDist(x, z) >= 2).filter(([x, z]) => {
      const lx = x - r.x, lz = z - r.z;
      if (pattern === 'rows') {
        const across = longX ? lz : lx, along = longX ? lx : lz;
        return across % 3 === 1 && along % 5 !== 2;
      }
      if (pattern === 'grid') return lx % 3 === 1 && lz % 3 === 1;
      if (pattern === 'center') return x === r.c[0] && z === r.c[1];
      return false;
    });
    for (const [x, z] of center) {
      if (pattern !== 'center' && R() > P.centerDensity) continue;
      tryAdd(x, z, { x, z, kind: 'center', dir: longX ? 2 : 0, along: longX ? 0 : 2 });
    }
    const walls = [];
    for (const [x, z] of free) {
      const dirs = [];
      DIRS.forEach(([dx, dz], d) => { if (isVoid(x + dx, z + dz)) dirs.push(d); });
      if (dirs.length) walls.push({ x, z, dir: dirs[Math.floor(R() * dirs.length)], corner: dirs.length > 1 });
    }
    for (const w of walls) {
      if (R() > P.wallDensity) continue;
      tryAdd(w.x, w.z, { x: w.x, z: w.z, kind: 'wall', dir: w.dir, corner: w.corner });
    }
  }

  // ---- 10. checks: everything walkable is reachable from the entrance
  let total = 0, reached = 0, exitReached = false, pathLen = 0;
  if (entrance) {
    const tr = bfs(entrance.tile[0], entrance.tile[1], blocked);
    for (let i = 0; i < W * H; i++) {
      if (tile[i] === VOID || blocked[i]) continue;
      total++;
      if (tr.dist[i] >= 0) reached++;
    }
    const ei = I(exit.tile[0], exit.tile[1]);
    exitReached = tr.dist[ei] >= 0;
    pathLen = tr.dist[ei];
  }
  const checks = {
    rooms: live.length,
    doors: doors.length,
    loops: extra,
    corridorsFailed: failed.length,
    dropped,
    walkable: total,
    reachable: total ? reached / total : 0,
    exitReachable: exitReached,
    pathTiles: pathLen,
    vaults: live.filter((r) => r.role === 'vault').length,
    roomsWithoutDoor: live.filter((r) => !r.doors.length).length,
  };

  return { W, H, tile, rid, rooms, live, doors, entrance, exit, path, blocked, checks };
}
