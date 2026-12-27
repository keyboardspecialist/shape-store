// WebGPU setup.
//
// Per frame (deferred SDF pipeline):
//   primary   - lean full-res primary raymarch + direct materials/lights into a 4-target
//               G-buffer (direct+rough, diff+octN.x, Fresnel+octN.y, albedo+T) + depth32float
//   shadow    - (q >= 1) dedicated material-free half-res shadow raymarch
//   refl      - (q >= 1) dedicated half-res mirror reflection raymarch (matte/sky early-out)
//   gi        - (q >= 2) dedicated quarter-res 1-bounce diffuse GI raymarch
//   temporal  - (q >= 2) unified normal+depth-aware upsample + 2x2 depth-aware accumulation
//   denoise   - (q >= 2) separable bilateral filter -> linear HDR (q1: 1-pass upsample+combine; q0: 1-tap combine)
//   bloom     - UV-exact 13-tap downsample / 4-tap bilinear upsample chain (skipped when bloom == 0)
//   final     - 1-tap native or 5-tap Catmull-Rom upscale, bloom, exposure, tonemap
import { SHADER_PRIMARY, SHADER_SHADOW, SHADER_SECONDARY } from './shader.js';
import { TEMPORAL, DENOISE_H, COMPOSITE, BLOOM_DOWN, BLOOM_UP, FINAL } from './post.js';
import { createVolumeAtlas } from './sdf/volume_atlas.js';
import { createTextureAtlas } from './sdf/tex_atlas.js';

export const UNIFORM_VEC4S = 21; // what callers fill in; the renderer appends 7 + 9 + 2 more
const U_VEC4S = UNIFORM_VEC4S + 7 + 9 + 2;
export const MAX_ACTORS = 256;
export const ACTOR_FLOATS = 24;
export const MAX_DLIGHTS = 48;
export const DLIGHT_FLOATS = 8;
export const MAX_CRATERS = 48;
export const MAX_COOP_EXTRA = 3; // P2..P4 full SDF characters (6 vec4f each)
const GRID_V4 = 32; // 64 cells x 2 u32 = 32 vec4f
const COOP_V4 = MAX_COOP_EXTRA * 6;
const ACGRID_V4_COUNT = 128; // 64 cells x 8 u32 (256-bit mask per cell) = 128 vec4f
const SHMASK_V4_COUNT = 2;   // 8 u32 (256-bit shadow-caster mask) = 2 vec4f
const RIG_HDR_V4_COUNT = 136;  // 68 runtime SDF rig slots x 2 vec4f
const RIG_PRIM_V4_COUNT = 2048; // 512 runtime SDF primitives x 4 vec4f (64B each)
const TOTAL_V4 = MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2 + MAX_ACTORS + GRID_V4 * 2 + COOP_V4 + ACGRID_V4_COUNT + SHMASK_V4_COUNT + RIG_HDR_V4_COUNT + RIG_PRIM_V4_COUNT;

// Bitmask for non-shadow actor types [4, 5, 6, 7, 9, 11, 12, 14] (16+32+64+128+512+2048+4096+16384 = 0x5AF0)
const NO_SHADOW_MASK = 0x5AF0;

function buildMaskGrid(f32, count, stride, radScale, radBias, maskOut, gridOut) {
  maskOut.fill(0);
  if (count <= 0) { gridOut[0] = gridOut[1] = gridOut[2] = gridOut[3] = 0; return; }
  let minX = 1e9, minZ = 1e9, maxX = -1e9, maxZ = -1e9;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const x = f32[o], z = f32[o + 2], r = f32[o + 3] * radScale + radBias;
    if (x - r < minX) minX = x - r;
    if (z - r < minZ) minZ = z - r;
    if (x + r > maxX) maxX = x + r;
    if (z + r > maxZ) maxZ = z + r;
  }
  const invX = 8 / Math.max(maxX - minX, 1e-3);
  const invZ = 8 / Math.max(maxZ - minZ, 1e-3);
  gridOut[0] = minX; gridOut[1] = minZ; gridOut[2] = invX; gridOut[3] = invZ;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const x = f32[o], z = f32[o + 2], r = f32[o + 3] * radScale + radBias;
    const x0 = Math.max(0, Math.min(7, Math.floor((x - r - minX) * invX)));
    const x1 = Math.max(0, Math.min(7, Math.floor((x + r - minX) * invX)));
    const z0 = Math.max(0, Math.min(7, Math.floor((z - r - minZ) * invZ)));
    const z1 = Math.max(0, Math.min(7, Math.floor((z + r - minZ) * invZ)));
    const word = i >> 5, bit = (1 << (i & 31)) >>> 0;
    for (let gz = z0; gz <= z1; gz++) {
      for (let gx = x0; gx <= x1; gx++) {
        maskOut[(gz * 8 + gx) * 2 + word] = (maskOut[(gz * 8 + gx) * 2 + word] | bit) >>> 0;
      }
    }
  }
}

export async function createRenderer(canvas) {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter found.');
  const requiredFeatures = adapter.features.has('rg11b10ufloat-renderable') ? ['rg11b10ufloat-renderable'] : [];
  const device = await adapter.requestDevice(requiredFeatures.length ? { requiredFeatures } : undefined);
  device.lost.then((info) => console.error('WebGPU device lost:', info.message));

  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  async function compile(code, name) {
    const m = device.createShaderModule({ code, label: name });
    const info = await m.getCompilationInfo();
    const errors = info.messages.filter((x) => x.type === 'error');
    if (errors.length) throw new Error(`WGSL compile errors (${name}):\n` + errors.map((x) => `${x.lineNum}:${x.linePos} ${x.message}`).join('\n'));
    return m;
  }
  const mPrimary = await compile(SHADER_PRIMARY, 'primary');
  const mShadow = await compile(SHADER_SHADOW, 'shadow');
  const mSecondary = await compile(SHADER_SECONDARY, 'secondary');
  const mTemporal = await compile(TEMPORAL, 'temporal');
  const mDenoiseH = await compile(DENOISE_H, 'denoise-h');
  const mComposite = await compile(COMPOSITE, 'composite');
  const mDown = await compile(BLOOM_DOWN, 'bloom-down');
  const mUp = await compile(BLOOM_UP, 'bloom-up');
  const mFinal = await compile(FINAL, 'final');

  // explicit scene layout shared by primary, shadow, secondary (refl/GI), and pick
  const F = GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
      .concat([1, 2, 3, 4, 5, 6, 7, 8].map((b) => ({ binding: b, visibility: F, buffer: { type: 'read-only-storage' } })))
      .concat([
        { binding: 9, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 10, visibility: F, sampler: { type: 'filtering' } },
        { binding: 11, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 12, visibility: F, sampler: { type: 'filtering' } },
      ]),
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const HDR = 'rgba16float';
  const HDR_NO_A = device.features.has('rg11b10ufloat-renderable') ? 'rg11b10ufloat' : HDR;
  const GBUF = [HDR, HDR, HDR, 'rgba8unorm'];
  const bglSec = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 3, visibility: F, texture: { sampleType: 'unfilterable-float' } },
    ],
  });
  const secLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl, bglSec] });

  device.pushErrorScope('validation');
  const tri = { topology: 'triangle-list' };
  const pipeline = device.createRenderPipeline({
    layout, vertex: { module: mPrimary, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mPrimary, entryPoint: 'fs', targets: GBUF.map((f) => ({ format: f })) },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });
  const pickPipeline = device.createRenderPipeline({
    layout, vertex: { module: mPrimary, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mPrimary, entryPoint: 'fsPick', targets: [{ format: 'rgba32float' }] },
  });
  const pShadow = device.createRenderPipeline({
    layout: secLayout, vertex: { module: mShadow, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mShadow, entryPoint: 'fsShadow', targets: [{ format: HDR }] },
  });
  const pRefl = device.createRenderPipeline({
    layout: secLayout, vertex: { module: mSecondary, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mSecondary, entryPoint: 'fsRefl', targets: [{ format: HDR }] },
  });
  const pGI = device.createRenderPipeline({
    layout: secLayout, vertex: { module: mSecondary, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: mSecondary, entryPoint: 'fsGI', targets: [{ format: HDR }] },
  });
  const post = (m, entry, formats) => device.createRenderPipeline({
    layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: m, entryPoint: entry, targets: formats.map((f) => ({ format: f })) },
  });
  const pTemporal = post(mTemporal, 'fs', [HDR, HDR_NO_A]);
  const pDenoiseH = post(mDenoiseH, 'fsH', [HDR, HDR_NO_A]);
  const pCompV = post(mComposite, 'fsV', [HDR_NO_A]);
  const pCompQ1 = post(mComposite, 'fsQ1', [HDR_NO_A]);
  const pCompFast = post(mComposite, 'fsFast', [HDR_NO_A]);
  const pDownK = post(mDown, 'fsDownKaris', [HDR_NO_A]);
  const pDown = post(mDown, 'fsDown', [HDR_NO_A]);
  const pUp = post(mUp, 'fs', [HDR_NO_A]);
  const pFinal = post(mFinal, 'fs', [format]);
  const perr = await device.popErrorScope();
  if (perr) throw new Error('Pipeline error: ' + perr.message);

  const uniformBuf = device.createBuffer({ size: U_VEC4S * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const postBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pickTex = device.createTexture({ size: [1, 1], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const pickTexView = pickTex.createView();
  const pickBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  let pickBusy = false;
  let buffers = [];
  let bindGroup = null;
  const volumeAtlas = createVolumeAtlas(device);
  const textureAtlas = createTextureAtlas(device);
  let boundAtlasVer = -1;
  let boundTexVer = -1;

  function rebuildSceneBindGroup() {
    if (!buffers.length) return;
    boundAtlasVer = volumeAtlas.version;
    boundTexVer = textureAtlas.version;
    bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: uniformBuf } }]
        .concat(buffers.map((b, i) => ({ binding: i + 1, resource: { buffer: b } })))
        .concat([
          { binding: 8, resource: { buffer: actorBuf } },
          { binding: 9, resource: volumeAtlas.view },
          { binding: 10, resource: volumeAtlas.sampler },
          { binding: 11, resource: textureAtlas.view },
          { binding: 12, resource: textureAtlas.sampler },
        ]),
    });
  }

  const DLIGHT_OFF = MAX_ACTORS * 6 * 16;
  const CRATER_OFF = (MAX_ACTORS * 6 + MAX_DLIGHTS * 2) * 16;
  const BOUNDS_OFF = (MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2) * 16;
  const DLGRID_OFF = (MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2 + MAX_ACTORS) * 16;
  const CRGRID_OFF = DLGRID_OFF + GRID_V4 * 16;
  const COOP_OFF = CRGRID_OFF + GRID_V4 * 16;
  const ACGRID_OFF = COOP_OFF + COOP_V4 * 16;
  const RIG_HDR_OFF = ACGRID_OFF + (ACGRID_V4_COUNT + SHMASK_V4_COUNT) * 16;
  const RIG_PRIM_OFF = RIG_HDR_OFF + RIG_HDR_V4_COUNT * 16;
  const actorBuf = device.createBuffer({ size: TOTAL_V4 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

  const boundsStaging = new Float32Array(MAX_ACTORS * 4);
  const dlMask = new Uint32Array(128);
  const crMask = new Uint32Array(128);
  const dlGridMeta = new Float32Array(4);
  const crGridMeta = new Float32Array(4);
  // Contiguous staging for ACGRID (512 u32) + SHMASK (8 u32) -> single writeBuffer upload
  const acGridAndSh = new Uint32Array(512 + 8);
  const acMask = acGridAndSh.subarray(0, 512);
  const shMask = acGridAndSh.subarray(512, 520);
  const acGridMeta = new Float32Array(4);
  let acMinY = 0, acMaxY = 0, acOccLo = 0, acOccHi = 0, allActorMaxY = 0;

  const state = {
    frame: 0, reset: true, prev: new Float32Array(16), hasPrev: false,
    splitCount: 0, activePlayers: 1, splitCams: new Float32Array(16), prevSplit: new Float32Array(16),
    hasPrevSplit: false, hasSplitCamData: false,
    actorCount: 0, dlightCount: 0, quality: 2, scale: 1, bloom: 0.045,
  };

  function setScene(g) {
    const arrs = [g.primF, g.cells, g.primIdx, g.lightF, g.lightIdx, g.cellMaxY, g.matF];
    let changed = !bindGroup || buffers.length !== arrs.length;
    for (let i = 0; i < arrs.length; i++) {
      const data = arrs[i];
      const needed = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
      let buf = buffers[i];
      if (!buf || buf.size < needed) {
        if (buf) buf.destroy();
        buf = device.createBuffer({ size: needed, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        buffers[i] = buf;
        changed = true;
      }
      if (data.byteLength > 0) {
        device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
      }
    }
    if (changed || boundAtlasVer !== volumeAtlas.version || boundTexVer !== textureAtlas.version) {
      rebuildSceneBindGroup();
    }
    crGridMeta.fill(0);
    dlGridMeta.fill(0);
    acGridMeta.fill(0);
    acMinY = 0; acMaxY = 0; acOccLo = 0; acOccHi = 0; allActorMaxY = 0;
    state.actorCount = 0;
    state.dlightCount = 0;
    state.reset = true;
    state.hasPrev = false;
    state.hasPrevSplit = false;
  }

  function setSplitCameras(splitCount, camPositions, activePlayers) {
    const sc = splitCount >= 3 ? 4 : splitCount >= 2 ? 2 : 0;
    const defaultActive = camPositions && camPositions.length ? camPositions.length : 1;
    const ap = Math.max(1, Math.min(4, (activePlayers != null ? activePlayers : defaultActive) | 0));
    if (sc !== state.splitCount || ap !== state.activePlayers) {
      state.splitCount = sc;
      state.activePlayers = ap;
      state.reset = true;
      state.hasPrev = false;
      state.hasPrevSplit = false;
    }
    if (sc > 0 && camPositions && camPositions.length > 0) {
      const fb = camPositions[0];
      for (let i = 0; i < 4; i++) {
        const c = camPositions[i] || fb;
        const o = i * 4;
        state.splitCams[o] = c[0] || 0;
        state.splitCams[o + 1] = c[1] || 0;
        state.splitCams[o + 2] = c[2] || 0;
        state.splitCams[o + 3] = 0;
      }
      state.hasSplitCamData = true;
    } else {
      state.hasSplitCamData = false;
    }
  }

  function setActors(f32, count, lights, nLights) {
    const na = Math.min(count, MAX_ACTORS);
    if (na > 0) {
      device.queue.writeBuffer(actorBuf, 0, f32.buffer, f32.byteOffset, na * ACTOR_FLOATS * 4);
      acGridAndSh.fill(0);
      let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
      let maxAllY = -1e9;
      let nonSmoke = 0;
      for (let i = 0; i < na; i++) {
        const o = i * ACTOR_FLOATS, bo = i * 4;
        const ty = Math.round(f32[o + 3]);
        let bx, by, bz, bw;
        if (ty === 14) {
          // world-space beam segment (a.xyz -> e.xyz): bounding sphere around midpoint
          const ax = f32[o], ay = f32[o + 1], az = f32[o + 2];
          const ex = f32[o + 16], ey = f32[o + 17], ez = f32[o + 18];
          bx = 0.5 * (ax + ex);
          by = 0.5 * (ay + ey);
          bz = 0.5 * (az + ez);
          bw = -(0.5 * Math.hypot(ex - ax, ey - ay, ez - az) + f32[o + 12] * 1.3 + 0.5);
        } else {
          bx = f32[o];
          by = f32[o + 1] + f32[o + 15];
          bz = f32[o + 2];
          const br = f32[o + 14];
          bw = ty === 10 ? 0 : ((ty & ~31) === 0 && ((1 << ty) & NO_SHADOW_MASK) !== 0) ? -br : br;
        }
        boundsStaging[bo] = bx;
        boundsStaging[bo + 1] = by;
        boundsStaging[bo + 2] = bz;
        boundsStaging[bo + 3] = bw;
        if (bw === 0) {
          const topY = f32[o + 1] + f32[o + 14];
          if (topY > maxAllY) maxAllY = topY;
        } else {
          nonSmoke++;
          const rp = (bw < 0 ? -bw : bw) + 0.02;
          if (bx - rp < minX) minX = bx - rp;
          if (bx + rp > maxX) maxX = bx + rp;
          if (by - rp < minY) minY = by - rp;
          if (by + rp > maxY) maxY = by + rp;
          if (bz - rp < minZ) minZ = bz - rp;
          if (bz + rp > maxZ) maxZ = bz + rp;
          if (by + rp > maxAllY) maxAllY = by + rp;
          if (bw > 0) {
            const w = i >> 5;
            shMask[w] = (shMask[w] | (1 << (i & 31))) >>> 0;
          }
        }
      }
      device.queue.writeBuffer(actorBuf, BOUNDS_OFF, boundsStaging.buffer, 0, na * 16);
      allActorMaxY = maxAllY > -1e8 ? maxAllY : 0;
      if (nonSmoke > 0) {
        const invX = 8 / Math.max(maxX - minX, 1e-3);
        const invZ = 8 / Math.max(maxZ - minZ, 1e-3);
        acGridMeta[0] = minX; acGridMeta[1] = minZ; acGridMeta[2] = invX; acGridMeta[3] = invZ;
        acMinY = minY; acMaxY = maxY;
        let occLo = 0, occHi = 0;
        for (let i = 0; i < na; i++) {
          const bo = i * 4;
          const bw = boundsStaging[bo + 3];
          if (bw === 0) continue;
          const x = boundsStaging[bo], z = boundsStaging[bo + 2];
          const rp = (bw < 0 ? -bw : bw) + 0.02;
          const x0 = Math.max(0, Math.min(7, Math.floor((x - rp - minX) * invX)));
          const x1 = Math.max(0, Math.min(7, Math.floor((x + rp - minX) * invX)));
          const z0 = Math.max(0, Math.min(7, Math.floor((z - rp - minZ) * invZ)));
          const z1 = Math.max(0, Math.min(7, Math.floor((z + rp - minZ) * invZ)));
          const word = i >> 5, bit = (1 << (i & 31)) >>> 0;
          for (let gz = z0; gz <= z1; gz++) {
            const row = gz * 8;
            for (let gx = x0; gx <= x1; gx++) {
              const cell = row + gx;
              const idx = cell * 8 + word;
              acMask[idx] = (acMask[idx] | bit) >>> 0;
              if (cell < 32) occLo = (occLo | (1 << cell)) >>> 0;
              else occHi = (occHi | (1 << (cell - 32))) >>> 0;
            }
          }
        }
        acOccLo = occLo; acOccHi = occHi;
        device.queue.writeBuffer(actorBuf, ACGRID_OFF, acGridAndSh.buffer, acGridAndSh.byteOffset, acGridAndSh.byteLength);
      } else {
        acGridMeta[0] = acGridMeta[1] = acGridMeta[2] = acGridMeta[3] = 0;
        acMinY = 0; acMaxY = 0; acOccLo = 0; acOccHi = 0;
      }
    } else {
      acGridMeta[0] = acGridMeta[1] = acGridMeta[2] = acGridMeta[3] = 0;
      acMinY = 0; acMaxY = 0; acOccLo = 0; acOccHi = 0;
      allActorMaxY = 0;
    }
    state.actorCount = na;
    state.dlightCount = 0;
    if (lights && nLights > 0) {
      const n = Math.min(nLights, MAX_DLIGHTS);
      device.queue.writeBuffer(actorBuf, DLIGHT_OFF, lights.buffer, lights.byteOffset, n * DLIGHT_FLOATS * 4);
      buildMaskGrid(lights, n, DLIGHT_FLOATS, 1.0, 0.05, dlMask, dlGridMeta);
      device.queue.writeBuffer(actorBuf, DLGRID_OFF, dlMask.buffer, 0, dlMask.byteLength);
      state.dlightCount = n;
    } else {
      dlGridMeta.fill(0);
    }
  }

  function setCraters(f32, n) {
    const nc = Math.min(n, MAX_CRATERS);
    if (nc > 0) {
      device.queue.writeBuffer(actorBuf, CRATER_OFF, f32.buffer, f32.byteOffset, nc * DLIGHT_FLOATS * 4);
      buildMaskGrid(f32, nc, DLIGHT_FLOATS, 1.65, 0.1, crMask, crGridMeta);
      device.queue.writeBuffer(actorBuf, CRGRID_OFF, crMask.buffer, 0, crMask.byteLength);
    } else {
      crGridMeta.fill(0);
    }
  }

  function setCoopPlayers(f32, n) {
    const nc = Math.max(0, Math.min(MAX_COOP_EXTRA, n | 0));
    if (nc > 0 && f32) {
      device.queue.writeBuffer(actorBuf, COOP_OFF, f32.buffer, f32.byteOffset, nc * 24 * 4);
    }
  }

  function setRigBuffer(hdrF32, primF32, primCount) {
    if (hdrF32) {
      const nHdr = Math.min(hdrF32.byteLength, RIG_HDR_V4_COUNT * 16);
      device.queue.writeBuffer(actorBuf, RIG_HDR_OFF, hdrF32.buffer, hdrF32.byteOffset, nHdr);
    }
    const np = Math.max(0, Math.min(512, primCount | 0));
    if (np > 0 && primF32) {
      device.queue.writeBuffer(actorBuf, RIG_PRIM_OFF, primF32.buffer, primF32.byteOffset, np * 64);
    }
  }

  // ---- render targets & cached views
  let T = null;
  const CLEAR = { r: 0, g: 0, b: 0, a: 0 };
  const CLEAR_INVALID = { r: 0, g: 0, b: 0, a: -1 };
  const mkAtt = (view, clearValue = CLEAR) => ({ view, loadOp: 'clear', storeOp: 'store', clearValue });
  const finalAtt = { view: null, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR };
  const finalDesc = { colorAttachments: [finalAtt] };
  const pickDesc = { colorAttachments: [{ view: pickTexView, loadOp: 'clear', storeOp: 'store', clearValue: { r: -1, g: 0, b: 0, a: 0 } }] };

  function tex(w, h, fmt) {
    return device.createTexture({ size: [w, h], format: fmt, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  }
  function ensureTargets(w, h) {
    if (T && T.w === w && T.h === h) return;
    if (T) for (const t of T.all) t.destroy();
    const all = [];
    const mk = (ww, hh, f) => { const t = tex(ww, hh, f); all.push(t); return { t, v: t.createView() }; };
    const hw = Math.max(1, (w + 1) >> 1), hh = Math.max(1, (h + 1) >> 1);
    const qw = Math.max(1, (w + 3) >> 2), qh = Math.max(1, (h + 3) >> 2);
    const nBloom = Math.max(w, h) <= 1024 ? 4 : 5;
    const g = [mk(w, h, HDR), mk(w, h, HDR), mk(w, h, HDR), mk(w, h, 'rgba8unorm')];
    const depth = [mk(w, h, 'depth32float'), mk(w, h, 'depth32float')];
    const hist = [[mk(w, h, HDR), mk(w, h, HDR_NO_A)], [mk(w, h, HDR), mk(w, h, HDR_NO_A)]];
    const hdr = mk(w, h, HDR_NO_A);
    const shadow = mk(hw, hh, HDR);
    const refl = mk(hw, hh, HDR);
    const gi = mk(qw, qh, HDR);
    const down = [], up = [];
    let mw = w, mh = h;
    for (let i = 0; i < nBloom; i++) {
      mw = Math.max(1, (mw + 1) >> 1);
      mh = Math.max(1, (mh + 1) >> 1);
      down.push(mk(mw, mh, HDR_NO_A));
      if (i < nBloom - 1) up.push(mk(mw, mh, HDR_NO_A));
    }

    const bg = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map(([b, r]) => ({ binding: b, resource: r })) });
    const seq = (list) => list.map((r, i) => [i, r]);

    const secBG = [0, 1].map((k) => device.createBindGroup({
      layout: bglSec,
      entries: [
        { binding: 0, resource: depth[1 - k].v },
        { binding: 1, resource: g[0].v },
        { binding: 2, resource: g[1].v },
        { binding: 3, resource: g[2].v },
      ],
    }));
    const temporal = [0, 1].map((k) => bg(pTemporal, seq([
      { buffer: uniformBuf }, g[0].v, g[1].v, g[2].v, depth[1 - k].v, depth[k].v, hist[k][0].v, hist[k][1].v, gi.v, shadow.v, refl.v,
    ])));
    const denoiseH = [0, 1].map((k) => bg(pDenoiseH, seq([
      g[0].v, g[1].v, g[2].v, depth[1 - k].v, hist[1 - k][0].v, hist[1 - k][1].v, { buffer: uniformBuf },
    ])));
    const compV = [0, 1].map((k) => bg(pCompV, [
      [0, g[0].v], [1, g[1].v], [2, g[2].v], [3, g[3].v], [4, depth[1 - k].v], [5, hist[k][0].v], [6, hist[k][1].v], [9, { buffer: uniformBuf }],
    ]));
    const compQ1 = [0, 1].map((k) => bg(pCompQ1, [
      [0, g[0].v], [1, g[1].v], [2, g[2].v], [3, g[3].v], [4, depth[1 - k].v], [7, shadow.v], [8, refl.v], [9, { buffer: uniformBuf }],
    ]));
    const compFast = bg(pCompFast, seq([g[0].v, g[1].v, g[2].v, g[3].v]));

    const downBG = down.map((t, i) => bg(i === 0 ? pDownK : pDown, seq([i === 0 ? hdr.v : down[i - 1].v, sampler])));
    const upBG = up.map((t, i) => bg(pUp, seq([i === up.length - 1 ? down[i + 1].v : up[i + 1].v, down[i].v, sampler])));
    const finalBG = bg(pFinal, seq([{ buffer: uniformBuf }, hdr.v, up[0].v, sampler, { buffer: postBuf }]));

    // Pre-allocated render pass descriptors (zero per-frame colorAttachments allocations)
    const sceneAtt = [mkAtt(g[0].v), mkAtt(g[1].v), mkAtt(g[2].v), mkAtt(g[3].v)];
    const primaryDescStore = [0, 1].map((k) => ({
      colorAttachments: sceneAtt,
      depthStencilAttachment: { view: depth[1 - k].v, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1.0 },
    }));
    const primaryDescDiscard = [0, 1].map((k) => ({
      colorAttachments: sceneAtt,
      depthStencilAttachment: { view: depth[1 - k].v, depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1.0 },
    }));
    const shadowDesc = { colorAttachments: [mkAtt(shadow.v, CLEAR_INVALID)] };
    const reflDesc = { colorAttachments: [mkAtt(refl.v, CLEAR_INVALID)] };
    const giDesc = { colorAttachments: [mkAtt(gi.v, CLEAR_INVALID)] };
    const histDesc = [0, 1].map((k) => ({ colorAttachments: [mkAtt(hist[k][0].v), mkAtt(hist[k][1].v)] }));
    const hdrDesc = { colorAttachments: [mkAtt(hdr.v)] };
    const downDesc = down.map((t) => ({ colorAttachments: [mkAtt(t.v)] }));
    const upDesc = up.map((t) => ({ colorAttachments: [mkAtt(t.v)] }));

    T = {
      w, h, nBloom, all, g, depth, hist, hdr, shadow, refl, gi, secBG, down, up,
      temporal, denoiseH, compV, compQ1, compFast, downBG, upBG, finalBG,
      primaryDescStore, primaryDescDiscard, shadowDesc, reflDesc, giDesc, histDesc, hdrDesc, downDesc, upDesc,
      cur: 0,
    };
    state.reset = true;
  }

  const ext = new Float32Array(U_VEC4S * 4);
  const extU32 = new Uint32Array(ext.buffer);
  const postU = new Float32Array(8);
  let lastPostBloom = -1, lastPostLevels = -1, lastPostW = -1, lastPostH = -1;

  const pass = (enc, desc, pipe, group) => {
    const p = enc.beginRenderPass(desc);
    p.setPipeline(pipe);
    p.setBindGroup(0, group);
    p.draw(3);
    p.end();
  };
  const secPass = (enc, desc, pipe, secGroup) => {
    const p = enc.beginRenderPass(desc);
    p.setPipeline(pipe);
    p.setBindGroup(0, bindGroup);
    p.setBindGroup(1, secGroup);
    p.draw(3);
    p.end();
  };

  function render(uniforms, pick) {
    if (!bindGroup) return;
    if (boundAtlasVer !== volumeAtlas.version || boundTexVer !== textureAtlas.version) rebuildSceneBindGroup();
    const maxDim = device.limits.maxTextureDimension2D || 4096;
    const rawW = Math.round(canvas.width * state.scale);
    const rawH = Math.round(canvas.height * state.scale);
    const W = state.splitCount > 0
      ? Math.max(16, Math.min(maxDim & ~7, rawW & ~7))
      : Math.max(16, Math.min(maxDim, rawW));
    const H = state.splitCount > 0
      ? Math.max(16, Math.min(maxDim & ~7, rawH & ~7))
      : Math.max(16, Math.min(maxDim, rawH));
    ensureTargets(W, H);
    ext.set(uniforms.subarray(0, UNIFORM_VEC4S * 4));
    ext[24] = W; ext[25] = H;
    const hasActors = ext[54] > 0.5 && state.actorCount > 0;
    if (hasActors) ext[54] = Math.min(ext[54], state.actorCount);
    else ext[54] = 0;
    const hasDlights = (hasActors || state.actorCount === 0) && state.dlightCount > 0;
    const P0 = UNIFORM_VEC4S * 4, F0 = P0 + 16, DL0 = F0 + 4, CR0 = DL0 + 4;
    const SM0 = CR0 + 4, SC0 = SM0 + 4, PS0 = SC0 + 16, AC0 = PS0 + 16, AB0 = AC0 + 4;
    ext.set(state.hasPrev ? state.prev : uniforms.subarray(0, 16), P0);
    ext[F0] = state.frame;
    ext[F0 + 1] = state.quality;
    ext[F0 + 2] = hasDlights ? state.dlightCount : 0;
    ext[F0 + 3] = state.reset ? 1 : 0;
    if (hasDlights) ext.set(dlGridMeta, DL0);
    else { ext[DL0] = ext[DL0 + 1] = ext[DL0 + 2] = ext[DL0 + 3] = 0; }
    if (ext[80] > 0.5) ext.set(crGridMeta, CR0);
    else { ext[CR0] = ext[CR0 + 1] = ext[CR0 + 2] = ext[CR0 + 3] = 0; }

    if (state.splitCount === 0 || !state.hasSplitCamData) {
      const cx = uniforms[0], cy = uniforms[1], cz = uniforms[2];
      for (let i = 0; i < 4; i++) {
        const o = i * 4;
        state.splitCams[o] = cx;
        state.splitCams[o + 1] = cy;
        state.splitCams[o + 2] = cz;
        state.splitCams[o + 3] = 0;
      }
    }
    ext[SM0] = state.splitCount;
    ext[SM0 + 1] = state.activePlayers;
    if (hasActors) {
      ext[SM0 + 2] = allActorMaxY;
      ext.set(acGridMeta, AC0);
      ext[AB0] = acMinY;
      ext[AB0 + 1] = acMaxY;
      extU32[AB0 + 2] = acOccLo;
      extU32[AB0 + 3] = acOccHi;
    } else {
      ext[SM0 + 2] = 0;
      ext[AC0] = ext[AC0 + 1] = ext[AC0 + 2] = ext[AC0 + 3] = 0;
      ext[AB0] = ext[AB0 + 1] = 0;
      extU32[AB0 + 2] = 0;
      extU32[AB0 + 3] = 0;
    }
    ext[SM0 + 3] = 0;
    ext.set(state.splitCams, SC0);
    ext.set(state.hasPrevSplit ? state.prevSplit : state.splitCams, PS0);

    state.prev.set(uniforms.subarray(0, 16));
    state.hasPrev = true;
    state.prevSplit.set(state.splitCams);
    state.hasPrevSplit = true;
    state.reset = false;
    state.frame = (state.frame + 1) % 65536;
    device.queue.writeBuffer(uniformBuf, 0, ext);
    if (state.bloom !== lastPostBloom || T.nBloom !== lastPostLevels || canvas.width !== lastPostW || canvas.height !== lastPostH) {
      lastPostBloom = state.bloom;
      lastPostLevels = T.nBloom;
      lastPostW = canvas.width;
      lastPostH = canvas.height;
      postU[0] = state.bloom; postU[1] = T.nBloom; postU[2] = 0; postU[3] = 0;
      postU[4] = canvas.width; postU[5] = canvas.height; postU[6] = 0; postU[7] = 0;
      device.queue.writeBuffer(postBuf, 0, postU);
    }

    const enc = device.createCommandEncoder();
    const k = T.cur;
    {
      const sp = enc.beginRenderPass(state.quality === 0 ? T.primaryDescDiscard[k] : T.primaryDescStore[k]);
      sp.setPipeline(pipeline); sp.setBindGroup(0, bindGroup); sp.draw(3); sp.end();
    }
    if (state.quality >= 1) {
      secPass(enc, T.shadowDesc, pShadow, T.secBG[k]);
      if (ext[23] > 0.5) secPass(enc, T.reflDesc, pRefl, T.secBG[k]);
    }
    if (state.quality === 2) {
      secPass(enc, T.giDesc, pGI, T.secBG[k]);
      pass(enc, T.histDesc[1 - k], pTemporal, T.temporal[k]);
      pass(enc, T.histDesc[k], pDenoiseH, T.denoiseH[k]);
      pass(enc, T.hdrDesc, pCompV, T.compV[k]);
      T.cur = 1 - k;
    } else if (state.quality === 1 || state.quality === 3) {
      pass(enc, T.hdrDesc, pCompQ1, T.compQ1[k]);
    } else {
      pass(enc, T.hdrDesc, pCompFast, T.compFast);
    }
    if (state.bloom > 0) {
      for (let i = 0; i < T.nBloom; i++) pass(enc, T.downDesc[i], i === 0 ? pDownK : pDown, T.downBG[i]);
      for (let i = T.up.length - 1; i >= 0; i--) pass(enc, T.upDesc[i], pUp, T.upBG[i]);
    }
    finalAtt.view = context.getCurrentTexture().createView();
    pass(enc, finalDesc, pFinal, T.finalBG);

    const doPick = pick && !pickBusy;
    if (doPick) {
      const pp = enc.beginRenderPass(pickDesc);
      pp.setPipeline(pickPipeline);
      pp.setBindGroup(0, bindGroup);
      pp.draw(3);
      pp.end();
      enc.copyTextureToBuffer({ texture: pickTex }, { buffer: pickBuf, bytesPerRow: 256 }, [1, 1]);
    }
    device.queue.submit([enc.finish()]);
    if (doPick) {
      pickBusy = true;
      pickBuf.mapAsync(GPUMapMode.READ).then(() => {
        const v = Array.from(new Float32Array(pickBuf.getMappedRange(0, 16)));
        pickBuf.unmap();
        pickBusy = false;
        pick.onResult(v, pick.meta);
      }, () => { pickBusy = false; });
    }
  }

  return {
    device, volumeAtlas, textureAtlas, setScene, setActors, setCraters, setCoopPlayers, setSplitCameras, setRigBuffer, render,
    setQuality: (q) => { state.quality = Math.max(0, Math.min(3, q | 0)); state.reset = true; },
    setRenderScale: (s) => { state.scale = Math.max(0.15, Math.min(2.0, s)); },
    setBloom: (b) => { state.bloom = b; },
    get quality() { return state.quality; },
    onDone: () => device.queue.onSubmittedWorkDone(),
  };
}
