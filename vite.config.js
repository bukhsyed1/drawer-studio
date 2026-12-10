import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

// Dev-only helper: POST /__save?name=x.3mf writes the body to ./exports (used for testing exports).
const saveExports = {
  name: 'save-exports',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__save', (req, res) => {
      const name = path.basename(new URL(req.url, 'http://x').searchParams.get('name') || 'export.3mf');
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        fs.mkdirSync('exports', { recursive: true });
        fs.writeFileSync(path.join('exports', name), Buffer.concat(chunks));
        res.end('ok');
      });
    });
  },
};

// Relative base so the build works as a static zip (e.g. MakerLab's sandboxed iframe).
export default defineConfig({
  base: './',
  plugins: [saveExports],
  optimizeDeps: { exclude: ['manifold-3d'] },
  build: { target: 'es2022', assetsInlineLimit: 0 },
  server: { port: 5191, strictPort: true, watch: { usePolling: true, interval: 300 } },
});
