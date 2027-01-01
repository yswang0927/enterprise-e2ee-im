const SESSIONS_STORAGE_KEY = 'im_matrix_sessions_v1';
const NOTIFY_STORAGE_KEY = 'im_matrix_notify_v1';
const BASE_TITLE = 'Enterprise E2EE IM';

// ==================== Capacitor (Android/iOS App) ====================
// 通过 window.Capacitor.Plugins.* 访问原生插件，frontend 无需安装 capacitor npm 依赖；
// native 环境判定由 capacitor.config.json 注入的 window.Capacitor.isNativePlatform() 提供。
// 注意：Capacitor 的 Directory 枚举不注入 Plugins proxy，直接用其字符串值（'DATA' 等）。

const MEDIA_CACHE_DIR = 'media'; // App 数据目录下 media/<userId>/<sha256key>

function getCapacitor() {
  if (typeof window !== 'undefined' && typeof window.Capacitor?.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) {
    return window.Capacitor;
  }
  return null;
}

/** 是否运行在 Capacitor 移动 App（Android/iOS）中 */
export function isMobileApp() {
  return Boolean(getCapacitor());
}

/** 缓存 key/userId 清洗为文件系统安全目录名（与 desktop/main.js 保持一致） */
function safeUserIdDir(userId) {
  const safe = String(userId || '')
    .replace(/[^a-zA-Z0-9._=-]/g, '_')
    .replace(/^\.+/, '_');
  if (!safe || safe === '.' || safe === '..') {
    throw new Error('Invalid media cache user id');
  }
  return safe;
}

function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getDesktopApi() {
  if (typeof window !== 'undefined' && window.enterpriseDesktop?.isDesktop) {
    return window.enterpriseDesktop;
  }
  return null;
}

export function isDesktop() {
  return Boolean(getDesktopApi());
}

export function getInitialBaseUrl() {
  if (isDesktop()) {
    return 'http://localhost:8008';
  }
  if (isMobileApp()) {
    // App 包内 WebView 的 origin 不是真实 homeserver，启动时由 getPlatformConfig 异步恢复
    return '';
  }
  return typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8008';
}

function detectWebDeviceName() {
  if (typeof navigator === 'undefined') return 'Enterprise Web Client';
  const ua = navigator.userAgent || '';

  let browser = 'Web Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let osName = '';
  if (/iPhone/i.test(ua)) osName = 'iPhone';
  else if (/iPad/i.test(ua)) osName = 'iPad';
  else if (/Android/i.test(ua)) osName = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) osName = 'macOS';
  else if (/Windows/i.test(ua)) osName = 'Windows';
  else if (/Linux/i.test(ua)) osName = 'Linux';

  return osName ? `${browser} on ${osName}` : browser;
}

export async function getDeviceDisplayName({ ephemeral = false } = {}) {
  let baseName = '';
  const cap = getCapacitor();
  const api = getDesktopApi();
  if (cap?.Plugins?.Device) {
    try {
      const info = await cap.Plugins.Device.getInfo();
      const os = info.platform === 'ios' ? 'iOS' : 'Android';
      baseName = `${os} ${info.model || 'Device'}`;
    } catch (_) {
      baseName = 'Mobile Device';
    }
  } else if (api?.getDeviceName) {
    try {
      baseName = (await api.getDeviceName()) || '';
    } catch (_) {
      baseName = '';
    }
    if (!baseName) {
      baseName = 'Enterprise Desktop Client';
    }
  } else {
    baseName = detectWebDeviceName();
  }
  return ephemeral ? `${baseName} (Ephemeral)` : baseName;
}

export async function getPlatformConfig() {
  const cap = getCapacitor();
  if (cap?.Plugins?.Preferences) {
    let homeserverUrl = '';
    let notify = true;
    try {
      const { Preferences } = cap.Plugins;
      const h = await Preferences.get({ key: 'mobile_homeserver_url' });
      homeserverUrl = h?.value || '';
      const n = await Preferences.get({ key: 'mobile_notifications_enabled' });
      notify = n?.value !== '0';
    } catch (_) {
      // ignore
    }
    return {
      homeserverUrl,
      notificationsEnabled: notify,
      safeStorageAvailable: false
    };
  }
  const api = getDesktopApi();
  if (!api) {
    let webNotify = true;
    try {
      webNotify = localStorage.getItem(NOTIFY_STORAGE_KEY) !== '0';
    } catch (_) {}
    return {
      homeserverUrl: getInitialBaseUrl(),
      notificationsEnabled: webNotify,
      safeStorageAvailable: false
    };
  }
  return api.getConfig();
}

export async function persistHomeserverUrl(url) {
  const cap = getCapacitor();
  if (cap?.Plugins?.Preferences) {
    try {
      await cap.Plugins.Preferences.set({ key: 'mobile_homeserver_url', value: String(url || '') });
    } catch (_) {
      // ignore
    }
    return url;
  }
  const api = getDesktopApi();
  if (api) {
    return api.setHomeserverUrl(url);
  }
  return url;
}

export async function setNotificationsEnabled(enabled) {
  const val = Boolean(enabled);
  const api = getDesktopApi();
  if (api) {
    return api.setNotificationsEnabled(val);
  }
  try {
    localStorage.setItem(NOTIFY_STORAGE_KEY, val ? '1' : '0');
  } catch (_) {}
  if (val && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  return val;
}

export function getNotificationPermission() {
  if (isDesktop()) return 'granted';
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission() {
  if (isDesktop()) return 'granted';
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'default') {
      try {
        return await Notification.requestPermission();
      } catch (_) {
        return Notification.permission;
      }
    }
    return Notification.permission;
  }
  return 'unsupported';
}

function loadFromLocalStorage() {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function saveToLocalStorage(sessionsObj) {
  try {
    if (sessionsObj && Object.keys(sessionsObj).length > 0) {
      localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(sessionsObj));
    } else {
      localStorage.removeItem(SESSIONS_STORAGE_KEY);
    }
  } catch (_) {
    // ignore storage errors
  }
}

export async function loadSessionsFromBridge() {
  const api = getDesktopApi();
  if (!api) {
    return loadFromLocalStorage();
  }
  const res = await api.loadSessions();
  if (res?.ok) {
    return res.sessions && typeof res.sessions === 'object' ? res.sessions : {};
  }
  return loadFromLocalStorage();
}

export async function saveSessionsToBridge(sessionsObj) {
  const api = getDesktopApi();
  if (!api) {
    saveToLocalStorage(sessionsObj);
    return;
  }
  const res = await api.saveSessions(sessionsObj);
  if (res?.ok) {
    try {
      localStorage.removeItem(SESSIONS_STORAGE_KEY);
    } catch (_) {}
  } else {
    saveToLocalStorage(sessionsObj);
  }
}

export function setBadgeCount(count) {
  const safeCount = Math.max(0, Number(count) || 0);
  const api = getDesktopApi();
  if (api) {
    api.setBadgeCount(safeCount);
  }
  if (typeof document !== 'undefined') {
    document.title = safeCount > 0 ? `(${safeCount}) ${BASE_TITLE}` : BASE_TITLE;
  }
}

const webNotifyListeners = new Set();

export function showDesktopNotification({ title, body, roomId, eventId, force = false }) {
  const cap = getCapacitor();
  if (cap?.Plugins?.LocalNotifications) {
    const LN = cap.Plugins.LocalNotifications;
    try {
      if (!force && localStorage.getItem(NOTIFY_STORAGE_KEY) === '0') {
        return { ok: false, reason: 'disabled' };
      }
    } catch (_) {}
    return LN.checkPermissions()
      .then(async (perm) => {
        if (perm?.display !== 'granted') {
          const req = await LN.requestPermissions();
          if (req?.display !== 'granted') {
            return { ok: false, reason: 'permission' };
          }
        }
        if (!force && (await isWindowHidden()) === false) {
          return { ok: false, reason: 'app-visible' };
        }
        await LN.schedule({
          notifications: [{
            id: (Date.now() % 2147483646) + 1,
            title: String(title || ''),
            body: String(body || ''),
            extra: { roomId, eventId }
          }]
        });
        return { ok: true };
      })
      .catch((err) => ({ ok: false, reason: err?.message || 'failed' }));
  }
  const api = getDesktopApi();
  if (api) {
    api.showNotification({ title, body, roomId, eventId });
    return { ok: true };
  }
  try {
    if (!force && localStorage.getItem(NOTIFY_STORAGE_KEY) === '0') {
      return { ok: false, reason: 'disabled' };
    }
  } catch (_) {}
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, reason: 'unsupported' };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, reason: `permission:${Notification.permission}` };
  }
  if (!force && !document.hidden) {
    return { ok: false, reason: 'tab-visible' };
  }
  try {
    const n = new Notification(title, { body, tag: eventId || undefined });
    n.onclick = () => {
      window.focus();
      for (const cb of webNotifyListeners) {
        cb({ roomId, eventId });
      }
    };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message || 'failed' };
  }
}

export function onNotificationClick(callback) {
  const cap = getCapacitor();
  if (cap?.Plugins?.LocalNotifications) {
    const LN = cap.Plugins.LocalNotifications;
    let handle = null;
    try {
      handle = LN.addListener('localNotificationActionPerformed', (action) => {
        const extra = action?.notification?.extra || {};
        callback({ roomId: extra.roomId, eventId: extra.eventId });
      });
    } catch (_) {
      handle = null;
    }
    return () => {
      try {
        Promise.resolve(handle)?.then?.((h) => h?.remove?.())?.catch?.(() => {});
      } catch (_) {
        // ignore
      }
    };
  }
  const api = getDesktopApi();
  if (api) {
    return api.onNotificationClick(callback);
  }
  if (typeof callback !== 'function') return () => {};
  webNotifyListeners.add(callback);
  return () => webNotifyListeners.delete(callback);
}

// 窗口是否处于隐藏/失焦状态：桌面端由主进程窗口状态驱动（Electron hide 不触发 visibilitychange），
// Web 端回退到 document.hidden
export async function isWindowHidden() {
  const api = getDesktopApi();
  if (api?.isWindowActive) {
    const active = await api.isWindowActive();
    return !active;
  }
  return typeof document !== 'undefined' ? document.hidden : false;
}

export function onWindowActiveChanged(callback) {
  const api = getDesktopApi();
  if (api?.onWindowActiveChanged) {
    return api.onWindowActiveChanged(callback);
  }
  if (typeof callback !== 'function' || typeof document === 'undefined') return () => {};
  const listener = () => callback(!document.hidden);
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

export async function openDecryptedFile({ fileName, data }) {
  const cap = getCapacitor();
  if (cap?.Plugins?.Filesystem && cap?.Plugins?.Share) {
    const { Filesystem, Share } = cap.Plugins;
    const safeName = String(fileName || 'attachment.bin').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'attachment.bin';
    const path = `decrypted-${Date.now()}-${safeName}`;
    await Filesystem.writeFile({
      path,
      directory: 'DATA', // App 内部数据目录（沙盒）
      data: bytesToBase64(data),
      recursive: true
    });
    const uri = await Filesystem.getUri({ path, directory: 'DATA' });
    // 系统分享面板：用户可"用其他应用打开"或保存到本地
    await Share.share({ title: safeName, url: uri.uri });
    // 分享完成后清理临时文件
    await Filesystem.deleteFile({ path, directory: 'DATA' }).catch(() => {});
    return null;
  }
  const api = getDesktopApi();
  if (api) {
    return api.openDecryptedFile({ fileName, data });
  }
  const blob = new Blob([data]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'attachment.bin';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return null;
}

// ==================== Decrypted Media Cache (desktop: userData/media/<userId> / mobile: DATA/media/<userId>) ====================

/** 移动端缓存文件相对路径：media/<safeUserId>/<key> */
function mobileMediaPath(userId, key = null) {
  const base = `${MEDIA_CACHE_DIR}/${safeUserIdDir(userId)}`;
  return key ? `${base}/${key}` : base;
}

/**
 * 读取媒体缓存文件（桌面 IPC / 移动 Filesystem）。
 * key 必须是 64 位 hex（sha256 of userId+mxcUrl），
 * 未命中/非原生端/读取失败一律返回 null。
 */
export async function readMediaCacheFile(userId, key) {
  const cap = getCapacitor();
  if (cap?.Plugins?.Filesystem) {
    try {
      if (!/^[0-9a-f]{64}$/.test(String(key || ''))) return null;
      const res = await cap.Plugins.Filesystem.readFile({
        path: mobileMediaPath(userId, key),
        directory: 'DATA'
      });
      return res?.data ? base64ToBytes(res.data) : null;
    } catch (_) {
      return null;
    }
  }
  const api = getDesktopApi();
  if (!api?.mediaCacheRead) return null;
  try {
    const res = await api.mediaCacheRead(userId, key);
    return res?.ok && res.data ? res.data : null;
  } catch (_) {
    return null;
  }
}

/** 写入媒体缓存文件，返回是否成功（web 端返回 false，由调用方回退 IndexedDB） */
export async function writeMediaCacheFile(userId, key, data) {
  const cap = getCapacitor();
  if (cap?.Plugins?.Filesystem) {
    try {
      if (!/^[0-9a-f]{64}$/.test(String(key || ''))) return false;
      if (!data || data.byteLength === 0 || data.byteLength > 128 * 1024 * 1024) return false;
      await cap.Plugins.Filesystem.writeFile({
        path: mobileMediaPath(userId, key),
        directory: 'DATA',
        data: bytesToBase64(data),
        recursive: true
      });
      return true;
    } catch (_) {
      return false;
    }
  }
  const api = getDesktopApi();
  if (!api?.mediaCacheWrite) return false;
  try {
    const res = await api.mediaCacheWrite(userId, key, data);
    return Boolean(res?.ok);
  } catch (_) {
    return false;
  }
}

/** 清除指定用户的媒体缓存目录 */
export async function clearMediaCacheFiles(userId) {
  const cap = getCapacitor();
  if (cap?.Plugins?.Filesystem) {
    try {
      await cap.Plugins.Filesystem.rmdir({
        path: mobileMediaPath(userId),
        directory: 'DATA',
        recursive: true
      });
    } catch (_) {
      // ignore
    }
    return;
  }
  const api = getDesktopApi();
  if (!api?.mediaCacheClear) return;
  try {
    await api.mediaCacheClear(userId);
  } catch (_) {
    // ignore
  }
}

/**
 * 媒体缓存占用字节数（桌面扫目录 / 移动 readdir+size）。
 * 非原生端返回 null（由调用方回退 IndexedDB 统计）。
 */
export async function readMediaCacheUsage(userId) {
  const cap = getCapacitor();
  if (cap?.Plugins?.Filesystem) {
    try {
      const res = await cap.Plugins.Filesystem.readdir({
        path: mobileMediaPath(userId),
        directory: 'DATA'
      });
      let bytes = 0;
      for (const f of res?.files || []) {
        if (f?.type !== 'file' || String(f.name).endsWith('.tmp')) continue;
        bytes += Number(f.size) || 0;
      }
      return bytes;
    } catch (_) {
      return 0; // 目录不存在视为空缓存
    }
  }
  const api = getDesktopApi();
  if (!api?.mediaCacheUsage) return null;
  try {
    const res = await api.mediaCacheUsage(userId);
    if (!res?.ok) return null;
    return Number(res.bytes) || 0;
  } catch (_) {
    return null;
  }
}

// ==================== Local Decrypted Message Search (SQLite FTS5 on Desktop) ====================

export async function indexSearchMessages(userId, items) {
  const api = getDesktopApi();
  if (!api || !userId || !items?.length) return 0;
  return api.searchIndexUpsert(userId, items);
}

export async function removeSearchIndexMessage(userId, eventId) {
  const api = getDesktopApi();
  if (!api || !userId || !eventId) return;
  await api.searchIndexRemove(userId, eventId);
}

export async function clearSearchIndex(userId) {
  const api = getDesktopApi();
  if (!api || !userId) return;
  await api.searchIndexClear(userId);
}

export async function querySearchMessages(userId, { query, roomId = null, limit = 50, fallbackRooms = [] } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];

  const api = getDesktopApi();
  if (api && userId) {
    return api.searchIndexQuery(userId, { query: q, roomId, limit });
  }

  // Web fallback: search across in-memory decrypted room timelines
  const lower = q.toLowerCase();
  const hits = [];
  for (const r of fallbackRooms) {
    if (roomId && r.roomId !== roomId) continue;
    const roomName = r.name || r.roomId;
    const events = r.getLiveTimeline?.()?.getEvents?.() || [];
    for (const ev of events) {
      const t = ev.getType();
      if (t !== 'm.room.message' && t !== 'm.room.encrypted') continue;
      if (ev.isRedacted?.() || ev.isDecryptionFailure?.()) continue;
      const body = ev.getContent?.()?.body;
      if (!body || typeof body !== 'string') continue;
      const sender = ev.getSender() || '';
      if (
        body.toLowerCase().includes(lower) ||
        sender.toLowerCase().includes(lower) ||
        roomName.toLowerCase().includes(lower)
      ) {
        hits.push({
          eventId: ev.getId(),
          roomId: r.roomId,
          roomName,
          sender,
          ts: ev.getTs?.() || 0,
          body
        });
      }
    }
  }
  hits.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return hits.slice(0, limit);
}
