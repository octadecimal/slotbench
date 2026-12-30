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

  test("Item E: Landscape -> Portrait -> Landscape restores open sequence (paused/playing, after moment, partial/all hidden) and open movement/effect", async ({
    page,
  }) => {
    const payload = loadSampleBundle();
    const sceneWithHiddenFox = structuredClone(payload.scene);
    if (sceneWithHiddenFox.layouts.portrait?.placements.guardian) {
      sceneWithHiddenFox.layouts.portrait.placements.guardian.visible = false;
    }
    await page.route("**/scene-store", async (route) => {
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
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    // Create a sequence whose only block targets Portrait-hidden Pip the fox ("cheer")
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /Sequence/i })
      .click();
    await expect(page.locator(".seq-strip .ruler")).toBeVisible();
    await page.getByRole("button", { name: "Add clip" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add a clip" });
    await addDialog.getByRole("button", { name: /cheer/i }).click();
    await expect(addDialog).toBeHidden();

    // 1. Paused at 800 ms -> Portrait -> Landscape restores paused at ~800 ms
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    const ruler = page.locator(".seq-strip .ruler");
    const rulerBox = await ruler.boundingBox();
    if (!rulerBox) throw new Error("Missing ruler box");
    await page.mouse.click(
      rulerBox.x + rulerBox.width * 0.2,
      rulerBox.y + rulerBox.height / 2,
    );
    const seqTimeBefore = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? null,
    );
    expect(seqTimeBefore).not.toBeNull();

    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBeNull();

    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(seqTimeBefore);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);

    // 2. Turn happens during a moment -> Landscape -> "This clip" brings sequence back
    await page.evaluate(async () => {
      const btn = [
        ...document.querySelectorAll<HTMLButtonElement>(".moments-seg button"),
      ].find((el) => el.textContent?.trim() === "Spin");
      btn?.click();
      for (let i = 0; i < 2; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Pause everything"]',
        )
        ?.click();
    });
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.locator(".moments-seg button", { hasText: "This clip" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(seqTimeBefore);

    // 3. Open movement on Portrait-hidden Pip -> Portrait -> Landscape restores it
    await page.locator(".panel-back").click();
    await page.locator(".rail-row", { hasText: "Pip the fox" }).click();
    await page.locator(".clip", { hasText: "cheer" }).click();
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? null),
      )
      .not.toBeNull();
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
    await page.goto("/");

    // Open big win sequence, pause, and scrub BEFORE pictures finish loading
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.locator(".clip", { hasText: "big win" }).click();
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    const slider = page.locator(".seq-strip .seq-time-slider");
    await slider.fill("1300");
    await expect(slider).toHaveValue("1300");

    // Now let pictures finish loading
    releasePictures();
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getSequenceTimeMs() ?? null),
      )
      .toBe(1300);
    expect(
      await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
    ).toBe(false);

    // Also check a moment started and paused before loading ends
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
    await page.evaluate(async () => {
      const btn = [
        ...document.querySelectorAll<HTMLButtonElement>(".moments-seg button"),
      ].find((el) => el.textContent?.trim() === "Spin");
      btn?.click();
      for (let i = 0; i < 2; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Pause everything"]',
        )
        ?.click();
    });
    releasePictures2();
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
      )
      .toBe(false);
  });
});
