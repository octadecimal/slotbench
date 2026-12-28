import { expect, test } from "@playwright/test";

for (const { width, height, rail, details } of [
  { width: 1440, height: 900, rail: 244, details: 348 },
  { width: 1024, height: 768, rail: 200, details: 320 },
]) {
  test(`the frame follows the desktop grid at ${width.toString()}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      "animatica",
    );
    await expect(
      page.getByRole("heading", { name: "Honey Hollow" }),
    ).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCSS("height", "48px");
    await expect(page.getByRole("banner")).toHaveCSS(
      "background-color",
      "rgb(21, 21, 20)",
    );
    await expect(
      page.getByRole("navigation", { name: "Scene elements" }),
    ).toHaveCSS("width", `${rail.toString()}px`);
    await expect(page.getByRole("complementary")).toHaveCSS(
      "width",
      `${details.toString()}px`,
    );
    await expect(page.getByRole("toolbar", { name: "Scene view" })).toHaveCSS(
      "height",
      "40px",
    );
    await expect(
      page.getByText(
        "Front to back, as in Scenaria. The artwork belongs to it.",
      ),
    ).toBeVisible();
    const stage = page.getByRole("main");
    await expect(stage).toHaveCSS(
      "width",
      `${(width - rail - details).toString()}px`,
    );
    await expect(stage).toHaveCSS("padding", "14px 16px");
    await expect(stage).toHaveCSS("background-size", "18px 18px");
    await expect(page.getByRole("region", { name: "Game moments" })).toHaveCSS(
      "height",
      "52px",
    );
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
    const download = page.getByRole("button", {
      name: "Game download, 3.11 of 4.00 megabytes. Show what it is made of",
    });
    await page.keyboard.press("Tab");
    await expect(download).toBeFocused();
    if (width === 1440) {
      await expect(page.getByText("rev 18")).toBeVisible();
    } else {
      await expect(page.getByText("rev 18")).toBeHidden();
    }
  });
}

test("the phone frame stacks and the keyboard opens and closes Elements", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("banner")).toHaveCSS("height", "52px");
  const toolbar = page.getByRole("toolbar", { name: "Scene view" });
  const stage = page.getByRole("main");
  const moments = page.getByRole("region", { name: "Game moments" });
  await expect(toolbar).toHaveCSS("height", "48px");
  await expect(toolbar).toHaveCSS("position", "sticky");
  await expect(stage).toHaveCSS("height", "223.375px");
  await expect(stage).toHaveCSS("top", "48px");
  await expect(moments).toHaveCSS("top", "271.375px");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await expect(page.getByRole("button", { name: "Undo" })).toHaveCSS(
    "width",
    "32px",
  );
  await expect(page.getByRole("button", { name: "Redo" })).toHaveCSS(
    "width",
    "32px",
  );

  const download = page.getByRole("button", {
    name: "Game download, 3.11 of 4.00 megabytes. Show what it is made of",
  });
  const elements = page.getByRole("button", { name: "Elements" });
  const rail = page.locator("#scene-elements");
  await expect(rail).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(download).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(elements).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(elements).toHaveAttribute("aria-expanded", "true");
  await expect(
    rail.getByRole("heading", { name: "Scene", exact: true }),
  ).toBeVisible();
  const railBottom = await rail.evaluate(
    (item) => item.getBoundingClientRect().bottom,
  );
  expect(
    await toolbar.evaluate((item) => item.getBoundingClientRect().top),
  ).toBe(railBottom);
  await page.keyboard.press("Space");
  await expect(elements).toHaveAttribute("aria-expanded", "false");
  await expect(rail).toBeHidden();
});
