import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_API_PREFIX, ADMIN_BASE_PATH } from '@chatbot/shared';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

const mpaCleanUrls: Plugin = {
  name: 'mpa-clean-urls',
  configureServer(server) {
    const pages: Record<string, string> = {
      [`${ADMIN_BASE_PATH}/overview`]: '/overview.html',
      [`${ADMIN_BASE_PATH}/keys`]: '/keys.html',
      [`${ADMIN_BASE_PATH}/logs`]: '/logs.html',
      [`${ADMIN_BASE_PATH}/settings`]: '/settings.html',
      [`${ADMIN_BASE_PATH}/login`]: '/login.html',
    };
    server.middlewares.use((req, _res, next) => {
      if (req.url) {
        const [pathname, search] = req.url.split('?');
        const target = pages[pathname ?? ''];
        if (target) {
          req.url = search ? `${target}?${search}` : target;
        }
      }
      next();
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), mpaCleanUrls],
  server: {
    port: 5173,
    proxy: {
      [ADMIN_API_PREFIX]: {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
      [`${ADMIN_BASE_PATH}/ws`]: {
        target: 'http://127.0.0.1:3000',
        ws: true,
        changeOrigin: false,
      },
      '/v1': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
      '/healthz': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        overview: path.resolve(rootDir, 'overview.html'),
        keys: path.resolve(rootDir, 'keys.html'),
        logs: path.resolve(rootDir, 'logs.html'),
        settings: path.resolve(rootDir, 'settings.html'),
        login: path.resolve(rootDir, 'login.html'),
      },
    },
  },
});
