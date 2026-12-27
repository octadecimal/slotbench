import { defineConfig, devices } from "@playwright/test";

const port = process.env.MOTION_E2E_PORT ?? "5386";
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "e2e",
  snapshotPathTemplate: "{testDir}/pictures/{arg}{ext}",
  outputDir: "../../../node_modules/.cache/motion/playwright",
  forbidOnly: Boolean(process.env.CI),
  use: {
    ...devices["Desktop Chrome"],
    baseURL: url,
    launchOptions: { args: ["--use-angle=swiftshader"] },
  },
  webServer: {
    command: `vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${url}/demo/`,
  },
});
