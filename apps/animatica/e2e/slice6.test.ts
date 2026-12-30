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
  const { min, max } = await slider.evaluate((el) => {
    const input = el as HTMLInputElement;
    return { min: Number(input.min), max: Number(input.max) };
  });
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
      expect(overflow, `horizontal overflow at ${width}px`).toBe(false);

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
          .querySelector(".mov-strip .hd.a span")
          ?.getBoundingClientRect();
        const untilSpan = document
          .querySelector(".mov-strip .hd.b span")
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
      expect(labelCheck.ok, `label check at ${width}px`).toBe(true);

      // Touch-action rules on phone
      if (width <= 760) {
        const touchActions = await page.evaluate(() => ({
          track: getComputedStyle(document.querySelector(".mov-strip .track")!)
            .touchAction,
          hd: getComputedStyle(document.querySelector(".mov-strip .hd.a")!)
            .touchAction,
          slider: getComputedStyle(document.querySelector("#s-strength")!)
            .touchAction,
        }));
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

    // Measure frame time during Strength drag under 4x CPU slowdown at 390x844
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const slider = page.locator("#s-strength");
    const box = await slider.boundingBox();
    if (!box) throw new Error("Missing strength slider box");

    const frameTimeMs = await page.evaluate(
      async ({ x0, x1, y }) => {
        const samples: number[] = [];
        return await new Promise<number>((resolveMeasure) => {
          let step = 0;
          const tick = () => {
            if (step >= 10) {
              const avg =
                samples.reduce((a, b) => a + b, 0) /
                Math.max(1, samples.length);
              resolveMeasure(avg);
              return;
            }
            const t0 = performance.now();
            const x = x0 + ((x1 - x0) * step) / 10;
            const input =
              document.querySelector<HTMLInputElement>("#s-strength");
            if (input) {
              input.dispatchEvent(
                new PointerEvent("pointermove", {
                  bubbles: true,
                  clientX: x,
                  clientY: y,
                }),
              );
            }
            samples.push(performance.now() - t0);
            step += 1;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      },
      { x0: box.x, x1: box.x + box.width, y: box.y + box.height / 2 },
    );
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    console.log(
      `Strength drag 4x CPU phone frame time: ${frameTimeMs.toFixed(2)} ms`,
    );
    if (!process.env.CI) {
      expect(frameTimeMs).toBeLessThan(16.67);
    }
  });
});
