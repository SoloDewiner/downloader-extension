import { defineConfig } from '@playwright/test';

// Headless only (learnings/001): the extension fixture launches bundled Chromium itself.
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  outputDir: 'test-results/artifacts',
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  timeout: 30_000,
});
