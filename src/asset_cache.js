// Persistent content-aware asset cache (Cache API + ETag/Last-Modified/mtime hints).
// Prevents re-downloading unchanged grammars, textures, 3D SDF volumes, rigs, rules,
// and SFX across page reloads and new builds on both GitHub Pages and local dev servers.

const CACHE_NAME = 'shape-assets-v1';
const META_KEY = 'shape.assetCache.meta.v1';

let cachePromise = null;
function openAssetCache() {
  if (typeof caches === 'undefined') return Promise.resolve(null);
  if (!cachePromise) {
    cachePromise = caches.open(CACHE_NAME).catch(() => null);
  }
  return cachePromise;
}

let metaMap = null;
let metaSaveTimer = null;
function loadMeta() {
  if (metaMap) return metaMap;
  try {
    metaMap = JSON.parse(localStorage.getItem(META_KEY) || '{}') || {};
  } catch (_) {
    metaMap = {};
  }
  return metaMap;
}
function saveMetaSoon() {
  if (metaSaveTimer) return;
  metaSaveTimer = setTimeout(() => {
    metaSaveTimer = null;
    try { localStorage.setItem(META_KEY, JSON.stringify(loadMeta())); } catch (_) { /* quota */ }
  }, 400);
}

function normUrl(url) {
  try { return new URL(url, location.href).href; } catch (_) { return url; }
}

const sessionRevalidated = new Set();
const inflightIndex = new Map();
const inflightAsset = new Map();

// Stale-while-revalidate fetch for small index/manifest JSONs:
// - If cached in Cache API (and !opts.force), returns immediately for instant warm boot
//   and revalidates in the background (`no-cache`) to refresh the cache for the next load.
// - On cache miss, opts.force, or when Cache API is unavailable, fetches via `no-cache`
//   and falls back to Cache API if offline.
export async function fetchIndex(url, opts = {}) {
  const key = normUrl(url);
  if (!opts.force && inflightIndex.has(key)) return inflightIndex.get(key);

  const p = (async () => {
    const cache = await openAssetCache();
    if (!opts.force && cache) {
      const hit = await cache.match(key);
      if (hit) {
        try {
          const data = await hit.json();
          if (data != null) {
            if (!sessionRevalidated.has(key)) {
              sessionRevalidated.add(key);
              fetch(url, { cache: 'no-cache' }).then((r) => {
                if (r.ok) cache.put(key, r).catch(() => {});
              }).catch(() => {});
            }
            return data;
          }
        } catch (_) { /* corrupted cache entry -> fall through to network */ }
      }
    }
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (r.ok) {
        if (cache) cache.put(key, r.clone()).catch(() => {});
        sessionRevalidated.add(key);
        return await r.json();
      }
    } catch (_) { /* fall through to cache */ }
    if (cache) {
      const hit = await cache.match(key);
      if (hit) {
        try { return await hit.json(); } catch (_) { /* ignore */ }
      }
    }
    return null;
  })();

  if (!opts.force) {
    inflightIndex.set(key, p);
    // Keep index deduplicated for the current boot burst (5s), then allow fresh checks later
    p.finally(() => setTimeout(() => { if (inflightIndex.get(key) === p) inflightIndex.delete(key); }, 5000));
  }
  return p;
}

// Background conditional revalidation for cached assets without an explicit version hint:
// Sends If-None-Match / If-Modified-Since once per session; only downloads body if changed on server.
function revalidateInBackground(url, key, cache) {
  if (sessionRevalidated.has(key)) return;
  sessionRevalidated.add(key);
  const meta = loadMeta()[key] || {};
  const headers = {};
  if (meta.etag) headers['If-None-Match'] = meta.etag;
  if (meta.lm) headers['If-Modified-Since'] = meta.lm;
  fetch(url, { cache: 'no-cache', headers }).then((r) => {
    if (r.status === 200) {
      const etag = r.headers.get('ETag') || '';
      const lm = r.headers.get('Last-Modified') || '';
      loadMeta()[key] = { etag, lm, hint: meta.hint || '' };
      saveMetaSoon();
      if (cache) cache.put(key, r).catch(() => {});
    }
  }).catch(() => {});
}

// Persistent cached fetch:
// - If `hint` (e.g. mtime/size from index.json) matches cached metadata -> instant 0-network cache hit!
// - If cached without hint -> instant cache hit + 1x/session conditional ETag check (304 if unchanged).
// - On cache miss or hint mismatch -> downloads once, stores in Cache API + saves ETag/hint.
export async function cachedFetch(url, opts = {}) {
  const key = normUrl(url);
  const hint = opts.hint != null ? String(opts.hint) : '';
  if (inflightAsset.has(key)) {
    const r = await inflightAsset.get(key);
    return r ? r.clone() : null;
  }

  const p = (async () => {
    const cache = await openAssetCache();
    const allMeta = loadMeta();
    const m = allMeta[key];

    if (cache && !opts.force) {
      const hit = await cache.match(key);
      if (hit) {
        if (hint && m && m.hint === hint) {
          return hit; // Exact version match from index -> 0 network requests!
        }
        if (!hint) {
          // Stale-while-revalidate: serve immediately from disk cache, conditionally verify ETag once per session
          revalidateInBackground(url, key, cache);
          return hit;
        }
      }
    }

    const headers = {};
    if (!opts.force && m) {
      if (m.etag) headers['If-None-Match'] = m.etag;
      if (m.lm) headers['If-Modified-Since'] = m.lm;
    }
    const r = await fetch(url, { cache: 'no-cache', headers });
    if (r.status === 304 && cache) {
      const hit = await cache.match(key);
      if (hit) {
        if (hint) {
          allMeta[key] = Object.assign({}, m, { hint });
          saveMetaSoon();
        }
        sessionRevalidated.add(key);
        return hit;
      }
    }
    if (r.ok) {
      const etag = r.headers.get('ETag') || '';
      const lm = r.headers.get('Last-Modified') || '';
      allMeta[key] = { etag, lm, hint };
      saveMetaSoon();
      sessionRevalidated.add(key);
      if (cache) cache.put(key, r.clone()).catch(() => {});
      return r;
    }
    return r;
  })();

  inflightAsset.set(key, p);
  try {
    const res = await p;
    return res ? res.clone() : null;
  } finally {
    inflightAsset.delete(key);
  }
}

export async function cachedFetchJson(url, opts) {
  const r = await cachedFetch(url, opts);
  return r && r.ok ? r.json() : null;
}

export async function cachedFetchText(url, opts) {
  const r = await cachedFetch(url, opts);
  return r && r.ok ? r.text() : null;
}

export async function cachedFetchArrayBuffer(url, opts) {
  const r = await cachedFetch(url, opts);
  return r && r.ok ? r.arrayBuffer() : null;
}

export async function clearAssetCache() {
  metaMap = {};
  sessionRevalidated.clear();
  try { localStorage.removeItem(META_KEY); } catch (_) { /* ignore */ }
  if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME).catch(() => {});
  cachePromise = null;
}
