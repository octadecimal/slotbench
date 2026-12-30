import { expect, test } from "@playwright/test";
import { watch } from "./support.ts";

const post = "/blog/we-asked-for-gold";

for (const width of [390, 1280]) {
  test(`loads without console problems or horizontal overflow at ${width}px`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const problems = watch(page, baseURL);
    await page.route((url) => url.origin !== baseURL, (route) => route.abort());
    await page.setViewportSize({ width, height: 844 });

    const response = await page.goto(post);
    expect(response?.status()).toBe(200);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(problems).toEqual([]);
  });
}

test("coins figure lays out 6-up on desktop and 3x2 on phone, and reveals ingot feedback", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(post);

  const coins = page.locator("#coins");
  const images = coins.locator(".coin-grid img");
  await expect(images).toHaveCount(6);
  const desktopBoxes = await Promise.all(
    Array.from({ length: 6 }, (_, i) => images.nth(i).boundingBox()),
  );
  const firstY = desktopBoxes[0]!.y;
  for (const box of desktopBoxes) {
    expect(Math.abs(box!.y - firstY)).toBeLessThan(2);
    expect(Math.abs(box!.width - box!.height)).toBeLessThan(2);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const phoneBoxes = await Promise.all(
    Array.from({ length: 6 }, (_, i) => images.nth(i).boundingBox()),
  );
  expect(Math.abs(phoneBoxes[1]!.y - phoneBoxes[0]!.y)).toBeLessThan(2);
  expect(Math.abs(phoneBoxes[2]!.y - phoneBoxes[0]!.y)).toBeLessThan(2);
  expect(phoneBoxes[3]!.y).toBeGreaterThan(phoneBoxes[0]!.y + phoneBoxes[0]!.height * 0.5);
  expect(Math.abs(phoneBoxes[4]!.y - phoneBoxes[3]!.y)).toBeLessThan(2);
  expect(Math.abs(phoneBoxes[5]!.y - phoneBoxes[3]!.y)).toBeLessThan(2);

  await expect(coins.locator("figcaption .js-only")).toHaveText("Six tries. Same two words.");
  await expect(coins.locator(".prompt")).toHaveText("Which two words did we type?");
  const coinBtn = coins.getByRole("button", { name: "Gold coin" });
  const ingotBtn = coins.getByRole("button", { name: "Gold ingot" });
  const barBtn = coins.getByRole("button", { name: "Gold bar" });
  await expect(coinBtn).toBeVisible();
  await expect(ingotBtn).toBeVisible();
  await expect(barBtn).toBeVisible();
  const coinBox = await coinBtn.boundingBox();
  const ingotBox = await ingotBtn.boundingBox();
  const barBox = await barBtn.boundingBox();
  expect(coinBox!.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(ingotBox!.y - coinBox!.y)).toBeLessThan(2);
  expect(Math.abs(barBox!.y - coinBox!.y)).toBeLessThan(2);

  // Keyboard navigation and selection.
  await coinBtn.focus();
  await page.keyboard.press("ArrowRight");
  await expect(ingotBtn).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(coinBtn).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(coinBtn).toHaveAttribute("aria-pressed", "true");
  await expect(coinBtn).toBeDisabled();
  await expect(ingotBtn).toHaveClass(/\banswer\b/);
  await expect(barBtn).toHaveClass(/\bdim\b/);
  await expect(coins.locator("figcaption")).toHaveText("That’s what we got. We asked for a gold ingot.");
  await expect(coins.locator(".sr[role='status']")).toHaveText("That’s what we got. We asked for a gold ingot.");
  expect(problems).toEqual([]);
});

test("bars figure switches between Name only and With shape with updated caption", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.goto(post);

  const bars = page.locator("#bars");
  const nameBtn = bars.getByRole("button", { name: "Name only" });
  const shapeBtn = bars.getByRole("button", { name: "With shape" });
  const coinSheet = bars.locator('img[data-frame="name"]');
  const barSheet = bars.locator('img[data-frame="shape"]');

  await expect(nameBtn).toHaveAttribute("aria-pressed", "true");
  await expect(shapeBtn).toHaveAttribute("aria-pressed", "false");
  await expect(coinSheet).toHaveCSS("opacity", "1");
  await expect(barSheet).toHaveCSS("opacity", "0");
  await expect(bars.locator("figcaption")).toContainText("Try number two. Bottom left.");

  await shapeBtn.focus();
  await page.keyboard.press("Enter");
  await expect(shapeBtn).toHaveAttribute("aria-pressed", "true");
  await expect(nameBtn).toHaveAttribute("aria-pressed", "false");
  await expect(barSheet).toHaveCSS("opacity", "1");
  await expect(coinSheet).toHaveCSS("opacity", "0");
  await expect(bars.locator("figcaption")).toContainText("We only asked for one.");
  await expect(bars.locator(".sr[role='status']")).toContainText("We only asked for one.");

  await nameBtn.click();
  await expect(nameBtn).toHaveAttribute("aria-pressed", "true");
  await expect(coinSheet).toHaveCSS("opacity", "1");
  await expect(bars.locator("figcaption")).toContainText("Try number two. Bottom left.");
  expect(problems).toEqual([]);
});

test("picker figure starts on Set 1 with mask selected, swaps single tiles, and remembers choices", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(post);

  const picker = page.locator("#picker");
  const tiles = picker.locator(".picker-grid.js-only button");
  await expect(tiles).toHaveCount(6);

  // Fits on phone screen in 3x2 grid.
  const boxes = await Promise.all(Array.from({ length: 6 }, (_, i) => tiles.nth(i).boundingBox()));
  expect(Math.abs(boxes[1]!.y - boxes[0]!.y)).toBeLessThan(2);
  expect(Math.abs(boxes[2]!.y - boxes[0]!.y)).toBeLessThan(2);
  expect(boxes[3]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.height * 0.5);
  expect((await picker.boundingBox())!.height).toBeLessThan(700);

  // Starts all Set 1, mask selected.
  const ids = ["mask", "rose", "fan", "pearl", "jewel", "cup"];
  for (const id of ids) {
    await expect(picker.locator(`button[data-symbol="${id}"] img`)).toHaveAttribute(
      "src",
      `/blog/gold/${id}-1.webp`,
    );
  }
  const maskTile = picker.locator('button[data-symbol="mask"]');
  const roseTile = picker.locator('button[data-symbol="rose"]');
  await expect(maskTile).toHaveAttribute("aria-pressed", "true");
  await expect(picker.locator("[data-selected-name]")).toHaveText("Mask");
  await expect(picker.locator("figcaption .js-only")).toHaveText("Gold or silver?");

  const set1 = picker.getByRole("button", { name: "Set 1" });
  const set2 = picker.getByRole("button", { name: "Set 2" });
  const set3 = picker.getByRole("button", { name: "Set 3" });
  await expect(set1).toHaveAttribute("aria-pressed", "true");
  await expect(set1).toHaveAccessibleDescription("Polished gold mask with high tips");
  await expect(set2).toHaveAccessibleDescription("Silver mask with red lips");
  await expect(set3).toHaveAccessibleDescription("Gold mask with ornate brow");

  // Pick Set 2 for mask; other five stay on Set 1, and masquerade mask tiles update.
  const masqMasks = page.locator('#masquerade [data-masq-symbol="mask"]');
  const masqRoses = page.locator('#masquerade [data-masq-symbol="rose"]');
  await expect(masqMasks).toHaveCount(2);
  await expect(masqRoses).toHaveCount(3);
  for (let i = 0; i < 2; i++) await expect(masqMasks.nth(i)).toHaveAttribute("src", "/blog/gold/mask-1.webp");

  await set2.focus();
  await page.keyboard.press("Enter");
  await expect(set2).toHaveAttribute("aria-pressed", "true");
  await expect(maskTile.locator("img")).toHaveAttribute("src", "/blog/gold/mask-2.webp");
  for (let i = 0; i < 2; i++) await expect(masqMasks.nth(i)).toHaveAttribute("src", "/blog/gold/mask-2.webp");
  for (let i = 0; i < 3; i++) await expect(masqRoses.nth(i)).toHaveAttribute("src", "/blog/gold/rose-1.webp");
  for (const id of ["rose", "fan", "pearl", "jewel", "cup"]) {
    await expect(picker.locator(`button[data-symbol="${id}"] img`)).toHaveAttribute(
      "src",
      `/blog/gold/${id}-1.webp`,
    );
  }
  await expect(picker.locator("figcaption")).toHaveText("Silver mask. Same red rose.");
  await expect(picker.locator(".sr[role='status']")).toContainText("Silver mask. Same red rose.");

  // Switch another symbol (rose -> Set 2), mask stays Set 2, and returning to mask remembers Set 2.
  await roseTile.click();
  await expect(roseTile).toHaveAttribute("aria-pressed", "true");
  await expect(picker.locator("[data-selected-name]")).toHaveText("Rose");
  await expect(set1).toHaveAccessibleDescription("Red rose");
  await expect(set2).toHaveAccessibleDescription("Crimson rose with open petals");
  await expect(set3).toHaveAccessibleDescription("Red rose with pointed petals");
  await expect(set1).toHaveAttribute("aria-pressed", "true");
  await set2.click();
  await expect(roseTile.locator("img")).toHaveAttribute("src", "/blog/gold/rose-2.webp");
  for (let i = 0; i < 3; i++) await expect(masqRoses.nth(i)).toHaveAttribute("src", "/blog/gold/rose-2.webp");
  await expect(maskTile.locator("img")).toHaveAttribute("src", "/blog/gold/mask-2.webp");
  for (let i = 0; i < 2; i++) await expect(masqMasks.nth(i)).toHaveAttribute("src", "/blog/gold/mask-2.webp");

  await maskTile.click();
  await expect(set2).toHaveAttribute("aria-pressed", "true");
  await expect(picker.locator("figcaption")).toHaveText("Silver mask.");
  await expect(set2).toHaveAccessibleDescription("Silver mask with red lips");
  await set3.click();
  await expect(picker.locator("figcaption")).toHaveText("A little more gold.");
  expect(problems).toEqual([]);
});

test("reduced motion disables transitions and preserves figure interactions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);

  const bars = page.locator("#bars");
  await expect(bars.locator('img[data-frame="name"]')).toHaveCSS("transition-duration", "0s");
  await bars.getByRole("button", { name: "With shape" }).click();
  await expect(bars.locator('img[data-frame="shape"]')).toHaveCSS("opacity", "1");

  const picker = page.locator("#picker");
  await expect(picker.locator('button[data-symbol="mask"]')).toHaveCSS("transition-duration", "0s");
  await expect(picker.getByRole("button", { name: "Set 1" })).toHaveCSS("transition-duration", "0s");
  await picker.getByRole("button", { name: "Set 2" }).click();
  await expect(picker.locator('button[data-symbol="mask"] img')).toHaveAttribute("src", "/blog/gold/mask-2.webp");
});

test.describe("gold figures without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("hides interactive controls and keeps graceful stills", async ({ page }) => {
    const response = await page.goto(post);
    expect(response?.status()).toBe(200);

    await expect(page.locator("#coins .coin-grid img")).toHaveCount(6);
    await expect(page.locator("#coins .quiz")).toBeHidden();
    await expect(page.locator("#coins figcaption")).toContainText("gold ingot");

    await expect(page.locator("#bars .switch-bar")).toBeHidden();
    await expect(page.locator('#bars img[data-frame="name"]')).toBeVisible();
    await expect(page.locator('#bars img[data-frame="shape"]')).toBeVisible();
    await expect(page.locator("#bars figcaption .no-js")).toHaveText(
      "Try number two, then the same start with the shape added.",
    );

    await expect(page.locator("#picker .tray")).toBeHidden();
    await expect(page.locator("#picker .picker-grid.js-only")).toBeHidden();
    const mixed = page.locator("#picker .picker-grid.no-js img");
    await expect(mixed).toHaveCount(6);
    await expect(mixed.nth(0)).toHaveAttribute("src", "/blog/gold/mask-2.webp");
    await expect(mixed.nth(1)).toHaveAttribute("src", "/blog/gold/rose-1.webp");

    const masqMasks = page.locator('#masquerade [data-masq-symbol="mask"]');
    await expect(masqMasks).toHaveCount(2);
    for (let i = 0; i < 2; i++) await expect(masqMasks.nth(i)).toHaveAttribute("src", "/blog/gold/mask-2.webp");
    await expect(page.locator("#masquerade figcaption .no-js")).toHaveText(
      "Midnight Masquerade, with the silver mask.",
    );
  });
});
