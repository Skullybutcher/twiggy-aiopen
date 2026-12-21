import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    // Integration suites share Neon; serialize files while preserving in-test races.
    fileParallelism: false,
    include: ['tests/**/*.test.ts'],
  },
});
