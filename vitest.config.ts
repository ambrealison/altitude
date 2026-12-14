import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'pipeline/test/**/*.test.ts', 'app/src/**/*.test.ts'],
    environment: 'node',
    // No test may reach a real model provider (the subscription quota or the paid API): tests that
    // need one stub these variables and inject a fake CLI runner or a mocked fetch.
    env: { CLAUDE_CODE_OAUTH_TOKEN: '', ALTITUDE_CLI_LOCAL: '', ANTHROPIC_API_KEY: '' },
  },
});
