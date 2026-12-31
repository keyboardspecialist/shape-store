// Shared WebGPU Triplanar 2D Texture Array Atlas (rgba8unorm, 256x256 x N layers).
// Used by BOTH SHAPE//FORGE (sdf_viewport.js) and SHAPE//DESCENT (renderer.js).
// Loads seamless PNG/JPG/WebP textures from assets/textures/index.json or user uploads in Forge.
import { fetchIndex, cachedFetch } from '../asset_cache.js';

export const TEX_SIZE = 256;
export const TEX_MAX_LAYERS = 31; // layers 0..30 (packed as 1..31 in flags, 0 = none)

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

  function makeTexture(cap) {
    return device.createTexture({
      dimension: '2d',
      size: [TEX_SIZE, TEX_SIZE, cap],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  let texture = makeTexture(capacity);
  let view = texture.createView({ dimension: '2d-array', arrayLayerCount: capacity });

  // Fill layer 0 with neutral white so unused lookups stay clean
  {
    const white = new Uint8Array(TEX_SIZE * TEX_SIZE * 4).fill(255);
    device.queue.writeTexture(
      { texture, origin: [0, 0, 0] },
      white,
      { bytesPerRow: TEX_SIZE * 4, rowsPerImage: TEX_SIZE },
      [TEX_SIZE, TEX_SIZE, 1]
    );
  }

  function uploadLayer(layerIdx, rgba) {
    device.queue.writeTexture(
      { texture, origin: [0, 0, layerIdx] },
      rgba,
      { bytesPerRow: TEX_SIZE * 4, rowsPerImage: TEX_SIZE },
      [TEX_SIZE, TEX_SIZE, 1]
    );
  }

  function ensureCapacity(needed) {
    const cap = Math.min(TEX_MAX_LAYERS, Math.max(2, needed));
    if (cap <= capacity) return false;
    const nextCap = Math.min(TEX_MAX_LAYERS, Math.max(cap, capacity * 2));
    const oldTex = texture;
    texture = makeTexture(nextCap);
    view = texture.createView({ dimension: '2d-array', arrayLayerCount: nextCap });
    capacity = nextCap;
    for (let i = 0; i < layerPixels.length; i++) {
      if (layerPixels[i]) uploadLayer(i, layerPixels[i]);
    }
    oldTex.destroy();
    version++;
    return true;
  }

  async function imageToRGBA(blobOrBmp) {
    const bmp = blobOrBmp instanceof ImageBitmap ? blobOrBmp : await createImageBitmap(blobOrBmp);
    const c = document.createElement('canvas');
    c.width = TEX_SIZE;
    c.height = TEX_SIZE;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, TEX_SIZE, TEX_SIZE);
    const data = ctx.getImageData(0, 0, TEX_SIZE, TEX_SIZE).data;
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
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
