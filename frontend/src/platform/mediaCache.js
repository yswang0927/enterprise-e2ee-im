/**
 * 解密媒体缓存（图片 / 音频 / 文件 / 头像），按登录用户（userId）隔离。
 *
 * 背景：MediaAttachment 每次挂载都会重新下载 + 解密附件，切换会话或滚动
 * 虚拟列表时开销显著。本模块提供统一缓存层，key = sha256(userId + mxcUrl)：
 * Matrix 媒体一经上传内容不可变，同一 mxc 的解密结果确定，可安全缓存。
 *
 * 分层：
 * 1. 内存 LRU（默认 64MB 预算）——虚拟列表来回滚动零 IO；
 * 2. 桌面端：Electron IPC 写入客户端数据目录 userData/media/<用户名>/（见 desktop/main.js）；
 * 3. Web 端兜底：IndexedDB（key 已含 userId，天然隔离）。
 *
 * 安全说明：缓存的是解密后的明文（目录/文件权限 0700/0600）。E2EE 客户端
 * 在查看媒体时内存中已存在明文，此举与 Element 等客户端的本地媒体缓存一致；
 * 可通过 clearMediaCache(userId) 清除当前用户的缓存。
 */

import { readMediaCacheFile, writeMediaCacheFile, clearMediaCacheFiles } from './bridge.js';

const MEM_LIMIT_BYTES = 64 * 1024 * 1024;
const IDB_NAME = 'e2ee-im-media';
const IDB_STORE = 'files';

// key -> ArrayBuffer（Map 迭代序即 LRU 序，最近使用在尾部）
const memCache = new Map();
let memBytes = 0;
// 已持久化到磁盘/IndexedDB 的 key，避免重复写入
const persistedKeys = new Set();

function hex(buf) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function cacheKey(userId, mxcUrl) {
  const material = `${String(userId || '')}\n${String(mxcUrl)}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  return hex(digest);
}

function memGet(key) {
  if (!memCache.has(key)) return null;
  const buf = memCache.get(key);
  memCache.delete(key);
  memCache.set(key, buf); // 触达即移到尾部
  return buf;
}

function memPut(key, buf) {
  const size = buf.byteLength || 0;
  if (size > MEM_LIMIT_BYTES) return; // 单条超预算不进内存缓存
  if (memCache.has(key)) {
    memBytes -= memCache.get(key).byteLength || 0;
    memCache.delete(key);
  }
  memCache.set(key, buf);
  memBytes += size;
  while (memBytes > MEM_LIMIT_BYTES && memCache.size > 0) {
    const oldest = memCache.keys().next().value;
    memBytes -= memCache.get(oldest)?.byteLength || 0;
    memCache.delete(oldest);
  }
}

// ==================== IndexedDB (web fallback) ====================

let idbPromise = null;

function openIdb() {
  if (typeof indexedDB === 'undefined') return null;
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  return idbPromise;
}

async function idbGet(key) {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result instanceof ArrayBuffer ? req.result : null);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function idbPut(key, buf) {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(buf, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

async function idbClear() {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

// ==================== Public API ====================

/** 命中返回 ArrayBuffer（解密后明文），未命中返回 null */
export async function getMediaCache(userId, mxcUrl) {
  if (!mxcUrl) return null;
  try {
    const key = await cacheKey(userId, mxcUrl);
    const fromMem = memGet(key);
    if (fromMem) return fromMem;

    let buf = await readMediaCacheFile(userId, key);
    if (!buf) {
      // Web 端（或桌面 IPC 不可用时）持久层为 IndexedDB
      buf = await idbGet(key);
    }
    if (buf) {
      persistedKeys.add(key);
      memPut(key, buf);
      return buf;
    }
    return null;
  } catch (_) {
    return null;
  }
}

/** 写入缓存（内存 + 持久层），失败静默——缓存失败不影响主流程 */
export async function putMediaCache(userId, mxcUrl, buf) {
  if (!mxcUrl || !buf || !(buf instanceof ArrayBuffer) || buf.byteLength === 0) return;
  try {
    const key = await cacheKey(userId, mxcUrl);
    memPut(key, buf);
    if (persistedKeys.has(key)) return;
    const ok = await writeMediaCacheFile(userId, key, buf);
    if (ok) {
      persistedKeys.add(key);
      return;
    }
    // 桌面缓存不可用时回退 IndexedDB（web 场景）
    await idbPut(key, buf);
    persistedKeys.add(key);
  } catch (_) {
    // ignore
  }
}

/** 清除指定用户的缓存（内存 + 桌面文件 + IndexedDB） */
export async function clearMediaCache(userId) {
  memCache.clear();
  memBytes = 0;
  persistedKeys.clear();
  await clearMediaCacheFiles(userId);
  await idbClear();
}
