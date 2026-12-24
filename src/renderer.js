// WebGPU setup.
//
// Per frame:
//   scene     - fullscreen raymarch into a small G-buffer at the render resolution:
//               direct light (emission, highlights, dynamic lights, fog), a noisy diffuse
//               irradiance sample (one shadow ray + one bounce), a noisy glossy reflection
//               sample, and albedo / fog transmittance
//   temporal  - reproject and accumulate the noisy lighting (ping-pong history)
//   composite - denoise and combine into linear HDR
//   bloom     - downsample / upsample chain
//   final     - Catmull-Rom upscale to the canvas, bloom, exposure, tonemap
// plus a 1-pixel "pick" pass that marches the same SDF under the cursor and reads
// back the hit distance + normal (so tools hit exactly what you see).
import { SHADER } from './shader.js';
import { TEMPORAL, COMPOSITE, BLOOM_DOWN, BLOOM_UP, FINAL } from './post.js';

export const UNIFORM_VEC4S = 21; // what callers fill in; the renderer appends 5 more
const U_VEC4S = UNIFORM_VEC4S + 5;
export const MAX_ACTORS = 160; // dynamic actors (enemies, projectiles, fx, props, loot): 6 vec4 each
export const ACTOR_FLOATS = 24;
export const MAX_DLIGHTS = 48; // dynamic point lights: 2 vec4 each (pos, radius | rgb, intensity), 3 per actor slot
export const DLIGHT_FLOATS = 8;
export const MAX_CRATERS = 48; // terrain craters: 2 vec4 each, 3 per actor slot, after the lights
const DLIGHT_SLOTS = Math.ceil(MAX_DLIGHTS / 3), CRATER_SLOTS = MAX_CRATERS / 3;
const BLOOM_LEVELS = 6;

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
  const mComposite = await compile(COMPOSITE, 'composite');
  const mDown = await compile(BLOOM_DOWN, 'bloom-down');
  const mUp = await compile(BLOOM_UP, 'bloom-up');
  const mFinal = await compile(FINAL, 'final');

  // explicit layout shared by the scene and pick pipelines (pick doesn't touch every binding)
  const F = GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
      .concat([1, 2, 3, 4, 5, 6, 7, 8].map((b) => ({ binding: b, visibility: F, buffer: { type: 'read-only-storage' } }))),
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const HDR = 'rgba16float';
  const GBUF = [HDR, HDR, HDR, 'rgba8unorm']; // direct, diffuse (+distance), specular (+roughness), albedo (+fog transmittance)
  const bglGI = device.createBindGroupLayout({
    entries: [0].map((b) => ({ binding: b, visibility: F, texture: { sampleType: 'unfilterable-float' } })),
  });

  device.pushErrorScope('validation');
  const tri = { topology: 'triangle-list' };
  const pipeline = device.createRenderPipeline({
    layout, vertex: { module, entryPoint: 'vs' }, primitive: tri,
    fragment: { module, entryPoint: 'fs', targets: GBUF.map((f) => ({ format: f })) },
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
  const pComposite = post(mComposite, 'fs', [HDR]);
  const pDownK = post(mDown, 'fsDownKaris', [HDR]);
  const pDown = post(mDown, 'fsDown', [HDR]);
  const pUp = post(mUp, 'fs', [HDR]);
  const pFinal = post(mFinal, 'fs', [format]);
  const perr = await device.popErrorScope();
  if (perr) throw new Error('Pipeline error: ' + perr.message);

  const uniformBuf = device.createBuffer({ size: U_VEC4S * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const postBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pickTex = device.createTexture({ size: [1, 1], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const pickBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  let pickBusy = false;
  let buffers = [];
  let bindGroup = null;
  // actors, then dynamic lights (one buffer: the default limit is 8 storage buffers per stage)
  const ACTOR_BYTES = MAX_ACTORS * ACTOR_FLOATS * 4;
  const actorBuf = device.createBuffer({ size: ACTOR_BYTES + (DLIGHT_SLOTS + CRATER_SLOTS) * ACTOR_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

  function storage(data) {
    const size = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
    const buf = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  const state = { frame: 0, reset: true, prev: null, actorCount: null, dlightCount: 0, quality: 2, scale: 1, bloom: 0.045 };

  function setScene(g) {
    for (const b of buffers) b.destroy();
    buffers = [g.primF, g.cells, g.primIdx, g.lightF, g.lightIdx, g.cellMaxY, g.matF].map(storage);
    bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: uniformBuf } }]
        .concat(buffers.map((b, i) => ({ binding: i + 1, resource: { buffer: b } })))
        .concat([{ binding: 8, resource: { buffer: actorBuf } }]),
    });
    state.reset = true;
  }
  // per-frame dynamic actors and lights (only used by the next render)
  function setActors(f32, count, lights, nLights) {
    if (count > 0) device.queue.writeBuffer(actorBuf, 0, f32.buffer, f32.byteOffset, Math.min(count, MAX_ACTORS) * ACTOR_FLOATS * 4);
    state.actorCount = Math.min(count, MAX_ACTORS);
    state.dlightCount = 0;
    if (lights && nLights > 0) {
      const n = Math.min(nLights, MAX_DLIGHTS);
      device.queue.writeBuffer(actorBuf, ACTOR_BYTES, lights.buffer, lights.byteOffset, n * DLIGHT_FLOATS * 4);
      state.dlightCount = n;
    }
  }

  // terrain craters (persist until replaced; the caller passes the count in its uniforms)
  function setCraters(f32, n) {
    if (n > 0) device.queue.writeBuffer(actorBuf, ACTOR_BYTES + DLIGHT_SLOTS * ACTOR_FLOATS * 4, f32.buffer, f32.byteOffset, Math.min(n, MAX_CRATERS) * DLIGHT_FLOATS * 4);
  }

  // ---- render targets, rebuilt when the render size changes
  let T = null;
  function tex(w, h, fmt) {
    return device.createTexture({ size: [w, h], format: fmt, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  }
  function ensureTargets(w, h) {
    if (T && T.w === w && T.h === h) return;
    if (T) for (const t of T.all) t.destroy();
    const all = [];
    const mk = (ww, hh, f) => { const t = tex(ww, hh, f); all.push(t); return t; };
    const g = GBUF.map((f) => mk(w, h, f));
    const hist = [[mk(w, h, HDR), mk(w, h, HDR)], [mk(w, h, HDR), mk(w, h, HDR)]]; // [diff, spec] x2
    const hdr = mk(w, h, HDR);
    const gi = mk(Math.max(1, (w + 1) >> 1), Math.max(1, (h + 1) >> 1), HDR);
    const down = [], up = [];
    for (let i = 1; i <= BLOOM_LEVELS; i++) down.push(mk(Math.max(1, w >> i), Math.max(1, h >> i), HDR));
    for (let i = 1; i < BLOOM_LEVELS; i++) up.push(mk(Math.max(1, w >> i), Math.max(1, h >> i), HDR));
    const V = (t) => t.createView();
    // entries are [binding, resource] pairs (auto layouts drop bindings a shader doesn't use)
    const bg = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map(([b, r]) => ({ binding: b, resource: r })) });
    const seq = (list) => list.map((r, i) => [i, r]);
    const temporal = [0, 1].map((k) => bg(pTemporal, seq([{ buffer: uniformBuf }, V(g[1]), V(g[2]), V(hist[k][0]), V(hist[k][1]), sampler, V(gi)])));
    const giBG = device.createBindGroup({ layout: bglGI, entries: [{ binding: 0, resource: V(g[1]) }] });
    const composite = [0, 1].map((k) => bg(pComposite, [[1, V(g[0])], [2, V(g[3])], [3, V(hist[1 - k][0])], [4, V(hist[1 - k][1])]]));
    const downBG = down.map((t, i) => bg(i === 0 ? pDownK : pDown, seq([V(i === 0 ? hdr : down[i - 1]), sampler])));
    // up[i] = down[i] + tent(up[i + 1]), with the smallest level's "up" being down itself
    const upBG = up.map((t, i) => bg(pUp, seq([V(i === up.length - 1 ? down[i + 1] : up[i + 1]), V(down[i]), sampler])));
    const finalBG = bg(pFinal, seq([{ buffer: uniformBuf }, V(hdr), V(up[0]), sampler, { buffer: postBuf }]));
    T = { w, h, all, g, hist, hdr, gi, giBG, down, up, temporal, composite, downBG, upBG, finalBG, cur: 0 };
    state.reset = true;
  }

  const ext = new Float32Array(U_VEC4S * 4);
  const postU = new Float32Array(8);
  const pass = (enc, view, pipe, group, extra) => {
    const views = Array.isArray(view) ? view : [view];
    const p = enc.beginRenderPass({ colorAttachments: views.map((v) => ({ view: v, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } })) });
    p.setPipeline(pipe);
    p.setBindGroup(0, group);
    p.draw(3);
    p.end();
    void extra;
  };

  // pick: {meta, onResult(floats[4], meta)} — skipped while a readback is in flight
  function render(uniforms, pick) {
    if (!bindGroup) return;
    const W = Math.max(16, Math.round(canvas.width * state.scale));
    const H = Math.max(16, Math.round(canvas.height * state.scale));
    ensureTargets(W, H);
    ext.set(uniforms.subarray(0, UNIFORM_VEC4S * 4));
    ext[24] = W; ext[25] = H; // res: the render resolution
    if (state.actorCount !== null) ext[54] = state.actorCount;
    const P0 = UNIFORM_VEC4S * 4, F0 = P0 + 16;
    ext.set(state.prev || uniforms.subarray(0, 16), P0); // previous camera
    ext[F0] = state.frame; ext[F0 + 1] = state.quality; ext[F0 + 2] = state.actorCount !== null ? state.dlightCount : 0; ext[F0 + 3] = state.reset ? 1 : 0;
    state.prev = uniforms.slice(0, 16);
    state.actorCount = null; state.dlightCount = 0; state.reset = false;
    state.frame = (state.frame + 1) % 65536;
    device.queue.writeBuffer(uniformBuf, 0, ext);
    postU.set([state.bloom, BLOOM_LEVELS, 0, 0, canvas.width, canvas.height, 0, 0]);
    device.queue.writeBuffer(postBuf, 0, postU);

    const enc = device.createCommandEncoder();
    pass(enc, T.g.map((t) => t.createView()), pipeline, bindGroup);
    if (state.quality >= 2) {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: T.gi.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: -1 } }] });
      p.setPipeline(pGI); p.setBindGroup(0, bindGroup); p.setBindGroup(1, T.giBG); p.draw(3); p.end();
    }
    const k = T.cur;
    pass(enc, [T.hist[1 - k][0].createView(), T.hist[1 - k][1].createView()], pTemporal, T.temporal[k]);
    pass(enc, T.hdr.createView(), pComposite, T.composite[k]);
    for (let i = 0; i < BLOOM_LEVELS; i++) pass(enc, T.down[i].createView(), i === 0 ? pDownK : pDown, T.downBG[i]);
    for (let i = T.up.length - 1; i >= 0; i--) pass(enc, T.up[i].createView(), pUp, T.upBG[i]);
    pass(enc, context.getCurrentTexture().createView(), pFinal, T.finalBG);
    T.cur = 1 - k;

    const doPick = pick && !pickBusy;
    if (doPick) {
      const pp = enc.beginRenderPass({
        colorAttachments: [{ view: pickTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: -1, g: 0, b: 0, a: 0 } }],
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
    // fraction of the canvas resolution that is raymarched (the rest is a sharp upscale)
    setRenderScale: (s) => { state.scale = Math.max(0.2, Math.min(1, s)); },
    setBloom: (b) => { state.bloom = b; },
    get quality() { return state.quality; },
    onDone: () => device.queue.onSubmittedWorkDone(),
  };
}
