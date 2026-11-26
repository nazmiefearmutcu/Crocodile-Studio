import { defineConfig } from 'vite';

const backend = 'http://127.0.0.1:8787';

export default defineConfig({
  build: {
    rollupOptions: {
      output: { manualChunks: { charts: ['lightweight-charts'] } },
    },
  },
  server: {
    proxy: {
      '/api': { target: backend, changeOrigin: true, ws: true, headers: { Origin: backend } },
    },
  },
});
