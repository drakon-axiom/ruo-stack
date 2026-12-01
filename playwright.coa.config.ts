import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e-app',
  testMatch: 'coa-editor.spec.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4182', headless: true },
  webServer: {
    command:
      'pnpm --filter @ruostack/admin-web dev --host 127.0.0.1 --port 4182',
    url: 'http://127.0.0.1:4182',
    reuseExistingServer: true,
  },
});
