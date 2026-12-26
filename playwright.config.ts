import { defineConfig } from '@playwright/test';

// The screens run on the demo build: the real database engine inside the page, made-up data, new for every test.
export default defineConfig({
  testDir: 'tests/browser', fullyParallel: true, forbidOnly: !!process.env.CI, reporter: 'line', timeout: 60_000,
  use: { baseURL: 'http://localhost:4173', trace: 'retain-on-failure', launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  projects: [{ name: 'desktop', use: { viewport: { width: 1280, height: 820 } } }, { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } }],
  webServer: { command: 'npm run build:demo && npx vite preview web --outDir ../dist-demo --port 4173', url: 'http://localhost:4173', reuseExistingServer: !process.env.CI },
});
