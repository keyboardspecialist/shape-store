// WebGPU setup: one fullscreen fragment pass that raymarches the scene, plus
// a 1-pixel "pick" pass that marches the same SDF under the cursor and reads
// back the hit distance + normal (so tools hit exactly what you see).
import { SHADER } from './shader.js';

export const UNIFORM_VEC4S = 16;
export const MAX_ACTORS = 96; // dynamic actors (enemies, projectiles, fx, loot): 4 vec4 each
export const ACTOR_FLOATS = 16;

export async function createRenderer(canvas) {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter found.');
  const device = await adapter.requestDevice();
  device.lost.then((info) => console.error('WebGPU device lost:', info.message));

  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const module = device.createShaderModule({ code: SHADER });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  if (errors.length) {
    throw new Error('WGSL compile errors:\n' + errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
  }

  // explicit layout shared by both pipelines (the pick shader doesn't touch every binding)
  const F = GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
      .concat([1, 2, 3, 4, 5, 6, 7, 8].map((b) => ({ binding: b, visibility: F, buffer: { type: 'read-only-storage' } }))),
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

  device.pushErrorScope('validation');
  const pipeline = device.createRenderPipeline({
    layout,
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const pickPipeline = device.createRenderPipeline({
    layout,
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fsPick', targets: [{ format: 'rgba32float' }] },
    primitive: { topology: 'triangle-list' },
  });
  const perr = await device.popErrorScope();
  if (perr) throw new Error('Pipeline error: ' + perr.message);

  const uniformBuf = device.createBuffer({ size: UNIFORM_VEC4S * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pickTex = device.createTexture({ size: [1, 1], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const pickBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  let pickBusy = false;
  let buffers = [];
  let bindGroup = null;
  const actorBuf = device.createBuffer({ size: MAX_ACTORS * ACTOR_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

  function storage(data) {
    const size = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
    const buf = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  function setScene(g) {
    for (const b of buffers) b.destroy();
    buffers = [g.primF, g.cells, g.primIdx, g.lightF, g.lightIdx, g.cellMaxY, g.matF].map(storage);
    bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: uniformBuf } }]
        .concat(buffers.map((b, i) => ({ binding: i + 1, resource: { buffer: b } })))
        .concat([{ binding: 8, resource: { buffer: actorBuf } }]),
    });
  }
  // per-frame dynamic actors (count goes in uniforms pick.z)
  function setActors(f32, count) {
    if (count > 0) device.queue.writeBuffer(actorBuf, 0, f32.buffer, f32.byteOffset, Math.min(count, MAX_ACTORS) * ACTOR_FLOATS * 4);
  }

  // pick: {meta, onResult(floats[4], meta)} — skipped while a readback is in flight
  function render(uniforms, pick) {
    if (!bindGroup) return;
    device.queue.writeBuffer(uniformBuf, 0, uniforms);
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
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

  return { device, setScene, setActors, render, onDone: () => device.queue.onSubmittedWorkDone() };
}
