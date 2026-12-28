import { expect, test, type Locator, type Page } from "@playwright/test";
import { paths, watch } from "./support.ts";

const post = "/blog/one-picture-one-slot-game";

for (const width of [390, 768, 1440]) {
  test(`blog post loads and fits at ${width}px`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const problems = watch(page, baseURL);
    await page.route((url) => url.origin !== baseURL, (route) => route.abort());
    await page.setViewportSize({ width, height: 884 });

    const response = await page.goto(post);
    expect(response?.status()).toBe(200);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    await expect(page.locator('#access, link[rel="expect"]')).toHaveCount(0);
    await expect(page.locator('a[href="/#access"]')).toHaveCount(2);

    const pictures = page.locator("img");
    expect(await page.locator("article img").count()).toBeGreaterThan(0);
    for (const picture of await pictures.all()) {
      await picture.scrollIntoViewIfNeeded();
      await expect(picture).not.toHaveJSProperty("naturalWidth", 0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(problems).toEqual([]);

    await page.locator('article .card[href="/scenaria"]').click();
    await expect(page).toHaveURL(/\/scenaria$/);
  });
}

test("the home and blog pages link to the blog in the footer, and product pages do not", async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
  for (const path of [...paths, "/blog", post]) {
    const linked = ["/", "/blog", post].includes(path);
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator('footer a[href="/blog"]')).toHaveCount(linked ? 1 : 0);
  }
});

for (const width of [390, 768, 1440]) {
  test(`blog index loads and leads to the post at ${width}px`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const problems = watch(page, baseURL);
    await page.route((url) => url.origin !== baseURL, (route) => route.abort());
    await page.setViewportSize({ width, height: 884 });

    await page.goto("/");
    const navigation = page.locator(width === 390 ? "footer" : "header");
    await navigation.getByRole("link", { name: "Blog", exact: true }).click({ timeout: 3000 });
    await expect(page).toHaveURL(/\/blog$/);
    await expect(page).toHaveTitle("Blog | Slotbench");
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    await expect(page.locator('header a[href="/blog"]')).toHaveAttribute("aria-current", "page");
    await expect(page.locator('link[rel="expect"]')).toHaveAttribute("href", "#access");
    await expect(page.locator("#access")).toBeAttached();
    const entry = page.getByRole("link", { name: /One picture in, one slot game out/ });
    await expect(entry.locator("img")).not.toHaveJSProperty("naturalWidth", 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(problems).toEqual([]);

    await entry.click();
    await expect(page).toHaveURL(new RegExp(post + "$"));
    await expect(page.locator(".post .kicker").getByRole("link", { name: "Blog" })).toHaveAttribute("href", "/blog");
  });
}

/** Where a piece is, as a share of the picture it belongs to. */
async function place(stage: Locator, piece: string) {
  const box = await stage.boundingBox();
  const part = await stage.locator(`[style*="${piece}.webp"]`).first().boundingBox();
  if (!box || !part) throw new Error(`Missing ${piece}`);
  return { left: (part.x - box.x) / box.width, right: (part.x + part.width - box.x) / box.width, bottom: (part.y + part.height - box.y) / box.height };
}

async function display(page: Page, name: "west" | "fair") {
  await page.goto(post);
  const stage = page.locator(`[data-play="${name}"]`);
  await stage.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(stage).toHaveClass(/ready/);
  return stage;
}

async function point(page: Page, stage: Locator, x: number, y: number) {
  const box = await stage.boundingBox();
  if (!box) throw new Error("Missing picture");
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 3 });
}

test("the wild west game comes apart by itself, and pauses", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  const stage = await display(page, "west");
  await expect.poll(async () => (await place(stage, "west-2-1152")).left, { timeout: 8000 }).toBeGreaterThan(0.1);
  await stage.getByRole("button", { name: "Pause" }).click();
  await expect(stage.getByRole("button", { name: "Play" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("moving across the wild west game leaves only the street, then brings it back", async ({ page }) => {
  const stage = await display(page, "west");
  await point(page, stage, 0.98, 0.5);
  await expect.poll(async () => (await place(stage, "west-board")).bottom).toBeLessThan(0);
  await expect.poll(async () => (await place(stage, "west-cowboy")).right).toBeLessThan(0);
  await expect.poll(async () => (await place(stage, "west-crates")).left).toBeGreaterThan(1);
  await expect.poll(async () => (await place(stage, "west-2-1152")).left).toBeCloseTo(0, 2);
  await point(page, stage, 0.01, 0.5);
  await expect.poll(async () => (await place(stage, "west-board")).left).toBeCloseTo(224 / 1152, 2);
  await expect.poll(async () => (await place(stage, "west-cowboy")).left).toBeCloseTo(88 / 1152, 2);
});

test("pointing at the fairground moves one piece at a time", async ({ page }) => {
  const stage = await display(page, "fair");
  await point(page, stage, 0.5, 0.15);
  await expect.poll(async () => (await place(stage, "fair-tent")).bottom).toBeLessThan(0);
  expect((await place(stage, "fair-ringmaster")).left).toBeGreaterThanOrEqual(0);
  await point(page, stage, 0.1, 0.7);
  await expect.poll(async () => (await place(stage, "fair-ringmaster")).right).toBeLessThan(0);
  await expect.poll(async () => (await place(stage, "fair-tent")).left).toBeCloseTo(224 / 1152, 2);
  await expect.poll(async () => (await place(stage, "fair-tent")).bottom).toBeCloseTo(570 / 672, 2);
  await point(page, stage, 0.9, 0.7);
  await expect.poll(async () => (await place(stage, "fair-cart")).left).toBeGreaterThan(1);
});

test("with reduced motion the displays wait for the visitor", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const stage = await display(page, "fair");
  await expect(stage.getByRole("button", { name: "Play" })).toBeVisible();
  const reel = stage.locator(".reelstrip > div").first();
  await expect(reel).toHaveAttribute("style", /translateY/);
  const before = await reel.getAttribute("style");
  await page.waitForTimeout(1500);
  expect(await reel.getAttribute("style")).toBe(before);
  await stage.getByRole("button", { name: "Lift the tent" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await place(stage, "fair-tent")).bottom).toBeLessThan(0);
});

test("a missing piece leaves the still picture in place", async ({ page }) => {
  await page.route("**/play/west-board.webp", (route) => route.abort());
  await page.goto(post);
  const stage = page.locator('[data-play="west"]');
  const failed = page.waitForEvent("requestfailed");
  await stage.scrollIntoViewIfNeeded();
  await failed;
  await expect(stage.locator("img")).toBeVisible();
  await expect(stage).not.toHaveClass(/ready/);
});

test("a tapped fairground piece comes back, and the fair plays on", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const stage = await display(page, "fair");
  const box = await stage.boundingBox();
  if (!box) throw new Error("Missing picture");
  await page.touchscreen.tap(box.x + box.width * 0.1, box.y + box.height * 0.7);
  await expect.poll(async () => (await place(stage, "fair-ringmaster")).right).toBeLessThan(0);
  await expect.poll(async () => (await place(stage, "fair-ringmaster")).left, { timeout: 8000 }).toBeCloseTo(9 / 1152, 2);
  await expect.poll(async () => (await place(stage, "fair-tent")).bottom, { timeout: 12_000 }).toBeLessThan(0);
  await context.close();
});

test("a paused fairground stays as it is, and starts again on request", async ({ page }) => {
  const stage = await display(page, "fair");
  await expect.poll(async () => (await place(stage, "fair-tent")).bottom, { timeout: 9000 }).toBeLessThan(0);
  await stage.getByRole("button", { name: "Pause the fairground" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1500);
  expect((await place(stage, "fair-tent")).bottom).toBeLessThan(0);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await place(stage, "fair-tent")).bottom, { timeout: 14_000 }).toBeCloseTo(570 / 672, 2);
});
