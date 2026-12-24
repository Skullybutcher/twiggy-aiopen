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
    globalSetup: './tests/neon-setup.ts',
    maxWorkers: 2,
    retry: { count: 1, condition: /fetch failed|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|Connect Timeout/i },
    include: ['tests/**/*.test.ts'],
  },
});
