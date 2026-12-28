import { expect, test } from "@playwright/test";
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
