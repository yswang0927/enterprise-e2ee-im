/**
 * Enterprise E2EE IM — 手写 Service Worker（PWA 离线壳）
 *
 * 策略：
 * 1. 导航请求（HTML）：network-first，离线时回退缓存的 '/' 壳；
 * 2. 同源静态资源（带 hash 的 Vite 产物）：stale-while-revalidate ——
 *    先回缓存保证秒开，同时后台拉新版本更新缓存；
 * 3. /_matrix、/api、/.well-known 等动态请求绝不缓存（消息/鉴权必须实时）；
 * 4. 仅缓存同源 GET。
 *
 * 版本升级：改 CACHE_VERSION，activate 阶段自动清理旧缓存。
 * 注意：仅在 Vite 生产构建中注册（见 main.jsx），开发模式下不注册以免干扰 HMR。
 */

const CACHE_VERSION = 'e2ee-im-v1';
const SHELL_URL = '/';

const PRECACHE_URLS = [
  SHELL_URL,
  '/manifest.webmanifest',
  '/assets/pwa-192.png',
  '/assets/pwa-512.png',
  '/assets/pwa-maskable-512.png',
  '/assets/logo.png'
];

/** 命中即缓存的静态资源判定：带扩展名的同源资源（Vite 产物 JS/CSS/字体/图片） */
function isStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  const path = url.pathname;
  if (path.startsWith('/assets/')) return true;
  return /\.[0-9a-fA-F]{8}\.(js|css)$/.test(path) || /\.(js|css|png|jpg|svg|woff2?|ttf|ico|webp)$/.test(path);
}

/** 绝不缓存的动态/API 路径 */
function isDynamicApi(url) {
  const path = url.pathname;
  return (
    path.startsWith('/_matrix') ||
    path.startsWith('/api') ||
    path.startsWith('/.well-known') ||
    path.startsWith('/socket.io')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  // 动态 API 直接放行，不经过 SW
  if (isDynamicApi(url)) return;

  // 导航请求：network-first，离线回退壳页
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(SHELL_URL, copy));
          return res;
        })
        .catch(() => caches.match(SHELL_URL))
    );
    return;
  }

  // 同源静态资源：stale-while-revalidate
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const fetchAndUpdate = fetch(request)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || fetchAndUpdate;
      })
    );
  }
});
