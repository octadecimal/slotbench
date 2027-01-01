import {
  applyWinRules,
  openRulesGrid,
  openRevision,
  modePicker,
  expectMode,
  pickMode,
  expectSingleMode,
} from "./studio-panels";
import { expect, test } from "@playwright/test";
import { readSeededLedger } from "../src/round-contract/seeded";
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
  utilityPanel,
} from "./studio-panels";

test("authors, tests and reopens a Free Spins definition", async ({ page }) => {
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await page.getByRole("button", { name: "Enable Free Spins" }).click();

  await expect(page.locator(".studio-feature-details > summary")).toBeVisible();
  const hash = page.getByLabel("Math hash");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const original = await hash.textContent();

  const flow = page.getByRole("group", { name: "Feature flow" });
  await expect(flow.locator("> svg")).toBeVisible();
  const freeNode = flow.getByRole("button", { name: /^Free Spins/ });
  const beforeHoverBg = await freeNode.evaluate(
    (element) => getComputedStyle(element).backgroundImage,
  );
  expect(beforeHoverBg).toContain("linear-gradient");
  await freeNode.hover();
  const afterHoverBg = await freeNode.evaluate(
    (element) => getComputedStyle(element).backgroundImage,
  );
  expect(afterHoverBg).toContain("linear-gradient");

  await page.getByRole("tab", { name: "Rules", exact: true }).click();
  const rules = page.getByRole("list", { name: "Ordered feature rules" });
  const ruleCards = rules.getByRole("button");
  await expect(ruleCards).toHaveCount(5);
  await expect(ruleCards.nth(0)).toContainText("Entry trigger");
  await expect(ruleCards.nth(1)).toContainText("Free Spins");
  await expect(ruleCards.nth(2)).toContainText("Win multiplier");
  await expect(ruleCards.nth(3)).toContainText("Retrigger");
  await expect(ruleCards.nth(4)).toContainText("Round end");

  await ruleCards.nth(0).click();
  const inspector = await openUtilityPanel(page, "Inspector");
  await inspector.getByText("Custom values", { exact: true }).click();
  await inspector.getByLabel("Entry threshold").fill("15");
  await inspector.getByRole("button", { name: "Apply custom values" }).click();
  await closePhonePanelSheet(page);

  await ruleCards.nth(3).click();
  const retriggerInspector = await openUtilityPanel(page, "Inspector");
  await retriggerInspector.getByText("Custom values", { exact: true }).click();
  await retriggerInspector.getByLabel("Extra spins", { exact: true }).fill("4");
  await retriggerInspector
    .getByRole("button", { name: "Apply custom values" })
    .click();
  await closePhonePanelSheet(page);

  await ruleCards.nth(2).click();
  const multiplierInspector = await openUtilityPanel(page, "Inspector");
  await multiplierInspector
    .getByRole("radiogroup", { name: "Increase by presets" })
    .getByRole("radio", { name: "2×", exact: true })
    .click();
  await closePhonePanelSheet(page);

  await page.getByRole("tab", { name: "Flow", exact: true }).click();
  await expect(flow).toContainText("15+ Star");
  await flow.getByRole("button", { name: /Entry trigger/ }).click();
  const entryInspector = await openUtilityPanel(page, "Inspector");
  await expect(entryInspector.getByLabel("Entry threshold")).toHaveValue("15");
  await closePhonePanelSheet(page);
  await expect(hash).not.toHaveText(original ?? "");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  const changed = await hash.textContent();
  await page.getByRole("tab", { name: "Test", exact: true }).click();
  const replay = page.getByRole("region", {
    name: "Free Spins sample replay",
  });
  await expect(replay).toBeVisible();
  await expect(replay).toContainText("Paid spin");
  await expect(page.getByText(/Entry needs 15 Star/)).toBeVisible();

  const natural = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/seeded-round"),
  );
  await page.getByRole("button", { name: "Run seeded round" }).click();
  const naturalResponse = await natural;
  expect(naturalResponse.ok()).toBe(true);
  const naturalRound: unknown = await naturalResponse.json();
  expect(naturalRound).toMatchObject({
    evaluatorVersion: 8,
    snapshotId: changed,
  });
  expect(
    readSeededLedger(naturalRound).some(
      ({ payload }) => payload.kind === "feature-entered",
    ),
  ).toBe(false);
  await expect(
    page.getByRole("region", { name: "Natural round" }),
  ).toBeVisible();

  const forced = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await page
    .getByRole("button", { name: "Force final-spin retrigger" })
    .click();
  const forcedResponse = await forced;
  expect(forcedResponse.ok()).toBe(true);
  const forcedRound: unknown = await forcedResponse.json();
  expect(forcedRound).toMatchObject({ kind: "forced-composed" });
  expect(() => readSeededLedger(forcedRound)).toThrow();
  const player = page.getByRole("region", { name: "Test scenario" });
  const stream = player.getByRole("listbox", { name: "Event stream" });
  await expect(stream.getByRole("option", { name: /Spin starts/ })).toHaveCount(
    7,
  );
  const event = stream.getByRole("option", { name: /spins-remaining/ });
  await stream.selectOption((await event.nth(2).getAttribute("value")) ?? "");
  await expect(
    player.getByLabel("spins-remaining", { exact: true }),
  ).toHaveText("0");
  const retrigger = event.nth(3);
  await stream.selectOption((await retrigger.getAttribute("value")) ?? "");
  await expect(
    player.getByLabel("spins-remaining", { exact: true }),
  ).toHaveText("4");
  await expect(
    player.getByLabel("current-multiplier", { exact: true }),
  ).toHaveText("3");
  await expect(
    player.getByLabel("next-multiplier", { exact: true }),
  ).toHaveText("5");

  await undoDraft(page);
  await expect(player).toHaveCount(0);
  await undoDraft(page);
  await undoDraft(page);
  await expect(hash).toHaveText(original ?? "");
  await redoDraft(page);
  await redoDraft(page);
  await redoDraft(page);
  await expect(hash).toHaveText(changed ?? "");

  await page.getByRole("tab", { name: "Flow", exact: true }).click();
  await page
    .getByRole("group", { name: "Feature flow" })
    .getByRole("button", { name: /^Free Spins/ })
    .click();
  const featureInspector = await openUtilityPanel(page, "Inspector");
  await featureInspector
    .getByRole("button", { name: "Override with cell weights" })
    .click();
  await expect(
    featureInspector.getByText("Feature override · Independent cell weights"),
  ).toBeVisible();
  await featureInspector.getByLabel("Star", { exact: true }).fill("0");
  await featureInspector.getByRole("button", { name: "Apply weights" }).click();
  await closePhonePanelSheet(page);
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
  await expect(hash).not.toHaveText(changed ?? "");
  await page.getByRole("tab", { name: "Test", exact: true }).click();
  const weighted = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await page
    .getByRole("button", { name: "Force final-spin retrigger" })
    .click();
  const weightedResponse = await weighted;
  expect(weightedResponse.ok()).toBe(true);
  expect(await weightedResponse.json()).toMatchObject({
    events: expect.arrayContaining([
      expect.objectContaining({
        modePath: ["base"],
        payload: expect.objectContaining({ kind: "grid-revealed" }),
      }),
      expect.objectContaining({
        modePath: ["base", "free-spins"],
        payload: expect.objectContaining({ kind: "cells-revealed" }),
      }),
    ]),
  });
  await page.getByRole("tab", { name: "Flow", exact: true }).click();
  await page
    .getByRole("group", { name: "Feature flow" })
    .getByRole("button", { name: /^Free Spins/ })
    .click();
  const restoreInspector = await openUtilityPanel(page, "Inspector");
  await restoreInspector
    .getByRole("button", { name: "Restore inheritance" })
    .click();
  await closePhonePanelSheet(page);
  await expect(hash).toHaveText(changed ?? "");

  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
  await saveDraft(page, "Free Spins demo");
  await page.reload();
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await expect(hash).toHaveText(changed ?? "");

  await page.getByRole("button", { name: "Optimize", exact: true }).click();
  await expect(page.locator('[data-tour="optimize-run"]')).toBeEnabled();
  if (isPhoneViewport(page)) {
    await page.locator('[data-tour="optimize-priorities-trigger"]').click();
  }
  await page.getByRole("radio", { name: "Step search", exact: true }).click();
  await closePhonePanelSheet(page);
  await expect(
    page.getByText(/Optimization is unavailable with Free Spins/),
  ).toBeVisible();
});

test("replays Free Spins immediately and steps without opening the phone modal sheet", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await page.getByRole("button", { name: "Enable Free Spins" }).click();

  await page.getByRole("button", { name: "Test round →" }).click();
  const replay = page.getByRole("region", {
    name: "Free Spins sample replay",
  });
  await expect(replay).toBeVisible();
  await expect(replay).toContainText("Paid spin");
  await expect(replay).toContainText("Spin award");
  await expect(replay).toContainText("Multiplier");
  await expect(replay).toContainText("Round total");

  await replay.getByRole("button", { name: "Step →" }).click();
  await expect(replay).toContainText("Free spin 1");
  if (isPhoneViewport(page)) {
    await expect(page.getByRole("dialog", { name: "Inspector" })).toHaveCount(
      0,
    );
  }
  await replay.getByRole("button", { name: "← Back" }).click();
  await expect(replay).toContainText("Paid spin");

  const inspector = await openUtilityPanel(page, "Inspector");
  await expect(
    inspector.getByRole("heading", { name: "Test scenario" }),
  ).toBeVisible();
  await inspector
    .getByRole("radiogroup", { name: "Stars on paid spin presets" })
    .getByRole("radio", { name: "2", exact: true })
    .click();
  await closePhonePanelSheet(page);
  await expect(replay).toContainText("Trigger needs 3 Stars");
  await expect(replay.getByRole("button", { name: "Step →" })).toBeDisabled();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
});

test("disabling Free Spins preserves explicitly authored classic Win Rules", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  const features = page.getByRole("button", { name: "Features", exact: true });
  const enable = page.getByRole("button", { name: "Enable Free Spins" });
  const disable = page.getByRole("button", { name: "Disable Free Spins" });
  const fit = page.locator('[data-tour="optimize-run"]');
  const open = (stage: string) =>
    page.getByRole("button", { name: stage, exact: true }).click();

  await features.click();
  const identity = page.getByLabel("Math hash");
  await expect(identity).toHaveText(/^[0-9a-f]{64}$/);
  const original = await identity.textContent();
  await enable.click();
  await disable.click();
  await expect(page.getByLabel("Math hash")).toHaveText(original ?? "");
  await open("Optimize");
  if (isPhoneViewport(page)) {
    await page.locator('[data-tour="optimize-priorities-trigger"]').click();
  }
  await page.getByRole("radio", { name: "Step search", exact: true }).click();
  await closePhonePanelSheet(page);
  await expect(fit).toBeEnabled();

  await open("Game");
  await open("Win rules");
  await openRulesGrid(page);
  await page
    .getByRole("button", { name: "Enable custom layout", exact: true })
    .click();
  await applyWinRules(page);
  await features.click();
  await enable.click();
  await disable.click();
  await open("Optimize");
  await expect(fit).toBeDisabled();
});

test("adopts feature and payout revisions without losing Win Rules ownership", async ({
  page,
}) => {
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  const features = page.getByRole("button", { name: "Features", exact: true });
  const enable = page.getByRole("button", { name: "Enable Free Spins" });
  const disable = page.getByRole("button", { name: "Disable Free Spins" });
  const hash = page.getByLabel("Math hash");

  async function identity() {
    await expect(hash).toHaveText(/^[0-9a-f]{64}$/);
    return hash.textContent();
  }

  async function nameRevision(name: string) {
    await expect(
      page.getByText("Saved", { exact: true }).first(),
    ).toBeVisible();
    const menu = await openSavedHistory(page, "Revisions");
    await menu.getByLabel("Revision name").fill(name);
    await menu.getByRole("button", { name: "Name revision" }).click();
    await expect(
      menu.getByRole("button", { name: new RegExp(`^${name} ?Version`, "u") }),
    ).toBeAttached();
    await closeDraftMenu(page);
  }

  async function compare(name: string) {
    const menu = await openSavedHistory(page, "Revisions");
    await openRevision(menu, name);
    await menu
      .getByRole("button", { name: "Compare with current draft" })
      .click();
    const group = menu.getByRole("group", {
      name: `Compare ${name} with current draft`,
    });
    await expect(group).toBeVisible();
    return {
      menu,
      payouts: group.getByLabel("Paytable and win rules · Changed"),
      feature: group.getByLabel("Free Spins · Changed"),
      adopt: group.getByRole("button", { name: "Adopt selected changes" }),
    };
  }

  await features.click();
  const baseHash = await identity();
  await saveDraft(page, "History Win Rules ownership");
  await nameRevision("Base");

  await enable.click();
  const enabledHash = await identity();
  await nameRevision("Automatic");
  let comparison = await compare("Base");
  await comparison.payouts.check();
  await comparison.adopt.click();
  await expect(comparison.menu.getByRole("alert")).toContainText(
    "Also adopt Free Spins",
  );
  await expect(hash).toHaveText(enabledHash ?? "");
  await comparison.payouts.uncheck();
  await comparison.feature.check();
  await comparison.adopt.click();
  await closeDraftMenu(page);
  await expect(hash).toHaveText(baseHash ?? "");
  await undoDraft(page);
  await expect(hash).toHaveText(enabledHash ?? "");
  await redoDraft(page);
  await expect(hash).toHaveText(baseHash ?? "");

  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  await openRulesGrid(page);
  await page
    .getByRole("button", { name: "Enable custom layout", exact: true })
    .click();
  await applyWinRules(page);
  await features.click();
  const explicitHash = await identity();
  expect(explicitHash).not.toBe(baseHash);
  await nameRevision("Explicit");

  comparison = await compare("Automatic");
  await comparison.feature.check();
  await comparison.adopt.click();
  await closeDraftMenu(page);
  await expect(hash).toHaveText(enabledHash ?? "");
  await disable.click();
  await expect(hash).toHaveText(explicitHash ?? "");
  await undoDraft(page);
  await expect(hash).toHaveText(enabledHash ?? "");

  comparison = await compare("Automatic");
  await comparison.payouts.check();
  await comparison.feature.check();
  await comparison.adopt.click();
  await closeDraftMenu(page);
  await expect(hash).toHaveText(enabledHash ?? "");
  await disable.click();
  await expect(hash).toHaveText(baseHash ?? "");
  await undoDraft(page);

  comparison = await compare("Explicit");
  await comparison.payouts.check();
  await comparison.adopt.click();
  await closeDraftMenu(page);
  await expect(hash).toHaveText(enabledHash ?? "");
  comparison = await compare("Base");
  await comparison.feature.check();
  await comparison.adopt.click();
  await closeDraftMenu(page);
  await expect(hash).toHaveText(explicitHash ?? "");
});

test("switches game modes with reactive ModeSelector, overrides per-mode sections with undo/revert, and falls back on disable", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: /Orchard Free Spins/i })
    .first()
    .click();

  await expectMode(page, "Base game");
  // A 1280px header has room for two short segments from the first paint.
  if (!isPhoneViewport(page))
    await expect(modePicker(page).segments).toBeVisible();
  await pickMode(page, "Free Spins");
  await expectMode(page, "Free Spins");

  // Overview shows the compact inheritance bar without horizontal overflow.
  const inheritance = page.getByRole("region", {
    name: "Free Spins inheritance",
  });
  await expect(inheritance).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if (isPhoneViewport(page)) {
    const heights = await page.evaluate(() => {
      const modeEl = document.querySelector<HTMLElement>(
        ".studio-shell-mode select",
      );
      const buttons = Array.from(
        document.querySelectorAll<HTMLElement>(".studio-mode-bar button"),
      );
      return [
        modeEl?.getBoundingClientRect().height ?? 0,
        ...buttons.map((button) => button.getBoundingClientRect().height),
      ];
    });
    for (const height of heights) {
      expect(height).toBeGreaterThanOrEqual(44);
    }
  }

  // Paytable starts inherited (read-only), then overrides and reverts in single undoable steps.
  await page.getByRole("button", { name: "Paytable", exact: true }).click();
  await expect(inheritance).toContainText("Inherited from Base game");
  await inheritance
    .getByRole("button", { name: "Override", exact: true })
    .click();
  await expect(inheritance).toContainText("Overridden in Free Spins");
  await undoDraft(page);
  await expect(inheritance).toContainText("Inherited from Base game");
  await redoDraft(page);
  await expect(inheritance).toContainText("Overridden in Free Spins");
  await inheritance
    .getByRole("button", { name: "Revert to Base", exact: true })
    .click();
  await expect(inheritance).toContainText("Inherited from Base game");

  // Win Rules scenario requests include modeId: "free-spins" while viewing Free Spins.
  const scenarioRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/studio/lines-scenario") &&
      (request.postData() ?? "").includes('"modeId":"free-spins"'),
  );
  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  await scenarioRequest;

  // Disabling Free Spins automatically falls back to Base game.
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await page
    .getByRole("button", { name: "Disable Free Spins", exact: true })
    .click();
  await expectSingleMode(page);
});

test("composes Free Spins + Cascades + overridden Free Spins strips/paytable across Features, Test, Playtest, Generate, Analyze, and Export", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start Pocket Free Spins" }).click();
  await expect(
    page.getByRole("heading", { name: "Game overview" }),
  ).toBeVisible();

  // 1. Verify no mutual-exclusion lock between Free Spins and custom Topology layout.
  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  await openRulesGrid(page);
  await expect(
    page.getByRole("button", { name: "Enable custom layout", exact: true }),
  ).toBeEnabled();

  await closePhonePanelSheet(page);

  // 2. Compose Base Cascades + Free Spins Sticky Holds + cascade-stepped multiplier in Features.
  await page.getByRole("button", { name: "Features", exact: true }).click();
  const gridCard = page.getByRole("region", { name: "Per-mode Grid effects" });
  await expect(gridCard).toBeVisible();

  await gridCard
    .getByRole("button", { name: "Enable Grid effects", exact: true })
    .click();
  await gridCard.getByLabel("Repeat behavior").selectOption("cascade");
  await gridCard.getByLabel("Repeat limit").fill("1");
  await gridCard
    .getByRole("button", { name: "Apply repeat and weights", exact: true })
    .click();

  await gridCard
    .getByRole("group", { name: "Grid effects mode" })
    .getByRole("button", { name: "Free Spins", exact: true })
    .click();
  await gridCard
    .getByRole("button", { name: "Override in Free Spins", exact: true })
    .click();
  await gridCard.getByLabel("Hold duration").selectOption("feature");
  await gridCard
    .getByRole("button", { name: "Apply action", exact: true })
    .click();
  await expect(gridCard).toContainText("Sticky across Free Spins");

  await expectRaisedSelection(
    gridCard.getByRole("group", { name: "Grid effects mode" }),
  );

  if (isPhoneViewport(page)) {
    const modeButtons = gridCard
      .getByRole("group", { name: "Grid effects mode" })
      .getByRole("button");
    const policyButtons = gridCard
      .getByRole("group", { name: "Free Spins Grid effects policy" })
      .getByRole("button");
    await expect(modeButtons).toHaveCount(2);
    await expect(policyButtons).toHaveCount(3);
    for (const control of [
      ...(await modeButtons.all()),
      ...(await policyButtons.all()),
    ]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  }

  // Configure cascade-stepped multiplier with resetPerSpin in the Free Spins Inspector.
  const flow = page.getByRole("group", { name: "Feature flow" });
  await flow.getByRole("button", { name: /Win multiplier/i }).click();
  const multInspector = await openUtilityPanel(page, "Inspector");
  await multInspector
    .getByRole("group", { name: "Step multiplier on" })
    .getByRole("button", { name: "Each cascade", exact: true })
    .click();
  await multInspector.getByLabel("Increase after each cascade").check();
  await multInspector.getByLabel("Reset multiplier each free spin").check();
  await closePhonePanelSheet(page);

  // 3. Use mode-switching deep link (Edit Paytable ↗) and override Free Spins paytable + cyclic strips.
  await flow.getByRole("button", { name: /^Free Spins/ }).click();
  const fsInspector = await openUtilityPanel(page, "Inspector");
  await fsInspector
    .getByRole("button", { name: "Edit Paytable ↗", exact: true })
    .click();
  await closePhonePanelSheet(page);

  await expectMode(page, "Free Spins");
  const inheritance = page.getByRole("region", {
    name: "Free Spins inheritance",
  });
  await inheritance
    .getByRole("button", { name: "Override", exact: true })
    .click();
  await page.getByRole("button", { name: /Cherry, 3 matches/u }).click();
  const payInspector = await openUtilityPanel(page, "Inspector");
  await payInspector.getByRole("switch", { name: "Lock", exact: true }).click();
  await payInspector.getByLabel("Award ×").fill("2");
  await payInspector
    .getByRole("button", { name: "Apply & lock", exact: true })
    .click();
  await closePhonePanelSheet(page);

  // Override Free Spins cyclic strips as well.
  await page.getByRole("button", { name: "Reels", exact: true }).click();
  await expectMode(page, "Free Spins");
  await inheritance
    .getByRole("button", { name: "Override", exact: true })
    .click();
  await expect(inheritance).toContainText("Overridden in Free Spins");

  // 4. Features Test: verify composed forced grid + Free Spins entry & forced retrigger on v8.
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await page.getByRole("tab", { name: "Test", exact: true }).click();
  await page.getByLabel("Enter Free Spins on forced grid").check();
  await page.getByLabel("Forced grid symbol").selectOption("cherry");
  const forcedGridResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await page
    .getByRole("button", { name: "Run forced grid", exact: true })
    .click();
  const forcedGridRes = await forcedGridResponse;
  expect(forcedGridRes.ok()).toBe(true);
  expect(await forcedGridRes.json()).toMatchObject({ kind: "forced-composed" });
  const player = page.getByRole("region", { name: "Test scenario" });
  const stream = player.getByRole("listbox", { name: "Event stream" });
  await expect(
    stream.getByRole("option", { name: /Grid action · cascade/u }),
  ).toHaveCount(1);
  await expect(
    stream.getByRole("option", { name: /Feature entered/u }),
  ).toHaveCount(1);

  // 5. Playtest: verify desktop 1280x800 zero-scroll, phone >=44px targets, spin & Spin Inspector.
  await playtestTrigger(page).click();
  const playtest = page.getByRole("region", {
    name: "Emotiona Studio Interactive Playtest",
  });
  await expect(playtest).toBeVisible();
  if (!isPhoneViewport(page)) {
    await page.setViewportSize({ width: 1280, height: 800 });
    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(metrics.scrollHeight).toBeLessThanOrEqual(800);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(1280);
  } else {
    const spinBox = await playtest
      .getByRole("button", { name: /Spin · 1×/u })
      .boundingBox();
    expect(spinBox).not.toBeNull();
    expect(spinBox!.height).toBeGreaterThanOrEqual(44);
  }
  await playtest.getByRole("button", { name: "Turbo", exact: true }).click();
  await playtest.getByRole("button", { name: /Spin · 1×/u }).click();
  await expect(playtest.getByText(/Spin #1 settled/u)).toBeVisible();
  await playtest.getByRole("button", { name: "Inspect events" }).click();
  const rail = page.getByRole("complementary", {
    name: "Playtest session telemetry",
  });
  await expect(
    rail
      .getByRole("list", { name: "Seeded round events" })
      .getByRole("button", { name: /Feature entered/u }),
  ).toBeVisible();
  await closePhonePanelSheet(page);
  await openStage(page, "Game");

  // 6. Generate -> Analyze -> Export on the composed v8 game.
  const openRunRail = async () => {
    const presets = page.getByRole("group", { name: "Budget preset" });
    if (await presets.isVisible().catch(() => false)) return;
    const runTab = page
      .getByRole("tablist", { name: "Inspector views" })
      .getByRole("tab", { name: "Run" });
    if (await runTab.isVisible().catch(() => false)) {
      await runTab.click();
    } else {
      await page
        .getByRole("region", { name: "Live search" })
        .getByRole("button", { name: "Budget", exact: true })
        .click();
    }
    await expect(presets).toBeVisible();
  };

  await openStage(page, "Generate");
  await openRunRail();
  await page
    .getByRole("group", { name: "Budget preset" })
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  const jobStarted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/generation/jobs" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  const jobResponse = await jobStarted;
  expect(jobResponse.status(), await jobResponse.text()).toBe(202);
  const postedPayload = jobResponse.request().postDataJSON() as {
    draft?: { evaluatorVersion?: number; gridEffects?: unknown };
  };
  expect(postedPayload.draft?.evaluatorVersion).toBe(8);
  const createdJob = (await jobResponse.json()) as { id: string };
  await expect
    .poll(
      async () =>
        (
          await page.request.get(`/api/generation/jobs/${createdJob.id}/result`)
        ).status(),
      { timeout: 30_000 },
    )
    .toBe(200);
  await closePhonePanelSheet(page);
  const savedRun = page
    .getByRole("region", { name: "Saved results" })
    .locator(`li[data-run-id="${createdJob.id}"] button`)
    .first();
  await expect(savedRun).toBeVisible({ timeout: 15_000 });
  if ((await savedRun.getAttribute("aria-pressed")) !== "true") {
    await savedRun.click();
  }
  await expect(savedRun).toHaveAttribute("aria-pressed", "true");

  await openStage(page, "Analyze");
  const analyzeRegion = page.getByRole("region", {
    name: "Analyze",
    exact: true,
  });
  await expect(
    analyzeRegion.getByRole("heading", { name: "Payout ranges", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  const analysisNav = page.getByRole("navigation", { name: "Analysis views" });
  await analysisNav
    .getByRole("button", { name: "Features", exact: true })
    .click();
  await expect(
    page.locator('[data-tour="analyze-breakdown-features"]'),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator('[data-tour="analyze-breakdown-features"]'),
  ).toContainText("Free Spins");

  await openStage(page, "Export");
  const exportRegion = page.getByRole("region", {
    name: "Export",
    exact: true,
  });
  await expect(exportRegion).toBeVisible({ timeout: 15_000 });
  const exportNav = page.getByRole("navigation", { name: "Export views" });
  await expect(
    exportNav.getByRole("button", { name: "Round replay", exact: true }),
  ).toBeVisible();
  await expect(
    exportNav.getByRole("button", { name: "Package", exact: true }),
  ).toBeVisible();
});

test("authors Hold & Spin alongside Free Spins with priority ordering, forced/seeded tests, Playtest, Generate, Analyze attribution, and Export", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/?studio-preview=game");
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  await page.getByRole("button", { name: "Features", exact: true }).click();

  // 1. Enable Hold & Spin: verify default Lock action, Mode Selector entry, and lock removal guard.
  await page.getByRole("button", { name: "Enable Hold & Spin" }).click();
  await expect(
    modePicker(page)
      .select.getByRole("option", { name: "Hold & Spin" })
      .or(
        modePicker(page).segments.getByRole("radio", { name: "Hold & Spin" }),
      ),
  ).toHaveCount(1);

  const gridCard = page.getByRole("region", { name: "Per-mode Grid effects" });
  await expect(gridCard).toContainText("Lock weighted coins (Hold & Spin)");
  await gridCard.getByRole("button", { name: "Remove action 1" }).click();
  await expect(page.getByRole("alert")).toContainText(/Lock action/u);
  await expect(gridCard).toContainText("Lock weighted coins (Hold & Spin)");

  // 2. Compose Free Spins alongside Hold & Spin -> simultaneous sibling flow graph with priority swap.
  await page.getByRole("button", { name: "Enable Free Spins" }).click();
  const siblingFlow = page.getByRole("group", { name: "Feature flow" });
  await expect(
    siblingFlow.locator('[data-sibling="free-spins"]'),
  ).toHaveAttribute("data-rank", "1");
  await expect(
    siblingFlow.locator('[data-sibling="hold-spin"]'),
  ).toHaveAttribute("data-rank", "2");

  // Raise Hold & Spin priority above Free Spins, switch trigger symbol to Diamond (auto-syncing Lock),
  // and set threshold=1 so Hold & Spin triggers reliably and lands in starterMix exact buckets (2x/3x/5x/10x/25x).
  await siblingFlow.getByRole("button", { name: /3\+ Bells/u }).click();
  const entryInspector = await openUtilityPanel(page, "Inspector");
  await entryInspector
    .getByLabel("Trigger & lock symbol")
    .selectOption("diamond");
  await entryInspector
    .getByLabel("Trigger priority (higher runs first)")
    .fill("150");
  await entryInspector.getByText("Custom values", { exact: true }).click();
  await entryInspector.getByLabel("Entry threshold").fill("1");
  await entryInspector
    .getByRole("button", { name: "Apply custom values" })
    .click();
  await closePhonePanelSheet(page);
  await expect(gridCard).toContainText("Diamond");

  await expect(
    siblingFlow.locator('[data-sibling="hold-spin"]'),
  ).toHaveAttribute("data-rank", "1");
  await expect(
    siblingFlow.locator('[data-sibling="free-spins"]'),
  ).toHaveAttribute("data-rank", "2");

  // Configure Full-grid bonus (50x) and deep-link straight into Hold & Spin Paytable mode.
  await siblingFlow.getByRole("button", { name: /Bonus & mult/u }).click();
  const bonusInspector = await openUtilityPanel(page, "Inspector");
  await bonusInspector
    .getByRole("group", { name: "Full-grid bonus presets" })
    .getByRole("button", { name: "50×", exact: true })
    .click();
  await closePhonePanelSheet(page);
  await expect(siblingFlow).toContainText("Full grid +50×");

  await siblingFlow.getByRole("button", { name: /^Hold & Spin/u }).click();
  const hsModeInspector = await openUtilityPanel(page, "Inspector");
  await hsModeInspector
    .getByRole("button", { name: "Edit Paytable ↗", exact: true })
    .click();
  await closePhonePanelSheet(page);
  await expectMode(page, "Hold & Spin");
  await expect(
    page.getByRole("region", { name: "Hold & Spin inheritance" }),
  ).toBeVisible();

  // 3. Features Test: forced Hold & Spin reset, forced full-grid bonus, and simultaneous both-features test.
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await page.getByRole("tab", { name: "Test", exact: true }).click();

  const hsResetPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await page
    .getByRole("button", { name: "Force Hold & Spin reset", exact: true })
    .click();
  const hsResetRes = await hsResetPromise;
  expect(hsResetRes.ok()).toBe(true);
  expect(await hsResetRes.json()).toMatchObject({ kind: "forced-composed" });
  const player = page.getByRole("region", { name: "Test scenario" });
  const stream = player.getByRole("listbox", { name: "Event stream" });
  await expect(
    stream.getByRole("option", { name: /Grid action · carry-lock/u }),
  ).toHaveCount(1);
  await expect(
    stream.getByRole("option", { name: /Award · feat-\d+-lock-/u }).first(),
  ).toBeVisible();

  const hsFullPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await page
    .getByRole("button", { name: "Force Hold & Spin full grid", exact: true })
    .click();
  const hsFullRes = await hsFullPromise;
  expect(hsFullRes.ok()).toBe(true);
  const fullStream = page
    .getByRole("region", { name: "Test scenario" })
    .getByRole("listbox", { name: "Event stream" });
  await expect(
    fullStream.getByRole("option", { name: /Award · feat-\d+-full-grid/u }),
  ).toHaveCount(1);

  const bothPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await page
    .getByRole("button", { name: "Force both features", exact: true })
    .click();
  const bothRes = await bothPromise;
  expect(bothRes.ok()).toBe(true);
  const bothPayload = (await bothRes.json()) as {
    events: { modePath: string[]; payload: { kind: string } }[];
  };
  const enteredOrder = bothPayload.events
    .filter((e) => e.payload.kind === "feature-entered")
    .map((e) => e.modePath.at(-1));
  expect(enteredOrder).toEqual(["hold-spin", "free-spins"]);

  // 4. Playtest: verify desktop 1280x800 zero-scroll & narrow-phone >= 44px touch targets + Hold & Spin playback.
  await playtestTrigger(page).click();
  const playtest = page.getByRole("region", {
    name: "Emotiona Studio Interactive Playtest",
  });
  await expect(playtest).toBeVisible();
  if (!isPhoneViewport(page)) {
    await page.setViewportSize({ width: 1280, height: 800 });
    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(metrics.scrollHeight).toBeLessThanOrEqual(800);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(1280);
  } else {
    const spinBox = await playtest
      .getByRole("button", { name: /Spin · 1×/u })
      .boundingBox();
    expect(spinBox).not.toBeNull();
    expect(spinBox!.height).toBeGreaterThanOrEqual(44);
  }
  await playtest.getByRole("button", { name: "Turbo", exact: true }).click();
  for (let spin = 1; spin <= 8; spin += 1) {
    await playtest.getByRole("button", { name: /Spin · 1×/u }).click();
    await expect(
      playtest.getByText(new RegExp(`Spin #${spin} settled`, "u")),
    ).toBeVisible({
      timeout: 15_000,
    });
    if (
      await playtest
        .getByText(/Hold & Spin \(/u)
        .isVisible()
        .catch(() => false)
    ) {
      break;
    }
  }
  await expect(playtest.getByText(/Hold & Spin \(/u)).toBeVisible();
  await playtest.getByRole("button", { name: "Inspect events" }).click();
  const rail = page.getByRole("complementary", {
    name: "Playtest session telemetry",
  });
  await expect(
    rail
      .getByRole("list", { name: "Seeded round events" })
      .getByRole("button", { name: /Deferred locked coin/u })
      .first(),
  ).toBeVisible();
  await closePhonePanelSheet(page);
  await openStage(page, "Game");

  // 5. Generate -> Analyze Hold & Spin attribution -> Verified Export readiness.
  const openRunRail = async () => {
    const presets = page.getByRole("group", { name: "Budget preset" });
    if (await presets.isVisible().catch(() => false)) return;
    const runTab = page
      .getByRole("tablist", { name: "Inspector views" })
      .getByRole("tab", { name: "Run" });
    if (await runTab.isVisible().catch(() => false)) {
      await runTab.click();
    } else {
      await page
        .getByRole("region", { name: "Live search" })
        .getByRole("button", { name: "Budget", exact: true })
        .click();
    }
    await expect(presets).toBeVisible();
  };

  await openStage(page, "Generate");
  await openRunRail();
  await page
    .getByRole("group", { name: "Budget preset" })
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  const jobStarted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/generation/jobs" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  const jobResponse = await jobStarted;
  expect(jobResponse.status(), await jobResponse.text()).toBe(202);
  const postedPayload = jobResponse.request().postDataJSON() as {
    draft?: { evaluatorVersion?: number; features?: { modeId?: string }[] };
  };
  expect(postedPayload.draft?.evaluatorVersion).toBe(8);
  expect(
    postedPayload.draft?.features?.some((f) => f.modeId === "hold-spin"),
  ).toBe(true);
  const createdJob = (await jobResponse.json()) as { id: string };
  await expect
    .poll(
      async () =>
        (
          await page.request.get(`/api/generation/jobs/${createdJob.id}/result`)
        ).status(),
      { timeout: 30_000 },
    )
    .toBe(200);
  await closePhonePanelSheet(page);
  const savedRun = page
    .getByRole("region", { name: "Saved results" })
    .locator(`li[data-run-id="${createdJob.id}"] button`)
    .first();
  await expect(savedRun).toBeVisible({ timeout: 15_000 });
  if ((await savedRun.getAttribute("aria-pressed")) !== "true") {
    await savedRun.click();
  }
  await expect(savedRun).toHaveAttribute("aria-pressed", "true");

  await openStage(page, "Analyze");
  const analyzeRegion = page.getByRole("region", {
    name: "Analyze",
    exact: true,
  });
  await expect(
    analyzeRegion.getByRole("heading", { name: "Payout ranges", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  const analysisNav = page.getByRole("navigation", { name: "Analysis views" });
  await analysisNav
    .getByRole("button", { name: "Features", exact: true })
    .click();
  const featuresBreakdown = page.locator(
    '[data-tour="analyze-breakdown-features"]',
  );
  await expect(featuresBreakdown).toBeVisible({ timeout: 15_000 });
  await featuresBreakdown
    .getByRole("button", { name: /^Hold & Spin/u })
    .click();
  const featureInspector = utilityPanel(page, "Features");
  await expect(
    featureInspector.getByRole("heading", { name: "Hold & Spin", exact: true }),
  ).toBeVisible();
  await expect(featureInspector).toContainText("Counter resets per round");
  await expect(featureInspector).toContainText("Deferred locked coins");
  await closePhonePanelSheet(page);

  await openStage(page, "Export");
  const exportRegion = page.getByRole("region", {
    name: "Export",
    exact: true,
  });
  await expect(exportRegion).toBeVisible({ timeout: 15_000 });
  const exportNav = page.getByRole("navigation", { name: "Export views" });
  await expect(
    exportNav.getByRole("button", { name: "Round replay", exact: true }),
  ).toBeVisible();
  await expect(
    exportNav.getByRole("button", { name: "Package", exact: true }),
  ).toBeVisible();
});

test("authors symbol conversion by keyboard and plays a forced stage crossing", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/?studio-preview=game");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Start 5×3 Lines");
  await click("Features");
  await click("Enable Free Spins");
  const hash = page.getByLabel("Math hash");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/u);
  const additive = await hash.textContent();

  const flow = page.getByRole("group", { name: "Feature flow" });
  await flow.getByRole("button", { name: /Entry trigger/u }).click();
  let inspector = await openUtilityPanel(page, "Inspector");
  const toggle = inspector.getByRole("checkbox", {
    name: "Convert symbol types",
  });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  const first = inspector.getByRole("combobox", { name: "First symbol" });
  const destination = inspector.getByRole("combobox", { name: "Destination" });
  const source = await first.inputValue();
  const target = await destination.inputValue();
  const targetName = await destination.locator("option:checked").textContent();
  const sourceName = await first.locator("option:checked").textContent();
  // A repeated symbol is reported until the keyboard puts the source back.
  await first.focus();
  await page.keyboard.type(targetName ?? "");
  await expect(first).toHaveValue(target);
  await expect(destination).toHaveValue(target);
  await expect(
    inspector.getByText("Choose six different symbols."),
  ).toBeVisible();
  await page.waitForTimeout(1_100);
  await page.keyboard.type(sourceName ?? "");
  await expect(first).toHaveValue(source);
  await expect(
    inspector.getByText("Choose six different symbols."),
  ).toHaveCount(0);
  await closePhonePanelSheet(page);

  await expect(flow).toContainText("+2 spins each stage");
  await expect(hash).toHaveText(/^[0-9a-f]{64}$/u);
  await expect(hash).not.toHaveText(additive ?? "");
  const converted = await hash.textContent();
  // Each keystroke that changed a value is its own step back to Free Spins.
  for (let step = 0; step < 12; step += 1) {
    if ((await hash.textContent()) === additive) break;
    await undoDraft(page);
  }
  await expect(hash).toHaveText(additive ?? "");
  for (let step = 0; step < 12; step += 1) {
    if ((await hash.textContent()) === converted) break;
    await redoDraft(page);
  }
  await expect(hash).toHaveText(converted ?? "");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  await saveDraft(page, "Conversion demo");
  await page.reload();
  await click("Features");
  await expect(hash).toHaveText(converted ?? "");
  await expect(flow).toContainText("+2 spins each stage");
  await page.getByRole("tab", { name: "Rules", exact: true }).click();
  const rules = page.getByRole("list", { name: "Ordered feature rules" });
  await expect(rules.getByRole("button").nth(3)).toContainText("Stages");
  await expect(rules).not.toContainText("Retrigger");

  await page.getByRole("tab", { name: "Test", exact: true }).click();
  const sample = page.getByRole("region", { name: "Free Spins sample replay" });
  await sample.getByRole("button", { name: "Step →" }).click();
  await sample.getByRole("button", { name: "Step →" }).click();
  await expect(sample).toContainText("New stage added 2 spins");
  await expect(sample).toContainText("3 of 12 markers");

  const forced = page.waitForResponse((response) =>
    response.url().endsWith("/api/studio/feature-test"),
  );
  await click("Force stage crossing");
  const forcedResponse = await forced;
  expect(forcedResponse.ok(), await forcedResponse.text()).toBe(true);
  expect(await forcedResponse.json()).toMatchObject({
    events: expect.arrayContaining([
      expect.objectContaining({
        payload: expect.objectContaining({
          kind: "variable-set",
          id: "conversion-progress",
        }),
      }),
    ]),
  });
  await expect(
    page.getByRole("option", { name: /Convert symbols/u }).first(),
  ).toBeAttached();
  inspector = await openUtilityPanel(page, "Inspector");
  await expect(inspector.getByText("Stages")).toBeVisible();
  await closePhonePanelSheet(page);
  expect(pageErrors).toEqual([]);
});
