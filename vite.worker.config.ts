import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/worker/index.ts',
      formats: ['cjs'],
      fileName: () => 'library_worker.js',
    },
    rollupOptions: {
      external: ['better-sqlite3', 'sqlite-vec', 'koffi', 'sharp', '@janhapke/sharp-electron', 'trash', 'exifr', '@napi-rs/canvas'],
    },
  },
});
