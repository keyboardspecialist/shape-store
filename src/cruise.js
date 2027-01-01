// Autopilot Street Car & Flying Spinner Cruise Mode for SHAPE//CITY.
// Smoothly drives along neon avenues or flies multi-tier skyway corridors in BOTH
// finite and Endless cities, while letting the player freely look around the 3D cockpit
// and out the windows (with optional speed control, turn queuing, & instant car<->flyer switch!).

const FLYER_TIERS = [28, 44, 62, 82, 102];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

export function createCruiseController() {
  const st = {
    active: false,
    kind: 'car', // 'car' | 'flyer'
    x: 0, y: 1.55, z: 0,
    axis: 'z',   // 'z' | 'x'
    dir: 1,      // +1 | -1
    laneCoord: 0,
    yaw: 0,      // vehicle world heading (camBasis convention: 0 = +Z, PI/2 = +X, -PI/2 = -X)
    targetYaw: 0,
    speed: 20,
    targetSpeed: 22,
    tierIdx: 1,
    targetY: 44,
    bank: 0,
    pitch: 0,
    steerVisual: 0,
    turnQueued: 0,   // -1 = next left, 0 = auto, +1 = next right
    turnSignal: 0,   // -1 = left blinker, 0 = off, +1 = right blinker
    turnCooldown: 0,
    nextAutoTurn: 0, // pre-picked turn at upcoming intersection so blinker flashes beforehand!
    lastIntK: 999999,
    headYaw: 0,      // + = look right, - = look left (vehicle-local rad)
    headPitch: -0.04,
    bobPhase: 0,
  };

  function headingFor(axis, dir) {
    // Matches camBasis(): fwd = (sin(yaw), 0, cos(yaw))
    if (axis === 'z') return dir > 0 ? 0 : Math.PI;
    return dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
  }

  function laneOffset(city, isFlyer) {
    return (city.street || 12) * (isFlyer ? 0.28 : 0.24);
  }

  function snapToNearestLane(x, z, yaw, city, kind) {
    const P = Math.max(8, (city.block || 40) + (city.street || 12));
    const isFlyer = kind === 'flyer';
    const lo = laneOffset(city, isFlyer);
    // Align with current camera facing axis so entering cruise continues smoothly forward!
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const alongZ = Math.abs(fz) >= Math.abs(fx);
    const dir = alongZ ? (fz >= 0 ? 1 : -1) : (fx >= 0 ? 1 : -1);
    const axis = alongZ ? 'z' : 'x';
    const R = city.endless ? 99999 : Math.max(1, city.radius || 3);
    if (alongZ) {
      const k = clamp(Math.round(x / P), -R, R);
      // Right-hand traffic in camBasis (right = [-cos(yaw), 0, sin(yaw)]):
      // driving +Z has screen-right at -X, so right lane is k*P - dir*lo!
      st.laneCoord = k * P - dir * lo;
      st.x = st.laneCoord;
      st.z = clamp(z, -R * P, R * P);
    } else {
      const k = clamp(Math.round(z / P), -R, R);
      // driving +X has screen-right at +Z, so right lane is k*P + dir*lo!
      st.laneCoord = k * P + dir * lo;
      st.z = st.laneCoord;
      st.x = clamp(x, -R * P, R * P);
    }
    st.axis = axis;
    st.dir = dir;
    st.yaw = headingFor(axis, dir);
    st.targetYaw = st.yaw;
    st.turnCooldown = 0.6;
    st.lastIntK = 999999;
    st.nextAutoTurn = 0;
    st.turnSignal = 0;
    st.turnQueued = 0;
  }

  function start(kind, cam, city) {
    st.active = true;
    st.kind = kind === 'flyer' ? 'flyer' : 'car';
    snapToNearestLane(cam.pos[0], cam.pos[2], cam.yaw, city, st.kind);
    if (st.kind === 'flyer') {
      const curY = clamp(cam.pos[1], 24, 110);
      let best = 1, bd = 1e9;
      for (let i = 0; i < FLYER_TIERS.length; i++) {
        const d = Math.abs(FLYER_TIERS[i] - curY);
        if (d < bd) { bd = d; best = i; }
      }
      st.tierIdx = best;
      st.targetY = FLYER_TIERS[best];
      st.y = Math.max(18, cam.pos[1]);
      st.speed = 32;
      st.targetSpeed = 36;
    } else {
      st.y = 1.55;
      st.targetY = 1.55;
      st.speed = 18;
      st.targetSpeed = 22;
    }
    st.bank = 0;
    st.pitch = 0;
    st.steerVisual = 0;
    st.headYaw = 0;
    st.headPitch = st.kind === 'flyer' ? -0.08 : -0.02;
  }

  function switchKind(camOrCity, maybeCity) {
    if (!st.active) return;
    const city = maybeCity || camOrCity;
    const next = st.kind === 'car' ? 'flyer' : 'car';
    st.kind = next;
    const P = Math.max(8, (city.block || 40) + (city.street || 12));
    const lo = laneOffset(city, next === 'flyer');
    if (st.axis === 'z') st.laneCoord = Math.round(st.x / P) * P - st.dir * lo;
    else st.laneCoord = Math.round(st.z / P) * P + st.dir * lo;
    if (next === 'flyer') {
      st.tierIdx = 1;
      st.targetY = FLYER_TIERS[1];
      st.targetSpeed = 38;
    } else {
      st.targetY = 1.55;
      st.targetSpeed = 22;
    }
    return next;
  }

  function stop() {
    st.active = false;
    st.bank = 0;
    st.pitch = 0;
    st.steerVisual = 0;
  }

  function addLook(dYawRight, dPitchUp) {
    st.headYaw = clamp(st.headYaw + dYawRight, -2.15, 2.15);
    st.headPitch = clamp(st.headPitch + dPitchUp, -0.58, 0.85);
  }

  function centerHead() {
    st.headYaw = 0;
    st.headPitch = st.kind === 'flyer' ? -0.08 : -0.02;
  }

  function queueTurn(dir) {
    st.turnQueued = dir; // -1 left, +1 right
    st.turnSignal = dir;
  }

  function shiftTier(delta) {
    if (st.kind !== 'flyer') return;
    st.tierIdx = clamp(st.tierIdx + delta, 0, FLYER_TIERS.length - 1);
    st.targetY = FLYER_TIERS[st.tierIdx];
  }

  function update(dt, city, env, controls = {}) {
    if (!st.active) return;
    const P = Math.max(8, (city.block || 40) + (city.street || 12));
    const isFlyer = st.kind === 'flyer';
    const lo = laneOffset(city, isFlyer);
    const groundY = (env && env.groundY) || (() => 0);
    const isBlocked = (env && env.isBlocked) || (() => false);
    const props = (env && env.props) || [];

    // 1) Throttle / brake override (gentle autopilot cruise by default!)
    const baseCruise = isFlyer ? 36 : 22;
    const minSpd = isFlyer ? 10 : 0;
    const maxSpd = isFlyer ? 76 : 48;
    let wantSpeed = baseCruise;
    if (controls.throttle > 0.05) wantSpeed = baseCruise + (maxSpd - baseCruise) * controls.throttle;
    else if (controls.brake > 0.05) wantSpeed = Math.max(minSpd, baseCruise * (1 - controls.brake * 0.92));

    // Smooth steering toward targetYaw (stable across ±PI, never oscillates!)
    let yawErr = wrapAngle(st.targetYaw - st.yaw);
    if (Math.abs(Math.abs(yawErr) - Math.PI) < 0.04) yawErr = Math.PI - 0.04;
    const maxTurnRate = isFlyer ? 2.1 : 2.8;
    const dYaw = clamp(yawErr, -maxTurnRate * dt, maxTurnRate * dt);
    st.yaw = wrapAngle(st.yaw + dYaw);
    const yawRate = dt > 1e-4 ? dYaw / dt : 0;

    // Visual steering wheel angle (car) or bank/yoke tilt (flyer)
    const wantSteer = isFlyer ? clamp(yawRate * 0.34, -0.52, 0.52) : clamp(yawRate * 0.55, -1.35, 1.35);
    st.steerVisual += (wantSteer - st.steerVisual) * Math.min(1, dt * 8.5);
    const wantBank = isFlyer ? clamp(-yawRate * 0.24, -0.38, 0.38) : clamp(-yawRate * 0.025, -0.05, 0.05);
    st.bank += (wantBank - st.bank) * Math.min(1, dt * 6.0);

    const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw);

    // 2) Obstacle & traffic awareness
    if (isFlyer) {
      const baseAlt = FLYER_TIERS[st.tierIdx];
      const obsAhead = Math.abs(yawErr) < 0.22 && (
        isBlocked(st.x + fx * 16, st.y, st.z + fz * 16, 2.8) ||
        isBlocked(st.x + fx * 30, st.y, st.z + fz * 30, 2.8)
      );
      if (obsAhead) {
        st.targetY = Math.min(138, Math.max(st.targetY, st.y + 16));
      } else if (st.targetY > baseAlt + 0.5 && !isBlocked(st.x + fx * 14, baseAlt, st.z + fz * 14, 2.8)) {
        st.targetY += (baseAlt - st.targetY) * Math.min(1, dt * 0.9);
      }
    } else {
      // Street car slows smoothly behind traffic or craters
      const aheadG = groundY(st.x + fx * 9, st.z + fz * 9);
      if (aheadG < -0.45) wantSpeed = Math.min(wantSpeed, 6);
      for (let i = 0; i < props.length; i++) {
        const o = props[i];
        if (!o.isCar) continue;
        const rx = o.x - st.x, rz = o.z - st.z;
        const fwd = rx * fx + rz * fz;
        const lat = Math.abs(rx * fz - rz * fx);
        if (fwd > 1.5 && fwd < 16 && lat < 2.6) {
          wantSpeed = Math.min(wantSpeed, Math.max(0, (o.curSpeed || 0) * 0.92));
          break;
        }
      }
    }

    st.speed += (wantSpeed - st.speed) * Math.min(1, dt * (controls.brake > 0.1 ? 5.5 : 2.8));
    st.x += fx * st.speed * dt;
    st.z += fz * st.speed * dt;

    // Soft lateral lane-centering once aligned
    if (Math.abs(yawErr) < 0.28) {
      const pull = Math.min(1, dt * 3.0);
      if (st.axis === 'z') st.x += (st.laneCoord - st.x) * pull;
      else st.z += (st.laneCoord - st.z) * pull;
    }

    // 3) Elevation & realistic ride feel
    st.bobPhase += dt * (isFlyer ? 2.1 : (4.5 + st.speed * 0.35));
    if (isFlyer) {
      const hoverY = st.targetY + Math.sin(st.bobPhase) * 0.35;
      const vy = clamp((hoverY - st.y) * 2.4, -22, 22);
      st.y += vy * dt;
      const wantPitch = clamp(vy / Math.max(st.speed, 16), -0.26, 0.26) - 0.025;
      st.pitch += (wantPitch - st.pitch) * Math.min(1, dt * 4.5);
    } else {
      const gy = Math.max(0, groundY(st.x, st.z));
      const roadY = gy + 1.55 + Math.sin(st.bobPhase) * (0.012 + Math.min(0.02, st.speed * 0.0005));
      st.y += (roadY - st.y) * Math.min(1, dt * 10.0);
      const accelPitch = clamp((wantSpeed - st.speed) * 0.0025, -0.04, 0.04);
      st.pitch += (accelPitch - st.pitch) * Math.min(1, dt * 5.0);
    }

    // 4) Intersection navigation + pre-turn blinker signaling!
    st.turnCooldown = Math.max(0, st.turnCooldown - dt);
    const coord = st.axis === 'z' ? st.z : st.x;
    const nextK = st.dir > 0 ? Math.ceil(coord / P) : Math.floor(coord / P);
    const distToInt = Math.abs(nextK * P - coord);

    // Pre-decide upcoming turn ~26m before intersection so dashboard blinker flashes naturally!
    if (nextK !== st.lastIntK && distToInt < 28 && distToInt > 4) {
      st.lastIntK = nextK;
      if (st.turnQueued !== 0) {
        st.nextAutoTurn = st.turnQueued;
      } else {
        // Check if finite perimeter forces a turn (only when heading OUTWARD toward edge!)
        const R = city.endless ? 99999 : Math.max(1, city.radius || 3);
        const nearEdge = !city.endless && (st.dir * nextK >= R);
        if (nearEdge) {
          // Turn inward toward city center
          const crossCoord = st.axis === 'z' ? st.x : st.z;
          // Determine which side (left=-1 or right=+1 in vehicle frame) points toward 0
          // Screen-right in camBasis is (-cos(yaw), 0, sin(yaw)) -> rightX = -cos(yaw), rightZ = sin(yaw)
          const rX = -Math.cos(st.yaw), rZ = Math.sin(st.yaw);
          const toCenterDotRight = (-st.x) * rX + (-st.z) * rZ;
          st.nextAutoTurn = toCenterDotRight >= 0 ? 1 : -1;
          void crossCoord;
        } else {
          const r = Math.random();
          st.nextAutoTurn = r < 0.24 ? -1 : r < 0.48 ? 1 : 0;
        }
      }
      st.turnSignal = st.nextAutoTurn;
    }

    // Execute smooth turn right at the intersection
    const triggerDist = isFlyer ? 3.8 : 2.2;
    if (st.turnCooldown <= 0 && distToInt < triggerDist && Math.abs(yawErr) < 0.18) {
      const turn = st.turnQueued !== 0 ? st.turnQueued : st.nextAutoTurn;
      if (turn !== 0) {
        // In camBasis: turning RIGHT subtracts PI/2 from yaw; turning LEFT adds PI/2!
        const newYaw = wrapAngle(st.targetYaw - turn * Math.PI * 0.5);
        const nfx = Math.sin(newYaw), nfz = Math.cos(newYaw);
        const newAxis = Math.abs(nfz) >= Math.abs(nfx) ? 'z' : 'x';
        const newDir = newAxis === 'z' ? (nfz >= 0 ? 1 : -1) : (nfx >= 0 ? 1 : -1);
        st.axis = newAxis;
        st.dir = newDir;
        st.targetYaw = headingFor(newAxis, newDir);
        if (newAxis === 'z') {
          st.laneCoord = Math.round(st.x / P) * P - newDir * lo;
        } else {
          st.laneCoord = Math.round(st.z / P) * P + newDir * lo;
        }
        st.turnCooldown = isFlyer ? 1.8 : 1.4;
      }
      st.turnQueued = 0;
      st.nextAutoTurn = 0;
      st.turnSignal = 0;
    }

    // Safety perimeter guard in finite mode: only triggers if heading outward past maxB,
    // and smoothly redirects inward without ever oscillating at the boundary!
    if (!city.endless) {
      const maxB = (Math.max(1, city.radius || 3) + 0.55) * P;
      const outZ = st.axis === 'z' && st.z * st.dir > maxB;
      const outX = st.axis === 'x' && st.x * st.dir > maxB;
      if (outZ || outX) {
        st.dir = -st.dir;
        st.targetYaw = headingFor(st.axis, st.dir);
        st.yaw = st.targetYaw;
        st.x = clamp(st.x, -maxB + 6, maxB - 6);
        st.z = clamp(st.z, -maxB + 6, maxB - 6);
        if (st.axis === 'z') st.laneCoord = Math.round(st.x / P) * P - st.dir * lo;
        else st.laneCoord = Math.round(st.z / P) * P + st.dir * lo;
        st.turnCooldown = 1.6;
        st.turnQueued = 0;
        st.nextAutoTurn = 0;
        st.turnSignal = 0;
      }
    }
  }

  // Sync City Builder's raymarched world camera to the vehicle cockpit eye + free-look head!
  function applyToCamera(cam) {
    if (!st.active) return;
    // Slight driver seat offset inside coupe (centered in spinner)
    cam.pos[0] = st.x;
    cam.pos[1] = st.y;
    cam.pos[2] = st.z;
    // In camBasis, headYaw > 0 (looking RIGHT) subtracts from cam.yaw!
    cam.yaw = wrapAngle(st.yaw - st.headYaw);
    cam.pitch = clamp(st.pitch + st.headPitch, -1.2, 1.2);
  }

  function cockpitParams(viewState, timeSec) {
    if (!st.active) return null;
    const maxSpd = st.kind === 'flyer' ? 76 : 48;
    return {
      mode: st.kind === 'flyer' ? 2 : 1,
      headYaw: st.headYaw,
      headPitch: st.headPitch,
      fov: viewState.fov || 66,
      time: timeSec,
      steerAngle: st.steerVisual,
      speed01: clamp(st.speed / maxSpd, 0, 1),
      alt01: clamp((st.y - 16) / 100, 0, 1),
      turnSignal: st.turnSignal,
      daytime: viewState.daytime || 0,
      rain: !!viewState.rain,
      bank: st.bank,
      pitch: st.pitch,
    };
  }

  // Backward-looking camera for the live working Rearview Mirror (already optically mirrored!)
  function rearviewCamera() {
    if (!st.active) return null;
    const sy = Math.sin(st.yaw), cy = Math.cos(st.yaw);
    // Subtle parallax shift as you turn your head inside the cabin
    const pYaw = st.headYaw * 0.14;
    const by = st.yaw + Math.PI - pYaw;
    const bPitch = -0.02 - st.pitch * 0.35 + st.headPitch * 0.08;
    const cp = Math.cos(bPitch), sp = Math.sin(bPitch);
    const fwd = [Math.sin(by) * cp, sp, Math.cos(by) * cp];
    // Same right axis as forward view => true glass mirror horizontal reflection!
    const right = [-Math.cos(st.yaw - pYaw), 0, Math.sin(st.yaw - pYaw)];
    const up = [
      -Math.sin(by) * sp,
      cp,
      -Math.cos(by) * sp,
    ];
    // Place mirror eye slightly above & behind driver seat so it sees cleanly down the rear avenue
    const pos = [st.x - sy * 0.65, st.y + 0.35, st.z - cy * 0.65];
    return { pos, fwd, right, up, fov: 46 };
  }

  return {
    state: st,
    start,
    stop,
    switchKind,
    addLook,
    centerHead,
    queueTurn,
    shiftTier,
    update,
    applyToCamera,
    cockpitParams,
    rearviewCamera,
    isActive: () => st.active,
  };
}
