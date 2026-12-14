import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'pipeline/test/**/*.test.ts', 'app/src/**/*.test.ts'],
    environment: 'node',
  },
});
