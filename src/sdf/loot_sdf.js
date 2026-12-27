// Deterministic Procedural Shape Grammar + Texture Generator for Equipped Loot in SHAPE//DESCENT.
// Maps any dropped/equipped weapon, head, body, or offhand item (kind + rarity + vseed)
// into a unique, rarity-scaled 3D SDF primitive set with procedural & triplanar textures!
import { buildFromGrammar } from './grammar.js';
import { STANDARD_BONES, PATTERN_LABELS } from './rig.js';

function mulberry32(seed) {
  let a = (seed >>> 0) || 1337;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export function itemVisualSeed(it) {
  if (!it) return 1337;
  if (typeof it.vseed === 'number' && it.vseed > 0) return it.vseed >>> 0;
  return hashStr(`${it.id || ''}:${it.kind || ''}:${it.name || ''}:${it.rarity || 0}`);
}

const RARITY_PALETTES = [
  ['stealth', 'amber', 'cyan'],                 // 0 Common
  ['cyan', 'emerald', 'amber', 'stealth'],      // 1 Tuned
  ['crimson', 'violet', 'cyan', 'amber'],       // 2 Prototype
  ['violet', 'crimson', 'cyan', 'emerald'],     // 3 Relic
];

const PAT_BY_RARITY = [
  ['brushed', 'worn', 'panels', 'grip', 'none'],
  ['carbon', 'brushed', 'panels', 'camo', 'worn'],
  ['hex', 'carbon', 'damascus', 'hazard', 'panels'],
  ['circuit', 'damascus', 'hex', 'carbon'],
];

const TEX_BY_RARITY = [
  ['', '', 'scratched_steel', 'tactical_leather'],
  ['', 'scratched_steel', 'carbon_weave', 'tactical_leather'],
  ['', 'hex_armor', 'carbon_weave', 'hazard_metal', 'scratched_steel'],
  ['cyber_circuit', 'hex_armor', 'carbon_weave', ''],
];

const TEX_LABELS = {
  scratched_steel: 'Scratched Steel',
  carbon_weave: 'Carbon Weave',
  cyber_circuit: 'Cyber Circuit',
  tactical_leather: 'Tactical Leather',
  hex_armor: 'Hex Armor',
  hazard_metal: 'Hazard Metal',
};

function pick(R, arr) { return arr[Math.floor(R() * arr.length)]; }
function lerp(a, b, t) { return a + (b - a) * t; }

// Build deterministic recipe metadata + SDF primitives for an equipped item
export function buildLootVisual(it) {
  if (!it || !it.slot) return null;
  if (!['weapon', 'head', 'body', 'offhand'].includes(it.slot)) return null;

  const seed = itemVisualSeed(it);
  const R = mulberry32(seed);
  const rar = Math.max(0, Math.min(3, (it.rarity | 0)));
  const kind = (it.kind || '').toLowerCase();
  const pal = pick(R, RARITY_PALETTES[rar]);
  const pat = pick(R, PAT_BY_RARITY[rar]);
  const texId = pick(R, TEX_BY_RARITY[rar]);
  const texScale = pick(R, [5.0, 8.0, 12.0]);
  const glow = +(0.75 + rar * 0.72 + R() * 0.45).toFixed(2);

  let frameLabel = it.kind || 'Standard';
  let prims = null;
  let bones = [{ id: 'root', name: 'Origin', parent: -1, pos: [0, 0, 0] }];

  if (it.slot === 'weapon') {
    const lk = it.look | 0;
    if (lk === 1 || lk === 2 || lk === 5 || kind.includes('katana') || kind.includes('blade') || kind.includes('machete')) {
      // Melee Blade Grammar
      const styles = kind.includes('katana') ? ['katana', 'katana', 'glaive']
        : kind.includes('machete') ? ['vibro', 'cleaver']
        : ['broadsword', 'cleaver', 'glaive', 'vibro'];
      const style = pick(R, styles);
      const guard = pick(R, rar >= 2 ? ['fork', 'cross', 'tsuba', 'knuckle'] : ['tsuba', 'cross', 'knuckle']);
      const pommel = pick(R, rar >= 2 ? ['ring', 'hex', 'spike'] : ['cap', 'ring', 'hex']);
      const bladeLength = +(lerp(style === 'glaive' ? 0.92 : 0.64, style === 'glaive' ? 1.18 : 1.06, R())).toFixed(2);
      const bladeWidth = +(lerp(0.022, style === 'cleaver' ? 0.085 : 0.052, R())).toFixed(3);
      prims = buildFromGrammar('blade', {
        style, palette: pal, bladeLength, bladeWidth,
        bladeThick: +(lerp(0.009, 0.015, R())).toFixed(3),
        gripLength: +(lerp(0.18, style === 'glaive' ? 0.42 : 0.28, R())).toFixed(2),
        guardStyle: guard, guardSize: +(lerp(0.05, 0.11, R())).toFixed(3),
        pommelStyle: pommel,
        fullerCut: rar >= 1 && R() < 0.65,
        serrations: rar >= 2 && R() < 0.55,
        surfacePat: pat, edgeGlow: glow, useClassTint: true,
      });
      frameLabel = `${style[0].toUpperCase() + style.slice(1)} · ${guard} guard`;
    } else if (lk === 3 || lk === 4 || kind.includes('axe') || kind.includes('maul') || kind.includes('baton')) {
      // Heavy Melee Grammar
      const style = kind.includes('maul') ? 'grav_maul'
        : kind.includes('baton') ? 'stun_baton'
        : (rar >= 2 && R() < 0.4 ? 'halberd' : 'thermal_axe');
      const headStyle = style === 'grav_maul' ? 'maul' : style === 'stun_baton' ? 'baton' : 'axe';
      const dbl = (style === 'grav_maul' || style === 'halberd') ? true : (rar >= 2 && R() < 0.5);
      prims = buildFromGrammar('heavy_melee', {
        style, palette: pal,
        shaftLength: +(lerp(0.68, 1.08, R())).toFixed(2),
        shaftRadius: +(lerp(0.02, 0.032, R())).toFixed(3),
        headStyle, headScale: +(lerp(0.85, 1.25 + rar * 0.06, R())).toFixed(2),
        doubleSided: dbl, coreGlow: glow, useClassTint: true,
      });
      frameLabel = `${dbl ? 'Twin ' : ''}${headStyle.toUpperCase()} haft`;
    } else if (lk === 6 || lk === 7 || lk === 8 || it.wt === 'gun' || it.wt === 'scan') {
      // Firearm / Scanner Carbine Grammar
      const style = lk === 6 ? 'pistol'
        : lk === 7 ? 'smg'
        : (kind.includes('shotgun') ? 'shotgun' : (kind.includes('rail') || rar >= 2 && R() < 0.45 ? 'railgun' : 'rifle'));
      const barrels = style === 'pistol' ? (rar >= 2 && R() < 0.4 ? '2_vert' : '1')
        : style === 'shotgun' ? pick(R, rar >= 2 ? ['2_side', '2_vert', '3_tri'] : ['2_side', '1'])
        : style === 'railgun' ? pick(R, ['2_vert', '2_side', '3_tri'])
        : pick(R, rar >= 2 ? ['1', '2_vert', '2_side'] : ['1']);
      const muzzle = pick(R, rar >= 2 ? ['rail_prongs', 'comp', 'suppressor'] : ['standard', 'comp', 'suppressor']);
      const optic = style === 'pistol' ? pick(R, ['iron', 'holo'])
        : pick(R, rar >= 1 ? ['holo', 'scope', 'iron'] : ['iron', 'holo']);
      const mag = style === 'pistol' ? 'internal'
        : pick(R, rar >= 2 ? ['drum', 'curved', 'straight'] : ['straight', 'curved', 'internal']);
      const stock = style === 'pistol' ? 'none'
        : pick(R, ['compact', 'tactical', 'heavy']);
      prims = buildFromGrammar('firearm', {
        style, palette: pal, barrelCount: barrels,
        barrelLength: +(lerp(style === 'pistol' ? 0.18 : 0.28, style === 'pistol' ? 0.28 : 0.66, R())).toFixed(2),
        barrelRadius: +(lerp(0.015, 0.025, R())).toFixed(3),
        recLength: +(lerp(style === 'pistol' ? 0.20 : 0.30, style === 'pistol' ? 0.28 : 0.50, R())).toFixed(2),
        recHeight: +(lerp(0.042, 0.068, R())).toFixed(3),
        stockStyle: stock, magStyle: mag, opticStyle: optic, muzzleStyle: muzzle,
        ventCuts: rar >= 1 && R() < 0.65,
        surfacePat: pat, railGlow: glow, useClassTint: true,
      });
      const bTag = barrels === '3_tri' ? 'Tri-Bore' : barrels === '2_side' ? 'Twin-Side' : barrels === '2_vert' ? 'Twin-Rail' : 'Single';
      frameLabel = `${bTag} ${style[0].toUpperCase() + style.slice(1)}`;
    } else if (lk === 9) {
      // Cyberdeck / Arc-Chain Deck variation
      const w = +(lerp(0.046, 0.068, R())).toFixed(3);
      const h = +(lerp(0.095, 0.135, R())).toFixed(3);
      const hasAnt = rar >= 1 && R() < 0.7;
      prims = [
        { id: 'deck', name: 'Deck Chassis', bone: 0, shape: 'box', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.04, 0, 0], rot: [0, 0, 0], size: [w, h, 0.075], round: 0.012, slot: 5, color: [0.07, 0.09, 0.12], metal: 0.72, rough: 0.28, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false, pattern: pat, texId, texScale },
        { id: 'holo', name: 'Holo Interface', bone: 0, shape: 'box', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.04 + w + 0.008, 0, 0], rot: [0, 0, 0], size: [0.012, h * 0.78, 0.056], round: 0.004, slot: 5, color: [0.02, 0.05, 0.08], metal: 0.2, rough: 0.12, emit: glow, emitColor: [0.02, 0.85, 0.91], useClassTint: true, pattern: 'circuit', texId: '', texScale: 12 },
      ];
      if (hasAnt) {
        prims.push({ id: 'ant', name: 'Signal Prong', bone: 0, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.05, h + 0.06, -0.02], rot: [0, 0, 0], size: [0.011, 0.075, 0.011], round: 0, slot: 5, color: [0.3, 0.34, 0.4], metal: 0.9, rough: 0.2, emit: rar >= 2 ? glow * 0.7 : 0, emitColor: [0.02, 0.85, 0.91], useClassTint: true, pattern: 'none', texId: '', texScale: 5 });
      }
      frameLabel = hasAnt ? 'Antenna Deck' : 'Compact Deck';
    } else {
      // Monowire / Data Lash variation
      const rad = +(lerp(0.010, 0.016, R())).toFixed(3);
      prims = [
        { id: 'spool', name: 'Emitter Spool', bone: 0, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0, 0, 0], rot: [90, 0, 0], size: [0.034, 0.042, 0.034], round: 0.005, slot: 5, color: [0.1, 0.12, 0.16], metal: 0.85, rough: 0.22, emit: 0, emitColor: [1, 0.2, 0.5], useClassTint: false, pattern: pat, texId, texScale },
        { id: 'lash1', name: 'Filament A', bone: 0, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.02, -0.20, 0.15], rot: [36, 0, -6], size: [rad, 0.24, rad], round: 0, slot: 5, color: [0.1, 0.04, 0.08], metal: 0.2, rough: 0.1, emit: glow * 1.15, emitColor: [1, 0.2, 0.5], useClassTint: true, pattern: 'none', texId: '', texScale: 5 },
        { id: 'lash2', name: 'Filament B', bone: 0, shape: 'capsule', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [0.04, -0.54, 0.29], rot: [22, 0, 4], size: [rad * 0.9, 0.24, rad * 0.9], round: 0, slot: 5, color: [0.1, 0.04, 0.08], metal: 0.2, rough: 0.1, emit: glow * 1.25, emitColor: [1, 0.2, 0.5], useClassTint: true, pattern: 'none', texId: '', texScale: 5 },
      ];
      frameLabel = rar >= 2 ? 'Overcharged Lash' : 'Mono-Filament';
    }
  } else if (it.slot === 'head') {
    bones = STANDARD_BONES;
    const lk = it.look | 0;
    const style = lk === 1 ? 'visor' : lk === 2 ? (rar >= 2 && R() < 0.45 ? 'oni_mask' : 'helmet') : lk === 3 ? 'rebreather' : lk === 4 ? 'halo' : 'hood';
    const crest = style === 'visor' ? (rar >= 2 && R() < 0.45 ? 'antennas' : 'none')
      : pick(R, rar >= 2 ? ['horns', 'mohawk', 'crown', 'antennas'] : ['none', 'mohawk', 'antennas']);
    prims = buildFromGrammar('helmet', {
      style, palette: pal,
      shellStyle: style === 'visor' ? 'visor_only' : style === 'halo' ? 'halo' : style === 'rebreather' ? 'mask' : style === 'hood' ? 'hood' : 'full',
      width: +(lerp(0.125, 0.165, R())).toFixed(3),
      height: +(lerp(style === 'visor' ? 0.028 : 0.115, style === 'visor' ? 0.046 : 0.155, R())).toFixed(3),
      visorCut: style === 'helmet' || style === 'oni_mask' || style === 'hood',
      crestStyle: crest,
      jawGuard: style === 'rebreather' || (rar >= 1 && R() < 0.5),
      glow, useClassTint: true,
    });
    frameLabel = `${style.replace('_', ' ')}${crest !== 'none' ? ` + ${crest}` : ''}`;
  } else if (it.slot === 'body') {
    bones = STANDARD_BONES;
    const lk = it.look | 0;
    const style = lk === 2 ? 'trench' : lk === 4 ? 'exo_rig' : 'jacket';
    const sh = lk === 4 ? pick(R, ['heavy', 'samurai'])
      : lk === 3 ? pick(R, ['med_pod', 'samurai', 'none'])
      : (rar >= 2 ? pick(R, ['samurai', 'med_pod', 'none']) : 'none');
    const pack = lk === 4 || (rar >= 2 && R() < 0.55) ? pick(R, ['thrusters', 'rig']) : (R() < 0.3 ? 'rig' : 'none');
    prims = buildFromGrammar('armor', {
      style, palette: pal, kind: 'chest',
      bulk: +(lerp(lk === 5 ? 0.90 : 0.98, lk === 4 ? 1.28 : 1.12, R())).toFixed(2),
      shoulderStyle: sh,
      coatTail: lk === 2 ? +(lerp(0.26, 0.40, R())).toFixed(2) : (rar >= 2 && R() < 0.25 ? 0.28 : 0),
      packStyle: pack, glow, useClassTint: true,
    });
    frameLabel = `${style.replace('_', ' ')}${pack !== 'none' ? ` + ${pack}` : sh !== 'none' ? ` + ${sh}` : ''}`;
  } else if (it.slot === 'offhand') {
    bones = STANDARD_BONES;
    const lk = it.look | 0;
    if (lk === 1 || lk === 2) {
      const style = lk === 1 ? 'riot' : 'buckler';
      prims = buildFromGrammar('armor', {
        style, palette: pal, kind: lk === 1 ? 'shield' : 'buckler',
        bulk: +(lerp(0.92, 1.18, R())).toFixed(2),
        shoulderStyle: 'none', coatTail: 0, packStyle: 'none', glow, useClassTint: true,
      });
      frameLabel = lk === 1 ? 'Armored Shield' : 'Holo Buckler';
    } else if (lk === 4) {
      prims = [
        { id: 'pack', name: 'Capacitor Pack', bone: 2, shape: 'box', op: 'union', scope: 'all', smoothK: 0.02, mirrorX: false, pos: [0, -0.05, -0.25], rot: [0, 0, 0], size: [0.19, 0.23, 0.095], round: 0.025, slot: 6, color: [0.09, 0.11, 0.14], metal: 0.72, rough: 0.3, emit: 0, emitColor: [0.02, 0.85, 0.91], useClassTint: false, pattern: pat, texId, texScale },
        { id: 'cells', name: 'Power Cells', bone: 2, shape: 'cylinder', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: true, pos: [0.08, -0.04, -0.33], rot: [0, 0, 0], size: [0.036, 0.15, 0.036], round: 0.008, slot: 6, color: [0.04, 0.1, 0.14], metal: 0.3, rough: 0.15, emit: glow, emitColor: [0.02, 0.85, 0.91], useClassTint: true, pattern: 'none', texId: '', texScale: 5 },
      ];
      frameLabel = 'Twin-Cell Pack';
    } else if (lk === 6) {
      const orbR = +(lerp(0.068, 0.092, R())).toFixed(3);
      prims = [
        { id: 'orb', name: 'Companion Core', bone: 2, shape: 'sphere', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [-0.45, 0.52, -0.06], rot: [0, 0, 0], size: [orbR, orbR, orbR], round: 0, slot: 6, color: [0.04, 0.12, 0.16], metal: 0.3, rough: 0.15, emit: glow * 1.1, emitColor: [0.02, 0.85, 0.91], useClassTint: true, pattern: 'none', texId: '', texScale: 5 },
        { id: 'ring', name: 'Gyro Ring', bone: 2, shape: 'torus', op: 'union', scope: 'all', smoothK: 0.01, mirrorX: false, pos: [-0.45, 0.52, -0.06], rot: [32, 0, 22], size: [orbR * 1.65, 0.013, 0.013], round: 0, slot: 6, color: [0.22, 0.26, 0.32], metal: 0.88, rough: 0.2, emit: rar >= 2 ? glow * 0.6 : 0, emitColor: [0.02, 0.85, 0.91], useClassTint: true, pattern: pat, texId, texScale },
      ];
      frameLabel = 'Gyro Emitter Orb';
    } else {
      return null; // keep compact default for wrist link / bandolier
    }
  }

  if (!prims || !prims.length) return null;

  // Apply chosen procedural pattern & triplanar PNG texture to the main non-emissive solid parts!
  for (const pr of prims) {
    if (pr.op === 'subtract' || pr.op === 'smoothSub') continue;
    if ((pr.emit || 0) > 0.4) continue;
    if (!pr.pattern || pr.pattern === 'none') pr.pattern = pat;
    if (!pr.texId && texId) pr.texId = texId;
    if (!pr.texScale) pr.texScale = texScale;
  }

  const patName = PATTERN_LABELS[pat] || 'Solid';
  const texName = TEX_LABELS[texId] || '';
  const finishLabel = texName ? `${patName} / ${texName}` : patName;

  return {
    rig: { id: `loot_${it.id || seed}`, bones, prims },
    frameLabel,
    finishLabel,
    pat,
    texId,
  };
}
