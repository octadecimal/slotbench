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

test("the night figure plays, pauses, restarts, and handles tapping a player", async ({ page, baseURL }) => {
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

  // Tap a player on the wild canvas.
  const canvas = nights.locator(".wild canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Missing wild canvas");
  await canvas.dispatchEvent("pointerdown", {
    pointerType: "touch",
    pointerId: 1,
    clientX: box.x + box.width * 0.5,
    clientY: box.y + box.height * 0.85,
  });
  await canvas.dispatchEvent("pointerup", {
    pointerType: "touch",
    pointerId: 1,
    clientX: box.x + box.width * 0.5,
    clientY: box.y + box.height * 0.85,
  });

  // "Another night" restarts at 50 playing and resumes playback.
  await nights.getByRole("button", { name: "Another night" }).click();
  await expect(nights.locator("[data-playing]")).toHaveText(["50", "50"]);
  await expect(nights.getByRole("button", { name: "Pause the night" })).toBeVisible();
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

    // Keyboard guess on Game A.
    await buttons.nth(0).focus();
    await page.keyboard.press("Enter");
    await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);
    await expect(buttons.nth(0)).toBeDisabled();
    await expect(buttons.nth(1)).toBeDisabled();
    await expect(again).toBeVisible();
    await expect(again).toBeFocused();
    const firstSays = (await guess.locator("[data-says]").textContent()) ?? "";
    expect(firstSays.length).toBeGreaterThan(0);
    await expect(live).toHaveText(firstSays);
    expect((await guess.boundingBox())?.height ?? 0).toBe(beforeHeight);

    // Keyboard "Deal again" returns focus to Game A.
    await page.keyboard.press("Enter");
    await expect(guess.locator(".view")).not.toHaveClass(/\bdone\b/);
    await expect(again).toBeHidden();
    await expect(buttons.nth(0)).toBeFocused();
    expect((await guess.boundingBox())?.height ?? 0).toBe(beforeHeight);

    // Click the other outcome (right or wrong) on the next deal.
    await page.clock.runFor(4500);
    const secondChoice = firstSays.startsWith("Got it") ? buttons.nth(1) : buttons.nth(0);
    await secondChoice.click();
    await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);
    const secondSays = (await guess.locator("[data-says]").textContent()) ?? "";
    expect(secondSays).not.toBe(firstSays);
    await expect(live).toHaveText(secondSays);
    expect((await guess.boundingBox())?.height ?? 0).toBe(beforeHeight);
  }

  expect(problems).toEqual([]);
});

test("reduced motion shows a finished night and complete strips", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(post);

  const nights = page.locator("#nights");
  await nights.locator(".view").scrollIntoViewIfNeeded();
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  const wildPlaying = Number(await nights.locator(".wild [data-playing]").textContent());
  expect(wildPlaying).toBeLessThan(50);

  await nights.getByRole("button", { name: "Another night" }).click();
  await expect(nights.getByRole("button", { name: "Play the night" })).toBeVisible();
  const secondWildPlaying = Number(await nights.locator(".wild [data-playing]").textContent());
  expect(secondWildPlaying).toBeLessThan(50);

  const guess = page.locator("#guess");
  await guess.locator(".view").scrollIntoViewIfNeeded();
  await expect(guess.getByRole("button", { name: "Play the guessing game" })).toBeVisible();
  expect(await guess.locator(".spins i[data-win]").count()).toBeGreaterThan(0);

  await guess.locator(".view button").first().click();
  await expect(guess.locator(".view")).toHaveClass(/\bdone\b/);
  expect(problems).toEqual([]);
});
