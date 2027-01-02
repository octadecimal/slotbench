import { expect, test } from "./articles.ts";
import type { Page } from "@playwright/test";
import { watch } from "./support.ts";

const belong = "/blog/the-star-that-didnt-belong";

async function openBelong(page: Page) {
  await page.clock.install({ time: 0 });
  await page.goto(belong);
  await page.clock.pauseAt(60_000);
}

test("the hero star leaves and returns by pointer and keyboard, with a 44px phone target", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(belong);

  const visitor = page.locator("#visitor");
  const star = visitor.locator(".star");
  const helmet = visitor.locator(".helmet");
  const button = visitor.getByRole("button", { name: "Send the star home" });
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expect(star).toHaveCSS("opacity", "1");
  await expect(helmet).toHaveCSS("opacity", "0");
  await expect(star).not.toHaveAttribute("aria-hidden", "true");
  await expect(visitor.locator(".before")).toBeVisible();
  await expect(visitor.locator(".after")).toBeHidden();

  // Pointer click sends the star home.
  await button.click();
  const bringBack = visitor.getByRole("button", { name: "Bring the star back" });
  await expect(bringBack).toBeVisible();
  await expect(bringBack).toBeFocused();
  await expect(star).toHaveAttribute("aria-hidden", "true");
  await expect(star).toHaveCSS("opacity", "0");
  await expect(helmet).toHaveCSS("opacity", "1");
  await expect(visitor.locator(".after")).toBeVisible();
  await expect(visitor.locator(".before")).toBeHidden();

  // Keyboard brings the star back.
  await page.keyboard.press("Enter");
  await expect(button).toBeVisible();
  await expect(button).toBeFocused();
  await expect(star).toHaveAttribute("aria-hidden", "false");
  await expect(star).toHaveCSS("opacity", "1");
  await expect(helmet).toHaveCSS("opacity", "0");
  await expect(visitor.locator(".before")).toBeVisible();
  expect(problems).toEqual([]);
});

test("the judge game scores three rounds without layout shift, announces once, and resets", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.goto(belong);

  const judge = page.locator("#judge");
  await judge.scrollIntoViewIfNeeded();
  const rounds = judge.locator(".round");
  const live = judge.locator(".sr[role='status']");
  await expect(live).toHaveCount(1);
  await expect(rounds).toHaveCount(3);
  await expect(rounds.nth(0)).toBeVisible();
  await expect(rounds.nth(1)).toBeHidden();
  await expect(rounds.nth(2)).toBeHidden();

  const beforeHeight = (await judge.boundingBox())?.height ?? 0;
  await rounds.nth(0).locator('button[data-set="a"]').click();
  expect((await judge.boundingBox())?.height ?? 0).toBe(beforeHeight);

  await expect(rounds.nth(0).locator('button[data-set="a"]')).toHaveAttribute("aria-pressed", "true");
  await expect(rounds.nth(0).locator('button[data-set="b"]')).toBeDisabled();
  await expect(rounds.nth(0).locator(".verdict")).toBeVisible();
  await expect(rounds.nth(0).locator(".verdict")).not.toHaveAttribute("role", "status");
  await expect(judge.locator(".score")).not.toHaveAttribute("role", "status");
  await expect(live).toContainText("Our judge picked A.");

  const next = judge.getByRole("button", { name: "Next game" });
  await expect(next).toBeVisible();
  await expect(next).toBeFocused();
  await next.click();
  await expect(rounds.nth(1)).toBeVisible();
  await expect(rounds.nth(1).locator("h3")).toBeFocused();

  await rounds.nth(1).locator('button[data-set="c"]').click();
  await expect(next).toBeFocused();
  await next.click();
  await expect(rounds.nth(2)).toBeVisible();
  await rounds.nth(2).locator('button[data-set="b"]').click();

  await expect(judge.locator(".score")).toHaveText("You and our judge agreed on 2 of 3 games.");
  await expect(live).toContainText("You and our judge agreed on 2 of 3 games.");
  const playAgain = judge.getByRole("button", { name: "Play again" });
  await expect(playAgain).toBeVisible();
  await expect(playAgain).toBeFocused();
  await playAgain.click();

  await expect(rounds.nth(0)).toBeVisible();
  await expect(rounds.nth(1)).toBeHidden();
  await expect(rounds.nth(0).locator('button[data-set="a"]')).toBeEnabled();
  await expect(judge.locator(".score")).toHaveText("");
  expect(problems).toEqual([]);
});

test("the swap autoplay leaves and returns, pauses, handles single-pair hover/click, keyboard, and 8s resume", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await openBelong(page);

  const swap = page.locator("#swap");
  const postTag = swap.locator('[data-scene="post-office"] [data-state]');
  const forgeTag = swap.locator('[data-scene="forge"] [data-state]');
  await swap.locator(".view").scrollIntoViewIfNeeded();
  await expect(swap.getByRole("button", { name: "Pause the swap" })).toBeVisible();
  await expect(postTag).toHaveText("All at home");
  await expect(forgeTag).toHaveText("All at home");

  await page.clock.runFor(4200);
  await expect(postTag).toHaveText("All lost");
  await expect(forgeTag).toHaveText("All lost");

  await page.clock.runFor(4500);
  await expect(postTag).toHaveText("All at home");
  await expect(forgeTag).toHaveText("All at home");

  // Tapping one symbol trades only that pair into each other's cell centers.
  const symA = swap.locator('[data-scene="post-office"] [data-cell="0-0"]');
  const symB = swap.locator('[data-scene="forge"] [data-cell="0-0"]');
  const homeA = await symA.boundingBox();
  const homeB = await symB.boundingBox();
  await symA.click();
  await page.clock.runFor(1000);
  await expect(postTag).toHaveText("1 visitor");
  await expect(forgeTag).toHaveText("1 visitor");
  const tradedA = await symA.boundingBox();
  const tradedB = await symB.boundingBox();
  expect(Math.abs((tradedA!.x + tradedA!.width / 2) - (homeB!.x + homeB!.width / 2))).toBeLessThan(2);
  expect(Math.abs((tradedA!.y + tradedA!.height / 2) - (homeB!.y + homeB!.height / 2))).toBeLessThan(2);
  expect(Math.abs((tradedB!.x + tradedB!.width / 2) - (homeA!.x + homeA!.width / 2))).toBeLessThan(2);
  expect(Math.abs((tradedB!.y + tradedB!.height / 2) - (homeA!.y + homeA!.height / 2))).toBeLessThan(2);

  // Hover then click on a traded symbol brings that pair home.
  await symA.hover();
  await symA.click();
  await page.clock.runFor(1000);
  await expect(postTag).toHaveText("All at home");
  await expect(forgeTag).toHaveText("All at home");

  // After 8s without input and mouse gone, autoplay resumes.
  await page.mouse.move(1, 1);
  await symA.click();
  await page.clock.runFor(1000);
  await expect(postTag).toHaveText("1 visitor");
  await page.mouse.move(1, 1);
  await page.clock.runFor(8500);
  await expect(postTag).toHaveText("All at home");
  await page.clock.runFor(4200);
  await expect(postTag).toHaveText("All lost");

  // Pause stops autoplay.
  await swap.getByRole("button", { name: "Pause the swap" }).click();
  await expect(swap.getByRole("button", { name: "Play the swap" })).toBeVisible();
  await page.clock.runFor(4000);
  await expect(postTag).toHaveText("All lost");

  // Keyboard "Send them all home" and "Swap them all".
  const again = swap.locator(".again");
  await again.focus();
  await expect(again).toHaveText("Send them all home");
  await page.keyboard.press("Enter");
  await page.clock.runFor(1200);
  await expect(postTag).toHaveText("All at home");
  await expect(forgeTag).toHaveText("All at home");
  await expect(again).toHaveText("Swap them all");

  await page.keyboard.press("Enter");
  await page.clock.runFor(1800);
  await expect(postTag).toHaveText("All lost");
  await expect(forgeTag).toHaveText("All lost");
  expect(problems).toEqual([]);
});

test("reduced motion swaps immediately without autoplay, and settles mid-flight", async ({ page }) => {
  await openBelong(page);
  await page.emulateMedia({ reducedMotion: "reduce" });

  const swap = page.locator("#swap");
  await swap.locator(".view").scrollIntoViewIfNeeded();
  await expect(swap.getByRole("button", { name: "Play the swap" })).toBeVisible();
  await page.clock.runFor(4000);
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All at home");

  await swap.locator('[data-scene="post-office"] [data-cell="1-1"]').click();
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("1 visitor");
  await expect(swap.locator('[data-scene="forge"] [data-state]')).toHaveText("1 visitor");

  await swap.locator(".again").click();
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All lost");

  // Switching to reduced motion mid-flight settles all flights at once.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await swap.locator(".again").click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All at home");
});

test("resize mid-flight settles symbols centred with no horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 844 });
  await page.goto(belong);

  const swap = page.locator("#swap");
  await swap.locator(".view").scrollIntoViewIfNeeded();
  await swap.locator(".pause").click();
  await swap.locator(".again").click();
  await page.waitForTimeout(200);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All lost");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const symA = swap.locator('[data-scene="post-office"] [data-cell="2-1"]');
  const symB = swap.locator('[data-scene="forge"] [data-cell="2-1"]');
  const boxA = await symA.boundingBox();
  const boxB = await symB.boundingBox();
  const sceneB = await swap.locator('[data-scene="forge"]').boundingBox();
  // symA should now be inside forge scene, not outside the viewport.
  expect(boxA!.x).toBeGreaterThanOrEqual(sceneB!.x);
  expect(boxA!.x + boxA!.width).toBeLessThanOrEqual(sceneB!.x + sceneB!.width);
  expect(boxB!.x).toBeLessThan(boxA!.x + boxA!.width + 400);
});

test("a failed symbol picture hides #swap controls and leaves still boards", async ({ page }) => {
  await page.route("**/blog/belong/letter.webp", (route) => route.abort());
  await page.goto(belong);

  const swap = page.locator("#swap");
  await swap.locator(".view").scrollIntoViewIfNeeded();
  await expect(swap).toHaveClass(/\bfailed\b/);
  await expect(swap.locator(".pause")).toBeHidden();
  await expect(swap.locator(".again")).toBeHidden();
  await expect(swap.locator("figcaption > span")).toBeHidden();
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All at home");
});

test("the early-access link goes to Scenaria's access form", async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
  await page.goto(belong);
  await page.getByRole("link", { name: "Tell me when it opens", exact: true }).click();
  await expect(page).toHaveURL(/\/scenaria#access$/);
  await expect(page.locator("#access").getByRole("heading")).toHaveText("Want to hear when Scenaria opens?");
});

test.describe("belong without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("hides interactive-only pieces and keeps stills", async ({ page }) => {
    const response = await page.goto(belong);
    expect(response?.status()).toBe(200);
    await expect(page.locator("#judge")).toBeHidden();
    await expect(page.locator(".belong-interactive").first()).toBeHidden();
    await expect(page.locator("#visitor .star")).toBeVisible();
    await expect(page.locator("#visitor .helmet")).toBeHidden();
    await expect(page.locator("#swap .pause")).toBeHidden();
    await expect(page.locator("#swap .again")).toBeHidden();
    await expect(page.locator('#swap [data-scene="post-office"] [data-state]')).toHaveText("All at home");
  });
});
