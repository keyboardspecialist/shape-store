// SHAPE//DESCENT: the hub city, a campaign of generated levels, a player, menus.
import { Grammar } from '../grammar.js';
import { buildGrid } from '../accel.js';
import { createRenderer, UNIFORM_VEC4S, MAX_VBEAMS, VBEAM_FLOATS } from '../renderer.js?v=0.9.44';
import { createRigRuntime } from '../sdf/runtime.js';
import { Sim, PLAYER_COLORS, partyScale } from './combat.js?v=0.9.44';
import { newHero, newArcadeHero, migrateHero, RARITY, INV_SIZE, SLOTS } from './items.js';
import { drawOverlay, drawSplitChrome, renderSplitPane, updateHud, renderInventory, renderCharacter, renderClassSelect, renderVendor, vendorStock, setTouchMode, CURSOR_COLORS, buildCursorSvg, cursorCss, showTipForEl, hideTip, renderCoopSetup, renderPartySwitcher, renderRosterPicker, SKILL_GLYPH } from './hud.js';
import { CLASSES, CLASS_IDS, SKILL_SLOTS, learn, respec, respecCost, pointsSpent, pointsFree, heroClass, abilityFor, abilityId, equipAbility } from './classes.js';
import { loadRoster, upsertRosterHeroes, deleteRosterHero, ensureHeroMeta, randomHandle } from './roster.js';
import { generateLayout, VOID } from './layout.js';
import { planCampaign, layoutParams, THEMES, THEME_BY_ID } from './themes.js';
import { installLevelRules, LV } from './rules.js';
import { loadCustomGrammars } from '../grammar_components.js';
import { buildLevel, viewYaw } from './build.js';
import { levelNav } from './nav.js';
import { buildHub, loadCityGrammar, getCityGrammar, HUB } from './hub.js';
import { buildRoyaleArena, ROYALE } from './royale.js';
import { ACTIONS, loadBinds, saveBinds, defaultBinds, assign, actionsFor, keyName, bindLabel } from './keys.js';
import { createGamepad, padLabels, PAD_ACTIONS, defaultPadBinds, loadPadBinds, savePadBinds, loadAllPadBinds, saveAllPadBinds, assignPadBind, padTokenName } from './gamepad.js';
import { createAudio } from './audio.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const canvas = $('#gpu');
const CAMPAIGN_LEN = 60;
const BUILD_VERSION = 'v0.9.44';
const SAVE_KEY = 'shape-descent-save', OPT_KEY = 'shape-descent-options', ROYALE_BEST_KEY = 'shape-descent-royale-best', ARCADE_BEST_KEY = 'shape-descent-arcade-best';
const PLAYER_R = 0.35, RUN = 6.5;

// ------------------------------------------------------------------ persistent state
const load = (k, d) => { try { return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || 'null') || {}); } catch (e) { return Object.assign({}, d); } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
const opts = load(OPT_KEY, {
  resScale: 0.75, autoRes: false, cutaway: true, showPath: false, minimap: true, mapMode: null, mapAlpha: 0.42, rain: true,
  lighting: matchMedia('(pointer: coarse)').matches ? 1 : 3,
  textScale: 1,
  cursorStyle: 'reticle',
  cursorSize: 32,
  cursorColor: '#05d9e8',
  cursorViz: 'lock',
  playerCursors: null,
  padStyle: 'auto',
  playerPadStyles: null,
  padLock: true,
  padIgnoreMouse: false,
  rumble: true,
  p1PadMode: 'auto',
  sfxVol: 0.75,
  ambVol: 0.35,
  musicVol: 0.55,
  musicMode: 'dynamic',
  difficulty: 1.0,
  splitScreen: 'shared',
});
opts.splitScreen = opts.splitScreen === 'split' ? 'split' : 'shared';
const audio = createAudio();
audio.setVolumes(opts.sfxVol, opts.ambVol, opts.musicVol);
const classTrack = (cls) => 'class_' + (cls || 'ronin');
let lastMusicCheck = 0;
function partyClassTrack(stepIdx = 0) {
  const hs = (game.heroes && game.heroes.length) ? game.heroes : (game.hero ? [game.hero] : null);
  const h = hs ? hs[((stepIdx | 0) % hs.length + hs.length) % hs.length] : null;
  return classTrack(h ? h.cls : 'ronin');
}
function desiredRunMusic() {
  const m = opts.musicMode || 'dynamic';
  if (game.mode === 'hub' || game.mode === 'title' || game.mode === 'boot') return 'hub';
  if (game.mode === 'arcade') {
    const fl = (game.sim && game.sim.arcade ? game.sim.arcade.floor : 1) - 1;
    if (m === 'zone') return (game.level && game.level.theme) || 'market';
    return partyClassTrack(fl);
  }
  if (game.mode === 'royale') {
    const wv = (game.sim && game.sim.royale ? Math.max(1, game.sim.royale.wave) : 1) - 1;
    if (m === 'zone') {
      const tracks = ['market', 'slums', 'vault', 'foundry', 'arcology', 'chapel'];
      return tracks[(game.seed + wv) % tracks.length];
    }
    return partyClassTrack(wv);
  }
  // Descent dungeon floor
  const zoneTrack = (game.level && game.level.theme) || 'drains';
  if (m === 'class') return partyClassTrack(0);
  if (m === 'dynamic' && game.sim) {
    const bossEngaged = game.sim.boss && !game.sim.boss.dying && game.sim.boss.state !== 'idle';
    if (bossEngaged) return partyClassTrack(0);
  }
  return zoneTrack;
}
function syncRunMusic() {
  if (game.menu === 'class-menu') return;
  audio.setMusic(desiredRunMusic());
}
const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
window.addEventListener('keydown', unlockAudio, { capture: true, passive: true });
const DEFAULT_PCURSORS = [
  { style: 'reticle', size: 32, color: '#05d9e8', viz: 'lock' },
  { style: 'ring',    size: 32, color: '#ff2a6d', viz: 'lock' },
  { style: 'cross',   size: 32, color: '#39ff14', viz: 'lock' },
  { style: 'chevron', size: 32, color: '#ffe600', viz: 'lock' },
];
if (!Array.isArray(opts.playerCursors) || opts.playerCursors.length < 4) {
  opts.playerCursors = DEFAULT_PCURSORS.map((d, i) => (
    i === 0
      ? { style: opts.cursorStyle || d.style, size: opts.cursorSize || d.size, color: opts.cursorColor || d.color, viz: opts.cursorViz || d.viz }
      : Object.assign({}, d)
  ));
} else {
  opts.playerCursors = DEFAULT_PCURSORS.map((d, i) => Object.assign({}, d, opts.playerCursors[i] || {}));
}
let curOptPlayer = 0;
function cursorForPlayer(idx) {
  return opts.playerCursors[idx] || opts.playerCursors[0];
}
if (!Array.isArray(opts.playerPadStyles) || opts.playerPadStyles.length < 4) {
  opts.playerPadStyles = [opts.padStyle || 'auto', 'auto', 'auto', 'auto'];
} else {
  opts.playerPadStyles = [0, 1, 2, 3].map((i) => opts.playerPadStyles[i] || (i === 0 ? (opts.padStyle || 'auto') : 'auto'));
}
opts.padStyle = opts.playerPadStyles[0] || 'auto';
if (!opts.mapMode) opts.mapMode = opts.minimap === false ? 'off' : 'corner';
const MAP_MODES = ['corner', 'overlay', 'off'];
const MAP_MODE_NAME = { corner: 'corner', overlay: 'center overlay', off: 'off' };
let curNormal = 'crosshair', curEnemy = 'pointer', curLoot = 'pointer';
let padStates = [];
const IDLE_PAD_STATE = { slot: -1, connected: false, active: false, style: 'xbox', ls: [0, 0], rs: [0, 0], attackHeld: false, labelsHeld: false };
let padState = IDLE_PAD_STATE;
let padFocusEl = null;
const PAD_AIM_MAX = 6.8;
const lastRealMouse = { x: -1, y: -1 };
const ZOOM_STEPS = [26, 42, 66];
let zoomIdx = 1;
let save = load(SAVE_KEY, null);
if (!save || !save.seed) save = null;
let royaleBest = (() => { try { return Math.max(0, +(localStorage.getItem(ROYALE_BEST_KEY) || 0) | 0); } catch (e) { return 0; } })();
function saveRoyaleBest(w) {
  if (w > royaleBest) {
    royaleBest = w;
    try { localStorage.setItem(ROYALE_BEST_KEY, String(royaleBest)); } catch (_) { /* */ }
  }
}
let arcadeBest = (() => { try { return Math.max(0, +(localStorage.getItem(ARCADE_BEST_KEY) || 0) | 0); } catch (e) { return 0; } })();
function saveArcadeBest(sc) {
  if (sc > arcadeBest) {
    arcadeBest = sc;
    try { localStorage.setItem(ARCADE_BEST_KEY, String(arcadeBest)); } catch (_) { /* */ }
  }
}
const fxCanvas = $('#fx'), fxg = fxCanvas.getContext('2d');
const minimapEl = $('#minimap'), minimapG = minimapEl ? minimapEl.getContext('2d') : null;
const royaleHudEl = $('#royaleHud'), promptEl = $('#prompt'), locEl = $('#loc'), hintEl = $('#hint'), fpsEl = $('#fps'), padLockHintEl = $('#padLockHint');
const splitMenusLayerEl = $('#splitMenusLayer');
const splitPaneEls = [null, null, null, null];
const prevPaneUnderAtk = [false, false, false, false];
let actorsDirty = true, lastPackedActors = 0, fxWasEmpty = true;
let prevSplitClass = null, prevSplitCount = null, prevCanvasCursor = '';
let prevRoyaleHtml = '', prevRoyaleHidden = true;
let prevPromptHtml = '', prevPromptHidden = true;
let prevLocHintHidden = null, prevPadLockShow = null, prevPadLockText = '';
let lastPadDiagAt = 0;
let minimapCssW = 220, minimapCssH = 220;
let canvasCssW = 1280, canvasCssH = 720;
const canvasRect = { left: 0, top: 0, width: 1280, height: 720 };
const _playerStepOut = [0, 0];
function updateCanvasRect() {
  const r = canvas.getBoundingClientRect();
  canvasRect.left = r.left;
  canvasRect.top = r.top;
  canvasRect.width = r.width || canvasCssW || 1;
  canvasRect.height = r.height || canvasCssH || 1;
}
window.addEventListener('scroll', updateCanvasRect, { passive: true });

function setBodySplitState(splitNow) {
  const sc = splitNow ? String(players.length === 2 ? 2 : 4) : '0';
  if (splitNow !== prevSplitClass) {
    prevSplitClass = splitNow;
    document.body.classList.toggle('split-screen', splitNow);
  }
  if (sc !== prevSplitCount) {
    prevSplitCount = sc;
    document.body.dataset.splitCount = sc;
  }
}
function hideRoyaleHud() {
  if (royaleHudEl && !prevRoyaleHidden) {
    prevRoyaleHidden = true;
    royaleHudEl.classList.add('hidden');
  } else if (royaleHudEl) {
    royaleHudEl.classList.add('hidden');
  }
}

function makeRuntimePlayer(idx) {
  return {
    idx,
    id: `P${idx + 1}`,
    color: PLAYER_COLORS[idx] || '#05d9e8',
    padSlot: -1, // -1 = KB+M / unassigned; 0..7 = explicit Gamepad.index
    x: 0, z: 0, yaw: 0, phase: 0, speed: 0, path: null, visible: false, target: null, loot: null,
    vx: 0, vz: 0, lean: 0, bank: 0, dashAmt: 0, yawVel: 0,
    hero: null,
    menuOpen: false,
    input: null,
    _camTarget: { x: 0, z: 0 },
    _camPos: [0, 10, 0],
    padAim: { dirX: 0, dirZ: 1, dist: 4.2, x: 0, z: 0, sx: -1, sy: -1, enemy: null, aiming: false },
  };
}
const personalMenus = [null, null, null, null];
let lastKbmTime = 0;

// ------------------------------------------------------------------ runtime state
const game = {
  mode: 'boot',      // boot | title | hub | level
  menu: null,        // id of the open menu overlay, if any
  menuStack: [],
  seed: 1337, deepest: 0, levelIndex: 0,
  plan: null, level: null, layout: null,
  world: null,       // { kind, nav, grid, floorY, interact: [...] }
  explored: null,
  hero: null, heroes: [], sim: null, opened: new Set(), stock: null, stockSeed: 0,
  coopCount: 1, coopClasses: ['ronin', 'netrunner', 'gunslinger', 'netsec'], coopEditSlot: 0,
  coopInputs: ['auto', 'auto', 'auto', 'auto'], // 'auto' | 'kbm' | 'none' | 'pad:0'..'pad:7'
  pendingJoin: null, // { padSlot, info, cls, returnMenu }
  levelPartySize: 1, levelScaleTag: 'standard',
  charIdx: 0, vendIdx: 0,
};
const players = [makeRuntimePlayer(0)];
const player = players[0];
const padAim = player.padAim;
const cam = { target: [0, 0], dist: 42, baseDist: 42, view: 0, yaw: viewYaw(0), pitch: -0.95, fov: 38, orbit: 0 };
const grammar = new Grammar();
installLevelRules(grammar);
let renderer = null;

// ------------------------------------------------------------------ worlds
function setWorld(w) {
  game.world = w;
  w.grid = buildGrid(w.prims, w.lights, 2);
  renderer.setScene(w.grid);
  if (game.sim && game.sim.nCraters) game.sim.craterDirty = true;
  actorsDirty = true;
  if (w.kind === 'level') {
    if (mapCacheMeta.layoutRef !== w.layout) invalidateMapCache();
  } else {
    invalidateMapCache();
    if ((w.hub || w.royale) && opts.mapMode !== 'off') {
      buildHubRoyaleMapCache(w, opts.mapMode === 'overlay', opts.mapAlpha || 0.42);
    }
  }
}
function enterHub(spawn) {
  disableFogOfWar();
  closeAllPersonalMenus();
  const h = buildHub(game.seed, grammar);
  setWorld({
    kind: 'hub', prims: h.prims, lights: h.lights, nav: h.nav, floorY: 0,
    interact: [
      { x: h.elevator[0], z: h.elevator[1], r: 4.0, label: 'Use the descent terminal', act: openTerminal },
      { x: h.stalls[0][0], z: h.stalls[0][1], r: 3.6, label: 'Trade with Mags, the fixer', act: openVendor },
    ],
    hub: h,
  });
  game.mode = 'hub';
  document.body.classList.remove('royale', 'arcade');
  hideRoyaleHud();
  game.level = null; game.layout = null;
  makeSim(null);
  // the city patches the whole party up
  for (const st of game.sim.pStates) {
    st.downed = false; st.reviveProg = 0;
    st.hero.hp = st.stats.maxHp; st.hero.en = st.stats.maxEn;
  }
  if (!game.stock || game.stockSeed !== game.deepest) { game.stockSeed = game.deepest; game.stock = vendorStock((Math.random() * 1e9) >>> 0, game.deepest, game.hero.cls); }
  placeParty(spawn || h.spawn, Math.PI);
  audio.setAmbience('hub', opts.rain);
  audio.setMusic('hub');
  persist();
  card('THE HUB', 'NEON ROW', 'the last lit street above the descent', '#05d9e8');
}
function enterLevel(i, savedPartySize) {
  closeAllPersonalMenus();
  game.levelIndex = Math.max(0, Math.min(CAMPAIGN_LEN - 1, i));
  game.deepest = Math.max(game.deepest, game.levelIndex);
  game.level = game.plan[game.levelIndex];
  // Lock the layout's partySize for this floor so save/resume reproduces the exact same geometry
  const lpSize = Math.max(1, Math.min(4, (savedPartySize || players.length || 1) | 0));
  game.levelPartySize = lpSize;
  const lp = layoutParams(game.level, lpSize);
  game.levelScaleTag = lp.scaleTag || 'standard';
  game.layout = generateLayout(game.level.seed, lp);
  game.explored = new Uint8Array(game.layout.W * game.layout.H);
  resetFogOfWar(game.layout);
  game.mode = 'level';
  document.body.classList.remove('royale', 'arcade');
  hideRoyaleHud();
  game.opened = new Set();
  game.world = null;
  rebuildLevel();
  makeSim(game.level);
  // Revive any downed teammates when descending to a fresh floor
  for (const st of game.sim.pStates) {
    if (st.downed || st.hero.hp <= 0) {
      st.downed = false; st.reviveProg = 0;
      st.hero.hp = Math.round(st.stats.maxHp * 0.65);
      st.hero.en = Math.round(st.stats.maxEn * 0.65);
    }
  }
  const L = game.layout, T = LV.T;
  const en = L.entrance.tile, ex = L.exit.tile;
  // spawn on the lift, facing into the room
  placeParty([(en[0] + 0.5) * T, (en[1] + 0.5) * T], 0);
  audio.setAmbience(game.level.theme || 'level', false);
  syncRunMusic();
  audio.play('descend');
  persist();
  const th = THEME_BY_ID[game.level.theme];
  const coopSub = players.length > 1 ? ` · ${players.length}P co-op` : '';
  const sizeSub = lp.scaleTag && lp.scaleTag !== 'standard' ? ` · ${lp.scaleTag}` : '';
  card(`ACT ${game.level.actName}`, th.name.toUpperCase(), `level ${game.level.inAct + 1} of ${game.level.actLength} · depth ${game.level.depth + 1}${sizeSub}${coopSub}`, th.look.neon[0]);
  void ex;
}
function rebuildLevel() {
  const isArcade = game.mode === 'arcade';
  const out = buildLevel(game.layout, game.level, grammar, { view: cam.view, cutaway: opts.cutaway, showPath: opts.showPath });
  const L = game.layout, T = LV.T;
  const same = game.world && game.world.kind === 'level' && game.world.layout === L;
  const next = game.level.nextTheme ? THEME_BY_ID[game.level.nextTheme] : null;
  const arcFloor = () => (game.sim && game.sim.arcade ? game.sim.arcade.floor : game.levelIndex + 1);
  const exitLabel = () => isArcade
    ? `Warp to Arcade Floor ${arcFloor() + 1} (+${arcFloor() * 1000} bonus pts)`
    : game.levelIndex + 1 >= CAMPAIGN_LEN ? 'The bottom. (There is nothing deeper yet.)'
      : next ? `Descend into ${next.name}` : `Descend to depth ${game.level.depth + 2}`;
  const acts = [];
  if (!isArcade) {
    acts.push({ x: (L.entrance.tile[0] + 0.5) * T, z: (L.entrance.tile[1] + 0.5) * T, r: 3.2, label: 'Ride the lift back to the hub', act: () => transition(() => enterHub()) });
  }
  acts.push({
    x: (L.exit.tile[0] + 0.5) * T, z: (L.exit.tile[1] + 0.5) * T, r: 4.2,
    get label() { return bossAlive() ? `Sealed — destroy ${game.sim.boss.name}` : exitLabel(); },
    act: () => {
      if (bossAlive()) { toast('The exit is sealed while the boss lives.', '#ff2a6d'); return; }
      if (isArcade) {
        const ar = game.sim && game.sim.arcade;
        const fl = arcFloor();
        const bonus = fl * 1000;
        const nextCarry = ar
          ? { floor: ar.floor + 1, score: ar.score + bonus, kills: ar.kills, bestCombo: ar.bestCombo }
          : { floor: fl + 1, score: bonus, kills: 0, bestCombo: 0 };
        saveArcadeBest(nextCarry.score);
        transition(() => enterArcadeFloor((game.levelIndex + 1) % CAMPAIGN_LEN, nextCarry));
        return;
      }
      if (game.levelIndex + 1 < CAMPAIGN_LEN) transition(() => enterLevel(game.levelIndex + 1));
    },
  });
  if (!isArcade) acts.push(...caches(L));
  setWorld({
    // physics props come from the first build only; later rebuilds (view turns) keep the live ones
    kind: 'level', prims: out.prims, lights: out.lights, nav: same ? game.world.nav : levelNav(L, out.freeTiles), bodies: same ? game.world.bodies : out.bodies,
    floorY: LV.BASE, layout: L,
    interact: acts,
  });
  game.world.checks = L.checks;
  game.world.stats = { prims: out.prims.length, lights: out.lights.length };
}
// vault rooms hold a cache (the Cache prop sits on the room's center slot)
function caches(L) {
  const T = LV.T, out = [];
  for (const r of L.live) {
    if (r.role !== 'vault') continue;
    const slot = r.slots.find((s) => s.kind === 'center');
    if (!slot) continue;
    const key = r.id;
    const x = (slot.x + 0.5) * T, z = (slot.z + 0.5) * T;
    out.push({ x, z, r: 3.0, get label() { return game.opened.has(key) ? null : 'Crack the cache'; },
      act: () => { if (game.opened.has(key)) return; game.opened.add(key); game.sim.openCache(x, z); audio.play('cache', { pan: panAt(x, z) }); toast('Cache cracked', '#ffd02a'); } });
  }
  return out;
}
function bossAlive() { const b = game.sim && game.sim.boss; return !!(b && !b.dying); }
function makeSim(level, royaleArena, arcadeState) {
  game.sim = new Sim({
    nav: game.world.nav, layout: game.layout, level, theme: level ? THEME_BY_ID[level.theme] : THEME_BY_ID.market,
    hero: game.hero, heroes: game.heroes, seed: level ? level.seed : (game.seed || 7), floorY: game.world.floorY,
    events: onSimEvent, bodies: game.world.bodies, difficulty: opts.difficulty ?? 1.0,
    royale: royaleArena || null,
    arcade: arcadeState || null,
    splitScreen: isSplitActive(),
  });
  game.sim.splitScreen = isSplitActive();
  actorsDirty = true;
}
function enterArcadeFloor(i, carry) {
  closeAllPersonalMenus();
  game.levelIndex = Math.max(0, Math.min(CAMPAIGN_LEN - 1, i));
  game.level = game.plan[game.levelIndex];
  const lpSize = Math.max(1, Math.min(4, (players.length || 1) | 0));
  game.levelPartySize = lpSize;
  // Tight, high-action dungeon footprint for classic Gauntlet pacing
  const lp = Object.assign({}, layoutParams(game.level, lpSize));
  lp.W = Math.min(lp.W, 48 + (lpSize - 1) * 5);
  lp.H = Math.min(lp.H, 48 + (lpSize - 1) * 5);
  game.layout = generateLayout(game.level.seed, lp);
  game.explored = new Uint8Array(game.layout.W * game.layout.H);
  resetFogOfWar(game.layout);
  game.mode = 'arcade';
  document.body.classList.remove('royale');
  document.body.classList.add('arcade');
  game.opened = new Set();
  game.world = null;
  rebuildLevel();
  const arcState = carry || { floor: game.levelIndex + 1, score: 0, kills: 0, bestCombo: 0 };
  makeSim(game.level, null, arcState);
  for (const st of game.sim.pStates) {
    if (st.downed || st.hero.hp <= 0) {
      st.downed = false; st.reviveProg = 0;
      st.hero.hp = Math.round(st.stats.maxHp * 0.75);
      st.hero.en = st.stats.maxEn;
    } else if (arcState.floor > 1) {
      st.hero.hp = Math.min(st.stats.maxHp, st.hero.hp + Math.round(st.stats.maxHp * 0.45));
      st.hero.en = st.stats.maxEn;
      st.hero.stims = Math.min(6, (st.hero.stims || 0) + 1);
    }
  }
  const L = game.layout, T = LV.T;
  const en = L.entrance.tile;
  placeParty([(en[0] + 0.5) * T, (en[1] + 0.5) * T], 0);
  audio.setAmbience(game.level.theme || 'level', false);
  syncRunMusic();
  audio.play('descend');
  const th = THEME_BY_ID[game.level.theme];
  const bossTag = arcState.floor % 3 === 0 ? ' · BOSS FLOOR' : '';
  const coopSub = players.length > 1 ? ` · ${players.length}P co-op` : '';
  card(`GAUNTLET FLOOR ${arcState.floor}`, th.name.toUpperCase(), `smash nexus pods · grab food, overdrive & bombs${bossTag}${coopSub}`, '#ff52f0');
}
function startArcade(classes) {
  const clsList = Array.isArray(classes) ? classes : [classes || 'ronin'];
  game.seed = (Math.random() * 1e9) >>> 0;
  game.heroes = clsList.slice(0, 4).map((c) => newArcadeHero(c || 'ronin'));
  syncRuntimePlayers();
  game.craters = null;
  setSkillBar();
  game.stock = null;
  game.plan = planCampaign(game.seed, CAMPAIGN_LEN);
  game.menuStack = [];
  transition(() => enterArcadeFloor(0, { floor: 1, score: 0, kills: 0, bestCombo: 0 }));
}
function enterRoyale(seed) {
  disableFogOfWar();
  closeAllPersonalMenus();
  game.seed = (seed || ((Math.random() * 1e9) >>> 0)) >>> 0;
  const cg = getCityGrammar();
  const arena = buildRoyaleArena(game.seed, cg, grammar);
  setWorld({
    kind: 'royale',
    prims: arena.prims,
    lights: arena.lights,
    nav: arena.nav,
    bodies: arena.bodies,
    floorY: 0,
    interact: [
      { x: arena.kiosk[0], z: arena.kiosk[1], r: 4.0, label: 'Black-Market Supply Kiosk (buy gear & stims)', act: (pl) => openVendor(pl ? pl.idx : 0) },
    ],
    royale: arena,
  });
  game.mode = 'royale';
  document.body.classList.remove('arcade');
  document.body.classList.add('royale');
  game.level = null;
  game.layout = null;
  makeSim(null, arena);
  for (const st of game.sim.pStates) {
    st.downed = false; st.reviveProg = 0;
    st.hero.hp = st.stats.maxHp; st.hero.en = st.stats.maxEn;
  }
  game.stockSeed = game.seed;
  game.stock = vendorStock((game.seed ^ 0x99) >>> 0, 1, game.hero.cls);
  placeParty(arena.spawn, Math.PI);
  audio.setAmbience('royale', opts.rain);
  syncRunMusic();
  audio.play('descend');
  const coopSub = players.length > 1 ? ` · ${players.length}P co-op` : '';
  card('STREET ROYALE', 'DISTRICT SIEGE', `survive endless waves · bosses every 3 waves${coopSub}`, '#ff2a6d');
}
function startRoyale(classes) {
  const clsList = Array.isArray(classes) ? classes : [classes || 'ronin'];
  game.heroes = clsList.slice(0, 4).map((c) => newHero(c || 'ronin'));
  for (const h of game.heroes) h.credits = 60;
  syncRuntimePlayers();
  game.craters = null;
  setSkillBar();
  game.stock = null;
  game.menuStack = [];
  transition(() => enterRoyale((Math.random() * 1e9) >>> 0));
}
function spatialAt(x, z) {
  if (typeof x !== 'number' || typeof z !== 'number') return { pan: 0, vol: 1 };
  const { right } = camBasis(cam.yaw, cam.pitch);
  let refX = cam.target[0], refZ = cam.target[1], dist = Math.hypot(x - refX, z - refZ);
  if (isSplitRendering() && players.length > 1) {
    dist = 1e9;
    for (const pl of players) {
      const d = Math.hypot(x - pl.x, z - pl.z);
      if (d < dist) { dist = d; refX = pl.x; refZ = pl.z; }
    }
  }
  const dx = x - refX, dz = z - refZ;
  const pan = Math.max(-0.8, Math.min(0.8, (dx * right[0] + dz * right[2]) / 16));
  const vol = dist <= 12 ? 1 : Math.max(0.22, 1 - (dist - 12) / 34);
  return { pan, vol };
}
function panAt(x, z) { return spatialAt(x, z).pan; }
function onSimEvent(type, d) {
  const sp = d && typeof d.x === 'number' ? spatialAt(d.x, d.z) : { pan: 0, vol: 1 };
  const pan = sp.pan, vol = sp.vol;
  if (type === 'attack') { audio.play(d.kind || 'blade', { pan, vol }); return; }
  if (type === 'skill') {
    if (d.lan) { audio.play('lan', { pan, vol, off: !!d.off }); return; }
    const sid = (d.id === 'lockdown' || d.id === 'stasis' || d.id === 'staticcloud') ? 'lockdown'
      : (d.id === 'railslug' || d.id === 'painter') ? 'railslug'
      : (d.id === 'nanitepatch' || d.id === 'meddrone') ? 'heal'
      : (d.id === 'virusscan' || d.id === 'packettrace') ? 'virusscan'
      : (d.id === 'deflect') ? 'block'
      : d.id;
    audio.play(sid, { pan, vol });
    return;
  }
  if (type === 'nova') {
    const nid = (d.id === 'emppurge') ? 'emppurge'
      : (d.id === 'crash') ? 'crash'
      : (d.id === 'blackwall') ? 'blackwall'
      : (d.id === 'orbital') ? 'orbital'
      : (d.id === 'napalm') ? 'napalm'
      : (d.id === 'frag' || d.id === 'barrel') ? 'frag'
      : 'slam';
    audio.play(nid, { pan, vol });
    return;
  }
  if (type === 'dmg') { audio.play('hit', { crit: d.crit, wt: d.wt, shield: d.shield, pan, vol }); return; }
  if (type === 'kill') { audio.play('kill', { elite: d.e && d.e.elite, boss: d.e && d.e.boss, pan, vol }); return; }
  if (type === 'squad_broken') { audio.play('squad_broken', { pan, vol }); return; }
  if (type === 'shield_break') { audio.play('shield_break', { pan, vol }); return; }
  if (type === 'spawner_break') { audio.play('spawner_break', { pan, vol }); return; }
  if (type === 'arcade_overdrive') {
    audio.play('arcade_overdrive', { pan, vol });
    if ((opts.musicMode || 'dynamic') !== 'zone') {
      const h = (game.heroes && game.heroes[d.idx || 0]) || game.hero;
      audio.setMusic(classTrack(h ? h.cls : 'ronin'));
    }
    return;
  }
  if (type === 'arcade_bomb') { audio.play('arcade_bomb', { pan, vol }); return; }
  if (type === 'arcade_combo') { audio.play('arcade_combo', { mult: d.mult, pan, vol }); return; }
  if (type === 'enemy_sniper') { audio.play('enemy_sniper', { pan, vol }); return; }
  if (type === 'enemy_beep') { audio.play('enemy_beep', { pan, vol }); return; }
  if (type === 'enemy_fire') { audio.play('enemy_fire', { sniper: d.sniper, hacker: d.hacker, pan, vol }); return; }
  if (type === 'hurt') { audio.play('hurt', { pan, vol }); return; }
  if (type === 'block') { audio.play('block', { pan, vol }); return; }
  if (type === 'dodge') { audio.play('dodge', { pan, vol }); return; }
  if (type === 'stim') { audio.play('stim', { pan, vol }); return; }
  if (type === 'credits') { audio.play('credits', { pan, vol }); return; }
  if (type === 'pickup_stim') { audio.play('pickup_stim', { pan, vol }); return; }
  if (type === 'explode') { audio.play('explode', { pan, vol }); return; }
  if (type === 'prop_break') { audio.play('prop_break', { pan, vol }); return; }
  if (type === 'levelup') {
    actorsDirty = true;
    audio.play('levelup');
    if (game.mode !== 'arcade') {
      toast(`LEVEL ${d.lvl} — party integrity and energy restored`, '#05d9e8');
      toast(`skill point ready · ${bindLabel(binds, 'skills')} to open the trees`, '#ffd02a');
      persist();
      for (let i = 0; i < players.length; i++) if (personalMenus[i]) renderPersonalMenuPane(i);
    }
  }
  else if (type === 'loot') {
    actorsDirty = true;
    audio.play('loot', { rarity: d.item.rarity, pan });
    const pfx = players.length > 1 && d.idx !== undefined ? `P${d.idx + 1} ` : '';
    toast(`${pfx}picked up ${d.item.name}`, RARITY[d.item.rarity].color);
    persist();
    const lIdx = d.idx !== undefined ? d.idx : 0;
    if (personalMenus[lIdx]) renderPersonalMenuPane(lIdx);
  }
  else if (type === 'full') { audio.play('ui_err'); toast(`${players.length > 1 && d.idx !== undefined ? `P${d.idx + 1} ` : ''}Inventory full (I to manage)`, '#ff2a6d'); }
  else if (type === 'downed') {
    actorsDirty = true;
    audio.play('downed');
    if (personalMenus[d.idx]) closePersonalMenu(d.idx);
    const slot = padSlotForPlayer(d.idx);
    if (slot >= 0) gamepad.rumble(0.95, 0.8, 260, slot);
    toast(`P${d.idx + 1} DOWNED — stand near them to revive!`, '#ff2a6d');
  }
  else if (type === 'revive') {
    actorsDirty = true;
    audio.play('revive');
    const slot = padSlotForPlayer(d.idx);
    if (slot >= 0) gamepad.rumble(0.4, 0.6, 180, slot);
    toast(`P${d.idx + 1} REVIVED!`, PLAYER_COLORS[d.idx] || '#39ff14');
  }
  else if (type === 'boss') { audio.play('boss_kill'); card('ACT CLEARED', d.e.name + ' FALLS', 'the exit is unsealed', THEME_BY_ID[game.level.theme].look.neon[0]); syncRunMusic(); persist(); }
  else if (type === 'royale_boss') { audio.play('boss_kill'); card(`WAVE ${d.wave} BOSS`, d.e.name + ' ELIMINATED', 'high-grade loot dropped on the street', '#ffd02a'); }
  else if (type === 'wave_start') {
    audio.play(d.bossWave ? 'royale_siren' : 'descend');
    syncRunMusic();
    card(d.bossWave ? 'BOSS WAVE' : 'STREET ROYALE', `WAVE ${d.wave}`, d.bossWave ? `boss incoming · ${d.count} hostiles converging` : `${d.count} hostiles converging from surrounding blocks`, d.bossWave ? '#ff2a6d' : '#05d9e8');
  } else if (type === 'wave_clear') {
    audio.play('levelup');
    saveRoyaleBest(d.wave);
    game.stock = vendorStock((Math.random() * 1e9) >>> 0, Math.floor(d.wave * 1.4), game.hero.cls);
    toast(`WAVE ${d.wave} CLEARED · +${d.credBonus} ¢ · +${d.xpBonus} XP · Supply Drop at plaza!`, '#ffd02a');
  } else if (type === 'death') {
    actorsDirty = true;
    audio.play('death');
    closeAllPersonalMenus();
    for (const p of players) { p.path = null; p.target = null; }
    setTimeout(() => {
      if (game.mode === 'arcade' && game.sim && game.sim.arcade) {
        const ar = game.sim.arcade;
        saveArcadeBest(ar.score);
        $('#deathSub').textContent = 'Run ended in the Gauntlet.';
        $('#deathLoss').textContent = `Floor ${ar.floor} · Score ${ar.score.toLocaleString()} · ${ar.kills} kills · Best Combo ×${1 + Math.min(7, Math.floor(ar.bestCombo / 4))} · High Score ${arcadeBest.toLocaleString()}`;
        $('#btnRespawn').textContent = 'Play Gauntlet again';
      } else if (game.mode === 'royale' && game.sim && game.sim.royale) {
        const ry = game.sim.royale;
        saveRoyaleBest(Math.max(0, ry.wave - (ry.state === 'active' ? 1 : 0)));
        $('#deathSub').textContent = 'The district overwhelmed your squad.';
        $('#deathLoss').textContent = `Reached Wave ${ry.wave} · ${ry.kills} kills · Best Wave cleared: ${royaleBest}`;
        $('#btnRespawn').textContent = 'Drop again (new city)';
      } else {
        $('#deathSub').textContent = 'Your signal dropped. A street medic drags you back up the shaft.';
        $('#deathLoss').textContent = `You'll lose ${Math.floor(game.hero.credits * 0.1)} ¢ on the way up.`;
        $('#btnRespawn').textContent = 'Wake up in the hub';
      }
      showMenu('death-menu');
    }, 900);
  }
}
function toast(text, col) {
  const box = $('#toasts');
  const d = document.createElement('div');
  d.textContent = text; d.style.color = col || '#d7f6ff';
  box.appendChild(d);
  setTimeout(() => d.classList.add('out'), 2600);
  setTimeout(() => d.remove(), 3400);
  while (box.children.length > 5) box.firstChild.remove();
}
function spawnOffsetNear(bx, bz, idx) {
  if (idx === 0 || !game.world || !game.world.nav) return [bx, bz];
  const offs = [[1.25, 0], [-1.25, 0], [0, 1.25], [0, -1.25], [1.1, 1.1], [-1.1, 1.1], [1.1, -1.1], [-1.1, -1.1]];
  const nav = game.world.nav;
  for (let k = 0; k < offs.length; k++) {
    const [ox, oz] = offs[(idx - 1 + k) % offs.length];
    if (nav.fits(bx + ox, bz + oz, PLAYER_R)) return [bx + ox, bz + oz];
  }
  return [bx, bz];
}
function placeParty(p, yaw) {
  cam.target = [p[0], p[1]];
  cam.baseDist = 32;
  cam.dist = 32;
  for (let i = 0; i < players.length; i++) {
    const pl = players[i];
    const [sx, sz] = spawnOffsetNear(p[0], p[1], i);
    pl.x = sx; pl.z = sz; pl.yaw = yaw || 0;
    pl.path = null; pl.speed = 0; pl.visible = true; pl.target = null; pl.loot = null;
    pl.hero = game.heroes[i];
    pl._camTarget = { x: sx, z: sz };
    pl._camPos = camPosForTarget(sx, sz, cam.baseDist);
  }
  actorsDirty = true;
}
function placePlayer(p, yaw) { placeParty(p, yaw); }
function makeCoopHero(cls, name) {
  const h = newHero(cls || 'ronin');
  const used = game.heroes.map((x) => x && x.name).concat(loadRoster().map((x) => x.name));
  h.name = (name && String(name).trim().toUpperCase()) || randomHandle(used);
  return ensureHeroMeta(h, game.heroes.length, used);
}
function syncRuntimePlayers() {
  while (players.length < game.heroes.length) {
    const i = players.length;
    const np = makeRuntimePlayer(i);
    const [sx, sz] = spawnOffsetNear(player.x, player.z, i);
    np.x = sx; np.z = sz; np.yaw = player.yaw; np.visible = player.visible;
    np._camTarget = { x: sx, z: sz };
    np._camPos = camPosForTarget(sx, sz, cam.baseDist);
    players.push(np);
  }
  if (players.length > game.heroes.length) players.length = game.heroes.length;
  for (let i = 0; i < players.length; i++) {
    ensureHeroMeta(game.heroes[i], i, game.heroes.slice(0, i).map((x) => x.name));
    players[i].idx = i;
    players[i].id = `P${i + 1}`;
    players[i].color = PLAYER_COLORS[i] || '#05d9e8';
    players[i].hero = game.heroes[i];
    if (!players[i]._camTarget) players[i]._camTarget = { x: players[i].x, z: players[i].z };
    if (!players[i]._camPos) players[i]._camPos = camPosForTarget(players[i].x, players[i].z, cam.baseDist);
    const pref = game.coopInputs[i];
    if (pref && pref.startsWith('pad:')) players[i].padSlot = +pref.slice(4);
    else if (pref === 'kbm' || pref === 'none') players[i].padSlot = -1;
  }
  game.hero = game.heroes[0];
  game.coopCount = game.heroes.length;
  if (game.charIdx >= game.heroes.length) game.charIdx = 0;
  if (game.vendIdx >= game.heroes.length) game.vendIdx = 0;
  if (game.sim) game.sim.splitScreen = isSplitActive();
  syncSplitUi();
  if (!isSplitActive()) closeAllPersonalMenus();
  else layoutPersonalMenuPanes();
  actorsDirty = true;
}
function addCoopPlayer(heroOrCls, padSlot = -1, name = '') {
  if (game.heroes.length >= 4) return -1;
  const idx = game.heroes.length;
  const hero = (heroOrCls && typeof heroOrCls === 'object')
    ? ensureHeroMeta(migrateHero(JSON.parse(JSON.stringify(heroOrCls))), idx)
    : makeCoopHero(heroOrCls || CLASS_IDS[idx % CLASS_IDS.length], name);
  game.coopClasses[idx] = hero.cls;
  game.coopInputs[idx] = padSlot >= 0 ? `pad:${padSlot}` : 'auto';
  game.heroes.push(hero);
  syncRuntimePlayers();
  if (padSlot >= 0) assignPadToPlayer(idx, padSlot);
  if (game.sim) {
    game.sim.syncParty(game.heroes);
    game.sim.splitScreen = isSplitActive();
  }
  persist();
  const sc = partyScale(game.heroes.length);
  toast(`P${idx + 1} · ${hero.name} (${CLASSES[hero.cls].name} LV ${hero.lvl}) joined · Enemies ${sc.hpMult.toFixed(2)}× HP · Loot ${sc.lootMult.toFixed(2)}×`, PLAYER_COLORS[idx]);
  return idx;
}
function removeCoopPlayer(idx) {
  if (idx <= 0 || idx >= game.heroes.length) return;
  closeAllPersonalMenus();
  // Save the departing player's real character back to the persistent roster before removing!
  upsertRosterHeroes([game.heroes[idx]]);
  const left = game.heroes[idx];
  game.heroes.splice(idx, 1);
  players.splice(idx, 1);
  game.coopInputs.splice(idx, 1);
  game.coopInputs.push('auto');
  syncRuntimePlayers();
  if (game.sim) {
    game.sim.syncParty(game.heroes);
    game.sim.splitScreen = isSplitActive();
  }
  persist();
  const sc = partyScale(game.heroes.length);
  toast(`${left.name || `P${idx + 1}`} saved to roster · ${game.heroes.length === 1 ? '1P Solo scaling' : `${game.heroes.length}P Co-op (${sc.hpMult.toFixed(2)}× HP)`}`, '#05d9e8');
}
function setPartySize(n) {
  n = Math.max(1, Math.min(4, n | 0));
  const prev = game.heroes.length;
  if (n !== prev) closeAllPersonalMenus();
  while (game.heroes.length < n) {
    const i = game.heroes.length;
    const cls = game.coopClasses[i] || CLASS_IDS[i % CLASS_IDS.length];
    game.heroes.push(makeCoopHero(cls));
  }
  if (game.heroes.length > n) {
    upsertRosterHeroes(game.heroes.slice(n));
    game.heroes.length = n;
  }
  syncRuntimePlayers();
  if (game.sim) {
    game.sim.syncParty(game.heroes);
    game.sim.splitScreen = isSplitActive();
  }
  persist();
  if (n !== prev) {
    const sc = partyScale(n);
    toast(n === 1 ? 'Switched to 1P Solo scaling' : `${n}P Co-op active · Enemies ${sc.hpMult.toFixed(2)}× HP · Loot ${sc.lootMult.toFixed(2)}×`, '#05d9e8');
  }
}
function persist() {
  if (game.mode === 'royale' || game.mode === 'arcade') return;
  if (game.heroes && game.heroes.length) upsertRosterHeroes(game.heroes);
  save = {
    seed: game.seed, deepest: game.deepest, where: game.mode === 'level' ? 'level' : 'hub', level: game.levelIndex, t: Date.now(),
    levelPartySize: game.mode === 'level' ? game.levelPartySize : players.length,
    hero: game.heroes[0] || game.hero,
    heroes: game.heroes,
  };
  store(SAVE_KEY, save);
}

// ------------------------------------------------------------------ split-screen & non-pausing personal menus
function isGameplayMode() {
  return game.mode === 'hub' || game.mode === 'level' || game.mode === 'royale' || game.mode === 'arcade';
}
function isSplitActive() {
  return opts.splitScreen === 'split' && players.length > 1;
}
function isSplitRendering() {
  return isSplitActive() && isGameplayMode();
}
function getViewportRect(pIdx = 0, count = players.length, W = canvasCssW || window.innerWidth || 1, H = canvasCssH || window.innerHeight || 1) {
  const c = Math.max(1, count | 0);
  if (!isSplitActive() || c <= 1) {
    return { x: 0, y: 0, w: W, h: H, aspect: W / Math.max(1, H), splitCount: 0, vp: 0 };
  }
  const idx = Math.max(0, Math.min(3, pIdx | 0));
  if (c === 2) {
    const hw = W / 2;
    return { x: idx * hw, y: 0, w: hw, h: H, aspect: hw / Math.max(1, H), splitCount: 2, vp: idx };
  }
  const col = idx % 2;
  const row = idx >> 1;
  const hw = W / 2, hh = H / 2;
  return { x: col * hw, y: row * hh, w: hw, h: hh, aspect: hw / Math.max(1, hh), splitCount: 4, vp: idx };
}
function isPadInMenu(si) {
  if (game.menu) return true;
  const pi = playerIdxForPad(si);
  return pi >= 0 && !!personalMenus[pi];
}
function syncSplitUi() {
  const isSplitOpt = opts.splitScreen === 'split';
  const sel = $('#optCoopScreen');
  if (sel) sel.value = opts.splitScreen;
  const coopBtn = $('#coopScreenToggleBtn');
  if (coopBtn) {
    coopBtn.textContent = isSplitOpt
      ? 'Co-op Screen: SPLIT SCREEN (Live Menus)'
      : 'Co-op Screen: SINGLE SCREEN (Shared)';
    coopBtn.classList.toggle('on', isSplitOpt);
    coopBtn.classList.toggle('is-split', isSplitOpt);
    coopBtn.setAttribute('aria-pressed', isSplitOpt ? 'true' : 'false');
  }
  const clsBtn = $('#classScreenToggleBtn');
  if (clsBtn) {
    clsBtn.textContent = isSplitOpt ? 'Screen: SPLIT' : 'Screen: SINGLE';
    clsBtn.classList.toggle('on', isSplitOpt);
    clsBtn.classList.toggle('is-split', isSplitOpt);
    clsBtn.setAttribute('aria-pressed', isSplitOpt ? 'true' : 'false');
  }
  setBodySplitState(isSplitRendering());
}
function setSplitScreen(mode) {
  const next = (mode === true || mode === 'split') ? 'split' : 'shared';
  const changed = opts.splitScreen !== next;
  opts.splitScreen = next;
  store(OPT_KEY, opts);
  closeAllPersonalMenus();
  if (game.sim) game.sim.splitScreen = isSplitActive();
  if (isSplitActive()) {
    for (const pl of players) {
      pl._camTarget = { x: pl.x, z: pl.z };
      pl._camPos = camPosForTarget(pl.x, pl.z, cam.baseDist);
    }
  }
  syncOptions();
  syncSplitUi();
  if (game.world) updateFrameCameraCache(isSplitRendering());
  if (changed) {
    toast(next === 'split'
      ? 'Co-op screen: Split Screen (independent cameras & live menus)'
      : 'Co-op screen: Single Screen (classic shared camera)', '#05d9e8');
  }
}
function toggleSplitScreen() {
  setSplitScreen(opts.splitScreen === 'split' ? 'shared' : 'split');
}
function swallowSlotCompat(slot) {
  if (slot < 0 || !gamepad) return;
  if (typeof gamepad.swallowSlot === 'function') gamepad.swallowSlot(slot);
  else if (typeof gamepad.swallowPad === 'function') gamepad.swallowPad(slot);
}
function nearestVendorInteract(pl) {
  if (!pl || !game.world || !game.world.interact) return null;
  for (const it of game.world.interact) {
    if (!it.label) continue;
    const isVend = it.act === openVendor || /mags|kiosk|trade|vendor/i.test(it.label);
    if (!isVend) continue;
    if (Math.hypot(pl.x - it.x, pl.z - it.z) <= it.r + 1.5) return it;
  }
  return null;
}
function canUseVendor(pIdx) {
  if (game.mode === 'arcade') return false;
  return !!nearestVendorInteract(players[pIdx]);
}
function layoutPersonalMenuPanes() {
  const layer = splitMenusLayerEl || $('#splitMenusLayer');
  if (!layer) return;
  const W = canvasCssW || window.innerWidth || 1280;
  const H = canvasCssH || window.innerHeight || 720;
  const pad = 8;
  for (let i = 0; i < 4; i++) {
    const pane = splitPaneEls[i] || layer.querySelector(`.split-menu-pane[data-pidx="${i}"]`);
    if (!pane) { splitPaneEls[i] = null; continue; }
    if (!personalMenus[i] || i >= players.length || !isSplitActive()) {
      pane.remove();
      splitPaneEls[i] = null;
      prevPaneUnderAtk[i] = false;
      continue;
    }
    splitPaneEls[i] = pane;
    const vp = getViewportRect(i, players.length, W, H);
    pane.style.left = `${Math.round(vp.x + pad)}px`;
    pane.style.top = `${Math.round(vp.y + pad)}px`;
    pane.style.width = `${Math.max(180, Math.round(vp.w - pad * 2))}px`;
    pane.style.height = `${Math.max(140, Math.round(vp.h - pad * 2))}px`;
    pane.classList.toggle('quad', vp.splitCount >= 4);
  }
}
function getPersonalPaneFocusables(pIdx) {
  const layer = splitMenusLayerEl || $('#splitMenusLayer');
  if (!layer) return [];
  const pane = splitPaneEls[pIdx] || layer.querySelector(`.split-menu-pane[data-pidx="${pIdx}"]`);
  if (!pane) return [];
  return Array.from(pane.querySelectorAll('[data-pane-act]:not(:disabled), button:not(:disabled)'))
    .filter((el) => {
      if (el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    });
}
function applyPersonalPaneFocus(pIdx) {
  const pm = personalMenus[pIdx];
  const layer = splitMenusLayerEl || $('#splitMenusLayer');
  if (!pm || !layer) return;
  const pane = splitPaneEls[pIdx] || layer.querySelector(`.split-menu-pane[data-pidx="${pIdx}"]`);
  if (!pane) return;
  for (const old of pane.querySelectorAll('.pad-focus')) old.classList.remove('pad-focus');
  const items = getPersonalPaneFocusables(pIdx);
  if (!items.length) { pm.focusIdx = 0; return; }
  const idx = Math.max(0, Math.min(items.length - 1, pm.focusIdx | 0));
  pm.focusIdx = idx;
  const el = items[idx];
  if (el) {
    el.classList.add('pad-focus');
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
function renderPersonalMenuPane(pIdx) {
  const pm = personalMenus[pIdx];
  const layer = splitMenusLayerEl || $('#splitMenusLayer');
  if (!pm || !layer || !players[pIdx] || !game.sim || !isSplitActive()) {
    if (layer) {
      const old = splitPaneEls[pIdx] || layer.querySelector(`.split-menu-pane[data-pidx="${pIdx}"]`);
      if (old) old.remove();
    }
    splitPaneEls[pIdx] = null;
    prevPaneUnderAtk[pIdx] = false;
    return;
  }
  const pl = players[pIdx];
  const W = canvasCssW || window.innerWidth || 1280;
  const H = canvasCssH || window.innerHeight || 720;
  const vp = getViewportRect(pIdx, players.length, W, H);
  const pad = 8;

  let pane = splitPaneEls[pIdx] || layer.querySelector(`.split-menu-pane[data-pidx="${pIdx}"]`);
  if (!pane) {
    pane = document.createElement('div');
    pane.className = 'split-menu-pane';
    pane.dataset.pidx = String(pIdx);
    layer.appendChild(pane);
    prevPaneUnderAtk[pIdx] = false;
  }
  splitPaneEls[pIdx] = pane;
  const prevBody = pane.querySelector('.split-pane-body');
  if (prevBody) pm.scrollTop = prevBody.scrollTop;

  pane.style.left = `${Math.round(vp.x + pad)}px`;
  pane.style.top = `${Math.round(vp.y + pad)}px`;
  pane.style.width = `${Math.max(180, Math.round(vp.w - pad * 2))}px`;
  pane.style.height = `${Math.max(140, Math.round(vp.h - pad * 2))}px`;
  const accent = pl.color || PLAYER_COLORS[pIdx] || '#05d9e8';
  pane.style.setProperty('--pane-accent', accent);
  pane.style.setProperty('--pc', accent);
  pane.style.setProperty('--fc', accent);
  pane.classList.toggle('quad', vp.splitCount >= 4);

  const pLbl = padLabelsForPlayer(pIdx);
  const ctx = {
    player: pl,
    hero: pl.hero,
    playerIndex: pIdx,
    playerColor: accent,
    accent,
    sim: game.sim,
    vendorItems: (canUseVendor(pIdx) || pm.kind === 'vendor') ? (game.stock || []) : null,
    canVendor: canUseVendor(pIdx),
    mode: game.mode,
    opts,
    activeTab: pm.kind,
    focusIdx: pm.focusIdx || 0,
    padLabels: pLbl.p || pLbl,
    isSplit: isSplitActive(),
  };
  if (typeof renderSplitPane === 'function') {
    renderSplitPane(pane, pm.kind, ctx);
  }
  const newBody = pane.querySelector('.split-pane-body');
  if (newBody && pm.scrollTop) newBody.scrollTop = pm.scrollTop;
  applyPersonalPaneFocus(pIdx);
}
function openPersonalMenu(pIdx = 0, kind = 'inventory') {
  const idx = Math.max(0, Math.min(players.length - 1, pIdx | 0));
  if (!game.sim || game.menu) return false;
  if (!isSplitActive()) {
    if (kind === 'pause') openPause(idx, padSlotForPlayer(idx));
    else if (kind === 'vendor') openVendor(idx);
    else if (kind === 'character') openInventory('skills', idx);
    else openInventory('gear', idx);
    return false;
  }
  const validKinds = ['inventory', 'character', 'vendor', 'pause'];
  const k = validKinds.includes(kind) ? kind : 'inventory';
  if (game.mode === 'arcade' && k !== 'pause') {
    toast('Gauntlet Arcade — pure beat \'em up! Press Esc/Start for menu', '#ff52f0');
    return false;
  }
  const st = game.sim.stateOf(players[idx]);
  if (k !== 'pause' && st && (st.downed || st.hero.hp <= 0)) {
    toast(`P${idx + 1} is downed — wait for revive!`, '#ff2a6d');
    return false;
  }
  if (k === 'vendor' && !game.stock) {
    game.stock = vendorStock((Math.random() * 1e9) >>> 0, game.deepest, (game.heroes[idx] || game.hero)?.cls || 'ronin');
  }
  const existing = personalMenus[idx];
  const vendRef = k === 'vendor' ? nearestVendorInteract(players[idx]) : null;
  personalMenus[idx] = {
    kind: k,
    focusIdx: (existing && existing.kind === k) ? existing.focusIdx : 0,
    scrollTop: (existing && existing.kind === k) ? existing.scrollTop : 0,
    _vendorRef: vendRef,
  };
  const pl = players[idx];
  if (pl) {
    pl.path = null;
    pl.target = null;
    pl.loot = null;
    pl.menuOpen = true;
    pl.input = { mx: 0, mz: 0, attack: false, menuOpen: true };
    if (idx === 0) {
      mouse = null;
      attackHeld.on = false;
      keys.delete('mouse0'); keys.delete('mouse2');
      if (!padState.active && !isIgnoreMouseActive()) releasePointerLock();
    }
  }
  swallowSlotCompat(padSlotForPlayer(idx));
  renderPersonalMenuPane(idx);
  syncPadLockHint();
  return true;
}
function closePersonalMenu(pIdx) {
  const idx = Math.max(0, Math.min(3, pIdx | 0));
  if (!personalMenus[idx]) return;
  personalMenus[idx] = null;
  if (players[idx]) {
    players[idx].menuOpen = false;
    players[idx].input = null;
  }
  const layer = splitMenusLayerEl || $('#splitMenusLayer');
  if (layer) {
    const pane = splitPaneEls[idx] || layer.querySelector(`.split-menu-pane[data-pidx="${idx}"]`);
    if (pane) pane.remove();
  }
  splitPaneEls[idx] = null;
  prevPaneUnderAtk[idx] = false;
  swallowSlotCompat(padSlotForPlayer(idx));
  syncPadLockHint();
  actorsDirty = true;
}
function closeAllPersonalMenus() {
  for (let i = 0; i < 4; i++) {
    if (personalMenus[i]) closePersonalMenu(i);
    splitPaneEls[i] = null;
    prevPaneUnderAtk[i] = false;
  }
  const layer = splitMenusLayerEl || $('#splitMenusLayer');
  if (layer) layer.innerHTML = '';
}
function cyclePersonalMenuTab(pIdx, step = 1) {
  const pm = personalMenus[pIdx];
  if (!pm || game.mode === 'arcade') return;
  const order = ['inventory', 'character'];
  if (canUseVendor(pIdx) || pm.kind === 'vendor') order.push('vendor');
  order.push('pause');
  const cur = order.indexOf(pm.kind);
  const next = order[((cur < 0 ? 0 : cur) + step + order.length) % order.length];
  pm.kind = next;
  pm.focusIdx = 0;
  pm.scrollTop = 0;
  pm._vendorRef = next === 'vendor' ? nearestVendorInteract(players[pIdx]) : null;
  if (next === 'vendor' && !game.stock) {
    game.stock = vendorStock((Math.random() * 1e9) >>> 0, game.deepest, (game.heroes[pIdx] || game.hero)?.cls || 'ronin');
  }
  audio.play('ui_click');
  renderPersonalMenuPane(pIdx);
}
function refreshOpenVendorPanes() {
  for (let i = 0; i < players.length; i++) {
    if (personalMenus[i] && personalMenus[i].kind === 'vendor') renderPersonalMenuPane(i);
  }
}
function handleSplitPaneAction(pIdx, btn) {
  const pm = personalMenus[pIdx];
  const pl = players[pIdx];
  const h = game.heroes[pIdx];
  if (!pm || !pl || !h || !game.sim || !btn || !btn.dataset) return;
  const act = btn.dataset.paneAct;
  const ds = btn.dataset;
  const idx = ds.idx !== undefined && ds.idx !== '' ? +ds.idx : -1;
  const doneHero = () => {
    game.sim.refreshStats(pIdx);
    actorsDirty = true;
    persist();
    if (pIdx === 0) setSkillBar();
    renderPersonalMenuPane(pIdx);
  };

  if (act === 'tab-inv') {
    if (game.mode === 'arcade') return;
    pm.kind = 'inventory'; pm.focusIdx = 0; pm.scrollTop = 0; pm._vendorRef = null;
    renderPersonalMenuPane(pIdx);
  } else if (act === 'tab-char') {
    if (game.mode === 'arcade') return;
    pm.kind = 'character'; pm.focusIdx = 0; pm.scrollTop = 0; pm._vendorRef = null;
    renderPersonalMenuPane(pIdx);
  } else if (act === 'tab-vendor') {
    if (game.mode === 'arcade') return;
    if (!game.stock) game.stock = vendorStock((Math.random() * 1e9) >>> 0, game.deepest, h.cls);
    pm.kind = 'vendor'; pm.focusIdx = 0; pm.scrollTop = 0; pm._vendorRef = nearestVendorInteract(pl);
    renderPersonalMenuPane(pIdx);
  } else if (act === 'tab-pause') {
    pm.kind = 'pause'; pm.focusIdx = 0; pm.scrollTop = 0; pm._vendorRef = null;
    renderPersonalMenuPane(pIdx);
  } else if (act === 'equip' || act === 'use-bag') {
    if (ds.slot === 'stim' || ds.idx === 'stim') {
      if (game.sim.stim(pl)) renderPersonalMenuPane(pIdx);
      else audio.play('ui_err');
      return;
    }
    const it = idx >= 0 ? h.inv[idx] : null;
    if (!it) { audio.play('ui_err'); return; }
    const old = h.eq[it.slot];
    h.eq[it.slot] = it;
    h.inv.splice(idx, 1);
    if (old) h.inv.splice(idx, 0, old);
    audio.play('ui_equip');
    doneHero();
  } else if (act === 'unequip') {
    const slot = ds.slot;
    const it = slot ? h.eq[slot] : null;
    if (!it) return;
    if (h.inv.length >= INV_SIZE) { audio.play('ui_err'); toast(`P${pIdx + 1} Inventory full`, '#ff2a6d'); return; }
    h.eq[slot] = null;
    h.inv.push(it);
    audio.play('ui_equip');
    doneHero();
  } else if (act === 'drop-bag') {
    if (idx < 0 || idx >= h.inv.length) return;
    const it = h.inv.splice(idx, 1)[0];
    if (game.sim && it) game.sim.drop(pl.x, pl.z, 'item', 1, it);
    audio.play('ui_click');
    doneHero();
  } else if (act === 'salvage-bag') {
    if (idx < 0 || idx >= h.inv.length) return;
    const it = h.inv.splice(idx, 1)[0];
    const cred = Math.max(5, Math.round((it.value || 10) * 0.6));
    h.credits += cred;
    audio.play('ui_buy');
    toast(`P${pIdx + 1} salvaged ${it.name} (+${cred} ¢)`, '#ffd02a');
    doneHero();
  } else if (act === 'skill-up') {
    const sid = ds.skill;
    if (sid && learn(h, sid)) {
      audio.play('ui_equip');
      doneHero();
    } else {
      audio.play('ui_err');
    }
  } else if (act === 'skill-slot') {
    const sid = ds.skill;
    if (sid && equipAbility(h, sid)) {
      audio.play('ui_equip');
      doneHero();
    } else {
      audio.play('ui_err');
    }
  } else if (act === 'respec') {
    const cost = respecCost(h);
    if (!pointsSpent(h)) return;
    if (h.credits < cost) { audio.play('ui_err'); toast(`Resetting skills costs ${cost} ¢`, '#ff2a6d'); return; }
    h.credits -= cost;
    respec(h);
    audio.play('ui_buy');
    toast(`P${pIdx + 1} skill points refunded (−${cost} ¢)`, '#ffd02a');
    doneHero();
  } else if (act === 'buy-item') {
    if (ds.slot === 'stim' || ds.idx === 'stim') {
      buyStim(pIdx);
      renderPersonalMenuPane(pIdx);
      return;
    }
    if (!game.stock || idx < 0 || idx >= game.stock.length) {
      audio.play('ui_err');
      refreshOpenVendorPanes();
      return;
    }
    const it = game.stock[idx];
    const price = ds.price !== undefined && ds.price !== '' && !Number.isNaN(+ds.price) ? +ds.price : (it.value * 4);
    if (h.credits < price) { audio.play('ui_err'); toast(`P${pIdx + 1} Not enough credits`, '#ff2a6d'); return; }
    if (h.inv.length >= INV_SIZE) { audio.play('ui_err'); toast(`P${pIdx + 1} Inventory full`, '#ff2a6d'); return; }
    h.credits -= price;
    h.inv.push(game.stock.splice(idx, 1)[0]);
    audio.play('ui_buy');
    persist();
    refreshOpenVendorPanes();
  } else if (act === 'sell-item') {
    if (ds.slot === 'commons' || ds.idx === 'commons') {
      sellCommons(pIdx);
      renderPersonalMenuPane(pIdx);
      return;
    }
    if (idx < 0 || idx >= h.inv.length) return;
    const it = h.inv.splice(idx, 1)[0];
    h.credits += it.value;
    audio.play('ui_buy');
    toast(`P${pIdx + 1} sold ${it.name} for ${it.value} ¢`, '#ffd02a');
    doneHero();
  } else if (act === 'resume') {
    closePersonalMenu(pIdx);
  } else if (act === 'toggle-split') {
    closeAllPersonalMenus();
    toggleSplitScreen();
  } else if (act === 'open-global-options') {
    closeAllPersonalMenus();
    syncOptions();
    game.menuStack = [];
    showMenu('options-menu', padSlotForPlayer(pIdx));
  } else if (act === 'open-coop') {
    closeAllPersonalMenus();
    game.menuStack = [];
    game.menuOwnerPad = padSlotForPlayer(pIdx);
    openCoopMenu();
  } else if (act === 'to-hub') {
    if (game.mode !== 'level') return;
    closeAllPersonalMenus();
    transition(() => enterHub());
  } else if (act === 'to-title') {
    closeAllPersonalMenus();
    persist();
    transition(() => { enterHubBackdrop(); openTitle(); });
  }
}
function handlePersonalPaneNav(pIdx, dir) {
  const pm = personalMenus[pIdx];
  if (!pm) return;
  if (dir === 'cancel' || dir === 'start') {
    audio.play('ui_click');
    closePersonalMenu(pIdx);
    return;
  }
  if (dir === 'toggleInv') {
    if (pm.kind === 'inventory' || pm.kind === 'character') {
      audio.play('ui_click');
      closePersonalMenu(pIdx);
    } else if (game.mode !== 'arcade') {
      pm.kind = 'inventory';
      pm.focusIdx = 0;
      pm.scrollTop = 0;
      pm._vendorRef = null;
      audio.play('ui_click');
      renderPersonalMenuPane(pIdx);
    }
    return;
  }
  if (dir === 'tabPrev' || dir === 'tabNext') {
    cyclePersonalMenuTab(pIdx, dir === 'tabNext' ? 1 : -1);
    return;
  }
  const items = getPersonalPaneFocusables(pIdx);
  if (!items.length) return;
  const curIdx = Math.max(0, Math.min(items.length - 1, pm.focusIdx | 0));
  const cur = items[curIdx];
  if (dir === 'confirm') {
    if (cur) {
      audio.play('ui_click');
      if (cur.dataset && cur.dataset.paneAct) handleSplitPaneAction(pIdx, cur);
      else cur.click();
    }
    return;
  }
  if (dir === 'secondary') {
    if (cur && cur.dataset && (cur.dataset.paneAct === 'equip' || cur.dataset.paneAct === 'use-bag') && cur.dataset.idx !== undefined) {
      handleSplitPaneAction(pIdx, { dataset: { paneAct: 'drop-bag', idx: cur.dataset.idx } });
    } else if (cur && cur._padSecondary) {
      cur._padSecondary();
    }
    return;
  }
  if (dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right') {
    const next = findSpatialNextIn(cur, items, dir);
    if (next) {
      pm.focusIdx = items.indexOf(next);
    } else if (dir === 'down' || dir === 'right') {
      pm.focusIdx = (curIdx + 1) % items.length;
    } else {
      pm.focusIdx = (curIdx - 1 + items.length) % items.length;
    }
    applyPersonalPaneFocus(pIdx);
  }
}

// ------------------------------------------------------------------ menus / HUD
// Per-player independent character & vendor windows (supports 1-4 side-by-side windows in co-op!)
const openChars = new Map(); // playerIdx -> { tab, focusEl, focusKey }
const openVends = new Map(); // playerIdx -> { focusEl, focusKey }

function resolveMenuOwnerPad() {
  if (!gamepad) return -1;
  if (game.menu === 'join-menu' && game.pendingJoin && game.pendingJoin.padSlot >= 0) {
    return game.pendingJoin.padSlot;
  }
  if (typeof game.menuOwnerPad === 'number' && game.menuOwnerPad >= 0) {
    const st = gamepad.getSlot(game.menuOwnerPad);
    if (st && st.connected) return game.menuOwnerPad;
  }
  const p0 = padSlotForPlayer(0);
  if (p0 >= 0) {
    const st = gamepad.getSlot(p0);
    if (st && st.connected) return p0;
  }
  const conn = gamepad.connectedSlots();
  return conn.length ? conn[0] : -1;
}
function showMenu(id, ownerPad) {
  const same = id && game.menu === id;
  if (id) closeAllPersonalMenus();
  game.capture = null; // a controls slot waiting for a key or controller button
  if (gamepad && gamepad.cancelCapture) gamepad.cancelCapture();
  if (!id) game.menuOwnerPad = -1;
  else if (typeof ownerPad === 'number') game.menuOwnerPad = ownerPad;
  if (id !== 'inventory-menu') openChars.clear();
  if (id !== 'vendor-menu') openVends.clear();
  for (const m of $$('.menu')) m.classList.add('hidden');
  $('#itemPop').classList.add('hidden');
  attackHeld.on = false;
  mouse = null;
  keys.delete('mouse0'); keys.delete('mouse2');
  const prevMenu = game.menu;
  if (id) $('#' + id).classList.remove('hidden');
  game.menu = id;
  if (prevMenu === 'class-menu' && id !== 'class-menu') syncRunMusic();
  $('#hud').classList.toggle('hidden', !!id || game.mode === 'title' || game.mode === 'boot');
  if (!same) {
    clearPadFocus();
    if (id && id !== 'inventory-menu' && id !== 'vendor-menu' && id !== 'class-menu' && gamepad && gamepad.isActive()) setTimeout(() => focusDefaultMenuEl(), 0);
  }
  actorsDirty = true;
  syncPadLockHint();
  syncPadMenuLegend();
}
function pushMenu(id) { game.menuStack.push(game.menu); showMenu(id); }
function popMenu() { showMenu(game.menuStack.pop() || null); }
function openTitle() {
  closeAllPersonalMenus();
  game.mode = 'title';
  document.body.classList.remove('royale', 'arcade');
  setBodySplitState(false);
  hideRoyaleHud();
  actorsDirty = true;
  for (const p of players) p.visible = false;
  $('#btnContinue').disabled = !save;
  const pCount = save && save.heroes && save.heroes.length > 1 ? ` · ${save.heroes.length}P co-op` : '';
  const parts = [];
  if (save) parts.push(`descent: depth ${save.deepest + 1} · ${save.where === 'level' ? 'in the depths' : 'in the hub'}${pCount}`);
  if (arcadeBest > 0) parts.push(`arcade high score: ${arcadeBest.toLocaleString()}`);
  if (royaleBest > 0) parts.push(`street royale best: wave ${royaleBest}`);
  $('#saveNote').textContent = parts.join('  |  ');
  game.menuStack = [];
  showMenu('title-menu', -1);
}
function openPause(pIdx, ownerPad) {
  if (game.mode !== 'hub' && game.mode !== 'level' && game.mode !== 'royale' && game.mode !== 'arcade') return;
  if (typeof pIdx === 'number' && pIdx >= 0 && pIdx < players.length) game.charIdx = pIdx;
  $('#btnRecall').classList.toggle('hidden', game.mode !== 'level');
  $('#btnPauseChar').classList.toggle('hidden', game.mode === 'arcade');
  $('#btnPauseChar').textContent = players.length > 1
    ? `Character / Gear / Skills (P${game.charIdx + 1} · switch P1–P${players.length})`
    : 'Character / Gear / Skills';
  $('#btnCoop').textContent = `Local co-op party (${players.length}P active)…`;
  $('#pauseWhere').textContent = whereText();
  game.menuStack = [];
  showMenu('pause-menu', typeof ownerPad === 'number' ? ownerPad : -1);
}
function renderPlayerInputRows(root, count, classes, allowRemove, onUpdate) {
  root.innerHTML = '';
  const connSlots = gamepad ? gamepad.connectedSlots() : [];
  const allPadSlots = Array.from(new Set([...connSlots, 0, 1, 2, 3])).sort((a, b) => a - b);

  for (let i = 0; i < count; i++) {
    const row = document.createElement('div');
    row.className = 'coop-inprow';
    row.style.setProperty('--pc', PLAYER_COLORS[i]);

    const tag = document.createElement('span');
    tag.className = 'ptag';
    tag.textContent = `P${i + 1}`;
    row.appendChild(tag);

    const clsName = document.createElement('span');
    clsName.className = 'pcls';
    clsName.textContent = CLASSES[classes[i] || 'ronin'].name;
    row.appendChild(clsName);

    const sel = document.createElement('select');
    sel.dataset.focusKey = `inp:${i}`;
    const curVal = currentInputValue(i);
    const addOpt = (v, t) => {
      const o = document.createElement('option');
      o.value = v; o.textContent = t;
      if (v === curVal) o.selected = true;
      sel.appendChild(o);
    };
    if (i === 0) {
      addOpt('auto', 'Auto (KB+M + first pad)');
      addOpt('kbm', 'Keyboard & Mouse only');
    } else {
      addOpt('auto', 'Auto (press Start/stick on any free pad)');
      addOpt('none', 'Unassigned');
    }
    for (const s of allPadSlots) {
      const st = gamepad.getSlot(s);
      const shortName = st && st.connected ? `${padLabels(st.style).name} — ${st.id.slice(0, 26)}` : 'not connected';
      const owner = players.findIndex((p, pi) => pi !== i && pi < count && p.padSlot === s);
      const taken = owner >= 0 ? ` [currently P${owner + 1}]` : '';
      addOpt(`pad:${s}`, `Pad #${padNum(s)} (${shortName})${taken}`);
    }
    sel.onchange = () => {
      setPlayerInputPref(i, sel.value);
      onUpdate();
    };
    row.appendChild(sel);

    if (allowRemove && i > 0) {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'rm';
      rm.dataset.focusKey = `rm:${i}`;
      rm.textContent = 'Remove';
      rm.onclick = () => { removeCoopPlayer(i); onUpdate(); };
      row.appendChild(rm);
    }
    root.appendChild(row);
  }
}

function availableRoster() {
  const activeIds = new Set(game.heroes.map((h) => h && h.id).filter(Boolean));
  return loadRoster().filter((h) => !activeIds.has(h.id));
}
function openJoinSelect(padSlot, info, returnMenu = null) {
  if (players.length >= 4) return false;
  const nextIdx = players.length;
  const avail = availableRoster();
  const defaultCls = CLASS_IDS[nextIdx % CLASS_IDS.length];
  const usedNames = game.heroes.map((h) => h && h.name).concat(avail.map((h) => h.name));
  game.pendingJoin = {
    padSlot,
    info,
    mode: avail.length ? 'roster' : 'create',
    rosterId: avail.length ? avail[0].id : null,
    cls: defaultCls,
    name: randomHandle(usedNames),
    returnMenu,
  };
  const col = PLAYER_COLORS[nextIdx] || '#05d9e8';
  const padDesc = padSlot >= 0 && info
    ? `${info.labels.name} Pad #${padNum(padSlot)}`
    : 'Unassigned (assign in Co-op Party or press a controller)';
  $('#joinTitle').textContent = `PLAYER ${nextIdx + 1} JOINING`;
  $('#joinTitle').style.color = col;
  $('#joinSub').textContent = `${padDesc} — load a saved character from your roster or create a new Level 1 character.`;

  const nameInp = $('#joinNameInput');
  nameInp.value = game.pendingJoin.name;
  nameInp.oninput = () => { if (game.pendingJoin) { game.pendingJoin.name = nameInp.value.toUpperCase(); drawBtn(); } };
  $('#btnJoinRandName').onclick = () => {
    if (!game.pendingJoin) return;
    game.pendingJoin.name = randomHandle([game.pendingJoin.name, ...usedNames]);
    nameInp.value = game.pendingJoin.name;
    drawBtn();
  };

  const drawBtn = () => {
    const pj = game.pendingJoin;
    if (!pj) return;
    const btn = $('#btnJoinGo');
    btn.style.borderColor = col;
    if (pj.mode === 'roster') {
      const pick = availableRoster().find((h) => h.id === pj.rosterId);
      btn.disabled = !pick;
      btn.textContent = pick ? `Load P${nextIdx + 1} · ${pick.name} (${CLASSES[pick.cls].name} LV ${pick.lvl})` : 'Select a character';
    } else {
      btn.disabled = false;
      const nm = (pj.name || 'RUNNER').trim() || 'RUNNER';
      btn.textContent = `Create P${nextIdx + 1} · ${nm} (${CLASSES[pj.cls].name} LV 1)`;
    }
  };

  const draw = () => {
    const pj = game.pendingJoin;
    if (!pj) return;
    const list = availableRoster();
    if (pj.mode === 'roster' && !list.length) pj.mode = 'create';
    if (pj.mode === 'roster' && !list.some((h) => h.id === pj.rosterId)) pj.rosterId = list[0] ? list[0].id : null;

    const tabs = $('#joinTabs');
    tabs.innerHTML = '';
    for (const [id, lbl] of [['roster', `Saved Roster (${list.length})`], ['create', '+ Create New Character (LV 1)']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = lbl;
      b.className = pj.mode === id ? 'on' : '';
      b.disabled = id === 'roster' && !list.length;
      b.onclick = () => { pj.mode = id; draw(); focusJoinDefault(); };
      tabs.appendChild(b);
    }

    const rBox = $('#joinRosterBox');
    const cBox = $('#joinCreateBox');
    if (pj.mode === 'roster') {
      rBox.classList.remove('hidden');
      cBox.classList.add('hidden');
      renderRosterPicker(rBox, list, pj.rosterId, (hid) => {
        pj.rosterId = hid;
        draw();
      }, (hid) => {
        deleteRosterHero(hid);
        draw();
      });
    } else {
      rBox.classList.add('hidden');
      cBox.classList.remove('hidden');
      nameInp.value = pj.name;
      renderClassSelect($('#joinClassList'), pj.cls, (id) => {
        pj.cls = id;
        draw();
      });
      const cards = Array.from($('#joinClassList').querySelectorAll('.ccard'));
      cards.forEach((c, ci) => { c.dataset.clsId = CLASS_IDS[ci]; });
    }
    drawBtn();
  };

  const focusJoinDefault = () => {
    if (!gamepad.isActive()) return;
    setTimeout(() => {
      const sel = $('#join-menu .rcard.sel') || $('#join-menu .ccard.sel') || $('#join-menu button:not(:disabled)');
      if (sel) setPadFocus(sel);
    }, 0);
  };

  game.pendingJoin._redraw = draw;
  game.pendingJoin._focus = focusJoinDefault;
  draw();
  if (padSlot >= 0) gamepad.swallowPad(padSlot);
  showMenu('join-menu');
  focusJoinDefault();
  return true;
}
function confirmHotJoin() {
  const pj = game.pendingJoin;
  if (!pj) { showMenu(null); return; }
  const padSlot = pj.padSlot;
  if (pj.mode === 'roster') {
    const pick = availableRoster().find((h) => h.id === pj.rosterId);
    if (!pick) { audio.play('ui_err'); return; }
    game.pendingJoin = null;
    addCoopPlayer(pick, padSlot);
  } else {
    const nm = ($('#joinNameInput').value || pj.name || '').trim().toUpperCase();
    game.pendingJoin = null;
    addCoopPlayer(pj.cls, padSlot, nm);
  }
  if (padSlot >= 0) gamepad.swallowPad(padSlot);
  audio.play('revive');
  if (pj.returnMenu === 'coop-menu') openCoopMenu();
  else showMenu(null);
}
function cancelHotJoin() {
  const pj = game.pendingJoin;
  game.pendingJoin = null;
  if (pj && pj.padSlot >= 0) gamepad.swallowPad(pj.padSlot);
  if (pj && pj.returnMenu === 'coop-menu') openCoopMenu();
  else showMenu(null);
}

function openCoopMenu() {
  const redraw = () => {
    const conn = gamepad.connectedSlots();
    renderCoopSetup($('#coopMenuBody'), {
      count: game.heroes.length,
      classes: game.heroes.map((h, i) => h ? h.cls : game.coopClasses[i]),
      activeSlot: -1,
      inputLabels: game.heroes.map((_, i) => inputLabelForPlayer(i)),
      midRun: true,
    }, {
      setCount: (n) => { setPartySize(n); redraw(); },
      cycleClass: (i) => {
        if (i === 0) return;
        const cur = game.heroes[i];
        const nextCls = CLASS_IDS[(CLASS_IDS.indexOf(cur.cls) + 1) % CLASS_IDS.length];
        game.coopClasses[i] = nextCls;
        if (pointsSpent(cur) === 0 && cur.lvl === 1) {
          game.heroes[i] = makeCoopHero(nextCls, cur.name);
          game.heroes[i].id = cur.id;
          syncRuntimePlayers();
          if (game.sim) game.sim.syncParty(game.heroes);
          persist();
        } else {
          toast(`P${i + 1} already spent skill points — reset skills or start a new run to change class`, '#ffd02a');
        }
        redraw();
      },
    });
    renderPlayerInputRows($('#coopInputs'), game.heroes.length, game.heroes.map((h) => h.cls), true, redraw);
    $('#btnCoopAdd').disabled = game.heroes.length >= 4;
    $('#coopPadNote').textContent = conn.length
      ? `Detected controller slots: ${conn.map((s) => `#${s + 1}`).join(', ')}. Press Start/A on any unassigned controller during gameplay to hot-join with character select.`
      : 'No controllers detected yet. Press any button on a connected Xbox or Nintendo Pro controller for the browser to wake it up.';
    syncSplitUi();
  };
  redraw();
  if (game.menu !== 'coop-menu') pushMenu('coop-menu');
}
function openTerminal(who) {
  const box = $('#termActs');
  box.innerHTML = '';
  const acts = new Map();
  for (const L of game.plan) {
    if (L.index > game.deepest + 0) continue;
    if (!acts.has(L.act)) acts.set(L.act, []);
    acts.get(L.act).push(L);
  }
  for (const [, list] of acts) {
    const th = THEME_BY_ID[list[0].theme];
    const d = document.createElement('div');
    d.className = 'act';
    d.style.borderColor = th.look.neon[0];
    d.innerHTML = `<b style="color:${th.look.neon[0]}">ACT ${list[0].actName} · ${th.name}</b><small>${th.blurb}</small>`;
    const row = document.createElement('div');
    row.className = 'levels';
    for (const L of list) {
      const b = document.createElement('button');
      b.textContent = L.depth + 1;
      b.title = `depth ${L.depth + 1} · level ${L.inAct + 1}/${L.actLength}`;
      b.onclick = () => { showMenu(null); transition(() => enterLevel(L.index)); };
      row.appendChild(b);
    }
    d.appendChild(row);
    box.appendChild(d);
  }
  game.menuStack = [];
  const owner = who && typeof who.idx === 'number' ? padSlotForPlayer(who.idx) : -1;
  showMenu('terminal', owner);
}
function charWinEl(idx) { return $(`#charWin-${idx}`); }
function charWinFocusables(idx) {
  const root = charWinEl(idx);
  if (!root) return [];
  return Array.from(root.querySelectorAll('button:not(:disabled), select, .cell, .node, summary'))
    .filter((el) => {
      if (el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    });
}
function setCharWinFocus(idx, el) {
  const st = openChars.get(idx);
  if (!st) return;
  if (st.focusEl) st.focusEl.classList.remove('pad-focus');
  st.focusEl = el || null;
  st.focusKey = (el && el.dataset && el.dataset.focusKey) || null;
  const win = charWinEl(idx);
  const inlineTip = openChars.size > 1 && win ? win.querySelector('.cw-tip') : null;
  if (openChars.size > 1) hideTip();
  if (!el) {
    if (inlineTip) { inlineTip.classList.add('hidden'); inlineTip.innerHTML = ''; }
    else hideTip();
    return;
  }
  el.classList.add('pad-focus');
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  showTipForEl(el, inlineTip);
}
function focusCharWinDefault(idx, keepKey, keepPt) {
  const st = openChars.get(idx);
  if (!st) return;
  const items = charWinFocusables(idx);
  if (!items.length) { setCharWinFocus(idx, null); return; }
  if (keepKey) {
    const exact = items.find((el) => el.dataset && el.dataset.focusKey === keepKey);
    if (exact) { setCharWinFocus(idx, exact); return; }
  }
  if (keepPt) {
    let best = items[0], bd = 1e9;
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(r.left + r.width * 0.5 - keepPt[0], r.top + r.height * 0.5 - keepPt[1]);
      if (d < bd) { bd = d; best = el; }
    }
    setCharWinFocus(idx, best);
    return;
  }
  let pref = null;
  if (st.tab === 'gear') {
    pref = items.find((el) => el.classList.contains('cell') && !el.classList.contains('eq') && el._tipHtml)
      || items.find((el) => el.classList.contains('cell') && el._tipHtml)
      || items.find((el) => el.classList.contains('cell'));
  } else if (st.tab === 'skills') {
    pref = items.find((el) => el.classList.contains('node') && el.classList.contains('can'))
      || items.find((el) => el.classList.contains('node'));
  } else {
    pref = items.find((el) => el.tagName === 'SUMMARY');
  }
  setCharWinFocus(idx, pref || items[0]);
}
function renderCharWindow(idx, preserveFocus = true) {
  const st = openChars.get(idx);
  if (!st || !game.sim) return;
  const h = game.heroes[idx];
  if (!h) { closeCharWindow(idx); return; }
  const keepKey = preserveFocus ? st.focusKey : null;
  let keepPt = null;
  if (preserveFocus && st.focusEl && st.focusEl.isConnected) {
    const r = st.focusEl.getBoundingClientRect();
    keepPt = [r.left + r.width * 0.5, r.top + r.height * 0.5];
  }

  const host = $('#charWindows');
  host.dataset.count = String(openChars.size);
  let win = charWinEl(idx);
  if (!win) {
    win = document.createElement('div');
    win.className = 'char-win';
    win.id = `charWin-${idx}`;
    win.style.setProperty('--pc', PLAYER_COLORS[idx] || '#05d9e8');
    host.appendChild(win);
  }
  win.innerHTML = '';

  const bar = document.createElement('div');
  bar.className = 'cw-bar';
  const padLbl = inputLabelForPlayer(idx);
  bar.innerHTML = `<span class="cw-tag">P${idx + 1} · ${h.name || 'RUNNER'}</span><span class="cw-hint">${padLbl}</span>`;
  const clsBtn = document.createElement('button');
  clsBtn.type = 'button';
  clsBtn.className = 'cw-close';
  clsBtn.dataset.focusKey = 'cw:close';
  clsBtn.textContent = 'Close';
  clsBtn.onclick = () => closeCharWindow(idx);
  bar.appendChild(clsBtn);
  win.appendChild(bar);

  const body = document.createElement('div');
  win.appendChild(body);
  const tipBox = document.createElement('div');
  tipBox.className = 'cw-tip hidden';
  win.appendChild(tipBox);
  const note = document.createElement('div');
  note.className = 'note';
  note.textContent = st.tab === 'gear' ? `${h.inv.length} / ${INV_SIZE} · click: equip · shift-click / right-click: drop · click a worn slot to take it off`
    : st.tab === 'stats' ? 'click a stat to fold its breakdown · every number shows where it comes from'
      : 'click a node to spend a point · hover or focus for the next rank';
  win.appendChild(note);

  const redraw = (keep = true) => renderCharWindow(idx, keep);
  const on = Object.assign(invActions(() => redraw(true), idx), {
    tab: (t) => { st.tab = t; game.charTab = t; redraw(false); },
    learn: (id) => { if (learn(h, id)) { game.sim.refreshStats(idx); actorsDirty = true; audio.play('ui_equip'); persist(); redraw(true); if (idx === 0) setSkillBar(); } },
    equipSkill: (abId) => { if (equipAbility(h, abId)) { game.sim.refreshStats(idx); actorsDirty = true; audio.play('ui_equip'); persist(); redraw(true); if (idx === 0) setSkillBar(); } },
    respec: () => {
      const cost = respecCost(h);
      if (!pointsSpent(h)) return;
      if (h.credits < cost) { audio.play('ui_err'); toast(`Resetting skills costs ${cost} ¢`, '#ff2a6d'); return; }
      h.credits -= cost; respec(h); game.sim.refreshStats(idx); actorsDirty = true; audio.play('ui_buy'); persist(); redraw(true); if (idx === 0) setSkillBar(); toast(`skill points refunded (−${cost} ¢)`, '#ffd02a');
    },
  });
  renderCharacter(body, h, st.tab, on, { depth: game.mode === 'level' ? game.level.depth : 0 });

  const ps = padStateForPlayer(idx);
  if (gamepad && (gamepad.isActive() || (ps && ps.connected))) {
    focusCharWinDefault(idx, keepKey, keepPt);
  }
}
function syncAllCharWindowTips() {
  const host = $('#charWindows');
  if (host) host.dataset.count = String(Math.max(1, openChars.size));
  for (const [pi, st] of openChars.entries()) {
    if (st.focusEl && st.focusEl.isConnected) setCharWinFocus(pi, st.focusEl);
  }
}
function openInventory(tab, pIdx) {
  if (!game.sim) return;
  const idx = Math.max(0, Math.min(game.heroes.length - 1, typeof pIdx === 'number' ? pIdx : (game.charIdx || 0)));
  game.charIdx = idx;
  const wantTab = tab || (openChars.has(idx) ? openChars.get(idx).tab : null) || game.charTab || 'gear';
  game.charTab = wantTab;
  if (!openChars.has(idx)) {
    openChars.set(idx, { tab: wantTab, focusEl: null, focusKey: null });
  } else {
    openChars.get(idx).tab = wantTab;
  }
  const wasOpen = game.menu === 'inventory-menu';
  if (!wasOpen) {
    $('#charWindows').innerHTML = '';
    showMenu('inventory-menu');
  }
  renderCharWindow(idx, false);
  syncAllCharWindowTips();
  syncPadMenuLegend();
}
function closeCharWindow(idx) {
  openChars.delete(idx);
  const el = charWinEl(idx);
  if (el) el.remove();
  if (openChars.size === 0) {
    showMenu(null);
  } else {
    syncAllCharWindowTips();
    syncPadMenuLegend();
  }
}
// toggle a player's personal character window (Select / View / - or I / P / K)
function toggleChar(tab, pIdx) {
  if (game.mode === 'arcade') {
    toast('Gauntlet Arcade — pure beat \'em up! Smash pods for Food, Overdrive & Bombs', '#ff52f0');
    return;
  }
  const wantIdx = Math.max(0, Math.min(game.heroes.length - 1, typeof pIdx === 'number' ? pIdx : 0));
  if (isSplitActive() && !game.menu && game.sim && isGameplayMode()) {
    const mapped = tab === 'skills' || tab === 'stats' ? 'character' : 'inventory';
    const cur = personalMenus[wantIdx];
    if (cur && (!tab || cur.kind === mapped)) {
      closePersonalMenu(wantIdx);
    } else {
      openPersonalMenu(wantIdx, mapped);
    }
    return;
  }
  if (game.menu === 'inventory-menu' && openChars.has(wantIdx)) {
    const cur = openChars.get(wantIdx);
    if (!tab || cur.tab === tab) closeCharWindow(wantIdx);
    else openInventory(tab, wantIdx);
    return;
  }
  if ((!game.menu || game.menu === 'inventory-menu') && game.sim && game.heroes.some((h) => h.hp > 0)) {
    openInventory(tab || 'gear', wantIdx);
  }
}
// the skill bar shows this class's equipped active abilities (4 slots including LAN!)
function setSkillBar() {
  if (!game.hero) return;
  const h = game.hero;
  for (const slot of SKILL_SLOTS) {
    const id = abilityId(h, slot), a = abilityFor(h, slot);
    const el = $(`#sk-${slot}`);
    if (!el || !a) continue;
    el.querySelector('.n').textContent = a.name.split(' ')[0].slice(0, 7).toLowerCase();
    el.querySelector('.g').textContent = SKILL_GLYPH[id] || '◉';
    el.title = `${a.name} — ${a.desc}`;
  }
  const W = h.eq.weapon;
  $('#sk-attack .n').textContent = !W ? 'fists'
    : W.aoe360 ? 'slam'
    : W.splash ? (W.wt === 'scan' ? 'pulse' : 'blast')
    : W.chains ? 'chain'
    : W.pellets > 1 ? (W.wt === 'scan' ? 'sweep' : 'spread')
    : W.wt === 'gun' ? 'shoot' : W.wt === 'deck' ? 'bolt' : W.wt === 'scan' ? 'beam' : 'blade';
  $('#sk-attack .g').textContent = W && (W.wt === 'gun' || W.wt === 'deck' || W.wt === 'scan') ? '⌖' : '⟋';
  refreshKeyHints();
}
function invActions(redraw, idx = 0) {
  const h = game.heroes[idx] || game.hero;
  const pl = players[idx] || player;
  const done = () => { game.sim.refreshStats(idx); actorsDirty = true; persist(); redraw(); if (idx === 0) setSkillBar(); };
  return {
    equip: (i) => { const it = h.inv[i]; const old = h.eq[it.slot]; h.eq[it.slot] = it; h.inv.splice(i, 1); if (old) h.inv.splice(i, 0, old); audio.play('ui_equip'); done(); },
    unequip: (slot) => { const it = h.eq[slot]; if (!it) return; if (h.inv.length >= INV_SIZE) { audio.play('ui_err'); toast('Inventory full', '#ff2a6d'); return; } h.eq[slot] = null; h.inv.push(it); audio.play('ui_equip'); done(); },
    drop: (i) => { const it = h.inv.splice(i, 1)[0]; if (game.sim) game.sim.drop(pl.x, pl.z, 'item', 1, it); audio.play('ui_click'); done(); },
    sell: (i) => { const it = h.inv.splice(i, 1)[0]; h.credits += it.value; audio.play('ui_buy'); toast(`sold ${it.name} for ${it.value} ¢`, '#ffd02a'); done(); },
  };
}
function vendWinEl(idx) { return $(`#vendWin-${idx}`); }
function vendWinFocusables(idx) {
  const root = vendWinEl(idx);
  if (!root) return [];
  return Array.from(root.querySelectorAll('button:not(:disabled), .cell'))
    .filter((el) => {
      if (el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    });
}
function setVendWinFocus(idx, el) {
  const st = openVends.get(idx);
  if (!st) return;
  if (st.focusEl) st.focusEl.classList.remove('pad-focus');
  st.focusEl = el || null;
  st.focusKey = (el && el.dataset && el.dataset.focusKey) || null;
  const win = vendWinEl(idx);
  const inlineTip = openVends.size > 1 && win ? win.querySelector('.cw-tip') : null;
  if (openVends.size > 1) hideTip();
  if (!el) {
    if (inlineTip) { inlineTip.classList.add('hidden'); inlineTip.innerHTML = ''; }
    else hideTip();
    return;
  }
  el.classList.add('pad-focus');
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  showTipForEl(el, inlineTip);
}
function focusVendWinDefault(idx, keepKey, keepPt) {
  const st = openVends.get(idx);
  if (!st) return;
  const items = vendWinFocusables(idx);
  if (!items.length) { setVendWinFocus(idx, null); return; }
  if (keepKey) {
    const exact = items.find((el) => el.dataset && el.dataset.focusKey === keepKey);
    if (exact) { setVendWinFocus(idx, exact); return; }
  }
  if (keepPt) {
    let best = items[0], bd = 1e9;
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(r.left + r.width * 0.5 - keepPt[0], r.top + r.height * 0.5 - keepPt[1]);
      if (d < bd) { bd = d; best = el; }
    }
    setVendWinFocus(idx, best);
    return;
  }
  const pref = items.find((el) => el.classList.contains('cell') && el._tipHtml)
    || items.find((el) => el.classList.contains('cell'))
    || items[0];
  setVendWinFocus(idx, pref);
}
function renderVendWindow(idx, preserveFocus = true) {
  const st = openVends.get(idx);
  if (!st) return;
  const h = game.heroes[idx];
  if (!h) { closeVendWindow(idx); return; }
  const keepKey = preserveFocus ? st.focusKey : null;
  let keepPt = null;
  if (preserveFocus && st.focusEl && st.focusEl.isConnected) {
    const r = st.focusEl.getBoundingClientRect();
    keepPt = [r.left + r.width * 0.5, r.top + r.height * 0.5];
  }

  const host = $('#vendWindows');
  host.dataset.count = String(openVends.size);
  let win = vendWinEl(idx);
  if (!win) {
    win = document.createElement('div');
    win.className = 'vend-win';
    win.id = `vendWin-${idx}`;
    win.style.setProperty('--pc', PLAYER_COLORS[idx] || '#05d9e8');
    host.appendChild(win);
  }
  win.innerHTML = '';

  const bar = document.createElement('div');
  bar.className = 'cw-bar';
  const stimPrice = 20 + game.deepest * 3;
  bar.innerHTML = `<span class="cw-tag">MAGS · P${idx + 1} ${h.name || 'RUNNER'}</span><span class="cw-hint" style="color:#ffd02a">${h.credits} ¢ · stims ×${h.stims}</span>`;
  const clsBtn = document.createElement('button');
  clsBtn.type = 'button';
  clsBtn.className = 'cw-close';
  clsBtn.dataset.focusKey = 'vw:close';
  clsBtn.textContent = 'Leave';
  clsBtn.onclick = () => closeVendWindow(idx);
  bar.appendChild(clsBtn);
  win.appendChild(bar);

  const vend = document.createElement('div');
  vend.className = 'vend';
  const leftCol = document.createElement('div');
  leftCol.innerHTML = '<h3>FOR SALE</h3>';
  const stockBox = document.createElement('div');
  leftCol.appendChild(stockBox);
  const actRow = document.createElement('div');
  actRow.className = 'items';
  actRow.style.marginTop = '10px';
  const bStim = document.createElement('button');
  bStim.type = 'button';
  bStim.dataset.focusKey = 'vw:stim';
  bStim.textContent = `Buy a stim (${stimPrice} ¢)`;
  bStim.onclick = () => buyStim(idx);
  const bSell = document.createElement('button');
  bSell.type = 'button';
  bSell.dataset.focusKey = 'vw:sellcommon';
  bSell.textContent = 'Sell all common gear';
  bSell.onclick = () => sellCommons(idx);
  actRow.appendChild(bStim);
  actRow.appendChild(bSell);
  leftCol.appendChild(actRow);

  const rightCol = document.createElement('div');
  rightCol.innerHTML = '<h3>YOUR GEAR · click to sell</h3>';
  const invBox = document.createElement('div');
  invBox.className = 'inv vend-inv';
  rightCol.appendChild(invBox);

  vend.appendChild(leftCol);
  vend.appendChild(rightCol);
  win.appendChild(vend);

  const tipBox = document.createElement('div');
  tipBox.className = 'cw-tip hidden';
  win.appendChild(tipBox);

  const refreshAllVends = () => { for (const pi of openVends.keys()) renderVendWindow(pi, true); };
  const on = invActions(() => renderVendWindow(idx, true), idx);
  renderVendor(stockBox, game.stock, h, {
    buy: (i, price) => {
      if (h.credits < price) { audio.play('ui_err'); toast('Not enough credits', '#ff2a6d'); return; }
      if (h.inv.length >= INV_SIZE) { audio.play('ui_err'); toast('Inventory full', '#ff2a6d'); return; }
      h.credits -= price; h.inv.push(game.stock.splice(i, 1)[0]); audio.play('ui_buy'); persist(); refreshAllVends();
    },
  });
  renderInventory(invBox, h, 'vendor', on);

  const ps = padStateForPlayer(idx);
  if (gamepad && (gamepad.isActive() || (ps && ps.connected))) {
    focusVendWinDefault(idx, keepKey, keepPt);
  }
}
function syncAllVendWindowTips() {
  const host = $('#vendWindows');
  if (host) host.dataset.count = String(Math.max(1, openVends.size));
  for (const [pi, st] of openVends.entries()) {
    if (st.focusEl && st.focusEl.isConnected) setVendWinFocus(pi, st.focusEl);
  }
}
function openVendor(pIdx) {
  const idx = Math.max(0, Math.min(game.heroes.length - 1, typeof pIdx === 'number' ? pIdx : (game.vendIdx || 0)));
  if (isSplitActive() && !game.menu && game.sim && isGameplayMode()) {
    openPersonalMenu(idx, 'vendor');
    return;
  }
  game.vendIdx = idx;
  if (!openVends.has(idx)) openVends.set(idx, { focusEl: null, focusKey: null });
  const wasOpen = game.menu === 'vendor-menu';
  if (!wasOpen) {
    $('#vendWindows').innerHTML = '';
    game.menuStack = [];
    showMenu('vendor-menu');
  }
  renderVendWindow(idx, false);
  syncAllVendWindowTips();
  syncPadMenuLegend();
}
function closeVendWindow(idx) {
  openVends.delete(idx);
  const el = vendWinEl(idx);
  if (el) el.remove();
  if (openVends.size === 0) {
    showMenu(null);
  } else {
    syncAllVendWindowTips();
    syncPadMenuLegend();
  }
}
function buyStim(idx = game.vendIdx) {
  const h = game.heroes[idx] || game.hero, price = 20 + game.deepest * 3;
  if (h.credits < price) { audio.play('ui_err'); toast('Not enough credits', '#ff2a6d'); return; }
  h.credits -= price; h.stims++; audio.play('ui_buy'); persist();
  if (openVends.has(idx)) renderVendWindow(idx, true);
}
function sellCommons(idx = game.vendIdx) {
  const h = game.heroes[idx] || game.hero;
  let n = 0, v = 0;
  h.inv = h.inv.filter((it) => { if (it.rarity === 0) { n++; v += it.value; return false; } return true; });
  h.credits += v;
  if (n) { audio.play('ui_buy'); toast(`sold ${n} common items for ${v} ¢`, '#ffd02a'); }
  persist();
  if (openVends.has(idx)) renderVendWindow(idx, true);
}
function respawn() {
  if (game.mode === 'arcade') {
    const classes = game.heroes.map((h) => h.cls);
    startArcade(classes);
    return;
  }
  if (game.mode === 'royale') {
    const classes = game.heroes.map((h) => h.cls);
    startRoyale(classes);
    return;
  }
  for (const h of game.heroes) h.credits -= Math.floor(h.credits * 0.1);
  transition(() => enterHub());
}
function openDev() {
  const k = game.world && game.world.checks;
  $('#devChecks').textContent = game.mode === 'level' && k
    ? `seed ${game.seed} · level seed ${game.level.seed} · ${game.layout.W}×${game.layout.H} (${game.levelScaleTag}, ${game.levelPartySize}P layout)\n` +
      `every tile reachable: ${k.reachable === 1 ? 'yes' : 'NO'} (${k.walkable} walkable)\n` +
      `exit reachable: ${k.exitReachable ? 'yes' : 'NO'} · path ${k.pathTiles} tiles\n` +
      `rooms ${k.rooms} · doors ${k.doors} · loops ${k.loops} · vaults ${k.vaults} · rooms without door ${k.roomsWithoutDoor}\n` +
      `prims ${game.world.stats.prims} · lights ${game.world.stats.lights}`
    : `seed ${game.seed} · hub · deepest depth ${game.deepest + 1}`;
  $('#devDepth').value = game.levelIndex + 1;
  pushMenu('dev');
}
function whereText() {
  if (game.mode === 'hub') return 'The hub · Neon Row';
  if (game.mode === 'arcade') {
    const ar = game.sim && game.sim.arcade;
    return ar ? `Gauntlet Arcade · Floor ${ar.floor} · Score ${ar.score.toLocaleString()}` : 'Gauntlet Arcade';
  }
  if (game.mode === 'royale') {
    const ry = game.sim && game.sim.royale;
    return ry ? `Street Royale · Wave ${ry.wave} · ${ry.kills} kills` : 'Street Royale';
  }
  const th = THEME_BY_ID[game.level.theme];
  return `Act ${game.level.actName} · ${th.name} · depth ${game.level.depth + 1}`;
}
function card(a, n, sub, color) {
  $('#card .act').textContent = a;
  $('#card .name').textContent = n;
  $('#card .name').style.color = color || '#fff';
  $('#card .sub').textContent = sub;
  const el = $('#card');
  el.style.transition = 'none'; el.style.opacity = 1;
  clearTimeout(card._t);
  card._t = setTimeout(() => { el.style.transition = 'opacity 1.4s'; el.style.opacity = 0; }, 2400);
  const loc = $('#loc');
  loc.querySelector('.a').textContent = a;
  loc.querySelector('.n').textContent = n.charAt(0) + n.slice(1).toLowerCase();
  loc.querySelector('.n').style.color = color || '#fff';
}
let busy = false;
function transition(fn) {
  if (busy) return;
  busy = true;
  closeAllPersonalMenus();
  const f = $('#fade');
  f.style.opacity = 1;
  setTimeout(() => {
    const before = game.menu;
    try { fn(); } catch (e) { console.error(e); }
    if (game.menu === before) showMenu(null); // keep a menu the step itself opened (e.g. the title)
    setTimeout(() => { f.style.opacity = 0; busy = false; }, 80);
  }, 460);
}
function applyDisplayOpts() {
  document.documentElement.style.setProperty('--ts', String(opts.textScale || 1));
  const p0 = cursorForPlayer(0);
  opts.cursorStyle = p0.style; opts.cursorSize = p0.size; opts.cursorColor = p0.color; opts.cursorViz = p0.viz;
  const st = p0.style || 'reticle';
  const sz = p0.size || 32;
  const col = p0.color || '#05d9e8';
  const enemyCol = col.toLowerCase() === '#ff2a6d' ? '#ffffff' : '#ff2a6d';
  const lootCol = col.toLowerCase() === '#ffe600' ? '#39ff14' : '#ffe600';
  curNormal = cursorCss(st, col, sz, 'crosshair');
  curEnemy = cursorCss(st, enemyCol, Math.min(56, sz + 4), 'pointer');
  curLoot = cursorCss(st, lootCol, sz, 'pointer');
  document.body.style.cursor = st === 'system' ? '' : curNormal;
  const edit = cursorForPlayer(curOptPlayer);
  const prev = $('#curPreview');
  if (prev) {
    prev.innerHTML = edit.style === 'system' ? '<span style="color:var(--dim);font-size:11px">OS</span>' : buildCursorSvg(edit.style, edit.color, Math.min(40, edit.size)).svg;
  }
}
function cycleMapMode(silent) {
  const i = MAP_MODES.indexOf(opts.mapMode);
  opts.mapMode = MAP_MODES[(i + 1) % MAP_MODES.length];
  opts.minimap = opts.mapMode !== 'off';
  store(OPT_KEY, opts);
  syncOptions();
  if (!silent) toast(`minimap: ${MAP_MODE_NAME[opts.mapMode]}`, '#05d9e8');
}
const isPointerLocked = () => document.pointerLockElement === canvas;
let wasPointerLocked = false;
let userUnlockedEsc = false; // true after user explicitly presses Esc to exit lock
function padNum(slot) {
  return (gamepad && gamepad.displayNumber) ? gamepad.displayNumber(slot) : (slot + 1);
}
function isIgnoreMouseActive() {
  return opts.padIgnoreMouse === true && game.coopInputs[0] !== 'kbm' && !!(gamepad && gamepad.isConnected());
}
function shouldAutoLock() {
  return opts.padLock !== false && !isPointerLocked() && !userUnlockedEsc && game.coopInputs[0] !== 'kbm' && !!(gamepad && gamepad.isConnected());
}
function isPadLockExemptTarget(el) {
  if (!el || !el.closest) return false;
  if (el.id === 'padLockHint' || el.closest('#padLockHint')) return true;
  if (el.id === 'optPadIgnoreMouse' || el.closest('#optPadIgnoreMouse')) return true;
  const optRow = el.closest('.opt');
  if (optRow && optRow.querySelector('#optPadIgnoreMouse')) return true;
  return false;
}
function tryLockPointer() {
  if (opts.padLock === false || isPointerLocked() || !canvas.requestPointerLock) return;
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {});
  } catch (_) { /* requires user gesture */ }
}
function releasePointerLock() {
  if (isPointerLocked() && document.exitPointerLock) {
    try { document.exitPointerLock(); } catch (_) { /* */ }
  }
}
function syncPadLockHint() {
  if (!padLockHintEl) return;
  const anyPadConn = !!(gamepad && gamepad.isConnected());
  const show = anyPadConn && game.coopInputs[0] !== 'kbm' && opts.padLock !== false && !isPointerLocked();
  if (show !== prevPadLockShow) {
    prevPadLockShow = show;
    padLockHintEl.classList.toggle('hidden', !show);
  }
  if (show) {
    const txt = userUnlockedEsc
      ? 'Mouse unlocked · Click here to re-lock for controller (Esc unlocks)'
      : 'Click anywhere to lock mouse for controller · Esc unlocks';
    if (txt !== prevPadLockText) {
      prevPadLockText = txt;
      padLockHintEl.textContent = txt;
    }
  }
}
document.addEventListener('pointerlockchange', () => {
  const locked = isPointerLocked();
  if (!locked && wasPointerLocked) {
    userUnlockedEsc = true;
    toast('Mouse unlocked (click top banner to re-lock)', '#7a8aa0');
  } else if (locked) {
    userUnlockedEsc = false;
    toast('Mouse locked for controller (Esc to unlock)', '#05d9e8');
  }
  wasPointerLocked = locked;
  syncPadLockHint();
});

function diffLabel(v) {
  const tier = v <= 0.55 ? 'Story' : v <= 0.85 ? 'Casual' : v <= 1.15 ? 'Standard' : v <= 1.45 ? 'Hard' : v <= 1.75 ? 'Brutal' : 'Nightmare';
  return `${v.toFixed(1)}× · ${tier}`;
}
function syncOptions() {
  const dVal = Math.max(0.4, Math.min(2.0, +(opts.difficulty ?? 1.0)));
  opts.difficulty = dVal;
  if ($('#optDiff')) { $('#optDiff').value = dVal.toFixed(1); $('#optDiffVal').textContent = diffLabel(dVal); }
  $('#optRes').value = String(opts.resScale);
  if ($('#optAutoRes')) $('#optAutoRes').checked = opts.autoRes === true;
  $('#optLight').value = String(opts.lighting);
  $('#optText').value = String(opts.textScale || 1);
  $('#optCut').checked = opts.cutaway;
  $('#optPath').checked = opts.showPath;
  $('#optMap').value = opts.mapMode || 'corner';
  $('#optMapAlpha').value = String(opts.mapAlpha || 0.42);
  $('#optRain').checked = opts.rain;
  const edit = cursorForPlayer(curOptPlayer);
  $('#optCurStyle').value = edit.style || 'reticle';
  $('#optCurSize').value = String(edit.size || 32);
  $('#optCurViz').value = edit.viz || 'lock';
  for (const b of $$('#optCurPlayer button')) b.classList.toggle('on', +b.dataset.p === curOptPlayer);
  $('#optPadStyle').value = opts.padStyle || 'auto';
  $('#optPadLock').checked = opts.padLock !== false;
  if ($('#optPadIgnoreMouse')) $('#optPadIgnoreMouse').checked = opts.padIgnoreMouse === true;
  $('#optRumble').checked = opts.rumble !== false;
  $('#optSfx').value = String(opts.sfxVol ?? 0.75);
  $('#optAmb').value = String(opts.ambVol ?? 0.35);
  if ($('#optMusic')) $('#optMusic').value = String(opts.musicVol ?? 0.55);
  if ($('#optMusicMode')) $('#optMusicMode').value = opts.musicMode || 'dynamic';
  audio.setVolumes(opts.sfxVol ?? 0.75, opts.ambVol ?? 0.35, opts.musicVol ?? 0.55);
  for (const b of $$('#optCurColors .swatch')) b.classList.toggle('on', b.dataset.col === edit.color);
  const mm = minimapEl || $('#minimap');
  mm.classList.toggle('hidden', opts.mapMode === 'off');
  mm.classList.toggle('overlay', opts.mapMode === 'overlay');
  updateMinimapSize();
  invalidateMapCache();
  syncSplitUi();
  applyDisplayOpts();
}
const syncOptionsUi = syncOptions;
function bindMenus() {
  const p0PadActive = () => player.padSlot >= 0 && gamepad && gamepad.getSlot(player.padSlot).active && !personalMenus[0];
  const act = {
    continue: () => { if (!save) return; whenEngineReady(() => { if (p0PadActive() || isIgnoreMouseActive()) tryLockPointer(); startGame(save.seed, save.deepest, save.where === 'level' ? save.level : null, null, save.levelPartySize); }); },
    new: () => { game.pickMode = 'descent'; if (save) pushMenu('confirm-menu'); else act['new-confirm'](); },
    'new-confirm': () => { game.pickMode = 'descent'; openClassSelect(); },
    arcade: () => { game.pickMode = 'arcade'; openClassSelect(); },
    royale: () => { game.pickMode = 'royale'; openClassSelect(); },
    'class-go': () => launchFromClassLobby(),
    char: () => { if (game.sim) openInventory(game.charTab || 'gear', game.charIdx); },
    coop: () => openCoopMenu(),
    'coop-add': () => openJoinSelect(-1, null, 'coop-menu'),
    'toggle-split-screen': () => toggleSplitScreen(),
    'join-go': () => confirmHotJoin(),
    'join-cancel': () => cancelHotJoin(),
    options: () => { syncOptions(); pushMenu('options-menu'); },
    controls: () => {
      game.capture = null;
      if (gamepad) gamepad.cancelCapture();
      ctrlTab = (gamepad && gamepad.isConnected()) ? 'pad' : 'kbm';
      if (typeof game.menuOwnerPad === 'number' && game.menuOwnerPad >= 0) {
        const pi = playerIdxForPadAny(game.menuOwnerPad);
        if (pi >= 0) ctrlPadPlayer = pi;
      }
      renderKeys();
      pushMenu('keys-menu');
    },
    'ctrl-kbm': () => { game.capture = null; if (gamepad) gamepad.cancelCapture(); ctrlTab = 'kbm'; renderKeys(); },
    'ctrl-pad': () => { game.capture = null; if (gamepad) gamepad.cancelCapture(); ctrlTab = 'pad'; renderKeys(); },
    'pad-recal': () => { if (gamepad) gamepad.recalibrate(); toast('Sticks & triggers recalibrated', '#05d9e8'); renderPadDiag(); },
    'pad-copy-p1': () => {
      if (ctrlPadPlayer <= 0) return;
      game.capture = null;
      if (gamepad) gamepad.cancelCapture();
      const dst = padBindsForPlayer(ctrlPadPlayer);
      const src = padBindsForPlayer(0);
      for (const a of PAD_ACTIONS) dst[a.id] = src[a.id].slice();
      opts.playerPadStyles[ctrlPadPlayer] = opts.playerPadStyles[0] || 'auto';
      store(OPT_KEY, opts);
      saveAllPadBinds(playerPadBinds);
      audio.play('ui_equip');
      toast(`Copied P1 controls to P${ctrlPadPlayer + 1}`, PLAYER_COLORS[ctrlPadPlayer] || '#05d9e8');
      renderKeys();
      refreshKeyHints();
    },
    'keys-reset': () => {
      game.capture = null;
      if (gamepad) gamepad.cancelCapture();
      if (ctrlTab === 'pad') {
        playerPadBinds[ctrlPadPlayer] = defaultPadBinds();
        saveAllPadBinds(playerPadBinds);
        toast(`Reset P${ctrlPadPlayer + 1} controller binds to defaults`, PLAYER_COLORS[ctrlPadPlayer] || '#05d9e8');
      } else {
        binds = defaultBinds();
        saveBinds(binds);
      }
      renderKeys();
      refreshKeyHints();
    },
    editor: () => { location.href = './'; },
    back: () => popMenu(),
    resume: () => { if (p0PadConnected()) tryLockPointer(); showMenu(null); },
    recall: () => transition(() => enterHub()),
    quit: () => { persist(); transition(() => { enterHubBackdrop(); openTitle(); }); },
    close: () => showMenu(null),
    dev: () => openDev(),
    'buy-stim': () => buyStim(),
    'sell-commons': () => sellCommons(),
    respawn: () => respawn(),
    'dev-go': () => { const d = Math.max(1, Math.min(CAMPAIGN_LEN, +$('#devDepth').value | 0)); transition(() => enterLevel(d - 1)); },
  };
  for (const b of $$('.menu button[data-act]')) {
    b.dataset.actBound = '1';
    b.addEventListener('click', () => { audio.play('ui_click'); act[b.dataset.act] && act[b.dataset.act](); });
  }
  for (const b of $$('[data-act="toggle-split-screen"]')) {
    if (b.dataset.actBound) continue;
    b.dataset.actBound = '1';
    b.addEventListener('click', () => { audio.play('ui_click'); toggleSplitScreen(); });
  }
  if ($('#optCoopScreen')) {
    $('#optCoopScreen').onchange = (e) => { setSplitScreen(e.target.value); };
  }
  const splitLayer = $('#splitMenusLayer');
  if (splitLayer) {
    splitLayer.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pane-act]');
      if (!btn) return;
      const pane = btn.closest('.split-menu-pane');
      if (!pane) return;
      const pIdx = +(pane.dataset.pidx ?? -1);
      if (pIdx < 0 || !personalMenus[pIdx]) return;
      e.preventDefault();
      e.stopPropagation();
      audio.play('ui_click');
      const items = getPersonalPaneFocusables(pIdx);
      const fi = items.indexOf(btn);
      if (fi >= 0) personalMenus[pIdx].focusIdx = fi;
      handleSplitPaneAction(pIdx, btn);
    });
  }
  if ($('#optDiff')) {
    $('#optDiff').oninput = (e) => {
      const v = Math.max(0.4, Math.min(2.0, +Number(e.target.value).toFixed(1)));
      opts.difficulty = v;
      store(OPT_KEY, opts);
      $('#optDiffVal').textContent = diffLabel(v);
      if (game.sim) game.sim.setDifficulty(v);
    };
  }
  $('#optRes').onchange = (e) => { opts.resScale = +e.target.value; dynResScale = opts.resScale; store(OPT_KEY, opts); resize(); };
  if ($('#optAutoRes')) $('#optAutoRes').onchange = (e) => { opts.autoRes = e.target.checked; dynResScale = opts.resScale; ewmaDt = 1 / 60; lastDynAdj = 0; store(OPT_KEY, opts); resize(); };
  $('#optLight').onchange = (e) => { opts.lighting = +e.target.value; store(OPT_KEY, opts); resize(); };
  $('#optText').onchange = (e) => { opts.textScale = +e.target.value; store(OPT_KEY, opts); applyDisplayOpts(); };
  $('#optCut').onchange = (e) => { opts.cutaway = e.target.checked; store(OPT_KEY, opts); if (game.mode === 'level') rebuildLevel(); };
  $('#optPath').onchange = (e) => { opts.showPath = e.target.checked; store(OPT_KEY, opts); if (game.mode === 'level') rebuildLevel(); };
  $('#optMap').onchange = (e) => { opts.mapMode = e.target.value; opts.minimap = opts.mapMode !== 'off'; store(OPT_KEY, opts); syncOptions(); };
  $('#optMapAlpha').onchange = (e) => { opts.mapAlpha = +e.target.value; store(OPT_KEY, opts); invalidateMapCache(); };
  $('#optRain').onchange = (e) => { opts.rain = e.target.checked; store(OPT_KEY, opts); if (game.mode === 'hub' || game.mode === 'title') audio.setAmbience('hub', opts.rain); };
  $('#optSfx').onchange = (e) => { opts.sfxVol = +e.target.value; store(OPT_KEY, opts); audio.setVolumes(opts.sfxVol, opts.ambVol, opts.musicVol); audio.play('ui_equip'); };
  $('#optAmb').onchange = (e) => { opts.ambVol = +e.target.value; store(OPT_KEY, opts); audio.setVolumes(opts.sfxVol, opts.ambVol, opts.musicVol); };
  if ($('#optMusic')) $('#optMusic').onchange = (e) => { opts.musicVol = +e.target.value; store(OPT_KEY, opts); audio.setVolumes(opts.sfxVol, opts.ambVol, opts.musicVol); };
  if ($('#optMusicMode')) $('#optMusicMode').onchange = (e) => { opts.musicMode = e.target.value; store(OPT_KEY, opts); syncRunMusic(); };
  for (const b of $$('#optCurPlayer button')) {
    b.onclick = () => { curOptPlayer = +b.dataset.p; audio.play('ui_click'); syncOptions(); };
  }
  $('#optCurStyle').onchange = (e) => { cursorForPlayer(curOptPlayer).style = e.target.value; store(OPT_KEY, opts); applyDisplayOpts(); };
  $('#optCurSize').onchange = (e) => { cursorForPlayer(curOptPlayer).size = +e.target.value; store(OPT_KEY, opts); applyDisplayOpts(); };
  $('#optCurViz').onchange = (e) => { cursorForPlayer(curOptPlayer).viz = e.target.value; store(OPT_KEY, opts); };
  $('#optPadStyle').onchange = (e) => {
    opts.padStyle = e.target.value;
    opts.playerPadStyles[0] = e.target.value;
    store(OPT_KEY, opts);
    refreshKeyHints();
    if (game.menu === 'keys-menu' && ctrlTab === 'pad') renderKeys();
  };
  for (const b of $$('#ctrlPadPlayer button')) {
    b.onclick = () => {
      game.capture = null;
      if (gamepad) gamepad.cancelCapture();
      ctrlPadPlayer = Math.max(0, Math.min(3, +b.dataset.p | 0));
      audio.play('ui_click');
      renderKeys();
      syncPadMenuLegend();
    };
  }
  if ($('#ctrlPadLayout')) {
    $('#ctrlPadLayout').onchange = (e) => {
      opts.playerPadStyles[ctrlPadPlayer] = e.target.value;
      if (ctrlPadPlayer === 0) opts.padStyle = e.target.value;
      store(OPT_KEY, opts);
      if ($('#optPadStyle') && ctrlPadPlayer === 0) $('#optPadStyle').value = opts.padStyle;
      renderKeys();
      refreshKeyHints();
    };
  }
  $('#optPadLock').onchange = (e) => { opts.padLock = e.target.checked; store(OPT_KEY, opts); if (!opts.padLock) releasePointerLock(); syncPadLockHint(); };
  if ($('#optPadIgnoreMouse')) {
    $('#optPadIgnoreMouse').onchange = (e) => {
      opts.padIgnoreMouse = e.target.checked;
      store(OPT_KEY, opts);
      if (opts.padIgnoreMouse) {
        p1PreferKbm = false; mouse = null; hover.x = -1; hover.y = -1;
        if (gamepad && gamepad.isConnected()) {
          document.body.classList.add('pad-active');
          tryLockPointer();
        }
      }
      syncPadLockHint();
      refreshKeyHints();
    };
  }
  $('#optRumble').onchange = (e) => { opts.rumble = e.target.checked; store(OPT_KEY, opts); };
  $('#padLockHint').addEventListener('click', (e) => {
    e.stopPropagation();
    userUnlockedEsc = false;
    if (gamepad && gamepad.isConnected()) {
      const s = player.padSlot >= 0 ? player.padSlot : gamepad.connectedSlots()[0];
      if (s !== undefined && s >= 0) gamepad.setActive(s);
    }
    tryLockPointer();
  });
  const swBox = $('#optCurColors');
  swBox.innerHTML = '';
  for (const c of CURSOR_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.col = c.id;
    b.title = c.name;
    b.style.background = c.id;
    b.style.color = c.id;
    b.onclick = () => { cursorForPlayer(curOptPlayer).color = c.id; store(OPT_KEY, opts); syncOptions(); };
    swBox.appendChild(b);
  }
  $('#prompt').addEventListener('click', () => interact());
  refreshKeyHints();
}
// while a keyboard/mouse controls slot waits, the next mouse press is the binding (and is swallowed)
let swallowClick = false;
window.addEventListener('pointerdown', (e) => {
  if (!game.capture || game.capture.kind === 'pad' || e.pointerType === 'touch') return;
  e.preventDefault(); e.stopPropagation();
  assign(binds, game.capture.id, game.capture.slot, 'mouse' + e.button);
  saveBinds(binds);
  game.capture = null;
  swallowClick = true;
  renderKeys(); refreshKeyHints();
}, true);
// the press that set a binding mustn't also click a menu button / open a context menu
for (const ev of ['click', 'auxclick', 'contextmenu']) {
  window.addEventListener(ev, (e) => {
    if (swallowClick || (ev === 'contextmenu' && game.menu === 'keys-menu')) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}
window.addEventListener('pointerup', () => { if (swallowClick) setTimeout(() => { swallowClick = false; }, 0); }, true);

let ctrlTab = 'kbm'; // 'kbm' | 'pad'
let ctrlPadPlayer = 0; // 0..3 (P1..P4)
let playerPadBinds = loadAllPadBinds(4);
function padBindsForPlayer(pi = 0) {
  const i = Math.max(0, Math.min(3, pi | 0));
  return playerPadBinds[i] || playerPadBinds[0];
}
function playerIdxForPadAny(slot) {
  if (slot < 0) return -1;
  if (game.menu === 'class-menu' && typeof classLobby !== 'undefined') {
    const li = classLobby.slots.findIndex((s) => s.joined && s.padSlot === slot);
    if (li >= 0) return li;
  }
  return playerIdxForPad(slot);
}
function padSlotForPlayerAny(pi) {
  const i = Math.max(0, Math.min(3, pi | 0));
  if (typeof classLobby !== 'undefined' && classLobby.slots[i] && classLobby.slots[i].joined && classLobby.slots[i].padSlot >= 0) {
    return classLobby.slots[i].padSlot;
  }
  return padSlotForPlayer(i);
}
function padBindsForSlot(slot) {
  const pi = playerIdxForPadAny(slot);
  return padBindsForPlayer(pi >= 0 ? pi : 0);
}
function padStylePrefForPlayer(pi = 0) {
  const i = Math.max(0, Math.min(3, pi | 0));
  return (opts.playerPadStyles && opts.playerPadStyles[i]) || (i === 0 ? (opts.padStyle || 'auto') : 'auto');
}
function padStylePrefForSlot(slot) {
  const pi = playerIdxForPadAny(slot);
  return padStylePrefForPlayer(pi >= 0 ? pi : 0);
}
function activePadStyle(pi = 0) {
  const pref = padStylePrefForPlayer(pi);
  if (pref !== 'auto') return pref;
  const sl = padSlotForPlayerAny(pi);
  if (sl >= 0 && gamepad) {
    const st = gamepad.getSlot(sl);
    if (st && st.connected) return st.style;
  }
  if (pi === 0) {
    const info = p1PadInfo();
    if (info && info.style) return info.style;
  }
  return gamepad ? gamepad.getStyle() : 'xbox';
}
function renderPadDiag() {
  const el = $('#padDiag');
  if (!el || ctrlTab !== 'pad' || game.menu !== 'keys-menu') return;
  lastPadDiagAt = performance.now();
  const diags = gamepad ? gamepad.diagnostics() : [];
  const ignored = (gamepad && gamepad.ignoredSlots) ? gamepad.ignoredSlots() : [];
  if (!diags.length && !ignored.length) {
    el.innerHTML = 'No controller detected yet — press any button on your controller to connect.';
    return;
  }
  const activeHtml = diags.map((d) => {
    const ownerPi = playerIdxForPadAny(d.slot);
    const style = ownerPi >= 0 ? activePadStyle(ownerPi) : d.style;
    const btns = d.pressedLogical.length
      ? d.pressedLogical.map((i) => padTokenName(`btn:${i}`, style)).join(' ')
      : 'none';
    const rawB = d.rawButtons.length
      ? d.rawButtons.map(([i, v]) => `B${i}=${v}`).join(' ')
      : '—';
    const axStr = d.rawAxes.map((v, i) => `A${i}:${v >= 0 ? '+' : ''}${v.toFixed(2)}`).join(' ');
    const num = padNum(d.slot);
    const rawTag = num !== d.slot + 1 ? ` (raw #${d.slot + 1})` : '';
    const ownerCol = ownerPi >= 0 ? (PLAYER_COLORS[ownerPi] || '#05d9e8') : '#7a8aa0';
    const ownerTag = ownerPi >= 0 ? `<b style="color:${ownerCol}">[P${ownerPi + 1}]</b> ` : `<span style="color:#7a8aa0">[unbound]</span> `;
    const isEditing = ownerPi === ctrlPadPlayer;
    return `<div class="${isEditing ? 'diag-active' : ''}"><div>${ownerTag}<b>Pad #${num}</b>${rawTag} ${d.id.slice(0, 38)} · <b>${d.mode}</b> (${d.nButtons}b/${d.nAxes}a · trig: ${d.trigMode.join('/')})</div>`
      + `<div>Active: <span class="live">${btns}</span> · Raw: ${rawB}</div>`
      + `<div>Axes: ${axStr}</div></div>`;
  }).join('');
  const ignoredHtml = ignored.length
    ? `<div style="margin-top:4px;color:var(--dim);font-size:11px;">Ignored non-gamepad HID: ${ignored.map((x) => `raw #${x.slot + 1} ${x.id.slice(0, 32)} (${x.nButtons}b/${x.nAxes}a)`).join(' · ')}</div>`
    : '';
  el.innerHTML = activeHtml + ignoredHtml
  + `<div style="margin-top:6px;color:var(--dim);font-size:11px;">SteamOS tip: if moving a controller's right stick moves the OS mouse cursor while Axes above stay 0.00, Steam Input is mapping that controller to "Web Browser/Desktop" before the browser sees it. Set the browser's Steam Controller Layout to <b>Gamepad</b> (or click the top Lock Mouse banner).</div>`;
}
function beginPadCapture(id, slot) {
  const pi = ctrlPadPlayer;
  const boundSlot = padSlotForPlayerAny(pi);
  const filterSlot = (boundSlot >= 0 && gamepad && gamepad.getSlot(boundSlot).connected) ? boundSlot : -1;
  game.capture = { kind: 'pad', id, slot, playerIdx: pi, filterSlot };
  renderKeys();
  if (gamepad) {
    gamepad.startCapture((tok) => {
      assignPadBind(padBindsForPlayer(pi), id, slot, tok);
      saveAllPadBinds(playerPadBinds);
      game.capture = null;
      audio.play('ui_equip');
      renderKeys();
      refreshKeyHints();
    }, filterSlot);
  }
}
// the controls menu: Keyboard & Mouse tab OR Per-Player Controller tab (P1-P4 bindings, layout, live diagnostics)
function renderKeys() {
  const box = $('#keyList');
  box.innerHTML = '';
  const isPad = ctrlTab === 'pad';
  $('#tabCtrlKbm').classList.toggle('on', !isPad);
  $('#tabCtrlPad').classList.toggle('on', isPad);
  $('#padDiag').classList.toggle('hidden', !isPad);
  $('#btnPadRecal').classList.toggle('hidden', !isPad);
  if ($('#ctrlPadPlayerWrap')) $('#ctrlPadPlayerWrap').classList.toggle('hidden', !isPad);
  const resetBtn = $('#btnKeysReset');
  const sub = $('#ctrlSub');
  if (isPad) {
    const pi = ctrlPadPlayer;
    const pCol = PLAYER_COLORS[pi] || '#05d9e8';
    const curBinds = padBindsForPlayer(pi);
    const style = activePadStyle(pi);
    const p = padLabels(style, curBinds);
    for (const b of $$('#ctrlPadPlayer button')) {
      const idx = +b.dataset.p | 0;
      const bSlot = padSlotForPlayerAny(idx);
      const bConn = bSlot >= 0 && gamepad && gamepad.getSlot(bSlot).connected;
      b.classList.toggle('on', idx === pi);
      b.textContent = bConn ? `P${idx + 1} · #${padNum(bSlot)}` : `P${idx + 1}`;
    }
    if ($('#ctrlPadLayout')) $('#ctrlPadLayout').value = padStylePrefForPlayer(pi);
    if ($('#btnCopyP1Binds')) $('#btnCopyP1Binds').classList.toggle('hidden', pi === 0);
    if (resetBtn) resetBtn.textContent = `Reset P${pi + 1} to defaults`;
    const boundSlot = padSlotForPlayerAny(pi);
    const boundNote = (boundSlot >= 0 && gamepad && gamepad.getSlot(boundSlot).connected)
      ? `listening on P${pi + 1}'s Pad #${padNum(boundSlot)}`
      : `listening on any connected pad`;
    sub.innerHTML = `<b style="color:${pCol}">P${pi + 1} Controller Mapping</b> (${boundNote}) — click or press ${p.confirm} on a slot, then press a button or trigger. ${p.secondary} / Backspace clears, Esc cancels.`;
    renderPadDiag();
    for (const a of PAD_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'opt keyrow';
      const lab = document.createElement('label');
      lab.textContent = a.label;
      row.appendChild(lab);
      const slots = document.createElement('span');
      for (let i = 0; i < 2; i++) {
        const b = document.createElement('button');
        const waiting = game.capture && game.capture.kind === 'pad' && game.capture.playerIdx === pi && game.capture.id === a.id && game.capture.slot === i;
        const tok = curBinds[a.id][i];
        b.className = 'keyslot' + (waiting ? ' wait' : '') + (tok ? '' : ' empty');
        b.dataset.focusKey = `pad:${pi}:${a.id}:${i}`;
        b.textContent = waiting ? `P${pi + 1} press…` : (padTokenName(tok, style) || '—');
        b.title = `Click or confirm, then press any button/trigger for P${pi + 1} (Backspace / ${p.secondary} clears, Esc cancels)`;
        b.addEventListener('click', (e) => { e.stopPropagation(); beginPadCapture(a.id, i); });
        b._padSecondary = () => {
          assignPadBind(padBindsForPlayer(pi), a.id, i, '');
          saveAllPadBinds(playerPadBinds);
          renderKeys();
          refreshKeyHints();
        };
        slots.appendChild(b);
      }
      row.appendChild(slots);
      box.appendChild(row);
    }
    return;
  }
  if (resetBtn) resetBtn.textContent = 'Reset to defaults';
  sub.textContent = 'Click a slot, then press a key or mouse button. Backspace clears it, Esc cancels. Shift with the move / attack button attacks in place.';
  for (const a of ACTIONS) {
    const row = document.createElement('div');
    row.className = 'opt keyrow';
    const lab = document.createElement('label');
    lab.textContent = a.label;
    row.appendChild(lab);
    const slots = document.createElement('span');
    for (let i = 0; i < 2; i++) {
      const b = document.createElement('button');
      const waiting = game.capture && game.capture.kind !== 'pad' && game.capture.id === a.id && game.capture.slot === i;
      b.className = 'keyslot' + (waiting ? ' wait' : '') + (binds[a.id][i] ? '' : ' empty');
      b.textContent = waiting ? 'press a key…' : keyName(binds[a.id][i]) || '—';
      b.title = 'Click, then press a key or mouse button (Backspace clears, Esc cancels)';
      b.addEventListener('click', (e) => { e.stopPropagation(); game.capture = { kind: 'kbm', id: a.id, slot: i }; renderKeys(); });
      slots.appendChild(b);
    }
    row.appendChild(slots);
    box.appendChild(row);
  }
}
let p1PreferKbm = false;
function p1PadInfo() {
  if (!gamepad || game.coopInputs[0] === 'kbm') return null;
  const p0Slot = padSlotForPlayer(0);
  if (p0Slot >= 0) {
    const st = gamepad.getSlot(p0Slot);
    if (st && st.connected && (st.active || !p1PreferKbm)) return st;
  }
  if (gamepad.isConnected() && !p1PreferKbm) {
    const conn = gamepad.connectedSlots();
    const free = conn.find((s) => playerIdxForPad(s) <= 0);
    if (free !== undefined) return gamepad.getSlot(free);
  }
  return null;
}
function padLabelsForPlayer(idx) {
  const ps = padStateForPlayer(idx);
  const usePad = idx === 0 ? !!p1PadInfo() : !!(ps && ps.connected);
  if (usePad) {
    const style = activePadStyle(idx);
    const p = padLabels(style, padBindsForPlayer(idx));
    return { isPad: true, attack: p.attack, pulse: p.pulse, nova: p.nova, dash: p.dash, lan: p.lan, stim: p.stim, p };
  }
  const L = (id) => bindLabel(binds, id);
  return {
    isPad: false,
    attack: binds.attack[0] ? L('attack') : L('click'),
    pulse: L('pulse'), nova: L('nova'), dash: L('dash'), lan: L('lan'), stim: L('stim'),
  };
}
// HUD hints follow the bindings (or active/connected controller glyphs)
function refreshKeyHints() {
  const k = padLabelsForPlayer(0);
  document.body.classList.toggle('pad-ui', !!k.isPad);
  if (k.isPad) {
    const p = k.p;
    $('#hint').textContent = `LS: move · RS: aim · ${p.attack}: attack · ${p.pulse}/${p.nova}/${p.dash}: skills · ${p.lan}: LAN aura · ${p.stim}: stim · ${p.interact}: interact · ${p.map}: map · ${p.inv}: gear · ${p.pause}: menu`;
    $('#sk-attack .k').textContent = p.attack;
    $('#sk-pulse .k').textContent = p.pulse;
    $('#sk-nova .k').textContent = p.nova;
    $('#sk-dash .k').textContent = p.dash;
    if ($('#sk-lan .k')) $('#sk-lan .k').textContent = p.lan;
    $('#sk-stim .k').textContent = p.stim;
    return;
  }
  const L = (id) => bindLabel(binds, id);
  const move = ['up', 'left', 'down', 'right'].map(L).join('');
  const atk = binds.attack[0] ? ` · ${L('attack')}: attack in place` : ` · shift+${L('click')}: attack in place`;
  $('#hint').textContent = `${L('click')}: move / attack${atk} · ${move}: move · ${bindLabel(binds, 'pulse', true)}: slot 1 · ${L('nova')} slot 2 · ${L('dash')} slot 3 · ${L('lan')} LAN · ${L('stim')} stim · ${L('inventory')} gear · ${L('skills')} skills · ${L('interact')}: interact · ${L('map')}: map`;
  for (const id of ['nova', 'dash', 'lan', 'stim', 'pulse']) {
    const el = $(`#sk-${id} .k`);
    if (el) el.textContent = L(id);
  }
  $('#sk-attack .k').textContent = binds.attack[0] ? L('attack') : L('click');
}
const classLobby = {
  slots: Array.from({ length: 4 }, (_, i) => ({
    joined: i === 0,
    clsIdx: i % CLASS_IDS.length,
    ready: false,
    padSlot: -1,
  })),
  mouseSlot: 0,
};

function classLobbyJoinedSlots() {
  return classLobby.slots.filter((s) => s.joined);
}

function classLobbyAllReady() {
  const joined = classLobbyJoinedSlots();
  return joined.length > 0 && joined.every((s) => s.ready);
}

function syncGameFromClassLobby() {
  const joined = classLobbyJoinedSlots();
  if (!joined.length) {
    classLobby.slots[0].joined = true;
    joined.push(classLobby.slots[0]);
  }
  game.coopCount = joined.length;
  for (let i = 0; i < 4; i++) {
    if (i < joined.length) {
      game.coopClasses[i] = CLASS_IDS[joined[i].clsIdx] || 'ronin';
      game.coopInputs[i] = joined[i].padSlot >= 0 ? `pad:${joined[i].padSlot}` : (i === 0 && game.coopInputs[0] === 'kbm' ? 'kbm' : 'auto');
    } else {
      game.coopInputs[i] = 'auto';
    }
  }
  game.pickCls = game.coopClasses[0];
}

function launchFromClassLobby() {
  syncGameFromClassLobby();
  const classes = game.coopClasses.slice(0, game.coopCount);
  const p0PadOn = player.padSlot >= 0 && gamepad && gamepad.getSlot(player.padSlot).active && !personalMenus[0];
  whenEngineReady(() => {
    if (p0PadOn || isIgnoreMouseActive() || (gamepad && gamepad.isActive())) tryLockPointer();
    if (game.pickMode === 'arcade') {
      startArcade(classes);
    } else if (game.pickMode === 'royale') {
      startRoyale(classes);
    } else {
      save = null;
      startGame((Math.random() * 1e9) >>> 0, 0, null, classes);
    }
  });
}

function redrawClassLobby() {
  if (game.menu !== 'class-menu') return;
  syncGameFromClassLobby();
  const joined = classLobbyJoinedSlots();
  const joinedCount = joined.length;
  const readyCount = joined.filter((s) => s.ready).length;
  const allReady = joinedCount > 0 && readyCount === joinedCount;

  const isRoy = game.pickMode === 'royale';
  const isArc = game.pickMode === 'arcade';
  const titleEl = $('#classMenuTitle');
  if (titleEl) {
    titleEl.textContent = isArc ? 'GAUNTLET ARCADE · CHOOSE YOUR HERO'
      : isRoy ? 'STREET ROYALE · CHOOSE YOUR HERO'
        : 'DESCENT · CHOOSE YOUR HERO';
  }
  const sc = partyScale(joinedCount);
  const scaleEl = $('#classScaleInfo');
  if (scaleEl) {
    scaleEl.textContent = joinedCount === 1
      ? '1P Solo · standard scaling'
      : `${joinedCount}P Co-op · ${sc.hpMult.toFixed(2)}× enemy HP · ${sc.countMult.toFixed(2)}× packs · ${sc.lootMult.toFixed(2)}× loot`;
  }

  // Ensure mouseSlot points at a joined slot
  if (!classLobby.slots[classLobby.mouseSlot] || !classLobby.slots[classLobby.mouseSlot].joined) {
    const firstJ = classLobby.slots.findIndex((s) => s.joined);
    classLobby.mouseSlot = firstJ >= 0 ? firstJ : 0;
  }

  // Render 4 arcade podium cards across the top
  const bar = $('#classLobbyBar');
  if (bar) {
    bar.innerHTML = '';
    classLobby.slots.forEach((s, i) => {
      const col = PLAYER_COLORS[i] || '#05d9e8';
      const pod = document.createElement('div');
      pod.className = 'podium ' + (s.joined ? 'joined' : 'open') + (s.joined && i > 0 ? ' has-leave' : '') + (s.ready ? ' ready' : '') + (s.joined && i === classLobby.mouseSlot && !gamepad.isActive() ? ' editing' : '');
      pod.style.setProperty('--pc', col);
      if (s.joined) {
        const clsId = CLASS_IDS[s.clsIdx] || 'ronin';
        const C = CLASSES[clsId];
        let inpText = 'KB+M';
        if (s.padSlot >= 0) {
          const st = gamepad ? gamepad.getSlot(s.padSlot) : null;
          const styleNm = st && st.connected ? padLabels(st.style).name : 'Pad';
          inpText = `Pad #${padNum(s.padSlot)} · ${styleNm}`;
        } else if (i > 0) {
          inpText = 'Mouse / Free Pad';
        }
        pod.innerHTML = `<div class="phead"><span class="ptag">P${i + 1}</span><span class="pinp">${inpText}</span></div>
          <div class="pcls" style="color:${C.color}">${C.name.toUpperCase()}</div>
          <div class="pstat">${s.ready ? '✓ READY' : '◄ PICK CLASS ►'}</div>`;
        if (i > 0) {
          const lv = document.createElement('button');
          lv.type = 'button';
          lv.className = 'pleave';
          lv.title = `Remove P${i + 1}`;
          lv.textContent = '×';
          lv.onclick = (e) => {
            e.stopPropagation();
            s.joined = false; s.ready = false; s.padSlot = -1;
            audio.play('ui_click');
            redrawClassLobby();
          };
          pod.appendChild(lv);
        }
        pod.onclick = () => {
          classLobby.mouseSlot = i;
          if (s.ready) s.ready = false;
          audio.play('ui_click');
          redrawClassLobby();
        };
      } else {
        pod.innerHTML = `<div class="popen-lbl">P${i + 1} · OPEN</div><div class="popen-sub">Press A / Start on pad · or click +</div>`;
        pod.onclick = () => {
          const taken = new Set(classLobby.slots.filter((x) => x.joined).map((x) => x.clsIdx));
          let pick = i % CLASS_IDS.length;
          for (let k = 0; k < CLASS_IDS.length; k++) {
            const cand = (i + k) % CLASS_IDS.length;
            if (!taken.has(cand)) { pick = cand; break; }
          }
          s.joined = true; s.ready = false; s.padSlot = -1; s.clsIdx = pick;
          classLobby.mouseSlot = i;
          audio.play('revive');
          redrawClassLobby();
        };
      }
      bar.appendChild(pod);
    });
  }

  // Render the 2x2 class grid with simultaneous color-coded player cursors!
  renderClassSelect(
    $('#classList'),
    CLASS_IDS[classLobby.slots[classLobby.mouseSlot].clsIdx],
    (id, ci) => {
      const s = classLobby.slots[classLobby.mouseSlot];
      if (!s || !s.joined) return;
      if (s.clsIdx === ci) {
        s.ready = !s.ready;
        audio.play(s.ready ? 'ui_equip' : 'ui_click');
      } else {
        s.clsIdx = ci;
        s.ready = false;
        audio.play('ui_click');
      }
      audio.setMusic(classTrack(id));
      redrawClassLobby();
    },
    (id) => {
      audio.setMusic(classTrack(id));
    },
    {
      slots: classLobby.slots.map((s, pi) => ({
        joined: s.joined,
        clsIdx: s.clsIdx,
        ready: s.ready,
        color: PLAYER_COLORS[pi] || '#05d9e8',
      })),
      mouseSlot: classLobby.mouseSlot,
    },
  );

  // Update launch button
  const goBtn = $('#btnClassGo');
  if (goBtn) {
    goBtn.classList.toggle('all-ready', allReady);
    const modeName = isArc ? 'Gauntlet Arcade' : isRoy ? 'Street Royale' : 'Descent';
    if (joinedCount === 1) {
      const cName = CLASSES[CLASS_IDS[joined[0].clsIdx]].name;
      goBtn.textContent = allReady
        ? `READY! Launch ${modeName} as ${cName}  [A / Start]`
        : `Start ${modeName} as ${cName}  (A locks in · Start launches)`;
    } else if (allReady) {
      goBtn.textContent = `ALL ${joinedCount}P READY! Launch ${modeName}  [A / Start]`;
    } else {
      goBtn.textContent = `${readyCount}/${joinedCount} Ready · Launch ${modeName} (${joined.map((s) => CLASSES[CLASS_IDS[s.clsIdx]].name).join(' · ')})`;
    }
  }
  syncSplitUi();
  syncPadMenuLegend();
}

function handleClassLobbyPad(padSlot, dir) {
  let slotIdx = classLobby.slots.findIndex((s) => s.joined && s.padSlot === padSlot);
  // If this controller isn't assigned to a slot yet:
  if (slotIdx < 0) {
    if (dir === 'cancel') return; // unjoined pad pressing B does nothing
    // If P1 is currently unbound (e.g. opened via mouse/KB), claim P1 first!
    if (classLobby.slots[0].joined && classLobby.slots[0].padSlot < 0 && game.coopInputs[0] !== 'kbm') {
      classLobby.slots[0].padSlot = padSlot;
      slotIdx = 0;
    } else {
      // Otherwise, INSTANT DROP-IN into the next open P2-P4 slot!
      const openIdx = classLobby.slots.findIndex((s) => !s.joined);
      if (openIdx < 0) return;
      const taken = new Set(classLobby.slots.filter((x) => x.joined).map((x) => x.clsIdx));
      let pick = openIdx % CLASS_IDS.length;
      for (let k = 0; k < CLASS_IDS.length; k++) {
        const cand = (openIdx + k) % CLASS_IDS.length;
        if (!taken.has(cand)) { pick = cand; break; }
      }
      const ns = classLobby.slots[openIdx];
      ns.joined = true;
      ns.ready = false;
      ns.padSlot = padSlot;
      ns.clsIdx = pick;
      audio.play('revive');
      toast(`P${openIdx + 1} joined (Pad #${padNum(padSlot)})`, PLAYER_COLORS[openIdx]);
      redrawClassLobby();
      return; // swallow join press so they can pick their hero before locking in
    }
  }

  const s = classLobby.slots[slotIdx];
  if (dir === 'left' || dir === 'right') {
    if (s.ready) { audio.play('ui_err'); return; }
    s.clsIdx ^= 1; // 2x2 grid: 0<->1, 2<->3
    audio.play('ui_click');
    audio.setMusic(classTrack(CLASS_IDS[s.clsIdx]));
    redrawClassLobby();
    return;
  }
  if (dir === 'up' || dir === 'down') {
    if (s.ready) { audio.play('ui_err'); return; }
    s.clsIdx ^= 2; // 2x2 grid: 0<->2, 1<->3
    audio.play('ui_click');
    audio.setMusic(classTrack(CLASS_IDS[s.clsIdx]));
    redrawClassLobby();
    return;
  }
  if (dir === 'tabPrev' || dir === 'tabNext') {
    if (s.ready) { audio.play('ui_err'); return; }
    s.clsIdx = (s.clsIdx + (dir === 'tabNext' ? 1 : 3)) % CLASS_IDS.length;
    audio.play('ui_click');
    audio.setMusic(classTrack(CLASS_IDS[s.clsIdx]));
    redrawClassLobby();
    return;
  }
  if (dir === 'secondary') {
    toggleSplitScreen();
    redrawClassLobby();
    return;
  }
  if (dir === 'confirm') {
    if (!s.ready) {
      s.ready = true;
      audio.play('ui_equip');
      redrawClassLobby();
    } else if (classLobbyAllReady()) {
      audio.play('ui_equip');
      launchFromClassLobby();
    } else {
      const waitNames = classLobby.slots.map((x, idx) => (x.joined && !x.ready ? `P${idx + 1}` : null)).filter(Boolean).join(', ');
      audio.play('ui_click');
      toast(`Waiting for ${waitNames} to lock in!`, '#ffd02a');
    }
    return;
  }
  if (dir === 'start') {
    s.ready = true;
    if (classLobbyAllReady()) {
      audio.play('ui_equip');
      launchFromClassLobby();
    } else {
      audio.play('ui_equip');
      redrawClassLobby();
      const waitNames = classLobby.slots.map((x, idx) => (x.joined && !x.ready ? `P${idx + 1}` : null)).filter(Boolean).join(', ');
      toast(`P${slotIdx + 1} Ready · waiting for ${waitNames}`, '#ffd02a');
    }
    return;
  }
  if (dir === 'cancel') {
    if (s.ready) {
      s.ready = false;
      audio.play('ui_click');
      redrawClassLobby();
    } else if (slotIdx > 0) {
      s.joined = false;
      s.ready = false;
      s.padSlot = -1;
      audio.play('ui_click');
      toast(`P${slotIdx + 1} left lobby`, '#7a8aa0');
      redrawClassLobby();
    } else {
      clearPadFocus();
      popMenu();
    }
  }
}

function openClassSelect() {
  const prevCount = Math.max(1, Math.min(4, game.coopCount || 1));
  const usedPads = new Set();
  const connPads = gamepad ? gamepad.connectedSlots() : [];

  // Choose P1's initial pad (prefer active pad or already-bound P1 pad, unless P1 is explicitly KB+M only)
  let p1Pad = -1;
  if (game.coopInputs[0] !== 'kbm') {
    const activePad = connPads.find((sl) => gamepad.getSlot(sl).active);
    if (activePad !== undefined) p1Pad = activePad;
    else if (player.padSlot >= 0 && connPads.includes(player.padSlot)) p1Pad = player.padSlot;
    else if (connPads.length && !p1PreferKbm) p1Pad = connPads[0];
  }
  if (p1Pad >= 0) usedPads.add(p1Pad);

  for (let i = 0; i < 4; i++) {
    const s = classLobby.slots[i];
    const clsId = game.coopClasses[i] || CLASS_IDS[i % CLASS_IDS.length];
    s.clsIdx = Math.max(0, CLASS_IDS.indexOf(clsId));
    s.ready = false;
    if (i === 0) {
      s.joined = true;
      s.padSlot = p1Pad;
    } else if (i < prevCount) {
      s.joined = true;
      // Preserve an already-bound distinct connected pad if any
      let pSlot = -1;
      if (players[i] && players[i].padSlot >= 0 && connPads.includes(players[i].padSlot) && !usedPads.has(players[i].padSlot)) {
        pSlot = players[i].padSlot;
      } else if (game.coopInputs[i] && game.coopInputs[i].startsWith('pad:')) {
        const pref = +game.coopInputs[i].slice(4);
        if (connPads.includes(pref) && !usedPads.has(pref)) pSlot = pref;
      }
      if (pSlot >= 0) usedPads.add(pSlot);
      s.padSlot = pSlot;
    } else {
      s.joined = false;
      s.padSlot = -1;
    }
  }
  classLobby.mouseSlot = 0;
  game._redrawClassSelect = redrawClassLobby;
  pushMenu('class-menu');
  redrawClassLobby();
  audio.setMusic(classTrack(CLASS_IDS[classLobby.slots[0].clsIdx]));
}
function startGame(seed, deepest, levelIndex, clsOrClasses, savedLevelPartySize) {
  game.seed = seed; game.deepest = deepest;
  if (save && save.seed === seed && (save.heroes || save.hero)) {
    const raw = (save.heroes && save.heroes.length) ? save.heroes : [save.hero];
    game.heroes = raw.slice(0, 4).map((h) => migrateHero(h));
  } else if (Array.isArray(clsOrClasses)) {
    game.heroes = clsOrClasses.slice(0, 4).map((c) => newHero(c || 'ronin'));
  } else {
    game.heroes = [newHero(clsOrClasses || 'ronin')];
  }
  syncRuntimePlayers();
  game.craters = null;
  setSkillBar();
  game.stock = null;
  game.plan = planCampaign(seed, CAMPAIGN_LEN);
  game.menuStack = [];
  transition(() => { if (levelIndex === null || levelIndex === undefined) enterHub(); else enterLevel(levelIndex, savedLevelPartySize); });
}
// the title screen shows the hub behind the menu
function enterHubBackdrop() {
  disableFogOfWar();
  const h = buildHub(game.seed, grammar);
  setWorld({ kind: 'hub', prims: h.prims, lights: h.lights, nav: h.nav, floorY: 0, interact: [], hub: h });
  game.level = null; game.layout = null;
  game.sim = null;
  for (const p of players) p.visible = false;
  audio.setAmbience('hub', opts.rain);
  audio.setMusic('hub');
}

// ------------------------------------------------------------------ input
const keys = new Set();
let binds = loadBinds();
const held = (id) => binds[id].some((k) => k && keys.has(k));
let mouse = null; // {x, y, down}
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (game.capture) {
    // rebinding: Escape cancels, Backspace / Delete clears the slot, anything else binds (KB+M mode)
    e.preventDefault(); e.stopPropagation();
    if (game.capture.kind === 'pad') {
      if (k === 'escape') {
        if (gamepad) gamepad.cancelCapture();
        game.capture = null;
        renderKeys();
      } else if (k === 'backspace' || k === 'delete') {
        if (gamepad) gamepad.cancelCapture();
        const capPi = typeof game.capture.playerIdx === 'number' ? game.capture.playerIdx : ctrlPadPlayer;
        assignPadBind(padBindsForPlayer(capPi), game.capture.id, game.capture.slot, '');
        saveAllPadBinds(playerPadBinds);
        game.capture = null;
        renderKeys(); refreshKeyHints();
      }
      return;
    }
    if (k !== 'escape') {
      assign(binds, game.capture.id, game.capture.slot, k === 'backspace' || k === 'delete' ? '' : k);
      saveBinds(binds);
    }
    game.capture = null;
    renderKeys(); refreshKeyHints();
    return;
  }
  if (k === 'escape') {
    if (game.menu === 'death-menu') return;
    if (game.menu === 'class-menu') {
      const ms = classLobby.slots[classLobby.mouseSlot];
      if (ms && ms.joined && ms.ready) { ms.ready = false; audio.play('ui_click'); redrawClassLobby(); return; }
    }
    if (game.menu && game.menu !== 'title-menu') { if (game.menuStack.length) popMenu(); else showMenu(null); }
    else if (!game.menu) {
      if (isSplitRendering()) {
        if (personalMenus[0]) closePersonalMenu(0);
        else openPersonalMenu(0, 'pause');
      } else {
        openPause();
      }
    }
    return;
  }
  if (game.menu === 'class-menu') {
    const ms = classLobby.slots[classLobby.mouseSlot];
    if (ms && ms.joined) {
      if (k === 'arrowleft' || k === 'a') { e.preventDefault(); if (!ms.ready) { ms.clsIdx ^= 1; audio.play('ui_click'); audio.setMusic(classTrack(CLASS_IDS[ms.clsIdx])); redrawClassLobby(); } return; }
      if (k === 'arrowright' || k === 'd') { e.preventDefault(); if (!ms.ready) { ms.clsIdx ^= 1; audio.play('ui_click'); audio.setMusic(classTrack(CLASS_IDS[ms.clsIdx])); redrawClassLobby(); } return; }
      if (k === 'arrowup' || k === 'w') { e.preventDefault(); if (!ms.ready) { ms.clsIdx ^= 2; audio.play('ui_click'); audio.setMusic(classTrack(CLASS_IDS[ms.clsIdx])); redrawClassLobby(); } return; }
      if (k === 'arrowdown' || k === 's') { e.preventDefault(); if (!ms.ready) { ms.clsIdx ^= 2; audio.play('ui_click'); audio.setMusic(classTrack(CLASS_IDS[ms.clsIdx])); redrawClassLobby(); } return; }
      if (k === 'enter' || k === ' ') {
        e.preventDefault();
        if (!ms.ready) { ms.ready = true; audio.play('ui_equip'); redrawClassLobby(); }
        else if (classLobbyAllReady()) { audio.play('ui_equip'); launchFromClassLobby(); }
        return;
      }
    }
    return;
  }
  const acts = actionsFor(binds, k);
  if (acts.length && (k === 'tab' || k === 'alt' || k === ' ' || k.startsWith('arrow'))) e.preventDefault();
  const panel = acts.find((a) => a === 'inventory' || a === 'sheet' || a === 'skills');
  if (panel) {
    e.preventDefault();
    toggleChar(panel === 'inventory' ? 'gear' : panel === 'sheet' ? 'stats' : 'skills');
    return;
  }
  if (game.menu) return;
  if (personalMenus[0]) {
    if (k === 'tab') { e.preventDefault(); cyclePersonalMenuTab(0, e.shiftKey ? -1 : 1); return; }
    if (k === 'arrowup') { e.preventDefault(); handlePersonalPaneNav(0, 'up'); return; }
    if (k === 'arrowdown') { e.preventDefault(); handlePersonalPaneNav(0, 'down'); return; }
    if (k === 'arrowleft') { e.preventDefault(); handlePersonalPaneNav(0, 'left'); return; }
    if (k === 'arrowright') { e.preventDefault(); handlePersonalPaneNav(0, 'right'); return; }
    if (k === 'enter' || k === ' ') { e.preventDefault(); handlePersonalPaneNav(0, 'confirm'); return; }
    return; // block gameplay keys while P1's personal menu is open
  }
  keys.add(k);
  if (e.repeat) return;
  pickHover();
  runActions(acts.filter((a) => a !== 'inventory' && a !== 'sheet' && a !== 'skills'), { shift: e.shiftKey, button: -1, x: hover.x, y: hover.y });
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  keys.delete(k);
  if (mouse && mouse.button === -1 && actionsFor(binds, k).includes('click')) mouse = null;
});
window.addEventListener('blur', () => { keys.clear(); mouse = null; attackHeld.on = false; });
const hover = { x: -1, y: -1, enemy: null, loot: null };
let labels = [];
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
// ---- touch: two-finger pinch zooms; a lone finger acts like the left mouse button
const touches = new Map();
let pinch = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') {
    setTouch(true);
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size >= 2) {
      const [a, b] = [...touches.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), dist: cam.dist };
      mouse = null; player.path = null; player.target = null;
      return;
    }
  }
  if (game.menu || personalMenus[0]) return;
  if (e.pointerType === 'mouse' && handleSyntheticSteamMouse('click')) {
    e.preventDefault();
    return;
  }
  hover.x = e.clientX; hover.y = e.clientY;
  pickHover();
  // a finger is always the "click" action; mouse buttons go through the bindings
  const tok = e.pointerType === 'touch' ? null : 'mouse' + e.button;
  const acts = tok ? actionsFor(binds, tok) : ['click'];
  if (tok) keys.add(tok);
  if (!acts.length) return;
  if (tok) e.preventDefault(); // bound side buttons shouldn't navigate back / forward
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ }
  runActions(acts, { shift: e.shiftKey, button: e.button, x: e.clientX, y: e.clientY });
});
// the cursor action ("click"): walk / attack the hovered enemy / pick up; shift = attack in place
function clickAction(o) {
  mouse = { x: o.x, y: o.y, down: true, t: 0, mode: 'move', button: o.button };
  if (!game.sim || game.hero.hp <= 0) { moveToCursor(true); return; }
  player.target = null; player.loot = null;
  if (hover.loot) { mouse.mode = 'loot'; player.loot = hover.loot; walkTo(hover.loot.x, hover.loot.z); return; }
  if (hover.enemy) { mouse.mode = 'attack'; player.target = hover.enemy; player.path = null; return; }
  if (o.shift) { mouse.mode = 'stand'; standAttack(); return; }
  moveToCursor(true);
}
// one press of a binding (key or mouse button)
function runActions(acts, o) {
  for (const a of acts) {
    if (a === 'click') clickAction(o);
    else if (a === 'attack') { if (game.sim && game.hero.hp > 0) { player.target = null; standAttack(); } }
    else if (a === 'interact') interact();
    else if (a === 'pulse' || a === 'nova' || a === 'dash' || a === 'lan' || a === 'stim') useSkill(a);
    else if (a === 'rotL') rotate(-1);
    else if (a === 'rotR') rotate(1);
    else if (a === 'map') { cycleMapMode(); }
    else if (a === 'inventory') toggleChar('gear');
    else if (a === 'sheet') toggleChar('stats');
    else if (a === 'skills') toggleChar('skills');
  }
}
// Detect SteamOS Desktop Mode synthetic mouse events from controllers and immediately
// transition P1 back to controller mode (fixes unplugging a wireless mouse and getting stuck!).
function handleSyntheticSteamMouse(kind) {
  if (!gamepad) return false;
  if (isPointerLocked()) return true;
  // Explicit "Ignore mouse when controller connected (SteamOS)" option: never let OS mouse interrupt title, menus, OR gameplay!
  if (isIgnoreMouseActive()) {
    p1PreferKbm = false;
    mouse = null; hover.x = -1; hover.y = -1;
    document.body.classList.add('pad-active');
    if (kind === 'click' && opts.padLock !== false) tryLockPointer();
    return true;
  }
  // Respect explicit "KB+M only" lock on P1
  if (game.coopInputs[0] === 'kbm') return false;
  // Check ALL connected pads (0..7, including secondary controllers P2-P4!) so a secondary controller's
  // SteamOS right-stick mouse emulation NEVER moves hover/mouse even after unplugging a wireless mouse!
  const slot = gamepad.detectSyntheticMouseSlot(kind, null);
  if (slot < 0) return false;
  if (kind === 'click' && opts.padLock !== false) tryLockPointer();
  // Immediately hand control back to pad mode (even before the next rAF poll!) so it can NEVER get stuck in mouse mode.
  if (players.length === 1 && !personalMenus[0]) {
    if (player.padSlot !== slot) {
      const p1Idle = player.padSlot < 0 || gamepad.lastInputTime(player.padSlot) === 0 || (performance.now() - gamepad.lastInputTime(player.padSlot)) > 2500;
      if (p1Idle) assignPadToPlayer(0, slot);
    }
    if (player.padSlot === slot) {
      p1PreferKbm = false;
      mouse = null; player.target = null; attackHeld.on = false;
      hover.x = -1; hover.y = -1;
      lastRealMouse.x = -1; lastRealMouse.y = -1;
      gamepad.setActive(slot);
      document.body.classList.add('pad-active');
    }
  } else {
    // In co-op, re-activate the matched pad slot and keep cursor hidden when mouse isn't actively locked to P1 KB+M
    gamepad.setActive(slot);
    if (slot === player.padSlot && !personalMenus[0]) {
      p1PreferKbm = false;
      mouse = null; player.target = null; attackHeld.on = false;
    }
    hover.x = -1; hover.y = -1;
    lastRealMouse.x = -1; lastRealMouse.y = -1;
    if (!personalMenus[0]) document.body.classList.add('pad-active');
  }
  return true;
}

// Capture-phase window mousemove/pointermove guard so SteamOS synthetic mouse movement
// or "ignore mouse" stays suppressed across the Title Screen & Menus (not just canvas gameplay!)
window.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || !gamepad) return;
  if (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock()) {
    if (!isPadLockExemptTarget(e.target) && (isPointerLocked() || isIgnoreMouseActive() || gamepad.isActive())) {
      hover.x = -1; hover.y = -1;
      document.body.classList.add('pad-active');
    }
    return;
  }
  if (game.menu && handleSyntheticSteamMouse('move')) {
    hover.x = -1; hover.y = -1;
    document.body.classList.add('pad-active');
  }
}, true);

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && touches.size >= 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      cam.dist = Math.max(18, Math.min(110, pinch.dist * (pinch.d / Math.max(20, d))));
      return;
    }
  }
  if (e.pointerType === 'mouse') {
    // Check synthetic SteamOS mouse events FIRST (and don't flip controls while auto-lock is armed!)
    if (shouldAutoLock() || handleSyntheticSteamMouse('move')) return;
    const p0Active = player.padSlot >= 0 && gamepad && gamepad.getSlot(player.padSlot).active && !personalMenus[0];
    if (p0Active) {
      const recentP0 = (performance.now() - gamepad.lastInputTime(player.padSlot)) < 450;
      if (recentP0) return;
      if (lastRealMouse.x < 0) { lastRealMouse.x = e.clientX; lastRealMouse.y = e.clientY; return; }
      if (Math.hypot(e.clientX - lastRealMouse.x, e.clientY - lastRealMouse.y) < 18) return;
      // Deliberate real mouse movement (after pressing Esc to unlock) -> cleanly switch P1 to KB+M!
      p1PreferKbm = true;
      gamepad.setInactive(player.padSlot);
      document.body.classList.remove('pad-active');
      refreshKeyHints();
    }
    lastKbmTime = performance.now();
  }
  lastRealMouse.x = e.clientX; lastRealMouse.y = e.clientY;
  hover.x = e.clientX; hover.y = e.clientY; if (mouse) { mouse.x = e.clientX; mouse.y = e.clientY; }
});
window.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse' || !gamepad) return;
  // Allow clicking the lock banner OR the "ignore mouse" checkbox itself
  if (isPadLockExemptTarget(e.target)) return;
  // Auto-lock on first click anywhere while a controller is connected (until user presses Esc)!
  if (shouldAutoLock()) {
    const s = player.padSlot >= 0 ? player.padSlot : gamepad.connectedSlots()[0];
    if (s !== undefined && s >= 0) gamepad.setActive(s);
    tryLockPointer();
    e.preventDefault(); e.stopPropagation();
    return;
  }
  // Absorb synthetic SteamOS desktop-mode mouse clicks (and all OS mouse clicks when ignore-mouse is on)
  if (handleSyntheticSteamMouse('click')) {
    e.preventDefault(); e.stopPropagation();
    return;
  }
  lastKbmTime = performance.now();
  const p0Active = player.padSlot >= 0 && gamepad.getSlot(player.padSlot).active && !personalMenus[0];
  if (p0Active) {
    // Genuine human mouse click (after Esc unlock) -> cleanly switch P1 to KB+M and let the click work immediately!
    releasePointerLock();
    lastRealMouse.x = e.clientX; lastRealMouse.y = e.clientY;
    p1PreferKbm = true;
    gamepad.setInactive(player.padSlot);
    document.body.classList.remove('pad-active');
    clearPadFocus();
    syncPadLockHint();
    syncPadMenuLegend();
    refreshKeyHints();
  }
}, true);
// Block real/SteamOS OS mouse clicks on title/menu buttons when pointer-locked, auto-locking, or ignore-mouse is active,
// while letting JS-synthesized controller clicks (e.isTrusted === false) pass through cleanly!
window.addEventListener('click', (e) => {
  if (!e.isTrusted || !gamepad) return;
  if (isPadLockExemptTarget(e.target)) return;
  if (isPointerLocked() || isIgnoreMouseActive() || shouldAutoLock()) {
    if (opts.padLock !== false && !isPointerLocked()) tryLockPointer();
    e.preventDefault(); e.stopPropagation();
  }
}, true);
const endPointer = (e) => {
  if (e.pointerType === 'touch') {
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
    hover.x = -1; hover.y = -1; // no hover without a finger down
  }
  if (e.pointerType !== 'touch') keys.delete('mouse' + e.button);
  if (e.pointerType === 'touch' || (mouse && mouse.button === e.button)) mouse = null;
};
window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => { hover.x = -1; hover.y = -1; });

// ---- touch mode: on-screen stick and buttons
let touchMode = false;
const stick = { x: 0, y: 0, id: null };
const attackHeld = { on: false };
function setTouch(on) {
  if (touchMode === on) return;
  touchMode = on;
  document.body.classList.toggle('touch', on);
  setTouchUI(on);
}
function nearestEnemy(maxD) {
  if (!game.sim) return null;
  let best = null, bd = maxD;
  for (const e of game.sim.enemies) {
    if (e.dying || e.hp <= 0) continue;
    const d = Math.hypot(e.x - player.x, e.z - player.z);
    if (d < bd && game.world.nav.los(player.x, player.z, e.x, e.z, 0.05)) { bd = d; best = e; }
  }
  return best;
}
function bindTouchUI() {
  const base = $('#stick'), knob = base.querySelector('.knob');
  const R = 52;
  const moveStick = (e) => {
    const r = base.getBoundingClientRect();
    let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const l = Math.hypot(dx, dy);
    if (l > R) { dx *= R / l; dy *= R / l; }
    stick.x = dx / R; stick.y = dy / R;
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
  };
  base.addEventListener('pointerdown', (e) => { setTouch(true); stick.id = e.pointerId; base.setPointerCapture(e.pointerId); moveStick(e); e.preventDefault(); });
  base.addEventListener('pointermove', (e) => { if (e.pointerId === stick.id) moveStick(e); });
  const end = (e) => { if (e.pointerId !== stick.id) return; stick.id = null; stick.x = stick.y = 0; knob.style.transform = ''; };
  base.addEventListener('pointerup', end); base.addEventListener('pointercancel', end);
  // skill buttons are the HUD's skill slots
  for (const id of ['pulse', 'nova', 'dash', 'lan', 'stim']) {
    const el = $(`#sk-${id}`);
    if (el) el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && gamepad && player.padSlot >= 0 && gamepad.getSlot(player.padSlot).active) return;
      e.preventDefault(); useSkill(id, true);
    });
  }
  const atk = $('#sk-attack');
  atk.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && gamepad && player.padSlot >= 0 && gamepad.getSlot(player.padSlot).active) return;
    e.preventDefault(); attackHeld.on = true; try { atk.setPointerCapture(e.pointerId); } catch (err) { /* */ }
  });
  const stop = () => { attackHeld.on = false; };
  atk.addEventListener('pointerup', stop); atk.addEventListener('pointercancel', stop);
  $('#tbInv').addEventListener('click', () => toggleChar(game.charTab || 'gear'));
  $('#tbMenu').addEventListener('click', () => { if (!game.menu) openPause(); });
  $('#tbRotL').addEventListener('click', () => rotate(-1));
  $('#tbRotR').addEventListener('click', () => rotate(1));
  window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') setTouch(true); else if (e.pointerType === 'mouse' && touchMode) setTouch(false); }, true);
}
function setTouchUI(on) { setTouchMode(on); }

// ---- gamepad (Xbox & Nintendo Switch Pro)
function clearPadFocus() {
  if (padFocusEl) { padFocusEl.classList.remove('pad-focus'); padFocusEl = null; }
  hideTip();
}
function syncPadMenuLegend() {
  const el = $('#padLegend');
  if (!el) return;
  if (!game.menu || !gamepad || !gamepad.isActive()) { el.classList.add('hidden'); return; }
  const ownerSlot = resolveMenuOwnerPad();
  const ownerPi = ownerSlot >= 0 ? playerIdxForPad(ownerSlot) : 0;
  const ownerIdx = ownerPi >= 0 ? ownerPi : 0;
  const ownerCol = PLAYER_COLORS[ownerIdx] || '#05d9e8';
  const multiPad = gamepad.connectedCount() > 1;
  const ownerBadge = (multiPad && game.menu !== 'inventory-menu' && game.menu !== 'vendor-menu' && game.menu !== 'class-menu')
    ? `<b style="color:${ownerCol}">[P${ownerIdx + 1} controls]</b> · `
    : '';
  const style = activePadStyle(ownerIdx);
  const p = padLabels(style, padBindsForPlayer(ownerIdx));
  if (game.menu === 'class-menu') {
    el.innerHTML = `<b style="color:#05d9e8">[ALL PADS SIMULTANEOUS]</b> · <b>D-Pad / LS</b> pick hero · <b>${p.confirm}</b> join / ready / launch · <b>${p.pause}</b> launch · <b>${p.secondary}</b> split screen · <b>${p.cancel}</b> unready / leave`;
    el.classList.remove('hidden');
    return;
  }
  const extra = game.menu === 'inventory-menu'
    ? ` · <b>${p.secondary}</b> drop · <b>${p.tabL}/${p.tabR}</b> tabs${players.length > 1 ? ` · <b>${p.inv}</b> open/close own sheet` : ''}`
    : game.menu === 'vendor-menu'
      ? ` · <b>${p.secondary}</b> equip${players.length > 1 ? ` · <b>${p.confirm}/${p.inv}</b> join shop · <b>${p.cancel}</b> leave` : ''}`
      : game.menu === 'keys-menu'
        ? ` · <b>${p.tabL}/${p.tabR}</b> KB / Controller${ctrlTab === 'pad' ? ` · <b>${p.playerPrev}/${p.playerNext}</b> P1–P4 · <b>${p.secondary}</b> clear` : ''}`
        : '';
  el.innerHTML = `${ownerBadge}<b>D-Pad / LS</b> move · <b>RS</b> scroll · <b>${p.confirm}</b> select${extra} · <b>${p.cancel}</b> back`;
  el.classList.remove('hidden');
}
function menuFocusables() {
  if (!game.menu) return [];
  const root = $(`#${game.menu}`);
  if (!root || root.classList.contains('hidden')) return [];
  return Array.from(root.querySelectorAll('button:not(:disabled), select, input[type=checkbox], input[type=number], input[type=range], .ccard, .rcard, .cell, .node, summary'))
    .filter((el) => {
      if (el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    });
}
function setPadFocus(el) {
  if (padFocusEl) padFocusEl.classList.remove('pad-focus');
  padFocusEl = el || null;
  if (!el) { hideTip(); return; }
  el.classList.add('pad-focus');
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  showTipForEl(el);
  if (game.menu === 'join-menu' && game.pendingJoin && el.classList.contains('ccard') && el.dataset.clsId) {
    game.pendingJoin.cls = el.dataset.clsId;
    for (const c of $$('#joinClassList .ccard')) c.classList.toggle('sel', c === el);
    const nm = (game.pendingJoin.name || 'RUNNER').trim() || 'RUNNER';
    $('#btnJoinGo').textContent = `Create P${players.length + 1} · ${nm} (${CLASSES[game.pendingJoin.cls].name} LV 1)`;
  } else if (game.menu === 'join-menu' && game.pendingJoin && el.classList.contains('rcard') && el.dataset.heroId) {
    game.pendingJoin.rosterId = el.dataset.heroId;
    for (const c of $$('#joinRosterBox .rcard')) c.classList.toggle('sel', c === el);
    const pick = availableRoster().find((h) => h.id === el.dataset.heroId);
    if (pick) $('#btnJoinGo').textContent = `Load P${players.length + 1} · ${pick.name} (${CLASSES[pick.cls].name} LV ${pick.lvl})`;
  }
}
function focusDefaultMenuEl() {
  if (game.menu === 'class-menu') { clearPadFocus(); return; }
  const items = menuFocusables();
  if (!items.length) return;
  // In Gear / Vendor, prefer the first occupied bag/stock item cell so its comparison tooltip appears immediately
  const preferred = (game.menu === 'inventory-menu' || game.menu === 'vendor-menu')
    ? items.find((el) => el.classList.contains('cell') && !el.classList.contains('eq') && el._tipHtml)
      || items.find((el) => el.classList.contains('cell') && el._tipHtml)
      || items.find((el) => el.classList.contains('cell'))
      || items[0]
    : items[0];
  setPadFocus(preferred);
}
function focusNearestToPoint(x, y) {
  const items = menuFocusables();
  if (!items.length) { clearPadFocus(); return; }
  let best = items[0], bd = 1e9;
  for (const el of items) {
    const r = el.getBoundingClientRect();
    const d = Math.hypot(r.left + r.width * 0.5 - x, r.top + r.height * 0.5 - y);
    if (d < bd) { bd = d; best = el; }
  }
  setPadFocus(best);
}
const LIST_MENUS = new Set(['title-menu', 'pause-menu', 'options-menu', 'confirm-menu', 'keys-menu', 'coop-menu', 'dev', 'death-menu']);
function groupVisualRows(items) {
  const rows = [];
  for (const el of items) {
    const r = el.getBoundingClientRect();
    const cy = r.top + r.height * 0.5;
    let row = rows.find((rw) => Math.abs(rw.cy - cy) < 16);
    if (!row) { row = { cy, els: [] }; rows.push(row); }
    row.els.push({ el, cx: r.left + r.width * 0.5 });
  }
  rows.sort((a, b) => a.cy - b.cy);
  for (const rw of rows) rw.els.sort((a, b) => a.cx - b.cx);
  return rows;
}
function findListNext(cur, items, dir) {
  const rows = groupVisualRows(items);
  let ri = -1, ci = -1;
  for (let r = 0; r < rows.length; r++) {
    const idx = rows[r].els.findIndex((x) => x.el === cur);
    if (idx >= 0) { ri = r; ci = idx; break; }
  }
  if (ri < 0) return items[0] || null;
  if (dir === 'left' || dir === 'right') {
    const row = rows[ri].els;
    if (row.length <= 1) return null;
    const ni = (ci + (dir === 'right' ? 1 : -1) + row.length) % row.length;
    return row[ni].el;
  }
  const nri = (ri + (dir === 'down' ? 1 : -1) + rows.length) % rows.length;
  const nextRow = rows[nri].els;
  // Pick closest horizontal item on the target row (or first if single control)
  const curCx = rows[ri].els[ci].cx;
  let best = nextRow[0].el, bd = 1e9;
  for (const x of nextRow) {
    const d = Math.abs(x.cx - curCx);
    if (d < bd) { bd = d; best = x.el; }
  }
  return best;
}
// True 2D spatial directional navigation across grids (inventory, paper doll, skill trees, class cards, split panes)
function findSpatialNextIn(cur, items, dir) {
  const cr = cur.getBoundingClientRect();
  const cx = cr.left + cr.width * 0.5, cy = cr.top + cr.height * 0.5;
  let best = null, bestScore = 1e9;
  for (const el of items) {
    if (el === cur) continue;
    const r = el.getBoundingClientRect();
    const ex = r.left + r.width * 0.5, ey = r.top + r.height * 0.5;
    const dx = ex - cx, dy = ey - cy;
    let prim = 0, perp = 0, overlap = false;
    if (dir === 'up') {
      if (dy >= -4) continue;
      prim = -dy; perp = Math.abs(dx);
      overlap = r.right > cr.left + 2 && r.left < cr.right - 2;
    } else if (dir === 'down') {
      if (dy <= 4) continue;
      prim = dy; perp = Math.abs(dx);
      overlap = r.right > cr.left + 2 && r.left < cr.right - 2;
    } else if (dir === 'left') {
      if (dx >= -4) continue;
      prim = -dx; perp = Math.abs(dy);
      overlap = r.bottom > cr.top + 2 && r.top < cr.bottom - 2;
    } else {
      if (dx <= 4) continue;
      prim = dx; perp = Math.abs(dy);
      overlap = r.bottom > cr.top + 2 && r.top < cr.bottom - 2;
    }
    // Strongly prefer items aligned in the same column (up/down) or same row (left/right)
    const score = prim + perp * (overlap ? 1.15 : 2.8);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  return best;
}
function findSpatialNext(cur, items, dir) {
  if (LIST_MENUS.has(game.menu)) return findListNext(cur, items, dir);
  return findSpatialNextIn(cur, items, dir);
}
function handlePadMenuScroll(deltaY, padSlot = 0) {
  if (!game.menu) {
    const pi = playerIdxForPad(padSlot);
    if (pi >= 0 && personalMenus[pi]) {
      const layer = $('#splitMenusLayer');
      const body = layer && layer.querySelector(`.split-menu-pane[data-pidx="${pi}"] .split-pane-body`);
      if (body) {
        body.scrollTop += deltaY * 420;
        personalMenus[pi].scrollTop = body.scrollTop;
      }
    }
    return;
  }
  if (game.menu === 'inventory-menu') {
    const pi = playerIdxForPad(padSlot);
    const useIdx = pi >= 0 && openChars.has(pi) ? pi : openChars.keys().next().value;
    if (useIdx !== undefined) {
      const win = charWinEl(useIdx);
      if (win) win.scrollTop += deltaY * 420;
      const st = openChars.get(useIdx);
      if (st && st.focusEl && st.focusEl.isConnected) setCharWinFocus(useIdx, st.focusEl);
    }
    return;
  }
  if (game.menu === 'vendor-menu') {
    const pi = playerIdxForPad(padSlot);
    const useIdx = pi >= 0 && openVends.has(pi) ? pi : openVends.keys().next().value;
    if (useIdx !== undefined) {
      const win = vendWinEl(useIdx);
      if (win) win.scrollTop += deltaY * 420;
      const st = openVends.get(useIdx);
      if (st && st.focusEl && st.focusEl.isConnected) setVendWinFocus(useIdx, st.focusEl);
    }
    return;
  }
  const box = $(`#${game.menu} .box`);
  if (box) box.scrollTop += deltaY * 420;
  if (padFocusEl && padFocusEl.isConnected) showTipForEl(padFocusEl);
}
function restoreMenuFocusAfterUpdate(focusKey, px, py) {
  if (!game.menu || game.menu === 'inventory-menu') return;
  const items = menuFocusables();
  if (focusKey) {
    const match = items.find((el) => el.dataset && el.dataset.focusKey === focusKey);
    if (match) { setPadFocus(match); return; }
  }
  if (!padFocusEl || !padFocusEl.isConnected) focusNearestToPoint(px, py);
  else showTipForEl(padFocusEl);
}
function handleCharWinNav(pi, dir) {
  if (!openChars.has(pi)) {
    // Player without an open window pressing Select/View/- pops open THEIR OWN window side-by-side!
    if (dir === 'toggleInv') openInventory('gear', pi);
    return;
  }
  const st = openChars.get(pi);
  if (dir === 'cancel' || dir === 'start' || dir === 'toggleInv') {
    closeCharWindow(pi);
    return;
  }
  if (dir === 'tabPrev' || dir === 'tabNext') {
    const order = ['gear', 'stats', 'skills'];
    const i = order.indexOf(st.tab || 'gear');
    st.tab = order[(i + (dir === 'tabNext' ? 1 : 2)) % order.length];
    game.charTab = st.tab;
    renderCharWindow(pi, false);
    return;
  }
  const items = charWinFocusables(pi);
  if (!items.length) return;
  if (!st.focusEl || !st.focusEl.isConnected || items.indexOf(st.focusEl) < 0) {
    focusCharWinDefault(pi, st.focusKey, null);
    return;
  }
  const cur = st.focusEl;
  if (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down') {
    const next = findSpatialNext(cur, items, dir);
    if (next) setCharWinFocus(pi, next);
    return;
  }
  if (dir === 'secondary') {
    if (cur._padSecondary) cur._padSecondary();
    return;
  }
  if (dir === 'confirm') {
    cur.click();
  }
}
function handleVendWinNav(pi, dir) {
  if (!openVends.has(pi)) {
    // Another player pressing Confirm (A) or Select while Mags is open joins shopping side-by-side!
    if (dir === 'confirm' || dir === 'toggleInv') openVendor(pi);
    return;
  }
  const st = openVends.get(pi);
  if (dir === 'cancel' || dir === 'start') {
    closeVendWindow(pi);
    return;
  }
  if (dir === 'toggleInv') {
    closeVendWindow(pi);
    if (openVends.size === 0) openInventory('gear', pi);
    return;
  }
  const items = vendWinFocusables(pi);
  if (!items.length) return;
  if (!st.focusEl || !st.focusEl.isConnected || items.indexOf(st.focusEl) < 0) {
    focusVendWinDefault(pi, st.focusKey, null);
    return;
  }
  const cur = st.focusEl;
  if (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down') {
    const next = findSpatialNext(cur, items, dir);
    if (next) setVendWinFocus(pi, next);
    return;
  }
  if (dir === 'secondary') {
    if (cur._padSecondary) cur._padSecondary();
    return;
  }
  if (dir === 'confirm') {
    cur.click();
  }
}
function resolvePadPlayerForWindow(padSlot) {
  let pi = playerIdxForPad(padSlot);
  if (pi >= 0) return pi;
  const waiting = players.find((p, i) => i > 0 && p.padSlot < 0 && game.coopInputs[i] !== 'none');
  if (waiting) {
    assignPadToPlayer(waiting.idx, padSlot);
    return waiting.idx;
  }
  return -1;
}
function handlePadMenuNav(dir, padSlot = 0) {
  // Independent non-pausing split-screen personal menu panes: route each controller strictly to its own pane!
  if (!game.menu) {
    const pi = playerIdxForPad(padSlot);
    if (pi >= 0 && personalMenus[pi]) {
      handlePersonalPaneNav(pi, dir);
    }
    return;
  }
  // Multi-window per-player character & vendor panels: route each controller strictly to its OWN player's window!
  if (game.menu === 'inventory-menu') {
    const pi = resolvePadPlayerForWindow(padSlot);
    if (pi >= 0) handleCharWinNav(pi, dir);
    return;
  }
  if (game.menu === 'vendor-menu') {
    const pi = resolvePadPlayerForWindow(padSlot);
    if (pi >= 0) handleVendWinNav(pi, dir);
    return;
  }
  // Simultaneous traditional arcade multi-player character select: EVERY controller moves its own cursor!
  if (game.menu === 'class-menu') {
    handleClassLobbyPad(padSlot, dir);
    return;
  }
  // Pressing Select/View/- from Pause menu opens that player's personal inventory directly!
  if (dir === 'toggleInv' && game.menu === 'pause-menu' && game.sim) {
    const pi = playerIdxForPad(padSlot);
    openInventory('gear', pi >= 0 ? pi : 0);
    return;
  }
  if (dir === 'cancel' || dir === 'start') {
    clearPadFocus();
    if (game.menu === 'join-menu') { cancelHotJoin(); return; }
    if (game.menu === 'pause-menu' || game.menu === 'terminal') showMenu(null);
    else if (game.menu && game.menu !== 'title-menu' && game.menu !== 'death-menu') popMenu();
    return;
  }
  if ((dir === 'tabPrev' || dir === 'tabNext') && game.menu === 'keys-menu') {
    ctrlTab = ctrlTab === 'pad' ? 'kbm' : 'pad';
    renderKeys();
    syncPadMenuLegend();
    setTimeout(() => focusDefaultMenuEl(), 0);
    return;
  }
  if ((dir === 'playerPrev' || dir === 'playerNext') && game.menu === 'keys-menu' && ctrlTab === 'pad') {
    ctrlPadPlayer = (ctrlPadPlayer + (dir === 'playerNext' ? 1 : 3)) % 4;
    audio.play('ui_click');
    renderKeys();
    syncPadMenuLegend();
    setTimeout(() => focusDefaultMenuEl(), 0);
    return;
  }
  if ((dir === 'tabPrev' || dir === 'tabNext') && game.menu === 'join-menu' && game.pendingJoin) {
    const avail = availableRoster();
    if (avail.length) {
      game.pendingJoin.mode = game.pendingJoin.mode === 'roster' ? 'create' : 'roster';
      game.pendingJoin._redraw && game.pendingJoin._redraw();
      game.pendingJoin._focus && game.pendingJoin._focus();
    }
    return;
  }
  const items = menuFocusables();
  if (!items.length) return;
  if (!padFocusEl || !padFocusEl.isConnected || items.indexOf(padFocusEl) < 0) {
    focusDefaultMenuEl();
    return;
  }
  const cur = padFocusEl;
  const cr = cur.getBoundingClientRect();
  const px = cr.left + cr.width * 0.5, py = cr.top + cr.height * 0.5;
  const fk = (cur.dataset && cur.dataset.focusKey) || null;
  if (dir === 'left' || dir === 'right') {
    const step = dir === 'right' ? 1 : -1;
    if (cur.tagName === 'SELECT') {
      cur.selectedIndex = (cur.selectedIndex + step + cur.options.length) % cur.options.length;
      cur.dispatchEvent(new Event('change'));
      // Preserve focus on this exact dropdown even if onchange rebuilt the DOM (e.g. Co-op input list!)
      restoreMenuFocusAfterUpdate(fk, px, py);
      return;
    }
    if (cur.tagName === 'INPUT' && cur.type === 'number') {
      cur.value = String(Math.max(+cur.min || 1, Math.min(+cur.max || 60, (+cur.value || 1) + step)));
      return;
    }
    if (cur.tagName === 'INPUT' && cur.type === 'range') {
      const stp = +cur.step || 0.1;
      const mn = +cur.min || 0, mx = +cur.max || 2;
      const nv = Math.max(mn, Math.min(mx, +(Number(cur.value) + step * stp).toFixed(2)));
      cur.value = String(nv);
      cur.dispatchEvent(new Event('input'));
      return;
    }
    const next = findSpatialNext(cur, items, dir);
    if (next) setPadFocus(next);
    return;
  }
  if (dir === 'up' || dir === 'down') {
    const next = findSpatialNext(cur, items, dir);
    if (next) setPadFocus(next);
    else {
      // Wrap vertically on simple single-column lists (Title, Pause, Options)
      const wrap = dir === 'down' ? items[0] : items[items.length - 1];
      if (wrap && wrap !== cur && !cur.classList.contains('cell')) setPadFocus(wrap);
    }
    return;
  }
  if (dir === 'secondary') {
    if (cur._padSecondary) {
      cur._padSecondary();
      setTimeout(() => restoreMenuFocusAfterUpdate(fk, px, py), 0);
    }
    return;
  }
  if (dir === 'confirm') {
    if (cur.tagName === 'INPUT' && cur.type === 'checkbox') {
      cur.checked = !cur.checked;
      cur.dispatchEvent(new Event('change'));
      restoreMenuFocusAfterUpdate(fk, px, py);
    } else if (cur.tagName === 'SELECT') {
      cur.selectedIndex = (cur.selectedIndex + 1) % cur.options.length;
      cur.dispatchEvent(new Event('change'));
      restoreMenuFocusAfterUpdate(fk, px, py);
    } else if (game.menu === 'join-menu' && (cur.classList.contains('ccard') || cur.classList.contains('rcard'))) {
      // In Hot-Join: pressing confirm on the highlighted roster or class card joins immediately!
      if (cur.classList.contains('sel')) {
        confirmHotJoin();
      } else {
        cur.click();
        setTimeout(() => {
          const selCard = $('#join-menu .rcard.sel, #join-menu .ccard.sel');
          if (selCard) setPadFocus(selCard);
        }, 0);
      }
    } else {
      cur.click();
      // Preserve focus position & refresh tooltip if the menu re-rendered (e.g. equip/unequip/buy/sell/learn)
      setTimeout(() => restoreMenuFocusAfterUpdate(fk, px, py), 0);
    }
  }
}

function currentInputValue(pi) {
  const pl = players[pi];
  if (pl && pl.padSlot >= 0) return `pad:${pl.padSlot}`;
  return game.coopInputs[pi] || 'auto';
}
function assignPadToPlayer(pi, padSlot) {
  // Steal padSlot cleanly if another player currently owns it
  for (let i = 0; i < players.length; i++) {
    if (i !== pi && players[i].padSlot === padSlot) {
      players[i].padSlot = -1;
      if (game.coopInputs[i] === `pad:${padSlot}`) game.coopInputs[i] = i === 0 ? 'kbm' : 'auto';
    }
  }
  for (let i = 0; i < game.coopInputs.length; i++) {
    if (i !== pi && game.coopInputs[i] === `pad:${padSlot}`) game.coopInputs[i] = i === 0 ? 'kbm' : 'auto';
  }
  if (players[pi]) players[pi].padSlot = padSlot;
  game.coopInputs[pi] = padSlot >= 0 ? `pad:${padSlot}` : (pi === 0 ? 'kbm' : 'auto');
  if (pi === 0) {
    if (padSlot >= 0) p1PreferKbm = false;
    refreshKeyHints();
  }
}
function setPlayerInputPref(pi, val) {
  game.coopInputs[pi] = val;
  if (val.startsWith('pad:')) {
    assignPadToPlayer(pi, +val.slice(4));
  } else {
    if (players[pi]) players[pi].padSlot = -1;
    if (pi === 0) {
      p1PreferKbm = (val === 'kbm');
      refreshKeyHints();
    }
  }
  syncPadLockHint();
}
function padModeIsKbmOnly() {
  return game.coopInputs[0] === 'kbm' || player.padSlot < 0;
}
function padSlotForPlayer(pi) {
  const pl = players[pi];
  if (pl) return pl.padSlot;
  const pref = game.coopInputs[pi];
  if (pref && pref.startsWith('pad:')) return +pref.slice(4);
  return -1;
}
function playerIdxForPad(padSlot) {
  for (let i = 0; i < players.length; i++) {
    if (players[i].padSlot === padSlot) return i;
  }
  return -1;
}
function padStateForPlayer(pi) {
  const slot = padSlotForPlayer(pi);
  if (slot < 0) return null;
  return padStates[slot] || null;
}
function inputLabelForPlayer(pi) {
  const slot = padSlotForPlayer(pi);
  const pref = game.coopInputs[pi] || 'auto';
  if (slot >= 0) {
    const st = gamepad ? gamepad.getSlot(slot) : null;
    const styleName = st && st.connected ? padLabels(st.style).name : 'Pad';
    return pi === 0 ? `KB+M / Pad #${padNum(slot)} (${styleName})` : `Pad #${padNum(slot)} (${styleName})`;
  }
  if (pi === 0) return pref === 'kbm' ? 'KB+M only' : 'KB+M (or press any pad)';
  return pref === 'none' ? 'Unassigned' : 'Press Start/stick on pad';
}

const gamepad = createGamepad({
  rumbleEnabled: () => opts.rumble !== false,
  getBinds: (slot) => padBindsForSlot(slot),
  isInMenu: (si) => (typeof si === 'number' ? isPadInMenu(si) : !!game.menu),
  isPadBound: (padSlot) => playerIdxForPad(padSlot) >= 0,
  canControlMenu: (padSlot) => {
    // Non-pausing split-screen personal panes: each player's pad controls ONLY their own pane!
    if (!game.menu) {
      const pi = playerIdxForPad(padSlot);
      return pi >= 0 && !!personalMenus[pi];
    }
    // Independent per-player side-by-side windows & simultaneous arcade class select allow EVERY pad at once!
    if (game.menu === 'inventory-menu' || game.menu === 'vendor-menu' || game.menu === 'class-menu') return true;
    // Shared menus: allow active menu owner, OR seamlessly hand ownership to any connected pad
    // if the current owner has been idle (>1.2s) — essential on SteamOS when slot 0 is the idle Deck!
    const owner = resolveMenuOwnerPad();
    if (owner < 0 || padSlot === owner) return true;
    const ownerIdle = !gamepad.getSlot(owner).connected || (performance.now() - gamepad.lastInputTime(owner)) > 1200;
    if (ownerIdle) {
      game.menuOwnerPad = padSlot;
      if (players.length === 1 && game.coopInputs[0] !== 'kbm' && playerIdxForPad(padSlot) < 0) {
        assignPadToPlayer(0, padSlot);
      }
      syncPadMenuLegend();
      return true;
    }
    return false;
  },
  onSlotActive: (slot, on) => {
    const isP0 = slot === player.padSlot;
    if (on) {
      audio.unlock();
      if (isP0 && !personalMenus[0]) {
        p1PreferKbm = false;
        mouse = null; player.target = null; attackHeld.on = false;
        keys.delete('mouse0'); keys.delete('mouse2');
        lastRealMouse.x = -1; lastRealMouse.y = -1;
        document.body.classList.add('pad-active');
        if (game.menu) focusDefaultMenuEl();
      } else if (!personalMenus[0] && game.coopInputs[0] !== 'kbm' && (performance.now() - lastKbmTime) > 1500) {
        // Hide cursor cleanly when a secondary controller is active and no real mouse is in use
        document.body.classList.add('pad-active');
      }
    } else if (isP0 && !opts.padIgnoreMouse) {
      document.body.classList.remove('pad-active');
    }
    syncPadLockHint();
    syncPadMenuLegend();
    refreshKeyHints();
  },
  onUnboundMove: (padSlot, info) => {
    if (!isGameplayMode() || game.menu || busy) return;
    // 1. In solo play, if P1 has no pad OR P1's bound pad has been idle (>2.5s, e.g. docked Steam Deck on slot 0),
    //    moving a stick on a secondary controller seamlessly takes over P1!
    const p1Idle = players.length === 1 && game.coopInputs[0] !== 'kbm' && (
      player.padSlot < 0 ||
      gamepad.lastInputTime(player.padSlot) === 0 ||
      (performance.now() - gamepad.lastInputTime(player.padSlot)) > 2500
    );
    if (p1Idle) {
      const switched = player.padSlot >= 0 && player.padSlot !== padSlot;
      assignPadToPlayer(0, padSlot);
      mouse = null; player.target = null; attackHeld.on = false;
      keys.delete('mouse0'); keys.delete('mouse2');
      lastRealMouse.x = -1; lastRealMouse.y = -1;
      document.body.classList.add('pad-active');
      syncPadLockHint();
      refreshKeyHints();
      if (switched) toast(`Switched P1 to ${info.labels.name} Pad #${padNum(padSlot)}`, '#05d9e8');
      return;
    }
    // 2. Otherwise, if an already-added co-op player (P2-P4) is waiting for a controller, claim this pad for them!
    const waiting = players.find((p, i) => i > 0 && p.padSlot < 0 && game.coopInputs[i] !== 'none');
    if (waiting) {
      assignPadToPlayer(waiting.idx, padSlot);
      toast(`P${waiting.idx + 1} bound to ${info.labels.name} Pad #${padNum(padSlot)}`, waiting.color);
    }
  },
  onUnboundPress: (padSlot, info, btnKind) => {
    if (!isGameplayMode() || game.menu || busy) return false;
    const kbmActive = (performance.now() - lastKbmTime) < 3500;
    const p1Idle = players.length === 1 && game.coopInputs[0] !== 'kbm' && (
      player.padSlot < 0 ||
      gamepad.lastInputTime(player.padSlot) === 0 ||
      (performance.now() - gamepad.lastInputTime(player.padSlot)) > 2500
    );
    if (p1Idle && !(btnKind === 'start' && kbmActive)) {
      const switched = player.padSlot >= 0 && player.padSlot !== padSlot;
      assignPadToPlayer(0, padSlot);
      mouse = null; player.target = null; attackHeld.on = false;
      keys.delete('mouse0'); keys.delete('mouse2');
      lastRealMouse.x = -1; lastRealMouse.y = -1;
      document.body.classList.add('pad-active');
      syncPadLockHint();
      refreshKeyHints();
      if (switched) toast(`Switched P1 to ${info.labels.name} Pad #${padNum(padSlot)}`, '#05d9e8');
      return false;
    }
    const waiting = players.find((p, i) => i > 0 && p.padSlot < 0 && game.coopInputs[i] !== 'none');
    if (waiting) {
      assignPadToPlayer(waiting.idx, padSlot);
      toast(`P${waiting.idx + 1} bound to ${info.labels.name} Pad #${padNum(padSlot)}`, waiting.color);
      return false;
    }
    if (players.length < 4) {
      // In Gauntlet Arcade: instant arcade drop-in with pre-built hero (zero roster/gear menus!)
      if (game.mode === 'arcade') {
        const usedCls = new Set(game.heroes.map((h) => h.cls));
        const pickCls = CLASS_IDS.find((c) => !usedCls.has(c)) || CLASS_IDS[players.length % CLASS_IDS.length];
        const nh = newArcadeHero(pickCls);
        const idx = game.heroes.length;
        game.heroes.push(nh);
        syncRuntimePlayers();
        assignPadToPlayer(idx, padSlot);
        const [sx, sz] = spawnOffsetNear(player.x, player.z, idx);
        players[idx].x = sx; players[idx].z = sz; players[idx].visible = true;
        players[idx]._camTarget = { x: sx, z: sz };
        players[idx]._camPos = camPosForTarget(sx, sz, cam.baseDist);
        if (game.sim) {
          game.sim.syncParty(game.heroes);
          game.sim.splitScreen = isSplitActive();
          const st = game.sim.stateOf(idx);
          st.hero.hp = st.stats.maxHp; st.hero.en = st.stats.maxEn;
        }
        syncSplitUi();
        layoutPersonalMenuPanes();
        audio.play('revive');
        toast(`P${idx + 1} DROPPED IN (${CLASSES[pickCls].name})!`, players[idx].color);
        return false;
      }
      return openJoinSelect(padSlot, info, null);
    }
    return false;
  },
  onConnect: (info) => {
    p1PreferKbm = false;
    if (player.padSlot < 0 && game.coopInputs[0] !== 'kbm' && playerIdxForPad(info.slot) < 0) assignPadToPlayer(0, info.slot);
    if (shouldAutoLock()) tryLockPointer();
    if (isIgnoreMouseActive()) document.body.classList.add('pad-active');
    syncPadLockHint();
    toast(`${info.labels.name} Pad #${padNum(info.slot)} connected`, '#05d9e8');
    refreshKeyHints();
    if (game.menu === 'coop-menu') openCoopMenu();
    if (game.menu === 'class-menu') redrawClassLobby();
  },
  onStyleChange: () => {
    syncPadMenuLegend();
    refreshKeyHints();
  },
  onDisconnect: (slot) => {
    const pi = playerIdxForPad(slot);
    if (pi >= 0) {
      players[pi].padSlot = -1;
      if (game.coopInputs[pi] === `pad:${slot}`) game.coopInputs[pi] = 'auto';
    }
    if (game.menu === 'class-menu') {
      for (let i = 0; i < classLobby.slots.length; i++) {
        if (classLobby.slots[i].padSlot === slot) {
          classLobby.slots[i].padSlot = -1;
          if (i > 0) { classLobby.slots[i].joined = false; classLobby.slots[i].ready = false; }
        }
      }
      redrawClassLobby();
    }
    if (player.padSlot < 0) {
      clearPadFocus();
      if (!isIgnoreMouseActive()) releasePointerLock();
      document.body.classList.remove('pad-active');
    }
    syncPadLockHint();
    toast(`Pad #${padNum(slot || 0)} disconnected`, '#7a8aa0');
    refreshKeyHints();
  },
  onActiveChange: (on) => {
    const p0UsesPad = player.padSlot >= 0 && gamepad.getSlot(player.padSlot).active;
    if (on) {
      audio.unlock();
      if (p0UsesPad && !personalMenus[0]) {
        p1PreferKbm = false; mouse = null; player.target = null; attackHeld.on = false; keys.delete('mouse0'); keys.delete('mouse2');
      }
    }
    document.body.classList.toggle('pad-active', (p0UsesPad && !personalMenus[0]) || isIgnoreMouseActive());
    if (on) {
      lastRealMouse.x = -1; lastRealMouse.y = -1;
      if (game.menu) focusDefaultMenuEl();
    } else if (!isIgnoreMouseActive()) {
      clearPadFocus();
      releasePointerLock();
    }
    syncPadLockHint();
    syncPadMenuLegend();
    refreshKeyHints();
  },
  onMenuNav: handlePadMenuNav,
  onMenuScroll: handlePadMenuScroll,
  onAction: (act, padSlot = 0) => {
    const pi = playerIdxForPad(padSlot);
    const pIdx = pi >= 0 ? pi : 0;
    const pl = players[pIdx] || player;
    const ps = padStates[padSlot] || IDLE_PAD_STATE;
    if (act === 'pause') {
      if (!game.menu) {
        if (isSplitRendering()) {
          if (personalMenus[pIdx]) closePersonalMenu(pIdx);
          else openPersonalMenu(pIdx, 'pause');
        } else {
          openPause(pIdx, padSlot);
        }
      }
      return;
    }
    if (act === 'inventory') {
      if (!game.menu && isSplitRendering()) {
        if (personalMenus[pIdx]) closePersonalMenu(pIdx);
        else openPersonalMenu(pIdx, 'inventory');
        return;
      }
      toggleChar(null, pIdx);
      return;
    }
    if (personalMenus[pIdx]) return;
    if (act === 'map') { cycleMapMode(); return; }
    if (act === 'rotL') { rotate(-1); return; }
    if (act === 'rotR') { rotate(1); return; }
    if (act === 'zoomCycle') { zoomIdx = (zoomIdx + 1) % ZOOM_STEPS.length; cam.baseDist = ZOOM_STEPS[zoomIdx]; cam.dist = cam.baseDist; return; }
    if (act === 'stim') { useSkillFor(pl, 'stim', true, ps); return; }
    if (act === 'pulse' || act === 'nova' || act === 'dash' || act === 'lan') {
      useSkillFor(pl, act, false, ps);
      return;
    }
    if (act === 'south') {
      const it = nearestInteract(pl);
      if (it) interact(pl);
      else if (game.sim) {
        const st = game.sim.stateOf(pl);
        if (!st.downed && st.hero.hp > 0) {
          const tgt = pl.padAim.enemy && !pl.padAim.enemy.dying ? pl.padAim.enemy : null;
          const yaw = tgt ? Math.atan2(tgt.x - pl.x, tgt.z - pl.z) : padAimYawFor(pl);
          game.sim.attack(pl, yaw, tgt);
        }
      }
    }
  },
});

function padStickWorld(sx, sy) {
  const { fwd, right } = camBasis(cam.yaw, cam.pitch);
  const fl = Math.hypot(fwd[0], fwd[2]) || 1;
  return [(fwd[0] / fl) * -sy + right[0] * sx, (fwd[2] / fl) * -sy + right[2] * sx];
}
function padAimYawFor(pl) {
  const aim = pl.padAim;
  if (aim.enemy && !aim.enemy.dying) {
    return Math.atan2(aim.enemy.x - pl.x, aim.enemy.z - pl.z);
  }
  return Math.atan2(aim.dirX, aim.dirZ);
}
// Broad magnetic cone target lock for twin-stick controller aiming
function pickPadTargetFor(pl, dirX, dirZ, activeStick) {
  if (!game.sim || !game.world) return null;
  const maxRange = activeStick ? 14.5 : 10.5;
  const minCos = activeStick ? 0.72 : 0.45;
  let best = null, bestScore = 1e9;
  for (const e of game.sim.enemies) {
    if (e.dying || e.hp <= 0) continue;
    const dx = e.x - pl.x, dz = e.z - pl.z;
    const d = Math.hypot(dx, dz);
    if (d > maxRange || d < 0.05) continue;
    const cs = (dx * dirX + dz * dirZ) / d;
    if (cs < minCos && d > 3.2) continue;
    if (!game.world.nav.los(pl.x, pl.z, e.x, e.z, 0.08)) continue;
    const angPen = Math.acos(Math.max(-1, Math.min(1, cs)));
    const score = d * 0.55 + angPen * 7.5 - (e === pl.padAim.enemy ? 1.2 : 0);
    if (score < bestScore) { bestScore = score; best = e; }
  }
  return best;
}
function updatePadAimFor(pl, ps, dt) {
  const aim = pl.padAim;
  const rsLen = Math.hypot(ps.rs[0], ps.rs[1]);
  const lsLen = Math.hypot(ps.ls[0], ps.ls[1]);
  aim.aiming = rsLen > 0.14;
  let wantDX = aim.dirX, wantDZ = aim.dirZ;
  let wantDist = 4.2;
  if (rsLen > 0.14) {
    const w = padStickWorld(ps.rs[0], ps.rs[1]);
    const wl = Math.hypot(w[0], w[1]) || 1;
    wantDX = w[0] / wl; wantDZ = w[1] / wl;
    const curved = Math.pow(Math.min(1, rsLen), 1.55);
    wantDist = 2.0 + curved * (PAD_AIM_MAX - 2.0);
  } else if (lsLen > 0.2) {
    const w = padStickWorld(ps.ls[0], ps.ls[1]);
    const wl = Math.hypot(w[0], w[1]) || 1;
    wantDX = w[0] / wl; wantDZ = w[1] / wl;
    wantDist = 4.2;
  } else {
    wantDX = Math.sin(pl.yaw); wantDZ = Math.cos(pl.yaw);
    wantDist = 4.2;
  }
  const kDir = 1 - Math.exp(-dt * (rsLen > 0.14 ? 14 : 7));
  const nx = aim.dirX + (wantDX - aim.dirX) * kDir;
  const nz = aim.dirZ + (wantDZ - aim.dirZ) * kDir;
  const nl = Math.hypot(nx, nz) || 1;
  aim.dirX = nx / nl;
  aim.dirZ = nz / nl;
  aim.dist += (wantDist - aim.dist) * (1 - Math.exp(-dt * 11));

  aim.enemy = pickPadTargetFor(pl, aim.dirX, aim.dirZ, rsLen > 0.14);
  if (aim.enemy) {
    aim.x = aim.enemy.x;
    aim.z = aim.enemy.z;
  } else {
    aim.x = pl.x + aim.dirX * aim.dist;
    aim.z = pl.z + aim.dirZ * aim.dist;
  }

  const sp = projectInto(pl.idx, aim.x, game.world.floorY + (aim.enemy ? 0.9 : 0.05), aim.z, _projTmp0);
  if (sp) {
    const vp = _frameVps[_frameSplitNow ? (pl.idx & 3) : 0];
    const padX = vp.w * 0.06, padY = vp.h * 0.06;
    aim.sx = Math.max(vp.x + padX, Math.min(vp.x + vp.w - padX, sp[0]));
    aim.sy = Math.max(vp.y + padY, Math.min(vp.y + vp.h - padY, sp[1]));
  } else {
    aim.sx = -1; aim.sy = -1;
  }
}

const NON_KBM_SWITCH_KEYS = new Set([
  'Escape', 'Meta', 'Alt', 'Control', 'Shift', 'CapsLock', 'NumLock', 'ScrollLock',
  'ContextMenu', 'OS', 'Unidentified',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
  'AudioVolumeUp', 'AudioVolumeDown', 'AudioVolumeMute', 'MediaPlayPause', 'MediaTrackNext', 'MediaTrackPrevious',
]);
window.addEventListener('keydown', (e) => {
  if (NON_KBM_SWITCH_KEYS.has(e.key)) return;
  // Don't let SteamOS Web-Browser/Desktop keyboard emulation (Arrow/Enter/Tab) break controller lock
  if (isIgnoreMouseActive() && !(e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) {
    if (opts.padLock !== false && !isPointerLocked()) tryLockPointer();
    return;
  }
  lastKbmTime = performance.now();
  p1PreferKbm = true;
  const p0Slot = padSlotForPlayer(0);
  if (p0Slot >= 0 && gamepad.getSlot(p0Slot).active) {
    releasePointerLock();
    gamepad.setInactive(p0Slot);
    document.body.classList.remove('pad-active');
    clearPadFocus();
  } else {
    refreshKeyHints();
  }
}, true);

function useSkill(id, auto) { useSkillFor(player, id, auto, padStateForPlayer(0)); }
function useSkillFor(pl, id, auto, ps) {
  const sim = game.sim;
  if (!sim || game.menu || busy || personalMenus[pl.idx]) return;
  const st = sim.stateOf(pl);
  if (st.downed || st.hero.hp <= 0) return;
  const isP1 = pl.idx === 0;
  const usePad = !!(ps && ps.active && !auto) || !isP1;
  const aim = pl.padAim;
  let c = usePad ? [aim.x, aim.z] : (!auto && cursorFloor(hover.x, hover.y));
  if (!c) {
    const sl = isP1 ? Math.hypot(stick.x, stick.y) : 0;
    let yaw = pl.yaw;
    if (sl > 0.2) yaw = Math.atan2(stickWorld()[0], stickWorld()[1]);
    else if (id !== 'dash') { const e = nearestEnemy(14); if (e) yaw = Math.atan2(e.x - pl.x, e.z - pl.z); }
    c = [pl.x + Math.sin(yaw) * 8, pl.z + Math.cos(yaw) * 8];
  }
  const lockedEnemy = usePad
    ? (aim.enemy && !aim.enemy.dying ? aim.enemy : null)
    : (!auto && hover.enemy && !hover.enemy.dying ? hover.enemy : null);
  let ok = false;
  if (id === 'pulse') {
    const t = lockedEnemy ? [lockedEnemy.x, lockedEnemy.z] : c;
    ok = sim.pulse(pl, t[0], t[1], lockedEnemy);
    if (ok) pl.path = null;
  } else if (id === 'nova') {
    let t = lockedEnemy ? [lockedEnemy.x, lockedEnemy.z] : c;
    if (auto) { const e = nearestEnemy(11); if (e) t = [e.x, e.z]; }
    ok = sim.nova(pl, t[0], t[1], lockedEnemy);
  } else if (id === 'dash') {
    const ab = st.ab.dash;
    if (ab && ab.isDash && usePad && ps && Math.hypot(ps.ls[0], ps.ls[1]) > 0.2) {
      const w = padStickWorld(ps.ls[0], ps.ls[1]);
      c = [pl.x + w[0] * 8, pl.z + w[1] * 8];
    }
    const t = (!ab || !ab.isDash) && lockedEnemy ? [lockedEnemy.x, lockedEnemy.z] : c;
    ok = sim.dash(pl, t[0], t[1], lockedEnemy);
  } else if (id === 'lan') {
    ok = sim.lan(pl, pl.x, pl.z, null);
  } else if (id === 'stim') ok = sim.stim(pl);
  if (isP1 && !ok && id !== 'stim' && st.cd[id] <= 0 && st.hero.en < (st.ab[id].cost || 0)) flashSkill(id);
}
// the stick direction on the floor: up on screen = away from the camera
function stickWorld() {
  const { fwd, right } = camBasis(cam.yaw, cam.pitch);
  const fl = Math.hypot(fwd[0], fwd[2]);
  return [(fwd[0] / fl) * -stick.y + right[0] * stick.x, (fwd[2] / fl) * -stick.y + right[2] * stick.x];
}
function flashSkill(id) { audio.play('ui_err'); const el = $(`#sk-${id}`); el.classList.remove('nope'); void el.offsetWidth; el.classList.add('nope'); }
function standAttack() {
  if (personalMenus[0]) return;
  const c = cursorFloor(hover.x, hover.y);
  if (!c) return;
  player.path = null;
  game.sim.attack(player, Math.atan2(c[0] - player.x, c[1] - player.z), hover.enemy && !hover.enemy.dying ? hover.enemy : null);
}
function walkTo(x, z) {
  const path = game.world.nav.path(player.x, player.z, x, z, PLAYER_R);
  if (path && path.length) player.path = path;
}
// Per-frame cached camera basis, tan(fov/2), and per-viewport projection params (zero reflows/allocs per call)
const _camFwd = [0, 0, 0], _camRight = [0, 0, 0], _camUp = [0, 0, 0];
const _sharedCamPos = [0, 10, 0];
let _frameTanHalfFov = Math.tan((38 * Math.PI) / 360);
let _frameSplitNow = false;
let _frameCamReady = false;
const _projTmp0 = [0, 0], _projTmp1 = [0, 0];
const _frameVps = [0, 1, 2, 3].map((i) => ({
  x: 0, y: 0, w: 1280, h: 720, aspect: 1280 / 720, splitCount: 0, vp: i,
  roX: 0, roY: 10, roZ: 0, invDenX: 1, invDenY: 1, halfW: 640, halfH: 360, cx: 640, cy: 360,
}));
const _projectForVp = [0, 1, 2, 3].map((vi) => (x, y, z) => projectFor(vi, x, y, z));

function updateFrameCameraCache(splitNow) {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
  const fx = sy * cp, fy0 = sp, fz = cy * cp;
  const rx = -cy, ry = 0, rz = sy;
  const ux = ry * fz - rz * fy0, uy = rz * fx - rx * fz, uz = rx * fy0 - ry * fx;
  _camFwd[0] = fx; _camFwd[1] = fy0; _camFwd[2] = fz;
  _camRight[0] = rx; _camRight[1] = ry; _camRight[2] = rz;
  _camUp[0] = ux; _camUp[1] = uy; _camUp[2] = uz;
  const tf = Math.tan((cam.fov * Math.PI) / 360);
  _frameTanHalfFov = tf;
  _frameSplitNow = !!splitNow;

  const floorY = game.world ? game.world.floorY : 0;
  _sharedCamPos[0] = cam.target[0] - fx * cam.dist;
  _sharedCamPos[1] = floorY + 1 - fy0 * cam.dist;
  _sharedCamPos[2] = cam.target[1] - fz * cam.dist;

  const W = canvasCssW || 1, H = canvasCssH || 1;
  const nVp = splitNow ? Math.max(1, Math.min(4, players.length)) : 1;
  const splitCount = !splitNow ? 0 : (players.length === 2 ? 2 : 4);
  for (let i = 0; i < nVp; i++) {
    const vp = _frameVps[i];
    if (!splitNow) {
      vp.x = 0; vp.y = 0; vp.w = W; vp.h = H;
    } else if (splitCount === 2) {
      const hw = W * 0.5;
      vp.x = i * hw; vp.y = 0; vp.w = hw; vp.h = H;
    } else {
      const hw = W * 0.5, hh = H * 0.5;
      vp.x = (i % 2) * hw; vp.y = (i >> 1) * hh; vp.w = hw; vp.h = hh;
    }
    vp.aspect = vp.w / Math.max(1, vp.h);
    vp.splitCount = splitCount;
    vp.invDenX = 1 / (tf * vp.aspect);
    vp.invDenY = 1 / tf;
    vp.halfW = vp.w * 0.5;
    vp.halfH = vp.h * 0.5;
    vp.cx = vp.x + vp.halfW;
    vp.cy = vp.y + vp.halfH;
    const pl = players[i] || player;
    const ro = (splitNow && pl && pl._camPos) ? pl._camPos : _sharedCamPos;
    vp.roX = ro[0]; vp.roY = ro[1]; vp.roZ = ro[2];
  }
  _frameCamReady = true;
}

// project a world point into out[0..1] for player pIdx's viewport (zero allocations)
function projectInto(pIdx, x, y, z, out) {
  if (!_frameCamReady) updateFrameCameraCache(isSplitRendering());
  const vp = _frameVps[_frameSplitNow ? (pIdx & 3) : 0];
  const vx = x - vp.roX, vy = y - vp.roY, vz = z - vp.roZ;
  const d = vx * _camFwd[0] + vy * _camFwd[1] + vz * _camFwd[2];
  if (d < 0.1) return null;
  const invD = 1 / d;
  const sx = (vx * _camRight[0] + vy * _camRight[1] + vz * _camRight[2]) * invD * vp.invDenX;
  const sy = (vx * _camUp[0] + vy * _camUp[1] + vz * _camUp[2]) * invD * vp.invDenY;
  out[0] = vp.cx + sx * vp.halfW;
  out[1] = vp.cy - sy * vp.halfH;
  return out;
}
// project a world point to CSS pixels for player pIdx's viewport (or shared screen)
function projectFor(pIdx, x, y, z) {
  return projectInto(pIdx, x, y, z, [0, 0]);
}
function project(x, y, z) {
  return projectInto(0, x, y, z, [0, 0]);
}
// what is under the cursor: a loot label, else the nearest enemy body (within P1's viewport when split)
function pickHover() {
  hover.loot = null; hover.enemy = null;
  const sim = game.sim;
  if (!sim || hover.x < 0 || personalMenus[0]) return;
  if (!_frameCamReady) updateFrameCameraCache(isSplitRendering());
  const vp0 = _frameVps[0];
  if (_frameSplitNow) {
    if (hover.x < vp0.x || hover.x > vp0.x + vp0.w || hover.y < vp0.y || hover.y > vp0.y + vp0.h) return;
  }
  for (let i = 0; i < labels.length; i++) {
    const b = labels[i];
    if (hover.x >= b.x && hover.x <= b.x + b.w && hover.y >= b.y && hover.y <= b.y + b.h) { hover.loot = b.loot; return; }
  }
  let best = 1e9;
  const fy = game.world.floorY;
  const focusX = (_frameSplitNow && player._camTarget) ? player._camTarget.x : cam.target[0];
  const focusZ = (_frameSplitNow && player._camTarget) ? player._camTarget.z : cam.target[1];
  const maxR = Math.max(30, (_frameSplitNow ? cam.baseDist : cam.dist) * 1.15);
  const maxD2 = maxR * maxR;
  const minX = vp0.x - 100, maxX = vp0.x + vp0.w + 100;
  const minY = vp0.y - 120, maxY = vp0.y + vp0.h + 120;
  const enemies = sim.enemies;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.dying) continue;
    const edx = e.x - focusX, edz = e.z - focusZ;
    if (edx * edx + edz * edz > maxD2) continue;
    const top = projectInto(0, e.x, fy + e.A.by * e.scale * 1.6, e.z, _projTmp0);
    if (!top || top[0] < minX || top[0] > maxX || top[1] < minY || top[1] > maxY) continue;
    const bot = projectInto(0, e.x, fy + 0.1, e.z, _projTmp1);
    if (!bot) continue;
    const h = Math.max(20, bot[1] - top[1]);
    const w = Math.max(18, h * (e.A.type === 0 ? 0.45 : 0.8));
    const cx = (top[0] + bot[0]) * 0.5, cy = (top[1] + bot[1]) * 0.5;
    const dx = Math.abs(hover.x - cx) / (w * 0.5 + 6), dy = Math.abs(hover.y - cy) / (h * 0.5 + 6);
    const d = dx > dy ? dx : dy;
    if (d < 1 && d < best) { best = d; hover.enemy = e; }
  }
}
canvas.addEventListener('wheel', (e) => { cam.baseDist = Math.max(18, Math.min(110, cam.baseDist * Math.exp(e.deltaY * 0.0012))); cam.dist = cam.baseDist; e.preventDefault(); }, { passive: false });

function rotate(dir) {
  cam.view = (cam.view + dir + 4) % 4;
  if (game.mode === 'level') rebuildLevel(); // cutaway walls depend on the view
}
function camBasis(yaw, pitch) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const fwd = [Math.sin(yaw) * cp, sp, Math.cos(yaw) * cp];
  const right = [-Math.cos(yaw), 0, Math.sin(yaw)];
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { fwd, right, up };
}
function camPosForTarget(tx, tz, dist = cam.baseDist) {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fy = game.world ? game.world.floorY : 0;
  return [tx - Math.sin(cam.yaw) * cp * dist, fy + 1 - sp * dist, tz - Math.cos(cam.yaw) * cp * dist];
}
function camPos() {
  return camPosForTarget(cam.target[0], cam.target[1], cam.dist);
}
// where the cursor ray meets the floor (inside P1's viewport when split-screen is active, zero reflows)
function cursorFloor(mx, my, clampToVp = false) {
  if (!_frameCamReady) updateFrameCameraCache(isSplitRendering());
  const vp = _frameVps[0];
  let lx = mx - canvasRect.left - vp.x;
  let ly = my - canvasRect.top - vp.y;
  if (_frameSplitNow) {
    if (clampToVp) {
      lx = Math.max(0, Math.min(vp.w, lx));
      ly = Math.max(0, Math.min(vp.h, ly));
    } else if (lx < 0 || lx > vp.w || ly < 0 || ly > vp.h) {
      return null;
    }
  }
  const nx = (lx / Math.max(1, vp.w)) * 2 - 1;
  const ny = -((ly / Math.max(1, vp.h)) * 2 - 1);
  const tf = _frameTanHalfFov;
  const sx = nx * tf * vp.aspect, sy = ny * tf;
  const rd0 = _camFwd[0] + _camRight[0] * sx + _camUp[0] * sy;
  const rd1 = _camFwd[1] + _camRight[1] * sx + _camUp[1] * sy;
  const rd2 = _camFwd[2] + _camRight[2] * sx + _camUp[2] * sy;
  if (rd1 >= -1e-4) return null;
  const fy = game.world.floorY;
  const t = (fy - vp.roY) / rd1;
  return [vp.roX + rd0 * t, vp.roZ + rd2 * t];
}
function moveToCursor(force) {
  if (!mouse || !game.world || !isGameplayMode() || personalMenus[0]) return;
  const p = cursorFloor(mouse.x, mouse.y, !force);
  if (!p) return;
  const last = player.path && player.path[player.path.length - 1];
  if (!force && last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.8) return;
  const path = game.world.nav.path(player.x, player.z, p[0], p[1], PLAYER_R);
  if (path && path.length) player.path = path;
}
function nearestInteract(who) {
  if (!game.world || !game.world.interact) return null;
  const list = who ? [who] : players;
  let best = null, bd = 1e9;
  for (const pl of list) {
    if (personalMenus[pl.idx]) continue;
    if (game.sim && game.sim.stateOf(pl).downed) continue;
    for (const it of game.world.interact) {
      if (!it.label) continue;
      const d = Math.hypot(pl.x - it.x, pl.z - it.z);
      if (d < it.r && d < bd) { bd = d; best = it; }
    }
  }
  return best;
}
function interact(who) {
  if (game.menu || busy) return;
  const actor = who || player;
  if (actor && personalMenus[actor.idx]) return;
  const it = nearestInteract(who);
  if (it) {
    if (it.act === openVendor) { openVendor(actor ? actor.idx : 0); return; }
    it.act(actor);
  }
}

// ------------------------------------------------------------------ update
function updateParty(dt, now) {
  const p0Pad = padStateForPlayer(0);
  updatePlayer(dt, now, p0Pad);
  for (let i = 1; i < players.length; i++) {
    updateCoopPlayer(players[i], dt, padStateForPlayer(i));
  }
  // Soft party tether: keep stragglers from getting stranded far behind a corner (shared screen only!)
  if (players.length > 1 && !isSplitActive() && game.sim && game.world && game.world.nav) {
    const alive = players.filter((p) => !game.sim.stateOf(p).downed);
    if (alive.length > 1) {
      let cx = 0, cz = 0;
      for (const p of alive) { cx += p.x; cz += p.z; }
      cx /= alive.length; cz /= alive.length;
      const anchor = alive[0];
      for (const p of alive) {
        if (Math.hypot(p.x - cx, p.z - cz) > 22) {
          const [nx, nz] = spawnOffsetNear(anchor.x, anchor.z, p.idx);
          p.x = nx; p.z = nz; p.path = null;
          game.sim.stateOf(p).invuln = Math.max(game.sim.stateOf(p).invuln, 0.8);
          game.sim.floaters.push({ x: nx, y: 2.2, z: nz, text: 'WARP', col: p.color, t: 0 });
          audio.play('warp', { pan: panAt(nx, nz) });
        }
      }
    }
  }
  revealAround();
}
// Momentum-driven human locomotion with differentiated launch/brake curves, cornering bank,
// forward sprint lean, and grounded idle foot settle (responsive yet fluid & weighty!).
function stepHumanLocomotion(pl, nav, wantVx, wantVz, run, dt, isDashing = false) {
  const ox = pl.x, oz = pl.z;
  const oldYaw = pl.yaw;
  const wantSpd = Math.hypot(wantVx, wantVz);
  const curSpd = Math.hypot(pl.vx || 0, pl.vz || 0);
  // Differentiated acceleration curves:
  //   - Explosive athletic launch (accelRate 14.5) with visible forward surge
  //   - High-friction crisp plant & brake (decelRate 24.0) with backward weight check
  //   - Extra lateral grip when reversing direction so pivots carve sharply!
  const dotV = wantSpd > 1e-3 && curSpd > 1e-3 ? ((pl.vx * wantVx + pl.vz * wantVz) / (curSpd * wantSpd)) : 1;
  const rate = wantSpd > 0.2 ? (dotV < 0.15 ? 26.0 : 14.5) : 24.0;
  const k = 1 - Math.exp(-dt * rate);
  const nvx = (pl.vx || 0) + (wantVx - (pl.vx || 0)) * k;
  const nvz = (pl.vz || 0) + (wantVz - (pl.vz || 0)) * k;
  const ax = dt > 1e-4 ? (nvx - (pl.vx || 0)) / dt : 0;
  const az = dt > 1e-4 ? (nvz - (pl.vz || 0)) / dt : 0;
  pl.vx = nvx;
  pl.vz = nvz;
  const spdNow = Math.hypot(nvx, nvz);
  if (spdNow > 0.04) {
    const so = nav.stepInto(_playerStepOut, pl.x, pl.z, nvx * dt, nvz * dt, PLAYER_R);
    pl.x = so[0]; pl.z = so[1];
  }
  if (wantSpd > 0.25) {
    pl.yaw = turn(pl.yaw, Math.atan2(wantVx, wantVz), dt);
  }
  const moved = Math.hypot(pl.x - ox, pl.z - oz);
  const effSpd = dt > 1e-4 ? Math.min(1.25, moved / dt / Math.max(0.5, run)) : 0;
  pl.speed += (Math.min(1, effSpd) - pl.speed) * (1 - Math.exp(-dt * 15));
  if (moved > 1e-4) {
    pl.phase += moved * 2.85;
  } else if (pl.speed < 0.14 && !isDashing) {
    // Gently settle legs back toward grounded combat stance (multiple of PI) when stopping!
    const restPhase = Math.round(pl.phase / Math.PI) * Math.PI;
    pl.phase += (restPhase - pl.phase) * (1 - Math.exp(-dt * 10));
  }
  // Body-local forward acceleration lean + bold lateral cornering bank (reads clearly from 45° isometric view!)
  const fx = Math.sin(pl.yaw), fz = Math.cos(pl.yaw);
  const rx = Math.cos(pl.yaw), rz = -Math.sin(pl.yaw);
  const fwdAcc = (ax * fx + az * fz) / Math.max(4, run * 3.0);
  const latAcc = (ax * rx + az * rz) / Math.max(4, run * 2.8);
  let dyaw = pl.yaw - oldYaw;
  dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
  const yawRate = dt > 1e-4 ? dyaw / dt : 0;
  pl.yawVel = (pl.yawVel || 0) + (yawRate - (pl.yawVel || 0)) * (1 - Math.exp(-dt * 13));
  const wantLean = Math.max(-0.85, Math.min(1.0, pl.speed * 0.58 + fwdAcc * 0.85));
  const wantBank = Math.max(-1.0, Math.min(1.0, latAcc * 0.72 - pl.yawVel * 0.14 * Math.max(0.25, pl.speed)));
  const lk = 1 - Math.exp(-dt * 11);
  pl.lean = (pl.lean || 0) + (wantLean - (pl.lean || 0)) * lk;
  pl.bank = (pl.bank || 0) + (wantBank - (pl.bank || 0)) * lk;
  if (moved < spdNow * dt * 0.25) { pl.vx *= 0.4; pl.vz *= 0.4; }
  return moved;
}

function updateCoopPlayer(pl, dt, ps) {
  const nav = game.world.nav;
  const sim = game.sim;
  const st = sim ? sim.stateOf(pl) : null;
  if (personalMenus[pl.idx]) {
    pl.path = null; pl.target = null; pl.loot = null;
    pl.menuOpen = true;
    pl.input = { mx: 0, mz: 0, attack: false, menuOpen: true };
    pl.vx = 0; pl.vz = 0;
    pl.speed *= Math.exp(-dt * 10);
    pl.lean *= Math.exp(-dt * 8);
    pl.bank *= Math.exp(-dt * 8);
    return;
  }
  pl.menuOpen = false;
  pl.input = null;
  if (st && (st.downed || st.hero.hp <= 0 || st.dashing)) {
    pl.speed *= 0.9;
    pl.vx *= 0.85; pl.vz *= 0.85;
    if (st.dashing) { pl.phase += dt * 20; pl.speed = 1; pl.lean = 1.0; }
    else { pl.lean *= Math.exp(-dt * 8); pl.bank *= Math.exp(-dt * 8); }
    return;
  }
  const lm = (sim && st) ? sim.liveMods(st) : { move: 0, slow: 0 };
  const run = RUN * (1 + ((st ? st.stats.move : 0) + (lm.move || 0)) / 100) * (1 - (lm.slow || 0));
  if (ps && ps.active) {
    updatePadAimFor(pl, ps, dt);
    if (sim && ps.attackHeld) {
      const tgt = pl.padAim.enemy && !pl.padAim.enemy.dying ? pl.padAim.enemy : null;
      const yaw = tgt ? Math.atan2(tgt.x - pl.x, tgt.z - pl.z) : padAimYawFor(pl);
      sim.attack(pl, yaw, tgt);
    }
    let mx = 0, mz = 0;
    if (Math.hypot(ps.ls[0], ps.ls[1]) > 0.05) {
      const w = padStickWorld(ps.ls[0], ps.ls[1]);
      mx += w[0]; mz += w[1];
    }
    const ml = Math.hypot(mx, mz);
    const wantVx = ml > 1e-4 ? (mx / ml) * run * Math.min(1, ml) : 0;
    const wantVz = ml > 1e-4 ? (mz / ml) * run * Math.min(1, ml) : 0;
    stepHumanLocomotion(pl, nav, wantVx, wantVz, run, dt, false);
  } else {
    stepHumanLocomotion(pl, nav, 0, 0, run, dt, false);
  }
}
function updatePlayer(dt, now, p0Pad) {
  const nav = game.world.nav;
  const sim = game.sim;
  const st = sim ? sim.stateOf(player) : null;
  if (personalMenus[0]) {
    player.path = null; player.target = null; player.loot = null;
    player.menuOpen = true;
    player.input = { mx: 0, mz: 0, attack: false, menuOpen: true };
    mouse = null; attackHeld.on = false;
    player.speed *= Math.exp(-dt * 10);
    return;
  }
  player.menuOpen = false;
  player.input = null;
  const lm = (sim && st) ? sim.liveMods(st) : { move: 0, slow: 0 };
  const run = RUN * (1 + ((st ? st.stats.move : 0) + (lm.move || 0)) / 100) * (1 - (lm.slow || 0));
  if (st && (st.downed || st.hero.hp <= 0 || st.dashing)) {
    player.speed *= 0.9;
    player.vx *= 0.85; player.vz *= 0.85;
    if (st.dashing) { player.phase += dt * 20; player.speed = 1; player.lean = 1.0; }
    else { player.lean *= Math.exp(-dt * 8); player.bank *= Math.exp(-dt * 8); }
    return;
  }
  const pActive = !!(p0Pad && p0Pad.active);
  if (pActive) {
    // Clear any leftover mouse click/target state so P1 never stays stuck auto-attacking
    if (mouse) mouse = null;
    if (player.target) player.target = null;
    updatePadAimFor(player, p0Pad, dt);
  }
  // touch or controller attack button: lock onto broad-locked enemy or aim inside comfort circle
  if (sim && pActive && p0Pad.attackHeld && !player.target) {
    const tgt = padAim.enemy && !padAim.enemy.dying ? padAim.enemy : null;
    player.path = null;
    const yaw = tgt ? Math.atan2(tgt.x - player.x, tgt.z - player.z) : Math.atan2(padAim.dirX, padAim.dirZ);
    sim.attack(player, yaw, tgt);
  } else if (sim && attackHeld.on && !player.target) {
    const hasMove = Math.hypot(stick.x, stick.y) > 0.2;
    const e = !hasMove ? nearestEnemy(st.stats.weapon.ranged ? st.stats.reach : 9) : null;
    if (e) player.target = e;
    else { player.path = null; sim.attack(player, hasMove ? Math.atan2(...stickWorld()) : player.yaw); }
  }
  // chase and hit the clicked enemy
  if (sim && player.target) {
    const e = player.target;
    if (e.dying || e.hp <= 0) { player.target = null; player.path = null; }
    else {
      const d = Math.hypot(e.x - player.x, e.z - player.z);
      const S = st.stats;
      const inReach = S.weapon.ranged ? d <= S.reach * 0.92 + e.r && game.world.nav.los(player.x, player.z, e.x, e.z, 0.05) : d <= S.reach + e.r;
      if (inReach) {
        player.path = null;
        const yaw = Math.atan2(e.x - player.x, e.z - player.z);
        player.yaw = turn(player.yaw, yaw, dt);
        if (sim.attack(player, yaw, e) && !(mouse && mouse.mode === 'attack') && !attackHeld.on) player.target = null;
      } else if (!player.path || now - (player.repath || 0) > 200) {
        player.repath = now;
        walkTo(e.x, e.z);
      }
    }
  }
  if (sim && player.loot && !player.path) { sim.pickup(player, player.loot); player.loot = null; }
  if (sim && ((mouse && mouse.mode === 'stand') || held('attack'))) standAttack();
  let mx = 0, mz = 0;
  const { fwd, right } = camBasis(cam.yaw, cam.pitch);
  const f = [fwd[0], fwd[2]], fl = Math.hypot(f[0], f[1]);
  f[0] /= fl; f[1] /= fl;
  const rt = [right[0], right[2]];
  if (held('up')) { mx += f[0]; mz += f[1]; }
  if (held('down')) { mx -= f[0]; mz -= f[1]; }
  if (held('right')) { mx += rt[0]; mz += rt[1]; }
  if (held('left')) { mx -= rt[0]; mz -= rt[1]; }
  if (Math.hypot(stick.x, stick.y) > 0.15) { const w = stickWorld(); mx += w[0]; mz += w[1]; }
  if (pActive && Math.hypot(p0Pad.ls[0], p0Pad.ls[1]) > 0.05) { const w = padStickWorld(p0Pad.ls[0], p0Pad.ls[1]); mx += w[0]; mz += w[1]; }
  if (mx || mz) {
    player.path = null; player.target = null;
    const l = Math.hypot(mx, mz);
    const mag = Math.min(1, l);
    stepHumanLocomotion(player, nav, (mx / l) * run * mag, (mz / l) * run * mag, run, dt, false);
  } else {
    if (mouse && mouse.mode === 'move' && now - (mouse.t || 0) > 120) { mouse.t = now; moveToCursor(false); }
    if (player.path && player.path.length) {
      let wantVx = 0, wantVz = 0;
      while (player.path.length) {
        const [tx, tz] = player.path[0];
        const dx = tx - player.x, dz = tz - player.z, d = Math.hypot(dx, dz);
        if (d < 0.28) { player.path.shift(); continue; }
        const brake = player.path.length === 1 ? Math.min(1, d / 0.85) : 1;
        wantVx = (dx / d) * run * brake;
        wantVz = (dz / d) * run * brake;
        break;
      }
      const m = stepHumanLocomotion(player, nav, wantVx, wantVz, run, dt, false);
      if ((wantVx || wantVz) && m < 1e-4) player.path = null;
      if (player.path && !player.path.length) player.path = null;
    } else {
      stepHumanLocomotion(player, nav, 0, 0, run, dt, false);
    }
  }
}
// Wall-aware 3D GPU Fog-of-War bitmasks (128x128 explored memory + 128x128 live LOS visibility)
const fowBits = new Uint32Array(512);
const fowVisBits = new Uint32Array(512);
let lastFowVisKey = '';
function resetFogOfWar(L) {
  fowBits.fill(0);
  fowVisBits.fill(0);
  lastFowVisKey = '';
  if (renderer && renderer.setFogOfWar && L) {
    renderer.setFogOfWar(fowBits, fowVisBits, Math.min(128, L.W), Math.min(128, L.H), LV.T);
  }
}
function disableFogOfWar() {
  fowBits.fill(0);
  fowVisBits.fill(0);
  lastFowVisKey = '';
  if (renderer && renderer.setFogOfWar) renderer.setFogOfWar(null, null, 0, 0, 0);
}
function stampBit(buf, x, z) {
  if (x < 0 || z < 0 || x >= 128 || z >= 128) return;
  const bit = (z << 7) | x;
  buf[bit >> 5] = (buf[bit >> 5] | (1 << (bit & 31))) >>> 0;
}
function isWorldInLos(wx, wz) {
  const L = game.layout;
  if (!L) return true;
  const tx = Math.floor(wx / LV.T), tz = Math.floor(wz / LV.T);
  if (tx < 0 || tz < 0 || tx >= 128 || tz >= 128 || tx >= L.W || tz >= L.H) return false;
  const bit = (tz << 7) | tx;
  return ((fowVisBits[bit >> 5] >>> (bit & 31)) & 1) !== 0;
}

// Supercover 2D tile line-of-sight against dungeon VOID walls & adjacent-room dividing walls
function hasTileLOS(L, x0, z0, x1, z1) {
  const W = L.W, tile = L.tile, rid = L.rid;
  if (x0 === x1 && z0 === z1) return true;
  const dx = x1 - x0, dz = z1 - z0;
  const steps = Math.max(Math.abs(dx), Math.abs(dz)) * 2;
  let px = x0, pz = z0;
  let pIdx = pz * W + px;
  let pType = tile[pIdx], pRid = rid[pIdx];
  for (let s = 1; s <= steps; s++) {
    const f = s / steps;
    const tx = Math.floor(x0 + 0.5 + dx * f);
    const tz = Math.floor(z0 + 0.5 + dz * f);
    if (tx === px && tz === pz) continue;
    if (tx < 0 || tz < 0 || tx >= W || tz >= L.H) return false;
    const idx = tz * W + tx;
    const tType = tile[idx], tRid = rid[idx];
    // Block diagonal corner squeezing between two walls or separate rooms
    if (tx !== px && tz !== pz) {
      const a = tile[pz * W + tx], b = tile[tz * W + px];
      if (a === 0 && b === 0) return false;
      if (a === 0 && b === 1 && pType === 1 && rid[tz * W + px] !== pRid) return false;
      if (b === 0 && a === 1 && pType === 1 && rid[pz * W + tx] !== pRid) return false;
    }
    if (tType === 0) return false;
    // Direct step between two ROOM tiles with different room IDs crosses a solid dividing wall
    if (pType === 1 && tType === 1 && pRid !== tRid) return false;
    px = tx; pz = tz; pIdx = idx; pType = tType; pRid = tRid;
  }
  return true;
}

// Wall-aware Fog of War reveal around all active players: updates live LOS bitmask (fowVisBits)
// and permanent explored memory (fowBits / game.explored) without peeking through walls!
function revealAround() {
  if (game.mode === 'level' || game.mode === 'arcade') {
    const L = game.layout, T = LV.T;
    if (!L) return;
    let key = '';
    for (let i = 0; i < players.length; i++) {
      key += Math.floor(players[i].x / T) + ',' + Math.floor(players[i].z / T) + ';';
    }
    if (key === lastFowVisKey) return;
    lastFowVisKey = key;

    fowVisBits.fill(0);
    let revealed = null;
    const R = 6, R2 = 34; // ~17.5m max LOS radius (clipped by walls!)
    const markTile = (x, z, markExplored) => {
      stampBit(fowVisBits, x, z);
      const idx = z * L.W + x;
      if (markExplored && !game.explored[idx]) {
        game.explored[idx] = 1;
        stampBit(fowBits, x, z);
        if (!revealed) revealed = [];
        revealed.push(x, z);
      } else if (markExplored) {
        stampBit(fowBits, x, z);
      }
    };

    for (const pl of players) {
      const cx = Math.floor(pl.x / T), cz = Math.floor(pl.z / T);
      if (cx < 0 || cz < 0 || cx >= L.W || cz >= L.H) continue;
      for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
        if (dx * dx + dz * dz > R2) continue;
        const x = cx + dx, z = cz + dz;
        if (x < 0 || z < 0 || x >= L.W || z >= L.H) continue;
        if (L.tile[z * L.W + x] === 0) continue; // open tiles first
        if (!hasTileLOS(L, cx, cz, x, z)) continue;
        markTile(x, z, true);
        // Reveal bordering VOID wall shell around each visible open tile so room walls render solid,
        // without revealing any open floor tile on the other side of the wall!
        for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oz === 0) continue;
          const wx = x + ox, wz = z + oz;
          if (wx >= 0 && wz >= 0 && wx < L.W && wz < L.H && L.tile[wz * L.W + wx] === 0) {
            markTile(wx, wz, true);
          }
        }
      }
    }
    if (renderer && renderer.setFogOfWar) {
      renderer.setFogOfWar(fowBits, fowVisBits, Math.min(128, L.W), Math.min(128, L.H), T);
    }
    if (revealed && mapCacheMeta.valid && mapCacheMeta.mode === 'level' && mapCacheMeta.layoutRef === L) {
      stampLevelMapTiles(L, revealed);
    }
  }
}
function partyFocus() {
  const list = game.sim ? players.filter((p) => !game.sim.stateOf(p).downed) : players;
  const use = list.length ? list : players;
  let cx = 0, cz = 0;
  for (const p of use) { cx += p.x; cz += p.z; }
  cx /= use.length; cz /= use.length;
  let spread = 0;
  for (const p of use) spread = Math.max(spread, Math.hypot(p.x - cx, p.z - cz));
  return { cx, cz, spread };
}
function turn(a, b, dt) {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * (1 - Math.exp(-dt * 14));
}
function updateCamera(dt, now) {
  let yt = viewYaw(cam.view);
  if (game.mode === 'title') {
    cam.orbit += dt * 0.05;
    yt = cam.orbit;
    cam.target[0] = 0; cam.target[1] = 4;
    cam.dist += (95 - cam.dist) * (1 - Math.exp(-dt));
    cam.yaw = yt;
    updateFrameCameraCache(false);
    return;
  }
  let d = yt - cam.yaw;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  cam.yaw += d * (1 - Math.exp(-dt * 8));
  const { cx, cz, spread } = partyFocus();
  const k = 1 - Math.exp(-dt * 6);
  cam.target[0] += (cx - cam.target[0]) * k;
  cam.target[1] += (cz - cam.target[1]) * k;
  if (players.length > 1 && !isSplitActive()) {
    const wantDist = Math.max(cam.baseDist, Math.min(86, cam.baseDist + Math.max(0, spread - 4.5) * 1.95));
    cam.dist += (wantDist - cam.dist) * (1 - Math.exp(-dt * 4));
  } else {
    cam.dist += (cam.baseDist - cam.dist) * (1 - Math.exp(-dt * 6));
  }
  const splitDist = Math.max(18, Math.min(110, cam.baseDist));
  const pk = 1 - Math.exp(-dt * 7.5);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fx = Math.sin(cam.yaw) * cp, fz = Math.cos(cam.yaw) * cp;
  const fy = game.world ? game.world.floorY : 0;
  const cyPos = fy + 1 - sp * splitDist;
  for (let i = 0; i < players.length; i++) {
    const pl = players[i];
    if (!pl._camTarget) pl._camTarget = { x: pl.x, z: pl.z };
    pl._camTarget.x += (pl.x - pl._camTarget.x) * pk;
    pl._camTarget.z += (pl.z - pl._camTarget.z) * pk;
    const cpOut = pl._camPos || (pl._camPos = [0, 0, 0]);
    cpOut[0] = pl._camTarget.x - fx * splitDist;
    cpOut[1] = cyPos;
    cpOut[2] = pl._camTarget.z - fz * splitDist;
  }
  updateFrameCameraCache(isSplitRendering());
  void now;
}

// ------------------------------------------------------------------ minimap (offscreen static cache)
const mapCache = document.createElement('canvas');
const mapCacheG = mapCache.getContext('2d');
const mapCacheMeta = {
  valid: false,
  mode: '',          // 'level' | 'hub'
  layoutRef: null,
  worldRef: null,
  overlay: false,
  theme: '',
  alpha: 0,
  px: 8,
  pad: 4,
  lineW: 1.5,
  halfW: 0,
  strokeStyle: '#48c8e8',
};

function invalidateMapCache() {
  mapCacheMeta.valid = false;
}

function updateMinimapSize() {
  if (opts.mapMode === 'overlay') {
    const cw = minimapEl && minimapEl.clientWidth ? minimapEl.clientWidth : Math.round(window.innerWidth * 0.92);
    const ch = minimapEl && minimapEl.clientHeight ? minimapEl.clientHeight : Math.round(window.innerHeight * 0.92);
    minimapCssW = Math.max(320, Math.round(cw));
    minimapCssH = Math.max(320, Math.round(ch));
  } else {
    minimapCssW = 220;
    minimapCssH = 220;
  }
}

function isTileOpen(L, x, z) {
  return x >= 0 && z >= 0 && x < L.W && z < L.H && L.tile[z * L.W + x] !== VOID && !L.blocked[z * L.W + x];
}

function stampLevelMapTiles(L, coords) {
  const cg = mapCacheG;
  const px = mapCacheMeta.px, pad = mapCacheMeta.pad;
  const overlay = mapCacheMeta.overlay;
  const baseAlpha = mapCacheMeta.alpha;
  cg.save();
  cg.setTransform(1, 0, 0, 1, 0, 0);
  if (overlay) {
    cg.globalAlpha = baseAlpha * 0.45;
    for (let k = 0; k < coords.length; k += 2) {
      const x = coords[k], z = coords[k + 1];
      const i = z * L.W + x;
      if (L.tile[i] === VOID || L.blocked[i]) continue;
      const r = L.rid[i];
      cg.fillStyle = r >= 0 && L.rooms[r].role === 'vault' ? '#b89438' : '#1c4460';
      cg.fillRect(pad + x * px, pad + z * px, px, px);
    }
    cg.globalAlpha = Math.min(1, baseAlpha * 1.45);
    cg.strokeStyle = mapCacheMeta.strokeStyle;
    cg.lineWidth = mapCacheMeta.lineW;
    cg.beginPath();
    for (let k = 0; k < coords.length; k += 2) {
      const x = coords[k], z = coords[k + 1];
      if (!isTileOpen(L, x, z)) continue;
      const cx = pad + x * px, cz = pad + z * px;
      if (!isTileOpen(L, x, z - 1)) { cg.moveTo(cx, cz); cg.lineTo(cx + px, cz); }
      if (!isTileOpen(L, x, z + 1)) { cg.moveTo(cx, cz + px); cg.lineTo(cx + px, cz + px); }
      if (!isTileOpen(L, x - 1, z)) { cg.moveTo(cx, cz); cg.lineTo(cx, cz + px); }
      if (!isTileOpen(L, x + 1, z)) { cg.moveTo(cx + px, cz); cg.lineTo(cx + px, cz + px); }
    }
    cg.stroke();
  } else {
    cg.globalAlpha = 1;
    for (let k = 0; k < coords.length; k += 2) {
      const x = coords[k], z = coords[k + 1];
      const i = z * L.W + x;
      if (L.tile[i] === VOID) continue;
      const r = L.rid[i];
      cg.fillStyle = L.blocked[i] ? '#3a4458' : r >= 0 && L.rooms[r].role === 'vault' ? '#6a5a2a' : r >= 0 ? '#2a3444' : '#1c2430';
      cg.fillRect(pad + x * px, pad + z * px, px, px);
    }
  }
  cg.restore();
}

function ensureLevelMapCache(L, overlay, themeId, th, baseAlpha, sc) {
  const T = LV.T;
  const px = overlay ? Math.max(12, Math.min(28, Math.floor(1536 / Math.max(L.W, L.H)))) : 8;
  const pad = overlay ? 6 : 2;
  const lineW = overlay ? Math.max((1.6 / sc) * (px / T), px * 0.14) : 1;
  if (
    mapCacheMeta.valid &&
    mapCacheMeta.mode === 'level' &&
    mapCacheMeta.layoutRef === L &&
    mapCacheMeta.overlay === overlay &&
    mapCacheMeta.theme === themeId &&
    (!overlay || (mapCacheMeta.alpha === baseAlpha && Math.abs(mapCacheMeta.lineW - lineW) < 0.35))
  ) {
    return;
  }
  const cw = L.W * px + pad * 2;
  const ch = L.H * px + pad * 2;
  if (mapCache.width !== cw || mapCache.height !== ch) {
    mapCache.width = cw;
    mapCache.height = ch;
  } else {
    mapCacheG.setTransform(1, 0, 0, 1, 0, 0);
    mapCacheG.clearRect(0, 0, cw, ch);
  }
  mapCacheMeta.valid = true;
  mapCacheMeta.mode = 'level';
  mapCacheMeta.layoutRef = L;
  mapCacheMeta.worldRef = null;
  mapCacheMeta.overlay = overlay;
  mapCacheMeta.theme = themeId;
  mapCacheMeta.alpha = baseAlpha;
  mapCacheMeta.px = px;
  mapCacheMeta.pad = pad;
  mapCacheMeta.lineW = lineW;
  mapCacheMeta.strokeStyle = th.neon[0] || '#48c8e8';

  const coords = [];
  for (let z = 0; z < L.H; z++) {
    for (let x = 0; x < L.W; x++) {
      if (game.explored[z * L.W + x]) coords.push(x, z);
    }
  }
  if (coords.length) stampLevelMapTiles(L, coords);
}

function buildHubRoyaleMapCache(w, overlay, baseAlpha) {
  const h = w.royale || w.hub;
  if (!h) return;
  const ext = h.extent || HUB.extent;
  const size = overlay ? 1024 : 512;
  const pad = 8;
  const scale = (size - pad * 2) / (2 * ext);
  if (mapCache.width !== size || mapCache.height !== size) {
    mapCache.width = size;
    mapCache.height = size;
  } else {
    mapCacheG.setTransform(1, 0, 0, 1, 0, 0);
    mapCacheG.clearRect(0, 0, size, size);
  }
  const cg = mapCacheG;
  cg.save();
  cg.setTransform(scale, 0, 0, scale, size * 0.5, size * 0.5);
  if (overlay) {
    cg.globalAlpha = baseAlpha * 0.55;
    cg.strokeStyle = '#38a8c8';
    cg.fillStyle = 'rgba(20, 48, 70, 0.25)';
    cg.lineWidth = Math.max(0.25, 1.5 / scale);
    for (const l of h.lots) {
      cg.fillRect(l.x - l.w / 2, l.z - l.d / 2, l.w, l.d);
      cg.strokeRect(l.x - l.w / 2, l.z - l.d / 2, l.w, l.d);
    }
  } else {
    cg.globalAlpha = 1;
    cg.fillStyle = '#2a3444';
    for (const l of h.lots) {
      cg.fillRect(l.x - l.w / 2, l.z - l.d / 2, l.w, l.d);
    }
  }
  cg.restore();
  mapCacheMeta.valid = true;
  mapCacheMeta.mode = 'hub';
  mapCacheMeta.layoutRef = null;
  mapCacheMeta.worldRef = w;
  mapCacheMeta.overlay = overlay;
  mapCacheMeta.theme = '';
  mapCacheMeta.alpha = baseAlpha;
  mapCacheMeta.halfW = (size * 0.5) / scale;
}

function drawMinimap() {
  if (opts.mapMode === 'off' || game.menu || !minimapEl || !minimapG || (game.mode !== 'hub' && game.mode !== 'level' && game.mode !== 'royale' && game.mode !== 'arcade')) return;
  const c = minimapEl, g = minimapG;
  const overlay = opts.mapMode === 'overlay';
  const wantW = overlay ? minimapCssW : 220;
  const wantH = overlay ? minimapCssH : 220;
  if (c.width !== wantW || c.height !== wantH) { c.width = wantW; c.height = wantH; }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, c.width, c.height);
  const Wc = c.width, Hc = c.height, S = Math.min(Wc, Hc);
  const baseAlpha = overlay ? (opts.mapAlpha || 0.42) : 1;
  const iconAlpha = overlay ? Math.min(1, baseAlpha + 0.36) : 1;

  // Align minimap 1:1 with live camera orientation:
  // camera screen-right = (-cos(yaw), sin(yaw)), camera screen-up = (sin(yaw), cos(yaw))
  const cs = Math.cos(cam.yaw), sn = Math.sin(cam.yaw);
  const applyCamMapTransform = (midX, midZ, sc) => {
    // maps world (wx, wz) -> canvas (cx, cy) centered at (Wc/2, Hc/2)
    const a = -cs * sc, b = -sn * sc, cc = sn * sc, d = -cs * sc;
    const e = Wc * 0.5 - (a * midX + cc * midZ);
    const f = Hc * 0.5 - (b * midX + d * midZ);
    g.setTransform(a, b, cc, d, e, f);
  };

  if (game.mode === 'level' || game.mode === 'arcade') {
    const L = game.layout, T = LV.T;
    const splitOverlay = overlay && isSplitRendering();
    const sc = splitOverlay
      ? (S * 0.88) / (Math.hypot(L.W, L.H) * T)
      : overlay
        ? S / (Math.min(Math.max(L.W, L.H) * 1.15, 38) * T)
        : (S * 0.92) / (Math.hypot(L.W, L.H) * T);
    const pf = partyFocus();
    const midX = (overlay && !splitOverlay) ? pf.cx : L.W * T * 0.5;
    const midZ = (overlay && !splitOverlay) ? pf.cz : L.H * T * 0.5;
    const themeId = game.level.theme;
    const th = THEME_BY_ID[themeId].look;

    ensureLevelMapCache(L, overlay, themeId, th, baseAlpha, sc);
    applyCamMapTransform(midX, midZ, sc);

    // Blit cached static/explored tiles & wireframe walls in a single drawImage call
    const invPx = T / mapCacheMeta.px;
    const x0 = -mapCacheMeta.pad * invPx;
    g.drawImage(mapCache, x0, x0, mapCache.width * invPx, mapCache.height * invPx);

    g.save();
    g.globalAlpha = iconAlpha;
    if (opts.showPath) {
      g.fillStyle = th.accent;
      const ps = (overlay ? 3.2 : 2.2) / sc;
      L.path.forEach(([x, z], i) => {
        if (i % 2 === 0 && game.explored[z * L.W + x]) g.fillRect((x + 0.5) * T - ps / 2, (z + 0.5) * T - ps / 2, ps, ps);
      });
    }
    const mark = (m, col) => {
      if (game.explored[m.tile[1] * L.W + m.tile[0]]) {
        g.fillStyle = col; g.beginPath(); g.arc((m.tile[0] + 0.5) * T, (m.tile[1] + 0.5) * T, (overlay ? 6 : 4) / sc, 0, 7); g.fill();
      }
    };
    mark(L.entrance, th.neon[0]);
    mark(L.exit, bossAlive() ? '#ff2a6d' : '#ffffff');
    if (game.sim) {
      for (const e of game.sim.enemies) {
        if (e.dying || (e.state === 'idle' && !e.A.spawner)) continue;
        g.fillStyle = e.A.spawner ? '#ff52f0' : e.boss ? '#ff2a6d' : e.elite ? '#ffd02a' : '#ff6070';
        const sz = ((e.boss || e.A.spawner ? 5 : 3) * (overlay ? 1.5 : 1)) / sc;
        g.fillRect(e.x - sz / 2, e.z - sz / 2, sz, sz);
      }
      for (const l of game.sim.loot) if (l.kind === 'item' || l.kind === 'food' || l.kind === 'overdrive' || l.kind === 'bomb') {
        g.fillStyle = l.kind === 'item' ? RARITY[l.item.rarity].color : l.kind === 'food' ? '#39ff8a' : l.kind === 'overdrive' ? '#05d9e8' : '#ff2a6d';
        const sz = (overlay ? 4.5 : 2.8) / sc;
        g.fillRect(l.x - sz / 2, l.z - sz / 2, sz, sz);
      }
    }
    for (const pl of players) dot(g, pl.x, pl.z, (overlay ? 1.55 : 1) / sc, pl.yaw, players.length > 1 ? pl.color : '#ff2a6d');
    g.restore();
  } else {
    const h = game.world.royale || game.world.hub;
    const ext = h.extent || HUB.extent;
    const sc = overlay
      ? S / (ext * 1.45)
      : (S * 0.92) / (2 * ext * 1.414);
    const pf = partyFocus();
    const splitOverlay = overlay && isSplitRendering();
    const midX = (overlay && !splitOverlay) ? pf.cx : 0;
    const midZ = (overlay && !splitOverlay) ? pf.cz : 0;
    if (
      !mapCacheMeta.valid ||
      mapCacheMeta.mode !== 'hub' ||
      mapCacheMeta.worldRef !== game.world ||
      mapCacheMeta.overlay !== overlay ||
      (overlay && mapCacheMeta.alpha !== baseAlpha)
    ) {
      buildHubRoyaleMapCache(game.world, overlay, baseAlpha);
    }
    if (!overlay) {
      g.fillStyle = '#141a24'; g.fillRect(0, 0, S, S);
    }
    applyCamMapTransform(midX, midZ, sc);
    g.save();
    // Blit cached Hub/Royale lot polygons in a single drawImage call
    g.drawImage(mapCache, -mapCacheMeta.halfW, -mapCacheMeta.halfW, mapCacheMeta.halfW * 2, mapCacheMeta.halfW * 2);
    if (overlay) {
      g.globalAlpha = iconAlpha;
      if (game.world.royale) {
        const B = h.arenaR;
        g.strokeStyle = '#ff2a6d'; g.lineWidth = 2.5 / sc;
        g.strokeRect(-B, -B, B * 2, B * 2);
        g.fillStyle = '#ffd02a'; g.beginPath(); g.arc(h.kiosk[0], h.kiosk[1], 3.2 / sc, 0, 7); g.fill();
      } else {
        g.strokeStyle = '#05d9e8'; g.lineWidth = 2.5 / sc;
        g.beginPath(); g.arc(0, 0, 6.4, 0, 7); g.stroke();
      }
    } else {
      if (game.world.royale) {
        const B = h.arenaR;
        g.strokeStyle = '#ff2a6d'; g.lineWidth = 2 / sc;
        g.strokeRect(-B, -B, B * 2, B * 2);
        g.fillStyle = '#ffd02a'; g.beginPath(); g.arc(h.kiosk[0], h.kiosk[1], 4 / sc, 0, 7); g.fill();
      } else {
        g.fillStyle = '#05d9e8'; g.beginPath(); g.arc(0, 0, 6.4, 0, 7); g.fill();
      }
    }
    if (game.world.royale && game.sim) {
      g.globalAlpha = iconAlpha;
      for (const e of game.sim.enemies) {
        if (e.dying) continue;
        g.fillStyle = e.boss ? '#ff2a6d' : e.elite ? '#ffd02a' : '#ff5568';
        const sz = ((e.boss ? 5.5 : 3.2) * (overlay ? 1.5 : 1)) / sc;
        g.fillRect(e.x - sz / 2, e.z - sz / 2, sz, sz);
      }
      for (const l of game.sim.loot) if (l.kind === 'item') {
        g.fillStyle = RARITY[l.item.rarity].color;
        const sz = (overlay ? 4.5 : 2.8) / sc;
        g.fillRect(l.x - sz / 2, l.z - sz / 2, sz, sz);
      }
    }
    for (const pl of players) dot(g, pl.x, pl.z, (overlay ? 1.55 : 1) / sc, pl.yaw, players.length > 1 ? pl.color : '#ff2a6d');
    g.restore();
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
}
function dot(g, x, y, sc = 1, yaw = player.yaw, col = '#ff2a6d') {
  g.fillStyle = col; g.beginPath(); g.arc(x, y, 3.5 * sc, 0, 7); g.fill();
  g.strokeStyle = '#fff'; g.lineWidth = 1.5 * sc;
  g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(yaw) * 9 * sc, y + Math.cos(yaw) * 9 * sc); g.stroke();
}

// ------------------------------------------------------------------ frame
// what each player wears, for the shader: position/pose + 8-slot gear looks/rarities/swing/class (24 floats = 6 vec4f)
const CLASS_LOOK = { ronin: 0, netrunner: 1, gunslinger: 2, netsec: 3 };
const coopPlayerBuf = new Float32Array(3 * 24);
function writeGearData(arr, o, h, swing) {
  if (!h || !h.eq) {
    for (let i = 0; i < 8; i++) arr[o + i] = 0;
    for (let i = 8; i < 16; i++) arr[o + i] = -1;
    return;
  }
  const e = h.eq;
  arr[o] = e.head ? e.head.look || 1 : 0;
  arr[o + 1] = e.body ? e.body.look || 1 : 0;
  arr[o + 2] = e.arms ? e.arms.look || 1 : 0;
  arr[o + 3] = e.legs ? e.legs.look || 1 : 0;
  arr[o + 4] = e.weapon ? e.weapon.look || 1 : 0;
  arr[o + 5] = e.offhand ? e.offhand.look || 1 : 0;
  arr[o + 6] = swing || 0;
  arr[o + 7] = CLASS_LOOK[h.cls] || 0;
  arr[o + 8] = e.head ? e.head.rarity : -1;
  arr[o + 9] = e.body ? e.body.rarity : -1;
  arr[o + 10] = e.arms ? e.arms.rarity : -1;
  arr[o + 11] = e.legs ? e.legs.rarity : -1;
  arr[o + 12] = e.weapon ? e.weapon.rarity : -1;
  arr[o + 13] = e.offhand ? e.offhand.rarity : -1;
  arr[o + 14] = e.neural ? e.neural.rarity : -1;
  arr[o + 15] = e.chassis ? e.chassis.rarity : -1;
}
function playerFootY(pl, fy, isLevel, downed) {
  let py = fy;
  if (isLevel) {
    const en = game.layout.entrance.tile;
    if (Math.hypot(pl.x - (en[0] + 0.5) * LV.T, pl.z - (en[1] + 0.5) * LV.T) < 2.3) py += 0.22;
  }
  if (downed) py -= 0.48;
  return py;
}
// Differentiated non-linear attack / cast / LAN / spin / throw curves evaluated on CPU (zero GPU shader bloat!).
// Bold, high-contrast isometric keyframes across 9 distinct styles (modes 0..7 packed exact in 24-bit f32):
//   mode 0 = one-hand slash / overhand throw, 1 = two-hand overhead cleave, 2 = firearm aim+recoil,
//   3 = one-hand cyber-cast (wrist-deck brace + palm thrust), 4 = 360-deg whirlwind spin,
//   5 = radial AoE ground-slam / shockwave spread, 6 = skyward two-hand LAN broadcast beacon, 7 = dash crouch!
const _atkPose = { ang: 0, pitch: 0, wgt: 0, twist: 0, lean: 0, dip: 0, mode: 0 };
function setAtkPose(ang, pitch, wgt, twist, lean, dip, mode) {
  _atkPose.ang = ang; _atkPose.pitch = pitch; _atkPose.wgt = wgt;
  _atkPose.twist = twist; _atkPose.lean = lean; _atkPose.dip = dip; _atkPose.mode = mode;
  return _atkPose;
}
function smoothStep01(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / Math.max(1e-4, b - a)));
  return t * t * (3 - 2 * t);
}
function evalAttackPose(st, wl) {
  const active = st && st.swing > 0.001;
  if (!active) {
    if (wl >= 6 && wl <= 8) return setAtkPose(-0.04, -0.18, 0.48, 0.16, 0, 0, 2);
    return setAtkPose(0, -0.2, 0, 0, 0, 0, 0);
  }
  const u = Math.max(0, Math.min(1, 1 - st.swing));
  const kind = st.swingKind | 0;
  if (kind === 8) {
    const gather = smoothStep01(0, 0.18, u) * (1 - smoothStep01(0.18, 0.34, u));
    const tRaise = Math.max(0, Math.min(1, (u - 0.14) / 0.28));
    const raise = 1 - Math.pow(1 - tRaise, 3);
    const pulse = Math.sin(Math.max(0, u - 0.38) * 18) * 0.08 * (1 - smoothStep01(0.72, 1.0, u));
    const rec = 1 - smoothStep01(0.74, 1.0, u);
    return setAtkPose(
      (0.25 + 0.75 * raise + pulse) * rec,
      (-0.25 * gather + (1.28 + pulse) * raise) * rec,
      smoothStep01(0, 0.08, u) * rec,
      0,
      (0.12 * gather - 0.28 * raise) * rec,
      (0.10 * gather - 0.05 * raise) * rec,
      6
    );
  }
  if (kind === 7) {
    const coil = Math.pow(Math.min(1, u / 0.28), 1.7);
    const tBurst = Math.max(0, Math.min(1, (u - 0.28) / 0.20));
    const burst = 1 - Math.pow(1 - tBurst, 4);
    const rec = 1 - smoothStep01(0.72, 1.0, u);
    return setAtkPose(
      (-0.95 * coil * (1 - burst) + 1.65 * burst) * rec,
      (0.35 * coil * (1 - burst) - 0.45 * burst) * rec,
      smoothStep01(0, 0.08, u) * rec,
      0,
      (0.34 * coil * (1 - burst) - 0.14 * burst) * rec,
      (0.22 * coil * (1 - burst) + 0.06 * burst) * rec,
      5
    );
  }
  if (kind === 6) {
    const wUp = Math.pow(Math.min(1, u / 0.26), 1.6);
    const tThrow = Math.max(0, Math.min(1, (u - 0.26) / 0.20));
    const whip = 1 - Math.pow(1 - tThrow, 4);
    const rec = 1 - smoothStep01(0.68, 1.0, u);
    return setAtkPose(
      (0.85 * wUp * (1 - whip) - 0.35 * whip),
      (1.28 * wUp * (1 - whip) - 0.58 * whip),
      smoothStep01(0, 0.08, u) * rec,
      (0.68 * wUp - 0.88 * whip) * rec,
      (-0.26 * wUp + 0.58 * whip) * rec,
      (0.04 * wUp + 0.10 * whip) * rec,
      0
    );
  }
  if (kind === 5) {
    const tSpin = Math.max(0, Math.min(1, (u - 0.12) / 0.66));
    const spinProg = 1 - Math.pow(1 - tSpin, 2.4);
    const rec = 1 - smoothStep01(0.76, 1.0, u);
    const spinAng = -1.9 + spinProg * 3.8;
    return setAtkPose(
      spinAng,
      -0.08 + 0.18 * Math.sin(spinProg * Math.PI),
      smoothStep01(0, 0.08, u) * rec,
      Math.sin(spinProg * Math.PI * 2) * 0.95 * rec,
      0.32 * rec,
      0.16 * rec,
      4
    );
  }
  if (kind === 4 || (wl >= 6 && wl <= 8 && kind !== 3)) {
    const kick = Math.exp(-u * 9.5) * smoothStep01(0, 0.06, u);
    const rec = smoothStep01(1.0, 0.58, u);
    return setAtkPose(
      -0.05,
      0.04 + kick * 0.54,
      Math.max(0.60, rec),
      0.28 * rec + kick * 0.14,
      -kick * 0.28,
      kick * 0.05,
      2
    );
  }
  if (kind === 3) {
    const wUp = smoothStep01(0, 0.20, u);
    const tS = Math.max(0, Math.min(1, (u - 0.20) / 0.24));
    const snap = 1 - Math.pow(1 - tS, 3);
    const rec = 1 - smoothStep01(0.68, 1.0, u);
    const thrust = (-0.45 * wUp + (1.20 + 0.45 * wUp) * snap) * rec;
    return setAtkPose(
      (-0.28 * wUp + 0.14 * snap) * rec,
      (0.10 + thrust * 0.42),
      smoothStep01(0, 0.08, u) * rec,
      (0.42 * wUp - 0.58 * snap) * rec,
      (-0.18 * wUp + 0.44 * snap) * rec,
      (0.06 * wUp - 0.02 * snap) * rec,
      3
    );
  }
  if (kind === 2) {
    const wUp = Math.pow(Math.min(1, u / 0.30), 1.6);
    const tS = Math.max(0, Math.min(1, (u - 0.30) / 0.24));
    const slam = 1 - Math.pow(1 - tS, 4);
    const rec = 1 - smoothStep01(0.70, 1.0, u);
    return setAtkPose(
      0.36 * wUp * (1 - slam) - 0.28 * slam,
      u <= 0.30 ? (0.14 + 1.24 * wUp) : (1.38 - 2.42 * slam),
      smoothStep01(0, 0.09, u) * rec,
      (0.36 * wUp - 0.72 * slam) * rec,
      (-0.30 * wUp + 0.84 * slam) * rec,
      (-0.06 * wUp + 0.24 * slam) * rec,
      1
    );
  }
  if (kind === 1) {
    const wUp = Math.pow(Math.min(1, u / 0.20), 1.8);
    const tS = Math.max(0, Math.min(1, (u - 0.20) / 0.26));
    const snap = 1 - Math.pow(1 - tS, 4);
    const over = Math.sin(Math.max(0, Math.min(1, (u - 0.46) / 0.54)) * Math.PI) * 0.16;
    const rec = 1 - smoothStep01(0.68, 1.0, u);
    return setAtkPose(
      (-1.48 * wUp) * (1 - snap) + (1.72 + over) * snap,
      -0.44 + 0.84 * snap,
      smoothStep01(0, 0.08, u) * rec,
      (-0.54 * wUp + 1.00 * snap) * rec,
      (-0.14 * wUp + 0.46 * snap) * rec,
      (0.08 * wUp + 0.06 * Math.sin(tS * Math.PI)) * rec,
      0
    );
  }
  const wUp = Math.pow(Math.min(1, u / 0.20), 1.8);
  const tS = Math.max(0, Math.min(1, (u - 0.20) / 0.26));
  const snap = 1 - Math.pow(1 - tS, 4);
  const over = Math.sin(Math.max(0, Math.min(1, (u - 0.46) / 0.54)) * Math.PI) * 0.18;
  const rec = 1 - smoothStep01(0.68, 1.0, u);
  return setAtkPose(
    (1.56 * wUp) * (1 - snap) + (-1.78 - over) * snap,
    0.36 - 0.72 * snap,
    smoothStep01(0, 0.08, u) * rec,
    (0.58 * wUp - 1.00 * snap) * rec,
    (-0.16 * wUp + 0.52 * snap) * rec,
    (0.08 * wUp + 0.06 * Math.sin(tS * Math.PI)) * rec,
    0
  );
}
function pack3Bytes(a, b, c) {
  const A = Math.max(0, Math.min(255, Math.round((Math.max(-1, Math.min(1, a || 0)) * 0.5 + 0.5) * 255)));
  const B = Math.max(0, Math.min(255, Math.round((Math.max(-1, Math.min(1, b || 0)) * 0.5 + 0.5) * 255)));
  const C = Math.max(0, Math.min(255, Math.round((Math.max(-1, Math.min(1, c || 0)) * 0.5 + 0.5) * 255)));
  return A + B * 256 + C * 65536;
}
function packSwingPose(atk, dash) {
  // Packs ang[-2..2](8b), pitch[-1.4..1.4](8b), wgt[0..1](4b), mode[0..7](4b) -> 24 bits exact in IEEE-754 f32!
  const isDashPose = dash > 0.15 && atk.wgt < 0.1;
  const A = isDashPose ? 128 : Math.max(0, Math.min(255, Math.round((Math.max(-2, Math.min(2, atk.ang)) / 4 + 0.5) * 255)));
  const P = isDashPose ? 128 : Math.max(0, Math.min(255, Math.round((Math.max(-1.4, Math.min(1.4, atk.pitch)) / 2.8 + 0.5) * 255)));
  const wVal = isDashPose ? dash : atk.wgt;
  const W = Math.max(0, Math.min(15, Math.round(Math.max(0, Math.min(1, wVal)) * 15)));
  const M = isDashPose ? 7 : (atk.mode & 15);
  return A + P * 256 + W * 65536 + M * 1048576;
}
function writePlayerSlot(arr, o, pl, h, sim, fy, isLevel) {
  const st = sim ? sim.stateOf(pl) : null;
  const downed = !!(st && st.downed);
  const py = playerFootY(pl, fy, isLevel, downed);
  const wl = (h && h.eq && h.eq.weapon) ? (h.eq.weapon.look || 1) : 0;
  const dashAmt = st ? (st.dashProg || 0) : 0;
  const atk = downed ? setAtkPose(0, 0, 0, 0, 0, 0, 0) : evalAttackPose(st, wl);
  const fwdLean = Math.max(-1, Math.min(1, (pl.lean || 0) * 0.65 + dashAmt * 0.85 + atk.lean));
  const sideBank = Math.max(-1, Math.min(1, (pl.bank || 0) * 0.82));
  const twist = Math.max(-1, Math.min(1, atk.twist));
  arr[o] = pl.x; arr[o + 1] = py - (downed ? 0 : (atk.dip + dashAmt * 0.24)); arr[o + 2] = pl.z; arr[o + 3] = pl.visible ? 1 : 0;
  arr[o + 4] = pl.yaw; arr[o + 5] = pl.phase; arr[o + 6] = downed ? 0 : pl.speed;
  arr[o + 7] = downed ? pack3Bytes(0, 0, 0) : pack3Bytes(fwdLean, sideBank, twist);
  writeGearData(arr, o + 8, h, downed ? 0 : packSwingPose(atk, dashAmt));
}
let dynResScale = opts.resScale || 0.75;
let curCanvasDpr = 1;
let ewmaDt = 1 / 60;
let lastDynAdj = 0;
function resize() {
  // Smart DPR cap: 1.5x at lower render scales and 2x above, while 2D fxCanvas caps at 1.5x
  const rawDpr = window.devicePixelRatio || 1;
  const effScale = opts.autoRes === true ? Math.min(opts.resScale, dynResScale) : opts.resScale;
  const dpr = effScale <= 0.72 ? Math.min(1.5, rawDpr) : Math.min(2, rawDpr);
  const fxDpr = Math.min(1.5, rawDpr);
  curCanvasDpr = dpr;
  canvasCssW = canvas.clientWidth || window.innerWidth || 1;
  canvasCssH = canvas.clientHeight || window.innerHeight || 1;
  canvas.width = Math.max(64, Math.floor(canvasCssW * dpr));
  canvas.height = Math.max(64, Math.floor(canvasCssH * dpr));
  if (renderer) { renderer.setRenderScale(effScale / dpr); renderer.setQuality(opts.lighting); }
  fxCanvas.width = Math.floor((fxCanvas.clientWidth || canvasCssW) * fxDpr);
  fxCanvas.height = Math.floor((fxCanvas.clientHeight || canvasCssH) * fxDpr);
  fxCanvas._dpr = fxDpr;
  fxWasEmpty = true;
  updateCanvasRect();
  updateFrameCameraCache(isSplitRendering());
  updateMinimapSize();
  layoutPersonalMenuPanes();
}
window.addEventListener('resize', resize);
const U = new Float32Array(UNIFORM_VEC4S * 4);
const _hudSkillKeys = [];
const _onOpenCharCb = (idx) => {
  if (!game.menu) {
    if (isSplitRendering()) openPersonalMenu(idx, 'inventory');
    else openInventory(game.charTab || 'gear', idx);
  }
};
const _hudExtra = { players, skillKeys: _hudSkillKeys, onOpenChar: _onOpenCharCb, isSplit: false };
let last = performance.now(), fpsAcc = 0, fpsN = 0;
const t0 = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  fpsAcc += dt; fpsN++;
  if (opts.autoRes === true && renderer && isGameplayMode() && !game.menu && !busy) {
    ewmaDt = ewmaDt * 0.86 + dt * 0.14;
    if (now - lastDynAdj > 500) {
      const targetMax = opts.resScale || 0.75;
      if (ewmaDt > 0.0190 && dynResScale > 0.42) {
        dynResScale = Math.max(0.42, +(dynResScale - 0.05).toFixed(2));
        renderer.setRenderScale(dynResScale / curCanvasDpr);
        lastDynAdj = now;
      } else if (ewmaDt < 0.0172 && dynResScale < targetMax && now - lastDynAdj > 2000) {
        dynResScale = Math.min(targetMax, +(dynResScale + 0.03).toFixed(2));
        renderer.setRenderScale(dynResScale / curCanvasDpr);
        lastDynAdj = now;
      }
    }
  }
  if (fpsAcc > 0.5) {
    if (fpsEl) {
      const fpsStr = `${(fpsN / fpsAcc).toFixed(0)} fps`;
      fpsEl.textContent = (opts.autoRes === true && dynResScale < (opts.resScale || 0.75) - 0.01)
        ? `${fpsStr} · ${dynResScale.toFixed(2)}×` : fpsStr;
    }
    fpsAcc = 0; fpsN = 0;
  }
  // Always poll controllers even while WebGPU/world is booting so menus are immediately interactive!
  padStates = gamepad.pollAll(dt, (si) => isPadInMenu(si), (si) => padStylePrefForSlot(si));
  padState = padStateForPlayer(0) || IDLE_PAD_STATE;
  if (game.menu === 'keys-menu' && ctrlTab === 'pad' && now - lastPadDiagAt >= 100) {
    lastPadDiagAt = now;
    renderPadDiag();
  }
  if (!renderer || !game.world) { requestAnimationFrame(frame); return; }
  const playing = isGameplayMode() && !game.menu && !busy;
  const splitNow = isSplitRendering();
  setBodySplitState(splitNow);
  syncPadLockHint();
  const sim = game.sim;
  if (sim) sim.splitScreen = splitNow;
  if (playing && !game.menu) {
    const prevShake = sim ? sim.shake : 0;
    const prevHurts = sim ? players.map((p) => sim.stateOf(p).hurtFlash || 0) : [];
    for (let i = 0; i < players.length; i++) {
      const hasPm = !!personalMenus[i];
      players[i].menuOpen = hasPm;
      players[i].input = hasPm ? { mx: 0, mz: 0, attack: false, menuOpen: true } : null;
    }
    updateParty(dt, now);
    if (sim) {
      sim.update(dt, players);
      if (now - lastMusicCheck > 450 && game.mode === 'level' && (opts.musicMode || 'dynamic') === 'dynamic') {
        lastMusicCheck = now;
        syncRunMusic();
      }
      const shook = sim.shake > prevShake + 0.15;
      for (let i = 0; i < players.length; i++) {
        const st = sim.stateOf(players[i]);
        // Live-menu under-attack border pulse & vendor knockback auto-close
        const pm = personalMenus[i];
        if (pm) {
          const pane = splitPaneEls[i];
          const underAtk = (st.hurtFlash || 0) > 0.25;
          if (pane && underAtk !== prevPaneUnderAtk[i]) {
            prevPaneUnderAtk[i] = underAtk;
            pane.classList.toggle('under-attack', underAtk);
          }
          if (pm.kind === 'vendor' && pm._vendorRef) {
            const vd = Math.hypot(players[i].x - pm._vendorRef.x, players[i].z - pm._vendorRef.z);
            if (vd > pm._vendorRef.r + 2.5) {
              closePersonalMenu(i);
              toast(`P${i + 1} moved too far from vendor`, '#ffd02a');
            }
          }
        }
        const slot = padSlotForPlayer(i);
        const ps = slot >= 0 ? padStates[slot] : null;
        if (!ps || !ps.active) continue;
        const hurt = (st.hurtFlash || 0) > (prevHurts[i] || 0) + 0.2;
        if (shook || hurt) {
          gamepad.rumble(Math.min(1, Math.max(sim.shake * 0.6, hurt ? 0.85 : 0)), 0.45, 130, slot);
        }
      }
    }
    if (now - (persist.t || 0) > 15000) { persist.t = now; persist(); }
  }
  updateCamera(dt, now);
  drawMinimap();
  let nActors = 0;
  const needActorUpload = playing || actorsDirty;
  const isDungeonNow = !!(game.world && game.world.kind === 'level');
  const fowLosFn = isDungeonNow ? isWorldInLos : null;
  _hudExtra.isDungeon = isDungeonNow;
  if (sim && isGameplayMode()) {
    if (needActorUpload) {
      nActors = sim.pack(players, isDungeonNow, fowLosFn);
      lastPackedActors = nActors;
      renderer.setActors(sim.buf, nActors, sim.lightBuf, sim.nLights);
    } else {
      nActors = lastPackedActors;
    }
    pickHover();
    const p0Pad = padStateForPlayer(0);
    const usePad = !!(p0Pad && p0Pad.active && !game.menu && !personalMenus[0]);
    const anyLabelsHeld = held('labels') || padStates.some((ps) => ps && ps.labelsHeld);
    const partyUi = players.length > 1 ? players.map((p) => {
      const st = sim.stateOf(p);
      const ps = padStateForPlayer(p.idx);
      return {
        idx: p.idx, x: p.x, z: p.z, visible: p.visible, color: p.color,
        downed: st.downed, reviveProg: st.reviveProg,
        padActive: !!(ps && ps.active && !personalMenus[p.idx]), padAim: p.padAim,
        cursor: cursorForPlayer(p.idx),
      };
    }) : null;
    if (splitNow) {
      const W = canvasCssW, H = canvasCssH;
      const splitCount = players.length === 2 ? 2 : 4;
      const dpr = fxCanvas._dpr || 1;
      fxg.setTransform(1, 0, 0, 1, 0, 0);
      fxg.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
      fxg.setTransform(dpr, 0, 0, dpr, 0, 0);
      fxWasEmpty = false;
      const padAims = players.map((p) => {
        const ps = padStateForPlayer(p.idx);
        return {
          idx: p.idx,
          active: !!(ps && ps.active && !personalMenus[p.idx]),
          aim: p.padAim,
          cursor: cursorForPlayer(p.idx),
          downed: sim.stateOf(p).downed,
        };
      });
      let p0Labels = [];
      for (let vi = 0; vi < players.length; vi++) {
        const pl = players[vi];
        const vp = getViewportRect(vi, players.length, W, H);
        const pPad = padStateForPlayer(vi);
        const pUsePad = !!(pPad && pPad.active && !game.menu && !personalMenus[vi]);
        const pCur = cursorForPlayer(vi);
        const pFloorPt = pUsePad
          ? [pl.padAim.x, pl.padAim.z]
          : (vi === 0 && !game.menu && !personalMenus[0] && hover.x >= 0 ? cursorFloor(hover.x, hover.y) : null);
        const pHover = pUsePad
          ? { x: pl.padAim.sx, y: pl.padAim.sy }
          : (vi === 0 && !personalMenus[0] ? hover : { x: -1, y: -1 });
        const pEnemy = pUsePad ? pl.padAim.enemy : (vi === 0 && !personalMenus[0] ? (hover.enemy || player.target) : null);
        const pIt = playing && !personalMenus[vi] ? nearestInteract(pl) : null;
        pl._state = sim.stateOf(pl);
        const pLabels = drawOverlay(
          fxg,
          game.menu ? null : sim,
          _projectForVp[vi],
          (vi === 0 && !pUsePad && !personalMenus[0]) ? hover.loot : null,
          pEnemy,
          anyLabelsHeld,
          {
            textScale: (opts.textScale || 1) * (splitCount === 4 ? 0.88 : 0.94),
            cursorStyle: pCur.style || 'reticle',
            cursorViz: pCur.viz || 'lock',
            cursorColor: pCur.color || pl.color || '#05d9e8',
            cursorSize: pCur.size || 32,
            hover: pHover,
            floorPt: pFloorPt,
            playerPt: [pl.x, pl.z],
            clicking: vi === 0 ? (!!(mouse && mouse.down) || (pUsePad && pPad.attackHeld)) : !!(pUsePad && pPad.attackHeld),
            padActive: pUsePad,
            padRadius: PAD_AIM_MAX,
            padAiming: !!(pl.padAim && pl.padAim.aiming),
            party: partyUi,
            players,
            isDungeon: isDungeonNow,
            isVisibleFn: fowLosFn,
            padAims,
            viewport: {
              x: vp.x, y: vp.y, w: vp.w, h: vp.h,
              pIdx: vi,
              splitCount,
              accent: pl.color || PLAYER_COLORS[vi] || '#05d9e8',
              name: (pl.hero && pl.hero.name) || pl.id,
              menuOpen: !!personalMenus[vi],
              noClear: true,
              interactLabel: pIt ? pIt.label : null,
            },
          }
        );
        if (vi === 0) p0Labels = pLabels || [];
      }
      labels = p0Labels;
      if (typeof drawSplitChrome === 'function') {
        fxg.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawSplitChrome(fxg, W, H, splitCount, players, personalMenus);
      }
    } else if (!game.menu) {
      const floorPt = usePad ? [padAim.x, padAim.z] : (hover.x >= 0 ? cursorFloor(hover.x, hover.y) : null);
      const uiHover = usePad ? { x: padAim.sx, y: padAim.sy } : hover;
      const uiEnemy = usePad ? padAim.enemy : (hover.enemy || player.target);
      const p0Cur = cursorForPlayer(0);
      labels = drawOverlay(fxg, sim, project, usePad ? null : hover.loot, uiEnemy, anyLabelsHeld, {
        textScale: opts.textScale || 1,
        cursorStyle: p0Cur.style || 'reticle',
        cursorViz: p0Cur.viz || 'lock',
        cursorColor: p0Cur.color || '#05d9e8',
        cursorSize: p0Cur.size || 32,
        hover: uiHover,
        floorPt,
        playerPt: [player.x, player.z],
        clicking: !!(mouse && mouse.down) || (usePad && p0Pad.attackHeld),
        padActive: usePad,
        padRadius: PAD_AIM_MAX,
        padAiming: padAim.aiming,
        party: partyUi,
        players,
        isDungeon: isDungeonNow,
        isVisibleFn: fowLosFn,
      });
      fxWasEmpty = false;
    } else {
      if (!fxWasEmpty) {
        fxg.setTransform(1, 0, 0, 1, 0, 0);
        fxg.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
        fxWasEmpty = true;
      }
      labels = [];
    }
    _hudSkillKeys.length = players.length;
    for (let i = 0; i < players.length; i++) _hudSkillKeys[i] = padLabelsForPlayer(players[i].idx);
    _hudExtra.players = players;
    _hudExtra.isSplit = splitNow;
    updateHud(sim, game.hero, _hudExtra);
    // Keep split-screen HUD clean without colliding with per-quadrant chrome or split dividers
    if (splitNow !== prevLocHintHidden) {
      prevLocHintHidden = splitNow;
      if (locEl) locEl.classList.toggle('hidden', splitNow);
      if (hintEl) hintEl.classList.toggle('hidden', splitNow);
    }
    if (royaleHudEl) {
      if (game.mode === 'arcade' && sim.arcade) {
        const ar = sim.arcade;
        if (ar.score > arcadeBest) saveArcadeBest(ar.score);
        const mult = 1 + Math.min(7, Math.floor(ar.combo / 4));
        const cTag = ar.combo >= 2 ? `<span class="rb">×${mult} (${ar.combo})</span>` : '<span>×1</span>';
        const rhHtml = `<span class="rw">FLOOR ${ar.floor}</span><span>SCORE <b>${ar.score.toLocaleString()}</b></span>${cTag}<span>PODS <b>${ar.spawnersLeft}</b></span><span>BEST <b>${Math.max(arcadeBest, ar.score).toLocaleString()}</b></span>`;
        if (rhHtml !== prevRoyaleHtml) { prevRoyaleHtml = rhHtml; royaleHudEl.innerHTML = rhHtml; }
        if (prevRoyaleHidden) { prevRoyaleHidden = false; royaleHudEl.classList.remove('hidden'); }
      } else if (game.mode === 'royale' && sim.royale) {
        const ry = sim.royale;
        let aliveEnemies = 0;
        for (let i = 0; i < sim.enemies.length; i++) if (!sim.enemies[i].dying) aliveEnemies++;
        const left = ry.pending.length + aliveEnemies;
        const tag = ry.state === 'intermission'
          ? `NEXT WAVE ${ry.wave + 1} IN <b>${Math.max(0, ry.timer).toFixed(1)}s</b>`
          : `LEFT <b>${left}</b>`;
        const bTag = ry.bossWave && ry.state === 'active' ? ' <span class="rb">· BOSS</span>' : '';
        const bestShow = Math.max(royaleBest, ry.state === 'intermission' ? ry.wave : Math.max(0, ry.wave - 1));
        const rhHtml = `<span class="rw">WAVE ${Math.max(1, ry.wave)}${bTag}</span><span>${tag}</span><span>KILLS <b>${ry.kills}</b></span><span>BEST <b>W${bestShow}</b></span>`;
        if (rhHtml !== prevRoyaleHtml) { prevRoyaleHtml = rhHtml; royaleHudEl.innerHTML = rhHtml; }
        if (prevRoyaleHidden) { prevRoyaleHidden = false; royaleHudEl.classList.remove('hidden'); }
      } else if (!prevRoyaleHidden) {
        prevRoyaleHidden = true;
        royaleHudEl.classList.add('hidden');
      }
    }
    const nextCursor = usePad ? 'none' : (hover.enemy ? curEnemy : hover.loot ? curLoot : curNormal);
    if (nextCursor !== prevCanvasCursor) {
      prevCanvasCursor = nextCursor;
      canvas.style.cursor = nextCursor;
    }
  } else {
    lastPackedActors = 0;
    if (!fxWasEmpty) {
      fxg.setTransform(1, 0, 0, 1, 0, 0);
      fxg.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
      fxWasEmpty = true;
    }
    labels = [];
  }
  // interaction prompt (hidden when split-screen uses per-quadrant chrome)
  const it = playing && !splitNow ? nearestInteract() : null;
  if (promptEl) {
    if (it) {
      const p1Pad = p1PadInfo();
      const keyLbl = p1Pad ? padLabels(activePadStyle(0), padBindsForPlayer(0)).interact : bindLabel(binds, 'interact');
      const pHtml = `<kbd>${keyLbl}</kbd>${it.label}`;
      if (pHtml !== prevPromptHtml) { prevPromptHtml = pHtml; promptEl.innerHTML = pHtml; }
      if (prevPromptHidden) { prevPromptHidden = false; promptEl.classList.remove('hidden'); }
    } else if (!prevPromptHidden) {
      prevPromptHidden = true;
      promptEl.classList.add('hidden');
    }
  }

  const fwd = _camFwd, right = _camRight, up = _camUp;
  const posBase = (splitNow && player._camPos) ? player._camPos : _sharedCamPos;
  let posX = posBase[0], posY = posBase[1], posZ = posBase[2];
  // explosions shake the camera
  const shk = sim && playing ? sim.shake : 0;
  let shkX = 0, shkY = 0, shkZ = 0;
  const hasShake = shk > 0.01;
  if (hasShake) {
    const tShk = now * 0.001;
    shkX = Math.sin(tShk * 53) * shk * 0.35;
    shkY = Math.sin(tShk * 61 + 1) * shk * 0.3;
    shkZ = Math.cos(tShk * 47) * shk * 0.35;
    posX += shkX; posY += shkY; posZ += shkZ;
  }
  if (splitNow) {
    const splitCount = players.length === 2 ? 2 : 4;
    const camPositions = players.map((pl) => {
      const base = pl._camPos || camPosForTarget(pl.x, pl.z, cam.baseDist);
      return hasShake ? [base[0] + shkX, base[1] + shkY, base[2] + shkZ] : [base[0], base[1], base[2]];
    });
    renderer.setSplitCameras?.(splitCount, camPositions, players.length);
  } else {
    renderer.setSplitCameras?.(0, null, 1);
  }
  const g = game.world.grid.grid;
  const isLevel = game.world.kind === 'level';
  const isRoyale = game.world.kind === 'royale';
  const look = isLevel ? THEME_BY_ID[game.level.theme].look : null;
  const cityCfg = isRoyale ? ROYALE : HUB;
  const P = cityCfg.block + cityCfg.street;
  const dest = player.path && player.path.length ? player.path[player.path.length - 1] : null;
  const fy = game.world.floorY;
  // stand on the entrance lift's platform
  let py = fy;
  if (isLevel) { const en = game.layout.entrance.tile; if (Math.hypot(player.x - (en[0] + 0.5) * LV.T, player.z - (en[1] + 0.5) * LV.T) < 2.3) py += 0.22; }
  U[0] = posX; U[1] = posY; U[2] = posZ; U[3] = (now - t0) / 1000;
  U[4] = fwd[0]; U[5] = fwd[1]; U[6] = fwd[2]; U[7] = _frameTanHalfFov;
  U[8] = right[0]; U[9] = right[1]; U[10] = right[2]; U[11] = canvas.width / canvas.height;
  U[12] = up[0]; U[13] = up[1]; U[14] = up[2]; U[15] = 0;
  U[16] = g.minX; U[17] = g.minZ; U[18] = g.cs; U[19] = g.maxY;
  U[20] = g.nx; U[21] = g.nz; U[22] = -1; U[23] = opts.reflections === false ? 0 : 1;
  U[24] = canvas.width; U[25] = canvas.height; U[26] = isLevel ? look.fog * 0.35 : 0.0022; U[27] = isLevel ? look.glow : 0.035;
  U[28] = isLevel ? -1 : P; U[29] = cityCfg.street; U[30] = cityCfg.sidewalk; U[31] = isLevel ? 1 : 0.8;
  U[32] = 0; U[33] = 0; U[34] = 0; U[35] = 0;
  U[36] = 1; U[37] = 0; U[38] = 0; U[39] = 1;
  U[40] = isLevel ? look.exposure : 1.3; U[41] = opts.maxSteps || (isLevel ? 56 : 140); U[42] = !isLevel && opts.rain && game.mode !== 'boot' ? 1 : 0; U[43] = opts.debug || 0;
  U[44] = dest ? dest[0] - 0.35 : 0; U[45] = fy + 0.02; U[46] = dest ? dest[1] - 0.35 : 0; U[47] = dest ? 1 : 0;
  U[48] = dest ? dest[0] + 0.35 : 0; U[49] = fy + 0.08; U[50] = dest ? dest[1] + 0.35 : 0; U[51] = 0;
  U[52] = 0; U[53] = 0; U[54] = nActors; U[55] = 0;
  // Pack P1 into U[56..79] and P2..P4 into coopPlayerBuf (all 4 rendered as full 8-slot SDF characters!)
  writePlayerSlot(U, 56, player, game.hero, sim, fy, isLevel);
  const nCoop = Math.max(0, Math.min(3, players.length - 1));
  if (nCoop > 0 && needActorUpload) {
    for (let i = 0; i < nCoop; i++) {
      writePlayerSlot(coopPlayerBuf, i * 24, players[i + 1], game.heroes[i + 1], sim, fy, isLevel);
    }
    renderer.setCoopPlayers(coopPlayerBuf, nCoop);
  }
  actorsDirty = false;
  U[80] = sim && (isLevel || isRoyale) ? sim.nCraters || 0 : 0; U[81] = sim ? sim.time : 0; U[82] = fy; U[83] = nCoop;
  if (sim && (isLevel || isRoyale) && sim.craterDirty) {
    renderer.setCraters(sim.craterBuf, sim.nCraters);
    sim.craterDirty = false;
  }
  if (rigRuntime) {
    rigPlayers.length = 1 + nCoop;
    const p0 = rigPlayers[0] || (rigPlayers[0] = { cls: 0, phase: 0, speed: 0, swing: 0, weaponLook: 0, eq: null });
    p0.phase = U[61]; p0.speed = U[62]; p0.weaponLook = U[68]; p0.swing = U[70]; p0.cls = U[71];
    p0.eq = game.hero ? game.hero.eq : null;
    for (let i = 0; i < nCoop; i++) {
      const o = i * 24;
      const pk = rigPlayers[i + 1] || (rigPlayers[i + 1] = { cls: 0, phase: 0, speed: 0, swing: 0, weaponLook: 0, eq: null });
      pk.phase = coopPlayerBuf[o + 5]; pk.speed = coopPlayerBuf[o + 6];
      pk.weaponLook = coopPlayerBuf[o + 12]; pk.swing = coopPlayerBuf[o + 14]; pk.cls = coopPlayerBuf[o + 15];
      pk.eq = game.heroes[i + 1] ? game.heroes[i + 1].eq : null;
    }
    rigRuntime.update(renderer, rigPlayers, U[3]);
  }
  packDescentVolBeams(U[3], isLevel, fy);
  renderer.render(U, null);
  requestAnimationFrame(frame);
}

const rigRuntime = createRigRuntime();
const rigPlayers = [];
const vbeamBuf = new Float32Array(MAX_VBEAMS * VBEAM_FLOATS);
const _nearShafts = [];
const cmpShaftD2 = (a, b) => a._d2 - b._d2;
const HUB_BEAM_COLS = [[0.06, 0.85, 1.0], [1.0, 0.18, 0.55], [1.0, 0.65, 0.16], [0.22, 0.95, 0.72]];
const HUB_BEAM_ANCHORS = [[-26, 36, -24], [26, 40, -24], [-26, 38, 24], [26, 42, 24]];
let prevVolBeamN = -1;
let cachedShaftLayout = null;
let cachedRoomShafts = [];

function hexToRgb01(hex) {
  if (!hex || typeof hex !== 'string' || hex[0] !== '#') return [0.2, 0.85, 1.0];
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

function rebuildRoomShafts(layout, themeId, floorY) {
  cachedShaftLayout = layout;
  cachedRoomShafts = [];
  if (!layout || !layout.live) return;
  const th = THEME_BY_ID[themeId] || THEMES[0];
  const look = th.look;
  const cA = hexToRgb01(look.light || look.neon[0]);
  const cB = hexToRgb01(look.neon[0]);
  const isInd = themeId === 'refinery' || themeId === 'foundry';
  const isSacred = themeId === 'chapel' || themeId === 'arcology';
  for (let i = 0; i < layout.live.length; i++) {
    const rm = layout.live[i];
    if (rm.tiles.length < 14) continue;
    const cx = (rm.x + rm.w * 0.5) * LV.T;
    const cz = (rm.z + rm.h * 0.5) * LV.T;
    const col = (i & 1) ? cB : cA;
    // Soft angled volumetric skylight / overhead floodlight cone pouring into room center
    const tiltX = ((i * 7) % 3 - 1) * 1.15 + 0.95;
    const tiltZ = (((i * 5) % 3) - 1) * 0.95 + 0.75;
    const topY = floorY + (isSacred ? 7.2 : 6.2);
    const botY = floorY + 0.15;
    cachedRoomShafts.push({
      cx, cz,
      ax: cx - tiltX, ay: topY, az: cz - tiltZ, w0: isSacred ? 0.68 : 0.58,
      bx: cx + tiltX * 0.55, by: botY, bz: cz + tiltZ * 0.55, w1: isSacred ? 2.85 : 2.35,
      col, pwr: isSacred ? 0.28 : (isInd ? 0.24 : 0.20),
      scatter: isSacred ? 0.95 : 0.80,
      phase: i * 1.73,
      flicker: isInd ? 0.14 : 0.05,
    });
    // Large halls get a second soft overhead floodlight cone offset cleanly across the hall
    if (rm.tiles.length >= 34) {
      const span = Math.min(rm.w, rm.h) * LV.T * 0.26;
      cachedRoomShafts.push({
        cx, cz,
        ax: cx + span * 0.5 - tiltX * 0.8, ay: topY, az: cz - span * 0.45 - tiltZ * 0.8, w0: 0.62,
        bx: cx + span * 0.75, by: botY, bz: cz - span * 0.2, w1: 2.45,
        col: cB, pwr: isInd ? 0.22 : 0.20, scatter: 0.82, phase: i * 2.3, flicker: isInd ? 0.12 : 0.05,
      });
    }
  }
}

function packDescentVolBeams(tSec, isLevel, fy) {
  let n = 0;
  const push = (ax, ay, az, w0, bx, by, bz, w1, r, g, b, sc) => {
    if (n >= MAX_VBEAMS) return;
    const o = n * VBEAM_FLOATS;
    vbeamBuf[o] = ax; vbeamBuf[o + 1] = ay; vbeamBuf[o + 2] = az; vbeamBuf[o + 3] = w0;
    vbeamBuf[o + 4] = bx; vbeamBuf[o + 5] = by; vbeamBuf[o + 6] = bz; vbeamBuf[o + 7] = w1;
    vbeamBuf[o + 8] = r;  vbeamBuf[o + 9] = g;  vbeamBuf[o + 10] = b; vbeamBuf[o + 11] = sc;
    n++;
  };
  // 1. Live combat beams (lasers, railgun trails, Server Admin tethers, shock arcs)
  const sim = game.sim;
  if (sim && sim.beams && sim.beams.length) {
    for (let i = 0; i < sim.beams.length && n < 14; i++) {
      const bm = sim.beams[i];
      const fade = Math.max(0, 1 - bm.t / Math.max(bm.life, 0.01));
      const pwr = Math.min(2.6, (bm.emit || 6.0) * 0.24) * fade;
      if (pwr < 0.04) continue;
      const rad = Math.max(0.06, (bm.r || 0.05) * 1.45);
      push(bm.x0, bm.y0, bm.z0, rad, bm.x1, bm.y1, bm.z1, rad,
        bm.col[0] * pwr, bm.col[1] * pwr, bm.col[2] * pwr, 0.78);
    }
  }
  // 2. Nearest biome atmospheric room light shafts (capped at 14 total beams on screen, zero allocs)
  if (isLevel && game.layout) {
    if (game.layout !== cachedShaftLayout) {
      rebuildRoomShafts(game.layout, game.level.theme, fy);
    }
    const px = player.x, pz = player.z;
    _nearShafts.length = 0;
    for (let i = 0; i < cachedRoomShafts.length; i++) {
      const s = cachedRoomShafts[i];
      const dx = s.cx - px, dz = s.cz - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < 34 * 34) { s._d2 = d2; _nearShafts.push(s); }
    }
    if (_nearShafts.length > 1) _nearShafts.sort(cmpShaftD2);
    for (let i = 0; i < _nearShafts.length && n < 14; i++) {
      const s = _nearShafts[i];
      const pulse = 1.0 - s.flicker * (0.5 + 0.5 * Math.sin(tSec * 7.3 + s.phase) * Math.sin(tSec * 19.1 + s.phase * 2.1));
      const k = s.pwr * pulse;
      push(s.ax, s.ay, s.az, s.w0, s.bx, s.by, s.bz, s.w1,
        s.col[0] * k, s.col[1] * k, s.col[2] * k, s.scatter);
    }
  } else if (!isLevel) {
    // Hub / Street Royale sweeping skyline searchlights
    for (let i = 0; i < 4 && n < MAX_VBEAMS; i++) {
      const a = HUB_BEAM_ANCHORS[i];
      const az = tSec * (0.28 + i * 0.07) + i * 1.6;
      const dx = Math.sin(az) * 32, dz = Math.cos(az) * 32;
      const c = HUB_BEAM_COLS[i];
      push(a[0], a[1], a[2], 0.45, a[0] + dx, a[1] + 58, a[2] + dz, 3.8,
        c[0] * 0.48, c[1] * 0.48, c[2] * 0.48, 0.75);
    }
  }
  if (n === 0 && prevVolBeamN === 0) return;
  prevVolBeamN = n;
  renderer.setVolBeams(vbeamBuf, n, 1.0);
}

let engineReady = false;
let pendingLaunch = null;
function setBootStatus(msg) {
  const el = $('#bootStatus');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
}
function whenEngineReady(fn) {
  if (engineReady) { fn(); return; }
  pendingLaunch = fn;
  setBootStatus('finishing GPU shader setup…');
  toast('Finishing GPU shader setup…', '#05d9e8');
}

async function main() {
  // 1. Make Title Menu, Options, Controls, Co-op Setup, Class Select, and Controller Navigation
  //    100% interactive IMMEDIATELY (t < 60ms) before WebGPU shaders or 3D world assets finish!
  bindMenus();
  bindTouchUI();
  if (matchMedia('(pointer: coarse)').matches) setTouch(true);
  syncOptions();
  resize();
  game.seed = save ? save.seed : 1337;
  game.plan = planCampaign(game.seed, CAMPAIGN_LEN);
  const urlTheme = new URLSearchParams(location.search).get('theme');
  const directLaunch = !!(urlTheme && THEME_BY_ID[urlTheme]);
  if (!directLaunch) openTitle();
  setBootStatus('warming GPU shaders & cached assets…');
  requestAnimationFrame(frame);

  // 2. Compile WebGPU shaders + load city/level grammars IN PARALLEL in the background!
  let rend;
  try {
    const [r] = await Promise.all([
      createRenderer(canvas),
      loadCityGrammar(),
      loadCustomGrammars(grammar, 'level', THEMES),
    ]);
    rend = r;
  } catch (e) {
    setBootStatus('');
    $('#fatal').style.display = 'block';
    $('#fatal').textContent = 'SHAPE//DESCENT needs WebGPU (Chrome, Edge or Safari).\n\n' + e.message;
    console.error(e);
    return;
  }
  renderer = rend;
  resize();
  // Stream rigs, textures, and 3D SDF volumes asynchronously (cached across builds!)
  rigRuntime.load(renderer.volumeAtlas, renderer.textureAtlas);
  engineReady = true;
  setBootStatus('');

  // 3. If the player already started a run (or launched via ?theme=), jump straight in & skip hub backdrop!
  if (directLaunch) {
    game.plan[0].theme = urlTheme;
    game.heroes = [newHero('ronin')];
    syncRuntimePlayers();
    setSkillBar();
    game.menuStack = [];
    showMenu(null);
    enterLevel(0);
    return;
  }
  if (pendingLaunch) {
    const fn = pendingLaunch;
    pendingLaunch = null;
    fn();
    return;
  }
  // Yield one frame so any menu click/hover paints cleanly before building the 3D title backdrop
  await new Promise((r) => requestAnimationFrame(r));
  if (game.mode === 'title' && !pendingLaunch && !game.world) {
    enterHubBackdrop();
  }
}
main();

const verEl = $('#buildVer');
if (verEl) verEl.textContent = `BUILD ${BUILD_VERSION}`;
window.descent = { version: BUILD_VERSION, get renderer() { return renderer; }, audio, setTouch, stick, attackHeld, game, player, players, cam, opts, enterLevel, enterHub, enterRoyale, startRoyale, enterArcadeFloor, startArcade, startGame, setPartySize, addCoopPlayer, removeCoopPlayer, assignPadToPlayer, setPlayerInputPref, openCoopMenu, openJoinSelect, confirmHotJoin, interact, openPause, rotate, useSkill, useSkillFor, openInventory, openVendor, openClassSelect, toggleChar, cycleMapMode, gamepad, padAim, tryLockPointer, releasePointerLock, isPointerLocked, project, projectFor, hover, partyScale, isSplitActive, getViewportRect, personalMenus, openPersonalMenu, closePersonalMenu, closeAllPersonalMenus, setSplitScreen, toggleSplitScreen };
