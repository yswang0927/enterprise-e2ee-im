import React from 'react';
import { createRoot } from 'react-dom/client';
import { BlueprintProvider } from '@blueprintjs/core';
import '@blueprintjs/core/lib/css/blueprint.css';
import '@blueprintjs/icons/lib/css/blueprint-icons.css';
import "@blueprintjs/select/lib/css/blueprint-select.css";
import './styles.css';
import './client/theme.js';
import App from './App.jsx';
import { L10nProvider } from './l10n';

createRoot(document.getElementById('root')).render(
  <BlueprintProvider>
    <L10nProvider>
      <App />
    </L10nProvider>
  </BlueprintProvider>
);

// PWA：仅生产构建注册 Service Worker（开发模式注册会缓存无 hash 的模块、干扰 HMR）；
// Electron 端 navigator.serviceWorker 不存在或为 file:// 协议时自然跳过；
// Capacitor 移动 App 的离线能力由原生打包保证，禁用 SW 以免 WebView 缓存干扰。
if (import.meta.env.PROD && 'serviceWorker' in navigator && !window.Capacitor?.isNativePlatform?.()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // SW 注册失败不影响应用功能
    });
  });
}
