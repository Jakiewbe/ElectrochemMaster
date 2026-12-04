import { defineConfig } from 'vitest/config';
import { realpathSync } from 'node:fs';
import { cwd } from 'node:process';

export default defineConfig({
  root: realpathSync(cwd()),
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    // Private, data-dependent historical audits are explicitly opt-in; they
    // write analysis artifacts and are not portable application regressions.
    exclude: ['tests/qualification/**', 'tests/performance/**', 'node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: ['src/science/**/*.ts'],
      exclude: ['src/science/**/*.test.ts'],
    },
  },
});
