import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  applyWinRules,
  closePhonePanelSheet,
  saveDraft,
  openRuleMatches,
  openRulesGrid,
  openWinRule,
  expectUndoDisabled,
  isPhoneViewport,
  openStage,
  openUtilityPanel,
  redoDraft,
  undoDraft,
  clickStudioHome,
} from "./studio-panels";

async function openPaths(page: Page) {
  await page.goto("/?studio-preview=paylines");
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  await page.getByRole("button", { name: "Paylines", exact: true }).click();
  return page.getByRole("region", { name: "Payline editor" });
}

test("edits geometry, rejects duplicates and generates all 243 paths in one revision", async ({
  page,
}) => {
  const editor = await openPaths(page);
  const cells = editor.getByRole("group", { name: "Payline positions" });
  const lines = editor.getByRole("group", { name: "Base lines" });
  await expect(editor.getByText("5 of 5 on · 243 possible")).toBeVisible();
  if (!isPhoneViewport(page)) {
    // The Status header shares its column's right edge with the row switches.
    const header = await editor
      .locator(".studio-payline-list-header > span:last-child")
      .boundingBox();
    const toggle = await lines.getByRole("switch").first().boundingBox();
    if (!header || !toggle) throw new Error("Paylines columns are not shown.");
    expect(
      Math.abs(header.x + header.width - (toggle.x + toggle.width)),
    ).toBeLessThanOrEqual(1);
    // Hover paints the whole row, never the selection button inside it.
    const row = lines
      .locator(".studio-payline-row:not([data-selected])")
      .first();
    const paint = (element: Element) =>
      getComputedStyle(element).backgroundColor;
    const idle = await row.evaluate(paint);
    await row.locator(".studio-payline-select").hover();
    await expect.poll(() => row.evaluate(paint)).not.toBe(idle);
    await expect(row.locator(".studio-payline-select")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
  }
  const inspector = await openUtilityPanel(page, "Inspector");
  await inspector.getByRole("button", { name: "Mirror", exact: true }).click();
  const alerts = isPhoneViewport(page) ? inspector : editor;
  await expect(alerts.getByRole("alert")).toContainText(
    "matches an enabled line",
  );
  await expectUndoDisabled(page);
  await openUtilityPanel(page, "Inspector");
  await inspector
    .getByRole("button", { name: "Duplicate", exact: true })
    .click();
  await expect(inspector.getByRole("switch", { name: "On" })).toBeDisabled();
  await expect(
    inspector.getByText(/Same path as enabled line 4/u),
  ).toBeVisible();
  await inspector.getByRole("button", { name: "Mirror", exact: true }).click();
  const editCells = isPhoneViewport(page)
    ? inspector.getByRole("group", { name: "Edit selected payline positions" })
    : cells;
  await expect(
    editCells.getByRole("button", { name: "Reel 1, row 3" }),
  ).toHaveAttribute("aria-pressed", "true");
  await editCells.getByRole("button", { name: "Reel 1, row 2" }).click();
  await inspector.getByRole("switch", { name: "On" }).check();
  await closePhonePanelSheet(page);
  await expect(
    lines.getByRole("button", { name: "Line 6 enabled" }),
  ).toHaveAttribute("aria-pressed", "true");
  await editor.getByRole("radio", { name: "All", exact: true }).click();
  await expect(cells.locator("polyline")).toHaveCount(6);
  await expect(cells.locator("polyline.studio-path-muted")).toHaveCount(5);
  await expect(cells.locator("polyline.studio-path-trace")).toHaveCount(1);
  const removeInspector = await openUtilityPanel(page, "Inspector");
  await removeInspector
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await closePhonePanelSheet(page);
  await expect(lines.getByRole("button")).toHaveCount(5);

  for (const count of [10, 20, 5]) {
    if (isPhoneViewport(page))
      await editor.getByRole("button", { name: "Change set" }).click();
    await page
      .getByRole("combobox", { name: "Load preset" })
      .selectOption(String(count));
    await closePhonePanelSheet(page);
    await expect(lines.getByRole("button")).toHaveCount(count);
    if (count === 10) {
      await undoDraft(page);
      await expect(lines.getByRole("button")).toHaveCount(5);
      await redoDraft(page);
      await expect(lines.getByRole("button")).toHaveCount(10);
    }
  }
  await editor.getByRole("radio", { name: "Coverage", exact: true }).click();
  await expect(
    cells.getByRole("button", { name: "Reel 1, row 1, 2 enabled paths" }),
  ).toBeVisible();
  if (isPhoneViewport(page))
    await editor.getByRole("button", { name: "Change set" }).click();
  await openUtilityPanel(page, "Inspector");
  const count = inspector.getByRole("spinbutton", { name: "Unique lines" });
  await count.fill("244");
  await expect(
    inspector.getByText("Enter a whole number from 1 to 243."),
  ).toBeVisible();
  await expect(
    inspector.getByRole("button", { name: "Generate lines" }),
  ).toBeDisabled();
  await closePhonePanelSheet(page);
  await expect(lines.getByRole("button")).toHaveCount(5);
  if (isPhoneViewport(page))
    await editor.getByRole("button", { name: "Change set" }).click();
  await count.fill("243");
  await inspector.getByRole("button", { name: "Generate lines" }).click();
  const generated = (isPhoneViewport(page) ? inspector : page).locator(
    "[data-toast]",
  );
  await expect(generated).toContainText("Generated 243 lines");
  await expect(generated).toBeInViewport();
  await expect(generated.getByRole("button", { name: "Undo" })).toBeEnabled();
  await expect(inspector.getByText("Min 81", { exact: true })).toBeVisible();
  await expect(inspector.getByText("Max 81", { exact: true })).toBeVisible();
  await closePhonePanelSheet(page);
  await expect(lines.getByRole("button", { name: /enabled$/u })).toHaveCount(
    243,
  );
  await expect(
    cells.getByRole("button", { name: /81 enabled paths$/u }),
  ).toHaveCount(15);
  await undoDraft(page);
  await expect(lines.getByRole("button")).toHaveCount(5);
  await redoDraft(page);
  await expect(lines.getByRole("button")).toHaveCount(243);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("explains a no-payline game in the inspector and lets the member undo a preset", async ({
  page,
}) => {
  await page.goto("/?studio-preview=paylines");
  await page.getByRole("button", { name: "Start 243 Ways" }).click();
  await page.getByRole("button", { name: "Paylines", exact: true }).click();
  const inspector = await openUtilityPanel(page, "Inspector");
  await expect(
    inspector.getByRole("heading", { name: "How this game pays" }),
  ).toBeVisible();
  const editor = page.getByRole("region", { name: "Payline editor" });
  const actions = isPhoneViewport(page) ? inspector : editor;
  await expect(actions.getByRole("button", { name: "Add line" })).toBeEnabled();
  await actions
    .getByRole("combobox", { name: "Load preset" })
    .selectOption("10");
  const toast = (isPhoneViewport(page) ? inspector : page).locator(
    "[data-toast]",
  );
  await expect(toast).toContainText("Loaded 10-line preset");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(
    inspector.getByRole("heading", { name: "How this game pays" }),
  ).toBeVisible();
  await closePhonePanelSheet(page);
  await expect(
    editor.getByRole("heading", { name: "This game has no paylines" }),
  ).toBeVisible();
});

test("paints a scenario and compares the same grid before and after disabling a line", async ({
  page,
}) => {
  const editor = await openPaths(page);
  const generationRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      (/\/api\/generation\//u.test(path) || path === "/api/games")
    )
      generationRequests.push(path);
  });
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const grid = page.getByRole("group", { name: "Scenario grid" });
  const award = page.getByLabel("Scenario award");
  await expect(award).toHaveText("26×");
  await expect(grid.getByRole("button", { name: /, paying$/u })).toHaveCount(7);
  const trace = await openRuleMatches(page);
  const match = trace.getByRole("button", { name: /Line 2 · Diamond × 3/u });
  await expect(match).toContainText("1× · Paid");
  await match.click();
  await expect(grid.getByRole("button", { name: /, paying$/u })).toHaveCount(3);
  await expect(
    grid.getByRole("button", { name: "Reel 5, row 1, Diamond", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Paint Cherry", exact: true }).click();
  await grid
    .getByRole("button", { name: "Reel 3, row 1, Diamond, paying" })
    .click();
  await expect(award).toHaveText("25×");
  await page.getByRole("button", { name: "Reset grid" }).click();
  await expect(award).toHaveText("26×");

  const ruleset = page.getByRole("group", { name: "Win rules" });
  await ruleset.getByRole("button", { name: /Line wins/u }).click();
  const ruleInspector = await openUtilityPanel(page, "Inspector");
  await ruleInspector.getByLabel("Minimum matches").selectOption("4");
  await expect(
    ruleInspector.getByText("L4 25×", { exact: true }),
  ).toBeVisible();
  await expect(ruleInspector.getByText("25×", { exact: true })).toBeVisible();
  await closePhonePanelSheet(page);
  await expect(award).toHaveText("25×");
  await undoDraft(page);
  await expect(award).toHaveText("26×");

  const navInspector = await openWinRule(page, /Line wins/u);
  await navInspector.getByRole("button", { name: /Active lines 5/u }).click();
  await closePhonePanelSheet(page);
  await editor.getByRole("button", { name: "Line 4 enabled" }).click();
  await (
    await openUtilityPanel(page, "Inspector")
  )
    .getByRole("switch", { name: "On" })
    .uncheck();
  await closePhonePanelSheet(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  await expect(award).toHaveText("1×");
  await expect(grid.getByRole("button", { name: /, paying$/u })).toHaveCount(3);
  await openRuleMatches(page);
  await expect(trace.getByRole("button", { name: /Line 4/u })).toHaveCount(0);
  await closePhonePanelSheet(page);
  await expect(page.getByText(/count toward seed quotas/u)).toBeVisible();
  await undoDraft(page);
  await expect(award).toHaveText("26×");
  expect(generationRequests).toEqual([]);
});

test("composes grid and line awards and explains rejected overlap", async ({
  page,
}) => {
  await openPaths(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const scenario = page.getByRole("region", { name: "Painted scenario" });
  const award = scenario.getByLabel("Scenario award");
  await expect(award).toHaveText("26×");
  await scenario.getByRole("button", { name: "Add rule", exact: true }).click();
  const scatter = await openWinRule(page, /Cherry scatter/u);
  const qualifiers = scatter.getByRole("group", { name: "Qualifying symbols" });
  for (const checkbox of await qualifiers.getByRole("checkbox").all()) {
    if (await checkbox.isChecked()) await checkbox.uncheck();
  }
  await qualifiers
    .getByRole("checkbox", { name: "Diamond", exact: true })
    .check();
  await applyWinRules(page);
  await expect(award).toHaveText("31×");

  await openWinRule(page, /Diamond scatter/u);
  await scatter
    .getByRole("checkbox", { name: "Allow shared positions" })
    .uncheck();
  if (!isPhoneViewport(page)) await expect(award).toHaveText("31×");
  await applyWinRules(page);
  await expect(award).toHaveText("26×");
  const trace = await openRuleMatches(page);
  await trace
    .getByRole("button", {
      name: /Diamond scatter · Diamond · 3 positions · 5× · Shares positions/u,
    })
    .click();
  await expect(scenario.locator('[data-rejected="true"]')).toHaveCount(3);

  await undoDraft(page);
  await expect(award).toHaveText("31×");
  await redoDraft(page);
  await expect(award).toHaveText("26×");
  await page.getByRole("button", { name: "Reels", exact: true }).click();
  const selectSource = async (value: "cyclic" | "independent") => {
    const panel = await openUtilityPanel(page, "Inspector");
    const sourceSelect = panel.getByLabel("Draw source");
    if (!(await sourceSelect.isVisible())) {
      await panel.getByText("Draw source", { exact: true }).click();
    }
    await sourceSelect.selectOption(value);
    return panel;
  };
  const sourcePanel = await selectSource("independent");
  const setupGroup = page.getByRole("group", {
    name: "Set independent weights",
  });
  const switchSource = setupGroup.getByRole("button", {
    name: "Apply weights and switch source",
  });
  if (await switchSource.isVisible()) {
    await closePhonePanelSheet(page);
    await setupGroup.getByLabel("Diamond weight").fill("2");
    await switchSource.click();
    await openUtilityPanel(page, "Inspector");
  }
  await expect(sourcePanel.getByLabel("Draw source")).toHaveValue(
    "independent",
  );
  await closePhonePanelSheet(page);
  const weightedRequest = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/studio/lines-scenario",
  );
  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  const weightedBody = (await weightedRequest).postData();
  expect(weightedBody).toContain('"evaluatorVersion":4');
  expect(weightedBody).toContain('"independentWeights"');
  await expect(award).toHaveText("26×");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
});

test("saves a disabled line, immediate rule direction and custom theme color together", async ({
  page,
}, testInfo) => {
  const editor = await openPaths(page);
  const line = editor.getByRole("button", { name: "Line 4 enabled" });
  await line.click();
  await (
    await openUtilityPanel(page, "Inspector")
  )
    .getByRole("switch", { name: "On" })
    .uncheck();
  await closePhonePanelSheet(page);
  const off = editor.getByRole("button", { name: "Line 4 disabled" });
  await expect(off).toBeVisible();
  await undoDraft(page);
  await expect(line).toBeVisible();
  await redoDraft(page);
  await expect(off).toBeVisible();

  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const rule = await openWinRule(page, /Line wins/u);
  await rule.getByLabel("Direction").selectOption("right-to-left");
  await closePhonePanelSheet(page);
  await undoDraft(page);
  await openWinRule(page, /Line wins/u);
  await expect(rule.getByLabel("Direction")).toHaveValue("left-to-right");
  await closePhonePanelSheet(page);
  await redoDraft(page);

  await page.locator('[data-tour="game-tab-theme"]').click();
  await page.getByRole("button", { name: /^Accent #/u }).click();
  await page.getByLabel("Accent hex").fill("#2255a2");
  await closePhonePanelSheet(page);
  await expect(
    page.getByRole("img", { name: "Custom theme preview" }),
  ).toBeVisible();
  await undoDraft(page);
  await expect(
    page.getByRole("img", { name: "Studio Slate theme preview" }),
  ).toBeVisible();
  await redoDraft(page);

  const title = `Game sections ${testInfo.project.name}`;
  await saveDraft(page, title);
  await clickStudioHome(page);
  const saved = page.getByRole("region", { name: "Saved games" });
  await saved.getByLabel("Search saved games").fill(title);
  await saved
    .getByRole("button", { name: `Open ${title}`, exact: true })
    .click();

  await page.locator('[data-tour="game-tab-paylines"]').click();
  await expect(off).toBeVisible();
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  await openWinRule(page, /Line wins/u);
  await expect(rule.getByLabel("Direction")).toHaveValue("right-to-left");
  await closePhonePanelSheet(page);
  await page.locator('[data-tour="game-tab-theme"]').click();
  await page.getByRole("button", { name: /^Accent #/u }).click();
  await expect(page.getByLabel("Accent hex")).toHaveValue("#2255a2");
});

test("Win rules sub-tabs retain pending priority through sheet rotation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPaths(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();

  const opener = page
    .getByRole("group", { name: "Win rules", exact: true })
    .getByRole("button", { name: /Line wins/u });
  await opener.click();
  const tabs = page.getByRole("tablist", { name: "Win rules inspector views" });
  const settings = tabs.getByRole("tab", { name: "Rule settings" });
  const matches = tabs.getByRole("tab", { name: "Matches" });
  const matchPanel = page.getByRole("tabpanel", {
    name: "Matches",
    exact: true,
  });
  const priority = page
    .getByRole("tabpanel", { name: "Rule settings" })
    .getByLabel("Priority");
  expect((await settings.boundingBox())?.height).toBeGreaterThanOrEqual(44);

  await page
    .getByRole("tabpanel", { name: "Rule settings" })
    .getByText("Advanced", { exact: true })
    .click();
  await priority.fill("12");
  await settings.press("End");
  await expect(matches).toBeFocused();
  await expect(matchPanel).toBeVisible();

  await page.setViewportSize({ width: 844, height: 390 });
  await openUtilityPanel(page, "Inspector");
  await expect(matches).toHaveAttribute("aria-selected", "true");
  await matches.press("Home");
  await expect(settings).toBeFocused();
  await expect(priority).toHaveValue("12");

  await page.setViewportSize({ width: 390, height: 844 });
  const inspector = await openUtilityPanel(page, "Inspector");
  await expect(
    inspector.getByRole("tab", { name: "Rule settings" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(priority).toHaveValue("12");
});

test("Rule settings returns to the grid after visiting Matches", async ({
  page,
}) => {
  await openPaths(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const inspector = await openRulesGrid(page);
  const tabs = inspector.getByRole("tablist", {
    name: "Win rules inspector views",
  });
  const settings = tabs.getByRole("tab", { name: "Rule settings" });
  const grid = inspector.getByRole("heading", { name: "Grid and layout" });
  await expect(grid).toBeVisible();
  const rows = inspector.getByLabel("Rows", { exact: true });
  const originalInput = await rows.elementHandle();
  await settings.press("End");
  await expect(grid).toBeHidden();
  await tabs.getByRole("tab", { name: "Matches" }).press("Home");
  await expect(settings).toBeFocused();
  await expect(grid).toBeVisible();
  expect(
    await rows.evaluate((input, original) => input === original, originalInput),
  ).toBe(true);
  await originalInput.dispose();
});

test("Done returns focus to the Win rules sheet opener", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPaths(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const opener = page
    .getByRole("group", { name: "Win rules", exact: true })
    .getByRole("button", { name: /Line wins/u });
  await opener.click();
  await closePhonePanelSheet(page);
  await expect(opener).toBeFocused();
});

test("pending Win rules block dismissal and keep both resolution actions reachable", async ({
  page,
}) => {
  await openPaths(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const inspector = await openWinRule(page, /Line wins/u);
  const priority = inspector.getByLabel("Priority");
  const recovery = page.getByRole("group", {
    name: "Pending win rule actions",
  });
  const apply = recovery.getByRole("button", { name: "Apply win rules" });
  const discard = recovery.getByRole("button", { name: "Discard rule edits" });
  const phone = isPhoneViewport(page);
  const close = phone
    ? inspector.getByRole("button", { name: "Done" })
    : inspector.getByRole("button", { name: "Close Inspector" });
  if (phone) {
    for (const control of [
      inspector.locator(".studio-win-more > summary"),
      inspector.locator("label").filter({ hasText: "Exclusive across rules" }),
    ]) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
  }
  await priority.fill("65536");
  await expect(close).toBeDisabled();
  await expect(apply).toBeDisabled();
  await expect(discard).toBeEnabled();
  await inspector.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.keyboard.press("Escape");
  if (phone) {
    await page
      .locator(".studio-preview-sheet-scrim")
      .click({ position: { x: 5, y: 5 } });
  }
  await expect(discard).toBeVisible();
  await expect(recovery.getByRole("status")).toContainText(
    "Priority in Rule settings, under Advanced",
  );
  const utilities = page.getByRole("tablist", { name: "Utility panels" });
  const inspectorTab = utilities.getByRole("tab", {
    name: "Inspector",
    exact: true,
  });
  const previewTab = utilities.getByRole("tab", {
    name: "Preview",
    exact: true,
  });
  await inspectorTab.click();
  await expect(priority).toHaveValue("65536");
  await previewTab.click();
  await discard.click();
  await expect(previewTab).toBeFocused();
  await inspectorTab.click();
  await expect(priority).toHaveValue("0");
  await expect(close).toBeEnabled();
  await priority.fill("4");
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(priority).toBeFocused();
  await expect(priority).toHaveValue("4");
  await expect(close).toBeEnabled();
  await close.click();
  await expect(inspector).toBeHidden();
});

test("keeps phone dock recovery reachable for settings edited outside the sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPaths(page);
  await page
    .getByRole("button", { name: "Test in Win rules", exact: true })
    .click();
  const resolution = page.getByLabel("Award resolution");
  const original = await resolution.inputValue();
  const stack = page.getByLabel("Stack multipliers");
  const originalStack = await stack.inputValue();
  const choice = await stack
    .locator("option:not(:checked)")
    .first()
    .getAttribute("value");
  if (!choice) throw new Error("Expected another multiplier setting.");
  await resolution.selectOption("highest");
  await stack.selectOption(choice);
  const actions = page.getByRole("group", { name: "Pending win rule actions" });
  await actions.getByRole("button", { name: "Discard rule edits" }).click();
  await expect(resolution).toHaveValue(original);
  await expect(stack).toHaveValue(originalStack);
  await expect(
    page.getByRole("button", { name: "More", exact: true }),
  ).toBeFocused();
  await resolution.selectOption("highest");
  await actions.getByRole("button", { name: "Apply win rules" }).click();
  await expect(actions).toBeHidden();
  await expect(resolution).toHaveValue("highest");
});

test("keeps pending phone Inspector edits and focus through Back and Forward", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPaths(page);
  await openStage(page, "Targets");
  const targetsUrl = page.url();
  await openStage(page, "Game");
  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  await expect(page).toHaveURL(
    /studio-preview=game&studio-section=win-rules$/u,
  );
  const gameUrl = page.url();
  const inspector = await openWinRule(page, /Line wins/u);
  const priority = inspector.getByLabel("Priority");
  const discard = page.getByRole("button", { name: "Discard rule edits" });
  await priority.fill("4");

  async function pressHistory(direction: "back" | "forward") {
    return page.evaluate(
      (direction) =>
        new Promise<void>((resolve) => {
          window.addEventListener("popstate", () => resolve(), { once: true });
          window.history[direction]();
        }),
      direction,
    );
  }

  await pressHistory("back");
  await expect(page).toHaveURL(gameUrl);
  await expect(priority).toBeFocused();
  await expect(priority).toHaveValue("4");
  await discard.click();
  await closePhonePanelSheet(page);
  await openStage(page, "Targets");
  await page.goBack();
  await expect(page).toHaveURL(gameUrl);
  await openWinRule(page, /Line wins/u);
  await priority.fill("5");
  await pressHistory("forward");
  await expect(page).toHaveURL(gameUrl);
  await expect(priority).toBeFocused();
  await expect(priority).toHaveValue("5");
  await discard.click();
  await closePhonePanelSheet(page);
  await page.goForward();
  await expect(page).toHaveURL(targetsUrl);
});
