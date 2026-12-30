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
  swapPictureIds?: Readonly<Record<string, string>>,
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
    const resolvedId = swapPictureIds?.[id] ?? id;
    const buf = payload.pictureBytes.get(resolvedId);
    if (buf) {
      await route.fulfill({ status: 200, contentType: "image/png", body: buf });
      return;
    }
    await route.fulfill({ status: 404, body: "not found" });
  });
}

async function pauseInitialScene(page: Page) {
  const pauseBtn = page.getByRole("button", { name: "Pause everything" });
  await expect(pauseBtn).toBeVisible();
  await pauseBtn.click();
}

async function pauseIfPlaying(page: Page) {
  const pauseBtn = page.getByRole("button", { name: "Pause everything" });
  if (await pauseBtn.isVisible()) {
    await pauseBtn.click();
  }
}

async function openBigWin(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await pauseInitialScene(page);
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

    const openForeignContext = async (removeJarIdle: boolean) => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      await mountSampleStore(page, makeForeignMotion(removeJarIdle));
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");
      await pauseInitialScene(page);
      return { ctx, page };
    };

    const sampleAt = async (page: Page, timeMs: number) => {
      await page.evaluate(
        ({ t }) => {
          window.__animatica?.seek(t);
          return new Promise<void>((r) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                r();
              });
            });
          });
        },
        { t: timeMs },
      );
      return page.evaluate(() => {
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
    };

    const withJar = await openForeignContext(false);
    const withoutJar = await openForeignContext(true);
    try {
      // Pure idle at 1600 ms without sequence open
      const pureIdle1600 = await sampleAt(withJar.page, 1600);

      for (const p of [withJar.page, withoutJar.page]) {
        await p.locator(".rail-row", { hasText: "The scene" }).first().click();
        await p.locator(".crow .clip", { hasText: "foreign cell" }).click();
        await expect(p.locator(".seq-strip")).toBeVisible();
        await pauseIfPlaying(p);
      }

      // At 500ms: cell (1,0) with jar idle enabled must be 100% IDENTICAL to cell (1,0) with jar idle removed!
      const withJarIdle500 = await sampleAt(withJar.page, 500);
      const withoutJarIdle500 = await sampleAt(withoutJar.page, 500);
      expect(withJarIdle500).not.toBeNull();
      expect(withoutJarIdle500).not.toBeNull();
      expect(withJarIdle500?.cell).toBe(withoutJarIdle500?.cell);

      // At 1600ms (after Crown's 1200ms block finishes): cell (1,0) matches Jar's idle at 1600ms without the sequence,
      // and neighbor cell (0,0) is unchanged!
      const afterBlock1600 = await sampleAt(withJar.page, 1600);
      expect(afterBlock1600?.cell).toBe(pureIdle1600?.cell);
      expect(afterBlock1600?.neighbor).toBe(pureIdle1600?.neighbor);
    } finally {
      await withJar.ctx.close();
      await withoutJar.ctx.close();
    }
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
    await expect
      .poll(() => page.evaluate(() => window.__animatica?.getSequenceTimeMs()))
      .toBe(1000);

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
    await expect
      .poll(() =>
        page.evaluate(() => {
          const ph = document.querySelector<HTMLElement>(".seq-strip .play");
          return {
            transform: ph?.style.transform ?? "",
            t: window.__animatica?.getSequenceTimeMs() ?? null,
          };
        }),
      )
      .not.toEqual({
        transform: beforePlay.transform,
        t: beforePlay.t,
      });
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

  test("Findings 6, 8, missing clip, marker equality, and clip-and-back time", async ({
    page,
  }) => {
    await page.clock.install();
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
    await pauseInitialScene(page);

    // Open long sixty
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "long sixty" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);

    // Finding 8 & Review-3 Blocker 2: 60s length -> ArrowLeft to 59.95s tightens max to 59950; Undo restores 60.0s!
    const lenSlider = page.locator("#s-q-len");
    await expect(lenSlider).toHaveAttribute("max", "60000");
    await expect(lenSlider).toHaveAttribute("step", "50");
    await lenSlider.focus();
    await expect(page.locator('output[for="s-q-len"]')).toHaveText("60.0 s");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator('output[for="s-q-len"]')).toHaveText("59.95 s");
    await expect(lenSlider).toHaveAttribute("max", "59950");
    await page.keyboard.press("Control+z");
    await expect(page.locator('output[for="s-q-len"]')).toHaveText("60.0 s");
    await expect(lenSlider).toHaveAttribute("max", "60000");

    // Finding 6: pause at 1300ms -> Time slider value is 1300, ArrowRight moves to 1350! (Shift+Tab from first block, no script focus!)
    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seekSequence(1300));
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
    // The sequence plays on after Back, so the test drives the clock from here.
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.getByText("Open to adjust the clip itself").click();
    await expect(
      page.getByRole("button", { name: "Back to long sixty" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to long sixty" }).click();
    await expect(cheerBlk).toHaveAttribute("aria-pressed", "true");
    await page.clock.runFor(48);
    const restoredTime = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? -1,
    );
    expect(restoredTime).toBeGreaterThanOrEqual(1350);
    expect(restoredTime).toBeLessThanOrEqual(1450);
  });

  test("Finding 10 and Come-Along 1-2: Add clip keyboard focus trap, scene click stops playback, and Undo clears Back to sequence", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await openBigWin(page, 1440, 900);
    await pauseIfPlaying(page);

    // Come-Along 2: Add clip by keyboard traps focus and focuses new block after choice (no script focus!)
    const addClipBtn = page.getByRole("button", { name: "Add clip" });
    await page.locator(".seq-strip .blk").first().click();
    for (let i = 0; i < 6; i++) {
      const isAddFocused = await page.evaluate(
        () => document.activeElement?.textContent.trim() === "Add clip",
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
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sequence\b/ })
      .click();
    await page.locator("#ren").press("Enter");
    await page.getByRole("button", { name: "Add clip" }).click();
    await page
      .getByRole("dialog", { name: "Add a clip" })
      .locator(".addb button")
      .first()
      .click();
    await page.getByText("Open to adjust the clip itself").click();
    await expect(page.getByRole("button", { name: /^Back to / })).toBeVisible();
    // Undo add block, then Undo create sequence
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(page.getByRole("button", { name: /^Back to / })).toHaveCount(
      0,
    );
  });

  const verifyShortBlocksAndCloseMarkers = async (
    page: Page,
    widths: readonly number[],
  ) => {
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
            id: "b-start",
            clipId: "guardian-cheer",
            start: 0,
            length: 100,
          },
          {
            id: "b-mid",
            clipId: "guardian-cheer",
            start: 51500,
            length: 100,
          },
          {
            id: "b-end",
            clipId: "guardian-cheer",
            start: 59900,
            length: 100,
          },
        ],
        markers: [
          { name: "m-a", at: 10000 },
          { name: "m-b", at: 10050 },
          { name: "m-c", at: 10100 },
        ],
      };
      return { ...m, clips: [...m.clips, seq] };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "extremely long" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);

    for (const width of widths) {
      const height = width <= 760 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document
                .querySelector(".seq-strip .ruler")
                ?.getBoundingClientRect().width ?? 0,
          ),
        )
        .toBeGreaterThan(50);

      // 1. Check all 3 short blocks (start=0s, mid=51.50s, end=59.90s):
      //    elementFromPoint over ENTIRE block hits block (never grip);
      //    elementFromPoint over ENTIRE grip hits grip, width >= 20px, inside lane, 0 overlap with block!
      for (const blockId of ["b-start", "b-mid", "b-end"]) {
        const blkLoc = page.locator(
          `.seq-strip .blk[data-block-id="${blockId}"]`,
        );
        await blkLoc.click();
        await expect(blkLoc).toHaveAttribute("aria-pressed", "true");
        const check = await page.evaluate((id) => {
          const blk = document.querySelector<HTMLElement>(
            `.seq-strip .blk[data-block-id="${id}"]`,
          );
          const lane = blk?.closest<HTMLElement>(".lane");
          const grip = lane?.querySelector<HTMLElement>(".grip");
          if (!blk || !lane || !grip) return { error: "missing elements" };
          const lr = lane.getBoundingClientRect();
          const br = blk.getBoundingClientRect();
          const gr = grip.getBoundingClientRect();
          const blkMidY = br.top + br.height / 2;
          const gripMidY = gr.top + gr.height / 2;

          const blkMisses: string[] = [];
          for (let x = br.left + 1; x <= br.right - 1; x += 2) {
            const hit = document.elementFromPoint(x, blkMidY);
            if (!hit || !blk.contains(hit)) {
              blkMisses.push(
                `x=${x.toFixed(1)} hit=${hit?.className ?? "null"}`,
              );
            }
          }
          const gripMisses: string[] = [];
          for (let x = gr.left + 1; x <= gr.right - 1; x += 2) {
            const hit = document.elementFromPoint(x, gripMidY);
            if (!hit || !grip.contains(hit)) {
              gripMisses.push(
                `x=${x.toFixed(1)} hit=${hit?.className ?? "null"}`,
              );
            }
          }
          const overlapsBlock = !(
            gr.right <= br.left + 0.5 || gr.left >= br.right - 0.5
          );
          return {
            blkW: br.width,
            gripW: gr.width,
            blkInsideLane: br.left >= lr.left - 1 && br.right <= lr.right + 1,
            gripInsideLane: gr.left >= lr.left - 1 && gr.right <= lr.right + 1,
            overlapsBlock,
            blkMisses,
            gripMisses,
          };
        }, blockId);

        expect(check.error, `w=${width.toString()} ${blockId}`).toBeUndefined();
        expect(
          check.blkW,
          `w=${width.toString()} ${blockId} blkW`,
        ).toBeGreaterThanOrEqual(24);
        expect(
          check.gripW,
          `w=${width.toString()} ${blockId} gripW`,
        ).toBeGreaterThanOrEqual(20);
        expect(
          check.blkInsideLane,
          `w=${width.toString()} ${blockId} blkInsideLane`,
        ).toBe(true);
        expect(
          check.gripInsideLane,
          `w=${width.toString()} ${blockId} gripInsideLane`,
        ).toBe(true);
        expect(
          check.overlapsBlock,
          `w=${width.toString()} ${blockId} overlapsBlock`,
        ).toBe(false);
        expect(
          check.blkMisses,
          `w=${width.toString()} ${blockId} blkMisses`,
        ).toEqual([]);
        expect(
          check.gripMisses,
          `w=${width.toString()} ${blockId} gripMisses`,
        ).toEqual([]);
      }

      // 2. Check close markers (10.00, 10.05, 10.10 s):
      //    each flag has its own uncovered hit area (>= 24px phone, >= 12px desktop),
      //    elementFromPoint over each flag hits that exact marker button, dashed lines stay at exact times!
      const minFlagW = width <= 760 ? 24 : 12;
      const markerCheck = await page.evaluate(
        ({ minW }) => {
          const overl =
            document.querySelector<HTMLElement>(".seq-strip .overl");
          const marks = Array.from(
            document.querySelectorAll<HTMLElement>(".seq-strip .mark"),
          );
          if (!overl || marks.length !== 3)
            return { error: "expected 3 marks" };
          const or = overl.getBoundingClientRect();
          const expectedAt = [10000, 10050, 10100];
          const problems: string[] = [];
          const rects: { left: number; right: number; width: number }[] = [];
          for (let i = 0; i < marks.length; i++) {
            const m = marks[i];
            const btn = m?.querySelector<HTMLButtonElement>("button");
            if (!m || !btn) {
              problems.push(`missing mark ${i.toString()}`);
              continue;
            }
            const mr = m.getBoundingClientRect();
            const br = btn.getBoundingClientRect();
            const expectedX =
              or.left + ((expectedAt[i] ?? 0) / 60000) * or.width;
            if (Math.abs(mr.left - expectedX) > 2) {
              problems.push(
                `mark ${i.toString()} dashed line at ${mr.left.toFixed(1)}, expected ${expectedX.toFixed(1)}`,
              );
            }
            if (br.width < minW - 0.5) {
              problems.push(
                `mark ${i.toString()} width ${br.width.toFixed(1)} < ${minW.toString()}`,
              );
            }
            if (br.left < or.left - 1 || br.right > or.right + 1) {
              problems.push(
                `mark ${i.toString()} outside lane [${br.left.toFixed(1)},${br.right.toFixed(1)}] vs [${or.left.toFixed(1)},${or.right.toFixed(1)}]`,
              );
            }
            const midY = br.top + br.height / 2;
            for (let x = br.left + 2; x <= br.right - 2; x += 3) {
              const hit = document.elementFromPoint(x, midY);
              if (!hit || !btn.contains(hit)) {
                problems.push(
                  `mark ${i.toString()} covered at x=${x.toFixed(1)} by ${hit?.getAttribute("aria-label") ?? hit?.className ?? "null"}`,
                );
                break;
              }
            }
            rects.push({ left: br.left, right: br.right, width: br.width });
          }
          // Verify side-by-side in time order with no overlap
          for (let i = 1; i < rects.length; i++) {
            const prev = rects[i - 1];
            const cur = rects[i];
            if (prev && cur && cur.left < prev.right - 0.5) {
              problems.push(
                `mark ${i.toString()} overlaps mark ${(i - 1).toString()}: prevRight=${prev.right.toFixed(1)} curLeft=${cur.left.toFixed(1)}`,
              );
            }
          }
          return { problems, rects };
        },
        { minW: minFlagW },
      );
      expect(
        markerCheck.error,
        `w=${width.toString()} markers`,
      ).toBeUndefined();
      expect(
        markerCheck.problems,
        `w=${width.toString()} marker problems`,
      ).toEqual([]);

      // 3. Real drags at 390 and 1440 verifying WHICH item changed and BY HOW MUCH
      if (width === 390 || width === 1440) {
        // Drag b-end from its left-inside edge (must move b-end start, NOT resize)
        const endBlk = page.locator('.seq-strip .blk[data-block-id="b-end"]');
        await endBlk.click();
        const endBox = await endBlk.boundingBox();
        const trackBox = await page.locator(".seq-strip .ruler").boundingBox();
        expect(endBox).not.toBeNull();
        expect(trackBox).not.toBeNull();
        if (!endBox || !trackBox) return;

        await page.mouse.move(endBox.x + 4, endBox.y + endBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(endBox.x + 4 - 40, endBox.y + endBox.height / 2, {
          steps: 4,
        });
        await page.mouse.up();
        const movedStart = Number.parseFloat(
          (await page.locator('output[for="s-b-at"]').textContent()) ?? "0",
        );
        const expectedDeltaSec = (40 / trackBox.width) * 60;
        expect(59.9 - movedStart).toBeGreaterThan(expectedDeltaSec * 0.6);
        await expect(page.locator('output[for="s-b-len"]')).toHaveText("0.1 s");
        await page.keyboard.press("Control+z");
        await expect(page.locator('output[for="s-b-at"]')).toHaveText(
          "59.90 s",
        );

        // Drag b-mid's grip (must resize b-mid Lasts, NOT change Starts!)
        const midBlk = page.locator('.seq-strip .blk[data-block-id="b-mid"]');
        await midBlk.click();
        const midGrip = page.locator(".seq-strip .grip").first();
        const gBox = await midGrip.boundingBox();
        expect(gBox).not.toBeNull();
        if (!gBox) return;
        await page.mouse.move(
          gBox.x + gBox.width / 2,
          gBox.y + gBox.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          gBox.x + gBox.width / 2 + 25,
          gBox.y + gBox.height / 2,
          { steps: 4 },
        );
        await page.mouse.up();
        await expect(page.locator('output[for="s-b-at"]')).toHaveText(
          "51.50 s",
        );
        const resizedLen = Number.parseFloat(
          (await page.locator('output[for="s-b-len"]').textContent()) ?? "0",
        );
        expect(resizedLen).toBeGreaterThan(0.5);
        await page.keyboard.press("Control+z");
        await expect(page.locator('output[for="s-b-len"]')).toHaveText("0.1 s");

        // Drag middle close marker m-b (10.05 s) RIGHT by 30 px:
        // ONLY m-b changes by ~(30 / trackW * 60) s with NO jump; m-a stays 10.00 s, m-c stays 10.10 s!
        const mbBtn = page.getByRole("button", { name: /Marker m-b at/ });
        const mbBox = await mbBtn.boundingBox();
        expect(mbBox).not.toBeNull();
        if (!mbBox) return;
        await page.mouse.move(
          mbBox.x + mbBox.width / 2,
          mbBox.y + mbBox.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          mbBox.x + mbBox.width / 2 + 30,
          mbBox.y + mbBox.height / 2,
          { steps: 4 },
        );
        await page.mouse.up();
        const maLabel = await page
          .getByRole("button", { name: /Marker m-a at/ })
          .getAttribute("aria-label");
        const mbLabel = await page
          .getByRole("button", { name: /Marker m-b at/ })
          .getAttribute("aria-label");
        const mcLabel = await page
          .getByRole("button", { name: /Marker m-c at/ })
          .getAttribute("aria-label");
        expect(maLabel).toContain("at 10.00 seconds");
        expect(mcLabel).toContain("at 10.10 seconds");
        const mbSec = Number.parseFloat(
          mbLabel?.match(/at ([0-9.]+) seconds/)?.[1] ?? "0",
        );
        const expectedMbSec = 10.05 + (30 / trackBox.width) * 60;
        expect(Math.abs(mbSec - expectedMbSec)).toBeLessThan(0.35);
        await page.keyboard.press("Control+z");
        await expect(
          page.getByRole("button", { name: /Marker m-b at 10\.05 seconds/ }),
        ).toHaveCount(1);
      }
    }
  };

  test("Blocker 4a: elementFromPoint + real drag for short blocks and close markers at phone widths (360, 390)", async ({
    page,
  }) => {
    await verifyShortBlocksAndCloseMarkers(page, [360, 390]);
  });

  test("Blocker 4b: elementFromPoint + real drag for short blocks and close markers at tablet and desktop widths (768, 1440)", async ({
    page,
  }) => {
    await verifyShortBlocksAndCloseMarkers(page, [768, 1440]);
  });

  test("Small Point 1: Add clip backdrop returns focus and 1px sweep across 360..1440 never hides Add clip", async ({
    page,
  }) => {
    const veryLongName =
      "extremely long celebration sequence name that must truncate with ellipsis without hiding add clip";
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "seq-long-name",
          name: veryLongName,
          length: 60000,
          blocks: [
            { id: "b-start", clipId: "guardian-cheer", start: 0, length: 100 },
          ],
          markers: [],
        },
      ],
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "extremely long" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);

    // Small Point 1: clicking the Add clip backdrop returns focus to "Add clip"
    const addClipBtn = page.getByRole("button", { name: "Add clip" });
    await addClipBtn.click();
    await expect(
      page.getByRole("dialog", { name: "Add a clip" }),
    ).toBeVisible();
    await page
      .locator(".seq-add .addscr")
      .click({ position: { x: 10, y: 10 } });
    await expect(page.getByRole("dialog", { name: "Add a clip" })).toHaveCount(
      0,
    );
    await expect(addClipBtn).toBeFocused();

    // Real 1-px width sweep across 360..760 (phone) and 761..1440 (desktop):
    // verifies Add clip button is NEVER cut off or hidden and long name truncates with ellipsis at every single 1px width!
    for (const band of [
      { vpW: 760, vpH: 844, start: 360, end: 760 },
      { vpW: 1440, vpH: 900, start: 761, end: 1440 },
    ]) {
      await page.setViewportSize({ width: band.vpW, height: band.vpH });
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
      await pauseInitialScene(p1);
      await p1.locator(".rail-row", { hasText: "The scene" }).first().click();
      await p1.getByRole("button", { name: "New", exact: true }).click();
      await p1
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Sequence\b/ })
        .click();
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
      await pauseInitialScene(p2);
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

  test("Blocker 2: self-referencing and mutually cyclic sequences stay open, play valid blocks, allow removing faulty row, and Undo", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await mountSampleStore(page, (m) => {
      const selfSeq: Sequence = {
        kind: "sequence",
        id: "big-win",
        name: "Big win",
        length: 4000,
        blocks: [
          { id: "b-self", clipId: "big-win", start: 0, length: 1000 },
          { id: "b-valid", clipId: "guardian-cheer", start: 400, length: 1500 },
        ],
        markers: [],
      };
      const seqA: Sequence = {
        kind: "sequence",
        id: "seq-a",
        name: "Cycle A",
        length: 3000,
        blocks: [
          { id: "b-to-b", clipId: "seq-b", start: 0, length: 1000 },
          { id: "b-a-ok", clipId: "guardian-cheer", start: 200, length: 1200 },
        ],
        markers: [],
      };
      const seqB: Sequence = {
        kind: "sequence",
        id: "seq-b",
        name: "Cycle B",
        length: 3000,
        blocks: [{ id: "b-to-a", clipId: "seq-a", start: 0, length: 1000 }],
        markers: [],
      };
      return {
        ...m,
        clips: [
          ...m.clips.filter((c) => c.id !== "big-win"),
          selfSeq,
          seqA,
          seqB,
        ],
      };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();

    for (const item of [
      { name: "Big win", faultyId: "b-self" },
      { name: "Cycle A", faultyId: "b-to-b" },
    ]) {
      await page.locator(".rail-row", { hasText: "The scene" }).first().click();
      await page.locator(".crow .clip", { hasText: item.name }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      await expect(page.locator(".seq-strip .blk")).toHaveCount(2);
      await expect(
        page.locator(
          `.seq-strip .blk.blk-warn[data-block-id="${item.faultyId}"]`,
        ),
      ).toBeVisible();

      // Valid block plays (sequence time advances cleanly with zero page errors)
      const t0 = await page.evaluate(
        () => window.__animatica?.getSequenceTimeMs() ?? null,
      );
      expect(t0).not.toBeNull();
      await expect
        .poll(() =>
          page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
        )
        .not.toBe(t0);

      // Select faulty block, confirm warning copy, remove it, and Undo
      await page
        .locator(`.seq-strip .blk[data-block-id="${item.faultyId}"]`)
        .click();
      await expect(page.locator(".warnbox")).toHaveText(
        "A sequence cannot contain another sequence.",
      );
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(page.locator(".seq-strip .blk")).toHaveCount(1);

      await page.keyboard.press("Control+z");
      await expect(page.locator(".seq-strip .blk")).toHaveCount(2);
      await expect(
        page.locator(
          `.seq-strip .blk.blk-warn[data-block-id="${item.faultyId}"]`,
        ),
      ).toBeVisible();
      expect(pageErrors).toEqual([]);
    }
  });

  test("Review-3 Blocker 2a: sequence length slider range follows committed value (850 ms min, 60 s drag out-and-back and 59.95 s max, Undo restores)", async ({
    page,
  }) => {
    await mountSampleStore(page, (m) => {
      const shortEmpty: Sequence = {
        kind: "sequence",
        id: "short-empty",
        name: "Short empty",
        length: 850,
        blocks: [],
        markers: [],
      };
      const long60s: Sequence = {
        kind: "sequence",
        id: "long-60s",
        name: "Long 60s",
        length: 60000,
        blocks: [],
        markers: [],
      };
      return { ...m, clips: [...m.clips, shortEmpty, long60s] };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();

    // 1. Imported 850 ms empty sequence: 850 -> 900 commits min=900 (Home stays 900); Undo brings 850 back!
    await page.locator(".crow .clip", { hasText: "Short empty" }).click();
    await pauseIfPlaying(page);
    const seqLenSlider = page.locator("#s-q-len");
    await expect(seqLenSlider).toHaveValue("850");
    await expect(seqLenSlider).toHaveAttribute("min", "850");
    await seqLenSlider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(seqLenSlider).toHaveValue("900");
    await expect(seqLenSlider).toHaveAttribute("min", "900");
    await page.keyboard.press("Home");
    await expect(seqLenSlider).toHaveValue("900");
    await page.keyboard.press("Control+z");
    await expect(seqLenSlider).toHaveValue("850");
    await expect(seqLenSlider).toHaveAttribute("min", "850");

    // 2. Imported 60000 ms sequence: drag 60000 -> 40000 -> 60000 within ONE gesture works;
    //    committed 60000 -> 59950 tightens max=59950; Undo brings 60000 back!
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "Long 60s" }).click();
    await pauseIfPlaying(page);
    await expect(seqLenSlider).toHaveValue("60000");
    await expect(seqLenSlider).toHaveAttribute("max", "60000");
    const sBox = await seqLenSlider.boundingBox();
    expect(sBox).not.toBeNull();
    if (!sBox) return;
    await page.mouse.move(sBox.x + sBox.width - 2, sBox.y + sBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      sBox.x + sBox.width * 0.65,
      sBox.y + sBox.height / 2,
      {
        steps: 3,
      },
    );
    const midDragVal = Number(await seqLenSlider.inputValue());
    expect(midDragVal).toBeLessThan(50000);
    await page.mouse.move(sBox.x + sBox.width - 1, sBox.y + sBox.height / 2, {
      steps: 3,
    });
    await page.mouse.up();
    await expect(seqLenSlider).toHaveValue("60000");

    await seqLenSlider.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(seqLenSlider).toHaveValue("59950");
    await expect(seqLenSlider).toHaveAttribute("max", "59950");
    await page.keyboard.press("End");
    await expect(seqLenSlider).toHaveValue("59950");
    await page.keyboard.press("Control+z");
    await expect(seqLenSlider).toHaveValue("60000");
    await expect(seqLenSlider).toHaveAttribute("max", "60000");
  });

  test("Review-3 Blocker 2b & Small Point 3: reviewer chain never stores start >= length, lasts min tightens, and lostpointercapture cancels", async ({
    page,
  }) => {
    await mountSampleStore(page, (m) => {
      const blockEdge: Sequence = {
        kind: "sequence",
        id: "block-edge",
        name: "Block edge",
        length: 5000,
        blocks: [
          {
            id: "b-start-edge",
            clipId: "guardian-cheer",
            start: 4950,
            length: 50,
          },
          {
            id: "b-len-edge",
            clipId: "guardian-cheer",
            start: 1000,
            length: 50,
          },
        ],
        markers: [],
      };
      return { ...m, clips: [...m.clips, blockEdge] };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: "Block edge" }).click();
    await pauseIfPlaying(page);

    const seqLenSlider = page.locator("#s-q-len");
    const bAtSlider = page.locator("#s-b-at");
    const bLenSlider = page.locator("#s-b-len");

    // 1. Reviewer chain on UI: move b-start-edge to 0, shorten sequence to 1100, Undo, Redo, press End on Starts -> 1000 (< 1100)!
    await page.locator('.seq-strip .blk[data-block-id="b-start-edge"]').click();
    await expect(bAtSlider).toHaveValue("4950");
    await bAtSlider.focus();
    await page.keyboard.press("Home");
    await expect(bAtSlider).toHaveValue("0");
    await expect(bAtSlider).toHaveAttribute("max", "4900");

    // Return to Whole sequence view to shorten sequence to 1100 ms (b-len-edge is at 1000 -> min length 1100)
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.locator(".crow .clip", { hasText: "Block edge" }).click();
    await pauseIfPlaying(page);
    await expect(seqLenSlider).toBeVisible();
    await seqLenSlider.focus();
    await page.keyboard.press("Home");
    await expect(seqLenSlider).toHaveValue("1100");
    await page.keyboard.press("Control+z");
    await expect(seqLenSlider).toHaveValue("5000");
    await page.keyboard.press("Control+y");
    await expect(seqLenSlider).toHaveValue("1100");

    await page.locator('.seq-strip .blk[data-block-id="b-start-edge"]').click();
    await bAtSlider.focus();
    await page.keyboard.press("End");
    await expect(bAtSlider).toHaveValue("1000");

    // Restore 5000 ms and b-start-edge at 4950 via Undo for Small Point 3 check
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(bAtSlider).toHaveValue("4950");

    // 2. Lasts lower limit 50 -> 100 tightens min to 100; Undo restores 50!
    await page.locator('.seq-strip .blk[data-block-id="b-len-edge"]').click();
    await expect(bLenSlider).toHaveValue("50");
    await expect(bLenSlider).toHaveAttribute("min", "50");
    await bLenSlider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(bLenSlider).toHaveValue("100");
    await expect(bLenSlider).toHaveAttribute("min", "100");
    await page.keyboard.press("Control+z");
    await expect(bLenSlider).toHaveValue("50");
    await expect(bLenSlider).toHaveAttribute("min", "50");

    // 3. Small Point 3: slider lostpointercapture without pointerup cancels; ordinary pointer drag commits
    await page.locator('.seq-strip .blk[data-block-id="b-start-edge"]').click();
    await expect(bAtSlider).toHaveValue("4950");
    await bAtSlider.evaluate((el) => {
      if (!(el instanceof HTMLInputElement)) return;
      el.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 7,
          pointerType: "mouse",
        }),
      );
      const desc = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      );
      desc?.set?.call(el, "2000");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(
        new PointerEvent("lostpointercapture", {
          bubbles: true,
          pointerId: 7,
          pointerType: "mouse",
        }),
      );
    });
    await expect(bAtSlider).toHaveValue("4950");
    await expect(page.locator('output[for="s-b-at"]')).toHaveText("4.95 s");

    // Ordinary mouse drag on #s-b-at commits even though lostpointercapture fires on release
    const box = await bAtSlider.boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    const afterDrag = Number(await bAtSlider.inputValue());
    expect(afterDrag).toBeLessThan(3500);
    // And Undo cleanly restores 4950
    await page.keyboard.press("Control+z");
    await expect(bAtSlider).toHaveValue("4950");
  });

  const verifyCloseMarkerPixelOwnership = async (
    page: Page,
    caseSpec: {
      readonly id: string;
      readonly name: string;
      readonly markers: readonly {
        readonly name: string;
        readonly at: number;
      }[];
    },
  ) => {
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: caseSpec.id,
          name: caseSpec.name,
          length: 60000,
          blocks: [
            { id: "b1", clipId: "guardian-cheer", start: 0, length: 1500 },
          ],
          markers: [...caseSpec.markers],
        },
      ],
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);
    await page.locator(".rail-row", { hasText: "The scene" }).first().click();
    await page.locator(".crow .clip", { hasText: caseSpec.name }).click();
    await expect(page.locator(".seq-strip .mark")).toHaveCount(
      caseSpec.markers.length,
    );
    await pauseIfPlaying(page);

    for (const width of [360, 390, 768, 1440]) {
      const height = width <= 760 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document
                .querySelector(".seq-strip .overl")
                ?.getBoundingClientRect().width ?? 0,
          ),
        )
        .toBeGreaterThan(50);

      const sampleRow = async () =>
        page.evaluate(() => {
          const overl =
            document.querySelector<HTMLElement>(".seq-strip .overl");
          const btns = Array.from(
            document.querySelectorAll<HTMLButtonElement>(
              ".seq-strip .mark button",
            ),
          );
          if (!overl || btns.length === 0) {
            return { fits: false, owners: [] as string[] };
          }
          const or = overl.getBoundingClientRect();
          const rects = btns.map((b) => b.getBoundingClientRect());
          const minLeft = Math.max(
            or.left + 1,
            Math.min(...rects.map((r) => r.left)),
          );
          const maxRight = Math.min(
            or.right - 1,
            Math.max(...rects.map((r) => r.right)),
          );
          const midY = (rects[0]?.top ?? or.top) + 9;
          // Check whether lane holds all marker buttons without overlap
          let fits = true;
          for (let i = 1; i < rects.length; i += 1) {
            const prev = rects[i - 1];
            const cur = rects[i];
            if (prev && cur && cur.left < prev.right - 0.5) {
              fits = false;
              break;
            }
          }
          const owners: string[] = [];
          for (let x = minLeft; x <= maxRight; x += 2) {
            const hit = document.elementFromPoint(x, midY);
            const btn = hit?.closest<HTMLButtonElement>(
              ".seq-strip .mark button",
            );
            const label = btn?.getAttribute("aria-label") ?? "none";
            const nameMatch = label.match(/^Marker (\S+)/);
            owners.push(nameMatch?.[1] ?? "none");
          }
          return { fits, owners };
        });

      // Clear hover & focus first
      await page.mouse.move(1, 1);
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      const baseline = await sampleRow();
      expect(baseline.owners.length).toBeGreaterThan(0);

      if (baseline.fits) {
        const btns = page.locator(".seq-strip .mark button");
        const n = await btns.count();
        for (let i = 0; i < n; i += 1) {
          const box = await btns.nth(i).boundingBox();
          if (!box) continue;
          // Hover
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          const afterHover = await sampleRow();
          expect(
            afterHover.owners,
            `${caseSpec.name} w=${width.toString()} hover #${i.toString()}`,
          ).toEqual(baseline.owners);
          // Focus + select (click without dragging)
          await btns.nth(i).click();
          const afterFocus = await sampleRow();
          expect(
            afterFocus.owners,
            `${caseSpec.name} w=${width.toString()} focus #${i.toString()}`,
          ).toEqual(baseline.owners);
        }
      }

      // At 1440: hover/focus marker #2 (m-2), then drag neighbor marker #3 (m-3) — ONLY m-3 moves!
      if (width === 1440) {
        const m2 = page.getByRole("button", { name: /Marker m-2 at/ });
        const m3 = page.getByRole("button", { name: /Marker m-3 at/ });
        await m2.click();
        const m2Box = await m2.boundingBox();
        const m3Box = await m3.boundingBox();
        expect(m2Box).not.toBeNull();
        expect(m3Box).not.toBeNull();
        if (!m2Box || !m3Box) return;
        // Hover m-2 first so its expanded visual label is displayed above m-3
        await page.mouse.move(
          m2Box.x + m2Box.width / 2,
          m2Box.y + m2Box.height / 2,
        );
        // Now drag m-3's flag right by 40 px
        await page.mouse.move(
          m3Box.x + m3Box.width / 2,
          m3Box.y + m3Box.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          m3Box.x + m3Box.width / 2 + 40,
          m3Box.y + m3Box.height / 2,
          { steps: 4 },
        );
        await page.mouse.up();
        const m2Label = await m2.getAttribute("aria-label");
        const m3Label = await m3.getAttribute("aria-label");
        expect(m2Label).toContain("at 10.05 seconds");
        expect(m3Label).not.toContain("at 10.10 seconds");
        await page.keyboard.press("Control+z");
        await expect(
          page.getByRole("button", { name: /Marker m-3 at 10\.10 seconds/ }),
        ).toHaveCount(1);
      }
    }
  };

  test("Review-3 Blocker 3a: expanded compact marker label is pointer-events:none — 3 close markers at 360/390/768/1440", async ({
    page,
  }) => {
    await verifyCloseMarkerPixelOwnership(page, {
      id: "close-3",
      name: "Close three",
      markers: [
        { name: "m-1", at: 10000 },
        { name: "m-2", at: 10050 },
        { name: "m-3", at: 10100 },
      ],
    });
  });

  test("Review-3 Blocker 3b: expanded compact marker label is pointer-events:none — 6 close markers at 360/390/768/1440", async ({
    page,
  }) => {
    await verifyCloseMarkerPixelOwnership(page, {
      id: "close-6",
      name: "Close six",
      markers: [
        { name: "m-1", at: 10000 },
        { name: "m-2", at: 10050 },
        { name: "m-3", at: 10100 },
        { name: "m-4", at: 10150 },
        { name: "m-5", at: 10200 },
        { name: "m-6", at: 10250 },
      ],
    });
  });

  test("Review-3 Blocker 4: faulty nested sequence holding a crown in the jar cell does NOT hide the jar at 500 ms or 2100 ms", async ({
    browser,
  }) => {
    const openNestedContext = async (includeFaultyNested: boolean) => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      await mountSampleStore(page, (m) => {
        const nestedCrown: Sequence = {
          kind: "sequence",
          id: "nested-crown",
          name: "nested crown",
          length: 2000,
          blocks: [
            {
              id: "b-crown",
              clipId: "crown-win",
              start: 0,
              length: 1500,
              place: { kind: "reel", column: 1, row: 0 },
            },
          ],
          markers: [],
        };
        const outerSeq: Sequence = {
          kind: "sequence",
          id: "outer-seq",
          name: "outer seq",
          length: 4000,
          blocks: [
            {
              id: "b-cheer",
              clipId: "guardian-cheer",
              start: 0,
              length: 1500,
            },
            ...(includeFaultyNested
              ? [
                  {
                    id: "b-nested",
                    clipId: "nested-crown",
                    start: 2000,
                    length: 1500,
                  },
                ]
              : []),
          ],
          markers: [],
        };
        return {
          ...m,
          clips: [...m.clips, nestedCrown, outerSeq],
        };
      });

      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");
      await pauseInitialScene(page);
      await page.locator(".rail-row", { hasText: "The scene" }).first().click();
      await page.locator(".crow .clip", { hasText: "outer seq" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      await pauseIfPlaying(page);
      return { ctx, page };
    };

    const sampleJarCellAt = async (page: Page, timeMs: number) => {
      await page.evaluate(
        ({ t }) => {
          window.__animatica?.seek(t);
          return new Promise<void>((r) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                r();
              });
            });
          });
        },
        { t: timeMs },
      );

      return page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const targetBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="reel 2 row 1"]',
        );
        if (!canvas || !targetBtn) return null;
        const cr = canvas.getBoundingClientRect();
        const er = targetBtn.getBoundingClientRect();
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
      });
    };

    const withNested = await openNestedContext(true);
    const withoutNested = await openNestedContext(false);
    try {
      const withNested500 = await sampleJarCellAt(withNested.page, 500);
      const withoutNested500 = await sampleJarCellAt(withoutNested.page, 500);
      expect(withNested500).not.toBeNull();
      expect(withNested500).toBe(withoutNested500);

      const withNested2100 = await sampleJarCellAt(withNested.page, 2100);
      const withoutNested2100 = await sampleJarCellAt(withoutNested.page, 2100);
      expect(withNested2100).not.toBeNull();
      expect(withNested2100).toBe(withoutNested2100);
    } finally {
      await withNested.ctx.close();
      await withoutNested.ctx.close();
    }
  });

  test("Review-4 Blocker 1a: foreign symbol holds reel 2 row 1 during 120 ms ease-out after Back and Escape and restores jar alone at 120 ms", async ({
    browser,
  }) => {
    const addForeignSeq = (m: MotionDocument): MotionDocument => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "foreign-ease",
          name: "foreign ease",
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
        },
      ],
    });

    const sampleJarCell = (page: Page) =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const targetBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="reel 2 row 1"]',
        );
        if (!canvas || !targetBtn) return null;
        const cr = canvas.getBoundingClientRect();
        const er = targetBtn.getBoundingClientRect();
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
      });

    const openClockPage = async (swapJarPicture: boolean) => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      await page.clock.install();
      await mountSampleStore(
        page,
        addForeignSeq,
        swapJarPicture ? { "sym-jar-1": "sym-acorn-1" } : undefined,
      );
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");
      await page.clock.pauseAt(Date.now() + 10_000);
      await page.clock.runFor(64);
      return { ctx, page };
    };

    const advanceTo500AndStop = async (page: Page, mode: "back" | "escape") => {
      await page.evaluate(() => window.__animatica?.seek(0));
      await page.locator(".rail-row", { hasText: "The scene" }).first().click();
      await page.locator(".crow .clip", { hasText: "foreign ease" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      for (let i = 0; i < 5; i += 1) {
        await page.clock.fastForward(100);
      }
      if (mode === "escape") {
        await page.keyboard.press("Escape");
      } else {
        await page.getByRole("button", { name: "Back", exact: true }).click();
      }
      await expect(page.locator(".seq-strip")).toBeHidden();
    };

    const normal = await openClockPage(false);
    const swapped = await openClockPage(true);
    try {
      // Exact baseline without sequence at t = 620 ms
      await normal.page.evaluate(() => window.__animatica?.seek(620));
      const noSeqAt620 = await sampleJarCell(normal.page);

      // Back and Escape:
      // - at 0, 60, 119 ms: jar is NOT drawn (real jar === acorn-swapped jar)
      // - at exact 120 ms (natural forward rAF): jar IS drawn alone and equals noSeqAt620
      for (const mode of ["back", "escape"] as const) {
        await advanceTo500AndStop(normal.page, mode);
        await advanceTo500AndStop(swapped.page, mode);
        const norm0 = await sampleJarCell(normal.page);
        const swap0 = await sampleJarCell(swapped.page);
        expect(norm0, `${mode} at 0 ms must not draw jar`).toBe(swap0);

        await normal.page.clock.fastForward(60);
        await swapped.page.clock.fastForward(60);
        const norm60 = await sampleJarCell(normal.page);
        const swap60 = await sampleJarCell(swapped.page);
        expect(norm60, `${mode} at 60 ms must not draw jar`).toBe(swap60);

        await normal.page.clock.fastForward(59);
        await swapped.page.clock.fastForward(59);
        const norm119 = await sampleJarCell(normal.page);
        const swap119 = await sampleJarCell(swapped.page);
        expect(norm119, `${mode} at 119 ms must not draw jar`).toBe(swap119);

        // Fresh run hitting exact 120 ms (500 -> 560 -> 620) by natural forward rAF
        await advanceTo500AndStop(normal.page, mode);
        await advanceTo500AndStop(swapped.page, mode);
        await normal.page.clock.fastForward(60);
        await normal.page.clock.fastForward(60);
        await swapped.page.clock.fastForward(60);
        await swapped.page.clock.fastForward(60);
        const norm120 = await sampleJarCell(normal.page);
        const swap120 = await sampleJarCell(swapped.page);
        expect(norm120, `${mode} at 120 ms must draw jar`).not.toBe(swap120);
        expect(
          norm120,
          `${mode} at 120 ms must equal no-sequence picture`,
        ).toBe(noSeqAt620);
      }
    } finally {
      await normal.ctx.close();
      await swapped.ctx.close();
    }
  });

  test("Review-4 Blocker 1b: seek and Portrait layout switch at 60 ms mid-ease cut immediately and restore jar alone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install();
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "foreign-ease",
          name: "foreign ease",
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
        },
      ],
    }));
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    const sampleJarCell = () =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const targetBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="reel 2 row 1"]',
        );
        if (!canvas || !targetBtn) return null;
        const cr = canvas.getBoundingClientRect();
        const er = targetBtn.getBoundingClientRect();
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
      });

    // Baselines without sequence at 560 ms (Landscape) and 576 ms (Portrait)
    await page.evaluate(() => window.__animatica?.seek(560));
    const noSeqAt560 = await sampleJarCell();
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.evaluate(() => window.__animatica?.seek(576));
    const noSeqPortrait576 = await sampleJarCell();
    await page.getByRole("radio", { name: "Landscape" }).click();

    const stopAt500 = async () => {
      await page.evaluate(() => window.__animatica?.seek(0));
      await page.locator(".rail-row", { hasText: "The scene" }).first().click();
      await page.locator(".crow .clip", { hasText: "foreign ease" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      for (let i = 0; i < 5; i += 1) {
        await page.clock.fastForward(100);
      }
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page.locator(".seq-strip")).toBeHidden();
    };

    // 1. Seek at 60 ms cuts the ease immediately and restores jar alone
    await stopAt500();
    await page.clock.fastForward(60);
    await page.evaluate(() => window.__animatica?.seek(560));
    expect(await sampleJarCell()).toBe(noSeqAt560);

    // 2. Layout switch to Portrait at 60 ms cuts the ease immediately and restores jar alone
    await stopAt500();
    await page.clock.fastForward(60);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.clock.fastForward(16);
    expect(await sampleJarCell()).toBe(noSeqPortrait576);
  });

  test("Review-5 Blocker 1a: two crowns stopping at 1100 ms where one is at rest and one eases returns jar immediately at 0, 60, 119, 120 ms without an empty cell", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install();
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "two-crowns",
          name: "two crowns",
          length: 2600,
          blocks: [
            {
              id: "b-rest",
              clipId: "crown-win",
              start: 0,
              length: 1200,
              place: { kind: "reel", column: 1, row: 0 },
            },
            {
              id: "b-ease",
              clipId: "crown-win",
              start: 600,
              length: 1000,
              place: { kind: "reel", column: 0, row: 0 },
            },
          ],
          markers: [],
        },
      ],
    }));
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    const sampleCell = (ariaLabelPart: string) =>
      page.evaluate((labelPart) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const targetBtn = document.querySelector<HTMLElement>(
          `button[aria-label*="${labelPart}"]`,
        );
        if (!canvas || !targetBtn) return null;
        const cr = canvas.getBoundingClientRect();
        const er = targetBtn.getBoundingClientRect();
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
      }, ariaLabelPart);

    // Record the idle-only picture of reel 2 row 1 (jar) at 1100, 1160, 1219, 1220 ms
    // and reel 1 row 1 (acorn) at 1220 ms
    const idleJar: Record<number, string | null> = {};
    for (const t of [1100, 1160, 1219, 1220]) {
      await page.evaluate((ms) => window.__animatica?.seek(ms), t);
      idleJar[t] = await sampleCell("reel 2 row 1");
    }
    const idleAcorn1220 = await sampleCell("reel 1 row 1");

    const advanceTo1100AndStop = async (mode: "back" | "escape") => {
      await page.evaluate(() => window.__animatica?.seek(0));
      if (
        (await page
          .locator(".crow .clip", { hasText: "two crowns" })
          .count()) === 0
      ) {
        await page
          .locator(".rail-row", { hasText: "The scene" })
          .first()
          .click();
      }
      await page.locator(".crow .clip", { hasText: "two crowns" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      await page.evaluate(() => window.__animatica?.seek(1000));
      await page.clock.fastForward(100);
      if (mode === "escape") {
        await page.keyboard.press("Escape");
      } else {
        await page.getByRole("button", { name: "Back", exact: true }).click();
      }
      await expect(page.locator(".seq-strip")).toBeHidden();
    };

    const expectCellMatches = async (
      actual: string | null,
      expected: string | null,
      label: string,
    ) => {
      expect(actual, `${label}: actual`).not.toBeNull();
      expect(expected, `${label}: expected`).not.toBeNull();
      const diff = await page.evaluate(
        async ({ a, b }) => {
          const load = (src: string) =>
            new Promise<HTMLImageElement>((res) => {
              const img = new Image();
              img.onload = () => {
                res(img);
              };
              img.src = src;
            });
          const [ia, ib] = await Promise.all([load(a), load(b)]);
          const read = (img: HTMLImageElement) => {
            const c = document.createElement("canvas");
            c.width = img.width;
            c.height = img.height;
            const ctx2 = c.getContext("2d");
            ctx2?.drawImage(img, 0, 0);
            return ctx2?.getImageData(0, 0, img.width, img.height).data;
          };
          const da = read(ia);
          const db = read(ib);
          if (!da || !db || da.length !== db.length) {
            return { diffOver2: -1, maxDiff: 255 };
          }
          let diffOver2 = 0;
          let maxDiff = 0;
          for (let i = 0; i < da.length; i += 4) {
            const d = Math.max(
              Math.abs((da[i] ?? 0) - (db[i] ?? 0)),
              Math.abs((da[i + 1] ?? 0) - (db[i + 1] ?? 0)),
              Math.abs((da[i + 2] ?? 0) - (db[i + 2] ?? 0)),
            );
            if (d > maxDiff) maxDiff = d;
            if (d > 2) diffOver2 += 1;
          }
          return { diffOver2, maxDiff };
        },
        { a: actual ?? "", b: expected ?? "" },
      );
      expect(
        diff.diffOver2,
        `${label} (maxDiff=${diff.maxDiff.toString()})`,
      ).toBe(0);
    };

    for (const mode of ["back", "escape"] as const) {
      await advanceTo1100AndStop(mode);
      // 0 ms after stop: jar at reel 2 row 1 must ALREADY match idle (never empty!)
      await expectCellMatches(
        await sampleCell("reel 2 row 1"),
        idleJar[1100] ?? null,
        `${mode} at 0 ms: jar must match idle immediately`,
      );

      await page.clock.fastForward(60);
      await expectCellMatches(
        await sampleCell("reel 2 row 1"),
        idleJar[1160] ?? null,
        `${mode} at 60 ms: jar must match idle`,
      );

      await page.clock.fastForward(59);
      await expectCellMatches(
        await sampleCell("reel 2 row 1"),
        idleJar[1219] ?? null,
        `${mode} at 119 ms: jar must match idle`,
      );

      // Fresh run hitting exact 120 ms (1100 -> 1160 -> 1220) by natural forward rAF
      await advanceTo1100AndStop(mode);
      await page.clock.fastForward(60);
      await page.clock.fastForward(60);
      await expectCellMatches(
        await sampleCell("reel 2 row 1"),
        idleJar[1220] ?? null,
        `${mode} at 120 ms: jar must match idle`,
      );
      await expectCellMatches(
        await sampleCell("reel 1 row 1"),
        idleAcorn1220,
        `${mode} at 120 ms: acorn must match idle`,
      );
    }
  });

  const verifyThreeStaggeredAllCells = async (
    page: Page,
    cases: readonly {
      readonly stopMs: number;
      readonly exit:
        "back" | "escape" | "other-clip" | "second-seq" | "portrait";
    }[],
    includeSeekAndUndo: boolean,
  ) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install();
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "three-staggered",
          name: "three staggered",
          length: 2600,
          blocks: [
            {
              id: "b-1",
              clipId: "crown-win",
              start: 150,
              length: 1200,
              place: { kind: "reel", column: 1, row: 0 },
            },
            {
              id: "b-2",
              clipId: "crown-win",
              start: 600,
              length: 1000,
              place: { kind: "reel", column: 0, row: 0 },
            },
            {
              id: "b-3",
              clipId: "crown-win",
              start: 900,
              length: 1100,
              place: { kind: "reel", column: 2, row: 1 },
            },
          ],
          markers: [],
        },
        {
          kind: "sequence",
          id: "second-seq",
          name: "second seq",
          length: 1800,
          blocks: [
            {
              id: "b-s2-a",
              clipId: "crown-win",
              start: 0,
              length: 1200,
              place: { kind: "reel", column: 0, row: 0 },
            },
            {
              id: "b-s2-b",
              clipId: "crown-win",
              start: 50,
              length: 1200,
              place: { kind: "reel", column: 2, row: 1 },
            },
          ],
          markers: [],
        },
      ],
    }));
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    const assertEveryCellHasOneSymbol = async (label: string) => {
      const counts = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.reelCellDrawnCount ?? {},
      );
      const entries = Object.entries(counts);
      expect(entries.length, `${label}: expected 15 reel cells`).toBe(15);
      const bad = entries.filter(([, count]) => count !== 1);
      expect(bad, `${label}: every cell must draw exactly 1 symbol`).toEqual(
        [],
      );
    };

    const advanceBy = async (ms: number) => {
      let left = ms;
      while (left > 0) {
        const step = Math.min(100, left);
        await page.clock.fastForward(step);
        left -= step;
      }
    };

    for (const c of cases) {
      // Ensure Landscape before starting
      const landRadio = page.getByRole("radio", { name: "Landscape" });
      if ((await landRadio.getAttribute("aria-checked")) !== "true") {
        await landRadio.click();
      }
      await page.evaluate(() => window.__animatica?.seek(0));
      if (
        (await page
          .locator(".crow .clip", { hasText: "three staggered" })
          .count()) === 0
      ) {
        await page
          .locator(".rail-row", { hasText: "The scene" })
          .first()
          .click();
      }
      await page.locator(".crow .clip", { hasText: "three staggered" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();

      // Advance naturally from 0 so idles bind before blocks starting at 150/600/900 ms
      await advanceBy(c.stopMs);

      if (c.exit === "back") {
        await page.getByRole("button", { name: "Back", exact: true }).click();
      } else if (c.exit === "escape") {
        await page.keyboard.press("Escape");
      } else if (c.exit === "other-clip") {
        await page
          .locator(".rail-row", { hasText: "Pip the fox" })
          .first()
          .click();
        await page.locator(".crow .clip", { hasText: "cheer" }).first().click();
      } else if (c.exit === "second-seq") {
        await page
          .locator(".rail-row", { hasText: "The scene" })
          .first()
          .click();
        await page.locator(".crow .clip", { hasText: "second seq" }).click();
      } else {
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await page.getByRole("radio", { name: "Portrait" }).click();
      }

      await assertEveryCellHasOneSymbol(
        `${c.exit}@${c.stopMs.toString()} +0ms`,
      );
      await page.clock.fastForward(60);
      await assertEveryCellHasOneSymbol(
        `${c.exit}@${c.stopMs.toString()} +60ms`,
      );
      if (includeSeekAndUndo && c.stopMs === 300) {
        await page.evaluate(() => window.__animatica?.seek(360));
        await assertEveryCellHasOneSymbol("seek@300 +60ms");
      }
      await page.clock.fastForward(59);
      await assertEveryCellHasOneSymbol(
        `${c.exit}@${c.stopMs.toString()} +119ms`,
      );
      // After easing ends: +180 ms and +1000 ms (no still symbol behind moving idle!)
      await page.clock.fastForward(61);
      await assertEveryCellHasOneSymbol(
        `${c.exit}@${c.stopMs.toString()} +180ms`,
      );
      await advanceBy(820);
      await assertEveryCellHasOneSymbol(
        `${c.exit}@${c.stopMs.toString()} +1000ms`,
      );
    }

    if (includeSeekAndUndo) {
      // Also verify Undo while playing mid-sequence settles all 15 cells cleanly to 1 symbol
      await page.evaluate(() => window.__animatica?.seek(0));
      await page.locator(".rail-row", { hasText: "The scene" }).first().click();
      await page.locator(".crow .clip", { hasText: "three staggered" }).click();
      await page.locator('.seq-strip .blk[data-block-id="b-1"]').click();
      await page.keyboard.press("ArrowRight");
      await advanceBy(700);
      await page.keyboard.press("Control+z");
      await assertEveryCellHasOneSymbol("undo@700 +0ms");
      await page.clock.fastForward(60);
      await assertEveryCellHasOneSymbol("undo@700 +60ms");
    }
  };

  test("Review-5 & Review-6 Blocker 1b: three staggered blocks stopped at 300/700/850 ms (Back, Escape, other clip, seek, Undo) draw 1 symbol in all 15 cells up to +1000 ms", async ({
    page,
  }) => {
    await verifyThreeStaggeredAllCells(
      page,
      [
        { stopMs: 300, exit: "back" },
        { stopMs: 700, exit: "escape" },
        { stopMs: 850, exit: "other-clip" },
      ],
      true,
    );
  });

  test("Review-5 & Review-6 Blocker 1c: three staggered blocks stopped at 1250/1400/1750 ms (Back, second sequence, Portrait) draw 1 symbol in all 15 cells up to +1000 ms", async ({
    page,
  }) => {
    await verifyThreeStaggeredAllCells(
      page,
      [
        { stopMs: 1250, exit: "back" },
        { stopMs: 1400, exit: "second-seq" },
        { stopMs: 1750, exit: "portrait" },
      ],
      false,
    );
  });

  test("Review-6 Blocker 1: crown starting at 150 ms on jar cell stopped at 700 ms matches clean picture at 700, 760, 820, and 1200 ms with no still jar behind moving jar", async ({
    browser,
  }) => {
    const addLateCrown = (m: MotionDocument): MotionDocument => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "late-crown",
          name: "late crown",
          length: 2600,
          blocks: [
            {
              id: "b-late",
              clipId: "crown-win",
              start: 150,
              length: 1200,
              place: { kind: "reel", column: 1, row: 0 },
            },
          ],
          markers: [],
        },
      ],
    });

    const sampleJarCell = (page: Page) =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const targetBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="reel 2 row 1"]',
        );
        if (!canvas || !targetBtn) return null;
        const cr = canvas.getBoundingClientRect();
        const er = targetBtn.getBoundingClientRect();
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
      });

    const openPage = async (swapJarPicture: boolean) => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      await page.clock.install();
      await mountSampleStore(
        page,
        addLateCrown,
        swapJarPicture ? { "sym-jar-1": "sym-acorn-1" } : undefined,
      );
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");
      await page.clock.pauseAt(Date.now() + 10_000);
      await page.clock.runFor(64);
      return { ctx, page };
    };

    const advanceTo700AndStop = async (page: Page) => {
      await page.evaluate(() => window.__animatica?.seek(0));
      await page.locator(".rail-row", { hasText: "The scene" }).first().click();
      await page.locator(".crow .clip", { hasText: "late crown" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      for (let i = 0; i < 7; i += 1) {
        await page.clock.fastForward(100);
      }
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page.locator(".seq-strip")).toBeHidden();
    };

    const normal = await openPage(false);
    const swapped = await openPage(true);
    try {
      // Clean idle-only pictures at 820 ms and 1200 ms
      await normal.page.evaluate(() => window.__animatica?.seek(820));
      const clean820 = await sampleJarCell(normal.page);
      await normal.page.evaluate(() => window.__animatica?.seek(1200));
      const clean1200 = await sampleJarCell(normal.page);

      // Start crown at 150 ms, stop at 700 ms
      await advanceTo700AndStop(normal.page);
      await advanceTo700AndStop(swapped.page);

      // 700 ms (0 ms after stop): easing-out crown alone (no jar behind it)
      expect(
        await sampleJarCell(normal.page),
        "700 ms must not draw jar behind easing crown",
      ).toBe(await sampleJarCell(swapped.page));

      // 760 ms (60 ms after stop): easing-out crown alone
      await normal.page.clock.fastForward(60);
      await swapped.page.clock.fastForward(60);
      expect(
        await sampleJarCell(normal.page),
        "760 ms must not draw jar behind easing crown",
      ).toBe(await sampleJarCell(swapped.page));

      // 820 ms (120 ms after stop): moving jar alone, NO still jar behind it!
      await normal.page.clock.fastForward(60);
      expect(
        await sampleJarCell(normal.page),
        "820 ms must match clean jar idle (no still jar behind moving jar)",
      ).toBe(clean820);

      // 1200 ms (500 ms after stop): moving jar alone, NO still jar behind it!
      for (let i = 0; i < 3; i += 1) {
        await normal.page.clock.fastForward(100);
      }
      await normal.page.clock.fastForward(80);
      expect(
        await sampleJarCell(normal.page),
        "1200 ms must match clean jar idle (no still jar behind moving jar)",
      ).toBe(clean1200);
    } finally {
      await normal.ctx.close();
      await swapped.ctx.close();
    }
  });
});
