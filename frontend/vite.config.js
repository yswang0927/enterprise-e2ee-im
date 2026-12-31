import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

function adminSpaFallbackPlugin() {
  return {
    name: 'admin-spa-fallback',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url) {
          const urlPath = req.url.split('?')[0];
          if (urlPath === '/admin' || urlPath === '/admin/' || urlPath.startsWith('/admin/')) {
            req.url = '/admin.html';
          }
        }
        next();
      });
    }
  };
}

export default defineConfig(() => {
  const isElectron = process.env.BUILD_TARGET === 'electron';
  const isMobile = process.env.BUILD_TARGET === 'mobile';

  return {
    plugins: [react(), ...(isElectron || isMobile ? [] : [adminSpaFallbackPlugin()])],
    optimizeDeps: {
      // Critical: do not pre-bundle matrix-sdk-crypto-wasm so its .wasm binary loads cleanly
      exclude: ['@matrix-org/matrix-sdk-crypto-wasm']
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/_matrix': {
          target: 'http://localhost:8008',
          changeOrigin: true
        },
        '/.well-known': {
          target: 'http://localhost:8008',
          changeOrigin: true
        },
        '/actuator': {
          target: 'http://localhost:8008',
          changeOrigin: true
        }
      }
    },
    build: {
      // mobile → frontend/dist（供 Capacitor webDir 使用）；
      // electron → desktop/renderer；默认（Web 服务端部署）→ Spring Boot 静态资源目录
      outDir: isElectron ? '../desktop/renderer' : isMobile ? 'dist' : '../src/main/resources/static',
      emptyOutDir: true,
      rollupOptions: {
        input: isElectron || isMobile
          ? { main: resolve(__dirname, 'index.html') }
          : {
              main: resolve(__dirname, 'index.html'),
              admin: resolve(__dirname, 'admin.html')
            }
      }
    }
  };
});
