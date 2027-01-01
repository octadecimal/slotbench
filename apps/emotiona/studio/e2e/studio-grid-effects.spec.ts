import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { verifyArchive } from "../../../../libs/shared/emotiona-consumer/src/index";
import { exportDefinition, previewDefinition } from "../src/library/imports";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  type LinesDraft,
} from "../src/model/lines-draft";
import { orchardLines } from "../src/model/lines-starter";
import { classicWinRules } from "../src/round-contract/win-rules";
import {
  closeDraftMenu,
  closePhonePanelSheet,
  expectRaisedSelection,
  isPhoneViewport,
  openSavedHistory,
  openStage,
  openUtilityPanel,
  playtestTrigger,
  redoDraft,
  saveDraft,
  undoDraft,
} from "./studio-panels";
import { setMaximumReturnPolicy } from "./targets-controls";

const V10_FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../../libs/emotiona/export/tests/fixtures/round-counter-v10.tar",
);
const REEL_SHIFT_FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../../libs/emotiona/export/tests/fixtures/run-v8-reel-shift.tar",
);

test("authors reel shift by keyboard and verifies a retained shift offline", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const hash = page.getByLabel("Math hash");
  await click("Start 5×3 Lines");
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await click("Remove action 1");
  await page.getByLabel("Repeat behavior").selectOption("none");
  await click("Apply repeat and weights");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/u);
  const plain = await hash.textContent();
  await click("Enable reel shift");
  const marker = page.getByRole("combobox", { name: "Shift marker" });
  const second = page.getByRole("checkbox", { name: "Reel 2", exact: true });
  await marker.focus();
  await page.keyboard.type("Lemon");
  await expect(marker).toHaveValue("lemon");
  await second.press("Space");
  await expect(second).not.toBeChecked();
  await expect(hash).not.toHaveText(plain ?? "");
  const shifted = await hash.textContent();
  await undoDraft(page);
  await expect(second).toBeChecked();
  await redoDraft(page);
  await expect(hash).toHaveText(shifted ?? "");
  await expect(second).not.toBeChecked();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  await saveDraft(page, "Reel shift fixture");
  await page.reload();
  await click("Features");
  await click("Rules");
  await expect(hash).toHaveText(shifted ?? "");
  await expect(marker).toHaveValue("lemon");
  await expect(second).not.toBeChecked();
  await click("Reels");
  await expect(page.getByText(/Reel 1 preceding stop/u)).toBeVisible();
  const openDrawSource = async () => {
    const inspector = await openUtilityPanel(page, "Inspector");
    const source = inspector.getByLabel("Draw source");
    if (!(await source.isVisible())) {
      await inspector.getByText("Draw source", { exact: true }).click();
    }
    return source;
  };
  const blockedSource = await openDrawSource();
  await expect(blockedSource).toHaveValue("cyclic");
  await expect(blockedSource).toHaveAccessibleDescription(
    "Reel shift requires cyclic reel strips. Turn off Reel shift to use independent cells.",
  );
  await expect(
    blockedSource.getByRole("option", { name: "Independent cells" }),
  ).toBeDisabled();
  await closePhonePanelSheet(page);
  await click("Features");
  await click("Test");
  await page.getByRole("spinbutton", { name: "Seed" }).fill("4");
  await click("Run seeded round");
  await expect(
    page.getByRole("option", { name: /Shift reels 1, 4 down/u }),
  ).toBeAttached();

  await openStage(page, "Export");
  await click("PAR sheet");
  await click("Modes & Reels");
  await expect(
    page.getByRole("heading", { name: "Grid effects · Reel shift" }),
  ).toBeVisible();
  await expect(
    page.getByText(/Marker lemon can shift reels 1, 3, 4, 5 down/u),
  ).toBeVisible();

  await openStage(page, "Game");
  await click("Features");
  await click("Rules");
  await click("Disable reel shift");
  await click("Reels");
  const availableSource = await openDrawSource();
  await availableSource.selectOption("independent");
  await expect(availableSource).toHaveValue("independent");
  expect(pageErrors).toEqual([]);

  await page.goto("/verify");
  await page
    .getByLabel("Choose an Emotiona .tar archive")
    .setInputFiles(REEL_SHIFT_FIXTURE_PATH);
  await expect(page.getByText(/Verified/i).first()).toBeVisible();
  await page.getByRole("tab", { name: "Pool" }).click();
  await (
    isPhoneViewport(page)
      ? page.locator(".verifier-payouts .verifier-detail-row").last()
      : page.locator(".verifier-payout-select").last()
  ).click();
  await page.getByRole("button", { name: /^Replay round #\d+$/u }).click();
  await page.getByLabel("Event timeline scrubber").fill("8");
  await expect(
    page.getByText("Shift reels 2 down", { exact: true }).first(),
  ).toBeVisible();
});

function makeCompatible12xDefinitionJson(): string {
  const base = decodeLinesDraft(orchardLines);
  const compatible: LinesDraft = {
    ...base,
    strips: [
      ["bell", "lemon", "lemon", "lemon"],
      ["bell", "lemon", "lemon", "lemon"],
      ["cherry", "lemon"],
      ["lemon"],
      ["lemon"],
    ],
    lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
    awards: [{ symbolId: "cherry", count: 3, multiplier: "10" }],
    targets: {
      cap: 12_000_000n,
      zero: {
        share: { kind: "locked", value: { numerator: 3n, denominator: 4n } },
      },
      ranges: [
        {
          lower: 1n,
          upper: 12_000_000n,
          share: { kind: "locked", value: { numerator: 1n, denominator: 4n } },
          exacts: [],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 1n, denominator: 1n },
            },
            mean: { numerator: 2n, denominator: 1n },
          },
        },
      ],
    },
  };
  return exportDefinition(compatible);
}

test("authors ordered grid actions, replays a real round and reopens the same math", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  const open = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const hash = page.getByLabel("Math hash");
  await open("Features");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const original = await hash.textContent();
  await open("Enable Grid effects");
  await expect(
    page.getByRole("list", { name: "Grid effect flow" }),
  ).toContainText("Hold sticky cells");
  const views = page.getByRole("group", { name: "Feature views" });
  await expectRaisedSelection(views);
  if (isPhoneViewport(page)) {
    for (const view of await views.getByRole("button").all()) {
      expect((await view.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  }
  await open("Rules");
  await open("Add action");
  const second = page.getByRole("group", { name: "2. Mystery replacement" });
  await second
    .getByRole("combobox", { name: "Action", exact: true })
    .selectOption("collect");
  await second
    .getByRole("combobox", { name: "Select cells", exact: true })
    .selectOption("symbol");
  await second
    .getByRole("combobox", { name: "Matching symbol", exact: true })
    .selectOption("cherry");
  await second.getByRole("button", { name: "Apply action" }).click();
  await expect(
    page.getByRole("group", { name: "2. Collect weighted coins" }),
  ).toBeVisible();
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const configured = await hash.textContent();
  await open("Move action 2 up");
  await expect(
    page.getByRole("group", { name: "1. Collect weighted coins" }),
  ).toBeVisible();
  await undoDraft(page);
  await expect(hash).toHaveText(configured ?? "");
  await redoDraft(page);
  await expect(
    page.getByRole("group", { name: "1. Collect weighted coins" }),
  ).toBeVisible();
  await undoDraft(page);

  await open("Test");
  await open("Run seeded round");
  await expect(
    page.getByRole("heading", { name: "Natural round" }),
  ).toBeVisible();
  const events = page.getByLabel("Event stream");
  const respin = events
    .locator("option")
    .filter({ hasText: "Grid action · respin" })
    .first();
  await events.selectOption((await respin.getAttribute("value")) ?? "");
  await expect(
    page.getByRole("table", { name: "Grid before action" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("table", { name: "Visible grid" })
      .getByRole("cell", { name: /held cell/ }),
  ).toHaveCount(1);

  await open("Run forced grid");
  await expect(
    page.getByRole("heading", { name: "Test scenario" }),
  ).toBeVisible();
  const forced = events
    .locator("option")
    .filter({ hasText: "Grid action · forced-grid" });
  await events.selectOption((await forced.getAttribute("value")) ?? "");
  await expect(page.getByText("Forced grid", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);

  await openStage(page, "Targets");
  await setMaximumReturnPolicy(page, "capped-continuation");
  await openStage(page, "Game");
  await open("Features");
  await open("Test");
  const scenario = page.getByRole("region", { name: "Test scenario" });
  await open("Run forced grid");
  const completion = scenario.getByRole("option", { name: /Round complete/u });
  await scenario
    .getByLabel("Event stream")
    .selectOption((await completion.getAttribute("value")) ?? "");
  await expect(scenario.getByLabel("Maximum return policy")).toHaveText(
    "Capped continuation",
  );
  await expect(scenario.getByLabel("Pool eligibility")).toHaveCount(0);
  await undoDraft(page);
  await expect(hash).toHaveText(configured ?? "");

  await saveDraft(page, "Grid effects fixture");
  await page.reload();
  await open("Features");
  await expect(hash).toHaveText(configured ?? "");
  await open("Disable Grid effects");
  await expect(hash).toHaveText(original ?? "");
});

test("settles an authored cascade cleanly at its repeat limit", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Start 5×3 Lines");
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await page.getByLabel("Repeat behavior").selectOption("cascade");
  await page.getByLabel("Repeat limit").fill("1");
  for (const name of ["Lemon", "Bell", "Star", "Diamond", "Seven"])
    await page.getByLabel(`${name} weight`, { exact: true }).fill("0");
  await click("Apply repeat and weights");
  await click("Test");
  await page.getByLabel("Forced grid symbol").selectOption("cherry");
  await click("Run forced grid");
  const scenario = page.getByRole("region", { name: "Test scenario" });
  await expect(scenario).toBeVisible();
  await expect(
    scenario.getByRole("option", { name: /Grid action · cascade/u }),
  ).toHaveCount(1);
  await expect(
    scenario.getByRole("option", { name: /Round complete/u }),
  ).toBeVisible();
});

test("authors Pay once per symbol with Until no win cascades, undo/redo, save/reopen and seeded replay", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const hash = page.getByLabel("Math hash");

  await click("Start 5×3 Lines");
  // Enable Grid effects first so v8 topology rules (Ways) are available in Win Rules.
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  // Remove default hold action so Until no win is valid (no Hold/Lock).
  await page.getByRole("button", { name: "Remove action 1" }).click();
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);

  // Configure Pay once per symbol on Ways in Win Rules using keyboard activation.
  await click("Win rules");
  await page
    .getByRole("group", { name: "Win rules" })
    .getByRole("button", { name: /Line wins/u })
    .click();
  await page.getByText("Advanced").click();
  await page.getByLabel("Match type").selectOption("ways");
  const payOnceToggle = page.getByRole("checkbox", {
    name: "Pay once per symbol",
  });
  await payOnceToggle.focus();
  await page.keyboard.press("Space");
  await expect(payOnceToggle).toBeChecked();
  await click("Apply win rules");
  if (isPhoneViewport(page)) await click("Done");

  // Return to Features to inspect the updated Math hash and enable Until no win via keyboard.
  await click("Features");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const payOnceHash = await hash.textContent();

  await click("Rules");
  await page.getByLabel("Repeat behavior").selectOption("cascade");
  const untilNoWinToggle = page.getByRole("checkbox", {
    name: /Until no win/i,
  });
  await untilNoWinToggle.focus();
  await page.keyboard.press("Space");
  await expect(untilNoWinToggle).toBeChecked();
  await expect(page.getByLabel("Repeat limit")).toHaveValue("32");
  await expect(page.getByLabel("Repeat limit")).toBeDisabled();
  await expect(
    page.getByText(/32-fall safety bound.*fails the round/i),
  ).toBeVisible();
  if (isPhoneViewport(page)) {
    const applyBtn = page.getByRole("button", {
      name: "Apply repeat and weights",
      exact: true,
    });
    expect((await applyBtn.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await click("Apply repeat and weights");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const configuredHash = await hash.textContent();
  expect(configuredHash).not.toBe(payOnceHash);

  // Undo/redo restores prior and configured hashes cleanly.
  await undoDraft(page);
  await expect(hash).toHaveText(payOnceHash ?? "");
  await redoDraft(page);
  await expect(hash).toHaveText(configuredHash ?? "");

  // Save and reopen preserves the exact math hash and Until no win setting.
  await saveDraft(page, "Pay once until no win fixture");
  await page.reload();
  await click("Features");
  await expect(hash).toHaveText(configuredHash ?? "");

  // Run a live seeded round against the API.
  await click("Test");
  await click("Run seeded round");
  await expect(
    page.getByRole("heading", { name: "Natural round" }),
  ).toBeVisible();
});

test("blocks incompatible drafts non-destructively, authors paid-round counter on compatible 12x strips, checks Targets/Analyze/Export/Playtest, and verifies real v10 archive offline", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();

  // 1. Starter 5x3 Lines exceeds stop/action limits -> MUST block with guidance
  //    instead of silently truncating strips or discarding actions!
  await click("Start 5×3 Lines");
  const hash = page.getByLabel("Math hash");
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const starterHash = await hash.textContent();
  await expect(
    page.getByRole("note", { name: "Paid-round counter requirements" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Enable paid-round counter",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(hash).toHaveText(starterHash ?? "");

  // 2. Import a compatible small-strip 12x draft (MBBB/MBBB/AB/B/B) via Studio Library.
  await page.goto("/");
  const library = page.getByRole("region", { name: "Library controls" });
  await page.getByText("Personal library", { exact: true }).click();
  await page.getByText("Import definition or table", { exact: true }).click();
  await library
    .getByLabel("Import text")
    .fill(makeCompatible12xDefinitionJson());
  await library.getByRole("button", { name: "Preview import" }).click();
  await library
    .getByLabel("New draft name")
    .fill(isPhoneViewport(page) ? "Counter 12x phone" : "Counter 12x desktop");
  await library.getByRole("button", { name: "Create imported draft" }).click();

  // 3. Follow the non-destructive guidance (remove starter action & repeat) before enabling counter.
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await expect(
    page.getByRole("note", { name: "Paid-round counter requirements" }),
  ).toBeVisible();
  await click("Remove action 1");
  await page.getByLabel("Repeat behavior").selectOption("none");
  await click("Apply repeat and weights");
  const enableBtn = page.getByRole("button", {
    name: "Enable paid-round counter",
    exact: true,
  });
  await expect(enableBtn).toBeEnabled();
  await enableBtn.click();

  const markerSelect = page.getByRole("combobox", {
    name: "Counter marker symbol",
  });
  const wildSelect = page.getByRole("combobox", {
    name: "Counter wild symbol",
  });
  await expect(markerSelect).toBeVisible();
  await expect(wildSelect).toBeVisible();

  // Set marker = bell, wild = seven (matches 12x combined award: 10x cherry + 2x crossing).
  await wildSelect.selectOption("seven");
  await markerSelect.selectOption("bell");

  // Verify crossing prize opt-out persists across marker edits (keyboard toggle!).
  const crossingBox = page.getByRole("checkbox", {
    name: /proposed flat crossing prize/i,
  });
  await expect(crossingBox).toBeChecked();
  await crossingBox.focus();
  await page.keyboard.press("Space");
  await expect(crossingBox).not.toBeChecked();
  await markerSelect.selectOption("lemon");
  await expect(crossingBox).not.toBeChecked();
  await markerSelect.selectOption("bell");
  await expect(crossingBox).not.toBeChecked();
  if (!isPhoneViewport(page)) {
    // Re-enable optional crossing prize on desktop so desktop tests 12.00x combined award
    // and phone tests the crossing-prize-off 10.00x variant.
    await crossingBox.focus();
    await page.keyboard.press("Space");
    await expect(crossingBox).toBeChecked();
  }

  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);

  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const counterHash = await hash.textContent();

  // Undo & redo preserve exact counter configuration.
  await undoDraft(page);
  await expect(hash).not.toHaveText(counterHash ?? "");
  await redoDraft(page);
  await expect(hash).toHaveText(counterHash ?? "");

  // Save & reopen preserves exact mathHash and counter settings.
  await saveDraft(
    page,
    isPhoneViewport(page)
      ? "Paid-round counter 12x phone"
      : "Paid-round counter 12x desktop",
  );
  await page.reload();
  await click("Features");
  await expect(hash).toHaveText(counterHash ?? "");

  // 4. Targets shows feasibility-only notice and disables independent-spin volatility.
  await openStage(page, "Targets");
  await expect(
    page.getByText(
      /Paid-round counter active: Targets checks feasibility only/i,
    ),
  ).toBeVisible();

  // 5. Analyze renders exact stationary Markov weights table and largest combined award.
  await openStage(page, "Analyze");
  await expect(
    page.getByRole("table", { name: "Stationary state weights" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", {
      name: "Paid-round counter exact stationary analysis",
    }),
  ).toContainText(isPhoneViewport(page) ? "10.00×" : "12.00×");

  // 6. Export enforces mandatory Targets feasibility gate before download.
  await openStage(page, "Export");
  await expect(
    page.getByRole("button", {
      name: /Download v10 state-conditioned package/i,
    }),
  ).toBeDisabled();
  await expect(
    page
      .getByRole("region", {
        name: "Paid-round counter exact stationary analysis",
      })
      .getByRole("alert"),
  ).toContainText(/Export blocked by Targets/i);

  // 7. Playtest carries counter state forward across spins and isolates 1x -> 2x -> 1x stakes.
  await playtestTrigger(page).click();
  const counterStatus = page.getByRole("status", {
    name: "Paid-round counter status",
  });
  await expect(counterStatus).toContainText("Counter 0/7");
  await page.getByRole("button", { name: /^Spin/u }).click();
  await expect(counterStatus).toContainText(/Entry 0 \+/);
  const afterFirstSpinText = (await counterStatus.textContent()) ?? "";
  const exitMatch = /Exit (\d)/u.exec(afterFirstSpinText);
  const stake1Exit = exitMatch ? exitMatch[1] : "0";

  const stakeSelect = page.getByRole("combobox", {
    name: "Paid-round counter stake",
  });
  await expect(stakeSelect).toBeEnabled();
  await stakeSelect.selectOption("2000000");
  await expect(counterStatus).toContainText("Counter 0/7");
  await stakeSelect.selectOption("1000000");
  await expect(counterStatus).toContainText(`Counter ${stake1Exit}/7`);

  // 8. Verify real Rust-emitted v10 package offline on /verify (definition-driven replay!).
  await page.goto("/verify", { waitUntil: "networkidle" });
  await page
    .getByLabel("Choose an Emotiona .tar archive")
    .setInputFiles(V10_FIXTURE_PATH);
  await expect(page.getByText(/Verified/i).first()).toBeVisible();
  await page.getByRole("tab", { name: /Pool/i }).click();
  await expect(
    page.getByRole("region", { name: "v10 state-conditioned Markov table" }),
  ).toContainText("32 stops");
});

/** A 32-stop counter game whose Targets equal its exact stationary analysis. */
function makeExportableCounterDefinitionJson(): string {
  const base = decodeLinesDraft(orchardLines);
  const locked = (numerator: bigint, denominator: bigint) => ({
    kind: "locked" as const,
    value: { numerator, denominator },
  });
  return exportDefinition({
    ...base,
    strips: [
      ["bell", "lemon", "lemon", "lemon"],
      ["bell", "lemon", "lemon", "lemon"],
      ["cherry", "lemon"],
      ["lemon"],
      ["lemon"],
    ],
    lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
    awards: [{ symbolId: "cherry", count: 3, multiplier: "10" }],
    winRules: {
      between: "sum",
      stack: "highest",
      wilds: [{ symbolId: "seven", excludes: [], ownPay: true }],
      multipliers: [],
      rules: [
        {
          id: "lines",
          kind: "line",
          direction: "left-to-right",
          minimum: 1,
          priority: 0,
          exclusive: false,
          overlap: true,
          within: "highest-per-path",
          symbols: [],
          awards: [],
        },
        {
          id: "crossing-prize",
          kind: "scatter",
          direction: "left-to-right",
          minimum: 1,
          priority: 5,
          exclusive: false,
          overlap: true,
          within: "highest",
          symbols: ["seven"],
          awards: [{ count: 1, amount: "2000000" }],
        },
      ],
    },
    gridEffects: {
      repeat: "none",
      limit: 0,
      actions: [],
      roundCounter: {
        markerSymbolId: "bell",
        wildSymbolId: "seven",
        threshold: 7,
      },
    },
    targets: {
      cap: 12_000_000n,
      zero: { share: locked(919_609n, 1_153_984n) },
      ranges: [
        {
          lower: 1n,
          upper: 12_000_000n,
          share: locked(234_375n, 1_153_984n),
          exacts: [],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 1n, denominator: 1n },
            },
            mean: { numerator: 113_099n, denominator: 46_875n },
          },
        },
      ],
    },
  });
}

test("cancels a paid-round counter search, then downloads a package that verifies offline", async ({
  page,
}, info) => {
  await page.goto("/");
  const library = page.getByRole("region", { name: "Library controls" });
  await page.getByText("Personal library", { exact: true }).click();
  await page.getByText("Import definition or table", { exact: true }).click();
  await library
    .getByLabel("Import text")
    .fill(makeExportableCounterDefinitionJson());
  await library.getByRole("button", { name: "Preview import" }).click();
  await library
    .getByLabel("New draft name")
    .fill(`Counter export ${info.project.name}`);
  await library.getByRole("button", { name: "Create imported draft" }).click();
  await openStage(page, "Export");

  const generate = page.getByRole("button", {
    name: "Generate & verify v10 pool",
  });
  const download = page.getByRole("button", {
    name: /Download v10 state-conditioned package/u,
  });
  await expect(generate).toBeEnabled();
  // Hold the search request so that it is still running when cancelled.
  const runs = "**/api/studio/round-counter/runs";
  await page.route(runs, () => undefined);
  const aborted = page.waitForEvent("requestfailed");
  await generate.click();
  const cancelled = page.waitForResponse(/\/round-counter\/runs\/cancel$/u);
  await page.getByRole("button", { name: "Cancel generation" }).click();
  // The held request never reaches the server, which therefore confirms nothing.
  expect(await (await cancelled).json()).toEqual({ outcome: "unknown" });
  await aborted;
  await expect(
    page.getByText(
      "Studio could not confirm the cancellation. A run may still be saved.",
    ),
  ).toBeVisible();
  await expect(download).toBeDisabled();

  await page.unroute(runs);
  await generate.click();
  await expect(page.getByText(/^Approved run /u)).toBeVisible();
  const saved = page.waitForEvent("download");
  await download.click();
  const archive = info.outputPath("counter.tar");
  await (await saved).saveAs(archive);

  await page.goto("/verify", { waitUntil: "networkidle" });
  await page
    .getByLabel("Choose an Emotiona .tar archive")
    .setInputFiles(archive);
  await expect(page.getByText(/Verified/iu).first()).toBeVisible();
});

test("authors rising cascade multipliers by keyboard, undo/redo, save/reopen and a forced cascade", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const hash = page.getByLabel("Math hash");

  await click("Start 5×3 Lines");
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await page.getByLabel("Repeat behavior").selectOption("cascade");
  await page.getByLabel("Repeat limit").fill("4");
  await click("Apply repeat and weights");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const plainHash = await hash.textContent();

  const toggle = page.getByRole("checkbox", {
    name: "Pay more with each cascade",
  });
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(page.getByLabel("Winning grid 4 multiplier")).toHaveValue("5");
  await expect(
    page.getByText(/×5 holds for later winning grids.*starts again at ×1/),
  ).toBeVisible();
  if (isPhoneViewport(page)) {
    for (const name of ["Add step", "Apply repeat and weights"]) {
      const button = page.getByRole("button", { name, exact: true });
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  await click("Apply repeat and weights");
  await expect(hash).not.toHaveText(plainHash ?? "");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const configuredHash = await hash.textContent();

  await undoDraft(page);
  await expect(hash).toHaveText(plainHash ?? "");
  await expect(toggle).not.toBeChecked();
  await redoDraft(page);
  await expect(hash).toHaveText(configuredHash ?? "");

  await saveDraft(page, "Rising cascade fixture");
  await page.reload();
  await click("Features");
  await expect(hash).toHaveText(configuredHash ?? "");
  await click("Rules");
  await expect(page.getByLabel("Winning grid 4 multiplier")).toHaveValue("5");

  await click("Test");
  await page.getByLabel("Forced grid symbol").selectOption("cherry");
  await click("Run forced grid");
  const scenario = page.getByRole("region", { name: "Test scenario" });
  await expect(
    scenario
      .getByRole("option", { name: /State change · cascade-multiplier/u })
      .first(),
  ).toBeAttached();

  await playtestTrigger(page).click();
  await page.getByRole("button", { name: /^Spin/u }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("authors a collect marker by keyboard, undo/redo, save/reopen/import and a forced collection", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const hash = page.getByLabel("Math hash");

  await click("Start 5×3 Lines");
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await click("Remove action 1");
  await page.getByLabel("Repeat behavior").selectOption("none");
  await click("Apply repeat and weights");
  await click("Add action");
  const action = page.getByRole("group", { name: /^1\./u });
  await action
    .getByRole("combobox", { name: "Action", exact: true })
    .selectOption("collect");
  await action
    .getByRole("combobox", { name: "Select cells", exact: true })
    .selectOption("symbol");
  await action
    .getByRole("combobox", { name: "Matching symbol", exact: true })
    .selectOption("cherry");
  await action.getByRole("button", { name: "Apply action" }).click();
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const unconditional = await hash.textContent();

  // Choose the marker and apply it with the keyboard.
  const marker = page.getByRole("combobox", { name: "Collect marker" });
  await marker.focus();
  await page.keyboard.type("Lemon");
  await expect(marker).toHaveValue("lemon");
  if (isPhoneViewport(page)) {
    for (const control of [
      marker,
      action.getByRole("button", { name: "Apply action" }),
    ]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  await action.getByRole("button", { name: "Apply action" }).press("Enter");
  await expect(hash).not.toHaveText(unconditional ?? "");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const guarded = await hash.textContent();

  await undoDraft(page);
  await expect(hash).toHaveText(unconditional ?? "");
  await expect(marker).toHaveValue("");
  await redoDraft(page);
  await expect(hash).toHaveText(guarded ?? "");

  await saveDraft(page, "Collect marker fixture");
  await page.reload();
  await click("Features");
  await expect(hash).toHaveText(guarded ?? "");
  await click("Rules");
  await expect(marker).toHaveValue("lemon");

  // A forced grid of coins that are also markers scales all fifteen cells.
  await action
    .getByRole("combobox", { name: "Matching symbol", exact: true })
    .selectOption("lemon");
  await action.getByRole("button", { name: "Apply action" }).click();
  await expect(hash).not.toHaveText(guarded ?? "");
  await click("Test");
  await page.getByLabel("Forced grid symbol").selectOption("lemon");
  await click("Run forced grid");
  const scenario = page.getByRole("region", { name: "Test scenario" });
  await expect(
    scenario
      .getByRole("option", { name: /Collect ×15 visible markers/u })
      .first(),
  ).toBeAttached();

  await playtestTrigger(page).click();
  await page.getByRole("button", { name: /^Spin/u }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);

  // The definition imports with its marker.
  const imported = exportDefinition({
    ...decodeLinesDraft({ ...orchardLines, winRules: classicWinRules }),
    gridEffects: {
      repeat: "none",
      limit: 0,
      actions: [
        {
          id: "coins",
          kind: "collect",
          select: { kind: "symbol", id: "cherry" },
          values: [["1000000", 1]],
          marker: "lemon",
        },
      ],
    },
  });
  await page.goto("/");
  const library = page.getByRole("region", { name: "Library controls" });
  await page.getByText("Personal library", { exact: true }).click();
  await page.getByText("Import definition or table", { exact: true }).click();
  await library.getByLabel("Import text").fill(imported);
  await library.getByRole("button", { name: "Preview import" }).click();
  await library
    .getByLabel("New draft name")
    .fill(isPhoneViewport(page) ? "Marker phone" : "Marker desktop");
  await library.getByRole("button", { name: "Create imported draft" }).click();
  await click("Features");
  await click("Rules");
  await expect(marker).toHaveValue("lemon");
});

/**
 * A 5x3 game with 1,022 stops per reel: four ordinary symbols, four value
 * symbols and a collector, spread by a fixed linear congruential sequence.
 */
function longReelDropsDefinition() {
  let state = 17;
  const next = (bound: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
  const pick = (symbols: string) => symbols[next(symbols.length)]!;
  const strips = Array.from({ length: 5 }, () =>
    Array.from({ length: 1022 }, () => {
      const roll = next(20);
      return roll < 5 ? pick("PQRS") : roll < 9 ? "K" : pick("ABCD");
    }),
  );
  return JSON.stringify({
    version: 1,
    evaluatorVersion: 8,
    streamVersion: 1,
    id: "long-reel-drops",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    modes: [
      {
        id: "base",
        symbols: ["A", "B", "C", "D", "K", "P", "Q", "R", "S"],
        strips,
        lines: [0, 1, 2].map((row) => ({
          id: `row-${row + 1}`,
          rows: [row, row, row, row, row],
        })),
        awards: ["A", "B", "C", "D"].flatMap((symbolId) =>
          [
            [3, "2"],
            [4, "5"],
            [5, "12"],
          ].map(([count, amount]) => ({
            symbolId,
            count,
            amount: [amount],
            quantize: "exact",
          })),
        ),
        winRules: {
          between: "sum",
          stack: "highest",
          wilds: [],
          multipliers: [],
          rules: classicWinRules.rules.map((rule) => ({
            ...rule,
            minimum: 3,
          })),
        },
        gridEffects: {
          repeat: "none",
          limit: 0,
          actions: [],
          symbolDrops: {
            collector: "K",
            values: [
              ["P", "1000000"],
              ["Q", "2000000"],
              ["R", "3000000"],
            ],
          },
        },
      },
    ],
  });
}

test("authors symbol drops on 1,022-stop reels and verifies the downloaded drops", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const hash = page.getByLabel("Math hash");
  const definition = longReelDropsDefinition();
  await page.goto("/");
  const library = page.getByRole("region", { name: "Library controls" });
  await page.getByText("Personal library", { exact: true }).click();
  await page.getByText("Import definition or table", { exact: true }).click();
  await library.getByLabel("Import text").fill(definition);
  await library.getByRole("button", { name: "Preview import" }).click();
  await library
    .getByLabel("New draft name")
    .fill(`Symbol drops ${info.project.name}`);
  await library.getByRole("button", { name: "Create imported draft" }).click();
  await click("Features");
  await click("Rules");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/u);
  const imported = await hash.textContent();

  const card = page.getByRole("group", { name: "Symbol drops" });
  const add = card.getByRole("button", { name: "Add value symbol" });
  await add.press("Enter");
  const fourth = card.getByLabel("Value of S (× wager)");
  await fourth.fill("4");
  await fourth.press("Enter");
  const leave = card.getByLabel("When value symbols leave");
  await leave.focus();
  await page.keyboard.type("Only");
  await expect(leave).toHaveValue("collected");
  await expect(hash).not.toHaveText(imported ?? "");
  const authored = await hash.textContent();
  await undoDraft(page);
  await expect(leave).toHaveValue("always");
  await redoDraft(page);
  await expect(leave).toHaveValue("collected");
  await expect(hash).toHaveText(authored ?? "");
  if (isPhoneViewport(page)) {
    for (const control of [add, leave, fourth]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);

  await saveDraft(page);
  await page.reload();
  await click("Features");
  await click("Rules");
  await expect(hash).toHaveText(authored ?? "");
  await expect(fourth).toHaveValue("4");
  await expect(leave).toHaveValue("collected");

  await click("Reels");
  await expect(page.getByText(/Reel 1 can refill from above/u)).toBeVisible();
  await click("Win rules");
  await expect(page.getByText(/Single-board evaluation\./u)).toBeVisible();
  await click("Features");
  await click("Test");
  await expect(page.getByLabel("Forced grid symbol")).toHaveCount(0);
  await click("Run seeded round");
  // Every board of the round is its own step.
  await expect(
    page.getByRole("option", { name: /Symbols fall/u }).first(),
  ).toBeAttached();
  await playtestTrigger(page).click();
  await page.getByRole("button", { name: /^Spin/u }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Generate from the same math and check what the package retained.
  const draft = previewDefinition(definition);
  const symbolDrops = {
    collector: "K",
    values: [
      ["P", "1000000"],
      ["Q", "2000000"],
      ["R", "3000000"],
      ["S", "4000000"],
    ] as const,
    leave: "collected" as const,
  };
  const authoring: unknown = JSON.parse(
    linesAuthoringJson({
      ...draft,
      gridEffects: { repeat: "none", limit: 0, actions: [], symbolDrops },
    }),
  );
  const jobs = "/api/generation/jobs";
  const id = randomBytes(16).toString("hex");
  const started = await page.request.post(jobs, {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      version: 1,
      driver: "lines-generation-v1",
      owner: "studio-member",
      id,
      draft: authoring,
      plan: {
        cap: "100000000000",
        exacts: [],
        ranges: [
          {
            lower: "1",
            upper: "100000000000",
            probability: { numerator: "1", denominator: "1" },
          },
        ],
      },
      settings: {
        seedPrefix: Array<number>(24).fill(0),
        seedBudget: 128,
        evidenceSeeds: 64,
        enumerationLimit: 1,
        maxRetained: 128,
      },
    },
  });
  expect(started.status(), await started.text()).toBe(202);
  await expect
    .poll(
      async () => (await page.request.get(`${jobs}/${id}/result`)).status(),
      { timeout: 60_000 },
    )
    .toBe(200);
  await closePhonePanelSheet(page);
  const menu = await openSavedHistory(page, "Runs");
  const entry = menu
    .getByRole("region", { name: "Run history" })
    .locator("details", { hasText: id });
  await entry.locator("summary").click();
  const select = entry.getByRole("button", { name: "Select verified run" });
  await select.click();
  await expect(select).toBeEnabled();
  await closeDraftMenu(page);
  await openStage(page, "Export");
  await expect(page.getByLabel("Generation run")).toHaveValue(id);
  await click("PAR sheet");
  await click("Modes & Reels");
  await expect(
    page.getByRole("heading", { name: "Grid effects · Symbol drops" }),
  ).toBeVisible();
  await click("Readiness");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /^(Verify|Save) and download$/u }).click(),
  ]);
  const archivePath = info.outputPath("symbol-drops.tar");
  await file.saveAs(archivePath);

  const verified = verifyArchive(new Uint8Array(await readFile(archivePath)));
  if (!verified.ok || verified.archive.kind !== "run-package")
    throw new Error("Expected a verified run package");
  const boards = verified.archive.rounds.map((round) => {
    const events = round["events"] as {
      payload: { operation?: string; markerCount?: number };
    }[];
    return events.filter(({ payload }) => payload.operation === "symbol-leave");
  });
  expect(
    boards.some(
      (leaves) =>
        leaves.length >= 3 &&
        leaves.some(({ payload }) => (payload.markerCount ?? 0) >= 2),
    ),
  ).toBe(true);
  const consumer = process.env.EMOTIONA_E2E_PACKAGE_CONSUMER;
  if (!consumer) throw new Error("Expected the built Rust package consumer");
  const replayed = spawnSync(consumer, ["--run", archivePath, "0"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  expect(replayed.status, replayed.stderr).toBe(0);

  await page.goto("/verify", { waitUntil: "networkidle" });
  await page
    .getByLabel("Choose an Emotiona .tar archive")
    .setInputFiles(archivePath);
  await expect(
    page.getByRole("heading", { name: "Every offline check passed" }),
  ).toBeVisible();
  expect(pageErrors).toEqual([]);
});
