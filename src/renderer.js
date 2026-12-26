// WebGPU setup.
//
// Per frame:
//   scene     - fullscreen raymarch into a 32-byte/px G-buffer at render resolution:
//               direct (+roughness/dyn), diffuse (+octN.x), specular (+octN.y),
//               albedo (+fog transmittance), and 32-bit float depth (ping-ponged)
//   gi        - (quality 2) quarter-res 1-bounce diffuse GI using exact G-buffer depth + normal
//   temporal  - (quality 2) normal+depth-aware GI upsample and 2x2 depth-aware temporal accumulation
//   denoise   - separable normal+depth-aware filter (diffuse + glossy at q2, glossy only at q1,
//               bypassed at q0), combining into linear HDR
//   bloom     - 13-tap downsample / tent upsample chain (skipped when bloom == 0)
//   final     - native 1-tap or 9-tap Catmull-Rom upscale to canvas, bloom, exposure, tonemap
// plus a 1-pixel "pick" pass that marches the same SDF under the cursor.
import { SHADER } from './shader.js';
import { TEMPORAL, DENOISE_H, COMPOSITE, BLOOM_DOWN, BLOOM_UP, FINAL } from './post.js';

export const UNIFORM_VEC4S = 21; // what callers fill in; the renderer appends 7 more
const U_VEC4S = UNIFORM_VEC4S + 7;
export const MAX_ACTORS = 160; // dynamic actors (enemies, projectiles, fx, props, loot): 6 vec4 each
export const ACTOR_FLOATS = 24;
export const MAX_DLIGHTS = 48; // dynamic point lights: 2 vec4 each (pos, radius | rgb, intensity), 3 per actor slot
export const DLIGHT_FLOATS = 8;
export const MAX_CRATERS = 48; // terrain craters: 2 vec4 each, 3 per actor slot, after the lights
const DLIGHT_SLOTS = Math.ceil(MAX_DLIGHTS / 3); // 16
const CRATER_SLOTS = Math.ceil(MAX_CRATERS / 3); // 16
const BOUNDS_SLOTS = Math.ceil(MAX_ACTORS / 6);  // 27 (160 vec4f compact actor bounds)
const GRID_V4 = 32;                              // 64 cells x 2 u32 = 32 vec4f
const TOTAL_V4 = MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2 + MAX_ACTORS + GRID_V4 * 2;
const BLOOM_LEVELS = 6;

// actor types that don't cast solid shadows: bolts(4), rings(5), loot(6), chips(7), flames(9), fireballs(11), sparks(12)
const NO_SHADOW_TYPE = new Set([4, 5, 6, 7, 9, 11, 12]);

// Build an 8x8 spatial 48-bit mask grid over 2D circles (x, z, r) from a strided Float32Array.
// Writes 128 u32s into maskOut and returns [minX, minZ, invSpanX, invSpanZ] in gridOut.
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
  const device = await adapter.requestDevice();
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
  const module = await compile(SHADER, 'scene');
  const mTemporal = await compile(TEMPORAL, 'temporal');
  const mDenoiseH = await compile(DENOISE_H, 'denoise-h');
  const mComposite = await compile(COMPOSITE, 'composite');
  const mDown = await compile(BLOOM_DOWN, 'bloom-down');
  const mUp = await compile(BLOOM_UP, 'bloom-up');
  const mFinal = await compile(FINAL, 'final');

  // explicit layout shared by the scene, GI, and pick pipelines
  const F = GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
      .concat([1, 2, 3, 4, 5, 6, 7, 8].map((b) => ({ binding: b, visibility: F, buffer: { type: 'read-only-storage' } }))),
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const HDR = 'rgba16float';
  // 4 color targets = 32 bytes/sample (core WebGPU limit); depth lives in a hardware depth32float attachment
  const GBUF = [HDR, HDR, HDR, 'rgba8unorm'];
  const bglGI = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: F, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'unfilterable-float' } },
    ],
  });

  device.pushErrorScope('validation');
  const tri = { topology: 'triangle-list' };
  const pipeline = device.createRenderPipeline({
    layout, vertex: { module, entryPoint: 'vs' }, primitive: tri,
    fragment: { module, entryPoint: 'fs', targets: GBUF.map((f) => ({ format: f })) },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });
  const pGI = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [bgl, bglGI] }), vertex: { module, entryPoint: 'vs' }, primitive: tri,
    fragment: { module, entryPoint: 'fsGI', targets: [{ format: HDR }] },
  });
  const pickPipeline = device.createRenderPipeline({
    layout, vertex: { module, entryPoint: 'vs' }, primitive: tri,
    fragment: { module, entryPoint: 'fsPick', targets: [{ format: 'rgba32float' }] },
  });
  const post = (m, entry, formats) => device.createRenderPipeline({
    layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, primitive: tri,
    fragment: { module: m, entryPoint: entry, targets: formats.map((f) => ({ format: f })) },
  });
  const pTemporal = post(mTemporal, 'fs', [HDR, HDR]);
  const pDenoiseH = post(mDenoiseH, 'fsH', [HDR, HDR]);
  const pSpecH = post(mDenoiseH, 'fsSpecH', [HDR]);
  const pCompV = post(mComposite, 'fsV', [HDR]);
  const pSpecV = post(mComposite, 'fsSpecV', [HDR]);
  const pCompFast = post(mComposite, 'fsFast', [HDR]);
  const pDownK = post(mDown, 'fsDownKaris', [HDR]);
  const pDown = post(mDown, 'fsDown', [HDR]);
  const pUp = post(mUp, 'fs', [HDR]);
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

  // Single storage buffer for dynamic data (flat vec4f layout matching shader.js)
  const DLIGHT_OFF = MAX_ACTORS * 6 * 16;                    // 960 * 16
  const CRATER_OFF = (MAX_ACTORS * 6 + MAX_DLIGHTS * 2) * 16; // 1056 * 16
  const BOUNDS_OFF = (MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2) * 16; // 1152 * 16
  const DLGRID_OFF = (MAX_ACTORS * 6 + MAX_DLIGHTS * 2 + MAX_CRATERS * 2 + MAX_ACTORS) * 16; // 1312 * 16
  const CRGRID_OFF = DLGRID_OFF + GRID_V4 * 16;               // 1344 * 16
  const actorBuf = device.createBuffer({ size: TOTAL_V4 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  void DLIGHT_SLOTS; void CRATER_SLOTS; void BOUNDS_SLOTS;

  // Reusable staging arrays (zero per-frame allocations)
  const boundsStaging = new Float32Array(MAX_ACTORS * 4);
  const dlMask = new Uint32Array(128);
  const crMask = new Uint32Array(128);
  const dlGridMeta = new Float32Array(4);
  const crGridMeta = new Float32Array(4);

  function storage(data) {
    const size = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
    const buf = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  const state = { frame: 0, reset: true, prev: new Float32Array(16), hasPrev: false, actorCount: null, dlightCount: 0, quality: 2, scale: 1, bloom: 0.045 };

  function setScene(g) {
    for (const b of buffers) b.destroy();
    buffers = [g.primF, g.cells, g.primIdx, g.lightF, g.lightIdx, g.cellMaxY, g.matF].map(storage);
    bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: uniformBuf } }]
        .concat(buffers.map((b, i) => ({ binding: i + 1, resource: { buffer: b } })))
        .concat([{ binding: 8, resource: { buffer: actorBuf } }]),
    });
    crGridMeta.fill(0);
    state.reset = true;
    state.hasPrev = false;
  }

  // per-frame dynamic actors and lights (only used by the next render)
  function setActors(f32, count, lights, nLights) {
    const na = Math.min(count, MAX_ACTORS);
    if (na > 0) {
      device.queue.writeBuffer(actorBuf, 0, f32.buffer, f32.byteOffset, na * ACTOR_FLOATS * 4);
      // pack compact 16-byte SoA bounds: (x, y + by, z, signedRadius)
      for (let i = 0; i < na; i++) {
        const o = i * ACTOR_FLOATS, bo = i * 4;
        const ty = Math.round(f32[o + 3]);
        boundsStaging[bo] = f32[o];
        boundsStaging[bo + 1] = f32[o + 1] + f32[o + 15];
        boundsStaging[bo + 2] = f32[o + 2];
        const br = f32[o + 14];
        boundsStaging[bo + 3] = ty === 10 ? 0 : NO_SHADOW_TYPE.has(ty) ? -br : br;
      }
      device.queue.writeBuffer(actorBuf, BOUNDS_OFF, boundsStaging.buffer, 0, na * 16);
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

  // terrain craters (persist until replaced; caller passes count and simTime in u.deform)
  function setCraters(f32, n) {
    const nc = Math.min(n, MAX_CRATERS);
    if (nc > 0) {
      device.queue.writeBuffer(actorBuf, CRATER_OFF, f32.buffer, f32.byteOffset, nc * DLIGHT_FLOATS * 4);
      // cover scorch radius (0.835 * 1.9 * r ~ 1.59*r) + margin so both carve() and craterShade() hit
      buildMaskGrid(f32, nc, DLIGHT_FLOATS, 1.65, 0.1, crMask, crGridMeta);
      device.queue.writeBuffer(actorBuf, CRGRID_OFF, crMask.buffer, 0, crMask.byteLength);
    } else {
      crGridMeta.fill(0);
    }
  }

  // ---- render targets & cached views, rebuilt only when render size changes
  let T = null;
  function tex(w, h, fmt) {
    return device.createTexture({ size: [w, h], format: fmt, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  }
  function ensureTargets(w, h) {
    if (T && T.w === w && T.h === h) return;
    if (T) for (const t of T.all) t.destroy();
    const all = [];
    const mk = (ww, hh, f) => { const t = tex(ww, hh, f); all.push(t); return { t, v: t.createView() }; };
    const g = [mk(w, h, HDR), mk(w, h, HDR), mk(w, h, HDR), mk(w, h, 'rgba8unorm')];
    const depth = [mk(w, h, 'depth32float'), mk(w, h, 'depth32float')]; // ping-pong hardware 32-bit depth
    const hist = [[mk(w, h, HDR), mk(w, h, HDR)], [mk(w, h, HDR), mk(w, h, HDR)]]; // [diff, spec] x2
    const hdr = mk(w, h, HDR);
    const gi = mk(Math.max(1, (w + 1) >> 1), Math.max(1, (h + 1) >> 1), HDR);
    const down = [], up = [];
    let mw = w, mh = h;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      mw = Math.max(1, (mw + 1) >> 1);
      mh = Math.max(1, (mh + 1) >> 1);
      down.push(mk(mw, mh, HDR));
      if (i < BLOOM_LEVELS - 1) up.push(mk(mw, mh, HDR));
    }

    const bg = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map(([b, r]) => ({ binding: b, resource: r })) });
    const seq = (list) => list.map((r, i) => [i, r]);

    // ping-pong k = 0 or 1: scene writes depth[1-k], temporal reads hist[k]/depth[k] and writes hist[1-k],
    // denoiseH reads hist[1-k] and writes scratch into hist[k] (dead for rest of frame), compositeV reads hist[k]
    const sceneViews = [g[0].v, g[1].v, g[2].v, g[3].v];
    const giBG = [0, 1].map((k) => device.createBindGroup({
      layout: bglGI,
      entries: [{ binding: 0, resource: depth[1 - k].v }, { binding: 1, resource: g[1].v }, { binding: 2, resource: g[2].v }],
    }));
    const temporal = [0, 1].map((k) => bg(pTemporal, seq([
      { buffer: uniformBuf }, g[0].v, g[1].v, g[2].v, depth[1 - k].v, depth[k].v, hist[k][0].v, hist[k][1].v, gi.v,
    ])));
    const denoiseH = [0, 1].map((k) => bg(pDenoiseH, seq([
      g[0].v, g[1].v, g[2].v, depth[1 - k].v, hist[1 - k][0].v, hist[1 - k][1].v,
    ])));
    const compV = [0, 1].map((k) => bg(pCompV, seq([
      g[0].v, g[1].v, g[2].v, g[3].v, depth[1 - k].v, hist[k][0].v, hist[k][1].v,
    ])));
    // quality 1: spec-only separable blur using hist[0][1] as horizontal scratch, sharp diffuse from g[1]
    const specH = [0, 1].map((k) => bg(pSpecH, seq([g[0].v, g[1].v, g[2].v, depth[1 - k].v])));
    const specV = [0, 1].map((k) => bg(pSpecV, [
      [0, g[0].v], [1, g[1].v], [2, g[2].v], [3, g[3].v], [4, depth[1 - k].v], [6, hist[0][1].v],
    ]));
    // quality 0: zero-blur direct combine
    const compFast = [0, 1].map((k) => bg(pCompFast, seq([g[0].v, g[1].v, g[2].v, g[3].v, depth[1 - k].v])));

    const downBG = down.map((t, i) => bg(i === 0 ? pDownK : pDown, seq([i === 0 ? hdr.v : down[i - 1].v, sampler])));
    const upBG = up.map((t, i) => bg(pUp, seq([i === up.length - 1 ? down[i + 1].v : up[i + 1].v, down[i].v, sampler])));
    const finalBG = bg(pFinal, seq([{ buffer: uniformBuf }, hdr.v, up[0].v, sampler, { buffer: postBuf }]));

    const histViews = [0, 1].map((k) => [hist[k][0].v, hist[k][1].v]);
    T = {
      w, h, all, g, depth, hist, histViews, hdr, gi, giBG, down, up,
      sceneViews, temporal, denoiseH, compV, specH, specV, compFast, downBG, upBG, finalBG, cur: 0,
    };
    state.reset = true;
  }

  const ext = new Float32Array(U_VEC4S * 4);
  const postU = new Float32Array(8);
  const CLEAR = { r: 0, g: 0, b: 0, a: 0 };
  const pass = (enc, views, pipe, group) => {
    const p = enc.beginRenderPass({ colorAttachments: views.map((v) => ({ view: v, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR })) });
    p.setPipeline(pipe);
    p.setBindGroup(0, group);
    p.draw(3);
    p.end();
  };

  // pick: {meta, onResult(floats[4], meta)} — skipped while a readback is in flight
  function render(uniforms, pick) {
    if (!bindGroup) return;
    const maxDim = device.limits.maxTextureDimension2D || 4096;
    const W = Math.max(16, Math.min(maxDim, Math.round(canvas.width * state.scale)));
    const H = Math.max(16, Math.min(maxDim, Math.round(canvas.height * state.scale)));
    ensureTargets(W, H);
    ext.set(uniforms.subarray(0, UNIFORM_VEC4S * 4));
    ext[24] = W; ext[25] = H; // res: the render resolution
    if (state.actorCount !== null) ext[54] = state.actorCount;
    const P0 = UNIFORM_VEC4S * 4, F0 = P0 + 16, DL0 = F0 + 4, CR0 = DL0 + 4;
    ext.set(state.hasPrev ? state.prev : uniforms.subarray(0, 16), P0); // previous camera
    ext[F0] = state.frame;
    ext[F0 + 1] = state.quality;
    ext[F0 + 2] = state.actorCount !== null ? state.dlightCount : 0;
    ext[F0 + 3] = state.reset ? 1 : 0;
    if (state.actorCount !== null && state.dlightCount > 0) ext.set(dlGridMeta, DL0);
    else { ext[DL0] = ext[DL0 + 1] = ext[DL0 + 2] = ext[DL0 + 3] = 0; }
    if (ext[80] > 0.5) ext.set(crGridMeta, CR0);
    else { ext[CR0] = ext[CR0 + 1] = ext[CR0 + 2] = ext[CR0 + 3] = 0; }

    state.prev.set(uniforms.subarray(0, 16));
    state.hasPrev = true;
    state.actorCount = null; state.dlightCount = 0; state.reset = false;
    state.frame = (state.frame + 1) % 65536;
    device.queue.writeBuffer(uniformBuf, 0, ext);
    postU[0] = state.bloom; postU[1] = BLOOM_LEVELS; postU[2] = 0; postU[3] = 0;
    postU[4] = canvas.width; postU[5] = canvas.height; postU[6] = 0; postU[7] = 0;
    device.queue.writeBuffer(postBuf, 0, postU);

    const enc = device.createCommandEncoder();
    const k = T.cur;
    {
      const sp = enc.beginRenderPass({
        colorAttachments: T.sceneViews.map((v) => ({ view: v, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR })),
        depthStencilAttachment: { view: T.depth[1 - k].v, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1.0 },
      });
      sp.setPipeline(pipeline); sp.setBindGroup(0, bindGroup); sp.draw(3); sp.end();
    }
    if (state.quality >= 2) {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: T.gi.v, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: -1 } }] });
      p.setPipeline(pGI); p.setBindGroup(0, bindGroup); p.setBindGroup(1, T.giBG[k]); p.draw(3); p.end();
      pass(enc, T.histViews[1 - k], pTemporal, T.temporal[k]);
      pass(enc, T.histViews[k], pDenoiseH, T.denoiseH[k]);
      pass(enc, [T.hdr.v], pCompV, T.compV[k]);
      T.cur = 1 - k;
    } else if (state.quality === 1 && ext[23] > 0.5) {
      pass(enc, [T.hist[0][1].v], pSpecH, T.specH[k]);
      pass(enc, [T.hdr.v], pSpecV, T.specV[k]);
    } else {
      pass(enc, [T.hdr.v], pCompFast, T.compFast[k]);
    }
    if (state.bloom > 0) {
      for (let i = 0; i < BLOOM_LEVELS; i++) pass(enc, [T.down[i].v], i === 0 ? pDownK : pDown, T.downBG[i]);
      for (let i = T.up.length - 1; i >= 0; i--) pass(enc, [T.up[i].v], pUp, T.upBG[i]);
    }
    pass(enc, [context.getCurrentTexture().createView()], pFinal, T.finalBG);

    const doPick = pick && !pickBusy;
    if (doPick) {
      const pp = enc.beginRenderPass({
        colorAttachments: [{ view: pickTexView, loadOp: 'clear', storeOp: 'store', clearValue: { r: -1, g: 0, b: 0, a: 0 } }],
      });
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
    device, setScene, setActors, setCraters, render,
    // lighting quality: 0 = classic (no shadows / GI), 1 = shadows + glossy reflections, 2 = + one-bounce GI
    setQuality: (q) => { state.quality = Math.max(0, Math.min(2, q | 0)); state.reset = true; },
    // fraction of the canvas resolution that is raymarched (the rest is a sharp upscale; >1 supersamples)
    setRenderScale: (s) => { state.scale = Math.max(0.15, Math.min(2.0, s)); },
    setBloom: (b) => { state.bloom = b; },
    get quality() { return state.quality; },
    onDone: () => device.queue.onSubmittedWorkDone(),
  };
}
