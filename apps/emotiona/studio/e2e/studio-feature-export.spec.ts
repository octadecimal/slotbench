import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import study from "../../../../libs/emotiona/contract/tests/fixtures/free-spins-export-v7.json" with { type: "json" };
import { generationRecord } from "../src/runs/client";
import { readSeededRound } from "../src/round-contract/seeded";
import {
  clickStudioHome,
  closeDraftMenu,
  closePhonePanelSheet,
  isPhoneViewport,
  openSavedHistory,
  openStage,
  saveDraft,
  utilityPanel,
} from "./studio-panels";

const jobs = "/api/generation/jobs";
const gridStudy = {
  version: 1,
  evaluatorVersion: 7,
  streamVersion: 1,
  id: "cascade-export-study",
  modeId: "base",
  modes: study.modes.slice(0, 1),
  winRules: { ...study.winRules, rules: study.winRules.rules.slice(0, 1) },
  gridEffects: { repeat: "cascade", limit: 1, refill: [["a", 1]], actions: [] },
  maximumReturnPolicy: { version: 1, kind: "capped-continuation" },
};

const advancedGridStudy = {
  ...gridStudy,
  id: "advanced-grid-export-study",
  winRules: { ...study.winRules, rules: study.winRules.rules.slice(1) },
  gridEffects: {
    repeat: "respin",
    limit: 1,
    refill: [["a", 1]],
    actions: [
      {
        id: "sticky",
        kind: "hold",
        select: { kind: "position", column: 0, row: 0 },
      },
      {
        id: "replace",
        kind: "mystery",
        select: { kind: "position", column: 1, row: 0 },
      },
      {
        id: "spread",
        kind: "expand",
        select: { kind: "position", column: 1, row: 0 },
      },
      {
        id: "remove",
        kind: "remove",
        select: { kind: "position", column: 2, row: 0 },
      },
      {
        id: "coins",
        kind: "collect",
        select: { kind: "position", column: 2, row: 1 },
        values: [["1000000", 1]],
      },
      { id: "fill", kind: "refill", select: { kind: "all" } },
    ],
  },
};

test.use({ storageState: { cookies: [], origins: [] } });

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const downloadAction = (page: Page) => button(page, "Verify and download");

async function retain(
  page: Page,
  owner: string,
  draft: object,
  payout: string,
  cap: string,
) {
  const id = randomBytes(16).toString("hex");
  const response = await page.request.post(jobs, {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      version: 1,
      driver: "lines-generation-v1",
      owner,
      id,
      draft,
      plan: {
        cap,
        exacts: [{ payout, probability: { numerator: "1", denominator: "1" } }],
        ranges: [],
      },
      settings: {
        seedPrefix: Array<number>(24).fill(0),
        seedBudget: 1,
        evidenceSeeds: 0,
        enumerationLimit: 1,
        maxRetained: 1,
      },
    },
  });
  expect(response.status(), await response.text()).toBe(202);
  await expect
    .poll(async () => (await page.request.get(`${jobs}/${id}/result`)).status())
    .toBe(200);
  return id;
}

async function selectRun(page: Page, id: string, verdict = "Verified") {
  await closePhonePanelSheet(page);
  const menu = await openSavedHistory(page, "Runs");
  const history = menu.getByRole("region", { name: "Run history" });
  const entry = history.locator("details", { hasText: id });
  await entry.locator("summary").click();
  const select = entry.getByRole("button", { name: "Select verified run" });
  await select.click();
  await expect(select).toBeEnabled();
  await expect(history.getByRole("alert")).toHaveCount(0);
  await closeDraftMenu(page);
  await page
    .getByRole("navigation", { name: "Studio stages" })
    .getByRole("button", { name: "Export", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: verdict })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checks" })).toBeVisible();
  await expect(page.getByLabel("Generation run")).toHaveValue(id);
}

async function event(page: Page, label: RegExp, occurrence = 0) {
  await closePhonePanelSheet(page);
  await page
    .getByRole("group", { name: "Event stream" })
    .getByRole("button", { name: label })
    .nth(occurrence)
    .click();
}

async function download(
  page: Page,
  info: TestInfo,
  id: string,
  rtp: number,
  verifyOffline = false,
) {
  await closePhonePanelSheet(page);
  await button(page, verifyOffline ? "Readiness" : "Round replay").click();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    downloadAction(page).click(),
  ]);
  expect(file.suggestedFilename()).toBe("emotiona-rounds.tar");
  const path = info.outputPath(`${id}.tar`);
  await file.saveAs(path);
  const consumer = process.env.EMOTIONA_E2E_PACKAGE_CONSUMER;
  if (!consumer) throw new Error("Expected the built Rust package consumer");
  const result = spawnSync(consumer, ["--run", path, "0"], {
    encoding: "utf8",
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(`Run ${id} (Verified)`);
  expect(result.stdout).toContain("Archive version 7");
  expect(result.stdout).toContain("Total probability 1/1");
  expect(result.stdout).toContain(`Mean gross return ${rtp}/1 times wager`);
  if (verifyOffline) {
    const send = page.getByRole("region", { name: "Send this result" });
    // A blocked clipboard shows every line of the text to copy by hand.
    await page.evaluate(() => {
      navigator.clipboard.writeText = () =>
        Promise.reject(new Error("blocked"));
    });
    await send.getByRole("button", { name: "Copy all" }).click();
    const manual = send.getByRole("textbox", { name: "Identities to copy" });
    await expect(manual).toBeFocused();
    expect(
      await manual.evaluate((el) => el.clientHeight - el.scrollHeight),
    ).toBeGreaterThanOrEqual(0);
    expect(await manual.inputValue()).toContain("\nRun hash: ");
    const identities = new Map<string, string>();
    for (const name of ["Math", "Payout plan", "Run hash"])
      identities.set(
        name,
        (await send
          .locator("dl > div")
          .filter({ hasText: name })
          .locator("code")
          .getAttribute("title")) ?? "",
      );
    if (isPhoneViewport(page)) await button(page, "Package settings").click();
    const verifier = utilityPanel(page, "Export settings").getByRole("link", {
      name: "Open Offline Verifier",
    });
    const [offline] = await Promise.all([
      page.waitForEvent("popup"),
      verifier.click(),
    ]);
    try {
      await expect(offline).toHaveURL(/\/verify$/u);
      await offline
        .getByLabel("Choose an Emotiona .tar archive")
        .setInputFiles(path);
      await expect(
        offline.getByRole("heading", { name: "Every offline check passed" }),
      ).toBeVisible();
      for (const [name, value] of identities) {
        expect(value).toMatch(/^[0-9a-f]{64}$/u);
        await expect(
          offline
            .getByLabel("Cryptographic identities")
            .locator(".verifier-hash-row")
            .filter({ hasText: name })
            .locator("code"),
        ).toHaveAttribute("title", value);
      }
    } finally {
      await offline.close();
      await closePhonePanelSheet(page);
    }
  }
  const ledger: unknown = JSON.parse(
    result.stdout.slice(result.stdout.indexOf("\n{")),
  );
  const trace = await page.request.get(`${jobs}/${id}/trace/0`);
  expect(trace.ok()).toBe(true);
  expect(ledger).toEqual(await trace.json());
  return { ...readSeededRound(ledger), raw: generationRecord(ledger) };
}

test("replays Free Spins and a capped cascade from signed-in Studio downloads", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.goto("/");
  const owner =
    info.project.name === "desktop"
      ? "feature-export-desktop"
      : "feature-export-phone";
  await page.getByLabel("Username").fill(owner);
  await page.getByLabel("Password").fill("test");
  await button(page, "Sign in").click();
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();
  const free = await retain(page, owner, study, "5000000", "8000000");
  const cascade = await retain(page, owner, gridStudy, "1000000", "1000000");
  const advanced = await retain(
    page,
    owner,
    advancedGridStudy,
    "1000000",
    "1000000",
  );
  const uncovered = await retain(page, owner, study, "7000000", "8000000");
  await button(page, "Start Pocket Lines").click();
  await saveDraft(page, "Feature Export History");
  await selectRun(page, uncovered, "Invalid");
  await selectRun(page, free);
  await clickStudioHome(page);

  await button(page, "Start Pocket Lines").click();
  await openStage(page, "Generate");
  const freeRow = page
    .getByRole("region", { name: "Saved results" })
    .locator(`li[data-run-id="${free}"] button`)
    .first();
  await freeRow.click();
  await expect(freeRow).toHaveAttribute("aria-pressed", "true");
  await openStage(page, "Export");
  await expect(page.getByRole("heading", { name: "Verified" })).toBeVisible();
  const checks = page.locator('[data-tour="export-checks"]');
  const verdict = page.getByRole("region", { name: "Readiness verdict" });
  const saveAndDownload = button(page, "Save and download");
  await expect(verdict.getByText("Save to download")).toBeVisible();
  await expect(saveAndDownload).toHaveAccessibleDescription("Never saved");
  if (isPhoneViewport(page)) {
    // The reason makes the dock taller, so the page must clear all of it.
    const covered = await page.evaluate(() => {
      const work = document.querySelector(".studio-preview-work");
      const dock = document.querySelector(".studio-shell-dock");
      if (!work || !dock) throw new Error("Expected the Export dock");
      const clear = Number.parseFloat(getComputedStyle(work).paddingBottom);
      return dock.getBoundingClientRect().height + 64 - clear;
    });
    expect(covered).toBeLessThanOrEqual(0);
    // A draft hidden behind the tour sandbox must not raise the tour's dock.
    const hidden = await page.evaluate(() => {
      const shell = document.querySelector(".studio-shell")?.parentElement;
      if (!shell) throw new Error("Expected the Studio shell");
      shell.hidden = true;
      const height = getComputedStyle(document.documentElement)
        .getPropertyValue("--studio-dock-height")
        .trim();
      shell.hidden = false;
      return height;
    });
    expect(hidden).toBe("64px");
  }
  await button(page, "Package").click();
  await expect(
    page.getByRole("heading", { name: "Save to download" }),
  ).toBeVisible();
  await button(page, "Readiness").click();
  // The first save links the run and must not cancel its own download.
  await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 }),
    saveAndDownload.click(),
  ]);
  await closePhonePanelSheet(page);
  await expect(verdict.getByText("Package download started")).toBeVisible();
  await expect(downloadAction(page)).toBeEnabled();

  const runSelector = page.getByLabel("Generation run");
  await runSelector.selectOption(uncovered);
  await expect(page.getByRole("heading", { name: "Invalid" })).toBeVisible();
  await expect(checks.getByText("1 uncovered payout")).toBeVisible();
  await expect(button(page, "Go to Generate")).toBeEnabled();
  await runSelector.selectOption(free);
  await expect(downloadAction(page)).toBeEnabled();
  const odds = checks
    .locator("summary")
    .filter({ hasText: "RTP and hit rate" });
  await odds.click();
  const evidence = isPhoneViewport(page)
    ? page.getByRole("dialog", { name: "RTP and hit rate" })
    : odds.locator("..");
  await expect(evidence.getByRole("table")).toBeVisible();
  await closePhonePanelSheet(page);

  if (!isPhoneViewport(page)) {
    await expect(page.getByRole("complementary")).toHaveCount(1);
  }
  await button(page, "Package").click();
  await expect(
    page.getByRole("group", { name: "Package files" }),
  ).toBeVisible();
  const files = page.getByRole("group", { name: "Package files" });
  await files.getByRole("button", { name: /manifest\.json/u }).click();
  const summary = page.locator(".studio-export-code");
  await expect(summary).toContainText('"version": 7');
  await expect(summary).toContainText('"feature-transitions"');
  await expect(summary).toContainText('"scoped-variables"');
  await closePhonePanelSheet(page);
  await page.evaluate(() => {
    let copiedText = "";
    let denyNextCopy = true;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText(text: string) {
          if (denyNextCopy) {
            denyNextCopy = false;
            return Promise.reject(new Error("Clipboard unavailable"));
          }
          copiedText = text;
          return Promise.resolve();
        },
        readText: () => Promise.resolve(copiedText),
      },
    });
  });
  const packagePattern = "**/packages";
  let releasePackageReply: () => void = () => undefined;
  const packageReply = new Promise<void>((resolve) => {
    releasePackageReply = resolve;
  });
  await page.route(packagePattern, async (route) => {
    await packageReply;
    await route.fulfill({
      status: 503,
      json: { error: { message: "Package service unavailable." } },
    });
  });
  await downloadAction(page).click();
  try {
    await expect(
      page.getByRole("status").filter({ hasText: "Verifying package…" }),
    ).toBeVisible();
    await expect(
      page.locator(".studio-export-package-skeleton .ui-skeleton-rows"),
    ).toBeVisible();
  } finally {
    releasePackageReply();
  }
  await expect(page.getByRole("alert")).toContainText(
    "The package did not download",
  );
  await expect(button(page, "Retry download")).toBeEnabled();
  await page.unroute(packagePattern);
  await Promise.all([
    page.waitForEvent("download"),
    button(page, "Retry download").click(),
  ]);
  await expect(
    page.getByRole("heading", { name: "Package download started" }),
  ).toBeVisible();
  const tracePattern = "**/trace/*";
  let releaseTraceReply: () => void = () => undefined;
  const traceReply = new Promise<void>((resolve) => {
    releaseTraceReply = resolve;
  });
  await page.route(tracePattern, async (route) => {
    await traceReply;
    await route.fulfill({
      status: 503,
      json: { error: { message: "Trace temporarily unavailable." } },
    });
  });
  await button(page, "Round replay").click();
  try {
    await expect(
      page
        .locator('[data-tour="export-replay-board"]')
        .getByRole("status")
        .filter({ hasText: "Loading deterministic replay…" }),
    ).toBeVisible();
    await expect(
      page.locator(".studio-export-replay-skeleton .ui-skeleton-rows"),
    ).toBeVisible();
  } finally {
    releaseTraceReply();
  }
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText(
    "Could not replay round #00000",
  );
  if (!isPhoneViewport(page)) {
    await page
      .getByRole("tablist", { name: "Export inspector view" })
      .getByRole("tab", { name: "Event", exact: true })
      .click();
    await expect(page.getByText("No event selected")).toBeVisible();
  }
  // The first write is refused: the button stays and a second press copies.
  await button(page, "Copy details").click();
  await expect(button(page, "Copy details")).toBeEnabled();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  await button(page, "Copy details").click();
  await expect(button(page, "Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Trace temporarily unavailable.",
  );
  await page.unroute(tracePattern);
  await button(page, "Retry round").click();
  await expect(
    page.getByRole("slider", { name: "Event position" }),
  ).toBeEnabled();
  const roundTrigger = page.getByRole("button", { name: /^Round #/u });
  await roundTrigger.click();
  const seed = page.getByRole("searchbox", { name: "Seed number" });
  const payout = page.getByLabel("Payout", { exact: true });
  const matches = page.getByRole("group", { name: "Matching rounds" });
  await seed.fill("999999999");
  await expect(
    page.getByText("Seed 999999999 is not in this run."),
  ).toBeVisible();
  await expect(
    page.getByText("1 retained round · 1 seed searched"),
  ).toBeVisible();
  await button(page, "Clear search").click();
  await expect(seed).toHaveValue("");
  await seed.fill("#00000");
  await payout.selectOption("zero");
  await expect(matches.getByRole("button")).toHaveCount(0);
  await expect(
    page.getByText("Seed 0 is outside the selected payout filter."),
  ).toBeVisible();
  await payout.selectOption("at-least");
  await matches.getByRole("button", { name: "#00000 5×" }).click();
  await expect(roundTrigger).toContainText("#00000 · 5×");
  // Next -> steps smoothly without opening a modal sheet on phones.
  await button(page, "Next →").click();
  if (isPhoneViewport(page)) {
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  for (const [occurrence, total] of [2, 3, 5].entries()) {
    await event(page, /Award applied/u, occurrence);
    if (total === 5) {
      const details = utilityPanel(page, "Event inspector");
      await expect(
        details.getByText("Free Spins", { exact: true }),
      ).toBeVisible();
      await expect(
        details.getByText("Multiplier", { exact: true }).locator(".."),
      ).toContainText("2×");
    }
    await closePhonePanelSheet(page);
    await expect(
      page.getByText(`Running total ${total}×`, { exact: false }),
    ).toBeVisible();
  }
  await event(page, /Variable set · current-multiplier/u, 1);
  if (isPhoneViewport(page)) {
    const eventSheet = page.getByRole("dialog", { name: "Event inspector" });
    await expect(eventSheet.locator(".studio-export-code")).toContainText(
      '"scope": "spin"',
    );
    await closePhonePanelSheet(page);
  } else {
    await expect(page.locator(".studio-export-code")).toContainText(
      '"scope": "spin"',
    );
  }
  if (!isPhoneViewport(page)) {
    await page.setViewportSize({ width: 1280, height: 800 });
    const position = page.getByRole("slider", { name: "Event position" });
    await position.press("End");
    const stream = page.getByRole("group", { name: "Event stream" });
    const selected = stream.getByRole("button", { pressed: true });
    await expect(selected).toContainText("Round completed");
    await expect(selected).toBeInViewport();
    await expect(
      selected.locator("..").getByText("Base game", { exact: true }),
    ).toBeInViewport();
  }
  await button(page, "Readiness").click();
  if (isPhoneViewport(page)) await button(page, "Package settings").click();
  const freeSettings = utilityPanel(page, "Export settings");
  await freeSettings
    .getByRole("checkbox", { name: "Replay evidence" })
    .uncheck();
  const freeRound = await download(page, info, free, 5, true);
  expect(
    freeRound.events
      .filter(({ payload }) => payload.kind === "award-applied")
      .map(({ delta }) => delta),
  ).toEqual([2_000_000n, 1_000_000n, 2_000_000n]);
  const multiplier = freeRound.events.find(
    ({ payload }) =>
      payload.kind === "variable-set" && payload.id === "current-multiplier",
  );
  const rawEvents = freeRound.raw.events;
  if (!multiplier || !Array.isArray(rawEvents))
    throw new Error("Expected a multiplier event in the verified download");
  const withoutMultiplier = rawEvents
    .filter((_, index) => index !== multiplier.sequence)
    .map((value, sequence) => ({ ...generationRecord(value), sequence }));
  expect(withoutMultiplier.at(-1)).toMatchObject({ runningTotal: "5000000" });
  expect(() =>
    readSeededRound({ ...freeRound.raw, events: withoutMultiplier }),
  ).toThrow("Invalid Free Spins state.");

  await selectRun(page, cascade);
  await button(page, "Round replay").click();
  await event(page, /Grid transformed · cascade/u);
  await closePhonePanelSheet(page);
  const grid = page.getByRole("table", { name: "Revealed grid" });
  await expect(grid.getByRole("cell", { name: "a", exact: true })).toHaveCount(
    15,
  );
  await expect(
    page.getByText("Running total 1×", { exact: false }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const cappedRound = await download(page, info, cascade, 1);
  expect(cappedRound.maximumReturn).toMatchObject({
    rawAward: 2_000_000n,
    creditedAward: 1_000_000n,
    poolEligible: true,
  });
  expect(cappedRound.events.at(-1)?.payload).toEqual({
    kind: "round-completed",
    reason: "finished",
  });

  await selectRun(page, advanced);
  await button(page, "Round replay").click();
  await event(page, /Grid transformed · collect/u);
  await closePhonePanelSheet(page);
  await expect(
    page.getByText("Running total 0×", { exact: false }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("table", { name: "Revealed grid" })
      .getByRole("cell", { name: "Empty", exact: true }),
  ).toHaveCount(2);
  const round = await download(page, info, advanced, 1);
  const actions = round.events.flatMap(({ payload }) =>
    payload.kind === "grid-transformed" ? [payload] : [],
  );
  expect(actions.map(({ operation }) => operation)).toEqual([
    "hold",
    "mystery",
    "expand",
    "remove",
    "collect",
    "refill",
    "respin",
    "mystery",
    "expand",
    "remove",
    "collect",
    "refill",
  ]);
  expect(
    actions.find(({ operation }) => operation === "collect"),
  ).toMatchObject({
    collected: 1_000_000n,
    held: [[0, 0]],
    positions: [[2, 1]],
  });
  // A 1× coin and a 1× scatter win on each reveal credit only the 1× cap.
  expect(round.maximumReturn).toMatchObject({
    rawAward: 4_000_000n,
    creditedAward: 1_000_000n,
  });
});

const holdSpinStudy = {
  version: 1,
  evaluatorVersion: 8,
  streamVersion: 1,
  id: "hold-spin-export-study",
  modeId: "base",
  dimensions: { reels: 5, rows: 3 },
  modes: [
    {
      id: "base",
      symbols: ["coin", "blank"],
      strips: [
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
        ["blank", "blank", "blank"],
      ],
      lines: [{ id: "middle", rows: [1, 1, 1, 1, 1] }],
      awards: [
        { symbolId: "blank", count: 5, amount: ["1"], quantize: "exact" },
      ],
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [],
        multipliers: [],
        rules: [
          {
            id: "paylines",
            kind: "line",
            direction: "left-to-right",
            minimum: 3,
            priority: 10,
            exclusive: false,
            overlap: true,
            within: "highest-per-path",
            symbols: ["blank"],
            awards: [],
          },
        ],
      },
    },
    {
      id: "hold-spin",
      parent: "base",
      strips: [
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
        ["coin", "coin", "coin"],
      ],
      gridEffects: {
        repeat: "none",
        limit: 0,
        actions: [
          {
            id: "lock-coins",
            kind: "lock",
            select: { kind: "symbol", id: "coin" },
            scope: "feature",
            values: [["1000000", 1]],
          },
        ],
      },
    },
  ],
  features: [
    {
      modeId: "hold-spin",
      priority: 100,
      trigger: {
        symbolId: "coin",
        from: ["base"],
        entryThreshold: 3,
        timing: "initial",
      },
      behavior: {
        kind: "reset",
        initialSpins: 3,
        carryTriggerHolds: true,
        fullGridBonus: "5000000",
        multiplier: {
          initial: 1,
          increment: 0,
          stepOn: "spin",
          resetPerSpin: false,
          multiplyCoins: false,
        },
      },
    },
  ],
};

test("exports and replays a verified v8 Hold & Spin archive with carry-lock, lock, full-grid bonus, and deferred coins", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.goto("/");
  const owner =
    info.project.name === "desktop"
      ? "feature-export-desktop"
      : "feature-export-phone";
  await page.getByLabel("Username").fill(owner);
  await page.getByLabel("Password").fill("test");
  await button(page, "Sign in").click();
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();

  const holdSpinId = await retain(
    page,
    owner,
    holdSpinStudy,
    "20000000",
    "20000000",
  );
  await button(page, "Start Pocket Lines").click();
  await saveDraft(page);

  await selectRun(page, holdSpinId);
  await button(page, "Round replay").click();
  await event(page, /Grid transformed · carry-lock/u);
  await closePhonePanelSheet(page);
  await expect(
    page.getByRole("table", { name: "Revealed grid" }).getByText("1×"),
  ).toHaveCount(12);

  const verifiedRound = await download(page, info, holdSpinId, 20);
  const ops = verifiedRound.events.flatMap(({ payload }) =>
    payload.kind === "grid-transformed" ? [payload.operation] : [],
  );
  expect(ops).toEqual(["carry-lock", "lock"]);
  const awardIds = verifiedRound.events.flatMap(({ payload }) =>
    payload.kind === "award-applied" ? [payload.id] : [],
  );
  expect(awardIds.some((id) => /-full-grid$/u.test(id))).toBe(true);
  expect(awardIds.filter((id) => /-lock-\d+-\d+$/u.test(id))).toHaveLength(15);
});

// Single-stop strips fix every spin. The trigger shows M M M X X, and each Free
// Spin shows A B C D M on both rows, so two markers arrive every time.
const conversionStudy = {
  version: 1,
  evaluatorVersion: 8,
  streamVersion: 1,
  id: "symbol-conversion-export-study",
  modeId: "base",
  dimensions: { reels: 5, rows: 2 },
  modes: [
    {
      id: "base",
      symbols: ["A", "B", "C", "D", "M", "S", "X"],
      strips: [["M"], ["M"], ["M"], ["X"], ["X"]],
      lines: [{ id: "top", rows: [0, 0, 0, 0, 0] }],
      awards: [
        { symbolId: "S", count: 3, amount: ["1"], quantize: "exact" },
        { symbolId: "S", count: 4, amount: ["2"], quantize: "exact" },
      ],
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [],
        multipliers: [],
        rules: [
          {
            id: "paylines",
            kind: "line",
            direction: "left-to-right",
            minimum: 3,
            priority: 10,
            exclusive: false,
            overlap: true,
            within: "highest-per-path",
            symbols: [],
            awards: [],
          },
        ],
      },
    },
    { id: "free", parent: "base", strips: [["A"], ["B"], ["C"], ["D"], ["M"]] },
  ],
  features: [
    {
      modeId: "free",
      priority: 10,
      trigger: {
        symbolId: "M",
        from: ["base"],
        entryThreshold: 3,
        timing: "initial",
      },
      behavior: {
        kind: "symbol-conversion",
        sources: ["A", "B", "C", "D"],
        destination: "S",
      },
    },
  ],
};

test("exports and replays a verified symbol conversion archive offline", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.goto("/");
  const owner =
    info.project.name === "desktop"
      ? "feature-export-desktop"
      : "feature-export-phone";
  await page.getByLabel("Username").fill(owner);
  await page.getByLabel("Password").fill("test");
  await button(page, "Sign in").click();
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();

  // Spin 5 pays 1x on three converted cells; spins 6 to 16 pay 2x on four.
  const id = await retain(
    page,
    owner,
    conversionStudy,
    "23000000",
    "100000000",
  );
  await button(page, "Start Pocket Lines").click();
  await saveDraft(page);
  await selectRun(page, id);

  await button(page, "Package").click();
  await page
    .getByRole("group", { name: "Package files" })
    .getByRole("button", { name: /manifest\.json/u })
    .click();
  const summary = page.locator(".studio-export-code");
  await expect(summary).toContainText('"symbol-conversion"');
  await expect(summary).toContainText('"grid-transformations"');
  await closePhonePanelSheet(page);

  await button(page, "Round replay").click();
  await event(page, /Grid transformed · symbol-convert/u);
  await closePhonePanelSheet(page);
  await expect(
    page
      .getByRole("table", { name: "Revealed grid" })
      .getByRole("cell", { name: "S", exact: true }),
  ).toHaveCount(2);

  await button(page, "Readiness").click();
  const round = await download(page, info, id, 23, true);
  const converted = round.events.flatMap(({ payload }) =>
    payload.kind === "grid-transformed" ? [payload] : [],
  );
  expect(converted).toHaveLength(15);
  expect(converted.at(-1)?.positions).toHaveLength(8);
  expect(
    round.events.flatMap(({ payload }) =>
      payload.kind === "variable-set" && payload.id === "conversion-progress"
        ? [payload.value.value]
        : [],
    ),
  ).toEqual([0, 2, 4, 6, 8, 10, 12]);

  const rawEvents = round.raw.events;
  const progress = round.events.find(
    ({ payload }) =>
      payload.kind === "variable-set" &&
      payload.id === "conversion-progress" &&
      payload.value.value === 2,
  );
  if (!progress || !Array.isArray(rawEvents))
    throw new Error("Expected marker progress in the verified download");
  const withoutProgress = rawEvents
    .filter((_, index) => index !== progress.sequence)
    .map((value, sequence) => ({ ...generationRecord(value), sequence }));
  expect(() =>
    readSeededRound({ ...round.raw, events: withoutProgress }),
  ).toThrow();
});
