import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Collab',
        short_name: 'Collab',
        description:
          'Open your notes with a friend. Point at the exact thing you do not understand. Work it out together, and keep the explanation.',
        theme_color: '#F8F7F4',
        background_color: '#F8F7F4',
        display: 'standalone',
        start_url: '/hub',
        icons: [
          { src: '/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' },
          { src: '/icon-512.svg', sizes: '512x512', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,svg,mjs,woff2}'],
        globIgnores: [
          '**/*Diagram*.js',
          '**/cytoscape*.js',
          '**/elk*.js',
          '**/cose-bilkent*.js',
          '**/dagre*.js',
          '**/KaTeX_*.woff2',
          '**/rnnoise*',
          '**/sql-wasm*',
        ],
        navigateFallbackDenylist: [/^\/api\//, /^\/ws\//],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
});
