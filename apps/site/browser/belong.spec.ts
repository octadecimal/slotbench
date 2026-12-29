import { expect, test, type Page } from "@playwright/test";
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
  const button = visitor.getByRole("button", { name: "Send the star home" });
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expect(visitor.locator(".before")).toBeVisible();
  await expect(visitor.locator(".after")).toBeHidden();

  await button.focus();
  await page.keyboard.press("Enter");
  const bringBack = visitor.getByRole("button", { name: "Bring the star back" });
  await expect(bringBack).toBeVisible();
  await expect(bringBack).toBeFocused();
  await expect(visitor.locator(".after")).toBeVisible();
  await expect(visitor.locator(".before")).toBeHidden();

  await page.keyboard.press("Enter");
  await expect(button).toBeVisible();
  await expect(button).toBeFocused();
  await expect(visitor.locator(".before")).toBeVisible();
  expect(problems).toEqual([]);
});

test("the judge game scores three rounds without layout shift and resets", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing local site URL");
  const problems = watch(page, baseURL);
  await page.goto(belong);

  const judge = page.locator("#judge");
  await judge.scrollIntoViewIfNeeded();
  const rounds = judge.locator(".round");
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
  await expect(rounds.nth(0).locator(".verdict")).toHaveAttribute("role", "status");

  const next = judge.getByRole("button", { name: "Next game" });
  await expect(next).toBeVisible();
  await next.click();
  await expect(rounds.nth(1)).toBeVisible();
  await expect(rounds.nth(1).locator("h3")).toBeFocused();

  await rounds.nth(1).locator('button[data-set="c"]').click();
  await next.click();
  await expect(rounds.nth(2)).toBeVisible();
  await rounds.nth(2).locator('button[data-set="b"]').click();

  await expect(judge.locator(".score")).toHaveText("You and our judge agreed on 2 of 3 games.");
  const playAgain = judge.getByRole("button", { name: "Play again" });
  await expect(playAgain).toBeVisible();
  await playAgain.click();

  await expect(rounds.nth(0)).toBeVisible();
  await expect(rounds.nth(1)).toBeHidden();
  await expect(rounds.nth(0).locator('button[data-set="a"]')).toBeEnabled();
  await expect(judge.locator(".score")).toHaveText("");
  expect(problems).toEqual([]);
});

test("the swap autoplay leaves and returns, pauses, and handles single-pair taps and keyboard", async ({ page, baseURL }) => {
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

  // Pause stops autoplay.
  await swap.getByRole("button", { name: "Pause the swap" }).click();
  await expect(swap.getByRole("button", { name: "Play the swap" })).toBeVisible();
  await page.clock.runFor(4000);
  await expect(postTag).toHaveText("All at home");

  // Tapping one symbol trades only that pair.
  await swap.locator('[data-scene="post-office"] [data-cell="0-0"]').click();
  await page.clock.runFor(1000);
  await expect(postTag).toHaveText("1 visitor");
  await expect(forgeTag).toHaveText("1 visitor");

  // Keyboard "Swap them all" and "Send them all home".
  const again = swap.locator(".again");
  await again.focus();
  await expect(again).toHaveText("Swap them all");
  await page.keyboard.press("Enter");
  await page.clock.runFor(1800);
  await expect(postTag).toHaveText("All lost");
  await expect(forgeTag).toHaveText("All lost");
  await expect(again).toHaveText("Send them all home");

  await page.keyboard.press("Enter");
  await page.clock.runFor(1200);
  await expect(postTag).toHaveText("All at home");
  await expect(forgeTag).toHaveText("All at home");
  expect(problems).toEqual([]);
});

test("reduced motion swaps immediately without autoplay", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(belong);

  const swap = page.locator("#swap");
  await swap.locator(".view").scrollIntoViewIfNeeded();
  await expect(swap.getByRole("button", { name: "Play the swap" })).toBeVisible();
  await page.waitForTimeout(800);
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All at home");

  await swap.locator('[data-scene="post-office"] [data-cell="1-1"]').click();
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("1 visitor");
  await expect(swap.locator('[data-scene="forge"] [data-state]')).toHaveText("1 visitor");

  await swap.locator(".again").click();
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All lost");
});

test("no horizontal overflow on a phone mid-flight", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(belong);

  const swap = page.locator("#swap");
  await swap.locator(".view").scrollIntoViewIfNeeded();
  await swap.locator(".again").click();
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(swap.locator('[data-scene="post-office"] [data-state]')).toHaveText("All lost");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("the invite link goes to Scenaria's invite form", async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
  await page.goto(belong);
  await page.getByRole("link", { name: "Request an invite", exact: true }).click();
  await expect(page).toHaveURL(/\/scenaria#access$/);
  await expect(page.locator("#access").getByRole("heading")).toHaveText("Want Scenaria when it opens up?");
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
