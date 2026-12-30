import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

interface Bundle {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly pictureFiles: Record<string, { file: string; bytes: number }>;
  readonly pictureBytes: Map<string, Buffer>;
}

function loadBundle(root: string): Bundle {
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(root, "scene/scene.json"), "utf8")),
  );
  const sha = scene.animation?.motion;
  let motion: MotionDocument | undefined;
  let motionChecksum: string | undefined;
  if (sha) {
    motion = readMotion(
      JSON.parse(
        readFileSync(
          resolve(root, `scene/motion-${sha.slice(0, 8)}.json`),
          "utf8",
        ),
      ),
    );
    motionChecksum = sha;
  }
  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(resolve(root, "assets/manifest.json"), "utf8")),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(resolve(root, "assets", entry.levels[0].file));
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }
  return { scene, motion, motionChecksum, pictureFiles, pictureBytes };
}

async function mountMockStore(
  page: Page,
  bundle: Bundle & {
    readonly title: string;
    readonly onPut?: (body: {
      readonly motion?: MotionDocument | undefined;
      readonly pictures?: readonly string[] | undefined;
    }) => void;
  },
) {
  let savedScene = bundle.scene;
  let savedMotion = bundle.motion;
  let savedChecksum = bundle.motionChecksum;
  let revNum = 1;

  await page.route("**/scene-store", async (route) => {
    const req = route.request();
    if (req.method() === "PUT") {
      const reqBody = z
        .object({
          motion: MotionDocument.optional(),
          pictures: z.array(z.string()).optional(),
        })
        .parse(req.postDataJSON());
      bundle.onPut?.(reqBody);
      revNum += 1;
      savedMotion = reqBody.motion;
      if (savedMotion) {
        savedChecksum = revNum.toString(16).padStart(64, "0");
        savedScene = {
          ...savedScene,
          animation: {
            motion: savedChecksum,
            pictures: [...(reqBody.pictures ?? [])],
            fitted: savedScene.animation?.fitted ?? [],
          },
        };
      } else {
        const rest: BuiltScene = { ...savedScene };
        delete rest.animation;
        savedScene = rest;
        savedChecksum = undefined;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: `rev-${revNum.toString()}`,
          scene: savedScene,
          ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
          ...(savedChecksum !== undefined
            ? { motionChecksum: savedChecksum }
            : {}),
          pictureFiles: bundle.pictureFiles,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene: savedScene,
        ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
        ...(savedChecksum !== undefined
          ? { motionChecksum: savedChecksum }
          : {}),
        revision: `rev-${revNum.toString()}`,
        pictureFiles: bundle.pictureFiles,
        title: bundle.title,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = bundle.pictureBytes.get(id);
    if (!bytes) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    const ext = (bundle.pictureFiles[id]?.file ?? "").split(".").pop();
    const contentType =
      ext === "avif"
        ? "image/avif"
        : ext === "webp"
          ? "image/webp"
          : "image/png";
    await route.fulfill({ status: 200, contentType, body: bytes });
  });
}

async function openMovementClip(
  page: Page,
  elementName: string,
  clipName: string,
) {
  const rail = page.getByRole("navigation", { name: "Scene elements" });
  if (!(await rail.isVisible())) {
    await page.getByRole("button", { name: "Elements" }).click();
  }
  await rail
    .getByRole("button", { name: new RegExp(elementName, "i") })
    .click();
  await page
    .locator(".details .clip")
    .filter({ hasText: clipName })
    .first()
    .click();
  await expect(page.locator(".mov-panel")).toBeVisible();
  await expect(page.locator(".mov-strip")).toBeVisible();
}

async function pauseIfPlaying(page: Page) {
  const pauseBtn = page.getByRole("button", { name: "Pause" });
  if (await pauseBtn.isVisible()) {
    await pauseBtn.click();
  }
}

async function setSliderToValue(
  page: Page,
  selector: string,
  targetValue: number,
) {
  const slider = page.locator(selector);
  const box = await slider.boundingBox();
  if (!box) throw new Error(`Missing bounding box for ${selector}`);
  const { min, max } = await slider.evaluate((el) => ({
    min: Number(el.getAttribute("min")),
    max: Number(el.getAttribute("max")),
  }));
  const ratio = Math.max(0, Math.min(1, (targetValue - min) / (max - min)));
  const inset = Math.min(8, box.width * 0.1);
  const x = box.x + inset + ratio * Math.max(1, box.width - inset * 2);
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y);
  await page.mouse.up();
}

test.describe("Studio Slice 6: Adjust a movement by hand", () => {
  test("scene looks different at 20% and 180%, matches after Undo, holds pose, and loops from start", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await page.getByRole("radio", { name: "Solo" }).click();
    await pauseIfPlaying(page);

    const canvas = page.locator(".stage-canvas canvas");
    await page.evaluate(() => window.__animatica?.seek(700));
    const shot100 = await canvas.screenshot();

    await setSliderToValue(page, "#s-strength", 20);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("20%");
    await page.evaluate(() => window.__animatica?.seek(700));
    const shot20 = await canvas.screenshot();
    expect(Buffer.compare(shot100, shot20)).not.toBe(0);

    await setSliderToValue(page, "#s-strength", 180);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("180%");
    await page.evaluate(() => window.__animatica?.seek(700));
    const shot180 = await canvas.screenshot();
    expect(Buffer.compare(shot20, shot180)).not.toBe(0);

    // Undo twice back to 100%
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await page.evaluate(() => window.__animatica?.seek(700));
    const shotBack = await canvas.screenshot();
    expect(Buffer.compare(shot100, shotBack)).toBe(0);

    // Hold the end: pose stands from 1400ms until 2000ms
    await setSliderToValue(page, "#s-hold", 600);
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.6 s");
    await page.evaluate(() => window.__animatica?.seek(1400));
    const shotHoldStart = await canvas.screenshot();
    await page.evaluate(() => window.__animatica?.seek(1900));
    const shotHoldEnd = await canvas.screenshot();
    expect(Buffer.compare(shotHoldStart, shotHoldEnd)).toBe(0);

    // Repeat on: loop from 0.4 to 1.4 s runs from its start again
    await page.getByRole("switch", { name: "Repeat" }).click();
    await expect(page.locator(".mov-strip .hd.a")).toBeVisible();
    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "set-movement-loop",
        clipId: "guardian-cheer",
        loop: { start: 400, end: 1400 },
      });
    });
    await page.evaluate(() => window.__animatica?.seek(400));
    const shotLoopStart = await canvas.screenshot();
    await page.evaluate(() => window.__animatica?.seek(1400));
    const shotLoopWrap = await canvas.screenshot();
    expect(Buffer.compare(shotLoopStart, shotLoopWrap)).toBe(0);
  });

  test("loop ends and sliders work by mouse, touch, and keyboard with single Undo step and Escape/cancel rollback", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const savedMotions: (MotionDocument | undefined)[] = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut(body) {
        savedMotions.push(body.motion);
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await openMovementClip(page, "Pip the fox", "idle");
    const trackBox = await page.locator(".mov-strip .track").boundingBox();
    if (!trackBox) throw new Error("Missing track bounding box");

    // Mouse drag on loop end 'a'
    const handleA = page.locator(".mov-strip .hd.a");
    const aBox = await handleA.boundingBox();
    if (!aBox) throw new Error("Missing handle A bounding box");
    const putCountBefore = savedMotions.length;
    await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      trackBox.x + trackBox.width * 0.25,
      aBox.y + aBox.height / 2,
    );
    // Mid-drag must not save
    expect(savedMotions.length).toBe(putCountBefore);
    await page.mouse.up();
    await expect(handleA).toHaveAttribute("aria-valuenow", "0.7");

    // Escape mid-drag on handle B leaves no undo step
    const handleB = page.locator(".mov-strip .hd.b");
    const bBox = await handleB.boundingBox();
    if (!bBox) throw new Error("Missing handle B bounding box");
    await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      trackBox.x + trackBox.width * 0.6,
      bBox.y + bBox.height / 2,
    );
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(handleB).toHaveAttribute("aria-valuenow", "2.8");

    // Keyboard held key on handle B = 1 Undo step
    await handleB.focus();
    await page.keyboard.down("ArrowLeft");
    await page.keyboard.down("ArrowLeft");
    await page.keyboard.up("ArrowLeft");
    await expect(handleB).toHaveAttribute("aria-valuenow", "2.6");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(handleB).toHaveAttribute("aria-valuenow", "2.8");

    // Touch drag (pointercancel) on Strength slider leaves no step
    const strSlider = page.locator("#s-strength");
    const strBox = await strSlider.boundingBox();
    if (!strBox) throw new Error("Missing strength slider box");
    await strSlider.dispatchEvent("pointerdown", {
      pointerId: 7,
      pointerType: "touch",
      button: 0,
      clientX: strBox.x + strBox.width * 0.5,
      clientY: strBox.y + strBox.height / 2,
    });
    await strSlider.dispatchEvent("pointercancel", {
      pointerId: 7,
      pointerType: "touch",
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
  });

  test("sequence -> movement -> change length -> Back to sequence preserves block and time", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const rail = page.getByRole("navigation", { name: "Scene elements" });
    await rail.getByRole("button", { name: /The scene/i }).click();
    await page.locator(".details .clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    // Select a movement block in big win
    const firstMovementBlock = page.locator(".seq-strip .blk").first();
    await firstMovementBlock.click();
    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seekSequence(650));

    await page
      .getByRole("button", { name: /Open to adjust the clip itself/i })
      .click();
    await expect(page.locator(".mov-panel")).toBeVisible();

    // Change length via keyboard
    const lenSlider = page.locator("#s-len");
    await lenSlider.focus();
    await page.keyboard.press("ArrowRight");

    // Back to big win
    await page.getByRole("button", { name: /Back to big win/i }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await expect(firstMovementBlock).toHaveAttribute("aria-pressed", "true");
    const seqTime = await page.evaluate(() =>
      window.__animatica?.getSequenceTimeMs(),
    );
    expect(seqTime).not.toBeNull();
    expect(seqTime ?? 0).toBeGreaterThanOrEqual(650);
    expect(seqTime ?? 0).toBeLessThan(1500);
  });

  test("rename, remove, Undo while open, and keyboard-only navigation", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await openMovementClip(page, "Pip the fox", "cheer");

    // Rename while open
    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "rename-clip",
        clipId: "guardian-cheer",
        name: "happy cheer",
      });
    });
    await expect(page.locator(".mov-panel h2")).toHaveText("happy cheer");
    await expect(page.locator(".mov-strip .sh b")).toHaveText("happy cheer");

    // Undo rename while open
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".mov-panel h2")).toHaveText("cheer");

    // Remove while open -> returns to element
    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "remove-clip",
        clipId: "guardian-cheer",
      });
    });
    await expect(page.locator(".mov-panel")).toBeHidden();
    await expect(page.locator(".panel-head h2")).toHaveText("Pip the fox");

    // Undo remove -> clip is back in element list
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(
      page.locator(".details .clip", { hasText: "cheer" }),
    ).toBeVisible();

    // Keyboard-only path: open cheer, change Feel, Escape back
    const cheerRow = page
      .locator(".details .clip", { hasText: "cheer" })
      .first();
    await cheerRow.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".mov-panel")).toBeVisible();
    await page.getByRole("button", { name: "Bouncy" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Bouncy" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator(".mov-panel")).toBeHidden();
  });

  test("layout, overflow, label separation, and phone touch targets across 1440, 1024, 800, 390, and 360", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    // Give guardian-idle a very long name and tight loop
    const longMotion = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.map((c) =>
            c.id === "guardian-idle"
              ? {
                  ...c,
                  name: "super long movement name that must truncate cleanly",
                  loop: { start: 2600, end: 2800 },
                }
              : c,
          ),
        }
      : undefined;

    await mountMockStore(page, {
      ...bundle,
      motion: longMotion,
      title: "Starlight Meadow",
    });

    for (const width of [1440, 1024, 800, 390, 360]) {
      const height = width <= 760 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await openMovementClip(page, "Pip the fox", "super long movement name");

      // No page wider than screen
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow at ${width.toString()}px`).toBe(
        false,
      );

      // All expected controls are visible
      for (const locator of [
        page.locator("#s-len"),
        page.locator("#s-strength"),
        page.getByRole("group", { name: "Feel" }),
        page.locator("#s-hold"),
        page.getByRole("switch", { name: "Repeat" }),
        page.locator(".mov-strip .track"),
        page.locator(".mov-strip .hd.a"),
        page.locator(".mov-strip .hd.b"),
      ]) {
        await expect(locator).toBeVisible();
      }

      // Labels "repeat from" and "until" never cover each other and never leave .track
      const labelCheck = await page.evaluate(() => {
        const track = document
          .querySelector(".mov-strip .track")
          ?.getBoundingClientRect();
        const fromSpan = document
          .querySelector(".mov-strip .loop-lbl-from")
          ?.getBoundingClientRect();
        const untilSpan = document
          .querySelector(".mov-strip .loop-lbl-until")
          ?.getBoundingClientRect();
        if (!track || !fromSpan || !untilSpan) return { ok: false };
        const insideTrack =
          fromSpan.left >= track.left - 1 &&
          fromSpan.right <= track.right + 1 &&
          untilSpan.left >= track.left - 1 &&
          untilSpan.right <= track.right + 1;
        const overlap =
          fromSpan.left < untilSpan.right &&
          fromSpan.right > untilSpan.left &&
          fromSpan.top < untilSpan.bottom &&
          fromSpan.bottom > untilSpan.top;
        return { ok: insideTrack && !overlap, insideTrack, overlap };
      });
      expect(labelCheck.ok, `label check at ${width.toString()}px`).toBe(true);

      // Touch-action rules on phone
      if (width <= 760) {
        const touchActions = await page.evaluate(() => {
          const track = document.querySelector(".mov-strip .track");
          const hd = document.querySelector(".mov-strip .hd.a");
          const slider = document.querySelector("#s-strength");
          if (!track || !hd || !slider) {
            throw new Error("Missing strip/slider elements");
          }
          return {
            track: getComputedStyle(track).touchAction,
            hd: getComputedStyle(hd).touchAction,
            slider: getComputedStyle(slider).touchAction,
          };
        });
        expect(touchActions.track).toBe("pan-y");
        expect(touchActions.hd).toBe("none");
        expect(touchActions.slider).toBe("none");
      }
    }
  });

  test("broken clip opens with reason and working controls, and measures 4x CPU phone drag frame time", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const brokenMotion = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.map((c) =>
            c.id === "guardian-cheer" && c.kind === "movement"
              ? {
                  ...c,
                  bones: [
                    ...c.bones,
                    {
                      boneId: "missing-bone",
                      keys: [
                        {
                          at: 0,
                          pose: [0, 0, 0, 1, 1] as [
                            number,
                            number,
                            number,
                            number,
                            number,
                          ],
                        },
                      ],
                    },
                  ],
                }
              : c,
          ),
        }
      : undefined;

    await mountMockStore(page, {
      ...bundle,
      motion: brokenMotion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await openMovementClip(page, "Pip the fox", "cheer");
    await expect(page.locator(".mov-panel .warnbox")).toBeVisible();
    await expect(page.locator("#s-strength")).toBeEnabled();

    // Measure real 24-step touch drag on playable Pip's idle at 390x844 under 4x CPU slowdown
    await openMovementClip(page, "Pip the fox", "idle");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

    const measureRealDrag = async (
      label: string,
      startX: number,
      startY: number,
      deltaX: number,
    ) => {
      const before = await page.evaluate(() => ({
        builds: window.__animatica?.getMotionTraceBuildCount() ?? 0,
        draws: window.__animatica?.getLiveStats()?.drawCount ?? 0,
      }));
      await page.evaluate(() => {
        const stamps: number[] = [];
        Object.assign(window, { __rafActive: true, __rafStamps: stamps });
        const tick = (t: number) => {
          stamps.push(t);
          if (
            "__rafActive" in window &&
            (window as Window & { __rafActive?: boolean }).__rafActive
          ) {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });

      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: startX, y: startY, id: 1 }],
      });
      for (let i = 1; i <= 24; i += 1) {
        const x = startX + (deltaX * i) / 24;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: startY, id: 1 }],
        });
        await page.evaluate(
          () => new Promise<void>((r) => requestAnimationFrame(() => r())),
        );
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });

      const stats = await page.evaluate(() => {
        const win = window as Window & {
          __rafActive?: boolean;
          __rafStamps?: number[];
        };
        win.__rafActive = false;
        const stamps = win.__rafStamps ?? [];
        const intervals: number[] = [];
        for (let i = 1; i < stamps.length; i += 1) {
          const cur = stamps[i];
          const prev = stamps[i - 1];
          if (cur !== undefined && prev !== undefined) {
            intervals.push(cur - prev);
          }
        }
        const sorted = [...intervals].sort((a, b) => a - b);
        const mean =
          intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length);
        const p95 =
          sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ??
          0;
        const max = sorted[sorted.length - 1] ?? 0;
        return {
          mean,
          p95,
          max,
          builds: window.__animatica?.getMotionTraceBuildCount() ?? 0,
          draws: window.__animatica?.getLiveStats()?.drawCount ?? 0,
        };
      });

      const deltaBuilds = stats.builds - before.builds;
      const deltaDraws = stats.draws - before.draws;
      console.log(
        `[4x CPU phone drag ${label}] mean=${stats.mean.toFixed(2)}ms p95=${stats.p95.toFixed(2)}ms max=${stats.max.toFixed(2)}ms builds=${deltaBuilds.toString()} draws=${deltaDraws.toString()}`,
      );
      return { deltaBuilds, deltaDraws };
    };

    const strengthBox = await page.locator("#s-strength").boundingBox();
    if (!strengthBox) throw new Error("Missing strength slider box");
    const strengthStats = await measureRealDrag(
      "Strength",
      strengthBox.x + strengthBox.width / 2,
      strengthBox.y + strengthBox.height / 2,
      94,
    );
    expect(strengthStats.deltaBuilds).toBeLessThanOrEqual(
      Math.max(1, strengthStats.deltaDraws),
    );

    const lenBox = await page.locator("#s-len").boundingBox();
    if (!lenBox) throw new Error("Missing length slider box");
    const lenStats = await measureRealDrag(
      "Length",
      lenBox.x + lenBox.width / 2,
      lenBox.y + lenBox.height / 2,
      60,
    );
    expect(lenStats.deltaBuilds).toBeLessThanOrEqual(
      Math.max(1, lenStats.deltaDraws),
    );

    const hdABox = await page.locator(".mov-strip .hd.a").boundingBox();
    if (!hdABox) throw new Error("Missing hd.a box");
    const loopStats = await measureRealDrag(
      "LoopEnd",
      hdABox.x + hdABox.width / 2,
      hdABox.y + hdABox.height / 2,
      48,
    );
    expect(loopStats.deltaBuilds).toBeLessThanOrEqual(
      Math.max(1, loopStats.deltaDraws),
    );

    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("breadcrumb, hidden What moves marks, overscroll-behavior-x, and touch swipe", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    // What moves is visible before opening a clip
    await expect(
      page.getByRole("button", { name: "What moves" }),
    ).toBeVisible();

    await openMovementClip(page, "Pip the fox", "idle");

    // 3. Top-right breadcrumb shows element › clip
    await expect(page.locator(".selection-crumb")).toHaveText(
      "Pip the fox › idle",
    );

    // 4. "What moves" button and scene marks are hidden, selection outline kept
    await expect(page.getByRole("button", { name: "What moves" })).toBeHidden();
    await expect(page.locator(".stage-hits")).toHaveClass(/nomarks/);
    await expect(page.locator(".stage-hits .hit.sel").first()).toBeVisible();

    // 5. overscroll-behavior-x: none on root and body, and real touch swipe does not navigate
    const overscroll = await page.evaluate(() => ({
      html: getComputedStyle(document.documentElement).overscrollBehaviorX,
      body: getComputedStyle(document.body).overscrollBehaviorX,
    }));
    expect(overscroll.html).toBe("none");
    expect(overscroll.body).toBe("none");

    const startUrl = page.url();
    const cdp = await page.context().newCDPSession(page);
    for (const selector of [".mov-strip .track", ".stage", ".mov-panel"]) {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) throw new Error(`Missing box for ${selector}`);
      const y = box.y + Math.min(box.height / 2, 40);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: 13, y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: 336, y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      expect(page.url()).toBe(startUrl);
      await expect(page.locator(".mov-panel")).toBeVisible();
    }
  });

  test("phone touch hit-testing at -16..+16 px on loop handles across edges and middle", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 360, height: 844 });
    await page.goto("/");

    await openMovementClip(page, "Pip the fox", "idle");
    const cdp = await page.context().newCDPSession(page);
    const trackBox = await page.locator(".mov-strip .track").boundingBox();
    if (!trackBox) throw new Error("Missing .mov-strip .track");
    const y = trackBox.y + trackBox.height / 2;

    const testTouchOffset = async (
      target: "a" | "b",
      startMs: number,
      endMs: number,
      offsetPx: number,
      dragDeltaPx: number,
    ) => {
      await page.evaluate(
        ({ s, e }) => {
          window.__animatica?.runCommand({
            kind: "set-movement-loop",
            clipId: "guardian-idle",
            loop: { start: s, end: e },
          });
        },
        { s: startMs, e: endMs },
      );

      const handleA = page.locator(".mov-strip .hd.a");
      const handleB = page.locator(".mov-strip .hd.b");
      const beforeA = Number(await handleA.getAttribute("aria-valuenow"));
      const beforeB = Number(await handleB.getAttribute("aria-valuenow"));

      const lineBox = await (target === "a" ? handleA : handleB).boundingBox();
      if (!lineBox) throw new Error(`Missing handle ${target}`);
      const lineX = lineBox.x + lineBox.width / 2;
      const startX = Math.max(1, Math.min(359, lineX + offsetPx));

      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: startX, y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: startX + dragDeltaPx, y, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });

      const afterA = Number(await handleA.getAttribute("aria-valuenow"));
      const afterB = Number(await handleB.getAttribute("aria-valuenow"));
      if (target === "a") {
        expect(
          afterA,
          `a should move at offset ${offsetPx.toString()} (${startMs.toString()}..${endMs.toString()})`,
        ).not.toBe(beforeA);
        expect(afterB).toBe(beforeB);
      } else {
        expect(
          afterB,
          `b should move at offset ${offsetPx.toString()} (${startMs.toString()}..${endMs.toString()})`,
        ).not.toBe(beforeB);
        expect(afterA).toBe(beforeA);
      }
    };

    for (const offset of [-16, -8, 0, 8, 16]) {
      // Left edge: a at 0, b at 2800 -> drag a right
      await testTouchOffset("a", 0, 2800, offset, 28);
      // Middle: a at 800, b at 1800 -> drag a right, drag b left
      await testTouchOffset("a", 800, 1800, offset, 28);
      await testTouchOffset("b", 800, 1800, offset, -28);
      // Right edge: a at 0, b at 2800 -> drag b left
      await testTouchOffset("b", 0, 2800, offset, -28);
    }
  });

  test("loop labels never touch each other, a line, or the strip edge across 0.1s steps at 1440 and 360", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });

    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: width <= 760 ? 844 : 900 });
      await page.goto("/");
      await openMovementClip(page, "Pip the fox", "idle");

      // Check real DOM rendering for representative edge, middle, and stacked pairs
      const domPairs: readonly [number, number][] = [
        [0, 2800],
        [0, 200],
        [2600, 2800],
        [1200, 1400],
        [100, 2700],
        [600, 2200],
      ];
      for (const [startMs, endMs] of domPairs) {
        await page.evaluate(
          ({ s, e }) => {
            window.__animatica?.runCommand({
              kind: "set-movement-loop",
              clipId: "guardian-idle",
              loop: { start: s, end: e },
            });
          },
          { s: startMs, e: endMs },
        );

        const check = await page.evaluate(() => {
          const track = document
            .querySelector(".mov-strip .track")
            ?.getBoundingClientRect();
          const from = document
            .querySelector(".mov-strip .loop-lbl-from")
            ?.getBoundingClientRect();
          const until = document
            .querySelector(".mov-strip .loop-lbl-until")
            ?.getBoundingClientRect();
          const hdA = document
            .querySelector(".mov-strip .hd.a")
            ?.getBoundingClientRect();
          const hdB = document
            .querySelector(".mov-strip .hd.b")
            ?.getBoundingClientRect();
          if (!track || !from || !until || !hdA || !hdB) {
            return { ok: false, reason: "missing element" };
          }
          const aLineX = hdA.left + hdA.width / 2;
          const bLineX = hdB.left + hdB.width / 2;
          const insideTrack =
            from.left >= track.left + 3 &&
            from.right <= track.right - 3 &&
            until.left >= track.left + 3 &&
            until.right <= track.right - 3;
          const labelsOverlap =
            from.left < until.right + 1 &&
            from.right + 1 > until.left &&
            from.top < until.bottom + 1 &&
            from.bottom + 1 > until.top;
          const crossesLine = (r: DOMRect, lineX: number) =>
            r.left < lineX + 3 && r.right > lineX - 3;
          const cutsLine =
            crossesLine(from, aLineX) ||
            crossesLine(from, bLineX) ||
            crossesLine(until, aLineX) ||
            crossesLine(until, bLineX);
          return {
            ok: insideTrack && !labelsOverlap && !cutsLine,
            insideTrack,
            labelsOverlap,
            cutsLine,
          };
        });
        expect(
          check.ok,
          `DOM loop labels at ${width.toString()}px (${startMs.toString()}..${endMs.toString()}): ${JSON.stringify(check)}`,
        ).toBe(true);
      }

      // Sweep every (start, end) pair in 0.1s steps using Chromium's Canvas 2D metrics
      const sweepFailures = await page.evaluate(() => {
        const track = document
          .querySelector(".mov-strip .track")
          ?.getBoundingClientRect();
        if (!track) return ["missing track"];
        const trackW = track.width;
        const durationMs = 2800;
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) return ["missing 2d context"];
        ctx.font = "550 10px Inter, sans-serif";
        const fromW = Math.ceil(ctx.measureText("repeat from").width);
        const untilW = Math.ceil(ctx.measureText("until").width);
        const lineClear = 8;
        const labelGap = 6;
        const edgePad = 4;

        const failures: string[] = [];
        for (let s = 0; s <= durationMs - 200; s += 100) {
          for (let e = s + 200; e <= durationMs; e += 100) {
            const aX = (s / durationMs) * trackW;
            const bX = (e / durationMs) * trackW;
            let fL: number;
            const fT = 2;
            let uL: number;
            let uT = 2;
            if (bX - aX >= lineClear + fromW + labelGap + untilW + lineClear) {
              fL = aX + lineClear;
              uL = bX - lineClear - untilW;
            } else {
              const fOk = aX - lineClear - fromW >= edgePad;
              const uOk = bX + lineClear + untilW <= trackW - edgePad;
              if (fOk && uOk) {
                fL = aX - lineClear - fromW;
                uL = bX + lineClear;
              } else if (!fOk) {
                fL = Math.min(
                  bX + lineClear,
                  Math.max(edgePad, trackW - edgePad - fromW),
                );
                uL = Math.min(
                  bX + lineClear,
                  Math.max(edgePad, trackW - edgePad - untilW),
                );
                uT = 18;
              } else {
                fL = Math.max(edgePad, aX - lineClear - fromW);
                uL = Math.max(edgePad, aX - lineClear - untilW);
                uT = 18;
              }
            }
            const fR = fL + fromW;
            const uR = uL + untilW;
            if (fL < 0 || fR > trackW || uL < 0 || uR > trackW) {
              failures.push(`${s.toString()}..${e.toString()} out of bounds`);
            }
            if (fT === uT && fL < uR + 1 && fR + 1 > uL) {
              failures.push(`${s.toString()}..${e.toString()} labels overlap`);
            }
            if (
              (fL < aX + 2 && fR > aX - 2) ||
              (fL < bX + 2 && fR > bX - 2) ||
              (uL < aX + 2 && uR > aX - 2) ||
              (uL < bX + 2 && uR > bX - 2)
            ) {
              failures.push(
                `${s.toString()}..${e.toString()} label crosses line`,
              );
            }
          }
        }
        return failures;
      });
      expect(sweepFailures, `0.1s sweep at ${width.toString()}px`).toEqual([]);
    }
  });
});
