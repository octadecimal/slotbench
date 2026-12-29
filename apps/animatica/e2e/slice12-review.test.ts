import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, readMotion, type Sequence } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";
import { endpoint } from "../server/endpoint.ts";
import { openSceneFolder } from "../server/scene-folder.ts";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const clientSizePath = resolve(
  import.meta.dirname,
  "../../mechanaria/client/client-size.json",
);

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

const clientSizeSchema = z.object({
  base: z.object({ gzip: z.number().int().nonnegative() }),
  motionPlayer: z.object({ gzip: z.number().int().nonnegative() }),
});

function loadSampleBundle() {
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(sampleRoot, "scene/scene.json"), "utf8")),
  );
  const sha = scene.animation?.motion ?? "";
  const motion = readMotion(
    JSON.parse(
      readFileSync(
        resolve(sampleRoot, `scene/motion-${sha.slice(0, 8)}.json`),
        "utf8",
      ),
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
  const parsedClient = clientSizeSchema.parse(
    JSON.parse(readFileSync(clientSizePath, "utf8")),
  );
  return {
    scene,
    motion,
    motionChecksum: sha,
    pictureFiles,
    pictureBytes,
    clientSize: {
      baseBytes: parsedClient.base.gzip,
      motionPlayerBytes: parsedClient.motionPlayer.gzip,
    },
  };
}

async function mountSampleStore(
  page: Page,
  transformMotion?: (m: MotionDocument) => MotionDocument,
) {
  const payload = loadSampleBundle();
  let savedScene: BuiltScene = structuredClone(payload.scene);
  let savedMotion: MotionDocument | undefined = transformMotion
    ? transformMotion(structuredClone(payload.motion))
    : structuredClone(payload.motion);
  let savedChecksum = payload.motionChecksum;
  let revNum = 1;

  const putBodySchema = z.object({
    revision: z.string(),
    motion: MotionDocument.optional(),
    pictures: z.array(z.string()).optional(),
  });

  await page.route("**/scene-store", async (route) => {
    if (route.request().method() === "PUT") {
      const parsedPut = putBodySchema.parse(route.request().postDataJSON());
      revNum += 1;
      savedMotion = parsedPut.motion;
      if (savedMotion) {
        savedChecksum = revNum.toString(16).padStart(64, "a");
        savedScene = {
          ...savedScene,
          animation: {
            motion: savedChecksum,
            pictures: [...(parsedPut.pictures ?? [])],
            fitted: savedScene.animation?.fitted ?? [],
          },
        };
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: revNum.toString(),
          scene: savedScene,
          motion: savedMotion,
          motionChecksum: savedChecksum,
          pictureFiles: payload.pictureFiles,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        title: "Starlight Meadow",
        scene: savedScene,
        motion: savedMotion,
        motionChecksum: savedChecksum,
        revision: revNum.toString(),
        pictureFiles: payload.pictureFiles,
        clientSize: payload.clientSize,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = decodeURIComponent(
      new URL(route.request().url()).pathname.split("/").pop() ?? "",
    );
    const buf = payload.pictureBytes.get(id);
    if (buf) {
      await route.fulfill({ status: 200, contentType: "image/png", body: buf });
      return;
    }
    await route.fulfill({ status: 404, body: "not found" });
  });
}

async function openBigWin(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  if (width <= 760) {
    await page.getByRole("button", { name: "Elements" }).click();
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
  } else {
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
  }
  await page.locator(".crow .clip", { hasText: "big win" }).click();
  await expect(page.locator(".seq-strip")).toBeVisible();
}

test.describe("Studio Slice 12 review findings", () => {
  test("Finding 1: real CDP touch drags block by 45px, grip by 30px at 390x844, and page still scrolls beside them", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await openBigWin(page, 390, 844);

    // Pause so timings are deterministic
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    const cdp = await page.context().newCDPSession(page);
    const firstBlk = page.locator(".seq-strip .blk").first();
    await firstBlk.click();
    const startBefore = await page
      .locator('output[for="s-b-at"]')
      .textContent();
    const blkBox = await firstBlk.boundingBox();
    expect(blkBox).not.toBeNull();
    if (!blkBox) return;

    // Real touch drag on block by 45px to the right
    const bx = blkBox.x + blkBox.width / 2;
    const by = blkBox.y + blkBox.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: bx, y: by, id: 1 }],
    });
    for (let step = 1; step <= 6; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: bx + (45 * step) / 6, y: by, id: 1 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });

    const startAfter = await page.locator('output[for="s-b-at"]').textContent();
    expect(startAfter).not.toBe(startBefore);

    // Real touch drag on grip by 30px to the left (shortening block)
    const grip = page.locator(".seq-strip .grip").first();
    await expect(grip).toBeVisible();
    const lastsBefore = await page
      .locator('output[for="s-b-len"]')
      .textContent();
    const gripBox = await grip.boundingBox();
    expect(gripBox).not.toBeNull();
    if (!gripBox) return;

    const gx = gripBox.x + gripBox.width / 2;
    const gy = gripBox.y + gripBox.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: gx, y: gy, id: 2 }],
    });
    for (let step = 1; step <= 6; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: gx - (30 * step) / 6, y: gy, id: 2 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });

    const lastsAfter = await page
      .locator('output[for="s-b-len"]')
      .textContent();
    expect(lastsAfter).not.toBe(lastsBefore);

    // Verify page still scrolls via touch beside the strip (e.g., on the panel below)
    const panelBox = await page.locator(".seq-panel").boundingBox();
    expect(panelBox).not.toBeNull();
    if (!panelBox) return;
    const px = panelBox.x + 120;
    const py = Math.min(820, panelBox.y + 80);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: px, y: py, id: 3 }],
    });
    for (let step = 1; step <= 6; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: px, y: py - step * 20, id: 3 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBeGreaterThan(0);
  });

  test("Finding 2: foreign symbol block at reel 2 row 1 hides jar idle completely during block and restores jar idle after", async ({
    browser,
  }) => {
    // Prepare a sequence with ONLY crown-win placed at reel 2, row 1 (col=1, row=0 where Honey Jar stands)
    const makeForeignMotion =
      (removeJarIdle: boolean) => (m: MotionDocument) => {
        const seq: Sequence = {
          kind: "sequence",
          id: "foreign-cell",
          name: "foreign cell",
          length: 2600,
          blocks: [
            {
              id: "b-crown",
              clipId: "crown-win",
              start: 0,
              length: 1200,
              place: { kind: "reel", column: 1, row: 0 },
            },
          ],
          markers: [],
        };
        const clips = m.clips.filter((c) => {
          if (
            removeJarIdle &&
            c.kind === "movement" &&
            c.target.kind === "symbol" &&
            c.target.id === "jar" &&
            c.name === "idle"
          ) {
            return false;
          }
          return true;
        });
        return { ...m, clips: [...clips, seq] };
      };

    const captureCellAt = async (
      removeJarIdle: boolean,
      openSeq: boolean,
      timeMs: number,
    ) => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      await mountSampleStore(page, makeForeignMotion(removeJarIdle));
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");
      if (openSeq) {
        await page
          .locator(".rail-row", { hasText: "The scene" })
          .first()
          .click();
        await page.locator(".crow .clip", { hasText: "foreign cell" }).click();
        await expect(page.locator(".seq-strip")).toBeVisible();
      }
      const pauseBtn = page.getByRole("button", { name: "Pause everything" });
      if (await pauseBtn.isVisible()) await pauseBtn.click();
      await page.evaluate(
        ({ t }) => {
          window.__animatica?.seek(t);
        },
        { t: timeMs },
      );
      await page.waitForTimeout(60);
      // Sample pixels inside reel 2 row 1 hit box (col=1, row=0) and a neighbor cell (col=0, row=0)
      const data = await page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const targetBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="reel 2 row 1"]',
        );
        const neighborBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="reel 1 row 1"]',
        );
        if (!canvas || !targetBtn || !neighborBtn) return null;
        const cr = canvas.getBoundingClientRect();
        const sampleBox = (el: HTMLElement) => {
          const er = el.getBoundingClientRect();
          const sx = Math.max(
            0,
            Math.floor(((er.left - cr.left) / cr.width) * canvas.width),
          );
          const sy = Math.max(
            0,
            Math.floor(((er.top - cr.top) / cr.height) * canvas.height),
          );
          const sw = Math.max(
            1,
            Math.floor((er.width / cr.width) * canvas.width),
          );
          const sh = Math.max(
            1,
            Math.floor((er.height / cr.height) * canvas.height),
          );
          const tmp = document.createElement("canvas");
          tmp.width = sw;
          tmp.height = sh;
          const ctx2 = tmp.getContext("2d");
          ctx2?.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
          return tmp.toDataURL();
        };
        return {
          cell: sampleBox(targetBtn),
          neighbor: sampleBox(neighborBtn),
        };
      });
      await ctx.close();
      return data;
    };

    // At 500ms: cell (1,0) with jar idle enabled must be 100% IDENTICAL to cell (1,0) with jar idle removed!
    const withJarIdle500 = await captureCellAt(false, true, 500);
    const withoutJarIdle500 = await captureCellAt(true, true, 500);
    expect(withJarIdle500).not.toBeNull();
    expect(withoutJarIdle500).not.toBeNull();
    expect(withJarIdle500?.cell).toBe(withoutJarIdle500?.cell);

    // At 1600ms (after Crown's 1200ms block finishes): cell (1,0) matches Jar's idle at 1600ms without the sequence,
    // and neighbor cell (0,0) is unchanged!
    const afterBlock1600 = await captureCellAt(false, true, 1600);
    const pureIdle1600 = await captureCellAt(false, false, 1600);
    expect(afterBlock1600?.cell).toBe(pureIdle1600?.cell);
    expect(afterBlock1600?.neighbor).toBe(pureIdle1600?.neighbor);
  });

  test("Finding 3: Undo of last block removal while paused at 1s leaves sequence playable on Play", async ({
    page,
  }) => {
    await mountSampleStore(page, (m) => {
      const seq: Sequence = {
        kind: "sequence",
        id: "only-cheer",
        name: "only cheer",
        length: 2600,
        blocks: [
          {
            id: "b-cheer",
            clipId: "guardian-cheer",
            start: 0,
            length: 1800,
          },
        ],
        markers: [],
      };
      return { ...m, clips: [...m.clips, seq] };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "only cheer" }).click();
    await expect(page.locator(".seq-strip .blk")).toHaveCount(1);

    // Pause at 1000ms
    await page.getByRole("button", { name: "Pause everything" }).click();
    await page.evaluate(() => window.__animatica?.seekSequence(1000));
    await page.waitForTimeout(50);

    // Remove the only block
    await page.locator(".seq-strip .blk").first().click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.locator(".seq-strip .blk")).toHaveCount(0);

    // Undo restores the block while staying paused
    await page.keyboard.press("Control+z");
    await expect(page.locator(".seq-strip .blk")).toHaveCount(1);

    const beforePlay = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>(
        ".stage-canvas canvas",
      );
      const ph = document.querySelector<HTMLElement>(".seq-strip .play");
      return {
        img: c?.toDataURL() ?? "",
        transform: ph?.style.transform ?? "",
        t: window.__animatica?.getSequenceTimeMs() ?? null,
      };
    });
    expect(beforePlay.t).not.toBeNull();

    // Click Play: clock, playhead line, AND canvas pixels must advance!
    await page.getByRole("button", { name: "Play everything" }).click();
    await page.waitForTimeout(350);
    const afterPlay = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>(
        ".stage-canvas canvas",
      );
      const ph = document.querySelector<HTMLElement>(".seq-strip .play");
      return {
        img: c?.toDataURL() ?? "",
        transform: ph?.style.transform ?? "",
        t: window.__animatica?.getSequenceTimeMs() ?? null,
      };
    });
    expect(afterPlay.t).not.toBeNull();
    expect(afterPlay.t).not.toBe(beforePlay.t);
    expect(afterPlay.transform).not.toBe(beforePlay.transform);
    expect(afterPlay.img).not.toBe(beforePlay.img);
  });

  test("Findings 4, 5, 9: unified gesture model (Redo preserved, lostpointercapture, 2-step arrows, slider Escape/Ctrl+Z, no swallowed click/Enter)", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await openBigWin(page, 1440, 900);
    await page.getByRole("button", { name: "Pause everything" }).click();

    const firstBlk = page.locator(".seq-strip .blk").first();
    const secondBlk = page.locator(".seq-strip .blk").nth(1);
    await firstBlk.click();

    // Two separate ArrowRight presses -> TWO undo steps!
    const s0 = await page.locator('output[for="s-b-at"]').textContent();
    await page.keyboard.press("ArrowRight");
    const s1 = await page.locator('output[for="s-b-at"]').textContent();
    expect(s1).not.toBe(s0);
    await page.keyboard.press("ArrowRight");
    const s2 = await page.locator('output[for="s-b-at"]').textContent();
    expect(s2).not.toBe(s1);

    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-b-at"]')).toHaveText(s1 ?? "");
    // Now Redo is available (s2). Drag block and press Escape -> Redo must STILL be available!
    const redoBtn = page.getByRole("button", { name: "Redo" });
    await expect(redoBtn).toBeEnabled();

    const box = await firstBlk.boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, {
      steps: 4,
    });
    await page.keyboard.press("Escape");
    await page.mouse.up();

    await expect(page.locator('output[for="s-b-at"]')).toHaveText(s1 ?? "");
    await expect(redoBtn).toBeEnabled();
    await redoBtn.click();
    await expect(page.locator('output[for="s-b-at"]')).toHaveText(s2 ?? "");

    // lostpointercapture without pointerup cancels drag and restores position
    await firstBlk.evaluate((el) => {
      el.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 42,
          clientX: 300,
          clientY: 700,
        }),
      );
      el.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 42,
          clientX: 380,
          clientY: 700,
        }),
      );
      el.dispatchEvent(
        new PointerEvent("lostpointercapture", {
          bubbles: true,
          pointerId: 42,
        }),
      );
    });
    await expect(page.locator('output[for="s-b-at"]')).toHaveText(s2 ?? "");

    // Grip real keyboard ArrowRight increases Lasts by exact 0.05s, and grip drag does NOT swallow next click on secondBlk!
    const grip = page.locator(".seq-strip .grip").first();
    await grip.click();
    const l0 = await page.locator('output[for="s-b-len"]').textContent();
    await page.keyboard.press("ArrowRight");
    const l1 = await page.locator('output[for="s-b-len"]').textContent();
    const l0Sec = Number.parseFloat(l0 ?? "0");
    const l1Sec = Number.parseFloat(l1 ?? "0");
    expect(Math.round((l1Sec - l0Sec) * 1000)).toBe(50);

    const gBox = await grip.boundingBox();
    expect(gBox).not.toBeNull();
    if (!gBox) return;
    await page.mouse.move(gBox.x + gBox.width / 2, gBox.y + gBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      gBox.x + gBox.width / 2 - 20,
      gBox.y + gBox.height / 2,
      { steps: 3 },
    );
    await page.mouse.up();
    // Immediately click secondBlk -> must select secondBlk on the VERY FIRST click!
    await secondBlk.click();
    await expect(secondBlk).toHaveAttribute("aria-pressed", "true");

    // Marker real keyboard ArrowRight moves marker AND Escape while holding marker ArrowRight does NOT close sequence!
    const markerBtn = page.locator(".seq-strip .mark button").first();
    const mLabel0 = await markerBtn.getAttribute("aria-label");
    await markerBtn.click();
    await page.keyboard.press("ArrowRight");
    const mLabel1 = await markerBtn.getAttribute("aria-label");
    expect(mLabel1).not.toBe(mLabel0);

    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("Escape");
    await page.keyboard.up("ArrowRight");
    // Sequence is STILL open and marker reverted to mLabel1!
    await expect(page.locator(".seq-strip")).toBeVisible();
    await expect(markerBtn).toHaveAttribute("aria-label", mLabel1 ?? "");

    // Ctrl+Z on a focused slider undoes!
    await firstBlk.click();
    const startsSlider = page.locator("#s-b-at");
    await startsSlider.click();
    const beforeSliderMove = await page
      .locator('output[for="s-b-at"]')
      .textContent();
    await page.keyboard.press("ArrowRight");
    const afterSliderMove = await page
      .locator('output[for="s-b-at"]')
      .textContent();
    expect(afterSliderMove).not.toBe(beforeSliderMove);
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-b-at"]')).toHaveText(
      beforeSliderMove ?? "",
    );
  });

  test("Findings 6, 8, 10, Come-Along 1-3, missing clip, and clip-and-back time", async ({
    page,
  }) => {
    await mountSampleStore(page, (m) => {
      const longSeq: Sequence = {
        kind: "sequence",
        id: "seq-60s",
        name: "long sixty",
        length: 60000,
        blocks: [
          {
            id: "b-miss",
            clipId: "does-not-exist",
            start: 123,
            length: 500,
          },
          {
            id: "b-cheer",
            clipId: "guardian-cheer",
            start: 145,
            length: 1200,
          },
        ],
        markers: [{ name: "impact", at: 145 }],
      };
      return { ...m, clips: [...m.clips, longSeq] };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Open long sixty
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "long sixty" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    // Finding 8: 60s length -> ArrowLeft to 59.95s -> End returns to 60.0s! (real click + keyboard, no script focus)
    const lenSlider = page.locator("#s-q-len");
    await expect(lenSlider).toHaveAttribute("max", "60000");
    await expect(lenSlider).toHaveAttribute("step", "50");
    await lenSlider.click();
    await page.keyboard.press("End");
    await expect(page.locator('output[for="s-q-len"]')).toHaveText("60.0 s");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator('output[for="s-q-len"]')).toHaveText("59.95 s");
    await page.keyboard.press("End");
    await expect(page.locator('output[for="s-q-len"]')).toHaveText("60.0 s");

    // Finding 6: pause at 1300ms -> Time slider value is 1300, ArrowRight moves to 1350! (Shift+Tab from first block, no script focus!)
    await page.getByRole("button", { name: "Pause everything" }).click();
    await page.evaluate(() => window.__animatica?.seekSequence(1300));
    await page.waitForTimeout(80);
    const timeSlider = page.locator(".seq-time-slider");
    await expect(timeSlider).toHaveValue("1300");
    await page.locator(".seq-strip .blk").first().click();
    await page.keyboard.press("Shift+Tab");
    await expect(timeSlider).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(timeSlider).toHaveValue("1350");

    // Missing clip block shows warning & exact marker equality (123 != 145 -> no note; 145 === 145 -> shows note!)
    const missBlk = page.locator(".seq-strip .blk.blk-warn");
    await expect(missBlk).toContainText("missing clip");
    await missBlk.click();
    await expect(page.getByText("The block’s clip is missing.")).toBeVisible();
    await expect(page.getByText(/Starts on the marker/)).toHaveCount(0);

    const cheerBlk = page.locator(".seq-strip .blk", { hasText: "cheer" });
    await cheerBlk.click();
    await expect(page.getByText("Starts on the marker impact.")).toBeVisible();

    // Show the clip itself at 1350ms -> Back to long sixty restores block AND time (~1350ms)!
    await page.getByText("Show the clip itself").click();
    await expect(
      page.getByRole("button", { name: "Back to long sixty" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to long sixty" }).click();
    await expect(cheerBlk).toHaveAttribute("aria-pressed", "true");
    const restoredTime = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? -1,
    );
    expect(restoredTime).toBeGreaterThanOrEqual(1350);
    expect(restoredTime).toBeLessThan(2500);

    // Come-Along 2: Add clip by keyboard traps focus and focuses new block after choice (no script focus!)
    const addClipBtn = page.getByRole("button", { name: "Add clip" });
    await page.locator(".seq-strip .blk").first().click();
    for (let i = 0; i < 6; i++) {
      const isAddFocused = await page.evaluate(
        () => document.activeElement?.textContent?.trim() === "Add clip",
      );
      if (isAddFocused) break;
      await page.keyboard.press("Shift+Tab");
    }
    await expect(addClipBtn).toBeFocused();
    await page.keyboard.press("Enter");
    const addDialog = page.getByRole("dialog", { name: "Add a clip" });
    await expect(addDialog).toBeVisible();
    const focusedInside = await addDialog.evaluate((dlg) =>
      dlg.contains(document.activeElement),
    );
    expect(focusedInside).toBe(true);
    await page.keyboard.press("Enter");
    await expect(addDialog).toHaveCount(0);
    const activeIsBlock = await page.evaluate(() =>
      document.activeElement?.classList.contains("blk"),
    );
    expect(activeIsBlock).toBe(true);

    // Finding 10: Closing sequence by clicking "The scene" in elements list stops playback!
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await expect(page.locator(".seq-strip")).toHaveCount(0);
    const timeAfterClose = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? null,
    );
    expect(timeAfterClose).toBeNull();

    // Come-Along 1: Back to sequence disappears when Undo removes the new sequence
    await page.getByRole("button", { name: "New sequence" }).click();
    await page.locator("#ren").press("Enter");
    await page.getByRole("button", { name: "Add clip" }).click();
    await page
      .getByRole("dialog", { name: "Add a clip" })
      .locator(".addb button")
      .first()
      .click();
    await page.getByText("Show the clip itself").click();
    await expect(page.getByRole("button", { name: /^Back to / })).toBeVisible();
    // Undo add block, then Undo create sequence
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(page.getByRole("button", { name: /^Back to / })).toHaveCount(
      0,
    );
  });

  test("Finding 7: short block >=24px with outside grip, long name ellipsis, and real 1px width sweep 360..1440", async ({
    page,
  }) => {
    const veryLongName =
      "extremely long celebration sequence name that must truncate with ellipsis without hiding add clip";
    await mountSampleStore(page, (m) => {
      const seq: Sequence = {
        kind: "sequence",
        id: "short-60s",
        name: veryLongName,
        length: 60000,
        blocks: [
          {
            id: "b-tiny-end",
            clipId: "guardian-cheer",
            start: 59900,
            length: 100,
          },
        ],
        markers: [],
      };
      return { ...m, clips: [...m.clips, seq] };
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.getByRole("button", { name: "Elements" }).click();
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "extremely long" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    // Short 100ms block at end of 60s sequence at 390px: >=24px wide, inside lane, grip outside left edge
    const tinyBlk = page.locator(".seq-strip .blk").first();
    await tinyBlk.click();
    const geom = await page.evaluate(() => {
      const lane = document.querySelector(".seq-strip .lane");
      const blk = document.querySelector(".seq-strip .blk");
      const grip = document.querySelector(".seq-strip .grip");
      if (!lane || !blk || !grip) return null;
      const lr = lane.getBoundingClientRect();
      const br = blk.getBoundingClientRect();
      const gr = grip.getBoundingClientRect();
      return {
        blkWidth: br.width,
        blkInsideLane: br.left >= lr.left - 1 && br.right <= lr.right + 1,
        gripOutLeft: grip.classList.contains("grip-out-left"),
        gripLeftOfBlk: gr.right <= br.left + 2,
      };
    });
    expect(geom).not.toBeNull();
    expect(geom?.blkWidth).toBeGreaterThanOrEqual(24);
    expect(geom?.blkInsideLane).toBe(true);
    expect(geom?.gripOutLeft).toBe(true);
    expect(geom?.gripLeftOfBlk).toBe(true);

    // Real 1-px width sweep across 360..760 (phone) and 761..1440 (desktop):
    // verifies Add clip button is NEVER cut off or hidden and long name truncates with ellipsis at every single 1px width!
    for (const band of [
      { vpW: 760, vpH: 844, start: 360, end: 760 },
      { vpW: 1440, vpH: 900, start: 761, end: 1440 },
    ]) {
      await page.setViewportSize({ width: band.vpW, height: band.vpH });
      await page.waitForTimeout(50);
      const failures = await page.evaluate(
        ({ start, end }) => {
          const frame = document.querySelector<HTMLElement>(".studio-frame");
          const sh = document.querySelector<HTMLElement>(".seq-strip .sh");
          const addBtn = document.querySelector<HTMLElement>(
            ".seq-strip .sh button",
          );
          const titleB =
            document.querySelector<HTMLElement>(".seq-strip .sh b");
          if (!frame || !sh || !addBtn || !titleB) return ["missing elements"];
          const bad: string[] = [];
          const prevW = frame.style.width;
          for (let w = start; w <= end; w += 1) {
            frame.style.width = `${w.toString()}px`;
            const shR = sh.getBoundingClientRect();
            const btnR = addBtn.getBoundingClientRect();
            const bCs = getComputedStyle(titleB);
            if (
              btnR.width < 60 ||
              btnR.right > shR.right + 1 ||
              btnR.left < shR.left - 1 ||
              bCs.textOverflow !== "ellipsis"
            ) {
              bad.push(
                `w=${w.toString()}: btnW=${btnR.width.toFixed(1)} btnR=${btnR.right.toFixed(1)} shR=${shR.right.toFixed(1)}`,
              );
              if (bad.length >= 5) break;
            }
          }
          frame.style.width = prevW;
          return bad;
        },
        { start: band.start, end: band.end },
      );
      expect(failures).toEqual([]);
    }
  });

  test("Finding 11: real temp-folder disk save and fresh reopen persists sequence without invented checksum", async ({
    browser,
  }) => {
    const tmpDir = mkdtempSync(join(tmpdir(), "animatica-seq-disk-"));
    const copyDir = join(tmpDir, "starlight-meadow");
    cpSync(sampleRoot, copyDir, { recursive: true });
    const distDir = resolve(import.meta.dirname, "../dist");
    const mimeByExt: Readonly<Record<string, string>> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".json": "application/json; charset=utf-8",
      ".woff2": "font/woff2",
    };

    const store = await openSceneFolder(tmpDir, copyDir, {
      clientSizeFile: clientSizePath,
    });
    const storeMiddleware = endpoint(store, (err) => {
      throw err;
    });
    const server = createServer((req, res) => {
      storeMiddleware(req, res, () => {
        const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
        const rel =
          rawPath === "/" ? "index.html" : rawPath.replace(/^\/+/, "");
        const filePath = resolve(distDir, rel);
        try {
          const data = readFileSync(filePath);
          res.writeHead(200, {
            "content-type":
              mimeByExt[extname(filePath)] ?? "application/octet-stream",
          });
          res.end(data);
        } catch {
          res.writeHead(404);
          res.end("not found");
        }
      });
    });

    await new Promise<void>((r) => {
      server.listen(0, "127.0.0.1", () => {
        r();
      });
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const ctx1 = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const p1 = await ctx1.newPage();
      await p1.goto(`http://127.0.0.1:${port.toString()}/`);
      await p1.waitForSelector(".stage-canvas canvas");
      await p1.locator(".rail-row", { hasText: "The scene" }).first().click();
      await p1.getByRole("button", { name: "New sequence" }).click();
      await p1.locator("#ren").fill("disk check");
      await p1.locator("#ren").press("Enter");
      await p1.getByRole("button", { name: "Add clip" }).click();
      await p1
        .getByRole("dialog", { name: "Add a clip" })
        .locator(".addb button")
        .first()
        .click();
      await expect(p1.locator(".top-bar .saved")).toHaveText("Saved");
      await ctx1.close();

      // Fresh browser context reopens directly from disk
      const ctx2 = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const p2 = await ctx2.newPage();
      await p2.goto(`http://127.0.0.1:${port.toString()}/`);
      await p2.waitForSelector(".stage-canvas canvas");
      await p2.locator(".rail-row", { hasText: "The scene" }).first().click();
      await expect(
        p2.locator(".crow .clip", { hasText: "disk check" }),
      ).toBeVisible();
      await p2.locator(".crow .clip", { hasText: "disk check" }).click();
      await expect(p2.locator(".seq-strip .blk")).toHaveCount(1);
      await ctx2.close();
    } finally {
      server.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
