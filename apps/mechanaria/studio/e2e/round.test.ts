import { expect, test, type Page } from "@playwright/test";

const start = [
  "round started",
  "spin started",
  ...Array<string>(5).fill("stop drawn"),
  "grid revealed",
  "wins evaluated",
];
const rounds = [
  {
    title: "Two lines win",
    events: [...start, "award applied", "award applied", "round completed"],
  },
  { title: "Nothing wins", events: [...start, "round completed"] },
];

const scrubber = (page: Page) =>
  page.getByRole("slider", { name: "Scrub through the recorded round" });

/** The step that the preview, the scrubber, the marks and the details are all at. */
async function expectStep(page: Page, step: number, events: readonly string[]) {
  await expect(scrubber(page)).toHaveValue(String(step));
  await expect(
    page.getByText(`Step ${step} of ${events.length}`, { exact: true }),
  ).toBeVisible();
  const marked = page.locator('[aria-current="step"]');
  await expect(marked).toHaveCount(1);
  await expect(marked).toHaveAccessibleName(new RegExp(`^Step ${step},`));
  const event = events[step - 1];
  await expect(
    page.getByText(event ? `Step ${step} · Base game · ${event}` : "Step 0", {
      exact: true,
    }),
  ).toBeVisible();
}

async function cells(page: Page, row: string) {
  const texts = await page
    .getByRole("table", { name: "Game model" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: row }) })
    .getByRole("cell")
    .allTextContents();
  return texts.map((text) => text.replace(", behind settled", ""));
}

for (const { title, events } of rounds) {
  const steps = events.length;
  test(`each step of "${title}" is reached by button, key and drag`, async ({
    page,
  }) => {
    await page.goto("/");
    await page
      .getByRole("combobox", { name: "Recorded round" })
      .selectOption({ label: title });
    await expect(page.getByText(`Step 0 of ${steps}`)).toBeVisible();
    const marks = page
      .getByRole("group", { name: "Events of the round" })
      .getByRole("button");
    await expect(marks).toHaveCount(steps + 1);

    for (let step = 1; step <= steps; step += 1) {
      await page.getByRole("button", { name: "Next event" }).click();
      await expectStep(
        page,
        title === "Two lines win" && step === 10 ? 11 : step,
        events,
      );
      if (title === "Two lines win" && step === 10) step = 11;
    }
    for (let step = steps - 1; step >= 0; step -= 1) {
      await page.getByRole("button", { name: "Previous event" }).click();
      if (title === "Two lines win" && step === 10) step = 9;
      await expectStep(page, step, events);
    }
    // From the current mark, which is the only one that Tab reaches.
    await marks.first().focus();
    for (let step = 1; step <= steps; step += 1) {
      await page.keyboard.press("ArrowRight");
      if (title === "Two lines win" && step === 10) step = 11;
      await expect(marks.nth(step)).toBeFocused();
      await expectStep(page, step, events);
    }
    await page.keyboard.press("Home");
    await expect(marks.first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(scrubber(page)).toBeFocused();
    await scrubber(page).focus();
    for (let step = 1; step <= steps; step += 1) {
      await page.keyboard.press("ArrowRight");
      if (title === "Two lines win" && step === 10) step = 11;
      await expectStep(page, step, events);
    }
    await page.keyboard.press("Home");
    await expectStep(page, 0, events);
    await page.keyboard.press("End");
    await expectStep(page, steps, events);
    await expect(scrubber(page)).toBeFocused();

    const box = await scrubber(page).boundingBox();
    if (!box) throw new Error("The scrubber is not on the page.");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width - 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 1, y, { steps: 60 });
    await page.mouse.up();
    await expectStep(page, 0, events);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, y, { steps: 60 });
    await page.mouse.up();
    await expectStep(page, steps, events);
  });
}

test("the winning round plays to its end, where shown equals settled", async ({
  page,
}) => {
  test.slow();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByText("Step 0 of 12")).toBeVisible();
  await expect
    .poll(() => cells(page, "Settled"))
    .not.toEqual(await cells(page, "Shown"));

  await page.getByRole("button", { name: "Play round" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play round" })).toBeVisible({
    timeout: 60_000,
  });

  await expectStep(page, 12, rounds[0]?.events ?? []);
  await expect(page.locator(".round-foot")).toContainText(
    "The round is over and every shown value equals its settled value.",
  );
  await expect(
    page.getByRole("status").filter({ hasText: "round" }),
  ).toHaveText(
    "The round is over and every shown value equals its settled value.",
  );
  const settled = await cells(page, "Settled");
  expect(settled.length).toBeGreaterThan(0);
  expect(await cells(page, "Shown")).toEqual(settled);
  expect(errors).toEqual([]);
});

test("at the narrowest width the detail shortens and no link is cut off", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.goto("/");
  const links = page.locator(".round-step .ui-orchestration-button");
  for (const [step, count] of [
    [9, 2],
    [12, 3],
  ] as const) {
    await page
      .getByRole("button", { name: new RegExp(`^Step ${step},`) })
      .click();
    await expect(links, `step ${step}`).toHaveCount(count);
    for (const link of await links.all()) {
      // Only the dock is scrolled, to where the link begins: three are wider than the
      // dock together. A clipped box would stay clipped.
      await link.evaluate((button) => {
        const panel = button.closest('[role="tabpanel"]');
        if (!panel) throw new Error("The link is in no dock.");
        panel.scrollLeft +=
          button.getBoundingClientRect().left -
          panel.getBoundingClientRect().left;
      });
      await expect(link).toBeInViewport({ ratio: 0.99 });
      expect(
        await link
          .locator("span")
          .evaluate((label) => label.scrollWidth <= label.clientWidth),
      ).toBe(true);
    }
  }
});
