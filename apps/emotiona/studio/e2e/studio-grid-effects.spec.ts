import { expect, test } from "@playwright/test";
import {
  expectRaisedSelection,
  isPhoneViewport,
  openStage,
  playtestTrigger,
  redoDraft,
  saveDraft,
  undoDraft,
} from "./studio-panels";
import { setMaximumReturnPolicy } from "./targets-controls";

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

test("authors paid-round counter, checks feasibility-only Targets, Analyze stationary table, and stateful Playtest", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Start 5×3 Lines");
  const hash = page.getByLabel("Math hash");
  await click("Features");
  await click("Enable Grid effects");
  await click("Rules");
  await click("Enable paid-round counter");
  await expect(
    page.getByRole("combobox", { name: "Counter marker symbol" }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Counter wild symbol" }),
  ).toBeVisible();
  if (isPhoneViewport(page)) {
    // Also exercise removing the optional flat crossing prize (distinct mathHash
    // isolates persisted counter state from the desktop project's run).
    const crossingBox = page.getByRole("checkbox", {
      name: /proposed flat crossing prize/i,
    });
    await expect(crossingBox).toBeChecked();
    await crossingBox.uncheck();
    await expect(crossingBox).not.toBeChecked();
  }
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const counterHash = await hash.textContent();

  // Undo & redo preserve exact counter configuration.
  await undoDraft(page);
  await expect(hash).not.toHaveText(counterHash ?? "");
  await redoDraft(page);
  await expect(hash).toHaveText(counterHash ?? "");

  // Save & reopen preserves exact mathHash and counter settings.
  await saveDraft(page, "Paid-round counter fixture");
  await page.reload();
  await click("Features");
  await expect(hash).toHaveText(counterHash ?? "");

  // Targets shows feasibility-only notice and disables independent-spin volatility.
  await openStage(page, "Targets");
  await expect(
    page.getByText(
      /Paid-round counter active: Targets checks feasibility only/i,
    ),
  ).toBeVisible();

  // Analyze renders exact stationary Markov weights table.
  await openStage(page, "Analyze");
  await expect(
    page.getByRole("table", { name: "Stationary state weights" }),
  ).toBeVisible();

  // Playtest carries counter state forward across spins and isolates stakes.
  await playtestTrigger(page).click();
  const counterStatus = page.getByRole("status", {
    name: "Paid-round counter status",
  });
  await expect(counterStatus).toContainText("Counter 0/7");
  await page.getByRole("button", { name: /^Spin/u }).click();
  await expect(counterStatus).toContainText(/Entry 0 \+/);
  // Switch stake to 2x -> isolated counter starts at 0/7.
  const stakeSelect = page.getByRole("combobox", {
    name: "Paid-round counter stake",
  });
  await expect(stakeSelect).toBeEnabled();
  await stakeSelect.selectOption("2000000");
  await expect(counterStatus).toContainText("Counter 0/7");
});
