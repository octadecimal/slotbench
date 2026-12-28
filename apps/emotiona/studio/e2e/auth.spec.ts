import { signInPrivateSourcePattern } from "../module-layers.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

const SESSION_COOKIE = "__Host-emotiona_session";
const welcome = (page: Page) =>
  page.getByRole("heading", { name: "Your games", exact: true });

async function signIn(page: Page, username: string, password: string) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function expectSignedInLayout(page: Page) {
  await expect(welcome(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeInViewport();
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("keeps the heading on one line and the verifier link in the top bar", async ({
  page,
}) => {
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/sign-in");

    await expect(page).toHaveTitle("Sign in to Emotiona");
    const brand = page.locator(".sign-in-heading-brand");
    await expect(brand).toHaveText("Emotiona");
    expect(
      await brand.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    const verify = page
      .getByRole("banner")
      .getByRole("link", { name: "Verify an archive offline" });
    await expect(verify).toBeInViewport({ ratio: 1 });
    const name = await page.locator(".sign-in-top .brand").boundingBox();
    const link = await verify.boundingBox();
    if (!name || !link) throw new Error("The top bar is not drawn.");
    expect(name.x + name.width).toBeLessThanOrEqual(link.x);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await verify.click();
    await expect(page).toHaveURL(/\/verify$/u);
  }
});

test("redirects a deep link to sign-in and returns after signing in", async ({
  page,
}) => {
  await page.goto("/workspace?from=link");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fworkspace%3Ffrom%3Dlink$/u);
  await expect(
    page.getByRole("heading", { name: "Sign in to Emotiona" }),
  ).toBeVisible();
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(welcome(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);

  await signIn(page, "studio-guest", "wrong");
  await expect(page.getByRole("alert")).toHaveText(
    "The username or password is incorrect.",
  );

  await signIn(page, "studio-member", "test");
  await expect(page).toHaveURL(/\/workspace\?from=link$/u);
  await expectSignedInLayout(page);
});

async function signInAtRoot(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/u);
  await signIn(page, "studio-member", "test");
  await expect(welcome(page)).toBeVisible();
}

test("signs out and blocks the API", async ({ page }) => {
  await signInAtRoot(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in\?signed-out=1$/u);
  await expect(page.getByText("You signed out.")).toBeVisible();

  const origin = new URL(page.url()).origin;
  const plan = await page.request.post("/api/v1/plan", {
    headers: { Origin: origin, "Content-Type": "application/json" },
    data: {},
  });
  expect(plan.status()).toBe(401);
});

test("returns to sign-in when the session expires", async ({
  page,
  context,
}) => {
  await signInAtRoot(page);
  // A well-formed token the server does not know, as after server-side expiry.
  await context.addCookies([
    {
      name: SESSION_COOKIE,
      value: "A".repeat(43),
      domain: new URL(page.url()).hostname,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await page.getByRole("button", { name: "Quick start" }).click();
  await page.getByRole("button", { name: "Continue to Generate" }).click();
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in\?expired=1/u);
  await expect(
    page.getByText("Your session ended. Sign in again to continue."),
  ).toBeVisible();

  await signIn(page, "studio-member", "test");
  await expect(
    page.getByRole("heading", { name: "Generate", exact: true }),
  ).toBeVisible();
});

test("renders the sign-in form and carousel across widths without clipping or overflow, with pause, keyboard and reduced motion", async ({
  page,
  isMobile,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const sizes = isMobile
    ? [
        { width: 320, height: 640 },
        { width: 390, height: 844 },
        { width: 844, height: 390 },
      ]
    : [
        { width: 320, height: 640 },
        { width: 390, height: 844 },
        { width: 641, height: 800 },
        { width: 760, height: 800 },
        { width: 844, height: 390 },
        { width: 1024, height: 768 },
        { width: 1280, height: 800 },
      ];

  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.goto("/sign-in");

    const panel = page.locator(".sign-in-panel");
    const carousel = page.locator(".sign-in-carousel");
    await expect(panel).toBeVisible();
    await expect(carousel).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Start tour here/i }),
    ).toHaveCount(0);

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(
      overflow,
      `horizontal overflow at ${size.width}x${size.height}`,
    ).toBeLessThanOrEqual(0);

    const [panelBox, carouselBox] = await Promise.all([
      panel.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        };
      }),
      carousel.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        };
      }),
    ]);

    if (size.width <= 960) {
      expect(panelBox.bottom).toBeLessThanOrEqual(carouselBox.top + 1);
      if (size.width === 390 && size.height === 844) {
        expect(panelBox.bottom).toBeLessThanOrEqual(size.height);
      }
    } else {
      expect(panelBox.right).toBeLessThanOrEqual(carouselBox.left + 1);
    }

    if (size.width <= 640) {
      // The landscape runs along the bottom, with its sun in view below the carousel.
      const landscape = page.locator(".sign-in-landscape");
      const [art, sun, pageHeight] = await Promise.all([
        landscape.boundingBox(),
        landscape.locator("circle").boundingBox(),
        page.evaluate(() => document.documentElement.scrollHeight),
      ]);
      if (!art || !sun) throw new Error("Missing landscape or sun");
      expect(art.y + art.height).toBeCloseTo(pageHeight, 0);
      expect(sun.x).toBeGreaterThan(0);
      expect(sun.x + sun.width).toBeLessThan(size.width);
      expect(sun.y + sun.height / 2).toBeGreaterThan(carouselBox.bottom);
    }

    const tabs = carousel.getByRole("tab");
    await expect(tabs).toHaveCount(5);
    for (let i = 0; i < 5; i += 1) {
      const tab = tabs.nth(i);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      const tabMetrics = await tab.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(
        tabMetrics.scrollWidth,
        `tab ${i} clipped at ${size.width}x${size.height}`,
      ).toBeLessThanOrEqual(tabMetrics.clientWidth + 1);

      const activeSlide = carousel.locator(`.car-slide[data-slide="${i}"]`);
      await expect(activeSlide).toHaveClass(/\bon\b/u);
      const slideClip = await activeSlide.evaluate((slide) => {
        const stage = slide.parentElement;
        const scene = slide.firstElementChild;
        if (!stage || !scene) {
          throw new Error("Missing stage or scene element");
        }
        const stageRect = stage.getBoundingClientRect();
        const sceneRect = scene.getBoundingClientRect();
        return {
          scrollWidth: slide.scrollWidth,
          clientWidth: slide.clientWidth,
          scrollHeight: slide.scrollHeight,
          clientHeight: slide.clientHeight,
          sceneScrollWidth: scene.scrollWidth,
          sceneClientWidth: scene.clientWidth,
          leftClip: stageRect.left - sceneRect.left,
          rightClip: sceneRect.right - stageRect.right,
          topClip: stageRect.top - sceneRect.top,
          bottomClip: sceneRect.bottom - stageRect.bottom,
        };
      });
      const ctx = `slide ${i + 1} at ${size.width}x${size.height}`;
      expect(
        slideClip.scrollWidth,
        `${ctx} horizontal scroll`,
      ).toBeLessThanOrEqual(slideClip.clientWidth + 1);
      expect(
        slideClip.scrollHeight,
        `${ctx} vertical scroll`,
      ).toBeLessThanOrEqual(slideClip.clientHeight + 1);
      expect(
        slideClip.sceneScrollWidth,
        `${ctx} scene horizontal overflow`,
      ).toBeLessThanOrEqual(slideClip.sceneClientWidth + 1);
      expect(slideClip.leftClip, `${ctx} left clip`).toBeLessThanOrEqual(1);
      expect(slideClip.rightClip, `${ctx} right clip`).toBeLessThanOrEqual(1);
      expect(slideClip.topClip, `${ctx} top clip`).toBeLessThanOrEqual(1);
      expect(slideClip.bottomClip, `${ctx} bottom clip`).toBeLessThanOrEqual(1);
    }
  }

  // Keyboard navigation, pause and auto-advance on the active viewport.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
  await page.goto("/sign-in");
  await page.mouse.move(0, 0);

  const carousel = page.locator(".sign-in-carousel");
  const panel = carousel.getByRole("tabpanel");
  await expect(panel).toContainText("Reels, paylines & features");
  await expect(panel).toContainText("Live payout targets", { timeout: 8000 });

  const pauseButton = carousel.getByRole("button", { name: "Pause carousel" });
  await pauseButton.click();
  await expect(carousel).toHaveAttribute("data-stopped", "true");
  await expect(
    carousel.getByRole("button", { name: "Play carousel" }),
  ).toBeVisible();

  const targetsTab = carousel.getByRole("tab", { name: /Targets/i });
  await targetsTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(carousel.getByRole("tab", { name: /Optimize/i })).toBeFocused();
  await expect(panel).toContainText("Genetic math search");

  // Reduced motion rests on slide 1 with nothing moving and disables Play with a reason.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/sign-in");
  await expect(carousel).toHaveAttribute("data-stopped", "true");
  await expect(panel).toContainText("Reels, paylines & features");
  const disabledPlay = carousel.getByRole("button", { name: "Play carousel" });
  await expect(disabledPlay).toBeDisabled();
  await expect(disabledPlay).toHaveAccessibleDescription(
    "Playback is disabled because reduced motion is enabled.",
  );
  const runningAnimations = await carousel.evaluate(
    (el) =>
      el
        .getAnimations({ subtree: true })
        .filter((anim) => anim.playState === "running").length,
  );
  expect(runningAnimations).toBe(0);

  // Turning reduced motion off makes the control usable again.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(carousel).toHaveAttribute("data-stopped", "false");
  await expect(
    carousel.getByRole("button", { name: "Pause carousel" }),
  ).toBeEnabled();
});

test("shows a laid-out connection error when Studio cannot reach the API", async ({
  page,
  isMobile,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  const viewport = isMobile
    ? { width: 390, height: 844 }
    : { width: 1280, height: 800 };
  await page.setViewportSize(viewport);
  await page.goto("/");

  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "Emotiona could not be reached. Check the connection and reload.",
  );
  await expect(
    page.locator('.sign-in-panel .ui-status[data-status="failed"]'),
  ).toBeVisible();
  const box = await page
    .locator(".sign-in-panel")
    .evaluate((el) => el.getBoundingClientRect());
  expect(box.left).toBeGreaterThanOrEqual(12);
  expect(box.right).toBeLessThanOrEqual(viewport.width - 12);
  expect(box.top).toBeGreaterThanOrEqual(60);
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test.describe("release server", () => {
  const staticDir = process.env.EMOTIONA_E2E_STATIC_DIR ?? "";
  const apiPort = Number(process.env.EMOTIONA_E2E_API_PORT ?? 44178);
  test.use({ baseURL: `http://127.0.0.1:${apiPort}` });

  test("shows only sign-in to signed-out visitors and keeps Studio chunks out of sign-in.html manifest closure", async ({
    page,
  }) => {
    interface ManifestChunk {
      file: string;
      imports?: string[];
      css?: string[];
      assets?: string[];
      dynamicImports?: string[];
    }
    const manifest = JSON.parse(
      readFileSync(join(staticDir, ".vite", "manifest.json"), "utf8"),
    ) as Record<string, ManifestChunk>;
    const studioEntry = manifest["index.html"]?.file;
    expect(studioEntry).toBeTruthy();

    // Walk sign-in.html's static import closure identically to apps/emotiona/api/src/site.rs.
    const signInEntry = manifest["sign-in.html"];
    expect(signInEntry).toBeTruthy();
    const visitedKeys = new Set<string>(["sign-in.html"]);
    const queue: string[] = ["sign-in.html"];
    const publicFiles = new Set<string>();
    while (queue.length > 0) {
      const key = queue.pop()!;
      const chunk = manifest[key];
      expect(chunk).toBeTruthy();
      publicFiles.add(chunk!.file);
      for (const cssFile of chunk!.css ?? []) publicFiles.add(cssFile);
      for (const assetFile of chunk!.assets ?? []) publicFiles.add(assetFile);
      for (const imp of chunk!.imports ?? []) {
        if (!visitedKeys.has(imp)) {
          visitedKeys.add(imp);
          queue.push(imp);
        }
      }
    }

    expect(publicFiles.has(studioEntry!)).toBe(false);
    for (const key of visitedKeys) {
      expect(key).not.toMatch(signInPrivateSourcePattern);
    }

    // Private text from Home, the editors, the tour and the service clients.
    const forbiddenMarkers = [
      "Opens a new draft. Save it to keep your changes.",
      "Paytable and win rules",
      "Paytable progression issues",
      "The full tour",
      "Orchard Free Spins",
      "/api/generation",
    ];
    for (const relFile of publicFiles) {
      if (!relFile.endsWith(".js") && !relFile.endsWith(".css")) continue;
      const body = readFileSync(join(staticDir, relFile), "utf8");
      for (const marker of forbiddenMarkers) {
        expect(body, `${relFile} leaked ${marker}`).not.toContain(marker);
      }
    }

    // A marker that no private chunk holds proves nothing, so fail when one goes
    // stale.
    const privateKeys = new Set<string>(["index.html"]);
    for (const key of privateKeys) {
      const chunk = manifest[key]!;
      for (const next of chunk.imports ?? []) privateKeys.add(next);
      for (const next of chunk.dynamicImports ?? []) privateKeys.add(next);
    }
    const privateCode = [...privateKeys]
      .map((key) => manifest[key]!.file)
      .filter((file) => !publicFiles.has(file))
      .map((file) => readFileSync(join(staticDir, file), "utf8"));
    for (const marker of forbiddenMarkers) {
      expect(
        privateCode.some((body) => body.includes(marker)),
        `no private chunk holds ${marker}`,
      ).toBe(true);
    }

    const code: string[] = [];
    const pending: Promise<void>[] = [];
    page.on("response", (response) => {
      const type = response.request().resourceType();
      if (type !== "script" && type !== "stylesheet") return;
      pending.push(
        response.text().then(
          (text) => void code.push(text),
          () => undefined,
        ),
      );
    });

    await page.goto("/workspace");
    await expect(
      page.getByRole("heading", { name: "Sign in to Emotiona" }),
    ).toBeVisible();
    await expect(page.getByLabel("Username")).toBeVisible();
    await expect(page).toHaveURL(/\/workspace$/u);
    await Promise.all(pending);
    expect(code.length).toBeGreaterThan(0);
    for (const text of code) {
      for (const marker of forbiddenMarkers) {
        expect(text).not.toContain(marker);
      }
    }

    const entry = await page.request.get(`/${studioEntry}`);
    expect(entry.status()).toBe(404);

    await signIn(page, "studio-member", "test");
    await expect(page).toHaveURL(/\/workspace$/u);
    await expect(welcome(page)).toBeVisible();
  });
});
