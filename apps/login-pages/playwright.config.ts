import { defineConfig, devices } from "@playwright/test";
import { previewURL, products } from "./products.ts";

export default defineConfig({
  testDir: "browser",
  forbidOnly: Boolean(process.env.CI),
  workers: 2,
  reporter: "list",
  use: { trace: "retain-on-failure" },
  projects: products.map((product) => ({
    name: product,
    use: { ...devices["Desktop Chrome"], baseURL: previewURL(product) },
  })),
  webServer: products.map((product, index) => ({
    command: `node scripts/preview.ts ${product} ${4392 + index}`,
    url: previewURL(product),
    reuseExistingServer: false,
  })),
});
