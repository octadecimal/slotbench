import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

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

async function mountSampleStore(page: Page) {
  const payload = loadSampleBundle();
  let savedScene: BuiltScene = structuredClone(payload.scene);
  let savedMotion: MotionDocument | undefined = structuredClone(payload.motion);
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
        scene: savedScene,
        motion: savedMotion,
        motionChecksum: savedChecksum,
        revision: revNum.toString(),
        pictureFiles: payload.pictureFiles,
        clientSize: payload.clientSize,
        title: "Starlight Meadow",
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = decodeURIComponent(route.request().url().split("/").pop() ?? "");
    const buf = payload.pictureBytes.get(id);
    if (!buf) {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: buf,
    });
  });
}

test.describe("Studio Slice 12 core sequence flow", () => {
  test("creates a sequence, renames in 2 undo steps, adds blocks, and moves by mouse/keyboard/escape", async ({
    page,
  }) => {
    const pauseIfPlaying = async () => {
      const pauseBtn = page.getByRole("button", { name: "Pause everything" });
      if (await pauseBtn.isVisible()) await pauseBtn.click();
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const initialPause = page.getByRole("button", { name: "Pause everything" });
    await expect(initialPause).toBeVisible();
    await initialPause.click();

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sequence\b/ })
      .click();

    const renameInput = page.locator("#ren");
    await expect(renameInput).toBeFocused();
    await expect(renameInput).toHaveValue("sequence");
    await expect(page.locator(".time-strip")).toBeVisible();
    await expect(page.locator(".nolane")).toBeVisible();

    await renameInput.fill("celebration");
    await renameInput.press("Enter");
    await expect(page.locator(".details h2")).toHaveText("celebration");

    // Undo step 1: reverts name to "sequence" while staying open
    await page.keyboard.press("Control+z");
    await expect(page.locator(".details h2")).toHaveText("sequence");

    // Undo step 2: removes the sequence and returns to The scene's list
    await page.keyboard.press("Control+z");
    await expect(page.locator(".time-strip")).toBeHidden();
    await expect(page.locator(".details h2")).toHaveText("The scene");

    // Redo twice restores celebration
    await page.keyboard.press("Control+Shift+z");
    await page.keyboard.press("Control+Shift+z");
    await page.locator(".crow .clip", { hasText: "celebration" }).click();
    await expect(page.locator(".time-strip")).toBeVisible();
    await pauseIfPlaying();

    // Add a clip
    await page.getByRole("button", { name: "Add clip" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add a clip" });
    await expect(addDialog).toBeVisible();
    await addDialog.locator("button:not([aria-label='Close'])").first().click();
    await expect(addDialog).toBeHidden();

    const block = page.locator(".blk").first();
    await expect(block).toBeVisible();
    await expect(block).toHaveAttribute("aria-pressed", "true");

    // Move by real page.keyboard (newly added block already has focus)
    await expect(block).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("output[for='s-b-at']")).toHaveText("0.05 s");

    // Mouse drag moves the block; Escape cancels with no undo step
    const box = await block.boundingBox();
    const laneBox = await page.locator(".lane").first().boundingBox();
    if (!box || !laneBox) throw new Error("Expected block and lane bounds");

    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + laneBox.width * 0.2, startY, { steps: 4 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator("output[for='s-b-at']")).toHaveText("0.05 s");

    // Mouse drag and release commits one undo step
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + laneBox.width * 0.2, startY, { steps: 4 });
    await page.mouse.up();
    const movedText = await page.locator("output[for='s-b-at']").textContent();
    expect(movedText).not.toBe("0.05 s");

    await page.keyboard.press("Control+z");
    await expect(page.locator("output[for='s-b-at']")).toHaveText("0.05 s");
  });

  test("ruler scrub ends on lost pointer capture (right-click) and cancelled touch so block drags stay unlocked", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.locator(".clip", { hasText: "big win" }).click();
    const ruler = page.locator(".seq-strip .ruler");
    await expect(ruler).toBeVisible();

    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    const slider = page.locator(".seq-strip .seq-time-slider");
    const rulerBox = await ruler.boundingBox();
    if (!rulerBox) throw new Error("Expected ruler bounds");

    // 1. Left button held on ruler + right-click loses pointer capture
    const y = rulerBox.y + rulerBox.height / 2;
    await page.mouse.move(rulerBox.x + rulerBox.width * 0.3, y);
    await page.mouse.down({ button: "left" });
    await page.mouse.move(rulerBox.x + rulerBox.width * 0.35, y, { steps: 3 });
    const timeAfterRightScrub = await slider.inputValue();
    await page.mouse.down({ button: "right" });
    await page.mouse.up({ button: "right" });
    await page.mouse.move(rulerBox.x + rulerBox.width * 0.6, y + 80);
    await page.mouse.up({ button: "left" });
    expect(await slider.inputValue()).toBe(timeAfterRightScrub);

    const blk = page.locator(".seq-strip .blk").first();
    await blk.click();
    const beforeStart = await page
      .locator("output[for='s-b-at']")
      .textContent();
    const blkBox = await blk.boundingBox();
    if (!blkBox) throw new Error("Expected block bounds");
    const bx = blkBox.x + blkBox.width / 2;
    const by = blkBox.y + blkBox.height / 2;
    await page.mouse.move(bx, by);
    await page.mouse.down();
    await page.mouse.move(bx + 60, by, { steps: 4 });
    await page.mouse.up();
    const afterStart = await page.locator("output[for='s-b-at']").textContent();
    expect(afterStart).not.toBe(beforeStart);
    await page.keyboard.press("Control+z");
    await expect(page.locator("output[for='s-b-at']")).toHaveText(
      beforeStart ?? "",
    );

    // 2. Real touch on ruler that gets cancelled via CDP
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: rulerBox.x + rulerBox.width * 0.45, y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: rulerBox.x + rulerBox.width * 0.5, y, id: 1 }],
    });
    const timeAfterTouchScrub = await slider.inputValue();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    expect(await slider.inputValue()).toBe(timeAfterTouchScrub);

    await page.mouse.move(bx, by);
    await page.mouse.down();
    await page.mouse.move(bx + 60, by, { steps: 4 });
    await page.mouse.up();
    expect(await page.locator("output[for='s-b-at']").textContent()).not.toBe(
      beforeStart,
    );
  });

  test("Item G: block inheriting game placement shows Where the game picks, displays the note, and lets Reel 1 row 1 be chosen on the first try", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.locator(".clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();

    await page.getByRole("button", { name: "Add clip" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add a clip" });
    await expect(addDialog).toBeVisible();
    await addDialog.getByRole("button", { name: /sheen/i }).click();
    await expect(addDialog).toBeHidden();

    await page
      .getByRole("button", { name: "Open to adjust the clip itself" })
      .click();
    await expect(page.locator("#where")).toBeVisible();
    await page.locator("#where").selectOption("game");
    await page.getByRole("button", { name: /Back to big win/i }).click();

    const bpl = page.locator("#bpl");
    await expect(bpl).toHaveValue("game");
    await expect(
      page.getByText(/The game has to say where, or the whole sequence/),
    ).toBeVisible();

    // Selecting "game" again makes no Undo step (Undo still undoes the previous #where change)
    await bpl.selectOption("game");
    await expect(bpl).toHaveValue("game");

    // Selecting "Reel 1, row 1" ("0.0") works on the first try and creates 1 Undo step
    await bpl.selectOption("0.0");
    await expect(bpl).toHaveValue("0.0");
    await expect(
      page.getByText(/The game has to say where, or the whole sequence/),
    ).toBeHidden();

    await page.keyboard.press("Control+z");
    await expect(bpl).toHaveValue("game");
  });

  test("Item E: Landscape -> Portrait -> Landscape keeps literal time and play state for sequences (all hidden, gap, partial), effect, and movement", async ({
    page,
  }) => {
    const payload = loadSampleBundle();
    const sceneWithHiddenFox = structuredClone(payload.scene);
    if (sceneWithHiddenFox.layouts.portrait?.placements.guardian) {
      sceneWithHiddenFox.layouts.portrait.placements.guardian.visible = false;
    }
    await page.route("**/scene-store", async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ revision: "rev-2" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: sceneWithHiddenFox,
          motion: payload.motion,
          motionChecksum: payload.motionChecksum,
          revision: "rev-1",
          pictureFiles: payload.pictureFiles,
          clientSize: payload.clientSize,
          title: "Starlight Meadow",
        }),
      });
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      const id = route.request().url().split("/").at(-1) ?? "";
      const bytes = payload.pictureBytes.get(id);
      if (!bytes) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: bytes,
      });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.install();
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    const getSoloElapsed = () =>
      page.evaluate(() => {
        const s = window.__animatica?.getLiveStats();
        if (!s || s.activeSoloStartAt === null) return null;
        return s.clockMs - s.activeSoloStartAt;
      });
    const setPaused = async (wantPaused: boolean) => {
      const btn = page.getByRole("button", {
        name: wantPaused ? "Pause everything" : "Play everything",
      });
      if (await btn.isVisible()) await btn.click();
    };

    // 1. All-hidden sequence (only Portrait-hidden Pip "cheer", length 2600 ms)
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /Sequence/i })
      .click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await page
      .getByRole("textbox", { name: "Name of this clip" })
      .press("Enter");
    await page.getByRole("button", { name: "Add clip" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add a clip" });
    await addDialog.getByRole("button", { name: /cheer/i }).click();
    await expect(addDialog).toBeHidden();

    // 1a. Paused at literal 800 ms -> Portrait (hidden, clock advances 400 ms) -> Landscape stays paused at 800 ms
    await setPaused(true);
    await page.evaluate(() => window.__animatica?.seekSequence(800));
    expect(
      await page.evaluate(() => window.__animatica?.getSequenceTimeMs()),
    ).toBe(800);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(800);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);

    // 1b. Inside the actual 0.5 s gap of the 5,000 ms sequence (5,000..5,500 ms), paused AND playing
    await page.evaluate(() => window.__animatica?.seekSequence(4960));
    await setPaused(false);
    await page.clock.runFor(192);
    await setPaused(true);
    expect(
      await page.evaluate(() => window.__animatica?.getSequenceTimeMs()),
    ).toBe(5136);
    await expect(page.locator(".seq-strip .play")).toHaveCSS("display", "none");
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(5136);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);

    // Playing inside the 5,000..5,500 ms gap -> Portrait (400 ms) -> Landscape continues from 5,136 ms
    await setPaused(false);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(5136);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(true);
    await page.clock.runFor(160);
    expect(
      await page.evaluate(() => window.__animatica?.getSequenceTimeMs()),
    ).toBe(5296);

    // 1c. Playing all-hidden sequence -> Portrait (stands still during 400 ms) -> Landscape resumes playing at same time
    await page.evaluate(() => window.__animatica?.seekSequence(800));
    await setPaused(false);
    await page.clock.runFor(160);
    const playSeqBefore = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? null,
    );
    expect(playSeqBefore).not.toBeNull();
    if (playSeqBefore === null)
      throw new Error("Missing playing sequence time");
    expect(playSeqBefore).toBeGreaterThanOrEqual(928);
    expect(playSeqBefore).toBeLessThanOrEqual(976);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(playSeqBefore);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(true);
    await page.clock.runFor(160);
    const playSeqAfter = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? null,
    );
    expect(playSeqAfter ?? -1).toBeGreaterThanOrEqual(playSeqBefore + 128);

    // 1d. Turn during Spin -> Landscape -> "This clip" restores exact saved paused time (800 ms)
    await setPaused(true);
    await page.evaluate(() => window.__animatica?.seekSequence(800));
    await page.locator(".moments-seg button", { hasText: "Spin" }).click();
    await setPaused(true);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.clock.runFor(200);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.locator(".moments-seg button", { hasText: "This clip" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(800);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);

    // 2. Partial-hidden sequence (add Portrait-visible "coin spin" block)
    await page.getByRole("button", { name: "Add clip" }).click();
    await addDialog.getByRole("button", { name: /coin spin/i }).click();
    await expect(addDialog).toBeHidden();
    // 2a. Paused at 800 ms stays 800 ms across Portrait -> Landscape
    await setPaused(true);
    await page.evaluate(() => window.__animatica?.seekSequence(800));
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(800);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(800);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);
    // 2b. Playing keeps running across Portrait -> Landscape without resetting to 0
    await setPaused(false);
    await page.clock.runFor(160);
    const partialPlayBefore = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? null,
    );
    if (partialPlayBefore === null) {
      throw new Error("Missing partial sequence time");
    }
    expect(partialPlayBefore).toBeGreaterThanOrEqual(928);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(partialPlayBefore);
    await page.clock.runFor(160);
    const partialPlayPortrait = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? null,
    );
    expect(partialPlayPortrait ?? -1).toBeGreaterThanOrEqual(
      partialPlayBefore + 128,
    );
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(partialPlayPortrait);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(true);

    // 3. Open effect ("sheen" on Portrait-hidden "Stone signpost")
    await page.locator(".panel-back").click();
    await page.locator(".clip", { hasText: "sheen" }).click();
    await page.locator("#where").selectOption("element:signpost");
    // 3a. Paused at 800 ms -> Portrait (400 ms) -> Landscape stays paused at 800 ms
    await setPaused(true);
    await page.evaluate(() => window.__animatica?.seek(800));
    expect(await getSoloElapsed()).toBe(800);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect.poll(getSoloElapsed).toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect.poll(getSoloElapsed).toBe(800);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);
    // 3b. Playing (~800 ms) -> Portrait (400 ms, stands still) -> Landscape resumes playing at same time
    await setPaused(false);
    await page.clock.runFor(160);
    const fxPlayBefore = await getSoloElapsed();
    expect(fxPlayBefore).not.toBeNull();
    if (fxPlayBefore === null) throw new Error("Missing effect time");
    expect(fxPlayBefore).toBeGreaterThanOrEqual(928);
    expect(fxPlayBefore).toBeLessThanOrEqual(976);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect.poll(getSoloElapsed).toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect.poll(getSoloElapsed).toBe(fxPlayBefore);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(true);
    await page.clock.runFor(160);
    expect((await getSoloElapsed()) ?? -1).toBeGreaterThanOrEqual(
      fxPlayBefore + 128,
    );

    // 4. Open movement ("cheer" on Portrait-hidden "Pip the fox")
    await page.locator(".panel-back").click();
    await page.locator(".rail-row", { hasText: "Pip the fox" }).click();
    await page.locator(".clip", { hasText: "cheer" }).click();
    // 4a. Paused at 800 ms -> Portrait (400 ms) -> Landscape stays paused at 800 ms
    await setPaused(true);
    await page.evaluate(() => window.__animatica?.seek(800));
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBe(800);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? null),
      )
      .toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? null),
      )
      .toBe(800);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);
    // 4b. Playing -> Portrait (400 ms, stands still) -> Landscape resumes playing at same time
    await setPaused(false);
    await page.clock.runFor(160);
    const movPlayBefore = await page.evaluate(
      () => window.__animatica?.getMovementTimeMs() ?? null,
    );
    expect(movPlayBefore).not.toBeNull();
    if (movPlayBefore === null) throw new Error("Missing movement time");
    expect(movPlayBefore).toBeGreaterThanOrEqual(928);
    expect(movPlayBefore).toBeLessThanOrEqual(976);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? null),
      )
      .toBeNull();
    await page.clock.runFor(400);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? null),
      )
      .toBe(movPlayBefore);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(true);
    await page.clock.runFor(160);
    const movPlayAfter = await page.evaluate(
      () => window.__animatica?.getMovementTimeMs() ?? null,
    );
    expect(movPlayAfter ?? -1).toBeGreaterThanOrEqual(movPlayBefore + 128);
  });

  test("Finding 2: frames clip (coin spin) plays when chosen before pictures arrive and when opened from a sequence block", async ({
    page,
  }) => {
    const payload = loadSampleBundle();
    let releasePictures!: () => void;
    const gate = new Promise<void>((resolve) => {
      releasePictures = resolve;
    });
    await page.route("**/scene-store", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: payload.scene,
          motion: payload.motion,
          motionChecksum: payload.motionChecksum,
          revision: "rev-1",
          pictureFiles: payload.pictureFiles,
          clientSize: payload.clientSize,
          title: "Starlight Meadow",
        }),
      });
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      await gate;
      const id = route.request().url().split("/").at(-1) ?? "";
      const bytes = payload.pictureBytes.get(id);
      if (!bytes) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: bytes,
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.install();
    await page.goto("/");

    // Path 1: choose "coin spin" before pictures finish loading
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    const coinRow = page.locator(".crow .clip", { hasText: "coin spin" });
    await coinRow.click();
    await expect(page.locator(".frames-panel")).toBeVisible();
    await expect(page.locator(".panel-head h2")).toHaveText("coin spin");

    releasePictures();
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(192);

    await expect(page.locator(".frames-panel")).toBeVisible();
    const preLoadStats = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return s
        ? {
            playing: s.playing,
            elapsed:
              s.activeSoloStartAt === null
                ? null
                : s.clockMs - s.activeSoloStartAt,
          }
        : null;
    });
    expect(preLoadStats?.playing).toBe(true);
    expect(preLoadStats?.elapsed).not.toBeNull();
    expect(preLoadStats?.elapsed ?? -1).toBeGreaterThanOrEqual(120);

    // Path 2: open "big win" -> select coin spin block -> "Open to adjust the clip itself"
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await page.locator(".seq-strip .blk", { hasText: "coin spin" }).click();
    await page
      .getByRole("button", { name: /Open to adjust the clip itself/i })
      .click();
    await expect(page.locator(".frames-panel")).toBeVisible();
    await expect(page.locator(".panel-head h2")).toHaveText("coin spin");
    await page.clock.runFor(192);

    const fromSeqStats = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return s
        ? {
            playing: s.playing,
            elapsed:
              s.activeSoloStartAt === null
                ? null
                : s.clockMs - s.activeSoloStartAt,
          }
        : null;
    });
    expect(fromSeqStats?.playing).toBe(true);
    expect(fromSeqStats?.elapsed).not.toBeNull();
    expect(fromSeqStats?.elapsed ?? -1).toBeGreaterThanOrEqual(120);
  });

  test("Item F: initial picture load preserves open sequence scrubbed time and paused moment state", async ({
    page,
  }) => {
    const payload = loadSampleBundle();
    let releasePictures!: () => void;
    const gate = new Promise<void>((resolve) => {
      releasePictures = resolve;
    });

    await page.route("**/scene-store", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: payload.scene,
          motion: payload.motion,
          motionChecksum: payload.motionChecksum,
          revision: "rev-1",
          pictureFiles: payload.pictureFiles,
          clientSize: payload.clientSize,
          title: "Starlight Meadow",
        }),
      });
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      await gate;
      const id = route.request().url().split("/").at(-1) ?? "";
      const bytes = payload.pictureBytes.get(id);
      if (!bytes) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: bytes,
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.install();
    await page.goto("/");

    // Open big win sequence, pause, and scrub BEFORE pictures finish loading
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.locator(".clip", { hasText: "big win" }).click();
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    await expect(pauseBtn).toBeVisible();
    await pauseBtn.click();
    await expect(
      page.getByRole("button", { name: "Play everything" }),
    ).toBeVisible();

    const slider = page.locator(".seq-strip .seq-time-slider");
    await slider.fill("1300");
    await expect(slider).toHaveValue("1300");
    await expect(page.locator(".stage-canvas canvas")).toHaveCount(0);

    // Now let pictures finish loading
    releasePictures();
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(160);
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(1300);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);
    await page.clock.runFor(320);
    expect(
      await page.evaluate(
        () => window.__animatica?.getSequenceTimeMs() ?? null,
      ),
    ).toBe(1300);

    // Also check a moment started and paused while pictures are still held back
    await page.clock.resume();
    await page.unrouteAll();
    let releasePictures2!: () => void;
    const gate2 = new Promise<void>((resolve) => {
      releasePictures2 = resolve;
    });
    await page.route("**/scene-store", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: payload.scene,
          motion: payload.motion,
          motionChecksum: payload.motionChecksum,
          revision: "rev-1",
          pictureFiles: payload.pictureFiles,
          clientSize: payload.clientSize,
          title: "Starlight Meadow",
        }),
      });
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      await gate2;
      const id = route.request().url().split("/").at(-1) ?? "";
      const bytes = payload.pictureBytes.get(id);
      if (!bytes) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: bytes,
      });
    });
    await page.goto("/");

    const spinBtn = page.locator(".moments-seg button", { hasText: "Spin" });
    await expect(spinBtn).toBeVisible();
    await spinBtn.click();
    await expect(spinBtn).toHaveAttribute("aria-checked", "true");
    const pauseBtn2 = page.getByRole("button", { name: "Pause everything" });
    await expect(pauseBtn2).toBeVisible();
    await pauseBtn2.click();
    await expect(
      page.getByRole("button", { name: "Play everything" }),
    ).toBeVisible();
    await expect(page.locator(".stage-canvas canvas")).toHaveCount(0);

    releasePictures2();
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 20_000);
    await page.clock.runFor(160);
    await expect(spinBtn).toHaveAttribute("aria-checked", "true");

    const stats1 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return s
        ? {
            playing: s.playing,
            momentDurationMs: s.momentDurationMs,
            clockMs: s.clockMs,
          }
        : null;
    });
    expect(stats1?.momentDurationMs).not.toBeNull();
    expect(stats1?.momentDurationMs ?? 0).toBeGreaterThan(0);
    expect(stats1?.playing).toBe(false);

    // Advance clock: Spin stays active and paused without advancing
    await page.clock.runFor(400);
    const stats2 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return s
        ? {
            playing: s.playing,
            momentDurationMs: s.momentDurationMs,
            clockMs: s.clockMs,
          }
        : null;
    });
    expect(stats2?.momentDurationMs).toBe(stats1?.momentDurationMs);
    expect(stats2?.playing).toBe(false);
    expect(stats2?.clockMs).toBe(stats1?.clockMs);
  });

  test("Round 3: sequence off-stage actions (ruler click, Pause, Play, nothing) win across Undo, adding a block, and turning back to Landscape", async ({
    page,
  }) => {
    const payload = loadSampleBundle();
    const sceneWithHiddenFox = structuredClone(payload.scene);
    if (sceneWithHiddenFox.layouts.portrait?.placements.guardian) {
      sceneWithHiddenFox.layouts.portrait.placements.guardian.visible = false;
    }
    await page.route("**/scene-store", async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ revision: "rev-2" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: sceneWithHiddenFox,
          motion: payload.motion,
          motionChecksum: payload.motionChecksum,
          revision: "rev-1",
          pictureFiles: payload.pictureFiles,
          clientSize: payload.clientSize,
          title: "Starlight Meadow",
        }),
      });
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      const id = route.request().url().split("/").at(-1) ?? "";
      const bytes = payload.pictureBytes.get(id);
      if (!bytes) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: bytes,
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.install();
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /Sequence/i })
      .click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await page
      .getByRole("textbox", { name: "Name of this clip" })
      .press("Enter");
    await page.getByRole("button", { name: "Add clip" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add a clip" });
    await addDialog.getByRole("button", { name: /cheer/i }).click();
    await expect(addDialog).toBeHidden();

    const setPaused = async (wantPaused: boolean) => {
      const btn = page.getByRole("button", {
        name: wantPaused ? "Pause everything" : "Play everything",
      });
      if (await btn.isVisible()) await btn.click();
    };
    const clickRulerFraction = async (frac: number) => {
      const box = await page.locator(".seq-strip .ruler").boundingBox();
      if (!box) throw new Error("Missing ruler box");
      await page.mouse.click(box.x + box.width * frac, box.y + box.height / 2);
    };

    const cases: readonly {
      readonly label: string;
      readonly startPlaying: boolean;
      readonly offStageBy: "remove-block" | "portrait";
      readonly whileOff: "ruler-half" | "pause" | "play" | "nothing";
      readonly returnBy: "undo" | "add-block" | "landscape";
      readonly expectPlaying: boolean;
      readonly expectNewHalfTime: boolean;
    }[] = [
      {
        label: "ruler click -> Undo",
        startPlaying: false,
        offStageBy: "remove-block",
        whileOff: "ruler-half",
        returnBy: "undo",
        expectPlaying: false,
        expectNewHalfTime: true,
      },
      {
        label: "ruler click -> add coin spin",
        startPlaying: false,
        offStageBy: "remove-block",
        whileOff: "ruler-half",
        returnBy: "add-block",
        expectPlaying: false,
        expectNewHalfTime: true,
      },
      {
        label: "ruler click -> Landscape",
        startPlaying: false,
        offStageBy: "portrait",
        whileOff: "ruler-half",
        returnBy: "landscape",
        expectPlaying: false,
        expectNewHalfTime: true,
      },
      {
        label: "Pause while playing -> Undo",
        startPlaying: true,
        offStageBy: "remove-block",
        whileOff: "pause",
        returnBy: "undo",
        expectPlaying: false,
        expectNewHalfTime: false,
      },
      {
        label: "Pause while playing -> Landscape",
        startPlaying: true,
        offStageBy: "portrait",
        whileOff: "pause",
        returnBy: "landscape",
        expectPlaying: false,
        expectNewHalfTime: false,
      },
      {
        label: "Play while paused -> Undo",
        startPlaying: false,
        offStageBy: "remove-block",
        whileOff: "play",
        returnBy: "undo",
        expectPlaying: true,
        expectNewHalfTime: false,
      },
      {
        label: "nothing (paused) -> Undo",
        startPlaying: false,
        offStageBy: "remove-block",
        whileOff: "nothing",
        returnBy: "undo",
        expectPlaying: false,
        expectNewHalfTime: false,
      },
      {
        label: "nothing (playing) -> Undo",
        startPlaying: true,
        offStageBy: "remove-block",
        whileOff: "nothing",
        returnBy: "undo",
        expectPlaying: true,
        expectNewHalfTime: false,
      },
      {
        label: "nothing (playing) -> Landscape",
        startPlaying: true,
        offStageBy: "portrait",
        whileOff: "nothing",
        returnBy: "landscape",
        expectPlaying: true,
        expectNewHalfTime: false,
      },
    ];

    for (const c of cases) {
      // Ensure the single "cheer" block is present in Landscape
      await page.getByRole("radio", { name: "Landscape" }).click();
      await expect(page.locator(".seq-strip .blk")).toHaveCount(1);
      await setPaused(true);
      await page.evaluate(() => window.__animatica?.seekSequence(1250));
      if (c.startPlaying) {
        await setPaused(false);
        await page.clock.runFor(64);
      }
      const timeBefore = await page.evaluate(
        () => window.__animatica?.getSequenceTimeMs() ?? null,
      );
      if (timeBefore === null) throw new Error(`${c.label}: missing time`);

      // Take clip off stage
      if (c.offStageBy === "remove-block") {
        await page.locator(".seq-strip .blk").first().click();
        await page
          .locator(".seq-panel")
          .getByRole("button", { name: "Remove", exact: true })
          .click();
        await expect(page.locator(".seq-strip .blk")).toHaveCount(0);
      } else {
        await page.getByRole("radio", { name: "Portrait" }).click();
      }
      await expect
        .poll(() =>
          page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
        )
        .toBeNull();

      // Action while off stage
      if (c.whileOff === "ruler-half") {
        await clickRulerFraction(0.5);
      } else if (c.whileOff === "pause") {
        await setPaused(true);
      } else if (c.whileOff === "play") {
        await setPaused(false);
      }
      await page.clock.runFor(240);

      // Bring clip back
      if (c.returnBy === "undo") {
        await page.keyboard.press("Control+z");
        await expect(page.locator(".seq-strip .blk")).toHaveCount(1);
      } else if (c.returnBy === "add-block") {
        await page.getByRole("button", { name: "Add clip" }).click();
        await addDialog.getByRole("button", { name: /coin spin/i }).click();
        await expect(addDialog).toBeHidden();
      } else {
        await page.getByRole("radio", { name: "Landscape" }).click();
      }

      const expectedTime = c.expectNewHalfTime ? 2500 : timeBefore;
      await expect
        .poll(
          () =>
            page.evaluate(
              () => window.__animatica?.getSequenceTimeMs() ?? null,
            ),
          { message: `${c.label}: restored time` },
        )
        .toBe(expectedTime);
      expect(
        await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
        `${c.label}: playing state`,
      ).toBe(c.expectPlaying);

      await page.clock.runFor(160);
      const afterAdvance = await page.evaluate(
        () => window.__animatica?.getSequenceTimeMs() ?? null,
      );
      if (c.expectPlaying) {
        expect(
          afterAdvance ?? -1,
          `${c.label}: advances when playing`,
        ).toBeGreaterThanOrEqual(expectedTime + 128);
      } else {
        expect(afterAdvance, `${c.label}: stands still when paused`).toBe(
          expectedTime,
        );
      }

      // If we added coin spin, undo twice to restore single cheer block for next case
      if (c.returnBy === "add-block") {
        await page.keyboard.press("Control+z");
        await page.keyboard.press("Control+z");
        await expect(page.locator(".seq-strip .blk")).toHaveCount(1);
      }
    }
  });

  test("Round 4: opening an empty, newly created, or layout-hidden sequence while paused stays paused with zero draws; opening a playable sequence plays", async ({
    page,
  }) => {
    const payload = loadSampleBundle();
    const sceneWithHiddenFox = structuredClone(payload.scene);
    if (sceneWithHiddenFox.layouts.portrait?.placements.guardian) {
      sceneWithHiddenFox.layouts.portrait.placements.guardian.visible = false;
    }
    const motionWithExtraSeqs = {
      ...payload.motion,
      clips: [
        ...payload.motion.clips,
        {
          kind: "sequence" as const,
          id: "empty-seq",
          name: "empty seq",
          length: 5000,
          blocks: [],
          markers: [],
        },
        {
          kind: "sequence" as const,
          id: "hidden-fox-seq",
          name: "fox only",
          length: 5000,
          blocks: [
            {
              id: "b-cheer",
              clipId: "guardian-cheer",
              start: 0,
              length: 1400,
            },
          ],
          markers: [],
        },
      ],
    };

    await page.route("**/scene-store", async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ revision: "rev-2" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: sceneWithHiddenFox,
          motion: motionWithExtraSeqs,
          motionChecksum: payload.motionChecksum,
          revision: "rev-1",
          pictureFiles: payload.pictureFiles,
          clientSize: payload.clientSize,
          title: "Starlight Meadow",
        }),
      });
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      const id = route.request().url().split("/").at(-1) ?? "";
      const bytes = payload.pictureBytes.get(id);
      if (!bytes) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: bytes,
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.install();
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    // Pause everything
    await page.getByRole("button", { name: "Pause everything" }).click();
    await expect(
      page.getByRole("button", { name: "Play everything" }),
    ).toBeVisible();
    await page.locator(".rail-row", { hasText: "The scene" }).click();

    const assertStillPausedWithZeroDraws = async (label: string) => {
      await expect(
        page.getByRole("button", { name: "Play everything" }),
        `${label}: Play button must stay shown`,
      ).toBeVisible();
      expect(
        await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
        `${label}: live playing must stay false`,
      ).toBe(false);
      // Flush any single frame drawn on view open, then verify 0 draws over a full second.
      await page.clock.runFor(16);
      const drawsBefore = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.drawCount ?? -1,
      );
      await page.clock.runFor(1000);
      const drawsAfter = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.drawCount ?? -1,
      );
      expect(drawsAfter, `${label}: zero draws during 1 s paused`).toBe(
        drawsBefore,
      );
    };

    // 1. Open an empty sequence
    await page.locator(".crow .clip", { hasText: "empty seq" }).click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await assertStillPausedWithZeroDraws("empty sequence");
    await page.locator(".panel-back").click();

    // 2. Make a new sequence ("New" -> "Sequence")
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /Sequence/i })
      .click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await assertStillPausedWithZeroDraws("new sequence");
    await page.locator(".panel-back").click();

    // 3. Open a sequence whose blocks are all hidden in Portrait
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.locator(".crow .clip", { hasText: "fox only" }).click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await assertStillPausedWithZeroDraws("all-hidden in Portrait");
    await page.locator(".panel-back").click();

    // 4. Open a sequence that can play -> it plays
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Pause everything" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(true);
    const drawsBeforePlay = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
    );
    await page.clock.runFor(160);
    expect(
      await page.evaluate(
        () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
      ),
    ).toBeGreaterThan(drawsBeforePlay);
    expect(
      await page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? 0),
    ).toBeGreaterThan(0);
  });
});
