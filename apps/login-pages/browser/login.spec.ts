import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const notice = "Sign-in isn't open yet.";

function selected(page: Page) {
  return page.getByRole("tab", { selected: true });
}

for (const width of [1440, 390, 320]) {
  test(`fits each slide at ${width}px under the hosted policy`, async ({
    page,
    baseURL,
  }) => {
    const errors: string[] = [];
    const origins = new Set<string>();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("request", (request) => origins.add(new URL(request.url()).origin));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) => {
        document.documentElement.setAttribute(
          "data-csp-violations",
          event.violatedDirective,
        );
      });
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const tabs = page.getByRole("tab");
    const bar = page.getByRole("tablist");
    const tabTop = (await bar.boundingBox())?.y;
    for (const tab of await tabs.all()) {
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      expect((await bar.boundingBox())?.y).toBe(tabTop);
      const geometry = await page.evaluate(() => {
        const labels = document.querySelectorAll(
          ".car-tab, .car-chip, .car-eyebrow, .car-caption strong, .car-caption span, label",
        );
        return {
          width: document.documentElement.scrollWidth,
          clipped: [...labels]
            .filter((label) => {
              const range = document.createRange();
              range.selectNodeContents(label);
              const outer = label.getBoundingClientRect();
              return [...range.getClientRects()].some(
                (rect) =>
                  rect.width > 0 &&
                  (rect.left < Math.max(outer.left, 0) - 0.5 ||
                    rect.right > Math.min(outer.right, innerWidth) + 0.5 ||
                    rect.top < outer.top - 0.5 ||
                    rect.bottom > outer.bottom + 0.5),
              );
            })
            .map((label) => label.textContent),
        };
      });
      expect(geometry).toEqual({ width, clipped: [] });
    }
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-csp-violations",
    );
    expect(errors).toEqual([]);
    expect([...origins]).toEqual([baseURL]);
  });
}

test("serves static files with the hosting headers and rejects other paths and methods", async ({
  request,
}) => {
  const headers = (await request.get("/")).headers();
  expect(headers).toMatchObject({
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'none'; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "x-robots-tag": "noindex, nofollow",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
  const home = await request.get("/");
  const src = /src="(\/assets\/[^"]+\.js)"/.exec(await home.text())?.[1];
  expect(src).toBeDefined();
  const asset = await request.head(src!);
  expect(asset.status()).toBe(200);
  expect(await asset.text()).toBe("");
  expect(asset.headers()["cache-control"]).toBe(
    "public, max-age=31536000, immutable",
  );
  for (const path of [
    "/unknown",
    "/headers.json",
    "/assets/%2e%2e%2fpackage.json",
  ]) {
    expect((await request.get(path)).status()).toBe(404);
  }
  expect((await request.post("/")).status()).toBe(405);
});

test("sign-in clears the password, repeats the notice, and leaves no data behind", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const url = page.url();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const user = page.getByLabel("Username");
  const password = page.getByLabel("Password");
  const button = page.getByRole("button", { name: "Sign in", exact: true });
  for (const filled of [true, false]) {
    for (const enter of [false, true]) {
      await user.fill(filled ? "test" : "");
      await password.fill(filled ? "test" : "");
      const clearedNotice = page.getByRole("alert");
      if (enter) await password.press("Enter");
      else await button.click();
      await expect(clearedNotice).toHaveText(notice);
      await expect(password).toHaveValue("");
      await expect(password).not.toHaveAttribute("aria-invalid", "true");
      await expect(button).toBeEnabled();
      await expect(enter ? password : button).toBeFocused();
      expect(page.url()).toBe(url);
    }
  }
  expect(requests).toEqual([]);
  expect(await context.cookies()).toEqual([]);
  expect(
    await page.evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      databases: await indexedDB.databases(),
    })),
  ).toEqual({ local: 0, session: 0, databases: [] });
});

test("a failed script leaves a still first scene and no submit path", async ({
  page,
}) => {
  await page.route("**/*.js", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".car-slide.on")).toHaveCount(1);
  const url = page.url();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.getByLabel("Username").fill("test");
  await page.getByLabel("Password").fill("test");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Username").press("Enter");
  await page.getByLabel("Password").press("Enter");
  expect(page.url()).toBe(url);
  expect(requests).toEqual([]);
});

test("rotates, wraps, pauses, and supports keyboard and reduced motion", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const tabs = page.getByRole("tab");
  const count = await tabs.count();
  await expect(selected(page)).toHaveAttribute("id", "car-tab-0");
  for (let step = 1; step <= count; step++) {
    await page.clock.runFor(5200);
    await expect(selected(page)).toHaveAttribute(
      "id",
      `car-tab-${step % count}`,
    );
  }

  await page.locator(".car-stage").hover();
  await page.clock.runFor(6000);
  await expect(selected(page)).toHaveAttribute("id", "car-tab-0");
  await page.mouse.move(0, 0);
  await page.clock.runFor(5200);
  await expect(selected(page)).toHaveAttribute("id", "car-tab-1");

  await page.getByRole("button", { name: "Pause carousel" }).click();
  await page.clock.runFor(6000);
  await expect(selected(page)).toHaveAttribute("id", "car-tab-1");
  await page.getByRole("button", { name: "Play carousel" }).click();
  await page.clock.runFor(5200);
  await expect(selected(page)).toHaveAttribute("id", "car-tab-2");

  await page.keyboard.press("Tab");
  await expect(selected(page)).toBeFocused();
  await page.clock.runFor(6000);
  await expect(selected(page)).toHaveAttribute("id", "car-tab-2");
  for (const [key, index] of [
    ["End", count - 1],
    ["ArrowRight", 0],
    ["ArrowLeft", count - 1],
    ["Home", 0],
  ] as const) {
    await page.keyboard.press(key);
    await expect(selected(page)).toHaveAttribute("id", `car-tab-${index}`);
    await expect(selected(page)).toBeFocused();
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(
    page.getByRole("button", { name: "Play carousel" }),
  ).toBeDisabled();
  await page.clock.runFor(6000);
  await expect(selected(page)).toHaveAttribute("id", "car-tab-0");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toHaveCSS("transition-duration", "0s");
});

test("keeps the leaving animation running, resets it when hidden, and drops a displaced slide", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const slides = page.locator(".car-slide");
  const first = slides.nth(0);
  const second = slides.nth(1);
  const tabs = page.getByRole("tab");
  await expect(first).toHaveClass(/on play/);
  const left = await page.evaluate(() => {
    const slide = document.querySelector(".car-slide.on")!;
    const animations = slide
      .getAnimations({ subtree: true })
      .filter((animation) => animation instanceof CSSAnimation);
    document.querySelector<HTMLButtonElement>("#car-tab-1")!.click();
    const leavingAnimations = slide.getAnimations({ subtree: true });
    return {
      count: animations.length,
      same: animations.every((animation) =>
        leavingAnimations.includes(animation),
      ),
    };
  });
  expect(left.count).toBeGreaterThan(0);
  expect(left.same).toBe(true);
  await expect(first).toHaveClass(/play leaving/);
  await expect(first).toHaveCSS("transition-duration", "0.45s, 0.45s");
  const visible = await second.evaluate((slide) => {
    const entrance = slide
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition &&
          animation.transitionProperty === "opacity",
      );
    if (entrance) entrance.currentTime = 150;
    const opacity = Number(getComputedStyle(slide).opacity);
    document.querySelector<HTMLButtonElement>("#car-tab-2")!.click();
    return opacity;
  });
  expect(visible).toBeGreaterThan(0);
  await expect(first).toHaveClass("car-slide");
  await expect(first).toHaveCSS("opacity", "0");
  await expect(first).toHaveCSS("transition-duration", "0s");
  await expect(second).toHaveClass(/play leaving/);
  await expect(second).toHaveClass("car-slide");
  await tabs.nth(0).dispatchEvent("click");
  await expect(first).toHaveClass(/on play/);
  expect(
    await first.evaluate((slide) =>
      slide
        .getAnimations({ subtree: true })
        .some(
          (animation) =>
            animation instanceof CSSAnimation &&
            Number(animation.currentTime) < 200,
        ),
    ),
  ).toBe(true);
});
