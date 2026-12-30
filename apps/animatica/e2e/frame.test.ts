import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

async function serveSample(page: Page) {
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(sampleRoot, "scene/scene.json"), "utf8")),
  );
  const motionSha = scene.animation?.motion ?? "";
  const motion: unknown = JSON.parse(
    readFileSync(
      resolve(sampleRoot, `scene/motion-${motionSha.slice(0, 8)}.json`),
      "utf8",
    ),
  );
  const manifest = manifestSchema.parse(
    JSON.parse(
      readFileSync(resolve(sampleRoot, "assets/manifest.json"), "utf8"),
    ),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(
      resolve(sampleRoot, "assets", entry.levels[0].file),
    );
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }

  await page.route("**/scene-store", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene,
        motion,
        motionChecksum: motionSha,
        revision: "e2e-rev",
        pictureFiles,
        title: "Starlight Meadow",
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = pictureBytes.get(id);
    if (!bytes) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });
}

for (const { width, height, rail, details } of [
  { width: 1440, height: 900, rail: 244, details: 348 },
  { width: 1024, height: 768, rail: 200, details: 320 },
]) {
  test(`the frame follows the desktop grid at ${width.toString()}px`, async ({
    page,
  }) => {
    await serveSample(page);
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      "animatica",
    );
    await expect(
      page.getByRole("heading", { name: "Starlight Meadow", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCSS("height", "48px");
    await expect(page.getByRole("banner")).toHaveCSS(
      "background-color",
      "rgb(21, 21, 20)",
    );
    await expect(
      page.getByRole("navigation", { name: "Scene elements" }),
    ).toHaveCSS("width", `${rail.toString()}px`);
    await expect(page.getByRole("complementary")).toHaveCSS(
      "width",
      `${details.toString()}px`,
    );
    await expect(page.getByRole("toolbar", { name: "Scene view" })).toHaveCSS(
      "height",
      "40px",
    );
    await expect(
      page.getByText(
        "Front to back, as in Scenaria. The artwork belongs to it.",
      ),
    ).toBeVisible();
    const stage = page.getByRole("main");
    await expect(stage).toHaveCSS(
      "width",
      `${(width - rail - details).toString()}px`,
    );
    await expect(stage).toHaveCSS("padding", "14px 16px");
    await expect(stage).toHaveCSS("background-size", "18px 18px");
    await expect(page.getByRole("region", { name: "Game moments" })).toHaveCSS(
      "height",
      "52px",
    );
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
    // Demo download meter from Slice 3 is removed in Slice 4.
    await expect(page.locator(".download-meter")).toHaveCount(0);
    if (width === 1440) {
      await expect(page.getByText("rev 1")).toBeVisible();
    } else {
      await expect(page.getByText("rev 1")).toBeHidden();
    }
  });
}

test("the phone frame stacks and the keyboard opens and closes Elements", async ({
  page,
}) => {
  await serveSample(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("banner")).toHaveCSS("height", "52px");
  const toolbar = page.getByRole("toolbar", { name: "Scene view" });
  const stage = page.getByRole("main");
  const moments = page.getByRole("region", { name: "Game moments" });
  await expect(toolbar).toHaveCSS("height", "48px");
  await expect(toolbar).toHaveCSS("position", "sticky");
  await expect(stage).toHaveCSS("top", "48px");
  // Portrait layout opens by default on a phone for scenes with a portrait layout.
  const stageHeight = await stage.evaluate(
    (el) => el.getBoundingClientRect().height,
  );
  expect(stageHeight).toBeLessThanOrEqual(844 * 0.58 + 2);
  expect(stageHeight).toBeGreaterThan(220);
  const momentsTop = await moments.evaluate((el) =>
    parseFloat(getComputedStyle(el).top),
  );
  expect(Math.abs(momentsTop - (stageHeight + 48))).toBeLessThan(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await expect(page.getByRole("button", { name: "Undo" })).toHaveCSS(
    "width",
    "32px",
  );
  await expect(page.getByRole("button", { name: "Redo" })).toHaveCSS(
    "width",
    "32px",
  );

  const elements = page.getByRole("button", { name: "Elements" });
  const rail = page.locator("#scene-elements");
  await expect(rail).toBeHidden();
  await elements.focus();
  await page.keyboard.press("Enter");
  await expect(elements).toHaveAttribute("aria-expanded", "true");
  await expect(
    rail.getByRole("heading", { name: "Scene", exact: true }),
  ).toBeVisible();
  const railBottom = await rail.evaluate(
    (item) => item.getBoundingClientRect().bottom,
  );
  expect(
    await toolbar.evaluate((item) => item.getBoundingClientRect().top),
  ).toBeCloseTo(railBottom, 1);
  await page.keyboard.press("Space");
  await expect(elements).toHaveAttribute("aria-expanded", "false");
  await expect(rail).toBeHidden();
});

test("breakpoints, fonts, titles, touch-action, rail scroll, time strip, header overflow, and moments scroll", async ({
  page,
}) => {
  await serveSample(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  // Fonts and hover titles + touch-action + --tint tokens.
  const tokens = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    return {
      mono: styles.getPropertyValue("--font-mono"),
      sans: styles.getPropertyValue("--font-sans"),
      tint: styles.getPropertyValue("--tint").trim(),
      tintSoft: styles.getPropertyValue("--tint-soft").trim(),
      tintText: styles.getPropertyValue("--tint-text").trim(),
    };
  });
  expect(tokens.mono).toContain("Cascadia Mono");
  expect(tokens.sans).toContain("Segoe UI Variable Text");
  expect(tokens.tint).not.toBe("");
  expect(tokens.tintSoft).not.toBe("");
  expect(tokens.tintText).not.toBe("");

  await expect(page.locator(".scene-chip")).toHaveAttribute(
    "title",
    "The artwork comes from this Scenaria scene",
  );
  await expect(page.getByRole("button", { name: "Undo" })).toHaveAttribute(
    "title",
    "Undo (Ctrl+Z)",
  );
  await expect(page.getByRole("button", { name: "Redo" })).toHaveAttribute(
    "title",
    "Redo (Ctrl+Shift+Z)",
  );
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCSS(
    "touch-action",
    "manipulation",
  );

  // Breakpoints: 760 (phone), 761 (narrow desktop), 1240 (narrow desktop), 1241 (wide desktop).
  for (const [width, height, sceneChipVisible, railWidth] of [
    [760, 844, false, null],
    [761, 768, false, "200px"],
    [1240, 768, false, "200px"],
    [1241, 900, true, "244px"],
  ] as const) {
    await page.setViewportSize({ width, height });
    if (sceneChipVisible) {
      await expect(page.locator(".scene-chip")).toBeVisible();
    } else {
      await expect(page.locator(".scene-chip")).toBeHidden();
    }
    if (railWidth) {
      await expect(
        page.getByRole("navigation", { name: "Scene elements" }),
      ).toHaveCSS("width", railWidth);
    } else {
      await expect(page.locator("#scene-elements")).toBeHidden();
    }
  }

  // Header controls stay inside the viewport for a 60-char name.
  const longName = "A".repeat(60);
  await page.evaluate((nextName) => {
    const h1 = document.querySelector(".game-name");
    const sceneName = document.querySelector(".scene-chip b");
    if (h1) h1.textContent = nextName;
    if (sceneName) sceneName.textContent = nextName;
  }, longName);

  for (const [width, height] of [
    [390, 844],
    [761, 768],
    [1024, 768],
    [1240, 768],
    [1241, 900],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    const bounds = await page.evaluate(() => {
      const vw = window.innerWidth;
      const ids = ['[aria-label="Undo"]', '[aria-label="Redo"]'];
      return ids.map((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { sel, ok: false, right: -1, vw };
        const r = el.getBoundingClientRect();
        return { sel, ok: r.left >= 0 && r.right <= vw, right: r.right, vw };
      });
    });
    for (const b of bounds) {
      expect(b.ok).toBe(true);
    }
  }

  // Rail scroll: heading stays fixed while .rail-list scrolls.
  await page.setViewportSize({ width: 1024, height: 768 });
  const headingBefore = await page
    .locator(".rail-heading")
    .evaluate((el) => el.getBoundingClientRect().top);
  const railMetrics = await page.evaluate(() => {
    const ul = document.querySelector(".rail-list");
    if (!ul) return null;
    for (let i = 0; i < 40; i++) {
      const li = document.createElement("li");
      li.style.height = "32px";
      li.textContent = `Extra ${i.toString()}`;
      ul.appendChild(li);
    }
    ul.scrollTop = 300;
    return {
      headingAfter: document
        .querySelector(".rail-heading")
        ?.getBoundingClientRect().top,
      scrollTop: ul.scrollTop,
    };
  });
  expect(railMetrics?.scrollTop ?? 0).toBeGreaterThan(0);
  expect(railMetrics?.headingAfter).toBe(headingBefore);

  // .time-strip:empty hides when empty, shows when populated, hides when cleared.
  const strip = page.locator(".time-strip");
  await expect(strip).toBeHidden();
  await page.evaluate(() => {
    const el = document.querySelector(".time-strip");
    if (el) el.innerHTML = "<div style='height:40px'>Time</div>";
  });
  await expect(strip).toBeVisible();
  await page.evaluate(() => {
    const el = document.querySelector(".time-strip");
    if (el) el.innerHTML = "";
  });
  await expect(strip).toBeHidden();
});

test("movement strip header lets description give way to zero before cutting name at 768, 390, and 360 px", async ({
  page,
}) => {
  await serveSample(page);
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto("/");
  await expect(page.locator(".stage-canvas canvas")).toBeVisible();

  await page.locator(".rail-row", { hasText: "Pip the fox" }).click();
  await page.locator(".clip", { hasText: "idle" }).click();
  const title = page.locator(".mov-strip .sh b");
  await expect(title).toHaveText("idle");

  for (const [width, height] of [
    [768, 900],
    [390, 844],
    [360, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    const shortMetrics = await title.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(shortMetrics.scrollWidth).toBeLessThanOrEqual(
      shortMetrics.clientWidth + 1,
    );
  }

  // Long name: at 768 px description shrinks to 0 before name is cut with ellipsis;
  // at 390 and 360 px description is hidden and long name is cut cleanly.
  await page.setViewportSize({ width: 768, height: 900 });
  const longName =
    "very long movement clip name that must truncate with ellipsis when space runs out";
  await page.locator(".panel-back").click();
  await page.getByRole("button", { name: "More for idle" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const nameInput = page.getByRole("textbox").first();
  await nameInput.fill(longName);
  await nameInput.press("Enter");
  await page.locator(".clip", { hasText: longName }).click();
  await expect(title).toHaveText(longName);

  for (const [width, height] of [
    [768, 900],
    [390, 844],
    [360, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    const metrics = await page.evaluate(() => {
      const b = document.querySelector(".mov-strip .sh b");
      const o = document.querySelector(".mov-strip .sh .opt");
      return {
        bScroll: b?.scrollWidth ?? 0,
        bClient: b?.clientWidth ?? 0,
        oClient: o?.clientWidth ?? 0,
      };
    });
    expect(metrics.oClient).toBe(0);
    expect(metrics.bScroll).toBeGreaterThan(metrics.bClient);
  }
});

test("Item I: Elements on a phone opens with its first row under the top bar and restores scroll on close without choice", async ({
  browser,
}) => {
  for (const [width, height] of [
    [390, 844],
    [360, 640],
  ] as const) {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
    });
    const page = await context.newPage();
    try {
      await serveSample(page);
      await page.goto("/");
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();

      const elementsBtn = page.locator(".elements-toggle");
      const rail = page.locator(".scene-rail");
      const firstRow = page.locator(".scene-rail .rail-row").first();

      // 1. Not scrolled (scrollY === 0)
      await elementsBtn.tap();
      await expect(rail).toHaveAttribute("data-open", "true");
      await page.waitForTimeout(50);
      const unScrolledPos = await page.evaluate(() => {
        const barEl = document.querySelector(".top-bar");
        const rowEl = document.querySelector(".scene-rail .rail-row");
        if (!barEl || !rowEl) throw new Error("Missing top-bar or rail-row");
        return {
          barHeight: barEl.getBoundingClientRect().height,
          rowTop: rowEl.getBoundingClientRect().top,
        };
      });
      expect(
        Math.abs(unScrolledPos.rowTop - unScrolledPos.barHeight),
      ).toBeLessThanOrEqual(2);

      await elementsBtn.tap();
      await expect(rail).toHaveAttribute("data-open", "false");
      expect(await page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(2);

      // 2. Scrolled down
      await page.evaluate(() => {
        window.scrollTo(0, 220);
      });
      const scrollBefore = await page.evaluate(() => window.scrollY);
      expect(scrollBefore).toBeGreaterThan(100);

      await elementsBtn.tap();
      await expect(rail).toHaveAttribute("data-open", "true");
      await page.waitForTimeout(50);
      const scrolledPos = await page.evaluate(() => {
        const barEl = document.querySelector(".top-bar");
        const rowEl = document.querySelector(".scene-rail .rail-row");
        if (!barEl || !rowEl) throw new Error("Missing top-bar or rail-row");
        return {
          barHeight: barEl.getBoundingClientRect().height,
          rowTop: rowEl.getBoundingClientRect().top,
        };
      });
      expect(
        Math.abs(scrolledPos.rowTop - scrolledPos.barHeight),
      ).toBeLessThanOrEqual(2);

      // Closing without a choice restores scroll position
      await elementsBtn.tap();
      await expect(rail).toHaveAttribute("data-open", "false");
      const scrollAfterClose = await page.evaluate(() => window.scrollY);
      expect(Math.abs(scrollAfterClose - scrollBefore)).toBeLessThanOrEqual(2);

      // Choosing an element closes rail and selects the element
      await elementsBtn.tap();
      await expect(rail).toHaveAttribute("data-open", "true");
      await firstRow.tap();
      await expect(rail).toHaveAttribute("data-open", "false");
      await expect(page.locator(".studio-frame")).toHaveClass(/has-selection/);
    } finally {
      await context.close();
    }
  }
});
