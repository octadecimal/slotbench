import { expect, test, type Locator, type Page } from "@playwright/test";
import { paths, watch } from "./support.ts";

const post = "/blog/one-picture-one-slot-game";
const breed = "/blog/how-to-breed-a-slot-game";
const posts = [
  { path: post, product: "scenaria" },
  { path: breed, product: "emotiona" },
];
const widths = [390, 768, 1440];

for (const { path, product } of posts) {
  for (const width of widths) {
    test(`${path} loads and fits at ${width}px`, async ({ page, baseURL }) => {
      if (!baseURL) throw new Error("Missing local site URL");
      const problems = watch(page, baseURL);
      await page.route((url) => url.origin !== baseURL, (route) => route.abort());
      await page.setViewportSize({ width, height: 884 });

      const response = await page.goto(path);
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

      await page.locator(`article .card[href="/${product}"]`).click();
      await expect(page).toHaveURL(new RegExp(`/${product}$`));
    });
  }
}

test("the home and blog pages link to the blog in the footer, and product pages do not", async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
  const withBlog = ["/", "/blog", ...posts.map(({ path }) => path)];
  for (const path of [...new Set([...paths, ...withBlog])]) {
    const linked = withBlog.includes(path);
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator('footer a[href="/blog"]')).toHaveCount(linked ? 1 : 0);
  }
});

for (const width of widths) {
  test(`blog index lists both posts newest first at ${width}px`, async ({ page, baseURL }) => {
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
    const entries = page.locator("a.entry");
    await expect(entries.locator("h2")).toHaveText(["One picture in, one slot game out", "How to breed a slot game"]);
    for (const entry of await entries.all()) {
      await expect(entry.locator("img")).not.toHaveJSProperty("naturalWidth", 0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(problems).toEqual([]);

    for (const { path } of posts) {
      await page.locator(`a.entry[href="${path}"]`).click();
      await expect(page).toHaveURL(new RegExp(path + "$"));
      await page.locator(".post .kicker").getByRole("link", { name: "Blog" }).click();
      await expect(page).toHaveURL(/\/blog$/);
    }
  });
}

test("the breeding post links directly to Emotiona's invite form", async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
  const response = await page.goto(breed);
  expect(response?.status()).toBe(200);
  await page.getByRole("link", { name: "Request an invite", exact: true }).click();
  await expect(page).toHaveURL(/\/emotiona#access$/);
  await expect(page.locator("#access").getByRole("heading")).toHaveText("Ask for an invite to Emotiona");
});

test.describe("timelapse playback", () => {
  const clip = "**/blog/breed/timelapse.mp4";

  test.beforeEach(({ browserName }) => {
    test.skip(browserName === "webkit" && process.platform === "win32", "Windows WebKit cannot play MP4 blob URLs.");
  });

  test("the timelapse loads once near the viewport and tracks playback", async ({ page }) => {
    let requests = 0;
    await page.route(clip, (route) => {
      requests += 1;
      return route.continue();
    });
    expect((await page.goto(breed))?.status()).toBe(200);
    const video = page.locator(".lapse video");
    const button = page.locator(".lapse button");
    await expect(video).toHaveJSProperty("controls", false);
    await expect(video).toHaveJSProperty("paused", true);
    expect(requests).toBe(0);
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0);
    await expect(button).toHaveAccessibleName("Pause the timelapse");
    await expect(button).toHaveClass(/\bon\b/);

    await button.click();
    await expect(video).toHaveJSProperty("paused", true);
    await expect(button).toHaveAccessibleName("Play the timelapse");
    await button.click();
    await expect(button).toHaveAccessibleName("Pause the timelapse");
    await page.locator("h1").scrollIntoViewIfNeeded();
    await expect(video).toHaveJSProperty("paused", true);
    await expect(button).toHaveAccessibleName("Play the timelapse");
    await expect(button).not.toHaveClass(/\bon\b/);

    await video.scrollIntoViewIfNeeded();
    await expect(button).toHaveAccessibleName("Pause the timelapse");
    await video.evaluate((element: HTMLVideoElement) => element.pause());
    await expect(button).toHaveAccessibleName("Play the timelapse");
    await expect(button).not.toHaveClass(/\bon\b/);
    expect(requests).toBe(1);
  });

  test("reduced motion changes playback and keeps the reader's pause", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect((await page.goto(breed))?.status()).toBe(200);
    const video = page.locator(".lapse video");
    const button = page.locator(".lapse button");
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveAttribute("poster", "/blog/breed/timelapse-end.webp");
    await expect(video).toHaveJSProperty("paused", true);
    await expect(video).toHaveJSProperty("currentTime", 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(video).toHaveAttribute("poster", "/blog/breed/timelapse-start.webp");
    await expect(button).toHaveAccessibleName("Pause the timelapse");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(button).toHaveAccessibleName("Play the timelapse");
    await expect(video).toHaveJSProperty("paused", true);
    await button.click();
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0);
    await button.click();
    await expect(button).toHaveAccessibleName("Play the timelapse");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
    await expect(video).toHaveJSProperty("paused", true);
  });

  test("a failed timelapse fetch restores native controls", async ({ page }) => {
    await page.route(clip, (route) => route.fulfill({ status: 503 }));
    expect((await page.goto(breed))?.status()).toBe(200);
    const video = page.locator(".lapse video");
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveJSProperty("controls", true);
    await expect(page.locator(".lapse button")).toBeHidden();
  });

  test("a refused timelapse play leaves the play label and icon", async ({ page }) => {
    await page.addInitScript(() => {
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLMediaElement) this.dataset.refused = "true";
        return Promise.reject(new DOMException("Playback refused", "NotAllowedError"));
      };
    });
    expect((await page.goto(breed))?.status()).toBe(200);
    const video = page.locator(".lapse video");
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveAttribute("data-refused", "true");
    const button = page.locator(".lapse button");
    await expect(button).toHaveAccessibleName("Play the timelapse");
    await expect(button).not.toHaveClass(/\bon\b/);
  });

  test("restoring the page retries an interrupted timelapse fetch", async ({ page }) => {
    const first = Promise.withResolvers<void>();
    let requests = 0;
    await page.route(clip, async (route) => {
      requests += 1;
      if (requests === 1) await first.promise;
      else await route.continue();
    });
    try {
      expect((await page.goto(breed))?.status()).toBe(200);
      await page.locator(".lapse video").scrollIntoViewIfNeeded();
      await expect.poll(() => requests).toBe(1);
      const interrupted = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/timelapse.mp4"));
      await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
      await interrupted;
      await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await expect(page.locator(".lapse button")).toHaveAccessibleName("Pause the timelapse");
      expect(requests).toBe(2);
    } finally {
      first.resolve();
    }
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the timelapse keeps its native controls", async ({ page }) => {
    const response = await page.goto(breed);
    expect(response?.status()).toBe(200);
    await expect(page.locator(".lapse video")).toHaveJSProperty("controls", true);
    await expect(page.locator(".lapse button")).toBeHidden();
  });
});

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
