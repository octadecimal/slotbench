import { expect, test, type Locator, type Page } from "@playwright/test";
import { paths, watch } from "./support.ts";

const calmOrWild = "/blog/same-96-percent-very-different-night";
const post = "/blog/one-picture-one-slot-game";
const breed = "/blog/how-to-breed-a-slot-game";
const belong = "/blog/the-star-that-didnt-belong";
const posts = [
  { path: "/blog/we-asked-for-gold", product: "scenaria" },
  { path: belong, product: "scenaria" },
  { path: calmOrWild, product: "emotiona" },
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
        if (await picture.isHidden()) continue;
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
  test(`blog index lists all posts newest first at ${width}px`, async ({ page, baseURL }) => {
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
    await expect(entries.locator("h2")).toHaveText([
      "We asked for a gold bar. We got a mint.",
      "The star that didn’t belong",
      "Same 96%, very different night",
      "One picture in, one slot game out",
      "How to breed a slot game",
    ]);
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

/** Opens the breeding post with its clock stopped, so time passes only when a test moves it. */
async function openBreed(page: Page) {
  await page.clock.install({ time: 0 });
  await page.goto(breed);
  await page.clock.pauseAt(60_000);
}

test.describe("breeding figures", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      let seed = 1943;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    });
    await openBreed(page);
  });

  test("the hills play, pause, and move the light with a pointer or arrow key", async ({ page }) => {
    const hills = page.locator("#hills");
    const canvas = hills.locator("canvas");
    const generation = hills.locator("[data-gen]");
    await canvas.scrollIntoViewIfNeeded();
    const pause = hills.getByRole("button", { name: "Pause the hills" });
    await expect(pause).toBeVisible();
    await page.clock.runFor(1200);
    await expect(generation).not.toHaveText("Generation 0");
    await page.locator("h1").scrollIntoViewIfNeeded();
    await expect(hills.getByRole("button", { name: "Play the hills" })).toBeAttached();
    const offscreenAt = await generation.textContent();
    await page.clock.runFor(1200);
    await expect(generation).toHaveText(offscreenAt ?? "");
    await canvas.scrollIntoViewIfNeeded();
    await pause.press("Enter");
    const pausedAt = await generation.textContent();
    await page.clock.runFor(1200);
    await expect(generation).toHaveText(pausedAt ?? "");

    await page.emulateMedia({ reducedMotion: "reduce" });
    // Read the position of the pale teal lamp in the actual canvas drawing.
    const lamp = () => canvas.evaluate((element: HTMLCanvasElement) => {
      const pixels = element.getContext("2d")?.getImageData(0, 0, element.width, element.height).data;
      if (!pixels) throw new Error("Missing hills drawing");
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 185 && pixels[i + 1] === 255 && pixels[i + 2] === 240) {
          return ((i / 4) % element.width) / element.width;
        }
      }
      throw new Error("Missing lamp");
    });
    await canvas.click({ position: { x: 140, y: 100 } });
    expect(await lamp()).toBeLessThan(0.3);
    const previous = await lamp();
    await canvas.press("Shift+ArrowRight");
    expect(await lamp()).toBe(previous);
    await canvas.press("ArrowRight");
    await expect(canvas).toHaveCSS("outline-offset", "-4px");
    expect(await lamp()).toBeCloseTo(previous + 0.12, 2);
  });

  test("a picked machine stays through the next generation and keeps focus", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const pets = page.locator("#pets");
    const choice = pets.getByRole("button", { name: /^Machine 3:/ });
    const cabinet = await choice.locator(".pet > rect").first().getAttribute("fill");
    await choice.press("Enter");
    const favorite = pets.getByRole("button", { name: "Your favorite, kept" });
    await expect(favorite).toBeFocused();
    await expect(favorite.locator(".pet > rect").first()).toHaveAttribute("fill", cabinet ?? "");
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 1");
    await expect(pets.locator(".litter button")).toHaveCount(6);
    await pets.getByRole("button", { name: "Start over" }).press("Enter");
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 0");

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await pets.locator(".view").scrollIntoViewIfNeeded();
    const pause = pets.getByRole("button", { name: "Pause the pets" });
    await expect(pause).toBeVisible();
    await pause.focus();
    await page.clock.runFor(2800);
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 1");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(pets.getByRole("button", { name: "Play the pets" })).toBeVisible();
    await page.clock.runFor(3000);
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 1");
  });

  test("the race runs to a result and another $100 starts a new run", async ({ page }) => {
    const race = page.locator("#race");
    await race.locator(".view").scrollIntoViewIfNeeded();
    await race.getByRole("button", { name: "Pause the race" }).press("Enter");
    await page.clock.runFor(1000);
    await expect(race.locator("[data-cash]")).toHaveText(["$100", "$100"]);
    await race.getByRole("button", { name: "Play the race" }).press("Enter");
    await point(page, race.locator(".view"), 0.5, 0.3);
    await page.clock.runFor(4200);
    await expect(race.locator(".before [data-note]")).toHaveText(/gone after \d+ spins/);
    await expect(race.locator(".after [data-note]")).toHaveText(/(?:gone|left) after \d+ spins/);
    await race.getByRole("button", { name: "Another $100" }).press("Enter");
    await expect(race.locator("[data-cash]")).toHaveText(["$100", "$100"]);
    await expect(race.locator("[data-note]")).toHaveText(["", ""]);
  });

  test("the real-time timer counts off screen and excludes time paused", async ({ page }) => {
    const wait = page.locator("#wait");
    const pause = wait.getByRole("button", { name: "Pause the timer" });
    await wait.locator(".view").scrollIntoViewIfNeeded();
    await expect(pause).toBeVisible();
    await page.clock.fastForward(5200);
    await expect(wait.locator(".row span")).toHaveText(["0:05", "0:05"]);
    await pause.press("Enter");
    await page.clock.fastForward(20_000);
    await expect(wait.locator(".row span")).toHaveText(["0:05", "0:05"]);
    await wait.getByRole("button", { name: "Play the timer" }).press("Enter");
    await page.locator("h1").scrollIntoViewIfNeeded();
    await page.clock.fastForward(6100);
    await expect(wait.locator(".row span")).toHaveText(["0:11", "Done"]);
    await page.clock.fastForward(190_000);
    await expect(wait.locator(".row span")).toHaveText(["Done", "Done"]);
    await expect(pause).toBeHidden();
    await expect(wait.locator("figcaption")).toBeFocused();
    await expect(page.getByRole("link", { name: /Watch on YouTube/ })).toHaveAttribute("href", "https://www.youtube.com/watch?v=KQTBsJkGVkc");
  });
});

test.describe("breeding figures without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("interactive figures are hidden and the two times remain to scale", async ({ page }) => {
    await page.goto(breed);
    for (const selector of ["#hills", "#pets", "#race"]) {
      await expect(page.locator(selector)).toBeAttached();
      await expect(page.locator(selector)).toBeHidden();
    }
    await expect(page.getByText("Or yours. Here, you be the taste:")).toBeHidden();
    await expect(page.getByText("Don’t take our word for it.", { exact: false })).toBeHidden();
    await expect(page.locator("#wait .row span")).toHaveText(["3:20", "0:11"]);
    const then = await page.locator("#wait .then u").boundingBox();
    const now = await page.locator("#wait .now u").boundingBox();
    expect((now?.width ?? 0) / (then?.width ?? 1)).toBeCloseTo(11 / 200, 3);
  });
});

test("the breeding figures reserve their height before their script loads", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 884 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const load = Promise.withResolvers<void>();
  await page.route("**/breed.js", async (route) => {
    await load.promise;
    await route.continue();
  });
  try {
    await page.goto(breed, { waitUntil: "commit" });
    const figures = page.locator(".toy");
    await expect(figures).toHaveCount(4);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const heights = () => figures.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    const before = await heights();
    load.resolve();
    await expect(page.locator("#pets .litter button")).toHaveCount(6);
    expect(await heights()).toEqual(before);
  } finally {
    load.resolve();
  }
});

test.describe("breeding playback regressions", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      let seed = 1943;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    });
  });

  test("draws still hills when opened in a hidden tab", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
    await openBreed(page);
    const canvas = page.locator("#hills canvas");
    await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => node.getContext("2d")?.getImageData(1, 1, 1, 1).data[3])).toBe(255);
  });

  test("older canvas implementations draw the hills without rounded rectangles", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => Reflect.deleteProperty(CanvasRenderingContext2D.prototype, "roundRect"));
    await openBreed(page);
    await expect(page.locator("#race .pause")).toBeVisible();
  });

  test("hover cannot restart paused hills", async ({ page }) => {
    await openBreed(page);
    const hills = page.locator("#hills");
    const canvas = hills.locator("canvas");
    await canvas.scrollIntoViewIfNeeded();
    await hills.getByRole("button", { name: "Pause the hills" }).press("Enter");
    const initial = await hills.locator("[data-gen]").textContent();
    await point(page, canvas, 0.3, 0.5);
    await page.clock.runFor(1200);
    await expect(hills.locator("[data-gen]")).toHaveText(initial ?? "");
  });

  test("a canceled touch scroll leaves the hills alone, and a tap moves them", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openBreed(page);
    const hills = page.locator("#hills");
    await hills.locator("canvas").evaluate((canvas) => {
      const rect = canvas.getBoundingClientRect();
      const touch = { pointerType: "touch", pointerId: 1, clientX: rect.left + 120 };
      canvas.dispatchEvent(new PointerEvent("pointerdown", { ...touch, clientY: 100 }));
      canvas.dispatchEvent(new PointerEvent("pointermove", { ...touch, clientY: 160 }));
      canvas.dispatchEvent(new PointerEvent("pointercancel", touch));
    });
    await expect(hills.locator("[data-gen]")).toHaveText("Generation 0");
    const canvas = hills.locator("canvas");
    await canvas.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 2, clientY: 100 });
    await canvas.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 2, clientY: 100 });
    await expect(hills.locator("[data-gen]")).not.toHaveText("Generation 0");
  });

  test("mouse reset restarts pet breeding without moving the mouse into the litter", async ({ page }) => {
    await openBreed(page);
    const pets = page.locator("#pets");
    await pets.locator(".view").scrollIntoViewIfNeeded();
    await pets.getByRole("button", { name: /^Machine 3:/ }).click();
    await expect(pets.getByRole("button", { name: "Your favorite, kept" })).toBeVisible();
    await pets.getByRole("button", { name: "Start over" }).click();
    await page.mouse.move(1, 1);
    await page.clock.runFor(2400);
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 1");
  });

  test("pausing during a pet pick completes the generation and leaves it usable", async ({ page }) => {
    await openBreed(page);
    const pets = page.locator("#pets");
    await pets.locator(".view").scrollIntoViewIfNeeded();
    await expect(pets.getByRole("button", { name: "Pause the pets" })).toBeVisible();
    await pets.evaluate((figure) => {
      figure.querySelector<HTMLButtonElement>(".litter button")?.click();
      figure.querySelector<HTMLButtonElement>(".pause")?.click();
    });
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 1");
    await pets.getByRole("button", { name: "Your favorite, kept" }).press("Enter");
    await expect(pets.locator("[data-gen]")).toHaveText("Generation 2");
  });

  test("pressing Play before first seeing the timer starts it", async ({ page }) => {
    await openBreed(page);
    const wait = page.locator("#wait");
    await wait.getByRole("button", { name: "Play the timer" }).evaluate((button: HTMLButtonElement) => button.click());
    await wait.locator(".view").scrollIntoViewIfNeeded();
    await expect(wait.getByRole("button", { name: "Pause the timer" })).toBeVisible();
  });

  test("reduced motion restores the picture before the timer has been seen", async ({ page }) => {
    await openBreed(page);
    const wait = page.locator("#wait");
    await expect(wait.locator(".row span")).toHaveText(["0:00", "0:00"]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(wait.locator(".row span")).toHaveText(["3:20", "0:11"]);
    await wait.getByRole("button", { name: "Play the timer" }).evaluate((button: HTMLButtonElement) => button.click());
    await expect(wait.getByRole("button", { name: "Pause the timer" })).toBeVisible();

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const before = await wait.locator(".row span").allTextContents();
    await page.clock.fastForward(12_000);
    await expect(wait.locator(".row span")).toHaveText(before);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect(wait.locator(".now span")).toHaveText("Done");
  });

  test("reduced motion allows an animated race after explicitly pressing Play", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openBreed(page);
    const race = page.locator("#race");
    await race.locator(".view").scrollIntoViewIfNeeded();
    await race.getByRole("button", { name: "Play the race" }).press("Enter");
    await race.getByRole("button", { name: "Another $100" }).press("Enter");
    await expect(race.locator("[data-cash]")).toHaveText(["$100", "$100"]);
    await page.clock.runFor(1500);
    await expect(race.locator(".before [data-cash]")).not.toHaveText("$100");
  });

  test("another $100 while paused runs exactly one race", async ({ page }) => {
    await openBreed(page);
    const race = page.locator("#race");
    await race.locator(".view").scrollIntoViewIfNeeded();
    await race.getByRole("button", { name: "Pause the race" }).press("Enter");
    await race.getByRole("button", { name: "Another $100" }).press("Enter");
    await point(page, race.locator(".view"), 0.5, 0.3);
    await page.clock.runFor(4200);
    const results = race.locator("[data-note]");
    await expect(results).toHaveText([/gone after/, /(?:gone|left) after/]);
    const completed = await results.allTextContents();
    await page.clock.runFor(3200);
    await expect(race.getByRole("button", { name: "Play the race" })).toBeVisible();
    await expect(results).toHaveText(completed);
  });
});
