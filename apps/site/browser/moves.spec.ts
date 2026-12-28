
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { serveSite } from "../scripts/static-site.ts";

const sitePath = path.join(import.meta.dirname, "../site");
let site: Awaited<ReturnType<typeof serveSite>>;

test.beforeAll(async () => {
  site = await serveSite(sitePath);
});

test.afterAll(async () => {
  await site.stop();
});

async function clean(page: Page) {
  await expect(page.locator("html")).not.toHaveAttribute("data-vt");
  await expect(page.locator(".away, .card[style*='view-transition-name'], .card [style*='view-transition-name']")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.getAnimations().some((animation) =>
    animation.effect instanceof KeyframeEffect && animation.effect.pseudoElement?.startsWith("::view-transition"),
  ))).toBe(false);
}

test("opening duration, double click, interrupted Back and Forward, and keyboard opening", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Cross-document View Transitions are checked in Chromium.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    addEventListener("pagereveal", (event) => {
      if (!event.viewTransition) return;
      void event.viewTransition.ready.then(() => {
        const root = document.documentElement;
        const animations = document.getAnimations().filter((animation) =>
          animation.effect instanceof KeyframeEffect && animation.effect.pseudoElement?.startsWith("::view-transition"));
        const duration = Math.max(...animations.map((animation) => Number(animation.effect?.getComputedTiming().endTime ?? 0)));
        root.dataset.moveDuration = String(duration);
        if (root.dataset.vt === "open" && sessionStorage.getItem("hold-opening")) {
          sessionStorage.removeItem("hold-opening");
          for (const animation of animations) {
            animation.pause();
            animation.currentTime = duration / 2;
          }
          root.dataset.interruptible = "true";
        }
      }, () => {});
    });
  });

  await page.goto(site.url);
  const card = page.locator(".card").nth(1);
  await card.scrollIntoViewIfNeeded();
  const rect = await card.boundingBox();
  if (!rect) throw new Error("Missing card bounds");
  await page.mouse.dblclick(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(page).toHaveURL(site.url + "/scenaria");
  await expect(page.locator("html")).toHaveAttribute("data-move-duration", /^\d/);
  const duration = Number(await page.locator("html").getAttribute("data-move-duration"));
  expect(duration).toBeGreaterThan(850);
  expect(duration).toBeLessThan(1000);
  await clean(page);
  await page.goBack();
  await expect(page).toHaveURL(site.url + "/");
  await expect(page.locator("html")).toHaveClass(/returned/);
  await clean(page);

  const clipCount = site.clips.length;
  await page.evaluate(() => { sessionStorage.setItem("hold-opening", "true"); });
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(site.url + "/scenaria");
  await expect(page.locator("html")).toHaveAttribute("data-interruptible", "true");
  expect(site.clips.length).toBe(clipCount);
  // The timer lets each call answer before its page goes away.
  await page.evaluate(() => { setTimeout(() => { history.back(); }); });
  await expect(page).toHaveURL(site.url + "/");
  await page.evaluate(() => { setTimeout(() => { history.forward(); }); });
  await expect(page).toHaveURL(site.url + "/scenaria");
  await clean(page);

  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(site.url + "/animatica");
  await clean(page);
  await page.getByRole("link", { name: "Slotbench home" }).click();
  await expect(page).toHaveURL(site.url + "/");
  await clean(page);
});

test("ordinary links navigate when cross-document transitions are disabled", async ({ page }) => {
  await page.route("**/styles.css", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace("@view-transition { navigation: auto; }", ""),
    });
  });
  await page.goto(site.url);
  await page.locator(".card").last().click();
  await expect(page).toHaveURL(site.url + "/mechanaria");
  await page.locator('.switch [href="/emotiona"]').click();
  await expect(page).toHaveURL(site.url + "/emotiona");
  await page.getByRole("link", { name: "Slotbench home" }).click();
  await expect(page).toHaveURL(site.url + "/");
  await clean(page);
});

test("page transfers and original clip bytes stay within budget", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "One browser measures uncompressed transfers.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const ids = ["emotiona", "scenaria", "animatica", "mechanaria"];
  for (const id of ["", ...ids]) {
    const assets = new Map<string, number>();
    const responseBytes: Promise<void>[] = [];
    const collect = (response: import("@playwright/test").Response) => {
      if (new URL(response.url()).origin !== site.url || response.status() !== 200) return;
      responseBytes.push(response.body().then((buffer) => {
        const pathname = new URL(response.url()).pathname;
        assets.set(pathname, buffer.length);
      }));
    };
    page.on("response", collect);
    await page.goto(site.url + "/" + id);
    await page.evaluate(() => document.fonts.ready);
    await Promise.all(responseBytes);
    page.off("response", collect);

    const size = [...assets.values()].reduce((total, bytes) => total + bytes, 0);
    expect(size, "transferred bytes").toBeGreaterThan(0);
    expect(size, "transferred bytes for /" + id).toBeLessThanOrEqual(id ? 250_000 : 400_000);
    expect([...assets.keys()].filter((file) => file.endsWith(".mp4"))).toEqual([]);
    expect([...assets.keys()].filter((file) => file.startsWith("/landscapes/")).sort())
      .toEqual(id ? ["/landscapes/hills-" + id + ".svg", "/landscapes/sky-" + id + ".svg"] : []);

    if (id) {
      const clip = await readFile(path.join(sitePath, "clips", id + ".mp4"));
      const phoneClip = await readFile(path.join(sitePath, "clips", id + "-phone.mp4"));
      const approved = await readFile(path.join(sitePath, "../docs/design/product-pages/kit", id + ".mp4"));
      expect(clip.length).toBeLessThanOrEqual(1_800_000);
      expect(clip.equals(approved)).toBe(true);
      expect(phoneClip.length).toBeLessThanOrEqual(clip.length);
      console.log("/" + id + " " + size + " bytes; clip " + clip.length + " bytes; phone " + phoneClip.length + " bytes");
    } else {
      console.log("/ " + size + " bytes");
    }
  }
});
