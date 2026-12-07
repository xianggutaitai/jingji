/* ══════════════ 静记 3.0 · 高可靠冷热分包云同步与手机独立离线引擎 (cloud.js) ══════════════
 * 升级要点：
 * 1. 原生支持 v3 双层冷热分包协议（`notes.pack.gz` Gzip 基线包 + `state.json.hotNotes` 轻量热区）：
 *    7,000+ 条笔记仅需 1 次 850KB Gzip 下载 + 单事务批量写入 IndexedDB（毫秒级落盘，绝不卡死手机）。
 * 2. 媒体资产（图片与 `.m4a` 语音）采用 IntersectionObserver 视口按需懒加载并持久缓存至 IndexedDB，
 *    避免首次绑定时一次性下载上百兆历史老图阻塞同步。
 * 3. 防误删熔断保护 + CSRF 安全请求头 + 扫码 `#pair=JJP1...` 即焚式无痕绑定。
 */
'use strict';

const IS_CLOUD_STANDALONE = !!window.JINGJI_CLOUD_ONLY ||
  document.querySelector('meta[name="jingji-cloud-only"]')?.content === '1';

window.JingJiCloud = (() => {
  const DB_NAME = 'jingji-cloud-v1';
  const DB_VERSION = 1;
  const AUTH_LS_KEY = 'jingji.cloud.auth.v1';
  const OWNER_SCOPE_LS_KEY = 'jingji.cloud.owner_scope.v1';
  const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
  const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
  const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
  const HOT_INLINE_LIMIT = 12288;
  const MAX_BLOB_URL_CACHE = 120;
  const SAFE_MEDIA_MIMES = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/svg+xml': '.svg',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/mpeg': '.mp3',
    'audio/wav': '.wav',
    'audio/ogg': '.ogg',
    'audio/webm': '.webm',
  };

  const DEFAULT_FOLDERS = [
    { id: 'inbox', name: '收件箱', icon: '📥', order: 10, mt: 1000, deleted: false },
  ];

  const rawFetch = window.fetch.bind(window);
  let dbInst = null;
  let useMem = false;
  const memDB = {
    kv: new Map(), notes: new Map(), folders: new Map(), assets: new Map(), history: new Map()
  };
  const assetLoadingPromises = new Map();
  const assetBlobUrls = new Map();

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function normMs(v) {
    const n = Number(v || 0);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
  }

  function fmtTime(secOrMs) {
    const ms = normMs(secOrMs);
    if (!ms) return '尚未同步';
    const d = new Date(ms);
    const p = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  /* ══════════════════════ IndexedDB 高吞吐批量存储层（含 localStorage 备用持久化、自动恢复迁移与内存态显式告警） ══════════════════════ */
  const LS_FALLBACK_PREFIX = 'jingji.idb_fallback.v1.';
  const PERSISTED_MEM_STORES = ['kv', 'notes', 'folders', 'history'];
  let lsFallbackHydrated = false;
  let lsMigrationDone = false;

  function hydrateMemFromLocalStorageOnce() {
    if (lsFallbackHydrated) return;
    lsFallbackHydrated = true;
    try {
      if (typeof localStorage === 'undefined') return;
      for (const s of PERSISTED_MEM_STORES) {
        const raw = localStorage.getItem(LS_FALLBACK_PREFIX + s);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            memDB[s]?.set(k, v);
          }
        }
      }
    } catch { }
  }

  function flushMemStoreToLocalStorage(store) {
    if (!PERSISTED_MEM_STORES.includes(store)) return false;
    try {
      if (typeof localStorage === 'undefined') return false;
      const obj = Object.fromEntries(memDB[store]?.entries() || []);
      localStorage.setItem(LS_FALLBACK_PREFIX + store, JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  async function migrateLocalStorageFallbackToIDB(db) {
    if (!db || lsMigrationDone) return;
    lsMigrationDone = true;
    let hasAnyFallback = false;
    const pendingByStore = {};
    try {
      if (typeof localStorage === 'undefined') return;
      for (const s of PERSISTED_MEM_STORES) {
        const raw = localStorage.getItem(LS_FALLBACK_PREFIX + s);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          pendingByStore[s] = parsed;
          hasAnyFallback = true;
        } else {
          localStorage.removeItem(LS_FALLBACK_PREFIX + s);
        }
      }
    } catch {
      return;
    }
    if (!hasAnyFallback) return;

    let migratedNotesOrFolders = false;
    for (const [s, mapObj] of Object.entries(pendingByStore)) {
      try {
        await new Promise((res, rej) => {
          const tx = db.transaction(s, 'readwrite');
          const os = tx.objectStore(s);
          for (const [k, v] of Object.entries(mapObj)) {
            const gReq = os.get(k);
            gReq.onsuccess = () => {
              const ex = gReq.result;
              if (s === 'notes' || s === 'folders') {
                if (!ex || normMs(v?.mt) >= normMs(ex?.mt)) {
                  os.put(v, k);
                  migratedNotesOrFolders = true;
                }
              } else if (s === 'history' && Array.isArray(v)) {
                const prevArr = Array.isArray(ex) ? ex : [];
                const seenVids = new Set();
                const mergedArr = [];
                for (const item of [...v, ...prevArr]) {
                  const vid = item?.versionId || `${item?.mt || 0}`;
                  if (!seenVids.has(vid)) {
                    seenVids.add(vid);
                    mergedArr.push(item);
                  }
                }
                os.put(mergedArr.slice(0, 25), k);
              } else if (ex === undefined || k === 'auth' || k === 'ownerScope') {
                os.put(v, k);
              }
            };
          }
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
        try { localStorage.removeItem(LS_FALLBACK_PREFIX + s); } catch { }
        memDB[s]?.clear();
      } catch { }
    }

    if (migratedNotesOrFolders) {
      runtime.localDirty = true;
    }
  }

  function openDB() {
    if (useMem) {
      hydrateMemFromLocalStorageOnce();
      return Promise.resolve(null);
    }
    if (dbInst) return dbInst;
    if (typeof indexedDB === 'undefined') {
      useMem = true;
      hydrateMemFromLocalStorageOnce();
      return Promise.resolve(null);
    }
    dbInst = new Promise(resolve => {
      let settled = false;
      const fallbackToMem = () => {
        if (!settled) {
          settled = true;
          useMem = true;
          dbInst = null;
          hydrateMemFromLocalStorageOnce();
          resolve(null);
        }
      };
      const timer = setTimeout(fallbackToMem, 2500);
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const s of ['kv', 'notes', 'folders', 'assets', 'history']) {
            if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
          }
        };
        req.onsuccess = async () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            const db = req.result;
            db.onversionchange = () => {
              try { db.close(); } catch { }
              dbInst = null;
            };
            await migrateLocalStorageFallbackToIDB(db);
            resolve(db);
          }
        };
        req.onerror = req.onblocked = () => { clearTimeout(timer); fallbackToMem(); };
      } catch {
        clearTimeout(timer);
        fallbackToMem();
      }
    });
    return dbInst;
  }

  async function idbGet(store, key) {
    const db = await openDB();
    if (!db) return memDB[store]?.get(key);
    return new Promise((res, rej) => {
      const req = db.transaction(store, 'readonly').objectStore(store).get(key);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }

  async function idbSet(store, key, val) {
    const db = await openDB();
    if (!db) {
      const okLs = flushMemStoreWithPatch(store, [[key, val]], []);
      return { persisted: okLs, backend: okLs ? 'localStorage' : 'memory' };
    }
    await new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    return { persisted: true, backend: 'idb' };
  }

  function flushMemStoreWithPatch(store, entries = [], deleteKeys = []) {
    for (const [k, v] of entries) memDB[store]?.set(k, v);
    for (const k of deleteKeys) memDB[store]?.delete(k);
    return flushMemStoreToLocalStorage(store);
  }

  async function idbBulkPut(store, entries, deleteKeys = []) {
    const db = await openDB();
    if (!db) {
      const okLs = flushMemStoreWithPatch(store, entries, deleteKeys);
      return { persisted: okLs, backend: okLs ? 'localStorage' : 'memory' };
    }
    if (!entries.length && !deleteKeys.length) return { persisted: true, backend: 'idb' };
    await new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      const os = tx.objectStore(store);
      for (const [k, v] of entries) os.put(v, k);
      for (const k of deleteKeys) os.delete(k);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    return { persisted: true, backend: 'idb' };
  }

  async function idbDel(store, key) {
    const db = await openDB();
    if (!db) {
      flushMemStoreWithPatch(store, [], [key]);
      return;
    }
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }

  async function idbClearStore(store) {
    memDB[store]?.clear();
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(LS_FALLBACK_PREFIX + store);
    } catch { }
    const db = await openDB();
    if (!db) return;
    await new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }

  async function idbGetAll(store) {
    const db = await openDB();
    if (!db) return [...(memDB[store]?.values() || [])];
    return new Promise((res, rej) => {
      const req = db.transaction(store, 'readonly').objectStore(store).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  }

  async function idbGetAllKeys(store) {
    const db = await openDB();
    if (!db) return [...(memDB[store]?.keys() || [])];
    return new Promise((res, rej) => {
      const req = db.transaction(store, 'readonly').objectStore(store).getAllKeys();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  }

  /* ══════════════════════ 哈希、Gzip 解压与元数据提取 ══════════════════════ */
  async function sha256Hex24Bytes(buffer) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  }

  async function sha256Hex24Str(str) {
    return sha256Hex24Bytes(new TextEncoder().encode(str));
  }

  async function gunzipPackWithHash(arrayBuffer) {
    try {
      const stream = new Blob([arrayBuffer]).stream().pipeThrough(new DecompressionStream('gzip'));
      const rawBuf = await new Response(stream).arrayBuffer();
      const rawHash = await sha256Hex24Bytes(rawBuf);
      const txt = new TextDecoder('utf-8').decode(rawBuf);
      return { data: JSON.parse(txt), rawHash };
    } catch (e) {
      throw new Error('云端压缩笔记包校验失败，已保护本地数据，请稍后重试');
    }
  }

  function canonicalJsonStr(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return '[' + val.map(canonicalJsonStr).join(',') + ']';
    const keys = Object.keys(val).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJsonStr(val[k])).join(',') + '}';
  }

  function extractInlineTags(mdText) {
    const clean = String(mdText || '')
      .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
      .replace(/`[^`\n]+`/g, ' ')
      .replace(/\]\([^)\n]+\)/g, ']()');
    const re = /(?:^|(?<=[\s，。；：！？、（）()\[\]>*]))#([^\s#，。；：！？、（）()\[\]<>`"'.,;!?]{1,48})/g;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = re.exec(clean)) !== null) {
      const raw = m[1].replace(/^\/+|\/+$/g, '');
      if (!raw) continue;
      if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(raw) && !/^\d+$/.test(raw)) continue;
      if (!seen.has(raw)) { seen.add(raw); out.push(raw); }
    }
    return out;
  }

  function extractWikilinks(mdText) {
    const clean = String(mdText || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
    const re = /\[\[([^\[\]\n]{1,80})\]\]/g;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = re.exec(clean)) !== null) {
      const t = m[1].split('|')[0].trim();
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }

  function extractAssets(mdText) {
    const re = /(?:\.\/|\/)?api\/media\/([a-f0-9]{16,64}\.[a-z0-9]{2,5})/gi;
    const set = new Set();
    let m;
    while ((m = re.exec(String(mdText || ''))) !== null) set.add(m[1].toLowerCase());
    return [...set].sort();
  }

  function makeExcerpt(content, limit = 140) {
    return String(content || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '[图片] ')
      .replace(/\[🎙[^\]]*\]\([^)]+\)/g, '[语音] ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/[#*>`~_\-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit);
  }

  async function computeNoteHash(note) {
    const tags = [...new Set((note.tags || []).map(t => String(t).trim()).filter(Boolean))].sort();
    return sha256Hex24Str(JSON.stringify({
      content: String(note.content || ''),
      folder: String(note.folder || 'inbox'),
      kind: note.kind === 'doc' ? 'doc' : 'memo',
      pinned: !!note.pinned,
      tags,
      title: String(note.title || ''),
      trashed: !!note.trashed,
    }));
  }

  /* ══════════════════════ 手机端运行时与 Google Drive 通信 ══════════════════════ */
  const runtime = {
    auth: null,
    syncing: false,
    phase: '',
    lastSyncAt: 0,
    lastError: '',
    syncedNotes: 0,
    syncedAssets: 0,
    cachedPackHash: '',
    packHashesMap: {},
    baseHashes: {},
    tombstones: {},
    remoteAssetsIndex: {},
    syncTimer: null,
    rerunRequested: false,
    bootstrapped: false,
    activeScopeKey: '',
    pendingSwitchAuth: null,
  };

  function computeAuthScopeKey(a) {
    if (!a || !a.cid || !a.fid) return '';
    const ident = String(a.em || '').trim().toLowerCase() || String(a.rt || '').trim().slice(0, 16);
    return `${String(a.cid).trim()}|${String(a.fid).trim()}|${ident}`;
  }

  async function loadOwnerScope() {
    let s = '';
    try {
      if (typeof localStorage !== 'undefined') s = localStorage.getItem(OWNER_SCOPE_LS_KEY) || '';
    } catch { }
    if (!s) {
      const kvVal = await idbGet('kv', 'ownerScope').catch(() => '');
      if (typeof kvVal === 'string') s = kvVal;
    }
    return s;
  }

  async function saveOwnerScope(scopeKey) {
    if (!scopeKey) return;
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(OWNER_SCOPE_LS_KEY, scopeKey);
    } catch { }
    await idbSet('kv', 'ownerScope', scopeKey).catch(() => {});
  }

  function resetRuntimeSyncState(scopeKey = '') {
    runtime.activeScopeKey = scopeKey;
    runtime.cachedPackHash = '';
    runtime.packHashesMap = {};
    runtime.baseHashes = {};
    runtime.tombstones = {};
    runtime.remoteAssetsIndex = {};
    runtime.lastSyncAt = 0;
    runtime.syncedNotes = 0;
    runtime.syncedAssets = 0;
    runtime.lastStateFileId = '';
    runtime.lastStateVerSig = '';
    runtime.localDirty = false;
  }

  async function wipeLocalLibraryForNewAccount(newScopeKey) {
    for (const u of assetBlobUrls.values()) {
      try { URL.revokeObjectURL(u); } catch { }
    }
    assetBlobUrls.clear();
    await idbClearStore('notes');
    await idbClearStore('folders');
    await idbClearStore('assets');
    await idbClearStore('history');
    for (const f of DEFAULT_FOLDERS) await idbSet('folders', f.id, f);
    resetRuntimeSyncState(newScopeKey);
    runtime.bootstrapped = true;
    await saveOwnerScope(newScopeKey);
    await persistStandaloneMeta();
  }

  async function countUnpushedLocalAssets() {
    const keys = await idbGetAllKeys('assets').catch(() => []);
    let cnt = 0;
    for (const k of keys) {
      const rec = await idbGet('assets', k).catch(() => null);
      if (rec && rec.blob && !rec.uploaded) cnt++;
    }
    return cnt;
  }

  async function inspectAccountSwitchConflict(newAuth) {
    const newScope = computeAuthScopeKey(newAuth);
    const prevOwner = await loadOwnerScope();
    if (!newScope || (prevOwner && prevOwner === newScope)) {
      return { conflict: false, newScope, prevOwner, localNoteCount: 0, unpushedAssetCount: 0 };
    }
    const localReal = (await idbGetAll('notes')).filter(n => n && !n.isSeed);
    const unpushedAssetCount = await countUnpushedLocalAssets();
    const hasPendingLocalData = (localReal.length > 0 || unpushedAssetCount > 0);
    return {
      conflict: hasPendingLocalData,
      newScope,
      prevOwner: prevOwner || '__unclaimed_legacy__',
      localNoteCount: localReal.length,
      unpushedAssetCount,
    };
  }

  function parsePairCode(input) {
    const rawStr = String(input || '').trim();
    if (!rawStr) throw new Error('请粘贴电脑端生成的配对码');
    const m = rawStr.match(/J[JD]P1\.[A-Za-z0-9_-]+/);
    const clean = m ? m[0] : rawStr.replace(/\s+/g, '');
    const body = clean.replace(/^J[JD]P1\./, '');
    const b64 = body.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    let decoded = '';
    try {
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      decoded = new TextDecoder('utf-8').decode(bytes);
    } catch {
      throw new Error('配对码格式无效，请在电脑端无念「☁ 已同步」中重新复制或扫码');
    }
    const j = JSON.parse(decoded);
    if (!j.cid || !j.cs || !j.rt || !j.fid) throw new Error('配对码缺少必要授权字段');
    return j;
  }

  async function loadAuth() {
    if (runtime.auth) return runtime.auth;
    let a = null;
    try { a = JSON.parse(localStorage.getItem(AUTH_LS_KEY) || 'null'); } catch { }
    if (!a) a = await idbGet('kv', 'auth').catch(() => null);
    if (a && a.cid && a.cs && a.rt && a.fid) runtime.auth = a;
    return runtime.auth;
  }

  async function saveAuth(a) {
    const scopeKey = computeAuthScopeKey(a);
    const prevOwner = await loadOwnerScope();
    const localReal = (await idbGetAll('notes')).filter(n => n && !n.isSeed);
    const unpushedAssets = await countUnpushedLocalAssets();
    const hasLocalData = (localReal.length > 0 || unpushedAssets > 0);

    runtime.auth = a;
    try { localStorage.setItem(AUTH_LS_KEY, JSON.stringify(a)); } catch { }
    await idbSet('kv', 'auth', a).catch(() => {});

    if (a.allowCrossAccountMerge === scopeKey || !hasLocalData) {
      await saveOwnerScope(scopeKey);
    } else if (!prevOwner) {
      await saveOwnerScope('__unclaimed_legacy__');
    }
    if (runtime.activeScopeKey !== scopeKey) {
      runtime.bootstrapped = false;
      await ensureStandaloneMetaLoaded(scopeKey);
    }
    try { navigator.storage?.persist?.(); } catch { }
  }

  async function clearAuth() {
    clearTimeout(runtime.syncTimer);
    runtime.auth = null;
    try { localStorage.removeItem(AUTH_LS_KEY); } catch { }
    await idbDel('kv', 'auth').catch(() => {});
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await rawFetch(url, { ...options, signal: ac.signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('连接 Google 云盘超时，请检查网络连接');
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  async function getAccessToken(force = false) {
    const auth = await loadAuth();
    if (!auth) throw new Error('尚未绑定 Google 云盘');
    const now = Date.now();
    if (!force && auth.accessToken && auth.expiresAt && auth.expiresAt - now > 90000) return auth.accessToken;
    const body = new URLSearchParams({
      client_id: auth.cid, client_secret: auth.cs, refresh_token: auth.rt, grant_type: 'refresh_token',
    });
    const resp = await fetchWithTimeout(OAUTH_TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    }, 15000);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) throw new Error(data.error_description || data.error || ('刷新令牌失败 HTTP ' + resp.status));
    auth.accessToken = data.access_token;
    auth.expiresAt = Date.now() + Number(data.expires_in || 3500) * 1000;
    if (data.refresh_token) auth.rt = data.refresh_token;
    await saveAuth(auth);
    return auth.accessToken;
  }

  async function driveFetch(url, options = {}, retry = true, timeoutMs = 25000) {
    const tok = await getAccessToken(false);
    const headers = { ...(options.headers || {}), Authorization: 'Bearer ' + tok };
    const resp = await fetchWithTimeout(url, { ...options, headers }, timeoutMs);
    if (resp.status === 401 && retry) {
      const fresh = await getAccessToken(true);
      return fetchWithTimeout(url, { ...options, headers: { ...(options.headers || {}), Authorization: 'Bearer ' + fresh } }, timeoutMs);
    }
    return resp;
  }

  async function driveListFolderWithSiblings(folderId) {
    const safeFid = String(folderId || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeFid) throw new Error('无效的云盘目录 ID');
    const map = new Map();
    const stateFiles = [];
    let pageToken = '';
    while (true) {
      const params = new URLSearchParams({
        q: `'${safeFid}' in parents and trashed=false`,
        spaces: 'drive',
        fields: 'nextPageToken,files(id,name,size,md5Checksum,modifiedTime)',
        pageSize: '1000',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const r = await driveFetch(`${DRIVE_API_BASE}/files?${params}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error?.message || ('读取云盘目录失败 HTTP ' + r.status));
      for (const f of (d.files || [])) {
        if (f.name === 'state.json') stateFiles.push(f);
        const prev = map.get(f.name);
        if (!prev || (f.modifiedTime || '') >= (prev.modifiedTime || '')) map.set(f.name, f);
      }
      if (!d.nextPageToken) break;
      pageToken = d.nextPageToken;
    }
    stateFiles.sort((a, b) => {
      const ma = a.modifiedTime || '', mb = b.modifiedTime || '';
      if (ma !== mb) return ma < mb ? -1 : 1;
      return String(a.id || '') < String(b.id || '') ? -1 : (String(a.id || '') > String(b.id || '') ? 1 : 0);
    });
    return { filesMap: map, stateFiles };
  }

  async function driveListFolder(folderId) {
    const { filesMap } = await driveListFolderWithSiblings(folderId);
    return filesMap;
  }

  async function driveGetFileMeta(fileId) {
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,md5Checksum,modifiedTime,trashed`, {}, true, 12000);
    if (r.status === 404) return null;
    if (!r.ok) return null;
    return r.json().catch(() => null);
  }

  async function driveDownloadJson(fileId) {
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`);
    if (!r.ok) throw new Error('下载云盘数据失败 HTTP ' + r.status);
    return r.json();
  }

  async function driveDownloadArrayBuffer(fileId) {
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {}, true, 90000);
    if (!r.ok) throw new Error('下载云盘分包失败 HTTP ' + r.status);
    return r.arrayBuffer();
  }

  async function driveDownloadBlob(fileId) {
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {}, true, 60000);
    if (!r.ok) throw new Error('下载媒体文件失败 HTTP ' + r.status);
    return r.blob();
  }

  async function driveUploadMultipart(folderId, name, payloadBlobOrStr, mimeType, existingId) {
    const boundary = '=======jj_pwa_' + Math.random().toString(36).slice(2);
    const meta = existingId ? { name } : { name, parents: [folderId] };
    const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
    const tail = `\r\n--${boundary}--\r\n`;
    const bodyBlob = new Blob([head, payloadBlobOrStr, tail]);
    const url = existingId
      ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=id,name,size,md5Checksum,modifiedTime`
      : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,size,md5Checksum,modifiedTime`;
    const r = await driveFetch(url, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body: bodyBlob,
    }, true, 60000);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error?.message || ('上传云盘失败 HTTP ' + r.status));
    return d;
  }

  async function driveDeleteFile(fileId) {
    if (!fileId) return;
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' }, true, 20000);
    if (!r.ok && r.status !== 404) {
      throw new Error('清理云盘旧文件失败 HTTP ' + r.status);
    }
  }

  async function ensureStandaloneMetaLoaded(explicitScope = '') {
    const curAuth = runtime.auth || await loadAuth();
    const scopeKey = explicitScope || computeAuthScopeKey(curAuth);
    if (runtime.bootstrapped && runtime.activeScopeKey === scopeKey) return;
    resetRuntimeSyncState(scopeKey);
    const scopedKey = scopeKey ? `syncMeta:${scopeKey}` : 'syncMeta';
    let meta = await idbGet('kv', scopedKey).catch(() => null);
    if (!meta && scopeKey) {
      const ownerScope = await loadOwnerScope();
      if (!ownerScope || ownerScope === scopeKey) {
        meta = await idbGet('kv', 'syncMeta').catch(() => null);
      }
    }
    if (meta) {
      runtime.cachedPackHash = meta.cachedPackHash || '';
      runtime.packHashesMap = meta.packHashesMap || {};
      runtime.baseHashes = meta.baseHashes || {};
      runtime.tombstones = meta.tombstones || {};
      runtime.remoteAssetsIndex = meta.remoteAssetsIndex || {};
      runtime.lastSyncAt = meta.lastSyncAt || 0;
      runtime.syncedNotes = meta.syncedNotes || 0;
      runtime.syncedAssets = meta.syncedAssets || 0;
      runtime.lastStateFileId = meta.lastStateFileId || '';
      runtime.lastStateVerSig = meta.lastStateVerSig || '';
      runtime.localDirty = !!meta.localDirty;
    }
    const existingFolders = await idbGetAll('folders').catch(() => []);
    if (!existingFolders.length) {
      for (const f of DEFAULT_FOLDERS) await idbSet('folders', f.id, f);
    }
    runtime.bootstrapped = true;
  }

  async function persistStandaloneMeta() {
    const scopeKey = runtime.activeScopeKey || computeAuthScopeKey(runtime.auth);
    const payload = {
      cachedPackHash: runtime.cachedPackHash,
      packHashesMap: runtime.packHashesMap,
      baseHashes: runtime.baseHashes,
      tombstones: runtime.tombstones,
      remoteAssetsIndex: runtime.remoteAssetsIndex,
      lastSyncAt: runtime.lastSyncAt,
      syncedNotes: runtime.syncedNotes,
      syncedAssets: runtime.syncedAssets,
      lastStateFileId: runtime.lastStateFileId || '',
      lastStateVerSig: runtime.lastStateVerSig || '',
      localDirty: !!runtime.localDirty,
    };
    await idbSet('kv', scopeKey ? `syncMeta:${scopeKey}` : 'syncMeta', payload);
  }

  function normalizeNoteRecord(nid, raw) {
    const content = String('content' in raw && raw.content !== undefined ? raw.content : (raw.inlineContent || ''));
    return {
      id: nid,
      kind: raw.kind === 'doc' ? 'doc' : 'memo',
      title: String(raw.title || ''),
      content,
      folder: String(raw.folder || 'inbox'),
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      pinned: !!raw.pinned,
      pinnedAt: normMs(raw.pinnedAt),
      trashed: !!raw.trashed,
      trashedAt: normMs(raw.trashedAt),
      ct: normMs(raw.ct) || normMs(raw.mt) || Date.now(),
      mt: normMs(raw.mt) || Date.now(),
      hash: raw.hash || '',
      excerpt: makeExcerpt(content),
      assets: extractAssets(content),
      charCount: content.length,
    };
  }

  async function recordNoteHistoryLocal(nid, prevNote) {
    if (!prevNote || !(prevNote.content || '').trim()) return;
    const hist = (await idbGet('history', nid)) || [];
    if (!hist.length || hist[0].content !== prevNote.content) {
      const now = Date.now();
      hist.unshift({
        versionId: `${prevNote.mt || now}-${Math.random().toString(16).slice(2, 8)}`,
        mt: prevNote.mt || now,
        title: prevNote.title || '',
        excerpt: makeExcerpt(prevNote.content || '', 100),
        charCount: (prevNote.content || '').length,
        content: prevNote.content || '',
      });
      await idbSet('history', nid, hist.slice(0, 25));
    }
  }

  async function fetchRemoteHotNote(nid, rEntry, filesMap) {
    if (('content' in rEntry && rEntry.content !== undefined && rEntry.content !== null) ||
        ('inlineContent' in rEntry && rEntry.inlineContent !== undefined && rEntry.inlineContent !== null)) {
      return normalizeNoteRecord(nid, rEntry);
    }
    const fid = rEntry.fileId || filesMap.get(`note.${nid}.json`)?.id || '';
    if (!fid) {
      throw new Error(`云端长笔记独立正文文件缺失 (${nid})，已中止合并以保护现有数据`);
    }
    const doc = await driveDownloadJson(fid);
    if (!doc || typeof doc !== 'object' || typeof doc.content !== 'string') {
      throw new Error(`云端长笔记正文格式异常 (${nid})`);
    }
    return normalizeNoteRecord(nid, { ...rEntry, content: doc.content });
  }

  async function buildHotEntry(note, fileId = '') {
    const content = String(note.content || '');
    const byteLen = new TextEncoder().encode(content).byteLength;
    const hash = note.hash || await computeNoteHash(note);
    const tags = [...new Set((note.tags || []).map(t => String(t).trim()).filter(Boolean))].sort();
    const entry = {
      id: note.id,
      kind: note.kind === 'doc' ? 'doc' : 'memo',
      title: String(note.title || ''),
      excerpt: makeExcerpt(content),
      folder: String(note.folder || 'inbox'),
      tags,
      pinned: !!note.pinned,
      pinnedAt: normMs(note.pinnedAt),
      trashed: !!note.trashed,
      trashedAt: normMs(note.trashedAt),
      ct: normMs(note.ct),
      mt: normMs(note.mt),
      hash,
      charCount: content.length,
      assets: extractAssets(content),
    };
    if (byteLen <= HOT_INLINE_LIMIT) entry.inlineContent = content;
    else entry.fileId = fileId;
    return { entry, isLarge: byteLen > HOT_INLINE_LIMIT };
  }

  /* ══════════════════════ 视口按需懒加载图片与语音（秒开不阻塞 + 并发限流重试） ══════════════════════ */
  const MAX_CONCURRENT_MEDIA_DL = 4;
  let activeMediaDownloads = 0;
  const mediaDownloadWaiters = [];

  async function withMediaDownloadSlot(fn) {
    if (activeMediaDownloads >= MAX_CONCURRENT_MEDIA_DL) {
      await new Promise(resolve => mediaDownloadWaiters.push(resolve));
    }
    activeMediaDownloads++;
    try {
      return await fn();
    } finally {
      activeMediaDownloads--;
      const next = mediaDownloadWaiters.shift();
      if (next) next();
    }
  }

  async function loadAssetIntoIDB(aname) {
    aname = aname.toLowerCase();
    const existing = await idbGet('assets', aname).catch(() => null);
    if (existing && existing.blob) return existing;
    if (!IS_CLOUD_STANDALONE) return null;
    await ensureStandaloneMetaLoaded();
    await loadAuth();
    if (!runtime.auth) return null;
    const rmeta = runtime.remoteAssetsIndex[aname];
    if (!rmeta?.fileId) return null;
    if (assetLoadingPromises.has(aname)) return assetLoadingPromises.get(aname);

    const p = withMediaDownloadSlot(async () => {
      try {
        let lastErr = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            if (attempt > 0) {
              await new Promise(r => setTimeout(r, attempt === 1 ? 450 : 1100));
            }
            const blob = await driveDownloadBlob(rmeta.fileId);
            const rec = { blob, mime: blob.type || rmeta.mime || 'image/jpeg', size: blob.size, uploaded: true };
            await idbSet('assets', aname, rec);
            return rec;
          } catch (err) {
            lastErr = err;
          }
        }
        if (lastErr) return null;
        return null;
      } finally {
        assetLoadingPromises.delete(aname);
      }
    });
    assetLoadingPromises.set(aname, p);
    return p;
  }

  function getOrCreateAssetBlobUrl(aname, blob) {
    const key = String(aname || '').toLowerCase();
    if (assetBlobUrls.has(key)) {
      const existingUrl = assetBlobUrls.get(key);
      assetBlobUrls.delete(key);
      assetBlobUrls.set(key, existingUrl);
      return existingUrl;
    }
    if (assetBlobUrls.size >= MAX_BLOB_URL_CACHE) {
      for (const [oldKey, oldUrl] of assetBlobUrls.entries()) {
        if (assetBlobUrls.size < MAX_BLOB_URL_CACHE) break;
        const inDom = typeof document !== 'undefined' && document.querySelector?.(`img[data-asset="${oldKey}"], audio[data-asset="${oldKey}"]`);
        if (!inDom) {
          try { URL.revokeObjectURL(oldUrl); } catch { }
          assetBlobUrls.delete(oldKey);
        }
      }
    }
    const u = URL.createObjectURL(blob);
    assetBlobUrls.set(key, u);
    return u;
  }

  function peekCachedMediaUrl(rawSrc) {
    if (!IS_CLOUD_STANDALONE) return rawSrc;
    const m = String(rawSrc || '').match(/\/api\/media\/([a-f0-9]{16,64}\.[a-z0-9]{2,5})(?:[?#]|$)/i);
    if (!m) return '';
    return assetBlobUrls.get(m[1].toLowerCase()) || '';
  }

  async function resolveMediaUrl(rawSrc) {
    if (!IS_CLOUD_STANDALONE) return rawSrc;
    const m = String(rawSrc || '').match(/\/api\/media\/([a-f0-9]{16,64}\.[a-z0-9]{2,5})(?:[?#]|$)/i);
    if (!m) return rawSrc;
    const aname = m[1].toLowerCase();
    if (assetBlobUrls.has(aname)) return assetBlobUrls.get(aname);
    await ensureStandaloneMetaLoaded();
    await loadAuth();
    const rec = await loadAssetIntoIDB(aname);
    if (rec && rec.blob) {
      const blobUrl = getOrCreateAssetBlobUrl(aname, rec.blob);
      document.querySelectorAll(`img[data-asset="${aname}"], audio[data-asset="${aname}"]`).forEach(el => {
        el.src = blobUrl;
        el.dataset.hydrated = '1';
        delete el.dataset.loadFailed;
        mediaObserver?.unobserve(el);
      });
      return blobUrl;
    }
    return rawSrc;
  }

  async function hydrateElementMedia(el) {
    if (!el || el.dataset.hydrated === '1' || el.dataset.hydrating === '1') return false;
    const aname = (el.dataset.asset || '').toLowerCase();
    if (!aname) return false;
    if (assetBlobUrls.has(aname)) {
      el.src = assetBlobUrls.get(aname);
      el.classList.remove('is-loading-asset');
      el.dataset.hydrated = '1';
      delete el.dataset.loadFailed;
      mediaObserver?.unobserve(el);
      return true;
    }
    el.dataset.hydrating = '1';
    try {
      const rec = await loadAssetIntoIDB(aname);
      if (rec && rec.blob) {
        el.src = getOrCreateAssetBlobUrl(aname, rec.blob);
        el.classList.remove('is-loading-asset');
        el.dataset.hydrated = '1';
        delete el.dataset.loadFailed;
        mediaObserver?.unobserve(el);
        return true;
      }
      el.dataset.loadFailed = '1';
      return false;
    } finally {
      delete el.dataset.hydrating;
    }
  }

  const mediaObserver = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(entries => {
        for (const ent of entries) {
          if (!ent.isIntersecting) continue;
          hydrateElementMedia(ent.target);
        }
      }, { rootMargin: '260px 0px' })
    : null;

  async function hydrateVisibleImages({ retryFailedVisible = false } = {}) {
    if (!IS_CLOUD_STANDALONE) return;
    const els = document.querySelectorAll('img[data-asset], audio[data-asset]');
    const vh = window.innerHeight || 900;
    for (const el of els) {
      if (el.dataset.hydrated === '1') continue;
      const aname = (el.dataset.asset || '').toLowerCase();
      if (aname && assetBlobUrls.has(aname)) {
        el.src = assetBlobUrls.get(aname);
        el.dataset.hydrated = '1';
        delete el.dataset.loadFailed;
        mediaObserver?.unobserve(el);
        continue;
      }
      if (mediaObserver) {
        if (retryFailedVisible || el.dataset.loadFailed === '1') {
          const rect = el.getBoundingClientRect();
          if (rect.bottom >= -260 && rect.top <= vh + 260) {
            hydrateElementMedia(el);
            continue;
          }
        }
        mediaObserver.observe(el);
      } else {
        await hydrateElementMedia(el);
      }
    }
  }

  /* ══════════════════════ 手机端 v3 分包 + 热区双向合并主流程 ══════════════════════ */
  async function syncStandaloneWithDrive({ silent = false, probeOnlyIfClean = false } = {}) {
    const auth = await loadAuth();
    if (!auth) return { ok: false, reason: '尚未连接 Google 云盘' };
    const curScopeKey = computeAuthScopeKey(auth);
    await ensureStandaloneMetaLoaded(curScopeKey);
    if (runtime.syncing) { runtime.rerunRequested = true; return { ok: true, queued: true }; }

    runtime.syncing = true;
    runtime.lastError = '';
    const notifyUI = msg => {
      runtime.phase = msg;
      window.JingJiApp?.onCloudStateChanged?.(getStandaloneStatus());
    };

    try {
      // 账号边界硬隔离：同时核查本机笔记与尚未上传的媒体附件（含旧版无归属标记存量数据），未经确认严禁向新账号上传任何字节
      const ownerScope = await loadOwnerScope();
      const localRealCheck = (await idbGetAll('notes')).filter(n => n && !n.isSeed);
      const unpushedAssetsCnt = await countUnpushedLocalAssets();
      const hasPendingLocalData = (localRealCheck.length > 0 || unpushedAssetsCnt > 0);
      if (curScopeKey && (!ownerScope || ownerScope !== curScopeKey)) {
        if (hasPendingLocalData && auth.allowCrossAccountMerge !== curScopeKey) {
          throw new Error(
            `检测到云盘账号或目录未确认归属（本机含 ${localRealCheck.length} 条本地笔记、${unpushedAssetsCnt} 个待上传附件），请先确认清空隔离或合并迁移`
          );
        }
        await saveOwnerScope(curScopeKey);
      }
      // 手机端切回前台轻量元数据探针：若本地无未同步改动，仅校验 state.json 的 md5Checksum 是否变化
      if (probeOnlyIfClean && !runtime.localDirty && !runtime.lastError && runtime.lastStateFileId && runtime.lastStateVerSig) {
        const probeMeta = await driveGetFileMeta(runtime.lastStateFileId).catch(() => null);
        if (probeMeta && !probeMeta.trashed) {
          const curSig = `${probeMeta.md5Checksum || ''}|${probeMeta.modifiedTime || ''}`;
          if (curSig === runtime.lastStateVerSig) {
            notifyUI(`已同步（${runtime.syncedNotes || 0} 条笔记）`);
            setTimeout(() => hydrateVisibleImages({ retryFailedVisible: true }), 60);
            return { ok: true, fastProbed: true, lastSyncAt: runtime.lastSyncAt };
          }
        }
      }

      let midSyncRetryCount = 0;
      do {
        runtime.rerunRequested = false;
        notifyUI('正在连接 Google 云盘…');
        const { filesMap, stateFiles: initialStateFiles } = await driveListFolderWithSiblings(auth.fid);
        const initialStateIds = new Set(initialStateFiles.map(f => f.id));
        const stateFile = initialStateFiles.length ? initialStateFiles[initialStateFiles.length - 1] : filesMap.get('state.json');
        const initialStateSig = stateFile ? `${stateFile.md5Checksum || ''}|${stateFile.modifiedTime || ''}` : '';
        let remoteState = {};
        if (stateFile) {
          const downloadedState = await driveDownloadJson(stateFile.id);
          if (!downloadedState || typeof downloadedState !== 'object' || Array.isArray(downloadedState)) {
            throw new Error('云端索引 state.json 格式无效，已中止本轮同步以保护云端数据');
          }
          remoteState = downloadedState;
        }

        // 1. 上传手机本地新拍/新贴但尚未上云的媒体资产
        const remoteAssetsIdx = { ...(remoteState.assetsIndex || {}) };
        for (const [fname, fmeta] of filesMap.entries()) {
          if (fname.startsWith('asset.')) {
            const aname = fname.slice(6).toLowerCase();
            if (aname && !remoteAssetsIdx[aname]) remoteAssetsIdx[aname] = { fileId: fmeta.id, size: Number(fmeta.size || 0) };
          }
        }
        let pushedAsset = false;
        const localAssetKeys = await idbGetAllKeys('assets');
        for (const aname of localAssetKeys) {
          const rec = await idbGet('assets', aname);
          if (rec && rec.blob && !rec.uploaded && !remoteAssetsIdx[aname]) {
            notifyUI('正在上传手机新拍图片/语音…');
            const up = await driveUploadMultipart(auth.fid, 'asset.' + aname, rec.blob, rec.mime || 'image/jpeg', filesMap.get('asset.' + aname)?.id);
            filesMap.set('asset.' + aname, up);
            remoteAssetsIdx[aname] = { fileId: up.id, size: rec.blob.size, mime: rec.mime || 'image/jpeg', uploadedAt: Date.now() };
            rec.uploaded = true;
            await idbSet('assets', aname, rec);
            pushedAsset = true;
          }
        }
        runtime.remoteAssetsIndex = remoteAssetsIdx;

        // 2. 合并文件夹
        const localFolders = await idbGetAll('folders');
        const lFolderMap = new Map(localFolders.map(f => [f.id, f]));
        const rFoldersObj = remoteState.folders || {};
        const mergedFolders = {};
        let foldersChanged = false;
        for (const fid of new Set([...lFolderMap.keys(), ...Object.keys(rFoldersObj)])) {
          const lf = lFolderMap.get(fid), rf = rFoldersObj[fid];
          mergedFolders[fid] = (lf && rf) ? (normMs(rf.mt) > normMs(lf.mt) ? rf : lf) : (rf || lf);
          await idbSet('folders', fid, mergedFolders[fid]);
          if (JSON.stringify(lf) !== JSON.stringify(mergedFolders[fid])) foldersChanged = true;
        }

        // 3. 合并删除墓碑（带防误删熔断）
        const cutoff = Date.now() - 90 * 86400 * 1000;
        const rTombs = remoteState.deletedNotes || {};
        const mergedTombs = {};
        for (const nid of new Set([...Object.keys(runtime.tombstones), ...Object.keys(rTombs)])) {
          const t = Math.max(normMs(runtime.tombstones[nid]), normMs(rTombs[nid]));
          if (t > cutoff) mergedTombs[nid] = t;
        }

        // 4. 若云端基线包 `notes.pack.gz` 有更新，单次下载、校验完整哈希与条数后批量合入 IndexedDB
        const packMeta = remoteState.pack || {};
        let freshPackNotes = null;
        if (packMeta.hash && packMeta.hash !== runtime.cachedPackHash) {
          const packFid = packMeta.fileId || filesMap.get('notes.pack.gz')?.id;
          const hasExpectedCnt = ('count' in packMeta && packMeta.count !== null && packMeta.count !== undefined);
          const expectedCnt = hasExpectedCnt ? Number(packMeta.count || 0) : null;
          if (!packFid) {
            if (expectedCnt && expectedCnt > 0) {
              throw new Error(`云端基线分包文件缺失（声明 ${expectedCnt} 条），已中止合并以保护本地笔记`);
            }
          } else {
            notifyUI(`正在高速下载压缩笔记库 (${packMeta.count || ''} 条)…`);
            const gzBuf = await driveDownloadArrayBuffer(packFid);
            const { data: unpacked, rawHash } = await gunzipPackWithHash(gzBuf);
            if (!unpacked || typeof unpacked !== 'object' || Array.isArray(unpacked)) {
              throw new Error('云端基线分包顶层结构异常，已中止合并以保护本地数据');
            }
            const candNotes = ('notes' in unpacked) ? unpacked.notes : unpacked;
            if (!candNotes || typeof candNotes !== 'object' || Array.isArray(candNotes)) {
              throw new Error('云端基线分包条目结构异常，已中止合并以保护本地数据');
            }
            for (const v of Object.values(candNotes)) {
              if (!v || typeof v !== 'object' || Array.isArray(v)) {
                throw new Error('云端基线分包内存在损坏条目，已中止合并');
              }
            }
            const actualCnt = Object.keys(candNotes).length;
            if (expectedCnt !== null && actualCnt !== expectedCnt) {
              throw new Error(`云端基线分包条数不匹配（声明 ${expectedCnt} 条，实际 ${actualCnt} 条），已中止合并`);
            }
            let hashMatched = (rawHash === packMeta.hash);
            if (!hashMatched) {
              const canonHash = await sha256Hex24Str(canonicalJsonStr({ version: unpacked.version ?? 3, notes: candNotes }));
              hashMatched = (canonHash === packMeta.hash);
            }
            if (!hashMatched) {
              throw new Error(`云端基线分包哈希校验不匹配（预期 ${packMeta.hash}，实际 ${rawHash}），已拒绝合并`);
            }
            freshPackNotes = candNotes;
          }
        }

        const existingLocalNotes = await idbGetAll('notes');
        // 若云盘已有数据，清理手机初次未绑时的欢迎种子
        if ((freshPackNotes && Object.keys(freshPackNotes).length) || Object.keys(remoteState.hotNotes || {}).length) {
          for (const s of existingLocalNotes) {
            if (s.isSeed) await idbDel('notes', s.id);
          }
        }

        const localNotesNow = (await idbGetAll('notes')).filter(x => !x.isSeed);
        const lNoteMap = new Map(localNotesNow.map(n => [n.id, { ...n }]));
        const snapshotLocalHashes = new Map();
        for (const n of localNotesNow) {
          snapshotLocalHashes.set(n.id, n.hash || await computeNoteHash(n));
        }

        // 安全熔断检查（仅针对当前活跃笔记，允许废纸篓正常一键清空同步）
        const activeLocalCnt = localNotesNow.reduce((acc, n) => acc + (n.trashed ? 0 : 1), 0);
        const newlyKilled = Object.keys(rTombs).filter(nid => {
          const ln = lNoteMap.get(nid);
          return ln && !ln.trashed && !runtime.tombstones[nid];
        });
        if (activeLocalCnt >= 20 && newlyKilled.length > activeLocalCnt * 0.4) {
          throw new Error(`安全熔断：拦截到异常大面积删除请求 (${newlyKilled.length}/${activeLocalCnt})，已保护手机本地笔记`);
        }
        const nextBaseHashes = { ...(runtime.baseHashes || {}) };
        let nextPackHashesMap = { ...(runtime.packHashesMap || {}) };
        let nextCachedPackHash = runtime.cachedPackHash || '';

        const batchPutEntries = [];
        const batchDelKeys = [];
        const historyToRecord = [];
        const pendingNoteFileUploads = [];

        // 4a. 合入新下载的 pack 基线（不覆盖手机本地尚未同步的脏改动，并清理旧基线中已被远端彻底移除的未改条目！）
        if (freshPackNotes) {
          notifyUI(`正在写入本地离线数据库…`);
          const prevPackHashes = runtime.packHashesMap || {};
          const nextPackHashes = {};
          const remoteHotCheck = { ...(remoteState.notesIndex || {}), ...(remoteState.hotNotes || {}) };
          for (const [nid, rawP] of Object.entries(freshPackNotes)) {
            if (mergedTombs[nid]) continue;
            const pNote = normalizeNoteRecord(nid, rawP);
            nextPackHashes[nid] = pNote.hash;
            const loc = lNoteMap.get(nid);
            if (!loc) {
              lNoteMap.set(nid, pNote);
              batchPutEntries.push([nid, pNote]);
              nextBaseHashes[nid] = pNote.hash;
            } else {
              const locH = loc.hash || await computeNoteHash(loc);
              const baseH = nextBaseHashes[nid] || locH;
              if (locH === baseH && locH !== pNote.hash) {
                historyToRecord.push([nid, loc]);
                lNoteMap.set(nid, pNote);
                batchPutEntries.push([nid, pNote]);
                nextBaseHashes[nid] = pNote.hash;
              } else if (locH === pNote.hash) {
                nextBaseHashes[nid] = pNote.hash;
              }
            }
          }
          // 若某条笔记曾在旧版 pack 中、手机端未做任何本地修改、且在新版 pack 与 hotNotes 中均已消失，则同步移除避免僵尸复活
          for (const [oldNid, oldPackH] of Object.entries(prevPackHashes)) {
            if (!nextPackHashes[oldNid] && !remoteHotCheck[oldNid]) {
              const loc = lNoteMap.get(oldNid);
              if (loc) {
                const locH = loc.hash || await computeNoteHash(loc);
                if (locH === oldPackH) {
                  lNoteMap.delete(oldNid);
                  batchDelKeys.push(oldNid);
                  delete nextBaseHashes[oldNid];
                }
              }
            }
          }
          nextPackHashesMap = nextPackHashes;
          nextCachedPackHash = packMeta.hash;
        }

        // 4b. 合并热区 `hotNotes`（以及手机本地新产生/修改的笔记）
        const remoteHot = { ...(remoteState.notesIndex || {}), ...(remoteState.hotNotes || {}) };
        const finalHotNotes = {};
        let stateDirtyForRemote = pushedAsset || foldersChanged;

        // 先处理所有远端 hotNotes 与墓碑
        const candidateIds = new Set([
          ...Object.keys(remoteHot),
          ...Object.keys(mergedTombs),
        ]);
        for (const [nid, lnote] of lNoteMap.entries()) {
          const lhash = lnote.hash || await computeNoteHash(lnote);
          lnote.hash = lhash;
          const packH = nextPackHashesMap[nid] || '';
          if (lhash !== packH || lhash !== nextBaseHashes[nid]) {
            candidateIds.add(nid);
          }
        }

        for (const nid of candidateIds) {
          const lnote = lNoteMap.get(nid);
          const rentry = remoteHot[nid];
          const tombMs = mergedTombs[nid] || 0;
          const latestMt = Math.max(lnote ? normMs(lnote.mt) : 0, rentry ? normMs(rentry.mt) : 0);

          if (tombMs && tombMs >= latestMt) {
            if (lnote) { lNoteMap.delete(nid); batchDelKeys.push(nid); }
            if (!rTombs[nid]) stateDirtyForRemote = true;
            continue;
          }

          const baseH = nextBaseHashes[nid] || nextPackHashesMap[nid] || '';
          let chosen = null;
          let needPush = false;

          if (lnote && !rentry) {
            chosen = lnote;
            const packH = nextPackHashesMap[nid] || '';
            if (lnote.hash !== packH) needPush = true;
          } else if (rentry && !lnote) {
            chosen = await fetchRemoteHotNote(nid, rentry, filesMap);
            lNoteMap.set(nid, chosen);
            batchPutEntries.push([nid, chosen]);
          } else if (lnote && rentry) {
            const lh = lnote.hash || await computeNoteHash(lnote);
            const rh = rentry.hash || '';
            if (lh === rh) {
              chosen = lnote;
            } else if (lh === baseH && rh !== baseH) {
              if (normMs(rentry.mt) > 0 && normMs(lnote.mt) > normMs(rentry.mt)) {
                chosen = lnote;
                needPush = true;
              } else {
                chosen = await fetchRemoteHotNote(nid, rentry, filesMap);
                if ((lnote.content || '') !== (chosen.content || '')) {
                  historyToRecord.push([nid, lnote]);
                }
                lNoteMap.set(nid, chosen);
                batchPutEntries.push([nid, chosen]);
              }
            } else if (rh === baseH && lh !== baseH) {
              chosen = lnote;
              needPush = true;
            } else {
              const rfull = await fetchRemoteHotNote(nid, rentry, filesMap);
              if ((lnote.content || '').trim() === (rfull.content || '').trim() && (lnote.title || '').trim() === (rfull.title || '').trim()) {
                chosen = { ...(normMs(rfull.mt) >= normMs(lnote.mt) ? rfull : lnote) };
                chosen.tags = [...new Set([...(lnote.tags || []), ...(rfull.tags || [])])].sort();
                chosen.mt = Math.max(normMs(lnote.mt), normMs(rfull.mt)) + 1;
                chosen.hash = await computeNoteHash(chosen);
                lNoteMap.set(nid, chosen);
                batchPutEntries.push([nid, chosen]);
                needPush = true;
              } else {
                const rNewer = normMs(rfull.mt) > normMs(lnote.mt);
                const winner = rNewer ? rfull : lnote;
                const loser = rNewer ? lnote : rfull;
                if (rNewer) historyToRecord.push([nid, lnote]);
                const cfId = `${nid}_cf_${Math.random().toString(16).slice(2, 8)}`;
                const cfTitle = `⚡ [冲突副本] ${loser.title || '速记'}`;
                const cfNote = {
                  ...loser, id: cfId,
                  title: loser.kind === 'doc' ? cfTitle : '',
                  content: loser.kind === 'doc' ? loser.content : `> ${cfTitle}\n\n${loser.content || ''}`,
                  tags: [...new Set([...(loser.tags || []), '冲突副本'])],
                  pinned: false, mt: Date.now(),
                };
                cfNote.hash = await computeNoteHash(cfNote);
                lNoteMap.set(nid, winner);
                lNoteMap.set(cfId, cfNote);
                batchPutEntries.push([nid, winner], [cfId, cfNote]);
                const cfHot = await buildHotEntry(cfNote);
                if (cfHot.isLarge) {
                  pendingNoteFileUploads.push({
                    nid: cfId,
                    fileName: `note.${cfId}.json`,
                    noteObj: cfNote,
                    entry: cfHot.entry,
                    existingId: filesMap.get(`note.${cfId}.json`)?.id,
                  });
                }
                finalHotNotes[cfId] = cfHot.entry;
                nextBaseHashes[cfId] = cfNote.hash;
                chosen = winner;
                needPush = true;
              }
            }
          }

          if (chosen) {
            chosen.hash = chosen.hash || await computeNoteHash(chosen);
            nextBaseHashes[nid] = chosen.hash;
            const packH = nextPackHashesMap[nid] || '';
            if (chosen.hash !== packH) {
              const exRf = filesMap.get(`note.${nid}.json`);
              const { entry, isLarge } = await buildHotEntry(chosen, exRf?.id || rentry?.fileId || '');
              if (isLarge && (needPush || !entry.fileId)) {
                pendingNoteFileUploads.push({
                  nid,
                  fileName: `note.${nid}.json`,
                  noteObj: chosen,
                  entry,
                  existingId: exRf?.id,
                });
              }
              finalHotNotes[nid] = entry;
              if (needPush) stateDirtyForRemote = true;
            }
          }
        }

        // 并发竞态保护：落盘与上传前二次核对本地数据库在等待网络期间是否发生了新保存
        const checkConcurrentLocalMutation = async () => {
          const liveNow = (await idbGetAll('notes')).filter(x => !x.isSeed);
          if (liveNow.length !== snapshotLocalHashes.size) return true;
          for (const ln of liveNow) {
            const curH = ln.hash || await computeNoteHash(ln);
            if (curH !== snapshotLocalHashes.get(ln.id)) return true;
          }
          return false;
        };

        if (midSyncRetryCount < 3 && await checkConcurrentLocalMutation()) {
          midSyncRetryCount++;
          runtime.rerunRequested = true;
          notifyUI('检测到同步期间有新保存的笔记，正在自动重新合并…');
          continue;
        }

        let finalStateFileId = stateFile?.id || '';
        let finalStateVerSig = initialStateSig;
        if (!stateFile || stateDirtyForRemote) {
          if (stateFile && initialStateSig) {
            const latestMeta = await driveGetFileMeta(stateFile.id);
            const curSigCheck = (latestMeta && !latestMeta.trashed)
              ? `${latestMeta.md5Checksum || ''}|${latestMeta.modifiedTime || ''}`
              : '__deleted_or_replaced__';
            if (curSigCheck !== initialStateSig) {
              runtime.rerunRequested = true;
              notifyUI('检测到另一端刚同步新内容，正在自动二次合并…');
              continue;
            }
          }
          // 写时复制（Copy-on-Write）+ 不可变 state.json 多头乐观并发控制（First-Committer-Wins + 自动变基重合并）
          const newlyUploadedNoteFids = [];
          const supersededOldNoteFids = [];
          let stateUploadAttempted = false;
          let upState = null;
          try {
            for (const task of pendingNoteFileUploads) {
              const up = await driveUploadMultipart(
                auth.fid, task.fileName,
                JSON.stringify({ id: task.nid, title: task.noteObj.title || '', content: task.noteObj.content || '', mt: normMs(task.noteObj.mt), hash: task.entry.hash }),
                'application/json; charset=utf-8', null
              );
              newlyUploadedNoteFids.push(up.id);
              if (task.existingId && task.existingId !== up.id) {
                supersededOldNoteFids.push(task.existingId);
              }
              filesMap.set(task.fileName, up);
              task.entry.fileId = up.id;
            }
            notifyUI('正在更新云端热区索引…');
            const finalState = {
              version: 3,
              app: 'jingji',
              updatedAt: Date.now(),
              folders: mergedFolders,
              deletedNotes: mergedTombs,
              assetsIndex: remoteAssetsIdx,
              pack: packMeta,
              hotNotes: finalHotNotes,
            };
            stateUploadAttempted = true;
            // 以全新文件 ID 发布 state.json，绝不原地覆写另一客户端并发提交的新索引
            upState = await driveUploadMultipart(auth.fid, 'state.json', JSON.stringify(finalState), 'application/json; charset=utf-8', null);
            finalStateFileId = upState.id || finalStateFileId;
            finalStateVerSig = `${upState.md5Checksum || ''}|${upState.modifiedTime || ''}`;
          } catch (commitErr) {
            if (!stateUploadAttempted) {
              for (const tfid of newlyUploadedNoteFids) {
                await driveDeleteFile(tfid).catch(() => {});
              }
            } else if (newlyUploadedNoteFids.length) {
              let refFids = null;
              let confirmedNoRemoteState = false;
              try {
                const { stateFiles: curStates } = await driveListFolderWithSiblings(auth.fid);
                if (!curStates.length) {
                  confirmedNoRemoteState = true;
                } else {
                  refFids = new Set();
                  for (const sfItem of curStates) {
                    const ps = await driveDownloadJson(sfItem.id);
                    if (ps && typeof ps === 'object') {
                      if (ps.pack?.fileId) refFids.add(ps.pack.fileId);
                      for (const hn of Object.values(ps.hotNotes || {})) {
                        if (hn && hn.fileId) refFids.add(hn.fileId);
                      }
                    }
                  }
                }
              } catch {
                refFids = null;
              }
              if (confirmedNoRemoteState) {
                for (const tfid of newlyUploadedNoteFids) await driveDeleteFile(tfid).catch(() => {});
              } else if (refFids) {
                for (const tfid of newlyUploadedNoteFids) {
                  if (!refFids.has(tfid)) await driveDeleteFile(tfid).catch(() => {});
                }
              }
            }
            throw commitErr;
          }

          // 写后并发核验：枚举目录中所有非基线新 state.json，按 (modifiedTime, id) 先提交者胜出；后提交者撤回临时索引并立即基于胜出索引重合并
          if (upState && upState.id) {
            const postCheck = await driveListFolderWithSiblings(auth.fid).catch(() => null);
            if (postCheck) {
              const freshHeads = postCheck.stateFiles.filter(f => !initialStateIds.has(f.id));
              if (freshHeads.length > 1 && freshHeads[0].id !== upState.id && midSyncRetryCount < 6) {
                await driveDeleteFile(upState.id).catch(() => {});
                for (const tfid of newlyUploadedNoteFids) {
                  await driveDeleteFile(tfid).catch(() => {});
                }
                midSyncRetryCount++;
                runtime.rerunRequested = true;
                notifyUI('检测到另一设备同时提交索引，正在无损合并双方改动…');
                continue;
              }
            }
            for (const oldSid of initialStateIds) {
              if (oldSid && oldSid !== upState.id) {
                await driveDeleteFile(oldSid).catch(() => {});
              }
            }
          }

          for (const oldFid of supersededOldNoteFids) {
            await driveDeleteFile(oldFid).catch(() => {});
          }
        }

        // 若上传 state.json 的短暂窗口内用户恰好又保存了某条即将被写入的笔记，拒绝旧远端覆盖该条并排入下一轮同步
        const liveRightBeforeCommit = new Map(((await idbGetAll('notes')).filter(x => !x.isSeed)).map(n => [n.id, n]));
        const safeBatchPut = [];
        for (const [nid, noteToWrite] of batchPutEntries) {
          const curLive = liveRightBeforeCommit.get(nid);
          const curLiveH = curLive ? (curLive.hash || await computeNoteHash(curLive)) : '';
          if (curLive && curLiveH !== (snapshotLocalHashes.get(nid) || '')) {
            historyToRecord.push([nid, noteToWrite]);
            lNoteMap.set(nid, curLive);
            runtime.rerunRequested = true;
            continue;
          }
          safeBatchPut.push([nid, noteToWrite]);
        }
        const safeBatchDel = [];
        for (const nid of batchDelKeys) {
          const curLive = liveRightBeforeCommit.get(nid);
          const curLiveH = curLive ? (curLive.hash || await computeNoteHash(curLive)) : '';
          if (curLive && curLiveH !== (snapshotLocalHashes.get(nid) || '')) {
            lNoteMap.set(nid, curLive);
            runtime.rerunRequested = true;
            continue;
          }
          safeBatchDel.push(nid);
        }

        for (const [hNid, hPrev] of historyToRecord) {
          await recordNoteHistoryLocal(hNid, hPrev);
        }
        if (safeBatchPut.length || safeBatchDel.length) {
          await idbBulkPut('notes', safeBatchPut, safeBatchDel);
        }

        runtime.tombstones = mergedTombs;
        runtime.baseHashes = nextBaseHashes;
        runtime.packHashesMap = nextPackHashesMap;
        runtime.cachedPackHash = nextCachedPackHash;

        let activeCount = 0;
        for (const n of lNoteMap.values()) if (!n.trashed) activeCount++;
        runtime.lastSyncAt = Date.now();
        runtime.syncedNotes = activeCount;
        runtime.syncedAssets = Object.keys(remoteAssetsIdx).length;
        runtime.lastStateFileId = finalStateFileId;
        runtime.lastStateVerSig = finalStateVerSig;
        runtime.localDirty = false;
        await persistStandaloneMeta();
        notifyUI(`已同步（${activeCount} 条笔记）`);

        if (batchPutEntries.length || batchDelKeys.length || foldersChanged) {
          window.JingJiApp?.reloadDataSilently?.();
        }
        setTimeout(() => hydrateVisibleImages({ retryFailedVisible: true }), 100);
      } while (runtime.rerunRequested);

      return { ok: true, lastSyncAt: runtime.lastSyncAt };
    } catch (e) {
      runtime.lastError = e.message || String(e);
      notifyUI('同步提示：' + runtime.lastError);
      if (!silent) throw e;
      return { ok: false, error: runtime.lastError };
    } finally {
      runtime.syncing = false;
      window.JingJiApp?.onCloudStateChanged?.(getStandaloneStatus());
    }
  }

  function scheduleStandaloneSync(delayMs = 2000, { markDirty = true } = {}) {
    if (!IS_CLOUD_STANDALONE) return;
    if (markDirty) {
      runtime.localDirty = true;
      persistStandaloneMeta().catch(() => {});
    }
    if (!runtime.auth) return;
    clearTimeout(runtime.syncTimer);
    const probeOnly = !markDirty && !runtime.localDirty;
    runtime.syncTimer = setTimeout(() => {
      syncStandaloneWithDrive({ silent: true, probeOnlyIfClean: probeOnly }).catch(() => {});
    }, delayMs);
  }

  function getStandaloneStatus() {
    return {
      ok: true,
      configured: !!runtime.auth,
      connected: !!runtime.auth,
      email: runtime.auth?.em || '',
      folderName: '静记同步库',
      folderId: runtime.auth?.fid || '',
      autoSync: true,
      syncing: runtime.syncing,
      phase: runtime.phase,
      lastSyncAt: runtime.lastSyncAt ? runtime.lastSyncAt / 1000 : 0,
      lastError: runtime.lastError,
      syncedNotes: runtime.syncedNotes,
      syncedAssets: runtime.syncedAssets,
    };
  }

  /* ══════════════════════ 手机独立 PWA 离线 API 路由引擎 ══════════════════════ */
  async function ensureMobileWelcomeSeed() {
    const keys = await idbGetAllKeys('notes');
    if (keys.length > 0) return;
    if (await loadAuth()) return;
    const now = Date.now();
    const seedMemo = {
      id: 'n_welcome_memo',
      isSeed: true,
      kind: 'memo',
      title: '',
      content: '#使用指南 欢迎来到 **无念手机端**！\n\n- 在电脑端打开无念左下角 **「● 已同」**，用手机相机扫二维码即可零粘贴绑定并同步全部笔记\n- 支持飞行模式离线速记、拍照传图，顶部下拉即可刷新云端',
      folder: 'inbox',
      tags: ['使用指南'],
      pinned: true, pinnedAt: now, trashed: false, trashedAt: 0,
      ct: now, mt: now,
      excerpt: '欢迎来到无念手机端！用手机相机扫电脑端二维码即可绑定同步',
      assets: [], charCount: 98,
    };
    seedMemo.hash = await computeNoteHash(seedMemo);
    await idbSet('notes', seedMemo.id, seedMemo);
  }

  function computeBacklinksLocal(target, allNotes) {
    if (!target || !target.title) return [];
    const myTitle = target.title.trim();
    return allNotes
      .filter(n => n.id !== target.id && !n.trashed && (n.content || '').includes('[[') && extractWikilinks(n.content).includes(myTitle))
      .map(n => ({
        id: n.id, kind: n.kind || 'memo',
        title: n.title || makeExcerpt(n.content, 36) || '速记',
        excerpt: makeExcerpt(n.content, 90), mt: n.mt || 0,
      }))
      .sort((a, b) => b.mt - a.mt);
  }

  async function handleStandaloneApi(urlObj, method, options) {
    await ensureStandaloneMetaLoaded();
    const path = urlObj.pathname.replace(/^.*\/api\//, '/api/');
    const jsonResp = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status, headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
    const bodyObj = async () => (options?.body && typeof options.body === 'string') ? JSON.parse(options.body) : {};

    if (path === '/api/ping') return jsonResp({ ok: true, app: 'jingji', standalone: true });

    if (path === '/api/bootstrap' && method === 'GET') {
      await ensureMobileWelcomeSeed();
      const folders = (await idbGetAll('folders')).filter(f => f && !f.deleted).sort((a, b) => (a.order || 999) - (b.order || 999));
      const notes = (await idbGetAll('notes')).sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || (normMs(b.ct || b.mt) - normMs(a.ct || a.mt)));
      const settings = (await idbGet('kv', 'settings')) || {};
      await loadAuth();
      return jsonResp({ ok: true, isLocal: false, isStandalonePwa: true, folders, notes, settings, cloud: getStandaloneStatus() });
    }

    if (path.startsWith('/api/note/') && path.endsWith('/history') && method === 'GET') {
      const nid = decodeURIComponent(path.slice('/api/note/'.length, -'/history'.length));
      return jsonResp({ ok: true, items: (await idbGet('history', nid)) || [] });
    }

    if (path.startsWith('/api/note/') && method === 'GET') {
      const nid = decodeURIComponent(path.slice('/api/note/'.length));
      const note = await idbGet('notes', nid);
      if (!note) return jsonResp({ ok: false, error: '笔记不存在' }, 404);
      const allNotes = await idbGetAll('notes');
      return jsonResp({ ok: true, note, backlinks: computeBacklinksLocal(note, allNotes) });
    }

    if (path === '/api/note' && method === 'POST') {
      const payload = await bodyObj();
      const now = Date.now();
      const nid = payload.id || `n_${now.toString(16)}_${Math.random().toString(16).slice(2, 8)}`;
      const prev = await idbGet('notes', nid);
      const base = prev ? { ...prev } : {
        id: nid, kind: 'memo', title: '', content: '', folder: 'inbox',
        tags: [], pinned: false, pinnedAt: 0, trashed: false, trashedAt: 0,
        ct: normMs(payload.ct) || now, mt: now,
      };
      delete base.isSeed;

      if (payload.content !== undefined && payload.content !== null) {
        base.content = String(payload.content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      }
      if (payload.title !== undefined && payload.title !== null) base.title = String(payload.title).trim();
      if (payload.kind === 'doc' || payload.kind === 'memo') base.kind = payload.kind;
      if (base.kind === 'doc' && !base.title) {
        const fl = (base.content || '').trim().split('\n')[0]?.replace(/^#+\s*/, '').trim() || '';
        if (fl && !fl.startsWith('![') && !fl.startsWith('<!--')) base.title = fl.slice(0, 60);
      }
      if (payload.folder) base.folder = String(payload.folder);

      const inlineTags = extractInlineTags(base.content);
      if (Array.isArray(payload.tags)) {
        base.tags = [...new Set([...payload.tags.map(t => String(t).replace(/^#/, '').trim()), ...inlineTags].filter(Boolean))];
      } else {
        const prevInline = new Set(extractInlineTags(prev?.content || ''));
        const keptManual = (base.tags || []).filter(t => !prevInline.has(t));
        base.tags = [...new Set([...keptManual, ...inlineTags].filter(Boolean))];
      }

      if ('pinned' in payload) {
        base.pinned = !!payload.pinned;
        base.pinnedAt = base.pinned ? (base.pinnedAt || now) : 0;
      }
      if ('trashed' in payload) {
        base.trashed = !!payload.trashed;
        base.trashedAt = base.trashed ? now : 0;
      }

      if (prev && prev.content !== base.content && (prev.content || '').trim()) {
        const hist = (await idbGet('history', nid)) || [];
        if (!hist.length || hist[0].content !== prev.content) {
          hist.unshift({
            versionId: `${prev.mt || now}-${Math.random().toString(16).slice(2, 8)}`,
            mt: prev.mt || now,
            title: prev.title || '',
            excerpt: makeExcerpt(prev.content || '', 100),
            charCount: (prev.content || '').length,
            content: prev.content || '',
          });
          await idbSet('history', nid, hist.slice(0, 25));
        }
      }

      base.mt = now;
      base.hash = await computeNoteHash(base);
      base.excerpt = makeExcerpt(base.content);
      base.assets = extractAssets(base.content);
      base.charCount = (base.content || '').length;

      const persistRes = await idbSet('notes', nid, base);
      if (!persistRes || !persistRes.persisted) {
        return jsonResp({
          ok: false,
          ephemeral: true,
          note: base,
          error: '浏览器本地持久化存储不可用，当前正文仅临时保存在内存中，刷新或关闭页面将丢失',
        }, 507);
      }
      if (!(await loadOwnerScope())) {
        const curBound = await loadAuth();
        if (curBound) await saveOwnerScope(computeAuthScopeKey(curBound));
      }
      scheduleStandaloneSync(1800);
      const allNotes = await idbGetAll('notes');
      const extraWarn = persistRes.backend === 'localStorage'
        ? { persistedVia: 'localStorage', warning: 'IndexedDB 暂不可用，已自动降级使用备用持久化存储保存' }
        : {};
      return jsonResp({ ok: true, ...extraWarn, note: base, backlinks: computeBacklinksLocal(base, allNotes) });
    }

    if (path.startsWith('/api/note/') && (path.endsWith('/trash') || path.endsWith('/restore')) && method === 'POST') {
      const isTrash = path.endsWith('/trash');
      const nid = decodeURIComponent(path.slice('/api/note/'.length, -(isTrash ? '/trash'.length : '/restore'.length)));
      const note = await idbGet('notes', nid);
      if (!note) return jsonResp({ ok: false, error: '笔记不存在' }, 404);
      note.trashed = isTrash;
      note.trashedAt = isTrash ? Date.now() : 0;
      note.mt = Date.now();
      note.hash = await computeNoteHash(note);
      await idbSet('notes', nid, note);
      scheduleStandaloneSync(1800);
      return jsonResp({ ok: true, note });
    }

    if (path === '/api/tags/rename' && method === 'POST') {
      const { oldTag: rawOld, newTag: rawNew } = await bodyObj();
      const oldTag = String(rawOld || '').trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '').replace(/\s+/g, ' ');
      const newTag = String(rawNew || '').trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '').replace(/\s+/g, ' ');
      if (!oldTag || !newTag) return jsonResp({ ok: false, error: '标签名称不能为空' }, 400);
      if (/[#\r\n\t<>`'"]/.test(newTag)) return jsonResp({ ok: false, error: '新标签名包含非法字符' }, 400);
      if (oldTag === newTag) return jsonResp({ ok: true, oldTag, newTag, updatedCount: 0, updatedNotes: [] });

      const escReg = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tagRe = new RegExp(`(^|[\\s，。；：！？、（）()\\[\\]>*])#${escReg(oldTag)}(?=/|[\\s#，。；：！？、（）()\\[\\]<>\\\`"'.,;!?]|$)`, 'g');
      const replaceInMd = txt => String(txt || '').split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g)
        .map((seg, i) => (i % 2 === 0 ? seg.replace(tagRe, `$1#${newTag}`) : seg)).join('');

      const allNotes = await idbGetAll('notes');
      const prefix = oldTag + '/';
      const now = Date.now();
      const batchPut = [];
      const updatedNotes = [];

      for (const prev of allNotes) {
        if (!prev || !Array.isArray(prev.tags)) continue;
        if (!prev.tags.some(t => t === oldTag || t.startsWith(prefix))) continue;

        const note = { ...prev };
        const mapped = note.tags.map(t => t === oldTag ? newTag : (t.startsWith(prefix) ? (newTag + '/' + t.slice(prefix.length)) : t));
        note.content = replaceInMd(note.content || '');
        note.tags = [...new Set([...mapped, ...extractInlineTags(note.content)].filter(Boolean))];
        note.mt = now;
        note.hash = await computeNoteHash(note);
        note.excerpt = makeExcerpt(note.content);
        note.assets = extractAssets(note.content);
        note.charCount = note.content.length;
        batchPut.push([note.id, note]);
        updatedNotes.push(note);
      }

      if (batchPut.length) {
        await idbBulkPut('notes', batchPut, []);
        scheduleStandaloneSync(1800);
      }
      return jsonResp({ ok: true, oldTag, newTag, updatedCount: updatedNotes.length, updatedNotes });
    }

    if (path === '/api/tags/remove' && method === 'POST') {
      const { tag: rawTag } = await bodyObj();
      const targetTag = String(rawTag || '').trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '').replace(/\s+/g, ' ');
      if (!targetTag) return jsonResp({ ok: false, error: '标签名称不能为空' }, 400);

      const escReg = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tagTokenPat = `#${escReg(targetTag)}(?:/[^\\s#，。；：！？、（）()\\[\\]<>\\\`"'.,;!?]+)?`;
      const leadTagRe = new RegExp(`^(?:${tagTokenPat}[ \\t]+)+`);
      const midSpaceTagRe = new RegExp(`[ \\t]+${tagTokenPat}(?=[/\\s#，。；：！？、（）()\\[\\]<>\\\`"'.,;!?]|$)`, 'g');
      const plainTagRe = new RegExp(`(?:^|(?<=[\\s，。；：！？、（）()\\[\\]>*]))${tagTokenPat}(?=[/\\s#，。；：！？、（）()\\[\\]<>\\\`"'.,;!?]|$)`, 'g');
      const stripTagOnSegment = seg => seg
        .split('\n')
        .map(line => {
          if (!line.includes('#')) return line;
          let out = line.replace(leadTagRe, '');
          out = out.replace(midSpaceTagRe, '');
          out = out.replace(plainTagRe, '');
          // 仅当整行原本有标签且剥离后仅剩空白时才清空该行，其余行的缩进与连续空格原样保留
          if (out !== line && !out.trim()) return '';
          return out;
        })
        .join('\n');
      const stripFromMd = txt => {
        const joined = String(txt || '').split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g)
          .map((seg, i) => (i % 2 === 0 ? stripTagOnSegment(seg) : seg)).join('');
        return joined.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
      };

      const allNotes = await idbGetAll('notes');
      const prefix = targetTag + '/';
      const now = Date.now();
      const batchPut = [];
      const updatedNotes = [];

      for (const prev of allNotes) {
        if (!prev || !Array.isArray(prev.tags)) continue;
        if (!prev.tags.some(t => t === targetTag || t.startsWith(prefix))) continue;

        await recordNoteHistoryLocal(prev.id, prev);
        const note = { ...prev };
        const kept = note.tags.filter(t => t !== targetTag && !t.startsWith(prefix));
        const stripped = stripFromMd(note.content || '');
        note.content = (!stripped && (note.content || '').trim()) ? targetTag : stripped;
        note.tags = [...new Set([...kept, ...extractInlineTags(note.content)].filter(Boolean))];
        note.mt = now;
        note.hash = await computeNoteHash(note);
        note.excerpt = makeExcerpt(note.content);
        note.assets = extractAssets(note.content);
        note.charCount = note.content.length;
        batchPut.push([note.id, note]);
        updatedNotes.push(note);
      }

      if (batchPut.length) {
        await idbBulkPut('notes', batchPut, []);
        scheduleStandaloneSync(1800);
      }
      return jsonResp({ ok: true, removedTag: targetTag, updatedCount: updatedNotes.length, updatedNotes });
    }

    if (path === '/api/trash/empty' && method === 'POST') {
      const allNotes = await idbGetAll('notes');
      const trashedIds = allNotes.filter(n => n && n.trashed && n.id).map(n => n.id);
      if (trashedIds.length) {
        const now = Date.now();
        await idbBulkPut('notes', [], trashedIds);
        for (const id of trashedIds) runtime.tombstones[id] = now;
        await persistStandaloneMeta();
        scheduleStandaloneSync(1800);
      }
      return jsonResp({ ok: true, purgedCount: trashedIds.length, purgedIds: trashedIds });
    }

    if (path.startsWith('/api/note/') && path.endsWith('/purge') && method === 'POST') {
      const nid = decodeURIComponent(path.slice('/api/note/'.length, -'/purge'.length));
      await idbDel('notes', nid);
      runtime.tombstones[nid] = Date.now();
      await persistStandaloneMeta();
      scheduleStandaloneSync(1800);
      return jsonResp({ ok: true });
    }

    if (path.startsWith('/api/note/') && path.endsWith('/restore-version') && method === 'POST') {
      const nid = decodeURIComponent(path.slice('/api/note/'.length, -'/restore-version'.length));
      const { versionId } = await bodyObj();
      const hist = (await idbGet('history', nid)) || [];
      const snap = hist.find(x => String(x.versionId) === String(versionId));
      const note = await idbGet('notes', nid);
      if (!snap || !note) return jsonResp({ ok: false, error: '未找到版本' }, 404);
      const now = Date.now();
      if (note.content && note.content !== snap.content) {
        hist.unshift({
          versionId: `${note.mt || now}-${Math.random().toString(16).slice(2, 8)}`,
          mt: note.mt || now,
          title: note.title || '',
          excerpt: makeExcerpt(note.content || '', 100),
          charCount: (note.content || '').length,
          content: note.content || '',
        });
        await idbSet('history', nid, hist.slice(0, 25));
      }
      const prevInline = new Set(extractInlineTags(note.content || ''));
      const keptManual = (note.tags || []).filter(t => !prevInline.has(t));
      note.title = snap.title !== undefined ? snap.title : note.title;
      note.content = snap.content || '';
      note.tags = [...new Set([...keptManual, ...extractInlineTags(note.content)].filter(Boolean))];
      note.mt = now;
      note.hash = await computeNoteHash(note);
      note.excerpt = makeExcerpt(note.content);
      note.assets = extractAssets(note.content);
      note.charCount = note.content.length;
      await idbSet('notes', nid, note);
      scheduleStandaloneSync(1800);
      return jsonResp({ ok: true, note });
    }

    if (path === '/api/folders' && method === 'POST') {
      const body = await bodyObj();
      const act = body.action || 'create';
      const now = Date.now();
      const all = await idbGetAll('folders');
      if (act === 'create' && body.name?.trim()) {
        const fid = `f_${now.toString(16)}_${Math.random().toString(16).slice(2, 6)}`;
        const maxOrd = Math.max(10, ...all.map(x => x.order || 10));
        await idbSet('folders', fid, { id: fid, name: body.name.trim().slice(0, 40), icon: body.icon || '📁', order: maxOrd + 10, mt: now, deleted: false });
      } else if (act === 'rename' && body.id && body.name?.trim()) {
        const f = await idbGet('folders', body.id);
        if (f) { f.name = body.name.trim().slice(0, 40); if (body.icon) f.icon = body.icon; f.mt = now; await idbSet('folders', body.id, f); }
      } else if (act === 'delete' && body.id && body.id !== 'inbox') {
        const f = await idbGet('folders', body.id);
        if (f) { f.deleted = true; f.mt = now; await idbSet('folders', body.id, f); }
      }
      scheduleStandaloneSync(2000);
      const active = (await idbGetAll('folders')).filter(x => x && !x.deleted).sort((a, b) => (a.order || 999) - (b.order || 999));
      return jsonResp({ ok: true, folders: active });
    }

    if (path === '/api/media' && method === 'POST') {
      let blob = options?.body;
      const reqMime = String(options?.headers?.['Content-Type'] || options?.headers?.['content-type'] || blob?.type || 'image/png').split(';')[0].trim().toLowerCase();
      if (!SAFE_MEDIA_MIMES[reqMime]) {
        return jsonResp({ ok: false, error: '不支持的附件媒体格式：' + reqMime }, 415);
      }
      if (!(blob instanceof Blob)) blob = new Blob([blob], { type: reqMime });
      const buf = await blob.arrayBuffer();
      const h = await sha256Hex24Bytes(buf);
      const ext = SAFE_MEDIA_MIMES[reqMime];
      const aname = h + ext;
      const persistAsset = await idbSet('assets', aname, { blob: new Blob([buf], { type: reqMime }), mime: reqMime, size: buf.byteLength, uploaded: false });
      if (!persistAsset.persisted) {
        memDB.assets?.delete(aname);
        return jsonResp({
          ok: false,
          persisted: false,
          ephemeral: true,
          error: '当前浏览器离线数据库不可用，图片与语音附件无法持久保存（刷新页面即会丢失），请恢复浏览器存储权限后再试',
        }, 507);
      }
      if (!(await loadOwnerScope())) {
        const curBound = await loadAuth();
        if (curBound) await saveOwnerScope(computeAuthScopeKey(curBound));
      }
      scheduleStandaloneSync(1500);
      return jsonResp({ ok: true, asset: aname, url: './api/media/' + aname, size: buf.byteLength, persisted: true, storageDriver: persistAsset.backend });
    }

    if (path === '/api/settings' && method === 'POST') {
      const patch = await bodyObj();
      const cur = (await idbGet('kv', 'settings')) || {};
      const next = { ...cur, ...patch };
      await idbSet('kv', 'settings', next);
      return jsonResp({ ok: true, settings: next });
    }

    if (path === '/api/cloud/status') return jsonResp(getStandaloneStatus());
    if (path === '/api/cloud/sync' && method === 'POST') {
      try {
        const r = await syncStandaloneWithDrive({ silent: false });
        return jsonResp({ ...getStandaloneStatus(), ...r }, r.ok === false ? 502 : 200);
      } catch (err) {
        return jsonResp({ ...getStandaloneStatus(), ok: false, error: err.message || String(err) }, 502);
      }
    }

    return jsonResp({ ok: false, error: '离线模式暂不支持此接口' }, 404);
  }

  // 全局自动为同源 /api/ 请求注入 CSRF 防护头，并在手机独立端接管本地 API
  window.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input.url;
    const urlObj = new URL(urlStr, window.location.href);
    if (urlObj.origin === window.location.origin && urlObj.pathname.includes('/api/')) {
      if (IS_CLOUD_STANDALONE && !urlObj.pathname.includes('/api/media/')) {
        return handleStandaloneApi(urlObj, (init.method || 'GET').toUpperCase(), init);
      }
      const hdrs = { ...(init.headers || {}), 'X-JingJi-Client': '1' };
      return rawFetch(input, { ...init, headers: hdrs });
    }
    return rawFetch(input, init);
  };

  if (IS_CLOUD_STANDALONE) {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    window.addEventListener('online', () => {
      hydrateVisibleImages({ retryFailedVisible: true });
      scheduleStandaloneSync(700, { markDirty: false });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        hydrateVisibleImages({ retryFailedVisible: true });
        scheduleStandaloneSync(600, { markDirty: false });
      }
    });
    let _scrollHydrateTimer = null;
    window.addEventListener('scroll', () => {
      clearTimeout(_scrollHydrateTimer);
      _scrollHydrateTimer = setTimeout(() => {
        hydrateVisibleImages({ retryFailedVisible: true });
      }, 260);
    }, { capture: true, passive: true });

    (async () => {
      const hash = window.location.hash || '';
      const mPair = hash.match(/[#&]pair=(J[JD]P1\.[A-Za-z0-9_-]+)/);
      if (mPair) {
        try {
          const parsed = parsePairCode(mPair[1]);
          history.replaceState(null, '', window.location.pathname + window.location.search);
          const swInfo = await inspectAccountSwitchConflict(parsed);
          if (swInfo.conflict) {
            runtime.pendingSwitchAuth = parsed;
            setTimeout(async () => {
              await openModal();
              window.JingJiToast?.show?.(`检测到切换云盘账号，请先确认本机原账号 ${swInfo.localNoteCount} 条笔记的处理方式`, 4500);
            }, 180);
            return;
          }
          await saveAuth(parsed);
          setTimeout(async () => {
            const syncRes = await syncStandaloneWithDrive({ silent: true });
            await window.JingJiApp?.reloadDataSilently?.();
            if (syncRes && syncRes.ok) {
              window.JingJiToast?.show?.('✓ 扫码绑定成功，已同步全部云端笔记！', 3200);
            } else {
              window.JingJiToast?.show?.('扫码授权已绑定，但首次拉取云端笔记未完成：' + (syncRes?.error || runtime.lastError || '请稍后重试同步'), 4200);
            }
          }, 200);
          return;
        } catch { }
      }
      const auth = await loadAuth();
      if (auth) setTimeout(() => syncStandaloneWithDrive({ silent: true }), 300);
    })();
  }

  /* ══════════════════════ 手机离线端纯本地 ZIP 备份打包引擎（零服务端依赖） ══════════════════════ */
  const ZIP_CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32Uint8(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = ZIP_CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  async function deflateRawIfSupported(u8) {
    if (u8.length < 256 || typeof CompressionStream !== 'function') return { data: u8, method: 0 };
    try {
      const cs = new CompressionStream('deflate-raw');
      const stream = new Blob([u8]).stream().pipeThrough(cs);
      const ab = await new Response(stream).arrayBuffer();
      const comp = new Uint8Array(ab);
      if (comp.length > 0 && comp.length < u8.length) return { data: comp, method: 8 };
    } catch { }
    return { data: u8, method: 0 };
  }

  async function buildZipBlobFromEntries(entries) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

    const localParts = [];
    const centralParts = [];
    let offset = 0;
    let count = 0;

    for (const item of entries) {
      const nameBytes = enc.encode(item.name);
      const rawBytes = item.bytes instanceof Uint8Array ? item.bytes : enc.encode(String(item.text || ''));
      const crc = crc32Uint8(rawBytes);
      const { data: compBytes, method } = item.compress ? await deflateRawIfSupported(rawBytes) : { data: rawBytes, method: 0 };

      const lfh = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(lfh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, 0x0800, true);
      ldv.setUint16(8, method, true);
      ldv.setUint16(10, dosTime, true);
      ldv.setUint16(12, dosDate, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, compBytes.length, true);
      ldv.setUint32(22, rawBytes.length, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true);
      lfh.set(nameBytes, 30);

      const cdfh = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(cdfh.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, method, true);
      cdv.setUint16(12, dosTime, true);
      cdv.setUint16(14, dosDate, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, compBytes.length, true);
      cdv.setUint32(24, rawBytes.length, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      cdfh.set(nameBytes, 46);

      localParts.push(lfh, compBytes);
      centralParts.push(cdfh);
      offset += lfh.length + compBytes.length;
      count++;
    }

    const cdSize = centralParts.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, count, true);
    edv.setUint16(10, count, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);
    edv.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
  }

  function fmtLocalDateTime(ms) {
    const d = new Date(normMs(ms) || Date.now());
    const p = v => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function safeSlugFilename(s, limit = 48) {
    const cleaned = String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
    return cleaned.slice(0, limit) || '未命名笔记';
  }

  async function buildStandaloneBackupPayload() {
    await ensureStandaloneMetaLoaded();
    const rawNotes = await idbGetAll('notes');
    const hasReal = rawNotes.some(n => n && !n.isSeed);
    const allNotes = hasReal ? rawNotes.filter(n => n && !n.isSeed) : rawNotes.filter(Boolean);
    const activeNotes = allNotes.filter(n => !n.trashed);
    const folders = await idbGetAll('folders');
    const folderMap = new Map(folders.filter(Boolean).map(f => [f.id, f.name || f.id]));

    const rewriteMedia = (md, prefix) => String(md || '').replace(
      /(?:\.\/|\/)?api\/media\/([a-f0-9]{16,64}\.[a-z0-9]{2,5})/gi,
      (_, aname) => `${prefix}/${aname.toLowerCase()}`
    );

    const zipEntries = [];
    const referencedAssets = new Set();
    const memos = [];

    for (const n of activeNotes) {
      for (const a of extractAssets(n.content || '')) referencedAssets.add(a);
      if (n.kind === 'doc') {
        const folderName = safeSlugFilename(folderMap.get(n.folder || 'inbox') || '收件箱', 32);
        const safeTitle = safeSlugFilename(n.title || '未命名文稿', 48);
        const shortId = String(n.id || 'doc').slice(-6);
        const body = rewriteMedia(n.content || '', '../../assets');
        const head = body.trimStart().startsWith('# ') ? '' : `# ${n.title || safeTitle}\n\n`;
        zipEntries.push({
          name: `文稿/${folderName}/${safeTitle}-${shortId}.md`,
          text: head + body,
          compress: true,
        });
      } else {
        memos.push(n);
      }
    }

    memos.sort((a, b) => normMs(b.ct || b.mt) - normMs(a.ct || a.mt));
    const mlines = ['# 全部速记汇总', ''];
    for (const m of memos) {
      const dt = fmtLocalDateTime(m.ct || m.mt);
      const body = rewriteMedia(m.content || '', './assets').trim();
      mlines.push(`## ${dt}`, '', body, '', '---', '');
    }
    zipEntries.push({ name: '全部速记汇总.md', text: mlines.join('\n'), compress: true });

    zipEntries.push({
      name: 'notes-full-backup.json',
      text: JSON.stringify({
        exportedAt: Date.now(),
        source: 'wunian-mobile-pwa',
        activeCount: activeNotes.length,
        totalCount: allNotes.length,
        folders,
        notes: allNotes,
      }, null, 2),
      compress: true,
    });

    // 优先打包手机端尚未上传云端的新拍照片/录音，其次打包已缓存的本地媒体（控制在 96MB 内存安全预算内）
    const assetRecords = [];
    for (const aname of referencedAssets) {
      const rec = await idbGet('assets', aname).catch(() => null);
      if (rec && rec.blob) assetRecords.push({ aname, rec });
    }
    assetRecords.sort((a, b) => Number(!!a.rec.uploaded) - Number(!!b.rec.uploaded));

    let totalAssetBytes = 0;
    const MAX_ASSET_BYTES = 96 * 1024 * 1024;
    let packedAssets = 0;
    for (const { aname, rec } of assetRecords) {
      const sz = rec.blob.size || 0;
      if (sz <= 0 || (totalAssetBytes + sz > MAX_ASSET_BYTES && rec.uploaded)) continue;
      const ab = await rec.blob.arrayBuffer();
      zipEntries.push({ name: `assets/${aname}`, bytes: new Uint8Array(ab), compress: false });
      totalAssetBytes += sz;
      packedAssets++;
    }

    const blob = await buildZipBlobFromEntries(zipEntries);
    const d = new Date();
    const p = v => String(v).padStart(2, '0');
    const filename = `wunian-notes-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`;
    return { blob, filename, activeCount: activeNotes.length, packedAssets };
  }

  async function exportLocalBackup({ triggerDownload = true } = {}) {
    const res = await buildStandaloneBackupPayload();
    if (triggerDownload) {
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 45000);
    }
    return res;
  }

  /* ══════════════════════ 云同步配置与扫码绑定弹窗 ══════════════════════ */
  async function openModal() {
    const modal = document.getElementById('cloudModal');
    const body = document.getElementById('cloudModalBody');
    if (!modal || !body) return;
    modal.hidden = false;
    body.innerHTML = '<div class="muted" style="padding:1.2em 0">正在读取云同步状态…</div>';
    await renderModalContent(body);
  }

  async function renderModalContent(body) {
    if (IS_CLOUD_STANDALONE) {
      const auth = await loadAuth();
      const st = getStandaloneStatus();
      if (!auth) {
        body.innerHTML = `
          <div class="cloud-card">
            <div class="cloud-badge is-warn">未绑定云盘 · 当前为本机离线模式</div>
            <p class="muted" style="margin:.6em 0 1em;line-height:1.7">
              请打开电脑上的 <b>无念 → ☁ 已同步</b>，用手机相机扫二维码（或粘贴 <code>JJP1.</code> 配对码）即可双向联动：
            </p>
            <textarea id="inpPairCode" class="inp" rows="3" placeholder="在此粘贴 JJP1. 开头的配对码…"></textarea>
            <div style="display:flex;gap:.6em;margin-top:.9em;flex-wrap:wrap">
              <button type="button" class="btn" id="btnBindPair" style="flex:1">立即绑定并同步</button>
              <button type="button" class="btn ghost" id="btnMobileExportLocal">导出本机备份</button>
            </div>
            <div id="pairMsg" class="cloud-msg"></div>
          </div>
        `;
        body.querySelector('#btnMobileExportLocal').onclick = async e => {
          const b = e.currentTarget;
          b.disabled = true; b.textContent = '打包中…';
          try {
            const r = await exportLocalBackup();
            body.querySelector('#pairMsg').textContent = `✓ 已导出本机备份（含 ${r.activeCount} 则笔记）`;
          } finally {
            b.disabled = false; b.textContent = '导出本机备份';
          }
        };
        const renderSwitchDecisionBox = async (parsedCandidate, msgEl) => {
          const sw = await inspectAccountSwitchConflict(parsedCandidate);
          if (!sw.conflict) return false;
          const summaryParts = [];
          if (sw.localNoteCount > 0) summaryParts.push(`<b>${sw.localNoteCount}</b> 条本地笔记`);
          if (sw.unpushedAssetCount > 0) summaryParts.push(`<b>${sw.unpushedAssetCount}</b> 个待上传附件`);
          msgEl.innerHTML = `
            <div class="cloud-err" style="margin-top:.8em;line-height:1.65">
              <b>⚠ 检测到本机存在未确认归属或原账号的离线数据</b><br/>
              当前设备存有 ${summaryParts.join(' 与 ')}。为防止数据误上传至新绑定的云盘目录，请先确认处理方式：
              <div style="display:flex;gap:.55em;margin-top:.75em;flex-wrap:wrap">
                <button type="button" class="btn tiny" id="btnSwitchIsolateClean">清空本机旧数据并纯净接入（推荐）</button>
                <button type="button" class="btn ghost tiny" id="btnSwitchApproveMerge">将本机数据合并上传至此云盘</button>
                <button type="button" class="btn ghost tiny" id="btnSwitchAbort">取消绑定</button>
              </div>
            </div>
          `;
          msgEl.querySelector('#btnSwitchIsolateClean').onclick = async () => {
            msgEl.textContent = '正在清空本机旧账号缓存并同步新账号…';
            try {
              runtime.pendingSwitchAuth = null;
              await wipeLocalLibraryForNewAccount(sw.newScope);
              await saveAuth(parsedCandidate);
              await syncStandaloneWithDrive({ silent: false });
              await window.JingJiApp?.reloadDataSilently?.();
              await renderModalContent(body);
            } catch (err) {
              await clearAuth();
              msgEl.textContent = '❌ ' + (err.message || err);
            }
          };
          msgEl.querySelector('#btnSwitchApproveMerge').onclick = async () => {
            msgEl.textContent = '正在将本机笔记迁移合并至新云盘账号…';
            try {
              runtime.pendingSwitchAuth = null;
              const approved = { ...parsedCandidate, allowCrossAccountMerge: sw.newScope };
              await saveOwnerScope(sw.newScope);
              await saveAuth(approved);
              await syncStandaloneWithDrive({ silent: false });
              await window.JingJiApp?.reloadDataSilently?.();
              await renderModalContent(body);
            } catch (err) {
              await clearAuth();
              msgEl.textContent = '❌ ' + (err.message || err);
            }
          };
          msgEl.querySelector('#btnSwitchAbort').onclick = () => {
            runtime.pendingSwitchAuth = null;
            msgEl.textContent = '已取消切换账号绑定，本机原有笔记未变动。';
          };
          return true;
        };

        if (runtime.pendingSwitchAuth) {
          await renderSwitchDecisionBox(runtime.pendingSwitchAuth, body.querySelector('#pairMsg'));
        }

        body.querySelector('#btnBindPair').onclick = async () => {
          const msgEl = body.querySelector('#pairMsg');
          try {
            const parsed = parsePairCode(body.querySelector('#inpPairCode').value);
            if (await renderSwitchDecisionBox(parsed, msgEl)) {
              return;
            }
            msgEl.textContent = '正在连接 Google 云盘高速拉取笔记库…';
            await saveAuth(parsed);
            await syncStandaloneWithDrive({ silent: false });
            await window.JingJiApp?.reloadDataSilently?.();
            await renderModalContent(body);
          } catch (e) {
            await clearAuth();
            msgEl.textContent = '❌ ' + (e.message || e);
          }
        };
        return;
      }

      body.innerHTML = `
        <div class="cloud-card">
          <div class="cloud-badge is-ok">✓ 已连接 Google 云盘 · 无念同步</div>
          <div class="cloud-kv" style="margin-top:.8em">
            <div><span>绑定账号</span><b>${escHtml(auth.em || 'Google Drive 已授权')}</b></div>
            <div><span>最近同步</span><b>${escHtml(fmtTime(st.lastSyncAt))}</b></div>
            <div><span>云端存量</span><b>${Number(st.syncedNotes || 0)} 条笔记 · ${Number(st.syncedAssets || 0)} 个媒体附件</b></div>
            <div><span>当前状态</span><b>${escHtml(st.phase || '空闲（支持离线速记与按需懒加载看图）')}</b></div>
          </div>
          ${st.lastError ? `<div class="cloud-err">⚠ ${escHtml(st.lastError)}</div>` : ''}
          <div style="display:flex;gap:.6em;margin-top:1.1em;flex-wrap:wrap">
            <button type="button" class="btn" id="btnMobileSyncNow" style="flex:1">${st.syncing ? '同步中…' : '↻ 立即双向同步'}</button>
            <button type="button" class="btn ghost" id="btnMobileExportLocal">导出本机备份</button>
            <button type="button" class="btn ghost" id="btnMobileUnbind">断开绑定</button>
          </div>
          <div id="mobileCloudMsg" class="cloud-msg"></div>
        </div>
      `;
      body.querySelector('#btnMobileExportLocal').onclick = async e => {
        const b = e.currentTarget;
        b.disabled = true; b.textContent = '打包中…';
        try {
          const r = await exportLocalBackup();
          body.querySelector('#mobileCloudMsg').textContent = `✓ 已导出本机备份（含 ${r.activeCount} 则笔记）`;
        } finally {
          b.disabled = false; b.textContent = '导出本机备份';
        }
      };
      body.querySelector('#btnMobileSyncNow').onclick = async () => {
        body.querySelector('#btnMobileSyncNow').textContent = '正在同步…';
        await syncStandaloneWithDrive({ silent: true });
        await renderModalContent(body);
      };
      body.querySelector('#btnMobileUnbind').onclick = async () => {
        if (!confirm('确定断开手机上的云盘连接吗？（本地已缓存笔记仍会保留）')) return;
        await clearAuth();
        await renderModalContent(body);
      };
      return;
    }

    const r = await window.fetch('./api/cloud/status');
    const st = await r.json();
    let pairCode = '';
    if (st.connected) {
      try {
        const pr = await window.fetch('./api/cloud/pair-code');
        const pd = await pr.json();
        if (pd.ok) pairCode = pd.pairCode;
      } catch { }
    }

    body.innerHTML = `
      <div class="cloud-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:.8em;flex-wrap:wrap">
          <span class="cloud-badge ${st.connected ? 'is-ok' : 'is-warn'}">
            ${st.connected ? `✓ 已连接 Google 云盘（${escHtml(st.email || '已授权')}）` : '尚未连接 Google 云盘'}
          </span>
          <span class="muted" style="font-size:.88em">独立目录：<code>${escHtml(st.folderName || '静记同步库')}</code></span>
        </div>

        ${st.connected ? `
          <div class="cloud-kv" style="margin-top:.9em">
            <div><span>最近同步</span><b>${escHtml(fmtTime(st.lastSyncAt))}</b></div>
            <div><span>云端存量</span><b>${Number(st.syncedNotes || 0)} 条笔记 · ${Number(st.syncedAssets || 0)} 个媒体附件</b></div>
            <div><span>同步进度</span><b>${escHtml(st.phase || '冷热分包实时同步已就绪')}</b></div>
          </div>
          ${st.lastError ? `<div class="cloud-err">⚠ ${escHtml(st.lastError)}</div>` : ''}
          <div style="display:flex;gap:.6em;margin-top:1em;flex-wrap:wrap">
            <button type="button" class="btn" id="btnPcSyncNow">${st.syncing ? '正在同步…' : '↻ 立即双向同步'}</button>
            <button type="button" class="btn ghost" id="btnPcBackupNow">🛡 生成本地安全快照</button>
            <button type="button" class="btn ghost" id="btnToggleSnapList">查看本地快照记录 ▾</button>
            <button type="button" class="btn ghost" id="btnScanOrphanMedia">附件体检</button>
            <button type="button" class="btn ghost" id="btnPcDisconnect">断开账号</button>
          </div>
          <div id="pcSnapListBox" class="snap-list-box" hidden></div>
          <div id="pcOrphanMediaBox" class="snap-list-box" hidden></div>
          <p class="muted" style="font-size:.8em;margin:.75em 0 0;line-height:1.6">
            快照说明：本地自动快照（启动及后台每 12 小时巡检）保存全部笔记正文、标签、文件夹与删除记录以供秒级回档；如需连同图片/语音原件完整打包归档，请使用左下角「导出备份」。本机「断开账号」会同步擦除本地配置与备份中的令牌（如需全局吊销授权可前往 Google 账号安全中心）。
          </p>
        ` : `
          <p class="muted" style="margin:.8em 0;line-height:1.7">
            采用零服务器 Google Drive 冷热分包架构，在云盘建立全新独立的 <b>「静记同步库」</b>，与静读书库完全隔离。
          </p>
          <div style="display:flex;gap:.6em;flex-wrap:wrap">
            ${st.canImportJingdu ? `<button type="button" class="btn" id="btnImportJingdu">⚡ 一键复用本机「静读」云盘授权</button>` : ''}
            ${st.configured ? `<button type="button" class="btn ghost" id="btnStartOAuth">重新浏览器授权连接</button>` : ''}
            <button type="button" class="btn ghost" id="btnPcBackupNow">🛡 生成本地安全快照</button>
            <button type="button" class="btn ghost" id="btnToggleSnapList">查看本地快照记录 ▾</button>
            <button type="button" class="btn ghost" id="btnScanOrphanMedia">附件体检</button>
          </div>
          <div id="pcSnapListBox" class="snap-list-box" hidden></div>
          <div id="pcOrphanMediaBox" class="snap-list-box" hidden></div>
          <p class="muted" style="font-size:.8em;margin:.75em 0 0;line-height:1.6">
            快照说明：本地自动快照保存全部笔记正文、标签、文件夹与删除记录；完整图文归档请使用左下角「导出备份」。
          </p>
        `}
      </div>

      ${st.connected ? `
      <div class="cloud-card" style="margin-top:1em">
        <h4 style="margin:0 0 .5em">📱 手机扫码一键免粘贴绑定（独立离线 PWA）</h4>
        <div class="cloud-qr-grid">
          ${(st.pwaUrl && pairCode && window.JingJiQR) ? `
            <div class="cloud-qr-box" title="用 iPhone 相机直接扫码即可自动绑定并同步">
              ${window.JingJiQR.toSvg(st.pwaUrl.replace(/#.*$/, '') + '#pair=' + pairCode)}
              <div class="muted" style="font-size:.76em;text-align:center;margin-top:.35em">手机相机扫码秒连</div>
            </div>
          ` : ''}
          <div style="flex:1;min-width:210px">
            <p class="muted" style="margin:0 0 .7em;font-size:.9em;line-height:1.6">
              手机相机扫左侧二维码 → 自动秒拉全量压缩笔记库 → 点浏览器分享<b>「添加到主屏幕」</b>即可离线使用：
            </p>
            <div class="cloud-pair-row">
              <input class="inp tiny" readonly value="${escHtml(st.pwaUrl || '尚未发布到 GitHub Pages')}" id="inpPwaUrlShow"/>
              ${st.pwaUrl ? `<button type="button" class="btn ghost tiny" id="btnCopyPwaUrl">复制网址</button>` : ''}
              <button type="button" class="btn ghost tiny" id="btnPublishPwa">🚀 更新站点</button>
            </div>
            <div class="cloud-pair-row" style="margin-top:.55em">
              <button type="button" class="btn tiny" id="btnCopyPairCode">📋 复制手动配对码</button>
              <a class="btn ghost tiny" href="./api/cloud/pwa-bundle" download="wunian-mobile-pwa.zip" style="text-decoration:none">下载站点 ZIP</a>
            </div>
            <p class="muted" style="font-size:.78em;margin:.6em 0 0;line-height:1.55">
              安全提示：配对码与二维码内含云盘专用目录长期授权凭据，请勿公开分享截图。
            </p>
          </div>
        </div>
        <div id="pcCloudActionMsg" class="cloud-msg"></div>
      </div>
      ` : ''}
    `;

    const msgBox = body.querySelector('#pcCloudActionMsg');
    const setMsg = t => { if (msgBox) msgBox.textContent = t; };

    const btnImp = body.querySelector('#btnImportJingdu');
    if (btnImp) {
      btnImp.onclick = async () => {
        btnImp.disabled = true; btnImp.textContent = '正在接入静记同步库…';
        const resp = await window.fetch('./api/cloud/import-jingdu', { method: 'POST', body: '{}' });
        const d = await resp.json();
        if (!d.ok) alert(d.error || '接入失败');
        await window.JingJiApp?.reloadDataSilently?.();
        await renderModalContent(body);
      };
    }

    const btnSync = body.querySelector('#btnPcSyncNow');
    if (btnSync) {
      btnSync.onclick = async () => {
        btnSync.disabled = true; btnSync.textContent = '正在同步…';
        await window.fetch('./api/cloud/sync', { method: 'POST', body: '{}' });
        await window.JingJiApp?.reloadDataSilently?.();
        await renderModalContent(body);
      };
    }

    const snapBox = body.querySelector('#pcSnapListBox');
    const btnToggleSnaps = body.querySelector('#btnToggleSnapList');

    const loadAndRenderSnapshots = async () => {
      if (!snapBox) return;
      snapBox.innerHTML = '<div class="muted" style="padding:.4em 0">正在读取本地快照列表…</div>';
      try {
        const sr = await window.fetch('./api/backups');
        const sd = await sr.json();
        const items = sd.items || [];
        if (!items.length) {
          snapBox.innerHTML = '<div class="muted" style="padding:.4em 0">暂无本地快照记录，点击上方「生成本地安全快照」即可创建。</div>';
          return;
        }
        snapBox.innerHTML = items.map(it => {
          const sizeStr = it.sizeKB >= 1024 ? `${(it.sizeKB / 1024).toFixed(2)} MB` : `${it.sizeKB} KB`;
          return `
            <div class="snap-item-row">
              <div class="snap-item-meta">
                <span class="snap-item-name">${escHtml(fmtTime(it.createdAt))} · ${Number(it.activeCount || 0)} 条活跃笔记</span>
                <span class="snap-item-sub">${escHtml(it.filename)} · ${escHtml(sizeStr)}</span>
              </div>
              <button type="button" class="btn ghost tiny" data-restore-snap="${escHtml(it.filename)}">回档恢复</button>
            </div>
          `;
        }).join('');

        snapBox.querySelectorAll('[data-restore-snap]').forEach(rBtn => {
          rBtn.onclick = async () => {
            const fname = rBtn.getAttribute('data-restore-snap');
            if (!confirm(`确认将本地笔记库回档至快照「${fname}」吗？\n\n（安全保护：回档前系统会自动先生成一份当前防悔快照；该快照之后新增的条目也将同步从云端移除）`)) return;
            rBtn.disabled = true;
            rBtn.textContent = '回档中…';
            try {
              const rr = await window.fetch('./api/backups/restore', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename: fname }),
              });
              const rd = await rr.json();
              if (!rd.ok) throw new Error(rd.error || '回档失败');
              await window.JingJiApp?.reloadDataSilently?.();
              await loadAndRenderSnapshots();
              const extraPurged = rd.purgedPostSnapshotNotes ? `，同步清理快照后新增 ${rd.purgedPostSnapshotNotes} 条` : '';
              window.JingJiToast?.show?.(`✓ 已成功回档（共恢复 ${rd.restoredNotes} 条活跃笔记${extraPurged}）`, 3400);
            } catch (err) {
              alert('快照回档失败：' + (err.message || err));
              rBtn.disabled = false;
              rBtn.textContent = '回档恢复';
            }
          };
        });
      } catch (e) {
        snapBox.innerHTML = `<div class="cloud-err">读取快照列表失败：${escHtml(e.message || e)}</div>`;
      }
    };

    if (btnToggleSnaps && snapBox) {
      btnToggleSnaps.onclick = async () => {
        const willShow = snapBox.hidden;
        snapBox.hidden = !willShow;
        btnToggleSnaps.textContent = willShow ? '收起本地快照记录 ▴' : '查看本地快照记录 ▾';
        if (willShow) await loadAndRenderSnapshots();
      };
    }

    const orphanBox = body.querySelector('#pcOrphanMediaBox');
    const btnScanOrphans = body.querySelector('#btnScanOrphanMedia');
    const runOrphanScanUI = async () => {
      if (!orphanBox) return;
      orphanBox.hidden = false;
      orphanBox.innerHTML = '<div class="muted" style="padding:.35em 0">正在核对全部笔记、废纸篓与历史版本引用…</div>';
      try {
        const or = await window.fetch('./api/media/orphans');
        const od = await or.json();
        if (!od.ok) throw new Error(od.error || '扫描失败');
        const recentHint = od.protectedRecentCount ? `（另有 ${od.protectedRecentCount} 个近 7 天新附件自动处于保护期）` : '';
        if (!od.orphanCount) {
          orphanBox.innerHTML = `<div class="muted" style="padding:.35em .2em;line-height:1.6">✓ 附件库非常干净：共 <b>${od.totalMediaCount}</b> 个图片/语音均被正常引用${recentHint}，无需清理。</div>`;
          return;
        }
        const sizeLabel = od.orphanSizeKB >= 1024 ? `${(od.orphanSizeKB / 1024).toFixed(2)} MB` : `${od.orphanSizeKB} KB`;
        orphanBox.innerHTML = `
          <div class="snap-item-row">
            <div class="snap-item-meta">
              <span class="snap-item-name">发现 ${od.orphanCount} 个未引用孤儿附件（共 ${escHtml(sizeLabel)}）</span>
              <span class="snap-item-sub">已排除近 7 天新文件、废纸篓及全部历史版本引用 · 清理后仍保留在本地回收站 90 天</span>
            </div>
            <button type="button" class="btn ghost tiny" id="btnCleanOrphanMediaNow">一键清理</button>
          </div>
        `;
        orphanBox.querySelector('#btnCleanOrphanMediaNow').onclick = async e => {
          const cb = e.currentTarget;
          cb.disabled = true;
          cb.textContent = '清理中…';
          try {
            const cr = await window.fetch('./api/media/cleanup-orphans', { method: 'POST', body: '{}' });
            const cd = await cr.json();
            if (!cd.ok) throw new Error(cd.error || '清理失败');
            await runOrphanScanUI();
            window.JingJiToast?.show?.(`✓ 已安全清理 ${cd.cleanedCount} 个孤儿附件`, 2800);
          } catch (err) {
            alert('清理未引用附件失败：' + (err.message || err));
            cb.disabled = false;
            cb.textContent = '一键清理';
          }
        };
      } catch (e) {
        orphanBox.innerHTML = `<div class="cloud-err">附件体检失败：${escHtml(e.message || e)}</div>`;
      }
    };
    if (btnScanOrphans && orphanBox) {
      btnScanOrphans.onclick = async () => {
        if (!orphanBox.hidden) {
          orphanBox.hidden = true;
          return;
        }
        await runOrphanScanUI();
      };
    }

    const btnBak = body.querySelector('#btnPcBackupNow');
    if (btnBak) {
      btnBak.onclick = async () => {
        const resp = await window.fetch('./api/backup-now', { method: 'POST', body: '{}' });
        const d = await resp.json();
        if (d.ok) {
          setMsg(`✓ 已在本地「备份/」目录生成防缩水快照（共保留 ${d.backupCount} 份）`);
          if (snapBox && !snapBox.hidden) await loadAndRenderSnapshots();
        }
      };
    }

    const btnDisc = body.querySelector('#btnPcDisconnect');
    if (btnDisc) {
      btnDisc.onclick = async () => {
        if (!confirm('确定断开 Google 云盘连接吗？（本地笔记与快照不受影响）')) return;
        await window.fetch('./api/cloud/disconnect', { method: 'POST', body: '{}' });
        await renderModalContent(body);
      };
    }

    const copySafe = async txt => {
      if (navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(txt); return; } catch { }
      }
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } finally { ta.remove(); }
    };

    const btnCopyUrl = body.querySelector('#btnCopyPwaUrl');
    if (btnCopyUrl) btnCopyUrl.onclick = async () => { await copySafe(st.pwaUrl); setMsg('✓ 手机端网址已复制'); };

    const btnCopyPair = body.querySelector('#btnCopyPairCode');
    if (btnCopyPair) btnCopyPair.onclick = async () => { await copySafe(pairCode); setMsg('✓ 配对码已复制'); };

    const btnPub = body.querySelector('#btnPublishPwa');
    if (btnPub) {
      btnPub.onclick = async () => {
        btnPub.disabled = true; btnPub.textContent = '推送中…';
        setMsg('正在打包静态壳并推送到 GitHub Pages…');
        const resp = await window.fetch('./api/cloud/publish-pwa', { method: 'POST', body: '{}' });
        const d = await resp.json();
        if (d.ok) {
          setMsg(`✓ 已发布至 ${d.pagesUrl}`);
          await renderModalContent(body);
        } else if (d.pending) {
          btnPub.disabled = false; btnPub.textContent = '🚀 更新站点';
          setMsg('⏳ ' + (d.error || '代码已推送，GitHub Pages 正在后台构建部署中'));
        } else {
          btnPub.disabled = false; btnPub.textContent = '🚀 更新站点';
          setMsg('❌ 发布失败：' + (d.error || '请检查网络'));
        }
      };
    }
  }

  return {
    isStandalone: IS_CLOUD_STANDALONE,
    openModal,
    exportLocalBackup,
    syncNow: () => IS_CLOUD_STANDALONE ? syncStandaloneWithDrive({ silent: false, probeOnlyIfClean: false }) : window.fetch('./api/cloud/sync', { method: 'POST', body: '{}' }).then(r => r.json()),
    hydrateVisibleImages,
    peekCachedMediaUrl,
    resolveMediaUrl,
    fmtTime,
  };
})();
