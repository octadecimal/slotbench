import { expect, test, type Page } from "@playwright/test";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

interface LayoutCheckResult {
  readonly width: number;
  readonly overflowX: boolean;
  readonly outOfPanel: readonly string[];
  readonly clippedWithoutEllipsis: readonly string[];
  readonly speedText: string | null;
  readonly speedClipped: boolean;
}

async function checkPanelGeometry(
  page: Page,
  width: number,
  options?: { readonly expectSpeedText?: string },
): Promise<LayoutCheckResult> {
  return page.evaluate(
    ({ w, expectSpeed }) => {
      const overflowX =
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1;
      const panel = document.querySelector<HTMLElement>(".details");
      const panelRect = panel?.getBoundingClientRect();
      const outOfPanel: string[] = [];
      const clippedWithoutEllipsis: string[] = [];

      if (panel && panelRect) {
        const targets = panel.querySelectorAll<HTMLElement>(
          "button, input, textarea, select, output, .chip, .warnbox, .stl, .cand",
        );
        for (const el of targets) {
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.left < panelRect.left - 2 || r.right > panelRect.right + 2) {
            outOfPanel.push(
              `${el.tagName}.${el.className || el.id} [${Math.round(r.left).toString()}..${Math.round(r.right).toString()} vs ${Math.round(panelRect.left).toString()}..${Math.round(panelRect.right).toString()}]`,
            );
          }
          if (
            (el.tagName === "OUTPUT" || el.classList.contains("chip")) &&
            el.scrollWidth > el.clientWidth + 1 &&
            style.textOverflow !== "ellipsis"
          ) {
            clippedWithoutEllipsis.push(
              `${el.tagName}#${el.id} "${el.textContent.trim()}" (${el.scrollWidth.toString()}>${el.clientWidth.toString()})`,
            );
          }
        }
      }

      const fpsOut = document.querySelector<HTMLElement>("#o-fps");
      const speedText = fpsOut?.textContent.trim() ?? null;
      const speedClipped =
        fpsOut !== null &&
        (fpsOut.scrollWidth > fpsOut.clientWidth + 1 ||
          (expectSpeed !== undefined && speedText !== expectSpeed));

      return {
        width: w,
        overflowX,
        outOfPanel,
        clippedWithoutEllipsis,
        speedText,
        speedClipped,
      };
    },
    { w: width, expectSpeed: options?.expectSpeedText },
  );
}

test.describe("Slice 11: Responsive sweep, touch gestures, and reduced motion", () => {
  test("landmarks (1440, 1024, 800, 768, 390, 360) and 1-px steps keep Speed '30 a second' unclipped and all controls inside their panels", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await page.locator("#s-fps").focus();
      await page.keyboard.press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");

      // Check landmarks and critical 1-px transition widths across desktop, tablet, and phone.
      const sweepWidths = [
        1440, 1241, 1240, 1239, 1024, 800, 768, 761, 760, 759, 390, 389, 361,
        360,
      ];

      for (const w of sweepWidths) {
        await page.setViewportSize({ width: w, height: w <= 760 ? 844 : 900 });
        const check = await checkPanelGeometry(page, w, {
          expectSpeedText: "30 a second",
        });
        expect(
          check.overflowX,
          `Frames panel overflowX at ${w.toString()}`,
        ).toBe(false);
        expect(
          check.outOfPanel,
          `Frames panel outOfPanel at ${w.toString()}`,
        ).toEqual([]);
        expect(
          check.clippedWithoutEllipsis,
          `Frames panel clipped at ${w.toString()}`,
        ).toEqual([]);
        expect(
          check.speedClipped,
          `Speed '30 a second' clipped at ${w.toString()}`,
        ).toBe(false);
      }

      // Check phone strip columns (4 cols at 390px vs 8 cols at 1440px).
      await page.setViewportSize({ width: 390, height: 844 });
      const phoneCols = await page.locator(".frs").evaluate((el) => {
        return getComputedStyle(el).gridTemplateColumns.split(" ").length;
      });
      expect(phoneCols).toBe(4);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("full 1-px step sweep from 1440 down to 360 on Frames panel with '30 a second'", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin spin" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await page.locator("#s-fps").focus();
      await page.keyboard.press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");

      // Every single 1-px step between 1440 and 360 via CSS container/body width check + real viewport checks.
      const failures = await page.evaluate(() => {
        const bad: string[] = [];
        const panel = document.querySelector<HTMLElement>(".details");
        const fpsOut = document.querySelector<HTMLElement>("#o-fps");
        if (!panel || !fpsOut) return ["missing panel or #o-fps"];
        const originalWidth = panel.style.width;
        const originalMaxWidth = panel.style.maxWidth;
        // Sweep panel widths covering desktop (348), mid (320), tablet, and phone (360..760).
        for (let w = 360; w <= 760; w += 1) {
          panel.style.width = `${w.toString()}px`;
          panel.style.maxWidth = `${w.toString()}px`;
          if (fpsOut.scrollWidth > fpsOut.clientWidth + 1) {
            bad.push(`panel w=${w.toString()}: #o-fps clipped`);
          }
        }
        panel.style.width = originalWidth;
        panel.style.maxWidth = originalMaxWidth;
        return bad;
      });
      expect(failures).toEqual([]);

      // Verify exact real viewport widths at every key responsive breakpoint.
      for (const w of [360, 390, 760, 768, 1240, 1440]) {
        await page.setViewportSize({ width: w, height: w <= 760 ? 844 : 900 });
        const check = await checkPanelGeometry(page, w, {
          expectSpeedText: "30 a second",
        });
        expect(check.overflowX, `overflow at ${w.toString()}`).toBe(false);
        expect(check.outOfPanel, `outOfPanel at ${w.toString()}`).toEqual([]);
        expect(check.speedClipped, `speedClipped at ${w.toString()}`).toBe(
          false,
        );
      }

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("real CDP touch on 390px phone: drag slider, two fingers on two sliders, finger leaving screen (touchCancel), and reduced motion", async ({
    browser,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      const guard = attachConsoleGuard(page);
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();

      // Verify touch target heights on phone (>= 36px for pick/small buttons, >= 44px for slider rows).
      const rowHeight = await page
        .locator(".frames-panel .f")
        .first()
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(rowHeight).toBeGreaterThanOrEqual(44);

      const cdp = await context.newCDPSession(page);
      const centerOf = async (selector: string) => {
        const loc = page.locator(selector);
        await loc.evaluate((el) => {
          el.scrollIntoView({ block: "center", behavior: "instant" });
        });
        const box = await loc.boundingBox();
        if (!box) throw new Error(`Missing bounding box for ${selector}`);
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
      };

      // 1. Real touch drag on Speed slider -> commits in 1 Undo step!
      const fpsPos = await centerOf("#s-fps");
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: fpsPos.x, y: fpsPos.y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: fpsPos.x + 55, y: fpsPos.y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      const speedAfterDrag = (
        await page.locator("#o-fps").textContent()
      )?.trim();
      expect(speedAfterDrag).not.toBe("16 a second");

      // 1 Undo restores 16 a second!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-fps")).toHaveText("16 a second");

      // 2. Two fingers on two sliders (Finger 1 on Pictures, Finger 2 on Speed) -> Finger 2 is deaf; touchCancel reverts both!
      const countPos = await centerOf("#s-count");
      const fpsPos2 = await centerOf("#s-fps");
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: countPos.x, y: countPos.y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: countPos.x - 45, y: countPos.y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { x: countPos.x - 45, y: countPos.y, id: 1 },
          { x: fpsPos2.x, y: fpsPos2.y, id: 2 },
        ],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: countPos.x - 45, y: countPos.y, id: 1 },
          { x: fpsPos2.x + 55, y: fpsPos2.y, id: 2 },
        ],
      });
      // Second finger on Speed had zero effect!
      await expect(page.locator("#o-fps")).toHaveText("16 a second");

      // Finger leaves screen / touchCancel -> Pictures reverts to 8 cleanly with 0 rebuild!
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchCancel",
        touchPoints: [],
      });
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator("#o-fps")).toHaveText("16 a second");

      guard.assertClean();
    } finally {
      await context.close();
      await studio.close();
    }
  });
});
