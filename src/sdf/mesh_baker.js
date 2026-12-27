// Pure-JS OBJ + GLB (glTF 2.0) Mesh Parser & WebGPU Compute 3D SDF Volume Baker.
// Computes exact closest-triangle distance, Van Oosterom-Strackee solid-angle winding number
// (handles non-watertight / AI-generated meshes cleanly!), and closest-point baked RGB color
// into a compact .sdf3d binary volume (default 64x64x64).

export const SDF3D_MAGIC = 0x33464453; // 'SDF3' little-endian
export const SDF3D_HEADER_BYTES = 32;

// ---- IEEE-754 Float32 -> Float16 helper (for rgba16float WebGPU texture upload) ----
const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
export function f32ToF16(val) {
  _f32[0] = val;
  const x = _u32[0];
  const sign = (x >> 16) & 0x8000;
  let exp = ((x >> 23) & 0xff) - 112;
  let mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x800000) >> (1 - exp);
    return sign | ((mant + 0x1000) >> 13);
  }
  if (exp === 143) return sign | 0x7c00 | (mant ? 1 : 0);
  if (exp > 30) return sign | 0x7c00;
  return sign | (exp << 10) | ((mant + 0x1000) >> 13);
}

// ---- .sdf3d Binary Pack / Unpack ----
// Header (32 bytes):
//   u32 magic ('SDF3'), u32 version (1), u32 res (e.g. 64), u32 flags
//   f32 halfX, f32 halfY, f32 halfZ, f32 maxDist (distance scale in normalized [-1,1] cube)
// Payload:
//   res^3 x int16 (signed distance quantized as round(clamp(sd/maxDist, -1, 1) * 32767))
//   res^3 x 3 uint8 (RGB albedo 0..255)
export function encodeSDF3D({ res, halfExtents, maxDist = 0.5, distF32, rgbU8 }) {
  const n = res * res * res;
  const buf = new ArrayBuffer(SDF3D_HEADER_BYTES + n * 2 + n * 3);
  const dv = new DataView(buf);
  dv.setUint32(0, SDF3D_MAGIC, true);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, res, true);
  dv.setUint32(12, 0, true);
  dv.setFloat32(16, halfExtents[0], true);
  dv.setFloat32(20, halfExtents[1], true);
  dv.setFloat32(24, halfExtents[2], true);
  dv.setFloat32(28, maxDist, true);

  const d16 = new Int16Array(buf, SDF3D_HEADER_BYTES, n);
  const inv = 32767 / Math.max(1e-4, maxDist);
  for (let i = 0; i < n; i++) {
    const q = Math.round(Math.max(-1, Math.min(1, distF32[i] / maxDist)) * 32767);
    d16[i] = q;
  }
  new Uint8Array(buf, SDF3D_HEADER_BYTES + n * 2, n * 3).set(rgbU8);
  return buf;
}

export function decodeSDF3D(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  if (dv.getUint32(0, true) !== SDF3D_MAGIC) throw new Error('Invalid .sdf3d file');
  const res = dv.getUint32(8, true);
  const halfExtents = [dv.getFloat32(16, true), dv.getFloat32(20, true), dv.getFloat32(24, true)];
  const maxDist = dv.getFloat32(28, true) || 0.5;
  const n = res * res * res;
  const d16 = new Int16Array(arrayBuffer, SDF3D_HEADER_BYTES, n);
  const rgbU8 = new Uint8Array(arrayBuffer, SDF3D_HEADER_BYTES + n * 2, n * 3);
  const distF32 = new Float32Array(n);
  const s = maxDist / 32767;
  for (let i = 0; i < n; i++) distF32[i] = d16[i] * s;
  return { res, halfExtents, maxDist, distF32, rgbU8 };
}

// Resample any decoded SDF3D volume to target resolution (trilinear!) and pack into Uint16Array (rgba16float)
export function packVolumeToRGBA16F(vol, targetRes = 64) {
  const srcR = vol.res;
  const out = new Uint16Array(targetRes * targetRes * targetRes * 4);
  const idxOf = (x, y, z) => (z * srcR + y) * srcR + x;
  let p = 0;
  const scale = (srcR - 1) / Math.max(1, targetRes - 1);
  for (let z = 0; z < targetRes; z++) {
    const fz = srcR === targetRes ? z : z * scale;
    const z0 = Math.max(0, Math.min(srcR - 1, Math.floor(fz)));
    const z1 = Math.min(srcR - 1, z0 + 1);
    const tz = fz - z0;
    for (let y = 0; y < targetRes; y++) {
      const fy = srcR === targetRes ? y : y * scale;
      const y0 = Math.max(0, Math.min(srcR - 1, Math.floor(fy)));
      const y1 = Math.min(srcR - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0; x < targetRes; x++) {
        if (srcR === targetRes) {
          const idx = idxOf(x, y, z);
          const c3 = idx * 3;
          out[p++] = f32ToF16(Math.pow(vol.rgbU8[c3] / 255, 2.2));
          out[p++] = f32ToF16(Math.pow(vol.rgbU8[c3 + 1] / 255, 2.2));
          out[p++] = f32ToF16(Math.pow(vol.rgbU8[c3 + 2] / 255, 2.2));
          out[p++] = f32ToF16(vol.distF32[idx]);
          continue;
        }
        const fx = x * scale;
        const x0 = Math.max(0, Math.min(srcR - 1, Math.floor(fx)));
        const x1 = Math.min(srcR - 1, x0 + 1);
        const tx = fx - x0;
        const i000 = idxOf(x0, y0, z0), i100 = idxOf(x1, y0, z0);
        const i010 = idxOf(x0, y1, z0), i110 = idxOf(x1, y1, z0);
        const i001 = idxOf(x0, y0, z1), i101 = idxOf(x1, y0, z1);
        const i011 = idxOf(x0, y1, z1), i111 = idxOf(x1, y1, z1);
        const d00 = vol.distF32[i000] * (1 - tx) + vol.distF32[i100] * tx;
        const d10 = vol.distF32[i010] * (1 - tx) + vol.distF32[i110] * tx;
        const d01 = vol.distF32[i001] * (1 - tx) + vol.distF32[i101] * tx;
        const d11 = vol.distF32[i011] * (1 - tx) + vol.distF32[i111] * tx;
        const sd = (d00 * (1 - ty) + d10 * ty) * (1 - tz) + (d01 * (1 - ty) + d11 * ty) * tz;
        const c3 = idxOf(Math.round(fx), Math.round(fy), Math.round(fz)) * 3;
        out[p++] = f32ToF16(Math.pow(vol.rgbU8[c3] / 255, 2.2));
        out[p++] = f32ToF16(Math.pow(vol.rgbU8[c3 + 1] / 255, 2.2));
        out[p++] = f32ToF16(Math.pow(vol.rgbU8[c3 + 2] / 255, 2.2));
        out[p++] = f32ToF16(sd);
      }
    }
  }
  return out;
}

// ---- OBJ Parser ----
export function parseOBJ(text) {
  const verts = [];
  const vcols = [];
  const tris = []; // flat [ax,ay,az, bx,by,bz, cx,cy,cz, r,g,b] -> 12 floats per tri
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li].trim();
    if (!ln || ln[0] === '#') continue;
    const parts = ln.split(/\s+/);
    const cmd = parts[0];
    if (cmd === 'v' && parts.length >= 4) {
      verts.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0]);
      if (parts.length >= 7) {
        let r = parseFloat(parts[4]), g = parseFloat(parts[5]), b = parseFloat(parts[6]);
        if (r > 1 || g > 1 || b > 1) { r /= 255; g /= 255; b /= 255; }
        vcols.push([r, g, b]);
      } else {
        vcols.push(null);
      }
    } else if (cmd === 'f' && parts.length >= 4) {
      const idx = [];
      for (let k = 1; k < parts.length; k++) {
        const vi = parseInt(parts[k].split('/')[0], 10);
        if (!Number.isFinite(vi)) continue;
        const resolved = vi < 0 ? verts.length + vi : vi - 1;
        if (resolved >= 0 && resolved < verts.length) idx.push(resolved);
      }
      for (let k = 1; k + 1 < idx.length; k++) {
        const i0 = idx[0], i1 = idx[k], i2 = idx[k + 1];
        const a = verts[i0], b = verts[i1], c = verts[i2];
        const c0 = vcols[i0] || [0.62, 0.66, 0.74];
        const c1 = vcols[i1] || c0;
        const c2 = vcols[i2] || c0;
        tris.push(
          a[0], a[1], a[2],
          b[0], b[1], b[2],
          c[0], c[1], c[2],
          (c0[0] + c1[0] + c2[0]) / 3,
          (c0[1] + c1[1] + c2[1]) / 3,
          (c0[2] + c1[2] + c2[2]) / 3
        );
      }
    }
  }
  if (!tris.length) throw new Error('No triangles found in OBJ file');
  return new Float32Array(tris);
}

// ---- GLB (glTF 2.0 Binary) Parser with node transforms + baseColor/texture sampling ----
function mat4Identity() {
  return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
}
function mat4Mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[0 * 4 + r] * b[c * 4 + 0] + a[1 * 4 + r] * b[c * 4 + 1]
                   + a[2 * 4 + r] * b[c * 4 + 2] + a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return o;
}
function mat4FromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}
function transformPt(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

export async function parseGLB(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('Invalid GLB header');
  const totalLen = dv.getUint32(8, true);
  let off = 12;
  let gltf = null;
  let bin = null;
  while (off + 8 <= totalLen) {
    const chunkLen = dv.getUint32(off, true);
    const chunkType = dv.getUint32(off + 4, true);
    off += 8;
    if (chunkType === 0x4E4F534A) {
      gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(arrayBuffer, off, chunkLen)));
    } else if (chunkType === 0x004E4942) {
      bin = new Uint8Array(arrayBuffer, off, chunkLen);
    }
    off += chunkLen;
  }
  if (!gltf || !bin) throw new Error('GLB missing JSON or BIN chunk');

  const compBytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const typeCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

  function readAccessor(idx) {
    const acc = gltf.accessors[idx];
    const bv = gltf.bufferViews[acc.bufferView];
    const stride = bv.byteStride || (compBytes[acc.componentType] * typeCount[acc.type]);
    const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const nc = typeCount[acc.type];
    const out = new Float32Array(acc.count * nc);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < acc.count; i++) {
      const p = base + i * stride;
      for (let c = 0; c < nc; c++) {
        const cp = p + c * compBytes[acc.componentType];
        let v = 0;
        if (acc.componentType === 5126) v = view.getFloat32(cp, true);
        else if (acc.componentType === 5123) v = view.getUint16(cp, true);
        else if (acc.componentType === 5125) v = view.getUint32(cp, true);
        else if (acc.componentType === 5121) v = view.getUint8(cp);
        else if (acc.componentType === 5122) v = view.getInt16(cp, true);
        if (acc.normalized) {
          if (acc.componentType === 5121) v /= 255;
          else if (acc.componentType === 5123) v /= 65535;
        }
        out[i * nc + c] = v;
      }
    }
    return { data: out, count: acc.count, nc };
  }

  // Decode embedded baseColor textures to pixel arrays for real painted color baking!
  const imgCache = new Map();
  async function getImagePixels(imgIdx) {
    if (imgCache.has(imgIdx)) return imgCache.get(imgIdx);
    const img = gltf.images?.[imgIdx];
    if (!img || img.bufferView == null) return null;
    try {
      const bv = gltf.bufferViews[img.bufferView];
      const slice = bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
      const blob = new Blob([slice], { type: img.mimeType || 'image/png' });
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = Math.min(512, bmp.width);
      c.height = Math.min(512, bmp.height);
      const ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      const idata = ctx.getImageData(0, 0, c.width, c.height);
      const res = { w: c.width, h: c.height, data: idata.data };
      imgCache.set(imgIdx, res);
      return res;
    } catch (_) {
      imgCache.set(imgIdx, null);
      return null;
    }
  }

  const matPixels = new Map();
  if (gltf.materials) {
    for (let mi = 0; mi < gltf.materials.length; mi++) {
      const m = gltf.materials[mi];
      const ti = m.pbrMetallicRoughness?.baseColorTexture?.index;
      if (ti != null) {
        const src = gltf.textures?.[ti]?.source;
        if (src != null) matPixels.set(mi, await getImagePixels(src));
      }
    }
  }

  const tris = [];
  function visitNode(ni, parentM) {
    const node = gltf.nodes[ni];
    if (!node) return;
    const localM = node.matrix ? node.matrix : mat4FromTRS(node.translation, node.rotation, node.scale);
    const worldM = mat4Mul(parentM, localM);
    if (node.mesh != null) {
      const mesh = gltf.meshes[node.mesh];
      for (const prim of (mesh.primitives || [])) {
        if (prim.mode != null && prim.mode !== 4) continue; // triangles only
        const posAcc = prim.attributes?.POSITION != null ? readAccessor(prim.attributes.POSITION) : null;
        if (!posAcc) continue;
        const uvAcc = prim.attributes?.TEXCOORD_0 != null ? readAccessor(prim.attributes.TEXCOORD_0) : null;
        const colAcc = prim.attributes?.COLOR_0 != null ? readAccessor(prim.attributes.COLOR_0) : null;
        const idxAcc = prim.indices != null ? readAccessor(prim.indices) : null;

        const mat = prim.material != null ? gltf.materials?.[prim.material] : null;
        const baseF = mat?.pbrMetallicRoughness?.baseColorFactor || [0.7, 0.74, 0.82, 1];
        const tex = prim.material != null ? matPixels.get(prim.material) : null;

        const nIdx = idxAcc ? idxAcc.count : posAcc.count;
        const getI = (k) => (idxAcc ? (idxAcc.data[k] | 0) : k);

        for (let k = 0; k + 2 < nIdx; k += 3) {
          const i0 = getI(k), i1 = getI(k + 1), i2 = getI(k + 2);
          const a = transformPt(worldM, [posAcc.data[i0 * 3], posAcc.data[i0 * 3 + 1], posAcc.data[i0 * 3 + 2]]);
          const b = transformPt(worldM, [posAcc.data[i1 * 3], posAcc.data[i1 * 3 + 1], posAcc.data[i1 * 3 + 2]]);
          const c = transformPt(worldM, [posAcc.data[i2 * 3], posAcc.data[i2 * 3 + 1], posAcc.data[i2 * 3 + 2]]);

          let r = baseF[0], g = baseF[1], bl = baseF[2];
          if (colAcc) {
            const nc = colAcc.nc;
            r *= (colAcc.data[i0 * nc] + colAcc.data[i1 * nc] + colAcc.data[i2 * nc]) / 3;
            g *= (colAcc.data[i0 * nc + 1] + colAcc.data[i1 * nc + 1] + colAcc.data[i2 * nc + 1]) / 3;
            bl *= (colAcc.data[i0 * nc + 2] + colAcc.data[i1 * nc + 2] + colAcc.data[i2 * nc + 2]) / 3;
          }
          if (tex && uvAcc) {
            const u = ((uvAcc.data[i0 * 2] + uvAcc.data[i1 * 2] + uvAcc.data[i2 * 2]) / 3 % 1 + 1) % 1;
            const v = ((uvAcc.data[i0 * 2 + 1] + uvAcc.data[i1 * 2 + 1] + uvAcc.data[i2 * 2 + 1]) / 3 % 1 + 1) % 1;
            const px = Math.min(tex.w - 1, Math.floor(u * tex.w));
            const py = Math.min(tex.h - 1, Math.floor(v * tex.h));
            const po = (py * tex.w + px) * 4;
            r *= tex.data[po] / 255;
            g *= tex.data[po + 1] / 255;
            bl *= tex.data[po + 2] / 255;
          }
          tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], r, g, bl);
        }
      }
    }
    for (const ch of (node.children || [])) visitNode(ch, worldM);
  }

  const scene = gltf.scenes?.[gltf.scene || 0];
  const roots = scene?.nodes || (gltf.nodes ? gltf.nodes.map((_, i) => i) : []);
  for (const r of roots) visitNode(r, mat4Identity());
  if (!tris.length) throw new Error('No triangle meshes found in GLB');
  return new Float32Array(tris);
}

// ---- Procedural Test Mesh (Sculpted Cyberpunk Oni Mask / Torus Knot) for instant testing ----
export function createDemoOniMaskMesh() {
  // Generates a watertight sculpted cyberpunk torus-knot / mask triangle mesh
  const segU = 44, segV = 16;
  const p = 2, q = 3;
  const ring = [];
  for (let i = 0; i < segU; i++) {
    const u = (i / segU) * Math.PI * 2;
    const r = 0.55 + 0.22 * Math.cos(q * u);
    const cx = r * Math.cos(p * u);
    const cy = 0.24 * Math.sin(q * u);
    const cz = r * Math.sin(p * u);
    // tangent approximation
    const u2 = u + 0.01;
    const r2 = 0.55 + 0.22 * Math.cos(q * u2);
    const tx = r2 * Math.cos(p * u2) - cx;
    const ty = 0.24 * Math.sin(q * u2) - cy;
    const tz = r2 * Math.sin(p * u2) - cz;
    const tl = Math.hypot(tx, ty, tz) || 1;
    const T = [tx / tl, ty / tl, tz / tl];
    const up = [0, 1, 0];
    let bx = T[1] * up[2] - T[2] * up[1], by = T[2] * up[0] - T[0] * up[2], bz = T[0] * up[1] - T[1] * up[0];
    const bl = Math.hypot(bx, by, bz) || 1;
    const B = [bx / bl, by / bl, bz / bl];
    const N = [B[1] * T[2] - B[2] * T[1], B[2] * T[0] - B[0] * T[2], B[0] * T[1] - B[1] * T[0]];
    const pts = [];
    for (let j = 0; j < segV; j++) {
      const v = (j / segV) * Math.PI * 2;
      const rad = 0.145 + 0.025 * Math.cos(v * 3);
      const cv = Math.cos(v) * rad, sv = Math.sin(v) * rad;
      pts.push([cx + N[0] * cv + B[0] * sv, cy + N[1] * cv + B[1] * sv, cz + N[2] * cv + B[2] * sv]);
    }
    ring.push(pts);
  }
  const tris = [];
  for (let i = 0; i < segU; i++) {
    const ni = (i + 1) % segU;
    const t = i / segU;
    const col = [0.15 + 0.75 * Math.sin(t * 6.283) ** 2, 0.22 + 0.65 * Math.cos(t * 6.283) ** 2, 0.88];
    for (let j = 0; j < segV; j++) {
      const nj = (j + 1) % segV;
      const a = ring[i][j], b = ring[ni][j], c = ring[ni][nj], d = ring[i][nj];
      tris.push(...a, ...b, ...c, ...col, ...a, ...c, ...d, ...col);
    }
  }
  return new Float32Array(tris);
}

// ---- Normalize & Optional Triangle Thinning ----
function prepareTriangles(rawTris, maxTris = 16000) {
  let nTris = Math.floor(rawTris.length / 12);
  let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
  for (let i = 0; i < nTris; i++) {
    const o = i * 12;
    for (let k = 0; k < 9; k += 3) {
      const x = rawTris[o + k], y = rawTris[o + k + 1], z = rawTris[o + k + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
  const hx = Math.max(1e-4, (maxX - minX) * 0.5);
  const hy = Math.max(1e-4, (maxY - minY) * 0.5);
  const hz = Math.max(1e-4, (maxZ - minZ) * 0.5);
  const maxH = Math.max(hx, hy, hz);
  // Fit mesh inside [-0.84, +0.84]^3 (16% padding margin for smooth SDF boundary)
  const normScale = 0.84 / maxH;
  // Target default game half-extents (fit nicely around ~0.35m radius by default, user can scale in Forge)
  const gameScale = 0.35 / maxH;
  const halfExtents = [maxH * gameScale / 0.84, maxH * gameScale / 0.84, maxH * gameScale / 0.84];

  // If huge raw sculpt, stride-sample triangles cleanly to stay super snappy on GPU
  const step = nTris > maxTris ? nTris / maxTris : 1;
  const outCount = Math.min(nTris, maxTris);
  // Pack 4 vec4f (16 floats) per triangle for WebGPU compute shader:
  //   t0: a.xyz, r | t1: b.xyz, g | t2: c.xyz, b
  const packed = new Float32Array(outCount * 12);
  for (let i = 0; i < outCount; i++) {
    const src = Math.min(nTris - 1, Math.floor(i * step)) * 12;
    const dst = i * 12;
    packed[dst + 0] = (rawTris[src + 0] - cx) * normScale;
    packed[dst + 1] = (rawTris[src + 1] - cy) * normScale;
    packed[dst + 2] = (rawTris[src + 2] - cz) * normScale;
    packed[dst + 3] = rawTris[src + 9];
    packed[dst + 4] = (rawTris[src + 3] - cx) * normScale;
    packed[dst + 5] = (rawTris[src + 4] - cy) * normScale;
    packed[dst + 6] = (rawTris[src + 5] - cz) * normScale;
    packed[dst + 7] = rawTris[src + 10];
    packed[dst + 8] = (rawTris[src + 6] - cx) * normScale;
    packed[dst + 9] = (rawTris[src + 7] - cy) * normScale;
    packed[dst + 10] = (rawTris[src + 8] - cz) * normScale;
    packed[dst + 11] = rawTris[src + 11];
  }
  return { packed, count: outCount, halfExtents, origTris: nTris };
}

// ---- WebGPU Compute Shader: Exact Triangle Distance + Generalized Winding Number ----
const BAKE_WGSL = /* wgsl */ `
struct Params {
  res: u32,
  triCount: u32,
  zStart: u32,
  zCount: u32,
};
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> tris: array<vec4f>; // 3 vec4f per tri: (a,r), (b,g), (c,b)
@group(0) @binding(2) var<storage, read_write> outVoxels: array<vec4f>; // (r, g, b, signedDist)

fn dot2(v: vec3f) -> f32 { return dot(v, v); }

// Exact squared unsigned distance from point p to triangle (a, b, c)
fn udTri2(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> f32 {
  let ba = b - a; let pa = p - a;
  let cb = c - b; let pb = p - b;
  let ac = a - c; let pc = p - c;
  let nor = cross(ba, ac);
  let inside = sign(dot(cross(ba, nor), pa)) + sign(dot(cross(cb, nor), pb)) + sign(dot(cross(ac, nor), pc)) < 2.0;
  if (inside) {
    let e0 = dot2(ba * clamp(dot(ba, pa) / max(dot2(ba), 1e-12), 0.0, 1.0) - pa);
    let e1 = dot2(cb * clamp(dot(cb, pb) / max(dot2(cb), 1e-12), 0.0, 1.0) - pb);
    let e2 = dot2(ac * clamp(dot(ac, pc) / max(dot2(ac), 1e-12), 0.0, 1.0) - pc);
    return min(min(e0, e1), e2);
  }
  let n2 = dot2(nor);
  if (n2 < 1e-12) { return dot2(pa); }
  let dn = dot(nor, pa);
  return (dn * dn) / n2;
}

// Van Oosterom-Strackee exact solid angle subtended by triangle (a,b,c) at point p
fn triSolidAngle(p: vec3f, a0: vec3f, b0: vec3f, c0: vec3f) -> f32 {
  let a = a0 - p; let b = b0 - p; let c = c0 - p;
  let la = length(a); let lb = length(b); let lc = length(c);
  if (la < 1e-6 || lb < 1e-6 || lc < 1e-6) { return 0.0; }
  let num = dot(a, cross(b, c));
  let den = la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb;
  return 2.0 * atan2(num, den);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.res || gid.y >= P.res || gid.z >= P.zCount) { return; }
  let gz = P.zStart + gid.z;
  if (gz >= P.res) { return; }

  let inv = 2.0 / f32(P.res);
  let p = vec3f(
    (f32(gid.x) + 0.5) * inv - 1.0,
    (f32(gid.y) + 0.5) * inv - 1.0,
    (f32(gz) + 0.5) * inv - 1.0
  );

  var minD2 = 1e9;
  var bestCol = vec3f(0.65, 0.7, 0.78);
  var solidSum = 0.0;

  for (var i = 0u; i < P.triCount; i++) {
    let o = i * 3u;
    let t0 = tris[o];
    let t1 = tris[o + 1u];
    let t2 = tris[o + 2u];
    let d2 = udTri2(p, t0.xyz, t1.xyz, t2.xyz);
    if (d2 < minD2) {
      minD2 = d2;
      bestCol = vec3f(t0.w, t1.w, t2.w);
    }
    solidSum += triSolidAngle(p, t0.xyz, t1.xyz, t2.xyz);
  }

  let winding = abs(solidSum) / 12.5663706; // 4*PI
  let sgn = select(1.0, -1.0, winding > 0.48);
  let sd = sgn * sqrt(max(minD2, 0.0));
  let idx = (gid.z * P.res + gid.y) * P.res + gid.x;
  outVoxels[idx] = vec4f(bestCol, sd);
}
`;

export async function bakeMeshToSDF3D(device, rawTris, { res = 64, onProgress = null } = {}) {
  const prep = prepareTriangles(rawTris, 16000);
  const mod = device.createShaderModule({ code: BAKE_WGSL, label: 'mesh2sdf-bake' });
  const info = await mod.getCompilationInfo();
  const errs = info.messages.filter((m) => m.type === 'error');
  if (errs.length) throw new Error('Bake WGSL error: ' + errs.map((e) => e.message).join('\n'));

  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: mod, entryPoint: 'main' },
  });

  const triBuf = device.createBuffer({
    size: Math.max(48, prep.packed.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(triBuf, 0, prep.packed);

  const sliceBatch = 4; // 4 Z-slices per GPU submit -> zero TDR timeout, smooth progress!
  const sliceFloats = res * res * sliceBatch * 4;
  const outBuf = device.createBuffer({
    size: sliceFloats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readBuf = device.createBuffer({
    size: sliceFloats * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const paramBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const bg = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: triBuf } },
      { binding: 2, resource: { buffer: outBuf } },
    ],
  });

  const totalVoxels = res * res * res;
  const distF32 = new Float32Array(totalVoxels);
  const rgbU8 = new Uint8Array(totalVoxels * 3);
  const paramData = new Uint32Array(4);

  for (let z0 = 0; z0 < res; z0 += sliceBatch) {
    const zCnt = Math.min(sliceBatch, res - z0);
    paramData[0] = res;
    paramData[1] = prep.count;
    paramData[2] = z0;
    paramData[3] = zCnt;
    device.queue.writeBuffer(paramBuf, 0, paramData);

    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(res / 4), Math.ceil(res / 4), Math.ceil(zCnt / 4));
    pass.end();
    const copyBytes = res * res * zCnt * 16;
    enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, copyBytes);
    device.queue.submit([enc.finish()]);

    await readBuf.mapAsync(GPUMapMode.READ, 0, copyBytes);
    const slice = new Float32Array(readBuf.getMappedRange(0, copyBytes));
    const nVox = res * res * zCnt;
    const baseVox = z0 * res * res;
    for (let i = 0; i < nVox; i++) {
      const dst = baseVox + i;
      const o = i * 4;
      rgbU8[dst * 3 + 0] = Math.max(0, Math.min(255, Math.round(slice[o + 0] * 255)));
      rgbU8[dst * 3 + 1] = Math.max(0, Math.min(255, Math.round(slice[o + 1] * 255)));
      rgbU8[dst * 3 + 2] = Math.max(0, Math.min(255, Math.round(slice[o + 2] * 255)));
      distF32[dst] = slice[o + 3];
    }
    readBuf.unmap();
    if (onProgress) onProgress((z0 + zCnt) / res);
  }

  triBuf.destroy();
  outBuf.destroy();
  readBuf.destroy();
  paramBuf.destroy();

  return {
    res,
    halfExtents: prep.halfExtents,
    maxDist: 1.0,
    distF32,
    rgbU8,
    triCount: prep.count,
    origTris: prep.origTris,
  };
}
