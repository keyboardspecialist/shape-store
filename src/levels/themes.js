// Level themes and the campaign planner.
//
// A campaign is a run of acts; each act keeps one theme for 4-6 levels
// (5 on average) before descending into the next. Themes don't repeat until
// every theme has been used. Depth grows level size, room count and loops.

import { mulberry } from './layout.js';

// layout: generator parameters (see layout.js); look: palette and materials the
// grammar reads; props: which rules furnish the rooms.
export const THEMES = [
  {
    id: 'drains', clutter: 0.7, name: 'The Drowned Undercity', blurb: 'labyrinthine storm drains, winding tunnels and pump chambers under the city',
    layout: { arch: 'sewer_maze', roomMin: 3, roomMax: 6, bigRoom: 0.08, pad: 4, corridor: 1, loops: 0.85, turn: 0.35, mazeLoops: 14, roomScale: 0.85,
      shapes: { rect: 3, oct: 2, L: 3, cross: 0 }, center: 'center', wallDensity: 0.45, centerDensity: 0.9 },
    look: {
      wall: 'metal', wallPattern: 'brick', wallColor: ['#3b403c', '#353a38', '#41443a'], trim: '#262b26',
      floor: 'grating', floorColor: '#2e3330', corridorFloor: 'tiles', wet: 0.9,
      neon: ['#39ff8a', '#b4ff2a', '#2affd5'], light: '#9dffb8', accent: '#ffd02a',
      fog: 0.006, glow: 0.05, exposure: 1.4,
    },
    props: {
      wall: ['PipeRun', 'SluiceGate', 'PipeManifold', 'Valve', 'Pump', 'Barrels'],
      center: ['SludgeVat', 'DrainGrate', 'PipeManifold', 'Barrels'],
      vault: 'Cache', hall: 'SludgeVat',
    },
  },
  {
    id: 'market', clutter: 0.85, name: 'Lantern Bazaar', blurb: 'a dense, bustling night market of tightly packed stalls and cross-alleys',
    layout: { arch: 'bazaar_dense', roomMin: 4, roomMax: 8, bigRoom: 0.22, pad: 1, corridor: 1, loops: 0.92, turn: 1.2, roomScale: 1.6,
      shapes: { rect: 5, oct: 1, L: 3, cross: 1 }, center: 'grid', wallDensity: 0.75, centerDensity: 0.72 },
    look: {
      wall: 'metal', wallPattern: 'corrugated', wallColor: ['#4a3a34', '#3a3440', '#44382c'], trim: '#2a2224',
      floor: 'cobble', floorColor: '#3a3230', corridorFloor: 'cobble', wet: 0.5,
      neon: ['#ff7a2a', '#ff2a6d', '#ffd02a', '#2affd5'], light: '#ffb070', accent: '#ff2a6d',
      fog: 0.004, glow: 0.05, exposure: 1.35,
    },
    props: {
      wall: ['Stall', 'AwningBooth', 'ShopShutter', 'StackCrateRack', 'Lanterns', 'Crates'],
      center: ['FoodCart', 'NoodleBar', 'StackCrateRack', 'Crates', 'Lanterns'],
      vault: 'Cache', hall: 'NoodleBar',
    },
  },
  {
    id: 'vault', clutter: 0.9, name: 'The Data Crypt', blurb: 'rigid orthogonal server catacombs and long razor-straight corridors',
    layout: { arch: 'grid_catacomb', roomMin: 5, roomMax: 7, bigRoom: 0.0, pad: 3, corridor: 1, loops: 0.55, turn: 9.0, roomScale: 1.1,
      shapes: { rect: 10, oct: 0, L: 0, cross: 0 }, center: 'rows', wallDensity: 0.65, centerDensity: 0.95 },
    look: {
      wall: 'metal', wallPattern: 'circuit', wallColor: ['#1c2230', '#1a1e2a', '#20263a'], trim: '#10141c',
      floor: 'polished', floorColor: '#141a26', corridorFloor: 'polished', wet: 0,
      neon: ['#05d9e8', '#2a7dff', '#b4f2ff'], light: '#7fc8ff', accent: '#05d9e8',
      fog: 0.003, glow: 0.04, exposure: 1.45,
    },
    props: {
      wall: ['ServerRack', 'MainframeMonolith', 'Terminal', 'CableTray', 'ServerRack'],
      center: ['ServerRack', 'CryptoPillar', 'DataBridge', 'MainframeMonolith'],
      vault: 'Cache', hall: 'CoolingCore',
    },
  },
  {
    id: 'foundry', clutter: 0.55, name: 'Chrome Foundry', blurb: 'massive elongated furnace halls, conveyor bays and wide haulage lanes',
    layout: { arch: 'industrial_halls', roomMin: 7, roomMax: 11, bigRoom: 0.6, pad: 3, corridor: 2, loops: 0.45, turn: 4.0, roomScale: 0.7,
      shapes: { rect: 6, oct: 0, L: 3, cross: 0 }, center: 'rows', wallDensity: 0.45, centerDensity: 0.55 },
    look: {
      wall: 'metal', wallPattern: 'panels', wallColor: ['#4a4038', '#3e3a36', '#4c4440'], trim: '#24201c',
      floor: 'plates', floorColor: '#3a3632', corridorFloor: 'plates', wet: 0.15,
      neon: ['#ff8a1a', '#ffd02a', '#ff3a1a'], light: '#ffa860', accent: '#ffd02a',
      fog: 0.005, glow: 0.05, exposure: 1.35,
    },
    props: {
      wall: ['PressMachine', 'RobotArm', 'Vent', 'Drums', 'Crates'],
      center: ['Conveyor', 'SlagCrucible', 'GantryPillar', 'Furnace'],
      vault: 'Cache', hall: 'Furnace',
    },
  },
  {
    id: 'arcology', clutter: 0.75, name: 'Arcology Atrium', blurb: 'a grand central garden atrium radiating wide promenades to sparse pavilions',
    layout: { arch: 'open_atrium', roomMin: 6, roomMax: 9, bigRoom: 0.25, pad: 4, corridor: 2, loops: 0.5, turn: 3.5, roomScale: 0.8,
      shapes: { rect: 1, oct: 6, L: 0, cross: 3 }, center: 'grid', wallDensity: 0.35, centerDensity: 0.42 },
    look: {
      wall: 'metal', wallPattern: 'ceramic', wallColor: ['#8a8e94', '#7e8690', '#90908a'], trim: '#5a6068',
      floor: 'hex', floorColor: '#6a6e74', corridorFloor: 'polished', wet: 0,
      neon: ['#2affd5', '#7fffef', '#05d9e8'], light: '#c8fff4', accent: '#ffffff',
      fog: 0.003, glow: 0.035, exposure: 1.15,
    },
    props: {
      wall: ['TerraceGarden', 'GlassPanel', 'Bench', 'Planter', 'AtriumColumn'],
      center: ['WaterBasin', 'TerraceGarden', 'AtriumColumn', 'Planter'],
      vault: 'Cache', hall: 'HoloStatue',
    },
  },
  {
    id: 'chapel', clutter: 0.45, name: 'Chapel of the Signal', blurb: 'a symmetric processional cathedral with cruciform nave and flanking cloisters',
    layout: { arch: 'cathedral_spine', roomMin: 5, roomMax: 8, bigRoom: 0.25, pad: 2, corridor: 1, loops: 0.55, turn: 3.0, roomScale: 1.0,
      shapes: { rect: 1, oct: 3, L: 0, cross: 6 }, center: 'rows', wallDensity: 0.5, centerDensity: 0.75 },
    look: {
      wall: 'metal', wallPattern: 'ribbed', wallColor: ['#2a2230', '#251e2c', '#2e2434'], trim: '#1a1420',
      floor: 'marble', floorColor: '#2a2430', corridorFloor: 'marble', wet: 0.2,
      neon: ['#c22aff', '#ff2ad4', '#7a2aff'], light: '#e0a0ff', accent: '#ff2ad4',
      fog: 0.005, glow: 0.06, exposure: 1.4,
    },
    props: {
      wall: ['SignalOrgan', 'Shrine', 'Candles', 'Reliquary', 'GothicPillar'],
      center: ['Pew', 'Pew', 'GothicPillar', 'Reliquary'],
      vault: 'Cache', hall: 'Altar',
    },
  },
  {
    id: 'slums', clutter: 0.92, name: 'The Rust Warren', blurb: 'cramped back-alley shanties, graffiti-tagged dumpsters, junkie dens and patchwork techno-slums',
    layout: { arch: 'alley_warren', roomMin: 3, roomMax: 7, bigRoom: 0.14, pad: 1, corridor: 1, loops: 0.9, turn: 0.65, mazeLoops: 10, roomScale: 1.35,
      shapes: { rect: 4, oct: 0, L: 5, cross: 1 }, center: 'grid', wallDensity: 0.8, centerDensity: 0.72 },
    look: {
      wall: 'metal', wallPattern: 'graffiti', wallColor: ['#3b3634', '#333638', '#423834'], trim: '#221d1b',
      floor: 'alley', floorColor: '#28272a', corridorFloor: 'alley', wet: 0.85,
      neon: ['#ff3b6b', '#a8ff1a', '#ff8c1a', '#05d9e8'], light: '#e8a864', accent: '#ff3b6b',
      fog: 0.0055, glow: 0.055, exposure: 1.4,
    },
    props: {
      wall: ['ShantyLeanTo', 'DumpsterBay', 'StimClinic', 'WireNest', 'BarrelFire', 'ScrapHeap'],
      center: ['BarrelFire', 'ShippingShack', 'ScrapHeap', 'JunkieMattress', 'DumpsterBay'],
      vault: 'Cache', hall: 'ChopShop',
    },
  },
  {
    id: 'refinery', clutter: 0.72, name: 'Sector 9 // Refinery Grid', blurb: 'high-voltage electrical switchyards, pressurized cracking columns, overhead pipe racks and humming transformer bays',
    layout: { arch: 'refinery_grid', roomMin: 5, roomMax: 10, bigRoom: 0.45, pad: 2, corridor: 2, loops: 0.78, turn: 3.2, roomScale: 0.92,
      shapes: { rect: 5, oct: 2, L: 3, cross: 1 }, center: 'rows', wallDensity: 0.72, centerDensity: 0.78 },
    look: {
      wall: 'metal', wallPattern: 'rust', wallColor: ['#3d3430', '#31373e', '#443932'], trim: '#1f2328',
      floor: 'grating', floorColor: '#25292e', corridorFloor: 'plates', wet: 0.55,
      neon: ['#ff8a14', '#05d9e8', '#ffd02a', '#ff3822'], light: '#ffa654', accent: '#05d9e8',
      fog: 0.0052, glow: 0.055, exposure: 1.38,
    },
    props: {
      wall: ['WallPipeRack', 'HVSwitchgear', 'PressureManifold', 'CableBusTray', 'Drums', 'Valve'],
      center: ['RefineryVessel', 'HVTransformerBay', 'ArcPylonNode', 'PipeJunctionHub', 'RefineryVessel'],
      vault: 'Cache', hall: 'CrackerCore',
    },
  },
];
export const THEME_BY_ID = Object.fromEntries(THEMES.map((t) => [t.id, t]));

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

// Plan a campaign: [{index, act, actName, theme, inAct, actLength, depth, nextTheme}]
export function planCampaign(seed, count) {
  const R = mulberry(seed ^ 0x9e3779b9);
  const levels = [];
  let bag = [];
  let last = null;
  let act = 0;
  while (levels.length < count) {
    if (!bag.length) {
      bag = THEMES.map((t) => t.id);
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
      if (bag[bag.length - 1] === last) bag.unshift(bag.pop()); // no back-to-back repeat across bags
    }
    const theme = bag.pop();
    last = theme;
    const len = 4 + Math.floor(R() * 3); // 4, 5 or 6: five on average
    for (let k = 0; k < len; k++) {
      levels.push({ index: levels.length, act, actName: ROMAN[act % ROMAN.length], theme, inAct: k, actLength: len, depth: levels.length });
    }
    act++;
  }
  levels.length = count;
  for (let i = 0; i < levels.length; i++) {
    const L = levels[i];
    L.nextTheme = i + 1 < levels.length && levels[i + 1].theme !== L.theme ? levels[i + 1].theme : null;
    L.seed = (Math.imul(seed ^ 0x85ebca6b, 2654435761) + i * 0x632be5ab) >>> 0;
  }
  return levels;
}

// Deterministic per-level size/shape variance profiles
const SIZE_PROFILES = [
  { tag: 'compact',   w: 0.88, h: 0.88, roomK: 0.90, wt: 16 },
  { tag: 'standard',  w: 1.04, h: 1.04, roomK: 1.04, wt: 30 },
  { tag: 'sprawling', w: 1.22, h: 1.20, roomK: 1.24, wt: 24 },
  { tag: 'wide',      w: 1.24, h: 0.86, roomK: 1.08, wt: 15 },
  { tag: 'long',      w: 0.86, h: 1.24, roomK: 1.08, wt: 15 },
];
const PROFILE_WT = SIZE_PROFILES.reduce((a, p) => a + p.wt, 0);

// Generator parameters for a level: the theme's style, scaled by depth,
// deterministic per-level size/aspect variance, and co-op party size (1..4).
export function layoutParams(level, partySize = 1) {
  const T = THEME_BY_ID[level.theme];
  const d = level.depth, k = level.inAct;
  const n = Math.max(1, Math.min(4, partySize | 0));

  // Deterministic variance rolled from the level's own seed
  const R = mulberry((level.seed || (d * 7919 + 1)) ^ 0x27d4eb2d);
  let pick = R() * PROFILE_WT;
  let prof = SIZE_PROFILES[1];
  for (const p of SIZE_PROFILES) { pick -= p.wt; if (pick <= 0) { prof = p; break; } }

  // Bigger base footprint + organic jitter + co-op expansion (+6 tiles per extra player)
  const base = Math.min(44 + d * 2 + k * 2, 74);
  const coopAdd = (n - 1) * 6;
  const jitW = Math.round((R() - 0.5) * 6);
  const jitH = Math.round((R() - 0.5) * 6);
  const W = Math.max(36, Math.min(92, Math.round(base * prof.w) + coopAdd + jitW));
  const H = Math.max(36, Math.min(92, Math.round(base * prof.h) + coopAdd + jitH));

  // Scale room count with both depth, area variance, and player count
  const baseRooms = Math.min(8 + Math.floor(d * 0.85) + k, 32);
  const scale = T.layout.roomScale || 1;
  const roomJit = 0.90 + R() * 0.24;
  const coopRooms = 1 + (n - 1) * 0.22;
  const rooms = Math.max(6, Math.min(48, Math.round(baseRooms * scale * prof.roomK * roomJit * coopRooms)));

  // Extra loops in bigger/co-op levels reduce bottlenecks for 3-4 players
  const loops = Math.min(0.97, T.layout.loops + d * 0.014 + (n - 1) * 0.04 + (prof.tag === 'sprawling' ? 0.06 : 0));
  const mazeLoops = T.layout.mazeLoops ? Math.round((T.layout.mazeLoops + Math.floor(d * 0.7)) * (1 + (n - 1) * 0.2)) : 0;

  return Object.assign({}, T.layout, {
    W, H,
    rooms,
    loops,
    mazeLoops,
    hallArea: 72,
    scaleTag: prof.tag,
    partySize: n,
  });
}
