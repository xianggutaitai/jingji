/* ══════════════ 静记 · 云端双向同步与手机独立离线引擎 (cloud.js) ══════════════
 * 双模合一：
 * 1. 电脑端模式（连本地 server.py）：提供「☁ 云同步与手机联动」面板、一键复用静读授权、
 *    实时双向同步状态、复制手机配对码（JJP1）、一键发布更新 GitHub Pages 手机端。
 * 2. 手机端独立 PWA 模式（JINGJI_CLOUD_ONLY）：完全脱离电脑运行，由 IndexedDB 承载全部速记、
 *    长文、文件夹、历史版本与离线图片，直接通过 Google Drive REST API v3 进行三路无冲突合并。
 */
'use strict';

const IS_CLOUD_STANDALONE = !!window.JINGJI_CLOUD_ONLY ||
  document.querySelector('meta[name="jingji-cloud-only"]')?.content === '1';

window.JingJiCloud = (() => {
  const DB_NAME = 'jingji-cloud-v1';
  const DB_VERSION = 1;
  const AUTH_LS_KEY = 'jingji.cloud.auth.v1';
  const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
  const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
  const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
  const INLINE_CONTENT_LIMIT = 6144;

  const DEFAULT_FOLDERS = [
    { id: 'inbox', name: '收件箱', icon: '📥', order: 10, mt: 1000, deleted: false },
    { id: 'reading', name: '读书与思考', icon: '📖', order: 20, mt: 1000, deleted: false },
    { id: 'invest', name: '投资与研究', icon: '📈', order: 30, mt: 1000, deleted: false },
    { id: 'life', name: '日常与灵感', icon: '🌿', order: 40, mt: 1000, deleted: false },
  ];

  const rawFetch = window.fetch.bind(window);
  let dbInst = null;
  let useMem = false;
  const memDB = {
    kv: new Map(), notes: new Map(), folders: new Map(), assets: new Map(), history: new Map()
  };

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

  /* ══════════════════════ IndexedDB 层 ══════════════════════ */
  function openDB() {
    if (useMem) return Promise.resolve(null);
    if (dbInst) return dbInst;
    if (typeof indexedDB === 'undefined') {
      useMem = true;
      return Promise.resolve(null);
    }
    dbInst = new Promise(resolve => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; useMem = true; dbInst = null; resolve(null); }
      }, 2500);
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const s of ['kv', 'notes', 'folders', 'assets', 'history']) {
            if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
          }
        };
        req.onsuccess = () => {
          clearTimeout(timer);
          if (!settled) { settled = true; resolve(req.result); }
        };
        req.onerror = req.onblocked = () => {
          clearTimeout(timer);
          if (!settled) { settled = true; useMem = true; dbInst = null; resolve(null); }
        };
      } catch {
        clearTimeout(timer);
        settled = true; useMem = true; dbInst = null; resolve(null);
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
    memDB[store]?.set(key, val);
    const db = await openDB();
    if (!db) return;
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }

  async function idbDel(store, key) {
    memDB[store]?.delete(key);
    const db = await openDB();
    if (!db) return;
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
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

  /* ══════════════════════ 与后端严格同口径的哈希与解析 ══════════════════════ */
  async function sha256Hex24Bytes(buffer) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  }

  async function sha256Hex24Str(str) {
    return sha256Hex24Bytes(new TextEncoder().encode(str));
  }

  function extractInlineTags(mdText) {
    let clean = String(mdText || '')
      .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
      .replace(/`[^`\n]+`/g, ' ')
      .replace(/\]\([^)\n]+\)/g, ']()');
    const re = /(?:^|(?<=[\s，。；：！？、（）()\[\]>*]))#([^\s#，。；：！？、（）()\[\]<>`"'.,;!?]{1,40})/g;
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
    const clean = String(mdText || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`\n]+`/g, ' ');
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
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[#*>`~_\-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit);
  }

  async function computeNoteHash(note) {
    const tags = [...new Set((note.tags || []).map(t => String(t).trim()).filter(Boolean))].sort();
    const sortedObj = {
      content: String(note.content || ''),
      folder: String(note.folder || 'inbox'),
      kind: note.kind === 'doc' ? 'doc' : 'memo',
      pinned: !!note.pinned,
      tags,
      title: String(note.title || ''),
      trashed: !!note.trashed,
    };
    return sha256Hex24Str(JSON.stringify(sortedObj));
  }

  /* ══════════════════════ 手机独立端运行时与 Google Drive 直连 ══════════════════════ */
  const runtime = {
    auth: null,
    syncing: false,
    phase: '',
    lastSyncAt: 0,
    lastError: '',
    syncedNotes: 0,
    syncedAssets: 0,
    baseHashes: {},
    tombstones: {},
    remoteAssetsIndex: {},
    syncTimer: null,
    rerunRequested: false,
    bootstrapped: false,
  };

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
      throw new Error('配对码格式无效，请在电脑端静记「☁ 云同步」中重新复制');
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
    runtime.auth = a;
    try { localStorage.setItem(AUTH_LS_KEY, JSON.stringify(a)); } catch { }
    await idbSet('kv', 'auth', a).catch(() => {});
    try { navigator.storage?.persist?.(); } catch { }
  }

  async function clearAuth() {
    runtime.auth = null;
    try { localStorage.removeItem(AUTH_LS_KEY); } catch { }
    await idbDel('kv', 'auth').catch(() => {});
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await rawFetch(url, { ...options, signal: ac.signal });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        throw new Error('连接 Google 云盘超时（请确认手机网络/代理可访问 Google）');
      }
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  async function getAccessToken(force = false) {
    const auth = await loadAuth();
    if (!auth) throw new Error('尚未绑定 Google 云盘');
    const now = Date.now();
    if (!force && auth.accessToken && auth.expiresAt && auth.expiresAt - now > 90000) {
      return auth.accessToken;
    }
    const body = new URLSearchParams({
      client_id: auth.cid,
      client_secret: auth.cs,
      refresh_token: auth.rt,
      grant_type: 'refresh_token',
    });
    const resp = await fetchWithTimeout(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }, 12000);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) {
      throw new Error(data.error_description || data.error || ('刷新访问令牌失败 HTTP ' + resp.status));
    }
    auth.accessToken = data.access_token;
    auth.expiresAt = Date.now() + Number(data.expires_in || 3500) * 1000;
    if (data.refresh_token) auth.rt = data.refresh_token;
    await saveAuth(auth);
    return auth.accessToken;
  }

  async function driveFetch(url, options = {}, retry = true, timeoutMs = 20000) {
    const tok = await getAccessToken(false);
    const headers = { ...(options.headers || {}), Authorization: 'Bearer ' + tok };
    const resp = await fetchWithTimeout(url, { ...options, headers }, timeoutMs);
    if (resp.status === 401 && retry) {
      const fresh = await getAccessToken(true);
      return fetchWithTimeout(url, { ...options, headers: { ...(options.headers || {}), Authorization: 'Bearer ' + fresh } }, timeoutMs);
    }
    return resp;
  }

  async function driveListFolder(folderId) {
    const map = new Map();
    let pageToken = '';
    while (true) {
      const params = new URLSearchParams({
        q: `'${folderId}' in parents and trashed=false`,
        spaces: 'drive',
        fields: 'nextPageToken,files(id,name,size,md5Checksum,modifiedTime)',
        pageSize: '1000',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const r = await driveFetch(`${DRIVE_API_BASE}/files?${params}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d?.error?.message || '读取云盘目录失败');
      for (const f of (d.files || [])) {
        const prev = map.get(f.name);
        if (!prev || (f.modifiedTime || '') >= (prev.modifiedTime || '')) map.set(f.name, f);
      }
      if (!d.nextPageToken) break;
      pageToken = d.nextPageToken;
    }
    return map;
  }

  async function driveDownloadJson(fileId) {
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`);
    if (!r.ok) throw new Error('下载云盘数据失败 HTTP ' + r.status);
    return r.json();
  }

  async function driveDownloadBlob(fileId) {
    const r = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {}, true, 60000);
    if (!r.ok) throw new Error('下载云盘图片失败 HTTP ' + r.status);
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

  async function ensureStandaloneMetaLoaded() {
    if (runtime.bootstrapped) return;
    const meta = await idbGet('kv', 'syncMeta').catch(() => null);
    if (meta) {
      runtime.baseHashes = meta.baseHashes || {};
      runtime.tombstones = meta.tombstones || {};
      runtime.remoteAssetsIndex = meta.remoteAssetsIndex || {};
      runtime.lastSyncAt = meta.lastSyncAt || 0;
      runtime.syncedNotes = meta.syncedNotes || 0;
      runtime.syncedAssets = meta.syncedAssets || 0;
    }
    const existingFolders = await idbGetAll('folders').catch(() => []);
    if (!existingFolders.length) {
      for (const f of DEFAULT_FOLDERS) await idbSet('folders', f.id, f);
    }
    runtime.bootstrapped = true;
  }

  async function persistStandaloneMeta() {
    await idbSet('kv', 'syncMeta', {
      baseHashes: runtime.baseHashes,
      tombstones: runtime.tombstones,
      remoteAssetsIndex: runtime.remoteAssetsIndex,
      lastSyncAt: runtime.lastSyncAt,
      syncedNotes: runtime.syncedNotes,
      syncedAssets: runtime.syncedAssets,
    });
  }

  async function buildStandaloneIndexEntry(note, fileId = '') {
    const content = String(note.content || '');
    const byteLen = new TextEncoder().encode(content).byteLength;
    const hash = await computeNoteHash(note);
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
    if (byteLen <= INLINE_CONTENT_LIMIT) entry.inlineContent = content;
    else entry.fileId = fileId;
    return { entry, isLarge: byteLen > INLINE_CONTENT_LIMIT };
  }

  async function fetchRemoteNoteFull(nid, rEntry, filesMap) {
    let content = '';
    if ('inlineContent' in rEntry && rEntry.inlineContent !== undefined && rEntry.inlineContent !== null) {
      content = String(rEntry.inlineContent || '');
    } else {
      const fid = rEntry.fileId || filesMap.get(`note.${nid}.json`)?.id || '';
      if (fid) {
        const doc = await driveDownloadJson(fid).catch(() => ({}));
        content = String(doc.content || '');
      }
    }
    return {
      id: nid,
      kind: rEntry.kind === 'doc' ? 'doc' : 'memo',
      title: String(rEntry.title || ''),
      content,
      folder: String(rEntry.folder || 'inbox'),
      tags: Array.isArray(rEntry.tags) ? rEntry.tags : [],
      pinned: !!rEntry.pinned,
      pinnedAt: normMs(rEntry.pinnedAt),
      trashed: !!rEntry.trashed,
      trashedAt: normMs(rEntry.trashedAt),
      ct: normMs(rEntry.ct) || normMs(rEntry.mt) || Date.now(),
      mt: normMs(rEntry.mt) || Date.now(),
      hash: rEntry.hash || '',
      excerpt: makeExcerpt(content),
      assets: extractAssets(content),
      charCount: content.length,
    };
  }

  async function hydrateVisibleImages() {
    const imgs = document.querySelectorAll('img[data-asset]');
    for (const img of imgs) {
      if (img.dataset.hydrated === '1' && img.complete && img.naturalWidth > 0) continue;
      const aname = (img.dataset.asset || '').toLowerCase();
      if (!aname) continue;
      let rec = await idbGet('assets', aname).catch(() => null);
      if (!rec && IS_CLOUD_STANDALONE && runtime.remoteAssetsIndex[aname]?.fileId && runtime.auth) {
        try {
          const blob = await driveDownloadBlob(runtime.remoteAssetsIndex[aname].fileId);
          rec = { blob, mime: blob.type || 'image/png', size: blob.size, uploaded: true };
          await idbSet('assets', aname, rec);
        } catch { }
      }
      if (rec && rec.blob && (!navigator.serviceWorker?.controller || img.naturalWidth === 0)) {
        img.src = URL.createObjectURL(rec.blob);
        img.dataset.hydrated = '1';
      }
    }
  }

  async function syncStandaloneWithDrive({ silent = false } = {}) {
    await ensureStandaloneMetaLoaded();
    const auth = await loadAuth();
    if (!auth) return { ok: false, reason: '尚未连接 Google 云盘' };
    if (runtime.syncing) {
      runtime.rerunRequested = true;
      return { ok: true, queued: true };
    }

    runtime.syncing = true;
    runtime.lastError = '';
    const notifyUI = msg => {
      runtime.phase = msg;
      window.JingJiApp?.onCloudStateChanged?.(getStandaloneStatus());
    };

    try {
      do {
        runtime.rerunRequested = false;
        notifyUI('正在连接 Google 云盘…');
        const filesMap = await driveListFolder(auth.fid);
        const stateFile = filesMap.get('state.json');
        const remoteState = stateFile ? await driveDownloadJson(stateFile.id).catch(() => ({})) : {};

        // 1. 双向同步图片资源
        const remoteAssetsIdx = { ...(remoteState.assetsIndex || {}) };
        for (const [fname, fmeta] of filesMap.entries()) {
          if (fname.startsWith('asset.')) {
            const aname = fname.slice(6).toLowerCase();
            if (aname && !remoteAssetsIdx[aname]) {
              remoteAssetsIdx[aname] = { fileId: fmeta.id, size: Number(fmeta.size || 0) };
            }
          }
        }

        const localAssetKeys = await idbGetAllKeys('assets');
        for (const aname of localAssetKeys) {
          const rec = await idbGet('assets', aname);
          if (rec && rec.blob && !remoteAssetsIdx[aname]) {
            notifyUI('正在上传手机新图片…');
            const existingAsset = filesMap.get('asset.' + aname);
            const up = await driveUploadMultipart(
              auth.fid, 'asset.' + aname, rec.blob, rec.mime || 'image/png', existingAsset?.id
            );
            filesMap.set('asset.' + aname, up);
            remoteAssetsIdx[aname] = { fileId: up.id, size: rec.blob.size, mime: rec.mime || 'image/png', uploadedAt: Date.now() };
            rec.uploaded = true;
            await idbSet('assets', aname, rec);
          }
        }
        runtime.remoteAssetsIndex = remoteAssetsIdx;

        // 2. 合并文件夹
        const localFolders = await idbGetAll('folders');
        const lFolderMap = new Map(localFolders.map(f => [f.id, f]));
        const rFoldersObj = remoteState.folders || {};
        const mergedFolders = {};
        const allFids = new Set([...lFolderMap.keys(), ...Object.keys(rFoldersObj)]);
        for (const fid of allFids) {
          const lf = lFolderMap.get(fid);
          const rf = rFoldersObj[fid];
          if (lf && rf) {
            mergedFolders[fid] = normMs(rf.mt) > normMs(lf.mt) ? rf : lf;
          } else {
            mergedFolders[fid] = rf || lf;
          }
          await idbSet('folders', fid, mergedFolders[fid]);
        }

        // 3. 合并删除墓碑
        const cutoff = Date.now() - 90 * 86400 * 1000;
        const rTombs = remoteState.deletedNotes || {};
        const mergedTombs = {};
        for (const nid of new Set([...Object.keys(runtime.tombstones), ...Object.keys(rTombs)])) {
          const t = Math.max(normMs(runtime.tombstones[nid]), normMs(rTombs[nid]));
          if (t > cutoff) mergedTombs[nid] = t;
        }
        runtime.tombstones = mergedTombs;

        // 4. 三路无冲突合并笔记
        notifyUI('正在合并双端速记与文稿…');
        const localNotesArr = await idbGetAll('notes');
        // 若云盘已有真实笔记且本机仅有初始欢迎种子（未改过），自动让位免得重复上传欢迎贴
        const remoteNotesIdx = { ...(remoteState.notesIndex || {}) };
        if (Object.keys(remoteNotesIdx).length > 0) {
          for (const seedId of ['n_welcome_memo', 'n_welcome_doc']) {
            if (!remoteNotesIdx[seedId] && !runtime.baseHashes[seedId]) {
              const locSeed = localNotesArr.find(x => x.id === seedId);
              if (locSeed && locSeed.isSeed) {
                await idbDel('notes', seedId);
              }
            }
          }
        }

        const freshLocalNotes = await idbGetAll('notes');
        const lNoteMap = new Map(freshLocalNotes.map(n => [n.id, n]));
        const allNids = [...new Set([...lNoteMap.keys(), ...Object.keys(remoteNotesIdx)])].sort();
        const finalNotesIdx = {};
        const newBaseHashes = {};
        const conflictExtras = [];
        let changedLocally = false;

        for (const nid of allNids) {
          const lnote = lNoteMap.get(nid);
          const rentry = remoteNotesIdx[nid];
          const tombMs = mergedTombs[nid] || 0;
          const latestMt = Math.max(lnote ? normMs(lnote.mt) : 0, rentry ? normMs(rentry.mt) : 0);

          if (tombMs && tombMs >= latestMt) {
            if (lnote) { await idbDel('notes', nid); changedLocally = true; }
            continue;
          }

          const baseH = runtime.baseHashes[nid] || '';
          let chosen = null;
          let needPush = false;

          if (lnote && !rentry) {
            chosen = lnote;
            needPush = true;
          } else if (rentry && !lnote) {
            chosen = await fetchRemoteNoteFull(nid, rentry, filesMap);
            await idbSet('notes', nid, chosen);
            changedLocally = true;
          } else {
            const lh = await computeNoteHash(lnote);
            const rh = rentry.hash || '';
            if (lh === rh) {
              chosen = normMs(lnote.mt) >= normMs(rentry.mt) ? lnote : await fetchRemoteNoteFull(nid, rentry, filesMap);
            } else if (lh === baseH && rh !== baseH) {
              chosen = await fetchRemoteNoteFull(nid, rentry, filesMap);
              await idbSet('notes', nid, chosen);
              changedLocally = true;
            } else if (rh === baseH && lh !== baseH) {
              chosen = lnote;
              needPush = true;
            } else {
              const rfull = await fetchRemoteNoteFull(nid, rentry, filesMap);
              if ((lnote.content || '').trim() === (rfull.content || '').trim() && (lnote.title || '').trim() === (rfull.title || '').trim()) {
                chosen = { ...(normMs(rfull.mt) >= normMs(lnote.mt) ? rfull : lnote) };
                chosen.tags = [...new Set([...(lnote.tags || []), ...(rfull.tags || [])])].sort();
                chosen.mt = Math.max(normMs(lnote.mt), normMs(rfull.mt)) + 1;
                await idbSet('notes', nid, chosen);
                changedLocally = true;
                needPush = true;
              } else {
                const rNewer = normMs(rfull.mt) > normMs(lnote.mt);
                const winner = rNewer ? rfull : lnote;
                const loser = rNewer ? lnote : rfull;
                const fromLabel = rNewer ? '手机端离线版' : '电脑端离线版';
                await idbSet('notes', nid, winner);
                const cfId = `${nid}_cf_${Math.random().toString(16).slice(2, 8)}`;
                const cfTitle = `⚡ [冲突副本·${fromLabel}] ${loser.title || '速记'}`;
                const cfNote = {
                  ...loser,
                  id: cfId,
                  title: loser.kind === 'doc' ? cfTitle : '',
                  content: loser.kind === 'doc' ? loser.content : `> ${cfTitle}\n\n${loser.content || ''}`,
                  tags: [...new Set([...(loser.tags || []), '冲突副本'])],
                  pinned: false,
                  mt: Date.now(),
                };
                await idbSet('notes', cfId, cfNote);
                conflictExtras.push(cfNote);
                chosen = winner;
                changedLocally = true;
                needPush = true;
              }
            }
          }

          const existingRf = filesMap.get(`note.${nid}.json`);
          const { entry, isLarge } = await buildStandaloneIndexEntry(chosen, existingRf?.id || rentry?.fileId || '');
          if (isLarge && (needPush || !entry.fileId)) {
            const up = await driveUploadMultipart(
              auth.fid, `note.${nid}.json`,
              JSON.stringify({ id: chosen.id, title: chosen.title || '', content: chosen.content || '', mt: normMs(chosen.mt), hash: entry.hash }),
              'application/json; charset=utf-8',
              existingRf?.id
            );
            filesMap.set(`note.${nid}.json`, up);
            entry.fileId = up.id;
          }
          finalNotesIdx[nid] = entry;
          newBaseHashes[nid] = entry.hash;
        }

        for (const cf of conflictExtras) {
          const { entry, isLarge } = await buildStandaloneIndexEntry(cf);
          if (isLarge) {
            const up = await driveUploadMultipart(
              auth.fid, `note.${cf.id}.json`,
              JSON.stringify({ id: cf.id, title: cf.title || '', content: cf.content || '', mt: cf.mt, hash: entry.hash }),
              'application/json; charset=utf-8'
            );
            entry.fileId = up.id;
          }
          finalNotesIdx[cf.id] = entry;
          newBaseHashes[cf.id] = entry.hash;
        }

        // 5. 预缓存活跃笔记中引用的中小型图片至 IndexedDB，保证手机飞行模式也能离线看图
        const localAssetSet = new Set(await idbGetAllKeys('assets'));
        const neededAssets = new Set();
        for (const entry of Object.values(finalNotesIdx)) {
          if (entry.trashed) continue;
          for (const a of (entry.assets || [])) {
            if (!localAssetSet.has(a) && remoteAssetsIdx[a]?.fileId && Number(remoteAssetsIdx[a]?.size || 0) <= 6 * 1024 * 1024) {
              neededAssets.add(a);
            }
          }
        }
        let dlIdx = 0;
        for (const aname of neededAssets) {
          dlIdx++;
          notifyUI(`正在离线缓存图片 (${dlIdx}/${neededAssets.size})…`);
          try {
            const blob = await driveDownloadBlob(remoteAssetsIdx[aname].fileId);
            await idbSet('assets', aname, { blob, mime: blob.type || 'image/png', size: blob.size, uploaded: true });
          } catch { }
        }

        // 6. 若云端状态发生变化则写回 state.json
        const curStateSig = await sha256Hex24Str(JSON.stringify({
          folders: mergedFolders, deletedNotes: mergedTombs, assetsIndex: remoteAssetsIdx, notesIndex: finalNotesIdx
        }));
        const prevStateSig = stateFile ? await sha256Hex24Str(JSON.stringify({
          folders: remoteState.folders || {}, deletedNotes: remoteState.deletedNotes || {},
          assetsIndex: remoteState.assetsIndex || {}, notesIndex: remoteState.notesIndex || {}
        })) : '';

        if (!stateFile || curStateSig !== prevStateSig) {
          notifyUI('正在保存云端总索引…');
          const finalState = {
            version: 1,
            app: 'jingji',
            updatedAt: Date.now(),
            folders: mergedFolders,
            deletedNotes: mergedTombs,
            assetsIndex: remoteAssetsIdx,
            notesIndex: finalNotesIdx,
          };
          await driveUploadMultipart(
            auth.fid, 'state.json', JSON.stringify(finalState), 'application/json; charset=utf-8', stateFile?.id
          );
        }

        runtime.baseHashes = newBaseHashes;
        runtime.lastSyncAt = Date.now();
        runtime.syncedNotes = Object.values(finalNotesIdx).filter(x => !x.trashed).length;
        runtime.syncedAssets = Object.keys(remoteAssetsIdx).length;
        await persistStandaloneMeta();
        notifyUI(`已同步（${runtime.syncedNotes} 条笔记）`);

        if (changedLocally) {
          window.JingJiApp?.reloadDataSilently?.();
        }
        setTimeout(() => hydrateVisibleImages(), 120);
      } while (runtime.rerunRequested);

      return { ok: true, lastSyncAt: runtime.lastSyncAt };
    } catch (e) {
      runtime.lastError = e.message || String(e);
      notifyUI('同步失败：' + runtime.lastError);
      if (!silent) throw e;
      return { ok: false, error: runtime.lastError };
    } finally {
      runtime.syncing = false;
      window.JingJiApp?.onCloudStateChanged?.(getStandaloneStatus());
    }
  }

  function scheduleStandaloneSync(delayMs = 2000) {
    if (!IS_CLOUD_STANDALONE || !runtime.auth) return;
    clearTimeout(runtime.syncTimer);
    runtime.syncTimer = setTimeout(() => {
      syncStandaloneWithDrive({ silent: true }).catch(() => {});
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

  /* ══════════════════════ 手机独立 PWA 路由拦截器（100% 离线可用） ══════════════════════ */
  async function ensureMobileWelcomeSeed() {
    const existing = await idbGetAll('notes');
    if (existing.length > 0) return;
    const auth = await loadAuth();
    if (auth) return;
    const now = Date.now();
    const seedMemo = {
      id: 'n_welcome_memo',
      isSeed: true,
      kind: 'memo',
      title: '',
      content: '#使用指南 欢迎使用 **静记手机端**！\n\n- 点右上角 **「☁ 云同步」** 粘贴电脑端生成的 `JJP1.` 配对码即可与电脑双向同步\n- 即使处于飞行模式也能随时离线记灵感、拍照片，联网后自动无损合并',
      folder: 'inbox',
      tags: ['使用指南'],
      pinned: true,
      pinnedAt: now,
      trashed: false,
      trashedAt: 0,
      ct: now,
      mt: now,
      excerpt: '欢迎使用静记手机端！点右上角云同步粘贴配对码即可双向同步',
      assets: [],
      charCount: 96,
    };
    seedMemo.hash = await computeNoteHash(seedMemo);
    await idbSet('notes', seedMemo.id, seedMemo);
  }

  function computeBacklinksLocal(target, allNotes) {
    if (!target || !target.title) return [];
    return allNotes
      .filter(n => n.id !== target.id && !n.trashed && extractWikilinks(n.content).includes(target.title.trim()))
      .map(n => ({
        id: n.id,
        kind: n.kind || 'memo',
        title: n.title || makeExcerpt(n.content, 36) || '速记',
        excerpt: makeExcerpt(n.content, 90),
        mt: n.mt || 0,
      }))
      .sort((a, b) => b.mt - a.mt);
  }

  async function handleStandaloneApi(urlObj, method, options) {
    await ensureStandaloneMetaLoaded();
    const path = urlObj.pathname.replace(/^.*\/api\//, '/api/');
    const jsonResp = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
    const bodyObj = async () => {
      if (!options?.body) return {};
      if (typeof options.body === 'string') return JSON.parse(options.body);
      return {};
    };

    if (path === '/api/ping') return jsonResp({ ok: true, app: 'jingji', standalone: true });

    if (path === '/api/bootstrap' && method === 'GET') {
      await ensureMobileWelcomeSeed();
      const folders = (await idbGetAll('folders'))
        .filter(f => f && !f.deleted)
        .sort((a, b) => (a.order || 999) - (b.order || 999));
      const notes = (await idbGetAll('notes'))
        .sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || (normMs(b.mt) - normMs(a.mt)));
      const settings = (await idbGet('kv', 'settings')) || {};
      await loadAuth();
      return jsonResp({
        ok: true,
        isLocal: false,
        isStandalonePwa: true,
        folders,
        notes,
        settings,
        cloud: getStandaloneStatus(),
      });
    }

    if (path.startsWith('/api/note/') && path.endsWith('/history') && method === 'GET') {
      const nid = decodeURIComponent(path.slice('/api/note/'.length, -'/history'.length));
      const items = (await idbGet('history', nid)) || [];
      return jsonResp({ ok: true, items });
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

      if (payload.content !== undefined && payload.content !== null) base.content = String(payload.content);
      if (payload.title !== undefined && payload.title !== null) base.title = String(payload.title).trim();
      if (payload.kind === 'doc' || payload.kind === 'memo') base.kind = payload.kind;
      if (base.kind === 'doc' && !base.title) {
        const fl = (base.content || '').trim().split('\n')[0]?.replace(/^#+\s*/, '').trim() || '';
        if (fl && !fl.startsWith('![')) base.title = fl.slice(0, 60);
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

      // 记录手机本地历史快照
      if (prev && prev.content !== base.content && Math.abs((base.content || '').length - (prev.content || '').length) >= 30) {
        const hist = (await idbGet('history', nid)) || [];
        hist.unshift({
          versionId: `${prev.mt || now}`,
          mt: prev.mt || now,
          title: prev.title || '',
          excerpt: makeExcerpt(prev.content || '', 100),
          charCount: (prev.content || '').length,
          content: prev.content || '',
        });
        await idbSet('history', nid, hist.slice(0, 15));
      }

      base.mt = now;
      base.hash = await computeNoteHash(base);
      base.excerpt = makeExcerpt(base.content);
      base.assets = extractAssets(base.content);
      base.charCount = (base.content || '').length;

      await idbSet('notes', nid, base);
      scheduleStandaloneSync(1800);
      const allNotes = await idbGetAll('notes');
      return jsonResp({ ok: true, note: base, backlinks: computeBacklinksLocal(base, allNotes) });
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
      note.title = snap.title || note.title;
      note.content = snap.content || '';
      note.mt = Date.now();
      note.hash = await computeNoteHash(note);
      note.excerpt = makeExcerpt(note.content);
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
        await idbSet('folders', fid, {
          id: fid, name: body.name.trim().slice(0, 40), icon: body.icon || '📁',
          order: maxOrd + 10, mt: now, deleted: false,
        });
      } else if (act === 'rename' && body.id && body.name?.trim()) {
        const f = await idbGet('folders', body.id);
        if (f) {
          f.name = body.name.trim().slice(0, 40);
          if (body.icon) f.icon = body.icon;
          f.mt = now;
          await idbSet('folders', body.id, f);
        }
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
      if (!(blob instanceof Blob)) {
        blob = new Blob([blob], { type: options?.headers?.['Content-Type'] || 'image/png' });
      }
      const buf = await blob.arrayBuffer();
      const h = await sha256Hex24Bytes(buf);
      const mime = blob.type || 'image/png';
      const extMap = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
      const ext = extMap[mime] || '.png';
      const aname = h + ext;
      await idbSet('assets', aname, { blob: new Blob([buf], { type: mime }), mime, size: buf.byteLength, uploaded: false });
      scheduleStandaloneSync(1500);
      return jsonResp({ ok: true, asset: aname, url: './api/media/' + aname, size: buf.byteLength });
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
      const r = await syncStandaloneWithDrive({ silent: false });
      return jsonResp({ ...r, ...getStandaloneStatus() });
    }

    return jsonResp({ ok: false, error: '离线模式暂不支持此接口' }, 404);
  }

  if (IS_CLOUD_STANDALONE) {
    window.fetch = async (input, init = {}) => {
      const urlStr = typeof input === 'string' ? input : input.url;
      const urlObj = new URL(urlStr, window.location.href);
      if (urlObj.origin === window.location.origin && urlObj.pathname.includes('/api/') && !urlObj.pathname.includes('/api/media/')) {
        return handleStandaloneApi(urlObj, (init.method || 'GET').toUpperCase(), init);
      }
      return rawFetch(input, init);
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    window.addEventListener('online', () => scheduleStandaloneSync(800));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') scheduleStandaloneSync(600);
    });

    // 支持扫码一键免粘贴配对：自动识别 URL Hash `#pair=JJP1...`，存入本机后立即擦除地址栏尾巴并同步
    (async () => {
      const hash = window.location.hash || '';
      const mPair = hash.match(/[#&]pair=(J[JD]P1\.[A-Za-z0-9_-]+)/);
      if (mPair) {
        try {
          const parsed = parsePairCode(mPair[1]);
          await saveAuth(parsed);
          history.replaceState(null, '', window.location.pathname + window.location.search);
          setTimeout(async () => {
            await syncStandaloneWithDrive({ silent: true });
            await window.JingJiApp?.reloadDataSilently?.();
            window.JingJiToast?.show?.('✓ 扫码绑定成功，已同步全部云端笔记！', 3200);
          }, 200);
          return;
        } catch { }
      }
      const auth = await loadAuth();
      if (auth) setTimeout(() => syncStandaloneWithDrive({ silent: true }), 300);
    })();
  }

  /* ══════════════════════ 云同步配置与手机配对弹窗 UI ══════════════════════ */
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
              请打开电脑上的 <b>静记 → ☁ 云同步</b>，点击「复制手机配对码」，粘贴到下方即可与电脑双向无损联动（数据保存在您本人的 Google 云盘 <code>静记同步库</code> 中）。
            </p>
            <textarea id="inpPairCode" class="inp" rows="3" placeholder="在此粘贴 JJP1. 开头的配对码…"></textarea>
            <div style="display:flex;gap:.6em;margin-top:.9em">
              <button type="button" class="btn" id="btnBindPair" style="flex:1">立即绑定并同步</button>
            </div>
            <div id="pairMsg" class="cloud-msg"></div>
          </div>
        `;
        body.querySelector('#btnBindPair').onclick = async () => {
          const msgEl = body.querySelector('#pairMsg');
          try {
            const parsed = parsePairCode(body.querySelector('#inpPairCode').value);
            msgEl.textContent = '正在验证令牌并连接 Google 云盘…';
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
          <div class="cloud-badge is-ok">✓ 已连接 Google 云盘 · 静记同步库</div>
          <div class="cloud-kv">
            <div><span>绑定账号</span><b>${auth.em || 'Google Drive 已授权'}</b></div>
            <div><span>最近同步</span><b>${fmtTime(st.lastSyncAt)}</b></div>
            <div><span>云端规模</span><b>${st.syncedNotes || 0} 条笔记 · ${st.syncedAssets || 0} 张图片</b></div>
            <div><span>当前状态</span><b>${st.phase || '空闲（支持飞行模式离线速记）'}</b></div>
          </div>
          ${st.lastError ? `<div class="cloud-err">⚠ ${st.lastError}</div>` : ''}
          <div style="display:flex;gap:.6em;margin-top:1.1em;flex-wrap:wrap">
            <button type="button" class="btn" id="btnMobileSyncNow" style="flex:1">${st.syncing ? '同步中…' : '↻ 立即双向同步'}</button>
            <button type="button" class="btn ghost" id="btnMobileUnbind">断开绑定</button>
          </div>
        </div>
      `;
      body.querySelector('#btnMobileSyncNow').onclick = async () => {
        body.querySelector('#btnMobileSyncNow').textContent = '正在同步…';
        await syncStandaloneWithDrive({ silent: true });
        await renderModalContent(body);
      };
      body.querySelector('#btnMobileUnbind').onclick = async () => {
        if (!confirm('确定断开手机上的云盘连接吗？（手机本地已缓存的笔记仍会保留）')) return;
        await clearAuth();
        await renderModalContent(body);
      };
      return;
    }

    // 电脑本地模式面板
    const r = await rawFetch('./api/cloud/status');
    const st = await r.json();

    let pairCode = '';
    if (st.connected) {
      try {
        const pr = await rawFetch('./api/cloud/pair-code');
        const pd = await pr.json();
        if (pd.ok) pairCode = pd.pairCode;
      } catch { }
    }

    body.innerHTML = `
      <div class="cloud-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:.8em;flex-wrap:wrap">
          <span class="cloud-badge ${st.connected ? 'is-ok' : 'is-warn'}">
            ${st.connected ? `✓ 已连接 Google 云盘（${st.email || '已授权'}）` : '尚未连接 Google 云盘'}
          </span>
          <span class="muted" style="font-size:.88em">云盘独立目录：<code>${st.folderName || '静记同步库'}</code></span>
        </div>

        ${st.connected ? `
          <div class="cloud-kv" style="margin-top:.9em">
            <div><span>最近同步</span><b>${fmtTime(st.lastSyncAt)}</b></div>
            <div><span>云端存量</span><b>${st.syncedNotes || 0} 条笔记 · ${st.syncedAssets || 0} 张图片</b></div>
            <div><span>同步进度</span><b>${st.phase || '实时自动同步已开启'}</b></div>
          </div>
          ${st.lastError ? `<div class="cloud-err">⚠ ${st.lastError}</div>` : ''}
          <div style="display:flex;gap:.6em;margin-top:1em;flex-wrap:wrap">
            <button type="button" class="btn" id="btnPcSyncNow">${st.syncing ? '正在同步…' : '↻ 立即双向同步'}</button>
            <button type="button" class="btn ghost" id="btnPcDisconnect">断开账号</button>
          </div>
        ` : `
          <p class="muted" style="margin:.8em 0;line-height:1.7">
            与「静读」采用同款零服务器 Google Drive 架构，在您的云盘内建立全新独立的 <b>「静记同步库」</b> 文件夹，与静读书库完全隔离。
          </p>
          <div style="display:flex;gap:.6em;flex-wrap:wrap">
            ${st.canImportJingdu ? `<button type="button" class="btn" id="btnImportJingdu">⚡ 一键复用本机「静读」云盘授权</button>` : ''}
            ${st.configured ? `<button type="button" class="btn ghost" id="btnStartOAuth">重新浏览器授权连接</button>` : ''}
          </div>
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
              用手机相机扫左侧二维码（或浏览器打开下方网址）→ 点分享<b>「添加到主屏幕」</b>，即可脱离电脑随时离线速记与双向同步：
            </p>
            <div class="cloud-pair-row">
              <input class="inp tiny" readonly value="${st.pwaUrl || '尚未发布到 GitHub Pages'}" id="inpPwaUrlShow"/>
              ${st.pwaUrl ? `<button type="button" class="btn ghost tiny" id="btnCopyPwaUrl">复制网址</button>` : ''}
              <button type="button" class="btn ghost tiny" id="btnPublishPwa">🚀 更新站点</button>
            </div>
            <div class="cloud-pair-row" style="margin-top:.55em">
              <button type="button" class="btn tiny" id="btnCopyPairCode">📋 复制手动配对码</button>
              <a class="btn ghost tiny" href="./api/cloud/pwa-bundle" download="jingji-mobile-pwa.zip" style="text-decoration:none">下载站点 ZIP</a>
            </div>
          </div>
        </div>
        <div id="pcCloudActionMsg" class="cloud-msg"></div>
      </div>
      ` : ''}

      <details style="margin-top:1em">
        <summary class="muted" style="cursor:pointer;font-size:.9em">高级设置：自定义 Google OAuth Client JSON</summary>
        <div class="cloud-card" style="margin-top:.6em">
          <textarea id="inpOAuthJson" class="inp" rows="3" placeholder='粘贴 Google Cloud 下载的 client_secret_*.json 内容，或 {"client_id":"...","client_secret":"..."}'></textarea>
          <div style="margin-top:.6em;display:flex;gap:.6em">
            <button type="button" class="btn ghost" id="btnSaveOAuthJson">保存凭据并前往授权</button>
          </div>
        </div>
      </details>
    `;

    const msgBox = body.querySelector('#pcCloudActionMsg');
    const setMsg = t => { if (msgBox) msgBox.textContent = t; };

    const btnImp = body.querySelector('#btnImportJingdu');
    if (btnImp) {
      btnImp.onclick = async () => {
        btnImp.disabled = true;
        btnImp.textContent = '正在接入静记同步库…';
        const resp = await rawFetch('./api/cloud/import-jingdu', { method: 'POST', body: '{}' });
        const d = await resp.json();
        if (!d.ok) alert(d.error || '接入失败');
        await window.JingJiApp?.reloadDataSilently?.();
        await renderModalContent(body);
      };
    }

    const btnSync = body.querySelector('#btnPcSyncNow');
    if (btnSync) {
      btnSync.onclick = async () => {
        btnSync.disabled = true;
        btnSync.textContent = '正在同步…';
        await rawFetch('./api/cloud/sync', { method: 'POST', body: '{}' });
        await window.JingJiApp?.reloadDataSilently?.();
        await renderModalContent(body);
      };
    }

    const btnDisc = body.querySelector('#btnPcDisconnect');
    if (btnDisc) {
      btnDisc.onclick = async () => {
        if (!confirm('确定断开 Google 云盘连接吗？（本地笔记与导出文件不受影响）')) return;
        await rawFetch('./api/cloud/disconnect', { method: 'POST', body: '{}' });
        await renderModalContent(body);
      };
    }

    const btnCopyUrl = body.querySelector('#btnCopyPwaUrl');
    if (btnCopyUrl) {
      btnCopyUrl.onclick = async () => {
        await navigator.clipboard.writeText(st.pwaUrl);
        setMsg('✓ 手机端网址已复制到剪贴板');
      };
    }

    const btnCopyPair = body.querySelector('#btnCopyPairCode');
    if (btnCopyPair) {
      btnCopyPair.onclick = async () => {
        await navigator.clipboard.writeText(pairCode);
        setMsg('✓ 手机配对码已复制！发给手机微信/备忘录，在手机端粘贴即可绑定');
      };
    }

    const btnPub = body.querySelector('#btnPublishPwa');
    if (btnPub) {
      btnPub.onclick = async () => {
        btnPub.disabled = true;
        btnPub.textContent = '正在推送到 GitHub Pages…';
        setMsg('正在打包静态壳并推送到 GitHub…');
        const resp = await rawFetch('./api/cloud/publish-pwa', { method: 'POST', body: '{}' });
        const d = await resp.json();
        if (d.ok) {
          setMsg(`✓ 已发布至 ${d.pagesUrl}（GitHub Pages 约 30~60 秒生效）`);
          await renderModalContent(body);
        } else {
          btnPub.disabled = false;
          btnPub.textContent = '🚀 发布/更新 GitHub Pages';
          setMsg('❌ 发布失败：' + (d.error || '请检查网络与 Git 凭据'));
        }
      };
    }

    const btnOAuth = body.querySelector('#btnStartOAuth');
    if (btnOAuth) {
      btnOAuth.onclick = async () => {
        const resp = await rawFetch('./api/cloud/auth-url');
        const d = await resp.json();
        if (d.ok && d.url) location.href = d.url;
        else alert(d.error || '无法生成授权地址');
      };
    }

    const btnSaveJson = body.querySelector('#btnSaveOAuthJson');
    if (btnSaveJson) {
      btnSaveJson.onclick = async () => {
        try {
          const raw = body.querySelector('#inpOAuthJson').value.trim();
          const parsed = JSON.parse(raw);
          const resp = await rawFetch('./api/cloud/credentials', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(parsed),
          });
          const d = await resp.json();
          if (!d.ok) throw new Error(d.error);
          const ar = await rawFetch('./api/cloud/auth-url');
          const ad = await ar.json();
          if (ad.ok && ad.url) location.href = ad.url;
        } catch (e) {
          alert('保存失败：' + (e.message || e));
        }
      };
    }
  }

  return {
    isStandalone: IS_CLOUD_STANDALONE,
    openModal,
    syncNow: () => IS_CLOUD_STANDALONE ? syncStandaloneWithDrive({ silent: false }) : rawFetch('./api/cloud/sync', { method: 'POST', body: '{}' }).then(r => r.json()),
    hydrateVisibleImages,
    fmtTime,
  };
})();
