// City layout + scene assembly (per-lot caching, cross-lot spatial context, cables).
import { hashMix, MATERIALS, PRIM, parseColor, SpatialContext } from './grammar.js';
import { PaintLayer, generateChunk, generateBridges } from './paint.js';

function rng(seed) {
  let c = 0;
  return () => hashMix(seed, ++c) / 4294967296;
}

export const CITY_DEFAULTS = {
  seed: 1337,
  layout: 'grid', // 'grid' | 'radial' | 'organic'
  zone: 'mixed',  // 'mixed' | 'industrial' | 'downtown'
  endless: false, // infinite chunk-streamed rolling city on the flat XZ plane
  radius: 4, // blocks / rings from center (1..12 static, 4..7 streaming window)
  block: 40, // block size
  street: 12, // street width
  sidewalk: 3,
  density: 0.92, // chance a lot gets built
  heightScale: 1,
};

function blockHash(seed, bx, bz) {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  h = hashMix(h, (bx + 0x10000) >>> 0);
  h = hashMix(h, (bz + 0x10000) >>> 0);
  return h >>> 0;
}

// Smooth 2D value noise on block coordinates (0..1) for organic multi-district endless cities
function blockNoise2D(seed, x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const v00 = blockHash(seed, ix, iz) / 4294967296;
  const v10 = blockHash(seed, ix + 1, iz) / 4294967296;
  const v01 = blockHash(seed, ix, iz + 1) / 4294967296;
  const v11 = blockHash(seed, ix + 1, iz + 1) / 4294967296;
  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sz;
}

// Deterministic stable positive integer ID for streamed lots in block (bx, bz)
export function blockLotId(bx, bz, localIdx) {
  // Grid packing into safe 32-bit positive range (supports ±2000 blocks = ±100+ km)
  const ux = (bx + 2048) & 0xFFF;
  const uz = (bz + 2048) & 0xFFF;
  return 100000 + ((ux * 4096 + uz) * 16 + (localIdx & 15));
}

const INDUSTRIAL_SET = new Set([
  'RefineryCracker', 'ChemTankFarm', 'PowerSubstation',
  'GridRelayTower', 'CoolingTowerPair', 'PowerTurbineHall',
]);

// Returns lots: {id, x, z, w, d, rot, type, seed, height, hue, detail, lit}
export function layoutCity(opts, types, typeWeights, typeDistricts) {
  const o = Object.assign({}, CITY_DEFAULTS, opts || {});
  const R = rng(o.seed);
  const P = o.block + o.street;
  const lots = [];
  let id = 1;
  const zoneMode = o.zone || 'mixed';
  const BUILTINS = { Tower: 1, Megablock: 1, Stack: 1, Spire: 1, Plaza: 1 };
  const isIndCustom = (ty) => {
    const d = typeDistricts && typeDistricts[ty];
    return Array.isArray(d) ? d.includes('industrial') : INDUSTRIAL_SET.has(ty);
  };
  const isDowntownCustom = (ty) => {
    if (BUILTINS[ty] || ty.indexOf('Holo') === 0) return false;
    const d = typeDistricts && typeDistricts[ty];
    if (Array.isArray(d) && d.length) {
      return zoneMode === 'downtown' ? d.includes('downtown') : (d.includes('downtown') || d.includes('mixed'));
    }
    return !INDUSTRIAL_SET.has(ty);
  };
  const availInd = (types || []).filter((ty) => INDUSTRIAL_SET.has(ty) || isIndCustom(ty));
  const extraIndCustom = (types || []).filter((ty) => !BUILTINS[ty] && !INDUSTRIAL_SET.has(ty) && isIndCustom(ty));
  const hasInd = availInd.length > 0;
  const downtownCustom = (types || []).filter(isDowntownCustom);

  const pickFrom = (table) => {
    const valid = table.filter((t) => t[1] > 0 && types.indexOf(t[0]) >= 0);
    if (!valid.length) return types[0];
    let tot = 0;
    for (const t of valid) tot += t[1];
    let r = R() * tot;
    for (const t of valid) { r -= t[1]; if (r <= 0) return t[0]; }
    return valid[0][0];
  };

  const pickIndustrial = (cx, cz, w, d, dist) => {
    const big = Math.min(w, d) >= 16;
    const corridor = Math.abs(cx) < P * 0.56;
    const withCustomInd = (tbl) => {
      for (let i = 0; i < extraIndCustom.length; i++) {
        const ty = extraIndCustom[i];
        const cw = typeWeights && typeWeights[ty] !== undefined ? Number(typeWeights[ty]) : 1.5;
        if (cw > 0) tbl.push([ty, cw]);
      }
      return pickFrom(tbl);
    };
    if (corridor && zoneMode === 'industrial') {
      // Central high-voltage transmission corridor: alternating lattice pylons & substations
      return withCustomInd([
        ['GridRelayTower', 5.0],
        ['PowerSubstation', 4.0],
        ['PowerTurbineHall', big ? 1.8 : 0.4],
      ]);
    }
    const refinerySide = zoneMode === 'industrial' ? cx < 0 : (Math.sin(cz * 0.04) >= 0);
    if (refinerySide) {
      return withCustomInd([
        ['RefineryCracker', 4.6],
        ['ChemTankFarm', 3.6],
        ['CoolingTowerPair', big ? 3.2 : 1.4],
        ['PowerTurbineHall', big ? 1.8 : 0.8],
        ['GridRelayTower', 1.4],
        ['Stack', 0.8],
      ]);
    }
    return withCustomInd([
      ['PowerTurbineHall', big ? 4.0 : 1.6],
      ['PowerSubstation', 3.8],
      ['GridRelayTower', 3.4],
      ['RefineryCracker', 2.4],
      ['ChemTankFarm', 2.6],
      ['CoolingTowerPair', big ? 2.2 : 0.9],
      ['Stack', 1.0],
    ]);
  };

  const isIndustrialLot = (cx, cz, dist) => {
    if (!hasInd || zoneMode === 'downtown') return false;
    if (zoneMode === 'industrial') return true;
    // 'mixed': East Industrial Sector feeding HV powerlines into neon downtown
    return cx > P * 0.85;
  };

  const pickType = (w, d, dist, cx = 0, cz = 0) => {
    if (isIndustrialLot(cx, cz, dist)) return pickIndustrial(cx, cz, w, d, dist);
    const small = Math.min(w, d) < 12;
    const big = Math.min(w, d) > 18;
    const central = dist < P * 1.5;
    const table = [
      ['Tower', central ? 6 : 3],
      ['Megablock', big ? 4 : 1],
      ['Stack', small ? 3 : central ? 0.3 : 1.5],
      ['Spire', big && central ? 2 : 0.4],
      ['Plaza', small ? 0.2 : 0.6],
    ];
    for (let i = 0; i < downtownCustom.length; i++) {
      const ty = downtownCustom[i];
      const cw = typeWeights && typeWeights[ty] !== undefined ? Number(typeWeights[ty]) : 1.5;
      if (cw > 0) table.push([ty, cw]);
    }
    return pickFrom(table);
  };

  const isBigCity = o.radius >= 6;
  const detailForDist = (dist) => {
    if (!isBigCity) return 1;
    const bDist = dist / P;
    if (bDist > 6.5) return 0.5;
    if (bDist > 4.0) return 0.75;
    return 1;
  };
  const hMaxAt = (dist) => {
    // Scale downtown skyline falloff gracefully with city radius so giant cities have wide skylines!
    const falloff = P * Math.max(2.2, o.radius * 0.62);
    return (28 + 155 * Math.exp(-Math.pow(dist / falloff, 2))) * o.heightScale;
  };

  const lotHeightAndHue = (type, dist) => {
    if (INDUSTRIAL_SET.has(type)) {
      const s = o.heightScale;
      if (type === 'GridRelayTower') return { height: Math.round((56 + R() * 22) * s), hue: 1, lit: 0.25 };
      if (type === 'RefineryCracker') return { height: Math.round((46 + R() * 30) * s), hue: 2, lit: 0.3 };
      if (type === 'CoolingTowerPair') return { height: Math.round((34 + R() * 18) * s), hue: 2, lit: 0.25 };
      if (type === 'PowerTurbineHall') return { height: Math.round((26 + R() * 16) * s), hue: 1, lit: 0.3 };
      if (type === 'PowerSubstation') return { height: Math.round((22 + R() * 8) * s), hue: 1, lit: 0.35 };
      if (type === 'ChemTankFarm') return { height: Math.round((20 + R() * 10) * s), hue: 2, lit: 0.3 };
    }
    const hMax = hMaxAt(dist);
    return { height: Math.round(hMax * (0.35 + 0.65 * R())), hue: -1, lit: 0.22 + R() * 0.25 };
  };

  const layoutMode = o.layout || 'grid';
  if (layoutMode === 'radial') {
    // Concentric cyberpunk ring boulevards + radial avenues with tangentially rotated lots
    const ringStep = o.block * 0.72 + o.street;
    const rings = Math.max(1, o.radius + 1);
    // Central landmark spire or main industrial power relay hub
    const hubType = (zoneMode === 'industrial' && types.indexOf('RefineryCracker') >= 0)
      ? 'RefineryCracker'
      : (types.indexOf('Spire') >= 0 ? 'Spire' : types[0]);
    lots.push({
      id: id++, x: 0, z: 0, w: 24, d: 24, rot: Math.round(R() * 45),
      type: hubType,
      seed: Math.floor(R() * 1e9),
      height: Math.round((zoneMode === 'industrial' ? 78 : 165) * o.heightScale),
      hue: zoneMode === 'industrial' ? 2 : -1, detail: 1, lit: 0.35,
    });
    const nAves = 6;
    const aveAngle = (Math.PI * 2) / nAves;
    for (let ring = 1; ring <= rings; ring++) {
      const rMid = ring * ringStep;
      const depth = Math.max(12, o.block * 0.44);
      const circ = 2 * Math.PI * rMid;
      const nLots = Math.max(6, Math.round(circ / 21));
      const dAng = (Math.PI * 2) / nLots;
      for (let i = 0; i < nLots; i++) {
        if (R() > o.density) continue;
        const ang = (i + 0.5) * dAng + (ring % 2) * (dAng * 0.5);
        // Leave clear radial boulevard spokes
        const modAve = ((ang % aveAngle) + aveAngle) % aveAngle;
        const distAve = Math.min(modAve, aveAngle - modAve) * rMid;
        if (distAve < o.street * 0.58) continue;
        const w = Math.max(10, Math.min(26, dAng * rMid - 2.4));
        const d = Math.max(10, Math.min(24, depth * (0.78 + 0.34 * R())));
        const cx = Math.cos(ang) * rMid;
        const cz = Math.sin(ang) * rMid;
        const rot = Math.round(((ang * 180) / Math.PI + 90) % 360);
        const type = pickType(w, d, rMid, cx, cz);
        const hh = lotHeightAndHue(type, rMid);
        lots.push({
          id: id++, x: cx, z: cz, w, d, rot,
          type,
          seed: Math.floor(R() * 1e9),
          height: hh.height,
          hue: hh.hue, detail: detailForDist(rMid), lit: hh.lit,
        });
      }
    }
    return lots;
  }

  if (layoutMode === 'organic') {
    // Rotated neighborhood districts with winding alleys & varied orientations
    const placed = [];
    const overlaps = (cx, cz, rad) => {
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i];
        const minD = rad + p.r + 2.2;
        const dx = cx - p.x, dz = cz - p.z;
        if (dx * dx + dz * dz < minD * minD) return true;
      }
      return false;
    };
    const span = (o.radius + 0.5) * P;
    const nDistricts = Math.max(5, (o.radius * 2 + 1) * 4);
    for (let di = 0; di < nDistricts; di++) {
      const ang = (di / nDistricts) * Math.PI * 2 + (R() - 0.5) * 0.4;
      const dist = di === 0 ? 0 : (0.18 + 0.82 * Math.sqrt(R())) * span;
      const bx = Math.cos(ang) * dist;
      const bz = Math.sin(ang) * dist;
      const dRot = Math.round((R() - 0.5) * 64);
      const rad = (dRot * Math.PI) / 180;
      const ca = Math.cos(rad), sa = Math.sin(rad);
      const cols = 2 + Math.floor(R() * 2);
      const rows = 2 + Math.floor(R() * 2);
      for (let rz = 0; rz < rows; rz++) {
        for (let rx = 0; rx < cols; rx++) {
          if (R() > o.density) continue;
          const w = 11 + R() * 13;
          const d = 11 + R() * 13;
          const lx = (rx - (cols - 1) * 0.5) * 19 + (R() - 0.5) * 2.5;
          const lz = (rz - (rows - 1) * 0.5) * 19 + (R() - 0.5) * 2.5;
          const cx = bx + lx * ca + lz * sa;
          const cz = bz - lx * sa + lz * ca;
          const br = Math.hypot(w, d) * 0.5;
          if (overlaps(cx, cz, br)) continue;
          placed.push({ x: cx, z: cz, r: br });
          const cdist = Math.hypot(cx, cz);
          const type = pickType(w, d, cdist, cx, cz);
          const hh = lotHeightAndHue(type, cdist);
          lots.push({
            id: id++, x: cx, z: cz, w, d, rot: dRot + (R() < 0.25 ? 90 : 0),
            type,
            seed: Math.floor(R() * 1e9),
            height: hh.height,
            hue: hh.hue, detail: detailForDist(cdist), lit: hh.lit,
          });
        }
      }
    }
    return lots;
  }

  for (let bz = -o.radius; bz <= o.radius; bz++) {
    for (let bx = -o.radius; bx <= o.radius; bx++) {
      // block interior (inside sidewalks)
      const x0 = bx * P + o.street / 2 + o.sidewalk;
      const z0 = bz * P + o.street / 2 + o.sidewalk;
      const size = o.block - 2 * o.sidewalk;
      const rects = [];
      const indBlock = zoneMode === 'industrial' || (zoneMode === 'mixed' && hasInd && (x0 + size * 0.5) > P * 0.85);
      const subdivide = (x, z, w, d, depth) => {
        const maxLot = indBlock ? (18 + R() * 14) : (12 + R() * 16);
        if ((w <= maxLot && d <= maxLot) || depth > 5) { rects.push([x, z, w, d]); return; }
        const gap = indBlock ? 2.4 : (R() < 0.5 ? 1.5 : 0.5); // wide pipe-rack alleys in industrial blocks
        if (w >= d) {
          const t = w * (0.38 + R() * 0.24);
          subdivide(x, z, t - gap / 2, d, depth + 1);
          subdivide(x + t + gap / 2, z, w - t - gap / 2, d, depth + 1);
        } else {
          const t = d * (0.38 + R() * 0.24);
          subdivide(x, z, w, t - gap / 2, depth + 1);
          subdivide(x, z + t + gap / 2, w, d - t - gap / 2, depth + 1);
        }
      };
      subdivide(x0, z0, size, size, 0);
      for (const [x, z, w, d] of rects) {
        if (R() > o.density) continue;
        const cx = x + w / 2, cz = z + d / 2;
        const dist = Math.hypot(cx, cz);
        const type = pickType(w, d, dist, cx, cz);
        const hh = lotHeightAndHue(type, dist);
        lots.push({
          id: id++, x: cx, z: cz, w, d, rot: 0, type,
          seed: Math.floor(R() * 1e9),
          height: hh.height,
          hue: hh.hue, detail: detailForDist(dist), lit: hh.lit,
          _blk: `${bx},${bz}`,
        });
      }
    }
  }
  return lots;
}

// Deterministic per-block generator for Endless City Mode!
// Each (bx, bz) block depends ONLY on (seed, bx, bz, cityOpts) so blocks stream seamlessly
// in any direction across the infinite flat XZ plane with organic district biomes & mega-spire hubs.
export function layoutBlock(bx, bz, opts, types, typeWeights, typeDistricts, detailScale = 1) {
  const o = Object.assign({}, CITY_DEFAULTS, opts || {});
  const P = o.block + o.street;
  const bSeed = blockHash(o.seed, bx, bz);
  const R = rng(bSeed);
  const zoneMode = o.zone || 'mixed';
  const BUILTINS = { Tower: 1, Megablock: 1, Stack: 1, Spire: 1, Plaza: 1 };
  const isIndCustom = (ty) => {
    const d = typeDistricts && typeDistricts[ty];
    return Array.isArray(d) ? d.includes('industrial') : INDUSTRIAL_SET.has(ty);
  };
  const isDowntownCustom = (ty) => {
    if (BUILTINS[ty] || ty.indexOf('Holo') === 0) return false;
    const d = typeDistricts && typeDistricts[ty];
    if (Array.isArray(d) && d.length) {
      return zoneMode === 'downtown' ? d.includes('downtown') : (d.includes('downtown') || d.includes('mixed'));
    }
    return !INDUSTRIAL_SET.has(ty);
  };
  const availInd = (types || []).filter((ty) => INDUSTRIAL_SET.has(ty) || isIndCustom(ty));
  const extraIndCustom = (types || []).filter((ty) => !BUILTINS[ty] && !INDUSTRIAL_SET.has(ty) && isIndCustom(ty));
  const hasInd = availInd.length > 0;
  const downtownCustom = (types || []).filter(isDowntownCustom);

  // Large-scale 2D biome & skyline density fields (~5-block districts across the infinite plane)
  const biomeVal = blockNoise2D((o.seed ^ 0x51a7b3) >>> 0, bx * 0.19, bz * 0.19);
  const skylineVal = blockNoise2D((o.seed ^ 0x92c41d) >>> 0, bx * 0.24, bz * 0.24);
  const indBlock = hasInd && (zoneMode === 'industrial' || (zoneMode === 'mixed' && biomeVal > 0.62));
  const isCore = skylineVal > 0.62;
  const isSpireHub = skylineVal > 0.78 && !indBlock;

  const pickFrom = (table) => {
    const valid = table.filter((t) => t[1] > 0 && types.indexOf(t[0]) >= 0);
    if (!valid.length) return types[0];
    let tot = 0;
    for (const t of valid) tot += t[1];
    let r = R() * tot;
    for (const t of valid) { r -= t[1]; if (r <= 0) return t[0]; }
    return valid[0][0];
  };

  const pickType = (w, d) => {
    const big = Math.min(w, d) >= 16;
    const small = Math.min(w, d) < 12;
    if (indBlock) {
      const tbl = biomeVal > 0.78
        ? [['RefineryCracker', 4.6], ['ChemTankFarm', 3.8], ['CoolingTowerPair', big ? 3.2 : 1.3], ['PowerTurbineHall', 1.8], ['GridRelayTower', 1.6], ['Stack', 0.8]]
        : [['PowerTurbineHall', big ? 3.8 : 1.6], ['PowerSubstation', 3.8], ['GridRelayTower', 3.6], ['RefineryCracker', 2.4], ['ChemTankFarm', 2.4], ['CoolingTowerPair', 1.8], ['Stack', 1.0]];
      for (let i = 0; i < extraIndCustom.length; i++) {
        const ty = extraIndCustom[i];
        const cw = typeWeights && typeWeights[ty] !== undefined ? Number(typeWeights[ty]) : 1.5;
        if (cw > 0) tbl.push([ty, cw]);
      }
      return pickFrom(tbl);
    }
    const tbl = [
      ['Tower', isCore ? 6.0 : 3.0],
      ['Megablock', big ? 4.2 : 1.0],
      ['Stack', small ? 3.0 : isCore ? 0.35 : 1.8],
      ['Spire', isSpireHub && big ? 3.2 : (isCore && big ? 1.4 : 0.25)],
      ['Plaza', small ? 0.2 : (isCore ? 0.45 : 0.85)],
    ];
    for (let i = 0; i < downtownCustom.length; i++) {
      const ty = downtownCustom[i];
      const cw = typeWeights && typeWeights[ty] !== undefined ? Number(typeWeights[ty]) : 1.5;
      if (cw > 0) tbl.push([ty, cw]);
    }
    return pickFrom(tbl);
  };

  const lotHeightAndHue = (type) => {
    const s = o.heightScale;
    if (INDUSTRIAL_SET.has(type)) {
      if (type === 'GridRelayTower') return { height: Math.round((56 + R() * 22) * s), hue: 1, lit: 0.25 };
      if (type === 'RefineryCracker') return { height: Math.round((46 + R() * 30) * s), hue: 2, lit: 0.3 };
      if (type === 'CoolingTowerPair') return { height: Math.round((34 + R() * 18) * s), hue: 2, lit: 0.25 };
      if (type === 'PowerTurbineHall') return { height: Math.round((26 + R() * 16) * s), hue: 1, lit: 0.3 };
      if (type === 'PowerSubstation') return { height: Math.round((22 + R() * 8) * s), hue: 1, lit: 0.35 };
      if (type === 'ChemTankFarm') return { height: Math.round((20 + R() * 10) * s), hue: 2, lit: 0.3 };
    }
    const hMax = (28 + 160 * Math.pow(skylineVal, 1.85)) * s;
    return { height: Math.round(hMax * (0.38 + 0.62 * R())), hue: -1, lit: 0.22 + R() * 0.25 };
  };

  const x0 = bx * P + o.street / 2 + o.sidewalk;
  const z0 = bz * P + o.street / 2 + o.sidewalk;
  const size = o.block - 2 * o.sidewalk;
  const rects = [];
  const subdivide = (x, z, w, d, depth) => {
    const maxLot = indBlock ? (18 + R() * 14) : (13 + R() * 15);
    if ((w <= maxLot && d <= maxLot) || depth > 4 || rects.length >= 12) { rects.push([x, z, w, d]); return; }
    const gap = indBlock ? 2.4 : (R() < 0.5 ? 1.5 : 0.6);
    if (w >= d) {
      const t = w * (0.38 + R() * 0.24);
      subdivide(x, z, t - gap / 2, d, depth + 1);
      subdivide(x + t + gap / 2, z, w - t - gap / 2, d, depth + 1);
    } else {
      const t = d * (0.38 + R() * 0.24);
      subdivide(x, z, w, t - gap / 2, depth + 1);
      subdivide(x, z + t + gap / 2, w, d - t - gap / 2, depth + 1);
    }
  };
  subdivide(x0, z0, size, size, 0);

  const blkKey = `${bx},${bz}`;
  const rotBase = o.layout === 'organic' ? Math.round((blockNoise2D((o.seed ^ 0x3319) >>> 0, bx * 0.4, bz * 0.4) - 0.5) * 48) : 0;
  const lots = [];
  let localIdx = 0;
  for (const [x, z, w, d] of rects) {
    if (R() > o.density) { localIdx++; continue; }
    const cx = x + w / 2, cz = z + d / 2;
    const type = pickType(w, d);
    const hh = lotHeightAndHue(type);
    lots.push({
      id: blockLotId(bx, bz, localIdx++),
      x: cx, z: cz, w, d,
      rot: rotBase,
      type,
      seed: Math.floor(R() * 1e9),
      height: hh.height,
      hue: hh.hue,
      detail: detailScale,
      lit: hh.lit,
      _blk: blkKey,
    });
  }
  return lots;
}

// Order-independent 53-bit integer signature of a block's building envelopes so cached
// endless blocks can skip redundant SpatialContext registration and queryBox work safely.
function lotEnvelopeHash(lot) {
  let h = ((lot.id | 0) ^ 0x9e3779b9) >>> 0;
  h = hashMix(h, Math.round(lot.x * 4) | 0);
  h = hashMix(h, Math.round(lot.z * 4) | 0);
  h = hashMix(h, Math.round(lot.w * 4) | 0);
  h = hashMix(h, Math.round(lot.d * 4) | 0);
  h = hashMix(h, Math.round((lot.rot || 0) * 16) | 0);
  h = hashMix(h, Math.round(Math.max(10, lot.height || 30) * 4) | 0);
  return h >>> 0;
}

function packBlockSig(sum, xor, count) {
  return (sum >>> 0) * 2097152 + (((xor ^ Math.imul(count, 2654435761)) >>> 11) & 0x1FFFFF);
}

// ---------------------------------------------------------------- scene
export class Scene {
  constructor() {
    this.grammar = null;
    this.lots = [];
    this.cache = new Map(); // lotId -> {key, baseKey, endlessBlk, endlessBlkSig, prims, lights, anchors, bounds}
    this.warnings = [];
    this.cableSeed = 7;
    this.paint = new PaintLayer();
    this.paintCache = new Map(); // chunk key -> {ver, prims, lights}
    this.bridgeCache = null;
    this.cableCache = null;
    this.endlessMode = false;
  }

  setGrammar(g) {
    this.grammar = g;
    this.cache.clear();
    this.paintCache.clear();
    this.bridgeCache = null;
    this.cableCache = null;
    this.endlessMode = false;
  }

  // Pre-warm a single block's lots into `this.cache` using strictly block-local SpatialContext
  // so time-sliced background streaming hits 100% cache reuse when the block enters the active window!
  prewarmBlock(lots, maxCount = 999) {
    if (!this.grammar || !lots || !lots.length) return 0;
    let bSum = 0, bXor = 0;
    for (let i = 0; i < lots.length; i++) {
      const h = lotEnvelopeHash(lots[i]);
      bSum = (bSum + h) >>> 0;
      bXor = (bXor ^ h) >>> 0;
    }
    const blkSig = packBlockSig(bSum, bXor, lots.length);
    const blk = lots[0]._blk || '';
    // Fast skip: if every lot in this block is already cached for this exact block envelope, skip SpatialContext completely!
    let anyMissing = false;
    for (let i = 0; i < lots.length; i++) {
      const lot = lots[i];
      const hit = this.cache.get(lot.id);
      if (!hit || hit.endlessBlk !== blk || hit.endlessBlkSig !== blkSig || hit.baseKey !== this.lotBaseKey(lot)) {
        anyMissing = true;
        break;
      }
    }
    if (!anyMissing) return 0;

    const ctx = new SpatialContext(12);
    const lotBoxes = new Map();
    for (let i = 0; i < lots.length; i++) {
      const lot = lots[i];
      const yaw = (lot.rot || 0) * Math.PI / 180;
      const h = Math.max(10, lot.height || 30);
      lotBoxes.set(lot.id, ctx.registerOriented([lot.x, h * 0.5, lot.z], [lot.w * 0.5, h * 0.5, lot.d * 0.5], yaw, 'building', lot.id));
    }
    let built = 0;
    for (let i = 0; i < lots.length && built < maxCount; i++) {
      const lot = lots[i];
      const baseKey = this.lotBaseKey(lot);
      const hit = this.cache.get(lot.id);
      if (hit && hit.endlessBlk === blk && hit.endlessBlkSig === blkSig && hit.baseKey === baseKey) continue;
      const lb = lotBoxes.get(lot.id);
      const pad = 5;
      const nearHits = ctx.queryBox({
        minX: lb.minX - pad, maxX: lb.maxX + pad,
        minY: 0, maxY: lb.maxY + pad,
        minZ: lb.minZ - pad, maxZ: lb.maxZ + pad,
      }, 'building', lot.id);
      let envKey = '';
      for (let j = 0; j < nearHits.length; j++) {
        const nh = nearHits[j];
        envKey += nh.owner + ':' + Math.round(nh.minX) + ',' + Math.round(nh.minZ) + ';';
      }
      const key = `${baseKey}|${envKey}`;
      if (hit && hit.key === key) {
        hit.baseKey = baseKey;
        hit.endlessBlk = blk;
        hit.endlessBlkSig = blkSig;
        continue;
      }
      this.buildLot(lot, ctx, envKey, blk, blkSig, baseKey);
      built++;
    }
    return built;
  }

  lotBaseKey(lot) {
    return `${lot.x}|${lot.z}|${lot.w}|${lot.d}|${lot.rot}|${lot.type}|${lot.seed}|${lot.height}|${lot.hue}|${lot.detail}|${lot.lit}`;
  }

  lotKey(lot, envKey) {
    return `${lot.x}|${lot.z}|${lot.w}|${lot.d}|${lot.rot}|${lot.type}|${lot.seed}|${lot.height}|${lot.hue}|${lot.detail}|${lot.lit}|${envKey || ''}`;
  }

  buildLot(lot, ctx, envKey, endlessBlk, endlessBlkSig, preBaseKey) {
    if (lot.damagedPrims) {
      const key = 'dmg:' + (lot.dmgVer || 0);
      const hit = this.cache.get(lot.id);
      if (hit && hit.key === key) return hit;
      let maxY = 0;
      for (const p of lot.damagedPrims) {
        if (p.op === 1) continue;
        const top = p.type === PRIM.seg ? Math.max(p.a[1], p.b[1]) + (p.r || 0.08) : p.c[1] + p.h[1];
        if (top > maxY) maxY = top;
      }
      const res = {
        key,
        baseKey: null,
        endlessBlk: null,
        endlessBlkSig: -1,
        prims: lot.damagedPrims,
        lights: lot.damagedLights || [],
        anchors: [],
        sockets: [],
        maxY,
        warnings: [],
        truncated: false,
      };
      this.cache.set(lot.id, res);
      return res;
    }
    const baseKey = preBaseKey !== undefined ? preBaseKey : this.lotBaseKey(lot);
    const key = `${baseKey}|${envKey || ''}`;
    const hit = this.cache.get(lot.id);
    if (hit && hit.key === key) {
      if (endlessBlk) {
        hit.baseKey = baseKey;
        hit.endlessBlk = endlessBlk;
        hit.endlessBlkSig = endlessBlkSig;
      }
      return hit;
    }
    this.grammar.warnings = [];
    let em;
    try {
      em = this.grammar.run(lot, 'Lot', 5000, ctx);
    } catch (e) {
      em = { prims: [], lights: [], anchors: [], truncated: false };
      this.grammar.warnings.push('lot ' + lot.id + ': ' + e.message);
    }
    let maxY = 0;
    for (const p of em.prims) {
      const top = p.type === PRIM.seg ? Math.max(p.a[1], p.b[1]) + p.r : p.c[1] + p.h[1];
      if (p.op === 0 && top > maxY) maxY = top;
    }
    const res = {
      key,
      baseKey,
      endlessBlk: endlessBlk || null,
      endlessBlkSig: endlessBlk ? endlessBlkSig : -1,
      prims: em.prims, lights: em.lights, anchors: em.anchors, sockets: em.sockets || [], maxY,
      warnings: this.grammar.warnings.slice(), truncated: em.truncated,
    };
    this.cache.set(lot.id, res);
    return res;
  }

  // Assemble everything into flat prim/light arrays. Order matters for CSG:
  // lots, painted chunks, cables, then bridges (whose door carves must cut
  // through whatever they land on).
  assemble() {
    const prims = [], lights = [], anchors = [], allSockets = [];
    const warnings = new Set();
    const live = new Set();
    const sig = [];
    const lots = this.lots;

    if (this.endlessMode) {
      // Fast path for Endless Mode: compute per-block envelope signatures first and reuse
      // cached lots directly without constructing SpatialContext or calling ctx.queryBox
      // whenever a block's lot envelopes are unchanged.
      const blkStats = new Map(); // blk -> { sum, xor, count, sig, dirty }
      for (let i = 0; i < lots.length; i++) {
        const lot = lots[i];
        live.add(lot.id);
        const blk = lot._blk;
        if (!blk) continue;
        const h = lotEnvelopeHash(lot);
        let st = blkStats.get(blk);
        if (!st) {
          st = { sum: h, xor: h, count: 1, sig: 0, dirty: false };
          blkStats.set(blk, st);
        } else {
          st.sum = (st.sum + h) >>> 0;
          st.xor = (st.xor ^ h) >>> 0;
          st.count++;
        }
      }
      for (const st of blkStats.values()) {
        st.sig = packBlockSig(st.sum, st.xor, st.count);
      }

      const results = new Array(lots.length);
      let missCount = 0;
      let hasUnblockedMiss = false;
      for (let i = 0; i < lots.length; i++) {
        const lot = lots[i];
        if (lot.damagedPrims) {
          results[i] = this.buildLot(lot, null, '');
          continue;
        }
        const blk = lot._blk;
        if (blk) {
          const st = blkStats.get(blk);
          const hit = this.cache.get(lot.id);
          if (hit && hit.endlessBlk === blk && hit.endlessBlkSig === st.sig && hit.baseKey === this.lotBaseKey(lot)) {
            results[i] = hit;
            continue;
          }
          st.dirty = true;
        } else {
          hasUnblockedMiss = true;
        }
        missCount++;
      }

      if (missCount > 0) {
        const ctx = new SpatialContext(12);
        const lotBoxes = new Map();
        const blkOfId = new Map();
        for (let i = 0; i < lots.length; i++) {
          const lot = lots[i];
          const blk = lot._blk || '';
          const st = blk ? blkStats.get(blk) : null;
          if (!hasUnblockedMiss && (!st || !st.dirty)) continue;
          const yaw = (lot.rot || 0) * Math.PI / 180;
          const h = Math.max(10, lot.height || 30);
          const box = ctx.registerOriented([lot.x, h * 0.5, lot.z], [lot.w * 0.5, h * 0.5, lot.d * 0.5], yaw, 'building', lot.id);
          lotBoxes.set(lot.id, box);
          blkOfId.set(lot.id, blk);
        }
        for (let i = 0; i < lots.length; i++) {
          if (results[i]) continue;
          const lot = lots[i];
          const lb = lotBoxes.get(lot.id);
          const pad = 5;
          const nearHits = ctx.queryBox({
            minX: lb.minX - pad, maxX: lb.maxX + pad,
            minY: 0, maxY: lb.maxY + pad,
            minZ: lb.minZ - pad, maxZ: lb.maxZ + pad,
          }, 'building', lot.id);
          const myBlk = lot._blk || '';
          let envKey = '';
          for (let j = 0; j < nearHits.length; j++) {
            const nh = nearHits[j];
            if (blkOfId.get(nh.owner) !== myBlk) continue;
            envKey += nh.owner + ':' + Math.round(nh.minX) + ',' + Math.round(nh.minZ) + ';';
          }
          const st = myBlk ? blkStats.get(myBlk) : null;
          results[i] = this.buildLot(lot, ctx, envKey, myBlk || null, st ? st.sig : -1);
        }
      }

      for (let i = 0; i < lots.length; i++) {
        const lot = lots[i];
        const r = results[i];
        lot.maxY = r.maxY;
        sig.push(lot.id + r.key);
        for (const p of r.prims) prims.push(p);
        for (const l of r.lights) lights.push(l);
        for (const a of r.anchors) anchors.push({ p: a, lot: lot.id });
        if (r.sockets) for (const sk of r.sockets) allSockets.push({ sk, lot: lot.id });
        for (const w of r.warnings) warnings.add(w);
        if (r.truncated) warnings.add('lot ' + lot.id + ' hit the primitive budget');
      }
    } else {
      // Static city mode: shared SpatialContext across all lots
      const ctx = new SpatialContext(12);
      const lotBoxes = new Map();
      for (const lot of lots) {
        const yaw = (lot.rot || 0) * Math.PI / 180;
        const h = Math.max(10, lot.height || 30);
        const box = ctx.registerOriented([lot.x, h * 0.5, lot.z], [lot.w * 0.5, h * 0.5, lot.d * 0.5], yaw, 'building', lot.id);
        lotBoxes.set(lot.id, box);
      }
      for (const lot of lots) {
        live.add(lot.id);
        const lb = lotBoxes.get(lot.id);
        const pad = 5;
        const nearHits = ctx.queryBox({
          minX: lb.minX - pad, maxX: lb.maxX + pad,
          minY: 0, maxY: lb.maxY + pad,
          minZ: lb.minZ - pad, maxZ: lb.maxZ + pad,
        }, 'building', lot.id);
        let envKey = '';
        for (let i = 0; i < nearHits.length; i++) {
          const nh = nearHits[i];
          envKey += nh.owner + ':' + Math.round(nh.minX) + ',' + Math.round(nh.minZ) + ';';
        }
        const r = this.buildLot(lot, ctx, envKey);
        lot.maxY = r.maxY;
        sig.push(lot.id + r.key);
        for (const p of r.prims) prims.push(p);
        for (const l of r.lights) lights.push(l);
        for (const a of r.anchors) anchors.push({ p: a, lot: lot.id });
        if (r.sockets) for (const sk of r.sockets) allSockets.push({ sk, lot: lot.id });
        for (const w of r.warnings) warnings.add(w);
        if (r.truncated) warnings.add('lot ' + lot.id + ' hit the primitive budget');
      }
    }
    // Keep a generous LRU cache margin (up to +900 inactive lots) so pre-warmed frontier blocks
    // and recently-visited Endless City blocks stay hot in RAM at 0 ms grammar cost!
    if (this.cache.size > live.size + 900) {
      for (const k of Array.from(this.cache.keys())) {
        if (!live.has(k)) {
          this.cache.delete(k);
          if (this.cache.size <= live.size + 650) break;
        }
      }
    }

    // painted structures, cached per chunk version
    const g = this.grammar;
    for (const [k, ch] of this.paint.chunks) {
      if (!ch.keys.size) { this.paintCache.delete(k); continue; }
      let r = this.paintCache.get(k);
      if (!r || r.ver !== ch.ver) {
        g.warnings = [];
        const em = generateChunk(this.paint, ch, g);
        r = { ver: ch.ver, prims: em.prims, lights: em.lights, warnings: g.warnings.slice() };
        this.paintCache.set(k, r);
      }
      for (const p of r.prims) prims.push(p);
      for (const l of r.lights) lights.push(l);
      for (const w of r.warnings) warnings.add(w);
    }
    for (const k of Array.from(this.paintCache.keys())) if (!this.paint.chunks.has(k)) this.paintCache.delete(k);

    // cables & cross-lot industrial socket links (HV powerlines, overhead pipe racks, conduits)
    const sigKey = sig.join(';');
    if (!this.cableCache || this.cableCache.key !== sigKey) {
      const cp = [];
      const cl = [];
      this.addCables(anchors, cp);
      this.addSocketLinks(allSockets, cp, cl);
      this.cableCache = { key: sigKey, prims: cp, lights: cl };
    }
    for (const p of this.cableCache.prims) prims.push(p);
    if (this.cableCache.lights) for (const l of this.cableCache.lights) lights.push(l);

    if (!this.bridgeCache || this.bridgeCache.ver !== this.paint.bridgeVer) {
      g.warnings = [];
      const em = generateBridges(this.paint, g);
      this.bridgeCache = { ver: this.paint.bridgeVer, prims: em.prims, lights: em.lights, warnings: g.warnings.slice() };
    }
    for (const p of this.bridgeCache.prims) prims.push(p);
    for (const l of this.bridgeCache.lights) lights.push(l);
    for (const w of this.bridgeCache.warnings) warnings.add(w);

    this.warnings = Array.from(warnings);
    return { prims, lights };
  }

  addCables(anchors, prims) {
    if (!anchors || anchors.length < 2) return;
    const used = new Set();
    const cableColor = parseColor('#0a0a0c');
    // O(N) spatial hash bucket (36m cells) so mega-cities & endless streaming link cables in <1 ms!
    const CS = 36;
    const buckets = new Map();
    for (let i = 0; i < anchors.length; i++) {
      const p = anchors[i].p;
      const k = `${Math.floor(p[0] / CS)},${Math.floor(p[2] / CS)}`;
      let arr = buckets.get(k);
      if (!arr) { arr = []; buckets.set(k, arr); }
      arr.push(i);
    }
    let count = 0;
    const maxCables = this.endlessMode ? 150 : 300;
    for (let i = 0; i < anchors.length && count < maxCables; i++) {
      const A = anchors[i];
      const bx = Math.floor(A.p[0] / CS), bz = Math.floor(A.p[2] / CS);
      let best = -1, bestD = 34;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const arr = buckets.get(`${bx + dx},${bz + dz}`);
          if (!arr) continue;
          for (let ai = 0; ai < arr.length; ai++) {
            const j = arr[ai];
            if (j === i || anchors[j].lot === A.lot) continue;
            const B = anchors[j];
            const ddx = B.p[0] - A.p[0], ddz = B.p[2] - A.p[2], ddy = B.p[1] - A.p[1];
            const d = Math.hypot(ddx, ddz);
            if (d < 6 || d > bestD || Math.abs(ddy) > d * 0.6) continue;
            const key = i < j ? i + ':' + j : j + ':' + i;
            if (used.has(key)) continue;
            bestD = d; best = j;
          }
        }
      }
      if (best < 0) continue;
      if (hashMix(this.cableSeed, i) / 4294967296 > 0.55) continue;
      used.add(i < best ? i + ':' + best : best + ':' + i);
      const a = A.p, b = anchors[best].p;
      const sag = bestD * 0.12;
      const N = 6;
      let prev = a;
      for (let k = 1; k <= N; k++) {
        const t = k / N;
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
        prims.push({ type: PRIM.seg, a: prev, b: p, r: 0.06, mat: MATERIALS.dark, op: 0, color: cableColor, emit: 0, p0: 0, p1: 0, k: 0, lot: 0 });
        prev = p;
      }
      count++;
    }
  }

  // Automatically link typed industrial sockets across neighboring city lots:
  //   power_line  -> triple sagging high-voltage transmission lines + glowing insulator tips
  //   pipe_port   -> elevated overhead industrial pipe bridges + steel flange collars
  //   cable_port  -> bundled sagging industrial conduit cables
  addSocketLinks(entries, prims, lights) {
    if (!entries || entries.length < 2) return;
    const hasTag = (sk, tag) => sk.name === tag || (sk.tags && sk.tags.indexOf(tag) >= 0);
    const hvColor = parseColor('#0d1218');
    const pipeColor = parseColor('#5e4e44');
    const pipeRetColor = parseColor('#424a54');
    const flangeColor = parseColor('#2f353f');
    const cyanGlow = parseColor('#05d9e8');
    const amberGlow = parseColor('#ff9e00');

    const linkGroup = (tag, minD, maxD, maxLinks, kind) => {
      const list = entries.filter((e) => hasTag(e.sk, tag));
      if (list.length < 2) return;
      const usedPairs = new Set();
      const degree = new Int32Array(list.length);
      const CS = Math.max(24, maxD);
      const buckets = new Map();
      for (let i = 0; i < list.length; i++) {
        const p = list[i].sk.pos;
        const k = `${Math.floor(p[0] / CS)},${Math.floor(p[2] / CS)}`;
        let arr = buckets.get(k);
        if (!arr) { arr = []; buckets.set(k, arr); }
        arr.push(i);
      }
      let count = 0;
      for (let i = 0; i < list.length && count < maxLinks; i++) {
        if (degree[i] >= 3) continue;
        const A = list[i];
        const bx = Math.floor(A.sk.pos[0] / CS), bz = Math.floor(A.sk.pos[2] / CS);
        let best = -1, bestD = maxD;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const arr = buckets.get(`${bx + dx},${bz + dz}`);
            if (!arr) continue;
            for (let ai = 0; ai < arr.length; ai++) {
              const j = arr[ai];
              if (j <= i || degree[j] >= 3 || list[j].lot === A.lot) continue;
              const B = list[j];
              const ddx = B.sk.pos[0] - A.sk.pos[0];
              const ddy = B.sk.pos[1] - A.sk.pos[1];
              const ddz = B.sk.pos[2] - A.sk.pos[2];
              const d = Math.hypot(ddx, ddz);
              if (d < minD || d > bestD || Math.abs(ddy) > d * 0.85 + 8) continue;
              const pk = i + ':' + j;
              if (usedPairs.has(pk)) continue;
              bestD = d; best = j;
            }
          }
        }
        if (best < 0) continue;
        usedPairs.add(i + ':' + best);
        degree[i]++; degree[best]++;
        count++;
        const a = A.sk.pos, b = list[best].sk.pos;
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const hl = Math.hypot(dx, dz) || 1;
        const px = -dz / hl, pz = dx / hl;

        if (kind === 'hv') {
          // 3 parallel sagging high-voltage conductors
          const segs = 6;
          const sag = Math.min(8.5, bestD * 0.11);
          for (const off of [-0.75, 0, 0.75]) {
            let prev = [a[0] + px * off, a[1], a[2] + pz * off];
            for (let k = 1; k <= segs; k++) {
              const t = k / segs;
              const p = [
                a[0] + (b[0] - a[0]) * t + px * off,
                a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t),
                a[2] + (b[2] - a[2]) * t + pz * off,
              ];
              prims.push({ type: PRIM.seg, a: prev, b: p, r: 0.065, mat: MATERIALS.dark, op: 0, color: hvColor, emit: 0, p0: 0, p1: 0, k: 0, lot: 0 });
              prev = p;
            }
          }
          // Glowing cyan HV insulator corona markers at endpoints
          prims.push({ type: PRIM.sphere, c: [a[0], a[1], a[2]], h: [0.22, 0.22, 0.22], yaw: 0, mat: MATERIALS.neon, op: 0, color: cyanGlow, emit: 4.0, p0: 0, p1: 0, k: 0, round: 0, lot: 0 });
          prims.push({ type: PRIM.sphere, c: [b[0], b[1], b[2]], h: [0.22, 0.22, 0.22], yaw: 0, mat: MATERIALS.neon, op: 0, color: cyanGlow, emit: 4.0, p0: 0, p1: 0, k: 0, round: 0, lot: 0 });
        } else if (kind === 'pipe') {
          // Elevated double industrial pipe rack bridging straight across street/alley!
          const topY = Math.max(a[1], b[1], 7.5);
          const aUp = [a[0], topY, a[2]];
          const bUp = [b[0], topY, b[2]];
          if (Math.abs(topY - a[1]) > 0.5) prims.push({ type: PRIM.seg, a, b: aUp, r: 0.24, mat: MATERIALS.metal, op: 0, color: pipeColor, emit: 0, p0: 0, p1: 13, k: 0, lot: 0 });
          if (Math.abs(topY - b[1]) > 0.5) prims.push({ type: PRIM.seg, a: b, b: bUp, r: 0.24, mat: MATERIALS.metal, op: 0, color: pipeColor, emit: 0, p0: 0, p1: 13, k: 0, lot: 0 });
          // Main pressure pipe + companion return pipe
          prims.push({ type: PRIM.seg, a: aUp, b: bUp, r: 0.26, mat: MATERIALS.metal, op: 0, color: pipeColor, emit: 0, p0: 0, p1: 13, k: 0, lot: 0 });
          prims.push({
            type: PRIM.seg,
            a: [aUp[0] + px * 0.65, topY - 0.28, aUp[2] + pz * 0.65],
            b: [bUp[0] + px * 0.65, topY - 0.28, bUp[2] + pz * 0.65],
            r: 0.16, mat: MATERIALS.metal, op: 0, color: pipeRetColor, emit: 0, p0: 0, p1: 10, k: 0, lot: 0,
          });
          // Periodic flange collars & mid-span amber beacon
          const nFl = Math.max(2, Math.min(5, Math.floor(bestD / 7)));
          for (let f = 1; f < nFl; f++) {
            const t = f / nFl;
            const fx = aUp[0] + (bUp[0] - aUp[0]) * t;
            const fz = aUp[2] + (bUp[2] - aUp[2]) * t;
            prims.push({ type: PRIM.sphere, c: [fx, topY, fz], h: [0.38, 0.38, 0.38], yaw: 0, mat: MATERIALS.metal, op: 0, color: flangeColor, emit: 0, p0: 0, p1: 10, k: 0, round: 0, lot: 0 });
          }
          const mx = 0.5 * (aUp[0] + bUp[0]), mz = 0.5 * (aUp[2] + bUp[2]);
          prims.push({ type: PRIM.sphere, c: [mx, topY + 0.35, mz], h: [0.16, 0.16, 0.16], yaw: 0, mat: MATERIALS.neon, op: 0, color: amberGlow, emit: 3.6, p0: 0, p1: 0, k: 0, round: 0, lot: 0 });
          if (lights && count <= 14) lights.push({ p: [mx, topY + 0.4, mz], r: 10, color: amberGlow, i: 0.55 });
        } else {
          // Bundled sagging conduit cable
          const segs = 5;
          const sag = Math.min(4.5, bestD * 0.12);
          let prev = a;
          for (let k = 1; k <= segs; k++) {
            const t = k / segs;
            const p = [
              a[0] + (b[0] - a[0]) * t,
              a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t),
              a[2] + (b[2] - a[2]) * t,
            ];
            prims.push({ type: PRIM.seg, a: prev, b: p, r: 0.08, mat: MATERIALS.dark, op: 0, color: hvColor, emit: 0, p0: 0, p1: 0, k: 0, lot: 0 });
            prev = p;
          }
        }
      }
    };

    linkGroup('power_line', 8, 86, 180, 'hv');
    linkGroup('pipe_port', 4, 54, 150, 'pipe');
    linkGroup('cable_port', 4, 38, 120, 'cable');
  }
}
