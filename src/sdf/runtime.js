// Runtime GPU-Driven SDF Rig Manager for SHAPE//DESCENT.
// Loads saved rigs from assets/rigs/index.json and packs any rig with overrideGame=true
// into the renderer's GPU storage buffer each frame (animated players + weapons + enemies).
import {
  RIG_MAX_SLOTS, RIG_MAX_PRIMS,
  RIG_SLOT_PLAYERS, RIG_SLOT_WEAPONS, RIG_SLOT_ENEMIES,
  sampleClipPose, proceduralPose, blendPoses, packRigPrimitives,
} from './rig.js';

export function createRigRuntime() {
  const hdrF32 = new Float32Array(RIG_MAX_SLOTS * 8);  // 48 slots x 2 vec4f
  const primF32 = new Float32Array(RIG_MAX_PRIMS * 16); // 512 prims x 4 vec4f

  const classRigs = new Map();  // classIdx (0..3) -> rig
  const weaponRigs = new Map(); // weaponLook (1..10) -> rig
  const enemyRigs = new Map();  // enemyActorType (0..3) -> rig
  let hasAnyOverride = false;
  let dirtyStatic = true;
  let uploadedOnce = false;

  async function load() {
    try {
      const r = await fetch('assets/rigs/index.json', { cache: 'no-store' });
      if (!r.ok) return;
      const data = await r.json();
      const entries = (data.rigs || []).filter((x) => x.overrideGame && x.file);
      classRigs.clear();
      weaponRigs.clear();
      enemyRigs.clear();
      await Promise.all(entries.map(async (e) => {
        try {
          const rr = await fetch(e.file, { cache: 'no-store' });
          if (!rr.ok) return;
          const rig = await rr.json();
          if (!rig || !rig.overrideGame) return;
          const slot = rig.targetSlot | 0;
          if (rig.category === 'class' && slot >= 0 && slot <= 3) classRigs.set(slot, rig);
          else if (rig.category === 'weapon' && slot >= 1 && slot <= 10) weaponRigs.set(slot, rig);
          else if (rig.category === 'enemy' && slot >= 0 && slot <= 15) enemyRigs.set(slot, rig);
        } catch (_) { /* skip bad rig */ }
      }));
      hasAnyOverride = classRigs.size > 0 || weaponRigs.size > 0 || enemyRigs.size > 0;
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

  // Call once per frame in Descent render loop; uploads only when custom rigs are active!
  function update(renderer, players, simTime) {
    if (!renderer || !renderer.setRigBuffer) return;
    if (!hasAnyOverride) {
      if (!uploadedOnce) {
        hdrF32.fill(0);
        renderer.setRigBuffer(hdrF32, primF32, 0);
        uploadedOnce = true;
      }
      return;
    }

    // Always fast-repack animated players + static weapons/enemies into contiguous prim buffer
    hdrF32.fill(0);
    let cursor = 0;

    // 1. Live animated players (slots 0..3)
    const np = Math.min(4, players ? players.length : 0);
    for (let pi = 0; pi < np; pi++) {
      const p = players[pi];
      if (!p) continue;
      const rig = classRigs.get(p.cls | 0);
      if (!rig) continue;
      const sp = Math.max(0, Math.min(1, p.speed || 0));
      const swing = Math.max(0, Math.min(1, p.swing || 0));
      const isGun = (p.weaponLook >= 6 && p.weaponLook <= 8);

      // Blend authored clips ('idle' / 'walk' / 'attack') with procedural locomotion fallback
      let pose = rig.clips?.idle ? sampleClipPose(rig, 'idle', simTime) : {};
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

      const res = packRigPrimitives(rig, pose, primF32, cursor * 16, RIG_MAX_PRIMS - cursor);
      writeHeader(RIG_SLOT_PLAYERS + pi, cursor, res.count, res.bound);
      cursor += res.count;
    }

    // 2. Custom weapons (slots 4..13 for gw 1..10)
    for (const [gw, rig] of weaponRigs.entries()) {
      const res = packRigPrimitives(rig, {}, primF32, cursor * 16, RIG_MAX_PRIMS - cursor);
      writeHeader(RIG_SLOT_WEAPONS + (gw - 1), cursor, res.count, res.bound);
      cursor += res.count;
    }

    // 3. Custom enemies (slots 14..29)
    for (const [ety, rig] of enemyRigs.entries()) {
      const pose = rig.clips?.idle ? sampleClipPose(rig, 'idle', simTime) : {};
      const res = packRigPrimitives(rig, pose, primF32, cursor * 16, RIG_MAX_PRIMS - cursor);
      writeHeader(RIG_SLOT_ENEMIES + ety, cursor, res.count, res.bound);
      cursor += res.count;
    }

    renderer.setRigBuffer(hdrF32, primF32, cursor);
    uploadedOnce = true;
    dirtyStatic = false;
  }

  return {
    load,
    update,
    hasOverrides: () => hasAnyOverride,
    counts: () => ({ classes: classRigs.size, weapons: weaponRigs.size, enemies: enemyRigs.size }),
  };
}
