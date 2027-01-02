import { expect, test } from "@playwright/test";
import { paths } from "./support.ts";

// The blog is paused. Its addresses send visitors to the home page, and no page links to it.
const blogPaths = [
  "/blog",
  "/blog/",
  "/blog.html",
  "/blog/index.html",
  "/blog/we-asked-for-gold",
  "/blog/we-asked-for-gold/",
  "/blog/we-asked-for-gold.html",
  "/blog/the-star-that-didnt-belong.html",
  "/blog/same-96-percent-very-different-night",
  "/blog/one-picture-one-slot-game/",
  "/blog/how-to-breed-a-slot-game.html",
  "/blog/belong/lost-640.webp",
];

for (const path of blogPaths) {
  test(`${path} temporarily redirects to the home page`, async ({ request, baseURL }) => {
    if (!baseURL) throw new Error("Missing local site URL");
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    const target = response.headers()["location"];
    expect(target, "a redirect names its target").toBeTruthy();
    const location = new URL(target!, baseURL);
    expect(location.origin).toBe(new URL(baseURL).origin);
    expect(location.pathname).toBe("/");
    expect(location.search).toBe("");
  });
}

test("the home page and the product pages do not link to the blog", async ({ page }) => {
  for (const path of paths) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator('header a[href="/blog"], footer a[href="/blog"]')).toHaveCount(0);
  }
});
