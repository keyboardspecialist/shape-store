// Declarative Visual + Code Shape Grammar Component Engine & Runtime Loader.
// Shared between SHAPE//GRAMMAR Studio (grammar-studio.html), City Builder (src/main.js),
// and SHAPE//DESCENT (src/levels/main.js).
//
// A component JSON has:
// {
//   id: 'cyber_pagoda',
//   name: 'Cyber Pagoda',
//   ruleName: 'CyberPagoda',
//   domain: 'city' | 'level_prop' | 'level_arch' | 'subrule',
//   mode: 'visual' | 'code',
//   enabled: true,
//   themes: ['market', 'slums'],   // for level_prop / level_arch
//   slotKind: 'wall' | 'center' | 'hall' | 'vault',
//   preview: { w: 18, h: 48, d: 18, seed: 42, themeId: 'market' },
//   root: { id: 'root', type: 'group', name: 'Root', children: [...] },
//   code: "G.rule('CyberPagoda', (s) => { ... });"
// }

import { S, Shape, PRIM, MATERIALS, METAL_PATTERNS, FLOOR_PATTERNS, WINDOW_SHAPES, hash32, hashMix, strHash, parseColor } from './grammar.js';
import { fetchIndex, cachedFetchJson } from './asset_cache.js';

export const NODE_TYPES = [
  // Terminals
  { type: 'box',       cat: 'prim',  label: 'Box',        desc: 'Solid box SDF primitive' },
  { type: 'cyl',       cat: 'prim',  label: 'Cylinder',   desc: 'Cylinder along X, Y, or Z' },
  { type: 'sphere',    cat: 'prim',  label: 'Sphere',     desc: 'Ellipsoid / sphere primitive' },
  { type: 'prism',     cat: 'prim',  label: 'Prism',      desc: 'Gable / triangular prism' },
  { type: 'neon',      cat: 'prim',  label: 'Neon Bar',   desc: 'Emissive neon bar + optional light' },
  { type: 'carve',     cat: 'prim',  label: 'Carve Cut',  desc: 'CSG subtraction cutter (box/cyl)' },
  { type: 'seg',       cat: 'prim',  label: 'Cable/Pipe', desc: '3D capsule segment A → B' },
  { type: 'light',     cat: 'prim',  label: 'Point Light',desc: 'Local point light source' },
  // Scope / CGA Containers
  { type: 'group',     cat: 'cga',   label: 'CSG Group',  desc: 'Scoped CSG & transform container' },
  { type: 'transform', cat: 'cga',   label: 'Transform',  desc: 'Translate, shrink, rotate, extrude, or top' },
  { type: 'split',     cat: 'cga',   label: 'Split Axis', desc: 'CGA abs / rel / rep split along X, Y, or Z' },
  { type: 'repeat',    cat: 'cga',   label: 'Repeat',     desc: 'Tile children along X, Y, or Z by step' },
  { type: 'comp',      cat: 'cga',   label: 'Face Comp',  desc: 'Decompose into sides / front / top faces' },
  { type: 'chance',    cat: 'cga',   label: 'Chance',     desc: 'Probabilistic branch (0..1)' },
  // Spatial Context & Composition
  { type: 'ifClear',   cat: 'ctx',   label: 'If Clear',   desc: 'Emit only if clearance query passes' },
  { type: 'reserve',   cat: 'ctx',   label: 'Reserve',    desc: 'Reserve clearance volume (e.g. doorway)' },
  { type: 'socket',      cat: 'ctx',   label: '◈ Socket',      desc: 'Export typed 3D port (pipe_port, power_line, cable_port...)' },
  { type: 'socketBridge',cat: 'ctx',   label: '⛓ Socket Link', desc: 'Connect matching sockets with pipes, HV lines, or cables' },
  { type: 'ruleRef',     cat: 'ctx',   label: 'Rule Call',     desc: 'Invoke any built-in or custom rule (optionally on sockets)' },
];

export const CONTAINER_TYPES = new Set(['group', 'transform', 'repeat', 'comp', 'chance', 'ifClear']);

export const MATERIAL_LIST = Object.keys(MATERIALS);
export const PATTERN_LIST = [''].concat(Object.keys(METAL_PATTERNS));
export const FLOOR_PATTERN_LIST = [''].concat(Object.keys(FLOOR_PATTERNS));
export const WINDOW_LIST = [''].concat(Object.keys(WINDOW_SHAPES));

export function createDefaultNode(type, uid) {
  const id = uid || ('n_' + Math.random().toString(36).slice(2, 8));
  switch (type) {
    case 'box':
      return { id, type: 'box', name: 'Box', mat: 'metal', color: '#3c4350', pattern: 'panels', floorPattern: '', windows: '', win: 1.7, emit: 0, round: 0, blendK: 0, rel: true, offset: [0, 0, 0], size: [1, 1, 1] };
    case 'cyl':
      return { id, type: 'cyl', name: 'Cylinder', axis: 'y', mat: 'metal', color: '#4c5460', pattern: 'ribbed', emit: 0, round: 0, blendK: 0, rel: true, offset: [0, 0, 0], size: [1, 1, 1] };
    case 'sphere':
      return { id, type: 'sphere', name: 'Sphere', mat: 'neon', color: '#05d9e8', emit: 3.0, blendK: 0, rel: false, offset: [0.5, 0.5, 0.5], size: [0.6, 0.6, 0.6] };
    case 'prism':
      return { id, type: 'prism', name: 'Prism Roof', mat: 'metal', color: '#2b3240', pattern: 'ribbed', emit: 0, blendK: 0, rel: true, offset: [0, 0, 0], size: [1, 1, 1] };
    case 'neon':
      return { id, type: 'neon', name: 'Neon Trim', color: 'neonA', emit: 3.4, light: 0, lightIntensity: 0.9, rel: true, offset: [0, 0.92, 0], size: [1, 0.08, 1] };
    case 'carve':
      return { id, type: 'carve', name: 'Carve Opening', shape: 'box', rel: true, offset: [0.2, 0, -0.2], size: [0.6, 0.7, 1.4] };
    case 'seg':
      return { id, type: 'seg', name: 'Pipe / Cable', a: [0.2, 0.2, 0.2], b: [0.8, 0.9, 0.8], rel: true, r: 0.08, mat: 'metal', color: '#4e5550', pattern: 'rust', blendK: 0 };
    case 'light':
      return { id, type: 'light', name: 'Point Light', color: 'neonA', radius: 10, intensity: 1.1, rel: true, at: [0.5, 0.7, 0.5] };
    case 'group':
      return { id, type: 'group', name: 'CSG Group', blendK: 0, children: [] };
    case 'transform':
      return { id, type: 'transform', name: 'Transform Scope', anchorTop: false, translate: [0, 0, 0], shrink: [0, 0], rotateDeg: 0, extrude: 0, deep: 0, rel: false, children: [] };
    case 'split':
      return {
        id, type: 'split', name: 'Split Y', axis: 'y',
        parts: [
          { id: id + '_p0', kind: 'abs', size: 4.5, label: 'Base', children: [] },
          { id: id + '_p1', kind: 'rel', size: 1, label: 'Body', children: [] },
        ],
      };
    case 'repeat':
      return { id, type: 'repeat', name: 'Repeat X', axis: 'x', step: 4.0, children: [] };
    case 'comp':
      return { id, type: 'comp', name: 'Comp Sides', face: 'sides', children: [] };
    case 'chance':
      return { id, type: 'chance', name: 'Chance 70%', prob: 0.7, children: [] };
    case 'ifClear':
      return { id, type: 'ifClear', name: 'If Alley Clear', dist: 2.0, tag: 'building', children: [] };
    case 'reserve':
      return { id, type: 'reserve', name: 'Reserve Doorway', tag: 'doorway', margin: 0.2, rel: true, offset: [0.2, 0, 0.05], size: [0.6, 0.8, 0.5] };
    case 'socket':
      return { id, type: 'socket', name: 'Socket Port', socketName: 'pipe_port', tags: 'pipe_port', rel: true, at: [0.5, 0.85, 0.5], yawDeg: 0 };
    case 'socketBridge':
      return { id, type: 'socketBridge', name: 'Socket Pipe/Wire Link', tag: 'pipe_port', style: 'pipe', radius: 0.22, sag: 0.0, maxDist: 28, color: '#5c524a', pattern: 'rust', blendK: 0.08 };
    case 'ruleRef':
      return { id, type: 'ruleRef', name: 'Call Rule', target: 'Crown', blendK: 0, attachSocket: '', attachSize: [3, 3, 3] };
    default:
      return { id, type: 'box', name: 'Box', mat: 'concrete', color: '#383a44', rel: true, offset: [0, 0, 0], size: [1, 1, 1] };
  }
}

function resolveColor(c, s) {
  if (!c) return '#3a3c44';
  if (c === 'neonA') return (s.attr && s.attr.neonA) || (s.attr && s.attr.theme && s.attr.theme.neon && s.attr.theme.neon[0]) || '#ff2a6d';
  if (c === 'neonB') return (s.attr && s.attr.neonB) || (s.attr && s.attr.theme && s.attr.theme.neon && s.attr.theme.neon[1]) || '#05d9e8';
  if (c === 'wall') return (s.attr && s.attr.wall) || (s.attr && s.attr.theme && s.attr.theme.wallColor && s.attr.theme.wallColor[0]) || '#2c2e38';
  if (c === 'metal') return (s.attr && s.attr.metal) || (s.attr && s.attr.theme && s.attr.theme.trim) || '#4a4d56';
  return c;
}

function scopedSubBox(s, node) {
  const off = node.offset || [0, 0, 0];
  const sz = node.size || [1, 1, 1];
  if (node.rel) {
    const sw = Math.max(s.w, 0.05), sh = Math.max(s.h, 0.05), sd = Math.max(s.d, 0.05);
    return s.at(off[0] * sw, off[1] * sh, off[2] * sd, sz[0] * sw, sz[1] * sh, sz[2] * sd);
  }
  return s.at(off[0], off[1], off[2], sz[0], sz[1], sz[2]);
}

function resolvePt(s, pt, rel) {
  const p = pt || [0.5, 0.5, 0.5];
  if (!rel) return p;
  return [p[0] * s.w, p[1] * s.h, p[2] * s.d];
}

function traceNode(s, node) {
  if (s.em && s.em._trace && node && node.id) {
    if (s.em._traceSelected === node.id) {
      s.em._traceBoxes.push(s.aabb(0.02));
    }
  }
}

export function evalVisualNode(s, node, depth = 0) {
  if (!node || node.disabled || depth > 32) return;
  if (s.em && s.em.prims.length >= s.em.maxPrims) return;
  const t = node.type;

  if (t === 'box' || t === 'cyl' || t === 'sphere' || t === 'prism' || t === 'neon' || t === 'carve') {
    const sub = scopedSubBox(s, node);
    traceNode(sub, node);
    if (t === 'carve') {
      sub.carve({ shape: node.shape || 'box' });
      return;
    }
    const col = resolveColor(node.color, s);
    if (t === 'neon') {
      const o = { emit: node.emit !== undefined ? Number(node.emit) : 3.2 };
      if (node.light > 0) { o.light = Number(node.light); o.lightIntensity = Number(node.lightIntensity || 0.9); }
      sub.neon(col, o);
      return;
    }
    const o = { color: col };
    if (node.pattern) o.pattern = node.pattern;
    if (node.floorPattern) o.floorPattern = node.floorPattern;
    if (node.wet !== undefined && node.mat === 'floor') o.wet = Number(node.wet);
    if (node.windows) o.windows = node.windows;
    if (node.win) o.win = Number(node.win);
    if (node.emit) o.emit = Number(node.emit);
    if (node.round) o.round = Number(node.round);
    if (node.blendK > 0) o.k = Number(node.blendK);
    if (t === 'cyl') { o.axis = node.axis || 'y'; sub.cyl(node.mat || 'metal', o); }
    else if (t === 'sphere') sub.sphere(node.mat || 'neon', o);
    else if (t === 'prism') sub.prism(node.mat || 'metal', o);
    else sub.box(node.mat || 'concrete', o);
    return;
  }

  if (t === 'seg') {
    traceNode(s, node);
    const a = resolvePt(s, node.a, node.rel);
    const b = resolvePt(s, node.b, node.rel);
    const o = { color: resolveColor(node.color, s) };
    if (node.pattern) o.pattern = node.pattern;
    if (node.emit) o.emit = Number(node.emit);
    if (node.blendK > 0) o.k = Number(node.blendK);
    s.seg(a, b, Number(node.r || 0.08), node.mat || 'metal', o);
    return;
  }

  if (t === 'light') {
    traceNode(s, node);
    const at = resolvePt(s, node.at, node.rel);
    s.light(resolveColor(node.color, s), Number(node.radius || 10), Number(node.intensity || 1.0), at);
    return;
  }

  if (t === 'socket') {
    traceNode(s, node);
    const at = resolvePt(s, node.at, node.rel);
    const tags = typeof node.tags === 'string'
      ? node.tags.split(',').map((x) => x.trim()).filter(Boolean)
      : (node.tags || [node.socketName || 'port']);
    s.socket(node.socketName || 'port', at, Number(node.yawDeg || 0), tags, { nodeId: node.id });
    return;
  }

  if (t === 'reserve') {
    const sub = scopedSubBox(s, node);
    traceNode(sub, node);
    sub.reserve(node.tag || 'doorway', Number(node.margin || 0));
    return;
  }

  if (t === 'socketBridge') {
    traceNode(s, node);
    const list = (s.em && s.em.sockets) || [];
    const tag = node.tag || 'pipe_port';
    const matching = list.filter((sk) => sk.name === tag || (sk.tags && sk.tags.indexOf(tag) >= 0));
    const maxD = Number(node.maxDist || 28);
    const rad = Math.max(0.03, Number(node.radius || 0.18));
    const sagF = Number(node.sag || 0);
    const col = parseColor(resolveColor(node.color, s));
    const patCode = node.pattern && METAL_PATTERNS[node.pattern] !== undefined ? 10 + METAL_PATTERNS[node.pattern] : 0;
    const blendK = Math.max(0, Number(node.blendK || 0));
    const style = node.style || 'pipe';
    const used = new Set();
    let links = 0;
    for (let i = 0; i < matching.length && links < 18; i++) {
      const A = matching[i];
      let best = -1, bestD = maxD;
      for (let j = i + 1; j < matching.length; j++) {
        const B = matching[j];
        const d = Math.hypot(B.pos[0] - A.pos[0], B.pos[1] - A.pos[1], B.pos[2] - A.pos[2]);
        if (d < 0.8 || d > bestD) continue;
        const k = i + ':' + j;
        if (used.has(k)) continue;
        bestD = d; best = j;
      }
      if (best < 0) continue;
      used.add(i + ':' + best);
      links++;
      const a = A.pos, b = matching[best].pos;
      if (style === 'hv_lines') {
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const hl = Math.hypot(dx, dz) || 1;
        const px = -dz / hl, pz = dx / hl;
        const segs = 5;
        const sag = bestD * Math.max(0.08, sagF || 0.11);
        for (const off of [-0.55, 0, 0.55]) {
          let prev = [a[0] + px * off, a[1], a[2] + pz * off];
          for (let m = 1; m <= segs; m++) {
            const tt = m / segs;
            const cur = [
              a[0] + (b[0] - a[0]) * tt + px * off,
              a[1] + (b[1] - a[1]) * tt - sag * 4 * tt * (1 - tt),
              a[2] + (b[2] - a[2]) * tt + pz * off,
            ];
            s.em.prims.push({
              type: PRIM.seg, a: prev, b: cur, r: Math.min(rad, 0.06),
              mat: MATERIALS.dark, op: 0, color: parseColor('#10141a'), emit: 0, p0: 0, p1: 0, k: 0, lot: s.em.lotId,
            });
            prev = cur;
          }
        }
      } else if (style === 'pipe') {
        // Orthogonal industrial pipe run with smooth-blended elbow & mid flange collar
        const mid = [b[0], Math.max(a[1], b[1]), a[2]];
        const pts = Math.hypot(mid[0] - a[0], mid[1] - a[1], mid[2] - a[2]) > 0.6 && Math.hypot(b[0] - mid[0], b[1] - mid[1], b[2] - mid[2]) > 0.6
          ? [a, mid, b] : [a, b];
        for (let pi = 0; pi < pts.length - 1; pi++) {
          const p0 = pts[pi], p1 = pts[pi + 1];
          s.em.prims.push({
            type: PRIM.seg, a: p0, b: p1, r: rad,
            mat: MATERIALS.metal, op: blendK > 0 ? 2 : 0, color: col, emit: 0, p0: 0, p1: patCode, k: blendK, lot: s.em.lotId,
          });
          // Steel coupling flange ring at segment midpoint
          const mx = 0.5 * (p0[0] + p1[0]), my = 0.5 * (p0[1] + p1[1]), mz = 0.5 * (p0[2] + p1[2]);
          s.em.prims.push({
            type: PRIM.sphere, c: [mx, my, mz], h: [rad * 1.45, rad * 1.45, rad * 1.45], yaw: 0,
            mat: MATERIALS.metal, op: 0, color: parseColor('#363c46'), emit: 0, p0: 0, p1: 10, k: 0, round: 0, lot: s.em.lotId,
          });
        }
      } else {
        const segs = 5;
        const sag = bestD * Math.max(0.06, sagF || 0.10);
        let prev = a;
        for (let m = 1; m <= segs; m++) {
          const tt = m / segs;
          const cur = [
            a[0] + (b[0] - a[0]) * tt,
            a[1] + (b[1] - a[1]) * tt - sag * 4 * tt * (1 - tt),
            a[2] + (b[2] - a[2]) * tt,
          ];
          s.em.prims.push({
            type: PRIM.seg, a: prev, b: cur, r: rad,
            mat: MATERIALS.dark, op: 0, color: col, emit: 0, p0: 0, p1: 0, k: 0, lot: s.em.lotId,
          });
          prev = cur;
        }
      }
    }
    return;
  }

  if (t === 'ruleRef') {
    traceNode(s, node);
    if (node.target && s.grammar && s.grammar.rules[node.target]) {
      const targetShape = node.blendK > 0 ? s.with({ _blendK: Number(node.blendK) }) : s;
      if (node.attachSocket) {
        const tag = node.attachSocket;
        const sz = node.attachSize || [3, 3, 3];
        const socks = ((s.em && s.em.sockets) || []).filter((sk) => sk.name === tag || (sk.tags && sk.tags.indexOf(tag) >= 0));
        for (let i = 0; i < socks.length; i++) {
          const sk = socks[i];
          const cy = Math.cos(sk.yaw || 0), sy = Math.sin(sk.yaw || 0);
          const hx = sz[0] * 0.5, hz = sz[2] * 0.5;
          const orig = [sk.pos[0] - (hx * cy + hz * sy), sk.pos[1], sk.pos[2] - (-hx * sy + hz * cy)];
          const sc = new Shape(s.em, orig, sk.yaw || 0, [sz[0], sz[1], sz[2]], Object.create(targetShape.attr), hashMix(s.seed, (i + 1) * 97), s.depth + 1);
          sc.to(node.target);
        }
      } else {
        targetShape.to(node.target);
      }
    }
    return;
  }

  if (t === 'group') {
    traceNode(s, node);
    const gs = node.blendK > 0 ? s.with({ _blendK: Number(node.blendK) }) : s;
    gs.group((g) => {
      if (node.children) for (const ch of node.children) evalVisualNode(g, ch, depth + 1);
    });
    return;
  }

  if (t === 'transform') {
    let ns = s;
    if (node.anchorTop) ns = ns.top(Number(node.extrude || 0));
    const tr = node.translate || [0, 0, 0];
    if (tr[0] || tr[1] || tr[2]) {
      ns = node.rel
        ? ns.translate(tr[0] * ns.w, tr[1] * ns.h, tr[2] * ns.d)
        : ns.translate(tr[0], tr[1], tr[2]);
    }
    const sh = node.shrink || [0, 0];
    if (sh[0] || sh[1]) ns = ns.shrink(sh[0], sh[1]);
    if (node.rotateDeg) ns = ns.rotate(Number(node.rotateDeg));
    if (!node.anchorTop && node.extrude > 0) ns = ns.extrude(Number(node.extrude));
    if (node.deep > 0) ns = ns.deep(Number(node.deep));
    traceNode(ns, node);
    if (node.children) for (const ch of node.children) evalVisualNode(ns, ch, depth + 1);
    return;
  }

  if (t === 'split') {
    traceNode(s, node);
    const parts = (node.parts || []).map((pt) => {
      const fn = (cs) => {
        if (pt.children) for (const ch of pt.children) evalVisualNode(cs, ch, depth + 1);
      };
      if (pt.kind === 'abs') return S.abs(Number(pt.size || 1), fn);
      if (pt.kind === 'rep') return S.rep(Number(pt.size || 3), fn);
      return S.rel(Number(pt.size || 1), fn);
    });
    if (parts.length) s.split(node.axis || 'y', parts);
    return;
  }

  if (t === 'repeat') {
    traceNode(s, node);
    const step = Math.max(0.25, Number(node.step || 4));
    s.repeat(node.axis || 'x', step, (cs) => {
      if (node.children) for (const ch of node.children) evalVisualNode(cs, ch, depth + 1);
    });
    return;
  }

  if (t === 'comp') {
    traceNode(s, node);
    const face = node.face || 'sides';
    const map = {};
    map[face] = (fs) => {
      if (node.children) for (const ch of node.children) evalVisualNode(fs, ch, depth + 1);
    };
    s.comp(map);
    return;
  }

  if (t === 'chance') {
    traceNode(s, node);
    if (s.chance(Number(node.prob ?? 0.5))) {
      if (node.children) for (const ch of node.children) evalVisualNode(s, ch, depth + 1);
    }
    return;
  }

  if (t === 'ifClear') {
    traceNode(s, node);
    if (s.hasClearance(Number(node.dist || 2.0), node.tag || 'building')) {
      if (node.children) for (const ch of node.children) evalVisualNode(s, ch, depth + 1);
    }
  }
}

// Generate readable CGA JavaScript source from a Visual Rule Tree
export function compileComponentToCode(comp) {
  const rName = comp.ruleName || 'CustomRule';
  const lines = [];
  const colExpr = (c) => {
    if (c === 'neonA') return "(s.attr.neonA || '#ff2a6d')";
    if (c === 'neonB') return "(s.attr.neonB || '#05d9e8')";
    if (c === 'wall') return "(s.attr.wall || '#2c2e38')";
    if (c === 'metal') return "(s.attr.metal || '#4a4d56')";
    return JSON.stringify(c || '#3a3c44');
  };
  const subExpr = (v, n) => {
    const o = n.offset || [0, 0, 0], sz = n.size || [1, 1, 1];
    if (n.rel && o[0] === 0 && o[1] === 0 && o[2] === 0 && sz[0] === 1 && sz[1] === 1 && sz[2] === 1) return v;
    if (n.rel) return `${v}.at(${o[0]}*${v}.w, ${o[1]}*${v}.h, ${o[2]}*${v}.d, ${sz[0]}*${v}.w, ${sz[1]}*${v}.h, ${sz[2]}*${v}.d)`;
    return `${v}.at(${o[0]}, ${o[1]}, ${o[2]}, ${sz[0]}, ${sz[1]}, ${sz[2]})`;
  };
  const emit = (node, v, ind) => {
    if (!node || node.disabled) return;
    const sp = '  '.repeat(ind);
    const t = node.type;
    if (t === 'box' || t === 'cyl' || t === 'sphere' || t === 'prism') {
      const opts = [`color: ${colExpr(node.color)}`];
      if (node.pattern) opts.push(`pattern: ${JSON.stringify(node.pattern)}`);
      if (node.floorPattern) opts.push(`floorPattern: ${JSON.stringify(node.floorPattern)}`);
      if (node.windows) opts.push(`windows: ${JSON.stringify(node.windows)}`);
      if (node.emit) opts.push(`emit: ${node.emit}`);
      if (node.round) opts.push(`round: ${node.round}`);
      if (node.blendK > 0) opts.push(`k: ${node.blendK}`);
      if (t === 'cyl' && node.axis && node.axis !== 'y') opts.push(`axis: ${JSON.stringify(node.axis)}`);
      lines.push(`${sp}${subExpr(v, node)}.${t}(${JSON.stringify(node.mat || 'metal')}, { ${opts.join(', ')} });`);
    } else if (t === 'neon') {
      const opts = [`emit: ${node.emit ?? 3.2}`];
      if (node.light > 0) opts.push(`light: ${node.light}`);
      lines.push(`${sp}${subExpr(v, node)}.neon(${colExpr(node.color)}, { ${opts.join(', ')} });`);
    } else if (t === 'carve') {
      lines.push(`${sp}${subExpr(v, node)}.carve(${node.shape === 'cyl' ? "{ shape: 'cyl' }" : ''});`);
    } else if (t === 'seg') {
      const a = node.a || [0, 0, 0], b = node.b || [1, 1, 1];
      const pa = node.rel ? `[${a[0]}*${v}.w, ${a[1]}*${v}.h, ${a[2]}*${v}.d]` : JSON.stringify(a);
      const pb = node.rel ? `[${b[0]}*${v}.w, ${b[1]}*${v}.h, ${b[2]}*${v}.d]` : JSON.stringify(b);
      lines.push(`${sp}${v}.seg(${pa}, ${pb}, ${node.r || 0.08}, ${JSON.stringify(node.mat || 'metal')}, { color: ${colExpr(node.color)} });`);
    } else if (t === 'light') {
      const p = node.at || [0.5, 0.7, 0.5];
      const pt = node.rel ? `[${p[0]}*${v}.w, ${p[1]}*${v}.h, ${p[2]}*${v}.d]` : JSON.stringify(p);
      lines.push(`${sp}${v}.light(${colExpr(node.color)}, ${node.radius || 10}, ${node.intensity || 1}, ${pt});`);
    } else if (t === 'socket') {
      const p = node.at || [0.5, 0.85, 0.5];
      const pt = node.rel ? `[${p[0]}*${v}.w, ${p[1]}*${v}.h, ${p[2]}*${v}.d]` : JSON.stringify(p);
      lines.push(`${sp}${v}.socket(${JSON.stringify(node.socketName || 'port')}, ${pt}, ${node.yawDeg || 0});`);
    } else if (t === 'reserve') {
      lines.push(`${sp}${subExpr(v, node)}.reserve(${JSON.stringify(node.tag || 'doorway')}, ${node.margin || 0});`);
    } else if (t === 'socketBridge') {
      lines.push(`${sp}// Bridge matching ${JSON.stringify(node.tag || 'pipe_port')} sockets (${node.style || 'pipe'}, r=${node.radius || 0.18})`);
    } else if (t === 'ruleRef') {
      const kWrap = node.blendK > 0 ? `.with({ _blendK: ${node.blendK} })` : '';
      lines.push(`${sp}${v}${kWrap}.to(${JSON.stringify(node.target || 'Crown')});`);
    } else if (t === 'group') {
      const kWrap = node.blendK > 0 ? `.with({ _blendK: ${node.blendK} })` : '';
      lines.push(`${sp}${v}${kWrap}.group((g) => {`);
      for (const ch of (node.children || [])) emit(ch, 'g', ind + 1);
      lines.push(`${sp}});`);
    } else if (t === 'transform') {
      let expr = v;
      if (node.anchorTop) expr += `.top(${node.extrude || 0})`;
      const tr = node.translate || [0, 0, 0];
      if (tr[0] || tr[1] || tr[2]) expr += node.rel ? `.translate(${tr[0]}*${v}.w, ${tr[1]}*${v}.h, ${tr[2]}*${v}.d)` : `.translate(${tr[0]}, ${tr[1]}, ${tr[2]})`;
      const sh = node.shrink || [0, 0];
      if (sh[0] || sh[1]) expr += `.shrink(${sh[0]}, ${sh[1]})`;
      if (node.rotateDeg) expr += `.rotate(${node.rotateDeg})`;
      if (!node.anchorTop && node.extrude > 0) expr += `.extrude(${node.extrude})`;
      if (node.deep > 0) expr += `.deep(${node.deep})`;
      lines.push(`${sp}{ const t = ${expr};`);
      for (const ch of (node.children || [])) emit(ch, 't', ind + 1);
      lines.push(`${sp}}`);
    } else if (t === 'split') {
      lines.push(`${sp}${v}.split(${JSON.stringify(node.axis || 'y')}, [`);
      for (const pt of (node.parts || [])) {
        lines.push(`${sp}  S.${pt.kind || 'rel'}(${pt.size || 1}, (p) => {`);
        for (const ch of (pt.children || [])) emit(ch, 'p', ind + 2);
        lines.push(`${sp}  }),`);
      }
      lines.push(`${sp}]);`);
    } else if (t === 'repeat') {
      lines.push(`${sp}${v}.repeat(${JSON.stringify(node.axis || 'x')}, ${node.step || 4}, (r) => {`);
      for (const ch of (node.children || [])) emit(ch, 'r', ind + 1);
      lines.push(`${sp}});`);
    } else if (t === 'comp') {
      lines.push(`${sp}${v}.comp({ ${node.face || 'sides'}: (f) => {`);
      for (const ch of (node.children || [])) emit(ch, 'f', ind + 1);
      lines.push(`${sp}} });`);
    } else if (t === 'chance') {
      lines.push(`${sp}if (${v}.chance(${node.prob ?? 0.5})) {`);
      for (const ch of (node.children || [])) emit(ch, v, ind + 1);
      lines.push(`${sp}}`);
    } else if (t === 'ifClear') {
      lines.push(`${sp}if (${v}.hasClearance(${node.dist || 2}, ${JSON.stringify(node.tag || 'building')})) {`);
      for (const ch of (node.children || [])) emit(ch, v, ind + 1);
      lines.push(`${sp}}`);
    }
  };
  lines.push(`G.rule(${JSON.stringify(rName)}, (s) => {`);
  if (comp.domain === 'city') {
    lines.push(`  const base = s.h > 0.1 ? s : s.extrude(Math.max(12, s.attr.height || 36));`);
    emit(comp.root, 'base', 1);
  } else {
    emit(comp.root, 's', 1);
  }
  lines.push('});');
  return lines.join('\n');
}

// Install a single custom grammar component (visual OR code) into a live Grammar instance
export function installCustomComponent(G, comp, themes) {
  if (!G || !comp) return;
  const rName = comp.ruleName || comp.id;
  if (!rName) return;

  if (comp.mode === 'code' && comp.code) {
    const H = { hash32, hashMix, strHash, parseColor };
    // eslint-disable-next-line no-new-func
    const fn = new Function('G', 'S', 'H', '"use strict";\n' + comp.code);
    fn(G, S, H);
  } else if (comp.root) {
    G.rule(rName, (s) => {
      const base = ((comp.domain === 'city' || comp.domain === 'subrule') && s.h < 0.1)
        ? s.extrude(Math.max(4, (s.attr && s.attr.height) || (comp.preview && comp.preview.h) || 18))
        : s;
      evalVisualNode(base, comp.root, 0);
    });
  }

  if (comp.enabled === false) return;

  if (comp.domain === 'city') {
    if (Array.isArray(G.types) && G.types.indexOf(rName) < 0) G.types.push(rName);
    G.typeWeights = G.typeWeights || {};
    G.typeWeights[rName] = comp.spawnWeight !== undefined ? Number(comp.spawnWeight) : 1.5;
    G.typeDistricts = G.typeDistricts || {};
    if (Array.isArray(comp.districts) && comp.districts.length) {
      G.typeDistricts[rName] = comp.districts.slice();
    }
  } else if ((comp.domain === 'level_prop' || comp.domain === 'level_arch') && Array.isArray(themes)) {
    const targetThemes = Array.isArray(comp.themes) && comp.themes.length ? comp.themes : themes.map((t) => t.id);
    const kind = comp.slotKind || 'wall';
    const copies = Math.max(1, Math.min(5, Math.round(Number(comp.spawnWeight) || 1)));
    const putPool = (arr) => {
      if (!Array.isArray(arr)) return;
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i] === rName) arr.splice(i, 1);
      for (let k = 0; k < copies; k++) arr.push(rName);
    };
    for (const th of themes) {
      if (targetThemes.indexOf(th.id) < 0 || !th.props) continue;
      if (kind === 'wall' || kind === 'both') putPool(th.props.wall);
      if (kind === 'center' || kind === 'both') putPool(th.props.center);
    }
  }
}

// Fetch assets/grammars/index.json and install all matching enabled components into G (parallel + cached!)
export async function loadCustomGrammars(G, domainFilter, themes, indexUrl = 'assets/grammars/index.json') {
  try {
    const idx = await fetchIndex(indexUrl);
    if (!idx) return [];
    const list = (idx.grammars || []).filter((entry) => {
      if (!entry.file || entry.enabled === false) return false;
      const dom = entry.domain || 'city';
      return (
        domainFilter === 'all' ||
        dom === 'subrule' ||
        (domainFilter === 'city' && dom === 'city') ||
        (domainFilter === 'level' && (dom === 'level_prop' || dom === 'level_arch'))
      );
    });
    const comps = await Promise.all(
      list.map((entry) =>
        cachedFetchJson(entry.file, { hint: entry.mtime || entry.size || '' }).catch(() => null)
      )
    );
    const loaded = [];
    for (const comp of comps) {
      if (!comp) continue;
      installCustomComponent(G, comp, themes);
      loaded.push(comp);
    }
    return loaded;
  } catch (_) {
    return [];
  }
}

// ---- Starter Component Templates for 1-Click Authoring in SHAPE//GRAMMAR ----
export const STARTER_TEMPLATES = [
  {
    id: 'cyber_pagoda',
    name: 'Neon Cyber Pagoda',
    ruleName: 'CyberPagoda',
    domain: 'city',
    mode: 'visual',
    enabled: true,
    spawnWeight: 1.8,
    preview: { w: 18, h: 46, d: 18, seed: 42, themeId: 'market' },
    root: {
      id: 'root', type: 'group', name: 'Pagoda Assembly',
      children: [
        {
          id: 'sp1', type: 'split', name: 'Tiered Elevation', axis: 'y',
          parts: [
            {
              id: 'tier0', kind: 'abs', size: 6.0, label: 'Podium Base',
              children: [
                { id: 'pod_ref', type: 'ruleRef', name: 'Street Podium', target: 'Podium' },
              ],
            },
            {
              id: 'tier1', kind: 'rel', size: 1.4, label: 'Lower Shaft',
              children: [
                {
                  id: 'sh1', type: 'transform', name: 'Inset Lower', shrink: [1.4, 1.4], translate: [0, 0, 0], rotateDeg: 0, extrude: 0, deep: 0, anchorTop: false, rel: false,
                  children: [
                    { id: 'b1', type: 'box', name: 'Facade Core', mat: 'facade', color: 'wall', windows: 'ribbon', win: 1.8, rel: true, offset: [0, 0, 0], size: [1, 1, 1] },
                    { id: 'eave1', type: 'box', name: 'Pagoda Eave 1', mat: 'metal', color: '#382a30', pattern: 'ribbed', rel: true, offset: [-0.14, 0.92, -0.14], size: [1.28, 0.08, 1.28] },
                    { id: 'neo1', type: 'neon', name: 'Eave Neon 1', color: 'neonA', emit: 3.6, light: 14, lightIntensity: 0.9, rel: true, offset: [-0.16, 0.90, -0.16], size: [1.32, 0.03, 1.32] },
                    {
                      id: 'fac1', type: 'comp', name: 'Alley-Safe Blade Signs', face: 'sides',
                      children: [
                        { id: 'clr1', type: 'ifClear', name: 'If Clear 3m', dist: 3.0, tag: 'building', children: [
                          { id: 'ch1', type: 'chance', name: 'Chance 50%', prob: 0.5, children: [
                            { id: 'bs1', type: 'ruleRef', name: 'BladeSign', target: 'BladeSign' },
                          ] },
                        ] },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              id: 'tier2', kind: 'rel', size: 1.0, label: 'Upper Spire Tier',
              children: [
                {
                  id: 'sh2', type: 'transform', name: 'Inset Upper', shrink: [3.2, 3.2], translate: [0, 0, 0], rotateDeg: 0, extrude: 0, deep: 0, anchorTop: false, rel: false,
                  children: [
                    { id: 'b2', type: 'box', name: 'Glass Lantern Core', mat: 'glass', color: '#0d1b28', windows: 'curtain', win: 1.4, rel: true, offset: [0, 0, 0], size: [1, 1, 1] },
                    { id: 'eave2', type: 'box', name: 'Pagoda Eave 2', mat: 'metal', color: '#2b2432', pattern: 'panels', rel: true, offset: [-0.2, 0.88, -0.2], size: [1.4, 0.1, 1.4] },
                    { id: 'neo2', type: 'neon', name: 'Eave Neon 2', color: 'neonB', emit: 4.0, rel: true, offset: [-0.22, 0.86, -0.22], size: [1.44, 0.035, 1.44] },
                    {
                      id: 'roofTop', type: 'transform', name: 'Roof Crown', anchorTop: true, extrude: 5.5, shrink: [0.6, 0.6], translate: [0, 0, 0], rotateDeg: 0, deep: 0, rel: false,
                      children: [
                        { id: 'pr1', type: 'prism', name: 'Gable Crest', mat: 'metal', color: '#24222c', pattern: 'ribbed', rel: true, offset: [0, 0, 0], size: [1, 0.72, 1] },
                        { id: 'spk', type: 'cyl', name: 'Finial Spire', axis: 'y', mat: 'metal', color: '#4a4e5a', rel: true, offset: [0.46, 0.5, 0.46], size: [0.08, 1.2, 0.08] },
                        { id: 'orb', type: 'sphere', name: 'Beacon Tip', mat: 'neon', color: 'neonA', emit: 5.0, rel: true, offset: [0.43, 1.65, 0.43], size: [0.14, 0.14, 0.14] },
                        { id: 'sk_roof', type: 'socket', name: 'Roof Beacon Port', socketName: 'roof_pad', tags: 'roof_pad,cable_anchor', rel: true, at: [0.5, 1.7, 0.5], yawDeg: 0 },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'drone_dock',
    name: 'Alley Drone Recharge Dock',
    ruleName: 'DroneDock',
    domain: 'level_prop',
    mode: 'visual',
    enabled: true,
    themes: ['vault', 'slums', 'arcology', 'foundry'],
    slotKind: 'wall',
    preview: { w: 3, h: 4.5, d: 3, seed: 77, themeId: 'slums' },
    root: {
      id: 'root', type: 'group', name: 'Drone Dock Tile',
      children: [
        { id: 'pad', type: 'cyl', name: 'Charging Pad', axis: 'y', mat: 'metal', color: '#252c36', pattern: 'hex', rel: false, offset: [0.45, 0, 1.1], size: [2.1, 0.24, 2.1] },
        { id: 'ring', type: 'cyl', name: 'Induction Ring', axis: 'y', mat: 'neon', color: 'neonB', emit: 3.4, rel: false, offset: [0.65, 0.24, 1.3], size: [1.7, 0.05, 1.7] },
        { id: 'pylon', type: 'box', name: 'Charging Tower', mat: 'metal', color: '#2a303a', pattern: 'circuit', rel: false, offset: [0.85, 0, 2.35], size: [1.3, 3.1, 0.55] },
        { id: 'cut_bay', type: 'carve', name: 'Drone Bay Recess', shape: 'box', rel: false, offset: [1.05, 1.2, 2.25], size: [0.9, 1.1, 0.35] },
        { id: 'screen', type: 'box', name: 'Telemetry Display', mat: 'screen', color: 'neonB', emit: 2.2, rel: false, offset: [1.1, 1.3, 2.52], size: [0.8, 0.9, 0.06] },
        { id: 'arm', type: 'box', name: 'Overhead Dock Arm', mat: 'metal', color: '#38404a', pattern: 'panels', rel: false, offset: [1.2, 2.85, 1.65], size: [0.6, 0.22, 0.95] },
        { id: 'drone', type: 'sphere', name: 'Docked Drone Core', mat: 'metal', color: '#1b2028', rel: false, offset: [1.18, 1.95, 1.75], size: [0.64, 0.42, 0.64] },
        { id: 'eye', type: 'sphere', name: 'Drone Eye', mat: 'neon', color: 'neonA', emit: 4.0, rel: false, offset: [1.4, 2.08, 1.68], size: [0.2, 0.16, 0.14] },
        { id: 'lgt', type: 'light', name: 'Dock Glow', color: 'neonB', radius: 8, intensity: 1.1, rel: false, at: [1.5, 2.1, 1.4] },
        { id: 'sk_cab', type: 'socket', name: 'Power Cable Port', socketName: 'cable_port', tags: 'cable_port', rel: false, at: [1.5, 3.05, 2.55], yawDeg: 0 },
        { id: 'sk_pip', type: 'socket', name: 'Coolant Pipe Port', socketName: 'pipe_port', tags: 'pipe_port', rel: false, at: [0.95, 2.6, 2.6], yawDeg: 0 },
      ],
    },
  },
  {
    id: 'sky_arch_tower',
    name: 'Twin-Leg Sky Arch',
    ruleName: 'SkyArchTower',
    domain: 'city',
    mode: 'visual',
    enabled: true,
    spawnWeight: 1.4,
    preview: { w: 24, h: 64, d: 16, seed: 108, themeId: 'arcology' },
    root: {
      id: 'root', type: 'group', name: 'Twin-Leg Arch',
      children: [
        {
          id: 'sp_v', type: 'split', name: 'Lower Legs + Crown', axis: 'y',
          parts: [
            {
              id: 'p_legs', kind: 'rel', size: 1.5, label: 'Split Twin Legs',
              children: [
                {
                  id: 'sp_x', type: 'split', name: 'Left / Void / Right', axis: 'x',
                  parts: [
                    { id: 'legL', kind: 'rel', size: 1, label: 'Left Tower', children: [{ id: 'sL', type: 'ruleRef', name: 'Section', target: 'Section' }] },
                    { id: 'gap', kind: 'rel', size: 0.9, label: 'Portal Void', children: [
                      { id: 'res_portal', type: 'reserve', name: 'Portal Clearance', tag: 'doorway', margin: 0, rel: true, offset: [0, 0, -0.2], size: [1, 0.6, 1.4] },
                    ] },
                    { id: 'legR', kind: 'rel', size: 1, label: 'Right Tower', children: [{ id: 'sR', type: 'ruleRef', name: 'Section', target: 'Section' }] },
                  ],
                },
              ],
            },
            {
              id: 'p_bridge', kind: 'rel', size: 1.0, label: 'Sky-Span Bridge',
              children: [
                { id: 'br_body', type: 'box', name: 'Glass Sky Span', mat: 'glass', color: '#0b1824', windows: 'curtain', win: 1.3, rel: true, offset: [0, 0, 0], size: [1, 1, 1] },
                { id: 'br_neo', type: 'neon', name: 'Under-Arch Neon', color: 'neonB', emit: 4.0, light: 18, lightIntensity: 1.2, rel: true, offset: [0.05, 0, 0.05], size: [0.9, 0.03, 0.9] },
                { id: 'br_top', type: 'transform', name: 'Arch Roof', anchorTop: true, extrude: 0, shrink: [0, 0], translate: [0, 0, 0], rotateDeg: 0, deep: 0, rel: false, children: [
                  { id: 'cr_ref', type: 'ruleRef', name: 'Crown', target: 'Crown' },
                ] },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'cryo_core',
    name: 'Cryo Data Core (Centerpiece)',
    ruleName: 'CryoCore',
    domain: 'level_prop',
    mode: 'visual',
    enabled: true,
    themes: ['vault', 'arcology', 'chapel'],
    slotKind: 'center',
    preview: { w: 3, h: 4.5, d: 3, seed: 21, themeId: 'vault' },
    root: {
      id: 'root', type: 'group', name: 'Cryo Core',
      children: [
        { id: 'base', type: 'cyl', name: 'Octa Plinth', axis: 'y', mat: 'metal', color: '#1b202a', pattern: 'panels', rel: false, offset: [0.35, 0, 0.35], size: [2.3, 0.45, 2.3] },
        { id: 'tube', type: 'cyl', name: 'Plasma Core', axis: 'y', mat: 'neon', color: 'neonB', emit: 3.2, rel: false, offset: [0.85, 0.45, 0.85], size: [1.3, 2.7, 1.3] },
        { id: 'cap', type: 'cyl', name: 'Top Manifold', axis: 'y', mat: 'metal', color: '#222834', pattern: 'circuit', rel: false, offset: [0.45, 3.15, 0.45], size: [2.1, 0.45, 2.1] },
        { id: 'strut1', type: 'box', name: 'Cage Fin A', mat: 'metal', color: '#384252', pattern: 'ribbed', rel: false, offset: [1.4, 0.45, 0.45], size: [0.2, 2.7, 2.1] },
        { id: 'strut2', type: 'box', name: 'Cage Fin B', mat: 'metal', color: '#384252', pattern: 'ribbed', rel: false, offset: [0.45, 0.45, 1.4], size: [2.1, 2.7, 0.2] },
        { id: 'lgt', type: 'light', name: 'Core Glow', color: 'neonB', radius: 11, intensity: 1.4, rel: false, at: [1.5, 2.0, 1.5] },
        { id: 'sk_p', type: 'socket', name: 'Top Coolant Pipe', socketName: 'pipe_port', tags: 'pipe_port', rel: false, at: [1.5, 3.55, 1.5], yawDeg: 0 },
        { id: 'sk_c', type: 'socket', name: 'Data Umbilical', socketName: 'cable_port', tags: 'cable_port', rel: false, at: [1.5, 3.55, 0.6], yawDeg: 0 },
      ],
    },
  },
];
