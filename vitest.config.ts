import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/**/*.d.ts', 'src/index.ts', 'src/**/index.ts'],
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      // Just below the measured values (93.74 / 88.11 / 87.54 / 97.48): a regression guard, enforced only by `pnpm run coverage`.
      thresholds: { statements: 93, branches: 87, functions: 87, lines: 97 },
    },
  },
});
