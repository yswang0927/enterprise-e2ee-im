const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  protocol,
  safeStorage,
  session,
  shell
} = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalSearchDb } = require('./searchDb');

const APP_SCHEME = 'app';
const APP_HOST = 'enterprise-im';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || '';
function resolveDefaultHomeserverUrl() {
  if (process.env.ENTERPRISE_IM_SERVER_URL) {
    return process.env.ENTERPRISE_IM_SERVER_URL.trim().replace(/\/$/, '');
  }
  try {
    const buildCfgPath = path.join(__dirname, 'build-config.json');
    if (fs.existsSync(buildCfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(buildCfgPath, 'utf8'));
      if (parsed?.homeserverUrl && typeof parsed.homeserverUrl === 'string') {
        return parsed.homeserverUrl.trim().replace(/\/$/, '');
      }
    }
  } catch (_) {}
  return 'http://localhost:8008';
}
const DEFAULT_HOMESERVER_URL = resolveDefaultHomeserverUrl();

const RENDERER_DIR = path.join(__dirname, 'renderer');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

// 16x16 minimal PNG fallback icon for tray when no custom tray icon is present
const FALLBACK_TRAY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAQklEQVR42mP8z8AARQxgwEhUABZgJCoACzASFYAFGIkKwAKMRAVgAUaiArAAI1EBWICRqAAswEhUABZgJCoAAQAA//8DAPsABQG5pN+sAAAAAElFTkSuQmCC';

// Must be called before app.whenReady() so WebCrypto, WASM and IndexedDB share a stable Secure Context origin
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
]);

// Keep userData directory free of spaces across dev and packaged builds
//app.setPath('userData', path.join(app.getPath('home'), '.enterprise-e2ee-im'));
app.setPath('userData', path.join(app.getPath('appData'), 'Enterprise_E2EE_IM'));

// 尽早抑制 Electron 默认应用菜单（File/Edit/View/Window/Help）。
// macOS 上 setApplicationMenu(null) 走 ChangeApplicationMenu(nullptr) 直接 return，
// 无法清除已安装的 [NSApp mainMenu]，因此必须传一个真正的 Menu 来覆盖。
// 提供最小菜单：去掉英文 File/View/Help，仅保留应用菜单与标准快捷键
// （Cmd+Q 退出、Cmd+C/V/X/A/Z 编辑、Cmd+M 最小化、Cmd+W 关闭），避免影响正常使用。
function buildAppMenu() {
  return Menu.buildFromTemplate([
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'close' }
      ]
    }
  ]);
}
Menu.setApplicationMenu(process.platform === 'darwin' ? buildAppMenu() : null);

let mainWindow = null;
let tray = null;
let isQuitting = false;
let searchDb = null;

function getSearchDb() {
  if (!searchDb) {
    searchDb = new LocalSearchDb(app.getPath('userData'));
  }
  return searchDb;
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getSessionsPath() {
  return path.join(app.getPath('userData'), 'sessions.enc');
}

function getDecryptedTempDir() {
  return path.join(app.getPath('temp'), 'enterprise-im-decrypted');
}

// 解密媒体缓存目录（持久保留，不做启动清理；可通过设置页清空）
function getMediaCacheDir() {
  return path.join(app.getPath('userData'), 'media');
}

// 用户缓存子目录名：userId（如 @alice:corp.com）清洗为文件系统安全字符串
function getMediaCacheUserDir(userId) {
  const safeUser = String(userId || '')
    .replace(/[^a-zA-Z0-9._=-]/g, '_')
    .replace(/^\.+/, '_');
  if (!safeUser || safeUser === '.' || safeUser === '..') {
    throw new Error('Invalid media cache user id');
  }
  return path.join(getMediaCacheDir(), safeUser);
}

function readConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeConfig(next) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to write desktop config:', err);
  }
}

function cleanupDecryptedTempDir() {
  try {
    fs.rmSync(getDecryptedTempDir(), { recursive: true, force: true });
  } catch (_) {
    // Best-effort cleanup
  }
}

async function checkSafeStorageAvailable() {
  const available =
    typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable();
  if (!available) return false;
  if (
    process.platform === 'linux' &&
    typeof safeStorage.getSelectedStorageBackend === 'function' &&
    safeStorage.getSelectedStorageBackend() === 'basic_text'
  ) {
    return false;
  }
  return true;
}

function isAllowedExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

const RENDERER_CSP =
  "default-src 'self' app:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https: http:; media-src 'self' blob: https: http:; connect-src 'self' https: http: ws: wss: app:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none';";

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const reqUrl = new URL(request.url);
      if (reqUrl.host !== APP_HOST) {
        return new Response('Forbidden', { status: 403 });
      }
      let relPath = decodeURIComponent(reqUrl.pathname || '/');
      if (relPath === '/' || relPath === '') {
        relPath = '/index.html';
      }
      const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
      let filePath = path.join(RENDERER_DIR, normalized);

      if (filePath !== RENDERER_DIR && !filePath.startsWith(RENDERER_DIR + path.sep)) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // SPA fallback to index.html
        filePath = path.join(RENDERER_DIR, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const data = await fs.promises.readFile(filePath);
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Security-Policy': RENDERER_CSP,
          'X-Content-Type-Options': 'nosniff'
        }
      });
    } catch (err) {
      console.error('app:// protocol error:', err);
      return new Response('Not Found', { status: 404 });
    }
  });
}

function createTrayIcon() {
  // macOS 优先使用专用单色模板托盘图标（Electron 会自动识别同目录下的 tray-mac@2x.png 适配 Retina）
  if (process.platform === 'darwin') {
    const macTrayPath = path.join(__dirname, 'build', 'tray-mac.png');
    if (fs.existsSync(macTrayPath)) {
      const img = nativeImage.createFromPath(macTrayPath);
      if (!img.isEmpty()) {
        img.setTemplateImage(true);
        return img;
      }
    }
  }
  // 其它平台或回退：使用 tray.png
  const customPath = path.join(__dirname, 'build', 'tray.png');
  if (fs.existsSync(customPath)) {
    const img = nativeImage.createFromPath(customPath);
    if (!img.isEmpty()) return img;
  }
  // 回退到应用大图标时缩放到托盘合适尺寸
  const traySize = process.platform === 'darwin' ? 18 : 16;
  const appIconPath = path.join(__dirname, 'build', 'icon.png');
  if (fs.existsSync(appIconPath)) {
    const img = nativeImage.createFromPath(appIconPath);
    if (!img.isEmpty()) return img.resize({ width: traySize, height: traySize });
  }
  return nativeImage.createFromDataURL(`data:image/png;base64,${FALLBACK_TRAY_PNG_BASE64}`);
}

function setupTray() {
  if (tray) return;
  tray = new Tray(createTrayIcon());
  tray.setToolTip('Enterprise E2EE IM');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => showMainWindow()
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => showMainWindow());
}

function showMainWindow() {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow() {
  const appIconPath = path.join(__dirname, 'build', 'icon.png');
  const hasAppIcon = fs.existsSync(appIconPath);

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 620,
    title: 'Enterprise E2EE IM',
    autoHideMenuBar: true,
    // macOS 隐藏原生标题栏，保留交通灯按钮（左上角）；内容区需为交通灯留出避让空间
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' } : {}),
    ...(hasAppIcon ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // Never allow untrusted popups or in-app navigation to external websites
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowedOrigin = DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : APP_ORIGIN;
    try {
      if (new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
        if (isAllowedExternalUrl(url)) {
          shell.openExternal(url);
        }
      }
    } catch (_) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  // 发布版禁用 DevTools（开发版保留）：拦截打开快捷键 + devtools-opened 兜底关闭
  if (app.isPackaged) {
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow.webContents.closeDevTools();
    });
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = (input.key || '').toLowerCase();
      const isInspectShortcut =
        key === 'f12' ||
        (input.meta && input.alt && key === 'i') ||                  // macOS Cmd+Opt+I
        ((input.ctrl || input.meta) && input.shift && key === 'i') || // Ctrl/Cmd+Shift+I
        ((input.ctrl || input.meta) && input.shift && key === 'j');   // Ctrl/Cmd+Shift+J (Console)
      if (isInspectShortcut) event.preventDefault();
    });
  }

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('focus', () => {
    mainWindow.flashFrame(false);
    broadcastWindowActive();
  });
  for (const evt of ['blur', 'show', 'hide', 'minimize', 'restore']) {
    mainWindow.on(evt, broadcastWindowActive);
  }

  if (DEV_SERVER_URL) {
    mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    mainWindow.loadURL(`${APP_ORIGIN}/index.html`);
  }
}

function formatDesktopDeviceName() {
  const rawHost = (os.hostname() || '').replace(/\.local$/i, '').trim();
  const osLabel =
    process.platform === 'darwin'
      ? 'macOS'
      : process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'linux'
          ? 'Linux'
          : process.platform;
  return rawHost ? `${rawHost} (${osLabel})` : `Enterprise Desktop (${osLabel})`;
}

// 窗口是否处于用户可见且聚焦状态：桌面端隐藏到托盘/最小化/失焦时均视为“隐藏”，
// 用于替代渲染进程不可靠的 document.hidden（Electron 隐藏窗口时不会触发 visibilitychange）
function isWindowActive() {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
    && !mainWindow.isMinimized() && mainWindow.isFocused());
}

function broadcastWindowActive() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:window-active-changed', isWindowActive());
  }
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-device-name', () => formatDesktopDeviceName());
  ipcMain.handle('desktop:is-window-active', () => isWindowActive());

  ipcMain.handle('desktop:get-config', async () => {
    const cfg = readConfig();
    return {
      homeserverUrl: cfg.homeserverUrl || DEFAULT_HOMESERVER_URL,
      notificationsEnabled: cfg.notificationsEnabled !== false,
      safeStorageAvailable: await checkSafeStorageAvailable()
    };
  });

  ipcMain.handle('desktop:set-notifications-enabled', (_event, enabled) => {
    const cfg = readConfig();
    cfg.notificationsEnabled = Boolean(enabled);
    writeConfig(cfg);
    return cfg.notificationsEnabled;
  });

  ipcMain.handle('desktop:set-homeserver-url', (_event, url) => {
    const clean = typeof url === 'string' ? url.trim().replace(/\/$/, '') : '';
    const cfg = readConfig();
    cfg.homeserverUrl = clean || DEFAULT_HOMESERVER_URL;
    writeConfig(cfg);
    return cfg.homeserverUrl;
  });

  ipcMain.handle('desktop:load-sessions', async () => {
    try {
      const file = getSessionsPath();
      if (!fs.existsSync(file)) {
        return { ok: true, sessions: null };
      }
      const raw = fs.readFileSync(file);
      if (await checkSafeStorageAvailable()) {
        const plain = safeStorage.decryptString(raw);
        return { ok: true, sessions: JSON.parse(plain) };
      }
      return { ok: false, reason: 'safeStorage unavailable', sessions: null };
    } catch (err) {
      console.error('Failed to load encrypted sessions:', err);
      return { ok: false, reason: err.message, sessions: null };
    }
  });

  ipcMain.handle('desktop:save-sessions', async (_event, sessionsObj) => {
    try {
      if (!(await checkSafeStorageAvailable())) {
        return { ok: false, reason: 'safeStorage unavailable' };
      }
      const file = getSessionsPath();
      if (!sessionsObj || Object.keys(sessionsObj).length === 0) {
        if (fs.existsSync(file)) fs.unlinkSync(file);
        return { ok: true };
      }
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      const encrypted = safeStorage.encryptString(JSON.stringify(sessionsObj));
      fs.writeFileSync(file, encrypted);
      return { ok: true };
    } catch (err) {
      console.error('Failed to save encrypted sessions:', err);
      return { ok: false, reason: err.message };
    }
  });

  ipcMain.on('desktop:set-badge-count', (_event, count) => {
    const safeCount = Math.max(0, Number(count) || 0);
    if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(safeCount);
    }
  });

  ipcMain.on('desktop:show-notification', (_event, payload) => {
    const cfg = readConfig();
    if (cfg.notificationsEnabled === false) return;
    if (!Notification.isSupported()) return;
    const title = String(payload?.title || 'Enterprise E2EE IM');
    const body = String(payload?.body || '');
    const roomId = payload?.roomId || null;
    const eventId = payload?.eventId || null;

    if (mainWindow && !mainWindow.isFocused()) {
      mainWindow.flashFrame(true);
    }

    const n = new Notification({ title, body });
    n.on('click', () => {
      showMainWindow();
      if (roomId && mainWindow) {
        mainWindow.webContents.send('desktop:notification-click', { roomId, eventId });
      }
    });
    n.show();
  });

  ipcMain.handle('desktop:search-index-upsert', (_event, { userId, items }) => {
    return getSearchDb().upsertMessages(userId, items);
  });

  ipcMain.handle('desktop:search-index-remove', (_event, { userId, eventId }) => {
    getSearchDb().removeMessage(userId, eventId);
    return true;
  });

  ipcMain.handle('desktop:search-index-query', (_event, { userId, query, roomId, limit }) => {
    return getSearchDb().searchMessages(userId, { query, roomId, limit });
  });

  ipcMain.handle('desktop:search-index-clear', (_event, { userId }) => {
    getSearchDb().clearUser(userId);
    return true;
  });

  ipcMain.handle('desktop:open-external', (_event, url) => {
    if (isAllowedExternalUrl(url)) {
      return shell.openExternal(url);
    }
    return false;
  });

  ipcMain.handle('desktop:open-decrypted-file', async (_event, payload) => {
    const rawName = String(payload?.fileName || 'attachment.bin');
    const safeName = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'attachment.bin';
    const bytes = payload?.data;
    if (!bytes) {
      throw new Error('Missing decrypted file data');
    }
    const dir = getDecryptedTempDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const targetPath = path.join(dir, `${Date.now()}-${safeName}`);
    await fs.promises.writeFile(targetPath, Buffer.from(bytes), { mode: 0o600 });
    const errMsg = await shell.openPath(targetPath);
    if (errMsg) {
      await fs.promises.unlink(targetPath).catch(() => {});
      throw new Error(errMsg);
    }
    return targetPath;
  });

  // ==================== Decrypted Media Cache (userData/media/<userId>) ====================
  // key 为渲染进程算好的 sha256(userId+mxcUrl) hex；Matrix 媒体不可变，缓存安全。
  // 缓存按登录用户分目录隔离；写入采用临时文件 + rename 原子替换；目录/文件权限 0700/0600。

  ipcMain.handle('desktop:media-cache-read', async (_event, payload) => {
    const key = String(payload?.key || '');
    if (!/^[0-9a-f]{64}$/.test(key)) {
      return { ok: false };
    }
    try {
      const data = await fs.promises.readFile(path.join(getMediaCacheUserDir(payload?.userId), key));
      return { ok: true, data };
    } catch (_) {
      return { ok: false };
    }
  });

  ipcMain.handle('desktop:media-cache-write', async (_event, payload) => {
    const key = String(payload?.key || '');
    const bytes = payload?.data;
    if (!/^[0-9a-f]{64}$/.test(key) || !bytes || bytes.byteLength === 0) {
      return { ok: false };
    }
    if (bytes.byteLength > 128 * 1024 * 1024) {
      return { ok: false };
    }
    try {
      const dir = getMediaCacheUserDir(payload?.userId);
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      const tmpPath = path.join(dir, `${key}.tmp`);
      await fs.promises.writeFile(tmpPath, Buffer.from(bytes), { mode: 0o600 });
      await fs.promises.rename(tmpPath, path.join(dir, key));
      return { ok: true };
    } catch (_) {
      return { ok: false };
    }
  });

  ipcMain.handle('desktop:media-cache-clear', async (_event, userId) => {
    try {
      await fs.promises.rm(getMediaCacheUserDir(userId), { recursive: true, force: true });
      return { ok: true };
    } catch (_) {
      return { ok: false };
    }
  });

  ipcMain.handle('desktop:media-cache-usage', async (_event, userId) => {
    try {
      const dir = getMediaCacheUserDir(userId);
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      let bytes = 0;
      let count = 0;
      for (const ent of entries) {
        if (!ent.isFile() || ent.name.endsWith('.tmp')) continue;
        const st = await fs.promises.stat(path.join(dir, ent.name));
        bytes += st.size;
        count += 1;
      }
      return { ok: true, bytes, count };
    } catch (_) {
      // 目录不存在视为空缓存
      return { ok: true, bytes: 0, count: 0 };
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    cleanupDecryptedTempDir();

    const allowedOrigin = DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : APP_ORIGIN;
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      let origin = '';
      try {
        origin = new URL(webContents.getURL()).origin;
      } catch (_) {}
      const allowedPermissions = new Set(['media', 'notifications']);
      callback(origin === allowedOrigin && allowedPermissions.has(permission));
    });

    if (process.platform === 'darwin' && app.dock) {
      const appIconPath = path.join(__dirname, 'build', 'icon.png');
      if (fs.existsSync(appIconPath)) {
        app.dock.setIcon(appIconPath);
      }
    }
    if (!DEV_SERVER_URL) {
      registerAppProtocol();
    }
    registerIpcHandlers();
    setupTray();
    createMainWindow();

    app.on('activate', () => {
      showMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    cleanupDecryptedTempDir();
    if (searchDb) {
      searchDb.closeAll();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}
