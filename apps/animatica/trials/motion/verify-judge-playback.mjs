import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { startJudgeServer } from "./dist/judge-server.js";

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

const readAnswersFile = () => {
  const p = join(rehearsalState, "judge-answers.json");
  if (!existsSync(p)) return {};
  return JSON.parse(readFileSync(p, "utf8"));
};

let { server, url } = await startJudgeServer({
  port: 14178,
  mode: "fixed",
  fixedDir,
  stateDir: rehearsalState,
});

const browser = await chromium.launch();

try {
  // 1) Browser tests for draft/single-save design (f10-review-3.md)
  {
    const ctx1 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const ctx2 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    let postMode = "normal"; // "normal" | "slow" | "fail"
    let failGetCases = false;
    await p1.route("**/api/judge", async (route) => {
      if (postMode === "fail") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated save failure" }),
        });
        return;
      }
      if (postMode === "slow") {
        await new Promise((r) => setTimeout(r, 400));
      }
      await route.continue();
    });
    await p1.route("**/api/cases", async (route) => {
      if (failGetCases) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated final GET failure" }),
        });
        return;
      }
      await route.continue();
    });

    await p1.goto(url, { waitUntil: "networkidle" });
    await p1.click("#btn-start");

    // 1) Keep A -> None -> fail -> Try again must save None (not A!)
    postMode = "fail";
    await p1.click('button[data-slot="A"]');
    await p1.click("#btn-none");
    await p1.waitForSelector("#save-error", { state: "visible" });
    const noneSelected = await p1.getAttribute("#btn-none", "aria-pressed");
    if (noneSelected !== "true") {
      throw new Error(
        "Expected None to show selected while unsaved after failure",
      );
    }
    postMode = "normal";
    await p1.click("#btn-retry-save");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("2 of 28"),
    );
    if (readAnswersFile()["r1-item-01"]?.none !== true) {
      throw new Error(
        "Expected r1-item-01 none=true after Keep->None->fail->Retry",
      );
    }

    // 2) Go back to item 1 (saved None) -> Keep B -> Next -> Go back -> untap B -> must show empty + Not saved yet + None works
    await p1.click("#btn-prev");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("1 of 28"),
    );
    await p1.click('button[data-slot="B"]');
    await p1.click("#btn-next");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("2 of 28"),
    );
    await p1.click("#btn-prev");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("1 of 28"),
    );
    await p1.click('button[data-slot="B"]'); // take back saved choice B
    const bPressed = await p1.getAttribute(
      'button[data-slot="B"]',
      "aria-pressed",
    );
    if (bPressed !== "false") {
      throw new Error(
        "Expected saved choice B to be taken back (aria-pressed=false)",
      );
    }
    if (!(await p1.isVisible("#draft-badge"))) {
      throw new Error(
        "Expected Not saved yet badge after taking back saved choice",
      );
    }
    await p1.click("#btn-none");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("2 of 28"),
    );

    // 3) Fast-tap None 12 times (60 ms apart) -> landing item must still animate!
    for (let k = 0; k < 12; k++) {
      await p1.click("#btn-none");
      await p1.waitForTimeout(60);
    }
    await p1.waitForSelector("#versions-grid canvas", { state: "visible" });
    await p1.waitForTimeout(200);
    const fastCanvas1 = await p1
      .locator("#versions-grid canvas")
      .first()
      .screenshot();
    await p1.waitForTimeout(450);
    const fastCanvas2 = await p1
      .locator("#versions-grid canvas")
      .first()
      .screenshot();
    if (Buffer.compare(fastCanvas1, fastCanvas2) === 0) {
      throw new Error("Clips stood still after fast tapping None!");
    }

    // Reset rehearsal answers for remaining checks
    await ctx1.close();
    await ctx2.close();
    rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
    rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
  }
  {
    const ctx1 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const ctx2 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    let postMode = "normal"; // "normal" | "slow" | "fail"
    let failGetCases = false;
    await p1.route("**/api/judge", async (route) => {
      if (postMode === "fail") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated save failure" }),
        });
        return;
      }
      if (postMode === "slow") {
        await new Promise((r) => setTimeout(r, 400));
      }
      await route.continue();
    });
    await p1.route("**/api/cases", async (route) => {
      if (failGetCases) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated final GET failure" }),
        });
        return;
      }
      await route.continue();
    });

    await p1.goto(url, { waitUntil: "networkidle" });
    await p1.click("#btn-start");
    // Draft on Keep A -> nothing sent, reload restores draft with "Not saved yet"
    await p1.click('button[data-slot="A"]');
    if (Object.keys(readAnswersFile()).length !== 0) {
      throw new Error("Draft tap must not write to judge-answers.json");
    }
    await p1.reload({ waitUntil: "networkidle" });
    if (!(await p1.isVisible("#draft-badge"))) {
      throw new Error("Expected Not saved yet badge after reload with draft");
    }

    // Slow save + reload BEFORE server writes -> draft still kept on item 1
    postMode = "slow";
    await p1.click("#btn-next");
    await p1.waitForSelector("#saving-status", { state: "visible" });
    if (!(await p1.isDisabled("#btn-next"))) {
      throw new Error("Controls must be disabled while Saving...");
    }
    await p1.reload({ waitUntil: "networkidle" });
    if (!(await p1.textContent("#progress-line"))?.startsWith("1 of 28")) {
      throw new Error("Expected item 1 after reload mid-save");
    }

    // Double tap on Next -> advances only 1 item (to 2 of 28)
    postMode = "slow";
    await p1.click("#btn-next");
    await p1.click("#btn-next", { force: true });
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("2 of 28"),
    );
    if (!readAnswersFile()["r1-item-01"]?.keptSlots.includes("A")) {
      throw new Error("Expected r1-item-01 kept A in judge-answers.json");
    }

    // Double tap on None -> advances only 1 item (to 3 of 28)
    await p1.click("#btn-none");
    await p1.click("#btn-none", { force: true });
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("3 of 28"),
    );
    if (readAnswersFile()["r1-item-02"]?.none !== true) {
      throw new Error("Expected r1-item-02 none=true in judge-answers.json");
    }

    // Failing None -> then Keep B -> Try again saves Keep B (not None!)
    postMode = "fail";
    await p1.click("#btn-none");
    await p1.waitForSelector("#save-error", { state: "visible" });
    await p1.click('button[data-slot="B"]');
    postMode = "normal";
    await p1.click("#btn-retry-save");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("4 of 28"),
    );
    if (!readAnswersFile()["r1-item-03"]?.keptSlots.includes("B")) {
      throw new Error(
        "Expected r1-item-03 kept B after None->fail->Keep->Retry",
      );
    }

    // Failing save on Next -> stays on item 4, then retry succeeds
    postMode = "fail";
    await p1.click('button[data-slot="C"]');
    await p1.click("#btn-next");
    await p1.waitForSelector("#save-error", { state: "visible" });
    if (!(await p1.textContent("#progress-line"))?.startsWith("4 of 28")) {
      throw new Error("Must stay on item 4 after failed Next");
    }
    postMode = "normal";
    await p1.click("#btn-retry-save");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("5 of 28"),
    );

    // Two windows 409 conflict on item 5
    await p2.goto(url, { waitUntil: "networkidle" });
    await p2.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("5 of 28"),
    );
    await p2.click("#btn-none");
    await p2.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("6 of 28"),
    );
    await p1.click('button[data-slot="A"]');
    await p1.click("#btn-next");
    await p1.waitForSelector("#save-error", { state: "visible" });
    const msg409 = await p1.textContent("#save-error-text");
    if (!msg409?.includes("Saved from another window")) {
      throw new Error(`Expected 409 message, got: ${msg409}`);
    }

    // Server restart preserves saved answers & lands on item 6 of 28
    server.close();
    const restarted = await startJudgeServer({
      port: 14178,
      mode: "fixed",
      fixedDir,
      stateDir: rehearsalState,
    });
    server = restarted.server;
    url = restarted.url;
    await p1.reload({ waitUntil: "networkidle" });
    if (!(await p1.textContent("#progress-line"))?.startsWith("6 of 28")) {
      throw new Error("Expected reload after server restart on 6 of 28");
    }

    // Finish items 6..27
    for (let idx = 6; idx <= 27; idx++) {
      await p1.click("#btn-none");
      await p1.waitForFunction(
        (next) =>
          document
            .getElementById("progress-line")
            ?.textContent?.startsWith(`${next} of 28`),
        idx + 1,
      );
    }

    // Another window clears item 1 (revision 1 -> 2, keptSlots: []) before end of round
    await fetch(`${url}/api/judge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemId: "r1-item-01",
        keptSlots: [],
        none: false,
        expectedRevision: 1,
      }),
    });

    // Failing final GET on item 28 -> "Could not check. Try again", then Try again sends p1 back to cleared item 1!
    failGetCases = true;
    await p1.click("#btn-none");
    await p1.waitForSelector("#save-error", { state: "visible" });
    const checkErr = await p1.textContent("#save-error-text");
    if (!checkErr?.includes("Could not check")) {
      throw new Error(`Expected final GET error, got: ${checkErr}`);
    }
    failGetCases = false;
    await p1.click("#btn-retry-save");
    await p1.waitForFunction(() =>
      document
        .getElementById("progress-line")
        ?.textContent?.startsWith("1 of 28"),
    );

    // Complete item 1 -> reaches Done screen
    await p1.click("#btn-none");
    await p1.waitForSelector("#panel-done", { state: "visible" });

    // Corrections refused with 400 (missing/unknown joint IDs)
    const badJoint400 = await fetch(`${url}/api/tab2/joints`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subjectId: "gen-scarab",
        markedJoints: [{ id: "root", name: "root", x: 100, y: 100 }],
      }),
    });
    if (badJoint400.status !== 400) {
      throw new Error(
        `Expected 400 for partial joints, got ${badJoint400.status}`,
      );
    }

    await ctx1.close();
    await ctx2.close();
    console.log("Review-3 browser resilience checks PASSED");
  }

  // 2) Full playback check across all 56 items of both rounds (fresh rehearsal state)
  rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
  rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });

  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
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

  const knownStills = new Set([
    "R1 r1-item-06 (Emerald Crown) slot B",
    "R1 r1-item-06 (Emerald Crown) slot C",
    "R2 r2-item-05 (Coral Knight) slot B",
  ]);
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
          const canvases = cards.filter((c) =>
            c.querySelector("canvas"),
          ).length;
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
      await page.waitForTimeout(350);
      const snap2 = [];
      for (let k = 0; k < count; k++) {
        if (!snap1[k].slotId) {
          snap2.push(null);
          continue;
        }
        snap2.push(await cards.nth(k).locator("canvas").screenshot());
      }
      await page.waitForTimeout(350);
      const snap3 = [];
      for (let k = 0; k < count; k++) {
        if (!snap1[k].slotId) {
          snap3.push(null);
          continue;
        }
        snap3.push(await cards.nth(k).locator("canvas").screenshot());
      }

      const playableSlots = [];
      const stills = [];
      for (let k = 0; k < count; k++) {
        if (!snap1[k].slotId) continue;
        playableSlots.push(snap1[k].slotId);
        if (snap1[k].buf.length <= 2000) emptyDrawCount++;
        const unchanged =
          Buffer.compare(snap1[k].buf, snap2[k]) === 0 &&
          Buffer.compare(snap2[k], snap3[k]) === 0;
        if (unchanged) {
          const label = `R${rIdx + 1} ${it.itemId} (${it.subjectName}) slot ${snap1[k].slotId}`;
          stills.push(snap1[k].slotId);
          stillList.push(label);
          if (!knownStills.has(label)) {
            throw new Error(`Unexpected still clip: ${label}`);
          }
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
  if (
    pageErrors.length > 0 ||
    failedRequests.length > 0 ||
    emptyDrawCount > 0
  ) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  server.close();
  rmSync(rehearsalState, { recursive: true, force: true });
}
