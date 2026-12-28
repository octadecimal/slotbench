import { expect, test } from "@playwright/test";
import pocketLines from "mechanaria-pocket-lines/game.json" with { type: "json" };

test("the studio opens the real preview and keeps its marks through dock changes", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");

  await expect(page).toHaveTitle("Mechanaria studio");
  await expect(
    page.getByRole("main", { name: "Mechanaria studio" }),
  ).toBeAttached();
  await expect(page.getByRole("tab", { name: "Preview" })).toBeVisible();
  await expect(page.getByText("Step 0", { exact: true })).toBeVisible();
  const preview = page.getByLabel("Live preview of the game at this step");
  const canvas = preview.locator("canvas:visible");
  const mark = preview.locator('[aria-hidden="true"] > div:visible');
  await expect(canvas).toBeVisible();
  await canvas.click();
  await expect(mark).toHaveCount(1);
  const links = page.getByRole("button", { name: "Links" });
  await links.click();
  await expect(mark).toHaveCount(0);
  await links.click();
  await expect(mark).toHaveCount(1);
  const before = await canvas.boundingBox();
  await page.getByRole("button", { name: "Hide the dock" }).click();
  await expect
    .poll(async () => (await canvas.boundingBox())?.height)
    .toBeGreaterThan(before?.height ?? 0);
  await expect(mark).toHaveCount(1);
  await page.getByRole("button", { name: "Show the dock" }).click();
  await page.getByRole("button", { name: "Use the whole centre" }).click();
  await expect(canvas).toBeHidden();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(canvas).toBeVisible();
  await expect(mark).toHaveCount(1);
  await page.setViewportSize({ width: 1180, height: 800 });
  await expect(mark).toHaveCount(1);
  await page.setViewportSize({ width: 393, height: 851 });
  await canvas.scrollIntoViewIfNeeded();
  await expect(canvas).toBeInViewport();
  await expect.poll(() => page.evaluate(() => scrollX)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("Vite's editor route is refused", async ({ request }) => {
  for (const path of [
    "/__open-in-editor",
    "/__open-in-editor?probe",
    "/__open-in-editor/extra",
    "/__OPEN-IN-EDITOR",
  ]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
});

test("the shell names both schema errors and their places", async ({
  page,
}) => {
  await page.route("**/game-file", (route) =>
    route.fulfill({
      json: {
        document: { ...pocketLines, title: false, stage: false },
        version: "fixture",
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toHaveText(
    "The game could not be opened",
  );
  await expect(page.getByRole("listitem")).toHaveText([
    /title.*expected string/i,
    /stage.*expected array/i,
  ]);
  await expect(
    page
      .getByLabel("Live preview of the game at this step")
      .locator(":scope > *"),
  ).toHaveCount(0);
});

// The second error is the orchestration that sets a field which the HUD declares.
test("the shell opens a game with one bad link and reports its errors", async ({
  page,
}) => {
  await page.route("**/game-file", (route) =>
    route.fulfill({
      json: {
        document: {
          ...pocketLines,
          frontend: {
            ...pocketLines.frontend,
            children: {
              ...pocketLines.frontend.children,
              hud: {
                ...pocketLines.frontend.children.hud,
                library: "missing-hud",
              },
            },
          },
        },
        version: "fixture",
      },
    }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Pocket Lines", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "2 errors" }),
  ).toBeVisible();
  const preview = page.getByLabel("Live preview of the game at this step");
  const note = preview.locator(".studio-preview-note");
  await expect(note.getByRole("alert")).toContainText(
    "The preview could not open",
  );
  for (const width of [1440, 1180]) {
    await page.setViewportSize({ width, height: 900 });
    const measured = await note.evaluate((element) => {
      const frame = element.parentElement;
      if (!frame) throw new Error("The build note has no preview frame.");
      const { paddingTop, paddingRight } = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      const area = frame.getBoundingClientRect();
      return {
        paddingTop: parseFloat(paddingTop),
        paddingRight: parseFloat(paddingRight),
        frameWidth: frame.clientWidth,
        inside:
          bounds.left >= area.left &&
          bounds.right <= area.right &&
          bounds.top >= area.top &&
          bounds.bottom <= area.bottom,
        fits:
          element.scrollWidth === element.clientWidth &&
          frame.scrollWidth === frame.clientWidth &&
          frame.scrollHeight === frame.clientHeight,
      };
    });
    expect(measured.paddingTop).toBeCloseTo(measured.frameWidth * 0.005, 2);
    expect(measured.paddingRight).toBeCloseTo(measured.frameWidth * 0.012, 2);
    expect(measured.inside).toBe(true);
    expect(measured.fits).toBe(true);
  }
});

test("a view changes the picture using its studio prop", async ({ page }) => {
  await page.goto("/e2e/pages/shell.html");
  const preview = page.getByLabel("Live preview of the game at this step");
  const canvas = preview.locator("canvas:visible");
  await expect(canvas).toBeVisible();
  const first = await canvas.elementHandle();
  const before = await preview.screenshot();
  await page.getByRole("button", { name: "Move bet readout" }).click();
  await expect
    .poll(() => first?.evaluate((element) => element.isConnected))
    .toBe(false);
  await expect(canvas).toBeVisible();
  expect((await preview.screenshot()).equals(before)).toBe(false);
  await expect(page.getByText("Step 0", { exact: true })).toBeVisible();
});

test("opening a sound selects every matching view and reveals the dock", async ({
  page,
}) => {
  await page.goto("/e2e/pages/shell.html");
  await page.getByRole("tab", { name: /Issues/ }).click();
  await page.getByRole("button", { name: "Hide the dock" }).click();
  await page.getByRole("button", { name: "Open sound" }).click();
  await expect(page.getByText("Inspector view")).toBeVisible();
  await expect(page.getByText("Sound bank view")).toBeVisible();
  await page.getByRole("button", { name: "Use the whole centre" }).click();
  await page.getByRole("button", { name: "Open mode map" }).click();
  await expect(page.getByText("Mode map view")).toBeVisible();
});

test("Links stays off across centre tabs and still permits the pick outline", async ({
  page,
}) => {
  await page.goto("/e2e/pages/shell.html");
  const preview = page.getByLabel("Live preview of the game at this step");
  const canvas = preview.locator("canvas:visible");
  const marks = preview.locator('[aria-hidden="true"] > div:visible');
  await expect(canvas).toBeVisible();
  const links = page.getByRole("button", { name: "Links" });
  await links.click();
  await page.getByRole("tab", { name: "Board" }).click();
  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(links).toHaveAttribute("aria-pressed", "false");
  await canvas.hover();
  await expect(marks).toHaveCount(0);
  await page.getByRole("button", { name: "Pick a readout" }).click();
  await canvas.hover();
  await expect(marks).toHaveCount(1);
});

test("repairing a broken reference removes the issue and enables play", async ({
  page,
}) => {
  const document = structuredClone(pocketLines);
  document.frontend.children.hud.references["bet.root"].element =
    "missing-readout";
  await page.route("**/game-file", (route) =>
    route.fulfill({ json: { document, version: "fixture" } }),
  );
  await page.goto("/e2e/pages/shell.html");
  const play = page.getByRole("button", { name: "Play round" });
  await expect(
    page.getByRole("button", { name: "1 error", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: /Issues\s*1/ })).toBeVisible();
  await expect(play).toBeDisabled();
  await page.getByRole("button", { name: "Repair bet readout" }).click();
  await expect(page.getByRole("button", { name: "No errors" })).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Issues", exact: true }),
  ).toBeVisible();
  await expect(play).toBeEnabled();
});

test("each populated rail panel scrolls inside the approved frame", async ({
  page,
}) => {
  await page.goto("/e2e/pages/shell.html");
  await expect(page.getByRole("button", { name: "Open sound" })).toBeVisible();
  for (const width of [1440, 1180]) {
    await page.setViewportSize({ width, height: 900 });
    const rail = page.getByRole("complementary", { name: "Game structure" });
    const panels = await rail.locator(":scope > div").evaluateAll((elements) =>
      elements.map((element) => ({
        height: element.clientHeight,
        overflow: element.scrollHeight > element.clientHeight,
      })),
    );
    expect(panels).toEqual([
      { height: 396, overflow: true },
      { height: 455, overflow: true },
    ]);
    const tab = page.getByRole("tab", { name: "Mode map" });
    await expect(page.locator("body")).toHaveCSS(
      "font-variant-numeric",
      "tabular-nums",
    );
    await expect(tab).toHaveCSS("font-variant-numeric", "tabular-nums");
    await expect(
      page.getByRole("tab", { name: "Inspector", exact: true }),
    ).toHaveCSS("font-variant-numeric", "tabular-nums");
    await expect(tab).toHaveCSS("flex-shrink", "0");
    await expect(tab).toHaveCSS("gap", "6px");
    await expect(tab).toHaveCSS("white-space", "nowrap");
    const chip = page.getByRole("button", {
      name: "Scenes rev 2",
      exact: true,
    });
    await expect(chip).toHaveCSS("height", "26px");
    await expect(chip).toHaveCSS("font-weight", "400");
    await expect(page.getByRole("button", { name: "No errors" })).toHaveCSS(
      "height",
      "32px",
    );
  }
});
