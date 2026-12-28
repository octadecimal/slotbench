import { expect, test } from "@playwright/test";
import { paths, watch } from "./support.ts";

const post = "/blog/one-picture-one-slot-game";

for (const width of [390, 768, 1440]) {
  test(`unlisted post loads and fits at ${width}px`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const problems = watch(page, baseURL);
    await page.route((url) => url.origin !== baseURL, (route) => route.abort());
    await page.setViewportSize({ width, height: 884 });

    const response = await page.goto(post);
    expect(response?.status()).toBe(200);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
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

test("existing pages do not link to the blog", async ({ page, baseURL }) => {
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
  for (const path of paths) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    const links = await page.locator("a[href]").evaluateAll((anchors: HTMLAnchorElement[]) =>
      anchors.map((anchor) => new URL(anchor.href).pathname),
    );
    expect(links.filter((path) => path === "/blog" || path.startsWith("/blog/"))).toEqual([]);
  }
});
