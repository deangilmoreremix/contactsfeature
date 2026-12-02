import { defineConfig, configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
    // Playwright specs (tests/playwright) are run by `playwright test`, not vitest
    exclude: [...configDefaults.exclude, 'tests/playwright/**', 'dist_publish/**', 'public_dist/**'],
  },
});