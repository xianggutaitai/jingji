/* ══════════════ 静记 · 手机离线 PWA Service Worker ══════════════
 * 职责：
 * 1. 离线缓存完整 App Shell（HTML / CSS / JS / 图标），飞行模式下秒开静记。
 * 2. 直接从共享 IndexedDB (`jingji-cloud-v1`) 响应 `/api/media/<asset>` 二进制图片请求，
 *    无需生成易失效的 blob: URL，正文插图与缩略图在离线状态下原生工作。
 */
'use strict';

const SHELL_CACHE = 'wunian-shell-0a7850ba33';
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
    req.onsuccess = () => resolve(req.result);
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
      .then(keys => Promise.all(keys.filter(k => k !== SHELL_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function serveMediaFromIDB(pathname, req) {
  const m = pathname.match(/\/api\/media\/([^/?#]+)$/);
  if (!m) return null;
  let aname = '';
  try { aname = decodeURIComponent(m[1]).toLowerCase(); } catch { aname = m[1].toLowerCase(); }
  const rec = await idbGet('assets', aname).catch(() => null);
  if (rec && rec.blob) {
    const mime = rec.mime || 'image/png';
    const total = rec.blob.size || 0;
    const rangeHdr = req && req.headers ? req.headers.get('Range') : null;
    if (rangeHdr && total > 0) {
      const rm = rangeHdr.match(/bytes=(\d*)-(\d*)/i);
      if (rm) {
        const start = rm[1] ? parseInt(rm[1], 10) : 0;
        const end = rm[2] ? Math.min(parseInt(rm[2], 10), total - 1) : (total - 1);
        if (start >= 0 && start <= end && start < total) {
          const sliced = rec.blob.slice(start, end + 1, mime);
          return new Response(sliced, {
            status: 206,
            headers: {
              'Content-Type': mime,
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Content-Length': String(end - start + 1),
              'Cache-Control': 'public, max-age=31536000, immutable'
            }
          });
        }
      }
    }
    return new Response(rec.blob, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
        'Cache-Control': 'public, max-age=31536000, immutable'
      }
    });
  }
  return new Response('', { status: 404, headers: { 'X-JingJi-Miss': '1' } });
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

  // 页面导航优先走网络以获取最新图标与版本，离线则回退本地缓存
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    if (req.mode === 'navigate') {
      try {
        const fresh = await fetch(new Request(req.url, { cache: 'no-cache' }));
        if (fresh && fresh.ok) {
          cache.put('./index.html', fresh.clone()).catch(() => {});
          return fresh;
        }
      } catch { }
      return (await cache.match('./index.html')) || (await cache.match('./')) || new Response('离线状态下未找到该页面', { status: 503 });
    }

    const cached = await cache.match(req);
    const netPromise = fetch(req).then(resp => {
      if (resp && resp.ok && resp.type === 'basic') {
        cache.put(req, resp.clone()).catch(() => {});
      }
      return resp;
    }).catch(() => null);

    if (cached) return cached;
    const net = await netPromise;
    if (net) return net;
    return new Response('离线状态下未找到该资源', { status: 503 });
  })());
});
