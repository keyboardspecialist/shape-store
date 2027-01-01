// Runtime GPU-Driven SDF Rig Manager for SHAPE//DESCENT.
// Loads saved rigs from assets/rigs/index.json and packs any rig with overrideGame=true
// into the renderer's GPU storage buffer each frame (animated players + weapons + enemies).
import {
  RIG_MAX_SLOTS, RIG_MAX_PRIMS,
  RIG_SLOT_PLAYERS, RIG_SLOT_WEAPONS, RIG_SLOT_ENEMIES, RIG_SLOT_ENEMIES_EXT, RIG_SLOT_GEAR, RIG_SLOT_PROPS, RIG_SLOT_LOOT,
  sampleClipPose, proceduralPose, blendPoses, packRigPrimitives,
} from './rig.js';
import { buildLootVisual } from './loot_sdf.js';
import { fetchIndex, cachedFetchJson } from '../asset_cache.js';

const LOOT_KEYS = ['weapon', 'head', 'body', 'offhand'];
const EMPTY_POSE = Object.freeze({});

export function createRigRuntime() {
  const hdrF32 = new Float32Array(RIG_MAX_SLOTS * 8);  // 68 slots x 2 vec4f
  const primF32 = new Float32Array(RIG_MAX_PRIMS * 16); // 1536 prims x 4 vec4f

  const classRigs = new Map();  // classIdx (0..3) -> rig
  const weaponRigs = new Map(); // weaponLook (1..10) -> rig
  const enemyRigs = new Map();  // enemyActorType (0..6) -> rig
  const gearRigs = new Map();   // gearSlot (1..16: head 1..5, body 6..10, offhand 11..16) -> rig
  const propRigs = new Map();   // propShape (1..15) -> rig
  const lootCache = new Map();  // cacheKey -> { rig } | null

  // Zero-alloc equip/loot dirty tracking across P1..P4 x 4 slots
  const lastEqRefs = new Array(16).fill(null);
  const lastEqMeta = new Int32Array(32); // [vseed, rarity] per slot
  let lastPlayerCount = -1;
  let lastTexCount = -1;
  let hasLootCached = false;
  let hasAnyOverride = false;
  let dirtyStatic = true;
  let staticCursor = 0;
  let uploadedOnce = false;
  let volSlotMap = null;
  let texSlotMap = null;

  async function load(volumeAtlas = null, textureAtlas = null) {
    try {
      const [_, __, data] = await Promise.all([
        volumeAtlas ? volumeAtlas.loadIndex().then(() => { volSlotMap = volumeAtlas.slotMap; }).catch(() => {}) : null,
        textureAtlas ? textureAtlas.loadIndex().then(() => { texSlotMap = textureAtlas.slotMap; }).catch(() => {}) : null,
        fetchIndex('assets/rigs/index.json'),
      ]);
      if (!data) return;
      const entries = (data.rigs || []).filter((x) => x.overrideGame && x.file);
      classRigs.clear();
      weaponRigs.clear();
      enemyRigs.clear();
      gearRigs.clear();
      propRigs.clear();
      await Promise.all(entries.map(async (e) => {
        try {
          const rig = await cachedFetchJson(e.file, { hint: e.mtime || e.size || '' });
          if (!rig || !rig.overrideGame) return;
          const slot = rig.targetSlot | 0;
          if (rig.category === 'class' && slot >= 0 && slot <= 3) classRigs.set(slot, rig);
          else if (rig.category === 'weapon' && slot >= 1 && slot <= 10) weaponRigs.set(slot, rig);
          else if (rig.category === 'enemy' && slot >= 0 && slot <= 6) enemyRigs.set(slot, rig);
          else if (rig.category === 'gear' && slot >= 1 && slot <= 16) gearRigs.set(slot, rig);
          else if (rig.category === 'prop' && slot >= 1 && slot <= 15) propRigs.set(slot, rig);
        } catch (_) { /* skip bad rig */ }
      }));
      hasAnyOverride = classRigs.size > 0 || weaponRigs.size > 0 || enemyRigs.size > 0 || gearRigs.size > 0 || propRigs.size > 0;
      dirtyStatic = true;
    } catch (_) { /* no rigs directory yet */ }
  }

  function writeHeader(slot, start, count, bound) {
    const o = slot * 8;
    hdrF32[o + 0] = start;
    hdrF32[o + 1] = count;
    hdrF32[o + 2] = bound[3];
    hdrF32[o + 3] = 0;
    hdrF32[o + 4] = bound[0];
    hdrF32[o + 5] = bound[1];
    hdrF32[o + 6] = bound[2];
    hdrF32[o + 7] = 0;
  }

  function clearHeader(slot) {
    const o = slot * 8;
    hdrF32[o] = 0; hdrF32[o + 1] = 0; hdrF32[o + 2] = 0; hdrF32[o + 3] = 0;
    hdrF32[o + 4] = 0; hdrF32[o + 5] = 0; hdrF32[o + 6] = 0; hdrF32[o + 7] = 0;
  }

  function getCachedLootRig(it) {
    if (!it) return null;
    const key = `${it.id || ''}:${it.vseed || 0}:${it.rarity | 0}:${it.look | 0}:${it.kind || ''}`;
    if (lootCache.has(key)) return lootCache.get(key);
    const vis = buildLootVisual(it);
    const rig = vis ? vis.rig : null;
    if (lootCache.size > 128) lootCache.clear();
    lootCache.set(key, rig);
    return rig;
  }

  // Zero-alloc diff of equipped procedural loot across P1..P4
  function checkLootChanged(players, np) {
    const texCount = texSlotMap ? texSlotMap.size : 0;
    let changed = (np !== lastPlayerCount) || (texCount !== lastTexCount);
    let hasLoot = false;
    for (let pi = 0; pi < np; pi++) {
      const eq = players[pi]?.eq;
      const base = pi * 4;
      for (let k = 0; k < 4; k++) {
        const idx = base + k;
        const it = eq ? (eq[LOOT_KEYS[k]] || null) : null;
        if (it) {
          hasLoot = true;
          const vs = it.vseed | 0;
          const rar = it.rarity | 0;
          if (it !== lastEqRefs[idx] || vs !== lastEqMeta[idx * 2] || rar !== lastEqMeta[idx * 2 + 1]) {
            changed = true;
            lastEqRefs[idx] = it;
            lastEqMeta[idx * 2] = vs;
            lastEqMeta[idx * 2 + 1] = rar;
          }
        } else if (lastEqRefs[idx] !== null) {
          changed = true;
          lastEqRefs[idx] = null;
          lastEqMeta[idx * 2] = 0;
          lastEqMeta[idx * 2 + 1] = 0;
        }
      }
    }
    if (np < lastPlayerCount) {
      for (let idx = np * 4; idx < 16; idx++) {
        lastEqRefs[idx] = null;
        lastEqMeta[idx * 2] = 0;
        lastEqMeta[idx * 2 + 1] = 0;
      }
    }
    lastPlayerCount = np;
    lastTexCount = texCount;
    hasLootCached = hasLoot;
    return changed;
  }

  function packStaticSlots(players, np) {
    hdrF32.fill(0);
    let cursor = 0;

    // 1. Custom weapons (slots 4..13 for gw 1..10)
    for (const [gw, rig] of weaponRigs.entries()) {
      const res = packRigPrimitives(rig, EMPTY_POSE, primF32, cursor * 16, RIG_MAX_PRIMS - cursor, volSlotMap, texSlotMap);
      writeHeader(RIG_SLOT_WEAPONS + (gw - 1), cursor, res.count, res.bound);
      cursor += res.count;
    }

    // 2. Custom gear pieces (slots 18..33 for head 1..5, body 6..10, offhand 11..16)
    for (const [gSlot, rig] of gearRigs.entries()) {
      const res = packRigPrimitives(rig, EMPTY_POSE, primF32, cursor * 16, RIG_MAX_PRIMS - cursor, volSlotMap, texSlotMap);
      writeHeader(RIG_SLOT_GEAR + (gSlot - 1), cursor, res.count, res.bound);
      cursor += res.count;
    }

    // 3. Custom street props (slots 34..48 for propShape 1..15)
    for (const [pSlot, rig] of propRigs.entries()) {
      const res = packRigPrimitives(rig, EMPTY_POSE, primF32, cursor * 16, RIG_MAX_PRIMS - cursor, volSlotMap, texSlotMap);
      writeHeader(RIG_SLOT_PROPS + (pSlot - 1), cursor, res.count, res.bound);
      cursor += res.count;
    }

    // 4. Per-player procedural loot grammar + textured rigs (slots 49..64)
    for (let pi = 0; pi < np; pi++) {
      const eq = players[pi]?.eq;
      if (!eq) continue;
      for (let k = 0; k < 4; k++) {
        const it = eq[LOOT_KEYS[k]];
        if (!it) continue;
        const rig = getCachedLootRig(it);
        if (!rig) continue;
        const res = packRigPrimitives(rig, EMPTY_POSE, primF32, cursor * 16, RIG_MAX_PRIMS - cursor, volSlotMap, texSlotMap);
        if (res.count > 0) {
          writeHeader(RIG_SLOT_LOOT + pi * 4 + k, cursor, res.count, res.bound);
          cursor += res.count;
        }
      }
    }

    staticCursor = cursor;
    dirtyStatic = false;
  }

  // Call once per frame in Descent render loop; skips GPU upload when nothing changed,
  // and caches static rig slots (weapons/gear/props/loot) so animated frames only re-pack animated slots!
  function update(renderer, players, simTime) {
    if (!renderer || !renderer.setRigBuffer) return;

    const np = Math.min(4, players ? players.length : 0);
    const lootChanged = checkLootChanged(players, np);
    const hasLoot = hasLootCached;
    const needsAnim = classRigs.size > 0 || enemyRigs.size > 0;

    if (!hasAnyOverride && !hasLoot) {
      if (!uploadedOnce || lootChanged) {
        hdrF32.fill(0);
        staticCursor = 0;
        renderer.setRigBuffer(hdrF32, primF32, 0);
        uploadedOnce = true;
        dirtyStatic = false;
      }
      return;
    }
    if (uploadedOnce && !needsAnim && !dirtyStatic && !lootChanged) return;

    // Only rebuild static prefix [0..staticCursor) when static overrides or equipped loot actually changed
    if (!uploadedOnce || dirtyStatic || lootChanged) {
      packStaticSlots(players, np);
    } else {
      // Clear only animated slot headers (players 0..3, enemies 14..17 & 65..67)
      for (let pi = 0; pi < 4; pi++) clearHeader(RIG_SLOT_PLAYERS + pi);
      for (let e = 0; e < 4; e++) clearHeader(RIG_SLOT_ENEMIES + e);
      for (let e = 0; e < 3; e++) clearHeader(RIG_SLOT_ENEMIES_EXT + e);
    }

    let cursor = staticCursor;

    // 5. Live animated players (slots 0..3)
    if (classRigs.size > 0) {
      for (let pi = 0; pi < np; pi++) {
        const p = players[pi];
        if (!p) continue;
        const rig = classRigs.get(p.cls | 0);
        if (!rig) continue;
        const sp = Math.max(0, Math.min(1, p.speed || 0));
        const swing = Math.max(0, Math.min(1, p.swing || 0));
        const isGun = (p.weaponLook >= 6 && p.weaponLook <= 8);

        // Blend authored clips ('idle' / 'walk' / 'attack') with procedural locomotion fallback
        let pose = rig.clips?.idle ? sampleClipPose(rig, 'idle', simTime) : EMPTY_POSE;
        if (sp > 0.05) {
          const walkPose = rig.clips?.walk
            ? sampleClipPose(rig, 'walk', (p.phase || 0) / (Math.PI * 2) * (rig.clips.walk.dur || 0.72))
            : proceduralPose(p.phase || 0, sp, 0, isGun);
          pose = blendPoses(pose, walkPose, Math.min(1, sp * 1.25));
        }
        if (swing > 0.02) {
          const atkPose = (!isGun && rig.clips?.attack)
            ? sampleClipPose(rig, 'attack', swing * (rig.clips.attack.dur || 0.44))
            : proceduralPose(p.phase || 0, sp, swing, isGun);
          pose = blendPoses(pose, atkPose, Math.min(1, swing * 3.0));
        }

        const res = packRigPrimitives(rig, pose, primF32, cursor * 16, RIG_MAX_PRIMS - cursor, volSlotMap, texSlotMap);
        writeHeader(RIG_SLOT_PLAYERS + pi, cursor, res.count, res.bound);
        cursor += res.count;
      }
    }

    // 6. Custom enemies (slots 14..17 for ty 0..3; slots 65..67 for ty 15..17)
    if (enemyRigs.size > 0) {
      for (const [ety, rig] of enemyRigs.entries()) {
        const pose = rig.clips?.idle ? sampleClipPose(rig, 'idle', simTime) : EMPTY_POSE;
        const res = packRigPrimitives(rig, pose, primF32, cursor * 16, RIG_MAX_PRIMS - cursor, volSlotMap, texSlotMap);
        const gpuSlot = ety <= 3 ? (RIG_SLOT_ENEMIES + ety) : (RIG_SLOT_ENEMIES_EXT + (ety - 4));
        writeHeader(gpuSlot, cursor, res.count, res.bound);
        cursor += res.count;
      }
    }

    renderer.setRigBuffer(hdrF32, primF32, cursor);
    uploadedOnce = true;
  }

  return {
    load,
    update,
    markDirty: () => { dirtyStatic = true; },
    hasOverrides: () => hasAnyOverride,
    counts: () => ({ classes: classRigs.size, weapons: weaponRigs.size, enemies: enemyRigs.size, gear: gearRigs.size, props: propRigs.size }),
  };
}
