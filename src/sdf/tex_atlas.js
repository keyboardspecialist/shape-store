// Shared WebGPU Triplanar 2D Texture Array Atlas (rgba8unorm, 256x256 x N layers with full mip chain).
// Used by BOTH SHAPE//FORGE (sdf_viewport.js) and SHAPE//DESCENT (renderer.js).
// Loads seamless PNG/JPG/WebP textures from assets/textures/index.json or user uploads in Forge.
import { fetchIndex, cachedFetch } from '../asset_cache.js';

export const TEX_SIZE = 256;
export const TEX_MAX_LAYERS = 31; // layers 0..30 (packed as 1..31 in flags, 0 = none)
const MIP_LEVELS = Math.floor(Math.log2(TEX_SIZE)) + 1; // 9 levels: 256..1

export function createTextureAtlas(device) {
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
  });

  const slotMap = new Map(); // texId -> layerIdx (0..30)
  const layerPixels = [];    // Array of Uint8Array (TEX_SIZE * TEX_SIZE * 4)
  let capacity = 2;          // minimum 2 layers so WebGPU viewDimension '2d-array' is always valid!
  let version = 1;

  // Reusable scratch buffers for CPU 2x2 box-filter mipmap generation
  const mipBufA = new Uint8Array((TEX_SIZE >> 1) * (TEX_SIZE >> 1) * 4);
  const mipBufB = new Uint8Array((TEX_SIZE >> 2) * (TEX_SIZE >> 2) * 4);

  // Reusable single offscreen canvas for decoding image blobs
  let scratchCanvas = null;
  let scratchCtx = null;
  function getScratchCtx() {
    if (!scratchCtx) {
      scratchCanvas = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(TEX_SIZE, TEX_SIZE)
        : Object.assign(document.createElement('canvas'), { width: TEX_SIZE, height: TEX_SIZE });
      scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
    }
    return scratchCtx;
  }

  function makeTexture(cap) {
    return device.createTexture({
      dimension: '2d',
      size: [TEX_SIZE, TEX_SIZE, cap],
      mipLevelCount: MIP_LEVELS,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  let texture = makeTexture(capacity);
  let view = texture.createView({ dimension: '2d-array', arrayLayerCount: capacity, baseMipLevel: 0, mipLevelCount: MIP_LEVELS });

  function uploadLayer(layerIdx, rgba) {
    // Mip 0 (full resolution)
    device.queue.writeTexture(
      { texture, mipLevel: 0, origin: [0, 0, layerIdx] },
      rgba,
      { bytesPerRow: TEX_SIZE * 4, rowsPerImage: TEX_SIZE },
      [TEX_SIZE, TEX_SIZE, 1]
    );
    // Generate and upload full 2x2 box-filter mip chain (mips 1..MIP_LEVELS-1)
    let src = rgba;
    let srcW = TEX_SIZE;
    for (let mip = 1; mip < MIP_LEVELS; mip++) {
      const dstW = srcW >> 1;
      const dst = (mip & 1) === 1 ? mipBufA : mipBufB;
      const srcRow = srcW * 4;
      for (let y = 0; y < dstW; y++) {
        const sy0 = (y * 2) * srcRow;
        const sy1 = sy0 + srcRow;
        const dy = y * dstW * 4;
        for (let x = 0; x < dstW; x++) {
          const sx0 = x * 8;
          const sx1 = sx0 + 4;
          const d = dy + x * 4;
          const a0 = sy0 + sx0, a1 = sy0 + sx1, b0 = sy1 + sx0, b1 = sy1 + sx1;
          dst[d]     = (src[a0]     + src[a1]     + src[b0]     + src[b1]     + 2) >> 2;
          dst[d + 1] = (src[a0 + 1] + src[a1 + 1] + src[b0 + 1] + src[b1 + 1] + 2) >> 2;
          dst[d + 2] = (src[a0 + 2] + src[a1 + 2] + src[b0 + 2] + src[b1 + 2] + 2) >> 2;
          dst[d + 3] = (src[a0 + 3] + src[a1 + 3] + src[b0 + 3] + src[b1 + 3] + 2) >> 2;
        }
      }
      device.queue.writeTexture(
        { texture, mipLevel: mip, origin: [0, 0, layerIdx] },
        dst.subarray(0, dstW * dstW * 4),
        { bytesPerRow: dstW * 4, rowsPerImage: dstW },
        [dstW, dstW, 1]
      );
      src = dst;
      srcW = dstW;
    }
  }

  // Fill layer 0 with neutral white across all mips so unused lookups stay clean
  {
    const white = new Uint8Array(TEX_SIZE * TEX_SIZE * 4).fill(255);
    uploadLayer(0, white);
  }

  function ensureCapacity(needed) {
    const cap = Math.min(TEX_MAX_LAYERS, Math.max(2, needed));
    if (cap <= capacity) return false;
    const nextCap = Math.min(TEX_MAX_LAYERS, Math.max(cap, capacity * 2));
    const oldTex = texture;
    texture = makeTexture(nextCap);
    view = texture.createView({ dimension: '2d-array', arrayLayerCount: nextCap, baseMipLevel: 0, mipLevelCount: MIP_LEVELS });
    capacity = nextCap;
    for (let i = 0; i < layerPixels.length; i++) {
      if (layerPixels[i]) uploadLayer(i, layerPixels[i]);
    }
    oldTex.destroy();
    version++;
    return true;
  }

  async function imageToRGBA(blobOrBmp) {
    const ownBmp = !(blobOrBmp instanceof ImageBitmap);
    const bmp = ownBmp ? await createImageBitmap(blobOrBmp) : blobOrBmp;
    try {
      const ctx = getScratchCtx();
      ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
      ctx.drawImage(bmp, 0, 0, TEX_SIZE, TEX_SIZE);
      const data = ctx.getImageData(0, 0, TEX_SIZE, TEX_SIZE).data;
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } finally {
      if (ownBmp && typeof bmp.close === 'function') bmp.close();
    }
  }

  function setTexturePixels(texId, rgba) {
    let layer = slotMap.get(texId);
    if (layer == null) {
      layer = layerPixels.length;
      if (layer >= TEX_MAX_LAYERS) throw new Error(`Texture atlas full (${TEX_MAX_LAYERS} max)`);
      slotMap.set(texId, layer);
      layerPixels.push(rgba);
    } else {
      layerPixels[layer] = rgba;
    }
    ensureCapacity(layerPixels.length);
    uploadLayer(layer, rgba);
    return layer;
  }

  async function loadTextureFile(texId, url, hint = '') {
    const r = await cachedFetch(url, { hint });
    if (!r || !r.ok) return -1;
    const blob = await r.blob();
    const rgba = await imageToRGBA(blob);
    return setTexturePixels(texId, rgba);
  }

  async function loadIndex(indexUrl = 'assets/textures/index.json') {
    try {
      const data = await fetchIndex(indexUrl);
      if (!data) return [];
      const list = data.textures || [];
      if (list.length > 0) ensureCapacity(Math.min(TEX_MAX_LAYERS, list.length));
      await Promise.all(list.map((t) => (t.id && t.file ? loadTextureFile(t.id, t.file, t.mtime || t.size || '').catch(() => {}) : null)));
      return list;
    } catch (_) {
      return [];
    }
  }

  return {
    sampler,
    get texture() { return texture; },
    get view() { return view; },
    get version() { return version; },
    get count() { return layerPixels.length; },
    slotMap,
    getSlot: (id) => (slotMap.has(id) ? slotMap.get(id) : -1),
    imageToRGBA,
    setTexturePixels,
    loadTextureFile,
    loadIndex,
  };
}
