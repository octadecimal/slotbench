import { expect, test } from "@playwright/test";

test("the mode map shows Pocket Lines and follows the round", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");

  const tab = page.getByRole("tab", { name: "Mode map" });
  await tab.focus();
  await page.keyboard.press("Enter");
  const map = page.getByRole("tabpanel", { name: "Mode map" });
  const modes = map.getByRole("region", { name: "Modes in the math package" });
  await expect(modes.getByRole("region")).toHaveCount(1);
  const base = modes.getByRole("region", { name: "Base game" });
  await expect(base.locator(".mode-map-event")).toHaveText([
    "round started",
    "spin started",
    "stop drawn",
    "grid revealed",
    "wins evaluated",
    "award applied",
    "round completed",
  ]);
  await expect(base.getByText("Answered with nothing")).toHaveCount(1);
  await expect(map.getByText("No orchestration")).toHaveCount(0);
  // The names open the Orchestration tab.
  await expect(
    map.getByRole("button", { name: "Mark the wins" }),
  ).toBeVisible();
  await expect(
    map.locator("li.mode-map-row").filter({ hasText: "input.spinPressed" }),
  ).toContainText("Spin with Space");

  const current = map.locator("[aria-current]");
  await expect(current).toHaveCount(1);
  await expect(current).toContainText("Presenting");

  await page.setViewportSize({ width: 1180, height: 800 });
  const widths = await map.evaluate((panel) => ({
    scroll: panel.scrollWidth,
    client: panel.clientWidth,
  }));
  // The study's map is at least 760px wide, so it scrolls in this narrower centre.
  expect(widths.scroll).toBeGreaterThan(widths.client);
  // Every row of a mode and of "At any time" stays on one line. Two answers make two.
  const heights = await map
    .locator(".mode-map-mode li, .mode-map-anytime li")
    .evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().height),
    );
  expect(heights.filter((height) => height > 40)).toHaveLength(3);
  expect(errors).toEqual([]);
});

test("the mode map marks the event of the step it is at", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Mode map" }).click();
  const map = page.getByRole("tabpanel", { name: "Mode map" });
  await page.getByRole("button", { name: /^Step 8,/ }).click();
  await expect(map.locator("li[aria-current] .mode-map-event")).toHaveText(
    "grid revealed",
  );
  await expect(map.locator("li[aria-current] h2")).toHaveText("Presenting");
});
