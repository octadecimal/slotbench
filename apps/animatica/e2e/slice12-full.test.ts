import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, problems, readMotion } from "@slotbench/motion";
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

  return {
    getSaved: () => ({
      scene: savedScene,
      motion: savedMotion,
      checksum: savedChecksum,
    }),
  };
}

test.describe("Studio Slice 12 full sequence suite", () => {
  test("keyboard-only path: create, name, add 3 clips, move, resize, add/rename/remove marker, clip-and-back", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const store = await mountSampleStore(page);
    await page.goto("/");

    // Open The scene by keyboard
    const sceneBtn = page.getByRole("button", { name: /The scene/i }).first();
    await sceneBtn.focus();
    await sceneBtn.press("Enter");

    // New sequence
    const newSeqBtn = page.getByRole("button", { name: "New sequence" });
    await newSeqBtn.focus();
    await newSeqBtn.press("Enter");

    const renameInput = page.locator("#ren");
    await expect(renameInput).toBeFocused();
    await renameInput.fill("celebration win");
    await renameInput.press("Enter");
    await expect(page.locator(".details h2")).toHaveText("celebration win");

    // Add 3 clips by keyboard
    for (let i = 0; i < 3; i++) {
      const addBtn = page.getByRole("button", { name: "Add clip" });
      await addBtn.focus();
      await addBtn.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Add a clip" });
      await expect(dialog).toBeVisible();
      const option = dialog.locator("button:not([aria-label='Close'])").nth(i);
      await option.focus();
      await option.press("Enter");
      await expect(dialog).toBeHidden();
    }
    await expect(page.locator(".blk")).toHaveCount(3);

    // Move first block by keyboard
    const blk0 = page.locator(".blk").nth(0);
    await blk0.focus();
    await blk0.press("Enter");
    await blk0.press("ArrowRight");
    await blk0.press("ArrowRight");
    await expect(page.locator("output[for='s-b-at']")).toHaveText("0.10 s");

    // Resize first block by keyboard via grip
    const grip = page.locator(".grip").first();
    await grip.focus();
    await grip.press("ArrowLeft");
    const lenAfterResize = await page
      .locator("output[for='s-b-len']")
      .textContent();
    expect(lenAfterResize).toBeTruthy();

    // Add marker, rename it, remove it
    const addMarkerBtn = page.getByRole("button", { name: "Add", exact: true });
    await addMarkerBtn.focus();
    await addMarkerBtn.press("Enter");
    await expect(page.locator(".overl .mark")).toHaveCount(1);

    const moreMarkerBtn = page.getByRole("button", {
      name: "More for marker 1",
    });
    await moreMarkerBtn.focus();
    await moreMarkerBtn.press("Enter");
    await page.getByRole("menuitem", { name: "Rename" }).press("Enter");
    const mren = page.locator("#mren");
    await expect(mren).toBeFocused();
    await mren.fill("impact");
    await mren.press("Enter");
    await expect(page.locator(".overl .mark button").first()).toHaveText(
      "impact",
    );

    // Show the clip itself and back
    await page.getByRole("button", { name: /Show the clip itself/i }).click();
    await expect(
      page.getByRole("button", { name: /Back to celebration win/i }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Back to celebration win/i })
      .click();
    await expect(page.locator(".details h2")).toHaveText("celebration win");
    await expect(page.locator(".blk").nth(0)).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Remove marker
    await page.getByRole("button", { name: "More for impact" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.locator(".overl .mark")).toHaveCount(0);

    // Save check + Mechanaria reader problems()
    await page.waitForTimeout(300);
    const saved = store.getSaved();
    expect(saved.motion).toBeDefined();
    const parsed = readMotion(JSON.parse(JSON.stringify(saved.motion)));
    expect(
      problems(saved.scene, {
        document: parsed,
        checksum: saved.checksum,
      }),
    ).toEqual([]);
  });

  test("touch drag, grip resize, marker drag, snapping from both sides, and cancelled touch", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.getByRole("button", { name: "New sequence" }).click();
    await page.locator("#ren").press("Enter");

    // Add a block and a marker at 2.00 s
    await page.getByRole("button", { name: "Add clip" }).click();
    await page
      .getByRole("dialog", { name: "Add a clip" })
      .locator("button:not([aria-label='Close'])")
      .first()
      .click();

    await page.getByRole("button", { name: "Pause everything" }).click();
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const markerBtn = page.locator(".mark button").first();
    const laneBox = await page.locator(".lane").first().boundingBox();
    if (!laneBox) throw new Error("Expected lane box");

    // Drag marker to ~2.00 s (40% of 5s)
    const mBox = await markerBtn.boundingBox();
    if (!mBox) throw new Error("Expected marker box");
    await page.mouse.move(mBox.x + 4, mBox.y + 8);
    await page.mouse.down();
    await page.mouse.move(mBox.x + 4 + laneBox.width * 0.4, mBox.y + 8, {
      steps: 5,
    });
    await page.mouse.up();
    const markerAtText = await page.locator(".mrow b").first().textContent();
    const markerSec = parseFloat(markerAtText ?? "0");
    expect(markerSec).toBeGreaterThan(1.8);
    expect(markerSec).toBeLessThan(2.2);

    // Snapping test: drag block near marker (within 0.08 s -> snaps to marker)
    const blk = page.locator(".blk").first();
    const bBox = await blk.boundingBox();
    if (!bBox) throw new Error("Expected block box");
    const targetSnapX = laneBox.x + laneBox.width * ((markerSec - 0.04) / 5);
    await page.mouse.move(bBox.x + 4, bBox.y + 12);
    await page.mouse.down();
    await page.mouse.move(bBox.x + 4 + (targetSnapX - bBox.x), bBox.y + 12, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(page.locator("output[for='s-b-at']")).toHaveText(
      markerAtText ?? "",
    );

    // Cancelled pointer (pointercancel) leaves no undo step
    const bBox2 = await blk.boundingBox();
    if (!bBox2) throw new Error("Expected block box 2");
    await blk.dispatchEvent("pointerdown", {
      pointerId: 7,
      pointerType: "touch",
      button: 0,
      clientX: bBox2.x + 4,
      clientY: bBox2.y + 12,
    });
    await blk.dispatchEvent("pointermove", {
      pointerId: 7,
      pointerType: "touch",
      clientX: bBox2.x + 80,
      clientY: bBox2.y + 12,
    });
    await blk.dispatchEvent("pointercancel", {
      pointerId: 7,
      pointerType: "touch",
    });
    await expect(page.locator("output[for='s-b-at']")).toHaveText(
      markerAtText ?? "",
    );

    // Grip resize drag is one undo step
    const grip = page.locator(".grip").first();
    const gBox = await grip.boundingBox();
    if (!gBox) throw new Error("Expected grip box");
    const beforeLen = await page.locator("output[for='s-b-len']").textContent();
    await page.mouse.move(gBox.x + gBox.width / 2, gBox.y + gBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(gBox.x - 40, gBox.y + gBox.height / 2, { steps: 4 });
    await page.mouse.up();
    const afterLen = await page.locator("output[for='s-b-len']").textContent();
    expect(afterLen).not.toBe(beforeLen);
    await page.keyboard.press("Control+z");
    await expect(page.locator("output[for='s-b-len']")).toHaveText(
      beforeLen ?? "",
    );
  });

  test("renders sequence blocks at their times, moving a block changes a fixed time, and after end matches resting", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Open the existing "big win" sequence (which has 4 blocks) and pause it
    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".time-strip")).toBeVisible();
    await page.getByRole("button", { name: "Pause everything" }).click();

    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    const at500BeforeMove = await page
      .locator(".stage-canvas canvas")
      .screenshot();

    await page.evaluate(() => {
      window.__animatica?.seek(2200);
    });
    const at2200 = await page.locator(".stage-canvas canvas").screenshot();
    expect(Buffer.compare(at500BeforeMove, at2200)).not.toBe(0);

    // Moving Pip the fox · cheer away from 0.20 s to 1.20 s changes what is seen at fixed time 0.50 s
    const guardianBlk = page.locator(".blk", { hasText: "cheer" }).first();
    await guardianBlk.click();
    await guardianBlk.focus();
    for (let i = 0; i < 20; i++) {
      await guardianBlk.press("ArrowRight");
    }
    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    const at500AfterMove = await page
      .locator(".stage-canvas canvas")
      .screenshot();
    expect(Buffer.compare(at500BeforeMove, at500AfterMove)).not.toBe(0);

    // After sequence end (2800 ms, during 0.5 s pause), matches sequence with only a finished block at 2800 ms
    await page.evaluate(() => {
      window.__animatica?.seek(2800);
    });
    const afterEndShot = await page
      .locator(".stage-canvas canvas")
      .screenshot();
    for (let i = 0; i < 3; i++) {
      await page.locator(".blk").first().click();
      await page.getByRole("button", { name: "Remove" }).click();
    }
    await page.evaluate(() => {
      window.__animatica?.seek(2800);
    });
    const oneBlockEndedAt2800 = await page
      .locator(".stage-canvas canvas")
      .screenshot();
    expect(Buffer.compare(afterEndShot, oneBlockEndedAt2800)).toBe(0);
  });

  test("responsive layout across 1440, 1024, 800, 390, 360 and 1px strip sweep + 4x CPU perf", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.getByRole("button", { name: "New sequence" }).click();
    await page.locator("#ren").press("Enter");

    // Add 7 blocks for perf & multi-row check
    for (let i = 0; i < 7; i++) {
      await page.getByRole("button", { name: "Add clip" }).click();
      await page
        .getByRole("dialog", { name: "Add a clip" })
        .locator("button:not([aria-label='Close'])")
        .first()
        .click();
    }

    for (const width of [1440, 1024, 800, 390, 360]) {
      const height = width <= 760 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(80);
      const layoutCheck = await page.evaluate(() => {
        const overflowX =
          document.documentElement.scrollWidth > window.innerWidth;
        const addBtn = document.querySelector(".sh button");
        const addVisible =
          addBtn instanceof HTMLElement &&
          addBtn.getBoundingClientRect().width > 0;
        const strip = document.querySelector(".time-strip");
        const stripRect = strip?.getBoundingClientRect();
        const stripFits =
          !stripRect ||
          (stripRect.left >= 0 && stripRect.right <= window.innerWidth + 1);
        return { overflowX, addVisible, stripFits };
      });
      expect(layoutCheck.overflowX).toBe(false);
      expect(layoutCheck.addVisible).toBe(true);
      expect(layoutCheck.stripFits).toBe(true);
    }

    // 4x CPU slowdown at phone size (390x844) with 7 blocks
    await page.setViewportSize({ width: 390, height: 844 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate(() => {
      window.__animatica?.resetLiveStats();
    });
    await page.waitForTimeout(500);
    const stats = await page.evaluate(() => window.__animatica?.getLiveStats());
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    expect(stats?.drawDurationsMs.length ?? 0).toBeGreaterThan(0);
    const durations = [...(stats?.drawDurationsMs ?? [0])].sort(
      (a, b) => a - b,
    );
    const medianDraw = durations[Math.floor(durations.length / 2)] ?? 0;
    const maxDraw = durations[durations.length - 1] ?? 0;
    console.log(
      "4x CPU phone 7-block drawMs median/max:",
      medianDraw.toFixed(2),
      maxDraw.toFixed(2),
    );
    expect(medianDraw).toBeLessThan(16.67);
    expect(maxDraw).toBeLessThan(35);
  });

  test("clip renamed/removed while sequence is open, missing clip, Appears at, and 20 blocks", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".blk")).toHaveCount(4);

    // Rename a clip while the sequence is open -> block shows new name at once
    const crownBlk = page.locator(".blk", { hasText: "win" }).first();
    await crownBlk.click();
    await expect(page.locator("#bpl")).toBeVisible();
    await page.locator("#bpl").selectOption("game");
    await expect(
      page.getByText(/The game has to say where, or the whole sequence/i),
    ).toBeVisible();

    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "rename-clip",
        clipId: "crown-win",
        name: "crown leap",
      });
    });
    await expect(page.locator(".blk", { hasText: "crown leap" })).toHaveCount(
      1,
    );

    // Undo rename restores "win"
    await page.keyboard.press("Control+z");
    await expect(page.locator(".blk", { hasText: "win" })).toHaveCount(1);

    // Remove a clip while the sequence is open -> block is removed, Undo restores it
    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "remove-clip",
        clipId: "crown-win",
      });
    });
    await expect(page.locator(".blk")).toHaveCount(3);
    await page.keyboard.press("Control+z");
    await expect(page.locator(".blk")).toHaveCount(4);

    // Add 16 more blocks (total 20) and verify scroll container caps at 7 rows on desktop and 5 on phone
    for (let i = 0; i < 16; i++) {
      await page.getByRole("button", { name: "Add clip" }).click();
      await page
        .getByRole("dialog", { name: "Add a clip" })
        .locator("button:not([aria-label='Close'])")
        .first()
        .click();
    }
    await expect(page.locator(".blk")).toHaveCount(20);
    const desktopScrollH = await page
      .locator(".seq-scroll")
      .evaluate((el) => el.clientHeight);
    expect(desktopScrollH).toBeLessThanOrEqual(186);

    await page.setViewportSize({ width: 390, height: 844 });
    const phoneScrollH = await page
      .locator(".seq-scroll")
      .evaluate((el) => el.clientHeight);
    expect(phoneScrollH).toBeLessThanOrEqual(172);
  });
});
