const { contextBridge, ipcRenderer } = require('electron');

// macOS 隐藏原生标题栏后，为交通灯按钮在左侧栏顶部预留避让空间（见 styles.css）
if (process.platform === 'darwin') {
  const markMacHiddenTitlebar = () => {
    if (document.documentElement) {
      document.documentElement.classList.add('macos-hidden-titlebar');
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markMacHiddenTitlebar, { once: true });
  } else {
    markMacHiddenTitlebar();
  }
}

contextBridge.exposeInMainWorld('enterpriseDesktop', {
  isDesktop: true,
  platform: process.platform,
  getDeviceName: () => ipcRenderer.invoke('desktop:get-device-name'),
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  setHomeserverUrl: (url) => ipcRenderer.invoke('desktop:set-homeserver-url', url),
  setNotificationsEnabled: (enabled) => ipcRenderer.invoke('desktop:set-notifications-enabled', enabled),
  loadSessions: () => ipcRenderer.invoke('desktop:load-sessions'),
  saveSessions: (sessionsObj) => ipcRenderer.invoke('desktop:save-sessions', sessionsObj),
  setBadgeCount: (count) => ipcRenderer.send('desktop:set-badge-count', count),
  showNotification: (payload) => ipcRenderer.send('desktop:show-notification', payload),
  isWindowActive: () => ipcRenderer.invoke('desktop:is-window-active'),
  onWindowActiveChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, active) => callback(active);
    ipcRenderer.on('desktop:window-active-changed', listener);
    return () => ipcRenderer.removeListener('desktop:window-active-changed', listener);
  },
  onNotificationClick: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('desktop:notification-click', listener);
    return () => ipcRenderer.removeListener('desktop:notification-click', listener);
  },
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  openDecryptedFile: (payload) => ipcRenderer.invoke('desktop:open-decrypted-file', payload),
  mediaCacheRead: (userId, key) => ipcRenderer.invoke('desktop:media-cache-read', { userId, key }),
  mediaCacheWrite: (userId, key, data) => ipcRenderer.invoke('desktop:media-cache-write', { userId, key, data }),
  mediaCacheClear: (userId) => ipcRenderer.invoke('desktop:media-cache-clear', userId),
  mediaCacheUsage: (userId) => ipcRenderer.invoke('desktop:media-cache-usage', userId),
  searchIndexUpsert: (userId, items) => ipcRenderer.invoke('desktop:search-index-upsert', { userId, items }),
  searchIndexRemove: (userId, eventId) => ipcRenderer.invoke('desktop:search-index-remove', { userId, eventId }),
  searchIndexQuery: (userId, options) => ipcRenderer.invoke('desktop:search-index-query', { userId, ...options }),
  searchIndexClear: (userId) => ipcRenderer.invoke('desktop:search-index-clear', { userId })
});
