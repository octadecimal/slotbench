import process from "node:process";
import { defineConfig, devices } from "@playwright/test";

const port = process.env.MECHANARIA_STUDIO_E2E_PORT ?? "5276";
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  use: { ...devices["Desktop Chrome"], baseURL: url },
  projects: [
    { name: "studio", testIgnore: "**/storage.test.ts" },
    {
      name: "storage",
      testMatch: "**/storage.test.ts",
      dependencies: ["studio"],
    },
  ],
  webServer: {
    // The preview can stay open while tests use a separate copy and cache.
    command: "vite --mode e2e",
    // Empty, so that the settings of whoever runs the tests count for nothing.
    env: {
      MECHANARIA_STUDIO_PORT: port,
      MECHANARIA_STUDIO_EDIT_PORT: "",
      MECHANARIA_STUDIO_TRY_PORT: "",
      MECHANARIA_STUDIO_FILE: "",
    },
    url,
  },
});
