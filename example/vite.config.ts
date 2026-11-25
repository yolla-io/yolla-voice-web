import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rolldownOptions: {
      input: [
        fileURLToPath(new URL('./index.html', import.meta.url)),
        fileURLToPath(new URL('./minimal/index.html', import.meta.url)),
      ],
    },
  },
  server: {
    host: 'localhost',
    port: 5173,
    proxy: {
      '^/demo-token$': {
        target: 'https://demo.yolla.io',
        changeOrigin: true,
        rewrite: () => '/api/calls',
      },
    },
  },
});
