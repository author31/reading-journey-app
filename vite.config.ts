import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = `http://127.0.0.1:${process.env.PORT ?? 5175}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': api, '/pdfjs-assets': api },
  },
  build: { outDir: 'dist', chunkSizeWarningLimit: 3000 },
});
