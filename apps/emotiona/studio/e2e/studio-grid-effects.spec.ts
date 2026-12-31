import { expect, test } from "@playwright/test";
import {
  expectRaisedSelection,
  isPhoneViewport,
  openStage,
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
