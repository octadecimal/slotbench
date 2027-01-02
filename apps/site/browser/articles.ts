import path from "node:path";
import { test as base } from "@playwright/test";
import { serveSite } from "../scripts/static-site.ts";

// The paused blog's pages redirect on the Worker, so article tests read the published files directly.
// One server per worker, on an ephemeral port, gives the tests their base URL.
export { expect } from "@playwright/test";
export const test = base.extend<{ baseURL: string }, { siteURL: string }>({
  siteURL: [async ({}, use) => {
    const site = await serveSite(path.join(import.meta.dirname, "../site"));
    try {
      await use(site.url);
    } finally {
      await site.stop();
    }
  }, { scope: "worker" }],
  baseURL: async ({ siteURL }, use) => {
    await use(siteURL);
  },
});
