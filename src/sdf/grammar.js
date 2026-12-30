// Unified Parametric + Socket-Driven SDF Shape Grammar Library for SHAPE//FORGE & SHAPE//DESCENT.
// Built on SdfScope + SdfContext (grammar_engine.js): every grammar emits scoped CSG primitives
// AND exports typed 3D attachment sockets so cross-category modules (optics, bayonets, turrets,
// thrusters, crests, stacked crates) snap cleanly onto any compatible object!
import {
  SdfContext,
  SdfScope,
  ATTACHMENT_MODULES,
  ATTACHMENT_LIST,
  compatibleModulesForSocket,
  applyAttachments,
} from './grammar_engine.js';

export { ATTACHMENT_MODULES, ATTACHMENT_LIST, compatibleModulesForSocket };

export const GRAMMAR_PALETTES = [
  { id: 'cyan',    name: 'Netrunner Cyan',   body: [0.07, 0.09, 0.12], trim: [0.16, 0.20, 0.25], metal: [0.55, 0.62, 0.70], glow: [0.02, 0.85, 0.91] },
  { id: 'crimson', name: 'Ronin Crimson',    body: [0.08, 0.06, 0.08], trim: [0.16, 0.11, 0.13], metal: [0.60, 0.58, 0.62], glow: [1.00, 0.18, 0.45] },
  { id: 'amber',   name: 'Outlaw Amber',     body: [0.10, 0.08, 0.06], trim: [0.18, 0.14, 0.10], metal: [0.46, 0.44, 0.40], glow: [1.00, 0.72, 0.14] },
  { id: 'emerald', name: 'NetSec Emerald',   body: [0.07, 0.10, 0.09], trim: [0.14, 0.19, 0.16], metal: [0.48, 0.56, 0.52], glow: [0.22, 1.00, 0.56] },
  { id: 'violet',  name: 'Mythic Violet',    body: [0.08, 0.06, 0.13], trim: [0.18, 0.12, 0.24], metal: [0.62, 0.58, 0.74], glow: [0.76, 0.25, 1.00] },
  { id: 'stealth', name: 'Carbon Stealth',   body: [0.04, 0.045, 0.055], trim: [0.09, 0.10, 0.12], metal: [0.32, 0.34, 0.38], glow: [0.85, 0.92, 1.00] },
];

function mulberry32(seed) {
  let a = (seed >>> 0) || 1337;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getPal(id) {
  return GRAMMAR_PALETTES.find((p) => p.id === id) || GRAMMAR_PALETTES[0];
}

function prim(id, name, opts) {
  return {
    id, name,
    bone: opts.bone ?? 0,
    shape: opts.shape || 'box',
    op: opts.op || 'union',
    scope: opts.scope || 'all',
    smoothK: opts.smoothK ?? 0.02,
    mirrorX: !!opts.mirrorX,
    pos: opts.pos || [0, 0, 0],
    rot: opts.rot || [0, 0, 0],
    size: opts.size || [0.1, 0.1, 0.1],
    round: opts.round ?? 0.008,
    slot: opts.slot ?? 5,
    color: opts.color || [0.12, 0.14, 0.18],
    metal: opts.metal ?? 0.65,
    rough: opts.rough ?? 0.3,
    emit: opts.emit ?? 0,
    emitColor: opts.emitColor || [0.02, 0.85, 0.91],
    useClassTint: !!opts.useClassTint,
    pattern: opts.pattern || 'none',
    texId: opts.texId || '',
    texScale: opts.texScale ?? 5.0,
  };
}

// =====================================================================
// 1. BLADE GRAMMAR (Katanas, Vibro-Blades, Broadswords, Cleavers, Glaives)
// =====================================================================
const BLADE_STYLES = {
  katana:    { bladeLength: 0.96, bladeWidth: 0.024, bladeThick: 0.009, guardStyle: 'tsuba', guardSize: 0.065, gripLength: 0.24, pommelStyle: 'cap', fullerCut: false, serrations: false, edgeGlow: 2.6 },
  vibro:     { bladeLength: 0.64, bladeWidth: 0.036, bladeThick: 0.012, guardStyle: 'knuckle', guardSize: 0.06, gripLength: 0.20, pommelStyle: 'ring', fullerCut: true, serrations: true, edgeGlow: 2.2 },
  broadsword:{ bladeLength: 0.92, bladeWidth: 0.052, bladeThick: 0.014, guardStyle: 'cross', guardSize: 0.13, gripLength: 0.24, pommelStyle: 'hex', fullerCut: true, serrations: false, edgeGlow: 1.8 },
  cleaver:   { bladeLength: 0.68, bladeWidth: 0.088, bladeThick: 0.014, guardStyle: 'fork', guardSize: 0.075, gripLength: 0.22, pommelStyle: 'ring', fullerCut: true, serrations: true, edgeGlow: 2.8 },
  glaive:    { bladeLength: 1.15, bladeWidth: 0.044, bladeThick: 0.011, guardStyle: 'fork', guardSize: 0.07, gripLength: 0.56, pommelStyle: 'spike', fullerCut: true, serrations: false, edgeGlow: 3.0 },
};

const GRAMMAR_BLADE = {
  id: 'blade',
  name: 'Melee Blade',
  category: 'weapon',
  defaultBone: 0,
  styles: Object.keys(BLADE_STYLES),
  defaults: { style: 'katana', palette: 'crimson', ...BLADE_STYLES.katana, useClassTint: true },
  schema: [
    { key: 'style',       label: 'Style Preset',  type: 'select', options: Object.keys(BLADE_STYLES) },
    { key: 'palette',     label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'bladeLength', label: 'Blade Length',  type: 'range', min: 0.35, max: 1.35, step: 0.02 },
    { key: 'bladeWidth',  label: 'Blade Width',   type: 'range', min: 0.015, max: 0.11, step: 0.002 },
    { key: 'bladeThick',  label: 'Thickness',     type: 'range', min: 0.006, max: 0.026, step: 0.001 },
    { key: 'gripLength',  label: 'Grip Length',   type: 'range', min: 0.14, max: 0.65, step: 0.02 },
    { key: 'guardStyle',  label: 'Guard Style',   type: 'select', options: ['tsuba', 'cross', 'knuckle', 'fork', 'none'] },
    { key: 'guardSize',   label: 'Guard Size',    type: 'range', min: 0.03, max: 0.16, step: 0.005 },
    { key: 'pommelStyle', label: 'Pommel',        type: 'select', options: ['cap', 'ring', 'hex', 'spike', 'none'] },
    { key: 'fullerCut',   label: 'Fuller Groove (CSG)', type: 'toggle' },
    { key: 'serrations',  label: 'Spine Notches (CSG)', type: 'toggle' },
    { key: 'surfacePat',  label: 'Blade Texture',       type: 'select', options: ['brushed', 'damascus', 'carbon', 'worn', 'circuit', 'none'] },
    { key: 'edgeGlow',    label: 'Mono-Edge Glow', type: 'range', min: 0, max: 4.0, step: 0.1 },
    { key: 'useClassTint',label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(BLADE_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const out = [];
    const gl = p.gripLength || 0.24;
    const bl = p.bladeLength || 0.96;
    const bw = p.bladeWidth || 0.024;
    const bt = p.bladeThick || 0.009;
    const gs = p.guardSize || 0.065;
    const guardZ = 0.08;

    out.push(prim('grip', 'Wrapped Grip', {
      shape: 'capsule', pos: [0, 0, guardZ - gl * 0.5 - 0.02], rot: [90, 0, 0],
      size: [0.021, gl * 0.5, 0.021], round: 0, color: pal.body, metal: 0.2, rough: 0.62, emitColor: pal.glow,
      pattern: 'grip', texScale: 12.0,
    }));

    if (p.pommelStyle === 'cap') {
      out.push(prim('pommel', 'Pommel Cap', {
        shape: 'cylinder', pos: [0, 0, guardZ - gl - 0.03], rot: [90, 0, 0],
        size: [0.028, 0.018, 0.028], round: 0.004, color: pal.metal, metal: 0.85, rough: 0.24,
      }));
    } else if (p.pommelStyle === 'ring') {
      out.push(prim('pommel', 'Tactical Ring', {
        shape: 'torus', pos: [0, 0, guardZ - gl - 0.05], rot: [0, 0, 90],
        size: [0.034, 0.009, 0.009], round: 0, color: pal.metal, metal: 0.85, rough: 0.25,
      }));
    } else if (p.pommelStyle === 'hex') {
      out.push(prim('pommel', 'Hex Pommel', {
        shape: 'prism', pos: [0, 0, guardZ - gl - 0.04], rot: [0, 0, 0],
        size: [0.036, 0.036, 0.028], round: 0.004, color: pal.metal, metal: 0.9, rough: 0.2,
      }));
    } else if (p.pommelStyle === 'spike') {
      out.push(prim('pommel', 'Counter Spike', {
        shape: 'cone', pos: [0, 0, guardZ - gl - 0.07], rot: [-90, 0, 0],
        size: [0.026, 0.065, 0.026], round: 0.002, color: pal.metal, metal: 0.9, rough: 0.2,
      }));
    }

    if (p.guardStyle === 'tsuba') {
      out.push(prim('guard', 'Tsuba Guard', {
        shape: 'box', pos: [0, 0, guardZ], size: [gs * 0.72, gs * 0.55, 0.014], round: 0.006,
        color: pal.trim, metal: 0.85, rough: 0.24,
      }));
    } else if (p.guardStyle === 'cross') {
      out.push(prim('guard', 'Crossguard', {
        shape: 'box', pos: [0, 0, guardZ], size: [0.022, gs, 0.02], round: 0.006,
        color: pal.trim, metal: 0.88, rough: 0.22,
      }));
    } else if (p.guardStyle === 'knuckle') {
      out.push(prim('guard', 'Guard Base', {
        shape: 'box', pos: [0, 0, guardZ], size: [0.024, gs * 0.7, 0.018], round: 0.005, color: pal.trim, metal: 0.8, rough: 0.26,
      }));
      out.push(prim('knuckle', 'Knuckle Bow', {
        shape: 'box', pos: [0, -gs * 0.78, guardZ - gl * 0.48], size: [0.012, 0.012, gl * 0.52], round: 0.004, color: pal.trim, metal: 0.8, rough: 0.26,
      }));
    } else if (p.guardStyle === 'fork') {
      out.push(prim('guard', 'Forked Prongs', {
        shape: 'box', mirrorX: true, pos: [0.018, gs * 0.55, guardZ + 0.04], rot: [22, 0, 0],
        size: [0.01, gs * 0.5, 0.045], round: 0.005, color: pal.trim, metal: 0.85, rough: 0.24,
      }));
    }

    const bCenterZ = guardZ + bl * 0.5 + 0.015;
    out.push(prim('blade', 'Main Blade', {
      shape: 'box', pos: [0, bw * 0.22, bCenterZ], size: [bt, bw, bl * 0.5], round: Math.min(0.005, bt * 0.45),
      color: pal.metal, metal: 0.94, rough: 0.16, pattern: p.surfacePat || 'brushed', texScale: 8.0, emitColor: pal.glow,
    }));

    if (p.fullerCut) {
      out.push(prim('fuller', 'Fuller Groove Cut', {
        shape: 'box', op: 'smoothSub', scope: 'prev', smoothK: 0.006,
        pos: [0, bw * 0.35, guardZ + bl * 0.42], size: [bt * 2.2, bw * 0.28, bl * 0.32], round: 0.003,
        color: pal.body, metal: 0.5, rough: 0.4,
      }));
    }
    if (p.serrations) {
      out.push(prim('notch', 'Spine Vent Cut', {
        shape: 'cylinder', op: 'subtract', scope: 'prev', smoothK: 0.004,
        pos: [0, bw * 1.05, guardZ + bl * 0.32], rot: [0, 0, 90],
        size: [bw * 0.32, bt * 2.2, bw * 0.32], round: 0,
      }));
    }
    if ((p.edgeGlow || 0) > 0.05) {
      out.push(prim('edge', 'Plasma Mono-Edge', {
        shape: 'box', pos: [0, -bw * 0.85, bCenterZ + 0.01], size: [bt * 0.58, Math.max(0.005, bw * 0.22), bl * 0.49],
        round: 0.002, color: pal.body, metal: 0.2, rough: 0.12,
        emit: p.edgeGlow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    return out;
  },
  sockets(p) {
    const gl = p.gripLength || 0.24;
    const bl = p.bladeLength || 0.96;
    const bw = p.bladeWidth || 0.024;
    const guardZ = 0.08;
    return [
      { name: 'spine_mount', label: 'Blade Spine', bone: 0, slot: 5, pos: [0, bw * 1.25, guardZ + bl * 0.25], rot: [0, 0, 0], accepts: ['optic', 'underbarrel', 'any'] },
      { name: 'pommel_mount', label: 'Pommel End', bone: 0, slot: 5, pos: [0, 0, guardZ - gl - 0.05], rot: [0, 180, 0], accepts: ['muzzle', 'crest', 'any'] },
      { name: 'edge_tip', label: 'Blade Tip', bone: 0, slot: 5, pos: [0, bw * 0.1, guardZ + bl + 0.02], rot: [0, 0, 0], accepts: ['muzzle', 'any'] },
    ];
  },
};

// =====================================================================
// 2. FIREARM GRAMMAR (Pistols, SMGs, Shotguns, Assault Rifles, Railguns)
// =====================================================================
const FIREARM_STYLES = {
  pistol:   { barrelCount: '1', barrelLength: 0.22, barrelRadius: 0.018, recLength: 0.24, recHeight: 0.044, stockStyle: 'none', magStyle: 'internal', opticStyle: 'holo', muzzleStyle: 'comp', ventCuts: false, railGlow: 1.8 },
  smg:      { barrelCount: '1', barrelLength: 0.28, barrelRadius: 0.020, recLength: 0.32, recHeight: 0.054, stockStyle: 'compact', magStyle: 'straight', opticStyle: 'holo', muzzleStyle: 'suppressor', ventCuts: true, railGlow: 2.0 },
  shotgun:  { barrelCount: '2_side', barrelLength: 0.46, barrelRadius: 0.021, recLength: 0.42, recHeight: 0.058, stockStyle: 'tactical', magStyle: 'internal', opticStyle: 'iron', muzzleStyle: 'comp', ventCuts: false, railGlow: 2.2 },
  rifle:    { barrelCount: '1', barrelLength: 0.50, barrelRadius: 0.018, recLength: 0.44, recHeight: 0.056, stockStyle: 'tactical', magStyle: 'curved', opticStyle: 'scope', muzzleStyle: 'comp', ventCuts: true, railGlow: 2.0 },
  railgun:  { barrelCount: '2_vert', barrelLength: 0.64, barrelRadius: 0.016, recLength: 0.48, recHeight: 0.068, stockStyle: 'heavy', magStyle: 'drum', opticStyle: 'scope', muzzleStyle: 'rail_prongs', ventCuts: true, railGlow: 3.2 },
};

const GRAMMAR_FIREARM = {
  id: 'firearm',
  name: 'Cyber Firearm',
  category: 'weapon',
  defaultBone: 0,
  styles: Object.keys(FIREARM_STYLES),
  defaults: { style: 'shotgun', palette: 'amber', ...FIREARM_STYLES.shotgun, useClassTint: true },
  schema: [
    { key: 'style',        label: 'Weapon Class',  type: 'select', options: Object.keys(FIREARM_STYLES) },
    { key: 'palette',      label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'barrelCount',  label: 'Barrels',       type: 'select', options: ['1', '2_side', '2_vert', '3_tri'] },
    { key: 'barrelLength', label: 'Barrel Length', type: 'range', min: 0.14, max: 0.78, step: 0.02 },
    { key: 'barrelRadius', label: 'Barrel Bore',   type: 'range', min: 0.011, max: 0.032, step: 0.001 },
    { key: 'recLength',    label: 'Receiver Len',  type: 'range', min: 0.18, max: 0.62, step: 0.02 },
    { key: 'recHeight',    label: 'Receiver Hgt',  type: 'range', min: 0.032, max: 0.09, step: 0.002 },
    { key: 'stockStyle',   label: 'Stock',         type: 'select', options: ['none', 'compact', 'tactical', 'heavy'] },
    { key: 'magStyle',     label: 'Magazine',      type: 'select', options: ['internal', 'straight', 'curved', 'drum'] },
    { key: 'opticStyle',   label: 'Optic',         type: 'select', options: ['iron', 'holo', 'scope'] },
    { key: 'muzzleStyle',  label: 'Muzzle',        type: 'select', options: ['standard', 'suppressor', 'comp', 'rail_prongs'] },
    { key: 'ventCuts',     label: 'Cooling Vents (CSG)', type: 'toggle' },
    { key: 'surfacePat',   label: 'Body Texture',        type: 'select', options: ['carbon', 'panels', 'hex', 'worn', 'camo', 'circuit', 'hazard', 'none'] },
    { key: 'railGlow',     label: 'Charge Rail Glow', type: 'range', min: 0, max: 4.0, step: 0.1 },
    { key: 'useClassTint', label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(FIREARM_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const out = [];
    const rl = p.recLength || 0.36;
    const rh = p.recHeight || 0.056;
    const bl = p.barrelLength || 0.42;
    const br = p.barrelRadius || 0.019;
    const rw = Math.max(0.032, br * 1.9);

    // Pistol grip
    out.push(prim('grip', 'Pistol Grip', {
      shape: 'box', pos: [0, -0.055, -0.01], rot: [-16, 0, 0], size: [0.022, 0.068, 0.03], round: 0.008,
      color: pal.body, metal: 0.25, rough: 0.6, pattern: 'grip', texScale: 12.0,
    }));

    // Main Receiver
    const recZ = rl * 0.38;
    out.push(prim('receiver', 'Main Receiver', {
      shape: 'box', pos: [0, rh * 0.55, recZ], size: [rw, rh, rl * 0.5], round: 0.01,
      color: pal.body, metal: 0.72, rough: 0.32, pattern: p.surfacePat || 'carbon', texScale: 8.0, emitColor: pal.glow,
    }));
    if (p.ventCuts) {
      out.push(prim('vents', 'Side Vent Cut', {
        shape: 'box', op: 'smoothSub', scope: 'prev', smoothK: 0.006,
        pos: [0, rh * 0.6, recZ + rl * 0.22], size: [rw * 1.4, rh * 0.28, rl * 0.18], round: 0.004,
      }));
    }

    // Barrels
    const barZ = recZ + rl * 0.42 + bl * 0.5;
    if (p.barrelCount === '2_side') {
      out.push(prim('barrels', 'Twin Side Barrels', {
        shape: 'cylinder', mirrorX: true, pos: [br * 1.08, rh * 0.8, barZ], rot: [90, 0, 0],
        size: [br, bl * 0.5, br], round: 0.002, color: pal.metal, metal: 0.9, rough: 0.22,
      }));
    } else if (p.barrelCount === '2_vert') {
      out.push(prim('bar_top', 'Upper Rail Barrel', {
        shape: 'box', pos: [0, rh * 1.05, barZ], size: [br * 0.9, br * 0.75, bl * 0.5], round: 0.003, color: pal.metal, metal: 0.9, rough: 0.2,
      }));
      out.push(prim('bar_bot', 'Lower Rail Barrel', {
        shape: 'box', pos: [0, rh * 0.25, barZ], size: [br * 0.9, br * 0.75, bl * 0.5], round: 0.003, color: pal.metal, metal: 0.9, rough: 0.2,
      }));
    } else if (p.barrelCount === '3_tri') {
      out.push(prim('bar_top', 'Top Barrel', {
        shape: 'cylinder', pos: [0, rh * 1.05, barZ], rot: [90, 0, 0], size: [br * 0.8, bl * 0.5, br * 0.8], round: 0.002, color: pal.metal, metal: 0.92, rough: 0.2,
      }));
      out.push(prim('bar_side', 'Lower Twin Barrels', {
        shape: 'cylinder', mirrorX: true, pos: [br * 0.95, rh * 0.45, barZ], rot: [90, 0, 0], size: [br * 0.8, bl * 0.5, br * 0.8], round: 0.002, color: pal.metal, metal: 0.92, rough: 0.2,
      }));
    } else {
      out.push(prim('barrel', 'Main Barrel', {
        shape: 'cylinder', pos: [0, rh * 0.75, barZ], rot: [90, 0, 0], size: [br, bl * 0.5, br], round: 0.002, color: pal.metal, metal: 0.9, rough: 0.22,
      }));
    }

    // Muzzle attachment
    const tipZ = barZ + bl * 0.5;
    if (p.muzzleStyle === 'suppressor') {
      out.push(prim('muzzle', 'Suppressor Can', {
        shape: 'cylinder', pos: [0, rh * 0.75, tipZ + 0.075], rot: [90, 0, 0], size: [br * 1.45, 0.085, br * 1.45], round: 0.003, color: pal.trim, metal: 0.7, rough: 0.35,
      }));
    } else if (p.muzzleStyle === 'comp') {
      out.push(prim('muzzle', 'Muzzle Brake', {
        shape: 'box', pos: [0, rh * 0.75, tipZ + 0.03], size: [rw * 0.95, rh * 0.52, 0.04], round: 0.005, color: pal.trim, metal: 0.85, rough: 0.26,
      }));
    } else if (p.muzzleStyle === 'rail_prongs') {
      out.push(prim('muzzle', 'Rail Prongs', {
        shape: 'box', mirrorX: true, pos: [rw * 0.85, rh * 0.65, tipZ + 0.06], size: [0.009, rh * 0.58, 0.09], round: 0.003,
        color: pal.metal, metal: 0.88, rough: 0.2, emit: p.railGlow * 0.5, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }

    // Stock
    if (p.stockStyle !== 'none') {
      const sl = p.stockStyle === 'heavy' ? 0.28 : p.stockStyle === 'tactical' ? 0.24 : 0.16;
      const sh = p.stockStyle === 'heavy' ? rh * 1.25 : rh * 0.95;
      out.push(prim('stock', 'Shoulder Stock', {
        shape: 'box', pos: [0, rh * 0.22, recZ - rl * 0.5 - sl * 0.45], rot: [4, 0, 0],
        size: [rw * 0.78, sh, sl * 0.5], round: 0.01, color: pal.trim, metal: 0.45, rough: 0.45,
      }));
    }

    // Magazine
    if (p.magStyle === 'straight' || p.magStyle === 'curved') {
      out.push(prim('mag', 'Magazine', {
        shape: 'box', pos: [0, -0.05, recZ + rl * 0.16], rot: [p.magStyle === 'curved' ? 16 : 4, 0, 0],
        size: [rw * 0.56, 0.095, 0.032], round: 0.006, color: pal.trim, metal: 0.6, rough: 0.38,
      }));
    } else if (p.magStyle === 'drum') {
      out.push(prim('mag', 'Drum Magazine', {
        shape: 'cylinder', pos: [0, -0.04, recZ + rl * 0.12], rot: [90, 0, 0],
        size: [0.072, 0.042, 0.072], round: 0.008, color: pal.trim, metal: 0.65, rough: 0.35,
      }));
    }

    // Optic
    if (p.opticStyle === 'holo') {
      out.push(prim('optic', 'Holo Red-Dot', {
        shape: 'box', pos: [0, rh * 1.85, recZ], size: [0.022, 0.024, 0.048], round: 0.005, color: pal.trim, metal: 0.7, rough: 0.28,
      }));
      out.push(prim('optic_cut', 'Optic Window', {
        shape: 'box', op: 'subtract', scope: 'prev', pos: [0, rh * 1.88, recZ], size: [0.015, 0.016, 0.06], round: 0.002,
      }));
    } else if (p.opticStyle === 'scope') {
      out.push(prim('optic', 'Sniper Scope', {
        shape: 'cylinder', pos: [0, rh * 2.0, recZ + 0.02], rot: [90, 0, 0], size: [0.024, 0.12, 0.024], round: 0.004, color: pal.trim, metal: 0.8, rough: 0.24,
      }));
    }

    // Glow Charge Rail
    if ((p.railGlow || 0) > 0.05) {
      out.push(prim('rail', 'Energy Charge Rail', {
        shape: 'box', pos: [0, rh * 1.62, recZ + rl * 0.32], size: [0.012, 0.011, (rl + bl) * 0.35], round: 0.004,
        color: pal.body, metal: 0.2, rough: 0.15, emit: p.railGlow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    return out;
  },
  sockets(p) {
    const rl = p.recLength || 0.36;
    const rh = p.recHeight || 0.056;
    const bl = p.barrelLength || 0.42;
    const recZ = rl * 0.38;
    const barZ = recZ + rl * 0.42 + bl * 0.5;
    const tipZ = barZ + bl * 0.5;
    return [
      { name: 'top_rail', label: 'Top Picatinny Rail', bone: 0, slot: 5, pos: [0, rh * 1.62, recZ], rot: [0, 0, 0], accepts: ['optic'] },
      { name: 'muzzle', label: 'Barrel Muzzle', bone: 0, slot: 5, pos: [0, rh * 0.75, tipZ], rot: [0, 0, 0], accepts: ['muzzle', 'underbarrel'] },
      { name: 'underbarrel', label: 'Underbarrel Rail', bone: 0, slot: 5, pos: [0, rh * 0.02, recZ + rl * 0.48 + bl * 0.22], rot: [0, 0, 0], accepts: ['underbarrel'] },
      { name: 'mag_well', label: 'Magazine Well', bone: 0, slot: 5, pos: [0, -0.008, recZ + rl * 0.14], rot: [0, 0, 0], accepts: ['mag'] },
    ];
  },
};

// =====================================================================
// 3. HEAVY MELEE GRAMMAR (Thermal Axe, Grav Maul, Stun Baton, Halberd)
// =====================================================================
const HEAVY_STYLES = {
  thermal_axe: { shaftLength: 0.90, shaftRadius: 0.022, headStyle: 'axe', headScale: 1.0, doubleSided: false, coreGlow: 2.8 },
  grav_maul:   { shaftLength: 1.02, shaftRadius: 0.028, headStyle: 'maul', headScale: 1.15, doubleSided: true, coreGlow: 2.6 },
  stun_baton:  { shaftLength: 0.72, shaftRadius: 0.028, headStyle: 'baton', headScale: 0.85, doubleSided: false, coreGlow: 3.0 },
  halberd:     { shaftLength: 1.15, shaftRadius: 0.022, headStyle: 'axe', headScale: 1.05, doubleSided: true, coreGlow: 2.4 },
};

const GRAMMAR_HEAVY = {
  id: 'heavy_melee',
  name: 'Heavy Melee',
  category: 'weapon',
  defaultBone: 0,
  styles: Object.keys(HEAVY_STYLES),
  defaults: { style: 'thermal_axe', palette: 'amber', ...HEAVY_STYLES.thermal_axe, useClassTint: true },
  schema: [
    { key: 'style',       label: 'Style Preset',  type: 'select', options: Object.keys(HEAVY_STYLES) },
    { key: 'palette',     label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'shaftLength', label: 'Shaft Length',  type: 'range', min: 0.50, max: 1.30, step: 0.02 },
    { key: 'shaftRadius', label: 'Shaft Radius',  type: 'range', min: 0.014, max: 0.042, step: 0.002 },
    { key: 'headStyle',   label: 'Head Type',     type: 'select', options: ['axe', 'maul', 'baton'] },
    { key: 'headScale',   label: 'Head Scale',    type: 'range', min: 0.6, max: 1.6, step: 0.05 },
    { key: 'doubleSided', label: 'Double-Sided',  type: 'toggle' },
    { key: 'coreGlow',    label: 'Energy Glow',   type: 'range', min: 0, max: 4.0, step: 0.1 },
    { key: 'useClassTint',label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(HEAVY_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const sl = p.shaftLength || 0.9;
    const sr = p.shaftRadius || 0.024;
    const hs = p.headScale || 1.0;
    const headZ = sl * 0.72;
    const out = [
      prim('shaft', 'Reinforced Haft', {
        shape: 'capsule', pos: [0, 0, sl * 0.34], rot: [90, 0, 0], size: [sr, sl * 0.5, sr], round: 0,
        color: pal.body, metal: 0.65, rough: 0.35,
      }),
    ];
    if (p.headStyle === 'axe') {
      out.push(prim('axe_head', 'Thermal Axe Blade', {
        shape: 'box', mirrorX: !!p.doubleSided, pos: [0.09 * hs, 0, headZ], rot: [0, 12, 0],
        size: [0.09 * hs, 0.016, 0.11 * hs], round: 0.008, color: pal.metal, metal: 0.88, rough: 0.22,
      }));
      out.push(prim('axe_edge', 'Superheated Edge', {
        shape: 'box', mirrorX: !!p.doubleSided, pos: [0.175 * hs, 0, headZ], rot: [0, 12, 0],
        size: [0.012 * hs, 0.009, 0.105 * hs], round: 0.004, color: pal.body, metal: 0.2, rough: 0.15,
        emit: p.coreGlow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else if (p.headStyle === 'maul') {
      out.push(prim('maul_head', 'Kinetic Hammer Block', {
        shape: 'box', pos: [0, 0, headZ], size: [0.14 * hs, 0.075 * hs, 0.08 * hs], round: 0.018,
        color: pal.trim, metal: 0.85, rough: 0.26,
      }));
      out.push(prim('maul_core', 'Grav-Core Ring', {
        shape: 'torus', pos: [0, 0, headZ], rot: [0, 0, 90], size: [0.088 * hs, 0.016 * hs, 0.016], round: 0,
        color: pal.body, metal: 0.3, rough: 0.15, emit: p.coreGlow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else {
      out.push(prim('coil', 'Shock Emitter Coils', {
        shape: 'cylinder', pos: [0, 0, headZ - 0.05], rot: [90, 0, 0], size: [sr * 1.38, 0.18 * hs, sr * 1.38], round: 0.006,
        color: pal.trim, metal: 0.75, rough: 0.25, emit: p.coreGlow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    return out;
  },
  sockets(p) {
    const sl = p.shaftLength || 0.9;
    const hs = p.headScale || 1.0;
    const headZ = sl * 0.72;
    return [
      { name: 'head_top', label: 'Weapon Crown', bone: 0, slot: 5, pos: [0, 0, headZ + 0.11 * hs], rot: [0, 0, 0], accepts: ['muzzle', 'underbarrel', 'any'] },
      { name: 'pommel_mount', label: 'Haft End', bone: 0, slot: 5, pos: [0, 0, -sl * 0.18], rot: [0, 180, 0], accepts: ['muzzle', 'crest', 'any'] },
    ];
  },
};

// =====================================================================
// 4. HELMET / HEADGEAR GRAMMAR (Visors, Tactical Helmets, Oni Masks, Hoods, Halos)
// =====================================================================
const HELMET_STYLES = {
  visor:      { shellStyle: 'visor_only', width: 0.135, height: 0.04, visorCut: false, crestStyle: 'none', jawGuard: false, glow: 2.6 },
  helmet:     { shellStyle: 'full', width: 0.142, height: 0.13, visorCut: true, crestStyle: 'mohawk', jawGuard: true, glow: 2.2 },
  oni_mask:   { shellStyle: 'full', width: 0.138, height: 0.125, visorCut: true, crestStyle: 'horns', jawGuard: true, glow: 2.8 },
  hood:       { shellStyle: 'hood', width: 0.16, height: 0.155, visorCut: true, crestStyle: 'none', jawGuard: false, glow: 2.2 },
  halo:       { shellStyle: 'halo', width: 0.175, height: 0.022, visorCut: false, crestStyle: 'antennas', jawGuard: false, glow: 3.0 },
  rebreather: { shellStyle: 'mask', width: 0.085, height: 0.052, visorCut: false, crestStyle: 'none', jawGuard: true, glow: 1.8 },
};

const GRAMMAR_HELMET = {
  id: 'helmet',
  name: 'Helmet / Headgear',
  category: 'gear',
  defaultBone: 3, // head
  styles: Object.keys(HELMET_STYLES),
  defaults: { style: 'helmet', palette: 'cyan', ...HELMET_STYLES.helmet, useClassTint: true },
  schema: [
    { key: 'style',       label: 'Headgear Type', type: 'select', options: Object.keys(HELMET_STYLES) },
    { key: 'palette',     label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'shellStyle',  label: 'Shell Base',    type: 'select', options: ['full', 'visor_only', 'hood', 'halo', 'mask'] },
    { key: 'width',       label: 'Width',         type: 'range', min: 0.07, max: 0.22, step: 0.005 },
    { key: 'height',      label: 'Height',        type: 'range', min: 0.02, max: 0.20, step: 0.005 },
    { key: 'visorCut',    label: 'Recessed Visor (CSG)', type: 'toggle' },
    { key: 'crestStyle',  label: 'Crest / Horns', type: 'select', options: ['none', 'mohawk', 'horns', 'antennas', 'crown'] },
    { key: 'jawGuard',    label: 'Armored Jaw',   type: 'toggle' },
    { key: 'glow',        label: 'Visor Glow',    type: 'range', min: 0, max: 4.0, step: 0.1 },
    { key: 'useClassTint',label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(HELMET_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const w = p.width || 0.14;
    const h = p.height || 0.13;
    const out = [];
    if (p.shellStyle === 'visor_only') {
      out.push(prim('visor_band', 'Wrap Cyber Visor', {
        bone: 3, slot: 1, shape: 'box', pos: [0, 0.02, 0.09], size: [w, h, 0.075], round: 0.015,
        color: pal.body, metal: 0.4, rough: 0.14, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else if (p.shellStyle === 'halo') {
      out.push(prim('halo_ring', 'Neural Halo', {
        bone: 3, slot: 1, shape: 'torus', pos: [0, 0.10, 0], size: [w, h, h], round: 0,
        color: pal.body, metal: 0.5, rough: 0.18, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else if (p.shellStyle === 'mask') {
      out.push(prim('resp_core', 'Rebreather Core', {
        bone: 3, slot: 1, shape: 'box', pos: [0, -0.06, 0.11], size: [w, h, 0.055], round: 0.018, color: pal.trim, metal: 0.7, rough: 0.3,
      }));
      out.push(prim('resp_cans', 'Twin Filter Pods', {
        bone: 3, slot: 1, shape: 'sphere', mirrorX: true, pos: [w * 1.05, -0.07, 0.11], size: [0.042, 0.042, 0.042], round: 0,
        color: pal.body, metal: 0.6, rough: 0.28, emit: p.glow * 0.7, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else {
      out.push(prim('shell', p.shellStyle === 'hood' ? 'Armored Cowl' : 'Helmet Shell', {
        bone: 3, slot: 1, shape: 'box', pos: [0, 0.04, p.shellStyle === 'hood' ? -0.02 : 0], size: [w, h, w * 1.04], round: 0.045,
        color: pal.body, metal: p.shellStyle === 'hood' ? 0.3 : 0.75, rough: 0.28,
      }));
      if (p.visorCut) {
        out.push(prim('visor_cut', 'Visor Recess Cut', {
          bone: 3, slot: 1, shape: 'box', op: 'smoothSub', scope: 'prev', smoothK: 0.01,
          pos: [0, 0.025, w * 0.85], size: [w * 0.88, 0.032, 0.055], round: 0.008,
        }));
      }
      out.push(prim('visor_glow', 'Optic Strip', {
        bone: 3, slot: 1, shape: 'box', pos: [0, 0.025, w * 0.72], size: [w * 0.78, 0.022, 0.03], round: 0.008,
        color: pal.body, metal: 0.2, rough: 0.12, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    if (p.jawGuard) {
      out.push(prim('jaw', 'Armored Jawplate', {
        bone: 3, slot: 1, shape: 'box', pos: [0, -0.065, 0.085], size: [w * 0.68, 0.042, 0.065], round: 0.015,
        color: pal.trim, metal: 0.78, rough: 0.28,
      }));
    }
    if (p.crestStyle === 'mohawk') {
      out.push(prim('crest', 'Sensor Fin Crest', {
        bone: 3, slot: 1, shape: 'box', pos: [0, h + 0.05, -0.01], size: [0.016, 0.055, w * 0.95], round: 0.008,
        color: pal.trim, metal: 0.8, rough: 0.25, emit: p.glow * 0.6, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else if (p.crestStyle === 'horns') {
      out.push(prim('horns', 'Oni Cyber Horns', {
        bone: 3, slot: 1, shape: 'capsule', mirrorX: true, pos: [w * 0.72, h + 0.03, 0.02], rot: [-26, 0, -34],
        size: [0.018, 0.095, 0.018], round: 0, color: pal.trim, metal: 0.6, rough: 0.22,
        emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    } else if (p.crestStyle === 'antennas') {
      out.push(prim('ant', 'Twin Ear Antennas', {
        bone: 3, slot: 1, shape: 'capsule', mirrorX: true, pos: [w * 0.95, h + 0.04, -0.02], rot: [-14, 0, -8],
        size: [0.011, 0.11, 0.011], round: 0, color: pal.metal, metal: 0.85, rough: 0.22,
      }));
    } else if (p.crestStyle === 'crown') {
      out.push(prim('crown', 'Data Crown', {
        bone: 3, slot: 1, shape: 'torus', pos: [0, h + 0.045, 0], size: [w * 0.85, 0.016, 0.016], round: 0,
        color: pal.metal, metal: 0.8, rough: 0.2, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    return out;
  },
  sockets(p) {
    const w = p.width || 0.14;
    const h = p.height || 0.13;
    return [
      { name: 'crest_mount', label: 'Helmet Crown', bone: 3, slot: 1, pos: [0, h + 0.04, 0], rot: [0, 0, 0], accepts: ['crest', 'optic'] },
      { name: 'side_sensor', label: 'Temple Rail', bone: 3, slot: 1, pos: [w + 0.01, 0.03, 0.02], rot: [0, 0, -90], scale: 0.65, accepts: ['optic', 'crest'] },
    ];
  },
};

// =====================================================================
// 5. ARMOR & SHIELD GRAMMAR (Jackets, Trench Coats, Exo-Rigs, Shields)
// =====================================================================
const ARMOR_STYLES = {
  jacket:   { kind: 'chest', bulk: 1.0, shoulderStyle: 'none', coatTail: 0.0, packStyle: 'none', glow: 1.6 },
  trench:   { kind: 'chest', bulk: 1.05, shoulderStyle: 'none', coatTail: 0.34, packStyle: 'none', glow: 1.6 },
  exo_rig:  { kind: 'chest', bulk: 1.22, shoulderStyle: 'heavy', coatTail: 0.0, packStyle: 'thrusters', glow: 2.2 },
  riot:     { kind: 'shield', bulk: 1.0, shoulderStyle: 'none', coatTail: 0.0, packStyle: 'none', glow: 2.0 },
  buckler:  { kind: 'buckler', bulk: 1.0, shoulderStyle: 'none', coatTail: 0.0, packStyle: 'none', glow: 2.4 },
};

const GRAMMAR_ARMOR = {
  id: 'armor',
  name: 'Armor / Shield',
  category: 'gear',
  defaultBone: 2, // torso
  styles: Object.keys(ARMOR_STYLES),
  defaults: { style: 'exo_rig', palette: 'emerald', ...ARMOR_STYLES.exo_rig, useClassTint: true },
  schema: [
    { key: 'style',         label: 'Armor Preset', type: 'select', options: Object.keys(ARMOR_STYLES) },
    { key: 'palette',       label: 'Color Palette',type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'kind',          label: 'Slot Type',    type: 'select', options: ['chest', 'shield', 'buckler'] },
    { key: 'bulk',          label: 'Armor Bulk',   type: 'range', min: 0.8, max: 1.45, step: 0.04 },
    { key: 'shoulderStyle', label: 'Pauldrons',    type: 'select', options: ['none', 'samurai', 'heavy', 'med_pod'] },
    { key: 'coatTail',      label: 'Coat Tail Len',type: 'range', min: 0.0, max: 0.45, step: 0.03 },
    { key: 'packStyle',     label: 'Back Pack',    type: 'select', options: ['none', 'rig', 'thrusters'] },
    { key: 'glow',          label: 'Trim Glow',    type: 'range', min: 0, max: 3.5, step: 0.1 },
    { key: 'useClassTint',  label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(ARMOR_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const b = p.bulk || 1.0;
    const out = [];
    if (p.kind === 'shield') {
      out.push(prim('shield_body', 'Riot Shield Plate', {
        bone: 6, slot: 6, shape: 'box', pos: [-0.07, 0.16, 0.10], size: [0.028 * b, 0.36 * b, 0.21 * b], round: 0.018,
        color: pal.body, metal: 0.72, rough: 0.32,
      }));
      out.push(prim('shield_win', 'Viewport Cutout', {
        bone: 6, slot: 6, shape: 'box', op: 'subtract', scope: 'prev', pos: [-0.07, 0.34, 0.10], size: [0.06, 0.05, 0.12 * b], round: 0.006,
      }));
      out.push(prim('shield_trim', 'Shield Glow Bar', {
        bone: 6, slot: 6, shape: 'box', pos: [-0.09, 0.25, 0.10], size: [0.01, 0.022, 0.18 * b], round: 0.004,
        color: pal.body, metal: 0.2, rough: 0.15, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
      return out;
    }
    if (p.kind === 'buckler') {
      out.push(prim('buckler', 'Holo Buckler Disc', {
        bone: 6, slot: 6, shape: 'cylinder', pos: [-0.08, 0.12, 0.06], rot: [0, 0, 90], size: [0.22 * b, 0.02, 0.22 * b], round: 0.006,
        color: pal.trim, metal: 0.78, rough: 0.24,
      }));
      out.push(prim('buckler_ring', 'Emitter Ring', {
        bone: 6, slot: 6, shape: 'torus', pos: [-0.10, 0.12, 0.06], rot: [0, 0, 90], size: [0.16 * b, 0.014, 0.014], round: 0,
        color: pal.body, metal: 0.2, rough: 0.15, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
      return out;
    }
    out.push(prim('chest_armor', 'Armored Cuirass', {
      bone: 2, slot: 2, shape: 'box', pos: [0, 0.01, 0.01], size: [0.215 * b, 0.20, 0.155 * b], round: 0.04,
      color: pal.body, metal: 0.72, rough: 0.32,
    }));
    out.push(prim('lapel', 'Neon Seam Strips', {
      bone: 2, slot: 2, shape: 'box', mirrorX: true, pos: [0.085 * b, 0.02, 0.16 * b], size: [0.014, 0.14, 0.012], round: 0.004,
      color: pal.body, metal: 0.2, rough: 0.15, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
    }));
    if (p.shoulderStyle === 'samurai') {
      out.push(prim('pauldrons', 'Layered Pauldrons', {
        bone: 2, slot: 2, shape: 'box', mirrorX: true, pos: [0.30 * b, 0.18, 0], rot: [0, 0, -16], size: [0.11, 0.042, 0.13], round: 0.016,
        color: pal.trim, metal: 0.8, rough: 0.26,
      }));
    } else if (p.shoulderStyle === 'heavy') {
      out.push(prim('pauldrons', 'Heavy Exo Pauldrons', {
        bone: 2, slot: 2, shape: 'box', mirrorX: true, pos: [0.32 * b, 0.18, 0], size: [0.12 * b, 0.085, 0.14], round: 0.03,
        color: pal.metal, metal: 0.85, rough: 0.26,
      }));
    } else if (p.shoulderStyle === 'med_pod') {
      out.push(prim('medpod', 'Shoulder Scanner Pod', {
        bone: 2, slot: 2, shape: 'box', pos: [-0.31 * b, 0.26, 0.02], size: [0.075, 0.065, 0.09], round: 0.018,
        color: pal.trim, metal: 0.65, rough: 0.28, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    if ((p.coatTail || 0) > 0.04) {
      out.push(prim('coat', 'Armored Coat Tail', {
        bone: 1, slot: 2, shape: 'box', pos: [0, -p.coatTail * 0.72, -0.15], rot: [7, 0, 0],
        size: [0.22 * b, p.coatTail, 0.032], round: 0.014, color: pal.body, metal: 0.25, rough: 0.48,
      }));
    }
    if (p.packStyle === 'rig') {
      out.push(prim('pack', 'Tactical Power Pack', {
        bone: 2, slot: 2, shape: 'box', pos: [0, -0.02, -0.23 * b], size: [0.18, 0.22, 0.095], round: 0.025, color: pal.trim, metal: 0.7, rough: 0.34,
      }));
    } else if (p.packStyle === 'thrusters') {
      out.push(prim('thrusters', 'Twin Jump Thrusters', {
        bone: 2, slot: 2, shape: 'cylinder', mirrorX: true, pos: [0.11, 0.02, -0.22 * b], rot: [12, 0, 0], size: [0.062, 0.16, 0.062], round: 0.01,
        color: pal.metal, metal: 0.85, rough: 0.25,
      }));
      out.push(prim('nozzles', 'Thruster Glow', {
        bone: 2, slot: 2, shape: 'sphere', mirrorX: true, pos: [0.11, -0.14, -0.25 * b], size: [0.045, 0.045, 0.045], round: 0,
        color: pal.body, metal: 0.2, rough: 0.15, emit: p.glow * 1.2, emitColor: pal.glow, useClassTint: !!p.useClassTint,
      }));
    }
    return out;
  },
  sockets(p) {
    const b = p.bulk || 1.0;
    if (p.kind === 'shield' || p.kind === 'buckler') {
      return [
        { name: 'shield_front', label: 'Shield Front Mount', bone: 6, slot: 6, pos: [-0.11, 0.18, 0.10], rot: [0, -90, 0], scale: 0.7, accepts: ['optic', 'underbarrel', 'roof_mount'] },
      ];
    }
    return [
      { name: 'back_mount', label: 'Back Hardpoint', bone: 2, slot: 2, pos: [0, 0.0, -0.17 * b], rot: [0, 0, 0], accepts: ['back_mount', 'roof_mount'] },
      { name: 'shoulder_mount', label: 'Shoulder Hardpoint', bone: 2, slot: 2, pos: [-0.34 * b, 0.24, 0.0], rot: [0, 0, 0], accepts: ['shoulder_mount', 'optic'] },
    ];
  },
};

// =====================================================================
// 6. STREET PROP GRAMMAR (Cars, Vending Machines, Terminals, Benches, Pods)
// =====================================================================
const PROP_STYLES = {
  car:      { kind: 'car', width: 0.92, height: 0.62, depth: 1.95, bayCut: false, trimGlow: 2.6 },
  vending:  { kind: 'vending', width: 0.56, height: 1.05, depth: 0.42, bayCut: true, trimGlow: 2.4 },
  terminal: { kind: 'terminal', width: 0.48, height: 0.85, depth: 0.36, bayCut: false, trimGlow: 2.6 },
  bench:    { kind: 'bench', width: 1.10, height: 0.48, depth: 0.38, bayCut: false, trimGlow: 2.0 },
  crate:    { kind: 'crate', width: 0.48, height: 0.42, depth: 0.48, bayCut: true, trimGlow: 1.8 },
  pod:      { kind: 'pod', width: 0.46, height: 1.12, depth: 0.46, bayCut: false, trimGlow: 2.4 },
};

const GRAMMAR_PROP = {
  id: 'prop',
  name: 'Street Prop',
  category: 'prop',
  defaultBone: 0,
  styles: Object.keys(PROP_STYLES),
  defaults: { style: 'vending', palette: 'cyan', ...PROP_STYLES.vending },
  schema: [
    { key: 'style',    label: 'Prop Type',     type: 'select', options: Object.keys(PROP_STYLES) },
    { key: 'palette',  label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'kind',     label: 'Archetype',     type: 'select', options: ['car', 'vending', 'terminal', 'bench', 'crate', 'pod'] },
    { key: 'width',    label: 'Half-Width X',  type: 'range', min: 0.25, max: 1.4, step: 0.02 },
    { key: 'height',   label: 'Half-Height Y', type: 'range', min: 0.25, max: 1.5, step: 0.02 },
    { key: 'depth',    label: 'Half-Depth Z',  type: 'range', min: 0.20, max: 2.4, step: 0.02 },
    { key: 'bayCut',   label: 'Recessed Bay (CSG)', type: 'toggle' },
    { key: 'trimGlow', label: 'Neon Trim Glow',type: 'range', min: 0, max: 4.0, step: 0.1 },
  ],
  applyStyle(params, style) { return { ...params, style, ...(PROP_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const w = p.width || 0.56, h = p.height || 1.0, d = p.depth || 0.42;
    const out = [];
    if (p.kind === 'car') {
      out.push(prim('chassis', 'Wedge Chassis', { shape: 'box', slot: 0, pos: [0, -h * 0.12, 0], size: [w, h * 0.44, d], round: 0.12, color: pal.body, metal: 0.8, rough: 0.24 }));
      out.push(prim('cabin', 'Cockpit Cabin', { shape: 'box', slot: 0, pos: [0, h * 0.42, -d * 0.08], size: [w * 0.8, h * 0.36, d * 0.48], round: 0.10, color: pal.trim, metal: 0.55, rough: 0.18 }));
      out.push(prim('wheels_f', 'Front Wheels', { shape: 'cylinder', mirrorX: true, slot: 0, pos: [w * 0.92, -h * 0.46, d * 0.62], rot: [0, 0, 90], size: [h * 0.48, 0.16, h * 0.48], round: 0.02, color: [0.05, 0.05, 0.06], metal: 0.3, rough: 0.6 }));
      out.push(prim('wheels_r', 'Rear Wheels', { shape: 'cylinder', mirrorX: true, slot: 0, pos: [w * 0.92, -h * 0.46, -d * 0.62], rot: [0, 0, 90], size: [h * 0.48, 0.16, h * 0.48], round: 0.02, color: [0.05, 0.05, 0.06], metal: 0.3, rough: 0.6 }));
      out.push(prim('headlights', 'Neon Lightbar', { shape: 'box', slot: 7, pos: [0, -h * 0.05, d + 0.01], size: [w * 0.78, 0.045, 0.025], round: 0.01, color: pal.body, emit: p.trimGlow, emitColor: pal.glow }));
      out.push(prim('taillights', 'Tail Lightbar', { shape: 'box', slot: 7, pos: [0, -h * 0.02, -d - 0.01], size: [w * 0.82, 0.045, 0.025], round: 0.01, color: pal.body, emit: p.trimGlow, emitColor: [1.0, 0.12, 0.25] }));
    } else if (p.kind === 'vending') {
      out.push(prim('cabinet', 'Cabinet Body', { shape: 'box', slot: 0, pos: [0, 0, 0], size: [w, h, d], round: 0.04, color: pal.body, metal: 0.6, rough: 0.32 }));
      if (p.bayCut) {
        out.push(prim('bay', 'Dispenser Bay Cut', { shape: 'box', op: 'smoothSub', scope: 'prev', smoothK: 0.02, pos: [0, -h * 0.56, d * 0.9], size: [w * 0.68, h * 0.18, d * 0.28], round: 0.015 }));
      }
      out.push(prim('screen', 'Front Holo Display', { shape: 'box', slot: 7, pos: [0, h * 0.18, d + 0.008], size: [w * 0.76, h * 0.48, 0.018], round: 0.008, color: pal.body, emit: p.trimGlow, emitColor: pal.glow }));
    } else if (p.kind === 'terminal') {
      out.push(prim('pedestal', 'Terminal Base', { shape: 'box', slot: 0, pos: [0, -h * 0.3, 0], size: [w, h * 0.7, d], round: 0.03, color: pal.body, metal: 0.65, rough: 0.32 }));
      out.push(prim('display', 'Angled Screen', { shape: 'box', slot: 7, pos: [0, h * 0.55, -d * 0.08], rot: [-20, 0, 0], size: [w * 0.92, h * 0.38, 0.045], round: 0.016, color: pal.trim, metal: 0.5, rough: 0.2, emit: p.trimGlow, emitColor: pal.glow }));
    } else if (p.kind === 'bench') {
      out.push(prim('seat', 'Seat Slab', { shape: 'box', slot: 0, pos: [0, -h * 0.08, d * 0.06], size: [w, 0.065, d * 0.85], round: 0.02, color: pal.trim, metal: 0.55, rough: 0.36 }));
      out.push(prim('back', 'Backrest', { shape: 'box', slot: 0, pos: [0, h * 0.52, -d * 0.74], size: [w, h * 0.44, 0.055], round: 0.02, color: pal.body, metal: 0.6, rough: 0.34 }));
      out.push(prim('legs', 'End Supports', { shape: 'box', mirrorX: true, slot: 0, pos: [w * 0.84, -h * 0.54, 0], size: [0.075, h * 0.46, d * 0.78], round: 0.02, color: pal.metal, metal: 0.8, rough: 0.28 }));
      out.push(prim('strip', 'Under-Seat Neon', { shape: 'box', slot: 7, pos: [0, -h * 0.16, d * 0.86], size: [w * 0.85, 0.02, 0.02], round: 0.005, color: pal.body, emit: p.trimGlow, emitColor: pal.glow }));
    } else if (p.kind === 'pod') {
      out.push(prim('base', 'Pod Base', { shape: 'cylinder', slot: 0, pos: [0, -h * 0.82, 0], size: [w, h * 0.18, w], round: 0.02, color: pal.trim, metal: 0.75, rough: 0.28 }));
      out.push(prim('cap', 'Pod Top Cap', { shape: 'cylinder', slot: 0, pos: [0, h * 0.82, 0], size: [w, h * 0.18, w], round: 0.02, color: pal.trim, metal: 0.75, rough: 0.28 }));
      out.push(prim('tube', 'Cryo Core Cylinder', { shape: 'cylinder', slot: 7, pos: [0, 0, 0], size: [w * 0.72, h * 0.68, w * 0.72], round: 0.01, color: pal.body, metal: 0.2, rough: 0.12, emit: p.trimGlow, emitColor: pal.glow }));
    } else {
      out.push(prim('crate', 'Armored Crate', { shape: 'box', slot: 0, pos: [0, 0, 0], size: [w, h, d], round: 0.025, color: pal.body, metal: 0.65, rough: 0.38 }));
      if (p.bayCut) {
        out.push(prim('recess', 'Panel Groove Cut', { shape: 'box', op: 'smoothSub', scope: 'prev', smoothK: 0.015, pos: [0, 0, d * 0.94], size: [w * 0.68, h * 0.56, 0.06], round: 0.01 }));
      }
      out.push(prim('latch', 'Status Latch', { shape: 'box', slot: 7, pos: [0, h * 0.25, d * 0.94], size: [w * 0.3, 0.032, 0.025], round: 0.008, color: pal.body, emit: p.trimGlow, emitColor: pal.glow }));
    }
    return out;
  },
  sockets(p) {
    const w = p.width || 0.56, h = p.height || 1.0, d = p.depth || 0.42;
    if (p.kind === 'car') {
      return [
        { name: 'roof_mount', label: 'Cabin Roof Mount', bone: 0, slot: 0, pos: [0, h * 0.78, -d * 0.08], rot: [0, 0, 0], scale: 1.25, accepts: ['roof_mount', 'surface_top'] },
        { name: 'hood_mount', label: 'Front Hood Mount', bone: 0, slot: 0, pos: [0, h * 0.32, d * 0.62], rot: [0, 0, 0], scale: 0.9, accepts: ['roof_mount', 'optic'] },
      ];
    }
    return [
      { name: 'surface_top', label: 'Top Surface', bone: 0, slot: 0, pos: [0, h, 0], rot: [0, 0, 0], accepts: ['surface_top', 'roof_mount', 'shoulder_mount'] },
      { name: 'front_mount', label: 'Front Panel', bone: 0, slot: 0, pos: [0, h * 0.2, d], rot: [0, 0, 0], scale: 0.85, accepts: ['optic', 'roof_mount'] },
    ];
  },
};

// =====================================================================
// 7. CHARACTER / MECH GRAMMAR (Cyber Humanoid, Juggernaut, Drone, Spider)
// =====================================================================
const CHAR_STYLES = {
  humanoid:   { archetype: 'humanoid', bulk: 1.0, shoulderStyle: 'samurai', headKit: 'visor', backKit: 'scabbard', glow: 2.2 },
  juggernaut: { archetype: 'humanoid', bulk: 1.38, shoulderStyle: 'heavy', headKit: 'horns', backKit: 'pack', glow: 2.8 },
  drone:      { archetype: 'drone', bulk: 1.0, shoulderStyle: 'none', headKit: 'visor', backKit: 'none', glow: 2.6 },
  spider:     { archetype: 'spider', bulk: 1.0, shoulderStyle: 'none', headKit: 'visor', backKit: 'none', glow: 2.4 },
};

const GRAMMAR_CHARACTER = {
  id: 'character',
  name: 'Character / Mech',
  category: 'enemy',
  defaultBone: 2,
  styles: Object.keys(CHAR_STYLES),
  defaults: { style: 'juggernaut', palette: 'crimson', ...CHAR_STYLES.juggernaut, useClassTint: false },
  schema: [
    { key: 'style',         label: 'Archetype Preset', type: 'select', options: Object.keys(CHAR_STYLES) },
    { key: 'palette',       label: 'Color Palette',    type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'archetype',     label: 'Body Plan',        type: 'select', options: ['humanoid', 'drone', 'spider'] },
    { key: 'bulk',          label: 'Scale / Bulk',     type: 'range', min: 0.75, max: 1.6, step: 0.04 },
    { key: 'shoulderStyle', label: 'Pauldrons',        type: 'select', options: ['none', 'samurai', 'heavy'] },
    { key: 'headKit',       label: 'Head Accessory',   type: 'select', options: ['visor', 'horns', 'halo', 'hat'] },
    { key: 'backKit',       label: 'Back Kit',         type: 'select', options: ['none', 'scabbard', 'pack', 'cape'] },
    { key: 'glow',          label: 'Accent Glow',      type: 'range', min: 0, max: 4.0, step: 0.1 },
    { key: 'useClassTint',  label: 'Auto Class Tint',  type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(CHAR_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const b = p.bulk || 1.0;
    if (p.archetype === 'drone') {
      return [
        prim('core', 'Drone Core Sphere', { bone: 0, slot: 0, shape: 'sphere', pos: [0, 1.48, 0], size: [0.30 * b, 0.30 * b, 0.30 * b], round: 0, color: pal.body, metal: 0.78, rough: 0.26 }),
        prim('ring', 'Rotor Halo Ring', { bone: 0, slot: 7, shape: 'torus', pos: [0, 1.48, 0], size: [0.55 * b, 0.045 * b, 0.045], round: 0, color: pal.trim, metal: 0.6, rough: 0.25, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint }),
        prim('eye', 'Scanner Eye', { bone: 0, slot: 1, shape: 'sphere', pos: [0, 1.48, 0.27 * b], size: [0.10 * b, 0.08 * b, 0.06 * b], round: 0, color: pal.body, emit: p.glow * 1.3, emitColor: pal.glow, useClassTint: !!p.useClassTint }),
        prim('gun', 'Underslung Turret', { bone: 0, slot: 5, shape: 'capsule', pos: [0, 1.12, 0.05], size: [0.042 * b, 0.14 * b, 0.042], round: 0, color: pal.metal, metal: 0.85, rough: 0.25 }),
      ];
    }
    if (p.archetype === 'spider') {
      const out = [
        prim('body', 'Armored Carapace', { bone: 0, slot: 0, shape: 'box', pos: [0, 0.44, 0], size: [0.38 * b, 0.22 * b, 0.56 * b], round: 0.14, color: pal.body, metal: 0.75, rough: 0.28 }),
        prim('head', 'Optic Turret Head', { bone: 0, slot: 1, shape: 'sphere', pos: [0, 0.50, 0.54 * b], size: [0.16 * b, 0.16 * b, 0.16 * b], round: 0, color: pal.trim, metal: 0.65, rough: 0.24, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint }),
      ];
      [-0.35, 0.0, 0.35].forEach((z, idx) => {
        out.push(prim(`leg_u${idx}`, `Leg Pair ${idx + 1}`, {
          bone: 0, slot: 4, shape: 'capsule', mirrorX: true, pos: [0.54 * b, 0.28, z * b + 0.06], rot: [12, 0, -48],
          size: [0.044 * b, 0.32 * b, 0.044], round: 0, color: pal.metal, metal: 0.82, rough: 0.28,
        }));
      });
      return out;
    }
    // Humanoid body built on standard 16-bone skeleton
    const out = [
      prim('chest', 'Chest', { bone: 2, slot: 2, shape: 'box', pos: [0, 0.04, 0.01], size: [0.19 * b, 0.16, 0.125 * b], round: 0.035, color: pal.body, metal: 0.6, rough: 0.34 }),
      prim('waist', 'Waist', { bone: 1, slot: 0, shape: 'box', op: 'smooth', smoothK: 0.04, pos: [0, 0.13, 0], size: [0.135 * b, 0.11, 0.10 * b], round: 0.03, color: pal.trim, metal: 0.35, rough: 0.48 }),
      prim('pelvis', 'Pelvis', { bone: 1, slot: 0, shape: 'box', pos: [0, 0, 0], size: [0.155 * b, 0.075, 0.11 * b], round: 0.03, color: pal.body, metal: 0.45, rough: 0.42 }),
      prim('head', 'Cranium', { bone: 3, slot: 1, shape: 'box', pos: [0, 0.02, 0], size: [0.108, 0.122, 0.118], round: 0.045, color: pal.body, metal: 0.55, rough: 0.3 }),
      prim('visor', 'Visor', { bone: 3, slot: 1, shape: 'box', pos: [0, 0.02, 0.11], size: [0.095, 0.026, 0.03], round: 0.012, color: pal.body, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint }),
      prim('arm_uL', 'Upper Arm L', { bone: 4, slot: 3, shape: 'capsule', pos: [-0.015, -0.13, -0.02], rot: [8, 0, -6], size: [0.055 * b, 0.13, 0.055], round: 0, color: pal.trim, metal: 0.4, rough: 0.44 }),
      prim('arm_lL', 'Forearm L', { bone: 5, slot: 3, shape: 'capsule', pos: [-0.01, -0.13, 0.05], rot: [-20, 0, -4], size: [0.048 * b, 0.13, 0.048], round: 0, color: pal.body, metal: 0.55, rough: 0.35 }),
      prim('arm_uR', 'Upper Arm R', { bone: 7, slot: 3, shape: 'capsule', pos: [0.015, -0.13, -0.02], rot: [8, 0, 6], size: [0.055 * b, 0.13, 0.055], round: 0, color: pal.trim, metal: 0.4, rough: 0.44 }),
      prim('arm_lR', 'Forearm R', { bone: 8, slot: 3, shape: 'capsule', pos: [0.01, -0.13, 0.05], rot: [-20, 0, 4], size: [0.048 * b, 0.13, 0.048], round: 0, color: pal.body, metal: 0.55, rough: 0.35 }),
      prim('thighL', 'Thigh L', { bone: 10, slot: 4, shape: 'capsule', pos: [0, -0.21, 0.02], rot: [-8, 0, 0], size: [0.068 * b, 0.21, 0.068], round: 0, color: pal.trim, metal: 0.35, rough: 0.46 }),
      prim('shinL', 'Shin L', { bone: 11, slot: 4, shape: 'capsule', pos: [-0.005, -0.21, -0.02], rot: [8, 0, 0], size: [0.056 * b, 0.21, 0.056], round: 0, color: pal.body, metal: 0.5, rough: 0.38 }),
      prim('bootL', 'Boot L', { bone: 12, slot: 4, shape: 'box', pos: [0, -0.02, 0.045], size: [0.065 * b, 0.056, 0.115], round: 0.02, color: pal.trim, metal: 0.55, rough: 0.35 }),
      prim('thighR', 'Thigh R', { bone: 13, slot: 4, shape: 'capsule', pos: [0, -0.21, 0.02], rot: [-8, 0, 0], size: [0.068 * b, 0.21, 0.068], round: 0, color: pal.trim, metal: 0.35, rough: 0.46 }),
      prim('shinR', 'Shin R', { bone: 14, slot: 4, shape: 'capsule', pos: [0.005, -0.21, -0.02], rot: [8, 0, 0], size: [0.056 * b, 0.21, 0.056], round: 0, color: pal.body, metal: 0.5, rough: 0.38 }),
      prim('bootR', 'Boot R', { bone: 15, slot: 4, shape: 'box', pos: [0, -0.02, 0.045], size: [0.065 * b, 0.056, 0.115], round: 0.02, color: pal.trim, metal: 0.55, rough: 0.35 }),
    ];
    if (p.shoulderStyle === 'samurai') {
      out.push(prim('pauldrons', 'Samurai Pauldrons', { bone: 2, slot: 7, shape: 'box', mirrorX: true, pos: [0.29 * b, 0.17, 0], rot: [0, 0, -14], size: [0.105, 0.042, 0.125], round: 0.018, color: pal.trim, metal: 0.78, rough: 0.28, emit: p.glow * 0.35, emitColor: pal.glow, useClassTint: !!p.useClassTint }));
    } else if (p.shoulderStyle === 'heavy') {
      out.push(prim('pauldrons', 'Juggernaut Pauldrons', { bone: 2, slot: 7, shape: 'box', mirrorX: true, pos: [0.34 * b, 0.17, 0], size: [0.14 * b, 0.10, 0.15], round: 0.032, color: pal.metal, metal: 0.85, rough: 0.25 }));
    }
    if (p.headKit === 'horns') {
      out.push(prim('horns', 'Oni Horns', { bone: 3, slot: 7, shape: 'capsule', mirrorX: true, pos: [0.11, 0.15, 0.01], rot: [-28, 0, -34], size: [0.018, 0.095, 0.018], round: 0, color: pal.trim, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint }));
    } else if (p.headKit === 'halo') {
      out.push(prim('halo', 'Neural Halo', { bone: 3, slot: 7, shape: 'torus', pos: [0, 0.08, -0.14], rot: [90, 0, 0], size: [0.25, 0.018, 0.018], round: 0, color: pal.body, emit: p.glow, emitColor: pal.glow, useClassTint: !!p.useClassTint }));
    } else if (p.headKit === 'hat') {
      out.push(prim('hat', 'Outlaw Hat', { bone: 3, slot: 7, shape: 'cylinder', pos: [0, 0.12, 0.02], size: [0.24, 0.014, 0.24], round: 0.004, color: pal.trim, metal: 0.3, rough: 0.45 }));
    }
    if (p.backKit === 'scabbard') {
      out.push(prim('scabbard', 'Back Scabbard', { bone: 2, slot: 7, shape: 'capsule', pos: [0, -0.05, -0.17 * b], rot: [0, 0, 28], size: [0.025, 0.39, 0.025], round: 0, color: pal.trim, metal: 0.7, rough: 0.3 }));
    } else if (p.backKit === 'pack') {
      out.push(prim('pack', 'Reactor Pack', { bone: 2, slot: 7, shape: 'box', pos: [0, -0.02, -0.22 * b], size: [0.19, 0.22, 0.095], round: 0.025, color: pal.trim, metal: 0.7, rough: 0.32 }));
    } else if (p.backKit === 'cape') {
      out.push(prim('cape', 'Split Cyber Cape', { bone: 1, slot: 7, shape: 'box', mirrorX: true, pos: [0.12, -0.22, -0.15], rot: [7, 0, 0], size: [0.09, 0.34, 0.024], round: 0.012, color: pal.body, metal: 0.3, rough: 0.45 }));
    }
    return out;
  },
  sockets(p) {
    const b = p.bulk || 1.0;
    if (p.archetype === 'drone') {
      return [
        { name: 'roof_mount', label: 'Drone Top Mount', bone: 0, slot: 7, pos: [0, 1.48 + 0.30 * b, 0], rot: [0, 0, 0], scale: 0.7, accepts: ['crest', 'roof_mount', 'optic'] },
      ];
    }
    if (p.archetype === 'spider') {
      return [
        { name: 'roof_mount', label: 'Carapace Hardpoint', bone: 0, slot: 7, pos: [0, 0.44 + 0.22 * b, -0.06], rot: [0, 0, 0], scale: 0.85, accepts: ['roof_mount', 'surface_top'] },
      ];
    }
    return [
      { name: 'head_crest', label: 'Head Crown', bone: 3, slot: 7, pos: [0, 0.145, 0], rot: [0, 0, 0], accepts: ['crest'] },
      { name: 'back_mount', label: 'Back Hardpoint', bone: 2, slot: 7, pos: [0, 0.0, -0.16 * b], rot: [0, 0, 0], accepts: ['back_mount', 'roof_mount'] },
      { name: 'shoulder_pod', label: 'Shoulder Hardpoint', bone: 2, slot: 7, pos: [-0.34 * b, 0.24, 0], rot: [0, 0, 0], accepts: ['shoulder_mount', 'optic'] },
    ];
  },
};

// =====================================================================
// 8. CYBERDECK & NETRUNNER DECK GRAMMAR (Socket-Driven!)
// =====================================================================
const DECK_STYLES = {
  compact: { width: 0.052, height: 0.105, depth: 0.072, antenna: false, screenGlow: 2.4 },
  overclock: { width: 0.064, height: 0.132, depth: 0.082, antenna: true, screenGlow: 3.0 },
};

const GRAMMAR_CYBERDECK = {
  id: 'cyberdeck',
  name: 'Cyberdeck',
  category: 'weapon',
  defaultBone: 0,
  styles: Object.keys(DECK_STYLES),
  defaults: { style: 'overclock', palette: 'cyan', ...DECK_STYLES.overclock, surfacePat: 'circuit', useClassTint: true },
  schema: [
    { key: 'style',      label: 'Deck Preset',   type: 'select', options: Object.keys(DECK_STYLES) },
    { key: 'palette',    label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'width',      label: 'Chassis Width', type: 'range', min: 0.036, max: 0.085, step: 0.002 },
    { key: 'height',     label: 'Chassis Height',type: 'range', min: 0.08, max: 0.16, step: 0.005 },
    { key: 'depth',      label: 'Chassis Depth', type: 'range', min: 0.055, max: 0.11, step: 0.005 },
    { key: 'antenna',    label: 'Signal Prong',  type: 'toggle' },
    { key: 'surfacePat', label: 'Deck Texture',  type: 'select', options: ['circuit', 'carbon', 'hex', 'panels', 'none'] },
    { key: 'screenGlow', label: 'Holo Screen Glow', type: 'range', min: 0, max: 4.0, step: 0.1 },
    { key: 'useClassTint', label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(DECK_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const w = p.width || 0.056, h = p.height || 0.115, d = p.depth || 0.076;
    const out = [
      prim('deck', 'Deck Chassis', { shape: 'box', pos: [0.04, 0, 0], size: [w, h, d], round: 0.012, color: pal.body, metal: 0.72, rough: 0.28, pattern: p.surfacePat || 'circuit', texScale: 10.0 }),
      prim('holo', 'Holo Interface', { shape: 'box', pos: [0.04 + w + 0.008, 0, 0], size: [0.012, h * 0.78, d * 0.76], round: 0.004, color: pal.body, metal: 0.2, rough: 0.12, emit: p.screenGlow ?? 2.4, emitColor: pal.glow, useClassTint: !!p.useClassTint, pattern: 'circuit', texScale: 12.0 }),
    ];
    if (p.antenna) {
      out.push(prim('ant', 'Signal Prong', { shape: 'capsule', pos: [0.05, h + 0.06, -0.02], size: [0.011, 0.075, 0.011], round: 0, color: pal.metal, metal: 0.9, rough: 0.2, emit: (p.screenGlow ?? 2.4) * 0.4, emitColor: pal.glow, useClassTint: !!p.useClassTint }));
    }
    return out;
  },
  sockets(p) {
    const w = p.width || 0.056, h = p.height || 0.115;
    return [
      { name: 'top_port', label: 'Expansion Slot', bone: 0, slot: 5, pos: [0.04, h, 0], rot: [0, 0, 0], scale: 0.65, accepts: ['crest', 'optic', 'any'] },
      { name: 'front_port', label: 'Data Jack', bone: 0, slot: 5, pos: [0.04 + w, 0, 0], rot: [0, 90, 0], scale: 0.55, accepts: ['muzzle', 'underbarrel', 'any'] },
    ];
  },
};

// =====================================================================
// 9. MONOWIRE / DATA LASH GRAMMAR
// =====================================================================
const LASH_STYLES = {
  filament:    { wireRadius: 0.011, segments: 2, whipGlow: 2.6 },
  overcharged: { wireRadius: 0.015, segments: 3, whipGlow: 3.4 },
};

const GRAMMAR_MONOWIRE = {
  id: 'monowire',
  name: 'Monowire Lash',
  category: 'weapon',
  defaultBone: 0,
  styles: Object.keys(LASH_STYLES),
  defaults: { style: 'filament', palette: 'crimson', ...LASH_STYLES.filament, surfacePat: 'carbon', useClassTint: true },
  schema: [
    { key: 'style',      label: 'Lash Preset',   type: 'select', options: Object.keys(LASH_STYLES) },
    { key: 'palette',    label: 'Color Palette', type: 'select', options: GRAMMAR_PALETTES.map((p) => p.id) },
    { key: 'wireRadius', label: 'Wire Gauge',    type: 'range', min: 0.007, max: 0.022, step: 0.001 },
    { key: 'segments',   label: 'Whip Segments', type: 'range', min: 2, max: 3, step: 1 },
    { key: 'whipGlow',   label: 'Thermal Glow',  type: 'range', min: 0.5, max: 4.0, step: 0.1 },
    { key: 'useClassTint', label: 'Auto Rarity Tint', type: 'toggle' },
  ],
  applyStyle(params, style) { return { ...params, style, ...(LASH_STYLES[style] || {}) }; },
  build(p) {
    const pal = getPal(p.palette);
    const rad = p.wireRadius || 0.012;
    const gl = p.whipGlow ?? 2.6;
    const out = [
      prim('spool', 'Emitter Spool', { shape: 'cylinder', pos: [0, 0, 0], rot: [90, 0, 0], size: [0.034, 0.042, 0.034], round: 0.005, color: pal.trim, metal: 0.85, rough: 0.22, pattern: p.surfacePat || 'carbon' }),
      prim('lash1', 'Filament A', { shape: 'capsule', pos: [0.02, -0.20, 0.15], rot: [36, 0, -6], size: [rad, 0.24, rad], round: 0, color: pal.body, metal: 0.2, rough: 0.1, emit: gl, emitColor: pal.glow, useClassTint: !!p.useClassTint }),
      prim('lash2', 'Filament B', { shape: 'capsule', pos: [0.04, -0.54, 0.29], rot: [22, 0, 4], size: [rad * 0.9, 0.24, rad * 0.9], round: 0, color: pal.body, metal: 0.2, rough: 0.1, emit: gl * 1.1, emitColor: pal.glow, useClassTint: !!p.useClassTint }),
    ];
    if ((p.segments | 0) >= 3) {
      out.push(prim('lash3', 'Filament Tip', { shape: 'capsule', pos: [0.03, -0.86, 0.39], rot: [12, 0, -8], size: [rad * 0.78, 0.18, rad * 0.78], round: 0, color: pal.body, metal: 0.2, rough: 0.1, emit: gl * 1.25, emitColor: pal.glow, useClassTint: !!p.useClassTint }));
    }
    return out;
  },
  sockets() {
    return [
      { name: 'spool_mount', label: 'Spool Housing', bone: 0, slot: 5, pos: [0, 0.036, 0], rot: [0, 0, 0], scale: 0.65, accepts: ['optic', 'any'] },
    ];
  },
};

export const GRAMMARS = {
  blade: GRAMMAR_BLADE,
  firearm: GRAMMAR_FIREARM,
  heavy_melee: GRAMMAR_HEAVY,
  helmet: GRAMMAR_HELMET,
  armor: GRAMMAR_ARMOR,
  prop: GRAMMAR_PROP,
  character: GRAMMAR_CHARACTER,
  cyberdeck: GRAMMAR_CYBERDECK,
  monowire: GRAMMAR_MONOWIRE,
};

export const GRAMMAR_LIST = Object.values(GRAMMARS);

// Full composable evaluation: returns { prims, sockets, tree, stats }
export function evaluateGrammar(grammarId, params = {}, attachments = null) {
  const g = GRAMMARS[grammarId];
  if (!g) return { prims: [], sockets: [], tree: { id: 'root', label: 'Empty', kind: 'root', children: [] }, stats: { prims: 0, sockets: 0, attachments: 0 } };
  const base = params?.style && typeof g.applyStyle === 'function'
    ? g.applyStyle({ ...g.defaults }, params.style)
    : { ...g.defaults };
  const merged = { ...base, ...params };
  const pal = getPal(merged.palette);
  const ctx = new SdfContext(pal, merged.seed || 1337);
  ctx.tree.label = `${g.name} (${merged.style || 'custom'})`;

  const basePrims = g.build(merged);
  const rootNode = { id: 'base', label: g.name, kind: 'group', children: [] };
  ctx.tree.children.push(rootNode);
  for (const pr of basePrims) {
    ctx.prims.push(pr);
    rootNode.children.push({ id: pr.id, label: pr.name, kind: 'prim', shape: pr.shape, op: pr.op });
  }

  // Register typed 3D sockets exported by this grammar
  const rootScope = new SdfScope(ctx, { bone: g.defaultBone ?? 0, palette: pal, node: rootNode });
  if (typeof g.sockets === 'function') {
    for (const sDef of g.sockets(merged)) {
      rootScope.socket(sDef.name, sDef);
    }
  }

  // Recursively snap any attached cross-category modules onto matching sockets!
  const attMap = attachments || params?.attachments || null;
  if (attMap && Object.keys(attMap).length > 0) {
    applyAttachments(ctx, attMap, getPal, 0);
  }

  const attCount = ctx.tree.children.filter((n) => n.kind === 'attachment').length;
  return {
    prims: ctx.prims,
    sockets: ctx.sockets,
    tree: ctx.tree,
    stats: { prims: ctx.prims.length, sockets: ctx.sockets.length, attachments: attCount },
  };
}

export function buildFromGrammar(grammarId, params = {}, attachments = null) {
  return evaluateGrammar(grammarId, params, attachments).prims;
}

export function mutateGrammarParams(grammarId, seed = 1337, lockStyle = null) {
  const g = GRAMMARS[grammarId];
  if (!g) return {};
  const rnd = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const style = lockStyle && g.styles.includes(lockStyle) ? lockStyle : pick(g.styles);
  const base = g.applyStyle({ ...g.defaults }, style);
  const out = { ...base, style };
  for (const field of g.schema) {
    if (field.key === 'style') continue;
    if (field.key === 'useClassTint') continue;
    if (field.type === 'select') {
      if (field.key === 'palette' || rnd() < 0.55) out[field.key] = pick(field.options);
    } else if (field.type === 'toggle') {
      out[field.key] = rnd() < 0.5;
    } else if (field.type === 'range') {
      const cur = Number(out[field.key] ?? field.min);
      const span = field.max - field.min;
      const jitter = cur + (rnd() - 0.5) * span * 0.45;
      const clamped = Math.max(field.min, Math.min(field.max, jitter));
      out[field.key] = Math.round(clamped / field.step) * field.step;
    }
  }
  return out;
}
