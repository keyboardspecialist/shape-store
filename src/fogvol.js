// GPU-baked wall-occluded 3D Volumetric Fog & Radiance Grid (rgba16float) — the
// "Ray-Voxel" half of Mykhailo Moroz's R3V (Ray-Ray Ray-Voxel) volumetric rendering.
//
// Runs once per scene load (right after the 3D SDF Jump-Map bake):
//   1. Evaluates shadowed static light scatter at each voxel using the baked jump-map
//      plus static cell/band SDF so fog radiance NEVER leaks through solid walls.
//   2. Applies a 3-pass wall-aware separable polynomial-like blur (X -> Y -> Z) matching
//      R3V's finite-support smooth kernel K(h), packing the result into an `rgba16float`
//      3D texture via core WGSL `pack2x16float` (zero optional WebGPU features required).
//   3. Sampled in fsShade via Simpson's 3/8 rule (4–7 hardware-trilinear taps/px) for
//      zero-noise wall-occluded volumetric fog, and in fsRefl/fsShade as a smooth
//      rough-bounce ambient radiance fallback.
import { BAND, LBAND } from './accel.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const roundUp8 = (v) => Math.ceil(v / 8) * 8;
const roundUp4 = (v) => Math.ceil(v / 4) * 4;

const FOG_BAKE_WGSL = /* wgsl */ `
struct FogParams {
  origin: vec4f,   // minX, minY, minZ, isCity (0=descent, 1=city)
  voxel: vec4f,    // vx, vy, vz, invCs
  grid: vec4f,     // gridMinX, gridMinZ, cs, invBand
  jumpMin: vec4f,  // jMinX, jMinY, jMinZ, jHalfDiag
  jumpInv: vec4f,  // jInvX, jInvY, jInvZ, jActive
  dims: vec4u,     // fx, fy, fz, nx
  extra: vec4u,    // nz, invLBandBits, rowU32, passAxis
};

struct Prim { a: vec4f, b: vec4f };
struct Mat { d: vec4f, e: vec4f };
struct Light { p: vec4f, c: vec4f };

@group(0) @binding(0) var<uniform> fp: FogParams;
@group(0) @binding(1) var<storage, read> prims: array<Prim>;
@group(0) @binding(2) var<storage, read> cells: array<vec4u>;
@group(0) @binding(3) var<storage, read> primIdx: array<u32>;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<storage, read> lightIdx: array<u32>;
@group(0) @binding(6) var<storage, read> cellMaxY: array<f32>;
@group(0) @binding(7) var<storage, read> mats: array<Mat>;
@group(0) @binding(8) var jumpTex: texture_3d<f32>;
@group(0) @binding(9) var jumpSamp: sampler;
@group(0) @binding(10) var<storage, read_write> outGrid: array<vec4f>;

fn primType(pr: Prim) -> u32 { return bitcast<u32>(pr.a.w) & 7u; }
fn primOp(pr: Prim) -> u32 { return (bitcast<u32>(pr.a.w) >> 3u) & 3u; }
fn primMat(pr: Prim) -> u32 { return (bitcast<u32>(pr.a.w) >> 6u) & 15u; }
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
  switch t {
    case 0u: { return sdBox(q, h, primRound(pr)); }
    case 1u: { return sdCyl(q, min(h.x, h.z), h.y); }
    case 2u: { return sdCyl(q.yxz, min(h.y, h.z), h.x); }
    case 3u: { return sdCyl(q.xzy, min(h.x, h.y), h.z); }
    case 4u: { return length(q) - min(h.x, min(h.y, h.z)); }
    default: { return sdPrism(q, h); }
  }
}
fn evalPrimBound(p: vec3f, pr: Prim, need: f32) -> f32 {
  let aw = bitcast<u32>(pr.a.w);
  if (((aw >> 6u) & 15u) == 7u) { return 1e9; } // skip translucent holograms for occlusion
  let bw = bitcast<u32>(pr.b.w);
  if ((aw & 7u) == 0u && (bw & 0xFFFFu) == 0u) {
    let q = abs(p - pr.a.xyz) - pr.b.xyz;
    let qm = max(q.x, max(q.y, q.z));
    if (qm >= need) { return 1e9; }
    let rBits = aw >> 16u;
    if (rBits == 0u) { return length(max(q, vec3f(0.0))) + min(qm, 0.0); }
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

fn bandRange(ci: u32, y: f32) -> vec2u {
  let c = cells[ci];
  let b = u32(max(floor(y * fp.grid.w), 0.0));
  if (b >= c.y) { return vec2u(0u); }
  let o = c.x + 2u * b;
  return vec2u(primIdx[o], primIdx[o + 1u]);
}

fn lightRange(ci: u32, y: f32) -> vec2u {
  let c = cells[ci];
  if (c.w == 0u) { return vec2u(0u); }
  let invLB = bitcast<f32>(fp.extra.y);
  let b = u32(max(floor(y * invLB), 0.0));
  if (b >= c.w) { return vec2u(0u); }
  let o = c.z + 2u * b;
  return vec2u(lightIdx[o], lightIdx[o + 1u]);
}

fn sampleJump(p: vec3f) -> f32 {
  if (fp.jumpInv.w < 0.5) { return 0.0; }
  let uvw = (p - fp.jumpMin.xyz) * fp.jumpInv.xyz;
  if (any(uvw < vec3f(0.0)) || any(uvw > vec3f(1.0))) { return 0.0; }
  return textureSampleLevel(jumpTex, jumpSamp, uvw, 0.0).x - fp.jumpMin.w;
}

fn staticDistAt(p: vec3f) -> f32 {
  let g = (p.xz - fp.grid.xy) * fp.voxel.w;
  let nx = i32(fp.dims.w);
  let nz = i32(fp.extra.x);
  let ix = i32(floor(g.x));
  let iz = i32(floor(g.y));
  if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) { return 4.0; }
  let ci = u32(iz * nx + ix);
  if (p.y > cellMaxY[ci] + 0.05) { return p.y - cellMaxY[ci]; }
  let br = bandRange(ci, p.y);
  let cnt = br.y & 0xFFFFu;
  if (cnt == 0u) { return fp.grid.z * 0.5; }
  let end = br.x + cnt;
  let hasCSG = (br.y & 0x10000u) != 0u;
  var d = 1e9;
  if (!hasCSG) {
    for (var k = br.x; k < end; k++) {
      let dd = evalPrimBound(p, prims[primIdx[k]], d);
      if (dd < d) { d = dd; }
    }
    return d;
  }
  for (var k = br.x; k < end; k++) {
    let i = primIdx[k];
    let pr = prims[i];
    let op = primOp(pr);
    var need = d;
    if (op == 1u) { need = -d; } else if (op == 2u) { need = d + mats[i].e.z; }
    let dd = evalPrimBound(p, pr, need);
    if (dd >= 1e8) { continue; }
    if (op == 0u) { d = min(d, dd); }
    else if (op == 1u) { d = max(d, -dd); }
    else {
      let kk = max(mats[i].e.z, 1e-3);
      let hh = clamp(0.5 + 0.5 * (dd - d) / kk, 0.0, 1.0);
      d = mix(dd, d, hh) - kk * hh * (1.0 - hh);
    }
  }
  return d;
}

// Fast 14-step SDF visibility march from voxel center toward a light source
fn traceLightVis(p0: vec3f, p1: vec3f, dist: f32) -> f32 {
  if (dist < 0.35) { return 1.0; }
  let dir = (p1 - p0) / dist;
  let tEnd = max(dist - 0.55, 0.0);
  var t = 0.25;
  var vis = 1.0;
  for (var s = 0; s < 14; s++) {
    if (t >= tEnd) { break; }
    let q = p0 + dir * t;
    let j = sampleJump(q);
    var d = j;
    if (d < 0.22) {
      d = staticDistAt(q);
    }
    if (d < 0.04) { return 0.0; }
    vis = min(vis, clamp(d * 2.2, 0.0, 1.0));
    t += max(d, 0.25);
  }
  return vis;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= fp.dims.x || gid.y >= fp.dims.y || gid.z >= fp.dims.z) { return; }
  let idx = (gid.z * fp.dims.y + gid.y) * fp.dims.x + gid.x;
  let p = fp.origin.xyz + (vec3f(gid) + vec3f(0.5)) * fp.voxel.xyz;

  // Check if voxel is inside solid static geometry
  let j0 = sampleJump(p);
  var d0 = j0;
  if (d0 < 0.15) {
    d0 = staticDistAt(p);
  }
  if (d0 < 0.02) {
    outGrid[idx] = vec4f(0.0, 0.0, 0.0, 0.0);
    return;
  }

  let isCity = fp.origin.w > 0.5;
  let g = (p.xz - fp.grid.xy) * fp.voxel.w;
  let nx = i32(fp.dims.w);
  let nz = i32(fp.extra.x);
  let ix = clamp(i32(floor(g.x)), 0, nx - 1);
  let iz = clamp(i32(floor(g.y)), 0, nz - 1);
  let ci = u32(iz * nx + ix);
  let lr = lightRange(ci, p.y);

  var rad = vec3f(0.0);
  let lEnd = min(lr.x + lr.y, lr.x + 18u);
  for (var k = lr.x; k < lEnd; k++) {
    let L = lights[lightIdx[k]];
    let lv = L.p.xyz - p;
    let d2 = dot(lv, lv);
    let r2 = L.p.w * L.p.w;
    if (d2 >= r2) { continue; }
    let d = sqrt(d2);
    let win = 1.0 - d2 / r2;
    let falloff = (win * win) / (d2 + select(2.2, 12.0, isCity));
    let strength = L.c.w * falloff * select(6.5, 18.0, isCity);
    if (strength < 0.002) { continue; }
    let vis = traceLightVis(p, L.p.xyz, d);
    // Keep tiny 4% wrap-around for soft multi-bounce feel around doorway corners
    rad += L.c.rgb * strength * (vis * 0.96 + 0.04 * smoothstep(0.0, 0.4, d0));
  }

  // Clamp extreme hotspots near bulb centers so the coarse voxel grid stays smooth (R3V K(h))
  let lm = dot(rad, vec3f(0.2126, 0.7152, 0.0722));
  let maxLum = select(3.2, 4.5, isCity);
  if (lm > maxLum) { rad *= maxLum / lm; }

  // Height-shaped fog density: slightly denser near floor/street canyons, tapering aloft
  let yNorm = (f32(gid.y) + 0.5) / f32(fp.dims.y);
  let open = smoothstep(0.02, 0.35, d0) * mix(1.0, 0.38, yNorm);
  outGrid[idx] = vec4f(rad, open);
}
`;

// Wall-aware 3-axis separable polynomial-like smooth kernel (radius = 2 voxels),
// packing the final Z pass directly into rgba16float staging buffer for copyBufferToTexture.
const FOG_BLUR_WGSL = /* wgsl */ `
struct BlurParams {
  dims: vec4u, // fx, fy, fz, axis (0=X, 1=Y, 2=Z+pack)
  pack: vec4u, // rowU32, 0, 0, 0
};

@group(0) @binding(0) var<uniform> bp: BlurParams;
@group(0) @binding(1) var<storage, read> srcGrid: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dstGrid: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> packBuf: array<u32>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let fx = bp.dims.x; let fy = bp.dims.y; let fz = bp.dims.z;
  if (gid.x >= fx || gid.y >= fy || gid.z >= fz) { return; }
  let idx = (gid.z * fy + gid.y) * fx + gid.x;
  let c0 = srcGrid[idx];
  var res = vec4f(0.0);
  if (c0.w > 0.001) {
    let axis = bp.dims.w;
    let wts = array<f32, 5>(0.09, 0.22, 0.38, 0.22, 0.09);
    var acc = vec3f(0.0);
    var wSum = 0.0;
    var dAcc = 0.0;
    var dW = 0.0;
    let lim = i32(select(select(fz, fy, axis == 1u), fx, axis == 0u));
    let baseC = i32(select(select(gid.z, gid.y, axis == 1u), gid.x, axis == 0u));
    for (var s = -2; s <= 2; s++) {
      let cc = clamp(baseC + s, 0, lim - 1);
      var q = gid;
      if (axis == 0u) { q.x = u32(cc); }
      else if (axis == 1u) { q.y = u32(cc); }
      else { q.z = u32(cc); }
      let v = srcGrid[(q.z * fy + q.y) * fx + q.x];
      let kw = wts[s + 2];
      // Wall-aware: never blur radiance across solid zero-density walls!
      let openW = select(0.0, 1.0, v.w > 0.001);
      let ww = kw * openW;
      acc += v.rgb * ww;
      wSum += ww;
      dAcc += v.w * kw;
      dW += kw;
    }
    res = vec4f(acc / max(wSum, 1e-4), dAcc / max(dW, 1e-4));
  }

  if (bp.dims.w < 2u) {
    dstGrid[idx] = res;
  } else {
    let uOff = (gid.z * fy + gid.y) * bp.pack.x + gid.x * 2u;
    packBuf[uOff] = pack2x16float(res.xy);
    packBuf[uOff + 1u] = pack2x16float(res.zw);
  }
}
`;

export function createFogVolumeBaker(device) {
  const bakeMod = device.createShaderModule({ label: 'fogvol-bake', code: FOG_BAKE_WGSL });
  const blurMod = device.createShaderModule({ label: 'fogvol-blur', code: FOG_BLUR_WGSL });

  const bakeBgl = device.createBindGroupLayout({
    label: 'fogvol-bake-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 8, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '3d' } },
      { binding: 9, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
      { binding: 10, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  let bakePipe = null;
  let blurPipe = null;
  const blurBgl = device.createBindGroupLayout({
    label: 'fogvol-blur-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const ready = Promise.all([
    device.createComputePipelineAsync({
      label: 'fogvol-bake-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bakeBgl] }),
      compute: { module: bakeMod, entryPoint: 'main' },
    }),
    device.createComputePipelineAsync({
      label: 'fogvol-blur-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [blurBgl] }),
      compute: { module: blurMod, entryPoint: 'main' },
    }),
  ]).then(([bp, blp]) => {
    bakePipe = bp;
    blurPipe = blp;
    return true;
  }).catch((err) => {
    console.error('FogVolume pipeline creation failed:', err);
    return false;
  });

  const jumpSamp = device.createSampler({
    magFilter: 'linear', minFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
  });

  const bakeParamBuf = device.createBuffer({ label: 'fogvol-bake-u', size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const blurParamBufs = [0, 1, 2].map((i) =>
    device.createBuffer({ label: `fogvol-blur-u-${i}`, size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  );
  const bakeAB = new ArrayBuffer(112);
  const bakeF32 = new Float32Array(bakeAB);
  const bakeU32 = new Uint32Array(bakeAB);
  const blurParamU32 = new Uint32Array(8);

  // 1x1x1 dummy rgba16float 3D texture
  const dummyTex = device.createTexture({
    label: 'fogvol-dummy', dimension: '3d', size: [1, 1, 1], format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: dummyTex }, new Uint16Array([0, 0, 0, 0]), { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
  const dummyView = dummyTex.createView({ dimension: '3d' });

  let bufA = null, bufB = null, packBuf = null;
  let bakedTex = null, bakedView = null;
  let bakedDims = [0, 0, 0];
  let curMin = [0, 0, 0, 0];
  let curInv = [0, 0, 0, 0];
  let curActive = false;

  function bake(encoder, sceneBufs, gridMeta, jumpObj) {
    const gm = gridMeta && gridMeta.grid ? gridMeta.grid : gridMeta;
    if (!bakePipe || !blurPipe || !encoder || !Array.isArray(sceneBufs) || sceneBufs.length < 7 || !gm || !(gm.nx > 0) || !(gm.nz > 0) || !(gm.cs > 0)) {
      curMin = [0, 0, 0, 0];
      curInv = [0, 0, 0, 0];
      curActive = false;
      return { view: dummyView, min: curMin, inv: curInv, dims: [1, 1, 1] };
    }

    const { minX, minZ, cs, nx, nz, maxY } = gm;
    const isCity = maxY >= 28;
    const spanX = nx * cs;
    const spanZ = nz * cs;
    // Descent: cover floor surface (y~3 or y~0) up to 7.5m above floor; City: street canyon 0..min(maxY, 84)
    const minY = isCity ? 0.0 : (gm.minY != null ? gm.minY : 0.0);
    const spanY = isCity ? clamp(maxY * 0.78, 28, 84) : Math.max(maxY - minY + 1.5, 7.5);

    const fx = 64;
    const fy = isCity ? 12 : 8;
    const fz = 64;
    const vx = spanX / fx;
    const vy = spanY / fy;
    const vz = spanZ / fz;

    const gridBytes = fx * fy * fz * 16;
    const rowBytes = Math.ceil((fx * 8) / 256) * 256; // 64*8 = 512B exact
    const rowU32 = rowBytes >>> 2;
    const packBytes = rowBytes * fy * fz;

    if (!bufA || bufA.size < gridBytes) {
      if (bufA) bufA.destroy();
      if (bufB) bufB.destroy();
      bufA = device.createBuffer({ label: 'fogvol-a', size: gridBytes, usage: GPUBufferUsage.STORAGE });
      bufB = device.createBuffer({ label: 'fogvol-b', size: gridBytes, usage: GPUBufferUsage.STORAGE });
    }
    if (!packBuf || packBuf.size < packBytes) {
      if (packBuf) packBuf.destroy();
      packBuf = device.createBuffer({ label: 'fogvol-pack', size: packBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    }
    if (!bakedTex || bakedDims[0] !== fx || bakedDims[1] !== fy || bakedDims[2] !== fz) {
      if (bakedTex) bakedTex.destroy();
      bakedTex = device.createTexture({
        label: 'fogvol-3d', dimension: '3d', size: [fx, fy, fz], format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      bakedView = bakedTex.createView({ dimension: '3d' });
      bakedDims = [fx, fy, fz];
    }

    const jMin = (jumpObj && jumpObj.min) || [0, 0, 0, 0];
    const jInv = (jumpObj && jumpObj.inv) || [0, 0, 0, 0];
    const jView = (jumpObj && jumpObj.view) || null;

    bakeF32[0] = minX; bakeF32[1] = minY; bakeF32[2] = minZ; bakeF32[3] = isCity ? 1 : 0;
    bakeF32[4] = vx; bakeF32[5] = vy; bakeF32[6] = vz; bakeF32[7] = 1 / cs;
    bakeF32[8] = minX; bakeF32[9] = minZ; bakeF32[10] = cs; bakeF32[11] = 1 / BAND;
    bakeF32[12] = jMin[0]; bakeF32[13] = jMin[1]; bakeF32[14] = jMin[2]; bakeF32[15] = jMin[3];
    bakeF32[16] = jInv[0]; bakeF32[17] = jInv[1]; bakeF32[18] = jInv[2]; bakeF32[19] = jView ? jInv[3] : 0;
    bakeU32[20] = fx; bakeU32[21] = fy; bakeU32[22] = fz; bakeU32[23] = nx >>> 0;
    bakeU32[24] = nz >>> 0;
    bakeF32[25] = 1 / LBAND;
    bakeU32[26] = rowU32 >>> 0;
    bakeU32[27] = 0;
    device.queue.writeBuffer(bakeParamBuf, 0, bakeAB);

    blurParamU32[0] = fx; blurParamU32[1] = fy; blurParamU32[2] = fz;
    blurParamU32[4] = rowU32; blurParamU32[5] = 0; blurParamU32[6] = 0; blurParamU32[7] = 0;
    for (let axis = 0; axis < 3; axis++) {
      blurParamU32[3] = axis;
      device.queue.writeBuffer(blurParamBufs[axis], 0, blurParamU32);
    }

    const bakeBg = device.createBindGroup({
      layout: bakeBgl,
      entries: [
        { binding: 0, resource: { buffer: bakeParamBuf } },
        { binding: 1, resource: { buffer: sceneBufs[0] } },
        { binding: 2, resource: { buffer: sceneBufs[1] } },
        { binding: 3, resource: { buffer: sceneBufs[2] } },
        { binding: 4, resource: { buffer: sceneBufs[3] } },
        { binding: 5, resource: { buffer: sceneBufs[4] } },
        { binding: 6, resource: { buffer: sceneBufs[5] } },
        { binding: 7, resource: { buffer: sceneBufs[6] } },
        { binding: 8, resource: jView || dummyView },
        { binding: 9, resource: jumpSamp },
        { binding: 10, resource: { buffer: bufA } },
      ],
    });
    const blurBg0 = device.createBindGroup({
      layout: blurBgl,
      entries: [
        { binding: 0, resource: { buffer: blurParamBufs[0] } },
        { binding: 1, resource: { buffer: bufA } },
        { binding: 2, resource: { buffer: bufB } },
        { binding: 3, resource: { buffer: packBuf } },
      ],
    });
    const blurBg1 = device.createBindGroup({
      layout: blurBgl,
      entries: [
        { binding: 0, resource: { buffer: blurParamBufs[1] } },
        { binding: 1, resource: { buffer: bufB } },
        { binding: 2, resource: { buffer: bufA } },
        { binding: 3, resource: { buffer: packBuf } },
      ],
    });
    const blurBg2 = device.createBindGroup({
      layout: blurBgl,
      entries: [
        { binding: 0, resource: { buffer: blurParamBufs[2] } },
        { binding: 1, resource: { buffer: bufA } },
        { binding: 2, resource: { buffer: bufB } },
        { binding: 3, resource: { buffer: packBuf } },
      ],
    });

    const wgX = Math.ceil(fx / 4), wgY = Math.ceil(fy / 4), wgZ = Math.ceil(fz / 4);
    const cp = encoder.beginComputePass({ label: 'fogvol-bake-and-blur' });
    cp.setPipeline(bakePipe); cp.setBindGroup(0, bakeBg); cp.dispatchWorkgroups(wgX, wgY, wgZ);
    cp.setPipeline(blurPipe); cp.setBindGroup(0, blurBg0); cp.dispatchWorkgroups(wgX, wgY, wgZ);
    cp.setPipeline(blurPipe); cp.setBindGroup(0, blurBg1); cp.dispatchWorkgroups(wgX, wgY, wgZ);
    cp.setPipeline(blurPipe); cp.setBindGroup(0, blurBg2); cp.dispatchWorkgroups(wgX, wgY, wgZ);
    cp.end();

    encoder.copyBufferToTexture(
      { buffer: packBuf, offset: 0, bytesPerRow: rowBytes, rowsPerImage: fy },
      { texture: bakedTex, origin: [0, 0, 0] },
      [fx, fy, fz]
    );

    curMin = [minX, minY, minZ, isCity ? 1 : 0];
    curInv = [1 / spanX, 1 / spanY, 1 / spanZ, 1];
    curActive = true;
    return { view: bakedView, min: curMin, inv: curInv, dims: [fx, fy, fz] };
  }

  function destroy() {
    if (bakedTex) { bakedTex.destroy(); bakedTex = null; bakedView = null; }
    if (bufA) { bufA.destroy(); bufA = null; }
    if (bufB) { bufB.destroy(); bufB = null; }
    if (packBuf) { packBuf.destroy(); packBuf = null; }
    dummyTex.destroy();
    bakeParamBuf.destroy();
    blurParamBufs.forEach((b) => b.destroy());
    curActive = false;
  }

  return {
    bake,
    destroy,
    ready,
    isReady: () => !!(bakePipe && blurPipe),
    get view() { return curActive && bakedView ? bakedView : dummyView; },
    get dummyView() { return dummyView; },
    get min() { return curMin; },
    get inv() { return curInv; },
    get active() { return curActive; },
  };
}
