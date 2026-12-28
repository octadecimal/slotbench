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

    // f10-review-6 test 1: Storage blocked -> Keep A works, Next saves it, #storage-warning shows
    {
      rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
      rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
      const ctxS = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      });
      const pS = await ctxS.newPage();
      await pS.addInitScript(() => {
        Object.defineProperty(Storage.prototype, "setItem", {
          value: () => {
            throw new Error("QuotaExceededError");
          },
        });
      });
      await pS.goto(url, { waitUntil: "networkidle" });
      await pS.click("#btn-start");
      await pS.click('button[data-slot="A"]');
      if (!(await pS.isVisible("#storage-warning"))) {
        throw new Error(
          "Expected #storage-warning when localStorage is blocked",
        );
      }
      await pS.click("#btn-next");
      await pS.waitForFunction(
        () =>
          !document
            .getElementById("progress-line")
            ?.textContent?.startsWith("1 of 28"),
      );
      await ctxS.close();
    }

    // f10-review-6 test 2: Finished item saved as A -> tap None (held back), reload -> shows None & "Not saved yet"
    {
      await ctx1.close();
      await ctx2.close();
      rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
      rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
      const ctxN = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      });
      const pN = await ctxN.newPage();
      let holdSave = false;
      await pN.route("**/api/judge", async (route) => {
        if (holdSave) {
          await route.abort();
          return;
        }
        await route.continue();
      });
      await pN.goto(url, { waitUntil: "networkidle" });
      await pN.click("#btn-start");
      await pN.click('button[data-slot="A"]');
      await pN.click("#btn-next");
      await pN.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("2 of 28"),
      );
      await pN.click("#btn-prev");
      await pN.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("1 of 28"),
      );
      holdSave = true;
      await pN.click("#btn-none");
      await pN.waitForSelector("#save-error", { state: "visible" });
      await pN.reload({ waitUntil: "networkidle" });
      if (!(await pN.isVisible("#draft-badge"))) {
        throw new Error("Expected Not saved yet after reload with None draft");
      }
      if ((await pN.getAttribute("#btn-none", "aria-pressed")) !== "true") {
        throw new Error("Expected None selected after reload with None draft");
      }
      await ctxN.close();
    }

    // f10-review-6 test 3: Hold back picture of item 2, tap None, hold back save, release picture -> controls stay locked until save answers
    {
      rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
      rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
      const ctxL = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      });
      const pL = await ctxL.newPage();
      let releasePic = null;
      let releaseSave = null;
      let holdPic = false;
      await pL.route("**/assets/**", async (route) => {
        if (holdPic) {
          await new Promise((r) => {
            releasePic = r;
          });
        }
        await route.continue();
      });
      await pL.route("**/api/judge", async (route) => {
        if (releaseSave === null) {
          await new Promise((r) => {
            releaseSave = r;
          });
        }
        await route.continue();
      });
      await pL.goto(url, { waitUntil: "networkidle" });
      await pL.click("#btn-start");
      await pL.click("#btn-none");
      releaseSave?.();
      releaseSave = null;
      await pL.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("2 of 28"),
      );
      holdPic = true;
      await pL.click("#btn-none");
      await pL.waitForSelector("#saving-status", { state: "visible" });
      releasePic?.();
      await pL.waitForTimeout(250);
      if (!(await pL.isDisabled("#btn-none"))) {
        throw new Error(
          "Controls unlocked early when late renderCase finished!",
        );
      }
      releaseSave?.();
      await pL.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("3 of 28"),
      );
      await ctxL.close();
    }

    // f10-review-6 test 4: Two pages of ONE browser context on one item: A in first, B in second -> Next in first saves A, Next in second shows 409
    {
      rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
      rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
      const sharedCtx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      });
      const t1 = await sharedCtx.newPage();
      const t2 = await sharedCtx.newPage();
      await t1.goto(url, { waitUntil: "networkidle" });
      await t2.goto(url, { waitUntil: "networkidle" });
      await t1.click("#btn-start");
      await t2.click("#btn-start");
      await t1.click('button[data-slot="A"]');
      await t2.click('button[data-slot="B"]');
      await t1.click("#btn-next");
      await t1.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("2 of 28"),
      );
      if (readAnswersFile()["r1-item-01"]?.keptSlots.join(",") !== "A") {
        throw new Error("Expected tab 1 to save A only");
      }
      await t2.click("#btn-next");
      await t2.waitForSelector("#save-error", { state: "visible" });
      const t2Msg = await t2.textContent("#save-error-text");
      if (!t2Msg?.includes("Saved from another window")) {
        throw new Error(`Expected 409 on tab 2, got: ${t2Msg}`);
      }
      await sharedCtx.close();
    }

    // f10-review-7 Point 1: at 390 wide, hold screen 2 pic, tap None, hold save, fail pic, tap Keep B, release save -> B not lost
    {
      rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
      rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
      const ctx390 = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const p390 = await ctx390.newPage();
      let failPic = false;
      let releaseSave = null;
      let holdPic = false;
      let releasePic = null;
      await p390.route("**/assets/**", async (route) => {
        if (holdPic) {
          await new Promise((r) => {
            releasePic = r;
          });
        }
        if (failPic) {
          await route.abort();
          return;
        }
        await route.continue();
      });
      await p390.route("**/api/judge", async (route) => {
        if (releaseSave === null) {
          await new Promise((r) => {
            releaseSave = r;
          });
        }
        await route.continue();
      });
      await p390.goto(url, { waitUntil: "networkidle" });
      await p390.click("#btn-start");
      await p390.click("#btn-none");
      releaseSave?.();
      releaseSave = null;
      await p390.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("2 of 28"),
      );
      holdPic = true;
      failPic = true;
      await p390.click("#btn-none");
      await p390.waitForSelector("#saving-status", { state: "visible" });
      releasePic?.();
      await p390.waitForTimeout(200);
      if (!(await p390.isDisabled('button[data-slot="B"]'))) {
        throw new Error(
          "Keep B must stay disabled while save is still in flight after failed picture load!",
        );
      }
      releaseSave?.();
      await p390.waitForFunction(() =>
        document
          .getElementById("progress-line")
          ?.textContent?.startsWith("3 of 28"),
      );
      await ctx390.close();
    }

    // f10-review-7 Point 2: Tab 2 textarea disabled while saving
    {
      rmSync(join(rehearsalState, "judge-answers.json"), { force: true });
      rmSync(join(rehearsalState, "judge-answers.json.bak"), { force: true });
      const ctxT2 = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      });
      const pT2 = await ctxT2.newPage();
      const cases = await (await fetch(`${url}/api/cases`)).json();
      for (const round of cases.rounds) {
        for (const it of round.items) {
          const res = await fetch(`${url}/api/judge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              itemId: it.itemId,
              keptSlots: [],
              none: true,
              expectedRevision: 0,
            }),
          });
          if (!res.ok) {
            throw new Error(`POST /api/judge failed: ${res.status}`);
          }
        }
      }
      let releasePairSave = null;
      await pT2.route("**/api/tab2/pairs", async (route) => {
        await new Promise((r) => {
          releasePairSave = r;
        });
        await route.continue();
      });
      await pT2.goto(url, { waitUntil: "networkidle" });
      await pT2.click("#tab-optional");
      await pT2.waitForSelector(".pair-textarea");
      await pT2.locator(".pair-textarea").first().fill("Edited line 1");
      await pT2
        .locator(".pair-textarea")
        .first()
        .locator("..")
        .locator("button")
        .click();
      if (!(await pT2.locator(".pair-textarea").first().isDisabled())) {
        throw new Error("Expected pair textarea to be disabled while saving");
      }
      releasePairSave?.();
      await pT2.waitForFunction(
        () =>
          document.querySelector(".pair-textarea + button + .progress")
            ?.textContent === "Saved",
      );
      await ctxT2.close();
    }

    // Reset rehearsal answers for remaining checks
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
