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

/** Starts a moment and pauses it inside the page, so that a slow machine can't let it end in between. */
async function startMomentPaused(page: Page, label: "Spin" | "Win") {
  const started = await page.evaluate(async (name) => {
    const button = [
      ...document.querySelectorAll<HTMLButtonElement>(".moments-seg button"),
    ].find((el) => el.textContent.trim() === name);
    if (!button) return false;
    button.click();
    for (let i = 0; i < 2; i += 1) {
      await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(null);
      });
    }
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Pause everything"]')
      ?.click();
    return true;
  }, label);
  expect(started, `${label} starts`).toBe(true);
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
  test("Bugfix: a Strength drag back to its starting value preserves the scene checksum", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const saves: unknown[] = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut: (body) => saves.push(body),
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await openMovementClip(page, "Pip the fox", "idle");

    const slider = page.locator("#s-strength");
    const initial = await slider.inputValue();
    const box = await slider.boundingBox();
    if (!box) throw new Error("Expected a visible Strength slider");
    const { min, max } = await slider.evaluate((el) => ({
      min: Number(el.getAttribute("min")),
      max: Number(el.getAttribute("max")),
    }));
    const start =
      box.x + 8 + ((Number(initial) - min) / (max - min)) * (box.width - 16);
    const y = box.y + box.height / 2;
    const readDocument = () =>
      page.evaluate(() => window.__animatica?.getDocumentJson());
    const before = await readDocument();
    if (!before) throw new Error("Expected the open document");

    await page.mouse.move(start, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 8, y);
    await expect(slider).not.toHaveValue(initial);
    await page.mouse.move(start, y);
    await expect(slider).toHaveValue(initial);
    await page.mouse.up();

    const documentScene = z.object({
      scene: z.object({ animation: z.object({ motion: z.string() }) }),
    });
    await expect
      .poll(async () => {
        const after = await readDocument();
        return after
          ? documentScene.parse(JSON.parse(after)).scene.animation.motion
          : null;
      })
      .toBe(bundle.motionChecksum);
    await expect.poll(readDocument).toBe(before);
    await expect(
      page.getByRole("button", { name: "Undo", exact: true }),
    ).toBeDisabled();
    expect(saves).toHaveLength(0);
  });

  test("Bugfix: the first fresh arrow press moves the loop handle after window blur", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await openMovementClip(page, "Pip the fox", "idle");

    const handle = page.locator(".mov-strip .hd.a");
    const initial = await handle.getAttribute("aria-valuenow");
    if (initial === null) throw new Error("Expected the loop start value");
    await handle.focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "ArrowRight",
      code: "ArrowRight",
      windowsVirtualKeyCode: 39,
    });
    await expect(handle).not.toHaveAttribute("aria-valuenow", initial);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(handle).toHaveAttribute("aria-valuenow", initial);

    // Blur cancelled the hold. No keyup arrives from the old press.
    await handle.dispatchEvent("keydown", {
      key: "ArrowRight",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    await expect(handle).toHaveAttribute("aria-valuenow", initial);

    await handle.press("ArrowRight");
    await expect(
      handle,
      "fresh ArrowRight moves the loop start on the first press",
    ).not.toHaveAttribute("aria-valuenow", initial);
  });

  test("scene looks different at 20% and 180%, matches after Undo, holds pose, and loops from start", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await openMovementClip(page, "Pip the fox", "cheer");
    await page.getByRole("radio", { name: "Solo" }).click();
    await pauseIfPlaying(page);

    const canvas = page.locator(".stage-canvas canvas");
    // Counted from the movement's own start, which depends on how fast the page opened.
    const seekMovement = (ms: number) =>
      page.evaluate((t) => {
        const startAt =
          window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0;
        window.__animatica?.seek(startAt + t);
      }, ms);
    await seekMovement(700);
    const shot100 = await canvas.screenshot();

    await setSliderToValue(page, "#s-strength", 20);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("20%");
    await seekMovement(700);
    const shot20 = await canvas.screenshot();
    expect(Buffer.compare(shot100, shot20)).not.toBe(0);

    await setSliderToValue(page, "#s-strength", 180);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("180%");
    await seekMovement(700);
    const shot180 = await canvas.screenshot();
    expect(Buffer.compare(shot20, shot180)).not.toBe(0);

    // Undo twice back to 100%
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await seekMovement(700);
    const shotBack = await canvas.screenshot();
    expect(Buffer.compare(shot100, shotBack)).toBe(0);

    // Hold the end: pose stands from 1400ms until 1900ms relative to activeSoloStartAt
    await setSliderToValue(page, "#s-hold", 600);
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.6 s");
    const holdStartAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((s) => window.__animatica?.seek(s + 1400), holdStartAt);
    const shotHoldStart = await canvas.screenshot();
    await page.evaluate((s) => window.__animatica?.seek(s + 1900), holdStartAt);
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
    const loopStartAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((s) => window.__animatica?.seek(s + 400), loopStartAt);
    const shotLoopStart = await canvas.screenshot();
    await page.evaluate((s) => window.__animatica?.seek(s + 1400), loopStartAt);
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
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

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

    // Real touch drag (touchCancel) on Strength slider first changes the value, then rolls back
    const cdp = await page.context().newCDPSession(page);
    const strSlider = page.locator("#s-strength");
    const strBox = await strSlider.boundingBox();
    if (!strBox) throw new Error("Missing strength slider box");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        {
          x: strBox.x + strBox.width * 0.5,
          y: strBox.y + strBox.height / 2,
          id: 1,
        },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: strBox.x + strBox.width * 0.75,
          y: strBox.y + strBox.height / 2,
          id: 1,
        },
      ],
    });
    await expect(page.locator('output[for="s-strength"]')).not.toHaveText(
      "100%",
    );
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
  });

  test("sequence -> movement -> change length -> Back to sequence preserves block and time", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await page.clock.install();
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const rail = page.getByRole("navigation", { name: "Scene elements" });
    await rail.getByRole("button", { name: /The scene/i }).click();
    await page.locator(".details .clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    // Select a movement block in big win
    const firstMovementBlock = page.locator(".seq-strip .blk").first();
    await firstMovementBlock.click();
    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seekSequence(650));
    const stageShotBefore = await page.locator(".stage").screenshot();

    await page
      .getByRole("button", { name: /Open to adjust the clip itself/i })
      .click();
    await expect(page.locator(".mov-panel")).toBeVisible();

    // Change length via keyboard
    const lenSlider = page.locator("#s-len");
    await lenSlider.focus();
    await page.keyboard.press("ArrowRight");

    // Back to big win (no corrective seek: sequence must stay near 650 ms on its own).
    // The test drives the clock: the sequence plays on, however slow the computer is.
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.getByRole("button", { name: /Back to big win/i }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await page.clock.runFor(48);
    const seqTime = await page.evaluate(() =>
      window.__animatica?.getSequenceTimeMs(),
    );
    await pauseIfPlaying(page);
    await expect(firstMovementBlock).toHaveAttribute("aria-pressed", "true");
    expect(seqTime).not.toBeNull();
    expect(seqTime ?? 0).toBeGreaterThanOrEqual(650);
    expect(seqTime ?? 0).toBeLessThanOrEqual(750);
    const stageShotAfter = await page.locator(".stage").screenshot();
    expect(Buffer.compare(stageShotBefore, stageShotAfter)).not.toBe(0);
  });

  test("rename, remove, Undo while open, and keyboard-only navigation", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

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
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();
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

      // Long name truncates with ellipsis while time and Repeat/Plays once stay whole inside .sh
      if (width === 360) {
        const headerCheck = await page.evaluate(() => {
          const sh = document
            .querySelector(".mov-strip .sh")
            ?.getBoundingClientRect();
          const nameEl = document.querySelector(".mov-strip .sh b");
          const timeEl = document.querySelector(".mov-strip .sh .sh-time");
          const repeatEl = document.querySelector(".mov-strip .sh .sh-repeat");
          if (!sh || !nameEl || !timeEl || !repeatEl) return { ok: false };
          const timeRect = timeEl.getBoundingClientRect();
          const repeatRect = repeatEl.getBoundingClientRect();
          const timeInside =
            timeRect.left >= sh.left &&
            timeRect.right <= sh.right + 1 &&
            timeEl.scrollWidth <= timeEl.clientWidth + 1;
          const repeatInside =
            repeatRect.left >= sh.left &&
            repeatRect.right <= sh.right + 1 &&
            repeatEl.scrollWidth <= repeatEl.clientWidth + 1;
          const nameTruncated = nameEl.scrollWidth > nameEl.clientWidth;
          return {
            ok: timeInside && repeatInside && nameTruncated,
            timeInside,
            repeatInside,
            nameTruncated,
          };
        });
        expect(
          headerCheck.ok,
          `header truncation at 360px: ${JSON.stringify(headerCheck)}`,
        ).toBe(true);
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
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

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
        Reflect.set(window, "__rafActive", true);
        Reflect.set(window, "__rafStamps", stamps);
        const tick = (t: number) => {
          stamps.push(t);
          if (Reflect.get(window, "__rafActive") === true) {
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
          () =>
            new Promise<void>((r) => {
              requestAnimationFrame(() => {
                r();
              });
            }),
        );
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });

      const stats = await page.evaluate(() => {
        Reflect.set(window, "__rafActive", false);
        const rawStamps: unknown = Reflect.get(window, "__rafStamps");
        const stamps = Array.isArray(rawStamps)
          ? rawStamps.filter((v): v is number => typeof v === "number")
          : [];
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
          sorted[
            Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))
          ] ?? 0;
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
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("measures 4x CPU phone drag frame time for Length", async ({ page }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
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
        Reflect.set(window, "__rafActive", true);
        Reflect.set(window, "__rafStamps", stamps);
        const tick = (t: number) => {
          stamps.push(t);
          if (Reflect.get(window, "__rafActive") === true) {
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
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: startX + (deltaX * i) / 24, y: startY, id: 1 }],
        });
        await page.evaluate(
          () =>
            new Promise<void>((r) => {
              requestAnimationFrame(() => {
                r();
              });
            }),
        );
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      const stats = await page.evaluate(() => {
        Reflect.set(window, "__rafActive", false);
        const rawStamps: unknown = Reflect.get(window, "__rafStamps");
        const stamps = Array.isArray(rawStamps)
          ? rawStamps.filter((v): v is number => typeof v === "number")
          : [];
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
          sorted[
            Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))
          ] ?? 0;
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
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("measures 4x CPU phone drag frame time for LoopEnd", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const hdABox = await page.locator(".mov-strip .hd.a").boundingBox();
    if (!hdABox) throw new Error("Missing hd.a box");
    const startX = hdABox.x + hdABox.width / 2;
    const startY = hdABox.y + hdABox.height / 2;

    const before = await page.evaluate(() => ({
      builds: window.__animatica?.getMotionTraceBuildCount() ?? 0,
      draws: window.__animatica?.getLiveStats()?.drawCount ?? 0,
    }));
    await page.evaluate(() => {
      const stamps: number[] = [];
      Reflect.set(window, "__rafActive", true);
      Reflect.set(window, "__rafStamps", stamps);
      const tick = (t: number) => {
        stamps.push(t);
        if (Reflect.get(window, "__rafActive") === true) {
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
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: startX + (48 * i) / 24, y: startY, id: 1 }],
      });
      await page.evaluate(
        () =>
          new Promise<void>((r) => {
            requestAnimationFrame(() => {
              r();
            });
          }),
      );
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    const stats = await page.evaluate(() => {
      Reflect.set(window, "__rafActive", false);
      const rawStamps: unknown = Reflect.get(window, "__rafStamps");
      const stamps = Array.isArray(rawStamps)
        ? rawStamps.filter((v): v is number => typeof v === "number")
        : [];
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
      `[4x CPU phone drag LoopEnd] mean=${stats.mean.toFixed(2)}ms p95=${stats.p95.toFixed(2)}ms max=${stats.max.toFixed(2)}ms builds=${deltaBuilds.toString()} draws=${deltaDraws.toString()}`,
    );
    expect(deltaBuilds).toBeLessThanOrEqual(Math.max(1, deltaDraws));
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("breadcrumb, hidden What moves marks, overscroll-behavior-x, and touch swipe", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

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
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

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
      // Right edge: a at 0, b at 2800 -> drag b left
      await testTouchOffset("b", 0, 2800, offset, -28);
    }
  });

  test("phone touch hit-testing at -16..+16 px on loop handles in the middle", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 360, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "idle");
    const cdp = await page.context().newCDPSession(page);
    const trackBox = await page.locator(".mov-strip .track").boundingBox();
    if (!trackBox) throw new Error("Missing .mov-strip .track");
    const y = trackBox.y + trackBox.height / 2;

    const testTouchOffset = async (
      target: "a" | "b",
      offsetPx: number,
      dragDeltaPx: number,
    ) => {
      await page.evaluate(() => {
        window.__animatica?.runCommand({
          kind: "set-movement-loop",
          clipId: "guardian-idle",
          loop: { start: 800, end: 1800 },
        });
      });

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
        expect(afterA).not.toBe(beforeA);
        expect(afterB).toBe(beforeB);
      } else {
        expect(afterB).not.toBe(beforeB);
        expect(afterA).toBe(beforeA);
      }
    };

    for (const offset of [-16, -8, 0, 8, 16]) {
      await testTouchOffset("a", offset, 28);
      await testTouchOffset("b", offset, -28);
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
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();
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

  test("cancelled gestures stay dead, Length preserves phase, 1500..1700 of 4000 picks start, Undo dashed line, Escape focus, and zero console errors", async ({
    page,
  }) => {
    const consoleIssues: string[] = [];
    page.on("console", (msg) => {
      // The browser's own graphics driver reports slow reads of the picture, not the app.
      if (msg.text().includes("GL Driver Message")) return;
      if (msg.type() === "error" || msg.type() === "warning") {
        consoleIssues.push(`console.${msg.type()}: ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      consoleIssues.push(`pageerror: ${err.message}`);
    });
    page.on("requestfailed", (req) => {
      consoleIssues.push(`requestfailed: ${req.url()}`);
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        consoleIssues.push(`http ${res.status().toString()}: ${res.url()}`);
      }
    });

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
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    // Smaller 3: whole + bones clip reports both
    await openMovementClip(page, "Pip the fox", "cheer");
    await expect(page.locator(".panel-sub")).toContainText(
      "The picture moves as a whole and bends.",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator(".mov-panel")).toBeHidden();

    // Blocker 10: Escape from idle returns to Pip's clips with focus on idle row
    await openMovementClip(page, "Pip the fox", "idle");
    await page.keyboard.press("Escape");
    await expect(page.locator(".mov-panel")).toBeHidden();
    await expect(page.locator(".panel-head h2")).toHaveText("Pip the fox");
    const focusedTag = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? "",
      text: document.activeElement?.textContent ?? "",
    }));
    expect(focusedTag.tag).toBe("BUTTON");
    expect(focusedTag.text).toContain("idle");

    // Re-open idle
    await page
      .locator('.crow[data-clip-id="guardian-idle"] button.clip')
      .click();
    await expect(page.locator(".mov-panel")).toBeVisible();

    // Blocker 1: Escape mid-loop-drag stays cancelled even if mouse moves more before mouseup
    const trackBox = await page.locator(".mov-strip .track").boundingBox();
    const handleA = page.locator(".mov-strip .hd.a");
    const aBox = await handleA.boundingBox();
    if (!trackBox || !aBox) throw new Error("Missing loop handle A");
    const putsBeforeEsc = savedMotions.length;
    await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      aBox.x + aBox.width / 2 + 160,
      aBox.y + aBox.height / 2,
    );
    await page.keyboard.press("Escape");
    await page.mouse.move(
      aBox.x + aBox.width / 2 + 180,
      aBox.y + aBox.height / 2,
    );
    await page.mouse.up();
    await expect(handleA).toHaveAttribute("aria-valuenow", "0");
    expect(savedMotions.length).toBe(putsBeforeEsc);

    // Blocker 2: Tab while holding ArrowRight commits as 1 step, 1 write
    const strSlider = page.locator("#s-strength");
    await strSlider.focus();
    const putsBeforeTab = savedMotions.length;
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("Tab");
    await page.keyboard.up("ArrowRight");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("110%");
    await expect.poll(() => savedMotions.length).toBe(putsBeforeTab + 1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(consoleIssues).toEqual([]);
  });

  test("dashed comparison line matches exact points across repeated values, Undo, and Redo", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");

    const strSlider = page.locator("#s-strength");
    const dashedPoly = page.locator(
      ".mov-strip svg.tr polyline[stroke-dasharray='5 4']",
    );

    // 100 -> 105 -> 110 -> 105 shows exact 110 dashed points, Undo clears, Redo restores
    await strSlider.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("110%");
    const activeAt110Points = await page
      .locator('.mov-strip svg.tr polyline[stroke-width="2"]')
      .getAttribute("points");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("105%");
    await expect(dashedPoly).toHaveCount(1);
    const dashedAt105Points = await dashedPoly.getAttribute("points");
    expect(dashedAt105Points).toBe(activeAt110Points);
    const activeAt105Points = await page
      .locator('.mov-strip svg.tr polyline[stroke-width="2"]')
      .getAttribute("points");
    expect(dashedAt105Points).not.toBe(activeAt105Points);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(dashedPoly).toHaveCount(0);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(dashedPoly).toHaveCount(1);
    expect(await dashedPoly.getAttribute("points")).toBe(activeAt110Points);
  });

  test("dashed comparison line reappears cleanly after reopening and undoing below initial depth", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");

    const strSlider = page.locator("#s-strength");
    const dashedPoly = page.locator(
      ".mov-strip svg.tr polyline[stroke-dasharray='5 4']",
    );
    const pointsAt100 = await page
      .locator('.mov-strip svg.tr polyline[stroke-width="2"]')
      .getAttribute("points");

    await strSlider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("105%");

    // Reopen clip -> Undo below initial depth -> Redo & new edit both show exact 100% dashed points
    await page.keyboard.press("Escape");
    await expect(page.locator(".mov-panel")).toBeHidden();
    await page
      .locator('.crow[data-clip-id="guardian-idle"] button.clip')
      .click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect(dashedPoly).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await expect(dashedPoly).toHaveCount(0);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("105%");
    await expect(dashedPoly).toHaveCount(1);
    expect(await dashedPoly.getAttribute("points")).toBe(pointsAt100);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(dashedPoly).toHaveCount(0);
    await strSlider.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("95%");
    await expect(dashedPoly).toHaveCount(1);
    expect(await dashedPoly.getAttribute("points")).toBe(pointsAt100);
  });

  test("phase stays at 700 ms after 6300 ms across Length, Hold, and Undo/Redo", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");

    await pauseIfPlaying(page);
    const seekTo6300 = async () => {
      const startAt = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
      );
      await page.evaluate((s) => window.__animatica?.seek(s + 6300), startAt);
    };
    const readMovementMs = () =>
      page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1);

    await seekTo6300();
    expect(await readMovementMs()).toBeCloseTo(700, 0);

    // Length + Undo + Redo
    const lenSlider = page.locator("#s-len");
    await lenSlider.focus();
    await page.keyboard.press("ArrowRight");
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Redo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();

    // Hold + Undo + Redo (re-seek to 6300 ms elapsed)
    await seekTo6300();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    const holdSlider = page.locator("#s-hold");
    await holdSlider.focus();
    await page.keyboard.press("ArrowRight");
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Redo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
  });

  test("phase stays at 700 ms after 6300 ms across Loop start, Loop end, Repeat, and Undo/Redo", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");
    const handleA = page.locator(".mov-strip .hd.a");
    const handleB = page.locator(".mov-strip .hd.b");

    await pauseIfPlaying(page);
    const seekTo6300 = async () => {
      const startAt = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
      );
      await page.evaluate((s) => window.__animatica?.seek(s + 6300), startAt);
    };
    const readMovementMs = () =>
      page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1);

    // Loop start + Undo + Redo
    await seekTo6300();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await handleA.focus();
    await page.keyboard.press("ArrowRight");
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Redo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();

    // Loop end + Undo + Redo
    await seekTo6300();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await handleB.focus();
    await page.keyboard.press("ArrowLeft");
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Redo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();

    // Repeat off -> Repeat on -> Undo -> Redo
    await seekTo6300();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    const repeatSwitch = page.locator(".mov-panel button[role='switch']");
    await repeatSwitch.click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await repeatSwitch.click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Undo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
    await page.getByRole("button", { name: "Redo" }).click();
    expect(await readMovementMs()).toBeCloseTo(700, 0);
  });

  test("touching exact center of loop start on 1500..1700 of 4000 at 390 wide picks start", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");
    const handleA = page.locator(".mov-strip .hd.a");

    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "set-movement-length",
        clipId: "guardian-idle",
        length: 4000,
      });
      window.__animatica?.runCommand({
        kind: "set-movement-loop",
        clipId: "guardian-idle",
        loop: { start: 1500, end: 1700 },
      });
    });
    const aBox390 = await handleA.boundingBox();
    const bBox390 = await page.locator(".mov-strip .hd.b").boundingBox();
    if (!aBox390 || !bBox390) throw new Error("Missing 390 loop handles");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        {
          x: aBox390.x + aBox390.width / 2,
          y: aBox390.y + aBox390.height / 2,
          id: 1,
        },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: aBox390.x + aBox390.width / 2 - 40,
          y: aBox390.y + aBox390.height / 2,
          id: 1,
        },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(Number(await handleA.getAttribute("aria-valuenow"))).toBeLessThan(
      1.5,
    );
    await expect(page.locator(".mov-strip .hd.b")).toHaveAttribute(
      "aria-valuenow",
      "1.7",
    );
  });

  test("second finger is deaf on sliders and loop ends, snaps back DOM value, and touchCancel writes nothing", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);

    const cdp = await page.context().newCDPSession(page);
    const centerOf = async (selector: string) => {
      const box = await page.locator(selector).boundingBox();
      if (!box) throw new Error(`Missing box for ${selector}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    // 1. Finger 1 on Strength, Finger 2 on Length -> touchCancel both -> 0 PUTs, both revert
    const strC = await centerOf("#s-strength");
    const lenC = await centerOf("#s-len");
    const puts0 = putCount;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: strC.x, y: strC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: strC.x + 49, y: strC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: strC.x + 49, y: strC.y, id: 1 },
        { x: lenC.x, y: lenC.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: strC.x + 49, y: strC.y, id: 1 },
        { x: lenC.x - 45, y: lenC.y, id: 2 },
      ],
    });
    expect(await page.locator("#s-len").inputValue()).toBe("2800");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await expect(page.locator('output[for="s-len"]')).toHaveText("2.8 s");
    expect(await page.locator("#s-len").inputValue()).toBe("2800");
    expect(putCount).toBe(puts0);

    // 2. Finger 1 on Loop start, Finger 2 on Strength -> touchCancel -> 0 PUTs, Strength stays 100%
    const aC = await centerOf(".mov-strip .hd.a");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: aC.x, y: aC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: aC.x + 40, y: aC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: aC.x + 40, y: aC.y, id: 1 },
        { x: strC.x, y: strC.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: aC.x + 40, y: aC.y, id: 1 },
        { x: strC.x - 45, y: strC.y, id: 2 },
      ],
    });
    expect(await page.locator("#s-strength").inputValue()).toBe("100");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await expect(page.locator(".mov-strip .hd.a")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(putCount).toBe(puts0);

    // 3. Finger 1 on Loop end, Finger 2 on Length -> Finger 1 lifts while Finger 2 still moves -> Length stays deaf!
    const bC = await centerOf(".mov-strip .hd.b");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: bC.x, y: bC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: bC.x - 36, y: bC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: bC.x - 36, y: bC.y, id: 1 },
        { x: lenC.x, y: lenC.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [{ x: bC.x - 36, y: bC.y, id: 1 }],
    });
    await expect.poll(() => putCount).toBe(puts0 + 1);
    const putsAfterB = putCount;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: lenC.x - 45, y: lenC.y, id: 2 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(page.locator('output[for="s-len"]')).toHaveText("2.8 s");
    expect(await page.locator("#s-len").inputValue()).toBe("2800");
    expect(putCount).toBe(putsAfterB);
  });

  test("lost pointer capture rolls back both loop ends and sliders with zero writes", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);

    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      window.addEventListener(
        "pointerdown",
        (e) => {
          Reflect.set(window, "__lastPointerId", e.pointerId);
        },
        true,
      );
    });

    const stealCaptureDrag = async (
      targetSelector: string,
      thiefSelector: string,
      delta1: number,
      delta2: number,
    ) => {
      const box = await page.locator(targetSelector).boundingBox();
      if (!box) throw new Error(`Missing box for ${targetSelector}`);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const putsBefore = putCount;

      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: cx, y: cy, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: cx + delta1, y: cy, id: 1 }],
      });
      await page.evaluate((thief) => {
        const pid: unknown = Reflect.get(window, "__lastPointerId");
        const el = document.querySelector(thief);
        if (typeof pid === "number" && el instanceof Element) {
          el.setPointerCapture(pid);
        }
      }, thiefSelector);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: cx + delta2, y: cy, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      expect(putCount).toBe(putsBefore);
    };

    // Both loop handles + two sliders (Strength & Length)
    await stealCaptureDrag(".mov-strip .hd.a", "#s-len", 36, 76);
    await expect(page.locator(".mov-strip .hd.a")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );

    await stealCaptureDrag(".mov-strip .hd.b", "#s-len", -36, -76);
    await expect(page.locator(".mov-strip .hd.b")).toHaveAttribute(
      "aria-valuenow",
      "2.8",
    );

    await stealCaptureDrag("#s-strength", "#s-len", 36, 72);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");

    await stealCaptureDrag("#s-len", "#s-strength", 36, 72);
    await expect(page.locator('output[for="s-len"]')).toHaveText("2.8 s");
  });

  test("stored out-of-range loop 600..3500 on 2800ms clip returns exact bytes on both ends, and per-frame trace builds stay <= 1", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const modifiedMotion: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.map((c) =>
            c.id === "guardian-idle" && c.kind === "movement"
              ? { ...c, length: 2800, hold: 0, loop: { start: 600, end: 3500 } }
              : c,
          ),
        }
      : undefined;
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      motion: modifiedMotion,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);

    const cdp = await page.context().newCDPSession(page);
    const touchDragOutAndBack = async (selector: string, dx: number) => {
      const target = await page.locator(selector).evaluate((el) => {
        const r = el.getBoundingClientRect();
        if (el instanceof HTMLInputElement && el.type === "range") {
          const min = Number(el.min);
          const max = Number(el.max);
          const val = Number(el.value);
          const frac = max > min ? (val - min) / (max - min) : 0.5;
          const thumbHalf = 9;
          return {
            cx:
              r.left + thumbHalf + frac * Math.max(0, r.width - thumbHalf * 2),
            cy: r.top + r.height / 2,
          };
        }
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      });
      const putsBefore = putCount;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: target.cx, y: target.cy, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: target.cx + dx, y: target.cy, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: target.cx, y: target.cy, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
      expect(putCount).toBe(putsBefore);
      await expect(
        page.locator(".mov-strip svg.tr polyline[stroke-dasharray='5 4']"),
      ).toHaveCount(0);
    };

    // Blocker 3: both loop ends + two sliders return to exact starting clip with 0 writes and no dashed line
    await touchDragOutAndBack(".mov-strip .hd.a", -44);
    await touchDragOutAndBack(".mov-strip .hd.b", -44);
    await touchDragOutAndBack("#s-strength", 44);
    await touchDragOutAndBack("#s-len", 44);

    // Blocker 6: per-frame motion trace build count <= 1 per RAF frame on Length drag (dashed builds at most 1)
    const lenBox = await page.locator("#s-len").boundingBox();
    if (!lenBox) throw new Error("Missing #s-len");
    const lx = lenBox.x + lenBox.width / 2;
    const ly = lenBox.y + lenBox.height / 2;

    await page.evaluate(() => {
      const start = window.__animatica?.getMotionTraceBuildCount() ?? 0;
      const perFrame: number[] = [];
      let prev = start;
      Reflect.set(window, "__traceRecActive", true);
      Reflect.set(window, "__tracePerFrame", perFrame);
      const step = () => {
        const cur = window.__animatica?.getMotionTraceBuildCount() ?? prev;
        if (cur > prev) perFrame.push(cur - prev);
        prev = cur;
        if (Reflect.get(window, "__traceRecActive") === true) {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    });

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: lx, y: ly, id: 1 }],
    });
    // Wait one frame for the single dashed-line build on gesture start
    await page.evaluate(
      () =>
        new Promise<void>((r) => {
          requestAnimationFrame(() => {
            r();
          });
        }),
    );
    await page.evaluate(() => {
      const arr: unknown = Reflect.get(window, "__tracePerFrame");
      if (Array.isArray(arr)) arr.length = 0;
    });
    for (let i = 1; i <= 12; i += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: lx + (55 * i) / 12, y: ly, id: 1 }],
      });
      await page.evaluate(
        () =>
          new Promise<void>((r) => {
            requestAnimationFrame(() => {
              r();
            });
          }),
      );
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await page.evaluate(
      () =>
        new Promise<void>((r) => {
          requestAnimationFrame(() => {
            r();
          });
        }),
    );

    const perFrameBuilds = await page.evaluate(() => {
      Reflect.set(window, "__traceRecActive", false);
      const raw: unknown = Reflect.get(window, "__tracePerFrame");
      return Array.isArray(raw)
        ? raw.filter((v): v is number => typeof v === "number")
        : [];
    });
    expect(perFrameBuilds.length).toBeGreaterThan(0);
    expect(Math.max(...perFrameBuilds)).toBeLessThanOrEqual(1);
  });

  test("second finger stays deaf on effect and sequence panel sliders with real touch", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const cdp = await page.context().newCDPSession(page);
    const centerOf = async (selector: string) => {
      const box = await page.locator(selector).boundingBox();
      if (!box) throw new Error(`Missing box for ${selector}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    // Effect panel (sheen: angle + width)
    await page.getByRole("button", { name: "Elements" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /The scene/i })
      .click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /sheen/i })
      .first()
      .click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await pauseIfPlaying(page);
    const angleBefore = await page.locator("#fx-angle").inputValue();
    const widthBefore = await page.locator("#fx-swidth").inputValue();
    const aC = await centerOf("#fx-angle");
    const wC = await centerOf("#fx-swidth");
    const putsFx = putCount;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: aC.x, y: aC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: aC.x + 35, y: aC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: aC.x + 35, y: aC.y, id: 1 },
        { x: wC.x, y: wC.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: aC.x + 35, y: aC.y, id: 1 },
        { x: wC.x + 40, y: wC.y, id: 2 },
      ],
    });
    expect(await page.locator("#fx-swidth").inputValue()).toBe(widthBefore);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    expect(await page.locator("#fx-angle").inputValue()).toBe(angleBefore);
    expect(await page.locator("#fx-swidth").inputValue()).toBe(widthBefore);
    expect(putCount).toBe(putsFx);

    // Sequence panel (big win: block starts + lasts)
    await page.locator(".panel-back").click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /big win/i })
      .first()
      .click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);
    await page.locator(".seq-strip .blk").first().click();
    await expect(page.locator("#s-b-at")).toBeVisible();
    const atBefore = await page.locator("#s-b-at").inputValue();
    const lenBefore = await page.locator("#s-b-len").inputValue();
    const atC = await centerOf("#s-b-at");
    const lenC = await centerOf("#s-b-len");
    const putsSeq = putCount;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: atC.x, y: atC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: atC.x + 35, y: atC.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: atC.x + 35, y: atC.y, id: 1 },
        { x: lenC.x, y: lenC.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: atC.x + 35, y: atC.y, id: 1 },
        { x: lenC.x + 35, y: lenC.y, id: 2 },
      ],
    });
    expect(await page.locator("#s-b-len").inputValue()).toBe(lenBefore);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    expect(await page.locator("#s-b-at").inputValue()).toBe(atBefore);
    expect(await page.locator("#s-b-len").inputValue()).toBe(lenBefore);
    expect(putCount).toBe(putsSeq);
  });

  test("same-slider second finger on Strength ignores second contact, lets first continue, and touchCancel resets thumb for next ArrowRight (105% not 145%)", async ({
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);

    const cdp = await page.context().newCDPSession(page);
    const thumbOf = async (selector: string) =>
      page.locator(selector).evaluate((el) => {
        const r = el.getBoundingClientRect();
        if (el instanceof HTMLInputElement && el.type === "range") {
          const min = Number(el.min);
          const max = Number(el.max);
          const val = Number(el.value);
          const frac = max > min ? (val - min) / (max - min) : 0.5;
          const thumbHalf = 9;
          return {
            x: r.left + thumbHalf + frac * Math.max(0, r.width - thumbHalf * 2),
            y: r.top + r.height / 2,
            left: r.left,
            width: r.width,
          };
        }
        return {
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          left: r.left,
          width: r.width,
        };
      });

    // 1. Finger 1 moves Strength 100 -> ~140%, Finger 2 on SAME slider moves left -> blocked;
    //    Finger 2 lifts -> Finger 1 continues right -> saves Finger 1 value.
    const t0 = await thumbOf("#s-strength");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: t0.x, y: t0.y, id: 1 }],
    });
    const x1Mid = t0.x + 48;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x1Mid, y: t0.y, id: 1 }],
    });
    const afterF1 = Number(await page.locator("#s-strength").inputValue());
    expect(afterF1).toBeGreaterThan(120);

    // Put finger 2 on the SAME slider left of start and drag left
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: x1Mid, y: t0.y, id: 1 },
        { x: t0.x - 24, y: t0.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: x1Mid, y: t0.y, id: 1 },
        { x: t0.x - 45, y: t0.y, id: 2 },
      ],
    });
    expect(await page.locator("#s-strength").inputValue()).toBe(
      afterF1.toString(),
    );
    await expect(page.locator('output[for="s-strength"]')).toHaveText(
      `${afterF1.toString()}%`,
    );

    // Lift finger 2 FIRST (in CDP, touchEnd with [id:2] releases finger 2 while finger 1 stays down)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [{ x: t0.x - 45, y: t0.y, id: 2 }],
    });
    const x1Final = x1Mid + 24;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x1Final, y: t0.y, id: 1 }],
    });
    const putsBeforeEnd = savedMotions.length;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect.poll(() => savedMotions.length).toBe(putsBeforeEnd + 1);
    const finalPct = Number(await page.locator("#s-strength").inputValue());
    expect(finalPct).toBeGreaterThan(afterF1);
    await expect(page.locator('output[for="s-strength"]')).toHaveText(
      `${finalPct.toString()}%`,
    );
    const savedClip1 = savedMotions
      .at(-1)
      ?.clips.find((c) => c.id === "guardian-idle" && c.kind === "movement");
    expect(
      savedClip1?.kind === "movement"
        ? Math.round(savedClip1.strength * 100)
        : 0,
    ).toBe(finalPct);

    // Undo back to 100%
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await expect.poll(() => savedMotions.length).toBe(putsBeforeEnd + 2);

    // 2. Repeat from 100%: Finger 1 drags to ~140%, Finger 2 on SAME slider, touchCancel BOTH ->
    //    0 writes, thumb + output + stored value all return to 100%, next ArrowRight saves 105% (not 145%).
    const putsBeforeCancel = savedMotions.length;
    const t1 = await thumbOf("#s-strength");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: t1.x, y: t1.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: t1.x + 48, y: t1.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: t1.x + 48, y: t1.y, id: 1 },
        { x: t1.x - 24, y: t1.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: t1.x + 48, y: t1.y, id: 1 },
        { x: t1.x - 45, y: t1.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(await page.locator("#s-strength").inputValue()).toBe("100");
    expect(savedMotions.length).toBe(putsBeforeCancel);

    await page.locator("#s-strength").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("105%");
    expect(await page.locator("#s-strength").inputValue()).toBe("105");
    await expect.poll(() => savedMotions.length).toBe(putsBeforeCancel + 1);
    const savedClip2 = savedMotions
      .at(-1)
      ?.clips.find((c) => c.id === "guardian-idle" && c.kind === "movement");
    expect(
      savedClip2?.kind === "movement"
        ? Math.round(savedClip2.strength * 100)
        : 0,
    ).toBe(105);
  });

  test("same-slider second finger on sequence Starts ignores second contact even after finger 1 lifts first", async ({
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page.getByRole("button", { name: "Elements" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /The scene/i })
      .click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /big win/i })
      .first()
      .click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);
    await page
      .locator(".seq-strip .blk")
      .filter({ hasText: /win/i })
      .first()
      .click();
    await expect(page.locator("#s-b-at")).toBeVisible();
    await page.locator("#s-b-at").scrollIntoViewIfNeeded();

    const cdp = await page.context().newCDPSession(page);
    const sliderGeom = await page.locator("#s-b-at").evaluate((el) => {
      const r = el.getBoundingClientRect();
      if (!(el instanceof HTMLInputElement)) {
        throw new Error("Expected input");
      }
      const min = Number(el.min);
      const max = Number(el.max);
      const val = Number(el.value);
      const frac = max > min ? (val - min) / (max - min) : 0;
      const thumbHalf = 9;
      return {
        x: r.left + thumbHalf + frac * Math.max(0, r.width - thumbHalf * 2),
        y: r.top + r.height / 2,
        rightX: r.right - 16,
      };
    });

    // Finger 1 moves Starts right, Finger 2 grabs far right on SAME slider
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: sliderGeom.x, y: sliderGeom.y, id: 1 }],
    });
    const f1X = sliderGeom.x + 42;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: f1X, y: sliderGeom.y, id: 1 }],
    });
    const valAfterF1 = Number(await page.locator("#s-b-at").inputValue());
    expect(valAfterF1).toBeGreaterThan(0);

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: f1X, y: sliderGeom.y, id: 1 },
        { x: sliderGeom.rightX - 24, y: sliderGeom.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: f1X, y: sliderGeom.y, id: 1 },
        { x: sliderGeom.rightX, y: sliderGeom.y, id: 2 },
      ],
    });
    expect(await page.locator("#s-b-at").inputValue()).toBe(
      valAfterF1.toString(),
    );

    // Lift finger 1 FIRST (in CDP, touchEnd with [id:1] releases finger 1 while finger 2 stays down) ->
    // commits valAfterF1; finger 2 moves and lifts -> stays deaf!
    const putsBeforeF1Up = savedMotions.length;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [{ x: f1X, y: sliderGeom.y, id: 1 }],
    });
    await expect.poll(() => savedMotions.length).toBe(putsBeforeF1Up + 1);
    const putsAfterF1Up = savedMotions.length;

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: sliderGeom.rightX - 10, y: sliderGeom.y, id: 2 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });

    expect(savedMotions.length).toBe(putsAfterF1Up);
    expect(await page.locator("#s-b-at").inputValue()).toBe(
      valAfterF1.toString(),
    );
    const savedSeq = savedMotions
      .at(-1)
      ?.clips.find(
        (c) => c.kind === "sequence" && c.name.toLowerCase() === "big win",
      );
    const savedCrownBlock =
      savedSeq?.kind === "sequence"
        ? savedSeq.blocks.find((b) => b.id === "b-crown")
        : undefined;
    expect(savedCrownBlock?.start).toBe(valAfterF1);

    // Next ArrowRight steps cleanly by +50 ms from valAfterF1
    await page.locator("#s-b-at").focus();
    await page.keyboard.press("ArrowRight");
    const afterKey = valAfterF1 + 50;
    expect(Number(await page.locator("#s-b-at").inputValue())).toBe(afterKey);
    await expect.poll(() => savedMotions.length).toBe(putsAfterF1Up + 1);

    // Repeat with touchCancel: both contacts cancel -> 0 PUTs, thumb + output + stored stay at afterKey,
    // and next ArrowRight steps by +50 ms from afterKey (not from finger 1's cancelled drag).
    const putsBeforeCancel = savedMotions.length;
    const g2 = await page.locator("#s-b-at").evaluate((el) => {
      const r = el.getBoundingClientRect();
      if (!(el instanceof HTMLInputElement)) throw new Error("Expected input");
      const min = Number(el.min);
      const max = Number(el.max);
      const val = Number(el.value);
      const frac = max > min ? (val - min) / (max - min) : 0;
      const thumbHalf = 9;
      return {
        x: r.left + thumbHalf + frac * Math.max(0, r.width - thumbHalf * 2),
        y: r.top + r.height / 2,
        rightX: r.right - 16,
      };
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: g2.x, y: g2.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: g2.x + 42, y: g2.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: g2.x + 42, y: g2.y, id: 1 },
        { x: g2.rightX - 16, y: g2.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: g2.x + 42, y: g2.y, id: 1 },
        { x: g2.rightX, y: g2.y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    expect(savedMotions.length).toBe(putsBeforeCancel);
    expect(Number(await page.locator("#s-b-at").inputValue())).toBe(afterKey);
    await page.locator("#s-b-at").focus();
    await page.keyboard.press("ArrowRight");
    expect(Number(await page.locator("#s-b-at").inputValue())).toBe(
      afterKey + 50,
    );
  });

  test("Undo during held key when control disappears unlocks next press without Escape on Repeat from (cheer) and new sequence block Starts", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const cdp = await page.context().newCDPSession(page);

    // 1. Movement: Pip -> cheer -> Repeat on -> hold Right on Repeat from -> Ctrl+Z -> release Right ->
    //    Strength ArrowRight and touch drag work immediately without Escape!
    await openMovementClip(page, "Pip the fox", "cheer");
    await pauseIfPlaying(page);
    await page.locator(".mov-panel button[role='switch']").click();
    const handleA = page.locator(".mov-strip .hd.a");
    await expect(handleA).toBeVisible();
    await handleA.focus();
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("Control+z");
    await page.keyboard.up("ArrowRight");
    await expect(handleA).toHaveCount(0);

    await page.locator("#s-strength").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("105%");

    // 2. Sequence: big win -> Add clip -> cheer -> hold Right on Starts -> Ctrl+Z -> release Right ->
    //    Whole sequence Lasts + remaining block Starts (key & real touch) work without Escape!
    await page.locator(".panel-back").click();
    await page.getByRole("button", { name: "Elements" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /The scene/i })
      .click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /big win/i })
      .first()
      .click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);

    await page.getByRole("button", { name: "Add clip" }).click();
    await page
      .locator('[role="dialog"] button, .add-clip-sheet button, .picker button')
      .filter({ hasText: /cheer/i })
      .first()
      .click();
    await expect(page.locator("#s-b-at")).toBeVisible();
    await page.locator("#s-b-at").focus();
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("Control+z");
    await page.keyboard.up("ArrowRight");

    // Whole sequence -> Lasts works immediately with ArrowRight
    const seqLenBefore = Number(await page.locator("#s-q-len").inputValue());
    await page.locator("#s-q-len").focus();
    await page.keyboard.press("ArrowRight");
    expect(Number(await page.locator("#s-q-len").inputValue())).toBeGreaterThan(
      seqLenBefore,
    );

    // First remaining block -> Starts works with ArrowRight and real touch drag without Escape
    await page.locator(".seq-strip .blk").first().click();
    await expect(page.locator("#s-b-at")).toBeVisible();
    const bAtBefore = Number(await page.locator("#s-b-at").inputValue());
    await page.locator("#s-b-at").focus();
    await page.keyboard.press("ArrowRight");
    const bAtAfterKey = Number(await page.locator("#s-b-at").inputValue());
    expect(bAtAfterKey).toBeGreaterThan(bAtBefore);

    const bAtBox = await page.locator("#s-b-at").boundingBox();
    if (!bAtBox) throw new Error("Missing #s-b-at box");
    const sx = bAtBox.x + 24;
    const sy = bAtBox.y + bAtBox.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: sx, y: sy, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: sx + 70, y: sy, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(Number(await page.locator("#s-b-at").inputValue())).toBeGreaterThan(
      bAtAfterKey,
    );
  });

  test("other commands (Color, Feel, Repeat) do nothing while a slider drag is held across effect and movement panels", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    // 1. Effect panel (sheen): hold mouse drag on Angle -> press Cream color button -> 0 PUTs; Escape reverts both
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /The scene/i })
      .click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /sheen/i })
      .first()
      .click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await pauseIfPlaying(page);

    const angleBefore = await page.locator("#fx-angle").inputValue();
    const colorBefore = await page
      .locator(".fx-panel .color-word")
      .textContent();
    const angleBox = await page.locator("#fx-angle").boundingBox();
    if (!angleBox) throw new Error("Missing #fx-angle box");
    const putsFx = putCount;
    await page.mouse.move(
      angleBox.x + angleBox.width / 2,
      angleBox.y + angleBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      angleBox.x + angleBox.width / 2 + 40,
      angleBox.y + angleBox.height / 2,
    );
    // Activate Cream color preset via keyboard while mouse holds Angle
    await page.getByRole("radio", { name: "Cream" }).focus();
    await page.keyboard.press("Space");
    expect(putCount).toBe(putsFx);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(putCount).toBe(putsFx);
    expect(await page.locator("#fx-angle").inputValue()).toBe(angleBefore);
    await expect(page.locator(".fx-panel .color-word")).toHaveText(
      colorBefore ?? "",
    );

    // 2. Movement panel (Pip -> idle): hold real touch on Strength -> click Soft & Repeat -> 0 PUTs & unchanged
    await page.setViewportSize({ width: 390, height: 844 });
    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);
    const cdp = await page.context().newCDPSession(page);
    const strBox = await page.locator("#s-strength").boundingBox();
    if (!strBox) throw new Error("Missing #s-strength box");
    const sx = strBox.x + strBox.width / 2;
    const sy = strBox.y + strBox.height / 2;
    const putsMov = putCount;

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: sx, y: sy, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: sx + 48, y: sy, id: 1 }],
    });
    await page.getByRole("button", { name: "Soft" }).click();
    await page.locator(".mov-panel button[role='switch']").click();
    expect(putCount).toBe(putsMov);
    await expect(page.getByRole("button", { name: "Soft" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(
      page.locator(".mov-panel button[role='switch']"),
    ).toHaveAttribute("aria-checked", "true");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(putCount).toBe(putsMov);
  });

  test("Slice 6 + 13: paused idle in second round -> Spin -> This clip restores exact time, picture, paused state, and play button", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    // Keep only guardian-idle so no unrelated ambient fireflies drift the canvas across Spin's clock.
    const singleIdleMotion: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-idle"),
        }
      : undefined;
    await page.clock.install();
    await mountMockStore(page, {
      ...bundle,
      motion: singleIdleMotion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);
    // Spin ends on its own and brings this clip back, so the test drives the clock.
    await page.clock.pauseAt(Date.now() + 10_000);
    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    // Pause in second round (3500 ms on 2800 ms loop -> 700 ms local time)
    await page.evaluate((t) => window.__animatica?.seek(t), startAt + 3500);
    const timeBefore = await page.evaluate(
      () => window.__animatica?.getMovementTimeMs() ?? -1,
    );
    expect(timeBefore).toBeCloseTo(700, 0);

    // Moments bar shows "This clip" selected
    const thisClipBtn = page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" });
    await expect(thisClipBtn).toHaveAttribute("aria-checked", "true");
    const guardianBefore = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.elementMeshX.guardian,
    );
    const shotBefore = await page.locator(".stage canvas").screenshot();

    // Start Spin: movement panel stays open, note shows, movement playhead stands still
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "Spin" })
      .click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect(page.locator(".pvnote")).toBeVisible();
    await page.clock.runFor(400);
    const shotDuringSpin = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBefore, shotDuringSpin)).not.toBe(0);
    await expect(page.locator(".pvnote")).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(700, 0);

    // Back to "This clip": exact same time, exact same canvas picture & mesh X, paused, Play button ready
    await thisClipBtn.click();
    await page.clock.runFor(32);
    await expect(page.locator(".pvnote")).toHaveCount(0);
    await expect(thisClipBtn).toHaveAttribute("aria-checked", "true");
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(700, 0);
    await expect(
      page.getByRole("button", { name: "Play everything" }),
    ).toBeVisible();
    const guardianAfter = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.elementMeshX.guardian,
    );
    expect(guardianAfter).toEqual(guardianBefore);
    const shotAfter = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBefore, shotAfter)).toBe(0);
  });

  test("Slice 6 + 13: playing idle -> Spin -> layout turn -> This clip stays playing at saved time, and auto-finish returns to movement", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await page.clock.install();
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "idle");
    // Spin ends by itself, so the test drives the clock.
    await page.clock.pauseAt(Date.now() + 10_000);
    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((t) => window.__animatica?.seek(t), startAt + 3500);
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();

    const thisClipBtn = page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" });
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "Spin" })
      .click();
    await expect(page.locator(".pvnote")).toBeVisible();
    const frozenTime = await page.evaluate(
      () => window.__animatica?.getMovementTimeMs() ?? -1,
    );
    expect(frozenTime).toBeGreaterThanOrEqual(680);

    // Turn layout while Spin runs
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect(page.locator(".pvnote")).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(frozenTime, 0);

    // Return via "This clip": still playing, play/pause button says Pause, time resumes from frozenTime
    await thisClipBtn.click();
    await expect(page.locator(".pvnote")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();
    const resumedTime = await page.evaluate(
      () => window.__animatica?.getMovementTimeMs() ?? -1,
    );
    expect(resumedTime).toBeGreaterThanOrEqual(frozenTime - 5);
    await page.clock.runFor(200);
    const laterTime = await page.evaluate(
      () => window.__animatica?.getMovementTimeMs() ?? -1,
    );
    expect(laterTime).not.toBeCloseTo(resumedTime, 0);

    // Moment ending by itself returns to the open movement
    await page
      .locator(".moments-seg button")
      .filter({ hasText: /^Win$/ })
      .click();
    await expect(page.locator(".pvnote")).toBeVisible();
    const dur = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.momentDurationMs ?? 3000,
    );
    await page.evaluate((d) => window.__animatica?.seek(d + 200), dur);
    await expect(page.locator(".pvnote")).toHaveCount(0);
    await expect(thisClipBtn).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".mov-panel")).toBeVisible();
  });

  test("Slice 6 + 13: Strength changed during Win updates moment without restarting, keeps movement time, Undo works during moment, and Escape twice closes", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Golden crown", "win");
    await pauseIfPlaying(page);
    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((t) => window.__animatica?.seek(t), startAt + 450);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(450, 0);

    // Start Win and pause Win at 300 ms so canvas comparison is deterministic
    // (started and paused inside the page, so that Win can't end in between).
    await startMomentPaused(page, "Win");
    await expect(page.locator(".pvnote")).toBeVisible();
    await page.evaluate(() => window.__animatica?.seek(300));
    const winBefore = await page.locator(".stage canvas").screenshot();

    // Change Strength via real touch drag during Win: 1 gesture = 1 PUT, Win updates without restarting,
    // and crown win's own frozen time stays at 450 ms.
    const cdp = await page.context().newCDPSession(page);
    const strBox = await page.locator("#s-strength").boundingBox();
    if (!strBox) throw new Error("Missing #s-strength box");
    const putsBefore = putCount;
    const sx = strBox.x + strBox.width / 2;
    const sy = strBox.y + strBox.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: sx, y: sy, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: strBox.x + strBox.width - 4, y: sy, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect.poll(() => putCount).toBe(putsBefore + 1);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("180%");
    await expect(page.locator(".pvnote")).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(450, 0);
    const winAfterStrength = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(winBefore, winAfterStrength)).not.toBe(0);

    // Undo during the moment reverts Strength to 100%, keeps Win running and movement time at 450 ms
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await expect(page.locator(".pvnote")).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(450, 0);
    const winAfterUndo = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(winBefore, winAfterUndo)).toBe(0);

    // Escape #1: ends the moment, keeps movement panel open at 450 ms
    await page.keyboard.press("Escape");
    await expect(page.locator(".pvnote")).toHaveCount(0);
    await expect(page.locator(".mov-panel")).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(450, 0);

    // Escape #2: closes movement panel back to Golden crown clip list with focus on win
    await page.keyboard.press("Escape");
    await expect(page.locator(".mov-panel")).toBeHidden();
    await expect(page.locator(".panel-head h2")).toHaveText("Golden crown");
  });

  test("Slice 6 + 13: top bar at 768 and 390 wide with preview note and long movement name gives note priority and truncates path", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const longName =
      "very long movement clip name that should yield with ellipsis";
    const modifiedMotion: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.map((c) =>
            c.id === "guardian-idle" ? { ...c, name: longName } : c,
          ),
        }
      : undefined;
    await mountMockStore(page, {
      ...bundle,
      motion: modifiedMotion,
      title: "Starlight Meadow",
    });

    for (const width of [768, 390]) {
      await page.setViewportSize({ width, height: width <= 760 ? 844 : 900 });
      await page.goto("/");
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();
      await openMovementClip(page, "Pip the fox", longName);
      await page
        .locator(".moments-seg button")
        .filter({ hasText: "Big win" })
        .click();
      await expect(page.locator(".pvnote")).toBeVisible();

      const layoutCheck = await page.evaluate(() => {
        const docOverflow =
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth;
        const bar = document
          .querySelector(".scene-toolbar")
          ?.getBoundingClientRect();
        const note = document.querySelector(".pvnote");
        const noteRect = note?.getBoundingClientRect();
        const crumb = document.querySelector(".selection-crumb");
        const crumbStyle = crumb ? getComputedStyle(crumb) : null;
        const crumbRect =
          crumb && crumbStyle?.display !== "none"
            ? crumb.getBoundingClientRect()
            : null;
        let noteTextClipped = false;
        if (note && noteRect) {
          const walker = document.createTreeWalker(note, NodeFilter.SHOW_TEXT);
          let n: Node | null;
          while ((n = walker.nextNode())) {
            if (!n.textContent?.trim()) continue;
            const parent = n.parentElement;
            if (!parent || getComputedStyle(parent).display === "none")
              continue;
            const range = document.createRange();
            range.selectNodeContents(n);
            const r = range.getBoundingClientRect();
            if (
              r.width > 0 &&
              (r.left < noteRect.left - 1 || r.right > noteRect.right + 1)
            ) {
              noteTextClipped = true;
            }
          }
        }
        return {
          docOverflow,
          noteVisible: Boolean(noteRect && noteRect.width > 0),
          noteTextClipped,
          noteInsideBar: Boolean(
            bar &&
            noteRect &&
            noteRect.left >= bar.left - 1 &&
            noteRect.right <= bar.right + 1,
          ),
          crumbVisible: Boolean(crumbRect && crumbRect.width > 0),
          crumbEllipsis:
            crumbStyle?.textOverflow === "ellipsis" &&
            crumbStyle.overflow === "hidden",
          crumbAfterNote: Boolean(
            !crumbRect || (noteRect && crumbRect.left >= noteRect.right - 1),
          ),
          crumbInsideBar: Boolean(
            !crumbRect || (bar && crumbRect.right <= bar.right + 1),
          ),
        };
      });
      expect(layoutCheck.docOverflow, `overflow at ${width.toString()}`).toBe(
        false,
      );
      expect(
        layoutCheck.noteVisible,
        `note visible at ${width.toString()}`,
      ).toBe(true);
      expect(
        layoutCheck.noteTextClipped,
        `note not clipped at ${width.toString()}`,
      ).toBe(false);
      expect(
        layoutCheck.noteInsideBar,
        `note inside bar at ${width.toString()}`,
      ).toBe(true);
      expect(
        layoutCheck.crumbAfterNote,
        `crumb after note at ${width.toString()}`,
      ).toBe(true);
      expect(
        layoutCheck.crumbInsideBar,
        `crumb inside bar at ${width.toString()}`,
      ).toBe(true);
      if (layoutCheck.crumbVisible) {
        expect(layoutCheck.crumbEllipsis).toBe(true);
      }
    }
  });

  test("Rule 1a (mouse 1440 & held key): Undo and Redo during held press keep press dead until release, then next drag works, and owner check unlocks without keyup", async ({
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
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);

    // Create 0.1 s Hold edit so Ctrl+Z has a step to undo
    await page.locator("#s-hold").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.1 s");
    await expect.poll(() => savedMotions.length).toBe(1);

    const strBox = await page.locator("#s-strength").boundingBox();
    if (!strBox) throw new Error("Missing #s-strength box");
    const cx = strBox.x + strBox.width / 2;
    const cy = strBox.y + strBox.height / 2;

    // 1. Mouse drag + Ctrl+Z while still held: further moves stay 100% with 0 writes
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 35, cy);
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.0 s");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await expect.poll(() => savedMotions.length).toBe(2);
    const putsAfterUndo = savedMotions.length;

    await page.mouse.move(cx + 55, cy);
    await page.mouse.move(cx + 66, cy);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(await page.locator("#s-strength").inputValue()).toBe("100");
    expect(savedMotions.length).toBe(putsAfterUndo);
    await page.mouse.up();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(savedMotions.length).toBe(putsAfterUndo);

    // 2. Mouse drag + Redo (Control+y) while still held: further moves stay 100% with 0 writes
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 35, cy);
    await page.keyboard.press("Control+y");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.1 s");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    await expect.poll(() => savedMotions.length).toBe(putsAfterUndo + 1);
    const putsAfterRedo = savedMotions.length;

    await page.mouse.move(cx + 55, cy);
    await page.mouse.move(cx + 66, cy);
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(await page.locator("#s-strength").inputValue()).toBe("100");
    expect(savedMotions.length).toBe(putsAfterRedo);
    await page.mouse.up();
    expect(savedMotions.length).toBe(putsAfterRedo);

    // 3. Held key + Ctrl+Z while still held: further repeats stay 100% with 0 writes
    await page.locator("#s-strength").focus();
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.0 s");
    await expect.poll(() => savedMotions.length).toBe(putsAfterRedo + 1);
    const putsAfterKeyUndo = savedMotions.length;
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(savedMotions.length).toBe(putsAfterKeyUndo);
    await page.keyboard.up("ArrowRight");

    // 4. Normal drag after release makes exactly 1 Undo step
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 35, cy);
    await page.mouse.up();
    await expect.poll(() => savedMotions.length).toBe(putsAfterKeyUndo + 1);
    expect(
      Number(await page.locator("#s-strength").inputValue()),
    ).toBeGreaterThan(100);
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
  });

  test("Rule 1c: owner check unlocks disappeared key control before keyup", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    // Owner-check path proven WITHOUT keyup: hold Right on Repeat from on cheer ->
    // Ctrl+Z removes Repeat -> BEFORE releasing Right, mouse-drag Strength immediately works!
    await openMovementClip(page, "Pip the fox", "cheer");
    await pauseIfPlaying(page);
    await page.locator(".mov-panel button[role='switch']").click();
    const hdA = page.locator(".mov-strip .hd.a");
    await expect(hdA).toBeVisible();
    await hdA.focus();
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("Control+z");
    await expect(hdA).toHaveCount(0);
    // Deliberately do NOT release ArrowRight yet — drag Strength with mouse!
    const cheerStrBox = await page.locator("#s-strength").boundingBox();
    if (!cheerStrBox) throw new Error("Missing cheer #s-strength");
    await page.mouse.move(
      cheerStrBox.x + cheerStrBox.width / 2,
      cheerStrBox.y + cheerStrBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      cheerStrBox.x + cheerStrBox.width / 2 + 35,
      cheerStrBox.y + cheerStrBox.height / 2,
    );
    await page.mouse.up();
    expect(
      Number(await page.locator("#s-strength").inputValue()),
    ).toBeGreaterThan(100);
    await page.keyboard.up("ArrowRight");
  });

  test("Rule 1b (touch 390): Undo and layout switch during held touch drag keep press dead until release, then next touch drag makes 1 Undo step", async ({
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "idle");
    await pauseIfPlaying(page);

    await page.locator("#s-hold").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.1 s");
    await expect.poll(() => savedMotions.length).toBe(1);

    const cdp = await page.context().newCDPSession(page);
    const getCenter = async () => {
      const box = await page.locator("#s-strength").boundingBox();
      if (!box) throw new Error("Missing #s-strength box");
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    // 1. Touch drag + Ctrl+Z while still touching: further touchMoves stay 100% with 0 writes
    const c1 = await getCenter();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: c1.x, y: c1.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c1.x + 35, y: c1.y, id: 1 }],
    });
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.0 s");
    await expect.poll(() => savedMotions.length).toBe(2);
    const putsAfterUndo = savedMotions.length;

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c1.x + 55, y: c1.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c1.x + 66, y: c1.y, id: 1 }],
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(await page.locator("#s-strength").inputValue()).toBe("100");
    expect(savedMotions.length).toBe(putsAfterUndo);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    expect(savedMotions.length).toBe(putsAfterUndo);

    // 2. Touch drag + layout switch while still touching: further touchMoves stay 100% with 0 writes
    const c2 = await getCenter();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: c2.x, y: c2.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c2.x + 35, y: c2.y, id: 1 }],
    });
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    const c2After = await getCenter();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c2After.x + 55, y: c2After.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c2After.x + 66, y: c2After.y, id: 1 }],
    });
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
    expect(await page.locator("#s-strength").inputValue()).toBe("100");
    expect(savedMotions.length).toBe(putsAfterUndo);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(savedMotions.length).toBe(putsAfterUndo);

    // 3. Normal touch drag after release makes exactly 1 Undo step
    const c3 = await getCenter();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: c3.x, y: c3.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: c3.x + 40, y: c3.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect.poll(() => savedMotions.length).toBe(putsAfterUndo + 1);
    expect(
      Number(await page.locator("#s-strength").inputValue()),
    ).toBeGreaterThan(100);
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-strength"]')).toHaveText("100%");
  });

  test("Rule 2a (with moment): cancelling or undoing a shorter Length during Spin restores 950 ms and exact canvas pixels", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const singleCheer: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-cheer"),
        }
      : undefined;
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      motion: singleCheer,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await pauseIfPlaying(page);
    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((t) => window.__animatica?.seek(t), startAt + 950);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(950, 0);
    const shotBefore = await page.locator(".stage canvas").screenshot();

    const thisClipBtn = page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" });

    // 1. Escape during Spin after temporarily shortening Length to 0.3 s
    await startMomentPaused(page, "Spin");
    const lenBox = await page.locator("#s-len").boundingBox();
    if (!lenBox) throw new Error("Missing #s-len box");
    const puts0 = putCount;
    await page.mouse.move(lenBox.x + 2, lenBox.y + lenBox.height / 2);
    await page.mouse.down();
    await expect(page.locator('output[for="s-len"]')).toHaveText("0.3 s");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator('output[for="s-len"]')).toHaveText("1.4 s");
    expect(putCount).toBe(puts0);
    await thisClipBtn.click();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(950, 0);
    await expect(
      page.getByRole("button", { name: "Play everything" }),
    ).toBeVisible();
    const shotAfterEsc = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBefore, shotAfterEsc)).toBe(0);

    // 2. Commit 0.3 s during Spin then Undo before returning to This clip
    await startMomentPaused(page, "Spin");
    await page.mouse.move(lenBox.x + 2, lenBox.y + lenBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('output[for="s-len"]')).toHaveText("0.3 s");
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-len"]')).toHaveText("1.4 s");
    await thisClipBtn.click();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(950, 0);
    const shotAfterUndo = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBefore, shotAfterUndo)).toBe(0);
  });

  test("Rule 2b (without moment): cancelling or undoing a shorter Length while paused restores 950 ms and exact canvas pixels", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const singleCheer: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-cheer"),
        }
      : undefined;
    await mountMockStore(page, {
      ...bundle,
      motion: singleCheer,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await pauseIfPlaying(page);
    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((t) => window.__animatica?.seek(t), startAt + 950);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(950, 0);
    const shotBefore = await page.locator(".stage canvas").screenshot();

    const lenBox = await page.locator("#s-len").boundingBox();
    if (!lenBox) throw new Error("Missing #s-len box");

    // 1. Drag Length to 0.3 s, then Escape
    await page.mouse.move(lenBox.x + 2, lenBox.y + lenBox.height / 2);
    await page.mouse.down();
    await expect(page.locator('output[for="s-len"]')).toHaveText("0.3 s");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator('output[for="s-len"]')).toHaveText("1.4 s");
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(950, 0);
    const shotAfterEsc = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBefore, shotAfterEsc)).toBe(0);

    // 2. Commit 0.3 s, then Undo while still paused
    await page.mouse.move(lenBox.x + 2, lenBox.y + lenBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('output[for="s-len"]')).toHaveText("0.3 s");
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-len"]')).toHaveText("1.4 s");
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(950, 0);
    const shotAfterUndo = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBefore, shotAfterUndo)).toBe(0);
  });

  test("Rule 3a: hidden movement -> Spin -> visible layout -> This clip -> Play runs from 0 (portrait->landscape and landscape->portrait)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const singleCheer: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-cheer"),
        }
      : undefined;

    // 1. Hidden in Portrait -> Spin -> Landscape -> This clip -> Play runs from 0
    const hiddenInPortrait = structuredClone(bundle.scene);
    const pGuardian = hiddenInPortrait.layouts.portrait?.placements.guardian;
    if (!pGuardian) throw new Error("Missing portrait guardian placement");
    pGuardian.visible = false;

    await mountMockStore(page, {
      ...bundle,
      scene: hiddenInPortrait,
      motion: singleCheer,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await pauseIfPlaying(page);
    await expect(page.locator(".mov-panel .panel-sub")).not.toContainText(
      "Played live",
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBeNull();

    await startMomentPaused(page, "Spin");
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" })
      .click();
    await expect(page.locator(".mov-panel .panel-sub")).toContainText(
      "Played live",
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBeCloseTo(0, 0);
    await page.getByRole("button", { name: "Play everything" }).click();
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();
    const afterPlay1 = await page.evaluate(() => ({
      raf: window.__animatica?.getLiveStats()?.rafScheduled ?? false,
      startAt: window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    }));
    expect(afterPlay1.raf).toBe(true);
    await page.evaluate(
      (s) => window.__animatica?.seek(s + 350),
      afterPlay1.startAt,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeGreaterThanOrEqual(350);

    // 2. Reverse: hidden in Landscape -> Spin -> Portrait -> This clip -> Play runs from 0
    const hiddenInLandscape = structuredClone(bundle.scene);
    const lGuardian = hiddenInLandscape.layouts.landscape.placements.guardian;
    if (!lGuardian) throw new Error("Missing landscape guardian placement");
    lGuardian.visible = false;

    await mountMockStore(page, {
      ...bundle,
      scene: hiddenInLandscape,
      motion: singleCheer,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await pauseIfPlaying(page);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBeNull();

    await startMomentPaused(page, "Spin");
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" })
      .click();
    await expect(page.locator(".mov-panel .panel-sub")).toContainText(
      "Played live",
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBeCloseTo(0, 0);
    await page.getByRole("button", { name: "Play everything" }).click();
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();
    const afterPlay2 = await page.evaluate(() => ({
      raf: window.__animatica?.getLiveStats()?.rafScheduled ?? false,
      startAt: window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    }));
    expect(afterPlay2.raf).toBe(true);
    await page.evaluate(
      (s) => window.__animatica?.seek(s + 350),
      afterPlay2.startAt,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeGreaterThanOrEqual(350);
  });

  test("Rule 3b: visible movement -> Spin -> hidden layout -> This clip stops playing and shows hidden notice -> back to visible layout brings it to life", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const singleCheer: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-cheer"),
        }
      : undefined;
    const hiddenInPortrait = structuredClone(bundle.scene);
    const pGuardian = hiddenInPortrait.layouts.portrait?.placements.guardian;
    if (!pGuardian) throw new Error("Missing portrait guardian placement");
    pGuardian.visible = false;

    await mountMockStore(page, {
      ...bundle,
      scene: hiddenInPortrait,
      motion: singleCheer,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await expect(page.locator(".mov-panel .panel-sub")).toContainText(
      "Played live",
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).not.toBeNull();

    // Enter Spin, turn to Portrait (where Pip is hidden), return via This clip
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "Spin" })
      .click();
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" })
      .click();

    await expect(page.locator(".mov-panel .panel-sub")).not.toContainText(
      "Played live",
    );
    await expect(page.locator(".mov-panel .panel-sub")).toContainText(
      /layout|visible|shown/i,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBeNull();

    // Turn back to Landscape: movement comes back to life
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect(page.locator(".mov-panel .panel-sub")).toContainText(
      "Played live",
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).not.toBeNull();
    const afterReturn = await page.evaluate(() => ({
      raf: window.__animatica?.getLiveStats()?.rafScheduled ?? false,
      startAt: window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    }));
    expect(afterReturn.raf).toBe(true);
    await page.evaluate(
      (s) => window.__animatica?.seek(s + 350),
      afterReturn.startAt,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeGreaterThanOrEqual(350);
  });

  test("Rule 4: first finger continues from exact native value across 390, 768, and 1440 with zero change on vertical move and exact return", async ({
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

    const cases: readonly {
      readonly width: number;
      readonly height: number;
      readonly dx: number;
    }[] = [
      { width: 390, height: 844, dx: 45 },
      { width: 768, height: 900, dx: 40 },
      { width: 1440, height: 900, dx: 35 },
    ];

    for (const c of cases) {
      await page.setViewportSize({ width: c.width, height: c.height });
      await page.goto("/");
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();
      await openMovementClip(page, "Pip the fox", "idle");
      await pauseIfPlaying(page);

      const cdp = await page.context().newCDPSession(page);
      const box = await page.locator("#s-strength").boundingBox();
      if (!box) throw new Error(`Missing #s-strength at ${c.width.toString()}`);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const x1 = cx + c.dx;

      // Move finger 1 from center to x1 and record native value
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: cx, y: cy, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x1, y: cy, id: 1 }],
      });
      const nativeVal = Number(await page.locator("#s-strength").inputValue());
      expect(nativeVal).toBeGreaterThan(100);

      // Add finger 2, move left, and lift finger 2 FIRST
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { x: x1, y: cy, id: 1 },
          { x: cx - 24, y: cy, id: 2 },
        ],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: x1, y: cy, id: 1 },
          { x: cx - 45, y: cy, id: 2 },
        ],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [{ x: cx - 45, y: cy, id: 2 }],
      });

      // Pure vertical 1 px move at exact same x1 must NOT change step
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x1, y: cy + 1, id: 1 }],
      });
      expect(
        Number(await page.locator("#s-strength").inputValue()),
        `vertical 1px at ${c.width.toString()}px`,
      ).toBe(nativeVal);

      // Moving further right changes value, and returning to exact x1 restores nativeVal
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x1 + 26, y: cy + 1, id: 1 }],
      });
      await expect
        .poll(async () =>
          Number(await page.locator("#s-strength").inputValue()),
        )
        .toBeGreaterThan(nativeVal);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x1, y: cy + 1, id: 1 }],
      });
      await expect
        .poll(
          async () => Number(await page.locator("#s-strength").inputValue()),
          { message: `return to x1 at ${c.width.toString()}px` },
        )
        .toBe(nativeVal);

      const putsBefore = savedMotions.length;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect.poll(() => savedMotions.length).toBe(putsBefore + 1);
      const savedClip = savedMotions
        .at(-1)
        ?.clips.find(
          (cl) => cl.id === "guardian-idle" && cl.kind === "movement",
        );
      expect(
        savedClip?.kind === "movement"
          ? Math.round(savedClip.strength * 100)
          : 0,
      ).toBe(nativeVal);
    }
  });

  test("Rule 2 & 3 effect/sequence check: paused effect and sequence preserve time on shorten+Undo, and hidden effect plays after Spin+layout+This clip", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const hiddenInPortrait = structuredClone(bundle.scene);
    const pGuardian = hiddenInPortrait.layouts.portrait?.placements.guardian;
    if (!pGuardian) throw new Error("Missing portrait guardian placement");
    pGuardian.visible = false;

    const fxOnGuardian: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: [
            ...bundle.motion.clips,
            {
              kind: "effect",
              id: "fx-pip-glow",
              name: "pip glow",
              place: { kind: "element", id: "guardian" },
              length: 2000,
              recipe: {
                kind: "glow",
                color: 0xffc53a,
                opacity: 0.7,
                radius: 60,
              },
            },
          ],
        }
      : undefined;

    await mountMockStore(page, {
      ...bundle,
      scene: hiddenInPortrait,
      motion: fxOnGuardian,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    // 1. Effect Rule 3: hidden in Portrait -> Spin -> Landscape -> This clip -> Play mounts and runs
    await page.getByRole("button", { name: "Elements" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /The scene/i })
      .click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /pip glow/i })
      .first()
      .click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await pauseIfPlaying(page);
    expect(
      await page.evaluate(
        () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
      ),
    ).toBeNull();

    await startMomentPaused(page, "Spin");
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" })
      .click();
    const fxStartAfterReturn = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
    );
    expect(fxStartAfterReturn).not.toBeNull();

    // 2. Effect Rule 2 (with moment): paused at +1400 ms -> Spin -> shorten Lasts to 0.5 s -> Undo -> This clip preserves +1400 ms
    await page.evaluate(
      (s) => window.__animatica?.seek(s + 1400),
      fxStartAfterReturn ?? 0,
    );
    await startMomentPaused(page, "Spin");
    const lastsBox = await page.locator("#fx-lasts").boundingBox();
    if (!lastsBox) throw new Error("Missing #fx-lasts");
    await page.mouse.move(lastsBox.x + 2, lastsBox.y + lastsBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.press("Control+z");
    await page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" })
      .click();
    const fxElapsedAfter = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      if (!s || s.activeSoloStartAt === null) return -1;
      return s.clockMs - s.activeSoloStartAt;
    });
    expect(fxElapsedAfter).toBeCloseTo(1400, 0);

    // 3. Sequence Rule 2 (without moment): paused big win at 1800 ms -> shorten Lasts -> Undo restores 1800 ms
    await page.locator(".panel-back").click();
    await page
      .locator(".details .clip")
      .filter({ hasText: /big win/i })
      .first()
      .click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seekSequence(1800));
    expect(
      await page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? -1),
    ).toBeCloseTo(1800, 0);
    const seqLenBox = await page.locator("#s-q-len").boundingBox();
    if (!seqLenBox) throw new Error("Missing #s-q-len");
    await page.mouse.move(seqLenBox.x + 2, seqLenBox.y + seqLenBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.press("Control+z");
    expect(
      await page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? -1),
    ).toBeCloseTo(1800, 0);
  });

  test("Fifth-review Test 2 (1440 & 390): paused cheer in its 0.5 s pause stays at right edge during Spin, returns to 1400 ms with identical pixels, and finishes remaining pause on Play", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const singleCheer: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-cheer"),
        }
      : undefined;

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.clock.install();
      await mountMockStore(page, {
        ...bundle,
        motion: singleCheer,
        title: "Starlight Meadow",
      });
      await page.setViewportSize(vp);
      await page.goto("/");
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();

      if (vp.width < 600) {
        await page.getByRole("radio", { name: "Landscape" }).click();
        await page.getByRole("button", { name: "Elements" }).click();
      }
      await openMovementClip(page, "Pip the fox", "cheer");
      await pauseIfPlaying(page);
      await page.clock.pauseAt(Date.now() + 10_000);

      const startAt = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
      );
      // 150 ms into the 500 ms pause after 1400 ms cheer -> 350 ms of pause remain
      await page.evaluate((t) => window.__animatica?.seek(t), startAt + 1550);
      await page.clock.runFor(32);

      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(1400, 0);
      const readPlayhead = () =>
        page.evaluate(() => {
          const track =
            document.querySelector<HTMLElement>(".mov-strip .track");
          const play = document.querySelector<HTMLElement>(".mov-strip .play");
          const match = play?.style.transform.match(
            /translateX\(([-0-9.]+)px\)/,
          );
          return {
            width: track?.getBoundingClientRect().width ?? 0,
            x: match ? Number(match[1]) : -1,
          };
        });
      const headBefore = await readPlayhead();
      expect(headBefore.width).toBeGreaterThan(200);
      expect(Math.abs(headBefore.x - headBefore.width)).toBeLessThanOrEqual(2);

      const shotBefore = await page.locator(".stage canvas").screenshot();

      // Spin: playhead stays at the right edge while Spin runs
      await page
        .locator(".moments-seg button")
        .filter({ hasText: "Spin" })
        .click();
      await page.clock.runFor(32);
      const clockDuringSpin = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
      );
      await page.evaluate(
        (t) => window.__animatica?.seek(t),
        clockDuringSpin + 400,
      );
      await page.clock.runFor(32);

      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(1400, 0);
      const headDuringSpin = await readPlayhead();
      expect(Math.abs(headDuringSpin.x - headBefore.x)).toBeLessThanOrEqual(2);

      // Back to This clip: 1400 ms, paused, pixel-identical canvas
      await page
        .locator(".moments-seg button")
        .filter({ hasText: "This clip" })
        .click();
      await page.clock.runFor(32);

      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(1400, 0);
      await expect(
        page.getByRole("button", { name: "Play everything" }),
      ).toBeVisible();
      const headAfter = await readPlayhead();
      expect(Math.abs(headAfter.x - headBefore.x)).toBeLessThanOrEqual(2);
      const shotAfter = await page.locator(".stage canvas").screenshot();
      expect(Buffer.compare(shotBefore, shotAfter)).toBe(0);

      // Play: remaining 350 ms of pause pass before the next round starts
      await page.getByRole("button", { name: "Play everything" }).click();
      const clockAtPlay = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
      );
      await page.evaluate(
        (t) => window.__animatica?.seek(t),
        clockAtPlay + 200,
      );
      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(1400, 0);
      await page.evaluate(
        (t) => window.__animatica?.seek(t),
        clockAtPlay + 349,
      );
      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(1400, 0);
      await page.evaluate(
        (t) => window.__animatica?.seek(t),
        clockAtPlay + 350,
      );
      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(0, 0);
      await page.evaluate(
        (t) => window.__animatica?.seek(t),
        clockAtPlay + 450,
      );
      expect(
        await page.evaluate(
          () => window.__animatica?.getMovementTimeMs() ?? -1,
        ),
      ).toBeCloseTo(100, 0);
    }
  });

  test("Fifth-review Test 3: playing inside the 0.5 s pause across Spin and cancelled Length change without a moment preserve the remaining pause", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const singleCheer: MotionDocument | undefined = bundle.motion
      ? {
          ...bundle.motion,
          clips: bundle.motion.clips.filter((c) => c.id === "guardian-cheer"),
        }
      : undefined;

    await page.clock.install();
    await mountMockStore(page, {
      ...bundle,
      motion: singleCheer,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await openMovementClip(page, "Pip the fox", "cheer");
    await page.clock.pauseAt(Date.now() + 10_000);
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();

    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    // 1. Playing inside the pause (150 ms in, 350 ms left) -> Spin -> This clip
    await page.evaluate((t) => window.__animatica?.seek(t), startAt + 1550);
    await page.clock.runFor(32);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);

    await page
      .locator(".moments-seg button")
      .filter({ hasText: "Spin" })
      .click();
    await page.clock.runFor(32);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);

    await page
      .locator(".moments-seg button")
      .filter({ hasText: "This clip" })
      .click();
    await page.clock.runFor(32);
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);

    const afterPlayStats = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        clockMs: s?.clockMs ?? 0,
        startAt: s?.activeSoloStartAt ?? 0,
      };
    });
    const remainingMs =
      1900 - (afterPlayStats.clockMs - afterPlayStats.startAt);
    expect(remainingMs).toBeGreaterThan(250);
    expect(remainingMs).toBeLessThanOrEqual(350);
    // 1 ms before pause ends: still at 1400
    await page.evaluate(
      (t) => window.__animatica?.seek(t),
      afterPlayStats.clockMs + remainingMs - 1,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);
    // Exact pause end: next round starts at 0, then 100 ms later at 100
    await page.evaluate(
      (t) => window.__animatica?.seek(t),
      afterPlayStats.clockMs + remainingMs,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(0, 0);
    await page.evaluate(
      (t) => window.__animatica?.seek(t),
      afterPlayStats.clockMs + remainingMs + 100,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(100, 0);

    // 2. Cancelled Length change without a moment while paused inside the pause
    await pauseIfPlaying(page);
    const startAt2 = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? 0,
    );
    await page.evaluate((t) => window.__animatica?.seek(t), startAt2 + 1550);
    await page.clock.runFor(32);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);
    const shotBeforeEsc = await page.locator(".stage canvas").screenshot();

    const lenBox = await page.locator("#s-len").boundingBox();
    if (!lenBox) throw new Error("Missing #s-len box");
    await page.mouse.move(lenBox.x + 2, lenBox.y + lenBox.height / 2);
    await page.mouse.down();
    await expect(page.locator('output[for="s-len"]')).toHaveText("0.3 s");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator('output[for="s-len"]')).toHaveText("1.4 s");
    await page.clock.runFor(32);

    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);
    const shotAfterEsc = await page.locator(".stage canvas").screenshot();
    expect(Buffer.compare(shotBeforeEsc, shotAfterEsc)).toBe(0);

    // Play after Escape: remaining 350 ms of pause still pass before next round starts
    await page.getByRole("button", { name: "Play everything" }).click();
    const clockAfterEsc = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
    );
    await page.evaluate(
      (t) => window.__animatica?.seek(t),
      clockAfterEsc + 200,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(1400, 0);
    await page.evaluate(
      (t) => window.__animatica?.seek(t),
      clockAfterEsc + 350,
    );
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? -1),
    ).toBeCloseTo(0, 0);
  });

  test("Item J: a fresh non-repeating keydown after a missed keyup clears cancelledKeys while repeats stay dead", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page.locator(".rail-row", { hasText: "Pip the fox" }).click();
    await page.locator(".clip", { hasText: "idle" }).click();
    await pauseIfPlaying(page);

    const hold = page.locator("#s-hold");
    const strength = page.locator("#s-strength");
    await hold.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.1 s");

    // Hold ArrowRight on Strength via CDP (missed keyup), undo it (marks ArrowRight cancelled), then blur
    const cdp = await page.context().newCDPSession(page);
    await strength.focus();
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "ArrowRight",
      code: "ArrowRight",
      windowsVirtualKeyCode: 39,
    });
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.0 s");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));

    // A repeating keydown of that ended press stays dead
    await hold.focus();
    await hold.evaluate((el) => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.0 s");

    // A fresh non-repeating press clears the old mark and works on the first press
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('output[for="s-hold"]')).toHaveText("0.1 s");
  });

  test("Item L / Finding 1: ended contact never changes Strength across all 5 input orders (two fingers, mouse->finger, finger->mouse, mouse->key, finger->key)", async ({
    page,
  }) => {
    const puts: MotionDocument[] = [];
    const bundle = loadBundle(sampleRoot);
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut: (body) => {
        if (body.motion) puts.push(structuredClone(body.motion));
      },
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page.locator(".rail-row", { hasText: "Pip the fox" }).click();
    await page.locator(".clip", { hasText: "idle" }).click();
    await pauseIfPlaying(page);

    const cdp = await page.context().newCDPSession(page);
    const str = page.locator("#s-strength");
    const strOut = page.locator('output[for="s-strength"]');
    const box = await str.boundingBox();
    if (!box) throw new Error("Missing #s-strength box");
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    const readSavedStrength = (
      doc: MotionDocument | undefined,
    ): number | null => {
      const clip = doc?.clips.find(
        (c) =>
          c.kind === "movement" &&
          c.name === "idle" &&
          c.target.kind === "element" &&
          c.target.id === "guardian",
      );
      return clip && clip.kind === "movement" ? clip.strength : null;
    };

    const orders = [
      "two-fingers",
      "mouse-then-finger",
      "finger-then-mouse",
      "mouse-then-key",
      "finger-then-key",
    ] as const;

    for (const order of orders) {
      // Reset Strength to 100% first, then seed an undoable edit on Hold so Ctrl+Z undoes Hold (not Strength).
      if ((await strOut.textContent()) !== "100%") {
        const resetPuts = puts.length;
        await str.fill("100");
        await expect.poll(() => puts.length).toBe(resetPuts + 1);
      }
      await expect(strOut).toHaveText("100%");
      await page.locator("#s-hold").focus();
      const holdBefore = puts.length;
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => puts.length).toBe(holdBefore + 1);

      const firstIsTouch =
        order === "two-fingers" ||
        order === "finger-then-mouse" ||
        order === "finger-then-key";
      const secondIsTouch =
        order === "two-fingers" || order === "mouse-then-finger";
      const secondIsMouse = order === "finger-then-mouse";
      const secondIsKey =
        order === "mouse-then-key" || order === "finger-then-key";

      // 1. First contact drags right from center (+35 px), then Ctrl+Z ends it while still held.
      if (firstIsTouch) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: cx, y: cy, id: 1 }],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: cx + 35, y: cy, id: 1 }],
        });
      } else {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: cx,
          y: cy,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: cx + 35,
          y: cy,
          button: "left",
          buttons: 1,
        });
      }
      const putsBeforeUndo = puts.length;
      await page.keyboard.press("Control+z");
      await expect(strOut).toHaveText("100%");
      // The Undo's own save can arrive after the text has changed.
      await expect.poll(() => puts.length).toBe(putsBeforeUndo + 1);

      const putsBeforeSecond = puts.length;

      // 2. Open second press sets a new value (< 100%).
      if (order === "two-fingers") {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [
            { x: cx + 35, y: cy, id: 1 },
            { x: cx - 25, y: cy, id: 2 },
          ],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [
            { x: cx + 35, y: cy, id: 1 },
            { x: cx - 45, y: cy, id: 2 },
          ],
        });
      } else if (order === "mouse-then-finger") {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: cx - 25, y: cy, id: 2 }],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: cx - 45, y: cy, id: 2 }],
        });
      } else if (secondIsMouse) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: cx - 25,
          y: cy,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: cx - 45,
          y: cy,
          button: "left",
          buttons: 1,
        });
      } else if (secondIsKey) {
        await str.focus();
        await page.keyboard.down("ArrowLeft");
      }

      const expectedPctText = (await strOut.textContent())?.trim() ?? "";
      const expectedPct = Number(expectedPctText.replace("%", ""));
      expect(
        expectedPct,
        `${order}: second press must lower Strength`,
      ).toBeLessThan(100);
      expect(puts.length, `${order}: no save while open press is held`).toBe(
        putsBeforeSecond,
      );

      // 3. Move the still-held ENDED first contact far right (+65 px): must NOT change value or save.
      if (order === "two-fingers") {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [
            { x: cx + 65, y: cy, id: 1 },
            { x: cx - 45, y: cy, id: 2 },
          ],
        });
      } else if (firstIsTouch) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: cx + 65, y: cy, id: 1 }],
        });
      } else {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: cx + 65,
          y: cy,
          button: "left",
          buttons: 1,
        });
      }
      await expect(strOut, `${order}: ended contact move ignored`).toHaveText(
        expectedPctText,
      );
      expect(puts.length, `${order}: ended contact move saves nothing`).toBe(
        putsBeforeSecond,
      );

      // 4. Lift the ended first contact: must change NOTHING and save NOTHING.
      if (order === "two-fingers") {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [{ x: cx + 65, y: cy, id: 1 }],
        });
      } else if (firstIsTouch) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [{ x: cx + 65, y: cy, id: 1 }],
        });
      } else {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: cx + 65,
          y: cy,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
      }
      await expect(
        strOut,
        `${order}: lifting ended contact keeps value`,
      ).toHaveText(expectedPctText);
      expect(puts.length, `${order}: lifting ended contact saves nothing`).toBe(
        putsBeforeSecond,
      );

      // 5. Release the open second press: produces EXACTLY ONE save with expectedPct / 100.
      if (secondIsTouch) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [{ x: cx - 45, y: cy, id: 2 }],
        });
      } else if (secondIsMouse) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: cx - 45,
          y: cy,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
      } else if (secondIsKey) {
        await page.keyboard.up("ArrowLeft");
      }

      await expect
        .poll(() => puts.length, { message: `${order}: exactly 1 save` })
        .toBe(putsBeforeSecond + 1);
      await expect(strOut).toHaveText(expectedPctText);
      expect(readSavedStrength(puts.at(-1))).toBeCloseTo(expectedPct / 100, 4);
    }
  });
});
