import { expect, test } from "@playwright/test";
import { watch } from "./support.ts";

const post = "/blog/same-96-percent-very-different-night";

for (const width of [390, 1280]) {
  test(`loads without console problems or horizontal overflow at ${width}px`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const problems = watch(page, baseURL);
    await page.route((url) => url.origin !== baseURL, (route) => route.abort());
    await page.setViewportSize({ width, height: 884 });

    const response = await page.goto(post);
    expect(response?.status()).toBe(200);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(problems).toEqual([]);
  });
}

test("the night figure plays, pauses, restarts, and supports touch tap and keyboard follow", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.addInitScript(() => {
    let seed = 1943;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  });
  await page.clock.install({ time: 0 });
  await page.goto(post);
  await page.clock.pauseAt(60_000);

  const nights = page.locator("#nights");
  await nights.locator(".view").scrollIntoViewIfNeeded();
  const pause = nights.getByRole("button", { name: "Pause the night" });
  await expect(pause).toBeVisible();
  await expect(nights.locator("[data-playing]")).toHaveText(["50", "50"]);

  await page.clock.runFor(12_000);
  const wildPlaying = Number(await nights.locator(".wild [data-playing]").textContent());
  expect(wildPlaying).toBeLessThan(50);

  await pause.click();
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  const pausedPlaying = await nights.locator("[data-playing]").allTextContents();
  const pausedBest = await nights.locator("[data-best]").allTextContents();
  await page.clock.runFor(3000);
  await expect(nights.locator("[data-playing]")).toHaveText(pausedPlaying);
  await expect(nights.locator("[data-best]")).toHaveText(pausedBest);

  // Keyboard navigation on the wild canvas announces followed players in status.
  const wildCanvas = nights.locator(".wild canvas");
  const status = nights.locator('.sr[role="status"]');
  await wildCanvas.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(wildCanvas).toBeFocused();
  await expect(wildCanvas).toHaveCSS("outline-offset", "-4px");
  await page.keyboard.press("ArrowRight");
  await expect(status).toHaveText(/^Player 1: (\$\d[\d,]*|out after \d+ spins)$/);
  await page.keyboard.press("ArrowRight");
  await expect(status).toHaveText(/^Player 2: (\$\d[\d,]*|out after \d+ spins)$/);
  await page.keyboard.press("End");
  await expect(status).toHaveText(/^Player 50: (\$\d[\d,]*|out after \d+ spins)$/);
  await page.keyboard.press("Home");
  await expect(status).toHaveText(/^Player 1: (\$\d[\d,]*|out after \d+ spins)$/);
  await page.keyboard.press("Escape");
  await expect(status).toHaveText("");

  // "Another night" restarts at 50 playing and resumes playback.
  await nights.getByRole("button", { name: "Another night" }).click();
  await expect(nights.locator("[data-playing]")).toHaveText(["50", "50"]);
  await expect(nights.getByRole("button", { name: "Pause the night" })).toBeVisible();

  // Pause at the start of the calm night and tap a known player position; canvas pixels change, status stays empty.
  await pause.click();
  const calmCanvas = nights.locator(".calm canvas");
  const box = await calmCanvas.boundingBox();
  if (!box) throw new Error("Missing calm canvas");
  const beforeTap = await calmCanvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await calmCanvas.dispatchEvent("pointerdown", {
    pointerType: "touch",
    pointerId: 1,
    clientX: box.x + box.width * 0.5,
    clientY: box.y + box.height * 0.55,
  });
  await calmCanvas.dispatchEvent("pointerup", {
    pointerType: "touch",
    pointerId: 1,
    clientX: box.x + box.width * 0.5,
    clientY: box.y + box.height * 0.55,
  });
  const afterTap = await calmCanvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  expect(afterTap).not.toBe(beforeTap);
  await expect(status).toHaveText("");
  expect(problems).toEqual([]);
});

test("the guessing game handles right, wrong, deal again, keyboard path, and stable height", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.addInitScript(() => {
    let seed = 1943;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  });

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 884 });
    await page.clock.install({ time: 0 });
    await page.goto(post);
    await page.clock.pauseAt(60_000);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const guess = page.locator("#guess");
    await guess.locator(".view").scrollIntoViewIfNeeded();
    await page.clock.runFor(2400);

    const beforeHeight = (await guess.boundingBox())?.height ?? 0;
    const buttons = guess.locator(".view button");
    const again = guess.getByRole("button", { name: "Deal again" });
    const live = guess.locator(".sr[role='status']");

    // The seed makes Game A the wild one on the first deal, so Game B is a wrong guess.
    await buttons.nth(1).focus();
    await page.keyboard.press("Enter");
    await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);
    await expect(buttons.nth(0)).toHaveClass(/\bwild\b/);
    await expect(buttons.nth(1)).toHaveClass(/\bcalm\b/);
    await expect(buttons.nth(0)).toBeDisabled();
    await expect(buttons.nth(1)).toBeDisabled();
    await expect(again).toBeVisible();
    await expect(again).toBeFocused();
    await expect(guess.locator("[data-says]")).toHaveText("That’s the calm one. It’s sneakier than it looks.");
    await expect(live).toHaveText("That’s the calm one. It’s sneakier than it looks.");
    expect((await guess.boundingBox())?.height ?? 0).toBe(beforeHeight);

    // The next deal draws this first, which makes Game A the wild one again.
    await page.evaluate(() => {
      const random = Math.random;
      Math.random = () => {
        Math.random = random;
        return 0;
      };
    });

    // Keyboard "Deal again" returns focus to Game A.
    await page.keyboard.press("Enter");
    await expect(guess.locator(".view")).not.toHaveClass(/\bdone\b/);
    await expect(again).toBeHidden();
    await expect(buttons.nth(0)).toBeFocused();
    expect((await guess.boundingBox())?.height ?? 0).toBe(beforeHeight);

    // Game A is the wild one, so this guess is right.
    await page.clock.runFor(4500);
    await buttons.nth(0).click();
    await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);
    await expect(buttons.nth(0)).toHaveClass(/\bwild\b/);
    await expect(buttons.nth(1)).toHaveClass(/\bcalm\b/);
    await expect(guess.locator("[data-says]")).toHaveText(/^Got it in \d+\.\d seconds\.$/);
    await expect(live).toHaveText(/^Got it in \d+\.\d seconds\.$/);
    expect((await guess.boundingBox())?.height ?? 0).toBe(beforeHeight);
  }

  expect(problems).toEqual([]);
});

test("a guess that revealed itself waits while Deal again has focus", async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.goto(post);
  await page.clock.pauseAt(60_000);
  const guess = page.locator("#guess");
  await guess.locator(".view").scrollIntoViewIfNeeded();
  await expect(guess.getByRole("button", { name: "Pause the guessing game" })).toBeVisible();
  await page.clock.runFor(12_000);
  await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);
  const again = guess.getByRole("button", { name: "Deal again" });
  await again.focus();
  await page.clock.runFor(8000);
  await expect(again).toBeFocused();
  await again.blur();
  await page.clock.runFor(6000);
  await expect(guess.locator(".view")).not.toHaveClass(/\bdone\b/);
});

test("reduced motion and live motion switching finish the night and complete strips", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);

  const nights = page.locator("#nights");
  await nights.locator(".view").scrollIntoViewIfNeeded();
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  expect(Number(await nights.locator(".wild [data-playing]").textContent())).toBeLessThan(50);

  await nights.getByRole("button", { name: "Another night" }).click();
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  expect(Number(await nights.locator(".wild [data-playing]").textContent())).toBeLessThan(50);

  const guess = page.locator("#guess");
  await guess.locator(".view").scrollIntoViewIfNeeded();
  await expect(guess.getByRole("button", { name: "Play the guessing game" })).toBeVisible();
  expect(await guess.locator(".spins i[data-win]").count()).toBeGreaterThan(0);

  await expect(guess.locator("#guess-a-desc")).toHaveText(/in 40 spins/);
  await expect(guess.locator("#guess-b-desc")).toHaveText(/in 40 spins/);

  await guess.locator(".view button").first().click();
  await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);

  // Play starts a new night at once only after a finished one, and pausing it doesn't skip ahead.
  await nights.getByRole("button", { name: "Play the night" }).click();
  await expect(nights.locator("[data-playing]")).toHaveText(["50", "50"]);
  await nights.getByRole("button", { name: "Pause the night" }).click();
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  await expect(nights.locator("[data-playing]")).toHaveText(["50", "50"]);

  // Live switch to reduced motion finishes a running night and completes strips in place.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(post);
  await nights.locator(".view").scrollIntoViewIfNeeded();
  await expect(nights.getByRole("button", { name: "Pause the night" })).toBeVisible();
  const wildCanvas = nights.locator(".wild canvas");
  const status = nights.locator('.sr[role="status"]');
  await wildCanvas.press("Home");
  await expect(status).toHaveText(/^Player 1: /);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  expect(Number(await nights.locator(".wild [data-playing]").textContent())).toBeLessThan(50);
  const settled = (await status.textContent()) ?? "";
  await wildCanvas.press("End");
  await wildCanvas.press("Home");
  await expect(status).toHaveText(settled);

  await guess.locator(".view").scrollIntoViewIfNeeded();
  await expect(guess.locator("#guess-a-desc")).toHaveText(/in 40 spins/);
  await expect(guess.locator("#guess-b-desc")).toHaveText(/in 40 spins/);
  await nights.getByRole("button", { name: "Play the night" }).click();
  await expect(nights.locator("[data-playing]")).toHaveText(["50", "50"]);
  expect(problems).toEqual([]);
});
