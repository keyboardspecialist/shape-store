// Shared WebGPU 3D SDF Volume Texture Atlas (rgba16float, 64x64x(64*N)).
// Used by BOTH SHAPE//FORGE (sdf_viewport.js) and SHAPE//DESCENT (renderer.js).
// Each slot stores one baked mesh: RGB = linear surface albedo, A = 16-bit signed distance in [-1, 1]^3.
// Starts with a tiny 1x1x1 dummy texture (+1.0 empty distance) until first actual volume load,
// avoiding a 2 MB VRAM allocation & 1M-iteration zero-fill loop at City Builder boot!
import { decodeSDF3D, packVolumeToRGBA16F, f32ToF16 } from './mesh_baker.js';
import { fetchIndex, cachedFetchArrayBuffer } from '../asset_cache.js';

export const ATLAS_RES = 64;
export const ATLAS_MAX_SLOTS = 24; // 64 * 24 = 1536 <= 2048 WebGPU core maxTextureDimension3D

export function createVolumeAtlas(device) {
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    addressModeW: 'clamp-to-edge',
  });

  const slotMap = new Map();   // volId -> slotIndex (0..N-1)
  const packedData = [];       // Array of Uint16Array (64*64*64*4)
  const metaMap = new Map();   // volId -> { id, res, halfExtents }
  let capacity = 0;            // 0 = 1x1x1 dummy texture until first volume load
  let version = 1;

  function makeTexture(cap) {
    return device.createTexture({
      dimension: '3d',
      size: [ATLAS_RES, ATLAS_RES, ATLAS_RES * cap],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  // Tiny 1x1x1 dummy texture initialized to (+1.0) empty signed distance
  let texture = device.createTexture({
    dimension: '3d',
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let view = texture.createView({ dimension: '3d' });
  device.queue.writeTexture(
    { texture, origin: [0, 0, 0] },
    new Uint16Array([0, 0, 0, f32ToF16(1.0)]),
    { bytesPerRow: 8, rowsPerImage: 1 },
    [1, 1, 1]
  );

  function uploadSlot(slotIdx, u16) {
    device.queue.writeTexture(
      { texture, origin: [0, 0, slotIdx * ATLAS_RES] },
      u16,
      { bytesPerRow: ATLAS_RES * 8, rowsPerImage: ATLAS_RES },
      [ATLAS_RES, ATLAS_RES, ATLAS_RES]
    );
  }

  function ensureCapacity(needed) {
    const cap = Math.min(ATLAS_MAX_SLOTS, Math.max(1, needed));
    if (cap <= capacity) return false;
    const nextCap = Math.min(ATLAS_MAX_SLOTS, Math.max(cap, capacity > 0 ? capacity * 2 : cap));
    const oldTex = texture;
    texture = makeTexture(nextCap);
    view = texture.createView({ dimension: '3d' });
    capacity = nextCap;
    for (let i = 0; i < packedData.length; i++) {
      if (packedData[i]) uploadSlot(i, packedData[i]);
    }
    oldTex.destroy();
    version++;
    return true;
  }

  function setVolume(volId, decodedVol) {
    const u16 = packVolumeToRGBA16F(decodedVol, ATLAS_RES);
    let slot = slotMap.get(volId);
    if (slot == null) {
      slot = packedData.length;
      if (slot >= ATLAS_MAX_SLOTS) throw new Error(`Volume atlas full (${ATLAS_MAX_SLOTS} max)`);
      slotMap.set(volId, slot);
      packedData.push(u16);
    } else {
      packedData[slot] = u16;
    }
    metaMap.set(volId, { id: volId, res: decodedVol.res, halfExtents: decodedVol.halfExtents });
    ensureCapacity(packedData.length);
    uploadSlot(slot, u16);
    return slot;
  }

  async function loadVolumeFile(volId, url, hint = '') {
    const ab = await cachedFetchArrayBuffer(url, { hint });
    if (!ab) return -1;
    const vol = decodeSDF3D(ab);
    return setVolume(volId, vol);
  }

  async function loadIndex(indexUrl = 'assets/sdf/index.json') {
    try {
      const data = await fetchIndex(indexUrl);
      if (!data) return [];
      const list = data.volumes || [];
      if (list.length > 0) ensureCapacity(Math.min(ATLAS_MAX_SLOTS, list.length));
      await Promise.all(list.map((v) => v.id && v.file ? loadVolumeFile(v.id, v.file, v.mtime || v.size || '').catch(() => {}) : null));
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
    get count() { return packedData.length; },
    slotMap,
    metaMap,
    getSlot: (id) => (slotMap.has(id) ? slotMap.get(id) : -1),
    setVolume,
    loadVolumeFile,
    loadIndex,
  };
}
