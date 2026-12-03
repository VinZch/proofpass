import { defineConfig } from '@playwright/test';
import { chromiumExecutable } from './scripts/browser-launcher.mjs';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: true,
  workers: 2,
  timeout: 90000,
  outputDir: 'artifacts/test-output/playwright',
  use: {
    launchOptions: { executablePath: chromiumExecutable() },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
