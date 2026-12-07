/* ══════════════ 无念 · 手机离线 PWA 高可靠 Service Worker ══════════════
 * 职责：
 * 1. 离线缓存完整 App Shell（HTML / CSS / JS / 图标），飞行模式与弱网地铁秒开无念。
 * 2. HTML / CSS / JS 采用「3.2秒限时网络优先 + ignoreSearch 离线兜底」：
 *    在线打开一次即确保 HTML 与 JS/CSS 版本 100% 同步一致，离线或弱网立即无缝回退缓存。
 * 3. 直接从共享 IndexedDB (`jingji-cloud-v1`) 响应 `/api/media/<asset>` 图片与语音（含 HTTP 206 Range）。
 */
'use strict';

const SHELL_VER = 'e73170f7e7';
const SHELL_CACHE_PREFIX = 'wunian-shell-';
const LEGACY_CACHE_PREFIX = 'jingji-shell-';
const SHELL_CACHE = 'wunian-shell-e73170f7e7';
const DB_NAME = 'jingji-cloud-v1';
const DB_VERSION = 1;

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './web/style.css',
  './web/icon-180.png',
  './web/icon-512.png',
  './web/qr.js',
  './web/cloud.js',
  './web/editor.js',
  './web/share-card.js',
  './web/app.js',
  './web/mobile-ux.js'
];

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of ['kv', 'notes', 'folders', 'assets', 'history']) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try { db.close(); } catch { }
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function idbGet(storeName, key) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(cache => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(k => (k.startsWith(SHELL_CACHE_PREFIX) || k.startsWith(LEGACY_CACHE_PREFIX)) && k !== SHELL_CACHE)
          .map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(req, timeoutMs = 3200) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(req, { signal: ac.signal });
  } finally {
    clearTimeout(t);
  }
}

function parseHttpByteRange(rangeHdr, total) {
  if (!rangeHdr || total <= 0) return { state: 'ignore', start: 0, end: 0 };
  const s = String(rangeHdr).trim();
  if (!/^bytes=/i.test(s)) return { state: 'ignore', start: 0, end: 0 };
  const spec = s.slice(6).trim();
  if (spec.includes(',')) return { state: 'ignore', start: 0, end: 0 };
  const rm = spec.match(/^(\d*)-(\d*)$/);
  if (!rm) return { state: 'unsatisfiable', start: 0, end: 0 };
  const [, g1, g2] = rm;
  if (!g1 && !g2) return { state: 'unsatisfiable', start: 0, end: 0 };
  if (!g1) {
    const suffixLen = parseInt(g2, 10);
    if (!(suffixLen > 0)) return { state: 'unsatisfiable', start: 0, end: 0 };
    return { state: 'ok', start: Math.max(0, total - suffixLen), end: total - 1 };
  }
  const start = parseInt(g1, 10);
  if (start < 0 || start >= total) return { state: 'unsatisfiable', start: 0, end: 0 };
  if (g2) {
    const rawEnd = parseInt(g2, 10);
    if (rawEnd < start) return { state: 'unsatisfiable', start: 0, end: 0 };
    return { state: 'ok', start, end: Math.min(rawEnd, total - 1) };
  }
  return { state: 'ok', start, end: total - 1 };
}

async function serveMediaFromIDB(pathname, req) {
  const m = pathname.match(/\/api\/media\/([^/?#]+)$/);
  if (!m) return null;
  let aname = '';
  try { aname = decodeURIComponent(m[1]).toLowerCase(); } catch { aname = m[1].toLowerCase(); }
  if (!/^[a-f0-9]{16,64}\.[a-z0-9]{2,5}$/i.test(aname)) {
    return new Response('', { status: 400, headers: { 'X-Content-Type-Options': 'nosniff' } });
  }
  const rec = await idbGet('assets', aname).catch(() => null);
  if (rec && rec.blob) {
    const mime = rec.mime || 'image/png';
    const total = rec.blob.size || 0;
    const baseHeaders = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    };
    if (aname.endsWith('.svg') || /svg|xml|html/i.test(mime)) {
      baseHeaders['Content-Security-Policy'] = 'sandbox';
    }
    const rangeHdr = req && req.headers ? req.headers.get('Range') : null;
    if (rangeHdr && total > 0) {
      const parsedRange = parseHttpByteRange(rangeHdr, total);
      if (parsedRange.state === 'ok') {
        const { start, end } = parsedRange;
        const sliced = rec.blob.slice(start, end + 1, mime);
        return new Response(sliced, {
          status: 206,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(end - start + 1),
          }
        });
      }
      if (parsedRange.state === 'unsatisfiable') {
        return new Response('', {
          status: 416,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes */${total}`,
            'Content-Length': '0',
          }
        });
      }
    }
    return new Response(rec.blob, {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(total),
      }
    });
  }
  return new Response('', { status: 404, headers: { 'X-JingJi-Miss': '1', 'X-Content-Type-Options': 'nosniff' } });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/api/media/')) {
    event.respondWith(
      serveMediaFromIDB(url.pathname, req).then(res => res || fetch(req))
    );
    return;
  }

  if (url.pathname.includes('/api/')) return;

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const isOffline = (typeof self.navigator !== 'undefined' && self.navigator.onLine === false);

    // 1. 带精确版本指纹 ?v=<ver> 的静态脚本与样式：仅当版本与当前 SHELL_VER 严格匹配时才复用 SHELL_CACHE，绝不跨版本混用旧脚本
    const reqVer = url.searchParams.get('v') || '';
    if (reqVer && /\.(?:js|css)$/i.test(url.pathname)) {
      if (reqVer === SHELL_VER) {
        const hit = (await cache.match(req)) || (await cache.match(url.origin + url.pathname));
        if (hit) return hit;
      }
      if (!isOffline) {
        try {
          const fresh = await fetchWithTimeout(new Request(req.url, { cache: 'no-cache' }), 3000);
          if (fresh && fresh.ok) {
            if (reqVer === SHELL_VER) {
              cache.put(req, fresh.clone()).catch(() => {});
            }
            return fresh;
          }
        } catch { }
      }
      const fallback = (reqVer === SHELL_VER)
        ? ((await cache.match(req)) || (await cache.match(url.origin + url.pathname)))
        : (await cache.match(req));
      return fallback || new Response('离线状态下未找到匹配版本的脚本资源', { status: 503 });
    }

    // 2. 页面导航与无指纹 HTML/Manifest：离线回退始终使用与当前 SHELL_CACHE 配套的同版本 HTML，避免新 HTML 引用未缓存的新脚本
    const isDocOrMeta = req.mode === 'navigate' || /\.(?:html|json)$/i.test(url.pathname) || url.pathname.endsWith('/');
    if (isDocOrMeta) {
      if (!isOffline) {
        try {
          const fresh = await fetchWithTimeout(new Request(req.url, { cache: 'no-cache' }), 1800);
          if (fresh && fresh.ok) {
            const cleanUrl = url.origin + url.pathname;
            const cloneForInspect = fresh.clone();
            cloneForInspect.text().then(bodyTxt => {
              const vm = bodyTxt.match(/\.js\?v=([A-Za-z0-9_.-]+)/);
              if (!vm || vm[1] === SHELL_VER) {
                cache.put(req.mode === 'navigate' ? './index.html' : cleanUrl, fresh.clone()).catch(() => {});
              }
            }).catch(() => {});
            return fresh;
          }
        } catch { }
      }
      if (req.mode === 'navigate') {
        return (await cache.match('./index.html', { ignoreSearch: true }))
          || (await cache.match('./', { ignoreSearch: true }))
          || new Response('离线状态下未找到页面缓存', { status: 503 });
      }
      const fallback = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
      if (fallback) return fallback;
      return new Response('离线状态下未找到页面资源', { status: 503 });
    }

    // 2. 图标等静态媒体：缓存优先（兼容 ?v= 查询参数）
    const cached = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
    if (cached) return cached;
    try {
      const net = await fetch(req);
      if (net && net.ok && net.type === 'basic') {
        cache.put(url.origin + url.pathname, net.clone()).catch(() => {});
      }
      return net;
    } catch {
      return new Response('离线状态下未找到该图标', { status: 503 });
    }
  })());
});
