import { rmSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const PORT = 4390;
const STATE = ".browser-state";

process.env.SLOTBENCH_STATE = STATE;
// Workers load this file too; only the main process starts from an empty database.
if (process.env.TEST_WORKER_INDEX === undefined) rmSync(STATE, { recursive: true, force: true });

export default defineConfig({
  testDir: "browser",
  forbidOnly: Boolean(process.env.CI),
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    ...(process.env.SLOTBENCH_LOCAL_BROWSERS === "1" ? [
      { name: "firefox", use: { ...devices["Desktop Firefox"] } },
      { name: "webkit", use: { ...devices["Desktop Safari"] } },
    ] : []),
  ],
  webServer: {
    command: `node scripts/migrate-local.ts && node node_modules/cf/bin/cf dev --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    // On Linux and macOS, `cf dev` runs Vite in a process group of its own.
    // Playwright's default SIGKILL misses that group, and Playwright then waits
    // forever for the output pipe Vite still holds. On SIGTERM, `cf` stops Vite
    // and workerd itself, by force after 5 seconds, so allow longer than that.
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
  },
});
