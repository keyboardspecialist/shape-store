// Turn a level layout into grammar scopes and run the level rules over them.
// Order matters for CSG: floors first, so the exit stairwell can carve them.

import { Shape, posSeed, SpatialContext } from '../grammar.js';
import { DIRS, VOID } from './layout.js';
import { LV } from './rules.js';
import { THEME_BY_ID } from './themes.js';

const FACE = ['right', 'left', 'back', 'front']; // DIRS index -> faceScope (+x, -x, +z, -z)
const YAW_DEG = [90, -90, 0, 180]; // slot rotation so local +z points along DIRS[d]
const MAX_BODIES = 80; // physics props per level (clutter stops here; slot props may add a few)

// view: 0..3 quarter turns of the camera (it looks along +x+z at view 0)
export function viewYaw(view) { return Math.PI / 4 + view * Math.PI / 2; }

export function buildLevel(L, level, grammar, opts) {
  opts = Object.assign({ view: 0, cutaway: true, showPath: false }, opts || {});
  const theme = THEME_BY_ID[level.theme];
  const next = level.nextTheme ? THEME_BY_ID[level.nextTheme] : null;
  const { T, BASE, WALL, THICK } = LV;
  const W = L.W, H = L.H;
  const ctx = new SpatialContext(6);
  const em = { grammar, prims: [], lights: [], anchors: [], sockets: [], ctx, bodies: [], maxBodies: 140, freeTiles: [], lotId: 0, maxPrims: 80000, truncated: false };
  grammar.warnings = [];
  const yaw = viewYaw(opts.view);
  const f = [Math.sin(yaw), Math.cos(yaw)];
  // a wall faces the camera (and would hide the room) if its outward normal points back at it
  const near = (d) => opts.cutaway && DIRS[d][0] * f[0] + DIRS[d][1] * f[1] < 0;
  const base = { theme: theme.look, themeId: theme.id, props: theme.props, level, nextLook: next ? next.look : null };
  const scope = (o, size, extra, salt) => {
    const s = new Shape(em, o, 0, size, Object.assign({}, base, extra || {}), 0, 0);
    s.seed = posSeed(s.center(), 0, salt);
    return s;
  };
  const run = (sym, s) => grammar.invoke(sym, s);
  const isFloor = (x, z) => x >= 0 && z >= 0 && x < W && z < H && L.tile[z * W + x] !== VOID;
  const zoneKey = (x, z) => L.rid[z * W + x]; // room id, or -1 for corridor
  const roomOf = (k) => (k >= 0 ? L.rooms[k] : null);

  run('Level', scope([0, 0, 0], [W * T, BASE, H * T], {}, 1));

  // ---- floors: greedy rectangles per zone
  const used = new Uint8Array(W * H);
  for (let z = 0; z < H; z++) {
    for (let x = 0; x < W; x++) {
      if (!isFloor(x, z) || used[z * W + x]) continue;
      const k = zoneKey(x, z);
      let w = 1;
      while (x + w < W && isFloor(x + w, z) && !used[z * W + x + w] && zoneKey(x + w, z) === k) w++;
      let h = 1;
      grow: for (; z + h < H; h++) {
        for (let i = 0; i < w; i++) if (!isFloor(x + i, z + h) || used[(z + h) * W + x + i] || zoneKey(x + i, z + h) !== k) break grow;
      }
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) used[(z + j) * W + x + i] = 1;
      run('Floor', scope([x * T, 0, z * T], [w * T, BASE, h * T], { zone: k >= 0 ? 'room' : 'corridor', room: roomOf(k) }, 11));
    }
  }

  // ---- walls: runs of floor tiles facing the void, split by zone
  for (let d = 0; d < 4; d++) {
    const [dx, dz] = DIRS[d];
    const alongZ = d < 2;
    const outer = alongZ ? W : H, inner = alongZ ? H : W;
    for (let a = 0; a < outer; a++) {
      let b = 0;
      while (b < inner) {
        const x = alongZ ? a : b, z = alongZ ? b : a;
        if (!isFloor(x, z) || isFloor(x + dx, z + dz)) { b++; continue; }
        const k = zoneKey(x, z);
        let len = 1;
        for (;;) {
          const xx = alongZ ? a : b + len, zz = alongZ ? b + len : a;
          if (b + len >= inner || !isFloor(xx, zz) || isFloor(xx + dx, zz + dz) || zoneKey(xx, zz) !== k) break;
          len++;
        }
        const o = [x * T, BASE, z * T];
        const size = alongZ ? [T, WALL, len * T] : [len * T, WALL, T];
        const strip = scope(o, size, { zone: k >= 0 ? 'room' : 'corridor', room: roomOf(k), cut: near(d), dir: d }, 21);
        const face = strip.faceScope(FACE[d]);
        face.seed = posSeed(face.center(), face.yaw, 23);
        face._ctr = 0;
        run('Wall', face);
        b += len;
      }
    }
  }
  // convex outer corners get a pillar so the wall line is closed
  for (let z = 0; z < H; z++) {
    for (let x = 0; x < W; x++) {
      if (!isFloor(x, z)) continue;
      for (const dxi of [0, 1]) {
        for (const dzi of [2, 3]) {
          const [dx] = DIRS[dxi], [, dz] = DIRS[dzi];
          if (isFloor(x + dx, z) || isFloor(x, z + dz)) continue;
          const px = (dx > 0 ? x + 1 : x) * T + (dx > 0 ? 0 : -THICK);
          const pz = (dz > 0 ? z + 1 : z) * T + (dz > 0 ? 0 : -THICK);
          const k = zoneKey(x, z);
          run('Pillar', scope([px, BASE, pz], [THICK, WALL, THICK], { zone: k >= 0 ? 'room' : 'corridor', room: roomOf(k), cut: near(dxi) || near(dzi) }, 31));
        }
      }
    }
  }

  // ---- doors
  for (const dr of L.doors) {
    const alongZ = dr.dir < 2;
    const size = alongZ ? [T, WALL, dr.len * T] : [dr.len * T, WALL, T];
    const r = L.rooms[dr.room];
    const strip = scope([dr.x * T, BASE, dr.z * T], size, { room: r, role: r.role, cut: near(dr.dir), dir: dr.dir }, 41);
    const face = strip.faceScope(FACE[dr.dir]);
    face.seed = posSeed(face.center(), face.yaw, 43);
    face._ctr = 0;
    face.at(-0.2, 0, -1.6, face.w + 0.4, WALL, 3.2).reserve('doorway');
    run('Door', face);
  }

  // ---- clutter (before the slots, so it gets its share of the body budget): breakable physics objects along room walls. The layout picks the
  // tiles (never by a door, a prop slot, or the lifts); the Clutter rules pick what.
  const density = theme.clutter === undefined ? 0.6 : theme.clutter; // clutter tiles per sqrt(room tiles)
  const nearMarker = (x, z) => [L.entrance, L.exit].some((m) => m && Math.abs(m.tile[0] - x) <= 2 && Math.abs(m.tile[1] - z) <= 2);
  const doorTiles = new Set();
  for (const dr of L.doors) {
    const [ax, az] = dr.dir < 2 ? [0, 1] : [1, 0];
    const [dx, dz] = DIRS[dr.dir];
    for (let k = -1; k <= dr.len; k++) for (let dd = -1; dd <= 1; dd++) doorTiles.add((dr.z + az * k - dz * dd) * W + dr.x + ax * k - dx * dd);
  }
  for (const r of L.live) {
    if (r.role === 'entrance') continue;
    let budget = Math.round(Math.sqrt(r.tiles.length) * density * (r.role === 'hall' ? 1.3 : 1));
    const cand = [];
    for (const [x, z] of r.tiles) {
      const i = z * W + x;
      if (L.blocked[i] || doorTiles.has(i) || nearMarker(x, z)) continue;
      const dirs = [];
      DIRS.forEach(([dx, dz], d) => { if (!isFloor(x + dx, z + dz)) dirs.push(d); });
      if (dirs.length) cand.push([x, z, dirs[0]]);
    }
    // deterministic shuffle by position
    cand.sort((a, b) => posSeed([a[0], 0, a[1]], 0, 91) - posSeed([b[0], 0, b[1]], 0, 91));
    for (const [x, z, d] of cand) {
      if (budget-- <= 0 || em.bodies.length >= MAX_BODIES) break;
      const t = scope([x * T, BASE, z * T], [T, WALL, T], { room: r, role: r.role, cut: near(d) }, 93);
      const s = t.rotate(YAW_DEG[d]);
      s.seed = posSeed(s.center(), 0, 95);
      s._ctr = 0;
      run('Clutter', s);
    }
  }

  // ---- rooms and their prop slots
  for (const r of L.live) {
    const slots = r.slots.map((sl) => {
      const t = scope([sl.x * T, BASE, sl.z * T], [T, WALL, T], { slot: sl.kind, room: r, role: r.role, cut: sl.kind === 'wall' && near(sl.dir) }, 51);
      const s = t.rotate(YAW_DEG[sl.dir]);
      s.seed = posSeed(s.center(), 0, 53 + r.id);
      s._ctr = 0;
      return s;
    });
    run('Room', scope([r.x * T, BASE, r.z * T], [r.w * T, WALL, r.h * T], { room: r, role: r.role, slots }, 61));
  }

  // ---- entrance and exit (3x3 tiles around their markers)
  const markerScope = (m, salt) => scope([(m.tile[0] - 1) * T, BASE, (m.tile[1] - 1) * T], [3 * T, WALL, 3 * T], { room: L.rooms[m.room] }, salt);
  if (L.entrance) run('Entrance', markerScope(L.entrance, 71));
  if (L.exit) run('Exit', markerScope(L.exit, 73));

  if (opts.showPath && L.exit) {
    const ex = L.exit.tile;
    L.path.forEach(([x, z], i) => {
      if (i % 2 || (Math.abs(x - ex[0]) <= 1 && Math.abs(z - ex[1]) <= 1)) return;
      run('PathMark', scope([x * T, BASE, z * T], [T, 0, T], {}, 81));
    });
  }
  return { prims: em.prims, lights: em.lights, bodies: em.bodies, freeTiles: em.freeTiles, warnings: grammar.warnings.slice(), truncated: em.truncated };
}
