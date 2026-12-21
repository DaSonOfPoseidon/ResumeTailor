import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // DB-backed tests share the host; the defaults timed out under load (hooks start Postgres containers)
  test: { globals: true, root: './', testTimeout: 20_000, hookTimeout: 120_000 },
  plugins: [
    // Nest's dependency injection needs the decorator metadata that esbuild does not emit
    swc.vite({ module: { type: 'es6' } }),
  ],
  resolve: {
    alias: {
      // tests run against the shared source, so they need no build step first
      '@resumetailor/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
});
