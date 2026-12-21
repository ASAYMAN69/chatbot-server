import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

const mpaCleanUrls: Plugin = {
  name: 'mpa-clean-urls',
  configureServer(server) {
    const pages: Record<string, string> = {
      '/': '/overview.html',
      '/overview': '/overview.html',
      '/keys': '/keys.html',
      '/logs': '/logs.html',
      '/settings': '/settings.html',
      '/login': '/login.html',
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
      '/api': {
        target: 'http://127.0.0.1:3000',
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
