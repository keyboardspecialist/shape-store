// Brush tools operating on the PaintLayer. Each tool turns a raycast hit into
// voxel / face / bridge edits (dab) and a preview box for the cursor.
import { DIRS, dirIndex } from './paint.js';

export const TOOLS = [
  { id: 'raise', key: '3', label: 'raise', hint: 'click/drag: add a floor to every column under the brush · shift: remove top floor' },
  { id: 'mass', key: '4', label: 'mass', hint: 'paint columns to the target height · shift: clear columns' },
  { id: 'add', key: '5', label: 'add', hint: 'add cells onto the face you click (drag paints on that plane): cantilevers, wings · shift: erase' },
  { id: 'erase', key: '6', label: 'erase', hint: 'carve cells away (arches, gaps, overhangs)' },
  { id: 'style', key: '7', label: 'style', hint: 'repaint style of existing cells' },
  { id: 'hue', key: '', label: 'hue', hint: 'repaint neon hue / palette of existing cells' },
  { id: 'detail', key: '', label: 'detail', hint: 'repaint detail level (0 plain · 1 normal · 2 busy)' },
  { id: 'sign', key: '8', label: 'sign', hint: 'paint signage on a wall; the grammar fits one sign to each painted region · shift: remove' },
  { id: 'roof', key: '9', label: 'roof', hint: 'paint roof features onto roofs · shift: remove' },
  { id: 'bridge', key: '0', label: 'bridge', hint: 'click a wall facing another building to span a skybridge · shift: remove' },
];
export const BRUSH_TOOLS = TOOLS.map((t) => t.id);

export const COLOR = { add: 0, erase: 1, paint: 2 };

function footprint(r, round) {
  const out = [];
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      if (round && dx * dx + dz * dz > r * r + r) continue;
      out.push([dx, dz]);
    }
  }
  return out;
}
function sphere(r, round) {
  const out = [];
  for (let dy = -r; dy <= r; dy++) {
    for (const [dx, dz] of footprint(r, false)) {
      if (round && dx * dx + dy * dy + dz * dz > r * r + r) continue;
      out.push([dx, dy, dz]);
    }
  }
  return out;
}
// in-plane offsets for a face with normal n (two tangent axes)
function planeOffsets(n, r, round) {
  const a = n[1] !== 0 ? [0, 2] : n[0] !== 0 ? [2, 1] : [0, 1];
  return footprint(r, round).map(([u, v]) => { const o = [0, 0, 0]; o[a[0]] = u; o[a[1]] = v; return o; });
}

// lowest floor a column brush builds from: on top of a non-painted surface
// (e.g. a generated building's roof) start just above it, otherwise at ground
function baseOf(hit, sideToo) {
  if (hit.ground) return 0;
  if (hit.n[1] > 0) return hit.surface ? hit.cell[1] + 1 : 0;
  // pointing at a wall: start at the floor under the cursor (grow a wing out of it)
  return sideToo && hit.n[1] === 0 ? Math.max(0, hit.cell[1]) : 0;
}
// column a hit refers to: the hit cell's column for tops, the outward neighbor for walls, ground cell for ground
function columnOf(hit) {
  if (hit.ground) return [hit.cell[0], hit.cell[2]];
  if (hit.n[1] !== 0) return [hit.cell[0], hit.cell[2]];
  return [hit.cell[0] + hit.n[0], hit.cell[2] + hit.n[2]];
}

export function voxValue(b) { return { s: b.style, h: b.hue, d: b.detail }; }

// target cells for a dab, plus how to apply them
export function plan(layer, tool, hit, b, erase) {
  const r = b.radius, round = b.round;
  const ops = []; // [kind, x, y, z, extra]
  const V = voxValue(b);
  const [hx, hy, hz] = hit.cell;
  switch (tool) {
    case 'raise': {
      const [cx, cz] = columnOf(hit);
      const base = baseOf(hit, true);
      for (const [dx, dz] of footprint(r, round)) {
        const x = cx + dx, z = cz + dz, top = Math.max(layer.topOf(x, z), base);
        if (erase) { if (layer.topOf(x, z) > 0) ops.push(['v', x, layer.topOf(x, z) - 1, z, null]); }
        else if (top < b.maxFloors) ops.push(['v', x, top, z, V]);
      }
      break;
    }
    case 'mass': {
      const [cx, cz] = columnOf(hit);
      const base = baseOf(hit);
      for (const [dx, dz] of footprint(r, round)) {
        const x = cx + dx, z = cz + dz, top = layer.topOf(x, z);
        const H = erase ? 0 : base + b.floors;
        for (let y = erase ? 0 : base; y < Math.max(top, H); y++) {
          if (y >= H) ops.push(['v', x, y, z, null]);
          else if (!layer.has(x, y, z)) ops.push(['v', x, y, z, V]);
        }
      }
      break;
    }
    case 'add': {
      if (erase) {
        if (hit.ground) break;
        for (const [ox, oy, oz] of planeOffsets(hit.n, r, round)) ops.push(['v', hx + ox, hy + oy, hz + oz, null]);
        break;
      }
      const base = hit.target || [hx + hit.n[0], hy + hit.n[1], hz + hit.n[2]];
      for (const [ox, oy, oz] of planeOffsets(hit.n, r, round)) {
        const x = base[0] + ox, y = base[1] + oy, z = base[2] + oz;
        if (y >= 0 && !layer.has(x, y, z)) ops.push(['v', x, y, z, V]);
      }
      break;
    }
    case 'erase': case 'style': case 'hue': case 'detail': {
      if (hit.ground) break;
      for (const [dx, dy, dz] of sphere(r, round)) {
        const x = hx + dx, y = hy + dy, z = hz + dz;
        const v = layer.get(x, y, z);
        if (!v) continue;
        if (tool === 'erase') ops.push(['v', x, y, z, null]);
        else if (tool === 'style') ops.push(['v', x, y, z, { s: b.style, h: v.h, d: v.d }]);
        else if (tool === 'hue') ops.push(['v', x, y, z, { s: v.s, h: b.hue, d: v.d }]);
        else ops.push(['v', x, y, z, { s: v.s, h: v.h, d: b.detail }]);
      }
      break;
    }
    case 'sign': {
      if (hit.ground || hit.n[1] !== 0) break;
      const d = dirIndex(hit.n);
      for (const [ox, oy, oz] of planeOffsets(hit.n, r, round)) {
        const x = hx + ox, y = hy + oy, z = hz + oz;
        if (!layer.has(x, y, z) || layer.has(x + hit.n[0], y, z + hit.n[2])) continue;
        ops.push(['f', x, y, z, d, erase ? null : { sign: b.sign, h: b.hue }]);
      }
      break;
    }
    case 'roof': {
      if (hit.ground || hit.n[1] !== 1) break;
      for (const [dx, dz] of footprint(r, round)) {
        const x = hx + dx, z = hz + dz;
        if (!layer.has(x, hy, z) || layer.has(x, hy + 1, z)) continue;
        ops.push(['f', x, hy, z, 4, erase ? null : { roof: b.roof, h: b.hue }]);
      }
      break;
    }
    case 'bridge': {
      if (hit.ground || hit.n[1] !== 0) break;
      const d = dirIndex(hit.n);
      if (erase) {
        ops.push(['b-', hx, hy, hz, d]);
        break;
      }
      for (let k = 1; k <= 24; k++) {
        if (layer.has(hx + hit.n[0] * k, hy, hz + hit.n[2] * k)) {
          if (k >= 2) ops.push(['b+', hx, hy, hz, { x: hx, y: hy, z: hz, dir: d, len: k - 1, w: b.bridgeW, s: b.style, h: b.hue }]);
          break;
        }
      }
      break;
    }
    default: break;
  }
  return ops;
}

export function apply(layer, ops) {
  let changed = false;
  for (const op of ops) {
    if (op[0] === 'v') changed = layer.setVox(op[1], op[2], op[3], op[4]) || changed;
    else if (op[0] === 'f') changed = layer.setFace(op[1], op[2], op[3], op[4], op[5]) || changed;
    else if (op[0] === 'b+') {
      const nb = op[4];
      const rest = layer.bridges.filter((b) => !(b.x === nb.x && b.y === nb.y && b.z === nb.z && b.dir === nb.dir));
      layer.setBridges(rest.concat([nb]));
      changed = true;
    } else if (op[0] === 'b-') {
      const [, x, y, z] = op;
      const rest = layer.bridges.filter((b) => {
        const [nx, , nz] = DIRS[b.dir];
        for (let k = 0; k <= b.len + 1; k++) if (b.x + nx * k === x && b.y === y && b.z + nz * k === z) return false;
        return true;
      });
      if (rest.length !== layer.bridges.length) { layer.setBridges(rest); changed = true; }
    }
  }
  return changed;
}

// World-space AABB preview of what a dab would touch: {min, max, color}
export function preview(layer, tool, hit, b, erase, C, F) {
  const ops = plan(layer, tool, hit, b, erase);
  const color = erase || tool === 'erase' ? COLOR.erase
    : (tool === 'style' || tool === 'hue' || tool === 'detail' || tool === 'sign' || tool === 'roof') ? COLOR.paint : COLOR.add;
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  const grow = (x0, y0, z0, x1, y1, z1) => {
    mn[0] = Math.min(mn[0], x0); mn[1] = Math.min(mn[1], y0); mn[2] = Math.min(mn[2], z0);
    mx[0] = Math.max(mx[0], x1); mx[1] = Math.max(mx[1], y1); mx[2] = Math.max(mx[2], z1);
  };
  for (const op of ops) {
    if (op[0] === 'v') {
      const [, x, y, z] = op;
      grow(x * C, y * F, z * C, (x + 1) * C, (y + 1) * F, (z + 1) * C);
    } else if (op[0] === 'f') {
      const [, x, y, z, d] = op;
      const n = DIRS[d];
      const lo = [x * C, y * F, z * C], hi = [(x + 1) * C, (y + 1) * F, (z + 1) * C];
      for (let a = 0; a < 3; a++) {
        if (n[a] > 0) { lo[a] = hi[a]; hi[a] += 0.25; }
        if (n[a] < 0) { hi[a] = lo[a]; lo[a] -= 0.25; }
      }
      grow(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]);
    } else if (op[0] === 'b+') {
      const br = op[4], n = DIRS[br.dir];
      const x0 = br.x + n[0], z0 = br.z + n[2];
      const x1 = br.x + n[0] * br.len, z1 = br.z + n[2] * br.len;
      grow(Math.min(x0, x1) * C, br.y * F, Math.min(z0, z1) * C, (Math.max(x0, x1) + 1) * C, (br.y + 1) * F, (Math.max(z0, z1) + 1) * C);
    } else if (op[0] === 'b-') {
      const [, x, y, z] = op;
      grow(x * C, y * F, z * C, (x + 1) * C, (y + 1) * F, (z + 1) * C);
    }
  }
  if (mn[0] > mx[0]) {
    // nothing would change: show the hovered cell faintly
    const [x, y, z] = hit.ground ? [hit.cell[0], 0, hit.cell[2]] : hit.cell;
    return { min: [x * C, Math.max(0, y) * F, z * C], max: [(x + 1) * C, (Math.max(0, y) + (hit.ground ? 0.05 : 1)) * F, (z + 1) * C], color: 3 };
  }
  return { min: mn, max: mx, color };
}

// For plane-locked strokes (add tool): intersect the ray with the stroke plane
export function planeHit(ray, plane, C, F) {
  const { axis, coord, n } = plane; // coord: world coordinate of the plane
  const d = ray.rd[axis];
  if (Math.abs(d) < 1e-6) return null;
  const t = (coord - ray.ro[axis]) / d;
  if (t <= 0) return null;
  const p = [0, 1, 2].map((i) => ray.ro[i] + ray.rd[i] * t);
  const cell = [Math.floor(p[0] / C), Math.floor(p[1] / F), Math.floor(p[2] / C)];
  // the cell just behind the plane (the supporting face)
  cell[axis] = plane.cell;
  return { cell, n, t, ground: false, target: [cell[0] + n[0], cell[1] + n[1], cell[2] + n[2]] };
}
