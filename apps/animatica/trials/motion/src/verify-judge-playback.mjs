import { cpSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startJudgeServer } from "../dist/judge-server.js";

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..", "..", "..");
const { chromium } = require(
  join(
    REPO_ROOT,
    "node_modules/.pnpm/playwright@1.66.1/node_modules/playwright/index.js",
  ),
);

const fixedDir = process.argv[2] ?? "C:/code/animatica-motion-trial/runs-fixed";
const sourceStateDir =
  process.argv[3] ?? "C:/code/animatica-motion-trial/judge-state";
const rehearsalState = "C:/code/animatica-motion-trial/judge-state-rehearsal";

rmSync(rehearsalState, { recursive: true, force: true });
mkdirSync(rehearsalState, { recursive: true });
cpSync(
  join(sourceStateDir, "judge-public-items.json"),
  join(rehearsalState, "judge-public-items.json"),
);
cpSync(
  join(sourceStateDir, "judge-key.json"),
  join(rehearsalState, "judge-key.json"),
);

const { server, url } = await startJudgeServer({
  port: 14178,
  mode: "fixed",
  fixedDir,
  stateDir: rehearsalState,
});

const browser = await chromium.launch();

try {
  // 1) A1-A3 Browser resilience tests: slow server, double tap on None, failing save + Next + Try again, two windows 409, reload
  {
    const ctx1 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const ctx2 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    let mode = "slow"; // "slow" | "fail" | "normal"
    await p1.route("**/api/judge", async (route) => {
      if (mode === "fail") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated server failure" }),
        });
        return;
      }
      if (mode === "slow") {
        await new Promise((r) => setTimeout(r, 350));
      }
      await route.continue();
    });

    await p1.goto(url, { waitUntil: "networkidle" });
    await p1.click("#btn-start");

    // Double tap on None while slow -> must advance only 1 item (to item 2 of 28)
    await p1.click("#btn-none");
    await p1.click("#btn-none");
    await p1.waitForFunction(
      () =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("2 of 28"),
      { timeout: 5000 },
    );

    // Failing save + Next -> stays on item 2 with Try again, then succeeds on retry
    mode = "fail";
    await p1.click('button[data-slot="A"]');
    await p1.waitForSelector("#save-error", { state: "visible" });
    await p1.click("#btn-next");
    await p1.waitForTimeout(200);
    const progAfterFail = await p1.textContent("#progress-line");
    if (!progAfterFail?.startsWith("2 of 28")) {
      throw new Error(`Expected to stay on item 2, got: ${progAfterFail}`);
    }
    mode = "normal";
    await p1.click("#btn-retry-save");
    await p1.waitForFunction(() => {
      const el = document.getElementById("save-error");
      return el && el.style.display === "none";
    });
    await p1.click("#btn-next");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("3 of 28"),
    );

    // Two windows: p2 saves item 3, then p1 saves item 3 -> 409, drops waiting saves, shows newer answer
    await p2.goto(url, { waitUntil: "networkidle" });
    await p2.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("3 of 28"),
    );
    await p2.click("#btn-none");
    await p2.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("4 of 28"),
    );

    // Slow down p1 and queue two clicks on item 3 -> first gets 409, second is dropped
    mode = "slow";
    await p1.click('button[data-slot="A"]');
    await p1.click('button[data-slot="B"]');
    await p1.waitForSelector("#save-error", { state: "visible" });
    const conflictMsg = await p1.textContent("#save-error-text");
    if (!conflictMsg?.includes("Saved from another window")) {
      throw new Error(`Expected 409 message, got: ${conflictMsg}`);
    }

    // Reload p1 -> lands on first unjudged item (item 4 of 28)
    mode = "normal";
    await p1.reload({ waitUntil: "networkidle" });
    const progReload = await p1.textContent("#progress-line");
    if (!progReload?.startsWith("4 of 28")) {
      throw new Error(`Expected reload on 4 of 28, got: ${progReload}`);
    }

    await ctx1.close();
    await ctx2.close();
    console.log("A1-A3 resilience checks PASSED");
  }

  // 2) A4-A5 Full playback check across all 56 items of both rounds (fresh rehearsal state)
  rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
  rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  const failedRequests = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") pageErrors.push(`console.error: ${msg.text()}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().includes("/api/judge")) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  await page.goto(url, { waitUntil: "networkidle" });
  await page.click("#btn-start");
  const casesResp = await (await fetch(`${url}/api/cases`)).json();

  const table = [];
  const stillList = [];
  let emptyDrawCount = 0;

  for (let rIdx = 0; rIdx < casesResp.rounds.length; rIdx++) {
    const round = casesResp.rounds[rIdx];
    for (let i = 0; i < round.items.length; i++) {
      const it = round.items[i];
      await page.waitForSelector("#versions-grid .version-card");
      await page.waitForFunction(
        () => {
          const cards = [
            ...document.querySelectorAll("#versions-grid .version-card"),
          ];
          const expected = cards.filter(
            (c) => !c.querySelector(".empty-msg"),
          ).length;
          const canvases = cards.filter((c) => c.querySelector("canvas")).length;
          return canvases === expected;
        },
        { timeout: 15000 },
      );
      await page.waitForTimeout(80);

      const cards = page.locator("#versions-grid .version-card");
      const count = await cards.count();
      const snap1 = [];
      for (let k = 0; k < count; k++) {
        const card = cards.nth(k);
        const btn = card.locator("button[data-slot]");
        if ((await btn.count()) === 0) {
          snap1.push({ slotId: null, buf: null });
          continue;
        }
        snap1.push({
          slotId: await btn.getAttribute("data-slot"),
          buf: await card.locator("canvas").screenshot(),
        });
      }
      await page.waitForTimeout(450);
      const snap2 = [];
      for (let k = 0; k < count; k++) {
        if (!snap1[k].slotId) {
          snap2.push(null);
          continue;
        }
        snap2.push(await cards.nth(k).locator("canvas").screenshot());
      }

      const playableSlots = [];
      const stills = [];
      for (let k = 0; k < count; k++) {
        if (!snap1[k].slotId) continue;
        playableSlots.push(snap1[k].slotId);
        if (snap1[k].buf.length <= 2000) emptyDrawCount++;
        if (Buffer.compare(snap1[k].buf, snap2[k]) === 0) {
          stills.push(snap1[k].slotId);
          stillList.push(
            `R${rIdx + 1} ${it.itemId} (${it.subjectName}) slot ${snap1[k].slotId}`,
          );
        }
      }
      table.push(
        `R${rIdx + 1} ${it.itemId} (${it.subjectName}) fit=${it.fitFactor}: ${playableSlots.join(",")} (${playableSlots.length}/4)${stills.length ? ` [still: ${stills.join(",")}]` : ""}`,
      );
      await page.click("#btn-none");
      await page.waitForTimeout(50);
    }
    if (rIdx === 0) {
      await page.waitForSelector("#btn-another-round", { state: "visible" });
      await page.click("#btn-another-round");
    }
  }

  console.log("pageErrors:", pageErrors.length, pageErrors);
  console.log("failedRequests:", failedRequests.length, failedRequests);
  console.log("emptyDrawCount:", emptyDrawCount);
  console.log("stillList:", stillList);
  console.log("TABLE:\n" + table.join("\n"));
  if (pageErrors.length > 0 || failedRequests.length > 0 || emptyDrawCount > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  server.close();
  rmSync(rehearsalState, { recursive: true, force: true });
}
