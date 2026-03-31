import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/__tests__/helpers/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 15_000,
    env: {
      TEST_LLM_MODE: process.env['TEST_LLM_MODE'] ?? 'scripted',
    },
  },
  resolve: {
    alias: {
      '@finai/shared-types': resolve(__dirname, '../shared-types/src/index.ts'),
      '@finai/llm-router':   resolve(__dirname, '../llm-router/src/index.ts'),
      '@finai/calendar':     resolve(__dirname, '../calendar/src/index.ts'),
      '@finai/database':     resolve(__dirname, '../database/src/index.ts'),
      '@finai/broker':       resolve(__dirname, '../broker/src/index.ts'),
      '@finai/market-data':  resolve(__dirname, '../market-data/src/index.ts'),
      '@finai/analytics':    resolve(__dirname, '../analytics/src/index.ts'),
    },
  },
});
