import process from "node:process";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.ANIMATICA_E2E_PORT ?? 5296);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("ANIMATICA_E2E_PORT must be a TCP port number");
}
const url = `http://127.0.0.1:${port.toString()}`;

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: Boolean(process.env.CI),
  ...(process.env.CI ? { reporter: "list" } : {}),
  // CI divides the tests among several runners, one by one instead of file by file.
  fullyParallel: Boolean(process.env.CI),
  // GitHub draws in software and its machines differ by a factor of two. The limit only ends a test that hangs.
  timeout: process.env.CI ? 120_000 : 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: url, browserName: "chromium", trace: "retain-on-failure" },
  webServer: {
    command: `vite preview --mode e2e --port ${port.toString()} --bypass-lock`,
    url,
  },
});
