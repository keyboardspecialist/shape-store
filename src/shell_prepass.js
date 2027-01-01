// Hardware-rasterized solid axis-aligned box depth & primId pre-pass (`shellTex`).
//
// Rasterizes every strictly opaque, axis-aligned, non-carved solid box into an
// `rg32float` buffer storing `(tShell, f32(primId))` with hardware `depth32float`
// Z-buffering and backface culling. `fsGeom` reads `shellTex` via `textureLoad`
// to clamp raymarch `tmax` to `tShell` and terminate immediately with `shellId`
// when a ray reaches the box surface without hitting anything closer.
import { PRIM, OP, MATERIALS } from './grammar.js';

export const SHELL_INSTANCE_FLOATS = 8; // 32 bytes: [cx, cy, cz, f32(primId), hx, hy, hz, 0]
const SUB_PAD = -0.002; // strict interior penetration test so doorways resting on y=0 never exclude floor slabs!
const CLEAR_T = 1200.0;
const CLEAR_ID = -2.0;

// Unit cube [-1, +1]^3 as 12 CCW triangles (36 vertices) with outward normals in
// right-handed world space matching camBasis (det([right, up, fwd]) = -1 -> front
// faces project CCW in WebGPU NDC/screen space).
const CUBE_VERTS = new Float32Array([
  // +X face (normal +1, 0, 0)
   1, -1, -1,   1,  1, -1,   1,  1,  1,
   1, -1, -1,   1,  1,  1,   1, -1,  1,
  // -X face (normal -1, 0, 0)
  -1, -1,  1,  -1,  1,  1,  -1,  1, -1,
  -1, -1,  1,  -1,  1, -1,  -1, -1, -1,
  // +Y face (normal 0, +1, 0)
  -1,  1, -1,  -1,  1,  1,   1,  1,  1,
  -1,  1, -1,   1,  1,  1,   1,  1, -1,
  // -Y face (normal 0, -1, 0)
  -1, -1,  1,  -1, -1, -1,   1, -1, -1,
  -1, -1,  1,   1, -1, -1,   1, -1,  1,
  // +Z face (normal 0, 0, +1)
  -1, -1,  1,   1, -1,  1,   1,  1,  1,
  -1, -1,  1,   1,  1,  1,  -1,  1,  1,
  // -Z face (normal 0, 0, -1)
   1, -1, -1,  -1, -1, -1,  -1,  1, -1,
   1, -1, -1,  -1,  1, -1,   1,  1, -1,
]);

const SHELL_WGSL = /* wgsl */ `
struct ShellU {
  camPos: vec4f,   // xyz = ro, w = time
  camFwd: vec4f,   // xyz = fwd, w = tan(fov/2)
  camRight: vec4f, // xyz = right, w = aspect
  camUp: vec4f,    // xyz = up, w = daytime
};

@group(0) @binding(0) var<uniform> u: ShellU;

struct VSIn {
  @location(0) corner: vec3f,
  @location(1) instA: vec4f, // xyz = center, w = f32(primId)
  @location(2) instB: vec4f, // xyz = halfExtents (inset by round), w = 0
};

struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) @interpolate(flat) primId: f32,
};

@vertex fn vsShell(vin: VSIn) -> VSOut {
  let wp = vin.instA.xyz + vin.corner * vin.instB.xyz;
  let v = wp - u.camPos.xyz;
  let z = dot(v, u.camFwd.xyz);
  let x = dot(v, u.camRight.xyz);
  let y = dot(v, u.camUp.xyz);
  let tf = max(u.camFwd.w, 1e-6);
  let asp = max(u.camRight.w, 1e-6);
  let zNear = 0.25;
  let zFar = 1200.0;
  let clipX = x / (tf * asp);
  let clipY = y / tf;
  let clipZ = (zFar * (z - zNear)) / (zFar - zNear);

  var out: VSOut;
  out.pos = vec4f(clipX, clipY, clipZ, z);
  out.worldPos = wp;
  out.primId = vin.instA.w;
  return out;
}

@fragment fn fsShell(vin: VSOut) -> @location(0) vec2f {
  let tShell = length(vin.worldPos - u.camPos.xyz);
  return vec2f(tShell, vin.primId);
}
`;

function writePrimAABB(p, out, offset, pad) {
  if (p.type === PRIM.seg) {
    const r = (p.r || 0) + (p.k || 0) + pad;
    out[offset]     = Math.min(p.a[0], p.b[0]) - r;
    out[offset + 1] = Math.min(p.a[1], p.b[1]) - r;
    out[offset + 2] = Math.min(p.a[2], p.b[2]) - r;
    out[offset + 3] = Math.max(p.a[0], p.b[0]) + r;
    out[offset + 4] = Math.max(p.a[1], p.b[1]) + r;
    out[offset + 5] = Math.max(p.a[2], p.b[2]) + r;
    return;
  }
  const yaw = p.yaw || 0;
  const c = Math.abs(Math.cos(yaw));
  const s = Math.abs(Math.sin(yaw));
  const k = p.k || 0;
  const ex = c * p.h[0] + s * p.h[2] + k + pad;
  const ey = p.h[1] + k + pad;
  const ez = s * p.h[0] + c * p.h[2] + k + pad;
  out[offset]     = p.c[0] - ex;
  out[offset + 1] = p.c[1] - ey;
  out[offset + 2] = p.c[2] - ez;
  out[offset + 3] = p.c[0] + ex;
  out[offset + 4] = p.c[1] + ey;
  out[offset + 5] = p.c[2] + ez;
}

/**
 * Extracts eligible solid axis-aligned box primitives into a compact instance buffer.
 * Each selected box is strictly inside or on its exact SDF surface (inset by `round`)
 * and does not overlap any `op === 1` subtractor AABB (padded by 0.05m).
 *
 * Layout: 8 floats (32 bytes) per box:
 *   [cx, cy, cz, primIndexAsFloat, hx - r, hy - r, hz - r, 0]
 */
export function extractSolidShellBoxes(prims) {
  if (!prims || !prims.length) {
    return { data: new Float32Array(0), count: 0 };
  }
  const n = prims.length;

  // 1. Collect all op === 1 (subtractor) padded AABBs first.
  let subCount = 0;
  for (let i = 0; i < n; i++) {
    if (prims[i] && prims[i].op === OP.subtract) subCount++;
  }
  let subBB = null;
  let subGMinX = 1e9, subGMinY = 1e9, subGMinZ = 1e9;
  let subGMaxX = -1e9, subGMaxY = -1e9, subGMaxZ = -1e9;
  if (subCount > 0) {
    subBB = new Float32Array(subCount * 6);
    let si = 0;
    for (let i = 0; i < n; i++) {
      const p = prims[i];
      if (!p || p.op !== OP.subtract) continue;
      const o = si * 6;
      writePrimAABB(p, subBB, o, SUB_PAD);
      if (subBB[o]     < subGMinX) subGMinX = subBB[o];
      if (subBB[o + 1] < subGMinY) subGMinY = subBB[o + 1];
      if (subBB[o + 2] < subGMinZ) subGMinZ = subBB[o + 2];
      if (subBB[o + 3] > subGMaxX) subGMaxX = subBB[o + 3];
      if (subBB[o + 4] > subGMaxY) subGMaxY = subBB[o + 4];
      if (subBB[o + 5] > subGMaxZ) subGMaxZ = subBB[o + 5];
      si++;
    }
  }

  // Build a fast 2D XZ spatial bucket grid over subtractors when subCount > 8 so
  // box-vs-subtractor testing runs in O(N) instead of O(N_boxes * N_sub).
  let subGridNx = 0, subGridNz = 0;
  let subInvX = 0, subInvZ = 0;
  let subCellOff = null, subCellIdx = null;
  if (subCount > 8) {
    const spanX = Math.max(subGMaxX - subGMinX, 1e-3);
    const spanZ = Math.max(subGMaxZ - subGMinZ, 1e-3);
    subGridNx = Math.min(64, Math.max(4, Math.ceil(spanX / 8)));
    subGridNz = Math.min(64, Math.max(4, Math.ceil(spanZ / 8)));
    subInvX = subGridNx / spanX;
    subInvZ = subGridNz / spanZ;
    const nCells = subGridNx * subGridNz;
    const counts = new Int32Array(nCells);
    for (let si = 0; si < subCount; si++) {
      const o = si * 6;
      const x0 = Math.max(0, Math.min(subGridNx - 1, Math.floor((subBB[o] - subGMinX) * subInvX)));
      const x1 = Math.max(0, Math.min(subGridNx - 1, Math.floor((subBB[o + 3] - subGMinX) * subInvX)));
      const z0 = Math.max(0, Math.min(subGridNz - 1, Math.floor((subBB[o + 2] - subGMinZ) * subInvZ)));
      const z1 = Math.max(0, Math.min(subGridNz - 1, Math.floor((subBB[o + 5] - subGMinZ) * subInvZ)));
      for (let gz = z0; gz <= z1; gz++) {
        const row = gz * subGridNx;
        for (let gx = x0; gx <= x1; gx++) counts[row + gx]++;
      }
    }
    subCellOff = new Int32Array(nCells + 1);
    for (let c = 0; c < nCells; c++) subCellOff[c + 1] = subCellOff[c] + counts[c];
    subCellIdx = new Int32Array(subCellOff[nCells]);
    const writePtr = subCellOff.slice(0, nCells);
    for (let si = 0; si < subCount; si++) {
      const o = si * 6;
      const x0 = Math.max(0, Math.min(subGridNx - 1, Math.floor((subBB[o] - subGMinX) * subInvX)));
      const x1 = Math.max(0, Math.min(subGridNx - 1, Math.floor((subBB[o + 3] - subGMinX) * subInvX)));
      const z0 = Math.max(0, Math.min(subGridNz - 1, Math.floor((subBB[o + 2] - subGMinZ) * subInvZ)));
      const z1 = Math.max(0, Math.min(subGridNz - 1, Math.floor((subBB[o + 5] - subGMinZ) * subInvZ)));
      for (let gz = z0; gz <= z1; gz++) {
        const row = gz * subGridNx;
        for (let gx = x0; gx <= x1; gx++) {
          subCellIdx[writePtr[row + gx]++] = o;
        }
      }
    }
  }

  // 2. Filter eligible opaque axis-aligned boxes and pack into flat Float32Array.
  const out = new Float32Array(n * SHELL_INSTANCE_FLOATS);
  let count = 0;
  const subLen = subCount * 6;

  for (let i = 0; i < n; i++) {
    const p = prims[i];
    if (!p) continue;
    if (p.type !== PRIM.box) continue;
    if (p.op !== OP.union) continue;
    if (Math.abs(p.yaw || 0) >= 1e-4) continue;
    if (p.mat === MATERIALS.holo) continue;
    const rawRound = p.round || 0;
    if (rawRound > 0.02) continue;
    const r = Math.max(0, rawRound);

    const h = p.h;
    const c = p.c;
    if (!h || !c) continue;
    if (h[0] <= r + 0.01 || h[1] <= r + 0.01 || h[2] <= r + 0.01) continue;

    const minX = c[0] - h[0], maxX = c[0] + h[0];
    const minY = c[1] - h[1], maxY = c[1] + h[1];
    const minZ = c[2] - h[2], maxZ = c[2] + h[2];

    if (
      subCount > 0 &&
      maxX >= subGMinX && minX <= subGMaxX &&
      maxY >= subGMinY && minY <= subGMaxY &&
      maxZ >= subGMinZ && minZ <= subGMaxZ
    ) {
      let carved = false;
      if (subCellOff) {
        const x0 = Math.max(0, Math.min(subGridNx - 1, Math.floor((minX - subGMinX) * subInvX)));
        const x1 = Math.max(0, Math.min(subGridNx - 1, Math.floor((maxX - subGMinX) * subInvX)));
        const z0 = Math.max(0, Math.min(subGridNz - 1, Math.floor((minZ - subGMinZ) * subInvZ)));
        const z1 = Math.max(0, Math.min(subGridNz - 1, Math.floor((maxZ - subGMinZ) * subInvZ)));
        outer: for (let gz = z0; gz <= z1; gz++) {
          const row = gz * subGridNx;
          for (let gx = x0; gx <= x1; gx++) {
            const cell = row + gx;
            const end = subCellOff[cell + 1];
            for (let k = subCellOff[cell]; k < end; k++) {
              const j = subCellIdx[k];
              if (
                maxX >= subBB[j]     && minX <= subBB[j + 3] &&
                maxY >= subBB[j + 1] && minY <= subBB[j + 4] &&
                maxZ >= subBB[j + 2] && minZ <= subBB[j + 5]
              ) {
                carved = true;
                break outer;
              }
            }
          }
        }
      } else {
        for (let j = 0; j < subLen; j += 6) {
          if (
            maxX >= subBB[j]     && minX <= subBB[j + 3] &&
            maxY >= subBB[j + 1] && minY <= subBB[j + 4] &&
            maxZ >= subBB[j + 2] && minZ <= subBB[j + 5]
          ) {
            carved = true;
            break;
          }
        }
      }
      if (carved) continue;
    }

    const o = count * SHELL_INSTANCE_FLOATS;
    out[o]     = c[0];
    out[o + 1] = c[1];
    out[o + 2] = c[2];
    out[o + 3] = i; // exact in IEEE-754 f32 for all i < 2^24
    out[o + 4] = h[0] - r;
    out[o + 5] = h[1] - r;
    out[o + 6] = h[2] - r;
    out[o + 7] = 0;
    count++;
  }

  return {
    data: count === n ? out : out.subarray(0, count * SHELL_INSTANCE_FLOATS).slice(),
    count,
  };
}

/**
 * Creates the hardware-rasterized solid box depth & primId pre-pass.
 */
export function createShellPass(device) {
  const module = device.createShaderModule({ code: SHELL_WGSL, label: 'shell-prepass' });
  if (typeof module.getCompilationInfo === 'function') {
    module.getCompilationInfo().then((info) => {
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) {
        console.error('WGSL compile errors (shell-prepass):\n' + errs.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
      }
    });
  }

  const bgl = device.createBindGroupLayout({
    label: 'shell-bgl',
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
    ],
  });

  let pipeline = null;
  const ready = device.createRenderPipelineAsync({
    label: 'shell-prepass',
    layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
    vertex: {
      module,
      entryPoint: 'vsShell',
      buffers: [
        {
          arrayStride: 12,
          stepMode: 'vertex',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
          ],
        },
        {
          arrayStride: SHELL_INSTANCE_FLOATS * 4,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 1, offset: 0, format: 'float32x4' },
            { shaderLocation: 2, offset: 16, format: 'float32x4' },
          ],
        },
      ],
    },
    fragment: {
      module,
      entryPoint: 'fsShell',
      targets: [{ format: 'rg32float' }],
    },
    primitive: {
      topology: 'triangle-list',
      frontFace: 'ccw',
      cullMode: 'back',
    },
    depthStencil: {
      format: 'depth32float',
      depthWriteEnabled: true,
      depthCompare: 'less',
    },
  }).then((p) => {
    pipeline = p;
    return p;
  }).catch((err) => {
    console.error('Shell prepass pipeline creation failed:', err);
    return null;
  });

  // Static unit cube vertex buffer (36 vertices x 3 floats = 432 bytes).
  const cubeVertBuf = device.createBuffer({
    label: 'shell-cube-verts',
    size: CUBE_VERTS.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(cubeVertBuf, 0, CUBE_VERTS);

  // 1x1 fallback rg32float texture cleared to (1200.0, -2.0) before ensureSize() is called.
  const dummyTex = device.createTexture({
    label: 'shell-dummy',
    size: [1, 1],
    format: 'rg32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: dummyTex },
    new Float32Array([CLEAR_T, CLEAR_ID]),
    { bytesPerRow: 8 },
    [1, 1],
  );
  const dummyView = dummyTex.createView();

  const clearColor = { r: CLEAR_T, g: CLEAR_ID, b: 0.0, a: 0.0 };

  let instBuf = null;
  let instCapBytes = 0;
  let boxCount = 0;
  let enabled = true;

  let shellTex = null;
  let shellView = null;
  let shellDepth = null;
  let depthView = null;
  let curW = 0;
  let curH = 0;
  let dirty = false;

  let cachedUniformBuf = null;
  let uniformBG = null;

  function clearShellTarget(encoder) {
    if (!shellView) return;
    const p = encoder.beginRenderPass({
      label: 'shell-clear',
      colorAttachments: [
        {
          view: shellView,
          loadOp: 'clear',
          clearValue: clearColor,
          storeOp: 'store',
        },
      ],
    });
    p.end();
    dirty = false;
  }

  function ensureSize(w, h) {
    const W = Math.max(1, w | 0);
    const H = Math.max(1, h | 0);
    if (shellTex && curW === W && curH === H) return false;

    if (shellTex) shellTex.destroy();
    if (shellDepth) shellDepth.destroy();

    shellTex = device.createTexture({
      label: 'shell-tex',
      size: [W, H],
      format: 'rg32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    shellView = shellTex.createView();

    shellDepth = device.createTexture({
      label: 'shell-depth',
      size: [W, H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    depthView = shellDepth.createView();

    curW = W;
    curH = H;

    // Mark dirty so render() clears the newly allocated texture inside the main frame
    // command encoder (via loadOp:'clear' when drawing or clearShellTarget when skipped)
    // without issuing a redundant mid-frame queue.submit().
    dirty = true;
    return true;
  }

  function setBoxes(prims) {
    const extracted = Array.isArray(prims)
      ? extractSolidShellBoxes(prims)
      : (prims && prims.data ? prims : { data: new Float32Array(0), count: 0 });
    boxCount = extracted.count | 0;
    if (boxCount > 0) {
      const byteLen = extracted.data.byteLength;
      if (!instBuf || byteLen > instCapBytes) {
        if (instBuf) instBuf.destroy();
        instCapBytes = Math.max(4096, Math.ceil(byteLen / 4096) * 4096);
        instBuf = device.createBuffer({
          label: 'shell-instances',
          size: instCapBytes,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }
      device.queue.writeBuffer(instBuf, 0, extracted.data);
    }
    return boxCount;
  }

  function render(encoder, uniformBuf, splitCount = 0) {
    if (!shellView) return;

    // Single-screen only; split-screen (>= 2 panes) falls back cleanly to pure raymarching.
    const shouldDraw = !!pipeline && enabled && boxCount > 0 && instBuf && !(splitCount >= 1.5);
    if (!shouldDraw) {
      if (dirty) clearShellTarget(encoder);
      return;
    }

    if (uniformBuf !== cachedUniformBuf) {
      cachedUniformBuf = uniformBuf;
      uniformBG = device.createBindGroup({
        label: 'shell-ubg',
        layout: bgl,
        entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
      });
    }

    const pass = encoder.beginRenderPass({
      label: 'shell-prepass',
      colorAttachments: [
        {
          view: shellView,
          loadOp: 'clear',
          clearValue: clearColor,
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'clear',
        depthClearValue: 1.0,
        depthStoreOp: 'discard',
      },
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, uniformBG);
    pass.setVertexBuffer(0, cubeVertBuf);
    pass.setVertexBuffer(1, instBuf);
    pass.draw(36, boxCount);
    pass.end();
    dirty = true;
  }

  function getView() {
    return shellView || dummyView;
  }

  function setEnabled(on) {
    enabled = !!on;
  }

  function getCount() {
    return boxCount;
  }

  function destroy() {
    if (shellTex) { shellTex.destroy(); shellTex = null; shellView = null; }
    if (shellDepth) { shellDepth.destroy(); shellDepth = null; depthView = null; }
    if (instBuf) { instBuf.destroy(); instBuf = null; instCapBytes = 0; }
    cubeVertBuf.destroy();
    dummyTex.destroy();
    cachedUniformBuf = null;
    uniformBG = null;
    curW = 0;
    curH = 0;
    boxCount = 0;
    dirty = false;
  }

  return {
    setBoxes,
    ensureSize,
    render,
    getView,
    setEnabled,
    getCount,
    destroy,
    ready,
    isReady: () => !!pipeline,
  };
}
