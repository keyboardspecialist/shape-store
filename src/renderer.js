// WebGPU setup.
//
// Per frame (deferred SDF pipeline):
//   prepass   - quarter-res conservative depth pre-pass (r32float) to advance primary ray start (City only; skipped in Descent)
//   geom      - lean material-free full-res primary raymarch -> gHit0 (rg32f) + gHit1 (rgba16f) + depth32float
//   shade     - march-free full-res surface shading + lighting -> slim 5-target G-buffer (direct, diff, specF+T, alb, normRgh)
//   shadow    - (q >= 1) dedicated material-free half-res shadow raymarch
//   refl      - (q >= 1) dedicated half-res mirror reflection raymarch (matte/sky early-out)
//   gi        - (q >= 2) dedicated quarter-res 1-bounce diffuse GI raymarch (lazy-compiled & lazily allocated)
//   compute   - single unified compute pass:
//                 reflBlurH/V -> temporal (q2) -> denoiseH (q2) -> composite (compV/compQ1/compFast) -> bloom chain
//   final     - 1-tap native or 12-tap EASU + fused zero-sqrt CAS upscale, bloom, exposure, tonemap
import { buildShaders } from './shader.js?v=0.9.44';
import { buildPostShaders } from './post.js';
import { createVolumeAtlas } from './sdf/volume_atlas.js';
import { createTextureAtlas } from './sdf/tex_atlas.js';
import { createJumpMapBaker } from './jumpmap.js';
import { createFogVolumeBaker } from './fogvol.js';
import { createShellPass } from './shell_prepass.js';

export const UNIFORM_VEC4S = 21; // what callers fill in; the renderer appends 7 + 9 + 2 + 2 + 2 more
const U_VEC4S = UNIFORM_VEC4S + 7 + 9 + 2 + 2 + 2;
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
export const MAX_RIG_PRIMS = 1536;
const RIG_HDR_V4_COUNT = 136;  // 68 runtime SDF rig slots x 2 vec4f
const RIG_PRIM_V4_COUNT = MAX_RIG_PRIMS * 4; // 1536 runtime SDF primitives x 4 vec4f (64B each)
const FOW_V4_COUNT = 257; // 1 meta vec4f (w, h, invTileSize, active) + 128 vec4f expBits + 128 vec4f visBits (2x 128x128 bitmasks)
export const MAX_VBEAMS = 32; // R3V Ray-Ray analytical volumetric beams (3 vec4f each)
export const VBEAM_FLOATS = 12;
const VBEAM_V4_COUNT = 1 + MAX_VBEAMS * 3; // 1 meta vec4f + 96 beam vec4f = 97 vec4f
const TOTAL_V4 = MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2 + MAX_ACTORS + GRID_V4 * 2 + COOP_V4 + ACGRID_V4_COUNT + SHMASK_V4_COUNT + RIG_HDR_V4_COUNT + RIG_PRIM_V4_COUNT + FOW_V4_COUNT + VBEAM_V4_COUNT;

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
  const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
  const qFlag = (k) => {
    if (!params || !params.has(k)) return false;
    const v = params.get(k);
    return v !== '0' && v !== 'false';
  };
  const noF16 = qFlag('nof16');
  const noPrepass = qFlag('noprepass');
  const requiredFeatures = [];
  if (adapter.features.has('rg11b10ufloat-renderable')) requiredFeatures.push('rg11b10ufloat-renderable');
  if (!noF16 && adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
  const deviceDesc = {};
  if (requiredFeatures.length) deviceDesc.requiredFeatures = requiredFeatures;
  const maxCABytes = adapter.limits?.maxColorAttachmentBytesPerSample || 32;
  if (maxCABytes > 32) {
    deviceDesc.requiredLimits = { maxColorAttachmentBytesPerSample: Math.min(64, maxCABytes) };
  }
  const device = await adapter.requestDevice(Object.keys(deviceDesc).length ? deviceDesc : undefined);
  device.lost.then((info) => console.error('WebGPU device lost:', info.message));
  const hasF16 = device.features.has('shader-f16');
  const hasRG11 = device.features.has('rg11b10ufloat-renderable');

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
  const sh = buildShaders(hasF16);
  const postSh = buildPostShaders(hasF16);

  // Boot-essential shaders only (Q2 temporal/denoiseH/compV/GI, pick, and prepass compile lazily on first use!)
  const [
    mGeom, mShade, mShadow, mSecondary,
    mReflBlur, mCompQ1, mCompFast, mDown, mUp, mFinal,
  ] = await Promise.all([
    compile(sh.geom, 'geom'),
    compile(sh.shade, 'shade'),
    compile(sh.shadow, 'shadow'),
    compile(sh.secondary, 'secondary'),
    compile(postSh.REFL_BLUR, 'refl-blur'),
    compile(postSh.COMP_Q1, 'comp-q1'),
    compile(postSh.COMP_FAST, 'comp-fast'),
    compile(postSh.BLOOM_DOWN, 'bloom-down'),
    compile(postSh.BLOOM_UP, 'bloom-up'),
    compile(postSh.FINAL, 'final'),
  ]);

  // explicit scene layout shared by prepass, geom, shade, shadow, secondary (refl/GI), and pick
  const F = GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
      .concat([1, 2, 3, 4, 5, 6, 7, 8].map((b) => ({ binding: b, visibility: F, buffer: { type: 'read-only-storage' } })))
      .concat([
        { binding: 9, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 10, visibility: F, sampler: { type: 'filtering' } },
        { binding: 11, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 12, visibility: F, sampler: { type: 'filtering' } },
        { binding: 13, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 14, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
      ]),
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const bglGeom = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: F, texture: { sampleType: 'unfilterable-float' } },
    ],
  });
  const geomLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl, bglGeom] });
  const bglShade = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'depth' } },
    ],
  });
  const shadeLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl, bglShade] });
  const HDR = 'rgba16float';
  const HDR_NO_A = hasRG11 ? 'rg11b10ufloat' : HDR;
  // Slim 5-target G-buffer: g[0]=direct, g[1]=diff, g[2]=specF+T, g[3]=alb, g[4]=normRgh
  const GBUF = [HDR_NO_A, HDR_NO_A, 'rgba8unorm', 'rgba8unorm', 'rgb10a2unorm'];
  const bglSec = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'unfilterable-float' } },
    ],
  });
  const secLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl, bglSec] });

  device.pushErrorScope('validation');
  const tri = { topology: 'triangle-list' };
  const rp = (desc) => device.createRenderPipelineAsync(desc);
  const cp = (m, entry) => device.createComputePipelineAsync({ layout: 'auto', compute: { module: m, entryPoint: entry } });
  const [
    pGeom, pShade, pShadow, pRefl,
    pReflBlurH, pReflBlurV, pCompQ1, pCompFast, pDownK, pDown, pUp, pFinal,
  ] = await Promise.all([
    rp({ layout: geomLayout, vertex: { module: mGeom, entryPoint: 'vs' }, primitive: tri, fragment: { module: mGeom, entryPoint: 'fsGeom', targets: [{ format: 'rg32float' }, { format: HDR }] }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' } }),
    rp({ layout: shadeLayout, vertex: { module: mShade, entryPoint: 'vs' }, primitive: tri, fragment: { module: mShade, entryPoint: 'fsShade', targets: GBUF.map((f) => ({ format: f })) } }),
    rp({ layout: secLayout, vertex: { module: mShadow, entryPoint: 'vs' }, primitive: tri, fragment: { module: mShadow, entryPoint: 'fsShadow', targets: [{ format: HDR }] } }),
    rp({ layout: secLayout, vertex: { module: mSecondary, entryPoint: 'vs' }, primitive: tri, fragment: { module: mSecondary, entryPoint: 'fsRefl', targets: [{ format: HDR }] } }),
    cp(mReflBlur, 'csReflBlurH'),
    cp(mReflBlur, 'csReflBlurV'),
    cp(mCompQ1, 'csQ1'),
    cp(mCompFast, 'csFast'),
    cp(mDown, 'csDownKaris'),
    cp(mDown, 'csDown'),
    cp(mUp, 'csUp'),
    rp({ layout: 'auto', vertex: { module: mFinal, entryPoint: 'vs' }, primitive: tri, fragment: { module: mFinal, entryPoint: 'fs', targets: [{ format }] } }),
  ]);
  const perr = await device.popErrorScope();
  if (perr) throw new Error('Pipeline error: ' + perr.message);

  // ---- Lazy async pipelines (never compiled on Descent q=3 cold boot!)
  let pPrepass = null;
  let prepassPromise = null;
  function ensurePrepassPipeline() {
    if (pPrepass || prepassPromise) return prepassPromise;
    prepassPromise = compile(sh.prepass, 'prepass')
      .then((mPrepass) => rp({ layout, vertex: { module: mPrepass, entryPoint: 'vs' }, primitive: tri, fragment: { module: mPrepass, entryPoint: 'fsPrepass', targets: [{ format: 'r32float' }] } }))
      .then((p) => { pPrepass = p; return p; })
      .catch((err) => { console.error('Lazy prepass pipeline error:', err); prepassPromise = null; return null; });
    return prepassPromise;
  }

  let pickPipeline = null;
  let pickPromise = null;
  let deferredPick = null;
  function ensurePickPipeline() {
    if (pickPipeline || pickPromise) return pickPromise;
    pickPromise = rp({ layout, vertex: { module: mGeom, entryPoint: 'vs' }, primitive: tri, fragment: { module: mGeom, entryPoint: 'fsPick', targets: [{ format: 'rgba32float' }] } })
      .then((p) => { pickPipeline = p; return p; })
      .catch((err) => { console.error('Lazy pick pipeline error:', err); pickPromise = null; return null; });
    return pickPromise;
  }

  let pGI = null, pTemporal = null, pDenoiseH = null, pCompV = null;
  let q2PipelinesReady = false;
  let q2Promise = null;
  function ensureQ2Pipelines() {
    if (q2PipelinesReady || q2Promise) return q2Promise;
    q2Promise = Promise.all([
      compile(postSh.TEMPORAL, 'temporal'),
      compile(postSh.DENOISE_H, 'denoise-h'),
      compile(postSh.COMP_V, 'comp-v'),
    ]).then(([mTemporal, mDenoiseH, mCompV]) => Promise.all([
      rp({ layout: secLayout, vertex: { module: mSecondary, entryPoint: 'vs' }, primitive: tri, fragment: { module: mSecondary, entryPoint: 'fsGI', targets: [{ format: HDR }] } }),
      cp(mTemporal, 'csTemporal'),
      cp(mDenoiseH, 'csH'),
      cp(mCompV, 'csV'),
    ])).then(([giP, tempP, dhP, cvP]) => {
      pGI = giP; pTemporal = tempP; pDenoiseH = dhP; pCompV = cvP;
      q2PipelinesReady = true;
      state.reset = true;
      return true;
    }).catch((err) => {
      console.error('Lazy Q2 pipeline error:', err);
      q2Promise = null;
      return false;
    });
    return q2Promise;
  }

  const uniformBuf = device.createBuffer({ size: U_VEC4S * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uniformBufMirror = device.createBuffer({ size: U_VEC4S * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const postBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pickTex = device.createTexture({ size: [1, 1], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const pickTexView = pickTex.createView();
  const pickBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  let pickBusy = false;
  let buffers = [];
  let bindGroup = null;
  let bindGroupMirror = null;
  // Default 1x1x1 r16float dummy jump-map texture (binding 13) & 1x1 rg32float dummy shell texture
  const dummyJumpTex = device.createTexture({
    dimension: '3d',
    size: [1, 1, 1],
    format: 'r16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: dummyJumpTex }, new Uint16Array([0]), { bytesPerRow: 2, rowsPerImage: 1 }, [1, 1, 1]);
  const dummyJumpView = dummyJumpTex.createView({ dimension: '3d' });
  let jumpTexView = dummyJumpView;
  const jumpMinMeta = new Float32Array(4);
  const jumpInvMeta = new Float32Array(4);
  const dummyFogTex = device.createTexture({
    dimension: '3d',
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: dummyFogTex }, new Uint16Array([0, 0, 0, 0]), { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
  const dummyFogView = dummyFogTex.createView({ dimension: '3d' });
  let fogTexView = dummyFogView;
  const fogMinMeta = new Float32Array(4);
  const fogInvMeta = new Float32Array(4);

  const dummyShellTex = device.createTexture({
    size: [1, 1],
    format: 'rg32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: dummyShellTex }, new Float32Array([1200.0, -2.0]), { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1]);
  const dummyShellView = dummyShellTex.createView();
  const dummyPrepassTex = device.createTexture({
    size: [1, 1],
    format: 'r32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: dummyPrepassTex }, new Float32Array([0.0]), { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1]);
  const dummyPrepassView = dummyPrepassTex.createView();
  let shellViewOverride = null;
  let shellPassHook = null;

  const volumeAtlas = createVolumeAtlas(device);
  const textureAtlas = createTextureAtlas(device);
  let boundAtlasVer = -1;
  let boundTexVer = -1;

  function makeSceneBG(uBuf) {
    return device.createBindGroup({
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: uBuf } }]
        .concat(buffers.map((b, i) => ({ binding: i + 1, resource: { buffer: b } })))
        .concat([
          { binding: 8, resource: { buffer: actorBuf } },
          { binding: 9, resource: volumeAtlas.view },
          { binding: 10, resource: volumeAtlas.sampler },
          { binding: 11, resource: textureAtlas.view },
          { binding: 12, resource: textureAtlas.sampler },
          { binding: 13, resource: jumpTexView },
          { binding: 14, resource: fogTexView },
        ]),
    });
  }

  function rebuildSceneBindGroup() {
    if (!buffers.length) return;
    boundAtlasVer = volumeAtlas.version;
    boundTexVer = textureAtlas.version;
    bindGroup = makeSceneBG(uniformBuf);
    bindGroupMirror = makeSceneBG(uniformBufMirror);
  }

  function setFogVolume(view, minVec4, invVec4) {
    const nextView = view || dummyFogView;
    const viewChanged = nextView !== fogTexView;
    fogTexView = nextView;
    if (view && minVec4 && invVec4) {
      fogMinMeta[0] = minVec4[0]; fogMinMeta[1] = minVec4[1]; fogMinMeta[2] = minVec4[2]; fogMinMeta[3] = minVec4[3];
      fogInvMeta[0] = invVec4[0]; fogInvMeta[1] = invVec4[1]; fogInvMeta[2] = invVec4[2]; fogInvMeta[3] = invVec4[3];
    } else {
      fogMinMeta.fill(0);
      fogInvMeta.fill(0);
    }
    if (viewChanged && buffers.length) rebuildSceneBindGroup();
  }

  function setJumpMap(view, minVec4, invVec4) {
    const nextView = view || dummyJumpView;
    const viewChanged = nextView !== jumpTexView;
    jumpTexView = nextView;
    if (view && minVec4 && invVec4) {
      jumpMinMeta[0] = minVec4[0]; jumpMinMeta[1] = minVec4[1]; jumpMinMeta[2] = minVec4[2]; jumpMinMeta[3] = minVec4[3];
      jumpInvMeta[0] = invVec4[0]; jumpInvMeta[1] = invVec4[1]; jumpInvMeta[2] = invVec4[2]; jumpInvMeta[3] = invVec4[3];
    } else {
      jumpMinMeta.fill(0);
      jumpInvMeta.fill(0);
    }
    if (viewChanged && buffers.length) rebuildSceneBindGroup();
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
  const FOW_OFF = RIG_PRIM_OFF + RIG_PRIM_V4_COUNT * 16;
  const VBEAM_OFF = FOW_OFF + FOW_V4_COUNT * 16;
  const DYN_BYTES = TOTAL_V4 * 16;
  const actorBuf = device.createBuffer({ size: DYN_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

  // Contiguous CPU staging buffer for dynBuf with independent per-region dirty sub-ranges
  // (avoids coalescing across 98 KB of unused rig primitives when FOW/volBeams/actors update!)
  const dynStage = new ArrayBuffer(DYN_BYTES);
  const dynF32 = new Float32Array(dynStage);
  const dynU32 = new Uint32Array(dynStage);
  const boundsStaging = new Float32Array(dynStage, BOUNDS_OFF, MAX_ACTORS * 4);
  const dlMask = new Uint32Array(dynStage, DLGRID_OFF, 128);
  const crMask = new Uint32Array(dynStage, CRGRID_OFF, 128);
  const acGridAndSh = new Uint32Array(dynStage, ACGRID_OFF, 512 + 8);
  const acMask = acGridAndSh.subarray(0, 512);
  const shMask = acGridAndSh.subarray(512, 520);
  const dlGridMeta = new Float32Array(4);
  const crGridMeta = new Float32Array(4);
  const acGridMeta = new Float32Array(4);
  let acMinY = 0, acMaxY = 0, acOccLo = 0, acOccHi = 0, allActorMaxY = 0;

  // Ordered non-overlapping dirty slots:
  //   0: actors, 1: dlights, 2: craters, 3: bounds, 4: dlGrid/crGrid/coop,
  //   5: acGrid+shMask, 6: rigHdr, 7: rigPrim, 8: fow, 9: volBeams
  const DIRTY_SLOTS = 10;
  const dirtyLo = new Int32Array(DIRTY_SLOTS).fill(DYN_BYTES);
  const dirtyHi = new Int32Array(DIRTY_SLOTS);
  let anyDirty = false;
  const markDyn = (slot, lo, hi) => {
    if (lo < dirtyLo[slot]) dirtyLo[slot] = lo;
    if (hi > dirtyHi[slot]) dirtyHi[slot] = hi;
    anyDirty = true;
  };
  function flushDynBuf() {
    if (!anyDirty) return;
    let runLo = -1, runHi = -1;
    for (let s = 0; s < DIRTY_SLOTS; s++) {
      const lo = dirtyLo[s], hi = dirtyHi[s];
      if (hi <= lo) continue;
      dirtyLo[s] = DYN_BYTES;
      dirtyHi[s] = 0;
      if (runLo < 0) {
        runLo = lo; runHi = hi;
      } else if (lo - runHi <= 512) {
        if (hi > runHi) runHi = hi;
      } else {
        device.queue.writeBuffer(actorBuf, runLo, dynStage, runLo, runHi - runLo);
        runLo = lo; runHi = hi;
      }
    }
    if (runLo >= 0) {
      device.queue.writeBuffer(actorBuf, runLo, dynStage, runLo, runHi - runLo);
    }
    anyDirty = false;
  }

  const state = {
    frame: 0, reset: true, prev: new Float32Array(16), hasPrev: false,
    splitCount: 0, activePlayers: 1, splitCams: new Float32Array(16), prevSplit: new Float32Array(16),
    hasPrevSplit: false, hasSplitCamData: false,
    actorCount: 0, dlightCount: 0, quality: 2, scale: 1, bloom: 0.045, prepass: !noPrepass,
    useJumpMap: true, useShell: true, useFogVol: true, useVolBeams: true,
  };
  const jumpBaker = createJumpMapBaker(device);
  const fogBaker = createFogVolumeBaker(device);
  const shellPass = createShellPass(device);
  let lastJumpBaked = null;
  let lastFogBaked = null;
  let hasBakedOnce = false;
  let bakeTimer = null;
  let bakeGeneration = 0;
  let pendingBakeGrid = null;
  let postOverlayHook = null;
  function setPostOverlay(fn) { postOverlayHook = fn || null; }
  let mirrorCam = null;
  let mirrorFrameCounter = 0;
  let mirrorHasRendered = false;
  function setMirrorCamera(cam) {
    if (!cam && mirrorCam) {
      mirrorHasRendered = false;
      mirrorFrameCounter = 0;
    }
    mirrorCam = cam || null;
  }
  setShellPass((enc, w, h, uBuf, sc) => {
    shellPass.setEnabled(state.useShell);
    shellPass.ensureSize(w, h);
    shellPass.render(enc, uBuf, sc);
    return shellPass.getView();
  });

  async function runSceneBake(grid, gen) {
    if (!grid || !buffers.length || gen !== bakeGeneration) return;
    const wantJump = state.useJumpMap;
    const wantFog = state.useFogVol;
    if (!wantJump && !wantFog) return;

    const waits = [];
    if (wantJump && !jumpBaker.isReady()) waits.push(jumpBaker.ready);
    if (wantFog && !fogBaker.isReady()) waits.push(fogBaker.ready);
    if (waits.length) {
      await Promise.all(waits);
      if (gen !== bakeGeneration || !buffers.length) return;
    }
    if (!state.useJumpMap && !state.useFogVol) return;

    const bakeEnc = device.createCommandEncoder({ label: 'scene-bake' });
    let jm = null;
    if (state.useJumpMap && jumpBaker.isReady()) {
      jm = jumpBaker.bake(bakeEnc, buffers, grid);
    }
    let fv = null;
    if (state.useFogVol && fogBaker.isReady()) {
      fv = fogBaker.bake(bakeEnc, buffers, grid, jm);
    }
    device.queue.submit([bakeEnc.finish()]);
    if (gen !== bakeGeneration) return;
    if (jm && jm.view) {
      lastJumpBaked = jm;
      if (state.useJumpMap) setJumpMap(jm.view, jm.min, jm.inv);
    }
    if (fv && fv.view) {
      lastFogBaked = fv;
      if (state.useFogVol) setFogVolume(fv.view, fv.min, fv.inv);
    }
    hasBakedOnce = true;
  }

  function scheduleSceneBake(grid, immediate = false) {
    if (bakeTimer !== null) { clearTimeout(bakeTimer); bakeTimer = null; }
    pendingBakeGrid = grid;
    const gen = bakeGeneration;
    if (!grid || (!state.useJumpMap && !state.useFogVol)) return;
    if (immediate || !hasBakedOnce) {
      runSceneBake(grid, gen);
    } else {
      bakeTimer = setTimeout(() => {
        bakeTimer = null;
        runSceneBake(grid, gen);
      }, 350);
    }
  }

  function setScene(g) {
    const arrs = [g.primF, g.cells, g.primIdx, g.lightF, g.lightIdx, g.cellMaxY, g.matF];
    let changed = !bindGroup || buffers.length !== arrs.length;
    for (let i = 0; i < arrs.length; i++) {
      const data = arrs[i];
      const needed = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
      let buf = buffers[i];
      if (!buf || buf.size < needed) {
        if (buf) buf.destroy();
        // 1.5x over-allocation so endless city block crossings avoid destroying/reallocating every shift
        const allocSize = Math.max(16, Math.ceil((needed * 1.5) / 256) * 256);
        buf = device.createBuffer({ size: allocSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        buffers[i] = buf;
        changed = true;
      }
      if (data.byteLength > 0) {
        device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
      }
    }
    if (jumpTexView !== dummyJumpView) {
      jumpTexView = dummyJumpView;
      changed = true;
    }
    if (fogTexView !== dummyFogView) {
      fogTexView = dummyFogView;
      changed = true;
    }
    jumpMinMeta.fill(0);
    jumpInvMeta.fill(0);
    fogMinMeta.fill(0);
    fogInvMeta.fill(0);
    lastJumpBaked = null;
    lastFogBaked = null;
    bakeGeneration++;
    if (changed || boundAtlasVer !== volumeAtlas.version || boundTexVer !== textureAtlas.version) {
      rebuildSceneBindGroup();
    }
    const bakeGrid = (g.grid && g.stats && g.stats.prims > 0) ? g.grid : null;
    scheduleSceneBake(bakeGrid, !hasBakedOnce);

    shellPass.setBoxes(g.prims || []);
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
      const aSrc = f32.subarray(0, na * ACTOR_FLOATS);
      dynF32.set(aSrc, 0);
      markDyn(0, 0, aSrc.byteLength);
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
      markDyn(3, BOUNDS_OFF, BOUNDS_OFF + na * 16);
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
        markDyn(5, ACGRID_OFF, ACGRID_OFF + acGridAndSh.byteLength);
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
      const lSrc = lights.subarray(0, n * DLIGHT_FLOATS);
      dynF32.set(lSrc, DLIGHT_OFF >> 2);
      markDyn(1, DLIGHT_OFF, DLIGHT_OFF + lSrc.byteLength);
      buildMaskGrid(lights, n, DLIGHT_FLOATS, 1.0, 0.05, dlMask, dlGridMeta);
      markDyn(4, DLGRID_OFF, DLGRID_OFF + dlMask.byteLength);
      state.dlightCount = n;
    } else {
      dlGridMeta.fill(0);
    }
  }

  function setCraters(f32, n) {
    const nc = Math.min(n, MAX_CRATERS);
    if (nc > 0) {
      const cSrc = f32.subarray(0, nc * DLIGHT_FLOATS);
      dynF32.set(cSrc, CRATER_OFF >> 2);
      markDyn(2, CRATER_OFF, CRATER_OFF + cSrc.byteLength);
      buildMaskGrid(f32, nc, DLIGHT_FLOATS, 1.65, 0.1, crMask, crGridMeta);
      markDyn(4, CRGRID_OFF, CRGRID_OFF + crMask.byteLength);
    } else {
      crGridMeta.fill(0);
    }
  }

  function setCoopPlayers(f32, n) {
    const nc = Math.max(0, Math.min(MAX_COOP_EXTRA, n | 0));
    if (nc > 0 && f32) {
      const pSrc = f32.subarray(0, nc * 24);
      dynF32.set(pSrc, COOP_OFF >> 2);
      markDyn(4, COOP_OFF, COOP_OFF + pSrc.byteLength);
    }
  }

  function setRigBuffer(hdrF32, primF32, primCount) {
    if (hdrF32) {
      const nHdrFloats = Math.min(hdrF32.byteLength, RIG_HDR_V4_COUNT * 16) >> 2;
      if (nHdrFloats > 0) {
        const hSrc = hdrF32.subarray(0, nHdrFloats);
        dynF32.set(hSrc, RIG_HDR_OFF >> 2);
        markDyn(6, RIG_HDR_OFF, RIG_HDR_OFF + hSrc.byteLength);
      }
    }
    const np = Math.max(0, Math.min(MAX_RIG_PRIMS, primCount | 0));
    if (np > 0 && primF32) {
      const pSrc = primF32.subarray(0, np * 16);
      dynF32.set(pSrc, RIG_PRIM_OFF >> 2);
      markDyn(7, RIG_PRIM_OFF, RIG_PRIM_OFF + pSrc.byteLength);
    }
  }

  function setFogOfWar(expU32, visU32, w, h, tileSize) {
    // Support both (expU32, visU32, w, h, tileSize) and legacy (expU32, w, h, tileSize)
    if (typeof visU32 === 'number') {
      tileSize = h; h = w; w = visU32; visU32 = expU32;
    }
    const active = expU32 && w > 0 && h > 0 && tileSize > 0 ? 1 : 0;
    const f0 = FOW_OFF >> 2;
    dynF32[f0] = active ? w : 0;
    dynF32[f0 + 1] = active ? h : 0;
    dynF32[f0 + 2] = active ? (1 / tileSize) : 0;
    dynF32[f0 + 3] = active;
    if (active) {
      const nE = Math.min(512, expU32.length);
      dynU32.set(expU32.subarray(0, nE), f0 + 4);
      const vSrc = visU32 || expU32;
      const nV = Math.min(512, vSrc.length);
      dynU32.set(vSrc.subarray(0, nV), f0 + 516);
      markDyn(8, FOW_OFF, FOW_OFF + (4 + 512 + nV) * 4);
    } else {
      markDyn(8, FOW_OFF, FOW_OFF + 16);
    }
  }

  let prevVBeamN = 0;
  function setVolBeams(f32, count, gain = 1.0) {
    const n = state.useVolBeams && f32 && count > 0 ? Math.min(count | 0, MAX_VBEAMS) : 0;
    if (n === 0 && prevVBeamN === 0) return;
    prevVBeamN = n;
    const b0 = VBEAM_OFF >> 2;
    dynF32[b0] = n;
    dynF32[b0 + 1] = gain;
    dynF32[b0 + 2] = 0;
    dynF32[b0 + 3] = 0;
    if (n > 0) {
      const floats = n * VBEAM_FLOATS;
      if (f32.subarray) dynF32.set(f32.subarray(0, floats), b0 + 4);
      else for (let i = 0; i < floats; i++) dynF32[b0 + 4 + i] = f32[i];
      markDyn(9, VBEAM_OFF, VBEAM_OFF + (4 + floats) * 4);
    } else {
      markDyn(9, VBEAM_OFF, VBEAM_OFF + 16);
    }
  }

  // ---- render targets & cached views
  let T = null;
  const CLEAR = { r: 0, g: 0, b: 0, a: 0 };
  const CLEAR_INVALID = { r: 0, g: 0, b: 0, a: -1 };
  const CLEAR_HIT0 = { r: 4088, g: -1, b: 0, a: 0 };
  const mkAtt = (view, clearValue = CLEAR) => ({ view, loadOp: 'clear', storeOp: 'store', clearValue });
  const finalAtt = { view: null, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR };
  const finalDesc = { colorAttachments: [finalAtt] };
  const pickDesc = { colorAttachments: [{ view: pickTexView, loadOp: 'clear', storeOp: 'store', clearValue: { r: -1, g: 0, b: 0, a: 0 } }] };

  function rebuildGeomBG() {
    if (!T) return;
    T.geomBG = device.createBindGroup({
      layout: bglGeom,
      entries: [
        { binding: 0, resource: T.prepass ? T.prepass.v : dummyPrepassView },
        { binding: 1, resource: shellViewOverride || dummyShellView },
      ],
    });
  }
  function setShellTexture(view) {
    const next = view || null;
    if (next !== shellViewOverride) {
      shellViewOverride = next;
      rebuildGeomBG();
    }
  }
  function setShellPass(fn) {
    shellPassHook = typeof fn === 'function' ? fn : null;
    if (!shellPassHook && shellViewOverride) setShellTexture(null);
  }

  function tex(w, h, fmt) {
    return device.createTexture({ size: [w, h], format: fmt, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  }
  function storTex(w, h) {
    return device.createTexture({ size: [w, h], format: HDR, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  }
  const mkBG = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map(([b, r]) => ({ binding: b, resource: r })) });
  const seq = (list) => list.map((r, i) => [i, r]);

  function ensurePrepassTarget() {
    if (!T || T.prepass) return;
    const t = tex(T.qw, T.qh, 'r32float');
    T.all.push(t);
    T.prepass = { t, v: t.createView(), w: T.qw, h: T.qh };
    T.prepassDesc = { colorAttachments: [mkAtt(T.prepass.v)] };
    rebuildGeomBG();
  }

  function ensureQ2Targets() {
    if (!T || T.q2Ready || !q2PipelinesReady) return;
    const { w, h, qw, qh, all, gHit0, gHit1, g, depth, hdr, shadow, refl, reflTmp, reflFilt, geomAtt } = T;
    const mk = (ww, hh, f) => { const t = tex(ww, hh, f); all.push(t); return { t, v: t.createView(), w: ww, h: hh }; };
    const mkS = (ww, hh) => { const t = storTex(ww, hh); all.push(t); return { t, v: t.createView(), w: ww, h: hh }; };

    depth[1] = mk(w, h, 'depth32float');
    const hist = [[mkS(w, h), mkS(w, h)], [mkS(w, h), mkS(w, h)]];
    const gi = mk(qw, qh, HDR);

    T.hist = hist;
    T.gi = gi;
    T.giDesc = { colorAttachments: [mkAtt(gi.v, CLEAR_INVALID)] };
    T.geomDescStore[1] = {
      colorAttachments: geomAtt,
      depthStencilAttachment: { view: depth[1].v, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1.0 },
    };
    T.shadeBG[1] = device.createBindGroup({
      layout: bglShade,
      entries: [
        { binding: 0, resource: gHit0.v },
        { binding: 1, resource: gHit1.v },
        { binding: 2, resource: depth[1].v },
      ],
    });
    T.secBG[1] = device.createBindGroup({
      layout: bglSec,
      entries: [
        { binding: 0, resource: depth[1].v },
        { binding: 1, resource: g[4].v },
        { binding: 2, resource: g[2].v },
      ],
    });
    T.reflBlurH[1] = mkBG(pReflBlurH, seq([refl.v, g[4].v, depth[1].v, { buffer: uniformBuf }, reflTmp.v]));
    T.reflBlurV[1] = mkBG(pReflBlurV, seq([reflTmp.v, g[4].v, depth[1].v, { buffer: uniformBuf }, reflFilt.v]));
    T.compQ1[1] = mkBG(pCompQ1, seq([g[0].v, g[1].v, g[2].v, g[3].v, g[4].v, depth[1].v, shadow.v, reflFilt.v, { buffer: uniformBuf }, hdr.v]));

    // Convention: k is CURRENT frame depth/history write slot; (1 - k) is PREVIOUS frame
    T.temporal = [0, 1].map((k) => mkBG(pTemporal, seq([
      { buffer: uniformBuf }, g[1].v, g[2].v, g[4].v, depth[k].v, depth[1 - k].v,
      hist[1 - k][0].v, gi.v, shadow.v, reflFilt.v, hist[k][0].v, hist[k][1].v,
    ])));
    T.denoiseH = [0, 1].map((k) => mkBG(pDenoiseH, seq([
      g[4].v, depth[k].v, hist[k][0].v, hist[k][1].v, { buffer: uniformBuf }, hist[1 - k][0].v, hist[1 - k][1].v,
    ])));
    T.compV = [0, 1].map((k) => mkBG(pCompV, seq([
      g[0].v, g[4].v, g[2].v, g[3].v, depth[k].v, hist[1 - k][0].v, hist[1 - k][1].v, { buffer: uniformBuf }, hdr.v,
    ])));
    T.q2Ready = true;
    state.reset = true;
  }

  function ensureTargets(w, h) {
    if (T && T.w === w && T.h === h) return;
    if (T) for (const t of T.all) t.destroy();
    const all = [];
    const mk = (ww, hh, f) => { const t = tex(ww, hh, f); all.push(t); return { t, v: t.createView(), w: ww, h: hh }; };
    const mkS = (ww, hh) => { const t = storTex(ww, hh); all.push(t); return { t, v: t.createView(), w: ww, h: hh }; };
    const hw = Math.max(1, (w + 1) >> 1), hh = Math.max(1, (h + 1) >> 1);
    const qw = Math.max(1, (w + 3) >> 2), qh = Math.max(1, (h + 3) >> 2);
    const nBloom = Math.max(w, h) <= 1024 ? 3 : 4;
    const gHit0 = mk(w, h, 'rg32float');
    const gHit1 = mk(w, h, HDR);
    const g = GBUF.map((f) => mk(w, h, f));
    // Only allocate depth[0] upfront; depth[1], hist[2][2], gi, and prepass allocate lazily (~41 MB saved in Descent q=3!)
    const depth = [mk(w, h, 'depth32float'), null];
    const hdr = mkS(w, h);
    const shadow = mk(hw, hh, HDR);
    const refl = mk(hw, hh, HDR);
    const reflTmp = mkS(hw, hh);
    const reflFilt = mkS(hw, hh);
    const down = [], up = [];
    let mw = w, mh = h;
    for (let i = 0; i < nBloom; i++) {
      mw = Math.max(1, (mw + 1) >> 1);
      mh = Math.max(1, (mh + 1) >> 1);
      down.push(mkS(mw, mh));
      if (i < nBloom - 1) up.push(mkS(mw, mh));
    }

    const geomBG = device.createBindGroup({
      layout: bglGeom,
      entries: [
        { binding: 0, resource: dummyPrepassView },
        { binding: 1, resource: shellViewOverride || dummyShellView },
      ],
    });
    const shadeBG = [
      device.createBindGroup({
        layout: bglShade,
        entries: [
          { binding: 0, resource: gHit0.v },
          { binding: 1, resource: gHit1.v },
          { binding: 2, resource: depth[0].v },
        ],
      }),
      null,
    ];
    const secBG = [
      device.createBindGroup({
        layout: bglSec,
        entries: [
          { binding: 0, resource: depth[0].v },
          { binding: 1, resource: g[4].v },
          { binding: 2, resource: g[2].v },
        ],
      }),
      null,
    ];
    const reflBlurH = [mkBG(pReflBlurH, seq([refl.v, g[4].v, depth[0].v, { buffer: uniformBuf }, reflTmp.v])), null];
    const reflBlurV = [mkBG(pReflBlurV, seq([reflTmp.v, g[4].v, depth[0].v, { buffer: uniformBuf }, reflFilt.v])), null];
    const compQ1 = [mkBG(pCompQ1, seq([g[0].v, g[1].v, g[2].v, g[3].v, g[4].v, depth[0].v, shadow.v, reflFilt.v, { buffer: uniformBuf }, hdr.v])), null];
    const compFast = mkBG(pCompFast, seq([g[0].v, g[1].v, g[2].v, g[3].v, hdr.v]));

    const downBG = down.map((t, i) => mkBG(i === 0 ? pDownK : pDown, seq([i === 0 ? hdr.v : down[i - 1].v, sampler, t.v])));
    const upBG = up.map((t, i) => mkBG(pUp, seq([i === up.length - 1 ? down[i + 1].v : up[i + 1].v, down[i].v, sampler, t.v])));
    const finalBG = mkBG(pFinal, seq([{ buffer: uniformBuf }, hdr.v, up[0].v, sampler, { buffer: postBuf }]));

    // Pre-allocated render pass descriptors (zero per-frame colorAttachments allocations)
    const geomAtt = [mkAtt(gHit0.v, CLEAR_HIT0), mkAtt(gHit1.v, CLEAR_INVALID)];
    const geomDescStore = [
      {
        colorAttachments: geomAtt,
        depthStencilAttachment: { view: depth[0].v, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1.0 },
      },
      null,
    ];
    const shadeDesc = { colorAttachments: g.map((t) => mkAtt(t.v)) };
    const shadowDesc = { colorAttachments: [mkAtt(shadow.v, CLEAR_INVALID)] };
    const reflDesc = { colorAttachments: [mkAtt(refl.v, CLEAR_INVALID)] };

    T = {
      w, h, hw, hh, qw, qh, nBloom, all, prepass: null, prepassDesc: null,
      gHit0, gHit1, g, depth, hist: null, hdr, shadow, refl, reflTmp, reflFilt, gi: null,
      geomBG, shadeBG, secBG, down, up,
      reflBlurH, reflBlurV, temporal: null, denoiseH: null, compV: null, compQ1, compFast, downBG, upBG, finalBG,
      geomAtt, geomDescStore, shadeDesc, shadowDesc, reflDesc, giDesc: null,
      q2Ready: false, cur: 0,
    };
    state.reset = true;
  }

  const ext = new Float32Array(U_VEC4S * 4);
  const extU32 = new Uint32Array(ext.buffer);
  const extM = new Float32Array(U_VEC4S * 4);
  const postU = new Float32Array(8);
  let lastPostBloom = -1, lastPostLevels = -1, lastPostW = -1, lastPostH = -1;

  // Compact live Rearview Mirror render target (256x80, lazily allocated only during Cruise Mode!)
  const MIRROR_W = 256, MIRROR_H = 80;
  let M = null;
  function ensureMirrorTargets() {
    if (M) return;
    const mk = (ww, hh, f) => { const t = tex(ww, hh, f); return { t, v: t.createView(), w: ww, h: hh }; };
    const mkS = (ww, hh) => { const t = storTex(ww, hh); return { t, v: t.createView(), w: ww, h: hh }; };
    const gHit0 = mk(MIRROR_W, MIRROR_H, 'rg32float');
    const gHit1 = mk(MIRROR_W, MIRROR_H, HDR);
    const depth = mk(MIRROR_W, MIRROR_H, 'depth32float');
    const g = GBUF.map((f) => mk(MIRROR_W, MIRROR_H, f));
    const hdr = mkS(MIRROR_W, MIRROR_H);
    const geomBG = device.createBindGroup({
      layout: bglGeom,
      entries: [
        { binding: 0, resource: dummyPrepassView },
        { binding: 1, resource: dummyShellView },
      ],
    });
    const shadeBG = device.createBindGroup({
      layout: bglShade,
      entries: [
        { binding: 0, resource: gHit0.v },
        { binding: 1, resource: gHit1.v },
        { binding: 2, resource: depth.v },
      ],
    });
    const compFastBG = device.createBindGroup({
      layout: pCompFast.getBindGroupLayout(0),
      entries: [g[0].v, g[1].v, g[2].v, g[3].v, hdr.v].map((r, i) => ({ binding: i, resource: r })),
    });
    const geomDesc = {
      colorAttachments: [mkAtt(gHit0.v, CLEAR_HIT0), mkAtt(gHit1.v, CLEAR_INVALID)],
      depthStencilAttachment: { view: depth.v, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1.0 },
    };
    const shadeDesc = { colorAttachments: g.map((t) => mkAtt(t.v)) };
    M = { w: MIRROR_W, h: MIRROR_H, gHit0, gHit1, depth, g, hdr, geomBG, shadeBG, compFastBG, geomDesc, shadeDesc };
  }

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

    // Lazily compile & allocate Q2 resources only when quality === 2
    let useQ2 = false;
    if (state.quality === 2) {
      if (!q2PipelinesReady) ensureQ2Pipelines();
      if (q2PipelinesReady) {
        if (!T.q2Ready) ensureQ2Targets();
        useQ2 = T.q2Ready;
      }
    }
    if (!useQ2) T.cur = 0;

    ext.set(uniforms.subarray(0, UNIFORM_VEC4S * 4));
    ext[24] = W; ext[25] = H;
    const hasActors = ext[54] > 0.5 && state.actorCount > 0;
    if (hasActors) ext[54] = Math.min(ext[54], state.actorCount);
    else ext[54] = 0;
    const hasDlights = (hasActors || state.actorCount === 0) && state.dlightCount > 0;
    const P0 = UNIFORM_VEC4S * 4, F0 = P0 + 16, DL0 = F0 + 4, CR0 = DL0 + 4;
    const SM0 = CR0 + 4, SC0 = SM0 + 4, PS0 = SC0 + 16, AC0 = PS0 + 16, AB0 = AC0 + 4;
    const JM0 = AB0 + 4, JI0 = JM0 + 4, FM0 = JI0 + 4, FI0 = FM0 + 4;
    const effQuality = (state.quality === 2 && !useQ2) ? 1 : state.quality;
    ext.set(state.hasPrev ? state.prev : uniforms.subarray(0, 16), P0);
    ext[F0] = state.frame;
    ext[F0 + 1] = effQuality;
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

    // Skip quarter-res prepass on Descent isometric levels (ext[28] < 0) and lazily compile pPrepass for City
    const wantPrepass = state.prepass && ext[28] >= 0;
    if (wantPrepass && !pPrepass) ensurePrepassPipeline();
    const runPrepass = wantPrepass && !!pPrepass;
    if (runPrepass) ensurePrepassTarget();
    ext[SM0 + 3] = runPrepass ? 1 : 0;

    ext.set(state.splitCams, SC0);
    ext.set(state.hasPrevSplit ? state.prevSplit : state.splitCams, PS0);
    ext.set(jumpMinMeta, JM0);
    ext.set(jumpInvMeta, JI0);
    ext.set(fogMinMeta, FM0);
    ext.set(fogInvMeta, FI0);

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

    flushDynBuf();
    const enc = device.createCommandEncoder();
    const k = T.cur;
    if (runPrepass) pass(enc, T.prepassDesc, pPrepass, bindGroup);
    // Skip shell prepass completely when dynamic craters exist (ext[80] > 0.5)
    if (shellPassHook && !(ext[80] > 0.5)) {
      const sv = shellPassHook(enc, T.w, T.h, uniformBuf, state.splitCount);
      if ((sv || null) !== shellViewOverride) setShellTexture(sv || null);
    }
    secPass(enc, T.geomDescStore[k], pGeom, T.geomBG);
    secPass(enc, T.shadeDesc, pShade, T.shadeBG[k]);
    if (effQuality >= 1) {
      secPass(enc, T.shadowDesc, pShadow, T.secBG[k]);
      if (ext[23] > 0.5) secPass(enc, T.reflDesc, pRefl, T.secBG[k]);
    }
    if (useQ2) {
      secPass(enc, T.giDesc, pGI, T.secBG[k]);
    }

    const gx = (T.w + 7) >> 3, gy = (T.h + 7) >> 3;
    const cp = enc.beginComputePass();
    if (effQuality >= 1 && ext[23] > 0.5) {
      cp.setPipeline(pReflBlurH); cp.setBindGroup(0, T.reflBlurH[k]); cp.dispatchWorkgroups((T.hw + 15) >> 4, (T.hh + 7) >> 3);
      cp.setPipeline(pReflBlurV); cp.setBindGroup(0, T.reflBlurV[k]); cp.dispatchWorkgroups((T.hw + 7) >> 3, (T.hh + 15) >> 4);
    }
    if (useQ2) {
      cp.setPipeline(pTemporal); cp.setBindGroup(0, T.temporal[k]); cp.dispatchWorkgroups(gx, gy);
      cp.setPipeline(pDenoiseH); cp.setBindGroup(0, T.denoiseH[k]); cp.dispatchWorkgroups(gx, gy);
      cp.setPipeline(pCompV); cp.setBindGroup(0, T.compV[k]); cp.dispatchWorkgroups(gx, gy);
      T.cur = 1 - k;
    } else if (effQuality === 1 || effQuality === 3) {
      cp.setPipeline(pCompQ1); cp.setBindGroup(0, T.compQ1[k]); cp.dispatchWorkgroups(gx, gy);
    } else {
      cp.setPipeline(pCompFast); cp.setBindGroup(0, T.compFast); cp.dispatchWorkgroups(gx, gy);
    }
    if (state.bloom > 0) {
      for (let i = 0; i < T.nBloom; i++) {
        const d = T.down[i];
        if (i === 0) cp.setPipeline(pDownK);
        else if (i === 1) cp.setPipeline(pDown);
        cp.setBindGroup(0, T.downBG[i]);
        cp.dispatchWorkgroups((d.w + 7) >> 3, (d.h + 7) >> 3);
      }
      cp.setPipeline(pUp);
      for (let i = T.up.length - 1; i >= 0; i--) {
        const uTex = T.up[i];
        cp.setBindGroup(0, T.upBG[i]);
        cp.dispatchWorkgroups((uTex.w + 7) >> 3, (uTex.h + 7) >> 3);
      }
    }
    cp.end();

    finalAtt.view = context.getCurrentTexture().createView();
    pass(enc, finalDesc, pFinal, T.finalBG);

    // Optional live Rearview Mirror mini-raymarch (256x80, throttled to 30 Hz, maxSteps <= 64, volBeams = 0)
    const doMirror = !!(mirrorCam && bindGroupMirror);
    if (doMirror) {
      ensureMirrorTargets();
      const updateMirror = !mirrorHasRendered || ((mirrorFrameCounter & 1) === 0);
      mirrorFrameCounter++;
      if (updateMirror) {
        extM.set(ext);
        extM[0] = mirrorCam.pos[0]; extM[1] = mirrorCam.pos[1]; extM[2] = mirrorCam.pos[2];
        extM[4] = mirrorCam.fwd[0]; extM[5] = mirrorCam.fwd[1]; extM[6] = mirrorCam.fwd[2];
        extM[7] = Math.tan(((mirrorCam.fov || 46) * Math.PI) / 360);
        extM[8] = mirrorCam.right[0]; extM[9] = mirrorCam.right[1]; extM[10] = mirrorCam.right[2];
        extM[11] = MIRROR_W / MIRROR_H;
        extM[12] = mirrorCam.up[0]; extM[13] = mirrorCam.up[1]; extM[14] = mirrorCam.up[2];
        extM[24] = MIRROR_W; extM[25] = MIRROR_H;
        extM[41] = Math.min(ext[41], 64); // fast march cap <= 64 for 30 Hz rearview
        extM[43] = 0; // no debug heatmap in mirror
        extM[F0 + 1] = 0; // fast quality shading
        extM[SM0] = 0; // single viewport
        extM[SM0 + 3] = 0; // no prepass
        extM[SC0] = mirrorCam.pos[0]; extM[SC0 + 1] = mirrorCam.pos[1]; extM[SC0 + 2] = mirrorCam.pos[2];
        device.queue.writeBuffer(uniformBufMirror, 0, extM);

        // Zero volumetric beam count in GPU dynBuf during mirror shade pass, restore on next frame flush
        if (prevVBeamN > 0) {
          enc.clearBuffer(actorBuf, VBEAM_OFF, 16);
          markDyn(9, VBEAM_OFF, VBEAM_OFF + 16);
        }

        const mg = enc.beginRenderPass(M.geomDesc);
        mg.setPipeline(pGeom);
        mg.setBindGroup(0, bindGroupMirror);
        mg.setBindGroup(1, M.geomBG);
        mg.draw(3);
        mg.end();

        const ms = enc.beginRenderPass(M.shadeDesc);
        ms.setPipeline(pShade);
        ms.setBindGroup(0, bindGroupMirror);
        ms.setBindGroup(1, M.shadeBG);
        ms.draw(3);
        ms.end();

        const mc = enc.beginComputePass();
        mc.setPipeline(pCompFast);
        mc.setBindGroup(0, M.compFastBG);
        mc.dispatchWorkgroups((MIRROR_W + 7) >> 3, (MIRROR_H + 7) >> 3);
        mc.end();
        mirrorHasRendered = true;
      }
    }

    if (postOverlayHook) {
      const blurIdx = Math.min(1, T.down.length - 1);
      postOverlayHook(enc, finalAtt.view, canvas.width, canvas.height, {
        frontView: T.hdr.v,
        blurView: state.bloom > 0 ? T.down[blurIdx].v : T.hdr.v,
        mirrorView: doMirror ? M.hdr.v : T.hdr.v,
        hasMirror: doMirror,
        exposure: ext[40],
        sampler,
      });
    }

    const activePick = pick || deferredPick;
    let ranPick = null;
    if (activePick && !pickBusy) {
      if (!pickPipeline) {
        deferredPick = activePick;
        ensurePickPipeline();
      } else {
        deferredPick = null;
        ranPick = activePick;
        const pp = enc.beginRenderPass(pickDesc);
        pp.setPipeline(pickPipeline);
        pp.setBindGroup(0, bindGroup);
        pp.draw(3);
        pp.end();
        enc.copyTextureToBuffer({ texture: pickTex }, { buffer: pickBuf, bytesPerRow: 256 }, [1, 1]);
      }
    }
    device.queue.submit([enc.finish()]);
    if (ranPick) {
      pickBusy = true;
      pickBuf.mapAsync(GPUMapMode.READ).then(() => {
        const v = Array.from(new Float32Array(pickBuf.getMappedRange(0, 16)));
        pickBuf.unmap();
        pickBusy = false;
        ranPick.onResult(v, ranPick.meta);
      }, () => { pickBusy = false; });
    }
  }

  return {
    device, format, volumeAtlas, textureAtlas, info: { hasF16, hasRG11 },
    setScene, setActors, setCraters, setCoopPlayers, setSplitCameras, setRigBuffer, setFogOfWar, setVolBeams,
    setJumpMap, setFogVolume, setShellTexture, setShellPass, setPostOverlay, setMirrorCamera, getSceneBuffers: () => buffers, render,
    setQuality: (q) => {
      state.quality = Math.max(0, Math.min(3, q | 0));
      state.reset = true;
      if (state.quality === 2 && !q2PipelinesReady) ensureQ2Pipelines();
    },
    setRenderScale: (s) => { state.scale = Math.max(0.15, Math.min(2.0, s)); },
    setBloom: (b) => { state.bloom = b; },
    setPrepass: (on) => { state.prepass = !!on; },
    setJumpMapEnabled: (on) => {
      state.useJumpMap = !!on;
      if (state.useJumpMap) {
        if (lastJumpBaked) setJumpMap(lastJumpBaked.view, lastJumpBaked.min, lastJumpBaked.inv);
        else if (pendingBakeGrid) scheduleSceneBake(pendingBakeGrid, true);
      } else {
        setJumpMap(null, null, null);
      }
    },
    setFogVolumeEnabled: (on) => {
      state.useFogVol = !!on;
      if (state.useFogVol) {
        if (lastFogBaked) setFogVolume(lastFogBaked.view, lastFogBaked.min, lastFogBaked.inv);
        else if (pendingBakeGrid) scheduleSceneBake(pendingBakeGrid, true);
      } else {
        setFogVolume(null, null, null);
      }
    },
    setVolBeamsEnabled: (on) => {
      state.useVolBeams = !!on;
      if (!state.useVolBeams) setVolBeams(null, 0, 0);
    },
    setShellEnabled: (on) => { state.useShell = !!on; shellPass.setEnabled(state.useShell); },
    get shellBoxCount() { return shellPass.getCount(); },
    get jumpDims() { return lastJumpBaked ? lastJumpBaked.dims : null; },
    get quality() { return state.quality; },
    onDone: () => device.queue.onSubmittedWorkDone(),
  };
}
