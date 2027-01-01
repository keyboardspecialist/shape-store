// Living cyberpunk city simulation:
//   - Animated walking pedestrians (actor type 0) patrolling sidewalks,
//     turning at intersections, panicking & sprinting from blasts, and getting
//     launched by shockwaves/singularities.
//   - Driving cyberpunk cars (actor type 8, shape 12, mat 10) cruising right-hand
//     avenue lanes with headlights/taillights that flip into full 3D rigid-body
//     physics & explode when blasted or when craters open beneath them.
//   - Interactive physics street props (trash cans, neon benches, vending
//     machines, explosive barrels, cargo crates, cyber kiosks, bio-pods) with
//     gravity, quaternion tumble, rooftop/crater collision, prop-to-prop bumping,
//     and barrel chain-explosions.

export const LIFE_TOOLS = [
  {
    id: 'people',
    label: 'people',
    key: 'P',
    hint: 'click/drag on sidewalks or streets to spawn walking cyberpunk pedestrians',
  },
  {
    id: 'cars',
    label: 'cars',
    key: 'K',
    hint: 'click on streets to spawn driving neon cars (or rooftops for parked physics cars)',
  },
  {
    id: 'flyers',
    label: 'flyers',
    key: 'L',
    hint: 'click sky, roofs, or streets to launch flying cyberpunk spinners into aerial skyways',
  },
  {
    id: 'props',
    label: 'props',
    key: 'O',
    hint: 'click/drag to drop physics street props (trash cans, benches, vending machines, explosive barrels...)',
  },
];

export const LIFE_TOOL_IDS = LIFE_TOOLS.map((t) => t.id);

export const PROP_KINDS = [
  'mix', 'trash', 'bench', 'vending', 'barrel', 'crate', 'kiosk', 'biopod', 'car',
];

const NEON_COLORS = [
  [0.05, 0.92, 1.0],
  [1.0, 0.16, 0.48],
  [1.0, 0.68, 0.08],
  [0.72, 0.16, 1.0],
  [0.24, 1.0, 0.36],
  [1.0, 0.92, 0.22],
  [0.12, 0.55, 1.0],
  [1.0, 0.28, 0.85],
];

const CAR_COLORS = [
  [0.95, 0.12, 0.36],
  [0.06, 0.82, 0.95],
  [0.95, 0.62, 0.06],
  [0.65, 0.15, 0.95],
  [0.82, 0.86, 0.92],
  [0.16, 0.92, 0.45],
  [0.18, 0.22, 0.3],
];

const PROP_SPECS = {
  trash:   { shape: 13, mat: 11, h: [0.42, 0.62, 0.42], mass: 1.2, em: 1.2 },
  bench:   { shape: 14, mat: 12, h: [1.35, 0.5, 0.46],  mass: 2.2, em: 1.3 },
  vending: { shape: 15, mat: 13, h: [0.72, 1.25, 0.55], mass: 4.5, em: 1.5 },
  barrel:  { shape: 1,  mat: 3,  h: [0.46, 0.68, 0.46], mass: 1.8, em: 2.2, explosive: true },
  crate:   { shape: 0,  mat: 0,  h: [0.75, 0.62, 0.75], mass: 2.4, em: 0.0 },
  kiosk:   { shape: 4,  mat: 7,  h: [0.68, 1.12, 0.52], mass: 3.4, em: 2.0 },
  biopod:  { shape: 2,  mat: 4,  h: [0.48, 0.88, 0.48], mass: 2.0, em: 2.2 },
  car:     { shape: 12, mat: 10, h: [1.1, 0.76, 2.45],  mass: 11.0, em: 1.4, isCar: true },
};

const MIX_POOL = ['trash', 'bench', 'vending', 'barrel', 'crate', 'kiosk', 'biopod'];

function rand(a, b) { return a + Math.random() * (b - a); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

const FLYER_COLORS = [
  [0.06, 0.88, 1.0],
  [1.0, 0.14, 0.44],
  [1.0, 0.62, 0.08],
  [0.72, 0.22, 1.0],
  [0.84, 0.90, 0.96],
  [0.14, 0.94, 0.56],
  [0.24, 0.30, 0.40],
];

const FLYER_TIERS = [20, 30, 42, 56, 72, 92, 114];
const FLYER_X_ALT_OFFSET = 4.5; // vertical separation between X and Z sky-corridors

const LIGHT_FLYER_HEAD = [0.86, 0.96, 1.0];
const LIGHT_FLYER_TAIL = [1.0, 0.10, 0.22];
const LIGHT_PATROL_RED = [1.0, 0.1, 0.2];
const LIGHT_PATROL_BLUE = [0.1, 0.45, 1.0];
const LIGHT_CAR_HEAD = [0.82, 0.94, 1.0];
const LIGHT_CAR_TAIL = [1.0, 0.1, 0.25];

function quatFromYaw(yaw) {
  const h = yaw * 0.5;
  return [0, Math.sin(h), 0, Math.cos(h)];
}

function quatFromYawInto(out, yaw) {
  const h = yaw * 0.5;
  out[0] = 0; out[1] = Math.sin(h); out[2] = 0; out[3] = Math.cos(h);
  return out;
}

// Write quaternion qY(yaw) * qX(pitch) * qZ(roll) in-place (zero allocation)
function quatFromYPRInto(out, yaw, pitch, roll) {
  const cy = Math.cos(yaw * 0.5), sy = Math.sin(yaw * 0.5);
  const cp = Math.cos(pitch * 0.5), sp = Math.sin(pitch * 0.5);
  const cr = Math.cos(roll * 0.5), sr = Math.sin(roll * 0.5);
  out[0] = cy * sp * cr + sy * cp * sr;
  out[1] = sy * cp * cr - cy * sp * sr;
  out[2] = cy * cp * sr - sy * sp * cr;
  out[3] = cy * cp * cr + sy * sp * sr;
  return out;
}

// Build quaternion qY(yaw) * qX(pitch) * qZ(roll) for flying car attitude
function quatFromYPR(yaw, pitch, roll) {
  return quatFromYPRInto([0, 0, 0, 1], yaw, pitch, roll);
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function snapToSkyLane(x, y, z, city, forcedAxis = null) {
  const P = city.block + city.street;
  const laneOff = city.street * 0.28;
  const kx = Math.round(x / P);
  const kz = Math.round(z / P);
  const dx = Math.abs(x - kx * P);
  const dz = Math.abs(z - kz * P);
  const axis = forcedAxis || (dx <= dz ? 'z' : 'x');
  // Pick closest altitude tier (minimum ~20m so flyers clear ground props/lamps)
  const wantY = clamp(y, 18, 128);
  let tierIdx = 0, bestD = 1e9;
  for (let i = 0; i < FLYER_TIERS.length; i++) {
    const d = Math.abs(FLYER_TIERS[i] - wantY);
    if (d < bestD) { bestD = d; tierIdx = i; }
  }
  const alt = FLYER_TIERS[tierIdx] + (axis === 'x' ? FLYER_X_ALT_OFFSET : 0);
  if (axis === 'z') {
    const dir = x <= kx * P ? 1 : -1;
    const laneCoord = kx * P - dir * laneOff;
    return { axis: 'z', dir, laneCoord, x: laneCoord, y: alt, z, tierIdx, yaw: dir > 0 ? 0 : Math.PI };
  }
  const dir = z >= kz * P ? 1 : -1;
  const laneCoord = kz * P + dir * laneOff;
  return { axis: 'x', dir, laneCoord, x, y: alt, z: laneCoord, tierIdx, yaw: dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5 };
}

function integrateQuat(q, wx, wy, wz, dt) {
  const [x, y, z, w] = q;
  const hx = 0.5 * dt * (wx * w + wy * z - wz * y);
  const hy = 0.5 * dt * (wy * w + wz * x - wx * z);
  const hz = 0.5 * dt * (wz * w + wx * y - wy * x);
  const hw = 0.5 * dt * (-wx * x - wy * y - wz * z);
  const nx = x + hx, ny = y + hy, nz = z + hz, nw = w + hw;
  const inv = 1 / (Math.hypot(nx, ny, nz, nw) || 1);
  q[0] = nx * inv; q[1] = ny * inv; q[2] = nz * inv; q[3] = nw * inv;
}

// Compute nearest road lane (axis 'x' or 'z', dir ±1, exact lane coordinate)
function snapToLane(x, z, city) {
  const P = city.block + city.street;
  const laneOff = city.street * 0.24;
  const kx = Math.round(x / P);
  const kz = Math.round(z / P);
  const dx = Math.abs(x - kx * P);
  const dz = Math.abs(z - kz * P);
  if (dx <= dz) {
    // Driving along Z avenue (right-hand traffic: +Z drives on -X side, -Z on +X side)
    const dir = x <= kx * P ? 1 : -1;
    return { axis: 'z', dir, x: kx * P - dir * laneOff, z, yaw: dir > 0 ? 0 : Math.PI };
  }
  const dir = z >= kz * P ? 1 : -1;
  return { axis: 'x', dir, x, z: kz * P + dir * laneOff, yaw: dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5 };
}

// Compute nearest sidewalk corridor for pedestrians
function snapToSidewalk(x, z, city) {
  const P = city.block + city.street;
  const sideOff = city.street * 0.5 + city.sidewalk * 0.5;
  const kx = Math.round(x / P);
  const kz = Math.round(z / P);
  const dx = Math.abs(x - kx * P);
  const dz = Math.abs(z - kz * P);
  const dir = Math.random() < 0.5 ? 1 : -1;
  if (dx <= dz) {
    const side = x >= kx * P ? 1 : -1;
    return {
      axis: 'z', dir, side,
      x: kx * P + side * sideOff + rand(-0.6, 0.6),
      z,
      yaw: dir > 0 ? 0 : Math.PI,
    };
  }
  const side = z >= kz * P ? 1 : -1;
  return {
    axis: 'x', dir, side,
    x,
    z: kz * P + side * sideOff + rand(-0.6, 0.6),
    yaw: dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
  };
}

function cityBounds(city, anchor = null) {
  const P = Math.max(8, (city.block || 40) + (city.street || 12));
  const endless = !!city.endless;
  const R = endless ? Math.max(4, Math.min(7, city.radius || 5)) : Math.max(1, city.radius || 3);
  const cbx = endless && anchor ? Math.round(anchor[0] / P) : 0;
  const cbz = endless && anchor ? Math.round(anchor[2] / P) : 0;
  const cx = cbx * P;
  const cz = cbz * P;
  const bound = (R + 0.55) * P;
  const skyBound = (R + 0.72) * P;
  return {
    P, R, endless, cbx, cbz, cx, cz, bound, skyBound,
    minX: cx - bound, maxX: cx + bound,
    minZ: cz - bound, maxZ: cz + bound,
    skyMinX: cx - skyBound, skyMaxX: cx + skyBound,
    skyMinZ: cz - skyBound, skyMaxZ: cz + skyBound,
  };
}

export class CityLifeSim {
  constructor(opts = {}) {
    this.onExplode = opts.onExplode || null;
    this.people = []; // walking / panicking / launched pedestrians
    this.props = [];  // driving cars + physics street props
    this.flyers = []; // flying cyberpunk spinners / shuttles / patrol cars
    this.skyTraffic = 36;
    this._skyRespawnT = 0;
    this.propKind = 'mix';
  }

  clear(keepSkyTarget = false) {
    this.people.length = 0;
    this.props.length = 0;
    this.flyers.length = 0;
    if (!keepSkyTarget) this.skyTraffic = 0;
  }

  hasActive() {
    return this.people.length > 0 || this.props.length > 0 || this.flyers.length > 0;
  }

  countSummary() {
    let cars = 0;
    for (const p of this.props) if (p.isCar) cars++;
    return { people: this.people.length, cars, flyers: this.flyers.length, props: this.props.length - cars };
  }

  // ------------------------------------------------------------------ spawning
  spawnPerson(pos, city) {
    const maxPeople = 56;
    if (this.people.length >= maxPeople) this.people.shift();
    const onStreet = pos[1] < 1.2;
    const lane = onStreet ? snapToSidewalk(pos[0], pos[2], city) : {
      axis: Math.random() < 0.5 ? 'x' : 'z',
      dir: Math.random() < 0.5 ? 1 : -1,
      side: 1,
      x: pos[0],
      z: pos[2],
      yaw: Math.random() * Math.PI * 2,
    };
    this.people.push({
      x: onStreet ? lane.x : pos[0],
      y: Math.max(0, pos[1]),
      z: onStreet ? lane.z : pos[2],
      vx: 0, vy: 0, vz: 0,
      axis: lane.axis,
      dir: lane.dir,
      yaw: lane.yaw,
      speed: rand(2.1, 3.5),
      phase: Math.random() * Math.PI * 2,
      scale: rand(0.92, 1.12),
      bulk: rand(0.88, 1.15),
      col: pick(NEON_COLORS),
      em: rand(1.6, 2.8),
      panicT: 0,
      panicDir: [1, 0],
      air: false,
      turnCooldown: rand(0.3, 1.2),
    });
  }

  spawnCar(pos, city, forceParked = false) {
    const maxProps = 88;
    if (this.props.length >= maxProps) this.props.shift();
    const spec = PROP_SPECS.car;
    const onStreet = !forceParked && pos[1] < 1.4;
    const lane = onStreet ? snapToLane(pos[0], pos[2], city) : null;
    const x = lane ? lane.x : pos[0];
    const z = lane ? lane.z : pos[2];
    const y = onStreet ? spec.h[1] : pos[1] + spec.h[1] + 0.12;
    const yaw = lane ? lane.yaw : rand(0, Math.PI * 2);
    this.props.push({
      kind: 'car',
      isCar: true,
      driving: onStreet,
      axis: lane ? lane.axis : 'z',
      dir: lane ? lane.dir : 1,
      cruise: rand(12.5, 20.0),
      curSpeed: onStreet ? rand(10, 16) : 0,
      turnCooldown: 0.4,
      x, y, z,
      vx: 0, vy: 0, vz: 0,
      yaw,
      q: quatFromYaw(yaw),
      wx: 0, wy: 0, wz: 0,
      h: spec.h.slice(),
      shape: spec.shape,
      mat: spec.mat,
      mass: spec.mass,
      col: pick(CAR_COLORS),
      em: spec.em,
      seed: Math.random() * 100,
      dmg: 0,
      explosive: true,
      fuse: -1,
      hp: 1.0,
    });
  }

  spawnProp(kind, pos, yaw = null) {
    const k = kind === 'mix' ? pick(MIX_POOL) : kind;
    if (k === 'car') { this.spawnCar(pos, { block: 40, street: 12 }, true); return; }
    const spec = PROP_SPECS[k] || PROP_SPECS.crate;
    const maxProps = 88;
    if (this.props.length >= maxProps) this.props.shift();
    const a = yaw == null ? rand(0, Math.PI * 2) : yaw;
    const col = k === 'crate'
      ? [rand(0.28, 0.42), rand(0.24, 0.34), rand(0.18, 0.26)]
      : pick(NEON_COLORS);
    this.props.push({
      kind: k,
      isCar: false,
      driving: false,
      x: pos[0],
      y: pos[1] + spec.h[1] + 0.15,
      z: pos[2],
      vx: rand(-0.6, 0.6),
      vy: 0,
      vz: rand(-0.6, 0.6),
      yaw: a,
      q: quatFromYaw(a),
      wx: rand(-0.4, 0.4),
      wy: rand(-0.5, 0.5),
      wz: rand(-0.4, 0.4),
      h: spec.h.slice(),
      shape: spec.shape,
      mat: spec.mat,
      mass: spec.mass,
      col,
      em: spec.em,
      seed: Math.random() * 100,
      dmg: 0,
      explosive: !!spec.explosive,
      fuse: -1,
      hp: 1.0,
    });
  }

  spawnFlyer(pos, city, opts = {}) {
    const maxFlyers = 56;
    if (this.flyers.length >= maxFlyers) this.flyers.shift();
    const lane = snapToSkyLane(pos[0], Math.max(18, pos[1]), pos[2], city, opts.axis || null);
    if (opts.dir) {
      const P = city.block + city.street;
      const laneOff = city.street * 0.28;
      lane.dir = opts.dir;
      if (lane.axis === 'z') {
        const kx = Math.round(pos[0] / P);
        lane.laneCoord = kx * P - lane.dir * laneOff;
        lane.x = lane.laneCoord;
        lane.yaw = lane.dir > 0 ? 0 : Math.PI;
      } else {
        const kz = Math.round(pos[2] / P);
        lane.laneCoord = kz * P + lane.dir * laneOff;
        lane.z = lane.laneCoord;
        lane.yaw = lane.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      }
    }
    const r = Math.random();
    const isPatrol = opts.patrol != null ? !!opts.patrol : r < 0.15;
    const isShuttle = !isPatrol && r < 0.35;
    const h = isShuttle
      ? [1.72, 0.96, 3.45]
      : isPatrol
        ? [1.28, 0.64, 2.70]
        : [1.34, 0.68, 2.78];
    const cruise = isShuttle
      ? rand(18.0, 25.0)
      : isPatrol
        ? rand(30.0, 42.0)
        : rand(24.0, 36.0);
    const col = isPatrol
      ? [0.18, 0.24, 0.34]
      : isShuttle
        ? pick([[0.95, 0.62, 0.08], [0.22, 0.30, 0.38], [0.06, 0.80, 0.92]])
        : pick(FLYER_COLORS);
    const seed = isPatrol ? rand(55, 95) : rand(1, 45);
    const flyer = {
      kind: isPatrol ? 'patrol' : isShuttle ? 'shuttle' : 'spinner',
      patrol: isPatrol,
      flying: true,
      axis: lane.axis,
      dir: lane.dir,
      laneCoord: lane.laneCoord,
      tierIdx: lane.tierIdx,
      targetY: lane.y,
      cruise,
      curSpeed: cruise * rand(0.85, 1.05),
      x: lane.x,
      y: lane.y,
      z: lane.z,
      vx: Math.sin(lane.yaw) * cruise,
      vy: 0,
      vz: Math.cos(lane.yaw) * cruise,
      yaw: lane.yaw,
      targetYaw: lane.yaw,
      pitch: 0,
      roll: 0,
      q: quatFromYaw(lane.yaw),
      wx: 0, wy: 0, wz: 0,
      bobPhase: rand(0, Math.PI * 2),
      turnCooldown: rand(0.6, 2.4),
      overtakeCooldown: rand(0.5, 2.0),
      h,
      shape: 16,
      mat: 14,
      mass: isShuttle ? 18.0 : 10.5,
      col,
      em: isPatrol ? 1.55 : 1.35,
      seed,
      dmg: 0,
      explosive: true,
      fuse: -1,
    };
    this.flyers.push(flyer);
    return flyer;
  }

  populateSkyways(city, count = this.skyTraffic, anchor = null) {
    const B = cityBounds(city, anchor);
    const { P, R, cbx, cbz, cx, cz } = B;
    const laneOff = city.street * 0.28;
    const span = (R + 0.55) * P;
    const n = Math.max(0, Math.min(56, Math.round(count)));
    const coreR = Math.min(2, R);
    for (let i = 0; i < n; i++) {
      const alongZ = i % 2 === 0;
      // Bias ~55% of sky traffic through central corridors near the camera / downtown core
      const inCore = i < Math.ceil(n * 0.55);
      const baseK = alongZ ? cbx : cbz;
      const k = baseK + (inCore
        ? Math.floor(rand(-coreR, coreR + 0.999))
        : Math.floor(rand(-R, R + 0.999)));
      const dir = Math.random() < 0.5 ? 1 : -1;
      const tierPool = inCore ? FLYER_TIERS.slice(0, 5) : FLYER_TIERS;
      const tier = tierPool[i % tierPool.length];
      const y = tier + (alongZ ? 0 : FLYER_X_ALT_OFFSET);
      const along = (alongZ ? cz : cx) + rand(-span * 0.92, span * 0.92);
      const pos = alongZ
        ? [k * P - dir * laneOff, y, along]
        : [along, y, k * P + dir * laneOff];
      this.spawnFlyer(pos, city, { axis: alongZ ? 'z' : 'x', dir });
    }
  }

  setSkyTraffic(target, city, anchor = null) {
    const n = Math.max(0, Math.min(56, Math.round(target)));
    this.skyTraffic = n;
    // Count currently cruising flyers
    let cruising = 0;
    for (const f of this.flyers) if (f.flying) cruising++;
    if (cruising > n) {
      let toRemove = cruising - n;
      for (let i = this.flyers.length - 1; i >= 0 && toRemove > 0; i--) {
        if (this.flyers[i].flying) {
          this.flyers.splice(i, 1);
          toRemove--;
        }
      }
    } else if (cruising < n && city) {
      this.populateSkyways(city, n - cruising, anchor);
    }
  }

  // One-click street population around the downtown avenues & camera area (works in both finite & Endless cities!)
  populateStreets(city, anchor, counts = null) {
    const B = cityBounds(city, anchor);
    const { P, R, cbx, cbz, cx, cz } = B;
    const laneOff = city.street * 0.24;
    const sideOff = city.street * 0.5 + city.sidewalk * 0.5;
    const ax = anchor ? clamp(anchor[0], cx - R * P, cx + R * P) : cx;
    const az = anchor ? clamp(anchor[2], cz - R * P, cz + R * P) : cz;
    const cxIdx = Math.round(ax / P);
    const czIdx = Math.round(az / P);
    const minKx = cbx - R, maxKx = cbx + R;
    const minKz = cbz - R, maxKz = cbz + R;
    const nCars = counts ? counts.cars : 16;
    const nPeds = counts ? counts.people : 34;
    const nProps = counts ? counts.props : 28;
    const carSpan = Math.min(R, 3.2) * P;
    const pedSpan = Math.min(R, 2.8) * P;
    const propSpan = Math.min(R - 0.1, 2.8) * P;

    // 1. Driving neon cars along nearby avenues
    for (let i = 0; i < nCars; i++) {
      const alongZ = i % 2 === 0;
      const k = clamp((alongZ ? cxIdx : czIdx) + Math.floor(rand(-2, 3)), alongZ ? minKx : minKz, alongZ ? maxKx : maxKz);
      const dir = Math.random() < 0.5 ? 1 : -1;
      const along = (alongZ ? az : ax) + rand(-carSpan, carSpan);
      const pos = alongZ
        ? [k * P - dir * laneOff, 0.1, along]
        : [along, 0.1, k * P + dir * laneOff];
      this.spawnCar(pos, city, false);
    }

    // 2. Walking cyberpunk pedestrians on sidewalks
    for (let i = 0; i < nPeds; i++) {
      const alongZ = Math.random() < 0.5;
      const k = clamp((alongZ ? cxIdx : czIdx) + Math.floor(rand(-2, 3)), alongZ ? minKx : minKz, alongZ ? maxKx : maxKz);
      const side = Math.random() < 0.5 ? 1 : -1;
      const along = (alongZ ? az : ax) + rand(-pedSpan, pedSpan);
      const pos = alongZ
        ? [k * P + side * sideOff, 0.05, along]
        : [along, 0.05, k * P + side * sideOff];
      this.spawnPerson(pos, city);
    }

    // 3. Sidewalk benches, trash cans, vending machines & explosive barrels
    const streetFurniture = ['bench', 'trash', 'vending', 'barrel', 'kiosk', 'trash', 'bench'];
    for (let i = 0; i < nProps; i++) {
      const alongZ = i % 2 === 0;
      const k = clamp((alongZ ? cxIdx : czIdx) + Math.floor(rand(-2, 3)), alongZ ? minKx : minKz, alongZ ? maxKx : maxKz);
      const side = Math.random() < 0.5 ? 1 : -1;
      const along = (alongZ ? az : ax) + rand(-propSpan, propSpan);
      // Skip intersections so furniture sits neatly along block edges
      const mod = ((along % P) + P) % P;
      if (mod < city.street * 0.7 || mod > P - city.street * 0.7) continue;
      const edgeOff = city.street * 0.5 + city.sidewalk * 0.72;
      const pos = alongZ ? [k * P + side * edgeOff, 0, along] : [along, 0, k * P + side * edgeOff];
      const yaw = alongZ ? (side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5) : (side > 0 ? Math.PI : 0);
      this.spawnProp(pick(streetFurniture), pos, yaw);
    }
  }

  // Keep Endless City streets & skyways alive as the camera flies into new streamed sectors:
  // retires far-behind actors outside the active streaming window and replenishes nearby avenues!
  streamEndlessLife(city, anchor, autoPopulate = true) {
    if (!city || !city.endless || !anchor) return;
    const B = cityBounds(city, anchor);
    const keepR = (B.R + 0.45) * B.P;
    const cx = anchor[0], cz = anchor[2];

    // Retire far-behind pedestrians, cars, and street props so actor slots follow the camera
    for (let i = this.people.length - 1; i >= 0; i--) {
      const p = this.people[i];
      if (Math.abs(p.x - cx) > keepR || Math.abs(p.z - cz) > keepR) this.people.splice(i, 1);
    }
    let drivingCars = 0;
    let streetProps = 0;
    for (let i = this.props.length - 1; i >= 0; i--) {
      const o = this.props[i];
      if (Math.abs(o.x - cx) > keepR || Math.abs(o.z - cz) > keepR) {
        this.props.splice(i, 1);
        continue;
      }
      if (o.isCar && o.driving) drivingCars++;
      else if (!o.isCar) streetProps++;
    }
    // Reposition far-behind skyway flyers smoothly into the camera's new window
    for (let i = this.flyers.length - 1; i >= 0; i--) {
      const f = this.flyers[i];
      if (!f.flying) {
        if (Math.abs(f.x - cx) > keepR || Math.abs(f.z - cz) > keepR) this.flyers.splice(i, 1);
        continue;
      }
      if (f.x < B.skyMinX || f.x > B.skyMaxX || f.z < B.skyMinZ || f.z > B.skyMaxZ) {
        const alongZ = f.axis === 'z';
        const baseK = alongZ ? B.cbx : B.cbz;
        const k = baseK + Math.floor(rand(-B.R, B.R + 0.999));
        const skyLaneOff = city.street * 0.28;
        if (alongZ) {
          f.laneCoord = k * B.P - f.dir * skyLaneOff;
          f.x = f.laneCoord;
          f.z = B.cz + rand(-B.skyBound * 0.9, B.skyBound * 0.9);
        } else {
          f.laneCoord = k * B.P + f.dir * skyLaneOff;
          f.z = f.laneCoord;
          f.x = B.cx + rand(-B.skyBound * 0.9, B.skyBound * 0.9);
        }
      }
    }

    if (!autoPopulate) return;
    const needCars = Math.max(0, 14 - drivingCars);
    const needPeds = Math.max(0, 26 - this.people.length);
    const needProps = Math.max(0, 20 - streetProps);
    if (needCars || needPeds || needProps) {
      this.populateStreets(city, anchor, { cars: needCars, people: needPeds, props: needProps });
    }
  }

  // ------------------------------------------------------------------ blast interaction
  applyBlast(center, radius, force, isPull = false) {
    const [bx, by, bz] = center;
    const panicR = Math.max(radius * 4.2, 50);

    // 1. Pedestrians: panic & flee, or launch into the air!
    for (const p of this.people) {
      const dx = p.x - bx, dy = (p.y + 0.9) - by, dz = p.z - bz;
      const dist = Math.hypot(dx, dy, dz) || 0.1;
      if (isPull) {
        if (dist < radius * 2.5) {
          p.air = true;
          const pull = (force / Math.max(2.5, dist * 0.25));
          p.vx += (-dx / dist) * pull - (dz / dist) * pull * 0.45;
          p.vy += (-dy / dist) * pull + 6.0;
          p.vz += (-dz / dist) * pull + (dx / dist) * pull * 0.45;
        }
        continue;
      }
      if (dist < panicR) {
        const hl = Math.hypot(dx, dz) || 1;
        p.panicT = Math.max(p.panicT, rand(5.5, 9.5));
        p.panicDir = [dx / hl, dz / hl];
        if (dist < radius * 1.9) {
          p.air = true;
          const imp = clamp((1 - dist / (radius * 2.0)) * force, 4, 34);
          p.vx += (dx / dist) * imp + rand(-3, 3);
          p.vy += Math.max(6, imp * 0.65);
          p.vz += (dz / dist) * imp + rand(-3, 3);
        }
      }
    }

    // 2. Cars & physics street props: flip, tumble, scatter & ignite explosives!
    for (const o of this.props) {
      const dx = o.x - bx, dy = o.y - by, dz = o.z - bz;
      const dist = Math.hypot(dx, dy, dz) || 0.1;
      if (isPull) {
        if (dist < radius * 2.6) {
          o.driving = false;
          const pull = (force / Math.max(2.5, dist * 0.25)) / Math.sqrt(Math.max(1, o.mass * 0.2));
          o.vx += (-dx / dist) * pull - (dz / dist) * pull * 0.45;
          o.vy += (-dy / dist) * pull + 5.5;
          o.vz += (-dz / dist) * pull + (dx / dist) * pull * 0.45;
          o.wx += rand(-3, 3); o.wy += rand(-3, 3); o.wz += rand(-3, 3);
        }
        continue;
      }
      if (dist < radius * 2.2) {
        o.driving = false;
        const falloff = clamp(1 - dist / (radius * 2.2), 0.12, 1.0);
        const imp = (force * falloff) / Math.sqrt(Math.max(1, o.mass * 0.28));
        o.vx += (dx / dist) * imp + rand(-2.5, 2.5);
        o.vy += Math.max(3.5, imp * 0.58 + rand(1, 5));
        o.vz += (dz / dist) * imp + rand(-2.5, 2.5);
        o.wx += rand(-6, 6) * falloff;
        o.wy += rand(-5, 5) * falloff;
        o.wz += rand(-6, 6) * falloff;
        o.dmg = clamp(o.dmg + falloff * 0.65, 0, 1);
        if (o.explosive && dist < radius * 1.35 && o.fuse < 0) {
          o.fuse = rand(0.08, 0.42);
        }
      }
    }

    // 3. Flying cars: knock out anti-grav, send spinning out of the sky & ignite!
    for (const f of this.flyers) {
      const dx = f.x - bx, dy = f.y - by, dz = f.z - bz;
      const dist = Math.hypot(dx, dy, dz) || 0.1;
      if (isPull) {
        if (dist < radius * 3.0) {
          f.flying = false;
          const pull = (force / Math.max(2.5, dist * 0.25)) / Math.sqrt(Math.max(1, f.mass * 0.2));
          f.vx += (-dx / dist) * pull - (dz / dist) * pull * 0.45;
          f.vy += (-dy / dist) * pull + 3.5;
          f.vz += (-dz / dist) * pull + (dx / dist) * pull * 0.45;
          f.wx += rand(-4, 4); f.wy += rand(-4, 4); f.wz += rand(-4, 4);
        }
        continue;
      }
      if (dist < radius * 2.5) {
        if (f.flying) {
          f.flying = false;
          f.vx = Math.sin(f.yaw) * f.curSpeed;
          f.vz = Math.cos(f.yaw) * f.curSpeed;
        }
        const falloff = clamp(1 - dist / (radius * 2.5), 0.15, 1.0);
        const imp = (force * falloff) / Math.sqrt(Math.max(1, f.mass * 0.25));
        f.vx += (dx / dist) * imp + rand(-3, 3);
        f.vy += (dy / dist) * imp + rand(-2, 4);
        f.vz += (dz / dist) * imp + rand(-3, 3);
        f.wx += rand(-7, 7) * falloff;
        f.wy += rand(-6, 6) * falloff;
        f.wz += rand(-7, 7) * falloff;
        f.dmg = clamp(f.dmg + falloff * 0.85, 0, 1);
        if (dist < radius * 1.65 && f.fuse < 0) {
          f.fuse = rand(0.35, 1.35);
        }
      }
    }
  }

  // ------------------------------------------------------------------ per-frame simulation
  update(dt, city, env) {
    const B = cityBounds(city, env && env.camPos);
    const P = B.P;
    const laneOff = city.street * 0.24;
    const sideOff = city.street * 0.5 + city.sidewalk * 0.5;
    const groundY = env.groundY || (() => 0);
    const surfaceY = env.surfaceY || (() => -1e9);
    const isBlocked = env.isBlocked || (() => false);

    // 1. Update pedestrians
    for (let i = this.people.length - 1; i >= 0; i--) {
      const p = this.people[i];
      if (p.panicT > 0) p.panicT = Math.max(0, p.panicT - dt);

      const floorY = Math.max(groundY(p.x, p.z), surfaceY(p.x, p.y + 0.6, p.z));
      if (p.air) {
        p.vy -= 24.0 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.yaw += 7.5 * dt;
        p.phase += 18.0 * dt;
        if (p.y <= floorY) {
          p.y = floorY;
          if (Math.abs(p.vy) > 4.2) {
            p.vy = -p.vy * 0.32;
            p.vx *= 0.6; p.vz *= 0.6;
          } else {
            p.vy = 0; p.vx = 0; p.vz = 0;
            p.air = false;
            p.panicT = Math.max(p.panicT, 6.0);
          }
        }
        continue;
      }

      // If floor dropped out beneath them (deep street crater or collapsed roof), fall!
      if (p.y > floorY + 0.7) {
        p.air = true;
        continue;
      }
      p.y = floorY;

      const sp = p.panicT > 0 ? p.speed * 2.5 : p.speed;
      let dx = 0, dz = 0;
      if (p.panicT > 0) {
        dx = p.panicDir[0];
        dz = p.panicDir[1];
        p.yaw = Math.atan2(dx, dz);
      } else {
        if (p.axis === 'z') { dz = p.dir; p.yaw = p.dir > 0 ? 0 : Math.PI; }
        else { dx = p.dir; p.yaw = p.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5; }
        p.turnCooldown -= dt;
        // Turn at sidewalk intersections occasionally
        if (p.turnCooldown <= 0 && p.y < 1.0) {
          const coord = p.axis === 'z' ? p.z : p.x;
          const k = Math.round(coord / P);
          const nearCorner = Math.abs(Math.abs(coord - k * P) - sideOff) < 0.65;
          if (nearCorner) {
            p.turnCooldown = 2.0;
            if (Math.random() < 0.42) {
              p.axis = p.axis === 'z' ? 'x' : 'z';
              p.dir = Math.random() < 0.5 ? 1 : -1;
            }
          }
        }
      }

      const nx = p.x + dx * sp * dt;
      const nz = p.z + dz * sp * dt;
      const nextFloor = Math.max(groundY(nx, nz), surfaceY(nx, p.y + 0.6, nz));
      const blocked = nx < B.minX || nx > B.maxX || nz < B.minZ || nz > B.maxZ ||
        isBlocked(nx, p.y + 0.8, nz, 0.45) ||
        (p.y < 0.8 && nextFloor < -0.55) ||
        (p.y > 1.0 && nextFloor < p.y - 1.5);
      if (blocked) {
        if (p.panicT > 0) {
          const ang = Math.atan2(p.panicDir[0], p.panicDir[1]) + rand(1.1, 2.2) * (Math.random() < 0.5 ? 1 : -1);
          p.panicDir = [Math.sin(ang), Math.cos(ang)];
        } else {
          p.dir = -p.dir;
        }
      } else {
        p.x = nx;
        p.z = nz;
      }
      p.phase += sp * dt * 3.1;
    }

    // 2. Update cars & physics props
    for (let i = this.props.length - 1; i >= 0; i--) {
      const o = this.props[i];

      // Fuse countdown for ignited explosive barrels / wrecked cars
      if (o.fuse >= 0) {
        o.fuse -= dt;
        if (o.fuse <= 0) {
          const pos = [o.x, o.y, o.z];
          const rad = o.isCar ? 8.5 : 6.2;
          this.props.splice(i, 1);
          if (this.onExplode) this.onExplode(pos, rad, o.isCar);
          continue;
        }
      }

      // Driving AI mode for street cars
      if (o.driving) {
        const gy = groundY(o.x, o.z);
        if (gy < -0.45) {
          // Street crater opened right under the car — plunge into physics mode!
          o.driving = false;
          o.vx = Math.sin(o.yaw) * o.curSpeed;
          o.vz = Math.cos(o.yaw) * o.curSpeed;
          o.wx = rand(-2.5, 2.5); o.wz = rand(-2.5, 2.5);
          continue;
        }

        // Check traffic ahead & craters ahead
        const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw);
        let wantSpeed = o.cruise;
        const aheadG = groundY(o.x + fx * 6.5, o.z + fz * 6.5);
        if (aheadG < -0.4 || isBlocked(o.x + fx * 5.0, 1.0, o.z + fz * 5.0, 1.2)) {
          wantSpeed = 0;
        } else {
          for (let j = 0; j < this.props.length; j++) {
            if (j === i) continue;
            const other = this.props[j];
            if (!other.isCar) continue;
            const rx = other.x - o.x, rz = other.z - o.z;
            const fwd = rx * fx + rz * fz;
            const lat = Math.abs(rx * fz - rz * fx);
            if (fwd > 0 && fwd < 10.5 && lat < 2.2) { wantSpeed = 0; break; }
          }
        }

        o.curSpeed += (wantSpeed - o.curSpeed) * Math.min(1, dt * 4.5);
        o.x += fx * o.curSpeed * dt;
        o.z += fz * o.curSpeed * dt;
        o.y = Math.max(gy, 0) + o.h[1];

        // Turn cleanly at avenue intersections
        o.turnCooldown -= dt;
        if (o.turnCooldown <= 0 && o.curSpeed > 2.0) {
          const coord = o.axis === 'z' ? o.z : o.x;
          const k = Math.round(coord / P);
          if (Math.abs(coord - k * P) < 0.75) {
            o.turnCooldown = 1.6;
            if (Math.random() < 0.36) {
              const newAxis = o.axis === 'z' ? 'x' : 'z';
              const newDir = Math.random() < 0.5 ? 1 : -1;
              o.axis = newAxis;
              o.dir = newDir;
              if (newAxis === 'z') {
                const kx = Math.round(o.x / P);
                o.x = kx * P - newDir * laneOff;
                o.yaw = newDir > 0 ? 0 : Math.PI;
              } else {
                const kz = Math.round(o.z / P);
                o.z = kz * P + newDir * laneOff;
                o.yaw = newDir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
              }
              quatFromYawInto(o.q, o.yaw);
            }
          }
        }

        // Wrap / U-turn cleanly at active city perimeter (centered on camera in Endless Mode!)
        if (o.x < B.minX || o.x > B.maxX || o.z < B.minZ || o.z > B.maxZ) {
          o.dir = -o.dir;
          if (o.axis === 'z') {
            const kx = Math.round(o.x / P);
            o.x = kx * P - o.dir * laneOff;
            o.z = clamp(o.z, B.minZ + 2, B.maxZ - 2);
            o.yaw = o.dir > 0 ? 0 : Math.PI;
          } else {
            const kz = Math.round(o.z / P);
            o.z = kz * P + o.dir * laneOff;
            o.x = clamp(o.x, B.minX + 2, B.maxX - 2);
            o.yaw = o.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
          }
          quatFromYawInto(o.q, o.yaw);
        }
        continue;
      }

      // Full 3D rigid-body physics mode (props + parked/blasted cars)
      o.vy -= 24.0 * dt;
      const nx = o.x + o.vx * dt;
      const ny = o.y + o.vy * dt;
      const nz = o.z + o.vz * dt;
      const effR = Math.min(o.h[0], o.h[1], o.h[2]) * 0.92;

      // Simple wall bounce against buildings
      if (isBlocked(nx, Math.max(0.5, o.y), nz, effR * 0.85)) {
        o.vx = -o.vx * 0.45;
        o.vz = -o.vz * 0.45;
        o.wx += rand(-2, 2); o.wz += rand(-2, 2);
      } else {
        o.x = nx; o.z = nz;
      }
      o.y = ny;

      const gy = groundY(o.x, o.z);
      const sy = surfaceY(o.x, o.y + o.h[1] * 0.4, o.z);
      const floorY = Math.max(gy, sy);
      const minY = floorY + effR;
      if (o.y < minY) {
        const imp = -o.vy;
        o.y = minY;
        if (imp > 2.4) {
          o.vy = imp * 0.3;
          o.vx *= 0.68;
          o.vz *= 0.68;
          o.wx = o.wx * 0.72 + o.vz * 0.25;
          o.wz = o.wz * 0.72 - o.vx * 0.25;
          o.wy *= 0.75;
          if (o.explosive && imp > 13.5 && o.fuse < 0) {
            o.fuse = rand(0.05, 0.22);
          }
        } else {
          o.vy = 0;
          o.vx *= Math.max(0, 1 - 6.5 * dt);
          o.vz *= Math.max(0, 1 - 6.5 * dt);
          o.wx *= Math.max(0, 1 - 6.5 * dt);
          o.wy *= Math.max(0, 1 - 6.5 * dt);
          o.wz *= Math.max(0, 1 - 6.5 * dt);
        }
      }
      integrateQuat(o.q, o.wx, o.wy, o.wz, dt);
    }

    // 3. Lightweight prop-to-prop sphere bumping so stacked/nearby objects scatter naturally
    const n = this.props.length;
    for (let i = 0; i < n; i++) {
      const a = this.props[i];
      if (a.driving) continue;
      const ra = Math.max(a.h[0], a.h[2]) * 0.85;
      for (let j = i + 1; j < n; j++) {
        const b = this.props[j];
        if (b.driving) continue;
        const rb = Math.max(b.h[0], b.h[2]) * 0.85;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const sumR = ra + rb;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= sumR * sumR || d2 < 1e-5) continue;
        const d = Math.sqrt(d2);
        const pen = (sumR - d) * 0.5;
        const nx = dx / d, ny = dy / d, nz = dz / d;
        const wa = b.mass / (a.mass + b.mass), wb = 1 - wa;
        a.x -= nx * pen * wa; a.y -= ny * pen * wa; a.z -= nz * pen * wa;
        b.x += nx * pen * wb; b.y += ny * pen * wb; b.z += nz * pen * wb;
        const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
        if (rvn < 0) {
          const jImp = -1.25 * rvn;
          a.vx -= nx * jImp * wa; a.vy -= ny * jImp * wa; a.vz -= nz * jImp * wa;
          b.vx += nx * jImp * wb; b.vy += ny * jImp * wb; b.vz += nz * jImp * wb;
        }
      }
    }
    // 4. Update flying cars (multi-tier skyway corridors + crash physics)
    const skyLaneOff = city.street * 0.28;
    let activeCruisers = 0;
    for (let i = this.flyers.length - 1; i >= 0; i--) {
      const f = this.flyers[i];
      if (f.fuse >= 0) {
        f.fuse -= dt;
        if (f.fuse <= 0) {
          const pos = [f.x, f.y, f.z];
          this.flyers.splice(i, 1);
          if (this.onExplode) this.onExplode(pos, 9.5, true);
          continue;
        }
      }

      if (f.flying) {
        activeCruisers++;
        f.bobPhase += dt * 2.3;
        f.turnCooldown -= dt;
        f.overtakeCooldown -= dt;

        // Smoothly steer yaw toward targetYaw & bank (roll) into turns
        const yawErr = wrapAngle(f.targetYaw - f.yaw);
        const maxTurn = 2.6 * dt;
        const dYaw = clamp(yawErr, -maxTurn, maxTurn);
        f.yaw = wrapAngle(f.yaw + dYaw);
        const yawRate = dt > 1e-4 ? dYaw / dt : 0;
        const wantRoll = clamp(-yawRate * 0.30, -0.46, 0.46);
        f.roll += (wantRoll - f.roll) * Math.min(1, dt * 6.0);

        const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);

        // Obstacle avoidance: smoothly climb over painted skybridges or tall obstacles
        let wantSpeed = f.cruise;
        const baseAlt = FLYER_TIERS[f.tierIdx] + (f.axis === 'x' ? FLYER_X_ALT_OFFSET : 0);
        const obsNear = Math.abs(yawErr) < 0.2 && f.curSpeed > 2.0 && (
          isBlocked(f.x + fx * 11, f.y, f.z + fz * 11, 2.4)
          || isBlocked(f.x + fx * 21, f.y, f.z + fz * 21, 2.4)
        );
        if (obsNear) {
          f.targetY = Math.min(142, Math.max(f.targetY, f.y + 12));
          wantSpeed = f.cruise * 0.85;
        } else if (f.targetY > baseAlt + 0.5 && !isBlocked(f.x + fx * 10, baseAlt, f.z + fz * 10, 2.4)) {
          f.targetY += (baseAlt - f.targetY) * Math.min(1, dt * 0.8);
        }

        // Traffic headway & smooth altitude-tier overtaking
        for (let j = 0; j < this.flyers.length; j++) {
          if (j === i) continue;
          const other = this.flyers[j];
          if (!other.flying) continue;
          const rx = other.x - f.x, ry = other.y - f.y, rz = other.z - f.z;
          if (Math.abs(ry) > 4.2) continue;
          const fwd = rx * fx + rz * fz;
          if (fwd <= 0 || fwd > 24) continue;
          const lat = Math.abs(rx * fz - rz * fx);
          if (lat < 3.6) {
            if (f.overtakeCooldown <= 0 && Math.abs(yawErr) < 0.15) {
              const nextTier = clamp(f.tierIdx + (f.tierIdx < FLYER_TIERS.length - 1 ? 1 : -1), 0, FLYER_TIERS.length - 1);
              f.tierIdx = nextTier;
              f.targetY = FLYER_TIERS[nextTier] + (f.axis === 'x' ? FLYER_X_ALT_OFFSET : 0);
              f.overtakeCooldown = 3.2;
            } else {
              wantSpeed = Math.min(wantSpeed, other.curSpeed * 0.88);
            }
            break;
          }
        }

        f.curSpeed += (wantSpeed - f.curSpeed) * Math.min(1, dt * 3.5);
        f.x += fx * f.curSpeed * dt;
        f.z += fz * f.curSpeed * dt;

        // Soft lateral lane-centering so curved turns merge cleanly into the new avenue
        if (Math.abs(yawErr) < 0.25) {
          const pull = Math.min(1, dt * 2.2);
          if (f.axis === 'z') f.x += (f.laneCoord - f.x) * pull;
          else f.z += (f.laneCoord - f.z) * pull;
        }

        // Smooth altitude tracking + gentle anti-grav hover sway
        const hoverY = f.targetY + Math.sin(f.bobPhase) * 0.42;
        const dy = hoverY - f.y;
        const vy = clamp(dy * 2.2, -16, 16);
        f.y += vy * dt;
        f.vy = vy;
        f.vx = fx * f.curSpeed;
        f.vz = fz * f.curSpeed;

        // Slight forward dip when cruising, pitch nose up when climbing
        const wantPitch = clamp(vy / Math.max(f.curSpeed, 12), -0.32, 0.32) - 0.035;
        f.pitch += (wantPitch - f.pitch) * Math.min(1, dt * 5.0);
        quatFromYPRInto(f.q, f.yaw, -f.pitch, f.roll);

        // Smooth banking turns at avenue intersections
        if (f.turnCooldown <= 0 && Math.abs(yawErr) < 0.12) {
          const coord = f.axis === 'z' ? f.z : f.x;
          const k = Math.round(coord / P);
          const centerK = f.axis === 'z' ? B.cbz : B.cbx;
          if (Math.abs(coord - k * P) < 2.2 && Math.abs(k - centerK) <= B.R) {
            f.turnCooldown = rand(2.2, 4.5);
            if (Math.random() < 0.30) {
              const newAxis = f.axis === 'z' ? 'x' : 'z';
              const newDir = Math.random() < 0.5 ? 1 : -1;
              f.axis = newAxis;
              f.dir = newDir;
              if (newAxis === 'z') {
                const kx = clamp(Math.round(f.x / P), B.cbx - B.R, B.cbx + B.R);
                f.laneCoord = kx * P - newDir * skyLaneOff;
                f.targetYaw = newDir > 0 ? 0 : Math.PI;
                f.targetY = FLYER_TIERS[f.tierIdx];
              } else {
                const kz = clamp(Math.round(f.z / P), B.cbz - B.R, B.cbz + B.R);
                f.laneCoord = kz * P + newDir * skyLaneOff;
                f.targetYaw = newDir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
                f.targetY = FLYER_TIERS[f.tierIdx] + FLYER_X_ALT_OFFSET;
              }
            }
          }
        }

        // Seamless city-perimeter wrap around active window (follows camera in Endless Mode!)
        if (f.x < B.skyMinX || f.x > B.skyMaxX || f.z < B.skyMinZ || f.z > B.skyMaxZ) {
          const coreR = Math.min(2, B.R);
          const inCore = Math.random() < 0.55;
          const baseK = f.axis === 'z' ? B.cbx : B.cbz;
          const k = baseK + (inCore
            ? Math.floor(rand(-coreR, coreR + 0.999))
            : Math.floor(rand(-B.R, B.R + 0.999)));
          f.tierIdx = Math.floor(Math.random() * (inCore ? 5 : FLYER_TIERS.length));
          if (f.axis === 'z') {
            f.laneCoord = k * P - f.dir * skyLaneOff;
            f.x = f.laneCoord;
            f.z = f.dir > 0 ? B.skyMinZ + 2 : B.skyMaxZ - 2;
            f.targetY = FLYER_TIERS[f.tierIdx];
          } else {
            f.laneCoord = k * P + f.dir * skyLaneOff;
            f.z = f.laneCoord;
            f.x = f.dir > 0 ? B.skyMinX + 2 : B.skyMaxX - 2;
            f.targetY = FLYER_TIERS[f.tierIdx] + FLYER_X_ALT_OFFSET;
          }
          f.y = f.targetY;
          f.yaw = f.targetYaw;
          f.roll = 0;
          f.pitch = 0;
          quatFromYawInto(f.q, f.yaw);
        }
        continue;
      }

      // Shot-down / crashing rigid-body physics mode
      f.vy -= 22.0 * dt;
      const nx = f.x + f.vx * dt;
      const ny = f.y + f.vy * dt;
      const nz = f.z + f.vz * dt;
      const effR = Math.min(f.h[0], f.h[1], f.h[2]) * 0.92;
      if (isBlocked(nx, Math.max(0.5, f.y), nz, effR)) {
        const sp = Math.hypot(f.vx, f.vz);
        f.vx = -f.vx * 0.42;
        f.vz = -f.vz * 0.42;
        f.wx += rand(-3, 3); f.wz += rand(-3, 3);
        if (sp > 9.0 && f.fuse < 0) f.fuse = 0.05;
      } else {
        f.x = nx; f.z = nz;
      }
      f.y = ny;

      const gy = groundY(f.x, f.z);
      const sy = surfaceY(f.x, f.y + f.h[1] * 0.4, f.z);
      const floorY = Math.max(gy, sy);
      const minY = floorY + effR;
      if (f.y < minY) {
        const imp = -f.vy;
        f.y = minY;
        if (imp > 7.5 && f.fuse < 0) {
          f.fuse = 0.04;
        } else if (imp > 2.4) {
          f.vy = imp * 0.28;
          f.vx *= 0.62; f.vz *= 0.62;
          f.wx *= 0.7; f.wy *= 0.7; f.wz *= 0.7;
        } else {
          f.vy = 0;
          f.vx *= Math.max(0, 1 - 6.5 * dt);
          f.vz *= Math.max(0, 1 - 6.5 * dt);
          f.wx *= Math.max(0, 1 - 6.5 * dt);
          f.wy *= Math.max(0, 1 - 6.5 * dt);
          f.wz *= Math.max(0, 1 - 6.5 * dt);
        }
      }
      integrateQuat(f.q, f.wx, f.wy, f.wz, dt);
    }

    // Gradual city-edge respawn if cruising sky traffic fell below target count
    if (this.skyTraffic > 0 && activeCruisers < this.skyTraffic) {
      this._skyRespawnT += dt;
      if (this._skyRespawnT >= 2.8) {
        this._skyRespawnT = 0;
        const alongZ = Math.random() < 0.5;
        const baseK = alongZ ? B.cbx : B.cbz;
        const k = baseK + Math.floor(rand(-B.R, B.R + 0.999));
        const dir = Math.random() < 0.5 ? 1 : -1;
        const tier = pick(FLYER_TIERS);
        const y = tier + (alongZ ? 0 : FLYER_X_ALT_OFFSET);
        const pos = alongZ
          ? [k * P + dir * skyLaneOff, y, dir > 0 ? B.cz - B.skyBound + 2 : B.cz + B.skyBound - 2]
          : [dir > 0 ? B.cx - B.skyBound + 2 : B.cx + B.skyBound - 2, y, k * P - dir * skyLaneOff];
        this.spawnFlyer(pos, city, { axis: alongZ ? 'z' : 'x', dir });
      }
    }
  }

  // ------------------------------------------------------------------ GPU packing
  // Packs flying cars, street cars, street props, and walking pedestrians into the shared actor & light buffers
  packInto(pushActor, pushLight, canPush) {
    // 1. Flying cyberpunk spinners (type 8, shape 16, mat 14)
    const nowS = performance.now() * 0.001;
    for (const f of this.flyers) {
      if (!canPush()) break;
      const spNorm = f.flying ? clamp(f.curSpeed / 36, 0.25, 1.0) : 0;
      const tailZ = f.h[2] * (1.0 + 1.38 * spNorm);
      const br = Math.hypot(f.h[0], f.h[1], tailZ) + 0.25;
      pushActor(
        f.x, f.y, f.z, 8,
        spNorm, f.seed, 1.0, f.fuse >= 0 ? 0.85 : 0,
        f.col[0], f.col[1], f.col[2], f.em,
        f.shape, f.dmg, br, 0,
        f.q[0], f.q[1], f.q[2], f.q[3],
        f.h[0], f.h[1], f.h[2], f.mat,
      );
      const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);
      pushLight(f.x + fx * 3.8, f.y - 0.1, f.z + fz * 3.8, 18, LIGHT_FLYER_HEAD, 2.2);
      pushLight(f.x - fx * 3.2, f.y, f.z - fz * 3.2, 13, LIGHT_FLYER_TAIL, 1.7);
      if (f.patrol && f.flying) {
        const red = ((nowS * 3.8 + f.seed * 0.17) % 1) > 0.5;
        pushLight(f.x, f.y + 1.0, f.z, 22, red ? LIGHT_PATROL_RED : LIGHT_PATROL_BLUE, 2.6);
      }
    }

    // 2. Cars & physics street props (type 8)
    for (const o of this.props) {
      if (!canPush()) break;
      const br = Math.hypot(o.h[0], o.h[1], o.h[2]) + 0.15;
      pushActor(
        o.x, o.y, o.z, 8,
        0, o.seed, 1.0, o.fuse >= 0 ? 0.8 : 0,
        o.col[0], o.col[1], o.col[2], o.em,
        o.shape, o.dmg, br, 0,
        o.q[0], o.q[1], o.q[2], o.q[3],
        o.h[0], o.h[1], o.h[2], o.mat,
      );
      if (o.isCar) {
        const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw);
        pushLight(o.x + fx * 3.2, o.y + 0.3, o.z + fz * 3.2, 16, LIGHT_CAR_HEAD, 2.2);
        pushLight(o.x - fx * 2.6, o.y + 0.2, o.z - fz * 2.6, 10, LIGHT_CAR_TAIL, 1.4);
      } else if (o.kind === 'vending' || o.kind === 'kiosk') {
        pushLight(o.x, o.y + 0.4, o.z, 10, o.col, 1.2);
      }
    }

    // 2. Walking pedestrians (type 0 animated SDF humanoids)
    for (const p of this.people) {
      if (!canPush()) break;
      const spNorm = p.air ? 1.0 : p.panicT > 0 ? 1.0 : 0.72;
      pushActor(
        p.x, p.y, p.z, 0,
        p.yaw, p.phase, p.scale, 0,
        p.col[0], p.col[1], p.col[2], p.em,
        p.bulk, spNorm, 1.25 * p.scale, 0.95 * p.scale,
        0, 0, 0, 0,
        0, 0, 0, 0,
      );
    }
  }
}
