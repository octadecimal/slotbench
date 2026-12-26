import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4284';
export default defineConfig({
  testDir: './tests/browser',
  use: { baseURL },
  webServer: {
    command: 'npm run preview -- --port 4284',
    url: baseURL,
  },
});
