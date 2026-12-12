import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

export default defineConfig({
  plugins: [react(), {
    name: 'opencc-notices',
    generateBundle() {
      const source = ['LICENSE', 'THIRD_PARTY_LICENSES.md'].map((name) =>
        readFileSync(new URL('./node_modules/opencc-js/' + name, import.meta.url), 'utf8')).join('\n\n');
      this.emitFile({ type: 'asset', fileName: 'licenses/opencc-js.txt', source });
    },
  }],
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome110', chunkSizeWarningLimit: 1200 },
  // The mock reads Spark's helper for apps from the Go side's folder.
  server: { port: 5199, strictPort: true, fs: { allow: ['..'] } },
});
