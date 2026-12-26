import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { sessionDraftTest as test } from "./session-draft-reads";
import {
  clickStudioHome,
  closePhonePanelSheet,
  expectUndoDisabled,
  isPhoneViewport,
  openRulesGrid,
  openStage,
  openUtilityPanel,
  redoDraft,
  saveDraft,
  undoDraft,
  utilityPanel,
} from "./studio-panels";

test("edits a stop in the inspector and keeps it after reopening the saved game", async ({
  page,
}, testInfo) => {
  const bank = await openReels(page);
  const phone = isPhoneViewport(page);
  const stop = bank.getByRole("button", { name: /^Reel 1, stop 2,/u });
  const height = phone ? 48 : 40;
  for (const width of phone ? [320, 390] : [1280]) {
    await page.setViewportSize({ width, height: phone ? 844 : 800 });
    const target = await stop.boundingBox();
    expect(target?.height).toBe(height);
    expect(target?.width).toBeGreaterThanOrEqual(height);
    await expect(bank.locator(".studio-reel-window")).toHaveCount(1);
  }
  const original = await stop.getAttribute("aria-label");
  if (phone) await stop.tap();
  else await stop.click();
  const inspector = utilityPanel(page, "Inspector");
  await expect(
    inspector.getByRole("heading", { name: "Reel 1 · stop 2" }),
  ).toBeVisible();
  const symbol = inspector.getByRole("combobox", {
    name: "Symbol",
    exact: true,
  });
  await expect(symbol).toBeEnabled();
  await expect(symbol).toHaveValue("bell");
  await symbol.selectOption("seven");
  await closePhonePanelSheet(page);
  await expect(stop).toHaveAccessibleName(/Seven/u);
  await undoDraft(page);
  await expect(stop).toHaveAccessibleName(original ?? "");
  await redoDraft(page);
  await expect(stop).toHaveAccessibleName(/Seven/u);

  async function openStopLock() {
    await stop.click();
    return (await openUtilityPanel(page, "Inspector")).getByRole("switch", {
      name: "Lock stop",
      exact: true,
    });
  }
  const lock = await openStopLock();
  await expect(lock).not.toBeChecked();
  await lock.check();
  await expect(lock).toBeChecked();
  await closePhonePanelSheet(page);
  await undoDraft(page);
  await expect(await openStopLock()).not.toBeChecked();
  await closePhonePanelSheet(page);
  await redoDraft(page);
  await expect(await openStopLock()).toBeChecked();
  await closePhonePanelSheet(page);

  const name = `Redesign Reels ${testInfo.project.name}`;
  await saveDraft(page, name);
  const savedId = new URL(page.url()).searchParams.get("studio-draft");
  expect(savedId).toBeTruthy();
  await page.goto(`/?studio-draft=${savedId}&studio-preview=game`);
  await page.getByRole("button", { name: "Reels", exact: true }).click();
  await expect(stop).toHaveAccessibleName(/Seven/u);
});

test("keeps the last of eight reels reachable without scrolling the page sideways", async ({
  page,
  hasTouch,
}) => {
  const bank = await openReels(page);
  await page.locator('[data-tour="game-tab-win-rules"]').click();
  const grid = await openRulesGrid(page);
  const increase = grid.getByRole("button", { name: "Increase reels" });
  for (let index = 0; index < 3; index += 1) await increase.click();
  await closePhonePanelSheet(page);
  await page.getByRole("button", { name: "Reels", exact: true }).click();
  const last = bank.getByRole("button", { name: /^Reel 8, stop 2,/u });
  if (hasTouch) {
    const scroller = page.locator(".studio-reel-bank-scroll");
    await scroller.scrollIntoViewIfNeeded();
    const stop = bank.getByRole("button", { name: /^Reel 4, stop 2,/u });
    const box = await stop.boundingBox();
    if (!box) throw new Error("Reel 4 is hidden.");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      for (const distance of [20, 50, 90, 130]) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x - distance, y }],
        });
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect
        .poll(() => scroller.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
      await expect(
        page.getByRole("slider", { name: "Center stop" }),
      ).toHaveValue("2");
      await expect(
        bank.locator('[data-tour="reels-stop"][aria-pressed="true"]'),
      ).toHaveCount(0);
    } finally {
      await cdp.detach();
    }
  }
  for (const width of hasTouch ? [320, 390] : [1280]) {
    await page.setViewportSize({ width, height: hasTouch ? 844 : 800 });
    await last.scrollIntoViewIfNeeded();
    const target = await last.boundingBox();
    expect(target?.x).toBeGreaterThanOrEqual(0);
    expect(target?.height).toBe(hasTouch ? 48 : 40);
    expect(target?.width).toBeGreaterThanOrEqual(hasTouch ? 48 : 40);
    if (hasTouch) await last.tap();
    else await last.click();
    await expect(
      utilityPanel(page, "Inspector").getByRole("heading", {
        name: "Reel 8 · stop 2",
      }),
    ).toBeVisible();
    await closePhonePanelSheet(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
});

async function openReels(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start 5×3 Lines" }).click();
  await page.getByRole("button", { name: "Reels", exact: true }).click();
  return page.getByRole("group", { name: "Reel bank" });
}

async function checkWhileDragging(
  page: Page,
  handle: Locator,
  touch: boolean,
  check: () => Promise<void>,
  distance = 30,
) {
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error("The reel drag handle is hidden.");
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);

  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    try {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + distance }],
      });
      await check();
    } finally {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
    }
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x, y + distance, { steps: 8 });
      await check();
    } finally {
      await page.mouse.up();
    }
  }
}

test("drags across the outer stop edge and accepts a later swap destination", async ({
  page,
  hasTouch,
}) => {
  const bank = await openReels(page);
  const scrollMode = page.getByRole("radiogroup", { name: "Scroll mode" });
  const location = isPhoneViewport(page)
    ? ".studio-reels-header"
    : ".studio-shell-actions";
  await expect(
    page.locator(location).getByRole("radiogroup", { name: "Scroll mode" }),
  ).toBeVisible();
  await expect(
    scrollMode.getByRole("radio", { name: "Move together" }),
  ).toHaveAttribute("aria-checked", "true");
  const center = page.getByRole("slider", { name: "Center stop" });
  await checkWhileDragging(
    page,
    bank.locator('[data-tour="reels-stop"]').first(),
    hasTouch,
    async () => await expect(center).toHaveValue("3"),
    -40,
  );
  await expect(
    bank.locator('[data-tour="reels-stop"][aria-pressed="true"]'),
  ).toHaveCount(0);
  const source = bank.getByRole("button", { name: /^Reel 1, stop 2, Bell/u });
  if (hasTouch) await source.tap();
  else await source.click();
  await closePhonePanelSheet(page);
  await checkWhileDragging(
    page,
    page.getByRole("button", { name: "Drag to scroll" }),
    hasTouch,
    async () => await expect(center).toHaveValue("1"),
  );
  await expectUndoDisabled(page);
  const inspector = await openUtilityPanel(page, "Inspector");
  await inspector.getByRole("button", { name: "Swap this stop" }).click();
  await closePhonePanelSheet(page);
  const destination = bank.getByRole("button", {
    name: /^Reel 1, stop 3, Diamond/u,
  });
  if (hasTouch) await destination.tap();
  else await destination.click();
  await closePhonePanelSheet(page);
  await expect(
    bank.getByRole("button", { name: /^Reel 1, stop 3, Bell/u }),
  ).toBeVisible();
});

test("redraws the cyclic window during a drag, swaps once and undoes", async ({
  page,
  hasTouch,
}) => {
  const bank = await openReels(page);
  const center = page.getByRole("slider", { name: "Center stop" });
  const phone = isPhoneViewport(page);
  await page.getByRole("button", { name: "Previous center stop" }).click();
  await expect(center).toHaveValue("1");
  await checkWhileDragging(
    page,
    page.getByRole("button", { name: "Drag to scroll" }),
    hasTouch,
    async () => {
      await expect(center).toHaveValue("10");
      await expect(
        bank.getByRole("button", {
          name: "Reel 1, stop 1, Cherry, visible bottom, wrap",
        }),
      ).toBeVisible();
      await expect(
        bank.getByRole("button", {
          name: "Reel 5, stop 1, Star, visible bottom, wrap",
        }),
      ).toBeVisible();
      if (!phone) {
        await expect(
          page.getByRole("button", { name: "Undo", exact: true }),
        ).toBeDisabled();
      }
    },
  );
  await expectUndoDisabled(page);

  await page.getByRole("button", { name: "Next center stop" }).click();
  await expect(center).toHaveValue("1");
  await checkWhileDragging(
    page,
    bank.getByRole("button", {
      name: "Reel 1, stop 1, Cherry, visible middle, wrap",
    }),
    hasTouch,
    async () => await expect(center).toHaveValue("10"),
  );
  await expectUndoDisabled(page);

  await page.getByRole("radio", { name: "One reel", exact: true }).click();
  await page.getByRole("button", { name: "Next center stop" }).click();
  await expect(center).toHaveValue("1");
  await expect(
    bank.getByRole("button", {
      name: "Reel 5, stop 10, Cherry, visible middle",
    }),
  ).toBeVisible();
  await expect(
    bank.getByRole("button", {
      name: "Reel 1, stop 1, Cherry, visible middle, wrap",
    }),
  ).toBeVisible();
  await bank.getByRole("button", { name: /^Reel 1, stop 9, Seven/u }).click();
  await page.getByRole("button", { name: "Swap this stop" }).click();
  await closePhonePanelSheet(page);
  await bank.getByRole("button", { name: /^Reel 1, stop 10, Cherry/u }).click();
  await closePhonePanelSheet(page);
  await expect(
    bank.getByRole("button", {
      name: "Reel 1, stop 10, Seven, visible middle",
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await undoDraft(page);
  await expect(
    bank.getByRole("button", {
      name: "Reel 1, stop 10, Cherry, visible middle",
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(center).toHaveValue("10");
  await expectUndoDisabled(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("protects locked stops and keeps copy and lock changes out of existing Studio", async ({
  page,
  checkSavedGameReads,
}) => {
  const bank = await openReels(page);

  await bank.getByRole("button", { name: /^Reel 1, stop 3, Diamond/u }).click();
  const reelLength = page.getByRole("switch", {
    name: "Lock reel",
    exact: true,
  });
  await expect(reelLength).not.toBeChecked();
  await reelLength.click();
  await expect(reelLength).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Insert above" }),
  ).toBeDisabled();
  await reelLength.click();
  await expect(reelLength).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Insert above" }),
  ).toBeEnabled();
  const stopLock = page.getByRole("switch", { name: "Lock stop", exact: true });
  await expect(stopLock).not.toBeChecked();
  await stopLock.click();
  await expect(stopLock).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Swap this stop" }),
  ).toBeDisabled();
  await closePhonePanelSheet(page);
  await bank.getByRole("button", { name: /^Reel 2, stop 3, Cherry/u }).click();
  await page.getByRole("button", { name: "Copy this stop" }).click();
  await closePhonePanelSheet(page);
  await bank
    .getByRole("button", { name: /^Reel 1, stop 3, Diamond.*locked$/u })
    .click();
  await expect(page.getByRole("alert")).toContainText("Unlock");
  await page.getByRole("button", { name: "Cancel copy" }).click();
  await bank
    .getByRole("button", { name: /^Reel 1, stop 3, Diamond.*locked$/u })
    .click();
  await page.getByRole("button", { name: "Copy this stop" }).click();
  await closePhonePanelSheet(page);
  await bank.getByRole("button", { name: /^Reel 2, stop 3, Cherry/u }).click();
  await closePhonePanelSheet(page);
  await expect(
    bank.getByRole("button", { name: /^Reel 2, stop 3, Diamond/u }),
  ).toBeVisible();
  await clickStudioHome(page);
  const discard = page.getByRole("alertdialog");
  await discard.getByRole("button", { name: "Cancel" }).click();
  await expect(
    bank.getByRole("button", { name: /^Reel 2, stop 3, Diamond/u }),
  ).toBeVisible();
  await clickStudioHome(page);
  await discard.getByRole("button", { name: "Discard and return" }).click();
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();
  await checkSavedGameReads();
});

test("resizes mixed reels, wraps them by the same delta and protects each reel's constraints", async ({
  page,
}) => {
  const bank = await openReels(page);
  const phone = isPhoneViewport(page);
  const inspector = await openUtilityPanel(page, "Inspector");
  await inspector.getByText("Configure lengths").click();
  await inspector.getByLabel("Resize scope").selectOption("all");
  const lengths = [6, 72, 100, 48, 120];
  for (const [reel, length] of lengths.entries()) {
    await inspector
      .getByLabel(`Reel ${reel + 1} length`, { exact: true })
      .fill(String(length));
  }
  const apply = inspector.getByRole("button", { name: "Apply lengths" });
  await apply.click();
  await closePhonePanelSheet(page);
  for (const [reel, length] of lengths.entries()) {
    await expect(
      bank.getByRole("button", {
        name: `Reel ${reel + 1}, ${length} stops`,
        exact: true,
      }),
    ).toBeVisible();
  }
  if (phone) {
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 640 });
      const targets = await bank
        .getByRole("button", { name: /visible middle/u })
        .evaluateAll((stops) =>
          stops.map((stop) => {
            const { width, height } = stop.getBoundingClientRect();
            return { width, height };
          }),
        );
      expect(targets).toHaveLength(lengths.length);
      for (const target of targets) {
        expect(target.width).toBeGreaterThanOrEqual(48);
        expect(target.height).toBe(48);
      }
    }
  } else {
    await expect(
      page.getByRole("img", { name: /^Reel 1 composition: .*Diamond 1 of 6/u }),
    ).toBeVisible();
  }

  const previous = page.getByRole("button", { name: "Previous center stop" });
  await previous.click();
  await previous.click();
  for (const [reel, length] of lengths.entries()) {
    await expect(
      bank.getByRole("button", {
        name: new RegExp(
          `^Reel ${reel + 1}, stop ${length}, .*visible middle`,
          "u",
        ),
      }),
    ).toBeVisible();
  }

  await bank
    .getByRole("button", { name: "Reel 1, stop 6, Star, visible middle" })
    .click();
  await inspector
    .getByRole("switch", { name: "Lock stop", exact: true })
    .click();
  if (
    !(await inspector.getByLabel("Reel 1 length", { exact: true }).isVisible())
  ) {
    await inspector.getByText("Configure lengths").click();
  }
  await inspector.getByLabel("Resize scope").selectOption("all");
  await inspector.getByLabel("Reel 1 length", { exact: true }).fill("5");
  await inspector.getByLabel("Reel 2 length", { exact: true }).fill("71");
  await apply.click();
  await expect(inspector.getByRole("alert")).toContainText(
    "Unlock reel 1, stop 6",
  );
  await closePhonePanelSheet(page);
  await expect(
    bank.getByRole("button", { name: "Reel 2, 72 stops", exact: true }),
  ).toBeVisible();
  if (phone) await openUtilityPanel(page, "Inspector");
  await inspector
    .getByRole("switch", { name: "Lock stop", exact: true })
    .click();
  await closePhonePanelSheet(page);

  await page.getByRole("radio", { name: "One reel", exact: true }).click();
  const center = page.getByRole("slider", { name: "Center stop" });
  await center.focus();
  await center.press("Home");
  await expect(
    bank.getByRole("button", { name: /Reel 5, stop 120, .*visible middle/u }),
  ).toBeVisible();
  await bank
    .getByRole("button", { name: /^Reel 1, stop 3, Diamond, offset 2/u })
    .click();
  await expect(inspector.getByLabel("Diamond stops per reel")).toContainText(
    "1 / 6",
  );
  await expect(inspector.getByLabel("Diamond stops per reel")).toContainText(
    "16.67%",
  );
  await inspector
    .getByRole("button", { name: "Lock count", exact: true })
    .click();

  if (!(await inspector.getByLabel("Resize scope").isVisible())) {
    await inspector.getByText("Configure lengths").click();
  }
  await inspector.getByLabel("Resize scope").selectOption("one");
  const first = inspector.getByLabel("Reel 1 length", { exact: true });
  await first.fill("2");
  await apply.click();
  await expect(inspector.getByRole("alert")).toContainText(
    "Unlock the Diamond count on reel 1",
  );
  await inspector
    .getByRole("button", { name: "Unlock count", exact: true })
    .click();
  await inspector.getByLabel("Minimum length", { exact: true }).fill("2");
  await inspector.getByLabel("Maximum length", { exact: true }).fill("6");
  await inspector.getByLabel("Fix length at 6 stops").check();
  const constraints = inspector.getByRole("button", {
    name: "Apply constraints",
  });
  await constraints.click();
  await first.fill("2");
  await apply.click();
  await expect(inspector.getByRole("alert")).toContainText("fixed at 6 stops");
  await inspector.getByLabel("Fix length at 6 stops").uncheck();
  await constraints.click();
  await first.fill("2");
  await apply.click();
  await closePhonePanelSheet(page);
  await expect(
    bank.getByRole("button", { name: /Reel 1, stop 2, Bell, visible top/u }),
  ).toBeVisible();
  await expect(
    bank.getByRole("button", {
      name: /Reel 1, stop 1, Cherry, visible middle/u,
    }),
  ).toBeVisible();
  await expect(
    bank.getByRole("button", { name: /Reel 1, stop 2, Bell, visible bottom/u }),
  ).toBeVisible();
  await undoDraft(page);
  await expect(
    bank.getByRole("button", { name: "Reel 1, 6 stops", exact: true }),
  ).toBeVisible();
  await redoDraft(page);
  await expect(
    bank.getByRole("button", { name: "Reel 1, 2 stops", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("rebuilds a strip from the right-rail inspector after selecting a reel header", async ({
  page,
}) => {
  const bank = await openReels(page);
  await bank.getByRole("button", { name: "Reel 3, 10 stops" }).click();
  const inspector = await openUtilityPanel(page, "Inspector");
  await expect(
    inspector.getByRole("heading", { name: "Reel 3", exact: true }),
  ).toBeVisible();
  await inspector.getByLabel("Strip length").fill("6");
  await inspector.getByRole("button", { name: "Rebuild this reel" }).click();
  await expect(
    inspector.getByText("Rebuilt reel 3 from weights."),
  ).toBeVisible();
  await closePhonePanelSheet(page);
  await expect(
    bank.getByRole("button", { name: "Reel 3, 6 stops", exact: true }),
  ).toBeVisible();
  await undoDraft(page);
  await expect(
    bank.getByRole("button", { name: "Reel 3, 10 stops", exact: true }),
  ).toBeVisible();
});

test("regenerates a reel atomically and switches live feasibility to independent weights", async ({
  page,
}) => {
  const bank = await openReels(page);
  const phone = isPhoneViewport(page);
  const inspector = utilityPanel(page, "Inspector");
  const selectSource = async (value: "cyclic" | "independent") => {
    const panel = await openUtilityPanel(page, "Inspector");
    const select = panel.getByLabel("Draw source");
    if (!(await select.isVisible())) {
      await panel.getByText("Draw source", { exact: true }).click();
    }
    await select.selectOption(value);
    await closePhonePanelSheet(page);
  };
  const cherryStop = bank.getByRole("button", {
    name: /^Reel 1, stop 1, Cherry/u,
  });
  await cherryStop.click();
  await inspector
    .getByRole("switch", { name: "Lock stop", exact: true })
    .click();
  await inspector.getByText("Weights and arrangement", { exact: true }).click();
  const reel = inspector.getByRole("group", { name: "Reel 1 frequencies" });
  const regenerate = reel.getByRole("button", {
    name: "Regenerate unlocked stops",
  });
  await reel.getByLabel("Cherry weight").fill("60");
  await expect(reel.getByText("Requested 46.15%")).toBeVisible();
  await reel.getByLabel("Maximum in 3 visible rows").fill("0");
  await regenerate.click();
  await expect(reel.getByRole("alert")).toContainText(
    "Infeasible count for cherry",
  );
  await reel.getByLabel("Maximum in 3 visible rows").fill("3");
  await regenerate.click();
  await expect(reel.getByText("Achieved 5/10 (50.00%)")).toBeVisible();
  await closePhonePanelSheet(page);
  await expect(cherryStop).toHaveAccessibleName(/locked/u);
  await undoDraft(page);
  if (phone) await openUtilityPanel(page, "Inspector");
  if (!(await reel.isVisible())) {
    await inspector
      .getByText("Weights and arrangement", { exact: true })
      .click();
  }
  await expect(reel.getByLabel("Cherry weight")).toHaveValue("30");
  await closePhonePanelSheet(page);
  await redoDraft(page);
  if (phone) await openUtilityPanel(page, "Inspector");
  if (!(await reel.isVisible())) {
    await inspector
      .getByText("Weights and arrangement", { exact: true })
      .click();
  }
  await expect(reel.getByLabel("Cherry weight")).toHaveValue("60");
  await closePhonePanelSheet(page);

  await selectSource("independent");
  await expect(bank).toHaveCount(0);
  const weights = page.getByRole("group", {
    name: "Independent weights",
    exact: true,
  });
  for (const symbol of ["Bell", "Lemon", "Star", "Diamond", "Seven"]) {
    await weights.getByLabel(`${symbol} weight`).fill("0");
  }
  await weights.getByRole("button", { name: "Apply weights" }).click();
  await expect(weights.getByText("Applied 100.00%")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await openStage(page, "Targets");
  const feasibility = page.getByRole("region", { name: "Feasibility" });
  const check = feasibility.getByRole("button", { name: "Check feasibility" });
  const reply = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/studio/lines-feasibility",
  );
  await check.click();
  expect((await reply).ok()).toBe(true);
  await feasibility.getByRole("button", { name: "Details" }).click();
  await expect(feasibility).toContainText(
    "Checked weighted cell combinations.",
  );

  await openStage(page, "Game");
  await selectSource("cyclic");
  await expect(cherryStop).toHaveAccessibleName(/locked/u);
  await openStage(page, "Targets");
  await expect(feasibility.getByRole("status")).toHaveText(
    "The game or mix changed after the last check.",
  );
  await openStage(page, "Game");
  await undoDraft(page);
  await expect(weights.getByText("Applied 100.00%")).toBeVisible();
  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  await expect(page.getByLabel("Scenario award")).toHaveText("26×");
  await page.getByRole("button", { name: "Reels", exact: true }).click();
  await selectSource("cyclic");
  await page.getByRole("button", { name: "Win rules", exact: true }).click();
  await expect(page.getByLabel("Scenario award")).toHaveText("26×");
});

test("recovers an all-zero dormant source after remapping its last weighted symbol", async ({
  page,
}) => {
  const bank = await openReels(page);
  const phone = isPhoneViewport(page);
  const inspector = utilityPanel(page, "Inspector");
  const selectSource = async (value: "cyclic" | "independent") => {
    const panel = await openUtilityPanel(page, "Inspector");
    const select = panel.getByLabel("Draw source");
    if (!(await select.isVisible())) {
      await panel.getByText("Draw source", { exact: true }).click();
    }
    await select.selectOption(value);
    await closePhonePanelSheet(page);
  };
  const view = (name: string) =>
    page.getByRole("button", { name, exact: true });

  await selectSource("independent");
  const weights = page.getByRole("group", {
    name: "Independent weights",
    exact: true,
  });
  for (const symbol of ["Bell", "Lemon", "Star", "Diamond", "Seven"]) {
    await weights.getByLabel(`${symbol} weight`).fill("0");
  }
  await weights.getByRole("button", { name: "Apply weights" }).click();
  await expect(weights.getByText("Applied 100.00%")).toBeVisible();
  await view("Paylines").click();
  const positions = page.getByRole("group", { name: "Payline positions" });
  const position = positions.getByRole("button", {
    name: "Reel 1, row 1",
    exact: true,
  });
  await expect(position).toBeEmpty();
  await expect(
    page.getByText(/Each position draws an independent cell/u),
  ).toBeVisible();
  await view("Symbols").click();
  await view("Cherry").click();
  await closePhonePanelSheet(page);
  await view("Reels").click();
  if (phone) await openUtilityPanel(page, "Inspector");
  await inspector.getByText("Symbol settings").locator("visible=true").click();
  await expect(
    inspector.getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("Cherry");
  await closePhonePanelSheet(page);
  await selectSource("cyclic");
  await bank.getByRole("button", { name: /^Reel 1, stop 1, Cherry/u }).click();
  await expect(inspector.getByLabel("Cherry stops per reel")).toBeVisible();
  await closePhonePanelSheet(page);
  await undoDraft(page);
  await expect(weights).toBeVisible();
  if (phone) await openUtilityPanel(page, "Inspector");
  await expect(inspector.getByLabel("Cherry stops per reel")).toHaveCount(0);
  await closePhonePanelSheet(page);

  await selectSource("cyclic");
  await view("Symbols").click();
  await view("Cherry").click();
  await inspector.getByText("Symbol settings").click();
  await inspector.getByRole("button", { name: "Disable", exact: true }).click();
  await inspector.getByLabel("Replacement symbol").selectOption("bell");
  await inspector
    .getByRole("button", { name: "Remap and disable Cherry" })
    .click();
  await expect(
    inspector.getByRole("button", { name: "Enable", exact: true }),
  ).toBeVisible();
  await closePhonePanelSheet(page);
  await view("Reels").click();
  const remapped = bank.getByRole("button", { name: /^Reel 1, stop 1, Bell/u });
  await expect(remapped).toBeVisible();
  await selectSource("independent");
  await expect(remapped).toBeVisible();
  const setup = page.getByRole("group", { name: "Set independent weights" });
  await expect(setup.getByLabel("Bell weight")).toHaveValue("0");
  await setup.getByLabel("Bell weight").fill("2");
  await setup.getByRole("button", { name: "Cancel source change" }).click();
  await expect(setup).toHaveCount(0);
  await selectSource("independent");
  await expect(setup.getByLabel("Bell weight")).toHaveValue("0");
  await setup.getByLabel("Bell weight").fill("2");
  await setup
    .getByRole("button", { name: "Apply weights and switch source" })
    .click();
  if (phone) await openUtilityPanel(page, "Inspector");
  await expect(inspector.getByLabel("Draw source")).toHaveValue("independent");
  await closePhonePanelSheet(page);
  await expect(weights.getByText("Applied 100.00%")).toBeVisible();
  await undoDraft(page);
  await expect(remapped).toBeVisible();
  await selectSource("independent");
  await expect(setup.getByLabel("Bell weight")).toHaveValue("0");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
