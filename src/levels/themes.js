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
    id: 'drains', clutter: 0.7, name: 'The Drowned Undercity', blurb: 'storm drains, pump halls and sludge vats under the city',
    layout: { roomMin: 4, roomMax: 8, bigRoom: 0.12, pad: 2, corridor: 1, loops: 0.5, turn: 1.0,
      shapes: { rect: 3, oct: 2, L: 2, cross: 0 }, center: 'center', wallDensity: 0.45, centerDensity: 1 },
    look: {
      wall: 'concrete', wallColor: ['#3b403c', '#353a38', '#41443a'], trim: '#2a2d2a',
      floor: 'grating', floorColor: '#2e3330', corridorFloor: 'tiles', wet: 0.9,
      neon: ['#39ff8a', '#b4ff2a', '#2affd5'], light: '#9dffb8', accent: '#ffd02a',
      fog: 0.006, glow: 0.05, exposure: 1.4,
    },
    props: { wall: ['PipeRun', 'Barrels', 'Valve', 'Pump'], center: ['SludgeVat', 'Barrels'], vault: 'Cache', hall: 'SludgeVat' },
  },
  {
    id: 'market', clutter: 0.8, name: 'Lantern Bazaar', blurb: 'a night market of stalls, noodle bars and hawker signs',
    layout: { roomMin: 5, roomMax: 9, bigRoom: 0.3, pad: 2, corridor: 2, loops: 0.7, turn: 2.0,
      shapes: { rect: 4, oct: 1, L: 2, cross: 1 }, center: 'grid', wallDensity: 0.7, centerDensity: 0.7 },
    look: {
      wall: 'metal', wallPattern: 'corrugated', wallColor: ['#4a3a34', '#3a3440', '#44382c'], trim: '#2a2224',
      floor: 'tiles', floorColor: '#3a3230', corridorFloor: 'tiles', wet: 0.5,
      neon: ['#ff7a2a', '#ff2a6d', '#ffd02a', '#2affd5'], light: '#ffb070', accent: '#ff2a6d',
      fog: 0.004, glow: 0.05, exposure: 1.35,
    },
    props: { wall: ['Stall', 'Stall', 'Crates', 'Lanterns'], center: ['NoodleBar', 'Crates', 'Lanterns'], vault: 'Cache', hall: 'NoodleBar' },
  },
  {
    id: 'vault', clutter: 0.9, name: 'The Data Crypt', blurb: 'cold server catacombs where dead corporations keep their memory',
    layout: { roomMin: 6, roomMax: 9, bigRoom: 0.2, pad: 3, corridor: 1, loops: 0.3, turn: 4.0,
      shapes: { rect: 6, oct: 0, L: 1, cross: 1 }, center: 'rows', wallDensity: 0.6, centerDensity: 0.95 },
    look: {
      wall: 'metal', wallPattern: 'panels', wallColor: ['#1c2230', '#1a1e2a', '#20263a'], trim: '#10141c',
      floor: 'polished', floorColor: '#141a26', corridorFloor: 'polished', wet: 0,
      neon: ['#05d9e8', '#2a7dff', '#b4f2ff'], light: '#7fc8ff', accent: '#05d9e8',
      fog: 0.003, glow: 0.04, exposure: 1.45,
    },
    props: { wall: ['ServerRack', 'ServerRack', 'Terminal', 'CableTray'], center: ['ServerRack'], vault: 'Cache', hall: 'CoolingCore' },
  },
  {
    id: 'foundry', clutter: 0.6, name: 'Chrome Foundry', blurb: 'furnaces, conveyors and robot arms that never stop',
    layout: { roomMin: 6, roomMax: 10, bigRoom: 0.4, pad: 3, corridor: 2, loops: 0.35, turn: 3.0,
      shapes: { rect: 5, oct: 0, L: 3, cross: 0 }, center: 'rows', wallDensity: 0.5, centerDensity: 0.6 },
    look: {
      wall: 'metal', wallPattern: 'panels', wallColor: ['#4a4038', '#3e3a36', '#4c4440'], trim: '#24201c',
      floor: 'plates', floorColor: '#3a3632', corridorFloor: 'plates', wet: 0.15,
      neon: ['#ff8a1a', '#ffd02a', '#ff3a1a'], light: '#ffa860', accent: '#ffd02a',
      fog: 0.005, glow: 0.05, exposure: 1.35,
    },
    props: { wall: ['Crates', 'Drums', 'RobotArm', 'Vent'], center: ['Conveyor', 'Furnace'], vault: 'Cache', hall: 'Furnace' },
  },
  {
    id: 'arcology', clutter: 0.9, name: 'Arcology Atrium', blurb: 'abandoned corporate gardens, glass and white stone',
    layout: { roomMin: 6, roomMax: 10, bigRoom: 0.35, pad: 3, corridor: 2, loops: 0.4, turn: 3.0,
      shapes: { rect: 2, oct: 4, L: 1, cross: 2 }, center: 'grid', wallDensity: 0.4, centerDensity: 0.5 },
    look: {
      wall: 'concrete', wallColor: ['#8a8e94', '#7e8690', '#90908a'], trim: '#5a6068',
      floor: 'hex', floorColor: '#6a6e74', corridorFloor: 'polished', wet: 0,
      neon: ['#2affd5', '#7fffef', '#05d9e8'], light: '#c8fff4', accent: '#ffffff',
      fog: 0.003, glow: 0.035, exposure: 1.15,
    },
    props: { wall: ['Planter', 'Bench', 'GlassPanel'], center: ['Planter', 'HoloStatue'], vault: 'Cache', hall: 'HoloStatue' },
  },
  {
    id: 'chapel', clutter: 0.45, name: 'Chapel of the Signal', blurb: 'a cult cathedral built inside a dead broadcast tower',
    layout: { roomMin: 5, roomMax: 9, bigRoom: 0.3, pad: 2, corridor: 1, loops: 0.35, turn: 2.0,
      shapes: { rect: 2, oct: 2, L: 0, cross: 4 }, center: 'rows', wallDensity: 0.55, centerDensity: 0.8 },
    look: {
      wall: 'concrete', wallColor: ['#2a2230', '#251e2c', '#2e2434'], trim: '#1a1420',
      floor: 'tiles', floorColor: '#2a2430', corridorFloor: 'tiles', wet: 0.2,
      neon: ['#c22aff', '#ff2ad4', '#7a2aff'], light: '#e0a0ff', accent: '#ff2ad4',
      fog: 0.005, glow: 0.06, exposure: 1.4,
    },
    props: { wall: ['Candles', 'Shrine', 'Candles'], center: ['Pew'], vault: 'Cache', hall: 'Altar' },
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

// generator parameters for a level: the theme's style, scaled by depth
export function layoutParams(level) {
  const T = THEME_BY_ID[level.theme];
  const d = level.depth, k = level.inAct;
  const size = Math.min(34 + d * 2 + k * 2, 64);
  return Object.assign({}, T.layout, {
    W: size, H: size,
    rooms: Math.min(6 + Math.floor(d * 0.7) + k, 26),
    loops: Math.min(0.95, T.layout.loops + d * 0.02),
    hallArea: 70,
  });
}
