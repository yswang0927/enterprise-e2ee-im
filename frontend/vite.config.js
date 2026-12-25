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

export default defineConfig({
  plugins: [react(), adminSpaFallbackPlugin()],
  optimizeDeps: {
    // Critical: do not pre-bundle matrix-sdk-crypto-wasm so its .wasm binary loads cleanly
    exclude: ['@matrix-org/matrix-sdk-crypto-wasm']
  },
  server: {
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
    outDir: '../src/main/resources/static',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        admin: resolve(__dirname, 'admin.html')
      }
    }
  }
});
