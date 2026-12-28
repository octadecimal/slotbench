import { expect, test, type Locator } from "@playwright/test";
import { watch } from "./support.ts";

const post = "/blog/we-turned-off-the-sun";

test.beforeEach(async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
});

/** What a scene looks like now, small enough to compare. */
function look(scene: Locator) {
  return scene.evaluate((stage) => new Promise<number[]>((done) => {
    // The drawing is only readable in the frame that made it.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const source = stage.querySelector("canvas");
      const small = document.createElement("canvas");
      small.width = 32;
      small.height = 16;
      const context = small.getContext("2d");
      if (!source || !context) return done([]);
      context.drawImage(source, 0, 0, 32, 16);
      done([...context.getImageData(0, 0, 32, 16).data]);
    }));
  }));
}

function brightness(pixels: number[], left: number, right: number) {
  let total = 0;
  for (let y = 0; y < 16; y++) for (let x = left; x < right; x++) total += pixels[(y * 32 + x) * 4] ?? 0;
  return total / (right - left) / 16;
}

test("the draft is not listed, linked or indexed", async ({ page }) => {
  await page.goto(post);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  await page.goto("/blog");
  await expect(page.locator(`a[href="${post}"]`)).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test(`every scene lights up and fits at ${width}px`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const problems = watch(page, baseURL);
    await page.setViewportSize({ width, height: 884 });
    await page.goto(post);
    for (const picture of await page.locator("article img").all()) {
      await picture.scrollIntoViewIfNeeded();
      await expect(picture).not.toHaveJSProperty("naturalWidth", 0);
    }
    await expect(page.locator("[data-light].ready")).toHaveCount(5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(problems).toEqual([]);
  });
}

test("the lamp follows the mouse", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);
  const scene = page.locator('[data-light="feet"]');
  await scene.scrollIntoViewIfNeeded();
  await expect(scene).toHaveClass(/ready/);
  const box = await scene.boundingBox();
  if (!box) throw new Error("The scene has no size");
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.85);
  const left = await look(scene);
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.8);
  const right = await look(scene);
  expect(brightness(left, 0, 4)).toBeGreaterThan(brightness(right, 0, 4) * 1.2);
  expect(brightness(right, 24, 32)).toBeGreaterThan(brightness(left, 24, 32) * 1.2);
});

test("with reduced motion a scene waits at night, and the sun button brings the day back", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);
  const scene = page.locator('[data-light="arctic"]');
  await expect(scene).toHaveClass(/ready/);
  await expect(scene.getByRole("button", { name: "Play the arctic scene" })).toBeVisible();
  const sun = scene.getByRole("button", { name: "Turn the sun on in the arctic scene" });
  await sun.click();
  const day = await look(scene);
  await scene.getByRole("button", { name: "Turn the sun off in the arctic scene" }).click();
  const night = await look(scene);
  expect(brightness(day, 0, 32)).toBeGreaterThan(brightness(night, 0, 32) * 1.5);
});

test("the graveyard symbols switch between paint and shape", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);
  const scene = page.locator('[data-light="symbols"]');
  await scene.scrollIntoViewIfNeeded();
  await expect(scene).toHaveAttribute("data-look", "relief");
  await scene.click({ position: { x: 100, y: 60 } });
  await expect(scene).toHaveAttribute("data-look", "paint");
  const paint = await look(scene);
  await scene.click({ position: { x: 100, y: 60 } });
  await expect(scene).toHaveAttribute("data-look", "relief");
  const relief = await look(scene);
  expect(Math.max(...paint.map((value, i) => Math.abs(value - (relief[i] ?? 0))))).toBeGreaterThan(20);
});

test("the shadows switch off and on, by mouse and by keyboard", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);
  const scene = page.locator('[data-light="feet"]');
  await scene.scrollIntoViewIfNeeded();
  await expect(scene).toHaveAttribute("data-look", "shadows");
  await scene.click({ position: { x: 40, y: 200 } });
  await expect(scene).toHaveAttribute("data-look", "paint");
  const without = await look(scene);
  await scene.getByRole("button", { name: "Switch the shadows of the penguin on or off" }).press("Enter");
  await expect(scene).toHaveAttribute("data-look", "shadows");
  const shaded = await look(scene);
  expect(Math.max(...without.map((value, i) => value - (shaded[i] ?? 0)))).toBeGreaterThan(20);
});

test("letting go after carrying the lamp does not switch the symbols", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);
  const scene = page.locator('[data-light="symbols"]');
  await scene.scrollIntoViewIfNeeded();
  await expect(scene).toHaveAttribute("data-look", "relief");
  await scene.hover({ position: { x: 100, y: 60 } });
  await page.mouse.down();
  await scene.hover({ position: { x: 300, y: 120 } });
  await page.mouse.up();
  await look(scene);
  await expect(scene).toHaveAttribute("data-look", "relief");
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("the pumpkin walks on after a tap", async ({ page }) => {
    await page.goto(post);
    const scene = page.locator('[data-light="symbols"]');
    await scene.scrollIntoViewIfNeeded();
    await expect(scene).toHaveClass(/ready/);
    await scene.tap({ position: { x: 100, y: 60 } });
    await page.waitForTimeout(2500);
    const waiting = brightness(await look(scene), 0, 8);
    // It waits four seconds for another tap, then goes on along its way.
    await expect.poll(async () => brightness(await look(scene), 0, 8), { timeout: 20_000 }).toBeLessThan(waiting * 0.85);
  });
});

test("without WebGL the stills stay", async ({ page }) => {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto(post);
  const scene = page.locator('[data-light="arctic"]');
  await expect(scene.locator("img")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(scene).not.toHaveClass(/ready/);
  await expect(scene.getByRole("button")).toHaveCount(0);
});
