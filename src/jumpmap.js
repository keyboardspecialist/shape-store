// GPU-baked conservative 3D SDF Distance Jump-Map (r16float) for static scenes.
//
// Works for both Descent dungeons (cs=2m, ~0.5m voxels) and City Builder (cs=6m, ~1.5m voxels).
// Bakes into a storage buffer via standard core WGSL `pack2x16float` (zero optional WebGPU
// features required) and copies into a hardware-trilinear-filterable `r16float` 3D texture.
//
// Conservativeness guarantee:
//   - At each voxel center `p`, we evaluate the static SDF across all grid cells within
//     `±rCells` in XZ and all vertical bands within `±rBands` in Y, clamping to
//     `maxSafe = min(rCells * cs, rBands * BAND)`. No primitive outside that neighborhood
//     can be closer than `maxSafe`, and every evaluated band SDF is 1-Lipschitz (including
//     CSG union/subtract/smooth-union), so the stored value `f(c) = clamp(d_min, 0, maxSafe)`
//     is a conservative lower bound on the positive static SDF.
//   - During raymarching, hardware trilinear interpolation satisfies:
//       `textureSampleLevel(jumpTex, linearClampSamp, uvw, 0.0).x - halfDiag <= d_true(p)`
//     everywhere inside `[min, min + span]` (including the outer half-texel clamp strip),
//     where `halfDiag = 0.5 * hypot(vx, vy, vz) + 0.005` (with 5mm f16 quantization guard).
import { BAND } from './accel.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const roundUp8 = (v) => Math.ceil(v / 8) * 8;
const roundUp4 = (v) => Math.ceil(v / 4) * 4;

export const JUMP_BAKE_WGSL = /* wgsl */ `
struct JumpParams {
  origin: vec4f,   // minX, minY, minZ, maxSafe
  voxel: vec4f,    // vx, vy, vz, invCs
  grid: vec4f,     // gridMinX, gridMinZ, cs, invBand
  dims: vec4u,     // jx, jy, jz, rowU32
  gridDim: vec4u,  // nx, nz, rCells, rBands
};

struct Prim { a: vec4f, b: vec4f };
struct Mat { d: vec4f, e: vec4f };

@group(0) @binding(0) var<uniform> jp: JumpParams;
@group(0) @binding(1) var<storage, read> prims: array<Prim>;
@group(0) @binding(2) var<storage, read> cells: array<vec4u>;
@group(0) @binding(3) var<storage, read> primIdx: array<u32>;
@group(0) @binding(4) var<storage, read> cellMaxY: array<f32>;
@group(0) @binding(5) var<storage, read> mats: array<Mat>;
@group(0) @binding(6) var<storage, read_write> outBuf: array<u32>;

fn primType(pr: Prim) -> u32 { return bitcast<u32>(pr.a.w) & 7u; }
fn primOp(pr: Prim) -> u32 { return (bitcast<u32>(pr.a.w) >> 3u) & 3u; }
fn primRound(pr: Prim) -> f32 { return unpack2x16float(bitcast<u32>(pr.a.w) >> 16u).x; }
fn primYawU16(pr: Prim) -> u32 { return bitcast<u32>(pr.b.w) & 0xFFFFu; }

fn sdBox(q: vec3f, h: vec3f, r: f32) -> f32 {
  let d = abs(q) - h + vec3f(r);
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0) - r;
}
fn sdCyl(q: vec3f, r: f32, hh: f32) -> f32 {
  let d = vec2f(length(q.xz) - r, abs(q.y) - hh);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
fn sdSeg(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
fn sdPrism(q: vec3f, h: vec3f) -> f32 {
  let n = normalize(vec2f(2.0 * h.y, h.z));
  let pl = dot(vec2f(abs(q.z), q.y), n) - dot(vec2f(h.z, -h.y), n);
  return max(sdBox(q, h, 0.0), pl);
}

fn toLocal(p: vec3f, pr: Prim) -> vec3f {
  let d = p - pr.a.xyz;
  let y = primYawU16(pr);
  if (y == 0u) { return d; }
  let ang = f32(y) * 9.587379924e-5;
  let c = cos(ang); let s = sin(ang);
  return vec3f(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
}

fn primDist(p: vec3f, pr: Prim) -> f32 {
  let t = primType(pr);
  if (t == 6u) { return sdSeg(p, pr.a.xyz, pr.b.xyz, primRound(pr)); }
  let q = toLocal(p, pr);
  let h = pr.b.xyz;
  var d = 0.0;
  switch t {
    case 0u: { d = sdBox(q, h, primRound(pr)); }
    case 1u: { d = sdCyl(q, min(h.x, h.z), h.y); }
    case 2u: { d = sdCyl(q.yxz, min(h.y, h.z), h.x); }
    case 3u: { d = sdCyl(q.xzy, min(h.x, h.y), h.z); }
    case 4u: { d = length(q) - min(h.x, min(h.y, h.z)); }
    default: { d = sdPrism(q, h); }
  }
  return d;
}

fn evalPrimBound(p: vec3f, pr: Prim, need: f32) -> f32 {
  let aw = bitcast<u32>(pr.a.w);
  let bw = bitcast<u32>(pr.b.w);
  if ((aw & 7u) == 0u && (bw & 0xFFFFu) == 0u) {
    let q = abs(p - pr.a.xyz) - pr.b.xyz;
    let qm = max(q.x, max(q.y, q.z));
    if (qm >= need) { return 1e9; }
    let rBits = aw >> 16u;
    if (rBits == 0u) {
      return length(max(q, vec3f(0.0))) + min(qm, 0.0);
    }
    let rr = unpack2x16float(rBits).x;
    let w = q + vec3f(rr);
    return length(max(w, vec3f(0.0))) + min(qm + rr, 0.0) - rr;
  }
  var bc = pr.a.xyz;
  if ((aw & 7u) == 6u) { bc = 0.5 * (pr.a.xyz + pr.b.xyz); }
  let thr = need + unpack2x16float(bw >> 16u).x;
  if (thr <= 0.0) { return 1e9; }
  let dp = p - bc;
  if (dot(dp, dp) >= thr * thr) { return 1e9; }
  return primDist(p, pr);
}

// Includes mat == 7 holo prims so primary rays never skip past holograms.
// Does not apply dynamic craters or ground plane (handled in march()).
fn evalBandDist(p: vec3f, br: vec2u, bestD: f32) -> f32 {
  let cnt = br.y & 0xFFFFu;
  if (cnt == 0u) { return bestD; }
  let end = br.x + cnt;
  let hasCSG = (br.y & 0x10000u) != 0u;
  if (!hasCSG) {
    var d = bestD;
    for (var k = br.x; k < end; k++) {
      let pr = prims[primIdx[k]];
      let dd = evalPrimBound(p, pr, d);
      if (dd < d) { d = dd; }
    }
    return d;
  }
  var d = 1e9;
  for (var k = br.x; k < end; k++) {
    let i = primIdx[k];
    let pr = prims[i];
    let op = primOp(pr);
    var need: f32;
    if (op == 0u) { need = d; } else if (op == 1u) { need = -d; } else { need = d + mats[i].e.z; }
    let dd = evalPrimBound(p, pr, need);
    if (dd >= 1e8) { continue; }
    if (op == 0u) {
      d = min(d, dd);
    } else if (op == 1u) {
      d = max(d, -dd);
    } else {
      let kk = max(mats[i].e.z, 1e-3);
      let hh = clamp(0.5 + 0.5 * (dd - d) / kk, 0.0, 1.0);
      d = mix(dd, d, hh) - kk * hh * (1.0 - hh);
    }
  }
  return min(bestD, d);
}

fn evalJumpPoint(p: vec3f) -> f32 {
  let cs = jp.grid.z;
  let invCs = jp.voxel.w;
  let invBand = jp.grid.w;
  let bandH = 1.0 / invBand;
  let nx = i32(jp.gridDim.x);
  let nz = i32(jp.gridDim.y);
  let rCells = i32(jp.gridDim.z);
  let rBands = i32(jp.gridDim.w);

  var bestD = jp.origin.w; // maxSafe

  let cx = i32(floor((p.x - jp.grid.x) * invCs));
  let cz = i32(floor((p.z - jp.grid.y) * invCs));
  let cb = max(0, i32(floor(p.y * invBand)));

  // Evaluate own cell + own band first to tighten bestD immediately.
  if (cx >= 0 && cx < nx && cz >= 0 && cz < nz) {
    let ci0 = u32(cz * nx + cx);
    let c0 = cells[ci0];
    if (c0.y > 0u && p.y - cellMaxY[ci0] < bestD && u32(cb) < c0.y) {
      let o0 = c0.x + 2u * u32(cb);
      bestD = evalBandDist(p, vec2u(primIdx[o0], primIdx[o0 + 1u]), bestD);
      if (bestD <= 0.0) { return 0.0; }
    }
  }

  let x0 = max(0, cx - rCells);
  let x1 = min(nx - 1, cx + rCells);
  let z0 = max(0, cz - rCells);
  let z1 = min(nz - 1, cz + rCells);
  let bMin = max(0, cb - rBands);
  let bMaxGoal = cb + rBands;

  for (var gz = z0; gz <= z1; gz++) {
    let cellMinZ = jp.grid.y + f32(gz) * cs;
    let dz = max(0.0, max(cellMinZ - p.z, p.z - (cellMinZ + cs)));
    if (dz >= bestD) { continue; }
    let dz2 = dz * dz;
    let rowBase = gz * nx;
    for (var gx = x0; gx <= x1; gx++) {
      let cellMinX = jp.grid.x + f32(gx) * cs;
      let dx = max(0.0, max(cellMinX - p.x, p.x - (cellMinX + cs)));
      let dXZ2 = dx * dx + dz2;
      if (dXZ2 >= bestD * bestD) { continue; }
      let ci = u32(rowBase + gx);
      let c = cells[ci];
      if (c.y == 0u) { continue; }
      let dyTop = max(0.0, p.y - cellMaxY[ci]);
      if (dXZ2 + dyTop * dyTop >= bestD * bestD) { continue; }

      let bHi = min(i32(c.y) - 1, bMaxGoal);
      let isCenterCell = (gx == cx && gz == cz);
      for (var b = bMin; b <= bHi; b++) {
        if (isCenterCell && b == cb) { continue; }
        var dy = 0.0;
        if (b == 0) {
          dy = max(0.0, p.y - bandH);
        } else {
          let bLoY = f32(b) * bandH;
          dy = max(0.0, max(bLoY - p.y, p.y - (bLoY + bandH)));
        }
        if (dXZ2 + dy * dy >= bestD * bestD) { continue; }
        let o = c.x + 2u * u32(b);
        bestD = evalBandDist(p, vec2u(primIdx[o], primIdx[o + 1u]), bestD);
        if (bestD <= 0.0) { return 0.0; }
      }
    }
  }
  return max(bestD, 0.0);
}

@compute @workgroup_size(4, 4, 4)
fn csBakeJump(@builtin(global_invocation_id) gid: vec3u) {
  let halfX = jp.dims.x >> 1u;
  if (gid.x >= halfX || gid.y >= jp.dims.y || gid.z >= jp.dims.z) { return; }
  let ix0 = gid.x << 1u;
  let py = jp.origin.y + (f32(gid.y) + 0.5) * jp.voxel.y;
  let pz = jp.origin.z + (f32(gid.z) + 0.5) * jp.voxel.z;
  let px0 = jp.origin.x + (f32(ix0) + 0.5) * jp.voxel.x;
  let px1 = px0 + jp.voxel.x;
  let d0 = evalJumpPoint(vec3f(px0, py, pz));
  let d1 = evalJumpPoint(vec3f(px1, py, pz));
  let idx = (gid.z * jp.dims.y + gid.y) * jp.dims.w + gid.x;
  outBuf[idx] = pack2x16float(vec2f(d0, d1));
}
`;

export function createJumpMapBaker(device) {
  const module = device.createShaderModule({ code: JUMP_BAKE_WGSL, label: 'jumpmap-bake' });
  if (module.getCompilationInfo) {
    module.getCompilationInfo().then((info) => {
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) {
        console.error('WGSL compile errors (jumpmap-bake):\n' + errs.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n'));
      }
    });
  }

  const C = GPUShaderStage.COMPUTE;
  const bgl = device.createBindGroupLayout({
    label: 'jumpmap-bake-bgl',
    entries: [
      { binding: 0, visibility: C, buffer: { type: 'uniform' } },
      { binding: 1, visibility: C, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: C, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: C, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: C, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: C, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: C, buffer: { type: 'storage' } },
    ],
  });
  let pipeline = null;
  const ready = device.createComputePipelineAsync({
    label: 'jumpmap-bake-pipe',
    layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
    compute: { module, entryPoint: 'csBakeJump' },
  }).then((p) => {
    pipeline = p;
    return p;
  }).catch((err) => {
    console.error('JumpMap pipeline creation failed:', err);
    return null;
  });

  const paramBuf = device.createBuffer({
    label: 'jumpmap-params',
    size: 80,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const paramAB = new ArrayBuffer(80);
  const paramF32 = new Float32Array(paramAB);
  const paramU32 = new Uint32Array(paramAB);

  // 1x1x1 dummy r16float texture bound when inactive (jumpInv.w = 0)
  const dummyTex = device.createTexture({
    label: 'jumpmap-dummy',
    dimension: '3d',
    size: [1, 1, 1],
    format: 'r16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const dummyView = dummyTex.createView({ dimension: '3d' });
  device.queue.writeTexture(
    { texture: dummyTex },
    new Uint16Array([0]),
    { bytesPerRow: 2, rowsPerImage: 1 },
    [1, 1, 1]
  );

  let bakedTex = null;
  let bakedView = null;
  let bakedDims = [0, 0, 0];
  let stagingBuf = null;
  let version = 1;
  let curMin = [0, 0, 0, 0];
  let curInv = [0, 0, 0, 0];
  let curDims = [1, 1, 1];
  let curActive = false;

  function resolveBuffers(sceneBufs) {
    if (!sceneBufs) return null;
    if (Array.isArray(sceneBufs)) {
      // Matches renderer.js setScene order: [primF, cells, primIdx, lightF, lightIdx, cellMaxY, matF]
      return {
        prims: sceneBufs[0],
        cells: sceneBufs[1],
        primIdx: sceneBufs[2],
        cellMaxY: sceneBufs[5],
        mats: sceneBufs[6],
      };
    }
    return {
      prims: sceneBufs.prims || sceneBufs.primBuf,
      cells: sceneBufs.cells || sceneBufs.cellsBuf,
      primIdx: sceneBufs.primIdx || sceneBufs.primIdxBuf,
      cellMaxY: sceneBufs.cellMaxY || sceneBufs.cellMaxYBuf,
      mats: sceneBufs.mats || sceneBufs.matBuf,
    };
  }

  function bake(encoder, sceneBufs, gridMeta) {
    const bufs = resolveBuffers(sceneBufs);
    const gm = gridMeta && gridMeta.grid ? gridMeta.grid : gridMeta;
    if (!pipeline || !encoder || !bufs || !bufs.prims || !bufs.cells || !bufs.primIdx || !bufs.cellMaxY || !bufs.mats || !gm || !(gm.nx > 0) || !(gm.nz > 0) || !(gm.cs > 0)) {
      if (curActive) version++;
      curMin = [0, 0, 0, 0];
      curInv = [0, 0, 0, 0];
      curDims = [1, 1, 1];
      curActive = false;
      return { view: dummyView, texture: dummyTex, min: curMin, inv: curInv, dims: curDims, version };
    }

    const { minX, minZ, cs, nx, nz, maxY } = gm;
    const minY = gm.minY != null ? gm.minY : 0;
    const spanX = nx * cs;
    const spanZ = nz * cs;
    const spanY = Math.max(maxY - minY + 2, 6);

    const isCity = maxY >= 28;
    const jx = isCity ? clamp(roundUp8(spanX / 1.5), 32, 160) : clamp(roundUp8(spanX / 0.5), 32, 192);
    const jy = isCity ? clamp(roundUp4(spanY / 1.5), 16, 64)  : clamp(roundUp4(spanY / 0.5), 8, 32);
    const jz = isCity ? clamp(roundUp8(spanZ / 1.5), 32, 160) : clamp(roundUp8(spanZ / 0.5), 32, 192);

    const vx = spanX / jx;
    const vy = spanY / jy;
    const vz = spanZ / jz;
    // Exact trilinear error bound + 5mm f16 quantization guard
    const halfDiag = 0.5 * Math.hypot(vx, vy, vz) + 0.005;

    // Conservative search neighborhood scaled so maxSafe always stays well above halfDiag
    // even on giant radius=7..12 mega-cities (800m-1300m span)!
    const targetR = isCity ? clamp(Math.max(8.0, halfDiag * 2.15), 8.0, 20.0) : 4.0;
    const rCells = clamp(Math.ceil(targetR / cs), 1, 3);
    const rBands = clamp(Math.ceil(targetR / BAND), 1, 10);
    const maxSafe = Math.min(rCells * cs, rBands * BAND);
    if (maxSafe <= halfDiag + 0.75) {
      if (curActive) version++;
      curMin = [0, 0, 0, 0];
      curInv = [0, 0, 0, 0];
      curDims = [1, 1, 1];
      curActive = false;
      return { view: dummyView, texture: dummyTex, min: curMin, inv: curInv, dims: curDims, version };
    }

    // 256-byte row alignment required by copyBufferToTexture
    const rowBytes = Math.ceil((jx * 2) / 256) * 256;
    const rowU32 = rowBytes >>> 2;
    const neededBytes = rowBytes * jy * jz;

    if (!stagingBuf || stagingBuf.size < neededBytes) {
      if (stagingBuf) stagingBuf.destroy();
      stagingBuf = device.createBuffer({
        label: 'jumpmap-staging',
        size: neededBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
    }

    let viewChanged = false;
    if (!bakedTex || bakedDims[0] !== jx || bakedDims[1] !== jy || bakedDims[2] !== jz) {
      if (bakedTex) bakedTex.destroy();
      bakedTex = device.createTexture({
        label: 'jumpmap-3d',
        dimension: '3d',
        size: [jx, jy, jz],
        format: 'r16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      bakedView = bakedTex.createView({ dimension: '3d' });
      bakedDims = [jx, jy, jz];
      viewChanged = true;
    }
    if (viewChanged || !curActive) version++;

    paramF32[0] = minX;
    paramF32[1] = minY;
    paramF32[2] = minZ;
    paramF32[3] = maxSafe;
    paramF32[4] = vx;
    paramF32[5] = vy;
    paramF32[6] = vz;
    paramF32[7] = 1 / cs;
    paramF32[8] = minX;
    paramF32[9] = minZ;
    paramF32[10] = cs;
    paramF32[11] = 1 / BAND;
    paramU32[12] = jx >>> 0;
    paramU32[13] = jy >>> 0;
    paramU32[14] = jz >>> 0;
    paramU32[15] = rowU32 >>> 0;
    paramU32[16] = nx >>> 0;
    paramU32[17] = nz >>> 0;
    paramU32[18] = rCells >>> 0;
    paramU32[19] = rBands >>> 0;
    device.queue.writeBuffer(paramBuf, 0, paramAB);

    const bg = device.createBindGroup({
      label: 'jumpmap-bake-bg',
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 1, resource: { buffer: bufs.prims } },
        { binding: 2, resource: { buffer: bufs.cells } },
        { binding: 3, resource: { buffer: bufs.primIdx } },
        { binding: 4, resource: { buffer: bufs.cellMaxY } },
        { binding: 5, resource: { buffer: bufs.mats } },
        { binding: 6, resource: { buffer: stagingBuf } },
      ],
    });

    const pass = encoder.beginComputePass({ label: 'jumpmap-bake' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(
      Math.ceil((jx >>> 1) / 4),
      Math.ceil(jy / 4),
      Math.ceil(jz / 4)
    );
    pass.end();

    encoder.copyBufferToTexture(
      { buffer: stagingBuf, offset: 0, bytesPerRow: rowBytes, rowsPerImage: jy },
      { texture: bakedTex, origin: [0, 0, 0] },
      [jx, jy, jz]
    );

    curMin = [minX, minY, minZ, halfDiag];
    curInv = [1 / spanX, 1 / spanY, 1 / spanZ, 1];
    curDims = [jx, jy, jz];
    curActive = true;

    return {
      view: bakedView,
      texture: bakedTex,
      min: curMin,
      inv: curInv,
      dims: curDims,
      maxSafe,
      version,
    };
  }

  function destroy() {
    if (bakedTex) { bakedTex.destroy(); bakedTex = null; bakedView = null; }
    if (stagingBuf) { stagingBuf.destroy(); stagingBuf = null; }
    dummyTex.destroy();
    paramBuf.destroy();
    curActive = false;
  }

  return {
    bake,
    destroy,
    ready,
    isReady: () => !!pipeline,
    get view() { return curActive && bakedView ? bakedView : dummyView; },
    get texture() { return curActive && bakedTex ? bakedTex : dummyTex; },
    get dummyView() { return dummyView; },
    get dummyTexture() { return dummyTex; },
    get min() { return curMin; },
    get inv() { return curInv; },
    get dims() { return curDims; },
    get active() { return curActive; },
    get version() { return version; },
  };
}
